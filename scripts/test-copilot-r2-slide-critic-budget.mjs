import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";

const UI = (name) => fileURLToPath(new URL(`../crates/consorsoffice-app/ui/${name}`, import.meta.url));

test("R2-P1-7: copilot-agent-loop enforces hard UsageLimits before every request and invokes prepareStep with schemaMode/activeOps/sessionTaint", async () => {
  const env = {};
  for (const name of [
    "copilot-text.js",
    "copilot-step-labels.js",
    "copilot-context-compact.js",
    "copilot-stuck-detector.js",
    "copilot-taint-guard.js",
    "copilot-agent-loop.js",
  ]) {
    loadUiModule(UI(name), env);
  }

  const seenReqs = [];
  let llmCalls = 0;
  const loop = env.__CONSORSOFFICE_CREATE_COPILOT_AGENT_LOOP__({
    invokeIpc: async (_cmd, payloadStr) => {
      const req = JSON.parse(payloadStr);
      seenReqs.push(req);
      llmCalls += 1;
      return {
        status: "ok",
        reply: `단계 ${llmCalls}`,
        operations: [],
        toolCalls: [{ name: "read_doc_blocks", startIndex: llmCalls, endIndex: llmCalls }],
        usage: { inputTokens: 600, outputTokens: 200, cachedTokens: 450, costNanoUsd: 1_500_000 },
      };
    },
    canStreamIpc: () => false,
    streamApi: null,
    copilotActions: {
      normalizeOperations: (_m, ops) => ops,
      dryRunVerifyOperations: async () => ({ ok: true, issues: [] }),
      executeReadTool: async (_m, _n, args) => ({ lines: [`문단 ${args.startIndex}`], totalParagraphs: 10 }),
    },
  });

  // Hard maxTotalTokens = 1000 stops BEFORE 2nd request (1st request used 800, or maxRequests: 1 stops after 1st!)
  const out = await loop.runAgentTurn({
    baseReq: {
      action: "copilot_run",
      requestId: "req-budget-1",
      mode: "ask",
      module: "DOC",
      prompt: "분석",
      history: [],
      usageLimits: { maxRequests: 2, maxToolCalls: 1, maxTotalTokens: 1200, maxCostNanoUsd: 5_000_000 },
    },
    prepareStep: ({ stepIndex }) => ({
      schemaMode: stepIndex === 0 ? "compact" : "full",
      activeOps: ["doc.append"],
    }),
    newSubRequestId: (n) => `req-budget-${n}`,
    isCancelled: () => false,
  });

  assert.equal(llmCalls, 2, "stops cleanly once usage limit reached (no unbounded loop)");
  assert.equal(seenReqs[0].schemaMode, "compact");
  assert.deepEqual(seenReqs[0].activeOps, ["doc.append"]);
  assert.deepEqual(seenReqs[0].sessionTaint, { integrity: "trusted", confidentiality: "O" });
  assert.ok(seenReqs[0].usageLimits && seenReqs[0].usageLimits.maxTotalTokens === 1200);
  assert.ok(out.usageLimitExceeded, "reports usageLimitExceeded reason");
  assert.equal(out.usage.inputTokens, 1200);
  assert.equal(out.usage.cachedTokens, 900);

  // formatUsageMeterText renders cache hit % and cost compactly
  loadUiModule(UI("copilot-threads.js"), env);
  const meter = env.__CONSORSOFFICE_COPILOT_THREADS__.formatUsageMeterText(
    { inputTokens: 1200, outputTokens: 400, cachedTokens: 900, lastContextTokens: 1600, hasCost: true, costNanoUsd: 3_000_000 },
    128000,
  );
  assert.match(meter, /캐시 75%/);
  assert.match(meter, /\$0\.0030/);
});

test("R2-P1-9: copilot-slide-critic detects IoU overlap, canvas margin overflow, text-box overflow, min font <10pt, and contrast failure", async () => {
  const env = {};
  loadUiModule(UI("copilot-slide-critic.js"), env);
  const critic = env.__CONSORSOFFICE_COPILOT_SLIDE_CRITIC__;
  assert.ok(critic, "copilot-slide-critic.js loaded");

  const deck = [
    {
      title: "문제 슬라이드",
      aspect: "16:9",
      backgroundColor: "#FFFFFF",
      elements: [
        { id: "e1", kind: "textbox", x: 10, y: 10, w: 300, h: 120, text: "가".repeat(400), fontSize: 8, color: "#EEEEEE", bgColor: "#FFFFFF" },
        { id: "e2", kind: "shape", x: 100, y: 50, w: 300, h: 120, text: "겹침", fontSize: 14, color: "#111111" },
        { id: "e3", kind: "textbox", x: 800, y: 460, w: 220, h: 100, text: "이탈", fontSize: 12, color: "#111111" },
      ],
    },
  ];

  const report = critic.critiqueSlideDeck(deck, { targetSlideIndices: [0] });
  assert.equal(report.ok, false);
  const codes = new Set(report.issues.map((i) => i.code));
  assert.ok(codes.has("overlap"), "detects bbox IoU overlap > 0");
  assert.ok(codes.has("margin_overflow"), "detects canvas margin overflow");
  assert.ok(codes.has("text_overflow"), "detects text-box overflow");
  assert.ok(codes.has("min_font_size"), "detects font size < 10pt");
  assert.ok(codes.has("low_contrast"), "detects WCAG low contrast");
  assert.ok(report.issues.every((i) => typeof i.fixHint === "string" && i.fixHint.length > 0), "actionable fix hints attached");

  // Optional VLM visual critique skips cleanly under block_egress
  const blockedVlm = await critic.runOptionalVlmCritique({
    piiMode: "block_egress",
    captureSlideImage: async () => { throw new Error("must not capture under block_egress"); },
  });
  assert.equal(blockedVlm.skipped, true);
});

test("R2-P1-9: tool registry & executors support all 10 new R2 ops including cycle-safe trace_sheet_dependencies", async () => {
  const env = {};
  for (const name of [
    "sheet-refs.js",
    "sheet-names.js",
    "sheet-layout-objects.js",
    "sheet-layout.js",
    "copilot-text.js",
    "copilot-diff.js",
    "copilot-doc-html.js",
    "copilot-edit-mode.js",
    "copilot-sheet-ops.js",
    "copilot-slide-read.js",
    "copilot-tool-registry.js",
  ]) {
    loadUiModule(UI(name), env);
  }
  const registry = env.__CONSORSOFFICE_COPILOT_TOOL_REGISTRY__.createDefaultToolRegistry();
  const expectedOps = [
    "slide.delete_element",
    "slide.update_table_cell",
    "slide.set_theme_background",
    "sheet.define_named_range",
    "sheet.set_validation",
    "trace_sheet_dependencies",
    "doc.update_header_footer",
    "doc.add_footnote",
    "pdf.redact_region",
    "pdf.fill_form_field",
  ];
  for (const opName of expectedOps) {
    assert.ok(registry.getTool(opName), `tool registered: ${opName}`);
  }

  // trace_sheet_dependencies handles precedents, dependents, and cycles safely without infinite loop
  const sheetOps = env.__CONSORSOFFICE_COPILOT_SHEET_OPS__;
  const store = {
    Sheet1: {
      A1: { value: "10", formula: "" },
      B1: { value: "20", formula: "=A1*2" },
      C1: { value: "30", formula: "=SUM(A1:B1)" },
      D1: { value: "", formula: "=E1+1" },
      E1: { value: "", formula: "=D1+1" },
    },
  };
  const trace = sheetOps.traceSheetDependenciesTool({ sheet: "Sheet1", coord: "B1" }, { sheetDataStore: store, getActiveSheetName: () => "Sheet1" });
  assert.ok(trace.precedents.some((p) => p.coord === "A1"));
  assert.ok(trace.dependents.some((d) => d.coord === "C1"));
  assert.equal(trace.cycleDetected, false);

  const cyclic = sheetOps.traceSheetDependenciesTool({ sheet: "Sheet1", coord: "D1" }, { sheetDataStore: store, getActiveSheetName: () => "Sheet1" });
  assert.equal(cyclic.cycleDetected, true, "cycle detection terminates safely");
});

test("R2-P2: allowFormulaToLiteral regex, pruneLoopSteps toolResults byte accounting, and audit-bar dead Tab removal", () => {
  const env = {};
  for (const name of [
    "copilot-text.js",
    "copilot-context-compact.js",
    "copilot-audit-bar.js",
    "copilot-agent-loop.js",
  ]) {
    loadUiModule(UI(name), env);
  }

  // R2-P2-1: allowFormulaToLiteral matches broader KO + EN phrasings
  const verifyOps = env.__CONSORSOFFICE_COPILOT_VERIFY_OPS__;
  assert.equal(typeof verifyOps.isFormulaToLiteralIntent, "function");
  for (const phrase of [
    "수식을 값으로 변환해 줘",
    "수식 제거하고 고정값으로 남겨",
    "paste values only",
    "convert formulas to values",
    "hardcode values in column B",
  ]) {
    assert.equal(verifyOps.isFormulaToLiteralIntent(phrase), true, `should match: ${phrase}`);
  }
  assert.equal(verifyOps.isFormulaToLiteralIntent("합계 수식 오류 고쳐줘"), false);

  // R2-P2-2: pruneLoopSteps counts step.toolResults[].output bytes even when step.text is empty
  const compact = env.__CONSORSOFFICE_COPILOT_CONTEXT_COMPACT__;
  const bigOutput = "A".repeat(12000);
  const loopSteps = [
    { role: "assistant", text: "조회 1" },
    { role: "user", text: "", toolResults: [{ id: "c1", name: "read_sheet_range", output: bigOutput }] },
    { role: "assistant", text: "조회 2" },
    { role: "user", text: "최신 결과", toolResults: [{ id: "c2", name: "read_sheet_range", output: "소형" }] },
  ];
  const res = compact.pruneLoopSteps(loopSteps, { protectBytes: 512, minReclaimBytes: 4096, maxTotalBytes: 2048 });
  assert.equal(res.pruned, true, "pruneLoopSteps must prune large toolResults[].output even when step.text is empty");
  assert.ok(res.reclaimedBytes >= 4096);
  assert.ok(loopSteps[1].toolResults[0].output.includes("생략"));

  // R2-P2-3: audit-bar does NOT hijack container Tab keydown into accept
  let accepted = 0;
  const listeners = new Map();
  const makeEl = (tag) => ({
    tagName: tag.toUpperCase(),
    className: "",
    dataset: {},
    style: { setProperty() {} },
    children: [],
    hidden: false,
    setAttribute() {},
    getAttribute() { return null; },
    removeAttribute() {},
    hasAttribute() { return false; },
    appendChild(c) { c.parentElement = this; this.children.push(c); return c; },
    replaceChildren(...xs) { this.children = xs; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    contains(t) { return t === this; },
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener() {},
    remove() {},
  });
  const fakeDoc = {
    body: makeEl("body"),
    documentElement: { clientWidth: 1280, clientHeight: 800 },
    createElement: makeEl,
    getElementById: () => null,
    querySelector: () => null,
    addEventListener() {},
    removeEventListener() {},
    contains: () => true,
  };
  const auditBar = env.__CONSORSOFFICE_COPILOT_AUDIT_BAR__.createFormulaAuditBar({
    document: fakeDoc,
    win: { innerWidth: 1280, innerHeight: 800 },
    onAccept: () => { accepted += 1; },
  });
  const bar = auditBar.show({ phase: "STAGED_REVIEW", formula: "=SUM(A1:A3)", changedCount: 3 });
  let prevented = false;
  listeners.get("keydown")?.({
    key: "Tab",
    target: bar,
    preventDefault: () => { prevented = true; },
    stopPropagation: () => {},
  });
  assert.equal(prevented, false, "container Tab must NOT be hijacked");
  assert.equal(accepted, 0, "container Tab must NOT trigger accept");
});
