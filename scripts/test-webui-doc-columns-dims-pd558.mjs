import test from "node:test";
import assert from "node:assert/strict";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { createRunHarness, rangeOf, p } from "./test-support/doc-run-harness.mjs";

// PD-558: the document window's 단 dialog edits the individual width and gap of three or more columns in a
// 너비 및 간격 table, and 적용 대상 offers 이 지점부터 (a continuous section break at the active paragraph).

const TWIPS_PER_MM = 1440 / 25.4;
const twips = (mm) => Math.round(mm * TWIPS_PER_MM);
const byId = (h, id) => h.document.getElementById(id);
const meta = (h) => h.host.__CONSORSOFFICE_SAVE_DOC_META__.collectDocAnnotations(h.editor);
const blocksOf = (h) => h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(h.editor);
const run = async (h, cmd) => {
  h.userClick(studioItem(h.document, cmd));
  await flushAsyncTurns(8);
};
const click = async (h, id) => {
  h.userClick(byId(h, id));
  await flushAsyncTurns(8);
};
const setValue = (h, id, value) => {
  const el = byId(h, id);
  el.value = value;
  el.dispatchEvent({ type: "input", target: el });
  el.dispatchEvent({ type: "change", target: el });
};
const caretIn = async (h, block) => {
  const node = block.childNodes.find((n) => n.nodeType === 3) ?? block;
  h.selection.addRange(rangeOf(node, 0, node, 0));
  h.document.dispatchEvent({ type: "selectionchange" });
  await flushAsyncTurns(10);
};

test("three columns edit each width and gap in the 너비 및 간격 table and apply to the document", async () => {
  const h = await createRunHarness([p("가"), p("나"), p("다")]);
  await run(h, "layout-columns");
  assert.equal(byId(h, "doc-columns-dialog").open, true);
  assert.equal(byId(h, "doc-col-dims").hidden, true, "one column hides the table");
  setValue(h, "doc-col-count", "2");
  assert.equal(byId(h, "doc-col-dims").hidden, true, "two columns keep the two width fields");
  assert.equal(byId(h, "doc-col-widths-row").hidden, false);
  setValue(h, "doc-col-count", "3");
  assert.equal(byId(h, "doc-col-dims").hidden, false);
  assert.equal(byId(h, "doc-col-gap-row").hidden, true, "the single gap field gives way to the table");
  assert.equal(byId(h, "doc-col-widths-row").hidden, true);
  assert.equal(byId(h, "doc-col-dims").querySelector("legend").textContent, "너비 및 간격");
  const heads = Array.from(byId(h, "doc-col-dims-table").querySelectorAll("th"), (th) => th.textContent);
  assert.deepEqual(heads, ["", "너비", "간격"]);
  assert.equal(byId(h, "doc-col-dims-body").children.length, 12);
  assert.equal(byId(h, "doc-col-dims-body").children[3].hidden, true);
  assert.equal(byId(h, "doc-col-dims-body").children[2].hidden, false);

  setValue(h, "doc-col-width-1", "55");
  setValue(h, "doc-col-width-2", "70");
  setValue(h, "doc-col-width-3", "90");
  setValue(h, "doc-col-spacing-1", "8");
  setValue(h, "doc-col-spacing-2", "10");
  setValue(h, "doc-col-spacing-3", "5");
  byId(h, "doc-col-sep").checked = true;
  await click(h, "btn-doc-col-ok");

  assert.equal(byId(h, "doc-columns-dialog").open, false);
  assert.equal(h.editor.style.columnCount, "3");
  assert.equal(h.editor.dataset.eoColColumns, "3");
  assert.equal(h.editor.style.gridTemplateColumns, "55fr 30px 70fr 38px 90fr");
  assert.equal(h.editor.style.columnGap, "0px");
  assert.equal(h.editor.style.getPropertyValue("--col-w1"), "55fr");
  assert.equal(h.editor.style.getPropertyValue("--col-w3"), "90fr");
  assert.deepEqual(Array.from(h.editor.children, (el) => [el.style.gridColumn, el.style.gridRow]), [
    ["1", "1"],
    ["3", "1"],
    ["5", "1"],
  ]);
  assert.match(h.editor.style.columnRule, /^1px solid/);
  const saved = meta(h);
  assert.deepEqual(saved.docColumnWidths, [55, 70, 90].map(twips));
  assert.deepEqual(saved.docColumnGaps, [8, 10, 5].map(twips));
  assert.equal(saved.docColumnGap, twips(8));
  const cols = h.host.__CONSORSOFFICE_DOC_WORD_COLUMNS__.columnsOf(h.editor);
  assert.deepEqual(cols.widthsMm, [55, 70, 90]);
  assert.deepEqual(cols.gapsMm, [8, 10, 5]);
});

test("이 지점부터 starts a continuous section at the caret paragraph and applies the table dimensions forward", async () => {
  const h = await createRunHarness([p("첫째"), p("둘째"), p("셋째"), p("넷째")]);
  const [p1, p2, p3, p4] = h.editor.children;
  p3.dataset.eoSectionBreak = "nextPage";
  await caretIn(h, p2);
  await run(h, "layout-columns");
  setValue(h, "doc-col-count", "3");
  const applyTo = byId(h, "doc-col-apply-to");
  assert.deepEqual(Array.from(applyTo.querySelectorAll("option"), (o) => [o.value, o.textContent]), [
    ["whole", "문서 전체"],
    ["point", "이 지점부터"],
    ["section", "이 구역"],
  ]);
  applyTo.value = "point";
  setValue(h, "doc-col-width-1", "45");
  setValue(h, "doc-col-width-2", "50");
  setValue(h, "doc-col-width-3", "60");
  setValue(h, "doc-col-spacing-1", "8");
  setValue(h, "doc-col-spacing-2", "8");
  setValue(h, "doc-col-spacing-3", "8");
  await click(h, "btn-doc-col-ok");

  assert.equal(p1.dataset.eoSectionBreak, "continuous", "the paragraph before the caret ends the preceding section continuously");
  assert.equal(p1.dataset.eoCols, undefined);
  const widths = [45, 50, 60].map(twips).join(",");
  const gaps = [8, 8, 8].map(twips).join(",");
  for (const block of [p2, p3]) {
    assert.equal(block.dataset.eoCols, "3,0," + twips(8));
    assert.equal(block.dataset.eoColWidths, widths);
    assert.equal(block.dataset.eoColGaps, gaps);
  }
  assert.equal(p3.dataset.eoSectionBreak, "nextPage", "a later section break stays");
  assert.equal(p4.dataset.eoCols, undefined);
  assert.equal(p4.dataset.eoSectionBreak, undefined);
  const blocks = blocksOf(h);
  assert.deepEqual(blocks[1].columns, { count: 3, equal: false, gapTwips: twips(8), widthsTwips: [45, 50, 60].map(twips), gapsTwips: [8, 8, 8].map(twips) });
  assert.deepEqual(blocks[2].columns, blocks[1].columns);
  assert.equal(blocks[3].columns, undefined);

  h.userClick(studioItem(h.document, "studio-undo"));
  await flushAsyncTurns(8);
  const restored = h.editor.children;
  assert.equal(restored[0].dataset.eoSectionBreak, undefined, "one undo step takes back the new section and the columns");
  assert.equal(restored[1].dataset.eoCols, undefined);
  assert.equal(restored[1].dataset.eoColWidths, undefined);
  assert.equal(restored[2].dataset.eoSectionBreak, "nextPage");
});

test("이 구역 applies the table dimensions only to the caret's section and the table refuses out-of-range values", async () => {
  const h = await createRunHarness([p("앞 구역"), p("본 구역 첫"), p("본 구역 둘")]);
  const [p1, p2, p3] = h.editor.children;
  p1.dataset.eoSectionBreak = "continuous";
  await caretIn(h, p2);
  await run(h, "layout-columns");
  setValue(h, "doc-col-count", "3");
  setValue(h, "doc-col-width-1", "5");
  await click(h, "btn-doc-col-ok");
  assert.match(byId(h, "doc-col-status").textContent, /단 너비/);
  assert.equal(byId(h, "doc-columns-dialog").open, true);
  assert.equal(p2.dataset.eoCols, undefined);
  setValue(h, "doc-col-width-1", "44");
  setValue(h, "doc-col-width-2", "46");
  setValue(h, "doc-col-width-3", "48");
  setValue(h, "doc-col-spacing-1", "10");
  setValue(h, "doc-col-spacing-2", "10");
  setValue(h, "doc-col-spacing-3", "10");
  byId(h, "doc-col-spacing-2").value = "999";
  await click(h, "btn-doc-col-ok");
  assert.match(byId(h, "doc-col-status").textContent, /간격/);
  assert.equal(byId(h, "doc-columns-dialog").open, true);
  setValue(h, "doc-col-spacing-2", "10");
  byId(h, "doc-col-apply-to").value = "section";
  await click(h, "btn-doc-col-ok");
  assert.equal(p1.dataset.eoCols, undefined);
  for (const block of [p2, p3]) {
    assert.equal(block.dataset.eoCols, "3,0," + twips(10));
    assert.equal(block.dataset.eoColWidths, [44, 46, 48].map(twips).join(","));
  }
  assert.deepEqual(blocksOf(h)[1].columns, { count: 3, equal: false, gapTwips: twips(10), widthsTwips: [44, 46, 48].map(twips), gapsTwips: [10, 10, 10].map(twips) });
  assert.equal(blocksOf(h)[0].columns, undefined);
});

test("the table dimensions survive a section block's save and open data attributes", async () => {
  const h = await createRunHarness([p("문단")]);
  const colsApi = h.host.__CONSORSOFFICE_DOC_WORD_COLUMNS__;
  const block = h.editor.children[0];
  const api = colsApi;
  const runs = { currentRange: () => null, withUndo: (fn) => fn() };
  assert.equal(api.setColumns({ document: h.document, editor: h.editor, runs }, { count: 3, gap: 720, sep: true, narrow: "none", widthsMm: [40, 50, 60], gapsMm: [5, 6, 7], applyTo: "section" }), true);
  assert.equal(block.dataset.eoCols, "3,0," + twips(5));
  assert.equal(block.dataset.eoColWidths, [40, 50, 60].map(twips).join(","));
  assert.equal(block.dataset.eoColGaps, [5, 6, 7].map(twips).join(","));
  assert.equal(block.dataset.eoColColumns, "3");
  assert.equal(block.style.gridTemplateColumns, `${twips(40)}fr ${twips(50)}fr ${twips(60)}fr`);
  assert.equal(api.setColumns({ document: h.document, editor: h.editor, runs }, { count: 2, gap: 720, sep: false, narrow: "none", applyTo: "section" }), true);
  assert.equal(block.dataset.eoColWidths, undefined, "returning to two columns clears the table dimensions");
  assert.equal(block.dataset.eoColColumns, undefined);
});

test("four columns show only their rows in the twelve-row table and save every width and gap", async () => {
  const h = await createRunHarness([p("가"), p("나")]);
  await run(h, "layout-columns");
  setValue(h, "doc-col-count", "4");
  const rows = byId(h, "doc-col-dims-body").children;
  assert.equal(rows.length, 12);
  assert.deepEqual(Array.from(rows, (tr) => tr.hidden), [false, false, false, false, ...Array(8).fill(true)]);
  for (const [i, w, g] of [[1, 31.5, 4.2], [2, 44, 5], [3, 52.5, 6.3], [4, 61, 7]]) {
    setValue(h, "doc-col-width-" + i, String(w));
    setValue(h, "doc-col-spacing-" + i, String(g));
  }
  await click(h, "btn-doc-col-ok");
  assert.equal(h.editor.style.columnCount, "4");
  assert.equal(h.editor.style.gridTemplateColumns, "31.5fr 16px 44fr 19px 52.5fr 24px 61fr");
  assert.equal(h.editor.style.columnGap, "0px");
  assert.equal(h.editor.style.getPropertyValue("--col-w4"), "61fr");
  const widthsTwips = [31.5, 44, 52.5, 61].map(twips);
  const gapsTwips = [4.2, 5, 6.3, 7].map(twips);
  const saved = meta(h);
  assert.deepEqual(saved.docColumnWidths, widthsTwips);
  assert.deepEqual(saved.docColumnGaps, gapsTwips);
  assert.equal(blocksOf(h)[0].columns, undefined, "whole-document columns live in the document meta, not a section block");
  assert.deepEqual(h.host.__CONSORSOFFICE_DOC_WORD_COLUMNS__.columnsOf(h.editor).widthsMm, [31.5, 44, 52.5, 61]);
});

test("이 지점부터 at the first paragraph keeps later and preceding section break kinds", async () => {
  const h = await createRunHarness([p("첫째"), p("둘째"), p("셋째")]);
  const [p1, p2, p3] = h.editor.children;
  p3.dataset.eoSectionBreak = "evenPage";
  await caretIn(h, p1);
  await run(h, "layout-columns");
  setValue(h, "doc-col-count", "3");
  setValue(h, "doc-col-width-1", "40");
  setValue(h, "doc-col-width-2", "42");
  setValue(h, "doc-col-width-3", "44");
  setValue(h, "doc-col-spacing-1", "6");
  setValue(h, "doc-col-spacing-2", "6");
  setValue(h, "doc-col-spacing-3", "6");
  byId(h, "doc-col-apply-to").value = "point";
  await click(h, "btn-doc-col-ok");
  for (const block of [p1, p2, p3]) {
    assert.equal(block.dataset.eoColWidths, [40, 42, 44].map(twips).join(","));
  }
  assert.equal(p1.dataset.eoSectionBreak, undefined, "there is no preceding block to break");
  assert.equal(p3.dataset.eoSectionBreak, "evenPage", "the later section break keeps its kind");

  const h2 = await createRunHarness([p("앞"), p("본"), p("끝")]);
  const [q1, q2, q3] = h2.editor.children;
  q1.dataset.eoSectionBreak = "nextPage";
  await caretIn(h2, q2);
  await run(h2, "layout-columns");
  setValue(h2, "doc-col-count", "3");
  byId(h2, "doc-col-apply-to").value = "point";
  await click(h2, "btn-doc-col-ok");
  assert.equal(q1.dataset.eoSectionBreak, "nextPage", "a break already before the caret keeps its kind");
  assert.equal(q1.dataset.eoCols, undefined);
  assert.equal(q2.dataset.eoCols, "3,1,720");
  assert.equal(q3.dataset.eoCols, q2.dataset.eoCols);
});

test("width and gap boxes show mm inside the stepper box and step from the buttons beside it", async () => {
  const h = await createRunHarness([p("가")]);
  await run(h, "layout-columns");
  setValue(h, "doc-col-count", "2");
  const checkBox = (id) => {
    const input = byId(h, id);
    const box = input.parentNode;
    assert.equal(box.classList.contains("eo-stepper"), true, id + " sits in the stepper box");
    const children = Array.from(box.children);
    const unit = children.find((el) => el.classList.contains("dialog-unit"));
    assert.equal(unit?.textContent, "mm", id + " keeps mm in the box");
    assert.equal(children.indexOf(unit), children.indexOf(input) + 1, id + " has mm right after the number");
    const buttons = Array.from(box.querySelectorAll(".eo-stepper-button"));
    assert.equal(buttons.length, 2, id + " has the two step buttons beside the box");
    assert.equal(children[children.length - 1].classList.contains("eo-stepper-buttons"), true);
    return { input, box, unit, buttons };
  };
  for (const id of ["doc-col-gap", "doc-col-w1", "doc-col-w2"]) checkBox(id);
  const gap = checkBox("doc-col-gap");
  gap.input.value = "7";
  h.userClick(gap.buttons[0]);
  assert.equal(gap.input.value, "7.1", "the gap steps by 0.1");
  h.userClick(gap.buttons[1]);
  assert.equal(gap.input.value, "7", "and back");
  assert.equal(gap.input.value, "7", "the unit is not part of the number");
  const w1 = checkBox("doc-col-w1");
  w1.input.value = "40";
  h.userClick(w1.buttons[0]);
  assert.equal(w1.input.value, "40.5", "the width steps by 0.5");

  setValue(h, "doc-col-count", "3");
  for (const id of ["doc-col-width-1", "doc-col-spacing-1", "doc-col-width-3", "doc-col-spacing-3"]) checkBox(id);
  const width = checkBox("doc-col-width-1");
  width.input.value = "40";
  h.userClick(width.buttons[0]);
  assert.equal(width.input.value, "40.5", "a table width row steps by 0.5");
  const spacing = checkBox("doc-col-spacing-1");
  spacing.input.value = "7";
  const seen = [];
  for (const type of ["input", "change"]) spacing.input.addEventListener(type, () => seen.push(type));
  h.userClick(spacing.buttons[0]);
  assert.equal(spacing.input.value, "7.1", "a table gap row steps by 0.1 and tells the dialog");
  assert.deepEqual(seen, ["input", "change"]);
  spacing.input.value = "999";
  h.userClick(spacing.buttons[1]);
  assert.equal(spacing.input.value, "88.1", "the step stays within the gap bound");
});
