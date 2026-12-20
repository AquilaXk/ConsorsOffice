import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { readText } from "./test-support/read-text.mjs";
import { itemTable } from "./test-support/rust-menu-table.mjs";

// The spreadsheet's number-format and row/column/merge items (PD-197) are in the native bar and the command search:
// a native item clicks the page's own menu item, so it runs the same command path, and the search lists them by label.

const REPO = new URL("../", import.meta.url);
const read = (rel) => readText(fileURLToPath(new URL(rel, REPO)));

function sheetItems() {
  const source = read("crates/consorsoffice-desktop/src/native_menu/items.rs");
  const table = itemTable(source);
  return [...table.matchAll(/item\(\s*"([^"]+)",\s*"([^"]+)",\s*(?:None|Some\("[^"]+"\)),\s*"(sheet-(?:act|numfmt|paste|cf)):([^"]+)",?\s*\)/g)].map((m) => ({ id: m[1], label: m[2], name: m[3], argument: m[4] }));
}

const selectorOf = ({ name, argument }) => `.md-item[data-${name}="${argument}"]`;

const open = async () => {
  const harness = await createWorkspaceHarness({ search: "?module=SHEET&win=w-sheet-native" });
  await flushAsyncTurns(10);
  return harness;
};

test("the table holds the 21 number-format items, the 146 sheet action items and 7 paste items", () => {
  const items = sheetItems();
  const numfmt = items.filter((i) => i.name === "sheet-numfmt");
  assert.equal(numfmt.length, 21, "the 15 base number formats plus 6 PD-487 accounting currency/more items");
  assert.deepEqual(
    numfmt.filter((i) => i.argument.startsWith("accounting-")).map((i) => [i.id, i.label, i.argument]),
    [
      ["format:numfmt-acc-krw", "₩ 한국어(대한민국)", "accounting-krw"],
      ["format:numfmt-acc-usd", "$ 영어(미국)", "accounting-usd"],
      ["format:numfmt-acc-eur", "€ 유로", "accounting-eur"],
      ["format:numfmt-acc-jpy", "¥ 일본어", "accounting-jpy"],
      ["format:numfmt-acc-gbp", "£ 영어(영국)", "accounting-gbp"],
      ["format:numfmt-acc-more", "기타 회계 서식…", "accounting-more"],
    ],
  );
  const acts = items.filter((i) => i.name === "sheet-act");
  assert.equal(acts.length, 146, "the 61 of items.rs and the 85 of items_sheet.rs (PD-400..PD-490)");
  assert.deepEqual(
    acts.filter((i) => i.id === "sheet:table-format-gallery").map((i) => [i.id, i.label, i.argument]),
    [["sheet:table-format-gallery", "표 서식…", "table-format-gallery"]],
  );
  assert.equal(items.filter((i) => i.name === "sheet-cf").length, 68, "the 조건부 서식 menu: 13 rules and their 기타 규칙, 44 gallery items, new, 4 clear rules and manage rules");
  assert.deepEqual(
    items.filter((i) => i.name === "sheet-paste").map((i) => [i.id, i.label, i.argument]),
    [
      ["edit:paste-special", "선택하여 붙여넣기…", "special"],
      ["edit:sheet-paste-all", "붙여넣기", "all"],
      ["edit:sheet-paste-formulas", "수식", "formulas"],
      ["edit:sheet-paste-values", "값", "values"],
      ["edit:sheet-paste-formats", "서식", "formats"],
      ["edit:sheet-paste-transpose", "행/열 바꿈", "transpose"],
      ["edit:sheet-paste-widths", "열 너비 유지", "widths"],
    ],
  );
});

test("each native item clicks the page's menu item that carries its label", async () => {
  const { document } = await open();
  const clicked = [];
  const items = sheetItems();
  for (const item of items) {
    const el = document.querySelector(selectorOf(item));
    assert.ok(el, `${item.id} has a page item`);
    assert.equal(el.querySelector(".md-label").textContent, item.label, item.id);
    el.addEventListener("click", () => clicked.push(item.id));
  }
  for (const item of items) {
    for (const dlg of document.querySelectorAll("dialog")) if (dlg.open) dlg.close();
    assert.equal(document.defaultView.__CONSORSOFFICE_NATIVE_MENU__(item.id), true, item.id);
  }
  assert.deepEqual(clicked, items.map((i) => i.id));
});

test("the spreadsheet window disables only table and pivot clear items outside a table or pivot and enables them dynamically inside one", async () => {
  const reports = [];
  const { document } = await createWorkspaceHarness({
    search: "?module=SHEET&win=w-sheet-state",
    platform: "MacIntel",
    shellCommands: { report_menu_state: (args) => { reports.push(args); return null; }, report_window_state: () => null, take_pending_open: () => null, list_recent_documents: () => [] },
  });
  await flushAsyncTurns(20);
  const last = reports.at(-1);
  assert.equal(last.kind, "SHEET");
  const ids = sheetItems().map((i) => i.id);
  const CONDITIONAL_CLEAR_IDS = ["format:cf-clear-table", "format:cf-clear-pivot"];
  assert.deepEqual(last.disabled.filter((id) => ids.includes(id)), CONDITIONAL_CLEAR_IDS);
  for (const item of sheetItems()) {
    const expectedDisabled = CONDITIONAL_CLEAR_IDS.includes(item.id) ? "true" : undefined;
    const actual = document.querySelector(selectorOf(item)).getAttribute("aria-disabled");
    if (expectedDisabled) assert.equal(actual, expectedDisabled, item.id);
    else assert.notEqual(actual, "true", item.id);
  }

  // Placing Table1 over A1:B2 enables clear-table while active cell is A1; Pivot1 over D1:E2 updates native state too.
  const win = document.defaultView;
  win.__CONSORSOFFICE_SHEET_LAYOUT__.setTables("Sheet1", [{ name: "Table1", range: "A1:B2", columns: ["A", "B"] }]);
  await flushAsyncTurns(6);
  const withTable = reports.at(-1);
  assert.deepEqual(withTable.disabled.filter((id) => ids.includes(id)), ["format:cf-clear-pivot"]);
  assert.equal(document.querySelector('.md-item[data-sheet-cf="clear-table"]').getAttribute("aria-disabled"), "false");

  win.__CONSORSOFFICE_SHEET_LAYOUT__.setPivots("Sheet1", [{ name: "PivotTable1", sourceSheet: "Sheet1", sourceRange: "A1:B2", location: "A1:B2", fieldNames: ["A", "B"], rowFields: [0] }]);
  await flushAsyncTurns(6);
  const withBoth = reports.at(-1);
  assert.deepEqual(withBoth.disabled.filter((id) => ids.includes(id)), []);
  assert.equal(document.querySelector('.md-item[data-sheet-cf="clear-pivot"]').getAttribute("aria-disabled"), "false");
});

const search = (document, text) => {
  const input = document.getElementById("cmd-search-input");
  input.value = text;
  input.dispatchEvent({ type: "input" });
  return [...document.querySelectorAll("#cmd-palette-list .cp-item")];
};

test("the command search finds the sheet items by label and runs the page item", async () => {
  const { document, userClick } = await open();
  userClick(document.getElementById("btn-command-palette"));
  for (const { label } of sheetItems()) {
    const found = search(document, label).map((li) => li.querySelector(".cp-item-label").textContent);
    assert.ok(found.includes(label), `${label} is searchable`);
  }
  let clicks = 0;
  document.querySelector('.md-item[data-sheet-act="merge"]').addEventListener("click", () => (clicks += 1));
  const [first] = search(document, "셀 병합");
  first.click();
  assert.equal(clicks, 1);
  assert.equal(document.getElementById("cmd-palette-modal").open, false);
});

test("the command search of a document window does not list the sheet items", async () => {
  const { document, userClick } = await createWorkspaceHarness({ search: "?module=DOC&win=w-doc-native" });
  await flushAsyncTurns(10);
  userClick(document.getElementById("btn-command-palette"));
  assert.deepEqual(search(document, "셀 병합"), []);
  assert.deepEqual(search(document, "행 위에 삽입"), []);
});
