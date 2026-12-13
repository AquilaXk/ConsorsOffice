// The Copilot interaction scene: a real sheet table is prepared, a real model endpoint (`local_http` -> local loopback Gemini bridge or
// user loopback server) is configured through the Model Settings dialog before the cut, and the recorded scene captures the user sending an
// edit request and the real Copilot cursor (`#eo-copilot-cursor-layer`, "코파일럿") clicking cells, typing formulas, and applying formatting.
import { glide, press, sleep, typeKeys } from "./lib.mjs";
import { SHORT_TABLE, typeTable } from "./sheet-scene.mjs";

export const COPILOT_PROMPT = "6행에 각 분기 합계 행을 추가하고 1행 머리글을 굵게 서식 지정해 줘";

const ACCEPT_BTN = '#copilot-thread button[data-copilot-action="accept"]';
const KEEP_BTN = '#copilot-thread button[data-copilot-action="keep"]';
const CURSOR_LAYER = "#eo-copilot-cursor-layer";
const ERROR_REPLY = "#copilot-thread .eo-copilot-reply--error";

/** Seeds the sheet table and connects the Copilot panel to `copilot` (`{ baseUrl, model }`) before the clip's cut begins. */
export async function setupCopilotSheet(page, { copilot } = {}) {
  if (!copilot?.baseUrl || !copilot?.model) {
    throw new Error("setupCopilotSheet requires a connected copilot endpoint ({ baseUrl, model })");
  }
  await typeTable(page, 0, SHORT_TABLE);
  await page.click("#btn-copilot-toggle");
  await page.waitForSelector("#copilot-input");
  await page.click("#btn-copilot-model");
  await page.waitForSelector("#btn-copilot-menu-manage");
  await page.click("#btn-copilot-menu-manage");
  await page.waitForSelector("#copilot-model-dialog[open]");
  await page.selectOption("#copilot-provider-kind", "local_http", { force: true });
  await page.fill("#copilot-provider-url", copilot.baseUrl);
  await page.fill("#copilot-provider-model", copilot.model);
  await page.click("#btn-copilot-model-ok");

  await page.waitForFunction(
    () => {
      const dlg = document.getElementById("copilot-model-dialog");
      const status = document.getElementById("copilot-model-status")?.textContent?.trim() || "";
      return !dlg?.open || Boolean(status && !/불러오는 중/.test(status));
    },
    undefined,
    { timeout: 20_000 },
  );
  const stillOpen = await page.evaluate(() => Boolean(document.getElementById("copilot-model-dialog")?.open));
  if (stillOpen) {
    const status = await page.textContent("#copilot-model-status");
    throw new Error(`Copilot model configuration failed: ${status || "dialog remained open"}`);
  }
  await page.waitForFunction(
    () => !/모델 선택/.test(document.getElementById("copilot-model-btn-text")?.textContent || ""),
    undefined,
    { timeout: 10_000 },
  );

  // Track whether the real copilot overlay cursor appeared and whether any dropped-operation warning surfaced in the status bar.
  await page.evaluate(() => {
    window.__eoCopilotCursorSeen = false;
    window.__eoCopilotDroppedWarning = "";
    const check = () => {
      const layer = document.getElementById("eo-copilot-cursor-layer");
      if (layer && !layer.hidden) window.__eoCopilotCursorSeen = true;
      const fbText = document.getElementById("status-command-feedback")?.textContent?.trim() || "";
      if (fbText.includes("형식이 맞지 않는 작업")) window.__eoCopilotDroppedWarning = fbText;
    };
    const obs = new MutationObserver(check);
    obs.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["hidden"] });
    window.__eoCopilotCursorObserver = obs;
  });

  await glide(page, "#copilot-input", { steps: 6 });
  await sleep(300);
}

/** Records the user prompt, model response, review confirmation, and live Copilot cursor actuation on the sheet. */
export async function interactWithCopilot(
  page,
  { prompt = COPILOT_PROMPT, pace = 35, responseTimeoutMs = 60_000, performTimeoutMs = 45_000 } = {},
) {
  await press(page, "#copilot-input");
  await typeKeys(page, prompt, pace);
  await sleep(350);
  await press(page, "#btn-copilot-send");

  // Wait for either review buttons, draft actuation, cursor appearance, error reply, or silent text-only completion.
  await page.waitForFunction(
    ({ acceptSel, keepSel, cursorSel, errorSel }) => {
      if (document.querySelector(errorSel)) return true;
      if (document.querySelector(acceptSel)) return true;
      if (document.querySelector(keepSel)) return true;
      const layer = document.querySelector(cursorSel);
      if (layer && !layer.hidden) return true;
      const sendBtn = document.getElementById("btn-copilot-send");
      const msgCount = document.querySelectorAll("#copilot-thread .eo-copilot-msg--assistant").length;
      return msgCount > 0 && sendBtn?.getAttribute("aria-label") === "보내기";
    },
    { acceptSel: ACCEPT_BTN, keepSel: KEEP_BTN, cursorSel: CURSOR_LAYER, errorSel: ERROR_REPLY },
    { timeout: responseTimeoutMs },
  );

  const errorText = await page.evaluate((sel) => document.querySelector(sel)?.textContent?.trim() || "", ERROR_REPLY);
  if (errorText) {
    throw new Error(`Copilot returned an error reply: ${errorText}`);
  }

  if (await page.locator(ACCEPT_BTN).isVisible()) {
    await sleep(700);
    await press(page, ACCEPT_BTN);
    // Race-free wait: cursor may appear, complete quickly (already recorded by observer), or surface an error reply.
    await page.waitForFunction(
      ({ acceptSel, cursorSel, errorSel }) => {
        if (window.__eoCopilotCursorSeen) return true;
        if (document.querySelector(errorSel)) return true;
        const layer = document.querySelector(cursorSel);
        if (layer && !layer.hidden) return true;
        const sendBtn = document.getElementById("btn-copilot-send");
        return !document.querySelector(acceptSel) && sendBtn?.getAttribute("aria-label") === "보내기";
      },
      { acceptSel: ACCEPT_BTN, cursorSel: CURSOR_LAYER, errorSel: ERROR_REPLY },
      { timeout: 10_000 },
    );
  }

  await page.waitForFunction(
    ({ cursorSel }) => {
      const layer = document.querySelector(cursorSel);
      const sendBtn = document.getElementById("btn-copilot-send");
      return (!layer || layer.hidden) && sendBtn?.getAttribute("aria-label") === "보내기";
    },
    { cursorSel: CURSOR_LAYER },
    { timeout: performTimeoutMs },
  );

  const postError = await page.evaluate((sel) => document.querySelector(sel)?.textContent?.trim() || "", ERROR_REPLY);
  if (postError) {
    throw new Error(`Copilot edit failed after response: ${postError}`);
  }

  if (await page.locator(KEEP_BTN).isVisible()) {
    await sleep(500);
    await press(page, KEEP_BTN);
  }

  const outcome = await page.evaluate(() => {
    window.__eoCopilotCursorObserver?.disconnect?.();
    const cellText = (ref) => document.querySelector(`#pane-sheet td[data-cell="${ref}"]`)?.textContent?.trim() || "";
    const isBold = (ref) => {
      const td = document.querySelector(`#pane-sheet td[data-cell="${ref}"]`);
      if (!td) return false;
      const w = getComputedStyle(td).fontWeight;
      return w === "bold" || Number(w) >= 600;
    };
    const fbNow = document.getElementById("status-command-feedback")?.textContent?.trim() || "";
    return {
      cursorSeen: Boolean(window.__eoCopilotCursorSeen),
      droppedWarning: window.__eoCopilotDroppedWarning || (fbNow.includes("형식이 맞지 않는 작업") ? fbNow : ""),
      realLast: window.__EASYOFFICE_COPILOT_REAL_LAST__ || null,
      row6: ["A6", "B6", "C6", "D6", "E6"].map((ref) => [ref, cellText(ref)]),
      headerBold: ["A1", "B1", "C1", "D1", "E1"].map((ref) => [ref, isBold(ref)]),
    };
  });
  if (!outcome.cursorSeen) {
    throw new Error("Copilot completed without displaying the real copilot cursor (#eo-copilot-cursor-layer)");
  }
  if (outcome.realLast?.aborted) {
    throw new Error(`Copilot real cursor actuation was unexpectedly aborted: ${outcome.realLast.aborted}`);
  }
  if (outcome.droppedWarning) {
    throw new Error(`Copilot recording surfaced a dropped-operations status warning: ${outcome.droppedWarning}`);
  }
  const expectedTotals = { B6: "355", C6: "385", D6: "425", E6: "475" };
  const row6Map = Object.fromEntries(outcome.row6);
  if (!row6Map.A6) {
    throw new Error(`Copilot did not write a row-6 label in A6 (row6=${JSON.stringify(row6Map)})`);
  }
  for (const [ref, expected] of Object.entries(expectedTotals)) {
    const normalized = String(row6Map[ref] || "").replace(/,/g, "");
    if (normalized !== expected) {
      throw new Error(`Copilot cell ${ref} expected ${expected}, got ${JSON.stringify(row6Map[ref])}`);
    }
  }
  const unboldHeaders = outcome.headerBold.filter(([, bold]) => !bold).map(([ref]) => ref);
  if (unboldHeaders.length > 0) {
    throw new Error(`Copilot did not bold header cells: ${unboldHeaders.join(", ")}`);
  }
  await sleep(600);
}
