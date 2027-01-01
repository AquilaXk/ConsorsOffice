// PD-1208: cell by-path, header/footer and EMF picture/shape property RPCs in WasmBridge.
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

function makeRpc({ controls = [], extraCache = {} } = {}) {
  const sent = [];
  let revision = 0;
  const rpc = {
    async invoke(payload) {
      sent.push(payload);
      if (payload.op === "createBlank") {
        return {
          response: {
            ok: true,
            sessionId: "object-props-session",
            snapshot: {
              revision,
              sectionCount: 1,
              pageCount: 1,
              paraCounts: [1],
              sourceFormat: "blank",
              pageInfos: [],
              editorCache: {
                sections: [{ totalParagraphs: 1, paragraphs: [{ text: "", controls, tables: extraCache.tables ?? [] }] }],
                ...(extraCache.headerFooters ? { headerFooters: extraCache.headerFooters } : {}),
              },
            },
          },
        };
      }
      if ([
        "setPictureProperties", "setShapeProperties", "setCellPictureProperties",
        "setCellShapeProperties", "setHeaderFooterPictureProperties",
        "setHeaderFooterShapeProperties",
      ].includes(payload.op)) {
        revision += 1;
        return {
          response: {
            ok: true,
            revision,
            pageCount: 1,
            sectionCount: 1,
            paraCounts: [1],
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

const cachedControls = [
  {
    kind: "picture",
    char_offset: 0,
    pictureProps: { width: 12000, height: 9000, rotationAngle: 45, captionDirection: "Right" },
  },
  {
    kind: "emf",
    char_offset: 0,
    pictureProps: { width: 7000, height: 5600, textWrap: "TopAndBottom" },
  },
  {
    kind: "shape",
    char_offset: 0,
    shapeProps: { width: 16000, height: 8000, fillType: "gradient", shadowColor: 123456 },
  },
  {
    kind: "textbox",
    char_offset: 0,
    shapeProps: { width: 5000, height: 3000, tbVerticalAlign: "Center" },
  },
];

test("getPictureProperties and getShapeProperties restore cached engine properties including EMF", async () => {
  const WasmBridge = await importBridge();
  const { rpc } = makeRpc({ controls: cachedControls });
  const bridge = new WasmBridge(rpc);
  await bridge.createNewDocument();

  const picture = bridge.getPictureProperties(0, 0, 0);
  assert.equal(picture.width, 12000);
  assert.equal(picture.rotationAngle, 45);
  assert.equal(picture.captionDirection, "Right");
  const emf = bridge.getPictureProperties(0, 0, 1);
  assert.equal(emf.width, 7000);
  assert.equal(emf.textWrap, "TopAndBottom");
  assert.equal(bridge.getPictureProperties(0, 0, 2), null, "missing picture is null");

  const shape = bridge.getShapeProperties(0, 0, 0);
  assert.equal(shape.width, 16000);
  assert.equal(shape.fillType, "gradient");
  assert.equal(shape.shadowColor, 123456);

  const textbox = bridge.getShapeProperties(0, 0, 1);
  assert.equal(textbox.width, 5000);
  assert.equal(textbox.tbVerticalAlign, "Center");
  assert.equal(bridge.getShapeProperties(0, 0, 2), null, "missing shape is null");
});

test("setPictureProperties and setShapeProperties update the cache and queue mutation ops", async () => {
  const WasmBridge = await importBridge();
  const { rpc, sent } = makeRpc({ controls: cachedControls });
  const bridge = new WasmBridge(rpc);
  await bridge.createNewDocument();

  const picturePatch = { rotationAngle: 90, captionDirection: "Bottom", width: 14000 };
  assert.deepEqual(JSON.parse(bridge.setPictureProperties(0, 0, 0, picturePatch)), { ok: true });
  assert.equal(bridge.getPictureProperties(0, 0, 0).rotationAngle, 90);
  assert.equal(bridge.getPictureProperties(0, 0, 0).width, 14000);

  const emfPatch = { width: 6100, rotationAngle: 45, textWrap: "BehindText", description: "EMF" };
  assert.deepEqual(JSON.parse(bridge.setPictureProperties(0, 0, 1, emfPatch)), { ok: true });
  assert.equal(bridge.getPictureProperties(0, 0, 1).rotationAngle, 45);
  assert.equal(bridge.getPictureProperties(0, 0, 1).textWrap, "BehindText");

  const shapePatch = { fillType: "solid", shadowColor: 654321, width: 18000 };
  assert.deepEqual(JSON.parse(bridge.setShapeProperties(0, 0, 0, shapePatch)), { ok: true });
  assert.equal(bridge.getShapeProperties(0, 0, 0).fillType, "solid");
  assert.equal(bridge.getShapeProperties(0, 0, 0).width, 18000);

  await bridge.flushPendingOps();
  const pictureOp = sent.find((p) => p.op === "setPictureProperties" && p.controlIndex === 0);
  assert.deepEqual(pictureOp, {
    op: "setPictureProperties",
    sessionId: "object-props-session",
    section: 0,
    para: 0,
    controlIndex: 0,
    patch: picturePatch,
    includeDirtyPagesMax: 4,
    includeCacheSync: true,
    caretPos: pictureOp.caretPos,
  });
  const emfOp = sent.find((p) => p.op === "setPictureProperties" && p.controlIndex === 1);
  assert.equal(emfOp.patch.rotationAngle, 45);
  const shapeOp = sent.find((p) => p.op === "setShapeProperties");
  assert.deepEqual(shapeOp, {
    op: "setShapeProperties",
    sessionId: "object-props-session",
    section: 0,
    para: 0,
    controlIndex: 0,
    patch: shapePatch,
    includeDirtyPagesMax: 4,
    includeCacheSync: true,
    caretPos: shapeOp.caretPos,
  });

  assert.throws(() => bridge.setPictureProperties(0, 0, 2, { rotationAngle: 10 }), /그림 컨트롤/);
  assert.throws(() => bridge.setShapeProperties(0, 0, 2, { rotationAngle: 10 }), /도형 컨트롤/);
});

const nestedCache = {
  tables: [{
    tableIndex: 0,
    dims: { rows: 1, cols: 2, cell_count: 2 },
    bboxes: [],
    cells: [
      {
        row: 0, col: 0, rowSpan: 1, colSpan: 1, paragraphs: [""],
        paragraphControls: [[
          { kind: "picture", pictureProps: { width: 3200, height: 4800, rotationAngle: 0 } },
        ]],
      },
      {
        row: 0, col: 1, rowSpan: 1, colSpan: 1, paragraphs: [""],
        paragraphControls: [[
          { kind: "shape", shapeProps: { width: 9635, fillType: "solid" } },
          { kind: "textbox", shapeProps: { width: 5000, tbVerticalAlign: "Center" } },
        ]],
      },
    ],
  }],
  headerFooters: {
    0: {
      section_index: 0,
      headers: [{
        apply_page: "both", text: "", paragraphs: ["", ""], is_page_number: false,
        paragraphControls: [
          [{ kind: "picture", pictureProps: { width: 7000, rotationAngle: -25 } }],
          [{ kind: "shape", shapeProps: { height: 1500 } }],
        ],
      }],
      footers: [{
        apply_page: "both", text: "", paragraphs: [""], is_page_number: false,
        paragraphControls: [[
          { kind: "emf", pictureProps: { width: 6500, rotationAngle: 12, textWrap: "BehindText" } },
        ]],
      }],
    },
  },
};

const textboxFallbackControls = [
  {
    kind: "textbox",
    char_offset: 0,
    shapeProps: { width: 9000 },
    paragraphData: [{
      controls: [{ kind: "shape", shapeProps: { width: 4321, fillType: "solid" } }],
      tables: [],
    }],
  },
];

test("cell by-path property RPCs restore cached props and queue normalized mutations", async () => {
  const WasmBridge = await importBridge();
  const { rpc, sent } = makeRpc({ extraCache: { tables: nestedCache.tables, headerFooters: nestedCache.headerFooters } });
  const bridge = new WasmBridge(rpc);
  await bridge.createNewDocument();

  const picPath = [{ controlIdx: 0, cellIdx: 0, cellParaIdx: 0 }];
  const shapePath = [{ controlIndex: 0, cellIndex: 1, cellParaIndex: 0 }];
  const picture = bridge.getCellPicturePropertiesByPath(0, 0, picPath, 0);
  assert.equal(picture.width, 3200);
  assert.equal(picture.height, 4800);
  assert.equal(bridge.getCellPicturePropertiesByPath(0, 0, picPath, 1), null);
  assert.equal(bridge.getCellPicturePropertiesByPath(0, 0, [{ controlIdx: 0, cellIdx: 9, cellParaIdx: 0 }], 0), null);

  const shape = bridge.getCellShapePropertiesByPath(0, 0, shapePath, 0);
  assert.equal(shape.width, 9635);
  assert.equal(shape.fillType, "solid");
  const textbox = bridge.getCellShapePropertiesByPath(0, 0, shapePath, 1);
  assert.equal(textbox.width, 5000);
  assert.equal(textbox.tbVerticalAlign, "Center");
  assert.equal(bridge.getCellShapePropertiesByPath(0, 0, shapePath, 2), null);

  const picturePatch = { rotationAngle: 30, width: 9000 };
  assert.deepEqual(JSON.parse(bridge.setCellPicturePropertiesByPath(0, 0, picPath, 0, picturePatch)), { ok: true });
  assert.equal(bridge.getCellPicturePropertiesByPath(0, 0, picPath, 0).rotationAngle, 30);
  assert.equal(bridge.getCellPicturePropertiesByPath(0, 0, picPath, 0).width, 9000);

  const shapePatch = { fillType: "gradient", gradientType: 2, width: 8000 };
  assert.deepEqual(JSON.parse(bridge.setCellShapePropertiesByPath(0, 0, shapePath, 0, shapePatch)), { ok: true });
  assert.equal(bridge.getCellShapePropertiesByPath(0, 0, shapePath, 0).fillType, "gradient");
  assert.equal(bridge.getCellShapePropertiesByPath(0, 0, shapePath, 0).width, 8000);

  await bridge.flushPendingOps();
  const picOp = sent.find((p) => p.op === "setCellPictureProperties");
  assert.deepEqual(picOp, {
    op: "setCellPictureProperties",
    sessionId: "object-props-session",
    section: 0,
    para: 0,
    cellPath: [{ controlIndex: 0, cellIndex: 0, cellParaIndex: 0 }],
    innerControlIdx: 0,
    patch: picturePatch,
    includeDirtyPagesMax: 4,
    includeCacheSync: true,
    caretPos: picOp.caretPos,
  });
  const shapeOp = sent.find((p) => p.op === "setCellShapeProperties");
  assert.deepEqual(shapeOp, {
    op: "setCellShapeProperties",
    sessionId: "object-props-session",
    section: 0,
    para: 0,
    cellPath: [{ controlIndex: 0, cellIndex: 1, cellParaIndex: 0 }],
    innerControlIdx: 0,
    patch: shapePatch,
    includeDirtyPagesMax: 4,
    includeCacheSync: true,
    caretPos: shapeOp.caretPos,
  });

  assert.throws(() => bridge.setCellPicturePropertiesByPath(0, 0, "not-a-path", 0, {}), /셀 경로/);
  assert.throws(() => bridge.setCellPicturePropertiesByPath(0, 0, picPath, 1, {}), /그림 컨트롤/);
  assert.throws(() => bridge.setCellShapePropertiesByPath(0, 0, shapePath, 2, {}), /도형 컨트롤/);
});

test("cell by-path lookup falls back to text box inner paragraphs", async () => {
  const WasmBridge = await importBridge();
  const { rpc } = makeRpc({ controls: textboxFallbackControls });
  const bridge = new WasmBridge(rpc);
  await bridge.createNewDocument();
  const shape = bridge.getCellShapePropertiesByPath(
    0, 0, [{ controlIdx: 0, cellIdx: 0, cellParaIdx: 0 }], 0,
  );
  assert.equal(shape.width, 4321);
  assert.equal(shape.fillType, "solid");
  assert.equal(
    bridge.getCellShapePropertiesByPath(0, 0, [{ controlIdx: 0, cellIdx: 1, cellParaIdx: 0 }], 0),
    null,
  );
});

test("header/footer property RPCs address the kind and definition index", async () => {
  const WasmBridge = await importBridge();
  const { rpc, sent } = makeRpc({ extraCache: { tables: nestedCache.tables, headerFooters: nestedCache.headerFooters } });
  const bridge = new WasmBridge(rpc);
  await bridge.createNewDocument();
  const SENTINEL = 0xffffffff;

  const headerPicture = bridge.getHeaderFooterPictureProperties(0, SENTINEL, 0, 0, 0, "header");
  assert.equal(headerPicture.width, 7000);
  assert.equal(headerPicture.rotationAngle, -25);
  const headerShape = bridge.getHeaderFooterShapeProperties(0, SENTINEL, 0, 1, 0, "header");
  assert.equal(headerShape.height, 1500);
  const footerEmf = bridge.getHeaderFooterPictureProperties(0, SENTINEL, 0, 0, 0, "footer");
  assert.equal(footerEmf.width, 6500);
  assert.equal(footerEmf.rotationAngle, 12);
  assert.equal(footerEmf.textWrap, "BehindText");
  assert.equal(bridge.getHeaderFooterPictureProperties(0, SENTINEL, 0, 1, 0, "header"), null);
  assert.equal(bridge.getHeaderFooterPictureProperties(0, SENTINEL, 1, 0, 0, "header"), null);

  const picturePatch = { width: 7500, rotationAngle: 10 };
  assert.deepEqual(
    JSON.parse(bridge.setHeaderFooterPictureProperties(0, SENTINEL, 0, 0, 0, picturePatch, "header")),
    { ok: true },
  );
  assert.equal(bridge.getHeaderFooterPictureProperties(0, SENTINEL, 0, 0, 0, "header").rotationAngle, 10);

  const shapePatch = { height: 2000, captionText: "머리말 도형" };
  assert.deepEqual(
    JSON.parse(bridge.setHeaderFooterShapeProperties(0, SENTINEL, 0, 1, 0, shapePatch, "header")),
    { ok: true },
  );
  assert.equal(bridge.getHeaderFooterShapeProperties(0, SENTINEL, 0, 1, 0, "header").height, 2000);

  const footerPatch = { rotationAngle: 22, textWrap: "Square" };
  assert.deepEqual(
    JSON.parse(bridge.setHeaderFooterPictureProperties(0, SENTINEL, 0, 0, 0, footerPatch, "footer")),
    { ok: true },
  );
  assert.equal(bridge.getHeaderFooterPictureProperties(0, SENTINEL, 0, 0, 0, "footer").rotationAngle, 22);

  await bridge.flushPendingOps();
  const headerOp = sent.find((p) => p.op === "setHeaderFooterPictureProperties" && p.kind === "header");
  assert.deepEqual(headerOp, {
    op: "setHeaderFooterPictureProperties",
    sessionId: "object-props-session",
    section: 0,
    kind: "header",
    outerParaIdx: SENTINEL,
    outerControlIdx: 0,
    para: 0,
    controlIndex: 0,
    patch: picturePatch,
    includeDirtyPagesMax: 4,
    includeCacheSync: true,
    caretPos: headerOp.caretPos,
  });
  const shapeOp = sent.find((p) => p.op === "setHeaderFooterShapeProperties");
  assert.deepEqual(shapeOp, {
    op: "setHeaderFooterShapeProperties",
    sessionId: "object-props-session",
    section: 0,
    kind: "header",
    outerParaIdx: SENTINEL,
    outerControlIdx: 0,
    para: 1,
    controlIndex: 0,
    patch: shapePatch,
    includeDirtyPagesMax: 4,
    includeCacheSync: true,
    caretPos: shapeOp.caretPos,
  });
  const footerOp = sent.find((p) => p.op === "setHeaderFooterPictureProperties" && p.kind === "footer");
  assert.equal(footerOp.patch.rotationAngle, 22);
  assert.throws(
    () => bridge.setHeaderFooterPictureProperties(0, SENTINEL, 0, 1, 0, {}, "header"),
    /그림 컨트롤/,
  );
});
