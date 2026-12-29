//! 창 간 코파일럿 공유 상태(프로세스 RAM API 키·발견 모델) 및 비비밀 설정 영속화(PD-253, PD-495, PD-498).
//!
//! 보안·설계 불변식 (`PD-253` 디스크 키 금지, `PD-498` OS 키체인 opt-in):
//! - API 키(`keysByProvider`, `keyUrlsByProvider`)와 실시간 모델 목록(`discoveredByProvider`)은
//!   프로세스 전역 `Mutex` RAM에만 보관하며 디스크·로그·DOM·웹 스토리지에 절대 기록하지 않는다.
//!   사용자가 opt-in을 켠 경우에만 공급자별 API 키를 OS 키체인에 복사하고, 끄면 키체인 항목을
//!   지운다. 키체인 실패 시 평문 파일로 떨어뜨리지 않고 RAM 전용으로 폴백한다.
//! - `<app_data_dir>/copilot-prefs.json`에는 비비밀 설정(`activeProvider`, `activeModel`,
//!   `reasoningEffort`, `urlsByProvider`, `modelsByProvider`, `fastModelsByProvider`,
//!   `keychainEnabled`, 비밀 없는 키체인 공급자 인덱스 `keychainProviders`)만
//!   원자적 형제 임시 파일 교체(`write_document_bytes`)로 저장한다.
//! - `CopilotPrefsDisk`에는 `apiKey` 필드를 두지 않으며 `deny_unknown_fields`·심볼릭 링크 거부·
//!   경로 순회 거부·바이트/개수 상한 검증으로 비정상 입력을 Fail-Closed로 거부한다.

use crate::copilot_keychain::{KeychainBackend, KeychainError, OsKeychainBackend};
use crate::enterprise_policy::{self, EnterprisePolicyView};
use crate::save_file::write_document_bytes;
use crate::sensitive_path::ensure_safe_symlink_target;
use crate::shell_caller::ShellCaller;
use crate::IpcError;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};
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
pub const KEYCHAIN_NOTICE_UNAVAILABLE: &str =
    "시스템 키체인을 사용할 수 없어 이번 실행에만 키를 유지합니다.";
pub const KEYCHAIN_NOTICE_WRITE_FAILED: &str =
    "시스템 키체인에 저장하지 못해 이번 실행에만 키를 유지합니다.";
pub const KEYCHAIN_NOTICE_READ_FAILED: &str = "시스템 키체인에서 API 키를 불러오지 못했습니다.";
pub const KEYCHAIN_NOTICE_ENDPOINT_MISSING: &str =
    "시스템 키체인에 저장된 API 키에 연결할 엔드포인트 주소가 없어 불러오지 않았습니다.";
pub const KEYCHAIN_NOTICE_DELETE_FAILED: &str = "시스템 키체인에서 API 키를 삭제하지 못했습니다.";

static SHARED_STORE: OnceLock<CopilotSharedStore> = OnceLock::new();

fn default_use_system_proxy() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
pub struct CopilotPrefsDisk {
    pub active_provider: String,
    pub active_model: String,
    pub reasoning_effort: String,
    pub urls_by_provider: BTreeMap<String, String>,
    pub models_by_provider: BTreeMap<String, String>,
    pub fast_models_by_provider: BTreeMap<String, String>,
    pub keychain_enabled: bool,
    pub keychain_providers: Vec<String>,
    pub allow_lan_local: bool,
    #[serde(default = "default_use_system_proxy")]
    pub use_system_proxy: bool,
}

impl Default for CopilotPrefsDisk {
    fn default() -> Self {
        Self {
            active_provider: String::new(),
            active_model: String::new(),
            reasoning_effort: String::new(),
            urls_by_provider: BTreeMap::new(),
            models_by_provider: BTreeMap::new(),
            fast_models_by_provider: BTreeMap::new(),
            keychain_enabled: false,
            keychain_providers: Vec::new(),
            allow_lan_local: false,
            use_system_proxy: true,
        }
    }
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
pub struct KeyPatchEntry {
    pub api_key: Option<String>,
    pub base_url: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
pub struct CopilotSharedInput {
    pub active_provider: Option<String>,
    pub active_model: Option<String>,
    pub reasoning_effort: Option<String>,
    pub urls_by_provider: Option<BTreeMap<String, String>>,
    pub models_by_provider: Option<BTreeMap<String, String>>,
    pub fast_models_by_provider: Option<BTreeMap<String, String>>,
    pub keychain_enabled: Option<bool>,
    pub allow_lan_local: Option<bool>,
    pub use_system_proxy: Option<bool>,
    pub key_updates: Option<BTreeMap<String, KeyPatchEntry>>,
    pub discovered_updates: Option<BTreeMap<String, Vec<SharedDiscoveredModel>>>,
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
    pub keychain_enabled: bool,
    pub keychain_notice: String,
    pub allow_lan_local: bool,
    pub use_system_proxy: bool,
    pub system_proxy_detected: bool,
    pub keys_by_provider: BTreeMap<String, String>,
    pub key_urls_by_provider: BTreeMap<String, String>,
    pub discovered_by_provider: BTreeMap<String, Vec<SharedDiscoveredModel>>,
    pub version: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub enterprise: Option<EnterprisePolicyView>,
}

#[derive(Default)]
struct CopilotSharedState {
    disk_loaded: bool,
    prefs: CopilotPrefsDisk,
    keys_by_provider: BTreeMap<String, String>,
    key_urls_by_provider: BTreeMap<String, String>,
    discovered_by_provider: BTreeMap<String, Vec<SharedDiscoveredModel>>,
    unrestored_keychain_providers: BTreeSet<String>,
    keychain_notice: String,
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
            keychain_enabled: self.prefs.keychain_enabled,
            keychain_notice: self.keychain_notice.clone(),
            allow_lan_local: self.prefs.allow_lan_local,
            use_system_proxy: self.prefs.use_system_proxy,
            system_proxy_detected: false,
            keys_by_provider: self.keys_by_provider.clone(),
            key_urls_by_provider: self.key_urls_by_provider.clone(),
            discovered_by_provider: self.discovered_by_provider.clone(),
            version: self.version,
            enterprise: None,
        }
    }
}

pub struct CopilotSharedStore {
    inner: Mutex<CopilotSharedState>,
    keychain: Arc<dyn KeychainBackend>,
}

impl Default for CopilotSharedStore {
    fn default() -> Self {
        Self::with_keychain(Arc::new(OsKeychainBackend))
    }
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

fn validate_provider_map_patch<F>(
    raw: &BTreeMap<String, String>,
    mut check_val: F,
) -> Result<Vec<(String, Option<String>)>, String>
where
    F: FnMut(&str) -> Result<String, String>,
{
    if raw.len() > MAX_SHARED_PROVIDERS {
        return Err(format!(
            "공급자 항목 수가 허용 상한({MAX_SHARED_PROVIDERS}개)을 초과했습니다."
        ));
    }
    let mut ops = Vec::with_capacity(raw.len());
    for (k, v) in raw {
        let provider = validate_provider_id(k)?;
        let normalized = check_val(v)?;
        ops.push((
            provider,
            if normalized.is_empty() {
                None
            } else {
                Some(normalized)
            },
        ));
    }
    Ok(ops)
}

fn apply_string_patch(
    dst: &mut BTreeMap<String, String>,
    ops: Vec<(String, Option<String>)>,
) -> Result<(), String> {
    for (provider, val) in ops {
        match val {
            Some(v) => {
                dst.insert(provider, v);
            }
            None => {
                dst.remove(&provider);
            }
        }
    }
    if dst.len() > MAX_SHARED_PROVIDERS {
        return Err(format!(
            "공급자 항목 수가 허용 상한({MAX_SHARED_PROVIDERS}개)을 초과했습니다."
        ));
    }
    Ok(())
}

type KeyUpdateOp = (String, Option<(String, Option<String>)>);

fn validate_key_updates(raw: &BTreeMap<String, KeyPatchEntry>) -> Result<Vec<KeyUpdateOp>, String> {
    if raw.len() > MAX_SHARED_PROVIDERS {
        return Err(format!(
            "공급자 항목 수가 허용 상한({MAX_SHARED_PROVIDERS}개)을 초과했습니다."
        ));
    }
    let mut ops = Vec::with_capacity(raw.len());
    for (k, entry) in raw {
        let provider = validate_provider_id(k)?;
        let key = match entry.api_key.as_deref() {
            Some(raw_key) => {
                let cleaned = validate_api_key(raw_key)?;
                if cleaned.is_empty() {
                    None
                } else {
                    Some(cleaned)
                }
            }
            None => None,
        };
        let url = match entry.base_url.as_deref() {
            Some(raw_url) => {
                let cleaned = validate_endpoint_url(raw_url)?;
                if cleaned.is_empty() {
                    None
                } else {
                    Some(cleaned)
                }
            }
            None => None,
        };
        ops.push((provider, key.map(|secret| (secret, url))));
    }
    Ok(ops)
}

fn validate_discovered_list(
    models: &[SharedDiscoveredModel],
) -> Result<Vec<SharedDiscoveredModel>, String> {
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
    Ok(items)
}

fn validate_discovered_entries(
    raw: &BTreeMap<String, Vec<SharedDiscoveredModel>>,
) -> Result<Vec<(String, Vec<SharedDiscoveredModel>)>, String> {
    if raw.len() > MAX_SHARED_PROVIDERS {
        return Err(format!(
            "공급자 항목 수가 허용 상한({MAX_SHARED_PROVIDERS}개)을 초과했습니다."
        ));
    }
    raw.iter()
        .map(|(k, models)| Ok((validate_provider_id(k)?, validate_discovered_list(models)?)))
        .collect()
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
        if self.keychain_providers.len() > MAX_SHARED_PROVIDERS {
            return Err(format!(
                "키체인 공급자 목록이 허용 상한({MAX_SHARED_PROVIDERS}개)을 초과했습니다."
            ));
        }
        let mut keychain_providers = Vec::with_capacity(self.keychain_providers.len());
        for raw in &self.keychain_providers {
            let provider = validate_provider_id(raw)?;
            if !keychain_providers.contains(&provider) {
                keychain_providers.push(provider);
            }
        }
        keychain_providers.sort();
        if !self.keychain_enabled {
            keychain_providers.clear();
        }
        Ok(Self {
            active_provider,
            active_model,
            reasoning_effort,
            urls_by_provider,
            models_by_provider,
            fast_models_by_provider,
            keychain_enabled: self.keychain_enabled,
            keychain_providers,
            allow_lan_local: self.allow_lan_local,
            use_system_proxy: self.use_system_proxy,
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

type ModelMap = BTreeMap<String, Vec<SharedDiscoveredModel>>;

struct PreparedPatch {
    active_provider: Option<String>,
    active_model: Option<String>,
    reasoning_effort: Option<String>,
    urls_patch: Option<Vec<(String, Option<String>)>>,
    models_patch: Option<Vec<(String, Option<String>)>>,
    fast_models_patch: Option<Vec<(String, Option<String>)>>,
    keychain_enabled: Option<bool>,
    allow_lan_local: Option<bool>,
    use_system_proxy: Option<bool>,
    key_patches: Option<Vec<KeyUpdateOp>>,
    discovered_patches: Option<Vec<(String, Vec<SharedDiscoveredModel>)>>,
    full_keys: Option<BTreeMap<String, String>>,
    full_key_urls: Option<BTreeMap<String, String>>,
    full_discovered: Option<ModelMap>,
}

fn prepare_patch(input: &CopilotSharedInput) -> Result<PreparedPatch, String> {
    let model_text = |v: &str| validate_text_field(v, MAX_MODEL_ID_BYTES, "공급자 모델");
    let fast_text = |v: &str| validate_text_field(v, MAX_MODEL_ID_BYTES, "고속 모델");
    Ok(PreparedPatch {
        active_provider: input
            .active_provider
            .as_deref()
            .map(validate_optional_provider_id)
            .transpose()?,
        active_model: input
            .active_model
            .as_deref()
            .map(|v| validate_text_field(v, MAX_MODEL_ID_BYTES, "선택 모델"))
            .transpose()?,
        reasoning_effort: input
            .reasoning_effort
            .as_deref()
            .map(validate_reasoning_effort)
            .transpose()?,
        urls_patch: input
            .urls_by_provider
            .as_ref()
            .map(|m| validate_provider_map_patch(m, validate_endpoint_url))
            .transpose()?,
        models_patch: input
            .models_by_provider
            .as_ref()
            .map(|m| validate_provider_map_patch(m, model_text))
            .transpose()?,
        fast_models_patch: input
            .fast_models_by_provider
            .as_ref()
            .map(|m| validate_provider_map_patch(m, fast_text))
            .transpose()?,
        keychain_enabled: input.keychain_enabled,
        allow_lan_local: input.allow_lan_local,
        use_system_proxy: input.use_system_proxy,
        key_patches: input
            .key_updates
            .as_ref()
            .map(validate_key_updates)
            .transpose()?,
        discovered_patches: input
            .discovered_updates
            .as_ref()
            .map(validate_discovered_entries)
            .transpose()?,
        full_keys: input
            .keys_by_provider
            .as_ref()
            .map(|m| validate_provider_map(m, validate_api_key))
            .transpose()?,
        full_key_urls: input
            .key_urls_by_provider
            .as_ref()
            .map(|m| validate_provider_map(m, validate_endpoint_url))
            .transpose()?,
        full_discovered: input
            .discovered_by_provider
            .as_ref()
            .map(|m| {
                let entries = validate_discovered_entries(m)?;
                Ok::<ModelMap, String>(entries.into_iter().filter(|(_, v)| !v.is_empty()).collect())
            })
            .transpose()?,
    })
}

fn ensure_disk_loaded(
    keychain: &dyn KeychainBackend,
    state: &mut CopilotSharedState,
    base_data_dir: &Path,
) {
    if state.disk_loaded {
        return;
    }
    let prefs = match load_prefs_strict_at_dir(base_data_dir) {
        Ok(prefs) => prefs,
        Err(_) => {
            // Fail-Closed: symlink/traversal checks above already fail; corrupted or secret-injected JSON yields clean empty defaults.
            eprintln!("copilot-prefs: ignoring invalid disk prefs");
            CopilotPrefsDisk::default()
        }
    };
    let mut notice = String::new();
    let mut unrestored = BTreeSet::new();
    if prefs.keychain_enabled {
        let mut restored_keys = BTreeMap::new();
        let mut restored_urls = BTreeMap::new();
        for provider in &prefs.keychain_providers {
            match keychain.get(provider) {
                Ok(Some(raw)) => match validate_api_key(&raw) {
                    Ok(clean) if !clean.is_empty() => {
                        match prefs
                            .urls_by_provider
                            .get(provider)
                            .filter(|url| !url.is_empty())
                        {
                            Some(url) => {
                                restored_keys.insert(provider.clone(), clean);
                                restored_urls.insert(provider.clone(), url.clone());
                            }
                            None => {
                                if notice.is_empty() {
                                    notice = KEYCHAIN_NOTICE_ENDPOINT_MISSING.to_string();
                                }
                                unrestored.insert(provider.clone());
                            }
                        }
                    }
                    _ => {
                        notice = KEYCHAIN_NOTICE_READ_FAILED.to_string();
                        unrestored.insert(provider.clone());
                    }
                },
                Ok(None) => {}
                Err(_) => {
                    notice = KEYCHAIN_NOTICE_READ_FAILED.to_string();
                    unrestored.insert(provider.clone());
                }
            }
        }
        state.keys_by_provider = restored_keys;
        state.key_urls_by_provider = restored_urls;
        state.unrestored_keychain_providers = unrestored;
    }
    state.prefs = prefs;
    state.keychain_notice = notice;
    state.disk_loaded = true;
}

fn check_provider_cap(len: usize) -> Result<(), String> {
    if len > MAX_SHARED_PROVIDERS {
        return Err(format!(
            "공급자 항목 수가 허용 상한({MAX_SHARED_PROVIDERS}개)을 초과했습니다."
        ));
    }
    Ok(())
}

fn keychain_write_notice(err: KeychainError) -> &'static str {
    match err {
        KeychainError::Unavailable => KEYCHAIN_NOTICE_UNAVAILABLE,
        KeychainError::Failed => KEYCHAIN_NOTICE_WRITE_FAILED,
    }
}

impl CopilotSharedStore {
    pub fn with_keychain(keychain: Arc<dyn KeychainBackend>) -> Self {
        Self {
            inner: Mutex::new(CopilotSharedState::default()),
            keychain,
        }
    }

    pub fn get_at_dir(&self, base_data_dir: &Path) -> Result<CopilotSharedSnapshot, String> {
        validate_safe_base_dir(base_data_dir)?;
        refuse_symlink(&base_data_dir.join(PREFS_FILE_NAME))?;
        let keychain = Arc::clone(&self.keychain);
        let mut guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        ensure_disk_loaded(keychain.as_ref(), &mut guard, base_data_dir);
        Ok(guard.snapshot())
    }

    pub fn set_at_dir(
        &self,
        base_data_dir: &Path,
        input: &CopilotSharedInput,
    ) -> Result<CopilotSharedSnapshot, String> {
        validate_safe_base_dir(base_data_dir)?;
        let prefs_path = base_data_dir.join(PREFS_FILE_NAME);
        refuse_symlink(&prefs_path)?;
        let patch = prepare_patch(input)?;
        let requested_keychain = patch.keychain_enabled;
        let keychain = Arc::clone(&self.keychain);

        let mut guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        let state = &mut *guard;
        ensure_disk_loaded(keychain.as_ref(), state, base_data_dir);

        let has_prefs_patch = patch.active_provider.is_some()
            || patch.active_model.is_some()
            || patch.reasoning_effort.is_some()
            || patch.urls_patch.is_some()
            || patch.models_patch.is_some()
            || patch.fast_models_patch.is_some()
            || requested_keychain.is_some()
            || patch.allow_lan_local.is_some()
            || patch.use_system_proxy.is_some();

        let mut next_prefs = state.prefs.clone();
        if let Some(p) = patch.active_provider {
            next_prefs.active_provider = p;
        }
        if let Some(m) = patch.active_model {
            next_prefs.active_model = m;
        }
        if let Some(e) = patch.reasoning_effort {
            next_prefs.reasoning_effort = e;
        }
        if let Some(allow_lan) = patch.allow_lan_local {
            next_prefs.allow_lan_local = allow_lan;
        }
        if let Some(use_proxy) = patch.use_system_proxy {
            next_prefs.use_system_proxy = use_proxy;
        }
        if let Some(ops) = patch.urls_patch {
            apply_string_patch(&mut next_prefs.urls_by_provider, ops)?;
        }
        if let Some(ops) = patch.models_patch {
            apply_string_patch(&mut next_prefs.models_by_provider, ops)?;
        }
        if let Some(ops) = patch.fast_models_patch {
            apply_string_patch(&mut next_prefs.fast_models_by_provider, ops)?;
        }

        let prev_keychain_enabled = state.prefs.keychain_enabled;
        let prev_keychain_providers = state.prefs.keychain_providers.clone();
        let mut explicit_deletes = BTreeSet::new();
        let mut next_unrestored = state.unrestored_keychain_providers.clone();
        let mut next_keys = match patch.full_keys {
            Some(full_keys) => {
                for provider in state
                    .keys_by_provider
                    .keys()
                    .chain(prev_keychain_providers.iter())
                {
                    if !full_keys.contains_key(provider) {
                        explicit_deletes.insert(provider.clone());
                    }
                }
                next_unrestored.clear();
                full_keys
            }
            None => state.keys_by_provider.clone(),
        };
        let mut next_key_urls = patch
            .full_key_urls
            .unwrap_or_else(|| state.key_urls_by_provider.clone());
        next_key_urls.retain(|prov, _| next_keys.contains_key(prov));
        if let Some(ops) = patch.key_patches {
            for (provider, maybe_entry) in ops {
                match maybe_entry {
                    Some((secret, Some(url))) => {
                        next_keys.insert(provider.clone(), secret);
                        next_unrestored.remove(&provider);
                        next_key_urls.insert(provider, url);
                    }
                    Some((secret, None)) => {
                        next_keys.insert(provider.clone(), secret);
                        next_key_urls.remove(&provider);
                        next_unrestored.remove(&provider);
                    }
                    None => {
                        next_keys.remove(&provider);
                        next_key_urls.remove(&provider);
                        next_unrestored.remove(&provider);
                        explicit_deletes.insert(provider);
                    }
                }
            }
            check_provider_cap(next_keys.len())?;
        }

        let mut next_discovered = patch
            .full_discovered
            .unwrap_or_else(|| state.discovered_by_provider.clone());
        if let Some(ops) = patch.discovered_patches {
            for (provider, items) in ops {
                if items.is_empty() {
                    next_discovered.remove(&provider);
                } else {
                    next_discovered.insert(provider, items);
                }
            }
            check_provider_cap(next_discovered.len())?;
        }

        let next_keychain_enabled: bool;
        let mut next_keychain_providers = prev_keychain_providers.clone();
        let want_enabled = requested_keychain.unwrap_or(prev_keychain_enabled);
        if !want_enabled {
            next_unrestored.clear();
        }
        let mut keychain_notice = if next_unrestored.is_empty() {
            String::new()
        } else {
            state.keychain_notice.clone()
        };

        if !want_enabled {
            next_keychain_enabled = false;
            next_keychain_providers.clear();
            if prev_keychain_enabled {
                let mut delete_targets: BTreeSet<String> =
                    prev_keychain_providers.iter().cloned().collect();
                if requested_keychain == Some(false) {
                    for provider in state.keys_by_provider.keys() {
                        if !next_keys.contains_key(provider) {
                            delete_targets.insert(provider.clone());
                        }
                    }
                }
                for provider in delete_targets {
                    if keychain.delete(&provider).is_err() {
                        keychain_notice = KEYCHAIN_NOTICE_DELETE_FAILED.to_string();
                    }
                }
            }
        } else if !prev_keychain_enabled && requested_keychain == Some(true) {
            if !keychain.is_available() {
                next_keychain_enabled = false;
                next_keychain_providers.clear();
                keychain_notice = KEYCHAIN_NOTICE_UNAVAILABLE.to_string();
            } else {
                let mut written = BTreeSet::new();
                let mut failed = false;
                for (provider, key) in &next_keys {
                    match keychain.set(provider, key) {
                        Ok(()) => {
                            written.insert(provider.clone());
                        }
                        Err(err) => {
                            keychain_notice = keychain_write_notice(err).to_string();
                            failed = true;
                            break;
                        }
                    }
                }
                if failed {
                    for provider in &written {
                        let _ = keychain.delete(provider);
                    }
                    next_keychain_enabled = false;
                    next_keychain_providers.clear();
                } else {
                    for provider in &prev_keychain_providers {
                        if !next_keys.contains_key(provider) && keychain.delete(provider).is_err() {
                            keychain_notice = KEYCHAIN_NOTICE_DELETE_FAILED.to_string();
                        }
                    }
                    next_keychain_enabled = true;
                    next_keychain_providers = next_keys.keys().cloned().collect();
                    next_keychain_providers.sort();
                }
            }
        } else {
            let mut next_set: BTreeSet<String> = prev_keychain_providers
                .iter()
                .filter(|provider| {
                    next_keys.contains_key(*provider) || next_unrestored.contains(*provider)
                })
                .cloned()
                .collect();
            for provider in &explicit_deletes {
                next_set.remove(provider);
                if keychain.delete(provider).is_err() {
                    keychain_notice = KEYCHAIN_NOTICE_DELETE_FAILED.to_string();
                }
            }
            for (provider, key) in &next_keys {
                let changed = state.keys_by_provider.get(provider) != Some(key)
                    || !prev_keychain_providers.contains(provider);
                if !changed {
                    continue;
                }
                match keychain.set(provider, key) {
                    Ok(()) => {
                        next_set.insert(provider.clone());
                    }
                    Err(err) => {
                        keychain_notice = keychain_write_notice(err).to_string();
                        next_set.remove(provider);
                        let _ = keychain.delete(provider);
                    }
                }
            }
            next_keychain_enabled = true;
            next_keychain_providers = next_set.into_iter().collect();
        }
        next_prefs.keychain_enabled = next_keychain_enabled;
        next_prefs.keychain_providers = next_keychain_providers;

        if next_prefs != state.prefs || (has_prefs_patch && !prefs_path.exists()) {
            save_prefs_atomic_at_dir(base_data_dir, &next_prefs)?;
        }
        state.prefs = next_prefs;
        state.keys_by_provider = next_keys;
        state.key_urls_by_provider = next_key_urls;
        state.discovered_by_provider = next_discovered;
        state.unrestored_keychain_providers = next_unrestored;
        state.keychain_notice = keychain_notice;
        state.version = state.version.saturating_add(1);
        Ok(state.snapshot())
    }
}

fn shared_store() -> &'static CopilotSharedStore {
    SHARED_STORE.get_or_init(CopilotSharedStore::default)
}

/// Returns `(allow_lan_local, use_system_proxy)` from the in-memory shared store.
/// Defaults to `(false, true)` before initialization or disk load; never panics or touches disk.
pub fn current_network_prefs() -> (bool, bool) {
    let Some(store) = SHARED_STORE.get() else {
        return (false, true);
    };
    let guard = store.inner.lock().unwrap_or_else(PoisonError::into_inner);
    if !guard.disk_loaded {
        return (false, true);
    }
    (guard.prefs.allow_lan_local, guard.prefs.use_system_proxy)
}

fn app_data_root(app: &AppHandle) -> Result<PathBuf, IpcError> {
    app.path()
        .app_data_dir()
        .map_err(|_| IpcError::new("앱 데이터 폴더를 확인할 수 없습니다."))
}

fn attach_enterprise_policy(
    mut snapshot: CopilotSharedSnapshot,
    root: &Path,
) -> CopilotSharedSnapshot {
    let env = enterprise_policy::EnterpriseEnv::from_process();
    snapshot.system_proxy_detected =
        env.https_proxy.is_some() || env.http_proxy.is_some() || env.all_proxy.is_some();
    snapshot.enterprise = enterprise_policy::load_enterprise_policy(&env, Some(root))
        .ok()
        .and_then(|policy| policy.view());
    snapshot
}

#[tauri::command]
pub async fn get_copilot_shared_state(
    _caller: ShellCaller,
    app: AppHandle,
) -> Result<CopilotSharedSnapshot, IpcError> {
    let root = app_data_root(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let snapshot = shared_store().get_at_dir(&root).map_err(IpcError::new)?;
        Ok(attach_enterprise_policy(snapshot, &root))
    })
    .await
    .map_err(|_| IpcError::new("코파일럿 공유 상태를 불러오지 못했습니다."))?
}

#[tauri::command]
pub async fn set_copilot_shared_state(
    _caller: ShellCaller,
    app: AppHandle,
    state: CopilotSharedInput,
) -> Result<CopilotSharedSnapshot, IpcError> {
    let root = app_data_root(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let snapshot = shared_store()
            .set_at_dir(&root, &state)
            .map_err(IpcError::new)?;
        Ok(attach_enterprise_policy(snapshot, &root))
    })
    .await
    .map_err(|_| IpcError::new("코파일럿 공유 상태를 저장하지 못했습니다."))?
}

#[cfg(test)]
#[path = "copilot_shared_tests.rs"]
mod tests;
