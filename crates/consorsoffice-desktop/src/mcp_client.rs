//! 코파일럿 로컬 MCP 클라이언트 영속 풀·도구별 승인 저장·감사 로그 연동 (PD-557).
//!
//! - 설정은 기존 MCP 등록과 같은 허용 경로(`app_mcp_profile`, `user_mcp_config`)에서만 읽으며
//!   WebView는 경로·명령·인자를 넘기지 않는다.
//! - 자식 프로세스는 `McpSessionPool`에서 재사용하며 앱 종료 시(`shutdown_pool`) 전원 회수한다.
//! - 모든 `tools/list`와 `tools/call`은 2단계 검사(`security_inspector` -> `permission_inspector`)와
//!   메타데이터 전용 감사 로그(`audit_log.rs`)를 거친다.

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
    contains_unicode_tag_smuggling, contains_xml_tag_breakout, McpApprovalTier,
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
const APPROVALS_SCHEMA_VERSION: u32 = 1;
const MAX_APPROVALS_FILE_BYTES: usize = 64 * 1024;
const MAX_APPROVAL_ENTRIES: usize = 256;
const MAX_SERVER_ID_LEN: usize = 64;
const MAX_TOOL_NAME_CHARS: usize = 128;

static MCP_POOL: OnceLock<McpSessionPool> = OnceLock::new();
static APPROVALS_LOCK: Mutex<()> = Mutex::new(());
static TEMP_WRITE_SEQ: AtomicU64 = AtomicU64::new(1);

fn runtime_pool() -> &'static McpSessionPool {
    MCP_POOL.get_or_init(McpSessionPool::with_default_config)
}

/// Terminates and reaps all pooled MCP child processes on application shutdown.
pub fn shutdown_pool() {
    if let Some(pool) = MCP_POOL.get() {
        pool.shutdown();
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
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct PersistedApprovalsFile {
    version: u32,
    approvals: BTreeMap<String, BTreeMap<String, McpApprovalTier>>,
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
) -> Result<BTreeMap<(String, String), McpApprovalTier>, String> {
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
    let parsed: PersistedApprovalsFile = serde_json::from_slice(&raw)
        .map_err(|_| "MCP 도구 승인 설정 파일 형식이 올바르지 않습니다.".to_string())?;
    if parsed.version != APPROVALS_SCHEMA_VERSION {
        return Err("지원하지 않는 MCP 도구 승인 설정 버전입니다.".to_string());
    }
    let mut out = BTreeMap::new();
    for (server_id, tools) in parsed.approvals {
        let sid = validate_server_id(&server_id)?;
        for (tool_name, tier) in tools {
            let tname = validate_tool_name(&tool_name)?;
            if out.len() >= MAX_APPROVAL_ENTRIES {
                return Err("MCP 도구 승인 항목 수가 허용 상한을 초과했습니다.".to_string());
            }
            out.insert((sid.clone(), tname), tier);
        }
    }
    Ok(out)
}

fn save_local_approvals_atomic(
    app_data_dir: &Path,
    approvals: &BTreeMap<(String, String), McpApprovalTier>,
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

    let mut nested: BTreeMap<String, BTreeMap<String, McpApprovalTier>> = BTreeMap::new();
    for ((sid, tname), tier) in approvals {
        nested
            .entry(sid.clone())
            .or_default()
            .insert(tname.clone(), *tier);
    }
    let bytes = serde_json::to_vec_pretty(&PersistedApprovalsFile {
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

/// Lists local MCP tools using `pool`, attaching per-tool approval tiers and emitting audit records.
pub fn list_tools_with_dependencies(
    pool: &McpSessionPool,
    config_root: Option<&Path>,
    app_data_dir: &Path,
    policy: &EnterprisePolicy,
    refresh: bool,
    audit_logger: Option<&AuditLogger>,
) -> Result<McpClientSnapshot, String> {
    let overrides = {
        let _guard = APPROVALS_LOCK
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        load_local_approvals(app_data_dir)?
    };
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
            };
            emit_mcp_audit(audit_logger, policy, &event)?;
        }
    }
    Ok(outcome.snapshot)
}

/// Calls a local MCP tool using `pool` with 2-stage inspection and metadata-only audit emission.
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
    let overrides = {
        let _guard = APPROVALS_LOCK
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        load_local_approvals(app_data_dir)?
    };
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
    };
    emit_mcp_audit(audit_logger, policy, &event)?;
    outcome.result
}

/// Updates a persisted per-tool approval tier, failing closed if enterprise policy forbids relaxing.
pub fn set_tool_approval_with_policy(
    app_data_dir: &Path,
    policy: &EnterprisePolicy,
    server_id: &str,
    tool_name: &str,
    raw_tier: &str,
) -> Result<McpApprovalSetResult, String> {
    let sid = validate_server_id(server_id)?;
    let tname = validate_tool_name(tool_name)?;
    let tier = McpApprovalTier::parse(raw_tier)
        .ok_or_else(|| "MCP 도구 승인 단계는 allow, ask, deny 중 하나여야 합니다.".to_string())?;

    let _guard = APPROVALS_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut overrides = load_local_approvals(app_data_dir)?;
    let approval_policy = policy.mcp_approval_policy(overrides.clone());
    let validated = approval_policy.validate_tier_change(&sid, &tname, tier)?;
    overrides.insert((sid.clone(), tname.clone()), validated);
    save_local_approvals_atomic(app_data_dir, &overrides)?;

    Ok(McpApprovalSetResult {
        ok: true,
        server_id: sid,
        tool_name: tname,
        tier: validated,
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
    list_tools_with_dependencies(
        runtime_pool(),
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
) -> Result<McpApprovalSetResult, String> {
    let policy = load_runtime_policy_fail_closed()?;
    set_tool_approval_with_policy(app_data_dir, &policy, server_id, tool_name, tier)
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
    use crate::audit_log::{verify_audit_chain, AuditLogConfig, AUDIT_ACTIVE_FILE};
    use crate::enterprise_policy::EnterpriseMcpPolicy;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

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
    fn approval_set_persists_and_fails_closed_under_enterprise_policy() {
        let dir = temp_dir("approval");
        let default_policy = EnterprisePolicy::default();
        let set_ok =
            set_tool_approval_with_policy(&dir, &default_policy, "0123456789ab", "lookup", "allow")
                .unwrap();
        assert!(set_ok.ok);
        assert_eq!(set_ok.tier, McpApprovalTier::Allow);
        let loaded = load_local_approvals(&dir).unwrap();
        assert_eq!(
            loaded.get(&("0123456789ab".to_string(), "lookup".to_string())),
            Some(&McpApprovalTier::Allow)
        );

        // Enterprise policy forbidding allow MUST reject relaxing to "allow".
        let strict_policy = EnterprisePolicy {
            mcp: EnterpriseMcpPolicy {
                forbid_allow: true,
                ..EnterpriseMcpPolicy::default()
            },
            ..EnterprisePolicy::default()
        };
        assert!(set_tool_approval_with_policy(
            &dir,
            &strict_policy,
            "0123456789ab",
            "other",
            "allow"
        )
        .is_err());
        // Setting to "deny" is still allowed under strict policy.
        assert_eq!(
            set_tool_approval_with_policy(&dir, &strict_policy, "0123456789ab", "other", "deny")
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
        let script = dir.join("fake-mcp.sh");
        fs::write(
            &script,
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
        )
        .unwrap();
        use std::os::unix::fs::PermissionsExt;
        let mut perms = fs::metadata(&script).unwrap().permissions();
        perms.set_mode(0o755);
        fs::set_permissions(&script, perms).unwrap();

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

        // 1. tools/list emits mcp_tools_list audit entry
        let snap =
            list_tools_with_dependencies(&pool, None, &app_data, &policy, false, Some(&logger))
                .unwrap();
        assert_eq!(snap.tools.len(), 1);
        let server_id = snap.tools[0].server_id.clone();

        // 2. Unapproved call is blocked & audited
        let blocked = call_tool_with_dependencies(
            &pool,
            None,
            &app_data,
            &policy,
            &server_id,
            "lookup",
            &json!({ "secretArg": "SUPER_SECRET_ARG_1234" }),
            Some(&logger),
        );
        assert!(blocked.is_err());

        // 3. Approve tool and invoke -> succeeds & audited
        set_tool_approval_with_policy(&app_data, &policy, &server_id, "lookup", "allow").unwrap();
        let ok = call_tool_with_dependencies(
            &pool,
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
}
