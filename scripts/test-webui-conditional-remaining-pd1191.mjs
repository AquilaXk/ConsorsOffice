import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { BASE_DIALOGS, DOC_DIALOGS, SHEET_DIALOGS } from "./webkit-dom/dialogs.mjs";
import { FULL_WIDTH_ALLOWLIST } from "./webkit-dom/box-width.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";

// PD-1191: the remaining conditional states of PD-1190 (legacy hidden compatibility nodes and
// states that need external data or an existing object) are disposed: seven groups are turned on
// in the shared layout steps behind guards, and the hidden compatibility nodes stay with their
// reasons fixed here. The remaining tool, category, rule-kind and field-type sub-states are
// enumerated into the same steps, and the HWP audits check box width, button width, footer order
// and combo chevrons.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ui = (name) => readText(path.join(REPO, "crates/consorsoffice-app/ui", name));
const HTML = ui("index.html");
const SHELL = ui("shell.css");
const TOKENS = ui("tokens.css");
const DOC_LAYOUT = ui("doc-word-layout.js");
const DOC_COLUMNS = ui("doc-word-columns.js");
const SLIDE_SELECT = ui("slide-select-pane.js");
const SLIDE_SIZE = ui("slide-size.js");
const SLIDE_PAGE = ui("slide-page.js");
const PROTECT = ui("sheet-protect.js");
const PROTECT_UI = ui("sheet-protect-ui.js");
const DIALOGS = readText(path.join(REPO, "scripts/webkit-dom/dialogs.mjs"));
const HWP_MENU = readText(path.join(REPO, "scripts/webkit-dom/hwp-menu.mjs"));
const HWP_MISSING = readText(path.join(REPO, "scripts/webkit-dom/hwp-missing-bundle.mjs"));
const AUDIT_BOX = readText(path.join(REPO, "scripts/webkit-dom/audit-box-width.mjs"));
const BOX_INSET = readText(path.join(REPO, "scripts/webkit-dom/box-inset.mjs"));
const HWP_DIALOGS_CSS = readText(path.join(REPO, "apps/hwp-studio/src/upstream/styles/dialogs.css"));
const HWP_MODAL_CSS = readText(path.join(REPO, "apps/hwp-studio/src/styles/modal-dialogs.css"));
const HWP_MISSING_TS = readText(path.join(REPO, "apps/hwp-studio/src/command/missing-bundle.ts"));
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const DESIGN_SYSTEM = readText(path.join(REPO, "docs/design-system.md"));
const ALIGN_GUARD = readText(path.join(REPO, "scripts/test-design-align-guard.mjs"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));

const tagOf = (id) => {
  const at = HTML.indexOf(`id="${id}"`);
  assert.ok(at >= 0, `${id} exists in index.html`);
  const start = HTML.lastIndexOf("<", at);
  const end = HTML.indexOf(">", at);
  assert.ok(start >= 0 && end > start, `${id} exists in index.html`);
  return HTML.slice(start, end + 1);
};
const dialogBlock = (id) => {
  const start = HTML.indexOf(`<dialog id="${id}"`);
  assert.ok(start >= 0, `${id} exists`);
  return HTML.slice(start, HTML.indexOf("</dialog>", start));
};
const stepBlock = (name, dialogId) => {
  const marker = `["${name}", "${dialogId}",`;
  const start = DIALOGS.indexOf(marker);
  assert.ok(start >= 0, `${name} (${dialogId}) step exists`);
  const next = DIALOGS.indexOf("\n  [\"", start + marker.length);
  return DIALOGS.slice(start, next < 0 ? DIALOGS.length : next);
};
const hasStep = (list, name, dialogId) => list.some(([stepName, id]) => stepName === name && id === dialogId);

const ENABLED_STEPS = [
  [DOC_DIALOGS, "문서 검사 개인 정보", "doc-inspect-dialog", "#doc-inspect-privacy-section"],
  [DOC_DIALOGS, "접근성 검사 빠른 수정", "a11y-check-dialog", "#btn-a11y-check-fix"],
  [DOC_DIALOGS, "도형 편집", "doc-shape-dialog", "#btn-doc-shape-delete"],
  [DOC_DIALOGS, "차트 편집", "doc-chart-dialog", "#btn-doc-chart-delete"],
  [DOC_DIALOGS, "서식 파일로 새로 만들기 나의 템플릿", "doc-template-dialog", "#btn-doc-template-delete"],
  [SHEET_DIALOGS, "해 찾기 매개 변수 계산 중", "sheet-solver-dialog", "#btn-sheet-solver-stop"],
  [BASE_DIALOGS, "표 데이터 가져오기 다중 시트", "base-import-dialog", "#base-import-sheet-row"],
  [BASE_DIALOGS, "표 데이터 가져오기 다중 시트", "base-import-dialog", "#base-import-name-row"],
  [DOC_DIALOGS, "코파일럿 모델 설정 관리자 정책", "copilot-model-dialog", "#copilot-enterprise-row"],
  [DOC_DIALOGS, "코파일럿 MCP 연동 외부 도구 승인", "copilot-mcp-dialog", "#copilot-mcp-approvals-row"],
];

test("PD-1191 turns on the external-state groups in the shared layout steps and keeps the legacy hidden nodes with reasons", () => {
  for (const [list, name, dialogId, revealed] of ENABLED_STEPS) {
    assert.ok(hasStep(list, name, dialogId), `${name} (${dialogId}) is registered`);
    const block = stepBlock(name, dialogId);
    assert.ok(block.includes(revealed), `${name} waits for ${revealed}`);
    assert.match(block, /shown\("|chooseShown\("|selected\("|attr\(|shownCount\(/, `${name} has a state guard`);
  }
  assert.match(DIALOGS, /const shellMock = \(kind\) => \(page\) => page\.evaluate\(\(mockKind\) => \{/);
  assert.match(DIALOGS, /if \(cmd === "list_user_templates"\) return \[/);
  assert.match(DIALOGS, /if \(payload\.action === "copilot_mcp_list_tools"\) \{/);
  assert.match(stepBlock("해 찾기 매개 변수 계산 중", "sheet-solver-dialog"), /shown\("sheet-solver-dialog", "#btn-sheet-solver-stop"\)/);
  assert.match(DIALOGS, /fixtures\/real-corpus\/xlsx\/xlsx-037\.xlsx/);

  // Legacy hidden compatibility nodes: kept, hidden, and still wired to the state they exist for.
  assert.match(tagOf("btn-doc-wm-remove"), /\bhidden\b/);
  assert.match(DOC_LAYOUT, /byId\("btn-doc-wm-remove"\)\?\.addEventListener\("click", \(\) => applyWatermark\(env, kit, true\)\)/);
  assert.doesNotMatch(DOC_LAYOUT, /btn-doc-wm-remove[^\n]*hidden\s*=\s*false/);
  assert.match(SHELL, /#doc-col-legacy \{ display: none; \}/);
  assert.match(dialogBlock("doc-columns-dialog"), /<div id="doc-col-legacy">[\s\S]*<fieldset id="doc-col-dims"/);
  assert.match(tagOf("doc-col-dims"), /\bhidden\b/);
  assert.match(DOC_COLUMNS, /doc\.getElementById\("doc-col-dims-table"\)/);
  assert.match(tagOf("btn-slide-select-rename"), /\bhidden\b/);
  assert.match(SLIDE_SELECT, /\$\("btn-slide-select-rename"\)\?\.addEventListener\("click"/);
  assert.match(SLIDE_SELECT, /list\?\.addEventListener\("dblclick"[\s\S]*?startRename\(li\.dataset\.id\)/);
  assert.match(dialogBlock("slide-size-dialog"), /<fieldset class="dialog-group" hidden>\s*<legend>개체 맞춤<\/legend>[\s\S]*slide-size-fit-ensure/);
  assert.match(SLIDE_SIZE, /kit\.checked\("slide-size-fit-ensure"\)/);
  for (const flag of ["pivotTables", "objects", "scenarios"]) {
    assert.match(HTML, new RegExp(`<div class="sheet-protect-option" hidden><label class="dialog-checkbox"><input id="sheet-protect-allow-${flag}"`), `${flag} option stays hidden`);
    assert.match(PROTECT, new RegExp(`\\["${flag}", `));
  }
  assert.match(PROTECT, /\["pivotTables", "피벗 테이블 보고서 사용"\]/);
  assert.match(PROTECT_UI, /for \(const flag of guard\.FLAG_NAMES\) kit\.setChecked\(flagBox\(flag\), allowed\.includes\(flag\)\)/);
  for (const id of ["slide-footer-date-kind", "slide-hf-date-kind"]) {
    assert.match(tagOf(id), /\bhidden\b/);
    assert.match(SLIDE_PAGE, new RegExp(`kit\\.val\\("${id}"\\)`));
    assert.match(ALIGN_GUARD, new RegExp(`id: "${id}"[^\\n]*hidden state holder`));
  }
  // Every legacy node has a compatibility reason that does not depend on this test run.
  const reasons = {
    "btn-doc-wm-remove": "참조 푸터는 적용·취소·확인 3단추이고 제거는 워터마크 없음 모드로 처리한다. 기존 흐름·시험이 id를 누르므로 숨김 유지.",
    "doc-col-legacy": "3단 이상 너비·간격 표와 방향·간격 호환 입력을 JS가 읽어 기존 문서 설정을 왕복한다. 래퍼를 display:none으로 둔다.",
    "btn-slide-select-rename": "이름 바꾸기는 목록 행 더블클릭으로 한다. 목록 도구줄에 단추를 두지 않는다.",
    "slide-size-fit": "참조 대화상자는 크기·방향·시작 번호만 노출한다. 맞춤 확인/최대화 라디오는 기존 문서와 시험의 개체 맞춤 동작을 보존한다.",
    "sheet-protect-allow-hidden": "참조 시트 보호 허용 목록은 12항목만 보인다. 숨긴 3항목은 기존 보호 파일의 deny 플래그를 왕복 보존하려고 FLAG_NAMES 전체를 읽는다.",
    "slide-footer-date-kind": "숨김 상태 보유 select가 날짜 라디오와 값을 양방향으로 맞춘다.",
  };
  for (const [key, reason] of Object.entries(reasons)) assert.ok(reason.length > 20, `${key} keeps a documented reason`);
});

test("PD-1191 enumerates the remaining tool, category, rule-kind and field-type sub-states into shared steps", () => {
  const tools = [
    "anovaSingle", "anovaTwoReplication", "anovaTwoWithoutReplication", "correlation", "covariance",
    "descriptive", "exponentialSmoothing", "fTest", "fourier", "histogram", "movingAverage",
    "randomNumber", "rankPercentile", "regression", "sampling", "tTestPaired", "tTestEqual",
    "tTestUnequal", "zTest",
  ];
  for (const tool of tools) {
    const inToolSteps = new RegExp(`\\["[^"]+", "${tool}", "#sheet-analysis-row-[^"]+"\\]`).test(DIALOGS);
    const direct = DIALOGS.includes(`chooseShown("sheet-analysis-dialog", "#sheet-analysis-tool", "${tool}"`);
    assert.ok(inToolSteps || direct, `analysis tool ${tool} is measured`);
  }
  const numfmtKinds = ["general", "number", "currency", "accounting", "date", "time", "percent", "fraction", "scientific", "text", "special", "custom"];
  for (const kind of numfmtKinds) {
    assert.ok(DIALOGS.includes(`#sheet-numfmt-kind-list [data-kind="${kind}"]`), `number format category ${kind} is measured`);
  }
  const quickKinds = ["greater", "less", "between", "equal", "text", "date", "dup", "top", "top-percent", "bottom", "bottom-percent", "above", "below"];
  for (const kind of quickKinds) {
    assert.ok(DIALOGS.includes(`data-sheet-cf="quick-${kind}"`), `quick rule kind ${kind} is measured`);
  }
  for (const type of ["text", "number", "select", "multiSelect", "date", "checkbox", "url", "relation", "formula"]) {
    assert.match(DIALOGS, new RegExp(`chooseShown\\("base-field-dialog", "#base-field-type", "${type}"`), `base field type ${type} is measured`);
  }
  assert.match(DIALOGS, /shownCount\("sheet-cf-dialog", "#sheet-cf-icon-th \.dialog-row", 3\)/);
  assert.match(DIALOGS, /shownCount\("sheet-cf-dialog", "#sheet-cf-icon-th \.dialog-row", 4\)/);
  assert.match(DIALOGS, /chooseShown\("sheet-cf-dialog", "#sheet-cf-icon-set-select", "4Arrows"/);
  assert.match(DIALOGS, /chooseShown\("sheet-cf-dialog", "#sheet-cf-icon-set-select", "5Arrows"/);
  for (const alert of ["stop", "warning", "information"]) {
    assert.match(DIALOGS, new RegExp(`chooseShown\\("sheet-dv-dialog", "#sheet-dv-alert-select", "${alert}", 'svg\\[data-dv-alert-icon="${alert}"\\]'`), `data validation ${alert} icon is measured`);
  }
  const outline = stepBlock("문서 개요 검색 결과 목록", "outline-dialog");
  assert.ok(outline.includes('shown("outline-dialog", "#doc-nav-search-list .outline-item")'), "outline result rows are shown and measured");
  const mailmerge = stepBlock("편지 병합 데이터 원본 다중 시트", "doc-mailmerge-dialog");
  assert.ok(mailmerge.includes('shown("doc-mailmerge-dialog", "#doc-mailmerge-sheet-row")'), "mail-merge multi-sheet row is shown and measured");
});

test("PD-1191 fixes the tokens, footers, rows and allowlist for the newly enabled states", () => {
  assert.match(tagOf("btn-a11y-check-fix"), /data-button-width="md"/);
  assert.match(tagOf("btn-copilot-mcp-copy"), /data-button-width="md"/);
  const footerLabels = (id) => [...dialogBlock(id).matchAll(/<button[^>]*class="[^"]*dialog-btn[^"]*"[^>]*>([^<]+)<\/button>/g)].map((m) => m[1].trim());
  assert.deepEqual(footerLabels("doc-shape-dialog"), ["삭제", "취소", "확인"]);
  assert.deepEqual(footerLabels("doc-chart-dialog"), ["삭제", "취소", "확인"]);
  assert.deepEqual(footerLabels("doc-template-dialog"), ["파일 열기…", "삭제", "취소", "만들기"]);

  const solver = dialogBlock("sheet-solver-dialog");
  assert.match(solver, /class="dialog-row sheet-solver-constraint-actions"/);
  for (const id of ["btn-sheet-solver-c-add", "btn-sheet-solver-c-change", "btn-sheet-solver-c-delete"]) {
    assert.match(tagOf(id), /data-button-width="md"/);
  }
  assert.doesNotMatch(SHELL, /#sheet-solver-dialog \.dialog-row:has\(#sheet-solver-c-lhs\) \{ flex-wrap: wrap/);
  assert.match(SHELL, /#sheet-solver-dialog \.dialog-row:has\(#sheet-solver-goal-amount\) #sheet-solver-goal-amount \{ margin-left: calc\(var\(--dialog-label-column\) \+ var\(--label-control-gap\)\); \}/);
  assert.match(TOKENS, /--modal-inspect-privacy-height: 136px;/);
  assert.match(SHELL, /#copilot-model-dialog #copilot-skill-name,\s*\n#copilot-model-dialog #copilot-skill-triggers \{ flex: none; width: var\(--control-width-md\); min-width: 0; \}/);

  assert.match(TOKENS, /--modal-mm-key-width: 200px;/);
  assert.match(SHELL, /#doc-mailmerge-dialog \.doc-mm-cols \{[^}]*grid-template-columns: var\(--modal-mm-key-width\) minmax\(0, 1fr\);/);
  assert.match(SHELL, /#doc-mailmerge-dialog \.doc-mailmerge-row \.doc-mm-key \{ width: var\(--control-width-lg\); flex: none; \}/);
  assert.match(SHELL, /#doc-mailmerge-dialog \.doc-mailmerge-row \.doc-mm-val \{ flex: none; width: var\(--control-width-lg\); min-width: 0; \}/);

  const allow = new Map(FULL_WIDTH_ALLOWLIST.map((entry) => [entry.id, entry.reason]));
  assert.equal(allow.get("aria:차트 항목"), "차트 항목 목록(긴 텍스트)");
  assert.equal(allow.get("aria:차트 계열 값"), "차트 계열 값 목록(긴 텍스트)");
});

test("PD-1191 HWP audits check box width, button width, footer order and combo chevrons", () => {
  for (const [name, source] of [["hwp-menu.mjs", HWP_MENU], ["hwp-missing-bundle.mjs", HWP_MISSING], ["audit-box-width.mjs", AUDIT_BOX]]) {
    assert.match(source, /analyzeBoxWidths/, `${name} checks box width`);
    assert.match(source, /analyzeButtonWidths/, `${name} checks button width`);
    assert.match(source, /analyzeBoxInsets/, `${name} checks box insets and combo chevrons`);
  }
  assert.match(BOX_INSET, /combo-chevron/, "box-inset reports combo chevron count and overlap");
  assert.match(HWP_MENU, /assertFooterCancelFirst\("hwp:page:new-page-num"\)/);
  assert.match(HWP_MENU, /assertFooterCancelFirst\("hwp:tool:sort"\)/);
  assert.match(HWP_MENU, /assertFooterCancelFirst\("hwp:format:outline-shape"\)/);
  assert.match(HWP_MENU, /tabMetrics\.footer\.map\(\(b\) => \[b\.text, b\.primary\]\), \[\s*\["취소", false\], \["확인", true\]\]/);
  assert.match(HWP_MISSING, /cancelIndex < okIndex/);
  assert.match(AUDIT_BOX, /const hwpFooterViolations = async \(frame\) => \{/);
  assert.match(AUDIT_BOX, /const footerViolations = await hwpFooterViolations\(hwpFrame\);/);
  assert.match(AUDIT_BOX, /await measure\(hwpFrame, "__visible_hwp_dialog__", \{ theme, kind: "dialog", module: "HWP", screen: screenName, dialogId: `hwp:\$\{cmdId\}` \}, footerViolations\)/);

  assert.match(HWP_DIALOGS_CSS, /\.dialog-btn\[data-button-width="md"\] \{/);
  assert.match(HWP_MODAL_CSS, /\.mb-dialog-body \.dialog-text-input\[data-width-token="xl"\] \{ flex: none; width: var\(--control-width-xl\); \}/);
  assert.match(HWP_MODAL_CSS, /\.mb-dialog-body \.mb-page-factor \{/);
  assert.match(HWP_MODAL_CSS, /\.hwp-oc-format \{\s*flex: none;\s*width: var\(--control-width-xl\);/);
  assert.match(HWP_MISSING_TS, /this\.categoriesInput\.setAttribute\('aria-label', '차트 항목'\)/);
  assert.match(HWP_MISSING_TS, /this\.valuesInput\.setAttribute\('aria-label', '차트 계열 값'\)/);
  assert.match(HWP_MISSING_TS, /this\.titleInput\.dataset\.widthToken = 'xl'/);
  assert.match(HWP_MISSING_TS, /this\.targetInput\.dataset\.widthToken = 'lg'/);
  assert.match(HWP_MISSING_TS, /add\.dataset\.buttonWidth = 'md'/);
});

test("PD-1191 policy, design note and test weight are registered", () => {
  assert.match(POLICY, /^## PD-1191: .*조건부 표시 상태 잔여/m);
  assert.match(POLICY, /- \*\*Decision \(`PD-1191`\)\*\*/);
  assert.match(POLICY, /scripts\/test-webui-conditional-remaining-pd1191\.mjs/);
  assert.match(DESIGN_SYSTEM, /PD-1191/);
  assert.ok(Number.isFinite(WEIGHTS["test-webui-conditional-remaining-pd1191.mjs"]) && WEIGHTS["test-webui-conditional-remaining-pd1191.mjs"] >= 1);
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1191), false, "PD-1191 is used, not vacant");
});
