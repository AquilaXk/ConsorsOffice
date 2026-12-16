import assert from "node:assert/strict";
import test from "node:test";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createMemoryStorage } from "./test-support/modules.mjs";

function createKeychainSharedShell({ rejectKeychain = false } = {}) {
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
    keychainEnabled: false,
    keychainNotice: "",
    version: 0,
  };
  const patches = [];
  const applyMap = (dst, patch) => {
    if (!patch || typeof patch !== "object") return;
    for (const [k, v] of Object.entries(patch)) {
      if (v) dst[k] = v;
      else delete dst[k];
    }
  };
  const snapshot = () => JSON.parse(JSON.stringify(state));
  const shell = {
    get_copilot_shared_state: () => snapshot(),
    set_copilot_shared_state: ({ state: patch }) => {
      patches.push(JSON.parse(JSON.stringify(patch)));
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
      if (Object.hasOwn(patch, "keychainEnabled")) {
        if (patch.keychainEnabled === true && rejectKeychain) {
          state.keychainEnabled = false;
          state.keychainNotice = "시스템 키체인을 사용할 수 없어 이번 실행에만 키를 유지합니다.";
        } else {
          state.keychainEnabled = Boolean(patch.keychainEnabled);
          state.keychainNotice = "";
        }
      }
      state.version += 1;
      return snapshot();
    },
    report_menu_state: () => null,
  };
  return { state, patches, shell };
}

const listModels = async (_cmd, { payload }) => {
  const req = JSON.parse(payload || "{}");
  if (req.action === "copilot_list_models") {
    return { status: "ok", models: [{ id: "gpt-4o", name: "GPT-4o", contextWindow: 128000, supportsReasoning: false }] };
  }
  return { status: "ok" };
};

test("PD-498 Axis 1: opt-in keychain toggle defaults off, saves only when explicitly enabled, and deletion clears keys", async () => {
  const { state, patches, shell } = createKeychainSharedShell();
  const ls = createMemoryStorage();
  const win = await createWorkspaceHarness({
    search: "?module=DOC&win=w-pd498-a",
    shellCommands: shell,
    localStorage: ls,
    tauriInvoke: listModels,
  });
  await flushAsyncTurns(10);
  const { document, userClick } = win;

  userClick(document.getElementById("btn-copilot-toggle"));
  userClick(document.getElementById("btn-copilot-settings"));
  const toggle = document.getElementById("copilot-keychain-toggle");
  assert.ok(toggle, "keychain opt-in checkbox exists");
  assert.equal(toggle.closest(".dialog-row").hidden, false, "desktop shell shows the keychain row");
  assert.equal(toggle.checked, false, "opt-in defaults off");

  document.getElementById("copilot-provider-kind").value = "openai";
  document.getElementById("copilot-provider-url").value = "https://api.openai.com/v1";
  document.getElementById("copilot-provider-model").value = "gpt-4o";
  document.getElementById("copilot-provider-key").value = "sk-default-off-ram";
  userClick(document.getElementById("btn-copilot-model-ok"));
  await flushAsyncTurns(12);
  assert.equal(state.keysByProvider.openai, "sk-default-off-ram");
  assert.equal(state.keychainEnabled, false);
  assert.equal(Object.hasOwn(patches.at(-1), "keychainEnabled"), false, "unchecked opt-in sends no keychain flag");
  assert.equal(ls.getItem("consorsoffice.copilot.prefs.v1"), null);

  userClick(document.getElementById("btn-copilot-settings"));
  await flushAsyncTurns(8);
  const reopenedToggle = document.getElementById("copilot-keychain-toggle");
  assert.equal(reopenedToggle.checked, false);
  reopenedToggle.checked = true;
  reopenedToggle.dispatchEvent({ type: "change", target: reopenedToggle });
  userClick(document.getElementById("btn-copilot-model-ok"));
  await flushAsyncTurns(12);
  assert.equal(state.keychainEnabled, true, "explicit opt-in is persisted");
  assert.equal(patches.at(-1).keychainEnabled, true);

  userClick(document.getElementById("btn-copilot-settings"));
  await flushAsyncTurns(8);
  const checkedToggle = document.getElementById("copilot-keychain-toggle");
  assert.equal(checkedToggle.checked, true, "reopened dialog reflects enabled opt-in");
  userClick(document.getElementById("btn-copilot-clear-key"));
  await flushAsyncTurns(10);
  assert.equal(state.keysByProvider.openai, undefined, "key deletion clears shared key");
  assert.equal(state.keyUrlsByProvider.openai, undefined);
  assert.equal(state.keychainEnabled, true, "deleting one key preserves opt-in preference");
  assert.equal(document.getElementById("copilot-model-status").textContent, "API 키를 삭제했습니다.");
});

test("PD-498 Axis 2: keychain rejection stays open with a notice while keeping the key in RAM", async () => {
  const { state, shell } = createKeychainSharedShell({ rejectKeychain: true });
  const win = await createWorkspaceHarness({
    search: "?module=DOC&win=w-pd498-b",
    shellCommands: shell,
    localStorage: createMemoryStorage(),
    tauriInvoke: listModels,
  });
  await flushAsyncTurns(10);
  const { document, userClick } = win;
  userClick(document.getElementById("btn-copilot-toggle"));
  userClick(document.getElementById("btn-copilot-settings"));
  document.getElementById("copilot-provider-kind").value = "openai";
  document.getElementById("copilot-provider-url").value = "https://api.openai.com/v1";
  document.getElementById("copilot-provider-model").value = "gpt-4o";
  document.getElementById("copilot-provider-key").value = "sk-ram-fallback";
  const toggle = document.getElementById("copilot-keychain-toggle");
  toggle.checked = true;
  toggle.dispatchEvent({ type: "change", target: toggle });
  userClick(document.getElementById("btn-copilot-model-ok"));
  await flushAsyncTurns(14);

  assert.equal(state.keysByProvider.openai, "sk-ram-fallback", "rejected keychain still keeps key in RAM");
  assert.equal(state.keychainEnabled, false);
  const dialog = document.getElementById("copilot-model-dialog");
  assert.equal(dialog.open, true, "dialog stays open when keychain opt-in is rejected");
  assert.match(document.getElementById("copilot-model-status").textContent, /시스템 키체인을 사용할 수 없/);
  assert.equal(document.getElementById("copilot-keychain-toggle").checked, false);
});

test("PD-498 Axis 3: browser fallback hides keychain opt-in and stores non-secret prefs only", async () => {
  const ls = createMemoryStorage();
  const win = await createWorkspaceHarness({
    search: "?module=DOC&win=w-pd498-fb",
    localStorage: ls,
    httpFetch: async (_url, init) => {
      const req = JSON.parse(JSON.parse(init?.body || "{}").payload || "{}");
      if (req.action === "copilot_list_models") {
        return {
          ok: true,
          status: 200,
          async text() {
            return JSON.stringify({ status: "ok", models: [{ id: "gpt-4o", name: "GPT-4o", supportsReasoning: false }] });
          },
        };
      }
      return { ok: true, status: 200, async text() { return JSON.stringify({ status: "ok" }); } };
    },
  });
  await flushAsyncTurns(8);
  const { document, userClick } = win;
  userClick(document.getElementById("btn-copilot-toggle"));
  userClick(document.getElementById("btn-copilot-settings"));
  const toggle = document.getElementById("copilot-keychain-toggle");
  assert.equal(toggle.disabled, true, "browser fallback disables keychain opt-in");
  assert.equal(toggle.closest(".dialog-row").hidden, true, "browser fallback hides keychain opt-in row");
  document.getElementById("copilot-provider-kind").value = "openai";
  document.getElementById("copilot-provider-url").value = "https://api.openai.com/v1";
  document.getElementById("copilot-provider-model").value = "gpt-4o";
  document.getElementById("copilot-provider-key").value = "sk-browser-ram-only";
  userClick(document.getElementById("btn-copilot-model-ok"));
  await flushAsyncTurns(10);
  const storedRaw = ls.getItem("consorsoffice.copilot.prefs.v1");
  assert.ok(storedRaw);
  assert.equal(storedRaw.includes("sk-browser-ram-only"), false);
  assert.equal(storedRaw.includes("keychainEnabled"), false);
});
