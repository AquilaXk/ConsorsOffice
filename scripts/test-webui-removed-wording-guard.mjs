import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

test("pivot alt text tab keeps no explanatory note", () => {
  const html = read("crates/consorsoffice-app/ui/index.html");
  assert.doesNotMatch(html, /sheet-pivot-opt-alt-note/);
  assert.doesNotMatch(html, /제목 및 설명에서는 표, 다이어그램, 이미지/);
  assert.doesNotMatch(read("crates/consorsoffice-app/ui/shell.css"), /sheet-pivot-opt-alt-note/);
  assert.doesNotMatch(read("docs/design-system.md"), /sheet-pivot-opt-alt-note/);
});

test("pivot custom lists dialog keeps no hint line or placeholder", () => {
  const html = read("crates/consorsoffice-app/ui/index.html");
  assert.doesNotMatch(html, /sheet-custom-lists-note/);
  assert.doesNotMatch(html, /항목을 한 줄에 하나씩 입력합니다/);
  assert.doesNotMatch(html, /placeholder="한 줄에 하나씩 입력"/);
  assert.doesNotMatch(read("crates/consorsoffice-app/ui/shell.css"), /sheet-custom-note/);
});

test("HWP chart data dialog keeps no explanatory hints or tooltips", () => {
  const dialog = read("apps/hwp-studio/src/upstream/ui/chart-data-dialog.ts");
  for (const gone of [
    "EMPTY_CELL_NOTE", "ABSENT_CELL_NOTE", "NO_NAME_NOTE", "GRID_NOTE",
    "PIE_EXTRA_SERIES_NOTE", "CANDLE_NOTE", "chart-data-note", "labelCell.tooltip",
    "셀을 우클릭하면", "계열마다 X 가 달라", "다층 카테고리 차트는 행 구조를",
    "계열마다 라벨이 달라 행 구조를", "마지막 행은 지울 수", "마지막 계열은 지울 수",
    "원형 차트는 첫 계열만", "주식형 캔들은", "원본이 빈 값", "원본에 이 계열",
    "이 계열은 이름 칸",
  ]) {
    assert.equal(dialog.includes(gone), false, gone + " is an explanatory hint");
  }
  assert.doesNotMatch(read("apps/hwp-studio/src/upstream/styles/chart-data-dialog.css"), /chart-data-note/);
  for (const locale of ["ko.ts", "en.ts"]) {
    const catalog = read("apps/hwp-studio/src/upstream/i18n/locales/" + locale);
    assert.doesNotMatch(catalog, /dialog\.chartData\.labelCell\.tooltip/);
  }
});
