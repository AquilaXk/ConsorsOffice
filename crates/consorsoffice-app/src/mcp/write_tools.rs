//! Opt-in Fail-Closed MCP write tools (`suggest_redlines`, `fill_template_fields`).
//!
//! Every write requires ALL THREE conditions before touching the filesystem:
//! 1. Server started with explicit `--allow-write` (`policy.allow_write == true`).
//! 2. `dry_run: false` accompanied by a valid HMAC-SHA256 `approval_token` returned by a prior
//!    `dry_run: true` preview bound to `(tool_name, input_sha256, canonical_payload, output_path)`.
//! 3. An explicit `output_path` distinct from `input_path` (never overwrites in-place), safe
//!    against symlinks, traversal (`..`), dotfiles/sensitive directories, and `--allowed-root` escape.

use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

use consorsoffice_formats::{DecodedContent, DocumentFormat, UniversalFormatConverter};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

use crate::copilot::op_types::CopilotOperation;
use crate::copilot::redline::{
    apply_doc_redlines_to_rich_document, apply_template_fields_to_rich_document,
};
use crate::inspect_cli::ensure_safe_inspect_target;

use super::tools::{
    clamp_output, parse_required_non_neg_usize, read_target_bytes, resolve_target_path,
    McpAccessPolicy, McpToolError,
};

const MAX_REDLINE_OPS: usize = 64;
const MAX_TEMPLATE_FIELDS: usize = 256;
const MAX_TEMPLATE_KEY_BYTES: usize = 128;
const MAX_TEMPLATE_VALUE_BYTES: usize = 8_192;
const APPROVAL_DOMAIN: &[u8] = b"consorsoffice-mcp-approval-v1";

fn process_approval_key() -> &'static [u8; 32] {
    static KEY: OnceLock<[u8; 32]> = OnceLock::new();
    KEY.get_or_init(|| {
        let mut h = Sha256::new();
        h.update(APPROVAL_DOMAIN);
        h.update(std::process::id().to_le_bytes());
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0u128, |d| d.as_nanos());
        h.update(nanos.to_le_bytes());
        let addr_entropy = (&KEY as *const OnceLock<[u8; 32]> as usize).to_le_bytes();
        h.update(addr_entropy);
        let digest = h.finalize();
        let mut out = [0u8; 32];
        out.copy_from_slice(&digest);
        out
    })
}

fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

fn sha256_hex(data: &[u8]) -> String {
    let digest = Sha256::digest(data);
    hex_encode(&digest)
}

/// RFC 2104 HMAC-SHA256 using the existing workspace `sha2` crate.
fn hmac_sha256_hex(key: &[u8], msg: &[u8]) -> String {
    const BLOCK_SIZE: usize = 64;
    let mut block_key = [0u8; BLOCK_SIZE];
    if key.len() > BLOCK_SIZE {
        let hashed = Sha256::digest(key);
        block_key[..32].copy_from_slice(&hashed);
    } else {
        block_key[..key.len()].copy_from_slice(key);
    }
    let mut ipad = [0x36u8; BLOCK_SIZE];
    let mut opad = [0x5cu8; BLOCK_SIZE];
    for i in 0..BLOCK_SIZE {
        ipad[i] ^= block_key[i];
        opad[i] ^= block_key[i];
    }
    let mut inner = Sha256::new();
    inner.update(ipad);
    inner.update(msg);
    let inner_hash = inner.finalize();

    let mut outer = Sha256::new();
    outer.update(opad);
    outer.update(inner_hash);
    hex_encode(&outer.finalize())
}

fn constant_time_eq_ascii(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in ab.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn compute_approval_token(
    tool_name: &str,
    input_sha256: &str,
    canonical_payload: &str,
    output_path: &Path,
) -> String {
    let out_str = output_path.to_string_lossy();
    let mut msg = Vec::with_capacity(
        APPROVAL_DOMAIN.len()
            + tool_name.len()
            + input_sha256.len()
            + canonical_payload.len()
            + out_str.len()
            + 32,
    );
    for field in [
        APPROVAL_DOMAIN,
        tool_name.as_bytes(),
        input_sha256.as_bytes(),
        canonical_payload.as_bytes(),
        out_str.as_bytes(),
    ] {
        msg.extend_from_slice(&(field.len() as u64).to_le_bytes());
        msg.extend_from_slice(field);
    }
    hmac_sha256_hex(process_approval_key(), &msg)
}

fn resolve_safe_output_path(
    args: &Map<String, Value>,
    input_canonical: &Path,
    policy: &McpAccessPolicy,
) -> Result<PathBuf, McpToolError> {
    let raw = args
        .get("output_path")
        .and_then(Value::as_str)
        .ok_or_else(|| {
            McpToolError::InvalidParams("'output_path' 문자열 인수가 필요합니다.".to_string())
        })?
        .trim();
    if raw.is_empty() {
        return Err(McpToolError::InvalidParams(
            "'output_path' 인수는 비어 있을 수 없습니다.".to_string(),
        ));
    }
    if raw.contains('\0') {
        return Err(McpToolError::InvalidParams(
            "'output_path'에 NUL 문자를 포함할 수 없습니다.".to_string(),
        ));
    }
    let candidate = Path::new(raw);
    if candidate
        .components()
        .any(|c| matches!(c, Component::ParentDir))
    {
        return Err(McpToolError::Execution(
            "상위 경로 이동('..')이 포함된 output_path는 허용되지 않습니다.".to_string(),
        ));
    }
    let file_name = candidate.file_name().ok_or_else(|| {
        McpToolError::InvalidParams("'output_path'에 유효한 파일 이름이 필요합니다.".to_string())
    })?;
    let parent = candidate
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));

    // Reject symlinks on the target path itself if it already exists.
    if let Ok(sym) = fs::symlink_metadata(candidate) {
        if sym.file_type().is_symlink() {
            return Err(McpToolError::Execution(
                "심볼릭 링크를 가리키는 output_path에는 쓸 수 없습니다.".to_string(),
            ));
        }
        if sym.is_dir() {
            return Err(McpToolError::Execution(
                "디렉터리 경로를 output_path로 지정할 수 없습니다.".to_string(),
            ));
        }
    }

    #[expect(
        clippy::disallowed_methods,
        reason = "internal symlink and allowed-root containment verification for write output parent"
    )]
    let canon_parent = fs::canonicalize(parent).map_err(|err| {
        McpToolError::Execution(format!("출력 디렉터리를 확인할 수 없습니다: {err}"))
    })?;
    if !canon_parent.is_dir() {
        return Err(McpToolError::Execution(
            "output_path의 상위 경로가 디렉터리가 아닙니다.".to_string(),
        ));
    }
    let resolved = canon_parent.join(file_name);
    ensure_safe_inspect_target(&resolved).map_err(McpToolError::Execution)?;

    if let Some(root) = &policy.allowed_root {
        #[expect(
            clippy::disallowed_methods,
            reason = "internal allowed-root canonical containment check for write output"
        )]
        let canon_root = fs::canonicalize(root).map_err(|err| {
            McpToolError::Execution(format!("허용 루트 디렉터리를 확인할 수 없습니다: {err}"))
        })?;
        if !resolved.starts_with(&canon_root) {
            return Err(McpToolError::Execution(
                "허용된 루트 디렉터리(--allowed-root) 밖의 output_path에는 쓸 수 없습니다."
                    .to_string(),
            ));
        }
    }

    if resolved == input_canonical {
        return Err(McpToolError::Execution(
            "원본 파일을 덮어쓸 수 없습니다(output_path는 입력 파일 경로와 달라야 합니다)."
                .to_string(),
        ));
    }

    Ok(resolved)
}

fn write_atomic_sibling(target: &Path, bytes: &[u8]) -> Result<(), McpToolError> {
    let parent = target.parent().ok_or_else(|| {
        McpToolError::Execution("출력 파일의 상위 디렉터리를 확인할 수 없습니다.".to_string())
    })?;
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0u128, |d| d.as_nanos());
    let tmp_path = parent.join(format!(
        ".consorsoffice-mcp-tmp-{}-{nanos}",
        std::process::id()
    ));
    let write_res: std::io::Result<()> = (|| {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        Ok(())
    })();
    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(McpToolError::Execution(format!(
            "임시 출력 파일 쓰기에 실패했습니다: {err}"
        )));
    }
    if let Err(err) = fs::rename(&tmp_path, target) {
        let _ = fs::remove_file(&tmp_path);
        return Err(McpToolError::Execution(format!(
            "출력 파일 원자 교체에 실패했습니다: {err}"
        )));
    }
    Ok(())
}

fn redline_output_format(output_path: &Path) -> Result<DocumentFormat, McpToolError> {
    let ext = output_path
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    match ext.as_str() {
        "docx" => Ok(DocumentFormat::Docx),
        "hwpx" => Ok(DocumentFormat::Hwpx),
        _ => Err(McpToolError::Execution(
            "suggest_redlines 출력은 무손실 변경 추적을 지원하는 .docx 또는 .hwpx 경로여야 합니다."
                .to_string(),
        )),
    }
}

fn template_output_format(
    output_path: &Path,
    input_format: DocumentFormat,
) -> Result<DocumentFormat, McpToolError> {
    let ext = output_path
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    match ext.as_str() {
        "docx" => Ok(DocumentFormat::Docx),
        "hwpx" => Ok(DocumentFormat::Hwpx),
        "odt" => Ok(DocumentFormat::Odt),
        "md" => Ok(DocumentFormat::Markdown),
        "txt" => Ok(DocumentFormat::Txt),
        "" if matches!(
            input_format,
            DocumentFormat::Docx
                | DocumentFormat::Hwpx
                | DocumentFormat::Odt
                | DocumentFormat::Markdown
                | DocumentFormat::Txt
        ) =>
        {
            Ok(input_format)
        }
        _ => Err(McpToolError::Execution(
            "fill_template_fields 출력은 .docx, .hwpx, .odt, .md 또는 .txt 경로여야 합니다."
                .to_string(),
        )),
    }
}

fn verify_write_gate(
    policy: &McpAccessPolicy,
    args: &Map<String, Value>,
    expected_token: &str,
) -> Result<(), McpToolError> {
    if !policy.allow_write {
        return Err(McpToolError::Execution(
            "쓰기 도구가 비활성화되어 있습니다(--allow-write 플래그를 지정해 MCP 서버를 시작해야 합니다)."
                .to_string(),
        ));
    }
    let supplied = args
        .get("approval_token")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            McpToolError::Execution(
                "dry_run=false 적용에는 dry_run 미리보기에서 발급된 approval_token이 필요합니다."
                    .to_string(),
            )
        })?;
    if !constant_time_eq_ascii(supplied, expected_token) {
        return Err(McpToolError::Execution(
            "approval_token이 일치하지 않습니다(원본 파일·연산·output_path 변경 여부를 확인하고 dry_run을 다시 실행하세요)."
                .to_string(),
        ));
    }
    Ok(())
}

pub(super) fn exec_suggest_redlines(
    args: &Map<String, Value>,
    policy: &McpAccessPolicy,
) -> Result<String, McpToolError> {
    let dry_run = args.get("dry_run").and_then(Value::as_bool).unwrap_or(true);
    let raw_ops = args
        .get("operations")
        .and_then(Value::as_array)
        .ok_or_else(|| {
            McpToolError::InvalidParams("'operations' 배열 인수가 필요합니다.".to_string())
        })?;
    if raw_ops.is_empty() || raw_ops.len() > MAX_REDLINE_OPS {
        return Err(McpToolError::InvalidParams(format!(
            "operations 개수는 1..={MAX_REDLINE_OPS} 범위여야 합니다."
        )));
    }

    let mut parsed_ops: Vec<CopilotOperation> = Vec::with_capacity(raw_ops.len());
    let mut canonical_ops_json: Vec<Value> = Vec::with_capacity(raw_ops.len());
    for item in raw_ops {
        let obj = item.as_object().ok_or_else(|| {
            McpToolError::InvalidParams("각 operation 항목은 객체여야 합니다.".to_string())
        })?;
        let paragraph_index = parse_required_non_neg_usize(obj, "paragraph_index")?;
        let target_span = obj
            .get("target_span")
            .and_then(Value::as_str)
            .ok_or_else(|| {
                McpToolError::InvalidParams("'target_span' 문자열이 필요합니다.".to_string())
            })?
            .to_string();
        let replacement = obj
            .get("replacement")
            .and_then(Value::as_str)
            .ok_or_else(|| {
                McpToolError::InvalidParams("'replacement' 문자열이 필요합니다.".to_string())
            })?
            .to_string();
        let rationale_comment = obj
            .get("rationale_comment")
            .and_then(Value::as_str)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let author = obj
            .get("author")
            .and_then(Value::as_str)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        canonical_ops_json.push(json!({
            "paragraph_index": paragraph_index,
            "target_span": target_span,
            "replacement": replacement,
            "rationale_comment": rationale_comment,
            "author": author,
        }));
        parsed_ops.push(CopilotOperation::DocSuggestRedline {
            paragraph_index,
            target_span,
            replacement,
            rationale_comment,
            author,
        });
    }

    let input_path = resolve_target_path(args, policy)?;
    let output_path = resolve_safe_output_path(args, &input_path, policy)?;
    let out_format = redline_output_format(&output_path)?;
    let (bytes, file_name) = read_target_bytes(&input_path)?;
    let input_sha256 = sha256_hex(&bytes);

    let (decoded, _, _) = UniversalFormatConverter::decode_rich_full(&bytes, file_name.as_deref())
        .map_err(|err| McpToolError::Execution(err.to_string()))?;
    let DecodedContent::Document(mut doc) = decoded.content else {
        return Err(McpToolError::Execution(
            "suggest_redlines는 문서 형식(DOCX/HWPX/ODT/MD/TXT)에서만 실행할 수 있습니다."
                .to_string(),
        ));
    };

    let summaries = apply_doc_redlines_to_rich_document(&mut doc, &parsed_ops)
        .map_err(|err| McpToolError::Execution(err.to_string()))?;

    let canonical_payload = Value::Array(canonical_ops_json).to_string();
    let expected_token = compute_approval_token(
        "suggest_redlines",
        &input_sha256,
        &canonical_payload,
        &output_path,
    );

    let diffs: Vec<Value> = summaries
        .iter()
        .map(|s| {
            json!({
                "paragraphIndex": s.paragraph_index,
                "targetSpan": s.target_span,
                "replacement": s.replacement,
                "rationaleComment": s.rationale_comment,
                "author": s.author,
                "before": s.before,
                "after": s.after,
            })
        })
        .collect();

    if dry_run {
        return clamp_output(
            json!({
                "status": "dry_run",
                "applied": false,
                "inputPath": input_path.to_string_lossy(),
                "outputPath": output_path.to_string_lossy(),
                "outputFormat": format!("{out_format:?}").to_ascii_lowercase(),
                "inputSha256": input_sha256,
                "approvalToken": expected_token,
                "changeCount": diffs.len(),
                "diffs": diffs,
            })
            .to_string(),
        );
    }

    verify_write_gate(policy, args, &expected_token)?;
    let encoded = UniversalFormatConverter::encode_rich(&doc, out_format, None)
        .map_err(|err| McpToolError::Execution(err.to_string()))?;
    write_atomic_sibling(&output_path, &encoded)?;

    clamp_output(
        json!({
            "status": "applied",
            "applied": true,
            "inputPath": input_path.to_string_lossy(),
            "outputPath": output_path.to_string_lossy(),
            "outputFormat": format!("{out_format:?}").to_ascii_lowercase(),
            "bytesWritten": encoded.len(),
            "changeCount": diffs.len(),
            "diffs": diffs,
        })
        .to_string(),
    )
}

pub(super) fn exec_fill_template_fields(
    args: &Map<String, Value>,
    policy: &McpAccessPolicy,
) -> Result<String, McpToolError> {
    let dry_run = args.get("dry_run").and_then(Value::as_bool).unwrap_or(true);
    let raw_fields = args
        .get("fields")
        .and_then(Value::as_object)
        .ok_or_else(|| {
            McpToolError::InvalidParams("'fields' 객체 인수가 필요합니다.".to_string())
        })?;
    if raw_fields.is_empty() || raw_fields.len() > MAX_TEMPLATE_FIELDS {
        return Err(McpToolError::InvalidParams(format!(
            "fields 키 개수는 1..={MAX_TEMPLATE_FIELDS} 범위여야 합니다."
        )));
    }

    let mut pairs: Vec<(String, String)> = Vec::with_capacity(raw_fields.len());
    for (k, v) in raw_fields {
        let key = k.trim();
        if key.is_empty() || key.len() > MAX_TEMPLATE_KEY_BYTES || key.chars().any(char::is_control)
        {
            return Err(McpToolError::InvalidParams(format!(
                "템플릿 필드 키 '{k}'가 비어 있거나 허용 규칙을 위반했습니다."
            )));
        }
        let val = v.as_str().ok_or_else(|| {
            McpToolError::InvalidParams(format!("템플릿 필드 '{k}'의 값은 문자열이어야 합니다."))
        })?;
        if val.len() > MAX_TEMPLATE_VALUE_BYTES
            || val
                .chars()
                .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
        {
            return Err(McpToolError::InvalidParams(format!(
                "템플릿 필드 '{k}'의 값이 허용 길이를 초과했거나 제어 문자를 포함했습니다."
            )));
        }
        pairs.push((key.to_string(), val.to_string()));
    }
    pairs.sort_by(|a, b| a.0.cmp(&b.0));

    let input_path = resolve_target_path(args, policy)?;
    let output_path = resolve_safe_output_path(args, &input_path, policy)?;
    let (bytes, file_name) = read_target_bytes(&input_path)?;
    let input_sha256 = sha256_hex(&bytes);

    let (decoded, _, _) = UniversalFormatConverter::decode_rich_full(&bytes, file_name.as_deref())
        .map_err(|err| McpToolError::Execution(err.to_string()))?;
    let out_format = template_output_format(&output_path, decoded.format)?;
    let DecodedContent::Document(mut doc) = decoded.content else {
        return Err(McpToolError::Execution(
            "fill_template_fields는 문서 형식(DOCX/HWPX/ODT/MD/TXT)에서만 실행할 수 있습니다."
                .to_string(),
        ));
    };

    let diffs_raw = apply_template_fields_to_rich_document(&mut doc, &pairs)
        .map_err(|err| McpToolError::Execution(err.to_string()))?;

    let matched_keys: HashSet<&str> = diffs_raw.iter().map(|d| d.field_key.as_str()).collect();
    let unmatched_keys: Vec<&str> = pairs
        .iter()
        .map(|(k, _)| k.as_str())
        .filter(|k| !matched_keys.contains(k))
        .collect();

    let canonical_payload =
        Value::Array(pairs.iter().map(|(k, v)| json!([k, v])).collect::<Vec<_>>()).to_string();
    let expected_token = compute_approval_token(
        "fill_template_fields",
        &input_sha256,
        &canonical_payload,
        &output_path,
    );

    let diffs: Vec<Value> = diffs_raw
        .iter()
        .map(|d| {
            json!({
                "location": d.location,
                "fieldKey": d.field_key,
                "matchKind": d.match_kind,
                "before": d.before,
                "after": d.after,
            })
        })
        .collect();

    if dry_run {
        return clamp_output(
            json!({
                "status": "dry_run",
                "applied": false,
                "inputPath": input_path.to_string_lossy(),
                "outputPath": output_path.to_string_lossy(),
                "outputFormat": format!("{out_format:?}").to_ascii_lowercase(),
                "inputSha256": input_sha256,
                "approvalToken": expected_token,
                "matchedCount": diffs.len(),
                "unmatchedKeys": unmatched_keys,
                "diffs": diffs,
            })
            .to_string(),
        );
    }

    verify_write_gate(policy, args, &expected_token)?;
    let encoded = UniversalFormatConverter::encode_rich(&doc, out_format, None)
        .map_err(|err| McpToolError::Execution(err.to_string()))?;
    write_atomic_sibling(&output_path, &encoded)?;

    clamp_output(
        json!({
            "status": "applied",
            "applied": true,
            "inputPath": input_path.to_string_lossy(),
            "outputPath": output_path.to_string_lossy(),
            "outputFormat": format!("{out_format:?}").to_ascii_lowercase(),
            "bytesWritten": encoded.len(),
            "matchedCount": diffs.len(),
            "unmatchedKeys": unmatched_keys,
            "diffs": diffs,
        })
        .to_string(),
    )
}
