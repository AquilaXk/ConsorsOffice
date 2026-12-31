import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
  allocateFreePort,
  sleep,
  startEngine,
  stopChildProcess,
  waitForEngineReady,
} from "./bench-webui-support.mjs";
import { createWebUiDom, createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { demoHtml, openDemoWorkbook } from "./test-support/demo-fixtures.mjs";
import { findNativeHwpApp } from "./test-support/native-hwp-client.mjs";

// PD-1177: the pivot table options dialog's alt text goes through the real engine save path
// (consorsoffice-app `/api/ipc` convert_document_format) into a real XLSX file and comes back
// into the dialog inputs when that file is reopened.

const FILE_NAME = "피벗대체텍스트.xlsx";
const PIVOT_SHEET = "피벗1";
const PIVOT_NAME = "피벗 테이블1";

let engine = null;
let enginePort = 0;
let baseXlsx = null;

function baseWorkbookPayload() {
  return {
    sourceFormat: "xlsx",
    targetFormat: "xlsx",
    title: "피벗대체텍스트",
    forSave: true,
    sheets: [
      {
        name: "Sheet1",
        cells: [
          { ref: "A1", raw: "지역" },
          { ref: "B1", raw: "수량" },
          { ref: "A2", raw: "서울" },
          { ref: "B2", raw: "10" },
          { ref: "A3", raw: "부산" },
          { ref: "B3", raw: "20" },
        ],
      },
      {
        name: PIVOT_SHEET,
        cells: [
          { ref: "A1", raw: "지역" },
          { ref: "B1", raw: "합계: 수량" },
          { ref: "A2", raw: "서울" },
          { ref: "B2", raw: "10" },
          { ref: "A3", raw: "부산" },
          { ref: "B3", raw: "20" },
          { ref: "A4", raw: "합계" },
          { ref: "B4", raw: "30" },
        ],
        pivots: [
          {
            name: PIVOT_NAME,
            cacheId: 1,
            sourceSheet: "Sheet1",
            sourceRange: "A1:B3",
            sourceTable: null,
            hasHeader: true,
            location: "A1:B4",
            fieldNames: ["지역", "수량"],
            rowFields: [0],
            colFields: [],
            filterFields: [],
            valueFields: [{ col: 1, agg: "sum", name: "합계: 수량" }],
            filters: [],
            slicers: [],
          },
        ],
      },
    ],
  };
}

async function engineIpc(command, payload) {
  const response = await fetch(`http://127.0.0.1:${enginePort}/api/ipc`, {
    method: "POST",
    headers: {
      "X-ConsorsOffice-Ipc": "1",
      "Content-Type": "application/json",
      Origin: `http://127.0.0.1:${enginePort}`,
    },
    body: JSON.stringify({
      command,
      payload: typeof payload === "string" ? payload : JSON.stringify(payload),
    }),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`IPC non-JSON response (${response.status}): ${text.slice(0, 200)}`);
  }
  if (!response.ok || parsed?.status === "error") {
    throw new Error(String(parsed?.message || `IPC HTTP ${response.status}`));
  }
  return parsed;
}

async function decodePivotFromXlsx(bytes) {
  const decoded = await engineIpc("convert_document_format", {
    action: "decode",
    fileName: FILE_NAME,
    sourceBase64: Buffer.from(bytes).toString("base64"),
  });
  assert.equal(decoded.module, "SHEET");
  const sheet = decoded.sheets.find((entry) => Array.isArray(entry.pivots) && entry.pivots.length > 0);
  assert.ok(sheet, "the saved XLSX carries the pivot table");
  return { pivot: sheet.pivots[0], sheet };
}

async function waitFor(check, label, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await sleep(15);
  }
  throw new Error(`timed out waiting for ${label}`);
}

async function settle(turns = 8, delayMs = 25) {
  await sleep(delayMs);
  await flushAsyncTurns(turns);
}

const byId = (h, id) => h.document.getElementById(id);
const cell = (h, ref) => h.document.querySelector(`#pane-sheet td[data-cell="${ref}"]`);
const storedPivot = (h) => h.host.__CONSORSOFFICE_SHEET_LAYOUT__.pivotsOf(PIVOT_SHEET)[0];

async function openSheetHarness(calls) {
  const { sandbox } = await createWebUiDom();
  const catalog = sandbox.__CONSORSOFFICE_RIBBON_CATALOG__;
  const offline = sandbox.__CONSORSOFFICE_CREATE_OFFLINE_RPC__({
    getActiveModule: () => "SHEET",
    ribbonCategoryTools: catalog.RIBBON_CATEGORY_TOOLS,
    ribbonStyleLabels: catalog.RIBBON_STYLE_LABELS,
    contextualToolBadges: catalog.CONTEXTUAL_TOOL_BADGES,
    moduleSpecs: catalog.MODULE_SPECS,
    localRibbonState: catalog.createDefaultRibbonState(),
  });
  const testIpc = async (command, payload) => {
    if (command === "convert_document_format") {
      const request = typeof payload === "string" && payload.trimStart().startsWith("{") ? JSON.parse(payload) : null;
      const response = await engineIpc(command, payload);
      calls.push({ request, response });
      return response;
    }
    return offline[command](payload);
  };
  const h = await createWorkspaceHarness({ transformHtml: demoHtml, testIpc });
  await openDemoWorkbook(h.document);
  switchModule(h.document, "SHEET");
  await flushAsyncTurns(6);
  return h;
}

async function openXlsxInFreshUi(bytes) {
  const calls = [];
  const h = await openSheetHarness(calls);
  const opened = await h.host.__CONSORSOFFICE_WORKSPACE_API__.openDocumentFromBytes(FILE_NAME, new Uint8Array(bytes));
  await settle(12);
  assert.equal(opened.ok, true, JSON.stringify(opened));
  assert.equal(opened.module, "SHEET");
  return { h, calls };
}

async function switchToSheet(h, tabName, expectedA1) {
  const tab = h.document.querySelector(`.sheet-tab-btn[data-sheet-tab="${tabName}"]`);
  assert.ok(tab, `missing sheet tab ${tabName}`);
  h.userClick(tab);
  await waitFor(() => cell(h, "A1")?.textContent === expectedA1, `${tabName} cells (A1=${expectedA1})`);
  await flushAsyncTurns(6);
}

async function openOptionsDialog(h, ref = "A1") {
  const td = cell(h, ref);
  assert.ok(td, `missing cell ${ref}`);
  td.focus();
  await flushAsyncTurns(2);
  assert.equal(byId(h, "sheet-pivot-bar").hidden, false, "pivot toolbar shows inside the pivot");
  h.userClick(h.document.querySelector('#sheet-pivot-bar [data-pivot-act="options"]'));
  const dlg = byId(h, "sheet-pivot-options-dialog");
  await waitFor(() => dlg.open === true, "pivot options dialog to open");
  await flushAsyncTurns(4);
  return dlg;
}

function setField(h, id, value) {
  const el = byId(h, id);
  assert.ok(el, `missing #${id}`);
  el.value = value;
  el.dispatchEvent({ type: "input", bubbles: true });
  el.dispatchEvent({ type: "change", bubbles: true });
}

async function confirmOptions(h) {
  h.userClick(byId(h, "btn-sheet-pivot-options-ok"));
  await waitFor(() => byId(h, "sheet-pivot-options-dialog").open === false, "pivot options dialog to close");
  await flushAsyncTurns(8);
}

async function cancelOptions(h) {
  h.userClick(h.document.querySelector("#sheet-pivot-options-dialog .dialog-footer [data-dialog-close]"));
  await waitFor(() => byId(h, "sheet-pivot-options-dialog").open === false, "pivot options dialog to close");
  await flushAsyncTurns(4);
}

async function readOptionsDialog(h) {
  return {
    name: byId(h, "sheet-pivot-opt-name").value,
    altTitle: byId(h, "sheet-pivot-opt-alt-title").value,
    altDescription: byId(h, "sheet-pivot-opt-alt-desc").value,
  };
}

async function saveThroughRealEngine(h, calls) {
  const beforeIndex = calls.length;
  const td = cell(h, "A1");
  assert.ok(td, "pivot cell A1 before save");
  td.focus();
  await flushAsyncTurns(2);
  h.sandbox.dispatchWindowKeydown({ key: "s", code: "KeyS", ctrlKey: true });
  const saved = await waitFor(
    () => calls.slice(beforeIndex).find((call) => call.request?.forSave === true && !call.request.action && call.response?.convertedBase64),
    "the UI save request to reach the real engine",
  );
  await waitFor(
    () => /^문서 저장 완료/.test(byId(h, "status-command-feedback").textContent),
    "the save completion status",
  );
  assert.equal(h.downloads.at(-1)?.download, FILE_NAME);
  return { bytes: Buffer.from(saved.response.convertedBase64, "base64"), request: saved.request };
}

before(async () => {
  const app = findNativeHwpApp();
  enginePort = await allocateFreePort();
  engine = startEngine(app, enginePort);
  try {
    await waitForEngineReady(engine, enginePort, 20_000);
    const saved = await engineIpc("convert_document_format", baseWorkbookPayload());
    baseXlsx = Buffer.from(saved.convertedBase64, "base64");
  } catch (error) {
    await stopChildProcess(engine);
    engine = null;
    throw error;
  }
  assert.ok(baseXlsx.length > 0, "baseline XLSX is non-empty");
});

after(async () => {
  if (engine) await stopChildProcess(engine);
  engine = null;
});

test("PD-1177 dialog alt text travels through the real engine save into XLSX and restores on reopen", async () => {
  const first = await openXlsxInFreshUi(baseXlsx);
  await switchToSheet(first.h, PIVOT_SHEET, "지역");
  await openOptionsDialog(first.h);
  assert.deepEqual(await readOptionsDialog(first.h), { name: PIVOT_NAME, altTitle: "", altDescription: "" });

  setField(first.h, "sheet-pivot-opt-alt-title", "  지역별 수량  ");
  setField(first.h, "sheet-pivot-opt-alt-desc", "지역별 수량 집계입니다.\n둘째 줄");
  await confirmOptions(first.h);
  assert.deepEqual(storedPivot(first.h).options, {
    altTitle: "지역별 수량",
    altDescription: "지역별 수량 집계입니다.\n둘째 줄",
  });

  const saved = await saveThroughRealEngine(first.h, first.calls);
  const pivotSheet = saved.request.sheets.find((sheet) => sheet.name === PIVOT_SHEET);
  assert.deepEqual(pivotSheet.pivots[0].options, {
    altTitle: "지역별 수량",
    altDescription: "지역별 수량 집계입니다.\n둘째 줄",
  }, "the UI save payload carries the dialog options to the engine");

  const decoded = await decodePivotFromXlsx(saved.bytes);
  assert.equal(decoded.pivot.name, PIVOT_NAME);
  assert.equal(decoded.pivot.location, "A1:B4");
  assert.deepEqual(decoded.pivot.options, {
    altTitle: "지역별 수량",
    altDescription: "지역별 수량 집계입니다.\n둘째 줄",
  });

  const reopened = await openXlsxInFreshUi(saved.bytes);
  await switchToSheet(reopened.h, PIVOT_SHEET, "지역");
  await openOptionsDialog(reopened.h);
  assert.deepEqual(await readOptionsDialog(reopened.h), {
    name: PIVOT_NAME,
    altTitle: "지역별 수량",
    altDescription: "지역별 수량 집계입니다.\n둘째 줄",
  });
  await cancelOptions(reopened.h);
});

test("PD-1177 empty, capped and control-character alt text survives the real engine XLSX roundtrip", async () => {
  // 255/4096 code point caps truncate in the dialog and still round-trip through OOXML.
  let session = await openXlsxInFreshUi(baseXlsx);
  await switchToSheet(session.h, PIVOT_SHEET, "지역");
  await openOptionsDialog(session.h);
  setField(session.h, "sheet-pivot-opt-alt-title", "가".repeat(400));
  setField(session.h, "sheet-pivot-opt-alt-desc", "나".repeat(5000));
  await confirmOptions(session.h);
  let saved = await saveThroughRealEngine(session.h, session.calls);
  let decoded = await decodePivotFromXlsx(saved.bytes);
  assert.equal(Array.from(decoded.pivot.options.altTitle).length, 255);
  assert.equal(Array.from(decoded.pivot.options.altDescription).length, 4096);
  assert.equal(Buffer.byteLength(decoded.pivot.options.altTitle, "utf8"), 765);
  assert.equal(Buffer.byteLength(decoded.pivot.options.altDescription, "utf8"), 12288);
  session = await openXlsxInFreshUi(saved.bytes);
  await switchToSheet(session.h, PIVOT_SHEET, "지역");
  await openOptionsDialog(session.h);
  assert.equal(byId(session.h, "sheet-pivot-opt-alt-title").value, "가".repeat(255));
  assert.equal(byId(session.h, "sheet-pivot-opt-alt-desc").value, "나".repeat(4096));

  // A forbidden control character resets that field to empty in the dialog and in the saved file.
  setField(session.h, "sheet-pivot-opt-alt-title", "a\u0001b");
  setField(session.h, "sheet-pivot-opt-alt-desc", "  정리된 설명  ");
  await confirmOptions(session.h);
  saved = await saveThroughRealEngine(session.h, session.calls);
  decoded = await decodePivotFromXlsx(saved.bytes);
  assert.deepEqual(decoded.pivot.options, { altTitle: "", altDescription: "정리된 설명" });
  session = await openXlsxInFreshUi(saved.bytes);
  await switchToSheet(session.h, PIVOT_SHEET, "지역");
  await openOptionsDialog(session.h);
  assert.deepEqual(await readOptionsDialog(session.h), {
    name: PIVOT_NAME,
    altTitle: "",
    altDescription: "정리된 설명",
  });

  // Empty or whitespace-only values omit pivot options from the XLSX and restore empty inputs.
  setField(session.h, "sheet-pivot-opt-alt-title", "");
  setField(session.h, "sheet-pivot-opt-alt-desc", "   ");
  await confirmOptions(session.h);
  saved = await saveThroughRealEngine(session.h, session.calls);
  decoded = await decodePivotFromXlsx(saved.bytes);
  assert.equal(decoded.pivot.options, undefined, "default options stay out of the XLSX");
  assert.equal(decoded.pivot.name, PIVOT_NAME);
  session = await openXlsxInFreshUi(saved.bytes);
  await switchToSheet(session.h, PIVOT_SHEET, "지역");
  await openOptionsDialog(session.h);
  assert.deepEqual(await readOptionsDialog(session.h), { name: PIVOT_NAME, altTitle: "", altDescription: "" });
  await cancelOptions(session.h);

  // Four-byte code points hit the exact 1020 B / 16384 B engine limits without overflowing.
  session = await openXlsxInFreshUi(baseXlsx);
  await switchToSheet(session.h, PIVOT_SHEET, "지역");
  await openOptionsDialog(session.h);
  setField(session.h, "sheet-pivot-opt-alt-title", "😀".repeat(400));
  setField(session.h, "sheet-pivot-opt-alt-desc", "😀".repeat(5000));
  await confirmOptions(session.h);
  saved = await saveThroughRealEngine(session.h, session.calls);
  decoded = await decodePivotFromXlsx(saved.bytes);
  assert.equal(Array.from(decoded.pivot.options.altTitle).length, 255);
  assert.equal(Array.from(decoded.pivot.options.altDescription).length, 4096);
  assert.equal(Buffer.byteLength(decoded.pivot.options.altTitle, "utf8"), 1020);
  assert.equal(Buffer.byteLength(decoded.pivot.options.altDescription, "utf8"), 16384);
  session = await openXlsxInFreshUi(saved.bytes);
  await switchToSheet(session.h, PIVOT_SHEET, "지역");
  await openOptionsDialog(session.h);
  assert.equal(byId(session.h, "sheet-pivot-opt-alt-title").value, "😀".repeat(255));
  assert.equal(byId(session.h, "sheet-pivot-opt-alt-desc").value, "😀".repeat(4096));
});

test("PD-1177 alt text survives rename and a source refresh before the real engine XLSX save", async () => {
  let session = await openXlsxInFreshUi(baseXlsx);
  await switchToSheet(session.h, PIVOT_SHEET, "지역");
  await openOptionsDialog(session.h);
  setField(session.h, "sheet-pivot-opt-alt-title", "지역별 수량");
  setField(session.h, "sheet-pivot-opt-alt-desc", "지역별 수량 요약입니다.");
  await confirmOptions(session.h);

  const nameInput = byId(session.h, "sheet-pivot-name");
  nameInput.focus();
  nameInput.value = "지역 요약";
  nameInput.dispatchEvent({ type: "keydown", key: "Enter", target: nameInput, bubbles: true });
  await waitFor(() => storedPivot(session.h)?.name === "지역 요약", "toolbar rename to save");
  assert.deepEqual(storedPivot(session.h).options, {
    altTitle: "지역별 수량",
    altDescription: "지역별 수량 요약입니다.",
  });

  await switchToSheet(session.h, "Sheet1", "지역");
  const sourceCell = cell(session.h, "B2");
  sourceCell.focus();
  await flushAsyncTurns(2);
  sourceCell.textContent = "350";
  sourceCell.dispatchEvent({ type: "input", target: sourceCell });
  sourceCell.dispatchEvent({ type: "keydown", key: "Enter", target: sourceCell });
  await settle(10, 60);

  await switchToSheet(session.h, PIVOT_SHEET, "지역");
  const pivotCell = cell(session.h, "A1");
  pivotCell.focus();
  await flushAsyncTurns(2);
  session.h.userClick(session.h.document.querySelector('#sheet-pivot-bar [data-pivot-act="refresh"]'));
  await waitFor(() => cell(session.h, "B4")?.textContent === "370", "refreshed pivot total 370");
  assert.equal(storedPivot(session.h).name, "지역 요약");
  assert.deepEqual(storedPivot(session.h).options, {
    altTitle: "지역별 수량",
    altDescription: "지역별 수량 요약입니다.",
  });

  const saved = await saveThroughRealEngine(session.h, session.calls);
  const decoded = await decodePivotFromXlsx(saved.bytes);
  assert.equal(decoded.pivot.name, "지역 요약");
  assert.deepEqual(decoded.pivot.options, {
    altTitle: "지역별 수량",
    altDescription: "지역별 수량 요약입니다.",
  });

  session = await openXlsxInFreshUi(saved.bytes);
  await switchToSheet(session.h, PIVOT_SHEET, "지역");
  assert.equal(cell(session.h, "B4").textContent, "370", "the refreshed values persist in the XLSX");
  await openOptionsDialog(session.h);
  assert.deepEqual(await readOptionsDialog(session.h), {
    name: "지역 요약",
    altTitle: "지역별 수량",
    altDescription: "지역별 수량 요약입니다.",
  });
  await cancelOptions(session.h);
});

test("PD-1177 undo restores the previous alt text and the real engine XLSX save keeps it", async () => {
  let session = await openXlsxInFreshUi(baseXlsx);
  await switchToSheet(session.h, PIVOT_SHEET, "지역");
  await openOptionsDialog(session.h);
  setField(session.h, "sheet-pivot-opt-alt-title", "첫 제목");
  setField(session.h, "sheet-pivot-opt-alt-desc", "첫 설명");
  await confirmOptions(session.h);
  let saved = await saveThroughRealEngine(session.h, session.calls);
  let decoded = await decodePivotFromXlsx(saved.bytes);
  assert.deepEqual(decoded.pivot.options, { altTitle: "첫 제목", altDescription: "첫 설명" });

  session = await openXlsxInFreshUi(saved.bytes);
  await switchToSheet(session.h, PIVOT_SHEET, "지역");
  await openOptionsDialog(session.h);
  setField(session.h, "sheet-pivot-opt-alt-title", "둘째 제목");
  await confirmOptions(session.h);
  assert.equal(storedPivot(session.h).options.altTitle, "둘째 제목");

  const td = cell(session.h, "A1");
  td.focus();
  await flushAsyncTurns(2);
  session.h.sandbox.dispatchWindowKeydown({ key: "z", code: "KeyZ", ctrlKey: true });
  await waitFor(
    () => storedPivot(session.h)?.options?.altTitle === "첫 제목",
    "undo to restore the previous alt text",
  );
  assert.equal(storedPivot(session.h).options.altDescription, "첫 설명");

  saved = await saveThroughRealEngine(session.h, session.calls);
  decoded = await decodePivotFromXlsx(saved.bytes);
  assert.deepEqual(decoded.pivot.options, { altTitle: "첫 제목", altDescription: "첫 설명" });

  session = await openXlsxInFreshUi(saved.bytes);
  await switchToSheet(session.h, PIVOT_SHEET, "지역");
  await openOptionsDialog(session.h);
  assert.deepEqual(await readOptionsDialog(session.h), {
    name: PIVOT_NAME,
    altTitle: "첫 제목",
    altDescription: "첫 설명",
  });
});

test("PD-1178 pivot option tabs travel through the real engine XLSX save and restore on reopen", async () => {
  const setChecked = (h, id, value) => {
    const el = byId(h, id);
    assert.ok(el, `missing #${id}`);
    el.checked = value;
    el.dispatchEvent({ type: "change", bubbles: true });
  };
  let session = await openXlsxInFreshUi(baseXlsx);
  await switchToSheet(session.h, PIVOT_SHEET, "지역");
  let dlg = await openOptionsDialog(session.h);
  setChecked(session.h, "sheet-pivot-opt-merge-labels", true);
  setField(session.h, "sheet-pivot-opt-indent", "3");
  setField(session.h, "sheet-pivot-opt-filter-area-display", "columnFirst");
  setChecked(session.h, "sheet-pivot-opt-show-error-value", true);
  setField(session.h, "sheet-pivot-opt-error-value", "ER&R");
  setChecked(session.h, "sheet-pivot-opt-show-blank-cells", false);
  session.h.userClick(dlg.querySelector('[data-pivot-opt-tab="totals"]'));
  await flushAsyncTurns(2);
  setChecked(session.h, "sheet-pivot-opt-show-column-grand-totals", false);
  session.h.userClick(dlg.querySelector('[data-pivot-opt-tab="display"]'));
  await flushAsyncTurns(2);
  setChecked(session.h, "sheet-pivot-opt-classic-layout", true);
  session.h.userClick(dlg.querySelector('[data-pivot-opt-tab="print"]'));
  await flushAsyncTurns(2);
  setChecked(session.h, "sheet-pivot-opt-print-titles", true);
  session.h.userClick(dlg.querySelector('[data-pivot-opt-tab="data"]'));
  await flushAsyncTurns(2);
  setChecked(session.h, "sheet-pivot-opt-save-source-data", false);
  setChecked(session.h, "sheet-pivot-opt-refresh-on-open", false);
  setChecked(session.h, "sheet-pivot-opt-retain-deleted-items", true);
  setField(session.h, "sheet-pivot-opt-items-to-retain", "automatic");
  session.h.userClick(dlg.querySelector('[data-pivot-opt-tab="alt"]'));
  await flushAsyncTurns(2);
  setField(session.h, "sheet-pivot-opt-alt-title", "지역별 수량");
  await confirmOptions(session.h);

  const saved = await saveThroughRealEngine(session.h, session.calls);
  const pivotSheet = saved.request.sheets.find((sheet) => sheet.name === PIVOT_SHEET);
  assert.equal(pivotSheet.pivots[0].options.mergeLabels, true);
  assert.equal(pivotSheet.pivots[0].options.indent, 3);
  assert.equal(pivotSheet.pivots[0].options.errorValue, "ER&R");

  const decoded = await decodePivotFromXlsx(saved.bytes);
  assert.equal(decoded.pivot.options.mergeLabels, true);
  assert.equal(decoded.pivot.options.indent, 3);
  assert.equal(decoded.pivot.options.filterAreaDisplay, "columnFirst");
  assert.equal(decoded.pivot.options.showErrorValue, true);
  assert.equal(decoded.pivot.options.errorValue, "ER&R");
  assert.equal(decoded.pivot.options.showBlankCells, false);
  assert.equal(decoded.pivot.options.showColumnGrandTotals, false);
  assert.equal(decoded.pivot.options.classicLayout, true);
  assert.equal(decoded.pivot.options.printTitles, true);
  assert.equal(decoded.pivot.options.saveSourceData, false);
  assert.equal(decoded.pivot.options.refreshOnOpen, false);
  assert.equal(decoded.pivot.options.retainDeletedItems, true);
  assert.equal(decoded.pivot.options.itemsToRetain, "automatic");
  assert.equal(decoded.pivot.options.altTitle, "지역별 수량");

  session = await openXlsxInFreshUi(saved.bytes);
  await switchToSheet(session.h, PIVOT_SHEET, "지역");
  dlg = await openOptionsDialog(session.h);
  assert.equal(byId(session.h, "sheet-pivot-opt-merge-labels").checked, true);
  assert.equal(byId(session.h, "sheet-pivot-opt-indent").value, "3");
  assert.equal(byId(session.h, "sheet-pivot-opt-filter-area-display").value, "columnFirst");
  assert.equal(byId(session.h, "sheet-pivot-opt-show-error-value").checked, true);
  assert.equal(byId(session.h, "sheet-pivot-opt-error-value").value, "ER&R");
  assert.equal(byId(session.h, "sheet-pivot-opt-show-blank-cells").checked, false);
  assert.equal(byId(session.h, "sheet-pivot-opt-show-column-grand-totals").checked, false);
  assert.equal(byId(session.h, "sheet-pivot-opt-classic-layout").checked, true);
  assert.equal(byId(session.h, "sheet-pivot-opt-print-titles").checked, true);
  assert.equal(byId(session.h, "sheet-pivot-opt-save-source-data").checked, false);
  assert.equal(byId(session.h, "sheet-pivot-opt-refresh-on-open").checked, false);
  assert.equal(byId(session.h, "sheet-pivot-opt-retain-deleted-items").checked, true);
  assert.equal(byId(session.h, "sheet-pivot-opt-items-to-retain").value, "automatic");
  assert.equal(byId(session.h, "sheet-pivot-opt-alt-title").value, "지역별 수량");
  await cancelOptions(session.h);
});
