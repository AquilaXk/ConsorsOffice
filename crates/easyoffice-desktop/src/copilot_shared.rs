//! 창 간 코파일럿 공유 상태(프로세스 RAM 전용 API 키·발견 모델) 및 비비밀 설정 영속화(PD-495).
//!
//! 보안·설계 불변식 (`PD-253` 무디스크 키 유지):
//! - API 키(`keysByProvider`, `keyUrlsByProvider`)와 실시간 모델 목록(`discoveredByProvider`)은
//!   프로세스 전역 `Mutex` RAM에만 보관하며 디스크·로그·DOM·웹 스토리지에 절대 기록하지 않는다.
//! - `<app_data_dir>/copilot-prefs.json`에는 비비밀 설정(`activeProvider`, `activeModel`,
//!   `reasoningEffort`, `urlsByProvider`, `modelsByProvider`, `fastModelsByProvider`)만
//!   원자적 형제 임시 파일 교체(`write_document_bytes`)로 저장한다.
//! - `CopilotPrefsDisk`에는 `apiKey` 필드를 두지 않으며 `deny_unknown_fields`·심볼릭 링크 거부·
//!   경로 순회 거부·바이트/개수 상한 검증으로 비정상 입력을 Fail-Closed로 거부한다.

use crate::save_file::write_document_bytes;
use crate::sensitive_path::ensure_safe_symlink_target;
use crate::shell_caller::ShellCaller;
use crate::IpcError;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, OnceLock, PoisonError};
use tauri::{AppHandle, Manager};

pub const PREFS_FILE_NAME: &str = "copilot-prefs.json";
pub const MAX_PREFS_FILE_BYTES: usize = 64 * 1024;
pub const MAX_SHARED_PROVIDERS: usize = 16;
pub const MAX_PROVIDER_KIND_BYTES: usize = 64;
pub const MAX_REASONING_EFFORT_BYTES: usize = 32;
pub const MAX_ENDPOINT_URL_BYTES: usize = 2_048;
pub const MAX_MODEL_ID_BYTES: usize = 256;
pub const MAX_MODEL_NAME_BYTES: usize = 256;
pub const MAX_DISCOVERED_MODELS_PER_PROVIDER: usize = 200;
pub const MAX_API_KEY_BYTES: usize = 4_096;

static SHARED_STORE: OnceLock<CopilotSharedStore> = OnceLock::new();

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
pub struct CopilotPrefsDisk {
    pub active_provider: String,
    pub active_model: String,
    pub reasoning_effort: String,
    pub urls_by_provider: BTreeMap<String, String>,
    pub models_by_provider: BTreeMap<String, String>,
    pub fast_models_by_provider: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
pub struct SharedDiscoveredModel {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub context_window: Option<u64>,
    pub supports_reasoning: bool,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
pub struct CopilotSharedInput {
    pub active_provider: String,
    pub active_model: String,
    pub reasoning_effort: String,
    pub urls_by_provider: BTreeMap<String, String>,
    pub models_by_provider: BTreeMap<String, String>,
    pub fast_models_by_provider: BTreeMap<String, String>,
    pub keys_by_provider: Option<BTreeMap<String, String>>,
    pub key_urls_by_provider: Option<BTreeMap<String, String>>,
    pub discovered_by_provider: Option<BTreeMap<String, Vec<SharedDiscoveredModel>>>,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CopilotSharedSnapshot {
    pub active_provider: String,
    pub active_model: String,
    pub reasoning_effort: String,
    pub urls_by_provider: BTreeMap<String, String>,
    pub models_by_provider: BTreeMap<String, String>,
    pub fast_models_by_provider: BTreeMap<String, String>,
    pub keys_by_provider: BTreeMap<String, String>,
    pub key_urls_by_provider: BTreeMap<String, String>,
    pub discovered_by_provider: BTreeMap<String, Vec<SharedDiscoveredModel>>,
    pub version: u64,
}

#[derive(Default)]
struct CopilotSharedState {
    disk_loaded: bool,
    prefs: CopilotPrefsDisk,
    keys_by_provider: BTreeMap<String, String>,
    key_urls_by_provider: BTreeMap<String, String>,
    discovered_by_provider: BTreeMap<String, Vec<SharedDiscoveredModel>>,
    version: u64,
}

impl CopilotSharedState {
    fn snapshot(&self) -> CopilotSharedSnapshot {
        CopilotSharedSnapshot {
            active_provider: self.prefs.active_provider.clone(),
            active_model: self.prefs.active_model.clone(),
            reasoning_effort: self.prefs.reasoning_effort.clone(),
            urls_by_provider: self.prefs.urls_by_provider.clone(),
            models_by_provider: self.prefs.models_by_provider.clone(),
            fast_models_by_provider: self.prefs.fast_models_by_provider.clone(),
            keys_by_provider: self.keys_by_provider.clone(),
            key_urls_by_provider: self.key_urls_by_provider.clone(),
            discovered_by_provider: self.discovered_by_provider.clone(),
            version: self.version,
        }
    }
}

#[derive(Default)]
pub struct CopilotSharedStore {
    inner: Mutex<CopilotSharedState>,
}

fn validate_provider_id(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > MAX_PROVIDER_KIND_BYTES
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
    {
        return Err("코파일럿 공급자 식별자가 올바르지 않습니다.".to_string());
    }
    Ok(trimmed.to_string())
}

fn validate_optional_provider_id(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    validate_provider_id(trimmed)
}

fn validate_reasoning_effort(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.len() > MAX_REASONING_EFFORT_BYTES
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
    {
        return Err("추론 강도 설정값이 올바르지 않습니다.".to_string());
    }
    Ok(trimmed.to_string())
}

fn validate_text_field(raw: &str, max_bytes: usize, label: &str) -> Result<String, String> {
    if raw.chars().any(char::is_control) {
        return Err(format!("{label}에 허용되지 않는 제어 문자가 있습니다."));
    }
    let trimmed = raw.trim();
    if trimmed.len() > max_bytes {
        return Err(format!(
            "{label} 크기가 허용 상한({max_bytes} B)을 초과했습니다."
        ));
    }
    Ok(trimmed.to_string())
}

fn validate_endpoint_url(raw: &str) -> Result<String, String> {
    let url = validate_text_field(raw, MAX_ENDPOINT_URL_BYTES, "엔드포인트 URL")?;
    if !url.is_empty() && !url.starts_with("http://") && !url.starts_with("https://") {
        return Err("엔드포인트 URL은 http:// 또는 https://로 시작해야 합니다.".to_string());
    }
    Ok(url)
}

fn validate_api_key(raw: &str) -> Result<String, String> {
    if raw.chars().any(char::is_control) {
        return Err("API 키에 허용되지 않는 제어 문자가 있습니다.".to_string());
    }
    let trimmed = raw.trim();
    if trimmed.len() > MAX_API_KEY_BYTES {
        return Err(format!(
            "API 키 크기가 허용 상한({MAX_API_KEY_BYTES} B)을 초과했습니다."
        ));
    }
    Ok(trimmed.to_string())
}

fn validate_provider_map<F>(
    raw: &BTreeMap<String, String>,
    mut check_val: F,
) -> Result<BTreeMap<String, String>, String>
where
    F: FnMut(&str) -> Result<String, String>,
{
    if raw.len() > MAX_SHARED_PROVIDERS {
        return Err(format!(
            "공급자 항목 수가 허용 상한({MAX_SHARED_PROVIDERS}개)을 초과했습니다."
        ));
    }
    let mut clean = BTreeMap::new();
    for (k, v) in raw {
        let provider = validate_provider_id(k)?;
        let normalized = check_val(v)?;
        if !normalized.is_empty() {
            clean.insert(provider, normalized);
        }
    }
    Ok(clean)
}

fn validate_discovered_models(
    raw: &BTreeMap<String, Vec<SharedDiscoveredModel>>,
) -> Result<BTreeMap<String, Vec<SharedDiscoveredModel>>, String> {
    if raw.len() > MAX_SHARED_PROVIDERS {
        return Err(format!(
            "공급자 항목 수가 허용 상한({MAX_SHARED_PROVIDERS}개)을 초과했습니다."
        ));
    }
    let mut clean = BTreeMap::new();
    for (k, models) in raw {
        let provider = validate_provider_id(k)?;
        if models.len() > MAX_DISCOVERED_MODELS_PER_PROVIDER {
            return Err(format!(
                "발견 모델 수가 허용 상한({MAX_DISCOVERED_MODELS_PER_PROVIDER}개)을 초과했습니다."
            ));
        }
        let mut items = Vec::with_capacity(models.len());
        for m in models {
            let id = validate_text_field(&m.id, MAX_MODEL_ID_BYTES, "모델 ID")?;
            if id.is_empty() {
                return Err("발견 모델 ID는 비어 있을 수 없습니다.".to_string());
            }
            let raw_name = if m.name.trim().is_empty() {
                &id
            } else {
                &m.name
            };
            let name = validate_text_field(raw_name, MAX_MODEL_NAME_BYTES, "모델 표시 이름")?;
            items.push(SharedDiscoveredModel {
                id,
                name,
                context_window: m.context_window.filter(|&w| w > 0),
                supports_reasoning: m.supports_reasoning,
            });
        }
        if !items.is_empty() {
            clean.insert(provider, items);
        }
    }
    Ok(clean)
}

impl CopilotPrefsDisk {
    pub fn validate_and_normalize(&self) -> Result<Self, String> {
        let active_provider = validate_optional_provider_id(&self.active_provider)?;
        let active_model =
            validate_text_field(&self.active_model, MAX_MODEL_ID_BYTES, "선택 모델")?;
        let reasoning_effort = validate_reasoning_effort(&self.reasoning_effort)?;
        let urls_by_provider =
            validate_provider_map(&self.urls_by_provider, validate_endpoint_url)?;
        let models_by_provider = validate_provider_map(&self.models_by_provider, |v| {
            validate_text_field(v, MAX_MODEL_ID_BYTES, "공급자 모델")
        })?;
        let fast_models_by_provider = validate_provider_map(&self.fast_models_by_provider, |v| {
            validate_text_field(v, MAX_MODEL_ID_BYTES, "고속 모델")
        })?;
        Ok(Self {
            active_provider,
            active_model,
            reasoning_effort,
            urls_by_provider,
            models_by_provider,
            fast_models_by_provider,
        })
    }
}

pub fn parse_prefs_disk_bytes(bytes: &[u8]) -> Result<CopilotPrefsDisk, String> {
    if bytes.len() > MAX_PREFS_FILE_BYTES {
        return Err(format!(
            "코파일럿 설정 파일 크기가 허용 상한({MAX_PREFS_FILE_BYTES} B)을 초과했습니다."
        ));
    }
    let parsed: CopilotPrefsDisk = serde_json::from_slice(bytes).map_err(|_| {
        "코파일럿 설정 JSON 형식이 올바르지 않거나 허용되지 않은 필드가 있습니다.".to_string()
    })?;
    parsed.validate_and_normalize()
}

fn validate_safe_base_dir(base_data_dir: &Path) -> Result<(), String> {
    if base_data_dir
        .components()
        .any(|c| matches!(c, Component::ParentDir))
    {
        return Err("허용되지 않는 상위 경로 참조가 포함되어 있습니다.".to_string());
    }
    refuse_symlink(base_data_dir)?;
    ensure_safe_symlink_target(base_data_dir)
        .map_err(|_| "접근할 수 없는 설정 경로입니다.".to_string())?;
    Ok(())
}

fn refuse_symlink(target: &Path) -> Result<(), String> {
    if let Ok(meta) = fs::symlink_metadata(target) {
        if meta.file_type().is_symlink() {
            return Err("코파일럿 설정 경로에 심볼릭 링크는 허용되지 않습니다.".to_string());
        }
    }
    Ok(())
}

pub fn load_prefs_strict_at_dir(base_data_dir: &Path) -> Result<CopilotPrefsDisk, String> {
    validate_safe_base_dir(base_data_dir)?;
    let path = base_data_dir.join(PREFS_FILE_NAME);
    refuse_symlink(&path)?;
    let meta = match fs::symlink_metadata(&path) {
        Ok(meta) => meta,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Ok(CopilotPrefsDisk::default());
        }
        Err(_) => return Err("코파일럿 설정 파일 메타데이터를 읽지 못했습니다.".to_string()),
    };
    if meta.file_type().is_symlink() {
        return Err("코파일럿 설정 파일에 심볼릭 링크는 허용되지 않습니다.".to_string());
    }
    if !meta.is_file() {
        return Err("코파일럿 설정 파일이 일반 파일이 아닙니다.".to_string());
    }
    if meta.len() > MAX_PREFS_FILE_BYTES as u64 {
        return Err(format!(
            "코파일럿 설정 파일 크기가 허용 상한({MAX_PREFS_FILE_BYTES} B)을 초과했습니다."
        ));
    }
    let file =
        fs::File::open(&path).map_err(|_| "코파일럿 설정 파일을 열지 못했습니다.".to_string())?;
    let mut limited = file.take((MAX_PREFS_FILE_BYTES + 1) as u64);
    let mut bytes = Vec::with_capacity((meta.len() as usize).min(MAX_PREFS_FILE_BYTES));
    limited
        .read_to_end(&mut bytes)
        .map_err(|_| "코파일럿 설정 파일을 읽지 못했습니다.".to_string())?;
    parse_prefs_disk_bytes(&bytes)
}

fn save_prefs_atomic_at_dir(base_data_dir: &Path, prefs: &CopilotPrefsDisk) -> Result<(), String> {
    validate_safe_base_dir(base_data_dir)?;
    if !base_data_dir.exists() {
        fs::create_dir_all(base_data_dir)
            .map_err(|_| "코파일럿 설정 폴더를 만들지 못했습니다.".to_string())?;
    }
    validate_safe_base_dir(base_data_dir)?;
    let path = base_data_dir.join(PREFS_FILE_NAME);
    refuse_symlink(&path)?;
    let encoded = serde_json::to_vec(prefs)
        .map_err(|_| "코파일럿 설정을 직렬화하지 못했습니다.".to_string())?;
    if encoded.len() > MAX_PREFS_FILE_BYTES {
        return Err(format!(
            "코파일럿 설정 파일 크기가 허용 상한({MAX_PREFS_FILE_BYTES} B)을 초과했습니다."
        ));
    }
    write_document_bytes(&path, &encoded)
        .map_err(|_| "코파일럿 설정 파일을 저장하지 못했습니다.".to_string())?;
    Ok(())
}

impl CopilotSharedStore {
    pub fn get_at_dir(&self, base_data_dir: &Path) -> Result<CopilotSharedSnapshot, String> {
        validate_safe_base_dir(base_data_dir)?;
        let prefs_path = base_data_dir.join(PREFS_FILE_NAME);
        refuse_symlink(&prefs_path)?;

        let mut guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        if !guard.disk_loaded {
            match load_prefs_strict_at_dir(base_data_dir) {
                Ok(prefs) => {
                    guard.prefs = prefs;
                }
                Err(_) => {
                    // Fail-Closed: symlink/traversal checks above already fail; corrupted or secret-injected JSON yields clean empty defaults.
                    eprintln!("copilot-prefs: ignoring invalid disk prefs");
                    guard.prefs = CopilotPrefsDisk::default();
                }
            }
            guard.disk_loaded = true;
        }
        Ok(guard.snapshot())
    }

    pub fn set_at_dir(
        &self,
        base_data_dir: &Path,
        input: &CopilotSharedInput,
    ) -> Result<CopilotSharedSnapshot, String> {
        let next_prefs = CopilotPrefsDisk {
            active_provider: input.active_provider.clone(),
            active_model: input.active_model.clone(),
            reasoning_effort: input.reasoning_effort.clone(),
            urls_by_provider: input.urls_by_provider.clone(),
            models_by_provider: input.models_by_provider.clone(),
            fast_models_by_provider: input.fast_models_by_provider.clone(),
        }
        .validate_and_normalize()?;

        let next_keys = match input.keys_by_provider.as_ref() {
            Some(map) => Some(validate_provider_map(map, validate_api_key)?),
            None => None,
        };
        let next_key_urls = match input.key_urls_by_provider.as_ref() {
            Some(map) => Some(validate_provider_map(map, validate_endpoint_url)?),
            None => None,
        };
        let next_discovered = match input.discovered_by_provider.as_ref() {
            Some(map) => Some(validate_discovered_models(map)?),
            None => None,
        };

        let mut guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        let state = &mut *guard;
        save_prefs_atomic_at_dir(base_data_dir, &next_prefs)?;
        state.prefs = next_prefs;
        state.disk_loaded = true;

        if let Some(keys) = next_keys {
            state.keys_by_provider = keys;
            // Keep key URL bindings strictly aligned with active keys in RAM.
            let keys_ref = &state.keys_by_provider;
            state
                .key_urls_by_provider
                .retain(|prov, _| keys_ref.contains_key(prov));
        }
        if let Some(mut key_urls) = next_key_urls {
            let keys_ref = &state.keys_by_provider;
            key_urls.retain(|prov, _| keys_ref.contains_key(prov));
            state.key_urls_by_provider = key_urls;
        }
        if let Some(discovered) = next_discovered {
            state.discovered_by_provider = discovered;
        }
        state.version = state.version.saturating_add(1);
        Ok(state.snapshot())
    }
}

fn shared_store() -> &'static CopilotSharedStore {
    SHARED_STORE.get_or_init(CopilotSharedStore::default)
}

fn app_data_root(app: &AppHandle) -> Result<PathBuf, IpcError> {
    app.path()
        .app_data_dir()
        .map_err(|_| IpcError::new("앱 데이터 폴더를 확인할 수 없습니다."))
}

#[tauri::command]
pub async fn get_copilot_shared_state(
    _caller: ShellCaller,
    app: AppHandle,
) -> Result<CopilotSharedSnapshot, IpcError> {
    let root = app_data_root(&app)?;
    tauri::async_runtime::spawn_blocking(move || shared_store().get_at_dir(&root))
        .await
        .map_err(|_| IpcError::new("코파일럿 공유 상태를 불러오지 못했습니다."))?
        .map_err(IpcError::new)
}

#[tauri::command]
pub async fn set_copilot_shared_state(
    _caller: ShellCaller,
    app: AppHandle,
    state: CopilotSharedInput,
) -> Result<CopilotSharedSnapshot, IpcError> {
    let root = app_data_root(&app)?;
    tauri::async_runtime::spawn_blocking(move || shared_store().set_at_dir(&root, &state))
        .await
        .map_err(|_| IpcError::new("코파일럿 공유 상태를 저장하지 못했습니다."))?
        .map_err(IpcError::new)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TEST_SEQ: AtomicU64 = AtomicU64::new(1);

    struct TempDirGuard(PathBuf);

    impl TempDirGuard {
        fn new(tag: &str) -> Self {
            let n = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
            let dir = std::env::temp_dir().join(format!(
                "eo-copilot-shared-{tag}-{}-{n}",
                std::process::id()
            ));
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }

    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn non_secret_prefs_persist_atomically_while_keys_and_models_stay_in_ram_only() {
        let dir = TempDirGuard::new("roundtrip");
        let store_win_a = CopilotSharedStore::default();

        let mut urls = BTreeMap::new();
        urls.insert(
            "openai".to_string(),
            "https://api.openai.com/v1".to_string(),
        );
        let mut models = BTreeMap::new();
        models.insert("openai".to_string(), "gpt-4o".to_string());
        let mut fast = BTreeMap::new();
        fast.insert("openai".to_string(), "gpt-4o-mini".to_string());
        let mut keys = BTreeMap::new();
        keys.insert("openai".to_string(), "sk-live-secret-999".to_string());
        let mut key_urls = BTreeMap::new();
        key_urls.insert(
            "openai".to_string(),
            "https://api.openai.com/v1".to_string(),
        );
        let mut discovered = BTreeMap::new();
        discovered.insert(
            "openai".to_string(),
            vec![SharedDiscoveredModel {
                id: "gpt-4o".to_string(),
                name: "GPT-4o".to_string(),
                context_window: Some(128_000),
                supports_reasoning: false,
            }],
        );

        let saved = store_win_a
            .set_at_dir(
                &dir.0,
                &CopilotSharedInput {
                    active_provider: "openai".to_string(),
                    active_model: "gpt-4o".to_string(),
                    reasoning_effort: "high".to_string(),
                    urls_by_provider: urls,
                    models_by_provider: models,
                    fast_models_by_provider: fast,
                    keys_by_provider: Some(keys),
                    key_urls_by_provider: Some(key_urls),
                    discovered_by_provider: Some(discovered),
                },
            )
            .unwrap();
        assert_eq!(saved.version, 1);
        assert_eq!(
            saved.keys_by_provider.get("openai").map(String::as_str),
            Some("sk-live-secret-999")
        );

        // Same store instance (Window B in same process) receives keys, URL bindings, and discovered models immediately.
        let win_b = store_win_a.get_at_dir(&dir.0).unwrap();
        assert_eq!(
            win_b.keys_by_provider.get("openai").map(String::as_str),
            Some("sk-live-secret-999")
        );
        assert_eq!(
            win_b.key_urls_by_provider.get("openai").map(String::as_str),
            Some("https://api.openai.com/v1")
        );
        assert_eq!(win_b.discovered_by_provider["openai"][0].id, "gpt-4o");

        // On-disk JSON must NEVER contain apiKey / keysByProvider / secret value / discoveredByProvider.
        let disk_raw = fs::read_to_string(dir.0.join(PREFS_FILE_NAME)).unwrap();
        assert!(!disk_raw.contains("sk-live-secret-999"), "{disk_raw}");
        assert!(!disk_raw.contains("apiKey"), "{disk_raw}");
        assert!(!disk_raw.contains("keysByProvider"), "{disk_raw}");
        assert!(!disk_raw.contains("discoveredByProvider"), "{disk_raw}");

        // Simulated process restart: prefs return from disk, RAM keys and discovered cache are gone.
        let restarted = CopilotSharedStore::default();
        let after_restart = restarted.get_at_dir(&dir.0).unwrap();
        assert_eq!(after_restart.active_provider, "openai");
        assert_eq!(after_restart.active_model, "gpt-4o");
        assert_eq!(after_restart.reasoning_effort, "high");
        assert_eq!(
            after_restart
                .fast_models_by_provider
                .get("openai")
                .map(String::as_str),
            Some("gpt-4o-mini")
        );
        assert!(after_restart.keys_by_provider.is_empty());
        assert!(after_restart.key_urls_by_provider.is_empty());
        assert!(after_restart.discovered_by_provider.is_empty());

        // Deleting API key cleans up both keys_by_provider and key_urls_by_provider in RAM.
        let cleared = store_win_a
            .set_at_dir(
                &dir.0,
                &CopilotSharedInput {
                    active_provider: "openai".to_string(),
                    active_model: "gpt-4o".to_string(),
                    reasoning_effort: "high".to_string(),
                    keys_by_provider: Some(BTreeMap::new()),
                    ..CopilotSharedInput::default()
                },
            )
            .unwrap();
        assert!(cleared.keys_by_provider.is_empty());
        assert!(cleared.key_urls_by_provider.is_empty());
    }

    #[test]
    fn hostile_inputs_unknown_secret_fields_oversize_traversal_and_symlinks_fail_closed() {
        let dir = TempDirGuard::new("hostile");
        let store = CopilotSharedStore::default();

        // 1. Secret field injected on disk -> fail-closed parse & ignored on load.
        let injected = r#"{"activeProvider":"openai","apiKey":"sk-injected"}"#;
        assert!(parse_prefs_disk_bytes(injected.as_bytes()).is_err());
        fs::write(dir.0.join(PREFS_FILE_NAME), injected).unwrap();
        assert!(load_prefs_strict_at_dir(&dir.0).is_err());
        let loaded = store.get_at_dir(&dir.0).unwrap();
        assert_eq!(loaded.active_provider, "");
        assert!(loaded.keys_by_provider.is_empty());

        // 2. Corrupt JSON & oversized (>64 KiB) disk file refused.
        assert!(parse_prefs_disk_bytes(b"{not-json").is_err());
        let oversized = vec![b' '; MAX_PREFS_FILE_BYTES + 1];
        assert!(parse_prefs_disk_bytes(&oversized).is_err());
        fs::write(dir.0.join(PREFS_FILE_NAME), oversized).unwrap();
        assert!(load_prefs_strict_at_dir(&dir.0).is_err());

        // 3. Path traversal refused.
        let traversal = dir.0.join("sub").join("..").join("sub");
        assert!(store.get_at_dir(&traversal).is_err());

        // 4. Unknown fields in IPC input rejected by serde deny_unknown_fields.
        assert!(serde_json::from_str::<CopilotSharedInput>(r#"{"unknownSecret":"x"}"#).is_err());

        // 5. Bounds: >16 providers, >2048 B URL, >256 B model, >200 models, >4096 B key (no secret leak in err).
        let mut too_many_urls = BTreeMap::new();
        for i in 0..=MAX_SHARED_PROVIDERS {
            too_many_urls.insert(format!("p{i}"), "https://example.com".to_string());
        }
        assert!(store
            .set_at_dir(
                &dir.0,
                &CopilotSharedInput {
                    urls_by_provider: too_many_urls,
                    ..CopilotSharedInput::default()
                },
            )
            .is_err());

        let mut long_url = BTreeMap::new();
        long_url.insert(
            "openai".to_string(),
            format!("https://example.com/{}", "a".repeat(MAX_ENDPOINT_URL_BYTES)),
        );
        assert!(store
            .set_at_dir(
                &dir.0,
                &CopilotSharedInput {
                    urls_by_provider: long_url,
                    ..CopilotSharedInput::default()
                },
            )
            .is_err());

        let mut too_many_models = BTreeMap::new();
        too_many_models.insert(
            "openai".to_string(),
            (0..=MAX_DISCOVERED_MODELS_PER_PROVIDER)
                .map(|i| SharedDiscoveredModel {
                    id: format!("m-{i}"),
                    name: format!("Model {i}"),
                    context_window: None,
                    supports_reasoning: false,
                })
                .collect(),
        );
        assert!(store
            .set_at_dir(
                &dir.0,
                &CopilotSharedInput {
                    discovered_by_provider: Some(too_many_models),
                    ..CopilotSharedInput::default()
                },
            )
            .is_err());

        let mut long_key = BTreeMap::new();
        let secret_marker = format!("sk-secret-value-{}", "x".repeat(MAX_API_KEY_BYTES));
        long_key.insert("openai".to_string(), secret_marker);
        let key_err = store
            .set_at_dir(
                &dir.0,
                &CopilotSharedInput {
                    keys_by_provider: Some(long_key),
                    ..CopilotSharedInput::default()
                },
            )
            .unwrap_err();
        assert!(!key_err.contains("sk-secret-value"), "{key_err}");

        let mut long_model = BTreeMap::new();
        long_model.insert("openai".to_string(), "m".repeat(MAX_MODEL_ID_BYTES + 1));
        assert!(store
            .set_at_dir(
                &dir.0,
                &CopilotSharedInput {
                    models_by_provider: long_model,
                    ..CopilotSharedInput::default()
                },
            )
            .is_err());

        // 6. Symlink prefs file refused fail-closed.
        #[cfg(unix)]
        {
            let target = dir.0.join("real.json");
            fs::write(&target, "{}").unwrap();
            let link_dir = TempDirGuard::new("symlink");
            let link_path = link_dir.0.join(PREFS_FILE_NAME);
            std::os::unix::fs::symlink(&target, &link_path).unwrap();
            assert!(load_prefs_strict_at_dir(&link_dir.0).is_err());
            assert!(store.get_at_dir(&link_dir.0).is_err());
            assert!(store
                .set_at_dir(&link_dir.0, &CopilotSharedInput::default())
                .is_err());
        }
    }
}
