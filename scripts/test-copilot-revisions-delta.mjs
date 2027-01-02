import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";

const UI = (name) => fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url));

function buildLargeSheetFixture(totalCells = 10000) {
  const env = {};
  loadUiModule(UI("sheet-refs.js"), env);
  loadUiModule(UI("sheet-delta.js"), env);
  loadUiModule(UI("copilot-revisions.js"), env);

  const { refOf } = env.__CONSORSOFFICE_SHEET_REFS__;
  const D = env.__CONSORSOFFICE_SHEET_DELTA__;

  // Populate 10,000 cells (1,000 rows x 10 cols: A1..J1000).
  const rawSheet = Object.create(null);
  for (let r = 1; r <= 1000; r += 1) {
    for (let c = 1; c <= 10; c += 1) {
      rawSheet[refOf(r, c)] = { value: `v_${r}_${c}` };
    }
  }
  assert.equal(Object.keys(rawSheet).length, totalCells);

  let untouchedReads = 0;
  let totalCellReads = 0;
  let fullKeyEnumerations = 0;
  const allowedRefs = new Set(["A1", "B2", "C3", "D4"]);

  const trackedSheet = new Proxy(rawSheet, {
    get(target, prop, receiver) {
      if (typeof prop === "string") {
        totalCellReads += 1;
        if (!allowedRefs.has(prop)) untouchedReads += 1;
      }
      return Reflect.get(target, prop, receiver);
    },
    ownKeys(target) {
      fullKeyEnumerations += 1;
      return Reflect.ownKeys(target);
    },
  });

  const sheetDataStore = { Sheet1: trackedSheet };
  let captureSnapshotCalls = 0;
  let restoreSnapshotCalls = 0;
  let syncCalls = 0;
  let epoch = 1;

  const store = env.__CONSORSOFFICE_COPILOT_REVISIONS__.createRevisionStore({
    sheetDataStore,
    captureSnapshot: () => {
      captureSnapshotCalls += 1;
      throw new Error("captureSnapshot must NEVER be called for delta-backed sheet revisions");
    },
    restoreSnapshot: async () => {
      restoreSnapshotCalls += 1;
      throw new Error("restoreSnapshot must NEVER be called for delta-backed sheet revisions");
    },
    getHistoryMutationEpoch: () => epoch,
    getActiveModule: () => "SHEET",
    syncAfterRestore: () => { syncCalls += 1; },
  });

  return {
    env,
    D,
    rawSheet,
    sheetDataStore,
    store,
    bumpEpoch: () => { epoch += 1; return epoch; },
    resetCounters: () => {
      untouchedReads = 0;
      totalCellReads = 0;
      fullKeyEnumerations = 0;
    },
    metrics: () => ({
      untouchedReads,
      totalCellReads,
      fullKeyEnumerations,
      captureSnapshotCalls,
      restoreSnapshotCalls,
      syncCalls,
    }),
  };
}

test("10,000-cell sheet delta revision records, reverts, and restores in O(changed) with 0 full snapshots and 0 untouched clones", async () => {
  const fx = buildLargeSheetFixture(10000);
  const { D, rawSheet, store } = fx;

  const origStructuredClone = globalThis.structuredClone;
  let structuredCloneCalls = 0;
  globalThis.structuredClone = (value, ...rest) => {
    structuredCloneCalls += 1;
    return origStructuredClone(value, ...rest);
  };

  try {
    // 1. AI edit modifies 3 cells out of 10,000: A1, B2, C3.
    const aiTargets = ["A1", "B2", "C3"];
    const beforeAiDelta = D.captureRefs(rawSheet, aiTargets);
    rawSheet.A1 = { value: "AI_A1" };
    rawSheet.B2 = { value: "AI_B2", formula: "=SUM(A1:A2)" };
    rawSheet.C3 = { value: "AI_C3" };
    const aiDeltaRecord = {
      kind: "delta",
      view: { activeModule: "SHEET" },
      sheets: [{ name: "Sheet1", delta: beforeAiDelta }],
      bytes: 256 + beforeAiDelta.bytes,
    };

    fx.resetCounters();
    structuredCloneCalls = 0;
    const aiRev = store.recordAiEdit({
      module: "SHEET",
      turnId: "turn-10k",
      sheetDeltaRecord: aiDeltaRecord,
      epochAfter: fx.bumpEpoch(),
    });

    const mAfterAiRecord = fx.metrics();
    assert.equal(aiRev.actor, "ai");
    assert.equal(aiRev.storageKind, "sheet-delta");
    assert.equal(aiRev.changeCount, 3);
    assert.deepEqual(aiRev.locations.map((l) => l.range), ["A1", "B2", "C3"]);
    assert.equal(mAfterAiRecord.captureSnapshotCalls, 0, "never calls captureSnapshot");
    assert.equal(mAfterAiRecord.fullKeyEnumerations, 0, "never enumerates 10,000 sheet keys");
    assert.equal(mAfterAiRecord.untouchedReads, 0, "zero reads of untouched cells");
    assert.ok(mAfterAiRecord.totalCellReads <= 5, `O(changed) cell reads expected (<=5), got ${mAfterAiRecord.totalCellReads}`);
    assert.equal(structuredCloneCalls, 0, "zero structuredClone calls for delta sheet edit");

    // 2. Subsequent human edit modifies 2 cells: B2 and D4.
    const humanTargets = ["B2", "D4"];
    const beforeHumanDelta = D.captureRefs(rawSheet, humanTargets);
    rawSheet.B2 = { value: "HUMAN_B2" };
    rawSheet.D4 = { value: "HUMAN_D4" };
    const humanDeltaRecord = {
      kind: "delta",
      view: { activeModule: "SHEET" },
      sheets: [{ name: "Sheet1", delta: beforeHumanDelta }],
      bytes: 256 + beforeHumanDelta.bytes,
    };

    fx.resetCounters();
    structuredCloneCalls = 0;
    const humanRev = store.recordHumanEdit({
      module: "SHEET",
      record: humanDeltaRecord,
      epochAfter: fx.bumpEpoch(),
    });
    const mAfterHumanRecord = fx.metrics();
    assert.equal(humanRev.actor, "human");
    assert.equal(humanRev.storageKind, "sheet-delta");
    assert.deepEqual(humanRev.locations.map((l) => l.range), ["B2", "D4"]);
    assert.equal(mAfterHumanRecord.captureSnapshotCalls, 0);
    assert.equal(mAfterHumanRecord.fullKeyEnumerations, 0);
    assert.equal(mAfterHumanRecord.untouchedReads, 0);
    assert.ok(mAfterHumanRecord.totalCellReads <= 5, `human delta touched <=5 cells, got ${mAfterHumanRecord.totalCellReads}`);
    assert.equal(structuredCloneCalls, 0);

    // 3. Reverting AI edit requires confirmation because of subsequent human edit.
    const blocked = await store.revertAiRevision(aiRev.id);
    assert.equal(blocked.ok, false);
    assert.equal(blocked.needsConfirmation, true);
    assert.equal(blocked.subsequentHumanCount, 1);

    // 4. Confirmed revert applies inverse delta chain in O(changed) cells and appends a revert revision.
    fx.resetCounters();
    structuredCloneCalls = 0;
    const reverted = await store.revertAiRevision(aiRev.id, { includeSubsequentHuman: true });
    const mAfterRevert = fx.metrics();
    assert.equal(reverted.ok, true);
    assert.equal(reverted.revision.kind, "revert");
    assert.equal(reverted.revision.storageKind, "sheet-delta");
    assert.equal(rawSheet.A1.value, "v_1_1");
    assert.equal(rawSheet.B2.value, "v_2_2");
    assert.equal(rawSheet.B2.formula, undefined);
    assert.equal(rawSheet.C3.value, "v_3_3");
    assert.equal(rawSheet.D4.value, "v_4_4");
    assert.equal(rawSheet.J1000.value, "v_1000_10", "untouched cells remain exact");
    assert.equal(mAfterRevert.captureSnapshotCalls, 0);
    assert.equal(mAfterRevert.restoreSnapshotCalls, 0);
    assert.equal(mAfterRevert.fullKeyEnumerations, 0);
    assert.equal(mAfterRevert.untouchedReads, 0);
    assert.ok(mAfterRevert.totalCellReads <= 5, `delta revert touched <=5 cells, got ${mAfterRevert.totalCellReads}`);
    assert.equal(structuredCloneCalls, 0);

    // 5. Restore AI revision brings back exact AI state (A1/B2/C3) while keeping D4 initial, in O(changed)!
    fx.resetCounters();
    structuredCloneCalls = 0;
    const restored = await store.restoreRevision(aiRev.id);
    const mAfterRestore = fx.metrics();
    assert.equal(restored.ok, true);
    assert.equal(rawSheet.A1.value, "AI_A1");
    assert.equal(rawSheet.B2.value, "AI_B2");
    assert.equal(rawSheet.B2.formula, "=SUM(A1:A2)");
    assert.equal(rawSheet.C3.value, "AI_C3");
    assert.equal(rawSheet.D4.value, "v_4_4");
    assert.equal(mAfterRestore.captureSnapshotCalls, 0);
    assert.equal(mAfterRestore.restoreSnapshotCalls, 0);
    assert.equal(mAfterRestore.fullKeyEnumerations, 0);
    assert.equal(mAfterRestore.untouchedReads, 0);
    assert.ok(mAfterRestore.totalCellReads <= 5, `delta restore touched <=5 cells, got ${mAfterRestore.totalCellReads}`);
    assert.equal(structuredCloneCalls, 0);
    assert.equal(store.size(), 4, "append-only log holds ai edit, human edit, revert, and restore");
  } finally {
    globalThis.structuredClone = origStructuredClone;
  }
});

test("delta revert checks __CONSORSOFFICE_SHEET_PROTECT__ and fails closed on locked cells", async () => {
  const fx = buildLargeSheetFixture(10000);
  const { env, D, rawSheet, store } = fx;

  const beforeDelta = D.captureRefs(rawSheet, ["A1"]);
  rawSheet.A1 = { value: "AI_UPDATED" };
  const aiRev = store.recordAiEdit({
    module: "SHEET",
    turnId: "turn-protected",
    sheetDeltaRecord: {
      kind: "delta",
      sheets: [{ name: "Sheet1", delta: beforeDelta }],
      bytes: 256 + beforeDelta.bytes,
    },
    epochAfter: fx.bumpEpoch(),
  });

  let alertCalls = 0;
  env.__CONSORSOFFICE_SHEET_PROTECT__ = {
    isOn: (name) => name === "Sheet1",
    cellEditable: (_sheet, row, col) => !(row === 1 && col === 1),
    alertBlocked: () => { alertCalls += 1; },
  };

  fx.resetCounters();
  const blocked = await store.revertAiRevision(aiRev.id);
  const m = fx.metrics();
  assert.equal(blocked.ok, false);
  assert.match(blocked.reason, /보호된 시트/);
  assert.equal(alertCalls, 1, "sheet protection alert invoked");
  assert.equal(rawSheet.A1.value, "AI_UPDATED", "protected cell must remain untouched");
  assert.equal(m.fullKeyEnumerations, 0, "protection check stays O(changed)");
  assert.equal(m.untouchedReads, 0);
  assert.equal(store.size(), 1, "failed revert appends no revision");
});

test("docBlockDelta records, derives locations, reverts, and restores in O(changed blocks) without full snapshots", async () => {
  const env = {};
  loadUiModule(UI("copilot-revisions.js"), env);

  const editorNodes = Array.from({ length: 500 }, (_, i) => ({
    t: "el",
    tag: "p",
    children: [{ t: "text", v: `문단 ${i + 1} 원본` }],
  }));
  const docTabStore = { DOC: { editorNodes } };
  let captureCalls = 0;
  let epoch = 1;

  const store = env.__CONSORSOFFICE_COPILOT_REVISIONS__.createRevisionStore({
    docTabStore,
    captureSnapshot: () => {
      captureCalls += 1;
      throw new Error("captureSnapshot must not run for docBlockDelta");
    },
    getHistoryMutationEpoch: () => epoch,
    getActiveModule: () => "DOC",
  });

  const beforeNode = structuredClone(editorNodes[12]);
  const afterNode = { t: "el", tag: "p", children: [{ t: "text", v: "문단 13 AI 수정" }] };
  editorNodes[12] = structuredClone(afterNode);

  const rev = store.recordAiEdit({
    module: "DOC",
    turnId: "doc-delta-1",
    docBlockDelta: {
      module: "DOC",
      beforeBlocks: [{ index: 12, node: beforeNode }],
      afterBlocks: [{ index: 12, node: afterNode }],
    },
    epochAfter: (epoch += 1),
  });

  assert.equal(captureCalls, 0);
  assert.equal(rev.storageKind, "doc-delta");
  assert.deepEqual(rev.locations, [{ module: "DOC", label: "문단 13", paragraphIndex: 12 }]);
  assert.equal(rev.changeCount, 1);

  const reverted = await store.revertAiRevision(rev.id);
  assert.equal(reverted.ok, true);
  assert.equal(editorNodes[12].children[0].v, "문단 13 원본");
  assert.equal(captureCalls, 0);

  const restored = await store.restoreRevision(rev.id);
  assert.equal(restored.ok, true);
  assert.equal(editorNodes[12].children[0].v, "문단 13 AI 수정");
  assert.equal(captureCalls, 0);
});

test("docBlockDelta docTabStore fallback fails closed when wouldCreateHole is true and no fallback snapshot exists", async () => {
  const env = {};
  loadUiModule(UI("copilot-revisions.js"), env);

  const editorNodes = [
    { t: "el", tag: "p", children: [{ t: "text", v: "문단 1" }] },
    { t: "el", tag: "p", children: [{ t: "text", v: "문단 2" }] },
  ];
  const docTabStore = { DOC: { editorNodes } };
  let epoch = 1;

  const store = env.__CONSORSOFFICE_COPILOT_REVISIONS__.createRevisionStore({
    docTabStore,
    getHistoryMutationEpoch: () => epoch,
    getActiveModule: () => "DOC",
  });

  // Record a delta targeting index 5 when live editorNodes only has length 2 (indices 0..1),
  // with NO beforeSnapshot / afterSnapshot fallback.
  const rev = store.recordAiEdit({
    module: "DOC",
    turnId: "doc-delta-hole",
    docBlockDelta: {
      module: "DOC",
      beforeBlocks: [{ index: 5, node: { t: "el", tag: "p", children: [{ t: "text", v: "인덱스 5 원문" }] } }],
      afterBlocks: [{ index: 5, node: { t: "el", tag: "p", children: [{ t: "text", v: "인덱스 5 수정" }] } }],
    },
    epochAfter: (epoch += 1),
  });
  assert.equal(rev.storageKind, "doc-delta");

  const revertRes = await store.revertAiRevision(rev.id);
  assert.equal(revertRes.ok, false, "revertAiRevision must fail closed when applying delta would create an index hole");
  assert.equal(editorNodes.length, 2, "editorNodes must NOT be mutated or receive index-5 block shifted into index 2");
  assert.deepEqual(
    editorNodes.map((n) => n.children[0].v),
    ["문단 1", "문단 2"],
  );

  const restoreRes = await store.restoreRevision(rev.id);
  assert.equal(restoreRes.ok, false, "restoreRevision must fail closed when applying delta would create an index hole");
  assert.equal(editorNodes.length, 2, "restoreRevision must NOT shift index 5 into index 2");
});

test("deriveChangedLocations fast-paths cell and block comparison without JSON.stringify allocations", () => {
  const env = {};
  loadUiModule(UI("copilot-revisions.js"), env);

  const before = { activeModule: "SHEET", docTabs: {}, sheets: { Sheet1: {} }, slides: [] };
  const after = { activeModule: "SHEET", docTabs: {}, sheets: { Sheet1: {} }, slides: [] };
  for (let i = 1; i <= 500; i += 1) {
    before.sheets.Sheet1[`A${i}`] = { value: `v${i}` };
    after.sheets.Sheet1[`A${i}`] = { value: i === 250 ? "CHANGED" : `v${i}` };
  }

  let stringifyCalls = 0;
  const origStringify = JSON.stringify;
  // Intercept JSON.stringify during recordHumanEdit after pre-cloning snapshots.
  const store = env.__CONSORSOFFICE_COPILOT_REVISIONS__.createRevisionStore({
    getActiveModule: () => "SHEET",
  });
  JSON.stringify = (...args) => {
    stringifyCalls += 1;
    return origStringify(...args);
  };
  try {
    const rev = store.recordHumanEdit({
      module: "SHEET",
      beforeSnapshot: before,
      afterSnapshot: after,
      epochAfter: 2,
    });
    assert.deepEqual(rev.locations.map((l) => l.range), ["A250"]);
    assert.equal(rev.changeCount, 1);
    // Note: estimateSnapshotBytes may still call JSON.stringify on snapshots if __CONSORSOFFICE_HISTORY_LIMITS__ is absent,
    // so check that deriveChangedLocations did not run per-cell JSON.stringify (<= 4 total vs 1000+ per-cell).
    assert.ok(stringifyCalls <= 4, `expected zero per-cell JSON.stringify calls (<=4 total), got ${stringifyCalls}`);
  } finally {
    JSON.stringify = origStringify;
  }
});
