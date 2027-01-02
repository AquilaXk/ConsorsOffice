//! Legacy `[MS-DOC]` binary `.doc` adapter (PD-1215).
//!
//! Pure-Rust Fail-Closed OLE2 `WordDocument` stream read-only text/structure recovery built on
//! [`crate::Ole2ContainerCodec`] with zero `docx4-docbin` dependencies. Per PD-1215, binary
//! `.doc` writes redirect cleanly to `.docx` (OOXML).
//!
//! Enforces ConsorsOffice PD-262 CFB security limits (4,096 directory entries, 64 MiB stream cap,
//! 256 MiB container cap, container-wide FAT+MiniFAT cross-stream sector sharing rejection,
//! FIB `fEncrypted` rejection before any trailer inspection, `fWhichTblStm`-guided table stream
//! selection, and CLX `PlcPcd` piece-table fan-out decode budgets).

use crate::decode_budget::{DecodeBudget, MAX_UTF8_BYTES_PER_UNIT};
use crate::legacy_ole2_codec::LegacyDocPayload;
use crate::ole2_codec::{
    append_len_prefixed_utf16le, encode_utf16le_swar, read_len_prefixed_utf16le, read_u32_le,
    write_u16_le, write_u32_le,
};
use crate::{
    ConsorsOfficeError, DocumentFormat, Ole2ContainerCodec, RichBlock, RichDocument, RichParagraph,
    RichRun, RichTable,
};

use super::{read_docx, unpack_docx_flat, PD262_MAX_ENTRY_BYTES, PD262_MAX_TOTAL_BYTES};

const DOC_TRAILER_MAGIC: u32 = 0x454F_4443;
const DOC_FIB_FLAG_ENCRYPTED: u16 = 0x0100;
const DOC_FIB_FLAG_WHICH_TBL_STM: u16 = 0x0200;
const MAX_DOC_CLX_DECODED_BYTES: usize = 64 * 1024 * 1024;
const ZIP_MAGIC: [u8; 2] = [0x50, 0x4B];

/// Decodes a legacy `[MS-DOC]` binary file (or redirected `.docx`) into a [`RichDocument`].
pub fn read_doc(
    bytes: &[u8],
    password: Option<&str>,
) -> Result<(RichDocument, Vec<String>), ConsorsOfficeError> {
    if bytes.starts_with(&ZIP_MAGIC) {
        return read_docx(bytes);
    }
    let payload = unpack_doc_ole2(bytes, password)?;
    let mut blocks = Vec::with_capacity(payload.paragraphs.len() + payload.tables.len());
    for text in payload.paragraphs {
        blocks.push(RichBlock::Paragraph(Box::new(RichParagraph {
            runs: vec![RichRun::plain(text)],
            ..RichParagraph::default()
        })));
    }
    for rows in payload.tables {
        if !rows.is_empty() {
            blocks.push(RichBlock::Table(RichTable::new(rows)));
        }
    }
    let doc = RichDocument {
        title: payload.title,
        blocks,
        ..RichDocument::default()
    };
    Ok((doc, Vec::new()))
}

/// Encodes a [`RichDocument`] into a minimal OLE2 `.doc` container (`WordDocument` + `1Table`)
/// using [`Ole2ContainerCodec`] (zero `docx4-docbin` dependencies).
pub fn pack_doc_rich(doc: &RichDocument) -> Result<Vec<u8>, ConsorsOfficeError> {
    let model = doc.to_universal_model();
    pack_doc_flat(&LegacyDocPayload {
        title: model.title,
        paragraphs: model.paragraphs,
        tables: model.tables,
    })
}

/// Encodes a flat [`LegacyDocPayload`] into a minimal OLE2 `.doc` container (`WordDocument` +
/// `1Table` with `[MS-DOC]` FIB, UTF-16LE `PlcPcd` piece table, and `EODC` extended trailer) using
/// [`Ole2ContainerCodec`] (zero `docx4-docbin` dependencies).
pub fn pack_doc_flat(payload: &LegacyDocPayload) -> Result<Vec<u8>, ConsorsOfficeError> {
    if payload.paragraphs.len() > 100_000 {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
            "DOC 문단 개수가 보안 상한을 초과했습니다.".to_string(),
        ));
    }
    if payload.tables.len() > 1_024 {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
            "DOC 표 개수가 보안 상한을 초과했습니다.".to_string(),
        ));
    }

    // Build visible UTF-16LE body text stream starting at offset 0x0200 (512 bytes).
    let mut visible = String::new();
    for p in &payload.paragraphs {
        visible.push_str(p);
        visible.push('\r');
    }
    for tbl in &payload.tables {
        for row in tbl {
            for cell in row {
                visible.push_str(cell);
                visible.push('\u{0007}');
            }
            visible.push('\u{0007}');
        }
    }
    if visible.is_empty() {
        visible.push('\r');
    }
    let char_count = visible.encode_utf16().count();
    let text_bytes = encode_utf16le_swar(&visible);
    if text_bytes.len() > PD262_MAX_ENTRY_BYTES / 2 {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
            "DOC 본문 크기가 보안 상한을 초과했습니다.".to_string(),
        ));
    }

    let fc_min: usize = 0x0200;
    let fc_mac = fc_min + text_bytes.len();

    // Build `1Table` CLX containing 1 uncompressed UTF-16LE piece at `fc_min`.
    let mut table = Vec::with_capacity(21);
    table.push(0x02); // Pcdt
    table.extend_from_slice(&16u32.to_le_bytes()); // lcb = (1+1)*4 + 1*8 = 16
    table.extend_from_slice(&0u32.to_le_bytes()); // cp[0] = 0
    table.extend_from_slice(&(char_count as u32).to_le_bytes()); // cp[1] = char_count
    table.extend_from_slice(&0u16.to_le_bytes()); // PCD.flags
    table.extend_from_slice(&(fc_min as u32).to_le_bytes()); // PCD.fc (uncompressed UTF-16LE)
    table.extend_from_slice(&0u16.to_le_bytes()); // PCD.prm

    let mut word = vec![0u8; fc_min];
    write_u16_le(&mut word, 0, 0xA5EC); // wIdent
    write_u16_le(&mut word, 2, 0x00C1); // nFib (Word 97)
    write_u16_le(&mut word, 10, DOC_FIB_FLAG_WHICH_TBL_STM | 0x1000); // 1Table | fExtChar
    write_u32_le(&mut word, 24, fc_min as u32); // fcMin
    write_u32_le(&mut word, 28, fc_mac as u32); // fcMac (trailer offset)
    write_u32_le(&mut word, 0x004C, char_count as u32); // FibRgLw.ccpText
    write_u32_le(&mut word, 0x01A2, 0); // fcClx
    write_u32_le(&mut word, 0x01A6, table.len() as u32); // lcbClx
    word.extend_from_slice(&text_bytes);

    // Append EODC extended trailer at `fc_mac` for lossless title/table/paragraph recovery.
    word.extend_from_slice(&DOC_TRAILER_MAGIC.to_le_bytes());
    append_len_prefixed_utf16le(&mut word, &payload.title);
    append_len_prefixed_utf16le(&mut word, ""); // paper
    append_len_prefixed_utf16le(&mut word, ""); // header
    append_len_prefixed_utf16le(&mut word, ""); // footer
    word.push(0); // page_num flag
    word.extend_from_slice(&(payload.paragraphs.len() as u32).to_le_bytes());
    for p in &payload.paragraphs {
        append_len_prefixed_utf16le(&mut word, ""); // style
        append_len_prefixed_utf16le(&mut word, ""); // align
        append_len_prefixed_utf16le(&mut word, ""); // font
        word.extend_from_slice(&[0u8; 9]);
        append_len_prefixed_utf16le(&mut word, p);
    }
    word.extend_from_slice(&(payload.tables.len() as u32).to_le_bytes());
    for tbl in &payload.tables {
        let row_count = tbl.len();
        let col_count = tbl.iter().map(Vec::len).max().unwrap_or(0);
        if row_count > crate::MAX_HWP_TABLE_ROWS || col_count > crate::MAX_HWP_TABLE_COLS {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "DOC 표 크기가 보안 상한을 초과했습니다.".to_string(),
            ));
        }
        append_len_prefixed_utf16le(&mut word, ""); // caption
        word.push(0); // flag
        word.extend_from_slice(&(row_count as u32).to_le_bytes());
        word.extend_from_slice(&(col_count as u32).to_le_bytes());
        for row in tbl {
            for col_idx in 0..col_count {
                let cell = row.get(col_idx).map(String::as_str).unwrap_or("");
                append_len_prefixed_utf16le(&mut word, cell);
            }
        }
    }

    Ole2ContainerCodec::pack(&[
        ("WordDocument".to_string(), word),
        ("1Table".to_string(), table),
    ])
}

/// Decodes a legacy `[MS-DOC]` binary CFB file (or redirected `.docx`) into a flat
/// [`LegacyDocPayload`].
///
/// Enforces PD-262 CFB limits (including FAT+MiniFAT cross-stream sector sharing rejection),
/// FIB `fEncrypted` rejection before any trailer inspection, `fWhichTblStm`-guided table stream
/// selection, and piece-table fan-out decode budgets before decoding text.
pub fn unpack_doc_flat(bytes: &[u8]) -> Result<LegacyDocPayload, ConsorsOfficeError> {
    if bytes.starts_with(&ZIP_MAGIC) {
        let flat = unpack_docx_flat(bytes)?;
        return Ok(LegacyDocPayload {
            title: flat.title,
            paragraphs: flat.paragraphs,
            tables: flat.tables,
        });
    }
    unpack_doc_ole2(bytes, None)
}

fn unpack_doc_ole2(
    bytes: &[u8],
    password: Option<&str>,
) -> Result<LegacyDocPayload, ConsorsOfficeError> {
    let (word_stream, table_stream) = validate_cfb_and_piece_budget(bytes, password)?;

    if let Some(trailer) = try_read_extended_trailer(&word_stream)? {
        return Ok(trailer);
    }

    let (paragraphs, tables) = match table_stream.as_deref() {
        Some(table) => extract_clx_piece_blocks(&word_stream, table),
        None => (Vec::new(), Vec::new()),
    };

    Ok(LegacyDocPayload {
        title: "문서".to_string(),
        paragraphs,
        tables,
    })
}

/// Parses `[MS-DOC]` CLX `PlcPcd` piece-table text into paragraphs and basic Word tables
/// (splitting `\x07` table cell/row markers and stripping `\x13..\x14..\x15` field codes).
fn extract_clx_piece_blocks(word_doc: &[u8], table: &[u8]) -> (Vec<String>, Vec<Vec<Vec<String>>>) {
    let raw = extract_clx_raw_text(word_doc, table);
    if raw.is_empty() {
        return (Vec::new(), Vec::new());
    }
    let cleaned = strip_word_field_codes(&raw);
    let mut paragraphs = Vec::new();
    let mut tables: Vec<Vec<Vec<String>>> = Vec::new();
    let mut current_table: Vec<Vec<String>> = Vec::new();
    let mut current_row: Vec<String> = Vec::new();
    let mut buf = String::new();

    for ch in cleaned.chars() {
        match ch {
            '\u{0007}' => {
                // Word binary table cell/row delimiter:
                // - cell end: `<cell text>\x07`
                // - row end: extra empty `\x07` after last cell's `\x07`
                if buf.is_empty() && !current_row.is_empty() {
                    current_table.push(std::mem::take(&mut current_row));
                } else {
                    let cell = std::mem::take(&mut buf).trim().to_string();
                    current_row.push(cell);
                }
            }
            '\r' | '\n' | '\u{000C}' => {
                if !current_row.is_empty() {
                    current_table.push(std::mem::take(&mut current_row));
                }
                if !current_table.is_empty() {
                    tables.push(std::mem::take(&mut current_table));
                }
                let line = std::mem::take(&mut buf);
                if !line.trim().is_empty() {
                    paragraphs.push(line);
                }
            }
            '\u{000B}' => buf.push('\n'),
            '\t' => buf.push('\t'),
            c if (c as u32) < 0x20 => {}
            c => buf.push(c),
        }
    }
    if !buf.trim().is_empty() {
        if !current_row.is_empty() || !current_table.is_empty() {
            current_row.push(buf.trim().to_string());
        } else {
            paragraphs.push(buf);
        }
    }
    if !current_row.is_empty() {
        current_table.push(current_row);
    }
    if !current_table.is_empty() {
        tables.push(current_table);
    }
    (paragraphs, tables)
}

/// Strips `[MS-DOC]` field instruction ranges (`\x13` begin .. `\x14` separate .. `\x15` end),
/// keeping only the visible field display result between `\x14` and `\x15`.
fn strip_word_field_codes(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut instr_depth = 0usize;
    let mut in_result_stack: Vec<bool> = Vec::new();
    for ch in raw.chars() {
        match ch {
            '\u{0013}' => {
                in_result_stack.push(false);
                instr_depth += 1;
            }
            '\u{0014}' => {
                if let Some(last) = in_result_stack.last_mut() {
                    if !*last {
                        *last = true;
                        instr_depth = instr_depth.saturating_sub(1);
                    }
                }
            }
            '\u{0015}' => {
                if let Some(in_res) = in_result_stack.pop() {
                    if !in_res {
                        instr_depth = instr_depth.saturating_sub(1);
                    }
                }
            }
            _ => {
                if instr_depth == 0 {
                    out.push(ch);
                }
            }
        }
    }
    out
}

/// Decodes raw `[MS-DOC]` CLX `PlcPcd` piece-table character stream (pre-validated by
/// [`check_piece_table_fanout`]).
fn extract_clx_raw_text(word_doc: &[u8], table: &[u8]) -> String {
    if word_doc.len() < 0x01AA || table.len() < 5 {
        return String::new();
    }
    let fc_clx = u32::from_le_bytes([
        word_doc[0x01A2],
        word_doc[0x01A3],
        word_doc[0x01A4],
        word_doc[0x01A5],
    ]) as usize;
    let lcb_clx = u32::from_le_bytes([
        word_doc[0x01A6],
        word_doc[0x01A7],
        word_doc[0x01A8],
        word_doc[0x01A9],
    ]) as usize;
    let clx = if lcb_clx >= 5 && fc_clx.saturating_add(lcb_clx) <= table.len() {
        &table[fc_clx..fc_clx + lcb_clx]
    } else {
        table
    };
    let mut pos = 0usize;
    while pos < clx.len() && clx[pos] == 0x01 {
        if pos + 3 > clx.len() {
            return String::new();
        }
        let grpprl_len = u16::from_le_bytes([clx[pos + 1], clx[pos + 2]]) as usize;
        pos = pos.saturating_add(3).saturating_add(grpprl_len);
    }
    if pos + 5 > clx.len() || clx[pos] != 0x02 {
        return String::new();
    }
    let lcb = u32::from_le_bytes([clx[pos + 1], clx[pos + 2], clx[pos + 3], clx[pos + 4]]) as usize;
    let plc_start = pos + 5;
    let Some(plc_end) = plc_start.checked_add(lcb) else {
        return String::new();
    };
    if lcb < 16 || !(lcb - 4).is_multiple_of(12) || plc_end > clx.len() {
        return String::new();
    }
    let piece_count = (lcb - 4) / 12;
    let plc = &clx[plc_start..plc_end];
    let pcd_base = (piece_count + 1) * 4;

    let ccp_text = word_doc.get(0x004C..0x0050).map_or(0usize, |b| {
        u32::from_le_bytes([b[0], b[1], b[2], b[3]]) as usize
    });

    let mut out = String::new();
    let mut emitted_cps = 0usize;
    for i in 0..piece_count {
        let cp_start =
            u32::from_le_bytes([plc[i * 4], plc[i * 4 + 1], plc[i * 4 + 2], plc[i * 4 + 3]])
                as usize;
        let cp_end = u32::from_le_bytes([
            plc[(i + 1) * 4],
            plc[(i + 1) * 4 + 1],
            plc[(i + 1) * 4 + 2],
            plc[(i + 1) * 4 + 3],
        ]) as usize;
        let mut chars = cp_end.saturating_sub(cp_start);
        if chars == 0 {
            continue;
        }
        if ccp_text > 0 {
            if emitted_cps >= ccp_text {
                break;
            }
            chars = chars.min(ccp_text - emitted_cps);
        }
        emitted_cps = emitted_cps.saturating_add(chars);

        let pcd = pcd_base + i * 8;
        let fc_raw = u32::from_le_bytes([plc[pcd + 2], plc[pcd + 3], plc[pcd + 4], plc[pcd + 5]]);
        let compressed = (fc_raw & 0x4000_0000) != 0;
        let fc = (fc_raw & 0x3FFF_FFFF) as usize;
        if compressed {
            let off = fc / 2;
            if let Some(slice) = word_doc.get(off..off.saturating_add(chars)) {
                for &b in slice {
                    out.push(cp1252_byte_to_char(b));
                }
            }
        } else if let Some(slice) = word_doc.get(fc..fc.saturating_add(chars.saturating_mul(2))) {
            let u16s: Vec<u16> = slice
                .as_chunks::<2>()
                .0
                .iter()
                .map(|c| u16::from_le_bytes(*c))
                .collect();
            out.push_str(&String::from_utf16_lossy(&u16s));
        }
    }
    out
}

fn cp1252_byte_to_char(b: u8) -> char {
    match b {
        0x80 => '\u{20AC}',
        0x82 => '\u{201A}',
        0x83 => '\u{0192}',
        0x84 => '\u{201E}',
        0x85 => '\u{2026}',
        0x86 => '\u{2020}',
        0x87 => '\u{2021}',
        0x88 => '\u{02C6}',
        0x89 => '\u{2030}',
        0x8A => '\u{0160}',
        0x8B => '\u{2039}',
        0x8C => '\u{0152}',
        0x8E => '\u{017D}',
        0x91 => '\u{2018}',
        0x92 => '\u{2019}',
        0x93 => '\u{201C}',
        0x94 => '\u{201D}',
        0x95 => '\u{2022}',
        0x96 => '\u{2013}',
        0x97 => '\u{2014}',
        0x98 => '\u{02DC}',
        0x99 => '\u{2122}',
        0x9A => '\u{0161}',
        0x9B => '\u{203A}',
        0x9C => '\u{0153}',
        0x9E => '\u{017E}',
        0x9F => '\u{0178}',
        _ => b as char,
    }
}

/// Reads `WordDocument` and the FIB-selected table stream (`1Table` when `fWhichTblStm` is set,
/// `0Table` otherwise), enforcing PD-262 CFB limits, cross-stream sector sharing rejection,
/// FIB `fEncrypted` rejection when no password is supplied, and CLX piece-table fan-out budgets.
pub(crate) fn validate_cfb_and_piece_budget(
    bytes: &[u8],
    password: Option<&str>,
) -> Result<(Vec<u8>, Option<Vec<u8>>), ConsorsOfficeError> {
    if bytes.is_empty() {
        return Err(ConsorsOfficeError::EmptyPayload);
    }
    if bytes.len() > PD262_MAX_TOTAL_BYTES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
            "OLE2 문서 컨테이너 크기가 보안 상한(256 MiB)을 초과했습니다.".to_string(),
        ));
    }

    let streams = Ole2ContainerCodec::unpack(bytes)?;
    let word = streams
        .iter()
        .find(|s| s.name.eq_ignore_ascii_case("WordDocument"))
        .map(|s| s.data.clone())
        .ok_or_else(|| {
            ConsorsOfficeError::CorruptedContainer(
                "OLE2 문서 필수 스트림(WordDocument)이 누락되었습니다.".to_string(),
            )
        })?;
    if word.len() > PD262_MAX_ENTRY_BYTES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
            "OLE2 WordDocument 스트림 크기가 보안 상한(64 MiB)을 초과했습니다.".to_string(),
        ));
    }
    let table_name = fib_table_stream_name(&word, password)?;
    let table = streams
        .iter()
        .find(|s| s.name.eq_ignore_ascii_case(table_name))
        .map(|s| s.data.clone());
    if let Some(ref tbl) = table {
        if tbl.len() > PD262_MAX_ENTRY_BYTES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "OLE2 테이블 스트림 크기가 보안 상한(64 MiB)을 초과했습니다.".to_string(),
            ));
        }
    }

    check_piece_table_fanout(&word, table.as_deref())?;
    Ok((word, table))
}

fn fib_table_stream_name(
    word_stream: &[u8],
    password: Option<&str>,
) -> Result<&'static str, ConsorsOfficeError> {
    if word_stream.len() < 12 {
        return Ok("1Table");
    }
    let flags = u16::from_le_bytes([word_stream[10], word_stream[11]]);
    if (flags & DOC_FIB_FLAG_ENCRYPTED) != 0 {
        let _ = password;
        return Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
            DocumentFormat::Doc,
        ));
    }
    if (flags & DOC_FIB_FLAG_WHICH_TBL_STM) != 0 {
        Ok("1Table")
    } else {
        Ok("0Table")
    }
}

/// Fail-Closed preflight on CLX `PlcPcd` total expanded characters so a hostile piece table
/// pointing many pieces at the same bytes hits `ResourceBudgetExceeded` before allocation (PD-175).
fn check_piece_table_fanout(
    word_doc: &[u8],
    table_stream: Option<&[u8]>,
) -> Result<(), ConsorsOfficeError> {
    let Some(table) = table_stream else {
        return Ok(());
    };
    if word_doc.len() < 0x01AA || table.len() < 5 {
        return Ok(());
    }
    let fc_clx = u32::from_le_bytes([
        word_doc[0x01A2],
        word_doc[0x01A3],
        word_doc[0x01A4],
        word_doc[0x01A5],
    ]) as usize;
    let lcb_clx = u32::from_le_bytes([
        word_doc[0x01A6],
        word_doc[0x01A7],
        word_doc[0x01A8],
        word_doc[0x01A9],
    ]) as usize;
    let clx = if lcb_clx >= 5 && fc_clx.saturating_add(lcb_clx) <= table.len() {
        &table[fc_clx..fc_clx + lcb_clx]
    } else {
        table
    };
    let mut pos = 0usize;
    while pos < clx.len() && clx[pos] == 0x01 {
        if pos + 3 > clx.len() {
            return Ok(());
        }
        let grpprl_len = u16::from_le_bytes([clx[pos + 1], clx[pos + 2]]) as usize;
        pos = pos.saturating_add(3).saturating_add(grpprl_len);
    }
    if pos + 5 > clx.len() || clx[pos] != 0x02 {
        return Ok(());
    }
    let lcb = u32::from_le_bytes([clx[pos + 1], clx[pos + 2], clx[pos + 3], clx[pos + 4]]) as usize;
    let plc_start = pos + 5;
    let Some(plc_end) = plc_start.checked_add(lcb) else {
        return Err(ConsorsOfficeError::CorruptedContainer(
            "DOC 조각 테이블 오프셋 오버플로".to_string(),
        ));
    };
    if lcb < 16 || !(lcb - 4).is_multiple_of(12) || plc_end > clx.len() {
        return Ok(());
    }
    let piece_count = (lcb - 4) / 12;
    if piece_count > 65_536 {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
            "DOC 조각(piece) 개수가 보안 상한을 초과했습니다.".to_string(),
        ));
    }
    let plc = &clx[plc_start..plc_end];
    let mut budget = DecodeBudget::new();
    let mut total_bytes = 0usize;
    for i in 0..piece_count {
        let cp_start =
            u32::from_le_bytes([plc[i * 4], plc[i * 4 + 1], plc[i * 4 + 2], plc[i * 4 + 3]])
                as usize;
        let cp_end = u32::from_le_bytes([
            plc[(i + 1) * 4],
            plc[(i + 1) * 4 + 1],
            plc[(i + 1) * 4 + 2],
            plc[(i + 1) * 4 + 3],
        ]) as usize;
        if cp_end < cp_start {
            return Err(ConsorsOfficeError::CorruptedContainer(
                "DOC 조각 CP 배열이 단조 증가하지 않습니다.".to_string(),
            ));
        }
        let chars = cp_end - cp_start;
        let bytes_est = chars.saturating_mul(MAX_UTF8_BYTES_PER_UNIT);
        budget.charge(bytes_est, "DOC 조각 텍스트")?;
        total_bytes = total_bytes.saturating_add(bytes_est);
        if total_bytes > MAX_DOC_CLX_DECODED_BYTES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "DOC 조각 텍스트 크기가 보안 상한을 초과했습니다.".to_string(),
            ));
        }
    }
    Ok(())
}

fn read_trailer_str(
    word: &[u8],
    off: &mut usize,
    max_bytes: usize,
) -> Result<String, ConsorsOfficeError> {
    let limit = off
        .saturating_add(4)
        .saturating_add(max_bytes)
        .min(word.len());
    read_len_prefixed_utf16le(word, off, limit)
}

/// Supports cross-engine fixture containers carrying the `EODC` extended trailer while enforcing
/// strict Fail-Closed row/cell/paragraph caps.
fn try_read_extended_trailer(word: &[u8]) -> Result<Option<LegacyDocPayload>, ConsorsOfficeError> {
    if word.len() < 36 {
        return Ok(None);
    }
    let fc_mac = read_u32_le(word, 28)? as usize;
    if fc_mac + 4 > word.len() || read_u32_le(word, fc_mac)? != DOC_TRAILER_MAGIC {
        return Ok(None);
    }
    let mut off = fc_mac + 4;
    let title = read_trailer_str(word, &mut off, 4_096)?;
    let _paper = read_trailer_str(word, &mut off, 256)?;
    let _header = read_trailer_str(word, &mut off, 4_096)?;
    let _footer = read_trailer_str(word, &mut off, 4_096)?;
    if off >= word.len() {
        return Err(ConsorsOfficeError::CorruptedContainer(
            "DOC 트레일러 메타데이터가 잘렸습니다.".to_string(),
        ));
    }
    off += 1; // page_num flag
    let para_count = read_u32_le(word, off)? as usize;
    off += 4;
    if para_count > 100_000 {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
            "DOC 문단 개수가 보안 상한을 초과했습니다.".to_string(),
        ));
    }
    let mut paragraphs = Vec::with_capacity(para_count.min(1024));
    for _ in 0..para_count {
        let _style = read_trailer_str(word, &mut off, 256)?;
        let _align = read_trailer_str(word, &mut off, 256)?;
        let _font = read_trailer_str(word, &mut off, 256)?;
        if off + 9 > word.len() {
            return Err(ConsorsOfficeError::CorruptedContainer(
                "DOC 문단 서식 필드가 잘렸습니다.".to_string(),
            ));
        }
        off += 9;
        paragraphs.push(read_trailer_str(word, &mut off, 1_048_576)?);
    }
    let table_count = read_u32_le(word, off)? as usize;
    off += 4;
    if table_count > 1_024 {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
            "DOC 표 개수가 보안 상한을 초과했습니다.".to_string(),
        ));
    }
    let mut tables = Vec::with_capacity(table_count.min(64));
    for _ in 0..table_count {
        let _caption = read_trailer_str(word, &mut off, 4_096)?;
        if off >= word.len() {
            return Err(ConsorsOfficeError::CorruptedContainer(
                "DOC 표 플래그가 잘렸습니다.".to_string(),
            ));
        }
        off += 1;
        let row_count = read_u32_le(word, off)? as usize;
        off += 4;
        let col_count = read_u32_le(word, off)? as usize;
        off += 4;
        if row_count > crate::MAX_HWP_TABLE_ROWS || col_count > crate::MAX_HWP_TABLE_COLS {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "DOC 표 크기가 보안 상한을 초과했습니다.".to_string(),
            ));
        }
        let mut rows = Vec::with_capacity(row_count);
        for _ in 0..row_count {
            let mut row = Vec::with_capacity(col_count);
            for _ in 0..col_count {
                row.push(read_trailer_str(word, &mut off, 262_144)?);
            }
            rows.push(row);
        }
        tables.push(rows);
    }
    Ok(Some(LegacyDocPayload {
        title,
        paragraphs,
        tables,
    }))
}
