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

// PD-998 contract (dropdown swatch coloring superseded by PD-1001): #sheet-cfq-dialog matches the
// reference quick-rule structure across all rule variants — top condition label, value control left
// + format combo right on one row (two rows for between inside 480px so format combo never
// truncates), no separate "123" sample box, plain neutral format dropdown options (PD-1001),
// unit+stepper form for rank/percent, and unified 취소 -> 확인 footer order.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI_DIR = path.join(REPO, "crates/consorsoffice-app/ui");
const ui = (name) => readText(path.join(UI_DIR, name));
const INDEX = ui("index.html");
const TOKENS = ui("tokens.css");
const SHELL = ui("shell.css");
const QUICK_UI = ui("sheet-cf-quick-ui.js");
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));

function cfqDialogHtml() {
  const start = INDEX.indexOf('<dialog id="sheet-cfq-dialog"');
  assert.ok(start >= 0, "index.html defines #sheet-cfq-dialog");
  const end = INDEX.indexOf("</dialog>", start);
  assert.ok(end > start);
  return INDEX.slice(start, end + "</dialog>".length);
}

test("PD-998 HTML removes 123 preview, uses reference single-row structure, unit+stepper, and 취소->확인 footer", () => {
  const html = cfqDialogHtml();
  assert.doesNotMatch(html, /sheet-cfq-sample/, "no separate sample preview element");
  assert.doesNotMatch(html, /class="cfp"/, "no .cfp preview box in quick dialog");
  assert.match(html, /<label id="sheet-cfq-lead" class="dialog-label"[^>]*data-cfq-lead>/);
  assert.match(html, /<div class="sheet-cfq-main">/);
  assert.match(html, /<div class="dialog-row sheet-cfq-cond-row">/);
  assert.match(html, /<div class="dialog-row sheet-cfq-fmt-row">/);
  assert.match(
    html,
    /<input id="sheet-cfq-n" type="number" min="1" max="1000" step="1" class="dialog-input"[^>]*\/><span id="sheet-cfq-unit" class="dialog-unit"><\/span>/,
    "rank/percent input uses shared number+unit stepper markup",
  );
  assert.deepEqual(unitOutsideBoxViolations(html), [], "unit suffix sits inside shared stepper box");

  // Footer order: 취소 first, 확인 primary second.
  const footerMatch = html.match(/<div class="dialog-footer">([\s\S]*?)<\/div>/);
  assert.ok(footerMatch);
  const cancelIdx = footerMatch[1].indexOf("취소");
  const okIdx = footerMatch[1].indexOf("확인");
  assert.ok(cancelIdx >= 0 && okIdx > cancelIdx, "footer places 취소 before 확인");
  assert.match(footerMatch[1], /id="btn-sheet-cfq-ok"[^>]*dialog-btn-primary/);
});

test("PD-998 CSS keeps 480px modal, overflow visible, shared width tokens, neutral options (PD-1001), and zero guard violations", () => {
  assert.match(SHELL, /#sheet-cfq-dialog \{ width: min\(524px, calc\(100vw - 32px\)\); \}/);
  assert.match(SHELL, /#sheet-cfq-dialog \{ overflow: visible; \}/);
  assert.doesNotMatch(SHELL, /#sheet-cfq-sample/);
  assert.match(SHELL, /#sheet-cfq-dialog \.sheet-cfq-cond-row input\[type="text"\]\.dialog-input \{ width: var\(--control-width-md\);/);
  assert.match(SHELL, /#sheet-cfq-dialog \.sheet-cfq-cond-row \.custom-select\.dialog-select \{ width: var\(--control-width-md\);/);
  assert.match(SHELL, /#sheet-cfq-dialog \.sheet-cfq-fmt-row \.custom-select\.dialog-select \{ flex: 1 1 var\(--control-width-lg\); width: var\(--control-width-full\); min-width: var\(--control-width-lg\); \}/);

  for (const presetId of [
    "red-fill-dark-red",
    "yellow-fill-dark-yellow",
    "green-fill-dark-green",
    "red-fill",
    "red-text",
    "red-border",
  ]) {
    assert.doesNotMatch(
      SHELL,
      new RegExp(`#sheet-cfq-dialog \\.custom-select\\[data-select-id="sheet-cfq-format-select"\\] \\.custom-select-option\\[data-value="${presetId}"\\]`),
      `PD-1001 removes per-option swatch styling for ${presetId}`,
    );
  }
  assert.doesNotMatch(QUICK_UI, /sheet-cfq-sample/);

  assert.deepEqual(boxWidthViolations(SHELL, "shell.css", TOKENS), []);
  assert.deepEqual(boxInsetViolations(SHELL, "shell.css", TOKENS, { requireRules: false }), []);
  assert.deepEqual(labelGapViolations(SHELL, TOKENS), []);
  assert.deepEqual(stepperGeometryViolations(SHELL, "shell.css", TOKENS, { requireRules: false }), []);
  assert.deepEqual(comboCaretViolations(SHELL, "shell.css"), []);
});

test("PD-998 runtime behavior preserves apply, live preview, cancel without side effects, and neutral format dropdown across variants (PD-1001)", async () => {
  const { document } = await createWorkspaceHarness({ module: "SHEET" });
  const win = document.defaultView;
  const P = win.__CONSORSOFFICE_SHEET_CF_PRESETS__;
  const rules = win.__CONSORSOFFICE_SHEET_RULES__;
  const createQuick = win.__CONSORSOFFICE_CREATE_SHEET_CF_QUICK_UI__;
  const kit = win.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);

  const pushed = [];
  const state = { sheet: "Sheet1", range: "B2:C5", cells: { Sheet1: { B2: { value: "42", formula: "" } } } };
  rules.replaceAll({ Sheet1: { cf: [{ r: "A1", t: "dup", bg: "#ffc7ce" }], dv: [] } });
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

  // 1. Open greater: check top lead, no sample, swatch CSS vars, footer order, live preview, cancel reverts cleanly.
  await uiCtl.run("quick-greater");
  const dlg = document.getElementById("sheet-cfq-dialog");
  assert.equal(dlg.open, true);
  assert.equal(dlg.dataset.cfqKind, "greater");
  assert.equal(document.getElementById("sheet-cfq-sample"), null);
  assert.equal(document.getElementById("sheet-cfq-lead").textContent, "다음 값보다 큰 셀의 서식 지정:");
  assert.equal(document.getElementById("sheet-cfq-lead").getAttribute("for"), "sheet-cfq-a");
  assert.equal(dlg.querySelector(".sheet-cfq-cond-row").hidden, false);
  for (const fmt of P.FORMATS) {
    assert.equal(dlg.style.getPropertyValue(`--cfq-bg-${fmt.id}`), "");
    assert.equal(dlg.style.getPropertyValue(`--cfq-fg-${fmt.id}`), "");
  }
  assert.equal(dlg.style.getPropertyValue("--cfq-bd-red-border"), "");

  const footerTexts = Array.from(dlg.querySelectorAll(".dialog-footer button"), (b) => b.textContent.trim());
  assert.deepEqual(footerTexts, ["취소", "확인"]);

  // Cancel leaves existing rules untouched with zero undo steps.
  dlg.querySelector(".dialog-footer [data-dialog-close]").click();
  assert.equal(dlg.open, false);
  assert.equal(JSON.stringify(rules.get("Sheet1")), beforeSnap);
  assert.equal(pushed.length, 0);

  // 2. Rank percent sets max=100, unit=%, and applies rule with chosen format.
  await uiCtl.run("quick-top-percent");
  assert.equal(dlg.dataset.cfqKind, "top-percent");
  assert.equal(document.getElementById("sheet-cfq-unit").textContent, "%");
  assert.equal(document.getElementById("sheet-cfq-n").max, "100");
  const fmtSel = document.getElementById("sheet-cfq-format-select");
  fmtSel.value = "yellow-fill-dark-yellow";
  fmtSel.dispatchEvent({ type: "change", target: fmtSel, bubbles: true });
  document.getElementById("btn-sheet-cfq-ok").click();
  await flushAsyncTurns();
  assert.equal(dlg.open, false);
  assert.equal(pushed.length, 1);
  assert.equal(rules.get("Sheet1").cf[0].t, "top");
  assert.equal(rules.get("Sheet1").cf[0].percent, true);
  assert.equal(rules.get("Sheet1").cf[0].bg, "#ffeb9c");
  assert.equal(rules.get("Sheet1").cf[0].fg, "#9c5700");

  // 3. Average hides left condition row and shows lead + format row.
  await uiCtl.run("quick-above");
  assert.equal(dlg.dataset.cfqKind, "above");
  assert.equal(dlg.querySelector(".sheet-cfq-cond-row").hidden, true);
  assert.equal(document.getElementById("sheet-cfq-lead").getAttribute("for"), "sheet-cfq-format-select");
  dlg.querySelector(".dialog-footer [data-dialog-close]").click();
  assert.equal(dlg.open, false);
});

test("PD-998 policy decision, weights, and vacant PD numbers 995~997 are registered", () => {
  assert.match(POLICY, /^## PD-998: /m);
  assert.match(POLICY, /- \*\*Decision \(`PD-998`\)\*\*/);
  assert.match(POLICY, /scripts\/test-webui-sheet-cfq-pd998\.mjs/);
  assert.ok(Number.isFinite(WEIGHTS["test-webui-sheet-cfq-pd998.mjs"]) && WEIGHTS["test-webui-sheet-cfq-pd998.mjs"] >= 1);
  for (const n of [995, 996, 997]) {
    const used = new RegExp(`^## PD-${n}: `, "m").test(POLICY);
    assert.equal(KNOWN_VACANT_PD_NUMBERS.has(n), !used, `PD-${n} vacancy matches its policy section`);
  }
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(996), false, "PD-996 is used, not vacant");
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(998), false, "PD-998 is used, not vacant");
});
