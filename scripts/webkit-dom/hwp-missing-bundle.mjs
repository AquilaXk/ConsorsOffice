import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { editorCall, openSampleWithPanel } from "./hwp.mjs";
import { REPO } from "./support.mjs";
import { CONTROL_SELECTOR } from "./dialog-layout.mjs";
import { analyzeBoxTruncations, collectBoxTruncations } from "./box-truncation.mjs";
import { analyzeBoxWidths, collectBoxWidths } from "./box-width.mjs";
import { analyzeButtonWidths, collectButtons } from "./button-width.mjs";
import { analyzeBoxInsets, collectBoxInsets } from "./box-inset.mjs";
import { analyzeUnitSteppers, collectUnitSteppers } from "./unit-stepper.mjs";
import { analyzeLabelGaps, collectLabelGaps } from "./label-gap.mjs";
import { readTokenMap, tokenPx } from "../design-tokens.mjs";

// PD-1116: the Hangul editor bundle of missing items in a real WebKit — document tabs, 문서마당, document window
// toggles/settings, chart insertion, cross-reference, change tracking, help; and the layout guard of each new dialog
// (truncation, width, inset, label gap, footer order, one-line labels).

const READY_MS = 40000;
const DIALOG_ID = "__visible_hwp_dialog__";
const NON_BOX_TAGS = ["INPUT", "TEXTAREA", "SELECT", "OPTION", "svg", "path"];

const tokensCss = fs.readFileSync(path.join(REPO, "crates/consorsoffice-app/ui/tokens.css"), "utf8");
const tokenMap = readTokenMap(tokensCss);
const labelTokens = { beside: tokenPx(tokenMap, "--label-control-gap"), above: tokenPx(tokenMap, "--label-control-gap-above") };
const unitTokens = { stepperWidth: tokenPx(tokenMap, "--stepper-width"), valueInsetMax: 14, chevronRightInsetMax: 8 };
const insetTokens = { sm: tokenPx(tokenMap, "--control-inset-sm"), md: tokenPx(tokenMap, "--control-inset-md"), lg: tokenPx(tokenMap, "--control-inset-lg") };
const widthTokens = { sm: tokenPx(tokenMap, "--control-width-sm"), md: tokenPx(tokenMap, "--control-width-md"), lg: tokenPx(tokenMap, "--control-width-lg"), xl: tokenPx(tokenMap, "--control-width-xl"), full: String(tokenMap.get("--control-width-full") ?? "100%") };
const buttonTokens = { sm: tokenPx(tokenMap, "--button-width-sm"), md: tokenPx(tokenMap, "--button-width-md"), lg: tokenPx(tokenMap, "--button-width-lg"), xl: tokenPx(tokenMap, "--button-width-xl"), paddingX: tokenPx(tokenMap, "--button-padding-x"), borderWidth: tokenPx(tokenMap, "--button-border-width") };

function studioFrame(page) {
  const frame = page.frames().find((f) => f.url().includes("hwp-studio"));
  assert.ok(frame, "hwp-studio frame is present");
  return frame;
}

async function waitEditor(page) {
  await page.waitForSelector("#hwp-frame");
  await page.waitForFunction(() => document.querySelector(".hwp-host-status")?.hidden === true, undefined, { timeout: READY_MS });
  return studioFrame(page);
}

async function waitVisibleDialog(frame, title) {
  await frame.waitForFunction((wanted) => {
    const wraps = [...document.querySelectorAll(".modal-overlay .dialog-wrap")].filter((w) => {
      const r = w.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(w).visibility !== "hidden" && !w.closest("[hidden]");
    });
    if (!wraps.length) return false;
    const top = wraps.at(-1);
    const titleNode = top.querySelector(".dialog-title");
    const title = titleNode ? [...titleNode.childNodes].filter((node) => node.nodeType === 3).map((node) => node.textContent).join("").trim() : "";
    if (wanted && title !== wanted) return false;
    document.querySelectorAll(`[id="${"__visible_hwp_dialog__"}"]`).forEach((el) => el.removeAttribute("id"));
    top.id = "__visible_hwp_dialog__";
    return true;
  }, title ?? null, { timeout: 10000 });
}

async function closeVisibleDialog(frame) {
  await frame.evaluate(() => {
    const wraps = [...document.querySelectorAll(".modal-overlay .dialog-wrap")].filter((w) => {
      const r = w.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(w).visibility !== "hidden" && !w.closest("[hidden]");
    });
    const top = wraps.at(-1);
    (top?.querySelector(".dialog-close"))?.click();
    document.querySelectorAll('[id="__visible_hwp_dialog__"]').forEach((el) => el.removeAttribute("id"));
  });
  await frame.waitForFunction(() => [...document.querySelectorAll(".modal-overlay .dialog-wrap")].every((w) => {
    const r = w.getBoundingClientRect();
    return r.width === 0 || r.height === 0 || getComputedStyle(w).visibility === "hidden" || w.closest("[hidden]");
  }), undefined, { timeout: 10000 });
}

async function measureVisibleDialog(frame, scopeLabel) {
  const raw = await frame.evaluate((dialogId) => {
    const dialog = document.getElementById(dialogId);
    if (!dialog) throw new Error(`missing measured dialog #${dialogId}`);
    const footer = dialog.querySelector(".dialog-footer");
    const buttons = footer ? [...footer.querySelectorAll(".dialog-btn")].map((b) => b.textContent?.trim() ?? "") : [];
    const rows = [...dialog.querySelectorAll(".dialog-row")].map((row) => {
      const controls = [...row.querySelectorAll("select, input:not([type=checkbox]):not([type=radio]), button.dialog-btn")].map((el) => {
        const r = el.getBoundingClientRect();
        return { tag: el.tagName.toLowerCase(), height: r.height, top: r.top };
      });
      return { controls };
    });
    const titleNode = dialog.querySelector(".dialog-title");
    const title = titleNode ? [...titleNode.childNodes].filter((node) => node.nodeType === 3).map((node) => node.textContent).join("").trim() : "";
    const cards = [...dialog.querySelectorAll(".doc-template-card")].map((card) => ({ name: card.textContent?.trim() ?? "", scrollWidth: card.scrollWidth, clientWidth: card.clientWidth, scrollHeight: card.scrollHeight, clientHeight: card.clientHeight }));
    return { buttons, rows, title, cards };
  }, DIALOG_ID);
  const [truncItems, widthItems, buttonItems, insetItems, unitItems, labelPairs] = await Promise.all([
    frame.evaluate(collectBoxTruncations, [DIALOG_ID, { probeExpanded: true }]),
    frame.evaluate(collectBoxWidths, [DIALOG_ID, CONTROL_SELECTOR]),
    frame.evaluate(collectButtons, [DIALOG_ID]),
    frame.evaluate(collectBoxInsets, [DIALOG_ID]),
    frame.evaluate(collectUnitSteppers, [DIALOG_ID]),
    frame.evaluate(collectLabelGaps, [DIALOG_ID, CONTROL_SELECTOR]),
  ]);
  const controlCount = raw.rows.reduce((sum, row) => sum + row.controls.length, 0);
  if (controlCount > 0) {
    assert.ok(truncItems.length >= 1, `${scopeLabel}: measured at least one box control`);
    assert.ok(widthItems.length >= 1, `${scopeLabel}: measured at least one width item`);
    assert.ok(insetItems.length >= 1, `${scopeLabel}: measured at least one inset item`);
  }
  for (const card of raw.cards) {
    assert.ok(card.scrollWidth <= card.clientWidth + 1 && card.scrollHeight <= card.clientHeight + 1, `${scopeLabel}: card "${card.name}" fits inside its box`);
  }
  assert.deepEqual(analyzeBoxTruncations(scopeLabel, truncItems), [], `${scopeLabel}: zero truncation`);
  assert.deepEqual(analyzeBoxWidths(scopeLabel, widthItems, widthTokens), [], `${scopeLabel}: zero box-width violations`);
  assert.deepEqual(analyzeButtonWidths(scopeLabel, buttonItems, buttonTokens), [], `${scopeLabel}: zero button-width violations`);
  assert.deepEqual(analyzeBoxInsets(scopeLabel, insetItems, insetTokens), [], `${scopeLabel}: zero box-inset violations`);
  assert.deepEqual(analyzeUnitSteppers(scopeLabel, unitItems, unitTokens), [], `${scopeLabel}: zero unit-stepper violations`);
  assert.deepEqual(analyzeLabelGaps(scopeLabel, labelPairs, labelTokens), [], `${scopeLabel}: zero label-gap violations`);
  for (const pair of labelPairs) {
    if (pair.relation === "beside") {
      assert.ok(pair.gap >= labelTokens.beside - 1, `${scopeLabel}: beside label "${pair.labelText}" must not overflow into the ${labelTokens.beside}px gap (got ${pair.gap}px)`);
    }
  }
  const cancelIndex = raw.buttons.findIndex((text) => text === "취소");
  const okIndex = raw.buttons.findIndex((text) => text === "확인");
  assert.ok(cancelIndex >= 0 && okIndex >= 0, `${scopeLabel}: footer has 취소 and 확인 (${raw.buttons.join(", ")})`);
  assert.ok(cancelIndex < okIndex, `${scopeLabel}: footer order is 취소 → 확인 (${raw.buttons.join(", ")})`);
  for (const row of raw.rows) {
    for (const control of row.controls.slice(1)) {
      assert.ok(Math.abs(control.height - row.controls[0].height) <= 0.5, `${scopeLabel}: row controls share a height (${control.tag} ${control.height} vs ${row.controls[0].height})`);
      assert.ok(Math.abs(control.top - row.controls[0].top) <= 0.5, `${scopeLabel}: row controls share a top (${control.tag} ${control.top} vs ${row.controls[0].top})`);
    }
  }
  return raw;
}

async function openCommand(frame, id) {
  void editorCall(frame.page(), "automation.execute", { id, allowDialog: true }).catch(() => {});
}

const dialogs = [
  ["문서 창 모양 설정", "view:doc-window-settings", ["쪽 배치", "쪽 이동", "세로 휠을 가로 이동으로 바꾸기"]],
  ["문서마당", "file:document-madang", ["빈 문서", "업무 보고서", "회의록", "이력서", "기안문"]],
  ["차트", "insert:chart", ["제목", "종류", "항목", "계열 이름", "값", "너비(mm)", "높이(mm)"]],
  ["상호 참조", "insert:cross-reference", ["참조 대상", "이름", "표시 문구"]],
  ["변경 내용 추적", "edit:track-changes", ["내용", "작성자", "기록 추가", "모두 수락", "모두 거부", "추적된 변경"]],
  ["도움말", "help:help", ["ConsorsOffice 한글 편집기 도움말"]],
];

export const hwpMissingBundleSteps = [
  ["PD-1116 문서 창 토글·새 탭·문서마당이 편집기 화면에서 동작한다", async (page) => {
    await openSampleWithPanel(page);
    const frame = studioFrame(page);
    await editorCall(page, "createBlankDocument", { skipUnsavedGuard: true });
    await frame.waitForFunction(() => document.querySelectorAll("#document-tab-list .doc-tab").length === 1, undefined, { timeout: 10000 });

    for (const [cmd, dataset, on, off] of [
      ["view:doc-tabs", "docTabs", "shown", "hidden"],
      ["view:status-line", "statusLine", "shown", "hidden"],
      ["view:scroll-bars", "scrollBars", "shown", "hidden"],
      ["view:page-outline", "pageOutline", "hidden", "shown"],
    ]) {
      const read = () => frame.evaluate((key) => document.documentElement.dataset[key], dataset);
      assert.equal(await read(), on, `${cmd} starts ${on}`);
      await editorCall(page, "automation.execute", { id: cmd, allowDialog: true });
      assert.equal(await read(), off, `${cmd} toggles to ${off}`);
      assert.equal(await frame.locator(`[data-cmd="${cmd}"]`).getAttribute("aria-checked"), String(off === "shown"), `${cmd} check state follows`);
      await editorCall(page, "automation.execute", { id: cmd, allowDialog: true });
      assert.equal(await frame.locator(`[data-cmd="${cmd}"]`).getAttribute("aria-checked"), String(on === "shown"), `${cmd} check state returns`);
      assert.equal(await read(), on, `${cmd} toggles back to ${on}`);
    }

    await editorCall(page, "automation.execute", { id: "edit:track-changes-toggle", allowDialog: true });
    assert.equal(await frame.locator('[data-cmd="edit:track-changes-toggle"]').getAttribute("aria-checked"), "true", "change tracking toggle is on");
    await editorCall(page, "automation.execute", { id: "edit:track-changes-toggle", allowDialog: true });

    await editorCall(page, "automation.execute", { id: "file:new-tab", allowDialog: true });
    await frame.waitForFunction(() => document.querySelectorAll("#document-tab-list .doc-tab").length === 2, undefined, { timeout: 15000 });
    assert.equal(await frame.locator("#document-tab-list .doc-tab.active").count(), 1, "one active tab");
    await frame.locator("#document-tab-list .doc-tab.active .doc-tab-close").click();
    await frame.waitForFunction(() => document.querySelectorAll("#document-tab-list .doc-tab").length === 1, undefined, { timeout: 15000 });

    await editorCall(page, "automation.execute", { id: "file:document-madang", allowDialog: true });
    await waitVisibleDialog(frame, "문서마당");
    assert.equal(await frame.locator("#__visible_hwp_dialog__ .doc-template-card").count(), 5, "five built-in templates");
    await frame.locator("#__visible_hwp_dialog__ .doc-template-card", { hasText: "회의록" }).click();
    await frame.locator("#__visible_hwp_dialog__ .dialog-btn-primary").click();
    await frame.waitForFunction(() => document.querySelectorAll(".modal-overlay .dialog-wrap").length === 0 || [...document.querySelectorAll(".modal-overlay .dialog-wrap")].every((w) => w.getBoundingClientRect().width === 0), undefined, { timeout: 15000 });
    await frame.waitForFunction(() => document.querySelectorAll("#document-tab-list .doc-tab").length === 2, undefined, { timeout: 15000 });
    const read = await editorCall(page, "readParagraphRange", { startIndex: 0, count: 5 });
    assert.match(read.paragraphs.map((p) => p.text).join("\n"), /회의록/, "the chosen template content is in the new document");
  }],

  ["PD-1116 새 대화상자 6종은 겹침·잘림·라벨 간격·푸터 순서 측정 가드를 통과한다", async (page) => {
    await openSampleWithPanel(page);
    const frame = studioFrame(page);
    await editorCall(page, "createBlankDocument", { skipUnsavedGuard: true });
    for (const [title, command, texts] of dialogs) {
      await openCommand(frame, command);
      await waitVisibleDialog(frame, title);
      const raw = await measureVisibleDialog(frame, title);
      assert.equal(raw.title, title, `${command} dialog title`);
      const bodyText = await frame.evaluate(() => document.getElementById("__visible_hwp_dialog__")?.textContent ?? "");
      for (const text of texts) assert.ok(bodyText.includes(text), `${title}: dialog names ${text}`);
      await closeVisibleDialog(frame);
    }
  }],
];
