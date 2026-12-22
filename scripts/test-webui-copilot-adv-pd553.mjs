import assert from "node:assert/strict";
import test from "node:test";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { REDUCED_MOTION } from "./test-support/copilot-accept.mjs";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { fileURLToPath } from "node:url";

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

async function openPanel({ storage } = {}) {
  const seen = [];
  const harness = await createWorkspaceHarness({
    search: "?module=DOC&win=w-copilot-adv",
    matchMedia: REDUCED_MOTION,
    localStorage: storage || createMemoryStorage(),
    testIpc: async (command, payload) => {
      if (command === "run_smart_assistant") {
        const parsed = JSON.parse(payload);
        seen.push(parsed);
        if (parsed.action === "copilot_run") return { status: "ok", mode: "ask", reply: "답변", operations: [], locations: [] };
        if (parsed.action === "copilot_suggest_next") return { status: "ok", suggestion: "" };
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
  await flushAsyncTurns(12);
  userClick(document.getElementById("btn-copilot-toggle"));
  userClick(document.getElementById("btn-copilot-model"));
  const ollama = Array.from(document.getElementById("copilot-model-menu").querySelectorAll('button[role="menuitemradio"]')).find((b) => b.dataset.quickKind === "ollama");
  userClick(ollama);
  await flushAsyncTurns(6);
  return { ...harness, seen };
}

test("copilot-instructions resolves presets with custom text inside the byte cap", () => {
  const env = {};
  loadUiModule(fileURLToPath(new URL("../crates/consorsoffice-app/ui/copilot-text.js", import.meta.url)), env);
  loadUiModule(fileURLToPath(new URL("../crates/consorsoffice-app/ui/copilot-instructions.js", import.meta.url)), env);
  const api = env.__CONSORSOFFICE_COPILOT_INSTRUCTIONS__;
  assert.deepEqual(api.PRESETS.map((p) => p.label), ["기본", "간결", "격식", "친근"]);
  assert.equal(api.resolveInstructions({ preset: "default", custom: "" }), "");
  assert.equal(api.resolveInstructions({ preset: "formal", custom: "" }), "격식 있고 정중한 문체로 답하세요.");
  assert.equal(
    api.resolveInstructions({ preset: "concise", custom: "숫자는 쉼표로 구분" }),
    "간결하게 핵심만 답하세요. 숫자는 쉼표로 구분",
  );
  const clipped = api.resolveInstructions({ preset: "default", custom: "가".repeat(500) });
  assert.ok(new TextEncoder().encode(clipped).byteLength <= api.MAX_INSTRUCTIONS_BYTES);
});

test("saved custom instructions ride along with copilot_run requests", async () => {
  const storage = createMemoryStorage();
  storage.setItem("consorsoffice.copilot.instructions.v1", JSON.stringify({ preset: "friendly", custom: "존댓말로 답해 주세요" }));
  const { document, userClick, seen } = await openPanel({ storage });
  const input = document.getElementById("copilot-input");
  input.value = "안내문 써 줘";
  input.dispatchEvent({ type: "input", target: input });
  userClick(document.getElementById("btn-copilot-send"));
  await flushAsyncTurns(14);
  const req = seen.find((r) => r.action === "copilot_run");
  assert.ok(req, "copilot_run sent");
  assert.equal(req.instructions, "친근하고 자연스러운 문체로 답하세요. 존댓말로 답해 주세요");
});

test("model dialog exposes 문체 and 사용자 지정 지시문 and commits them on 확인", async () => {
  const storage = createMemoryStorage();
  const { document, userClick } = await openPanel({ storage });
  userClick(document.getElementById("btn-copilot-settings"));
  await flushAsyncTurns(10);
  const dlg = document.getElementById("copilot-model-dialog");
  assert.ok(dlg?.open, "model dialog opened");
  const preset = document.getElementById("copilot-instruction-preset");
  const custom = document.getElementById("copilot-custom-instruction");
  assert.ok(preset && custom, "instruction fields exist");
  preset.value = "concise";
  preset.dispatchEvent({ type: "change", target: preset });
  custom.value = "목록으로 정리";
  custom.dispatchEvent({ type: "input", target: custom });
  userClick(document.getElementById("btn-copilot-model-ok"));
  await flushAsyncTurns(12);
  const saved = JSON.parse(storage.getItem("consorsoffice.copilot.instructions.v1"));
  assert.deepEqual(saved, { preset: "concise", custom: "목록으로 정리" });
});

test("다음 질문 예측 lives in the 더보기 menu and toggles aria-checked", async () => {
  const storage = createMemoryStorage();
  const { document, userClick } = await openPanel({ storage });
  const toggle = document.getElementById("copilot-next-question-toggle");
  const moreMenu = document.getElementById("copilot-more-menu");
  assert.ok(moreMenu.contains(toggle), "toggle is in the more menu");
  assert.equal(toggle.getAttribute("role"), "menuitemcheckbox");
  assert.equal(toggle.getAttribute("aria-checked"), "false");
  const dialog = document.getElementById("copilot-model-dialog");
  assert.equal(dialog?.querySelector?.("#copilot-next-question-toggle"), null, "toggle is no longer in model settings");
  userClick(document.getElementById("btn-copilot-more"));
  userClick(toggle);
  assert.equal(toggle.getAttribute("aria-checked"), "true");
  assert.equal(toggle.getAttribute("aria-pressed"), "true");
  assert.equal(storage.getItem("consorsoffice.copilot.next-question"), "1");
  userClick(document.getElementById("btn-copilot-more"));
  userClick(toggle);
  assert.equal(toggle.getAttribute("aria-checked"), "false");
  assert.equal(storage.getItem("consorsoffice.copilot.next-question"), null);
});

test("+ menu adds 참조 파일 첨부 and MCP entries while keeping examples", async () => {
  const { document, userClick } = await openPanel();
  const plus = document.getElementById("btn-copilot-plus");
  assert.equal(plus.getAttribute("aria-label"), "추가");
  userClick(plus);
  const menu = document.getElementById("copilot-plus-menu");
  const labels = Array.from(menu.querySelectorAll("button")).map((b) => b.textContent.trim());
  assert.ok(labels.length >= 3, "examples plus extra actions");
  assert.ok(labels.includes("파일 첨부…"));
  assert.ok(labels.includes("외부 AI 앱 연동 (MCP)"));
  const mcpItem = Array.from(menu.querySelectorAll("button")).find((b) => b.dataset.plusAction === "mcp");
  userClick(mcpItem);
  await flushAsyncTurns(6);
  assert.equal(document.getElementById("copilot-mcp-dialog")?.open, true, "MCP dialog opens from + menu");

  userClick(plus);
  const attachItem = Array.from(menu.querySelectorAll("button")).find((b) => b.dataset.plusAction === "attach");
  assert.ok(attachItem);
  userClick(attachItem);
  await flushAsyncTurns(4);
  const picker = Array.from(document.querySelectorAll("input")).find((el) => el.getAttribute("aria-label") === "문맥 파일 첨부");
  assert.ok(picker, "file picker is created for attachment");
});
