// PD-1193: native HWP page control layout cache, equation delete path, and fail-closed
// boundaries for legacy OLE promotion and cell/note equation property dialogs.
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

const EQUATION_LAYOUT = {
  type: "equation",
  x: 113.386,
  y: 131.72,
  w: 45.536,
  h: 23.2,
  secIdx: 0,
  paraIdx: 1,
  controlIdx: 0,
  plane: 2,
  zOrder: 0,
  stableIndex: [0, 1, 0],
};

const TABLE_LAYOUT = {
  type: "table",
  x: 113.386,
  y: 159.28,
  w: 566.933,
  h: 60.48,
  secIdx: 0,
  paraIdx: 1,
  controlIdx: 0,
  plane: 2,
  zOrder: 0,
  stableIndex: [0, 1, 0],
  wrap: "topAndBottom",
};

function makeRpc({ controls = [], pageTrees = {} } = {}) {
  const sent = [];
  let revision = 0;
  let deleteApplied = false;
  const rpc = {
    async invoke(payload) {
      sent.push(payload);
      if (payload.op === "createBlank") {
        return {
          response: {
            ok: true,
            sessionId: "layout-session",
            snapshot: {
              revision,
              sectionCount: 1,
              pageCount: 2,
              paraCounts: [1, 1],
              sourceFormat: "blank",
              pageInfos: [],
              initialLayerTrees: { 0: { widthPx: 793.7, heightPx: 1122.5, layers: [], debugOps: [] } },
              initialControlLayouts: { 0: [EQUATION_LAYOUT] },
              editorCache: {
                sections: [{ totalParagraphs: 2, paragraphs: [{ text: "" }, { text: "", controls }] }],
              },
            },
          },
        };
      }
      if (payload.op === "getPageLayerTree") {
        const tree = pageTrees[payload.pageIndex];
        return {
          response: tree
            ? { ok: true, pageIndex: payload.pageIndex, revision, layerTree: tree.layerTree, controlLayout: tree.controlLayout }
            : { ok: false, error: "page not found" },
        };
      }
      if (payload.op === "executeCommand" || payload.op === "executeBatch") {
        revision += 1;
        const isDelete = payload.op === "executeCommand" && payload.command?.DeleteEquation;
        if (isDelete) deleteApplied = true;
        return {
          response: {
            ok: true,
            revision,
            pageCount: 2,
            sectionCount: 1,
            paraCounts: [1, 1],
            canUndo: true,
            canRedo: false,
            dirtyPages: [0],
            dirtyControlLayouts: { 0: deleteApplied ? [] : [EQUATION_LAYOUT] },
          },
        };
      }
      return { response: { ok: true } };
    },
    reply() { return { accepted: false }; },
    setDirectTransport() {},
    hasTransport() { return true; },
    relay: { add() { return () => {}; } },
  };
  return { rpc, sent };
}

test("getPageControlLayout serves snapshot controls, fetched page trees and delta updates", async () => {
  const WasmBridge = await importBridge();
  const { rpc, sent } = makeRpc({
    controls: [{ kind: "equation", char_offset: 0, script: "x^2" }],
    pageTrees: {
      1: {
        layerTree: { widthPx: 793.7, heightPx: 1122.5, layers: [], debugOps: [] },
        controlLayout: [TABLE_LAYOUT],
      },
    },
  });
  const bridge = new WasmBridge(rpc);
  let viewSync = 0;
  bridge.onViewSyncNeeded = () => { viewSync += 1; };
  await bridge.createNewDocument();

  const cached = bridge.getPageControlLayout(0);
  assert.equal(cached.controls.length, 1);
  assert.equal(cached.controls[0].type, "equation");
  assert.equal(cached.controls[0].paraIdx, 1);

  const missing = bridge.getPageControlLayout(1);
  assert.deepEqual(missing.controls, []);
  await bridge.flushPendingOps();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(sent.some((p) => p.op === "getPageLayerTree" && p.pageIndex === 1));
  const fetched = bridge.getPageControlLayout(1);
  assert.equal(fetched.controls.length, 1);
  assert.equal(fetched.controls[0].type, "table");
  assert.ok(viewSync > 0);

  bridge.deleteEquationControl(0, 1, 0);
  await bridge.flushPendingOps();
  const afterDelete = bridge.getPageControlLayout(0);
  assert.deepEqual(afterDelete.controls, [], "dirty page control layout updates from the delta");
});

test("deleteEquationControl removes the cached equation and queues DeleteEquation", async () => {
  const WasmBridge = await importBridge();
  const { rpc, sent } = makeRpc({
    controls: [{ kind: "equation", char_offset: 0, script: "x^2", fontSize: 1200, color: 0 }],
  });
  const bridge = new WasmBridge(rpc);
  await bridge.createNewDocument();
  assert.equal(bridge.getEquationProperties(0, 1, 0).script, "x^2");

  const result = bridge.deleteEquationControl(0, 1, 0);
  assert.deepEqual(JSON.parse(result), { ok: true });
  assert.throws(() => bridge.getEquationProperties(0, 1, 0), /수식 컨트롤/);
  await bridge.flushPendingOps();
  const command = sent.filter((p) => p.op === "executeCommand").at(-1);
  assert.deepEqual(command.command, {
    DeleteEquation: { section: 0, paragraph: 1, control_index: 0 },
  });

  const before = sent.length;
  assert.throws(() => bridge.deleteEquationControl(0, 1, 3), /수식 컨트롤/);
  assert.throws(() => bridge.deleteEquationControl(0, 1, 0, [{ controlIndex: 0, cellIndex: 0, cellParaIndex: 0 }]), /수식 컨트롤/);
  assert.throws(() => bridge.deleteEquationControl(0, 1, 0, undefined, { kind: "footnote" }), /수식 컨트롤/);
  assert.throws(() => bridge.deleteEquationControl(0, 1, 0, undefined, undefined, { kind: "header" }), /수식 컨트롤/);
  assert.equal(sent.length, before, "rejected deletes enqueue nothing");
});

test("promoteOleEquation fails closed without queueing a mutation", async () => {
  const WasmBridge = await importBridge();
  const { rpc, sent } = makeRpc();
  const bridge = new WasmBridge(rpc);
  await bridge.createNewDocument();
  const before = sent.length;
  const promoted = JSON.parse(bridge.promoteOleEquation(0, 1, 0));
  assert.equal(promoted.ok, false);
  assert.match(promoted.error, /지원하지 않습니다/);
  assert.equal(sent.length, before, "legacy OLE promotion queues nothing");
});

test("missing cell and note equation controls stay fail-closed", async () => {
  const WasmBridge = await importBridge();
  const { rpc, sent } = makeRpc();
  const bridge = new WasmBridge(rpc);
  await bridge.createNewDocument();
  const before = sent.length;
  assert.throws(() => bridge.getEquationProperties(0, 1, 0, 0, 0), /수식 컨트롤/);
  assert.throws(() => bridge.setEquationProperties(0, 1, 0, 0, 0, { script: "x" }), /수식 컨트롤/);
  assert.throws(() => bridge.getNoteEquationProperties({ kind: "footnote" }), /각주/);
  assert.throws(() => bridge.setNoteEquationProperties({ kind: "endnote" }, { script: "x" }), /각주/);
  assert.equal(sent.length, before, "missing cell/note equation edits queue nothing");
});
