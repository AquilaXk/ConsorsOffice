import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createWorkspaceHarness } from "./webui-dom-harness.mjs";

const uiUrl = (name) => fileURLToPath(new URL(`../crates/consorsoffice-app/ui/${name}`, import.meta.url));

function loadCopilotEnv() {
  const env = {};
  for (const name of [
    "copilot-text.js",
    "copilot-catalog.js",
    "copilot-markdown.js",
    "copilot-context-compact.js",
    "copilot-session-anchor.js",
    "copilot-step-labels.js",
    "copilot-stream.js",
    "copilot-agent-loop.js",
  ]) {
    loadUiModule(uiUrl(name), env);
  }
  return env;
}

test("catalog recognizes Claude 5/fable/mythos/modern reasoning models and updated context windows", () => {
  const env = loadCopilotEnv();
  const catalog = env.__CONSORSOFFICE_COPILOT_CATALOG__;

  for (const id of [
    "claude-opus-5",
    "claude-sonnet-5",
    "claude-haiku-5-5",
    "claude-fable-5-2",
    "claude-mythos",
    "mistral-large-4",
    "gpt-oss-120b",
    "deepseek-v4-pro",
  ]) {
    assert.equal(catalog.supportsReasoning("anthropic", id, new Map()), true, id);
  }
  assert.equal(catalog.supportsReasoning("openai", "gpt-4o", new Map()), false);

  assert.equal(catalog.getModelContextWindow("openai", "gpt-4.1", new Map()), 1000000);
  assert.equal(catalog.getModelContextWindow("openai", "gpt-5", new Map()), 400000);
  assert.equal(catalog.getModelContextWindow("anthropic", "claude-opus-5", new Map()), 1000000);
  assert.equal(catalog.getModelContextWindow("deepseek", "deepseek-chat", new Map()), 128000);
  assert.equal(catalog.getModelContextWindow("xai", "grok-4", new Map()), 256000);
});

test("markdown pipe table splitter preserves backtick pipes and escaped pipes without broken columns", async () => {
  const { document, host } = await createWorkspaceHarness({ search: "?module=DOC&win=w-b2-md" });
  const md = host.__CONSORSOFFICE_COPILOT_MARKDOWN__;
  const container = document.createElement("div");

  const src = [
    "| 식 | 설명 |",
    "| --- | --- |",
    "| `a | b` | 합집합 \\| 구분자 |",
  ].join("\n");
  md.renderMarkdownInto(document, container, src);

  const table = container.querySelector("table");
  assert.ok(table, "table rendered");
  const ths = table.querySelectorAll("thead th");
  assert.equal(ths.length, 2);
  const tds = table.querySelectorAll("tbody td");
  assert.equal(tds.length, 2, "must stay 2 cells despite pipes in code and escaped pipe");
  assert.equal(tds[0].textContent, "a | b");
  assert.equal(tds[1].textContent, "합집합 | 구분자");
});

test("truncateMiddleUtf8 preserves Hangul/surrogate boundaries and overflow detection ignores rate limits", () => {
  const env = loadCopilotEnv();
  const compact = env.__CONSORSOFFICE_COPILOT_CONTEXT_COMPACT__;

  const long = "가나다라마바사😀".repeat(60);
  const cut = compact.truncateMiddleUtf8(long, 140);
  assert.ok(cut.includes("생략"), cut);
  assert.ok(new TextEncoder().encode(cut).byteLength <= 140);
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(cut), "no broken leading surrogate");

  assert.equal(compact.isContextOverflowError(new Error("HTTP 400: maximum context length exceeded")), true);
  assert.equal(compact.isContextOverflowError(new Error("HTTP 413: request too large")), true);
  assert.equal(compact.isContextOverflowError(new Error("HTTP 429: rate limit exceeded")), false);
});

test("agent loop recovers once from context overflow, retries empty replies unpolluted, emits budget meter, and tracks costNanoUsd", async () => {
  const env = loadCopilotEnv();

  const calls = [];
  const toolSteps = [];
  let runCall = 0;

  const invokeIpc = async (_cmd, payloadStr) => {
    const req = JSON.parse(payloadStr);
    calls.push(req);
    if (req.action === "copilot_compact_summary") {
      return { status: "ok", summary: "## Goal\n- 압축된 목표\n## Next Steps\n- 계속 진행" };
    }
    runCall += 1;
    // Call 1: context overflow -> triggers 1-time compaction recovery
    if (runCall === 1) {
      throw new Error("HTTP 400: prompt is too long for context window");
    }
    // Call 2: empty reply -> triggers unpolluted retry
    if (runCall === 2) {
      return { status: "ok", reply: "", operations: [], toolCalls: [] };
    }
    // Call 3: tool call -> produces Tier 5 loop step with 1-line budget meter
    if (runCall === 3) {
      return {
        status: "ok",
        reply: "",
        operations: [],
        toolCalls: [{ name: "read_doc_blocks", startIndex: 0, endIndex: 1 }],
        usage: { inputTokens: 100, outputTokens: 20, cachedTokens: 50, cacheWriteTokens: 0, reasoningTokens: 0, costNanoUsd: 1200000 },
      };
    }
    // Call 4: final reply
    return {
      status: "ok",
      reply: "최종 완료",
      operations: [],
      toolCalls: [],
      usage: { inputTokens: 120, outputTokens: 30, cachedTokens: 80, cacheWriteTokens: 0, reasoningTokens: 0, costNanoUsd: 800000 },
    };
  };

  const loop = env.__CONSORSOFFICE_CREATE_COPILOT_AGENT_LOOP__({
    invokeIpc,
    canStreamIpc: () => false,
    streamApi: env.__CONSORSOFFICE_COPILOT_STREAM__,
    copilotActions: {
      executeReadTool: async () => ({ blocks: [{ index: 0, text: "문단 내용" }], totalParagraphs: 2 }),
      normalizeOperations: (_m, ops) => ops,
      dryRunVerifyOperations: async () => ({ ok: true, issues: [] }),
    },
  });

  const out = await loop.runAgentTurn({
    baseReq: {
      action: "copilot_run",
      requestId: "req-b2-1",
      mode: "ask",
      module: "DOC",
      prompt: "요약해 주세요",
      history: [
        { role: "user", text: "이전 질문 1" },
        { role: "assistant", text: "이전 답변 1" },
        { role: "user", text: "이전 질문 2" },
        { role: "assistant", text: "이전 답변 2" },
      ],
      provider: { kind: "openrouter", baseUrl: "https://openrouter.ai/api/v1", model: "anthropic/claude-opus-5", apiKey: "sk-or-1" },
    },
    newSubRequestId: (n) => `req-b2-sub-${n}`,
    isCancelled: () => false,
    onToolStep: (label) => toolSteps.push(label),
  });

  assert.equal(out.reply, "최종 완료");
  assert.equal(out.usage.costNanoUsd, 2000000);
  assert.ok(toolSteps.includes("대화 문맥 자동 압축"));
  // Verify compact_summary was called once
  assert.equal(calls.filter((c) => c.action === "copilot_compact_summary").length, 1);
  // Call after empty reply had NO loopSteps pollution
  const runCalls = calls.filter((c) => c.action === "copilot_run");
  assert.equal(runCalls[2].loopSteps, undefined, "empty reply retry must not pollute loopSteps");
  // Final call has Tier 5 1-line budget meter
  const lastStepUser = runCalls[3].loopSteps[1].text;
  assert.match(lastStepUser, /\[예산: 단계 \d+\/6 · 누적 \d+KB\/384KB\]/);

  // Usage tracker accumulates costNanoUsd
  const tracker = env.__CONSORSOFFICE_COPILOT_SESSION_ANCHOR__.createUsageTracker();
  tracker.record(out.usage, out.lastContextTokens);
  const snap = tracker.snapshot();
  assert.equal(snap.costNanoUsd, 2000000);
  assert.equal(snap.hasCost, true);
});

test("overflow compaction with empty priorHistory compacts loopSteps instead of fabricating empty summary and tracks compaction usage", async () => {
  const env = loadCopilotEnv();
  const seenRuns = [];
  let runCall = 0;

  const invokeIpc = async (_cmd, payloadStr) => {
    const req = JSON.parse(payloadStr);
    if (req.action === "copilot_compact_summary") {
      return {
        status: "ok",
        summary: "## Goal\n- 요약",
        usage: { inputTokens: 80, outputTokens: 20, cachedTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, costNanoUsd: 50000 },
      };
    }
    seenRuns.push(req);
    runCall += 1;
    if (runCall === 1) {
      return {
        status: "ok",
        reply: "",
        operations: [],
        toolCalls: [{ name: "read_doc_blocks", startIndex: 0, endIndex: 10 }],
      };
    }
    if (runCall === 2) {
      throw new Error("HTTP 400: context_length_exceeded");
    }
    return {
      status: "ok",
      reply: "루프 압축 복구 완료",
      operations: [],
      toolCalls: [],
      usage: { inputTokens: 90, outputTokens: 10, cachedTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, costNanoUsd: 100000 },
    };
  };

  const loop = env.__CONSORSOFFICE_CREATE_COPILOT_AGENT_LOOP__({
    invokeIpc,
    canStreamIpc: () => false,
    streamApi: env.__CONSORSOFFICE_COPILOT_STREAM__,
    copilotActions: {
      executeReadTool: async () => ({
        blocks: Array.from({ length: 40 }, (_, i) => ({ index: i, text: "가나다라마바사".repeat(40) })),
        totalParagraphs: 40,
      }),
      normalizeOperations: (_m, ops) => ops,
      dryRunVerifyOperations: async () => ({ ok: true, issues: [] }),
    },
  });

  const out = await loop.runAgentTurn({
    baseReq: {
      action: "copilot_run",
      requestId: "req-empty-hist-overflow",
      mode: "ask",
      module: "DOC",
      prompt: "핵심만 알려 줘",
      history: [],
      provider: { kind: "openrouter", baseUrl: "https://openrouter.ai/api/v1", model: "anthropic/claude-opus-5", apiKey: "sk-or-1" },
    },
    newSubRequestId: (n) => `req-eho-${n}`,
    isCancelled: () => false,
  });

  assert.equal(out.reply, "루프 압축 복구 완료");
  // Must NOT fabricate a bogus 0-message summary in priorHistory when priorHistory was empty
  assert.equal(seenRuns[2].history.length, 0, "empty priorHistory must stay empty on loop-only overflow");
  // Must actually shrink loopSteps payload compared to the overflowing attempt
  const overflowBytes = new TextEncoder().encode(JSON.stringify(seenRuns[1].loopSteps)).byteLength;
  const recoveredBytes = new TextEncoder().encode(JSON.stringify(seenRuns[2].loopSteps)).byteLength;
  assert.ok(recoveredBytes < overflowBytes, `loopSteps must shrink: ${recoveredBytes} < ${overflowBytes}`);
});

test("runOverflowCompaction reports compaction requestId to onActiveRequestId for Stop cancellation", async () => {
  const env = loadCopilotEnv();
  const activeIds = [];
  let compactCalls = 0;
  let runCalls = 0;
  const loop = env.__CONSORSOFFICE_CREATE_COPILOT_AGENT_LOOP__({
    invokeIpc: async (_cmd, raw) => {
      const p = JSON.parse(raw);
      if (p.action === "copilot_compact_summary") {
        compactCalls += 1;
        return { status: "ok", summary: "## 목표\n압축 완료" };
      }
      runCalls += 1;
      if (runCalls === 1) throw new Error("HTTP 400: maximum context length exceeded");
      return { status: "ok", mode: "ask", reply: "복구됨", operations: [], locations: [] };
    },
    canStreamIpc: () => false,
    streamApi: env.__CONSORSOFFICE_COPILOT_STREAM__,
    copilotActions: {
      executeReadTool: async () => ({}),
      normalizeOperations: (_m, ops) => ops,
      dryRunVerifyOperations: async () => ({ ok: true, issues: [] }),
    },
  });

  const out = await loop.runAgentTurn({
    baseReq: {
      action: "copilot_run",
      requestId: "req-cancel",
      mode: "ask",
      module: "DOC",
      prompt: "핵심만 알려 줘",
      provider: { kind: "openai", model: "gpt-4.1", apiKey: "sk-test" },
      history: [
        { role: "user", text: "질문 1" },
        { role: "assistant", text: "답변 1" },
        { role: "user", text: "질문 2" },
      ],
    },
    newSubRequestId: (n) => `req-cancel-s${n}`,
    onActiveRequestId: (id) => activeIds.push(id),
    isCancelled: () => false,
  });

  assert.equal(out.reply, "복구됨");
  assert.equal(compactCalls, 1);
  assert.ok(activeIds.includes("req-cancel-s90"), `expected compaction requestId in activeIds: ${JSON.stringify(activeIds)}`);
});
