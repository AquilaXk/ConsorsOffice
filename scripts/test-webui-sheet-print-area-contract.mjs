import assert from "node:assert/strict";
import test from "node:test";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { makeFixtureFile, pickFile } from "./test-support/fixture-files.mjs";
import { switchModule, studioItem } from "./test-support/modules.mjs";

// The print area and print titles (PD-213): setting and clearing them, range validation within the sheet bounds,
// keeping each sheet's setup across a switch, and saving and reopening the page JSON.

const AREA_MESSAGE = "인쇄 영역이 올바르지 않습니다 (예: A1:D10, F15)";
const ROWS_MESSAGE = "반복할 행이 올바르지 않습니다 (예: 1:2)";
const COLS_MESSAGE = "반복할 열이 올바르지 않습니다 (예: A:B)";

async function openBook(sheets = null) {
  const harness = await createWorkspaceHarness();
  const { document, userClick, host } = harness;
  switchModule(document, "SHEET");
  await flushAsyncTurns();
  if (sheets) {
    await pickFile(document, makeFixtureFile("인쇄.xlsx", { sheets }), 60);
    await flushAsyncTurns(15);
  }
  const viewport = document.getElementById("sheet-viewport");
  viewport.clientHeight = 520;
  viewport.clientWidth = 960;
  const act = async (name) => {
    userClick(document.querySelector(`.md-item[data-sheet-act="${name}"]`));
    await flushAsyncTurns(20);
  };
  const field = (id) => document.getElementById("sp-" + id);
  const fire = (el) => el.dispatchEvent({ type: "change", target: el, bubbles: true });
  const type = (id, value) => {
    field(id).value = String(value);
    fire(field(id));
  };
  const dialog = () => document.getElementById("sheet-page-dialog");
  const apply = async () => {
    document.getElementById("btn-sheet-page-apply").click();
    await flushAsyncTurns(20);
  };
  const tab = async (name) => {
    const button = document.querySelector(`#sheet-tab-bar .sheet-tab-btn[data-sheet-tab="${name}"]`);
    assert.ok(button, name);
    userClick(button);
    await flushAsyncTurns(20);
  };
  return {
    ...harness,
    act,
    field,
    fire,
    type,
    dialog,
    apply,
    tab,
    core: host.__CONSORSOFFICE_SHEET_PAGE_CORE__,
    layout: host.__CONSORSOFFICE_SHEET_LAYOUT__,
    status: () => document.getElementById("sp-status").textContent,
    feedback: () => document.getElementById("status-command-feedback").textContent,
  };
}

test("print areas and repeated lines validate to the sheet bounds and damaged input is refused", async () => {
  const { core } = await openBook([{ name: "Sheet1", cells: [{ ref: "A1", raw: "x" }] }]);
  assert.deepEqual(core.parseRanges("$a$1:$B$2 ; c3"), ["A1:B2", "C3"], "marks, case and separators are normalised");
  assert.deepEqual(core.parseRanges("B2:A1"), ["A1:B2"], "inverted corners make the same rectangle");
  assert.deepEqual(core.parseRanges("A1:XFD1048576"), ["A1:XFD1048576"], "the last cell is inside the sheet");
  const sixtyFour = Array.from({ length: 64 }, (_, i) => "A" + (i + 1)).join(", ");
  assert.equal(core.parseRanges(sixtyFour).length, 64);
  assert.equal(core.parseRanges(sixtyFour + ", B1"), null, "a 65th area is refused");
  for (const bad of ["A1:", ":B2", "A1::B2", "B2:A1:C3", "A1:B2:C3", "A0", "A1048577", "XFE1", "1:2", "A", 123, {}, ["A1"], true]) {
    assert.equal(core.parseRanges(bad), null, String(bad));
  }
  assert.deepEqual(core.parseRanges(""), []);
  assert.deepEqual(core.parseRanges(null), []);
  assert.deepEqual(core.parseRanges(undefined), []);

  assert.deepEqual(core.parseLines("1:256", "row"), [1, 256]);
  assert.deepEqual(core.parseLines("1048576", "row"), [1048576, 1048576], "the last row is inside the sheet");
  assert.deepEqual(core.parseLines("$A$:$BL$", "col"), [1, 64]);
  assert.deepEqual(core.parseLines("XFD", "col"), [16384, 16384], "the last column is inside the sheet");
  for (const [text, kind] of [
    ["0:2", "row"], ["3:2", "row"], ["1:257", "row"], ["1:1048577", "row"], ["1:2:3", "row"],
    ["A:BM", "col"], ["XFE", "col"], ["1", "col"], ["A64", "col"], ["B:A:C", "col"],
    [12, "row"], [{}, "col"], [["A"], "col"], [true, "row"],
  ]) {
    assert.equal(core.parseLines(text, kind), null, `${kind} ${String(text)}`);
  }
  assert.deepEqual(core.parseLines("", "row"), []);
  assert.deepEqual(core.parseLines(undefined, "col"), []);

  assert.equal(core.linesText([1, 256], "row"), "1:256");
  assert.equal(core.linesText([1, 64], "col"), "A:BL");
  for (const run of [{}, [0, 2], ["1", "2"], [3, 2], [1, 1048577], [1, 2, 3]]) {
    assert.equal(core.linesText(run, "row"), "", JSON.stringify(run));
  }
  assert.equal(core.linesText([1, 16385], "col"), "");

  assert.deepEqual(core.areaBoxes(null), []);
  assert.deepEqual(core.areaBoxes({ printArea: "A1" }), []);
  assert.deepEqual(
    core.areaBoxes({ printArea: [7, null, "A1:B2", "B4:A3", "A1:B2:C3", "$C$1:$D$2"] }),
    [{ r1: 1, c1: 1, r2: 2, c2: 2 }, { r1: 3, c1: 1, r2: 4, c2: 2 }, { r1: 1, c1: 3, r2: 2, c2: 4 }],
    "bad entries and chained colons are left out and inverted corners are sorted"
  );
  const damaged = core.toFields({ scale: 5, printArea: { A1: 1 }, headerFooter: 3, margins: "wide" });
  assert.equal(damaged.area, "");
  assert.equal(damaged.fit, false);
  assert.equal(damaged.percent, 100);
  assert.equal(core.toFields({ printArea: ["A1:B2", 7, null] }).area, "A1:B2");
  assert.match(core.fromFields(null, null).error, /여백/);
  assert.match(core.fromFields({ area: {}, margins: "wide" }, null).error, /인쇄 영역/);
  assert.match(core.fromFields({ area: "", rows: "", cols: "", margins: { top: 1 } }, null).error, /여백/);

  const defaults = core.toFields(null);
  assert.deepEqual(core.fromFields({ ...defaults, area: "A1:XFD1048576" }, null).page.printArea, ["A1:XFD1048576"]);
  assert.deepEqual(core.fromFields({ ...defaults, rows: "1048576:1048576", cols: "XFD" }, null).page, {
    paper: 9,
    titleRows: [1048576, 1048576],
    titleCols: [16384, 16384],
  });
});

test("the dialog sets and clears a sheet's print area and repeated lines and keeps its other settings", async () => {
  const t = await openBook([
    { name: "Sheet1", cells: [{ ref: "A1", raw: "x" }], page: { landscape: true } },
  ]);
  await t.act("page-setup");
  t.document.querySelector('#sheet-page-dialog [data-sp-tab="sheet"]').click();
  t.type("print-area", "a1:c4, e1");
  t.type("title-rows", "1:2");
  t.type("title-cols", "A:B");
  await t.apply();
  assert.equal(t.dialog().open, false);
  assert.deepEqual(t.layout.pageOf("Sheet1"), {
    landscape: true,
    paper: 9,
    printArea: ["A1:C4", "E1"],
    titleRows: [1, 2],
    titleCols: [1, 2],
  });

  await t.act("page-setup");
  assert.equal(t.field("print-area").value, "A1:C4, E1");
  assert.equal(t.field("title-rows").value, "1:2");
  assert.equal(t.field("title-cols").value, "A:B");
  t.type("print-area", "");
  t.type("title-rows", "");
  t.type("title-cols", "");
  await t.apply();
  assert.deepEqual(t.layout.pageOf("Sheet1"), { landscape: true, paper: 9 }, "empty fields clear the area and the repeated lines");
  t.userClick(studioItem(t.document, "studio-undo"));
  await flushAsyncTurns(20);
  assert.deepEqual(t.layout.pageOf("Sheet1"), {
    landscape: true,
    paper: 9,
    printArea: ["A1:C4", "E1"],
    titleRows: [1, 2],
    titleCols: [1, 2],
  }, "clearing the fields was one undo step");
});

test("the 인쇄 영역 set and clear commands keep the other page settings and undo one step at a time", async () => {
  const t = await openBook([
    { name: "Sheet1", cells: [{ ref: "A1", raw: "x" }], page: { landscape: true, titleRows: [1, 2], titleCols: [2, 3] } },
  ]);
  await t.act("print-area-set");
  assert.deepEqual(t.layout.pageOf("Sheet1"), {
    landscape: true,
    titleRows: [1, 2],
    titleCols: [2, 3],
    printArea: ["A1"],
  });
  assert.equal(t.feedback(), "인쇄 영역 설정 A1");
  await t.act("print-area-clear");
  assert.deepEqual(t.layout.pageOf("Sheet1"), {
    landscape: true,
    titleRows: [1, 2],
    titleCols: [2, 3],
  }, "해제 removes only the print area");
  assert.equal(t.feedback(), "인쇄 영역 해제");
  t.userClick(studioItem(t.document, "studio-undo"));
  await flushAsyncTurns(20);
  assert.deepEqual(t.layout.pageOf("Sheet1").printArea, ["A1"]);
  t.userClick(studioItem(t.document, "studio-undo"));
  await flushAsyncTurns(20);
  assert.equal(t.layout.pageOf("Sheet1")?.printArea, undefined, "the set command was its own undo step");
});

test("wrong ranges keep the dialog open with their message and leave the sheet alone", async () => {
  const t = await openBook([
    { name: "Sheet1", cells: [{ ref: "A1", raw: "x" }], page: { printArea: ["B2:C3"], titleRows: [2, 2] } },
  ]);
  for (const [id, value, message] of [
    ["print-area", "A1:", AREA_MESSAGE],
    ["print-area", "A1:B2:C3", AREA_MESSAGE],
    ["print-area", "A1:XFE1", AREA_MESSAGE],
    ["print-area", Array.from({ length: 65 }, (_, i) => "A" + (i + 1)).join(","), AREA_MESSAGE],
    ["title-rows", "0:2", ROWS_MESSAGE],
    ["title-rows", "1:257", ROWS_MESSAGE],
    ["title-rows", "1:1048577", ROWS_MESSAGE],
    ["title-cols", "A:BM", COLS_MESSAGE],
    ["title-cols", "XFE", COLS_MESSAGE],
  ]) {
    await t.act("page-setup");
    t.field(id).value = value;
    await t.apply();
    assert.equal(t.dialog().open, true, `${id} ${value}`);
    assert.equal(t.status(), message, `${id} ${value}`);
    assert.deepEqual(t.layout.pageOf("Sheet1"), { printArea: ["B2:C3"], titleRows: [2, 2] });
    t.dialog().close();
  }
});

test("a sheet switch closes the page setup dialog and never applies the old sheet's fields to the new sheet", async () => {
  const one = { printArea: ["B2:C3"], titleRows: [1, 1] };
  const two = { printArea: ["D4:E5"], titleRows: [2, 2], titleCols: [2, 3] };
  const t = await openBook([
    { name: "표1", cells: [{ ref: "A1", raw: "1" }], page: one },
    { name: "표2", cells: [{ ref: "A1", raw: "2" }], page: two },
  ]);
  await t.act("page-setup");
  assert.equal(t.dialog().open, true);
  assert.equal(t.field("print-area").value, "B2:C3");
  assert.equal(t.field("title-rows").value, "1");
  t.type("print-area", "A1:A2");
  t.type("title-rows", "3:4");
  await t.tab("표2");
  assert.equal(t.dialog().open, false, "the sheet switch closes the dialog");
  assert.deepEqual(t.layout.pageOf("표1"), one, "the dialog's edits were not applied on the switch");
  assert.deepEqual(t.layout.pageOf("표2"), two, "the new sheet keeps its own setup");

  await t.act("page-setup");
  assert.equal(t.field("print-area").value, "D4:E5");
  assert.equal(t.field("title-rows").value, "2");
  assert.equal(t.field("title-cols").value, "B:C");
  await t.tab("표1");
  assert.equal(t.dialog().open, false);
  assert.deepEqual(t.layout.pageOf("표1"), one);
  assert.deepEqual(t.layout.pageOf("표2"), two);

  await t.act("page-setup");
  assert.equal(t.dialog().open, true);
  switchModule(t.document, "DOC");
  await flushAsyncTurns(10);
  assert.equal(t.dialog().open, false, "leaving the sheet module closes the dialog");
  switchModule(t.document, "SHEET");
  await flushAsyncTurns(10);
  assert.equal(t.dialog().open, false);
  assert.deepEqual(t.layout.pageOf("표1"), one);
  assert.deepEqual(t.layout.pageOf("표2"), two);
});

test("each sheet keeps its own print area and repeated lines across commands and switches", async () => {
  const t = await openBook([
    { name: "표1", cells: [{ ref: "A1", raw: "1" }], page: { printArea: ["B2:C3"], titleRows: [1, 1] } },
    { name: "표2", cells: [{ ref: "A1", raw: "2" }], page: { printArea: ["D4:E5"], titleCols: [2, 3] } },
  ]);
  await t.tab("표2");
  await t.act("print-area-clear");
  assert.deepEqual(t.layout.pageOf("표2"), { titleCols: [2, 3] });
  assert.deepEqual(t.layout.pageOf("표1"), { printArea: ["B2:C3"], titleRows: [1, 1] });
  await t.act("print-area-set");
  assert.deepEqual(t.layout.pageOf("표2"), { titleCols: [2, 3], printArea: ["A1"] });
  await t.tab("표1");
  assert.deepEqual(t.layout.pageOf("표1"), { printArea: ["B2:C3"], titleRows: [1, 1] });
});

test("print areas and repeated lines survive the save payload and reopen per sheet", async () => {
  const full = {
    landscape: true, paper: 8, margins: { left: 500, right: 600, top: 800, bottom: 900, header: 250, footer: 350 },
    scale: { percent: 85 }, centerH: true, grid: true, headings: true,
    printArea: ["A1:D10", "F15"], titleRows: [1, 2], titleCols: [1, 1],
  };
  const partial = { printArea: ["B2:C3"], titleRows: [2, 2] };
  const t = await openBook([
    { name: "표1", cells: [{ ref: "A1", raw: "1" }] },
    { name: "표2", cells: [{ ref: "A1", raw: "2" }] },
    { name: "빈", cells: [] },
  ]);
  t.layout.setPage("표1", full);
  t.layout.setPage("표2", partial);
  const saved = t.host.__CONSORSOFFICE_SAVE_PAYLOAD__.buildSheetsPayload(
    ["표1", "표2", "빈"],
    { 표1: {}, 표2: {}, 빈: {} },
    {},
    {},
    t.layout.getAll()
  );
  assert.deepEqual(saved[0].page, full);
  assert.deepEqual(saved[1].page, partial);
  assert.equal(saved[2].page, undefined, "a sheet without a setup writes no page");

  await pickFile(t.document, makeFixtureFile("다시.xlsx", { sheets: saved }), 60);
  await flushAsyncTurns(15);
  assert.deepEqual(t.layout.pageOf("표1"), full);
  assert.deepEqual(t.layout.pageOf("표2"), partial);
  assert.equal(t.layout.pageOf("빈"), null);
});
