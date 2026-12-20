use super::*;

#[test]
fn keychain_update_failure_drops_stale_entry_and_read_or_delete_failure_never_resurrects() {
    let dir = TempDirGuard::new("keychain-failures");
    let fake = FakeKeychain::available();
    let store = store_with_keychain(&fake);
    store
        .set_at_dir(
            &dir.0,
            &CopilotSharedInput {
                keychain_enabled: Some(true),
                urls_by_provider: Some(map_of(&[("openai", "https://api.openai.com/v1")])),
                key_updates: Some(key_patch(&[(
                    "openai",
                    Some("sk-initial-chain"),
                    Some("https://api.openai.com/v1"),
                )])),
                ..CopilotSharedInput::default()
            },
        )
        .unwrap();
    assert_eq!(
        fake.entries().get("openai").map(String::as_str),
        Some("sk-initial-chain")
    );

    fake.set_flag(|s| s.fail_set = true);
    let update_fail = store
        .set_at_dir(
            &dir.0,
            &CopilotSharedInput {
                key_updates: Some(key_patch(&[(
                    "openai",
                    Some("sk-updated-ram"),
                    Some("https://api.openai.com/v1"),
                )])),
                ..CopilotSharedInput::default()
            },
        )
        .unwrap();
    assert!(update_fail.keychain_enabled);
    assert!(!update_fail.keychain_notice.is_empty());
    assert_eq!(
        update_fail
            .keys_by_provider
            .get("openai")
            .map(String::as_str),
        Some("sk-updated-ram")
    );
    assert!(!fake.entries().contains_key("openai"));
    assert_dir_has_no_secret(&dir.0, "sk-updated-ram");
    let restarted_after_fail = store_with_keychain(&fake);
    let after_fail_restart = restarted_after_fail.get_at_dir(&dir.0).unwrap();
    assert!(after_fail_restart.keys_by_provider.is_empty());

    fake.set_flag(|s| s.fail_set = false);
    let restored_store = store_with_keychain(&fake);
    restored_store
        .set_at_dir(
            &dir.0,
            &CopilotSharedInput {
                key_updates: Some(key_patch(&[(
                    "openai",
                    Some("sk-read-secret"),
                    Some("https://api.openai.com/v1"),
                )])),
                ..CopilotSharedInput::default()
            },
        )
        .unwrap();
    fake.set_flag(|s| s.fail_get = true);
    let read_fail_store = store_with_keychain(&fake);
    let read_fail = read_fail_store.get_at_dir(&dir.0).unwrap();
    assert!(read_fail.keys_by_provider.is_empty());
    assert!(!read_fail.keychain_notice.is_empty());
    assert_eq!(
        fake.entries().get("openai").map(String::as_str),
        Some("sk-read-secret")
    );
    assert_dir_has_no_secret(&dir.0, "sk-read-secret");

    fake.set_flag(|s| s.fail_get = false);
    let read_ok_store = store_with_keychain(&fake);
    let read_ok = read_ok_store.get_at_dir(&dir.0).unwrap();
    assert_eq!(
        read_ok.keys_by_provider.get("openai").map(String::as_str),
        Some("sk-read-secret")
    );

    fake.set_flag(|s| s.fail_delete = true);
    let delete_fail = restored_store
        .set_at_dir(
            &dir.0,
            &CopilotSharedInput {
                key_updates: Some(key_patch(&[("openai", None, None)])),
                ..CopilotSharedInput::default()
            },
        )
        .unwrap();
    assert!(!delete_fail.keys_by_provider.contains_key("openai"));
    assert!(!delete_fail.keychain_notice.is_empty());
    assert_eq!(
        fake.entries().get("openai").map(String::as_str),
        Some("sk-read-secret")
    );
    fake.set_flag(|s| s.fail_delete = false);
    let after_delete_fail_store = store_with_keychain(&fake);
    let after_delete_fail = after_delete_fail_store.get_at_dir(&dir.0).unwrap();
    assert!(after_delete_fail.keys_by_provider.is_empty());
}

#[test]
fn keychain_hostile_inputs_and_stored_blobs_fail_closed() {
    let dir = TempDirGuard::new("keychain-hostile");
    let fake = FakeKeychain::available();
    let store = store_with_keychain(&fake);

    let bad_providers = [
        "../evil".to_string(),
        "OpenAI".to_string(),
        String::new(),
        "provider with space".to_string(),
        "p".repeat(MAX_PROVIDER_KIND_BYTES + 1),
    ];
    for bad in &bad_providers {
        let err = store
            .set_at_dir(
                &dir.0,
                &CopilotSharedInput {
                    keychain_enabled: Some(true),
                    key_updates: Some(key_patch(&[(bad.as_str(), Some("sk-bad-provider"), None)])),
                    ..CopilotSharedInput::default()
                },
            )
            .unwrap_err();
        assert!(!err.contains("sk-bad-provider"), "{err}");
    }
    assert!(fake.entries().is_empty());
    let (_, sets, _) = fake.calls();
    assert!(sets.is_empty());
    assert!(!store.get_at_dir(&dir.0).unwrap().keychain_enabled);

    let oversized = format!("sk-{}", "a".repeat(MAX_API_KEY_BYTES));
    let oversized_err = store
        .set_at_dir(
            &dir.0,
            &CopilotSharedInput {
                keychain_enabled: Some(true),
                key_updates: Some(key_patch(&[("openai", Some(oversized.as_str()), None)])),
                ..CopilotSharedInput::default()
            },
        )
        .unwrap_err();
    assert!(!oversized_err.contains("sk-"));
    assert!(store
        .set_at_dir(
            &dir.0,
            &CopilotSharedInput {
                keychain_enabled: Some(true),
                key_updates: Some(key_patch(&[("openai", Some("sk-bad\nkey"), None)])),
                ..CopilotSharedInput::default()
            },
        )
        .is_err());
    assert!(fake.entries().is_empty());

    let dir_blob = TempDirGuard::new("keychain-blob");
    let fake_blob = FakeKeychain::available();
    let store_blob = store_with_keychain(&fake_blob);
    store_blob
        .set_at_dir(
            &dir_blob.0,
            &CopilotSharedInput {
                keychain_enabled: Some(true),
                urls_by_provider: Some(map_of(&[("openai", "https://api.openai.com/v1")])),
                key_updates: Some(key_patch(&[(
                    "openai",
                    Some("sk-good-blob"),
                    Some("https://api.openai.com/v1"),
                )])),
                ..CopilotSharedInput::default()
            },
        )
        .unwrap();
    let stored_oversized = format!("sk-{}", "b".repeat(MAX_API_KEY_BYTES));
    fake_blob.set_flag(|s| {
        s.entries
            .insert("openai".to_string(), stored_oversized.clone());
    });
    let restarted_blob = store_with_keychain(&fake_blob);
    let blob_snap = restarted_blob.get_at_dir(&dir_blob.0).unwrap();
    assert!(blob_snap.keys_by_provider.is_empty());
    assert!(!blob_snap.keychain_notice.is_empty());
    assert!(!blob_snap.keychain_notice.contains("bbb"));

    for raw in [
        r#"{"keychainEnabled":true,"keychainProviders":["../evil"]}"#,
        r#"{"keychainEnabled":true,"keychainProviders":["OpenAI"]}"#,
        r#"{"keychainEnabled":"true"}"#,
        r#"{"keychainEnabled":true,"keychainSecret":"sk-nope"}"#,
    ] {
        assert!(parse_prefs_disk_bytes(raw.as_bytes()).is_err(), "{raw}");
    }
    let too_many = format!(
        r#"{{"keychainEnabled":true,"keychainProviders":[{}]}}"#,
        (0..=MAX_SHARED_PROVIDERS)
            .map(|i| format!("\"p{i}\""))
            .collect::<Vec<_>>()
            .join(",")
    );
    assert!(parse_prefs_disk_bytes(too_many.as_bytes()).is_err());

    let dir_invalid = TempDirGuard::new("keychain-invalid-disk");
    fs::write(
        dir_invalid.0.join(PREFS_FILE_NAME),
        r#"{"keychainEnabled":true,"keychainProviders":["../evil"]}"#,
    )
    .unwrap();
    let fake_invalid = FakeKeychain::available();
    let store_invalid = store_with_keychain(&fake_invalid);
    let invalid_snap = store_invalid.get_at_dir(&dir_invalid.0).unwrap();
    assert!(invalid_snap.keys_by_provider.is_empty());
    let (gets, _, _) = fake_invalid.calls();
    assert!(gets.is_empty());
}

#[test]
fn keychain_read_failure_survives_unrelated_save_and_restores_after_restart() {
    let dir = TempDirGuard::new("keychain-read-fail-save");
    let fake = FakeKeychain::available();
    let store = store_with_keychain(&fake);
    store
        .set_at_dir(
            &dir.0,
            &CopilotSharedInput {
                keychain_enabled: Some(true),
                urls_by_provider: Some(map_of(&[("openai", "https://api.openai.com/v1")])),
                key_updates: Some(key_patch(&[(
                    "openai",
                    Some("sk-read-fail-keep"),
                    Some("https://api.openai.com/v1"),
                )])),
                ..CopilotSharedInput::default()
            },
        )
        .unwrap();
    assert_eq!(
        fake.entries().get("openai").map(String::as_str),
        Some("sk-read-fail-keep")
    );

    fake.set_flag(|s| {
        s.get_calls.clear();
        s.set_calls.clear();
        s.delete_calls.clear();
        s.fail_get = true;
    });
    let failed_store = store_with_keychain(&fake);
    let read_failed = failed_store.get_at_dir(&dir.0).unwrap();
    assert!(read_failed.keys_by_provider.is_empty());
    assert_eq!(read_failed.keychain_notice, KEYCHAIN_NOTICE_READ_FAILED);

    let mut discovered = BTreeMap::new();
    discovered.insert(
        "openai".to_string(),
        vec![SharedDiscoveredModel {
            id: "gpt-4o".to_string(),
            name: "GPT-4o".to_string(),
            context_window: None,
            supports_reasoning: false,
        }],
    );
    let saved = failed_store
        .set_at_dir(
            &dir.0,
            &CopilotSharedInput {
                active_model: Some("gpt-4o".to_string()),
                discovered_updates: Some(discovered),
                ..CopilotSharedInput::default()
            },
        )
        .unwrap();
    assert!(saved.keys_by_provider.is_empty());
    assert_eq!(saved.keychain_notice, KEYCHAIN_NOTICE_READ_FAILED);
    assert_eq!(
        fake.entries().get("openai").map(String::as_str),
        Some("sk-read-fail-keep")
    );
    let (_, sets, deletes) = fake.calls();
    assert!(sets.is_empty());
    assert!(deletes.is_empty());
    let disk_prefs = load_prefs_strict_at_dir(&dir.0).unwrap();
    assert!(disk_prefs.keychain_enabled);
    assert_eq!(disk_prefs.keychain_providers, vec!["openai".to_string()]);

    fake.set_flag(|s| s.fail_get = false);
    let restarted = store_with_keychain(&fake);
    let restored = restarted.get_at_dir(&dir.0).unwrap();
    assert_eq!(
        restored.keys_by_provider.get("openai").map(String::as_str),
        Some("sk-read-fail-keep")
    );
    assert_eq!(
        restored
            .key_urls_by_provider
            .get("openai")
            .map(String::as_str),
        Some("https://api.openai.com/v1")
    );
    assert!(restored.keychain_notice.is_empty());
}

#[test]
fn keychain_disabled_flag_and_stale_index_never_call_keychain() {
    let dir = TempDirGuard::new("keychain-disabled-delete");
    let fake = FakeKeychain::available();
    let store = store_with_keychain(&fake);
    store
        .set_at_dir(
            &dir.0,
            &CopilotSharedInput {
                urls_by_provider: Some(map_of(&[("openai", "https://api.openai.com/v1")])),
                key_updates: Some(key_patch(&[(
                    "openai",
                    Some("sk-off-ram"),
                    Some("https://api.openai.com/v1"),
                )])),
                ..CopilotSharedInput::default()
            },
        )
        .unwrap();
    let after_delete = store
        .set_at_dir(
            &dir.0,
            &CopilotSharedInput {
                keychain_enabled: Some(false),
                key_updates: Some(key_patch(&[("openai", None, None)])),
                ..CopilotSharedInput::default()
            },
        )
        .unwrap();
    assert!(!after_delete.keychain_enabled);
    assert!(after_delete.keys_by_provider.is_empty());
    assert!(fake.entries().is_empty());
    let (gets, sets, deletes) = fake.calls();
    assert!(gets.is_empty());
    assert!(sets.is_empty());
    assert!(deletes.is_empty());

    let dir_stale = TempDirGuard::new("keychain-disabled-stale-index");
    fs::write(
        dir_stale.0.join(PREFS_FILE_NAME),
        r#"{"keychainEnabled":false,"keychainProviders":["openai"]}"#,
    )
    .unwrap();
    let fake_stale = FakeKeychain::available();
    let store_stale = store_with_keychain(&fake_stale);
    let stale = store_stale
        .set_at_dir(
            &dir_stale.0,
            &CopilotSharedInput {
                active_model: Some("gpt-4o".to_string()),
                ..CopilotSharedInput::default()
            },
        )
        .unwrap();
    assert!(!stale.keychain_enabled);
    assert!(stale.keychain_notice.is_empty());
    let (gets, sets, deletes) = fake_stale.calls();
    assert!(gets.is_empty());
    assert!(sets.is_empty());
    assert!(deletes.is_empty());
    let disk_raw = fs::read_to_string(dir_stale.0.join(PREFS_FILE_NAME)).unwrap();
    assert!(disk_raw.contains("\"keychainProviders\":[]"), "{disk_raw}");
}

#[test]
fn keychain_key_without_saved_endpoint_stays_out_of_ram_with_notice() {
    let dir = TempDirGuard::new("keychain-no-endpoint");
    let fake = FakeKeychain::available();
    let store = store_with_keychain(&fake);
    store
        .set_at_dir(
            &dir.0,
            &CopilotSharedInput {
                keychain_enabled: Some(true),
                key_updates: Some(key_patch(&[("openai", Some("sk-no-endpoint"), None)])),
                ..CopilotSharedInput::default()
            },
        )
        .unwrap();
    assert_eq!(
        fake.entries().get("openai").map(String::as_str),
        Some("sk-no-endpoint")
    );
    let restarted = store_with_keychain(&fake);
    let snap = restarted.get_at_dir(&dir.0).unwrap();
    assert!(snap.keychain_enabled);
    assert!(snap.keys_by_provider.is_empty());
    assert!(snap.key_urls_by_provider.is_empty());
    assert_eq!(snap.keychain_notice, KEYCHAIN_NOTICE_ENDPOINT_MISSING);
    assert_eq!(
        fake.entries().get("openai").map(String::as_str),
        Some("sk-no-endpoint")
    );
    let saved = restarted
        .set_at_dir(
            &dir.0,
            &CopilotSharedInput {
                active_model: Some("gpt-4o".to_string()),
                ..CopilotSharedInput::default()
            },
        )
        .unwrap();
    assert_eq!(saved.keychain_notice, snap.keychain_notice);
    assert_eq!(
        fake.entries().get("openai").map(String::as_str),
        Some("sk-no-endpoint")
    );
}
