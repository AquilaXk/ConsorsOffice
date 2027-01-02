//! HWP memos: HWPX metadata extraction, package patching, and canonical field placeholders.
//!
//! The native editing session keeps memo metadata beside the document and rebuilds standard
//! HWPX memo fields (`hp:fieldBegin type="MEMO"` + `hp:subList`) on save. HWPX round-trip is the
//! supported persistence scope; HWP 5.0 export still emits the canonical document as the engine
//! serializer builds it.

use std::collections::HashMap;

use crate::hwp_engine::{MAX_HWP_ENTRY_BYTES, MAX_HWP_TOTAL_UNCOMPRESSED_BYTES};
use crate::xml_stream::{attr, local_name, XmlEvent, XmlReader};
use crate::{ConsorsOfficeError, XmlSanitizer, ZipArchiveCodec, ZipSecurityPolicy};

/// Maximum memos accepted in one document (matches the HWPX rich-document budget).
pub const MAX_HW_MEMOS: usize = 4_096;

/// Recognizes memo placeholder fields in both native HWPX (`MEMO`) and HWP 5.0 exports,
/// where unknown field kinds fall back to `ClickHere` with a `memo:<id>` name.
fn is_memo_field(field: &crate::hwp_engine::rhwp_compat::model::FieldControl) -> bool {
    match &field.kind {
        crate::hwp_engine::rhwp_compat::model::FieldKind::Unknown(kind) => kind == "MEMO",
        crate::hwp_engine::rhwp_compat::model::FieldKind::ClickHere => {
            field.name.starts_with("memo:") || field.command.starts_with("memo:")
        }
        _ => false,
    }
}
/// Maximum UTF-8 bytes of one memo body.
pub const MAX_HW_MEMO_TEXT_BYTES: usize = 65_536;
/// Maximum UTF-8 bytes of a memo author or timestamp.
pub const MAX_HW_MEMO_META_BYTES: usize = 256;
/// Maximum memo body lines.
pub const MAX_HW_MEMO_LINES: usize = 1_024;
/// Maximum HWPUNIT width accepted for a memo shape (300 mm).
pub const MAX_HW_MEMO_SHAPE_WIDTH: i32 = 300 * 7200 / 25;
/// Default HWPX memo shape from the existing package template.
pub const DEFAULT_MEMO_LINE_WIDTH_MM: f64 = 0.12;

/// One memo anchored to a top-level body paragraph range.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HwpMemo {
    pub id: u32,
    pub index: usize,
    pub parent_id: Option<u32>,
    pub author: String,
    pub date: Option<String>,
    pub text: String,
    pub page: usize,
    pub section_index: usize,
    pub para_index: Option<usize>,
    pub start_char_idx: Option<usize>,
    pub end_char_idx: Option<usize>,
    pub path: Option<Vec<HwpMemoPathEntry>>,
    pub editable: bool,
    pub read_only_reason: Option<String>,
    pub shape_id: u16,
    pub number: u32,
}

/// Memo path entry used by the editor bridge; top-level body memos keep an empty path.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum HwpMemoPathEntry {
    Cell {
        #[serde(rename = "controlIndex", alias = "control_index")]
        control_index: usize,
        #[serde(rename = "cellIndex", alias = "cell_index")]
        cell_index: usize,
        #[serde(rename = "paraIndex", alias = "para_index")]
        para_index: usize,
    },
    Textbox {
        #[serde(rename = "controlIndex", alias = "control_index")]
        control_index: usize,
        #[serde(rename = "paraIndex", alias = "para_index")]
        para_index: usize,
    },
    Note {
        #[serde(rename = "kind")]
        kind: String,
        #[serde(rename = "controlIndex", alias = "control_index")]
        control_index: usize,
        #[serde(rename = "noteParaIndex", alias = "note_para_index")]
        note_para_index: usize,
    },
}

/// Memo callout shape definition from `<hh:memoPr>` / `<hh:memoShape>`.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HwpMemoShape {
    pub id: u16,
    pub width: i32,
    pub line_type: String,
    pub line_width_mm: f64,
    pub line_color: String,
    pub fill_color: String,
    pub active_color: String,
    pub memo_type: String,
}

impl Default for HwpMemoShape {
    fn default() -> Self {
        Self {
            id: 1,
            width: 0,
            line_type: "SOLID".to_string(),
            line_width_mm: DEFAULT_MEMO_LINE_WIDTH_MM,
            line_color: "#000000".to_string(),
            fill_color: "#FFFF99".to_string(),
            active_color: "#FFFF00".to_string(),
            memo_type: "NORMAL".to_string(),
        }
    }
}

#[derive(Debug, Clone)]
struct MemoBuilder {
    field_id: String,
    author: String,
    date: Option<String>,
    number: Option<u32>,
    shape_id: u16,
    start: usize,
    lines: Vec<String>,
    current_line: String,
    in_sublist: bool,
    in_text: bool,
    param: Option<(String, String)>,
}

impl MemoBuilder {
    fn new(field_id: String, author: String, start: usize) -> Self {
        Self {
            field_id,
            author,
            date: None,
            number: None,
            shape_id: 1,
            start,
            lines: Vec::new(),
            current_line: String::new(),
            in_sublist: false,
            in_text: false,
            param: None,
        }
    }

    fn apply_param(&mut self, name: &str, value: &str) {
        let trimmed = value.trim();
        if trimmed.is_empty() {
            return;
        }
        match name {
            "Author" => self.author = truncate_utf8(trimmed, MAX_HW_MEMO_META_BYTES),
            "CreateDateTime" | "Date" => {
                self.date = Some(truncate_utf8(trimmed, MAX_HW_MEMO_META_BYTES));
            }
            "Number" => {
                if let Ok(n) = trimmed.parse::<u32>() {
                    if n > 0 {
                        self.number = Some(n);
                    }
                }
            }
            "MemoShapeID" | "MemoShapeIDRef" | "MemoIndex" => {
                if let Ok(n) = trimmed.parse::<u16>() {
                    if n > 0 {
                        self.shape_id = n;
                    }
                }
            }
            _ => {}
        }
    }
}

fn truncate_utf8(text: &str, max_bytes: usize) -> String {
    if text.len() <= max_bytes {
        return text.to_string();
    }
    let mut end = max_bytes;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    text[..end].to_string()
}

fn clean_control_chars(raw: &str, max_bytes: usize) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| !c.is_control() || matches!(c, '\n' | '\t'))
        .collect();
    truncate_utf8(&cleaned, max_bytes)
}

fn parse_color_attr(raw: Option<String>, fallback: &str) -> String {
    let Some(value) = raw else {
        return fallback.to_string();
    };
    let trimmed = value.trim();
    let hex = trimmed.strip_prefix('#').unwrap_or(trimmed);
    if hex.len() == 6 && hex.chars().all(|c| c.is_ascii_hexdigit()) {
        format!("#{}", hex.to_ascii_uppercase())
    } else {
        fallback.to_string()
    }
}

fn parse_line_width_mm(raw: Option<String>) -> f64 {
    let Some(value) = raw else {
        return DEFAULT_MEMO_LINE_WIDTH_MM;
    };
    let trimmed = value.trim().trim_end_matches("mm").trim();
    match trimmed.parse::<f64>() {
        Ok(mm) if mm.is_finite() && (0.0..=5.0).contains(&mm) => mm,
        _ => DEFAULT_MEMO_LINE_WIDTH_MM,
    }
}

fn parse_memo_type(raw: Option<String>) -> String {
    match raw
        .as_deref()
        .map(|s| s.trim().to_ascii_uppercase())
        .as_deref()
    {
        Some("") | None => "NORMAL".to_string(),
        Some("NOMAL") | Some("NORMAL") => "NORMAL".to_string(),
        Some(other) => other.to_string(),
    }
}

fn validate_line_type(raw: &str) -> String {
    let upper = raw.trim().to_ascii_uppercase();
    match upper.as_str() {
        "SOLID" | "DASH" | "DOT" | "DASH_DOT" | "DASH_DOT_DOT" | "LONG_DASH" | "CIRCLE"
        | "DOUBLE_SLINE" | "THIN_THICK" | "THICK_THIN" | "NONE" => upper,
        _ => "SOLID".to_string(),
    }
}

fn parse_memo_shapes(header_xml: &str) -> Result<Vec<HwpMemoShape>, ConsorsOfficeError> {
    let mut shapes = Vec::new();
    for event in XmlReader::new(header_xml) {
        let XmlEvent::Start { name, attrs } = event? else {
            continue;
        };
        let local = local_name(name);
        if local != "memoPr" && local != "memoShape" {
            continue;
        }
        if shapes.len() >= 64 {
            break;
        }
        let id = attr(&attrs, "id")
            .and_then(|v| v.trim().parse::<u16>().ok())
            .unwrap_or((shapes.len() + 1) as u16);
        let width = attr(&attrs, "width")
            .and_then(|v| v.trim().parse::<i32>().ok())
            .unwrap_or(0)
            .clamp(0, MAX_HW_MEMO_SHAPE_WIDTH);
        let line_type =
            validate_line_type(&attr(&attrs, "lineType").unwrap_or_else(|| "SOLID".into()));
        let line_width_mm = parse_line_width_mm(attr(&attrs, "lineWidth").map(|v| v.to_string()));
        let line_color =
            parse_color_attr(attr(&attrs, "lineColor").map(|v| v.to_string()), "#000000");
        let fill_color =
            parse_color_attr(attr(&attrs, "fillColor").map(|v| v.to_string()), "#FFFF99");
        let active_color = parse_color_attr(
            attr(&attrs, "activeColor").map(|v| v.to_string()),
            "#FFFF00",
        );
        let memo_type = parse_memo_type(attr(&attrs, "memoType").map(|v| v.to_string()));
        shapes.push(HwpMemoShape {
            id,
            width,
            line_type,
            line_width_mm,
            line_color,
            fill_color,
            active_color,
            memo_type,
        });
    }
    Ok(shapes)
}

/// Parses top-level body memo fields and memo shapes from an HWPX package.
pub fn parse_hwpx_memos(
    bytes: &[u8],
) -> Result<(Vec<HwpMemo>, Vec<HwpMemoShape>), ConsorsOfficeError> {
    let policy = ZipSecurityPolicy {
        max_single_entry_uncompressed_bytes: MAX_HWP_ENTRY_BYTES as u64,
        max_total_uncompressed_bytes: MAX_HWP_TOTAL_UNCOMPRESSED_BYTES as u64,
        max_compression_ratio: f64::INFINITY,
        ..ZipSecurityPolicy::default()
    };
    let entries = ZipArchiveCodec::unpack_selected(bytes, &policy, |path| {
        path.eq_ignore_ascii_case("Contents/header.xml")
            || (path.len() > "Contents/section".len() + 4
                && path.starts_with("Contents/section")
                && path.ends_with(".xml"))
    })?;
    let mut header_xml = String::new();
    let mut sections: Vec<(usize, &[u8])> = Vec::new();
    for entry in &entries {
        if entry.path.eq_ignore_ascii_case("Contents/header.xml") {
            header_xml = String::from_utf8(entry.data.clone()).map_err(|_| {
                ConsorsOfficeError::CorruptedContainer(
                    "HWPX header.xml이 UTF-8이 아닙니다.".to_string(),
                )
            })?;
        } else if let Some(idx) = entry
            .path
            .strip_prefix("Contents/section")
            .and_then(|s| s.strip_suffix(".xml"))
            .and_then(|s| s.parse::<usize>().ok())
        {
            sections.push((idx, entry.data.as_slice()));
        }
    }
    let shapes = if header_xml.is_empty() {
        Vec::new()
    } else {
        parse_memo_shapes(&header_xml)?
    };
    sections.sort_by_key(|(idx, _)| *idx);
    let mut memos = Vec::new();
    for (section_idx, data) in sections {
        if memos.len() >= MAX_HW_MEMOS {
            break;
        }
        let xml = std::str::from_utf8(data).map_err(|_| {
            ConsorsOfficeError::CorruptedContainer(format!(
                "HWPX section{section_idx}.xml이 UTF-8이 아닙니다."
            ))
        })?;
        parse_section_memos(xml, section_idx, &mut memos)?;
    }
    for (index, memo) in memos.iter_mut().enumerate() {
        memo.index = index;
    }
    Ok((memos, shapes))
}

fn parse_section_memos(
    xml: &str,
    section_index: usize,
    out: &mut Vec<HwpMemo>,
) -> Result<(), ConsorsOfficeError> {
    let reader = XmlReader::new(xml);
    let mut stack: Vec<&str> = Vec::new();
    let mut para_nesting: usize = 0;
    let mut next_para: usize = 0;
    let mut top_para: Option<usize> = None;
    let mut char_pos: usize = 0;
    let mut active: Vec<MemoBuilder> = Vec::new();
    let mut sublist_depth: usize = 0;

    for event in reader {
        match event? {
            XmlEvent::Start { name, attrs } => {
                let local = local_name(name);
                let is_top_p = local == "p" && stack.len() == 1 && stack[0] == "sec";
                if local == "p" {
                    para_nesting += 1;
                    if is_top_p {
                        top_para = Some(next_para);
                        next_para += 1;
                        char_pos = 0;
                    } else if sublist_depth > 0 {
                        if let Some(active) = active.last_mut() {
                            active.current_line.clear();
                        }
                    }
                }
                if para_nesting == 1 && local == "t" && sublist_depth == 0 {
                    // text inside a top-level paragraph is counted below
                }
                if local == "fieldEnd" {
                    let end_ref = attr(&attrs, "beginIDRef").unwrap_or_default().to_string();
                    let match_idx = if end_ref.is_empty() {
                        active.len().checked_sub(1)
                    } else {
                        active.iter().rposition(|m| m.field_id == end_ref)
                    };
                    if let Some(idx) = match_idx {
                        {
                            let memo = active.remove(idx);
                            let text = memo.lines.join("\n");
                            let id = memo.number.unwrap_or_else(|| {
                                memo.field_id.trim().parse::<u32>().ok().unwrap_or(1)
                            });
                            let date = memo.date.filter(|d| !d.trim().is_empty());
                            let author = truncate_utf8(memo.author.trim(), MAX_HW_MEMO_META_BYTES);
                            out.push(HwpMemo {
                                id: if id == 0 { 1 } else { id },
                                index: out.len(),
                                parent_id: None,
                                author,
                                date,
                                text: truncate_utf8(&text, MAX_HW_MEMO_TEXT_BYTES),
                                page: 0,
                                section_index,
                                para_index: top_para,
                                start_char_idx: Some(memo.start),
                                end_char_idx: Some(char_pos),
                                path: None,
                                editable: true,
                                read_only_reason: None,
                                shape_id: memo.shape_id.max(1),
                                number: id,
                            });
                        }
                    }
                }
                if para_nesting == 1
                    && local == "fieldBegin"
                    && sublist_depth == 0
                    && attr(&attrs, "type")
                        .as_deref()
                        .map(|s| s.trim().to_ascii_uppercase())
                        .as_deref()
                        == Some("MEMO")
                {
                    if active.len() >= 64 {
                        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                            "HWPX 메모 중첩 깊이가 한도(64)를 초과했습니다.".to_string(),
                        ));
                    }
                    if out.len() + active.len() >= MAX_HW_MEMOS {
                        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                            "HWPX 메모 수가 한도({MAX_HW_MEMOS})를 초과했습니다."
                        )));
                    }
                    let field_id = attr(&attrs, "id").unwrap_or_default().to_string();
                    let name_attr = attr(&attrs, "name").unwrap_or_default().to_string();
                    active.push(MemoBuilder::new(
                        field_id,
                        name_attr.trim().to_string(),
                        char_pos,
                    ));
                }
                if para_nesting == 1
                    && sublist_depth == 0
                    && matches!(local, "stringParam" | "integerParam" | "unsignedIntParam")
                {
                    if let Some(active) = active.last_mut() {
                        let pname = attr(&attrs, "name").unwrap_or_default().to_string();
                        active.param = Some((pname, String::new()));
                    }
                }
                if local == "subList" && para_nesting == 1 {
                    if let Some(active) = active.last_mut() {
                        active.in_sublist = true;
                        sublist_depth = 1;
                    } else if sublist_depth > 0 {
                        sublist_depth += 1;
                    }
                } else if local == "subList" && sublist_depth > 0 {
                    sublist_depth += 1;
                }
                if sublist_depth > 0 && local == "t" && para_nesting >= 2 {
                    if let Some(active) = active.last_mut() {
                        active.in_text = true;
                    }
                }
                if sublist_depth > 0 && para_nesting >= 2 && local == "lineBreak" {
                    if let Some(active) = active.last_mut() {
                        if active.in_text {
                            let room =
                                MAX_HW_MEMO_TEXT_BYTES.saturating_sub(active.current_line.len());
                            if room > 0 {
                                active.current_line.push('\n');
                            }
                        }
                    }
                }
                if sublist_depth > 0 && para_nesting >= 2 && local == "tab" {
                    if let Some(active) = active.last_mut() {
                        if active.in_text {
                            let room =
                                MAX_HW_MEMO_TEXT_BYTES.saturating_sub(active.current_line.len());
                            if room > 0 {
                                active.current_line.push('\t');
                            }
                        }
                    }
                }
                stack.push(local);
            }
            XmlEvent::Text(text) => {
                if let Some(active) = active.last_mut() {
                    if let Some((_, buf)) = active.param.as_mut() {
                        if buf.len() < MAX_HW_MEMO_META_BYTES.saturating_mul(4) {
                            buf.push_str(&text);
                        }
                        continue;
                    }
                    if sublist_depth > 0 && para_nesting >= 2 {
                        if active.in_text && active.lines.len() < MAX_HW_MEMO_LINES {
                            let budget = MAX_HW_MEMO_TEXT_BYTES.saturating_sub(
                                active.lines.iter().map(|l| l.len() + 1).sum::<usize>()
                                    + active.current_line.len(),
                            );
                            if budget > 0 {
                                let kept = truncate_utf8(&text, budget);
                                active.current_line.push_str(&kept);
                            }
                        }
                        continue;
                    }
                    if para_nesting == 1 && sublist_depth == 0 && active.param.is_none() {
                        char_pos = char_pos.saturating_add(text.chars().count());
                    }
                } else if top_para.is_some() && para_nesting == 1 && sublist_depth == 0 {
                    char_pos = char_pos.saturating_add(text.chars().count());
                }
            }
            XmlEvent::End(name) => {
                let local = local_name(name);
                if local == "stringParam" || local == "integerParam" || local == "unsignedIntParam"
                {
                    if let Some(active) = active.last_mut() {
                        if let Some((pname, value)) = active.param.take() {
                            active.apply_param(&pname, &value);
                        }
                    }
                }
                if local == "t" && sublist_depth > 0 {
                    if let Some(active) = active.last_mut() {
                        active.in_text = false;
                    }
                }
                if local == "p" {
                    if sublist_depth > 0 && para_nesting >= 2 {
                        if let Some(active) = active.last_mut() {
                            if active.lines.len() < MAX_HW_MEMO_LINES {
                                let line = std::mem::take(&mut active.current_line);
                                active.lines.push(line);
                            }
                        }
                    }
                    para_nesting = para_nesting.saturating_sub(1);
                    if para_nesting == 0 {
                        top_para = None;
                    }
                }
                if local == "subList" && sublist_depth > 0 {
                    sublist_depth -= 1;
                    if sublist_depth == 0 {
                        if let Some(active) = active.last_mut() {
                            active.in_sublist = false;
                        }
                    }
                }
                stack.pop();
            }
        }
    }
    Ok(())
}

/// Builds the `<hh:memoProperties>` header block from the given shapes.
fn memo_properties_xml(shapes: &[HwpMemoShape]) -> String {
    let shapes: Vec<&HwpMemoShape> = if shapes.is_empty() {
        Vec::new()
    } else {
        shapes.iter().collect()
    };
    if shapes.is_empty() {
        return "<hh:memoProperties itemCnt=\"0\"></hh:memoProperties>".to_string();
    }
    let mut out = format!("<hh:memoProperties itemCnt=\"{}\">", shapes.len());
    for shape in shapes {
        out.push_str(&format!(
            "<hh:memoPr id=\"{}\" width=\"{}\" lineType=\"{}\" lineWidth=\"{:.2} mm\" lineColor=\"{}\" fillColor=\"{}\" activeColor=\"{}\" memoType=\"{}\"/>",
            shape.id,
            shape.width.clamp(0, MAX_HW_MEMO_SHAPE_WIDTH),
            XmlSanitizer::escape(&shape.line_type),
            shape.line_width_mm.clamp(0.0, 5.0),
            parse_color_attr(Some(shape.line_color.clone()), "#000000"),
            parse_color_attr(Some(shape.fill_color.clone()), "#FFFF99"),
            parse_color_attr(Some(shape.active_color.clone()), "#FFFF00"),
            XmlSanitizer::escape(&shape.memo_type),
        ));
    }
    out.push_str("</hh:memoProperties>");
    out
}

fn replace_memo_properties(header_xml: &str, shapes: &[HwpMemoShape]) -> String {
    let block = memo_properties_xml(shapes);
    if let Some(start) = header_xml.find("<hh:memoProperties") {
        let tag_end = header_xml[start..].find('>').map(|i| start + i);
        if let Some(tag_end) = tag_end {
            if header_xml[start..=tag_end].trim_end().ends_with("/>") {
                let mut out = String::with_capacity(header_xml.len() + block.len());
                out.push_str(&header_xml[..start]);
                out.push_str(&block);
                out.push_str(&header_xml[tag_end + 1..]);
                return out;
            }
        }
        if let Some(end_rel) = header_xml[start..].find("</hh:memoProperties>") {
            let end = start + end_rel + "</hh:memoProperties>".len();
            let mut out = String::with_capacity(header_xml.len() + block.len());
            out.push_str(&header_xml[..start]);
            out.push_str(&block);
            out.push_str(&header_xml[end..]);
            return out;
        }
    }
    if let Some(pos) = header_xml.find("</hh:refList>") {
        let mut out = String::with_capacity(header_xml.len() + block.len());
        out.push_str(&header_xml[..pos]);
        out.push_str(&block);
        out.push_str(&header_xml[pos..]);
        return out;
    }
    if let Some(pos) = header_xml.find("</hh:head>") {
        let mut out = String::with_capacity(header_xml.len() + block.len());
        out.push_str(&header_xml[..pos]);
        out.push_str(&block);
        out.push_str(&header_xml[pos..]);
        return out;
    }
    format!("{header_xml}{block}")
}

fn memo_sub_list_xml(memo: &HwpMemo) -> String {
    let mut out = String::from(
        "<hp:subList id=\"\" textDirection=\"HORIZONTAL\" lineWrap=\"BREAK\" vertAlign=\"TOP\" linkListIDRef=\"0\" linkListNextIDRef=\"0\" textWidth=\"0\" textHeight=\"0\" hasTextRef=\"0\" hasNumRef=\"0\">",
    );
    let lines: Vec<&str> = memo.text.split('\n').collect();
    for (idx, line) in lines.iter().enumerate().take(MAX_HW_MEMO_LINES) {
        let pid = 900_000_000u32
            .saturating_add(memo.id.saturating_mul(1_024))
            .saturating_add(idx as u32);
        out.push_str(&format!(
            "<hp:p id=\"{pid}\" paraPrIDRef=\"0\" styleIDRef=\"0\" pageBreak=\"0\" columnBreak=\"0\" merged=\"0\"><hp:run charPrIDRef=\"0\"><hp:t>{}</hp:t></hp:run></hp:p>",
            XmlSanitizer::escape(&clean_control_chars(line, MAX_HW_MEMO_TEXT_BYTES))
        ));
    }
    out.push_str("</hp:subList>");
    out
}

fn build_memo_field_xml(fid: &str, memo: &HwpMemo) -> String {
    let author = XmlSanitizer::escape(&clean_control_chars(&memo.author, MAX_HW_MEMO_META_BYTES));
    let date = XmlSanitizer::escape(&clean_control_chars(
        memo.date.as_deref().unwrap_or(""),
        MAX_HW_MEMO_META_BYTES,
    ));
    format!(
        concat!(
            "<hp:fieldBegin id=\"{fid}\" type=\"MEMO\" name=\"\" editable=\"0\" dirty=\"1\" zorder=\"-1\" fieldid=\"{fid}\">",
            "<hp:parameters cnt=\"5\" name=\"\">",
            "<hp:stringParam name=\"Author\">{author}</hp:stringParam>",
            "<hp:stringParam name=\"CreateDateTime\">{date}</hp:stringParam>",
            "<hp:integerParam name=\"Number\">{number}</hp:integerParam>",
            "<hp:stringParam name=\"MemoShapeID\">{shape}</hp:stringParam>",
            "<hp:stringParam name=\"MemoShapeIDRef\">{shape}</hp:stringParam>",
            "</hp:parameters>{body}</hp:fieldBegin>"
        ),
        fid = XmlSanitizer::escape(fid),
        author = author,
        date = date,
        number = memo.number.max(1),
        shape = memo.shape_id.max(1),
        body = memo_sub_list_xml(memo),
    )
}

fn neutral_memo_field_xml(fid: &str) -> String {
    format!(
        "<hp:fieldBegin id=\"{fid}\" type=\"UNKNOWN\" name=\"\" editable=\"0\" dirty=\"0\" fieldid=\"{fid}\"></hp:fieldBegin>",
        fid = XmlSanitizer::escape(fid),
    )
}

fn patch_section_xml(
    xml: &str,
    memos: &[HwpMemo],
    _used: &mut HashMap<u32, bool>,
) -> Result<String, ConsorsOfficeError> {
    if memos.is_empty() {
        return Ok(xml.to_string());
    }
    let by_id: HashMap<u32, &HwpMemo> = memos.iter().map(|m| (m.id, m)).collect();
    let mut edits: Vec<(usize, usize, String)> = Vec::new();
    let mut reader = XmlReader::new(xml);
    let mut open_memo_field: Option<(usize, String, Option<HwpMemo>)> = None;
    while let Some(event) = reader.next() {
        match event? {
            XmlEvent::Start { name, attrs } => {
                if local_name(name) == "fieldBegin"
                    && attr(&attrs, "type")
                        .as_deref()
                        .map(|s| s.trim().to_ascii_uppercase())
                        .as_deref()
                        == Some("MEMO")
                {
                    let span = reader.last_event_span();
                    let fid = attr(&attrs, "id").unwrap_or_default().to_string();
                    let name_attr = attr(&attrs, "name").unwrap_or_default().to_string();
                    let chosen = name_attr
                        .strip_prefix("memo:")
                        .and_then(|rest| rest.trim().parse::<u32>().ok())
                        .and_then(|id| by_id.get(&id).copied())
                        .cloned();
                    open_memo_field = Some((span.start, fid, chosen));
                }
            }
            XmlEvent::End(name) if local_name(name) == "fieldBegin" => {
                if let Some((start, fid, chosen)) = open_memo_field.take() {
                    let end = reader.last_event_span().end;
                    let replacement = match chosen {
                        Some(memo) => build_memo_field_xml(&fid, &memo),
                        None => neutral_memo_field_xml(&fid),
                    };
                    edits.push((start, end, replacement));
                }
            }
            _ => {}
        }
    }
    if open_memo_field.is_some() {
        return Err(ConsorsOfficeError::CorruptedContainer(
            "HWPX 메모 필드의 끝을 찾지 못했습니다.".to_string(),
        ));
    }
    if edits.is_empty() {
        return Ok(xml.to_string());
    }
    let mut out = xml.to_string();
    for (start, end, replacement) in edits.into_iter().rev() {
        if end < start || end > out.len() {
            return Err(ConsorsOfficeError::CorruptedContainer(
                "HWPX 메모 필드 범위를 찾지 못했습니다.".to_string(),
            ));
        }
        out.replace_range(start..end, &replacement);
    }
    Ok(out)
}

/// Patches an exported HWPX package with the session memos and optional memo shape table.
pub fn patch_hwpx_with_memos(
    hwpx_bytes: &[u8],
    memos: &[HwpMemo],
    shapes: &[HwpMemoShape],
    write_shapes: bool,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let policy = ZipSecurityPolicy {
        max_single_entry_uncompressed_bytes: MAX_HWP_ENTRY_BYTES as u64,
        max_total_uncompressed_bytes: MAX_HWP_TOTAL_UNCOMPRESSED_BYTES as u64,
        max_compression_ratio: f64::INFINITY,
        ..ZipSecurityPolicy::default()
    };
    let entries = ZipArchiveCodec::unpack(hwpx_bytes, &policy)?;
    let mut used: HashMap<u32, bool> = HashMap::new();
    let mut ordered: Vec<(String, Vec<u8>)> = Vec::with_capacity(entries.len());
    let mut mimetype: Option<(String, Vec<u8>)> = None;
    for entry in entries {
        if entry.path == "mimetype" {
            mimetype = Some((entry.path.clone(), entry.data.clone()));
            continue;
        }
        let mut data = entry.data;
        if entry.path.eq_ignore_ascii_case("Contents/header.xml") {
            let xml = std::str::from_utf8(&data).map_err(|_| {
                ConsorsOfficeError::CorruptedContainer(
                    "HWPX header.xml이 UTF-8이 아닙니다.".to_string(),
                )
            })?;
            let patched = if write_shapes || !memos.is_empty() {
                replace_memo_properties(xml, shapes)
            } else {
                xml.to_string()
            };
            data = patched.into_bytes();
        } else if entry.path.starts_with("Contents/section")
            && entry.path.ends_with(".xml")
            && !memos.is_empty()
        {
            let xml = std::str::from_utf8(&data).map_err(|_| {
                ConsorsOfficeError::CorruptedContainer(format!(
                    "HWPX {}이 UTF-8이 아닙니다.",
                    entry.path
                ))
            })?;
            let patched = patch_section_xml(xml, memos, &mut used)?;
            data = patched.into_bytes();
        }
        ordered.push((entry.path, data));
    }
    if let Some(mt) = mimetype {
        ordered.insert(0, mt);
    }
    ZipArchiveCodec::pack_compressed(&ordered)
}

fn strip_memo_fields_from_paragraph(para: &mut crate::hwp_engine::rhwp_compat::model::Paragraph) {
    use crate::hwp_engine::rhwp_compat::model::{InlineControl, Run};
    let mut out: Vec<Run> = Vec::with_capacity(para.runs.len());
    for run in para.runs.drain(..) {
        let is_memo = matches!(
            &run.control,
            Some(InlineControl::Field(field)) if is_memo_field(field)
        );
        if is_memo {
            if let Some(InlineControl::Field(field)) = run.control {
                if !field.text.is_empty() {
                    out.push(Run::text(run.char_shape_id, field.text));
                }
            }
        } else {
            out.push(run);
        }
    }
    para.runs = out;
}

/// Memo anchor discovered from canonical memo fields, including its cell/text box path.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HwpMemoAnchor {
    pub section_index: usize,
    pub para_index: usize,
    pub start_char_idx: usize,
    pub end_char_idx: usize,
    pub path: Vec<HwpMemoPathEntry>,
}

fn scan_memo_anchors_in_paragraph(
    para: &crate::hwp_engine::rhwp_compat::model::Paragraph,
    section_idx: usize,
    para_idx: usize,
    path: &mut Vec<HwpMemoPathEntry>,
    anchors: &mut std::collections::BTreeMap<u32, HwpMemoAnchor>,
) {
    use crate::hwp_engine::rhwp_compat::model::InlineControl;
    let mut pos = 0usize;
    let mut table_ord = 0usize;
    let mut textbox_ord = 0usize;
    let mut footnote_ord = 0usize;
    for run in &para.runs {
        if !run.text.is_empty() {
            pos = pos.saturating_add(run.text.chars().count());
        }
        if let Some(control) = &run.control {
            match control {
                InlineControl::Field(field) => {
                    let len = field.text.chars().count();
                    if is_memo_field(field) {
                        if let Some(rest) = field.name.strip_prefix("memo:") {
                            if let Ok(id) = rest.parse::<u32>() {
                                anchors.insert(
                                    id,
                                    HwpMemoAnchor {
                                        section_index: section_idx,
                                        para_index: para_idx,
                                        start_char_idx: pos,
                                        end_char_idx: pos.saturating_add(len),
                                        path: path.clone(),
                                    },
                                );
                            }
                        }
                    }
                    if len > 0 {
                        pos = pos.saturating_add(len);
                    } else if !field.instruction.is_empty() {
                        pos = pos.saturating_add(field.instruction.chars().count());
                    }
                }
                InlineControl::Table(table) => {
                    let ci = table_ord;
                    table_ord += 1;
                    let cols = usize::from(table.col_count.max(1));
                    for (row_index, row) in table.rows.iter().enumerate() {
                        for cell in &row.cells {
                            let cell_index = row_index * cols + usize::from(cell.col);
                            for (cp_index, cp) in cell.paragraphs.iter().enumerate() {
                                path.push(HwpMemoPathEntry::Cell {
                                    control_index: ci,
                                    cell_index,
                                    para_index: cp_index,
                                });
                                scan_memo_anchors_in_paragraph(
                                    cp,
                                    section_idx,
                                    para_idx,
                                    path,
                                    anchors,
                                );
                                path.pop();
                            }
                        }
                    }
                }
                InlineControl::TextBox(tb) => {
                    let ci = textbox_ord;
                    textbox_ord += 1;
                    for (tp_index, tp) in tb.paragraphs.iter().enumerate() {
                        path.push(HwpMemoPathEntry::Textbox {
                            control_index: ci,
                            para_index: tp_index,
                        });
                        scan_memo_anchors_in_paragraph(tp, section_idx, para_idx, path, anchors);
                        path.pop();
                    }
                }
                InlineControl::Footnote(note) => {
                    let ci = footnote_ord;
                    footnote_ord += 1;
                    let kind = if note.is_endnote {
                        "endnote"
                    } else {
                        "footnote"
                    };
                    for (np_index, np) in note.paragraphs.iter().enumerate() {
                        path.push(HwpMemoPathEntry::Note {
                            kind: kind.to_string(),
                            control_index: ci,
                            note_para_index: np_index,
                        });
                        scan_memo_anchors_in_paragraph(np, section_idx, para_idx, path, anchors);
                        path.pop();
                    }
                    pos = pos.saturating_add(format!("[{}]", note.number).chars().count());
                }
                _ => {}
            }
        }
    }
}

/// Scans canonical memo fields across body paragraphs, table cells and text boxes.
pub fn collect_memo_anchors_with_path(
    doc: &crate::hwp_engine::rhwp_compat::model::Document,
) -> std::collections::BTreeMap<u32, HwpMemoAnchor> {
    let mut anchors = std::collections::BTreeMap::new();
    for (sec_idx, section) in doc.sections.iter().enumerate() {
        for (para_idx, para) in section.paragraphs.iter().enumerate() {
            let mut path = Vec::new();
            scan_memo_anchors_in_paragraph(para, sec_idx, para_idx, &mut path, &mut anchors);
        }
    }
    anchors
}

/// Maps memo ids to `(section, paragraph, start_char, end_char)` from canonical fields.
pub fn collect_memo_anchors(
    doc: &crate::hwp_engine::rhwp_compat::model::Document,
) -> std::collections::BTreeMap<u32, (usize, usize, usize, usize)> {
    collect_memo_anchors_with_path(doc)
        .into_iter()
        .map(|(id, anchor)| {
            (
                id,
                (
                    anchor.section_index,
                    anchor.para_index,
                    anchor.start_char_idx,
                    anchor.end_char_idx,
                ),
            )
        })
        .collect()
}

fn strip_memo_fields_recursive(para: &mut crate::hwp_engine::rhwp_compat::model::Paragraph) {
    use crate::hwp_engine::rhwp_compat::model::InlineControl;
    strip_memo_fields_from_paragraph(para);
    for run in &mut para.runs {
        match &mut run.control {
            Some(InlineControl::Table(table)) => {
                for row in &mut table.rows {
                    for cell in &mut row.cells {
                        for cp in &mut cell.paragraphs {
                            strip_memo_fields_recursive(cp);
                        }
                    }
                }
            }
            Some(InlineControl::TextBox(tb)) => {
                for tp in &mut tb.paragraphs {
                    strip_memo_fields_recursive(tp);
                }
            }
            Some(InlineControl::Footnote(note)) => {
                for np in &mut note.paragraphs {
                    strip_memo_fields_recursive(np);
                }
            }
            _ => {}
        }
    }
}

fn memo_target_paragraph_mut<'a>(
    doc: &'a mut crate::hwp_engine::rhwp_compat::model::Document,
    section_index: usize,
    para_index: usize,
    path: &[HwpMemoPathEntry],
) -> Option<&'a mut crate::hwp_engine::rhwp_compat::model::Paragraph> {
    use crate::hwp_engine::rhwp_compat::model::InlineControl;
    let mut current = doc
        .sections
        .get_mut(section_index)?
        .paragraphs
        .get_mut(para_index)?;
    for entry in path {
        match entry {
            HwpMemoPathEntry::Cell {
                control_index,
                cell_index,
                para_index: cell_para,
            } => {
                let table = current
                    .runs
                    .iter_mut()
                    .filter_map(|run| match &mut run.control {
                        Some(InlineControl::Table(table)) => Some(table.as_mut()),
                        _ => None,
                    })
                    .nth(*control_index)?;
                let cols = usize::from(table.col_count.max(1));
                let row = cell_index / cols;
                let col = cell_index % cols;
                let cell = table.cell_mut(row, col)?;
                current = cell.paragraphs.get_mut(*cell_para)?;
            }
            HwpMemoPathEntry::Textbox {
                control_index,
                para_index: tb_para,
            } => {
                let textbox = current
                    .runs
                    .iter_mut()
                    .filter_map(|run| match &mut run.control {
                        Some(InlineControl::TextBox(tb)) => Some(tb.as_mut()),
                        _ => None,
                    })
                    .nth(*control_index)?;
                current = textbox.paragraphs.get_mut(*tb_para)?;
            }
            HwpMemoPathEntry::Note {
                kind,
                control_index,
                note_para_index,
            } => {
                let want_endnote = kind.trim().eq_ignore_ascii_case("endnote");
                let note = current
                    .runs
                    .iter_mut()
                    .filter_map(|run| match &mut run.control {
                        Some(InlineControl::Footnote(note)) => Some(note.as_mut()),
                        _ => None,
                    })
                    .nth(*control_index)?;
                if note.is_endnote != want_endnote {
                    return None;
                }
                current = note.paragraphs.get_mut(*note_para_index)?;
            }
        }
    }
    Some(current)
}

/// Strips all memo field markers and wraps each memo range again at its saved anchor.
pub fn rebuild_memo_fields(
    doc: &mut crate::hwp_engine::rhwp_compat::model::Document,
    memos: &[HwpMemo],
) {
    for section in &mut doc.sections {
        for para in &mut section.paragraphs {
            strip_memo_fields_recursive(para);
        }
    }
    let mut sorted: Vec<&HwpMemo> = memos.iter().collect();
    sorted.sort_by_key(|m| {
        (
            m.section_index,
            m.para_index.unwrap_or(usize::MAX),
            std::cmp::Reverse(m.start_char_idx.unwrap_or(0)),
            m.id,
        )
    });
    for memo in sorted {
        let Some(para_idx) = memo.para_index else {
            continue;
        };
        let path = memo.path.clone().unwrap_or_default();
        let Some(para) = memo_target_paragraph_mut(doc, memo.section_index, para_idx, &path) else {
            continue;
        };
        let plain = para.plain_text();
        let total = plain.chars().count();
        let start = memo.start_char_idx.unwrap_or(0).min(total);
        let end = memo.end_char_idx.unwrap_or(start).max(start).min(total);
        wrap_paragraph_range(para, start, end, memo.id, &memo.author);
    }
}

fn run_visible_text(run: &crate::hwp_engine::rhwp_compat::model::Run) -> String {
    if !run.text.is_empty() {
        return run.text.clone();
    }
    if let Some(crate::hwp_engine::rhwp_compat::model::InlineControl::Field(field)) = &run.control {
        if !field.text.is_empty() {
            return field.text.clone();
        }
        if !field.instruction.is_empty() {
            return field.instruction.clone();
        }
    }
    String::new()
}

/// Inserts a canonical memo field marker wrapping text range `[start, end)` in `para`.
pub fn wrap_paragraph_range(
    para: &mut crate::hwp_engine::rhwp_compat::model::Paragraph,
    start: usize,
    end: usize,
    memo_id: u32,
    author: &str,
) {
    use crate::hwp_engine::rhwp_compat::model::{FieldControl, FieldKind, InlineControl, Run};

    let plain: Vec<char> = para.plain_text().chars().collect();
    let total = plain.len();
    let start = start.min(total);
    let end = end.max(start).min(total);
    let anchor_text: String = plain[start..end].iter().collect();
    let first_shape = para
        .runs
        .iter()
        .find(|r| !r.text.is_empty())
        .map_or(0, |r| r.char_shape_id);

    let make_field = || {
        Run::control(
            first_shape,
            InlineControl::Field(FieldControl {
                kind: FieldKind::Unknown("MEMO".to_string()),
                name: format!("memo:{memo_id}"),
                command: String::new(),
                instruction: String::new(),
                text: anchor_text.clone(),
            }),
        )
    };

    let mut new_runs: Vec<Run> = Vec::with_capacity(para.runs.len() + 1);
    let mut pos = 0usize;
    let mut inserted = false;
    let mut pending_text = String::new();
    let mut pending_shape = first_shape;

    let flush_text = |out: &mut Vec<Run>, pending: &mut String, shape: u16| {
        if !pending.is_empty() {
            out.push(Run::text(shape, std::mem::take(pending)));
        }
    };

    for run in para.runs.drain(..) {
        let is_memo_field = matches!(
            &run.control,
            Some(InlineControl::Field(field)) if is_memo_field(field)
        );
        if is_memo_field {
            let visible = run_visible_text(&run);
            let len = visible.chars().count();
            let run_start = pos;
            let run_end = pos + len;
            if run_start < end && start < run_end && !anchor_text.is_empty() {
                // Overlapping an existing memo: keep it intact rather than corrupting either range.
                flush_text(&mut new_runs, &mut pending_text, pending_shape);
                if !inserted && start <= pos {
                    new_runs.push(make_field());
                    inserted = true;
                }
                new_runs.push(run);
                pos = run_end;
                continue;
            }
            if !inserted && pos == start {
                flush_text(&mut new_runs, &mut pending_text, pending_shape);
                new_runs.push(make_field());
                inserted = true;
            }
            flush_text(&mut new_runs, &mut pending_text, pending_shape);
            new_runs.push(run);
            pos = run_end;
            continue;
        }
        if run.control.is_none() {
            let text_chars: Vec<char> = run.text.chars().collect();
            if text_chars.is_empty() {
                continue;
            }
            if !pending_text.is_empty() && pending_shape != run.char_shape_id {
                flush_text(&mut new_runs, &mut pending_text, pending_shape);
            }
            pending_shape = run.char_shape_id;
            for ch in text_chars {
                if !inserted && pos == start {
                    flush_text(&mut new_runs, &mut pending_text, pending_shape);
                    new_runs.push(make_field());
                    inserted = true;
                }
                if pos < start || pos >= end {
                    pending_text.push(ch);
                }
                pos += 1;
            }
            if !inserted && pos == start {
                flush_text(&mut new_runs, &mut pending_text, pending_shape);
                new_runs.push(make_field());
                inserted = true;
            }
            continue;
        }
        // Other controls have no text characters in this simple anchor model.
        flush_text(&mut new_runs, &mut pending_text, pending_shape);
        if !inserted && pos == start {
            new_runs.push(make_field());
            inserted = true;
        }
        new_runs.push(run);
    }
    flush_text(&mut new_runs, &mut pending_text, pending_shape);
    if !inserted {
        new_runs.push(make_field());
    }
    if new_runs.is_empty() {
        new_runs = vec![Run::text(first_shape, "")];
    }
    let _ = author;
    para.runs = new_runs;
}

/// Removes a memo field placeholder by id and restores its anchor text.
pub fn remove_memo_field(
    doc: &mut crate::hwp_engine::rhwp_compat::model::Document,
    section_index: usize,
    para_index: usize,
    memo_id: u32,
) -> bool {
    use crate::hwp_engine::rhwp_compat::model::{InlineControl, Run};
    let Some(section) = doc.sections.get_mut(section_index) else {
        return false;
    };
    let Some(para) = section.paragraphs.get_mut(para_index) else {
        return false;
    };
    let mut removed = false;
    let mut next_runs: Vec<Run> = Vec::with_capacity(para.runs.len());
    for run in para.runs.drain(..) {
        let matches = matches!(
            &run.control,
            Some(InlineControl::Field(field))
                if is_memo_field(field) && field.name == format!("memo:{memo_id}")
        );
        if matches {
            if let Some(InlineControl::Field(field)) = run.control {
                if !field.text.is_empty() {
                    next_runs.push(Run::text(run.char_shape_id, field.text));
                }
                removed = true;
            }
        } else {
            next_runs.push(run);
        }
    }
    para.runs = next_runs;
    removed
}

/// Removes the canonical memo field with `memo_id` wherever it currently lives.
fn remove_memo_field_recursive(
    para: &mut crate::hwp_engine::rhwp_compat::model::Paragraph,
    memo_id: u32,
) -> bool {
    use crate::hwp_engine::rhwp_compat::model::InlineControl;
    let mut removed = remove_memo_field_in_para(para, memo_id);
    for run in &mut para.runs {
        match &mut run.control {
            Some(InlineControl::Table(table)) => {
                for row in &mut table.rows {
                    for cell in &mut row.cells {
                        for cp in &mut cell.paragraphs {
                            removed |= remove_memo_field_recursive(cp, memo_id);
                        }
                    }
                }
            }
            Some(InlineControl::TextBox(tb)) => {
                for tp in &mut tb.paragraphs {
                    removed |= remove_memo_field_recursive(tp, memo_id);
                }
            }
            Some(InlineControl::Footnote(note)) => {
                for np in &mut note.paragraphs {
                    removed |= remove_memo_field_recursive(np, memo_id);
                }
            }
            _ => {}
        }
    }
    removed
}

pub fn remove_memo_field_by_id(
    doc: &mut crate::hwp_engine::rhwp_compat::model::Document,
    memo_id: u32,
) -> bool {
    let mut removed = false;
    for section in &mut doc.sections {
        for para in &mut section.paragraphs {
            if remove_memo_field_recursive(para, memo_id) {
                removed = true;
            }
        }
    }
    removed
}

fn remove_memo_field_in_para(
    para: &mut crate::hwp_engine::rhwp_compat::model::Paragraph,
    memo_id: u32,
) -> bool {
    use crate::hwp_engine::rhwp_compat::model::{InlineControl, Run};
    let mut removed = false;
    let mut next_runs: Vec<Run> = Vec::with_capacity(para.runs.len());
    for run in para.runs.drain(..) {
        let matches = matches!(
            &run.control,
            Some(InlineControl::Field(field))
                if is_memo_field(field) && field.name == format!("memo:{memo_id}")
        );
        if matches {
            if let Some(InlineControl::Field(field)) = run.control {
                if !field.text.is_empty() {
                    next_runs.push(Run::text(run.char_shape_id, field.text));
                }
                removed = true;
            }
        } else {
            next_runs.push(run);
        }
    }
    para.runs = next_runs;
    removed
}

/// Returns the canonical memo field ids currently present in a paragraph.
pub fn memo_field_ids_in_paragraph(
    para: &crate::hwp_engine::rhwp_compat::model::Paragraph,
) -> Vec<(u32, String)> {
    let mut out = Vec::new();
    for run in &para.runs {
        if let Some(crate::hwp_engine::rhwp_compat::model::InlineControl::Field(field)) =
            &run.control
        {
            if is_memo_field(field) {
                if let Some(rest) = field.name.strip_prefix("memo:") {
                    if let Ok(id) = rest.parse::<u32>() {
                        out.push((id, field.text.clone()));
                    }
                }
            }
        }
    }
    out
}

/// Normalizes and validates a shape update from the bridge.
pub fn validate_memo_shape(shape: &HwpMemoShape) -> Result<HwpMemoShape, ConsorsOfficeError> {
    if !(0.0..=5.0).contains(&shape.line_width_mm) || !shape.line_width_mm.is_finite() {
        return Err(ConsorsOfficeError::InvalidArgument(
            "메모 선 굵기는 0~5mm 범위여야 합니다.".to_string(),
        ));
    }
    for color in [&shape.line_color, &shape.fill_color, &shape.active_color] {
        let hex = color.trim().strip_prefix('#').unwrap_or(color.trim());
        if hex.len() != 6 || !hex.chars().all(|c| c.is_ascii_hexdigit()) {
            return Err(ConsorsOfficeError::InvalidArgument(
                "메모 색은 #RRGGBB 형식이어야 합니다.".to_string(),
            ));
        }
    }
    Ok(HwpMemoShape {
        id: shape.id.max(1),
        width: shape.width.clamp(0, MAX_HW_MEMO_SHAPE_WIDTH),
        line_type: validate_line_type(&shape.line_type),
        line_width_mm: (shape.line_width_mm * 100.0).round() / 100.0,
        line_color: parse_color_attr(Some(shape.line_color.clone()), "#000000"),
        fill_color: parse_color_attr(Some(shape.fill_color.clone()), "#FFFF99"),
        active_color: parse_color_attr(Some(shape.active_color.clone()), "#FFFF00"),
        memo_type: parse_memo_type(Some(shape.memo_type.clone())),
    })
}
