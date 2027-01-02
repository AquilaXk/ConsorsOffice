import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { SHEET_DIALOGS } from "./webkit-dom/dialogs.mjs";
import { FULL_WIDTH_ALLOWLIST } from "./webkit-dom/box-width.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";

// PD-1192: the final conditional states are measured individually (all 20 icon sets, all seven random
// distributions and the periodic sampling method), and every HWP dialog outside the original command
// list is pulled into the box-width audit with its table, password, sub-dialog and tab states. The
// remaining unreachable dialogs stay listed with source evidence instead of being silently skipped.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));
const DIALOGS = read("scripts/webkit-dom/dialogs.mjs");
const AUDIT_BOX = read("scripts/webkit-dom/audit-box-width.mjs");
const BOX_WIDTH = read("scripts/webkit-dom/box-width.mjs");
const MEMO_CSS = read("apps/hwp-studio/src/styles/memo.css");
const MODAL_CSS = read("apps/hwp-studio/src/styles/modal-dialogs.css");
const ALIGN_CSS = read("apps/hwp-studio/src/styles/align-dialogs.css");
const FONT_SET_CSS = read("apps/hwp-studio/src/styles/font-set-dialog.css");
const MEMO_DIALOG = read("apps/hwp-studio/src/memo/memo-dialog.ts");
const FIND_DIALOG = read("apps/hwp-studio/src/upstream/ui/find-dialog.ts");
const ENDNOTE_DIALOG = read("apps/hwp-studio/src/upstream/ui/endnote-shape-dialog.ts");
const CELL_SPLIT = read("apps/hwp-studio/src/upstream/ui/cell-split-dialog.ts");
const STYLE_EDIT = read("apps/hwp-studio/src/upstream/ui/style-edit-dialog.ts");
const POLICY = read("docs/policy-decisions.md");
const DESIGN_SYSTEM = read("docs/design-system.md");
const WEIGHTS = JSON.parse(read("scripts/node-test-weights.json"));
const POLICY_CONTRACT = read("scripts/test-policy-decisions-contract.mjs");

const stepBlock = (name, dialogId) => {
  const marker = `["${name}", "${dialogId}",`;
  const start = DIALOGS.indexOf(marker);
  assert.ok(start >= 0, `${name} (${dialogId}) step exists`);
  const next = DIALOGS.indexOf("\n  [\"", start + marker.length);
  return DIALOGS.slice(start, next < 0 ? DIALOGS.length : next);
};

const ICON_SETS = [
  ["3Arrows", 2], ["3ArrowsGray", 2], ["3Triangles", 2], ["4ArrowsGray", 3], ["4Arrows", 3],
  ["5ArrowsGray", 4], ["5Arrows", 4], ["3TrafficLights1", 2], ["3TrafficLights2", 2], ["3Signs", 2],
  ["4TrafficLights", 3], ["4RedToBlack", 3], ["3Symbols", 2], ["3Symbols2", 2], ["3Flags", 2],
  ["3Stars", 2], ["4Rating", 3], ["5Rating", 4], ["5Quarters", 4], ["5Boxes", 4],
];

const RAND_DISTS = [
  ["균등", "uniform", "#sheet-analysis-row-rand-p2", null],
  ["정규", "normal", "#sheet-analysis-row-rand-p2", null],
  ["베르누이", "bernoulli", "#sheet-analysis-row-rand-p1", "#sheet-analysis-row-rand-p2"],
  ["이항", "binomial", "#sheet-analysis-row-rand-p2", null],
  ["푸아송", "poisson", "#sheet-analysis-row-rand-p1", "#sheet-analysis-row-rand-p2"],
  ["패턴", "patterned", "#sheet-analysis-row-rand-p3", null],
  ["불연속", "discrete", "#sheet-analysis-row-input1", "#sheet-analysis-row-rand-p1"],
];

test("PD-1192 measures all 20 conditional icon sets and all seven random distributions individually", () => {
  const iconSteps = SHEET_DIALOGS.filter(([name, dialogId]) => dialogId === "sheet-cf-dialog" && name.startsWith("조건부 서식 새 규칙 아이콘 집합 "));
  assert.equal(iconSteps.length, ICON_SETS.length, "one step per icon set");
  assert.equal(new Set(iconSteps.map(([name]) => name)).size, ICON_SETS.length, "icon set steps are distinct");
  for (const [set, rows] of ICON_SETS) {
    const name = `조건부 서식 새 규칙 아이콘 집합 ${set}`;
    const block = stepBlock(name, "sheet-cf-dialog");
    assert.match(block, new RegExp(`chooseShown\\("sheet-cf-dialog", "#sheet-cf-icon-set-select", "${set}", "#sheet-cf-icon-th \\.dialog-row"\\)`), `${set} selected`);
    assert.match(block, new RegExp(`shownCount\\("sheet-cf-dialog", "#sheet-cf-icon-th \\.dialog-row", ${rows}\\)`), `${set} builds ${rows} threshold rows`);
  }
  assert.ok(DIALOGS.includes('"조건부 서식 새 규칙 아이콘 집합 5Boxes"'), "icon steps are literal entries");
  assert.match(DIALOGS, /const hidden = \(dialogId, selector\) => async \(page\) => \{/);

  const distSteps = SHEET_DIALOGS.filter(([name, dialogId]) => dialogId === "sheet-analysis-dialog" && name.startsWith("데이터 분석 난수 생성 "));
  assert.equal(distSteps.length, RAND_DISTS.length, "one step per random distribution");
  for (const [label, value, revealed, off] of RAND_DISTS) {
    const name = `데이터 분석 난수 생성 ${label}`;
    const block = stepBlock(name, "sheet-analysis-dialog");
    assert.match(block, /chooseShown\("sheet-analysis-dialog", "#sheet-analysis-tool", "randomNumber", "#sheet-analysis-row-rand-count"\)/, `${label} selects the tool`);
    assert.match(block, new RegExp(`chooseShown\\("sheet-analysis-dialog", "#sheet-analysis-rand-dist", "${value}", "${revealed}"\\)`), `${label} selects its distribution`);
    if (off) assert.match(block, new RegExp(`hidden\\("sheet-analysis-dialog", "${off}"\\)`), `${label} hides the previous parameter row`);
  }

  const periodic = stepBlock("데이터 분석 표본 추출 주기적", "sheet-analysis-dialog");
  assert.match(periodic, /chooseShown\("sheet-analysis-dialog", "#sheet-analysis-tool", "sampling", "#sheet-analysis-row-sample-method"\)/);
  assert.match(periodic, /chooseShown\("sheet-analysis-dialog", "#sheet-analysis-sample-method", "periodic", "#sheet-analysis-row-interval"\)/);
  const random = stepBlock("데이터 분석 표본 추출 난수", "sheet-analysis-dialog");
  assert.match(random, /chooseShown\("sheet-analysis-dialog", "#sheet-analysis-sample-method", "random", "#sheet-analysis-row-sample-count"\)/);
});

test("PD-1192 pulls every reachable HWP dialog outside the original list into the HWP audit", () => {
  const start = AUDIT_BOX.indexOf("const HWP_DIALOG_COMMANDS = [");
  assert.ok(start >= 0, "HWP dialog list exists");
  const block = AUDIT_BOX.slice(start, AUDIT_BOX.indexOf("\n];", start));
  const required = [
    "edit:find-replace", "edit:track-changes", "file:about", "file:document-madang", "help:help",
    "insert:chart", "insert:comment", "view:memo-list", "insert:memo-shape", "insert:cross-reference",
    "insert:endnote-shape", "view:doc-window-settings", "tool:skin-settings", "tool:privacy-protection",
    "tool:document-security", "file:change-password", "table:cell-props", "table:border-each",
    "table:border-one", "table:insert-row-col", "table:delete-row-col", "table:cell-split", "table:formula",
    "format:style-dialog:add", "tool:options:font-set", "tool:options:font-set-edit",
    "tool:options:local-font-list", "page:setup:option", "file:open-password-prompt",
  ];
  for (const cmd of required) assert.ok(block.includes(`"${cmd}"`), `HWP audit includes ${cmd}`);
  for (const mode of ["select", "table", "table-multi", "password", "style-add", "font-set", "font-set-edit", "local-font-list", "page-option", "password-open"]) {
    assert.ok(block.includes(`"${mode}"`), `HWP audit uses ${mode} state setup`);
  }
  assert.match(AUDIT_BOX, /\.tcp-dialog \.dialog-tab\[data-tab="\$\{tabId\}"\]/);
  assert.match(AUDIT_BOX, /\.tcp-border-bg-dialog \.dialog-tab\[data-tab="\$\{tabId\}"\]/);
  assert.match(AUDIT_BOX, /\.dialog-wrap \.dialog-tab\[data-tab="file"\]/);
  assert.match(AUDIT_BOX, /const hwpFooterViolations = async \(frame\) => \{/);
  assert.match(AUDIT_BOX, /await measure\(hwpFrame, "__visible_hwp_dialog__", \{ theme, kind: "dialog", module: "HWP", screen: screenName, dialogId: `hwp:\$\{cmdId\}` \}, footerViolations\)/);
  assert.match(BOX_WIDTH, /\{ id: "#hwp-memo-text", reason: "여러 줄 긴 메모 내용" \}/);
});

test("PD-1192 converges the newly audited HWP dialog controls to shared width and inset tokens", () => {
  assert.match(MEMO_CSS, /\.hwp-memo-input \{[^}]*width: var\(--control-width-xl\);/);
  assert.match(MEMO_CSS, /\.hwp-memo-textarea \{[^}]*width: var\(--control-width-full\);[^}]*padding: var\(--space-1\) var\(--control-padding-x\) var\(--space-1\) calc\(var\(--control-inset-sm\) - var\(--control-border-width\)\);/);
  assert.match(MEMO_CSS, /\.hwp-memo-shape-row \.custom-select \{[^}]*width: var\(--control-width-md\);[^}]*padding: 0;/);
  assert.match(MEMO_DIALOG, /this\.goToButton\.dataset\.buttonWidth = 'lg';/);
  assert.match(MEMO_DIALOG, /this\.deleteButton\.dataset\.buttonWidth = 'md';/);
  assert.match(FIND_DIALOG, /replaceAllBtn\.dataset\.buttonWidth = 'md';/);
  assert.match(ENDNOTE_DIALOG, /input\.style\.width = 'var\(--control-width-sm\)';/);
  assert.doesNotMatch(ENDNOTE_DIALOG, /input\.style\.width = '(?:44|72)px'/);
  assert.match(CELL_SPLIT, /this\.rowInput\.style\.width = 'var\(--control-width-sm\)';/);
  assert.match(CELL_SPLIT, /this\.colInput\.style\.width = 'var\(--control-width-sm\)';/);
  assert.match(CELL_SPLIT, /applyBtn\.style\.width = 'var\(--button-width-md\)';/);
  assert.match(CELL_SPLIT, /cancelBtn\.style\.width = 'var\(--button-width-md\)';/);
  assert.match(STYLE_EDIT, /confirmBtn\.dataset\.buttonWidth = 'md';/);

  assert.match(MODAL_CSS, /\.tcp-dialog \.dialog-row > \.dialog-label,\s*\.tcp-border-bg-dialog \.dialog-row > \.dialog-label \{[^}]*flex: 0 0 var\(--control-width-sm\);/);
  assert.match(MODAL_CSS, /\.tcp-dialog \.dialog-margin-grid \{[^}]*grid-template-columns: var\(--control-width-sm\) var\(--control-width-sm\) auto var\(--control-width-sm\) var\(--control-width-sm\) auto;/);
  assert.match(MODAL_CSS, /\.tcp-dialog \.dialog-text-input \{[^}]*width: var\(--control-width-md\);[^}]*height: var\(--control-height-sm\);/);
  assert.match(MODAL_CSS, /\.hwp-rc-dialog \.hwp-rc-count-field \.hwp-rc-count \{\s*padding: 0 !important;/);
  assert.match(MODAL_CSS, /\.se-body \.se-field-input \{[^}]*width: var\(--control-width-lg\);/);
  assert.match(MODAL_CSS, /\.dialog-wrap \.fse-select\.custom-select \{[^}]*width: var\(--control-width-lg\);/);
  assert.match(MODAL_CSS, /\.dialog-wrap \.local-font-list-search \{[^}]*width: var\(--control-width-xl\);/);
  assert.match(ALIGN_CSS, /\.hwp-formula-dialog \.formula-input \{[^}]*width: var\(--control-width-lg\);[^}]*padding: 0 var\(--control-padding-x\) 0 calc\(var\(--control-inset-sm\) - var\(--control-border-width\)\);/);
  assert.match(ALIGN_CSS, /\.hwp-formula-dialog \.formula-select \{\s*width: var\(--control-width-md\);\s*\}/);
  assert.match(FONT_SET_CSS, /\.fse-row \{[^}]*gap: var\(--label-control-gap\);/);
  assert.match(FONT_SET_CSS, /\.fse-name-input \{[^}]*width: var\(--control-width-lg\);/);
  assert.match(FONT_SET_CSS, /\.fse-select \{[^}]*width: var\(--control-width-lg\);/);
});

test("PD-1192 policy, design note, policy contract and test weight are registered", () => {
  assert.match(POLICY, /^## PD-1192: .*조건부 하위 상태 전수 감사와 HWP 대화상자 편입/m);
  assert.match(POLICY, /- \*\*Decision \(`PD-1192`\)\*\*/);
  assert.match(POLICY, /scripts\/test-webui-conditional-final-pd1192\.mjs/);
  assert.match(DESIGN_SYSTEM, /PD-1192/);
  const maxMatch = POLICY_CONTRACT.match(/assert\.equal\(stats\.max, (\d+)\);/);
  assert.ok(maxMatch && Number(maxMatch[1]) >= 1192, "policy contract test tracks stats.max >= 1192");
  assert.ok(Number.isFinite(WEIGHTS["test-webui-conditional-final-pd1192.mjs"]) && WEIGHTS["test-webui-conditional-final-pd1192.mjs"] >= 1);
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1192), false, "PD-1192 is used, not vacant");
});
