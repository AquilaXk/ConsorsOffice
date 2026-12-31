//! Metadata-only tamper-evident rotating JSONL audit log for enterprise deployments.
//!
//! Reference patterns:
//! - Domain-separated SHA-256 hash chaining (`"consorsoffice.audit.v1\0" || prev_hash || canonical_payload`)
//!   modeled after RFC 6962 / google/trillian (Apache-2.0).
//! - Fixed location `<app_data_dir>/audit/audit.jsonl` with bounded size/count rotation
//!   (`audit.1.jsonl`..`audit.N.jsonl`), symlink rejection (`symlink_metadata` + `O_NOFOLLOW` on Unix),
//!   Unix `0600` file permissions, and mutex-serialized append + `sync_data()`.
//!
//! Security invariant: raw prompts, document contexts, model replies, file paths, and API keys are
//! structurally absent from [`AuditLogEntry`] and must never be written to the audit log.

use consorsoffice_app::copilot::types::{CopilotAuditEvent, NetworkMode, PiiMode};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

pub const AUDIT_DIR_NAME: &str = "audit";
pub const AUDIT_ACTIVE_FILE: &str = "audit.jsonl";
pub const AUDIT_SCHEMA_VERSION: u32 = 1;
pub const DEFAULT_AUDIT_MAX_FILE_BYTES: u64 = 10 * 1024 * 1024;
pub const MAX_AUDIT_MAX_FILE_BYTES: u64 = 100 * 1024 * 1024;
pub const DEFAULT_AUDIT_MAX_FILES: u8 = 5;
pub const MAX_AUDIT_MAX_FILES: u8 = 32;
pub const MAX_AUDIT_EXPORT_BYTES: usize = 512 * 1024;

const AUDIT_HASH_DOMAIN_TAG: &[u8] = b"consorsoffice.audit.v1\0";
const GENESIS_PREV_HASH: &str = "0000000000000000000000000000000000000000000000000000000000000000";
const HEX_LOWER_LUT: &[u8; 16] = b"0123456789abcdef";
const MAX_FIELD_BYTES: usize = 256;
const MAX_TOKEN_BYTES: usize = 64;
const MAX_SCHEMA_HASH_PREFIX_CHARS: usize = 12;
const MAX_AUDIT_LINE_BYTES: usize = 16 * 1024;
const MAX_VERIFY_FILE_BYTES: u64 = MAX_AUDIT_MAX_FILE_BYTES + (64 * 1024);
const MAX_VERIFY_ENTRIES_PER_FILE: usize = 2_000_000;
const MAX_SUMMARY_SCAN_ENTRIES: usize = 250_000;
const MAX_TTFT_SAMPLES: usize = 65_536;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AuditLogConfig {
    pub enabled: bool,
    pub max_file_bytes: u64,
    pub max_files: u8,
}

impl Default for AuditLogConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            max_file_bytes: DEFAULT_AUDIT_MAX_FILE_BYTES,
            max_files: DEFAULT_AUDIT_MAX_FILES,
        }
    }
}

impl AuditLogConfig {
    pub fn validate(self) -> Result<Self, String> {
        if self.max_file_bytes == 0 || self.max_file_bytes > MAX_AUDIT_MAX_FILE_BYTES {
            return Err(format!(
                "감사 로그 파일 크기 상한은 1 B 이상 {} MiB 이하이어야 합니다.",
                MAX_AUDIT_MAX_FILE_BYTES / (1024 * 1024)
            ));
        }
        if self.max_files == 0 || self.max_files > MAX_AUDIT_MAX_FILES {
            return Err(format!(
                "감사 로그 보관 파일 수는 1 이상 {MAX_AUDIT_MAX_FILES} 이하이어야 합니다."
            ));
        }
        Ok(self)
    }
}

/// Canonical metadata-only audit payload hashed into [`AuditLogEntry::hash`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct AuditLogPayloadRef<'a> {
    v: u32,
    seq: u64,
    ts_ms: u64,
    prev_hash: &'a str,
    event: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    module: Option<&'a str>,
    provider: &'a str,
    model: &'a str,
    host: &'a str,
    network_mode: &'a str,
    pii_mode: &'a str,
    pii_redacted_count: usize,
    zdr_applied: bool,
    outcome: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    error_kind: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    in_tokens: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    out_tokens: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mcp_server_hash: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mcp_tool_name: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mcp_approval_tier: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    latency_bucket: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cached_tokens: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cache_write_tokens: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ttft_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cost_nano_usd: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    taint_level: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mcp_rug_pull_detected: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mcp_shadowing_detected: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mcp_schema_hash_prefix: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    subject_kind: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    detail_code: Option<&'a str>,
}

/// Persisted JSONL audit line. Contains strictly metadata — no prompts, replies, paths, or secrets.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct AuditLogEntry {
    pub v: u32,
    pub seq: u64,
    pub ts_ms: u64,
    pub prev_hash: String,
    pub event: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub module: Option<String>,
    pub provider: String,
    pub model: String,
    pub host: String,
    pub network_mode: String,
    pub pii_mode: String,
    pub pii_redacted_count: usize,
    pub zdr_applied: bool,
    pub outcome: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub in_tokens: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub out_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mcp_server_hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mcp_tool_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mcp_approval_tier: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub latency_bucket: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cached_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cache_write_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ttft_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost_nano_usd: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub taint_level: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mcp_rug_pull_detected: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mcp_shadowing_detected: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mcp_schema_hash_prefix: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subject_kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail_code: Option<String>,
    pub hash: String,
}

/// Optional metadata-only observability telemetry attached to a Copilot audit record.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct AuditTelemetryExtras<'a> {
    pub cached_tokens: Option<u64>,
    pub cache_write_tokens: Option<u64>,
    pub ttft_ms: Option<u64>,
    pub cost_nano_usd: Option<u64>,
    pub taint_level: Option<&'a str>,
    pub mcp_rug_pull_detected: Option<bool>,
    pub mcp_shadowing_detected: Option<bool>,
    pub mcp_schema_hash_prefix: Option<&'a str>,
}

/// Metadata-only audit event for local MCP `tools/list` and `tools/call` operations.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct McpAuditEvent<'a> {
    pub event: &'a str,
    pub server_hash: &'a str,
    pub tool_name: Option<&'a str>,
    pub approval_tier: Option<&'a str>,
    pub network_mode: NetworkMode,
    pub pii_mode: PiiMode,
    pub outcome: &'a str,
    pub error_kind: Option<&'a str>,
    pub latency_ms: u64,
    pub rug_pull_detected: bool,
    pub shadowing_detected: bool,
    pub schema_hash_prefix: Option<&'a str>,
}

/// Metadata-only audit event for document saves, PDF exports, and updater actions.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SecurityAuditEvent<'a> {
    pub event: &'a str,
    pub subject_kind: &'a str,
    pub outcome: &'a str,
    pub detail_code: &'a str,
    pub network_mode: NetworkMode,
    pub pii_mode: PiiMode,
}

pub const fn latency_bucket(duration_ms: u64) -> &'static str {
    match duration_ms {
        0..=9 => "<10ms",
        10..=49 => "10-50ms",
        50..=249 => "50-250ms",
        250..=999 => "250-1000ms",
        1_000..=4_999 => "1-5s",
        _ => ">=5s",
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuditVerifyReport {
    pub files_checked: usize,
    pub rotated_files: usize,
    pub entries_verified: usize,
    pub last_seq: u64,
    pub last_hash: String,
}

/// Wire contract response for `action: "copilot_audit_verify"`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditVerifyOutcome {
    pub ok: bool,
    pub verified_entries: usize,
    pub rotated_files: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub broken_at_line: Option<usize>,
}

/// Wire contract response for `action: "copilot_audit_export"`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditExportResult {
    pub ok: bool,
    pub format: &'static str,
    pub entry_count: usize,
    pub truncated: bool,
    pub content: String,
}

/// Wire contract response for `action: "copilot_audit_summary"` (metadata-only telemetry).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditMetricsSummary {
    pub ok: bool,
    pub total_entries: usize,
    pub total_cached_tokens: u64,
    pub total_cache_write_tokens: u64,
    pub cache_hit_rate_pct: f64,
    pub median_ttft_ms: u64,
    pub total_cost_nano_usd: u64,
    pub mcp_rug_pull_blocks: usize,
    pub taint_blocks: usize,
    pub rotated_files: usize,
}

fn sanitize_schema_hash_prefix(raw: &str) -> Option<String> {
    let prefix: String = raw
        .trim()
        .chars()
        .filter(char::is_ascii_hexdigit)
        .take(MAX_SCHEMA_HASH_PREFIX_CHARS)
        .map(|c| c.to_ascii_lowercase())
        .collect();
    (!prefix.is_empty()).then_some(prefix)
}

fn sanitize_meta(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len().min(MAX_FIELD_BYTES));
    for ch in raw.trim().chars() {
        if ch.is_control() {
            continue;
        }
        if out.len() + ch.len_utf8() > MAX_FIELD_BYTES {
            break;
        }
        out.push(ch);
    }
    out
}

/// Strips delimiters, whitespace, and non-ASCII bytes and caps output at [`MAX_TOKEN_BYTES`] so
/// only short ASCII `[A-Za-z0-9._-]` tokens are stored. This does not redact words extracted from
/// arbitrary strings; callers must pass static enum/code tokens, never paths or document text.
fn sanitize_token(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len().min(MAX_TOKEN_BYTES));
    for b in raw.trim().bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-') {
            if out.len() >= MAX_TOKEN_BYTES {
                break;
            }
            out.push(b as char);
        }
    }
    out
}

fn is_valid_hex_sha256(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn compute_entry_hash(prev_hash: &str, canonical_payload: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(AUDIT_HASH_DOMAIN_TAG);
    hasher.update(prev_hash.as_bytes());
    hasher.update(canonical_payload.as_bytes());
    let digest = hasher.finalize();
    let mut hex_buf = [0u8; 64];
    for (idx, byte) in digest.iter().enumerate() {
        hex_buf[idx * 2] = HEX_LOWER_LUT[usize::from(byte >> 4)];
        hex_buf[idx * 2 + 1] = HEX_LOWER_LUT[usize::from(byte & 0x0F)];
    }
    String::from_utf8(hex_buf.to_vec()).unwrap_or_default()
}

fn canonical_payload_for(entry: &AuditLogEntry) -> Result<String, String> {
    let payload = AuditLogPayloadRef {
        v: entry.v,
        seq: entry.seq,
        ts_ms: entry.ts_ms,
        prev_hash: &entry.prev_hash,
        event: &entry.event,
        module: entry.module.as_deref(),
        provider: &entry.provider,
        model: &entry.model,
        host: &entry.host,
        network_mode: &entry.network_mode,
        pii_mode: &entry.pii_mode,
        pii_redacted_count: entry.pii_redacted_count,
        zdr_applied: entry.zdr_applied,
        outcome: &entry.outcome,
        error_kind: entry.error_kind.as_deref(),
        in_tokens: entry.in_tokens,
        out_tokens: entry.out_tokens,
        mcp_server_hash: entry.mcp_server_hash.as_deref(),
        mcp_tool_name: entry.mcp_tool_name.as_deref(),
        mcp_approval_tier: entry.mcp_approval_tier.as_deref(),
        latency_bucket: entry.latency_bucket.as_deref(),
        cached_tokens: entry.cached_tokens,
        cache_write_tokens: entry.cache_write_tokens,
        ttft_ms: entry.ttft_ms,
        cost_nano_usd: entry.cost_nano_usd,
        taint_level: entry.taint_level.as_deref(),
        mcp_rug_pull_detected: entry.mcp_rug_pull_detected,
        mcp_shadowing_detected: entry.mcp_shadowing_detected,
        mcp_schema_hash_prefix: entry.mcp_schema_hash_prefix.as_deref(),
        subject_kind: entry.subject_kind.as_deref(),
        detail_code: entry.detail_code.as_deref(),
    };
    serde_json::to_string(&payload)
        .map_err(|_| "감사 로그 항목을 직렬화하지 못했습니다.".to_string())
}

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|d| u64::try_from(d.as_millis()).ok())
        .unwrap_or(0)
}

fn ensure_not_symlink_dir(dir: &Path) -> Result<(), String> {
    match fs::symlink_metadata(dir) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || !meta.is_dir() {
                return Err(
                    "감사 로그 디렉터리는 심볼릭 링크가 아닌 일반 디렉터리여야 합니다.".to_string(),
                );
            }
            Ok(())
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            #[cfg(unix)]
            {
                use std::os::unix::fs::DirBuilderExt;
                fs::DirBuilder::new()
                    .recursive(true)
                    .mode(0o700)
                    .create(dir)
                    .map_err(|_| "감사 로그 디렉터리를 생성하지 못했습니다.".to_string())?;
            }
            #[cfg(not(unix))]
            {
                fs::create_dir_all(dir)
                    .map_err(|_| "감사 로그 디렉터리를 생성하지 못했습니다.".to_string())?;
            }
            // Re-check metadata after creation.
            let meta = fs::symlink_metadata(dir)
                .map_err(|_| "감사 로그 디렉터리를 확인할 수 없습니다.".to_string())?;
            if meta.file_type().is_symlink() || !meta.is_dir() {
                return Err(
                    "감사 로그 디렉터리는 심볼릭 링크가 아닌 일반 디렉터리여야 합니다.".to_string(),
                );
            }
            Ok(())
        }
        Err(_) => Err("감사 로그 디렉터리를 확인할 수 없습니다.".to_string()),
    }
}

fn ensure_safe_file_if_exists(path: &Path) -> Result<Option<u64>, String> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || !meta.is_file() {
                return Err(
                    "감사 로그 파일은 심볼릭 링크가 아닌 일반 파일이어야 합니다.".to_string(),
                );
            }
            Ok(Some(meta.len()))
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err("감사 로그 파일 상태를 확인할 수 없습니다.".to_string()),
    }
}

fn open_append_secure(path: &Path) -> Result<fs::File, String> {
    let _ = ensure_safe_file_if_exists(path)?;
    let mut opts = OpenOptions::new();
    opts.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
        opts.custom_flags(libc::O_NOFOLLOW);
    }
    let file = opts
        .open(path)
        .map_err(|_| "감사 로그 파일을 열지 못했습니다.".to_string())?;
    let meta = file
        .metadata()
        .map_err(|_| "감사 로그 파일 메타데이터를 확인할 수 없습니다.".to_string())?;
    if !meta.is_file() {
        return Err("감사 로그 파일은 일반 파일이어야 합니다.".to_string());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.set_permissions(fs::Permissions::from_mode(0o600))
            .map_err(|_| "감사 로그 파일 권한(0600)을 설정하지 못했습니다.".to_string())?;
    }
    Ok(file)
}

fn open_read_secure(path: &Path) -> Result<fs::File, String> {
    let len = ensure_safe_file_if_exists(path)?
        .ok_or_else(|| "감사 로그 파일이 없습니다.".to_string())?;
    if len > MAX_VERIFY_FILE_BYTES {
        return Err("감사 로그 파일 크기가 검증 허용 상한을 초과했습니다.".to_string());
    }
    let mut opts = OpenOptions::new();
    opts.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.custom_flags(libc::O_NOFOLLOW);
    }
    let file = opts
        .open(path)
        .map_err(|_| "감사 로그 파일을 읽지 못했습니다.".to_string())?;
    let meta = file
        .metadata()
        .map_err(|_| "감사 로그 파일 메타데이터를 확인할 수 없습니다.".to_string())?;
    if !meta.is_file() || meta.len() > MAX_VERIFY_FILE_BYTES {
        return Err("감사 로그 파일 검증에 실패했습니다.".to_string());
    }
    Ok(file)
}

fn read_bounded_line<R: BufRead>(
    reader: &mut R,
    buf: &mut Vec<u8>,
) -> Result<Option<String>, String> {
    buf.clear();
    let limit = (MAX_AUDIT_LINE_BYTES + 1) as u64;
    let n = reader
        .by_ref()
        .take(limit)
        .read_until(b'\n', buf)
        .map_err(|_| "감사 로그를 읽지 못했습니다.".to_string())?;
    if n == 0 {
        return Ok(None);
    }
    if buf.len() > MAX_AUDIT_LINE_BYTES {
        return Err("감사 로그 줄 크기가 허용 상한을 초과했습니다.".to_string());
    }
    while matches!(buf.last(), Some(b'\n' | b'\r')) {
        buf.pop();
    }
    String::from_utf8(buf.clone())
        .map(Some)
        .map_err(|_| "감사 로그가 올바른 UTF-8 형식이 아닙니다.".to_string())
}

fn rotated_path(dir: &Path, index: u8) -> PathBuf {
    dir.join(format!("audit.{index}.jsonl"))
}

fn read_last_chain_tip(dir: &Path, max_files: u8) -> Result<(u64, String), String> {
    let mut candidates = Vec::with_capacity(usize::from(max_files) + 1);
    candidates.push(dir.join(AUDIT_ACTIVE_FILE));
    for idx in 1..=max_files {
        candidates.push(rotated_path(dir, idx));
    }
    for path in candidates {
        let Some(len) = ensure_safe_file_if_exists(&path)? else {
            continue;
        };
        if len == 0 {
            continue;
        }
        let file = open_read_secure(&path)?;
        let mut reader = BufReader::new(file);
        let mut line_buf = Vec::new();
        let mut last_line: Option<String> = None;
        while let Some(line) = read_bounded_line(&mut reader, &mut line_buf)? {
            if !line.trim().is_empty() {
                last_line = Some(line);
            }
        }
        if let Some(raw) = last_line {
            let entry: AuditLogEntry = serde_json::from_str(&raw)
                .map_err(|_| "기존 감사 로그 항목이 손상되었습니다.".to_string())?;
            if !is_valid_hex_sha256(&entry.hash) {
                return Err("기존 감사 로그 해시 형식이 올바르지 않습니다.".to_string());
            }
            return Ok((entry.seq, entry.hash));
        }
    }
    Ok((0, GENESIS_PREV_HASH.to_string()))
}

struct AuditLogState {
    last_seq: u64,
    last_hash: String,
}

pub struct AuditLogger {
    dir: PathBuf,
    config: AuditLogConfig,
    state: Mutex<AuditLogState>,
}

impl AuditLogger {
    /// Opens (or creates) the fixed `<app_data_dir>/audit/` logger.
    pub fn open_under_app_data(
        app_data_dir: &Path,
        config: AuditLogConfig,
    ) -> Result<Self, String> {
        Self::open_in_dir(app_data_dir.join(AUDIT_DIR_NAME), config)
    }

    /// Opens an audit logger directly in `dir` (fixed by caller/tests; never user-supplied).
    pub fn open_in_dir(dir: PathBuf, config: AuditLogConfig) -> Result<Self, String> {
        let config = config.validate()?;
        ensure_not_symlink_dir(&dir)?;
        let (last_seq, last_hash) = read_last_chain_tip(&dir, config.max_files)?;
        Ok(Self {
            dir,
            config,
            state: Mutex::new(AuditLogState {
                last_seq,
                last_hash,
            }),
        })
    }

    #[cfg(test)]
    pub fn dir(&self) -> &Path {
        &self.dir
    }

    #[cfg(test)]
    pub fn append_event_at(
        &self,
        event: &CopilotAuditEvent<'_>,
        ts_ms: u64,
    ) -> Result<AuditLogEntry, String> {
        let extras = telemetry_extras_from_event(event);
        self.append_event_with_telemetry_at(event, &extras, ts_ms)
    }

    pub fn append_event_with_telemetry_at(
        &self,
        event: &CopilotAuditEvent<'_>,
        extras: &AuditTelemetryExtras<'_>,
        ts_ms: u64,
    ) -> Result<AuditLogEntry, String> {
        let entry = AuditLogEntry {
            v: AUDIT_SCHEMA_VERSION,
            seq: 0,
            ts_ms,
            prev_hash: String::new(),
            event: sanitize_meta(event.event),
            module: event.module.map(sanitize_meta).filter(|s| !s.is_empty()),
            provider: sanitize_meta(event.provider),
            model: sanitize_meta(event.model),
            host: sanitize_meta(event.host),
            network_mode: event.network_mode.as_str().to_string(),
            pii_mode: event.pii_mode.as_str().to_string(),
            pii_redacted_count: event.pii_redacted_count,
            zdr_applied: event.zdr_applied,
            outcome: sanitize_meta(event.outcome),
            error_kind: event
                .error_kind
                .map(sanitize_meta)
                .filter(|s| !s.is_empty()),
            in_tokens: event.in_tokens,
            out_tokens: event.out_tokens,
            mcp_server_hash: None,
            mcp_tool_name: None,
            mcp_approval_tier: None,
            latency_bucket: None,
            cached_tokens: extras.cached_tokens.or(event.cached_tokens),
            cache_write_tokens: extras.cache_write_tokens.or(event.cache_write_tokens),
            ttft_ms: extras.ttft_ms.or(event.ttft_ms),
            cost_nano_usd: extras.cost_nano_usd.or(event.cost_nano_usd),
            taint_level: extras
                .taint_level
                .or(event.taint_level)
                .map(sanitize_meta)
                .filter(|s| !s.is_empty()),
            mcp_rug_pull_detected: extras.mcp_rug_pull_detected,
            mcp_shadowing_detected: extras.mcp_shadowing_detected,
            mcp_schema_hash_prefix: extras
                .mcp_schema_hash_prefix
                .and_then(sanitize_schema_hash_prefix),
            subject_kind: None,
            detail_code: None,
            hash: String::new(),
        };
        self.append_entry(entry)
    }

    pub fn append_mcp_event(&self, event: &McpAuditEvent<'_>) -> Result<AuditLogEntry, String> {
        self.append_mcp_event_at(event, now_unix_ms())
    }

    pub fn append_mcp_event_at(
        &self,
        event: &McpAuditEvent<'_>,
        ts_ms: u64,
    ) -> Result<AuditLogEntry, String> {
        let entry = AuditLogEntry {
            v: AUDIT_SCHEMA_VERSION,
            seq: 0,
            ts_ms,
            prev_hash: String::new(),
            event: sanitize_meta(event.event),
            module: None,
            provider: "mcp".to_string(),
            model: "local-stdio".to_string(),
            host: "localhost".to_string(),
            network_mode: event.network_mode.as_str().to_string(),
            pii_mode: event.pii_mode.as_str().to_string(),
            pii_redacted_count: 0,
            zdr_applied: true,
            outcome: sanitize_meta(event.outcome),
            error_kind: event
                .error_kind
                .map(sanitize_meta)
                .filter(|s| !s.is_empty()),
            in_tokens: None,
            out_tokens: None,
            mcp_server_hash: Some(sanitize_meta(event.server_hash)).filter(|s| !s.is_empty()),
            mcp_tool_name: event.tool_name.map(sanitize_meta).filter(|s| !s.is_empty()),
            mcp_approval_tier: event
                .approval_tier
                .map(sanitize_meta)
                .filter(|s| !s.is_empty()),
            latency_bucket: Some(latency_bucket(event.latency_ms).to_string()),
            cached_tokens: None,
            cache_write_tokens: None,
            ttft_ms: None,
            cost_nano_usd: None,
            taint_level: None,
            mcp_rug_pull_detected: event.rug_pull_detected.then_some(true),
            mcp_shadowing_detected: event.shadowing_detected.then_some(true),
            mcp_schema_hash_prefix: event
                .schema_hash_prefix
                .and_then(sanitize_schema_hash_prefix),
            subject_kind: None,
            detail_code: None,
            hash: String::new(),
        };
        self.append_entry(entry)
    }

    /// Appends a metadata-only document/updater security event into the SHA-256 hash chain.
    /// Strict ASCII token sanitization prevents file paths, document contents, or secrets from
    /// entering the persisted record.
    pub fn append_security_event_at(
        &self,
        event: &SecurityAuditEvent<'_>,
        ts_ms: u64,
    ) -> Result<AuditLogEntry, String> {
        let entry = AuditLogEntry {
            v: AUDIT_SCHEMA_VERSION,
            seq: 0,
            ts_ms,
            prev_hash: String::new(),
            event: sanitize_token(event.event),
            module: None,
            provider: "desktop".to_string(),
            model: "local".to_string(),
            host: "localhost".to_string(),
            network_mode: event.network_mode.as_str().to_string(),
            pii_mode: event.pii_mode.as_str().to_string(),
            pii_redacted_count: 0,
            zdr_applied: event.subject_kind == "document" || event.subject_kind == "pdf",
            outcome: sanitize_token(event.outcome),
            error_kind: None,
            in_tokens: None,
            out_tokens: None,
            mcp_server_hash: None,
            mcp_tool_name: None,
            mcp_approval_tier: None,
            latency_bucket: None,
            cached_tokens: None,
            cache_write_tokens: None,
            ttft_ms: None,
            cost_nano_usd: None,
            taint_level: None,
            mcp_rug_pull_detected: None,
            mcp_shadowing_detected: None,
            mcp_schema_hash_prefix: None,
            subject_kind: Some(sanitize_token(event.subject_kind)).filter(|s| !s.is_empty()),
            detail_code: Some(sanitize_token(event.detail_code)).filter(|s| !s.is_empty()),
            hash: String::new(),
        };
        self.append_entry(entry)
    }

    fn append_entry(&self, mut entry: AuditLogEntry) -> Result<AuditLogEntry, String> {
        let mut guard = self
            .state
            .lock()
            .map_err(|_| "감사 로그 잠금을 획득하지 못했습니다.".to_string())?;
        ensure_not_symlink_dir(&self.dir)?;

        let seq = guard.last_seq.saturating_add(1);
        let prev_hash = guard.last_hash.clone();
        entry.seq = seq;
        entry.prev_hash = prev_hash.clone();
        let canonical = canonical_payload_for(&entry)?;
        entry.hash = compute_entry_hash(&prev_hash, &canonical);

        let mut line = serde_json::to_string(&entry)
            .map_err(|_| "감사 로그 항목을 JSON으로 직렬화하지 못했습니다.".to_string())?;
        line.push('\n');
        let line_len = line.len() as u64;

        let active_path = self.dir.join(AUDIT_ACTIVE_FILE);
        if let Some(existing_len) = ensure_safe_file_if_exists(&active_path)? {
            if existing_len > 0
                && existing_len.saturating_add(line_len) > self.config.max_file_bytes
            {
                self.rotate_locked()?;
            }
        }

        let mut file = open_append_secure(&active_path)?;
        file.write_all(line.as_bytes())
            .and_then(|()| file.flush())
            .and_then(|()| file.sync_data())
            .map_err(|_| "감사 로그를 디스크에 기록하지 못했습니다.".to_string())?;

        guard.last_seq = entry.seq;
        guard.last_hash = entry.hash.clone();
        Ok(entry)
    }

    fn rotate_locked(&self) -> Result<(), String> {
        let max_files = self.config.max_files;
        let oldest = rotated_path(&self.dir, max_files);
        if ensure_safe_file_if_exists(&oldest)?.is_some() {
            fs::remove_file(&oldest)
                .map_err(|_| "오래된 감사 로그 회전에 실패했습니다.".to_string())?;
        }
        for idx in (1..max_files).rev() {
            let src = rotated_path(&self.dir, idx);
            let dst = rotated_path(&self.dir, idx + 1);
            if ensure_safe_file_if_exists(&src)?.is_some() {
                if ensure_safe_file_if_exists(&dst)?.is_some() {
                    fs::remove_file(&dst)
                        .map_err(|_| "감사 로그 회전 대상 정리에 실패했습니다.".to_string())?;
                }
                fs::rename(&src, &dst)
                    .map_err(|_| "감사 로그 파일 회전에 실패했습니다.".to_string())?;
            }
        }
        let active = self.dir.join(AUDIT_ACTIVE_FILE);
        let first_archive = rotated_path(&self.dir, 1);
        if ensure_safe_file_if_exists(&active)?.is_some() {
            if ensure_safe_file_if_exists(&first_archive)?.is_some() {
                fs::remove_file(&first_archive)
                    .map_err(|_| "감사 로그 아카이브 정리에 실패했습니다.".to_string())?;
            }
            fs::rename(&active, &first_archive)
                .map_err(|_| "활성 감사 로그 회전에 실패했습니다.".to_string())?;
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuditChainFailure {
    pub message: String,
    pub verified_entries: usize,
    pub rotated_files: usize,
    pub broken_at_line: Option<usize>,
}

impl std::fmt::Display for AuditChainFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

fn collect_chronological_files(dir: &Path) -> Result<(Vec<PathBuf>, usize), String> {
    let meta = fs::symlink_metadata(dir)
        .map_err(|_| "감사 로그 디렉터리를 확인할 수 없습니다.".to_string())?;
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return Err(
            "감사 로그 디렉터리는 심볼릭 링크가 아닌 일반 디렉터리여야 합니다.".to_string(),
        );
    }

    let mut rotated_indices: Vec<u8> = Vec::new();
    for idx in 1..=MAX_AUDIT_MAX_FILES {
        let p = rotated_path(dir, idx);
        if ensure_safe_file_if_exists(&p)?.is_some() {
            rotated_indices.push(idx);
        }
    }
    let rotated_files = rotated_indices.len();
    // Chronological order: oldest archive (highest index) -> audit.1.jsonl -> audit.jsonl.
    rotated_indices.sort_unstable_by(|a, b| b.cmp(a));
    let mut files: Vec<PathBuf> = rotated_indices
        .into_iter()
        .map(|idx| rotated_path(dir, idx))
        .collect();
    let active = dir.join(AUDIT_ACTIVE_FILE);
    if ensure_safe_file_if_exists(&active)?.is_some() {
        files.push(active);
    }
    Ok((files, rotated_files))
}

/// Verifies the SHA-256 hash chain across all rotated and active JSONL files in `dir`.
///
/// Fails closed on symlinks, malformed JSON, tampered payloads, sequence gaps, or broken hash links.
pub fn verify_audit_chain(dir: &Path) -> Result<AuditVerifyReport, AuditChainFailure> {
    let (files, rotated_files) =
        collect_chronological_files(dir).map_err(|message| AuditChainFailure {
            message,
            verified_entries: 0,
            rotated_files: 0,
            broken_at_line: None,
        })?;

    let mut entries_verified = 0usize;
    let mut expected_seq: Option<u64> = None;
    let mut expected_prev_hash: Option<String> = None;

    for path in &files {
        let file = open_read_secure(path).map_err(|message| AuditChainFailure {
            message,
            verified_entries: entries_verified,
            rotated_files,
            broken_at_line: None,
        })?;
        let mut reader = BufReader::new(file);
        let mut line_buf = Vec::new();
        let mut physical_line = 0usize;
        let mut entries_in_file = 0usize;
        loop {
            let line = match read_bounded_line(&mut reader, &mut line_buf) {
                Ok(Some(line)) => {
                    physical_line += 1;
                    line
                }
                Ok(None) => break,
                Err(message) => {
                    return Err(AuditChainFailure {
                        message,
                        verified_entries: entries_verified,
                        rotated_files,
                        broken_at_line: Some(physical_line + 1),
                    });
                }
            };
            if line.trim().is_empty() {
                continue;
            }
            entries_in_file += 1;
            if entries_in_file > MAX_VERIFY_ENTRIES_PER_FILE {
                return Err(AuditChainFailure {
                    message: "감사 로그 항목 수가 검증 상한을 초과했습니다.".to_string(),
                    verified_entries: entries_verified,
                    rotated_files,
                    broken_at_line: Some(physical_line),
                });
            }
            let entry: AuditLogEntry =
                serde_json::from_str(&line).map_err(|_| AuditChainFailure {
                    message: "감사 로그 JSON 항목이 손상되었습니다.".to_string(),
                    verified_entries: entries_verified,
                    rotated_files,
                    broken_at_line: Some(physical_line),
                })?;
            if entry.v != AUDIT_SCHEMA_VERSION {
                return Err(AuditChainFailure {
                    message: "지원하지 않는 감사 로그 스키마 버전입니다.".to_string(),
                    verified_entries: entries_verified,
                    rotated_files,
                    broken_at_line: Some(physical_line),
                });
            }
            if entry.seq == 0 {
                return Err(AuditChainFailure {
                    message: "감사 로그 시퀀스 번호가 올바르지 않습니다.".to_string(),
                    verified_entries: entries_verified,
                    rotated_files,
                    broken_at_line: Some(physical_line),
                });
            }
            if !is_valid_hex_sha256(&entry.prev_hash) || !is_valid_hex_sha256(&entry.hash) {
                return Err(AuditChainFailure {
                    message: "감사 로그 해시 형식이 올바르지 않습니다.".to_string(),
                    verified_entries: entries_verified,
                    rotated_files,
                    broken_at_line: Some(physical_line),
                });
            }
            match (&expected_seq, &expected_prev_hash) {
                (None, None) => {
                    if rotated_files == 0 && entry.seq != 1 {
                        return Err(AuditChainFailure {
                            message: format!(
                                "감사 로그 최초 시퀀스 불일치: 기대값 1, 실제값 {}",
                                entry.seq
                            ),
                            verified_entries: entries_verified,
                            rotated_files,
                            broken_at_line: Some(physical_line),
                        });
                    }
                    if entry.seq == 1 && entry.prev_hash != GENESIS_PREV_HASH {
                        return Err(AuditChainFailure {
                            message: "감사 로그 최초 항목의 prevHash가 일치하지 않습니다."
                                .to_string(),
                            verified_entries: entries_verified,
                            rotated_files,
                            broken_at_line: Some(physical_line),
                        });
                    }
                }
                (Some(exp_seq), Some(exp_prev)) => {
                    if entry.seq != *exp_seq {
                        return Err(AuditChainFailure {
                            message: format!(
                                "감사 로그 시퀀스 불일치: 기대값 {exp_seq}, 실제값 {}",
                                entry.seq
                            ),
                            verified_entries: entries_verified,
                            rotated_files,
                            broken_at_line: Some(physical_line),
                        });
                    }
                    if entry.prev_hash != *exp_prev {
                        return Err(AuditChainFailure {
                            message: "감사 로그 해시 체인이 끊어졌습니다.".to_string(),
                            verified_entries: entries_verified,
                            rotated_files,
                            broken_at_line: Some(physical_line),
                        });
                    }
                }
                _ => unreachable!(),
            }

            let canonical = canonical_payload_for(&entry).map_err(|message| AuditChainFailure {
                message,
                verified_entries: entries_verified,
                rotated_files,
                broken_at_line: Some(physical_line),
            })?;
            let computed = compute_entry_hash(&entry.prev_hash, &canonical);
            if computed != entry.hash {
                return Err(AuditChainFailure {
                    message: format!(
                        "감사 로그 항목(seq={})의 해시가 위변조되었습니다.",
                        entry.seq
                    ),
                    verified_entries: entries_verified,
                    rotated_files,
                    broken_at_line: Some(physical_line),
                });
            }
            expected_seq = Some(entry.seq.saturating_add(1));
            expected_prev_hash = Some(entry.hash);
            entries_verified += 1;
        }
    }

    Ok(AuditVerifyReport {
        files_checked: files.len(),
        rotated_files,
        entries_verified,
        last_seq: expected_seq.map_or(0, |next| next.saturating_sub(1)),
        last_hash: expected_prev_hash.unwrap_or_else(|| GENESIS_PREV_HASH.to_string()),
    })
}

/// Runs tamper-evident verification over `dir` and returns the structured IPC outcome,
/// reporting exact `brokenAtLine`, `rotatedFiles`, and `verifiedEntries`.
pub fn verify_audit_chain_detailed(dir: &Path) -> AuditVerifyOutcome {
    if let Err(err) = fs::symlink_metadata(dir) {
        if err.kind() == std::io::ErrorKind::NotFound {
            return AuditVerifyOutcome {
                ok: true,
                verified_entries: 0,
                rotated_files: 0,
                error: None,
                broken_at_line: None,
            };
        }
    }
    match verify_audit_chain(dir) {
        Ok(report) => {
            if report.files_checked < report.rotated_files
                || !is_valid_hex_sha256(&report.last_hash)
                || (report.entries_verified > 0 && report.last_seq == 0)
            {
                return AuditVerifyOutcome {
                    ok: false,
                    verified_entries: report.entries_verified,
                    rotated_files: report.rotated_files,
                    error: Some("감사 로그 검증 요약 불변식 확인에 실패했습니다.".to_string()),
                    broken_at_line: None,
                };
            }
            AuditVerifyOutcome {
                ok: true,
                verified_entries: report.entries_verified,
                rotated_files: report.rotated_files,
                error: None,
                broken_at_line: None,
            }
        }
        Err(failure) => AuditVerifyOutcome {
            ok: false,
            verified_entries: failure.verified_entries,
            rotated_files: failure.rotated_files,
            error: Some(failure.message),
            broken_at_line: failure.broken_at_line,
        },
    }
}

pub fn verify_audit_chain_under_app_data(app_data_dir: &Path) -> AuditVerifyOutcome {
    verify_audit_chain_detailed(&app_data_dir.join(AUDIT_DIR_NAME))
}

/// Exports verified metadata-only JSONL lines from `dir` bounded to at most `512 KiB`.
///
/// Rejects symlinks (`symlink_metadata` + `O_NOFOLLOW`), malformed/tampered entries, and stops
/// cleanly on line boundaries with `truncated: true` when `max_bytes` is reached.
pub fn export_audit_jsonl(
    dir: &Path,
    max_bytes: Option<usize>,
) -> Result<AuditExportResult, String> {
    let limit = match max_bytes {
        Some(0) => {
            return Err("감사 로그 내보내기 크기 상한은 1 바이트 이상이어야 합니다.".to_string());
        }
        Some(n) => n.min(MAX_AUDIT_EXPORT_BYTES),
        None => MAX_AUDIT_EXPORT_BYTES,
    };

    if let Err(err) = fs::symlink_metadata(dir) {
        if err.kind() == std::io::ErrorKind::NotFound {
            return Ok(AuditExportResult {
                ok: true,
                format: "jsonl",
                entry_count: 0,
                truncated: false,
                content: String::new(),
            });
        }
    }

    let (files, rotated_files) = collect_chronological_files(dir)?;
    let mut content = String::new();
    let mut entry_count = 0usize;
    let mut truncated = false;
    let mut expected_seq: Option<u64> = None;
    let mut expected_prev_hash: Option<String> = None;

    'outer: for path in &files {
        let file = open_read_secure(path)?;
        let mut reader = BufReader::new(file);
        let mut line_buf = Vec::new();
        while let Some(line) = read_bounded_line(&mut reader, &mut line_buf)? {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let entry: AuditLogEntry = serde_json::from_str(trimmed)
                .map_err(|_| "감사 로그 JSON 항목이 손상되어 내보낼 수 없습니다.".to_string())?;
            if entry.v != AUDIT_SCHEMA_VERSION
                || entry.seq == 0
                || !is_valid_hex_sha256(&entry.prev_hash)
                || !is_valid_hex_sha256(&entry.hash)
            {
                return Err("감사 로그 항목 형식이 손상되어 내보낼 수 없습니다.".to_string());
            }
            match (&expected_seq, &expected_prev_hash) {
                (None, None) => {
                    if (rotated_files == 0 && entry.seq != 1)
                        || (entry.seq == 1 && entry.prev_hash != GENESIS_PREV_HASH)
                    {
                        return Err(
                            "감사 로그 최초 항목 무결성 검증에 실패하여 내보낼 수 없습니다."
                                .to_string(),
                        );
                    }
                }
                (Some(exp_seq), Some(exp_prev)) => {
                    if entry.seq != *exp_seq || entry.prev_hash != *exp_prev {
                        return Err("감사 로그 해시 체인이 끊어져 내보낼 수 없습니다.".to_string());
                    }
                }
                _ => unreachable!(),
            }
            let canonical = canonical_payload_for(&entry)?;
            if compute_entry_hash(&entry.prev_hash, &canonical) != entry.hash {
                return Err("감사 로그 항목이 위변조되어 내보낼 수 없습니다.".to_string());
            }
            expected_seq = Some(entry.seq.saturating_add(1));
            expected_prev_hash = Some(entry.hash);

            let needed = trimmed.len().saturating_add(1);
            if content.len().saturating_add(needed) > limit {
                truncated = true;
                break 'outer;
            }
            content.push_str(trimmed);
            content.push('\n');
            entry_count += 1;
        }
    }

    Ok(AuditExportResult {
        ok: true,
        format: "jsonl",
        entry_count,
        truncated,
        content,
    })
}

pub fn export_audit_jsonl_under_app_data(
    app_data_dir: &Path,
    max_bytes: Option<usize>,
) -> Result<AuditExportResult, String> {
    export_audit_jsonl(&app_data_dir.join(AUDIT_DIR_NAME), max_bytes)
}

fn is_taint_block_entry(entry: &AuditLogEntry) -> bool {
    let blocked = entry.outcome == "blocked" || entry.outcome == "denied";
    if !blocked {
        return false;
    }
    let taint_flagged = entry.taint_level.as_deref().is_some_and(|level| {
        let lower = level.trim().to_ascii_lowercase();
        !lower.is_empty() && !matches!(lower.as_str(), "clean" | "trusted" | "public" | "none")
    });
    let error_flagged = entry
        .error_kind
        .as_deref()
        .is_some_and(|kind| kind.to_ascii_lowercase().contains("taint"));
    taint_flagged || error_flagged
}

fn median_u64(samples: &mut [u64]) -> u64 {
    if samples.is_empty() {
        return 0;
    }
    samples.sort_unstable();
    let n = samples.len();
    if n % 2 == 1 {
        samples[n / 2]
    } else {
        let lo = samples[n / 2 - 1];
        let hi = samples[n / 2];
        (lo / 2) + (hi / 2) + ((lo % 2 + hi % 2) / 2)
    }
}

/// Aggregates bounded metadata-only telemetry metrics across active and rotated audit logs.
///
/// Rejects symlinks (`symlink_metadata` + `O_NOFOLLOW`), oversized lines, and malformed JSON.
pub fn summarize_audit_metrics(dir: &Path) -> Result<AuditMetricsSummary, String> {
    if let Err(err) = fs::symlink_metadata(dir) {
        if err.kind() == std::io::ErrorKind::NotFound {
            return Ok(AuditMetricsSummary {
                ok: true,
                total_entries: 0,
                total_cached_tokens: 0,
                total_cache_write_tokens: 0,
                cache_hit_rate_pct: 0.0,
                median_ttft_ms: 0,
                total_cost_nano_usd: 0,
                mcp_rug_pull_blocks: 0,
                taint_blocks: 0,
                rotated_files: 0,
            });
        }
    }

    let (files, rotated_files) = collect_chronological_files(dir)?;
    let mut total_entries = 0usize;
    let mut total_in_tokens = 0u64;
    let mut total_cached_tokens = 0u64;
    let mut total_cache_write_tokens = 0u64;
    let mut total_cost_nano_usd = 0u64;
    let mut mcp_rug_pull_blocks = 0usize;
    let mut taint_blocks = 0usize;
    let mut ttft_samples: Vec<u64> = Vec::new();

    'scan: for path in &files {
        let file = open_read_secure(path)?;
        let mut reader = BufReader::new(file);
        let mut line_buf = Vec::new();
        while let Some(line) = read_bounded_line(&mut reader, &mut line_buf)? {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            if total_entries >= MAX_SUMMARY_SCAN_ENTRIES {
                break 'scan;
            }
            let entry: AuditLogEntry = serde_json::from_str(trimmed).map_err(|_| {
                "감사 로그 JSON 항목이 손상되어 요약을 집계할 수 없습니다.".to_string()
            })?;
            if entry.v != AUDIT_SCHEMA_VERSION {
                return Err("지원하지 않는 감사 로그 스키마 버전입니다.".to_string());
            }
            total_entries = total_entries.saturating_add(1);
            let cached = entry.cached_tokens.unwrap_or(0);
            let cache_write = entry.cache_write_tokens.unwrap_or(0);
            let in_tok = entry.in_tokens.unwrap_or(0).max(cached);
            total_in_tokens = total_in_tokens.saturating_add(in_tok);
            total_cached_tokens = total_cached_tokens.saturating_add(cached);
            total_cache_write_tokens = total_cache_write_tokens.saturating_add(cache_write);
            total_cost_nano_usd =
                total_cost_nano_usd.saturating_add(entry.cost_nano_usd.unwrap_or(0));

            if let Some(ttft) = entry.ttft_ms {
                if ttft_samples.len() < MAX_TTFT_SAMPLES {
                    ttft_samples.push(ttft);
                }
            }
            if entry.mcp_rug_pull_detected == Some(true)
                || entry.error_kind.as_deref() == Some("rug_pull_detected")
            {
                mcp_rug_pull_blocks = mcp_rug_pull_blocks.saturating_add(1);
            }
            if is_taint_block_entry(&entry) {
                taint_blocks = taint_blocks.saturating_add(1);
            }
        }
    }

    let cache_hit_rate_pct = if total_in_tokens == 0 {
        0.0
    } else {
        let raw = ((total_cached_tokens as f64) / (total_in_tokens as f64)) * 100.0;
        (raw.clamp(0.0, 100.0) * 100.0).round() / 100.0
    };
    let median_ttft_ms = median_u64(&mut ttft_samples);

    Ok(AuditMetricsSummary {
        ok: true,
        total_entries,
        total_cached_tokens,
        total_cache_write_tokens,
        cache_hit_rate_pct,
        median_ttft_ms,
        total_cost_nano_usd,
        mcp_rug_pull_blocks,
        taint_blocks,
        rotated_files,
    })
}

pub fn summarize_audit_metrics_under_app_data(
    app_data_dir: &Path,
) -> Result<AuditMetricsSummary, String> {
    summarize_audit_metrics(&app_data_dir.join(AUDIT_DIR_NAME))
}

static RUNTIME_AUDIT_LOGGER: OnceLock<Result<Option<AuditLogger>, String>> = OnceLock::new();

/// Initializes the process audit logger once at desktop setup when `config.enabled == true`.
/// Stores initialization failures fail-closed so subsequent Copilot IPC requests are refused.
pub fn init_runtime(app_data_dir: Option<&Path>, config: AuditLogConfig) -> Result<(), String> {
    if !config.enabled {
        let _ = RUNTIME_AUDIT_LOGGER.set(Ok(None));
        return Ok(());
    }
    let result = match app_data_dir {
        Some(dir) => AuditLogger::open_under_app_data(dir, config).map(Some),
        None => Err("감사 로그용 앱 데이터 디렉터리를 확인할 수 없습니다.".to_string()),
    };
    let status = result.as_ref().map(|_| ()).map_err(Clone::clone);
    let _ = RUNTIME_AUDIT_LOGGER.set(result);
    status
}

fn check_runtime_state(
    state: Option<&Result<Option<AuditLogger>, String>>,
    audit_required: bool,
) -> Result<Option<&AuditLogger>, String> {
    match state {
        Some(Ok(Some(logger))) => Ok(Some(logger)),
        Some(Ok(None)) => {
            if audit_required {
                Err("감사 로그가 활성화되었으나 비활성 상태로 초기화되었습니다.".to_string())
            } else {
                Ok(None)
            }
        }
        Some(Err(err)) => Err(err.clone()),
        None => {
            if audit_required {
                Err("감사 로그가 초기화되지 않았습니다.".to_string())
            } else {
                Ok(None)
            }
        }
    }
}

/// Checks whether the runtime audit logger is ready when `auditLog.enabled == true`.
pub fn runtime_status_for_enabled() -> Result<(), String> {
    check_runtime_state(RUNTIME_AUDIT_LOGGER.get(), true).map(|_| ())
}

/// Extracts metadata-only telemetry extras carried on a runtime [`CopilotAuditEvent`].
pub const fn telemetry_extras_from_event<'a>(
    event: &CopilotAuditEvent<'a>,
) -> AuditTelemetryExtras<'a> {
    AuditTelemetryExtras {
        cached_tokens: event.cached_tokens,
        cache_write_tokens: event.cache_write_tokens,
        ttft_ms: event.ttft_ms,
        cost_nano_usd: event.cost_nano_usd,
        taint_level: event.taint_level,
        mcp_rug_pull_detected: None,
        mcp_shadowing_detected: None,
        mcp_schema_hash_prefix: None,
    }
}

/// Appends a metadata-only copilot event with explicit telemetry extras via
/// [`AuditLogger::append_event_with_telemetry_at`], failing closed on error.
pub fn record_runtime_event_with_telemetry(
    event: &CopilotAuditEvent<'_>,
    extras: &AuditTelemetryExtras<'_>,
    audit_required: bool,
) -> Result<(), String> {
    match check_runtime_state(RUNTIME_AUDIT_LOGGER.get(), audit_required)? {
        Some(logger) => logger
            .append_event_with_telemetry_at(event, extras, now_unix_ms())
            .map(|_| ()),
        None => Ok(()),
    }
}

/// Appends a metadata-only MCP event to the runtime audit log when enabled, failing closed on error.
pub fn record_runtime_mcp_event(
    event: &McpAuditEvent<'_>,
    audit_required: bool,
) -> Result<(), String> {
    match check_runtime_state(RUNTIME_AUDIT_LOGGER.get(), audit_required)? {
        Some(logger) => logger.append_mcp_event(event).map(|_| ()),
        None => Ok(()),
    }
}

/// Best-effort metadata-only security event logger for document saves, PDF exports, and updater
/// operations. No-op when the runtime audit log is inactive/uninitialized or when the runtime
/// enterprise policy cannot be loaded (never fabricates fallback policy modes) so local document
/// workflows never lose data on an unavailable log sink.
pub fn record_security_event(event: &str, subject_kind: &str, outcome: &str, detail_code: &str) {
    let Some(Ok(Some(logger))) = RUNTIME_AUDIT_LOGGER.get() else {
        return;
    };
    let Ok(policy) = crate::enterprise_policy::runtime_policy() else {
        return;
    };
    let _ = logger.append_security_event_at(
        &SecurityAuditEvent {
            event,
            subject_kind,
            outcome,
            detail_code,
            network_mode: policy.network_mode,
            pii_mode: policy.copilot.pii_mode,
        },
        now_unix_ms(),
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use consorsoffice_app::copilot::types::{NetworkMode, PiiMode};
    use std::sync::atomic::{AtomicU64, Ordering};

    static AUDIT_TEST_SEQ: AtomicU64 = AtomicU64::new(1);

    struct TempAuditDir(PathBuf);

    impl TempAuditDir {
        fn new(tag: &str) -> Self {
            let n = AUDIT_TEST_SEQ.fetch_add(1, Ordering::Relaxed);
            let dir =
                std::env::temp_dir().join(format!("eo-audit-log-{tag}-{}-{n}", std::process::id()));
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }

    impl Drop for TempAuditDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn sample_event(outcome: &'static str, pii_count: usize) -> CopilotAuditEvent<'static> {
        CopilotAuditEvent {
            event: "copilot_run",
            module: Some("DOC"),
            provider: "openai",
            model: "gpt-4o",
            host: "api.openai.com",
            network_mode: NetworkMode::Cloud,
            pii_mode: PiiMode::Mandatory,
            pii_redacted_count: pii_count,
            zdr_applied: true,
            outcome,
            error_kind: if outcome == "blocked" {
                Some("security_violation")
            } else {
                None
            },
            in_tokens: Some(42),
            out_tokens: Some(18),
            cached_tokens: None,
            cache_write_tokens: None,
            ttft_ms: None,
            cost_nano_usd: None,
            taint_level: None,
        }
    }

    #[test]
    fn hash_chain_verifies_across_rotations_and_restarts_with_0600_mode() {
        let root = TempAuditDir::new("rotate");
        let cfg = AuditLogConfig {
            enabled: true,
            max_file_bytes: 512,
            max_files: 4,
        };
        let logger = AuditLogger::open_under_app_data(&root.0, cfg).unwrap();
        for i in 0..8 {
            let outcome = if i % 2 == 0 { "ok" } else { "blocked" };
            logger
                .append_event_at(&sample_event(outcome, i), 1_700_000_000_000 + (i as u64))
                .unwrap();
        }
        let audit_dir = logger.dir().to_path_buf();
        assert!(audit_dir.join(AUDIT_ACTIVE_FILE).is_file());
        assert!(audit_dir.join("audit.1.jsonl").is_file());

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(audit_dir.join(AUDIT_ACTIVE_FILE))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600, "audit log file must have 0600 permissions");
        }

        // Reopen logger (simulated process restart) and append two more entries.
        let restarted = AuditLogger::open_under_app_data(&root.0, cfg).unwrap();
        let entry9 = restarted
            .append_event_at(&sample_event("ok", 1), 1_700_000_000_100)
            .unwrap();
        assert_eq!(entry9.seq, 9);

        let report = verify_audit_chain(&audit_dir).unwrap();
        assert!(report.files_checked >= 2);
        assert!(report.entries_verified >= 4);
        assert_eq!(report.last_seq, 9);
        assert_eq!(report.last_hash, entry9.hash);

        // Verify metadata-only schema: serialized JSON never includes raw prompt/reply/key fields.
        let active_text = fs::read_to_string(audit_dir.join(AUDIT_ACTIVE_FILE)).unwrap();
        assert!(active_text.contains(r#""v":1"#));
        assert!(active_text.contains(r#""zdrApplied":true"#));
        assert!(!active_text.contains("prompt"));
        assert!(!active_text.contains("apiKey"));
    }

    #[test]
    fn verify_audit_chain_detects_tampering_and_rejects_symlinks() {
        let root = TempAuditDir::new("tamper");
        let cfg = AuditLogConfig {
            enabled: true,
            max_file_bytes: 1024 * 1024,
            max_files: 3,
        };
        let logger = AuditLogger::open_under_app_data(&root.0, cfg).unwrap();
        logger
            .append_event_at(&sample_event("ok", 0), 1_700_000_000_001)
            .unwrap();
        logger
            .append_event_at(&sample_event("blocked", 2), 1_700_000_000_002)
            .unwrap();

        let audit_dir = logger.dir().to_path_buf();
        assert_eq!(verify_audit_chain(&audit_dir).unwrap().entries_verified, 2);

        // Tamper with a field in audit.jsonl
        let active = audit_dir.join(AUDIT_ACTIVE_FILE);
        let original = fs::read_to_string(&active).unwrap();
        let tampered = original.replacen(r#""outcome":"blocked""#, r#""outcome":"ok""#, 1);
        assert_ne!(original, tampered);
        fs::write(&active, &tampered).unwrap();
        assert!(
            verify_audit_chain(&audit_dir).is_err(),
            "tampered entry must fail hash verification"
        );

        // Symlink attack must fail closed on both append and verify.
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            let sym_root = TempAuditDir::new("symlink");
            let decoy = sym_root.0.join("decoy.jsonl");
            fs::write(&decoy, "").unwrap();
            let sym_audit_dir = sym_root.0.join(AUDIT_DIR_NAME);
            fs::create_dir_all(&sym_audit_dir).unwrap();
            symlink(&decoy, sym_audit_dir.join(AUDIT_ACTIVE_FILE)).unwrap();

            assert!(AuditLogger::open_under_app_data(&sym_root.0, cfg).is_err());
            assert!(verify_audit_chain(&sym_audit_dir).is_err());
        }
    }

    #[test]
    fn bounded_line_reader_rejects_oversized_unterminated_line_without_unbounded_allocation() {
        let root = TempAuditDir::new("oversize-line");
        let audit_dir = root.0.join(AUDIT_DIR_NAME);
        fs::create_dir_all(&audit_dir).unwrap();
        let hostile = "A".repeat(MAX_AUDIT_LINE_BYTES + 2048);
        fs::write(audit_dir.join(AUDIT_ACTIVE_FILE), hostile.as_bytes()).unwrap();
        let cfg = AuditLogConfig {
            enabled: true,
            max_file_bytes: 1024 * 1024,
            max_files: 3,
        };
        assert!(
            AuditLogger::open_under_app_data(&root.0, cfg).is_err(),
            "open must fail closed on oversized unterminated line"
        );
        assert!(
            verify_audit_chain(&audit_dir).is_err(),
            "verify must fail closed on oversized unterminated line"
        );

        // Runtime audit state fails closed when required and uninitialized, disabled, or init errored.
        assert!(check_runtime_state(None, true).is_err());
        assert!(check_runtime_state(None, false).unwrap().is_none());
        let disabled: Result<Option<AuditLogger>, String> = Ok(None);
        assert!(check_runtime_state(Some(&disabled), true).is_err());
        assert!(check_runtime_state(Some(&disabled), false)
            .unwrap()
            .is_none());
        let failed: Result<Option<AuditLogger>, String> = Err("symlink rejected".to_string());
        assert!(check_runtime_state(Some(&failed), true).is_err());
    }

    #[test]
    fn detailed_verify_reports_exact_broken_line_for_tamper_deleted_line_and_truncation() {
        // 1. Single-byte tamper at line 2 -> brokenAtLine = 2
        let root = TempAuditDir::new("broken-line-tamper");
        let cfg = AuditLogConfig {
            enabled: true,
            max_file_bytes: 1024 * 1024,
            max_files: 3,
        };
        let logger = AuditLogger::open_under_app_data(&root.0, cfg).unwrap();
        for i in 0..3 {
            logger
                .append_event_at(&sample_event("ok", i), 1_700_000_000_000 + (i as u64))
                .unwrap();
        }
        let audit_dir = logger.dir().to_path_buf();
        let ok_res = verify_audit_chain_detailed(&audit_dir);
        assert!(ok_res.ok);
        assert_eq!(ok_res.verified_entries, 3);
        assert_eq!(ok_res.rotated_files, 0);
        assert_eq!(ok_res.broken_at_line, None);

        let active = audit_dir.join(AUDIT_ACTIVE_FILE);
        let lines: Vec<String> = fs::read_to_string(&active)
            .unwrap()
            .lines()
            .map(ToOwned::to_owned)
            .collect();
        let mut tampered_lines = lines.clone();
        tampered_lines[1] =
            tampered_lines[1].replacen(r#""piiRedactedCount":1"#, r#""piiRedactedCount":9"#, 1);
        fs::write(&active, format!("{}\n", tampered_lines.join("\n"))).unwrap();
        let tamper_res = verify_audit_chain_detailed(&audit_dir);
        assert!(!tamper_res.ok);
        assert_eq!(tamper_res.verified_entries, 1);
        assert_eq!(tamper_res.broken_at_line, Some(2));
        assert!(tamper_res.error.is_some());

        // 2. Deleted middle line (line 2 removed; line 3 becomes physical line 2 with seq=3) -> brokenAtLine = 2
        let deleted_mid = format!("{}\n{}\n", lines[0], lines[2]);
        fs::write(&active, deleted_mid).unwrap();
        let del_mid_res = verify_audit_chain_detailed(&audit_dir);
        assert!(!del_mid_res.ok);
        assert_eq!(del_mid_res.verified_entries, 1);
        assert_eq!(del_mid_res.broken_at_line, Some(2));

        // 3. Deleted first line when rotatedFiles == 0 (physical line 1 now has seq=2) -> brokenAtLine = 1
        let deleted_first = format!("{}\n{}\n", lines[1], lines[2]);
        fs::write(&active, deleted_first).unwrap();
        let del_first_res = verify_audit_chain_detailed(&audit_dir);
        assert!(!del_first_res.ok);
        assert_eq!(del_first_res.verified_entries, 0);
        assert_eq!(del_first_res.broken_at_line, Some(1));

        // 4. Truncated trailing JSON at line 3 -> brokenAtLine = 3
        let truncated = format!("{}\n{}\n{{\"v\":1,\"seq\":3", lines[0], lines[1]);
        fs::write(&active, truncated).unwrap();
        let trunc_res = verify_audit_chain_detailed(&audit_dir);
        assert!(!trunc_res.ok);
        assert_eq!(trunc_res.verified_entries, 2);
        assert_eq!(trunc_res.broken_at_line, Some(3));
    }

    #[test]
    fn export_audit_jsonl_enforces_bounds_truncation_and_symlink_refusal() {
        let root = TempAuditDir::new("export");
        let cfg = AuditLogConfig {
            enabled: true,
            max_file_bytes: 512,
            max_files: 4,
        };
        let logger = AuditLogger::open_under_app_data(&root.0, cfg).unwrap();
        for i in 0..6 {
            logger
                .append_mcp_event_at(
                    &McpAuditEvent {
                        event: "mcp_tool_call",
                        server_hash: "0123456789ab",
                        tool_name: Some("lookup"),
                        approval_tier: Some("allow"),
                        network_mode: NetworkMode::LoopbackOnly,
                        pii_mode: PiiMode::Mandatory,
                        outcome: "ok",
                        error_kind: None,
                        latency_ms: 15,
                        rug_pull_detected: false,
                        shadowing_detected: false,
                        schema_hash_prefix: None,
                    },
                    1_700_000_000_000 + (i as u64),
                )
                .unwrap();
        }
        let audit_dir = logger.dir().to_path_buf();

        // Full export returns all valid lines across rotated + active files.
        let full = export_audit_jsonl(&audit_dir, None).unwrap();
        assert!(full.ok);
        assert_eq!(full.format, "jsonl");
        assert!(!full.truncated);
        assert!(full.entry_count >= 4);
        assert!(full.content.len() <= MAX_AUDIT_EXPORT_BYTES);
        assert!(full.content.contains(r#""mcpServerHash":"0123456789ab""#));
        assert!(full.content.contains(r#""latencyBucket":"10-50ms""#));

        // Small maxBytes triggers clean line-boundary truncation.
        let first_line_len = full.content.lines().next().unwrap().len();
        let bounded = export_audit_jsonl(&audit_dir, Some(first_line_len + 10)).unwrap();
        assert!(bounded.ok);
        assert!(bounded.truncated);
        assert_eq!(bounded.entry_count, 1);
        assert!(bounded.content.len() <= first_line_len + 10);
        assert!(bounded.content.ends_with('\n'));

        // Zero maxBytes fails closed.
        assert!(export_audit_jsonl(&audit_dir, Some(0)).is_err());

        // Missing audit dir exports empty cleanly.
        let missing = root.0.join("never-created");
        let empty = export_audit_jsonl(&missing, None).unwrap();
        assert!(empty.ok);
        assert_eq!(empty.entry_count, 0);
        assert!(!empty.truncated);
        assert!(empty.content.is_empty());

        // Symlink attack MUST fail closed on export (`O_NOFOLLOW` + `symlink_metadata`).
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            let sym_root = TempAuditDir::new("export-symlink");
            let decoy = sym_root.0.join("decoy.jsonl");
            fs::write(&decoy, &full.content).unwrap();
            let sym_audit_dir = sym_root.0.join(AUDIT_DIR_NAME);
            fs::create_dir_all(&sym_audit_dir).unwrap();
            symlink(&decoy, sym_audit_dir.join(AUDIT_ACTIVE_FILE)).unwrap();
            assert!(
                export_audit_jsonl(&sym_audit_dir, None).is_err(),
                "export must refuse symlinked audit file"
            );
        }
    }

    #[test]
    fn telemetry_fields_preserve_v1_chain_compat_detect_tampering_and_summarize_accurately() {
        let root = TempAuditDir::new("telemetry-summary");
        let cfg = AuditLogConfig {
            enabled: true,
            max_file_bytes: 1024 * 1024,
            max_files: 4,
        };
        let logger = AuditLogger::open_under_app_data(&root.0, cfg).unwrap();

        // 1. Legacy-shaped v1 entry (all telemetry fields None -> omitted in JSON)
        let e1 = logger
            .append_event_at(&sample_event("ok", 0), 1_700_000_000_001)
            .unwrap();
        let active_path = logger.dir().join(AUDIT_ACTIVE_FILE);
        let line1 = fs::read_to_string(&active_path).unwrap();
        assert!(!line1.contains("cachedTokens"));
        assert!(!line1.contains("ttftMs"));
        assert!(!line1.contains("mcpRugPullDetected"));

        // 2. Copilot entry with cache + TTFT + cost + clean taint
        let mut ev2 = sample_event("ok", 1);
        ev2.in_tokens = Some(1_000);
        ev2.out_tokens = Some(200);
        let e2 = logger
            .append_event_with_telemetry_at(
                &ev2,
                &AuditTelemetryExtras {
                    cached_tokens: Some(750),
                    cache_write_tokens: Some(150),
                    ttft_ms: Some(120),
                    cost_nano_usd: Some(2_500_000),
                    taint_level: Some("clean"),
                    ..AuditTelemetryExtras::default()
                },
                1_700_000_000_002,
            )
            .unwrap();
        assert_eq!(e2.cached_tokens, Some(750));
        assert_eq!(e2.ttft_ms, Some(120));

        // 3. Second Copilot entry with cache + TTFT + cost + taint block
        let mut ev3 = sample_event("blocked", 2);
        ev3.in_tokens = Some(1_000);
        ev3.error_kind = Some("taint_sink_blocked");
        logger
            .append_event_with_telemetry_at(
                &ev3,
                &AuditTelemetryExtras {
                    cached_tokens: Some(250),
                    cache_write_tokens: Some(50),
                    ttft_ms: Some(480),
                    cost_nano_usd: Some(1_500_000),
                    taint_level: Some("untrusted"),
                    ..AuditTelemetryExtras::default()
                },
                1_700_000_000_003,
            )
            .unwrap();

        // 4. Third Copilot entry with TTFT to verify median (120, 300, 480 -> median = 300)
        let mut ev4 = sample_event("ok", 0);
        ev4.in_tokens = Some(0);
        logger
            .append_event_with_telemetry_at(
                &ev4,
                &AuditTelemetryExtras {
                    cached_tokens: None,
                    cache_write_tokens: None,
                    ttft_ms: Some(300),
                    cost_nano_usd: Some(500_000),
                    taint_level: Some("untrusted"), // outcome=ok -> informational, not a taint block
                    ..AuditTelemetryExtras::default()
                },
                1_700_000_000_004,
            )
            .unwrap();

        // 5. MCP Rug-Pull block with full 64-char hash input -> prefix clamped to <=12 hex chars
        let e5 = logger
            .append_mcp_event_at(
                &McpAuditEvent {
                    event: "mcp_tool_call",
                    server_hash: "0123456789ab",
                    tool_name: Some("lookup"),
                    approval_tier: Some("ask"),
                    network_mode: NetworkMode::LoopbackOnly,
                    pii_mode: PiiMode::Mandatory,
                    outcome: "blocked",
                    error_kind: Some("rug_pull_detected"),
                    latency_ms: 8,
                    rug_pull_detected: true,
                    shadowing_detected: false,
                    schema_hash_prefix: Some("ABCDEF0123456789deadbeef"),
                },
                1_700_000_000_005,
            )
            .unwrap();
        assert_eq!(e5.mcp_rug_pull_detected, Some(true));
        assert_eq!(e5.mcp_schema_hash_prefix.as_deref(), Some("abcdef012345"));
        assert_eq!(e5.mcp_schema_hash_prefix.as_ref().unwrap().len(), 12);

        // Verify entire hash chain across legacy + telemetry entries.
        let audit_dir = logger.dir().to_path_buf();
        let report = verify_audit_chain(&audit_dir).unwrap();
        assert_eq!(report.entries_verified, 5);
        assert_eq!(report.last_seq, 5);
        assert_eq!(e1.seq, 1);

        // Verify summary metrics aggregation.
        // total_in = 42 (e1) + 1000 (e2) + 1000 (e3) + 0 (e4) + 0 (e5) = 2042
        // total_cached = 750 + 250 = 1000 -> hit rate = round(1000 / 2042 * 10000) / 100 = 48.97%
        let summary = summarize_audit_metrics(&audit_dir).unwrap();
        assert!(summary.ok);
        assert_eq!(summary.total_entries, 5);
        assert_eq!(summary.total_cached_tokens, 1_000);
        assert_eq!(summary.total_cache_write_tokens, 200);
        assert!((summary.cache_hit_rate_pct - 48.97).abs() < 0.01);
        assert_eq!(summary.median_ttft_ms, 300);
        assert_eq!(summary.total_cost_nano_usd, 4_500_000);
        assert_eq!(summary.mcp_rug_pull_blocks, 1);
        assert_eq!(summary.taint_blocks, 1);
        assert_eq!(summary.rotated_files, 0);

        // Tampering with a new telemetry field MUST break verify_audit_chain!
        let original = fs::read_to_string(&active_path).unwrap();
        let tampered = original.replacen(r#""costNanoUsd":2500000"#, r#""costNanoUsd":0"#, 1);
        assert_ne!(original, tampered);
        fs::write(&active_path, &tampered).unwrap();
        assert!(verify_audit_chain(&audit_dir).is_err());

        // Symlink refusal on summarize_audit_metrics
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            let sym_root = TempAuditDir::new("summary-symlink");
            let decoy = sym_root.0.join("decoy.jsonl");
            fs::write(&decoy, &original).unwrap();
            let sym_audit_dir = sym_root.0.join(AUDIT_DIR_NAME);
            fs::create_dir_all(&sym_audit_dir).unwrap();
            symlink(&decoy, sym_audit_dir.join(AUDIT_ACTIVE_FILE)).unwrap();
            assert!(summarize_audit_metrics(&sym_audit_dir).is_err());
        }
    }

    #[test]
    fn security_events_chain_with_v1_entries_strip_paths_and_detect_tampering() {
        let root = TempAuditDir::new("security-events");
        let cfg = AuditLogConfig {
            enabled: true,
            max_file_bytes: 1024 * 1024,
            max_files: 4,
        };
        let logger = AuditLogger::open_under_app_data(&root.0, cfg).unwrap();
        let e1 = logger
            .append_event_at(&sample_event("ok", 0), 1_700_000_000_001)
            .unwrap();
        let e2 = logger
            .append_security_event_at(
                &SecurityAuditEvent {
                    event: "doc.save",
                    subject_kind: "document",
                    outcome: "ok",
                    detail_code: "saved",
                    network_mode: NetworkMode::LanOnly,
                    pii_mode: PiiMode::Mandatory,
                },
                1_700_000_000_002,
            )
            .unwrap();
        let e3 = logger
            .append_security_event_at(
                &SecurityAuditEvent {
                    event: "update.check",
                    subject_kind: "updater",
                    outcome: "blocked",
                    detail_code: "/Users/alice/secret.docx policy_blocked",
                    network_mode: NetworkMode::LoopbackOnly,
                    pii_mode: PiiMode::BlockEgress,
                },
                1_700_000_000_003,
            )
            .unwrap();
        assert_eq!(e1.subject_kind, None);
        assert_eq!(e2.subject_kind.as_deref(), Some("document"));
        assert_eq!(e2.detail_code.as_deref(), Some("saved"));
        assert!(e2.zdr_applied);
        assert!(!e3.zdr_applied);
        let detail = e3.detail_code.as_deref().unwrap();
        assert!(
            !detail.contains('/') && !detail.contains(' '),
            "sanitize_token must strip delimiters and spaces: {detail}"
        );

        let audit_dir = logger.dir().to_path_buf();
        let report = verify_audit_chain(&audit_dir).unwrap();
        assert_eq!(report.entries_verified, 3);
        assert_eq!(report.last_seq, 3);

        // Tampering with detailCode must break the SHA-256 hash chain.
        let active = audit_dir.join(AUDIT_ACTIVE_FILE);
        let original = fs::read_to_string(&active).unwrap();
        let tampered =
            original.replacen(r#""detailCode":"saved""#, r#""detailCode":"tampered""#, 1);
        assert_ne!(original, tampered);
        fs::write(&active, &tampered).unwrap();
        assert!(verify_audit_chain(&audit_dir).is_err());
    }
}
