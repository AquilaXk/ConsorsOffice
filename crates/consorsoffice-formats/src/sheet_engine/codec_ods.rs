//! OpenDocument Spreadsheet (`.ods`) parity adapter backed by `xlsx6::formats::ods_extended`.

use std::collections::HashMap;

use xlsx6::formats::{
    excel_formula_to_openformula, export_ods_with_extras, import_ods_with_extras,
    openformula_to_excel_full, OdsShapeSpec, OdsWorkbookExtras,
};
use xlsx6::grid::{CellAddr, SheetId};

use crate::xml_stream::{local_name, XmlEvent, XmlReader};
use crate::{
    CellLink, CellValueKind, ConsorsOfficeError, OdsUnpacked, SheetFloatingShape, SheetStyling,
    XlsxFormulaCache, XmlSanitizer, ZipArchiveCodec, ZipSecurityPolicy,
};

use super::codec_xlsx::{
    build_xlsx6_workbook, ensure_openable_zip_ratio, extract_from_xlsx6_workbook,
    is_safe_link_on_open,
};
use super::{consorsoffice_ooxml_limits, map_engine_error, map_ooxml_error};

/// Translates spreadsheet A1 formula syntax to ODF 1.3 OpenFormula via `xlsx6`.
pub fn to_open_formula(formula: &str) -> String {
    excel_formula_to_openformula(formula)
}

/// Translates ODF 1.3 OpenFormula syntax to canonical spreadsheet A1 syntax via `xlsx6`.
pub fn from_open_formula(formula: &str) -> String {
    openformula_to_excel_full(formula)
}

fn format_ods_internal_href(target: &str) -> String {
    let Some(rest) = target.strip_prefix('#') else {
        return target.to_string();
    };
    if let Some((sheet_raw, addr)) = rest.rsplit_once('!') {
        let sheet = sheet_raw.trim().trim_matches('\'').replace("''", "'");
        if sheet.contains(' ') || sheet.contains('\'') || sheet.contains('.') {
            format!("#'{}'.{}", sheet.replace('\'', "''"), addr)
        } else {
            format!("#{sheet}.{addr}")
        }
    } else {
        target.to_string()
    }
}

fn parse_ods_href(href: &str) -> String {
    let Some(rest) = href.strip_prefix('#') else {
        return href.to_string();
    };
    if rest.contains('!') {
        return href.to_string();
    }
    if let Some((sheet_raw, addr)) = rest.rsplit_once('.') {
        let sheet = sheet_raw.trim().trim_matches('\'').replace("''", "'");
        let quoted = super::axis::quote_sheet_name(&sheet);
        format!("#{quoted}!{addr}")
    } else {
        href.to_string()
    }
}

fn has_external_or_3d_ref(formula: &str) -> bool {
    let bytes = formula.as_bytes();
    let mut in_dq = false;
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'"' {
            in_dq = !in_dq;
            i += 1;
            continue;
        }
        if !in_dq && bytes[i] == b'[' {
            let prev = if i > 0 { bytes[i - 1] } else { b'=' };
            if !(prev.is_ascii_alphanumeric() || prev == b'_' || prev == b']')
                && bytes[i + 1..].contains(&b']')
                && bytes[i + 1..].contains(&b'!')
            {
                return true;
            }
        }
        if !in_dq && bytes[i] == b':' {
            // Detect 3D sheet span like `Sheet3:Sheet6!A1` where `:` precedes `!` before delimiters.
            let mut j = i + 1;
            while j < bytes.len() {
                let c = bytes[j];
                if c == b'!' {
                    return true;
                }
                if matches!(
                    c,
                    b',' | b')' | b'(' | b'+' | b'-' | b'*' | b'/' | b'=' | b'"'
                ) {
                    break;
                }
                j += 1;
            }
        }
        i += 1;
    }
    false
}

/// Injects ODF `<text:a>` hyperlinks, `calcext:value-type="error"`, and verbatim external-ref
/// attributes into `content.xml` emitted by `xlsx6`.
fn patch_ods_content_xml(xml: &str, sheets: &[OdsUnpacked], stylings: &[SheetStyling]) -> String {
    let mut need_patch = false;
    let mut error_cells: HashMap<(usize, u32, u32), ()> = HashMap::new();
    let mut ext_formulas: HashMap<(usize, u32, u32), String> = HashMap::new();
    let mut links_map: HashMap<(usize, u32, u32), &CellLink> = HashMap::new();
    let mut hidden_sheets: Vec<bool> = Vec::with_capacity(sheets.len());

    for (s_idx, (_, cells)) in sheets.iter().enumerate() {
        let st = stylings.get(s_idx);
        let is_hidden = st.is_some_and(|s| s.hidden || s.very_hidden);
        hidden_sheets.push(is_hidden);
        if is_hidden {
            need_patch = true;
        }
        for &(r, c, ref raw) in cells {
            let kind = st.and_then(|s| s.explicit_cell_kind(r, c, raw));
            let inferred = kind.unwrap_or_else(|| CellValueKind::infer(raw));
            if inferred == CellValueKind::Error {
                error_cells.insert((s_idx, r, c), ());
                need_patch = true;
            }
            if raw.starts_with('=') && has_external_or_3d_ref(raw) {
                ext_formulas.insert((s_idx, r, c), raw.clone());
                need_patch = true;
            }
        }
        if let Some(s) = st {
            for (&(r, c), link) in &s.links {
                links_map.insert((s_idx, r, c), link);
                need_patch = true;
            }
        }
    }
    if !need_patch {
        return xml.to_string();
    }

    let mut out = xml.to_string();
    if !links_map.is_empty() && !out.contains("xmlns:xlink=") {
        out = out.replacen(
            "<office:document-content ",
            "<office:document-content xmlns:xlink=\"http://www.w3.org/1999/xlink\" ",
            1,
        );
    }
    if !error_cells.is_empty() && !out.contains("xmlns:calcext=") {
        out = out.replacen(
            "<office:document-content ",
            "<office:document-content xmlns:calcext=\"urn:org:documentfoundation:names:experimental:calc:xmlns:calcext:1.0\" ",
            1,
        );
    }
    if hidden_sheets.iter().any(|&h| h) && !out.contains("style:name=\"co-tbl-hidden\"") {
        let style_def = "<style:style style:name=\"co-tbl-hidden\" style:family=\"table\"><style:table-properties table:display=\"false\"/></style:style>";
        if let Some(pos) = out.find("</office:automatic-styles>") {
            out.insert_str(pos, style_def);
        }
    }

    // Rewrite cell tags in a single pass tracking (sheet_idx, row_idx, col_idx).
    let mut result = String::with_capacity(out.len() + 256);
    let bytes = out.as_bytes();
    let mut pos = 0usize;
    let mut sheet_idx: isize = -1;
    let mut row_idx: u32 = 0;
    let mut col_idx: u32 = 0;
    let mut in_cell: Option<(usize, u32, u32)> = None;

    while pos < bytes.len() {
        let Some(lt) = out[pos..].find('<') else {
            result.push_str(&out[pos..]);
            break;
        };
        result.push_str(&out[pos..pos + lt]);
        pos += lt;
        let Some(gt) = out[pos..].find('>') else {
            result.push_str(&out[pos..]);
            break;
        };
        let tag = &out[pos..=pos + gt];
        pos += gt + 1;

        if tag.starts_with("<table:table ") || tag == "<table:table>" {
            sheet_idx += 1;
            row_idx = 0;
            col_idx = 0;
            let cur_s = sheet_idx.max(0) as usize;
            if hidden_sheets.get(cur_s).copied().unwrap_or(false) {
                let mut t = tag.to_string();
                if let Some(sn) = t.find("table:style-name=\"") {
                    let vs = sn + "table:style-name=\"".len();
                    if let Some(ve) = t[vs..].find('"') {
                        t.replace_range(vs..vs + ve, "co-tbl-hidden");
                    }
                } else {
                    t = t.replacen(
                        "<table:table",
                        "<table:table table:style-name=\"co-tbl-hidden\"",
                        1,
                    );
                }
                result.push_str(&t);
            } else {
                result.push_str(tag);
            }
        } else if tag.starts_with("<table:table-row") && !tag.starts_with("</") {
            col_idx = 0;
            let rep = parse_repeat_attr(tag, "table:number-rows-repeated");
            result.push_str(tag);
            if tag.ends_with("/>") {
                row_idx = row_idx.saturating_add(rep);
            }
        } else if tag == "</table:table-row>" {
            row_idx = row_idx.saturating_add(1);
            result.push_str(tag);
        } else if (tag.starts_with("<table:table-cell")
            || tag.starts_with("<table:covered-table-cell"))
            && !tag.starts_with("</")
        {
            let rep = parse_repeat_attr(tag, "table:number-columns-repeated");
            let cur_s = sheet_idx.max(0) as usize;
            let key = (cur_s, row_idx, col_idx);
            let mut modified_tag = tag.to_string();
            if error_cells.contains_key(&key) && !modified_tag.contains("calcext:value-type=") {
                modified_tag = modified_tag.replacen(
                    "<table:table-cell",
                    "<table:table-cell calcext:value-type=\"error\"",
                    1,
                );
            }
            if let Some(raw_formula) = ext_formulas.get(&key) {
                let escaped = XmlSanitizer::escape(raw_formula);
                if let Some(f_start) = modified_tag.find("table:formula=\"") {
                    let val_start = f_start + "table:formula=\"".len();
                    if let Some(f_end) = modified_tag[val_start..].find('"') {
                        modified_tag
                            .replace_range(val_start..val_start + f_end, &format!("of:{escaped}"));
                    }
                }
            }
            if modified_tag.ends_with("/>") {
                if let Some(link) = links_map.get(&key) {
                    let open_tag = &modified_tag[..modified_tag.len() - 2];
                    let href = XmlSanitizer::escape(&format_ods_internal_href(&link.target));
                    result.push_str(open_tag);
                    result.push_str("><text:p><text:a xlink:href=\"");
                    result.push_str(&href);
                    result.push('"');
                    if !link.tip.is_empty() {
                        result.push_str(" office:title=\"");
                        result.push_str(&XmlSanitizer::escape(&link.tip));
                        result.push('"');
                    }
                    result.push_str("></text:a></text:p></table:table-cell>");
                } else {
                    result.push_str(&modified_tag);
                }
                col_idx = col_idx.saturating_add(rep);
            } else {
                result.push_str(&modified_tag);
                in_cell = Some(key);
                col_idx = col_idx.saturating_add(rep);
            }
        } else if tag == "</table:table-cell>" || tag == "</table:covered-table-cell>" {
            in_cell = None;
            result.push_str(tag);
        } else if tag == "<text:p>" {
            if let Some(key) = in_cell {
                if let Some(link) = links_map.get(&key) {
                    if let Some(close_p) = out[pos..].find("</text:p>") {
                        let inner = &out[pos..pos + close_p];
                        let href = XmlSanitizer::escape(&format_ods_internal_href(&link.target));
                        result.push_str("<text:p><text:a xlink:href=\"");
                        result.push_str(&href);
                        result.push('"');
                        if !link.tip.is_empty() {
                            result.push_str(" office:title=\"");
                            result.push_str(&XmlSanitizer::escape(&link.tip));
                            result.push('"');
                        }
                        result.push('>');
                        result.push_str(inner);
                        result.push_str("</text:a></text:p>");
                        pos += close_p + "</text:p>".len();
                        continue;
                    }
                }
            }
            result.push_str(tag);
        } else {
            result.push_str(tag);
        }
    }
    result
}

fn parse_repeat_attr(tag: &str, name: &str) -> u32 {
    let needle = format!("{name}=\"");
    let Some(start) = tag.find(&needle) else {
        return 1;
    };
    let rest = &tag[start + needle.len()..];
    let Some(end) = rest.find('"') else {
        return 1;
    };
    rest[..end].parse::<u32>().unwrap_or(1).max(1)
}

/// Encodes per-sheet rules, strike flags, and explicit column widths into an auxiliary sidecar
/// inside the `.ods` ZIP when present so XLSX ↔ ODS round-trips stay lossless.
fn serialize_ods_rules_sidecar(stylings: &[SheetStyling]) -> Option<Vec<u8>> {
    let any = stylings.iter().any(|s| {
        !s.rules.cf.is_empty()
            || !s.rules.dv.is_empty()
            || !s.columns.is_empty()
            || !s.row_heights.is_empty()
            || s.cells.values().any(|c| c.strike)
    });
    if !any {
        return None;
    }
    let dummy_sheets: Vec<OdsUnpacked> = stylings
        .iter()
        .enumerate()
        .map(|(i, _)| (format!("S{}", i + 1), Vec::new()))
        .collect();
    let aux_only: Vec<SheetStyling> = stylings
        .iter()
        .map(|s| {
            let mut st = SheetStyling {
                rules: s.rules.clone(),
                columns: s.columns.clone(),
                row_heights: s.row_heights.clone(),
                ..SheetStyling::default()
            };
            for (&pos, cs) in &s.cells {
                if cs.strike {
                    st.cells.insert(
                        pos,
                        crate::CellStyle {
                            strike: true,
                            ..crate::CellStyle::default()
                        },
                    );
                }
            }
            st
        })
        .collect();
    super::codec_xlsx::pack_xlsx_via_xlsx6(&dummy_sheets, &[], &aux_only).ok()
}

/// Packs multi-sheet workbook and styling into an `.ods` archive via `xlsx6::formats::export_ods_with_extras`.
pub fn pack_ods_via_xlsx6(
    sheets: &[OdsUnpacked],
    caches: &[XlsxFormulaCache],
    stylings: &[SheetStyling],
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let eng = build_xlsx6_workbook(sheets, caches, stylings)?;
    let mut extras = OdsWorkbookExtras::default();
    for (s_idx, st) in stylings.iter().enumerate() {
        let sid = SheetId(s_idx as u16);
        for (&(r, c), cs) in &st.cells {
            if cs.text_rotation == crate::VERTICAL_TEXT_ROTATION {
                if let Ok(addr) = CellAddr::new(r + 1, (c + 1) as u16) {
                    extras.vertical_text_cells.insert((sid, addr));
                }
            }
        }
        for sh in &st.shapes {
            extras.shapes.push(OdsShapeSpec {
                sheet: sid,
                name: sh.name.clone(),
                shape_type: sh.kind.ooxml_prst().to_string(),
                text: sh.text.clone(),
                x_pt: f64::from(sh.anchor.left_px) * 0.75,
                y_pt: f64::from(sh.anchor.top_px) * 0.75,
                width_pt: f64::from(sh.anchor.width_px) * 0.75,
                height_pt: f64::from(sh.anchor.height_px) * 0.75,
            });
        }
    }
    let bytes = export_ods_with_extras(&eng, &extras).map_err(map_engine_error)?;

    // Patch content.xml for hyperlinks, error cells, external workbook refs, and optional rules sidecar.
    let rules_sidecar = serialize_ods_rules_sidecar(stylings);
    let relaxed = ZipSecurityPolicy {
        max_compression_ratio: 10_000.0,
        ..ZipSecurityPolicy::default()
    };
    let entries = ZipArchiveCodec::unpack(&bytes, &relaxed)?;
    let mut patched = false;
    let mut pairs: Vec<(String, Vec<u8>)> = entries
        .into_iter()
        .map(|e| {
            if e.path == "content.xml" {
                if let Ok(xml) = String::from_utf8(e.data.clone()) {
                    let next = patch_ods_content_xml(&xml, sheets, stylings);
                    if next != xml {
                        patched = true;
                        return (e.path, next.into_bytes());
                    }
                }
            }
            (e.path, e.data)
        })
        .collect();
    if let Some(sidecar) = rules_sidecar {
        pairs.push(("META-INF/co-rules.xlsx".to_string(), sidecar));
        patched = true;
    }
    let final_bytes = if patched {
        ZipArchiveCodec::pack_compressed(&pairs)?
    } else {
        bytes
    };
    ensure_openable_zip_ratio(final_bytes)
}

fn scan_ods_content_extras(
    xml: &str,
    sheets: &mut [OdsUnpacked],
    stylings: &mut [(String, SheetStyling)],
    with_styling: bool,
) {
    let mut reader = XmlReader::new(xml);
    let mut sheet_idx: isize = -1;
    let mut row_idx: u32 = 0;
    let mut col_idx: u32 = 0;
    let mut cur_cell: Option<(usize, u32, u32)> = None;
    let mut row_rep: u32 = 1;
    let mut cur_table_style: Option<String> = None;
    let mut hidden_table_styles: std::collections::HashSet<String> =
        std::collections::HashSet::new();

    while let Ok(Some(ev)) = reader.next_event() {
        match ev {
            XmlEvent::Start { name, attrs } => {
                let ln = local_name(name);
                match ln {
                    "style" if with_styling => {
                        if attrs.get("style:family").as_deref() == Some("table") {
                            cur_table_style = attrs.get("style:name").map(|v| v.into_owned());
                        } else {
                            cur_table_style = None;
                        }
                    }
                    "table-properties" if with_styling => {
                        if attrs.get("table:display").as_deref() == Some("false") {
                            if let Some(ref sname) = cur_table_style {
                                hidden_table_styles.insert(sname.clone());
                            }
                        }
                    }
                    "table" => {
                        sheet_idx += 1;
                        row_idx = 0;
                        col_idx = 0;
                        if with_styling {
                            if let Some(sname) = attrs.get("table:style-name") {
                                if hidden_table_styles.contains(sname.as_ref()) {
                                    if let Some((_, st)) =
                                        stylings.get_mut(sheet_idx.max(0) as usize)
                                    {
                                        st.hidden = true;
                                    }
                                }
                            }
                        }
                    }
                    "table-row" => {
                        col_idx = 0;
                        row_rep = attrs
                            .get("table:number-rows-repeated")
                            .and_then(|v| v.parse::<u32>().ok())
                            .unwrap_or(1)
                            .clamp(1, 100_000);
                    }
                    "table-cell" | "covered-table-cell" => {
                        let s_idx = sheet_idx.max(0) as usize;
                        let col_rep = attrs
                            .get("table:number-columns-repeated")
                            .and_then(|v| v.parse::<u32>().ok())
                            .unwrap_or(1)
                            .clamp(1, 16_384);
                        cur_cell = Some((s_idx, row_idx, col_idx));

                        if with_styling {
                            if let Some(vt) = attrs.get("calcext:value-type") {
                                if vt == "error" {
                                    if let Some((_, st)) = stylings.get_mut(s_idx) {
                                        if let Some((_, cells)) = sheets.get(s_idx) {
                                            if let Some((_, _, raw)) = cells
                                                .iter()
                                                .find(|(r, c, _)| *r == row_idx && *c == col_idx)
                                            {
                                                st.set_cell_kind(
                                                    row_idx,
                                                    col_idx,
                                                    raw,
                                                    CellValueKind::Error,
                                                );
                                            }
                                        }
                                    }
                                }
                            }
                        }

                        if let Some(fml) = attrs.get("table:formula") {
                            let body = fml
                                .strip_prefix("of:")
                                .or_else(|| fml.strip_prefix("oooc:"))
                                .unwrap_or(&fml);
                            if has_external_or_3d_ref(body) {
                                if let Some((_, cells)) = sheets.get_mut(s_idx) {
                                    if let Some(entry) = cells
                                        .iter_mut()
                                        .find(|(r, c, _)| *r == row_idx && *c == col_idx)
                                    {
                                        entry.2 = body.to_string();
                                    }
                                }
                            }
                        }

                        col_idx = col_idx.saturating_add(col_rep);
                    }
                    "a" if with_styling => {
                        if let Some((s_idx, r, c)) = cur_cell {
                            if let Some(href) = attrs.get("xlink:href") {
                                let target = parse_ods_href(&href);
                                if let Some((_, st)) = stylings.get_mut(s_idx) {
                                    if is_safe_link_on_open(&target) {
                                        let tip = attrs
                                            .get("office:title")
                                            .map(|v| v.into_owned())
                                            .unwrap_or_default();
                                        st.links.insert((r, c), CellLink { target, tip });
                                    } else {
                                        st.links_rejected = st.links_rejected.saturating_add(1);
                                    }
                                }
                            }
                        }
                    }
                    _ => {}
                }
            }
            XmlEvent::End(name) => match local_name(name) {
                "table-row" => {
                    row_idx = row_idx.saturating_add(row_rep);
                }
                "table-cell" | "covered-table-cell" => {
                    cur_cell = None;
                }
                _ => {}
            },
            XmlEvent::Text(_) => {}
        }
    }
}

fn unescape_ods_sheet_name(raw: &str) -> String {
    if !raw.contains('&') {
        return raw.to_string();
    }
    raw.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}

/// Unpacks an `.ods` archive via `xlsx6::formats::import_ods_with_extras`, enforcing PD-262 ZIP/XML caps.
pub fn unpack_ods_via_xlsx6(
    bytes: &[u8],
    with_styling: bool,
) -> Result<super::UnpackedWorkbook, ConsorsOfficeError> {
    // Enforce PD-262 ZIP limits before ODS XML parsing (Fail-Closed).
    let limits = consorsoffice_ooxml_limits();
    let _ = xlsx6::ooxml::read_opc_zip_with_limits(bytes, &limits.zip).map_err(map_ooxml_error)?;

    let (eng, extras) = import_ods_with_extras(bytes).map_err(map_engine_error)?;
    let (mut sheets, mut stylings) = extract_from_xlsx6_workbook(&eng, with_styling);
    for (name, _) in &mut sheets {
        if name.contains('&') {
            *name = unescape_ods_sheet_name(name);
        }
    }
    for (name, _) in &mut stylings {
        if name.contains('&') {
            *name = unescape_ods_sheet_name(name);
        }
    }

    if let Ok(entries) = ZipArchiveCodec::unpack(bytes, &ZipSecurityPolicy::default()) {
        if let Some(content) = entries.iter().find(|e| e.path == "content.xml") {
            if let Ok(xml) = std::str::from_utf8(&content.data) {
                scan_ods_content_extras(xml, &mut sheets, &mut stylings, with_styling);
            }
        }
        if with_styling {
            if let Some(sidecar) = entries.iter().find(|e| e.path == "META-INF/co-rules.xlsx") {
                if let Ok((_, sidecar_st)) =
                    super::codec_xlsx::unpack_xlsx_via_xlsx6(&sidecar.data, true)
                {
                    for (idx, (_, sc)) in sidecar_st.into_iter().enumerate() {
                        if let Some((_, st)) = stylings.get_mut(idx) {
                            if !sc.rules.cf.is_empty() || !sc.rules.dv.is_empty() {
                                st.rules = sc.rules;
                            }
                            if st.columns.is_empty() && !sc.columns.is_empty() {
                                st.columns = sc.columns;
                            }
                            if st.row_heights.is_empty() && !sc.row_heights.is_empty() {
                                st.row_heights = sc.row_heights;
                            }
                            for (pos, cs) in sc.cells {
                                if cs.strike {
                                    st.cells.entry(pos).or_default().strike = true;
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if with_styling {
        for (sid, addr) in extras.vertical_text_cells {
            if let Some((_, st)) = stylings.get_mut(sid.0 as usize) {
                let r0 = addr.row.saturating_sub(1);
                let c0 = u32::from(addr.col.saturating_sub(1));
                st.cells.entry((r0, c0)).or_default().text_rotation = crate::VERTICAL_TEXT_ROTATION;
            }
        }
        for (idx, sh) in extras.shapes.into_iter().enumerate() {
            if let Some((_, st)) = stylings.get_mut(sh.sheet.0 as usize) {
                let mut fsh = SheetFloatingShape {
                    id: format!("ods-shape-{}", idx + 1),
                    name: sh.name,
                    text: sh.text,
                    ..SheetFloatingShape::default()
                };
                fsh.anchor.left_px = (sh.x_pt / 0.75).round().max(0.0) as u32;
                fsh.anchor.top_px = (sh.y_pt / 0.75).round().max(0.0) as u32;
                fsh.anchor.width_px = (sh.width_pt / 0.75).round().max(1.0) as u32;
                fsh.anchor.height_px = (sh.height_pt / 0.75).round().max(1.0) as u32;
                st.shapes.push(fsh);
            }
        }
    }

    Ok((sheets, stylings))
}
