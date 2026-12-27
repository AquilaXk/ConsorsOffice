// Node test support: synchronous `HwpDocument` facade backed by ONE persistent native Rust
// `consorsoffice-app --serve` child process per test file via `POST /api/ipc` (`command: "hwp_session"`).
// Zero WASM, zero npm dependencies — preserves every single existing assertion and `assert.throws` check verbatim.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MessageChannel, Worker, receiveMessageOnPort } from "node:worker_threads";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../..");
const EXE = process.platform === "win32" ? "consorsoffice-app.exe" : "consorsoffice-app";

export function findNativeHwpApp() {
  const candidates = [
    process.env.EO_APP,
    path.join(REPO, "target-193/debug", EXE),
    path.join(REPO, "target/debug", EXE),
    path.join(REPO, "target-193/release", EXE),
    path.join(REPO, "target/release", EXE),
  ];
  const found = candidates.find((p) => p && fs.existsSync(p));
  if (!found) {
    throw new Error("no consorsoffice-app binary found: build it (cargo build -p consorsoffice-app) or set EO_APP");
  }
  return found;
}

let sharedClient = null;

function createSyncClient() {
  const appPath = findNativeHwpApp();
  const signalBuf = new SharedArrayBuffer(4);
  const signal = new Int32Array(signalBuf);
  const { port1, port2 } = new MessageChannel();
  const worker = new Worker(path.join(HERE, "native-hwp-worker.mjs"), {
    workerData: { appPath, signalBuf, port: port2 },
    transferList: [port2],
  });
  worker.unref();
  port1.unref();

  Atomics.wait(signal, 0, 0, 25_000);
  const boot = receiveMessageOnPort(port1)?.message;
  if (!boot || !boot.ok) {
    try { worker.terminate(); } catch { /* noop */ }
    throw new Error(`native-hwp-client startup failed: ${boot?.error || "timeout"}`);
  }
  const childPid = boot.pid || 0;

  let closed = false;
  function shutdown() {
    if (closed) return;
    closed = true;
    try {
      Atomics.store(signal, 0, 0);
      port1.postMessage({ shutdown: true });
      Atomics.wait(signal, 0, 0, 2000);
    } catch { /* noop */ }
    if (childPid > 0) {
      try { process.kill(childPid, "SIGTERM"); } catch { /* already exited */ }
    }
    try { port1.close(); } catch { /* noop */ }
    try { worker.terminate(); } catch { /* noop */ }
  }

  process.once("exit", shutdown);

  function call(payload) {
    if (closed) throw new Error("native-hwp-client is already closed");
    Atomics.store(signal, 0, 0);
    port1.postMessage({ payload });
    const status = Atomics.wait(signal, 0, 0, 60_000);
    if (status === "timed-out") {
      throw new Error(`native-hwp-client timed out on op=${payload.op}`);
    }
    const reply = receiveMessageOnPort(port1)?.message;
    if (!reply) throw new Error(`native-hwp-client missing reply on op=${payload.op}`);
    if (!reply.ok) {
      throw new Error(reply.error || `hwp_session ${payload.op} failed`);
    }
    return reply.response;
  }

  return { call, shutdown };
}

function getClient() {
  if (!sharedClient) sharedClient = createSyncClient();
  return sharedClient;
}

export function shutdownNativeHwpEngine() {
  if (sharedClient) {
    const c = sharedClient;
    sharedClient = null;
    c.shutdown();
  }
}

function toBase64(bytes) {
  if (bytes instanceof Uint8Array) return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
  if (bytes instanceof ArrayBuffer) return Buffer.from(bytes).toString("base64");
  if (Array.isArray(bytes)) return Buffer.from(bytes).toString("base64");
  throw new Error("expected Uint8Array or ArrayBuffer");
}

function fromBase64(b64) {
  const buf = Buffer.from(b64, "base64");
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

function asJsonString(val) {
  return typeof val === "string" ? val : JSON.stringify(val);
}

export class HwpDocument {
  #sessionId;
  #snapshot;

  constructor(bytesOrInternal, _internalSnapshot) {
    if (bytesOrInternal && typeof bytesOrInternal === "object" && bytesOrInternal.__sessionId) {
      this.#sessionId = bytesOrInternal.__sessionId;
      this.#snapshot = _internalSnapshot || {};
      return;
    }
    const res = getClient().call({
      op: "openBytes",
      bytesBase64: toBase64(bytesOrInternal),
      initialLayerTreesMax: 0,
    });
    this.#sessionId = res.sessionId;
    this.#snapshot = res.snapshot || {};
  }

  static createBlank() {
    const res = getClient().call({ op: "createBlank", initialLayerTreesMax: 0 });
    return new HwpDocument({ __sessionId: res.sessionId }, res.snapshot);
  }

  static createSample() {
    const res = getClient().call({ op: "createSample", initialLayerTreesMax: 0 });
    return new HwpDocument({ __sessionId: res.sessionId }, res.snapshot);
  }

  static newWithPassword(bytes, password) {
    const res = getClient().call({
      op: "openBytes",
      bytesBase64: toBase64(bytes),
      password,
      initialLayerTreesMax: 0,
    });
    return new HwpDocument({ __sessionId: res.sessionId }, res.snapshot);
  }

  #rpc(op, params = {}) {
    if (!this.#sessionId) throw new Error("HwpDocument has already been freed");
    const res = getClient().call({ op, sessionId: this.#sessionId, ...params });
    if (typeof res.pageCount === "number") this.#snapshot.pageCount = res.pageCount;
    if (typeof res.sectionCount === "number") this.#snapshot.sectionCount = res.sectionCount;
    if (typeof res.canUndo === "boolean") this.#snapshot.canUndo = res.canUndo;
    if (typeof res.canRedo === "boolean") this.#snapshot.canRedo = res.canRedo;
    if (typeof res.isDistribution === "boolean") this.#snapshot.isDistribution = res.isDistribution;
    if (typeof res.isPasswordProtected === "boolean") this.#snapshot.isPasswordProtected = res.isPasswordProtected;
    if (typeof res.sourceFormat === "string") this.#snapshot.sourceFormat = res.sourceFormat;
    return res;
  }

  free() {
    if (!this.#sessionId) return;
    const sid = this.#sessionId;
    this.#sessionId = null;
    try { getClient().call({ op: "close", sessionId: sid }); } catch { /* noop */ }
  }

  // Lifecycle / Metadata / Queries
  pageCount() { return this.#snapshot.pageCount ?? this.#rpc("getSnapshot", { initialLayerTreesMax: 0 }).pageCount; }
  sectionCount() { return this.#snapshot.sectionCount ?? this.#rpc("getSnapshot", { initialLayerTreesMax: 0 }).sectionCount; }
  sourceFormat() { return this.#snapshot.sourceFormat ?? "hwp"; }
  getSourceFormat() { return this.sourceFormat(); }
  isDistribution() { return Boolean(this.#snapshot.isDistribution); }
  isPasswordProtected() { return Boolean(this.#snapshot.isPasswordProtected); }
  canUndo() { return Boolean(this.#snapshot.canUndo); }
  canRedo() { return Boolean(this.#snapshot.canRedo); }
  infoJson() { return asJsonString(this.#rpc("getSnapshot", { initialLayerTreesMax: 0 }).docInfo); }
  getDocumentInfo() { return this.infoJson(); }
  paragraphCount(section) { return this.#rpc("paragraphCount", { section }).count; }
  paragraphLength(section, para) { return this.#rpc("getParagraphLength", { section, para }).length; }
  getParagraphLength(section, para) { return this.paragraphLength(section, para); }
  getTextRange(section, para, startChar, lenChars) { return this.#rpc("getTextRange", { section, para, startChar, lenChars }).text; }
  readParagraphRange(section, start, count) { return asJsonString(this.#rpc("readParagraphRange", { section, start, count })); }
  readDocumentOutline(maxItems = 256, maxBytes = 65536) { return asJsonString(this.#rpc("readDocumentOutline", { maxItems, maxBytes }).outline); }
  getStyleListJson() { return asJsonString(this.#rpc("getStyleList").styles); }
  getParaPropertiesJson(section, para) { return asJsonString(this.#rpc("getParaProperties", { section, para }).properties); }
  getColumnDefAt(section, para) { return asJsonString(this.#rpc("getColumnDefAt", { section, para }).columnDef); }
  getPageNumberPositionJson(section) { return asJsonString(this.#rpc("getPageNumberPosition", { section }).pageNumberPosition); }
  getHeaderFooterJson(section) { return asJsonString(this.#rpc("getHeaderFooter", { section }).headerFooter); }
  getParagraphControlsJson(section, para) { return asJsonString(this.#rpc("getParagraphControls", { section, para }).controls); }
  fieldListJson() { return asJsonString(this.#rpc("fieldList").fields); }
  getFieldText(name) { return this.#rpc("getFieldText", { name }).text; }
  getTableCellJson(section, para, tableIndex, row, col) { return asJsonString(this.#rpc("getTableCell", { section, para, tableIndex, row, col }).cell); }
  getTableDimensionsJson(section, para, tableIndex) { return asJsonString(this.#rpc("getTableDimensions", { section, para, tableIndex }).dimensions); }
  getTableCellBboxesJson(section, para, tableIndex) { return asJsonString(this.#rpc("getTableCellBboxes", { section, para, tableIndex }).bboxes); }
  getTableCellParaText(section, para, tableIndex, row, col, cellPara) { return this.#rpc("getTableCellParaText", { section, para, tableIndex, row, col, cellPara }).text; }
  searchJson(query) { return asJsonString(this.#rpc("search", { query }).hits); }
  getCaretRect(section, para, offset) { return asJsonString(this.#rpc("getCaretRect", { section, para, offset }).rect); }
  caretGeometry(section, para, offset) { return this.getCaretRect(section, para, offset); }
  hitTestPoint(page, x, y) { const pos = this.#rpc("hitTestPoint", { page, x, y }).pos; return pos === null ? "" : asJsonString(pos); }
  selectionRects(s1, p1, o1, s2, p2, o2) { return asJsonString(this.#rpc("selectionRects", { s1, p1, o1, s2, p2, o2 }).rects); }
  validateJson(profile = "structural") { return asJsonString(this.#rpc("validate", { profile }).report); }
  scanThreatsJson() { return asJsonString(this.#rpc("scanThreats").report); }
  undoStackSummaryJson() { return asJsonString(this.#rpc("undoStackSummary").frames); }
  getPageLayerTree(pageIndex) { return asJsonString(this.#rpc("getPageLayerTree", { pageIndex }).layerTree); }
  renderPageSvg(pageIndex, debugOverlay = false) { return this.#rpc("renderPageSvg", { pageIndex, debugOverlay }).svg; }
  renderPageSvgWithProfile(pageIndex, profile = "screen") { return this.#rpc("renderPageSvgWithProfile", { pageIndex, profile }).svg; }
  getPrintPagesJson() { return asJsonString(this.#rpc("getPrintPages").pages); }
  getPrintPagesRangeJson(fromPage, count) { return asJsonString(this.#rpc("getPrintPagesRange", { fromPage, count })); }

  // Mutations
  executeCommandJson(commandJson) { return asJsonString(this.#rpc("executeCommand", { command: commandJson }).result ?? { ok: true }); }
  beginTransaction(label = "tx") { this.#rpc("beginTransaction", { label }); }
  commitTransaction() { return Boolean(this.#rpc("commitTransaction").result); }
  rollbackTransaction() { return Boolean(this.#rpc("rollbackTransaction").result); }
  undo() { return Boolean(this.#rpc("undo").result); }
  redo() { return Boolean(this.#rpc("redo").result); }
  convertToEditable() { return Boolean(this.#rpc("convertToEditable").result); }
  applyStyle(section, para, styleId) { return asJsonString(this.#rpc("applyStyle", { section, para, styleId }).result); }
  applyCharFormatJson(specJson) { return asJsonString(this.#rpc("applyCharFormat", { specJson }).result); }
  applyParaFormatJson(specJson) { return asJsonString(this.#rpc("applyParaFormat", { specJson }).result); }
  splitSection(section, para) { return asJsonString(this.#rpc("splitSection", { section, para }).result); }
  insertColumnDefBreak(section, para, charOffset) { return asJsonString(this.#rpc("insertColumnDefBreak", { section, para, charOffset }).result); }
  setColumnDefAt(section, para, columnCount, columnType, sameWidth, spacingHu) {
    return asJsonString(this.#rpc("setColumnDefAt", { section, para, columnCount, columnType, sameWidth: Boolean(sameWidth), spacingHu }).result);
  }
  setPageNumberPosition(section, position, format, startNumber = 1) {
    return asJsonString(this.#rpc("setPageNumberPosition", { section, position, format, startNumber }).result);
  }
  setPageNumberPositionJson(section, specJson) {
    return asJsonString(this.#rpc("setPageNumberPosition", { section, specJson }).result);
  }
  setSectionDefJson(section, specJson) { return asJsonString(this.#rpc("setSectionDef", { section, specJson }).result); }
  setOutlineNumberingStyle(numberingId, start, formatsJson) {
    return asJsonString(this.#rpc("setOutlineNumberingStyle", { numberingId, start, formatsJson }).result);
  }
  putFieldText(name, text) { this.#rpc("putFieldText", { name, text }); }
  insertDateField(section, para, charOffset, command, text) {
    return asJsonString(this.#rpc("insertDateField", { section, para, charOffset, command, text }).result);
  }
  insertFileNameField(section, para, charOffset, editable, text) {
    return asJsonString(this.#rpc("insertFileNameField", { section, para, charOffset, editable: Boolean(editable), text }).result);
  }
  setCodeFieldTexts(pairsJson) { return asJsonString(this.#rpc("setCodeFieldTexts", { pairsJson }).result); }
  insertCharOverlap(section, para, charOffset, chars, borderShape, innerSizeStep, overlapInsideShape) {
    return asJsonString(this.#rpc("insertCharOverlap", {
      section, para, charOffset, chars, borderShape, innerSizeStep, overlapInsideShape: Boolean(overlapInsideShape),
    }).result);
  }
  convertParagraphChars(section, para, newText) {
    return asJsonString(this.#rpc("convertParagraphChars", { section, para, newText }).result);
  }
  permuteParagraphs(section, start, order) {
    return asJsonString(this.#rpc("permuteParagraphs", { section, start, order: Array.from(order) }).result);
  }
  permuteCellParagraphs(section, para, cellsJson, order) {
    return asJsonString(this.#rpc("permuteCellParagraphs", { section, para, cellsJson, order: Array.from(order) }).result);
  }
  sortParagraphsKorean(section, start, end, orderKind, descending, reverseChars) {
    return asJsonString(this.#rpc("sortParagraphsKorean", { section, start, end, orderKind, descending, reverseChars }).result);
  }
  insertFootnote(section, para, charOffset, text) { return asJsonString(this.#rpc("insertFootnote", { section, para, charOffset, text }).result); }
  insertEndnote(section, para, charOffset, text) { return asJsonString(this.#rpc("insertEndnote", { section, para, charOffset, text }).result); }
  createHeader(section, applyPage = "both") { return asJsonString(this.#rpc("createHeader", { section, applyPage }).result); }
  createFooter(section, applyPage = "both") { return asJsonString(this.#rpc("createFooter", { section, applyPage }).result); }
  setHeaderFooterText(section, isFooter, applyPage, text) { return asJsonString(this.#rpc("setHeaderFooterText", { section, isFooter, applyPage, text }).result); }
  setTableCellText(section, para, tableIndex, row, col, text) { return asJsonString(this.#rpc("setTableCellText", { section, para, tableIndex, row, col, text }).result); }
  insertTextInCell(section, para, tableIndex, row, col, cellPara, charOffset, text) {
    return asJsonString(this.#rpc("insertTextInCell", { section, para, tableIndex, row, col, cellPara, charOffset, text }).result);
  }
  deleteTextInCell(section, para, tableIndex, row, col, cellPara, charOffset, len) {
    return asJsonString(this.#rpc("deleteTextInCell", { section, para, tableIndex, row, col, cellPara, charOffset, len }).result);
  }
  convertCellParagraphChars(section, para, tableIndex, row, col, cellPara, newText) {
    return asJsonString(this.#rpc("convertCellParagraphChars", { section, para, tableIndex, row, col, cellPara, newText }).result);
  }
  insertCharOverlapInCell(section, para, tableIndex, row, col, cellPara, charOffset, chars, borderShape, innerSizeStep, overlapInsideShape) {
    return asJsonString(this.#rpc("insertCharOverlapInCell", {
      section, para, tableIndex, row, col, cellPara, charOffset, chars, borderShape, innerSizeStep, overlapInsideShape: Boolean(overlapInsideShape),
    }).result);
  }
  insertDateFieldInCell(section, para, tableIndex, row, col, cellPara, charOffset, command, text) {
    return asJsonString(this.#rpc("insertDateFieldInCell", { section, para, tableIndex, row, col, cellPara, charOffset, command, text }).result);
  }
  insertFileNameFieldInCell(section, para, tableIndex, row, col, cellPara, charOffset, editable, text) {
    return asJsonString(this.#rpc("insertFileNameFieldInCell", {
      section, para, tableIndex, row, col, cellPara, charOffset, editable: Boolean(editable), text,
    }).result);
  }
  runHwpctlAction(action, paramsJson) {
    return Boolean(this.#rpc("runHwpctlAction", { action, ...(paramsJson !== undefined ? { paramsJson } : {}) }).result);
  }

  // Exports & Passwords
  exportHwp() { return fromBase64(this.#rpc("exportHwp").bytesBase64); }
  exportHwpx() { return fromBase64(this.#rpc("exportHwpx").bytesBase64); }
  exportHwpWithPassword(password) { return fromBase64(this.#rpc("exportHwpProtected", { password }).bytesBase64); }
  exportHwpxWithPassword(password) { return fromBase64(this.#rpc("exportHwpxProtected", { password }).bytesBase64); }
  exportPdf(textAsPaths = false) { return fromBase64(this.#rpc("exportPdf", { textAsPaths }).bytesBase64); }
  exportHtmlFixed() { return this.#rpc("exportHtmlFixed").html; }
  exportHtmlSemantic() { return this.#rpc("exportHtmlSemantic").html; }
  exportMarkdown() { return this.#rpc("exportMarkdown").markdown; }
  toHtml(includeCss = true) { return this.#rpc("toHtml", { includeCss }).html; }
  toMarkdown() { return this.#rpc("toMarkdown").markdown; }
}

export function verifyHwpBytesNative(bytes, password) {
  const payload = { op: "verifyBytes", bytesBase64: toBase64(bytes) };
  if (password !== undefined) payload.password = password;
  return getClient().call(payload);
}

export function loadNativeHwpEngine() {
  getClient();
  return { HwpDocument, verifyHwpBytesNative, shutdown: shutdownNativeHwpEngine };
}
