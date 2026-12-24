import assert from "node:assert/strict";
import test from "node:test";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule, studioItem } from "./test-support/modules.mjs";
import { demoHtml } from "./test-support/demo-fixtures.mjs";

// The sheet's view (PD-208): frozen rows and columns in the grid window, the groups with their bars
// and buttons, the tab colour, each as one undo step, and the view kept when rows move.

const STRUCTURE = { session: "s1", formulas: [], changed: [], circular: false, merges: [], hiddenRows: [], hiddenCols: [], widths: [], rules: {} };

async function open() {
  const requests = [];
  const harness = await createWorkspaceHarness({
    transformHtml: demoHtml,
    tauriInvoke: async (command, args) => {
      if (command === "get_workspace_bootstrap") return JSON.stringify({ platform: "macOS", shortcutModifier: "⌘", sheetSessions: true, openTabs: [] });
      if (command === "evaluate_sheet") {
        const body = JSON.parse(args.payload);
        requests.push(body);
        if (body.sessionAction === "structure") return { ...STRUCTURE, ...(body.outline ? { outline: body.outline } : {}) };
        return { open: { session: "s1" }, apply: { session: "s1", changed: [], circular: false }, close: { closed: true } }[body.sessionAction] ?? {};
      }
      return { status: "ok" };
    },
  });
  switchModule(harness.document, "SHEET");
  await flushAsyncTurns();
  const { document, userClick } = harness;
  const viewport = document.getElementById("sheet-viewport");
  viewport.clientHeight = 520;
  viewport.clientWidth = 960;
  viewport.scrollTop = 0;
  viewport.scrollLeft = 0;
  const act = async (name) => {
    userClick(document.querySelector(`.md-item[data-sheet-act="${name}"]`));
    await flushAsyncTurns(20);
  };
  const history = async (name) => {
    userClick(studioItem(document, name));
    await flushAsyncTurns(20);
  };
  const selectRows = (first, last) => {
    for (const [row, shiftKey] of [[first, false], [last, true]]) {
      const th = document.querySelector(`#pane-sheet th[data-row="${row}"]`);
      th.dispatchEvent({ type: "mousedown", target: th, shiftKey, button: 0 });
    }
  };
  const layout = () => harness.host.__CONSORSOFFICE_SHEET_LAYOUT__;
  return { ...harness, viewport, act, history, selectRows, layout, requests };
}

const rowsInDom = (document) => [...document.querySelectorAll("#pane-sheet tbody tr[data-row]")].map((tr) => Number(tr.dataset.row));

test("frozen rows and columns stay in the window and pin with sticky offsets", async () => {
  const { document, viewport, act, layout } = await open();
  await act("freeze-first-row");
  assert.deepEqual(layout().freezeOf("Sheet1"), { rows: 1, cols: 0 });
  const row1 = document.querySelector('#pane-sheet tr[data-row="1"]');
  assert.equal(row1.children[1].classList.contains("frozen-row"), true);
  assert.equal(row1.children[1].style.top, "19px");
  assert.equal(row1.children[1].classList.contains("frozen-edge-row"), true);

  await act("freeze-first-col");
  assert.deepEqual(layout().freezeOf("Sheet1"), { rows: 0, cols: 1 }, "a first-column freeze replaces the first-row freeze");
  const a2 = document.querySelector('#pane-sheet td[data-cell="A2"]');
  assert.equal(a2.classList.contains("frozen-col"), true);
  assert.equal(a2.style.left, "28px");
  assert.equal(document.querySelector('#pane-sheet th[data-col="A"]').classList.contains("frozen-edge-col"), true);
  assert.equal(document.querySelector('#pane-sheet td[data-cell="B2"]').classList.contains("frozen-col"), false);
  assert.equal(row1.children[1].classList.contains("frozen-row"), false, "the old pins are cleared");

  // Scrolled far down, row 1 and column A are still drawn, in order and before the top spacer.
  userCall(layout(), "freeze", { rows: 2, cols: 1 });
  viewport.scrollTop = 24 * 3000;
  viewport.dispatchEvent({ type: "scroll" });
  await flushAsyncTurns();
  const rows = rowsInDom(document);
  assert.deepEqual(rows.slice(0, 2), [1, 2]);
  assert.ok(rows[2] > 2900, `the window follows the scroll: ${rows[2]}`);
  assert.deepEqual(rows, [...rows].sort((a, b) => a - b), "rows stay in order");
  const tbody = document.querySelector("#pane-sheet tbody");
  assert.match(tbody.children[2].className, /sheet-spacer-top/);
  const far = document.querySelector(`#pane-sheet tr[data-row="${rows[3]}"]`);
  assert.equal(far.children[1].dataset.cell.startsWith("A"), true, "column A is kept in every row");
  assert.equal(far.children[1].classList.contains("frozen-col"), true);

  viewport.scrollLeft = 240;
  const farTd = far.children[2];
  farTd.focus();
  farTd.dispatchEvent({ type: "keydown", key: "Home", ctrlKey: true, target: farTd });
  await flushAsyncTurns();
  assert.equal(document.getElementById("active-cell-ref").textContent, "B3");
  assert.deepEqual([viewport.scrollTop, viewport.scrollLeft], [0, 0], "Ctrl+Home resets scrollable offsets at the freeze boundary");

  // Selection paint covers frozen rows/cols when extending across freeze lines (`Shift+Home`, `Ctrl+Shift+Home`).
  const d4 = document.querySelector('#pane-sheet td[data-cell="D4"]');
  d4.focus();
  d4.dispatchEvent({ type: "keydown", key: "Home", shiftKey: true, target: d4 });
  await flushAsyncTurns();
  assert.equal(document.querySelector('#pane-sheet td[data-cell="A4"]').classList.contains("in-range"), true, "Shift+Home highlights frozen column A");
  assert.equal(document.querySelector('#pane-sheet th[data-col="A"]').classList.contains("active-axis"), true);

  const a1 = document.querySelector('#pane-sheet td[data-cell="A1"]');
  a1.focus();
  a1.dispatchEvent({ type: "keydown", key: "Home", ctrlKey: true, shiftKey: true, target: a1 });
  await flushAsyncTurns();
  assert.equal(document.querySelector('#pane-sheet td[data-cell="A2"]').classList.contains("in-range"), true);
  assert.equal(document.querySelector('#pane-sheet td[data-cell="B1"]').classList.contains("in-range"), true);
  assert.equal(document.querySelector('#pane-sheet th[data-row="1"]').classList.contains("active-axis"), true);

  // A cross-freeze merged cell (A2:C4) still resets scrollable offsets to (0, 0) on Ctrl+Home.
  layout().addMerge("Sheet1", 2, 1, 4, 3);
  viewport.scrollTop = 24 * 3000;
  viewport.scrollLeft = 240;
  viewport.dispatchEvent({ type: "scroll" });
  await flushAsyncTurns();
  const farMergeRow = rowsInDom(document).at(-1);
  const farMergeTd = [...document.querySelectorAll(`#pane-sheet tr[data-row="${farMergeRow}"] td[data-cell]`)].at(-1);
  farMergeTd.focus();
  farMergeTd.dispatchEvent({ type: "keydown", key: "Home", ctrlKey: true, target: farMergeTd });
  await flushAsyncTurns();
  assert.equal(document.getElementById("active-cell-ref").textContent, "A2");
  assert.deepEqual([viewport.scrollTop, viewport.scrollLeft], [0, 0], "cross-freeze merge still resets scroll on Ctrl+Home");
  layout().removeMerges("Sheet1", 1, 1, 10, 10);

  // Negative/fractional freeze inputs normalize cleanly and never synthesize a column 0 header.
  userCall(layout(), "freeze", { rows: 2.8, cols: -3 });
  viewport.dispatchEvent({ type: "scroll" });
  await flushAsyncTurns();
  assert.deepEqual(layout().freezeOf("Sheet1"), { rows: 2, cols: 0 });
  assert.equal(document.querySelector('#pane-sheet th[data-col=""]'), null);

  await act("freeze-clear");
  assert.equal(layout().freezeOf("Sheet1"), null);
  assert.equal(document.querySelector('#pane-sheet th[data-col="A"]').classList.contains("frozen-col"), false);
});

function userCall(layout, what, value) {
  if (what === "freeze") layout.setFreeze("Sheet1", value);
}

test("freezing at the selection pins the rows above and the columns left of it, and over the bounds is refused", async () => {
  const { document, act, layout, history } = await open();
  document.querySelector('#pane-sheet td[data-cell="C4"]').focus();
  userClickStudio(document, "sheet-mod-freeze");
  await flushAsyncTurns(20);
  assert.deepEqual(layout().freezeOf("Sheet1"), { rows: 3, cols: 2 });
  await history("studio-undo");
  assert.equal(layout().freezeOf("Sheet1"), null);
  // Cell A1 has nothing above or left of it.
  document.querySelector('#pane-sheet td[data-cell="A1"]').focus();
  userClickStudio(document, "sheet-mod-freeze");
  await flushAsyncTurns(20);
  assert.equal(layout().freezeOf("Sheet1"), null);
  assert.match(document.getElementById("status-command-feedback").textContent, /고정할 행·열 없음/);
  await act("freeze-clear");
});

function userClickStudio(document, name) {
  studioItem(document, name).click();
}

test("scrolling inside the frozen area keeps an edit in that cell alive", async () => {
  const { document, viewport, act } = await open();
  await act("freeze-first-row");
  const rowCell = document.querySelector('#pane-sheet td[data-cell="B1"]');
  rowCell.focus();
  rowCell.textContent = "frozen row text";
  rowCell.dispatchEvent({ type: "input", target: rowCell });
  await flushAsyncTurns();
  assert.equal(rowCell.dataset.editMode, "edit");
  viewport.scrollTop = 22 * 3000;
  viewport.dispatchEvent({ type: "scroll" });
  await flushAsyncTurns();
  assert.equal(document.querySelector('#pane-sheet td[data-cell="B1"]'), rowCell, "the frozen row cell stays materialized");
  assert.equal(rowCell.dataset.editMode, "edit", "vertical scroll does not commit an edit in a frozen row");
  assert.equal(document.activeElement, rowCell);
  rowCell.dispatchEvent({ type: "keydown", key: "Escape", target: rowCell });
  await flushAsyncTurns();
  assert.notEqual(rowCell.dataset.editMode, "edit");

  await act("freeze-clear");
  viewport.scrollTop = 0;
  viewport.scrollLeft = 0;
  viewport.dispatchEvent({ type: "scroll" });
  await flushAsyncTurns();
  await act("freeze-first-col");
  const colCell = document.querySelector('#pane-sheet td[data-cell="A5"]');
  colCell.focus();
  colCell.textContent = "frozen col text";
  colCell.dispatchEvent({ type: "input", target: colCell });
  await flushAsyncTurns();
  assert.equal(colCell.dataset.editMode, "edit");
  viewport.scrollLeft = 72 * 50;
  viewport.dispatchEvent({ type: "scroll" });
  await flushAsyncTurns();
  assert.equal(document.querySelector('#pane-sheet td[data-cell="A5"]'), colCell, "the frozen column cell stays materialized");
  assert.equal(colCell.dataset.editMode, "edit", "horizontal scroll does not commit an edit in a frozen column");
  assert.equal(document.activeElement, colCell);
  colCell.dispatchEvent({ type: "keydown", key: "Escape", target: colCell });
  await flushAsyncTurns();
  assert.notEqual(colCell.dataset.editMode, "edit");

  await act("freeze-clear");
  viewport.scrollLeft = 0;
  viewport.dispatchEvent({ type: "scroll" });
  await flushAsyncTurns();
  document.querySelector('#pane-sheet td[data-cell="B2"]').focus();
  userClickStudio(document, "sheet-mod-freeze");
  await flushAsyncTurns(20);
  const bothCell = document.querySelector('#pane-sheet td[data-cell="A1"]');
  bothCell.focus();
  bothCell.textContent = "frozen corner text";
  bothCell.dispatchEvent({ type: "input", target: bothCell });
  await flushAsyncTurns();
  viewport.scrollTop = 22 * 3000;
  viewport.scrollLeft = 72 * 50;
  viewport.dispatchEvent({ type: "scroll" });
  await flushAsyncTurns();
  assert.equal(document.querySelector('#pane-sheet td[data-cell="A1"]'), bothCell);
  assert.equal(bothCell.dataset.editMode, "edit", "both-axis scroll keeps the frozen corner edit open");
  assert.equal(document.activeElement, bothCell);
  bothCell.dispatchEvent({ type: "keydown", key: "Escape", target: bothCell });
  await flushAsyncTurns();
});

test("malformed or out-of-range freeze counts are dropped before the layout and grid see them", async () => {
  const { layout } = await open();
  for (const bad of [
    { rows: 1001, cols: 0 },
    { rows: 0, cols: 101 },
    { rows: 5000, cols: 1 },
    { rows: true, cols: 0 },
    { rows: "2", cols: 0 },
    { rows: [2], cols: 0 },
    { rows: Number.NaN, cols: 0 },
    { rows: Number.POSITIVE_INFINITY, cols: 0 },
  ]) {
    layout().setFreeze("Sheet1", bad);
    assert.equal(layout().freezeOf("Sheet1"), null, JSON.stringify(bad));
  }
  layout().setFreeze("Sheet1", { rows: 0, cols: 1 });
  assert.deepEqual(layout().freezeOf("Sheet1"), { rows: 0, cols: 1 });
  layout().setFreeze("Sheet1", { rows: 1001, cols: 1 });
  assert.equal(layout().freezeOf("Sheet1"), null, "an out-of-range axis drops the whole freeze");
  layout().replaceAll({ Sheet1: { freeze: { rows: 1001, cols: 0 }, tabColor: "3366cc" } });
  assert.equal(layout().freezeOf("Sheet1"), null);
  assert.equal(layout().tabColorOf("Sheet1"), "3366cc", "restoring a file keeps the other view settings");
});

test("each sheet keeps its own freeze across tab and module switches", async () => {
  const { document, userClick, layout, act } = await open();
  await act("freeze-first-row");
  assert.deepEqual(layout().freezeOf("Sheet1"), { rows: 1, cols: 0 });
  userClick(document.querySelector('#sheet-tab-bar .sheet-tab-btn[data-sheet-tab="Sheet2"]'));
  await flushAsyncTurns(20);
  assert.equal(layout().freezeOf("Sheet2"), null);
  assert.equal(document.querySelector('#pane-sheet tr[data-row="1"] td.frozen-row'), null, "no frozen row leaks from Sheet1");
  await act("freeze-first-col");
  assert.deepEqual(layout().freezeOf("Sheet2"), { rows: 0, cols: 1 });
  userClick(document.querySelector('#sheet-tab-bar .sheet-tab-btn[data-sheet-tab="Sheet2"]'));
  await flushAsyncTurns(20);
  assert.equal(document.querySelector('#pane-sheet td[data-cell="A2"]').classList.contains("frozen-col"), true);
  userClick(document.querySelector('#sheet-tab-bar .sheet-tab-btn[data-sheet-tab="Sheet1"]'));
  await flushAsyncTurns(20);
  const sheet1Cell = document.querySelector('#pane-sheet td[data-cell="A1"]');
  assert.equal(sheet1Cell.classList.contains("frozen-row"), true);
  assert.equal(sheet1Cell.classList.contains("frozen-col"), false);
  assert.deepEqual(layout().freezeOf("Sheet1"), { rows: 1, cols: 0 });
  switchModule(document, "DOC");
  await flushAsyncTurns();
  switchModule(document, "SHEET");
  await flushAsyncTurns();
  const back = document.querySelector('#pane-sheet td[data-cell="A1"]');
  assert.equal(back.classList.contains("frozen-row"), true, "the sheet's freeze returns after leaving the module");
  assert.equal(document.querySelector('#pane-sheet td[data-cell="A2"]').classList.contains("frozen-col"), false);
});

test("grouping rows draws a bar and a button, folding hides them, a level button folds by depth, undo restores", async () => {
  const { document, act, history, selectRows, layout, userClick } = await open();
  selectRows(3, 5);
  await act("group");
  assert.deepEqual(layout().outlineOf("Sheet1").rows, [[3, 5, 1]]);
  const side = document.getElementById("sheet-outline-rows");
  assert.equal(side.hidden, false);
  assert.equal(document.getElementById("sheet-frame").style.getPropertyValue("--outline-w"), "28px");
  const toggle = () => side.querySelector(".outline-toggle");
  assert.equal(toggle().dataset.first, "3");
  assert.equal(toggle().getAttribute("aria-label"), "행 3~5 세부 정보 숨기기");
  assert.equal(toggle().getAttribute("aria-expanded"), "true");
  // The button sits on the summary row 6: five rows of 22px, centred.
  assert.equal(toggle().style.top, 6 * 22 - 22 + 11 - 5.5 + "px");
  assert.equal(side.querySelectorAll(".outline-bar").length, 1);

  userClick(toggle());
  await flushAsyncTurns(20);
  assert.deepEqual(layout().outlineOf("Sheet1").foldedRows, [[3, 5]]);
  assert.equal(layout().get("Sheet1").hiddenRows.length, 0, "folded rows are not the user's hidden rows");
  assert.deepEqual(rowsInDom(document).filter((r) => r >= 2 && r <= 7), [2, 6, 7]);
  assert.equal(toggle().getAttribute("aria-label"), "행 3~5 세부 정보 표시");
  assert.equal(side.querySelectorAll(".outline-bar").length, 0);

  // Level button 2 shows every group again, button 1 hides them all.
  userClick(side.querySelector('.outline-level[data-level="2"]'));
  await flushAsyncTurns(20);
  assert.equal(layout().outlineOf("Sheet1").foldedRows, undefined);
  userClick(side.querySelector('.outline-level[data-level="1"]'));
  await flushAsyncTurns(20);
  assert.deepEqual(layout().outlineOf("Sheet1").foldedRows, [[3, 5]]);

  await history("studio-undo");
  await history("studio-undo");
  await history("studio-undo");
  assert.deepEqual(layout().outlineOf("Sheet1").foldedRows, undefined);
  assert.deepEqual(layout().outlineOf("Sheet1").rows, [[3, 5, 1]]);
  await history("studio-undo");
  assert.equal(layout().outlineOf("Sheet1"), null);
  assert.equal(side.hidden, true);
});

test("groups of columns come from selected column headers and ungrouping takes a level out", async () => {
  const { document, act, layout } = await open();
  for (const [col, shiftKey] of [["B", false], ["C", true]]) {
    const th = document.querySelector(`#pane-sheet th[data-col="${col}"]`);
    th.dispatchEvent({ type: "mousedown", target: th, shiftKey, button: 0 });
  }
  await act("group");
  assert.deepEqual(layout().outlineOf("Sheet1").cols, [[2, 3, 1]]);
  assert.equal(document.getElementById("sheet-outline-cols").hidden, false);
  await act("hide-detail");
  assert.deepEqual(layout().outlineOf("Sheet1").foldedCols, [[2, 3]]);
  assert.equal(layout().colHidden("Sheet1", 2), true);
  assert.equal(layout().get("Sheet1").hiddenCols.length, 0);
  await act("show-detail");
  await act("ungroup");
  assert.equal(layout().outlineOf("Sheet1"), null);
  await act("ungroup");
  assert.match(document.getElementById("status-command-feedback").textContent, /대상 그룹 없음/);
});

test("a range of cells asks 행 or 열 before it groups or ungroups, and cancelling changes nothing (PD-208)", async () => {
  const { document, userClick, act, layout } = await open();
  const cell = (ref, shiftKey = false) => {
    const td = document.querySelector(`#pane-sheet td[data-cell="${ref}"]`);
    td.dispatchEvent({ type: "mousedown", target: td, shiftKey, button: 0 });
  };
  const dialog = () => document.getElementById("sheet-group-dialog");
  const title = () => document.getElementById("sheet-group-title").textContent;
  const labels = () => [...dialog().querySelectorAll("label.dialog-checkbox")].map((l) => l.textContent.trim());
  cell("B2");
  cell("C4", true);
  // 취소 leaves the sheet as it is.
  await act("group");
  assert.equal(dialog().open, true);
  assert.equal(title(), "그룹");
  assert.deepEqual(labels(), ["행", "열"]);
  assert.equal(document.getElementById("sheet-group-rows").checked, true, "행 is the first answer");
  userClick(dialog().querySelector("[data-dialog-close].dialog-btn"));
  await flushAsyncTurns(20);
  assert.equal(layout().outlineOf("Sheet1"), null);
  // 열 groups the columns of the range, 행 its rows.
  await act("group");
  document.getElementById("sheet-group-cols").checked = true;
  document.getElementById("sheet-group-rows").checked = false;
  userClick(document.getElementById("btn-sheet-group-ok"));
  await flushAsyncTurns(20);
  assert.deepEqual(layout().outlineOf("Sheet1").cols, [[2, 3, 1]]);
  assert.equal(layout().outlineOf("Sheet1").rows, undefined);
  await act("group");
  userClick(document.getElementById("btn-sheet-group-ok"));
  await flushAsyncTurns(20);
  assert.deepEqual(layout().outlineOf("Sheet1").rows, [[2, 4, 1]]);
  // The other command asks as well, under its own title, and takes the answer's axis out one level.
  await act("ungroup");
  assert.equal(title(), "그룹 해제");
  document.getElementById("sheet-group-cols").checked = true;
  document.getElementById("sheet-group-rows").checked = false;
  userClick(document.getElementById("btn-sheet-group-ok"));
  await flushAsyncTurns(20);
  assert.equal(layout().outlineOf("Sheet1").cols, undefined);
  assert.deepEqual(layout().outlineOf("Sheet1").rows, [[2, 4, 1]]);
  // A selected header names its axis: no question.
  for (const [row, shiftKey] of [[2, false], [4, true]]) {
    const th = document.querySelector(`#pane-sheet th[data-row="${row}"]`);
    th.dispatchEvent({ type: "mousedown", target: th, shiftKey, button: 0 });
  }
  await act("ungroup");
  assert.equal(dialog().open, false);
  assert.equal(layout().outlineOf("Sheet1"), null);
});

test("a row edit sends the groups and keeps the frozen panes and the tab colour the answer does not carry", async () => {
  const { document, act, selectRows, layout, requests } = await open();
  selectRows(3, 5);
  await act("group");
  layout().setFreeze("Sheet1", { rows: 1, cols: 0 });
  layout().replaceAll({ ...layout().getAll(), Sheet1: { ...layout().getAll().Sheet1, tabColor: "3366cc" } });
  selectRows(2, 2);
  await act("row-insert-above");
  const sent = requests.filter((r) => r.sessionAction === "structure").at(-1);
  assert.deepEqual(sent.outline.rows, [[3, 5, 1]]);
  assert.deepEqual(layout().freezeOf("Sheet1"), { rows: 1, cols: 0 });
  assert.equal(layout().tabColorOf("Sheet1"), "3366cc");
  assert.ok(document);
});

test("the tab menu has 탭 색 with a palette, and a tab that has a colour shows it (PD-229 turns PD-210's removal back)", async () => {
  const { document, layout } = await open();
  const tab = document.querySelector('#sheet-tab-bar .sheet-tab-btn[data-sheet-tab="Sheet1"]');
  tab.dispatchEvent({ type: "contextmenu", target: tab, clientX: 40, clientY: 700 });
  const menu = document.getElementById("sheet-tab-menu");
  assert.equal(menu.hidden, false);
  const labels = [...menu.children].filter((el) => !el.matches("input")).map((el) => el.className.includes("md-sep") ? "-" : el.querySelector(".md-label").textContent);
  assert.deepEqual(labels, ["시트 삽입", "삭제", "이름 바꾸기", "이동/복사…", "탭 색", "-", "숨기기", "숨기기 취소…", "-", "모든 시트 선택", "시트 그룹 해제"]);
  const panel = document.getElementById("sheet-tab-color-panel");
  assert.equal(panel.querySelectorAll(".sb-hl-palette-row").length, 7, "the gray row and the six colour rows of the style bar");
  assert.deepEqual([...panel.querySelectorAll(".sb-hl-palette-actions button")].map((b) => b.textContent), ["색 없음", "다른 색…"]);
  layout().replaceAll({ Sheet1: { tabColor: "3366cc" } });
  assert.equal(layout().tabColorOf("Sheet1"), "3366cc");
  assert.equal(layout().getAll().Sheet1.tabColor, "3366cc", "the file gets the colour back");
});

test("sorting keeps the groups and the folded rows where they are, and the folded rows stay in place", async () => {
  const { document, act, selectRows, layout, userClick } = await open();
  const cells = ["A2", "A3", "A4"].map((ref) => document.querySelector(`#pane-sheet td[data-cell="${ref}"]`).textContent);
  selectRows(3, 4);
  await act("group");
  await act("hide-detail");
  const before = JSON.stringify(layout().outlineOf("Sheet1"));
  assert.equal(layout().rowHidden("Sheet1", 3) && layout().rowHidden("Sheet1", 4), true);
  userClick(studioItem(document, "sheet-data-sort"));
  await flushAsyncTurns(20);
  assert.equal(JSON.stringify(layout().outlineOf("Sheet1")), before);
  assert.deepEqual(layout().get("Sheet1").hiddenRows, []);
  await act("show-detail");
  const after = ["A2", "A3", "A4"].map((ref) => document.querySelector(`#pane-sheet td[data-cell="${ref}"]`)?.textContent);
  assert.deepEqual(after.slice(1), cells.slice(1), "the folded rows 3 and 4 keep their cells");
});
