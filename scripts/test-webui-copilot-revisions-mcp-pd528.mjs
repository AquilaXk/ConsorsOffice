import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { REDUCED_MOTION } from "./test-support/copilot-accept.mjs";
import { typeIntoDocParagraph } from "./test-support/modules.mjs";

// PD-540: Copilot append-only edit revisions (human/AI actor separation, "바뀐 곳 N" UI,
// one-click AI revert with subsequent manual-edit confirmation, clone-on-revert) and
// embedded MCP server registration UI.

const REV_FILE = fileURLToPath(new URL("../crates/consorsoffice-app/ui/copilot-revisions.js", import.meta.url));

function createStoreFixture() {
  const env = {};
  loadUiModule(REV_FILE, env);
  let docText = "초기 문서";
  let epoch = 1;
  const committedUndo = [];

  const captureSnapshot = () => ({ activeModule: "DOC", docTabs: { DOC: { text: docText } }, sheets: {} });
  const restoreSnapshot = async (snap) => {
    docText = snap.docTabs.DOC.text;
  };
  const store = env.__CONSORSOFFICE_COPILOT_REVISIONS__.createRevisionStore({
    captureSnapshot,
    restoreSnapshot,
    commitDeferredUndoSnapshot: (snap, meta) => {
      epoch += 1;
      committedUndo.push({ snap, meta });
    },
    getHistoryMutationEpoch: () => epoch,
    getActiveModule: () => "DOC",
  });

  return {
    store,
    getDocText: () => docText,
    setDocText: (t) => { docText = t; },
    bumpEpoch: () => { epoch += 1; return epoch; },
    committedUndo,
    captureSnapshot,
  };
}

test("append-only revisions separate human/AI actors and clone past snapshot on one-click AI revert", async () => {
  const fx = createStoreFixture();

  // AI edit 1 (no subsequent manual edits)
  const beforeAi = fx.captureSnapshot();
  fx.setDocText("AI가 작성한 초안");
  const aiEpoch = fx.bumpEpoch();
  const rev1 = fx.store.recordAiEdit({
    module: "DOC",
    turnId: "turn-1",
    locations: [
      { module: "DOC", label: "문단 1", paragraphIndex: 0 },
      { module: "DOC", label: "문단 2", paragraphIndex: 1 },
    ],
    beforeSnapshot: beforeAi,
    afterSnapshot: fx.captureSnapshot(),
    epochAfter: aiEpoch,
  });

  assert.equal(rev1.actor, "ai");
  assert.equal(rev1.seq, 1);
  assert.equal(fx.store.changedCount(), 2);

  // Immediate one-click revert (no subsequent manual edits)
  const res = await fx.store.revertAiRevision(rev1.id);
  assert.equal(res.ok, true);
  assert.equal(res.revertedRevisionId, rev1.id);
  assert.equal(fx.getDocText(), "초기 문서");

  // Append-only invariant: original AI revision stays intact, new revert clone appended as #2.
  const list = fx.store.list();
  assert.equal(list.length, 2);
  assert.equal(list[0].id, "rev-1");
  assert.equal(list[0].actor, "ai");
  assert.equal(list[0].revertedById, "rev-2");
  assert.equal(list[1].id, "rev-2");
  assert.equal(list[1].kind, "revert");
  assert.equal(list[1].clonedFromRevisionId, "rev-1");
  assert.equal(fx.committedUndo.at(-1)?.meta?.actor, "revert");

  // Mutating document afterwards cannot corrupt stored snapshot of rev-1; restoring rev-1 brings AI draft back!
  fx.setDocText("다른 임시 텍스트");
  const restoredAi = await fx.store.restoreRevision(rev1.id);
  assert.equal(restoredAi.ok, true);
  assert.equal(fx.getDocText(), "AI가 작성한 초안");
  assert.equal(fx.store.list().length, 3);
});

test("reverting an AI edit followed by manual edits requires confirmation and preserves full append-only log", async () => {
  const fx = createStoreFixture();

  const beforeAi = fx.captureSnapshot();
  fx.setDocText("AI 편집본");
  const aiEpoch = fx.bumpEpoch();
  const aiRev = fx.store.recordAiEdit({
    module: "DOC",
    turnId: "turn-1",
    locations: [{ module: "DOC", label: "문단 1", paragraphIndex: 0 }],
    beforeSnapshot: beforeAi,
    afterSnapshot: fx.captureSnapshot(),
    epochAfter: aiEpoch,
  });

  // Subsequent human edit
  const beforeHuman = fx.captureSnapshot();
  fx.setDocText("AI 편집본 + 사람이 덧붙인 문장");
  const humanEpoch = fx.bumpEpoch();
  const humanRev = fx.store.recordHumanEdit({
    module: "DOC",
    label: "문서 수동 편집",
    beforeSnapshot: beforeHuman,
    afterSnapshot: fx.captureSnapshot(),
    epochAfter: humanEpoch,
  });

  assert.equal(humanRev.actor, "human");
  assert.equal(fx.store.changedCount(), 2);

  // Without confirmation -> fail-closed, workspace untouched
  const blocked = await fx.store.revertAiRevision(aiRev.id);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.needsConfirmation, true);
  assert.equal(blocked.subsequentHumanCount, 1);
  assert.deepEqual(blocked.subsequentHumanIds, [humanRev.id]);
  assert.equal(fx.getDocText(), "AI 편집본 + 사람이 덧붙인 문장");
  assert.equal(fx.store.size(), 2);

  // With confirmation -> reverts to beforeAi and appends #3 without deleting #1 or #2
  const confirmed = await fx.store.revertAiRevision(aiRev.id, { includeSubsequentHuman: true });
  assert.equal(confirmed.ok, true);
  assert.equal(confirmed.includedHumanCount, 1);
  assert.equal(fx.getDocText(), "초기 문서");
  const list = fx.store.list();
  assert.equal(list.length, 3);
  assert.deepEqual(list.map((r) => [r.seq, r.actor, r.kind]), [
    [1, "ai", "edit"],
    [2, "human", "edit"],
    [3, "human", "revert"],
  ]);

  // Even the rolled-back human edit can be cloned & restored non-destructively!
  const bringBackHuman = await fx.store.restoreRevision(humanRev.id);
  assert.equal(bringBackHuman.ok, true);
  assert.equal(fx.getDocText(), "AI 편집본 + 사람이 덧붙인 문장");
  assert.equal(fx.store.size(), 4);
});

test("unrecorded manual epoch bump after AI edit also triggers confirmation and revision cap enforces MAX_REVISIONS", async () => {
  const fx = createStoreFixture();

  const beforeAi = fx.captureSnapshot();
  fx.setDocText("AI 초안");
  const aiEpoch = fx.bumpEpoch();
  const aiRev = fx.store.recordAiEdit({
    module: "DOC",
    beforeSnapshot: beforeAi,
    afterSnapshot: fx.captureSnapshot(),
    epochAfter: aiEpoch,
  });

  // Direct DOM/history epoch bump without explicit recordHumanEdit
  fx.bumpEpoch();
  const check = await fx.store.revertAiRevision(aiRev.id);
  assert.equal(check.ok, false);
  assert.equal(check.needsConfirmation, true);
  assert.equal(check.subsequentHumanCount, 1);

  // Cap check: 70 revisions stay bounded at MAX_REVISIONS (64) with monotonic seq
  for (let i = 0; i < 70; i += 1) {
    const snap = fx.captureSnapshot();
    const ep = fx.bumpEpoch();
    fx.store.recordHumanEdit({ module: "DOC", beforeSnapshot: snap, afterSnapshot: snap, epochAfter: ep });
  }
  assert.equal(fx.store.size(), fx.store.MAX_REVISIONS);
  assert.equal(fx.store.list().at(-1).seq, 71);
});

test("WebUI '바뀐 곳 N' drawer, manual-edit confirm flow, and MCP one-click registration dialog work end-to-end", async () => {
  const regCalls = [];
  let userRegistered = false;
  const copied = [];

  const harness = await createWorkspaceHarness({
    search: "?module=DOC&win=w-rev-mcp-pd528",
    matchMedia: REDUCED_MOTION,
    clipboard: { writeText: async (txt) => { copied.push(txt); } },
    shellCommands: {
      get_copilot_shared_state: () => ({
        activeProvider: "",
        activeModel: "",
        reasoningEffort: "medium",
        urlsByProvider: {},
        modelsByProvider: {},
        fastModelsByProvider: {},
        keysByProvider: {},
        keyUrlsByProvider: {},
        discoveredByProvider: {},
        version: 1,
      }),
      set_copilot_shared_state: () => ({ version: 2 }),
      get_mcp_registration_status: () => ({
        serverName: "consorsoffice",
        targets: [
          { id: "user_mcp_config", label: "사용자 표준 MCP 설정", registered: userRegistered, exists: userRegistered },
          { id: "app_mcp_profile", label: "로컬 앱 MCP 프로필", registered: false, exists: false },
        ],
      }),
      register_mcp_server: ({ request }) => {
        regCalls.push(request);
        assert.equal(Object.hasOwn(request, "path"), false, "WebView must never pass a filesystem path");
        if (request.targetId === "user_mcp_config") userRegistered = request.action === "register";
        return {
          serverName: "consorsoffice",
          targets: [
            { id: "user_mcp_config", label: "사용자 표준 MCP 설정", registered: userRegistered, exists: true },
            { id: "app_mcp_profile", label: "로컬 앱 MCP 프로필", registered: false, exists: false },
          ],
        };
      },
      report_menu_state: () => null,
    },
    tauriInvoke: async (_cmd, { payload }) => {
      const parsed = JSON.parse(payload || "{}");
      if (parsed.action === "copilot_run") {
        return {
          status: "ok",
          mode: "edit",
          reply: "문단을 추가했습니다.",
          updatedInPlace: true,
          locations: [{ module: "DOC", label: "문단 2", paragraphIndex: 1 }],
          operations: [{ op: "doc.append", blocks: ["AI가 추가한 문단입니다."] }],
        };
      }
      if (parsed.action === "copilot_list_models") {
        return { status: "ok", models: [{ id: "fixture-model", name: "Fixture Model" }] };
      }
      if (parsed.action === "copilot_mcp_info") {
        return {
          status: "ok",
          serverName: "consorsoffice",
          protocolVersion: "2025-03-26",
          command: "consorsoffice-app",
          args: ["--mcp"],
          toolCount: 7,
          tools: [
            { name: "inspect_document", description: "구조 조회" },
            { name: "read_doc_blocks", description: "문단 읽기" },
            { name: "read_sheet_range", description: "시트 범위 읽기" },
            { name: "find_sheet_cells", description: "셀 찾기" },
            { name: "search_pdf_pages", description: "PDF 검색" },
            { name: "read_base_records", description: "베이스 조회" },
            { name: "read_slides", description: "슬라이드 읽기" },
          ],
        };
      }
      return { status: "ok" };
    },
  });

  const { document, userClick } = harness;
  await flushAsyncTurns(12);

  // Open Copilot panel & pick local model
  userClick(document.getElementById("btn-copilot-toggle"));
  userClick(document.getElementById("btn-copilot-model"));
  const ollama = Array.from(document.getElementById("copilot-model-menu").querySelectorAll('button[role="menuitemradio"]'))
    .find((b) => b.dataset.quickKind === "ollama");
  userClick(ollama);
  await flushAsyncTurns(6);

  const revBar = document.getElementById("copilot-revisions-bar");
  assert.equal(revBar.hidden, true, "revisions bar starts hidden when no edits exist");

  // Run an AI edit turn
  const input = document.getElementById("copilot-input");
  input.value = "요약 문단을 추가해 주세요";
  input.dispatchEvent({ type: "input", target: input });
  userClick(document.getElementById("btn-copilot-send"));
  await flushAsyncTurns(20);

  assert.equal(revBar.hidden, false, "revisions bar appears after AI edit");
  assert.equal(document.getElementById("copilot-revisions-count").textContent, "바뀐 곳 1");
  assert.equal(document.getElementById("btn-copilot-revert-ai").hidden, false);
  const editor = document.getElementById("doc-editor");
  assert.match(editor.textContent, /AI가 추가한 문단입니다/);

  // Open revisions drawer and verify AI badge
  userClick(document.getElementById("btn-copilot-revisions"));
  const drawer = document.getElementById("copilot-revisions-drawer");
  assert.equal(drawer.hidden, false);
  assert.equal(drawer.querySelectorAll(".eo-copilot-rev-item").length, 1);
  assert.equal(drawer.querySelector(".eo-copilot-rev-item").dataset.actor, "ai");

  // Trigger a real subsequent human typing edit in the document editor
  typeIntoDocParagraph(document, "사람이 직접 수정한 문단");
  await flushAsyncTurns(10);

  assert.equal(document.getElementById("copilot-revisions-count").textContent, "바뀐 곳 2", "human edit increments changed count to 2");
  const listBeforeRevert = Array.from(drawer.querySelectorAll(".eo-copilot-rev-item"));
  assert.equal(listBeforeRevert.length, 2);
  assert.equal(listBeforeRevert[0].dataset.actor, "human");
  assert.equal(listBeforeRevert[1].dataset.actor, "ai");

  // Click quick AI revert -> confirmation banner MUST appear because manual edit followed AI edit
  userClick(document.getElementById("btn-copilot-revert-ai"));
  await flushAsyncTurns(8);
  const confirmBox = document.getElementById("copilot-revisions-confirm");
  assert.equal(confirmBox.hidden, false, "confirmation banner shown when manual edit followed AI edit");
  assert.match(document.getElementById("copilot-revisions-confirm-text").textContent, /수동 편집 1건/);

  // Cancel leaves document and revisions intact
  userClick(document.getElementById("btn-copilot-revisions-confirm-cancel"));
  assert.equal(confirmBox.hidden, true);
  assert.match(editor.textContent, /사람이 직접 수정한 문단/);
  assert.equal(drawer.querySelectorAll(".eo-copilot-rev-item").length, 2);

  // Confirm reverts AI + subsequent manual edits together by cloning pre-AI revision
  userClick(document.getElementById("btn-copilot-revert-ai"));
  await flushAsyncTurns(6);
  assert.equal(confirmBox.hidden, false);
  userClick(document.getElementById("btn-copilot-revisions-confirm-ok"));
  await flushAsyncTurns(10);

  assert.doesNotMatch(editor.textContent, /AI가 추가한 문단입니다/, "AI edit reverted cleanly");
  assert.doesNotMatch(editor.textContent, /사람이 직접 수정한 문단/, "confirmed revert rolled back subsequent manual edit too");
  const afterItems = Array.from(drawer.querySelectorAll(".eo-copilot-rev-item"));
  assert.equal(afterItems.length, 3, "append-only log preserved prior entries and appended revert clone");
  assert.equal(afterItems[0].dataset.kind, "revert");
  assert.equal(afterItems[1].dataset.actor, "human");
  assert.equal(afterItems[2].dataset.actor, "ai");
  assert.equal(afterItems[1].querySelector(".eo-copilot-rev-loc")?.textContent, "문단 1", "human revision lists derived changed place");
  assert.match(afterItems[2].querySelector(".eo-copilot-rev-loc")?.textContent ?? "", /^문단 \d+$/, "AI revision lists its changed place");

  // Non-destructive clone-on-revert: click "이 시점으로 복원" on the human edit to bring it back!
  const restoreHumanBtn = afterItems[1].querySelector('button[data-rev-action="restore"]');
  assert.ok(restoreHumanBtn, "human revision exposes non-destructive restore button");
  userClick(restoreHumanBtn);
  await flushAsyncTurns(10);
  assert.match(editor.textContent, /사람이 직접 수정한 문단/, "cloning past human revision restores it cleanly");
  assert.equal(drawer.querySelectorAll(".eo-copilot-rev-item").length, 4, "restore appended revision #4");

  // Open MCP registration dialog from More menu
  userClick(document.getElementById("btn-copilot-more"));
  userClick(document.getElementById("btn-copilot-mcp"));
  await flushAsyncTurns(10);

  const mcpDlg = document.getElementById("copilot-mcp-dialog");
  assert.equal(mcpDlg.open, true);
  assert.match(document.getElementById("copilot-mcp-summary").textContent, /도구 7개/);
  assert.match(document.getElementById("copilot-mcp-tools").textContent, /read_doc_blocks/);
  const cfgJson = JSON.parse(document.getElementById("copilot-mcp-config").value);
  assert.deepEqual(cfgJson.mcpServers.consorsoffice.args, ["--mcp"]);

  // One-click register in desktop shell
  const regBtn = document.getElementById("btn-copilot-mcp-register");
  assert.equal(regBtn.textContent, "원클릭 등록");
  userClick(regBtn);
  await flushAsyncTurns(10);
  assert.deepEqual(regCalls[0], { targetId: "user_mcp_config", action: "register" });
  assert.equal(regBtn.textContent, "등록 해제");

  // One-click unregister
  userClick(regBtn);
  await flushAsyncTurns(10);
  assert.deepEqual(regCalls[1], { targetId: "user_mcp_config", action: "unregister" });
  assert.equal(regBtn.textContent, "원클릭 등록");

  // Copy config JSON button
  userClick(document.getElementById("btn-copilot-mcp-copy"));
  await flushAsyncTurns(4);
  assert.equal(copied.length, 1);
  assert.match(copied[0], /"consorsoffice"/);
});

test("retracted sheet delta edits, consecutive sheet deltas, older AI revert, external undo sync, and protection guard", async () => {
  const env = {};
  loadUiModule(REV_FILE, env);
  let sheetVal = "초기셀";
  let epoch = 1;
  let protectedMode = false;

  const captureSnapshot = () => ({ activeModule: "SHEET", sheets: { Sheet1: { A1: { value: sheetVal } } } });
  const restoreSnapshot = async (snap) => {
    sheetVal = snap.sheets.Sheet1.A1.value;
  };
  const store = env.__CONSORSOFFICE_COPILOT_REVISIONS__.createRevisionStore({
    captureSnapshot,
    restoreSnapshot,
    canRestoreSnapshot: () => (protectedMode ? { ok: false, reason: "보호된 시트" } : { ok: true }),
    commitDeferredUndoSnapshot: () => { epoch += 1; },
    getHistoryMutationEpoch: () => epoch,
    getActiveModule: () => "SHEET",
  });

  // 1. AI edit #1 + cancelled (Esc-retracted) sheet delta edit must NOT block immediate AI revert
  const beforeAi1 = captureSnapshot();
  sheetVal = "AI1";
  const ai1 = store.recordAiEdit({
    module: "SHEET",
    turnId: "t-1",
    beforeSnapshot: beforeAi1,
    afterSnapshot: captureSnapshot(),
    epochAfter: (epoch += 1),
  });
  const cancelledDelta = { kind: "delta", sheets: [{ name: "Sheet1" }] };
  store.recordHumanEdit({ module: "SHEET", record: cancelledDelta, epochAfter: (epoch += 1) });
  assert.equal(store.size(), 2);
  assert.equal(store.retractHumanEdit(cancelledDelta, (epoch += 1)), true);
  assert.equal(store.size(), 1, "retracted edit removed cleanly");
  const inspectAfterRetract = store.inspectRevertAi(ai1.id);
  assert.equal(inspectAfterRetract.ok, true);
  assert.equal(inspectAfterRetract.hasSubsequentHumanEdits, false, "retraction epoch bump must not trigger false manual-edit warning");

  // 2. AI edit #2 on top of AI edit #1; reverting older AI #1 MUST also mark AI #2 reverted
  const beforeAi2 = captureSnapshot();
  sheetVal = "AI2";
  const ai2 = store.recordAiEdit({
    module: "SHEET",
    turnId: "t-2",
    beforeSnapshot: beforeAi2,
    afterSnapshot: captureSnapshot(),
    epochAfter: (epoch += 1),
  });
  const revOlder = await store.revertAiRevision(ai1.id);
  assert.equal(revOlder.ok, true);
  assert.equal(sheetVal, "초기셀");
  assert.equal(store.latestRevertibleAiRevision(), null, "superseded AI #2 must not stay revertible and re-apply AI #1");
  const listAfterOlder = store.list();
  assert.equal(listAfterOlder[0].revertedById, revOlder.revision.id);
  assert.equal(listAfterOlder[1].revertedById, revOlder.revision.id);
  // Double-reverting already-reverted AI edit fails closed
  const doubleRev = await store.revertAiRevision(ai1.id);
  assert.equal(doubleRev.ok, false);

  // 3. Consecutive sheet delta human edits capture afterSnapshot on earlier edits for non-destructive restore
  sheetVal = "수동1";
  const delta1 = { kind: "delta", sheets: [{ name: "Sheet1" }] };
  const h1 = store.recordHumanEdit({ module: "SHEET", record: delta1, epochAfter: (epoch += 1) });
  sheetVal = "수동2";
  const delta2 = { kind: "delta", sheets: [{ name: "Sheet1" }] };
  store.recordHumanEdit({ module: "SHEET", record: delta2, epochAfter: (epoch += 1) });
  const h1View = store.list().find((r) => r.id === h1.id);
  assert.equal(h1View.hasAfterSnapshot, true, "earlier sheet delta edit gets afterSnapshot backfilled");

  // 4. Protection guard blocks restore fail-closed without mutating state or appending a revision
  protectedMode = true;
  const sizeBeforeGuard = store.size();
  const blockedRestore = await store.restoreRevision(h1.id);
  assert.equal(blockedRestore.ok, false);
  assert.equal(sheetVal, "수동2");
  assert.equal(store.size(), sizeBeforeGuard);
  protectedMode = false;

  const restoredH1 = await store.restoreRevision(h1.id);
  assert.equal(restoredH1.ok, true);
  assert.equal(sheetVal, "수동1");

  // 5. External AI turn undo (reply-card undoLastTurn) stays synced with append-only revisions
  const beforeAi3 = captureSnapshot();
  sheetVal = "AI3";
  const ai3 = store.recordAiEdit({
    module: "SHEET",
    turnId: "t-3",
    beforeSnapshot: beforeAi3,
    afterSnapshot: captureSnapshot(),
    epochAfter: (epoch += 1),
  });
  assert.equal(store.latestRevertibleAiRevision()?.id, ai3.id);
  const extRev = store.recordExternalAiRevert({
    turnId: "t-3",
    beforeSnapshot: captureSnapshot(),
    afterSnapshot: beforeAi3,
    epochAfter: (epoch += 1),
  });
  assert.ok(extRev);
  assert.equal(extRev.kind, "revert");
  assert.equal(store.latestRevertibleAiRevision(), null);
});

test("restoring a protected document from another module passes the document tab store to the undo guard", async () => {
  const env = {};
  loadUiModule(REV_FILE, env);
  let epoch = 1;
  const docTabStore = { DOC: { layoutStyle: { eoWordMeta: "protected-meta" } }, HWP: null };
  const seen = [];
  env.__CONSORSOFFICE_DOC_REVIEW_PANE__ = {
    isUndoBlocked(document, target, passedStore) {
      seen.push(passedStore);
      return passedStore === docTabStore && Boolean(document) && target?.activeModule === "SLIDE";
    },
  };
  const snap = { activeModule: "SLIDE", docTabs: { DOC: { text: "보호 문서" }, HWP: null }, sheets: {}, slides: [] };
  const store = env.__CONSORSOFFICE_COPILOT_REVISIONS__.createRevisionStore({
    document: { getElementById: () => null },
    docTabStore,
    captureSnapshot: () => structuredClone(snap),
    restoreSnapshot: async () => {},
    commitDeferredUndoSnapshot: () => { epoch += 1; },
    getHistoryMutationEpoch: () => epoch,
    getActiveModule: () => "SLIDE",
  });
  const rev = store.recordHumanEdit({ module: "DOC", beforeSnapshot: snap, afterSnapshot: snap, epochAfter: (epoch += 1) });
  const res = await store.restoreRevision(rev.id);
  assert.equal(res.ok, false);
  assert.equal(res.reason, "편집 제한이 적용된 문서입니다");
  assert.equal(seen.at(-1), docTabStore, "the active document tab's protection is read with the tab store");
});

test("reverting an AI edit via revision bar invalidates Pages loss cache and refreshes #copilot-pages-row", async () => {
  const harness = await createWorkspaceHarness({
    search: "?module=DOC&win=w-rev-pages-loss",
    matchMedia: REDUCED_MOTION,
    testIpc: async (command, payload) => {
      if (command === "run_smart_assistant") {
        const parsed = JSON.parse(payload);
        if (parsed.action === "copilot_run") {
          return {
            status: "ok",
            mode: "edit",
            reply: "문단 테두리를 제거하고 평문으로 바꿨습니다.",
            operations: [{ op: "doc.replace_paragraphs", startIndex: 0, endIndex: 0, blocks: ["정리된 평문입니다."] }],
            locations: [{ module: "DOC", label: "문단 1", paragraphIndex: 0 }],
          };
        }
      }
      const cat = harness.sandbox.__CONSORSOFFICE_RIBBON_CATALOG__;
      const offline = harness.sandbox.__CONSORSOFFICE_CREATE_OFFLINE_RPC__({
        getActiveModule: () => harness.document.getElementById("app")?.dataset?.module || "DOC",
        ribbonCategoryTools: cat.RIBBON_CATEGORY_TOOLS,
        ribbonStyleLabels: cat.RIBBON_STYLE_LABELS,
        contextualToolBadges: cat.CONTEXTUAL_TOOL_BADGES,
        moduleSpecs: cat.MODULE_SPECS,
        localRibbonState: cat.createDefaultRibbonState(),
      });
      return offline[command](payload);
    },
  });
  const { document, userClick } = harness;
  await flushAsyncTurns(12);

  const editor = document.getElementById("doc-editor");
  editor.dataset.eoDocFlavor = "pages";
  harness.host.__CONSORSOFFICE_PAGES_UI__?.sync?.("DOC");
  editor.replaceChildren();
  const p = document.createElement("p");
  p.dataset.eoBorder = JSON.stringify({ box: true });
  p.textContent = "초안 문장입니다.";
  editor.appendChild(p);
  document.dispatchEvent({ type: "eo-doc-mutated", target: editor });

  userClick(document.getElementById("btn-copilot-toggle"));
  userClick(document.getElementById("btn-copilot-model"));
  const ollama = Array.from(document.getElementById("copilot-model-menu").querySelectorAll('button[role="menuitemradio"]'))
    .find((b) => b.dataset.quickKind === "ollama");
  userClick(ollama);
  await flushAsyncTurns(6);

  const pagesRow = document.getElementById("copilot-pages-row");
  const pagesLoss = document.getElementById("copilot-pages-loss");
  assert.equal(pagesRow.hidden, false);
  assert.match(pagesLoss.textContent, /저장 제외 1종: 문단 테두리·음영/);

  // Apply an AI edit that removes the bordered paragraph.
  const input = document.getElementById("copilot-input");
  const sendBtn = document.getElementById("btn-copilot-send");
  input.value = "테두리를 제거해 주세요";
  input.dispatchEvent({ type: "input", target: input, bubbles: true });
  userClick(sendBtn);
  await flushAsyncTurns(20);
  const acceptBtn = document.querySelector('#copilot-thread [data-copilot-action="accept"]');
  assert.ok(acceptBtn, "accept button present");
  userClick(acceptBtn);
  await flushAsyncTurns(20);
  assert.doesNotMatch(pagesLoss.textContent, /문단 테두리·음영/, "loss cleared after AI edit");

  // Revert via the revision bar ("AI 편집 되돌리기") -> Pages loss cache must invalidate immediately.
  const revertBtn = document.getElementById("btn-copilot-revert-ai");
  assert.ok(revertBtn && !revertBtn.hidden, "revision bar AI revert button visible");
  userClick(revertBtn);
  await flushAsyncTurns(20);
  assert.match(
    pagesLoss.textContent,
    /저장 제외 1종: 문단 테두리·음영/,
    "Pages loss badge must immediately refresh after revision-bar revert restores loss element",
  );
  assert.equal(revertBtn.hidden, true, "AI revert button hides after latest AI edit is reverted");
  userClick(document.getElementById("btn-copilot-revisions"));
  const items = Array.from(document.querySelectorAll("#copilot-revisions-drawer .eo-copilot-rev-item"));
  assert.equal(items.length, 2, "append-only drawer records AI edit and revert clone");
  assert.equal(items[0].dataset.kind, "revert");
});
