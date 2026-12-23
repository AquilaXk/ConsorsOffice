// HWP 입력 ▸ 차트 parity row: the pinned engine exposes chart data read/edit for existing charts only,
// and the editor menu has no chart insertion command. The row therefore stays 없음 and records the evidence.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { checkParitySummary } from "./parity-summary-rule.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function loadEngine() {
  globalThis.measureTextWidth = (_font, text) => text.length * 10;
  const mod = await import(pathToFileURL(path.join(REPO, "vendor/rhwp-core/rhwp.js")).href);
  mod.initSync({ module: fs.readFileSync(path.join(REPO, "vendor/rhwp-core/rhwp_bg.wasm")) });
  return mod;
}

test("rhwp engine exposes existing-chart data APIs only and has no chart insertion API", async () => {
  const dts = readText(path.join(REPO, "vendor/rhwp-core/rhwp.d.ts"));
  const methods = [...dts.matchAll(/^\s{4}([A-Za-z][A-Za-z0-9_]*)\([^)]*\): /gm)].map((match) => match[1]);
  const chartMethods = [...new Set(methods.filter((name) => /chart/i.test(name)))].sort((a, b) => a.localeCompare(b));
  assert.deepEqual(chartMethods, ["getChartData", "getChartDataByIndex", "listCharts", "setChartData", "setChartDataByIndex"]);
  assert.equal(chartMethods.some((name) => /^(insert|create|add|new).*chart|chart.*(insert|create|add)/i.test(name)), false);

  const engine = await loadEngine();
  const doc = engine.HwpDocument.createEmpty();
  doc.createBlankDocument();
  try {
    assert.equal(typeof doc.listCharts, "function");
    assert.equal(typeof doc.getChartDataByIndex, "function");
    assert.equal(typeof doc.setChartDataByIndex, "function");
    assert.deepEqual(JSON.parse(doc.listCharts()), []);
    for (const name of ["insertChart", "createChart", "addChart"]) {
      assert.equal(typeof doc[name], "undefined", `${name} must not exist in the pinned engine`);
    }
  } finally {
    doc.free();
  }
});

test("the HWP editor input menu has no chart item and only handles editing an existing chart's data", () => {
  const html = readText(path.join(REPO, "apps/hwp-studio/index.html"));
  const start = html.indexOf('data-menu="insert"');
  const end = html.indexOf('data-menu="format"');
  assert.ok(start >= 0 && end > start, "the 입력 menu block exists");
  const inputMenu = html.slice(start, end);
  assert.equal(inputMenu.includes('data-cmd="insert:chart"'), false);
  assert.equal(/<span class="md-label"[^>]*>차트<\/span>/.test(inputMenu), false);

  const main = readText(path.join(REPO, "apps/hwp-studio/src/main.ts"));
  assert.match(main, /eventBus\.on\('chart-data-edit-request',\s*\(\)\s*=>\s*\{\s*dispatcher\.dispatch\('insert:chart-data-edit'\);\s*\}\);/);
  assert.equal(/'insert:chart'/.test(main), false, "no chart insertion command is dispatched");
});

test("the parity row stays 없음 with source evidence and the summary remains consistent", () => {
  const markdown = readText(path.join(REPO, "docs/parity/hwp.md"));
  const line = markdown.split(/\r?\n/).find((entry) => entry.startsWith("| 입력 | 차트 |"));
  assert.ok(line, "the 입력 ▸ 차트 row exists");
  const cells = line.slice(1, -1).split("|").map((cell) => cell.trim());
  assert.equal(cells.length, 6);
  assert.deepEqual(cells.slice(0, 4), ["입력", "차트", "—", "없음"]);
  for (const token of [
    "vendor/rhwp-core/rhwp.d.ts",
    "listCharts",
    "getChartData",
    "getChartDataByIndex",
    "setChartData",
    "setChartDataByIndex",
    "insertChart",
    "createChart",
    "apps/hwp-studio/index.html",
    "insert:chart-data-edit",
  ]) {
    assert.ok(cells[5].includes(token), `memo names ${token}`);
  }
  assert.deepEqual(checkParitySummary(REPO), []);
});
