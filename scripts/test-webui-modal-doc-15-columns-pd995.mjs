import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { createRunHarness, rangeOf, p } from "./test-support/doc-run-harness.mjs";
import { readText } from "./test-support/read-text.mjs";
import { boxWidthViolations, styleRules } from "./design-guard.mjs";
import { designDocViolations, readTokenMap, resolveToken, tokenPx } from "./design-tokens.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";

// PD-995 / PD-999: DOC columns dialog (#doc-columns-dialog) reworked to the reference structure:
// five equal-size 38x40 neutral-line preset SVGs with blue-border-only selection, columns stepper +
// line-between check, visible width-and-spacing table + equal-column-width check alongside live preview,
// apply-to combo + start-new-column check, and unified Cancel/OK footer (PD-999).

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI = (name) => readText(path.join(REPO, "crates/consorsoffice-app/ui", name));
const TOKENS = UI("tokens.css");
const SHELL = UI("shell.css");
const HTML = UI("index.html");
const DESIGN_SYSTEM = readText(path.join(REPO, "docs/design-system.md"));
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const PARITY = readText(path.join(REPO, "docs/parity/doc.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));

const byId = (h, id) => h.document.getElementById(id);
const fire = (el, type = "change") => el.dispatchEvent(new Event(type, { bubbles: true }));
const setVal = (h, id, value) => {
  const el = byId(h, id);
  el.value = value;
  fire(el, "input");
  fire(el, "change");
};
const run = async (h, cmd) => {
  h.userClick(studioItem(h.document, cmd));
  await flushAsyncTurns(8);
};
const click = async (h, id) => {
  h.userClick(byId(h, id));
  await flushAsyncTurns(8);
};
const caretIn = async (h, block) => {
  const node = block.childNodes.find((n) => n.nodeType === 3) ?? block;
  h.selection.addRange(rangeOf(node, 0, node, 0));
  h.document.dispatchEvent({ type: "selectionchange" });
  await flushAsyncTurns(8);
};

test("PD-995 preset icons use equal 38x40 neutral-line SVGs with blue-border-only selection and zero blue lines", () => {
  const tokens = readTokenMap(TOKENS);
  assert.equal(tokenPx(tokens, "--modal-col-preset-width"), 38);
  assert.equal(tokenPx(tokens, "--modal-col-preset-height"), 40);
  assert.equal(tokenPx(tokens, "--modal-col-preset-select-inset"), 3);
  assert.equal(tokenPx(tokens, "--modal-col-preset-select-border"), 2);
  assert.equal(tokenPx(tokens, "--modal-col-ws-scroll-height"), 112);
  assert.equal(tokens.get("--modal-col-preset-page"), "var(--color-border-dark)");
  assert.equal(tokens.get("--modal-col-preset-line"), "var(--color-text)");
  assert.equal(resolveToken(tokens, "--modal-col-preset-page"), "#b4b4b4");
  assert.equal(resolveToken(tokens, "--modal-col-preset-line"), "#333333");
  assert.equal(TOKENS.includes("#3d6ec9"), false, "no blue preset line color remains");

  const start = HTML.indexOf('<dialog id="doc-columns-dialog"');
  const end = HTML.indexOf("</dialog>", start);
  const dialogHtml = HTML.slice(start, end);
  const svgs = [...dialogHtml.matchAll(/<label class="icon-radio-card doc-col-preset"[\s\S]*?<svg([^>]*)>([\s\S]*?)<\/svg>[\s\S]*?<span class="icon-radio-text">([^<]+)<\/span>/g)];
  assert.equal(svgs.length, 5);
  assert.deepEqual(svgs.map((m) => m[3]), ["하나", "둘", "셋", "왼쪽", "오른쪽"]);
  for (const [, attrs, inner, label] of svgs) {
    assert.match(attrs, /width="38"/, `${label} width 38`);
    assert.match(attrs, /height="40"/, `${label} height 40`);
    assert.match(attrs, /viewBox="0 0 38 40"/, `${label} viewBox 0 0 38 40`);
    assert.match(inner, /<rect class="doc-col-preset-page" x="0\.5" y="0\.5" width="37" height="39"/, `${label} page outline`);
    const pathMatch = /<path class="doc-col-preset-lines" d="([^"]+)"/.exec(inner);
    assert.ok(pathMatch, `${label} has neutral text line path`);
    const ys = new Set([...pathMatch[1].matchAll(/M\d+(?:\.\d+)? (\d+(?:\.\d+)?)H/g)].map((m) => m[1]));
    assert.equal(ys.size, 11, `${label} draws 11 horizontal text lines`);
  }

  const rules = styleRules(SHELL);
  const selectedIcon = rules.find((r) => r.selector.trim() === "#doc-columns-dialog .doc-col-preset.selected .icon-radio-icon");
  assert.equal(selectedIcon, undefined, "selection does not paint a background fill or resize the icon container");
  const selectedRing = rules.find((r) => r.selector.trim() === "#doc-columns-dialog .doc-col-preset.selected .icon-radio-icon::after");
  assert.ok(selectedRing, "selection draws an inset blue border ring only");
  assert.ok(selectedRing.declarations.some(([p, v]) => p === "border" && v.includes("var(--color-primary)")));
  assert.deepEqual(boxWidthViolations(SHELL, "shell.css", TOKENS), []);
  assert.deepEqual(designDocViolations(DESIGN_SYSTEM, TOKENS), []);
});

test("너비와 간격 table reflects 1/2/3/4 columns, hides blank units, enforces 단 너비 동일 and applies edits to document layout", async () => {
  const h = await createRunHarness([p("첫째"), p("둘째"), p("셋째")]);
  await run(h, "layout-columns");
  const wsRows = byId(h, "doc-col-ws-body").children;
  assert.equal(wsRows.length, 12);

  // 1 column: 3 rows shown, row 1 active & locked, rows 2-3 blank & disabled with hidden mm unit.
  assert.deepEqual(Array.from(wsRows, (tr) => tr.hidden), [false, false, false, ...Array(9).fill(true)]);
  assert.equal(byId(h, "doc-col-equal-width").checked, true);
  assert.equal(byId(h, "doc-col-equal-width").disabled, true);
  assert.equal(byId(h, "doc-col-ws-num-1").textContent, "1:");
  assert.equal(byId(h, "doc-col-ws-width-1").disabled, true);
  assert.equal(byId(h, "doc-col-ws-spacing-1").value, "");
  assert.equal(byId(h, "doc-col-ws-spacing-1").disabled, true);
  assert.equal(byId(h, "doc-col-ws-spacing-1").closest(".eo-stepper").querySelector(".dialog-unit").hidden, true);
  assert.equal(byId(h, "doc-col-ws-num-2").textContent, "");
  assert.equal(byId(h, "doc-col-ws-width-2").closest(".eo-stepper").querySelector(".dialog-unit").hidden, true);

  // Switch to 2 columns (equal): row 1 width+spacing enabled, row 2 width locked mirror & spacing blank, row 3 blank.
  byId(h, "doc-col-preset-two").checked = true;
  fire(byId(h, "doc-col-preset-two"));
  assert.equal(byId(h, "doc-col-equal-width").checked, true);
  assert.equal(byId(h, "doc-col-equal-width").disabled, false);
  assert.equal(byId(h, "doc-col-ws-width-1").disabled, false);
  assert.equal(byId(h, "doc-col-ws-spacing-1").disabled, false);
  assert.equal(byId(h, "doc-col-ws-width-2").disabled, true);
  assert.equal(byId(h, "doc-col-ws-width-2").value, byId(h, "doc-col-ws-width-1").value);
  assert.equal(byId(h, "doc-col-ws-spacing-2").value, "");
  assert.equal(byId(h, "doc-col-ws-spacing-2").disabled, true);

  // Editing spacing-1 in equal mode updates gap & equal width and applies to real layout.
  setVal(h, "doc-col-ws-spacing-1", "10");
  assert.equal(byId(h, "doc-col-ws-width-2").value, byId(h, "doc-col-ws-width-1").value);
  assert.equal(byId(h, "doc-col-gap").value, "10");

  // Uncheck 단 너비 동일 and set unequal 2-column widths -> applies asymmetric grid layout.
  byId(h, "doc-col-equal-width").checked = false;
  fire(byId(h, "doc-col-equal-width"));
  assert.equal(byId(h, "doc-col-ws-width-2").disabled, false);
  setVal(h, "doc-col-ws-width-1", "45");
  setVal(h, "doc-col-ws-width-2", "105");
  assert.equal(byId(h, "doc-col-preset-left").checked, true, "narrow left width syncs the 왼쪽 preset");
  await click(h, "btn-doc-col-ok");

  assert.equal(byId(h, "doc-columns-dialog").open, false);
  assert.equal(h.editor.style.columnCount, "2");
  assert.equal(h.editor.dataset.eoColNarrow, "first");
  assert.equal(h.editor.style.getPropertyValue("--col-w1"), "45fr");
  assert.equal(h.editor.style.getPropertyValue("--col-w2"), "105fr");
  assert.equal(h.editor.style.columnGap, "38px");

  // Reopen, switch to 3 columns unequal, edit widths & spacings -> applies gridTemplateColumns and meta.
  await run(h, "layout-columns");
  assert.equal(byId(h, "doc-col-equal-width").checked, false);
  assert.equal(byId(h, "doc-col-ws-width-1").value, "45");
  assert.equal(byId(h, "doc-col-ws-width-2").value, "105");
  setVal(h, "doc-col-count", "4");
  assert.deepEqual(Array.from(wsRows, (tr) => tr.hidden), [false, false, false, false, ...Array(8).fill(true)]);
  setVal(h, "doc-col-count", "3");
  byId(h, "doc-col-equal-width").checked = false;
  fire(byId(h, "doc-col-equal-width"));
  setVal(h, "doc-col-ws-width-1", "40");
  setVal(h, "doc-col-ws-width-2", "60");
  setVal(h, "doc-col-ws-width-3", "50");
  setVal(h, "doc-col-ws-spacing-1", "6");
  setVal(h, "doc-col-ws-spacing-2", "8");
  await click(h, "btn-doc-col-ok");

  assert.equal(h.editor.style.columnCount, "3");
  assert.equal(h.editor.dataset.eoColColumns, "3");
  assert.equal(h.editor.style.gridTemplateColumns, "40fr 23px 60fr 30px 50fr");
  assert.equal(h.editor.style.columnGap, "0px");
  const cols = h.host.__CONSORSOFFICE_DOC_WORD_COLUMNS__.columnsOf(h.editor);
  assert.deepEqual(cols.widthsMm, [40, 60, 50]);
  assert.deepEqual(cols.gapsMm, [6, 8, 8]);
  assert.deepEqual(Array.from(h.editor.children, (el) => [el.style.gridColumn, el.style.gridRow]), [
    ["1", "1"],
    ["3", "1"],
    ["5", "1"],
  ]);
});

test("visible width/spacing validation refuses out-of-range edits and cancel leaves document untouched", async () => {
  const h = await createRunHarness([p("가")]);
  await run(h, "layout-columns");
  byId(h, "doc-col-preset-two").checked = true;
  fire(byId(h, "doc-col-preset-two"));
  setVal(h, "doc-col-ws-width-1", "5");
  await click(h, "btn-doc-col-ok");
  assert.equal(byId(h, "doc-columns-dialog").open, true);
  assert.match(byId(h, "doc-col-status").textContent, /단 너비/);
  assert.equal(h.editor.style.columnCount, "");

  setVal(h, "doc-col-ws-width-1", "70");
  setVal(h, "doc-col-ws-spacing-1", "999");
  await click(h, "btn-doc-col-ok");
  assert.equal(byId(h, "doc-columns-dialog").open, true);
  assert.match(byId(h, "doc-col-status").textContent, /간격/);

  // Empty spacing string must be rejected rather than coerced to 0mm via Number("").
  setVal(h, "doc-col-ws-spacing-1", "");
  await click(h, "btn-doc-col-ok");
  assert.equal(byId(h, "doc-columns-dialog").open, true);
  assert.match(byId(h, "doc-col-status").textContent, /간격/);
  assert.equal(h.editor.style.columnCount, "");

  // Clicking the already-selected preset restores a valid default gap and clears stale validation error text.
  await click(h, "doc-col-preset-two");
  assert.equal(byId(h, "doc-col-status").textContent, "");
  assert.equal(byId(h, "doc-col-ws-spacing-1").value, "12.7");

  await click(h, "btn-doc-col-cancel");
  assert.equal(byId(h, "doc-columns-dialog").open, false);
  assert.equal(h.editor.style.columnCount, "");
});

test("count round-trips, newly revealed unequal rows, and equal-width unequal-spacing reopens stay consistent", async () => {
  const h = await createRunHarness([p("첫째"), p("둘째")]);

  // 1. Left preset -> count 3 -> count 2 must keep doc-col-narrow synced with the visible 50/100 widths.
  await run(h, "layout-columns");
  byId(h, "doc-col-preset-left").checked = true;
  fire(byId(h, "doc-col-preset-left"));
  setVal(h, "doc-col-count", "3");
  setVal(h, "doc-col-count", "2");
  assert.equal(byId(h, "doc-col-equal-width").checked, false);
  assert.equal(byId(h, "doc-col-ws-width-1").value, "50");
  assert.equal(byId(h, "doc-col-ws-width-2").value, "100");
  assert.equal(byId(h, "doc-col-narrow").value, "first");
  assert.equal(byId(h, "doc-col-preset-left").checked, true);
  await click(h, "btn-doc-col-ok");
  assert.equal(h.editor.dataset.eoColNarrow, "first");
  assert.equal(h.editor.style.getPropertyValue("--col-w1"), "50fr");
  assert.equal(h.editor.style.getPropertyValue("--col-w2"), "100fr");

  // 2. Increasing count from 3 to 4 in unequal mode initializes newly revealed row 4 to 4-col default, not 1-col 159.2mm.
  const h2 = await createRunHarness([p("하나")]);
  await run(h2, "layout-columns");
  byId(h2, "doc-col-preset-three").checked = true;
  fire(byId(h2, "doc-col-preset-three"));
  byId(h2, "doc-col-equal-width").checked = false;
  fire(byId(h2, "doc-col-equal-width"));
  setVal(h2, "doc-col-ws-width-1", "50");
  setVal(h2, "doc-col-count", "4");
  assert.equal(byId(h2, "doc-col-ws-width-1").value, "50");
  assert.equal(byId(h2, "doc-col-ws-width-4").value, "30.3");
  await click(h2, "btn-doc-col-cancel");

  // 3. Reopening a 3-column document with equal widths but unequal spacings keeps 단 너비 동일 unchecked and preserves both gaps.
  await run(h2, "layout-columns");
  byId(h2, "doc-col-preset-three").checked = true;
  fire(byId(h2, "doc-col-preset-three"));
  byId(h2, "doc-col-equal-width").checked = false;
  fire(byId(h2, "doc-col-equal-width"));
  setVal(h2, "doc-col-ws-spacing-1", "5");
  setVal(h2, "doc-col-ws-spacing-2", "15");
  await click(h2, "btn-doc-col-ok");
  await run(h2, "layout-columns");
  assert.equal(byId(h2, "doc-col-equal-width").checked, false);
  assert.equal(byId(h2, "doc-col-ws-spacing-1").value, "5");
  assert.equal(byId(h2, "doc-col-ws-spacing-2").value, "15");
  assert.equal(byId(h2, "doc-col-ws-spacing-2").disabled, false);

  // Toggling 단 너비 동일 ON when row 1 spacing is cleared falls back to a valid gap instead of 0 or NaN.
  setVal(h2, "doc-col-ws-spacing-1", "");
  byId(h2, "doc-col-equal-width").checked = true;
  fire(byId(h2, "doc-col-equal-width"));
  assert.equal(byId(h2, "doc-col-ws-spacing-1").value, "12.7");
  await click(h2, "btn-doc-col-cancel");
});

test("새 단 시작 enables only for 이 지점부터, inserts column break on apply, and preview reflects separator and scope", async () => {
  const h = await createRunHarness([p("첫째"), p("둘째"), p("셋째")]);
  const [p1, p2] = h.editor.children;
  await caretIn(h, p2);
  await run(h, "layout-columns");

  const startNew = byId(h, "doc-col-start-new");
  const applyTo = byId(h, "doc-col-apply-to");
  assert.equal(startNew.disabled, true);
  assert.equal(startNew.checked, false);

  byId(h, "doc-col-preset-two").checked = true;
  fire(byId(h, "doc-col-preset-two"));
  byId(h, "doc-col-sep").checked = true;
  fire(byId(h, "doc-col-sep"));
  assert.equal(byId(h, "doc-col-pv-cols").querySelectorAll(".doc-col-pv-rule").length, 1, "preview draws vertical separator line");

  applyTo.value = "section";
  fire(applyTo);
  assert.equal(startNew.disabled, true, "이 구역 keeps 새 단 시작 disabled");
  assert.ok(byId(h, "doc-col-pv-cols").querySelectorAll(".doc-col-pv-line-muted").length >= 8, "section scope previews muted surrounding text");

  applyTo.value = "point";
  fire(applyTo);
  assert.equal(startNew.disabled, false, "이 지점부터 enables 새 단 시작");
  startNew.checked = true;
  fire(startNew);
  await click(h, "btn-doc-col-ok");

  assert.equal(p1.dataset.eoSectionBreak, "continuous");
  assert.equal(p2.dataset.eoColBreak, "1", "새 단 시작 marks the starting paragraph with a column break");
  assert.match(p2.dataset.eoCols, /^2,1,/);
});

test("PD-999 footer uses 취소→확인 DOM/tab order while preserving default 확인 focus and Enter submit", async () => {
  const h = await createRunHarness([p("가"), p("나")]);
  await run(h, "layout-columns");
  const dlg = byId(h, "doc-columns-dialog");
  const cancelBtn = byId(h, "btn-doc-col-cancel");
  const okBtn = byId(h, "btn-doc-col-ok");

  // 1. DOM order: 취소 -> 확인, primary class remains on 확인, data-dialog-close remains on 취소.
  const footerBtns = Array.from(dlg.querySelectorAll(".dialog-footer .dialog-btn"));
  assert.deepEqual(footerBtns.map((b) => b.id), ["btn-doc-col-cancel", "btn-doc-col-ok"]);
  assert.deepEqual(footerBtns.map((b) => b.textContent.trim()), ["취소", "확인"]);
  assert.equal(cancelBtn.classList.contains("dialog-btn-primary"), false);
  assert.equal(cancelBtn.hasAttribute("data-dialog-close"), true);
  assert.equal(okBtn.classList.contains("dialog-btn-primary"), true);

  // 2. Default focus on open stays on 확인 (#btn-doc-col-ok).
  assert.equal(h.document.activeElement?.id, "btn-doc-col-ok");

  // 3. Tab order visits 취소 before 확인, Shift+Tab moves back to 취소, and Tab past 확인 wraps to dialog-close.
  const pressKey = (target, key, extra = {}) => {
    const ev = {
      type: "keydown",
      key,
      target,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      isComposing: false,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() {},
      ...extra,
    };
    h.document.dispatchEvent(ev);
    if (!ev.defaultPrevented && target && target !== h.document) {
      if (target.dispatchEvent(ev) === false) ev.defaultPrevented = true;
    }
    return ev;
  };
  cancelBtn.focus();
  assert.equal(h.document.activeElement?.id, "btn-doc-col-cancel");
  pressKey(cancelBtn, "Tab");
  assert.equal(h.document.activeElement?.id, "btn-doc-col-ok", "Tab from 취소 lands on 확인");
  pressKey(okBtn, "Tab", { shiftKey: true });
  assert.equal(h.document.activeElement?.id, "btn-doc-col-cancel", "Shift+Tab from 확인 returns to 취소");
  pressKey(cancelBtn, "Tab");
  pressKey(okBtn, "Tab");
  assert.equal(h.document.activeElement?.classList?.contains("dialog-close"), true, "Tab past 확인 wraps to dialog close");

  // 4. Enter inside an input still submits via 확인 (.dialog-btn-primary) and applies changes.
  byId(h, "doc-col-preset-two").checked = true;
  fire(byId(h, "doc-col-preset-two"));
  const countInput = byId(h, "doc-col-count");
  countInput.focus();
  const inputEnter = pressKey(countInput, "Enter");
  await flushAsyncTurns(8);
  assert.equal(inputEnter.defaultPrevented, true, "Enter in input is intercepted and routed to primary 확인");
  assert.equal(dlg.open, false);
  assert.equal(h.editor.style.columnCount, "2");

  // 5. Reopen: Enter on default-focused 확인 and on 취소 must not be swallowed by shell-chrome,
  //    Enter on 취소 must not submit via 확인, and Escape closes without applying edits.
  await run(h, "layout-columns");
  assert.equal(h.document.activeElement?.id, "btn-doc-col-ok");
  setVal(h, "doc-col-count", "3");
  const okEnter = pressKey(okBtn, "Enter");
  assert.equal(okEnter.defaultPrevented, false, "Enter on 확인 button leaves native button activation intact");
  cancelBtn.focus();
  const cancelEnter = pressKey(cancelBtn, "Enter");
  await flushAsyncTurns(8);
  assert.equal(cancelEnter.defaultPrevented, false, "Enter on 취소 button leaves native button activation intact");
  assert.equal(h.editor.style.columnCount, "2", "Enter on 취소 button must not invoke primary 확인 handler");
  const escEv = pressKey(cancelBtn, "Escape");
  await flushAsyncTurns(8);
  assert.equal(escEv.defaultPrevented, true, "Escape is handled by dialog chrome");
  assert.equal(dlg.open, false, "Escape closes dialog");
  assert.equal(h.editor.style.columnCount, "2", "Escape leaves editor unchanged");
});

test("단 preview geometry keeps every column, including the first column top, inside the page and viewBox", async () => {
  const h = await createRunHarness([p("가"), p("나")]);
  await run(h, "layout-columns");
  const configs = [
    { preset: "one", applyTo: "whole" },
    { preset: "two", applyTo: "whole" },
    { preset: "two", applyTo: "whole", sep: true },
    { preset: "three", applyTo: "whole", sep: true },
    { preset: "left", applyTo: "whole", sep: true },
    { preset: "right", applyTo: "whole", sep: true },
    { count: "4", applyTo: "whole", sep: true },
    { count: "12", applyTo: "whole", sep: true },
    { preset: "three", applyTo: "point", sep: true },
    { preset: "three", applyTo: "section", sep: true },
  ];
  for (const cfg of configs) {
    if (cfg.preset) {
      const preset = byId(h, "doc-col-preset-" + cfg.preset);
      preset.checked = true;
      fire(preset);
      preset.click();
    }
    if (cfg.count) setVal(h, "doc-col-count", cfg.count);
    byId(h, "doc-col-sep").checked = Boolean(cfg.sep);
    fire(byId(h, "doc-col-sep"));
    const apply = byId(h, "doc-col-apply-to");
    apply.value = cfg.applyTo;
    fire(apply);

    const page = byId(h, "doc-col-pv-page");
    const px = Number(page.getAttribute("x"));
    const py = Number(page.getAttribute("y"));
    const pw = Number(page.getAttribute("width"));
    const ph = Number(page.getAttribute("height"));
    const svg = byId(h, "doc-col-preview").querySelector("svg");
    const vb = svg.getAttribute("viewBox").split(" ").map(Number);
    const lines = Array.from(byId(h, "doc-col-pv-cols").querySelectorAll("line"), (el) => ({
      cls: el.getAttribute("class"),
      x1: Number(el.getAttribute("x1")), y1: Number(el.getAttribute("y1")),
      x2: Number(el.getAttribute("x2")), y2: Number(el.getAttribute("y2")),
    }));
    assert.ok(lines.length > 0, `${JSON.stringify(cfg)} paints preview lines`);
    for (const l of lines) {
      for (const x of [l.x1, l.x2]) assert.ok(x >= px && x <= px + pw, `${JSON.stringify(cfg)} x ${x} stays inside the page`);
      for (const y of [l.y1, l.y2]) assert.ok(y >= py && y <= py + ph, `${JSON.stringify(cfg)} y ${y} stays inside the page`);
      for (const x of [l.x1, l.x2]) assert.ok(x >= vb[0] && x <= vb[0] + vb[2], `${JSON.stringify(cfg)} x ${x} stays inside the viewBox`);
      for (const y of [l.y1, l.y2]) assert.ok(y >= vb[1] && y <= vb[1] + vb[3], `${JSON.stringify(cfg)} y ${y} stays inside the viewBox`);
    }
    const columns = new Map();
    for (const l of lines.filter((line) => line.cls === "doc-col-pv-line")) {
      if (!columns.has(l.x1)) columns.set(l.x1, []);
      columns.get(l.x1).push(l);
    }
    const tops = [...columns.entries()].sort((a, b) => a[0] - b[0]).map(([, ls]) => Math.min(...ls.map((l) => l.y1)));
    assert.ok(tops.length >= 1, `${JSON.stringify(cfg)} draws at least one column`);
    assert.ok(tops[0] > py + 10, `${JSON.stringify(cfg)} first column top ${tops[0]} is not clipped at the page top ${py}`);
    assert.ok(tops.every((top) => top === tops[0]), `${JSON.stringify(cfg)} every column starts on the same top line`);
  }
  await click(h, "btn-doc-col-cancel");
});

test("PD-995 and PD-999 policy entries, parity row, design-system, weights and vacant numbers are registered", () => {
  assert.match(POLICY, /^## PD-995: /m);
  assert.match(POLICY, /- \*\*Decision \(`PD-995`\)\*\*/);
  assert.match(POLICY, /^## PD-999: /m);
  assert.match(POLICY, /- \*\*Decision \(`PD-999`\)\*\*/);
  assert.match(POLICY, /scripts\/test-webui-modal-doc-15-columns-pd995\.mjs/);
  assert.match(PARITY, /\| 레이아웃 ▸ 페이지 설정 \| 단 ▸ 하나·둘·셋·왼쪽·오른쪽·기타 단 \|[^\n]*PD-995[^\n]*PD-999[^\n]*`취소`→`확인`/);
  assert.match(DESIGN_SYSTEM, /PD-999[^\n]*`취소`→`확인`/);
  assert.ok(Number.isFinite(WEIGHTS["test-webui-modal-doc-15-columns-pd995.mjs"]) && WEIGHTS["test-webui-modal-doc-15-columns-pd995.mjs"] >= 1);
  for (let n = 968; n <= 994; n += 1) {
    const used = new RegExp(`^## PD-${n}: `, "m").test(POLICY);
    assert.equal(KNOWN_VACANT_PD_NUMBERS.has(n), !used, `PD-${n} vacancy matches its policy section`);
  }
  for (const used of [991, 992, 994]) assert.equal(KNOWN_VACANT_PD_NUMBERS.has(used), false, `PD-${used} is used, not vacant`);  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(995), false, "PD-995 is used, not vacant");
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(999), false, "PD-999 is used, not vacant");
});
