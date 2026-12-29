import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { MessageChannel, Worker, receiveMessageOnPort } from "node:worker_threads";
import {
  applyCopilotEdits,
  parseApplyCopilotEditsParams,
  readParagraphRange,
} from "../apps/hwp-studio/src/embed/copilot-bridge.ts";

import { findNativeHwpApp, loadNativeHwpEngine } from "./test-support/native-hwp-client.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));

function createDirectHwpRpcClient() {
  const appPath = findNativeHwpApp();
  const signalBuf = new SharedArrayBuffer(4 * Int32Array.BYTES_PER_ELEMENT);
  const ctrl = new Int32Array(signalBuf);
  const { port1, port2 } = new MessageChannel();
  const worker = new Worker(path.join(HERE, "test-support/native-hwp-worker.mjs"), {
    execArgv: [],
    workerData: { appPath, signalBuf, port: port2 },
    transferList: [port2],
  });
  let reqId = 1;
  const wait = (startSeq) => {
    const deadline = Date.now() + 30_000;
    while (Atomics.load(ctrl, 0) === startSeq) {
      const rem = deadline - Date.now();
      assert.ok(rem > 0, "direct hwp_session RPC timed out");
      Atomics.wait(ctrl, 0, startSeq, rem);
    }
  };
  const take = (matcher) => {
    while (true) {
      const item = receiveMessageOnPort(port1);
      if (!item) return undefined;
      if (matcher(item.message)) return item.message;
    }
  };
  wait(Atomics.load(ctrl, 0));
  const boot = take((m) => m?.boot === true);
  assert.equal(boot?.ok, true, `direct worker boot failed: ${boot?.error}`);
  const call = (payload) => {
    const id = reqId++;
    const seq = Atomics.load(ctrl, 0);
    port1.postMessage({ id, payload });
    let msg;
    while (!msg) {
      wait(seq);
      msg = take((m) => m?.id === id);
    }
    assert.equal(msg.ok, true, `hwp_session ${payload.op} failed: ${msg.error}`);
    return msg.response;
  };
  const close = async () => {
    const seq = Atomics.load(ctrl, 0);
    Atomics.store(ctrl, 3, 1);
    port1.postMessage({ shutdown: true, id: reqId++ });
    wait(seq);
    port1.close();
    await worker.terminate();
  };
  return { call, close };
}

function createDirectSessionAdapter(rpc) {
  const created = rpc.call({ op: "createBlank", initialLayerTreesMax: 0 });
  const sid = created.sessionId;
  let pageCount = created.snapshot?.pageCount ?? 1;
  const run = (op, params = {}) => {
    const res = rpc.call({ op, sessionId: sid, ...params });
    if (typeof res.pageCount === "number") pageCount = res.pageCount;
    return res;
  };
  const coords = (s, p, c, cellIndex) => {
    const dims = run("getTableDimensions", { section: s, para: p, tableIndex: c }).dimensions;
    const cols = Math.max(1, dims.cols ?? 1);
    return { row: Math.floor(cellIndex / cols), col: cellIndex % cols, rowCount: dims.rows ?? 0, colCount: cols };
  };
  const adapter = {
    get pageCount() { return pageCount; },
    documentGeneration: 1,
    contentGeneration: 1,
    free: () => rpc.call({ op: "close", sessionId: sid }),
    saveSnapshot: () => run("saveSnapshot").snapshotId,
    restoreSnapshot: (snapshotId) => run("restoreSnapshot", { snapshotId }).result,
    getSectionCount: () => run("getSnapshot", { initialLayerTreesMax: 0 }).sectionCount,
    getParagraphCount: (s) => run("paragraphCount", { section: s }).count,
    getParagraphLength: (s, p) => run("getParagraphLength", { section: s, para: p }).length,
    getTextRange: (s, p, o, l) => run("getTextRange", { section: s, para: p, startChar: o, lenChars: l }).text,
    getControlTextPositions: (s, p) => {
      const ctrls = run("getParagraphControls", { section: s, para: p }).controls || [];
      return ctrls
        .filter((c) => c && (c.kind === "table" || c.kind === "picture" || c.kind === "equation"))
        .map((c) => Number(c.char_offset ?? c.charOffset ?? 0));
    },
    insertText: (s, p, o, text) => {
      run("executeCommand", { command: { InsertText: { section: s, paragraph: p, char_offset: o, text } } });
      adapter.contentGeneration += 1;
      return JSON.stringify({ ok: true });
    },
    deleteText: (s, p, o, len) => {
      run("executeCommand", { command: { DeleteText: { section: s, paragraph: p, char_offset: o, char_len: len } } });
      adapter.contentGeneration += 1;
      return JSON.stringify({ ok: true });
    },
    replaceText: (s, p, o, len, replacement) => {
      run("executeCommand", { command: { ReplaceText: { section: s, paragraph: p, char_offset: o, char_len: len, replacement } } });
      adapter.contentGeneration += 1;
      return { ok: true };
    },
    splitParagraph: (s, p, o) => {
      run("executeCommand", { command: { SplitParagraph: { section: s, paragraph: p, char_offset: o } } });
      adapter.contentGeneration += 1;
      return JSON.stringify({ ok: true });
    },
    mergeParagraph: (s, p) => {
      run("executeCommand", { command: { MergeParagraph: { section: s, paragraph: p - 1 } } });
      adapter.contentGeneration += 1;
      return JSON.stringify({ ok: true });
    },
    applyCharFormat: (s, p, start, end, json) => {
      const res = run("applyCharFormat", { specJson: JSON.stringify({ section: s, paragraph: p, startChar: start, endChar: end, ...JSON.parse(json) }) });
      adapter.contentGeneration += 1;
      return JSON.stringify(res.result);
    },
    applyParaFormat: (s, p, json) => {
      const res = run("applyParaFormat", { specJson: JSON.stringify({ section: s, paragraph: p, ...JSON.parse(json) }) });
      adapter.contentGeneration += 1;
      return JSON.stringify(res.result);
    },
    getCharPropertiesAt: (s, p, offset) => JSON.stringify(run("getCharProperties", { section: s, para: p, charOffset: offset }).properties),
    getParaPropertiesAt: (s, p) => JSON.stringify(run("getParaProperties", { section: s, para: p }).properties),
    createTableEx: (optsJson) => {
      const opts = typeof optsJson === "string" ? JSON.parse(optsJson) : optsJson;
      const s = opts.sectionIdx ?? 0;
      const p = opts.paraIdx ?? 0;
      const before = (run("getParagraphControls", { section: s, para: p }).controls || []).filter((c) => c.kind === "table").length;
      run("executeCommand", { command: { InsertTable: { section: s, paragraph_index: p, rows: opts.rowCount, cols: opts.colCount } } });
      if (opts.treatAsChar === true) {
        run("executeCommand", { command: { SetTableProperties: { section: s, paragraph: p, table_index: before, treat_as_char: true } } });
      }
      adapter.contentGeneration += 1;
      return JSON.stringify({ ok: true, paraIdx: p, controlIdx: before });
    },
    getTableDimensions: (s, p, c) => {
      const d = run("getTableDimensions", { section: s, para: p, tableIndex: c }).dimensions;
      const rowCount = d.rows ?? 0;
      const colCount = d.cols ?? 0;
      return JSON.stringify({ rowCount, colCount, cellCount: rowCount * colCount });
    },
    getCellInfo: (s, p, c, cellIndex) => {
      const { row, col } = coords(s, p, c, cellIndex);
      const cell = run("getTableCell", { section: s, para: p, tableIndex: c, row, col }).cell;
      return JSON.stringify({ row: cell.row, col: cell.col, rowSpan: cell.rowSpan ?? 1, colSpan: cell.colSpan ?? 1 });
    },
    getCellParagraphCount: (s, p, c, cellIndex) => {
      const { row, col } = coords(s, p, c, cellIndex);
      const cell = run("getTableCell", { section: s, para: p, tableIndex: c, row, col }).cell;
      return Math.max(1, (cell.paragraphs || [""]).length);
    },
    getCellParagraphLength: (s, p, c, cellIndex, cp) => {
      const { row, col } = coords(s, p, c, cellIndex);
      return [...run("getTableCellParaText", { section: s, para: p, tableIndex: c, row, col, cellPara: cp }).text].length;
    },
    getTextInCell: (s, p, c, cellIndex, cp, off, count) => {
      const { row, col } = coords(s, p, c, cellIndex);
      const txt = run("getTableCellParaText", { section: s, para: p, tableIndex: c, row, col, cellPara: cp }).text;
      return [...txt].slice(off, off + count).join("");
    },
    insertTextInCell: (s, p, c, cellIndex, cp, off, text) => {
      const { row, col } = coords(s, p, c, cellIndex);
      const res = run("insertTextInCell", { section: s, para: p, tableIndex: c, row, col, cellPara: cp, charOffset: off, text });
      adapter.contentGeneration += 1;
      return JSON.stringify(res.result ?? { ok: true });
    },
    deleteTextInCell: (s, p, c, cellIndex, cp, off, count) => {
      const { row, col } = coords(s, p, c, cellIndex);
      const res = run("deleteTextInCell", { section: s, para: p, tableIndex: c, row, col, cellPara: cp, charOffset: off, len: count });
      adapter.contentGeneration += 1;
      return JSON.stringify(res.result ?? { ok: true });
    },
    splitParagraphInCell: (s, p, c, cellIndex, cp, off) => {
      const { row, col } = coords(s, p, c, cellIndex);
      const res = run("splitParagraphInCell", { section: s, para: p, tableIndex: c, row, col, cellPara: cp, charOffset: off });
      adapter.contentGeneration += 1;
      return JSON.stringify(res.result);
    },
    mergeParagraphInCell: (s, p, c, cellIndex, cp) => {
      if (cp <= 0) return JSON.stringify({ ok: false, error: "첫 번째 셀 문단" });
      const { row, col } = coords(s, p, c, cellIndex);
      const res = run("mergeParagraphInCell", { section: s, para: p, tableIndex: c, row, col, cellPara: cp - 1 });
      adapter.contentGeneration += 1;
      return JSON.stringify(res.result);
    },
    applyCharFormatInCell: (s, p, c, cellIndex, cp, start, end, json) => {
      const { row, col } = coords(s, p, c, cellIndex);
      const res = run("applyCharFormatInCell", {
        section: s, para: p, tableIndex: c, row, col, cellPara: cp, startChar: start, endChar: end, propsJson: json,
      });
      adapter.contentGeneration += 1;
      return JSON.stringify(res.result);
    },
    applyParaFormatInCell: (s, p, c, cellIndex, cp, json) => {
      const { row, col } = coords(s, p, c, cellIndex);
      const res = run("applyParaFormatInCell", {
        section: s, para: p, tableIndex: c, row, col, cellPara: cp, propsJson: json,
      });
      adapter.contentGeneration += 1;
      return JSON.stringify(res.result);
    },
    getCellCharPropertiesAt: (s, p, c, cellIndex, cp, offset) => {
      const { row, col } = coords(s, p, c, cellIndex);
      return JSON.stringify(run("getCellCharProperties", { section: s, para: p, tableIndex: c, row, col, cellPara: cp, charOffset: offset }).properties);
    },
    getCellParaPropertiesAt: (s, p, c, cellIndex, cp) => {
      const { row, col } = coords(s, p, c, cellIndex);
      return JSON.stringify(run("getCellParaProperties", { section: s, para: p, tableIndex: c, row, col, cellPara: cp }).properties);
    },
    insertTableRow: (s, p, c, row, below) => {
      run("executeCommand", { command: { InsertTableRow: { section: s, paragraph: p, table_index: c, at_row: below ? row + 1 : row } } });
      adapter.contentGeneration += 1;
      return JSON.stringify({ ok: true });
    },
    deleteTableRow: (s, p, c, row) => {
      run("executeCommand", { command: { DeleteTableRow: { section: s, paragraph: p, table_index: c, row } } });
      adapter.contentGeneration += 1;
      return JSON.stringify({ ok: true });
    },
    insertTableColumn: (s, p, c, col, right) => {
      run("executeCommand", { command: { InsertTableColumn: { section: s, paragraph: p, table_index: c, at_col: right ? col + 1 : col } } });
      adapter.contentGeneration += 1;
      return JSON.stringify({ ok: true });
    },
    deleteTableColumn: (s, p, c, col) => {
      run("executeCommand", { command: { DeleteTableColumn: { section: s, paragraph: p, table_index: c, col } } });
      adapter.contentGeneration += 1;
      return JSON.stringify({ ok: true });
    },
    mergeTableCells: (s, p, c, startRow, startCol, endRow, endCol) => {
      run("executeCommand", {
        command: { MergeTableCells: { section: s, paragraph: p, table_index: c, r1: startRow, c1: startCol, r2: endRow, c2: endCol } },
      });
      adapter.contentGeneration += 1;
      return JSON.stringify({ ok: true });
    },
    splitTableCell: (s, p, c, row, col, splitRows = 2, splitCols = 1) => {
      run("executeCommand", { command: { SplitTableCell: { section: s, paragraph: p, table_index: c, row, col, split_rows: splitRows, split_cols: splitCols } } });
      adapter.contentGeneration += 1;
      return JSON.stringify({ ok: true });
    },
  };
  return adapter;
}

async function loadEngine() {
  return loadNativeHwpEngine();
}

function wrapHwp2xDoc(raw) {
  return {
    raw,
    get pageCount() { return raw.pageCount(); },
    documentGeneration: 1,
    free: () => raw.free(),
    exportHwp: () => raw.exportHwp(),
    exportHwpx: () => raw.exportHwpx(),
    getSectionCount: () => raw.sectionCount(),
    getParagraphCount: (s) => raw.paragraphCount(s),
    getParagraphLength: (s, p) => raw.paragraphLength(s, p),
    getTextRange: (s, p, o, l) => raw.getTextRange(s, p, o, l),
    getControlTextPositions: () => [],
    insertText: (s, p, o, text) => {
      raw.executeCommandJson(JSON.stringify({ InsertText: { section: s, paragraph: p, char_offset: o, text } }));
      return JSON.stringify({ ok: true, charOffset: o + [...text].length });
    },
    deleteText: (s, p, o, len) => {
      raw.executeCommandJson(JSON.stringify({ DeleteText: { section: s, paragraph: p, char_offset: o, char_len: len } }));
      return JSON.stringify({ ok: true });
    },
    replaceText: (s, p, o, len, replacement) => {
      raw.executeCommandJson(JSON.stringify({ ReplaceText: { section: s, paragraph: p, char_offset: o, char_len: len, replacement } }));
      return { ok: true };
    },
    splitParagraph: (s, p, o) => {
      raw.executeCommandJson(JSON.stringify({ SplitParagraph: { section: s, paragraph: p, char_offset: o } }));
      return JSON.stringify({ ok: true });
    },
    mergeParagraph: (s, p) => {
      raw.executeCommandJson(JSON.stringify({ MergeParagraph: { section: s, paragraph: p } }));
      return JSON.stringify({ ok: true });
    },
    applyCharFormat: (s, p, start, end, json) => {
      const props = JSON.parse(json);
      const spec = { section: s, paragraph: p, startChar: start, endChar: end };
      if (typeof props.bold === "boolean") spec.bold = props.bold;
      if (typeof props.italic === "boolean") spec.italic = props.italic;
      if (typeof props.underline === "boolean") spec.underline = props.underline;
      if (typeof props.strikethrough === "boolean") spec.strikeout = props.strikethrough;
      if (typeof props.fontName === "string") spec.fontName = props.fontName;
      if (typeof props.fontSize === "number") spec.fontSizePt = props.fontSize / 100;
      if (typeof props.textColor === "string") spec.colorHex = props.textColor;
      return raw.applyCharFormatJson(JSON.stringify(spec));
    },
    applyParaFormat: (s, p, json) => {
      const props = JSON.parse(json);
      const spec = { section: s, paragraph: p };
      if (typeof props.alignment === "string") spec.alignment = props.alignment;
      if (typeof props.lineSpacing === "number") spec.lineSpacing = props.lineSpacing;
      if (typeof props.spacingAfter === "number") spec.spaceAfterHu = props.spacingAfter;
      if (typeof props.spacingBefore === "number") spec.spaceBeforeHu = props.spacingBefore;
      return raw.applyParaFormatJson(JSON.stringify(spec));
    },
    getParaPropertiesAt: (s, p) => {
      const parsed = JSON.parse(raw.getParaPropertiesJson(s, p));
      return JSON.stringify({
        alignment: String(parsed.alignment ?? "justify").toLowerCase(),
        lineSpacing: parsed.lineSpacing ?? 160,
        spacingAfter: parsed.spaceAfterHu ?? 0,
        spacingBefore: parsed.spaceBeforeHu ?? 0,
      });
    },
    getTableDimensions: (s, p, c) => {
      const cell = JSON.parse(raw.getTableCellJson(s, p, c, 0, 0));
      const rowCount = cell.tableRowCount ?? 0;
      const colCount = cell.tableColCount ?? 0;
      return JSON.stringify({ rowCount, colCount, cellCount: rowCount * colCount });
    },
    createTable: (s, p, _o, rows, cols) => {
      raw.executeCommandJson(JSON.stringify({ InsertTable: { section: s, paragraph_index: p, rows, cols } }));
      return JSON.stringify({ ok: true, paraIdx: p, controlIdx: 0 });
    },
  };
}

function blankDocument(engine) {
  return wrapHwp2xDoc(engine.HwpDocument.createBlank());
}

function twoParagraphDocument(engine) {
  const wasm = blankDocument(engine);
  const first = "첫째 문단입니다";
  wasm.insertText(0, 0, 0, first);
  wasm.splitParagraph(0, 0, Array.from(first).length);
  wasm.insertText(0, 1, 0, "둘째 문단입니다");
  return wasm;
}

function harness(wasm) {
  let cursor = { sectionIndex: 0, paragraphIndex: 0, charOffset: 0 };
  let selection = null;
  let snapshots = 0;
  const input = {
    getCursorPosition: () => cursor,
    getSelection: () => selection,
    moveCursorTo: (pos) => {
      cursor = pos;
      selection = null;
      return true;
    },
    executeOperation: (desc) => {
      snapshots += 1;
      desc.operation(wasm);
    },
  };
  const apply = (steps, extra = {}) =>
    applyCopilotEdits(wasm, input, parseApplyCopilotEditsParams({ steps, ...extra }));
  return { input, apply, snapshots: () => snapshots };
}

const charProps = (wasm, sec, para, offset) => JSON.parse(wasm.getCharPropertiesAt(sec, para, offset));
const paraProps = (wasm, sec, para) => JSON.parse(wasm.getParaPropertiesAt(sec, para));
const cellCharProps = (wasm, sec, para, control, cell, cellPara, offset) =>
  JSON.parse(wasm.getCellCharPropertiesAt(sec, para, control, cell, cellPara, offset));
const cellParaProps = (wasm, sec, para, control, cell, cellPara) =>
  JSON.parse(wasm.getCellParaPropertiesAt(sec, para, control, cell, cellPara));
const bodyText = (wasm, para) => wasm.getTextRange(0, para, 0, 120);

function findTableSnapshot(wasm, input, paraIndex) {
  const snap = readParagraphRange(wasm, input, { startIndex: 0, count: 50 });
  const entry = snap.paragraphs.find((p) => p.index === paraIndex);
  return { snap, entry, table: entry?.tables?.[0] || null };
}

test("HWP rich text applies span replacement, char/paragraph formats, and br line splits in hwp2x", async () => {
  const engine = await loadEngine();
  const wasm = twoParagraphDocument(engine);
  const { apply } = harness(wasm);

  const span = apply([{ kind: "replace_span", index: 0, search: "문단", replace: "<strong>강조</strong> 구간" }]);
  assert.equal(span.ok, true);
  assert.equal(bodyText(wasm, 0), "첫째 강조 구간입니다");

  const formatted = apply([{
    kind: "format_span",
    index: 1,
    search: "둘째",
    format: { italic: true, color: "#FF0000" },
  }]);
  assert.equal(formatted.ok, true);

  const para = apply([{
    kind: "format_paragraph",
    index: 1,
    format: { alignment: "center", lineSpacing: 180, spacingAfter: 400 },
  }]);
  assert.equal(para.ok, true);
  const p = paraProps(wasm, 0, 1);
  assert.equal(p.alignment, "center");
  assert.equal(p.lineSpacing, 180);
  assert.ok(p.spacingAfter > 0, "spacingAfter is applied");

  const replacement = apply([{
    kind: "replace_paragraphs",
    replacements: [{ index: 0, text: "제목 <em>기울임</em> <u>밑줄</u>" }],
  }]);
  assert.equal(replacement.ok, true);
  assert.equal(bodyText(wasm, 0), "제목 기울임 밑줄");
  wasm.free();
});

test("HWP replace_span with br rich lines splits the paragraph while keeping prefix and suffix", async () => {
  const engine = await loadEngine();
  const wasm = twoParagraphDocument(engine);
  const { apply } = harness(wasm);
  const res = apply([{
    kind: "replace_span",
    index: 0,
    search: "문단",
    replace: "<strong>첫 줄</strong><br><em>둘째 줄</em>",
  }]);
  assert.equal(res.ok, true);
  assert.equal(bodyText(wasm, 0), "첫째 첫 줄");
  assert.equal(bodyText(wasm, 1), "둘째 줄입니다");
  assert.equal(bodyText(wasm, 2), "둘째 문단입니다");
  wasm.free();
});

test("HWP blocks append rich paragraphs and lists and survive HWP/HWPX save roundtrip", async () => {
  const engine = await loadEngine();
  const wasm = blankDocument(engine);
  const { input, apply } = harness(wasm);
  const res = apply([{
    kind: "append_blocks",
    blocks: [
      { kind: "heading", level: 2, text: "보고서 <em>요약</em>" },
      { kind: "paragraph", text: "본문 <mark>강조</mark> 문장" },
      { kind: "list", listKind: "bullet", items: ["첫 항목", "둘째 항목"] },
    ],
  }]);
  assert.equal(res.ok, true);
  const snap = readParagraphRange(wasm, input, { startIndex: 0, count: 20 });
  const texts = snap.paragraphs.map((p) => p.text);
  assert.equal(texts[0], "보고서 요약");
  assert.equal(texts[1], "본문 강조 문장");
  assert.equal(texts[2], "• 첫 항목");
  assert.equal(texts[3], "• 둘째 항목");

  for (const [name, bytes] of [["hwp", wasm.exportHwp()], ["hwpx", wasm.exportHwpx()]]) {
    const reopened = wrapHwp2xDoc(new engine.HwpDocument(bytes));
    const h2 = harness(reopened);
    const saved = readParagraphRange(reopened, h2.input, { startIndex: 0, count: 20 });
    assert.ok(saved.paragraphs.some((p) => p.text === "보고서 요약"), `${name} paragraph text survives`);
    assert.ok(saved.paragraphs.some((p) => p.text === "본문 강조 문장"), `${name} body text survives`);
    reopened.free();
  }
  wasm.free();
});

test("HWP rich/table steps fail closed on invalid input and preserve one snapshot per batch", async () => {
  const engine = await loadEngine();
  const wasm = twoParagraphDocument(engine);
  const { apply, snapshots } = harness(wasm);

  assert.throws(() => parseApplyCopilotEditsParams({ steps: [{ kind: "format_span", index: 0, search: "문단", format: { unknownKey: true } }] }), /unknown field/);
  assert.throws(() => parseApplyCopilotEditsParams({ steps: [{ kind: "table_create", index: 0, rows: 65, cols: 2 }] }), /out of range/);
  assert.throws(() => parseApplyCopilotEditsParams({ steps: [{ kind: "table_create", index: 0, rows: 2, cols: 2, cells: [["only-one-row"]] }] }), /rows/);
  assert.throws(() => parseApplyCopilotEditsParams({ steps: [{ kind: "replace_span", index: 0, search: "문단", replace: "<span style=\"color:javascript\">x</span>" }] }), /color/);

  assert.throws(() => apply([{ kind: "table_create", index: 0, rows: 2, cols: 2 }]), /비어 있어야/);
  assert.throws(() => apply([{ kind: "table_format_cell", index: 0, row: 0, col: 0, format: { bold: true } }]), /표가 아닙니다|범위|찾을 수|지원하지 않/);
  assert.throws(() => apply([{ kind: "format_span", index: 0, search: "없는구간", format: { bold: true } }]), /찾을 수 없/);
  assert.throws(() => apply([{ kind: "format_span", index: 0, start: 0, end: 999, format: { bold: true } }]), /벗어났/);
  assert.throws(() => applyCopilotEdits(wasm, harness(wasm).input, parseApplyCopilotEditsParams({ expectedDocumentGeneration: 99, steps: [{ kind: "format_paragraph", index: 0, format: { alignment: "center" } }] })), /변경되어/);

  const before = snapshots();
  const batch = apply([
    { kind: "replace_span", index: 0, search: "문단", replace: "<strong>문단</strong>" },
    { kind: "format_span", index: 0, search: "첫째", format: { italic: true } },
    { kind: "format_paragraph", index: 1, format: { alignment: "justify" } },
  ]);
  assert.equal(batch.ok, true);
  assert.equal(snapshots() - before, 1, "whole rich batch is one editor snapshot");
  wasm.free();
});

test("HWP full table lifecycle, cell rich formatting, append_blocks after table, and snapshot undo via hwp_session IPC", async () => {
  const rpc = createDirectHwpRpcClient();
  try {
    const wasm = createDirectSessionAdapter(rpc);
    let cursor = { sectionIndex: 0, paragraphIndex: 0, charOffset: 0 };
    const snapStack = [];
    const input = {
      getCursorPosition: () => cursor,
      getSelection: () => null,
      moveCursorTo: (pos) => { cursor = pos; return true; },
      executeOperation: (desc) => {
        const sid = wasm.saveSnapshot();
        snapStack.push(sid);
        try {
          desc.operation(wasm);
        } catch (err) {
          wasm.restoreSnapshot(sid);
          throw err;
        }
      },
    };
    const apply = (steps) => applyCopilotEdits(wasm, input, parseApplyCopilotEditsParams({ steps }));

    // 1. table_create with cells, headerRow: true, and inline: true
    const created = apply([{
      kind: "table_create",
      index: 0,
      rows: 2,
      cols: 2,
      cells: [["구분", "금액"], ["항목A", "100"]],
      headerRow: true,
      inline: true,
    }]);
    assert.equal(created.ok, true);
    assert.equal(cellCharProps(wasm, 0, 0, 0, 0, 0, 0).bold, true, "header row cell is bold");
    assert.equal(wasm.getTextInCell(0, 0, 0, 3, 0, 0, 20), "100");

    // 2. table_replace_cell with multi-paragraph and inline rich tags
    const replaced = apply([{
      kind: "table_replace_cell",
      index: 0,
      controlIndex: 0,
      row: 1,
      col: 1,
      paragraphs: ["<strong>강조</strong>", "<em>둘째 줄</em>"],
    }]);
    assert.equal(replaced.ok, true);
    assert.equal(wasm.getCellParagraphCount(0, 0, 0, 3), 2);
    assert.equal(wasm.getTextInCell(0, 0, 0, 3, 0, 0, 20), "강조");
    assert.equal(wasm.getTextInCell(0, 0, 0, 3, 1, 0, 20), "둘째 줄");
    assert.equal(cellCharProps(wasm, 0, 0, 0, 3, 0, 0).bold, true);
    assert.equal(cellCharProps(wasm, 0, 0, 0, 3, 1, 0).italic, true);

    // 3. table_format_cell (char + para format)
    const fmt = apply([{
      kind: "table_format_cell",
      index: 0,
      controlIndex: 0,
      row: 1,
      col: 0,
      format: { textColor: "#0055AA", underline: true },
      paragraphFormat: { alignment: "center", lineSpacing: 175 },
    }]);
    assert.equal(fmt.ok, true);
    const cProps = cellCharProps(wasm, 0, 0, 0, 2, 0, 0);
    assert.equal(cProps.textColor, "#0055AA");
    assert.equal(cProps.underline, true);
    const pProps = cellParaProps(wasm, 0, 0, 0, 2, 0);
    assert.equal(pProps.alignment, "center");
    assert.equal(pProps.lineSpacing, 175);

    // 4. table_structure (insert_row, insert_column, merge_cells, split_cell, delete_column, delete_row)
    assert.equal(apply([{ kind: "table_structure", index: 0, controlIndex: 0, action: "insert_row", row: 1, below: true }]).ok, true);
    assert.equal(JSON.parse(wasm.getTableDimensions(0, 0, 0)).rowCount, 3);

    assert.equal(apply([{ kind: "table_structure", index: 0, controlIndex: 0, action: "insert_column", col: 1, right: true }]).ok, true);
    assert.equal(JSON.parse(wasm.getTableDimensions(0, 0, 0)).colCount, 3);

    assert.equal(apply([{ kind: "table_structure", index: 0, controlIndex: 0, action: "merge_cells", startRow: 2, startCol: 0, endRow: 2, endCol: 1 }]).ok, true);
    assert.equal(apply([{ kind: "table_structure", index: 0, controlIndex: 0, action: "split_cell", row: 2, col: 0 }]).ok, true);

    assert.equal(apply([{ kind: "table_structure", index: 0, controlIndex: 0, action: "delete_column", col: 2 }]).ok, true);
    assert.equal(JSON.parse(wasm.getTableDimensions(0, 0, 0)).colCount, 2);

    assert.equal(apply([{ kind: "table_structure", index: 0, controlIndex: 0, action: "delete_row", row: 2 }]).ok, true);
    assert.equal(JSON.parse(wasm.getTableDimensions(0, 0, 0)).rowCount, 2);

    // 5. append_blocks with table followed by paragraph (must split cleanly onto a new paragraph below the table)
    const countBeforeAppend = wasm.getParagraphCount(0);
    const snapBeforeAppend = wasm.saveSnapshot();
    const appended = apply([{
      kind: "append_blocks",
      blocks: [
        { kind: "table", rows: [["머리1", "머리2"], ["값1", "값2"]], headerRow: true },
        { kind: "paragraph", text: "표 아래 본문" },
      ],
    }]);
    assert.equal(appended.ok, true);
    const tableParaIdx = countBeforeAppend;
    const afterSnap = findTableSnapshot(wasm, input, tableParaIdx);
    assert.ok(afterSnap.table, `paragraph ${tableParaIdx} holds the appended table`);
    assert.equal(afterSnap.table.rowCount, 2);
    assert.equal(afterSnap.table.colCount, 2);
    assert.equal(bodyText(wasm, tableParaIdx + 1), "표 아래 본문", "paragraph after table lands cleanly below it");

    // 6. Single-snapshot restore rolls back the entire appended table + paragraph batch cleanly
    assert.equal(wasm.restoreSnapshot(snapBeforeAppend), true);
    assert.equal(wasm.getParagraphCount(0), countBeforeAppend);

    wasm.free();
  } finally {
    await rpc.close();
  }
});
