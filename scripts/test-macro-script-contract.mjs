import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI = path.join(REPO, "crates/consorsoffice-app/ui");
const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");
const slice = (text, start, end) => {
  const at = text.indexOf(start);
  assert.ok(at >= 0, `missing ${start}`);
  const to = end ? text.indexOf(end, at) : -1;
  return text.slice(at, to < 0 ? undefined : to);
};
const pdHeadings = () => new Set([...read("docs/policy-decisions.md").matchAll(/^## PD-(\d+)/gm)].map((m) => `PD-${m[1]}`));

test("product menus and command tables expose no macro, VBA or script execution entry", () => {
  for (const file of [
    "crates/consorsoffice-app/ui/index.html",
    "apps/hwp-studio/index.html",
    "crates/consorsoffice-app/ui/ribbon-catalog.js",
    "crates/consorsoffice-app/ui/command-registry.js",
    "crates/consorsoffice-app/ui/native-menu-doc.js",
    "crates/consorsoffice-app/ui/native-menu-sheet.js",
    "crates/consorsoffice-app/ui/native-menu-slide.js",
    "crates/consorsoffice-app/ui/native-menu-hwp.js",
    "crates/consorsoffice-desktop/src/native_menu/items_doc.rs",
    "crates/consorsoffice-desktop/src/native_menu/items_sheet.rs",
    "crates/consorsoffice-desktop/src/native_menu/items_slide.rs",
    "crates/consorsoffice-desktop/src/native_menu/items_hwp.rs",
  ]) {
    const source = read(file);
    for (const match of source.matchAll(/(?:^|\n)\s*(?:sc!|sl!|sa!|sh!|hwp!)\(\s*"([^"]+)"\s*,\s*"([^"]+)"/g)) {
      assert.doesNotMatch(match[1], /macro|script|vba|automation/i, `${file}: command id ${match[1]}`);
      assert.doesNotMatch(match[2], /매크로|스크립트|자동화|VBA/i, `${file}: label ${match[2]}`);
    }
  }
  for (const file of ["crates/consorsoffice-app/ui/index.html", "apps/hwp-studio/index.html"]) {
    const html = read(file);
    assert.doesNotMatch(html, /data-(?:cmd|studio-cmd|studio-menu-cmd|sheet-act|slide-act|base-act|ribbon-cmd|eo-command|eo-ribbon-menu|sheet-numfmt|sheet-paste|sheet-look|sheet-cf|export-format)=["'][^"']*(?:매크로|스크립트|자동화|VBA|\b(?:macro|script|vba|automation)\b)[^"']*["']/i, file);
    assert.doesNotMatch(html, />[^<]*(?:매크로|스크립트|자동화|VBA)[^<]*</i, file);
  }
  const policies = read("docs/policy-decisions.md");
  const headings = pdHeadings();
  assert.ok(headings.has("PD-393"));
  assert.match(policies, /제외: 매크로·VBA/);
  for (const file of ["docs/parity/doc.md", "docs/parity/sheet.md", "docs/parity/slide.md", "docs/parity/hwp.md"]) {
    const rows = read(file).split("\n").filter((line) => line.startsWith("|") && line.includes("매크로"));
    assert.ok(rows.length >= 1, `${file}: macro row`);
    for (const row of rows) {
      assert.doesNotMatch(row, /\|\s*(?:같음|일부)\s*\|/, `${file}: macro row must stay out of scope: ${row}`);
      assert.match(row, /\|\s*(?:범위 밖|없음)\s*\|/, `${file}: ${row}`);
      for (const pd of row.matchAll(/PD-\d+/g)) assert.ok(headings.has(pd[0]), `${file}: missing ${pd[0]}`);
    }
  }
  const parity = read("docs/office-parity.md");
  assert.match(parity, /\| 매크로 \| 매크로 보기·개발자 탭 \| 매크로·VBA 미지원\(PD-393\) \|/);
  assert.match(parity, /슬라이드 동작의 프로그램 실행·매크로 실행/);
  const functions = read("docs/sheet-function-parity.md");
  assert.match(functions, /`CALL` \| - \| 외부 라이브러리 호출\. 대상 아님\. 이름은 알고 `#BLOCKED!`/);
  assert.match(functions, /`REGISTER\.ID` \| - \| 위와 같다\. 이름은 알고 `#BLOCKED!`/);
  assert.match(functions, /`IMAGE`·`CALL`·`REGISTER\.ID`: 보안 설정·XLM 매크로 차단으로 `#BLOCKED!`를 돌려준다/);
});

test("slide actions accept only slide jumps and reject program, macro and external actions", () => {
  const action = read("crates/consorsoffice-formats/src/rich_slide_ext/action.rs");
  assert.match(action, /pub enum SlideJump\s*\{[\s\S]*?Next,[\s\S]*?Previous,[\s\S]*?First,[\s\S]*?Last,[\s\S]*?Slide\(u16\),\s*\}/);
  assert.doesNotMatch(slice(action, "pub enum SlideJump", "impl SlideJump"), /Program|Macro|Script|Sound|Verb/);
  const pptx = read("crates/consorsoffice-formats/src/slide_engine/pptx/action.rs");
  assert.match(pptx, /const SHOW_JUMP: &str = "ppaction:\/\/hlinkshowjump\?jump="/);
  assert.match(pptx, /const SLIDE_JUMP: &str = "ppaction:\/\/hlinksldjump"/);
  assert.match(pptx, /Some\("nextslide"\) => Some\(SlideJump::Next\)/);
  assert.match(pptx, /Some\("previousslide"\) => Some\(SlideJump::Previous\)/);
  assert.match(pptx, /Some\("firstslide"\) => Some\(SlideJump::First\)/);
  assert.match(pptx, /Some\("lastslide"\) => Some\(SlideJump::Last\)/);
  assert.match(pptx, /Some\(_\) => None,/);
  assert.doesNotMatch(slice(pptx, "pub(crate) fn jump_of", "}\n"), /program|macro|javascript|file:/i);
  const odp = read("crates/consorsoffice-formats/src/slide_engine/odp/rich_extras.rs");
  const listeners = slice(odp, "pub(crate) fn read_action_listeners", "pub(crate) fn resolve_odp_actions");
  for (const allowed of ['"next-page"', '"previous-page"', '"first-page"', '"last-page"', '"show"']) assert.ok(listeners.includes(allowed), allowed);
  assert.ok(listeners.includes("h.strip_prefix('#')"));
  assert.doesNotMatch(listeners, /"execute"|"sound"|"verb"|"program"|"macro"/);

  const env = {};
  loadUiModule(path.join(UI, "slide-fx.js"), env);
  loadUiModule(path.join(UI, "slide-actions.js"), env);
  const fx = env.__CONSORSOFFICE_SLIDE_FX__;
  const actions = env.__CONSORSOFFICE_SLIDE_ACTIONS__;
  for (const wire of ["next", "previous", "first", "last", "slide:1", "slide:2000"]) {
    assert.equal(fx.normalize({ actionClick: wire }, "textbox").actionClick, wire);
  }
  for (const hostile of ["program", "ppaction://program?name=Run", "macro", "macro?name=Run", "execute", "verb", "sound", "javascript:alert(1)", "file:///etc/passwd", "https://example.test/"]) {
    assert.equal(fx.normalize({ actionClick: hostile, actionHover: hostile }, "shape").actionClick, undefined, hostile);
    assert.equal(fx.normalize({ actionClick: hostile, actionHover: hostile }, "shape").actionHover, undefined, hostile);
  }
  assert.equal(actions.jumpTarget("macro", 0, 3), -1);
});

test("sheet macro hooks are blocked and non-worksheet XLSX sheets are skipped", () => {
  const unavailable = read("crates/consorsoffice-sheet/src/functions_unavailable.rs");
  assert.match(unavailable, /"IMAGE" => \([\s\S]*?FormulaError::Blocked/);
  assert.match(unavailable, /"CALL" => \(!args\.is_empty\(\) && req\(args, 0\), FormulaError::Blocked\)/);
  assert.match(unavailable, /"REGISTER\.ID" => \([\s\S]*?FormulaError::Blocked/);
  const boundsheet = read("crates/consorsoffice-formats/src/xls_boundsheet.rs");
  assert.match(boundsheet, /pub\(crate\) fn is_worksheet\(payload: &\[u8\]\) -> bool \{\s*payload\.len\(\) >= 8 && payload\[5\] == 0x00\s*\}/);
  const office = read("crates/consorsoffice-formats/src/office_codecs.rs");
  const check = slice(office, "fn xlsx_relationship_is_worksheet", "fn read_xlsx_sheet_specs");
  assert.match(check, /\/worksheet/);
  for (const dir of ["/macrosheets/", "/chartsheets/", "/dialogsheets/", "/intlmacrosheets/"]) assert.ok(check.includes(`"${dir}"`), dir);
  const specs = slice(office, "fn read_xlsx_sheet_specs", "fn apply_xlsx_workbook_meta");
  assert.match(specs, /xlsx_relationship_is_worksheet\(target, kind\.as_deref\(\)\)/);
  assert.match(specs, /all_sheet_names/);
  assert.match(office, /names\.retain\([\s\S]*?loaded\.contains\(scope\)/);
  const names = read("crates/consorsoffice-formats/src/xlsx_names.rs");
  assert.match(names, /\["function", "vbProcedure", "xlm"\]/);
  const stateTests = read("crates/consorsoffice-formats/tests/format_sheet/xls_sheet_state.rs");
  assert.match(stateTests, /fn xlsx_skips_macro_chart_and_dialog_sheets_and_keeps_worksheet_name_scopes\(\)/);
});

test("PDF document scripts are stripped and reported on incremental and rewritten saves", () => {
  const sanitize = read("crates/consorsoffice-desktop/src/pdf_edit_incremental_sanitize.rs");
  assert.match(sanitize, /const MSG_STRIPPED_SCRIPT: &str = "문서 스크립트는 보안을 위해 저장하지 않았습니다\.";/);
  assert.match(sanitize, /has_non_null\(&names, b"JavaScript"\)/);
  assert.match(sanitize, /has_non_null\(&acro, b"XFA"\)/);
  assert.match(sanitize, /has_non_null\(catalog, b"OpenAction"\)/);
  assert.match(sanitize, /has_non_null\(catalog, b"AA"\)/);
  assert.match(sanitize, /names_val\.remove\(b"JavaScript"\)/);
  const actions = read("crates/consorsoffice-desktop/src/pdf_edit_incremental_actions.rs");
  assert.match(actions, /Some\(b"JavaScript"\) => ActionInspect::Unsafe \{ has_js: true \}/);
  assert.match(actions, /_ => ActionInspect::Unsafe/);
  const preserve = read("crates/consorsoffice-desktop/src/pdf_edit_preserve.rs");
  const nav = slice(preserve, "pub fn resolve_nav_target", "pub type OrientedQuad");
  assert.match(nav, /"GoTo"/);
  assert.match(nav, /"URI"/);
  assert.match(nav, /_ => None,/);
  const carry = read("crates/consorsoffice-desktop/src/pdf_edit_carry.rs");
  const note = slice(carry, "fn note_catalog", "/// The sentence for the form fields");
  for (const token of ['b"JavaScript"', 'b"XFA"', 'b"OpenAction"', 'b"AA"']) assert.ok(note.includes(token), token);
  assert.match(note, /"문서 스크립트는 보안을 위해 저장하지 않았습니다\."/);
  assert.match(read("crates/consorsoffice-desktop/src/pdf_edit_carry_tests.rs"), /fn open_action_and_xfa_alone_are_reported_as_scripts\(\)/);
  const support = read("docs/format-support.md").split("\n").find((line) => line.startsWith("| PDF ISO 32000"));
  assert.match(support, /문서 스크립트/);
  assert.match(support, /작업 마감 60초/);
});

test("HWP and Pages equation scripts have Fail-Closed size and depth limits", () => {
  const eqedit = read("crates/consorsoffice-formats/src/hwp_engine/eqedit.rs");
  assert.match(eqedit, /pub const MAX_EQEDIT_DEPTH: usize = 64;/);
  assert.match(eqedit, /if data\.len\(\) < 6 \{\s*return Err\(ConsorsOfficeError::CorruptedContainer/);
  assert.match(eqedit, /if 6 \+ byte_len > data\.len\(\) \{\s*return Err\(ConsorsOfficeError::CorruptedContainer/);
  assert.match(eqedit, /if depth > MAX_EQEDIT_DEPTH \{\s*return Err\(ConsorsOfficeError::ResourceBudgetExceeded/);
  assert.match(eqedit, /"EqEdit 수식에 짝이 맞지 않는 닫는 중괄호 '}'가 포함되어 있습니다\."/);
  assert.match(read("crates/consorsoffice-formats/src/hwp_engine/hwpx_unpack.rs"), /const MAX_EQUATION_BYTES: usize = 64 \* 1024;/);
  const reader = read("crates/consorsoffice-formats/src/hwp_engine/hwpx_rich/objects.rs");
  assert.match(reader, /pub\(super\) const MAX_EQUATION_BYTES: usize = 64 \* 1024;/);
  assert.match(reader, /script\.len\(\)\.saturating_add\(t\.len\(\)\) > MAX_EQUATION_BYTES/);
  const pages = read("crates/consorsoffice-formats/src/pages_engine/read_media.rs");
  assert.match(pages, /if len > MAX_EQUATION_BYTES/);
  const support = read("docs/format-support.md").split("\n").find((line) => line.startsWith("| HWPX KS X 6101"));
  assert.match(support, /수식 스크립트 64 KiB·중첩 64단계/);
});

test("DOC, SHEET and SLIDE equation input stays bounded behind a sandboxed frame", () => {
  const env = { setTimeout, clearTimeout };
  loadUiModule(path.join(UI, "doc-math-edit.js"), env);
  const edit = env.__CONSORSOFFICE_DOC_MATH_EDIT__;
  for (const good of ["x^2 + y^2", "a + b^2", "\\sqrt[3]{x} + \\alpha", "\\frac{x^2}{2}"]) {
    assert.ok(edit.simpleLatexToMathMl(good), good);
  }
  assert.equal(edit.simpleLatexToMathMl(""), null);
  assert.equal(edit.simpleLatexToMathMl("   "), null);
  assert.equal(edit.simpleLatexToMathMl("x".repeat(1025)), null);
  assert.equal(edit.simpleLatexToMathMl("{".repeat(30) + "x" + "}".repeat(30)), null);
  for (const bad of ["{x + 1", "x + 1}", "\\frac{a}{b", "\\frac{x}", "\\sqrt[3{x}", "x^"]) {
    assert.equal(edit.simpleLatexToMathMl(bad), null, bad);
  }

  const convertEnv = {};
  loadUiModule(path.join(UI, "doc-math-convert.js"), convertEnv);
  const convert = convertEnv.__CONSORSOFFICE_DOC_MATH_CONVERT__;
  assert.ok(convert.mathmlToOmml("<mi>x</mi>"));
  for (const bad of ["", "x", "<mrow><mi>x</mi>", "</mi>", "<mrow></mrow>", "<mi>" + "x".repeat(40000) + "</mi>", "x".repeat(300000)]) {
    assert.equal(convert.mathmlToOmml(bad), null, bad.slice(0, 24));
  }
  assert.equal(convert.withinBounds("<m:oMath>" + "<m:r/>".repeat(2001) + "</m:oMath>"), false);
  assert.equal(convert.withinBounds("<m:oMath>".repeat(25) + "</m:oMath>".repeat(25)), false);

  const math = read("crates/consorsoffice-app/ui/doc-math-edit.js");
  assert.match(math, /const FRAME_SANDBOX = "allow-scripts";/);
  assert.doesNotMatch(math, /["']allow-same-origin["']/);
  assert.match(math, /const MAX_CHARS = 262144;/);
  assert.match(math, /const CONNECT_TIMEOUT_MS = 20000;/);
  assert.match(math, /const ASK_TIMEOUT_MS = 5000;/);
  assert.match(math, /const ok = typeof data\.latex === "string" && typeof data\.mathml === "string" && data\.latex\.length <= MAX_CHARS && data\.mathml\.length <= MAX_CHARS;/);
  assert.match(math, /if \(!answered\.latex\.trim\(\)\) return kit\.note\(stId, MSG_EMPTY\);/);
  assert.match(math, /if \(!made\) return kit\.note\(stId, MSG_REFUSED\);/);
  const field = read("crates/consorsoffice-app/ui/math-editor.js");
  assert.match(field, /const MAX_CHARS = 262144;/);
  assert.match(field, /if \(connected \|\| ev\.source !== host\.parent \|\| ev\.origin !== parentOrigin\) return;/);
  assert.match(field, /if \(data\?\.type !== "eo-math-connect" \|\| data\.version !== 1 \|\| ev\.ports\.length !== 1\) return;/);
  assert.match(field, /const text = \(value\) => \(typeof value === "string" && value\.length <= MAX_CHARS \? value : null\);/);
  assert.match(field, /if \(mathml === null\) return port\.postMessage\(\{ type: "error", id, message: "too long" \}\);/);
  const docRow = read("docs/parity/doc.md").split("\n").find((line) => line.includes("| 삽입 ▸ 기호 | 수식 |"));
  assert.match(docRow, /ui\/doc-math-edit\.js, ui\/math-editor\.js/);
  assert.match(docRow, /샌드박스 입력 필드/);
});

test("HWP automation surface keeps the opaque frame, command whitelist and request deadlines", () => {
  const host = read("crates/consorsoffice-app/ui/hwp-host.js");
  assert.match(host, /const FRAME_SANDBOX = "allow-scripts allow-modals";/);
  assert.doesNotMatch(host, /["']allow-same-origin["']/);
  assert.match(host, /const SHORT_TIMEOUT_MS = 15000;/);
  assert.match(host, /const LONG_TIMEOUT_MS = 60000;/);
  assert.match(host, /const CONNECT_TIMEOUT_MS = 60000;/);
  assert.match(host, /const PROBE_TIMEOUT_MS = 20000;/);
  assert.match(host, /pending\.delete\(id\);\s*reject\(new Error\("HWP 편집기 응답 시간 초과 \(" \+ method \+ "\)"\)\);/);
  const env = {};
  loadUiModule(path.join(UI, "hwp-host.js"), env);
  const constants = env.__CONSORSOFFICE_HWP_HOST_CONSTANTS__;
  assert.equal(constants.FRAME_SANDBOX, "allow-scripts allow-modals");
  assert.equal(constants.FRAME_ALLOW, "clipboard-write");
  for (const command of constants.SHELL_COMMANDS) assert.doesNotMatch(command, /macro|script|vba|automation/i);
  assert.equal(constants.sanitizeShellCommand({ command: "save" }).command, "save");
  for (const hostile of [{ command: "macro" }, { command: "script" }, { command: "eval" }, { command: "recent", id: "../../etc" }, { command: "save-as", format: "exe" }, null, "save"]) {
    assert.equal(constants.sanitizeShellCommand(hostile), null, JSON.stringify(hostile));
  }
  const router = read("apps/hwp-studio/src/embed/rpc-router.ts");
  assert.match(router, /function asId\(value: unknown\): string \{\s*if \(typeof value !== 'string' \|\| value\.length === 0\) \{\s*throw new Error\('id must be a non-empty string'\);\s*\}\s*return value;\s*\}/);
  assert.match(router, /case 'automation\.execute': return handlers\.automationExecute\([\s\S]*?\{ allowDialog: params\.allowDialog === true \},/);
  assert.match(router, /default: throw new Error\(`Unknown method: \$\{method\}`\);/);
  assert.match(read("apps/hwp-studio/src/embed/protocol.ts"), /'automation-v1'/);
  const protocol = read("apps/hwp-studio/src/embed/protocol.ts");
  assert.doesNotMatch(protocol, /'plugin-loader-v1'|'hwpctrl-v1'/);
  const main = read("apps/hwp-studio/src/main.ts");
  assert.match(main, /const automation = new AutomationHost\(/);
  assert.match(main, /async automationExecute\(id, params, options\) \{\s*await initPromise;[\s\S]*?return runEditCommand\(/);
});

test("document settings and policy cross references resolve", () => {
  const headings = pdHeadings();
  for (const pd of ["PD-170", "PD-247", "PD-318", "PD-393", "PD-405", "PD-455", "PD-474"]) assert.ok(headings.has(pd), pd);
  const overrides = JSON.parse(read("config/rhwp-studio-overrides.json"));
  const protocol = overrides.overrides.find((entry) => entry.id === "embed/protocol");
  assert.ok(protocol, "embed protocol override is listed");
  assert.match(protocol.reason, /plugin-loader-v1/);
  assert.match(protocol.reason, /hwpctrl-v1/);
  assert.match(protocol.reason, /Save-password-v1|save-password-v1/);
  assert.ok(overrides.overrides.some((entry) => entry.id === "core/pdf-open"));
  assert.ok(overrides.overrides.some((entry) => entry.id === "embed/rpc-router"));
  const capabilities = JSON.parse(read("crates/consorsoffice-desktop/capabilities/main-window.json"));
  assert.match(capabilities.description, /embedded editor frame is granted nothing/);
  for (const permission of capabilities.permissions) {
    assert.doesNotMatch(permission, /^(?:shell|process|fs|http|dialog):|execute|spawn|macro|script/i, permission);
  }
  const architecture = read("docs/architecture.md");
  assert.ok(architecture.includes('`sandbox="allow-scripts allow-modals"` iframe(`allow-same-origin` 없음, 불투명 출처)'));
  assert.ok(architecture.includes("수식 입력 페이지(`math-editor.html`, 격리 iframe)만"));
  assert.ok(architecture.includes("`style-src 'unsafe-inline'`"));
  assert.match(architecture, /PDF 편집 워커 격리/);
  assert.match(architecture, /스크립트 격리 \(`SheetEngine`\)/);
  for (const rel of ["crates/consorsoffice-app/ui/doc-math-edit.js", "crates/consorsoffice-app/ui/math-editor.js", "crates/consorsoffice-app/ui/frame-probe.js"]) {
    assert.ok(fs.existsSync(path.join(REPO, rel)), rel);
  }
});

test("no orphan top-level WebUI script asset or unweighted node test is left behind", () => {
  const uiScripts = fs.readdirSync(UI).filter((name) => name.endsWith(".js")).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const loaded = new Set();
  for (const page of ["index.html", "math-editor.html", "frame-probe.html"]) {
    for (const match of read(`crates/consorsoffice-app/ui/${page}`).matchAll(/<script[^>]+src="\.\/([^"]+\.js)"/g)) loaded.add(match[1]);
  }
  const chunkManifest = JSON.parse(read("crates/consorsoffice-app/ui/chunks/manifest.json"));
  const baseBoardHost = read("crates/consorsoffice-app/ui/base-board-host.js");
  for (const chunk of chunkManifest.chunks || []) {
    const chunkLoaded = loaded.has(chunk.output) || (chunk.lazy && baseBoardHost.includes(`./${chunk.output}`));
    assert.ok(chunkLoaded, `chunk ${chunk.output} is loaded eagerly or registered as a lazy chunk`);
    for (const srcName of chunk.files || []) loaded.add(srcName);
  }
  assert.deepEqual(uiScripts.filter((name) => !loaded.has(name)), [], "every top-level ui script is loaded by a page or chunk");
  const weights = JSON.parse(read("scripts/node-test-weights.json"));
  const testFiles = fs.readdirSync(path.join(REPO, "scripts")).filter((name) => /^test-.*\.mjs$/.test(name)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  assert.deepEqual(testFiles.filter((name) => !Object.hasOwn(weights, name)), [], "every node test has a weight");
  assert.ok(Object.hasOwn(weights, "test-macro-script-contract.mjs"));
  assert.match(read("scripts/ci-select-scope.mjs"), /"test-macro-script-contract\.mjs"/);
});
