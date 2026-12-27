import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { open, answer } from "./test-support/copilot-open.mjs";
import { acceptProposal } from "./test-support/copilot-accept.mjs";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";

const UI = (name) => fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url));

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

test("copilot-prefs defaults instantApply to true and persists opt-out false cleanly", async () => {
  const env = {
    __CONSORSOFFICE_COPILOT_TEXT__: { utf8ByteLength: (t) => Buffer.byteLength(String(t), "utf8") },
  };
  loadUiModule(UI("copilot-prefs.js"), env);
  const prefsApi = env.__CONSORSOFFICE_COPILOT_PREFS__;
  assert.equal(prefsApi.DEFAULT_INSTANT_APPLY, true);

  const storage = createMemoryStorage();
  const store = prefsApi.createCopilotPrefsStore({
    catalog: { DEFAULT_REASONING_EFFORT: "medium" },
    getStorage: () => storage,
  });
  assert.equal(store.getInstantApply(), true, "instantApply must default to true");

  await store.setInstantApply(false);
  assert.equal(store.getInstantApply(), false, "opting out must update store state to false");

  const reloaded = prefsApi.createCopilotPrefsStore({
    catalog: { DEFAULT_REASONING_EFFORT: "medium" },
    getStorage: () => storage,
  });
  let syncedSnap = null;
  await reloaded.sync((snap) => { syncedSnap = snap; });
  assert.equal(syncedSnap?.instantApply, false);
  assert.equal(reloaded.getInstantApply(), false);

  await reloaded.setInstantApply(true);
  assert.equal(reloaded.getInstantApply(), true);
});

test("copilot-real-turn skips fake cursor/performer animation when instantApply is true", async () => {
  const env = {};
  loadUiModule(UI("copilot-real-turn.js"), env);
  const calls = [];
  const turn = env.__CONSORSOFFICE_COPILOT_REAL_TURN__.createRealTurn({
    isInstantApply: () => true,
    real: {
      run: () => {
        calls.push("real");
        return { done: Promise.resolve({ completed: 1, locations: [], rest: [], aborted: null }), stop() {}, discard() {} };
      },
    },
    performer: {
      perform: () => {
        calls.push("perform");
        return { done: Promise.resolve({ operations: [], completed: true }), stop() {}, discard() {} };
      },
    },
    applyOperations: async (_mod, _mode, ops) => {
      calls.push(["internal", ops.length]);
      return { applied: true, locations: [{ module: "DOC", label: "문단 1", paragraphIndex: 0 }] };
    },
    restoreSnapshot: async () => {},
    beginGroup: () => calls.push("begin"),
    endGroup: () => calls.push("end"),
    commit: () => calls.push("commit"),
    afterReal: () => calls.push("afterReal"),
    setActiveRun: () => {},
    endRun: () => calls.push("endRun"),
    createCursor: () => {
      calls.push("cursor");
      return { hide() {}, destroy() {} };
    },
  });

  const res = await turn.apply(
    "DOC",
    "edit",
    [{ kind: "doc.append", blocks: ["즉시 적용"] }],
    "t-instant",
    [{ real: true, ops: [{ kind: "doc.append", blocks: ["즉시 적용"] }] }],
    "snap-0",
  );
  assert.equal(res.applied, true);
  assert.equal(res.instant, true);
  assert.equal(calls.includes("real"), false, "real pointer runner must not run in instantApply mode");
  assert.equal(calls.includes("perform"), false, "fake performer must not run in instantApply mode");
  assert.equal(calls.includes("cursor"), false, "fake cursor must not be created in instantApply mode");
  assert.deepEqual(calls, ["begin", ["internal", 1], "end", "commit", "endRun"]);
});

test("workspace copilot defaults to instantApply=true (skips cursor animation even under FULL_MOTION) and allows opt-in demo playback when instantApply=false", async () => {
  const layerOf = (doc) => doc.getElementById("eo-copilot-cursor-layer");

  // 1. Default instantApply=true with FULL_MOTION: no fake cursor layer, applies immediately and records revision!
  const instantH = await open({
    module: "DOC",
    motion: true,
    instantApply: true,
    run: () => answer([{ kind: "doc.append", blocks: ["즉시 반영 문단"] }]),
  });
  await instantH.send("문단 추가해 줘");
  assert.equal(layerOf(instantH.document), null, "instantApply=true must not draw fake pointer cursor");
  assert.ok(instantH.editor.textContent.includes("즉시 반영 문단"), "content must apply immediately without waiting for timer playback");

  // 2. Opt-in instantApply=false with FULL_MOTION: runs existing performer playback normally!
  const demoH = await open({
    module: "DOC",
    motion: true,
    instantApply: false,
    run: () => answer([{ kind: "doc.append", blocks: ["데모 재생 문단입니다"] }]),
  });
  await demoH.send("문단 추가해 줘", 6);
  await demoH.play(150);
  assert.ok(layerOf(demoH.document), "instantApply=false must still run pointer playback");
  await demoH.play(6000);
  assert.equal(layerOf(demoH.document), null, "pointer cleans up after demo playback");
  assert.ok(demoH.editor.textContent.includes("데모 재생 문단입니다"));

  // 3. Review edit (`doc.suggest_redline`) shows Diff/Redline preview immediately and accepts cleanly without fake cursor under instantApply=true
  const redlineH = await open({
    module: "DOC",
    motion: true,
    instantApply: true,
    run: () => answer([{
      kind: "doc.suggest_redline",
      paragraphIndex: 0,
      targetSpan: "기존",
      replacement: "수정",
      rationaleComment: "문구 명확화",
    }]),
  });
  redlineH.editor.children[0].textContent = "기존 계약 조항입니다.";
  await redlineH.send("조항 검토해 줘");
  const diffOverlay = redlineH.document.querySelector(".eo-copilot-diff-block");
  assert.ok(diffOverlay, "doc.suggest_redline must render diff preview overlay");
  await acceptProposal(redlineH.document, redlineH.userClick);
  await flushAsyncTurns(8);
  assert.equal(layerOf(redlineH.document), null, "accepting redline under instantApply=true must skip fake cursor");
  assert.ok(redlineH.editor.textContent.includes("수정"), "accepted redline replacement must appear in editor");
});
