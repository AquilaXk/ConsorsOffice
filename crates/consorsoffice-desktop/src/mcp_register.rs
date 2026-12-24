//! One-click external MCP client registration for the embedded stdio server (PD-540).
//!
//! Security boundary:
//! - The WebView never passes or receives filesystem paths or executable commands.
//! - Target config locations are selected strictly by an allowlisted opaque `targetId`.
//! - Symlinks, oversized config files (> 512 KiB), and malformed JSON fail closed without writing.
//! - Existing unrelated keys and other `mcpServers` entries are preserved; writes use atomic
//!   sibling replacement (`write_document_bytes`).

use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use tauri::{AppHandle, Manager};

use crate::save_file::write_document_bytes;
use crate::sensitive_path::ensure_safe_symlink_target;
use crate::shell_caller::ShellCaller;
use crate::IpcError;

pub const MCP_SERVER_KEY: &str = "consorsoffice";
pub const MAX_MCP_CONFIG_BYTES: usize = 512 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum McpTargetKind {
    UserMcpConfig,
    AppMcpProfile,
}

impl McpTargetKind {
    pub fn parse(id: &str) -> Result<Self, String> {
        match id.trim() {
            "user_mcp_config" => Ok(Self::UserMcpConfig),
            "app_mcp_profile" => Ok(Self::AppMcpProfile),
            other => Err(format!("지원하지 않는 MCP 등록 대상입니다: {other}")),
        }
    }

    pub const fn id(self) -> &'static str {
        match self {
            Self::UserMcpConfig => "user_mcp_config",
            Self::AppMcpProfile => "app_mcp_profile",
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::UserMcpConfig => "사용자 표준 MCP 설정",
            Self::AppMcpProfile => "로컬 앱 MCP 프로필",
        }
    }

    pub const fn all() -> &'static [Self] {
        &[Self::UserMcpConfig, Self::AppMcpProfile]
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct McpRegisterRequest {
    pub target_id: String,
    pub action: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct McpTargetStatus {
    pub id: String,
    pub label: String,
    pub registered: bool,
    pub exists: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct McpRegistrationSnapshot {
    pub server_name: String,
    pub targets: Vec<McpTargetStatus>,
}

fn select_mcp_command(current_exe: Option<&Path>, sibling_exists: bool, exe_name: &str) -> String {
    if let Some(cur) = current_exe {
        if sibling_exists {
            if let Some(dir) = cur.parent() {
                if let Some(sibling) = dir.join(exe_name).to_str() {
                    return sibling.to_string();
                }
            }
        }
        if let Some(current) = cur.to_str() {
            return current.to_string();
        }
    }
    exe_name.to_string()
}

fn resolve_mcp_command() -> String {
    let exe_name = if cfg!(target_os = "windows") {
        "consorsoffice-app.exe"
    } else {
        "consorsoffice-app"
    };
    let current_exe = std::env::current_exe().ok();
    let sibling_exists = current_exe
        .as_deref()
        .and_then(Path::parent)
        .is_some_and(|dir| dir.join(exe_name).is_file());
    select_mcp_command(current_exe.as_deref(), sibling_exists, exe_name)
}

/// Runs the embedded MCP stdio server in-process when the shell binary is launched with `--mcp`.
///
/// Installer builds ship only the desktop executable, so one-click registration falls back to this
/// binary; handling `--mcp` here keeps the registered command runnable without a separate CLI.
pub fn run_mcp_cli_if_requested() -> Option<i32> {
    let args: Vec<String> = std::env::args_os()
        .skip(1)
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect();
    if args.first().map(String::as_str) != Some("--mcp") {
        return None;
    }
    let code = match consorsoffice_app::cli_args::parse_cli_args(&args) {
        Ok(consorsoffice_app::cli_args::CliCommand::Mcp(ref mcp_args)) => {
            match consorsoffice_app::mcp::run_mcp_stdio(mcp_args) {
                Ok(()) => 0,
                Err(err) => {
                    eprintln!("MCP server error: {err}");
                    1
                }
            }
        }
        Ok(_) => 2,
        Err(err) => {
            eprintln!("error: {err}");
            2
        }
    };
    Some(code)
}

pub(crate) fn resolve_target_path(
    kind: McpTargetKind,
    config_root: Option<&Path>,
    app_data_root: &Path,
) -> Result<PathBuf, String> {
    match kind {
        McpTargetKind::UserMcpConfig => {
            let base = config_root
                .ok_or_else(|| "사용자 설정 디렉터리를 확인할 수 없습니다.".to_string())?;
            Ok(base.join("mcp").join("servers.json"))
        }
        McpTargetKind::AppMcpProfile => Ok(app_data_root.join("mcp-servers.json")),
    }
}

fn reject_symlink_if_exists(path: &Path) -> Result<(), String> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return Err("심볼릭 링크로 연결된 설정 파일은 수정할 수 없습니다.".to_string());
            }
            if !meta.is_file() {
                return Err("대상 경로가 일반 파일이 아닙니다.".to_string());
            }
            ensure_safe_symlink_target(path).map_err(|err| {
                eprintln!("mcp register: config path check failed: {err}");
                "설정 파일 경로를 확인할 수 없습니다.".to_string()
            })?;
            Ok(())
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => {
            eprintln!("mcp register: config metadata failed: {err}");
            Err("설정 파일 상태를 확인할 수 없습니다.".to_string())
        }
    }
}

pub(crate) fn read_existing_config(path: &Path) -> Result<Option<Value>, String> {
    reject_symlink_if_exists(path)?;
    let file = match fs::File::open(path) {
        Ok(f) => f,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => {
            eprintln!("mcp register: config open failed: {err}");
            return Err("설정 파일을 열 수 없습니다.".to_string());
        }
    };
    let meta = file.metadata().map_err(|err| {
        eprintln!("mcp register: config metadata failed: {err}");
        "설정 파일 정보를 읽을 수 없습니다.".to_string()
    })?;
    if !meta.is_file() {
        return Err("대상 경로가 일반 파일이 아닙니다.".to_string());
    }
    if meta.len() > MAX_MCP_CONFIG_BYTES as u64 {
        return Err(format!(
            "기존 MCP 설정 파일이 허용 상한({} KiB)을 초과했습니다.",
            MAX_MCP_CONFIG_BYTES / 1024
        ));
    }
    let mut raw = Vec::with_capacity(meta.len() as usize);
    file.take((MAX_MCP_CONFIG_BYTES + 1) as u64)
        .read_to_end(&mut raw)
        .map_err(|err| {
            eprintln!("mcp register: config read failed: {err}");
            "설정 파일을 읽지 못했습니다.".to_string()
        })?;
    if raw.len() > MAX_MCP_CONFIG_BYTES {
        return Err(format!(
            "기존 MCP 설정 파일이 허용 상한({} KiB)을 초과했습니다.",
            MAX_MCP_CONFIG_BYTES / 1024
        ));
    }
    if raw.iter().all(u8::is_ascii_whitespace) {
        return Ok(Some(json!({})));
    }
    let parsed: Value = serde_json::from_slice(&raw).map_err(|err| {
        eprintln!("mcp register: config JSON parse failed: {err}");
        "기존 MCP 설정 JSON 형식이 올바르지 않습니다.".to_string()
    })?;
    if !parsed.is_object() {
        return Err("기존 MCP 설정 최상위는 JSON 객체여야 합니다.".to_string());
    }
    Ok(Some(parsed))
}

fn inspect_target_status(path: &Path, kind: McpTargetKind) -> McpTargetStatus {
    match read_existing_config(path) {
        Ok(Some(doc)) => {
            let registered = doc
                .get("mcpServers")
                .and_then(Value::as_object)
                .is_some_and(|servers| servers.contains_key(MCP_SERVER_KEY));
            McpTargetStatus {
                id: kind.id().to_string(),
                label: kind.label().to_string(),
                registered,
                exists: true,
            }
        }
        Ok(None) | Err(_) => McpTargetStatus {
            id: kind.id().to_string(),
            label: kind.label().to_string(),
            registered: false,
            exists: false,
        },
    }
}

pub fn apply_registration_at_path(
    path: &Path,
    action: &str,
    command: &str,
) -> Result<bool, String> {
    let register = match action.trim() {
        "register" => true,
        "unregister" => false,
        other => return Err(format!("지원하지 않는 MCP 등록 작업입니다: {other}")),
    };

    if let Some(parent) = path.parent() {
        if let Ok(meta) = fs::symlink_metadata(parent) {
            if meta.file_type().is_symlink() {
                return Err("심볼릭 링크 디렉터리에는 MCP 설정을 기록할 수 없습니다.".to_string());
            }
        }
    }

    let existing = read_existing_config(path)?;
    if !register && existing.is_none() {
        return Ok(false);
    }

    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|err| {
            eprintln!("mcp register: config directory create failed: {err}");
            "MCP 설정 폴더를 만들지 못했습니다.".to_string()
        })?;
        #[expect(
            clippy::disallowed_methods,
            reason = "internal ancestor symlink boundary audit via ensure_safe_symlink_target"
        )]
        let canon_parent = fs::canonicalize(parent).map_err(|err| {
            eprintln!("mcp register: config directory path failed: {err}");
            "MCP 설정 폴더를 확인할 수 없습니다.".to_string()
        })?;
        let file_name = path
            .file_name()
            .ok_or_else(|| "MCP 설정 파일 이름이 비어 있습니다.".to_string())?;
        ensure_safe_symlink_target(&canon_parent.join(file_name)).map_err(|err| {
            eprintln!("mcp register: config path check failed: {err}");
            "MCP 설정 경로를 확인할 수 없습니다.".to_string()
        })?;
    }

    let mut root_val = existing.unwrap_or_else(|| json!({}));
    let root_obj = root_val
        .as_object_mut()
        .ok_or_else(|| "MCP 설정 최상위는 JSON 객체여야 합니다.".to_string())?;

    let servers_val = root_obj
        .entry("mcpServers".to_string())
        .or_insert_with(|| Value::Object(Map::new()));
    let servers = servers_val
        .as_object_mut()
        .ok_or_else(|| "기존 설정의 'mcpServers' 항목이 객체가 아닙니다.".to_string())?;

    if register {
        servers.insert(
            MCP_SERVER_KEY.to_string(),
            json!({
                "command": command,
                "args": ["--mcp"]
            }),
        );
    } else {
        servers.remove(MCP_SERVER_KEY);
    }

    let serialized = serde_json::to_vec_pretty(&root_val).map_err(|err| {
        eprintln!("mcp register: config JSON write failed: {err}");
        "MCP 설정을 저장하지 못했습니다.".to_string()
    })?;
    if serialized.len() > MAX_MCP_CONFIG_BYTES {
        return Err("MCP 설정 파일 크기가 허용 상한을 초과했습니다.".to_string());
    }
    write_document_bytes(path, &serialized)
        .map_err(|err| format!("MCP 설정 파일을 저장하지 못했습니다: {err}"))?;
    Ok(register)
}

fn collect_status(config_root: Option<&Path>, app_data_root: &Path) -> McpRegistrationSnapshot {
    let targets = McpTargetKind::all()
        .iter()
        .map(
            |&kind| match resolve_target_path(kind, config_root, app_data_root) {
                Ok(path) => inspect_target_status(&path, kind),
                Err(_) => McpTargetStatus {
                    id: kind.id().to_string(),
                    label: kind.label().to_string(),
                    registered: false,
                    exists: false,
                },
            },
        )
        .collect();
    McpRegistrationSnapshot {
        server_name: MCP_SERVER_KEY.to_string(),
        targets,
    }
}

#[tauri::command]
pub async fn get_mcp_registration_status(
    _caller: ShellCaller,
    app: AppHandle,
) -> Result<McpRegistrationSnapshot, IpcError> {
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|_| IpcError::new("앱 데이터 폴더를 확인할 수 없습니다."))?;
    let config_root = app.path().config_dir().ok();
    tauri::async_runtime::spawn_blocking(move || collect_status(config_root.as_deref(), &app_data))
        .await
        .map_err(|_| IpcError::new("MCP 등록 상태를 확인하지 못했습니다."))
}

#[tauri::command]
pub async fn register_mcp_server(
    _caller: ShellCaller,
    app: AppHandle,
    request: McpRegisterRequest,
) -> Result<McpRegistrationSnapshot, IpcError> {
    let kind = McpTargetKind::parse(&request.target_id).map_err(IpcError::new)?;
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|_| IpcError::new("앱 데이터 폴더를 확인할 수 없습니다."))?;
    let config_root = app.path().config_dir().ok();
    let action = request.action;
    tauri::async_runtime::spawn_blocking(move || {
        let target_path = resolve_target_path(kind, config_root.as_deref(), &app_data)?;
        let command = resolve_mcp_command();
        apply_registration_at_path(&target_path, &action, &command)?;
        Ok::<McpRegistrationSnapshot, String>(collect_status(config_root.as_deref(), &app_data))
    })
    .await
    .map_err(|_| IpcError::new("MCP 서버 등록 작업이 중단되었습니다."))?
    .map_err(IpcError::new)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "consorsoffice-mcp-reg-{tag}-{}-{nanos}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn register_preserves_existing_servers_and_unregisters_cleanly() {
        let dir = temp_dir("roundtrip");
        let cfg = dir.join("servers.json");
        fs::write(
            &cfg,
            r#"{"mcpServers":{"other":{"command":"other-bin","args":[]}},"extraKey":true}"#,
        )
        .unwrap();

        assert!(apply_registration_at_path(&cfg, "register", "/opt/consorsoffice-app").unwrap());
        let saved: Value = serde_json::from_slice(&fs::read(&cfg).unwrap()).unwrap();
        assert_eq!(saved["extraKey"], json!(true));
        assert_eq!(saved["mcpServers"]["other"]["command"], json!("other-bin"));
        assert_eq!(
            saved["mcpServers"][MCP_SERVER_KEY]["command"],
            json!("/opt/consorsoffice-app")
        );
        assert_eq!(
            saved["mcpServers"][MCP_SERVER_KEY]["args"],
            json!(["--mcp"])
        );

        assert!(!apply_registration_at_path(&cfg, "unregister", "/opt/consorsoffice-app").unwrap());
        let after: Value = serde_json::from_slice(&fs::read(&cfg).unwrap()).unwrap();
        assert!(after["mcpServers"].get(MCP_SERVER_KEY).is_none());
        assert_eq!(after["mcpServers"]["other"]["command"], json!("other-bin"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_unknown_target_invalid_action_and_malformed_json() {
        assert!(McpTargetKind::parse("arbitrary/../../path").is_err());

        let dir = temp_dir("invalid");
        let cfg = dir.join("broken.json");
        fs::write(&cfg, "{not valid json").unwrap();
        assert!(apply_registration_at_path(&cfg, "register", "consorsoffice-app").is_err());
        assert!(apply_registration_at_path(&cfg, "delete-all", "consorsoffice-app").is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn refuses_symlink_config_file() {
        use std::os::unix::fs::symlink;
        let dir = temp_dir("symlink");
        let real = dir.join("real.json");
        let link = dir.join("servers.json");
        fs::write(&real, "{}").unwrap();
        symlink(&real, &link).unwrap();
        let err = apply_registration_at_path(&link, "register", "consorsoffice-app").unwrap_err();
        assert!(err.contains("심볼릭 링크"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn unregister_on_missing_config_is_noop_without_creating_files() {
        let dir = temp_dir("missing-unreg");
        let nested_parent = dir.join("not-created-yet");
        let cfg = nested_parent.join("servers.json");
        assert!(!apply_registration_at_path(&cfg, "unregister", "consorsoffice-app").unwrap());
        assert!(!nested_parent.exists());
        assert!(!cfg.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn mcp_command_prefers_cli_sibling_and_falls_back_to_current_binary() {
        let current = Path::new("/opt/app").join("ConsorsOffice");
        let sibling = Path::new("/opt/app").join("consorsoffice-app");
        assert_eq!(
            select_mcp_command(Some(&current), true, "consorsoffice-app"),
            sibling.to_string_lossy().into_owned()
        );
        assert_eq!(
            select_mcp_command(Some(&current), false, "consorsoffice-app"),
            current.to_string_lossy().into_owned()
        );
        assert_eq!(
            select_mcp_command(None, false, "consorsoffice-app"),
            "consorsoffice-app"
        );
    }

    #[cfg(unix)]
    #[test]
    fn refuses_symlink_parent_directory() {
        use std::os::unix::fs::symlink;
        let dir = temp_dir("symlink-parent");
        let real_dir = dir.join("real");
        let link_dir = dir.join("mcp");
        fs::create_dir_all(&real_dir).unwrap();
        symlink(&real_dir, &link_dir).unwrap();
        let cfg = link_dir.join("servers.json");
        let err = apply_registration_at_path(&cfg, "register", "consorsoffice-app").unwrap_err();
        assert!(err.contains("심볼릭 링크"));
        let _ = fs::remove_dir_all(&dir);
    }
}
