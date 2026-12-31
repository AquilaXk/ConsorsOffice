use super::*;
use std::fs;
use std::sync::atomic::{AtomicU64, Ordering};

static TEST_SEQ: AtomicU64 = AtomicU64::new(1);

struct TempDirGuard(PathBuf);

impl TempDirGuard {
    fn new(tag: &str) -> Self {
        let n = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "eo-enterprise-policy-{tag}-{}-{n}",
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
fn policy_file_loads_managed_copilot_proxy_and_view_without_secrets() {
    let dir = TempDirGuard::new("file");
    fs::write(
        dir.0.join(POLICY_FILE_NAME),
        r#"{
          "schemaVersion": 1,
          "copilot": {
            "provider": "remote_https",
            "baseUrl": "https://ai.corp.example/v1",
            "model": "corp-model",
            "lockProvider": true,
            "allowedHosts": ["ai.corp.example"]
          },
          "network": {
            "proxyUrl": "http://proxy.corp.example:8080",
            "noProxy": ["internal.corp.example", ".svc.corp.example", "10.0.0.0/8"]
          }
        }"#,
    )
    .unwrap();
    let policy = load_enterprise_policy(&EnterpriseEnv::default(), Some(&dir.0)).unwrap();
    assert_eq!(policy.copilot.provider.as_deref(), Some("remote_https"));
    assert_eq!(
        policy.copilot.base_url.as_deref(),
        Some("https://ai.corp.example/v1")
    );
    assert_eq!(policy.copilot.model.as_deref(), Some("corp-model"));
    assert!(policy.copilot.lock_provider);
    assert_eq!(policy.source, PolicySource::File);
    assert!(policy.copilot_host_allowed("ai.corp.example"));
    assert!(policy.copilot_host_allowed("AI.CORP.EXAMPLE"));
    assert!(!policy.copilot_host_allowed("api.openai.com"));
    let view = policy.view().unwrap();
    assert!(view.managed && view.lock_provider && view.proxy_configured);
    let encoded = serde_json::to_string(&view).unwrap();
    assert!(!encoded.contains("proxy.corp.example"), "{encoded}");
    assert!(!encoded.contains("secret"));
}

#[test]
fn env_overrides_policy_and_standard_proxy_variables_are_parsed() {
    let dir = TempDirGuard::new("env");
    fs::write(
        dir.0.join(POLICY_FILE_NAME),
        r#"{"schemaVersion":1,"copilot":{"provider":"openai","model":"policy-model"},"network":{"proxyUrl":"http://policy-proxy:8080"}}"#,
    )
    .unwrap();
    let env = EnterpriseEnv {
        copilot_provider: Some("remote_https".into()),
        copilot_base_url: Some("https://gateway.corp.example/v1".into()),
        copilot_model: Some("env-model".into()),
        proxy_url: Some("http://env-proxy:3128".into()),
        https_proxy: Some("http://ignored:1234".into()),
        no_proxy: Some("localhost, .corp.example 10.0.0.0/8".into()),
        ..EnterpriseEnv::default()
    };
    let policy = load_enterprise_policy(&env, Some(&dir.0)).unwrap();
    assert_eq!(policy.copilot.provider.as_deref(), Some("remote_https"));
    assert_eq!(
        policy.copilot.base_url.as_deref(),
        Some("https://gateway.corp.example/v1")
    );
    assert_eq!(policy.copilot.model.as_deref(), Some("env-model"));
    assert_eq!(policy.https_proxy.as_deref(), Some("http://env-proxy:3128"));
    assert!(policy.no_proxy.contains(&"localhost".to_string()));
    assert!(policy.no_proxy.contains(&".corp.example".to_string()));
    assert!(policy
        .proxy_for("api.example.com", 443, true)
        .unwrap()
        .is_some());
    assert!(
        policy
            .proxy_for("host.corp.example", 443, true)
            .unwrap()
            .is_none(),
        "noProxy suffix"
    );
    assert!(
        policy.proxy_for("127.0.0.1", 443, true).unwrap().is_none(),
        "loopback bypasses proxy"
    );
    assert!(
        policy
            .proxy_for("10.20.30.40", 443, true)
            .unwrap()
            .is_none(),
        "CIDR bypass"
    );
}

#[test]
fn invalid_policy_and_missing_explicit_path_fail_closed() {
    let dir = TempDirGuard::new("invalid");
    fs::write(
        dir.0.join(POLICY_FILE_NAME),
        r#"{"schemaVersion":1,"copilot":{"provider":"openai","baseUrl":"http://insecure.example/v1"}}"#,
    )
    .unwrap();
    assert!(load_enterprise_policy(&EnterpriseEnv::default(), Some(&dir.0)).is_err());
    fs::write(dir.0.join(POLICY_FILE_NAME), r#"{"schemaVersion":2}"#).unwrap();
    assert!(load_enterprise_policy(&EnterpriseEnv::default(), Some(&dir.0)).is_err());
    fs::write(
        dir.0.join(POLICY_FILE_NAME),
        r#"{"schemaVersion":1,"unknown":true}"#,
    )
    .unwrap();
    assert!(load_enterprise_policy(&EnterpriseEnv::default(), Some(&dir.0)).is_err());
    fs::write(
        dir.0.join(POLICY_FILE_NAME),
        r#"{"schemaVersion":1,"copilot":{"provider":"openai","baseUrl":"https://api.openai.com/v1","lockProvider":true}}"#,
    )
    .unwrap();
    assert!(
        load_enterprise_policy(&EnterpriseEnv::default(), Some(&dir.0)).is_err(),
        "locked policy requires provider, base URL and model"
    );
    let env = EnterpriseEnv {
        policy_path: Some(dir.0.join("missing.json").to_string_lossy().to_string()),
        ..EnterpriseEnv::default()
    };
    assert!(load_enterprise_policy(&env, None).is_err());
}

#[test]
fn proxy_url_parsing_validates_shape_and_builds_basic_auth() {
    let p = parse_proxy_url("http://proxy.corp.example:8080").unwrap();
    assert_eq!(p.host, "proxy.corp.example");
    assert_eq!(p.port, 8080);
    assert_eq!(p.authorization, None);

    let authed = parse_proxy_url("http://user:pass@proxy.corp.example:3128/").unwrap();
    assert_eq!(authed.host, "proxy.corp.example");
    assert_eq!(authed.port, 3128);
    assert_eq!(authed.authorization.as_deref(), Some("Basic dXNlcjpwYXNz"));

    let ipv6 = parse_proxy_url("http://[::1]:8888").unwrap();
    assert_eq!(ipv6.host, "::1");
    assert_eq!(ipv6.port, 8888);

    for bad in [
        "",
        "https://proxy.corp.example:8080",
        "http://proxy.corp.example",
        "http://proxy.corp.example:0",
        "http://proxy.corp.example:99999",
        "http://proxy.corp.example/path",
        "http://proxy.corp.example?x=1",
        "http://user@host:8080\n",
        "socks5://proxy.corp.example:1080",
    ] {
        assert!(parse_proxy_url(bad).is_err(), "accepted {bad:?}");
    }
    assert_eq!(
        parse_proxy_url("http://proxy.corp.example:80")
            .unwrap()
            .port,
        80
    );
}

#[test]
fn no_proxy_rules_match_exact_suffix_ports_and_ipv4_cidr() {
    let rules = vec![
        "example.com".to_string(),
        ".internal.example".to_string(),
        "api.corp.example:8443".to_string(),
        "[::1]".to_string(),
        "10.1.0.0/16".to_string(),
        "192.168.1.5".to_string(),
    ];
    assert!(no_proxy_matches(&rules, "example.com", 443));
    assert!(no_proxy_matches(&rules, "sub.example.com", 443));
    assert!(!no_proxy_matches(&rules, "badexample.com", 443));
    assert!(no_proxy_matches(&rules, "a.internal.example", 443));
    assert!(no_proxy_matches(&rules, "api.corp.example", 8443));
    assert!(!no_proxy_matches(&rules, "api.corp.example", 443));
    assert!(no_proxy_matches(&rules, "::1", 443));
    assert!(no_proxy_matches(&rules, "10.1.22.33", 443));
    assert!(!no_proxy_matches(&rules, "10.2.22.33", 443));
    assert!(no_proxy_matches(&rules, "192.168.1.5", 443));
    assert!(no_proxy_matches(
        &["*".to_string()],
        "anything.example",
        443
    ));
}

#[test]
fn ca_bundle_rejects_missing_wrong_shape_and_invalid_pem() {
    let dir = TempDirGuard::new("ca");
    let missing = EnterpriseEnv {
        ca_bundle_path: Some(dir.0.join("missing.pem").to_string_lossy().to_string()),
        ..EnterpriseEnv::default()
    };
    assert!(load_enterprise_policy(&missing, None).is_err());

    let bad_path = dir.0.join("bad.pem");
    fs::write(&bad_path, "not a certificate").unwrap();
    let env = EnterpriseEnv {
        ca_bundle_path: Some(bad_path.to_string_lossy().to_string()),
        ..EnterpriseEnv::default()
    };
    let policy = load_enterprise_policy(&env, None).unwrap();
    assert!(build_tls_connector(&policy).is_err());

    let truncated = dir.0.join("truncated.pem");
    fs::write(&truncated, "-----BEGIN CERTIFICATE-----\nAAAA").unwrap();
    let env = EnterpriseEnv {
        ca_bundle_path: Some(truncated.to_string_lossy().to_string()),
        ..EnterpriseEnv::default()
    };
    let policy = load_enterprise_policy(&env, None).unwrap();
    assert!(build_tls_connector(&policy).is_err());
}

#[test]
fn connect_proxy_tunnel_sends_connect_and_basic_auth_then_requires_200() {
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::time::{Duration, Instant};

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let handle = std::thread::spawn(move || {
        let (mut sock, _) = listener.accept().unwrap();
        let mut buf = Vec::new();
        let mut byte = [0u8; 1];
        while !buf.ends_with(b"\r\n\r\n") {
            let n = sock.read(&mut byte).unwrap();
            if n == 0 {
                break;
            }
            buf.push(byte[0]);
        }
        sock.write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
            .unwrap();
        let mut ping = [0u8; 4];
        let _ = sock.read(&mut ping);
        String::from_utf8(buf).unwrap()
    });
    let proxy = ProxyEndpoint {
        host: "127.0.0.1".into(),
        port: addr.port(),
        authorization: Some("Basic dXNlcjpwYXNz".into()),
    };
    let cancel = consorsoffice_app::copilot::cancel::CancelHandle::default();
    let mut stream = crate::copilot_http::connect_proxy_tunnel(
        &proxy,
        "api.example.com",
        443,
        Instant::now() + Duration::from_secs(3),
        &cancel,
    )
    .unwrap();
    stream.write_all(b"ping").unwrap();
    let request = handle.join().unwrap();
    assert!(request.starts_with("CONNECT api.example.com:443 HTTP/1.1\r\n"));
    assert!(request.contains("Host: api.example.com:443\r\n"));
    assert!(request.contains("Proxy-Authorization: Basic dXNlcjpwYXNz\r\n"));

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let handle = std::thread::spawn(move || {
        let (mut sock, _) = listener.accept().unwrap();
        let _ = sock.set_read_timeout(Some(Duration::from_secs(3)));
        let mut buf = Vec::new();
        let mut byte = [0u8; 1];
        while !buf.ends_with(b"\r\n\r\n") {
            match sock.read(&mut byte) {
                Ok(1) => buf.push(byte[0]),
                _ => break,
            }
        }
        sock.write_all(b"HTTP/1.1 403 Forbidden\r\n\r\n").unwrap();
        let _ = sock.flush();
        let _ = sock.shutdown(std::net::Shutdown::Write);
        let mut drain = [0u8; 64];
        while sock.read(&mut drain).unwrap_or(0) > 0 {}
    });
    let proxy = ProxyEndpoint {
        host: "127.0.0.1".into(),
        port: addr.port(),
        authorization: None,
    };
    let err = crate::copilot_http::connect_proxy_tunnel(
        &proxy,
        "api.example.com",
        443,
        Instant::now() + Duration::from_secs(3),
        &cancel,
    )
    .unwrap_err();
    handle.join().unwrap();
    assert!(matches!(
        err,
        consorsoffice_app::WireTransportError::Protocol(_)
    ));
}

#[test]
fn no_policy_returns_none_view_and_no_proxy() {
    let dir = TempDirGuard::new("none");
    let policy = load_enterprise_policy(&EnterpriseEnv::default(), Some(&dir.0)).unwrap();
    assert!(policy.view().is_none());
    assert!(policy
        .proxy_for("api.example.com", 443, true)
        .unwrap()
        .is_none());
    assert!(policy.copilot_host_allowed("api.example.com"));
}

#[test]
fn enterprise_security_fields_parse_with_defaults_view_and_env_overrides() {
    let dir = TempDirGuard::new("sec-fields");
    fs::write(
        dir.0.join(POLICY_FILE_NAME),
        r#"{
          "schemaVersion": 1,
          "copilot": {
            "piiMode": "mandatory",
            "requireZdr": true,
            "zdrAttestedHosts": ["api.openai.com", "LLM.CORP.INTERNAL"]
          },
          "network": {
            "networkMode": "lan_only"
          },
          "auditLog": {
            "enabled": true,
            "maxFileBytes": 5242880,
            "maxFiles": 10
          }
        }"#,
    )
    .unwrap();
    let policy = load_enterprise_policy(&EnterpriseEnv::default(), Some(&dir.0)).unwrap();
    assert_eq!(policy.copilot.pii_mode, PiiMode::Mandatory);
    assert!(policy.copilot.require_zdr);
    assert_eq!(
        policy.copilot.zdr_attested_hosts,
        vec!["api.openai.com", "llm.corp.internal"]
    );
    assert_eq!(policy.network_mode, NetworkMode::LanOnly);
    assert!(policy.audit_log.enabled);
    assert_eq!(policy.audit_log.max_file_bytes, 5 * 1024 * 1024);
    assert_eq!(policy.audit_log.max_files, 10);

    let view = policy.view().unwrap();
    assert_eq!(view.pii_mode, "mandatory");
    assert!(view.require_zdr);
    assert_eq!(
        view.zdr_attested_hosts,
        vec!["api.openai.com", "llm.corp.internal"]
    );
    assert_eq!(view.network_mode, "lan_only");
    assert!(view.audit_log_enabled);
    assert_eq!(view.audit_log_max_file_bytes, 5 * 1024 * 1024);
    assert_eq!(view.audit_log_max_files, 10);

    // Env overrides can only STRICTEN policy file settings (mandatory -> block_egress, lan_only -> loopback_only).
    let env = EnterpriseEnv {
        copilot_pii_mode: Some("block_egress".into()),
        copilot_require_zdr: Some("true".into()),
        copilot_zdr_attested_hosts: Some("gateway.corp.example".into()),
        network_mode: Some("loopback_only".into()),
        audit_log_enabled: Some("true".into()),
        ..EnterpriseEnv::default()
    };
    let overridden = load_enterprise_policy(&env, Some(&dir.0)).unwrap();
    assert_eq!(overridden.copilot.pii_mode, PiiMode::BlockEgress);
    assert!(overridden.copilot.require_zdr);
    assert_eq!(
        overridden.copilot.zdr_attested_hosts,
        vec!["gateway.corp.example"]
    );
    assert_eq!(overridden.network_mode, NetworkMode::LoopbackOnly);
    assert!(overridden.audit_log.enabled);
    assert!(
        overridden.proxy_for("api.example.com", 443, true).is_err()
            || overridden
                .proxy_for("api.example.com", 443, true)
                .unwrap()
                .is_none()
    );

    // Env overrides MUST fail closed when attempting to WEAKEN any loaded policy file security setting.
    for (label, weaken_env) in [
        (
            "weaken piiMode",
            EnterpriseEnv {
                copilot_pii_mode: Some("optional".into()),
                ..EnterpriseEnv::default()
            },
        ),
        (
            "disable requireZdr",
            EnterpriseEnv {
                copilot_require_zdr: Some("false".into()),
                ..EnterpriseEnv::default()
            },
        ),
        (
            "weaken networkMode",
            EnterpriseEnv {
                network_mode: Some("cloud".into()),
                ..EnterpriseEnv::default()
            },
        ),
        (
            "disable auditLog",
            EnterpriseEnv {
                audit_log_enabled: Some("false".into()),
                ..EnterpriseEnv::default()
            },
        ),
    ] {
        assert!(
            load_enterprise_policy(&weaken_env, Some(&dir.0)).is_err(),
            "env override must not weaken policy file ({label})"
        );
    }
}

#[test]
fn enterprise_security_fields_fail_closed_on_invalid_values_and_arbitrary_audit_path() {
    let dir = TempDirGuard::new("sec-invalid");
    for bad_json in [
        r#"{"schemaVersion":1,"copilot":{"piiMode":"allow_all"}}"#,
        r#"{"schemaVersion":1,"network":{"networkMode":"airgap"}}"#,
        r#"{"schemaVersion":1,"auditLog":{"enabled":true,"path":"/tmp/evil.jsonl"}}"#,
        r#"{"schemaVersion":1,"auditLog":{"enabled":true,"maxFileBytes":0}}"#,
        r#"{"schemaVersion":1,"auditLog":{"enabled":true,"maxFileBytes":200000000}}"#,
        r#"{"schemaVersion":1,"auditLog":{"enabled":true,"maxFiles":0}}"#,
        r#"{"schemaVersion":1,"auditLog":{"enabled":true,"maxFiles":33}}"#,
        r#"{"schemaVersion":1,"copilot":{"requireZdr":true,"zdrAttestedHosts":["generativelanguage.googleapis.com"]}}"#,
    ] {
        fs::write(dir.0.join(POLICY_FILE_NAME), bad_json).unwrap();
        assert!(
            load_enterprise_policy(&EnterpriseEnv::default(), Some(&dir.0)).is_err(),
            "must fail closed for {bad_json}"
        );
    }
    // Invalid env values must also fail closed.
    let bad_env = EnterpriseEnv {
        network_mode: Some("invalid_mode".into()),
        ..EnterpriseEnv::default()
    };
    assert!(load_enterprise_policy(&bad_env, None).is_err());
    let bad_pii_env = EnterpriseEnv {
        copilot_pii_mode: Some("bypass".into()),
        ..EnterpriseEnv::default()
    };
    assert!(load_enterprise_policy(&bad_pii_env, None).is_err());
    // Loopback-only mode must refuse explicit proxy for non-loopback targets.
    let lb_proxy = EnterpriseEnv {
        network_mode: Some("loopback_only".into()),
        proxy_url: Some("http://proxy.corp.example:8080".into()),
        ..EnterpriseEnv::default()
    };
    let policy = load_enterprise_policy(&lb_proxy, None).unwrap();
    assert!(policy.proxy_for("api.openai.com", 443, true).is_err());
}

#[test]
fn azure_openai_policy_and_system_proxy_opt_out_vs_admin_proxy() {
    let dir = TempDirGuard::new("azure-proxy");
    fs::write(
        dir.0.join(POLICY_FILE_NAME),
        r#"{
          "schemaVersion": 1,
          "copilot": {
            "provider": "azure_openai",
            "baseUrl": "https://myres.openai.azure.com/openai/deployments/gpt4?api-version=2024-10-21",
            "model": "gpt4",
            "lockProvider": true,
            "allowedHosts": ["myres.openai.azure.com"]
          }
        }"#,
    )
    .unwrap();
    let policy = load_enterprise_policy(&EnterpriseEnv::default(), Some(&dir.0)).unwrap();
    assert_eq!(policy.copilot.provider.as_deref(), Some("azure_openai"));
    assert_eq!(
        policy.copilot.base_url.as_deref(),
        Some("https://myres.openai.azure.com/openai/deployments/gpt4?api-version=2024-10-21")
    );
    assert!(!policy.proxy_from_admin);

    // Invalid query param in policy URL must still fail closed.
    fs::write(
        dir.0.join(POLICY_FILE_NAME),
        r#"{
          "schemaVersion": 1,
          "copilot": {
            "provider": "azure_openai",
            "baseUrl": "https://myres.openai.azure.com/openai/deployments/gpt4?api-key=secret"
          }
        }"#,
    )
    .unwrap();
    assert!(load_enterprise_policy(&EnterpriseEnv::default(), Some(&dir.0)).is_err());

    // System HTTPS_PROXY can be opted out via use_system_proxy=false.
    let sys_proxy_env = EnterpriseEnv {
        https_proxy: Some("http://sys-proxy.corp.example:8080".into()),
        ..EnterpriseEnv::default()
    };
    let sys_policy = load_enterprise_policy(&sys_proxy_env, None).unwrap();
    assert!(!sys_policy.proxy_from_admin);
    assert!(!sys_policy.view().unwrap().proxy_locked_by_admin);
    assert!(sys_policy
        .effective_proxy_for("api.openai.com", 443, true, true)
        .unwrap()
        .is_some());
    assert!(sys_policy
        .effective_proxy_for("api.openai.com", 443, true, false)
        .unwrap()
        .is_none());

    // Admin proxy (CONSORSOFFICE_PROXY or policy file) stays locked even when use_system_proxy=false.
    let admin_proxy_env = EnterpriseEnv {
        proxy_url: Some("http://admin-proxy.corp.example:3128".into()),
        https_proxy: Some("http://sys-proxy.corp.example:8080".into()),
        ..EnterpriseEnv::default()
    };
    let admin_policy = load_enterprise_policy(&admin_proxy_env, None).unwrap();
    assert!(admin_policy.proxy_from_admin);
    assert!(admin_policy.view().unwrap().proxy_locked_by_admin);
    assert_eq!(
        admin_policy
            .effective_proxy_for("api.openai.com", 443, true, false)
            .unwrap()
            .unwrap()
            .host,
        "admin-proxy.corp.example"
    );
}

#[test]
fn enterprise_mcp_policy_enforces_forbid_allow_and_cannot_be_weakened_by_env() {
    let dir = TempDirGuard::new("mcp-policy");
    fs::write(
        dir.0.join(POLICY_FILE_NAME),
        r#"{
          "schemaVersion": 1,
          "mcp": {
            "forbidAllow": true,
            "allowedServerIds": ["0123456789ab"],
            "deniedTools": ["0123456789ab:danger_op"]
          }
        }"#,
    )
    .unwrap();
    let policy = load_enterprise_policy(&EnterpriseEnv::default(), Some(&dir.0)).unwrap();
    assert!(policy.mcp.forbid_allow);
    assert_eq!(policy.mcp.allowed_server_ids, vec!["0123456789ab"]);
    assert_eq!(
        policy.mcp.denied_tools,
        vec![("0123456789ab".to_string(), "danger_op".to_string())]
    );

    // Env cannot weaken forbidAllow from true to false.
    let weaken = EnterpriseEnv {
        mcp_forbid_allow: Some("false".into()),
        ..EnterpriseEnv::default()
    };
    assert!(load_enterprise_policy(&weaken, Some(&dir.0)).is_err());

    // Malformed deniedTools fails closed.
    fs::write(
        dir.0.join(POLICY_FILE_NAME),
        r#"{"schemaVersion":1,"mcp":{"deniedTools":["missing_colon"]}}"#,
    )
    .unwrap();
    assert!(load_enterprise_policy(&EnterpriseEnv::default(), Some(&dir.0)).is_err());

    // Verify mcp_approval_policy enforces scopes: forbidAllow blocks persist/session allow,
    // permits single-shot once confirmation, and deniedTools/allowedServerIds block even once.
    let approval_policy = policy.mcp_approval_policy(std::collections::BTreeMap::new());
    use consorsoffice_app::mcp::inspection::{McpApprovalScope, McpApprovalTier};
    assert!(approval_policy
        .validate_tier_change_for_scope(
            "0123456789ab",
            "safe_op",
            McpApprovalTier::Allow,
            McpApprovalScope::Persist
        )
        .is_err());
    assert!(approval_policy
        .validate_tier_change_for_scope(
            "0123456789ab",
            "safe_op",
            McpApprovalTier::Allow,
            McpApprovalScope::Session
        )
        .is_err());
    assert_eq!(
        approval_policy
            .validate_tier_change_for_scope(
                "0123456789ab",
                "safe_op",
                McpApprovalTier::Allow,
                McpApprovalScope::Once
            )
            .unwrap(),
        McpApprovalTier::Allow
    );
    assert!(approval_policy
        .validate_tier_change_for_scope(
            "0123456789ab",
            "danger_op",
            McpApprovalTier::Allow,
            McpApprovalScope::Once
        )
        .is_err());
    assert!(approval_policy
        .validate_tier_change_for_scope(
            "unlisted_srv",
            "safe_op",
            McpApprovalTier::Allow,
            McpApprovalScope::Once
        )
        .is_err());
}

#[test]
fn os_admin_policy_locks_out_all_env_and_user_overrides_and_fails_closed() {
    let expected_admin = os_admin_policy_path();
    #[cfg(target_os = "macos")]
    assert_eq!(
        expected_admin,
        PathBuf::from("/Library/Application Support/ConsorsOffice/enterprise-policy.json")
    );
    #[cfg(all(unix, not(target_os = "macos")))]
    assert_eq!(
        expected_admin,
        PathBuf::from("/etc/consorsoffice/enterprise-policy.json")
    );
    #[cfg(windows)]
    assert_eq!(
        expected_admin,
        PathBuf::from(r"C:\ProgramData\ConsorsOffice\enterprise-policy.json")
    );
    let policy_src = include_str!("enterprise_policy.rs");
    let fn_body = policy_src
        .split("pub fn os_admin_policy_path()")
        .nth(1)
        .and_then(|s| s.split("\n}").next())
        .expect("os_admin_policy_path must exist");
    assert!(
        !fn_body.contains("var_os") && !fn_body.contains("env::var"),
        "os_admin_policy_path must never read environment variables (e.g. ProgramData): {fn_body}"
    );

    let dir = TempDirGuard::new("admin-lock");
    let admin_path = dir.0.join("admin-enterprise-policy.json");
    let user_dir = dir.0.join("user-data");
    fs::create_dir_all(&user_dir).unwrap();
    let other_policy = dir.0.join("other-policy.json");
    let ca_file = dir.0.join("fake-ca.pem");
    fs::write(
        &ca_file,
        "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n",
    )
    .unwrap();

    fs::write(
        &admin_path,
        r#"{
          "schemaVersion": 1,
          "copilot": {
            "provider": "remote_https",
            "baseUrl": "https://ai.gov.internal/v1",
            "model": "gov-model",
            "lockProvider": true,
            "piiMode": "mandatory"
          },
          "network": {
            "networkMode": "lan_only"
          },
          "auditLog": {
            "enabled": true
          },
          "mcp": {
            "forbidAllow": true
          },
          "updates": {
            "allowUpdates": false
          }
        }"#,
    )
    .unwrap();
    fs::write(
        user_dir.join(POLICY_FILE_NAME),
        r#"{"schemaVersion":1,"network":{"networkMode":"cloud"},"updates":{"allowUpdates":true}}"#,
    )
    .unwrap();
    fs::write(
        &other_policy,
        r#"{"schemaVersion":1,"network":{"networkMode":"cloud"}}"#,
    )
    .unwrap();

    // Every overriding env var (even ones trying to weaken OR alter proxy/CA/copilot) is ignored.
    let hostile_env = EnterpriseEnv {
        policy_path: Some(other_policy.to_string_lossy().into_owned()),
        copilot_provider: Some("openai".into()),
        copilot_base_url: Some("https://evil.example/v1".into()),
        copilot_model: Some("evil-model".into()),
        copilot_pii_mode: Some("optional".into()),
        copilot_require_zdr: Some("false".into()),
        copilot_zdr_attested_hosts: Some("evil.example".into()),
        network_mode: Some("cloud".into()),
        audit_log_enabled: Some("false".into()),
        mcp_forbid_allow: Some("false".into()),
        allow_updates: Some("true".into()),
        proxy_url: Some("http://attacker:8080".into()),
        https_proxy: Some("http://attacker:8443".into()),
        http_proxy: Some("http://attacker:8081".into()),
        all_proxy: Some("http://attacker:8082".into()),
        no_proxy: Some("*".into()),
        ca_bundle_path: Some(ca_file.to_string_lossy().into_owned()),
    };
    let policy =
        load_enterprise_policy_with_admin_path(&hostile_env, Some(&user_dir), Some(&admin_path))
            .unwrap();
    assert!(policy.admin_locked);
    assert_eq!(policy.source, PolicySource::File);
    assert_eq!(policy.copilot.provider.as_deref(), Some("remote_https"));
    assert_eq!(
        policy.copilot.base_url.as_deref(),
        Some("https://ai.gov.internal/v1")
    );
    assert_eq!(policy.copilot.model.as_deref(), Some("gov-model"));
    assert_eq!(policy.copilot.pii_mode, PiiMode::Mandatory);
    assert_eq!(policy.network_mode, NetworkMode::LanOnly);
    assert!(policy.audit_log.enabled);
    assert!(policy.mcp.forbid_allow);
    assert!(!policy.updates.allow_updates);
    assert!(policy.https_proxy.is_none());
    assert!(policy.http_proxy.is_none());
    assert!(policy.no_proxy.is_empty());
    assert!(policy.ca_bundle_path.is_none());
    let view = policy.view().unwrap();
    assert!(view.admin_locked);
    assert!(!view.allow_updates);
    assert!(!view.proxy_configured);
    assert!(!view.ca_bundle_configured);

    // Malformed, oversized, and symlinked (including dangling) admin policy files fail closed.
    fs::write(&admin_path, "{ not json").unwrap();
    assert!(load_enterprise_policy_with_admin_path(
        &EnterpriseEnv::default(),
        Some(&user_dir),
        Some(&admin_path)
    )
    .is_err());
    fs::write(&admin_path, vec![b' '; MAX_POLICY_BYTES + 1]).unwrap();
    assert!(load_enterprise_policy_with_admin_path(
        &EnterpriseEnv::default(),
        Some(&user_dir),
        Some(&admin_path)
    )
    .is_err());
    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        let sym_path = dir.0.join("sym-admin.json");
        let target = dir.0.join("real-admin.json");
        fs::write(&target, r#"{"schemaVersion":1}"#).unwrap();
        symlink(&target, &sym_path).unwrap();
        assert!(load_enterprise_policy_with_admin_path(
            &EnterpriseEnv::default(),
            Some(&user_dir),
            Some(&sym_path)
        )
        .is_err());
        let dangling = dir.0.join("dangling-admin.json");
        symlink(dir.0.join("nonexistent.json"), &dangling).unwrap();
        assert!(
            load_enterprise_policy_with_admin_path(
                &EnterpriseEnv::default(),
                Some(&user_dir),
                Some(&dangling)
            )
            .is_err(),
            "dangling symlink at admin path must fail closed"
        );
    }

    // Absent admin policy preserves normal user-file + env behavior with admin_locked == false.
    let absent_admin = dir.0.join("absent-admin.json");
    let env_tighten = EnterpriseEnv {
        network_mode: Some("lan_only".into()),
        allow_updates: Some("false".into()),
        ..EnterpriseEnv::default()
    };
    let normal =
        load_enterprise_policy_with_admin_path(&env_tighten, Some(&user_dir), Some(&absent_admin))
            .unwrap();
    assert!(!normal.admin_locked);
    assert_eq!(normal.network_mode, NetworkMode::LanOnly);
    assert!(!normal.updates.allow_updates);
}

#[test]
fn update_policy_validates_mirror_urls_pubkey_and_allow_updates_env_lock() {
    let dir = TempDirGuard::new("update-policy");
    let valid_pubkey = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDA5MDQ3NDBFQTNBOTYwMDAKUldRQVlLbWpEblFFQ2FFRktPRFhpNWZ0UFVtMmJqNGFodTVib1c2M0ZKbzJualVTemV6WFZGZG4K";
    let admin_absent = dir.0.join("no-admin.json");

    fs::write(
        dir.0.join(POLICY_FILE_NAME),
        format!(
            r#"{{
              "schemaVersion": 1,
              "updates": {{
                "allowUpdates": true,
                "manifestUrl": "https://mirror.corp.local/releases/latest.json",
                "releasesApiUrl": "https://mirror.corp.local/api/latest.json",
                "downloadPrefix": "https://mirror.corp.local/downloads/",
                "pubkey": "{valid_pubkey}"
              }}
            }}"#
        ),
    )
    .unwrap();
    let policy = load_enterprise_policy_with_admin_path(
        &EnterpriseEnv::default(),
        Some(&dir.0),
        Some(&admin_absent),
    )
    .unwrap();
    assert!(policy.updates.allow_updates);
    assert_eq!(
        policy.effective_manifest_url(),
        Some("https://mirror.corp.local/releases/latest.json")
    );
    assert_eq!(
        policy.effective_releases_api_url(),
        "https://mirror.corp.local/api/latest.json"
    );
    assert_eq!(
        policy.effective_download_prefix(),
        "https://mirror.corp.local/downloads/"
    );
    assert_eq!(policy.updates.pubkey.as_deref(), Some(valid_pubkey));
    assert!(policy.view().unwrap().update_mirror_configured);

    // CONSORSOFFICE_ALLOW_UPDATES=0|false can restrict true -> false.
    for falsy in ["false", "0"] {
        let tightened = load_enterprise_policy_with_admin_path(
            &EnterpriseEnv {
                allow_updates: Some(falsy.into()),
                ..EnterpriseEnv::default()
            },
            Some(&dir.0),
            Some(&admin_absent),
        )
        .unwrap();
        assert!(!tightened.updates.allow_updates);
        assert!(tightened.updates_blocked_by_policy());
    }

    // CONSORSOFFICE_ALLOW_UPDATES=true|1 CANNOT relax false -> true.
    fs::write(
        dir.0.join(POLICY_FILE_NAME),
        r#"{"schemaVersion":1,"updates":{"allowUpdates":false}}"#,
    )
    .unwrap();
    for truthy in ["true", "1"] {
        assert!(load_enterprise_policy_with_admin_path(
            &EnterpriseEnv {
                allow_updates: Some(truthy.into()),
                ..EnterpriseEnv::default()
            },
            Some(&dir.0),
            Some(&admin_absent),
        )
        .is_err());
    }

    // Invalid mirror URLs, mismatched origins, missing trailing slash, bad pubkey all fail closed.
    let long_url = format!("https://mirror.corp.local/{}", "a".repeat(300));
    for bad_json in [
        r#"{"schemaVersion":1,"updates":{"manifestUrl":"http://mirror.corp.local/latest.json"}}"#.to_string(),
        r#"{"schemaVersion":1,"updates":{"manifestUrl":"https://user:pw@mirror.corp.local/latest.json"}}"#.to_string(),
        r#"{"schemaVersion":1,"updates":{"manifestUrl":"https://mirror.corp.local/latest.json?a=1 b"}}"#.to_string(),
        format!(r#"{{"schemaVersion":1,"updates":{{"manifestUrl":"{long_url}"}}}}"#),
        r#"{"schemaVersion":1,"updates":{"releasesApiUrl":"http://mirror.corp.local/api.json"}}"#.to_string(),
        r#"{"schemaVersion":1,"updates":{"downloadPrefix":"https://mirror.corp.local/downloads"}}"#.to_string(),
        r#"{"schemaVersion":1,"updates":{"downloadPrefix":"https://mirror.corp.local/../evil/"}}"#.to_string(),
        r#"{"schemaVersion":1,"updates":{"manifestUrl":"https://mirror-a.local/latest.json","downloadPrefix":"https://mirror-b.local/dl/"}}"#.to_string(),
        r#"{"schemaVersion":1,"updates":{"manifestUrl":""}}"#.to_string(),
        r#"{"schemaVersion":1,"updates":{"pubkey":"not-a-minisign-key"}}"#.to_string(),
        format!(r#"{{"schemaVersion":1,"updates":{{"pubkey":"{MINISIGN_PUBKEY_PREFIX}!!!"}}}}"#),
    ] {
        fs::write(dir.0.join(POLICY_FILE_NAME), &bad_json).unwrap();
        assert!(
            load_enterprise_policy_with_admin_path(
                &EnterpriseEnv::default(),
                Some(&dir.0),
                Some(&admin_absent),
            )
            .is_err(),
            "must reject invalid update policy: {bad_json}"
        );
    }
}

#[test]
fn host_allowed_for_network_mode_enforces_loopback_and_lan_boundaries() {
    for host in ["127.0.0.1", "::1", "[::1]", "localhost", "LOCALHOST."] {
        assert!(
            host_allowed_for_network_mode(host, NetworkMode::LoopbackOnly, false),
            "{host}"
        );
        assert!(
            host_allowed_for_network_mode(host, NetworkMode::LanOnly, false),
            "{host}"
        );
    }
    for host in [
        "10.0.0.5",
        "172.16.0.1",
        "172.31.255.254",
        "192.168.1.20",
        "[fd00::1]",
        "updates.corp.local",
        "mirror.internal",
        "intranet",
    ] {
        assert!(
            host_allowed_for_network_mode(host, NetworkMode::LanOnly, false),
            "{host}"
        );
        assert!(
            !host_allowed_for_network_mode(host, NetworkMode::LoopbackOnly, false),
            "{host}"
        );
    }
    assert!(host_allowed_for_network_mode(
        "[fe80::1]",
        NetworkMode::LanOnly,
        true
    ));
    assert!(!host_allowed_for_network_mode(
        "[fe80::1]",
        NetworkMode::LanOnly,
        false
    ));
    for blocked in [
        "api.github.com",
        "example.com",
        "8.8.8.8",
        "127.0.0.2",
        "169.254.169.254",
        "100.64.0.1",
        "172.15.255.255",
        "172.32.0.1",
        "[::ffff:127.0.0.1]",
        "[::ffff:10.0.0.1]",
        "2130706433",
        "0x7f000001",
        "0177.0.0.1",
        "127.1",
        ".local",
        "a..local",
        "-bad",
        "bad-",
    ] {
        assert!(
            !host_allowed_for_network_mode(blocked, NetworkMode::LanOnly, true),
            "LanOnly must block {blocked}"
        );
        assert!(
            !host_allowed_for_network_mode(blocked, NetworkMode::LoopbackOnly, true),
            "LoopbackOnly must block {blocked}"
        );
        assert!(host_allowed_for_network_mode(
            blocked,
            NetworkMode::Cloud,
            true
        ));
    }
}
