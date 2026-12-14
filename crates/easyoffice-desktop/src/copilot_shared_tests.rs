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

fn map_of(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
    pairs
        .iter()
        .map(|(k, v)| ((*k).to_string(), (*v).to_string()))
        .collect()
}

fn key_patch(pairs: &[(&str, Option<&str>, Option<&str>)]) -> BTreeMap<String, KeyPatchEntry> {
    pairs
        .iter()
        .map(|(k, api_key, base_url)| {
            (
                (*k).to_string(),
                KeyPatchEntry {
                    api_key: api_key.map(str::to_string),
                    base_url: base_url.map(str::to_string),
                },
            )
        })
        .collect()
}

#[test]
fn non_secret_prefs_persist_atomically_while_keys_and_models_stay_in_ram_only() {
    let dir = TempDirGuard::new("roundtrip");
    let store_win_a = CopilotSharedStore::default();

    let mut discovered_updates = BTreeMap::new();
    discovered_updates.insert(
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
                active_provider: Some("openai".to_string()),
                active_model: Some("gpt-4o".to_string()),
                reasoning_effort: Some("high".to_string()),
                urls_by_provider: Some(map_of(&[("openai", "https://api.openai.com/v1")])),
                models_by_provider: Some(map_of(&[("openai", "gpt-4o")])),
                fast_models_by_provider: Some(map_of(&[("openai", "gpt-4o-mini")])),
                key_updates: Some(key_patch(&[(
                    "openai",
                    Some("sk-live-secret-999"),
                    Some("https://api.openai.com/v1"),
                )])),
                discovered_updates: Some(discovered_updates),
                ..CopilotSharedInput::default()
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

    // Deleting API key via key_updates cleans up both keys_by_provider and key_urls_by_provider in RAM.
    let cleared = store_win_a
        .set_at_dir(
            &dir.0,
            &CopilotSharedInput {
                key_updates: Some(key_patch(&[("openai", None, None)])),
                ..CopilotSharedInput::default()
            },
        )
        .unwrap();
    assert!(cleared.keys_by_provider.is_empty());
    assert!(cleared.key_urls_by_provider.is_empty());
}

#[test]
fn partial_non_secret_and_discovered_patches_do_not_resurrect_deleted_keys() {
    let dir = TempDirGuard::new("delta-race");
    let store = CopilotSharedStore::default();
    store
        .set_at_dir(
            &dir.0,
            &CopilotSharedInput {
                active_provider: Some("openai".to_string()),
                active_model: Some("gpt-5".to_string()),
                reasoning_effort: Some("medium".to_string()),
                urls_by_provider: Some(map_of(&[
                    ("openai", "https://api.openai.com/v1"),
                    ("anthropic", "https://api.anthropic.com/v1"),
                ])),
                key_updates: Some(key_patch(&[
                    (
                        "openai",
                        Some("sk-win-a"),
                        Some("https://api.openai.com/v1"),
                    ),
                    (
                        "anthropic",
                        Some("sk-ant-b"),
                        Some("https://api.anthropic.com/v1"),
                    ),
                ])),
                ..CopilotSharedInput::default()
            },
        )
        .unwrap();

    // Window B deletes only OpenAI's key while leaving Anthropic intact.
    let after_del = store
        .set_at_dir(
            &dir.0,
            &CopilotSharedInput {
                key_updates: Some(key_patch(&[("openai", None, None)])),
                ..CopilotSharedInput::default()
            },
        )
        .unwrap();
    assert!(!after_del.keys_by_provider.contains_key("openai"));
    assert!(!after_del.key_urls_by_provider.contains_key("openai"));
    assert_eq!(
        after_del
            .keys_by_provider
            .get("anthropic")
            .map(String::as_str),
        Some("sk-ant-b")
    );

    // Window A completes discoverModelsLive with ONLY discoveredUpdates -> deleted OpenAI key stays deleted.
    let mut disc = BTreeMap::new();
    disc.insert(
        "openai".to_string(),
        vec![SharedDiscoveredModel {
            id: "gpt-5".to_string(),
            name: "GPT-5".to_string(),
            context_window: Some(400_000),
            supports_reasoning: true,
        }],
    );
    let after_discover = store
        .set_at_dir(
            &dir.0,
            &CopilotSharedInput {
                discovered_updates: Some(disc.clone()),
                ..CopilotSharedInput::default()
            },
        )
        .unwrap();
    assert!(!after_discover.keys_by_provider.contains_key("openai"));
    assert_eq!(
        after_discover
            .keys_by_provider
            .get("anthropic")
            .map(String::as_str),
        Some("sk-ant-b")
    );
    assert_eq!(after_discover.discovered_by_provider["openai"].len(), 1);
    assert_eq!(after_discover.active_model, "gpt-5");

    // Non-secret effort/model patch preserves RAM keys and unrelated provider URLs.
    let after_effort = store
        .set_at_dir(
            &dir.0,
            &CopilotSharedInput {
                active_provider: Some("openai".to_string()),
                active_model: Some("gpt-5-mini".to_string()),
                reasoning_effort: Some("low".to_string()),
                models_by_provider: Some(map_of(&[("openai", "gpt-5-mini")])),
                ..CopilotSharedInput::default()
            },
        )
        .unwrap();
    assert!(!after_effort.keys_by_provider.contains_key("openai"));
    assert_eq!(
        after_effort
            .keys_by_provider
            .get("anthropic")
            .map(String::as_str),
        Some("sk-ant-b")
    );
    assert_eq!(
        after_effort
            .urls_by_provider
            .get("anthropic")
            .map(String::as_str),
        Some("https://api.anthropic.com/v1")
    );

    // Simulated restart followed immediately by a RAM-only discovered_updates patch lazily loads disk prefs first.
    let restarted = CopilotSharedStore::default();
    let after_restart_disc = restarted
        .set_at_dir(
            &dir.0,
            &CopilotSharedInput {
                discovered_updates: Some(disc),
                ..CopilotSharedInput::default()
            },
        )
        .unwrap();
    assert_eq!(after_restart_disc.active_model, "gpt-5-mini");
    assert_eq!(
        after_restart_disc
            .urls_by_provider
            .get("anthropic")
            .map(String::as_str),
        Some("https://api.anthropic.com/v1")
    );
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
                urls_by_provider: Some(too_many_urls),
                ..CopilotSharedInput::default()
            },
        )
        .is_err());

    let long_url = map_of(&[(
        "openai",
        &format!("https://example.com/{}", "a".repeat(MAX_ENDPOINT_URL_BYTES)),
    )]);
    assert!(store
        .set_at_dir(
            &dir.0,
            &CopilotSharedInput {
                urls_by_provider: Some(long_url),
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
                discovered_updates: Some(too_many_models),
                ..CopilotSharedInput::default()
            },
        )
        .is_err());

    let secret_marker = format!("sk-secret-value-{}", "x".repeat(MAX_API_KEY_BYTES));
    let key_err = store
        .set_at_dir(
            &dir.0,
            &CopilotSharedInput {
                key_updates: Some(key_patch(&[(
                    "openai",
                    Some(&secret_marker),
                    Some("https://api.openai.com/v1"),
                )])),
                ..CopilotSharedInput::default()
            },
        )
        .unwrap_err();
    assert!(!key_err.contains("sk-secret-value"), "{key_err}");

    let long_model = map_of(&[("openai", &"m".repeat(MAX_MODEL_ID_BYTES + 1))]);
    assert!(store
        .set_at_dir(
            &dir.0,
            &CopilotSharedInput {
                models_by_provider: Some(long_model),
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
