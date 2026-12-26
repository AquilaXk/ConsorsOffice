import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { createRunHarness, p } from "./test-support/doc-run-harness.mjs";
import { readText } from "./test-support/read-text.mjs";
import { designDocViolations, readTokenMap, tokenPx } from "./design-tokens.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";

// PD-1066: close the modal-doc-15 columns dialog follow-ups. Document-wide three-or-more-column layouts render
// each between-column gap in its own grid track instead of one average column-gap, and the apply-to combo keeps
// the shared toolbar trigger rule instead of a per-dialog override.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI = (name) => readText(path.join(REPO, "crates/consorsoffice-app/ui", name));
const TOKENS = UI("tokens.css");
const SHELL = UI("shell.css");
const DESIGN_SYSTEM = readText(path.join(REPO, "docs/design-system.md"));
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const PARITY = readText(path.join(REPO, "docs/parity/doc.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));

const TWIPS_PER_MM = 1440 / 25.4;
const twips = (mm) => Math.round(mm * TWIPS_PER_MM);
const gapPx = (mm) => Math.round(twips(mm) / 15) + "px";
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

test("PD-1066 three-or-more-column document grid renders each between-column gap track and places every block", async () => {
  const h = await createRunHarness([p("가"), p("나"), p("다"), p("라")]);
  await run(h, "layout-columns");
  setVal(h, "doc-col-count", "3");
  if (byId(h, "doc-col-equal-width").checked) {
    byId(h, "doc-col-equal-width").checked = false;
    fire(byId(h, "doc-col-equal-width"));
  }
  for (const [i, w, g] of [[1, 40, 6], [2, 60, 18], [3, 50, 18]]) {
    setVal(h, "doc-col-ws-width-" + i, String(w));
    if (i < 3) setVal(h, "doc-col-ws-spacing-" + i, String(g));
  }
  await click(h, "btn-doc-col-ok");

  assert.equal(h.editor.dataset.eoColColumns, "3");
  assert.equal(h.editor.style.gridTemplateColumns, `40fr ${gapPx(6)} 60fr ${gapPx(18)} 50fr`);
  assert.equal(h.editor.style.columnGap, "0px");
  assert.deepEqual(Array.from(h.editor.children, (el) => [el.style.gridColumn, el.style.gridRow]), [
    ["1", "1"],
    ["3", "1"],
    ["5", "1"],
    ["1", "2"],
  ]);
  const cols = h.host.__CONSORSOFFICE_DOC_WORD_COLUMNS__.columnsOf(h.editor);
  assert.deepEqual(cols.widthsMm, [40, 60, 50]);
  assert.deepEqual(cols.gapsMm, [6, 18, 18]);
  const saved = h.host.__CONSORSOFFICE_SAVE_DOC_META__.collectDocAnnotations(h.editor);
  assert.deepEqual(saved.docColumnGaps, [6, 18, 18].map(twips));

  // Returning to two columns clears the gap tracks and explicit placement.
  h.host.__CONSORSOFFICE_DOC_WORD_COLUMNS__.setColumns(
    { document: h.document, editor: h.editor, runs: { currentRange: () => null, withUndo: (fn) => fn() } },
    { count: 2, gap: 720, sep: false, narrow: "none", applyTo: "whole" }
  );
  assert.equal(h.editor.dataset.eoColColumns, undefined);
  assert.equal(h.editor.style.gridTemplateColumns, "");
  assert.equal(h.editor.style.columnGap, "48px");
  for (const child of h.editor.children) {
    assert.equal(child.style.gridColumn, "");
    assert.equal(child.style.gridRow, "");
  }
});

test("PD-1066 saved per-gap arrays keep distinct gaps when reopened through setColumns and sync", async () => {
  const h = await createRunHarness([p("문단")]);
  const api = h.host.__CONSORSOFFICE_DOC_WORD_COLUMNS__;
  const runs = { currentRange: () => null, withUndo: (fn) => fn() };
  assert.equal(api.setColumns({ document: h.document, editor: h.editor, runs }, {
    count: 3, gap: twips(6), sep: false, narrow: "none",
    widthsMm: [40, 60, 50], gapsMm: [6, 18, 18], applyTo: "whole",
  }), true);
  assert.equal(h.editor.style.gridTemplateColumns, `40fr ${gapPx(6)} 60fr ${gapPx(18)} 50fr`);
  api.sync(h.editor);
  assert.equal(h.editor.style.gridTemplateColumns, `40fr ${gapPx(6)} 60fr ${gapPx(18)} 50fr`);
  assert.equal(h.editor.style.columnGap, "0px");
});

test("PD-1066 combo trigger has no per-dialog override and the shared rule keeps the modal inset", () => {
  const tokens = readTokenMap(TOKENS);
  assert.equal(tokenPx(tokens, "--control-padding-x"), 9);
  assert.equal(TOKENS.includes("--modal-doc15-"), false, "temporary modal-doc15 tokens stay retired");
  assert.equal(/#doc-columns-dialog\s+\.custom-select-(?:trigger|value|arrow|sizer)/.test(SHELL), false);
  assert.match(SHELL, /PD-1066/);
  assert.deepEqual(designDocViolations(DESIGN_SYSTEM, TOKENS), []);
});

test("PD-1066 policy entry, parity row, design-system and vacant numbers are registered", () => {
  assert.match(POLICY, /^## PD-1066: /m);
  assert.match(POLICY, /- \*\*Decision \(`PD-1066`\)\*\*/);
  assert.match(POLICY, /scripts\/test-webui-modal-doc-15-complete-pd1066\.mjs/);
  assert.match(DESIGN_SYSTEM, /PD-1066/);
  assert.match(PARITY, /PD-1066/);
  assert.ok(Number.isFinite(WEIGHTS["test-webui-modal-doc-15-complete-pd1066.mjs"]) && WEIGHTS["test-webui-modal-doc-15-complete-pd1066.mjs"] >= 1);
  for (let n = 1034; n <= 1065; n += 1) {
    const used = new RegExp(`^## PD-${n}: `, "m").test(POLICY);
    assert.equal(KNOWN_VACANT_PD_NUMBERS.has(n), !used, `PD-${n} vacancy matches its policy section`);
  }
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1066), false, "PD-1066 is used, not vacant");
});
