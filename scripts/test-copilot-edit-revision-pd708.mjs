import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { readText } from "./test-support/read-text.mjs";

// PD-708: contract for the existing Copilot edit revision flow (PD-540) and the changed-place
// derivation gap filled for human edits, sheet deltas, and AI edits without server locations.

const UI = (name) => fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url));
const ROOT = (relative) => fileURLToPath(new URL(relative, import.meta.url));

function createStore({ state, module = "DOC", epochBox = { value: 1 } }) {
  const env = {};
  loadUiModule(UI("copilot-revisions.js"), env);
  const store = env.__CONSORSOFFICE_COPILOT_REVISIONS__.createRevisionStore({
    captureSnapshot: () => structuredClone(state.snap),
    restoreSnapshot: async (snap) => {
      state.snap = structuredClone(snap);
    },
    commitDeferredUndoSnapshot: () => {
      epochBox.value += 1;
    },
    getHistoryMutationEpoch: () => epochBox.value,
    getActiveModule: () => module,
  });
  return { env, store, epochBox };
}

test("human snapshot edits derive changed-place locations and backfill deferred after-snapshots", () => {
  const state = {
    snap: {
      activeModule: "SHEET",
      docTabs: { DOC: { text: "문서 본문" } },
      sheets: { Sheet1: { A1: { value: "이전" }, B2: { value: "그대로" } } },
      slides: [],
    },
  };
  const { store, epochBox } = createStore({ state, module: "SHEET" });

  const before = structuredClone(state.snap);
  state.snap.sheets.Sheet1.A1 = { value: "바뀜" };
  state.snap.sheets.Sheet1.B2 = { value: "여기도 바뀜" };
  const sheetEdit = store.recordHumanEdit({
    module: "SHEET",
    beforeSnapshot: before,
    afterSnapshot: structuredClone(state.snap),
    epochAfter: (epochBox.value += 1),
  });

  assert.equal(sheetEdit.actor, "human");
  assert.deepEqual(sheetEdit.locations.map((loc) => [loc.module, loc.label, loc.sheet, loc.range]), [
    ["SHEET", "A1", "Sheet1", "A1"],
    ["SHEET", "B2", "Sheet1", "B2"],
  ]);
  assert.equal(sheetEdit.changeCount, 2);
  assert.equal(store.changedCount(), 2);

  // Full workspace snapshots record the before state on commit; the after state arrives on the next record.
  const deferredBefore = structuredClone(state.snap);
  const deferred = store.recordHumanEdit({
    module: "SHEET",
    record: deferredBefore,
    epochAfter: epochBox.value,
  });
  assert.equal(deferred.locations.length, 0, "deferred snapshot has no changed places until after-snapshot backfill");
  assert.equal(deferred.changeCount, 1);

  state.snap.sheets.Sheet1.A1 = { value: "AI가 바꿈" };
  const aiBefore = structuredClone(state.snap);
  store.recordAiEdit({
    module: "SHEET",
    turnId: "turn-after-human",
    locations: [{ module: "SHEET", label: "A1", sheet: "Sheet1", range: "A1" }],
    beforeSnapshot: aiBefore,
    afterSnapshot: structuredClone(state.snap),
    epochAfter: (epochBox.value += 1),
  });
  const backfilled = store.list().find((rev) => rev.id === deferred.id);
  assert.equal(backfilled.hasAfterSnapshot, true);
  assert.deepEqual(backfilled.locations.map((loc) => [loc.module, loc.label, loc.sheet, loc.range]), [
    ["SHEET", "A1", "Sheet1", "A1"],
  ]);
  assert.equal(backfilled.changeCount, 1);
});

test("human document editorNodes diffs identify only changed paragraphs and cap chip list while keeping count", () => {
  const node = (text) => ({ t: "el", tag: "p", children: [{ t: "text", v: text }] });
  const state = {
    snap: {
      activeModule: "DOC",
      docTabs: { DOC: { editorNodes: [node("첫 문단"), node("둘째 문단"), node("셋째 문단")] } },
      sheets: {},
      slides: [],
    },
  };
  const { store, epochBox } = createStore({ state, module: "DOC" });
  const before = structuredClone(state.snap);
  state.snap.docTabs.DOC.editorNodes[1] = node("둘째 문단 수정");
  const rev = store.recordHumanEdit({
    module: "DOC",
    beforeSnapshot: before,
    afterSnapshot: structuredClone(state.snap),
    epochAfter: (epochBox.value += 1),
  });
  assert.deepEqual(rev.locations, [{ module: "DOC", label: "문단 2", paragraphIndex: 1 }]);
  assert.equal(rev.changeCount, 1);

  const wideBefore = { activeModule: "SHEET", docTabs: {}, sheets: { Sheet1: {} }, slides: [] };
  const wideAfter = { activeModule: "SHEET", docTabs: {}, sheets: { Sheet1: {} }, slides: [] };
  for (let i = 0; i < 40; i += 1) {
    wideBefore.sheets.Sheet1[`A${i + 1}`] = { value: "이전" };
    wideAfter.sheets.Sheet1[`A${i + 1}`] = { value: "이후" };
  }
  const wide = store.recordHumanEdit({
    module: "SHEET",
    beforeSnapshot: wideBefore,
    afterSnapshot: wideAfter,
    epochAfter: (epochBox.value += 1),
  });
  assert.equal(wide.changeCount, 40);
  assert.equal(wide.locations.length, 32, "location chips are capped while changeCount keeps the total");
});

test("AI edits without server locations derive them and sheet delta human edits expose cell locations", async () => {
  const state = {
    snap: {
      activeModule: "SHEET",
      docTabs: {},
      sheets: { Sheet1: { A1: { value: "1" }, C3: { value: "3" } } },
      slides: [],
    },
  };
  const { env, store, epochBox } = createStore({ state, module: "SHEET" });
  env.__CONSORSOFFICE_SHEET_DELTA__ = {
    cells: (delta) => delta.refs.map((ref) => [ref, {}]),
  };

  const aiBefore = structuredClone(state.snap);
  state.snap.sheets.Sheet1.A1 = { value: "AI" };
  state.snap.sheets.Sheet1.C3 = { value: "AI" };
  const ai = store.recordAiEdit({
    module: "SHEET",
    turnId: "t-fallback",
    locations: [],
    beforeSnapshot: aiBefore,
    afterSnapshot: structuredClone(state.snap),
    epochAfter: (epochBox.value += 1),
  });
  assert.equal(ai.actor, "ai");
  assert.deepEqual(ai.locations.map((loc) => loc.label), ["A1", "C3"]);
  assert.equal(ai.changeCount, 2);
  assert.match(ai.label, /A1 외 1곳 AI 편집/);

  const deltaRecord = { kind: "delta", sheets: [{ name: "Sheet1", delta: { refs: ["A1", "B2"] } }] };
  const human = store.recordHumanEdit({
    module: "SHEET",
    record: deltaRecord,
    epochAfter: (epochBox.value += 1),
  });
  assert.deepEqual(human.locations.map((loc) => [loc.label, loc.sheet, loc.range]), [
    ["A1", "Sheet1", "A1"],
    ["B2", "Sheet1", "B2"],
  ]);
  assert.equal(human.changeCount, 2);

  // AI revert with an overlapping later human edit fails closed until confirmed, then appends a clone.
  const blocked = await store.revertAiRevision(ai.id);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.needsConfirmation, true);
  assert.equal(blocked.subsequentHumanCount, 1);
  assert.equal(store.list().at(-1).id, human.id);

  const confirmed = await store.revertAiRevision(ai.id, { includeSubsequentHuman: true });
  assert.equal(confirmed.ok, true);
  assert.equal(confirmed.includedHumanCount, 1);
  const rows = store.list();
  assert.deepEqual(rows.map((rev) => [rev.seq, rev.actor, rev.kind]), [
    [1, "ai", "edit"],
    [2, "human", "edit"],
    [3, "human", "revert"],
  ]);
  assert.equal(rows[0].revertedById, rows[2].id);
  assert.equal(rows[1].id, human.id, "append-only history keeps the overlapped human revision");
});

test("revision snapshots are weighed by their document, slide and sheet content within the byte cap", () => {
  const text = "가".repeat(500000);
  const big = {
    snap: {
      activeModule: "DOC",
      docTabs: { DOC: { editorNodes: [{ t: "text", v: text }] } },
      sheets: {},
      slides: [{ title: "s", notes: text }],
    },
  };
  const { store, epochBox } = createStore({ state: big, module: "DOC" });
  for (let i = 0; i < 40; i += 1) {
    const before = structuredClone(big.snap);
    store.recordHumanEdit({
      module: "DOC",
      beforeSnapshot: before,
      afterSnapshot: before,
      epochAfter: (epochBox.value += 1),
    });
  }
  assert.ok(store.size() < 40, "document content pushes entries past the 64 MiB cap and older ones leave");
  assert.ok(store.size() >= 1);
});

test("UI wiring and policy record pin the changed-place list and manual-edit confirmation flow", () => {
  const html = readText(ROOT("../crates/consorsoffice-app/ui/index.html"));
  for (const id of [
    "copilot-revisions-bar",
    "copilot-revisions-count",
    "btn-copilot-revert-ai",
    "copilot-revisions-drawer",
    "copilot-revisions-confirm",
    "btn-copilot-revisions-confirm-ok",
    "btn-copilot-revisions-confirm-cancel",
    "copilot-revisions-list",
  ]) {
    assert.match(html, new RegExp(`id="${id}"`), `index.html has #${id}`);
  }
  assert.match(html, /<script src="\.\/chunks\/copilot\.bundle\.js"><\/script>/);
  const chunkManifest = JSON.parse(readText(ROOT("../crates/consorsoffice-app/ui/chunks/manifest.json")));
  const copilotChunk = (chunkManifest.chunks || []).find((c) => c.id === "copilot");
  assert.ok(copilotChunk?.files?.includes("copilot-revisions.js"), "copilot chunk bundles copilot-revisions.js");

  const uiSource = readText(ROOT("../crates/consorsoffice-app/ui/copilot-ui.js"));
  assert.match(uiSource, /onAiEditCommitted\s*=\s*\(info\)\s*=>\s*revisionStore\?\.recordAiEdit\(info\)/);
  assert.match(uiSource, /onAiTurnUndone\s*=\s*\(info\)\s*=>\s*revisionStore\?\.recordExternalAiRevert\(info\)/);
  assert.match(uiSource, /deps\.setOnHistoryRecordCommitted\?\./);
  assert.match(uiSource, /meta\?\.actor !== "ai" && meta\?\.actor !== "revert"/);
  assert.match(uiSource, /revisionStore\?\.retractHumanEdit\?\./);

  const revisionSource = readText(ROOT("../crates/consorsoffice-app/ui/copilot-revisions.js"));
  assert.match(revisionSource, /MAX_REVISIONS = 64/);
  assert.match(revisionSource, /바뀐 곳 \$\{changed\}/);
  assert.match(revisionSource, /if \(info\.hasSubsequentHumanEdits && !includeSubsequentHuman\)/);
  assert.match(revisionSource, /kind: "revert"/);

  const policy = readText(ROOT("../docs/policy-decisions.md"));
  assert.match(policy, /^## PD-708: /m);
  assert.match(policy, /^## PD-540: /m);

  const weights = JSON.parse(readText(ROOT("./node-test-weights.json")));
  assert.ok(Number.isFinite(weights["test-copilot-edit-revision-pd708.mjs"]) && weights["test-copilot-edit-revision-pd708.mjs"] > 0);
});
