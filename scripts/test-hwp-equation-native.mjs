// Native HWP equation path: insert result shape, synchronous property restore from the editor
// cache, update queue payloads, and fail-closed validation in WasmBridge.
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

function makeRpc({ controls = [] } = {}) {
  const sent = [];
  let revision = 0;
  const rpc = {
    async invoke(payload) {
      sent.push(payload);
      if (payload.op === "createBlank") {
        return {
          response: {
            ok: true,
            sessionId: "eq-session",
            snapshot: {
              revision,
              sectionCount: 1,
              pageCount: 1,
              paraCounts: [1],
              sourceFormat: "blank",
              pageInfos: [],
              editorCache: {
                sections: [{ totalParagraphs: 1, paragraphs: [{ text: "", controls }] }],
              },
            },
          },
        };
      }
      if (payload.op === "renderEquationPreview") {
        return { response: { ok: true, svg: `<svg class="hwp-eq-svg" data-len="${String(payload.script).length}"></svg>` } };
      }
      if (payload.op === "executeBatch" || payload.op === "executeCommand") {
        revision += 1;
        return {
          response: {
            ok: true,
            revision,
            pageCount: 1,
            sectionCount: 1,
            paraCounts: [2],
            canUndo: true,
            canRedo: false,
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

test("insertEquation returns an object and restores the requested defaults synchronously", async () => {
  const WasmBridge = await importBridge();
  const { rpc, sent } = makeRpc();
  const bridge = new WasmBridge(rpc);
  await bridge.createNewDocument();

  const result = bridge.insertEquation(0, 0, 0, "", 1000, 0);
  assert.deepEqual(result, { ok: true, paraIdx: 0, controlIdx: 0 });
  assert.equal(typeof result, "object", "insert.ts checks result.ok on an object, not a JSON string");

  const props = bridge.getEquationProperties(0, 0, 0);
  assert.equal(props.script, "");
  assert.equal(props.fontSize, 1000);
  assert.equal(props.color, 0);
  assert.equal(props.baseline, 0);
  assert.equal(props.fontName, "");

  await bridge.flushPendingOps();
  const batch = sent.find((p) => p.op === "executeBatch");
  assert.ok(batch, "insert queues an atomic batch");
  assert.deepEqual(batch.commands[0], { InsertEquation: { section: 0, paragraph_index: 0, script: "" } });
  assert.deepEqual(batch.commands[1], {
    UpdateEquation: {
      section: 0,
      paragraph: 0,
      control_index: 0,
      script: "",
      base_size_pt: 10,
      color: { r: 0, g: 0, b: 0 },
    },
  });
});

test("setEquationProperties merges the patch, updates the cache and queues UpdateEquation", async () => {
  const WasmBridge = await importBridge();
  const { rpc, sent } = makeRpc();
  const bridge = new WasmBridge(rpc);
  await bridge.createNewDocument();
  bridge.insertEquation(0, 0, 0, "", 1000, 0);
  await bridge.flushPendingOps();

  const applied = bridge.setEquationProperties(0, 0, 0, undefined, undefined, {
    script: "x^2 + y^2 = z^2",
    fontSize: 1400,
    color: 0x0000ff,
  });
  assert.deepEqual(JSON.parse(applied), { ok: true });
  const immediate = bridge.getEquationProperties(0, 0, 0);
  assert.equal(immediate.script, "x^2 + y^2 = z^2");
  assert.equal(immediate.fontSize, 1400);
  assert.equal(immediate.color, 0x0000ff);

  await bridge.flushPendingOps();
  const update = sent.filter((p) => p.op === "executeCommand").at(-1);
  assert.ok(update, "property edit queues UpdateEquation");
  assert.deepEqual(update.command, {
    UpdateEquation: {
      section: 0,
      paragraph: 0,
      control_index: 0,
      script: "x^2 + y^2 = z^2",
      base_size_pt: 14,
      color: { r: 255, g: 0, b: 0 },
    },
  });
});

test("getEquationProperties restores engine-cached equation properties after load", async () => {
  const WasmBridge = await importBridge();
  const { rpc } = makeRpc({
    controls: [{
      kind: "equation",
      char_offset: 0,
      script: "a over b",
      fontSize: 1500,
      color: 255,
      width: 1200,
      height: 800,
      treatAsChar: false,
      baseline: 0,
      fontName: "",
    }],
  });
  const bridge = new WasmBridge(rpc);
  await bridge.createNewDocument();
  const props = bridge.getEquationProperties(0, 0, 0);
  assert.equal(props.script, "a over b");
  assert.equal(props.fontSize, 1500);
  assert.equal(props.color, 255);
  assert.equal(props.width, 1200);
  assert.equal(props.height, 800);
  assert.equal(props.treatAsChar, false);
});

test("equation methods fail closed on invalid input, missing targets and unsupported places", async () => {
  const WasmBridge = await importBridge();
  const { rpc, sent } = makeRpc();
  const bridge = new WasmBridge(rpc);
  await bridge.createNewDocument();
  const before = sent.length;

  assert.throws(() => bridge.insertEquation(0, 0, 0, "x".repeat(8001)), /허용 길이/);
  assert.throws(() => bridge.insertEquation(0, 0, 0, "x", 99), /글자 크기/);
  assert.throws(() => bridge.insertEquation(0, 0, 0, "x", 1000, -1), /색상/);
  assert.throws(() => bridge.insertEquation(-1, 0, 0, ""), /구역 인덱스/);
  assert.equal(sent.length, before, "rejected inserts enqueue nothing");
  assert.equal(bridge.getParagraphCount(0), 1, "rejected insert does not touch the cache");

  assert.throws(() => bridge.getEquationProperties(0, 0, 0), /수식 컨트롤/);
  assert.throws(() => bridge.setEquationProperties(0, 0, 0, undefined, undefined, { script: "x" }), /수식 컨트롤/);
  assert.throws(() => bridge.getEquationProperties(0, 0, 0, 0, 0), /수식 컨트롤/);

  bridge.insertEquation(0, 0, 0, "x+1", 1000, 0);
  await bridge.flushPendingOps();
  const beforeInvalid = sent.length;
  assert.throws(
    () => bridge.setEquationProperties(0, 0, 0, undefined, undefined, { baseline: 5 }),
    /지원하지 않는 수식 속성/,
  );
  assert.throws(
    () => bridge.setEquationProperties(0, 0, 0, undefined, undefined, { script: "y".repeat(8001) }),
    /허용 길이/,
  );
  assert.equal(sent.length, beforeInvalid, "rejected updates enqueue nothing");
  assert.equal(bridge.getEquationProperties(0, 0, 0).script, "x+1", "rejected update leaves the value intact");
});

test("renderEquationPreviewAsync sends the script, size and color to the native renderer", async () => {
  const WasmBridge = await importBridge();
  const { rpc, sent } = makeRpc();
  const bridge = new WasmBridge(rpc);
  await bridge.createNewDocument();
  const svg = await bridge.renderEquationPreviewAsync("x^2", 1200, 0xff0000);
  assert.match(svg, /hwp-eq-svg/);
  const request = sent.filter((p) => p.op === "renderEquationPreview").at(-1);
  assert.deepEqual(request, {
    op: "renderEquationPreview",
    sessionId: "eq-session",
    script: "x^2",
    fontSize: 1200,
    color: 0xff0000,
  });
  assert.equal(await bridge.renderEquationPreviewAsync("   "), "", "empty script needs no render");
  await assert.rejects(() => bridge.renderEquationPreviewAsync("x", 99), /글자 크기/);
  await assert.rejects(() => bridge.renderEquationPreviewAsync("x".repeat(8001)), /허용 길이/);
});
