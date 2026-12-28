import assert from "node:assert/strict";
import test from "node:test";
import zlib from "node:zlib";
import { createWebUiDom, createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";

// PD-1100: cell shifts (move cells right or down) move the picture, chart and shape anchors whose
// cells moved and leave the others, by each anchor's edit kind.

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function pngBase64() {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(2, 0);
  ihdr.writeUInt32BE(2, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc(2 * (1 + 2 * 3));
  return Buffer.concat([sig, pngChunk("IHDR", ihdr), pngChunk("IDAT", zlib.deflateSync(raw)), pngChunk("IEND", Buffer.alloc(0))]).toString("base64");
}

// Anchors on the test engine's 96 x 24 px grid: C4:E7 for the moved band and a second one outside it.
const INSIDE = { fromCol: 2, fromRow: 3, toCol: 4, toRow: 6, left: 192, top: 72, width: 192, height: 72 };
const OUTSIDE_ROWS = { fromCol: 2, fromRow: 0, toCol: 4, toRow: 1, left: 192, top: 0, width: 192, height: 24 };
const OUTSIDE_COLS = { fromCol: 6, fromRow: 3, toCol: 8, toRow: 6, left: 576, top: 72, width: 192, height: 72 };
const EMU = { colOffEmu: 0, rowOffEmu: 0, toColOffEmu: 0, toRowOffEmu: 0 };

function sized(base, editAs) {
  return editAs === "oneCell" ? { ...base, width: 100, height: 80 } : base;
}

function chartAnchor(id, editAs, base = INSIDE) {
  return {
    id,
    chartType: "column",
    title: id,
    dataRange: "A1:B3",
    switchRowCol: false,
    legend: "right",
    anchor: { ...EMU, ...sized(base, editAs), editAs },
  };
}

function imageAnchor(id, editAs, base, png) {
  const b = sized(base, editAs);
  return {
    id,
    name: id,
    alt: "",
    mime: "image/png",
    data: png,
    anchor: { ...EMU, ...b, leftPx: b.left, topPx: b.top, widthPx: b.width, heightPx: b.height, editAs },
  };
}

function shapeAnchor(id, editAs, base) {
  const b = sized(base, editAs);
  return {
    id,
    name: id,
    kind: "rect",
    text: id,
    anchor: { ...EMU, ...b, leftPx: b.left, topPx: b.top, widthPx: b.width, heightPx: b.height, editAs },
  };
}

function selectCell(document, coord) {
  const td = document.querySelector(`#pane-sheet td[data-cell="${coord}"]`);
  assert.ok(td, `missing cell ${coord}`);
  td.dispatchEvent({ type: "mousedown", target: td, button: 0, bubbles: true });
  td.dispatchEvent({ type: "mouseup", target: td, button: 0, bubbles: true });
  td.focus();
}

function extendSelection(document, key, count) {
  for (let i = 0; i < count; i += 1) {
    document.activeElement.dispatchEvent({ type: "keydown", key, target: document.activeElement, shiftKey: true, bubbles: true });
  }
}

const findById = (list, id) => list.find((item) => item.id === id);

async function open(outside) {
  const { sandbox: boot } = await createWebUiDom();
  const cat = boot.__CONSORSOFFICE_RIBBON_CATALOG__;
  const offline = boot.__CONSORSOFFICE_CREATE_OFFLINE_RPC__({
    getActiveModule: () => "SHEET",
    ribbonCategoryTools: cat.RIBBON_CATEGORY_TOOLS,
    ribbonStyleLabels: cat.RIBBON_STYLE_LABELS,
    contextualToolBadges: cat.CONTEXTUAL_TOOL_BADGES,
    moduleSpecs: cat.MODULE_SPECS,
    localRibbonState: cat.createDefaultRibbonState(),
  });
  const calls = [];
  const harness = await createWorkspaceHarness({
    search: "?module=SHEET&win=w-sheet-structure-anchors",
    testIpc: async (command, payload) => {
      if (command === "get_workspace_bootstrap") return { ...offline.get_workspace_bootstrap(payload), sheetSessions: true };
      if (command === "evaluate_sheet") {
        const body = JSON.parse(payload);
        if (body.sessionAction === "structure") calls.push(body);
      }
      return offline[command](payload);
    },
  });
  await flushAsyncTurns(10);
  switchModule(harness.document, "SHEET");
  await flushAsyncTurns(4);
  const layout = harness.host.__CONSORSOFFICE_SHEET_LAYOUT__;
  const png = pngBase64();
  layout.setImages("Sheet1", [
    imageAnchor("img-in-two", "twoCell", INSIDE, png),
    imageAnchor("img-out-two", "twoCell", outside, png),
    imageAnchor("img-in-one", "oneCell", INSIDE, png),
    imageAnchor("img-in-abs", "absolute", INSIDE, png),
  ]);
  layout.setCharts("Sheet1", [
    chartAnchor("ch-in-two", "twoCell", INSIDE),
    chartAnchor("ch-out-two", "twoCell", outside),
    chartAnchor("ch-in-one", "oneCell", INSIDE),
    chartAnchor("ch-in-abs", "absolute", INSIDE),
  ]);
  layout.setShapes("Sheet1", [
    shapeAnchor("sh-in-two", "twoCell", INSIDE),
    shapeAnchor("sh-out-two", "twoCell", outside),
    shapeAnchor("sh-in-one", "oneCell", INSIDE),
    shapeAnchor("sh-in-abs", "absolute", INSIDE),
  ]);
  await flushAsyncTurns(4);
  return { ...harness, layout, calls };
}

const leftOf = (item) => item.anchor.left ?? item.anchor.leftPx;
const widthOf = (item) => item.anchor.width ?? item.anchor.widthPx;
const topOf = (item) => item.anchor.top ?? item.anchor.topPx;
const heightOf = (item) => item.anchor.height ?? item.anchor.heightPx;

test("PD-1100: 셀을 오른쪽으로 밀면 선택한 행 안의 그림·차트·도형 앵커만 옮겨지고 종류별 editAs를 지킨다", async () => {
  const { document, sandbox, userClick, layout, calls } = await open(OUTSIDE_ROWS);
  selectCell(document, "B4");
  extendSelection(document, "ArrowDown", 3);
  userClick(document.querySelector('.md-item[data-sheet-act="cell-insert"]'));
  await flushAsyncTurns(4);
  document.getElementById("sheet-shift-horiz").checked = true;
  document.getElementById("sheet-shift-vert").checked = false;
  userClick(document.getElementById("btn-sheet-cell-shift-ok"));
  await flushAsyncTurns(20);

  assert.equal(calls.length, 1);
  assert.deepEqual([calls[0].axis, calls[0].op, calls[0].at, calls[0].count, calls[0].rows], ["col", "insert", 2, 1, [4, 7]]);
  for (const key of ["images", "charts", "shapes"]) {
    assert.equal(calls[0][key].length, 4, `${key} sent`);
    assert.ok(calls[0][key].every((item) => item.anchor.editAs), `${key} editAs sent`);
  }
  for (const [fn, prefix] of [["imagesOf", "img"], ["chartsOf", "ch"], ["shapesOf", "sh"]]) {
    const list = layout[fn]("Sheet1");
    const moved = findById(list, `${prefix}-in-two`);
    assert.equal(moved.anchor.editAs, "twoCell", `${fn} two-cell kind`);
    assert.deepEqual([moved.anchor.fromCol, moved.anchor.toCol], [3, 5], `${fn} in-band two-cell moves`);
    assert.deepEqual([leftOf(moved), widthOf(moved)], [288, 192], `${fn} in-band two-cell pixels`);
    const outside = findById(list, `${prefix}-out-two`);
    assert.equal(outside.anchor.editAs, "twoCell", `${fn} outside kind`);
    assert.deepEqual([outside.anchor.fromCol, outside.anchor.toCol], [2, 4], `${fn} outside rows stay`);
    assert.deepEqual([leftOf(outside), widthOf(outside)], [192, 192], `${fn} outside pixels stay`);
    const one = findById(list, `${prefix}-in-one`);
    assert.equal(one.anchor.editAs, "oneCell", `${fn} one-cell kind`);
    assert.equal(one.anchor.fromCol, 3, `${fn} one-cell moves with its start cell`);
    assert.deepEqual([leftOf(one), widthOf(one), heightOf(one)], [288, 100, 80], `${fn} one-cell keeps its size`);
    const abs = findById(list, `${prefix}-in-abs`);
    assert.equal(abs.anchor.editAs, "absolute", `${fn} absolute kind`);
    assert.deepEqual([leftOf(abs), topOf(abs), widthOf(abs), heightOf(abs)], [192, 72, 192, 72], `${fn} absolute stays`);
  }
  sandbox.dispatchWindowKeydown({ key: "z", ctrlKey: true });
  await flushAsyncTurns(14);
  for (const [fn, prefix] of [["imagesOf", "img"], ["chartsOf", "ch"], ["shapesOf", "sh"]]) {
    assert.equal(findById(layout[fn]("Sheet1"), `${prefix}-in-two`).anchor.fromCol, 2, `${fn} undo restores`);
  }
});

test("PD-1100: 셀을 아래로 밀면 선택한 열 안의 그림·차트·도형 앵커만 옮겨지고 종료 후 실행 취소가 한 번에 되돌린다", async () => {
  const { document, sandbox, userClick, layout, calls } = await open(OUTSIDE_COLS);
  selectCell(document, "C4");
  extendSelection(document, "ArrowRight", 2);
  userClick(document.querySelector('.md-item[data-sheet-act="cell-insert"]'));
  await flushAsyncTurns(4);
  document.getElementById("sheet-shift-vert").checked = true;
  document.getElementById("sheet-shift-horiz").checked = false;
  userClick(document.getElementById("btn-sheet-cell-shift-ok"));
  await flushAsyncTurns(20);

  assert.equal(calls.length, 1);
  assert.deepEqual([calls[0].axis, calls[0].op, calls[0].at, calls[0].count, calls[0].cols], ["row", "insert", 4, 1, [3, 5]]);
  for (const [fn, prefix] of [["imagesOf", "img"], ["chartsOf", "ch"], ["shapesOf", "sh"]]) {
    const list = layout[fn]("Sheet1");
    const moved = findById(list, `${prefix}-in-two`);
    assert.equal(moved.anchor.editAs, "twoCell", `${fn} two-cell kind`);
    assert.deepEqual([moved.anchor.fromRow, moved.anchor.toRow], [4, 7], `${fn} in-band two-cell moves down`);
    assert.deepEqual([topOf(moved), heightOf(moved)], [96, 72], `${fn} in-band two-cell pixels`);
    const outside = findById(list, `${prefix}-out-two`);
    assert.equal(outside.anchor.editAs, "twoCell", `${fn} outside kind`);
    assert.deepEqual([outside.anchor.fromRow, outside.anchor.toRow], [3, 6], `${fn} outside columns stay`);
    assert.deepEqual([topOf(outside), heightOf(outside)], [72, 72], `${fn} outside pixels stay`);
    const one = findById(list, `${prefix}-in-one`);
    assert.equal(one.anchor.editAs, "oneCell", `${fn} one-cell kind`);
    assert.equal(one.anchor.fromRow, 4, `${fn} one-cell moves with its start cell`);
    assert.deepEqual([topOf(one), widthOf(one), heightOf(one)], [96, 100, 80], `${fn} one-cell keeps its size`);
    const abs = findById(list, `${prefix}-in-abs`);
    assert.equal(abs.anchor.editAs, "absolute", `${fn} absolute kind`);
    assert.deepEqual([leftOf(abs), topOf(abs), widthOf(abs), heightOf(abs)], [192, 72, 192, 72], `${fn} absolute stays`);
  }
  sandbox.dispatchWindowKeydown({ key: "z", ctrlKey: true });
  await flushAsyncTurns(14);
  for (const [fn, prefix] of [["imagesOf", "img"], ["chartsOf", "ch"], ["shapesOf", "sh"]]) {
    assert.equal(findById(layout[fn]("Sheet1"), `${prefix}-in-two`).anchor.fromRow, 3, `${fn} undo restores`);
  }
});
