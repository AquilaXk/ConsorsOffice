import assert from "node:assert/strict";
import test from "node:test";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { demoSheetHtml } from "./test-support/demo-fixtures.mjs";
import { switchModule } from "./test-support/modules.mjs";

// PD-725: sheet-layout onChange topics and layer diff patches, and sheet-store single-cell
// dirtyRefs/formulaCount tracking without full mirror or DOM scans.

function makeShape(id, leftPx, topPx, extra = {}) {
  const fromCol = Math.floor(leftPx / 72), fromRow = Math.floor(topPx / 22);
  const toCol = Math.floor((leftPx + 120) / 72), toRow = Math.floor((topPx + 60) / 22);
  return {
    id, name: "도형 " + id, kind: "rect", text: id, fill: "#D9E1F2", stroke: "#4472C4", strokeWidthPt: 1.25,
    textColor: "#1F2937", fontSizePt: 11, bold: false, italic: false,
    anchor: { fromCol, fromRow, colOffEmu: 0, rowOffEmu: 0, toCol, toRow, toColOffEmu: 0, toRowOffEmu: 0, leftPx, topPx, widthPx: 120, heightPx: 60, editAs: "twoCell" },
    ...extra,
  };
}

function fakeEngine() {
  const calls = [];
  let nextId = 1;
  return {
    calls,
    invokeIpc: async (command, payload) => {
      const body = JSON.parse(payload);
      const action = body.sessionAction ? "sheet_session_" + body.sessionAction : command;
      calls.push({ command: action, body });
      if (action === "sheet_session_open") return { session: "s" + nextId++ };
      if (action === "sheet_session_apply") return { session: body.session, changed: [], spills: [], circular: false };
      if (action === "sheet_session_close") return {};
      return {};
    },
  };
}

async function createTrackedStore() {
  const h = await createWorkspaceHarness();
  const orig = h.host.__CONSORSOFFICE_CREATE_SHEET_HIDDEN_ROWS_SYNC__;
  h.host.__CONSORSOFFICE_CREATE_SHEET_HIDDEN_ROWS_SYNC__ = (deps) => ({
    ...orig(deps),
    syncMeta: async () => false,
    metaStale: () => false,
  });
  const engine = fakeEngine();
  const store = h.sandbox.__CONSORSOFFICE_CREATE_SHEET_STORE__({
    invokeIpc: engine.invokeIpc,
    normalizeFormattedNumericCell: (v) => v,
    tokenizeFormulaStringLiterals: () => [],
  });
  store.enableSheetSessions(true);
  return { store, engine };
}

function countedSheet(target) {
  const state = { keyScans: 0, cellReads: 0 };
  const proxy = new Proxy(target, {
    ownKeys(t) {
      state.keyScans += 1;
      return Reflect.ownKeys(t);
    },
    get(t, prop, recv) {
      if (typeof prop === "string" && /^[A-Z]+\d+$/.test(prop)) state.cellReads += 1;
      return Reflect.get(t, prop, recv);
    },
  });
  return { proxy, state };
}

test("PD-725: layout onChange filters by topic and passes a per-sheet diff patch", async () => {
  const h = await createWorkspaceHarness({ search: "?module=SHEET&win=w-layout-topics" });
  await flushAsyncTurns(6);
  const layout = h.host.__CONSORSOFFICE_SHEET_LAYOUT__;
  const calls = [];
  const offAll = layout.onChange((patch) => calls.push({ kind: "all", patch }));
  const offColor = layout.onChange(["tabColor"], (patch) => calls.push({ kind: "color", patch }));
  const offPage = layout.onChange("page", (patch) => calls.push({ kind: "page", patch }));

  calls.length = 0;
  layout.setTabColor("Sheet1", "336699");
  assert.deepEqual(calls.map((c) => c.kind), ["all", "color"], "only the tabColor listener and the wildcard listener run");
  const patch = calls[0].patch;
  assert.equal(patch.all, false);
  assert.deepEqual(patch.topics, ["tabColor"]);
  assert.deepEqual(patch.sheets, { Sheet1: ["tabColor"] });
  assert.deepEqual(patch.changes, [{ sheet: "Sheet1", topic: "tabColor", before: null, after: "336699" }]);

  calls.length = 0;
  layout.setPage("Sheet1", { scale: 110 });
  assert.deepEqual(calls.map((c) => c.kind), ["all", "page"]);
  assert.deepEqual(calls[1].patch.changes, [{ sheet: "Sheet1", topic: "page", before: null, after: { scale: 110 } }]);

  calls.length = 0;
  offColor();
  layout.setTabColor("Sheet1", "112233");
  assert.deepEqual(calls.map((c) => c.kind), ["all"], "unsubscribed listener is not called");
  offPage();
  offAll();
  calls.length = 0;
  layout.replaceAll({ Sheet1: { tabColor: "445566", page: { scale: 90 } } });
  assert.deepEqual(calls, [], "no listener remains after unsubscribing");
  const all = [];
  const offReplace = layout.onChange((p) => all.push(p));
  layout.replaceAll({ Sheet1: {} });
  assert.equal(all.length, 1);
  assert.equal(all[0].all, true);
  assert.deepEqual(all[0].topics, ["*"]);
  offReplace();
});

test("PD-725: layout layer syncing reuses unchanged cards and rebuilds only the changed records", async () => {
  const h = await createWorkspaceHarness({ search: "?module=SHEET&win=w-layout-layer-diff" });
  await flushAsyncTurns(8);
  const layout = h.host.__CONSORSOFFICE_SHEET_LAYOUT__;

  layout.setShapes("Sheet1", [makeShape("s1", 20, 20), makeShape("s2", 200, 30)]);
  await flushAsyncTurns(4);
  const shapesLayer = h.document.getElementById("sheet-shape-layer");
  const firstS1 = shapesLayer.querySelector('[data-shape-id="s1"]');
  const firstS2 = shapesLayer.querySelector('[data-shape-id="s2"]');
  assert.ok(firstS1 && firstS2);

  layout.setTabColor("Sheet1", "336699");
  await flushAsyncTurns(4);
  assert.equal(shapesLayer.querySelector('[data-shape-id="s1"]'), firstS1, "an unrelated topic does not rebuild the shape layer");

  layout.setShapes("Sheet1", [makeShape("s1", 20, 20), makeShape("s2", 200, 30, { text: "바뀐 도형" })]);
  await flushAsyncTurns(4);
  assert.equal(shapesLayer.querySelector('[data-shape-id="s1"]'), firstS1, "the unchanged shape keeps its card node");
  const secondS2 = shapesLayer.querySelector('[data-shape-id="s2"]');
  assert.notEqual(secondS2, firstS2, "the changed shape gets a new card");
  assert.equal(secondS2.textContent.includes("바뀐 도형"), true);

  layout.setNotes("Sheet1", [
    { ref: "A1", text: "메모 하나", visible: true },
    { ref: "B2", text: "메모 둘", visible: true },
  ]);
  await flushAsyncTurns(4);
  const noteLayer = h.document.getElementById("sheet-note-layer");
  const noteA1 = noteLayer.querySelector('[data-note-ref="A1"]');
  const noteB2 = noteLayer.querySelector('[data-note-ref="B2"]');
  assert.ok(noteA1 && noteB2);
  layout.setNotes("Sheet1", [
    { ref: "A1", text: "메모 하나", visible: true },
    { ref: "B2", text: "고친 메모 둘", visible: true },
  ]);
  await flushAsyncTurns(4);
  assert.equal(noteLayer.querySelector('[data-note-ref="A1"]'), noteA1, "unchanged note card is reused");
  assert.notEqual(noteLayer.querySelector('[data-note-ref="B2"]'), noteB2);
  assert.equal(noteLayer.querySelector('[data-note-ref="B2"]').textContent.includes("고친 메모 둘"), true);
});

test("PD-725: single-cell dirtyRefs/formulaCount keeps the session diff off the whole store", async () => {
  const { store, engine } = await createTrackedStore();
  const target = {};
  for (let r = 1; r <= 60; r += 1) {
    for (let c = 1; c <= 20; c += 1) {
      target[String.fromCharCode(64 + c) + r] = { value: String(r * c), formula: "" };
    }
  }
  target.A100 = { value: "0", formula: "=SUM(A1:A10)" };
  target.B100 = { value: "0", formula: "=A1*2" };
  const { proxy, state } = countedSheet(target);
  const sheets = { Sheet1: proxy };

  await store.evaluateLiveFormulaTargets(sheets, "Sheet1");
  assert.ok(state.keyScans > 0, "the first sync scans the whole sheet");
  assert.equal(engine.calls.filter((c) => c.command === "sheet_session_apply")[0].body.changes.length, 1202);

  state.keyScans = 0;
  state.cellReads = 0;
  target.A1 = { value: "5", formula: "" };
  store.markCellsDirty("Sheet1", ["A1"]);
  const live = await store.evaluateLiveFormulaTargets(sheets, "Sheet1", { trackedDirty: true });
  assert.equal(state.keyScans, 0, "the tracked diff does not enumerate the sheet");
  assert.ok(state.cellReads <= 2, "only the dirty ref is read: " + state.cellReads);
  const apply = engine.calls.filter((c) => c.command === "sheet_session_apply").at(-1);
  assert.deepEqual(apply.body.changes, [{ sheet: "Sheet1", cell: "A1", value: "5" }]);
  assert.deepEqual(live.formulaTargets.map((t) => t.cell), ["A100", "B100"], "the cached formula list is reused");

  state.keyScans = 0;
  target.C1 = { value: "", formula: "=A1+1" };
  store.markCellsDirty("Sheet1", ["C1"]);
  const added = await store.evaluateLiveFormulaTargets(sheets, "Sheet1", { trackedDirty: true });
  assert.equal(state.keyScans, 0);
  assert.deepEqual(added.formulaTargets.map((t) => t.cell), ["A100", "B100", "C1"]);
  assert.deepEqual(engine.calls.filter((c) => c.command === "sheet_session_apply").at(-1).body.changes, [
    { sheet: "Sheet1", cell: "C1", value: "=A1+1" },
  ]);

  state.keyScans = 0;
  target.C1 = { value: "", formula: "" };
  store.markCellsDirty("Sheet1", ["C1"]);
  const removed = await store.evaluateLiveFormulaTargets(sheets, "Sheet1", { trackedDirty: true });
  assert.equal(state.keyScans, 0);
  assert.deepEqual(removed.formulaTargets.map((t) => t.cell), ["A100", "B100"]);

  state.keyScans = 0;
  target.D1 = { value: "untracked", formula: "" };
  store.markCellsUntracked();
  await store.evaluateLiveFormulaTargets(sheets, "Sheet1", { trackedDirty: true });
  assert.ok(state.keyScans > 0, "markCellsUntracked forces a full rescan");
  assert.deepEqual(engine.calls.filter((c) => c.command === "sheet_session_apply").at(-1).body.changes, [
    { sheet: "Sheet1", cell: "D1", value: "untracked" },
  ]);

  state.keyScans = 0;
  target.E1 = { value: "direct", formula: "" };
  await store.evaluateLiveFormulaTargets(sheets, "Sheet1");
  assert.ok(state.keyScans > 0, "a default sync still compares the full store");
  assert.deepEqual(engine.calls.filter((c) => c.command === "sheet_session_apply").at(-1).body.changes, [
    { sheet: "Sheet1", cell: "E1", value: "direct" },
  ]);
});

test("PD-725: a single-cell edit skips the full DOM snapshot and sends one cell to the session", async () => {
  const requests = [];
  const h = await createWorkspaceHarness({
    transformHtml: demoSheetHtml,
    search: "?module=SHEET&win=w-sheet-dirty-snapshot",
    tauriInvoke: async (command, args) => {
      if (command === "get_workspace_bootstrap") return JSON.stringify({ platform: "macOS", shortcutModifier: "⌘", sheetSessions: true, openTabs: [] });
      if (command === "evaluate_sheet") {
        const body = JSON.parse(args.payload);
        requests.push(body);
        if (body.sessionAction === "open") return { session: "s1" };
        if (body.sessionAction === "apply") return { session: "s1", changed: [], spills: [], circular: false };
        return {};
      }
      return { status: "ok" };
    },
  });
  await flushAsyncTurns(10);
  switchModule(h.document, "SHEET");
  await flushAsyncTurns(8);
  const d = h.document;
  let fullSnapshots = 0;
  const origAll = d.querySelectorAll.bind(d);
  d.querySelectorAll = (selector) => {
    if (String(selector) === "#pane-sheet td[data-cell]") fullSnapshots += 1;
    return origAll(selector);
  };
  async function type(ref, text) {
    const td = origAll(`#pane-sheet td[data-cell="${ref}"]`)[0];
    td.focus();
    for (const ch of text) {
      const active = d.activeElement;
      active.dispatchEvent({ type: "keydown", key: ch, target: active });
      active.dispatchEvent({ type: "beforeinput", inputType: "insertText", data: ch, target: active });
      active.textContent += ch;
      active.dispatchEvent({ type: "input", inputType: "insertText", data: ch, target: active });
    }
    td.dispatchEvent({ type: "keydown", key: "Tab", target: td });
    await flushAsyncTurns(15);
  }
  await type("B2", "123");
  await type("C2", "456");
  d.querySelectorAll = origAll;
  assert.equal(fullSnapshots, 0, "single-cell edits sync only the edited cell, not the whole window");
  const applies = requests.filter((r) => r.sessionAction === "apply");
  assert.ok(applies.length >= 2);
  const last = applies.at(-1);
  assert.deepEqual(last.changes, [{ sheet: "Sheet1", cell: "C2", value: "456" }], "only the edited cell goes to the engine");
});
