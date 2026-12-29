//! Schema-validated reusable office workflow recipes multiplexed onto `run_smart_assistant`
//! (`action: "copilot_recipes_list"`).
//!
//! Each recipe declares an execution `mode` (`plan` or `act`), bounded `maxTurns`, an explicit
//! `allowedTools` allowlist, and deterministic `steps` so multi-step office reviews can be
//! executed safely and reproducibly.

use std::fmt::Write as _;

use consorsoffice_formats::{ConsorsOfficeError, StrictJsonValue};

use super::types::push_json_str;

pub const MAX_RECIPE_TURNS: u32 = 25;
pub const MAX_RECIPE_STEPS: usize = 16;
pub const MAX_CUSTOM_RECIPES: usize = 32;
pub const MAX_RECIPE_ALLOWED_TOOLS: usize = 24;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecipeStep {
    pub id: String,
    pub title: String,
    pub prompt: String,
    pub read_only: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CopilotRecipe {
    pub id: String,
    pub title: String,
    pub module: String,
    pub mode: String,
    pub max_turns: u32,
    pub allowed_tools: Vec<String>,
    pub steps: Vec<RecipeStep>,
}

/// Returns built-in validated office workflow recipes.
pub fn builtin_recipes() -> Vec<CopilotRecipe> {
    vec![
        CopilotRecipe {
            id: "official-doc-draft".to_string(),
            title: "공문서 초안 검토 및 다듬기".to_string(),
            module: "HWP".to_string(),
            mode: "plan".to_string(),
            max_turns: 6,
            allowed_tools: vec![
                "read_doc_blocks".to_string(),
                "read_hwp_outline".to_string(),
                "read_hwp_table_rows".to_string(),
            ],
            steps: vec![
                RecipeStep {
                    id: "outline".to_string(),
                    title: "개요 및 표 구조 확인".to_string(),
                    prompt: "문서 개요와 표 목록을 읽어 항목 체계와 누락 부분을 파악한다."
                        .to_string(),
                    read_only: true,
                },
                RecipeStep {
                    id: "redline".to_string(),
                    title: "행정 문체 교정 제안".to_string(),
                    prompt: "개조식 번호 체계와 붙임·끝 표기를 점검하고 교정안을 제안한다."
                        .to_string(),
                    read_only: false,
                },
            ],
        },
        CopilotRecipe {
            id: "contract-redline-review".to_string(),
            title: "계약서 조항 대조 및 레드라인".to_string(),
            module: "DOC".to_string(),
            mode: "plan".to_string(),
            max_turns: 8,
            allowed_tools: vec!["read_doc_blocks".to_string()],
            steps: vec![
                RecipeStep {
                    id: "scan".to_string(),
                    title: "핵심 조항 발췌".to_string(),
                    prompt: "책임 한도·해지·비밀유지 조항을 추출해 위험 요소를 정리한다."
                        .to_string(),
                    read_only: true,
                },
                RecipeStep {
                    id: "propose".to_string(),
                    title: "변경 제안 및 주석 기록".to_string(),
                    prompt: "수정 필요 구간에 변경 제안과 근거 주석을 작성한다.".to_string(),
                    read_only: false,
                },
            ],
        },
        CopilotRecipe {
            id: "budget-sheet-audit".to_string(),
            title: "예산 시트 수식 종속성 및 오류 점검".to_string(),
            module: "SHEET".to_string(),
            mode: "act".to_string(),
            max_turns: 8,
            allowed_tools: vec![
                "read_sheet_range".to_string(),
                "find_sheet_cells".to_string(),
                "trace_sheet_dependencies".to_string(),
            ],
            steps: vec![
                RecipeStep {
                    id: "trace".to_string(),
                    title: "합계 셀 선행 참조 추적".to_string(),
                    prompt: "주요 합계 셀의 선행·종속 참조를 추적해 누락 범위나 하드코딩을 찾는다."
                        .to_string(),
                    read_only: true,
                },
                RecipeStep {
                    id: "fix".to_string(),
                    title: "수식 정규화 및 서식 통일".to_string(),
                    prompt: "검출된 오류 수식을 보정하고 통화 서식을 통일한다.".to_string(),
                    read_only: false,
                },
            ],
        },
        CopilotRecipe {
            id: "slide-deck-review".to_string(),
            title: "프레젠테이션 레이아웃 및 메시지 점검".to_string(),
            module: "SLIDE".to_string(),
            mode: "plan".to_string(),
            max_turns: 6,
            allowed_tools: vec!["read_slides".to_string()],
            steps: vec![
                RecipeStep {
                    id: "inspect".to_string(),
                    title: "슬라이드 흐름 및 밀도 검토".to_string(),
                    prompt: "전체 슬라이드를 읽어 과밀 텍스트·겹침 위험 요소를 식별한다."
                        .to_string(),
                    read_only: true,
                },
                RecipeStep {
                    id: "refine".to_string(),
                    title: "슬라이드 구조 보정".to_string(),
                    prompt: "핵심 불릿을 간결화하고 표·요소 배치를 정리한다.".to_string(),
                    read_only: false,
                },
            ],
        },
        CopilotRecipe {
            id: "pdf-redaction-audit".to_string(),
            title: "PDF 개인정보 검색 및 영구 먹칠 점검".to_string(),
            module: "PDF".to_string(),
            mode: "act".to_string(),
            max_turns: 6,
            allowed_tools: vec!["search_pdf_pages".to_string()],
            steps: vec![
                RecipeStep {
                    id: "locate".to_string(),
                    title: "민감정보 위치 탐색".to_string(),
                    prompt: "PDF 전체 쪽에서 개인정보·기밀 키워드가 포함된 쪽을 찾는다."
                        .to_string(),
                    read_only: true,
                },
                RecipeStep {
                    id: "redact".to_string(),
                    title: "영구 가림 영역 지정".to_string(),
                    prompt:
                        "지정 영역에 잔여 텍스트 검증(verifyZeroResidual) 포함 먹칠을 제안한다."
                            .to_string(),
                    read_only: false,
                },
            ],
        },
    ]
}

fn is_valid_recipe_id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 64
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn is_valid_tool_token(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 64
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
}

/// Validates a single custom recipe JSON object (Fail-Closed).
pub fn validate_recipe_obj(
    obj: &[(String, StrictJsonValue)],
) -> Result<CopilotRecipe, ConsorsOfficeError> {
    let id = StrictJsonValue::get_str(obj, "id")
        .map(str::trim)
        .filter(|s| is_valid_recipe_id(s))
        .ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(
                "레시피 'id'는 영숫자·하이픈·밑줄 1..=64자여야 합니다.".to_string(),
            )
        })?
        .to_string();
    let title = StrictJsonValue::get_str(obj, "title")
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 160 && !s.chars().any(char::is_control))
        .ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(
                "레시피 'title'은 제어문자 없는 1..=160B 문자열이어야 합니다.".to_string(),
            )
        })?
        .to_string();
    let module_raw = StrictJsonValue::get_str(obj, "module")
        .map(str::trim)
        .unwrap_or("DOC")
        .to_ascii_uppercase();
    if !matches!(
        module_raw.as_str(),
        "DOC" | "HWP" | "SHEET" | "SLIDE" | "PDF" | "BASE" | "BOARD" | "ALL"
    ) {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "지원하지 않는 레시피 모듈입니다: {module_raw}"
        )));
    }
    let mode_raw = StrictJsonValue::get_str(obj, "mode")
        .map(str::trim)
        .unwrap_or("plan")
        .to_ascii_lowercase();
    if !matches!(mode_raw.as_str(), "plan" | "act") {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "레시피 'mode'는 'plan' 또는 'act'여야 합니다: {mode_raw}"
        )));
    }
    let max_turns = StrictJsonValue::get_field(obj, "maxTurns")
        .and_then(StrictJsonValue::as_u64)
        .and_then(|v| u32::try_from(v).ok())
        .unwrap_or(6);
    if max_turns == 0 || max_turns > MAX_RECIPE_TURNS {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "레시피 'maxTurns'({max_turns})는 1..={MAX_RECIPE_TURNS} 범위여야 합니다."
        )));
    }
    let mut allowed_tools = Vec::new();
    if let Some(arr) =
        StrictJsonValue::get_field(obj, "allowedTools").and_then(StrictJsonValue::as_array)
    {
        if arr.len() > MAX_RECIPE_ALLOWED_TOOLS {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "레시피 'allowedTools' 수가 상한({MAX_RECIPE_ALLOWED_TOOLS}개)을 초과했습니다."
            )));
        }
        for item in arr {
            let t = item
                .as_str()
                .map(str::trim)
                .filter(|s| is_valid_tool_token(s))
                .ok_or_else(|| {
                    ConsorsOfficeError::InvalidArgument(
                        "레시피 'allowedTools' 항목이 올바르지 않습니다.".to_string(),
                    )
                })?;
            allowed_tools.push(t.to_string());
        }
    }
    let raw_steps = StrictJsonValue::get_field(obj, "steps")
        .and_then(StrictJsonValue::as_array)
        .ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument("레시피에는 'steps' 배열이 필요합니다.".to_string())
        })?;
    if raw_steps.is_empty() || raw_steps.len() > MAX_RECIPE_STEPS {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "레시피 'steps' 수({})는 1..={MAX_RECIPE_STEPS} 범위여야 합니다.",
            raw_steps.len()
        )));
    }
    let mut steps = Vec::with_capacity(raw_steps.len());
    for (idx, item) in raw_steps.iter().enumerate() {
        let s_obj = item.as_object().ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(format!("steps[{idx}]는 객체여야 합니다."))
        })?;
        let s_id = StrictJsonValue::get_str(s_obj, "id")
            .map(str::trim)
            .filter(|s| is_valid_recipe_id(s))
            .ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(format!("steps[{idx}].id가 올바르지 않습니다."))
            })?
            .to_string();
        let s_title = StrictJsonValue::get_str(s_obj, "title")
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 160 && !s.chars().any(char::is_control))
            .ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(format!(
                    "steps[{idx}].title이 올바르지 않습니다."
                ))
            })?
            .to_string();
        let s_prompt = StrictJsonValue::get_str(s_obj, "prompt")
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 2_048)
            .ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(format!(
                    "steps[{idx}].prompt는 1..=2048B 문자열이어야 합니다."
                ))
            })?
            .to_string();
        let read_only = StrictJsonValue::get_field(s_obj, "readOnly")
            .and_then(StrictJsonValue::as_bool)
            .unwrap_or(mode_raw == "plan");
        steps.push(RecipeStep {
            id: s_id,
            title: s_title,
            prompt: s_prompt,
            read_only,
        });
    }
    Ok(CopilotRecipe {
        id,
        title,
        module: module_raw,
        mode: mode_raw,
        max_turns,
        allowed_tools,
        steps,
    })
}

fn write_recipe_json(out: &mut String, r: &CopilotRecipe) {
    out.push_str("{\"id\":");
    push_json_str(out, &r.id);
    out.push_str(",\"title\":");
    push_json_str(out, &r.title);
    out.push_str(",\"module\":");
    push_json_str(out, &r.module);
    out.push_str(",\"mode\":");
    push_json_str(out, &r.mode);
    let _ = write!(out, ",\"maxTurns\":{},\"allowedTools\":[", r.max_turns);
    for (i, t) in r.allowed_tools.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        push_json_str(out, t);
    }
    out.push_str("],\"steps\":[");
    for (i, s) in r.steps.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push_str("{\"id\":");
        push_json_str(out, &s.id);
        out.push_str(",\"title\":");
        push_json_str(out, &s.title);
        out.push_str(",\"prompt\":");
        push_json_str(out, &s.prompt);
        let _ = write!(out, ",\"readOnly\":{}}}", s.read_only);
    }
    out.push_str("]}");
}

/// Handles `action: "copilot_recipes_list"` multiplexed on `run_smart_assistant`.
pub fn handle_recipes_list(
    entries: &[(String, StrictJsonValue)],
) -> Result<String, ConsorsOfficeError> {
    let module_filter = StrictJsonValue::get_str(entries, "module")
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_uppercase);

    let mut recipes = builtin_recipes();
    if let Some(custom_val) = StrictJsonValue::get_field(entries, "customRecipes")
        .filter(|v| !matches!(v, StrictJsonValue::Null))
    {
        let arr = custom_val.as_array().ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument("'customRecipes'는 배열이어야 합니다.".to_string())
        })?;
        if arr.len() > MAX_CUSTOM_RECIPES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "customRecipes 수({})가 상한({MAX_CUSTOM_RECIPES}개)을 초과했습니다.",
                arr.len()
            )));
        }
        for item in arr {
            let obj = item.as_object().ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(
                    "customRecipes 항목은 객체여야 합니다.".to_string(),
                )
            })?;
            let validated = validate_recipe_obj(obj)?;
            if let Some(existing) = recipes.iter_mut().find(|r| r.id == validated.id) {
                *existing = validated;
            } else {
                recipes.push(validated);
            }
        }
    }

    if let Some(filter) = module_filter {
        recipes.retain(|r| r.module == filter || r.module == "ALL");
    }

    let mut out = String::with_capacity(512 + recipes.len() * 256);
    out.push_str("{\"status\":\"ok\",\"ok\":true,\"recipes\":[");
    for (i, r) in recipes.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        write_recipe_json(&mut out, r);
    }
    out.push_str("]}");
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_builtin_recipes_and_validates_custom_recipes_fail_closed() {
        let req = StrictJsonValue::parse(r#"{"action":"copilot_recipes_list"}"#).unwrap();
        let json = handle_recipes_list(req.as_object().unwrap()).unwrap();
        assert!(json.contains("official-doc-draft"));
        assert!(json.contains("budget-sheet-audit"));

        let bad = StrictJsonValue::parse(
            r#"{"action":"copilot_recipes_list","customRecipes":[{"id":"bad","title":"x","module":"DOC","mode":"invalid","maxTurns":5,"steps":[{"id":"s1","title":"t","prompt":"p"}]}]}"#,
        )
        .unwrap();
        assert!(handle_recipes_list(bad.as_object().unwrap()).is_err());

        let over_turns = StrictJsonValue::parse(
            r#"{"action":"copilot_recipes_list","customRecipes":[{"id":"over","title":"x","module":"DOC","mode":"plan","maxTurns":99,"steps":[{"id":"s1","title":"t","prompt":"p"}]}]}"#,
        )
        .unwrap();
        assert!(handle_recipes_list(over_turns.as_object().unwrap()).is_err());
    }
}
