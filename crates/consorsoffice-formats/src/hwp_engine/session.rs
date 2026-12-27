//! Stateful native `hwp2x` editing session adapter with PD-262 Fail-Closed bounds,
//! shared host font database injection, and zeroizing save-password storage.

use std::collections::BTreeMap;
use std::fmt;
use std::sync::atomic::{compiler_fence, Ordering};

use base64::Engine as _;
use hwp2x::{Document, EditCommand, EditorSession, Hwp2xError, ParseLimits};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest as _, Sha256};
use subtle::ConstantTimeEq as _;

use super::{
    host_hwp_font_env, infer_hwp_format, is_hwp_encrypted, map_hwp2x_error,
    parse_hwp_bytes_with_limits, pd262_parse_limits, register_host_hwp_font,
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

const DEFAULT_SNAPSHOT_OUTLINE_MAX_ITEMS: usize = 256;
const DEFAULT_SNAPSHOT_OUTLINE_MAX_BYTES: usize = 65_536;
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
    register_host_hwp_font(family, bold, italic, sfnt_bytes);
    Ok(())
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

/// Save-protection status reported to the UI (never exposes the password itself).
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HwpSaveProtection {
    pub password_set: bool,
    pub requires_password_for_save: bool,
    pub is_password_protected: bool,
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
}

/// Stateful native HWP editing session owned by the process-wide `HwpSessionRegistry`.
pub struct HwpEditorSession {
    inner: EditorSession,
    save_password: Option<ZeroizingSecret>,
    requires_password_for_save: bool,
    file_name: Option<String>,
    doc_digest: Option<String>,
    base_bytes: usize,
    estimated_bytes: usize,
}

impl HwpEditorSession {
    /// Creates a new blank document session backed by the shared host font database.
    pub fn create_blank(file_name: Option<String>) -> Self {
        let inner = EditorSession::create_blank(host_hwp_font_env());
        let estimated_bytes = estimate_document_bytes(inner.document(), BASELINE_SESSION_BYTES);
        Self {
            inner,
            save_password: None,
            requires_password_for_save: false,
            file_name: clean_file_name(file_name),
            doc_digest: None,
            base_bytes: BASELINE_SESSION_BYTES,
            estimated_bytes,
        }
    }

    /// Creates a demonstration sample document session backed by the shared host font database.
    pub fn create_sample(file_name: Option<String>) -> Self {
        let inner = EditorSession::create_sample(host_hwp_font_env());
        let estimated_bytes = estimate_document_bytes(inner.document(), SAMPLE_SESSION_BYTES);
        Self {
            inner,
            save_password: None,
            requires_password_for_save: false,
            file_name: clean_file_name(file_name),
            doc_digest: None,
            base_bytes: SAMPLE_SESSION_BYTES,
            estimated_bytes,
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
        let inner = EditorSession::from_document(doc, "", password_protected, host_hwp_font_env());
        let estimated_bytes = estimate_document_bytes(inner.document(), base_bytes);
        Ok(Self {
            inner,
            save_password: None,
            requires_password_for_save: password_protected,
            file_name: clean_file_name(file_name),
            doc_digest: Some(digest),
            base_bytes,
            estimated_bytes,
        })
    }

    /// Returns the approximate memory footprint of this session in bytes.
    pub fn estimated_bytes(&self) -> usize {
        self.estimated_bytes
    }

    /// Recomputes and returns the approximate memory footprint after a mutation.
    pub fn refresh_estimated_bytes(&mut self) -> usize {
        self.estimated_bytes = estimate_document_bytes(self.inner.document(), self.base_bytes);
        self.estimated_bytes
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
        }
    }

    /// Sets or changes the session's save-protection password, verifying `current_password`
    /// in constant time whenever a password is already held.
    pub fn set_save_password(
        &mut self,
        password: &str,
        current_password: Option<&str>,
    ) -> Result<HwpSaveProtection, ConsorsOfficeError> {
        if let Some(held) = &self.save_password {
            let Some(candidate) = current_password else {
                return Err(ConsorsOfficeError::WrongPassword);
            };
            if !held.constant_time_eq(candidate) {
                return Err(ConsorsOfficeError::WrongPassword);
            }
        }
        validate_new_password(password)?;
        if let Some(existing) = &mut self.save_password {
            existing.clear();
        }
        self.save_password = Some(ZeroizingSecret::new(password));
        self.requires_password_for_save = true;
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
        }
        if let Some(mut held) = self.save_password.take() {
            held.clear();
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
        self.inner
            .export_hwp_with_password(secret_str)
            .map_err(|_| {
                ConsorsOfficeError::CorruptedContainer(MSG_PROTECTED_EXPORT_FAILED.to_string())
            })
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
        self.inner
            .export_hwpx_with_password(secret_str)
            .map_err(|_| {
                ConsorsOfficeError::CorruptedContainer(MSG_PROTECTED_EXPORT_FAILED.to_string())
            })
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

    /// Exports HWPX bytes repacked with the PD-262 90:1 compression ratio guard.
    pub fn export_hwpx(&self) -> Result<Vec<u8>, ConsorsOfficeError> {
        let raw = self
            .inner
            .export_hwpx()
            .map_err(|err| map_hwp2x_error(err, DocumentFormat::Hwpx))?;
        repack_hwpx_with_ratio_guard(&raw)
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
            .map_err(map_session_command_error)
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

    /// Builds a full hydration snapshot for initial load or `getSnapshot`.
    pub fn build_snapshot(
        &self,
        initial_layer_trees_max: usize,
    ) -> Result<HwpSessionSnapshot, ConsorsOfficeError> {
        let doc_info = parse_inner_json(self.inner.info_json())?;
        let styles = parse_inner_json(self.inner.get_style_list_json())?;
        let section_count = self.inner.section_count();
        let para_counts = self.para_counts();
        let page_count = self.inner.page_count();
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
            can_undo: self.inner.can_undo(),
            can_redo: self.inner.can_redo(),
            revision: self.inner.revision(),
            doc_digest: self.doc_digest.clone(),
            file_name: self.file_name.clone(),
            page_number_position,
            header_footer,
            outline,
            initial_layer_trees,
        })
    }

    /// Builds a coalesced [`HwpEditTurnDelta`] after a mutation.
    pub fn build_edit_turn_delta(
        &mut self,
        result: Option<Value>,
        include_dirty_pages_max: usize,
        caret_query: Option<HwpCaretQuery>,
    ) -> HwpEditTurnDelta {
        let page_count = self.inner.page_count();
        let dirty_pages = self.inner.dirty_pages();
        let dirty_layer_trees = if include_dirty_pages_max > 0 {
            let cap = include_dirty_pages_max.min(MAX_HWP_SESSION_DELTA_TREES);
            let mut map = BTreeMap::new();
            for &page_idx in dirty_pages.iter().take(cap) {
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
                .caret_geometry_json(q.section, q.para, q.offset)
                .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        });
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
        }
    }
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

fn estimate_document_bytes(doc: &Document, floor: usize) -> usize {
    let mut total: usize = BASELINE_SESSION_BYTES;
    for section in &doc.sections {
        total = total.saturating_add(section.paragraphs.len().saturating_mul(128));
        for para in &section.paragraphs {
            for run in &para.runs {
                total = total.saturating_add(64).saturating_add(run.text.len());
            }
        }
    }
    for bin in &doc.doc_info.bin_data {
        total = total.saturating_add(bin.data.len());
    }
    total.max(floor)
}

/// Helper for callers to inspect the container format of raw bytes.
pub fn infer_session_format(bytes: &[u8]) -> DocumentFormat {
    infer_hwp_format(bytes)
}
