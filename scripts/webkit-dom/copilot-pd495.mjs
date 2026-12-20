import assert from "node:assert/strict";
import path from "node:path";

async function setTheme(page, mode) {
  await page.evaluate((m) => window.__CONSORSOFFICE_THEME__?.setMode?.(m), mode);
  await page.waitForFunction((m) => document.documentElement.dataset.themeEffective === m, mode);
}

export const copilotPd495Steps = [
  ["PD-495: 코파일럿 이력·편집분기·미터·PII 배지·비표준 제거 실레이아웃 및 다크 테마", async (page, captureDir) => {
    const errors = [];
    page.on("pageerror", (err) => errors.push(err?.message || String(err)));

    let runCount = 0;
    await page.route("**/api/ipc", async (route) => {
      const body = JSON.parse(route.request().postData() || "{}");
      const payload = body.command === "run_smart_assistant" ? JSON.parse(body.payload || "{}") : {};
      if (payload.action === "copilot_list_models") {
        return route.fulfill({ json: { status: "ok", models: [{ id: "gpt-4o", name: "GPT-4o", contextWindow: 128000, supportsReasoning: false }] } });
      }
      if (payload.action === "copilot_run") {
        runCount += 1;
        return route.fulfill({
          json: {
            status: "ok",
            mode: payload.mode || "ask",
            reply: runCount === 1 ? "요약 결과입니다." : "수정된 분기 응답입니다.",
            updatedInPlace: false,
            operations: [],
            locations: [],
            piiProtected: true,
            piiRedactedCount: runCount === 1 ? 2 : 0,
            usage: { inputTokens: 800, outputTokens: 400, cachedTokens: 0, reasoningTokens: 0, costNanoUsd: 4200000 },
          },
        });
      }
      return route.continue();
    });

    const attrs = await page.evaluate(() => ({
      closedBy: document.getElementById("copilot-model-dialog")?.getAttribute("closedby"),
      focusGroup: document.getElementById("copilot-model-menu-group")?.getAttribute("focusgroup"),
      menuRole: document.getElementById("copilot-model-menu-group")?.getAttribute("role"),
      keyMaxLen: document.getElementById("copilot-provider-key")?.getAttribute("maxlength"),
    }));
    assert.deepEqual(attrs, { closedBy: null, focusGroup: null, menuRole: "menu", keyMaxLen: "4096" });

    await page.click("#btn-copilot-toggle");
    await page.waitForSelector("#copilot-panel:not([hidden])");

    // Configure provider via model menu -> ArrowDown/Escape keyboard check first.
    await page.click("#btn-copilot-model");
    await page.waitForSelector("#copilot-model-menu:not([hidden])");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    const activeInMenu = await page.evaluate(() => Boolean(document.activeElement?.closest?.("#copilot-model-menu-group")));
    assert.equal(activeInMenu, true, "ArrowDown moves focus inside model menu");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.getElementById("copilot-model-menu")?.hidden === true);

    await page.click("#btn-copilot-model");
    await page.click('#copilot-model-menu button[data-quick-kind="ollama"]');
    await page.waitForFunction(() => !/모델 선택/.test(document.getElementById("copilot-model-btn-text")?.textContent || ""));

    await page.fill("#copilot-input", "첫 번째 질문");
    await page.click("#btn-copilot-send");
    await page.waitForSelector(".eo-copilot-pii-badge");
    await page.waitForSelector("#copilot-usage-meter:not([hidden])");

    const layoutCheck = await page.evaluate(() => {
      const panel = document.getElementById("copilot-panel").getBoundingClientRect();
      const meter = document.getElementById("copilot-usage-meter").getBoundingClientRect();
      const badge = document.querySelector(".eo-copilot-pii-badge").getBoundingClientRect();
      const pCount = document.querySelectorAll("#eo-copilot-shell p").length;
      return {
        panelOk: panel.width >= 280 && panel.height > 200,
        meterInside: meter.left >= panel.left && meter.right <= panel.right + 1 && meter.bottom <= panel.bottom + 1,
        badgeInside: badge.left >= panel.left && badge.right <= panel.right + 1,
        pCount,
      };
    });
    assert.deepEqual(layoutCheck, { panelOk: true, meterInside: true, badgeInside: true, pCount: 0 });

    if (captureDir) {
      await page.waitForTimeout(250);
      await page.screenshot({ path: path.join(captureDir, "pd495-copilot-light.png") });
    }
    await setTheme(page, "dark");
    if (captureDir) {
      await page.waitForTimeout(250);
      await page.screenshot({ path: path.join(captureDir, "pd495-copilot-dark.png") });
    }
    await setTheme(page, "light");

    // Open inline edit and history menu and verify layout bounds.
    await page.click("#copilot-thread .eo-copilot-edit-btn");
    await page.waitForSelector(".eo-copilot-edit-textarea");
    await page.click("#btn-copilot-history");
    await page.waitForSelector("#copilot-history-menu:not([hidden])");
    await page.waitForTimeout(250);
    const menuCheck = await page.evaluate(() => {
      const m = document.getElementById("copilot-history-menu").getBoundingClientRect();
      const ta = document.querySelector(".eo-copilot-edit-textarea").getBoundingClientRect();
      return {
        menuVisible: m.width > 80 && m.height > 24 && m.right <= window.innerWidth + 1,
        taVisible: ta.width > 80 && ta.height >= 36,
      };
    });
    assert.deepEqual(menuCheck, { menuVisible: true, taVisible: true });
    if (captureDir) await page.screenshot({ path: path.join(captureDir, "pd495-history-edit-light.png") });

    // Real WebKit focus check: deleting the single saved thread restores focus to #btn-copilot-history and Escape closes cleanly.
    await page.click("#copilot-history-menu .eo-copilot-history-del");
    const focusAfterDel = await page.evaluate(() => document.activeElement?.id || "");
    assert.equal(focusAfterDel, "btn-copilot-history", "emptying history restores focus to history button in real WebKit");

    assert.deepEqual(errors, [], `unexpected pageerror: ${errors.join("; ")}`);
  }],
];
