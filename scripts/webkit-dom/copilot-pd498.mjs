import assert from "node:assert/strict";
import path from "node:path";

async function setTheme(page, mode) {
  await page.evaluate((m) => window.__CONSORSOFFICE_THEME__?.setMode?.(m), mode);
  await page.waitForFunction((m) => document.documentElement.dataset.themeEffective === m, mode);
}

export const copilotPd498Steps = [
  ["PD-498: 코파일럿 키체인 opt-in 체크박스 실레이아웃·거절 알림·라이트/다크 캡처", async (page, captureDir) => {
    const errors = [];
    page.on("pageerror", (err) => errors.push(err?.message || String(err)));
    await page.evaluate(() => {
      window.__CONSORSOFFICE_SHELL_TOKEN__ = "pd498";
      const state = {
        activeProvider: "openai",
        activeModel: "gpt-4o",
        reasoningEffort: "medium",
        urlsByProvider: { openai: "https://api.openai.com/v1" },
        modelsByProvider: { openai: "gpt-4o" },
        fastModelsByProvider: {},
        keysByProvider: { openai: "sk-dummy-pd498" },
        keyUrlsByProvider: { openai: "https://api.openai.com/v1" },
        discoveredByProvider: {},
      keychainEnabled: false,
      keychainNotice: "",
      allowLanLocal: false,
      useSystemProxy: true,
      systemProxyDetected: false,
      version: 1,
    };
    let rejectNext = false;
    window.__PD498_STATE__ = state;
    window.__PD498_REJECT_NEXT__ = () => { rejectNext = true; };
    window.__TAURI_INTERNALS__ = {
      invoke: async (cmd, args) => {
        if (cmd === "ipc_dispatch") {
          return { status: "ok", models: [{ id: "gpt-4o", name: "GPT-4o", supportsReasoning: false }] };
        }
        if (cmd === "get_copilot_shared_state") return JSON.parse(JSON.stringify(state));
        if (cmd === "set_copilot_shared_state") {
          const patch = args?.state || {};
          if (Object.hasOwn(patch, "keychainEnabled")) {
            if (patch.keychainEnabled === true && rejectNext) {
              state.keychainEnabled = false;
              state.keychainNotice = "시스템 키체인을 사용할 수 없어 이번 실행에만 키를 유지합니다.";
            } else {
              state.keychainEnabled = Boolean(patch.keychainEnabled);
              state.keychainNotice = "";
            }
            rejectNext = false;
          }
          if (Object.hasOwn(patch, "allowLanLocal")) state.allowLanLocal = Boolean(patch.allowLanLocal);
          if (Object.hasOwn(patch, "useSystemProxy")) state.useSystemProxy = Boolean(patch.useSystemProxy);
          state.version += 1;
          return JSON.parse(JSON.stringify(state));
        }
        return null;
      },
    };
    });

    await page.click("#btn-copilot-toggle");
    await page.click("#btn-copilot-more");
    await page.click("#btn-copilot-settings");
    await page.waitForSelector("#copilot-model-dialog[open]");
    await page.waitForFunction(() => document.getElementById("copilot-keychain-toggle")?.closest(".dialog-row")?.hidden === false);
    const initial = await page.evaluate(() => {
      const dlg = document.getElementById("copilot-model-dialog").getBoundingClientRect();
      const rowEl = document.getElementById("copilot-keychain-toggle").closest(".dialog-row");
      const row = rowEl.getBoundingClientRect();
      return {
        checked: document.getElementById("copilot-keychain-toggle").checked,
        rowVisible: row.width > 0 && row.height > 0,
        inside: dlg.left >= 0 && dlg.right <= window.innerWidth + 1 && dlg.top >= 0 && dlg.bottom <= window.innerHeight + 1,
        rowInside: row.right <= dlg.right + 1,
        label: rowEl.textContent.trim(),
      };
    });
    assert.deepEqual(initial, {
      checked: false,
      rowVisible: true,
      inside: true,
      rowInside: true,
      label: "시스템 키체인에 API 키 저장",
    });

    await page.click("#copilot-keychain-toggle");
    await page.evaluate(() => window.__PD498_REJECT_NEXT__());
    await page.click("#btn-copilot-model-ok");
    await page.waitForFunction(() => /시스템 키체인을 사용할 수 없/.test(document.getElementById("copilot-model-status")?.textContent || ""));
    const rejected = await page.evaluate(() => ({
      open: document.getElementById("copilot-model-dialog").open,
      checked: document.getElementById("copilot-keychain-toggle").checked,
      enabled: window.__PD498_STATE__.keychainEnabled,
      key: window.__PD498_STATE__.keysByProvider.openai,
    }));
    assert.deepEqual(rejected, { open: true, checked: false, enabled: false, key: "sk-dummy-pd498" });

    await page.click("#copilot-keychain-toggle");
    await page.click("#btn-copilot-model-ok");
    await page.waitForFunction(() => window.__PD498_STATE__.keychainEnabled === true);
    await page.waitForFunction(() => document.getElementById("copilot-model-dialog").open === false);

    await page.click("#btn-copilot-more");
    await page.click("#btn-copilot-settings");
    await page.waitForSelector("#copilot-model-dialog[open]");
    await page.waitForFunction(() => document.getElementById("copilot-keychain-toggle").checked === true);

    // Enterprise model settings controls: Azure OpenAI option, system proxy toggle (default true), LAN opt-in toggle (default false), footer 취소 -> 확인.
    const enterpriseChecks = await page.evaluate(() => {
      const dlg = document.getElementById("copilot-model-dialog");
      const kindSelect = document.getElementById("copilot-provider-kind");
      const hasAzure = Array.from(kindSelect.options).some((opt) => opt.value === "azure_openai" && opt.textContent.trim() === "Azure OpenAI");
      const footerLabels = Array.from(dlg.querySelectorAll(".dialog-footer button")).map((b) => b.textContent.trim());
      const combos = Array.from(dlg.querySelectorAll(".custom-select-trigger"));
      const anyEllipsis = combos.some((c) => {
        const val = c.querySelector(".custom-select-value");
        return val ? val.scrollWidth > val.clientWidth + 1 : false;
      });
      return {
        hasAzure,
        proxyChecked: document.getElementById("copilot-system-proxy-toggle").checked,
        lanChecked: document.getElementById("copilot-lan-local-toggle").checked,
        footerLabels,
        anyEllipsis,
      };
    });
    assert.deepEqual(enterpriseChecks, {
      hasAzure: true,
      proxyChecked: true,
      lanChecked: false,
      footerLabels: ["연결 확인", "취소", "확인"],
      anyEllipsis: false,
    });

    await page.click("#copilot-lan-local-toggle");
    await page.click("#copilot-system-proxy-toggle");
    await page.click("#btn-copilot-model-ok");
    await page.waitForFunction(() => window.__PD498_STATE__.allowLanLocal === true && window.__PD498_STATE__.useSystemProxy === false);
    await page.waitForFunction(() => document.getElementById("copilot-model-dialog").open === false);

    await page.click("#btn-copilot-more");
    await page.click("#btn-copilot-settings");
    await page.waitForSelector("#copilot-model-dialog[open]");
    await page.waitForFunction(() => document.getElementById("copilot-lan-local-toggle").checked === true && document.getElementById("copilot-system-proxy-toggle").checked === false);
    await page.waitForTimeout(200);
    if (captureDir) await page.screenshot({ path: path.join(captureDir, "pd498-keychain-light.png") });
    await setTheme(page, "dark");
    if (captureDir) {
      await page.waitForTimeout(250);
      await page.screenshot({ path: path.join(captureDir, "pd498-keychain-dark.png") });
    }
    await setTheme(page, "light");
    assert.deepEqual(errors, [], `unexpected pageerror: ${errors.join("; ")}`);
  }],
];
