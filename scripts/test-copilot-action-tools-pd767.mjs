import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadPerformParts, loadUiModule } from "./test-support/load-ui-module.mjs";

// PD-767: the action tool registry shares the engine's read tool definitions with MCP tools/list,
// and the Review gate decides the real apply path (including item accept, cancellation and errors)
// without leaving a partially applied document.

const REPO = new URL("../", import.meta.url);
const UI = (name) => fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url));
const read = (rel) => fs.readFileSync(fileURLToPath(new URL(rel, REPO)), "utf8");

function parseSharedReadRegistry() {
  const source = read("crates/consorsoffice-app/src/copilot/schema.rs");
  const start = source.indexOf("const SHARED_READ_TOOLS: &[CopilotToolSpec] = &[");
  assert.ok(start >= 0);
  const end = source.indexOf("];", start);
  const block = source.slice(start, end);
  const schemas = new Map();
  for (const match of source.matchAll(/const\s+([A-Z0-9_]+):\s*&str\s*=\s*r#"(.*?)"#;/gs)) {
    schemas.set(match[1], JSON.parse(match[2]));
  }
  const tools = new Map();
  for (const entry of block.slice(block.indexOf("= &[") + 2).split("CopilotToolSpec").slice(1)) {
    const name = entry.match(/name:\s*"([^"]+)"/)?.[1];
    const description = entry.match(/description:\s*"([^"]+)"/)?.[1];
    const schemaConst = entry.match(/parameters_json:\s*([A-Z0-9_]+)/)?.[1];
    const module = entry.match(/module:\s*CopilotModule::([A-Za-z]+)/)?.[1];
    assert.ok(name && description && schemaConst && module);
    tools.set(name, {
      name,
      description,
      module: module.toUpperCase(),
      inputSchema: schemas.get(schemaConst),
    });
  }
  return tools;
}

function loadRegistry() {
  const env = {};
  loadUiModule(UI("copilot-tool-registry.js"), env);
  return env.__CONSORSOFFICE_COPILOT_TOOL_REGISTRY__;
}

test("PD-767: JS action tool registry read specs match the engine shared registry and sync preserves aliases", async () => {
  const api = loadRegistry();
  const shared = parseSharedReadRegistry();
  const registry = api.createDefaultToolRegistry({
    "doc.read_blocks": async () => ({ totalParagraphs: 1, lines: ["[0] 가"] }),
  });
  const jsRead = registry.listTools({ category: "read" });
  assert.equal(jsRead.length, shared.size, "one read tool per shared spec");
  for (const entry of jsRead) {
    const expected = shared.get(entry.name);
    assert.ok(expected, `${entry.name} must be defined in the engine shared registry`);
    assert.equal(entry.description, expected.description, `${entry.name} description`);
    assert.deepEqual(
      entry.modules,
      expected.module === "DOC" ? ["DOC", "HWP"] : [expected.module],
      `${entry.name} modules`,
    );
    assert.deepEqual(entry.inputSchema, expected.inputSchema, `${entry.name} JSON Schema`);
  }

  // Old dotted names remain aliases of the shared canonical names.
  const before = registry.listTools({ category: "read" }).map((t) => t.name);
  assert.ok(before.includes("read_doc_blocks"));
  assert.equal(registry.resolveName("doc.read_blocks"), "read_doc_blocks");
  assert.equal(registry.resolveName("sheet.read_range"), "read_sheet_range");
  assert.equal(registry.resolveName("slide.read"), "read_slides");

  // Engine-provided definitions replace the fallback specs without losing aliases or executors.
  const updatedSchema = {
    type: "object",
    properties: {
      startIndex: { type: "integer", minimum: 0 },
      endIndex: { type: "integer", minimum: 0 },
      label: { type: "string" },
    },
    required: ["startIndex", "endIndex"],
  };
  const synced = registry.syncSharedReadTools([
    {
      name: "read_doc_blocks",
      description: "engine description",
      module: "DOC",
      inputSchema: updatedSchema,
    },
  ]);
  assert.equal(synced, 1);
  const syncedTool = registry.getTool("read_doc_blocks");
  assert.equal(syncedTool.description, "engine description");
  assert.deepEqual(syncedTool.inputSchema, updatedSchema);
  assert.equal(registry.resolveName("doc.read_blocks"), "read_doc_blocks", "alias survives sync");
  const call = await registry.callTool("doc.read_blocks", { startIndex: 0, endIndex: 0 });
  assert.equal(call.isError, false);
  assert.equal(call.structuredContent.totalParagraphs, 1);

  const actionsSource = read("crates/consorsoffice-app/ui/copilot-actions.js");
  assert.doesNotMatch(actionsSource, /LEGACY_READ_MAP/, "no second read-tool alias table in the action path");
  assert.match(actionsSource, /read_doc_blocks:\s*\(args, ctx\)/);
  const modSource = read("crates/consorsoffice-app/src/copilot/mod.rs");
  assert.match(modSource, /"copilot_tool_registry"\s*=>\s*Ok\(schema::shared_read_tool_registry_json\(\)\)/);
  const uiSource = read("crates/consorsoffice-app/ui/copilot-ui.js");
  assert.match(uiSource, /action:\s*"copilot_tool_registry"/, "UI syncs the shared registry from the engine");
  assert.match(uiSource, /const reviewOk = !res\?\.review \|\| res\.review\.ok !== false/);
});

function reviewController(copilotActions, overrides = {}) {
  const env = {};
  loadUiModule(UI("copilot-edit-mode.js"), env);
  const editMode = env.__CONSORSOFFICE_COPILOT_EDIT_MODE__;
  let token = 1;
  let running = false;
  const calls = { apply: 0, reviewed: [] };
  const actions = {
    clearPreview() {},
    fingerprint: () => "fp-1",
    verifyFingerprintAsync: async () => true,
    insertBelowOperations: (_mod, ops) => ops,
    fingerprintOfRest: "fp-2",
    applyOperationsAnimated: async (_mod, _mode, ops) => {
      calls.apply += 1;
      return { applied: true, locations: [], interrupted: false };
    },
    ...copilotActions,
  };
  const ctrl = editMode.createChangeReviewController({
    copilotActions: actions,
    isBusy: () => running,
    setRunning: (next) => { running = Boolean(next); },
    getActiveRunToken: () => token,
    scrollControl: { isAtBottom: () => true },
    renderThread() {},
    syncComposerControls() {},
    setStatusFeedback() {},
    panelExtras: { clearQueue() {}, drainQueued() {} },
    runTurn() {},
    onPresenceState() {},
    onPresenceExit() {},
    ...overrides,
  });
  return { ctrl, calls, setToken: (next) => { token = next; }, getToken: () => token };
}

function pendingMsg(op, entries = null) {
  return {
    id: "turn-1",
    change: {
      state: "pending",
      mod: "DOC",
      operations: [op],
      changes: { entries: entries || [{ status: "pending", op }] },
      fingerprint: "fp-1",
    },
    locations: [],
    applied: false,
  };
}

test("PD-767: apply review rejects before mutation, checks item ops only, and fails closed on errors", async () => {
  const op = { op: "doc.replace_span", index: 0, search: "   ", replace: "새" };
  const { ctrl, calls } = reviewController({
    reviewApplyOperations: async (_mod, ops) => {
      calls.reviewed.push(ops);
      return { ok: false, issues: ["search가 비어 있습니다."] };
    },
  });
  const msg = pendingMsg(op);
  await ctrl.reviewHandlers.accept(msg);
  assert.equal(calls.apply, 0, "rejected review never applies");
  assert.equal(msg.error, true);
  assert.match(msg.reply, /search가 비어 있습니다/);
  assert.equal(msg.change.state, "none");

  // Item accept reviews only that item's operation (not unrelated pending operations).
  const first = { op: "doc.replace_span", index: 0, search: "가", replace: "나" };
  const second = { op: "doc.replace_span", index: 1, search: "다", replace: "라" };
  const item = reviewController({
    reviewApplyOperations: async (_mod, ops) => {
      calls.reviewed.push(ops);
      return { ok: true, issues: [] };
    },
  });
  const itemMsg = pendingMsg(first, [
    { status: "pending", op: first },
    { status: "pending", op: second },
  ]);
  item.ctrl.itemHandlersFor(itemMsg).onAcceptItem(itemMsg.change.changes.entries[0]);
  await new Promise((resolve) => setImmediate(resolve));
  const itemCalls = calls.reviewed.at(-1);
  assert.deepEqual(itemCalls, [first], "only the accepted item's op is reviewed");
  assert.equal(item.calls.apply, 1);
  assert.equal(itemMsg.change.changes.entries[0].status, "accepted");
  assert.equal(itemMsg.change.changes.entries[1].status, "pending");
});

test("PD-767: cancelling during Review applies nothing and keeps the change pending", async () => {
  const op = { op: "doc.replace_span", index: 0, search: "가", replace: "나" };
  let resolveReview;
  const gate = new Promise((resolve) => { resolveReview = resolve; });
  const harness = reviewController({
    reviewApplyOperations: async () => gate,
  });
  const msg = pendingMsg(op);
  const accepting = harness.ctrl.reviewHandlers.accept(msg);
  await Promise.resolve();
  assert.equal(harness.calls.apply, 0);
  harness.setToken(2);
  resolveReview({ ok: true, issues: [] });
  await accepting;
  assert.equal(harness.calls.apply, 0, "stale token never reaches apply");
  assert.equal(msg.change.state, "pending", "cancelled review leaves the proposal pending");
  assert.equal(msg.error, undefined);
});

test("PD-767: actions reviewApplyOperations uses the shared registry and animated apply stops before effects", async () => {
  const env = {};
  loadUiModule(UI("sheet-refs.js"), env);
  loadUiModule(UI("copilot-text.js"), env);
  loadUiModule(UI("copilot-diff.js"), env);
  loadUiModule(UI("copilot-typing.js"), env);
  loadUiModule(UI("copilot-cursor.js"), env);
  loadUiModule(UI("copilot-timeline.js"), env);
  loadUiModule(UI("copilot-preview.js"), env);
  loadPerformParts(env);
  loadUiModule(UI("copilot-perform.js"), env);
  loadUiModule(UI("copilot-edit-mode.js"), env);
  loadUiModule(UI("copilot-slide-read.js"), env);
  loadUiModule(UI("copilot-tool-registry.js"), env);
  loadUiModule(UI("copilot-actions.js"), env);
  let snapshots = 0;
  const actions = env.__CONSORSOFFICE_CREATE_COPILOT_ACTIONS__({
    document: { getElementById: () => null, querySelectorAll: () => [], createElement: () => ({}) },
    sheetDataStore: {},
    sheetRowCounts: {},
    slideDeckState: [],
    getActiveModule: () => "DOC",
    getActiveSheetName: () => "S",
    getActiveSlideIndex: () => 0,
    getSheetController: () => null,
    getWorkspacePanels: () => ({ saveActiveDocTabState() {}, computeSmartStats() {}, renderModuleOutline() {}, renderSlideDeck() {} }),
    getPdfEdit: () => null,
    captureWorkspaceSnapshot: () => { snapshots += 1; return { snapshot: true }; },
    restoreWorkspaceSnapshot: async () => {},
    commitDeferredUndoSnapshot: () => {},
    getHistoryMutationEpoch: () => 1,
    noteActivity: () => {},
    extractEditableDocumentText: () => "",
    localScrubPii: () => ({ totalMasked: 0, scrubbedText: "" }),
  });
  const bad = { op: "doc.replace_span", index: 0, search: "   ", replace: "새" };
  const review = await actions.reviewApplyOperations("DOC", [bad]);
  assert.equal(review.ok, false);
  assert.ok(review.issues.length > 0);
  await assert.rejects(
    () => actions.applyOperationsAnimated("DOC", "edit", [bad], "turn-bad"),
    /비어 있습니다/,
  );
  assert.equal(snapshots, 0, "review rejection stops before snapshot and playback");
  const good = await actions.reviewApplyOperations("DOC", [{ op: "doc.append", text: "새 문단" }]);
  assert.equal(good.ok, true);
});

test("PD-767: agent loop fails closed after Review retries are exhausted", async () => {
  const env = {};
  loadUiModule(UI("copilot-text.js"), env);
  loadUiModule(UI("copilot-step-labels.js"), env);
  loadUiModule(UI("copilot-context-compact.js"), env);
  loadUiModule(UI("copilot-tool-registry.js"), env);
  loadUiModule(UI("copilot-agent-loop.js"), env);
  const registry = env.__CONSORSOFFICE_COPILOT_TOOL_REGISTRY__.createDefaultToolRegistry(
    {},
    { verifyDomain: async () => ({ ok: true, issues: [] }) },
  );
  let turns = 0;
  const steps = [];
  const loop = env.__CONSORSOFFICE_CREATE_COPILOT_AGENT_LOOP__({
    invokeIpc: async () => {
      turns += 1;
      return {
        status: "ok",
        reply: "적용합니다.",
        operations: [{ op: "doc.replace_span", index: 0, search: "   ", replace: "새" }],
      };
    },
    canStreamIpc: () => false,
    streamApi: null,
    copilotActions: {
      getToolRegistry: () => registry,
      normalizeOperations: (_m, ops) => ops,
      dryRunVerifyOperations: async () => ({ ok: true, issues: [] }),
      executeReadTool: async () => ({}),
    },
  });
  const res = await loop.runAgentTurn({
    baseReq: { action: "copilot_run", requestId: "r-fail", mode: "edit", module: "DOC", prompt: "고쳐줘", history: [] },
    newSubRequestId: (i) => `r-fail-s${i}`,
    isCancelled: () => false,
    onToolStep: (label) => steps.push(label),
  });
  assert.equal(turns, 3, "initial attempt + 2 Review retries");
  assert.equal(res.review.ok, false);
  assert.equal(res.reviewBlocked, true);
  assert.deepEqual(res.operations, [], "unreviewed operations are never returned");
  assert.ok(steps.includes("변경 사항 자체 검토"));
});
