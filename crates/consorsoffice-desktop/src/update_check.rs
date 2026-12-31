//! Update notice and signed install (PD-103).
//!
//! After the app has started (never in the smoke run) it asks the public GitHub releases API for the
//! latest release at most once a day. When that release is a newer, final `x.y.z` version, the page
//! shows a small card (the reference app's "update notice") with a button that installs it and
//! restarts the app (`update_install.rs`: signed package, refused while a window has unsaved
//! changes) and a button that opens the release page in the default browser, the way to update when
//! the signed install is unavailable or fails (a debug build, a platform entry missing from the
//! release, a failed download or signature check). Every updatable bundle (AppImage, deb, rpm, NSIS,
//! macOS app archive) is signed and listed in `latest.json` by `scripts/release-assets.mjs`.
//!
//! Privacy and safety:
//! * The request carries no information about the user or the document; the only identifying text is
//!   the user agent `ConsorsOffice/<version>`.
//! * The response is read with a hard size limit and only `tag_name`, `html_url` and the draft and
//!   pre-release flags are used. The page never supplies a URL: "open the release page" opens the
//!   URL Rust stored, and that URL must start with the project's releases address.
//! * The time of the last check and the on/off switch live in one small record in the app data
//!   folder, not in the page.
//!
//! The notice card follows the reference app `apps/studio-host/src/ui/update-notice.ts` (MIT, see
//! THIRD_PARTY_NOTICES.md); the install is `update_install.rs`.

use crate::save_file::write_document_bytes;
use crate::shell_caller::ShellCaller;
use crate::update_install::{InstallProgress, Phase, NOTHING_TO_INSTALL};
use serde::{Deserialize, Serialize};
use std::fmt::Write as _;
use std::io::{Read, Write};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, State};

pub const RELEASES_API: &str =
    "https://api.github.com/repos/AquilaXk/ConsorsOffice/releases/latest";
pub const RELEASE_URL_PREFIX: &str = "https://github.com/AquilaXk/ConsorsOffice/releases/";
/// Largest accepted API response (bytes).
pub const MAX_BODY_BYTES: u64 = 256 * 1024;
/// `Accept` header of the update request (the smoke run's fake server checks it).
pub const ACCEPT_HEADER: &str = "application/vnd.github+json";
/// Largest accepted record file (bytes).
const MAX_RECORD_BYTES: u64 = 64 * 1024;
const CHECK_INTERVAL_SECS: u64 = 86_400;
const HTTP_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_SINGLE_ADDR_CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const MULTI_ADDR_CONNECT_CAP: Duration = Duration::from_secs(3);
const MIN_ADDR_CONNECT_TIMEOUT: Duration = Duration::from_millis(500);
const MAX_URL_LEN: usize = 300;
/// A version part has at most nine digits, so it always fits a `u32` without overflow.
const MAX_PART_DIGITS: usize = 9;
const RECORD_FILE: &str = "update-check.json";

/// `[major, minor, patch]`.
pub type Version = [u32; 3];

/// One numeric part: 1 to nine digits, no leading zero (except `0` itself).
fn parse_part(digits: &[u8]) -> Option<u32> {
    if digits.is_empty()
        || digits.len() > MAX_PART_DIGITS
        || (digits.len() > 1 && digits[0] == b'0')
    {
        return None;
    }
    digits.iter().try_fold(0u32, |sum, &byte| {
        if !byte.is_ascii_digit() {
            return None;
        }
        sum.checked_mul(10)?.checked_add(u32::from(byte - b'0'))
    })
}

/// Parses `1.2.3` or `v1.2.3` (exactly three numeric parts). Anything else, including pre-release
/// and build suffixes, is not a final release and yields `None`. Works on bytes, no allocation.
pub fn parse_version(text: &[u8]) -> Option<Version> {
    let body = match text.split_first() {
        Some((b'v' | b'V', rest)) => rest,
        _ => text,
    };
    let mut parts = [0u32; 3];
    let mut count = 0usize;
    for part in body.split(|&byte| byte == b'.') {
        *parts.get_mut(count)? = parse_part(part)?;
        count += 1;
    }
    (count == parts.len()).then_some(parts)
}

/// The running build: its version numbers and whether it is a pre-release of them. Releases are
/// compared as semantic versions: `1.2.0-rc.1` is older than `1.2.0` and newer than `1.1.9`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Running {
    version: Version,
    prerelease: bool,
}

impl From<Version> for Running {
    fn from(version: Version) -> Self {
        Self {
            version,
            prerelease: false,
        }
    }
}

/// True when `candidate` (always a final release) is newer than the running build.
pub fn is_newer(candidate: Version, current: impl Into<Running>) -> bool {
    let current = current.into();
    candidate > current.version || (current.prerelease && candidate == current.version)
}

/// Whether `text` is a semantic pre-release part: dot-separated, non-empty identifiers of ASCII
/// letters, digits and hyphens.
fn is_prerelease_part(text: &[u8]) -> bool {
    text.split(|&byte| byte == b'.')
        .all(|id| !id.is_empty() && id.iter().all(|&b| b.is_ascii_alphanumeric() || b == b'-'))
}

/// The running build from the app's version text (the Tauri config version, which the release
/// build overrides with the tag): `1.2.3`, `1.2.3-rc.1` or either with `+build` metadata, which
/// does not take part in the order. Unparseable text counts as the final release `0.0.0`.
pub fn current_version(text: &str) -> Running {
    let without_build = text.split_once('+').map_or(text, |(version, _)| version);
    let (core, pre) = match without_build.split_once('-') {
        Some((core, pre)) => (core, Some(pre)),
        None => (without_build, None),
    };
    let version = parse_version(core.as_bytes());
    match (version, pre) {
        (Some(version), None) => version.into(),
        (Some(version), Some(pre)) if is_prerelease_part(pre.as_bytes()) => Running {
            version,
            prerelease: true,
        },
        _ => Running::from([0, 0, 0]),
    }
}

/// True for an address inside the project's releases page (no whitespace or control characters).
pub fn release_url_ok(url: &str) -> bool {
    url.len() <= MAX_URL_LEN
        && url.starts_with(RELEASE_URL_PREFIX)
        && url.bytes().all(|b| b.is_ascii_graphic())
}

fn same_origin(left: &str, right: &str) -> bool {
    match (tauri::Url::parse(left), tauri::Url::parse(right)) {
        (Ok(a), Ok(b)) => a.origin() == b.origin(),
        _ => false,
    }
}

/// Policy-aware release page validation: permits the default GitHub prefix or the configured
/// internal mirror origin, always requiring HTTPS without credentials and a host allowed by the
/// active `NetworkMode`.
pub fn release_url_ok_for_policy(
    url: &str,
    policy: &crate::enterprise_policy::EnterprisePolicy,
) -> bool {
    if url.len() > MAX_URL_LEN || !url.bytes().all(|b| b.is_ascii_graphic()) {
        return false;
    }
    let Ok(parsed) = tauri::Url::parse(url) else {
        return false;
    };
    if parsed.scheme() != "https"
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.fragment().is_some()
    {
        return false;
    }
    let Some(host) = parsed.host_str() else {
        return false;
    };
    if !crate::enterprise_policy::host_allowed_for_network_mode(host, policy.network_mode, false) {
        return false;
    }
    if release_url_ok(url) {
        return true;
    }
    policy
        .updates
        .releases_api_url
        .as_deref()
        .is_some_and(|api| same_origin(url, api))
        || policy
            .updates
            .download_prefix
            .as_deref()
            .is_some_and(|prefix| same_origin(url, prefix))
}

/// A newer release: its version text and release page.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Available {
    pub version: String,
    pub url: String,
}

#[derive(Deserialize)]
struct ReleaseJson {
    tag_name: String,
    html_url: String,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
}

/// Reads an API response: `Ok(Some(..))` for a newer final release, `Ok(None)` for anything else
/// that is well formed, `Err` for an oversized, malformed or unsafe response.
pub fn parse_release(
    body: &[u8],
    current: impl Into<Running>,
) -> Result<Option<Available>, String> {
    parse_release_with_policy(body, current, None)
}

/// Reads an API response using `policy` (when provided) to authorize an internal mirror's release
/// page origin and enforce `NetworkMode`.
pub fn parse_release_with_policy(
    body: &[u8],
    current: impl Into<Running>,
    policy: Option<&crate::enterprise_policy::EnterprisePolicy>,
) -> Result<Option<Available>, String> {
    if body.len() as u64 > MAX_BODY_BYTES {
        return Err("업데이트 확인 응답이 너무 큽니다.".to_string());
    }
    let release: ReleaseJson = serde_json::from_slice(body)
        .map_err(|_| "업데이트 확인 응답을 해석하지 못했습니다.".to_string())?;
    if release.draft || release.prerelease {
        return Ok(None);
    }
    let Some(version) = parse_version(release.tag_name.as_bytes()) else {
        return Ok(None);
    };
    if !is_newer(version, current.into()) {
        return Ok(None);
    }
    let url_ok = match policy {
        Some(policy) => release_url_ok_for_policy(&release.html_url, policy),
        None => release_url_ok(&release.html_url),
    };
    if !url_ok {
        return Err("업데이트 확인 응답의 주소가 올바르지 않습니다.".to_string());
    }
    Ok(Some(Available {
        version: format!("{}.{}.{}", version[0], version[1], version[2]),
        url: release.html_url,
    }))
}

fn default_enabled() -> bool {
    true
}

/// What is remembered between runs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UpdateRecord {
    /// Unix seconds of the last check attempt.
    #[serde(default)]
    pub last_check: u64,
    #[serde(default = "default_enabled")]
    pub enabled: bool,
    #[serde(default)]
    pub available: Option<Available>,
}

impl Default for UpdateRecord {
    fn default() -> Self {
        Self {
            last_check: 0,
            enabled: true,
            available: None,
        }
    }
}

impl UpdateRecord {
    /// A check is due once a day has passed; a time in the future (clock change) counts as due.
    pub fn is_due(&self, now: u64) -> bool {
        self.last_check > now || now - self.last_check >= CHECK_INTERVAL_SECS
    }

    /// Drops a remembered release that is not newer than `current` or whose address is not ours (the
    /// file may have been edited).
    fn sanitized_for_policy(
        mut self,
        current: Running,
        policy: Option<&crate::enterprise_policy::EnterprisePolicy>,
    ) -> Self {
        let keep = self.available.as_ref().is_some_and(|a| {
            let url_ok = match policy {
                Some(policy) => release_url_ok_for_policy(&a.url, policy),
                None => release_url_ok(&a.url),
            };
            parse_version(a.version.as_bytes()).is_some_and(|v| is_newer(v, current)) && url_ok
        });
        if !keep {
            self.available = None;
        }
        self
    }
}

fn read_record(
    path: &Path,
    current: Running,
    policy: Option<&crate::enterprise_policy::EnterprisePolicy>,
) -> UpdateRecord {
    let bytes = std::fs::File::open(path).ok().and_then(|file| {
        let mut buf = Vec::new();
        file.take(MAX_RECORD_BYTES + 1)
            .read_to_end(&mut buf)
            .ok()
            .map(|_| buf)
    });
    bytes
        .filter(|b| b.len() as u64 <= MAX_RECORD_BYTES)
        .and_then(|b| serde_json::from_slice::<UpdateRecord>(&b).ok())
        .unwrap_or_default()
        .sanitized_for_policy(current, policy)
}

/// What the page sees. `status` is `idle`, `checking`, `up-to-date`, `check-error`, `available`,
/// `downloading`, `installing`, `installed` (restart held for unsaved changes) or `error`
/// (`message` says why); the byte counts belong to `downloading`.
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateNoticeView {
    pub status: &'static str,
    pub version: Option<String>,
    pub enabled: bool,
    pub supported: bool,
    pub downloaded_bytes: Option<u64>,
    pub total_bytes: Option<u64>,
    pub message: Option<String>,
}

/// Session-only state of a user-initiated manual update check (PD-1156).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
enum ManualCheck {
    #[default]
    Idle,
    Checking,
    UpToDate,
    Available(Available),
    Failed(String),
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
struct ManualState {
    phase: ManualCheck,
    generation: u64,
}

/// The update state of the running app.
pub struct UpdateService {
    record: Mutex<UpdateRecord>,
    manual: Mutex<ManualState>,
    path: Option<PathBuf>,
    /// False in the smoke run and when there is no app data folder: nothing is checked or stored.
    active: bool,
    current: Running,
    current_text: String,
    /// The signed install in progress, if any (not stored: a restart starts clean).
    pub install: InstallProgress,
}

impl UpdateService {
    pub fn new(data_dir: Option<&Path>, active: bool, current: impl Into<Running>) -> Self {
        let current = current.into();
        let current_text = format!(
            "{}.{}.{}",
            current.version[0], current.version[1], current.version[2]
        );
        let path = data_dir.map(|dir| dir.join(RECORD_FILE));
        let policy_res = crate::enterprise_policy::runtime_policy();
        let record = match (&path, active) {
            (Some(path), true) => match &policy_res {
                Ok(policy) => read_record(path, current, Some(policy)),
                Err(_) => {
                    let mut record = read_record(path, current, None);
                    record.available = None;
                    record
                }
            },
            _ => UpdateRecord::default(),
        };
        Self {
            record: Mutex::new(record),
            manual: Mutex::new(ManualState::default()),
            path,
            active: active && data_dir.is_some(),
            current,
            current_text,
            install: InstallProgress::default(),
        }
    }

    /// Overrides the displayed running version string (e.g. preserving `-rc.1` pre-release suffixes).
    pub fn with_version_text(mut self, text: &str) -> Self {
        let trimmed = text.trim();
        if !trimmed.is_empty() {
            self.current_text = trimmed.to_string();
        }
        self
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, UpdateRecord> {
        self.record
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn lock_manual(&self) -> std::sync::MutexGuard<'_, ManualState> {
        self.manual
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn persist(&self, record: &UpdateRecord) {
        let Some(path) = self.path.as_ref().filter(|_| self.active) else {
            return;
        };
        if let Ok(bytes) = serde_json::to_vec(record) {
            if let Some(dir) = path.parent() {
                let _ = std::fs::create_dir_all(dir);
            }
            let _ = write_document_bytes(path, &bytes);
        }
    }

    fn shown_available(&self) -> Option<Available> {
        let policy_res = crate::enterprise_policy::runtime_policy();
        self.shown_available_with_policy(policy_res.as_ref().map_err(String::as_str))
    }

    pub(crate) fn shown_available_with_policy(
        &self,
        policy_res: Result<&crate::enterprise_policy::EnterprisePolicy, &str>,
    ) -> Option<Available> {
        if !self.active {
            return None;
        }
        let Ok(policy) = policy_res else {
            return None;
        };
        if policy.updates_blocked_by_policy() {
            return None;
        }
        let manual = self.lock_manual().phase.clone();
        let candidate = match manual {
            ManualCheck::Available(avail) => Some(avail),
            ManualCheck::Idle | ManualCheck::Failed(_) => {
                let record = self.lock();
                record
                    .available
                    .as_ref()
                    .filter(|_| record.enabled)
                    .cloned()
            }
            ManualCheck::Checking | ManualCheck::UpToDate => None,
        };
        candidate.filter(|a| release_url_ok_for_policy(&a.url, policy))
    }

    pub fn view(&self) -> UpdateNoticeView {
        let policy_res = crate::enterprise_policy::runtime_policy();
        self.view_with_policy(policy_res.as_ref().map_err(String::as_str))
    }

    pub(crate) fn view_with_policy(
        &self,
        policy_res: Result<&crate::enterprise_policy::EnterprisePolicy, &str>,
    ) -> UpdateNoticeView {
        let Ok(policy) = policy_res else {
            return UpdateNoticeView {
                status: "idle",
                version: None,
                enabled: false,
                supported: false,
                downloaded_bytes: None,
                total_bytes: None,
                message: None,
            };
        };
        if policy.updates_blocked_by_policy() {
            return UpdateNoticeView {
                status: "idle",
                version: None,
                enabled: false,
                supported: false,
                downloaded_bytes: None,
                total_bytes: None,
                message: None,
            };
        }
        let (enabled, record_available) = {
            let record = self.lock();
            let available = record
                .available
                .as_ref()
                .filter(|a| {
                    record.enabled && self.active && release_url_ok_for_policy(&a.url, policy)
                })
                .cloned();
            (record.enabled, available)
        };
        let manual = if self.active {
            self.lock_manual().phase.clone()
        } else {
            ManualCheck::Idle
        };
        let mut view = UpdateNoticeView {
            status: "idle",
            version: None,
            enabled,
            supported: self.active,
            downloaded_bytes: None,
            total_bytes: None,
            message: None,
        };
        match manual {
            ManualCheck::Checking => {
                view.status = "checking";
                view.version = Some(self.current_text.clone());
            }
            ManualCheck::UpToDate => {
                view.status = "up-to-date";
                view.version = Some(self.current_text.clone());
            }
            ManualCheck::Available(avail) => {
                if release_url_ok_for_policy(&avail.url, policy) {
                    view.status = "available";
                    view.version = Some(avail.version);
                }
            }
            ManualCheck::Failed(message) => {
                if let Some(avail) = record_available {
                    view.status = "available";
                    view.version = Some(avail.version);
                    view.message = Some(message);
                } else {
                    view.status = "check-error";
                    view.version = Some(self.current_text.clone());
                    view.message = Some(message);
                }
            }
            ManualCheck::Idle => {
                if let Some(avail) = record_available {
                    view.status = "available";
                    view.version = Some(avail.version);
                }
            }
        }
        match self.install.phase() {
            Phase::Idle => {}
            Phase::Downloading {
                version,
                downloaded,
                total,
            } => {
                view.status = "downloading";
                view.version = Some(version);
                view.downloaded_bytes = Some(downloaded);
                view.total_bytes = total;
                view.message = None;
            }
            Phase::Installing { version } => {
                view.status = "installing";
                view.version = Some(version);
                view.message = None;
            }
            Phase::Installed { version } => {
                view.status = "installed";
                view.version = Some(version);
                view.message = None;
            }
            Phase::Failed { version, message } => {
                view.status = "error";
                view.version = Some(version);
                view.message = Some(message);
            }
        }
        view
    }

    /// Starts the signed install of the release the notice shows; returns its version. Refused when
    /// no notice is shown, one install is running, or `unsaved` windows exist.
    pub fn begin_install(&self, unsaved: bool) -> Result<String, String> {
        let version = self
            .shown_available()
            .map(|available| available.version)
            .ok_or_else(|| NOTHING_TO_INSTALL.to_string())?;
        self.install.begin(&version, unsaved)?;
        Ok(version)
    }

    /// The release page to open, only while a notice is shown.
    pub fn release_url(&self) -> Option<String> {
        let policy_res = crate::enterprise_policy::runtime_policy();
        self.release_url_with_policy(policy_res.as_ref().map_err(String::as_str))
    }

    pub(crate) fn release_url_with_policy(
        &self,
        policy_res: Result<&crate::enterprise_policy::EnterprisePolicy, &str>,
    ) -> Option<String> {
        let policy = policy_res.ok()?;
        if policy.updates_blocked_by_policy() {
            return None;
        }
        self.shown_available_with_policy(Ok(policy))
            .filter(|a| release_url_ok_for_policy(&a.url, policy))
            .map(|a| a.url)
    }

    pub fn set_enabled(&self, enabled: bool) {
        if !self.active {
            return;
        }
        {
            let mut record = self.lock();
            record.enabled = enabled;
            self.persist(&record);
        }
        if !enabled {
            let mut manual = self.lock_manual();
            if matches!(
                manual.phase,
                ManualCheck::Available(_) | ManualCheck::Checking
            ) {
                manual.generation = manual.generation.wrapping_add(1);
                manual.phase = ManualCheck::Idle;
            }
        }
    }

    /// Runs one check if it is switched on and due. `fetch` returns the API response body, or `None`
    /// when the project has no release yet (the API answers 404), which clears any known notice. The
    /// time of the attempt is stored first, so a failing network is not retried more than once a day.
    pub fn check(
        &self,
        now: u64,
        fetch: impl FnOnce() -> Result<Option<Vec<u8>>, String>,
    ) -> Result<(), String> {
        let policy = crate::enterprise_policy::runtime_policy().map_err(|_| {
            crate::audit_log::record_security_event(
                "update.check",
                "updater",
                "blocked",
                "policy_error",
            );
            "기업 정책 설정을 확인하지 못해 업데이트 확인을 차단했습니다.".to_string()
        })?;
        if policy.updates_blocked_by_policy() {
            crate::audit_log::record_security_event(
                "update.check",
                "updater",
                "blocked",
                "policy_blocked",
            );
            return Err("기업 정책에 따라 업데이트 확인이 차단되었습니다.".to_string());
        }
        {
            let mut record = self.lock();
            if !self.active || !record.enabled || !record.is_due(now) {
                return Ok(());
            }
            record.last_check = now;
            self.persist(&record);
        }
        let fetch = || {
            fetch().inspect_err(|_| {
                crate::audit_log::record_security_event(
                    "update.check",
                    "updater",
                    "error",
                    "fetch_error",
                );
            })
        };
        let found = match fetch()? {
            Some(body) => match parse_release_with_policy(&body, self.current, Some(&policy)) {
                Ok(avail) => {
                    let detail = if avail.is_some() {
                        "available"
                    } else {
                        "up_to_date"
                    };
                    crate::audit_log::record_security_event(
                        "update.check",
                        "updater",
                        "ok",
                        detail,
                    );
                    avail
                }
                Err(err) => {
                    crate::audit_log::record_security_event(
                        "update.check",
                        "updater",
                        "error",
                        "parse_error",
                    );
                    return Err(err);
                }
            },
            None => {
                crate::audit_log::record_security_event(
                    "update.check",
                    "updater",
                    "ok",
                    "up_to_date",
                );
                None
            }
        };
        let mut record = self.lock();
        record.available = found;
        self.persist(&record);
        Ok(())
    }

    /// Begins a user-initiated manual update check (PD-1156). Returns `Ok(Some(generation))` when a
    /// new check should run, `Ok(None)` when a check or install/pending-restart is already active,
    /// or `Err` when update checks are unsupported in this environment.
    pub fn begin_manual_check(&self) -> Result<Option<u64>, String> {
        if !self.active {
            return Err("이 환경에서는 업데이트 확인을 지원하지 않습니다.".to_string());
        }
        if matches!(
            self.install.phase(),
            Phase::Downloading { .. } | Phase::Installing { .. } | Phase::Installed { .. }
        ) {
            return Ok(None);
        }
        let mut manual = self.lock_manual();
        if matches!(manual.phase, ManualCheck::Checking) {
            return Ok(None);
        }
        manual.generation = manual.generation.wrapping_add(1);
        manual.phase = ManualCheck::Checking;
        Ok(Some(manual.generation))
    }

    /// Records the outcome of a manual update check and updates the persisted cooldown timestamp.
    /// Manual UI state is updated only if `generation` still matches the active check.
    pub fn finish_manual_check(
        &self,
        now: u64,
        generation: u64,
        fetched: Result<Option<Vec<u8>>, String>,
    ) {
        if !self.active {
            return;
        }
        let (available_update, next_manual) = match crate::enterprise_policy::runtime_policy() {
            Err(_) => {
                crate::audit_log::record_security_event(
                    "update.check",
                    "updater",
                    "blocked",
                    "policy_error",
                );
                (
                    None,
                    ManualCheck::Failed(
                        "기업 정책 설정을 확인하지 못해 업데이트 확인을 차단했습니다.".to_string(),
                    ),
                )
            }
            Ok(policy) if policy.updates_blocked_by_policy() => {
                crate::audit_log::record_security_event(
                    "update.check",
                    "updater",
                    "blocked",
                    "policy_blocked",
                );
                (
                    None,
                    ManualCheck::Failed(
                        "기업 정책에 따라 업데이트 확인이 차단되었습니다.".to_string(),
                    ),
                )
            }
            Ok(policy) => match fetched {
                Ok(Some(body)) => {
                    match parse_release_with_policy(&body, self.current, Some(&policy)) {
                        Ok(Some(avail)) => {
                            crate::audit_log::record_security_event(
                                "update.check",
                                "updater",
                                "ok",
                                "available",
                            );
                            (Some(Some(avail.clone())), ManualCheck::Available(avail))
                        }
                        Ok(None) => {
                            crate::audit_log::record_security_event(
                                "update.check",
                                "updater",
                                "ok",
                                "up_to_date",
                            );
                            (Some(None), ManualCheck::UpToDate)
                        }
                        Err(err) => {
                            crate::audit_log::record_security_event(
                                "update.check",
                                "updater",
                                "error",
                                "parse_error",
                            );
                            (None, ManualCheck::Failed(err))
                        }
                    }
                }
                Ok(None) => {
                    crate::audit_log::record_security_event(
                        "update.check",
                        "updater",
                        "ok",
                        "up_to_date",
                    );
                    (Some(None), ManualCheck::UpToDate)
                }
                Err(err) => {
                    crate::audit_log::record_security_event(
                        "update.check",
                        "updater",
                        "error",
                        "fetch_error",
                    );
                    (None, ManualCheck::Failed(err))
                }
            },
        };
        {
            let mut record = self.lock();
            record.last_check = now;
            if let Some(available) = available_update {
                record.available = available;
            }
            self.persist(&record);
        }
        let mut manual = self.lock_manual();
        if manual.generation == generation {
            manual.phase = next_manual;
        }
    }
}

/// Message for every failure to get the release answer (the reason is never shown to the page).
const FETCH_FAILED: &str = "업데이트 정보를 가져오지 못했습니다.";

/// The user agent of the update request: the app's name and version, nothing about the user.
pub fn user_agent(app_version: &str) -> String {
    format!("ConsorsOffice/{app_version}")
}

/// True when `url` may be requested. `https_only` (the real check) allows `https` addresses only.
/// Without it (the smoke run's fake server, PD-103) only `http://127.0.0.1:<port>/...` is allowed:
/// the host is compared after URL parsing, so `127.0.0.1@evil.example` or `127.0.0.1.evil.example`
/// do not pass, and no address with a user name or password does.
fn url_allowed(url: &tauri::Url, https_only: bool) -> bool {
    if https_only {
        return url.scheme() == "https";
    }
    url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && url.port().is_some()
        && url.username().is_empty()
        && url.password().is_none()
}

const MAX_HTTP_HEADER_BYTES: usize = 16 * 1024;
const MAX_CHUNK_LINE_BYTES: usize = 4 * 1024;
const READ_FAILED: &str = "업데이트 정보를 읽지 못했습니다.";

fn remaining_timeout(deadline: Instant) -> Result<Duration, String> {
    deadline
        .checked_duration_since(Instant::now())
        .filter(|d| !d.is_zero())
        .ok_or_else(|| FETCH_FAILED.to_string())
}

fn strip_ipv6_brackets(host: &str) -> &str {
    host.strip_prefix('[')
        .and_then(|rest| rest.strip_suffix(']'))
        .unwrap_or(host)
}

fn connect_timeout_for_addr(remaining: Duration, remaining_addrs: usize) -> Duration {
    if remaining_addrs <= 1 {
        return remaining.min(MAX_SINGLE_ADDR_CONNECT_TIMEOUT);
    }
    let share = remaining / u32::try_from(remaining_addrs).unwrap_or(u32::MAX);
    share
        .max(MIN_ADDR_CONNECT_TIMEOUT)
        .min(MULTI_ADDR_CONNECT_CAP)
        .min(remaining)
}

fn format_update_host_header(host: &str, port: u16, https: bool) -> String {
    let bare = if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]")
    } else {
        host.to_string()
    };
    if (https && port == 443) || (!https && port == 80) {
        bare
    } else {
        format!("{bare}:{port}")
    }
}

struct UpdateHttpHead {
    status: u16,
    chunked: bool,
    content_length: Option<usize>,
}

fn parse_update_head(header_bytes: &[u8]) -> Result<UpdateHttpHead, String> {
    if header_bytes.len() > MAX_HTTP_HEADER_BYTES {
        return Err(FETCH_FAILED.to_string());
    }
    let text = std::str::from_utf8(header_bytes).map_err(|_| FETCH_FAILED.to_string())?;
    let mut lines = text.split("\r\n");
    let status = lines
        .next()
        .unwrap_or("")
        .split_whitespace()
        .nth(1)
        .and_then(|code| code.parse::<u16>().ok())
        .ok_or_else(|| FETCH_FAILED.to_string())?;
    let mut head = UpdateHttpHead {
        status,
        chunked: false,
        content_length: None,
    };
    for line in lines {
        let Some((name, value)) = line.split_once(':') else {
            continue;
        };
        let (name, value) = (name.trim(), value.trim());
        if name.eq_ignore_ascii_case("content-encoding") && !value.eq_ignore_ascii_case("identity")
        {
            return Err(FETCH_FAILED.to_string());
        }
        if name.eq_ignore_ascii_case("transfer-encoding") {
            let mut saw_coding = false;
            for token in value.split(',').map(str::trim).filter(|t| !t.is_empty()) {
                saw_coding = true;
                if token.eq_ignore_ascii_case("chunked") {
                    if head.chunked {
                        return Err(FETCH_FAILED.to_string());
                    }
                    head.chunked = true;
                } else {
                    return Err(FETCH_FAILED.to_string());
                }
            }
            if !saw_coding {
                return Err(FETCH_FAILED.to_string());
            }
        }
        if name.eq_ignore_ascii_case("content-length") {
            if value.is_empty() || !value.bytes().all(|b| b.is_ascii_digit()) {
                return Err(FETCH_FAILED.to_string());
            }
            let parsed = value
                .parse::<usize>()
                .map_err(|_| FETCH_FAILED.to_string())?;
            if head.content_length.is_some() {
                return Err(FETCH_FAILED.to_string());
            }
            head.content_length = Some(parsed);
        }
    }
    if head.chunked && head.content_length.is_some() {
        return Err(FETCH_FAILED.to_string());
    }
    Ok(head)
}

fn read_retry_eintr<R: Read>(reader: &mut R, buf: &mut [u8]) -> std::io::Result<usize> {
    loop {
        match reader.read(buf) {
            Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
            other => return other,
        }
    }
}

fn read_chunked_bounded<R: Read>(
    reader: &mut R,
    initial: &[u8],
    limit: usize,
    deadline: Instant,
) -> Result<Vec<u8>, String> {
    let mut buf = initial.to_vec();
    let mut pos = 0usize;
    let mut out = Vec::with_capacity(16 * 1024);
    let mut tmp = [0u8; 8192];

    let mut fill_until =
        |reader: &mut R, buf: &mut Vec<u8>, pos: &mut usize, need: usize| -> Result<bool, String> {
            if *pos > 0 && (*pos >= 4096 || buf.len() - *pos < need) {
                buf.drain(..*pos);
                *pos = 0;
            }
            while buf.len() - *pos < need {
                remaining_timeout(deadline).map_err(|_| READ_FAILED.to_string())?;
                let n = read_retry_eintr(reader, &mut tmp).map_err(|_| READ_FAILED.to_string())?;
                if n == 0 {
                    return Ok(false);
                }
                buf.extend_from_slice(&tmp[..n]);
                if buf.len() - *pos > limit + MAX_CHUNK_LINE_BYTES + 16 {
                    return Err(READ_FAILED.to_string());
                }
            }
            Ok(true)
        };

    loop {
        let crlf_rel = loop {
            if let Some(rel) = buf[pos..].windows(2).position(|w| w == b"\r\n") {
                break rel;
            }
            if buf.len() - pos > MAX_CHUNK_LINE_BYTES {
                return Err(READ_FAILED.to_string());
            }
            let current = buf.len() - pos;
            if !fill_until(reader, &mut buf, &mut pos, current + 1)? {
                return Err(READ_FAILED.to_string());
            }
        };
        let size_line =
            std::str::from_utf8(&buf[pos..pos + crlf_rel]).map_err(|_| READ_FAILED.to_string())?;
        let hex = size_line.split(';').next().unwrap_or("").trim();
        if hex.is_empty() || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(READ_FAILED.to_string());
        }
        let chunk_size = usize::from_str_radix(hex, 16).map_err(|_| READ_FAILED.to_string())?;
        pos += crlf_rel + 2;
        if chunk_size == 0 {
            let mut trailer_total = 0usize;
            loop {
                let tr_rel = loop {
                    if let Some(rel) = buf[pos..].windows(2).position(|w| w == b"\r\n") {
                        break rel;
                    }
                    if trailer_total + (buf.len() - pos) > MAX_HTTP_HEADER_BYTES {
                        return Err(READ_FAILED.to_string());
                    }
                    let current = buf.len() - pos;
                    if !fill_until(reader, &mut buf, &mut pos, current + 1)? {
                        return Err(READ_FAILED.to_string());
                    }
                };
                pos += tr_rel + 2;
                if tr_rel == 0 {
                    return Ok(out);
                }
                trailer_total += tr_rel + 2;
                if trailer_total > MAX_HTTP_HEADER_BYTES {
                    return Err(READ_FAILED.to_string());
                }
            }
        }
        let mut remaining_chunk = chunk_size;
        while remaining_chunk > 0 {
            if pos >= buf.len() && !fill_until(reader, &mut buf, &mut pos, 1)? {
                return Err(READ_FAILED.to_string());
            }
            let avail = (buf.len() - pos).min(remaining_chunk);
            let copy_len = avail.min(limit.saturating_sub(out.len()));
            out.extend_from_slice(&buf[pos..pos + copy_len]);
            pos += avail;
            remaining_chunk -= avail;
            if out.len() >= limit {
                return Ok(out);
            }
        }
        if !fill_until(reader, &mut buf, &mut pos, 2)? {
            return Err(READ_FAILED.to_string());
        }
        if &buf[pos..pos + 2] != b"\r\n" {
            return Err(READ_FAILED.to_string());
        }
        pos += 2;
    }
}

fn execute_update_get<S: Read + Write>(
    stream: &mut S,
    request_wire: &[u8],
    deadline: Instant,
) -> Result<Option<Vec<u8>>, String> {
    stream
        .write_all(request_wire)
        .map_err(|_| FETCH_FAILED.to_string())?;
    let _ = stream.flush();

    let mut raw = Vec::with_capacity(4096);
    let mut chunk = [0u8; 4096];
    let hdr_end = loop {
        remaining_timeout(deadline)?;
        let n = read_retry_eintr(stream, &mut chunk).map_err(|_| FETCH_FAILED.to_string())?;
        if n == 0 {
            return Err(FETCH_FAILED.to_string());
        }
        let prev_len = raw.len();
        raw.extend_from_slice(&chunk[..n]);
        let scan_from = prev_len.saturating_sub(3);
        if let Some(rel) = raw[scan_from..].windows(4).position(|w| w == b"\r\n\r\n") {
            break scan_from + rel;
        }
        if raw.len() > MAX_HTTP_HEADER_BYTES {
            return Err(FETCH_FAILED.to_string());
        }
    };

    let head = parse_update_head(&raw[..hdr_end])?;
    if head.status == 404 {
        return Ok(None);
    }
    if !(200..300).contains(&head.status) {
        return Err(FETCH_FAILED.to_string());
    }

    let limit = usize::try_from(MAX_BODY_BYTES + 1).unwrap_or(256 * 1024 + 1);
    let initial_body = &raw[hdr_end + 4..];
    if head.chunked {
        let body = read_chunked_bounded(stream, initial_body, limit, deadline)?;
        return Ok(Some(body));
    }

    let target_cap = head.content_length.map_or(limit, |cl| cl.min(limit));
    let mut body = Vec::with_capacity(target_cap.min(16 * 1024));
    let copy_init = initial_body.len().min(target_cap);
    body.extend_from_slice(&initial_body[..copy_init]);
    while body.len() < target_cap {
        remaining_timeout(deadline).map_err(|_| READ_FAILED.to_string())?;
        let n = read_retry_eintr(stream, &mut chunk).map_err(|_| READ_FAILED.to_string())?;
        if n == 0 {
            break;
        }
        let copy_len = n.min(target_cap - body.len());
        body.extend_from_slice(&chunk[..copy_len]);
    }
    if head.content_length.is_some() && body.len() < target_cap {
        return Err(READ_FAILED.to_string());
    }
    Ok(Some(body))
}

fn connect_first_reachable(addrs: &[SocketAddr], deadline: Instant) -> Result<TcpStream, String> {
    for (idx, addr) in addrs.iter().enumerate() {
        let remaining = remaining_timeout(deadline)?;
        let timeout = connect_timeout_for_addr(remaining, addrs.len() - idx);
        if let Ok(stream) = TcpStream::connect_timeout(addr, timeout) {
            return Ok(stream);
        }
    }
    Err(FETCH_FAILED.to_string())
}

/// Downloads a release answer: OS TLS, short timeouts, no redirects, and at most
/// [`MAX_BODY_BYTES`] + 1 bytes (a longer body is rejected by [`parse_release`]). `None` means the
/// server has no such release (HTTP 404). `https_only = false` exists for the loopback hook of the
/// smoke run and refuses every address except `http://127.0.0.1:<port>`.
pub fn fetch_release(
    url: &str,
    https_only: bool,
    app_version: &str,
) -> Result<Option<Vec<u8>>, String> {
    let policy = crate::enterprise_policy::runtime_policy()
        .map_err(|message| format!("기업 정책 설정을 적용하지 못했습니다: {message}"))?;
    fetch_release_with_policy(url, https_only, app_version, &policy)
}

pub(crate) fn fetch_release_with_policy(
    url: &str,
    https_only: bool,
    app_version: &str,
    policy: &crate::enterprise_policy::EnterprisePolicy,
) -> Result<Option<Vec<u8>>, String> {
    let url = tauri::Url::parse(url)
        .ok()
        .filter(|parsed| url_allowed(parsed, https_only))
        .ok_or_else(|| "허용되지 않는 업데이트 주소입니다.".to_string())?;
    let host = url
        .host_str()
        .ok_or_else(|| "허용되지 않는 업데이트 주소입니다.".to_string())?;
    let tls_host = strip_ipv6_brackets(host);
    if https_only {
        if !policy.updates.allow_updates {
            return Err("기업 정책에 따라 업데이트 확인이 비활성화되었습니다.".to_string());
        }
        if !crate::enterprise_policy::host_allowed_for_network_mode(
            tls_host,
            policy.network_mode,
            false,
        ) {
            return Err(
                "네트워크 분리 정책에 따라 외부 업데이트 확인이 차단되었습니다.".to_string(),
            );
        }
    }
    let port = url
        .port_or_known_default()
        .ok_or_else(|| "허용되지 않는 업데이트 주소입니다.".to_string())?;
    let path_and_query = match url.query() {
        Some(q) => format!("{}?{q}", url.path()),
        None => url.path().to_string(),
    };
    let ua = user_agent(app_version);
    if tls_host.is_empty()
        || tls_host.contains(['\r', '\n'])
        || path_and_query.contains(['\r', '\n'])
        || ua.contains(['\r', '\n'])
    {
        return Err("허용되지 않는 업데이트 주소입니다.".to_string());
    }

    let deadline = Instant::now() + HTTP_TIMEOUT;
    let proxy = if https_only {
        policy
            .proxy_for(tls_host, port, true)
            .map_err(|_| FETCH_FAILED.to_string())?
    } else {
        None
    };
    let mut tcp = match &proxy {
        Some(proxy) => crate::copilot_http::connect_proxy_tunnel(
            proxy,
            tls_host,
            port,
            deadline,
            &consorsoffice_app::copilot::cancel::CancelHandle::default(),
        )
        .map_err(|_| FETCH_FAILED.to_string())?,
        None => {
            let addrs: Vec<SocketAddr> = if https_only {
                let resolved: Vec<SocketAddr> = (tls_host, port)
                    .to_socket_addrs()
                    .map_err(|_| FETCH_FAILED.to_string())?
                    .take(32)
                    .collect();
                if policy.network_mode != consorsoffice_app::copilot::types::NetworkMode::Cloud {
                    let allowed_all = !resolved.is_empty()
                        && resolved.iter().all(|addr| match policy.network_mode {
                            consorsoffice_app::copilot::types::NetworkMode::LoopbackOnly => {
                                consorsoffice_app::copilot::ssrf::is_exact_loopback_ip(addr.ip())
                            }
                            consorsoffice_app::copilot::types::NetworkMode::LanOnly => {
                                consorsoffice_app::copilot::ssrf::is_lan_or_loopback_ip(addr.ip())
                            }
                            consorsoffice_app::copilot::types::NetworkMode::Cloud => true,
                        });
                    if !allowed_all {
                        return Err(
                            "네트워크 분리 정책에 따라 외부 업데이트 확인이 차단되었습니다."
                                .to_string(),
                        );
                    }
                }
                resolved
            } else {
                vec![SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port)]
            };
            connect_first_reachable(&addrs, deadline)?
        }
    };
    let io_timeout = remaining_timeout(deadline)?;
    let _ = tcp.set_read_timeout(Some(io_timeout));
    let _ = tcp.set_write_timeout(Some(io_timeout));

    let host_hdr = format_update_host_header(tls_host, port, https_only);
    let mut wire = String::with_capacity(256);
    let _ = write!(
        wire,
        "GET {path_and_query} HTTP/1.1\r\nHost: {host_hdr}\r\nUser-Agent: {ua}\r\nAccept: {ACCEPT_HEADER}\r\nAccept-Encoding: identity\r\nConnection: close\r\n\r\n"
    );

    if https_only {
        let tls = crate::enterprise_policy::build_tls_connector(policy)
            .map_err(|_| "TLS를 준비하지 못했습니다.".to_string())?;
        let mut tls_stream = tls
            .connect(tls_host, tcp)
            .map_err(|_| FETCH_FAILED.to_string())?;
        let post_tls_timeout = remaining_timeout(deadline)?;
        let _ = tls_stream
            .get_ref()
            .set_read_timeout(Some(post_tls_timeout));
        let _ = tls_stream
            .get_ref()
            .set_write_timeout(Some(post_tls_timeout));
        execute_update_get(&mut tls_stream, wire.as_bytes(), deadline)
    } else {
        execute_update_get(&mut tcp, wire.as_bytes(), deadline)
    }
}

/// The real check: HTTPS only, against the configured mirror or the project's releases API.
/// `None` means there is no release yet (HTTP 404).
fn fetch_latest_release(app_version: &str) -> Result<Option<Vec<u8>>, String> {
    let policy = crate::enterprise_policy::runtime_policy()
        .map_err(|message| format!("기업 정책 설정을 적용하지 못했습니다: {message}"))?;
    if policy.updates_blocked_by_policy() {
        crate::audit_log::record_security_event(
            "update.check",
            "updater",
            "blocked",
            "policy_blocked",
        );
        return Err("기업 정책에 따라 업데이트 확인이 차단되었습니다.".to_string());
    }
    if let Some(mirror_url) = policy.updates.releases_api_url.as_deref() {
        fetch_release_with_policy(mirror_url, true, app_version, &policy)
    } else {
        fetch_release(RELEASES_API, true, app_version)
    }
}

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

fn should_spawn_background_check(
    policy_res: Result<&crate::enterprise_policy::EnterprisePolicy, &str>,
    smoke_mode: bool,
) -> bool {
    !smoke_mode && matches!(policy_res, Ok(policy) if !policy.updates_blocked_by_policy())
}

/// Creates the service (the page can always ask for its state) and, unless this is the smoke run,
/// starts the background check.
pub fn start(app: &AppHandle, smoke_mode: bool) {
    let dir = app.path().app_data_dir().ok();
    let app_version = app.package_info().version.to_string();
    let service = Arc::new(
        UpdateService::new(dir.as_deref(), !smoke_mode, current_version(&app_version))
            .with_version_text(&app_version),
    );
    app.manage(Arc::clone(&service));
    let policy_res = crate::enterprise_policy::runtime_policy();
    if !should_spawn_background_check(policy_res.as_ref().map_err(String::as_str), smoke_mode) {
        return;
    }
    std::thread::spawn(move || {
        if let Err(message) = service.check(unix_now(), || fetch_latest_release(&app_version)) {
            eprintln!("update check: {message}");
        }
    });
}

#[tauri::command]
pub fn get_update_notice(
    _caller: ShellCaller,
    service: State<'_, Arc<UpdateService>>,
) -> UpdateNoticeView {
    service.view()
}

struct ManualCheckGuard {
    service: Arc<UpdateService>,
    generation: u64,
    armed: bool,
}

impl ManualCheckGuard {
    fn new(service: Arc<UpdateService>, generation: u64) -> Self {
        Self {
            service,
            generation,
            armed: true,
        }
    }

    fn complete(mut self, now: u64, fetched: Result<Option<Vec<u8>>, String>) {
        self.armed = false;
        self.service
            .finish_manual_check(now, self.generation, fetched);
    }
}

impl Drop for ManualCheckGuard {
    fn drop(&mut self) {
        if self.armed {
            self.service.finish_manual_check(
                unix_now(),
                self.generation,
                Err(FETCH_FAILED.to_string()),
            );
        }
    }
}

/// Starts a user-initiated manual update check in the background (PD-1156). Zero page arguments.
#[tauri::command]
pub fn check_for_updates(
    _caller: ShellCaller,
    app: AppHandle,
    service: State<'_, Arc<UpdateService>>,
) -> Result<UpdateNoticeView, String> {
    let policy = crate::enterprise_policy::runtime_policy()
        .map_err(|_| "기업 정책 설정을 확인하지 못해 업데이트 확인을 차단했습니다.".to_string())?;
    if policy.updates_blocked_by_policy() {
        crate::audit_log::record_security_event(
            "update.check",
            "updater",
            "blocked",
            "policy_blocked",
        );
        return Err("기업 정책에 따라 업데이트 확인이 차단되었습니다.".to_string());
    }
    if let Some(generation) = service.begin_manual_check()? {
        let worker = Arc::clone(service.inner());
        let app_version = app.package_info().version.to_string();
        let spawn_result = std::thread::Builder::new()
            .name("eo-update-check".into())
            .spawn(move || {
                let guard = ManualCheckGuard::new(worker, generation);
                let fetched = fetch_latest_release(&app_version);
                guard.complete(unix_now(), fetched);
            });
        if spawn_result.is_err() {
            service.finish_manual_check(unix_now(), generation, Err(FETCH_FAILED.to_string()));
        }
    }
    Ok(service.view())
}

#[tauri::command]
pub fn set_update_check(
    _caller: ShellCaller,
    app: AppHandle,
    service: State<'_, Arc<UpdateService>>,
    enabled: bool,
) -> UpdateNoticeView {
    service.set_enabled(enabled);
    // The menu's check item follows the switch.
    crate::menu_state::refresh_logged(&app);
    service.view()
}

/// Opens the stored release page in the default browser. The page supplies no address.
#[tauri::command]
pub async fn open_release_page(
    _caller: ShellCaller,
    service: State<'_, Arc<UpdateService>>,
) -> Result<(), String> {
    let policy = crate::enterprise_policy::runtime_policy().map_err(|_| {
        "기업 정책 설정을 확인하지 못해 릴리스 페이지를 열 수 없습니다.".to_string()
    })?;
    if policy.updates_blocked_by_policy() {
        crate::audit_log::record_security_event(
            "update.check",
            "updater",
            "blocked",
            "policy_blocked",
        );
        return Err("기업 정책에 따라 릴리스 페이지를 열 수 없습니다.".to_string());
    }
    let url = service
        .release_url()
        .ok_or_else(|| "열 수 있는 릴리스 페이지가 없습니다.".to_string())?;
    tauri::async_runtime::spawn_blocking(move || crate::system_open::open_target(url))
        .await
        .map_err(|_| "브라우저를 열지 못했습니다.".to_string())?
        .map_err(|_| "브라우저를 열지 못했습니다.".to_string())
}

#[cfg(test)]
impl UpdateService {
    /// Runs a manual update check synchronously with a caller-supplied fetcher (for tests).
    pub fn check_manual(
        &self,
        now: u64,
        fetch: impl FnOnce() -> Result<Option<Vec<u8>>, String>,
    ) -> Result<UpdateNoticeView, String> {
        if let Some(generation) = self.begin_manual_check()? {
            let fetched = fetch();
            self.finish_manual_check(now, generation, fetched);
        }
        Ok(self.view())
    }
}

#[cfg(test)]
mod tests;
