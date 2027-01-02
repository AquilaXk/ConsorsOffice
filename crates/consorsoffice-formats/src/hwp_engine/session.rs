//! Stateful native `hwp2x` editing session adapter with PD-262 Fail-Closed bounds,
//! shared host font database injection, and zeroizing save-password storage.

use std::collections::{BTreeMap, VecDeque};
use std::fmt;
use std::sync::atomic::{compiler_fence, Ordering};
use std::sync::{Arc, Mutex};

use crate::hwp_engine::rhwp_compat::model::{
    FieldControl, FieldKind, InlineControl, Paragraph, Run, Table, TablePageBreak, TextWrapMode,
};
use crate::hwp_engine::rhwp_compat::{
    Document, EditCommand, EditorSession, HwpEngineError, ParseLimits, RenderProfile,
};
use base64::Engine as _;
use serde::Serialize;
use serde_json::Value;

/// Re-exported table page-break policy enum for session consumers.
pub type HwpTablePageBreak = TablePageBreak;
use sha2::{Digest as _, Sha256};
use subtle::ConstantTimeEq as _;

use super::chart::{
    chart_by_ref, chart_by_ref_mut, chart_kind_name, collect_chart_refs,
    collect_charts_in_render_order, format_chart_number, parse_chart_kind,
    patch_hwp5_chart_records, patch_hwpx_chart_parts,
};
pub use super::chart::{HwpChartContainerRef, HwpChartRef};
use super::chart_layout::{
    build_chart_layout_map, inject_empty_chart_frames, is_empty_chart, ChartLayoutMap,
};
use super::control_layout::{compute_page_control_layout_with, HwpControlLayoutItem};
use super::doc_meta::{patch_exported_with_session_meta, read_hwp_session_meta, HwpSessionMeta};
use super::encrypt::{encrypt_hwp5_cfb, encrypt_hwpx_package};
use super::field_roundtrip::{
    collect_page_num_fields, collect_textbox_border_fills, restore_page_num_fields,
    restore_textbox_border_fills,
};
use super::hwpx_equation_patch::patch_hwpx_equation_roundtrip;
use super::memo::{
    collect_memo_anchors_with_path, parse_hwpx_memos, patch_hwpx_with_memos, rebuild_memo_fields,
    remove_memo_field_by_id, validate_memo_shape, wrap_paragraph_range, HwpMemo, HwpMemoPathEntry,
    HwpMemoShape, MAX_HW_MEMOS, MAX_HW_MEMO_META_BYTES, MAX_HW_MEMO_TEXT_BYTES,
};
use super::note_layout::{
    apply_note_plan, build_note_layout, note_signature, virtual_page_tree, NoteLayout,
};
use super::note_props::{
    migrate_note_props_for_document, note_props_for_export, patch_hwp5_distribution_note_meta,
    patch_hwp5_note_meta, patch_hwpx_note_meta, read_note_meta, NoteObjectProps,
};
use super::object_props::{
    lookup_object_ext, merge_ext_patch, migrate_legacy_object_props, nested_cell_object_key,
    nested_header_footer_object_key, overlay_ext, resolve_cell_path, resolve_cell_path_mut,
    resolve_header_footer_paragraph, resolve_header_footer_paragraph_mut, stable_object_key,
    HeaderFooterKind, EMF_COMPAT_EXT_KEYS, PICTURE_EXT_KEYS, SHAPE_EXT_KEYS,
};
use super::object_render::{augment_page_tree, has_visual_object_props};
use super::{
    detect_hwp_security_level, host_hwp_font_env, infer_hwp_format, is_hwp_distribution,
    is_hwp_encrypted, map_hwp2x_error, parse_hwp_bytes_with_limits, pd262_parse_limits,
    register_user_host_hwp_font, repack_hwpx_with_ratio_guard,
};
use crate::{ConsorsOfficeError, DocumentFormat};

/// Maximum raw document input bytes accepted by a stateful HWP session (64 MiB).
pub const MAX_HWP_SESSION_INPUT_BYTES: usize = 64 * 1024 * 1024;
/// Maximum raw font face bytes accepted by `registerHostFont` (16 MiB).
pub const MAX_HWP_SESSION_FONT_BYTES: usize = 16 * 1024 * 1024;
/// Strict pre-decode Base64 ceiling for a 64 MiB binary document payload.
pub const MAX_HWP_SESSION_BASE64_LEN: usize = (MAX_HWP_SESSION_INPUT_BYTES / 3) * 4 + 4;
/// Strict pre-decode Base64 ceiling for a 16 MiB binary font payload.
pub const MAX_HWP_SESSION_FONT_BASE64_LEN: usize = (MAX_HWP_SESSION_FONT_BYTES / 3) * 4 + 4;
/// Maximum commands accepted in a single `executeBatch` transaction.
pub const MAX_HWP_SESSION_BATCH_COMMANDS: usize = 4_096;
/// Maximum initial page layer trees embedded in `getSnapshot`.
pub const MAX_HWP_SESSION_INITIAL_TREES: usize = 16;
/// Maximum dirty page layer trees embedded in a single `EditTurnDelta`.
pub const MAX_HWP_SESSION_DELTA_TREES: usize = EditorSession::MAX_DELTA_DIRTY_PAGES;
/// Maximum character count accepted for a document save password.
pub const MAX_HWP_SAVE_PASSWORD_CHARS: usize = 44;
/// Maximum in-memory document snapshots retained per session for O(1) undo/redo restore.
pub const MAX_HWP_SESSION_SNAPSHOTS: usize = 100;
/// Maximum cumulative bytes of in-memory snapshots retained per session (128 MiB).
pub const MAX_HWP_SESSION_SNAPSHOT_BYTES: usize = 128 * 1024 * 1024;
/// Maximum paragraphs returned in a single cursor-paginated direct read.
pub const MAX_DIRECT_READ_PARAGRAPHS: usize = 200;
/// Maximum UTF-8 text bytes returned in a single cursor-paginated direct read (64 KiB).
pub const MAX_DIRECT_READ_BYTES: usize = 64 * 1024;
/// Maximum Unicode scalar characters clipped per paragraph in direct reads.
pub const MAX_DIRECT_READ_PARA_CHARS: usize = 8_000;
/// Maximum rows returned in a single direct `readTableRows` call.
pub const MAX_TABLE_READ_ROWS: usize = 256;
/// Maximum cells returned in a single direct `readTableRows` call.
pub const MAX_TABLE_READ_CELLS: usize = 4_096;
/// Maximum UTF-8 bytes returned in a single direct `readTableRows` call (256 KiB).
pub const MAX_TABLE_READ_BYTES: usize = 256 * 1024;
/// Maximum rows accepted in a single atomic `patchTableRows` call.
pub const MAX_TABLE_PATCH_ROWS: usize = 256;
/// Maximum cells accepted in a single atomic `patchTableRows` call.
pub const MAX_TABLE_PATCH_CELLS: usize = 4_096;
/// Maximum total cells (`rows * cols`) accepted by `create_table_with_properties`.
pub const MAX_TABLE_CREATE_CELLS: usize = 16_384;
/// Maximum UTF-8 text bytes accepted in a single atomic `patchTableRows` call (256 KiB).
pub const MAX_TABLE_PATCH_BYTES: usize = 256 * 1024;
/// Maximum outline items returned in an enhanced `readDocumentOutline` summary.
pub const MAX_ENHANCED_OUTLINE_ITEMS: usize = 512;
/// Maximum serialized byte budget for an enhanced `readDocumentOutline` summary (32 KiB).
pub const MAX_ENHANCED_OUTLINE_BYTES: usize = 32 * 1024;
/// Row-count threshold above which a table is treated as a multi-page layout candidate.
pub const MULTI_PAGE_TABLE_ROW_THRESHOLD: usize = 15;
/// Maximum cell spacing accepted by `setTableProperties` in HWPUNIT.
pub const MAX_TABLE_CELL_SPACING_HU: i32 = 50_000;
const MAX_CURSOR_LEN: usize = 128;
const MAX_HEADER_SUMMARY_CHARS: usize = 120;
const MAX_ESTIMATE_DEPTH: usize = 16;

const DEFAULT_SNAPSHOT_OUTLINE_MAX_ITEMS: usize = 256;
const DEFAULT_SNAPSHOT_OUTLINE_MAX_BYTES: usize = 65_536;
const MAX_CACHE_SECTIONS: usize = 64;
const MAX_CACHE_PARAS: usize = 512;
const MAX_CACHE_TEXT_BYTES: usize = 256 * 1024;
const MAX_CACHE_TABLES: usize = 64;
const MAX_CACHE_CELLS_PER_TABLE: usize = 256;
const BASELINE_SESSION_BYTES: usize = 64 * 1024;
const SAMPLE_SESSION_BYTES: usize = 128 * 1024;
const DEFAULT_PAGE_WIDTH_PX: f64 = 793.700_787_4;
const DEFAULT_PAGE_HEIGHT_PX: f64 = 1_122.519_685;

/// Neutral error messages for password-protected save/verify paths (never echo any secret).
pub const MSG_PASSWORD_NOT_SET: &str = "문서 암호가 설정되어 있지 않습니다.";
pub const MSG_WRONG_CURRENT_PASSWORD: &str = "현재 암호가 맞지 않습니다.";
pub const MSG_PASSWORD_EMPTY: &str = "문서 암호를 입력해 주세요.";
pub const MSG_PASSWORD_TOO_LONG: &str = "문서 암호는 44자까지 입력할 수 있습니다.";
pub const MSG_PASSWORD_CONTROL_CHARS: &str = "암호에 제어 문자를 포함할 수 없습니다.";
pub const MSG_PROTECTED_EXPORT_FAILED: &str = "암호 문서를 만들지 못했습니다.";
pub const MSG_PROTECTED_VERIFY_FAILED: &str = "암호 문서를 다시 열지 못했습니다.";
pub const MSG_PROTECTED_OPENS_PLAIN: &str = "암호 문서가 암호 없이도 열립니다.";

/// Returns PD-262 [`ParseLimits`] clamped to the 64 MiB stateful HWP session ceiling.
pub const fn session_parse_limits() -> ParseLimits {
    pd262_parse_limits().with_max_input_bytes(MAX_HWP_SESSION_INPUT_BYTES)
}

/// Zeroizing secret string buffer whose bytes are overwritten on clear and drop.
/// `Debug` output is always redacted so secrets never appear in logs or diagnostics.
pub struct ZeroizingSecret {
    bytes: Vec<u8>,
}

impl ZeroizingSecret {
    /// Copies `secret` into a zeroizing byte buffer.
    pub fn new(secret: &str) -> Self {
        Self {
            bytes: secret.as_bytes().to_vec(),
        }
    }

    /// Takes ownership of a `String` without copying so its buffer is zeroed on drop.
    pub fn from_owned(secret: String) -> Self {
        Self {
            bytes: secret.into_bytes(),
        }
    }

    /// Borrows the secret as UTF-8.
    pub fn as_str(&self) -> &str {
        std::str::from_utf8(&self.bytes).unwrap_or("")
    }

    /// Returns `true` when the buffer is empty.
    pub fn is_empty(&self) -> bool {
        self.bytes.is_empty()
    }

    /// Compares this secret against `candidate` in constant time.
    pub fn constant_time_eq(&self, candidate: &str) -> bool {
        bool::from(self.bytes.as_slice().ct_eq(candidate.as_bytes()))
    }

    /// Overwrites and clears the backing storage, preventing dead-store elimination.
    pub fn clear(&mut self) {
        self.bytes.fill(0);
        std::hint::black_box(&self.bytes);
        compiler_fence(Ordering::SeqCst);
        self.bytes.clear();
        self.bytes.shrink_to_fit();
    }
}

impl Drop for ZeroizingSecret {
    fn drop(&mut self) {
        self.clear();
    }
}

impl fmt::Debug for ZeroizingSecret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("ZeroizingSecret([REDACTED])")
    }
}

/// Decodes a Base64 string with a strict pre-decode length ceiling and post-decode byte ceiling.
pub fn decode_bounded_base64(
    encoded: &str,
    max_encoded_len: usize,
    max_decoded_bytes: usize,
    label: &str,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let trimmed = encoded.trim();
    if trimmed.is_empty() {
        return Err(ConsorsOfficeError::EmptyPayload);
    }
    if trimmed.len() > max_encoded_len {
        return Err(ConsorsOfficeError::PayloadTooLarge {
            actual: trimmed.len(),
            max: max_encoded_len,
        });
    }
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(trimmed)
        .map_err(|_| {
            ConsorsOfficeError::InvalidArgument(format!(
                "{label} Base64 데이터가 올바르지 않습니다."
            ))
        })?;
    if decoded.len() > max_decoded_bytes {
        return Err(ConsorsOfficeError::PayloadTooLarge {
            actual: decoded.len(),
            max: max_decoded_bytes,
        });
    }
    Ok(decoded)
}

/// Encodes raw bytes to standard Base64.
pub fn encode_standard_base64(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

/// Registers a host TrueType/OpenType font face into the process-wide `hwp2x` [`crate::hwp_engine::rhwp_compat::SharedFontDb`]
/// after enforcing the 16 MiB font size limit.
pub fn register_session_host_font(
    family: &str,
    bold: bool,
    italic: bool,
    sfnt_bytes: &[u8],
) -> Result<(), ConsorsOfficeError> {
    if family.trim().is_empty() {
        return Err(ConsorsOfficeError::InvalidArgument(
            "글꼴 이름이 비어 있습니다.".to_string(),
        ));
    }
    if sfnt_bytes.len() < 12 {
        return Err(ConsorsOfficeError::InvalidArgument(
            "유효한 글꼴 데이터가 아닙니다.".to_string(),
        ));
    }
    if sfnt_bytes.len() > MAX_HWP_SESSION_FONT_BYTES {
        return Err(ConsorsOfficeError::PayloadTooLarge {
            actual: sfnt_bytes.len(),
            max: MAX_HWP_SESSION_FONT_BYTES,
        });
    }
    register_user_host_hwp_font(family, bold, italic, sfnt_bytes)
}

/// Result of a stateless document verification (`verifyBytes` / `verifyProtectedBytes`).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HwpVerifyReport {
    pub page_count: usize,
    pub section_count: usize,
    pub source_format: String,
    pub format: String,
    pub is_distribution: bool,
    pub is_password_protected: bool,
}

/// Marks distribution (`/ViewText`) documents in the parsed model so `is_distribution()`
/// stays true after reopening our own distribution exports.
fn mark_distribution_document(doc: &mut Document, bytes: &[u8]) {
    if is_hwp_distribution(bytes)
        && !doc
            .unsupported_elements
            .iter()
            .any(|element| element.eq_ignore_ascii_case("distribution"))
    {
        doc.unsupported_elements.push("distribution".to_string());
    }
}

/// Statelessly verifies HWP 5.0 / HWPX bytes under PD-262 limits without retaining a session.
pub fn verify_hwp_bytes(
    bytes: &[u8],
    password: Option<&str>,
) -> Result<HwpVerifyReport, ConsorsOfficeError> {
    let secret = password.filter(|p| !p.is_empty()).map(ZeroizingSecret::new);
    let limits = session_parse_limits();
    let password_protected = is_hwp_encrypted(bytes);
    let mut doc =
        parse_hwp_bytes_with_limits(bytes, secret.as_ref().map(ZeroizingSecret::as_str), &limits)
            .map_err(|err| classify_open_error(err, password_protected, secret.is_some()))?;
    mark_distribution_document(&mut doc, bytes);
    let session = EditorSession::from_document(doc, "", password_protected, host_hwp_font_env());
    let source_format = session.source_format();
    Ok(HwpVerifyReport {
        page_count: session.page_count(),
        section_count: session.section_count(),
        format: source_format.clone(),
        source_format,
        is_distribution: session.is_distribution(),
        is_password_protected: session.is_password_protected(),
    })
}

/// Document encryption strength exposed as 보안 수준 보통 (AES-128) or 높음 (AES-256).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum HwpSecurityLevel {
    Normal,
    #[default]
    High,
}

impl HwpSecurityLevel {
    pub fn parse(raw: Option<&str>) -> Option<Self> {
        match raw?.trim().to_ascii_lowercase().as_str() {
            "normal" => Some(Self::Normal),
            "high" => Some(Self::High),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Normal => "normal",
            Self::High => "high",
        }
    }
}

/// Save-protection status reported to the UI (never exposes the password itself).
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HwpSaveProtection {
    pub password_set: bool,
    pub requires_password_for_save: bool,
    pub is_password_protected: bool,
    pub security_level: HwpSecurityLevel,
}

/// Lightweight page geometry entry returned inside `getSnapshot`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HwpPageInfo {
    pub page_index: usize,
    pub page_number: usize,
    pub width: f64,
    pub height: f64,
    pub section_index: usize,
}

/// Optional caret coordinate passed with a mutating IPC request to fetch `caretRect` in one turn.
#[derive(Debug, Clone, Copy)]
pub struct HwpCaretQuery {
    pub section: usize,
    pub para: usize,
    pub offset: usize,
}

/// Cached table geometry and cell texts for O(1) frontend hit-test and editing.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HwpCachedTable {
    pub table_index: usize,
    pub dims: Value,
    pub bboxes: Value,
    pub cells: Vec<Value>,
    pub treat_as_char: bool,
    pub repeat_header: bool,
    pub page_break: &'static str,
    pub page_break_code: u8,
    pub cell_spacing: i32,
}

struct BuiltCachedTable {
    dims: Value,
    bboxes: Value,
    cells: Vec<Value>,
}

#[allow(
    clippy::too_many_arguments,
    reason = "cache builder threads document, addressing and budget context"
)]
fn build_cached_table_entries(
    inner: &EditorSession,
    section: usize,
    outer_para: usize,
    paragraph_path: &[HwpCellPathStep],
    table: &Table,
    table_index: usize,
    occurrences: &[FieldOccurrence],
    object_props: &BTreeMap<String, Value>,
    total_tables_cached: &mut usize,
    truncated: &mut bool,
    depth: usize,
) -> BuiltCachedTable {
    if depth > 16 {
        *truncated = true;
        return BuiltCachedTable {
            dims: serde_json::json!({}),
            bboxes: Value::Array(Vec::new()),
            cells: Vec::new(),
        };
    }
    let rows = table.rows.len();
    let cols = usize::from(table.col_count.max(1));
    let dims = if paragraph_path.is_empty() {
        inner
            .get_table_dimensions_json(section, outer_para, table_index)
            .ok()
            .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
            .unwrap_or_else(|| {
                serde_json::json!({
                    "rows": rows,
                    "cols": cols,
                    "cell_count": rows.saturating_mul(cols),
                })
            })
    } else {
        serde_json::json!({
            "rows": rows,
            "cols": cols,
            "cell_count": rows.saturating_mul(cols),
        })
    };
    let bboxes = if paragraph_path.is_empty() {
        inner
            .get_table_cell_bboxes_json(section, outer_para, table_index)
            .ok()
            .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
            .unwrap_or_else(|| Value::Array(Vec::new()))
    } else {
        Value::Array(super::nested_layout::cell_path_bboxes_for_cache(
            inner,
            section,
            outer_para,
            paragraph_path,
            table_index,
        ))
    };
    let total_cells = rows.saturating_mul(cols);
    if total_cells > MAX_CACHE_CELLS_PER_TABLE {
        *truncated = true;
    }
    let cell_cap = total_cells.min(MAX_CACHE_CELLS_PER_TABLE);
    let mut cells = Vec::new();
    let mut seen = 0usize;
    'rows: for (row_index, row) in table.rows.iter().enumerate() {
        for cell in &row.cells {
            if seen >= cell_cap {
                break 'rows;
            }
            seen += 1;
            let cell_index = row_index
                .saturating_mul(cols)
                .saturating_add(usize::from(cell.col));
            let mut paragraph_controls = Vec::new();
            let mut paragraph_tables: Vec<Value> = Vec::new();
            for (cp_idx, cp) in cell.paragraphs.iter().enumerate() {
                let mut path = paragraph_path.to_vec();
                path.push(HwpCellPathStep {
                    control_index: table_index,
                    cell_index,
                    para_index: cp_idx,
                });
                let doc = inner.document();
                paragraph_controls.push(paragraph_controls_json_with(
                    cp,
                    section,
                    outer_para,
                    &path,
                    occurrences,
                    Some((inner, doc, object_props, NestedCacheScope::Cell)),
                    total_tables_cached,
                    truncated,
                    depth,
                ));
                let mut nested_values = Vec::new();
                let mut nested_ord = 0usize;
                for run in &cp.runs {
                    if let Some(InlineControl::Table(nested)) = &run.control {
                        if *total_tables_cached < MAX_CACHE_TABLES {
                            *total_tables_cached += 1;
                            let nested_built = build_cached_table_entries(
                                inner,
                                section,
                                outer_para,
                                &path,
                                nested,
                                nested_ord,
                                occurrences,
                                object_props,
                                total_tables_cached,
                                truncated,
                                depth + 1,
                            );
                            nested_values.push(serde_json::json!({
                                "tableIndex": nested_ord,
                                "dims": nested_built.dims,
                                "bboxes": nested_built.bboxes,
                                "cells": nested_built.cells,
                                "treatAsChar": nested.treat_as_char,
                                "repeatHeader": nested.repeat_header,
                                "pageBreak": table_page_break_str(nested.page_break),
                                "pageBreakCode": table_page_break_code(nested.page_break),
                                "cellSpacing": nested.cell_spacing.raw(),
                            }));
                        } else {
                            *truncated = true;
                        }
                        nested_ord += 1;
                    }
                }
                paragraph_tables.push(Value::Array(nested_values));
            }
            cells.push(serde_json::json!({
                "row": cell.row,
                "col": cell.col,
                "rowSpan": cell.row_span,
                "colSpan": cell.col_span,
                "widthMm": (cell.width.to_mm() * 10.0).round() / 10.0,
                "heightMm": (cell.height.to_mm() * 10.0).round() / 10.0,
                "borderFillId": cell.border_fill_id,
                "verticalAlign": "Top",
                "isHeader": cell.is_header,
                "formula": cell.formula,
                "text": cell.plain_text(),
                "paragraphs": cell.paragraphs.iter().map(Paragraph::plain_text).collect::<Vec<_>>(),
                "tableRowCount": rows,
                "tableColCount": cols,
                "paragraphControls": paragraph_controls,
                "paragraphTables": paragraph_tables,
            }));
        }
    }
    BuiltCachedTable {
        dims,
        bboxes,
        cells,
    }
}

/// Request for cursor-paginated direct paragraph reading (bypassing `build_editor_cache` caps).
#[derive(Debug, Clone)]
pub struct HwpParagraphCursorRequest {
    pub start_index: Option<usize>,
    pub cursor: Option<String>,
    pub count: usize,
    pub max_bytes: usize,
    pub expected_document_generation: Option<u64>,
}

/// Lightweight table metadata embedded on a direct-read paragraph entry.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HwpDirectTableSummary {
    pub control_index: usize,
    pub row_count: usize,
    pub col_count: usize,
    pub treat_as_char: bool,
    pub repeat_header: bool,
    pub page_break: &'static str,
}

/// One paragraph returned by cursor-paginated direct read.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HwpDirectParagraphEntry {
    pub index: usize,
    pub section: usize,
    pub paragraph: usize,
    pub text: String,
    pub has_controls: bool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub tables: Vec<HwpDirectTableSummary>,
}

/// Cursor-paginated direct paragraph page returned directly from `EditorSession`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HwpParagraphCursorPage {
    pub document_generation: u64,
    pub page_count: usize,
    pub total_paragraphs: usize,
    pub start_index: usize,
    pub next_start_index: Option<usize>,
    pub next_cursor: Option<String>,
    pub has_more: bool,
    pub truncated_by_bytes: bool,
    pub paragraphs: Vec<HwpDirectParagraphEntry>,
}

/// Table layout and geometry properties read directly from `crate::hwp_engine::rhwp_compat::model::Table`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HwpTablePropertiesReport {
    pub document_generation: u64,
    pub section: usize,
    pub para: usize,
    pub table_index: usize,
    pub row_count: usize,
    pub col_count: usize,
    pub treat_as_char: bool,
    pub repeat_header: bool,
    pub page_break: &'static str,
    pub page_break_code: u8,
    pub cell_spacing: i32,
    pub table_width: i32,
    pub table_height: i32,
    pub outer_left: i32,
    pub outer_right: i32,
    pub outer_top: i32,
    pub outer_bottom: i32,
    pub border_fill_id: u16,
    pub text_wrap: &'static str,
}

/// Maximum equation script length accepted by the editor preview and property dialog.
pub const MAX_EQUATION_SCRIPT_LEN: usize = 8000;

/// Renders a single equation as an inline SVG element for the editor preview pane.
///
/// Uses the same `hwp2x` equation layout as page rendering so the preview matches the document.
/// Empty scripts return an empty string; out-of-range inputs fail closed.
pub fn render_equation_preview_svg(
    script: &str,
    font_size_hu: i32,
    color: u32,
) -> Result<String, ConsorsOfficeError> {
    if script.chars().count() > MAX_EQUATION_SCRIPT_LEN {
        return Err(ConsorsOfficeError::InvalidArgument(
            "수식 스크립트가 허용 길이를 초과했습니다.".to_string(),
        ));
    }
    if !(100..=12_700).contains(&font_size_hu) {
        return Err(ConsorsOfficeError::InvalidArgument(
            "수식 글자 크기는 1pt 이상 127pt 이하여야 합니다.".to_string(),
        ));
    }
    if color > 0x00FF_FFFF {
        return Err(ConsorsOfficeError::InvalidArgument(
            "수식 색상 값이 올바르지 않습니다.".to_string(),
        ));
    }
    if script.trim().is_empty() {
        return Ok(String::new());
    }
    let mut equation = crate::hwp_engine::rhwp_compat::model::EquationObject::new(script);
    equation.base_size = crate::hwp_engine::rhwp_compat::HwpUnit(font_size_hu);
    equation.color = crate::hwp_engine::rhwp_compat::ColorRef::from_hwp_bgr(color);
    let mut paragraph = Paragraph::default();
    paragraph
        .runs
        .push(crate::hwp_engine::rhwp_compat::model::Run::control(
            0,
            InlineControl::Equation(equation),
        ));
    let mut doc = Document::new_blank();
    if let Some(section) = doc.sections.first_mut() {
        section.paragraphs = vec![paragraph];
    }
    let options = crate::hwp_engine::rhwp_compat::SemanticHtmlOptions {
        lang: "ko".to_string(),
        embed_styles: false,
        embed_images_base64: false,
        include_metadata: false,
        include_toc: false,
        render_equations_svg: true,
        render_charts_svg: false,
    };
    let html = crate::hwp_engine::rhwp_compat::render_document_to_semantic_html(&doc, &options)
        .map_err(|err| map_hwp2x_error(err, DocumentFormat::Hwp))?;
    let marker = html.find("class=\"hwp-eq-svg\"").ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument("수식 미리보기 SVG를 만들지 못했습니다.".to_string())
    })?;
    let start = html[..marker].rfind("<svg").ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument("수식 미리보기 SVG를 만들지 못했습니다.".to_string())
    })?;
    let end = html[start..]
        .find("</svg>")
        .map(|idx| start + idx + "</svg>".len())
        .ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(
                "수식 미리보기 SVG를 만들지 못했습니다.".to_string(),
            )
        })?;
    Ok(html[start..end].to_string())
}

/// Equation control properties exposed to the native editor dialog.
///
/// Sizes are HWPUNIT (1 pt = 100) and `color` is HWP/Windows COLORREF (`0x00BBGGRR`),
/// matching the frontend `EquationProperties` contract.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HwpEquationProperties {
    pub script: String,
    pub font_size: i32,
    pub color: u32,
    pub width: i32,
    pub height: i32,
    pub treat_as_char: bool,
    pub baseline: i32,
    pub font_name: String,
}

/// Maximum ClickHere field name length accepted by the field dialogs (characters).
pub const MAX_CLICK_HERE_NAME_CHARS: usize = 250;
/// Maximum ClickHere guide text length accepted by the field dialogs (characters).
pub const MAX_CLICK_HERE_GUIDE_CHARS: usize = 250;
/// Maximum ClickHere memo length accepted by the field dialogs (characters).
pub const MAX_CLICK_HERE_MEMO_CHARS: usize = 1000;
/// Maximum hyperlink address length accepted by the native hyperlink dialog (characters).
pub const MAX_HYPERLINK_URI_CHARS: usize = 2048;

const CLICKHERE_PACK_PREFIX: &str = "Clickhere:pack:v1:";

/// Result of inserting a field or wrapping a text range in a hyperlink field.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HwpFieldEditResult {
    pub ok: bool,
    pub para_idx: usize,
    pub field_id: u64,
    pub char_offset: usize,
}

/// ClickHere field properties restored by the field edit dialog.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HwpClickHereProps {
    pub guide: String,
    pub memo: String,
    pub name: String,
    pub editable: bool,
}

/// One table-cell addressing step: `control_index` is the table ordinal inside the parent
/// paragraph, `cell_index` is `row * col_count + col` in that table, and `para_index` is the
/// paragraph inside the cell. Nested tables chain steps in outermost-first order.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, serde::Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HwpCellPathStep {
    #[serde(alias = "controlIdx")]
    pub control_index: usize,
    #[serde(alias = "cellIdx")]
    pub cell_index: usize,
    #[serde(rename = "cellParaIndex", alias = "cellParaIdx", alias = "paraIndex")]
    pub para_index: usize,
}

/// Footnote/endnote equation address. `para_idx`/`control_idx` locate the note control in the
/// body paragraph, `note_para_idx` locates the paragraph inside the note, and
/// `inner_control_idx` locates the equation control ordinal in that inner paragraph.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, serde::Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HwpNoteRef {
    #[serde(default)]
    pub kind: String,
    #[serde(rename = "sectionIdx", alias = "sectionIndex")]
    pub section_idx: usize,
    #[serde(rename = "paraIdx", alias = "paraIndex")]
    pub para_idx: usize,
    #[serde(rename = "controlIdx", alias = "controlIndex")]
    pub control_idx: usize,
    #[serde(rename = "noteParaIdx", alias = "noteParaIndex")]
    pub note_para_idx: usize,
    #[serde(rename = "innerControlIdx", alias = "innerControlIndex", default)]
    pub inner_control_idx: usize,
}

/// Header/footer equation address. `outer_para_idx` is the definition index inside the
/// section's `headers`/`footers` list; the inner paragraph and equation control ordinal are
/// passed as the session `para` and `control_index` arguments.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, serde::Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HwpHeaderFooterRef {
    #[serde(default)]
    pub kind: String,
    #[serde(rename = "outerParaIdx", alias = "outerParaIndex")]
    pub outer_para_idx: usize,
    #[serde(rename = "outerControlIdx", alias = "outerControlIndex", default)]
    pub outer_control_idx: usize,
}

/// Mutation request for `setTableProperties`.
#[derive(Debug, Clone)]
pub struct HwpSetTablePropertiesRequest {
    pub section: usize,
    pub para: usize,
    pub table_index: usize,
    pub treat_as_char: Option<bool>,
    pub repeat_header: Option<bool>,
    pub page_break: Option<TablePageBreak>,
    pub cell_spacing_hu: Option<i32>,
    pub expected_document_generation: Option<u64>,
}

/// Atomic table creation request honoring `treatAsChar`, `repeatHeader`, and `pageBreak`.
#[derive(Debug, Clone)]
pub struct HwpCreateTableRequest {
    pub section: usize,
    pub para: usize,
    pub rows: u16,
    pub cols: u16,
    pub treat_as_char: Option<bool>,
    pub repeat_header: Option<bool>,
    pub page_break: Option<TablePageBreak>,
    pub cell_spacing_hu: Option<i32>,
}

/// Request for bounded direct table row-range reading (bypassing 256-cell cache cap).
#[derive(Debug, Clone)]
pub struct HwpTableRowsReadRequest {
    pub section: usize,
    pub para: usize,
    pub table_index: usize,
    pub start_row: Option<usize>,
    pub cursor: Option<String>,
    pub row_count: usize,
    pub max_bytes: usize,
    pub expected_document_generation: Option<u64>,
}

/// One table cell returned by `readTableRows`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HwpTableRowReadCell {
    pub row: u16,
    pub col: u16,
    pub row_span: u16,
    pub col_span: u16,
    pub is_header: bool,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub formula: Option<String>,
}

/// Bounded table row-slice response returned directly from `EditorSession`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HwpTableRowsPage {
    pub document_generation: u64,
    pub section: usize,
    pub para: usize,
    pub table_index: usize,
    pub row_count: usize,
    pub col_count: usize,
    pub start_row: usize,
    pub returned_rows: usize,
    pub next_row: Option<usize>,
    pub next_cursor: Option<String>,
    pub has_more: bool,
    pub truncated_by_bytes: bool,
    pub treat_as_char: bool,
    pub repeat_header: bool,
    pub page_break: &'static str,
    pub page_break_code: u8,
    pub cells: Vec<HwpTableRowReadCell>,
}

/// Single row patch specification for `patchTableRows`.
#[derive(Debug, Clone)]
pub struct HwpTableRowPatch {
    pub row: usize,
    pub start_col: usize,
    pub cells: Vec<String>,
}

/// Atomic batch table row-range patch request.
#[derive(Debug, Clone)]
pub struct HwpTableRowsPatchRequest {
    pub section: usize,
    pub para: usize,
    pub table_index: usize,
    pub rows: Vec<HwpTableRowPatch>,
    pub preserve_multi_page_layout: bool,
    pub treat_as_char: Option<bool>,
    pub repeat_header: Option<bool>,
    pub page_break: Option<TablePageBreak>,
    pub expected_document_generation: Option<u64>,
}

/// Result summary of an atomic `patchTableRows` transaction.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HwpTableRowsPatchResult {
    pub document_generation: u64,
    pub updated_rows: usize,
    pub updated_cells: usize,
    pub layout_preserved: bool,
    pub treat_as_char: bool,
    pub repeat_header: bool,
    pub page_break: &'static str,
    pub page_break_code: u8,
}

/// Section range entry inside an enhanced outline summary.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HwpOutlineSectionEntry {
    pub section: usize,
    pub start_paragraph_index: usize,
    pub paragraph_count: usize,
}

/// Style summary entry inside an enhanced outline summary.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HwpOutlineStyleEntry {
    pub id: usize,
    pub name: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub english_name: String,
}

/// Heading or table outline entry with table layout & header metadata.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum HwpEnhancedOutlineItem {
    #[serde(rename_all = "camelCase")]
    Heading {
        index: usize,
        section: usize,
        paragraph: usize,
        level: usize,
        text: String,
    },
    #[serde(rename_all = "camelCase")]
    Table {
        index: usize,
        section: usize,
        paragraph: usize,
        control_index: usize,
        row_count: usize,
        col_count: usize,
        treat_as_char: bool,
        repeat_header: bool,
        page_break: &'static str,
        #[serde(skip_serializing_if = "String::is_empty")]
        header_summary: String,
    },
}

/// Full AST + table map + style registry summary bounded under 32 KiB.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HwpEnhancedOutline {
    pub document_generation: u64,
    pub page_count: usize,
    pub section_count: usize,
    pub total_paragraphs: usize,
    pub sections: Vec<HwpOutlineSectionEntry>,
    pub items: Vec<HwpEnhancedOutlineItem>,
    pub styles: Vec<HwpOutlineStyleEntry>,
    pub truncated: bool,
}

/// Cached paragraph text, controls, properties, and embedded tables.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HwpCachedParagraph {
    pub raw_len: usize,
    pub text: String,
    pub controls: Value,
    pub para_props: Value,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub tables: Vec<HwpCachedTable>,
}

/// Cached section paragraph list.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HwpCachedSection {
    pub total_paragraphs: usize,
    pub paragraphs: Vec<HwpCachedParagraph>,
}

/// Bounded O(1) read-cache hydrated on open/create and synced on structural mutations.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HwpEditorCache {
    pub sections: Vec<HwpCachedSection>,
    pub fields: Value,
    pub column_defs: BTreeMap<String, Value>,
    pub page_number_positions: BTreeMap<usize, Value>,
    pub header_footers: BTreeMap<usize, Value>,
    pub outline: Value,
    pub truncated: bool,
}

/// Coalesced state delta returned after every mutating operation.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HwpEditTurnDelta {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    pub revision: u64,
    pub page_count: usize,
    pub section_count: usize,
    pub dirty_pages: Vec<usize>,
    pub can_undo: bool,
    pub can_redo: bool,
    pub is_distribution: bool,
    pub is_password_protected: bool,
    pub source_format: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dirty_layer_trees: Option<BTreeMap<usize, Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dirty_control_layouts: Option<BTreeMap<usize, Vec<HwpControlLayoutItem>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub charts: Option<Vec<HwpChartRef>>,
    pub para_counts: Vec<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub caret_rect: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page_infos: Option<Vec<HwpPageInfo>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub editor_cache: Option<HwpEditorCache>,
    pub memos: Vec<HwpMemo>,
    pub memo_shapes: Vec<HwpMemoShape>,
    pub next_memo_id: u32,
}

/// Full initial snapshot returned by `createBlank`, `createSample`, `openBytes`, and `getSnapshot`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HwpSessionSnapshot {
    pub doc_info: Value,
    pub styles: Value,
    pub section_count: usize,
    pub para_counts: Vec<usize>,
    pub page_count: usize,
    pub page_infos: Vec<HwpPageInfo>,
    pub source_format: String,
    pub is_distribution: bool,
    pub is_password_protected: bool,
    pub password_set: bool,
    pub requires_password_for_save: bool,
    pub security_level: HwpSecurityLevel,
    pub can_undo: bool,
    pub can_redo: bool,
    pub revision: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub doc_digest: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file_name: Option<String>,
    pub page_number_position: Value,
    pub header_footer: Value,
    pub outline: Value,
    pub initial_layer_trees: BTreeMap<usize, Value>,
    pub initial_control_layouts: BTreeMap<usize, Vec<HwpControlLayoutItem>>,
    pub charts: Vec<HwpChartRef>,
    pub editor_cache: HwpEditorCache,
    pub memos: Vec<HwpMemo>,
    pub memo_shapes: Vec<HwpMemoShape>,
    pub next_memo_id: u32,
}

#[derive(Clone)]
struct SnapshotEntry {
    id: u64,
    doc: Document,
    memos: Vec<HwpMemo>,
    memo_shapes: Vec<HwpMemoShape>,
    memo_shapes_explicit: bool,
    next_memo_id: u32,
    note_object_props: NoteObjectProps,
    object_props: BTreeMap<String, Value>,
    bytes: usize,
}

/// Document-wide statistics computed in a single bounded pass for `파일 ▸ 문서 정보 ▸ 문서 통계`.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HwpDocumentStatistics {
    pub chars_with_spaces: usize,
    pub chars_without_spaces: usize,
    pub hanja_count: usize,
    pub word_count: usize,
    pub line_count: usize,
    pub paragraph_count: usize,
    pub page_count: usize,
    pub manuscript_pages: f64,
    pub object_count: usize,
}

/// Embedded picture row for `파일 ▸ 문서 정보 ▸ 그림 정보`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HwpDocumentImageEntry {
    pub name: String,
    pub kind: String,
    pub page: usize,
    pub path: String,
}

/// Stateful native HWP editing session owned by the process-wide `HwpSessionRegistry`.
pub struct HwpEditorSession {
    pub(crate) inner: EditorSession,
    save_password: Option<ZeroizingSecret>,
    opened_password: Option<ZeroizingSecret>,
    security_level: HwpSecurityLevel,
    requires_password_for_save: bool,
    file_name: Option<String>,
    summary_description: String,
    doc_digest: Option<String>,
    file_size_bytes: usize,
    base_bytes: usize,
    estimated_bytes: usize,
    snapshots: VecDeque<SnapshotEntry>,
    snapshot_bytes: usize,
    next_snapshot_id: u64,
    memos: Vec<HwpMemo>,
    memo_shapes: Vec<HwpMemoShape>,
    memo_shapes_explicit: bool,
    next_memo_id: u32,
    pub(crate) note_object_props: NoteObjectProps,
    pub(crate) object_props: BTreeMap<String, Value>,
    layout_extras: Mutex<Option<Arc<LayoutExtras>>>,
}

/// Cached chart frame map and note typesetting plans for one document revision.
pub(crate) struct LayoutExtras {
    pub(crate) key: u64,
    pub(crate) chart_map: ChartLayoutMap,
    pub(crate) empty_charts: Vec<bool>,
    pub(crate) note_layout: NoteLayout,
}

impl HwpEditorSession {
    /// Creates a new blank document session backed by the shared host font database.
    pub fn create_blank(file_name: Option<String>) -> Self {
        let inner = EditorSession::create_blank(host_hwp_font_env());
        let estimated_bytes = estimate_document_bytes(inner.document(), BASELINE_SESSION_BYTES);
        let doc_digest = inner
            .export_hwp()
            .ok()
            .map(|bytes| sha256_digest_hex(&bytes));
        Self {
            inner,
            save_password: None,
            opened_password: None,
            security_level: HwpSecurityLevel::default(),
            requires_password_for_save: false,
            file_name: clean_file_name(file_name),
            summary_description: String::new(),
            doc_digest,
            file_size_bytes: 0,
            base_bytes: BASELINE_SESSION_BYTES,
            estimated_bytes,
            snapshots: VecDeque::new(),
            snapshot_bytes: 0,
            next_snapshot_id: 1,
            memos: Vec::new(),
            memo_shapes: vec![HwpMemoShape::default()],
            memo_shapes_explicit: false,
            next_memo_id: 1,
            note_object_props: NoteObjectProps::new(),
            layout_extras: Mutex::new(None),
            object_props: BTreeMap::new(),
        }
    }

    /// Creates a demonstration sample document session backed by the shared host font database.
    pub fn create_sample(file_name: Option<String>) -> Self {
        let inner = EditorSession::create_sample(host_hwp_font_env());
        let estimated_bytes = estimate_document_bytes(inner.document(), SAMPLE_SESSION_BYTES);
        let doc_digest = inner
            .export_hwp()
            .ok()
            .map(|bytes| sha256_digest_hex(&bytes));
        Self {
            inner,
            save_password: None,
            opened_password: None,
            security_level: HwpSecurityLevel::default(),
            requires_password_for_save: false,
            file_name: clean_file_name(file_name),
            summary_description: String::new(),
            doc_digest,
            file_size_bytes: 0,
            base_bytes: SAMPLE_SESSION_BYTES,
            estimated_bytes,
            snapshots: VecDeque::new(),
            snapshot_bytes: 0,
            next_snapshot_id: 1,
            memos: Vec::new(),
            memo_shapes: vec![HwpMemoShape::default()],
            memo_shapes_explicit: false,
            next_memo_id: 1,
            note_object_props: NoteObjectProps::new(),
            layout_extras: Mutex::new(None),
            object_props: BTreeMap::new(),
        }
    }

    /// Wraps an already parsed and normalized document for layout-only output rendering.
    pub(crate) fn from_document_for_layout(
        doc: Document,
        mut note_object_props: NoteObjectProps,
        object_props: BTreeMap<String, Value>,
    ) -> Self {
        migrate_note_props_for_document(&doc, &mut note_object_props);
        let inner = EditorSession::from_document(doc, "", false, host_hwp_font_env());
        let estimated_bytes = estimate_document_bytes(inner.document(), BASELINE_SESSION_BYTES);
        Self {
            inner,
            save_password: None,
            opened_password: None,
            security_level: HwpSecurityLevel::default(),
            requires_password_for_save: false,
            file_name: None,
            summary_description: String::new(),
            doc_digest: None,
            file_size_bytes: 0,
            base_bytes: BASELINE_SESSION_BYTES,
            estimated_bytes,
            snapshots: VecDeque::new(),
            snapshot_bytes: 0,
            next_snapshot_id: 1,
            memos: Vec::new(),
            memo_shapes: vec![HwpMemoShape::default()],
            memo_shapes_explicit: false,
            next_memo_id: 1,
            note_object_props,
            layout_extras: Mutex::new(None),
            object_props,
        }
    }

    /// Opens raw HWP 5.0 / HWPX bytes under PD-262 Fail-Closed preflight and `ParseLimits`.
    pub fn open_bytes(
        bytes: &[u8],
        password: Option<&str>,
        file_name: Option<String>,
    ) -> Result<Self, ConsorsOfficeError> {
        let secret = password.filter(|p| !p.is_empty()).map(ZeroizingSecret::new);
        let limits = session_parse_limits();
        let password_protected = is_hwp_encrypted(bytes);
        let mut doc = parse_hwp_bytes_with_limits(
            bytes,
            secret.as_ref().map(ZeroizingSecret::as_str),
            &limits,
        )
        .map_err(|err| classify_open_error(err, password_protected, secret.is_some()))?;
        mark_distribution_document(&mut doc, bytes);
        let mut note_object_props =
            read_note_meta(bytes, secret.as_ref().map(ZeroizingSecret::as_str))?;
        migrate_note_props_for_document(&doc, &mut note_object_props);
        let digest = sha256_digest_hex(bytes);
        let base_bytes = bytes.len().saturating_mul(2).max(BASELINE_SESSION_BYTES);
        let security_level = detect_hwp_security_level(bytes).unwrap_or_default();
        let has_secret = secret.is_some();
        let opened_password = if password_protected { secret } else { None };
        let mut session = Self {
            inner: EditorSession::from_document(doc, "", password_protected, host_hwp_font_env()),
            save_password: None,
            opened_password,
            security_level,
            requires_password_for_save: password_protected,
            file_name: clean_file_name(file_name),
            summary_description: String::new(),
            doc_digest: Some(digest),
            file_size_bytes: bytes.len(),
            base_bytes,
            estimated_bytes: 0,
            snapshots: VecDeque::new(),
            snapshot_bytes: 0,
            next_snapshot_id: 1,
            memos: Vec::new(),
            memo_shapes: vec![HwpMemoShape::default()],
            memo_shapes_explicit: false,
            next_memo_id: 1,
            note_object_props,
            layout_extras: Mutex::new(None),
            object_props: BTreeMap::new(),
        };
        let meta = read_hwp_session_meta(bytes)?;
        let meta_has_memos = meta.as_ref().is_some_and(|m| !m.memos.is_empty());
        if !meta_has_memos && !has_secret && bytes.starts_with(&crate::FormatDetector::ZIP_MAGIC) {
            let (memos, shapes) = parse_hwpx_memos(bytes)?;
            if !memos.is_empty() || !shapes.is_empty() {
                if !shapes.is_empty() {
                    session.memo_shapes = shapes;
                    session.memo_shapes_explicit = true;
                }
                if !memos.is_empty() {
                    session.next_memo_id = memos
                        .iter()
                        .map(|m| m.id)
                        .max()
                        .unwrap_or(0)
                        .saturating_add(1)
                        .max(1);
                    let doc = session.inner.core_mut().document_mut();
                    rebuild_memo_fields(doc, &memos);
                    session.memos = memos;
                    session.memo_shapes_explicit = true;
                    session.refresh_estimated_bytes();
                }
            }
        }
        if let Some(meta) = meta {
            {
                let doc = session.inner.core_mut().document_mut();
                let _ = restore_page_num_fields(doc, &meta.page_num_fields);
                let _ = restore_textbox_border_fills(doc, &meta.textbox_border_fills);
            }
            session.object_props = meta.object_props;
            migrate_legacy_object_props(session.inner.document(), &mut session.object_props);
            if session.memos.is_empty() && !meta.memos.is_empty() {
                session.next_memo_id = meta
                    .memos
                    .iter()
                    .map(|m| m.id)
                    .max()
                    .unwrap_or(0)
                    .saturating_add(1)
                    .max(1);
                if let Some(shapes) = meta.memo_shapes {
                    session.memo_shapes = shapes;
                }
                session.memo_shapes_explicit =
                    meta.memo_shapes_explicit || session.memo_shapes_explicit;
                let memos = meta.memos;
                let doc = session.inner.core_mut().document_mut();
                rebuild_memo_fields(doc, &memos);
                session.memos = memos;
                session.refresh_estimated_bytes();
            } else if !session.memo_shapes_explicit {
                if let Some(shapes) = meta.memo_shapes {
                    session.memo_shapes = shapes;
                    session.memo_shapes_explicit = meta.memo_shapes_explicit;
                }
            }
        }
        if session.estimated_bytes == 0 {
            let doc_bytes = estimate_document_bytes(session.inner.document(), session.base_bytes);
            session.estimated_bytes = doc_bytes;
        }
        Ok(session)
    }

    /// Builds the session metadata record persisted on export.
    fn session_meta(&self, include_memos: bool) -> HwpSessionMeta {
        HwpSessionMeta {
            version: 1,
            object_props: self.object_props.clone(),
            memos: if include_memos {
                self.memos.clone()
            } else {
                Vec::new()
            },
            memo_shapes: if include_memos && (self.memo_shapes_explicit || !self.memos.is_empty()) {
                Some(self.memo_shapes.clone())
            } else {
                None
            },
            memo_shapes_explicit: include_memos && self.memo_shapes_explicit,
            page_num_fields: Vec::new(),
            textbox_border_fills: Vec::new(),
        }
    }

    fn session_meta_for_hwp5_export(&self, include_memos: bool) -> HwpSessionMeta {
        let mut meta = self.session_meta(include_memos);
        meta.page_num_fields = collect_page_num_fields(self.inner.document());
        meta.textbox_border_fills = collect_textbox_border_fills(self.inner.document());
        meta
    }

    /// Returns the approximate memory footprint of this session in bytes.
    pub fn estimated_bytes(&self) -> usize {
        self.estimated_bytes
    }

    /// Returns the original byte length of the opened document, or `0` for an unsaved blank/sample document.
    pub fn file_size_bytes(&self) -> usize {
        self.file_size_bytes
    }

    /// Returns the approximate memory footprint of the active document (excluding snapshots).
    pub fn document_estimated_bytes(&self) -> usize {
        estimate_document_bytes(self.inner.document(), self.base_bytes)
    }

    /// Recomputes and returns the approximate memory footprint after a mutation.
    pub fn refresh_estimated_bytes(&mut self) -> usize {
        let doc_bytes = estimate_document_bytes(self.inner.document(), self.base_bytes);
        self.estimated_bytes = doc_bytes.saturating_add(self.snapshot_bytes);
        self.estimated_bytes
    }

    /// Saves a lossless in-memory clone of the current document under the default per-session
    /// snapshot budget (`MAX_HWP_SESSION_SNAPSHOT_BYTES`), evicting oldest entries in FIFO order.
    pub fn save_snapshot(&mut self, requested_id: Option<u64>) -> Result<u64, ConsorsOfficeError> {
        self.save_snapshot_with_budget(requested_id, MAX_HWP_SESSION_SNAPSHOT_BYTES)
    }

    /// Saves a lossless in-memory clone of the current document under `max_snapshot_bytes`
    /// (clamped to `MAX_HWP_SESSION_SNAPSHOT_BYTES`). Fails closed BEFORE cloning when a single
    /// snapshot exceeds the budget, and evicts oldest snapshots in strict FIFO insertion order.
    pub fn save_snapshot_with_budget(
        &mut self,
        requested_id: Option<u64>,
        max_snapshot_bytes: usize,
    ) -> Result<u64, ConsorsOfficeError> {
        let effective_cap = MAX_HWP_SESSION_SNAPSHOT_BYTES.min(max_snapshot_bytes);
        let needed = estimate_document_bytes(self.inner.document(), 4096);
        if needed > effective_cap {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "HWP 세션 스냅숏 메모리 한도를 초과했습니다.".to_string(),
            ));
        }

        let id = match requested_id.filter(|v| *v > 0) {
            Some(explicit) => {
                if explicit >= self.next_snapshot_id {
                    self.next_snapshot_id = explicit.saturating_add(1);
                }
                explicit
            }
            None => {
                let assigned = self.next_snapshot_id;
                self.next_snapshot_id = self.next_snapshot_id.saturating_add(1);
                assigned
            }
        };

        if let Some(pos) = self.snapshots.iter().position(|entry| entry.id == id) {
            if let Some(old) = self.snapshots.remove(pos) {
                self.snapshot_bytes = self.snapshot_bytes.saturating_sub(old.bytes);
            }
        }

        while self.snapshots.len() >= MAX_HWP_SESSION_SNAPSHOTS
            || self.snapshot_bytes.saturating_add(needed) > effective_cap
        {
            let Some(evicted) = self.snapshots.pop_front() else {
                break;
            };
            self.snapshot_bytes = self.snapshot_bytes.saturating_sub(evicted.bytes);
        }

        self.sync_memo_anchors();
        let cloned = self.inner.document().clone();
        self.snapshots.push_back(SnapshotEntry {
            id,
            doc: cloned,
            memos: self.memos.clone(),
            memo_shapes: self.memo_shapes.clone(),
            memo_shapes_explicit: self.memo_shapes_explicit,
            next_memo_id: self.next_memo_id,
            note_object_props: self.note_object_props.clone(),
            object_props: self.object_props.clone(),
            bytes: needed,
        });
        self.snapshot_bytes = self.snapshot_bytes.saturating_add(needed);
        let _ = self.refresh_estimated_bytes();
        Ok(id)
    }

    /// Restores a previously saved in-memory document snapshot while preserving session security state.
    pub fn restore_snapshot(&mut self, id: u64) -> bool {
        let Some(entry) = self.snapshots.iter().find(|entry| entry.id == id).cloned() else {
            return false;
        };
        let format_override = self.inner.source_format();
        let protected = self.inner.is_password_protected();
        self.inner = EditorSession::from_document(
            entry.doc,
            &format_override,
            protected,
            host_hwp_font_env(),
        );
        self.memos = entry.memos;
        self.memo_shapes = entry.memo_shapes;
        self.memo_shapes_explicit = entry.memo_shapes_explicit;
        self.next_memo_id = entry.next_memo_id;
        self.note_object_props = entry.note_object_props;
        self.invalidate_layout_extras();
        self.object_props = entry.object_props;
        let _ = self.refresh_estimated_bytes();
        true
    }

    /// Discards a saved in-memory document snapshot and frees its memory.
    pub fn discard_snapshot(&mut self, id: u64) -> bool {
        let Some(pos) = self.snapshots.iter().position(|entry| entry.id == id) else {
            return false;
        };
        if let Some(old) = self.snapshots.remove(pos) {
            self.snapshot_bytes = self.snapshot_bytes.saturating_sub(old.bytes);
            let _ = self.refresh_estimated_bytes();
            true
        } else {
            false
        }
    }

    /// Borrows the underlying [`EditorSession`].
    pub fn editor(&self) -> &EditorSession {
        &self.inner
    }

    /// Mutably borrows the underlying [`EditorSession`].
    pub fn editor_mut(&mut self) -> &mut EditorSession {
        &mut self.inner
    }

    /// Returns current save-protection status without exposing any secret.
    pub fn save_protection(&self) -> HwpSaveProtection {
        HwpSaveProtection {
            password_set: self.save_password.as_ref().is_some_and(|s| !s.is_empty()),
            requires_password_for_save: self.requires_password_for_save,
            is_password_protected: self.inner.is_password_protected()
                || self.requires_password_for_save,
            security_level: self.security_level,
        }
    }

    /// Sets or changes the session's save-protection password, verifying `current_password`
    /// in constant time whenever a password is already held.
    pub fn set_save_password(
        &mut self,
        password: &str,
        current_password: Option<&str>,
        security_level: Option<HwpSecurityLevel>,
    ) -> Result<HwpSaveProtection, ConsorsOfficeError> {
        if let Some(held) = &self.save_password {
            let Some(candidate) = current_password else {
                return Err(ConsorsOfficeError::WrongPassword);
            };
            if !held.constant_time_eq(candidate) {
                return Err(ConsorsOfficeError::WrongPassword);
            }
        } else if let (Some(held), Some(candidate)) = (&self.opened_password, current_password) {
            if !held.constant_time_eq(candidate) {
                return Err(ConsorsOfficeError::WrongPassword);
            }
        }
        validate_new_password(password)?;
        if let Some(existing) = &mut self.save_password {
            existing.clear();
        }
        if let Some(mut opened) = self.opened_password.take() {
            opened.clear();
        }
        self.save_password = Some(ZeroizingSecret::new(password));
        if let Some(level) = security_level {
            self.security_level = level;
        }
        Ok(self.save_protection())
    }

    /// Clears the session's save-protection password, verifying `current_password` in constant
    /// time whenever a password is currently held.
    pub fn clear_save_password(
        &mut self,
        current_password: Option<&str>,
    ) -> Result<HwpSaveProtection, ConsorsOfficeError> {
        if let Some(held) = &self.save_password {
            let Some(candidate) = current_password else {
                return Err(ConsorsOfficeError::WrongPassword);
            };
            if !held.constant_time_eq(candidate) {
                return Err(ConsorsOfficeError::WrongPassword);
            }
        } else if let (Some(held), Some(candidate)) = (&self.opened_password, current_password) {
            if !held.constant_time_eq(candidate) {
                return Err(ConsorsOfficeError::WrongPassword);
            }
        }
        if let Some(mut held) = self.save_password.take() {
            held.clear();
        }
        if let Some(mut opened) = self.opened_password.take() {
            opened.clear();
        }
        self.requires_password_for_save = false;
        Ok(self.save_protection())
    }

    /// Exports password-encrypted HWP 5.0 bytes using the stored save password (or one-shot
    /// override only when no stored password is set). Never leaks the password in errors.
    pub fn export_hwp_protected(
        &self,
        override_password: Option<&str>,
    ) -> Result<Vec<u8>, ConsorsOfficeError> {
        let one_shot = self.resolve_export_secret(override_password)?;
        let secret_str = self
            .save_password
            .as_ref()
            .map(ZeroizingSecret::as_str)
            .or_else(|| one_shot.as_ref().map(ZeroizingSecret::as_str))
            .ok_or_else(|| ConsorsOfficeError::InvalidArgument(MSG_PASSWORD_NOT_SET.to_string()))?;
        let opts = self.encrypt_options();
        let plain = self.export_hwp_core()?;
        let bytes = encrypt_hwp5_cfb(&plain, secret_str, &opts).map_err(|_| {
            ConsorsOfficeError::CorruptedContainer(MSG_PROTECTED_EXPORT_FAILED.to_string())
        })?;
        patch_exported_with_session_meta(bytes, DocumentFormat::Hwp, &self.session_meta(true))
    }

    /// Exports password-encrypted HWPX bytes using the stored save password (or one-shot
    /// override only when no stored password is set). Never leaks the password in errors.
    pub fn export_hwpx_protected(
        &self,
        override_password: Option<&str>,
    ) -> Result<Vec<u8>, ConsorsOfficeError> {
        let one_shot = self.resolve_export_secret(override_password)?;
        let secret_str = self
            .save_password
            .as_ref()
            .map(ZeroizingSecret::as_str)
            .or_else(|| one_shot.as_ref().map(ZeroizingSecret::as_str))
            .ok_or_else(|| ConsorsOfficeError::InvalidArgument(MSG_PASSWORD_NOT_SET.to_string()))?;
        let opts = self.encrypt_options();
        let plain = self.export_hwpx_core()?;
        let bytes = encrypt_hwpx_package(&plain, secret_str, &opts).map_err(|_| {
            ConsorsOfficeError::CorruptedContainer(MSG_PROTECTED_EXPORT_FAILED.to_string())
        })?;
        patch_exported_with_session_meta(bytes, DocumentFormat::Hwpx, &self.session_meta(false))
    }

    /// Verifies that `bytes` reopen cleanly with the session's stored save password AND fail
    /// to open without a password.
    pub fn verify_protected_bytes(
        &self,
        bytes: &[u8],
    ) -> Result<HwpVerifyReport, ConsorsOfficeError> {
        let Some(held) = &self.save_password else {
            return Err(ConsorsOfficeError::InvalidArgument(
                MSG_PASSWORD_NOT_SET.to_string(),
            ));
        };
        let limits = session_parse_limits();
        let doc =
            parse_hwp_bytes_with_limits(bytes, Some(held.as_str()), &limits).map_err(|_| {
                ConsorsOfficeError::CorruptedContainer(MSG_PROTECTED_VERIFY_FAILED.to_string())
            })?;
        // A file that opens without a password is not protected.
        if parse_hwp_bytes_with_limits(bytes, None, &limits).is_ok() {
            return Err(ConsorsOfficeError::SecurityViolation(
                MSG_PROTECTED_OPENS_PLAIN.to_string(),
            ));
        }
        let probe = EditorSession::from_document(doc, "", true, host_hwp_font_env());
        let source_format = probe.source_format();
        Ok(HwpVerifyReport {
            page_count: probe.page_count(),
            section_count: probe.section_count(),
            format: source_format.clone(),
            source_format,
            is_distribution: probe.is_distribution(),
            is_password_protected: true,
        })
    }

    fn encrypt_options(&self) -> crate::hwp_engine::rhwp_compat::EncryptOptions {
        crate::hwp_engine::rhwp_compat::EncryptOptions {
            cipher: match self.security_level {
                HwpSecurityLevel::Normal => {
                    crate::hwp_engine::rhwp_compat::CipherAlgorithm::Aes128Cbc
                }
                HwpSecurityLevel::High => {
                    crate::hwp_engine::rhwp_compat::CipherAlgorithm::Aes256Cbc
                }
            },
            ..crate::hwp_engine::rhwp_compat::EncryptOptions::default()
        }
    }

    fn resolve_export_secret(
        &self,
        override_password: Option<&str>,
    ) -> Result<Option<ZeroizingSecret>, ConsorsOfficeError> {
        if self.save_password.is_some() {
            return Ok(None);
        }
        match override_password {
            Some(pw) => {
                validate_new_password(pw)?;
                Ok(Some(ZeroizingSecret::new(pw)))
            }
            None => Err(ConsorsOfficeError::InvalidArgument(
                MSG_PASSWORD_NOT_SET.to_string(),
            )),
        }
    }

    /// Builds HWP 5.0 bytes with chart records and note metadata applied.
    fn export_hwp_core(&self) -> Result<Vec<u8>, ConsorsOfficeError> {
        let raw = self
            .inner
            .export_hwp()
            .map_err(|err| map_hwp2x_error(err, DocumentFormat::Hwp))?;
        let patched = if document_has_chart(self.inner.document()) {
            patch_hwp5_chart_records(&raw)?
        } else {
            raw
        };
        let export_props = note_props_for_export(self.inner.document(), &self.note_object_props);
        patch_hwp5_note_meta(&patched, &export_props)
    }

    /// Exports HWP 5.0 bytes with chart records and session metadata applied.
    pub fn export_hwp(&self) -> Result<Vec<u8>, ConsorsOfficeError> {
        let bytes = self.export_hwp_core()?;
        patch_exported_with_session_meta(
            bytes,
            DocumentFormat::Hwp,
            &self.session_meta_for_hwp5_export(true),
        )
    }

    /// Exports HWP 5.0 distribution (view-only, `/ViewText` encrypted) bytes.
    pub fn export_hwp_distribution(&self) -> Result<Vec<u8>, ConsorsOfficeError> {
        self.export_hwp_distribution_with_options(super::HwpDistributionOptions::default())
    }

    /// Exports HWP 5.0 distribution bytes with optional `print_protect`/`copy_protect` flags.
    pub fn export_hwp_distribution_with_options(
        &self,
        opts: super::HwpDistributionOptions,
    ) -> Result<Vec<u8>, ConsorsOfficeError> {
        let bytes = super::serialize_document_to_hwp5_distribution_with_options(
            self.inner.document(),
            opts,
        )?;
        let export_props = note_props_for_export(self.inner.document(), &self.note_object_props);
        let patched = patch_hwp5_distribution_note_meta(&bytes, &export_props)?;
        patch_exported_with_session_meta(
            patched,
            DocumentFormat::Hwp,
            &self.session_meta_for_hwp5_export(true),
        )
    }

    /// Session-scoped description text for `문서 정보 ▸ 문서 요약 ▸ 설명`.
    pub fn summary_description(&self) -> &str {
        &self.summary_description
    }

    /// Updates the session-scoped description text for `문서 정보 ▸ 문서 요약 ▸ 설명`.
    pub fn set_summary_description(&mut self, description: String) {
        self.summary_description = description;
    }

    /// Computes document-wide statistics and embedded image list in a single bounded pass.
    pub fn document_statistics_and_images(
        &self,
    ) -> (HwpDocumentStatistics, Vec<HwpDocumentImageEntry>) {
        const MAX_IMAGE_ENTRIES: usize = 256;
        let doc = self.inner.document();
        let stats = HwpDocumentStatistics {
            page_count: self.display_page_count(),
            ..HwpDocumentStatistics::default()
        };
        struct StatsWalkState {
            stats: HwpDocumentStatistics,
            manuscript_chars: usize,
            images: Vec<HwpDocumentImageEntry>,
            image_seq: usize,
        }

        fn walk_para(para: &Paragraph, in_object: bool, depth: usize, state: &mut StatsWalkState) {
            if depth > MAX_ESTIMATE_DEPTH {
                return;
            }
            state.stats.paragraph_count = state.stats.paragraph_count.saturating_add(1);
            let mut para_lines: usize = 1;
            let mut in_word = false;
            for run in &para.runs {
                for ch in run.text.chars() {
                    if ch == '\r' || ch == '\n' {
                        in_word = false;
                        continue;
                    }
                    state.stats.chars_with_spaces = state.stats.chars_with_spaces.saturating_add(1);
                    if !in_object {
                        state.manuscript_chars = state.manuscript_chars.saturating_add(1);
                    }
                    if ch.is_whitespace() {
                        in_word = false;
                    } else {
                        state.stats.chars_without_spaces =
                            state.stats.chars_without_spaces.saturating_add(1);
                        if !in_word {
                            state.stats.word_count = state.stats.word_count.saturating_add(1);
                            in_word = true;
                        }
                        if is_cjk_ideograph(ch) {
                            state.stats.hanja_count = state.stats.hanja_count.saturating_add(1);
                        }
                    }
                }
                if let Some(ctrl) = &run.control {
                    match ctrl {
                        InlineControl::Tab => {
                            state.stats.chars_with_spaces =
                                state.stats.chars_with_spaces.saturating_add(1);
                            if !in_object {
                                state.manuscript_chars = state.manuscript_chars.saturating_add(1);
                            }
                            in_word = false;
                        }
                        InlineControl::LineBreak => {
                            para_lines = para_lines.saturating_add(1);
                            in_word = false;
                        }
                        InlineControl::Table(table) => {
                            state.stats.object_count = state.stats.object_count.saturating_add(1);
                            for row in &table.rows {
                                for cell in &row.cells {
                                    for cp in &cell.paragraphs {
                                        walk_para(cp, true, depth + 1, state);
                                    }
                                }
                            }
                        }
                        InlineControl::Picture(pic) => {
                            state.stats.object_count = state.stats.object_count.saturating_add(1);
                            state.image_seq = state.image_seq.saturating_add(1);
                            if state.images.len() < MAX_IMAGE_ENTRIES {
                                let name = if pic.alt_text.trim().is_empty() {
                                    format!("그림 {}", state.image_seq)
                                } else {
                                    pic.alt_text.trim().chars().take(64).collect()
                                };
                                state.images.push(HwpDocumentImageEntry {
                                    name,
                                    kind: "삽입".to_string(),
                                    page: 1,
                                    path: String::new(),
                                });
                            }
                        }
                        InlineControl::TextBox(tb) => {
                            state.stats.object_count = state.stats.object_count.saturating_add(1);
                            for tp in &tb.paragraphs {
                                walk_para(tp, true, depth + 1, state);
                            }
                        }
                        InlineControl::Footnote(fn_obj) => {
                            for fp in &fn_obj.paragraphs {
                                walk_para(fp, in_object, depth + 1, state);
                            }
                        }
                        _ => {}
                    }
                }
            }
            state.stats.line_count = state.stats.line_count.saturating_add(para_lines);
        }

        let mut state = StatsWalkState {
            stats,
            manuscript_chars: 0,
            images: Vec::new(),
            image_seq: 0,
        };
        for section in &doc.sections {
            for para in &section.paragraphs {
                walk_para(para, false, 0, &mut state);
            }
        }
        state.stats.manuscript_pages =
            ((state.manuscript_chars as f64 / 200.0) * 10.0).round() / 10.0;
        (state.stats, state.images)
    }

    /// Builds HWPX bytes with chart parts, memos and note metadata applied.
    fn export_hwpx_core(&self) -> Result<Vec<u8>, ConsorsOfficeError> {
        let raw = self
            .inner
            .export_hwpx()
            .map_err(|err| map_hwp2x_error(err, DocumentFormat::Hwpx))?;
        let charts = collect_charts_in_render_order(self.inner.document());
        let raw = if charts.is_empty() {
            raw
        } else {
            patch_hwpx_chart_parts(&raw, &charts)?
        };
        let raw = if self.memos.is_empty() && !self.memo_shapes_explicit {
            raw
        } else {
            patch_hwpx_with_memos(
                &raw,
                &self.memos,
                &self.memo_shapes,
                self.memo_shapes_explicit,
            )?
        };
        let raw = patch_hwpx_equation_roundtrip(&raw, self.inner.document())?;
        let export_props = note_props_for_export(self.inner.document(), &self.note_object_props);
        let patched = patch_hwpx_note_meta(&raw, &export_props)?;
        repack_hwpx_with_ratio_guard(&patched)
    }

    fn hwpx_memo_meta_needed(&self) -> bool {
        self.memos
            .iter()
            .any(|memo| memo.path.as_ref().is_some_and(|path| !path.is_empty()))
    }

    /// Exports HWPX bytes repacked with the PD-262 90:1 compression ratio guard and session metadata.
    pub fn export_hwpx(&self) -> Result<Vec<u8>, ConsorsOfficeError> {
        let guarded = self.export_hwpx_core()?;
        patch_exported_with_session_meta(
            guarded,
            DocumentFormat::Hwpx,
            &self.session_meta(self.hwpx_memo_meta_needed()),
        )
    }

    /// Executes an atomic batch of serialized [`EditCommand`] values in a single transaction.
    pub fn execute_batch(
        &mut self,
        label: &str,
        command_values: &[Value],
    ) -> Result<(), ConsorsOfficeError> {
        if command_values.len() > MAX_HWP_SESSION_BATCH_COMMANDS {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "한 번에 실행할 수 있는 편집 명령은 최대 {MAX_HWP_SESSION_BATCH_COMMANDS}개입니다."
            )));
        }
        let mut cmds = Vec::with_capacity(command_values.len());
        for raw in command_values {
            let cmd: EditCommand = if let Some(s) = raw.as_str() {
                serde_json::from_str(s).map_err(|err| {
                    ConsorsOfficeError::InvalidArgument(format!("편집 명령 JSON 오류: {err}"))
                })?
            } else {
                serde_json::from_value(raw.clone()).map_err(|err| {
                    ConsorsOfficeError::InvalidArgument(format!("편집 명령 JSON 오류: {err}"))
                })?
            };
            cmds.push(cmd);
        }
        self.inner
            .core_mut()
            .execute_batch(label, cmds)
            .map_err(map_session_command_error)?;
        self.sync_memo_anchors();
        Ok(())
    }

    /// Synchronizes memo anchors from the canonical memo fields in the live document.
    fn sync_memo_anchors(&mut self) {
        if self.memos.is_empty() {
            return;
        }
        let anchors = collect_memo_anchors_with_path(self.inner.document());
        self.memos.retain_mut(|memo| {
            let Some(anchor) = anchors.get(&memo.id) else {
                return false;
            };
            memo.section_index = anchor.section_index;
            memo.para_index = Some(anchor.para_index);
            memo.start_char_idx = Some(anchor.start_char_idx);
            memo.end_char_idx = Some(anchor.end_char_idx);
            if !anchor.path.is_empty() {
                memo.path = Some(anchor.path.clone());
            }
            true
        });
        for (index, memo) in self.memos.iter_mut().enumerate() {
            memo.index = index;
        }
    }

    /// Returns the paragraph counts across every section of the document.
    pub fn para_counts(&self) -> Vec<usize> {
        let section_count = self.inner.section_count();
        let mut counts = Vec::with_capacity(section_count);
        for s in 0..section_count {
            counts.push(self.inner.paragraph_count(s).unwrap_or(0));
        }
        counts
    }

    /// Returns memos with anchors synchronized to the current canonical fields and display page numbers resolved.
    pub fn memos_with_pages(&self) -> Vec<HwpMemo> {
        let anchors = collect_memo_anchors_with_path(self.inner.document());
        let mut out = self.memos.clone();
        for memo in &mut out {
            if let Some(anchor) = anchors.get(&memo.id) {
                memo.section_index = anchor.section_index;
                memo.para_index = Some(anchor.para_index);
                memo.start_char_idx = Some(anchor.start_char_idx);
                memo.end_char_idx = Some(anchor.end_char_idx);
                if !anchor.path.is_empty() {
                    memo.path = Some(anchor.path.clone());
                }
            }
            memo.page = self.memo_page(memo);
        }
        out
    }

    fn memo_page_for(&self, section: usize, para: usize, offset: usize) -> usize {
        self.inner
            .get_caret_rect_json(section, para, offset)
            .ok()
            .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
            .and_then(|val| val.get("pageIdx").and_then(Value::as_u64))
            .and_then(|n| usize::try_from(n).ok())
            .unwrap_or(0)
    }

    fn memo_page(&self, memo: &HwpMemo) -> usize {
        let Some(para) = memo.para_index else {
            return 0;
        };
        if let Some(path) = memo.path.as_ref().filter(|path| !path.is_empty()) {
            if let Some(HwpMemoPathEntry::Cell {
                control_index,
                cell_index,
                ..
            }) = path.first()
            {
                let bboxes = self
                    .inner
                    .get_table_cell_bboxes_json(memo.section_index, para, *control_index)
                    .ok()
                    .and_then(|raw| serde_json::from_str::<Value>(&raw).ok());
                if let Some(Value::Array(items)) = bboxes {
                    let cols = items
                        .iter()
                        .filter_map(|b| b.get("col").and_then(Value::as_u64))
                        .max()
                        .map(|c| c + 1)
                        .unwrap_or(1);
                    let row = cell_index / cols as usize;
                    let col = cell_index % cols as usize;
                    for item in items {
                        let item_row = item.get("row").and_then(Value::as_u64).unwrap_or(u64::MAX);
                        let item_col = item.get("col").and_then(Value::as_u64).unwrap_or(u64::MAX);
                        if item_row == row as u64 && item_col == col as u64 {
                            return item
                                .get("page_index")
                                .and_then(Value::as_u64)
                                .map(|v| v as usize)
                                .unwrap_or(0);
                        }
                    }
                }
            }
            if matches!(path.first(), Some(HwpMemoPathEntry::Note { .. })) {
                let offset = memo.start_char_idx.unwrap_or(0);
                return self.memo_page_for(memo.section_index, para, offset);
            }
            return 0;
        }
        let offset = memo.start_char_idx.unwrap_or(0);
        self.memo_page_for(memo.section_index, para, offset)
    }

    /// Returns session memo metadata and shapes.
    pub fn memos(&self) -> &[HwpMemo] {
        &self.memos
    }

    /// Returns session memo shapes.
    pub fn memo_shapes(&self) -> &[HwpMemoShape] {
        &self.memo_shapes
    }

    /// Inserts a memo anchored to a top-level body paragraph range.
    #[allow(
        clippy::too_many_arguments,
        reason = "the IPC contract exposes the anchor and memo fields as separate arguments"
    )]
    pub fn insert_memo(
        &mut self,
        section_index: usize,
        para_index: usize,
        start_char: usize,
        end_char: usize,
        author: &str,
        text: &str,
        date: Option<&str>,
    ) -> Result<u32, ConsorsOfficeError> {
        self.insert_memo_at_path(
            section_index,
            para_index,
            &[],
            start_char,
            end_char,
            author,
            text,
            date,
        )
    }

    /// Inserts a memo anchored to a body paragraph or a table-cell paragraph chain.
    #[allow(
        clippy::too_many_arguments,
        reason = "the IPC contract exposes the anchor and memo fields as separate arguments"
    )]
    pub fn insert_memo_at_path(
        &mut self,
        section_index: usize,
        para_index: usize,
        cell_path: &[HwpCellPathStep],
        start_char: usize,
        end_char: usize,
        author: &str,
        text: &str,
        date: Option<&str>,
    ) -> Result<u32, ConsorsOfficeError> {
        self.sync_memo_anchors();
        let author = author.trim();
        let text = text.trim_end_matches(['\r', '\n']);
        if text.trim().is_empty() {
            return Err(ConsorsOfficeError::InvalidArgument(
                "메모 내용을 입력해 주세요.".to_string(),
            ));
        }
        if author.len() > MAX_HW_MEMO_META_BYTES || text.len() > MAX_HW_MEMO_TEXT_BYTES {
            return Err(ConsorsOfficeError::InvalidArgument(
                "메모 내용 또는 작성자가 허용 길이를 초과했습니다.".to_string(),
            ));
        }
        if self.memos.len() >= MAX_HW_MEMOS {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "메모 수가 한도({MAX_HW_MEMOS})을 초과했습니다."
            )));
        }
        let para_count = self
            .inner
            .paragraph_count(section_index)
            .map_err(map_session_command_error)?;
        if para_index >= para_count {
            return Err(ConsorsOfficeError::InvalidArgument(
                "메모를 달 문단을 찾지 못했습니다.".to_string(),
            ));
        }
        if end_char < start_char {
            return Err(ConsorsOfficeError::InvalidArgument(
                "메모 범위가 올바르지 않습니다.".to_string(),
            ));
        }
        let target_len = if cell_path.is_empty() {
            self.inner
                .paragraph_length(section_index, para_index)
                .map_err(map_session_command_error)?
        } else {
            let doc = self.inner.document();
            paragraph_at_cell_path(doc, section_index, para_index, cell_path)?
                .plain_text()
                .chars()
                .count()
        };
        if end_char > target_len {
            return Err(ConsorsOfficeError::InvalidArgument(
                "메모 범위가 문단 길이를 넘습니다.".to_string(),
            ));
        }
        let memo_path: Vec<HwpMemoPathEntry> = cell_path
            .iter()
            .map(|step| HwpMemoPathEntry::Cell {
                control_index: step.control_index,
                cell_index: step.cell_index,
                para_index: step.para_index,
            })
            .collect();
        let end = end_char;
        let overlaps = self.memos.iter().any(|memo| {
            memo.section_index == section_index
                && memo.para_index == Some(para_index)
                && memo_matches_cell_path(memo, &memo_path)
                && memo.start_char_idx.unwrap_or(0) < end
                && start_char < memo.end_char_idx.unwrap_or(start_char)
        });
        if overlaps {
            return Err(ConsorsOfficeError::InvalidArgument(
                "선택한 범위에 이미 메모가 있습니다.".to_string(),
            ));
        }
        let id = self.next_memo_id.max(1);
        self.next_memo_id = id.checked_add(1).ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument("메모 번호 범위를 초과했습니다.".to_string())
        })?;
        {
            let doc = self.inner.core_mut().document_mut();
            let para = if cell_path.is_empty() {
                doc.sections
                    .get_mut(section_index)
                    .and_then(|s| s.paragraphs.get_mut(para_index))
                    .ok_or_else(|| {
                        ConsorsOfficeError::InvalidArgument(
                            "메모를 달 문단을 찾지 못했습니다.".to_string(),
                        )
                    })?
            } else {
                paragraph_at_cell_path_mut(doc, section_index, para_index, cell_path)?
            };
            wrap_paragraph_range(para, start_char, end, id, author);
        }
        let index = self.memos.len();
        let page = self.memo_page_for(section_index, para_index, start_char);
        self.memos.push(HwpMemo {
            id,
            index,
            parent_id: None,
            author: author.to_string(),
            date: date.map(str::to_string).filter(|s| !s.trim().is_empty()),
            text: text.to_string(),
            page,
            section_index,
            para_index: Some(para_index),
            start_char_idx: Some(start_char),
            end_char_idx: Some(end),
            path: if memo_path.is_empty() {
                None
            } else {
                Some(memo_path)
            },
            editable: true,
            read_only_reason: None,
            shape_id: 1,
            number: id,
        });
        self.invalidate_layout_extras();
        self.sync_memo_anchors();
        let _ = self.refresh_estimated_bytes();
        Ok(id)
    }

    /// Inserts a memo anchored to a paragraph inside a footnote or endnote addressed by `noteRef`.
    pub fn insert_memo_at_note_ref(
        &mut self,
        note_ref: &HwpNoteRef,
        start_char: usize,
        end_char: usize,
        author: &str,
        text: &str,
        date: Option<&str>,
    ) -> Result<u32, ConsorsOfficeError> {
        self.sync_memo_anchors();
        let author = author.trim();
        let text = text.trim_end_matches(['\r', '\n']);
        if text.trim().is_empty() {
            return Err(ConsorsOfficeError::InvalidArgument(
                "메모 내용을 입력해 주세요.".to_string(),
            ));
        }
        if author.len() > MAX_HW_MEMO_META_BYTES || text.len() > MAX_HW_MEMO_TEXT_BYTES {
            return Err(ConsorsOfficeError::InvalidArgument(
                "메모 내용 또는 작성자가 허용 길이를 초과했습니다.".to_string(),
            ));
        }
        if self.memos.len() >= MAX_HW_MEMOS {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "메모 수가 한도({MAX_HW_MEMOS})을 초과했습니다."
            )));
        }
        if end_char < start_char {
            return Err(ConsorsOfficeError::InvalidArgument(
                "메모 범위가 올바르지 않습니다.".to_string(),
            ));
        }
        let kind = match note_ref.kind.trim().to_ascii_lowercase().as_str() {
            "footnote" => "footnote",
            "endnote" => "endnote",
            other => {
                return Err(ConsorsOfficeError::InvalidArgument(format!(
                    "각주 구분({other})이 올바르지 않습니다."
                )))
            }
        };
        let target_len = {
            let doc = self.inner.document();
            paragraph_at_note_ref(doc, note_ref)?
                .plain_text()
                .chars()
                .count()
        };
        if end_char > target_len {
            return Err(ConsorsOfficeError::InvalidArgument(
                "메모 범위가 각주 문단 길이를 넘습니다.".to_string(),
            ));
        }
        let memo_path = vec![HwpMemoPathEntry::Note {
            kind: kind.to_string(),
            control_index: note_ref.control_idx,
            note_para_index: note_ref.note_para_idx,
        }];
        let end = end_char;
        let overlaps = self.memos.iter().any(|memo| {
            memo.section_index == note_ref.section_idx
                && memo.para_index == Some(note_ref.para_idx)
                && memo_matches_cell_path(memo, &memo_path)
                && memo.start_char_idx.unwrap_or(0) < end
                && start_char < memo.end_char_idx.unwrap_or(start_char)
        });
        if overlaps {
            return Err(ConsorsOfficeError::InvalidArgument(
                "선택한 범위에 이미 메모가 있습니다.".to_string(),
            ));
        }
        let id = self.next_memo_id.max(1);
        self.next_memo_id = id.checked_add(1).ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument("메모 번호 범위를 초과했습니다.".to_string())
        })?;
        {
            let doc = self.inner.core_mut().document_mut();
            let para = paragraph_at_note_ref_mut(doc, note_ref)?;
            wrap_paragraph_range(para, start_char, end, id, author);
        }
        let index = self.memos.len();
        let page = self.memo_page_for(note_ref.section_idx, note_ref.para_idx, start_char);
        self.memos.push(HwpMemo {
            id,
            index,
            parent_id: None,
            author: author.to_string(),
            date: date.map(str::to_string).filter(|s| !s.trim().is_empty()),
            text: text.to_string(),
            page,
            section_index: note_ref.section_idx,
            para_index: Some(note_ref.para_idx),
            start_char_idx: Some(start_char),
            end_char_idx: Some(end),
            path: Some(memo_path),
            editable: true,
            read_only_reason: None,
            shape_id: 1,
            number: id,
        });
        self.sync_memo_anchors();
        let _ = self.refresh_estimated_bytes();
        Ok(id)
    }

    /// Updates a memo body.
    pub fn update_memo(&mut self, id: u32, text: &str) -> Result<(), ConsorsOfficeError> {
        let text = text.trim_end_matches(['\r', '\n']);
        if text.trim().is_empty() {
            return Err(ConsorsOfficeError::InvalidArgument(
                "메모 내용을 입력해 주세요.".to_string(),
            ));
        }
        if text.len() > MAX_HW_MEMO_TEXT_BYTES {
            return Err(ConsorsOfficeError::InvalidArgument(
                "메모 내용이 허용 길이를 초과했습니다.".to_string(),
            ));
        }
        let Some(memo) = self.memos.iter_mut().find(|m| m.id == id) else {
            return Err(ConsorsOfficeError::InvalidArgument(
                "메모를 찾지 못했습니다.".to_string(),
            ));
        };
        memo.text = text.to_string();
        Ok(())
    }

    /// Deletes a memo and restores its anchored text in the canonical document.
    pub fn delete_memo(&mut self, id: u32) -> Result<(), ConsorsOfficeError> {
        self.sync_memo_anchors();
        let Some(pos) = self.memos.iter().position(|m| m.id == id) else {
            return Err(ConsorsOfficeError::InvalidArgument(
                "메모를 찾지 못했습니다.".to_string(),
            ));
        };
        let _memo = self.memos.remove(pos);
        let doc = self.inner.core_mut().document_mut();
        let _ = remove_memo_field_by_id(doc, id);
        for (index, item) in self.memos.iter_mut().enumerate() {
            item.index = index;
        }
        self.invalidate_layout_extras();
        let _ = self.refresh_estimated_bytes();
        Ok(())
    }

    /// Replaces one memo shape definition.
    pub fn update_memo_shape(
        &mut self,
        shape: &HwpMemoShape,
    ) -> Result<HwpMemoShape, ConsorsOfficeError> {
        let validated = validate_memo_shape(shape)?;
        if let Some(existing) = self.memo_shapes.iter_mut().find(|s| s.id == validated.id) {
            *existing = validated.clone();
        } else {
            self.memo_shapes.push(validated.clone());
        }
        if self.memo_shapes.is_empty() {
            self.memo_shapes.push(HwpMemoShape::default());
        }
        self.memo_shapes_explicit = true;
        Ok(validated)
    }

    /// Builds the selectable object rectangles for one rendered page (PD-1193).
    ///
    /// Coordinates use the v1 page CSS-pixel frame the studio canvas draws. Object kinds the
    /// public `hwp2x` 0.5.8 model/layout surface cannot address (OLE, rich-only groups, controls
    /// inside table cells/notes/furniture) are intentionally omitted; see `control_layout.rs`.
    pub fn get_page_control_layout(
        &self,
        page_index: usize,
    ) -> Result<Vec<HwpControlLayoutItem>, ConsorsOfficeError> {
        let (_, controls) = self.build_page_layout(page_index)?;
        Ok(controls)
    }

    /// Returns the page layer tree the studio draws: the raw v1 page tree plus note paragraph
    /// typesetting ops, extended object rendering and empty-chart outer frames for the current
    /// document revision.
    pub fn get_page_layer_tree_augmented(
        &self,
        page_index: usize,
    ) -> Result<Value, ConsorsOfficeError> {
        let (tree, _) = self.build_page_layout(page_index)?;
        Ok(tree)
    }

    /// Returns the augmented v1 page layer tree JSON for the studio Canvas2D renderer.
    pub fn get_page_layer_tree_augmented_json(
        &self,
        page_index: usize,
    ) -> Result<String, ConsorsOfficeError> {
        let (tree, _) = self.build_page_layout(page_index)?;
        serde_json::to_string(&tree).map_err(|err| {
            ConsorsOfficeError::CorruptedContainer(format!("페이지 레이아웃 직렬화 오류: {err}"))
        })
    }

    /// Attaches the persisted note equation boxes to an augmented page tree.
    fn attach_note_equation_boxes(tree: &mut Value, controls: &[HwpControlLayoutItem]) {
        let boxes: Vec<Value> = controls
            .iter()
            .filter(|item| item.kind == "equation" && item.note_ref.is_some())
            .map(|item| {
                serde_json::json!({
                    "noteRef": item.note_ref,
                    "x": item.x,
                    "y": item.y,
                    "w": item.w,
                    "h": item.h,
                })
            })
            .collect();
        if boxes.is_empty() {
            return;
        }
        if let Some(map) = tree.as_object_mut() {
            map.insert("noteEquationBoxes".to_string(), Value::Array(boxes));
        }
    }

    /// Builds the augmented page layer tree together with its selectable control layout.
    pub fn build_page_layout(
        &self,
        page_index: usize,
    ) -> Result<(Value, Vec<HwpControlLayoutItem>), ConsorsOfficeError> {
        let extras = self.layout_extras()?;
        let inner_pages = self.inner.page_count();
        let plan = extras
            .note_layout
            .plans
            .get(page_index)
            .and_then(|plan| plan.as_ref());
        if page_index >= inner_pages {
            let Some(virtual_page) = extras
                .note_layout
                .virtual_pages
                .get(page_index - inner_pages)
            else {
                return Err(ConsorsOfficeError::InvalidArgument(format!(
                    "유효하지 않은 쪽 번호입니다: {page_index}"
                )));
            };
            let mut tree = virtual_page_tree(
                self.inner.document(),
                virtual_page,
                self.inner.revision(),
                page_index,
            )
            .ok_or_else(|| {
                ConsorsOfficeError::CorruptedContainer(
                    "넘침 쪽 레이아웃을 만들지 못했습니다.".to_string(),
                )
            })?;
            if let Some(plan) = plan {
                apply_note_plan(&mut tree, plan);
            }
            let controls = compute_page_control_layout_with(
                &self.inner,
                0,
                &tree,
                Some(&extras.chart_map),
                plan,
            )?;
            Self::attach_note_equation_boxes(&mut tree, &controls);
            super::chart_render::repair_chart_blocks(&mut tree, self.inner.document(), &controls);
            return Ok((tree, controls));
        }
        let raw = self
            .inner
            .get_page_layer_tree_json(page_index)
            .map_err(map_session_command_error)?;
        let mut tree: Value = serde_json::from_str(&raw).map_err(|err| {
            ConsorsOfficeError::CorruptedContainer(format!("페이지 레이아웃 JSON 오류: {err}"))
        })?;
        inject_empty_chart_frames(
            page_index,
            &mut tree,
            &extras.chart_map,
            &extras.empty_charts,
        );
        if let Some(plan) = plan {
            apply_note_plan(&mut tree, plan);
        }
        if has_visual_object_props(&self.object_props) {
            augment_page_tree(
                &self.inner,
                &mut tree,
                &self.object_props,
                page_index,
                RenderProfile::Screen,
            );
        }
        let controls = compute_page_control_layout_with(
            &self.inner,
            page_index,
            &tree,
            Some(&extras.chart_map),
            plan,
        )?;
        Self::attach_note_equation_boxes(&mut tree, &controls);
        super::chart_render::repair_chart_blocks(&mut tree, self.inner.document(), &controls);
        Ok((tree, controls))
    }

    /// Renders a page to SVG with typeset notes and extended object properties applied.
    pub fn render_page_svg(
        &self,
        page_index: usize,
        debug_overlay: bool,
    ) -> Result<String, ConsorsOfficeError> {
        self.render_page_svg_output(page_index, debug_overlay, None)
    }

    /// Renders a page to SVG under an explicit profile (`"screen"` or `"print"`).
    pub fn render_page_svg_with_profile(
        &self,
        page_index: usize,
        profile: &str,
    ) -> Result<String, ConsorsOfficeError> {
        self.render_page_svg_output(page_index, false, Some(profile))
    }

    /// Renders all pages as a JSON array of `{ pageIndex, widthPx, heightPx, svg }`.
    pub fn get_print_pages_json(&self) -> Result<String, ConsorsOfficeError> {
        self.get_print_pages_json_output()
    }

    /// Renders a bounded print-profile page range as JSON with physical millimetre sizes.
    pub fn get_print_pages_range_json(
        &self,
        from_page: usize,
        count: usize,
    ) -> Result<String, ConsorsOfficeError> {
        self.get_print_pages_range_json_output(from_page, count)
    }

    /// Exports the document to PDF 1.7 bytes with typeset notes and extended properties applied.
    pub fn export_pdf_bytes(&self, text_as_paths: bool) -> Vec<u8> {
        self.export_pdf_output(text_as_paths)
    }

    /// Page count shown to the editor: inner pages plus appended note overflow pages.
    pub fn display_page_count(&self) -> usize {
        let inner = self.inner.page_count();
        match self.layout_extras() {
            Ok(extras) => extras.note_layout.display_page_count(inner),
            Err(_) => inner,
        }
    }

    /// Drops cached chart frames and note plans after a direct document mutation.
    pub(crate) fn invalidate_layout_extras(&self) {
        if let Ok(mut cache) = self.layout_extras.lock() {
            *cache = None;
        }
    }

    pub(crate) fn layout_extras(&self) -> Result<Arc<LayoutExtras>, ConsorsOfficeError> {
        let refs = collect_chart_refs(self.inner.document());
        let key = layout_extras_key(&self.inner, &refs, &self.note_object_props);
        if let Ok(cache) = self.layout_extras.lock() {
            if let Some(cached) = cache.as_ref() {
                if cached.key == key {
                    return Ok(cached.clone());
                }
            }
        }
        let doc = self.inner.document();
        let page_count = self.inner.page_count();
        let empty_charts: Vec<bool> = refs
            .iter()
            .map(|reference| chart_by_ref(doc, reference).is_some_and(is_empty_chart))
            .collect();
        let chart_map = build_chart_layout_map(doc, page_count);
        let note_layout = build_note_layout(&self.inner, &self.note_object_props);
        let extras = Arc::new(LayoutExtras {
            key,
            chart_map,
            empty_charts,
            note_layout,
        });
        if let Ok(mut cache) = self.layout_extras.lock() {
            *cache = Some(extras.clone());
        }
        Ok(extras)
    }

    /// Builds a full hydration snapshot for initial load or `getSnapshot`.
    pub fn build_snapshot(
        &self,
        initial_layer_trees_max: usize,
    ) -> Result<HwpSessionSnapshot, ConsorsOfficeError> {
        let extras = self.layout_extras()?;
        let inner_pages = self.inner.page_count();
        let page_count = extras.note_layout.display_page_count(inner_pages);
        let mut doc_info = parse_inner_json(self.inner.info_json())?;
        if let Some(map) = doc_info.as_object_mut() {
            if map.get("pageCount").and_then(Value::as_u64).unwrap_or(0) == 0 && page_count > 0 {
                map.insert("pageCount".to_string(), Value::from(page_count));
            }
        }
        let styles = parse_inner_json(self.inner.get_style_list_json())?;
        let section_count = self.inner.section_count();
        let para_counts = self.para_counts();
        let tree_cap = initial_layer_trees_max.min(MAX_HWP_SESSION_INITIAL_TREES);
        let mut initial_layer_trees = BTreeMap::new();
        let mut initial_control_layouts = BTreeMap::new();
        let mut page_infos = Vec::with_capacity(page_count);
        for page_idx in 0..page_count {
            let built = if page_idx < tree_cap {
                self.build_page_layout(page_idx).ok()
            } else {
                None
            };
            let tree_ref = built.as_ref().map(|(tree, _)| tree);
            let fallback_size = extras
                .note_layout
                .virtual_pages
                .get(page_idx.saturating_sub(inner_pages))
                .filter(|_| page_idx >= inner_pages)
                .map(|v| (v.width_px, v.height_px))
                .unwrap_or((DEFAULT_PAGE_WIDTH_PX, DEFAULT_PAGE_HEIGHT_PX));
            let (width, height) = tree_ref
                .map(|v| {
                    (
                        v.get("widthPx")
                            .or_else(|| v.get("width_px"))
                            .and_then(Value::as_f64)
                            .unwrap_or(fallback_size.0),
                        v.get("heightPx")
                            .or_else(|| v.get("height_px"))
                            .and_then(Value::as_f64)
                            .unwrap_or(fallback_size.1),
                    )
                })
                .unwrap_or(fallback_size);
            page_infos.push(HwpPageInfo {
                page_index: page_idx,
                page_number: page_idx + 1,
                width,
                height,
                section_index: 0,
            });
            if let Some((val, controls)) = built {
                initial_control_layouts.insert(page_idx, controls);
                initial_layer_trees.insert(page_idx, val);
            }
        }
        let page_number_position = if section_count > 0 {
            self.inner
                .get_page_number_position_json(0)
                .ok()
                .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
                .unwrap_or(Value::Null)
        } else {
            Value::Null
        };
        let header_footer = if section_count > 0 {
            self.inner
                .get_header_footer_json(0)
                .ok()
                .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
                .unwrap_or(Value::Null)
        } else {
            Value::Null
        };
        let outline = self
            .inner
            .read_document_outline(
                DEFAULT_SNAPSHOT_OUTLINE_MAX_ITEMS,
                DEFAULT_SNAPSHOT_OUTLINE_MAX_BYTES,
            )
            .ok()
            .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
            .unwrap_or_else(|| Value::Array(Vec::new()));
        let protection = self.save_protection();
        let editor_cache = self.build_editor_cache();
        Ok(HwpSessionSnapshot {
            doc_info,
            styles,
            section_count,
            para_counts,
            page_count,
            page_infos,
            source_format: self.inner.source_format(),
            is_distribution: self.inner.is_distribution(),
            is_password_protected: protection.is_password_protected,
            password_set: protection.password_set,
            requires_password_for_save: protection.requires_password_for_save,
            security_level: protection.security_level,
            can_undo: self.inner.can_undo(),
            can_redo: self.inner.can_redo(),
            revision: self.inner.revision(),
            doc_digest: self.doc_digest.clone(),
            file_name: self.file_name.clone(),
            page_number_position,
            header_footer,
            outline,
            initial_layer_trees,
            initial_control_layouts,
            charts: self.list_chart_refs(),
            editor_cache,
            memos: self.memos_with_pages(),
            memo_shapes: self.memo_shapes.clone(),
            next_memo_id: self.next_memo_id,
        })
    }

    /// Lists every chart in document order with its selection address (body, table cells,
    /// text boxes, note and header/footer paragraphs).
    pub fn list_chart_refs(&self) -> Vec<HwpChartRef> {
        collect_chart_refs(self.inner.document())
    }

    /// Returns every chart in document order with its body address coordinates.
    pub fn list_charts_json(&self) -> String {
        let charts = self.list_chart_refs();
        serde_json::json!({ "ok": true, "charts": charts }).to_string()
    }

    /// Returns chart data for the document-order chart at `index`.
    pub fn get_chart_data_json(&self, index: usize) -> String {
        let charts = collect_charts_in_render_order(self.inner.document());
        let Some(chart) = charts.get(index) else {
            return serde_json::json!({
                "ok": false,
                "invalid": [{ "reason": "notFound", "message": "chart not found" }],
            })
            .to_string();
        };
        let plot = match chart.kind {
            crate::hwp_engine::rhwp_compat::model::ChartKind::Column
            | crate::hwp_engine::rhwp_compat::model::ChartKind::Bar => "bar",
            crate::hwp_engine::rhwp_compat::model::ChartKind::Line => "line",
            crate::hwp_engine::rhwp_compat::model::ChartKind::Pie => "pie",
        };
        let series: Vec<Value> = chart
            .series
            .iter()
            .map(|s| {
                serde_json::json!({
                    "name": if s.name.is_empty() { Value::Null } else { Value::String(s.name.clone()) },
                    "values": s.values.iter().map(|v| format_chart_number(*v)).collect::<Vec<_>>(),
                })
            })
            .collect();
        serde_json::json!({
            "ok": true,
            "chart": index + 1,
            "kind": chart_kind_name(chart.kind),
            "axis": "category",
            "plot": plot,
            "labelsShared": true,
            "labelsMultiLevel": false,
            "labels": chart.categories,
            "series": series,
        })
        .to_string()
    }

    /// Validates and applies chart data edits (`ChartEdits` shape) to the chart at `index`.
    ///
    /// Top-level body charts without a kind change still go through `EditCommand::UpdateChart`;
    /// nested-container charts and kind changes are applied to the live chart model and
    /// carried to exports by the OOXML chart replacement path.
    pub fn set_chart_data_json(
        &mut self,
        index: usize,
        edits_json: &str,
    ) -> Result<String, ConsorsOfficeError> {
        let edits: Value = serde_json::from_str(edits_json).map_err(|err| {
            ConsorsOfficeError::InvalidArgument(format!("차트 편집 요청 형식 오류: {err}"))
        })?;
        let dry_run = edits
            .get("dryRun")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let structure = edits
            .get("structure")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let chart_ref = collect_chart_refs(self.inner.document())
            .get(index)
            .cloned();
        let chart = collect_charts_in_render_order(self.inner.document())
            .get(index)
            .cloned();
        let (Some(chart_ref), Some(chart)) = (chart_ref, chart) else {
            return Ok(serde_json::json!({
                "ok": false,
                "invalid": [{ "reason": "notFound", "message": "chart not found" }],
            })
            .to_string());
        };
        let invalid = |reason: &str, message: &str| {
            serde_json::json!({
                "ok": false,
                "invalid": [{ "reason": reason, "message": message }],
            })
            .to_string()
        };
        let mut next_kind = chart.kind;
        if let Some(kind_value) = edits.get("kind") {
            let Some(raw) = kind_value.as_str() else {
                return Ok(invalid("invalidKind", "unsupported chart kind"));
            };
            let Some(parsed) = parse_chart_kind(raw) else {
                return Ok(invalid("invalidKind", "unsupported chart kind"));
            };
            next_kind = parsed;
        }
        let kind_changed = next_kind != chart.kind;
        let labels_provided = matches!(edits.get("labels"), Some(Value::Array(_)));
        let raw_series = edits
            .get("series")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        if raw_series.is_empty() {
            return Ok(invalid("seriesRequired", "series must not be empty"));
        }
        if !structure && raw_series.len() != chart.series.len() {
            return Ok(invalid(
                "seriesCountMismatch",
                "series count does not match",
            ));
        }
        let mut new_series: Vec<crate::hwp_engine::rhwp_compat::model::ChartSeries> =
            Vec::with_capacity(raw_series.len());
        let mut changed_count = usize::from(kind_changed);
        for (si, raw) in raw_series.iter().enumerate() {
            let existing = chart.series.get(si);
            let values_raw = raw
                .get("values")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            if !structure {
                let expected = existing.map(|s| s.values.len()).unwrap_or(0);
                if values_raw.len() != expected {
                    return Ok(invalid("valueCountMismatch", "value count does not match"));
                }
            }
            let mut values = Vec::with_capacity(values_raw.len());
            for cell in &values_raw {
                let text = match cell {
                    Value::String(s) => s.clone(),
                    Value::Number(n) => n.to_string(),
                    _ => return Ok(invalid("valueNotNumber", "value must be a number")),
                };
                let parsed: f64 = match text.trim().parse::<f64>() {
                    Ok(v) if v.is_finite() => v,
                    _ => return Ok(invalid("valueNotNumber", "value must be a number")),
                };
                values.push(parsed);
            }
            let name = match raw.get("name").and_then(Value::as_str) {
                Some(name) => {
                    if unsafe_chart_text(name) {
                        return Ok(invalid(
                            "unsafeText",
                            "series name contains unsafe characters",
                        ));
                    }
                    name.to_string()
                }
                None => existing.map(|s| s.name.clone()).unwrap_or_default(),
            };
            if let Some(old) = existing {
                if old.name != name {
                    changed_count += 1;
                }
                if old.values.len() != values.len()
                    || old
                        .values
                        .iter()
                        .zip(values.iter())
                        .any(|(a, b)| (a - b).abs() > f64::EPSILON)
                {
                    changed_count += 1;
                }
            } else {
                changed_count += 1;
            }
            new_series.push(crate::hwp_engine::rhwp_compat::model::ChartSeries {
                name,
                values,
                color: existing.and_then(|s| s.color),
            });
        }
        let categories = match edits.get("labels") {
            Some(Value::Array(items)) => {
                let mut labels = Vec::with_capacity(items.len());
                for item in items {
                    let Some(text) = item.as_str() else {
                        return Ok(invalid("unsafeText", "label must be a string"));
                    };
                    if unsafe_chart_text(text) {
                        return Ok(invalid("unsafeText", "label contains unsafe characters"));
                    }
                    labels.push(text.to_string());
                }
                if !structure && labels.len() != chart.categories.len() {
                    return Ok(invalid("categoryMismatch", "label count does not match"));
                }
                if labels != chart.categories {
                    changed_count += 1;
                }
                labels
            }
            Some(_) => return Ok(invalid("unsafeText", "labels must be an array")),
            None => chart.categories.clone(),
        };
        if !structure
            && new_series
                .iter()
                .any(|s| s.values.len() != chart.series[0].values.len())
        {
            return Ok(invalid("valueCountMismatch", "value count does not match"));
        }
        if structure
            && labels_provided
            && new_series
                .iter()
                .any(|s| s.values.len() != categories.len())
        {
            return Ok(invalid(
                "valueCountMismatch",
                "value count does not match label count",
            ));
        }
        if dry_run || changed_count == 0 {
            return Ok(serde_json::json!({
                "ok": true,
                "chart": index + 1,
                "changedCount": changed_count,
                "dryRun": dry_run,
                "kind": chart_kind_name(next_kind),
            })
            .to_string());
        }
        if chart_ref.container.is_empty() && !kind_changed {
            self.inner
                .core_mut()
                .execute(EditCommand::UpdateChart {
                    section: chart_ref.section,
                    paragraph: chart_ref.paragraph,
                    control_index: chart_ref.control,
                    title: None,
                    categories: Some(categories),
                    series: Some(new_series),
                })
                .map_err(map_session_command_error)?;
        } else {
            let updated = {
                let doc = self.inner.core_mut().document_mut();
                match chart_by_ref_mut(doc, &chart_ref) {
                    Some(live) => {
                        live.kind = next_kind;
                        live.categories = categories;
                        live.series = new_series;
                        true
                    }
                    None => false,
                }
            };
            if !updated {
                return Ok(invalid("notFound", "chart not found"));
            }
            self.invalidate_layout_extras();
            let _ = self.refresh_estimated_bytes();
        }
        Ok(serde_json::json!({
            "ok": true,
            "chart": index + 1,
            "changedCount": changed_count,
            "wrote": ["nestedCopy"],
            "kind": chart_kind_name(next_kind),
        })
        .to_string())
    }

    /// Inserts a chart at the end of `paragraph` from a JSON specification.
    pub fn insert_chart_json(&mut self, spec_json: &str) -> Result<String, ConsorsOfficeError> {
        let spec: Value = serde_json::from_str(spec_json).map_err(|err| {
            ConsorsOfficeError::InvalidArgument(format!("차트 삽입 요청 형식 오류: {err}"))
        })?;
        let section = spec.get("section").and_then(Value::as_u64).unwrap_or(0) as usize;
        let paragraph = spec.get("paragraph").and_then(Value::as_u64).unwrap_or(0) as usize;
        let title = spec
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or("차트")
            .to_string();
        let kind = match spec
            .get("kind")
            .and_then(Value::as_str)
            .unwrap_or("column")
            .to_ascii_lowercase()
            .as_str()
        {
            "bar" => crate::hwp_engine::rhwp_compat::model::ChartKind::Bar,
            "line" => crate::hwp_engine::rhwp_compat::model::ChartKind::Line,
            "pie" => crate::hwp_engine::rhwp_compat::model::ChartKind::Pie,
            _ => crate::hwp_engine::rhwp_compat::model::ChartKind::Column,
        };
        let categories: Vec<String> = spec
            .get("categories")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(|v| v.as_str().map(ToString::to_string))
                    .collect()
            })
            .unwrap_or_default();
        let mut series = Vec::new();
        if let Some(items) = spec.get("series").and_then(Value::as_array) {
            for item in items {
                let name = item
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("계열 1")
                    .to_string();
                let values: Vec<f64> = item
                    .get("values")
                    .and_then(Value::as_array)
                    .map(|list| {
                        list.iter()
                            .filter_map(|v| match v {
                                Value::Number(n) => n.as_f64(),
                                Value::String(s) => s.trim().parse::<f64>().ok(),
                                _ => None,
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                series.push(crate::hwp_engine::rhwp_compat::model::ChartSeries {
                    name,
                    values,
                    color: None,
                });
            }
        }
        if series.is_empty() {
            return Err(ConsorsOfficeError::InvalidArgument(
                "차트에는 하나 이상의 계열이 필요합니다.".to_string(),
            ));
        }
        let width_mm = spec.get("widthMm").and_then(Value::as_f64).unwrap_or(110.0);
        let height_mm = spec.get("heightMm").and_then(Value::as_f64).unwrap_or(65.0);
        self.inner
            .core_mut()
            .execute(EditCommand::InsertChart {
                section,
                paragraph,
                title,
                kind,
                categories,
                series,
                width_mm,
                height_mm,
            })
            .map_err(map_session_command_error)?;
        Ok(serde_json::json!({ "ok": true }).to_string())
    }

    /// Lists track-change field controls in document order.
    pub fn list_track_changes_json(&self) -> String {
        let mut changes = Vec::new();
        for (section_idx, section) in self.inner.document().sections.iter().enumerate() {
            for (para_idx, para) in section.paragraphs.iter().enumerate() {
                for run in &para.runs {
                    let Some(InlineControl::Field(field)) = &run.control else {
                        continue;
                    };
                    let crate::hwp_engine::rhwp_compat::model::FieldKind::Unknown(tag) =
                        &field.kind
                    else {
                        continue;
                    };
                    if tag != "TRACK_INSERT" && tag != "TRACK_DELETE" {
                        continue;
                    }
                    let id = field
                        .name
                        .strip_prefix("tc:")
                        .and_then(|v| v.parse::<u32>().ok())
                        .unwrap_or(0);
                    changes.push(serde_json::json!({
                        "id": id,
                        "op": if tag == "TRACK_INSERT" { "insert" } else { "delete" },
                        "author": field.command,
                        "text": field.text,
                        "section": section_idx,
                        "paragraph": para_idx,
                    }));
                }
            }
        }
        serde_json::json!({ "ok": true, "changes": changes }).to_string()
    }

    /// Inserts a tracked-change marker field at the end of `paragraph`.
    pub fn insert_track_change(
        &mut self,
        section: usize,
        paragraph: usize,
        id: u32,
        delete: bool,
        author: &str,
        text: &str,
    ) -> Result<String, ConsorsOfficeError> {
        let cmd = serde_json::json!({
            "InsertTrackChange": {
                "section": section,
                "paragraph": paragraph,
                "id": id,
                "op": if delete { "Delete" } else { "Insert" },
                "author": author,
                "text": text,
            }
        });
        self.inner
            .execute_command_json(&cmd.to_string())
            .map_err(map_session_command_error)?;
        Ok(serde_json::json!({ "ok": true }).to_string())
    }

    /// Accepts or rejects tracked changes with the given id (all changes when `id` is `None`).
    pub fn resolve_track_changes(
        &mut self,
        id: Option<u32>,
        accept: bool,
    ) -> Result<(), ConsorsOfficeError> {
        let cmd = if accept {
            serde_json::json!({ "AcceptTrackChange": { "id": id } })
        } else {
            serde_json::json!({ "RejectTrackChange": { "id": id } })
        };
        self.inner
            .execute_command_json(&cmd.to_string())
            .map_err(map_session_command_error)?;
        Ok(())
    }

    /// Inserts a `%xrf` cross-reference field at the caret offset and returns its end offset.
    pub fn insert_cross_reference(
        &mut self,
        section: usize,
        paragraph: usize,
        char_offset: usize,
        target: &str,
        kind: &str,
        display_text: &str,
    ) -> Result<String, ConsorsOfficeError> {
        if target.trim().is_empty() {
            return Err(ConsorsOfficeError::InvalidArgument(
                "상호 참조 대상 이름을 입력해 주세요.".to_string(),
            ));
        }
        // Reuse the interactive filename-field insertion for offset placement and undo capture,
        // then rewrite the inserted field as a `%xrf` cross-reference.
        let inserted = self
            .inner
            .insert_filename_field(section, paragraph, char_offset, false, display_text)
            .map_err(map_session_command_error)?;
        let end = serde_json::from_str::<Value>(&inserted)
            .ok()
            .and_then(|v| v.get("charOffset").and_then(Value::as_u64))
            .unwrap_or(char_offset as u64);
        let doc = self.inner.core_mut().document_mut();
        let mut rewritten = false;
        if let Some(para) = doc
            .sections
            .get_mut(section)
            .and_then(|s| s.paragraphs.get_mut(paragraph))
        {
            for run in para.runs.iter_mut().rev() {
                if let Some(InlineControl::Field(field)) = &mut run.control {
                    if field.name == "%pat" && field.command == "$F" && field.text == display_text {
                        field.kind = crate::hwp_engine::rhwp_compat::model::FieldKind::Unknown(
                            "CROSS_REF".to_string(),
                        );
                        field.name = "%xrf".to_string();
                        field.command = target.to_string();
                        field.instruction = kind.to_string();
                        field.text = display_text.to_string();
                        rewritten = true;
                        break;
                    }
                }
            }
        }
        if !rewritten {
            return Err(ConsorsOfficeError::CorruptedContainer(
                "상호 참조 필드를 기록하지 못했습니다.".to_string(),
            ));
        }
        self.invalidate_layout_extras();
        Ok(serde_json::json!({ "ok": true, "charOffset": end }).to_string())
    }

    /// Builds a bounded O(1) frontend read-cache snapshot (paragraphs, controls, tables, fields,
    /// column defs, page number positions, header/footer metadata, and document outline).
    pub fn build_editor_cache(&self) -> HwpEditorCache {
        let section_count = self.inner.section_count();
        let mut sections = Vec::with_capacity(section_count.min(MAX_CACHE_SECTIONS));
        let mut column_defs = BTreeMap::new();
        let mut page_number_positions = BTreeMap::new();
        let mut header_footers = BTreeMap::new();
        let mut total_paras_cached = 0usize;
        let mut total_text_bytes = 0usize;
        let mut total_tables_cached = 0usize;
        let mut truncated = section_count > MAX_CACHE_SECTIONS;
        let field_collection = collect_field_occurrences(self.inner.document());
        let field_occurrences = &field_collection.occurrences;

        for s in 0..section_count.min(MAX_CACHE_SECTIONS) {
            if let Ok(raw) = self.inner.get_page_number_position_json(s) {
                if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                    page_number_positions.insert(s, val);
                }
            }
            if let Ok(raw) = self.inner.get_header_footer_json(s) {
                if let Ok(mut val) = serde_json::from_str::<Value>(&raw) {
                    enrich_header_footer_json(
                        &mut val,
                        &self.inner,
                        s,
                        field_occurrences,
                        &self.object_props,
                        &mut total_tables_cached,
                        &mut truncated,
                    );
                    header_footers.insert(s, val);
                }
            }
            if let Ok(raw) = self.inner.get_column_def_at(s, 0) {
                if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                    column_defs.insert(format!("{s}:0"), val);
                }
            }
            let p_count = self.inner.paragraph_count(s).unwrap_or(0);
            let mut paragraphs = Vec::new();
            for p in 0..p_count {
                if total_paras_cached >= MAX_CACHE_PARAS || total_text_bytes >= MAX_CACHE_TEXT_BYTES
                {
                    truncated = true;
                    break;
                }
                let raw_len = self.inner.paragraph_length(s, p).unwrap_or(0);
                let text = if raw_len > 0 {
                    self.inner
                        .get_text_range(s, p, 0, raw_len)
                        .unwrap_or_default()
                } else {
                    String::new()
                };
                total_text_bytes = total_text_bytes.saturating_add(text.len());
                if total_text_bytes > MAX_CACHE_TEXT_BYTES {
                    truncated = true;
                }
                let mut controls = self
                    .inner
                    .get_paragraph_controls_json(s, p)
                    .ok()
                    .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
                    .unwrap_or_else(|| Value::Array(Vec::new()));
                enrich_equation_controls(&mut controls, self.inner.document(), s, p);
                enrich_field_controls(
                    &mut controls,
                    self.inner.document(),
                    s,
                    p,
                    field_occurrences,
                );
                enrich_object_controls(
                    &mut controls,
                    &self.inner,
                    s,
                    p,
                    field_occurrences,
                    &self.object_props,
                    &mut total_tables_cached,
                    &mut truncated,
                );
                enrich_note_controls(
                    &mut controls,
                    self.inner.document(),
                    s,
                    p,
                    field_occurrences,
                );
                let para_props = self
                    .inner
                    .get_para_properties_json(s, p)
                    .ok()
                    .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
                    .unwrap_or_else(|| Value::Object(serde_json::Map::new()));
                let mut tables = Vec::new();
                if let Some(arr) = controls.as_array() {
                    let mut table_idx = 0usize;
                    for ctrl in arr {
                        let kind = ctrl.get("kind").and_then(Value::as_str);
                        if kind == Some("col_def") || kind == Some("column_def") {
                            if let Ok(raw) = self.inner.get_column_def_at(s, p) {
                                if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                                    column_defs.insert(format!("{s}:{p}"), val);
                                }
                            }
                        }
                        if kind == Some("table") {
                            if total_tables_cached < MAX_CACHE_TABLES {
                                if let Ok(model_table) =
                                    find_table(self.inner.document(), s, p, table_idx)
                                {
                                    let built = build_cached_table_entries(
                                        &self.inner,
                                        s,
                                        p,
                                        &[],
                                        model_table,
                                        table_idx,
                                        field_occurrences,
                                        &self.object_props,
                                        &mut total_tables_cached,
                                        &mut truncated,
                                        0,
                                    );
                                    tables.push(HwpCachedTable {
                                        table_index: table_idx,
                                        dims: built.dims,
                                        bboxes: built.bboxes,
                                        cells: built.cells,
                                        treat_as_char: model_table.treat_as_char,
                                        repeat_header: model_table.repeat_header,
                                        page_break: table_page_break_str(model_table.page_break),
                                        page_break_code: table_page_break_code(
                                            model_table.page_break,
                                        ),
                                        cell_spacing: model_table.cell_spacing.raw(),
                                    });
                                } else {
                                    truncated = true;
                                }
                            } else {
                                truncated = true;
                            }
                            table_idx += 1;
                        }
                    }
                }
                paragraphs.push(HwpCachedParagraph {
                    raw_len,
                    text,
                    controls,
                    para_props,
                    tables,
                });
                total_paras_cached += 1;
            }
            sections.push(HwpCachedSection {
                total_paragraphs: p_count,
                paragraphs,
            });
        }

        let fields = self
            .inner
            .field_list_json()
            .ok()
            .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
            .unwrap_or_else(|| Value::Array(Vec::new()));
        let outline = self
            .inner
            .read_document_outline(
                DEFAULT_SNAPSHOT_OUTLINE_MAX_ITEMS,
                DEFAULT_SNAPSHOT_OUTLINE_MAX_BYTES,
            )
            .ok()
            .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
            .unwrap_or_else(|| Value::Array(Vec::new()));

        HwpEditorCache {
            sections,
            fields,
            column_defs,
            page_number_positions,
            header_footers,
            outline,
            truncated,
        }
    }

    /// Builds a coalesced [`HwpEditTurnDelta`] after a mutation.
    pub fn build_edit_turn_delta(
        &mut self,
        result: Option<Value>,
        include_dirty_pages_max: usize,
        caret_query: Option<HwpCaretQuery>,
        include_cache_sync: bool,
    ) -> HwpEditTurnDelta {
        self.sync_memo_anchors();
        let inner_pages = self.inner.page_count();
        let extras = self.layout_extras().ok();
        let page_count = extras
            .as_ref()
            .map(|extras| extras.note_layout.display_page_count(inner_pages))
            .unwrap_or(inner_pages);
        let mut dirty_pages: Vec<usize> = Vec::new();
        if let Some(extras) = extras.as_ref() {
            if extras.note_layout.has_typesetting() {
                for (page_idx, plan) in extras.note_layout.plans.iter().enumerate() {
                    if plan.is_some() && page_idx < page_count {
                        dirty_pages.push(page_idx);
                    }
                }
                for offset in 0..extras.note_layout.virtual_pages.len() {
                    dirty_pages.push(inner_pages + offset);
                }
            }
        }
        for page_idx in self.inner.dirty_pages() {
            if !dirty_pages.contains(&page_idx) {
                dirty_pages.push(page_idx);
            }
        }
        dirty_pages.sort_unstable();
        dirty_pages.dedup();
        let (dirty_layer_trees, dirty_control_layouts) = if include_dirty_pages_max > 0 {
            let cap = include_dirty_pages_max
                .min(MAX_HWP_SESSION_DELTA_TREES.min(MAX_HWP_SESSION_INITIAL_TREES));
            let mut map = BTreeMap::new();
            let mut layouts = BTreeMap::new();
            let pages_to_fetch: Vec<usize> = if dirty_pages.is_empty() && page_count > 0 {
                (0..page_count.min(cap)).collect()
            } else {
                dirty_pages.iter().copied().take(cap).collect()
            };
            for page_idx in pages_to_fetch {
                if let Ok((val, controls)) = self.build_page_layout(page_idx) {
                    layouts.insert(page_idx, controls);
                    map.insert(page_idx, val);
                }
            }
            (Some(map), Some(layouts))
        } else {
            (None, None)
        };
        let caret_rect = caret_query.and_then(|q| {
            self.inner
                .get_caret_rect_json(q.section, q.para, q.offset)
                .ok()
                .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
                .or_else(|| {
                    self.inner
                        .caret_geometry_json(q.section, q.para, q.offset)
                        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
                })
        });
        let page_infos = if include_cache_sync {
            let mut infos = Vec::with_capacity(page_count);
            for page_idx in 0..page_count {
                let fallback_size = extras
                    .as_ref()
                    .and_then(|extras| {
                        (page_idx >= inner_pages)
                            .then(|| extras.note_layout.virtual_pages.get(page_idx - inner_pages))
                    })
                    .flatten()
                    .map(|v| (v.width_px, v.height_px))
                    .unwrap_or((DEFAULT_PAGE_WIDTH_PX, DEFAULT_PAGE_HEIGHT_PX));
                let (width, height) = dirty_layer_trees
                    .as_ref()
                    .and_then(|m| m.get(&page_idx))
                    .map(|v| {
                        (
                            v.get("widthPx")
                                .or_else(|| v.get("width_px"))
                                .and_then(Value::as_f64)
                                .unwrap_or(fallback_size.0),
                            v.get("heightPx")
                                .or_else(|| v.get("height_px"))
                                .and_then(Value::as_f64)
                                .unwrap_or(fallback_size.1),
                        )
                    })
                    .unwrap_or(fallback_size);
                infos.push(HwpPageInfo {
                    page_index: page_idx,
                    page_number: page_idx + 1,
                    width,
                    height,
                    section_index: 0,
                });
            }
            Some(infos)
        } else {
            None
        };
        let editor_cache = include_cache_sync.then(|| self.build_editor_cache());
        let protection = self.save_protection();
        HwpEditTurnDelta {
            ok: true,
            result,
            revision: self.inner.revision(),
            page_count,
            section_count: self.inner.section_count(),
            dirty_pages,
            can_undo: self.inner.can_undo(),
            can_redo: self.inner.can_redo(),
            is_distribution: self.inner.is_distribution(),
            is_password_protected: protection.is_password_protected,
            source_format: self.inner.source_format(),
            dirty_layer_trees,
            dirty_control_layouts,
            charts: include_cache_sync.then(|| self.list_chart_refs()),
            para_counts: self.para_counts(),
            caret_rect,
            page_infos,
            editor_cache,
            memos: self.memos_with_pages(),
            memo_shapes: self.memo_shapes.clone(),
            next_memo_id: self.next_memo_id,
        }
    }

    /// Resolves a flat document paragraph index into `(section_index, paragraph_index)`.
    pub fn resolve_flat_paragraph(
        &self,
        flat_index: usize,
    ) -> Result<(usize, usize), ConsorsOfficeError> {
        let mut offset = 0usize;
        for (s_idx, sec) in self.inner.document().sections.iter().enumerate() {
            let len = sec.paragraphs.len();
            if flat_index < offset.saturating_add(len) {
                return Ok((s_idx, flat_index - offset));
            }
            offset = offset.saturating_add(len);
        }
        Err(ConsorsOfficeError::InvalidArgument(format!(
            "문단 인덱스({flat_index})가 문서 범위({offset})를 벗어났습니다."
        )))
    }

    fn verify_generation(&self, expected: Option<u64>) -> Result<u64, ConsorsOfficeError> {
        let current = self.inner.revision();
        if let Some(exp) = expected {
            if exp != current {
                return Err(ConsorsOfficeError::InvalidArgument(format!(
                    "documentGeneration mismatch: expected {exp}, actual {current}"
                )));
            }
        }
        Ok(current)
    }

    /// Cursor-paginated direct paragraph read directly from `EditorSession`, bypassing the
    /// 512-paragraph `build_editor_cache()` cap under strict Fail-Closed per-page bounds.
    pub fn read_paragraph_range_cursor(
        &self,
        req: &HwpParagraphCursorRequest,
    ) -> Result<HwpParagraphCursorPage, ConsorsOfficeError> {
        let rev = self.verify_generation(req.expected_document_generation)?;
        if req.count == 0 {
            return Err(ConsorsOfficeError::InvalidArgument(
                "count는 1 이상이어야 합니다.".to_string(),
            ));
        }
        if req.count > MAX_DIRECT_READ_PARAGRAPHS {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "한 번에 읽을 수 있는 문단 수는 최대 {MAX_DIRECT_READ_PARAGRAPHS}개입니다."
            )));
        }
        if req.max_bytes == 0 {
            return Err(ConsorsOfficeError::InvalidArgument(
                "maxBytes는 1 이상이어야 합니다.".to_string(),
            ));
        }
        if req.max_bytes > MAX_DIRECT_READ_BYTES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "한 번에 읽을 수 있는 문단 바이트는 최대 {MAX_DIRECT_READ_BYTES}바이트입니다."
            )));
        }

        let start_index = match req.cursor.as_deref() {
            Some(token) => decode_cursor(token, rev)?,
            None => req.start_index.unwrap_or(0),
        };

        let doc = self.inner.document();
        let total_paragraphs: usize = doc
            .sections
            .iter()
            .map(|s| s.paragraphs.len())
            .fold(0usize, usize::saturating_add);
        if start_index > total_paragraphs {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "startIndex({start_index})가 전체 문단 수({total_paragraphs})를 초과했습니다."
            )));
        }

        let end_exclusive = total_paragraphs.min(start_index.saturating_add(req.count));
        let mut paragraphs = Vec::with_capacity(end_exclusive.saturating_sub(start_index));
        let mut used_bytes = 0usize;
        let mut truncated_by_bytes = false;

        let mut section_offset = 0usize;
        'sections: for (s_idx, sec) in doc.sections.iter().enumerate() {
            let sec_len = sec.paragraphs.len();
            let sec_end = section_offset.saturating_add(sec_len);
            if sec_end <= start_index {
                section_offset = sec_end;
                continue;
            }
            if section_offset >= end_exclusive {
                break;
            }
            let local_start = start_index.saturating_sub(section_offset);
            let local_end = end_exclusive.saturating_sub(section_offset).min(sec_len);
            for (local_p, para) in sec.paragraphs[local_start..local_end].iter().enumerate() {
                let p_idx = local_start + local_p;
                let flat_idx = section_offset + p_idx;
                let remain = req.max_bytes.saturating_sub(used_bytes);
                if remain == 0 {
                    truncated_by_bytes = true;
                    break 'sections;
                }
                let cleaned =
                    clean_plain_text_clipped(&para.plain_text(), MAX_DIRECT_READ_PARA_CHARS);
                let (clipped, was_clipped) = truncate_utf8_bytes(&cleaned, remain);
                used_bytes = used_bytes.saturating_add(clipped.len());
                let (has_controls, tables) = summarize_paragraph_controls(para);
                paragraphs.push(HwpDirectParagraphEntry {
                    index: flat_idx,
                    section: s_idx,
                    paragraph: p_idx,
                    text: clipped.to_string(),
                    has_controls,
                    tables,
                });
                if was_clipped {
                    truncated_by_bytes = true;
                    break 'sections;
                }
            }
            section_offset = sec_end;
        }

        let next_idx = paragraphs
            .last()
            .map_or(start_index, |entry| entry.index.saturating_add(1));
        let has_more = next_idx < total_paragraphs;
        let next_start_index = has_more.then_some(next_idx);
        let next_cursor = next_start_index.map(|idx| encode_cursor(rev, idx));

        Ok(HwpParagraphCursorPage {
            document_generation: rev,
            page_count: self.inner.page_count(),
            total_paragraphs,
            start_index,
            next_start_index,
            next_cursor,
            has_more,
            truncated_by_bytes,
            paragraphs,
        })
    }

    fn commit_direct_mutation(&mut self) -> Result<(), ConsorsOfficeError> {
        self.inner
            .core_mut()
            .execute(EditCommand::RecalculateTables)
            .map_err(map_session_command_error)?;
        let _ = self.refresh_estimated_bytes();
        Ok(())
    }

    fn paragraph_mut(
        &mut self,
        section: usize,
        para: usize,
    ) -> Result<&mut Paragraph, ConsorsOfficeError> {
        self.inner
            .core_mut()
            .document_mut()
            .sections
            .get_mut(section)
            .ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(format!(
                    "구역 인덱스({section})가 문서 범위를 벗어났습니다."
                ))
            })?
            .paragraphs
            .get_mut(para)
            .ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(format!(
                    "문단 인덱스({para})가 구역 {section} 범위를 벗어났습니다."
                ))
            })
    }

    fn located_paragraph_mut(
        &mut self,
        located: &LocatedField,
    ) -> Result<&mut Paragraph, ConsorsOfficeError> {
        if located.path.is_empty() {
            self.paragraph_mut(located.section, located.para)
        } else {
            let doc = self.inner.core_mut().document_mut();
            paragraph_at_cell_path_mut(doc, located.section, located.para, &located.path)
        }
    }

    /// Inserts a ClickHere field at a visible character offset and packs its metadata for round-trip.
    #[allow(
        clippy::too_many_arguments,
        reason = "mirrors the insertClickHere IPC fields"
    )]
    pub fn insert_click_here_field(
        &mut self,
        section: usize,
        para: usize,
        char_offset: usize,
        guide: &str,
        memo: &str,
        name: &str,
        editable: bool,
    ) -> Result<HwpFieldEditResult, ConsorsOfficeError> {
        validate_field_text("안내문", guide, MAX_CLICK_HERE_GUIDE_CHARS, false)?;
        validate_field_text("메모", memo, MAX_CLICK_HERE_MEMO_CHARS, true)?;
        validate_field_text("필드 이름", name, MAX_CLICK_HERE_NAME_CHARS, false)?;
        let field_id =
            count_fields_before_offset(self.inner.document(), section, para, &[], char_offset) + 1;
        let packed = pack_clickhere_command(name, guide, memo, editable);
        let field = FieldControl {
            kind: FieldKind::ClickHere,
            name: packed.clone(),
            command: packed,
            instruction: guide.to_string(),
            text: guide.to_string(),
        };
        let paragraph = self.paragraph_mut(section, para)?;
        insert_control_at_visible_offset(paragraph, char_offset, InlineControl::Field(field))?;
        paragraph.line_segs.clear();
        self.commit_direct_mutation()?;
        Ok(HwpFieldEditResult {
            ok: true,
            para_idx: para,
            field_id,
            char_offset: char_offset.saturating_add(guide.chars().count()),
        })
    }

    /// Updates a ClickHere field's guide, memo, name and editable flag by document-order id.
    pub fn update_click_here_field(
        &mut self,
        field_id: u64,
        guide: &str,
        memo: &str,
        name: &str,
        editable: bool,
    ) -> Result<HwpClickHereProps, ConsorsOfficeError> {
        validate_field_text("안내문", guide, MAX_CLICK_HERE_GUIDE_CHARS, false)?;
        validate_field_text("메모", memo, MAX_CLICK_HERE_MEMO_CHARS, true)?;
        validate_field_text("필드 이름", name, MAX_CLICK_HERE_NAME_CHARS, false)?;
        let located = locate_field_by_id(self.inner.document(), field_id)?;
        let paragraph = self.located_paragraph_mut(&located)?;
        let run = paragraph.runs.get_mut(located.run_index).ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument("필드 위치를 찾을 수 없습니다.".to_string())
        })?;
        let Some(InlineControl::Field(field)) = run.control.as_mut() else {
            return Err(ConsorsOfficeError::InvalidArgument(
                "선택한 컨트롤은 필드가 아닙니다.".to_string(),
            ));
        };
        if field.kind != FieldKind::ClickHere {
            return Err(ConsorsOfficeError::InvalidArgument(
                "누름틀 필드만 고칠 수 있습니다.".to_string(),
            ));
        }
        let (_, old_guide, _, _) = clickhere_meta(field);
        let was_guide = is_unmodified_clickhere_text(field, &old_guide);
        let packed = pack_clickhere_command(name, guide, memo, editable);
        field.name = packed.clone();
        field.command = packed;
        field.instruction = guide.to_string();
        if was_guide {
            field.text = guide.to_string();
        }
        paragraph.line_segs.clear();
        self.commit_direct_mutation()?;
        Ok(HwpClickHereProps {
            guide: guide.to_string(),
            memo: memo.to_string(),
            name: name.to_string(),
            editable,
        })
    }

    /// Removes a ClickHere field by document-order id.
    pub fn remove_field_by_id(&mut self, field_id: u64) -> Result<(), ConsorsOfficeError> {
        let located = locate_field_by_id(self.inner.document(), field_id)?;
        {
            let paragraph = self.located_paragraph_mut(&located)?;
            let Some(run) = paragraph.runs.get(located.run_index) else {
                return Err(ConsorsOfficeError::InvalidArgument(
                    "필드 위치를 찾을 수 없습니다.".to_string(),
                ));
            };
            let Some(InlineControl::Field(field)) = &run.control else {
                return Err(ConsorsOfficeError::InvalidArgument(
                    "선택한 컨트롤은 필드가 아닙니다.".to_string(),
                ));
            };
            if field.kind != FieldKind::ClickHere {
                return Err(ConsorsOfficeError::InvalidArgument(
                    "누름틀 필드만 지울 수 있습니다.".to_string(),
                ));
            }
            paragraph.runs.remove(located.run_index);
            paragraph.line_segs.clear();
        }
        self.commit_direct_mutation()
    }

    /// Removes the ClickHere field covering a visible character offset in `(section, para)`.
    pub fn remove_field_at_offset(
        &mut self,
        section: usize,
        para: usize,
        char_offset: usize,
    ) -> Result<(), ConsorsOfficeError> {
        let run_index = {
            let doc = self.inner.document();
            let paragraph = doc
                .sections
                .get(section)
                .and_then(|s| s.paragraphs.get(para))
                .ok_or_else(|| {
                    ConsorsOfficeError::InvalidArgument("문단 위치를 찾을 수 없습니다.".to_string())
                })?;
            let mut cursor = 0usize;
            let mut found = None;
            for (idx, run) in paragraph.runs.iter().enumerate() {
                let len = plain_run_len(run);
                if let Some(InlineControl::Field(field)) = &run.control {
                    let matches = if len == 0 {
                        char_offset == cursor
                    } else {
                        char_offset >= cursor && char_offset <= cursor + len
                    };
                    if matches && field.kind == FieldKind::ClickHere {
                        found = Some(idx);
                        break;
                    }
                }
                cursor += len;
            }
            found
        };
        let Some(run_index) = run_index else {
            return Err(ConsorsOfficeError::InvalidArgument(
                "그 위치에 누름틀 필드가 없습니다.".to_string(),
            ));
        };
        {
            let paragraph = self.paragraph_mut(section, para)?;
            if run_index >= paragraph.runs.len() {
                return Err(ConsorsOfficeError::InvalidArgument(
                    "누름틀 위치를 찾을 수 없습니다.".to_string(),
                ));
            }
            paragraph.runs.remove(run_index);
            paragraph.line_segs.clear();
        }
        self.commit_direct_mutation()
    }

    /// Replaces the visible range `[start, end)` with a native hyperlink field.
    pub fn insert_hyperlink_field(
        &mut self,
        section: usize,
        para: usize,
        start: usize,
        end: usize,
        uri: &str,
    ) -> Result<HwpFieldEditResult, ConsorsOfficeError> {
        self.insert_hyperlink_field_at(section, para, start, end, uri, &[])
    }

    /// Replaces the visible range `[start, end)` inside the addressed table cell paragraph
    /// with a native hyperlink field. An empty `cell_path` addresses the body paragraph.
    pub fn insert_hyperlink_field_at(
        &mut self,
        section: usize,
        para: usize,
        start: usize,
        end: usize,
        uri: &str,
        cell_path: &[HwpCellPathStep],
    ) -> Result<HwpFieldEditResult, ConsorsOfficeError> {
        let uri = uri.trim();
        validate_field_text("연결 주소", uri, MAX_HYPERLINK_URI_CHARS, false)?;
        if uri.is_empty() {
            return Err(ConsorsOfficeError::InvalidArgument(
                "연결 주소를 입력해 주세요.".to_string(),
            ));
        }
        let display_text = {
            let doc = self.inner.document();
            let paragraph = paragraph_at_cell_path(doc, section, para, cell_path)?;
            let full: Vec<char> = paragraph.plain_text().chars().collect();
            if start > end || end > full.len() {
                return Err(ConsorsOfficeError::InvalidArgument(format!(
                    "선택 구간({start}..{end})이 문단 길이({})를 벗어났습니다.",
                    full.len()
                )));
            }
            full[start..end].iter().collect::<String>()
        };
        let field_id =
            count_fields_before_offset(self.inner.document(), section, para, cell_path, start) + 1;
        let field = FieldControl {
            kind: FieldKind::Hyperlink,
            name: uri.to_string(),
            command: uri.to_string(),
            instruction: String::new(),
            text: display_text,
        };
        {
            let doc = self.inner.core_mut().document_mut();
            let paragraph = paragraph_at_cell_path_mut(doc, section, para, cell_path)?;
            replace_range_with_control(paragraph, start, end, InlineControl::Field(field))?;
            paragraph.line_segs.clear();
        }
        self.commit_direct_mutation()?;
        Ok(HwpFieldEditResult {
            ok: true,
            para_idx: para,
            field_id,
            char_offset: start,
        })
    }

    /// Updates a hyperlink field address and/or display text by document-order id.
    pub fn update_hyperlink_field(
        &mut self,
        field_id: u64,
        uri: Option<&str>,
        text: Option<&str>,
    ) -> Result<(), ConsorsOfficeError> {
        if let Some(uri) = uri {
            let uri = uri.trim();
            validate_field_text("연결 주소", uri, MAX_HYPERLINK_URI_CHARS, false)?;
            if uri.is_empty() {
                return Err(ConsorsOfficeError::InvalidArgument(
                    "연결 주소를 입력해 주세요.".to_string(),
                ));
            }
        }
        if let Some(text) = text {
            validate_field_text("표시할 글자", text, 8000, false)?;
        }
        let located = locate_field_by_id(self.inner.document(), field_id)?;
        let paragraph = self.located_paragraph_mut(&located)?;
        let run = paragraph.runs.get_mut(located.run_index).ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument("하이퍼링크 위치를 찾을 수 없습니다.".to_string())
        })?;
        let Some(InlineControl::Field(field)) = run.control.as_mut() else {
            return Err(ConsorsOfficeError::InvalidArgument(
                "선택한 컨트롤은 필드가 아닙니다.".to_string(),
            ));
        };
        if field.kind != FieldKind::Hyperlink {
            return Err(ConsorsOfficeError::InvalidArgument(
                "하이퍼링크 필드만 고칠 수 있습니다.".to_string(),
            ));
        }
        if let Some(uri) = uri {
            let uri = uri.trim().to_string();
            field.name = uri.clone();
            field.command = uri;
        }
        if let Some(text) = text {
            field.text = text.to_string();
        }
        paragraph.line_segs.clear();
        self.commit_direct_mutation()
    }

    /// Removes a hyperlink field by id, optionally keeping its display text as plain text.
    pub fn remove_hyperlink_field(
        &mut self,
        field_id: u64,
        keep_text: bool,
    ) -> Result<(), ConsorsOfficeError> {
        let located = locate_field_by_id(self.inner.document(), field_id)?;
        {
            let paragraph = self.located_paragraph_mut(&located)?;
            let Some(run) = paragraph.runs.get(located.run_index) else {
                return Err(ConsorsOfficeError::InvalidArgument(
                    "하이퍼링크 위치를 찾을 수 없습니다.".to_string(),
                ));
            };
            let Some(InlineControl::Field(field)) = &run.control else {
                return Err(ConsorsOfficeError::InvalidArgument(
                    "선택한 컨트롤은 필드가 아닙니다.".to_string(),
                ));
            };
            if field.kind != FieldKind::Hyperlink {
                return Err(ConsorsOfficeError::InvalidArgument(
                    "하이퍼링크 필드만 지울 수 있습니다.".to_string(),
                ));
            }
            let text = field.text.clone();
            let char_shape_id = run.char_shape_id;
            paragraph.runs.remove(located.run_index);
            if keep_text && !text.is_empty() {
                paragraph.runs.insert(
                    located.run_index,
                    Run {
                        char_shape_id,
                        text,
                        control: None,
                    },
                );
            }
            paragraph.line_segs.clear();
        }
        self.commit_direct_mutation()
    }

    /// Returns the native properties of the `ci`-th picture or EMF control in `(section, para)`.
    pub fn get_picture_properties(
        &self,
        section: usize,
        para: usize,
        ci: usize,
    ) -> Result<Value, ConsorsOfficeError> {
        let doc = self.inner.document();
        let paragraph = doc
            .sections
            .get(section)
            .and_then(|s| s.paragraphs.get(para))
            .ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument("그림 위치를 찾을 수 없습니다.".to_string())
            })?;
        let control = nth_picture_control(paragraph, ci).ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(format!("그림 컨트롤({ci})을 찾을 수 없습니다."))
        })?;
        let ext = lookup_object_ext(&self.object_props, doc, section, para, "picture", ci);
        picture_props_for_control(control, ext).ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(format!("그림 컨트롤({ci})을 찾을 수 없습니다."))
        })
    }

    /// Applies a partial picture property patch and returns the updated properties.
    pub fn set_picture_properties(
        &mut self,
        section: usize,
        para: usize,
        ci: usize,
        patch: &Value,
    ) -> Result<Value, ConsorsOfficeError> {
        let (key, target_is_emf) = {
            let doc = self.inner.document();
            let paragraph = doc
                .sections
                .get(section)
                .and_then(|s| s.paragraphs.get(para))
                .ok_or_else(|| {
                    ConsorsOfficeError::InvalidArgument("그림 위치를 찾을 수 없습니다.".to_string())
                })?;
            let control = nth_picture_control(paragraph, ci).ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(format!(
                    "그림 컨트롤({ci})을 찾을 수 없습니다."
                ))
            })?;
            let key = stable_object_key(doc, section, para, "picture", ci).ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(format!(
                    "그림 컨트롤({ci})을 찾을 수 없습니다."
                ))
            })?;
            (key, matches!(control, InlineControl::Emf(_)))
        };
        let mut ext = object_ext_entry(self.object_props.get(&key));
        let allowed = picture_ext_keys(target_is_emf);
        merge_ext_patch(&mut ext, patch, &allowed)?;
        if target_is_emf {
            ensure_emf_compat_defaults(&mut ext);
        }
        {
            let paragraph = self.paragraph_mut(section, para)?;
            let control = nth_picture_control_mut(paragraph, ci).ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(format!(
                    "그림 컨트롤({ci})을 찾을 수 없습니다."
                ))
            })?;
            apply_picture_control_patch(control, patch)?;
            paragraph.line_segs.clear();
        }
        store_object_ext(&mut self.object_props, &key, ext);
        self.commit_direct_mutation()?;
        self.get_picture_properties(section, para, ci)
    }

    /// Returns the native properties of the `ci`-th shape or text box control.
    pub fn get_shape_properties(
        &self,
        section: usize,
        para: usize,
        ci: usize,
    ) -> Result<Value, ConsorsOfficeError> {
        let doc = self.inner.document();
        let paragraph = doc
            .sections
            .get(section)
            .and_then(|s| s.paragraphs.get(para))
            .ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument("도형 위치를 찾을 수 없습니다.".to_string())
            })?;
        let (kind, ordinal) = shape_target(paragraph, ci).ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(format!("도형 컨트롤({ci})을 찾을 수 없습니다."))
        })?;
        let control = nth_shape_control(paragraph, kind, ordinal).ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(format!("도형 컨트롤({ci})을 찾을 수 없습니다."))
        })?;
        let key = stable_object_key(doc, section, para, kind, ordinal);
        let ext = key.as_deref().and_then(|k| self.object_props.get(k));
        shape_props_for_control(control, ext).ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(format!("도형 컨트롤({ci})을 찾을 수 없습니다."))
        })
    }

    /// Applies a partial shape/text box property patch and returns the updated properties.
    pub fn set_shape_properties(
        &mut self,
        section: usize,
        para: usize,
        ci: usize,
        patch: &Value,
    ) -> Result<Value, ConsorsOfficeError> {
        let (key, kind, ordinal) = {
            let doc = self.inner.document();
            let paragraph = doc
                .sections
                .get(section)
                .and_then(|s| s.paragraphs.get(para))
                .ok_or_else(|| {
                    ConsorsOfficeError::InvalidArgument("도형 위치를 찾을 수 없습니다.".to_string())
                })?;
            let (kind, ordinal) = shape_target(paragraph, ci).ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(format!(
                    "도형 컨트롤({ci})을 찾을 수 없습니다."
                ))
            })?;
            if nth_shape_control(paragraph, kind, ordinal).is_none() {
                return Err(ConsorsOfficeError::InvalidArgument(format!(
                    "도형 컨트롤({ci})을 찾을 수 없습니다."
                )));
            }
            let key = stable_object_key(doc, section, para, kind, ordinal).ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(format!(
                    "도형 컨트롤({ci})을 찾을 수 없습니다."
                ))
            })?;
            (key, kind, ordinal)
        };
        let mut ext = object_ext_entry(self.object_props.get(&key));
        merge_ext_patch(&mut ext, patch, SHAPE_EXT_KEYS)?;
        {
            let paragraph = self.paragraph_mut(section, para)?;
            let control = nth_shape_control_mut(paragraph, kind, ordinal).ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(format!(
                    "도형 컨트롤({ci})을 찾을 수 없습니다."
                ))
            })?;
            apply_shape_control_patch(control, patch)?;
            paragraph.line_segs.clear();
        }
        let new_key = if kind == "textbox" {
            stable_object_key(self.inner.document(), section, para, kind, ordinal)
                .unwrap_or_else(|| key.clone())
        } else {
            key.clone()
        };
        if new_key != key {
            self.object_props.remove(&key);
        }
        store_object_ext(&mut self.object_props, &new_key, ext);
        self.commit_direct_mutation()?;
        self.get_shape_properties(section, para, ci)
    }

    /// Returns picture properties for a control nested inside a table cell or text box.
    pub fn get_cell_picture_properties(
        &self,
        section: usize,
        para: usize,
        cell_path: &[HwpCellPathStep],
        ci: usize,
    ) -> Result<Value, ConsorsOfficeError> {
        let doc = self.inner.document();
        let paragraph = resolve_cell_path(doc, section, para, cell_path)?;
        let control = nth_picture_control(paragraph, ci).ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(format!("그림 컨트롤({ci})을 찾을 수 없습니다."))
        })?;
        let key = nested_cell_object_key(doc, section, paragraph, "picture", ci);
        let ext = key.as_deref().and_then(|k| self.object_props.get(k));
        picture_props_for_control(control, ext).ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(format!("그림 컨트롤({ci})을 찾을 수 없습니다."))
        })
    }

    /// Applies a partial picture property patch to a nested cell/text-box control.
    pub fn set_cell_picture_properties(
        &mut self,
        section: usize,
        para: usize,
        cell_path: &[HwpCellPathStep],
        ci: usize,
        patch: &Value,
    ) -> Result<Value, ConsorsOfficeError> {
        let (key, target_is_emf) = {
            let doc = self.inner.document();
            let paragraph = resolve_cell_path(doc, section, para, cell_path)?;
            let control = nth_picture_control(paragraph, ci).ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(format!(
                    "그림 컨트롤({ci})을 찾을 수 없습니다."
                ))
            })?;
            let key = nested_cell_object_key(doc, section, paragraph, "picture", ci).ok_or_else(
                || {
                    ConsorsOfficeError::InvalidArgument(format!(
                        "그림 컨트롤({ci})을 찾을 수 없습니다."
                    ))
                },
            )?;
            (key, matches!(control, InlineControl::Emf(_)))
        };
        let mut ext = object_ext_entry(self.object_props.get(&key));
        let allowed = picture_ext_keys(target_is_emf);
        merge_ext_patch(&mut ext, patch, &allowed)?;
        if target_is_emf {
            ensure_emf_compat_defaults(&mut ext);
        }
        {
            let doc = self.inner.core_mut().document_mut();
            let paragraph = resolve_cell_path_mut(doc, section, para, cell_path)?;
            let control = nth_picture_control_mut(paragraph, ci).ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(format!(
                    "그림 컨트롤({ci})을 찾을 수 없습니다."
                ))
            })?;
            apply_picture_control_patch(control, patch)?;
            paragraph.line_segs.clear();
        }
        store_object_ext(&mut self.object_props, &key, ext);
        self.commit_direct_mutation()?;
        self.get_cell_picture_properties(section, para, cell_path, ci)
    }

    /// Returns shape/text-box properties for a control nested inside a table cell or text box.
    pub fn get_cell_shape_properties(
        &self,
        section: usize,
        para: usize,
        cell_path: &[HwpCellPathStep],
        ci: usize,
    ) -> Result<Value, ConsorsOfficeError> {
        let doc = self.inner.document();
        let paragraph = resolve_cell_path(doc, section, para, cell_path)?;
        let (kind, ordinal) = shape_target(paragraph, ci).ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(format!("도형 컨트롤({ci})을 찾을 수 없습니다."))
        })?;
        let control = nth_shape_control(paragraph, kind, ordinal).ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(format!("도형 컨트롤({ci})을 찾을 수 없습니다."))
        })?;
        let key = nested_cell_object_key(doc, section, paragraph, kind, ordinal);
        let ext = key.as_deref().and_then(|k| self.object_props.get(k));
        shape_props_for_control(control, ext).ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(format!("도형 컨트롤({ci})을 찾을 수 없습니다."))
        })
    }

    /// Applies a partial shape/text-box property patch to a nested cell/text-box control.
    pub fn set_cell_shape_properties(
        &mut self,
        section: usize,
        para: usize,
        cell_path: &[HwpCellPathStep],
        ci: usize,
        patch: &Value,
    ) -> Result<Value, ConsorsOfficeError> {
        let (key, kind, ordinal) = {
            let doc = self.inner.document();
            let paragraph = resolve_cell_path(doc, section, para, cell_path)?;
            let (kind, ordinal) = shape_target(paragraph, ci).ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(format!(
                    "도형 컨트롤({ci})을 찾을 수 없습니다."
                ))
            })?;
            if nth_shape_control(paragraph, kind, ordinal).is_none() {
                return Err(ConsorsOfficeError::InvalidArgument(format!(
                    "도형 컨트롤({ci})을 찾을 수 없습니다."
                )));
            }
            let key = nested_cell_object_key(doc, section, paragraph, kind, ordinal).ok_or_else(
                || {
                    ConsorsOfficeError::InvalidArgument(format!(
                        "도형 컨트롤({ci})을 찾을 수 없습니다."
                    ))
                },
            )?;
            (key, kind, ordinal)
        };
        let mut ext = object_ext_entry(self.object_props.get(&key));
        merge_ext_patch(&mut ext, patch, SHAPE_EXT_KEYS)?;
        {
            let doc = self.inner.core_mut().document_mut();
            let paragraph = resolve_cell_path_mut(doc, section, para, cell_path)?;
            let control = nth_shape_control_mut(paragraph, kind, ordinal).ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(format!(
                    "도형 컨트롤({ci})을 찾을 수 없습니다."
                ))
            })?;
            apply_shape_control_patch(control, patch)?;
            paragraph.line_segs.clear();
        }
        let new_key = if kind == "textbox" {
            let doc = self.inner.document();
            resolve_cell_path(doc, section, para, cell_path)
                .ok()
                .and_then(|paragraph| {
                    nested_cell_object_key(doc, section, paragraph, kind, ordinal)
                })
                .unwrap_or_else(|| key.clone())
        } else {
            key.clone()
        };
        if new_key != key {
            self.object_props.remove(&key);
        }
        store_object_ext(&mut self.object_props, &new_key, ext);
        self.commit_direct_mutation()?;
        self.get_cell_shape_properties(section, para, cell_path, ci)
    }

    /// Returns picture properties for a header/footer paragraph control.
    pub fn get_header_footer_picture_properties(
        &self,
        section: usize,
        kind: HeaderFooterKind,
        definition_index: usize,
        para: usize,
        ci: usize,
    ) -> Result<Value, ConsorsOfficeError> {
        let doc = self.inner.document();
        let paragraph =
            resolve_header_footer_paragraph(doc, section, kind, definition_index, para)?;
        let control = nth_picture_control(paragraph, ci).ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(format!("그림 컨트롤({ci})을 찾을 수 없습니다."))
        })?;
        let key = nested_header_footer_object_key(doc, section, paragraph, "picture", ci);
        let ext = key.as_deref().and_then(|k| self.object_props.get(k));
        picture_props_for_control(control, ext).ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(format!("그림 컨트롤({ci})을 찾을 수 없습니다."))
        })
    }

    /// Applies a partial picture property patch to a header/footer paragraph control.
    pub fn set_header_footer_picture_properties(
        &mut self,
        section: usize,
        kind: HeaderFooterKind,
        definition_index: usize,
        para: usize,
        ci: usize,
        patch: &Value,
    ) -> Result<Value, ConsorsOfficeError> {
        let (key, target_is_emf) = {
            let doc = self.inner.document();
            let paragraph =
                resolve_header_footer_paragraph(doc, section, kind, definition_index, para)?;
            let control = nth_picture_control(paragraph, ci).ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(format!(
                    "그림 컨트롤({ci})을 찾을 수 없습니다."
                ))
            })?;
            let key = nested_header_footer_object_key(doc, section, paragraph, "picture", ci)
                .ok_or_else(|| {
                    ConsorsOfficeError::InvalidArgument(format!(
                        "그림 컨트롤({ci})을 찾을 수 없습니다."
                    ))
                })?;
            (key, matches!(control, InlineControl::Emf(_)))
        };
        let mut ext = object_ext_entry(self.object_props.get(&key));
        let allowed = picture_ext_keys(target_is_emf);
        merge_ext_patch(&mut ext, patch, &allowed)?;
        if target_is_emf {
            ensure_emf_compat_defaults(&mut ext);
        }
        {
            let doc = self.inner.core_mut().document_mut();
            let paragraph =
                resolve_header_footer_paragraph_mut(doc, section, kind, definition_index, para)?;
            let control = nth_picture_control_mut(paragraph, ci).ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(format!(
                    "그림 컨트롤({ci})을 찾을 수 없습니다."
                ))
            })?;
            apply_picture_control_patch(control, patch)?;
            paragraph.line_segs.clear();
        }
        store_object_ext(&mut self.object_props, &key, ext);
        self.commit_direct_mutation()?;
        self.get_header_footer_picture_properties(section, kind, definition_index, para, ci)
    }

    /// Returns shape/text-box properties for a header/footer paragraph control.
    pub fn get_header_footer_shape_properties(
        &self,
        section: usize,
        kind: HeaderFooterKind,
        definition_index: usize,
        para: usize,
        ci: usize,
    ) -> Result<Value, ConsorsOfficeError> {
        let doc = self.inner.document();
        let paragraph =
            resolve_header_footer_paragraph(doc, section, kind, definition_index, para)?;
        let (obj_kind, ordinal) = shape_target(paragraph, ci).ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(format!("도형 컨트롤({ci})을 찾을 수 없습니다."))
        })?;
        let control = nth_shape_control(paragraph, obj_kind, ordinal).ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(format!("도형 컨트롤({ci})을 찾을 수 없습니다."))
        })?;
        let key = nested_header_footer_object_key(doc, section, paragraph, obj_kind, ordinal);
        let ext = key.as_deref().and_then(|k| self.object_props.get(k));
        shape_props_for_control(control, ext).ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(format!("도형 컨트롤({ci})을 찾을 수 없습니다."))
        })
    }

    /// Applies a partial shape/text-box property patch to a header/footer paragraph control.
    pub fn set_header_footer_shape_properties(
        &mut self,
        section: usize,
        kind: HeaderFooterKind,
        definition_index: usize,
        para: usize,
        ci: usize,
        patch: &Value,
    ) -> Result<Value, ConsorsOfficeError> {
        let (key, obj_kind, ordinal) = {
            let doc = self.inner.document();
            let paragraph =
                resolve_header_footer_paragraph(doc, section, kind, definition_index, para)?;
            let (obj_kind, ordinal) = shape_target(paragraph, ci).ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(format!(
                    "도형 컨트롤({ci})을 찾을 수 없습니다."
                ))
            })?;
            if nth_shape_control(paragraph, obj_kind, ordinal).is_none() {
                return Err(ConsorsOfficeError::InvalidArgument(format!(
                    "도형 컨트롤({ci})을 찾을 수 없습니다."
                )));
            }
            let key = nested_header_footer_object_key(doc, section, paragraph, obj_kind, ordinal)
                .ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(format!(
                    "도형 컨트롤({ci})을 찾을 수 없습니다."
                ))
            })?;
            (key, obj_kind, ordinal)
        };
        let mut ext = object_ext_entry(self.object_props.get(&key));
        merge_ext_patch(&mut ext, patch, SHAPE_EXT_KEYS)?;
        {
            let doc = self.inner.core_mut().document_mut();
            let paragraph =
                resolve_header_footer_paragraph_mut(doc, section, kind, definition_index, para)?;
            let control = nth_shape_control_mut(paragraph, obj_kind, ordinal).ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(format!(
                    "도형 컨트롤({ci})을 찾을 수 없습니다."
                ))
            })?;
            apply_shape_control_patch(control, patch)?;
            paragraph.line_segs.clear();
        }
        let new_key = if obj_kind == "textbox" {
            let doc = self.inner.document();
            resolve_header_footer_paragraph(doc, section, kind, definition_index, para)
                .ok()
                .and_then(|paragraph| {
                    nested_header_footer_object_key(doc, section, paragraph, obj_kind, ordinal)
                })
                .unwrap_or_else(|| key.clone())
        } else {
            key.clone()
        };
        if new_key != key {
            self.object_props.remove(&key);
        }
        store_object_ext(&mut self.object_props, &new_key, ext);
        self.commit_direct_mutation()?;
        self.get_header_footer_shape_properties(section, kind, definition_index, para, ci)
    }

    /// Reads live table layout and geometry properties directly from `InlineControl::Table`.
    pub fn get_table_properties(
        &self,
        section: usize,
        para: usize,
        table_index: usize,
    ) -> Result<HwpTablePropertiesReport, ConsorsOfficeError> {
        let tbl = find_table(self.inner.document(), section, para, table_index)?;
        Ok(table_properties_report(
            self.inner.revision(),
            section,
            para,
            table_index,
            tbl,
        ))
    }

    /// Reads the properties of the `control_index`-th equation control in `(section, para)`.
    /// Fails closed on out-of-range coordinates or a missing equation control.
    pub fn get_equation_properties(
        &self,
        section: usize,
        para: usize,
        control_index: usize,
    ) -> Result<HwpEquationProperties, ConsorsOfficeError> {
        self.get_equation_properties_at(section, para, control_index, &[], None, None)
    }

    /// Reads equation properties from a body paragraph, a table cell path, a footnote/endnote
    /// (`note_ref`), or a header/footer (`header_footer`).
    pub fn get_equation_properties_at(
        &self,
        section: usize,
        para: usize,
        control_index: usize,
        cell_path: &[HwpCellPathStep],
        note_ref: Option<&HwpNoteRef>,
        header_footer: Option<&HwpHeaderFooterRef>,
    ) -> Result<HwpEquationProperties, ConsorsOfficeError> {
        let doc = self.inner.document();
        let (paragraph, ordinal) = if let Some(hf) = header_footer {
            (
                header_footer_paragraph(doc, section, hf, para)?,
                control_index,
            )
        } else if let Some(nr) = note_ref {
            (paragraph_at_note_ref(doc, nr)?, nr.inner_control_idx)
        } else {
            (
                paragraph_at_cell_path(doc, section, para, cell_path)?,
                control_index,
            )
        };
        Ok(equation_properties_of(equation_at(paragraph, ordinal)?))
    }

    /// Applies a partial equation property patch to the addressed equation and returns the
    /// updated properties. Body callers keep using `UpdateEquation` for undo; nested cell,
    /// note and header/footer targets use this direct document mutation.
    #[allow(
        clippy::too_many_arguments,
        reason = "the IPC contract exposes the equation address and patch separately"
    )]
    pub fn set_equation_properties_at(
        &mut self,
        section: usize,
        para: usize,
        control_index: usize,
        cell_path: &[HwpCellPathStep],
        note_ref: Option<&HwpNoteRef>,
        header_footer: Option<&HwpHeaderFooterRef>,
        patch: &Value,
    ) -> Result<HwpEquationProperties, ConsorsOfficeError> {
        let updated = {
            let doc = self.inner.core_mut().document_mut();
            let (paragraph, ordinal) = if let Some(hf) = header_footer {
                (
                    header_footer_paragraph_mut(doc, section, hf, para)?,
                    control_index,
                )
            } else if let Some(nr) = note_ref {
                (paragraph_at_note_ref_mut(doc, nr)?, nr.inner_control_idx)
            } else {
                (
                    paragraph_at_cell_path_mut(doc, section, para, cell_path)?,
                    control_index,
                )
            };
            let eq = equation_at_mut(paragraph, ordinal)?;
            apply_equation_patch(eq, patch)?;
            let props = equation_properties_of(eq);
            paragraph.line_segs.clear();
            props
        };
        self.commit_direct_mutation()?;
        Ok(updated)
    }

    /// Body convenience wrapper matching [`HwpEditorSession::set_equation_properties_at`].
    pub fn set_equation_properties(
        &mut self,
        section: usize,
        para: usize,
        control_index: usize,
        patch: &Value,
    ) -> Result<HwpEquationProperties, ConsorsOfficeError> {
        self.set_equation_properties_at(section, para, control_index, &[], None, None, patch)
    }

    /// Deletes the addressed equation control from a cell, note, header/footer, or body paragraph.
    pub fn delete_equation_control_at(
        &mut self,
        section: usize,
        para: usize,
        control_index: usize,
        cell_path: &[HwpCellPathStep],
        note_ref: Option<&HwpNoteRef>,
        header_footer: Option<&HwpHeaderFooterRef>,
    ) -> Result<(), ConsorsOfficeError> {
        {
            let doc = self.inner.core_mut().document_mut();
            let (paragraph, ordinal) = if let Some(hf) = header_footer {
                (
                    header_footer_paragraph_mut(doc, section, hf, para)?,
                    control_index,
                )
            } else if let Some(nr) = note_ref {
                (paragraph_at_note_ref_mut(doc, nr)?, nr.inner_control_idx)
            } else {
                (
                    paragraph_at_cell_path_mut(doc, section, para, cell_path)?,
                    control_index,
                )
            };
            let mut seen = 0usize;
            let mut remove_at = None;
            for (run_index, run) in paragraph.runs.iter().enumerate() {
                if matches!(run.control, Some(InlineControl::Equation(_))) {
                    if seen == ordinal {
                        remove_at = Some(run_index);
                        break;
                    }
                    seen += 1;
                }
            }
            let Some(run_index) = remove_at else {
                return Err(ConsorsOfficeError::InvalidArgument(format!(
                    "수식 컨트롤({ordinal})을 찾을 수 없습니다."
                )));
            };
            paragraph.runs.remove(run_index);
            paragraph.line_segs.clear();
        }
        self.commit_direct_mutation()
    }

    /// Updates live table properties via `EditCommand::SetTableProperties` (recording an undo
    /// snapshot and incrementing `documentGeneration`).
    pub fn set_table_properties(
        &mut self,
        req: &HwpSetTablePropertiesRequest,
    ) -> Result<HwpTablePropertiesReport, ConsorsOfficeError> {
        let _ = self.verify_generation(req.expected_document_generation)?;
        if let Some(spacing) = req.cell_spacing_hu {
            if !(0..=MAX_TABLE_CELL_SPACING_HU).contains(&spacing) {
                return Err(ConsorsOfficeError::InvalidArgument(format!(
                    "cellSpacing({spacing})은 0..={MAX_TABLE_CELL_SPACING_HU} 범위여야 합니다."
                )));
            }
        }
        // Validate table coordinates Fail-Closed before executing.
        let _ = find_table(
            self.inner.document(),
            req.section,
            req.para,
            req.table_index,
        )?;
        let cmd = EditCommand::SetTableProperties {
            section: req.section,
            paragraph: req.para,
            table_index: req.table_index,
            repeat_header: req.repeat_header,
            page_break: req.page_break,
            cell_spacing_hu: req.cell_spacing_hu,
            treat_as_char: req.treat_as_char,
        };
        self.inner
            .core_mut()
            .execute(cmd)
            .map_err(map_session_command_error)?;
        self.get_table_properties(req.section, req.para, req.table_index)
    }

    /// Atomically creates a table and applies optional `treatAsChar`/`repeatHeader`/`pageBreak`
    /// properties in one undo transaction.
    pub fn create_table_with_properties(
        &mut self,
        req: &HwpCreateTableRequest,
    ) -> Result<HwpTablePropertiesReport, ConsorsOfficeError> {
        if req.rows == 0 || req.rows > 5_000 || req.cols == 0 || req.cols > 256 {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "표 크기({}x{})가 허용 범위(1..=5000 x 1..=256)를 벗어났습니다.",
                req.rows, req.cols
            )));
        }
        let total_cells = usize::from(req.rows)
            .checked_mul(usize::from(req.cols))
            .ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(format!(
                    "표 총 셀 수({}x{})가 허용 상한({MAX_TABLE_CREATE_CELLS}셀)을 초과했습니다.",
                    req.rows, req.cols
                ))
            })?;
        if total_cells > MAX_TABLE_CREATE_CELLS {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "표 총 셀 수({}x{}={total_cells})가 허용 상한({MAX_TABLE_CREATE_CELLS}셀)을 초과했습니다.",
                req.rows, req.cols
            )));
        }
        if let Some(spacing) = req.cell_spacing_hu {
            if !(0..=MAX_TABLE_CELL_SPACING_HU).contains(&spacing) {
                return Err(ConsorsOfficeError::InvalidArgument(format!(
                    "cellSpacing({spacing})은 0..={MAX_TABLE_CELL_SPACING_HU} 범위여야 합니다."
                )));
            }
        }
        let sec = self
            .inner
            .document()
            .sections
            .get(req.section)
            .ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(format!(
                    "구역 인덱스({})가 문서 범위를 벗어났습니다.",
                    req.section
                ))
            })?;
        let insert_pos = req.para.min(sec.paragraphs.len());
        let mut cmds = Vec::with_capacity(2);
        cmds.push(EditCommand::InsertTable {
            section: req.section,
            paragraph_index: insert_pos,
            rows: req.rows,
            cols: req.cols,
        });
        if req.treat_as_char.is_some()
            || req.repeat_header.is_some()
            || req.page_break.is_some()
            || req.cell_spacing_hu.is_some()
        {
            cmds.push(EditCommand::SetTableProperties {
                section: req.section,
                paragraph: insert_pos,
                table_index: 0,
                repeat_header: req.repeat_header,
                page_break: req.page_break,
                cell_spacing_hu: req.cell_spacing_hu,
                treat_as_char: req.treat_as_char,
            });
        }
        self.inner
            .core_mut()
            .execute_batch("InsertTable", cmds)
            .map_err(map_session_command_error)?;
        self.get_table_properties(req.section, insert_pos, 0)
    }

    /// Reads a bounded row slice directly from `InlineControl::Table`, bypassing the 256-cell
    /// `build_editor_cache()` cap with cursor pagination and `documentGeneration` verification.
    pub fn read_table_rows(
        &self,
        req: &HwpTableRowsReadRequest,
    ) -> Result<HwpTableRowsPage, ConsorsOfficeError> {
        let rev = self.verify_generation(req.expected_document_generation)?;
        if req.row_count == 0 {
            return Err(ConsorsOfficeError::InvalidArgument(
                "rowCount는 1 이상이어야 합니다.".to_string(),
            ));
        }
        if req.row_count > MAX_TABLE_READ_ROWS {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "한 번에 읽을 수 있는 표 행 수는 최대 {MAX_TABLE_READ_ROWS}행입니다."
            )));
        }
        if req.max_bytes == 0 {
            return Err(ConsorsOfficeError::InvalidArgument(
                "maxBytes는 1 이상이어야 합니다.".to_string(),
            ));
        }
        if req.max_bytes > MAX_TABLE_READ_BYTES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "한 번에 읽을 수 있는 표 데이터는 최대 {MAX_TABLE_READ_BYTES}바이트입니다."
            )));
        }
        let start_row = match req.cursor.as_deref() {
            Some(token) => decode_cursor(token, rev)?,
            None => req.start_row.unwrap_or(0),
        };

        let tbl = find_table(
            self.inner.document(),
            req.section,
            req.para,
            req.table_index,
        )?;
        let total_rows = tbl.rows.len();
        let col_count = usize::from(tbl.col_count);
        if start_row > total_rows {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "startRow({start_row})가 표 행 수({total_rows})를 초과했습니다."
            )));
        }

        let end_exclusive = total_rows.min(start_row.saturating_add(req.row_count));
        let mut cells = Vec::new();
        let mut returned_rows = 0usize;
        let mut used_bytes = 0usize;
        let mut truncated_by_bytes = false;

        for r in start_row..end_exclusive {
            let Some(row_obj) = tbl.rows.get(r) else {
                break;
            };
            let row_cell_count = row_obj.cells.len();
            if cells.len().saturating_add(row_cell_count) > MAX_TABLE_READ_CELLS {
                if returned_rows == 0 {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                        "단일 표 행의 셀 수({row_cell_count})가 상한({MAX_TABLE_READ_CELLS})을 초과했습니다."
                    )));
                }
                break;
            }
            let mut row_bytes = 0usize;
            let mut row_entries = Vec::with_capacity(row_cell_count);
            for cell in &row_obj.cells {
                let text = clean_plain_text_clipped(&cell.plain_text(), MAX_DIRECT_READ_PARA_CHARS);
                let formula_len = cell.formula.as_ref().map_or(0, String::len);
                row_bytes = row_bytes
                    .saturating_add(text.len())
                    .saturating_add(formula_len);
                row_entries.push(HwpTableRowReadCell {
                    row: cell.row,
                    col: cell.col,
                    row_span: cell.row_span,
                    col_span: cell.col_span,
                    is_header: cell.is_header,
                    text,
                    formula: cell.formula.clone(),
                });
            }
            if used_bytes.saturating_add(row_bytes) > req.max_bytes {
                if returned_rows == 0 {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                        "단일 표 행의 크기({row_bytes}바이트)가 상한({}바이트)을 초과했습니다.",
                        req.max_bytes
                    )));
                }
                truncated_by_bytes = true;
                break;
            }
            used_bytes = used_bytes.saturating_add(row_bytes);
            cells.extend(row_entries);
            returned_rows += 1;
        }

        let next_idx = start_row.saturating_add(returned_rows);
        let has_more = next_idx < total_rows;
        let next_row = has_more.then_some(next_idx);
        let next_cursor = next_row.map(|r| encode_cursor(rev, r));

        Ok(HwpTableRowsPage {
            document_generation: rev,
            section: req.section,
            para: req.para,
            table_index: req.table_index,
            row_count: total_rows,
            col_count,
            start_row,
            returned_rows,
            next_row,
            next_cursor,
            has_more,
            truncated_by_bytes,
            treat_as_char: tbl.treat_as_char,
            repeat_header: tbl.repeat_header,
            page_break: table_page_break_str(tbl.page_break),
            page_break_code: table_page_break_code(tbl.page_break),
            cells,
        })
    }

    /// Atomically patches a bounded slice of table rows in a single undo transaction while
    /// strictly rejecting out-of-range coordinates, merged-cell covered coordinates, oversized
    /// payloads, or stale `documentGeneration`. When `preserve_multi_page_layout` is enabled on a
    /// multi-page or tall (`>= 15` rows) table, ensures `treat_as_char = false`,
    /// `page_break = Cell`, and preserves `repeat_header = true`.
    pub fn patch_table_rows(
        &mut self,
        req: &HwpTableRowsPatchRequest,
    ) -> Result<HwpTableRowsPatchResult, ConsorsOfficeError> {
        let _ = self.verify_generation(req.expected_document_generation)?;
        if req.rows.is_empty() {
            return Err(ConsorsOfficeError::InvalidArgument(
                "rows 배열은 비어 있을 수 없습니다.".to_string(),
            ));
        }
        if req.rows.len() > MAX_TABLE_PATCH_ROWS {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "한 번에 수정할 수 있는 표 행 수는 최대 {MAX_TABLE_PATCH_ROWS}행입니다."
            )));
        }

        let doc = self.inner.document();
        let tbl = find_table(doc, req.section, req.para, req.table_index)?;
        let total_rows = tbl.rows.len();
        let total_cols = usize::from(tbl.col_count);

        // Validate every target coordinate against grid bounds and merged-cell spans before mutating.
        let mut total_cells = 0usize;
        let mut total_bytes = 0usize;
        let mut cmds: Vec<EditCommand> = Vec::new();
        for patch in &req.rows {
            if patch.row >= total_rows {
                return Err(ConsorsOfficeError::InvalidArgument(format!(
                    "표 행 인덱스({})가 표 행 수({total_rows})를 벗어났습니다.",
                    patch.row
                )));
            }
            if patch.cells.is_empty() {
                return Err(ConsorsOfficeError::InvalidArgument(format!(
                    "행 {}의 셀 목록이 비어 있습니다.",
                    patch.row
                )));
            }
            let end_col = patch.start_col.saturating_add(patch.cells.len());
            if end_col > total_cols {
                return Err(ConsorsOfficeError::InvalidArgument(format!(
                    "표 열 범위({}..{end_col})가 표 열 수({total_cols})를 벗어났습니다.",
                    patch.start_col
                )));
            }
            let row_obj = &tbl.rows[patch.row];
            for (offset, text) in patch.cells.iter().enumerate() {
                let col = patch.start_col + offset;
                total_cells = total_cells.saturating_add(1);
                if total_cells > MAX_TABLE_PATCH_CELLS {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                        "한 번에 수정할 수 있는 표 셀 수는 최대 {MAX_TABLE_PATCH_CELLS}개입니다."
                    )));
                }
                total_bytes = total_bytes.saturating_add(text.len());
                if total_bytes > MAX_TABLE_PATCH_BYTES {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                        "한 번에 수정할 수 있는 표 데이터는 최대 {MAX_TABLE_PATCH_BYTES}바이트입니다."
                    )));
                }
                validate_writable_cell_anchor(tbl, row_obj, patch.row, col)?;
                cmds.push(EditCommand::SetTableCellText {
                    section: req.section,
                    paragraph: req.para,
                    table_index: req.table_index,
                    row: patch.row,
                    col,
                    text: text.clone(),
                });
            }
        }

        let content_height_hu = doc
            .sections
            .get(req.section)
            .map_or(i32::MAX, |s| s.page_def.content_height().raw());
        let spans_multiple_pages = tbl.height.raw() > content_height_hu;
        let is_multi_page_candidate =
            total_rows >= MULTI_PAGE_TABLE_ROW_THRESHOLD || spans_multiple_pages;
        let has_header_row = tbl.repeat_header
            || tbl
                .rows
                .first()
                .is_some_and(|r| r.cells.iter().any(|c| c.is_header));

        let mut next_treat_as_char = req.treat_as_char;
        let mut next_page_break = req.page_break;
        let mut next_repeat_header = req.repeat_header;
        let mut layout_preserved = false;

        if req.preserve_multi_page_layout && is_multi_page_candidate {
            if next_treat_as_char.is_none() && tbl.treat_as_char {
                next_treat_as_char = Some(false);
            }
            if next_page_break.is_none() && tbl.page_break != TablePageBreak::Cell {
                next_page_break = Some(TablePageBreak::Cell);
            }
            if next_repeat_header.is_none() && has_header_row && !tbl.repeat_header {
                next_repeat_header = Some(true);
            }
            layout_preserved = true;
        }

        if next_treat_as_char.is_some() || next_page_break.is_some() || next_repeat_header.is_some()
        {
            cmds.push(EditCommand::SetTableProperties {
                section: req.section,
                paragraph: req.para,
                table_index: req.table_index,
                repeat_header: next_repeat_header,
                page_break: next_page_break,
                cell_spacing_hu: None,
                treat_as_char: next_treat_as_char,
            });
        }

        self.inner
            .core_mut()
            .execute_batch("patchTableRows", cmds)
            .map_err(map_session_command_error)?;

        let after_tbl = find_table(
            self.inner.document(),
            req.section,
            req.para,
            req.table_index,
        )?;
        Ok(HwpTableRowsPatchResult {
            document_generation: self.inner.revision(),
            updated_rows: req.rows.len(),
            updated_cells: total_cells,
            layout_preserved,
            treat_as_char: after_tbl.treat_as_char,
            repeat_header: after_tbl.repeat_header,
            page_break: table_page_break_str(after_tbl.page_break),
            page_break_code: table_page_break_code(after_tbl.page_break),
        })
    }

    /// Builds a bounded (`<= 32 KiB`) document outline including headings, table metadata
    /// (header summary, dimensions, `treatAsChar`, `repeatHeader`, `pageBreak`), and the style
    /// registry summary directly from `EditorSession`.
    pub fn build_enhanced_outline(
        &self,
        max_items: usize,
        max_bytes: usize,
    ) -> Result<HwpEnhancedOutline, ConsorsOfficeError> {
        let item_cap = max_items.min(MAX_ENHANCED_OUTLINE_ITEMS);
        let byte_cap = max_bytes.clamp(512, MAX_ENHANCED_OUTLINE_BYTES);
        let rev = self.inner.revision();
        let doc = self.inner.document();

        // Collect hwp2x heading map `(section, para) -> (level, text)`.
        let mut heading_map: BTreeMap<(usize, usize), (usize, String)> = BTreeMap::new();
        if let Ok(raw) = self.inner.read_document_outline(item_cap, byte_cap) {
            if let Ok(Value::Array(arr)) = serde_json::from_str::<Value>(&raw) {
                for entry in arr {
                    let s = entry
                        .get("sectionIndex")
                        .or_else(|| entry.get("section_index"))
                        .and_then(Value::as_u64)
                        .and_then(|v| usize::try_from(v).ok());
                    let p = entry
                        .get("paraIndex")
                        .or_else(|| entry.get("para_index"))
                        .and_then(Value::as_u64)
                        .and_then(|v| usize::try_from(v).ok());
                    let lvl = entry
                        .get("level")
                        .and_then(Value::as_u64)
                        .and_then(|v| usize::try_from(v).ok())
                        .unwrap_or(1);
                    let text = entry
                        .get("text")
                        .and_then(Value::as_str)
                        .unwrap_or_default();
                    if let (Some(sec), Some(para)) = (s, p) {
                        heading_map.insert(
                            (sec, para),
                            (
                                lvl,
                                clean_plain_text_clipped(text, MAX_HEADER_SUMMARY_CHARS),
                            ),
                        );
                    }
                }
            }
        }

        let mut sections = Vec::with_capacity(doc.sections.len());
        let mut total_paragraphs = 0usize;
        for (s_idx, sec) in doc.sections.iter().enumerate() {
            sections.push(HwpOutlineSectionEntry {
                section: s_idx,
                start_paragraph_index: total_paragraphs,
                paragraph_count: sec.paragraphs.len(),
            });
            total_paragraphs = total_paragraphs.saturating_add(sec.paragraphs.len());
        }

        // Reserve space for envelope + sections metadata so total JSON stays strictly <= byte_cap.
        let base_overhead =
            serde_json::to_string(&sections).map_or(256, |s| s.len().saturating_add(256));
        let mut used_bytes = base_overhead;
        let mut items: Vec<HwpEnhancedOutlineItem> = Vec::new();
        let mut truncated = false;

        'scan: for (s_idx, sec) in doc.sections.iter().enumerate() {
            let start_offset = sections[s_idx].start_paragraph_index;
            for (p_idx, para) in sec.paragraphs.iter().enumerate() {
                let flat_idx = start_offset.saturating_add(p_idx);
                if let Some((level, text)) = heading_map.get(&(s_idx, p_idx)) {
                    let candidate = HwpEnhancedOutlineItem::Heading {
                        index: flat_idx,
                        section: s_idx,
                        paragraph: p_idx,
                        level: *level,
                        text: text.clone(),
                    };
                    let item_bytes =
                        serde_json::to_string(&candidate).map_or(0, |s| s.len().saturating_add(1));
                    if items.len() >= item_cap || used_bytes.saturating_add(item_bytes) > byte_cap {
                        truncated = true;
                        break 'scan;
                    }
                    used_bytes = used_bytes.saturating_add(item_bytes);
                    items.push(candidate);
                }

                let mut ctrl_idx = 0usize;
                for tbl in para.tables() {
                    let header_summary = extract_table_header_summary(tbl);
                    let candidate = HwpEnhancedOutlineItem::Table {
                        index: flat_idx,
                        section: s_idx,
                        paragraph: p_idx,
                        control_index: ctrl_idx,
                        row_count: tbl.rows.len(),
                        col_count: usize::from(tbl.col_count),
                        treat_as_char: tbl.treat_as_char,
                        repeat_header: tbl.repeat_header,
                        page_break: table_page_break_str(tbl.page_break),
                        header_summary,
                    };
                    ctrl_idx = ctrl_idx.saturating_add(1);
                    let item_bytes =
                        serde_json::to_string(&candidate).map_or(0, |s| s.len().saturating_add(1));
                    if items.len() >= item_cap || used_bytes.saturating_add(item_bytes) > byte_cap {
                        truncated = true;
                        break 'scan;
                    }
                    used_bytes = used_bytes.saturating_add(item_bytes);
                    items.push(candidate);
                }
            }
        }

        let mut styles: Vec<HwpOutlineStyleEntry> = Vec::new();
        if let Ok(raw_styles) = self.inner.get_style_list_json() {
            if let Ok(Value::Array(arr)) = serde_json::from_str::<Value>(&raw_styles) {
                for (fallback_id, entry) in arr.iter().enumerate() {
                    let Some(name) = entry.get("name").and_then(Value::as_str) else {
                        continue;
                    };
                    let id = entry
                        .get("id")
                        .or_else(|| entry.get("index"))
                        .and_then(Value::as_u64)
                        .and_then(|v| usize::try_from(v).ok())
                        .unwrap_or(fallback_id);
                    let english_name = entry
                        .get("englishName")
                        .or_else(|| entry.get("engName"))
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_string();
                    let style_entry = HwpOutlineStyleEntry {
                        id,
                        name: name.to_string(),
                        english_name,
                    };
                    let style_bytes = serde_json::to_string(&style_entry)
                        .map_or(0, |s| s.len().saturating_add(1));
                    if used_bytes.saturating_add(style_bytes) > byte_cap {
                        truncated = true;
                        break;
                    }
                    used_bytes = used_bytes.saturating_add(style_bytes);
                    styles.push(style_entry);
                }
            }
        }

        Ok(HwpEnhancedOutline {
            document_generation: rev,
            page_count: self.inner.page_count(),
            section_count: doc.sections.len(),
            total_paragraphs,
            sections,
            items,
            styles,
            truncated,
        })
    }

    /// Generates a bounded Table of Contents (차례) for the active session document (`PD-396`).
    pub fn generate_toc(
        &self,
        options: &super::toc_index::HwpTocOptions,
    ) -> Result<super::toc_index::HwpTocResult, ConsorsOfficeError> {
        super::toc_index::generate_hwp_toc(self.inner.document(), options)
    }

    /// Generates a bounded Korean/dictionary-collated Index (찾아보기/색인) for the active session
    /// document (`PD-396`).
    pub fn generate_index(
        &self,
        options: &super::toc_index::HwpIndexOptions,
    ) -> Result<super::toc_index::HwpIndexResult, ConsorsOfficeError> {
        super::toc_index::generate_hwp_index(self.inner.document(), options)
    }
}

pub(crate) fn document_has_chart(doc: &Document) -> bool {
    !collect_charts_in_render_order(doc).is_empty()
}

fn unsafe_chart_text(text: &str) -> bool {
    text.chars()
        .any(|c| matches!(c, '<' | '>' | '&') || c.is_control())
}

/// Maps an [`HwpEngineError`] from a session edit or query to a neutral [`ConsorsOfficeError`].
pub fn map_session_command_error(err: HwpEngineError) -> ConsorsOfficeError {
    if err.is_limit_exceeded() {
        return ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "한글 편집 작업이 보안 상한을 초과했습니다: {err}"
        ));
    }
    match err.root_cause() {
        HwpEngineError::InvalidIndex(_)
        | HwpEngineError::Command(_)
        | HwpEngineError::Json(_)
        | HwpEngineError::EditError(_) => ConsorsOfficeError::InvalidArgument(err.to_string()),
        _ => map_hwp2x_error(err, DocumentFormat::Hwpx),
    }
}

fn classify_open_error(
    err: ConsorsOfficeError,
    password_protected: bool,
    password_supplied: bool,
) -> ConsorsOfficeError {
    match err {
        ConsorsOfficeError::EncryptedDocumentUnsupported(fmt) => {
            if password_supplied {
                ConsorsOfficeError::WrongPassword
            } else {
                ConsorsOfficeError::EncryptedDocumentUnsupported(fmt)
            }
        }
        ConsorsOfficeError::WrongPassword => ConsorsOfficeError::WrongPassword,
        ConsorsOfficeError::CorruptedContainer(_) if password_protected && password_supplied => {
            ConsorsOfficeError::WrongPassword
        }
        other => other,
    }
}

fn validate_new_password(password: &str) -> Result<(), ConsorsOfficeError> {
    if password.is_empty() {
        return Err(ConsorsOfficeError::InvalidArgument(
            MSG_PASSWORD_EMPTY.to_string(),
        ));
    }
    if password.chars().count() > MAX_HWP_SAVE_PASSWORD_CHARS {
        return Err(ConsorsOfficeError::InvalidArgument(
            MSG_PASSWORD_TOO_LONG.to_string(),
        ));
    }
    if password.chars().any(char::is_control) {
        return Err(ConsorsOfficeError::InvalidArgument(
            MSG_PASSWORD_CONTROL_CHARS.to_string(),
        ));
    }
    Ok(())
}

fn parse_inner_json(
    res: crate::hwp_engine::rhwp_compat::Result<String>,
) -> Result<Value, ConsorsOfficeError> {
    let raw = res.map_err(map_session_command_error)?;
    serde_json::from_str(&raw).map_err(|err| {
        ConsorsOfficeError::CorruptedContainer(format!("문서 정보 직렬화 오류: {err}"))
    })
}

fn clean_file_name(file_name: Option<String>) -> Option<String> {
    file_name
        .map(|name| name.trim().to_string())
        .filter(|name| !name.is_empty())
}

fn sha256_digest_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(7 + digest.len() * 2);
    out.push_str("sha256:");
    for b in digest {
        use std::fmt::Write as _;
        let _ = write!(out, "{b:02x}");
    }
    out
}

fn estimate_paragraphs_bytes(paragraphs: &[Paragraph], depth: usize) -> usize {
    if depth >= MAX_ESTIMATE_DEPTH {
        return paragraphs.len().saturating_mul(128);
    }
    let mut total = paragraphs.len().saturating_mul(128);
    for para in paragraphs {
        for run in &para.runs {
            total = total.saturating_add(64).saturating_add(run.text.len());
            if let Some(ctrl) = &run.control {
                total = total.saturating_add(estimate_control_bytes(ctrl, depth + 1));
            }
        }
    }
    total
}

fn estimate_control_bytes(ctrl: &InlineControl, depth: usize) -> usize {
    match ctrl {
        InlineControl::Table(table) => {
            let mut total = 256usize;
            for row in &table.rows {
                total = total.saturating_add(32);
                for cell in &row.cells {
                    total = total.saturating_add(96);
                    if let Some(formula) = &cell.formula {
                        total = total.saturating_add(formula.len());
                    }
                    total = total
                        .saturating_add(estimate_paragraphs_bytes(&cell.paragraphs, depth + 1));
                }
            }
            total
        }
        InlineControl::Equation(eq) => 64usize.saturating_add(eq.script.len()),
        InlineControl::Shape(shape) => 128usize
            .saturating_add(shape.points.len().saturating_mul(16))
            .saturating_add(estimate_paragraphs_bytes(&shape.paragraphs, depth + 1)),
        InlineControl::TextBox(tb) => {
            96usize.saturating_add(estimate_paragraphs_bytes(&tb.paragraphs, depth + 1))
        }
        InlineControl::Field(field) => 64usize
            .saturating_add(field.name.len())
            .saturating_add(field.command.len())
            .saturating_add(field.instruction.len())
            .saturating_add(field.text.len()),
        InlineControl::Footnote(note) => {
            64usize.saturating_add(estimate_paragraphs_bytes(&note.paragraphs, depth + 1))
        }
        InlineControl::Chart(chart) => {
            let mut total = 128usize.saturating_add(chart.title.len());
            for cat in &chart.categories {
                total = total.saturating_add(24).saturating_add(cat.len());
            }
            for s in &chart.series {
                total = total
                    .saturating_add(32)
                    .saturating_add(s.name.len())
                    .saturating_add(s.values.len().saturating_mul(8));
            }
            total
        }
        InlineControl::Picture(_)
        | InlineControl::Emf(_)
        | InlineControl::Tab
        | InlineControl::LineBreak
        | InlineControl::PageBreak
        | InlineControl::ColumnBreak => 64,
    }
}

fn estimate_document_bytes(doc: &Document, floor: usize) -> usize {
    let mut total: usize = BASELINE_SESSION_BYTES;
    for section in &doc.sections {
        total = total.saturating_add(estimate_paragraphs_bytes(&section.paragraphs, 0));
        for hf in &section.headers {
            total = total.saturating_add(estimate_paragraphs_bytes(&hf.paragraphs, 0));
        }
        for hf in &section.footers {
            total = total.saturating_add(estimate_paragraphs_bytes(&hf.paragraphs, 0));
        }
        for mp in &section.master_pages {
            total = total.saturating_add(estimate_paragraphs_bytes(&mp.paragraphs, 0));
        }
    }
    for bin in &doc.doc_info.bin_data {
        total = total.saturating_add(bin.data.len());
    }
    total.max(floor)
}

/// Returns `true` when `ch` is a CJK Unified Ideograph or Compatibility Ideograph.
fn is_cjk_ideograph(ch: char) -> bool {
    matches!(
        ch as u32,
        0x3400..=0x4DBF
            | 0x4E00..=0x9FFF
            | 0xF900..=0xFAFF
            | 0x20000..=0x2A6DF
            | 0x2A700..=0x2B73F
            | 0x2B740..=0x2B81F
            | 0x2B820..=0x2CEAF
            | 0x2F800..=0x2FA1F
    )
}

/// Parses a JSON string or integer into [`TablePageBreak`] (Fail-Closed on unknown values).
pub fn parse_table_page_break_value(val: &Value) -> Result<TablePageBreak, ConsorsOfficeError> {
    if let Some(s) = val.as_str() {
        return match s.trim().to_ascii_lowercase().as_str() {
            "none" => Ok(TablePageBreak::None),
            "cell" | "cellbreak" => Ok(TablePageBreak::Cell),
            "table" | "rowbreak" => Ok(TablePageBreak::Table),
            other => Err(ConsorsOfficeError::InvalidArgument(format!(
                "지원하지 않는 pageBreak 값입니다: {other}"
            ))),
        };
    }
    if let Some(n) = val.as_u64() {
        return match n {
            0 => Ok(TablePageBreak::None),
            1 => Ok(TablePageBreak::Cell),
            2 => Ok(TablePageBreak::Table),
            other => Err(ConsorsOfficeError::InvalidArgument(format!(
                "지원하지 않는 pageBreak 코드입니다: {other}"
            ))),
        };
    }
    Err(ConsorsOfficeError::InvalidArgument(
        "pageBreak는 문자열(\"None\"|\"Cell\"|\"Table\") 또는 코드(0|1|2)여야 합니다.".to_string(),
    ))
}

fn table_page_break_str(pb: TablePageBreak) -> &'static str {
    match pb {
        TablePageBreak::None => "None",
        TablePageBreak::Cell => "Cell",
        TablePageBreak::Table => "Table",
    }
}

const fn table_page_break_code(pb: TablePageBreak) -> u8 {
    match pb {
        TablePageBreak::None => 0,
        TablePageBreak::Cell => 1,
        TablePageBreak::Table => 2,
    }
}

const fn text_wrap_mode_str(mode: TextWrapMode) -> &'static str {
    match mode {
        TextWrapMode::Square => "Square",
        TextWrapMode::Tight => "Tight",
        TextWrapMode::Through => "Through",
        TextWrapMode::TopAndBottom => "TopAndBottom",
        TextWrapMode::BehindText => "BehindText",
        TextWrapMode::InFrontOfText => "InFrontOfText",
    }
}

fn encode_cursor(revision: u64, offset: usize) -> String {
    format!("v1:{revision}:{offset}")
}

fn decode_cursor(cursor: &str, current_revision: u64) -> Result<usize, ConsorsOfficeError> {
    if cursor.is_empty() || cursor.len() > MAX_CURSOR_LEN {
        return Err(ConsorsOfficeError::InvalidArgument(
            "커서 토큰 형식이 올바르지 않습니다.".to_string(),
        ));
    }
    let mut parts = cursor.split(':');
    let (Some(ver), Some(rev_s), Some(off_s), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return Err(ConsorsOfficeError::InvalidArgument(
            "커서 토큰 형식이 올바르지 않습니다.".to_string(),
        ));
    };
    if ver != "v1" {
        return Err(ConsorsOfficeError::InvalidArgument(
            "지원하지 않는 커서 버전입니다.".to_string(),
        ));
    }
    let rev: u64 = rev_s.parse().map_err(|_| {
        ConsorsOfficeError::InvalidArgument("커서 세대 값이 올바르지 않습니다.".to_string())
    })?;
    let off: usize = off_s.parse().map_err(|_| {
        ConsorsOfficeError::InvalidArgument("커서 위치 값이 올바르지 않습니다.".to_string())
    })?;
    if rev != current_revision {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "documentGeneration mismatch: cursor revision {rev} != current {current_revision}"
        )));
    }
    Ok(off)
}

fn find_table(
    doc: &Document,
    section: usize,
    para: usize,
    table_index: usize,
) -> Result<&Table, ConsorsOfficeError> {
    let sec = doc.sections.get(section).ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument(format!(
            "구역 인덱스({section})가 문서 범위를 벗어났습니다."
        ))
    })?;
    let paragraph = sec.paragraphs.get(para).ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument(format!(
            "문단 인덱스({section}:{para})가 구역 범위를 벗어났습니다."
        ))
    })?;
    paragraph.tables().nth(table_index).ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument(format!(
            "표 인덱스({section}:{para}:{table_index})를 찾을 수 없습니다."
        ))
    })
}

pub(crate) fn table_properties_report(
    document_generation: u64,
    section: usize,
    para: usize,
    table_index: usize,
    tbl: &Table,
) -> HwpTablePropertiesReport {
    HwpTablePropertiesReport {
        document_generation,
        section,
        para,
        table_index,
        row_count: tbl.rows.len(),
        col_count: usize::from(tbl.col_count),
        treat_as_char: tbl.treat_as_char,
        repeat_header: tbl.repeat_header,
        page_break: table_page_break_str(tbl.page_break),
        page_break_code: table_page_break_code(tbl.page_break),
        cell_spacing: tbl.cell_spacing.raw(),
        table_width: tbl.width.raw(),
        table_height: tbl.height.raw(),
        outer_left: tbl.outer_margin.left.raw(),
        outer_right: tbl.outer_margin.right.raw(),
        outer_top: tbl.outer_margin.top.raw(),
        outer_bottom: tbl.outer_margin.bottom.raw(),
        border_fill_id: tbl.border_fill_id,
        text_wrap: text_wrap_mode_str(tbl.wrap_mode),
    }
}

fn validate_writable_cell_anchor(
    tbl: &Table,
    row_obj: &crate::hwp_engine::rhwp_compat::model::TableRow,
    target_row: usize,
    target_col: usize,
) -> Result<(), ConsorsOfficeError> {
    // Reject coordinates covered by a spanning merged cell (not the anchor).
    for (r_idx, r) in tbl.rows.iter().enumerate() {
        if r_idx > target_row {
            break;
        }
        for cell in &r.cells {
            let rs = usize::from(cell.row_span.max(1));
            let cs = usize::from(cell.col_span.max(1));
            if rs == 1 && cs == 1 {
                continue;
            }
            let c_row = usize::from(cell.row);
            let c_col = usize::from(cell.col);
            let in_span = target_row >= c_row
                && target_row < c_row.saturating_add(rs)
                && target_col >= c_col
                && target_col < c_col.saturating_add(cs);
            if in_span && (c_row != target_row || c_col != target_col) {
                return Err(ConsorsOfficeError::InvalidArgument(format!(
                    "병합된 셀({c_row},{c_col})이 덮고 있는 좌표({target_row},{target_col})에는 직접 쓸 수 없습니다."
                )));
            }
        }
    }
    let has_anchor = row_obj
        .cells
        .iter()
        .any(|c| usize::from(c.col) == target_col && usize::from(c.row) == target_row);
    if !has_anchor {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "표 셀 좌표({target_row},{target_col})에 유효한 기준 셀이 없습니다."
        )));
    }
    Ok(())
}

fn clean_plain_text_clipped(raw: &str, max_chars: usize) -> String {
    let mut out = String::with_capacity(raw.len().min(max_chars.saturating_mul(3)));
    let mut chars = 0usize;
    let mut iter = raw.chars().peekable();
    while let Some(ch) = iter.next() {
        if chars >= max_chars {
            break;
        }
        if ch == '\r' {
            if iter.peek() != Some(&'\n') {
                out.push('\n');
                chars += 1;
            }
        } else if ch == '\t' || ch == '\n' || ch >= ' ' {
            out.push(ch);
            chars += 1;
        }
    }
    out
}

/// Truncates `s` to at most `max_bytes` on a valid UTF-8 character boundary (MSRV 1.88 safe).
fn truncate_utf8_bytes(s: &str, max_bytes: usize) -> (&str, bool) {
    if s.len() <= max_bytes {
        return (s, false);
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    (&s[..end], true)
}

/// Adds the equation properties the editor dialog restores (font size, color, box geometry,
/// treat-as-char) to the engine's paragraph control entries. The engine summary itself only
/// carries `kind`, `char_offset` and `script` for equations.
fn enrich_equation_controls(controls: &mut Value, doc: &Document, section: usize, para: usize) {
    let Some(entries) = controls.as_array_mut() else {
        return;
    };
    let Some(paragraph) = doc
        .sections
        .get(section)
        .and_then(|sec| sec.paragraphs.get(para))
    else {
        return;
    };
    let mut equations = paragraph.runs.iter().filter_map(|run| match &run.control {
        Some(InlineControl::Equation(eq)) => Some(eq),
        _ => None,
    });
    for entry in entries.iter_mut() {
        if entry.get("kind").and_then(Value::as_str) != Some("equation") {
            continue;
        }
        let Some(eq) = equations.next() else {
            break;
        };
        let Some(map) = entry.as_object_mut() else {
            continue;
        };
        map.insert("fontSize".to_string(), Value::from(eq.base_size.raw()));
        map.insert("color".to_string(), Value::from(eq.color.to_hwp_bgr()));
        map.insert("width".to_string(), Value::from(eq.width.raw()));
        map.insert("height".to_string(), Value::from(eq.height.raw()));
        map.insert("treatAsChar".to_string(), Value::Bool(eq.treat_as_char));
        map.insert("baseline".to_string(), Value::from(0));
        map.insert("fontName".to_string(), Value::from(""));
    }
}

/// Splits `text` after `count` characters, returning the head and tail.
fn split_text_chars(text: &str, count: usize) -> (String, String) {
    let mut head = String::new();
    let mut tail = String::new();
    for (idx, ch) in text.chars().enumerate() {
        if idx < count {
            head.push(ch);
        } else {
            tail.push(ch);
        }
    }
    (head, tail)
}

/// Packs ClickHere name, guide, memo and the editable flag into a single command string.
///
/// `hwp2x` 0.5.8 writes legacy field names into the HWP 5 field header and reads the field
/// command back from that header, so every surviving metadata token must live in the
/// command string to round-trip through both HWP 5 and HWPX serialization.
fn pack_clickhere_command(name: &str, guide: &str, memo: &str, editable: bool) -> String {
    let mut out = String::from(CLICKHERE_PACK_PREFIX);
    for (label, value) in [("Name", name), ("Guide", guide), ("Memo", memo)] {
        out.push_str(label);
        out.push_str(":wstring:");
        out.push_str(&value.chars().count().to_string());
        out.push(':');
        out.push_str(value);
        out.push(':');
    }
    out.push_str(if editable { "Editable:1" } else { "Editable:0" });
    out
}

/// Parses one `Label:wstring:<len>:<chars>:...` token, returning the value and the rest.
fn take_named_wstring<'a>(text: &'a str, label: &str) -> Option<(String, &'a str)> {
    let prefix = format!("{label}:wstring:");
    let rest = text.strip_prefix(&prefix)?;
    let (len_text, after) = rest.split_once(':')?;
    let len: usize = len_text.parse().ok()?;
    if after.chars().count() < len {
        return None;
    }
    let byte_end = if len == 0 {
        0
    } else {
        after
            .char_indices()
            .nth(len)
            .map(|(idx, _)| idx)
            .unwrap_or(after.len())
    };
    let value = after[..byte_end].to_string();
    let rest = &after[byte_end..];
    let rest = rest.strip_prefix(':').unwrap_or(rest);
    Some((value, rest))
}

fn decode_packed_clickhere(raw: &str) -> Option<(String, String, String, bool)> {
    let mut rest = raw.strip_prefix(CLICKHERE_PACK_PREFIX)?;
    let (name, next) = take_named_wstring(rest, "Name")?;
    rest = next;
    let (guide, next) = take_named_wstring(rest, "Guide")?;
    rest = next;
    let (memo, next) = take_named_wstring(rest, "Memo")?;
    rest = next;
    let editable = !rest.starts_with("Editable:0");
    Some((name, guide, memo, editable))
}

/// Extracts a named `Label:wstring:<len>:<chars>` token from an arbitrary command string.
fn extract_named_wstring(command: &str, label: &str) -> Option<String> {
    let prefix = format!("{label}:wstring:");
    let pos = command.find(&prefix)?;
    let rest = &command[pos..];
    take_named_wstring(rest, label).map(|(value, _)| value)
}

/// Extracts the guide/direction text from an HWP ClickHere command string.
fn extract_clickhere_direction(command: &str) -> Option<String> {
    let trimmed = command.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(guide) = extract_named_wstring(trimmed, "Direction") {
        if !guide.is_empty() {
            return Some(guide);
        }
    }
    if let Some((first, _)) = trimmed.split_once(';') {
        let dir = first.trim();
        if !dir.is_empty() && !dir.starts_with("Clickhere:") && !dir.starts_with("CLICK_HERE") {
            return Some(dir.to_string());
        }
    }
    None
}

/// Returns the ClickHere metadata stored in a legacy or packed field.
fn clickhere_meta(field: &FieldControl) -> (String, String, String, bool) {
    if let Some(meta) = decode_packed_clickhere(&field.command) {
        return meta;
    }
    if let Some(meta) = decode_packed_clickhere(&field.name) {
        return meta;
    }
    let command = if field.command.is_empty() {
        field.name.as_str()
    } else {
        field.command.as_str()
    };
    let instruction = field.instruction.trim();
    let guide = if !instruction.is_empty()
        && !instruction.starts_with("Clickhere:")
        && !instruction.starts_with("CLICK_HERE")
        && instruction != field.name
        && instruction != field.command
    {
        instruction.to_string()
    } else {
        extract_clickhere_direction(command).unwrap_or_default()
    };
    let name = if field.name.starts_with("Clickhere:") || field.name == field.command {
        extract_named_wstring(command, "Name").unwrap_or_default()
    } else {
        field.name.clone()
    };
    let memo = extract_named_wstring(command, "Memo").unwrap_or_default();
    (name, guide, memo, true)
}

/// Visible text of a field control under the same rule as `Paragraph::plain_text` / layout.
fn field_display_text(field: &FieldControl) -> String {
    if !field.text.is_empty() {
        return field.text.clone();
    }
    if !field.instruction.is_empty() {
        return field.instruction.clone();
    }
    if field.kind == FieldKind::ClickHere {
        if let Some((_, guide, _, _)) = decode_packed_clickhere(&field.command) {
            return guide;
        }
        if let Some(guide) = extract_clickhere_direction(&field.command) {
            return guide;
        }
    }
    String::new()
}

fn is_unmodified_clickhere_text(field: &FieldControl, guide: &str) -> bool {
    let text = field.text.trim();
    let instruction = field.instruction.trim();
    text.is_empty()
        || (!guide.trim().is_empty() && text == guide.trim())
        || (!instruction.is_empty() && text == instruction)
}

fn plain_paragraphs_len(paragraphs: &[Paragraph], seed: &mut String) -> usize {
    let start = seed.chars().count();
    for p in paragraphs {
        let text = p.plain_text();
        if !text.is_empty() {
            if !seed.is_empty() {
                seed.push(' ');
            }
            seed.push_str(&text);
        }
    }
    seed.chars().count() - start
}

/// Number of visible paragraph characters contributed by an inline control.
fn control_plain_len(ctrl: &InlineControl) -> usize {
    match ctrl {
        InlineControl::Field(field) => {
            if !field.text.is_empty() {
                field.text.chars().count()
            } else if !field.instruction.is_empty() {
                field.instruction.chars().count()
            } else {
                0
            }
        }
        InlineControl::Equation(eq) => eq.script.chars().count(),
        InlineControl::Footnote(note) => format!("[{}]", note.number).chars().count(),
        InlineControl::TextBox(tb) => {
            let mut seed = String::new();
            plain_paragraphs_len(&tb.paragraphs, &mut seed)
        }
        InlineControl::Shape(shape) => {
            let mut seed = String::new();
            plain_paragraphs_len(&shape.paragraphs, &mut seed)
        }
        InlineControl::Tab | InlineControl::LineBreak => 1,
        _ => 0,
    }
}

fn plain_run_len(run: &Run) -> usize {
    let mut len = run.text.chars().count();
    if let Some(ctrl) = &run.control {
        len = len.saturating_add(control_plain_len(ctrl));
    }
    len
}

fn plain_paragraph_len(para: &Paragraph) -> usize {
    para.runs.iter().map(plain_run_len).sum()
}

/// Inserts a control run at a visible character offset, splitting a text run when needed.
fn insert_control_at_visible_offset(
    para: &mut Paragraph,
    char_offset: usize,
    control: InlineControl,
) -> Result<(), ConsorsOfficeError> {
    let total = plain_paragraph_len(para);
    if char_offset > total {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "문단 글자 위치({char_offset})가 문단 길이({total})를 벗어났습니다."
        )));
    }
    let mut runs = std::mem::take(&mut para.runs);
    let mut out: Vec<Run> = Vec::with_capacity(runs.len() + 2);
    let mut cursor = 0usize;
    let mut pending = Some(control);
    for run in runs.drain(..) {
        let len = plain_run_len(&run);
        if pending.is_some() && char_offset == cursor {
            let cs = run.char_shape_id;
            out.push(Run::control(cs, pending.take().unwrap()));
        }
        if pending.is_some() && char_offset > cursor && char_offset < cursor + len {
            if run.control.is_some() {
                return Err(ConsorsOfficeError::InvalidArgument(
                    "개체가 차지한 글자 안에는 컨트롤을 넣을 수 없습니다.".to_string(),
                ));
            }
            let local = char_offset - cursor;
            let (head, tail) = split_text_chars(&run.text, local);
            let cs = run.char_shape_id;
            if !head.is_empty() {
                out.push(Run {
                    char_shape_id: cs,
                    text: head,
                    control: None,
                });
            }
            out.push(Run::control(cs, pending.take().unwrap()));
            if !tail.is_empty() {
                out.push(Run {
                    char_shape_id: cs,
                    text: tail,
                    control: None,
                });
            }
            cursor += len;
            continue;
        }
        out.push(run);
        cursor += len;
    }
    if let Some(control) = pending {
        let cs = out.last().map(|r| r.char_shape_id).unwrap_or(0);
        out.push(Run::control(cs, control));
    }
    para.runs = out;
    Ok(())
}

/// Replaces visible characters `[start, end)` with a single control run.
fn replace_range_with_control(
    para: &mut Paragraph,
    start: usize,
    end: usize,
    control: InlineControl,
) -> Result<(), ConsorsOfficeError> {
    let total = plain_paragraph_len(para);
    if start > end || end > total {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "선택 구간({start}..{end})이 문단 길이({total})를 벗어났습니다."
        )));
    }
    if start == end {
        return insert_control_at_visible_offset(para, start, control);
    }
    let mut runs = std::mem::take(&mut para.runs);
    let mut out: Vec<Run> = Vec::with_capacity(runs.len() + 2);
    let mut cursor = 0usize;
    let mut pending = Some(control);
    for run in runs.drain(..) {
        let len = plain_run_len(&run);
        let r_start = cursor;
        let r_end = cursor + len;
        cursor = r_end;
        if r_end <= start || r_start >= end {
            if pending.is_some() && r_start >= end {
                out.push(Run::control(run.char_shape_id, pending.take().unwrap()));
            }
            out.push(run);
            continue;
        }
        if run.control.is_some() {
            return Err(ConsorsOfficeError::InvalidArgument(
                "개체가 포함된 구간은 하이퍼링크로 묶을 수 없습니다.".to_string(),
            ));
        }
        let keep_head = start.saturating_sub(r_start);
        let keep_tail = r_end.saturating_sub(end);
        let chars: Vec<char> = run.text.chars().collect();
        let head: String = chars.iter().take(keep_head).collect();
        let tail: String = chars.iter().skip(chars.len() - keep_tail).collect();
        let cs = run.char_shape_id;
        if !head.is_empty() {
            out.push(Run {
                char_shape_id: cs,
                text: head,
                control: None,
            });
        }
        if pending.is_some() && r_start <= start && start < r_end {
            out.push(Run::control(cs, pending.take().unwrap()));
        }
        if !tail.is_empty() {
            out.push(Run {
                char_shape_id: cs,
                text: tail,
                control: None,
            });
        }
    }
    if let Some(control) = pending {
        out.push(Run::control(0, control));
    }
    para.runs = out;
    Ok(())
}

/// One ClickHere/hyperlink field occurrence in document order (body paragraphs and nested cells).
#[derive(Debug, Clone)]
pub(crate) struct FieldOccurrence {
    pub section: usize,
    pub para: usize,
    pub path: Vec<HwpCellPathStep>,
    pub run_index: usize,
    pub char_offset: usize,
    pub para_seq: u64,
}

type ParagraphOrderKey = (usize, usize, Vec<HwpCellPathStep>);

struct FieldCollection {
    occurrences: Vec<FieldOccurrence>,
    para_seq: std::collections::HashMap<ParagraphOrderKey, u64>,
}

fn collect_para_fields(
    para: &Paragraph,
    section: usize,
    outer_para: usize,
    path: &mut Vec<HwpCellPathStep>,
    next_seq: &mut u64,
    collection: &mut FieldCollection,
) {
    let seq = *next_seq;
    *next_seq = next_seq.saturating_add(1);
    collection
        .para_seq
        .insert((section, outer_para, path.clone()), seq);
    let mut cursor = 0usize;
    let mut table_ord = 0usize;
    for (run_index, run) in para.runs.iter().enumerate() {
        let run_text_len = run.text.chars().count();
        let start = cursor + run_text_len;
        if matches!(run.control, Some(InlineControl::Field(_))) {
            collection.occurrences.push(FieldOccurrence {
                section,
                para: outer_para,
                path: path.clone(),
                run_index,
                char_offset: start,
                para_seq: seq,
            });
        }
        if let Some(InlineControl::Table(table)) = &run.control {
            let ci = table_ord;
            table_ord += 1;
            let cols = usize::from(table.col_count.max(1));
            for (row_index, row) in table.rows.iter().enumerate() {
                for cell in &row.cells {
                    let cell_index = row_index * cols + usize::from(cell.col);
                    for (cell_para_index, cell_para) in cell.paragraphs.iter().enumerate() {
                        path.push(HwpCellPathStep {
                            control_index: ci,
                            cell_index,
                            para_index: cell_para_index,
                        });
                        collect_para_fields(
                            cell_para, section, outer_para, path, next_seq, collection,
                        );
                        path.pop();
                    }
                }
            }
        }
        cursor += plain_run_len(run);
    }
}

fn collect_field_occurrences(doc: &Document) -> FieldCollection {
    let mut collection = FieldCollection {
        occurrences: Vec::new(),
        para_seq: std::collections::HashMap::new(),
    };
    let mut next_seq = 0u64;
    for (section, sec) in doc.sections.iter().enumerate() {
        for (para, paragraph) in sec.paragraphs.iter().enumerate() {
            let mut path = Vec::new();
            collect_para_fields(
                paragraph,
                section,
                para,
                &mut path,
                &mut next_seq,
                &mut collection,
            );
        }
    }
    collection
}

/// Counts field controls before `(section, para, path, char_offset)` in document order.
fn count_fields_before_offset(
    doc: &Document,
    section: usize,
    para: usize,
    path: &[HwpCellPathStep],
    char_offset: usize,
) -> u64 {
    let collection = collect_field_occurrences(doc);
    let key = (section, para, path.to_vec());
    let Some(target_seq) = collection.para_seq.get(&key).copied() else {
        return 0;
    };
    collection
        .occurrences
        .iter()
        .filter(|occ| {
            occ.para_seq < target_seq
                || (occ.para_seq == target_seq && occ.char_offset < char_offset)
        })
        .count() as u64
}

/// Result of locating a field by document-order id.
struct LocatedField {
    section: usize,
    para: usize,
    path: Vec<HwpCellPathStep>,
    run_index: usize,
}

fn locate_field_by_id(doc: &Document, field_id: u64) -> Result<LocatedField, ConsorsOfficeError> {
    if field_id == 0 {
        return Err(ConsorsOfficeError::InvalidArgument(
            "필드 번호가 올바르지 않습니다.".to_string(),
        ));
    }
    let collection = collect_field_occurrences(doc);
    let Some(occ) = collection.occurrences.get((field_id - 1) as usize) else {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "필드({field_id})를 찾을 수 없습니다."
        )));
    };
    Ok(LocatedField {
        section: occ.section,
        para: occ.para,
        path: occ.path.clone(),
        run_index: occ.run_index,
    })
}

const MAX_CELL_PATH_DEPTH: usize = 16;

/// Resolves `paragraph[path]` starting from the body paragraph `(section, para)`.
pub(crate) fn paragraph_at_cell_path<'a>(
    doc: &'a Document,
    section: usize,
    para: usize,
    path: &[HwpCellPathStep],
) -> Result<&'a Paragraph, ConsorsOfficeError> {
    if path.len() > MAX_CELL_PATH_DEPTH {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
            "표 셀 주소 깊이가 한도를 초과했습니다.".to_string(),
        ));
    }
    let mut current = doc
        .sections
        .get(section)
        .and_then(|sec| sec.paragraphs.get(para))
        .ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument("문단 위치를 찾을 수 없습니다.".to_string())
        })?;
    for step in path {
        let table = current
            .runs
            .iter()
            .filter_map(|run| match &run.control {
                Some(InlineControl::Table(table)) => Some(table.as_ref()),
                _ => None,
            })
            .nth(step.control_index)
            .ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(format!(
                    "표 컨트롤({})을 찾을 수 없습니다.",
                    step.control_index
                ))
            })?;
        let cols = usize::from(table.col_count.max(1));
        let row = step.cell_index / cols;
        let col = step.cell_index % cols;
        let cell = table.cell(row, col).ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(format!(
                "표 셀({},{})을 찾을 수 없습니다.",
                row, col
            ))
        })?;
        current = cell.paragraphs.get(step.para_index).ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(format!(
                "셀 문단({})을 찾을 수 없습니다.",
                step.para_index
            ))
        })?;
    }
    Ok(current)
}

fn resolve_cell_paragraph_mut<'a>(
    start: &'a mut Paragraph,
    path: &[HwpCellPathStep],
) -> Result<&'a mut Paragraph, ConsorsOfficeError> {
    let Some((step, rest)) = path.split_first() else {
        return Ok(start);
    };
    let table = start
        .runs
        .iter_mut()
        .filter_map(|run| match &mut run.control {
            Some(InlineControl::Table(table)) => Some(table.as_mut()),
            _ => None,
        })
        .nth(step.control_index)
        .ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(format!(
                "표 컨트롤({})을 찾을 수 없습니다.",
                step.control_index
            ))
        })?;
    let cols = usize::from(table.col_count.max(1));
    let row = step.cell_index / cols;
    let col = step.cell_index % cols;
    let cell = table.cell_mut(row, col).ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument(format!("표 셀({},{})을 찾을 수 없습니다.", row, col))
    })?;
    let next = cell.paragraphs.get_mut(step.para_index).ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument(format!(
            "셀 문단({})을 찾을 수 없습니다.",
            step.para_index
        ))
    })?;
    resolve_cell_paragraph_mut(next, rest)
}

pub(crate) fn paragraph_at_cell_path_mut<'a>(
    doc: &'a mut Document,
    section: usize,
    para: usize,
    path: &[HwpCellPathStep],
) -> Result<&'a mut Paragraph, ConsorsOfficeError> {
    if path.len() > MAX_CELL_PATH_DEPTH {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
            "표 셀 주소 깊이가 한도를 초과했습니다.".to_string(),
        ));
    }
    let start = doc
        .sections
        .get_mut(section)
        .and_then(|sec| sec.paragraphs.get_mut(para))
        .ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument("문단 위치를 찾을 수 없습니다.".to_string())
        })?;
    resolve_cell_paragraph_mut(start, path)
}

fn paragraph_at_note_ref<'a>(
    doc: &'a Document,
    note_ref: &HwpNoteRef,
) -> Result<&'a Paragraph, ConsorsOfficeError> {
    let is_endnote = match note_ref.kind.trim().to_ascii_lowercase().as_str() {
        "footnote" => false,
        "endnote" => true,
        other => {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "각주 구분({other})이 올바르지 않습니다."
            )))
        }
    };
    let paragraph = doc
        .sections
        .get(note_ref.section_idx)
        .and_then(|sec| sec.paragraphs.get(note_ref.para_idx))
        .ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument("각주 위치를 찾을 수 없습니다.".to_string())
        })?;
    let note = paragraph
        .runs
        .iter()
        .filter_map(|run| match &run.control {
            Some(InlineControl::Footnote(note)) => Some(note.as_ref()),
            _ => None,
        })
        .nth(note_ref.control_idx)
        .ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(format!(
                "각주 컨트롤({})을 찾을 수 없습니다.",
                note_ref.control_idx
            ))
        })?;
    if note.is_endnote != is_endnote {
        return Err(ConsorsOfficeError::InvalidArgument(
            "각주 구분이 대상 컨트롤과 다릅니다.".to_string(),
        ));
    }
    note.paragraphs.get(note_ref.note_para_idx).ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument(format!(
            "각주 문단({})을 찾을 수 없습니다.",
            note_ref.note_para_idx
        ))
    })
}

fn paragraph_at_note_ref_mut<'a>(
    doc: &'a mut Document,
    note_ref: &HwpNoteRef,
) -> Result<&'a mut Paragraph, ConsorsOfficeError> {
    let is_endnote = match note_ref.kind.trim().to_ascii_lowercase().as_str() {
        "footnote" => false,
        "endnote" => true,
        other => {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "각주 구분({other})이 올바르지 않습니다."
            )))
        }
    };
    let paragraph = doc
        .sections
        .get_mut(note_ref.section_idx)
        .and_then(|sec| sec.paragraphs.get_mut(note_ref.para_idx))
        .ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument("각주 위치를 찾을 수 없습니다.".to_string())
        })?;
    let note = paragraph
        .runs
        .iter_mut()
        .filter_map(|run| match &mut run.control {
            Some(InlineControl::Footnote(note)) => Some(note.as_mut()),
            _ => None,
        })
        .nth(note_ref.control_idx)
        .ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(format!(
                "각주 컨트롤({})을 찾을 수 없습니다.",
                note_ref.control_idx
            ))
        })?;
    if note.is_endnote != is_endnote {
        return Err(ConsorsOfficeError::InvalidArgument(
            "각주 구분이 대상 컨트롤과 다릅니다.".to_string(),
        ));
    }
    note.paragraphs
        .get_mut(note_ref.note_para_idx)
        .ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(format!(
                "각주 문단({})을 찾을 수 없습니다.",
                note_ref.note_para_idx
            ))
        })
}

fn header_footer_paragraph<'a>(
    doc: &'a Document,
    section: usize,
    header_footer: &HwpHeaderFooterRef,
    para_idx: usize,
) -> Result<&'a Paragraph, ConsorsOfficeError> {
    let is_footer = match header_footer.kind.trim().to_ascii_lowercase().as_str() {
        "header" => false,
        "footer" => true,
        other => {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "머리말/꼬리말 구분({other})이 올바르지 않습니다."
            )))
        }
    };
    let sec = doc.sections.get(section).ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument(format!(
            "구역 인덱스({section})가 문서 범위를 벗어났습니다."
        ))
    })?;
    let list = if is_footer {
        &sec.footers
    } else {
        &sec.headers
    };
    let item = list.get(header_footer.outer_para_idx).ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument(format!(
            "머리말/꼬리말({})을 찾을 수 없습니다.",
            header_footer.outer_para_idx
        ))
    })?;
    item.paragraphs.get(para_idx).ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument(format!(
            "머리말/꼬리말 문단({para_idx})을 찾을 수 없습니다."
        ))
    })
}

fn header_footer_paragraph_mut<'a>(
    doc: &'a mut Document,
    section: usize,
    header_footer: &HwpHeaderFooterRef,
    para_idx: usize,
) -> Result<&'a mut Paragraph, ConsorsOfficeError> {
    let is_footer = match header_footer.kind.trim().to_ascii_lowercase().as_str() {
        "header" => false,
        "footer" => true,
        other => {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "머리말/꼬리말 구분({other})이 올바르지 않습니다."
            )))
        }
    };
    let sec = doc.sections.get_mut(section).ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument(format!(
            "구역 인덱스({section})가 문서 범위를 벗어났습니다."
        ))
    })?;
    let list = if is_footer {
        &mut sec.footers
    } else {
        &mut sec.headers
    };
    let item = list.get_mut(header_footer.outer_para_idx).ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument(format!(
            "머리말/꼬리말({})을 찾을 수 없습니다.",
            header_footer.outer_para_idx
        ))
    })?;
    item.paragraphs.get_mut(para_idx).ok_or_else(|| {
        ConsorsOfficeError::InvalidArgument(format!(
            "머리말/꼬리말 문단({para_idx})을 찾을 수 없습니다."
        ))
    })
}

fn equation_at(
    paragraph: &Paragraph,
    ordinal: usize,
) -> Result<&crate::hwp_engine::rhwp_compat::model::EquationObject, ConsorsOfficeError> {
    paragraph
        .runs
        .iter()
        .filter_map(|run| match &run.control {
            Some(InlineControl::Equation(eq)) => Some(eq),
            _ => None,
        })
        .nth(ordinal)
        .ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(format!(
                "수식 컨트롤({ordinal})을 찾을 수 없습니다."
            ))
        })
}

fn equation_at_mut(
    paragraph: &mut Paragraph,
    ordinal: usize,
) -> Result<&mut crate::hwp_engine::rhwp_compat::model::EquationObject, ConsorsOfficeError> {
    paragraph
        .runs
        .iter_mut()
        .filter_map(|run| match &mut run.control {
            Some(InlineControl::Equation(eq)) => Some(eq),
            _ => None,
        })
        .nth(ordinal)
        .ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(format!(
                "수식 컨트롤({ordinal})을 찾을 수 없습니다."
            ))
        })
}

fn equation_properties_of(
    eq: &crate::hwp_engine::rhwp_compat::model::EquationObject,
) -> HwpEquationProperties {
    HwpEquationProperties {
        script: eq.script.clone(),
        font_size: eq.base_size.raw(),
        color: eq.color.to_hwp_bgr(),
        width: eq.width.raw(),
        height: eq.height.raw(),
        treat_as_char: eq.treat_as_char,
        baseline: 0,
        font_name: String::new(),
    }
}

fn patch_color_ref(value: &Value) -> Option<crate::hwp_engine::rhwp_compat::ColorRef> {
    if let Some(raw) = value.as_u64() {
        return u32::try_from(raw)
            .ok()
            .map(crate::hwp_engine::rhwp_compat::ColorRef::from_hwp_bgr);
    }
    let map = value.as_object()?;
    let r = map.get("r")?.as_u64()?;
    let g = map.get("g")?.as_u64()?;
    let b = map.get("b")?.as_u64()?;
    if r > 255 || g > 255 || b > 255 {
        return None;
    }
    Some(crate::hwp_engine::rhwp_compat::ColorRef::rgb(
        r as u8, g as u8, b as u8,
    ))
}

fn apply_equation_patch(
    eq: &mut crate::hwp_engine::rhwp_compat::model::EquationObject,
    patch: &Value,
) -> Result<(), ConsorsOfficeError> {
    let Some(map) = patch.as_object() else {
        return Err(ConsorsOfficeError::InvalidArgument(
            "수식 속성 값은 JSON 객체여야 합니다.".to_string(),
        ));
    };
    for key in map.keys() {
        if !matches!(
            key.as_str(),
            "script" | "fontSize" | "color" | "treatAsChar" | "width" | "height"
        ) {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "지원하지 않는 수식 속성입니다: {key}"
            )));
        }
    }
    if let Some(script) = map.get("script") {
        let Some(script) = script.as_str() else {
            return Err(ConsorsOfficeError::InvalidArgument(
                "수식 스크립트는 문자열이어야 합니다.".to_string(),
            ));
        };
        if script.chars().count() > MAX_EQUATION_SCRIPT_LEN {
            return Err(ConsorsOfficeError::InvalidArgument(
                "수식 스크립트가 허용 길이를 초과했습니다.".to_string(),
            ));
        }
        eq.script = script.to_string();
    }
    if let Some(size) = map.get("fontSize") {
        let Some(size) = size.as_i64() else {
            return Err(ConsorsOfficeError::InvalidArgument(
                "수식 글자 크기는 정수여야 합니다.".to_string(),
            ));
        };
        if !(100..=12_700).contains(&size) {
            return Err(ConsorsOfficeError::InvalidArgument(
                "수식 글자 크기는 1pt 이상 127pt 이하여야 합니다.".to_string(),
            ));
        }
        eq.base_size = crate::hwp_engine::rhwp_compat::HwpUnit(size as i32);
    }
    if let Some(color) = map.get("color") {
        let Some(color) = patch_color_ref(color) else {
            return Err(ConsorsOfficeError::InvalidArgument(
                "수식 색상 값이 올바르지 않습니다.".to_string(),
            ));
        };
        eq.color = color;
    }
    if let Some(treat) = map.get("treatAsChar") {
        let Some(treat) = treat.as_bool() else {
            return Err(ConsorsOfficeError::InvalidArgument(
                "treatAsChar 값은 불리언이어야 합니다.".to_string(),
            ));
        };
        eq.treat_as_char = treat;
    }
    if let Some(width) = map.get("width") {
        let Some(width) = width.as_i64().and_then(|v| i32::try_from(v).ok()) else {
            return Err(ConsorsOfficeError::InvalidArgument(
                "수식 너비 값이 올바르지 않습니다.".to_string(),
            ));
        };
        if !(0..=1_000_000_000).contains(&width) {
            return Err(ConsorsOfficeError::InvalidArgument(
                "수식 너비 값이 허용 범위를 벗어났습니다.".to_string(),
            ));
        }
        eq.width = crate::hwp_engine::rhwp_compat::HwpUnit(width);
    }
    if let Some(height) = map.get("height") {
        let Some(height) = height.as_i64().and_then(|v| i32::try_from(v).ok()) else {
            return Err(ConsorsOfficeError::InvalidArgument(
                "수식 높이 값이 올바르지 않습니다.".to_string(),
            ));
        };
        if !(0..=1_000_000_000).contains(&height) {
            return Err(ConsorsOfficeError::InvalidArgument(
                "수식 높이 값이 허용 범위를 벗어났습니다.".to_string(),
            ));
        }
        eq.height = crate::hwp_engine::rhwp_compat::HwpUnit(height);
    }
    Ok(())
}

fn validate_field_text(
    label: &str,
    value: &str,
    max_chars: usize,
    allow_newlines: bool,
) -> Result<(), ConsorsOfficeError> {
    if value.chars().count() > max_chars {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "{label}은(는) {max_chars}자까지 입력할 수 있습니다."
        )));
    }
    let has_forbidden = value.chars().any(|c| {
        if allow_newlines && (c == '\n' || c == '\r') {
            false
        } else {
            c.is_control()
        }
    });
    if has_forbidden {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "{label}에 제어 문자를 넣을 수 없습니다."
        )));
    }
    Ok(())
}

fn wrap_mode_from_str(value: &str) -> Option<TextWrapMode> {
    match value.trim().to_ascii_lowercase().as_str() {
        "square" => Some(TextWrapMode::Square),
        "tight" => Some(TextWrapMode::Tight),
        "through" => Some(TextWrapMode::Through),
        "topandbottom" | "takepiace" | "takeplace" => Some(TextWrapMode::TopAndBottom),
        "behindtext" => Some(TextWrapMode::BehindText),
        "infrontoftext" => Some(TextWrapMode::InFrontOfText),
        _ => None,
    }
}

fn wrap_mode_name(mode: TextWrapMode) -> &'static str {
    match mode {
        TextWrapMode::Square => "Square",
        TextWrapMode::Tight => "Tight",
        TextWrapMode::Through => "Through",
        TextWrapMode::TopAndBottom => "TopAndBottom",
        TextWrapMode::BehindText => "BehindText",
        TextWrapMode::InFrontOfText => "InFrontOfText",
    }
}

fn object_ext_entry(raw: Option<&Value>) -> BTreeMap<String, Value> {
    raw.and_then(Value::as_object)
        .map(|map| {
            map.iter()
                .map(|(key, value)| (key.clone(), value.clone()))
                .collect()
        })
        .unwrap_or_default()
}

fn store_object_ext(
    object_props: &mut BTreeMap<String, Value>,
    key: &str,
    ext: BTreeMap<String, Value>,
) {
    if ext.is_empty() {
        object_props.remove(key);
    } else {
        object_props.insert(key.to_string(), Value::Object(ext.into_iter().collect()));
    }
}

fn picture_ext_keys(target_is_emf: bool) -> Vec<&'static str> {
    if target_is_emf {
        PICTURE_EXT_KEYS
            .iter()
            .copied()
            .chain(EMF_COMPAT_EXT_KEYS.iter().copied())
            .collect()
    } else {
        PICTURE_EXT_KEYS.to_vec()
    }
}

fn nth_picture_control(paragraph: &Paragraph, ci: usize) -> Option<&InlineControl> {
    paragraph
        .runs
        .iter()
        .filter_map(|run| run.control.as_ref())
        .filter(|control| matches!(control, InlineControl::Picture(_) | InlineControl::Emf(_)))
        .nth(ci)
}

fn nth_picture_control_mut(paragraph: &mut Paragraph, ci: usize) -> Option<&mut InlineControl> {
    paragraph
        .runs
        .iter_mut()
        .filter_map(|run| run.control.as_mut())
        .filter(|control| matches!(control, InlineControl::Picture(_) | InlineControl::Emf(_)))
        .nth(ci)
}

fn picture_props_for_control(control: &InlineControl, ext: Option<&Value>) -> Option<Value> {
    match control {
        InlineControl::Picture(picture) => Some(picture_props_json(picture, ext)),
        InlineControl::Emf(emf) => Some(emf_props_json(emf, ext)),
        _ => None,
    }
}

fn apply_picture_control_patch(
    control: &mut InlineControl,
    patch: &Value,
) -> Result<(), ConsorsOfficeError> {
    match control {
        InlineControl::Picture(picture) => apply_picture_patch(picture, patch),
        InlineControl::Emf(emf) => apply_emf_patch(emf, patch),
        _ => Err(ConsorsOfficeError::InvalidArgument(
            "그림 컨트롤을 찾을 수 없습니다.".to_string(),
        )),
    }
}

fn emf_props_json(
    emf: &crate::hwp_engine::rhwp_compat::model::EmfObject,
    ext: Option<&Value>,
) -> Value {
    let width = emf.width.raw();
    let height = emf.height.raw();
    let mut map = object_props_map(&[
        serde_json::json!({
            "width": width,
            "height": height,
            "treatAsChar": false,
            "vertRelTo": "Para",
            "vertAlign": "Top",
            "horzRelTo": "Column",
            "horzAlign": "Left",
            "vertOffset": 0,
            "horzOffset": 0,
            "textWrap": "TopAndBottom",
            "restrictInPage": true,
            "allowOverlap": false,
            "sizeProtect": false,
            "brightness": 0,
            "contrast": 0,
            "effect": "RealPic",
            "transparency": 0,
            "description": "",
        }),
        serde_json::json!({
            "rotationAngle": 0,
            "horzFlip": false,
            "vertFlip": false,
            "originalWidth": width,
            "originalHeight": height,
            "cropLeft": 0,
            "cropTop": 0,
            "cropRight": 0,
            "cropBottom": 0,
            "paddingLeft": 0,
            "paddingTop": 0,
            "paddingRight": 0,
            "paddingBottom": 0,
            "outerMarginLeft": 0,
            "outerMarginTop": 0,
            "outerMarginRight": 0,
            "outerMarginBottom": 0,
            "borderColor": 0,
            "borderWidth": 0,
        }),
        serde_json::json!({
            "hasCaption": false,
            "captionDirection": "Bottom",
            "captionVertAlign": "Top",
            "captionWidth": 0,
            "captionSpacing": 0,
            "captionMaxWidth": 0,
            "captionIncludeMargin": false,
            "captionText": "",
        }),
        serde_json::json!({
            "shadowType": 0,
            "shadowColor": 0,
            "shadowOffsetX": 0,
            "shadowOffsetY": 0,
            "shadowTransparency": 0,
            "reflectionEnabled": false,
            "reflectionSize": 0,
            "reflectionDistance": 0,
            "glowEnabled": false,
            "glowColor": 0,
            "glowTransparency": 0,
            "glowSize": 0,
            "softEdgeEnabled": false,
            "softEdgeSize": 0,
        }),
    ]);
    overlay_ext(&mut map, ext);
    Value::Object(map)
}

fn apply_emf_patch(
    emf: &mut crate::hwp_engine::rhwp_compat::model::EmfObject,
    patch: &Value,
) -> Result<(), ConsorsOfficeError> {
    if let Some(width) = patch_hwp_unit(patch, "width")? {
        emf.width = width;
    }
    if let Some(height) = patch_hwp_unit(patch, "height")? {
        emf.height = height;
    }
    Ok(())
}

/// Keeps the EMF compatibility values stable when an HWP5 round-trip turns the legacy EMF
/// record into a picture object with different native defaults.
fn ensure_emf_compat_defaults(ext: &mut BTreeMap<String, Value>) {
    ext.entry("treatAsChar".to_string())
        .or_insert(Value::Bool(false));
    ext.entry("textWrap".to_string())
        .or_insert_with(|| Value::from("TopAndBottom"));
    ext.entry("description".to_string())
        .or_insert_with(|| Value::from(""));
}

/// Maps the combined shape/text-box ordinal used by the dialog to `(kind, kind ordinal)`.
fn shape_target(paragraph: &Paragraph, ci: usize) -> Option<(&'static str, usize)> {
    let shape_count = paragraph
        .runs
        .iter()
        .filter(|run| matches!(run.control, Some(InlineControl::Shape(_))))
        .count();
    if ci < shape_count {
        return Some(("shape", ci));
    }
    let textbox_ordinal = ci.saturating_sub(shape_count);
    let textbox_count = paragraph
        .runs
        .iter()
        .filter(|run| matches!(run.control, Some(InlineControl::TextBox(_))))
        .count();
    (textbox_ordinal < textbox_count).then_some(("textbox", textbox_ordinal))
}

fn nth_shape_control<'a>(
    paragraph: &'a Paragraph,
    kind: &'static str,
    ordinal: usize,
) -> Option<&'a InlineControl> {
    paragraph
        .runs
        .iter()
        .filter_map(|run| run.control.as_ref())
        .filter(|control| match kind {
            "shape" => matches!(control, InlineControl::Shape(_)),
            "textbox" => matches!(control, InlineControl::TextBox(_)),
            _ => false,
        })
        .nth(ordinal)
}

fn nth_shape_control_mut<'a>(
    paragraph: &'a mut Paragraph,
    kind: &'static str,
    ordinal: usize,
) -> Option<&'a mut InlineControl> {
    paragraph
        .runs
        .iter_mut()
        .filter_map(|run| run.control.as_mut())
        .filter(|control| match kind {
            "shape" => matches!(control, InlineControl::Shape(_)),
            "textbox" => matches!(control, InlineControl::TextBox(_)),
            _ => false,
        })
        .nth(ordinal)
}

fn shape_props_for_control(control: &InlineControl, ext: Option<&Value>) -> Option<Value> {
    match control {
        InlineControl::Shape(shape) => Some(shape_props_json(shape, ext)),
        InlineControl::TextBox(text_box) => Some(textbox_props_json(text_box, ext)),
        _ => None,
    }
}

fn apply_shape_control_patch(
    control: &mut InlineControl,
    patch: &Value,
) -> Result<(), ConsorsOfficeError> {
    match control {
        InlineControl::Shape(shape) => apply_shape_patch(shape, patch),
        InlineControl::TextBox(text_box) => apply_textbox_patch(text_box, patch),
        _ => Err(ConsorsOfficeError::InvalidArgument(
            "도형 컨트롤을 찾을 수 없습니다.".to_string(),
        )),
    }
}

fn memo_matches_cell_path(memo: &HwpMemo, path: &[HwpMemoPathEntry]) -> bool {
    let existing = memo.path.as_deref().unwrap_or(&[]);
    if existing.len() != path.len() {
        return false;
    }
    existing.iter().zip(path).all(|(a, b)| a == b)
}

fn object_props_map(parts: &[Value]) -> serde_json::Map<String, Value> {
    let mut map = serde_json::Map::new();
    for part in parts {
        if let Some(entries) = part.as_object() {
            for (key, value) in entries {
                map.insert(key.clone(), value.clone());
            }
        }
    }
    map
}

fn default_picture_props_json(pic: &crate::hwp_engine::rhwp_compat::model::PictureObject) -> Value {
    let width = pic.width.raw();
    let height = pic.height.raw();
    let map = object_props_map(&[
        serde_json::json!({
            "width": width,
            "height": height,
            "treatAsChar": pic.treat_as_char,
            "vertRelTo": "Para",
            "vertAlign": "Top",
            "horzRelTo": "Column",
            "horzAlign": "Left",
            "vertOffset": 0,
            "horzOffset": 0,
            "textWrap": wrap_mode_name(pic.wrap_mode),
            "restrictInPage": true,
            "allowOverlap": false,
            "sizeProtect": false,
            "brightness": 0,
            "contrast": 0,
            "effect": "RealPic",
            "transparency": 0,
            "description": pic.alt_text.clone(),
        }),
        serde_json::json!({
            "rotationAngle": 0,
            "horzFlip": false,
            "vertFlip": false,
            "originalWidth": width,
            "originalHeight": height,
            "cropLeft": 0,
            "cropTop": 0,
            "cropRight": 0,
            "cropBottom": 0,
            "paddingLeft": 0,
            "paddingTop": 0,
            "paddingRight": 0,
            "paddingBottom": 0,
            "outerMarginLeft": 0,
            "outerMarginTop": 0,
            "outerMarginRight": 0,
            "outerMarginBottom": 0,
            "borderColor": 0,
            "borderWidth": 0,
        }),
        serde_json::json!({
            "hasCaption": false,
            "captionDirection": "Bottom",
            "captionVertAlign": "Top",
            "captionWidth": 0,
            "captionSpacing": 0,
            "captionMaxWidth": 0,
            "captionIncludeMargin": false,
            "captionText": "",
        }),
        serde_json::json!({
            "shadowType": 0,
            "shadowColor": 0,
            "shadowOffsetX": 0,
            "shadowOffsetY": 0,
            "shadowTransparency": 0,
            "reflectionEnabled": false,
            "reflectionSize": 0,
            "reflectionDistance": 0,
            "glowEnabled": false,
            "glowColor": 0,
            "glowTransparency": 0,
            "glowSize": 0,
            "softEdgeEnabled": false,
            "softEdgeSize": 0,
        }),
    ]);
    Value::Object(map)
}

fn picture_props_json(
    pic: &crate::hwp_engine::rhwp_compat::model::PictureObject,
    ext: Option<&Value>,
) -> Value {
    let mut map = default_picture_props_json(pic)
        .as_object()
        .cloned()
        .unwrap_or_default();
    overlay_ext(&mut map, ext);
    Value::Object(map)
}

fn default_shape_props_json(shape: &crate::hwp_engine::rhwp_compat::model::ShapeObject) -> Value {
    let map = object_props_map(&[
        serde_json::json!({
            "width": shape.width.raw(),
            "height": shape.height.raw(),
            "treatAsChar": shape.treat_as_char,
            "vertRelTo": "Para",
            "vertAlign": "Top",
            "horzRelTo": "Column",
            "horzAlign": "Left",
            "vertOffset": if shape.treat_as_char { 0 } else { shape.y_offset.raw() },
            "horzOffset": if shape.treat_as_char { 0 } else { shape.x_offset.raw() },
            "textWrap": wrap_mode_name(shape.wrap_mode),
            "sizeProtect": false,
            "restrictInPage": true,
            "allowOverlap": false,
            "rotationAngle": 0,
            "horzFlip": false,
            "vertFlip": false,
        }),
        serde_json::json!({
            "outerMarginLeft": 0,
            "outerMarginTop": 0,
            "outerMarginRight": 0,
            "outerMarginBottom": 0,
            "borderColor": shape.stroke_color.to_hwp_bgr(),
            "borderWidth": shape.stroke_width.raw(),
            "borderAttr": 0,
            "borderOutlineStyle": 0,
            "lineType": if shape.stroke_width.raw() > 0 { 1 } else { 0 },
            "lineEndShape": 0,
            "arrowStart": 0,
            "arrowEnd": 0,
            "arrowStartSize": 0,
            "arrowEndSize": 0,
            "tbMarginLeft": 510,
            "tbMarginRight": 510,
            "tbMarginTop": 141,
            "tbMarginBottom": 141,
            "tbVerticalAlign": "Top",
        }),
        serde_json::json!({
            "hasCaption": false,
            "captionDirection": "Bottom",
            "captionVertAlign": "Top",
            "captionWidth": 0,
            "captionSpacing": 0,
            "captionMaxWidth": 0,
            "captionIncludeMargin": false,
            "captionText": "",
        }),
        serde_json::json!({
            "fillType": if shape.fill_color.is_some() { "solid" } else { "none" },
            "fillBgColor": shape.fill_color.map(|c| c.to_hwp_bgr()).unwrap_or(0),
            "fillPatColor": 0,
            "fillPatType": -1,
            "fillAlpha": 255,
            "gradientType": 1,
            "gradientAngle": 0,
            "gradientCenterX": 50,
            "gradientCenterY": 50,
            "gradientBlur": 0,
            "gradientStartColor": 16_777_215u32,
            "gradientEndColor": 0,
            "roundRate": 0,
        }),
        serde_json::json!({
            "shadowType": 0,
            "shadowColor": 0,
            "shadowOffsetX": 0,
            "shadowOffsetY": 0,
            "shadowTransparency": 0,
            "reflectionEnabled": false,
            "reflectionSize": 0,
            "reflectionDistance": 0,
            "glowEnabled": false,
            "glowColor": 0,
            "glowTransparency": 0,
            "glowSize": 0,
            "softEdgeEnabled": false,
            "softEdgeSize": 0,
            "description": "",
        }),
    ]);
    Value::Object(map)
}

fn shape_props_json(
    shape: &crate::hwp_engine::rhwp_compat::model::ShapeObject,
    ext: Option<&Value>,
) -> Value {
    let mut map = default_shape_props_json(shape)
        .as_object()
        .cloned()
        .unwrap_or_default();
    overlay_ext(&mut map, ext);
    Value::Object(map)
}

fn textbox_props_json(
    tb: &crate::hwp_engine::rhwp_compat::model::TextBoxObject,
    ext: Option<&Value>,
) -> Value {
    let mut map = object_props_map(&[
        serde_json::json!({
            "width": tb.width.raw(),
            "height": tb.height.raw(),
            "treatAsChar": tb.treat_as_char,
            "vertRelTo": "Para",
            "vertAlign": "Top",
            "horzRelTo": "Column",
            "horzAlign": "Left",
            "vertOffset": 0,
            "horzOffset": 0,
            "textWrap": wrap_mode_name(tb.wrap_mode),
            "sizeProtect": false,
            "restrictInPage": true,
            "allowOverlap": false,
            "rotationAngle": 0,
            "horzFlip": false,
            "vertFlip": false,
        }),
        serde_json::json!({
            "outerMarginLeft": 0,
            "outerMarginTop": 0,
            "outerMarginRight": 0,
            "outerMarginBottom": 0,
            "tbMarginLeft": 510,
            "tbMarginRight": 510,
            "tbMarginTop": 141,
            "tbMarginBottom": 141,
            "tbVerticalAlign": "Top",
            "hasCaption": false,
            "captionDirection": "Bottom",
            "captionVertAlign": "Top",
            "captionWidth": 0,
            "captionSpacing": 0,
            "captionMaxWidth": 0,
            "captionIncludeMargin": false,
            "captionText": "",
        }),
        serde_json::json!({
            "borderColor": 0,
            "borderWidth": 0,
            "borderAttr": 0,
            "borderOutlineStyle": 0,
            "lineType": 0,
            "lineEndShape": 0,
            "arrowStart": 0,
            "arrowEnd": 0,
            "arrowStartSize": 0,
            "arrowEndSize": 0,
            "fillType": "none",
            "fillBgColor": 0,
            "fillPatColor": 0,
            "fillPatType": -1,
            "fillAlpha": 255,
        }),
        serde_json::json!({
            "gradientType": 1,
            "gradientAngle": 0,
            "gradientCenterX": 50,
            "gradientCenterY": 50,
            "gradientBlur": 0,
            "gradientStartColor": 16_777_215u32,
            "gradientEndColor": 0,
            "roundRate": 0,
            "shadowType": 0,
            "shadowColor": 0,
            "shadowOffsetX": 0,
            "shadowOffsetY": 0,
            "shadowTransparency": 0,
            "reflectionEnabled": false,
            "reflectionSize": 0,
            "reflectionDistance": 0,
            "glowEnabled": false,
            "glowColor": 0,
            "glowTransparency": 0,
            "glowSize": 0,
            "softEdgeEnabled": false,
            "softEdgeSize": 0,
            "description": "",
        }),
    ]);
    overlay_ext(&mut map, ext);
    Value::Object(map)
}

fn patch_hwp_unit(
    patch: &Value,
    key: &str,
) -> Result<Option<crate::hwp_engine::rhwp_compat::HwpUnit>, ConsorsOfficeError> {
    let Some(raw) = patch.get(key) else {
        return Ok(None);
    };
    let Some(value) = raw.as_i64() else {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "{key} 값은 정수여야 합니다."
        )));
    };
    let value = i32::try_from(value).map_err(|_| {
        ConsorsOfficeError::InvalidArgument(format!("{key} 값이 허용 범위를 벗어났습니다."))
    })?;
    if !(0..=1_000_000_000).contains(&value) {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "{key} 값이 허용 범위를 벗어났습니다."
        )));
    }
    Ok(Some(crate::hwp_engine::rhwp_compat::HwpUnit(value)))
}

fn patch_bool(patch: &Value, key: &str) -> Option<bool> {
    patch.get(key).and_then(Value::as_bool)
}

fn patch_wrap(patch: &Value) -> Option<TextWrapMode> {
    patch
        .get("textWrap")
        .and_then(Value::as_str)
        .and_then(wrap_mode_from_str)
}

fn patch_color(patch: &Value, key: &str) -> Option<crate::hwp_engine::rhwp_compat::ColorRef> {
    patch
        .get(key)
        .and_then(Value::as_u64)
        .and_then(|value| u32::try_from(value).ok())
        .map(crate::hwp_engine::rhwp_compat::ColorRef::from_hwp_bgr)
}

fn apply_picture_patch(
    pic: &mut crate::hwp_engine::rhwp_compat::model::PictureObject,
    patch: &Value,
) -> Result<(), ConsorsOfficeError> {
    if let Some(width) = patch_hwp_unit(patch, "width")? {
        pic.width = width;
    }
    if let Some(height) = patch_hwp_unit(patch, "height")? {
        pic.height = height;
    }
    if let Some(treat_as_char) = patch_bool(patch, "treatAsChar") {
        pic.treat_as_char = treat_as_char;
    }
    if let Some(mode) = patch_wrap(patch) {
        pic.wrap_mode = mode;
    }
    if let Some(description) = patch.get("description").and_then(Value::as_str) {
        validate_field_text("개체 설명", description, 10_000, true)?;
        pic.alt_text = description.to_string();
    }
    Ok(())
}

fn apply_shape_patch(
    shape: &mut crate::hwp_engine::rhwp_compat::model::ShapeObject,
    patch: &Value,
) -> Result<(), ConsorsOfficeError> {
    if let Some(width) = patch_hwp_unit(patch, "width")? {
        shape.width = width;
    }
    if let Some(height) = patch_hwp_unit(patch, "height")? {
        shape.height = height;
    }
    if let Some(treat_as_char) = patch_bool(patch, "treatAsChar") {
        shape.treat_as_char = treat_as_char;
    }
    if let Some(mode) = patch_wrap(patch) {
        shape.wrap_mode = mode;
    }
    if let Some(offset) = patch.get("horzOffset").and_then(Value::as_i64) {
        if let Ok(offset) = i32::try_from(offset) {
            shape.x_offset = crate::hwp_engine::rhwp_compat::HwpUnit(offset);
        }
    }
    if let Some(offset) = patch.get("vertOffset").and_then(Value::as_i64) {
        if let Ok(offset) = i32::try_from(offset) {
            shape.y_offset = crate::hwp_engine::rhwp_compat::HwpUnit(offset);
        }
    }
    if let Some(color) = patch_color(patch, "borderColor") {
        shape.stroke_color = color;
    }
    if let Some(width) = patch_hwp_unit(patch, "borderWidth")? {
        shape.stroke_width = width;
    }
    if let Some(fill_type) = patch.get("fillType").and_then(Value::as_str) {
        match fill_type {
            "none" => shape.fill_color = None,
            "solid" | "gradient" => {
                let color = patch_color(patch, "fillBgColor")
                    .or(shape.fill_color)
                    .unwrap_or(crate::hwp_engine::rhwp_compat::ColorRef::BLACK);
                shape.fill_color = Some(color);
            }
            _ => {}
        }
    } else if let Some(color) = patch_color(patch, "fillBgColor") {
        shape.fill_color = Some(color);
    }
    Ok(())
}

fn apply_textbox_patch(
    tb: &mut crate::hwp_engine::rhwp_compat::model::TextBoxObject,
    patch: &Value,
) -> Result<(), ConsorsOfficeError> {
    if let Some(width) = patch_hwp_unit(patch, "width")? {
        tb.width = width;
    }
    if let Some(height) = patch_hwp_unit(patch, "height")? {
        tb.height = height;
    }
    if let Some(treat_as_char) = patch_bool(patch, "treatAsChar") {
        tb.treat_as_char = treat_as_char;
    }
    if let Some(mode) = patch_wrap(patch) {
        tb.wrap_mode = mode;
    }
    Ok(())
}

/// Adds field ids, visible ranges and ClickHere/hyperlink metadata to the engine control entries.
fn field_kind_name(kind: &FieldKind) -> String {
    match kind {
        FieldKind::ClickHere => "click_here".to_string(),
        FieldKind::Hyperlink => "hyperlink".to_string(),
        FieldKind::Bookmark => "bookmark".to_string(),
        FieldKind::Formula => "formula".to_string(),
        FieldKind::Date => "date".to_string(),
        FieldKind::PageNum => "page_num".to_string(),
        FieldKind::Unknown(kind) => kind.clone(),
    }
}

fn field_id_at(
    occurrences: &[FieldOccurrence],
    section: usize,
    para: usize,
    path: &[HwpCellPathStep],
    run_index: usize,
) -> Option<u64> {
    occurrences
        .iter()
        .position(|occ| {
            occ.section == section
                && occ.para == para
                && occ.path == path
                && occ.run_index == run_index
        })
        .map(|idx| (idx + 1) as u64)
}

fn insert_field_metadata(
    map: &mut serde_json::Map<String, Value>,
    field: &FieldControl,
    field_id: u64,
    field_index: usize,
    start: usize,
    end: usize,
) {
    map.insert("fieldId".to_string(), Value::from(field_id));
    map.insert("fieldIndex".to_string(), Value::from(field_index));
    map.insert("charStart".to_string(), Value::from(start as u64));
    map.insert("charEnd".to_string(), Value::from(end as u64));
    match field.kind {
        FieldKind::ClickHere => {
            let (name, guide, memo, editable) = clickhere_meta(field);
            let is_guide = is_unmodified_clickhere_text(field, &guide);
            map.insert("name".to_string(), Value::from(name));
            map.insert("guide".to_string(), Value::from(guide));
            map.insert("memo".to_string(), Value::from(memo));
            map.insert("editable".to_string(), Value::Bool(editable));
            map.insert("isGuide".to_string(), Value::Bool(is_guide));
        }
        FieldKind::Hyperlink => {
            let raw = if !field.command.is_empty() {
                field.command.clone()
            } else {
                field.name.clone()
            };
            let bookmark = raw.strip_prefix('?').map(ToOwned::to_owned);
            map.insert("uri".to_string(), Value::from(raw));
            if let Some(bookmark) = bookmark {
                map.insert("bookmark".to_string(), Value::from(bookmark));
            }
        }
        _ => {}
    }
}

/// Adds field ids, visible ranges and ClickHere/hyperlink metadata to the engine control
/// entries for a body paragraph.
fn enrich_field_controls(
    controls: &mut Value,
    doc: &Document,
    section: usize,
    para: usize,
    occurrences: &[FieldOccurrence],
) {
    let Some(entries) = controls.as_array_mut() else {
        return;
    };
    let Some(paragraph) = doc
        .sections
        .get(section)
        .and_then(|sec| sec.paragraphs.get(para))
    else {
        return;
    };
    let mut run_iter = paragraph.runs.iter().enumerate();
    let mut cursor = 0usize;
    let mut field_index = 0usize;
    for entry in entries.iter_mut() {
        let (run_index, run) = loop {
            let Some((run_index, run)) = run_iter.next() else {
                return;
            };
            if run.control.is_some() {
                break (run_index, run);
            }
            cursor += run.text.chars().count();
        };
        cursor += run.text.chars().count();
        let Some(ctrl) = &run.control else {
            continue;
        };
        let display = match ctrl {
            InlineControl::Field(field) => field_display_text(field),
            InlineControl::Equation(eq) => eq.script.clone(),
            InlineControl::Footnote(note) => format!("[{}]", note.number),
            InlineControl::TextBox(tb) => {
                let mut seed = String::new();
                plain_paragraphs_len(&tb.paragraphs, &mut seed);
                seed
            }
            InlineControl::Shape(shape) => {
                let mut seed = String::new();
                plain_paragraphs_len(&shape.paragraphs, &mut seed);
                seed
            }
            InlineControl::Tab => "\t".to_string(),
            InlineControl::LineBreak => "\n".to_string(),
            _ => String::new(),
        };
        let start = cursor;
        let end = cursor.saturating_add(display.chars().count());
        cursor = end;
        let Some(map) = entry.as_object_mut() else {
            continue;
        };
        let InlineControl::Field(field) = ctrl else {
            continue;
        };
        let field_id = field_id_at(occurrences, section, para, &[], run_index)
            .or_else(|| {
                map.get("fieldId")
                    .and_then(Value::as_u64)
                    .filter(|id| *id > 0)
            })
            .unwrap_or((field_index + 1) as u64);
        insert_field_metadata(map, field, field_id, field_index, start, end);
        field_index += 1;
    }
}

#[derive(Clone, Copy)]
enum NestedCacheScope {
    Cell,
    HeaderFooter,
}

#[allow(
    clippy::too_many_arguments,
    reason = "nested cache control builder threads budgets"
)]
fn paragraph_controls_json(
    para: &Paragraph,
    section: usize,
    outer_para: usize,
    path: &[HwpCellPathStep],
    occurrences: &[FieldOccurrence],
) -> Value {
    paragraph_controls_json_with(
        para,
        section,
        outer_para,
        path,
        occurrences,
        None,
        &mut 0usize,
        &mut false,
        0,
    )
}

#[allow(
    clippy::too_many_arguments,
    reason = "cache enrichment threads session, document, object props and budgets"
)]
fn paragraph_controls_json_with(
    para: &Paragraph,
    section: usize,
    outer_para: usize,
    path: &[HwpCellPathStep],
    occurrences: &[FieldOccurrence],
    enrich: Option<(
        &EditorSession,
        &Document,
        &BTreeMap<String, Value>,
        NestedCacheScope,
    )>,
    total_tables_cached: &mut usize,
    truncated: &mut bool,
    depth: usize,
) -> Value {
    let mut out: Vec<Value> = Vec::new();
    let mut cursor = 0usize;
    let mut table_ord = 0usize;
    let mut field_index = 0usize;
    let mut picture_ord = 0usize;
    let mut shape_ord = 0usize;
    let mut textbox_ord = 0usize;
    let nested_ext = |kind: &'static str, ordinal: usize| -> Option<Value> {
        let (_, doc, props, scope) = enrich?;
        nested_cache_ext(doc, props, scope, section, para, kind, ordinal).cloned()
    };
    for (run_index, run) in para.runs.iter().enumerate() {
        if run.control.is_none() {
            cursor += run.text.chars().count();
            continue;
        }
        if !run.text.is_empty() {
            cursor += run.text.chars().count();
        }
        let offset = cursor;
        let Some(ctrl) = &run.control else {
            continue;
        };
        let mut entry = match ctrl {
            InlineControl::Footnote(note) => {
                let body = note
                    .paragraphs
                    .iter()
                    .map(Paragraph::plain_text)
                    .collect::<Vec<_>>()
                    .join("\n");
                let mut map = object_props_map(&[serde_json::json!({
                    "kind": if note.is_endnote { "endnote" } else { "footnote" },
                    "char_offset": offset,
                    "number": note.number,
                    "is_endnote": note.is_endnote,
                    "text": body,
                })]);
                let note_paragraphs: Vec<Value> = note
                    .paragraphs
                    .iter()
                    .map(|p| {
                        serde_json::json!({
                            "text": p.plain_text(),
                            "controls": paragraph_controls_json(
                                p,
                                section,
                                outer_para,
                                path,
                                occurrences,
                            ),
                        })
                    })
                    .collect();
                map.insert("paragraphs".to_string(), Value::Array(note_paragraphs));
                Value::Object(map)
            }
            InlineControl::Table(tbl) => {
                let idx = table_ord;
                table_ord += 1;
                serde_json::json!({
                    "kind": "table",
                    "char_offset": offset,
                    "table_index": idx,
                    "rows": tbl.rows.len(),
                    "cols": tbl.col_count,
                })
            }
            InlineControl::Picture(pic) => {
                let ordinal = picture_ord;
                picture_ord += 1;
                let ext = nested_ext("picture", ordinal);
                let mut map = object_props_map(&[serde_json::json!({
                    "kind": "picture",
                    "char_offset": offset,
                    "bin_item_id": pic.bin_item_id,
                    "width_mm": (pic.width.to_mm() * 100.0).round() / 100.0,
                    "height_mm": (pic.height.to_mm() * 100.0).round() / 100.0,
                    "alt_text": pic.alt_text,
                })]);
                map.insert(
                    "pictureProps".to_string(),
                    picture_props_json(pic, ext.as_ref()),
                );
                Value::Object(map)
            }
            InlineControl::Field(field) => {
                let mut map = object_props_map(&[serde_json::json!({
                    "kind": "field",
                    "char_offset": offset,
                    "field_kind": field_kind_name(&field.kind),
                    "name": field.name,
                    "command": field.command,
                    "text": field.text,
                })]);
                if let Some(field_id) =
                    field_id_at(occurrences, section, outer_para, path, run_index)
                {
                    let display = field_display_text(field);
                    insert_field_metadata(
                        &mut map,
                        field,
                        field_id,
                        field_index,
                        offset,
                        offset.saturating_add(display.chars().count()),
                    );
                }
                if matches!(field.kind, FieldKind::Hyperlink) {
                    // Nested paragraphs get their own field ordinal for UI convenience.
                }
                field_index += 1;
                Value::Object(map)
            }
            InlineControl::Shape(shape) => {
                let ordinal = shape_ord;
                shape_ord += 1;
                let ext = nested_ext("shape", ordinal);
                let mut map = object_props_map(&[serde_json::json!({
                    "kind": "shape",
                    "char_offset": offset,
                    "width_mm": (shape.width.to_mm() * 100.0).round() / 100.0,
                    "height_mm": (shape.height.to_mm() * 100.0).round() / 100.0,
                })]);
                map.insert(
                    "shapeProps".to_string(),
                    shape_props_json(shape, ext.as_ref()),
                );
                if let Some((inner, doc, props, scope)) = enrich {
                    if !shape.paragraphs.is_empty() {
                        let data = build_paragraph_data(
                            inner,
                            doc,
                            &shape.paragraphs,
                            section,
                            outer_para,
                            path,
                            occurrences,
                            props,
                            scope,
                            total_tables_cached,
                            truncated,
                            depth,
                        );
                        map.insert("paragraphData".to_string(), data);
                    }
                }
                Value::Object(map)
            }
            InlineControl::Equation(eq) => serde_json::json!({
                "kind": "equation",
                "char_offset": offset,
                "script": eq.script,
                "fontSize": eq.base_size.raw(),
                "color": eq.color.to_hwp_bgr(),
                "width": eq.width.raw(),
                "height": eq.height.raw(),
                "treatAsChar": eq.treat_as_char,
                "baseline": 0,
                "fontName": "",
            }),
            InlineControl::TextBox(tb) => {
                let ordinal = textbox_ord;
                textbox_ord += 1;
                let ext = nested_ext("textbox", ordinal);
                let mut map = object_props_map(&[serde_json::json!({
                    "kind": "textbox",
                    "char_offset": offset,
                    "text": tb.paragraphs.iter().map(Paragraph::plain_text).collect::<Vec<_>>().join("\n"),
                })]);
                map.insert(
                    "shapeProps".to_string(),
                    textbox_props_json(tb, ext.as_ref()),
                );
                if let Some((inner, doc, props, scope)) = enrich {
                    if !tb.paragraphs.is_empty() {
                        let data = build_paragraph_data(
                            inner,
                            doc,
                            &tb.paragraphs,
                            section,
                            outer_para,
                            path,
                            occurrences,
                            props,
                            scope,
                            total_tables_cached,
                            truncated,
                            depth,
                        );
                        map.insert("paragraphData".to_string(), data);
                    }
                }
                Value::Object(map)
            }
            InlineControl::Chart(ch) => serde_json::json!({
                "kind": "chart",
                "char_offset": offset,
                "title": ch.title,
            }),
            InlineControl::Emf(emf) => {
                let ordinal = picture_ord;
                picture_ord += 1;
                let ext = nested_ext("picture", ordinal);
                let mut map = object_props_map(&[serde_json::json!({
                    "kind": "emf",
                    "char_offset": offset,
                    "bin_item_id": emf.bin_item_id,
                })]);
                map.insert(
                    "pictureProps".to_string(),
                    emf_props_json(emf, ext.as_ref()),
                );
                Value::Object(map)
            }
            InlineControl::Tab => serde_json::json!({ "kind": "tab", "char_offset": offset }),
            InlineControl::LineBreak => {
                serde_json::json!({ "kind": "line_break", "char_offset": offset })
            }
            InlineControl::PageBreak => {
                serde_json::json!({ "kind": "page_break", "char_offset": offset })
            }
            InlineControl::ColumnBreak => {
                serde_json::json!({ "kind": "column_break", "char_offset": offset })
            }
        };
        if let Some(map) = entry.as_object_mut() {
            map.entry("char_offset".to_string())
                .or_insert_with(|| Value::from(offset));
        }
        out.push(entry);
    }
    Value::Array(out)
}

fn nested_cache_ext<'a>(
    doc: &'a Document,
    props: &'a BTreeMap<String, Value>,
    scope: NestedCacheScope,
    section: usize,
    para: &Paragraph,
    kind: &'static str,
    ordinal: usize,
) -> Option<&'a Value> {
    let key = match scope {
        NestedCacheScope::Cell => nested_cell_object_key(doc, section, para, kind, ordinal),
        NestedCacheScope::HeaderFooter => {
            nested_header_footer_object_key(doc, section, para, kind, ordinal)
        }
    }?;
    props.get(&key)
}

#[allow(
    clippy::too_many_arguments,
    reason = "nested paragraph cache threads session, document, props and budgets"
)]
fn build_paragraph_data(
    inner: &EditorSession,
    doc: &Document,
    paragraphs: &[Paragraph],
    section: usize,
    outer_para: usize,
    path: &[HwpCellPathStep],
    occurrences: &[FieldOccurrence],
    object_props: &BTreeMap<String, Value>,
    scope: NestedCacheScope,
    total_tables_cached: &mut usize,
    truncated: &mut bool,
    depth: usize,
) -> Value {
    if depth > 16 {
        *truncated = true;
        return Value::Array(Vec::new());
    }
    let mut out = Vec::with_capacity(paragraphs.len());
    for paragraph in paragraphs {
        let controls = paragraph_controls_json_with(
            paragraph,
            section,
            outer_para,
            path,
            occurrences,
            Some((inner, doc, object_props, scope)),
            total_tables_cached,
            truncated,
            depth,
        );
        let mut tables: Vec<Value> = Vec::new();
        let mut table_ord = 0usize;
        for run in &paragraph.runs {
            if let Some(InlineControl::Table(table)) = &run.control {
                if *total_tables_cached < MAX_CACHE_TABLES {
                    *total_tables_cached += 1;
                    let built = build_cached_table_entries(
                        inner,
                        section,
                        outer_para,
                        path,
                        table,
                        table_ord,
                        occurrences,
                        object_props,
                        total_tables_cached,
                        truncated,
                        depth + 1,
                    );
                    tables.push(cached_table_json(table_ord, table, &built));
                } else {
                    *truncated = true;
                }
                table_ord += 1;
            }
        }
        out.push(serde_json::json!({
            "controls": controls,
            "tables": tables,
        }));
    }
    Value::Array(out)
}

fn cached_table_json(table_index: usize, table: &Table, built: &BuiltCachedTable) -> Value {
    serde_json::json!({
        "tableIndex": table_index,
        "dims": &built.dims,
        "bboxes": &built.bboxes,
        "cells": &built.cells,
        "treatAsChar": table.treat_as_char,
        "repeatHeader": table.repeat_header,
        "pageBreak": table_page_break_str(table.page_break),
        "pageBreakCode": table_page_break_code(table.page_break),
        "cellSpacing": table.cell_spacing.raw(),
    })
}

fn enrich_note_controls(
    controls: &mut Value,
    doc: &Document,
    section: usize,
    para: usize,
    occurrences: &[FieldOccurrence],
) {
    let Some(entries) = controls.as_array_mut() else {
        return;
    };
    let Some(paragraph) = doc
        .sections
        .get(section)
        .and_then(|sec| sec.paragraphs.get(para))
    else {
        return;
    };
    let mut notes = paragraph.runs.iter().filter_map(|run| match &run.control {
        Some(InlineControl::Footnote(note)) => Some(note.as_ref()),
        _ => None,
    });
    for entry in entries.iter_mut() {
        let kind = entry.get("kind").and_then(Value::as_str);
        if kind != Some("footnote") && kind != Some("endnote") {
            continue;
        }
        let Some(note) = notes.next() else {
            break;
        };
        let Some(map) = entry.as_object_mut() else {
            continue;
        };
        let note_paragraphs: Vec<Value> = note
            .paragraphs
            .iter()
            .map(|p| {
                serde_json::json!({
                    "text": p.plain_text(),
                    "controls": paragraph_controls_json(
                        p,
                        section,
                        para,
                        &[],
                        occurrences,
                    ),
                })
            })
            .collect();
        map.insert("paragraphs".to_string(), Value::Array(note_paragraphs));
    }
}

fn enrich_header_footer_json(
    value: &mut Value,
    inner: &EditorSession,
    section_idx: usize,
    occurrences: &[FieldOccurrence],
    object_props: &BTreeMap<String, Value>,
    total_tables_cached: &mut usize,
    truncated: &mut bool,
) {
    let doc = inner.document();
    let Some(section) = doc.sections.get(section_idx) else {
        return;
    };
    let Some(map) = value.as_object_mut() else {
        return;
    };
    for (key, list) in [("headers", &section.headers), ("footers", &section.footers)] {
        let Some(items) = map.get_mut(key).and_then(Value::as_array_mut) else {
            continue;
        };
        for (item, hf) in items.iter_mut().zip(list.iter()) {
            let paragraphs: Vec<Value> = hf
                .paragraphs
                .iter()
                .map(|p| {
                    serde_json::json!({
                        "text": p.plain_text(),
                        "controls": paragraph_controls_json_with(
                            p,
                            section_idx,
                            0,
                            &[],
                            occurrences,
                            Some((inner, doc, object_props, NestedCacheScope::HeaderFooter)),
                            total_tables_cached,
                            truncated,
                            0,
                        ),
                    })
                })
                .collect();
            if let Some(obj) = item.as_object_mut() {
                obj.insert("paragraphControls".to_string(), Value::Array(paragraphs));
            }
        }
    }
}

/// Adds native picture and shape property objects to the engine control entries.
#[allow(
    clippy::too_many_arguments,
    reason = "cache enrichment threads session, document, object props and budgets"
)]
fn enrich_object_controls(
    controls: &mut Value,
    inner: &EditorSession,
    section: usize,
    para: usize,
    occurrences: &[FieldOccurrence],
    object_props: &BTreeMap<String, Value>,
    total_tables_cached: &mut usize,
    truncated: &mut bool,
) {
    let Some(entries) = controls.as_array_mut() else {
        return;
    };
    let doc = inner.document();
    let Some(paragraph) = doc
        .sections
        .get(section)
        .and_then(|sec| sec.paragraphs.get(para))
    else {
        return;
    };
    let mut control_runs = paragraph.runs.iter().filter(|run| run.control.is_some());
    let mut picture_ord = 0usize;
    let mut shape_ord = 0usize;
    let mut textbox_ord = 0usize;
    for entry in entries.iter_mut() {
        let Some(run) = control_runs.next() else {
            break;
        };
        let Some(ctrl) = &run.control else {
            continue;
        };
        let Some(map) = entry.as_object_mut() else {
            continue;
        };
        match ctrl {
            InlineControl::Picture(pic) => {
                let ext =
                    lookup_object_ext(object_props, doc, section, para, "picture", picture_ord);
                picture_ord += 1;
                map.insert("pictureProps".to_string(), picture_props_json(pic, ext));
            }
            InlineControl::Emf(emf) => {
                let ext =
                    lookup_object_ext(object_props, doc, section, para, "picture", picture_ord);
                picture_ord += 1;
                map.insert("pictureProps".to_string(), emf_props_json(emf, ext));
            }
            InlineControl::Shape(shape) => {
                let ext = lookup_object_ext(object_props, doc, section, para, "shape", shape_ord);
                shape_ord += 1;
                map.insert("shapeProps".to_string(), shape_props_json(shape, ext));
                if !shape.paragraphs.is_empty() {
                    let data = build_paragraph_data(
                        inner,
                        doc,
                        &shape.paragraphs,
                        section,
                        para,
                        &[],
                        occurrences,
                        object_props,
                        NestedCacheScope::Cell,
                        total_tables_cached,
                        truncated,
                        0,
                    );
                    map.insert("paragraphData".to_string(), data);
                }
            }
            InlineControl::TextBox(tb) => {
                let ext =
                    lookup_object_ext(object_props, doc, section, para, "textbox", textbox_ord);
                textbox_ord += 1;
                map.insert("shapeProps".to_string(), textbox_props_json(tb, ext));
                if !tb.paragraphs.is_empty() {
                    let data = build_paragraph_data(
                        inner,
                        doc,
                        &tb.paragraphs,
                        section,
                        para,
                        &[],
                        occurrences,
                        object_props,
                        NestedCacheScope::Cell,
                        total_tables_cached,
                        truncated,
                        0,
                    );
                    map.insert("paragraphData".to_string(), data);
                }
            }
            _ => {}
        }
    }
}

fn summarize_paragraph_controls(para: &Paragraph) -> (bool, Vec<HwpDirectTableSummary>) {
    let mut has_controls = false;
    let mut tables = Vec::new();
    let mut ctrl_idx = 0usize;
    for run in &para.runs {
        let Some(ctrl) = &run.control else {
            continue;
        };
        match ctrl {
            InlineControl::Table(tbl) => {
                has_controls = true;
                tables.push(HwpDirectTableSummary {
                    control_index: ctrl_idx,
                    row_count: tbl.rows.len(),
                    col_count: usize::from(tbl.col_count),
                    treat_as_char: tbl.treat_as_char,
                    repeat_header: tbl.repeat_header,
                    page_break: table_page_break_str(tbl.page_break),
                });
                ctrl_idx = ctrl_idx.saturating_add(1);
            }
            InlineControl::Tab | InlineControl::LineBreak => {}
            _ => {
                has_controls = true;
            }
        }
    }
    (has_controls, tables)
}

fn extract_table_header_summary(tbl: &Table) -> String {
    let Some(first_row) = tbl.rows.first() else {
        return String::new();
    };
    let mut parts: Vec<String> = Vec::new();
    for cell in &first_row.cells {
        let cleaned = clean_plain_text_clipped(cell.plain_text().trim(), 40);
        let single_line = cleaned.replace('\n', " ");
        let trimmed = single_line.trim();
        if !trimmed.is_empty() {
            parts.push(trimmed.to_string());
        }
        if parts.len() >= 12 {
            break;
        }
    }
    clean_plain_text_clipped(&parts.join(" | "), MAX_HEADER_SUMMARY_CHARS)
}

/// Helper for callers to inspect the container format of raw bytes.
pub fn infer_session_format(bytes: &[u8]) -> DocumentFormat {
    infer_hwp_format(bytes)
}

fn layout_mix(hash: &mut u64, value: u64) {
    *hash ^= value
        .wrapping_add(0x9e37_79b9_7f4a_7c15)
        .wrapping_add(*hash << 6)
        .wrapping_add(*hash >> 2);
}

fn layout_mix_bytes(hash: &mut u64, bytes: &[u8]) {
    layout_mix(hash, bytes.len() as u64);
    for chunk in bytes.chunks(8) {
        let mut buf = [0u8; 8];
        buf[..chunk.len()].copy_from_slice(chunk);
        layout_mix(hash, u64::from_le_bytes(buf));
    }
}

/// Fast structural/chart/note fingerprint paired with the editor revision so direct model
/// mutations (chart data edits, memo anchors) never reuse stale layout extras.
fn layout_extras_key(
    session: &EditorSession,
    refs: &[HwpChartRef],
    note_props: &NoteObjectProps,
) -> u64 {
    let doc = session.document();
    let mut hash = session.revision();
    layout_mix(&mut hash, doc.sections.len() as u64);
    for section in &doc.sections {
        layout_mix(&mut hash, section.paragraphs.len() as u64);
        layout_mix(&mut hash, section.headers.len() as u64);
        layout_mix(&mut hash, section.footers.len() as u64);
        for paragraph in &section.paragraphs {
            layout_mix(&mut hash, paragraph.runs.len() as u64);
        }
    }
    for reference in refs {
        let Some(chart) = chart_by_ref(doc, reference) else {
            continue;
        };
        layout_mix(&mut hash, chart_kind_discriminant(chart.kind));
        layout_mix(&mut hash, chart.width.raw() as u64);
        layout_mix(&mut hash, chart.height.raw() as u64);
        layout_mix_bytes(&mut hash, chart.title.as_bytes());
        for category in &chart.categories {
            layout_mix_bytes(&mut hash, category.as_bytes());
        }
        for series in &chart.series {
            layout_mix_bytes(&mut hash, series.name.as_bytes());
            for value in &series.values {
                layout_mix(&mut hash, value.to_bits());
            }
        }
    }
    layout_mix(&mut hash, note_signature(doc));
    for (key, value) in note_props {
        layout_mix_bytes(&mut hash, key.as_bytes());
        layout_mix_bytes(&mut hash, value.to_string().as_bytes());
    }
    hash
}

fn chart_kind_discriminant(kind: crate::hwp_engine::rhwp_compat::model::ChartKind) -> u64 {
    match kind {
        crate::hwp_engine::rhwp_compat::model::ChartKind::Column => 1,
        crate::hwp_engine::rhwp_compat::model::ChartKind::Bar => 2,
        crate::hwp_engine::rhwp_compat::model::ChartKind::Line => 3,
        crate::hwp_engine::rhwp_compat::model::ChartKind::Pie => 4,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn cursor_codec_and_utf8_truncation_fail_closed_on_hostile_inputs() {
        assert_eq!(decode_cursor("v1:5:42", 5).unwrap(), 42);
        assert!(decode_cursor("", 5).is_err());
        assert!(decode_cursor("v2:5:42", 5).is_err());
        assert!(decode_cursor("v1:4:42", 5).is_err());
        assert!(decode_cursor("v1:5:notanumber", 5).is_err());
        assert!(decode_cursor(&"v1:5:".repeat(40), 5).is_err());

        // Korean 3-byte UTF-8 and 4-byte emoji must never split mid-codepoint.
        let ko = "한글테스트";
        let (cut, truncated) = truncate_utf8_bytes(ko, 7);
        assert!(truncated);
        assert_eq!(cut, "한글");
        assert_eq!(cut.len(), 6);

        let emoji = "😀😀😀";
        let (ecut, etrunc) = truncate_utf8_bytes(emoji, 5);
        assert!(etrunc);
        assert_eq!(ecut, "😀");
        assert_eq!(ecut.len(), 4);

        // TablePageBreak parser accepts canonical strings/codes and fails closed on junk.
        assert_eq!(
            parse_table_page_break_value(&json!("None")).unwrap(),
            TablePageBreak::None
        );
        assert_eq!(
            parse_table_page_break_value(&json!("Cell")).unwrap(),
            TablePageBreak::Cell
        );
        assert_eq!(
            parse_table_page_break_value(&json!("Table")).unwrap(),
            TablePageBreak::Table
        );
        assert_eq!(
            parse_table_page_break_value(&json!(0)).unwrap(),
            TablePageBreak::None
        );
        assert_eq!(
            parse_table_page_break_value(&json!(1)).unwrap(),
            TablePageBreak::Cell
        );
        assert_eq!(
            parse_table_page_break_value(&json!(2)).unwrap(),
            TablePageBreak::Table
        );
        assert!(parse_table_page_break_value(&json!(99)).is_err());
        assert!(parse_table_page_break_value(&json!("invalid")).is_err());
        assert!(parse_table_page_break_value(&json!(true)).is_err());
    }

    #[test]
    fn direct_paragraph_read_truncates_by_bytes_and_preserves_multipage_table_roundtrip() {
        let mut sess = HwpEditorSession::create_blank(None);
        let big = "가".repeat(3000); // 9000 UTF-8 bytes
        let cmds = vec![
            json!({ "InsertText": { "section": 0, "paragraph": 0, "char_offset": 0, "text": big } }),
            json!({ "SplitParagraph": { "section": 0, "paragraph": 0, "char_offset": 3000 } }),
            json!({ "InsertText": { "section": 0, "paragraph": 1, "char_offset": 0, "text": "둘째문단" } }),
        ];
        sess.execute_batch("seed-bytes", &cmds).unwrap();

        let page = sess
            .read_paragraph_range_cursor(&HwpParagraphCursorRequest {
                start_index: Some(0),
                cursor: None,
                count: 10,
                max_bytes: 100,
                expected_document_generation: Some(sess.editor().revision()),
            })
            .unwrap();
        assert!(page.truncated_by_bytes);
        assert_eq!(page.paragraphs.len(), 1);
        assert!(page.paragraphs[0].text.len() <= 100);
        assert!(page.has_more);
        assert_eq!(page.next_start_index, Some(1));

        // Create a 20x3 table with treatAsChar=false, repeatHeader=true, pageBreak=Cell
        // and verify HWPX + HWP 5.0 roundtrip preserves the layout properties.
        let mut tbl_sess = HwpEditorSession::create_blank(None);
        let created = tbl_sess
            .create_table_with_properties(&HwpCreateTableRequest {
                section: 0,
                para: 0,
                rows: 20,
                cols: 3,
                treat_as_char: Some(false),
                repeat_header: Some(true),
                page_break: Some(TablePageBreak::Cell),
                cell_spacing_hu: Some(0),
            })
            .unwrap();
        assert!(!created.treat_as_char);
        assert!(created.repeat_header);
        assert_eq!(created.page_break, "Cell");

        // Reject oversized >256 KiB patch_table_rows payload Fail-Closed.
        let huge_cell = "A".repeat(MAX_TABLE_PATCH_BYTES + 1);
        let err = tbl_sess.patch_table_rows(&HwpTableRowsPatchRequest {
            section: 0,
            para: 0,
            table_index: 0,
            rows: vec![HwpTableRowPatch {
                row: 0,
                start_col: 0,
                cells: vec![huge_cell],
            }],
            preserve_multi_page_layout: true,
            treat_as_char: None,
            repeat_header: None,
            page_break: None,
            expected_document_generation: None,
        });
        assert!(err.is_err(), ">256 KiB table patch must fail closed");

        // Verify HWPX roundtrip preserves table properties.
        let hwpx = tbl_sess.export_hwpx().unwrap();
        let reopened = HwpEditorSession::open_bytes(&hwpx, None, None).unwrap();
        let props = reopened.get_table_properties(0, 0, 0).unwrap();
        assert_eq!(props.row_count, 20);
        assert_eq!(props.col_count, 3);
        assert!(!props.treat_as_char);
        assert!(props.repeat_header);
        assert_eq!(props.page_break, "Cell");

        // Malicious table creation (5000 x 256 = 1,280,000 cells > MAX_TABLE_CREATE_CELLS) must fail closed before allocation.
        let bomb_err = tbl_sess.create_table_with_properties(&HwpCreateTableRequest {
            section: 0,
            para: 0,
            rows: 5_000,
            cols: 256,
            treat_as_char: None,
            repeat_header: None,
            page_break: None,
            cell_spacing_hu: None,
        });
        assert!(
            matches!(bomb_err, Err(ConsorsOfficeError::InvalidArgument(_))),
            "5000x256 table creation must fail closed with InvalidArgument, got {bomb_err:?}"
        );
        let over_cap_err = tbl_sess.create_table_with_properties(&HwpCreateTableRequest {
            section: 0,
            para: 0,
            rows: 1_000,
            cols: 17,
            treat_as_char: None,
            repeat_header: None,
            page_break: None,
            cell_spacing_hu: None,
        });
        assert!(
            matches!(over_cap_err, Err(ConsorsOfficeError::InvalidArgument(_))),
            "1000x17=17000 > MAX_TABLE_CREATE_CELLS must fail closed, got {over_cap_err:?}"
        );
    }
}
