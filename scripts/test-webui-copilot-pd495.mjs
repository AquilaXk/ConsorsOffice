import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createMemoryStorage } from "./test-support/modules.mjs";

const INDEX_HTML = fs.readFileSync(new URL("../crates/consorsoffice-app/ui/index.html", import.meta.url), "utf8");
const COPILOT_CSS = fs.readFileSync(new URL("../crates/consorsoffice-app/ui/copilot.css", import.meta.url), "utf8");

function clickUserMeta(row, cls) {
  return row.querySelector("." + cls);
}

function createDeltaSharedShell(initial = {}) {
  const state = {
    activeProvider: "",
    activeModel: "",
    reasoningEffort: "medium",
    urlsByProvider: {},
    modelsByProvider: {},
    fastModelsByProvider: {},
    keysByProvider: {},
    keyUrlsByProvider: {},
    discoveredByProvider: {},
    version: 0,
    ...initial,
  };
  const applyMap = (dst, patch) => {
    if (!patch || typeof patch !== "object") return;
    for (const [k, v] of Object.entries(patch)) {
      if (v) dst[k] = v;
      else delete dst[k];
    }
  };
  const applyPatch = (patch = {}) => {
    if (Object.hasOwn(patch, "activeProvider")) state.activeProvider = patch.activeProvider || "";
    if (Object.hasOwn(patch, "activeModel")) state.activeModel = patch.activeModel || "";
    if (Object.hasOwn(patch, "reasoningEffort")) state.reasoningEffort = patch.reasoningEffort || "medium";
    applyMap(state.urlsByProvider, patch.urlsByProvider);
    applyMap(state.modelsByProvider, patch.modelsByProvider);
    applyMap(state.fastModelsByProvider, patch.fastModelsByProvider);
    if (patch.keyUpdates && typeof patch.keyUpdates === "object") {
      for (const [k, entry] of Object.entries(patch.keyUpdates)) {
        if (entry?.apiKey) {
          state.keysByProvider[k] = entry.apiKey;
          if (entry.baseUrl) state.keyUrlsByProvider[k] = entry.baseUrl;
          else delete state.keyUrlsByProvider[k];
        } else {
          delete state.keysByProvider[k];
          delete state.keyUrlsByProvider[k];
        }
      }
    }
    if (patch.discoveredUpdates && typeof patch.discoveredUpdates === "object") {
      for (const [k, list] of Object.entries(patch.discoveredUpdates)) {
        if (Array.isArray(list) && list.length > 0) state.discoveredByProvider[k] = list;
        else delete state.discoveredByProvider[k];
      }
    }
    state.version += 1;
    return JSON.parse(JSON.stringify(state));
  };
  return {
    state,
    shell: {
      get_copilot_shared_state: () => JSON.parse(JSON.stringify(state)),
      set_copilot_shared_state: ({ state: patch }) => applyPatch(patch),
      report_menu_state: () => null,
    },
  };
}

test("PD-495 Axis 1: desktop shell shares API keys & models in RAM without localStorage while fallback persists non-secret prefs only", async () => {
  const { state: sharedRamAndDisk, shell: shellA } = createDeltaSharedShell();
  const lsWinA = createMemoryStorage();
  const winA = await createWorkspaceHarness({
    search: "?module=DOC&win=w-pd495-a",
    shellCommands: shellA,
    localStorage: lsWinA,
    tauriInvoke: async (_cmd, { payload }) => {
      const req = JSON.parse(payload || "{}");
      if (req.action === "copilot_list_models") {
        return {
          status: "ok",
          models: [
            { id: "gpt-5", name: "GPT-5", contextWindow: 400000, supportsReasoning: true },
            { id: "gpt-5-mini", name: "GPT-5 Mini", contextWindow: 400000, supportsReasoning: true },
          ],
        };
      }
      return { status: "ok" };
    },
  });
  await flushAsyncTurns(10);

  winA.userClick(winA.document.getElementById("btn-copilot-toggle"));
  winA.userClick(winA.document.getElementById("btn-copilot-settings"));
  winA.document.getElementById("copilot-provider-kind").value = "openai";
  winA.document.getElementById("copilot-provider-url").value = "https://api.openai.com/v1";
  winA.document.getElementById("copilot-provider-model").value = "gpt-5";
  winA.document.getElementById("copilot-reasoning-effort").value = "high";
  winA.document.getElementById("copilot-provider-key").value = "sk-shared-window-secret";
  winA.userClick(winA.document.getElementById("btn-copilot-model-ok"));
  await flushAsyncTurns(12);

  assert.equal(sharedRamAndDisk.activeProvider, "openai");
  assert.equal(sharedRamAndDisk.activeModel, "gpt-5");
  assert.equal(sharedRamAndDisk.reasoningEffort, "high");
  assert.equal(sharedRamAndDisk.keysByProvider.openai, "sk-shared-window-secret");
  assert.equal(sharedRamAndDisk.keyUrlsByProvider.openai, "https://api.openai.com/v1");
  assert.equal(lsWinA.getItem("consorsoffice.copilot.prefs.v1"), null, "desktop shell never writes prefs to localStorage");

  // Window B opens in the same desktop process -> syncs shared key, URL binding, and model immediately on boot/focus.
  const winB = await createWorkspaceHarness({
    search: "?module=SHEET&win=w-pd495-b",
    shellCommands: shellA,
    localStorage: createMemoryStorage(),
  });
  await flushAsyncTurns(12);
  assert.equal(winB.document.getElementById("copilot-model-btn-text").textContent, "GPT-5 · 높음");

  // Deleting API key via clear-key button removes key + URL binding across windows cleanly.
  winB.userClick(winB.document.getElementById("btn-copilot-toggle"));
  winB.userClick(winB.document.getElementById("btn-copilot-settings"));
  const clearBtn = winB.document.getElementById("btn-copilot-clear-key");
  assert.equal(clearBtn.hidden, false, "clear-key button shown when key exists");
  winB.userClick(clearBtn);
  await flushAsyncTurns(8);
  assert.equal(sharedRamAndDisk.keysByProvider.openai, undefined);
  assert.equal(sharedRamAndDisk.keyUrlsByProvider.openai, undefined);
  assert.equal(clearBtn.hidden, true);

  // Focus event on Window A picks up cleared key immediately.
  winA.sandbox.dispatchWindowEvent("focus");
  await flushAsyncTurns(8);
  winA.userClick(winA.document.getElementById("btn-copilot-settings"));
  assert.equal(winA.document.getElementById("copilot-provider-key").placeholder, "");

  // Browser fallback (--serve): saves ONLY non-secret prefs in localStorage, rejects tampered secret records.
  const fallbackLs = createMemoryStorage();
  const hFallback1 = await createWorkspaceHarness({
    search: "?module=DOC&win=w-pd495-fb1",
    localStorage: fallbackLs,
    httpFetch: async (_url, init) => {
      const req = JSON.parse(JSON.parse(init?.body || "{}").payload || "{}");
      if (req.action === "copilot_list_models") {
        return { ok: true, status: 200, async text() { return JSON.stringify({ status: "ok", models: [{ id: "gpt-4o", name: "GPT-4o", supportsReasoning: false }] }); } };
      }
      return { ok: true, status: 200, async text() { return JSON.stringify({ status: "ok" }); } };
    },
  });
  await flushAsyncTurns(8);
  hFallback1.userClick(hFallback1.document.getElementById("btn-copilot-toggle"));
  hFallback1.userClick(hFallback1.document.getElementById("btn-copilot-settings"));
  hFallback1.document.getElementById("copilot-provider-kind").value = "openai";
  hFallback1.document.getElementById("copilot-provider-url").value = "https://api.openai.com/v1";
  hFallback1.document.getElementById("copilot-provider-model").value = "gpt-4o";
  hFallback1.document.getElementById("copilot-provider-key").value = "sk-browser-must-never-persist";
  hFallback1.userClick(hFallback1.document.getElementById("btn-copilot-model-ok"));
  await flushAsyncTurns(10);

  const storedRaw = fallbackLs.getItem("consorsoffice.copilot.prefs.v1");
  assert.ok(storedRaw, "non-secret prefs persisted in browser localStorage");
  assert.equal(storedRaw.includes("sk-browser-must-never-persist"), false);
  assert.equal(storedRaw.includes("apiKey"), false);
  assert.equal(storedRaw.includes("keysByProvider"), false);

  const hFallback2 = await createWorkspaceHarness({
    search: "?module=DOC&win=w-pd495-fb2",
    localStorage: fallbackLs,
  });
  await flushAsyncTurns(8);
  assert.equal(hFallback2.document.getElementById("copilot-model-btn-text").textContent, "gpt-4o");

  // Tampered fallback JSON containing apiKey is discarded fail-closed.
  const tamperedLs = createMemoryStorage();
  tamperedLs.setItem("consorsoffice.copilot.prefs.v1", JSON.stringify({ activeProvider: "openai", activeModel: "gpt-4o", apiKey: "sk-evil" }));
  const hTampered = await createWorkspaceHarness({ search: "?module=DOC&win=w-pd495-bad", localStorage: tamperedLs });
  await flushAsyncTurns(8);
  assert.equal(hTampered.document.getElementById("copilot-model-btn-text").textContent, "모델 선택");
});

test("PD-495 Axis 2 & 3a: thread history LRU 24/512KiB, switch/delete/new-chat, inline edit branch, and usage meter", async () => {
  const ls = createMemoryStorage();
  let turnNum = 0;
  const sentRequests = [];
  const h = await createWorkspaceHarness({
    search: "?module=DOC&win=w-pd495-threads",
    localStorage: ls,
    tauriInvoke: async (_cmd, { payload }) => {
      const req = JSON.parse(payload || "{}");
      if (req.action === "copilot_list_models") {
        return { status: "ok", models: [{ id: "llama3.2", name: "Llama 3.2", contextWindow: 128000, supportsReasoning: false }] };
      }
      if (req.action === "copilot_run") {
        sentRequests.push(req);
        turnNum += 1;
        return {
          status: "ok",
          mode: req.mode,
          reply: `응답 ${turnNum}: ${req.prompt}`,
          updatedInPlace: false,
          operations: [],
          locations: [],
          usage: { inputTokens: 800, outputTokens: 400, cachedTokens: 0, reasoningTokens: 0, costNanoUsd: 4200000 },
        };
      }
      return { status: "ok" };
    },
  });
  await flushAsyncTurns(8);
  const { document, userClick } = h;

  userClick(document.getElementById("btn-copilot-toggle"));
  userClick(document.getElementById("btn-copilot-model"));
  userClick(document.querySelector('#copilot-model-menu button[data-quick-kind="ollama"]'));
  await flushAsyncTurns(6);

  const send = async (text) => {
    const inp = document.getElementById("copilot-input");
    inp.value = text;
    inp.dispatchEvent({ type: "input", target: inp });
    userClick(document.getElementById("btn-copilot-send"));
    await flushAsyncTurns(16);
  };

  assert.equal(document.getElementById("copilot-usage-meter").hidden, true, "usage meter hidden before tokens");
  await send("첫 질문");
  await send("둘째 질문");
  const meter1 = document.getElementById("copilot-usage-meter");
  assert.equal(meter1.hidden, false);
  assert.match(meter1.textContent, /2\.4K 토큰/);
  assert.match(meter1.textContent, /\$0\.0084/);

  // Inline edit on second user message: test IME guard, Esc cancel, then submit edit & branch.
  const rowsBefore = Array.from(document.querySelectorAll("#copilot-thread .eo-copilot-row"));
  assert.equal(rowsBefore.length, 4);
  userClick(clickUserMeta(rowsBefore[2], "eo-copilot-edit-btn"));
  await flushAsyncTurns(4);
  let ta = document.querySelector(".eo-copilot-edit-textarea");
  assert.ok(ta, "inline edit textarea opens");
  ta.dispatchEvent({ type: "keydown", key: "Escape", preventDefault() {}, stopPropagation() {} });
  assert.equal(document.querySelector(".eo-copilot-edit-textarea"), null, "Escape cancels edit");

  userClick(clickUserMeta(document.querySelectorAll("#copilot-thread .eo-copilot-row")[2], "eo-copilot-edit-btn"));
  await flushAsyncTurns(4);
  ta = document.querySelector(".eo-copilot-edit-textarea");
  ta.value = "수정된 둘째 질문";
  ta.dispatchEvent({ type: "keydown", key: "Enter", isComposing: true, preventDefault() {}, stopPropagation() {} });
  assert.equal(sentRequests.length, 2, "IME Enter must not submit edit");
  userClick(document.querySelector(".eo-copilot-edit-submit"));
  await flushAsyncTurns(16);

  assert.equal(sentRequests.length, 3);
  assert.equal(sentRequests[2].prompt, "수정된 둘째 질문");
  assert.deepEqual(sentRequests[2].history.map((m) => m.text), ["첫 질문", "응답 1: 첫 질문"], "prior turn kept, truncated from edited point");

  // Original branch + edited thread are both in history menu; switching restores previous branch!
  userClick(document.getElementById("btn-copilot-history"));
  await flushAsyncTurns(4);
  const items = Array.from(document.querySelectorAll("#copilot-history-menu .eo-copilot-history-pick"));
  assert.equal(items.length, 2, "edited branch + saved original branch in history menu");

  // New chat clears thread and resets usage meter while keeping saved threads.
  userClick(document.getElementById("btn-copilot-more"));
  userClick(document.getElementById("btn-copilot-new"));
  await flushAsyncTurns(6);
  assert.equal(document.querySelectorAll("#copilot-thread .eo-copilot-row").length, 0);
  assert.equal(document.getElementById("copilot-usage-meter").hidden, true);

  // Switch back to saved branch thread containing pre-edit "둘째 질문" and restore usage meter.
  userClick(document.getElementById("btn-copilot-history"));
  await flushAsyncTurns(4);
  const picks = Array.from(document.querySelectorAll("#copilot-history-menu .eo-copilot-history-pick"));
  assert.equal(picks.length, 2);
  const oldBranchPick = picks.find((btn) => btn.dataset.threadId.startsWith("th-br-"));
  assert.ok(oldBranchPick);
  userClick(oldBranchPick);
  await flushAsyncTurns(6);
  const restoredText = document.getElementById("copilot-thread").textContent;
  assert.match(restoredText, /둘째 질문/);
  assert.doesNotMatch(restoredText, /수정된 둘째 질문/);
  assert.equal(document.getElementById("copilot-usage-meter").hidden, false);

  // Delete one thread from history menu cleanly without closing menu.
  userClick(document.getElementById("btn-copilot-history"));
  await flushAsyncTurns(4);
  const delBtn = document.querySelector("#copilot-history-menu .eo-copilot-history-del");
  assert.equal(delBtn.disabled, false, "history delete button must be enabled when idle");
  userClick(delBtn);
  await flushAsyncTurns(4);
  assert.equal(document.querySelectorAll("#copilot-history-menu .eo-copilot-history-pick").length, 1);

  // Direct store test: enforce 24 thread cap, 64 msg cap, and 512 KiB byte budget LRU eviction + strip forbidden keys.
  const capMem = createMemoryStorage();
  const store = h.host.__CONSORSOFFICE_COPILOT_THREADS__.createCopilotThreadStore({ getStorage: () => capMem });
  for (let i = 1; i <= 30; i += 1) {
    store.saveThread({
      id: `t-${i}`,
      module: "DOC",
      updatedAt: 1000 + i,
      messages: [{ id: `u-${i}`, role: "user", text: `질문 ${i}`, at: i }],
    });
  }
  const capped = store.list();
  assert.equal(capped.length, 24);
  assert.equal(capped[0].id, "t-30");
  assert.equal(capped.at(-1).id, "t-7");

  const manyMsgs = Array.from({ length: 70 }, (_, idx) => ({ id: `m-${idx}`, role: "user", text: `q${idx}`, at: idx + 1 }));
  const savedCapMsgs = store.saveThread({ id: "t-msg-cap", module: "DOC", updatedAt: 9999, messages: manyMsgs });
  assert.equal(savedCapMsgs.messages.length, 64);

  const corruptMem = createMemoryStorage();
  corruptMem.setItem("consorsoffice.copilot.threads.v1", "{bad-json");
  const corruptStore = h.host.__CONSORSOFFICE_COPILOT_THREADS__.createCopilotThreadStore({ getStorage: () => corruptMem });
  assert.deepEqual(corruptStore.list(), []);

  // 512 KiB byte budget LRU eviction & exclusion of ephemeral/secret fields.
  const mem = createMemoryStorage();
  const byteStore = h.host.__CONSORSOFFICE_COPILOT_THREADS__.createCopilotThreadStore({ getStorage: () => mem });
  const bigReply = "가".repeat(35000); // ~105 KiB UTF-8
  for (let i = 1; i <= 8; i += 1) {
    byteStore.saveThread({
      id: `big-${i}`,
      module: "DOC",
      updatedAt: 5000 + i,
      messages: [
        { id: "u", role: "user", text: "q", at: 1 },
        { id: "a", role: "assistant", reply: bigReply, pending: false, streaming: false, change: { fn: () => {} }, apiKey: "sk-leak", at: 2 },
        { id: "a-live", role: "assistant", reply: "in-flight", pending: true, streaming: true, at: 3 },
      ],
    });
  }
  const persisted = mem.getItem("consorsoffice.copilot.threads.v1");
  assert.ok(Buffer.byteLength(persisted, "utf8") <= 512 * 1024, "total stored threads stay <= 512 KiB");
  assert.equal(persisted.includes("sk-leak"), false);
  assert.equal(persisted.includes("in-flight"), false);
  assert.equal(persisted.includes('"streaming":true'), false);
  assert.equal(persisted.includes('"pending":true'), false);
  assert.ok(byteStore.list().length < 8 && byteStore.list().length >= 1, "LRU trimmed oldest oversized threads");
});

test("PD-495 Axis 3b & 3c: PII protection badge, 1-turn allowPiiOnce non-sticky override, and key maxlength 4096", async () => {
  assert.match(INDEX_HTML, /id="copilot-provider-key"[^>]*maxlength="4096"/);
  const requests = [];
  const h = await createWorkspaceHarness({
    search: "?module=DOC&win=w-pd495-pii",
    tauriInvoke: async (_cmd, { payload }) => {
      const req = JSON.parse(payload || "{}");
      if (req.action === "copilot_list_models") {
        return { status: "ok", models: [{ id: "llama3.2", name: "Llama 3.2", contextWindow: 128000, supportsReasoning: false }] };
      }
      if (req.action === "copilot_run") {
        requests.push(req);
        const rawSent = Boolean(req.allowPiiOnce);
        return {
          status: "ok",
          mode: req.mode,
          reply: rawSent ? "원문 응답" : "보호된 응답",
          updatedInPlace: false,
          operations: [],
          locations: [],
          piiProtected: !rawSent,
          piiRedactedCount: rawSent ? 0 : 2,
        };
      }
      return { status: "ok" };
    },
  });
  await flushAsyncTurns(8);
  const { document, userClick } = h;
  userClick(document.getElementById("btn-copilot-toggle"));
  userClick(document.getElementById("btn-copilot-settings"));
  document.getElementById("copilot-provider-kind").value = "openai";
  document.getElementById("copilot-provider-url").value = "https://api.openai.com/v1";
  document.getElementById("copilot-provider-model").value = "gpt-4o";
  document.getElementById("copilot-provider-key").value = "sk-remote";
  userClick(document.getElementById("btn-copilot-model-ok"));
  await flushAsyncTurns(10);

  const sendText = async (text) => {
    const inp = document.getElementById("copilot-input");
    inp.value = text;
    inp.dispatchEvent({ type: "input", target: inp });
    userClick(document.getElementById("btn-copilot-send"));
    await flushAsyncTurns(14);
  };

  await sendText("test@example.com 010-1234-5678");
  assert.equal(requests[0].allowPiiOnce, undefined);
  const badge = document.querySelector(".eo-copilot-pii-badge");
  assert.equal(badge?.textContent, "개인정보 보호 · 2건");

  const overrideBtn = document.querySelector(".eo-copilot-pii-override-btn");
  assert.equal(overrideBtn?.textContent, "원문으로 다시 보내기");
  userClick(overrideBtn);
  await flushAsyncTurns(14);
  assert.equal(requests[1].allowPiiOnce, true);
  assert.equal(document.querySelector(".eo-copilot-pii-badge"), null);

  // Immediately following normal send must reset allowPiiOnce to default (undefined/false).
  await sendText("다음 질문");
  assert.equal(requests[2].allowPiiOnce, undefined, "allowPiiOnce must never persist to subsequent turns");
});

test("PD-495 Axis 4: closed hot-path does zero selection DOM scans and non-standard attributes are removed with working menu arrows", async () => {
  assert.equal(/\bclosedby\s*=/.test(INDEX_HTML), false, "closedby attribute removed from index.html");
  assert.equal(/\bfocusgroup\s*=/.test(INDEX_HTML), false, "focusgroup attribute removed from index.html");
  assert.equal(/\[focusgroup/.test(COPILOT_CSS), false, "[focusgroup] CSS selector removed from copilot.css");

  // Simulate host exposing native focusGroup prototype property to prove JS arrow nav no longer skips!
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-pd495-hotpath" });
  await flushAsyncTurns(8);
  const { document, userClick, host } = h;
  host.HTMLElement = { prototype: { focusGroup: {} } };

  assert.equal(document.getElementById("copilot-model-dialog").getAttribute("closedby"), null);
  const groupEl = document.getElementById("copilot-model-menu-group");
  assert.equal(groupEl.getAttribute("focusgroup"), null);
  assert.equal(groupEl.getAttribute("role"), "menu");

  // Deterministic DOM scan call counter while Copilot panel is closed!
  const editor = document.getElementById("doc-editor");
  let selectionRowLookups = 0;
  let selectionCalls = 0;
  const origGetById = document.getElementById.bind(document);
  document.getElementById = (id) => {
    if (id === "copilot-selection-row" || id === "copilot-command-row") selectionRowLookups += 1;
    return origGetById(id);
  };
  const origGetSelection = document.getSelection ? document.getSelection.bind(document) : null;
  if (origGetSelection) {
    document.getSelection = () => {
      selectionCalls += 1;
      return origGetSelection();
    };
  }

  for (let i = 0; i < 20; i += 1) {
    document.dispatchEvent({ type: "keyup", target: editor });
    document.dispatchEvent({ type: "input", target: editor });
    document.dispatchEvent({ type: "click", target: editor });
    document.dispatchEvent({ type: "focusin", target: editor });
  }
  assert.equal(selectionRowLookups, 0, "closed copilot does 0 selection-row lookups across 80 events");
  assert.equal(selectionCalls, 0, "closed copilot triggers 0 getSelection scans across 80 events");

  // Opening updates immediately; closing hides rows once and stays idle afterward.
  userClick(document.getElementById("btn-copilot-toggle"));
  assert.ok(selectionRowLookups > 0, "opening copilot syncs selection immediately");
  userClick(document.getElementById("btn-copilot-close"));
  const afterCloseLookups = selectionRowLookups;
  for (let i = 0; i < 10; i += 1) {
    document.dispatchEvent({ type: "keyup", target: editor });
    document.dispatchEvent({ type: "click", target: editor });
  }
  assert.equal(selectionRowLookups, afterCloseLookups, "no more selection lookups after close");

  // Reopen & test keyboard navigation in model menu (ArrowDown / ArrowUp / Home / End / Escape).
  userClick(document.getElementById("btn-copilot-toggle"));
  const modelBtn = document.getElementById("btn-copilot-model");
  modelBtn.dispatchEvent({ type: "keydown", key: "ArrowDown", preventDefault() {}, stopPropagation() {} });
  const items = Array.from(groupEl.querySelectorAll("button")).filter((b) => !b.disabled);
  assert.ok(items.length >= 2);
  assert.equal(document.activeElement, items[0]);
  groupEl.dispatchEvent({ type: "keydown", key: "ArrowDown", preventDefault() {}, stopPropagation() {} });
  assert.equal(document.activeElement, items[1]);
  groupEl.dispatchEvent({ type: "keydown", key: "End", preventDefault() {}, stopPropagation() {} });
  assert.equal(document.activeElement, items.at(-1));
  groupEl.dispatchEvent({ type: "keydown", key: "Home", preventDefault() {}, stopPropagation() {} });
  assert.equal(document.activeElement, items[0]);
  groupEl.dispatchEvent({ type: "keydown", key: "Escape", preventDefault() {}, stopPropagation() {} });
  assert.equal(document.getElementById("copilot-model-menu").hidden, true);
});

test("PD-495 Fix 1 (Review): delta sync stops discoverModelsLive key resurrection, toggleMenu race, and stale openDialog", async () => {
  const { state: shared, shell } = createDeltaSharedShell();
  let holdDiscover = false;
  let resolveDiscover;
  const discoverPending = new Promise((r) => { resolveDiscover = r; });

  const winA = await createWorkspaceHarness({
    search: "?module=DOC&win=w-race-a",
    shellCommands: shell,
    localStorage: createMemoryStorage(),
    tauriInvoke: async (_cmd, { payload }) => {
      const req = JSON.parse(payload || "{}");
      if (req.action === "copilot_list_models") {
        if (holdDiscover) {
          const list = await discoverPending;
          return { status: "ok", models: list };
        }
        return { status: "ok", models: [{ id: "gpt-5", name: "GPT-5", contextWindow: 400000, supportsReasoning: true }] };
      }
      return { status: "ok" };
    },
  });
  const winB = await createWorkspaceHarness({
    search: "?module=SHEET&win=w-race-b",
    shellCommands: shell,
    localStorage: createMemoryStorage(),
  });
  await flushAsyncTurns(10);

  // Set up OpenAI + Anthropic keys on Window A (setup resolves model list immediately).
  winA.userClick(winA.document.getElementById("btn-copilot-toggle"));
  winA.userClick(winA.document.getElementById("btn-copilot-settings"));
  winA.document.getElementById("copilot-provider-kind").value = "anthropic";
  winA.document.getElementById("copilot-provider-url").value = "https://api.anthropic.com/v1";
  winA.document.getElementById("copilot-provider-model").value = "claude-sonnet-4";
  winA.document.getElementById("copilot-provider-key").value = "sk-ant-keep";
  winA.userClick(winA.document.getElementById("btn-copilot-model-ok"));
  await flushAsyncTurns(10);

  winA.userClick(winA.document.getElementById("btn-copilot-settings"));
  winA.document.getElementById("copilot-provider-kind").value = "openai";
  winA.document.getElementById("copilot-provider-url").value = "https://api.openai.com/v1";
  winA.document.getElementById("copilot-provider-model").value = "gpt-5";
  winA.document.getElementById("copilot-provider-key").value = "sk-win-a";
  winA.userClick(winA.document.getElementById("btn-copilot-model-ok"));
  await flushAsyncTurns(10);
  assert.equal(shared.keysByProvider.openai, "sk-win-a");

  // Start in-flight discoverModelsLive from Window A menu refresh, THEN delete OpenAI key from Window B.
  holdDiscover = true;
  winA.userClick(winA.document.getElementById("btn-copilot-model"));
  winA.userClick(winA.document.getElementById("btn-copilot-menu-refresh"));
  await flushAsyncTurns(2);

  winB.sandbox.dispatchWindowEvent("focus");
  await flushAsyncTurns(10);
  winB.userClick(winB.document.getElementById("btn-copilot-toggle"));
  winB.userClick(winB.document.getElementById("btn-copilot-settings"));
  winB.userClick(winB.document.getElementById("btn-copilot-clear-key"));
  await flushAsyncTurns(10);
  assert.equal(shared.keysByProvider.openai, undefined);

  // Window A model discovery finishes AFTER Window B cleared OpenAI key -> must NOT resurrect OpenAI key!
  resolveDiscover([{ id: "gpt-5-live", name: "GPT-5 Live", contextWindow: 400000, supportsReasoning: true }]);
  await flushAsyncTurns(12);
  holdDiscover = false;
  assert.equal(shared.keysByProvider.openai, undefined, "discoverModelsLive must not resurrect deleted OpenAI key");
  assert.equal(shared.keysByProvider.anthropic, "sk-ant-keep", "unrelated Anthropic key remains intact");
  assert.equal(shared.discoveredByProvider.openai?.[0]?.id, "gpt-5-live");

  // Race B: toggleMenu async get delayed; user picks effort "low" BEFORE get resolves -> effort wins without clobbering!
  let resolveMenuSync;
  const delayedShell = {
    ...shell,
    get_copilot_shared_state: () => new Promise((r) => { resolveMenuSync = r; }),
  };
  const winC = await createWorkspaceHarness({
    search: "?module=DOC&win=w-race-c",
    shellCommands: delayedShell,
    localStorage: createMemoryStorage(),
  });
  // First seed winC synchronously by resolving initial sync.
  await flushAsyncTurns(2);
  resolveMenuSync(JSON.parse(JSON.stringify(shared)));
  await flushAsyncTurns(8);

  winC.userClick(winC.document.getElementById("btn-copilot-toggle"));
  winC.userClick(winC.document.getElementById("btn-copilot-model")); // starts pending sync #2
  await flushAsyncTurns(2);
  // Capture stale snapshot before Window B switched to Anthropic, then resolve AFTER user clicks "low".
  const staleSnap = JSON.parse(JSON.stringify(shared));
  winC.userClick(winC.document.querySelector('#copilot-model-menu [data-effort-choice="low"]'));
  await flushAsyncTurns(2);
  resolveMenuSync(staleSnap);
  await flushAsyncTurns(10);
  assert.equal(shared.reasoningEffort, "low", "user click while toggleMenu sync pending wins");
  assert.equal(shared.urlsByProvider.anthropic, "https://api.anthropic.com/v1", "delta patch preserves Anthropic URL");
  assert.equal(shared.keysByProvider.anthropic, "sk-ant-keep", "delta patch preserves Anthropic key");

  // Race C: openDialog pulls fresh state into open dialog unless user is actively typing.
  winB.userClick(winB.document.getElementById("btn-copilot-model"));
  winB.userClick(winB.document.querySelector('#copilot-model-menu [data-quick-kind="anthropic"]'));
  await flushAsyncTurns(8);
  winA.userClick(winA.document.getElementById("btn-copilot-settings"));
  await flushAsyncTurns(10);
  assert.equal(winA.document.getElementById("copilot-provider-kind").value, "anthropic", "openDialog synced open fields");
  assert.equal(winA.document.getElementById("copilot-provider-key").placeholder, "저장됨");

  // Dirty guard: if user starts typing key, subsequent background sync must not overwrite user edits.
  const keyEl = winA.document.getElementById("copilot-provider-key");
  keyEl.value = "sk-typing-in-progress";
  keyEl.dispatchEvent({ type: "input", target: keyEl });
  shared.activeProvider = "openai";
  shared.version += 1;
  winA.sandbox.dispatchWindowEvent("focus");
  await flushAsyncTurns(8);
  assert.equal(winA.document.getElementById("copilot-provider-kind").value, "anthropic", "dirty dialog retains user kind");
  assert.equal(winA.document.getElementById("copilot-provider-key").value, "sk-typing-in-progress");
});

test("PD-495 Fix 3, 4 & 5 (Review): non-billed $0.00 omitted, editAndBranch resets anchor/usage, history delete keeps focus", async () => {
  const ls = createMemoryStorage();
  const requests = [];
  let pendingReplyResolve = null;
  let holdSecondTurn = false;
  let turnNum = 0;

  const h = await createWorkspaceHarness({
    search: "?module=DOC&win=w-pd495-fix345",
    localStorage: ls,
    tauriInvoke: async (_cmd, { payload }) => {
      const req = JSON.parse(payload || "{}");
      if (req.action === "copilot_list_models") {
        return { status: "ok", models: [{ id: "llama3.2", name: "Llama 3.2", contextWindow: 128000, supportsReasoning: false }] };
      }
      if (req.action === "copilot_run") {
        requests.push(req);
        turnNum += 1;
        if (holdSecondTurn && requests.length === 4) {
          await new Promise((r) => { pendingReplyResolve = r; });
        }
        const billed = turnNum === 2;
        return {
          status: "ok",
          mode: req.mode,
          reply: `응답 ${turnNum}`,
          compactedHistory: [{ role: "user", content: req.prompt }],
          updatedInPlace: false,
          operations: [],
          locations: [],
          usage: billed
            ? { inputTokens: 2000, outputTokens: 1000, cachedTokens: 0, reasoningTokens: 0, costNanoUsd: 5000000 }
            : { inputTokens: 800, outputTokens: 400, cachedTokens: 0, reasoningTokens: 0 },
        };
      }
      return { status: "ok" };
    },
  });
  await flushAsyncTurns(8);
  const { document, userClick } = h;
  userClick(document.getElementById("btn-copilot-toggle"));
  userClick(document.getElementById("btn-copilot-model"));
  userClick(document.querySelector('#copilot-model-menu button[data-quick-kind="ollama"]'));
  await flushAsyncTurns(6);

  const send = async (text) => {
    const inp = document.getElementById("copilot-input");
    inp.value = text;
    inp.dispatchEvent({ type: "input", target: inp });
    userClick(document.getElementById("btn-copilot-send"));
    await flushAsyncTurns(16);
  };

  // Thread 1: Turn 1 (non-billed, 1.2K), then Turn 2 (billed, +3K => 4.2K & $0.0050).
  await send("스레드1-첫질문");
  assert.doesNotMatch(document.getElementById("copilot-usage-meter").textContent, /\$0\.00/);
  await send("스레드1-둘째질문");
  assert.match(document.getElementById("copilot-usage-meter").textContent, /\$0\.0050/);

  // New chat -> Thread 2 (non-billed, 1.2K only).
  userClick(document.getElementById("btn-copilot-more"));
  userClick(document.getElementById("btn-copilot-new"));
  await flushAsyncTurns(4);
  await send("스레드2-비과금");
  assert.doesNotMatch(document.getElementById("copilot-usage-meter").textContent, /\$/);

  // Switch away and back to Thread 2 -> must NEVER restore fake $0.00!
  userClick(document.getElementById("btn-copilot-history"));
  await flushAsyncTurns(4);
  const picks1 = Array.from(document.querySelectorAll("#copilot-history-menu .eo-copilot-history-pick"));
  const t1Pick = picks1.find((b) => b.textContent.includes("스레드1-첫질문"));
  const t2Pick = picks1.find((b) => b.textContent.includes("스레드2-비과금"));
  userClick(t1Pick);
  await flushAsyncTurns(6);
  userClick(document.getElementById("btn-copilot-history"));
  await flushAsyncTurns(4);
  userClick(Array.from(document.querySelectorAll("#copilot-history-menu .eo-copilot-history-pick")).find((b) => b.dataset.threadId === t2Pick.dataset.threadId));
  await flushAsyncTurns(6);
  assert.match(document.getElementById("copilot-usage-meter").textContent, /1\.2K 토큰/);
  assert.doesNotMatch(document.getElementById("copilot-usage-meter").textContent, /\$/, "non-billed thread switch must not show $0.00");

  // Switch back to Thread 1 and edit Turn 2 -> usage meter must drop Turn 2's $0.0050 immediately BEFORE Turn 2-new finishes!
  userClick(document.getElementById("btn-copilot-history"));
  await flushAsyncTurns(4);
  userClick(Array.from(document.querySelectorAll("#copilot-history-menu .eo-copilot-history-pick")).find((b) => b.dataset.threadId === t1Pick.dataset.threadId));
  await flushAsyncTurns(6);
  holdSecondTurn = true;
  const rows = Array.from(document.querySelectorAll("#copilot-thread .eo-copilot-row"));
  userClick(clickUserMeta(rows[2], "eo-copilot-edit-btn"));
  await flushAsyncTurns(4);
  const ta = document.querySelector(".eo-copilot-edit-textarea");
  ta.value = "분기된 둘째 질문";
  userClick(document.querySelector(".eo-copilot-edit-submit"));
  await flushAsyncTurns(6);
  assert.match(document.getElementById("copilot-usage-meter").textContent, /1\.2K 토큰/);
  assert.doesNotMatch(document.getElementById("copilot-usage-meter").textContent, /\$0\.0050/, "pruned turn cost removed");
  pendingReplyResolve();
  await flushAsyncTurns(14);
  holdSecondTurn = false;

  // Create Thread 3 so history menu has 3+ items, then test keyboard focus preservation on delete (3 -> 2 -> 1 -> 0).
  userClick(document.getElementById("btn-copilot-more"));
  userClick(document.getElementById("btn-copilot-new"));
  await flushAsyncTurns(4);
  await send("스레드3");
  userClick(document.getElementById("btn-copilot-history"));
  await flushAsyncTurns(4);
  let delBtns = Array.from(document.querySelectorAll("#copilot-history-menu .eo-copilot-history-del"));
  assert.ok(delBtns.length >= 3);
  while (delBtns.length > 2) {
    userClick(delBtns[0]);
    await flushAsyncTurns(2);
    const curPicks = Array.from(document.querySelectorAll("#copilot-history-menu .eo-copilot-history-pick"));
    assert.equal(document.activeElement, curPicks[0], "deleting first history item focuses next item button");
    delBtns = Array.from(document.querySelectorAll("#copilot-history-menu .eo-copilot-history-del"));
  }
  userClick(delBtns[1]); // delete last item in 2-item list -> focuses item 0
  await flushAsyncTurns(2);
  const lastPick = document.querySelectorAll("#copilot-history-menu .eo-copilot-history-pick");
  assert.equal(lastPick.length, 1);
  assert.equal(document.activeElement, lastPick[0], "deleting last item focuses previous remaining item");
  userClick(document.querySelector("#copilot-history-menu .eo-copilot-history-del"));
  await flushAsyncTurns(2);
  assert.equal(document.activeElement, document.getElementById("btn-copilot-history"), "emptying history restores focus to trigger");
});

test("PD-495 Fix 2 & 4 (Review): resendRawPii & regenerateLast guard selection target, cross-module, key, undo rollback, and non-last branch", async () => {
  const { state: shared, shell } = createDeltaSharedShell();
  const ls = createMemoryStorage();
  const requests = [];
  let modeReply = "protect";

  const h = await createWorkspaceHarness({
    search: "?module=DOC&win=w-pd495-pii-fix",
    shellCommands: shell,
    localStorage: ls,
    matchMedia: (q) => ({ matches: String(q).includes("prefers-reduced-motion"), addEventListener() {}, removeEventListener() {} }),
    tauriInvoke: async (_cmd, { payload }) => {
      const req = JSON.parse(payload || "{}");
      if (req.action === "copilot_list_models") {
        return { status: "ok", models: [{ id: "gpt-4o", name: "GPT-4o", supportsReasoning: false }] };
      }
      if (req.action === "copilot_run") {
        requests.push(req);
        if (modeReply === "draft_pii" && !req.allowPiiOnce) {
          return {
            status: "ok",
            mode: "edit",
            reply: "문단을 추가했습니다.",
            updatedInPlace: true,
            operations: [{ op: "doc.append", paragraphs: ["초안 추가 문단"] }],
            locations: [],
            piiProtected: !req.allowPiiOnce,
            piiRedactedCount: req.allowPiiOnce ? 0 : 1,
          };
        }
        return {
          status: "ok",
          mode: req.mode || "ask",
          reply: req.allowPiiOnce ? "원문 완료" : "보호 완료",
          updatedInPlace: false,
          operations: [],
          locations: [],
          piiProtected: !req.allowPiiOnce,
          piiRedactedCount: req.allowPiiOnce ? 0 : 2,
        };
      }
      return { status: "ok" };
    },
  });
  await flushAsyncTurns(8);
  const { document, userClick, host } = h;

  userClick(document.getElementById("btn-copilot-toggle"));
  userClick(document.getElementById("btn-copilot-settings"));
  document.getElementById("copilot-provider-kind").value = "openai";
  document.getElementById("copilot-provider-url").value = "https://api.openai.com/v1";
  document.getElementById("copilot-provider-model").value = "gpt-4o";
  document.getElementById("copilot-provider-key").value = "sk-pii-test";
  userClick(document.getElementById("btn-copilot-model-ok"));
  await flushAsyncTurns(10);

  // 2a: Selection command keeps live target & targetSnapshot when clicking 원문으로 다시 보내기.
  const editor = document.getElementById("doc-editor");
  const p0 = editor.querySelector("p");
  p0.textContent = "선택 원문 문단";
  host.getSelection = () => ({
    rangeCount: 1,
    isCollapsed: false,
    toString: () => "선택 원문 문단",
    getRangeAt: () => ({
      collapsed: false,
      startContainer: p0,
      startOffset: 0,
      endContainer: p0,
      endOffset: 1,
      commonAncestorContainer: p0,
      toString: () => "선택 원문 문단",
    }),
  });
  document.dispatchEvent({ type: "keyup", target: editor });
  await flushAsyncTurns(4);
  const cmdChip = document.querySelector("#copilot-command-row button");
  assert.ok(cmdChip, "selection command chip visible");
  userClick(cmdChip);
  await flushAsyncTurns(16);
  const selCmdName = requests[0].command;
  assert.ok(selCmdName && requests[0].selection.paragraphIndex === 0);

  userClick(document.querySelector(".eo-copilot-pii-override-btn"));
  await flushAsyncTurns(16);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].allowPiiOnce, true);
  assert.equal(requests[1].command, selCmdName, "selection command preserved on raw PII resend");
  assert.equal(requests[1].selection.paragraphIndex, 0, "selection target preserved on raw PII resend");

  // 2d & 2e: Non-last-turn resendRawPii + applied draft rollback!
  const sendText = async (text) => {
    const inp = document.getElementById("copilot-input");
    inp.value = text;
    inp.dispatchEvent({ type: "input", target: inp });
    userClick(document.getElementById("btn-copilot-send"));
    await flushAsyncTurns(16);
  };
  await sendText("첫 일반 질문"); // protected (piiRedactedCount: 2 -> first .eo-copilot-pii-override-btn)
  modeReply = "draft_pii";
  await sendText("둘째 편집 질문"); // applied draft appending "초안 추가 문단" + piiRedactedCount: 1
  assert.equal(editor.textContent.includes("초안 추가 문단"), true, "draft applied to doc-editor");

  // Last-turn resendRawPii on an applied turn must undo its own edit before resending raw.
  const allOverridesAfterDraft = document.querySelectorAll(".eo-copilot-pii-override-btn");
  userClick(allOverridesAfterDraft[allOverridesAfterDraft.length - 1]);
  await flushAsyncTurns(18);
  assert.equal(editor.textContent.includes("초안 추가 문단"), false, "last-turn applied edit rolled back before raw PII resend");
  assert.equal(requests.at(-1).allowPiiOnce, true);
  assert.equal(requests.at(-1).prompt, "둘째 편집 질문");

  await sendText("셋째 편집 질문"); // applied draft appending another paragraph while "첫 일반 질문" stays non-last
  assert.equal(editor.textContent.includes("초안 추가 문단"), true);

  // Click override on NON-LAST turn (첫 일반 질문)! Must rollback "초안 추가 문단", branch copy, splice tail, and run 1 request with prior selection-only history!
  const beforeBranchReqCount = requests.length;
  const firstOverrideBtn = document.querySelectorAll(".eo-copilot-pii-override-btn")[0];
  userClick(firstOverrideBtn);
  await flushAsyncTurns(20);
  assert.equal(requests.length, beforeBranchReqCount + 1, `expected branch request, feedback=${document.getElementById("status-command-feedback")?.textContent}`);
  assert.equal(editor.textContent.includes("초안 추가 문단"), false, "applied edit rolled back before branching raw PII resend");
  const lastResent = requests.at(-1);
  assert.equal(lastResent.allowPiiOnce, true);
  assert.equal(lastResent.prompt, "첫 일반 질문");
  assert.equal(lastResent.history.some((m) => m.text.includes("셋째 편집 질문")), false, "pruned later turn from non-last raw PII branch");

  // 2c: Unconfigured model check before splicing! Delete key in shared store + focus, then click raw PII override on new turn -> zero splice!
  modeReply = "protect";
  await sendText("키 삭제 전 질문");
  const countBeforeUnconfig = requests.length;
  const rowsBeforeUnconfig = document.querySelectorAll("#copilot-thread .eo-copilot-row").length;
  delete shared.keysByProvider.openai;
  delete shared.keyUrlsByProvider.openai;
  shared.version += 1;
  h.sandbox.dispatchWindowEvent("focus");
  await flushAsyncTurns(8);
  userClick(document.querySelector(".eo-copilot-pii-override-btn"));
  await flushAsyncTurns(8);
  assert.equal(requests.length, countBeforeUnconfig, "unconfigured model blocks resendRawPii");
  assert.equal(document.querySelectorAll("#copilot-thread .eo-copilot-row").length, rowsBeforeUnconfig, "turns preserved on unconfigured abort");

  // Restore key & test cross-module + restored-thread selection-command Fail-Closed (both resendRawPii and regenerateLast).
  shared.keysByProvider.openai = "sk-pii-test";
  shared.keyUrlsByProvider.openai = "https://api.openai.com/v1";
  shared.version += 1;
  h.sandbox.dispatchWindowEvent("focus");
  await flushAsyncTurns(8);

  const threadsPayload = JSON.stringify([
    {
      id: "th-cross-mod",
      module: "SHEET",
      title: "시트 질문",
      updatedAt: Date.now() + 100,
      messages: [
        { id: "u-s", role: "user", text: "시트 합계", at: 1 },
        {
          id: "a-s",
          role: "assistant",
          reply: "시트 응답",
          at: 2,
          piiProtected: true,
          piiRedactedCount: 1,
          request: { prompt: "시트 합계", command: "", mode: "ask", mod: "SHEET", target: null, targetSnapshot: "" },
        },
      ],
    },
    {
      id: "th-restored-sel",
      module: "DOC",
      title: "복원된 선택 명령",
      updatedAt: Date.now() + 200,
      messages: [
        { id: "u-d", role: "user", text: "다시 쓰기", at: 1 },
        {
          id: "a-d",
          role: "assistant",
          reply: "복원된 응답",
          at: 2,
          piiProtected: true,
          piiRedactedCount: 1,
          request: { prompt: "다시 쓰기", command: "rewrite", mode: "edit", mod: "DOC", target: null, targetSnapshot: "DOC:0..0|1|5:hello|" },
        },
      ],
    },
  ]);
  ls.setItem("consorsoffice.copilot.threads.v1", threadsPayload);

  // Switch to cross-module SHEET thread in DOC window -> abort without splicing!
  userClick(document.getElementById("btn-copilot-history"));
  await flushAsyncTurns(4);
  userClick(document.querySelector('#copilot-history-menu [data-thread-id="th-cross-mod"]'));
  await flushAsyncTurns(6);
  const reqCountCross = requests.length;
  userClick(document.querySelector(".eo-copilot-pii-override-btn"));
  await flushAsyncTurns(6);
  assert.equal(requests.length, reqCountCross, "cross-module resendRawPii blocked");
  assert.equal(document.querySelectorAll("#copilot-thread .eo-copilot-row").length, 2, "cross-module messages intact");
  assert.match(document.getElementById("status-command-feedback").textContent, /SHEET 문서에서만/);

  // Switch to restored selection-command thread (`target: null`) -> both resendRawPii & regenerateLast abort fail-closed without splicing!
  userClick(document.getElementById("btn-copilot-history"));
  await flushAsyncTurns(4);
  userClick(document.querySelector('#copilot-history-menu [data-thread-id="th-restored-sel"]'));
  await flushAsyncTurns(6);
  userClick(document.querySelector(".eo-copilot-pii-override-btn"));
  await flushAsyncTurns(6);
  assert.equal(requests.length, reqCountCross, "restored thread selection command blocks resendRawPii");
  assert.equal(document.querySelectorAll("#copilot-thread .eo-copilot-row").length, 2, "turns preserved after resendRawPii abort");
  userClick(document.querySelector('[data-copilot-action="regenerate"]'));
  await flushAsyncTurns(6);
  assert.equal(requests.length, reqCountCross, "restored thread selection command blocks regenerateLast");
  assert.equal(document.querySelectorAll("#copilot-thread .eo-copilot-row").length, 2, "turns preserved after regenerateLast abort");
});
