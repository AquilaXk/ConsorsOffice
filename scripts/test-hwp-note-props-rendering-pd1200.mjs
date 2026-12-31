// PD-1200: note object style rendering wiring, textbox-aware note addresses and encrypted
// metadata bridge/studio source contracts.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");

async function withHwpHooks(fn) {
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
  const hook = registerHooks({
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
    return await fn();
  } finally {
    hook.deregister();
  }
}

function makeBridge(WasmBridge, handler) {
  const calls = [];
  const rpc = {
    async invoke(payload) {
      calls.push(payload);
      const response = await handler(payload);
      return { response };
    },
    reply() { return { accepted: true }; },
    setDirectTransport() {},
    hasTransport() { return true; },
    relay: { add() { return () => {}; } },
  };
  const bridge = new WasmBridge(rpc);
  bridge.sessionId = "hs-note-props";
  bridge._sessionGeneration = 1;
  return { bridge, calls };
}

test("bridge preserves objectKind/note objectType and resolves textbox requests exactly", async () => {
  const WasmBridge = await withHwpHooks(async () => {
    const bridgeMod = await import("../apps/hwp-studio/src/core/wasm-bridge.ts");
    return bridgeMod.WasmBridge;
  });
  const pictureSource = fs.readFileSync(
    path.join(REPO, "apps/hwp-studio/src/upstream/engine/input-handler-picture.ts"),
    "utf8",
  );
  assert.match(
    pictureSource,
    /const hinted = ref\.noteRef\?\.objectType \?\? ref\.objectKind;/,
  );
  assert.match(pictureSource, /case 'textbox': return 'textbox';/);
  assert.match(pictureSource, /objectKind: ctrl\.objectKind/);

  const { bridge, calls } = makeBridge(WasmBridge, async () => ({ ok: true }));
  const noteRef = {
    kind: "footnote",
    sectionIdx: 0,
    paraIdx: 0,
    controlIdx: 0,
    noteParaIdx: 2,
    innerControlIdx: 0,
    objectType: "textbox",
  };
  bridge.storeControlLayout(0, [
    {
      type: "shape",
      objectKind: "textbox",
      x: 10, y: 20, w: 30, h: 40,
      noteRef,
    },
    {
      type: "shape",
      objectKind: "shape",
      x: 10, y: 80, w: 30, h: 40,
      noteRef: { ...noteRef, objectType: "shape" },
    },
  ]);
  const controls = bridge.getPageControlLayout(0).controls;
  assert.equal(controls.length, 2);
  assert.equal(controls[0].objectKind, "textbox");
  assert.equal(controls[0].noteRef.objectType, "textbox");
  assert.equal(controls[1].objectKind, "shape");
  assert.equal(controls[1].noteRef.objectType, "shape");

  bridge.setNoteObjectProperties(noteRef, "textbox", {
    captionText: "각주 캡션",
    fillPatType: 0,
    roundRate: 20,
    unknownKey: 1,
  });
  await bridge.flushPendingOps();
  const set = calls.find((call) => call.op === "setNoteObjectProperties");
  assert.equal(set.objectType, "textbox");
  assert.deepEqual(set.patch, { captionText: "각주 캡션", fillPatType: 0, roundRate: 20 });
  assert.equal("unknownKey" in set.patch, false);
});

test("studio canvas and engine render stored-only note fields with encrypted metadata", () => {
  const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");
  const canvas = read("apps/hwp-studio/src/core/hwp2x-canvas.ts");
  for (const token of [
    "case 'fillGradient':",
    "case 'fillHatch':",
    "case 'clipPathPush':",
    "case 'transformPush':",
    "case 'drawEllipse':",
    "ctx.scale(flipH ? -1 : 1, flipV ? -1 : 1)",
  ]) {
    assert.ok(canvas.includes(token), `canvas handles ${token}`);
  }
  const props = read("crates/consorsoffice-formats/src/hwp_engine/note_props.rs");
  assert.match(props, /"captionText"/);
  assert.match(props, /pub\(crate\) fn note_props_for_export/);
  assert.match(props, /pub\(crate\) fn migrate_note_props_for_document/);
  assert.match(props, /decrypt_hwp5_note_stream/);
  assert.match(props, /decrypt_hwpx_manifest_entry/);
  assert.match(props, /patch_hwp5_distribution_note_meta/);
  const style = read("crates/consorsoffice-formats/src/hwp_engine/note_render_style.rs");
  for (const token of [
    "build_fill_ops",
    "build_border_ops",
    "build_effect_ops",
    "build_line_arrows",
    "build_caption_ops",
  ]) {
    assert.ok(style.includes(token), `style helper ${token}`);
  }
  const layout = read("crates/consorsoffice-formats/src/hwp_engine/control_layout.rs");
  assert.match(layout, /pub object_kind: Option<&'static str>/);
  assert.match(layout, /pub object_type: Option<&'static str>/);
  const encrypt = read("crates/consorsoffice-formats/src/hwp_engine/encrypt.rs");
  assert.match(encrypt, /normalized\.eq_ignore_ascii_case\("EoNoteMeta"\)/);
  assert.match(encrypt, /encrypt_distribution_note_meta/);
  const noteRender = read("crates/consorsoffice-formats/src/hwp_engine/note_render.rs");
  assert.match(noteRender, /item\.object_kind/);
  assert.match(noteRender, /flip_h/);
  const canvasBridge = read("crates/consorsoffice-formats/src/hwp_engine/paint_bridge.rs");
  assert.match(canvasBridge, /"kind": "vectorPath"/);
  assert.match(canvasBridge, /"cmd": "concatTransform"/);
});
