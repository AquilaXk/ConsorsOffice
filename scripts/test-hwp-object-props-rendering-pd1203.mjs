// PD-1203: extended object property rendering, nested cell contexts and cell memos.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readText } from "./test-support/read-text.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const read = (rel) => readText(path.join(REPO, rel));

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

function nestedSnapshot() {
  const innerTable = {
    tableIndex: 0,
    dims: { rows: 1, cols: 2, cell_count: 2 },
    bboxes: [],
    cells: [
      {
        row: 0,
        col: 0,
        rowSpan: 1,
        colSpan: 1,
        paragraphs: ["왼쪽"],
        paragraphControls: [[]],
        paragraphTables: [[]],
      },
      {
        row: 0,
        col: 1,
        rowSpan: 1,
        colSpan: 1,
        paragraphs: ["안쪽 셀 뒤", "x + y"],
        paragraphControls: [
          [{
            kind: "field", field_kind: "hyperlink", char_offset: 2, text: "셀링크",
            name: "https://example.com/inner", command: "https://example.com/inner",
            uri: "https://example.com/inner", fieldId: 5, fieldIndex: 0, charStart: 2, charEnd: 5,
          }],
          [{
            kind: "equation", char_offset: 0, script: "x + y", fontSize: 1100,
            color: 0, width: 0, height: 0, treatAsChar: true, baseline: 0, fontName: "",
          }],
        ],
        paragraphTables: [[], []],
      },
    ],
    treatAsChar: true,
    repeatHeader: true,
    pageBreakCode: 1,
    cellSpacing: 0,
  };
  const outerCells = [
    {
      row: 0,
      col: 0,
      rowSpan: 1,
      colSpan: 1,
      paragraphs: ["본문"],
      paragraphControls: [[]],
      paragraphTables: [[]],
    },
    {
      row: 0,
      col: 1,
      rowSpan: 1,
      colSpan: 1,
      paragraphs: ["바깥 셀 뒤", "", "p + q"],
      paragraphControls: [[], [], [{ kind: "equation", char_offset: 0, script: "p + q", fontSize: 1100 }]],
      paragraphTables: [[], [innerTable], []],
    },
  ];
  return {
    revision: 0,
    sectionCount: 1,
    pageCount: 1,
    paraCounts: [1],
    sourceFormat: "hwp",
    pageInfos: [{ pageIndex: 0, pageNumber: 1, width: 793.7, height: 1122.5, sectionIndex: 0 }],
    memos: [],
    memoShapes: [],
    nextMemoId: 1,
    initialControlLayouts: {
      0: [
        {
          type: "equation", x: 140, y: 1007, w: 12, h: 15,
          secIdx: 0, paraIdx: 0, controlIdx: 0, plane: 2, zOrder: 0,
          noteRef: {
            kind: "footnote", sectionIdx: 0, paraIdx: 0, controlIdx: 0,
            noteParaIdx: 1, innerControlIdx: 0,
          },
        },
        {
          type: "equation", x: 30, y: 120, w: 15, h: 12,
          secIdx: 0, paraIdx: 0, controlIdx: 0, plane: 2, zOrder: 0,
          cellIdx: 1, cellParaIdx: 1, outerTableControlIdx: 0,
          cellPath: [
            { controlIndex: 0, cellIndex: 1, cellParaIndex: 1 },
            { controlIndex: 0, cellIndex: 1, cellParaIndex: 1 },
          ],
        },
      ],
    },
    editorCache: {
      sections: [{
        totalParagraphs: 1,
        paragraphs: [{
          text: "본문",
          controls: [{
            kind: "table", char_offset: 0, table_index: 0, rows: 1, cols: 2,
          }],
          tables: [{
            tableIndex: 0,
            dims: { rows: 1, cols: 2, cell_count: 2 },
            bboxes: [
              { row: 0, col: 0, row_span: 1, col_span: 1, page_index: 0, x_mm: 10, y_mm: 20, width_mm: 30, height_mm: 20 },
              { row: 0, col: 1, row_span: 1, col_span: 1, page_index: 0, x_mm: 40, y_mm: 20, width_mm: 30, height_mm: 20 },
            ],
            cells: outerCells,
            treatAsChar: true,
            repeatHeader: true,
            pageBreakCode: 1,
            cellSpacing: 0,
          }],
        }],
      }],
      headerFooters: {},
    },
  };
}

function makeRpc() {
  const sent = [];
  const rpc = {
    async invoke(payload) {
      sent.push(payload);
      if (payload.op === "createBlank") {
        return { response: { ok: true, sessionId: "nested-render-session", snapshot: nestedSnapshot() } };
      }
      if (payload.op === "insertMemo" || payload.op.startsWith("set") || payload.op.startsWith("insert")) {
        return { response: { ok: true, revision: 1, pageCount: 1, sectionCount: 1, paraCounts: [1] } };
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

const NESTED_PATH = [
  { controlIndex: 0, cellIndex: 1, cellParaIndex: 1 },
  { controlIndex: 0, cellIndex: 1, cellParaIndex: 1 },
];

test("nested depth-2 cache, context, selection rects and memo anchor use the full path", async () => {
  const WasmBridge = await importBridge();
  const { rpc, sent } = makeRpc();
  const bridge = new WasmBridge(rpc);
  await bridge.createNewDocument();

  const hyperlinkPath = [
    { controlIndex: 0, cellIndex: 1, cellParaIndex: 1 },
    { controlIndex: 0, cellIndex: 1, cellParaIndex: 0 },
  ];
  assert.equal(bridge.getCellParagraphLengthByPath(0, 0, JSON.stringify(NESTED_PATH)), 5);
  assert.equal(bridge.getTextInCellByPath(0, 0, JSON.stringify(hyperlinkPath), 0, 2), "안쪽");
  assert.equal(bridge.getCellParagraphCountByPath(0, 0, JSON.stringify(NESTED_PATH)), 2);
  assert.equal(bridge.getEquationProperties(0, 0, 0, undefined, undefined, NESTED_PATH).script, "x + y");

  const target = { section: 0, para: 0, cellPath: hyperlinkPath.map((s) => [s.controlIndex, s.cellIndex, s.cellParaIndex]) };
  const context = bridge.getHyperlinkContext(target);
  assert.equal(context.text, "안쪽 셀 뒤");
  assert.equal(context.links.length, 1);
  assert.equal(context.links[0].uri, "https://example.com/inner");

  const rect = bridge.getCursorRectByPath(0, 0, JSON.stringify(hyperlinkPath), 0);
  assert.ok(rect && Number.isFinite(rect.x) && rect.height > 0);
  assert.ok(bridge.getTableCellBboxesByPath(0, 0, JSON.stringify(hyperlinkPath)).length >= 1);

  const controls = bridge.getPageControlLayout(0).controls;
  const noteItem = controls.find((c) => c.noteRef);
  assert.ok(noteItem);
  assert.equal(noteItem.noteRef?.kind, "footnote");
  assert.equal(noteItem.noteRef?.innerControlIdx, 0);
  const nestedItem = controls.find((c) => Array.isArray(c.cellPath) && c.cellPath.length === 2);
  assert.ok(nestedItem);
  assert.equal(nestedItem.cellPath?.length, 2);
  assert.equal(nestedItem.cellParaIdx, 1);

  const inserted = bridge.insertMemo(target, 0, 2, "작성자", "셀 메모");
  const parsed = JSON.parse(inserted);
  assert.equal(parsed.ok, true);
  const memos = bridge.getMemos();
  const memo = memos.find((m) => m.id === parsed.id);
  assert.ok(memo);
  assert.equal(memo.path?.[0]?.type, "cell");
  assert.equal(memo.path?.length, 2);
  await bridge.flushPendingOps();
  const memoPayload = sent.find((p) => p.op === "insertMemo");
  assert.ok(memoPayload);
  assert.equal(memoPayload.cellPath.length, 2);
  assert.equal(memoPayload.cellPath[1].cellParaIndex, 0);
  const anchor = bridge.getMemoTarget(memo);
  assert.ok(anchor && anchor.start.cellPath?.length === 2);
  assert.ok(anchor.highlight.length >= 0);
});

test("extended properties render through object_render and the canvas supports new ops", () => {
  const render = read("crates/consorsoffice-formats/src/hwp_engine/object_render.rs");
  assert.match(render, /pub\(crate\) fn augment_page_tree/);
  assert.match(render, /fn transform_picture_bitmap/);
  assert.match(render, /"op": "fillGradient"/);
  assert.match(render, /"op": "fillHatch"/);
  assert.match(render, /pub\(crate\) fn trees_to_paint_document/);
  assert.match(render, /pub\(crate\) fn render_tree_to_svg/);
  const session = read("crates/consorsoffice-formats/src/hwp_engine/session.rs");
  assert.match(session, /pub fn render_page_svg\(/);
  assert.match(session, /pub fn get_print_pages_json\(/);
  assert.match(session, /pub fn export_pdf_bytes\(/);
  const objectProps = read("crates/consorsoffice-formats/src/hwp_engine/object_props.rs");
  assert.match(objectProps, /pub\(crate\) fn stable_object_key/);
  assert.match(objectProps, /pub\(crate\) fn migrate_legacy_object_props/);
  assert.match(objectProps, /obj:v2:/);
  const canvas = read("apps/hwp-studio/src/core/hwp2x-canvas.ts");
  assert.match(canvas, /case 'fillGradient':/);
  assert.match(canvas, /case 'fillHatch':/);
  assert.match(canvas, /case 'transformPush':/);
  assert.match(canvas, /case 'rotatedTextRun':/);
  const memo = read("apps/hwp-studio/src/command/memo.ts");
  assert.doesNotMatch(memo, /if \(range\.target\.cellPath\.length > 0\) return null;/);
  assert.match(memo, /getCellParagraphLengthByPath/);
  const noteRender = read("crates/consorsoffice-formats/src/hwp_engine/note_render.rs");
  assert.match(noteRender, /pub\(crate\) fn augment_note_equations/);
  assert.match(noteRender, /noteEquationBoxes/);
});
