import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";

// PD-1081 residual bundle: re-check the reference captures for the last wording and evidence gaps.
// The duplicate-values dialog title is "중복 값" (with a space), the format list ends with
// "사용자 지정 서식…", the between two-row rationale records the measured 593.98px one-row minimum
// inside the 454px body, docs/parity reflects the verified strings, and missing icons stay reported
// rather than invented.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI_DIR = path.join(REPO, "crates/consorsoffice-app/ui");
const ui = (name) => readText(path.join(UI_DIR, name));
const INDEX = ui("index.html");
const SHELL = ui("shell.css");
const PRESETS = ui("sheet-cf-presets.js");
const PARITY = readText(path.join(REPO, "docs/parity/sheet.md"));
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));

function cfqDialogHtml() {
  const start = INDEX.indexOf('<dialog id="sheet-cfq-dialog"');
  assert.ok(start >= 0, "index.html defines #sheet-cfq-dialog");
  const end = INDEX.indexOf("</dialog>", start);
  assert.ok(end > start);
  return INDEX.slice(start, end + "</dialog>".length);
}

async function quickHarness() {
  const { document } = await createWorkspaceHarness({ module: "SHEET" });
  const win = document.defaultView;
  const rules = win.__CONSORSOFFICE_SHEET_RULES__;
  const createQuick = win.__CONSORSOFFICE_CREATE_SHEET_CF_QUICK_UI__;
  const kit = win.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
  const pushed = [];
  const managers = [];
  const state = { sheet: "Sheet1", range: "B2:C5", cells: { Sheet1: { B2: { value: "42", formula: "" } } } };
  rules.replaceAll({ Sheet1: { cf: [], dv: [] } });
  const uiCtl = createQuick({
    document,
    kit,
    rules,
    sheetDataStore: state.cells,
    getActiveSheetName: () => state.sheet,
    getRange: () => ({ r1: 2, c1: 2, r2: 5, c2: 3 }),
    selectionBoxes: () => [{ row0: 1, col0: 1, row1: 4, col1: 2 }],
    selectionText: () => state.range,
    commitRules: async () => true,
    beginStep: async () => ({ sheet: state.sheet, before: rules.get(state.sheet) }),
    finishStep: async (step, next) => {
      pushed.push({ step, next });
      rules.set(step.sheet, next);
    },
    isBlocked: async () => false,
    openManager: (rule) => managers.push(rule),
  });
  return { document, win, rules, uiCtl, pushed, managers, state };
}

test("PD-1081 static wording fixes match the Korean reference captures", () => {
  assert.match(PRESETS, /title: "중복 값"/, "duplicate dialog title keeps the reference space");
  assert.doesNotMatch(PRESETS, /title: "중복값"/);
  assert.match(PRESETS, /CUSTOM_FORMAT = \{ id: "custom", label: "사용자 지정 서식…" \}/);
  assert.doesNotMatch(PRESETS, /사용자 지정 형식…/);
  assert.match(PRESETS, /PD-1081/);

  const html = cfqDialogHtml();
  assert.match(html, /id="btn-sheet-cfq-help"[^>]*data-icon="dialog-help"/, "PD-1086 implements the titlebar help icon");
  assert.match(html, /data-cfq-refedit="sheet-cfq-a"[^>]*data-icon="sheet-refedit"/, "PD-1086 implements the RefEdit icon");
  assert.match(html, /data-cfq-clear="sheet-cfq-a"[^>]*data-icon="input-clear"/, "PD-1086 implements the input clear icon");
  assert.match(SHELL, /#sheet-cfq-dialog\[data-cfq-kind="between"\] \{ width: min\(708px, calc\(100vw - 32px\)\); \}/, "between widened to 708px for cross-OS one-row reference parity");
  assert.match(SHELL, /PD-1086/, "PD-1086 rationale is recorded in shell.css");
});

test("PD-1081 runtime uses the fixed duplicate title and custom format label", async () => {
  const { document, uiCtl, pushed, managers, rules } = await quickHarness();
  const dlg = document.getElementById("sheet-cfq-dialog");
  const title = document.getElementById("sheet-cfq-title");
  const fmtSel = document.getElementById("sheet-cfq-format-select");
  const ok = document.getElementById("btn-sheet-cfq-ok");

  await uiCtl.run("quick-dup");
  assert.equal(dlg.open, true);
  assert.equal(title.textContent, "중복 값", "duplicate dialog title matches the capture");
  assert.deepEqual(Array.from(fmtSel.querySelectorAll("option"), (o) => o.textContent), [
    "진한 빨강 텍스트가 있는 연한 빨강 채우기",
    "진한 노랑 텍스트가 있는 노랑 채우기",
    "진한 녹색 텍스트가 있는 녹색 채우기",
    "연한 빨강 채우기",
    "빨강 텍스트",
    "빨강 테두리",
    "사용자 지정 서식…",
  ]);
  assert.equal(fmtSel.value, "red-fill-dark-red");
  dlg.querySelector(".dialog-footer [data-dialog-close]").click();
  assert.equal(dlg.open, false);
  assert.equal(pushed.length, 0);

  // The renamed custom format item still opens the rule manager without applying a rule.
  await uiCtl.run("quick-equal");
  const a = document.getElementById("sheet-cfq-a");
  a.value = "7";
  a.dispatchEvent({ type: "input", target: a, bubbles: true });
  a.dispatchEvent({ type: "change", target: a, bubbles: true });
  fmtSel.value = "custom";
  fmtSel.dispatchEvent({ type: "change", target: fmtSel, bubbles: true });
  assert.equal(ok.disabled, false, "custom format is selectable");
  ok.click();
  await flushAsyncTurns();
  assert.equal(dlg.open, false);
  assert.equal(pushed.length, 0, "custom format does not apply a quick rule");
  assert.equal(managers.length, 1);
  assert.equal(managers[0].t, "cellIs");
  assert.equal(managers[0].op, "equal");
  assert.equal(managers[0].a, "7");
  assert.equal(rules.get("Sheet1").cf.length, 0);
});

test("PD-1081 parity doc and policy registration record the residuals", () => {
  assert.match(PARITY, /PD-1081/);
  assert.match(PARITY, /13개 빠른 규칙 대화상자의 제목·리드·서식 목록 7항목 문구와 순서를 한국어 실캡처와 대조했다/);
  assert.match(PARITY, /빠른 규칙 대화상자는 실캡처의 규칙별 제목/);
  assert.doesNotMatch(PARITY, /이름·순서·색은 실제 화면과 대조하지 못함/);
  assert.doesNotMatch(PARITY, /빠른 규칙 대화상자 제목도 `새 서식 규칙`으로 통일했다/);

  assert.match(POLICY, /^## PD-1081: /m);
  assert.match(POLICY, /- \*\*Decision \(`PD-1081`\)\*\*/);
  assert.match(POLICY, /scripts\/test-webui-sheet-cfq-pd1081\.mjs/);
  assert.ok(Number.isFinite(WEIGHTS["test-webui-sheet-cfq-pd1081.mjs"]) && WEIGHTS["test-webui-sheet-cfq-pd1081.mjs"] >= 1);
  for (let n = 1068; n <= 1080; n += 1) {
    const used = new RegExp(`^## PD-${n}:`, "m").test(POLICY);
    assert.equal(KNOWN_VACANT_PD_NUMBERS.has(n), !used, `PD-${n} is either reserved vacant or used by a policy section`);
  }
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1068), false, "PD-1068 is used, not vacant");
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1081), false, "PD-1081 is used, not vacant");
});
