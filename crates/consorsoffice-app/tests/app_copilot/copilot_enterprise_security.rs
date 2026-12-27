use consorsoffice_app::copilot::providers::build_provider_chat_body_with_zdr;
use consorsoffice_app::copilot::ssrf::{
    is_exact_loopback_ip, is_lan_or_loopback_ip, is_rfc1918_ipv4, is_ula_ipv6,
    validate_provider_target_with_mode, EndpointTarget,
};
use consorsoffice_app::copilot::types::{
    parse_run_request, CopilotAuditEvent, CopilotEnterpriseGuard, CopilotRunRequest, NetworkMode,
    PiiMode,
};
use consorsoffice_app::{ConsorsOfficeIpcRouter, CopilotLlmRequest, ShellWriters};
use consorsoffice_formats::{ConsorsOfficeError, StrictJsonValue};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

fn ok_openai_reply(text: &str) -> String {
    format!(
        r#"{{"choices":[{{"message":{{"content":"{text}"}},"finish_reason":"stop"}}],"usage":{{"prompt_tokens":12,"completion_tokens":5}}}}"#
    )
}

#[test]
fn pii_mode_mandatory_rejects_allow_pii_once_across_all_copilot_actions() {
    let guard = CopilotEnterpriseGuard {
        pii_mode: PiiMode::Mandatory,
        ..CopilotEnterpriseGuard::default()
    };
    let calls = AtomicUsize::new(0);
    let llm = |_req: &CopilotLlmRequest| {
        calls.fetch_add(1, Ordering::SeqCst);
        Ok(ok_openai_reply("ok"))
    };
    let writers = ShellWriters {
        llm: Some(&llm),
        copilot_enterprise: Some(&guard),
        ..ShellWriters::default()
    };

    // 1. copilot_run with allowPiiOnce: true must fail-closed with SecurityViolation before any transport call.
    let run_payload = r#"{
        "action": "copilot_run",
        "mode": "ask",
        "module": "DOC",
        "prompt": "연락처 test@example.com 확인",
        "allowPiiOnce": true,
        "provider": {
            "kind": "openai",
            "baseUrl": "https://1.1.1.1/v1",
            "model": "gpt-4o",
            "apiKey": "sk-test"
        }
    }"#;
    let err = ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
        "run_smart_assistant",
        run_payload,
        "w1",
        writers,
    )
    .unwrap_err();
    assert!(
        matches!(err, ConsorsOfficeError::SecurityViolation(_)),
        "expected SecurityViolation, got {err:?}"
    );
    assert_eq!(
        calls.load(Ordering::SeqCst),
        0,
        "must block before transport"
    );

    // 2. copilot_compact_summary with allowPiiOnce: true must fail-closed.
    let compact_payload = r#"{
        "action": "copilot_compact_summary",
        "allowPiiOnce": true,
        "history": [{"role": "user", "text": "전화 010-1234-5678"}],
        "provider": {
            "kind": "openai",
            "baseUrl": "https://1.1.1.1/v1",
            "model": "gpt-4o",
            "apiKey": "sk-test"
        }
    }"#;
    let err = ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
        "run_smart_assistant",
        compact_payload,
        "w1",
        writers,
    )
    .unwrap_err();
    assert!(matches!(err, ConsorsOfficeError::SecurityViolation(_)));
    assert_eq!(calls.load(Ordering::SeqCst), 0);

    // 3. copilot_suggest_next with allowPiiOnce: true must fail-closed.
    let suggest_payload = r#"{
        "action": "copilot_suggest_next",
        "allowPiiOnce": true,
        "history": [{"role": "user", "text": "전화 010-1234-5678"}],
        "provider": {
            "kind": "openai",
            "baseUrl": "https://1.1.1.1/v1",
            "model": "gpt-4o",
            "apiKey": "sk-test"
        }
    }"#;
    let err = ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
        "run_smart_assistant",
        suggest_payload,
        "w1",
        writers,
    )
    .unwrap_err();
    assert!(matches!(err, ConsorsOfficeError::SecurityViolation(_)));
    assert_eq!(calls.load(Ordering::SeqCst), 0);
}

#[test]
fn pii_mode_block_egress_rejects_pii_before_socket_and_allows_clean_or_loopback() {
    let guard = CopilotEnterpriseGuard {
        pii_mode: PiiMode::BlockEgress,
        ..CopilotEnterpriseGuard::default()
    };
    let calls = AtomicUsize::new(0);
    let llm = |_req: &CopilotLlmRequest| {
        calls.fetch_add(1, Ordering::SeqCst);
        Ok(ok_openai_reply("ok"))
    };
    let writers = ShellWriters {
        llm: Some(&llm),
        copilot_enterprise: Some(&guard),
        ..ShellWriters::default()
    };

    // PII in remote prompt -> blocked with 0 transport calls
    let pii_run = r#"{
        "action": "copilot_run",
        "mode": "ask",
        "module": "DOC",
        "prompt": "이메일 alice@corp.example 로 보내줘",
        "provider": {
            "kind": "openai",
            "baseUrl": "https://1.1.1.1/v1",
            "model": "gpt-4o",
            "apiKey": "sk-test"
        }
    }"#;
    let err = ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
        "run_smart_assistant",
        pii_run,
        "w1",
        writers,
    )
    .unwrap_err();
    assert!(matches!(err, ConsorsOfficeError::SecurityViolation(_)));
    assert_eq!(calls.load(Ordering::SeqCst), 0, "zero egress on PII");

    // PII in compact_summary -> blocked with 0 transport calls
    let pii_compact = r#"{
        "action": "copilot_compact_summary",
        "history": [{"role": "user", "text": "번호 010-9876-5432"}],
        "provider": {
            "kind": "openai",
            "baseUrl": "https://1.1.1.1/v1",
            "model": "gpt-4o",
            "apiKey": "sk-test"
        }
    }"#;
    let err = ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
        "run_smart_assistant",
        pii_compact,
        "w1",
        writers,
    )
    .unwrap_err();
    assert!(matches!(err, ConsorsOfficeError::SecurityViolation(_)));
    assert_eq!(calls.load(Ordering::SeqCst), 0);

    // PII in suggest_next -> blocked with 0 transport calls
    let pii_suggest = r#"{
        "action": "copilot_suggest_next",
        "history": [{"role": "user", "text": "이메일 bob@corp.example"}],
        "provider": {
            "kind": "openai",
            "baseUrl": "https://1.1.1.1/v1",
            "model": "gpt-4o",
            "apiKey": "sk-test"
        }
    }"#;
    let err = ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
        "run_smart_assistant",
        pii_suggest,
        "w1",
        writers,
    )
    .unwrap_err();
    assert!(matches!(err, ConsorsOfficeError::SecurityViolation(_)));
    assert_eq!(calls.load(Ordering::SeqCst), 0);

    // Clean prompt on remote -> allowed
    let clean_run = r#"{
        "action": "copilot_run",
        "mode": "ask",
        "module": "DOC",
        "prompt": "문단 요약을 작성해 주세요.",
        "provider": {
            "kind": "openai",
            "baseUrl": "https://1.1.1.1/v1",
            "model": "gpt-4o",
            "apiKey": "sk-test"
        }
    }"#;
    assert!(
        ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
            "run_smart_assistant",
            clean_run,
            "w1",
            writers,
        )
        .is_ok()
    );
    assert_eq!(calls.load(Ordering::SeqCst), 1);

    // PII on local loopback -> allowed (no external egress)
    let loopback_pii = r#"{
        "action": "copilot_run",
        "mode": "ask",
        "module": "DOC",
        "prompt": "이메일 alice@corp.example 확인",
        "provider": {
            "kind": "ollama",
            "baseUrl": "http://127.0.0.1:11434/v1",
            "model": "llama3"
        }
    }"#;
    assert!(
        ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
            "run_smart_assistant",
            loopback_pii,
            "w1",
            writers,
        )
        .is_ok()
    );
    assert_eq!(calls.load(Ordering::SeqCst), 2);
}

#[test]
fn lock_provider_enforces_exact_provider_base_url_and_model_in_backend() {
    let guard = CopilotEnterpriseGuard {
        lock_provider: true,
        locked_provider: Some("remote_https".to_string()),
        locked_base_url: Some("https://1.1.1.1/v1".to_string()),
        locked_model: Some("corp-llm-v1".to_string()),
        ..CopilotEnterpriseGuard::default()
    };
    let llm = |_req: &CopilotLlmRequest| Ok(ok_openai_reply("ok"));
    let writers = ShellWriters {
        llm: Some(&llm),
        copilot_enterprise: Some(&guard),
        ..ShellWriters::default()
    };

    // Exact match (remote_https / custom alias) succeeds
    let exact = r#"{
        "action": "copilot_run",
        "mode": "ask",
        "module": "DOC",
        "prompt": "요약",
        "provider": {
            "kind": "remote_https",
            "baseUrl": "https://1.1.1.1/v1",
            "model": "corp-llm-v1",
            "apiKey": "sk-corp"
        }
    }"#;
    assert!(
        ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
            "run_smart_assistant",
            exact,
            "w1",
            writers,
        )
        .is_ok()
    );

    // Mismatched provider, baseUrl, or model must all be rejected with SecurityViolation
    for (label, bad) in [
        (
            "provider",
            r#"{"action":"copilot_run","mode":"ask","module":"DOC","prompt":"요약","provider":{"kind":"openai","baseUrl":"https://1.1.1.1/v1","model":"corp-llm-v1","apiKey":"sk"}}"#,
        ),
        (
            "baseUrl",
            r#"{"action":"copilot_run","mode":"ask","module":"DOC","prompt":"요약","provider":{"kind":"remote_https","baseUrl":"https://8.8.8.8/v1","model":"corp-llm-v1","apiKey":"sk"}}"#,
        ),
        (
            "model",
            r#"{"action":"copilot_run","mode":"ask","module":"DOC","prompt":"요약","provider":{"kind":"remote_https","baseUrl":"https://1.1.1.1/v1","model":"other-model","apiKey":"sk"}}"#,
        ),
    ] {
        let err = ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
            "run_smart_assistant",
            bad,
            "w1",
            writers,
        )
        .unwrap_err();
        assert!(
            matches!(err, ConsorsOfficeError::SecurityViolation(_)),
            "{label} mismatch must fail closed: {err:?}"
        );
    }
}

#[test]
fn network_mode_ip_pinning_enforces_lan_only_and_loopback_only() {
    // Helper assertions
    assert!(is_rfc1918_ipv4(Ipv4Addr::new(10, 0, 0, 1)));
    assert!(is_rfc1918_ipv4(Ipv4Addr::new(172, 16, 0, 1)));
    assert!(is_rfc1918_ipv4(Ipv4Addr::new(172, 31, 255, 254)));
    assert!(is_rfc1918_ipv4(Ipv4Addr::new(192, 168, 1, 10)));
    assert!(!is_rfc1918_ipv4(Ipv4Addr::new(172, 15, 255, 255)));
    assert!(!is_rfc1918_ipv4(Ipv4Addr::new(172, 32, 0, 1)));
    assert!(!is_rfc1918_ipv4(Ipv4Addr::new(169, 254, 169, 254)));
    assert!(!is_rfc1918_ipv4(Ipv4Addr::new(100, 64, 0, 1)));
    assert!(!is_rfc1918_ipv4(Ipv4Addr::new(1, 1, 1, 1)));

    assert!(is_ula_ipv6("fc00::1".parse().unwrap()));
    assert!(is_ula_ipv6("fd12:3456:789a::1".parse().unwrap()));
    assert!(!is_ula_ipv6("fe80::1".parse().unwrap()));
    assert!(!is_ula_ipv6("2606:4700:4700::1111".parse().unwrap()));
    assert!(!is_ula_ipv6("::ffff:10.0.0.1".parse().unwrap()));
    assert!(!is_ula_ipv6("ff02::1".parse().unwrap()));

    assert!(is_exact_loopback_ip(IpAddr::V4(Ipv4Addr::LOCALHOST)));
    assert!(is_exact_loopback_ip(IpAddr::V6(Ipv6Addr::LOCALHOST)));
    assert!(!is_exact_loopback_ip(IpAddr::V4(Ipv4Addr::new(
        127, 0, 0, 2
    ))));
    assert!(is_lan_or_loopback_ip(IpAddr::V4(Ipv4Addr::new(
        10, 1, 2, 3
    ))));
    assert!(!is_lan_or_loopback_ip(IpAddr::V4(Ipv4Addr::new(
        169, 254, 1, 1
    ))));

    let target = EndpointTarget::OpenAiChat {
        default_prefix: "/v1",
    };
    // LanOnly allows RFC1918, ULA, and exact loopback HTTPS
    for ok_url in [
        "https://10.0.0.5:8443/v1",
        "https://172.16.10.2/v1",
        "https://192.168.1.50/v1",
        "https://[fc00::1]/v1",
        "https://[fd12:3456::1]:8443/v1",
        "https://127.0.0.1:8443/v1",
        "https://[::1]:8443/v1",
    ] {
        assert!(
            validate_provider_target_with_mode(false, ok_url, target, NetworkMode::LanOnly).is_ok(),
            "lan_only must allow {ok_url}"
        );
    }
    // LanOnly rejects public, link-local, CGNAT, IPv4-mapped IPv6, multicast, unspecified, 127.0.0.2
    for bad_url in [
        "https://1.1.1.1/v1",
        "https://8.8.8.8/v1",
        "https://169.254.169.254/v1",
        "https://100.64.0.1/v1",
        "https://127.0.0.2/v1",
        "https://0.0.0.0/v1",
        "https://224.0.0.1/v1",
        "https://[fe80::1]/v1",
        "https://[::ffff:10.0.0.1]/v1",
        "https://[::ffff:127.0.0.1]/v1",
        "https://[2606:4700:4700::1111]/v1",
        "https://[ff02::1]/v1",
        "https://[::]/v1",
    ] {
        assert!(
            validate_provider_target_with_mode(false, bad_url, target, NetworkMode::LanOnly)
                .is_err(),
            "lan_only must reject {bad_url}"
        );
    }
    // LoopbackOnly allows local HTTP loopback, rejects ALL remote providers (even RFC1918)
    assert!(validate_provider_target_with_mode(
        true,
        "http://127.0.0.1:11434/v1",
        target,
        NetworkMode::LoopbackOnly,
    )
    .is_ok());
    assert!(validate_provider_target_with_mode(
        true,
        "http://[::1]:11434/v1",
        target,
        NetworkMode::LoopbackOnly,
    )
    .is_ok());
    assert!(validate_provider_target_with_mode(
        false,
        "https://10.0.0.5/v1",
        target,
        NetworkMode::LoopbackOnly,
    )
    .is_err());
    assert!(validate_provider_target_with_mode(
        false,
        "https://1.1.1.1/v1",
        target,
        NetworkMode::LoopbackOnly,
    )
    .is_err());
}

fn make_run_request(kind: &str, base_url: &str, model: &str) -> CopilotRunRequest {
    let raw = format!(
        r#"{{"mode":"ask","module":"DOC","prompt":"요약","provider":{{"kind":"{kind}","baseUrl":"{base_url}","model":"{model}","apiKey":"sk-test"}}}}"#
    );
    let StrictJsonValue::Object(entries) = StrictJsonValue::parse(&raw).unwrap() else {
        panic!("expected json object");
    };
    parse_run_request(&entries).unwrap()
}

#[test]
fn require_zdr_injects_wire_flags_and_blocks_unattested_or_google_ai_studio() {
    // 1. OpenAI ZDR wire flag
    let openai_req = make_run_request("openai", "https://api.openai.com/v1", "gpt-4o");
    let openai_body = build_provider_chat_body_with_zdr(
        &openai_req,
        &[],
        "",
        "",
        "요약",
        &[],
        false,
        "sys",
        true,
    )
    .unwrap();
    assert!(
        openai_body.contains(r#""store":false"#),
        "OpenAI ZDR must set store:false: {openai_body}"
    );
    assert!(
        !openai_body.contains(r#""prompt_cache_key""#),
        "OpenAI ZDR must omit prompt_cache_key: {openai_body}"
    );

    // 2. OpenRouter ZDR wire flag
    let or_req = make_run_request(
        "openrouter",
        "https://openrouter.ai/api/v1",
        "anthropic/claude-sonnet-4",
    );
    let or_body =
        build_provider_chat_body_with_zdr(&or_req, &[], "", "", "요약", &[], false, "sys", true)
            .unwrap();
    assert!(
        or_body.contains(r#""provider":{"zdr":true,"data_collection":"deny"}"#),
        "OpenRouter ZDR must inject provider.zdr & data_collection:deny: {or_body}"
    );
    assert!(
        !or_body.contains(r#""session_id""#),
        "OpenRouter ZDR must omit session_id: {or_body}"
    );

    // 3. Runtime guard: unattested public host rejected; attested host allowed; Google AI Studio always rejected.
    let guard = CopilotEnterpriseGuard {
        require_zdr: true,
        zdr_attested_hosts: vec![
            "1.1.1.1".to_string(),
            "generativelanguage.googleapis.com".to_string(),
        ],
        ..CopilotEnterpriseGuard::default()
    };
    let seen_bodies: Mutex<Vec<String>> = Mutex::new(Vec::new());
    let seen_audits: Mutex<Vec<(String, String, bool)>> = Mutex::new(Vec::new());
    let llm = |req: &CopilotLlmRequest| {
        seen_bodies.lock().unwrap().push(req.body_json.clone());
        Ok(ok_openai_reply("ok"))
    };
    let audit = |ev: &CopilotAuditEvent<'_>| {
        seen_audits.lock().unwrap().push((
            ev.event.to_string(),
            ev.outcome.to_string(),
            ev.zdr_applied,
        ));
        Ok(())
    };
    let writers = ShellWriters {
        llm: Some(&llm),
        copilot_enterprise: Some(&guard),
        copilot_audit: Some(&audit),
        ..ShellWriters::default()
    };

    // Unattested public host (8.8.8.8) -> blocked
    let unattested = r#"{
        "action": "copilot_run",
        "mode": "ask",
        "module": "DOC",
        "prompt": "요약",
        "provider": {
            "kind": "openai",
            "baseUrl": "https://8.8.8.8/v1",
            "model": "gpt-4o",
            "apiKey": "sk-test"
        }
    }"#;
    let err = ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
        "run_smart_assistant",
        unattested,
        "w1",
        writers,
    )
    .unwrap_err();
    assert!(matches!(err, ConsorsOfficeError::SecurityViolation(_)));

    // Google AI Studio -> rejected even if listed in zdr_attested_hosts
    let google_guard_err = guard
        .validate_zdr_host_and_addrs(
            "generativelanguage.googleapis.com",
            &["1.1.1.1:443".parse().unwrap()],
        )
        .unwrap_err();
    assert!(matches!(
        google_guard_err,
        ConsorsOfficeError::SecurityViolation(_)
    ));

    // Attested host (1.1.1.1) -> succeeds and sends "store":false
    let attested = r#"{
        "action": "copilot_run",
        "mode": "ask",
        "module": "DOC",
        "prompt": "요약",
        "provider": {
            "kind": "openai",
            "baseUrl": "https://1.1.1.1/v1",
            "model": "gpt-4o",
            "apiKey": "sk-test"
        }
    }"#;
    assert!(
        ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
            "run_smart_assistant",
            attested,
            "w1",
            writers,
        )
        .is_ok()
    );
    let bodies = seen_bodies.lock().unwrap();
    assert_eq!(bodies.len(), 1);
    assert!(bodies[0].contains(r#""store":false"#), "{}", bodies[0]);

    let audits = seen_audits.lock().unwrap();
    assert!(
        audits
            .iter()
            .any(|(e, o, _)| e == "copilot_run" && o == "blocked"),
        "blocked event must be audited: {audits:?}"
    );
    assert!(
        audits
            .iter()
            .any(|(e, o, z)| e == "copilot_run" && o == "ok" && *z),
        "allowed ZDR event must be audited with zdr_applied=true: {audits:?}"
    );
}

#[test]
fn mandatory_redacts_instructions_and_block_egress_audits_detected_count_and_fails_closed_on_audit_error(
) {
    // 1. PiiMode::Mandatory must mask PII inside req.instructions (embedded into system_prompt).
    let mandatory_guard = CopilotEnterpriseGuard {
        pii_mode: PiiMode::Mandatory,
        ..CopilotEnterpriseGuard::default()
    };
    let captured_bodies: Mutex<Vec<String>> = Mutex::new(Vec::new());
    let llm_capture = |req: &CopilotLlmRequest| {
        captured_bodies.lock().unwrap().push(req.body_json.clone());
        Ok(ok_openai_reply("확인"))
    };
    let mandatory_writers = ShellWriters {
        llm: Some(&llm_capture),
        copilot_enterprise: Some(&mandatory_guard),
        ..ShellWriters::default()
    };
    let payload_with_instruction_pii = r#"{
        "action": "copilot_run",
        "mode": "ask",
        "module": "DOC",
        "prompt": "요약해 줘",
        "instructions": "담당자 secret-owner@corp.example 와 010-2222-3333 으로 회신",
        "provider": {
            "kind": "openai",
            "baseUrl": "https://1.1.1.1/v1",
            "model": "gpt-4o",
            "apiKey": "sk-test"
        }
    }"#;
    assert!(
        ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
            "run_smart_assistant",
            payload_with_instruction_pii,
            "w1",
            mandatory_writers,
        )
        .is_ok()
    );
    let sent = &captured_bodies.lock().unwrap()[0];
    assert!(
        !sent.contains("secret-owner@corp.example"),
        "mandatory mode must redact email inside instructions: {sent}"
    );
    assert!(
        !sent.contains("010-2222-3333"),
        "mandatory mode must redact phone inside instructions: {sent}"
    );
    assert!(
        sent.contains("[PII_EMAIL_"),
        "redacted placeholder must appear in system prompt: {sent}"
    );

    // 2. PiiMode::BlockEgress must block on instructions PII with 0 egress and report actual count in audit event.
    let block_guard = CopilotEnterpriseGuard {
        pii_mode: PiiMode::BlockEgress,
        ..CopilotEnterpriseGuard::default()
    };
    let calls = AtomicUsize::new(0);
    let audited_counts: Mutex<Vec<(String, usize)>> = Mutex::new(Vec::new());
    let llm_count = |_req: &CopilotLlmRequest| {
        calls.fetch_add(1, Ordering::SeqCst);
        Ok(ok_openai_reply("ok"))
    };
    let audit_capture = |ev: &CopilotAuditEvent<'_>| {
        audited_counts
            .lock()
            .unwrap()
            .push((ev.outcome.to_string(), ev.pii_redacted_count));
        Ok(())
    };
    let block_writers = ShellWriters {
        llm: Some(&llm_count),
        copilot_enterprise: Some(&block_guard),
        copilot_audit: Some(&audit_capture),
        ..ShellWriters::default()
    };
    let err = ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
        "run_smart_assistant",
        payload_with_instruction_pii,
        "w1",
        block_writers,
    )
    .unwrap_err();
    assert!(matches!(err, ConsorsOfficeError::SecurityViolation(_)));
    assert_eq!(
        calls.load(Ordering::SeqCst),
        0,
        "zero egress on instruction PII"
    );
    let counts = audited_counts.lock().unwrap();
    assert_eq!(
        counts.as_slice(),
        &[("blocked".to_string(), 2)],
        "audit event must record actual detected PII count on BlockEgress rejection"
    );

    // 3. Failing audit sink must fail closed on copilot_run.
    let failing_audit = |_ev: &CopilotAuditEvent<'_>| {
        Err(ConsorsOfficeError::SecurityViolation(
            "audit write failed".to_string(),
        ))
    };
    let fail_audit_writers = ShellWriters {
        llm: Some(&llm_count),
        copilot_audit: Some(&failing_audit),
        ..ShellWriters::default()
    };
    let clean_payload = r#"{
        "action": "copilot_run",
        "mode": "ask",
        "module": "DOC",
        "prompt": "요약",
        "provider": {
            "kind": "openai",
            "baseUrl": "https://1.1.1.1/v1",
            "model": "gpt-4o",
            "apiKey": "sk-test"
        }
    }"#;
    let err = ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
        "run_smart_assistant",
        clean_payload,
        "w1",
        fail_audit_writers,
    )
    .unwrap_err();
    assert!(matches!(err, ConsorsOfficeError::SecurityViolation(_)));

    // 4. run_remote_or_local_with_guard directly enforces check_policy_loaded().
    let broken_guard = CopilotEnterpriseGuard::from_load_error("bad policy".to_string());
    let req = make_run_request("openai", "https://1.1.1.1/v1", "gpt-4o");
    let ep = validate_provider_target_with_mode(
        false,
        "https://1.1.1.1/v1",
        EndpointTarget::OpenAiChat {
            default_prefix: "/v1",
        },
        NetworkMode::Cloud,
    )
    .unwrap();
    let direct_err = consorsoffice_app::copilot::llm_client::run_remote_or_local_with_guard(
        &req,
        &ep,
        Some(&llm_count),
        None,
        consorsoffice_app::copilot::cancel::CancelHandle::default(),
        &broken_guard,
    )
    .unwrap_err();
    assert!(matches!(
        direct_err,
        ConsorsOfficeError::SecurityViolation(_)
    ));
}
