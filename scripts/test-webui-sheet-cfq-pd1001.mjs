import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import {
  boxInsetViolations,
  boxWidthViolations,
  comboCaretViolations,
  labelGapViolations,
  stepperGeometryViolations,
  unitOutsideBoxViolations,
} from "./design-guard.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";

// PD-1001 contract: #sheet-cfq-dialog format dropdown items carry no per-preset fill, text color,
// or border styling (neutral standard combo items matching the reference capture), while preserving
// the PD-998 layout (no 123 preview box, top lead + single-row layout, 480px width, overflow
// visible, lg/md/sm/full tokens, unit+stepper, and 취소 -> 확인 footer) and full rule functionality.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI_DIR = path.join(REPO, "crates/consorsoffice-app/ui");
const ui = (name) => readText(path.join(UI_DIR, name));
const INDEX = ui("index.html");
const TOKENS = ui("tokens.css");
const SHELL = ui("shell.css");
const QUICK_UI = ui("sheet-cf-quick-ui.js");
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));

const EXPECTED_FORMAT_ORDER = [
  "red-fill-dark-red",
  "yellow-fill-dark-yellow",
  "green-fill-dark-green",
  "red-fill",
  "red-text",
  "red-border",
  "custom",
];

function cfqDialogHtml() {
  const start = INDEX.indexOf('<dialog id="sheet-cfq-dialog"');
  assert.ok(start >= 0, "index.html defines #sheet-cfq-dialog");
  const end = INDEX.indexOf("</dialog>", start);
  assert.ok(end > start);
  return INDEX.slice(start, end + "</dialog>".length);
}

test("PD-1001 CSS and JS remove all per-option fill/text/border styling on sheet-cfq-format-select", () => {
  assert.doesNotMatch(
    SHELL,
    /#sheet-cfq-dialog[^\n]*sheet-cfq-format-select[^\n]*custom-select-option/,
    "shell.css must not style individual format dropdown options",
  );
  assert.doesNotMatch(
    SHELL,
    /#sheet-cfq-dialog[^\n]*sheet-cfq-format-select[^\n]*custom-select-menu/,
    "shell.css must not override format dropdown menu layout for swatch spacing",
  );
  assert.doesNotMatch(SHELL, /--cfq-(?:opt|bg|fg|bd)-/, "no --cfq-* option color variables remain in shell.css");
  assert.doesNotMatch(QUICK_UI, /--cfq-(?:bg|fg|bd)-/, "sheet-cf-quick-ui.js must not inject --cfq-* variables");
  assert.doesNotMatch(QUICK_UI, /function formatBorderColor/, "unused formatBorderColor helper is removed");

  // Preserved PD-998 / shared layout constraints.
  assert.match(SHELL, /#sheet-cfq-dialog \{ width: min\(524px, calc\(100vw - 32px\)\); \}/);
  assert.match(SHELL, /#sheet-cfq-dialog \{ overflow: visible; \}/);
  assert.match(SHELL, /#sheet-cfq-dialog \.sheet-cfq-fmt-row \.custom-select\.dialog-select \{ flex: 1 1 var\(--control-width-lg\); width: var\(--control-width-full\); min-width: var\(--control-width-lg\); \}/);

  const html = cfqDialogHtml();
  assert.doesNotMatch(html, /sheet-cfq-sample/);
  assert.deepEqual(unitOutsideBoxViolations(html), []);
  assert.deepEqual(boxWidthViolations(SHELL, "shell.css", TOKENS), []);
  assert.deepEqual(boxInsetViolations(SHELL, "shell.css", TOKENS, { requireRules: false }), []);
  assert.deepEqual(labelGapViolations(SHELL, TOKENS), []);
  assert.deepEqual(stepperGeometryViolations(SHELL, "shell.css", TOKENS, { requireRules: false }), []);
  assert.deepEqual(comboCaretViolations(SHELL, "shell.css"), []);
});

test("PD-1001 runtime exposes reference option order with zero --cfq-* style properties across variants while applying rules", async () => {
  const { document } = await createWorkspaceHarness({ module: "SHEET" });
  const win = document.defaultView;
  const rules = win.__CONSORSOFFICE_SHEET_RULES__;
  const createQuick = win.__CONSORSOFFICE_CREATE_SHEET_CF_QUICK_UI__;
  const kit = win.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);

  const pushed = [];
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
    openManager: () => {},
  });

  const dlg = document.getElementById("sheet-cfq-dialog");
  for (const [action, kind] of [
    ["quick-greater", "greater"],
    ["quick-top", "top"],
    ["quick-between", "between"],
    ["quick-above", "above"],
  ]) {
    await uiCtl.run(action);
    assert.equal(dlg.open, true, action);
    assert.equal(dlg.dataset.cfqKind, kind, action);
    assert.equal(document.getElementById("sheet-cfq-sample"), null, action);

    const fmtSel = document.getElementById("sheet-cfq-format-select");
    const values = Array.from(fmtSel.querySelectorAll("option"), (o) => o.value);
    assert.deepEqual(values, EXPECTED_FORMAT_ORDER, `${action} preserves 7-item reference order`);

    for (const id of EXPECTED_FORMAT_ORDER) {
      assert.equal(dlg.style.getPropertyValue(`--cfq-bg-${id}`), "", `${action}: no --cfq-bg-${id}`);
      assert.equal(dlg.style.getPropertyValue(`--cfq-fg-${id}`), "", `${action}: no --cfq-fg-${id}`);
      assert.equal(dlg.style.getPropertyValue(`--cfq-bd-${id}`), "", `${action}: no --cfq-bd-${id}`);
    }

    const footerTexts = Array.from(dlg.querySelectorAll(".dialog-footer button"), (b) => b.textContent.trim());
    assert.deepEqual(footerTexts, ["취소", "확인"], `${action}: footer order`);

    dlg.querySelector(".dialog-footer [data-dialog-close]").click();
    assert.equal(dlg.open, false, action);
  }

  // Selecting an unstyled dropdown item still applies its conditional-formatting rule to the sheet.
  await uiCtl.run("quick-greater");
  const fmtSel = document.getElementById("sheet-cfq-format-select");
  fmtSel.value = "red-border";
  fmtSel.dispatchEvent({ type: "change", target: fmtSel, bubbles: true });
  document.getElementById("btn-sheet-cfq-ok").click();
  await flushAsyncTurns();
  assert.equal(dlg.open, false);
  assert.equal(pushed.length, 1);
  assert.deepEqual(rules.get("Sheet1").cf[0].bd, {
    t: "thin:ff0000",
    r: "thin:ff0000",
    b: "thin:ff0000",
    l: "thin:ff0000",
  });
});

test("PD-1001 policy decision, weights, and vacant PD numbers 999~1000 are registered", () => {
  assert.match(POLICY, /^## PD-1001: /m);
  assert.match(POLICY, /- \*\*Decision \(`PD-1001`\)\*\*/);
  assert.match(POLICY, /scripts\/test-webui-sheet-cfq-pd1001\.mjs/);
  assert.ok(Number.isFinite(WEIGHTS["test-webui-sheet-cfq-pd1001.mjs"]) && WEIGHTS["test-webui-sheet-cfq-pd1001.mjs"] >= 1);
  for (const n of [999, 1000]) {
    const used = new RegExp(`^## PD-${n}: `, "m").test(POLICY);
    assert.equal(KNOWN_VACANT_PD_NUMBERS.has(n), !used, `PD-${n} vacancy matches its policy section`);
  }
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1000), false, "PD-1000 is used, not vacant");
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1001), false, "PD-1001 is used, not vacant");
});
