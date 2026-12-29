import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";

const UI = (name) => fileURLToPath(new URL(`../crates/consorsoffice-app/ui/${name}`, import.meta.url));

test("R2-P1-8: copilot-plan-mode separates read-only plan (zero writes) from checkpointed act execution and lists recipes", async () => {
  const env = {};
  loadUiModule(UI("copilot-plan-mode.js"), env);
  const planApi = env.__CONSORSOFFICE_COPILOT_PLAN_MODE__;
  assert.ok(planApi, "copilot-plan-mode.js loaded");

  const ipcSeen = [];
  const ctrl = planApi.createPlanModeController({
    invokeIpc: async (_cmd, payload) => {
      const parsed = JSON.parse(payload);
      ipcSeen.push(parsed);
      if (parsed.action === "copilot_recipes_list") {
        return {
          status: "ok",
          recipes: [{ id: "official-brief", name: "공문 기안 검토", maxTurns: 3, readOnly: true }],
        };
      }
      return { status: "ok" };
    },
  });

  // Plan mode is strictly read-only
  ctrl.setMode("plan");
  assert.equal(ctrl.getMode(), "plan");
  assert.equal(ctrl.isReadOnly(), true);
  const guarded = ctrl.enforceModeOnResponse({
    reply: "1. 개요 확인\n2. 표 수정",
    operations: [{ kind: "doc.append", blocks: [{ text: "몰래 쓰기" }] }],
  });
  assert.deepEqual(guarded.operations, [], "plan mode strips all write operations (zero writes)");
  assert.equal(guarded.blockedWrites, 1);

  // Editable step plan
  const plan = ctrl.setPlan({
    title: "분기 보고서 정비",
    steps: [
      { id: "s1", title: "개요 확인", target: "문단 1~3" },
      { id: "s2", title: "표 수치 갱신", target: "표 1" },
      { id: "s3", title: "요약 작성", target: "문단 끝" },
    ],
  });
  assert.equal(plan.steps.length, 3);
  ctrl.updateStep("s2", { title: "표 2분기 수치 갱신" });
  assert.equal(ctrl.getPlan().steps[1].title, "표 2분기 수치 갱신");
  ctrl.reorderStep(2, 1);
  assert.equal(ctrl.getPlan().steps[1].id, "s3");
  ctrl.removeStep("s3");
  assert.equal(ctrl.getPlan().steps.length, 2);

  // Act mode executes steps with per-step checkpoint & rollback on failure
  ctrl.setMode("act");
  assert.equal(ctrl.isReadOnly(), false);
  const checkpoints = [];
  const rolledBack = [];
  const execFail = await ctrl.executePlan({
    createCheckpoint: async (step, idx) => {
      const id = `cp-${idx}-${step.id}`;
      checkpoints.push(id);
      return id;
    },
    executeStep: async (step) => {
      if (step.id === "s2") throw new Error("셀 보호 오류");
      return { ok: true };
    },
    rollbackToCheckpoint: async (cpId) => {
      rolledBack.push(cpId);
    },
  });
  assert.equal(execFail.ok, false);
  assert.deepEqual(checkpoints, ["cp-0-s1", "cp-1-s2"]);
  assert.deepEqual(rolledBack, ["cp-1-s2"], "failed step rolls back to its checkpoint");

  // Recipes list via copilot_recipes_list IPC
  const recipes = await ctrl.listRecipes();
  assert.ok(ipcSeen.some((r) => r.action === "copilot_recipes_list"));
  assert.equal(recipes[0].id, "official-brief");
});

test("R2-P1-8: copilot-mentions supports multi-format workspace index/search with provenance citations and offline fallback", async () => {
  const env = {};
  loadUiModule(UI("sheet-refs.js"), env);
  loadUiModule(UI("copilot-text.js"), env);
  loadUiModule(UI("copilot-mentions.js"), env);
  const mentionsApi = env.__CONSORSOFFICE_COPILOT_MENTIONS__;

  assert.equal(typeof mentionsApi.indexWorkspaceFiles, "function");
  assert.equal(typeof mentionsApi.searchWorkspace, "function");

  // Supports multi-format office files (.pdf/.hwp/.hwpx/.docx/.xlsx/.pptx)
  const ipcSeen = [];
  const mockIpc = async (_cmd, payload) => {
    const parsed = JSON.parse(payload);
    ipcSeen.push(parsed);
    if (parsed.action === "copilot_workspace_index") {
      return { status: "ok", indexedCount: parsed.files.length };
    }
    if (parsed.action === "copilot_workspace_search") {
      return {
        status: "ok",
        hits: [
          { file: "budget.xlsx", coord: "B12", snippet: "영업이익 450억", citation: "budget.xlsx!B12", score: 0.94 },
          { file: "plan.hwpx", page: 3, snippet: "추진 일정 요약", citation: "plan.hwpx#p3", score: 0.87 },
        ],
      };
    }
    return { status: "ok" };
  };

  const idxRes = await mentionsApi.indexWorkspaceFiles(mockIpc, [
    { name: "budget.xlsx", content: "영업이익 450억" },
    { name: "plan.hwpx", content: "추진 일정 요약" },
    { name: "deck.pptx", content: "발표 개요" },
    { name: "spec.pdf", content: "계약 조건" },
    { name: "bad.exe", content: "MZ" },
  ]);
  assert.equal(idxRes.ok, true);
  assert.equal(idxRes.indexedCount, 4, "disallowed .exe filtered out, 4 office formats indexed");
  assert.ok(ipcSeen.some((r) => r.action === "copilot_workspace_index"));

  const searchRes = await mentionsApi.searchWorkspace(mockIpc, "영업이익", { limit: 5 });
  assert.equal(searchRes.ok, true);
  assert.equal(searchRes.hits.length, 2);
  assert.equal(searchRes.hits[0].citation, "budget.xlsx!B12");
  assert.equal(searchRes.hits[0].untrusted, true, "external workspace hits marked untrusted");

  // Offline fallback when IPC unavailable
  const offlineRes = await mentionsApi.searchWorkspace(null, "영업이익", {
    localDocs: [
      { file: "budget.xlsx", coord: "B12", text: "2026년 영업이익 450억원" },
      { file: "other.docx", page: 1, text: "회의 참석자 목록" },
    ],
  });
  assert.equal(offlineRes.ok, true);
  assert.equal(offlineRes.offline, true);
  assert.equal(offlineRes.hits.length, 1);
  assert.equal(offlineRes.hits[0].citation, "budget.xlsx!B12");
});

test("R2-P1-8: copilot-threads editAndBranch invokes rollbackBranchTail so applied document edits roll back cleanly", async () => {
  const env = {};
  loadUiModule(UI("copilot-text.js"), env);
  loadUiModule(UI("copilot-threads.js"), env);
  const threadsApi = env.__CONSORSOFFICE_COPILOT_THREADS__;

  const undoneIds = [];
  const ranPrompts = [];
  const messages = [
    { id: "t1-u", role: "user", text: "원래 질문" },
    {
      id: "t1",
      role: "assistant",
      reply: "적용됨",
      applied: true,
      undone: false,
      change: { state: "applied" },
      request: { prompt: "원래 질문", mod: "DOC" },
    },
  ];

  const ctrl = threadsApi.createCopilotThreadController({
    byId: () => null,
    messages,
    getActiveModule: () => "DOC",
    isModuleSupported: () => true,
    isBusy: () => false,
    getUsageSnapshot: () => null,
    getContextWindow: () => 128000,
    stopAllRuns: () => {},
    resetThreadDom: () => {},
    setRegenerating: () => {},
    onAbortRegenUi: () => {},
    snapshotTarget: () => "snap",
    clearPreview: () => {},
    undoLastTurn: async (id) => {
      undoneIds.push(id);
      return true;
    },
    settleChange: (ch) => { if (ch) ch.state = "settled"; },
    resetAnchorAndUsage: () => {},
    recordTurnUsage: () => {},
    notifyAndRender: () => {},
    onRestored: () => {},
    dismissPreview: () => {},
    ensureModelConfigured: () => true,
    runPrompt: (p) => { ranPrompts.push(p); },
    runRequest: async (req) => { ranPrompts.push(req.prompt); },
  });

  await ctrl.editAndBranch(messages[0], "수정한 분기 질문");
  assert.deepEqual(undoneIds, ["t1"], "editAndBranch must call rollbackBranchTail -> undoLastTurn on applied tail");
  assert.deepEqual(ranPrompts, ["수정한 분기 질문"]);
  assert.equal(messages.length, 0, "messages spliced cleanly before re-running branched prompt");
});

test("R2-P1-8: #copilot-model-dialog exposes thread JSON export/import (1 MiB cap) and custom skills UI without altering #copilot-more-menu", async () => {
  const copied = [];
  const h = await createWorkspaceHarness({
    search: "?module=DOC&win=w-r2-ui-dialog",
    clipboard: { writeText: async (text) => { copied.push(text); } },
  });
  const { document, userClick } = h;
  await flushAsyncTurns(10);

  // Verify #copilot-more-menu exact 5 buttons NEVER changed
  const moreBtns = Array.from(document.querySelectorAll("#copilot-more-menu button")).map((b) => b.textContent.trim());
  assert.deepEqual(moreBtns, ["새 대화", "텍스트 예측", "다음 질문 예측", "외부 AI 앱 연동 (MCP)", "모델 설정"]);

  // Open #copilot-model-dialog
  userClick(document.getElementById("btn-copilot-toggle"));
  userClick(document.getElementById("btn-copilot-more"));
  userClick(document.getElementById("btn-copilot-settings"));
  await flushAsyncTurns(8);

  const exportBtn = document.getElementById("btn-copilot-threads-export");
  const importBtn = document.getElementById("btn-copilot-threads-import");
  const skillName = document.getElementById("copilot-skill-name");
  const skillTriggers = document.getElementById("copilot-skill-triggers");
  const skillPrompt = document.getElementById("copilot-skill-prompt");
  const skillSaveBtn = document.getElementById("btn-copilot-skill-save");
  assert.ok(exportBtn && importBtn, "thread export/import buttons exist in #copilot-model-dialog");
  assert.ok(skillName && skillTriggers && skillPrompt && skillSaveBtn, "custom skill controls exist in #copilot-model-dialog");

  // Save a custom skill via UI
  skillName.value = "보도자료";
  skillTriggers.value = "보도자료, 프레스";
  skillPrompt.value = "역피라미드 문체로 작성한다.";
  userClick(skillSaveBtn);
  await flushAsyncTurns(6);
  const skillStatus = document.getElementById("copilot-skill-status");
  assert.match(skillStatus?.textContent || "", /저장|1개/);

  // Export thread JSON copies valid JSON to clipboard
  userClick(exportBtn);
  await flushAsyncTurns(6);
  assert.equal(copied.length, 1);
  const exported = JSON.parse(copied[0]);
  assert.equal(exported.version, 1);
  assert.ok(Array.isArray(exported.threads));

  // Verify zero <p> inside #eo-copilot-shell and #copilot-model-dialog
  assert.equal(document.getElementById("eo-copilot-shell").querySelectorAll("p").length, 0);
  assert.equal(document.getElementById("copilot-model-dialog").querySelectorAll("p").length, 0);
});
