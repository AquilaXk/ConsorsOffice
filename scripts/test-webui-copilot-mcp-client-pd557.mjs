import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { REDUCED_MOTION, acceptProposal, rejectProposal, reviewButton } from "./test-support/copilot-accept.mjs";

const uiUrl = (name) => fileURLToPath(new URL(`../crates/consorsoffice-app/ui/${name}`, import.meta.url));

function loadLoopEnv(extra = {}) {
  const env = { ...extra };
  for (const name of [
    "copilot-text.js",
    "copilot-step-labels.js",
    "copilot-context-compact.js",
    "copilot-agent-loop.js",
  ]) {
    loadUiModule(uiUrl(name), env);
  }
  return env;
}

function loadMcpUiEnv(extra = {}) {
  const env = { ...extra };
  loadUiModule(uiUrl("copilot-mcp-ui.js"), env);
  return env;
}

test("PD-557: local MCP client helper filters exposed tool names, routes calls without paths, and falls back when unavailable", async () => {
  const calls = [];
  let snapshot = {
    status: "ok",
    servers: [{ id: "0123456789ab", label: "notes", connected: true, toolCount: 2 }],
    tools: [
      {
        name: "mcp__0123456789ab__lookup",
        serverId: "0123456789ab",
        serverName: "notes",
        toolName: "lookup",
        title: "노트 조회",
        description: "노트에서 찾는다.",
        inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
      },
      {
        name: "bad-name",
        serverId: "0123456789ab",
        toolName: "bad",
        inputSchema: { type: "object" },
      },
      {
        name: "mcp__0123456789ab__dup",
        serverId: "0123456789ab",
        toolName: "dup",
        inputSchema: { type: "object" },
      },
      {
        name: "mcp__0123456789ab__dup",
        serverId: "0123456789ab",
        toolName: "dup2",
        inputSchema: { type: "object" },
      },
    ],
  };
  const env = loadMcpUiEnv({
    __CONSORSOFFICE_DESKTOP_BRIDGE__: {
      isAvailable: () => true,
      mcpClient: {
        status: async () => snapshot,
        call: async (serverId, toolName, args) => {
          calls.push({ serverId, toolName, args });
          if (toolName === "fail") return { text: "도구 실패", isError: true };
          if (toolName === "throw") throw new Error("연결 실패");
          return { text: "조회 결과", isError: false };
        },
      },
    },
  });
  const api = env.__CONSORSOFFICE_COPILOT_MCP_UI__;
  assert.equal(api.isClientToolName("mcp__0123456789ab__lookup"), true);
  assert.equal(api.isClientToolName("read_doc_blocks"), false);
  const client = api.createCopilotMcpClient({ onNotify: () => {} });

  const requested = await client.requestTools();
  assert.deepEqual(requested.map((t) => t.name), ["mcp__0123456789ab__lookup", "mcp__0123456789ab__dup"]);
  assert.equal(requested[0].description, "노트에서 찾는다.");
  assert.equal(requested[0].inputSchema.type, "object");
  assert.equal(Object.hasOwn(requested[0], "serverId"), false, "only model-safe tool metadata is sent");

  const ok = await client.callTool("mcp__0123456789ab__lookup", { query: "예산" });
  assert.deepEqual(ok, { text: "조회 결과", isError: false });
  assert.deepEqual(calls[0], { serverId: "0123456789ab", toolName: "lookup", args: { query: "예산" } });
  assert.equal(Object.hasOwn(calls[0], "path"), false);

  const err = await client.callTool("mcp__0123456789ab__dup", {});
  assert.equal(err.isError, false);
  assert.equal(calls[1].toolName, "dup");

  await assert.rejects(() => client.callTool("mcp__ffffffffffff__missing", {}), /로컬 MCP 도구/);
  assert.equal(calls.length, 2, "unknown tool name does not invoke the bridge");

  // Status failure must yield no tools instead of throwing into the request path.
  snapshot = { status: "error", message: "unavailable" };
  const fallbackClient = api.createCopilotMcpClient({ onNotify: () => {} });
  assert.deepEqual(await fallbackClient.requestTools(), []);
  await assert.rejects(() => fallbackClient.callTool("mcp__0123456789ab__lookup", {}), /로컬 MCP 도구/);

  const offlineEnv = loadMcpUiEnv({
    __CONSORSOFFICE_DESKTOP_BRIDGE__: { isAvailable: () => false },
  });
  const offline = offlineEnv.__CONSORSOFFICE_COPILOT_MCP_UI__.createCopilotMcpClient();
  assert.deepEqual(await offline.requestTools(), []);
});

test("PD-557: agent loop executes validated local MCP tool calls, feeds results back, and keeps failures non-fatal", async () => {
  const env = loadLoopEnv();
  const calls = [];
  let invokeCount = 0;
  const toolSteps = [];

  const loop = env.__CONSORSOFFICE_CREATE_COPILOT_AGENT_LOOP__({
    invokeIpc: async (_cmd, payloadStr) => {
      const req = JSON.parse(payloadStr);
      invokeCount += 1;
      if (invokeCount === 1) {
        return {
          status: "ok",
          reply: "",
          operations: [],
          toolCalls: [{ name: "mcp__0123456789ab__lookup", arguments: { query: "예산" } }],
        };
      }
      if (invokeCount === 2) {
        return {
          status: "ok",
          reply: "",
          operations: [],
          toolCalls: [{ name: "mcp__0123456789ab__broken", arguments: { query: "오류" } }],
        };
      }
      assert.ok(Array.isArray(req.loopSteps) && req.loopSteps.length >= 4);
      assert.match(req.loopSteps[1].text, /\[도구 실행 결과\]/);
      assert.match(req.loopSteps[1].text, /조회 결과/);
      assert.match(req.loopSteps[3].text, /로컬 MCP 오류/);
      return {
        status: "ok",
        reply: "조회를 반영했습니다.",
        operations: [{ op: "doc.append", blocks: [{ text: "반영 문단" }] }],
      };
    },
    canStreamIpc: () => false,
    streamApi: null,
    mcpClient: {
      callTool: async (name, args) => {
        calls.push({ name, args });
        if (name.endsWith("__broken")) throw new Error("로컬 MCP 오류");
        return { text: "조회 결과", isError: false };
      },
    },
    copilotActions: {
      normalizeOperations: (_m, ops) => ops,
      dryRunVerifyOperations: async () => ({ ok: true, issues: [] }),
      executeReadTool: async () => {
        throw new Error("MCP tool calls must not go through the document read executor");
      },
    },
  });

  const out = await loop.runAgentTurn({
    baseReq: {
      action: "copilot_run",
      requestId: "req-mcp-1",
      mode: "edit",
      module: "DOC",
      prompt: "노트에서 예산을 찾아 문단을 추가해 주세요.",
      history: [],
    },
    newSubRequestId: (n) => `req-mcp-sub-${n}`,
    isCancelled: () => false,
    onToolStep: (label) => toolSteps.push(label),
  });

  assert.equal(invokeCount, 3);
  assert.deepEqual(calls.map((c) => c.name), [
    "mcp__0123456789ab__lookup",
    "mcp__0123456789ab__broken",
  ]);
  assert.deepEqual(calls[0].args, { query: "예산" });
  assert.equal(out.reply, "조회를 반영했습니다.");
  assert.equal(out.operations.length, 1);
  assert.equal(toolSteps.filter((s) => s === "로컬 MCP 도구 호출").length, 2);
  assert.equal(env.__CONSORSOFFICE_COPILOT_STEP_LABELS__.describeToolCall({ name: "mcp__0123456789ab__lookup" }), "로컬 MCP 도구 호출");
});

test("PD-557: MCP tool result isError is labeled as a tool error and edit operations still return to review", async () => {
  const env = loadLoopEnv();
  const seen = [];
  let turn = 0;
  const loop = env.__CONSORSOFFICE_CREATE_COPILOT_AGENT_LOOP__({
    invokeIpc: async (_cmd, payloadStr) => {
      const req = JSON.parse(payloadStr);
      seen.push(req);
      turn += 1;
      if (turn === 1) {
        return {
          status: "ok",
          reply: "",
          operations: [],
          toolCalls: [{ name: "mcp__0123456789ab__lookup", arguments: {} }],
        };
      }
      assert.match(req.loopSteps[1].text, /도구 오류/);
      return {
        status: "ok",
        reply: "수정안입니다.",
        operations: [{ op: "doc.replace_span", index: 0, search: "옛", replace: "새" }],
      };
    },
    canStreamIpc: () => false,
    streamApi: null,
    mcpClient: {
      callTool: async () => ({ text: "권한 없음", isError: true }),
    },
    copilotActions: {
      normalizeOperations: (_m, ops) => ops,
      dryRunVerifyOperations: async () => ({ ok: true, issues: [] }),
      executeReadTool: async () => ({}),
    },
  });
  const out = await loop.runAgentTurn({
    baseReq: { action: "copilot_run", requestId: "req-mcp-2", mode: "edit", module: "DOC", prompt: "고쳐 주세요", history: [] },
    newSubRequestId: (n) => `req-mcp-2-sub-${n}`,
    isCancelled: () => false,
  });
  assert.equal(seen.length, 2);
  assert.equal(out.operations[0].op, "doc.replace_span");
  assert.equal(out.review.ok, true);
});

test("PD-557: desktop bridge routes MCP client commands through shell token without filesystem paths", async () => {
  const invocations = [];
  const env = {
    __CONSORSOFFICE_SHELL_TOKEN__: "token-pd557",
    __TAURI_INTERNALS__: {
      invoke: async (command, args, options) => {
        invocations.push({ command, args, options });
        if (command === "get_mcp_client_status") {
          return {
            status: "ok",
            servers: [{ id: "0123456789ab", label: "notes", connected: true, toolCount: 1 }],
            tools: [{ name: "mcp__0123456789ab__lookup", serverId: "0123456789ab", toolName: "lookup", inputSchema: { type: "object" } }],
          };
        }
        return { text: "결과", isError: false };
      },
    },
  };
  loadUiModule(uiUrl("desktop-bridge.js"), env);
  const bridge = env.__CONSORSOFFICE_DESKTOP_BRIDGE__;
  assert.equal(typeof bridge.mcpClient.status, "function");
  const snap = await bridge.mcpClient.status();
  assert.equal(snap.tools[0].name, "mcp__0123456789ab__lookup");
  const res = await bridge.mcpClient.call("0123456789ab", "lookup", { query: "한글" });
  assert.equal(res.text, "결과");
  assert.deepEqual(invocations.map((i) => i.command), ["get_mcp_client_status", "call_mcp_client_tool"]);
  assert.deepEqual(invocations[1].args, {
    request: { serverId: "0123456789ab", toolName: "lookup", arguments: { query: "한글" } },
  });
  assert.equal(Object.hasOwn(invocations[1].args.request, "path"), false);
  for (const inv of invocations) {
    assert.equal(inv.options.headers["x-consorsoffice-shell"], "token-pd557");
  }
  await bridge.mcpClient.call("0123456789ab", "lookup", "not-object");
  assert.deepEqual(invocations[2].args.request.arguments, {}, "non-object arguments fail closed to empty object");
});

test("PD-557: WebUI passes local MCP tools, executes them in the loop, and final edits still go through accept, reject, and undo", async () => {
  const mcpCalls = [];
  const copilotRequests = [];
  const harness = await createWorkspaceHarness({
    search: "?module=DOC&win=w-mcp-client-pd557",
    matchMedia: REDUCED_MOTION,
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
      get_mcp_client_status: () => ({
        status: "ok",
        servers: [{ id: "0123456789ab", label: "notes", connected: true, toolCount: 1 }],
        tools: [{
          name: "mcp__0123456789ab__lookup",
          serverId: "0123456789ab",
          serverName: "notes",
          toolName: "lookup",
          title: "노트 조회",
          description: "노트에서 찾는다.",
          approvalTier: "allow",
          inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
        }],
      }),
      call_mcp_client_tool: ({ request }) => {
        mcpCalls.push(request);
        assert.equal(Object.hasOwn(request, "path"), false);
        return { text: "조회 결과: 예산 4200", isError: false };
      },
      report_menu_state: () => null,
    },
    tauriInvoke: async (_cmd, { payload }) => {
      const parsed = JSON.parse(payload || "{}");
      if (parsed.action === "copilot_run") {
        copilotRequests.push(parsed);
        if (parsed.mode === "edit" && Array.isArray(parsed.loopSteps) && parsed.loopSteps.length > 0) {
          assert.match(parsed.loopSteps.at(-1).text, /조회 결과: 예산 4200/);
          return {
            status: "ok",
            mode: "edit",
            reply: "조회 결과를 문단에 반영했습니다.",
            updatedInPlace: true,
            operations: [{ op: "doc.replace_paragraphs", replacements: [{ index: 0, text: "MCP 조회 반영 문단" }] }],
            locations: [{ module: "DOC", label: "문단 1", paragraphIndex: 0 }],
          };
        }
        return {
          status: "ok",
          mode: "edit",
          reply: "",
          operations: [],
          toolCalls: [{ name: "mcp__0123456789ab__lookup", arguments: { query: "예산" } }],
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
          tools: [{ name: "inspect_document", description: "구조 조회" }],
        };
      }
      if (parsed.action === "copilot_cancel") return { status: "ok", cancelled: true };
      return { status: "ok" };
    },
  });
  const { document, userClick } = harness;
  await flushAsyncTurns(12);
  userClick(document.getElementById("btn-copilot-toggle"));
  userClick(document.getElementById("btn-copilot-model"));
  const ollama = Array.from(document.getElementById("copilot-model-menu").querySelectorAll('button[role="menuitemradio"]'))
    .find((b) => b.dataset.quickKind === "ollama");
  userClick(ollama);
  await flushAsyncTurns(6);

  const editor = document.getElementById("doc-editor");
  const initialText = editor.textContent;
  const input = document.getElementById("copilot-input");
  const send = async (text) => {
    input.value = text;
    input.dispatchEvent({ type: "input", target: input });
    userClick(document.getElementById("btn-copilot-send"));
    await flushAsyncTurns(24);
  };

  // First turn: local MCP tool call -> final edit proposal -> reject keeps the document unchanged.
  await send("노트에서 예산을 찾아 첫 문단을 고쳐 주세요");
  assert.equal(copilotRequests[0].mcpTools.length, 1);
  assert.equal(copilotRequests[0].mcpTools[0].name, "mcp__0123456789ab__lookup");
  assert.deepEqual(mcpCalls[0], { serverId: "0123456789ab", toolName: "lookup", arguments: { query: "예산" } });
  assert.ok(reviewButton(document, "accept"), "edit from MCP context still waits for review");
  assert.equal(editor.textContent, initialText, "pending proposal is not applied before acceptance");
  assert.equal(await rejectProposal(document, userClick), true);
  assert.equal(editor.textContent, initialText, "reject leaves the original text untouched");
  assert.match(document.getElementById("copilot-thread").textContent, /거절됨/);

  // Second turn: session is now untrusted from turn 1 MCP output -> approval modal opens before calling MCP again.
  input.value = "다시 노트에서 예산을 찾아 첫 문단을 고쳐 주세요";
  input.dispatchEvent({ type: "input", target: input });
  userClick(document.getElementById("btn-copilot-send"));
  await flushAsyncTurns(16);
  const approveOnceBtn = document.getElementById("btn-copilot-mcp-approve-once");
  assert.ok(approveOnceBtn, "tainted session must prompt MCP approval modal before 2nd MCP call");
  assert.equal(document.getElementById("btn-copilot-mcp-approve-persist")?.disabled, true, "tainted session forbids persist allow");
  userClick(approveOnceBtn);
  await flushAsyncTurns(24);
  assert.equal(mcpCalls.length, 2);
  assert.equal(await acceptProposal(document, userClick), true);
  assert.match(editor.textContent, /MCP 조회 반영 문단/);
  assert.equal(document.getElementById("btn-copilot-revert-ai").hidden, false);
  userClick(document.getElementById("btn-copilot-revert-ai"));
  await flushAsyncTurns(12);
  assert.equal(editor.textContent, initialText, "AI edit undo restores the pre-edit document");
});
