// Contract tests for the error-handling surface (PD-861): engine error classification and
// user-facing wording, shell error constructors without paths/raw details/internal terms, panic
// boundaries, failure data preservation and rollback, retry policy, module-aligned message
// prefixes, and documentation cross-references.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");
const exists = (rel) => fs.existsSync(path.join(REPO, rel));
const compareCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function production(source) {
  const end = source.indexOf("#[cfg(test)]");
  return (end >= 0 ? source.slice(0, end) : source)
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("//"))
    .join("\n");
}

function callArguments(code, marker) {
  const found = [];
  let from = 0;
  while (true) {
    const at = code.indexOf(marker, from);
    if (at < 0) break;
    const start = at + marker.length;
    let depth = 1;
    let end = start;
    for (let i = start; i < code.length; i += 1) {
      if (code[i] === "(") depth += 1;
      else if (code[i] === ")") depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
    found.push(code.slice(start, end));
    from = Math.max(end, start);
  }
  return found;
}

function walk(relDir, accept, out = []) {
  const abs = path.join(REPO, relDir);
  if (!fs.existsSync(abs)) return out;
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    const rel = path.join(relDir, entry.name).replaceAll("\\", "/");
    if (entry.isDirectory()) walk(rel, accept, out);
    else if (accept(rel, entry.name)) out.push(rel);
  }
  return out;
}

const isRustTest = (rel, name) =>
  name.endsWith("_tests.rs") || name === "tests.rs" || rel.includes("/tests/") || name === "path_leak_tests.rs";

test("error contract: engine error classification is fixed and user messages omit internal gate terms", () => {
  const source = read("crates/consorsoffice-formats/src/error.rs");
  const code = production(source);
  const variants = [
    "EmptyPayload",
    "PayloadTooLarge",
    "UnsupportedExtension",
    "SignatureMismatch",
    "InvalidUtf8",
    "CorruptedContainer",
    "SecurityViolation",
    "DecompressionBombDetected",
    "ResourceBudgetExceeded",
    "EncryptedDocumentUnsupported",
    "EncryptedOoxmlUnknownKind",
    "WrongPassword",
    "XxeOrExternalEntityDetected",
    "FormulaError",
    "InvalidArgument",
  ];
  const enumBlock = /pub enum ConsorsOfficeError \{([\s\S]*?)\n\}/.exec(code)?.[1] ?? "";
  const found = [...enumBlock.matchAll(/^ {4}([A-Z][A-Za-z0-9]+)/gm)].map((m) => m[1]);
  assert.deepEqual([...found].sort(compareCodeUnits), [...variants].sort(compareCodeUnits));
  for (const term of ["Fail-Closed", "IPC", "호출 토큰", "--serve", "백엔드"]) {
    assert.ok(!code.includes(term), `engine error source mentions ${term}`);
  }
  assert.match(code, /Self::EmptyPayload => \{\s*write!\(f, "파일 데이터가 비어 있어 열 수 없습니다\."\)/);
  assert.match(code, /Self::CorruptedContainer\(detail\) => \{\s*write!\(f, "컨테이너 무결성 검증에 실패했습니다: \{detail\}"\)/);
  assert.match(code, /Self::SecurityViolation\(detail\) => \{\s*write!\(\s*f,\s*"보안 정책 위반이 감지되어 파일을 열 수 없습니다: \{detail\}"\s*\)/);
  assert.match(code, /Self::ResourceBudgetExceeded\(detail\) => \{\s*write!\(f, "리소스 한도를 초과해 파일을 열 수 없습니다: \{detail\}"\)/);
  assert.match(source, /fn user_messages_never_show_internal_gate_terms\(\)/);
});

test("error contract: HTTP, desktop IPC, FFI and MCP error surfaces keep their shapes and codes", () => {
  const http = read("crates/consorsoffice-app/src/http_server.rs");
  for (const needle of [
    'pub const MAX_HTTP_BODY_BYTES: usize = 1_048_576;',
    'pub const MAX_CONCURRENT_HTTP_THREADS: usize = 32;',
    '"413 Payload Too Large"',
    '\\"status\\":\\"payload_too_large\\"',
    '"400 Bad Request"',
    '\\"status\\":\\"bad_request\\"',
    '\\"status\\":\\"forbidden\\"',
    '\\"status\\":\\"not_found\\"',
    '"500 Internal Server Error"',
    '\\"status\\":\\"internal_error\\",\\"message\\":\\"내부 요청 처리 중 오류가 발생했습니다.\\"',
    '\\"status\\":\\"service_unavailable\\",\\"message\\":\\"동시 요청 한도를 초과했습니다.\\"',
    '\\"status\\":\\"error\\",\\"error\\":\\"{escaped}\\",\\"message\\":\\"{escaped}\\"',
  ]) {
    assert.ok(http.includes(needle), `http_server.rs is missing ${needle}`);
  }
  assert.match(read("crates/consorsoffice-app/src/lib.rs"), /pub const MAX_IPC_HTTP_BODY_BYTES: usize = 96 \* 1_048_576;/);
  const main = read("crates/consorsoffice-desktop/src/main.rs");
  assert.match(main, /pub struct IpcError \{\s*status: &'static str,\s*message: String,\s*\}/);
  assert.match(main, /status: "error",/);
  const windowCommands = read("crates/consorsoffice-desktop/src/window_commands.rs");
  assert.match(windowCommands, /pub struct WindowError \{\s*status: &'static str,\s*message: String,\s*\}/);
  const ffi = read("crates/consorsoffice-app/src/ffi.rs");
  assert.match(ffi, /"\{\\"ok\\":false,\\"error\\":\\"internal panic caught at FFI boundary \(Fail-Closed\)\\"\}"/);
  assert.match(ffi, /\{\\"ok\\":false,\\"error\\":\\"\{escaped\}\\"\}/);
  const mcp = read("crates/consorsoffice-app/src/mcp/server.rs");
  for (const [name, code] of [
    ["ERR_PARSE", "-32700"],
    ["ERR_INVALID_REQUEST", "-32600"],
    ["ERR_METHOD_NOT_FOUND", "-32601"],
    ["ERR_INVALID_PARAMS", "-32602"],
    ["ERR_NOT_INITIALIZED", "-32002"],
  ]) {
    assert.ok(mcp.includes(`const ${name}: i64 = ${code};`), `MCP ${name} changed`);
  }
  const sheetTypes = read("crates/consorsoffice-formats/src/sheet_engine/types.rs");
  for (const literal of ["#DIV/0!", "#REF!", "#NUM!", "#NAME?", "#VALUE!", "#N/A", "#SPILL!", "#CALC!", "#CONNECT!", "#BLOCKED!"]) {
    assert.ok(sheetTypes.includes(`"${literal}"`), `sheet error literal ${literal} missing`);
  }
});

test("error contract: page-facing shell errors never carry paths, raw error interpolation or internal terms", () => {
  const files = walk("crates/consorsoffice-desktop/src", (rel, name) => name.endsWith(".rs") && !isRustTest(rel, name));
  assert.ok(files.length > 20);
  for (const rel of files.sort(compareCodeUnits)) {
    const code = production(read(rel));
    for (const term of ["호출 토큰", "Fail-Closed"]) {
      assert.ok(!code.includes(term), `${rel} exposes internal term ${term}`);
    }
    for (const marker of ["IpcError::new(", "WindowError::new("]) {
      for (const args of callArguments(code, marker)) {
        for (const banned of ["display()", "to_string_lossy", "Path", "path", "{err}", "{error}", "{e}", "호출 토큰", "Fail-Closed"]) {
          assert.ok(!args.includes(banned), `${rel}: ${marker}${args}) contains ${banned}`);
        }
      }
    }
  }
  const leakTests = read("crates/consorsoffice-desktop/src/path_leak_tests.rs");
  assert.match(leakTests, /fn page_facing_sources_keep_internal_gate_terms_out_of_answers\(\)/);
  assert.match(leakTests, /fn internal_error_details_stay_in_the_log\(\)/);

  const main = read("crates/consorsoffice-desktop/src/main.rs");
  for (const fixed of [
    "요청을 처리하지 못했습니다. 다시 시도해 주세요.",
    "문서를 확인하지 못했습니다.",
    "저장 대화상자를 열지 못했습니다.",
    "저장 위치를 확인할 수 없습니다.",
    "확인 대화상자를 열지 못했습니다.",
    "파일을 쓰지 못했습니다.",
  ]) {
    assert.ok(main.includes(`IpcError::new("${fixed}")`), `main.rs is missing fixed error ${fixed}`);
  }
  assert.match(main, /eprintln!\("ipc: \{probe_command\} task failed: \{err\}"\);/);
  const windowCommands = read("crates/consorsoffice-desktop/src/window_commands.rs");
  for (const fixed of [
    "새 창을 만들지 못했습니다.",
    "열기 대화상자를 열지 못했습니다.",
    "선택한 파일을 확인할 수 없습니다.",
    "파일을 열지 못했습니다.",
  ]) {
    assert.ok(windowCommands.includes(`"${fixed}"`), `window_commands.rs is missing fixed error ${fixed}`);
  }
  for (const [rel, fixed] of [
    ["crates/consorsoffice-desktop/src/confirm_dialog.rs", "확인 창을 열지 못했습니다."],
    ["crates/consorsoffice-desktop/src/pdf_job.rs", "PDF 내보내기를 실행하지 못했습니다."],
    ["crates/consorsoffice-desktop/src/pdf_edit_job.rs", "PDF 편집을 실행하지 못했습니다."],
    ["crates/consorsoffice-desktop/src/font_catalog.rs", "글꼴을 불러오지 못했습니다."],
    ["crates/consorsoffice-desktop/src/font_styles.rs", "글꼴 스타일을 불러오지 못했습니다."],
    ["crates/consorsoffice-desktop/src/menu_state.rs", "메뉴 막대를 바꾸지 못했습니다."],
    ["crates/consorsoffice-desktop/src/doc_hwp.rs", "문서를 읽지 못했습니다."],
    ["crates/consorsoffice-desktop/src/doc_pdf.rs", "문서를 배치하지 못했습니다."],
  ]) {
    assert.ok(read(rel).includes(fixed), `${rel} is missing fixed error ${fixed}`);
  }
  const saveVerify = read("crates/consorsoffice-desktop/src/save_verify.rs");
  assert.ok(saveVerify.includes('"문서 형식을 확인하지 못해 저장하지 않았습니다. 기존 파일은 그대로 두었습니다."'));
  assert.ok(!production(saveVerify).includes("Fail-Closed)"));
});

test("error contract: panic and exception boundaries turn into fixed sentences", () => {
  const http = read("crates/consorsoffice-app/src/http_server.rs");
  assert.match(http, /let outcome = std::panic::catch_unwind\(std::panic::AssertUnwindSafe\(\|\| \{/);
  const desktopMain = read("crates/consorsoffice-desktop/src/main.rs");
  assert.match(desktopMain, /eprintln!\("ipc: \{probe_command\} task failed: \{err\}"\);/);
  assert.ok(!desktopMain.includes('"엔진 작업을 실행하지 못했습니다: {err}"'));
  const pdfJob = read("crates/consorsoffice-desktop/src/pdf_job.rs");
  assert.match(pdfJob, /fn guarded<T>\(work: impl FnOnce\(\) -> Result<T, String>\) -> Result<T, String> \{\s*std::panic::catch_unwind/);
  assert.match(pdfJob, /eprintln!\("pdf export: the conversion panicked"\);/);
  assert.match(pdfJob, /MSG_CONVERT_PANICKED/);
  const pdfExport = read("crates/consorsoffice-desktop/src/pdf_export.rs");
  assert.match(pdfExport, /MSG_CONVERT_PANICKED: &str =\s*"PDF 변환 중 내부 오류가 발생해 내보내기를 중단했습니다\."/);
  const pdfWorker = read("crates/consorsoffice-desktop/src/pdf_edit_worker.rs");
  assert.match(pdfWorker, /catch_unwind\(AssertUnwindSafe/);
  assert.match(pdfWorker, /write_frame\(&mut output, RES_ERR, &\[MSG_PANIC\.as_bytes\(\)\]\)/);
  assert.match(read("crates/consorsoffice-desktop/src/pdf_edit_budget.rs"), /pub const MSG_PANIC: &str = "PDF를 처리하는 중 내부 오류가 발생해 작업을 중단했습니다\.";/);
  const saveFile = read("crates/consorsoffice-desktop/src/save_file.rs");
  assert.match(saveFile, /let attempt = std::panic::catch_unwind\(std::panic::AssertUnwindSafe\(\|\| \{/);
  assert.match(saveFile, /the step panicked/);
  assert.match(read("crates/consorsoffice-desktop/src/preview/bounded.rs"), /RenderError::Panicked/);
  const quicklook = read("apps/quicklook/rust/src/lib.rs");
  assert.match(quicklook, /catch_unwind\(AssertUnwindSafe/);
  assert.match(read("apps/quicklook/rust/src/bounded.rs"), /catch_unwind\(AssertUnwindSafe/);
  assert.match(read("crates/consorsoffice-app/src/ffi.rs"), /std::panic::catch_unwind\(std::panic::AssertUnwindSafe/);
  assert.match(read("apps/hwp-studio/src/main.ts"), /serializeEmbedRpcHandlers/);
  assert.match(read("crates/consorsoffice-app/src/hwp_session.rs"), /catch_unwind/);
});

test("error contract: failure paths preserve data or roll back", () => {
  const saveFile = read("crates/consorsoffice-desktop/src/save_file.rs");
  assert.match(saveFile, /const TEMP_SUFFIX: &str = "\.consorsoffice-saving";/);
  assert.match(saveFile, /const MAX_TEMP_NAME_ATTEMPTS: u32 = 16;/);
  assert.match(saveFile, /const MAX_CONFIRMATIONS: usize = 3;/);
  assert.ok(saveFile.includes('".{}-{}-{nanos:x}{TEMP_SUFFIX}"'));
  assert.match(saveFile, /\.create_new\(true\)/);
  assert.match(saveFile, /file\.write_all\(bytes\)\?;\s*file\.sync_all\(\)\?;/);
  assert.match(saveFile, /fs::rename\(tmp_path, path\)\?;/);
  assert.match(saveFile, /let _ = fs::remove_file\(&tmp_path\);/);
  assert.match(saveFile, /fn reject_if_directory\(path: &Path\) -> Result<\(\), SaveError>/);
  const conflict = read("crates/consorsoffice-desktop/src/conflict_recovery.rs");
  for (const needle of [
    'pub const CONFLICT_SUFFIX_LABEL: &str = "충돌 복구";',
    "const MAX_CONFLICT_NAME_ATTEMPTS: u32 = 64;",
    "pub const MAX_FALLBACK_CONFLICT_FILES: usize = 64;",
    'const FALLBACK_DIR_NAME: &str = "conflict-recovery";',
    "match claim_new_file(&candidate)",
    "let _ = fs::remove_file(&candidate);",
  ]) {
    assert.ok(conflict.includes(needle), `conflict_recovery.rs is missing ${needle}`);
  }
  const pdfJob = read("crates/consorsoffice-desktop/src/pdf_job.rs");
  assert.match(pdfJob, /if !commit \{\s*self\.discard\(label, id\);\s*return Ok\(PdfFinish::cancelled\(\)\);/);
  assert.match(pdfJob, /let result = guarded\(\|\| job\.complete\(open\)\);/);
  const pdfEdit = read("crates/consorsoffice-desktop/src/pdf_edit_job.rs");
  assert.match(pdfEdit, /let mut written: Vec<PathBuf> = Vec::new\(\);/);
  assert.match(pdfEdit, /written\.push\(target\.clone\(\)\);/);
  assert.match(pdfEdit, /for target in &written \{\s*let _ = std::fs::remove_file\(target\);\s*\}/);
  const fileOpen = read("crates/consorsoffice-app/ui/file-open.js");
  assert.match(fileOpen, /if \(outcome\.error\) return fail\(name \+ " — " \+ outcome\.error\);/);
  assert.match(fileOpen, /pushRawUndoSnapshot\(pre\);\s*await restoreWorkspaceSnapshot\(next, null\);/);
  assert.match(read("crates/consorsoffice-app/ui/app.js"), /if \(saved !== false\) \{\s*await workspaceSession\.markSaved\(\);/);
  assert.match(read("crates/consorsoffice-app/ui/copilot-actions.js"), /source: "internal-rollback"/);
  assert.match(read("scripts/test-copilot-rollback-pd264.mjs"), /source, "internal-rollback"/);
});

test("error contract: retry policy stays bounded and classifies failures", () => {
  const llm = read("crates/consorsoffice-app/src/copilot/llm_client.rs");
  for (const needle of [
    "const MAX_REQUEST_RETRIES: u32 = 3;",
    "const RETRY_BASE_MS: u64 = 200;",
    "const RETRY_MAX_MS: u64 = 8_000;",
    "saturating_mul(1u64 << attempt.min(6))",
    "let factor_milli = 900 + (x % 201);",
    "fn run_with_retry<T>(",
    "run_with_retry(\n        &req.cancel,\n        MAX_REQUEST_RETRIES,",
    "pub(super) fn dispatch_transport_no_retry(",
    "if seq == 0 && wire_err.is_retryable(is_loopback)",
  ]) {
    assert.ok(llm.includes(needle), `llm_client.rs is missing ${needle}`);
  }
  assert.match(read("crates/consorsoffice-app/src/copilot/compact_summary.rs"), /dispatch_transport_no_retry\(&http_req, host\.llm\)/);
  assert.match(read("crates/consorsoffice-app/tests/app_copilot/copilot_spec_compact_pd483.rs"), /suggest_next_never_retries_transient_503/);
  const wireError = read("crates/consorsoffice-app/src/copilot/wire_error.rs");
  assert.match(wireError, /pub const MAX_RETRY_AFTER: Duration = Duration::from_secs\(60\);/);
  for (const code of [
    "insufficient_quota",
    "quota_exceeded",
    "invalid_api_key",
    "authentication_error",
    "invalid_request_error",
    "context_length_exceeded",
    "content_policy_violation",
  ]) {
    assert.ok(wireError.includes(`    "${code}",`), `NON_RETRYABLE_CODES is missing ${code}`);
  }
  assert.match(wireError, /if !\(\*status == 429 \|\| \*status == 408 \|\| \*status >= 500\) \{\s*return false;/);
  assert.match(wireError, /Self::ConnectionRefused \{ \.\. \} => !is_loopback,/);
  assert.match(wireError, /!is_context_overflow_text\(detail\)/);

  const pdfExport = read("crates/consorsoffice-desktop/src/pdf_export.rs");
  assert.match(pdfExport, /Err\(svg2pdf::ConversionError::SubsetError\(_\)\) if embed_text => \{[\s\S]*?to_chunk\(false\)/);
  const retryBody = pdfExport.slice(
    pdfExport.indexOf("fn convert_with_outline_retry"),
    pdfExport.indexOf("fn convert_page")
  );
  assert.equal((retryBody.match(/to_chunk\(/g) || []).length, 2, "the first attempt and one retry call");
  assert.ok(!retryBody.includes("for "), "the outline conversion is tried once, not in a loop");

  const retryScript = read("scripts/retry-on-download-failure.mjs");
  assert.match(retryScript, /export const MAX_ATTEMPTS = 3;/);
  assert.match(retryScript, /export const DEFAULT_BASE_DELAY_MS = 15_000;/);
  assert.match(retryScript, /attempt >= maxAttempts \|\| !isDownloadFailure\(output\)/);

  const saveFile = read("crates/consorsoffice-desktop/src/save_file.rs");
  assert.match(saveFile, /ConflictAction::SaveConflictCopy => \{[\s\S]*?write_conflict_copy\(path, bytes, fallback_data_dir\)\?/);
});

test("error contract: DOC/SHEET/SLIDE/HWP/PDF/BASE/BOARD user-facing message prefixes align", () => {
  const fileOpen = read("crates/consorsoffice-app/ui/file-open.js");
  const labels = /const MODULE_LABELS = \{([^}]+)\};/.exec(fileOpen)?.[1] ?? "";
  for (const moduleName of ["DOC", "HWP", "SHEET", "SLIDE", "BASE", "BOARD", "PDF"]) {
    assert.match(labels, new RegExp(`\\b${moduleName}:`), `MODULE_LABELS is missing ${moduleName}`);
  }
  assert.ok(fileOpen.includes('setFeedback("파일 열기 실패: " + message)'));
  assert.ok(fileOpen.includes('응답을 처리하지 못했습니다. 다시 시도해 주세요.'));
  const tools = read("crates/consorsoffice-app/ui/workspace-tools.js");
  assert.ok(tools.includes('"문서 저장 실패 (" + dstExt.toUpperCase() + "): " + failure'));
  assert.ok(tools.includes('"문서 저장 취소 (" + dstExt.toUpperCase() + "): 저장 위치를 선택하지 않았습니다"'));
  assert.ok(tools.includes('"문서 저장 실패 (" + label + "): "'));
  const hwp = read("crates/consorsoffice-app/ui/hwp-session.js");
  assert.ok(hwp.includes(': "문서 저장 실패 (" + tag + "): " + error'));
  assert.ok(hwp.includes('"문서 저장 취소 (" + tag + "): "'));
  assert.ok(hwp.includes('feedback("파일 열기 실패: " + name + " — " + message)'));
  const exportDialog = read("crates/consorsoffice-app/ui/export-dialog.js");
  assert.ok(exportDialog.includes('setStatusFeedback("내보내기 실패 (" + ext.toUpperCase() + "): " + msg)'));
  assert.ok(exportDialog.includes('setStatusFeedback("내보내기 취소 (" + ext.toUpperCase() + "): 저장 위치를 선택하지 않았습니다")'));
  assert.ok(read("crates/consorsoffice-app/ui/base-board-host.js").includes("파일의 모델을 읽을 수 없습니다."));
  assert.ok(read("crates/consorsoffice-app/ui/base-import.js").includes("가져올 데이터가 비어 있습니다."));
  assert.ok(read("crates/consorsoffice-app/ui/pdf-edit.js").includes("원본 PDF 편집 불가: "));
});

test("error contract: documentation, registrations and cited paths/decisions exist", () => {
  const doc = read("docs/error-handling.md");
  assert.ok(doc.startsWith("# 오류 처리 계약"));
  assert.match(read("docs/DEVELOPMENT.md"), /\[error-handling\.md\]\(error-handling\.md\)/);
  assert.ok(read("scripts/check-repo-hygiene.mjs").includes('"docs/error-handling.md"'));
  assert.ok(read("scripts/node-test-weights.json").includes('"test-error-handling-contract.mjs": 1'));
  assert.ok(read("scripts/ci-select-scope.mjs").includes('"test-error-handling-contract.mjs"'));
  for (const heading of [
    "## 1. 오류 분류와 표면",
    "## 2. 사용자 노출 문구와 내부 오류 분리",
    "## 3. 패닉·예외 경계",
    "## 4. 실패 시 데이터 보존과 롤백",
    "## 5. 재시도 정책",
    "## 6. 모듈별 정합",
    "## 7. 설정·문서 상호 참조",
    "## 8. 계약 시험",
  ]) {
    assert.ok(doc.includes(heading), `docs/error-handling.md is missing ${heading}`);
  }
  const policy = read("docs/policy-decisions.md");
  const headings = new Set([...policy.matchAll(/^## PD-(\d+)(?:[.:\s—:-]|$)/gm)].map((m) => Number(m[1])));
  const refs = [...new Set([...doc.matchAll(/\bPD-(\d{3})\b/g)].map((m) => Number(m[1])))];
  assert.ok(refs.length >= 15);
  for (const ref of refs) {
    assert.ok(headings.has(ref), `docs/error-handling.md cites missing PD-${String(ref).padStart(3, "0")}`);
  }
  const cited = new Set();
  for (const match of doc.matchAll(/`((?:crates|apps|scripts|config|docs|vendor)\/[^`\s]+)`/g)) {
    let token = match[1].split("#")[0].replace(/::[A-Za-z0-9_:]+$/, "");
    if (token.includes("*") || token.includes("{")) continue;
    cited.add(token);
  }
  assert.ok(cited.size >= 20, "docs/error-handling.md should cite the contract source files");
  for (const rel of [...cited].sort(compareCodeUnits)) {
    assert.ok(exists(rel), `docs/error-handling.md cites missing path ${rel}`);
  }
  assert.ok(doc.includes("scripts/test-error-handling-contract.mjs"));
});

test("error contract: formats, app, desktop, WebUI and HWP studio never leak Rust debug, crate names, IPC keys, window.alert or English throws", () => {
  const formatFiles = walk("crates/consorsoffice-formats/src", (rel, name) => name.endsWith(".rs") && !isRustTest(rel, name));
  assert.ok(formatFiles.length > 30);
  for (const rel of formatFiles.sort(compareCodeUnits)) {
    const code = production(read(rel));
    for (const match of code.matchAll(/ConsorsOfficeError::\w+\([^;]*?\{[a-z_]*:\?\}/g)) {
      if (rel.endsWith("paint_ir/validate.rs") || rel.endsWith("object_props.rs") || rel.endsWith("oss_backend/edit.rs")) continue;
      assert.fail(`${rel} leaks Rust Debug error into ConsorsOfficeError: ${match[0].slice(0, 120)}`);
    }
    for (const banned of ["(rust_xlsxwriter)", "OSS 리더", "Unrecognized format:"]) {
      assert.equal(code.includes(banned), false, `${rel} leaks internal token "${banned}"`);
    }
    assert.doesNotMatch(code, /"[^"]*rust_xlsxwriter[^"]*"/, `${rel} leaks rust_xlsxwriter in string literal`);
  }

  for (const [rel, banned] of [
    ["crates/consorsoffice-app/src/sheet_session_json.rs", "OSS 결과 직렬화 실패"],
    ["crates/consorsoffice-app/src/sheet_session_json.rs", "OSS 감사 결과 직렬화 실패"],
    ["crates/consorsoffice-app/src/render_engine_ipc.rs", "LayoutLedger 직렬화 실패"],
    ["crates/consorsoffice-app/src/hwp_session.rs", "엔진 JSON 직렬화 오류"],
    ["crates/consorsoffice-app/src/hwp_session.rs", "cellPath 형식 오류"],
    ["crates/consorsoffice-app/src/hwp_session.rs", "noteRef 형식 오류"],
    ["crates/consorsoffice-app/src/hwp_session.rs", "headerFooter 형식 오류"],
    ["crates/consorsoffice-desktop/src/printer_options.rs", ".map_err(|err| err.to_string())"],
  ]) {
    const code = production(read(rel));
    assert.equal(code.includes(banned), false, `${rel} still exposes "${banned}"`);
  }

  const desktopMain = production(read("crates/consorsoffice-desktop/src/main.rs"));
  for (const args of callArguments(desktopMain, "IpcError::new(")) {
    for (const key of [
      "copilot_mcp_list_tools",
      "copilot_mcp_approval_set",
      "copilot_mcp_pool_status",
      "copilot_audit_verify",
      "copilot_audit_export",
      "copilot_audit_summary",
    ]) {
      assert.equal(args.includes(key), false, `desktop main.rs leaks IPC key "${key}" in IpcError::new`);
    }
  }

  const uiJsFiles = walk("crates/consorsoffice-app/ui", (rel, name) => name.endsWith(".js") && !rel.includes("/chunks/"));
  assert.ok(uiJsFiles.length > 20);
  for (const rel of uiJsFiles.sort(compareCodeUnits)) {
    const stripped = read(rel).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    assert.doesNotMatch(stripped, /\b(?:window\.)?alert\s*\(/, `${rel} calls window.alert()`);
    assert.equal(stripped.includes("백엔드"), false, `${rel} exposes forbidden term "백엔드"`);
  }

  const hwpTsFiles = walk("apps/hwp-studio/src", (rel, name) => name.endsWith(".ts") && !name.endsWith(".test.ts"));
  assert.ok(hwpTsFiles.length > 20);
  for (const rel of hwpTsFiles.sort(compareCodeUnits)) {
    const stripped = read(rel).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    assert.doesNotMatch(stripped, /\b(?:window\.)?alert\s*\(/, `${rel} calls window.alert()`);
  }
  const hwpCmdFiles = walk("apps/hwp-studio/src/command", (rel, name) => name.endsWith(".ts") && !name.endsWith(".test.ts"));
  for (const rel of hwpCmdFiles.sort(compareCodeUnits)) {
    const stripped = read(rel).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    for (const banned of [
      "print surface has no window",
      "convertParagraphChars not ok",
      "insertDateField not ok",
      "insertFileNameField not ok",
      "replaceText failed",
      "replaceTextInCell failed",
      "${label} not ok",
    ]) {
      assert.equal(stripped.includes(banned), false, `${rel} throws English error "${banned}"`);
    }
  }
});
