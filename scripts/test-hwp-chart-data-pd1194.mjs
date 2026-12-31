// PD-1194: native HWP chart enumeration/data caches in the studio bridge and the rich
// chart-data dialog contract (async open + dryRun, sync queued write, no stubbed sync methods).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");

async function importBridge() {
  const { registerHooks } = await import("node:module");
  const hwpSrcRoot = path.join(REPO, "apps/hwp-studio/src");
  const hwpUpstreamRoot = path.join(hwpSrcRoot, "upstream");
  const resolveCandidate = (baseDir, rel) => {
    const clean = rel.replace(/\.(?:ts|js)$/, "");
    for (const cand of [
      path.join(baseDir, rel),
      path.join(baseDir, `${clean}.ts`),
      path.join(baseDir, clean, "index.ts"),
    ]) {
      if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand;
    }
    return null;
  };
  const aliasHook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier.startsWith("@/")) {
        const rel = specifier.slice(2);
        const hit = resolveCandidate(hwpSrcRoot, rel) || resolveCandidate(hwpUpstreamRoot, rel);
        if (hit) return nextResolve(pathToFileURL(hit).href, context);
      }
      if ((specifier.startsWith("./") || specifier.startsWith("../")) && context.parentURL?.startsWith("file://")) {
        const parentDir = path.dirname(fileURLToPath(context.parentURL));
        const direct = resolveCandidate(parentDir, specifier);
        if (direct) return nextResolve(pathToFileURL(direct).href, context);
        if (parentDir.startsWith(hwpUpstreamRoot)) {
          const relFromUpstream = path.relative(hwpUpstreamRoot, path.resolve(parentDir, specifier));
          const overlayHit = resolveCandidate(hwpSrcRoot, relFromUpstream);
          if (overlayHit) return nextResolve(pathToFileURL(overlayHit).href, context);
        }
      }
      return nextResolve(specifier, context);
    },
  });
  try {
    const { WasmBridge } = await import("../apps/hwp-studio/src/core/wasm-bridge.ts");
    return WasmBridge;
  } finally {
    aliasHook.deregister();
  }
}

const CHART_REFS = [{ index: 0, section: 0, paragraph: 0, control: 0 }];
const CHART_DATA = {
  ok: true,
  chart: 1,
  axis: "category",
  plot: "line",
  labelsShared: true,
  labelsMultiLevel: false,
  labels: ["1분기", "2분기"],
  series: [
    { name: "매출", values: ["10", "20"] },
    { name: "비용", values: ["4", "5"] },
  ],
};

function makeRpc({ snapshotCharts = CHART_REFS, deltaCharts = CHART_REFS, dryRunResult = { ok: true, chart: 1, changedCount: 2, dryRun: true } } = {}) {
  const sent = [];
  let revision = 0;
  let chartData = structuredClone(CHART_DATA);
  const rpc = {
    async invoke(payload) {
      sent.push(payload);
      if (payload.op === "createBlank") {
        return {
          response: {
            ok: true,
            sessionId: "chart-session",
            snapshot: {
              revision,
              sectionCount: 1,
              pageCount: 1,
              paraCounts: [1],
              sourceFormat: "blank",
              pageInfos: [],
              charts: snapshotCharts,
              editorCache: {
                sections: [{ totalParagraphs: 1, paragraphs: [{ text: "" }] }],
              },
            },
          },
        };
      }
      if (payload.op === "listCharts") {
        return { response: { ok: true, charts: CHART_REFS } };
      }
      if (payload.op === "getChartDataByIndex") {
        return { response: structuredClone(chartData) };
      }
      if (payload.op === "setChartDataByIndex" && payload.edits?.dryRun === true) {
        return { response: { ok: true, result: dryRunResult } };
      }
      if (payload.op === "setChartDataByIndex") {
        revision += 1;
        const edits = payload.edits ?? {};
        if (Array.isArray(edits.labels)) chartData = { ...chartData, labels: edits.labels.map(String) };
        if (Array.isArray(edits.series)) {
          chartData = {
            ...chartData,
            series: edits.series.map((series, i) => ({
              name: series.name ?? chartData.series[i]?.name ?? null,
              values: (series.values ?? []).map(String),
            })),
          };
        }
        return {
          response: {
            ok: true,
            revision,
            pageCount: 1,
            sectionCount: 1,
            paraCounts: [1],
            canUndo: true,
            canRedo: false,
            dirtyPages: [0],
            charts: deltaCharts,
          },
        };
      }
      return { response: { ok: true, revision } };
    },
    reply() { return { accepted: false }; },
    setDirectTransport() {},
    hasTransport() { return true; },
    relay: { add() { return () => {}; } },
  };
  return { rpc, sent };
}

test("snapshot charts hydrate the sync listCharts cache used by menus and dialog address matching", async () => {
  const WasmBridge = await importBridge();
  const { rpc } = makeRpc();
  const bridge = new WasmBridge(rpc);
  await bridge.createNewDocument();

  const charts = bridge.listCharts();
  assert.deepEqual(charts, CHART_REFS);
  charts[0].paragraph = 99;
  assert.deepEqual(bridge.listCharts(), CHART_REFS, "sync listCharts returns a defensive copy");
  assert.equal(bridge.getChartDataByIndex(0), null, "chart data cache starts empty");
});

test("getChartDataAsync warms the sync cache and setChartDataByIndex queues an optimistic edit", async () => {
  const WasmBridge = await importBridge();
  const { rpc, sent } = makeRpc();
  const bridge = new WasmBridge(rpc);
  await bridge.createNewDocument();

  const data = await bridge.getChartDataAsync(0);
  assert.deepEqual(data.series, CHART_DATA.series);
  assert.deepEqual(bridge.getChartDataByIndex(0), data, "sync read returns cached chart data");

  const edits = {
    labels: ["1분기", "2분기", "3분기"],
    series: [
      { name: "매출", values: ["11", "22", "33"] },
      { name: "비용", values: ["4", "5", "6"] },
    ],
    structure: true,
  };
  const result = bridge.setChartDataByIndex(0, edits);
  assert.equal(result.ok, true);
  assert.equal(result.chart, 1);
  assert.ok(result.changedCount > 0);
  const optimistic = bridge.getChartDataByIndex(0);
  assert.deepEqual(optimistic.labels, edits.labels);
  assert.deepEqual(optimistic.series[0].values, edits.series[0].values);

  await bridge.flushPendingOps();
  const write = sent.filter((p) => p.op === "setChartDataByIndex").at(-1);
  assert.deepEqual(write, {
    op: "setChartDataByIndex",
    sessionId: "chart-session",
    index: 0,
    edits,
    includeDirtyPagesMax: 4,
    includeCacheSync: true,
    caretPos: { section: 0, para: 0, offset: 0 },
  });
  assert.equal(bridge.getChartDataByIndex(0), null, "delta invalidates the chart data cache");
});

test("setChartDataAsync dryRun returns the core validation result without queueing a mutation", async () => {
  const WasmBridge = await importBridge();
  const { rpc, sent } = makeRpc({
    dryRunResult: { ok: false, invalid: [{ reason: "valueNotNumber", message: "value must be a number" }] },
  });
  const bridge = new WasmBridge(rpc);
  await bridge.createNewDocument();

  const edits = { labels: ["a"], series: [{ values: ["x"] }], structure: true };
  const probe = await bridge.setChartDataAsync(0, edits, true);
  assert.equal(probe.ok, false);
  assert.equal(probe.invalid[0].reason, "valueNotNumber");
  const request = sent.filter((p) => p.op === "setChartDataByIndex").at(-1);
  assert.equal(request.edits.dryRun, true);
  assert.deepEqual(request.edits.series, edits.series);
  assert.equal(
    sent.filter((p) => p.op === "setChartDataByIndex").length,
    1,
    "dryRun sends one validation request"
  );
});

test("listChartsAsync refreshes the sync cache and deltas update/retain chart addresses", async () => {
  const WasmBridge = await importBridge();
  const { rpc } = makeRpc({ snapshotCharts: [] });
  const bridge = new WasmBridge(rpc);
  await bridge.createNewDocument();
  assert.deepEqual(bridge.listCharts(), [], "empty snapshot leaves no charts");

  assert.deepEqual(await bridge.listChartsAsync(), CHART_REFS);
  assert.deepEqual(bridge.listCharts(), CHART_REFS);

  await bridge.insertChartAsync({ section: 0, paragraph: 1, kind: "bar" });
  assert.deepEqual(bridge.listCharts(), CHART_REFS, "delta charts hydrate the cache");
});

test("the studio command and dialog use the async chart path and no sync stub remains", () => {
  const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");
  const bridge = read("apps/hwp-studio/src/core/wasm-bridge.ts");
  const dialog = read("apps/hwp-studio/src/upstream/ui/chart-data-dialog.ts");
  const insert = read("apps/hwp-studio/src/upstream/command/commands/insert.ts");
  const bundle = read("apps/hwp-studio/src/command/missing-bundle.ts");
  const main = read("apps/hwp-studio/src/main.ts");

  for (const stub of [
    "listCharts(): unknown[] { return []; }",
    "getChartDataByIndex(): null { return null; }",
    "setChartDataByIndex(): string { return UNSUPPORTED_JSON; }",
  ]) {
    assert.ok(!bridge.includes(stub), `bridge stub removed: ${stub}`);
  }
  for (const token of [
    "listCharts(): ChartRefJson[]",
    "getChartDataByIndex(index: number): ChartDataResult | null",
    "setChartDataByIndex(index: number, edits: ChartEditsInput): SetChartDataResult",
    "async listChartsAsync(): Promise<ChartRefJson[]>",
    "async getChartDataAsync(index: number): Promise<ChartDataResult>",
    "async setChartDataAsync(index: number, edits: ChartEditsInput, dryRun = false): Promise<SetChartDataResult>",
  ]) {
    assert.ok(bridge.includes(token), `bridge exposes ${token}`);
  }
  assert.ok(dialog.includes("async open(chart: ChartRefJson): Promise<boolean>"));
  assert.ok(dialog.includes("this.wasm.getChartDataAsync(chart.index)"));
  assert.ok(dialog.includes("this.wasm.setChartDataAsync(chart.index, edits, true)"));
  assert.ok(dialog.includes("this.wasm.setChartDataByIndex(found.index, edits)"));
  assert.ok(insert.includes("id: 'insert:chart-data-edit'"));
  assert.ok(insert.includes("matchChartRef(await services.wasm.listChartsAsync(), target)"));
  assert.ok(insert.includes("await chartDataDialog.open(matched)"));
  assert.ok(!bundle.includes("export class ChartDataEditDialog"), "duplicate stopgap dialog removed");
  assert.ok(!bundle.includes("chartDataEditCommand"), "duplicate command override removed");
  assert.ok(!main.includes("chartDataEditCommand"));
  assert.ok(main.includes("dispatcher.dispatch('insert:chart-data-edit')"));
});
