//! Stateful native `hwp2x` editing session adapter with PD-262 Fail-Closed bounds,
//! shared host font database injection, and zeroizing save-password storage.

use std::collections::{BTreeMap, VecDeque};
use std::fmt;
use std::sync::atomic::{compiler_fence, Ordering};

use base64::Engine as _;
use hwp2x::model::{InlineControl, Paragraph};
use hwp2x::{Document, EditCommand, EditorSession, Hwp2xError, ParseLimits};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest as _, Sha256};
use subtle::ConstantTimeEq as _;

use super::memo::{
    collect_memo_anchors, parse_hwpx_memos, patch_hwpx_with_memos, rebuild_memo_fields,
    remove_memo_field_by_id, validate_memo_shape, wrap_paragraph_range, HwpMemo, HwpMemoShape,
    MAX_HW_MEMOS, MAX_HW_MEMO_META_BYTES, MAX_HW_MEMO_TEXT_BYTES,
};
use super::{
    detect_hwp_security_level, host_hwp_font_env, infer_hwp_format, is_hwp_encrypted,
    map_hwp2x_error, parse_hwp_bytes_with_limits, pd262_parse_limits, register_user_host_hwp_font,
    repack_hwpx_with_ratio_guard,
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

/// Registers a host TrueType/OpenType font face into the process-wide `hwp2x` [`hwp2x::SharedFontDb`]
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

/// Statelessly verifies HWP 5.0 / HWPX bytes under PD-262 limits without retaining a session.
pub fn verify_hwp_bytes(
    bytes: &[u8],
    password: Option<&str>,
) -> Result<HwpVerifyReport, ConsorsOfficeError> {
    let secret = password.filter(|p| !p.is_empty()).map(ZeroizingSecret::new);
    let limits = session_parse_limits();
    let password_protected = is_hwp_encrypted(bytes);
    let doc =
        parse_hwp_bytes_with_limits(bytes, secret.as_ref().map(ZeroizingSecret::as_str), &limits)
            .map_err(|err| classify_open_error(err, password_protected, secret.is_some()))?;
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
    inner: EditorSession,
    save_password: Option<ZeroizingSecret>,
    opened_password: Option<ZeroizingSecret>,
    security_level: HwpSecurityLevel,
    requires_password_for_save: bool,
    file_name: Option<String>,
    summary_description: String,
    doc_digest: Option<String>,
    base_bytes: usize,
    estimated_bytes: usize,
    snapshots: VecDeque<SnapshotEntry>,
    snapshot_bytes: usize,
    next_snapshot_id: u64,
    memos: Vec<HwpMemo>,
    memo_shapes: Vec<HwpMemoShape>,
    memo_shapes_explicit: bool,
    next_memo_id: u32,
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
            base_bytes: BASELINE_SESSION_BYTES,
            estimated_bytes,
            snapshots: VecDeque::new(),
            snapshot_bytes: 0,
            next_snapshot_id: 1,
            memos: Vec::new(),
            memo_shapes: vec![HwpMemoShape::default()],
            memo_shapes_explicit: false,
            next_memo_id: 1,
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
            base_bytes: SAMPLE_SESSION_BYTES,
            estimated_bytes,
            snapshots: VecDeque::new(),
            snapshot_bytes: 0,
            next_snapshot_id: 1,
            memos: Vec::new(),
            memo_shapes: vec![HwpMemoShape::default()],
            memo_shapes_explicit: false,
            next_memo_id: 1,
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
        let doc = parse_hwp_bytes_with_limits(
            bytes,
            secret.as_ref().map(ZeroizingSecret::as_str),
            &limits,
        )
        .map_err(|err| classify_open_error(err, password_protected, secret.is_some()))?;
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
            base_bytes,
            estimated_bytes: 0,
            snapshots: VecDeque::new(),
            snapshot_bytes: 0,
            next_snapshot_id: 1,
            memos: Vec::new(),
            memo_shapes: vec![HwpMemoShape::default()],
            memo_shapes_explicit: false,
            next_memo_id: 1,
        };
        if !has_secret && bytes.starts_with(&crate::FormatDetector::ZIP_MAGIC) {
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
        if session.estimated_bytes == 0 {
            let doc_bytes = estimate_document_bytes(session.inner.document(), session.base_bytes);
            session.estimated_bytes = doc_bytes;
        }
        Ok(session)
    }

    /// Returns the approximate memory footprint of this session in bytes.
    pub fn estimated_bytes(&self) -> usize {
        self.estimated_bytes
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
        super::serialize_hwp5_encrypted_bytes(self.inner.document(), secret_str, &opts).map_err(
            |_| ConsorsOfficeError::CorruptedContainer(MSG_PROTECTED_EXPORT_FAILED.to_string()),
        )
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
        super::serialize_hwpx_encrypted_bytes(self.inner.document(), secret_str, &opts).map_err(
            |_| ConsorsOfficeError::CorruptedContainer(MSG_PROTECTED_EXPORT_FAILED.to_string()),
        )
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

    fn encrypt_options(&self) -> hwp2x::EncryptOptions {
        hwp2x::EncryptOptions {
            cipher: match self.security_level {
                HwpSecurityLevel::Normal => hwp2x::CipherAlgorithm::Aes128Cbc,
                HwpSecurityLevel::High => hwp2x::CipherAlgorithm::Aes256Cbc,
            },
            ..hwp2x::EncryptOptions::default()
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

    /// Exports HWP 5.0 bytes.
    pub fn export_hwp(&self) -> Result<Vec<u8>, ConsorsOfficeError> {
        self.inner
            .export_hwp()
            .map_err(|err| map_hwp2x_error(err, DocumentFormat::Hwp))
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
        super::serialize_document_to_hwp5_distribution_with_options(self.inner.document(), opts)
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
            page_count: self.inner.page_count(),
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

    /// Exports HWPX bytes repacked with the PD-262 90:1 compression ratio guard and session memos.
    pub fn export_hwpx(&self) -> Result<Vec<u8>, ConsorsOfficeError> {
        let raw = self
            .inner
            .export_hwpx()
            .map_err(|err| map_hwp2x_error(err, DocumentFormat::Hwpx))?;
        if self.memos.is_empty() && !self.memo_shapes_explicit {
            return repack_hwpx_with_ratio_guard(&raw);
        }
        let patched = patch_hwpx_with_memos(
            &raw,
            &self.memos,
            &self.memo_shapes,
            self.memo_shapes_explicit,
        )?;
        repack_hwpx_with_ratio_guard(&patched)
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
        let anchors = collect_memo_anchors(self.inner.document());
        self.memos.retain_mut(|memo| {
            let Some((section, para, start, end)) = anchors.get(&memo.id).copied() else {
                return false;
            };
            memo.section_index = section;
            memo.para_index = Some(para);
            memo.start_char_idx = Some(start);
            memo.end_char_idx = Some(end);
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
        let anchors = collect_memo_anchors(self.inner.document());
        let mut out = self.memos.clone();
        for memo in &mut out {
            if let Some((sec, para, start, end)) = anchors.get(&memo.id).copied() {
                memo.section_index = sec;
                memo.para_index = Some(para);
                memo.start_char_idx = Some(start);
                memo.end_char_idx = Some(end);
            }
            memo.page = self.memo_page(memo);
        }
        out
    }

    fn memo_page(&self, memo: &HwpMemo) -> usize {
        let Some(para) = memo.para_index else {
            return 0;
        };
        let offset = memo.start_char_idx.unwrap_or(0);
        self.inner
            .get_caret_rect_json(memo.section_index, para, offset)
            .ok()
            .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
            .and_then(|val| val.get("pageIdx").and_then(Value::as_u64))
            .and_then(|n| usize::try_from(n).ok())
            .unwrap_or(0)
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
                "메모 수가 한도({MAX_HW_MEMOS})를 초과했습니다."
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
        let para_len = self
            .inner
            .paragraph_length(section_index, para_index)
            .map_err(map_session_command_error)?;
        if end_char > para_len {
            return Err(ConsorsOfficeError::InvalidArgument(
                "메모 범위가 문단 길이를 넘습니다.".to_string(),
            ));
        }
        let end = end_char;
        let overlaps = self.memos.iter().any(|memo| {
            memo.section_index == section_index
                && memo.para_index == Some(para_index)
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
            let para = doc
                .sections
                .get_mut(section_index)
                .and_then(|s| s.paragraphs.get_mut(para_index))
                .ok_or_else(|| {
                    ConsorsOfficeError::InvalidArgument(
                        "메모를 달 문단을 찾지 못했습니다.".to_string(),
                    )
                })?;
            wrap_paragraph_range(para, start_char, end, id, author);
        }
        let index = self.memos.len();
        self.memos.push(HwpMemo {
            id,
            index,
            parent_id: None,
            author: author.to_string(),
            date: date.map(|s| s.to_string()).filter(|s| !s.trim().is_empty()),
            text: text.to_string(),
            page: 0,
            section_index,
            para_index: Some(para_index),
            start_char_idx: Some(start_char),
            end_char_idx: Some(end),
            path: None,
            editable: true,
            read_only_reason: None,
            shape_id: 1,
            number: id,
        });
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

    /// Builds a full hydration snapshot for initial load or `getSnapshot`.
    pub fn build_snapshot(
        &self,
        initial_layer_trees_max: usize,
    ) -> Result<HwpSessionSnapshot, ConsorsOfficeError> {
        let page_count = self.inner.page_count();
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
        let mut page_infos = Vec::with_capacity(page_count);
        for page_idx in 0..page_count {
            let tree_val = if page_idx < tree_cap {
                self.inner
                    .get_page_layer_tree_json(page_idx)
                    .ok()
                    .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
            } else {
                None
            };
            let (width, height) = tree_val
                .as_ref()
                .map(|v| {
                    (
                        v.get("widthPx")
                            .or_else(|| v.get("width_px"))
                            .and_then(Value::as_f64)
                            .unwrap_or(DEFAULT_PAGE_WIDTH_PX),
                        v.get("heightPx")
                            .or_else(|| v.get("height_px"))
                            .and_then(Value::as_f64)
                            .unwrap_or(DEFAULT_PAGE_HEIGHT_PX),
                    )
                })
                .unwrap_or((DEFAULT_PAGE_WIDTH_PX, DEFAULT_PAGE_HEIGHT_PX));
            page_infos.push(HwpPageInfo {
                page_index: page_idx,
                page_number: page_idx + 1,
                width,
                height,
                section_index: 0,
            });
            if let Some(val) = tree_val {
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
            editor_cache,
            memos: self.memos_with_pages(),
            memo_shapes: self.memo_shapes.clone(),
            next_memo_id: self.next_memo_id,
        })
    }

    /// Returns every chart in document order with its body address coordinates.
    pub fn list_charts_json(&self) -> String {
        let mut charts = Vec::new();
        let mut index = 0usize;
        for (section_idx, section) in self.inner.document().sections.iter().enumerate() {
            for (para_idx, para) in section.paragraphs.iter().enumerate() {
                let mut control_ord = 0usize;
                for run in &para.runs {
                    let Some(control) = &run.control else {
                        continue;
                    };
                    if matches!(control, InlineControl::Chart(_)) {
                        charts.push(serde_json::json!({
                            "index": index,
                            "section": section_idx,
                            "paragraph": para_idx,
                            "control": control_ord,
                        }));
                        index += 1;
                    }
                    control_ord += 1;
                }
            }
        }
        serde_json::json!({ "ok": true, "charts": charts }).to_string()
    }

    /// Returns chart data for the document-order chart at `index`.
    pub fn get_chart_data_json(&self, index: usize) -> String {
        let Some(chart) = self.chart_at(index) else {
            return serde_json::json!({
                "ok": false,
                "invalid": [{ "reason": "notFound", "message": "chart not found" }],
            })
            .to_string();
        };
        let plot = match chart.kind {
            hwp2x::model::ChartKind::Column | hwp2x::model::ChartKind::Bar => "bar",
            hwp2x::model::ChartKind::Line => "line",
            hwp2x::model::ChartKind::Pie => "pie",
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
        let Some((section_idx, para_idx, chart_ord, chart)) = self.chart_location(index) else {
            return Ok(serde_json::json!({
                "ok": false,
                "invalid": [{ "reason": "notFound", "message": "chart not found" }],
            })
            .to_string());
        };
        let chart = chart.clone();
        let invalid = |reason: &str, message: &str| {
            serde_json::json!({
                "ok": false,
                "invalid": [{ "reason": reason, "message": message }],
            })
            .to_string()
        };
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
        let mut new_series: Vec<hwp2x::model::ChartSeries> = Vec::with_capacity(raw_series.len());
        let mut changed_count = 0usize;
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
            new_series.push(hwp2x::model::ChartSeries {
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
        if dry_run || changed_count == 0 {
            return Ok(serde_json::json!({
                "ok": true,
                "chart": index + 1,
                "changedCount": changed_count,
                "dryRun": dry_run,
            })
            .to_string());
        }
        self.inner
            .core_mut()
            .execute(EditCommand::UpdateChart {
                section: section_idx,
                paragraph: para_idx,
                control_index: chart_ord,
                title: None,
                categories: Some(categories),
                series: Some(new_series),
            })
            .map_err(map_session_command_error)?;
        Ok(serde_json::json!({
            "ok": true,
            "chart": index + 1,
            "changedCount": changed_count,
            "wrote": ["nestedCopy"],
        })
        .to_string())
    }

    fn chart_at(&self, index: usize) -> Option<&hwp2x::model::ChartObject> {
        let mut seen = 0usize;
        for section in &self.inner.document().sections {
            for para in &section.paragraphs {
                for run in &para.runs {
                    if let Some(InlineControl::Chart(chart)) = &run.control {
                        if seen == index {
                            return Some(chart.as_ref());
                        }
                        seen += 1;
                    }
                }
            }
        }
        None
    }

    fn chart_location(
        &self,
        index: usize,
    ) -> Option<(usize, usize, usize, &hwp2x::model::ChartObject)> {
        let mut seen = 0usize;
        for (section_idx, section) in self.inner.document().sections.iter().enumerate() {
            for (para_idx, para) in section.paragraphs.iter().enumerate() {
                let mut chart_ord = 0usize;
                for run in &para.runs {
                    if let Some(InlineControl::Chart(chart)) = &run.control {
                        if seen == index {
                            return Some((section_idx, para_idx, chart_ord, chart.as_ref()));
                        }
                        seen += 1;
                        chart_ord += 1;
                    }
                }
            }
        }
        None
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
            "bar" => hwp2x::model::ChartKind::Bar,
            "line" => hwp2x::model::ChartKind::Line,
            "pie" => hwp2x::model::ChartKind::Pie,
            _ => hwp2x::model::ChartKind::Column,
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
                series.push(hwp2x::model::ChartSeries {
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
                    let hwp2x::model::FieldKind::Unknown(tag) = &field.kind else {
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
                        field.kind = hwp2x::model::FieldKind::Unknown("CROSS_REF".to_string());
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

        for s in 0..section_count.min(MAX_CACHE_SECTIONS) {
            if let Ok(raw) = self.inner.get_page_number_position_json(s) {
                if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                    page_number_positions.insert(s, val);
                }
            }
            if let Ok(raw) = self.inner.get_header_footer_json(s) {
                if let Ok(val) = serde_json::from_str::<Value>(&raw) {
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
                let controls = self
                    .inner
                    .get_paragraph_controls_json(s, p)
                    .ok()
                    .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
                    .unwrap_or_else(|| Value::Array(Vec::new()));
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
                                let dims = self
                                    .inner
                                    .get_table_dimensions_json(s, p, table_idx)
                                    .ok()
                                    .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
                                    .unwrap_or_else(|| Value::Object(serde_json::Map::new()));
                                let bboxes = self
                                    .inner
                                    .get_table_cell_bboxes_json(s, p, table_idx)
                                    .ok()
                                    .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
                                    .unwrap_or_else(|| Value::Array(Vec::new()));
                                let rows = dims
                                    .get("rows")
                                    .and_then(Value::as_u64)
                                    .and_then(|v| usize::try_from(v).ok())
                                    .unwrap_or(0);
                                let cols = dims
                                    .get("cols")
                                    .and_then(Value::as_u64)
                                    .and_then(|v| usize::try_from(v).ok())
                                    .unwrap_or(0);
                                let mut cells = Vec::new();
                                let total_cells = rows.saturating_mul(cols);
                                if total_cells > MAX_CACHE_CELLS_PER_TABLE {
                                    truncated = true;
                                }
                                let cell_cap = total_cells.min(MAX_CACHE_CELLS_PER_TABLE);
                                let mut seen_cells = 0usize;
                                'rows: for r in 0..rows {
                                    for c in 0..cols {
                                        if seen_cells >= cell_cap {
                                            break 'rows;
                                        }
                                        seen_cells += 1;
                                        if let Ok(raw) =
                                            self.inner.get_table_cell_json(s, p, table_idx, r, c)
                                        {
                                            if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                                                cells.push(val);
                                            }
                                        }
                                    }
                                }
                                tables.push(HwpCachedTable {
                                    table_index: table_idx,
                                    dims,
                                    bboxes,
                                    cells,
                                });
                                total_tables_cached += 1;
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
        let page_count = self.inner.page_count();
        let dirty_pages = self.inner.dirty_pages();
        let dirty_layer_trees = if include_dirty_pages_max > 0 {
            let cap = include_dirty_pages_max.min(MAX_HWP_SESSION_DELTA_TREES);
            let mut map = BTreeMap::new();
            let pages_to_fetch: Vec<usize> = if dirty_pages.is_empty() && page_count > 0 {
                (0..page_count.min(cap)).collect()
            } else {
                dirty_pages.iter().copied().take(cap).collect()
            };
            for page_idx in pages_to_fetch {
                if let Ok(raw) = self.inner.get_page_layer_tree_json(page_idx) {
                    if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                        map.insert(page_idx, val);
                    }
                }
            }
            Some(map)
        } else {
            None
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
                let (width, height) = dirty_layer_trees
                    .as_ref()
                    .and_then(|m| m.get(&page_idx))
                    .map(|v| {
                        (
                            v.get("widthPx")
                                .or_else(|| v.get("width_px"))
                                .and_then(Value::as_f64)
                                .unwrap_or(DEFAULT_PAGE_WIDTH_PX),
                            v.get("heightPx")
                                .or_else(|| v.get("height_px"))
                                .and_then(Value::as_f64)
                                .unwrap_or(DEFAULT_PAGE_HEIGHT_PX),
                        )
                    })
                    .unwrap_or((DEFAULT_PAGE_WIDTH_PX, DEFAULT_PAGE_HEIGHT_PX));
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
            para_counts: self.para_counts(),
            caret_rect,
            page_infos,
            editor_cache,
            memos: self.memos_with_pages(),
            memo_shapes: self.memo_shapes.clone(),
            next_memo_id: self.next_memo_id,
        }
    }
}

fn format_chart_number(value: f64) -> String {
    if !value.is_finite() {
        return "0".to_string();
    }
    if value.fract() == 0.0 && value.abs() < 1e15 {
        format!("{}", value as i64)
    } else {
        let mut text = format!("{value}");
        if text.contains('.') {
            while text.ends_with('0') {
                text.pop();
            }
            if text.ends_with('.') {
                text.pop();
            }
        }
        text
    }
}

fn unsafe_chart_text(text: &str) -> bool {
    text.chars()
        .any(|c| matches!(c, '<' | '>' | '&') || c.is_control())
}

/// Maps an [`Hwp2xError`] from a session edit or query to a neutral [`ConsorsOfficeError`].
pub fn map_session_command_error(err: Hwp2xError) -> ConsorsOfficeError {
    if err.is_limit_exceeded() {
        return ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "한글 편집 작업이 보안 상한을 초과했습니다: {err}"
        ));
    }
    match err.root_cause() {
        Hwp2xError::InvalidIndex(_) | Hwp2xError::Command(_) | Hwp2xError::Json(_) => {
            ConsorsOfficeError::InvalidArgument(err.to_string())
        }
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

fn parse_inner_json(res: hwp2x::Result<String>) -> Result<Value, ConsorsOfficeError> {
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

/// Helper for callers to inspect the container format of raw bytes.
pub fn infer_session_format(bytes: &[u8]) -> DocumentFormat {
    infer_hwp_format(bytes)
}
