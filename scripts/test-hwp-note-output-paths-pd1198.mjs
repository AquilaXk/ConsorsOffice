// PD-1198: note-scoped object bridge methods, output/print contracts and UI note routing.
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
    const policy = await import("../apps/hwp-studio/src/upstream/engine/picture-hit-policy.ts");
    return { WasmBridge: bridgeMod.WasmBridge, ...policy };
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
  bridge.sessionId = "hs-note";
  bridge._sessionGeneration = 1;
  return { bridge, calls };
}

const NOTE_REF = {
  kind: "footnote",
  sectionIdx: 0,
  paraIdx: 0,
  controlIdx: 1,
  noteParaIdx: 2,
  innerControlIdx: 0,
};

test("note object properties prefetch, normalize and filter patches", async () => {
  const { WasmBridge, isSupportedPictureControl } = await importBridge();
  const { bridge, calls } = makeBridge(WasmBridge, async (payload) => {
    if (payload.op === "getNoteObjectProperties") {
      if (payload.objectType === "picture") {
        return {
          ok: true,
          properties: {
            width: 3600,
            height: 2400,
            treatAsChar: true,
            textWrap: "BehindText",
            description: "각주 그림",
          },
        };
      }
      return {
        ok: true,
        properties: {
          width: 4200,
          height: 1800,
          treatAsChar: false,
          textWrap: "TopAndBottom",
          horzOffset: 300,
          vertOffset: -100,
          strokeColor: 1122867,
          strokeWidth: 250,
          fillColor: 16777215,
        },
      };
    }
    return { ok: true, revision: 2, pageCount: 1, dirtyPages: [] };
  });

  const picture = await bridge.prefetchNoteObjectProperties(NOTE_REF, "picture");
  assert.equal(picture.width, 3600);
  assert.equal(picture.description, "각주 그림");
  assert.equal(picture.vertRelTo, "Para", "defaults fill the dialog contract");
  assert.equal(bridge.getNoteObjectProperties(NOTE_REF, "picture").textWrap, "BehindText");
  assert.deepEqual(calls[0], {
    op: "getNoteObjectProperties",
    sessionId: "hs-note",
    noteRef: NOTE_REF,
    objectType: "picture",
  });

  bridge.setNoteObjectProperties(NOTE_REF, "picture", {
    width: 3000,
    description: "수정",
    horzOffset: 999,
    rotationAngle: 45,
  });
  await bridge.flushPendingOps();
  const pictureSet = calls.find((c) => c.op === "setNoteObjectProperties");
  assert.deepEqual(pictureSet.patch, {
    width: 3000,
    description: "수정",
    horzOffset: 999,
    rotationAngle: 45,
  });
  assert.deepEqual(pictureSet.noteRef, NOTE_REF);

  const shape = await bridge.prefetchNoteObjectProperties(NOTE_REF, "shape");
  assert.equal(shape.borderColor, 1122867, "shape stroke aliases fill the dialog contract");
  assert.equal(shape.borderWidth, 250);
  assert.equal(shape.fillBgColor, 16777215);
  bridge.setNoteObjectProperties(NOTE_REF, "shape", {
    borderColor: 255,
    borderWidth: 120,
    fillBgColor: 65280,
    horzOffset: 500,
    vertOffset: 200,
    width: 4400,
    unknownKey: true,
  });
  await bridge.flushPendingOps();
  const shapeSet = calls.filter((c) => c.op === "setNoteObjectProperties").pop();
  assert.deepEqual(shapeSet.patch, {
    strokeColor: 255,
    strokeWidth: 120,
    fillColor: 65280,
    horzOffset: 500,
    vertOffset: 200,
    width: 4400,
  });
  assert.deepEqual(
    shapeSet.noteRef,
    NOTE_REF,
    "the noteRef address is preserved in camelCase for the engine",
  );
  assert.equal(isSupportedPictureControl({ type: "ole", noteRef: NOTE_REF }), true);
  assert.equal(isSupportedPictureControl({ type: "image", noteRef: NOTE_REF }), true);
  assert.equal(isSupportedPictureControl({ type: "equation", noteRef: NOTE_REF }), true);
});

test("note equation, table, move, resize and delete methods send note-scoped payloads", async () => {
  const { WasmBridge } = await importBridge();
  const { bridge, calls } = makeBridge(WasmBridge, async (payload) => {
    if (payload.op === "getNoteObjectProperties" && payload.objectType === "equation") {
      return {
        ok: true,
        properties: {
          script: "a over b",
          fontSize: 1100,
          color: 0,
          width: 0,
          height: 0,
          treatAsChar: true,
        },
      };
    }
    if (payload.op === "getNoteObjectProperties" && payload.objectType === "table") {
      return {
        ok: true,
        properties: {
          pageBreak: "Cell",
          pageBreakCode: 1,
          repeatHeader: true,
          treatAsChar: true,
          cellSpacing: 0,
          tableWidth: 5670,
          tableHeight: 2268,
          outerLeft: 0,
          outerRight: 0,
          outerTop: 425,
          outerBottom: 425,
          borderFillId: 1,
          textWrap: "TopAndBottom",
        },
      };
    }
    return { ok: true, revision: 3, pageCount: 1, dirtyPages: [] };
  });

  await bridge.prefetchNoteObjectProperties(NOTE_REF, "equation");
  assert.deepEqual(bridge.getNoteEquationProperties(NOTE_REF), {
    script: "a over b",
    fontSize: 1100,
    color: 0,
    width: 0,
    height: 0,
    treatAsChar: true,
    baseline: 0,
    fontName: "",
  });
  bridge.setNoteEquationProperties(NOTE_REF, { script: "x + y", fontSize: 1200, color: 255 });
  await bridge.flushPendingOps();
  const eqSet = calls.find((c) => c.op === "setNoteObjectProperties" && c.objectType === "equation");
  assert.deepEqual(eqSet.patch, { script: "x + y", fontSize: 1200, color: 255 });
  assert.equal(bridge.getNoteObjectProperties(NOTE_REF, "equation").script, "x + y");

  await bridge.prefetchNoteObjectProperties(NOTE_REF, "table");
  const tableProps = bridge.getNoteTableProperties(NOTE_REF);
  assert.equal(tableProps.tableWidth, 5670);
  assert.equal(tableProps.pageBreak, 1);
  bridge.setNoteTableProperties(NOTE_REF, {
    repeatHeader: false,
    pageBreak: 2,
    tableWidth: 6000,
    outerLeft: 100,
  });
  await bridge.flushPendingOps();
  const tableSet = calls.filter((c) => c.op === "setNoteObjectProperties").pop();
  assert.deepEqual(tableSet.patch, {
    repeatHeader: false,
    pageBreak: "Table",
    width: 6000,
    outerMarginLeft: 100,
  });

  bridge.moveNoteObject(NOTE_REF, "picture", 3, 1);
  bridge.resizeNoteObject(NOTE_REF, "picture", 3600, 2400);
  bridge.deleteNoteObject(NOTE_REF, "photo");
  await bridge.flushPendingOps();
  const move = calls.find((c) => c.op === "moveNoteObject");
  assert.equal(move.targetNoteParaIdx, 3);
  assert.equal(move.targetRunIndex, 1);
  const resize = calls.find((c) => c.op === "resizeNoteObject");
  assert.equal(resize.width, 3600);
  assert.equal(resize.height, 2400);
  const del = calls.find((c) => c.op === "deleteNoteObject");
  assert.equal(del.objectType, "photo");
  assert.deepEqual(del.noteRef, NOTE_REF);
  assert.throws(
    () => bridge.getNoteEquationProperties({ ...NOTE_REF, noteParaIdx: 99 }),
    /먼저 불러와야/,
    "uncached note addresses cannot silently fall back to root values",
  );
});

test("note copy and cut return the clipboard payload and apply the overflow delta", async () => {
  const { WasmBridge } = await importBridge();
  const { bridge, calls } = makeBridge(WasmBridge, async (payload) => {
    if (payload.op === "copyNoteObject") {
      return {
        ok: true,
        objectType: "table",
        text: "[표 2x1]",
        object: { Table: { rows: [] } },
      };
    }
    if (payload.op === "cutNoteObject") {
      return {
        ok: true,
        result: {
          ok: true,
          cut: true,
          deleted: true,
          objectType: "table",
          text: "[표 2x1]",
        },
        revision: 4,
        pageCount: 3,
        dirtyPages: [0, 2],
        paraCounts: [1],
      };
    }
    return { ok: true };
  });
  const copied = await bridge.copyNoteObjectAsync(NOTE_REF, "table");
  assert.equal(copied.text, "[표 2x1]");
  assert.equal(bridge.getClipboardText(), "[표 2x1]");
  const cut = await bridge.cutNoteObjectAsync(NOTE_REF, "table");
  assert.equal(cut.cut, true);
  assert.equal(bridge.pageCount, 3, "overflow page count from the delta is applied");
  const cutCall = calls.find((c) => c.op === "cutNoteObject");
  assert.equal(cutCall.includeDirtyPagesMax, 4);
  assert.equal(cutCall.includeCacheSync, true);
  assert.deepEqual(cutCall.noteRef, NOTE_REF);
});

test("studio routes note object edits through noteRef instead of root addresses", () => {
  const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");
  const picture = read("apps/hwp-studio/src/upstream/engine/input-handler-picture.ts");
  assert.match(picture, /getObjectProperties[\s\S]{0,300}if \(ref\.noteRef\)/);
  assert.match(picture, /setObjectProperties[\s\S]{0,300}setNoteObjectProperties/);
  assert.match(picture, /deleteObjectControl[\s\S]{0,400}deleteNoteObject/);
  assert.match(picture, /prefetchNoteObjectProps/);
  const handler = read("apps/hwp-studio/src/upstream/engine/input-handler.ts");
  assert.match(handler, /getPictureObjectContextMenuItems[\s\S]{0,1200}ref\?\.noteRef/);
  assert.match(handler, /copyNoteObjectAsync/);
  assert.match(handler, /findNoteTableAtClick/);
  assert.match(handler, /prefetchNoteObjectProperties\(nr, 'table'\)/);
  const tableHandler = read("apps/hwp-studio/src/upstream/engine/input-handler-table.ts");
  assert.match(tableHandler, /getNoteObjectProperties\(ref\.noteRef, 'table'\)/);
  assert.match(tableHandler, /resizeNoteObject|setNoteObjectProperties/);
  const keyboard = read("apps/hwp-studio/src/upstream/engine/input-handler-keyboard.ts");
  assert.match(keyboard, /deleteSelectedObject[\s\S]{0,500}deleteNoteObject/);
  const insert = read("apps/hwp-studio/src/upstream/command/commands/insert.ts");
  assert.match(insert, /prefetchNoteObjectProperties/);
  assert.match(insert, /deleteNoteObject/);
  const table = read("apps/hwp-studio/src/upstream/command/commands/table.ts");
  assert.match(table, /noteRef[\s\S]{0,500}prefetchNoteObjectProperties/);
  assert.match(table, /deleteNoteObject/);
  const dialog = read("apps/hwp-studio/src/upstream/ui/table-cell-props-dialog.ts");
  assert.match(dialog, /setNoteTableProperties/);
  const pictureDialog = read("apps/hwp-studio/src/upstream/ui/picture-props-dialog.ts");
  assert.match(pictureDialog, /noteRef[\s\S]{0,800}getNoteObjectProperties/);
  const print = read("crates/consorsoffice-app/ui/hwp-print.js");
  assert.match(print, /"use", "symbol"/);
});
