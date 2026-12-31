// PD-1196: nested chart selection addresses (container path, noteRef, body scope) through the
// studio bridge cache and chart target matcher.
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
    const policy = await import("../apps/hwp-studio/src/upstream/engine/picture-hit-policy.ts");
    return { WasmBridge, ...target, ...policy };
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
  { index: 5, section: 0, paragraph: 0, control: 2, container: [{ kind: "endnote", control: 1, paragraph: 2 }] },
];

function makeLayoutRpc() {
  const controls = [
    {
      type: "ole", x: 113.4, y: 155.6, w: 340.2, h: 207.9,
      secIdx: 0, paraIdx: 0, controlIdx: 0, plane: 2, zOrder: 0, stableIndex: [0, 0, 0],
      chartContainer: [],
    },
    {
      type: "ole", x: 120.2, y: 380.9, w: 288.8, h: 207.9,
      secIdx: 0, paraIdx: 0, controlIdx: 0, plane: 2, zOrder: 0, stableIndex: [0, 0, 0, 0, 0, 0],
      cellIdx: 0, cellParaIdx: 0, outerTableControlIdx: 0,
      cellPath: [{ controlIdx: 0, cellIdx: 0, cellParaIdx: 0 }],
      chartContainer: [{ kind: "tableCell", control: 0, paragraph: 0, cell: 0 }],
    },
    {
      type: "ole", x: 121.4, y: 144.3, w: 248.6, h: 207.9,
      secIdx: 0, paraIdx: 0, controlIdx: 0, plane: 2, zOrder: 0, stableIndex: [0, 0, 0, 0, 0, 0],
      cellIdx: 0, cellParaIdx: 0, outerTableControlIdx: 0,
      cellPath: [{ controlIdx: 0, cellIdx: 0, cellParaIdx: 0 }],
      chartContainer: [{ kind: "textbox", control: 0, paragraph: 0 }],
    },
    {
      type: "ole", x: 113.4, y: 77.6, w: 340.2, h: 207.9,
      secIdx: 0, paraIdx: 0, controlIdx: 0, plane: 2, zOrder: 0, stableIndex: [0, 4294967295, 0, 0, 0, 0],
      headerFooter: { kind: "header", outerParaIdx: 4294967295, outerControlIdx: 0 },
      chartContainer: [{ kind: "header", control: 0, paragraph: 0 }],
    },
    {
      type: "ole", x: 50, y: 80, w: 180, h: 120,
      secIdx: 0, paraIdx: 0, controlIdx: 0, plane: 2, zOrder: 0, stableIndex: [0, 0, 0],
      noteRef: { kind: "footnote", sectionIdx: 0, paraIdx: 0, controlIdx: 0, noteParaIdx: 0, innerControlIdx: 0 },
      chartContainer: [{ kind: "footnote", control: 0, paragraph: 0 }],
    },
  ];
  const rpc = {
    async invoke(payload) {
      if (payload.op === "createBlank") {
        return {
          response: {
            ok: true,
            sessionId: "nested-select",
            snapshot: {
              revision: 0,
              sectionCount: 1,
              pageCount: 1,
              paraCounts: [1],
              sourceFormat: "blank",
              pageInfos: [],
              charts: NESTED_REFS,
              initialControlLayouts: { 0: controls },
              editorCache: { sections: [{ totalParagraphs: 1, paragraphs: [{ text: "" }] }] },
            },
          },
        };
      }
      return { response: { ok: true, revision: 0 } };
    },
    reply() { return { accepted: false }; },
    setDirectTransport() {},
    hasTransport() { return true; },
    relay: { add() { return () => {}; } },
  };
  return { rpc, controls };
}

test("bridge preserves nested chart selection metadata in the control layout cache", async () => {
  const { WasmBridge } = await importStudioModules();
  const { rpc, controls } = makeLayoutRpc();
  const bridge = new WasmBridge(rpc);
  await bridge.createNewDocument();
  const cached = bridge.getPageControlLayout(0).controls;
  assert.equal(cached.length, controls.length);
  assert.deepEqual(cached[0].chartContainer, []);
  assert.deepEqual(cached[1].cellPath, [{ controlIdx: 0, cellIdx: 0, cellParaIdx: 0 }]);
  assert.deepEqual(cached[1].chartContainer, [{ kind: "tableCell", control: 0, paragraph: 0, cell: 0 }]);
  assert.equal(cached[1].outerTableControlIdx, 0);
  assert.deepEqual(cached[2].chartContainer, [{ kind: "textbox", control: 0, paragraph: 0 }]);
  assert.deepEqual(cached[3].headerFooter, { kind: "header", outerParaIdx: 4294967295, outerControlIdx: 0 });
  assert.deepEqual(cached[4].noteRef, {
    kind: "footnote", sectionIdx: 0, paraIdx: 0, controlIdx: 0, noteParaIdx: 0, innerControlIdx: 0,
  });
});

test("native chart container paths disambiguate table-cell and textbox charts with identical cell paths", async () => {
  const { chartTargetFromSelection, matchChartRef } = await importStudioModules();
  const common = {
    sec: 0, ppi: 0, ci: 0, type: "ole",
    cellIdx: 0, cellParaIdx: 0, outerTableControlIdx: 0,
    cellPath: [{ controlIdx: 0, cellIdx: 0, cellParaIdx: 0 }],
  };
  const cellRef = chartTargetFromSelection({
    ...common,
    chartContainer: [{ kind: "tableCell", control: 0, paragraph: 0, cell: 0 }],
  });
  assert.equal(matchChartRef(NESTED_REFS, cellRef)?.index, 2);
  const textboxRef = chartTargetFromSelection({
    ...common,
    chartContainer: [{ kind: "textbox", control: 0, paragraph: 0 }],
  });
  assert.equal(matchChartRef(NESTED_REFS, textboxRef)?.index, 3);

  const bareRef = chartTargetFromSelection({ ...common });
  assert.equal(bareRef.chartContainer, undefined);
  assert.equal(
    matchChartRef(NESTED_REFS, bareRef),
    null,
    "a bare same-coordinate selection stays ambiguous",
  );
});

test("body charts marked with an empty container path resolve while bare body refs stay rejected", async () => {
  const { chartTargetFromSelection, matchChartRef } = await importStudioModules();
  const bodyRef = chartTargetFromSelection({
    sec: 0, ppi: 0, ci: 0, type: "ole", chartContainer: [],
  });
  assert.equal(bodyRef.chartContainer?.length, 0);
  assert.equal(matchChartRef(NESTED_REFS, bodyRef)?.index, 1);
  assert.equal(
    matchChartRef(NESTED_REFS, { sec: 0, ppi: 0, ci: 0 }),
    null,
    "legacy bare coordinates still reject the shared address",
  );
});

test("header, footnote and endnote selection refs point at the same chart index as listCharts", async () => {
  const { chartTargetFromSelection, matchChartRef } = await importStudioModules();
  const headerRef = chartTargetFromSelection({
    sec: 0, ppi: 0, ci: 0, type: "ole",
    headerFooter: { kind: "header", outerParaIdx: 4294967295, outerControlIdx: 0 },
    chartContainer: [{ kind: "header", control: 0, paragraph: 0 }],
  });
  assert.equal(matchChartRef(NESTED_REFS, headerRef)?.index, 0);

  const noteRef = chartTargetFromSelection({
    sec: 0, ppi: 0, ci: 0, type: "ole",
    noteRef: { kind: "footnote", sectionIdx: 0, paraIdx: 0, controlIdx: 0, noteParaIdx: 0, innerControlIdx: 0 },
  });
  assert.equal(matchChartRef(NESTED_REFS, noteRef)?.index, 4);

  const endnoteRef = chartTargetFromSelection({
    sec: 0, ppi: 0, ci: 0, type: "ole",
    noteRef: { kind: "endnote", sectionIdx: 0, paraIdx: 0, controlIdx: 1, noteParaIdx: 2, innerControlIdx: 2 },
  });
  assert.equal(matchChartRef(NESTED_REFS, endnoteRef)?.index, 5);

  assert.equal(chartTargetFromSelection({ sec: 0, ppi: 0, ci: 0, type: "image" }), null);
});

test("nested OLE selection controls are supported for header, cell and note-resolved layout items", async () => {
  const { isSupportedPictureControl } = await importStudioModules();
  assert.equal(isSupportedPictureControl({ type: "ole", headerFooter: { kind: "header" } }), true);
  assert.equal(isSupportedPictureControl({ type: "ole", cellPath: [{ controlIdx: 0 }] }), true);
  assert.equal(isSupportedPictureControl({ type: "ole", cellPath: [] }), true);
  assert.equal(isSupportedPictureControl({ type: "ole", missing: true }), true, "body OLE keeps existing policy");
  assert.equal(
    isSupportedPictureControl({ type: "ole", headerFooter: { kind: "header" }, missing: true }),
    false,
    "missing nested OLE placeholders are not selectable",
  );
  assert.equal(
    isSupportedPictureControl({
      type: "image",
      headerFooter: { kind: "header" },
      cellPath: [{ controlIdx: 0 }],
    }),
    false,
    "header/footer images with a nested cellPath keep their existing fail-closed policy",
  );
});
