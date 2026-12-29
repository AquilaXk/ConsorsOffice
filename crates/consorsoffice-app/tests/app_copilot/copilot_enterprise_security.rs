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

#[test]
fn azure_openai_allows_strict_api_version_query_uses_api_key_header_and_masks_secret() {
    use consorsoffice_app::copilot::providers::{
        build_provider_headers, chat_endpoint_target, models_endpoint_target,
    };
    use consorsoffice_app::copilot::ssrf::{
        validate_endpoint_query, validate_remote_https_target_with_options,
    };
    use consorsoffice_app::copilot::types::{ProviderConfig, ProviderKind};
    use consorsoffice_app::copilot::wire_error::mask_secrets;

    // 1. Provider kind parsing & metadata.
    assert_eq!(
        ProviderKind::parse("azure_openai").unwrap(),
        ProviderKind::AzureOpenAi
    );
    assert_eq!(
        ProviderKind::parse("azure").unwrap(),
        ProviderKind::AzureOpenAi
    );
    assert_eq!(ProviderKind::AzureOpenAi.as_id(), "azure_openai");
    assert_eq!(ProviderKind::AzureOpenAi.display_name(), "Azure OpenAI");
    assert!(ProviderKind::AzureOpenAi.requires_api_key());
    assert!(!ProviderKind::AzureOpenAi.is_local_loopback());

    // 2. Strict query allow-list.
    assert_eq!(
        validate_endpoint_query("api-version=2024-10-21").unwrap(),
        "api-version=2024-10-21"
    );
    assert_eq!(
        validate_endpoint_query("api-version=2024-12-01-preview").unwrap(),
        "api-version=2024-12-01-preview"
    );
    for bad_q in [
        "",
        "x=1",
        "key=secret",
        "api_key=secret",
        "api-version=",
        "api-version=2024-10-21&foo=bar",
        "api-version=2024-10-21?foo=bar",
        "API-VERSION=2024-10-21",
        "api-version=2024%2d10",
    ] {
        assert!(
            validate_endpoint_query(bad_q).is_err(),
            "must reject query {bad_q:?}"
        );
    }
    let long_q = format!("api-version={}", "a".repeat(65));
    assert!(validate_endpoint_query(&long_q).is_err());

    // 3. Endpoint resolution keeps ?api-version= attached AFTER path suffix.
    let azure_provider = ProviderConfig {
        kind: ProviderKind::AzureOpenAi,
        base_url: "https://1.1.1.1/openai/deployments/gpt-4o?api-version=2024-10-21".to_string(),
        model: "gpt-4o".to_string(),
        api_key: "az-test-secret-001".to_string(),
        reasoning_effort: None,
    };
    let chat_ep = validate_remote_https_target_with_options(
        &azure_provider.base_url,
        chat_endpoint_target(&azure_provider, false),
        NetworkMode::Cloud,
        false,
        false,
    )
    .unwrap();
    assert_eq!(
        chat_ep.path,
        "/openai/deployments/gpt-4o/chat/completions?api-version=2024-10-21"
    );
    assert_eq!(
        chat_ep.url,
        "https://1.1.1.1/openai/deployments/gpt-4o/chat/completions?api-version=2024-10-21"
    );

    let models_ep = validate_remote_https_target_with_options(
        &azure_provider.base_url,
        models_endpoint_target(&azure_provider),
        NetworkMode::Cloud,
        false,
        false,
    )
    .unwrap();
    assert_eq!(models_ep.path, "/openai/models?api-version=2024-10-21");

    // Empty / /openai base URL resolves deployment from provider.model.
    let root_ep = validate_remote_https_target_with_options(
        "https://1.1.1.1/openai?api-version=2024-12-01-preview",
        chat_endpoint_target(&azure_provider, false),
        NetworkMode::Cloud,
        false,
        false,
    )
    .unwrap();
    assert_eq!(
        root_ep.path,
        "/openai/deployments/gpt-4o/chat/completions?api-version=2024-12-01-preview"
    );

    let v1_ep = validate_remote_https_target_with_options(
        "https://1.1.1.1/openai/v1?api-version=2024-10-21",
        chat_endpoint_target(&azure_provider, false),
        NetworkMode::Cloud,
        false,
        false,
    )
    .unwrap();
    assert_eq!(
        v1_ep.path,
        "/openai/v1/chat/completions?api-version=2024-10-21"
    );

    // Reject arbitrary query strings via full URL validation.
    for bad_url in [
        "https://1.1.1.1/openai/deployments/gpt-4o?key=secret",
        "https://1.1.1.1/openai/deployments/gpt-4o?x=1",
        "https://1.1.1.1/openai/deployments/gpt-4o?api-version=2024-10-21&x=1",
        "https://1.1.1.1/openai/deployments/gpt-4o?api-version=2024-10-21#frag",
    ] {
        assert!(
            validate_remote_https_target_with_options(
                bad_url,
                chat_endpoint_target(&azure_provider, false),
                NetworkMode::Cloud,
                false,
                false,
            )
            .is_err(),
            "must reject {bad_url}"
        );
    }

    // 4. api-key header emission for AzureOpenAi and Azure-hosted RemoteHttps.
    assert_eq!(
        build_provider_headers(&azure_provider).unwrap(),
        vec![("api-key".to_string(), "az-test-secret-001".to_string())]
    );
    let remote_azure_host = ProviderConfig {
        kind: ProviderKind::RemoteHttps,
        base_url: "https://myres.openai.azure.com/openai/deployments/gpt4?api-version=2024-10-21"
            .to_string(),
        model: "gpt4".to_string(),
        api_key: "az-remote-key".to_string(),
        reasoning_effort: None,
    };
    assert_eq!(
        build_provider_headers(&remote_azure_host).unwrap(),
        vec![("api-key".to_string(), "az-remote-key".to_string())]
    );
    let remote_azure_cog = ProviderConfig {
        kind: ProviderKind::RemoteHttps,
        base_url: "https://myres.cognitiveservices.azure.com/openai/v1".to_string(),
        model: "gpt4".to_string(),
        api_key: "az-cog-key".to_string(),
        reasoning_effort: None,
    };
    assert_eq!(
        build_provider_headers(&remote_azure_cog).unwrap(),
        vec![("api-key".to_string(), "az-cog-key".to_string())]
    );
    let remote_generic = ProviderConfig {
        kind: ProviderKind::RemoteHttps,
        base_url: "https://1.1.1.1/v1".to_string(),
        model: "m1".to_string(),
        api_key: "generic-key".to_string(),
        reasoning_effort: None,
    };
    assert_eq!(
        build_provider_headers(&remote_generic).unwrap(),
        vec![(
            "Authorization".to_string(),
            "Bearer generic-key".to_string()
        )]
    );

    // 5. End-to-end copilot_run with AzureOpenAi validates api-key header and ?api-version= path.
    type CapturedReq = (Vec<(String, String)>, String);
    let seen_headers: Mutex<Vec<CapturedReq>> = Mutex::new(Vec::new());
    let llm = |req: &CopilotLlmRequest| {
        seen_headers
            .lock()
            .unwrap()
            .push((req.headers.clone(), req.path.clone()));
        Ok(ok_openai_reply("Azure 확인"))
    };
    let writers = ShellWriters {
        llm: Some(&llm),
        ..ShellWriters::default()
    };
    let azure_run = r#"{
        "action": "copilot_run",
        "mode": "ask",
        "module": "DOC",
        "prompt": "요약",
        "provider": {
            "kind": "azure_openai",
            "baseUrl": "https://1.1.1.1/openai/deployments/gpt-4o?api-version=2024-10-21",
            "model": "gpt-4o",
            "apiKey": "az-e2e-key-xyz"
        }
    }"#;
    let out = ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
        "run_smart_assistant",
        azure_run,
        "w-azure",
        writers,
    )
    .unwrap();
    assert!(out.contains("Azure 확인"), "{out}");
    let captured = seen_headers.lock().unwrap();
    assert_eq!(captured.len(), 1);
    assert_eq!(
        captured[0].0,
        vec![("api-key".to_string(), "az-e2e-key-xyz".to_string())]
    );
    assert_eq!(
        captured[0].1,
        "/openai/deployments/gpt-4o/chat/completions?api-version=2024-10-21"
    );

    // 6. mask_secrets redacts api-key, x-api-key (plain and quoted JSON), and Basic auth headers.
    assert_eq!(
        mask_secrets("failed api-key: azsecret1234567890 on server"),
        "failed api-key: [REDACTED] on server"
    );
    assert_eq!(
        mask_secrets("api-key=azsecret1234567890&status=401"),
        "api-key=[REDACTED]&status=401"
    );
    assert_eq!(
        mask_secrets(r#"{"api-key": "azsecret1234567890", "ok": false}"#),
        r#"{"api-key": "[REDACTED]", "ok": false}"#
    );
    assert_eq!(
        mask_secrets(r#"api-key: "azsecret1234567890""#),
        r#"api-key: "[REDACTED]""#
    );
    assert_eq!(
        mask_secrets("x-api-key: mysecretvalue987654"),
        "x-api-key: [REDACTED]"
    );
    assert_eq!(
        mask_secrets("API-KEY: UPPERCASEKEY123"),
        "API-KEY: [REDACTED]"
    );
    assert_eq!(
        mask_secrets("Proxy-Authorization: Basic dXNlcjpwYXNzMTIz rejected"),
        "Proxy-Authorization: Basic [REDACTED] rejected"
    );
    assert_eq!(
        mask_secrets("basic error occurred on proxy"),
        "basic error occurred on proxy"
    );
}

#[test]
fn opt_in_lan_local_and_proxy_dns_deferral_enforce_strict_boundaries() {
    use consorsoffice_app::copilot::ssrf::{
        validate_local_http_target_with_options, validate_provider_target_with_options,
        validate_remote_https_target_with_options,
    };

    let target = EndpointTarget::OpenAiChat {
        default_prefix: "/v1",
    };

    // Default (allow_lan_local = false) rejects LAN HTTP & LAN HTTPS in Cloud mode.
    assert!(
        validate_local_http_target_with_options("http://192.168.1.50:11434/v1", target, false)
            .is_err()
    );
    assert!(validate_remote_https_target_with_options(
        "https://192.168.1.50/v1",
        target,
        NetworkMode::Cloud,
        false,
        false,
    )
    .is_err());

    // Opt-in LAN (allow_lan_local = true) accepts RFC1918 & ULA, still rejects IMDS/CGNAT/127.0.0.2/mapped/public HTTP.
    for ok_http in [
        "http://127.0.0.1:11434/v1",
        "http://[::1]:11434/v1",
        "http://10.0.0.5:11434/v1",
        "http://172.16.2.10:1234/v1",
        "http://192.168.1.50:11434/v1",
        "http://[fd00::1]:11434/v1",
    ] {
        assert!(
            validate_local_http_target_with_options(ok_http, target, true).is_ok(),
            "allow_lan_local=true must accept {ok_http}"
        );
    }
    for bad_http in [
        "http://169.254.169.254:11434/v1",
        "http://100.64.0.1:11434/v1",
        "http://127.0.0.2:11434/v1",
        "http://[::ffff:192.168.1.1]:11434/v1",
        "http://[fe80::1]:11434/v1",
        "http://0.0.0.0:11434/v1",
        "http://1.1.1.1:11434/v1",
        "http://192.168.1.50/v1", // missing explicit port
    ] {
        assert!(
            validate_local_http_target_with_options(bad_http, target, true).is_err(),
            "allow_lan_local=true must reject {bad_http}"
        );
    }

    // Remote HTTPS with allow_lan_local=true accepts RFC1918/ULA/public, rejects IMDS/CGNAT/127.0.0.2/mapped.
    assert!(validate_remote_https_target_with_options(
        "https://192.168.1.50/v1",
        target,
        NetworkMode::Cloud,
        true,
        false,
    )
    .is_ok());
    assert!(validate_remote_https_target_with_options(
        "https://[fd00::1]/v1",
        target,
        NetworkMode::Cloud,
        true,
        false,
    )
    .is_ok());
    for bad_https in [
        "https://169.254.169.254/v1",
        "https://100.64.0.1/v1",
        "https://127.0.0.2/v1",
        "https://[::ffff:192.168.1.1]/v1",
    ] {
        assert!(
            validate_remote_https_target_with_options(
                bad_https,
                target,
                NetworkMode::Cloud,
                true,
                false,
            )
            .is_err(),
            "must still reject {bad_https}"
        );
    }

    // Admin LoopbackOnly always overrides allow_lan_local=true.
    assert!(validate_provider_target_with_options(
        true,
        "http://192.168.1.50:11434/v1",
        target,
        NetworkMode::LoopbackOnly,
        true,
        false,
    )
    .is_err());

    // Untrusted JSON provider.allowLanLocal=true MUST NOT widen host-enforced guard.allow_lan_local=false.
    let llm = |_req: &CopilotLlmRequest| Ok(ok_openai_reply("LAN 확인"));
    let lan_payload = r#"{
        "action": "copilot_run",
        "mode": "ask",
        "module": "DOC",
        "prompt": "요약",
        "provider": {
            "kind": "ollama",
            "baseUrl": "http://192.168.1.50:11434/v1",
            "model": "llama3",
            "allowLanLocal": true
        }
    }"#;
    let cloud_writers = ShellWriters {
        llm: Some(&llm),
        ..ShellWriters::default()
    };
    assert!(matches!(
        ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
            "run_smart_assistant",
            lan_payload,
            "w-lan-untrusted",
            cloud_writers,
        )
        .unwrap_err(),
        ConsorsOfficeError::SecurityViolation(_)
    ));
    let lan_allowed_guard = CopilotEnterpriseGuard {
        network_mode: NetworkMode::Cloud,
        allow_lan_local: true,
        ..CopilotEnterpriseGuard::default()
    };
    let lan_allowed_writers = ShellWriters {
        llm: Some(&llm),
        copilot_enterprise: Some(&lan_allowed_guard),
        ..ShellWriters::default()
    };
    assert!(
        ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
            "run_smart_assistant",
            lan_payload,
            "w-lan",
            lan_allowed_writers,
        )
        .is_ok()
    );
    let lb_guard = CopilotEnterpriseGuard {
        network_mode: NetworkMode::LoopbackOnly,
        allow_lan_local: true,
        ..CopilotEnterpriseGuard::default()
    };
    let lb_writers = ShellWriters {
        llm: Some(&llm),
        copilot_enterprise: Some(&lb_guard),
        ..ShellWriters::default()
    };
    assert!(matches!(
        ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
            "run_smart_assistant",
            lan_payload,
            "w-lan-lb",
            lb_writers,
        )
        .unwrap_err(),
        ConsorsOfficeError::SecurityViolation(_)
    ));

    // Proxy DNS deferral: unresolvable public-looking hostname allowed ONLY when Cloud && proxy_active=true.
    let unresolvable = "https://corp-proxy-only.invalid/v1";
    assert!(validate_remote_https_target_with_options(
        unresolvable,
        target,
        NetworkMode::Cloud,
        false,
        false,
    )
    .is_err());
    let deferred = validate_remote_https_target_with_options(
        unresolvable,
        target,
        NetworkMode::Cloud,
        false,
        true,
    )
    .unwrap();
    assert!(deferred.resolved_addrs.is_empty());
    assert!(validate_remote_https_target_with_options(
        unresolvable,
        target,
        NetworkMode::LanOnly,
        true,
        true,
    )
    .is_err());
    assert!(validate_remote_https_target_with_options(
        unresolvable,
        target,
        NetworkMode::LoopbackOnly,
        true,
        true,
    )
    .is_err());
    for blocked_host in [
        "https://server.local/v1",
        "https://localhost/v1",
        "https://169.254.169.254/v1",
    ] {
        assert!(
            validate_remote_https_target_with_options(
                blocked_host,
                target,
                NetworkMode::Cloud,
                true,
                true,
            )
            .is_err(),
            "proxy DNS deferral must reject {blocked_host}"
        );
    }

    // Non-boolean allowLanLocal fails closed.
    let bad_flag = r#"{
        "action": "copilot_run",
        "mode": "ask",
        "module": "DOC",
        "prompt": "요약",
        "provider": {
            "kind": "ollama",
            "baseUrl": "http://127.0.0.1:11434/v1",
            "model": "llama3",
            "allowLanLocal": "yes"
        }
    }"#;
    assert!(
        ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
            "run_smart_assistant",
            bad_flag,
            "w-lan-bad",
            cloud_writers,
        )
        .is_err()
    );
}

#[test]
fn lan_local_http_still_enforces_pii_protection_and_azure_emits_native_tools() {
    let seen_bodies: Mutex<Vec<String>> = Mutex::new(Vec::new());
    let llm = |req: &CopilotLlmRequest| {
        seen_bodies.lock().unwrap().push(req.body_json.clone());
        Ok(ok_openai_reply("확인"))
    };
    let writers = ShellWriters {
        llm: Some(&llm),
        ..ShellWriters::default()
    };

    // 1. LAN HTTP (192.168.1.50) crosses the network, so PII must still be redacted unlike 127.0.0.1.
    let lan_guard = CopilotEnterpriseGuard {
        allow_lan_local: true,
        ..CopilotEnterpriseGuard::default()
    };
    let lan_writers = ShellWriters {
        llm: Some(&llm),
        copilot_enterprise: Some(&lan_guard),
        ..ShellWriters::default()
    };
    let lan_pii_payload = r#"{
        "action": "copilot_run",
        "mode": "ask",
        "module": "DOC",
        "prompt": "담당자 alice@corp.example 에게 전달",
        "provider": {
            "kind": "ollama",
            "baseUrl": "http://192.168.1.50:11434/v1",
            "model": "llama3",
            "allowLanLocal": true
        }
    }"#;
    let out = ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
        "run_smart_assistant",
        lan_pii_payload,
        "w-lan-pii",
        lan_writers,
    )
    .unwrap();
    assert!(out.contains("\"piiProtected\":true"), "{out}");
    {
        let bodies = seen_bodies.lock().unwrap();
        assert_eq!(bodies.len(), 1);
        assert!(
            !bodies[0].contains("alice@corp.example"),
            "raw PII must not cross LAN unmasked: {}",
            bodies[0]
        );
    }

    // 2. Under BlockEgress, PII to LAN HTTP is blocked before transport.
    let block_guard = CopilotEnterpriseGuard {
        pii_mode: PiiMode::BlockEgress,
        allow_lan_local: true,
        ..CopilotEnterpriseGuard::default()
    };
    let block_writers = ShellWriters {
        llm: Some(&llm),
        copilot_enterprise: Some(&block_guard),
        ..ShellWriters::default()
    };
    assert!(matches!(
        ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
            "run_smart_assistant",
            lan_pii_payload,
            "w-lan-block",
            block_writers,
        )
        .unwrap_err(),
        ConsorsOfficeError::SecurityViolation(_)
    ));

    // 3. Azure OpenAI edit mode emits native "tools" schema (matching uses_native_tools).
    let azure_edit_payload = r#"{
        "action": "copilot_run",
        "mode": "edit",
        "module": "HWP",
        "prompt": "첫 문단을 굵게 서식 적용",
        "context": {
            "doc": {
                "paragraphs": ["첫째 문단입니다"]
            }
        },
        "provider": {
            "kind": "azure_openai",
            "baseUrl": "https://1.1.1.1/openai/deployments/gpt-4o?api-version=2024-10-21",
            "model": "gpt-4o",
            "apiKey": "az-tools-key"
        }
    }"#;
    let _ = ConsorsOfficeIpcRouter::dispatch_for_owner_with_shell_writers(
        "run_smart_assistant",
        azure_edit_payload,
        "w-az-tools",
        writers,
    )
    .unwrap();
    let bodies = seen_bodies.lock().unwrap();
    let azure_body = bodies.last().unwrap();
    assert!(
        azure_body.contains("\"tools\":[") && azure_body.contains("emit_copilot_turn"),
        "AzureOpenAi edit request must emit native tools: {azure_body}"
    );
}
