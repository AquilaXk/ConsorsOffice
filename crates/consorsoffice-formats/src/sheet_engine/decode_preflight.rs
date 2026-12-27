//! Fail-Closed streaming security and PD-175 / PD-262 256 MiB `DecodeBudget` preflights for
//! `.xlsx`, `.ods`, and `.xls` containers before delegating to `xlsx6`.

use crate::decode_budget::DecodeBudget;
use crate::xml_stream::{local_name, XmlEvent, XmlReader};
use crate::{
    ConsorsOfficeError, ContainerFamily, DocumentFormat, OdfCodec, Ole2ContainerCodec,
    Ole2StreamEntry, XmlSanitizer, ZipArchiveEntry,
};

const BIFF8_FILEPASS: u16 = 0x002F;
const BIFF8_CONTINUE: u16 = 0x003C;
const BIFF8_SST: u16 = 0x00FC;
const BIFF8_LABELSST: u16 = 0x00FD;
const MAX_ODS_CELLS: usize = 200_000;
const MAX_ODF_SPACES_PER_CELL: u64 = 65_536;
const MAX_SHEET_XML_DEPTH: usize = 256;

fn check_xml_nesting_depth(xml: &str, context: &str) -> Result<(), ConsorsOfficeError> {
    let mut reader = XmlReader::new(xml);
    let mut depth: usize = 0;
    while let Some(ev) = reader.next_event()? {
        match ev {
            XmlEvent::Start { .. } => {
                depth += 1;
                if depth > MAX_SHEET_XML_DEPTH {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                        "{context} XML 중첩 깊이({depth})가 허용 상한({MAX_SHEET_XML_DEPTH})을 초과했습니다."
                    )));
                }
            }
            XmlEvent::End(_) => {
                depth = depth.saturating_sub(1);
            }
            XmlEvent::Text(_) => {}
        }
    }
    Ok(())
}

#[inline]
fn is_xml_entry(path: &str) -> bool {
    let b = path.as_bytes();
    let ends =
        |ext: &[u8]| b.len() >= ext.len() && b[b.len() - ext.len()..].eq_ignore_ascii_case(ext);
    ends(b".xml") || ends(b".rels") || ends(b".hpf")
}

/// Fail-Closed security & PD-175 / PD-262 256 MiB `DecodeBudget` preflight on an `.ods` archive:
/// 1. Checks `META-INF/manifest.xml` encryption FIRST (before body XML UTF-8 checks).
/// 2. Validates `mimetype` equals `OdfCodec::MIMETYPE_ODS` when present.
/// 3. Validates UTF-8 and `XmlSanitizer::validate_safe_xml` (DTD/XXE/depth) on EVERY XML entry.
/// 4. Streams `content.xml` enforcing `<text:s>` space-bomb cap and cumulative 256 MiB
///    `DecodeBudget` across `table:number-rows-repeated` / `table:number-columns-repeated`.
pub(crate) fn preflight_ods_budget(entries: &[ZipArchiveEntry]) -> Result<(), ConsorsOfficeError> {
    // 1. Encryption check FIRST (before body XML UTF-8 checks, since encrypted content.xml is ciphertext).
    crate::encrypted_container::check_zip_manifest_encryption(entries, Some(DocumentFormat::Ods))?;

    // 2. Validate mimetype when present.
    if let Some(mime_entry) = entries.iter().find(|e| e.path == "mimetype") {
        let actual = std::str::from_utf8(&mime_entry.data)
            .map_err(|_| ConsorsOfficeError::InvalidUtf8("ODS mimetype UTF-8 오류".to_string()))?
            .trim();
        if actual != OdfCodec::MIMETYPE_ODS {
            return Err(ConsorsOfficeError::SignatureMismatch {
                expected: ContainerFamily::ZipOdf,
                detail: format!(
                    "ODF mimetype 불일치 (expected: {}, actual: {actual})",
                    OdfCodec::MIMETYPE_ODS
                ),
            });
        }
    }

    // 3. Validate UTF-8 + DTD/XXE/nesting Fail-Closed on EVERY XML entry (styles.xml, content.xml, meta.xml, settings.xml, manifest.xml, ...).
    let mut content_xml: Option<&str> = None;
    for entry in entries {
        if is_xml_entry(&entry.path) {
            let xml = std::str::from_utf8(&entry.data).map_err(|_| {
                ConsorsOfficeError::InvalidUtf8(format!("ODS XML UTF-8 오류: {}", entry.path))
            })?;
            XmlSanitizer::validate_safe_xml(xml)?;
            check_xml_nesting_depth(xml, &entry.path)?;
            if entry.path == "content.xml" {
                content_xml = Some(xml);
            }
        }
    }

    // 4. Stream content.xml enforcing <text:s> space bomb and row/col repeat DecodeBudget.
    let Some(xml) = content_xml else {
        return Ok(());
    };
    let mut budget = DecodeBudget::new();
    let mut total_non_empty_cells = 0usize;
    let mut reader = XmlReader::new(xml);
    let mut row_rep: u64 = 1;
    let mut col_rep: u64 = 1;
    let mut in_cell = false;
    let mut cell_text_len: usize = 0;
    let mut cell_spaces: u64 = 0;
    let mut cell_has_payload = false;

    while let Some(ev) = reader.next_event()? {
        match ev {
            XmlEvent::Start { name, attrs } => match local_name(name) {
                "table-row" => {
                    row_rep = attrs
                        .get("table:number-rows-repeated")
                        .or_else(|| attrs.get("number-rows-repeated"))
                        .and_then(|v| v.parse::<u64>().ok())
                        .unwrap_or(1)
                        .max(1);
                }
                "table-cell" => {
                    in_cell = true;
                    cell_text_len = 0;
                    cell_spaces = 0;
                    col_rep = attrs
                        .get("table:number-columns-repeated")
                        .or_else(|| attrs.get("number-columns-repeated"))
                        .and_then(|v| v.parse::<u64>().ok())
                        .unwrap_or(1)
                        .max(1);
                    let has_val = attrs.get("office:value").is_some()
                        || attrs.get("office:date-value").is_some()
                        || attrs.get("office:boolean-value").is_some()
                        || attrs.get("table:formula").is_some();
                    cell_has_payload = has_val;
                    if let Some(f) = attrs.get("table:formula") {
                        cell_text_len = cell_text_len.saturating_add(f.len());
                    }
                    if let Some(v) = attrs.get("office:value") {
                        cell_text_len = cell_text_len.saturating_add(v.len());
                    }
                }
                "s" if in_cell && (name == "s" || name.ends_with(":s")) => {
                    let count = attrs
                        .get("text:c")
                        .or_else(|| attrs.get("c"))
                        .and_then(|v| v.parse::<u64>().ok())
                        .unwrap_or(1);
                    cell_spaces = cell_spaces.saturating_add(count);
                    if cell_spaces > MAX_ODF_SPACES_PER_CELL {
                        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                            "ODS <text:s> 공백 반복 횟수가 허용 상한을 초과했습니다.".to_string(),
                        ));
                    }
                    cell_text_len = cell_text_len.saturating_add(count as usize);
                    cell_has_payload = true;
                }
                _ => {}
            },
            XmlEvent::Text(text) if in_cell => {
                if !text.is_empty() {
                    cell_text_len = cell_text_len.saturating_add(text.len());
                    cell_has_payload = true;
                }
            }
            XmlEvent::Text(_) => {}
            XmlEvent::End(name) => match local_name(name) {
                "table-cell" if in_cell => {
                    in_cell = false;
                    if cell_has_payload {
                        let copies = row_rep.checked_mul(col_rep).ok_or_else(|| {
                            ConsorsOfficeError::ResourceBudgetExceeded(
                                "ODS 셀 반복 횟수가 허용 상한을 초과했습니다.".to_string(),
                            )
                        })?;
                        let copies_usize = usize::try_from(copies).map_err(|_| {
                            ConsorsOfficeError::ResourceBudgetExceeded(
                                "ODS 셀 반복 횟수가 허용 상한을 초과했습니다.".to_string(),
                            )
                        })?;
                        total_non_empty_cells = total_non_empty_cells.saturating_add(copies_usize);
                        if total_non_empty_cells > MAX_ODS_CELLS {
                            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                                "ODS 셀 개수가 허용 상한({MAX_ODS_CELLS})을 초과했습니다."
                            )));
                        }
                        let per_cell =
                            cell_text_len.saturating_add(crate::decode_budget::CELL_OVERHEAD_BYTES);
                        let total_bytes = copies_usize.checked_mul(per_cell).ok_or_else(|| {
                            ConsorsOfficeError::ResourceBudgetExceeded(
                                "ODS 반복 셀 복원 크기가 허용 예산을 초과했습니다.".to_string(),
                            )
                        })?;
                        budget.charge(total_bytes, "ODS 반복 셀")?;
                    }
                }
                "table-row" => {
                    row_rep = 1;
                }
                _ => {}
            },
        }
    }

    Ok(())
}

/// Fail-Closed OLE2, MS-OFFCRYPTO, BIFF8 `FILEPASS (0x002F)`, corrupt-record, and 256 MiB
/// `LABELSST` fan-out `DecodeBudget` preflight for `.xls` containers.
pub(crate) fn preflight_xls_and_crypto(
    bytes: &[u8],
) -> Result<Vec<Ole2StreamEntry>, ConsorsOfficeError> {
    let streams = Ole2ContainerCodec::unpack(bytes)?;

    // Reject root-level MS-OFFCRYPTO streams with DocumentFormat::Xls (never Xlsx!).
    if streams.iter().any(|s| {
        s.name.eq_ignore_ascii_case("EncryptionInfo")
            || s.name.eq_ignore_ascii_case("EncryptedPackage")
    }) {
        return Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
            DocumentFormat::Xls,
        ));
    }

    let Some(wb_stream) = streams
        .iter()
        .find(|s| s.name.eq_ignore_ascii_case("Workbook") || s.name.eq_ignore_ascii_case("Book"))
    else {
        return Err(ConsorsOfficeError::CorruptedContainer(
            "BIFF8 .xls 파일에 Workbook 스트림이 없습니다.".to_string(),
        ));
    };

    let wb = &wb_stream.data;
    let mut budget = DecodeBudget::new();
    let mut sst_lens: Vec<usize> = Vec::new();
    let mut off = 0usize;

    // First collect all records Fail-Closed (rejecting truncated records & FILEPASS).
    let mut recs: Vec<(u16, usize, usize)> = Vec::new();
    while off < wb.len() {
        if off + 4 > wb.len() {
            return Err(ConsorsOfficeError::CorruptedContainer(
                "BIFF8 레코드 헤더가 잘렸습니다.".to_string(),
            ));
        }
        let op = u16::from_le_bytes([wb[off], wb[off + 1]]);
        let len = u16::from_le_bytes([wb[off + 2], wb[off + 3]]) as usize;
        if off + 4 + len > wb.len() {
            return Err(ConsorsOfficeError::CorruptedContainer(
                "BIFF8 레코드 본문이 스트림 길이를 초과합니다.".to_string(),
            ));
        }
        if op == BIFF8_FILEPASS {
            return Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
                DocumentFormat::Xls,
            ));
        }
        recs.push((op, off + 4, off + 4 + len));
        off += 4 + len;
    }

    // Parse SST + CONTINUE string byte lengths, then charge every LABELSST cell.
    let mut idx = 0usize;
    while idx < recs.len() {
        let (op, b0, b1) = recs[idx];
        if op == BIFF8_SST {
            let mut chunks: Vec<&[u8]> = vec![&wb[b0..b1]];
            while idx + 1 < recs.len() && recs[idx + 1].0 == BIFF8_CONTINUE {
                idx += 1;
                let (_, c0, c1) = recs[idx];
                chunks.push(&wb[c0..c1]);
            }
            parse_biff8_sst_lengths(&chunks, &mut sst_lens)?;
        } else if op == BIFF8_LABELSST {
            let body = &wb[b0..b1];
            if body.len() >= 10 {
                let isst = u32::from_le_bytes([body[6], body[7], body[8], body[9]]) as usize;
                let slen = sst_lens.get(isst).copied().unwrap_or(0);
                budget.charge_cell(slen, "BIFF8 LABELSST")?;
            }
        }
        idx += 1;
    }

    Ok(streams)
}

/// Walks a BIFF8 `SST` + `CONTINUE` chain to record each unique string's decoded UTF-8 byte upper
/// bound without allocating all strings upfront.
fn parse_biff8_sst_lengths(
    chunks: &[&[u8]],
    out: &mut Vec<usize>,
) -> Result<(), ConsorsOfficeError> {
    if chunks.is_empty() || chunks[0].len() < 8 {
        return Ok(());
    }
    let unique =
        u32::from_le_bytes([chunks[0][4], chunks[0][5], chunks[0][6], chunks[0][7]]) as usize;
    let mut ci = 0usize;
    let mut pos = 8usize;

    let advance_chunk = |ci: &mut usize, pos: &mut usize| -> bool {
        while *ci < chunks.len() && *pos >= chunks[*ci].len() {
            *ci += 1;
            *pos = 0;
        }
        *ci < chunks.len()
    };

    let read_u8 = |ci: &mut usize, pos: &mut usize| -> Option<u8> {
        if !advance_chunk(ci, pos) {
            return None;
        }
        let b = chunks[*ci][*pos];
        *pos += 1;
        Some(b)
    };

    let read_u16 = |ci: &mut usize, pos: &mut usize| -> Option<u16> {
        let lo = read_u8(ci, pos)?;
        let hi = read_u8(ci, pos)?;
        Some(u16::from_le_bytes([lo, hi]))
    };

    let read_u32 = |ci: &mut usize, pos: &mut usize| -> Option<u32> {
        let b0 = read_u8(ci, pos)?;
        let b1 = read_u8(ci, pos)?;
        let b2 = read_u8(ci, pos)?;
        let b3 = read_u8(ci, pos)?;
        Some(u32::from_le_bytes([b0, b1, b2, b3]))
    };

    let cap = unique.min(1_000_000);
    out.reserve(cap.min(4_096));

    for _ in 0..cap {
        let Some(cch) = read_u16(&mut ci, &mut pos) else {
            break;
        };
        let Some(mut flags) = read_u8(&mut ci, &mut pos) else {
            break;
        };
        let mut is_utf16 = (flags & 0x01) != 0;
        let has_ext = (flags & 0x04) != 0;
        let has_rich = (flags & 0x08) != 0;
        let c_run = if has_rich {
            read_u16(&mut ci, &mut pos).unwrap_or(0) as usize
        } else {
            0
        };
        let cb_ext = if has_ext {
            read_u32(&mut ci, &mut pos).unwrap_or(0) as usize
        } else {
            0
        };

        let mut rem_chars = usize::from(cch);
        let mut utf8_bytes = 0usize;
        while rem_chars > 0 {
            if ci >= chunks.len() {
                break;
            }
            if pos >= chunks[ci].len() {
                ci += 1;
                pos = 0;
                if ci >= chunks.len() || chunks[ci].is_empty() {
                    break;
                }
                // BIFF8 CONTINUE record inside string character data starts with a 1-byte grbit.
                flags = chunks[ci][0];
                is_utf16 = (flags & 0x01) != 0;
                pos = 1;
            }
            let avail_bytes = chunks[ci].len().saturating_sub(pos);
            let char_size = if is_utf16 { 2 } else { 1 };
            let take_chars = rem_chars.min(avail_bytes / char_size);
            if take_chars == 0 {
                ci += 1;
                pos = 0;
                continue;
            }
            // Count actual UTF-8 byte length (ASCII/Latin1 = 1..2 bytes, UTF-16 = 1..3 bytes).
            if !is_utf16 {
                for &b in &chunks[ci][pos..pos + take_chars] {
                    utf8_bytes += if b < 0x80 { 1 } else { 2 };
                }
            } else {
                for pair in chunks[ci][pos..pos + take_chars * 2].chunks_exact(2) {
                    let u = u16::from_le_bytes([pair[0], pair[1]]);
                    utf8_bytes += if u < 0x80 {
                        1
                    } else if u < 0x800 {
                        2
                    } else {
                        3
                    };
                }
            }
            pos += take_chars * char_size;
            rem_chars -= take_chars;
        }

        // Skip rich-text formatting runs (4 bytes each) and phonetic ext bytes.
        let mut skip = c_run.saturating_mul(4).saturating_add(cb_ext);
        while skip > 0 && advance_chunk(&mut ci, &mut pos) {
            let avail = chunks[ci].len().saturating_sub(pos);
            let take = skip.min(avail);
            pos += take;
            skip -= take;
        }
        out.push(utf8_bytes);
    }

    Ok(())
}
