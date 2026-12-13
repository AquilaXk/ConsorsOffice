// Real-model Copilot interaction scenes across EasyOffice modules (SHEET, DOC, HWP, SLIDE, BASE, BOARD, PDF).
// Every scene prepares real workspace content, connects the Copilot panel to a real model endpoint (`local_http` -> loopback Gemini bridge
// or user loopback server) before the cut, sends a real prompt, and verifies live actuation and resulting workspace changes.
import path from "node:path";
import { REPO } from "../webkit-dom/support.mjs";
import { HWP_SAMPLE, waitHwpReady } from "./hwp-scene.mjs";
import { glide, hidePointer, press, sleep, typeKeys } from "./lib.mjs";
import { SHORT_TABLE, typeTable } from "./sheet-scene.mjs";
import { writeSlide } from "./slide-scene.mjs";

const SAMPLES = path.join(REPO, "docs/media-src");

export const COPILOT_PROMPT = "6행에 각 분기 합계 행을 추가하고 1행 머리글을 굵게 서식 지정해 줘";
export const COPILOT_DOC_PROMPT = "두 번째 문단의 8%를 12%로 수정하고 마지막에 다음 분기 재고 확대 계획 문단을 추가해 줘";
export const COPILOT_HWP_PROMPT = "표지의 날짜 '20XX. 1.'을 '2026. 12.'로 수정해 줘";
export const COPILOT_SLIDE_PROMPT = "제목이 '다음 분기 계획'이고 본문이 '노트 재고 20% 확대'인 새 슬라이드를 추가해 줘";
export const COPILOT_BASE_PROMPT = "우선순위(높음, 보통, 낮음) 선택 필드를 추가하고 보드로 바꾸지 말고 데이터시트에서 상태별 그룹화와 금액 내림차순 정렬을 적용해 줘";
export const COPILOT_BOARD_PROMPT = "기획, 개발, 검증 3단계 흐름도를 가로 방향으로 만들어 줘";
export const COPILOT_PDF_PROMPT = "2분기 판매 동향을 한 문장으로 요약해 줘";

const ACCEPT_BTN = '#copilot-thread button[data-copilot-action="accept"]';
const KEEP_BTN = '#copilot-thread button[data-copilot-action="keep"]';
const CURSOR_LAYER = "#eo-copilot-cursor-layer";
const ERROR_REPLY = "#copilot-thread .eo-copilot-reply--error";

const DOC_SEED_PARAGRAPHS = [
  "2분기 제품 판매 보고",
  "2분기에는 노트와 파일의 판매가 늘었고 전체 판매량은 직전 분기보다 8% 증가했습니다.",
  "주요 제품군의 재고 현황을 월말 기준으로 점검했습니다.",
];

/** Init script for HWP clips: keeps the shell end of the embed MessagePort so scenes can verify real HWP text via `readParagraphRange`. */
export function keepHwpEditorPort() {
  const Native = window.MessageChannel;
  window.MessageChannel = class extends Native {
    constructor() {
      super();
      const port = this.port1;
      const post = port.postMessage.bind(port);
      port.postMessage = (message, transfer) => {
        if (message && message.type === "rhwp-request" && message.sessionId) {
          window.__eoHwpSession = message.sessionId;
          window.__eoHwpPort = port;
        }
        return post(message, transfer);
      };
      if (!window.__eoHwpPort) window.__eoHwpPort = port;
    }
  };
  window.__eoHwpCall = (method, params, timeoutMs = 5_000) => new Promise((resolve, reject) => {
    const port = window.__eoHwpPort;
    if (!port) {
      reject(new Error("HWP editor port is not connected"));
      return;
    }
    window.__eoHwpNext = (window.__eoHwpNext || 1_000_000) + 1;
    const id = window.__eoHwpNext;
    const timer = window.setTimeout(() => {
      port.removeEventListener("message", onMessage);
      reject(new Error(`HWP editor call timed out (${method})`));
    }, timeoutMs);
    const onMessage = ({ data }) => {
      if (data?.type !== "rhwp-response" || data.id !== id) return;
      window.clearTimeout(timer);
      port.removeEventListener("message", onMessage);
      if (data.error) reject(new Error(data.error.message));
      else resolve(data.result);
    };
    port.addEventListener("message", onMessage);
    port.postMessage({ type: "rhwp-request", version: 1, sessionId: window.__eoHwpSession, id, method, params });
  });
}

/** Opens the Copilot panel, configures the local loopback endpoint via Model Settings, and installs actuation observers. */
export async function connectCopilotPanel(page, { copilot } = {}) {
  if (!copilot?.baseUrl || !copilot?.model) {
    throw new Error("connectCopilotPanel requires a connected copilot endpoint ({ baseUrl, model })");
  }
  const topBtn = page.locator("#btn-copilot-toggle");
  if (await topBtn.isVisible()) {
    await topBtn.click();
  } else {
    const studio = page.frameLocator("#hwp-frame");
    const hwpTopBtn = studio.locator("#shell-copilot-toggle");
    const toolMenu = studio.locator('.menu-item[data-menu="tool"] .menu-title');
    if (await hwpTopBtn.isVisible().catch(() => false)) {
      await hwpTopBtn.click();
    } else if (await toolMenu.isVisible().catch(() => false)) {
      await toolMenu.click();
      await studio.locator('.md-item[data-cmd="tool:copilot"]').click();
    } else {
      await page.keyboard.press(process.platform === "darwin" ? "Meta+Shift+K" : "Control+Shift+K");
    }
  }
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

/** Sends a prompt through the Copilot composer, approves preview/draft actions if shown, and returns actuation telemetry. */
async function runCopilotTurn(
  page,
  { prompt, pace = 35, responseTimeoutMs = 60_000, performTimeoutMs = 45_000, expectCursor = true, expectEditDone = true, holdAfterMs = 900 } = {},
) {
  await press(page, "#copilot-input");
  await typeKeys(page, prompt, pace);
  await sleep(350);
  await press(page, "#btn-copilot-send");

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
    await hidePointer(page);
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
    await hidePointer(page);
  }

  const telemetry = await page.evaluate(() => {
    window.__eoCopilotCursorObserver?.disconnect?.();
    const fbNow = document.getElementById("status-command-feedback")?.textContent?.trim() || "";
    const statusLabel = document.querySelector("#copilot-thread .eo-copilot-inplace-row")?.textContent?.trim() || "";
    const replyText = document.querySelector("#copilot-thread .eo-copilot-reply")?.textContent?.trim() || "";
    return {
      cursorSeen: Boolean(window.__eoCopilotCursorSeen),
      droppedWarning: window.__eoCopilotDroppedWarning || (fbNow.includes("형식이 맞지 않는 작업") ? fbNow : ""),
      realLast: window.__EASYOFFICE_COPILOT_REAL_LAST__ || null,
      statusLabel,
      replyText,
    };
  });
  if (expectCursor && !telemetry.cursorSeen) {
    throw new Error("Copilot completed without displaying the real copilot cursor (#eo-copilot-cursor-layer)");
  }
  if (telemetry.realLast?.aborted) {
    throw new Error(`Copilot real cursor actuation was unexpectedly aborted: ${telemetry.realLast.aborted}`);
  }
  if (telemetry.droppedWarning) {
    throw new Error(`Copilot recording surfaced a dropped-operations status warning: ${telemetry.droppedWarning}`);
  }
  if (expectEditDone && telemetry.statusLabel !== "완료") {
    throw new Error(`Copilot completion status expected "완료", got ${JSON.stringify(telemetry.statusLabel)}`);
  }
  await hidePointer(page);
  if (holdAfterMs > 0) await sleep(holdAfterMs);
  return telemetry;
}

// ---- SHEET (엑셀 / 시트) ----

export async function setupCopilotSheet(page, context = {}) {
  await typeTable(page, 0, SHORT_TABLE);
  await connectCopilotPanel(page, context);
}

export async function interactCopilotSheet(page, opts = {}) {
  await runCopilotTurn(page, { prompt: COPILOT_PROMPT, ...opts });
  const outcome = await page.evaluate(() => {
    const cellText = (ref) => document.querySelector(`#pane-sheet td[data-cell="${ref}"]`)?.textContent?.trim() || "";
    const isBold = (ref) => {
      const td = document.querySelector(`#pane-sheet td[data-cell="${ref}"]`);
      if (!td) return false;
      const w = getComputedStyle(td).fontWeight;
      return w === "bold" || Number(w) >= 600;
    };
    return {
      row6: ["A6", "B6", "C6", "D6", "E6"].map((ref) => [ref, cellText(ref)]),
      headerBold: ["A1", "B1", "C1", "D1", "E1"].map((ref) => [ref, isBold(ref)]),
    };
  });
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
}

export const interactWithCopilot = interactCopilotSheet;

// ---- DOC (워드 / 문서) ----

export async function setupCopilotDoc(page, context = {}) {
  await page.evaluate(() => {
    const ed = document.getElementById("doc-editor");
    ed?.focus?.();
    const sc = document.querySelector(".doc-scroll-container");
    if (sc) sc.scrollTop = 0;
  });
  for (const [idx, text] of DOC_SEED_PARAGRAPHS.entries()) {
    await typeKeys(page, text, 0);
    if (idx < DOC_SEED_PARAGRAPHS.length - 1) await page.keyboard.press("Enter");
  }
  await page.evaluate(() => {
    const sc = document.querySelector(".doc-scroll-container");
    if (sc) sc.scrollTop = 0;
  });
  await sleep(300);
  await connectCopilotPanel(page, context);
}

export async function interactCopilotDoc(page, opts = {}) {
  await runCopilotTurn(page, { prompt: COPILOT_DOC_PROMPT, ...opts });
  await page.evaluate(() => {
    const sc = document.querySelector(".doc-scroll-container");
    if (sc) sc.scrollTop = 0;
  });
  const outcome = await page.evaluate(() => {
    const blocks = [...document.querySelectorAll("#doc-editor p, #doc-editor h1, #doc-editor h2, #doc-editor h3, #doc-editor li")]
      .map((el) => el.textContent?.trim() || "")
      .filter(Boolean);
    return { blocks, fullText: document.getElementById("doc-editor")?.textContent || "" };
  });
  if (!outcome.fullText.includes("12%")) {
    throw new Error(`Copilot DOC edit did not update 8% -> 12% (blocks=${JSON.stringify(outcome.blocks)})`);
  }
  if (outcome.blocks.length < DOC_SEED_PARAGRAPHS.length + 1) {
    throw new Error(`Copilot DOC edit did not append a new paragraph (count=${outcome.blocks.length})`);
  }
}

// ---- HWP (한글) ----

export async function setupCopilotHwp(page, context = {}) {
  await waitHwpReady(page);
  await page.evaluate(() => { window.open = undefined; });
  await page.setInputFiles("#file-open-input", HWP_SAMPLE);
  await page.waitForFunction(() => /열기 완료/.test(document.getElementById("status-command-feedback")?.textContent || ""), undefined, { timeout: 40_000 });
  await sleep(1800);
  await connectCopilotPanel(page, context);
}

export async function interactCopilotHwp(page, opts = {}) {
  await runCopilotTurn(page, { prompt: COPILOT_HWP_PROMPT, holdAfterMs: 0, ...opts });
  // Keep the cover title visible at top of the HWP viewport for clean final framing (fail fast if container missing).
  await page.frameLocator("#hwp-frame").locator("#scroll-container").evaluate(
    (el) => { el.scrollTop = 0; },
    undefined,
    { timeout: 5_000 },
  );
  await sleep(900);

  const hwpRead = await page.evaluate(() => {
    if (typeof window.__eoHwpCall !== "function") {
      throw new Error("HWP editor port hook (__eoHwpCall) is missing; cannot verify updated document text");
    }
    return window.__eoHwpCall("readParagraphRange", { startIndex: 0, count: 200 });
  });
  const texts = (hwpRead?.paragraphs || []).map((p) => String(p.text || ""));
  if (!texts.some((t) => t.includes("2026. 12."))) {
    throw new Error(`Copilot HWP edit did not persist '2026. 12.' in document paragraphs (count=${texts.length})`);
  }
  if (hwpRead?.selection?.hasSelection) {
    throw new Error(`Copilot HWP edit left lingering selection: ${JSON.stringify(hwpRead.selection)}`);
  }
  const selBadgeVisible = await page.evaluate(() => {
    const row = document.getElementById("copilot-selection-row");
    return Boolean(row && !row.hidden);
  });
  if (selBadgeVisible) {
    throw new Error("Copilot HWP panel left selection badge (#copilot-selection-row) visible after edit");
  }
}

// ---- SLIDE (슬라이드 / 파워포인트) ----

export async function setupCopilotSlide(page, context = {}) {
  await writeSlide(page, 0);
  await connectCopilotPanel(page, context);
}

export async function interactCopilotSlide(page, opts = {}) {
  await runCopilotTurn(page, { prompt: COPILOT_SLIDE_PROMPT, ...opts });
  const outcome = await page.evaluate(() => ({
    thumbCount: document.querySelectorAll("#slide-thumb-list .slide-thumb").length,
    title: document.getElementById("slide-title-zone")?.textContent?.trim() || "",
    lower: document.getElementById("slide-lower-zone")?.textContent?.trim() || "",
  }));
  if (outcome.thumbCount < 2) {
    throw new Error(`Copilot SLIDE edit did not add a slide (thumbCount=${outcome.thumbCount})`);
  }
  if (!outcome.title.includes("다음 분기 계획") || !outcome.lower.includes("노트 재고")) {
    throw new Error(`Copilot SLIDE edit did not write requested content (title=${JSON.stringify(outcome.title)}, lower=${JSON.stringify(outcome.lower)})`);
  }
}

// ---- BASE (데이터베이스) ----

export async function setupCopilotBase(page, context = {}) {
  await press(page, page.locator("button:visible", { hasText: /^\s*가져오기\s*$/ }));
  await page.waitForSelector("#base-import-file");
  await page.setInputFiles("#base-import-file", path.join(SAMPLES, "base-tasks.csv"));
  await page.waitForFunction(() => /준비됨/.test(document.querySelector(".base-dlg, dialog[open]")?.textContent || ""));
  await page.fill("#base-import-table-name", "작업 목록");
  await press(page, "#btn-base-import-apply");
  await page.waitForFunction(() => document.querySelectorAll("#pane-base tr.base-grid-row").length >= 20);
  await sleep(300);
  await page.evaluate(() => {
    window.__eoBaseInitialRows = document.querySelectorAll("#pane-base tr.base-grid-row").length;
  });
  await connectCopilotPanel(page, context);
}

export async function interactCopilotBase(page, opts = {}) {
  await runCopilotTurn(page, { prompt: COPILOT_BASE_PROMPT, expectCursor: false, ...opts });
  const outcome = await page.evaluate(() => {
    const st = window.__EASYOFFICE_BASE_BOARD_HOST__?.getBaseStudio?.()?.getState?.();
    const tbl = st?.tables?.find((t) => t.id === st.activeTableId) || st?.tables?.[0];
    return {
      groupRows: document.querySelectorAll("#pane-base tr.base-group-row").length,
      headerText: document.getElementById("pane-base")?.textContent || "",
      view: tbl?.view || "",
      groupByFieldId: tbl?.groupByFieldId || "",
      sorts: tbl?.sorts || [],
      fields: (tbl?.fields || []).map((f) => f.name),
    };
  });
  if (!outcome.headerText.includes("우선순위") || outcome.groupRows < 1) {
    throw new Error(`Copilot BASE edit expected '우선순위' field and grouped rows (outcome=${JSON.stringify({ ...outcome, headerText: outcome.headerText.slice(0, 120) })})`);
  }
}

// ---- BOARD (무한 캔버스) ----

export async function setupCopilotBoard(page, context = {}) {
  await connectCopilotPanel(page, context);
}

export async function interactCopilotBoard(page, opts = {}) {
  await runCopilotTurn(page, { prompt: COPILOT_BOARD_PROMPT, expectCursor: false, ...opts });
  const count = await page.evaluate(() => document.querySelectorAll("#board-viewport .board-node").length);
  if (count < 3) {
    throw new Error(`Copilot BOARD edit expected at least 3 nodes, got ${count}`);
  }
}

// ---- PDF (질문·인용) ----

export async function setupCopilotPdf(page, context = {}) {
  if (!context?.pdfPath) {
    throw new Error("setupCopilotPdf requires context.pdfPath");
  }
  await page.evaluate(() => { window.open = undefined; });
  await page.setInputFiles("#file-open-input", context.pdfPath);
  await page.waitForFunction(() => /열기 완료/.test(document.getElementById("status-command-feedback")?.textContent || ""));
  await sleep(1000);
  await connectCopilotPanel(page, context);
}

export async function interactCopilotPdf(page, opts = {}) {
  const telemetry = await runCopilotTurn(page, {
    prompt: COPILOT_PDF_PROMPT,
    expectCursor: false,
    expectEditDone: false,
    ...opts,
  });
  if (!telemetry.replyText) {
    throw new Error("Copilot PDF ask turn returned an empty reply");
  }
}
