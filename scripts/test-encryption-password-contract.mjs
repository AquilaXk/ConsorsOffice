// 문서 암호화·열기/편집 비밀번호 계약: 입력 상한·제어 문자 거부가 UI·IPC·엔진·한글 편집기에
// 같은 경계로 있고, 구조화 저장의 savePassword가 소스 변환과 같은 경로를 타며, 암호 관련 문서와
// 시험 가중치가 실제 소스를 가리킨다(고아 없음).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

test("password bounds and control-character rejection stay symmetric across UI, IPC and the HWP editor", () => {
  const ui = read("crates/consorsoffice-app/ui/office-password.js");
  assert.match(ui, /const MAX_PASSWORD_BYTES = 1024;/);
  assert.match(ui, /const CONTROL_CHARACTERS = \/\[\\u0000-\\u001f\\u007f-\\u009f\]\/;/);
  assert.match(ui, /if \(!pw\) return "암호를 입력하세요\.";/);
  assert.match(ui, /if \(CONTROL_CHARACTERS\.test\(pw\)\) return "암호에 제어 문자를 포함할 수 없습니다\.";/);
  assert.match(ui, /if \(utf8Bytes\(pw\) > MAX_PASSWORD_BYTES\) return "암호 길이가 허용 한도를 초과했습니다\.";/);
  assert.match(ui, /if \(typeof pw === "string" && !passwordProblem\(pw\)\) \{\s+passwords\[key\] = pw;/);
  assert.equal(/else \{\s+delete passwords\[key\];/.test(ui), false, "invalid setForModule input never clears an existing password");

  const index = read("crates/consorsoffice-app/ui/index.html");
  assert.equal(index.includes("1024바이트까지 입력 가능합니다"), false, "the removed password guidance paragraph stays out");

  const ooxml = read("crates/consorsoffice-formats/src/ooxml_crypto.rs");
  assert.match(ooxml, /pub const MAX_PASSWORD_BYTES: usize = 1_024;/);
  assert.match(ooxml, /if password\.chars\(\)\.any\(char::is_control\)/);
  const pdfAlgo = read("crates/consorsoffice-formats/src/pdf_crypto/algo.rs");
  assert.match(pdfAlgo, /if password\.chars\(\)\.any\(char::is_control\)/);
  const convert = read("crates/consorsoffice-app/src/convert_password.rs");
  assert.match(convert, /if pw\.chars\(\)\.any\(char::is_control\)/);

  const hwpSave = read("apps/hwp-studio/src/embed/save-password.ts");
  assert.match(hwpSave, /export const PASSWORD_MIN_CHARS = 5;/);
  assert.match(hwpSave, /export const PASSWORD_MAX_CHARS = 44;/);
  assert.match(hwpSave, /if \(CONTROL_CHARACTERS\.test\(request\.next\)\) return CONTROL_CHARACTER_MESSAGE;/);
  assert.match(
    hwpSave,
    /if \(next\.length === 0 \|\| next\.length > PASSWORD_MAX_CHARS \|\| CONTROL_CHARACTERS\.test\(next\)\)\s*(?:return;|\{\s*next = null;\s*return;\s*\})/,
  );
  const hwpOpen = read("apps/hwp-studio/src/embed/password-open.ts");
  assert.match(hwpOpen, /if \(password\.length === 0\) \{\s+password = '';\s+retryMessage = '암호를 입력하세요\.';/);
  assert.match(hwpOpen, /retryMessage = '암호에 제어 문자를 포함할 수 없습니다\.';/);
  assert.match(read("docs/parity/hwp.md"), /새 암호는 5자 이상 44자까지/);
});

test("structured saves consume savePassword and HWP password commands have no orphan registrations", () => {
  const ipc = read("crates/consorsoffice-app/src/convert_ipc.rs");
  assert.match(ipc, /let save_pw = save_password\(&entries\)\?;/);
  assert.match(ipc, /let open_pw = open_password\(&entries\)\?;/);
  assert.match(ipc, /let open_pw_owned = save_pw\.or\(open_pw\)\.map\(ToString::to_string\);/);
  const convert = read("crates/consorsoffice-app/src/convert_password.rs");
  assert.match(convert, /pub\(crate\) fn save_password\(/);

  const main = read("apps/hwp-studio/src/main.ts");
  for (const line of [
    "registry.register(savePassword.command);",
    "registry.register(savePassword.clearCommand);",
    "registry.register(savePassword.changeCommand);",
  ]) {
    assert.ok(main.includes(line), `main registers ${line}`);
  }
  const save = read("apps/hwp-studio/src/embed/save-password.ts");
  for (const id of [
    "SET_DOCUMENT_PASSWORD_COMMAND_ID",
    "CLEAR_DOCUMENT_PASSWORD_COMMAND_ID",
    "CHANGE_DOCUMENT_PASSWORD_COMMAND_ID",
  ]) {
    assert.ok(save.includes(id), id);
  }
});

test("format docs describe HWP and PDF password support and all password evidence paths exist", () => {
  const formatSupport = read("docs/format-support.md");
  const hwpRow = formatSupport.split(/\r?\n/).find((line) => line.startsWith("| HWP 5.0 OLE2 |"));
  assert.ok(hwpRow, "HWP format row exists");
  assert.equal(hwpRow.includes("암호로 저장은 없습니다"), false, "HWP password save is implemented");
  for (const token of ["PD-100", "PD-120", "PD-396", "PD-461", "HWP5 EncryptVersion 4·HWPX ODF AES-256-CBC로 보호 저장", "열 때 입력한 암호는 편집기 세션 메모리에만"]) {
    assert.ok(hwpRow.includes(token), `HWP format row names ${token}`);
  }
  const pdfRow = formatSupport.split(/\r?\n/).find((line) => line.startsWith("| PDF ISO 32000 |"));
  assert.ok(pdfRow, "PDF format row exists");
  assert.equal(pdfRow.includes("암호화된 PDF는 편집을 거부합니다"), false, "supported encrypted PDFs open with a password");
  for (const token of ["PD-425", "PD-472", "AES-256", "pdf_edit_inspect.rs", "convert_password.rs", "office-password.js", "V<5", "V=4"]) {
    assert.ok(pdfRow.includes(token), `PDF format row names ${token}`);
  }

  const referenced = new Set();
  for (const app of ["doc", "sheet", "slide", "hwp", "pages"]) {
    const markdown = read(`docs/parity/${app}.md`);
    for (const line of markdown.split(/\r?\n/)) {
      if (!/암호|password|보안/.test(line) || !line.trim().startsWith("|")) continue;
      for (const match of line.matchAll(/(?:crates|apps|docs|scripts|vendor|fixtures)\/[A-Za-z0-9_./-]+\.(?:rs|js|ts|md|json)/g)) {
        referenced.add(match[0]);
      }
    }
  }
  assert.ok(referenced.size >= 10, "password parity rows name source files");
  for (const rel of referenced) {
    assert.ok(fs.existsSync(path.join(REPO, rel)), `password evidence points at a missing file: ${rel}`);
  }

  const weights = JSON.parse(read("scripts/node-test-weights.json"));
  const passwordTests = fs
    .readdirSync(path.join(REPO, "scripts"))
    .filter((name) => /^test-.*(?:password|encrypt|crypto|security-level|hwp-studio|hwp-batch-pd459|hwp-session|hwp-host|modal-doc-6-pd601|modal-slide-pdf-3-pd602).*\.mjs$/.test(name));
  assert.ok(passwordTests.length >= 8, "password tests are discovered");
  for (const name of passwordTests) {
    assert.ok(Number.isFinite(weights[name]) && weights[name] > 0, `password test weight exists for ${name}`);
  }
  for (const [name, weight] of Object.entries(weights)) {
    if (!/password|encrypt|crypto|security-level|hwp-studio|hwp-batch-pd459|modal-doc-6-pd601|modal-slide-pdf-3-pd602/.test(name)) continue;
    assert.ok(fs.existsSync(path.join(REPO, "scripts", name)), `orphan password-related test weight: ${name}`);
    assert.ok(Number.isFinite(weight) && weight > 0, `weight for ${name}`);
  }
});
