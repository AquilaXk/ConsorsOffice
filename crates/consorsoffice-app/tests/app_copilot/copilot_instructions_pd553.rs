//! PD-572: 사용자 지정 지시문(instructions) 요청 파싱·상한·시스템 프롬프트 반영 검증.

use consorsoffice_app::copilot::prompt::build_prompts_for_llm;
use consorsoffice_app::copilot::types::{parse_run_request, MAX_INSTRUCTIONS_BYTES};
use consorsoffice_formats::StrictJsonValue;

fn parse_obj(raw: &str) -> Vec<(String, StrictJsonValue)> {
    StrictJsonValue::parse(raw)
        .expect("valid JSON")
        .as_object()
        .expect("root object")
        .to_vec()
}

#[test]
fn custom_instructions_are_trimmed_and_added_to_system_prompt() {
    let entries = parse_obj(
        r#"{
            "mode":"ask","module":"DOC","prompt":"요약해 줘",
            "instructions":"  격식 있고 정중한 문체로 답하세요.  ",
            "provider":{"kind":"openai","model":"gpt-4o","apiKey":"sk-test"}
        }"#,
    );
    let req = parse_run_request(&entries).expect("parse request");
    assert_eq!(req.instructions, "격식 있고 정중한 문체로 답하세요.");
    let (system, _) = build_prompts_for_llm(&req).expect("prompt");
    assert!(system.ends_with("사용자 지정 지시문: 격식 있고 정중한 문체로 답하세요."));
}

#[test]
fn absent_or_blank_instructions_leave_prompt_unchanged() {
    let base = parse_obj(
        r#"{
            "mode":"ask","module":"DOC","prompt":"요약해 줘",
            "provider":{"kind":"openai","model":"gpt-4o","apiKey":"sk-test"}
        }"#,
    );
    let blank = parse_obj(
        r#"{
            "mode":"ask","module":"DOC","prompt":"요약해 줘","instructions":"   ",
            "provider":{"kind":"openai","model":"gpt-4o","apiKey":"sk-test"}
        }"#,
    );
    let (base_prompt, _) = build_prompts_for_llm(&parse_run_request(&base).unwrap()).unwrap();
    let blank_req = parse_run_request(&blank).unwrap();
    assert!(blank_req.instructions.is_empty());
    let (blank_prompt, _) = build_prompts_for_llm(&blank_req).unwrap();
    assert_eq!(base_prompt, blank_prompt);
    assert!(!base_prompt.contains("사용자 지정 지시문"));
}

#[test]
fn oversized_instructions_are_rejected() {
    let too_long = "a".repeat(MAX_INSTRUCTIONS_BYTES + 1);
    let raw = format!(
        r#"{{"mode":"ask","module":"DOC","prompt":"요약","instructions":"{too_long}","provider":{{"kind":"openai","model":"gpt-4o","apiKey":"sk-test"}}}}"#
    );
    let err = parse_run_request(&parse_obj(&raw)).expect_err("must reject over cap");
    assert!(err.to_string().contains("지시문 크기"));
}
