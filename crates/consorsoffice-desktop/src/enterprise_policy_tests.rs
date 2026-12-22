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
        let mut byte = [0u8; 1];
        while sock.read(&mut byte).unwrap_or(0) == 1 && byte[0] != b'\n' {}
        sock.write_all(b"HTTP/1.1 403 Forbidden\r\n\r\n").unwrap();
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
