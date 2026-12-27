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

use consorsoffice_app::copilot::types::CopilotAuditEvent;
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

const AUDIT_HASH_DOMAIN_TAG: &[u8] = b"consorsoffice.audit.v1\0";
const GENESIS_PREV_HASH: &str = "0000000000000000000000000000000000000000000000000000000000000000";
const HEX_LOWER_LUT: &[u8; 16] = b"0123456789abcdef";
const MAX_FIELD_BYTES: usize = 256;
const MAX_AUDIT_LINE_BYTES: usize = 16 * 1024;
const MAX_VERIFY_FILE_BYTES: u64 = MAX_AUDIT_MAX_FILE_BYTES + (64 * 1024);
const MAX_VERIFY_ENTRIES_PER_FILE: usize = 2_000_000;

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
    pub hash: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuditVerifyReport {
    pub files_checked: usize,
    pub entries_verified: usize,
    pub last_seq: u64,
    pub last_hash: String,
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

    pub fn append_event(&self, event: &CopilotAuditEvent<'_>) -> Result<AuditLogEntry, String> {
        self.append_event_at(event, now_unix_ms())
    }

    pub fn append_event_at(
        &self,
        event: &CopilotAuditEvent<'_>,
        ts_ms: u64,
    ) -> Result<AuditLogEntry, String> {
        let mut guard = self
            .state
            .lock()
            .map_err(|_| "감사 로그 잠금을 획득하지 못했습니다.".to_string())?;
        ensure_not_symlink_dir(&self.dir)?;

        let seq = guard.last_seq.saturating_add(1);
        let prev_hash = guard.last_hash.clone();
        let mut entry = AuditLogEntry {
            v: AUDIT_SCHEMA_VERSION,
            seq,
            ts_ms,
            prev_hash: prev_hash.clone(),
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
            hash: String::new(),
        };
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

/// Verifies the SHA-256 hash chain across all rotated and active JSONL files in `dir`.
///
/// Fails closed on symlinks, malformed JSON, tampered payloads, sequence gaps, or broken hash links.
#[cfg_attr(
    not(test),
    expect(
        dead_code,
        reason = "tamper-evident audit chain verifier helper for enterprise inspection and tests"
    )
)]
pub fn verify_audit_chain(dir: &Path) -> Result<AuditVerifyReport, String> {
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

    let mut entries_verified = 0usize;
    let mut expected_seq: Option<u64> = None;
    let mut expected_prev_hash: Option<String> = None;

    for path in &files {
        let file = open_read_secure(path)?;
        let mut reader = BufReader::new(file);
        let mut line_buf = Vec::new();
        let mut lines_in_file = 0usize;
        while let Some(line) = read_bounded_line(&mut reader, &mut line_buf)? {
            if line.trim().is_empty() {
                continue;
            }
            lines_in_file += 1;
            if lines_in_file > MAX_VERIFY_ENTRIES_PER_FILE {
                return Err("감사 로그 항목 수가 검증 상한을 초과했습니다.".to_string());
            }
            let entry: AuditLogEntry = serde_json::from_str(&line)
                .map_err(|_| "감사 로그 JSON 항목이 손상되었습니다.".to_string())?;
            if entry.v != AUDIT_SCHEMA_VERSION {
                return Err("지원하지 않는 감사 로그 스키마 버전입니다.".to_string());
            }
            if entry.seq == 0 {
                return Err("감사 로그 시퀀스 번호가 올바르지 않습니다.".to_string());
            }
            if !is_valid_hex_sha256(&entry.prev_hash) || !is_valid_hex_sha256(&entry.hash) {
                return Err("감사 로그 해시 형식이 올바르지 않습니다.".to_string());
            }
            match (&expected_seq, &expected_prev_hash) {
                (None, None) => {
                    if entry.seq == 1 && entry.prev_hash != GENESIS_PREV_HASH {
                        return Err(
                            "감사 로그 최초 항목의 prevHash가 일치하지 않습니다.".to_string()
                        );
                    }
                }
                (Some(exp_seq), Some(exp_prev)) => {
                    if entry.seq != *exp_seq {
                        return Err(format!(
                            "감사 로그 시퀀스 불일치: 기대값 {exp_seq}, 실제값 {}",
                            entry.seq
                        ));
                    }
                    if entry.prev_hash != *exp_prev {
                        return Err("감사 로그 해시 체인이 끊어졌습니다.".to_string());
                    }
                }
                _ => unreachable!(),
            }

            let canonical = canonical_payload_for(&entry)?;
            let computed = compute_entry_hash(&entry.prev_hash, &canonical);
            if computed != entry.hash {
                return Err(format!(
                    "감사 로그 항목(seq={})의 해시가 위변조되었습니다.",
                    entry.seq
                ));
            }
            expected_seq = Some(entry.seq.saturating_add(1));
            expected_prev_hash = Some(entry.hash);
            entries_verified += 1;
        }
    }

    Ok(AuditVerifyReport {
        files_checked: files.len(),
        entries_verified,
        last_seq: expected_seq.map_or(0, |next| next.saturating_sub(1)),
        last_hash: expected_prev_hash.unwrap_or_else(|| GENESIS_PREV_HASH.to_string()),
    })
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

/// Appends a metadata-only copilot event to the runtime audit log when enabled, failing closed on error.
pub fn record_runtime_event(
    event: &CopilotAuditEvent<'_>,
    audit_required: bool,
) -> Result<(), String> {
    match check_runtime_state(RUNTIME_AUDIT_LOGGER.get(), audit_required)? {
        Some(logger) => logger.append_event(event).map(|_| ()),
        None => Ok(()),
    }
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
}
