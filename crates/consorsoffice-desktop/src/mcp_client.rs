//! 코파일럿 로컬 MCP 클라이언트 셸 명령 (PD-557).
//!
//! 설정은 기존 MCP 등록과 같은 허용 경로(`app_mcp_profile`, `user_mcp_config`)에서만 읽으며 WebView는
//! 경로·명령·인자를 넘기지 않는다. 응답에는 서버 이름·해시 식별자·도구 스키마만 담는다.

use std::path::Path;

use consorsoffice_app::mcp::client::{
    call_local_mcp_tool, discover_local_mcp_tools, McpClientCallResult, McpClientSnapshot,
};
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use crate::mcp_register::{read_existing_config, resolve_target_path, McpTargetKind};
use crate::shell_caller::ShellCaller;
use crate::IpcError;

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct McpClientCallRequest {
    pub server_id: String,
    pub tool_name: String,
    #[serde(default)]
    pub arguments: Value,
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

fn documents_for_app(app: &AppHandle) -> Result<Vec<(String, Value)>, IpcError> {
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|_| IpcError::new("로컬 MCP 설정 폴더를 확인할 수 없습니다."))?;
    let config_root = app.path().config_dir().ok();
    Ok(collect_config_documents(config_root.as_deref(), &app_data))
}

#[tauri::command]
pub async fn get_mcp_client_status(
    _caller: ShellCaller,
    app: AppHandle,
) -> Result<McpClientSnapshot, IpcError> {
    let docs = documents_for_app(&app).unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || {
        let borrowed: Vec<(&str, &Value)> =
            docs.iter().map(|(id, doc)| (id.as_str(), doc)).collect();
        discover_local_mcp_tools(&borrowed)
    })
    .await
    .map_err(|_| IpcError::new("로컬 MCP 도구 목록을 확인하지 못했습니다."))
}

#[tauri::command]
pub async fn call_mcp_client_tool(
    _caller: ShellCaller,
    app: AppHandle,
    request: McpClientCallRequest,
) -> Result<McpClientCallResult, IpcError> {
    let docs = documents_for_app(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let borrowed: Vec<(&str, &Value)> =
            docs.iter().map(|(id, doc)| (id.as_str(), doc)).collect();
        let empty = json!({});
        let arguments = if request.arguments.is_null() {
            &empty
        } else {
            &request.arguments
        };
        call_local_mcp_tool(
            &borrowed,
            request.server_id.trim(),
            request.tool_name.trim(),
            arguments,
        )
    })
    .await
    .map_err(|_| IpcError::new("로컬 MCP 도구 호출이 중단되었습니다."))?
    .map_err(IpcError::new)
}

#[cfg(test)]
mod tests {
    use super::*;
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
}
