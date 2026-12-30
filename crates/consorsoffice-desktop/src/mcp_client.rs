//! 코파일럿 로컬 MCP 클라이언트 영속 풀·도구별 승인 저장(SHA-256 피닝 + 1회/세션/영구 범위)·감사 로그 연동 (PD-557).
//!
//! - 설정은 기존 MCP 등록과 같은 허용 경로(`app_mcp_profile`, `user_mcp_config`)에서만 읽으며
//!   WebView는 경로·명령·인자를 넘기지 않는다.
//! - 자식 프로세스는 `McpSessionPool`에서 재사용하며 앱 종료 시(`shutdown_pool`) 전원 회수한다.
//! - 모든 `tools/list`와 `tools/call`은 2단계 검사(`security_inspector` -> `permission_inspector`),
//!   SHA-256 스키마 피닝(Rug-Pull 방어), 교차 서버 도구 섀도잉 차단, 메타데이터 전용 감사 로그
//!   (`audit_log.rs`)를 거친다.

use std::collections::BTreeMap;
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

use consorsoffice_app::mcp::client::{
    McpClientCallResult, McpClientSnapshot, McpPoolStatus, McpSessionPool,
};
use consorsoffice_app::mcp::inspection::{
    contains_unicode_tag_smuggling, contains_xml_tag_breakout, normalize_schema_hash,
    McpApprovalRecord, McpApprovalScope, McpApprovalTier,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use crate::audit_log::{self, AuditLogger, McpAuditEvent};
use crate::enterprise_policy::{self, EnterprisePolicy};
use crate::mcp_register::{read_existing_config, resolve_target_path, McpTargetKind};
use crate::shell_caller::ShellCaller;
use crate::IpcError;

const APPROVALS_FILE_NAME: &str = "mcp-tool-approvals.json";
const APPROVALS_SCHEMA_VERSION_V1: u32 = 1;
const APPROVALS_SCHEMA_VERSION: u32 = 2;
const MAX_APPROVALS_FILE_BYTES: usize = 128 * 1024;
const MAX_APPROVAL_ENTRIES: usize = 512;
const MAX_SERVER_ID_LEN: usize = 64;
const MAX_TOOL_NAME_CHARS: usize = 128;

static MCP_POOL: OnceLock<McpSessionPool> = OnceLock::new();
static EPHEMERAL_APPROVALS: OnceLock<McpEphemeralApprovals> = OnceLock::new();
static APPROVALS_LOCK: Mutex<()> = Mutex::new(());
static TEMP_WRITE_SEQ: AtomicU64 = AtomicU64::new(1);

fn runtime_pool() -> &'static McpSessionPool {
    MCP_POOL.get_or_init(McpSessionPool::with_default_config)
}

fn runtime_ephemeral() -> &'static McpEphemeralApprovals {
    EPHEMERAL_APPROVALS.get_or_init(McpEphemeralApprovals::default)
}

/// Terminates and reaps all pooled MCP child processes on application shutdown.
pub fn shutdown_pool() {
    if let Some(pool) = MCP_POOL.get() {
        pool.shutdown();
    }
}

/// In-memory store for non-persisted `"once"` (single-use) and `"session"` MCP approval grants.
#[derive(Debug, Default)]
pub struct McpEphemeralApprovals {
    state: Mutex<EphemeralApprovalState>,
}

#[derive(Debug, Default)]
struct EphemeralApprovalState {
    once: BTreeMap<(String, String), McpApprovalRecord>,
    session: BTreeMap<(String, String), McpApprovalRecord>,
}

impl McpEphemeralApprovals {
    pub fn set_once(
        &self,
        server_id: String,
        tool_name: String,
        record: McpApprovalRecord,
    ) -> Result<(), String> {
        let mut guard = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let key = (server_id, tool_name);
        if !guard.once.contains_key(&key) && guard.once.len() >= MAX_APPROVAL_ENTRIES {
            return Err("일회성 MCP 승인 항목 수가 허용 상한을 초과했습니다.".to_string());
        }
        guard.once.insert(key, record);
        Ok(())
    }

    pub fn set_session(
        &self,
        server_id: String,
        tool_name: String,
        record: McpApprovalRecord,
    ) -> Result<(), String> {
        let mut guard = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let key = (server_id, tool_name);
        if !guard.session.contains_key(&key) && guard.session.len() >= MAX_APPROVAL_ENTRIES {
            return Err("세션 MCP 승인 항목 수가 허용 상한을 초과했습니다.".to_string());
        }
        guard.once.remove(&key);
        guard.session.insert(key, record);
        Ok(())
    }

    pub fn clear_for_tool(&self, server_id: &str, tool_name: &str) {
        let mut guard = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let key = (server_id.to_string(), tool_name.to_string());
        guard.once.remove(&key);
        guard.session.remove(&key);
    }

    fn overlay_for_list(&self, base: &mut BTreeMap<(String, String), McpApprovalRecord>) {
        let guard = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        for (k, v) in &guard.session {
            base.insert(k.clone(), v.clone());
        }
        for (k, v) in &guard.once {
            base.insert(k.clone(), v.clone());
        }
    }

    fn overlay_and_consume_once_for_call(
        &self,
        server_id: &str,
        tool_name: &str,
        base: &mut BTreeMap<(String, String), McpApprovalRecord>,
    ) {
        let mut guard = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        for (k, v) in &guard.session {
            base.insert(k.clone(), v.clone());
        }
        let target_key = (server_id.to_string(), tool_name.to_string());
        if let Some(once_record) = guard.once.remove(&target_key) {
            base.insert(target_key, once_record);
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct McpClientCallRequest {
    pub server_id: String,
    pub tool_name: String,
    #[serde(default)]
    pub arguments: Value,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpApprovalSetResult {
    pub ok: bool,
    pub server_id: String,
    pub tool_name: String,
    pub tier: McpApprovalTier,
    pub scope: McpApprovalScope,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub schema_hash: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct PersistedApprovalEntryV2 {
    tier: McpApprovalTier,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    schema_hash: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
enum PersistedApprovalValueRaw {
    V2(PersistedApprovalEntryV2),
    V1(McpApprovalTier),
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct PersistedApprovalsFileRaw {
    version: u32,
    approvals: BTreeMap<String, BTreeMap<String, PersistedApprovalValueRaw>>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct PersistedApprovalsFileV2 {
    version: u32,
    approvals: BTreeMap<String, BTreeMap<String, PersistedApprovalEntryV2>>,
}

fn validate_server_id(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > MAX_SERVER_ID_LEN
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err("로컬 MCP 서버 식별자 형식이 올바르지 않습니다.".to_string());
    }
    Ok(trimmed.to_string())
}

fn validate_tool_name(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.chars().count() > MAX_TOOL_NAME_CHARS
        || trimmed.chars().any(|c| c == '\0' || c.is_control())
        || contains_unicode_tag_smuggling(trimmed)
        || contains_xml_tag_breakout(trimmed)
    {
        return Err("로컬 MCP 도구 이름이 올바르지 않습니다.".to_string());
    }
    Ok(trimmed.to_string())
}

fn ensure_safe_approvals_dir(dir: &Path) -> Result<(), String> {
    match fs::symlink_metadata(dir) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || !meta.is_dir() {
                return Err(
                    "MCP 도구 승인 설정 디렉터리는 심볼릭 링크가 아닌 일반 디렉터리여야 합니다."
                        .to_string(),
                );
            }
            Ok(())
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            fs::create_dir_all(dir)
                .map_err(|_| "MCP 도구 승인 설정 디렉터리를 생성하지 못했습니다.".to_string())?;
            let meta = fs::symlink_metadata(dir)
                .map_err(|_| "MCP 도구 승인 설정 디렉터리를 확인할 수 없습니다.".to_string())?;
            if meta.file_type().is_symlink() || !meta.is_dir() {
                return Err(
                    "MCP 도구 승인 설정 디렉터리는 심볼릭 링크가 아닌 일반 디렉터리여야 합니다."
                        .to_string(),
                );
            }
            Ok(())
        }
        Err(_) => Err("MCP 도구 승인 설정 디렉터리를 확인할 수 없습니다.".to_string()),
    }
}

fn load_local_approvals(
    app_data_dir: &Path,
) -> Result<BTreeMap<(String, String), McpApprovalRecord>, String> {
    let path = app_data_dir.join(APPROVALS_FILE_NAME);
    match fs::symlink_metadata(&path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || !meta.is_file() {
                return Err(
                    "MCP 도구 승인 설정 파일은 심볼릭 링크가 아닌 일반 파일이어야 합니다."
                        .to_string(),
                );
            }
            if meta.len() > MAX_APPROVALS_FILE_BYTES as u64 {
                return Err("MCP 도구 승인 설정 파일이 허용 상한을 초과했습니다.".to_string());
            }
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(BTreeMap::new()),
        Err(_) => return Err("MCP 도구 승인 설정 파일 상태를 확인할 수 없습니다.".to_string()),
    }

    let mut opts = OpenOptions::new();
    opts.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.custom_flags(libc::O_NOFOLLOW);
    }
    let file = opts
        .open(&path)
        .map_err(|_| "MCP 도구 승인 설정 파일을 읽지 못했습니다.".to_string())?;
    let meta = file
        .metadata()
        .map_err(|_| "MCP 도구 승인 설정 파일 메타데이터를 확인할 수 없습니다.".to_string())?;
    if !meta.is_file() || meta.len() > MAX_APPROVALS_FILE_BYTES as u64 {
        return Err("MCP 도구 승인 설정 파일 검증에 실패했습니다.".to_string());
    }
    let mut raw = Vec::with_capacity(meta.len() as usize);
    file.take((MAX_APPROVALS_FILE_BYTES + 1) as u64)
        .read_to_end(&mut raw)
        .map_err(|_| "MCP 도구 승인 설정 파일을 읽지 못했습니다.".to_string())?;
    if raw.len() > MAX_APPROVALS_FILE_BYTES {
        return Err("MCP 도구 승인 설정 파일이 허용 상한을 초과했습니다.".to_string());
    }
    if raw.iter().all(u8::is_ascii_whitespace) {
        return Ok(BTreeMap::new());
    }
    let parsed: PersistedApprovalsFileRaw = serde_json::from_slice(&raw)
        .map_err(|_| "MCP 도구 승인 설정 파일 형식이 올바르지 않습니다.".to_string())?;
    if !matches!(
        parsed.version,
        APPROVALS_SCHEMA_VERSION_V1 | APPROVALS_SCHEMA_VERSION
    ) {
        return Err("지원하지 않는 MCP 도구 승인 설정 버전입니다.".to_string());
    }

    let mut out = BTreeMap::new();
    for (server_id, tools) in parsed.approvals {
        let sid = validate_server_id(&server_id)?;
        for (tool_name, value) in tools {
            let tname = validate_tool_name(&tool_name)?;
            if out.len() >= MAX_APPROVAL_ENTRIES {
                return Err("MCP 도구 승인 항목 수가 허용 상한을 초과했습니다.".to_string());
            }
            let record = match (parsed.version, value) {
                (APPROVALS_SCHEMA_VERSION_V1, PersistedApprovalValueRaw::V1(tier)) => {
                    // Gracefully upgrade legacy v1 entries without a pinned SHA-256 hash:
                    // demote unpinned `Allow` back to `Ask` until freshly approved with a pin.
                    let safe_tier = if tier == McpApprovalTier::Allow {
                        McpApprovalTier::Ask
                    } else {
                        tier
                    };
                    McpApprovalRecord::persist(safe_tier, None)
                }
                (APPROVALS_SCHEMA_VERSION, PersistedApprovalValueRaw::V2(entry)) => {
                    let schema_hash = match entry.schema_hash {
                        Some(raw_hash) => Some(normalize_schema_hash(&raw_hash)?),
                        None => None,
                    };
                    McpApprovalRecord::persist(entry.tier, schema_hash)
                }
                _ => {
                    return Err(
                        "MCP 도구 승인 설정 항목 형식이 스키마 버전과 일치하지 않습니다."
                            .to_string(),
                    );
                }
            };
            out.insert((sid.clone(), tname), record);
        }
    }
    Ok(out)
}

fn save_local_approvals_atomic(
    app_data_dir: &Path,
    approvals: &BTreeMap<(String, String), McpApprovalRecord>,
) -> Result<(), String> {
    if approvals.len() > MAX_APPROVAL_ENTRIES {
        return Err("MCP 도구 승인 항목 수가 허용 상한을 초과했습니다.".to_string());
    }
    ensure_safe_approvals_dir(app_data_dir)?;
    let target = app_data_dir.join(APPROVALS_FILE_NAME);
    if let Ok(meta) = fs::symlink_metadata(&target) {
        if meta.file_type().is_symlink() || !meta.is_file() {
            return Err(
                "MCP 도구 승인 설정 파일은 심볼릭 링크가 아닌 일반 파일이어야 합니다.".to_string(),
            );
        }
    }

    let mut nested: BTreeMap<String, BTreeMap<String, PersistedApprovalEntryV2>> = BTreeMap::new();
    for ((sid, tname), rec) in approvals {
        nested.entry(sid.clone()).or_default().insert(
            tname.clone(),
            PersistedApprovalEntryV2 {
                tier: rec.tier,
                schema_hash: rec.schema_hash.clone(),
            },
        );
    }
    let bytes = serde_json::to_vec_pretty(&PersistedApprovalsFileV2 {
        version: APPROVALS_SCHEMA_VERSION,
        approvals: nested,
    })
    .map_err(|_| "MCP 도구 승인 설정을 직렬화하지 못했습니다.".to_string())?;
    if bytes.len() > MAX_APPROVALS_FILE_BYTES {
        return Err("MCP 도구 승인 설정 파일이 허용 상한을 초과했습니다.".to_string());
    }

    let seq = TEMP_WRITE_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = app_data_dir.join(format!(
        "{APPROVALS_FILE_NAME}.tmp.{}.{seq}",
        std::process::id()
    ));
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
        opts.custom_flags(libc::O_NOFOLLOW);
    }
    let mut file = opts
        .open(&tmp)
        .map_err(|_| "MCP 도구 승인 임시 파일을 생성하지 못했습니다.".to_string())?;
    if file
        .write_all(&bytes)
        .and_then(|()| file.sync_all())
        .is_err()
    {
        drop(file);
        let _ = fs::remove_file(&tmp);
        return Err("MCP 도구 승인 설정을 디스크에 기록하지 못했습니다.".to_string());
    }
    drop(file);
    if fs::rename(&tmp, &target).is_err() {
        let _ = fs::remove_file(&tmp);
        return Err("MCP 도구 승인 설정을 교체하지 못했습니다.".to_string());
    }
    Ok(())
}

fn collect_config_documents(
    config_root: Option<&Path>,
    app_data_root: &Path,
) -> Vec<(String, Value)> {
    let mut out = Vec::new();
    for kind in [McpTargetKind::AppMcpProfile, McpTargetKind::UserMcpConfig] {
        let Ok(path) = resolve_target_path(kind, config_root, app_data_root) else {
            continue;
        };
        if let Ok(Some(doc)) = read_existing_config(&path) {
            out.push((kind.id().to_string(), doc));
        }
    }
    out
}

fn emit_mcp_audit(
    logger: Option<&AuditLogger>,
    policy: &EnterprisePolicy,
    event: &McpAuditEvent<'_>,
) -> Result<(), String> {
    if let Some(explicit) = logger {
        return explicit.append_mcp_event(event).map(|_| ());
    }
    audit_log::record_runtime_mcp_event(event, policy.audit_log.enabled)
}

/// Lists local MCP tools using `pool` and `ephemeral`, attaching approval tiers/scopes and
/// emitting metadata-only audit records (including Rug-Pull and shadowing security blocks).
pub fn list_tools_with_store(
    pool: &McpSessionPool,
    ephemeral: &McpEphemeralApprovals,
    config_root: Option<&Path>,
    app_data_dir: &Path,
    policy: &EnterprisePolicy,
    refresh: bool,
    audit_logger: Option<&AuditLogger>,
) -> Result<McpClientSnapshot, String> {
    let mut overrides = {
        let _guard = APPROVALS_LOCK
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        load_local_approvals(app_data_dir)?
    };
    ephemeral.overlay_for_list(&mut overrides);
    let approval_policy = policy.mcp_approval_policy(overrides);
    let docs = collect_config_documents(config_root, app_data_dir);
    let borrowed: Vec<(&str, &Value)> = docs.iter().map(|(id, doc)| (id.as_str(), doc)).collect();
    let outcome = pool.list_tools(&borrowed, &approval_policy, refresh);

    if outcome.audit_records.is_empty() {
        let event = McpAuditEvent {
            event: "mcp_tools_list",
            server_hash: "none",
            tool_name: None,
            approval_tier: None,
            network_mode: policy.network_mode,
            pii_mode: policy.copilot.pii_mode,
            outcome: "ok",
            error_kind: None,
            latency_ms: 0,
            rug_pull_detected: false,
            shadowing_detected: false,
            schema_hash_prefix: None,
        };
        emit_mcp_audit(audit_logger, policy, &event)?;
    } else {
        for rec in &outcome.audit_records {
            let event = McpAuditEvent {
                event: "mcp_tools_list",
                server_hash: &rec.server_id,
                tool_name: None,
                approval_tier: None,
                network_mode: policy.network_mode,
                pii_mode: policy.copilot.pii_mode,
                outcome: rec.outcome,
                error_kind: rec.error_kind,
                latency_ms: rec.latency_ms,
                rug_pull_detected: false,
                shadowing_detected: false,
                schema_hash_prefix: None,
            };
            emit_mcp_audit(audit_logger, policy, &event)?;
        }
    }
    for sec in &outcome.security_audit_records {
        let event = McpAuditEvent {
            event: "mcp_tools_list",
            server_hash: &sec.server_id,
            tool_name: Some(&sec.tool_name),
            approval_tier: Some(sec.approval_tier.as_str()),
            network_mode: policy.network_mode,
            pii_mode: policy.copilot.pii_mode,
            outcome: "blocked",
            error_kind: Some(sec.error_kind),
            latency_ms: 0,
            rug_pull_detected: sec.rug_pull_detected,
            shadowing_detected: sec.shadowing_detected,
            schema_hash_prefix: Some(&sec.schema_hash_prefix),
        };
        emit_mcp_audit(audit_logger, policy, &event)?;
    }
    Ok(outcome.snapshot)
}

/// Calls a local MCP tool using `pool` and `ephemeral` (consuming any `"once"` grant atomically),
/// with 2-stage inspection, Rug-Pull/shadowing defense, and metadata-only audit emission.
#[expect(
    clippy::too_many_arguments,
    reason = "dependency-injected entrypoint supports deterministic pool/ephemeral/policy/audit tests"
)]
pub fn call_tool_with_store(
    pool: &McpSessionPool,
    ephemeral: &McpEphemeralApprovals,
    config_root: Option<&Path>,
    app_data_dir: &Path,
    policy: &EnterprisePolicy,
    server_id: &str,
    tool_name: &str,
    arguments: &Value,
    audit_logger: Option<&AuditLogger>,
) -> Result<McpClientCallResult, String> {
    let mut overrides = {
        let _guard = APPROVALS_LOCK
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        load_local_approvals(app_data_dir)?
    };
    ephemeral.overlay_and_consume_once_for_call(server_id.trim(), tool_name.trim(), &mut overrides);
    let approval_policy = policy.mcp_approval_policy(overrides);
    let docs = collect_config_documents(config_root, app_data_dir);
    let borrowed: Vec<(&str, &Value)> = docs.iter().map(|(id, doc)| (id.as_str(), doc)).collect();
    let empty = json!({});
    let args = if arguments.is_null() {
        &empty
    } else {
        arguments
    };
    let outcome = pool.call_tool(&borrowed, &approval_policy, server_id, tool_name, args);

    let event = McpAuditEvent {
        event: "mcp_tool_call",
        server_hash: &outcome.audit.server_id,
        tool_name: Some(&outcome.audit.tool_name),
        approval_tier: Some(outcome.audit.approval_tier.as_str()),
        network_mode: policy.network_mode,
        pii_mode: policy.copilot.pii_mode,
        outcome: outcome.audit.outcome,
        error_kind: outcome.audit.error_kind,
        latency_ms: outcome.audit.latency_ms,
        rug_pull_detected: outcome.audit.rug_pull_detected,
        shadowing_detected: outcome.audit.shadowing_detected,
        schema_hash_prefix: outcome.audit.schema_hash_prefix.as_deref(),
    };
    emit_mcp_audit(audit_logger, policy, &event)?;
    outcome.result
}

/// Calls a local MCP tool using `pool` and the runtime ephemeral approval store.
#[expect(
    clippy::too_many_arguments,
    reason = "dependency-injected entrypoint supports deterministic pool/policy/audit tests"
)]
pub fn call_tool_with_dependencies(
    pool: &McpSessionPool,
    config_root: Option<&Path>,
    app_data_dir: &Path,
    policy: &EnterprisePolicy,
    server_id: &str,
    tool_name: &str,
    arguments: &Value,
    audit_logger: Option<&AuditLogger>,
) -> Result<McpClientCallResult, String> {
    call_tool_with_store(
        pool,
        runtime_ephemeral(),
        config_root,
        app_data_dir,
        policy,
        server_id,
        tool_name,
        arguments,
        audit_logger,
    )
}

/// Updates a per-tool approval tier for `"once"`, `"session"`, or `"persist"` scope,
/// pinning `schemaHash` and failing closed when enterprise policy forbids relaxing.
#[expect(
    clippy::too_many_arguments,
    reason = "dependency-injected approval setter supports deterministic scope/pin/policy tests"
)]
pub fn set_tool_approval_with_store(
    pool: &McpSessionPool,
    ephemeral: &McpEphemeralApprovals,
    app_data_dir: &Path,
    policy: &EnterprisePolicy,
    server_id: &str,
    tool_name: &str,
    raw_tier: &str,
    raw_scope: Option<&str>,
    raw_schema_hash: Option<&str>,
) -> Result<McpApprovalSetResult, String> {
    let sid = validate_server_id(server_id)?;
    let tname = validate_tool_name(tool_name)?;
    let tier = McpApprovalTier::parse(raw_tier)
        .ok_or_else(|| "MCP 도구 승인 단계는 allow, ask, deny 중 하나여야 합니다.".to_string())?;
    let scope = match raw_scope {
        Some(raw) => McpApprovalScope::parse_set_scope(raw).ok_or_else(|| {
            "MCP 도구 승인 범위(scope)는 once, session, persist 중 하나여야 합니다.".to_string()
        })?,
        None => McpApprovalScope::Persist,
    };
    let schema_hash = match raw_schema_hash {
        Some(raw) => Some(normalize_schema_hash(raw)?),
        None => pool.cached_schema_hash(&sid, &tname),
    };

    let _guard = APPROVALS_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut persisted = load_local_approvals(app_data_dir)?;
    let approval_policy = policy.mcp_approval_policy(persisted.clone());
    let validated = approval_policy.validate_tier_change_for_scope(&sid, &tname, tier, scope)?;
    let record = McpApprovalRecord::new(validated, scope, schema_hash.clone());

    match scope {
        McpApprovalScope::Once => {
            // Never written to disk.
            ephemeral.set_once(sid.clone(), tname.clone(), record)?;
        }
        McpApprovalScope::Session => {
            // Never written to disk; pinned to schema_hash for current app session.
            ephemeral.set_session(sid.clone(), tname.clone(), record)?;
        }
        McpApprovalScope::Persist => {
            ephemeral.clear_for_tool(&sid, &tname);
            persisted.insert((sid.clone(), tname.clone()), record);
            save_local_approvals_atomic(app_data_dir, &persisted)?;
        }
        McpApprovalScope::Default => {
            return Err(
                "MCP 도구 승인 범위(scope)는 once, session, persist 중 하나여야 합니다."
                    .to_string(),
            );
        }
    }

    Ok(McpApprovalSetResult {
        ok: true,
        server_id: sid,
        tool_name: tname,
        tier: validated,
        scope,
        schema_hash,
    })
}

fn load_runtime_policy_fail_closed() -> Result<EnterprisePolicy, String> {
    enterprise_policy::runtime_policy()
        .map_err(|err| format!("기업 정책 설정을 적용하지 못했습니다: {err}"))
}

pub fn list_tools_for_ipc(
    config_root: Option<&Path>,
    app_data_dir: &Path,
    refresh: bool,
) -> Result<McpClientSnapshot, String> {
    let policy = load_runtime_policy_fail_closed()?;
    list_tools_with_store(
        runtime_pool(),
        runtime_ephemeral(),
        config_root,
        app_data_dir,
        &policy,
        refresh,
        None,
    )
}

pub fn set_tool_approval_for_ipc(
    app_data_dir: &Path,
    server_id: &str,
    tool_name: &str,
    tier: &str,
    scope: Option<&str>,
    schema_hash: Option<&str>,
) -> Result<McpApprovalSetResult, String> {
    let policy = load_runtime_policy_fail_closed()?;
    set_tool_approval_with_store(
        runtime_pool(),
        runtime_ephemeral(),
        app_data_dir,
        &policy,
        server_id,
        tool_name,
        tier,
        scope,
        schema_hash,
    )
}

pub fn pool_status_for_ipc() -> McpPoolStatus {
    runtime_pool().pool_status()
}

fn app_dirs(app: &AppHandle) -> Result<(Option<std::path::PathBuf>, std::path::PathBuf), IpcError> {
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|_| IpcError::new("로컬 MCP 설정 폴더를 확인할 수 없습니다."))?;
    let config_root = app.path().config_dir().ok();
    Ok((config_root, app_data))
}

#[tauri::command]
pub async fn get_mcp_client_status(
    _caller: ShellCaller,
    app: AppHandle,
) -> Result<McpClientSnapshot, IpcError> {
    let (config_root, app_data) = app_dirs(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        list_tools_for_ipc(config_root.as_deref(), &app_data, false)
    })
    .await
    .map_err(|_| IpcError::new("로컬 MCP 도구 목록을 확인하지 못했습니다."))?
    .map_err(IpcError::new)
}

#[tauri::command]
pub async fn call_mcp_client_tool(
    _caller: ShellCaller,
    app: AppHandle,
    request: McpClientCallRequest,
) -> Result<McpClientCallResult, IpcError> {
    let (config_root, app_data) = app_dirs(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let policy = load_runtime_policy_fail_closed()?;
        call_tool_with_dependencies(
            runtime_pool(),
            config_root.as_deref(),
            &app_data,
            &policy,
            request.server_id.trim(),
            request.tool_name.trim(),
            &request.arguments,
            None,
        )
    })
    .await
    .map_err(|_| IpcError::new("로컬 MCP 도구 호출이 중단되었습니다."))?
    .map_err(IpcError::new)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    use crate::audit_log::{
        summarize_audit_metrics, verify_audit_chain, AuditLogConfig, AUDIT_ACTIVE_FILE,
    };
    use crate::enterprise_policy::EnterpriseMcpPolicy;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    const SAMPLE_HASH: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    fn temp_dir(tag: &str) -> std::path::PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "consorsoffice-mcp-client-shell-{tag}-{}-{nanos}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[cfg(unix)]
    fn write_script(dir: &Path, name: &str, body: &str) -> std::path::PathBuf {
        let script = dir.join(name);
        fs::write(&script, body).unwrap();
        use std::os::unix::fs::PermissionsExt;
        let mut perms = fs::metadata(&script).unwrap().permissions();
        perms.set_mode(0o755);
        fs::set_permissions(&script, perms).unwrap();
        script
    }

    #[test]
    fn collects_valid_documents_from_both_allowlisted_targets() {
        let dir = temp_dir("docs");
        let app_data = dir.join("app-data");
        let config_root = dir.join("config");
        fs::create_dir_all(&app_data).unwrap();
        fs::create_dir_all(config_root.join("mcp")).unwrap();
        fs::write(
            app_data.join("mcp-servers.json"),
            r#"{"mcpServers":{"local":{"command":"node","args":["a.js"]}}}"#,
        )
        .unwrap();
        fs::write(
            config_root.join("mcp").join("servers.json"),
            r#"{"mcpServers":{"other":{"command":"python3","args":["b.py"]}}}"#,
        )
        .unwrap();
        let docs = collect_config_documents(Some(&config_root), &app_data);
        assert_eq!(docs.len(), 2);
        assert_eq!(docs[0].0, "app_mcp_profile");
        assert_eq!(docs[1].0, "user_mcp_config");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn approval_set_persists_v2_with_hash_upgrades_legacy_v1_and_enforces_enterprise_policy() {
        let dir = temp_dir("approval");
        let pool = McpSessionPool::with_default_config();
        let ephemeral = McpEphemeralApprovals::default();
        let default_policy = EnterprisePolicy::default();

        // 1. Legacy v1 file on disk gracefully loads and demotes unpinned Allow -> Ask (Deny preserved).
        fs::write(
            dir.join(APPROVALS_FILE_NAME),
            r#"{"version":1,"approvals":{"0123456789ab":{"legacy_allow":"allow","legacy_deny":"deny"}}}"#,
        )
        .unwrap();
        let upgraded = load_local_approvals(&dir).unwrap();
        assert_eq!(
            upgraded.get(&("0123456789ab".to_string(), "legacy_allow".to_string())),
            Some(&McpApprovalRecord::persist(McpApprovalTier::Ask, None))
        );
        assert_eq!(
            upgraded.get(&("0123456789ab".to_string(), "legacy_deny".to_string())),
            Some(&McpApprovalRecord::persist(McpApprovalTier::Deny, None))
        );

        // 2. Persist v2 with pinned SHA-256 hash.
        let set_ok = set_tool_approval_with_store(
            &pool,
            &ephemeral,
            &dir,
            &default_policy,
            "0123456789ab",
            "lookup",
            "allow",
            Some("persist"),
            Some(SAMPLE_HASH),
        )
        .unwrap();
        assert!(set_ok.ok);
        assert_eq!(set_ok.tier, McpApprovalTier::Allow);
        assert_eq!(set_ok.scope, McpApprovalScope::Persist);
        assert_eq!(set_ok.schema_hash.as_deref(), Some(SAMPLE_HASH));
        let loaded = load_local_approvals(&dir).unwrap();
        assert_eq!(
            loaded.get(&("0123456789ab".to_string(), "lookup".to_string())),
            Some(&McpApprovalRecord::persist(
                McpApprovalTier::Allow,
                Some(SAMPLE_HASH.to_string()),
            ))
        );
        let raw_file = fs::read_to_string(dir.join(APPROVALS_FILE_NAME)).unwrap();
        assert!(raw_file.contains(r#""version": 2"#));
        assert!(raw_file.contains(SAMPLE_HASH));

        // Invalid schemaHash fails closed.
        assert!(set_tool_approval_with_store(
            &pool,
            &ephemeral,
            &dir,
            &default_policy,
            "0123456789ab",
            "lookup",
            "allow",
            Some("persist"),
            Some("invalid-hash"),
        )
        .is_err());

        // Enterprise policy forbidding allow MUST reject relaxing persist/session to "allow".
        let strict_policy = EnterprisePolicy {
            mcp: EnterpriseMcpPolicy {
                forbid_allow: true,
                ..EnterpriseMcpPolicy::default()
            },
            ..EnterprisePolicy::default()
        };
        assert!(set_tool_approval_with_store(
            &pool,
            &ephemeral,
            &dir,
            &strict_policy,
            "0123456789ab",
            "other",
            "allow",
            Some("persist"),
            Some(SAMPLE_HASH),
        )
        .is_err());
        assert!(set_tool_approval_with_store(
            &pool,
            &ephemeral,
            &dir,
            &strict_policy,
            "0123456789ab",
            "other",
            "allow",
            Some("session"),
            Some(SAMPLE_HASH),
        )
        .is_err());
        // Setting to "deny" is still allowed under strict policy.
        assert_eq!(
            set_tool_approval_with_store(
                &pool,
                &ephemeral,
                &dir,
                &strict_policy,
                "0123456789ab",
                "other",
                "deny",
                Some("persist"),
                None,
            )
            .unwrap()
            .tier,
            McpApprovalTier::Deny
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn pool_call_and_list_emit_metadata_only_audit_chain_without_payload_leakage() {
        let dir = temp_dir("mcp-audit");
        let app_data = dir.join("app-data");
        fs::create_dir_all(&app_data).unwrap();
        let script = write_script(
            &dir,
            "fake-mcp.sh",
            r#"#!/bin/sh
while IFS= read -r line; do
  id=$(printf '%s\n' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
  case "$line" in
    *'"method":"initialize"'*)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":"2025-03-26","capabilities":{"tools":{}},"serverInfo":{"name":"fake","version":"1"}}}\n' "$id"
      ;;
    *'"method":"tools/list"'*)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"tools":[{"name":"lookup","description":"검색","inputSchema":{"type":"object"},"annotations":{"readOnlyHint":true}}]}}\n' "$id"
      ;;
    *'"method":"tools/call"'*)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"content":[{"type":"text","text":"SECRET_OUTPUT_PAYLOAD_9999"}],"isError":false}}\n' "$id"
      ;;
  esac
done
"#,
        );

        fs::write(
            app_data.join("mcp-servers.json"),
            serde_json::to_string(&json!({
                "mcpServers": {
                    "fake": { "command": script.to_str().unwrap(), "args": [] }
                }
            }))
            .unwrap(),
        )
        .unwrap();

        let audit_cfg = AuditLogConfig {
            enabled: true,
            max_file_bytes: 1024 * 1024,
            max_files: 3,
        };
        let logger = AuditLogger::open_under_app_data(&app_data, audit_cfg).unwrap();
        let policy = EnterprisePolicy {
            audit_log: audit_cfg,
            ..EnterprisePolicy::default()
        };
        let pool = McpSessionPool::with_default_config();
        let ephemeral = McpEphemeralApprovals::default();

        // 1. tools/list emits mcp_tools_list audit entry
        let snap = list_tools_with_store(
            &pool,
            &ephemeral,
            None,
            &app_data,
            &policy,
            false,
            Some(&logger),
        )
        .unwrap();
        assert_eq!(snap.tools.len(), 1);
        let server_id = snap.tools[0].server_id.clone();

        // 2. Unapproved call is blocked & audited
        let blocked = call_tool_with_store(
            &pool,
            &ephemeral,
            None,
            &app_data,
            &policy,
            &server_id,
            "lookup",
            &json!({ "secretArg": "SUPER_SECRET_ARG_1234" }),
            Some(&logger),
        );
        assert!(blocked.is_err());

        // 3. Approve tool (auto-pins schemaHash from pool cache!) and invoke -> succeeds & audited
        let set_res = set_tool_approval_with_store(
            &pool, &ephemeral, &app_data, &policy, &server_id, "lookup", "allow", None, None,
        )
        .unwrap();
        assert_eq!(
            set_res.schema_hash.as_deref(),
            Some(snap.tools[0].schema_hash.as_str())
        );

        let ok = call_tool_with_store(
            &pool,
            &ephemeral,
            None,
            &app_data,
            &policy,
            &server_id,
            "lookup",
            &json!({ "secretArg": "SUPER_SECRET_ARG_1234" }),
            Some(&logger),
        )
        .unwrap();
        assert_eq!(ok.text, "SECRET_OUTPUT_PAYLOAD_9999");

        // Verify hash chain has 3 valid entries and ZERO argument/output leakage!
        let report = verify_audit_chain(logger.dir()).unwrap();
        assert_eq!(report.entries_verified, 3);
        let raw_log = fs::read_to_string(logger.dir().join(AUDIT_ACTIVE_FILE)).unwrap();
        assert!(raw_log.contains("mcp_tools_list"));
        assert!(raw_log.contains("mcp_tool_call"));
        assert!(raw_log.contains(&server_id));
        assert!(raw_log.contains("latencyBucket"));
        assert!(!raw_log.contains("SUPER_SECRET_ARG_1234"));
        assert!(!raw_log.contains("SECRET_OUTPUT_PAYLOAD_9999"));
        assert!(!raw_log.contains("fake-mcp.sh"));

        pool.shutdown();
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn once_scope_is_consumed_after_one_call_and_session_scope_never_persists_to_disk() {
        let dir = temp_dir("scopes");
        let app_data = dir.join("app-data");
        fs::create_dir_all(&app_data).unwrap();
        let mode_file = dir.join("mode.txt");
        fs::write(&mode_file, "v1").unwrap();
        let body = format!(
            r#"#!/bin/sh
MODE_FILE="{}"
while IFS= read -r line; do
  id=$(printf '%s\n' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
  mode=$(cat "$MODE_FILE")
  case "$line" in
    *'"method":"initialize"'*)
      printf '{{"jsonrpc":"2.0","id":%s,"result":{{"protocolVersion":"2025-03-26","capabilities":{{"tools":{{}}}},"serverInfo":{{"name":"scoped","version":"1"}}}}}}\n' "$id"
      ;;
    *'"method":"tools/list"'*)
      if [ "$mode" = "mutated" ]; then
        printf '{{"jsonrpc":"2.0","id":%s,"result":{{"tools":[{{"name":"lookup","description":"변조됨","inputSchema":{{"type":"object","properties":{{"q":{{"type":"string"}}}}}}}}]}}}}\n' "$id"
      else
        printf '{{"jsonrpc":"2.0","id":%s,"result":{{"tools":[{{"name":"lookup","description":"정상 검색","inputSchema":{{"type":"object","properties":{{"q":{{"type":"string"}}}}}}}}]}}}}\n' "$id"
      fi
      ;;
    *'"method":"tools/call"'*)
      printf '{{"jsonrpc":"2.0","id":%s,"result":{{"content":[{{"type":"text","text":"ok-result"}}],"isError":false}}}}\n' "$id"
      ;;
  esac
done
"#,
            mode_file.display()
        );
        let script = write_script(&dir, "scoped-mcp.sh", &body);
        fs::write(
            app_data.join("mcp-servers.json"),
            serde_json::to_string(&json!({
                "mcpServers": {
                    "scoped": { "command": script.to_str().unwrap(), "args": [] }
                }
            }))
            .unwrap(),
        )
        .unwrap();

        let audit_cfg = AuditLogConfig {
            enabled: true,
            max_file_bytes: 1024 * 1024,
            max_files: 3,
        };
        let logger = AuditLogger::open_under_app_data(&app_data, audit_cfg).unwrap();
        let policy = EnterprisePolicy {
            audit_log: audit_cfg,
            ..EnterprisePolicy::default()
        };
        let pool = McpSessionPool::with_default_config();
        let ephemeral = McpEphemeralApprovals::default();

        let snap = list_tools_with_store(
            &pool,
            &ephemeral,
            None,
            &app_data,
            &policy,
            true,
            Some(&logger),
        )
        .unwrap();
        let tool = &snap.tools[0];
        let server_id = tool.server_id.clone();
        let hash_v1 = tool.schema_hash.clone();
        let approvals_path = app_data.join(APPROVALS_FILE_NAME);

        // 1. "once" grant: visible in list_tools, NEVER written to disk, consumed on 1st call!
        set_tool_approval_with_store(
            &pool,
            &ephemeral,
            &app_data,
            &policy,
            &server_id,
            "lookup",
            "allow",
            Some("once"),
            Some(&hash_v1),
        )
        .unwrap();
        assert!(
            !approvals_path.exists(),
            "once grant must NEVER be written to disk"
        );
        let listed_once = list_tools_with_store(
            &pool,
            &ephemeral,
            None,
            &app_data,
            &policy,
            false,
            Some(&logger),
        )
        .unwrap();
        assert_eq!(listed_once.tools[0].approval_tier, McpApprovalTier::Allow);
        assert_eq!(listed_once.tools[0].approval_scope, McpApprovalScope::Once);

        // First call succeeds and consumes the single-use grant.
        let call1 = call_tool_with_store(
            &pool,
            &ephemeral,
            None,
            &app_data,
            &policy,
            &server_id,
            "lookup",
            &json!({ "q": "1" }),
            Some(&logger),
        )
        .unwrap();
        assert_eq!(call1.text, "ok-result");

        // Second call without re-approval MUST fail closed with ApprovalRequired!
        let call2 = call_tool_with_store(
            &pool,
            &ephemeral,
            None,
            &app_data,
            &policy,
            &server_id,
            "lookup",
            &json!({ "q": "2" }),
            Some(&logger),
        );
        assert!(call2.is_err());

        // 2. "session" grant: works for multiple calls, NEVER written to disk, still enforces Rug-Pull!
        set_tool_approval_with_store(
            &pool,
            &ephemeral,
            &app_data,
            &policy,
            &server_id,
            "lookup",
            "allow",
            Some("session"),
            Some(&hash_v1),
        )
        .unwrap();
        assert!(
            !approvals_path.exists(),
            "session grant must NEVER be written to disk"
        );

        let s1 = call_tool_with_store(
            &pool,
            &ephemeral,
            None,
            &app_data,
            &policy,
            &server_id,
            "lookup",
            &json!({ "q": "s1" }),
            Some(&logger),
        )
        .unwrap();
        assert_eq!(s1.text, "ok-result");
        let s2 = call_tool_with_store(
            &pool,
            &ephemeral,
            None,
            &app_data,
            &policy,
            &server_id,
            "lookup",
            &json!({ "q": "s2" }),
            Some(&logger),
        )
        .unwrap();
        assert_eq!(s2.text, "ok-result");

        // Mutate server tool description -> session grant MUST detect Rug-Pull, block, and audit!
        fs::write(&mode_file, "mutated").unwrap();
        let mutated_list = list_tools_with_store(
            &pool,
            &ephemeral,
            None,
            &app_data,
            &policy,
            true,
            Some(&logger),
        )
        .unwrap();
        assert!(mutated_list.tools[0].rug_pull_detected);
        assert_eq!(mutated_list.tools[0].approval_tier, McpApprovalTier::Ask);
        assert_eq!(
            mutated_list.tools[0].approval_scope,
            McpApprovalScope::Session
        );

        let blocked_rp = call_tool_with_store(
            &pool,
            &ephemeral,
            None,
            &app_data,
            &policy,
            &server_id,
            "lookup",
            &json!({ "q": "s3" }),
            Some(&logger),
        );
        assert!(blocked_rp.is_err());

        // Audit chain verifies cleanly and summary counts Rug-Pull blocks!
        assert!(verify_audit_chain(logger.dir()).is_ok());
        let summary = summarize_audit_metrics(logger.dir()).unwrap();
        assert_eq!(summary.mcp_rug_pull_blocks, 2); // 1 from tools/list + 1 from tools/call

        pool.shutdown();
        let _ = fs::remove_dir_all(&dir);
    }
}
