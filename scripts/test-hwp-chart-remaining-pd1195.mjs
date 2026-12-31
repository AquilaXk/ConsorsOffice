// PD-1195: nested chart container addresses in the studio bridge cache, selection matching,
// chart kind edits, and protected/distribution export operations exposed by the bridge.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");

async function importStudioModules() {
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
    const target = await import("../apps/hwp-studio/src/upstream/core/chart-data-target.ts");
    return { WasmBridge, ...target };
  } finally {
    aliasHook.deregister();
  }
}

const NESTED_REFS = [
  { index: 0, section: 0, paragraph: 4294967295, control: 0, container: [{ kind: "header", control: 0, paragraph: 0 }] },
  { index: 1, section: 0, paragraph: 0, control: 0 },
  { index: 2, section: 0, paragraph: 0, control: 0, container: [{ kind: "tableCell", control: 0, paragraph: 0, cell: 0 }] },
  { index: 3, section: 0, paragraph: 0, control: 0, container: [{ kind: "textbox", control: 0, paragraph: 0 }] },
  { index: 4, section: 0, paragraph: 0, control: 0, container: [{ kind: "footnote", control: 0, paragraph: 0 }] },
];

function makeRpc() {
  const sent = [];
  let revision = 0;
  const chartData = {
    ok: true,
    chart: 3,
    kind: "pie",
    axis: "category",
    plot: "pie",
    labelsShared: true,
    labelsMultiLevel: false,
    labels: ["C1", "C2"],
    series: [{ name: "셀 계열", values: ["41", "42"] }],
  };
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
              charts: NESTED_REFS,
              editorCache: { sections: [{ totalParagraphs: 1, paragraphs: [{ text: "" }] }] },
            },
          },
        };
      }
      if (payload.op === "getChartDataByIndex") return { response: structuredClone(chartData) };
      if (payload.op === "setChartDataByIndex" && payload.edits?.dryRun === true) {
        return { response: { ok: true, result: { ok: true, chart: 3, changedCount: 1, dryRun: true, kind: payload.edits.kind } } };
      }
      if (payload.op === "setChartDataByIndex") {
        revision += 1;
        return {
          response: {
            ok: true,
            result: { ok: true, chart: 3, changedCount: 1, kind: payload.edits.kind, wrote: ["nestedCopy"] },
            revision,
            pageCount: 1,
            sectionCount: 1,
            paraCounts: [1],
            canUndo: true,
            canRedo: false,
            dirtyPages: [0],
            charts: NESTED_REFS,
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

test("nested chart container addresses hydrate the sync listCharts cache", async () => {
  const { WasmBridge } = await importStudioModules();
  const { rpc } = makeRpc();
  const bridge = new WasmBridge(rpc);
  await bridge.createNewDocument();
  assert.deepEqual(bridge.listCharts(), NESTED_REFS);
});

test("selection matching resolves table-cell, textbox and header charts through container addresses", async () => {
  const { matchChartRef } = await importStudioModules();
  const cellOnly = NESTED_REFS.filter((ref) => ref.container?.[0]?.kind !== "textbox");
  const cell = matchChartRef(cellOnly, {
    sec: 0,
    ppi: 0,
    ci: 0,
    cellPath: [{ controlIndex: 0, cellIndex: 0, cellParaIndex: 0 }],
  });
  assert.equal(cell?.index, 2);
  const nestedPath = { sec: 0, ppi: 0, ci: 0, cellPath: [{ controlIndex: 0, cellIndex: 0, cellParaIndex: 0 }] };
  assert.equal(
    matchChartRef(NESTED_REFS, nestedPath),
    null,
    "tableCell and textbox share path coordinates, so an ambiguous selection is rejected"
  );
  const textboxOnly = NESTED_REFS.filter((ref) => ref.container?.[0]?.kind !== "tableCell");
  const textboxHit = matchChartRef(textboxOnly, nestedPath);
  assert.equal(textboxHit?.index, 3);
  const header = matchChartRef(NESTED_REFS, {
    sec: 0,
    ppi: 0,
    ci: 0,
    headerFooter: { kind: "header", outerParaIdx: 4294967295, outerControlIdx: 0 },
  });
  assert.equal(header?.index, 0);
  const body = matchChartRef(NESTED_REFS, { sec: 0, ppi: 0, ci: 0 });
  assert.equal(body, null, "an unqualified body selection is rejected while a nested chart shares its coordinates");
  const bodyOnly = NESTED_REFS.filter((ref) => !ref.container);
  assert.equal(matchChartRef(bodyOnly, { sec: 0, ppi: 0, ci: 0 })?.index, 1);
});

test("nested chart edits by index carry kind through dryRun and the optimistic cache", async () => {
  const { WasmBridge } = await importStudioModules();
  const { rpc, sent } = makeRpc();
  const bridge = new WasmBridge(rpc);
  await bridge.createNewDocument();
  const data = await bridge.getChartDataAsync(2);
  assert.equal(data.kind, "pie");
  const edits = { kind: "bar", labels: ["C1", "C2"], series: [{ name: "셀 계열", values: ["41", "42"] }] };
  const probe = await bridge.setChartDataAsync(2, edits, true);
  assert.equal(probe.ok, true);
  assert.equal(sent.filter((p) => p.op === "setChartDataByIndex").at(-1).edits.kind, "bar");
  const result = bridge.setChartDataByIndex(2, edits);
  assert.equal(result.ok, true);
  const optimistic = bridge.getChartDataByIndex(2);
  assert.equal(optimistic.kind, "bar");
  assert.equal(optimistic.plot, "bar");
  await bridge.flushPendingOps();
  const write = sent.filter((p) => p.op === "setChartDataByIndex").at(-1);
  assert.equal(write.index, 2);
  assert.equal(write.edits.kind, "bar");
});

test("protected and distribution export methods remain exposed on the bridge", () => {
  const bridge = fs.readFileSync(path.join(REPO, "apps/hwp-studio/src/core/wasm-bridge.ts"), "utf8");
  for (const method of [
    "async exportHwpProtected(): Promise<Uint8Array>",
    "async exportHwpxProtected(): Promise<Uint8Array>",
    "async exportHwpDistribution(options?:",
    "async verifyProtectedBytes(data: Uint8Array)",
  ]) {
    assert.ok(bridge.includes(method), `wasm-bridge has ${method}`);
  }
  const target = fs.readFileSync(path.join(REPO, "apps/hwp-studio/src/upstream/core/chart-data-target.ts"), "utf8");
  assert.ok(target.includes("kind?: 'column' | 'bar' | 'line' | 'pie'"));
});
