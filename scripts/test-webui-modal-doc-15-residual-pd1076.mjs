import test from "node:test";
import assert from "node:assert/strict";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createRunHarness, p } from "./test-support/doc-run-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";

// PD-1076: a section's three-or-more-column block renders its per-column gaps as separate grid tracks inside a
// section wrapper, keeps editing/undo/save attributes, and releases the wrapper when the block returns to two columns.

const TWIPS_PER_MM = 1440 / 25.4;
const twips = (mm) => Math.round(mm * TWIPS_PER_MM);
const gapPx = (mm) => Math.round(twips(mm) / 15);
const colsApiOf = (h) => h.host.__CONSORSOFFICE_DOC_WORD_COLUMNS__;
const blocksOf = (h) => h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(h.editor);
const wrapsOf = (h) => Array.from(h.editor.children).filter((el) => el.dataset.eoColSection !== undefined);
const sectionArgs = (extra = {}) => ({
  document: null,
  editor: null,
  runs: { currentRange: () => null, withUndo: (fn) => fn() },
  count: 3,
  gap: 720,
  sep: false,
  narrow: "none",
  widthsMm: [40, 60, 50],
  gapsMm: [5, 6, 7],
  applyTo: "section",
  ...extra,
});

test("section blocks render each gap as its own grid track and keep block placement across adds and deletes", async () => {
  const h = await createRunHarness([p("가"), p("나"), p("다"), p("라")]);
  const api = colsApiOf(h);
  const [p1, p2, p3, p4] = h.editor.children;
  p3.dataset.eoSectionBreak = "nextPage";
  const env = { document: h.document, editor: h.editor, runs: { currentRange: () => null, withUndo: (fn) => fn() } };
  assert.equal(api.setColumns(env, sectionArgs({ applyTo: "point" })), true);
  assert.equal(p4.dataset.eoCols, undefined);
  const wrap = wrapsOf(h)[0];
  assert.ok(wrap, "the three-column section is wrapped in a grid container");
  assert.equal(wrap.dataset.eoColSection, "3");
  const expected = [twips(40), twips(60), twips(50)].map((w) => w + "fr");
  assert.equal(
    wrap.style.gridTemplateColumns,
    `${expected[0]} ${gapPx(5)}px ${expected[1]} ${gapPx(6)}px ${expected[2]}`,
    "each between-column gap gets its own fixed track"
  );
  assert.equal(wrap.style.columnGap, "0px");
  assert.deepEqual(Array.from(wrap.children, (el) => el === p1 || el === p2 || el === p3), [true, true, true]);
  assert.deepEqual(Array.from(wrap.children, (el) => [el.style.gridColumn, el.style.gridRow]), [
    ["1", "1"],
    ["3", "1"],
    ["5", "1"],
  ]);
  assert.deepEqual(api.flowBlocks(h.editor).slice(0, 4), [p1, p2, p3, p4]);
  assert.equal(h.editor.querySelector("[data-eo-col-section] > p").dataset.eoColWidths, [40, 60, 50].map(twips).join(","));
  assert.equal(h.editor.querySelector("[data-eo-col-section] > p").dataset.eoColGaps, [5, 6, 7].map(twips).join(","));

  // A new block added inside the section joins the grid, keeps the section's width/gap metadata and wraps to its own row.
  const added = h.document.createElement("p");
  added.textContent = "새 블록";
  wrap.insertBefore(added, p2);
  api.sync(h.editor);
  assert.equal(added.dataset.eoColWidths, [40, 60, 50].map(twips).join(","), "a block added to the section inherits the section columns");
  assert.equal(added.dataset.eoColGaps, [5, 6, 7].map(twips).join(","));
  assert.deepEqual(Array.from(wrap.children, (el) => [el.style.gridColumn, el.style.gridRow]), [
    ["1", "1"],
    ["3", "1"],
    ["5", "1"],
    ["1", "2"],
  ]);

  // Removing a block re-places the remaining ones without leaving a wrapper when the last one leaves.
  added.remove();
  api.sync(h.editor);
  assert.deepEqual(Array.from(wrap.children, (el) => [el.style.gridColumn, el.style.gridRow]), [
    ["1", "1"],
    ["3", "1"],
    ["5", "1"],
  ]);
  assert.equal(blocksOf(h).length, 4);
  assert.deepEqual(blocksOf(h)[0].columns.gapsTwips, [5, 6, 7].map(twips));

  // Switching the section back to two columns releases the grid wrapper and clears the per-gap attributes.
  assert.equal(api.setColumns(env, sectionArgs({ count: 2, widthsMm: undefined, gapsMm: undefined })), true);
  assert.equal(wrapsOf(h).length, 0);
  assert.equal(h.editor.children[1].dataset.eoColWidths, undefined);
  assert.equal(h.editor.children[1].dataset.eoColColumns, undefined);
  assert.equal(h.editor.children[1].style.columnCount, "2");
});

test("section grid wrappers survive a DOM snapshot restore and a section break ending the wrapper stays a page start", async () => {
  const h = await createRunHarness([p("첫째"), p("둘째"), p("셋째"), p("넷째")]);
  const api = colsApiOf(h);
  const env = { document: h.document, editor: h.editor, runs: { currentRange: () => null, withUndo: (fn) => fn() } };
  h.editor.children[2].dataset.eoSectionBreak = "nextPage";
  assert.equal(api.setColumns(env, sectionArgs()), true);
  const wrap = wrapsOf(h)[0];
  assert.equal(wrap.dataset.eoColTailBreak, "nextPage", "the wrapper mirrors the section break its last block carries");
  const utils = h.host.__CONSORSOFFICE_SHEET_UTILS__;
  const saved = utils.serializeDomChildren(h.editor);
  utils.restoreDomChildren(h.editor, saved, h.document);
  assert.equal(wrapsOf(h).length, 1, "the wrapper is part of the serialized document");
  api.sync(h.editor);
  assert.equal(wrapsOf(h).length, 1, "sync keeps the restored wrapper and re-applies its tracks");
  assert.match(wrapsOf(h)[0].style.gridTemplateColumns, /^\d+fr \d+px \d+fr \d+px \d+fr$/);
  assert.equal(blocksOf(h).length, 4);
});

test("PD-1076 policy entry, design/parity docs and vacant numbers are registered", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const { KNOWN_VACANT_PD_NUMBERS } = await import("./policy-decisions-contract.mjs");
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
  const policy = read("docs/policy-decisions.md");
  assert.match(policy, /^## PD-1076: /m);
  assert.match(policy, /- \*\*Decision \(`PD-1076`\)\*\*/);
  assert.match(policy, /scripts\/test-webui-modal-doc-15-residual-pd1076\.mjs/);
  assert.match(read("docs/design-system.md"), /PD-1076/);
  assert.match(read("docs/parity/doc.md"), /PD-1076/);
  const weights = JSON.parse(read("scripts/node-test-weights.json"));
  assert.ok(weights["test-webui-modal-doc-15-residual-pd1076.mjs"] >= 1);
  for (let n = 1067; n <= 1075; n += 1) {
    const used = new RegExp(`^## PD-${n}: `, "m").test(policy);
    assert.equal(KNOWN_VACANT_PD_NUMBERS.has(n), !used, `PD-${n} vacancy matches its policy section`);
  }
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1076), false);
});
