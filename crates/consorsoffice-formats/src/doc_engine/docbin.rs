//! Legacy `[MS-DOC]` binary `.doc` adapter backed by `docx4-docbin` + `docx4-cfb`.
//!
//! Enforces ConsorsOffice PD-262 CFB security limits (4,096 directory entries, 64 MiB stream cap,
//! 256 MiB container cap, and container-wide FAT+MiniFAT cross-stream sector sharing rejection)
//! and maps `docx4-docbin` errors into neutral Korean [`ConsorsOfficeError`] values.

use docx4_docbin::cfb::CfbContainer;
use docx4_docbin::{
    convert_doc_to_docx_bytes_with_limits, convert_docx_to_doc_bytes_with_limits,
    open_doc_bytes_with_password, write_doc_bytes, DocBinDocument,
};
use docx4_model::{
    Block, Body, InlineNode, Paragraph, Run, RunItem, Table, TableCell, TableRow, WordDocument,
};

use crate::decode_budget::{DecodeBudget, MAX_UTF8_BYTES_PER_UNIT};
use crate::legacy_ole2_codec::LegacyDocPayload;
use crate::ole2_codec::{read_len_prefixed_utf16le, read_u32_le};
use crate::{ConsorsOfficeError, RichDocument};

use super::{
    consorsoffice_cfb_limits, consorsoffice_doc_write_limits, map_cfb_error, map_docbin_error,
    pack_docx_rich, read_docx,
};

const DOC_TRAILER_MAGIC: u32 = 0x454F_4443;
const DOC_FIB_FLAG_ENCRYPTED: u16 = 0x0100;
const DOC_FIB_FLAG_WHICH_TBL_STM: u16 = 0x0200;
const MAX_DOC_CLX_DECODED_BYTES: usize = 64 * 1024 * 1024;

/// Decodes a legacy `[MS-DOC]` binary file into a [`RichDocument`] via `docx4-docbin` → `docx4`.
pub fn read_doc(
    bytes: &[u8],
    password: Option<&str>,
) -> Result<(RichDocument, Vec<String>), ConsorsOfficeError> {
    validate_cfb_and_piece_budget(bytes, password)?;
    let docx_bytes =
        convert_doc_to_docx_bytes_with_limits(bytes, password, consorsoffice_cfb_limits())
            .map_err(map_docbin_error)?;
    read_docx(&docx_bytes)
}

/// Encodes a [`RichDocument`] into a legacy `[MS-DOC]` binary CFB file via `docx4-docbin`.
pub fn pack_doc_rich(doc: &RichDocument) -> Result<Vec<u8>, ConsorsOfficeError> {
    let docx_bytes = pack_docx_rich(doc)?;
    convert_docx_to_doc_bytes_with_limits(&docx_bytes, &consorsoffice_doc_write_limits())
        .map_err(map_docbin_error)
}

/// Encodes a flat [`LegacyDocPayload`] into a spec-compliant `[MS-DOC]` binary CFB file via
/// `docx4-docbin`'s pure-Rust `[MS-DOC]` writer.
pub fn pack_doc_flat(payload: &LegacyDocPayload) -> Result<Vec<u8>, ConsorsOfficeError> {
    let mut blocks = Vec::with_capacity(payload.paragraphs.len() + payload.tables.len());
    for text in &payload.paragraphs {
        let mut p = Paragraph::default();
        if !text.is_empty() {
            p.inlines.push(InlineNode::Run(Run {
                items: vec![RunItem::Text(text.clone())],
                ..Run::default()
            }));
        }
        blocks.push(Block::Paragraph(p));
    }
    for tbl in &payload.tables {
        let rows: Vec<TableRow> = tbl
            .iter()
            .map(|row| {
                let cells = row
                    .iter()
                    .map(|cell_text| {
                        let mut cp = Paragraph::default();
                        if !cell_text.is_empty() {
                            cp.inlines.push(InlineNode::Run(Run {
                                items: vec![RunItem::Text(cell_text.clone())],
                                ..Run::default()
                            }));
                        }
                        TableCell {
                            blocks: vec![Block::Paragraph(cp)],
                            ..TableCell::default()
                        }
                    })
                    .collect();
                TableRow {
                    cells,
                    ..TableRow::default()
                }
            })
            .collect();
        if !rows.is_empty() {
            blocks.push(Block::Table(Table {
                rows,
                ..Table::default()
            }));
        }
    }
    let wdoc = WordDocument {
        declaration: None,
        root_qname: "w:document".to_string(),
        root_attrs: Vec::new(),
        namespaces: docx4_xml::NamespaceRegistry::default(),
        pre_body_elements: Vec::new(),
        body: Body {
            attrs: Vec::new(),
            blocks,
            final_sect_pr: None,
        },
        post_body_elements: Vec::new(),
    };
    write_doc_bytes(&wdoc, &consorsoffice_doc_write_limits()).map_err(map_docbin_error)
}

/// Decodes a legacy `[MS-DOC]` binary CFB file into a flat [`LegacyDocPayload`] via `docx4-docbin`.
///
/// Enforces PD-262 CFB limits (including FAT+MiniFAT cross-stream sector sharing rejection),
/// FIB `fEncrypted` rejection before any trailer inspection, `fWhichTblStm`-guided table stream
/// selection, and piece-table fan-out decode budgets before decoding text.
pub fn unpack_doc_flat(bytes: &[u8]) -> Result<LegacyDocPayload, ConsorsOfficeError> {
    let (word_stream, table_stream) = validate_cfb_and_piece_budget(bytes, None)?;

    if let Some(trailer) = try_read_extended_trailer(&word_stream)? {
        return Ok(trailer);
    }

    let doc = open_doc_bytes_with_password(bytes, None, consorsoffice_cfb_limits())
        .map_err(map_docbin_error)?;
    let mut payload = docbin_to_legacy_payload(&doc);
    if payload.paragraphs.is_empty() && payload.tables.is_empty() {
        let ccp_text = word_stream
            .get(0x004C..0x0050)
            .map_or(0, |b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]));
        if ccp_text == 0 {
            if let Some(table) = table_stream.as_deref() {
                payload.paragraphs = extract_clx_piece_paragraphs(&word_stream, table);
            }
        }
    }
    Ok(payload)
}

/// Bounded fallback for minimal synthetic `[MS-DOC]` containers whose `FibRgLw.ccpText` is 0
/// while `fcClx`/`lcbClx` carries a valid `PlcPcd` piece table (pre-validated by
/// [`check_piece_table_fanout`]).
fn extract_clx_piece_paragraphs(word_doc: &[u8], table: &[u8]) -> Vec<String> {
    if word_doc.len() < 0x01AA || table.len() < 5 {
        return Vec::new();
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
            return Vec::new();
        }
        let grpprl_len = u16::from_le_bytes([clx[pos + 1], clx[pos + 2]]) as usize;
        pos = pos.saturating_add(3).saturating_add(grpprl_len);
    }
    if pos + 5 > clx.len() || clx[pos] != 0x02 {
        return Vec::new();
    }
    let lcb = u32::from_le_bytes([clx[pos + 1], clx[pos + 2], clx[pos + 3], clx[pos + 4]]) as usize;
    let plc_start = pos + 5;
    let Some(plc_end) = plc_start.checked_add(lcb) else {
        return Vec::new();
    };
    if lcb < 16 || !(lcb - 4).is_multiple_of(12) || plc_end > clx.len() {
        return Vec::new();
    }
    let piece_count = (lcb - 4) / 12;
    let plc = &clx[plc_start..plc_end];
    let pcd_base = (piece_count + 1) * 4;
    let mut out = String::new();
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
        let chars = cp_end.saturating_sub(cp_start);
        if chars == 0 {
            continue;
        }
        let pcd = pcd_base + i * 8;
        let fc_raw = u32::from_le_bytes([plc[pcd + 2], plc[pcd + 3], plc[pcd + 4], plc[pcd + 5]]);
        let compressed = (fc_raw & 0x4000_0000) != 0;
        let fc = (fc_raw & 0x3FFF_FFFF) as usize;
        if compressed {
            let off = fc / 2;
            if let Some(slice) = word_doc.get(off..off.saturating_add(chars)) {
                for &b in slice {
                    out.push(b as char);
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
    out.split(['\r', '\n'])
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .collect()
}

/// Reads `WordDocument` and the FIB-selected table stream (`1Table` when `fWhichTblStm` is set,
/// `0Table` otherwise), enforcing PD-262 CFB limits, FIB `fEncrypted` rejection when no password
/// is supplied, and CLX piece-table fan-out budgets. Uses zero-copy `Ole2ContainerCodec::unpack`
/// when possible so `bytes.to_vec()` is not duplicated before `docx4-docbin`.
pub(crate) fn validate_cfb_and_piece_budget(
    bytes: &[u8],
    password: Option<&str>,
) -> Result<(Vec<u8>, Option<Vec<u8>>), ConsorsOfficeError> {
    let limits = consorsoffice_cfb_limits();
    CfbContainer::inspect_header(bytes, limits).map_err(map_cfb_error)?;

    let (word_stream, table_stream) = match crate::Ole2ContainerCodec::unpack(bytes) {
        Ok(streams) => {
            let word = streams
                .iter()
                .find(|s| s.name.eq_ignore_ascii_case("WordDocument"))
                .map(|s| s.data.clone())
                .ok_or_else(|| {
                    ConsorsOfficeError::CorruptedContainer(
                        "OLE2 문서 필수 스트림(WordDocument)이 누락되었습니다.".to_string(),
                    )
                })?;
            let table_name = fib_table_stream_name(&word, password)?;
            let table = streams
                .iter()
                .find(|s| s.name.eq_ignore_ascii_case(table_name))
                .map(|s| s.data.clone());
            (word, table)
        }
        Err(
            err @ (ConsorsOfficeError::SecurityViolation(_)
            | ConsorsOfficeError::ResourceBudgetExceeded(_)),
        ) => return Err(err),
        Err(_) => {
            let cfb = CfbContainer::open(bytes.to_vec(), limits).map_err(map_cfb_error)?;
            let word = cfb.read_stream("WordDocument").map_err(map_cfb_error)?;
            let table_name = fib_table_stream_name(&word, password)?;
            let table = cfb.read_stream(table_name).ok();
            (word, table)
        }
    };

    check_piece_table_fanout(&word_stream, table_stream.as_deref())?;
    Ok((word_stream, table_stream))
}

fn fib_table_stream_name(
    word_stream: &[u8],
    password: Option<&str>,
) -> Result<&'static str, ConsorsOfficeError> {
    if word_stream.len() < 12 {
        return Ok("1Table");
    }
    let flags = u16::from_le_bytes([word_stream[10], word_stream[11]]);
    if password.is_none() && (flags & DOC_FIB_FLAG_ENCRYPTED) != 0 {
        return Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
            crate::DocumentFormat::Doc,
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
    let title = read_len_prefixed_utf16le(word, &mut off, 4_096)?;
    let _paper = read_len_prefixed_utf16le(word, &mut off, 256)?;
    let _header = read_len_prefixed_utf16le(word, &mut off, 4_096)?;
    let _footer = read_len_prefixed_utf16le(word, &mut off, 4_096)?;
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
        let _style = read_len_prefixed_utf16le(word, &mut off, 256)?;
        let _align = read_len_prefixed_utf16le(word, &mut off, 256)?;
        let _font = read_len_prefixed_utf16le(word, &mut off, 256)?;
        if off + 9 > word.len() {
            return Err(ConsorsOfficeError::CorruptedContainer(
                "DOC 문단 서식 필드가 잘렸습니다.".to_string(),
            ));
        }
        off += 9;
        paragraphs.push(read_len_prefixed_utf16le(word, &mut off, 1_048_576)?);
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
        let _caption = read_len_prefixed_utf16le(word, &mut off, 4_096)?;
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
                row.push(read_len_prefixed_utf16le(word, &mut off, 262_144)?);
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

fn docbin_to_legacy_payload(doc: &DocBinDocument) -> LegacyDocPayload {
    let title = doc
        .summary
        .title
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "문서".to_string());
    let mut paragraphs = Vec::new();
    let mut tables = Vec::new();

    if let Ok(wdoc) = doc.to_word_document() {
        for blk in &wdoc.body.blocks {
            match blk {
                Block::Paragraph(p) => {
                    let t = p.plain_text();
                    if !t.is_empty() {
                        paragraphs.push(t);
                    }
                }
                Block::Table(tbl) => {
                    let rows: Vec<Vec<String>> = tbl
                        .rows
                        .iter()
                        .map(|r| {
                            r.cells
                                .iter()
                                .map(|c| {
                                    c.blocks
                                        .iter()
                                        .filter_map(|cb| match cb {
                                            Block::Paragraph(cp) => Some(cp.plain_text()),
                                            _ => None,
                                        })
                                        .collect::<Vec<_>>()
                                        .join("\n")
                                })
                                .collect()
                        })
                        .collect();
                    if !rows.is_empty() {
                        tables.push(rows);
                    }
                }
                _ => {}
            }
        }
    } else {
        let plain = doc.plain_text();
        paragraphs = plain
            .lines()
            .filter(|l| !l.is_empty())
            .map(ToString::to_string)
            .collect();
    }

    LegacyDocPayload {
        title,
        paragraphs,
        tables,
    }
}
