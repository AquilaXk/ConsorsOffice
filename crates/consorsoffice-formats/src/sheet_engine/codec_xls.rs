//! Legacy BIFF8 `.xls` OLE2 adapter backed by `xlsx6::formats::{biff8_xls, biff8_writer}`,
//! augmented with MS-XLS `HLINK` (0x01B8) / `QUICKTIP` (0x0800) hyperlink record round-trip.

use xlsx6::edit::WorkbookEngine as Xlsx6Workbook;
use xlsx6::formats::WorkbookFormatsExt;
use xlsx6::grid::LEGACY_56_COLOR_ARGB;

use crate::{
    CellLink, ConsorsOfficeError, LegacyXlsPayload, OdsUnpacked, Ole2ContainerCodec, SheetLinks,
    SheetStyling, XlsxFormulaCache, MAX_BIFF8_COL, MAX_BIFF8_ROW, MAX_LINKS_PER_SHEET,
};

use super::codec_xlsx::{build_xlsx6_workbook, extract_from_xlsx6_workbook, is_safe_link_on_open};
use super::map_engine_error;

const REC_BOF: u16 = 0x0809;
const REC_EOF: u16 = 0x000A;
const REC_BOUNDSHEET: u16 = 0x0085;
const REC_HLINK: u16 = 0x01B8;
const REC_QUICKTIP: u16 = 0x0800;

/// StdLink CLSID (MS-OSHARED §2.3.7.1: `{79EAC9D0-BAF9-11CE-8C82-00AA004BA90B}`).
const STD_LINK_CLSID: [u8; 16] = [
    0xD0, 0xC9, 0xEA, 0x79, 0xF9, 0xBA, 0xCE, 0x11, 0x8C, 0x82, 0x00, 0xAA, 0x00, 0x4B, 0xA9, 0x0B,
];
/// URL Moniker CLSID (MS-OSHARED §2.3.7.6: `{79EAC9E0-BAF9-11CE-8C82-00AA004BA90B}`).
const URL_MONIKER_CLSID: [u8; 16] = [
    0xE0, 0xC9, 0xEA, 0x79, 0xF9, 0xBA, 0xCE, 0x11, 0x8C, 0x82, 0x00, 0xAA, 0x00, 0x4B, 0xA9, 0x0B,
];

fn push_biff_rec(out: &mut Vec<u8>, opcode: u16, body: &[u8]) {
    out.extend_from_slice(&opcode.to_le_bytes());
    out.extend_from_slice(&(body.len() as u16).to_le_bytes());
    out.extend_from_slice(body);
}

fn encode_hlink_records(r: u32, c: u32, link: &CellLink, out: &mut Vec<u8>) {
    if r > MAX_BIFF8_ROW || c > MAX_BIFF8_COL || !link.fits_xls() {
        return;
    }
    let mut body = Vec::with_capacity(64 + link.target.len() * 2);
    // Ref8U: rwFirst, rwLast, colFirst, colLast
    body.extend_from_slice(&(r as u16).to_le_bytes());
    body.extend_from_slice(&(r as u16).to_le_bytes());
    body.extend_from_slice(&(c as u16).to_le_bytes());
    body.extend_from_slice(&(c as u16).to_le_bytes());
    body.extend_from_slice(&STD_LINK_CLSID);
    body.extend_from_slice(&2u32.to_le_bytes()); // streamVersion = 2

    if let Some(loc) = link.target.strip_prefix('#') {
        // Internal location flag (bit 3 = 0x0000_0008)
        body.extend_from_slice(&0x0000_0008u32.to_le_bytes());
        let utf16: Vec<u16> = loc.encode_utf16().chain(std::iter::once(0)).collect();
        body.extend_from_slice(&(utf16.len() as u32).to_le_bytes());
        for u in utf16 {
            body.extend_from_slice(&u.to_le_bytes());
        }
    } else {
        // External URL: hasMoniker (0x01) | isAbsolute (0x02) = 0x03
        body.extend_from_slice(&0x0000_0003u32.to_le_bytes());
        body.extend_from_slice(&URL_MONIKER_CLSID);
        let utf16: Vec<u16> = link
            .target
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let byte_len = (utf16.len() * 2) as u32;
        body.extend_from_slice(&byte_len.to_le_bytes());
        for u in utf16 {
            body.extend_from_slice(&u.to_le_bytes());
        }
    }
    if body.len() <= 8_224 {
        push_biff_rec(out, REC_HLINK, &body);
        if !link.tip.is_empty() {
            let mut tip_body = Vec::with_capacity(12 + link.tip.len() * 2);
            tip_body.extend_from_slice(&REC_QUICKTIP.to_le_bytes());
            tip_body.extend_from_slice(&(r as u16).to_le_bytes());
            tip_body.extend_from_slice(&(r as u16).to_le_bytes());
            tip_body.extend_from_slice(&(c as u16).to_le_bytes());
            tip_body.extend_from_slice(&(c as u16).to_le_bytes());
            for u in link.tip.encode_utf16().chain(std::iter::once(0)) {
                tip_body.extend_from_slice(&u.to_le_bytes());
            }
            if tip_body.len() <= 8_224 {
                push_biff_rec(out, REC_QUICKTIP, &tip_body);
            }
        }
    }
}

/// Injects BIFF8 `HLINK`/`QUICKTIP` records into the OLE2 `Workbook` stream and updates
/// `BOUNDSHEET` `lbPlyPos` offsets accordingly.
fn inject_biff8_hyperlinks(
    xls_bytes: Vec<u8>,
    stylings: &[SheetStyling],
) -> Result<Vec<u8>, ConsorsOfficeError> {
    if !stylings.iter().any(|s| !s.links.is_empty()) {
        return Ok(xls_bytes);
    }
    let streams = Ole2ContainerCodec::unpack(&xls_bytes)?;
    let Some(wb_pos) = streams
        .iter()
        .position(|s| s.name.eq_ignore_ascii_case("Workbook"))
    else {
        return Ok(xls_bytes);
    };
    let wb = &streams[wb_pos].data;

    // Parse record boundaries: `(start_offset, opcode, body_start, body_end)`
    let mut recs: Vec<(usize, u16, usize, usize)> = Vec::new();
    let mut off = 0usize;
    while off + 4 <= wb.len() {
        let op = u16::from_le_bytes([wb[off], wb[off + 1]]);
        let len = u16::from_le_bytes([wb[off + 2], wb[off + 3]]) as usize;
        if off + 4 + len > wb.len() {
            break;
        }
        recs.push((off, op, off + 4, off + 4 + len));
        off += 4 + len;
    }

    // Find worksheet BOF/EOF ranges (after globals EOF).
    let mut ws_eof_indices: Vec<usize> = Vec::new();
    let mut seen_globals_eof = false;
    let mut in_ws = false;
    for (idx, &(_, op, b0, b1)) in recs.iter().enumerate() {
        if !seen_globals_eof {
            if op == REC_EOF {
                seen_globals_eof = true;
            }
            continue;
        }
        if op == REC_BOF && b1 - b0 >= 4 {
            let dt = u16::from_le_bytes([wb[b0 + 2], wb[b0 + 3]]);
            if dt == 0x0010 {
                in_ws = true;
            }
        } else if op == REC_EOF && in_ws {
            ws_eof_indices.push(idx);
            in_ws = false;
        }
    }
    if ws_eof_indices.is_empty() {
        return Ok(xls_bytes);
    }

    // Rebuild workbook stream, inserting HLINK/QUICKTIP before each worksheet EOF, and record
    // new byte offsets for every original record so BOUNDSHEET `lbPlyPos` stays exact.
    let mut new_wb = Vec::with_capacity(wb.len() + 1024);
    let mut old_to_new_off: std::collections::HashMap<usize, u32> =
        std::collections::HashMap::with_capacity(recs.len());
    let mut boundsheet_patch_positions: Vec<(usize, u32)> = Vec::new();

    for (idx, &(old_off, op, b0, b1)) in recs.iter().enumerate() {
        if let Some(ws_idx) = ws_eof_indices.iter().position(|&e| e == idx) {
            if let Some(st) = stylings.get(ws_idx) {
                for (&(r, c), link) in &st.links {
                    encode_hlink_records(r, c, link, &mut new_wb);
                }
            }
        }
        let cur_new = new_wb.len() as u32;
        old_to_new_off.insert(old_off, cur_new);
        if op == REC_BOUNDSHEET && b1 - b0 >= 4 {
            let old_target = u32::from_le_bytes([wb[b0], wb[b0 + 1], wb[b0 + 2], wb[b0 + 3]]);
            boundsheet_patch_positions.push((new_wb.len() + 4, old_target));
        }
        new_wb.extend_from_slice(&wb[old_off..b1]);
    }
    for (patch_at, old_target) in boundsheet_patch_positions {
        if let Some(&new_target) = old_to_new_off.get(&(old_target as usize)) {
            new_wb[patch_at..patch_at + 4].copy_from_slice(&new_target.to_le_bytes());
        }
    }

    let rebuilt_streams: Vec<(String, Vec<u8>)> = streams
        .into_iter()
        .enumerate()
        .map(|(i, s)| {
            if i == wb_pos {
                (s.name, new_wb.clone())
            } else {
                (s.name, s.data)
            }
        })
        .collect();
    Ole2ContainerCodec::pack(&rebuilt_streams)
}

fn read_utf16z(data: &[u8], off: &mut usize, char_count: usize) -> Option<String> {
    let byte_len = char_count.checked_mul(2)?;
    let slice = data.get(*off..off.checked_add(byte_len)?)?;
    *off += byte_len;
    let units: Vec<u16> = slice
        .chunks_exact(2)
        .map(|b| u16::from_le_bytes([b[0], b[1]]))
        .collect();
    let trimmed = match units.iter().position(|&u| u == 0) {
        Some(z) => &units[..z],
        None => &units[..],
    };
    Some(String::from_utf16_lossy(trimmed))
}

fn parse_hlink_body(body: &[u8]) -> Option<((u32, u32, u32, u32), String)> {
    if body.len() < 32 {
        return None;
    }
    let r0 = u32::from(u16::from_le_bytes([body[0], body[1]]));
    let r1 = u32::from(u16::from_le_bytes([body[2], body[3]]));
    let c0 = u32::from(u16::from_le_bytes([body[4], body[5]]));
    let c1 = u32::from(u16::from_le_bytes([body[6], body[7]]));
    if r0 > r1 || c0 > c1 || r1 > MAX_BIFF8_ROW || c1 > MAX_BIFF8_COL {
        return None;
    }
    if body[8..24] != STD_LINK_CLSID {
        return None;
    }
    let flags = u32::from_le_bytes([body[28], body[29], body[30], body[31]]);
    let mut off = 32usize;

    // Skip optional displayName (bit 4 = 0x10)
    if (flags & 0x10) != 0 {
        let len = u32::from_le_bytes(*body.get(off..off + 4)?.first_chunk::<4>()?) as usize;
        off += 4;
        read_utf16z(body, &mut off, len)?;
    }
    // Skip optional targetFrameName (bit 7 = 0x80)
    if (flags & 0x80) != 0 {
        let len = u32::from_le_bytes(*body.get(off..off + 4)?.first_chunk::<4>()?) as usize;
        off += 4;
        read_utf16z(body, &mut off, len)?;
    }

    let mut url: Option<String> = None;
    // Moniker (bit 0 = 0x01) and not UNC (bit 8 = 0x100)
    if (flags & 0x01) != 0 && (flags & 0x100) == 0 {
        let clsid = body.get(off..off + 16)?;
        off += 16;
        if clsid == URL_MONIKER_CLSID {
            let byte_len =
                u32::from_le_bytes(*body.get(off..off + 4)?.first_chunk::<4>()?) as usize;
            off += 4;
            let raw = read_utf16z(body, &mut off, byte_len / 2)?;
            url = Some(raw);
        } else {
            return None;
        }
    } else if (flags & 0x100) != 0 {
        let len = u32::from_le_bytes(*body.get(off..off + 4)?.first_chunk::<4>()?) as usize;
        off += 4;
        let _ = read_utf16z(body, &mut off, len)?;
        return None;
    }

    // Location fragment / internal sheet jump (bit 3 = 0x08)
    let mut loc: Option<String> = None;
    if (flags & 0x08) != 0 {
        let len = u32::from_le_bytes(*body.get(off..off + 4)?.first_chunk::<4>()?) as usize;
        off += 4;
        loc = Some(read_utf16z(body, &mut off, len)?);
    }

    let target = match (url, loc) {
        (Some(u), Some(l)) if !l.is_empty() => format!("{u}#{l}"),
        (Some(u), _) => u,
        (None, Some(l)) if !l.is_empty() => format!("#{l}"),
        _ => return None,
    };
    Some(((r0, r1, c0, c1), target))
}

fn parse_quicktip_body(body: &[u8]) -> Option<((u32, u32, u32, u32), String)> {
    if body.len() < 12 {
        return None;
    }
    let r0 = u32::from(u16::from_le_bytes([body[2], body[3]]));
    let r1 = u32::from(u16::from_le_bytes([body[4], body[5]]));
    let c0 = u32::from(u16::from_le_bytes([body[6], body[7]]));
    let c1 = u32::from(u16::from_le_bytes([body[8], body[9]]));
    let mut off = 10usize;
    let tip = read_utf16z(body, &mut off, (body.len() - 10) / 2)?;
    Some(((r0, r1, c0, c1), tip))
}

fn extract_biff8_hyperlinks(xls_bytes: &[u8], stylings: &mut [(String, SheetStyling)]) {
    let Ok(streams) = Ole2ContainerCodec::unpack(xls_bytes) else {
        return;
    };
    let Some(wb_stream) = streams
        .iter()
        .find(|s| s.name.eq_ignore_ascii_case("Workbook"))
    else {
        return;
    };
    let wb = &wb_stream.data;
    let mut off = 0usize;
    let mut seen_globals_eof = false;
    let mut ws_idx: isize = -1;
    let mut in_ws = false;
    let mut last_link_box: Option<(u32, u32, u32, u32)> = None;

    while off + 4 <= wb.len() {
        let op = u16::from_le_bytes([wb[off], wb[off + 1]]);
        let len = u16::from_le_bytes([wb[off + 2], wb[off + 3]]) as usize;
        if off + 4 + len > wb.len() {
            break;
        }
        let body = &wb[off + 4..off + 4 + len];
        off += 4 + len;

        if !seen_globals_eof {
            if op == REC_EOF {
                seen_globals_eof = true;
            }
            continue;
        }
        if op == REC_BOF && body.len() >= 4 {
            let dt = u16::from_le_bytes([body[2], body[3]]);
            if dt == 0x0010 {
                ws_idx += 1;
                in_ws = true;
                last_link_box = None;
            }
        } else if op == REC_EOF && in_ws {
            in_ws = false;
            last_link_box = None;
        } else if in_ws && op == REC_HLINK {
            if let Some((_, st)) = stylings.get_mut(ws_idx.max(0) as usize) {
                if let Some((rect, target)) = parse_hlink_body(body) {
                    if !is_safe_link_on_open(&target) {
                        st.links_rejected = st.links_rejected.saturating_add(1);
                        last_link_box = None;
                    } else {
                        let (r0, r1, c0, c1) = rect;
                        let area = u64::from(r1 - r0 + 1) * u64::from(c1 - c0 + 1);
                        if area > MAX_LINKS_PER_SHEET as u64 {
                            st.links_rejected = st.links_rejected.saturating_add(1);
                            last_link_box = None;
                        } else {
                            let mut inserted_any = false;
                            'fill: for r in r0..=r1 {
                                for c in c0..=c1 {
                                    if st.links.len() >= MAX_LINKS_PER_SHEET {
                                        st.links_rejected = st.links_rejected.saturating_add(1);
                                        break 'fill;
                                    }
                                    st.links.insert(
                                        (r, c),
                                        CellLink {
                                            target: target.clone(),
                                            tip: String::new(),
                                        },
                                    );
                                    inserted_any = true;
                                }
                            }
                            last_link_box = inserted_any.then_some(rect);
                        }
                    }
                } else {
                    last_link_box = None;
                }
            }
        } else if in_ws && op == REC_QUICKTIP {
            if let (Some(prev), Some((rect, tip))) = (last_link_box, parse_quicktip_body(body)) {
                if prev == rect {
                    if let Some((_, st)) = stylings.get_mut(ws_idx.max(0) as usize) {
                        for r in rect.0..=rect.1 {
                            for c in rect.2..=rect.3 {
                                if let Some(link) = st.links.get_mut(&(r, c)) {
                                    link.tip = tip.clone();
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

/// Packs sheets into an OLE2 + BIFF8 `.xls` binary container via `xlsx6`.
pub fn pack_xls_via_xlsx6(
    sheets: &[OdsUnpacked],
    caches: &[XlsxFormulaCache],
    stylings: &[SheetStyling],
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let eng = build_xlsx6_workbook(sheets, caches, stylings)?;
    let raw = eng.to_biff8_xls_bytes();
    inject_biff8_hyperlinks(raw, stylings)
}

/// Packs [`LegacyXlsPayload`] slices with optional formula caches, links, and stylings via `xlsx6`.
pub fn pack_xls_payloads_via_xlsx6(
    sheets: &[LegacyXlsPayload],
    allow_formulas: bool,
    caches: &[XlsxFormulaCache],
    links: &[SheetLinks],
    stylings: &[SheetStyling],
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let raw_names: Vec<&str> = sheets.iter().map(|s| s.sheet_name.as_str()).collect();
    let sanitized = crate::sheet_styling::sheet_names::sanitize_sheet_names(&raw_names);
    let mut unpacked = Vec::with_capacity(sheets.len().max(1));
    let mut merged_stylings = Vec::with_capacity(sheets.len().max(1));

    for (idx, sh) in sheets.iter().enumerate() {
        let name = sanitized
            .get(idx)
            .cloned()
            .unwrap_or_else(|| format!("Sheet{}", idx + 1));
        let mut cells = Vec::with_capacity(sh.cells.len());
        let mut st = stylings.get(idx).cloned().unwrap_or_default();
        for &(r, c, ref raw) in &sh.cells {
            if r > MAX_BIFF8_ROW || c > MAX_BIFF8_COL {
                continue;
            }
            if !allow_formulas && raw.starts_with('=') {
                if let Some(cached) = caches.get(idx).and_then(|m| m.get(&(r, c))) {
                    let s = match cached {
                        crate::XlsxCachedValue::Number(n) => super::format_general_number(*n),
                        crate::XlsxCachedValue::Text(t) => t.clone(),
                        crate::XlsxCachedValue::Boolean(b) => {
                            if *b { "TRUE" } else { "FALSE" }.to_string()
                        }
                    };
                    cells.push((r, c, s));
                    continue;
                }
                st.set_cell_kind(r, c, raw, crate::CellValueKind::Text);
            }
            cells.push((r, c, raw.clone()));
        }
        if let Some(sheet_links) = links.get(idx) {
            for (&(r, c), link) in sheet_links {
                if r > MAX_BIFF8_ROW || c > MAX_BIFF8_COL {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                        "BIFF8 하이퍼링크 칸(row={r}, col={c})이 명세 상한을 초과했습니다."
                    )));
                }
                if !link.fits_xls() {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                        "BIFF8 하이퍼링크 레코드가 허용 크기를 넘습니다.".to_string(),
                    ));
                }
                st.links.insert((r, c), link.clone());
            }
        }
        unpacked.push((name, cells));
        merged_stylings.push(st);
    }

    pack_xls_via_xlsx6(&unpacked, caches, &merged_stylings)
}

/// Counts colours in `stylings` that must be approximated onto the 56-colour BIFF8 palette or
/// dropped because they lie outside the 65,536 × 256 BIFF8 grid.
pub fn xls_color_losses(stylings: &[SheetStyling]) -> (u32, u32) {
    let mut approximated = 0u32;
    let mut dropped = 0u32;
    let in_palette = |rgb: u32| -> bool {
        let argb = 0xFF00_0000 | (rgb & 0x00FF_FFFF);
        LEGACY_56_COLOR_ARGB.contains(&argb)
    };
    for st in stylings {
        for (&(r, c), cs) in &st.cells {
            if r > MAX_BIFF8_ROW || c > MAX_BIFF8_COL {
                if cs.fill.is_some() || cs.font_color.is_some() {
                    dropped = dropped.saturating_add(1);
                }
                continue;
            }
            if let Some(rgb) = cs.fill {
                if !in_palette(rgb) {
                    approximated = approximated.saturating_add(1);
                }
            }
            if let Some(rgb) = cs.font_color {
                if !in_palette(rgb) {
                    approximated = approximated.saturating_add(1);
                }
            }
        }
    }
    (approximated, dropped)
}

/// Unpacks a legacy BIFF8 `.xls` OLE2 binary container via `xlsx6`.
pub fn unpack_xls_via_xlsx6(
    bytes: &[u8],
    with_styling: bool,
) -> Result<super::UnpackedWorkbook, ConsorsOfficeError> {
    let eng = Xlsx6Workbook::from_biff8_xls_bytes(bytes).map_err(map_engine_error)?;
    let (sheets, mut stylings) = extract_from_xlsx6_workbook(&eng, with_styling);
    if with_styling {
        for (_, st) in &mut stylings {
            st.columns.retain(|&c, _| c <= MAX_BIFF8_COL);
        }
        extract_biff8_hyperlinks(bytes, &mut stylings);
    }
    Ok((sheets, stylings))
}
