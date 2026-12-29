import assert from "node:assert/strict";
import test from "node:test";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createMemoryStorage } from "./test-support/modules.mjs";

function createEnterpriseShell(enterprise, initial = {}) {
  const state = {
    activeProvider: "",
    activeModel: "",
    reasoningEffort: "medium",
    urlsByProvider: {},
    modelsByProvider: {},
    fastModelsByProvider: {},
    allowLanLocal: false,
    useSystemProxy: true,
    systemProxyDetected: false,
    keysByProvider: {},
    keyUrlsByProvider: {},
    discoveredByProvider: {},
    version: 0,
    ...(enterprise ? { enterprise } : {}),
    ...initial,
  };
  const applyMap = (dst, patch) => {
    if (!patch || typeof patch !== "object") return;
    for (const [k, v] of Object.entries(patch)) {
      if (v) dst[k] = v;
      else delete dst[k];
    }
  };
  const snapshot = () => JSON.parse(JSON.stringify(state));
  return {
    state,
    shell: {
      get_copilot_shared_state: () => snapshot(),
      set_copilot_shared_state: ({ state: patch = {} }) => {
        if (Object.hasOwn(patch, "activeProvider")) state.activeProvider = patch.activeProvider || "";
        if (Object.hasOwn(patch, "activeModel")) state.activeModel = patch.activeModel || "";
        if (Object.hasOwn(patch, "reasoningEffort")) state.reasoningEffort = patch.reasoningEffort || "medium";
        if (Object.hasOwn(patch, "allowLanLocal") && typeof patch.allowLanLocal === "boolean") {
          state.allowLanLocal = patch.allowLanLocal;
        }
        if (Object.hasOwn(patch, "useSystemProxy") && typeof patch.useSystemProxy === "boolean") {
          state.useSystemProxy = patch.useSystemProxy;
        }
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
        state.version += 1;
        return snapshot();
      },
      report_menu_state: () => null,
    },
  };
}

test("기업 정책은 데스크톱 스냅샷에서 제공자·모델을 고정하고 잠긴 필드를 비활성화하며 요청 페이로드를 정책값으로 덮어쓴다", async () => {
  const { shell } = createEnterpriseShell(
    {
      managed: true,
      provider: "openai",
      baseUrl: "https://gateway.corp.example/v1",
      model: "corp-model",
      lockProvider: true,
      allowedHosts: ["gateway.corp.example"],
      proxyConfigured: true,
      caBundleConfigured: true,
      source: "file",
    },
    {
      activeProvider: "anthropic",
      activeModel: "other-model",
      urlsByProvider: { anthropic: "https://api.anthropic.com/v1" },
      modelsByProvider: { anthropic: "other-model" },
      keysByProvider: { openai: "sk-corp-key" },
      keyUrlsByProvider: { openai: "https://gateway.corp.example/v1" },
    },
  );
  const seen = [];
  const harness = await createWorkspaceHarness({
    search: "?module=DOC&win=w-enterprise-locked",
    localStorage: createMemoryStorage(),
    shellCommands: shell,
    tauriInvoke: async (_cmd, { payload }) => {
      const req = JSON.parse(payload || "{}");
      if (req.action === "copilot_run") seen.push(req);
      return { status: "ok", reply: "정책 확인", operations: [], locations: [] };
    },
  });
  await flushAsyncTurns(10);
  const { document, userClick } = harness;

  assert.match(document.getElementById("copilot-model-btn-text").textContent, /corp-model/);

  userClick(document.getElementById("btn-copilot-toggle"));
  userClick(document.getElementById("btn-copilot-settings"));
  const dlg = document.getElementById("copilot-model-dialog");
  assert.equal(dlg.open, true);
  for (const id of ["copilot-provider-kind", "copilot-provider-url", "copilot-provider-model", "copilot-provider-preset", "btn-copilot-fetch-models"]) {
    const el = document.getElementById(id);
    assert.equal(el.disabled, true, `${id} must be locked`);
    assert.equal(el.getAttribute("aria-disabled"), "true");
  }
  assert.equal(document.getElementById("copilot-provider-kind").value, "openai");
  assert.equal(document.getElementById("copilot-provider-url").value, "https://gateway.corp.example/v1");
  assert.equal(document.getElementById("copilot-provider-model").value, "corp-model");
  assert.equal(document.getElementById("copilot-provider-key").disabled, false, "API key input stays editable");
  const row = document.getElementById("copilot-enterprise-row");
  assert.equal(row.hidden, false);
  const summary = document.getElementById("copilot-enterprise-summary").textContent;
  assert.ok(summary.includes("관리자 정책"));
  assert.ok(summary.includes("제공자·모델 고정"));
  assert.ok(summary.includes("사내 프록시"));
  assert.ok(summary.includes("사용자 CA 인증서"));
  assert.equal(document.documentElement.innerHTML.includes("sk-corp-key"), false, "key is not serialized into the DOM");
  userClick(document.querySelector('#copilot-model-dialog [data-dialog-close]'));
  await flushAsyncTurns(4);

  const input = document.getElementById("copilot-input");
  input.value = "정책 확인 질문";
  input.dispatchEvent({ type: "input", target: input });
  userClick(document.getElementById("btn-copilot-send"));
  await flushAsyncTurns(14);
  const run = seen.find((req) => req.action === "copilot_run");
  assert.ok(run, "copilot_run was sent");
  assert.equal(run.provider.kind, "openai");
  assert.equal(run.provider.baseUrl, "https://gateway.corp.example/v1");
  assert.equal(run.provider.model, "corp-model");
  assert.equal(run.provider.apiKey, "sk-corp-key");
});

test("기업 정책은 기본 제공자만 지정할 수 있고 위조된 스냅샷 값은 UI에 주입되지 않는다", async () => {
  const { shell } = createEnterpriseShell({
    managed: true,
    provider: "remote_https",
    baseUrl: "https://gateway.corp.example/v1",
    model: "corp-model",
    lockProvider: false,
    allowedHosts: ["gateway.corp.example"],
    proxyConfigured: false,
    caBundleConfigured: false,
    source: "file",
  });
  const harness = await createWorkspaceHarness({
    search: "?module=DOC&win=w-enterprise-default",
    localStorage: createMemoryStorage(),
    shellCommands: shell,
  });
  await flushAsyncTurns(10);
  const { document, userClick } = harness;
  userClick(document.getElementById("btn-copilot-toggle"));
  userClick(document.getElementById("btn-copilot-settings"));
  assert.equal(document.getElementById("copilot-provider-kind").value, "remote_https");
  assert.equal(document.getElementById("copilot-provider-url").value, "https://gateway.corp.example/v1");
  assert.equal(document.getElementById("copilot-provider-model").value, "corp-model");
  assert.equal(document.getElementById("copilot-provider-kind").disabled, false);
  assert.equal(document.getElementById("copilot-provider-url").disabled, false);
  assert.equal(document.getElementById("copilot-provider-model").disabled, false);
  assert.equal(document.getElementById("copilot-enterprise-row").hidden, false);
  assert.ok(document.getElementById("copilot-enterprise-summary").textContent.includes("기본 제공자 지정"));

  const malicious = createEnterpriseShell({
    managed: true,
    provider: "OPENAI<script>",
    baseUrl: "javascript:alert(1)",
    model: "safe-model",
    lockProvider: true,
    allowedHosts: ["evil.example/path", "gateway.corp.example"],
    proxyConfigured: "yes",
    source: "<img src=x>",
  });
  const badHarness = await createWorkspaceHarness({
    search: "?module=DOC&win=w-enterprise-malicious",
    localStorage: createMemoryStorage(),
    shellCommands: malicious.shell,
  });
  await flushAsyncTurns(10);
  const badDocument = badHarness.document;
  badHarness.userClick(badDocument.getElementById("btn-copilot-toggle"));
  badHarness.userClick(badDocument.getElementById("btn-copilot-settings"));
  assert.notEqual(badDocument.getElementById("copilot-provider-kind").value, "OPENAI<script>");
  assert.notEqual(badDocument.getElementById("copilot-provider-url").value, "javascript:alert(1)");
  assert.equal(badDocument.getElementById("copilot-provider-url").disabled, false, "incomplete locked policy stays fail-open editable, not trusted");
  assert.equal(badDocument.documentElement.innerHTML.includes("<img src=x>"), false);
  assert.equal(badDocument.getElementById("copilot-enterprise-summary").textContent.includes("evil.example/path"), false);
});

test("기업 정책의 piiMode가 mandatory 또는 block_egress이면 원문 다시 보내기 단추를 숨긴다", async () => {
  for (const [piiMode, expectButton] of [
    ["optional", true],
    ["mandatory", false],
    ["block_egress", false],
  ]) {
    const { shell } = createEnterpriseShell(
      {
        managed: true,
        provider: "openai",
        baseUrl: "https://api.openai.com/v1",
        model: "gpt-4o",
        lockProvider: false,
        allowedHosts: [],
        piiMode,
        requireZdr: false,
        zdrAttestedHosts: [],
        networkMode: "cloud",
        auditLogEnabled: false,
        proxyConfigured: false,
        caBundleConfigured: false,
        source: "file",
      },
      {
        activeProvider: "openai",
        activeModel: "gpt-4o",
        urlsByProvider: { openai: "https://api.openai.com/v1" },
        modelsByProvider: { openai: "gpt-4o" },
        keysByProvider: { openai: "sk-test" },
        keyUrlsByProvider: { openai: "https://api.openai.com/v1" },
      },
    );
    const harness = await createWorkspaceHarness({
      search: `?module=DOC&win=w-enterprise-pii-${piiMode}`,
      localStorage: createMemoryStorage(),
      shellCommands: shell,
      tauriInvoke: async (_cmd, { payload }) => {
        const req = JSON.parse(payload || "{}");
        if (req.action === "copilot_scan_pii") {
          return { status: "ok", summary: { total: 0 } };
        }
        if (req.action === "copilot_run") {
          return {
            status: "ok",
            reply: "보호 응답",
            operations: [],
            locations: [],
            piiProtected: true,
            piiRedactedCount: 2,
          };
        }
        return { status: "ok" };
      },
    });
    await flushAsyncTurns(10);
    const { document, userClick } = harness;
    userClick(document.getElementById("btn-copilot-toggle"));
    const input = document.getElementById("copilot-input");
    input.value = "연락처 test@example.com 요약";
    input.dispatchEvent({ type: "input", target: input });
    userClick(document.getElementById("btn-copilot-send"));
    await flushAsyncTurns(14);

    const badge = document.querySelector(".eo-copilot-pii-badge");
    assert.ok(badge, `pii badge rendered for ${piiMode}`);
    const overrideBtn = document.querySelector(".eo-copilot-pii-override-btn");
    assert.equal(Boolean(overrideBtn), expectButton, `override button visibility for piiMode=${piiMode}`);
  }
});

test("Azure OpenAI 선택·?api-version 쿼리 검증·영속화 및 copilot_run 페이로드를 확인한다", async () => {
  const { shell, state } = createEnterpriseShell(null);
  const seen = [];
  const harness = await createWorkspaceHarness({
    search: "?module=DOC&win=w-enterprise-azure",
    localStorage: createMemoryStorage(),
    shellCommands: shell,
    tauriInvoke: async (_cmd, { payload }) => {
      const req = JSON.parse(payload || "{}");
      if (req.action === "copilot_run") seen.push(req);
      if (req.action === "copilot_list_models") return { status: "ok", models: [] };
      return { status: "ok", reply: "Azure 응답", operations: [], locations: [] };
    },
  });
  await flushAsyncTurns(10);
  const { document, userClick } = harness;
  userClick(document.getElementById("btn-copilot-toggle"));
  userClick(document.getElementById("btn-copilot-settings"));

  // Footer button order: 연결 확인 -> 취소 -> 확인
  const footerBtns = [...document.querySelectorAll("#copilot-model-dialog .dialog-footer button")]
    .map((btn) => btn.textContent.trim());
  assert.deepEqual(footerBtns, ["연결 확인", "취소", "확인"]);

  const kindSel = document.getElementById("copilot-provider-kind");
  kindSel.value = "azure_openai";
  kindSel.dispatchEvent({ type: "change", target: kindSel });

  const urlInput = document.getElementById("copilot-provider-url");
  const modelInput = document.getElementById("copilot-provider-model");
  const keyInput = document.getElementById("copilot-provider-key");
  modelInput.value = "gpt-4o-deploy";
  keyInput.value = "az-ui-secret-key";

  // Arbitrary query parameter must be rejected.
  urlInput.value = "https://myres.openai.azure.com/openai/deployments/gpt-4o-deploy?key=leak";
  userClick(document.getElementById("btn-copilot-model-ok"));
  await flushAsyncTurns(6);
  assert.equal(document.getElementById("copilot-model-dialog").open, true);
  assert.match(document.getElementById("copilot-model-status").textContent, /api-version/);

  // Valid ?api-version= endpoint saves and sends in copilot_run payload.
  const validUrl = "https://myres.openai.azure.com/openai/deployments/gpt-4o-deploy?api-version=2024-10-21";
  urlInput.value = validUrl;
  userClick(document.getElementById("btn-copilot-model-ok"));
  await flushAsyncTurns(10);
  assert.equal(document.getElementById("copilot-model-dialog").open, false);
  assert.equal(state.activeProvider, "azure_openai");
  assert.equal(state.urlsByProvider.azure_openai, validUrl);
  assert.equal(document.documentElement.innerHTML.includes("az-ui-secret-key"), false);

  const input = document.getElementById("copilot-input");
  input.value = "Azure 테스트";
  input.dispatchEvent({ type: "input", target: input });
  userClick(document.getElementById("btn-copilot-send"));
  await flushAsyncTurns(14);
  const run = seen.find((req) => req.action === "copilot_run");
  assert.ok(run, "copilot_run sent for Azure OpenAI");
  assert.equal(run.provider.kind, "azure_openai");
  assert.equal(run.provider.baseUrl, validUrl);
  assert.equal(run.provider.model, "gpt-4o-deploy");
  assert.equal(run.provider.apiKey, "az-ui-secret-key");
});

test("LAN 로컬 서버 opt-in 및 시스템 프록시 토글은 기본값·영속화·관리자 잠금 정책을 지킨다", async () => {
  const { shell, state } = createEnterpriseShell(null, { systemProxyDetected: true });
  const seen = [];
  let storeAllowLanDuringTest = null;
  const harness = await createWorkspaceHarness({
    search: "?module=DOC&win=w-enterprise-lan-proxy",
    localStorage: createMemoryStorage(),
    shellCommands: shell,
    tauriInvoke: async (_cmd, { payload }) => {
      const req = JSON.parse(payload || "{}");
      if (req.action === "copilot_run") seen.push(req);
      if (req.action === "copilot_test_provider") {
        storeAllowLanDuringTest = state.allowLanLocal;
        return { status: "ok", message: "연결 확인 완료" };
      }
      if (req.action === "copilot_list_models") return { status: "ok", models: [] };
      return { status: "ok", reply: "LAN 응답", operations: [], locations: [] };
    },
  });
  await flushAsyncTurns(10);
  const { document, userClick } = harness;
  userClick(document.getElementById("btn-copilot-toggle"));
  userClick(document.getElementById("btn-copilot-settings"));

  const proxyToggle = document.getElementById("copilot-system-proxy-toggle");
  const lanToggle = document.getElementById("copilot-lan-local-toggle");
  assert.equal(proxyToggle.checked, true, "useSystemProxy defaults to true");
  assert.equal(lanToggle.checked, false, "allowLanLocal defaults to false");

  const kindSel = document.getElementById("copilot-provider-kind");
  kindSel.value = "ollama";
  kindSel.dispatchEvent({ type: "change", target: kindSel });
  const urlInput = document.getElementById("copilot-provider-url");
  const modelInput = document.getElementById("copilot-provider-model");
  urlInput.value = "http://192.168.1.50:11434/v1";
  modelInput.value = "llama3";

  // Blocked while allowLanLocal is unchecked.
  userClick(document.getElementById("btn-copilot-model-ok"));
  await flushAsyncTurns(6);
  assert.equal(document.getElementById("copilot-model-dialog").open, true);
  assert.match(document.getElementById("copilot-model-status").textContent, /사내망\(LAN\)/);

  // Toggling LAN opt-in ON and clicking "연결 확인" syncs desktop store during the probe and restores afterward.
  lanToggle.checked = true;
  lanToggle.dispatchEvent({ type: "change", target: lanToggle });
  userClick(document.getElementById("btn-copilot-test-provider"));
  await flushAsyncTurns(10);
  assert.equal(storeAllowLanDuringTest, true, "desktop store must allow LAN during pre-commit test probe");
  assert.equal(state.allowLanLocal, false, "desktop store must restore persisted false until dialog confirm");

  // Toggle system proxy OFF and commit permanently.
  proxyToggle.checked = false;
  proxyToggle.dispatchEvent({ type: "change", target: proxyToggle });
  userClick(document.getElementById("btn-copilot-model-ok"));
  await flushAsyncTurns(10);
  assert.equal(document.getElementById("copilot-model-dialog").open, false);
  assert.equal(state.allowLanLocal, true);
  assert.equal(state.useSystemProxy, false);

  const input = document.getElementById("copilot-input");
  input.value = "LAN 확인";
  input.dispatchEvent({ type: "input", target: input });
  userClick(document.getElementById("btn-copilot-send"));
  await flushAsyncTurns(14);
  const run = seen.find((req) => req.action === "copilot_run");
  assert.ok(run);
  assert.equal(run.provider.allowLanLocal, true);

  // Under loopback_only + proxyLockedByAdmin, toggles are locked by admin policy.
  const lockedShell = createEnterpriseShell(
    {
      managed: true,
      networkMode: "loopback_only",
      proxyConfigured: true,
      proxyLockedByAdmin: true,
      caBundleConfigured: false,
      lockProvider: false,
      allowedHosts: [],
      source: "file",
    },
    { allowLanLocal: true, useSystemProxy: false },
  );
  const lockedHarness = await createWorkspaceHarness({
    search: "?module=DOC&win=w-enterprise-net-lock",
    localStorage: createMemoryStorage(),
    shellCommands: lockedShell.shell,
  });
  await flushAsyncTurns(10);
  lockedHarness.userClick(lockedHarness.document.getElementById("btn-copilot-toggle"));
  lockedHarness.userClick(lockedHarness.document.getElementById("btn-copilot-settings"));
  const lockedLan = lockedHarness.document.getElementById("copilot-lan-local-toggle");
  const lockedProxy = lockedHarness.document.getElementById("copilot-system-proxy-toggle");
  assert.equal(lockedLan.disabled, true);
  assert.equal(lockedLan.checked, false);
  assert.equal(lockedProxy.disabled, true);
  assert.equal(lockedProxy.checked, true);
});
