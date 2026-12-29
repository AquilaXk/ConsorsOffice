import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadPerformParts, loadUiModule } from "./test-support/load-ui-module.mjs";

const UI = (name) => fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url));

test("100k Dry-Run uses sheetController.store.runDryRun without cloning sheetDataStore", async () => {
  const env = {};
  loadUiModule(UI("sheet-refs.js"), env);
  loadUiModule(UI("sheet-names.js"), env);
  loadUiModule(UI("copilot-text.js"), env);
  loadUiModule(UI("copilot-step-labels.js"), env);
  loadUiModule(UI("copilot-context-compact.js"), env);
  loadUiModule(UI("copilot-sheet-ops.js"), env);
  loadUiModule(UI("copilot-agent-loop.js"), env);

  const dryRunCalls = [];
  const bigSheet = Object.create(null);
  // Seed a marker property that would throw if JS attempted `JSON.stringify(sheetDataStore)`.
  Object.defineProperty(bigSheet, "A1", {
    enumerable: true,
    value: {
      value: "100",
      formula: "",
      toJSON() { throw new Error("sheetDataStore must NOT be JSON-cloned when Rust dryRun session is active"); },
    },
  });
  const sheetDataStore = { Data: bigSheet };

  const store = {
    runDryRun: async (_map, payload) => {
      dryRunCalls.push(payload);
      return {
        ok: true,
        answer: {
          changedCount: 50000,
          formulaErrors: 1,
          errorSamples: [{ sheet: "Data", cell: "G42", error: "#DIV/0!" }],
          coercionWarnings: [],
          timedOut: false,
          pending: 0,
        },
      };
    },
  };

  const verdict = await env.__CONSORSOFFICE_COPILOT_VERIFY_OPS__(
    "SHEET",
    [{ kind: "sheet.apply_range_formula", sheet: "Data", range: "G2:G50001", formula: "=B2/C2" }],
    {
      sheetDataStore,
      sheetRowCounts: { Data: 50001 },
      sheetOps: env.__CONSORSOFFICE_COPILOT_SHEET_OPS__,
      getActiveSheetName: () => "Data",
      getSheetController: () => ({ store, snapshotDomSheetCells: () => bigSheet }),
      invokeIpc: async () => { throw new Error("stateless evaluate_sheet should not be called when runDryRun succeeds"); },
    },
  );

  assert.equal(dryRunCalls.length, 1);
  assert.equal(dryRunCalls[0].vectorOps.length, 1);
  assert.equal(dryRunCalls[0].vectorOps[0].kind, "sheet.apply_range_formula");
  assert.equal(verdict.ok, false);
  assert.match(verdict.issues[0], /Data!G42.*#DIV\/0!/);
  assert.equal(verdict.dryRunReport.changedCount, 50000);
});

test("copilot-tool-registry registers 4 vector/table edit ops + 2 HWP read tools with Fail-Closed validation", async () => {
  const env = {};
  loadUiModule(UI("copilot-tool-registry.js"), env);
  const api = env.__CONSORSOFFICE_COPILOT_TOOL_REGISTRY__;
  const reg = api.createDefaultToolRegistry();

  for (const name of ["sheet.apply_range_formula", "sheet.normalize_column", "sheet.merge_by_schema", "doc.table_patch_rows"]) {
    const tool = reg.getTool(name);
    assert.ok(tool, `${name} registered`);
    assert.equal(tool.category, "edit");
  }
  for (const name of ["read_hwp_outline", "read_hwp_table_rows"]) {
    const tool = reg.getTool(name);
    assert.ok(tool, `${name} registered`);
    assert.equal(tool.annotations.readOnlyHint, true);
  }
  // Shared engine read tool list stays exact (6 tools) for PD-767 compatibility.
  assert.equal(reg.listTools({ category: "read" }).length, 6);

  // Valid vector ops pass review
  const okSheet = await reg.reviewOperations("SHEET", [
    { kind: "sheet.apply_range_formula", range: "G2:G50000", formula: "=SUM(B2:F2)" },
    { kind: "sheet.normalize_column", range: "B2:B50000", normalizer: "date_iso" },
    { kind: "sheet.merge_by_schema", sourceSheets: ["Q1", "Q2"], targetSheet: "All" },
  ]);
  assert.equal(okSheet.ok, true, okSheet.issues.join("; "));

  // Invalid vector ops fail closed
  const badSheet = await reg.reviewOperations("SHEET", [
    { kind: "sheet.apply_range_formula", range: "G2:G10", formula: "NOT_A_FORMULA" },
    { kind: "sheet.normalize_column", range: "B2:B10", normalizer: "exec_shell" },
    { kind: "sheet.merge_by_schema", sourceSheets: [], targetSheet: "Bad/Name" },
  ]);
  assert.equal(badSheet.ok, false);
  assert.ok(badSheet.issues.length >= 3);

  // Oversized doc.table_patch_rows (>256 rows) fails closed
  const tooManyRows = Array.from({ length: 257 }, () => ["a"]);
  const badTable = await reg.reviewOperations("HWP", [
    { kind: "doc.table_patch_rows", index: 0, startRow: 0, rows: tooManyRows },
  ]);
  assert.equal(badTable.ok, false);
});

test("copilot-sheet-ops executes vector ops via Rust runVectorOp (forwarding dirtyRefs) and stateless JS fallback", async () => {
  const env = {};
  loadUiModule(UI("sheet-refs.js"), env);
  loadUiModule(UI("sheet-names.js"), env);
  loadUiModule(UI("copilot-sheet-ops.js"), env);
  const sheetOps = env.__CONSORSOFFICE_COPILOT_SHEET_OPS__;

  // 1. Rust session runVectorOp path
  const dirtyCalls = [];
  const storeData = { Sheet1: { A1: { value: "10", formula: "" } } };
  const mockStore = {
    runVectorOp: async (payload) => {
      assert.equal(payload.operation.kind, "sheet.apply_range_formula");
      return {
        ok: true,
        answer: {
          changedCount: 2,
          deltaCells: [
            { sheet: "Sheet1", cell: "B1", raw: "=A1*2", value: "20" },
            { sheet: "Sheet1", cell: "B2", raw: "=A2*2", value: "40" },
          ],
          changed: [{ sheet: "Sheet1", cell: "B1", value: "20" }],
          affectedBounds: { r1: 1, c1: 2, r2: 2, c2: 2 },
        },
      };
    },
    markCellsDirty: (sh, refs) => dirtyCalls.push({ sh, refs: [...refs] }),
  };
  const locs = [];
  const rustRes = await sheetOps.executeVectorSheetOp(
    "sheet.apply_range_formula",
    { kind: "sheet.apply_range_formula", sheet: "Sheet1", range: "B1:B2", formula: "=A1*2" },
    { sheetName: "Sheet1", sheetDataStore: storeData, sheetRowCounts: { Sheet1: 12 }, locations: locs, sheetStoreHelpers: mockStore },
  );
  assert.equal(rustRes.viaSession, true);
  assert.equal(storeData.Sheet1.B1.formula, "=A1*2");
  assert.equal(storeData.Sheet1.B1.value, "20");
  assert.equal(dirtyCalls.length, 1);
  assert.deepEqual(dirtyCalls[0].refs, ["B1", "B2"]);

  // 2. Stateless JS fallback: normalize_column + merge_by_schema
  const fallbackStore = {
    Q1: {
      A1: { value: "성명", formula: "" }, B1: { value: "날짜", formula: "" },
      A2: { value: "김철수", formula: "" }, B2: { value: "2026.3.9", formula: "" },
      A3: { value: "이영희", formula: "" }, B3: { value: "잘못된날짜", formula: "" },
    },
    Q2: {
      A1: { value: "Name", formula: "" }, B1: { value: "날짜", formula: "" },
      A2: { value: "김철수", formula: "" }, B2: { value: "2026-03-09", formula: "" },
      A3: { value: "박민수", formula: "" }, B3: { value: "2026-04-01", formula: "" },
    },
  };
  const normRes = await sheetOps.executeVectorSheetOp(
    "sheet.normalize_column",
    { kind: "sheet.normalize_column", sheet: "Q1", range: "B2:B3", normalizer: "date_iso" },
    { sheetName: "Q1", sheetDataStore: fallbackStore, sheetRowCounts: { Q1: 12, Q2: 12 }, locations: [] },
  );
  assert.equal(normRes.viaSession, false);
  assert.equal(fallbackStore.Q1.B2.value, "2026-03-09");
  assert.equal(normRes.coercionWarnings.length, 1);
  assert.equal(normRes.coercionWarnings[0].cell, "B3");

  const mergeRes = await sheetOps.executeVectorSheetOp(
    "sheet.merge_by_schema",
    {
      kind: "sheet.merge_by_schema",
      sourceSheets: ["Q1", "Q2"],
      targetSheet: "All",
      headerAliases: { 이름: ["성명", "Name"] },
      deduplicateBy: "이름",
      includeSourceCol: true,
    },
    { sheetName: "Q1", sheetDataStore: fallbackStore, sheetRowCounts: { Q1: 12, Q2: 12 }, locations: [] },
  );
  assert.equal(mergeRes.viaSession, false);
  assert.equal(fallbackStore.All.A1.value, "원본 시트");
  assert.equal(fallbackStore.All.B1.value, "이름");
  // Deduplicated: 김철수, 이영희, 박민수 => 3 data rows + 1 header row = 4 rows
  assert.equal(fallbackStore.All.B4.value, "박민수");
  assert.equal(fallbackStore.All.B5, undefined);
});

test("HWP bridge wiring: compact <1.5KB outline upfront, cursor pagination, readTableRows, and doc.table_patch_rows", async () => {
  const env = {};
  loadUiModule(UI("copilot-text.js"), env);
  loadUiModule(UI("copilot-ext-ops.js"), env);

  const rpcCalls = [];
  const hwpHost = {
    usesLegacy: () => false,
    getStatus: () => "ready",
    onChange: () => {},
    onStatus: () => {},
    call: async (method, params) => {
      rpcCalls.push({ method, params });
      if (method === "readDocumentOutline") {
        return {
          documentGeneration: 7,
          pageCount: 18,
          totalParagraphs: 600,
          items: [
            { index: 0, level: 1, text: "제1장 개요" },
            { index: 12, kind: "table", rowCount: 30, colCount: 4 },
          ],
        };
      }
      if (method === "getStyleList") {
        return [{ name: "바탕글" }, { name: "제목 1" }];
      }
      if (method === "readParagraphRange") {
        return {
          documentGeneration: 7,
          pageCount: 18,
          totalParagraphs: 600,
          nextCursor: "v1:7:50",
          paragraphs: [{ index: params.startIndex || 0, section: 0, paragraph: params.startIndex || 0, text: "본문", hasControls: false }],
          selection: { hasSelection: false },
        };
      }
      if (method === "readTableRows") {
        return {
          documentGeneration: 7,
          totalRows: 30,
          totalCols: 4,
          nextCursor: "v1:7:20",
          rows: [{ row: 0, cells: ["항목", "수량"] }],
        };
      }
      if (method === "applyCopilotEdits") {
        return { documentGeneration: 8, applied: true };
      }
      return {};
    },
  };

  const extOps = env.__CONSORSOFFICE_CREATE_COPILOT_EXT_OPS__({
    document: {},
    getHwpHost: () => hwpHost,
  });

  // 1. Large HWP doc (>200 paras) fetches outline + styles upfront (<1.5KB) instead of dumping 200 raw paragraphs.
  const ctx = await extOps.extractHwpContextAsync(null);
  assert.ok(ctx.context.doc.outlineSummary.includes("[HWP 개요]"));
  assert.ok(Buffer.byteLength(ctx.context.doc.outlineSummary, "utf8") <= 1536);
  assert.equal(ctx.context.doc.paragraphs.length, 0, "does not dump 200 raw paragraphs upfront on large HWP doc");
  assert.equal(rpcCalls.some((c) => c.method === "readDocumentOutline"), true);
  assert.equal(rpcCalls.some((c) => c.method === "getStyleList"), true);

  // 2. Cursor-paginated readParagraphRange forwards cursor and returns nextCursor.
  const paged = await extOps.readDocBlocksTool("HWP", { startIndex: 0, count: 50, cursor: "v1:7:0" }, () => []);
  assert.equal(paged.nextCursor, "v1:7:50");
  assert.equal(rpcCalls.find((c) => c.method === "readParagraphRange" && c.params.cursor === "v1:7:0") !== undefined, true);

  // 3. readHwpTableRowsTool routes to readTableRows and returns nextCursor.
  const tblRows = await extOps.readHwpTableRowsTool({ index: 12, startRow: 0, rowCount: 20 });
  assert.equal(tblRows.nextCursor, "v1:7:20");
  assert.equal(tblRows.rows.length, 1);

  // 4. doc.table_patch_rows maps to table_patch_rows step with preserveMultiPageLayout: true.
  await extOps.applyHwpOperations([
    { kind: "doc.table_patch_rows", index: 12, controlIndex: 0, startRow: 2, rows: [["A", "1"], ["B", "2"]], preserveLayout: true },
  ]);
  const editCall = rpcCalls.find((c) => c.method === "applyCopilotEdits");
  assert.equal(editCall.params.steps[0].kind, "table_patch_rows");
  assert.equal(editCall.params.steps[0].preserveMultiPageLayout, true);
  assert.deepEqual(editCall.params.steps[0].rows, [
    { row: 2, cells: ["A", "1"] },
    { row: 3, cells: ["B", "2"] },
  ]);
});

test("copilot-actions uses sheetHistory delta records (no full captureWorkspaceSnapshot) and <=1.5KB sheet summary on large sheets", async () => {
  const env = {};
  loadUiModule(UI("sheet-refs.js"), env);
  loadUiModule(UI("sheet-names.js"), env);
  loadUiModule(UI("copilot-text.js"), env);
  loadUiModule(UI("copilot-diff.js"), env);
  loadUiModule(UI("copilot-typing.js"), env);
  loadUiModule(UI("copilot-cursor.js"), env);
  loadUiModule(UI("copilot-timeline.js"), env);
  loadUiModule(UI("copilot-sheet-ops.js"), env);
  loadUiModule(UI("copilot-preview.js"), env);
  loadPerformParts(env);
  loadUiModule(UI("copilot-perform.js"), env);
  loadUiModule(UI("copilot-edit-mode.js"), env);
  loadUiModule(UI("copilot-slide-read.js"), env);
  loadUiModule(UI("copilot-tool-registry.js"), env);
  loadUiModule(UI("copilot-actions.js"), env);

  const sheetDataStore = { Sheet1: Object.create(null) };
  for (let r = 1; r <= 600; r += 1) {
    sheetDataStore.Sheet1["A" + r] = { value: String(r), formula: "" };
  }
  let fullSnapshotCalls = 0;
  let deltaBeginCalls = 0;
  let deltaCommitCalls = 0;
  const committedInfos = [];
  let epoch = 10;

  const committedMetas = [];
  const mockSheetHistory = {
    begin: (scope) => { deltaBeginCalls += 1; return { scope, done: false }; },
    commit: (step, opts) => {
      deltaCommitCalls += 1;
      committedMetas.push(opts?.meta || null);
      epoch += 1;
      return { kind: "delta", scope: step.scope, sheets: [{ name: "Sheet1", delta: { n: 1 } }] };
    },
  };
  const mockStore = {
    summarizeSheet: async () => ({
      ok: true,
      answer: JSON.stringify({ sheet: "Sheet1", rows: 600, cols: 1, schema: [{ col: "A", type: "number" }] }),
    }),
  };

  const actions = env.__CONSORSOFFICE_CREATE_COPILOT_ACTIONS__({
    document: { getElementById: () => null, querySelectorAll: () => [], createElement: () => ({}) },
    sheetDataStore,
    sheetRowCounts: { Sheet1: 600 },
    slideDeckState: [],
    getActiveModule: () => "SHEET",
    getActiveSheetName: () => "Sheet1",
    getActiveSlideIndex: () => 0,
    getSheetController: () => ({
      store: mockStore,
      sheetHistory: mockSheetHistory,
      snapshotDomSheetCells: () => sheetDataStore.Sheet1,
      restoreDomSheetCells() {},
      recalculateActiveSheetFormulas: async () => {},
      markCellsDirty() {},
    }),
    getWorkspacePanels: () => ({}),
    getPdfEdit: () => null,
    captureWorkspaceSnapshot: () => { fullSnapshotCalls += 1; return { full: true }; },
    restoreWorkspaceSnapshot: async () => {},
    commitDeferredUndoSnapshot: () => {},
    getHistoryMutationEpoch: () => epoch,
    noteActivity: () => {},
    extractEditableDocumentText: () => "",
    localScrubPii: () => ({ totalMasked: 0, scrubbedText: "" }),
    onAiEditCommitted: (info) => committedInfos.push(info),
    isInstantApply: () => true,
  });

  // 1. Large sheet (>512 cells) extracts <= 1.5 KiB schemaSummary instead of raw cell dump.
  const ctx = await actions.extractContextAsync("SHEET");
  assert.ok(ctx.context.sheet.schemaSummary, "schemaSummary populated for >512-cell sheet");
  assert.ok(Buffer.byteLength(ctx.context.sheet.schemaSummary, "utf8") <= 1536);
  assert.deepEqual(ctx.context.sheet.cells, []);

  // 2. SHEET AI edit uses sheetHistory.begin()/commit() and passes sheetDeltaRecord with ZERO captureWorkspaceSnapshot calls!
  const res = await actions.applyOperationsAnimated(
    "SHEET",
    "edit",
    [{ op: "sheet.write", sheet: "Sheet1", cells: [{ coord: "B1", raw: "합계" }] }],
    "turn-delta-1",
    { preReviewed: true },
  );
  assert.equal(res.applied, true);
  assert.equal(fullSnapshotCalls, 0, "captureWorkspaceSnapshot(false) must NOT be called when sheetHistory delta is active");
  assert.equal(deltaBeginCalls, 1);
  assert.equal(deltaCommitCalls, 1);
  assert.equal(committedInfos.length, 1);
  assert.equal(committedInfos[0].sheetDeltaRecord?.kind, "delta");
  assert.deepEqual(committedMetas[0], { actor: "ai", turnId: "turn-delta-1" }, "sheetHistory.commit forwards AI actor metadata");
});

test("dryRun sends { sheet, cell, value } for sheet.write so Rust parse_changes catches =1/0", async () => {
  const env = {};
  loadUiModule(UI("sheet-refs.js"), env);
  loadUiModule(UI("sheet-names.js"), env);
  loadUiModule(UI("copilot-text.js"), env);
  loadUiModule(UI("copilot-step-labels.js"), env);
  loadUiModule(UI("copilot-context-compact.js"), env);
  loadUiModule(UI("copilot-sheet-ops.js"), env);
  loadUiModule(UI("copilot-agent-loop.js"), env);

  const receivedPayloads = [];
  const store = {
    runDryRun: async (_map, payload) => {
      receivedPayloads.push(payload);
      // Mirror Rust `sheet_session.rs` `parse_changes()` which reads `"value"` and defaults missing to `""`.
      const errorSamples = [];
      for (const ch of payload.changes || []) {
        const val = typeof ch.value === "string" ? ch.value : "";
        if (val.includes("1/0")) {
          errorSamples.push({ sheet: ch.sheet, cell: ch.cell, error: "#DIV/0!" });
        }
      }
      return {
        ok: true,
        answer: { changedCount: (payload.changes || []).length, formulaErrors: errorSamples.length, errorSamples, timedOut: false },
      };
    },
  };

  const verdict = await env.__CONSORSOFFICE_COPILOT_VERIFY_OPS__(
    "SHEET",
    [{ op: "sheet.write", sheet: "Sheet1", cells: [{ coord: "B2", raw: "=1/0" }] }],
    {
      sheetDataStore: { Sheet1: {} },
      sheetRowCounts: { Sheet1: 12 },
      sheetOps: env.__CONSORSOFFICE_COPILOT_SHEET_OPS__,
      getActiveSheetName: () => "Sheet1",
      getSheetController: () => ({ store, snapshotDomSheetCells: () => ({}) }),
      invokeIpc: async () => { throw new Error("stateless evaluate_sheet should not be called"); },
    },
  );

  assert.equal(receivedPayloads.length, 1);
  assert.deepEqual(receivedPayloads[0].changes, [{ sheet: "Sheet1", cell: "B2", value: "=1/0" }]);
  assert.equal("raw" in receivedPayloads[0].changes[0], false, "must send value, not raw");
  assert.equal(verdict.ok, false);
  assert.match(verdict.issues[0], /Sheet1!B2.*#DIV\/0!/);
});

test("executeVectorSheetOp hydrates 100% of >1,024 cells on deltaTruncated and supports 0-based Rust affectedBounds", async () => {
  const env = {};
  loadUiModule(UI("sheet-refs.js"), env);
  loadUiModule(UI("sheet-names.js"), env);
  loadUiModule(UI("copilot-sheet-ops.js"), env);
  const sheetOps = env.__CONSORSOFFICE_COPILOT_SHEET_OPS__;

  const storeData = { Sheet1: Object.create(null) };
  for (let r = 1; r <= 1500; r += 1) {
    storeData.Sheet1[`A${r}`] = { value: String(r), formula: "" };
  }
  const sheetRowCounts = { Sheet1: 1500 };
  const dirtyCalls = [];
  const mockStore = {
    runVectorOp: async () => {
      // Simulate Rust returning only first 1,024 deltaCells with deltaTruncated: true and 0-based affectedBounds.
      const deltaCells = [];
      for (let r = 1; r <= 1024; r += 1) {
        deltaCells.push({ sheet: "Sheet1", cell: `B${r}`, raw: `=A${r}*2`, value: String(r * 2) });
      }
      return {
        ok: true,
        answer: {
          changedCount: 1500,
          deltaTruncated: true,
          deltaCells,
          affectedBounds: { sheet: "Sheet1", range: "B1:B1500", row0: 0, col0: 1, row1: 1499, col1: 1 },
        },
      };
    },
    markCellsDirty: (sh, refs) => dirtyCalls.push({ sh, count: refs.length }),
  };

  const locs = [];
  const res = await sheetOps.executeVectorSheetOp(
    "sheet.apply_range_formula",
    { kind: "sheet.apply_range_formula", sheet: "Sheet1", range: "B1:B1500", formula: "=A1*2" },
    { sheetName: "Sheet1", sheetDataStore: storeData, sheetRowCounts, locations: locs, sheetStoreHelpers: mockStore },
  );
  assert.equal(res.viaSession, true);
  assert.equal(storeData.Sheet1.B1.formula, "=A1*2");
  assert.equal(storeData.Sheet1.B1.value, "2");
  assert.equal(storeData.Sheet1.B1024.formula, "=A1024*2");
  assert.equal(storeData.Sheet1.B1025.formula, "=A1025*2", "cell 1025 hydrated with zero data loss");
  assert.equal(storeData.Sheet1.B1500.formula, "=A1500*2", "cell 1500 hydrated with zero data loss");
  assert.equal(res.dirtyRefs.length, 1500);
  assert.equal(dirtyCalls[0].count, 1500);

  // 0-based Rust affectedBounds without op.range (sheet.merge_by_schema) formats range label accurately, not "A1".
  const mergeStore = {
    Q1: { A1: { value: "이름", formula: "" }, A2: { value: "가", formula: "" } },
  };
  const mergeLocs = [];
  await sheetOps.executeVectorSheetOp(
    "sheet.merge_by_schema",
    { kind: "sheet.merge_by_schema", sourceSheets: ["Q1"], targetSheet: "Merged" },
    {
      sheetName: "Q1",
      sheetDataStore: mergeStore,
      sheetRowCounts: { Q1: 12 },
      locations: mergeLocs,
      sheetStoreHelpers: {
        runVectorOp: async () => ({
          ok: true,
          answer: {
            addedSheet: "Merged",
            changedCount: 2,
            deltaCells: [
              { sheet: "Merged", cell: "A1", raw: "이름", value: "이름" },
              { sheet: "Merged", cell: "A2", raw: "가", value: "가" },
            ],
            affectedBounds: { sheet: "Merged", row0: 0, col0: 0, row1: 1, col1: 2 },
          },
        }),
      },
    },
  );
  assert.equal(mergeLocs[0].range, "A1:C2", "0-based Rust affectedBounds converts cleanly to 1-based A1:C2");
});

test("copilot-inline MutationObserver sets attributeFilter excluding data-eo-pg/style and defers during withDocBatch", () => {
  const env = {};
  const observedConfigs = [];
  let observerCb = null;
  env.MutationObserver = class {
    constructor(cb) { observerCb = cb; }
    observe(_target, cfg) { observedConfigs.push(cfg); }
    disconnect() {}
    takeRecords() { return []; }
  };
  loadUiModule(UI("doc-batch.js"), env);
  loadUiModule(UI("copilot-inline.js"), env);

  const editor = {
    dataset: { eoDocFlavor: "pages", eoTrackChanges: "false" },
    children: [],
  };
  const doc = { getElementById: (id) => (id === "doc-editor" ? editor : null) };
  const inlineApi = env.__CONSORSOFFICE_COPILOT_INLINE__;
  const batchApi = env.__CONSORSOFFICE_DOC_BATCH__;

  const items1 = inlineApi.collectPagesLossItems(doc, { cached: true });
  assert.deepEqual(items1, []);
  assert.equal(observedConfigs.length, 1);
  const filter = observedConfigs[0].attributeFilter;
  assert.ok(Array.isArray(filter) && filter.length > 0, "attributeFilter must be explicitly specified");
  assert.equal(filter.includes("data-eo-pg"), false, "data-eo-pg must be excluded");
  assert.equal(filter.includes("style"), false, "style must be excluded");

  // During withDocBatch, observer callback defers invalidation until batch exit.
  let cachedDuringBatch = null;
  batchApi.withDocBatch(editor, () => {
    editor.children.push({ nodeType: 1, tagName: "DIV", dataset: { eoBorder: "1" }, classList: { contains: () => false }, children: [] });
    observerCb([]);
    cachedDuringBatch = inlineApi.collectPagesLossItems(doc, { cached: true });
  });
  assert.deepEqual(cachedDuringBatch, [], "cache stayed valid during active batch");
  const afterBatch = inlineApi.collectPagesLossItems(doc, { cached: true });
  assert.deepEqual(afterBatch, ["문단 테두리·음영"], "batch exit flushed deferred dirty flag");
});
