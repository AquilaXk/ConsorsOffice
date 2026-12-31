// Real-model Copilot interaction scenes across ConsorsOffice modules (SHEET, DOC, HWP, SLIDE, BASE, BOARD, PDF).
// Every scene prepares real workspace content, connects the Copilot panel to a real model endpoint (`local_http` -> loopback Gemini bridge
// or user loopback server) before the cut, sends a real prompt, and verifies live actuation and resulting workspace changes.
import path from "node:path";
import { REPO } from "../webkit-dom/support.mjs";
import { HWP_SAMPLE, waitHwpReady } from "./hwp-scene.mjs";
import { glide, hidePointer, press, sleep, typeKeys } from "./lib.mjs";
import { SHORT_TABLE, typeTable } from "./sheet-scene.mjs";
import { writeSlide } from "./slide-scene.mjs";

const SAMPLES = path.join(REPO, "docs/media-src");

export const COPILOT_PROMPT = "F열에 제품별 연간 합계(=SUM) 수식을 넣고, 6행에 분기별 합계(=SUM), 7행에 분기별 평균(=AVERAGE) 행을 추가해 줘. 1행 머리글과 6행 합계에 굵게·배경색 서식을 지정하고 A1:E5 범위로 분기별 매출 비교 세로 막대 차트도 만들어 줘";
export const COPILOT_DOC_PROMPT = "임원 보고용으로 다듬어 줘: 2번 문단의 8%를 14.5%로 수정하고, 3번 문단의 채널별 성과를 구체화하며, 4번 문단 재고 리스크 대응안을 보강한 뒤 마지막에 3분기 핵심 과제 3가지를 글머리 목록과 요약 표로 추가해 줘";
export const COPILOT_HWP_PROMPT = "문서 끝에 '1. 2027년 핵심 목표: 매출 25% 성장 및 핵심 제품군 공급 확대'와 '2. 2026. 12. 분기별 실행 일정: 1분기 설계, 2분기 시범 도입, 3분기 전사 확산' 두 문단을 추가해 줘";
export const COPILOT_SLIDE_PROMPT = "제목이 '3분기 성장 전략'이고 짧은 핵심 과제 4개와 우측에 분기별 목표 매출 비교 막대 차트 개체가 포함된 새 슬라이드를 추가해 줘";
export const COPILOT_BASE_PROMPT = "우선순위(긴급, 높음, 보통, 낮음) 선택 필드를 추가하고, 3분기 신규 과제 2건(제목: '모바일 앱 성능 최적화'·상태: '진행 중'·금액: 4200000, 제목: '보안 감사 자동화'·상태: '대기'·금액: 3100000)을 레코드로 추가한 뒤 보드로 바꾸지 말고 데이터시트에서 그룹화 기준을 '상태' 필드로 지정(groupField: 상태)하고 '금액' 필드를 내림차순으로 정렬(sortField: 금액, sortDir: desc)해 줘";
export const COPILOT_BOARD_PROMPT = "요구사항 분석 -> UI 설계 -> 백엔드 API -> QA 자동 검증(다이아몬드)에서 '통과'는 단계적 배포 -> 운영 모니터링으로, '보완'은 핫픽스 검증으로 분기되는 7개 노드 출시 파이프라인 흐름도를 가로 방향(LR)으로 연결선 라벨과 함께 만들어 줘";
export const COPILOT_PDF_PROMPT = "문서 전체를 분석해 2분기 핵심 성과, 제품별 변동 요인, 리스크 및 3분기 권고안을 마크다운 표와 항목 목록으로 정리하고 모든 근거에 [1쪽] 형식으로 쪽 번호를 인용해 줘";

const ACCEPT_BTN = '#copilot-thread button[data-copilot-action="accept"]';
const KEEP_BTN = '#copilot-thread button[data-copilot-action="keep"]';
const ITEM_ACCEPT_BTN = '.eo-copilot-diff-block button[data-copilot-item-action="accept"]';
const CURSOR_LAYER = "#eo-copilot-cursor-layer";
const ERROR_REPLY = "#copilot-thread .eo-copilot-reply--error";

const DOC_SEED_PARAGRAPHS = [
  "2분기 제품 판매 실적 보고서",
  "2분기에는 노트와 파일의 판매가 늘었고 전체 판매량은 직전 분기보다 8% 증가했습니다.",
  "온라인 스토어와 기업 납품 채널이 동반 성장했으나 일부 품목의 지역별 편차가 나타났습니다.",
  "주요 제품군의 재고 현황을 월말 기준으로 점검했으며 성수기 대비 안전 재고 보완이 필요합니다.",
  "위 내용을 바탕으로 다음 분기 영업 및 공급망 운영 계획을 수립합니다.",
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

  // Track whether the real copilot overlay cursor appeared and whether any dropped-operation or interrupt warning surfaced in the status bar.
  await page.evaluate(() => {
    window.__eoCopilotCursorSeen = false;
    window.__eoCopilotDroppedWarning = "";
    window.__eoCopilotInterruptedWarning = "";
    const check = () => {
      const layer = document.getElementById("eo-copilot-cursor-layer");
      if (layer && !layer.hidden) window.__eoCopilotCursorSeen = true;
      const fbText = document.getElementById("status-command-feedback")?.textContent?.trim() || "";
      if (fbText.includes("형식이 맞지 않는 작업")) window.__eoCopilotDroppedWarning = fbText;
      if (fbText.includes("코파일럿 편집을 중지했습니다")) window.__eoCopilotInterruptedWarning = fbText;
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
  {
    prompt,
    pace = 18,
    responseTimeoutMs = 75_000,
    performTimeoutMs = 45_000,
    expectCursor = true,
    expectKeep = false,
    expectEditDone = true,
    acceptFirstItemInline = false,
    holdPreviewMs = 1100,
    holdAfterMs = 1100,
  } = {},
) {
  await press(page, "#copilot-input");
  await typeKeys(page, prompt, pace);
  await sleep(300);
  await press(page, "#btn-copilot-send");
  if (expectCursor) await hidePointer(page);

  if (expectEditDone) {
    await page.waitForFunction(
      ({ acceptSel, keepSel, cursorSel, errorSel, inplaceSel, watchCursor }) => {
        if (document.querySelector(errorSel)) return true;
        const accept = document.querySelector(acceptSel);
        if (accept && accept.checkVisibility?.()) return true;
        const keep = document.querySelector(keepSel);
        if (keep && keep.checkVisibility?.()) return true;
        if (watchCursor) {
          const layer = document.querySelector(cursorSel);
          if (layer && !layer.hidden) return true;
        }
        return [...document.querySelectorAll(inplaceSel)].some((el) => /완료/.test(el.textContent || ""));
      },
      { acceptSel: ACCEPT_BTN, keepSel: KEEP_BTN, cursorSel: CURSOR_LAYER, errorSel: ERROR_REPLY, inplaceSel: "#copilot-thread .eo-copilot-inplace-row", watchCursor: expectCursor },
      { timeout: responseTimeoutMs },
    );
  } else {
    await page.waitForFunction(
      ({ acceptSel, keepSel, cursorSel, errorSel, watchCursor }) => {
        if (document.querySelector(errorSel)) return true;
        const accept = document.querySelector(acceptSel);
        if (accept && accept.checkVisibility?.()) return true;
        const keep = document.querySelector(keepSel);
        if (keep && keep.checkVisibility?.()) return true;
        if (watchCursor) {
          const layer = document.querySelector(cursorSel);
          if (layer && !layer.hidden) return true;
        }
        const sendBtn = document.getElementById("btn-copilot-send");
        const msgCount = document.querySelectorAll("#copilot-thread .eo-copilot-msg--assistant").length;
        return msgCount > 0 && sendBtn?.getAttribute("aria-label") === "보내기";
      },
      { acceptSel: ACCEPT_BTN, keepSel: KEEP_BTN, cursorSel: CURSOR_LAYER, errorSel: ERROR_REPLY, watchCursor: expectCursor },
      { timeout: responseTimeoutMs },
    );
  }

  const errorText = await page.evaluate((sel) => document.querySelector(sel)?.textContent?.trim() || "", ERROR_REPLY);
  if (errorText) {
    throw new Error(`Copilot returned an error reply: ${errorText}`);
  }

  if (await page.locator(ACCEPT_BTN).isVisible()) {
    await sleep(holdPreviewMs);
    if (acceptFirstItemInline && (await page.locator(ITEM_ACCEPT_BTN).count()) >= 2) {
      const beforeBlocks = await page.locator(".eo-copilot-diff-block").count();
      const firstInline = page.locator(ITEM_ACCEPT_BTN).first();
      if (await firstInline.isDisabled()) {
        throw new Error("Inline overlay accept button is unexpectedly disabled after turn settled");
      }
      await press(page, firstInline);
      await page.waitForFunction(
        (prevCount) => document.querySelectorAll(".eo-copilot-diff-block").length < prevCount,
        beforeBlocks,
        { timeout: 10_000 },
      );
      await sleep(750);
    }
    if (await page.locator(ACCEPT_BTN).isVisible()) {
      await press(page, ACCEPT_BTN);
      await hidePointer(page);
      await page.waitForFunction(
        ({ acceptSel, errorSel }) => {
          if (document.querySelector(errorSel)) return true;
          const sendBtn = document.getElementById("btn-copilot-send");
          return !document.querySelector(acceptSel) && sendBtn?.getAttribute("aria-label") === "보내기";
        },
        { acceptSel: ACCEPT_BTN, errorSel: ERROR_REPLY },
        { timeout: 15_000 },
      );
    }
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
  if (expectEditDone) {
    // The status row is rendered after the edit settles; wait for it instead of reading the thread mid-render.
    await page.waitForFunction(
      () => [...document.querySelectorAll("#copilot-thread .eo-copilot-inplace-row")].some((el) => /완료/.test(el.textContent || "")),
      undefined,
      { timeout: 10_000 },
    ).catch(() => {});
  }

  const postError = await page.evaluate((sel) => document.querySelector(sel)?.textContent?.trim() || "", ERROR_REPLY);
  if (postError) {
    throw new Error(`Copilot edit failed after response: ${postError}`);
  }

  let keptDraft = false;
  if (await page.locator(KEEP_BTN).isVisible()) {
    await sleep(600);
    await press(page, KEEP_BTN);
    await hidePointer(page);
    await page.waitForFunction(
      (sel) => !document.querySelector(sel),
      KEEP_BTN,
      { timeout: 10_000 },
    );
    keptDraft = true;
  }

  const telemetry = await page.evaluate(() => {
    window.__eoCopilotCursorObserver?.disconnect?.();
    const fbNow = document.getElementById("status-command-feedback")?.textContent?.trim() || "";
    const statusLabel = document.querySelector("#copilot-thread .eo-copilot-inplace-row")?.textContent?.trim() || "";
    const replyText = document.querySelector("#copilot-thread .eo-copilot-reply")?.textContent?.trim() || "";
    return {
      cursorSeen: Boolean(window.__eoCopilotCursorSeen),
      droppedWarning: window.__eoCopilotDroppedWarning || (fbNow.includes("형식이 맞지 않는 작업") ? fbNow : ""),
      interruptedWarning: window.__eoCopilotInterruptedWarning || (fbNow.includes("코파일럿 편집을 중지했습니다") ? fbNow : ""),
      realLast: window.__CONSORSOFFICE_COPILOT_REAL_LAST__ || null,
      statusLabel,
      replyText,
    };
  });
  if (expectCursor && !telemetry.cursorSeen) {
    throw new Error("Copilot completed without displaying the real copilot cursor (#eo-copilot-cursor-layer)");
  }
  if (expectKeep && !keptDraft) {
    throw new Error("Copilot DRAFT turn did not expose and complete the '유지' action button");
  }
  if (telemetry.interruptedWarning) {
    throw new Error(`Copilot live cursor actuation was unexpectedly interrupted: ${telemetry.interruptedWarning}`);
  }
  if (telemetry.realLast?.aborted) {
    throw new Error(`Copilot real cursor actuation was unexpectedly aborted: ${telemetry.realLast.aborted}`);
  }
  if (telemetry.droppedWarning) {
    throw new Error(`Copilot recording surfaced a dropped-operations status warning: ${telemetry.droppedWarning}`);
  }
  if (expectEditDone && telemetry.statusLabel !== "완료") {
    const dump = await page.evaluate(() => document.getElementById("copilot-thread")?.innerText?.slice(-800) || "");
    throw new Error(`Copilot completion status expected "완료", got ${JSON.stringify(telemetry.statusLabel)}; thread=${JSON.stringify(dump)}`);
  }
  await hidePointer(page);
  if (holdAfterMs > 0) await sleep(holdAfterMs);
  return telemetry;
}

// ---- SHEET (시트) ----

export async function setupCopilotSheet(page, context = {}) {
  await typeTable(page, 0, SHORT_TABLE);
  await connectCopilotPanel(page, context);
}

export async function interactCopilotSheet(page, opts = {}) {
  await runCopilotTurn(page, { prompt: COPILOT_PROMPT, expectCursor: false, ...opts });
  const outcome = await page.evaluate(() => {
    const cellText = (ref) => document.querySelector(`#pane-sheet td[data-cell="${ref}"]`)?.textContent?.trim() || "";
    const isBold = (ref) => {
      const td = document.querySelector(`#pane-sheet td[data-cell="${ref}"]`);
      if (!td) return false;
      const w = getComputedStyle(td).fontWeight;
      return w === "bold" || Number(w) >= 600;
    };
    return {
      row6: ["A6", "B6", "C6", "D6", "E6", "F6"].map((ref) => [ref, cellText(ref)]),
      row7: ["A7", "B7", "C7", "D7", "E7"].map((ref) => [ref, cellText(ref)]),
      colF: ["F1", "F2", "F3", "F4", "F5"].map((ref) => [ref, cellText(ref)]),
      headerBold: ["A1", "B1", "C1", "D1", "E1"].map((ref) => [ref, isBold(ref)]),
      chartCount: document.querySelectorAll("#sheet-chart-layer .sheet-chart-card").length,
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
  const colFMap = Object.fromEntries(outcome.colF);
  if (String(colFMap.F2 || "").replace(/,/g, "") !== "575") {
    throw new Error(`Copilot annual total F2 expected 575, got ${JSON.stringify(colFMap)}`);
  }
  const unboldHeaders = outcome.headerBold.filter(([, bold]) => !bold).map(([ref]) => ref);
  if (unboldHeaders.length > 0) {
    throw new Error(`Copilot did not bold header cells: ${unboldHeaders.join(", ")}`);
  }
  if (outcome.chartCount < 1) {
    throw new Error("Copilot SHEET edit did not insert the requested quarterly comparison chart");
  }
}

export const interactWithCopilot = interactCopilotSheet;

// ---- DOC (문서) ----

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
  await runCopilotTurn(page, { prompt: COPILOT_DOC_PROMPT, expectCursor: false, acceptFirstItemInline: true, ...opts });
  await page.evaluate(() => {
    const sc = document.querySelector(".doc-scroll-container");
    if (sc) sc.scrollTop = 0;
  });
  const outcome = await page.evaluate(() => {
    const blocks = [...document.querySelectorAll("#doc-editor p, #doc-editor h1, #doc-editor h2, #doc-editor h3, #doc-editor li, #doc-editor table")]
      .map((el) => el.textContent?.trim() || "")
      .filter(Boolean);
    return {
      blocks,
      tableCount: document.querySelectorAll("#doc-editor table").length,
      fullText: document.getElementById("doc-editor")?.textContent || "",
    };
  });
  if (!outcome.fullText.includes("14.5%")) {
    throw new Error(`Copilot DOC edit did not update 8% -> 14.5% (blocks=${JSON.stringify(outcome.blocks)})`);
  }
  if (outcome.blocks.length < DOC_SEED_PARAGRAPHS.length + 2) {
    throw new Error(`Copilot DOC edit did not append Q3 action items/table (count=${outcome.blocks.length})`);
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
  await runCopilotTurn(page, { prompt: COPILOT_HWP_PROMPT, expectCursor: false, holdAfterMs: 0, ...opts });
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
  if (!texts.some((t) => t.includes("2027") || t.includes("핵심 목표"))) {
    throw new Error(`Copilot HWP edit did not append 2027 plan paragraphs (count=${texts.length})`);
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

// ---- SLIDE (슬라이드) ----

export async function setupCopilotSlide(page, context = {}) {
  await writeSlide(page, 0);
  await connectCopilotPanel(page, context);
}

export async function interactCopilotSlide(page, opts = {}) {
  await runCopilotTurn(page, { prompt: COPILOT_SLIDE_PROMPT, expectCursor: true, expectKeep: true, ...opts });
  const outcome = await page.evaluate(() => {
    const stage = document.getElementById("slide-stage-box")?.getBoundingClientRect();
    const chartEl = document.querySelector("#slide-canvas-layer .slide-el--chart, #slide-stage-box .slide-el--chart");
    const chartRect = chartEl?.getBoundingClientRect?.() || null;
    return {
      thumbCount: document.querySelectorAll("#slide-thumb-list .slide-thumb").length,
      title: document.getElementById("slide-title-zone")?.textContent?.trim() || "",
      lower: document.getElementById("slide-lower-zone")?.textContent?.trim() || "",
      chartCount: document.querySelectorAll("#slide-canvas-layer .slide-el--chart, #slide-stage-box .slide-el--chart").length,
      chartLeftRatio: stage && chartRect && stage.width > 0 ? (chartRect.left - stage.left) / stage.width : null,
      chartRightOverflow: stage && chartRect ? chartRect.right - stage.right : null,
    };
  });
  if (outcome.thumbCount < 2) {
    throw new Error(`Copilot SLIDE edit did not add a slide (thumbCount=${outcome.thumbCount})`);
  }
  if (!outcome.title.includes("3분기")) {
    throw new Error(`Copilot SLIDE edit did not write requested slide title (title=${JSON.stringify(outcome.title)})`);
  }
  if (!outcome.lower) {
    throw new Error("Copilot SLIDE edit did not write requested slide body items");
  }
  if (outcome.chartCount < 1) {
    throw new Error(`Copilot SLIDE edit did not insert a chart element (outcome=${JSON.stringify(outcome)})`);
  }
  if (outcome.chartLeftRatio !== null && outcome.chartLeftRatio < 0.45) {
    throw new Error(`Copilot SLIDE chart overlapped left body zone (chartLeftRatio=${outcome.chartLeftRatio.toFixed(2)})`);
  }
  if (outcome.chartRightOverflow !== null && outcome.chartRightOverflow > 4) {
    throw new Error(`Copilot SLIDE chart overflowed right edge of stage (overflow=${outcome.chartRightOverflow.toFixed(1)}px)`);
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
    const st = window.__CONSORSOFFICE_BASE_BOARD_HOST__?.getBaseStudio?.()?.getState?.();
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
  if (count < 6) {
    throw new Error(`Copilot BOARD edit expected at least 6 nodes, got ${count}`);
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
  const mdCheck = await page.evaluate(() => ({
    replyLen: document.querySelector("#copilot-thread .eo-copilot-reply")?.textContent?.trim().length || 0,
    tables: document.querySelectorAll("#copilot-thread .eo-copilot-md-table").length,
    chips: document.querySelectorAll("#copilot-thread .eo-copilot-page-chip").length,
  }));
  if (!telemetry.replyText || mdCheck.replyLen < 80) {
    throw new Error(`Copilot PDF ask turn returned too short a reply (${JSON.stringify(mdCheck)})`);
  }
}
