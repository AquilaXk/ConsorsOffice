// PD-1204: nested cell/table byPath bridge ops, noteRef memos and radial canvas op.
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
    bboxes: [
      { row: 0, col: 0, row_span: 1, col_span: 1, page_index: 0, x_mm: 80, y_mm: 60, width_mm: 18.2, height_mm: 10 },
      { row: 0, col: 1, row_span: 1, col_span: 1, page_index: 0, x_mm: 98.2, y_mm: 60, width_mm: 18.2, height_mm: 10 },
    ],
    cells: [
      {
        row: 0, col: 0, rowSpan: 1, colSpan: 1,
        paragraphs: ["왼쪽"],
        paragraphControls: [[]],
        paragraphTables: [[]],
      },
      {
        row: 0, col: 1, rowSpan: 1, colSpan: 1,
        paragraphs: ["안쪽 셀 "],
        paragraphControls: [[]],
        paragraphTables: [[]],
      },
    ],
    treatAsChar: true,
    repeatHeader: true,
    pageBreakCode: 1,
    cellSpacing: 0,
  };
  const outerCells = [
    {
      row: 0, col: 0, rowSpan: 1, colSpan: 1,
      paragraphs: ["본문"],
      paragraphControls: [[]],
      paragraphTables: [[]],
    },
    {
      row: 0, col: 1, rowSpan: 1, colSpan: 1,
      paragraphs: ["바깥 셀 ", ""],
      paragraphControls: [[], []],
      paragraphTables: [[], [innerTable]],
    },
  ];
  return {
    revision: 0,
    sectionCount: 1,
    pageCount: 1,
    paraCounts: [1],
    sourceFormat: "hwp",
    pageInfos: [],
    memos: [],
    memoShapes: [],
    nextMemoId: 1,
    editorCache: {
      sections: [{
        totalParagraphs: 1,
        paragraphs: [{
          text: "본문",
          controls: [{ kind: "table", char_offset: 0, table_index: 0, rows: 1, cols: 2 }],
          tables: [{
            tableIndex: 0,
            dims: { rows: 1, cols: 2, cell_count: 2 },
            bboxes: [
              { row: 0, col: 0, row_span: 1, col_span: 1, page_index: 0, x_mm: 10, y_mm: 20, width_mm: 40, height_mm: 30 },
              { row: 0, col: 1, row_span: 1, col_span: 1, page_index: 0, x_mm: 50, y_mm: 20, width_mm: 40, height_mm: 30 },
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
  let revision = 0;
  const rpc = {
    async invoke(payload) {
      sent.push(payload);
      if (payload.op === "createBlank") {
        return { response: { ok: true, sessionId: "nested-remaining-session", snapshot: nestedSnapshot() } };
      }
      if (payload.op === "executeCommand" || payload.op === "executeBatch" || payload.op.startsWith("insert")
        || payload.op.startsWith("delete") || payload.op.startsWith("split") || payload.op.startsWith("merge")
        || payload.op.startsWith("set")) {
        revision += 1;
        return {
          response: {
            ok: true, revision, pageCount: 1, sectionCount: 1, paraCounts: [1],
            canUndo: true, canRedo: false,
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

const INNER_CELL = [
  { controlIndex: 0, cellIndex: 1, cellParaIndex: 1 },
  { controlIndex: 0, cellIndex: 1, cellParaIndex: 0 },
];
const INNER_TABLE_CELL = [
  { controlIndex: 0, cellIndex: 1, cellParaIndex: 1 },
  { controlIndex: 0, cellIndex: 0, cellParaIndex: 0 },
];

test("bridge nested cell and table byPath operations use full cellPath and update cache", async () => {
  const WasmBridge = await importBridge();
  const { rpc, sent } = makeRpc();
  const bridge = new WasmBridge(rpc);
  await bridge.createNewDocument();

  const bboxes = bridge.getTableCellBboxesByPath(0, 0, JSON.stringify(INNER_CELL));
  assert.equal(bboxes.length, 2);
  assert.ok(Math.abs(bboxes[0].x - 80 * (96 / 25.4)) < 0.01, "nested bbox uses cached inner geometry");
  assert.ok(bboxes[0].x > 50 * (96 / 25.4), "nested bbox is not the outer cell approximation");

  const inserted = JSON.parse(bridge.insertTextInCellByPath(0, 0, JSON.stringify(INNER_CELL), 0, "추가 "));
  assert.equal(inserted.ok, true);
  assert.equal(bridge.getTextInCellByPath(0, 0, JSON.stringify(INNER_CELL), 0, 8), "추가 안쪽 셀 ");
  const deleted = JSON.parse(bridge.deleteTextInCellByPath(0, 0, JSON.stringify(INNER_CELL), 0, 3));
  assert.equal(deleted.ok, true);
  assert.equal(bridge.getTextInCellByPath(0, 0, JSON.stringify(INNER_CELL), 0, 8), "안쪽 셀 ");

  const split = JSON.parse(bridge.splitParagraphInCellByPath(0, 0, JSON.stringify(INNER_CELL), 2));
  assert.equal(split.ok, true);
  assert.equal(split.paraIdx, 1);
  assert.equal(bridge.getCellParagraphCountByPath(0, 0, JSON.stringify(INNER_CELL)), 2);
  const merged = JSON.parse(bridge.mergeParagraphInCellByPath(0, 0, JSON.stringify([
    { controlIndex: 0, cellIndex: 1, cellParaIndex: 1 },
    { controlIndex: 0, cellIndex: 1, cellParaIndex: 1 },
  ])));
  assert.equal(merged.ok, true);
  assert.equal(merged.paraIdx, 0);
  assert.equal(bridge.getTextInCellByPath(0, 0, JSON.stringify(INNER_CELL), 0, 8), "안쪽 셀 ");

  const rowAdded = JSON.parse(bridge.insertTableRowByPath(0, 0, JSON.stringify(INNER_TABLE_CELL), 0, true));
  assert.equal(rowAdded.ok, true);
  assert.equal(rowAdded.rowCount, 2);
  const rowDeleted = JSON.parse(bridge.deleteTableRowByPath(0, 0, JSON.stringify(INNER_TABLE_CELL), 1));
  assert.equal(rowDeleted.rowCount, 1);
  const colAdded = JSON.parse(bridge.insertTableColumnByPath(0, 0, JSON.stringify(INNER_TABLE_CELL), 1, true));
  assert.equal(colAdded.colCount, 3);
  const colDeleted = JSON.parse(bridge.deleteTableColumnByPath(0, 0, JSON.stringify(INNER_TABLE_CELL), 2));
  assert.equal(colDeleted.colCount, 2);

  const props = JSON.parse(bridge.setTablePropertiesByPath(0, 0, JSON.stringify(INNER_TABLE_CELL), {
    treatAsChar: false,
    repeatHeader: false,
    pageBreak: 0,
    cellSpacing: 250,
  }));
  assert.equal(props.ok, true);
  assert.equal(props.treatAsChar, false);
  assert.equal(props.repeatHeader, false);
  assert.equal(props.pageBreak, 0);
  assert.equal(props.cellSpacing, 250);
  assert.equal(bridge.getTablePropertiesByPath(0, 0, JSON.stringify(INNER_TABLE_CELL)).cellSpacing, 250);

  await bridge.flushPendingOps();
  const byOp = (name) => sent.filter((p) => p.op === name);
  const textOp = byOp("insertTextInCellByPath");
  assert.equal(textOp.length, 1);
  assert.equal(textOp[0].cellPath.length, 2);
  assert.equal(textOp[0].cellPath[1].cellParaIndex, 0);
  assert.equal(byOp("deleteTextInCellByPath").length, 1);
  assert.equal(byOp("splitParagraphInCellByPath").length, 1);
  assert.equal(byOp("mergeParagraphInCellByPath").length, 1);
  const rowIns = byOp("insertTableRowAtPath");
  assert.equal(rowIns.length, 1);
  assert.equal(rowIns[0].atRow, 1);
  assert.equal(rowIns[0].cellPath.length, 2);
  assert.equal(byOp("deleteTableRowAtPath")[0].row, 1);
  assert.equal(byOp("insertTableColumnAtPath")[0].atCol, 2);
  assert.equal(byOp("deleteTableColumnAtPath")[0].col, 2);
  const setProps = byOp("setTablePropertiesAtPath");
  assert.equal(setProps.length, 1);
  assert.equal(setProps[0].treatAsChar, false);
  assert.equal(setProps[0].pageBreak, "None");
  assert.equal(setProps[0].cellSpacing, 250);
  assert.equal(setProps[0].cellPath.length, 2);

  // Depth-1 paths keep the existing flat command path unchanged.
  const depth1 = JSON.stringify([{ controlIndex: 0, cellIndex: 1, cellParaIndex: 0 }]);
  sent.length = 0;
  bridge.insertTextInCellByPath(0, 0, depth1, 0, "가");
  await bridge.flushPendingOps();
  const flatOps = sent.filter((p) => p.op === "insertTextInCell");
  assert.equal(flatOps.length, 1, "depth-1 insert still uses flat op");
  assert.equal(flatOps[0].tableIndex, 0);
  assert.equal(flatOps[0].row, 0);
  assert.equal(flatOps[0].col, 1);
});

test("noteRef memo insertion sends noteRef address and stores note path", async () => {
  const WasmBridge = await importBridge();
  const { rpc, sent } = makeRpc();
  const bridge = new WasmBridge(rpc);
  await bridge.createNewDocument();

  const noteRef = {
    kind: "footnote",
    sectionIdx: 0,
    paraIdx: 0,
    controlIdx: 0,
    noteParaIdx: 0,
    innerControlIdx: 0,
  };
  const inserted = JSON.parse(bridge.insertMemo(
    { section: 0, para: 0, cellPath: [], noteRef },
    0, 2, "작성자", "각주 메모",
  ));
  assert.equal(inserted.ok, true);
  const memo = bridge.getMemos().find((m) => m.id === inserted.id);
  assert.ok(memo);
  assert.equal(memo.sectionIndex, 0);
  assert.equal(memo.paraIndex, 0);
  assert.equal(memo.startCharIdx, 0);
  assert.equal(memo.endCharIdx, 2);
  assert.deepEqual(memo.path, [{
    type: "note",
    kind: "footnote",
    controlIndex: 0,
    noteParaIndex: 0,
  }]);
  const anchor = bridge.getMemoTarget(memo);
  assert.ok(anchor);
  assert.ok(anchor.rect.height > 0);

  const overlap = JSON.parse(bridge.insertMemo(
    { section: 0, para: 0, cellPath: [], noteRef },
    1, 2, "작성자", "겹침",
  ));
  assert.equal(overlap.ok, false);
  assert.equal(overlap.code, "memo_overlap");

  await bridge.flushPendingOps();
  const memoOps = sent.filter((p) => p.op === "insertMemo");
  assert.equal(memoOps.length, 1);
  assert.equal(memoOps[0].noteRef.kind, "footnote");
  assert.equal(memoOps[0].noteRef.controlIdx, 0);
  assert.equal(memoOps[0].noteRef.noteParaIdx, 0);
  assert.equal(memoOps[0].cellPath, undefined);
});

test("radial canvas op, caption text types and note path memo types are wired", () => {
  const canvas = read("apps/hwp-studio/src/core/hwp2x-canvas.ts");
  assert.match(canvas, /case 'fillRadialGradient':/);
  assert.match(canvas, /createRadialGradient\(/);
  const types = read("apps/hwp-studio/src/upstream/core/types.ts");
  assert.match(types, /captionText\?: string;/);
  const memo = read("apps/hwp-studio/src/upstream/core/memo.ts");
  assert.match(memo, /type: 'note'; kind: 'footnote' \| 'endnote'/);
  const bridge = read("apps/hwp-studio/src/core/wasm-bridge.ts");
  for (const op of [
    "insertTextInCellByPath",
    "deleteTextInCellByPath",
    "splitParagraphInCellByPath",
    "mergeParagraphInCellByPath",
    "insertTableRowAtPath",
    "deleteTableRowAtPath",
    "insertTableColumnAtPath",
    "deleteTableColumnAtPath",
    "setTablePropertiesAtPath",
  ]) {
    assert.match(bridge, new RegExp(op));
  }
});
