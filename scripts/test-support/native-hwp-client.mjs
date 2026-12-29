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

// Shared Int32Array layout (kept in sync with scripts/test-support/native-hwp-worker.mjs).
const SEQ_SLOT = 0;
const STATE_SLOT = 1;
const PID_SLOT = 2;
const SHUTDOWN_SLOT = 3;
const CONTROL_SLOTS = 4;

const STARTUP_WAIT_MS = 25_000;
const CALL_WAIT_MS = 60_000;
const SHUTDOWN_ACK_WAIT_MS = 2_000;
const SYNC_KILL_WAIT_MS = 1_500;
const ASYNC_KILL_WAIT_MS = 1_500;
const WORKER_TERMINATE_WAIT_MS = 2_000;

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

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

function signalProcessGroup(pid, sig) {
  if (!Number.isInteger(pid) || pid <= 0) return;
  if (process.platform !== "win32") {
    try {
      process.kill(-pid, sig);
      return;
    } catch {
      // Fall back to direct PID if child is not a process group leader.
    }
  }
  try {
    process.kill(pid, sig);
  } catch {
    // Already exited or inaccessible.
  }
}

function syncSleepMs(ms) {
  const buf = new SharedArrayBuffer(4);
  const view = new Int32Array(buf);
  Atomics.wait(view, 0, 0, ms);
}

function stopPidSync(pid, timeoutMs = SYNC_KILL_WAIT_MS) {
  if (!isPidAlive(pid)) return;
  signalProcessGroup(pid, "SIGTERM");
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && isPidAlive(pid)) {
    syncSleepMs(25);
  }
  if (isPidAlive(pid)) {
    signalProcessGroup(pid, "SIGKILL");
    const killDeadline = Date.now() + 500;
    while (Date.now() < killDeadline && isPidAlive(pid)) {
      syncSleepMs(20);
    }
  }
}

async function stopPidAsync(pid, timeoutMs = ASYNC_KILL_WAIT_MS) {
  if (!isPidAlive(pid)) return;
  signalProcessGroup(pid, "SIGTERM");
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && isPidAlive(pid)) {
    await new Promise((r) => {
      const t = setTimeout(r, 25);
      t.unref?.();
    });
  }
  if (isPidAlive(pid)) {
    signalProcessGroup(pid, "SIGKILL");
    const killDeadline = Date.now() + 500;
    while (Date.now() < killDeadline && isPidAlive(pid)) {
      await new Promise((r) => {
        const t = setTimeout(r, 20);
        t.unref?.();
      });
    }
  }
}

function waitForSeqAdvance(ctrl, startSeq, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const current = Atomics.load(ctrl, SEQ_SLOT);
    if (current !== startSeq) return "ok";
    const remaining = deadline - Date.now();
    if (remaining <= 0) return "timed-out";
    Atomics.wait(ctrl, SEQ_SLOT, startSeq, remaining);
  }
}

function takeMessage(port, matcher) {
  while (true) {
    const item = receiveMessageOnPort(port);
    if (!item) return undefined;
    const msg = item.message;
    if (!matcher || matcher(msg)) return msg;
  }
}

function terminateWorkerBounded(worker) {
  let timer = null;
  return Promise.race([
    worker.terminate().catch(() => 0),
    new Promise((resolve) => {
      timer = setTimeout(resolve, WORKER_TERMINATE_WAIT_MS);
      timer.unref?.();
    }),
  ]).finally(() => clearTimeout(timer));
}

let sharedClient = null;

function createSyncClient() {
  const appPath = findNativeHwpApp();
  const signalBuf = new SharedArrayBuffer(CONTROL_SLOTS * Int32Array.BYTES_PER_ELEMENT);
  const ctrl = new Int32Array(signalBuf);
  const { port1, port2 } = new MessageChannel();
  // Pass execArgv: [] so caller flags (for example --input-type=module or -e) never break the worker loader.
  const worker = new Worker(path.join(HERE, "native-hwp-worker.mjs"), {
    execArgv: [],
    workerData: { appPath, signalBuf, port: port2 },
    transferList: [port2],
  });
  worker.unref();
  port1.unref();

  let workerExited = false;
  let workerError = null;
  let bootPid = 0;
  let nextReqId = 1;
  let closed = false;
  let closePromise = null;

  worker.once("error", (err) => {
    workerError = err instanceof Error ? err.message : String(err);
  });
  worker.once("exit", () => {
    workerExited = true;
  });

  function currentChildPid() {
    return Atomics.load(ctrl, PID_SLOT) || bootPid || 0;
  }

  function detachListeners() {
    process.off("exit", onExit);
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }

  function shutdown() {
    if (closed) return;
    closed = true;
    detachListeners();
    Atomics.store(ctrl, SHUTDOWN_SLOT, 1);
    const reqId = nextReqId++;
    if (!workerExited) {
      const startSeq = Atomics.load(ctrl, SEQ_SLOT);
      try {
        port1.postMessage({ shutdown: true, id: reqId });
        waitForSeqAdvance(ctrl, startSeq, SHUTDOWN_ACK_WAIT_MS);
      } catch {
        /* noop */
      }
    }
    const pid = currentChildPid();
    if (pid > 0) {
      stopPidSync(pid, SYNC_KILL_WAIT_MS);
      Atomics.store(ctrl, PID_SLOT, 0);
    }
    try { port1.close(); } catch { /* noop */ }
    try { void worker.terminate(); } catch { /* noop */ }
  }

  function close() {
    if (closePromise) return closePromise;
    if (closed) return Promise.resolve();
    closed = true;
    detachListeners();
    closePromise = (async () => {
      Atomics.store(ctrl, SHUTDOWN_SLOT, 1);
      const reqId = nextReqId++;
      if (!workerExited) {
        const startSeq = Atomics.load(ctrl, SEQ_SLOT);
        try {
          port1.postMessage({ shutdown: true, id: reqId });
          waitForSeqAdvance(ctrl, startSeq, SHUTDOWN_ACK_WAIT_MS);
        } catch {
          /* noop */
        }
      }
      const pid = currentChildPid();
      if (pid > 0) {
        await stopPidAsync(pid, ASYNC_KILL_WAIT_MS);
        Atomics.store(ctrl, PID_SLOT, 0);
      }
      try { port1.close(); } catch { /* noop */ }
      if (!workerExited) {
        await terminateWorkerBounded(worker);
      }
    })();
    return closePromise;
  }

  function onExit() {
    shutdown();
  }

  function onSignal(sig) {
    shutdown();
    try {
      process.kill(process.pid, sig);
    } catch {
      process.exit(sig === "SIGINT" ? 130 : 143);
    }
  }

  const startSeq = Atomics.load(ctrl, SEQ_SLOT);
  const bootWait = waitForSeqAdvance(ctrl, startSeq, STARTUP_WAIT_MS);
  const boot = bootWait === "ok" ? takeMessage(port1, (m) => m && m.boot === true) : undefined;
  if (!boot || !boot.ok) {
    const leakedPid = currentChildPid();
    if (leakedPid > 0) {
      stopPidSync(leakedPid, SYNC_KILL_WAIT_MS);
      Atomics.store(ctrl, PID_SLOT, 0);
    }
    try { port1.close(); } catch { /* noop */ }
    try { void worker.terminate(); } catch { /* noop */ }
    const reason = boot?.error || workerError || (bootWait === "timed-out" ? "timeout" : "missing boot reply");
    throw new Error(`native-hwp-client startup failed: ${reason}`);
  }
  bootPid = boot.pid || 0;

  process.once("exit", onExit);
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  function call(payload) {
    if (closed) throw new Error("native-hwp-client is already closed");
    if (workerExited) {
      throw new Error(`native-hwp-client worker exited unexpectedly${workerError ? `: ${workerError}` : ""}`);
    }
    const reqId = nextReqId++;
    const seqBefore = Atomics.load(ctrl, SEQ_SLOT);
    port1.postMessage({ id: reqId, payload });
    const deadline = Date.now() + CALL_WAIT_MS;
    let cursor = seqBefore;
    let reply = null;
    while (!reply) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error(`native-hwp-client timed out on op=${payload.op}`);
      }
      const status = waitForSeqAdvance(ctrl, cursor, remaining);
      if (status === "timed-out") {
        throw new Error(`native-hwp-client timed out on op=${payload.op}`);
      }
      cursor = Atomics.load(ctrl, SEQ_SLOT);
      const msg = takeMessage(port1, (m) => m && (m.id === reqId || m.id === undefined));
      if (msg) reply = msg;
    }
    if (!reply.ok) {
      throw new Error(reply.error || `hwp_session ${payload.op} failed`);
    }
    return reply.response;
  }

  return { call, shutdown, close };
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

export async function closeNativeHwpEngine() {
  if (sharedClient) {
    const c = sharedClient;
    sharedClient = null;
    await c.close();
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
  getParagraphCount(section) { return this.paragraphCount(section); }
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
  splitParagraph(section, para, charOffset) {
    this.#rpc("executeCommand", { command: JSON.stringify({ SplitParagraph: { section, paragraph: para, char_offset: charOffset } }) });
    return JSON.stringify({ ok: true, paraIdx: para + 1, charOffset: 0 });
  }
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
  getMemos() { return this.#rpc("getMemos").memos; }
  getMemoShapes() { return this.#rpc("getMemos").memoShapes; }
  insertMemo(section, para, startChar, endChar, author, text, date) {
    return asJsonString(this.#rpc("insertMemo", { section, para, startChar, endChar, author, text, ...(date ? { date } : {}) }).result);
  }
  updateMemo(id, text) { return asJsonString(this.#rpc("updateMemo", { id, text }).result); }
  deleteMemo(id) { return asJsonString(this.#rpc("deleteMemo", { id }).result); }
  updateMemoShape(shape) { return asJsonString(this.#rpc("updateMemoShape", { shape }).result); }
  saveSnapshot(snapshotId) { return this.#rpc("saveSnapshot", snapshotId !== undefined ? { snapshotId } : {}).snapshotId; }
  restoreSnapshot(snapshotId) { return Boolean(this.#rpc("restoreSnapshot", { snapshotId }).result); }
  discardSnapshot(snapshotId) { return Boolean(this.#rpc("discardSnapshot", { snapshotId }).discarded); }

  // Exports & Passwords
  exportHwp() { return fromBase64(this.#rpc("exportHwp").bytesBase64); }
  exportHwpx() { return fromBase64(this.#rpc("exportHwpx").bytesBase64); }
  exportHwpWithPassword(password) { return fromBase64(this.#rpc("exportHwpProtected", { password }).bytesBase64); }
  exportHwpxWithPassword(password) { return fromBase64(this.#rpc("exportHwpxProtected", { password }).bytesBase64); }
  getSaveProtection() { return this.#rpc("getSaveProtection"); }
  setSavePassword(password, currentPassword, securityLevel) {
    const params = { password };
    if (currentPassword !== undefined) params.currentPassword = currentPassword;
    if (securityLevel !== undefined) params.securityLevel = securityLevel;
    return this.#rpc("setSavePassword", params);
  }
  clearSavePassword(currentPassword) {
    return this.#rpc("clearSavePassword", currentPassword === undefined ? {} : { currentPassword });
  }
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
  return {
    HwpDocument,
    verifyHwpBytesNative,
    shutdown: shutdownNativeHwpEngine,
    close: closeNativeHwpEngine,
  };
}
