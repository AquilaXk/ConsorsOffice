import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";
import { createWorkspaceHarness } from "./webui-dom-harness.mjs";

// PD-1034 contract: #sheet-cfq-dialog quick-dialog titles and lead labels use the reference app's
// official Korean strings verified from Korean screenshots and the reference app's Korean support article.
// PD-1067 later confirmed the between title from Korean captures as "해당 범위" and its separator as "그리고".
// The between variant keeps its two-row layout inside the 480px dialog, and no help/RefEdit icons are invented.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI_DIR = path.join(REPO, "crates/consorsoffice-app/ui");
const ui = (name) => readText(path.join(UI_DIR, name));
const INDEX = ui("index.html");
const SHELL = ui("shell.css");
const PRESETS = ui("sheet-cf-presets.js");
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));

const EXPECTED = {
  greater: ["보다 큼", "다음 값보다 큰 셀의 서식 지정:"],
  less: ["보다 작음", "다음 값보다 작은 셀의 서식 지정:"],
  between: ["해당 범위", "다음 값 사이에 있는 셀 서식 지정:"],
  equal: ["같음", "다음 값과 같은 셀의 서식 지정:"],
  text: ["텍스트 포함", "다음 텍스트를 포함하는 셀의 서식 지정:"],
  date: ["발생 날짜", "다음 발생 날짜를 포함하는 셀의 서식 지정:"],
  dup: ["중복 값", "다음 값을 포함하는 셀의 서식 지정:"],
  top: ["상위 10개 항목", "다음 상위 순위에 속하는 셀의 서식 지정:"],
  "top-percent": ["상위 10%", "다음 상위 순위에 속하는 셀의 서식 지정:"],
  bottom: ["하위 10개 항목", "다음 하위 순위에 속하는 셀의 서식 지정:"],
  "bottom-percent": ["하위 10%", "다음 하위 순위에 속하는 셀의 서식 지정:"],
  above: ["평균 초과", "선택한 범위에서 평균 초과인 셀의 서식 지정:"],
  below: ["평균 미만", "선택한 범위에서 평균 미만인 셀의 서식 지정:"],
};

function cfqDialogHtml() {
  const start = INDEX.indexOf('<dialog id="sheet-cfq-dialog"');
  assert.ok(start >= 0, "index.html defines #sheet-cfq-dialog");
  const end = INDEX.indexOf("</dialog>", start);
  assert.ok(end > start);
  return INDEX.slice(start, end + "</dialog>".length);
}

test("PD-1034 static markup and presets use official Korean quick-dialog wording", () => {
  const html = cfqDialogHtml();
  assert.match(html, /data-cfq-lead>다음 값보다 큰 셀의 서식 지정:<\/label>/);
  assert.match(html, /for="sheet-cfq-format-select">적용할 서식:<\/label>/);
  assert.match(html, /id="btn-sheet-cfq-help"[^>]*data-icon="dialog-help"/, "PD-1086 adds the reusable titlebar help icon");
  assert.match(html, /data-cfq-refedit="sheet-cfq-a"[^>]*data-icon="sheet-refedit"/, "PD-1086 adds the RefEdit range-picker button");
  assert.match(html, /id="sheet-cfq-and"[^>]*hidden>그리고<\/span>/, "between joins its two values with 그리고");
  assert.match(SHELL, /#sheet-cfq-dialog\[data-cfq-kind="between"\] \{ width: min\(708px, calc\(100vw - 32px\)\); \}/, "between widened to 708px so Linux Korean font metrics fit one-row reference layout");
  assert.match(PRESETS, /PD-1034/);
});

test("PD-1034 runtime opens every quick variant with the official title and lead", async () => {
  const { document } = await createWorkspaceHarness({ module: "SHEET" });
  const win = document.defaultView;
  const rules = win.__CONSORSOFFICE_SHEET_RULES__;
  const createQuick = win.__CONSORSOFFICE_CREATE_SHEET_CF_QUICK_UI__;
  const kit = win.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);

  const pushed = [];
  const state = { sheet: "Sheet1", range: "B2:C5", cells: { Sheet1: { B2: { value: "42", formula: "" } } } };
  rules.replaceAll({ Sheet1: { cf: [], dv: [] } });
  const beforeSnap = JSON.stringify(rules.get("Sheet1"));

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
    openManager: () => {},
  });

  const dlg = document.getElementById("sheet-cfq-dialog");
  const lead = document.getElementById("sheet-cfq-lead");
  const title = document.getElementById("sheet-cfq-title");
  const fmtLabel = dlg.querySelector('label[for="sheet-cfq-format-select"]');
  for (const [kind, [expectedTitle, expectedLead]] of Object.entries(EXPECTED)) {
    await uiCtl.run(`quick-${kind}`);
    assert.equal(dlg.open, true, `${kind} opens`);
    assert.equal(dlg.dataset.cfqKind, kind);
    assert.equal(title.textContent, expectedTitle, `${kind} title`);
    assert.equal(lead.textContent, expectedLead, `${kind} lead`);
    assert.equal(fmtLabel.textContent, "적용할 서식:", `${kind} format label`);
    assert.deepEqual(Array.from(dlg.querySelectorAll(".dialog-footer button"), (b) => b.textContent.trim()), ["취소", "확인"]);
    dlg.querySelector(".dialog-footer [data-dialog-close]").click();
    assert.equal(dlg.open, false);
  }
  assert.equal(JSON.stringify(rules.get("Sheet1")), beforeSnap, "cancel leaves rules unchanged");
  assert.equal(pushed.length, 0);
});

test("PD-1034 policy decision, weights, and vacant PD numbers 1002~1033 are registered", () => {
  assert.match(POLICY, /^## PD-1034: /m);
  assert.match(POLICY, /- \*\*Decision \(`PD-1034`\)\*\*/);
  assert.match(POLICY, /scripts\/test-webui-sheet-cfq-pd1034\.mjs/);
  assert.ok(Number.isFinite(WEIGHTS["test-webui-sheet-cfq-pd1034.mjs"]) && WEIGHTS["test-webui-sheet-cfq-pd1034.mjs"] >= 1);
  for (let n = 1002; n <= 1033; n += 1) {
    const used = new RegExp(`^## PD-${n}: `, "m").test(POLICY);
    assert.equal(KNOWN_VACANT_PD_NUMBERS.has(n), !used, `PD-${n} vacancy matches its policy section`);
  }
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1034), false, "PD-1034 is used, not vacant");
});
