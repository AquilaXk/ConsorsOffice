// PD-1199: extended note-object property bridge filter and studio offset-move / canvas wiring.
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
    const bridgeMod = await import("../apps/hwp-studio/src/core/wasm-bridge.ts");
    return bridgeMod.WasmBridge;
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
  bridge.sessionId = "hs-note-ext";
  bridge._sessionGeneration = 1;
  return { bridge, calls };
}

const NOTE_REF = {
  kind: "footnote",
  sectionIdx: 0,
  paraIdx: 0,
  controlIdx: 0,
  noteParaIdx: 0,
  innerControlIdx: 0,
};

test("note object patch filter accepts extended picture/shape/table keys and drops unknown keys", async () => {
  const WasmBridge = await importBridge();
  const { bridge, calls } = makeBridge(WasmBridge, async () => ({ ok: true }));
  bridge.setNoteObjectProperties(NOTE_REF, "picture", {
    rotationAngle: 30,
    horzFlip: true,
    cropLeft: 100,
    cropTop: 50,
    brightness: 20,
    contrast: -10,
    effect: "GrayScale",
    horzOffset: 300,
    vertOffset: -100,
    horzRelTo: "Paper",
    vertRelTo: "Paper",
    horzAlign: "Center",
    unknownKey: true,
  });
  bridge.setNoteObjectProperties(NOTE_REF, "shape", {
    rotationAngle: 45,
    horzFlip: true,
    horzRelTo: "Para",
    borderColor: 255,
    borderWidth: 120,
    fillBgColor: 65280,
    tbMarginLeft: 200,
    roundRate: 50,
    unknownShapeKey: true,
  });
  bridge.setNoteObjectProperties(NOTE_REF, "table", {
    horzOffset: 750,
    vertOffset: -750,
    horzRelTo: "Paper",
    restrictInPage: true,
    bogus: 1,
  });
  await bridge.flushPendingOps();
  const sets = calls.filter((c) => c.op === "setNoteObjectProperties");
  const picture = sets.find((c) => c.objectType === "picture");
  assert.deepEqual(picture.patch, {
    rotationAngle: 30,
    horzFlip: true,
    cropLeft: 100,
    cropTop: 50,
    brightness: 20,
    contrast: -10,
    effect: "GrayScale",
    horzOffset: 300,
    vertOffset: -100,
    horzRelTo: "Paper",
    vertRelTo: "Paper",
    horzAlign: "Center",
  });
  assert.equal("unknownKey" in picture.patch, false);
  const shape = sets.find((c) => c.objectType === "shape");
  assert.deepEqual(shape.patch, {
    rotationAngle: 45,
    horzFlip: true,
    horzRelTo: "Para",
    strokeColor: 255,
    strokeWidth: 120,
    fillColor: 65280,
    tbMarginLeft: 200,
    roundRate: 50,
  });
  assert.equal("unknownShapeKey" in shape.patch, false);
  const table = sets.find((c) => c.objectType === "table");
  assert.deepEqual(table.patch, {
    horzOffset: 750,
    vertOffset: -750,
    horzRelTo: "Paper",
    restrictInPage: true,
  });
  assert.equal("bogus" in table.patch, false);
});

test("studio moves note objects by offsets and renders rotated text runs", () => {
  const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");
  const table = read("apps/hwp-studio/src/upstream/engine/input-handler-table.ts");
  assert.match(table, /moveSelectedTable[\s\S]{0,900}getNoteObjectProperties\(ref\.noteRef, 'table'\)/);
  assert.match(table, /moveSelectedTable[\s\S]{0,1400}horzOffset: baseH \+ deltaH/);
  assert.match(table, /moveSelectedPicture[\s\S]{0,900}if \(ref\.noteRef\)/);
  assert.match(table, /moveSelectedPicture[\s\S]{0,1600}horzOffset: baseH \+ deltaH/);
  assert.doesNotMatch(table, /export function moveSelectedPicture[\s\S]{0,200}if \(!ref \|\| ref\.noteRef\) return/);
  const picture = read("apps/hwp-studio/src/upstream/engine/input-handler-picture.ts");
  assert.doesNotMatch(picture, /export function updatePictureMoveDrag[\s\S]{0,180}noteRef/);
  const mouse = read("apps/hwp-studio/src/upstream/engine/input-handler-mouse.ts");
  assert.match(mouse, /pictureMoveState = \{[\s\S]{0,300}noteRef: ref\.noteRef/);
  const canvas = read("apps/hwp-studio/src/core/hwp2x-canvas.ts");
  assert.match(canvas, /case 'rotatedTextRun':/);
  assert.match(canvas, /ctx\.rotate\(angleDeg \* Math\.PI \/ 180\)/);
});

test("note property engine scopes extended props to note objects and persists them", () => {
  const props = fs.readFileSync(
    path.join(REPO, "crates/consorsoffice-formats/src/hwp_engine/note_props.rs"),
    "utf8",
  );
  assert.match(props, /HWP5_NOTE_META_STREAM: &str = "EoNoteMeta"/);
  assert.match(props, /HWPX_NOTE_META_PART: &str = "Contents\/eo-note-meta\.json"/);
  assert.match(props, /pub\(crate\) const PICTURE_EXT_KEYS/);
  const render = fs.readFileSync(
    path.join(REPO, "crates/consorsoffice-formats/src/hwp_engine/note_render.rs"),
    "utf8",
  );
  assert.match(render, /apply_note_object_props/);
  assert.match(render, /transform_picture_op/);
  const layout = fs.readFileSync(
    path.join(REPO, "crates/consorsoffice-formats/src/hwp_engine/note_layout.rs"),
    "utf8",
  );
  assert.match(layout, /place_typeset_note_chunked/);
  assert.match(layout, /split_k/);
});
