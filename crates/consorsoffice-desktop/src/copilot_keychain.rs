//! 코파일럿 API 키의 OS 키체인 저장소 어댑터(PD-498, PD-535).
//!
//! 플랫폼 보안 저장소 크레이트(`keyring` 3.6.3, MIT OR Apache-2.0, `THIRD_PARTY_NOTICES.md`)를
//! 수정 없이 사용한다. 서비스명은 앱 번들 식별자와 같고 계정명은 검증된 공급자 ID다.
//! 저장 실패·잠금·접근 거부는 모두 오류로 돌려주며 평문 파일로 떨어뜨리지 않는다.
//! PD-535: 구 서비스명(`com.aquilaxk.easyoffice.copilot`)에 남아 있는 키는 조회 시 신 서비스명으로
//! 자동 이전한 뒤 구 항목을 정리하고, 삭제·덮어쓰기 시에도 구 항목을 함께 비워 부활을 막는다.

use keyring::{Entry, Error as KeyringError};

pub const KEYCHAIN_SERVICE: &str = "com.aquilaxk.consorsoffice.copilot";
pub const LEGACY_KEYCHAIN_SERVICE: &str = "com.aquilaxk.easyoffice.copilot";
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

trait RawKeychainStore: Send + Sync {
    fn get_for(&self, service: &str, account: &str) -> KeychainResult<Option<String>>;
    fn set_for(&self, service: &str, account: &str, secret: &str) -> KeychainResult<()>;
    fn delete_for(&self, service: &str, account: &str) -> KeychainResult<()>;
}

#[derive(Debug, Default)]
struct OsRawKeychainStore;

fn map_error(err: KeyringError) -> KeychainError {
    match err {
        KeyringError::NoStorageAccess(_) | KeyringError::PlatformFailure(_) => {
            KeychainError::Unavailable
        }
        _ => KeychainError::Failed,
    }
}

fn entry_for(service: &str, account: &str) -> KeychainResult<Entry> {
    Entry::new(service, account).map_err(|_| KeychainError::Failed)
}

impl RawKeychainStore for OsRawKeychainStore {
    fn get_for(&self, service: &str, account: &str) -> KeychainResult<Option<String>> {
        let credential = entry_for(service, account)?;
        match credential.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(KeyringError::NoEntry) => Ok(None),
            Err(err) => Err(map_error(err)),
        }
    }

    fn set_for(&self, service: &str, account: &str, secret: &str) -> KeychainResult<()> {
        entry_for(service, account)?
            .set_password(secret)
            .map_err(map_error)
    }

    fn delete_for(&self, service: &str, account: &str) -> KeychainResult<()> {
        match entry_for(service, account)?.delete_credential() {
            Ok(()) | Err(KeyringError::NoEntry) => Ok(()),
            Err(err) => Err(map_error(err)),
        }
    }
}

#[derive(Debug, Default)]
struct MigratingKeychain<S: RawKeychainStore> {
    raw: S,
}

impl<S: RawKeychainStore> KeychainBackend for MigratingKeychain<S> {
    fn is_available(&self) -> bool {
        self.raw
            .get_for(KEYCHAIN_SERVICE, AVAILABILITY_PROBE_ACCOUNT)
            .is_ok()
    }

    fn get(&self, provider: &str) -> KeychainResult<Option<String>> {
        if let Some(current) = self.raw.get_for(KEYCHAIN_SERVICE, provider)? {
            return Ok(Some(current));
        }
        let legacy = match self.raw.get_for(LEGACY_KEYCHAIN_SERVICE, provider) {
            Ok(Some(value)) => value,
            Ok(None) | Err(_) => return Ok(None),
        };
        if self
            .raw
            .set_for(KEYCHAIN_SERVICE, provider, &legacy)
            .is_ok()
        {
            let _ = self.raw.delete_for(LEGACY_KEYCHAIN_SERVICE, provider);
        }
        Ok(Some(legacy))
    }

    fn set(&self, provider: &str, key: &str) -> KeychainResult<()> {
        self.raw.set_for(KEYCHAIN_SERVICE, provider, key)?;
        let _ = self.raw.delete_for(LEGACY_KEYCHAIN_SERVICE, provider);
        Ok(())
    }

    fn delete(&self, provider: &str) -> KeychainResult<()> {
        self.raw.delete_for(KEYCHAIN_SERVICE, provider)?;
        let _ = self.raw.delete_for(LEGACY_KEYCHAIN_SERVICE, provider);
        Ok(())
    }
}

#[derive(Debug, Default)]
pub struct OsKeychainBackend;

impl KeychainBackend for OsKeychainBackend {
    fn is_available(&self) -> bool {
        MigratingKeychain {
            raw: OsRawKeychainStore,
        }
        .is_available()
    }

    fn get(&self, provider: &str) -> KeychainResult<Option<String>> {
        MigratingKeychain {
            raw: OsRawKeychainStore,
        }
        .get(provider)
    }

    fn set(&self, provider: &str, key: &str) -> KeychainResult<()> {
        MigratingKeychain {
            raw: OsRawKeychainStore,
        }
        .set(provider, key)
    }

    fn delete(&self, provider: &str) -> KeychainResult<()> {
        MigratingKeychain {
            raw: OsRawKeychainStore,
        }
        .delete(provider)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;
    use std::sync::Mutex;

    #[derive(Default)]
    struct FakeRawStore {
        entries: Mutex<BTreeMap<(String, String), String>>,
        fail_writes: Mutex<bool>,
    }

    impl FakeRawStore {
        fn insert(&self, service: &str, account: &str, val: &str) {
            self.entries
                .lock()
                .unwrap()
                .insert((service.to_string(), account.to_string()), val.to_string());
        }

        fn peek(&self, service: &str, account: &str) -> Option<String> {
            self.entries
                .lock()
                .unwrap()
                .get(&(service.to_string(), account.to_string()))
                .cloned()
        }
    }

    impl RawKeychainStore for FakeRawStore {
        fn get_for(&self, service: &str, account: &str) -> KeychainResult<Option<String>> {
            Ok(self.peek(service, account))
        }

        fn set_for(&self, service: &str, account: &str, secret: &str) -> KeychainResult<()> {
            if *self.fail_writes.lock().unwrap() {
                return Err(KeychainError::Failed);
            }
            self.insert(service, account, secret);
            Ok(())
        }

        fn delete_for(&self, service: &str, account: &str) -> KeychainResult<()> {
            self.entries
                .lock()
                .unwrap()
                .remove(&(service.to_string(), account.to_string()));
            Ok(())
        }
    }

    #[test]
    fn migrates_legacy_key_to_current_service_and_removes_legacy() {
        let store = FakeRawStore::default();
        store.insert(LEGACY_KEYCHAIN_SERVICE, "openai", "sk-legacy-123");
        let backend = MigratingKeychain { raw: store };

        assert_eq!(backend.get("openai"), Ok(Some("sk-legacy-123".to_string())));
        assert_eq!(
            backend.raw.peek(KEYCHAIN_SERVICE, "openai"),
            Some("sk-legacy-123".to_string())
        );
        assert_eq!(backend.raw.peek(LEGACY_KEYCHAIN_SERVICE, "openai"), None);
    }

    #[test]
    fn current_service_takes_precedence_over_legacy() {
        let store = FakeRawStore::default();
        store.insert(LEGACY_KEYCHAIN_SERVICE, "openai", "sk-old");
        store.insert(KEYCHAIN_SERVICE, "openai", "sk-new");
        let backend = MigratingKeychain { raw: store };

        assert_eq!(backend.get("openai"), Ok(Some("sk-new".to_string())));
        assert_eq!(
            backend.raw.peek(KEYCHAIN_SERVICE, "openai"),
            Some("sk-new".to_string())
        );
    }

    #[test]
    fn write_failure_keeps_legacy_key_intact_and_returns_secret() {
        let store = FakeRawStore::default();
        store.insert(LEGACY_KEYCHAIN_SERVICE, "anthropic", "sk-ant-legacy");
        *store.fail_writes.lock().unwrap() = true;
        let backend = MigratingKeychain { raw: store };

        assert_eq!(
            backend.get("anthropic"),
            Ok(Some("sk-ant-legacy".to_string()))
        );
        assert_eq!(backend.raw.peek(KEYCHAIN_SERVICE, "anthropic"), None);
        assert_eq!(
            backend.raw.peek(LEGACY_KEYCHAIN_SERVICE, "anthropic"),
            Some("sk-ant-legacy".to_string())
        );
    }

    #[test]
    fn delete_and_set_clear_legacy_entry_preventing_resurrection() {
        let store = FakeRawStore::default();
        store.insert(LEGACY_KEYCHAIN_SERVICE, "gemini", "gm-old");
        let backend = MigratingKeychain { raw: store };

        assert_eq!(backend.delete("gemini"), Ok(()));
        assert_eq!(backend.get("gemini"), Ok(None));

        backend
            .raw
            .insert(LEGACY_KEYCHAIN_SERVICE, "openai", "sk-stale");
        assert_eq!(backend.set("openai", "sk-fresh"), Ok(()));
        assert_eq!(backend.raw.peek(LEGACY_KEYCHAIN_SERVICE, "openai"), None);
        assert_eq!(backend.get("openai"), Ok(Some("sk-fresh".to_string())));
    }
}
