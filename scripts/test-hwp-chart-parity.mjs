// HWP 입력 ▸ 차트 패리티 행: 편집기 입력 메뉴의 `insert:chart`가 차트를 새로 넣고, 기존 차트는
// 데이터 조회·편집으로 고친다. 세션 op(insertChart·listCharts·getChartDataByIndex·setChartDataByIndex)와
// 엔진 insert_chart_json이 그 경로를 받는다. 이 시험은 패리티 행이 구현 사실과 맞는지 확인한다.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { checkParitySummary } from "./parity-summary-rule.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

test("hwp_session exposes chart insertion and data edit operations", () => {
  const sessionRs = read("crates/consorsoffice-app/src/hwp_session.rs");
  const ops = [...sessionRs.matchAll(/^\s*"([A-Za-z][A-Za-z0-9_]*)"\s*=>/gm)].map((match) => match[1]);
  const chartOps = [...new Set(ops.filter((name) => /chart/i.test(name)))].sort((a, b) => a.localeCompare(b));
  assert.deepEqual(chartOps, ["getChartDataByIndex", "insertChart", "listCharts", "setChartDataByIndex"]);
  const engine = read("crates/consorsoffice-formats/src/hwp_engine/session.rs");
  for (const method of ["list_charts_json", "get_chart_data_json", "set_chart_data_json", "insert_chart_json"]) {
    assert.ok(engine.includes(`pub fn ${method}`), `engine exposes ${method}`);
  }
});

test("the HWP editor input menu inserts charts and edits existing chart data", () => {
  const html = read("apps/hwp-studio/index.html");
  const start = html.indexOf('data-menu="insert"');
  const end = html.indexOf('data-menu="format"');
  assert.ok(start >= 0 && end > start, "the 입력 menu block exists");
  const inputMenu = html.slice(start, end);
  assert.ok(inputMenu.includes('data-cmd="insert:chart"'));
  assert.match(inputMenu, /<span class="md-label">차트<\/span>/);

  const bundle = read("apps/hwp-studio/src/command/missing-bundle.ts");
  for (const token of [
    "export class ChartInsertDialog",
    "insertChartAsync(spec)",
  ]) {
    assert.ok(bundle.includes(token), `missing-bundle has ${token}`);
  }
  assert.ok(!bundle.includes("ChartDataEditDialog"), "the stopgap chart data dialog is not shadowing the rich one");
  const dialog = read("apps/hwp-studio/src/upstream/ui/chart-data-dialog.ts");
  for (const token of [
    "export class ChartDataDialog",
    "async open(chart: ChartRefJson): Promise<boolean>",
    "getChartDataAsync(chart.index)",
    "setChartDataAsync(chart.index, edits, true)",
    "setChartDataByIndex(found.index, edits)",
  ]) {
    assert.ok(dialog.includes(token), `chart-data-dialog has ${token}`);
  }
  const insertCommand = read("apps/hwp-studio/src/upstream/command/commands/insert.ts");
  for (const token of [
    "id: 'insert:chart-data-edit'",
    "matchChartRef(await services.wasm.listChartsAsync(), target)",
    "await chartDataDialog.open(matched)",
  ]) {
    assert.ok(insertCommand.includes(token), `insert command has ${token}`);
  }
  const main = read("apps/hwp-studio/src/main.ts");
  assert.ok(main.includes("chartInsertCommand"));
  assert.match(main, /eventBus\.on\('chart-data-edit-request',\s*\(\)\s*=>\s*\{\s*dispatcher\.dispatch\('insert:chart-data-edit'\);\s*\}\);/);
  const bridge = read("apps/hwp-studio/src/core/wasm-bridge.ts");
  for (const method of ["insertChartAsync", "listChartsAsync", "getChartDataAsync", "setChartDataAsync", "listCharts(): ChartRefJson[]", "getChartDataByIndex(index: number): ChartDataResult | null", "setChartDataByIndex(index: number, edits: ChartEditsInput): SetChartDataResult"]) {
    assert.ok(bridge.includes(method), `wasm-bridge has ${method}`);
  }
});

test("the parity row records 차트 as 일부 with source evidence and the summary remains consistent", () => {
  const markdown = read("docs/parity/hwp.md");
  const line = markdown.split(/\r?\n/).find((entry) => entry.startsWith("| 입력 | 차트 |"));
  assert.ok(line, "the 입력 ▸ 차트 row exists");
  const cells = line.slice(1, -1).split("|").map((cell) => cell.trim());
  assert.equal(cells.length, 6);
  assert.deepEqual(cells.slice(0, 4), ["입력", "차트", "차트", "일부"]);
  for (const token of [
    "PD-1194",
    "insert:chart",
    "ChartInsertDialog",
    "insertChart",
    "listCharts",
    "setChartDataByIndex",
    "insert:chart-data-edit",
    "ChartDataDialog",
    "crates/consorsoffice-app/src/hwp_session.rs",
    "crates/consorsoffice-formats/src/hwp_engine/session.rs",
    "apps/hwp-studio/src/command/missing-bundle.ts",
    "apps/hwp-studio/src/upstream/ui/chart-data-dialog.ts",
  ]) {
    assert.ok(cells.join(" | ").includes(token), `row names ${token}`);
  }
  assert.deepEqual(checkParitySummary(REPO), []);
});
