import assert from "node:assert/strict";
import test from "node:test";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { REDUCED_MOTION } from "./test-support/copilot-accept.mjs";

async function openPanel({ run, suggest } = {}) {
  const seen = [];
  const copied = [];
  const harness = await createWorkspaceHarness({
    search: "?module=DOC&win=w-copilot-batch3",
    matchMedia: REDUCED_MOTION,
    clipboard: { writeText: async (text) => { copied.push(text); } },
    testIpc: async (command, payload) => {
      if (command === "run_smart_assistant") {
        const parsed = JSON.parse(payload);
        seen.push(parsed);
        if (parsed.action === "copilot_run") return run(parsed, seen);
        if (parsed.action === "copilot_suggest_next") return suggest ? suggest(parsed, seen) : { status: "ok", suggestion: "" };
      }
      const cat = harness.sandbox.__EASYOFFICE_RIBBON_CATALOG__;
      const offline = harness.sandbox.__EASYOFFICE_CREATE_OFFLINE_RPC__({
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
  await flushAsyncTurns(12);
  userClick(document.getElementById("btn-copilot-toggle"));
  userClick(document.getElementById("btn-copilot-model"));
  const ollama = Array.from(document.getElementById("copilot-model-menu").querySelectorAll('button[role="menuitemradio"]')).find((b) => b.dataset.quickKind === "ollama");
  userClick(ollama);
  await flushAsyncTurns(6);
  const input = document.getElementById("copilot-input");
  const send = async (text, turns = 12) => {
    input.value = text;
    input.dispatchEvent({ type: "input", target: input });
    userClick(document.getElementById("btn-copilot-send"));
    await flushAsyncTurns(turns);
  };
  return { ...harness, input, send, seen, copied };
}

test("code block renders language label and copy button with pure DOM and copies raw code", async () => {
  const { document, userClick, send, copied } = await openPanel({
    run: () => ({
      status: "ok",
      mode: "ask",
      reply: "예제입니다.\n\n```python\ndef add(a, b):\n    return a + b\n```",
      operations: [],
      locations: [],
    }),
  });
  await send("파이썬 예제 보여 줘");
  const block = document.querySelector("#copilot-thread .eo-copilot-code-block");
  assert.ok(block, "code block wrapper exists");
  assert.equal(block.querySelector(".eo-copilot-code-lang").textContent, "python");
  const copyBtn = block.querySelector(".eo-copilot-code-copy");
  assert.ok(copyBtn, "copy button exists");
  userClick(copyBtn);
  await flushAsyncTurns(4);
  assert.deepEqual(copied, ["def add(a, b):\n    return a + b"]);
  assert.equal(copyBtn.dataset.copied, "true");
});

test("follow-up queue caps at 3 items while running, allows removal, and drains automatically after completion", async () => {
  let releaseFirst;
  const firstPromise = new Promise((resolve) => { releaseFirst = resolve; });
  let runCount = 0;
  const promptsSeen = [];
  const { document, input, userClick } = await openPanel({
    run: (req) => {
      runCount += 1;
      promptsSeen.push(req.prompt);
      if (runCount === 1) return firstPromise;
      return { status: "ok", mode: "ask", reply: `답변 ${runCount}`, operations: [], locations: [] };
    },
  });

  // Start first turn (stays running)
  input.value = "첫 질문";
  input.dispatchEvent({ type: "input", target: input });
  userClick(document.getElementById("btn-copilot-send"));
  await flushAsyncTurns(4);

  const pressEnter = (text) => {
    input.value = text;
    input.dispatchEvent({ type: "input", target: input });
    input.dispatchEvent({ type: "keydown", key: "Enter", shiftKey: false, preventDefault() {} });
  };

  pressEnter("후속 1");
  pressEnter("후속 2");
  pressEnter("후속 3");
  pressEnter("초과 4");

  const queueRow = document.getElementById("copilot-queue-row");
  assert.equal(queueRow.hidden, false, "queue strip visible");
  assert.equal(queueRow.querySelectorAll(".eo-copilot-queue-item").length, 3, "capped at 3 items");
  assert.equal(input.value, "초과 4", "4th message kept in input when queue is full");

  // Remove 2nd queued item ("후속 2")
  const removeBtns = queueRow.querySelectorAll(".eo-copilot-queue-remove");
  userClick(removeBtns[1]);
  assert.equal(queueRow.querySelectorAll(".eo-copilot-queue-item").length, 2);

  // Release first turn -> drains "후속 1" then "후속 3"
  releaseFirst({ status: "ok", mode: "ask", reply: "답변 1", operations: [], locations: [] });
  await flushAsyncTurns(30);

  assert.deepEqual(promptsSeen, ["첫 질문", "후속 1", "후속 3"]);
  assert.equal(queueRow.hidden, true, "queue strip hides after draining");
});

test("copilot panel renders no usage meter UI while keeping background usageTracker preemption active and reset on 새 대화", async () => {
  const histories = [];
  let turnNo = 0;
  const { document, host, userClick, send } = await openPanel({
    run: (req) => {
      turnNo += 1;
      histories.push(req.history || []);
      return {
        status: "ok",
        mode: "ask",
        reply: `요약 완료 ${turnNo}`,
        operations: [],
        locations: [],
        usage: {
          inputTokens: turnNo === 8 ? 120000 : 12000,
          outputTokens: 400,
          cachedTokens: 6000,
          cacheWriteTokens: 0,
          reasoningTokens: 0,
          costNanoUsd: 15000000,
        },
      };
    },
  });
  assert.equal(Boolean(document.getElementById("copilot-usage-meter")), false, "usage meter DOM must not exist");
  assert.equal(Boolean(document.querySelector(".eo-copilot-usage-meter")), false, "no usage meter class element in DOM");
  assert.equal(host.__EASYOFFICE_COPILOT_QUEUE__.formatUsageSummary, undefined, "formatUsageSummary removed");
  assert.equal(host.__EASYOFFICE_COPILOT_QUEUE__.formatUsdFromNanos, undefined, "formatUsdFromNanos removed");
  assert.equal(host.__EASYOFFICE_COPILOT_QUEUE__.formatCompactCount, undefined, "formatCompactCount removed");

  for (let i = 1; i <= 8; i += 1) {
    await send(`질문 ${i}`);
  }
  assert.equal(Boolean(document.getElementById("copilot-usage-meter")), false, "usage meter stays absent after recording usage");
  assert.equal(histories[7].length, 14, "before >75% usage, turn 8 receives full 14-item history");

  // Turn 9 runs after turn 8 recorded 120.4K tokens (>75% of Ollama default window):
  // background usageTracker preempts limit 16 -> 8, dropping 1 aligned chunk from 16 items to 8 items
  await send("질문 9");
  assert.equal(histories[8].length, 8, "background usageTracker still preempts history to 8 items without meter UI");

  // Switching model must not resurrect any usage meter UI
  userClick(document.getElementById("btn-copilot-settings"));
  const kindSel = document.getElementById("copilot-provider-kind");
  const keyInput = document.getElementById("copilot-provider-key");
  const modelInput = document.getElementById("copilot-provider-model");
  kindSel.value = "openai";
  kindSel.dispatchEvent({ type: "change", target: kindSel });
  keyInput.value = "sk-test-no-meter";
  keyInput.dispatchEvent({ type: "input", target: keyInput });
  modelInput.value = "gpt-4.1";
  modelInput.dispatchEvent({ type: "input", target: modelInput });
  userClick(document.getElementById("btn-copilot-model-ok"));
  await flushAsyncTurns(8);
  assert.equal(Boolean(document.getElementById("copilot-usage-meter")), false, "no usage meter after model switch");

  // Reset via 새 대화 clears background usageTracker state and history
  userClick(document.getElementById("btn-copilot-new"));
  await send("새 대화 질문 1");
  assert.equal(histories[9].length, 0, "new chat resets history and background usageTracker");
  assert.equal(Boolean(document.getElementById("copilot-usage-meter")), false, "usage meter stays absent after new chat");
});

test("long conversation timeline rail hides for 1 turn, renders marks for 2+ turns, and supports WAI-ARIA keyboard nav", async () => {
  const { document, send } = await openPanel({
    run: () => ({ status: "ok", mode: "ask", reply: "답변", operations: [], locations: [] }),
  });
  const rail = document.getElementById("copilot-turn-rail");
  assert.ok(rail, "timeline rail exists");
  assert.equal(rail.hidden, true, "hidden with 0 turns");

  await send("첫 번째 질문");
  assert.equal(rail.hidden, true, "still hidden with 1 turn");

  await send("두 번째 질문");
  await send("세 번째 질문");
  assert.equal(rail.hidden, false, "visible with 3 turns");
  const marks = rail.querySelectorAll(".eo-copilot-turn-mark");
  assert.equal(marks.length, 3);
  assert.equal(marks[2].getAttribute("aria-current"), "step");
  assert.equal(marks[2].tabIndex, 0);
  assert.equal(marks[0].tabIndex, -1);

  // Focusing mark opens preview; Escape dismisses preview
  marks[0].dispatchEvent({ type: "focus", target: marks[0] });
  const preview = document.getElementById("copilot-turn-preview");
  assert.equal(preview.hidden, false, "preview opens on focus");
  assert.equal(marks[0].getAttribute("aria-expanded"), "true");

  document.dispatchEvent({ type: "keydown", key: "Escape", preventDefault() {}, stopImmediatePropagation() {} });
  assert.equal(preview.hidden, true, "Escape dismisses preview");
  assert.equal(marks[0].getAttribute("aria-expanded"), "false");
});

test("next-question prediction is opt-in (default OFF), makes zero IPC calls when OFF, and fills input without sending when enabled", async () => {
  const { document, input, userClick, send, seen } = await openPanel({
    run: () => ({ status: "ok", mode: "ask", reply: "정리했습니다.", operations: [], locations: [] }),
    suggest: () => ({ status: "ok", suggestion: "표로도 정리해 줄래요?" }),
  });

  const toggle = document.getElementById("copilot-next-question-toggle");
  assert.equal(toggle.checked, false, "opt-in toggle defaults to OFF");

  await send("핵심을 요약해 줘");
  await flushAsyncTurns(10);
  assert.equal(seen.filter((s) => s.action === "copilot_suggest_next").length, 0, "zero suggest IPC calls while OFF");
  assert.equal(document.getElementById("copilot-next-question").hidden, true);

  // Enable opt-in toggle
  toggle.checked = true;
  toggle.dispatchEvent({ type: "change", target: toggle });

  const waitUntil = async (predicate, limitMs = 2000) => {
    const start = Date.now();
    while (Date.now() - start < limitMs) {
      if (predicate()) return true;
      await new Promise((r) => setTimeout(r, 15));
      await flushAsyncTurns(4);
    }
    return predicate();
  };

  await send("추가 세부 사항 알려 줘");
  assert.equal(
    await waitUntil(() => seen.some((s) => s.action === "copilot_suggest_next")),
    true,
    "fires once when enabled",
  );
  assert.equal(seen.filter((s) => s.action === "copilot_suggest_next").length, 1);
  const chip = document.getElementById("copilot-next-question");
  assert.equal(chip.hidden, false, "suggestion chip visible");
  assert.equal(document.getElementById("copilot-next-question-text").textContent, "표로도 정리해 줄래요?");

  const runsBefore = seen.filter((s) => s.action === "copilot_run").length;
  userClick(chip);
  await flushAsyncTurns(4);
  assert.equal(input.value, "표로도 정리해 줄래요?", "clicking chip fills input");
  assert.equal(seen.filter((s) => s.action === "copilot_run").length, runsBefore, "accepting suggestion never auto-sends");
  assert.equal(chip.hidden, true);
});

test("compactedHistory persists across turns, truncated flag notifies user, and queue halts on error", async () => {
  let runNo = 0;
  let releaseErrTurn;
  const errTurnPromise = new Promise((resolve, reject) => { releaseErrTurn = { resolve, reject }; });
  const historiesSent = [];
  const { document, input, userClick, send } = await openPanel({
    run: (req) => {
      runNo += 1;
      historiesSent.push(req.history || []);
      if (runNo === 1) return { status: "ok", mode: "ask", reply: "첫 답변", operations: [], locations: [] };
      if (runNo === 2) return { status: "ok", mode: "ask", reply: "둘째 답변", operations: [], locations: [] };
      if (runNo === 3) {
        // Trigger overflow compaction on turn 3
        throw new Error("HTTP 400: maximum context length exceeded");
      }
      if (runNo === 4) {
        // Compacted retry succeeds with truncated=true
        return { status: "ok", mode: "ask", reply: "압축 복구 답변", truncated: true, operations: [], locations: [] };
      }
      if (runNo === 5) {
        // Next turn after compaction — should receive compacted checkpoint in history!
        return { status: "ok", mode: "ask", reply: "이어서 완료", operations: [], locations: [] };
      }
      if (runNo === 6) {
        return errTurnPromise;
      }
      return { status: "ok", mode: "ask", reply: "실행되면 안 됨", operations: [], locations: [] };
    },
  });

  await send("질문 1");
  await send("질문 2");
  await send("질문 3");
  const statusEl = document.getElementById("status-command-feedback");
  assert.ok(statusEl, "status feedback element exists");
  assert.match(statusEl.textContent, /출력 토큰 상한/, "truncated response notifies user via status feedback");

  await send("질문 4");

  // Turn 5 (index 4) must contain the compacted checkpoint summary from turn 3-4 recovery
  const historyAfterCompact = historiesSent[4] || [];
  assert.ok(
    historyAfterCompact.some((h) => String(h.text || "").includes("<summary>")),
    `next turn must reuse compactedHistory checkpoint: ${JSON.stringify(historyAfterCompact)}`,
  );

  // Queue must NOT auto-drain after an error turn
  input.value = "실패할 질문";
  input.dispatchEvent({ type: "input", target: input });
  userClick(document.getElementById("btn-copilot-send"));
  await flushAsyncTurns(4);
  input.value = "대기 중인 질문";
  input.dispatchEvent({ type: "input", target: input });
  input.dispatchEvent({ type: "keydown", key: "Enter", shiftKey: false, preventDefault() {} });
  assert.equal(document.getElementById("copilot-queue-row").querySelectorAll(".eo-copilot-queue-item").length, 1);

  releaseErrTurn.reject(new Error("HTTP 401: invalid_api_key"));
  await flushAsyncTurns(16);
  assert.equal(runNo, 6, "queued item must not fire automatically after an error turn");
  assert.equal(document.getElementById("copilot-queue-row").querySelectorAll(".eo-copilot-queue-item").length, 0, "queue clears after an error turn to avoid FIFO inversion");
});

test("queued prompt drains automatically once a pending edit preview is rejected", async () => {
  let releaseFirst;
  const firstPromise = new Promise((resolve) => { releaseFirst = resolve; });
  const promptsSeen = [];
  const { document, input, userClick } = await openPanel({
    run: (req) => {
      promptsSeen.push(req.prompt);
      if (promptsSeen.length === 1) return firstPromise;
      return { status: "ok", mode: "ask", reply: "후속 완료", operations: [], locations: [] };
    },
  });

  // Seed a document paragraph so replace_paragraphs creates a pending edit preview
  const editor = document.getElementById("doc-editor");
  const p0 = document.createElement("p");
  p0.textContent = "기존 문단 내용";
  editor.replaceChildren(p0);

  input.value = "첫 문단 다듬어 줘";
  input.dispatchEvent({ type: "input", target: input });
  userClick(document.getElementById("btn-copilot-send"));
  await flushAsyncTurns(4);

  // Queue a follow-up while turn 1 is still running
  input.value = "대기 후속 질문";
  input.dispatchEvent({ type: "input", target: input });
  input.dispatchEvent({ type: "keydown", key: "Enter", shiftKey: false, preventDefault() {} });
  const queueRow = document.getElementById("copilot-queue-row");
  assert.equal(queueRow.querySelectorAll(".eo-copilot-queue-item").length, 1);

  // Turn 1 resolves with a pending edit proposal -> queue must wait
  releaseFirst({
    status: "ok",
    mode: "edit",
    reply: "수정을 제안합니다.",
    operations: [{ op: "replace_paragraphs", startIndex: 0, endIndex: 0, paragraphs: ["다듬은 문단 내용"] }],
    locations: [],
  });
  await flushAsyncTurns(16);
  assert.deepEqual(promptsSeen, ["첫 문단 다듬어 줘"], "queue stays paused while preview is pending");
  assert.equal(queueRow.querySelectorAll(".eo-copilot-queue-item").length, 1);

  // Rejecting the preview must drain the queued follow-up automatically
  const rejectBtn = document.querySelector('#copilot-thread [data-copilot-action="reject"]');
  assert.ok(rejectBtn, "reject preview button exists");
  userClick(rejectBtn);
  await flushAsyncTurns(20);
  assert.deepEqual(promptsSeen, ["첫 문단 다듬어 줘", "대기 후속 질문"]);
  assert.equal(queueRow.hidden, true, "queue hides after draining");
});

test("selecting an example from + menu dismisses visible next-question suggestion chip and clears aria-describedby", async () => {
  const { document, input, userClick, send, seen } = await openPanel({
    run: () => ({ status: "ok", mode: "ask", reply: "정리했습니다.", operations: [], locations: [] }),
    suggest: () => ({ status: "ok", suggestion: "표로도 정리해 줄래요?" }),
  });

  const toggle = document.getElementById("copilot-next-question-toggle");
  toggle.checked = true;
  toggle.dispatchEvent({ type: "change", target: toggle });

  const waitUntil = async (predicate, limitMs = 2000) => {
    const start = Date.now();
    while (Date.now() - start < limitMs) {
      if (predicate()) return true;
      await new Promise((r) => setTimeout(r, 15));
      await flushAsyncTurns(4);
    }
    return predicate();
  };

  await send("핵심 정리");
  assert.equal(await waitUntil(() => seen.some((s) => s.action === "copilot_suggest_next")), true);
  const chip = document.getElementById("copilot-next-question");
  assert.equal(chip.hidden, false, "suggestion chip visible");
  assert.equal(input.getAttribute("aria-describedby"), "copilot-next-question-text");

  // Pick an example from the + menu
  userClick(document.getElementById("btn-copilot-plus"));
  const firstExample = document.querySelector("#copilot-plus-menu .eo-copilot-popup-item");
  assert.ok(firstExample, "example menu item exists");
  userClick(firstExample);
  await flushAsyncTurns(4);

  assert.ok(input.value.length > 0, "example populated composer");
  assert.equal(chip.hidden, true, "suggestion chip dismissed when example fills input");
  assert.equal(input.getAttribute("aria-describedby"), null, "aria-describedby cleared");
});

test("usageTracker.preemptForWindow dampens internal estimate without polluting lastContextTokens", async () => {
  const { host } = await openPanel({
    run: () => ({ status: "ok", mode: "ask", reply: "완료", operations: [], locations: [] }),
  });
  const tracker = host.__EASYOFFICE_COPILOT_SESSION_ANCHOR__.createUsageTracker();
  const msgs = Array.from({ length: 20 }, (_, i) => ({ role: i % 2 === 0 ? "user" : "assistant", text: `m${i}` }));

  tracker.record({ inputTokens: 50000, outputTokens: 1000, cachedTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 }, 51000);
  assert.equal(tracker.snapshot().lastContextTokens, 51000);

  // Exceeds 75% of 64000 (48000): lowers history limit 16 -> 8, keeps lastContextTokens intact
  assert.equal(tracker.preemptForWindow(msgs, 64000, 16), 8);
  assert.equal(tracker.snapshot().lastContextTokens, 51000, "preemptForWindow must not overwrite actual lastContextTokens");
  assert.equal(tracker.snapshot().preemptedHistoryLimit, 8);

  // Repeated call before next record uses damped internal estimate (33150 <= 48000), so it does not over-evict
  assert.equal(tracker.preemptForWindow(msgs, 64000, 16), 8);
  assert.equal(tracker.snapshot().lastContextTokens, 51000, "lastContextTokens still unpolluted after second preempt check");

  // New API response refreshes internal estimate -> triggers next step 8 -> 2 while keeping actual 61000
  tracker.record({ inputTokens: 60000, outputTokens: 1000, cachedTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 }, 61000);
  assert.equal(tracker.preemptForWindow(msgs, 64000, 16), 2);
  assert.equal(tracker.snapshot().lastContextTokens, 61000, "actual lastContextTokens stays 61000 after second preemption");
  assert.equal(tracker.snapshot().preemptedHistoryLimit, 2);

  // Reset clears both actual lastContextTokens and internal estimate
  tracker.reset();
  assert.equal(tracker.snapshot().lastContextTokens, 0);
  assert.equal(tracker.snapshot().preemptedHistoryLimit, null);
  assert.equal(tracker.preemptForWindow(msgs, 64000, 16), 16);
});

test("turn rail destroy removes DOM nodes and panel reset hides open preview popover", async () => {
  const { document, host, userClick, send } = await openPanel({
    run: () => ({ status: "ok", mode: "ask", reply: "답변", operations: [], locations: [] }),
  });

  await send("첫째 질문");
  await send("둘째 질문");
  const marks = document.querySelectorAll("#copilot-turn-rail .eo-copilot-turn-mark");
  marks[0].dispatchEvent({ type: "focus", target: marks[0] });
  const preview = document.getElementById("copilot-turn-preview");
  assert.equal(preview.hidden, false);

  userClick(document.getElementById("btn-copilot-new"));
  assert.equal(preview.hidden, true, "new chat reset hides open timeline preview popover");

  // Direct destroy check on an isolated turn rail instance
  const wrap = document.createElement("div");
  const body = document.createElement("div");
  const thread = document.createElement("div");
  for (let i = 0; i < 2; i += 1) {
    const row = document.createElement("div");
    row.className = "eo-copilot-row--user";
    const t = document.createElement("span");
    t.className = "eo-copilot-msg-text";
    t.textContent = `질문 ${i + 1}`;
    row.appendChild(t);
    thread.appendChild(row);
  }
  wrap.appendChild(body);
  body.appendChild(thread);
  const railApi = host.__EASYOFFICE_COPILOT_TURN_RAIL__.createTurnRail({
    document,
    bodyEl: body,
    threadEl: thread,
    wrapEl: wrap,
  });
  assert.ok(wrap.querySelector(".eo-copilot-turn-rail"), "rail mounted");
  assert.equal(wrap.classList.contains("has-turn-rail"), true);
  railApi.destroy();
  assert.equal(wrap.querySelector(".eo-copilot-turn-rail"), null, "destroy removes rail element");
  assert.equal(wrap.querySelector(".eo-copilot-turn-preview"), null, "destroy removes preview element");
  assert.equal(wrap.classList.contains("has-turn-rail"), false, "destroy clears has-turn-rail class");
});

test("next-question prediction bounds oversized >16 KiB history tail before IPC", async () => {
  const suggestPayloads = [];
  const bigReply = "가".repeat(4000); // ~12 KiB per reply
  const { document, send } = await openPanel({
    run: () => ({ status: "ok", mode: "ask", reply: bigReply, operations: [], locations: [] }),
    suggest: (req) => {
      suggestPayloads.push(req);
      return { status: "ok", suggestion: "요약본을 표로 만들어 줄래요?" };
    },
  });

  const toggle = document.getElementById("copilot-next-question-toggle");
  toggle.checked = true;
  toggle.dispatchEvent({ type: "change", target: toggle });

  await send("첫 번째 긴 요청 " + "나".repeat(3000));
  await send("두 번째 긴 요청 " + "다".repeat(3000));

  const start = Date.now();
  while (suggestPayloads.length === 0 && Date.now() - start < 2000) {
    await new Promise((r) => setTimeout(r, 15));
    await flushAsyncTurns(4);
  }
  assert.ok(suggestPayloads.length >= 1, "suggest IPC invoked");
  const lastHist = suggestPayloads.at(-1).history || [];
  const totalBytes = lastHist.reduce((acc, h) => acc + new TextEncoder().encode(String(h.text || "")).byteLength, 0);
  assert.ok(totalBytes > 0 && totalBytes <= 12 * 1024, `expected bounded suggest history <= 12 KiB, got ${totalBytes}`);
});
