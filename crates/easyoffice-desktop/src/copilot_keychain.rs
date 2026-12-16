//! 코파일럿 API 키의 OS 키체인 저장소 어댑터(PD-498).
//!
//! 플랫폼 보안 저장소 크레이트(`keyring` 3.6.3, MIT OR Apache-2.0, `THIRD_PARTY_NOTICES.md`)를
//! 수정 없이 사용한다. 서비스명은 앱 번들 식별자와 같고 계정명은 검증된 공급자 ID다.
//! 저장 실패·잠금·접근 거부는 모두 오류로 돌려주며 평문 파일로 떨어뜨리지 않는다.

use keyring::{Entry, Error as KeyringError};

pub const KEYCHAIN_SERVICE: &str = "com.aquilaxk.consorsoffice.copilot";
const AVAILABILITY_PROBE_ACCOUNT: &str = "__availability_probe__";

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

#[derive(Debug, Default)]
pub struct OsKeychainBackend;

fn map_error(err: KeyringError) -> KeychainError {
    match err {
        KeyringError::NoStorageAccess(_) | KeyringError::PlatformFailure(_) => {
            KeychainError::Unavailable
        }
        _ => KeychainError::Failed,
    }
}

fn entry(provider: &str) -> KeychainResult<Entry> {
    Entry::new(KEYCHAIN_SERVICE, provider).map_err(|_| KeychainError::Failed)
}

impl KeychainBackend for OsKeychainBackend {
    fn is_available(&self) -> bool {
        let probe = entry(AVAILABILITY_PROBE_ACCOUNT).and_then(|probe_entry| {
            match probe_entry.get_password() {
                Ok(_) | Err(KeyringError::NoEntry) => Ok(()),
                Err(err) => Err(map_error(err)),
            }
        });
        probe.is_ok()
    }

    fn get(&self, provider: &str) -> KeychainResult<Option<String>> {
        let credential = entry(provider)?;
        match credential.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(KeyringError::NoEntry) => Ok(None),
            Err(err) => Err(map_error(err)),
        }
    }

    fn set(&self, provider: &str, key: &str) -> KeychainResult<()> {
        entry(provider)?.set_password(key).map_err(map_error)
    }

    fn delete(&self, provider: &str) -> KeychainResult<()> {
        match entry(provider)?.delete_credential() {
            Ok(()) | Err(KeyringError::NoEntry) => Ok(()),
            Err(err) => Err(map_error(err)),
        }
    }
}
