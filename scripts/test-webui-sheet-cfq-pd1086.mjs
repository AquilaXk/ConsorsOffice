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

// PD-1086 complete parity bundle for #sheet-cfq-dialog:
// 1. Adds the three reference-measured icons (reusable titlebar `dialog-help`, `sheet-refedit` /
//    `sheet-refedit-expand`, and `input-clear`) with real interactive behavior.
// 2. Aligns the `between` ("해당 범위") variant to the reference one-row structure by widening only
//    `data-cfq-kind="between"` to 664px so all 13 variants share the same single-row 135px height
//    with zero truncation and intact width/inset/gap tokens.
// 3. Confirms the all-format unified footer order (취소 -> 확인) over the Windows reference capture
//    deviation (확인 -> 취소).

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI_DIR = path.join(REPO, "crates/consorsoffice-app/ui");
const ui = (name) => readText(path.join(UI_DIR, name));
const INDEX = ui("index.html");
const TOKENS = ui("tokens.css");
const HOME_CSS = ui("home.css");
const SHELL = ui("shell.css");
const ICONS_JS = ui("icons.js");
const DESIGN_SYS = readText(path.join(REPO, "docs/design-system.md"));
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

function loadIconsApi() {
  const host = {};
  const prev = globalThis.__CONSORSOFFICE_HOST_ENV__;
  globalThis.__CONSORSOFFICE_HOST_ENV__ = host;
  try {
    new Function(ICONS_JS)();
    return host.__CONSORSOFFICE_ICONS__;
  } finally {
    globalThis.__CONSORSOFFICE_HOST_ENV__ = prev;
  }
}

const makeEl = (tag) => ({
  tagName: tag.toUpperCase(),
  tag,
  attributes: {},
  children: [],
  setAttribute(name, value) { this.attributes[name] = String(value); },
  appendChild(child) { this.children.push(child); return child; },
});
const fakeDoc = {
  createElementNS: (_ns, tag) => makeEl(tag),
  createElement: (tag) => makeEl(tag),
};

async function quickHarness() {
  const { document } = await createWorkspaceHarness({ module: "SHEET" });
  const win = document.defaultView;
  const rules = win.__CONSORSOFFICE_SHEET_RULES__;
  const createQuick = win.__CONSORSOFFICE_CREATE_SHEET_CF_QUICK_UI__;
  const kit = win.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
  const pushed = [];
  const helpCalls = [];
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
    onHelp: (kind) => helpCalls.push(kind),
  });
  return { document, win, rules, uiCtl, pushed, helpCalls, state };
}

test("PD-1086 registers reusable dialog-help, input-clear, and RefEdit SVG icons in icons.js and home.css", () => {
  const api = loadIconsApi();
  for (const name of ["dialog-help", "input-clear", "sheet-refedit", "sheet-refedit-expand"]) {
    assert.ok(api.ICONS[name], `ICONS registers ${name}`);
    const svg = api.createIcon(fakeDoc, name);
    assert.equal(svg.attributes.viewBox, "0 0 24 24", `${name} uses 24x24 viewBox`);
    assert.ok(svg.children.length >= 2, `${name} draws its expected path layers`);
  }

  // Titlebar help and input-clear follow currentColor stroke so light and dark themes adapt cleanly.
  const helpSvg = api.createIcon(fakeDoc, "dialog-help");
  assert.equal(helpSvg.attributes.stroke, "currentColor");
  const clearSvg = api.createIcon(fakeDoc, "input-clear");
  assert.equal(clearSvg.attributes.stroke, "currentColor");

  // Filled RefEdit glyphs use theme text token var(--ui-text) for crisp light/dark parity.
  const refSvg = api.createIcon(fakeDoc, "sheet-refedit");
  assert.deepEqual(refSvg.children.map((p) => p.attributes.fill), ["var(--ui-text)", "var(--ui-text)"]);
  const refExpSvg = api.createIcon(fakeDoc, "sheet-refedit-expand");
  assert.deepEqual(refExpSvg.children.map((p) => p.attributes.fill), ["var(--ui-text)", "var(--ui-text)"]);

  // Common reusable titlebar help styling lives in home.css beside .dialog-close.
  assert.match(HOME_CSS, /\.dialog-title-actions\s*\{/);
  assert.match(HOME_CSS, /\.dialog-help,\s*\.dialog-close\s*\{/);
  assert.match(HOME_CSS, /\.dialog-help\s+\.eo-icon,\s*\.dialog-close\s+\.eo-icon\s*\{/);
});

test("PD-1086 static markup and CSS align between to one row (664px), wire all 3 icons, and pass all design guards", () => {
  const html = cfqDialogHtml();
  assert.match(html, /class="dialog-title-actions"/);
  assert.match(html, /id="btn-sheet-cfq-help"[^>]*class="dialog-help"[^>]*data-icon="dialog-help"[^>]*aria-label="도움말"/);
  assert.match(html, /class="dialog-close"[^>]*data-dialog-close[^>]*data-icon="input-clear"[^>]*aria-label="닫기"/);
  for (const fieldId of ["sheet-cfq-a", "sheet-cfq-b", "sheet-cfq-text"]) {
    assert.match(html, new RegExp(`data-cfq-clear="${fieldId}"[^>]*data-icon="input-clear"[^>]*aria-label="입력 지우기"`), `${fieldId} has clear button`);
    assert.match(html, new RegExp(`data-cfq-refedit="${fieldId}"[^>]*data-icon="sheet-refedit"[^>]*aria-label="셀 범위 선택"`), `${fieldId} has RefEdit button`);
  }
  assert.match(html, /id="sheet-cfq-b-wrap"[^>]*class="sheet-cfq-input-field"/);
  assert.doesNotMatch(html, /sheet-cfq-sample|class="cfp"/, "no 123 preview box");

  // Footer stays unified 취소 -> 확인.
  const footer = html.match(/<div class="dialog-footer">([\s\S]*?)<\/div>/)?.[1] ?? "";
  assert.ok(footer.indexOf("취소") >= 0 && footer.indexOf("확인") > footer.indexOf("취소"), "footer keeps 취소 -> 확인");

  // Between uses 664px one-row layout instead of stacking into two rows, and wraps cleanly on narrow viewports.
  assert.match(SHELL, /#sheet-cfq-dialog \{ width: min\(480px, calc\(100vw - 32px\)\); \}/);
  assert.match(SHELL, /#sheet-cfq-dialog\[data-cfq-kind="between"\] \{ width: min\(664px, calc\(100vw - 32px\)\); \}/);
  assert.match(SHELL, /#sheet-cfq-dialog\[data-cfq-kind="between"\] \.sheet-cfq-main \{ flex-wrap: wrap; \}/);
  assert.doesNotMatch(SHELL, /#sheet-cfq-dialog\[data-cfq-kind="between"\] \.sheet-cfq-main \{ flex-direction: column/);
  assert.match(SHELL, /#sheet-cfq-dialog\[data-cfq-refedit\]/);
  assert.doesNotMatch(SHELL, /--cfq-(?:opt|bg|fg|bd)-/);

  assert.deepEqual(unitOutsideBoxViolations(html), []);
  assert.deepEqual(boxWidthViolations(SHELL, "shell.css", TOKENS), []);
  assert.deepEqual(boxInsetViolations(SHELL, "shell.css", TOKENS, { requireRules: false }), []);
  assert.deepEqual(labelGapViolations(SHELL, TOKENS), []);
  assert.deepEqual(stepperGeometryViolations(SHELL, "shell.css", TOKENS, { requireRules: false }), []);
  assert.deepEqual(comboCaretViolations(SHELL, "shell.css"), []);
});

test("PD-1086 runtime help ?, clear ×, and RefEdit buttons operate cleanly across variants and edge cases", async () => {
  const { document, rules, uiCtl, pushed, helpCalls } = await quickHarness();
  const dlg = document.getElementById("sheet-cfq-dialog");
  const helpBtn = document.getElementById("btn-sheet-cfq-help");
  const okBtn = document.getElementById("btn-sheet-cfq-ok");

  // 1. Greater opens pre-filled ("42"): clear button is visible, .has-value is set, help toggles and Esc clears help first.
  await uiCtl.run("quick-greater");
  assert.equal(dlg.open, true);
  const inputA = document.getElementById("sheet-cfq-a");
  const clearA = document.getElementById("btn-sheet-cfq-a-clear");
  const refA = document.getElementById("btn-sheet-cfq-a-refedit");
  const wrapA = inputA.parentElement;
  assert.equal(inputA.value, "42");
  assert.equal(clearA.hidden, false, "clear button shows when input is pre-filled");
  assert.equal(wrapA.classList.contains("has-value"), true);
  assert.equal(document.getElementById("sheet-cfq-b-wrap").hidden, true, "non-between hides b wrapper");

  // Help ? button toggle & Escape dismissal without closing dialog.
  helpBtn.click();
  assert.equal(helpBtn.getAttribute("aria-pressed"), "true");
  assert.equal(dlg.dataset.cfqHelpActive, "true");
  assert.deepEqual(helpCalls, ["greater"]);
  dlg.dispatchEvent({ type: "keydown", key: "Escape", preventDefault() {}, stopPropagation() {} });
  assert.equal(dlg.open, true, "Escape exits help mode without closing the dialog");
  assert.equal(helpBtn.getAttribute("aria-pressed"), "false");
  assert.equal(dlg.dataset.cfqHelpActive, undefined);

  // Clear × button empties input, hides itself, reverts preview and disables 확인.
  clearA.click();
  assert.equal(inputA.value, "");
  assert.equal(clearA.hidden, true, "clear button hides when input becomes empty");
  assert.equal(wrapA.classList.contains("has-value"), false);
  assert.equal(okBtn.disabled, true, "empty value disables 확인");
  assert.equal(rules.get("Sheet1").cf.length, 0, "clearing value removes live preview");

  // RefEdit collapse, Escape restore, and toggle-off active-cell insertion.
  inputA.value = "55";
  inputA.dispatchEvent({ type: "input", target: inputA, bubbles: true });
  assert.equal(clearA.hidden, false);
  refA.click();
  assert.equal(dlg.dataset.cfqRefedit, "sheet-cfq-a", "RefEdit enters collapsed pick mode");
  assert.equal(refA.getAttribute("aria-pressed"), "true");
  assert.equal(refA.dataset.icon, "sheet-refedit-expand");
  inputA.value = "999";
  dlg.dispatchEvent({ type: "keydown", key: "Escape", preventDefault() {}, stopPropagation() {} });
  assert.equal(dlg.open, true, "Escape exits RefEdit without closing the dialog");
  assert.equal(dlg.dataset.cfqRefedit, undefined);
  assert.equal(refA.dataset.icon, "sheet-refedit");
  assert.equal(inputA.value, "55", "Escape restores the pre-RefEdit value");

  // RefEdit picking a sheet cell populates an absolute formula reference (=$C$4) and expands back.
  refA.click();
  assert.equal(dlg.dataset.cfqRefedit, "sheet-cfq-a");
  const fakeCell = document.createElement("td");
  fakeCell.setAttribute("data-cell", "C4");
  const pane = document.getElementById("pane-sheet");
  pane.appendChild(fakeCell);
  fakeCell.dispatchEvent({ type: "click", target: fakeCell, bubbles: true });
  assert.equal(dlg.dataset.cfqRefedit, undefined, "picking a cell exits RefEdit collapse mode");
  assert.equal(inputA.value, "=$C$4");
  assert.equal(clearA.hidden, false);
  assert.equal(okBtn.disabled, false);
  assert.equal(rules.get("Sheet1").cf[0].a, "=$C$4");
  fakeCell.remove();

  // Toggling RefEdit off while input is empty fills the active cell ref (=$B$2).
  clearA.click();
  refA.click();
  refA.click();
  assert.equal(dlg.dataset.cfqRefedit, undefined);
  assert.equal(inputA.value, "=$B$2");

  // 2. Between opens with both a and b wrappers visible, focuses #sheet-cfq-a (not <dialog>),
  //    updates 확인 disabled state synchronously before preview debounce, supports drag range picking
  //    without letting mousedown clobber sheet selection, and yields Escape to open dropdowns.
  dlg.querySelector(".dialog-footer [data-dialog-close]").click();
  await uiCtl.run("quick-between");
  assert.equal(dlg.dataset.cfqKind, "between");
  assert.equal(document.activeElement, inputA, "opening between focuses the first value input instead of <dialog>");
  assert.equal(document.getElementById("sheet-cfq-b-wrap").hidden, false, "between shows b wrapper");
  assert.equal(document.getElementById("sheet-cfq-b").hidden, false);
  assert.equal(document.getElementById("btn-sheet-cfq-a-clear").hidden, true);
  assert.equal(document.getElementById("btn-sheet-cfq-b-clear").hidden, true);

  const inputB = document.getElementById("sheet-cfq-b");
  const refB = document.getElementById("btn-sheet-cfq-b-refedit");

  // Help active + open format dropdown: first Escape closes only the dropdown, second exits helpActive.
  const win = document.defaultView;
  const fmtSelect = document.getElementById("sheet-cfq-format-select");
  const fmtCustom = dlg.querySelector('.custom-select[data-select-id="sheet-cfq-format-select"]');
  helpBtn.click();
  assert.equal(dlg.dataset.cfqHelpActive, "true");
  win.__CONSORSOFFICE_CUSTOM_SELECT__?.openCustomSelect?.(fmtSelect);
  assert.equal(fmtCustom?.classList?.contains("open"), true, "format custom-select opens");
  document.dispatchEvent({
    type: "keydown",
    key: "Escape",
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() {},
    stopImmediatePropagation() {},
  });
  assert.equal(fmtCustom?.classList?.contains("open"), false, "first Escape closes the open format dropdown");
  assert.equal(dlg.dataset.cfqHelpActive, "true", "first Escape closes dropdown only and leaves helpActive intact");
  dlg.dispatchEvent({ type: "keydown", key: "Escape", preventDefault() {}, stopPropagation() {} });
  assert.equal(dlg.dataset.cfqHelpActive, undefined);

  // Synchronous OK-button enablement even when preview refresh is debounced via setTimeout.
  const origSetTimeout = win.setTimeout;
  const origClearTimeout = win.clearTimeout;
  const scheduled = [];
  win.setTimeout = (fn) => { scheduled.push(fn); return scheduled.length; };
  win.clearTimeout = () => {};
  try {
    inputA.value = "10";
    inputA.dispatchEvent({ type: "input", target: inputA, bubbles: true });
    assert.equal(okBtn.disabled, true, "still disabled with only lower bound filled");
    inputB.value = "50";
    inputB.dispatchEvent({ type: "input", target: inputB, bubbles: true });
    assert.equal(okBtn.disabled, false, "확인 enables synchronously before the 120ms preview timer fires");
  } finally {
    win.setTimeout = origSetTimeout;
    win.clearTimeout = origClearTimeout;
  }

  // RefEdit drag picking (mousedown D4 -> mouseover B2 -> mouseup B2) writes normalized range =$B$2:$D$4,
  // registers capture-phase mousedown on #pane-sheet, cancels default, and blocks downstream listeners.
  const cellD4 = document.createElement("td");
  cellD4.setAttribute("data-cell", "D4");
  const cellB2 = document.createElement("td");
  cellB2.setAttribute("data-cell", "B2");
  pane.appendChild(cellD4);
  pane.appendChild(cellB2);
  let captureRegistered = false;
  const origPaneAdd = pane.addEventListener.bind(pane);
  pane.addEventListener = (type, fn, opts) => {
    if (type === "mousedown" && (opts === true || opts?.capture === true)) captureRegistered = true;
    return origPaneAdd(type, fn, opts);
  };
  try {
    refB.click();
  } finally {
    pane.addEventListener = origPaneAdd;
  }
  assert.equal(dlg.dataset.cfqRefedit, "sheet-cfq-b");
  assert.equal(captureRegistered, true, "RefEdit binds capture-phase mousedown on #pane-sheet");
  let leakedSameTarget = false;
  let leakedAncestor = false;
  const sameTargetProbe = () => { leakedSameTarget = true; };
  const ancestorProbe = () => { leakedAncestor = true; };
  pane.addEventListener("mousedown", sameTargetProbe);
  pane.parentElement?.addEventListener?.("mousedown", ancestorProbe);
  const notCanceled = cellD4.dispatchEvent({ type: "mousedown", button: 0, target: cellD4, bubbles: true });
  assert.equal(notCanceled, false, "RefEdit capture mousedown cancels default event");
  assert.equal(leakedSameTarget, false, "RefEdit stops immediate propagation on #pane-sheet");
  assert.equal(leakedAncestor, false, "RefEdit stops propagation before ancestor grid/document listeners");
  cellB2.dispatchEvent({ type: "mouseover", target: cellB2, bubbles: true });
  document.dispatchEvent({ type: "mouseup", target: cellB2, bubbles: true, preventDefault() {}, stopPropagation() {} });
  assert.equal(dlg.dataset.cfqRefedit, undefined, "mouseup finishes RefEdit drag");
  assert.equal(inputB.value, "=$B$2:$D$4", "dragged range is normalized to top-left:bottom-right absolute ref");
  pane.removeEventListener("mousedown", sameTargetProbe);
  pane.parentElement?.removeEventListener?.("mousedown", ancestorProbe);
  cellD4.remove();
  cellB2.remove();

  // Closing the dialog directly while RefEdit is active tears down RefEdit cleanly without re-opening modal.
  refB.click();
  assert.equal(dlg.dataset.cfqRefedit, "sheet-cfq-b");
  dlg.querySelector(".dialog-close").click();
  assert.equal(dlg.open, false, "closing while RefEdit is active closes dialog without modal reopen");
  assert.equal(dlg.dataset.cfqRefedit, undefined, "closing clears RefEdit state");
  await uiCtl.run("quick-between");
  inputA.value = "10";
  inputA.dispatchEvent({ type: "input", target: inputA, bubbles: true });

  // Toggling RefEdit off on empty b fills active cell ref (=$B$2) and applies cleanly.
  document.getElementById("btn-sheet-cfq-b-clear").click();
  refB.click();
  assert.equal(dlg.dataset.cfqRefedit, "sheet-cfq-b");
  refB.click();
  assert.equal(inputB.value, "=$B$2");
  assert.equal(document.getElementById("btn-sheet-cfq-b-clear").hidden, false);
  assert.equal(okBtn.disabled, false);

  okBtn.click();
  await flushAsyncTurns();
  assert.equal(dlg.open, false);
  assert.equal(pushed.length, 1);
  assert.equal(rules.get("Sheet1").cf[0].op, "between");
  assert.equal(rules.get("Sheet1").cf[0].a, "10");
  assert.equal(rules.get("Sheet1").cf[0].b, "=$B$2");
});

test("PD-1086 registers policy, vacant 1085, kit classes, parity doc, and shard weight", () => {
  assert.match(POLICY, /^## PD-1086: /m);
  assert.match(POLICY, /- \*\*Decision \(`PD-1086`\)\*\*/);
  assert.match(POLICY, /scripts\/test-webui-sheet-cfq-pd1086\.mjs/);
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1085), true, "vacant number 1085 is reserved");
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1086), false, "PD-1086 is used, not vacant");
  assert.ok(Number.isFinite(WEIGHTS["test-webui-sheet-cfq-pd1086.mjs"]) && WEIGHTS["test-webui-sheet-cfq-pd1086.mjs"] >= 1);

  assert.match(DESIGN_SYS, /\.dialog-help/);
  assert.match(DESIGN_SYS, /\.sheet-cfq-input-field/);
  assert.match(DESIGN_SYS, /\.dialog-input-clear/);
  assert.match(DESIGN_SYS, /\.dialog-refedit-btn/);
  assert.match(DESIGN_SYS, /PD-1086/);

  assert.match(PARITY, /PD-1086/);
  assert.match(PARITY, /dialog-help/);
  assert.match(PARITY, /sheet-refedit/);
  assert.match(PARITY, /input-clear/);
  assert.match(PARITY, /664×135/);
});
