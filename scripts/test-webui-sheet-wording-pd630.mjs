import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { readText } from "./test-support/read-text.mjs";
import { checkParitySummary } from "./parity-summary-rule.mjs";

// Sheet wording left after PD-448 (PD-630): the tracked repository has no official Korean source for
// the dialog item names of 셀 삽입…·셀 삭제…, the font size list values or the 쉼표 스타일 button name.
// The current labels and list stay, and the parity table records the gap as 검색 근거 없음.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));
const UI = (name) => path.join(REPO, "crates/consorsoffice-app/ui", name);

const EXPECTED_FONT_SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72];

test("the font size list keeps 22 and 26 in the look module and the Home ribbon", () => {
  const look = loadUiModule(UI("sheet-look.js"), {}).__CONSORSOFFICE_SHEET_LOOK__;
  assert.deepEqual([...look.FONT_SIZE_STEPS], EXPECTED_FONT_SIZES);
  assert.equal(look.FONT_SIZE_STEPS.includes(22) && look.FONT_SIZE_STEPS.includes(26), true, "22 and 26 stay in the list");

  const homeMatch = /const SIZE_LIST = Object\.freeze\(\[([^\]]+)\]\);/.exec(read("crates/consorsoffice-app/ui/ribbon-home.js"));
  assert.ok(homeMatch, "ribbon-home.js has the Home size list");
  assert.deepEqual(homeMatch[1].split(",").map((value) => Number(value.trim())), EXPECTED_FONT_SIZES);

  assert.match(read("crates/consorsoffice-app/ui/sheet-look-ui.js"), /"", \.\.\.host\.__CONSORSOFFICE_SHEET_LOOK__\.FONT_SIZE_STEPS\.map\(String\)/);
});

test("the cell insert and delete dialog items keep their current names in the page, context menu and native menu", () => {
  const html = read("crates/consorsoffice-app/ui/index.html");
  const dialog = /<dialog id="sheet-cell-shift-dialog"[\s\S]*?<\/dialog>/.exec(html)?.[0] ?? "";
  assert.ok(dialog, "the sheet cell shift dialog exists");
  assert.match(dialog, /id="sheet-shift-horiz-label">셀을 오른쪽으로 밀기</);
  assert.match(dialog, /id="sheet-shift-vert-label">셀을 아래로 밀기</);
  assert.match(dialog, /<span>행 전체<\/span>/);
  assert.match(dialog, /<span>열 전체<\/span>/);
  assert.match(html, /data-sheet-act="cell-insert"[^>]*><span class="md-label">셀 삽입…<\/span>/);
  assert.match(html, /data-sheet-act="cell-delete"[^>]*><span class="md-label">셀 삭제…<\/span>/);

  const context = read("crates/consorsoffice-app/ui/sheet-context-menu.js");
  assert.ok(context.includes('hLabel.textContent = isIns ? "셀을 오른쪽으로 밀기" : "셀을 왼쪽으로 밀기";'));
  assert.ok(context.includes('vLabel.textContent = isIns ? "셀을 아래로 밀기" : "셀을 위로 밀기";'));

  const items = read("crates/consorsoffice-desktop/src/native_menu/items_sheet.rs");
  assert.ok(items.includes('sa!("sheet:cell-insert", "셀 삽입…", "cell-insert")'));
  assert.ok(items.includes('sa!("sheet:cell-delete", "셀 삭제…", "cell-delete")'));
});

test("the comma style button keeps its current name on the preset, Home ribbon and legacy toolbar", () => {
  const numfmt = loadUiModule(UI("sheet-numfmt.js"), {}).__CONSORSOFFICE_SHEET_NUMFMT__;
  const preset = numfmt.presetById("comma");
  assert.equal(preset.label, "쉼표 스타일");
  assert.equal(preset.code, '_(* #,##0.00_);_(* \\(#,##0.00\\);_(* "-"??_);_(@_)');
  assert.ok(read("crates/consorsoffice-app/ui/ribbon-home-sheet.js").includes('["쉼표 스타일", "decimal-comma", "comma"]'));
  assert.ok(read("crates/consorsoffice-app/ui/index.html").includes('data-sheet-numfmt="comma" title="쉼표 스타일" aria-label="쉼표 스타일"'));
});

test("the parity table records the missing official sources, and the summary stays consistent", () => {
  const lines = read("docs/parity/sheet.md").split("\n");
  const row = (prefix) => lines.find((line) => line.startsWith(prefix)) ?? "";
  const sizeRow = row("| 홈 ▸ 글꼴 | 글꼴 크기 늘리기·줄이기 |");
  assert.ok(sizeRow.includes("검색 근거 없음") && sizeRow.includes("22·26"), "size list row records no evidence and names 22·26");
  const commaRow = row("| 홈 ▸ 표시 형식 | 쉼표 스타일 |");
  assert.ok(commaRow.includes("검색 근거 없음") && commaRow.includes("쉼표 스타일"), "comma row records no evidence");
  const insertRow = row("| 홈 ▸ 셀 | 삽입(셀·시트 행·시트 열·시트) |");
  assert.ok(insertRow.includes("검색 근거 없음") && insertRow.includes("삽입 대화 상자"), "insert row records no evidence past 삽입 대화 상자");
  const deleteRow = row("| 홈 ▸ 셀 | 삭제(셀·시트 행·시트 열·시트) |");
  assert.ok(deleteRow.includes("검색 근거 없음") && deleteRow.includes("삭제 대화 상자"), "delete row records no evidence past 삭제 대화 상자");

  const decisions = read("docs/policy-decisions.md");
  assert.match(decisions, /## PD-630: /);
  assert.deepEqual(checkParitySummary(REPO), []);
});
