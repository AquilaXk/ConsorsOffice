//! Opt-in Fail-Closed MCP write tools (`suggest_redlines`, `fill_template_fields`).
//!
//! Every write requires ALL THREE conditions before touching the filesystem:
//! 1. Server started with explicit `--allow-write` (`policy.allow_write == true`).
//! 2. `dry_run: false` accompanied by a valid HMAC-SHA256 `approval_token` returned by a prior
//!    `dry_run: true` preview bound to `(tool_name, input_sha256, canonical_payload, output_path)`.
//! 3. An explicit `output_path` distinct from `input_path` (never overwrites in-place), safe
//!    against symlinks, traversal (`..`), dotfiles/sensitive directories, and `--allowed-root` escape.

use std::collections::{HashMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use consorsoffice_formats::{DecodedContent, DocumentFormat, UniversalFormatConverter};
use hmac::{Hmac, KeyInit as _, Mac as _};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq as _;

use crate::copilot::op_types::CopilotOperation;
use crate::copilot::redline::{
    apply_doc_redlines_to_rich_document, apply_template_fields_to_rich_document,
};
use crate::inspect_cli::ensure_safe_inspect_target;

use super::tools::{
    clamp_output, parse_required_non_neg_usize, read_target_bytes, resolve_target_path,
    McpAccessPolicy, McpToolError,
};

const MAX_REDLINE_OPS: usize = 64;
const MAX_TEMPLATE_FIELDS: usize = 256;
const MAX_TEMPLATE_KEY_BYTES: usize = 128;
const MAX_TEMPLATE_VALUE_BYTES: usize = 8_192;
const APPROVAL_DOMAIN: &[u8] = b"consorsoffice-mcp-approval-v2";
const APPROVAL_TOKEN_TTL_SECS: u64 = 600;
const MAX_ISSUED_NONCES: usize = 4_096;

type HmacSha256 = Hmac<Sha256>;

fn process_approval_key() -> Result<&'static [u8; 32], McpToolError> {
    static KEY: OnceLock<Result<[u8; 32], String>> = OnceLock::new();
    let res = KEY.get_or_init(|| {
        let mut out = [0u8; 32];
        getrandom::fill(&mut out).map_err(|err| format!("CSPRNG 초기화 실패: {err}"))?;
        Ok(out)
    });
    res.as_ref()
        .map_err(|msg| McpToolError::Execution(msg.clone()))
}

fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0u64, |d| d.as_secs())
}

fn random_hex_16() -> Result<String, McpToolError> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes)
        .map_err(|err| McpToolError::Execution(format!("CSPRNG 난수 생성 실패: {err}")))?;
    Ok(hex_encode(&bytes))
}

#[derive(Default)]
struct ApprovalNonceStore {
    /// Active single-use nonces issued by `dry_run`, mapping `nonce_hex -> expires_at`.
    issued: HashMap<String, u64>,
}

impl ApprovalNonceStore {
    fn prune_expired(&mut self, now: u64) {
        self.issued.retain(|_, exp| *exp >= now);
    }

    fn record_issued(&mut self, nonce: String, expires_at: u64, now: u64) {
        self.prune_expired(now);
        if self.issued.len() >= MAX_ISSUED_NONCES {
            if let Some(oldest_key) = self
                .issued
                .iter()
                .min_by_key(|(_, exp)| **exp)
                .map(|(k, _)| k.clone())
            {
                self.issued.remove(&oldest_key);
            }
        }
        self.issued.insert(nonce, expires_at);
    }

    fn consume(&mut self, nonce: &str, now: u64) -> bool {
        self.prune_expired(now);
        match self.issued.remove(nonce) {
            Some(exp) => exp >= now,
            None => false,
        }
    }
}

fn nonce_store() -> &'static Mutex<ApprovalNonceStore> {
    static STORE: OnceLock<Mutex<ApprovalNonceStore>> = OnceLock::new();
    STORE.get_or_init(|| Mutex::new(ApprovalNonceStore::default()))
}

fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

fn hex_decode_32(hex: &str) -> Option<[u8; 32]> {
    let bytes = hex.as_bytes();
    if bytes.len() != 64 {
        return None;
    }
    let mut out = [0u8; 32];
    for (i, slot) in out.iter_mut().enumerate() {
        let hi = hex_nibble(bytes[i * 2])?;
        let lo = hex_nibble(bytes[i * 2 + 1])?;
        *slot = (hi << 4) | lo;
    }
    Some(out)
}

#[inline]
fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn sha256_hex(data: &[u8]) -> String {
    let digest = Sha256::digest(data);
    hex_encode(&digest)
}

fn compute_approval_mac(
    tool_name: &str,
    input_sha256: &str,
    canonical_payload: &str,
    output_path: &Path,
    expires_at: u64,
    nonce_hex: &str,
) -> Result<[u8; 32], McpToolError> {
    let key = process_approval_key()?;
    let mut mac = HmacSha256::new_from_slice(key)
        .map_err(|_| McpToolError::Execution("HMAC 키 초기화에 실패했습니다.".to_string()))?;
    let out_str = output_path.to_string_lossy();
    let exp_bytes = expires_at.to_le_bytes();
    for field in [
        APPROVAL_DOMAIN,
        tool_name.as_bytes(),
        input_sha256.as_bytes(),
        canonical_payload.as_bytes(),
        out_str.as_bytes(),
        exp_bytes.as_slice(),
        nonce_hex.as_bytes(),
    ] {
        mac.update(&(field.len() as u64).to_le_bytes());
        mac.update(field);
    }
    let finalized = mac.finalize().into_bytes();
    let mut out = [0u8; 32];
    out.copy_from_slice(&finalized);
    Ok(out)
}

fn issue_approval_token(
    tool_name: &str,
    input_sha256: &str,
    canonical_payload: &str,
    output_path: &Path,
) -> Result<(String, u64), McpToolError> {
    let now = now_unix_secs();
    let expires_at = now.saturating_add(APPROVAL_TOKEN_TTL_SECS);
    let nonce_hex = random_hex_16()?;
    let mac = compute_approval_mac(
        tool_name,
        input_sha256,
        canonical_payload,
        output_path,
        expires_at,
        &nonce_hex,
    )?;
    let mut store = nonce_store()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    store.record_issued(nonce_hex.clone(), expires_at, now);
    Ok((
        format!("v2.{expires_at}.{nonce_hex}.{}", hex_encode(&mac)),
        expires_at,
    ))
}

#[cfg(unix)]
fn is_same_unix_file(a: &Path, b: &Path) -> bool {
    use std::os::unix::fs::MetadataExt as _;
    match (fs::metadata(a), fs::metadata(b)) {
        (Ok(ma), Ok(mb)) => ma.dev() == mb.dev() && ma.ino() == mb.ino(),
        _ => false,
    }
}

#[cfg(not(unix))]
fn is_same_unix_file(_a: &Path, _b: &Path) -> bool {
    false
}

fn is_same_path_case_aware(a: &Path, b: &Path) -> bool {
    if a == b {
        return true;
    }
    if cfg!(any(target_os = "macos", target_os = "windows")) {
        return a
            .to_string_lossy()
            .eq_ignore_ascii_case(&b.to_string_lossy());
    }
    false
}

fn resolve_safe_output_path(
    args: &Map<String, Value>,
    input_canonical: &Path,
    policy: &McpAccessPolicy,
) -> Result<PathBuf, McpToolError> {
    let raw = args
        .get("output_path")
        .and_then(Value::as_str)
        .ok_or_else(|| {
            McpToolError::InvalidParams("'output_path' 문자열 인수가 필요합니다.".to_string())
        })?
        .trim();
    if raw.is_empty() {
        return Err(McpToolError::InvalidParams(
            "'output_path' 인수는 비어 있을 수 없습니다.".to_string(),
        ));
    }
    if raw.contains('\0') {
        return Err(McpToolError::InvalidParams(
            "'output_path'에 NUL 문자를 포함할 수 없습니다.".to_string(),
        ));
    }
    let candidate = Path::new(raw);
    if candidate
        .components()
        .any(|c| matches!(c, Component::ParentDir))
    {
        return Err(McpToolError::Execution(
            "상위 경로 이동('..')이 포함된 output_path는 허용되지 않습니다.".to_string(),
        ));
    }
    let file_name = candidate.file_name().ok_or_else(|| {
        McpToolError::InvalidParams("'output_path'에 유효한 파일 이름이 필요합니다.".to_string())
    })?;
    let parent = candidate
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));

    // Reject symlinks or directories on the target path itself if it already exists.
    if let Ok(sym) = fs::symlink_metadata(candidate) {
        if sym.file_type().is_symlink() {
            return Err(McpToolError::Execution(
                "심볼릭 링크를 가리키는 output_path에는 쓸 수 없습니다.".to_string(),
            ));
        }
        if sym.is_dir() {
            return Err(McpToolError::Execution(
                "디렉터리 경로를 output_path로 지정할 수 없습니다.".to_string(),
            ));
        }
    }

    #[expect(
        clippy::disallowed_methods,
        reason = "internal symlink and allowed-root containment verification for write output parent"
    )]
    let canon_parent = fs::canonicalize(parent).map_err(|err| {
        McpToolError::Execution(format!("출력 디렉터리를 확인할 수 없습니다: {err}"))
    })?;
    if !canon_parent.is_dir() {
        return Err(McpToolError::Execution(
            "output_path의 상위 경로가 디렉터리가 아닙니다.".to_string(),
        ));
    }
    let resolved = canon_parent.join(file_name);
    ensure_safe_inspect_target(&resolved).map_err(McpToolError::Execution)?;

    if let Some(root) = &policy.allowed_root {
        #[expect(
            clippy::disallowed_methods,
            reason = "internal allowed-root canonical containment check for write output"
        )]
        let canon_root = fs::canonicalize(root).map_err(|err| {
            McpToolError::Execution(format!("허용 루트 디렉터리를 확인할 수 없습니다: {err}"))
        })?;
        if !resolved.starts_with(&canon_root) {
            return Err(McpToolError::Execution(
                "허용된 루트 디렉터리(--allowed-root) 밖의 output_path에는 쓸 수 없습니다."
                    .to_string(),
            ));
        }
    } else if let Some(pinned) = &policy.pinned_document {
        #[expect(
            clippy::disallowed_methods,
            reason = "internal pinned-document parent confinement when --allowed-root is not specified"
        )]
        let canon_pinned = fs::canonicalize(pinned).map_err(|err| {
            McpToolError::Execution(format!("고정 문서 경로를 확인할 수 없습니다: {err}"))
        })?;
        let Some(pinned_parent) = canon_pinned.parent() else {
            return Err(McpToolError::Execution(
                "고정 문서의 상위 디렉터리를 확인할 수 없습니다.".to_string(),
            ));
        };
        if !resolved.starts_with(pinned_parent) {
            return Err(McpToolError::Execution(
                "--document 고정 모드에서는 원본 문서의 상위 디렉터리 밖 output_path에 쓸 수 없습니다."
                    .to_string(),
            ));
        }
    }

    if is_same_path_case_aware(&resolved, input_canonical) {
        return Err(McpToolError::Execution(
            "원본 파일을 덮어쓸 수 없습니다(output_path는 입력 파일 경로와 달라야 합니다)."
                .to_string(),
        ));
    }

    if let Ok(existing_sym) = fs::symlink_metadata(&resolved) {
        if existing_sym.file_type().is_symlink() {
            return Err(McpToolError::Execution(
                "심볼릭 링크를 가리키는 output_path에는 쓸 수 없습니다.".to_string(),
            ));
        }
        if existing_sym.is_dir() {
            return Err(McpToolError::Execution(
                "디렉터리 경로를 output_path로 지정할 수 없습니다.".to_string(),
            ));
        }
        #[expect(
            clippy::disallowed_methods,
            reason = "case-insensitive/hard-link same-file identity verification for existing output path"
        )]
        let canon_existing = fs::canonicalize(&resolved).map_err(|err| {
            McpToolError::Execution(format!("기존 출력 경로를 확인할 수 없습니다: {err}"))
        })?;
        if is_same_path_case_aware(&canon_existing, input_canonical)
            || is_same_unix_file(&canon_existing, input_canonical)
        {
            return Err(McpToolError::Execution(
                "원본 파일을 덮어쓸 수 없습니다(output_path는 입력 파일 경로와 달라야 합니다)."
                    .to_string(),
            ));
        }
        return Err(McpToolError::Execution(
            "대상 output_path 파일이 이미 존재합니다(기존 파일을 덮어쓰지 않으므로 새 경로를 지정하세요)."
                .to_string(),
        ));
    }

    Ok(resolved)
}

fn write_atomic_sibling(target: &Path, bytes: &[u8]) -> Result<(), McpToolError> {
    let parent = target.parent().ok_or_else(|| {
        McpToolError::Execution("출력 파일의 상위 디렉터리를 확인할 수 없습니다.".to_string())
    })?;
    let rand_suffix = random_hex_16()?;
    let tmp_path = parent.join(format!(
        ".consorsoffice-mcp-tmp-{}-{rand_suffix}",
        std::process::id()
    ));
    let write_res: std::io::Result<()> = (|| {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        Ok(())
    })();
    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(McpToolError::Execution(format!(
            "임시 출력 파일 쓰기에 실패했습니다: {err}"
        )));
    }
    // Atomically publish without clobbering any existing file (prevents TOCTOU overwrite).
    match fs::hard_link(&tmp_path, target) {
        Ok(()) => {
            let _ = fs::remove_file(&tmp_path);
            Ok(())
        }
        Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
            let _ = fs::remove_file(&tmp_path);
            Err(McpToolError::Execution(
                "대상 output_path 파일이 이미 존재합니다(기존 파일을 덮어쓰지 않으므로 새 경로를 지정하세요)."
                    .to_string(),
            ))
        }
        Err(err) if err.kind() == std::io::ErrorKind::Unsupported => {
            if fs::symlink_metadata(target).is_ok() {
                let _ = fs::remove_file(&tmp_path);
                return Err(McpToolError::Execution(
                    "대상 output_path 파일이 이미 존재합니다(기존 파일을 덮어쓰지 않으므로 새 경로를 지정하세요)."
                        .to_string(),
                ));
            }
            if let Err(rename_err) = fs::rename(&tmp_path, target) {
                let _ = fs::remove_file(&tmp_path);
                return Err(McpToolError::Execution(format!(
                    "출력 파일 원자 교체에 실패했습니다: {rename_err}"
                )));
            }
            Ok(())
        }
        Err(err) => {
            let _ = fs::remove_file(&tmp_path);
            Err(McpToolError::Execution(format!(
                "출력 파일 원자 생성에 실패했습니다: {err}"
            )))
        }
    }
}

fn redline_output_format(output_path: &Path) -> Result<DocumentFormat, McpToolError> {
    let ext = output_path
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    match ext.as_str() {
        "docx" => Ok(DocumentFormat::Docx),
        "hwpx" => Ok(DocumentFormat::Hwpx),
        _ => Err(McpToolError::Execution(
            "suggest_redlines 출력은 무손실 변경 추적을 지원하는 .docx 또는 .hwpx 경로여야 합니다."
                .to_string(),
        )),
    }
}

fn template_output_format(
    output_path: &Path,
    input_format: DocumentFormat,
) -> Result<DocumentFormat, McpToolError> {
    let ext = output_path
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    match ext.as_str() {
        "docx" => Ok(DocumentFormat::Docx),
        "hwpx" => Ok(DocumentFormat::Hwpx),
        "odt" => Ok(DocumentFormat::Odt),
        "md" => Ok(DocumentFormat::Markdown),
        "txt" => Ok(DocumentFormat::Txt),
        "" if matches!(
            input_format,
            DocumentFormat::Docx
                | DocumentFormat::Hwpx
                | DocumentFormat::Odt
                | DocumentFormat::Markdown
                | DocumentFormat::Txt
        ) =>
        {
            Ok(input_format)
        }
        _ => Err(McpToolError::Execution(
            "fill_template_fields 출력은 .docx, .hwpx, .odt, .md 또는 .txt 경로여야 합니다."
                .to_string(),
        )),
    }
}

fn verify_write_gate(
    policy: &McpAccessPolicy,
    args: &Map<String, Value>,
    tool_name: &str,
    input_sha256: &str,
    canonical_payload: &str,
    output_path: &Path,
) -> Result<(), McpToolError> {
    if !policy.allow_write {
        return Err(McpToolError::Execution(
            "쓰기 도구가 비활성화되어 있습니다(--allow-write 플래그를 지정해 MCP 서버를 시작해야 합니다)."
                .to_string(),
        ));
    }
    let supplied = args
        .get("approval_token")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            McpToolError::Execution(
                "dry_run=false 적용에는 dry_run 미리보기에서 발급된 approval_token이 필요합니다."
                    .to_string(),
            )
        })?;
    let mut parts = supplied.split('.');
    let (Some("v2"), Some(exp_str), Some(nonce_hex), Some(mac_hex), None) = (
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
    ) else {
        return Err(McpToolError::Execution(
            "approval_token 형식이 올바르지 않습니다(dry_run을 다시 실행해 새 토큰을 발급받으세요)."
                .to_string(),
        ));
    };
    let expires_at = exp_str.parse::<u64>().map_err(|_| {
        McpToolError::Execution("approval_token 만료 시각 형식이 올바르지 않습니다.".to_string())
    })?;
    if nonce_hex.len() != 32 || !nonce_hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(McpToolError::Execution(
            "approval_token 난스 형식이 올바르지 않습니다.".to_string(),
        ));
    }
    let supplied_mac = hex_decode_32(mac_hex).ok_or_else(|| {
        McpToolError::Execution("approval_token 서명 형식이 올바르지 않습니다.".to_string())
    })?;
    let now = now_unix_secs();
    if now > expires_at {
        return Err(McpToolError::Execution(
            "approval_token이 만료되었습니다(dry_run을 다시 실행해 새 토큰을 발급받으세요)."
                .to_string(),
        ));
    }
    let expected_mac = compute_approval_mac(
        tool_name,
        input_sha256,
        canonical_payload,
        output_path,
        expires_at,
        nonce_hex,
    )?;
    if !bool::from(supplied_mac.ct_eq(&expected_mac)) {
        return Err(McpToolError::Execution(
            "approval_token이 일치하지 않습니다(원본 파일·연산·output_path 변경 여부를 확인하고 dry_run을 다시 실행하세요)."
                .to_string(),
        ));
    }
    let consumed = nonce_store()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .consume(nonce_hex, now);
    if !consumed {
        return Err(McpToolError::Execution(
            "이미 사용되었거나 만료된 approval_token입니다(재사용할 수 없으므로 dry_run을 다시 실행하세요)."
                .to_string(),
        ));
    }
    Ok(())
}

pub(super) fn exec_suggest_redlines(
    args: &Map<String, Value>,
    policy: &McpAccessPolicy,
) -> Result<String, McpToolError> {
    let dry_run = args.get("dry_run").and_then(Value::as_bool).unwrap_or(true);
    let raw_ops = args
        .get("operations")
        .and_then(Value::as_array)
        .ok_or_else(|| {
            McpToolError::InvalidParams("'operations' 배열 인수가 필요합니다.".to_string())
        })?;
    if raw_ops.is_empty() || raw_ops.len() > MAX_REDLINE_OPS {
        return Err(McpToolError::InvalidParams(format!(
            "operations 개수는 1..={MAX_REDLINE_OPS} 범위여야 합니다."
        )));
    }

    let mut parsed_ops: Vec<CopilotOperation> = Vec::with_capacity(raw_ops.len());
    let mut canonical_ops_json: Vec<Value> = Vec::with_capacity(raw_ops.len());
    for item in raw_ops {
        let obj = item.as_object().ok_or_else(|| {
            McpToolError::InvalidParams("각 operation 항목은 객체여야 합니다.".to_string())
        })?;
        let paragraph_index = parse_required_non_neg_usize(obj, "paragraph_index")?;
        let target_span = obj
            .get("target_span")
            .and_then(Value::as_str)
            .ok_or_else(|| {
                McpToolError::InvalidParams("'target_span' 문자열이 필요합니다.".to_string())
            })?
            .to_string();
        let replacement = obj
            .get("replacement")
            .and_then(Value::as_str)
            .ok_or_else(|| {
                McpToolError::InvalidParams("'replacement' 문자열이 필요합니다.".to_string())
            })?
            .to_string();
        let rationale_comment = obj
            .get("rationale_comment")
            .and_then(Value::as_str)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let author = obj
            .get("author")
            .and_then(Value::as_str)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        canonical_ops_json.push(json!({
            "paragraph_index": paragraph_index,
            "target_span": target_span,
            "replacement": replacement,
            "rationale_comment": rationale_comment,
            "author": author,
        }));
        parsed_ops.push(CopilotOperation::DocSuggestRedline {
            paragraph_index,
            target_span,
            replacement,
            rationale_comment,
            author,
        });
    }

    let input_path = resolve_target_path(args, policy)?;
    let output_path = resolve_safe_output_path(args, &input_path, policy)?;
    let out_format = redline_output_format(&output_path)?;
    let (bytes, file_name) = read_target_bytes(&input_path)?;
    let input_sha256 = sha256_hex(&bytes);

    let (decoded, _, _) = UniversalFormatConverter::decode_rich_full(&bytes, file_name.as_deref())
        .map_err(|err| McpToolError::Execution(err.to_string()))?;
    let DecodedContent::Document(mut doc) = decoded.content else {
        return Err(McpToolError::Execution(
            "suggest_redlines는 문서 형식(DOCX/HWPX/ODT/MD/TXT)에서만 실행할 수 있습니다."
                .to_string(),
        ));
    };

    let summaries = apply_doc_redlines_to_rich_document(&mut doc, &parsed_ops)
        .map_err(|err| McpToolError::Execution(err.to_string()))?;

    let canonical_payload = Value::Array(canonical_ops_json).to_string();

    let diffs: Vec<Value> = summaries
        .iter()
        .map(|s| {
            json!({
                "paragraphIndex": s.paragraph_index,
                "targetSpan": s.target_span,
                "replacement": s.replacement,
                "rationaleComment": s.rationale_comment,
                "author": s.author,
                "before": s.before,
                "after": s.after,
            })
        })
        .collect();

    if dry_run {
        let (approval_token, expires_at) = issue_approval_token(
            "suggest_redlines",
            &input_sha256,
            &canonical_payload,
            &output_path,
        )?;
        return clamp_output(
            json!({
                "status": "dry_run",
                "applied": false,
                "inputPath": input_path.to_string_lossy(),
                "outputPath": output_path.to_string_lossy(),
                "outputFormat": format!("{out_format:?}").to_ascii_lowercase(),
                "inputSha256": input_sha256,
                "approvalToken": approval_token,
                "approvalExpiresAt": expires_at,
                "changeCount": diffs.len(),
                "diffs": diffs,
            })
            .to_string(),
        );
    }

    verify_write_gate(
        policy,
        args,
        "suggest_redlines",
        &input_sha256,
        &canonical_payload,
        &output_path,
    )?;
    let encoded = UniversalFormatConverter::encode_rich(&doc, out_format, None)
        .map_err(|err| McpToolError::Execution(err.to_string()))?;
    write_atomic_sibling(&output_path, &encoded)?;

    clamp_output(
        json!({
            "status": "applied",
            "applied": true,
            "inputPath": input_path.to_string_lossy(),
            "outputPath": output_path.to_string_lossy(),
            "outputFormat": format!("{out_format:?}").to_ascii_lowercase(),
            "bytesWritten": encoded.len(),
            "changeCount": diffs.len(),
            "diffs": diffs,
        })
        .to_string(),
    )
}

pub(super) fn exec_fill_template_fields(
    args: &Map<String, Value>,
    policy: &McpAccessPolicy,
) -> Result<String, McpToolError> {
    let dry_run = args.get("dry_run").and_then(Value::as_bool).unwrap_or(true);
    let raw_fields = args
        .get("fields")
        .and_then(Value::as_object)
        .ok_or_else(|| {
            McpToolError::InvalidParams("'fields' 객체 인수가 필요합니다.".to_string())
        })?;
    if raw_fields.is_empty() || raw_fields.len() > MAX_TEMPLATE_FIELDS {
        return Err(McpToolError::InvalidParams(format!(
            "fields 키 개수는 1..={MAX_TEMPLATE_FIELDS} 범위여야 합니다."
        )));
    }

    let mut seen_keys: HashSet<String> = HashSet::with_capacity(raw_fields.len());
    let mut pairs: Vec<(String, String)> = Vec::with_capacity(raw_fields.len());
    for (k, v) in raw_fields {
        let key = k.trim();
        if key.is_empty() || key.len() > MAX_TEMPLATE_KEY_BYTES || key.chars().any(char::is_control)
        {
            return Err(McpToolError::InvalidParams(format!(
                "템플릿 필드 키 '{k}'가 비어 있거나 허용 규칙을 위반했습니다."
            )));
        }
        if !seen_keys.insert(key.to_string()) {
            return Err(McpToolError::InvalidParams(format!(
                "중복된 템플릿 필드 키('{key}')가 지정되었습니다."
            )));
        }
        let val = v.as_str().ok_or_else(|| {
            McpToolError::InvalidParams(format!("템플릿 필드 '{k}'의 값은 문자열이어야 합니다."))
        })?;
        if val.len() > MAX_TEMPLATE_VALUE_BYTES
            || val.chars().any(|c| {
                (c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
                    || matches!(c, '\u{FFFE}' | '\u{FFFF}')
            })
        {
            return Err(McpToolError::InvalidParams(format!(
                "템플릿 필드 '{k}'의 값이 허용 길이를 초과했거나 제어 문자를 포함했습니다."
            )));
        }
        pairs.push((key.to_string(), val.to_string()));
    }
    pairs.sort_by(|a, b| a.0.cmp(&b.0));

    let input_path = resolve_target_path(args, policy)?;
    let output_path = resolve_safe_output_path(args, &input_path, policy)?;
    let (bytes, file_name) = read_target_bytes(&input_path)?;
    let input_sha256 = sha256_hex(&bytes);

    let (decoded, _, _) = UniversalFormatConverter::decode_rich_full(&bytes, file_name.as_deref())
        .map_err(|err| McpToolError::Execution(err.to_string()))?;
    let out_format = template_output_format(&output_path, decoded.format)?;
    let DecodedContent::Document(mut doc) = decoded.content else {
        return Err(McpToolError::Execution(
            "fill_template_fields는 문서 형식(DOCX/HWPX/ODT/MD/TXT)에서만 실행할 수 있습니다."
                .to_string(),
        ));
    };

    let diffs_raw = apply_template_fields_to_rich_document(&mut doc, &pairs)
        .map_err(|err| McpToolError::Execution(err.to_string()))?;

    let matched_keys: HashSet<&str> = diffs_raw.iter().map(|d| d.field_key.as_str()).collect();
    let unmatched_keys: Vec<&str> = pairs
        .iter()
        .map(|(k, _)| k.as_str())
        .filter(|k| !matched_keys.contains(k))
        .collect();

    let canonical_payload =
        Value::Array(pairs.iter().map(|(k, v)| json!([k, v])).collect::<Vec<_>>()).to_string();

    let diffs: Vec<Value> = diffs_raw
        .iter()
        .map(|d| {
            json!({
                "location": d.location,
                "fieldKey": d.field_key,
                "matchKind": d.match_kind,
                "before": d.before,
                "after": d.after,
            })
        })
        .collect();

    if dry_run {
        let (approval_token, expires_at) = issue_approval_token(
            "fill_template_fields",
            &input_sha256,
            &canonical_payload,
            &output_path,
        )?;
        return clamp_output(
            json!({
                "status": "dry_run",
                "applied": false,
                "inputPath": input_path.to_string_lossy(),
                "outputPath": output_path.to_string_lossy(),
                "outputFormat": format!("{out_format:?}").to_ascii_lowercase(),
                "inputSha256": input_sha256,
                "approvalToken": approval_token,
                "approvalExpiresAt": expires_at,
                "matchedCount": diffs.len(),
                "unmatchedKeys": unmatched_keys,
                "diffs": diffs,
            })
            .to_string(),
        );
    }

    verify_write_gate(
        policy,
        args,
        "fill_template_fields",
        &input_sha256,
        &canonical_payload,
        &output_path,
    )?;
    let encoded = UniversalFormatConverter::encode_rich(&doc, out_format, None)
        .map_err(|err| McpToolError::Execution(err.to_string()))?;
    write_atomic_sibling(&output_path, &encoded)?;

    clamp_output(
        json!({
            "status": "applied",
            "applied": true,
            "inputPath": input_path.to_string_lossy(),
            "outputPath": output_path.to_string_lossy(),
            "outputFormat": format!("{out_format:?}").to_ascii_lowercase(),
            "bytesWritten": encoded.len(),
            "matchedCount": diffs.len(),
            "unmatchedKeys": unmatched_keys,
            "diffs": diffs,
        })
        .to_string(),
    )
}
