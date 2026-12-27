//! 코파일럿 API 키의 OS 키체인 저장소 어댑터(PD-498).
//!
//! 플랫폼 보안 저장소 크레이트(`keyring-core` 1 + 플랫폼별 저장소 크레이트, MIT OR Apache-2.0,
//! `THIRD_PARTY_NOTICES.md`)를 수정 없이 사용한다. 서비스명은 앱 번들 식별자와 같고 계정명은 검증된
//! 공급자 ID다. 저장 실패·잠금·접근 거부는 모두 오류로 돌려주며 평문 파일로 떨어뜨리지 않는다.

use std::sync::LazyLock;

use keyring_core::{Entry, Error as KeyringError};

pub const KEYCHAIN_SERVICE: &str = "com.aquilaxk.consorsoffice.copilot";
const AVAILABILITY_PROBE_ACCOUNT: &str = "__availability_probe__";

static DEFAULT_STORE_INIT: LazyLock<Result<(), ()>> = LazyLock::new(init_default_store);

fn init_default_store() -> Result<(), ()> {
    #[cfg(target_os = "macos")]
    let store = apple_native_keyring_store::keychain::Store::new().map_err(|_| ())?;
    #[cfg(target_os = "windows")]
    let store = windows_native_keyring_store::Store::new().map_err(|_| ())?;
    #[cfg(target_os = "linux")]
    let store = zbus_secret_service_keyring_store::Store::new().map_err(|_| ())?;
    #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
    {
        keyring_core::set_default_store(store);
        Ok(())
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        Err(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeychainError {
    Unavailable,
    Failed,
}

pub type KeychainResult<T> = Result<T, KeychainError>;

/// 플랫폼 키체인 백엔드 추상화. 테스트는 메모리 백엔드로 실제 키체인을 건드리지 않는다.
pub trait KeychainBackend: Send + Sync {
    fn is_available(&self) -> bool;
    fn get(&self, provider: &str) -> KeychainResult<Option<String>>;
    fn set(&self, provider: &str, key: &str) -> KeychainResult<()>;
    fn delete(&self, provider: &str) -> KeychainResult<()>;
}

fn map_error(err: KeyringError) -> KeychainError {
    match err {
        KeyringError::NoDefaultStore
        | KeyringError::NoStorageAccess(_)
        | KeyringError::PlatformFailure(_) => KeychainError::Unavailable,
        _ => KeychainError::Failed,
    }
}

fn entry_for(service: &str, account: &str) -> KeychainResult<Entry> {
    if DEFAULT_STORE_INIT.is_err() {
        return Err(KeychainError::Unavailable);
    }
    Entry::new(service, account).map_err(map_error)
}

fn get_for(service: &str, account: &str) -> KeychainResult<Option<String>> {
    let credential = entry_for(service, account)?;
    match credential.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(KeyringError::NoEntry) => Ok(None),
        Err(err) => Err(map_error(err)),
    }
}

fn set_for(service: &str, account: &str, secret: &str) -> KeychainResult<()> {
    entry_for(service, account)?
        .set_password(secret)
        .map_err(map_error)
}

fn delete_for(service: &str, account: &str) -> KeychainResult<()> {
    match entry_for(service, account)?.delete_credential() {
        Ok(()) | Err(KeyringError::NoEntry) => Ok(()),
        Err(err) => Err(map_error(err)),
    }
}

#[derive(Debug, Default)]
pub struct OsKeychainBackend;

impl KeychainBackend for OsKeychainBackend {
    fn is_available(&self) -> bool {
        get_for(KEYCHAIN_SERVICE, AVAILABILITY_PROBE_ACCOUNT).is_ok()
    }

    fn get(&self, provider: &str) -> KeychainResult<Option<String>> {
        get_for(KEYCHAIN_SERVICE, provider)
    }

    fn set(&self, provider: &str, key: &str) -> KeychainResult<()> {
        set_for(KEYCHAIN_SERVICE, provider, key)
    }

    fn delete(&self, provider: &str) -> KeychainResult<()> {
        delete_for(KEYCHAIN_SERVICE, provider)
    }
}
