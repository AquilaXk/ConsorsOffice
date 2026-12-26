//! Images, equations, charts, page setup, and section helpers for `pages_engine` reading.

use std::borrow::Cow;
use std::collections::BTreeMap;

use pgx2::pgx2_model::{
    MSG_CHART_ARCHIVE, MSG_EQUATION_ARCHIVE, MSG_PACKAGE_METADATA, MSG_SHAPE_INFO, MSG_STORAGE,
};
use pgx2::pgx2_wire::{ArchiveObject, FieldValue, RawMessage};

use crate::decode_budget::DecodeBudget;
use crate::fast_map::FastU64Map;
use crate::rich_image::truncate_alt;
use crate::rich_image_probe::sniff_format;
use crate::{
    ConsorsOfficeError, RichAlignment, RichBinding, RichBindingKind, RichBlock, RichImage,
    RichPageMargins, RichPaper, RichParagraph, RichRun, RichTable, XmlSanitizer,
    MAX_IMAGES_PER_DOCUMENT, MAX_IMAGE_BYTES, MAX_PAGE_MARGIN_TWIPS, MAX_TOTAL_IMAGE_BYTES,
};

use super::read_style::TWIPS_PER_POINT;
use super::read_table::{format_iso_date, MAX_TABLE_CELLS, MAX_TABLE_COLS, MAX_TABLE_ROWS};
use super::wire_ext::{
    decode_ref_bytes, msg_f32_any, msg_opt_string, msg_ref, msg_sub, msg_subs, msg_text,
    ObjectIndex,
};

const DATA_DIR: &str = "Data/";
const EMU_PER_POINT: f32 = 12_700.0;
const MAX_SUPER_DEPTH: usize = 6;
const MAX_EQUATION_BYTES: usize = 64 * 1024;
const ANNOTATION_CLOSE_TAG: &str = "</annotation>";
const CELL_OVERHEAD: usize = 16;

pub(crate) const DEFAULT_BODY_WIDTH_PT: f32 = 481.89;
pub(crate) const DEFAULT_BODY_HEIGHT_PT: f32 = 728.50;
pub(crate) const CROPPED: &str = "자른 그림(전체 그림으로 가져옴)";
const UNSUPPORTED_FORMAT: &str = "지원하지 않는 형식의 그림";

pub(crate) const MSG_CAPTION_INFO: u32 = 633;
pub(crate) const MSG_CHART_LEGACY: u32 = 5000;
pub(crate) const MSG_CHART_GRID_LEGACY: u32 = 5002;
pub(crate) const MSG_CHART_ARCHIVE_LEGACY: u32 = 10_821;

pub(crate) enum PageImage {
    Picture { image: RichImage, cropped: bool },
    Skipped(&'static str),
}

/// Resolves picture drawables against `PagesPackage::raw_assets` and enforces document limits.
pub(crate) struct PageImages<'a> {
    objects: &'a ObjectIndex<'a>,
    files: &'a BTreeMap<String, Vec<u8>>,
    names: Option<FastU64Map<String>>,
    count: usize,
    bytes: usize,
}

impl<'a> PageImages<'a> {
    pub(crate) fn new(objects: &'a ObjectIndex<'a>, files: &'a BTreeMap<String, Vec<u8>>) -> Self {
        Self {
            objects,
            files,
            names: None,
            count: 0,
            bytes: 0,
        }
    }

    fn file_name(&mut self, data_id: u64) -> Option<&str> {
        let objects = self.objects;
        self.names
            .get_or_insert_with(|| collect_file_names(objects))
            .get(&data_id)
            .map(String::as_str)
    }

    pub(crate) fn release(&mut self, picture: &RichImage) {
        self.count = self.count.saturating_sub(1);
        self.bytes = self.bytes.saturating_sub(picture.bytes().len());
    }

    pub(crate) fn has_supported_raster(&mut self, obj: &ArchiveObject) -> bool {
        let Some(msg) = obj.primary_message() else {
            return false;
        };
        let Some(data_id) = msg_sub(msg, 11)
            .ok()
            .flatten()
            .and_then(|d| d.get_varint(1))
        else {
            return false;
        };
        let Some(name) = self.file_name(data_id).map(str::to_string) else {
            return false;
        };
        let Some(bytes) = self.files.get(&format!("{DATA_DIR}{name}")) else {
            return false;
        };
        bytes.len() <= MAX_IMAGE_BYTES && sniff_format(bytes).is_some()
    }

    pub(crate) fn read_with_fallback_alt(
        &mut self,
        obj: &ArchiveObject,
        fallback_alt: Option<&str>,
    ) -> Result<PageImage, ConsorsOfficeError> {
        let Some(msg) = obj.primary_message() else {
            return Ok(PageImage::Skipped("읽을 수 없는 그림"));
        };
        let Some(data_id) = msg_sub(msg, 11)?.and_then(|d| d.get_varint(1)) else {
            return Ok(PageImage::Skipped("그림 데이터 참조가 없는 그림"));
        };
        let Some(name) = self.file_name(data_id).map(str::to_string) else {
            return Ok(PageImage::Skipped("파일 이름을 찾을 수 없는 그림"));
        };
        let Some(bytes) = self.files.get(&format!("{DATA_DIR}{name}")) else {
            return Ok(PageImage::Skipped("파일이 없는 그림"));
        };
        if bytes.len() > MAX_IMAGE_BYTES {
            return Ok(PageImage::Skipped("크기 한도를 넘은 그림"));
        }
        self.count += 1;
        self.bytes = self.bytes.saturating_add(bytes.len());
        if self.count > MAX_IMAGES_PER_DOCUMENT || self.bytes > MAX_TOTAL_IMAGE_BYTES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "Pages 그림이 문서당 한도(개수·합계 크기)를 넘었습니다.".to_string(),
            ));
        }
        if sniff_format(bytes).is_none() {
            return Ok(PageImage::Skipped(UNSUPPORTED_FORMAT));
        }
        let mut alt = image_description(msg);
        if alt.is_empty() {
            if let Some(fb) = fallback_alt {
                alt = truncate_alt(fb.trim().to_string());
            }
        }
        let Ok(mut image) = RichImage::new(bytes.clone(), alt) else {
            return Ok(PageImage::Skipped("손상되었거나 한도를 넘은 PNG·JPEG 그림"));
        };
        if let Some((w, h)) = image_display_size_emu(msg) {
            let _ = image.set_display_emu(w, h);
        }
        Ok(PageImage::Picture {
            image,
            cropped: msg.get_bytes(5).is_some(),
        })
    }
}

fn collect_file_names(objects: &ObjectIndex<'_>) -> FastU64Map<String> {
    let mut names = FastU64Map::default();
    for obj in objects.objects.values() {
        if obj.primary_type() != Some(MSG_PACKAGE_METADATA) {
            continue;
        }
        let Some(meta) = obj.primary_message() else {
            continue;
        };
        let Ok(infos) = msg_subs(meta, 4) else {
            continue;
        };
        for info in infos {
            let name = msg_opt_string(&info, 4)
                .filter(|n| !n.is_empty())
                .or_else(|| msg_opt_string(&info, 3));
            if let (Some(id), Some(name)) = (info.get_varint(1), name) {
                names.insert(id, name);
            }
        }
    }
    names
}

fn image_description(msg: &RawMessage) -> String {
    let text = msg_sub(msg, 1)
        .ok()
        .flatten()
        .and_then(|d| msg_opt_string(&d, 8))
        .unwrap_or_default();
    truncate_alt(text).trim().to_string()
}

fn image_display_size_emu(msg: &RawMessage) -> Option<(u64, u64)> {
    let size = msg_sub(msg, 1)
        .ok()??
        .get_bytes(1)
        .and_then(|b| RawMessage::decode(b).ok())?
        .get_bytes(2)
        .and_then(|b| RawMessage::decode(b).ok())?;
    let to_emu = |pt: f32| (pt.is_finite() && pt >= 1.0).then_some((pt * EMU_PER_POINT) as u64);
    Some((to_emu(size.get_f32(1)?)?, to_emu(size.get_f32(2)?)?))
}

fn enforce_equation_cap(len: usize) -> Result<(), ConsorsOfficeError> {
    if len > MAX_EQUATION_BYTES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
            "Pages 방정식 문자열 크기 한도(64KiB) 초과".to_string(),
        ));
    }
    Ok(())
}

fn is_mathml(source: &str) -> bool {
    let trimmed = source.trim_start();
    let body = if let Some(after_decl) = trimmed.strip_prefix("<?xml") {
        after_decl
            .find("?>")
            .map_or(trimmed, |idx| after_decl[idx + 2..].trim_start())
    } else {
        trimmed
    };
    body.get(..5)
        .is_some_and(|head| head.eq_ignore_ascii_case("<math"))
}

fn find_ascii_ci(haystack: &str, needle: &str) -> Option<usize> {
    let h = haystack.as_bytes();
    let n = needle.as_bytes();
    if n.is_empty() || h.len() < n.len() {
        return None;
    }
    h.windows(n.len()).position(|w| w.eq_ignore_ascii_case(n))
}

fn strip_mathml_tags(xml: &str) -> String {
    let mut visible = String::with_capacity(xml.len());
    let bytes = xml.as_bytes();
    let mut pos = 0usize;
    while pos < bytes.len() {
        if bytes[pos] == b'<' {
            let tag_rest = &xml[pos + 1..];
            if !visible.trim().is_empty()
                && tag_rest
                    .get(..10)
                    .is_some_and(|head| head.eq_ignore_ascii_case("annotation"))
            {
                if let Some(end_rel) = find_ascii_ci(&xml[pos..], ANNOTATION_CLOSE_TAG) {
                    pos += end_rel + ANNOTATION_CLOSE_TAG.len();
                    continue;
                }
            }
            match xml[pos..].find('>') {
                Some(close_rel) => pos += close_rel + 1,
                None => break,
            }
        } else {
            let next_tag = xml[pos..].find('<').map_or(xml.len(), |rel| pos + rel);
            visible.push_str(&xml[pos..next_tag]);
            pos = next_tag;
        }
    }
    XmlSanitizer::unescape(&visible)
}

pub(crate) fn collapse_inline_whitespace(source: &str, skip_char: impl Fn(char) -> bool) -> String {
    let mut out = String::with_capacity(source.len());
    let mut prev_space = false;
    for ch in source.chars() {
        if skip_char(ch) {
            continue;
        }
        if matches!(ch, '\n' | '\r' | '\t' | '\u{2028}' | ' ') {
            if !prev_space && !out.is_empty() {
                out.push(' ');
                prev_space = true;
            }
        } else if !ch.is_control() {
            if out.is_empty() && ch.is_whitespace() {
                continue;
            }
            out.push(ch);
            prev_space = false;
        }
    }
    let trimmed_len = out.trim_end().len();
    out.truncate(trimmed_len);
    out
}

pub(crate) fn clean_equation_text(source: &str) -> String {
    let body: Cow<'_, str> = if is_mathml(source) {
        Cow::Owned(strip_mathml_tags(source))
    } else {
        Cow::Borrowed(source)
    };
    collapse_inline_whitespace(&body, |_| false)
}

fn extract_equation_candidate(raw: &[u8]) -> Result<Option<String>, ConsorsOfficeError> {
    enforce_equation_cap(raw.len())?;
    if raw.is_empty() {
        return Ok(None);
    }
    if let Ok(sub) = RawMessage::decode(raw) {
        for field_no in [1u32, 2] {
            if let Some(inner) = sub.get_bytes(field_no) {
                enforce_equation_cap(inner.len())?;
                if let Ok(s) = std::str::from_utf8(inner) {
                    let cleaned = clean_equation_text(s);
                    if !cleaned.is_empty() {
                        return Ok(Some(cleaned));
                    }
                }
            }
        }
    }
    if let Ok(s) = std::str::from_utf8(raw) {
        let cleaned = clean_equation_text(s);
        if !cleaned.is_empty() {
            return Ok(Some(cleaned));
        }
    }
    Ok(None)
}

pub(crate) fn is_image_equation(msg: &RawMessage) -> bool {
    msg.fields
        .iter()
        .any(|f| (100..=103).contains(&f.field_number))
}

pub(crate) fn image_equation_text(msg: &RawMessage) -> Result<Option<String>, ConsorsOfficeError> {
    for field in &msg.fields {
        if !(100..=103).contains(&field.field_number) {
            continue;
        }
        if let FieldValue::LengthDelimited(raw) = &field.value {
            if let Some(found) = extract_equation_candidate(raw)? {
                return Ok(Some(found));
            }
        }
    }
    Ok(None)
}

pub(crate) fn standalone_equation_text(
    obj: &ArchiveObject,
) -> Result<Option<String>, ConsorsOfficeError> {
    if obj.primary_type() != Some(MSG_EQUATION_ARCHIVE) {
        return Ok(None);
    }
    let Some(msg) = obj.primary_message() else {
        return Ok(None);
    };
    for field_no in [2u32, 3, 4] {
        for raw in msg.get_all_bytes(field_no) {
            if let Some(found) = extract_equation_candidate(raw)? {
                return Ok(Some(found));
            }
        }
    }
    let mut cur = msg.clone();
    for _ in 0..MAX_SUPER_DEPTH {
        if let Some(desc) = cur.get_bytes(8) {
            enforce_equation_cap(desc.len())?;
            if let Ok(s) = std::str::from_utf8(desc) {
                let cleaned = clean_equation_text(s);
                if !cleaned.is_empty() {
                    return Ok(Some(cleaned));
                }
            }
        }
        let Some(next) = msg_sub(&cur, 1)? else {
            break;
        };
        cur = next;
    }
    Ok(None)
}

const CHART_TYPE_LABELS: [&str; 28] = [
    "미지정",
    "세로 막대형",
    "가로 막대형",
    "꺾은선형",
    "영역형",
    "원형",
    "누적 세로 막대형",
    "누적 가로 막대형",
    "누적 영역형",
    "분산형",
    "혼합형",
    "이중 축형",
    "3D 세로 막대형",
    "3D 가로 막대형",
    "3D 꺾은선형",
    "3D 영역형",
    "3D 원형",
    "3D 누적 세로 막대형",
    "3D 누적 가로 막대형",
    "3D 누적 영역형",
    "대화형 세로 막대형",
    "대화형 가로 막대형",
    "거품형",
    "대화형 분산형",
    "대화형 거품형",
    "도넛형",
    "3D 도넛형",
    "방사형",
];

fn chart_type_label(kind: u64) -> Cow<'static, str> {
    match usize::try_from(kind)
        .ok()
        .and_then(|idx| CHART_TYPE_LABELS.get(idx).copied())
    {
        Some(label) => Cow::Borrowed(label),
        None => Cow::Owned(format!("유형 {kind}")),
    }
}

fn format_chart_number(v: f64) -> String {
    if !v.is_finite() {
        return String::new();
    }
    let normalized = if v == 0.0 { 0.0 } else { v };
    if normalized.fract() == 0.0 && normalized.abs() < 1e15 {
        format!("{}", normalized as i64)
    } else {
        normalized.to_string()
    }
}

fn normalize_label(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        if matches!(ch, '\n' | '\r' | '\u{2028}') {
            if !out.is_empty() {
                out.push(' ');
            }
        } else if !ch.is_control() && ch != '\u{FFFC}' && ch != '\u{E}' {
            if out.is_empty() && ch.is_whitespace() {
                continue;
            }
            out.push(ch);
        }
    }
    let trimmed_len = out.trim_end().len();
    out.truncate(trimmed_len);
    out
}

fn decode_label_bytes(raw: &[u8]) -> String {
    match std::str::from_utf8(raw) {
        Ok(s) => normalize_label(s),
        Err(_) => normalize_label(&String::from_utf8_lossy(raw)),
    }
}

fn decode_grid_value(raw: &[u8]) -> Result<String, ConsorsOfficeError> {
    if raw.is_empty() {
        return Ok(String::new());
    }
    let val = RawMessage::decode(raw).map_err(super::map_wire_error)?;
    if let Some(num) = val.get_f64(1) {
        return Ok(format_chart_number(num));
    }
    if let Some(secs) = val.get_f64(4).or_else(|| val.get_f64(2)) {
        return Ok(format_iso_date(secs).unwrap_or_default());
    }
    if let Some(dur) = val.get_f64(3) {
        let formatted = format_chart_number(dur);
        return Ok(if formatted.is_empty() {
            String::new()
        } else {
            format!("{formatted}s")
        });
    }
    Ok(String::new())
}

fn resolve_label_object(objects: &ObjectIndex<'_>, obj_id: u64) -> Option<String> {
    let obj = objects.get(obj_id)?;
    let st_msg = match obj.primary_type()? {
        MSG_STORAGE => obj.primary_message()?,
        MSG_CAPTION_INFO | MSG_SHAPE_INFO => {
            let sid = msg_ref(obj.primary_message()?, 2)?;
            objects.get_typed(sid, MSG_STORAGE)?.primary_message()?
        }
        _ => return None,
    };
    let text = msg_text(st_msg, 3).ok()?;
    let cleaned = normalize_label(&text);
    (!cleaned.is_empty()).then_some(cleaned)
}

fn chart_title_and_caption(
    objects: &ObjectIndex<'_>,
    drawable_msg: &RawMessage,
) -> (Option<String>, Option<String>) {
    let mut title = None;
    let mut caption = None;
    let mut desc = None;
    let mut cur = drawable_msg.clone();
    for _ in 0..MAX_SUPER_DEPTH {
        if title.is_none() && cur.get_varint(12) != Some(1) {
            title = msg_ref(&cur, 10).and_then(|id| resolve_label_object(objects, id));
        }
        if caption.is_none() && cur.get_varint(13) != Some(1) {
            caption = msg_ref(&cur, 11).and_then(|id| resolve_label_object(objects, id));
        }
        if desc.is_none() {
            desc = msg_opt_string(&cur, 8)
                .map(|s| normalize_label(&s))
                .filter(|s| !s.is_empty());
        }
        let Ok(Some(next)) = msg_sub(&cur, 1) else {
            break;
        };
        cur = next;
    }
    (title, caption.or(desc))
}

/// Decodes a chart archive (`5021`, `5000`, `10821`) into heading + table (+ caption) blocks.
pub(crate) fn read_chart_blocks(
    objects: &ObjectIndex<'_>,
    obj: &ArchiveObject,
    table_budget: &mut super::read_table::TableBudget,
    text_budget: &mut DecodeBudget,
) -> Result<Option<Vec<RichBlock>>, ConsorsOfficeError> {
    let Some(type_id) = obj.primary_type() else {
        return Ok(None);
    };
    if !matches!(
        type_id,
        MSG_CHART_ARCHIVE | MSG_CHART_LEGACY | MSG_CHART_ARCHIVE_LEGACY
    ) {
        return Ok(None);
    }
    let Some(drawable_msg) = obj.primary_message() else {
        return Ok(None);
    };

    // First try pgx2's `10000` extension or legacy 5000 fields.
    let chart_msg = match msg_sub(drawable_msg, 10_000)? {
        Some(ext) => ext,
        None if type_id == MSG_CHART_LEGACY && !drawable_msg.fields.is_empty() => {
            drawable_msg.clone()
        }
        None => {
            if let Ok(charts) =
                pgx2::pgx2_model::decode_all_charts(&BTreeMap::new(), &objects.to_btree())
            {
                if let Some(ch) = charts.into_iter().find(|c| {
                    c.chart_id == obj.id
                        && (!c.spec.title.trim().is_empty()
                            || !c.spec.categories.is_empty()
                            || !c.spec.series.is_empty())
                }) {
                    return Ok(Some(pages_chart_to_blocks(&ch, table_budget, text_budget)?));
                }
            }
            return Ok(None);
        }
    };

    let grid_msg = match chart_msg.get_bytes(7) {
        Some(grid_raw) if !grid_raw.is_empty() => {
            if type_id == MSG_CHART_LEGACY {
                if let Some(grid_obj) = decode_ref_bytes(grid_raw)
                    .and_then(|id| objects.get_typed(id, MSG_CHART_GRID_LEGACY))
                {
                    grid_obj.primary_message().cloned()
                } else {
                    Some(RawMessage::decode(grid_raw).map_err(super::map_wire_error)?)
                }
            } else {
                Some(RawMessage::decode(grid_raw).map_err(super::map_wire_error)?)
            }
        }
        _ => None,
    };

    let grid = match grid_msg {
        Some(gm) => decode_chart_grid(&gm, table_budget, text_budget)?,
        None => None,
    };
    let (title, caption) = chart_title_and_caption(objects, drawable_msg);
    let kind_label = chart_msg.get_varint(1).map(chart_type_label);

    if grid.is_none() && title.is_none() && caption.is_none() {
        return Ok(None);
    }

    let heading_text = match (title, kind_label) {
        (Some(t), Some(k)) => format!("차트: {t} ({k})"),
        (Some(t), None) => format!("차트: {t}"),
        (None, Some(k)) => format!("차트 ({k})"),
        (None, None) => "차트".to_string(),
    };
    text_budget.charge(heading_text.len(), "Pages 차트 제목")?;
    let mut out = vec![RichBlock::Paragraph(Box::new(RichParagraph {
        runs: vec![RichRun::plain(heading_text)],
        heading_level: 3,
        ..RichParagraph::default()
    }))];
    if let Some(rows) = grid {
        out.push(RichBlock::Table(RichTable::from(rows)));
    }
    if let Some(cap) = caption {
        text_budget.charge(cap.len(), "Pages 차트 설명")?;
        out.push(RichBlock::Paragraph(Box::new(RichParagraph {
            runs: vec![RichRun::plain(cap)],
            caption: true,
            ..RichParagraph::default()
        })));
    }
    Ok(Some(out))
}

fn pages_chart_to_blocks(
    ch: &pgx2::pgx2_model::PagesChart,
    table_budget: &mut super::read_table::TableBudget,
    text_budget: &mut DecodeBudget,
) -> Result<Vec<RichBlock>, ConsorsOfficeError> {
    let title = if ch.spec.title.trim().is_empty() {
        "차트".to_string()
    } else {
        format!("차트: {}", ch.spec.title.trim())
    };
    text_budget.charge(title.len(), "Pages 차트 제목")?;
    let mut out = vec![RichBlock::Paragraph(Box::new(RichParagraph {
        runs: vec![RichRun::plain(title)],
        heading_level: 3,
        ..RichParagraph::default()
    }))];
    if !ch.spec.categories.is_empty() || !ch.spec.series.is_empty() {
        let cols = ch.spec.series.len().saturating_add(1).min(MAX_TABLE_COLS);
        let rows = ch
            .spec
            .categories
            .len()
            .saturating_add(1)
            .min(MAX_TABLE_ROWS);
        table_budget.charge_table()?;
        table_budget.charge_cells(rows * cols)?;
        let mut grid = vec![vec![String::new(); cols]; rows];
        for (s_idx, s) in ch
            .spec
            .series
            .iter()
            .take(cols.saturating_sub(1))
            .enumerate()
        {
            grid[0][s_idx + 1] = s.name.clone();
        }
        for (c_idx, cat) in ch
            .spec
            .categories
            .iter()
            .take(rows.saturating_sub(1))
            .enumerate()
        {
            grid[c_idx + 1][0] = cat.clone();
            for (s_idx, s) in ch
                .spec
                .series
                .iter()
                .take(cols.saturating_sub(1))
                .enumerate()
            {
                if let Some(&v) = s.values.get(c_idx) {
                    grid[c_idx + 1][s_idx + 1] = format_chart_number(v);
                }
            }
        }
        out.push(RichBlock::Table(RichTable::from(grid)));
    }
    Ok(out)
}

fn decode_chart_grid(
    grid_msg: &RawMessage,
    table_budget: &mut super::read_table::TableBudget,
    text_budget: &mut DecodeBudget,
) -> Result<Option<Vec<Vec<String>>>, ConsorsOfficeError> {
    let raw_row_names = grid_msg.get_all_bytes(1);
    let raw_col_names = grid_msg.get_all_bytes(2);
    let raw_rows = grid_msg.get_all_bytes(3);
    if raw_row_names.is_empty() && raw_col_names.is_empty() && raw_rows.is_empty() {
        return Ok(None);
    }
    let data_rows = raw_rows.len().max(raw_row_names.len());
    if data_rows > MAX_TABLE_ROWS {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
            "Pages 차트 격자 행 수 한도 초과".to_string(),
        ));
    }
    if raw_col_names.len() > MAX_TABLE_COLS {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
            "Pages 차트 격자 열 수 한도 초과".to_string(),
        ));
    }

    let mut parsed_rows: Vec<Vec<Vec<u8>>> = Vec::with_capacity(raw_rows.len());
    let mut max_row_cols = 0usize;
    for row_bytes in raw_rows {
        if row_bytes.is_empty() {
            parsed_rows.push(Vec::new());
            continue;
        }
        let row_msg = RawMessage::decode(row_bytes).map_err(super::map_wire_error)?;
        let cells: Vec<Vec<u8>> = row_msg
            .get_all_bytes(1)
            .into_iter()
            .map(ToOwned::to_owned)
            .collect();
        if cells.len() > MAX_TABLE_COLS {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "Pages 차트 격자 열 수 한도 초과".to_string(),
            ));
        }
        max_row_cols = max_row_cols.max(cells.len());
        parsed_rows.push(cells);
    }

    let data_cols = raw_col_names.len().max(max_row_cols);
    let has_row_header = !raw_row_names.is_empty();
    let has_col_header = !raw_col_names.is_empty();
    let total_rows = data_rows + usize::from(has_col_header);
    let total_cols = data_cols + usize::from(has_row_header);
    if total_rows == 0 || total_cols == 0 {
        return Ok(None);
    }
    if total_rows > MAX_TABLE_ROWS || total_cols > MAX_TABLE_COLS {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
            "Pages 차트 격자 크기 한도 초과".to_string(),
        ));
    }
    let cells = total_rows
        .checked_mul(total_cols)
        .filter(|&n| n <= MAX_TABLE_CELLS)
        .ok_or_else(|| {
            ConsorsOfficeError::ResourceBudgetExceeded(
                "Pages 차트 격자 셀 수 한도 초과".to_string(),
            )
        })?;
    table_budget.charge_table()?;
    table_budget.charge_cells(cells)?;

    let mut out = Vec::with_capacity(total_rows);
    if has_col_header {
        let mut hdr = Vec::with_capacity(total_cols);
        if has_row_header {
            hdr.push(String::new());
        }
        for c in 0..data_cols {
            let label = raw_col_names
                .get(c)
                .map_or_else(String::new, |b| decode_label_bytes(b));
            text_budget.charge(label.len() + CELL_OVERHEAD, "Pages 차트 열 제목")?;
            hdr.push(label);
        }
        out.push(hdr);
    }
    for r in 0..data_rows {
        let mut row = Vec::with_capacity(total_cols);
        if has_row_header {
            let label = raw_row_names
                .get(r)
                .map_or_else(String::new, |b| decode_label_bytes(b));
            text_budget.charge(label.len() + CELL_OVERHEAD, "Pages 차트 행 제목")?;
            row.push(label);
        }
        let cells_raw = parsed_rows.get(r).map(Vec::as_slice).unwrap_or(&[]);
        for c in 0..data_cols {
            let val = match cells_raw.get(c) {
                Some(raw) => decode_grid_value(raw)?,
                None => String::new(),
            };
            text_budget.charge(val.len() + CELL_OVERHEAD, "Pages 차트 값")?;
            row.push(val);
        }
        out.push(row);
    }
    Ok(Some(out))
}

/// Paper dimensions, margins, binding mode, and effective text body dimensions.
#[derive(Debug, Clone, Copy)]
pub(crate) struct PageSetupResult {
    pub paper: Option<RichPaper>,
    pub margins: Option<RichPageMargins>,
    pub binding: RichBinding,
    pub body_width_pt: f32,
    pub body_height_pt: f32,
}

fn pt_to_u32_twips(pt: f32) -> Option<u32> {
    if !pt.is_finite() || pt < 0.0 {
        return None;
    }
    let twips = (pt * TWIPS_PER_POINT).round();
    if twips > MAX_PAGE_MARGIN_TWIPS as f32 {
        return None;
    }
    Some(twips as u32)
}

fn read_opt_margin(root_msg: &RawMessage, field: u32, fallback: u32) -> Option<u32> {
    match msg_f32_any(root_msg, field) {
        Some(v) => pt_to_u32_twips(v),
        None => Some(fallback),
    }
}

pub(crate) fn read_page_setup(root_msg: &RawMessage, facing_pages: bool) -> PageSetupResult {
    let binding = RichBinding {
        kind: if facing_pages {
            RichBindingKind::Duplex
        } else {
            RichBindingKind::Single
        },
        gutter: 0,
    };
    let width_tw = msg_f32_any(root_msg, 30).and_then(pt_to_u32_twips);
    let height_tw = msg_f32_any(root_msg, 31).and_then(pt_to_u32_twips);
    if let (Some(width), Some(height)) = (width_tw, height_tw) {
        if width > 0 && height > 0 {
            let paper = RichPaper { width, height };
            let def = RichPageMargins::PAGES_DEFAULT;
            let margins = (|| {
                Some(RichPageMargins {
                    left: read_opt_margin(root_msg, 32, def.left)?,
                    right: read_opt_margin(root_msg, 33, def.right)?,
                    top: read_opt_margin(root_msg, 34, def.top)?,
                    bottom: read_opt_margin(root_msg, 35, def.bottom)?,
                    header: read_opt_margin(root_msg, 36, def.header)?,
                    footer: read_opt_margin(root_msg, 37, def.footer)?,
                })
            })();
            if let Some(margins) = margins {
                if paper.holds_bound(&margins, binding) {
                    let body_width_pt =
                        (paper.width - margins.left - margins.right) as f32 / TWIPS_PER_POINT;
                    let body_height_pt =
                        (paper.height - margins.top - margins.bottom) as f32 / TWIPS_PER_POINT;
                    return PageSetupResult {
                        paper: Some(paper),
                        margins: Some(margins),
                        binding,
                        body_width_pt,
                        body_height_pt,
                    };
                }
            }
        }
    }
    PageSetupResult {
        paper: None,
        margins: None,
        binding,
        body_width_pt: DEFAULT_BODY_WIDTH_PT,
        body_height_pt: DEFAULT_BODY_HEIGHT_PT,
    }
}

pub(crate) fn indexed_template_storages(
    list: &RawMessage,
    field: u32,
) -> Vec<(Option<RichAlignment>, u64)> {
    let raw_entries = list.get_all_bytes(field);
    let has_three_zones = raw_entries.len() <= 3;
    raw_entries
        .into_iter()
        .enumerate()
        .filter_map(|(idx, raw)| {
            let target = decode_ref_bytes(raw).filter(|id| *id != 0)?;
            let zone = if has_three_zones {
                match idx {
                    0 => Some(RichAlignment::Left),
                    1 => Some(RichAlignment::Center),
                    2 => Some(RichAlignment::Right),
                    _ => None,
                }
            } else {
                None
            };
            Some((zone, target))
        })
        .collect()
}

pub(crate) fn drawable_origin(msg: &RawMessage) -> Option<(f32, f32)> {
    let mut cur = msg.clone();
    for _ in 0..MAX_SUPER_DEPTH {
        let inner = msg_sub(&cur, 1).ok().flatten()?;
        if let Some(pos) = msg_sub(&inner, 1).ok().flatten() {
            if let (Some(x), Some(y)) = (pos.get_f32(1), pos.get_f32(2)) {
                return Some((x, y));
            }
        }
        cur = inner;
    }
    None
}
