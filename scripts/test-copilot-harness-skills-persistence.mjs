import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";

const UI = (name) => fileURLToPath(new URL(`../crates/consorsoffice-app/ui/${name}`, import.meta.url));

test("P2-1: MCP client caches tools across turns (refresh: false) and enforces per-tool approval tier (allow/ask/deny)", async () => {
  let statusCalls = 0;
  const ipcCalls = [];
  const env = {
    __CONSORSOFFICE_DESKTOP_BRIDGE__: {
      isAvailable: () => true,
      mcpClient: {
        status: async () => {
          statusCalls += 1;
          return {
            status: "ok",
            servers: [{ id: "0123456789ab", label: "notes", connected: true, toolCount: 1 }],
            tools: [{
              name: "mcp__0123456789ab__search",
              serverId: "0123456789ab",
              toolName: "search",
              description: "검색",
              approvalTier: "ask",
              inputSchema: { type: "object", properties: {} },
            }],
          };
        },
        call: async () => ({ text: "결과", isError: false }),
      },
    },
  };
  loadUiModule(UI("copilot-mcp-ui.js"), env);
  const api = env.__CONSORSOFFICE_COPILOT_MCP_UI__;
  const client = api.createCopilotMcpClient({
    invokeIpc: async (cmd, payload) => {
      const parsed = JSON.parse(payload);
      ipcCalls.push({ cmd, parsed });
      if (parsed.action === "copilot_mcp_approval_set") {
        return { status: "ok", serverId: parsed.serverId, toolName: parsed.toolName, tier: parsed.tier };
      }
      return { status: "error" };
    },
  });

  // First call loads tools; second call with { refresh: false } uses cache without re-spawning servers!
  const t1 = await client.requestTools({ refresh: false });
  const t2 = await client.requestTools({ refresh: false });
  assert.equal(t1.length, 1);
  assert.equal(t2.length, 1);
  assert.equal(statusCalls, 1, "MCP tools cached across prompt turns");

  // Explicit refresh: true re-queries server
  await client.requestTools({ refresh: true });
  assert.equal(statusCalls, 2, "explicit refresh re-fetches MCP tools");

  // Default approval tier is ask; setApprovalTier calls copilot_mcp_approval_set IPC
  assert.equal(client.getApprovalTier("mcp__0123456789ab__search"), "ask");
  const setRes = await client.setApprovalTier("0123456789ab", "search", "deny");
  assert.equal(setRes.tier, "deny");
  assert.equal(ipcCalls.some((c) => c.parsed.action === "copilot_mcp_approval_set" && c.parsed.tier === "deny"), true);
  await assert.rejects(() => client.callTool("mcp__0123456789ab__search", {}), /차단/);
});

test("P2-3: copilot-skills.js injects keyword-triggered Korean office skills ONLY when module/keywords match (zero bloat otherwise)", () => {
  const storageMap = new Map();
  const env = {
    localStorage: {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(k, String(v)),
    },
  };
  loadUiModule(UI("copilot-text.js"), env);
  loadUiModule(UI("copilot-skills.js"), env);

  const skillsApi = env.__CONSORSOFFICE_COPILOT_SKILLS__;
  assert.ok(skillsApi, "copilot-skills.js loaded");

  // Unrelated prompt yields ZERO matched skills & empty prompt string
  const unrelated = skillsApi.resolveSkillsPrompt({ module: "DOC", prompt: "오늘 날씨 알려줘" });
  assert.equal(unrelated.matched.length, 0);
  assert.equal(unrelated.prompt, "", "zero token bloat on unrelated prompts");

  // Official Korean document drafting triggers 공문서 기안 skill on DOC/HWP
  const official = skillsApi.resolveSkillsPrompt({ module: "DOC", prompt: "시행문 공문서 기안 작성해 줘" });
  assert.ok(official.matched.some((s) => s.id === "official-doc"));
  assert.ok(official.prompt.length > 0);

  // Financial table triggers 결산표/집계표 skill ONLY on SHEET (not DOC)
  const finSheet = skillsApi.resolveSkillsPrompt({ module: "SHEET", prompt: "분기 결산표 집계표 만들어 줘" });
  assert.ok(finSheet.matched.some((s) => s.id === "financial-summary"));
  const finDoc = skillsApi.resolveSkillsPrompt({ module: "DOC", prompt: "분기 결산표 집계표" });
  assert.equal(finDoc.matched.some((s) => s.id === "financial-summary"), false);

  // HWP multi-page table skill triggers on HWP
  const hwpTbl = skillsApi.resolveSkillsPrompt({ module: "HWP", prompt: "다중 페이지 표 제목 행 반복 설정" });
  assert.ok(hwpTbl.matched.some((s) => s.id === "hwp-multipage-table"));

  // Custom skill persistence via store (bounded, zero secrets)
  const store = skillsApi.createCopilotSkillsStore();
  store.saveCustomSkills([{ id: "custom-press", name: "보도자료", modules: ["DOC"], triggers: ["보도자료"], prompt: "보도자료 역피라미드 구성 유지" }]);
  const customMatch = store.resolveForTurn({ module: "DOC", prompt: "신제품 보도자료 초안" });
  assert.ok(customMatch.matched.some((s) => s.id === "custom-press"));
  assert.ok(customMatch.prompt.includes("역피라미드"));
});

test("P2-3: copilot-threads.js persists bounded resumable pendingReview and supports secret-free JSON export/import", () => {
  const storageMap = new Map();
  const env = {
    localStorage: {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(k, String(v)),
    },
  };
  loadUiModule(UI("copilot-text.js"), env);
  loadUiModule(UI("copilot-threads.js"), env);

  const threadsApi = env.__CONSORSOFFICE_COPILOT_THREADS__;
  const store = threadsApi.createCopilotThreadStore();

  const saved = store.saveThread({
    id: "th-resume-1",
    module: "SHEET",
    messages: [
      { id: "u1", role: "user", text: "매출 수정", at: 1000 },
      {
        id: "a1",
        role: "assistant",
        reply: "수정안을 준비했습니다.",
        at: 1001,
        change: {
          state: "pending",
          phase: "STAGED_REVIEW",
          mod: "SHEET",
          sheet: "Sheet1",
          aiBaseRev: 7,
          fingerprint: "fp-7",
          operations: [{ kind: "sheet.write", sheet: "Sheet1", cells: [{ coord: "A1", raw: "100" }] }],
        },
      },
    ],
  });

  assert.ok(saved);
  const reloaded = store.get("th-resume-1");
  assert.ok(reloaded.messages[1].pendingReview, "resumable pendingReview persisted");
  assert.equal(reloaded.messages[1].pendingReview.aiBaseRev, 7);
  assert.equal(reloaded.messages[1].pendingReview.state, "pending");

  // Restore helper transitions to CONFLICT_REVIEW if document revision changed
  assert.equal(typeof threadsApi.restorePendingReview, "function");
  const sameRev = threadsApi.restorePendingReview(reloaded.messages[1].pendingReview, 7);
  assert.equal(sameRev.phase, "STAGED_REVIEW");
  const changedRev = threadsApi.restorePendingReview(reloaded.messages[1].pendingReview, 8);
  assert.equal(changedRev.phase, "CONFLICT_REVIEW");

  // Export & Import JSON (fail-closed on secrets and oversized payloads)
  assert.equal(typeof store.exportJson, "function");
  assert.equal(typeof store.importJson, "function");
  const exported = store.exportJson();
  assert.equal(exported.includes("apiKey"), false);

  // Import into a fresh store (defense-in-depth strips untrusted pendingReview from external JSON)
  storageMap.clear();
  const imported = store.importJson(exported);
  assert.equal(imported.importedCount, 1);
  assert.equal(store.get("th-resume-1")?.messages[1]?.reply, "수정안을 준비했습니다.");
  assert.equal(store.get("th-resume-1")?.messages[1]?.pendingReview, undefined);

  // Secret-bearing thread rejected cleanly on import
  const tainted = JSON.stringify({ version: 1, threads: [{ id: "bad", apiKey: "sk-secret", messages: [{ role: "user", text: "hi" }] }] });
  const taintedRes = store.importJson(tainted);
  assert.equal(taintedRes.importedCount, 0);
});

test("P2-3: newly added ops execute cleanly across SLIDE, SHEET, DOC, BASE, and BOARD", async () => {
  const env = {};
  for (const name of [
    "sheet-refs.js",
    "sheet-names.js",
    "sheet-layout-objects.js",
    "sheet-layout.js",
    "base-model.js",
    "board-router.js",
    "copilot-text.js",
    "copilot-diff.js",
    "copilot-doc-html.js",
    "copilot-edit-mode.js",
    "copilot-sheet-ops.js",
    "copilot-slide-read.js",
    "copilot-ext-ops.js",
    "copilot-tool-registry.js",
    "copilot-preview.js",
    "copilot-perform-slide.js",
    "copilot-perform-sheet.js",
    "copilot-perform-ext.js",
    "copilot-perform-hwp.js",
    "copilot-perform-cite.js",
    "copilot-perform.js",
    "copilot-typing.js",
    "copilot-cursor.js",
    "copilot-real.js",
    "copilot-real-doc.js",
    "copilot-real-ext.js",
    "copilot-real-sheet.js",
    "copilot-real-slide.js",
    "copilot-real-turn.js",
    "copilot-actions.js",
  ]) {
    loadUiModule(UI(name), env);
  }

  // Tool registry exposes all 10 new/enabled ops
  const reg = env.__CONSORSOFFICE_COPILOT_TOOL_REGISTRY__.createDefaultToolRegistry();
  for (const opName of [
    "slide.delete", "slide.reorder", "slide.update_element",
    "sheet.add_sheet", "sheet.delete_sheet", "sheet.rename_sheet",
    "doc.format_span", "doc.format_paragraph",
    "base.delete_records", "board.update_node", "board.delete_node",
  ]) {
    assert.ok(reg.getTool(opName), `tool registered: ${opName}`);
  }
  assert.ok(reg.getTool("doc.format_span").modules.includes("DOC"), "doc.format_span enabled on DOC");
  assert.ok(reg.getTool("doc.format_paragraph").modules.includes("DOC"), "doc.format_paragraph enabled on DOC");

  // Sheet ops: add_sheet, rename_sheet, delete_sheet
  const sheetDataStore = { Sheet1: { A1: { value: "1", formula: "" } } };
  const sheetRowCounts = { Sheet1: 12 };
  const slideDeckState = [
    { title: "슬라이드 1", lower: "본문 1", elements: [{ id: "el-1", kind: "textbox", x: 50, y: 50, w: 200, h: 80, text: "옛 텍스트" }] },
    { title: "슬라이드 2", lower: "본문 2", elements: [] },
    { title: "슬라이드 3", lower: "본문 3", elements: [] },
  ];

  // Mock DOC editor
  function mkEl(tag, text = "") {
    const el = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      dataset: {},
      style: {},
      className: "",
      classList: { contains: () => false },
      childNodes: [],
      get children() { return this.childNodes.filter((n) => n.nodeType === 1); },
      get firstChild() { return this.childNodes[0] || null; },
      parentElement: null,
      get parentNode() { return this.parentElement; },
      get textContent() { return this.childNodes.map((c) => (c.nodeType === 3 ? c.data : c.textContent)).join(""); },
      set textContent(v) { this.childNodes = v ? [{ nodeType: 3, data: String(v), parentElement: this }] : []; },
      appendChild(ch) { ch.parentElement = this; this.childNodes.push(ch); return ch; },
      insertBefore(ch, ref) { ch.parentElement = this; const i = ref ? this.childNodes.indexOf(ref) : -1; if (i >= 0) this.childNodes.splice(i, 0, ch); else this.childNodes.push(ch); return ch; },
      removeChild(ch) { const i = this.childNodes.indexOf(ch); if (i >= 0) this.childNodes.splice(i, 1); ch.parentElement = null; },
      querySelectorAll: () => [],
      querySelector: () => null,
    };
    if (text) el.textContent = text;
    return el;
  }
  const docP0 = mkEl("p", "중요 보고서 본문입니다.");
  const docEditor = mkEl("div");
  docEditor.appendChild(docP0);

  // Mock BASE & BOARD studios
  const M = env.__CONSORSOFFICE_BASE_MODEL__;
  let baseState = M.createInitialBaseState();
  const baseTable = M.getTable(baseState, baseState.activeTableId);
  const f0 = baseTable.fields[0];
  M.addRecord(baseState, baseTable.id, { [f0.id]: "항목1" });
  M.addRecord(baseState, baseTable.id, { [f0.id]: "항목2" });
  const initialRecCount = baseTable.records.length;

  let boardState = {
    nodes: [
      { id: "n1", kind: "shape", shapeType: "rect", x: 10, y: 10, w: 120, h: 60, text: "초기" },
      { id: "n2", kind: "shape", shapeType: "rect", x: 200, y: 10, w: 120, h: 60, text: "삭제대상" },
    ],
    connectors: [{ id: "c1", fromId: "n1", toId: "n2", fromPort: "auto", toPort: "auto", routing: "orthogonal", label: "" }],
    viewport: { x: 0, y: 0, zoom: 1 },
  };
  env.__CONSORSOFFICE_BOARD_CODEC__ = {
    normalizeBoardNode: (n) => ({ ...n }),
    normalizeBoardState: (s) => ({ ...s }),
  };
  env.__CONSORSOFFICE_BASE_BOARD_HOST__ = {
    getBaseStudio: () => ({ getState: () => baseState, setState: (s) => { baseState = s; } }),
    getBoardStudio: () => ({ getState: () => boardState, replaceState: (s) => { boardState = s; }, fitAll: () => {} }),
  };

  let activeSheet = "Sheet1";
  const actions = env.__CONSORSOFFICE_CREATE_COPILOT_ACTIONS__({
    document: {
      getElementById: (id) => (id === "doc-editor" ? docEditor : null),
      querySelectorAll: () => [],
      createElement: (tag) => mkEl(tag),
      createTextNode: (t) => ({ nodeType: 3, data: String(t) }),
    },
    sheetDataStore,
    sheetRowCounts,
    slideDeckState,
    getActiveModule: () => "SHEET",
    getActiveSheetName: () => activeSheet,
    getActiveSlideIndex: () => 0,
    getSheetController: () => null,
    getWorkspacePanels: () => ({}),
    getPdfEdit: () => null,
    captureWorkspaceSnapshot: () => ({}),
    restoreWorkspaceSnapshot: async () => {},
    commitDeferredUndoSnapshot: () => {},
    getHistoryMutationEpoch: () => 1,
    noteActivity: () => {},
    extractEditableDocumentText: () => "",
    localScrubPii: () => ({ totalMasked: 0, scrubbedText: "" }),
  });

  // Execute SHEET add/rename/delete
  await actions.applyOperations("SHEET", "edit", [
    { kind: "sheet.add_sheet", name: "요약" },
    { kind: "sheet.rename_sheet", sheet: "요약", newName: "집계" },
  ], "t-sh-1");
  assert.ok(Object.hasOwn(sheetDataStore, "집계"));
  assert.equal(Object.hasOwn(sheetDataStore, "요약"), false);
  await actions.applyOperations("SHEET", "edit", [{ kind: "sheet.delete_sheet", sheet: "집계" }], "t-sh-2");
  assert.equal(Object.hasOwn(sheetDataStore, "집계"), false);

  // Execute SLIDE update_element, reorder, delete
  await actions.applyOperations("SLIDE", "edit", [
    { kind: "slide.update_element", index: 0, elementId: "el-1", text: "수정된 텍스트", x: 120 },
    { kind: "slide.reorder", fromIndex: 2, toIndex: 0 },
    { kind: "slide.delete", index: 2 },
  ], "t-sl-1");
  assert.equal(slideDeckState.length, 2);
  assert.equal(slideDeckState[0].title, "슬라이드 3");
  assert.equal(slideDeckState[1].elements[0].text, "수정된 텍스트");
  assert.equal(slideDeckState[1].elements[0].x, 120);

  // Execute DOC format_span & format_paragraph
  await actions.applyOperations("DOC", "edit", [
    { kind: "doc.format_span", index: 0, search: "중요", format: { bold: true } },
    { kind: "doc.format_paragraph", index: 0, format: { alignment: "center", lineSpacing: 1.5 } },
  ], "t-doc-1");
  assert.equal(docP0.style.textAlign, "center");
  assert.equal(docP0.dataset.eoAlign, "center");
  assert.ok(docP0.children.some((c) => c.dataset?.eoBold === "true" && c.textContent === "중요"));

  // Execute BASE delete_records
  await actions.applyOperations("BASE", "edit", [{ kind: "base.delete_records", rowIndices: [0] }], "t-base-1");
  assert.equal(M.getTable(baseState, baseState.activeTableId).records.length, initialRecCount - 1);

  // Execute BOARD update_node & delete_node (also removes dangling connector)
  await actions.applyOperations("BOARD", "edit", [
    { kind: "board.update_node", nodeId: "n1", text: "갱신됨", x: 50 },
    { kind: "board.delete_node", nodeId: "n2" },
  ], "t-board-1");
  assert.equal(boardState.nodes.length, 1);
  assert.equal(boardState.nodes[0].text, "갱신됨");
  assert.equal(boardState.nodes[0].x, 50);
  assert.equal(boardState.connectors.length, 0, "dangling connector cleaned up on delete_node");
});

test("P2-2: Copilot settings dialog exposes audit verify/export buttons without changing #copilot-more-menu", async () => {
  const seen = [];
  const copied = [];
  const harness = await createWorkspaceHarness({
    search: "?module=DOC&win=w-copilot-audit-ui",
    clipboard: { writeText: async (t) => { copied.push(t); } },
    testIpc: async (command, payload) => {
      if (command === "run_smart_assistant") {
        const parsed = JSON.parse(payload);
        seen.push(parsed);
        if (parsed.action === "copilot_audit_verify") {
          return { ok: true, verifiedEntries: 7, rotatedFiles: 1 };
        }
        if (parsed.action === "copilot_audit_export") {
          return { ok: true, format: "jsonl", entryCount: 2, truncated: false, content: '{"seq":1,"hash":"abc"}\n{"seq":2,"hash":"def"}\n' };
        }
      }
      const cat = harness.sandbox.__CONSORSOFFICE_RIBBON_CATALOG__;
      const offline = harness.sandbox.__CONSORSOFFICE_CREATE_OFFLINE_RPC__({
        getActiveModule: () => "DOC",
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
  await flushAsyncTurns(10);

  // Verify #copilot-more-menu button list is untouched
  const moreLabels = Array.from(document.querySelectorAll("#copilot-more-menu button")).map((b) => b.textContent.trim());
  assert.deepEqual(moreLabels, ["새 대화", "텍스트 예측", "다음 질문 예측", "외부 AI 앱 연동 (MCP)", "모델 설정"]);

  // Open model settings dialog (hydrates lazy template) and click audit verify + export
  userClick(document.getElementById("btn-copilot-toggle"));
  userClick(document.getElementById("btn-copilot-settings"));
  await flushAsyncTurns(6);

  const verifyBtn = document.getElementById("btn-copilot-audit-verify");
  const exportBtn = document.getElementById("btn-copilot-audit-export");
  const auditStatus = document.getElementById("copilot-audit-status");
  assert.ok(verifyBtn && exportBtn && auditStatus, "audit controls hydrated inside #copilot-model-dialog");

  userClick(verifyBtn);
  await flushAsyncTurns(6);
  assert.equal(seen.some((r) => r.action === "copilot_audit_verify"), true);
  assert.match(auditStatus.textContent, /무결성 정상 \(7건, 아카이브 1개\)/);

  userClick(exportBtn);
  await flushAsyncTurns(6);
  assert.equal(seen.some((r) => r.action === "copilot_audit_export"), true);
  assert.match(auditStatus.textContent, /내보내기 완료 \(2건\)/);
  assert.equal(copied.length, 1);
  assert.ok(copied[0].includes('"seq":1'));
});

test("Cross-layer seam: MCP interactive approval callback and pool status match desktop Rust IPC contracts", async () => {
  const ipcSeen = [];
  const callArgs = [];
  const env = {
    __CONSORSOFFICE_DESKTOP_BRIDGE__: {
      isAvailable: () => true,
      mcpClient: {
        status: async () => ({
          status: "ok",
          servers: [{ id: "0123456789ab", label: "notes", connected: true, toolCount: 1 }],
          tools: [{
            name: "mcp__0123456789ab__search",
            serverId: "0123456789ab",
            toolName: "search",
            description: "검색",
            approvalTier: "ask",
            inputSchema: { type: "object", properties: {} },
          }],
        }),
        call: async (sid, tname, args) => {
          callArgs.push({ sid, tname, args });
          return { text: "승인 결과", isError: false };
        },
      },
    },
  };
  loadUiModule(UI("copilot-mcp-ui.js"), env);
  const api = env.__CONSORSOFFICE_COPILOT_MCP_UI__;
  let prompted = 0;
  const client = api.createCopilotMcpClient({
    invokeIpc: async (_cmd, payload) => {
      const parsed = JSON.parse(payload);
      ipcSeen.push(parsed);
      if (parsed.action === "copilot_mcp_approval_set") {
        return { ok: true, serverId: parsed.serverId, toolName: parsed.toolName, tier: parsed.tier };
      }
      if (parsed.action === "copilot_mcp_pool_status") {
        return { activeServers: 2, cachedToolsCount: 4, idleTtlSecs: 180 };
      }
      return { status: "error" };
    },
    onRequestApproval: async () => {
      prompted += 1;
      return true;
    },
  });

  await client.requestTools({ refresh: false });
  const res = await client.callTool("mcp__0123456789ab__search", { q: "계약" });
  assert.equal(prompted, 1, "ask-tier tool prompts user interactively");
  assert.equal(ipcSeen.some((r) => r.action === "copilot_mcp_approval_set" && r.tier === "allow"), true);
  assert.equal(res.text, "승인 결과");
  assert.equal(callArgs.length, 1);

  const pool = await client.getPoolStatus();
  assert.deepEqual(pool, { activeServers: 2, cachedToolsCount: 4, idleTtlSecs: 180 });
});
