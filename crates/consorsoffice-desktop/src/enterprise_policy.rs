//! Enterprise deployment policy and network integration for the desktop shell.
//!
//! Administrators can provide a strict JSON policy at `<app_data_dir>/enterprise-policy.json` or via
//! `CONSORSOFFICE_ENTERPRISE_POLICY`. It may preconfigure or lock the Copilot provider/model, restrict
//! the allowed model hosts, select an HTTP CONNECT proxy for model/update traffic, and point at a PEM
//! certificate bundle for TLS inspection. Secrets are never read from or written to the policy.
//!
//! Environment overrides:
//! - `CONSORSOFFICE_PROXY` (then policy proxy, then `HTTPS_PROXY`/`https_proxy` for HTTPS and
//!   `HTTP_PROXY`/`http_proxy`/`ALL_PROXY`/`all_proxy` for HTTP),
//! - `NO_PROXY`/`no_proxy` (merged with policy `network.noProxy`),
//! - `CONSORSOFFICE_CA_BUNDLE` (then policy `network.caBundlePath`).
//!
//! Fail-closed: malformed policy/paths/certificates return an error and network requests are refused.

use crate::audit_log::AuditLogConfig;
use consorsoffice_app::copilot::cache::is_google_ai_studio_host;
use consorsoffice_app::copilot::ssrf::{
    is_disallowed_lan_hostname, is_exact_loopback_ip, is_lan_or_loopback_ip,
};
use consorsoffice_app::copilot::types::{CopilotEnterpriseGuard, NetworkMode, PiiMode};
use consorsoffice_formats::base64_codec;
use serde::{Deserialize, Serialize};
use std::fs;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

pub const POLICY_FILE_NAME: &str = "enterprise-policy.json";
pub const ENV_POLICY_PATH: &str = "CONSORSOFFICE_ENTERPRISE_POLICY";
pub const ENV_PROXY: &str = "CONSORSOFFICE_PROXY";
pub const ENV_CA_BUNDLE: &str = "CONSORSOFFICE_CA_BUNDLE";
pub const ENV_COPILOT_PII_MODE: &str = "CONSORSOFFICE_COPILOT_PII_MODE";
pub const ENV_COPILOT_REQUIRE_ZDR: &str = "CONSORSOFFICE_COPILOT_REQUIRE_ZDR";
pub const ENV_COPILOT_ZDR_ATTESTED_HOSTS: &str = "CONSORSOFFICE_COPILOT_ZDR_ATTESTED_HOSTS";
pub const ENV_NETWORK_MODE: &str = "CONSORSOFFICE_NETWORK_MODE";
pub const ENV_AUDIT_LOG_ENABLED: &str = "CONSORSOFFICE_AUDIT_LOG_ENABLED";
pub const ENV_MCP_FORBID_ALLOW: &str = "CONSORSOFFICE_MCP_FORBID_ALLOW";
pub const ENV_ALLOW_UPDATES: &str = "CONSORSOFFICE_ALLOW_UPDATES";
pub const MINISIGN_PUBKEY_PREFIX: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6";
pub const MAX_POLICY_BYTES: usize = 64 * 1024;
pub const MAX_CA_BUNDLE_BYTES: usize = 1024 * 1024;
pub const MAX_CA_CERTS: usize = 32;
pub const MAX_ALLOWED_HOSTS: usize = 64;
const MAX_MCP_ALLOWED_SERVERS: usize = 64;
const MAX_MCP_DENIED_TOOLS: usize = 128;
const MAX_PROXY_URL_BYTES: usize = 2_048;
const MAX_NO_PROXY_ENTRIES: usize = 128;
const MAX_HOST_BYTES: usize = 255;
const MAX_UPDATE_URL_BYTES: usize = 300;
const MAX_UPDATE_PUBKEY_BYTES: usize = 256;

/// OS administrator-managed policy path checked before user-writable locations.
/// Uses fixed canonical paths without reading user-controllable environment variables.
pub fn os_admin_policy_path() -> PathBuf {
    #[cfg(target_os = "macos")]
    {
        PathBuf::from("/Library/Application Support/ConsorsOffice").join(POLICY_FILE_NAME)
    }
    #[cfg(windows)]
    {
        PathBuf::from(r"C:\ProgramData\ConsorsOffice").join(POLICY_FILE_NAME)
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        PathBuf::from("/etc/consorsoffice").join(POLICY_FILE_NAME)
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct EnterpriseEnv {
    pub policy_path: Option<String>,
    pub copilot_provider: Option<String>,
    pub copilot_base_url: Option<String>,
    pub copilot_model: Option<String>,
    pub copilot_pii_mode: Option<String>,
    pub copilot_require_zdr: Option<String>,
    pub copilot_zdr_attested_hosts: Option<String>,
    pub network_mode: Option<String>,
    pub audit_log_enabled: Option<String>,
    pub mcp_forbid_allow: Option<String>,
    pub allow_updates: Option<String>,
    pub proxy_url: Option<String>,
    pub https_proxy: Option<String>,
    pub http_proxy: Option<String>,
    pub all_proxy: Option<String>,
    pub no_proxy: Option<String>,
    pub ca_bundle_path: Option<String>,
}

impl EnterpriseEnv {
    pub fn from_process() -> Self {
        let get = |name: &str| std::env::var(name).ok().filter(|v| !v.trim().is_empty());
        Self {
            policy_path: get(ENV_POLICY_PATH),
            copilot_provider: get("CONSORSOFFICE_COPILOT_PROVIDER"),
            copilot_base_url: get("CONSORSOFFICE_COPILOT_BASE_URL"),
            copilot_model: get("CONSORSOFFICE_COPILOT_MODEL"),
            copilot_pii_mode: get(ENV_COPILOT_PII_MODE),
            copilot_require_zdr: get(ENV_COPILOT_REQUIRE_ZDR),
            copilot_zdr_attested_hosts: get(ENV_COPILOT_ZDR_ATTESTED_HOSTS),
            network_mode: get(ENV_NETWORK_MODE),
            audit_log_enabled: get(ENV_AUDIT_LOG_ENABLED),
            mcp_forbid_allow: get(ENV_MCP_FORBID_ALLOW),
            allow_updates: get(ENV_ALLOW_UPDATES),
            proxy_url: get(ENV_PROXY),
            https_proxy: get("HTTPS_PROXY").or_else(|| get("https_proxy")),
            http_proxy: get("HTTP_PROXY").or_else(|| get("http_proxy")),
            all_proxy: get("ALL_PROXY").or_else(|| get("all_proxy")),
            no_proxy: get("NO_PROXY").or_else(|| get("no_proxy")),
            ca_bundle_path: get(ENV_CA_BUNDLE),
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
struct PolicyFile {
    schema_version: u32,
    copilot: PolicyCopilot,
    network: PolicyNetwork,
    audit_log: PolicyAuditLog,
    mcp: PolicyMcp,
    #[serde(default)]
    updates: PolicyUpdates,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
struct PolicyUpdates {
    #[serde(default = "default_true")]
    allow_updates: bool,
    manifest_url: Option<String>,
    releases_api_url: Option<String>,
    download_prefix: Option<String>,
    pubkey: Option<String>,
}

impl Default for PolicyUpdates {
    fn default() -> Self {
        Self {
            allow_updates: true,
            manifest_url: None,
            releases_api_url: None,
            download_prefix: None,
            pubkey: None,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
struct PolicyMcp {
    forbid_allow: bool,
    allowed_server_ids: Vec<String>,
    denied_tools: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
struct PolicyCopilot {
    provider: String,
    base_url: String,
    model: String,
    lock_provider: bool,
    allowed_hosts: Vec<String>,
    pii_mode: String,
    require_zdr: bool,
    zdr_attested_hosts: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
struct PolicyNetwork {
    proxy_url: String,
    no_proxy: Vec<String>,
    ca_bundle_path: String,
    network_mode: String,
}

fn default_audit_max_file_bytes() -> u64 {
    crate::audit_log::DEFAULT_AUDIT_MAX_FILE_BYTES
}

fn default_audit_max_files() -> u8 {
    crate::audit_log::DEFAULT_AUDIT_MAX_FILES
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
struct PolicyAuditLog {
    enabled: bool,
    #[serde(default = "default_audit_max_file_bytes")]
    max_file_bytes: u64,
    #[serde(default = "default_audit_max_files")]
    max_files: u8,
}

impl Default for PolicyAuditLog {
    fn default() -> Self {
        Self {
            enabled: false,
            max_file_bytes: default_audit_max_file_bytes(),
            max_files: default_audit_max_files(),
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct EnterpriseCopilot {
    pub provider: Option<String>,
    pub base_url: Option<String>,
    pub model: Option<String>,
    pub lock_provider: bool,
    pub allowed_hosts: Vec<String>,
    pub pii_mode: PiiMode,
    pub require_zdr: bool,
    pub zdr_attested_hosts: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct EnterpriseMcpPolicy {
    pub forbid_allow: bool,
    pub allowed_server_ids: Vec<String>,
    pub denied_tools: Vec<(String, String)>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UpdatePolicy {
    pub allow_updates: bool,
    pub manifest_url: Option<String>,
    pub releases_api_url: Option<String>,
    pub download_prefix: Option<String>,
    pub pubkey: Option<String>,
}

impl Default for UpdatePolicy {
    fn default() -> Self {
        Self {
            allow_updates: true,
            manifest_url: None,
            releases_api_url: None,
            download_prefix: None,
            pubkey: None,
        }
    }
}

impl UpdatePolicy {
    pub fn has_mirror(&self) -> bool {
        self.manifest_url.is_some()
            || self.releases_api_url.is_some()
            || self.download_prefix.is_some()
            || self.pubkey.is_some()
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct EnterprisePolicy {
    pub copilot: EnterpriseCopilot,
    /// Network separation mode (`cloud` | `lan_only` | `loopback_only`).
    pub network_mode: NetworkMode,
    /// Tamper-evident metadata-only audit log configuration (`<app_data_dir>/audit/`).
    pub audit_log: AuditLogConfig,
    /// Enterprise approval constraints for local external MCP tools.
    pub mcp: EnterpriseMcpPolicy,
    /// Enterprise updater enablement and optional internal mirror configuration.
    pub updates: UpdatePolicy,
    /// True when loaded from the OS administrator-protected policy path (env overrides ignored).
    pub admin_locked: bool,
    /// Explicit proxy URL for HTTPS requests (`CONSORSOFFICE_PROXY` / policy / `HTTPS_PROXY` / `ALL_PROXY`).
    pub https_proxy: Option<String>,
    /// Explicit proxy URL for HTTP requests (`CONSORSOFFICE_PROXY` / policy / `HTTP_PROXY` / `ALL_PROXY`).
    pub http_proxy: Option<String>,
    /// True when the proxy came from `CONSORSOFFICE_PROXY` or the policy file (cannot be disabled in UI).
    pub proxy_from_admin: bool,
    pub no_proxy: Vec<String>,
    pub ca_bundle_path: Option<PathBuf>,
    pub source: PolicySource,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum PolicySource {
    #[default]
    None,
    File,
    Environment,
}

impl PolicySource {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::File => "file",
            Self::Environment => "environment",
        }
    }
}

/// The safe, non-secret projection of the policy exposed to prefs snapshots and the UI.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct EnterprisePolicyView {
    pub managed: bool,
    pub admin_locked: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    pub lock_provider: bool,
    pub allowed_hosts: Vec<String>,
    pub pii_mode: String,
    pub require_zdr: bool,
    pub zdr_attested_hosts: Vec<String>,
    pub network_mode: String,
    pub audit_log_enabled: bool,
    pub audit_log_max_file_bytes: u64,
    pub audit_log_max_files: u8,
    #[serde(default = "default_true")]
    pub allow_updates: bool,
    pub update_mirror_configured: bool,
    pub proxy_configured: bool,
    pub proxy_locked_by_admin: bool,
    pub ca_bundle_configured: bool,
    pub source: String,
}

impl Default for EnterprisePolicyView {
    fn default() -> Self {
        Self {
            managed: false,
            admin_locked: false,
            provider: None,
            base_url: None,
            model: None,
            lock_provider: false,
            allowed_hosts: Vec::new(),
            pii_mode: String::new(),
            require_zdr: false,
            zdr_attested_hosts: Vec::new(),
            network_mode: String::new(),
            audit_log_enabled: false,
            audit_log_max_file_bytes: 0,
            audit_log_max_files: 0,
            allow_updates: true,
            update_mirror_configured: false,
            proxy_configured: false,
            proxy_locked_by_admin: false,
            ca_bundle_configured: false,
            source: String::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProxyEndpoint {
    pub host: String,
    pub port: u16,
    /// Full `Proxy-Authorization` header value when the proxy URL carried userinfo.
    pub authorization: Option<String>,
}

impl EnterprisePolicy {
    pub fn has_any_config(&self) -> bool {
        self.admin_locked
            || self.copilot.provider.is_some()
            || self.copilot.base_url.is_some()
            || self.copilot.model.is_some()
            || self.copilot.lock_provider
            || !self.copilot.allowed_hosts.is_empty()
            || self.copilot.pii_mode != PiiMode::Optional
            || self.copilot.require_zdr
            || !self.copilot.zdr_attested_hosts.is_empty()
            || self.network_mode != NetworkMode::Cloud
            || self.audit_log.enabled
            || self.mcp.forbid_allow
            || !self.mcp.allowed_server_ids.is_empty()
            || !self.mcp.denied_tools.is_empty()
            || !self.updates.allow_updates
            || self.updates.has_mirror()
            || self.https_proxy.is_some()
            || self.http_proxy.is_some()
            || !self.no_proxy.is_empty()
            || self.ca_bundle_path.is_some()
    }

    pub fn effective_releases_api_url(&self) -> &str {
        self.updates
            .releases_api_url
            .as_deref()
            .unwrap_or(crate::update_check::RELEASES_API)
    }

    pub fn effective_manifest_url(&self) -> Option<&str> {
        self.updates.manifest_url.as_deref()
    }

    pub fn effective_download_prefix(&self) -> &str {
        self.updates
            .download_prefix
            .as_deref()
            .unwrap_or(crate::update_install::DOWNLOAD_URL_PREFIX)
    }

    /// True when policy disables updates or blocks the effective releases API host.
    pub fn updates_blocked_by_policy(&self) -> bool {
        if !self.updates.allow_updates {
            return true;
        }
        let Ok(url) = tauri::Url::parse(self.effective_releases_api_url()) else {
            return true;
        };
        if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
            return true;
        }
        let Some(host) = url.host_str() else {
            return true;
        };
        !host_allowed_for_network_mode(host, self.network_mode, false)
    }

    pub fn mcp_approval_policy(
        &self,
        overrides: std::collections::BTreeMap<
            (String, String),
            consorsoffice_app::mcp::inspection::McpApprovalRecord,
        >,
    ) -> consorsoffice_app::mcp::inspection::McpApprovalPolicy {
        consorsoffice_app::mcp::inspection::McpApprovalPolicy {
            default_tier: consorsoffice_app::mcp::inspection::McpApprovalTier::Ask,
            forbid_allow: self.mcp.forbid_allow,
            allowed_server_ids: self.mcp.allowed_server_ids.clone(),
            denied_tools: self.mcp.denied_tools.clone(),
            overrides,
        }
    }

    pub fn copilot_guard(&self) -> CopilotEnterpriseGuard {
        CopilotEnterpriseGuard {
            policy_load_error: None,
            pii_mode: self.copilot.pii_mode,
            network_mode: self.network_mode,
            allow_lan_local: false,
            proxy_active: false,
            require_zdr: self.copilot.require_zdr,
            zdr_attested_hosts: self.copilot.zdr_attested_hosts.clone(),
            allowed_hosts: self.copilot.allowed_hosts.clone(),
            lock_provider: self.copilot.lock_provider,
            locked_provider: self.copilot.provider.clone(),
            locked_base_url: self.copilot.base_url.clone(),
            locked_model: self.copilot.model.clone(),
        }
    }

    pub fn view(&self) -> Option<EnterprisePolicyView> {
        if !self.has_any_config() {
            return None;
        }
        Some(EnterprisePolicyView {
            managed: self.admin_locked
                || self.copilot.provider.is_some()
                || self.copilot.base_url.is_some()
                || self.copilot.model.is_some()
                || self.copilot.lock_provider
                || self.copilot.pii_mode != PiiMode::Optional
                || self.copilot.require_zdr
                || self.network_mode != NetworkMode::Cloud
                || self.audit_log.enabled
                || !self.updates.allow_updates
                || self.updates.has_mirror(),
            admin_locked: self.admin_locked,
            provider: self.copilot.provider.clone(),
            base_url: self.copilot.base_url.clone(),
            model: self.copilot.model.clone(),
            lock_provider: self.copilot.lock_provider,
            allowed_hosts: self.copilot.allowed_hosts.clone(),
            pii_mode: self.copilot.pii_mode.as_str().to_string(),
            require_zdr: self.copilot.require_zdr,
            zdr_attested_hosts: self.copilot.zdr_attested_hosts.clone(),
            network_mode: self.network_mode.as_str().to_string(),
            audit_log_enabled: self.audit_log.enabled,
            audit_log_max_file_bytes: self.audit_log.max_file_bytes,
            audit_log_max_files: self.audit_log.max_files,
            allow_updates: self.updates.allow_updates,
            update_mirror_configured: self.updates.has_mirror(),
            proxy_configured: self.https_proxy.is_some() || self.http_proxy.is_some(),
            proxy_locked_by_admin: self.proxy_from_admin
                && (self.https_proxy.is_some() || self.http_proxy.is_some()),
            ca_bundle_configured: self.ca_bundle_path.is_some(),
            source: self.source.as_str().to_string(),
        })
    }

    /// True when the host is permitted by the administrator host allow-list (empty = all validated hosts).
    pub fn copilot_host_allowed(&self, host: &str) -> bool {
        if self.copilot.allowed_hosts.is_empty() {
            return true;
        }
        let bare = strip_ipv6_brackets(host).to_ascii_lowercase();
        self.copilot
            .allowed_hosts
            .iter()
            .any(|allowed| allowed == &bare)
    }

    pub fn proxy_url_for(&self, is_https: bool) -> Option<&str> {
        if is_https {
            self.https_proxy.as_deref()
        } else {
            self.http_proxy.as_deref()
        }
    }

    /// Returns the validated proxy for a target, respecting `NO_PROXY`, `networkMode`, and never proxying loopback targets.
    pub fn proxy_for(
        &self,
        host: &str,
        port: u16,
        is_https: bool,
    ) -> Result<Option<ProxyEndpoint>, String> {
        let target = strip_ipv6_brackets(host);
        if is_loopback_or_localhost(target) {
            return Ok(None);
        }
        if self.network_mode == NetworkMode::LoopbackOnly {
            if self.proxy_url_for(is_https).is_some() {
                return Err(
                    "루프백 전용 네트워크 정책에서는 프록시를 사용할 수 없습니다.".to_string(),
                );
            }
            return Ok(None);
        }
        let Some(raw) = self.proxy_url_for(is_https) else {
            return Ok(None);
        };
        if no_proxy_matches(&self.no_proxy, target, port) {
            return Ok(None);
        }
        parse_proxy_url(raw).map(Some)
    }

    /// Returns the effective proxy honoring the user's system-proxy toggle unless pinned by admin policy.
    pub fn effective_proxy_for(
        &self,
        host: &str,
        port: u16,
        is_https: bool,
        use_system_proxy: bool,
    ) -> Result<Option<ProxyEndpoint>, String> {
        if !use_system_proxy && !self.proxy_from_admin {
            return Ok(None);
        }
        self.proxy_for(host, port, is_https)
    }
}

fn strip_ipv6_brackets(host: &str) -> &str {
    host.strip_prefix('[')
        .and_then(|rest| rest.strip_suffix(']'))
        .unwrap_or(host)
}

fn is_loopback_or_localhost(host: &str) -> bool {
    if host.eq_ignore_ascii_case("localhost") {
        return true;
    }
    host.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback())
}

fn is_link_local_ipv6(ip: Ipv6Addr) -> bool {
    ip.to_ipv4_mapped().is_none() && (ip.segments()[0] & 0xFFC0) == 0xFE80
}

fn is_valid_single_label_hostname(host: &str) -> bool {
    !host.is_empty()
        && host.len() <= 63
        && !host.contains('.')
        && !host.starts_with('-')
        && !host.ends_with('-')
        && host.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

/// Checks whether a URL host is permitted under `mode` (reusing `copilot::ssrf` IP classifiers).
/// `allow_link_local_v6` permits `fe80::/10` in `LanOnly` (used by local browser link opening).
pub fn host_allowed_for_network_mode(
    host: &str,
    mode: NetworkMode,
    allow_link_local_v6: bool,
) -> bool {
    let bare = strip_ipv6_brackets(host.trim());
    if bare.is_empty() || bare.bytes().any(|b| b <= 0x20 || b == 0x7f) {
        return false;
    }
    let bare = bare.strip_suffix('.').unwrap_or(bare);
    if bare.is_empty() || bare.ends_with('.') {
        return false;
    }
    match mode {
        NetworkMode::Cloud => true,
        NetworkMode::LoopbackOnly => {
            bare.eq_ignore_ascii_case("localhost")
                || bare.parse::<IpAddr>().is_ok_and(is_exact_loopback_ip)
        }
        NetworkMode::LanOnly => {
            if bare.eq_ignore_ascii_case("localhost") {
                return true;
            }
            if let Ok(ip) = bare.parse::<IpAddr>() {
                return is_lan_or_loopback_ip(ip)
                    || (allow_link_local_v6
                        && matches!(ip, IpAddr::V6(v6) if is_link_local_ipv6(v6)));
            }
            let lower = bare.to_ascii_lowercase();
            if is_disallowed_lan_hostname(&lower) || lower.contains("..") {
                return false;
            }
            if lower.len() > ".local".len() && lower.ends_with(".local") {
                return !lower.starts_with('.')
                    && lower
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-');
            }
            if lower.len() > ".internal".len() && lower.ends_with(".internal") {
                return !lower.starts_with('.')
                    && lower
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-');
            }
            is_valid_single_label_hostname(&lower)
        }
    }
}

fn validate_update_url(
    raw: &str,
    label: &str,
    require_prefix_slash: bool,
) -> Result<tauri::Url, String> {
    let cleaned = clean_text(raw, MAX_UPDATE_URL_BYTES, label)?;
    if cleaned.is_empty() {
        return Err(format!("{label} 값이 비어 있습니다."));
    }
    if !cleaned.starts_with("https://")
        || !cleaned.bytes().all(|b| b.is_ascii_graphic())
        || cleaned.contains(['\\', '#', '@'])
    {
        return Err(format!(
            "{label} 값은 자격 증명·공백 없는 https:// 주소여야 합니다."
        ));
    }
    if require_prefix_slash
        && (!cleaned.ends_with('/') || cleaned.split('/').any(|seg| seg == ".."))
    {
        return Err(format!(
            "{label} 값은 '..' 없이 '/'로 끝나는 https:// 접두사여야 합니다."
        ));
    }
    let parsed = tauri::Url::parse(&cleaned)
        .map_err(|_| format!("{label} 주소 형식이 올바르지 않습니다."))?;
    if parsed.scheme() != "https"
        || parsed.host_str().is_none_or(str::is_empty)
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.fragment().is_some()
        || (require_prefix_slash && parsed.query().is_some())
    {
        return Err(format!("{label} 주소 형식이 올바르지 않습니다."));
    }
    Ok(parsed)
}

fn validate_update_pubkey(raw: &str) -> Result<String, String> {
    let cleaned = clean_text(raw, MAX_UPDATE_PUBKEY_BYTES, "업데이트 공개키")?;
    if !cleaned.starts_with(MINISIGN_PUBKEY_PREFIX)
        || !cleaned.bytes().all(|b| b.is_ascii_graphic())
        || base64_codec::decode(&cleaned).is_none()
    {
        return Err("업데이트 공개키 형식이 올바르지 않습니다.".to_string());
    }
    Ok(cleaned)
}

fn clean_text(raw: &str, max: usize, label: &str) -> Result<String, String> {
    if raw.chars().any(char::is_control) {
        return Err(format!("{label}에 허용되지 않는 제어 문자가 있습니다."));
    }
    let trimmed = raw.trim();
    if trimmed.len() > max {
        return Err(format!("{label} 크기가 허용 상한({max} B)을 초과했습니다."));
    }
    Ok(trimmed.to_string())
}

fn valid_provider_id(raw: &str) -> bool {
    matches!(
        raw,
        "openai"
            | "anthropic"
            | "google"
            | "deepseek"
            | "openrouter"
            | "mistral"
            | "groq"
            | "xai"
            | "azure_openai"
            | "azure"
            | "ollama"
            | "lmstudio"
            | "remote_https"
            | "local_http"
    )
}

fn validate_base_url(provider: &str, raw: &str) -> Result<String, String> {
    let url = clean_text(raw, 2_048, "엔드포인트 URL")?;
    if url.is_empty() {
        return Ok(String::new());
    }
    if url
        .bytes()
        .any(|b| b <= 0x20 || b == 0x7f || b == b'\\' || b == b'%')
    {
        return Err("엔드포인트 URL에 허용되지 않는 문자가 있습니다.".to_string());
    }
    if url.contains('#') || url.contains('@') {
        return Err("엔드포인트 URL에는 프래그먼트·자격 증명을 넣을 수 없습니다.".to_string());
    }
    let base_part = match url.split_once('?') {
        Some((head, query)) => {
            consorsoffice_app::copilot::ssrf::validate_endpoint_query(query)
                .map_err(|err| err.to_string())?;
            head
        }
        None => url.as_str(),
    };
    let is_local = matches!(provider, "ollama" | "lmstudio" | "local_http");
    let loopback_http = base_part
        .strip_prefix("http://127.0.0.1:")
        .or_else(|| base_part.strip_prefix("http://[::1]:"))
        .is_some_and(|rest| {
            let port = rest.split('/').next().unwrap_or("");
            !port.is_empty()
                && port.len() <= 5
                && port.bytes().all(|b| b.is_ascii_digit())
                && port.parse::<u16>().is_ok_and(|p| p > 0)
        });
    if is_local {
        if !loopback_http {
            return Err("로컬 제공자 URL은 포트가 있는 http://127.0.0.1:<포트> 또는 http://[::1]:<포트>여야 합니다.".to_string());
        }
    } else if !base_part.starts_with("https://") {
        return Err("원격 제공자 URL은 https://로 시작해야 합니다.".to_string());
    }
    Ok(url)
}

fn validate_host_pattern(raw: &str) -> Result<String, String> {
    let host = clean_text(raw, MAX_HOST_BYTES, "허용 호스트")?.to_ascii_lowercase();
    if host.is_empty()
        || host.len() > MAX_HOST_BYTES
        || host.contains(['/', '\\', '@', '?', '#', ' '])
        || (host.parse::<IpAddr>().is_err()
            && !host
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-'))
        || host.starts_with('.')
        || host.ends_with('.')
    {
        return Err("허용 호스트 목록에 올바르지 않은 호스트가 있습니다.".to_string());
    }
    Ok(host)
}

fn read_policy_file(path: &Path) -> Result<PolicyFile, String> {
    let meta =
        fs::symlink_metadata(path).map_err(|_| "기업 정책 파일을 읽을 수 없습니다.".to_string())?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err("기업 정책 파일은 심볼릭 링크가 아닌 일반 파일이어야 합니다.".to_string());
    }
    if meta.len() > MAX_POLICY_BYTES as u64 {
        return Err("기업 정책 파일 크기가 허용 상한(64 KiB)을 초과했습니다.".to_string());
    }
    let bytes = fs::read(path).map_err(|_| "기업 정책 파일을 읽을 수 없습니다.".to_string())?;
    if bytes.len() > MAX_POLICY_BYTES {
        return Err("기업 정책 파일 크기가 허용 상한(64 KiB)을 초과했습니다.".to_string());
    }
    let text =
        String::from_utf8(bytes).map_err(|_| "기업 정책 파일이 UTF-8이 아닙니다.".to_string())?;
    if text.trim().is_empty() {
        return Ok(PolicyFile::default());
    }
    let parsed: PolicyFile = serde_json::from_str(&text)
        .map_err(|_| "기업 정책 파일 형식이 올바르지 않습니다.".to_string())?;
    if parsed.schema_version != 1 {
        return Err("기업 정책 파일은 schemaVersion 1만 지원합니다.".to_string());
    }
    Ok(parsed)
}

fn validate_ca_bundle_path(raw: &str) -> Result<Option<PathBuf>, String> {
    let cleaned = clean_text(raw, 2_048, "CA 인증서 번들 경로")?;
    if cleaned.is_empty() {
        return Ok(None);
    }
    let path = PathBuf::from(cleaned);
    let meta = fs::symlink_metadata(&path)
        .map_err(|_| "CA 인증서 번들을 읽을 수 없습니다.".to_string())?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err("CA 인증서 번들은 심볼릭 링크가 아닌 일반 파일이어야 합니다.".to_string());
    }
    if meta.len() > MAX_CA_BUNDLE_BYTES as u64 {
        return Err("CA 인증서 번들 크기가 허용 상한(1 MiB)을 초과했습니다.".to_string());
    }
    Ok(Some(path))
}

/// Loads the effective policy, prioritizing an OS administrator-managed policy file over
/// user-writable locations and environment overrides.
pub fn load_enterprise_policy(
    env: &EnterpriseEnv,
    app_data_dir: Option<&Path>,
) -> Result<EnterprisePolicy, String> {
    let admin_path = os_admin_policy_path();
    load_enterprise_policy_with_admin_path(env, app_data_dir, Some(&admin_path))
}

pub(crate) fn load_enterprise_policy_with_admin_path(
    env: &EnterpriseEnv,
    app_data_dir: Option<&Path>,
    admin_policy_path: Option<&Path>,
) -> Result<EnterprisePolicy, String> {
    let mut policy = EnterprisePolicy::default();
    let mut file_policy = PolicyFile::default();
    let mut used_file = false;
    let mut admin_locked = false;

    if let Some(admin_path) = admin_policy_path {
        match fs::symlink_metadata(admin_path) {
            Ok(_) => {
                file_policy = read_policy_file(admin_path)?;
                used_file = true;
                admin_locked = true;
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => {
                return Err("운영체제 관리자 정책 파일을 확인할 수 없습니다.".to_string());
            }
        }
    }

    let empty_env = EnterpriseEnv::default();
    let env = if admin_locked { &empty_env } else { env };

    if !admin_locked {
        let explicit_path = env
            .policy_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let file_path: Option<PathBuf> = match explicit_path {
            Some(raw) => Some(PathBuf::from(clean_text(
                raw,
                2_048,
                "기업 정책 파일 경로",
            )?)),
            None => app_data_dir
                .map(|dir| dir.join(POLICY_FILE_NAME))
                .filter(|path| path.exists()),
        };
        if let Some(path) = file_path {
            file_policy = read_policy_file(&path)?;
            used_file = true;
        }
    }
    policy.admin_locked = admin_locked;

    // Copilot policy: environment overrides file values.
    let provider = env
        .copilot_provider
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .or_else(|| {
            let p = file_policy.copilot.provider.trim();
            (!p.is_empty()).then(|| p.to_string())
        });
    if let Some(p) = &provider {
        let p = clean_text(p, 64, "코파일럿 제공자")?.to_ascii_lowercase();
        if !valid_provider_id(&p) {
            return Err("기업 정책의 코파일럿 제공자 식별자가 올바르지 않습니다.".to_string());
        }
        policy.copilot.provider = Some(p);
    }
    let provider_for_url = policy
        .copilot
        .provider
        .clone()
        .unwrap_or_else(|| "remote_https".to_string());
    let base_url = env
        .copilot_base_url
        .as_deref()
        .map(ToOwned::to_owned)
        .or_else(|| Some(file_policy.copilot.base_url.clone()).filter(|s| !s.trim().is_empty()));
    if let Some(raw) = base_url {
        let url = validate_base_url(&provider_for_url, &raw)?;
        if !url.is_empty() {
            policy.copilot.base_url = Some(url);
        }
    }
    let model = env
        .copilot_model
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .or_else(|| {
            let m = file_policy.copilot.model.trim();
            (!m.is_empty()).then(|| m.to_string())
        });
    if let Some(raw) = model {
        let cleaned = clean_text(&raw, 256, "코파일럿 모델")?;
        if cleaned.is_empty() || cleaned.chars().any(char::is_whitespace) {
            return Err("기업 정책의 코파일럿 모델 이름이 올바르지 않습니다.".to_string());
        }
        policy.copilot.model = Some(cleaned);
    }
    policy.copilot.lock_provider = file_policy.copilot.lock_provider;
    if file_policy.copilot.lock_provider
        && (policy.copilot.provider.is_none()
            || policy.copilot.base_url.is_none()
            || policy.copilot.model.is_none())
    {
        return Err("잠긴 기업 정책에는 제공자·엔드포인트·모델이 모두 필요합니다.".to_string());
    }
    if file_policy.copilot.allowed_hosts.len() > MAX_ALLOWED_HOSTS {
        return Err("허용 호스트 목록 개수가 상한을 초과했습니다.".to_string());
    }
    for raw in &file_policy.copilot.allowed_hosts {
        let host = validate_host_pattern(raw)?;
        if !policy.copilot.allowed_hosts.contains(&host) {
            policy.copilot.allowed_hosts.push(host);
        }
    }
    if let Some(managed_url) = &policy.copilot.base_url {
        if let Some(host) = url_host(managed_url) {
            if !policy.copilot.allowed_hosts.is_empty()
                && !policy.copilot.allowed_hosts.contains(&host)
            {
                return Err("허용 호스트 목록에 관리 엔드포인트 호스트가 없습니다.".to_string());
            }
        }
    }

    let file_pii_mode = PiiMode::parse(file_policy.copilot.pii_mode.trim()).ok_or_else(|| {
        "기업 정책의 piiMode는 optional, mandatory, block_egress 중 하나여야 합니다.".to_string()
    })?;
    policy.copilot.pii_mode = match env
        .copilot_pii_mode
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => {
            let env_mode = PiiMode::parse(raw).ok_or_else(|| {
                "기업 정책의 piiMode는 optional, mandatory, block_egress 중 하나여야 합니다."
                    .to_string()
            })?;
            if used_file && pii_mode_rank(env_mode) < pii_mode_rank(file_pii_mode) {
                return Err(
                    "환경 변수는 기업 정책 파일의 개인정보 보호 수준(piiMode)을 완화할 수 없습니다."
                        .to_string(),
                );
            }
            env_mode
        }
        None => file_pii_mode,
    };

    policy.copilot.require_zdr = match env
        .copilot_require_zdr
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => {
            let env_zdr = parse_env_bool(raw, "requireZdr")?;
            if used_file && file_policy.copilot.require_zdr && !env_zdr {
                return Err(
                    "환경 변수는 기업 정책 파일의 ZDR 요구(requireZdr)를 해제할 수 없습니다."
                        .to_string(),
                );
            }
            env_zdr
        }
        None => file_policy.copilot.require_zdr,
    };

    let raw_zdr_hosts: Vec<String> = match env
        .copilot_zdr_attested_hosts
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => raw
            .split([',', ' ', '\t', '\n'])
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .collect(),
        None => file_policy.copilot.zdr_attested_hosts.clone(),
    };
    if raw_zdr_hosts.len() > MAX_ALLOWED_HOSTS {
        return Err("ZDR 인증 호스트 목록 개수가 상한을 초과했습니다.".to_string());
    }
    for raw in &raw_zdr_hosts {
        let host = validate_host_pattern(raw)?;
        if is_google_ai_studio_host(&host) {
            return Err(
                "generativelanguage.googleapis.com은 ZDR 인증 호스트로 등록할 수 없습니다."
                    .to_string(),
            );
        }
        if !policy.copilot.zdr_attested_hosts.contains(&host) {
            policy.copilot.zdr_attested_hosts.push(host);
        }
    }

    let file_network_mode = NetworkMode::parse(file_policy.network.network_mode.trim())
        .ok_or_else(|| {
            "기업 정책의 networkMode는 cloud, lan_only, loopback_only 중 하나여야 합니다."
                .to_string()
        })?;
    policy.network_mode = match env
        .network_mode
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => {
            let env_mode = NetworkMode::parse(raw).ok_or_else(|| {
                "기업 정책의 networkMode는 cloud, lan_only, loopback_only 중 하나여야 합니다."
                    .to_string()
            })?;
            if used_file && network_mode_rank(env_mode) < network_mode_rank(file_network_mode) {
                return Err(
                    "환경 변수는 기업 정책 파일의 네트워크 분리 수준(networkMode)을 완화할 수 없습니다."
                        .to_string(),
                );
            }
            env_mode
        }
        None => file_network_mode,
    };

    let audit_enabled = match env
        .audit_log_enabled
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => {
            let env_enabled = parse_env_bool(raw, "auditLog.enabled")?;
            if used_file && file_policy.audit_log.enabled && !env_enabled {
                return Err(
                    "환경 변수는 기업 정책 파일의 감사 로그(auditLog.enabled)를 끌 수 없습니다."
                        .to_string(),
                );
            }
            env_enabled
        }
        None => file_policy.audit_log.enabled,
    };
    policy.audit_log = AuditLogConfig {
        enabled: audit_enabled,
        max_file_bytes: file_policy.audit_log.max_file_bytes,
        max_files: file_policy.audit_log.max_files,
    }
    .validate()?;

    let mcp_forbid_allow = match env
        .mcp_forbid_allow
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => {
            let env_forbid = parse_env_bool(raw, "mcp.forbidAllow")?;
            if used_file && file_policy.mcp.forbid_allow && !env_forbid {
                return Err(
                    "환경 변수는 기업 정책 파일의 MCP 자동 허용 금지(mcp.forbidAllow)를 해제할 수 없습니다."
                        .to_string(),
                );
            }
            env_forbid
        }
        None => file_policy.mcp.forbid_allow,
    };
    if file_policy.mcp.allowed_server_ids.len() > MAX_MCP_ALLOWED_SERVERS {
        return Err("기업 정책의 허용 MCP 서버 목록 개수가 상한을 초과했습니다.".to_string());
    }
    let mut mcp_allowed_servers = Vec::with_capacity(file_policy.mcp.allowed_server_ids.len());
    for raw in &file_policy.mcp.allowed_server_ids {
        let id = clean_text(raw, 64, "허용 MCP 서버 ID")?;
        if id.is_empty()
            || !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        {
            return Err("기업 정책의 허용 MCP 서버 ID 형식이 올바르지 않습니다.".to_string());
        }
        if !mcp_allowed_servers.contains(&id) {
            mcp_allowed_servers.push(id);
        }
    }
    if file_policy.mcp.denied_tools.len() > MAX_MCP_DENIED_TOOLS {
        return Err("기업 정책의 차단 MCP 도구 목록 개수가 상한을 초과했습니다.".to_string());
    }
    let mut mcp_denied_tools = Vec::with_capacity(file_policy.mcp.denied_tools.len());
    for raw in &file_policy.mcp.denied_tools {
        let spec = clean_text(raw, 192, "차단 MCP 도구")?;
        let Some((sid, tname)) = spec.split_once(':') else {
            return Err(
                "기업 정책의 차단 MCP 도구는 '<serverId>:<toolName>' 형식이어야 합니다."
                    .to_string(),
            );
        };
        let sid = sid.trim();
        let tname = tname.trim();
        if sid.is_empty() || tname.is_empty() {
            return Err(
                "기업 정책의 차단 MCP 도구는 '<serverId>:<toolName>' 형식이어야 합니다."
                    .to_string(),
            );
        }
        let pair = (sid.to_string(), tname.to_string());
        if !mcp_denied_tools.contains(&pair) {
            mcp_denied_tools.push(pair);
        }
    }
    policy.mcp = EnterpriseMcpPolicy {
        forbid_allow: mcp_forbid_allow,
        allowed_server_ids: mcp_allowed_servers,
        denied_tools: mcp_denied_tools,
    };

    let allow_updates = match env
        .allow_updates
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => {
            let env_allow = parse_env_bool(raw, "updates.allowUpdates")?;
            if used_file && !file_policy.updates.allow_updates && env_allow {
                return Err(
                    "환경 변수는 기업 정책 파일의 업데이트 비활성화(updates.allowUpdates)를 해제할 수 없습니다."
                        .to_string(),
                );
            }
            env_allow
        }
        None => file_policy.updates.allow_updates,
    };
    let manifest_parsed = file_policy
        .updates
        .manifest_url
        .as_deref()
        .map(|raw| validate_update_url(raw, "업데이트 매니페스트 URL", false))
        .transpose()?;
    let releases_api_parsed = file_policy
        .updates
        .releases_api_url
        .as_deref()
        .map(|raw| validate_update_url(raw, "업데이트 확인 URL", false))
        .transpose()?;
    let download_prefix_parsed = file_policy
        .updates
        .download_prefix
        .as_deref()
        .map(|raw| validate_update_url(raw, "업데이트 다운로드 접두사", true))
        .transpose()?;
    if let (Some(manifest), Some(prefix)) = (&manifest_parsed, &download_prefix_parsed) {
        if manifest.origin() != prefix.origin() {
            return Err(
                "업데이트 다운로드 접두사는 매니페스트 URL과 같은 출처여야 합니다.".to_string(),
            );
        }
    }
    let pubkey = file_policy
        .updates
        .pubkey
        .as_deref()
        .map(validate_update_pubkey)
        .transpose()?;
    policy.updates = UpdatePolicy {
        allow_updates,
        manifest_url: manifest_parsed.map(|u| u.to_string()),
        releases_api_url: releases_api_parsed.map(|u| u.to_string()),
        download_prefix: download_prefix_parsed.map(|u| u.to_string()),
        pubkey,
    };

    // Network policy: explicit env proxy > policy file > standard proxy env variables.
    let explicit_proxy = env
        .proxy_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            let p = file_policy.network.proxy_url.trim();
            (!p.is_empty()).then(|| p.to_string())
        });
    policy.proxy_from_admin = explicit_proxy.is_some();
    let https_proxy = explicit_proxy.clone().or_else(|| {
        env.https_proxy
            .clone()
            .or_else(|| env.all_proxy.clone())
            .filter(|s| !s.trim().is_empty())
    });
    let http_proxy = explicit_proxy.or_else(|| {
        env.http_proxy
            .clone()
            .or_else(|| env.all_proxy.clone())
            .filter(|s| !s.trim().is_empty())
    });
    if let Some(raw) = &https_proxy {
        let _ = parse_proxy_url(raw)?;
        policy.https_proxy = Some(raw.clone());
    }
    if let Some(raw) = &http_proxy {
        let _ = parse_proxy_url(raw)?;
        policy.http_proxy = Some(raw.clone());
    }
    let mut no_proxy: Vec<String> = file_policy
        .network
        .no_proxy
        .iter()
        .map(|s| clean_text(s, MAX_HOST_BYTES, "프록시 제외 대상"))
        .collect::<Result<Vec<_>, _>>()?
        .into_iter()
        .filter(|s| !s.is_empty())
        .collect();
    if let Some(raw) = &env.no_proxy {
        no_proxy.extend(
            raw.split([',', ' ', '\t', '\n'])
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string),
        );
    }
    if no_proxy.len() > MAX_NO_PROXY_ENTRIES {
        return Err("프록시 제외 대상 개수가 상한을 초과했습니다.".to_string());
    }
    no_proxy.sort();
    no_proxy.dedup();
    policy.no_proxy = no_proxy;

    let ca_bundle = env
        .ca_bundle_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            let p = file_policy.network.ca_bundle_path.trim();
            (!p.is_empty()).then(|| p.to_string())
        });
    if let Some(raw) = ca_bundle {
        policy.ca_bundle_path = validate_ca_bundle_path(&raw)?;
    }

    policy.source = if used_file {
        PolicySource::File
    } else if policy.has_any_config() {
        PolicySource::Environment
    } else {
        PolicySource::None
    };
    Ok(policy)
}

fn pii_mode_rank(mode: PiiMode) -> u8 {
    match mode {
        PiiMode::Optional => 0,
        PiiMode::Mandatory => 1,
        PiiMode::BlockEgress => 2,
    }
}

fn network_mode_rank(mode: NetworkMode) -> u8 {
    match mode {
        NetworkMode::Cloud => 0,
        NetworkMode::LanOnly => 1,
        NetworkMode::LoopbackOnly => 2,
    }
}

fn parse_env_bool(raw: &str, label: &str) -> Result<bool, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "true" | "1" => Ok(true),
        "false" | "0" => Ok(false),
        _ => Err(format!(
            "기업 정책의 {label} 값이 올바르지 않습니다 (true/false 또는 1/0만 허용)."
        )),
    }
}

fn url_host(url: &str) -> Option<String> {
    let rest = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))?;
    let authority = rest.split(['/', '?', '#']).next()?;
    let authority = authority.rsplit('@').next().unwrap_or(authority);
    if let Some(inner) = authority.strip_prefix('[') {
        let host = inner.split(']').next()?;
        return Some(host.to_ascii_lowercase());
    }
    let host = authority.split(':').next()?;
    (!host.is_empty()).then(|| host.to_ascii_lowercase())
}

pub fn parse_proxy_url(raw: &str) -> Result<ProxyEndpoint, String> {
    let url = clean_text(raw, MAX_PROXY_URL_BYTES, "프록시 URL")?;
    let Some(rest) = url.strip_prefix("http://") else {
        return Err("프록시 URL은 http://호스트:포트 형식이어야 합니다.".to_string());
    };
    if rest.is_empty()
        || rest.bytes().any(|b| b <= 0x20 || b == 0x7f || b == b'\\')
        || rest.contains(['?', '#'])
    {
        return Err("프록시 URL 형식이 올바르지 않습니다.".to_string());
    }
    let (authority, path) = match rest.find('/') {
        Some(idx) => (&rest[..idx], &rest[idx..]),
        None => (rest, ""),
    };
    if !path.is_empty() && path != "/" {
        return Err("프록시 URL에는 경로를 넣을 수 없습니다.".to_string());
    }
    let (userinfo, hostport) = match authority.rsplit_once('@') {
        Some((info, hp)) => (Some(info), hp),
        None => (None, authority),
    };
    if hostport.is_empty() {
        return Err("프록시 URL에 호스트가 없습니다.".to_string());
    }
    let (host, port) = if let Some(after_open) = hostport.strip_prefix('[') {
        let Some(close) = after_open.find(']') else {
            return Err("프록시 IPv6 주소 형식이 올바르지 않습니다.".to_string());
        };
        let host = &after_open[..close];
        if host.parse::<Ipv6Addr>().is_err() {
            return Err("프록시 IPv6 주소가 올바르지 않습니다.".to_string());
        }
        let tail = &after_open[close + 1..];
        let port = if let Some(p) = tail.strip_prefix(':') {
            parse_port(p)?
        } else {
            return Err("프록시 URL에는 포트가 필요합니다.".to_string());
        };
        (host.to_string(), port)
    } else {
        let (host, port) = match hostport.rsplit_once(':') {
            Some((h, p)) => (h, parse_port(p)?),
            None => {
                return Err("프록시 URL에는 포트가 필요합니다.".to_string());
            }
        };
        if host.is_empty()
            || host.len() > MAX_HOST_BYTES
            || !host
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-' || b == b'_')
            || host.starts_with('.')
            || host.ends_with('.')
        {
            return Err("프록시 호스트가 올바르지 않습니다.".to_string());
        }
        (host.to_string(), port)
    };
    let authorization = match userinfo {
        Some(info) if !info.is_empty() => {
            if info.chars().any(char::is_control) {
                return Err("프록시 자격 증명에 제어 문자가 있습니다.".to_string());
            }
            Some(format!("Basic {}", base64_codec::encode(info.as_bytes())))
        }
        _ => None,
    };
    Ok(ProxyEndpoint {
        host,
        port,
        authorization,
    })
}

fn parse_port(raw: &str) -> Result<u16, String> {
    if raw.is_empty()
        || raw.len() > 5
        || raw.starts_with('0')
        || !raw.bytes().all(|b| b.is_ascii_digit())
    {
        return Err("프록시 포트 번호가 올바르지 않습니다.".to_string());
    }
    let port = raw
        .parse::<u16>()
        .map_err(|_| "프록시 포트 번호가 올바르지 않습니다.".to_string())?;
    if port == 0 {
        return Err("프록시 포트 번호가 올바르지 않습니다.".to_string());
    }
    Ok(port)
}

fn no_proxy_matches(patterns: &[String], host: &str, port: u16) -> bool {
    let target = host.to_ascii_lowercase();
    let bare = strip_ipv6_brackets(&target);
    for raw in patterns {
        let entry = raw.trim().to_ascii_lowercase();
        if entry.is_empty() {
            continue;
        }
        if entry == "*" {
            return true;
        }
        // Optional host:port form (literal IPv6 excluded from port splitting).
        let (host_pat, port_pat) = if entry.starts_with('[') {
            match entry.find(']') {
                Some(close) if entry[close + 1..].starts_with(':') => (
                    entry[1..close].to_string(),
                    entry[close + 2..].parse::<u16>().ok(),
                ),
                _ => (entry.trim_matches(['[', ']']).to_string(), None),
            }
        } else if entry.matches(':').count() == 1 {
            match entry.split_once(':') {
                Some((h, p)) => match p.parse::<u16>() {
                    Ok(port_value) => (h.to_string(), Some(port_value)),
                    Err(_) => (entry.clone(), None),
                },
                None => (entry.clone(), None),
            }
        } else {
            (entry.clone(), None)
        };
        if let Some(required_port) = port_pat {
            if required_port != port {
                continue;
            }
        }
        if let Some((network, bits)) = parse_ipv4_cidr(&host_pat) {
            if let Ok(ip) = bare.parse::<Ipv4Addr>() {
                if ipv4_in_network(ip, network, bits) {
                    return true;
                }
            }
            continue;
        }
        if host_pat == bare {
            return true;
        }
        let suffix = host_pat.strip_prefix('.').unwrap_or(&host_pat);
        if bare.ends_with(&format!(".{suffix}")) {
            return true;
        }
    }
    false
}

fn parse_ipv4_cidr(raw: &str) -> Option<(Ipv4Addr, u8)> {
    let (addr, bits) = raw.split_once('/')?;
    let ip = addr.parse::<Ipv4Addr>().ok()?;
    let bits = bits.parse::<u8>().ok()?;
    (bits <= 32).then_some((ip, bits))
}

fn ipv4_in_network(ip: Ipv4Addr, network: Ipv4Addr, bits: u8) -> bool {
    let mask = if bits == 0 {
        0
    } else {
        u32::MAX << (32 - u32::from(bits))
    };
    (u32::from(ip) & mask) == (u32::from(network) & mask)
}

/// Builds an OS TLS connector, adding the policy CA bundle roots when configured.
pub fn build_tls_connector(policy: &EnterprisePolicy) -> Result<native_tls::TlsConnector, String> {
    let mut builder = native_tls::TlsConnector::builder();
    if let Some(path) = &policy.ca_bundle_path {
        let bytes = fs::read(path).map_err(|_| "CA 인증서 번들을 읽을 수 없습니다.".to_string())?;
        if bytes.len() > MAX_CA_BUNDLE_BYTES {
            return Err("CA 인증서 번들 크기가 허용 상한(1 MiB)을 초과했습니다.".to_string());
        }
        let pem = std::str::from_utf8(&bytes)
            .map_err(|_| "CA 인증서 번들이 PEM 텍스트가 아닙니다.".to_string())?;
        let mut count = 0usize;
        for chunk in pem.split("-----BEGIN CERTIFICATE-----").skip(1) {
            let Some(pem_body) = chunk.find("-----END CERTIFICATE-----") else {
                return Err("CA 인증서 번들에 종료 표시가 없는 인증서가 있습니다.".to_string());
            };
            let cert_pem = format!(
                "-----BEGIN CERTIFICATE-----{}{}",
                &chunk[..pem_body],
                "-----END CERTIFICATE-----\n"
            );
            let cert = native_tls::Certificate::from_pem(cert_pem.as_bytes())
                .map_err(|_| "CA 인증서 번들의 인증서를 해석하지 못했습니다.".to_string())?;
            builder.add_root_certificate(cert);
            count += 1;
            if count > MAX_CA_CERTS {
                return Err("CA 인증서 번들의 인증서 개수가 상한(32개)을 초과했습니다.".to_string());
            }
        }
        if count == 0 {
            return Err("CA 인증서 번들에 PEM 인증서가 없습니다.".to_string());
        }
    }
    builder
        .build()
        .map_err(|_| "시스템 TLS 연결을 초기화하지 못했습니다.".to_string())
}

static RUNTIME_POLICY: OnceLock<Result<EnterprisePolicy, String>> = OnceLock::new();

/// Initializes the process policy. Called by the shell once at setup.
pub fn init_runtime(app_data_dir: Option<&Path>) -> Result<EnterprisePolicy, String> {
    let env = EnterpriseEnv::from_process();
    let loaded = load_enterprise_policy(&env, app_data_dir);
    let _ = RUNTIME_POLICY.set(loaded.clone());
    loaded
}

/// The process policy loaded once; falls back to environment-only loading in tests/binary entry points.
pub fn runtime_policy() -> Result<EnterprisePolicy, String> {
    if let Some(cached) = RUNTIME_POLICY.get() {
        return cached.clone();
    }
    let env = EnterpriseEnv::from_process();
    load_enterprise_policy(&env, None)
}

#[cfg(test)]
#[path = "enterprise_policy_tests.rs"]
mod tests;
