import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createMemoryStorage } from "./test-support/modules.mjs";
import { readText } from "./test-support/read-text.mjs";

// PD-1168: 빠른 분석 패널 배치(참조 실캡처 기준 타일 띠)와 미지원 차트 4종의 비활성 사유,
// SHEET·SLIDE 미니 도구 모음의 누락 명령·표시 조건·영속화 완성.

const REPO = fileURLToPath(new URL("../", import.meta.url));
const UI = (name) => readText(path.join(REPO, "crates/consorsoffice-app/ui/" + name));
const TOKENS = UI("tokens.css");
const CONTENT_CSS = UI("content.css");
const byId = (h, id) => h.document.getElementById(id);
const cell = (h, ref) => h.document.querySelector(`#pane-sheet td[data-cell="${ref}"]`);
const fireKey = (h, target, k, extra = {}) => target.dispatchEvent({ type: "keydown", key: k, target, bubbles: true, ...extra });

async function openMod(mod, extra = {}) {
  const localStorage = extra.localStorage || createMemoryStorage();
  const h = await createWorkspaceHarness({ ...extra, localStorage, search: `?module=${mod}` });
  h.localStorage = localStorage;
  await flushAsyncTurns(10);
  return h;
}

async function selectSheetRange(h, from, keys) {
  const start = cell(h, from);
  assert.ok(start, `${from} cell exists`);
  h.userClick(start);
  await flushAsyncTurns(2);
  start.focus();
  for (const [k, n] of keys) {
    for (let i = 0; i < n; i += 1) fireKey(h, h.document.activeElement, k, { shiftKey: true });
  }
  await flushAsyncTurns(4);
}

async function openOptions(h, mod) {
  const item = h.document.querySelector(`#menu-bar .md-item[data-kinds~="${mod}"][data-studio-menu-cmd="doc-options"]`);
  assert.ok(item, `${mod} options item exists`);
  item.dispatchEvent({ type: "pointerdown", target: item, button: 0, bubbles: true });
  item.dispatchEvent({ type: "mousedown", target: item, button: 0, bubbles: true });
  h.userClick(item);
  await flushAsyncTurns(6);
}

test("PD-1168 quick analysis uses the reference tile strip with token sizes and no ellipsis", () => {
  const tokens = TOKENS.match(/--quick-analysis-panel-width:[^;]+;|--quick-analysis-tile-width:[^;]+;|--quick-analysis-icon-size:[^;]+;/g) || [];
  assert.ok(tokens.some((t) => /328px/.test(t)), "panel token is 328px");
  assert.ok(tokens.some((t) => /52px/.test(t)), "tile token is 52px");
  assert.ok(tokens.some((t) => /28px/.test(t)), "icon token is 28px");
  const start = CONTENT_CSS.indexOf(".eo-sheet-quick-analysis-panel");
  const end = CONTENT_CSS.indexOf(".eo-blocked-external-image", start);
  const block = CONTENT_CSS.slice(start, end);
  for (const rule of [".eo-sheet-quick-analysis-strip", ".eo-sheet-quick-analysis-nav", ".eo-sheet-quick-analysis-label", ".eo-sheet-quick-analysis-tag"]) {
    assert.ok(block.includes(rule), "quick analysis defines " + rule);
  }
  assert.match(block, /\.eo-sheet-quick-analysis-tab \+ \.eo-sheet-quick-analysis-tab \{[^}]*border-left:/, "tabs have vertical separators");
  assert.match(block, /\.eo-sheet-quick-analysis-item \{[^}]*white-space: normal;[^}]*word-break: keep-all;/, "tile labels wrap instead of clipping");
  assert.equal(block.includes("text-overflow: ellipsis"), false, "quick analysis never ellipsizes labels");
  assert.equal(block.includes("overflow: hidden"), false, "quick analysis labels are not clipped");
});

test("PD-1168 quick analysis panel exposes the strip navigation and all item labels", async () => {
  const h = await openMod("SHEET");
  await selectSheetRange(h, "B2", [["ArrowRight", 1], ["ArrowDown", 1]]);
  h.userClick(byId(h, "btn-sheet-quick-analysis"));
  const panel = byId(h, "sheet-quick-analysis-panel");
  assert.equal(panel.hidden, false);
  const prev = byId(h, "sheet-quick-analysis-prev");
  const next = byId(h, "sheet-quick-analysis-next");
  assert.ok(prev && next, "strip navigation buttons exist");
  assert.equal(prev.hidden, true, "navigation stays hidden without overflow");
  assert.equal(next.hidden, true);
  assert.equal(panel.querySelectorAll("p").length, 0, "panel carries no explanation paragraph");
  for (const tab of ["format", "chart", "sum", "table", "sparkline"]) {
    h.userClick(byId(h, `sheet-quick-analysis-tab-${tab}`));
    await flushAsyncTurns(2);
    const items = [...panel.querySelectorAll(".eo-sheet-quick-analysis-item")];
    assert.ok(items.length > 0, tab + " has items");
    for (const item of items) {
      assert.ok(item.querySelector(".eo-sheet-quick-analysis-label")?.textContent.trim(), `${tab} item has a label`);
    }
  }
});

test("PD-1168 SHEET mini toolbar completes alignment, font size, indent and color commands", async () => {
  const h = await openMod("SHEET");
  const controller = h.host.__CONSORSOFFICE_SHEET_CONTROLLER__;
  await controller.applyCellEdits([
    { ref: "B2", value: "10", formula: "" },
    { ref: "C2", value: "20", formula: "" },
    { ref: "B3", value: "30", formula: "" },
    { ref: "C3", value: "40", formula: "" },
  ]);
  await flushAsyncTurns(8);
  await selectSheetRange(h, "B2", [["ArrowRight", 1], ["ArrowDown", 1]]);
  const mini = byId(h, "sheet-mini-toolbar");
  assert.equal(mini.hidden, false, "mini toolbar visible on a multi-cell selection");
  for (const id of [
    "btn-sheet-mini-bold", "btn-sheet-mini-italic", "btn-sheet-mini-underline", "btn-sheet-mini-strike",
    "btn-sheet-mini-font-size-up", "btn-sheet-mini-font-size-down",
    "btn-sheet-mini-font-color", "btn-sheet-mini-fill",
    "btn-sheet-mini-align-left", "btn-sheet-mini-align-center", "btn-sheet-mini-align-right",
    "btn-sheet-mini-indent-dec", "btn-sheet-mini-indent-inc",
  ]) {
    assert.ok(byId(h, id), "mini toolbar has " + id);
  }
  assert.equal(byId(h, "sheet-mini-font-color-input")?.type, "color");
  assert.equal(byId(h, "sheet-mini-fill-input")?.type, "color");

  h.userClick(byId(h, "btn-sheet-mini-align-center"));
  await flushAsyncTurns(12);
  assert.equal(controller.getEntry("B2").style.textAlign, "center");
  assert.equal(byId(h, "btn-sheet-mini-align-center").getAttribute("aria-pressed"), "true");

  h.userClick(byId(h, "btn-sheet-mini-font-size-up"));
  await flushAsyncTurns(12);
  assert.equal(controller.getEntry("B2").style.fontSize, "16px", "11pt steps up to 12pt (16px)");

  h.userClick(byId(h, "btn-sheet-mini-indent-inc"));
  await flushAsyncTurns(12);
  assert.equal(controller.getEntry("B2").style.indent, 1);

  h.userClick(byId(h, "btn-sheet-mini-fill"));
  await flushAsyncTurns(12);
  assert.equal(controller.getEntry("B2").style.fill, "ffff00", "fill applies the shown color");
  h.userClick(byId(h, "btn-sheet-mini-font-color"));
  await flushAsyncTurns(12);
  assert.equal(controller.getEntry("B2").style.fontColor, "ff0000", "font color applies the shown color");

  h.userClick(byId(h, "btn-sheet-mini-strike"));
  await flushAsyncTurns(12);
  assert.match(String(controller.getEntry("B2").style.textDecoration || ""), /line-through/);
});

test("PD-1168 SHEET mini toolbar hides on open dialogs and follows the persisted option", async () => {
  const h = await openMod("SHEET");
  await selectSheetRange(h, "B2", [["ArrowRight", 1], ["ArrowDown", 1]]);
  const mini = byId(h, "sheet-mini-toolbar");
  const quick = byId(h, "btn-sheet-quick-analysis");
  assert.equal(mini.hidden, false);
  h.userClick(quick);
  h.userClick(byId(h, "sheet-quick-analysis-tab-chart"));
  h.userClick(h.document.querySelector('[data-eo-quick-analysis-action="line"]'));
  await flushAsyncTurns(12);
  assert.equal(byId(h, "sheet-chart-dialog").open, true);
  assert.equal(mini.hidden, true, "mini toolbar hides while a dialog is open");
  assert.equal(quick.hidden, true, "quick analysis button hides while a dialog is open");
  h.userClick(h.document.querySelector("#sheet-chart-dialog .dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(6);
  await selectSheetRange(h, "B2", [["ArrowRight", 1], ["ArrowDown", 1]]);
  assert.equal(mini.hidden, false, "mini toolbar returns after the dialog closes");

  await openOptions(h, "SHEET");
  assert.equal(byId(h, "sheet-options-dialog").open, true);
  assert.equal(mini.hidden, true, "mini toolbar hides behind the options dialog");
  h.userClick(h.document.querySelector("#sheet-options-dialog .dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(6);

  const seeded = await openMod("SHEET", {
    localStorage: createMemoryStorage({ "consorsoffice.sheet-options": JSON.stringify({ miniToolbar: false, quickAnalysis: true, livePreview: true }) }),
  });
  await selectSheetRange(seeded, "B2", [["ArrowRight", 1], ["ArrowDown", 1]]);
  assert.equal(byId(seeded, "sheet-mini-toolbar").hidden, true, "persisted off hides the mini toolbar");
  assert.equal(byId(seeded, "btn-sheet-quick-analysis").hidden, false);

  const damaged = await openMod("SHEET", {
    localStorage: createMemoryStorage({ "consorsoffice.sheet-options": JSON.stringify({ miniToolbar: "no" }) }),
  });
  await selectSheetRange(damaged, "B2", [["ArrowRight", 1], ["ArrowDown", 1]]);
  assert.equal(byId(damaged, "sheet-mini-toolbar").hidden, false, "damaged option fails closed to on");
});

test("PD-1168 SLIDE mini toolbar completes strike, size, color, alignment and bullet commands", async () => {
  const h = await openMod("SLIDE");
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  canvas.addElement({
    kind: "textbox", x: 100, y: 100, w: 320, h: 120,
    text: "제목", font: "Pretendard", fontSizePt: 24, bold: false, italic: false, underline: false,
    align: "left", color: "2563EB",
  });
  await flushAsyncTurns(6);
  const mini = byId(h, "slide-mini-toolbar");
  assert.equal(mini.hidden, false, "slide mini toolbar visible for a selected text object");
  for (const id of [
    "btn-slide-mini-bold", "btn-slide-mini-italic", "btn-slide-mini-underline", "btn-slide-mini-strike",
    "btn-slide-mini-font-grow", "btn-slide-mini-font-shrink", "btn-slide-mini-textcolor",
    "btn-slide-mini-align-left", "btn-slide-mini-align-center", "btn-slide-mini-align-right",
    "btn-slide-mini-bullet",
  ]) {
    assert.ok(byId(h, id), "slide mini toolbar has " + id);
  }
  assert.equal(byId(h, "slide-mini-textcolor-input").value, "#2563eb");

  h.userClick(byId(h, "btn-slide-mini-strike"));
  await flushAsyncTurns(6);
  assert.equal(canvas.getSelectedElement().strike, true);
  assert.equal(byId(h, "btn-slide-mini-strike").getAttribute("aria-pressed"), "true");

  h.userClick(byId(h, "btn-slide-mini-font-grow"));
  await flushAsyncTurns(6);
  assert.equal(canvas.getSelectedElement().fontSizePt, 28);
  h.userClick(byId(h, "btn-slide-mini-font-shrink"));
  await flushAsyncTurns(6);
  assert.equal(canvas.getSelectedElement().fontSizePt, 24);

  h.userClick(byId(h, "btn-slide-mini-align-center"));
  await flushAsyncTurns(6);
  assert.equal(canvas.getSelectedElement().align, "center");
  assert.equal(byId(h, "btn-slide-mini-align-center").getAttribute("aria-pressed"), "true");

  h.userClick(byId(h, "btn-slide-mini-bullet"));
  await flushAsyncTurns(6);
  assert.ok(canvas.getSelectedElement().para?.bullet, "bullet toggles on");
  assert.equal(byId(h, "btn-slide-mini-bullet").getAttribute("aria-pressed"), "true");

  byId(h, "slide-mini-textcolor-input").value = "#112233";
  h.userClick(byId(h, "btn-slide-mini-textcolor"));
  await flushAsyncTurns(6);
  assert.equal(canvas.getSelectedElement().color, "112233");
});

test("PD-1168 SLIDE mini toolbar requires text, hides on dialogs and follows the persisted option", async () => {
  const h = await openMod("SLIDE");
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  canvas.addElement({ kind: "textbox", x: 80, y: 80, w: 260, h: 90, text: "", fontSizePt: 18 });
  await flushAsyncTurns(6);
  const mini = byId(h, "slide-mini-toolbar");
  assert.equal(mini.hidden, true, "empty text object shows no mini toolbar");
  canvas.updateElement(canvas.getSelectedElement().id, { text: "본문" }, { recordUndo: false });
  canvas.selectElement(canvas.getSelectedElement().id);
  await flushAsyncTurns(6);
  assert.equal(mini.hidden, false, "text object with text shows the mini toolbar");

  await openOptions(h, "SLIDE");
  assert.equal(byId(h, "slide-options-dialog").open, true);
  assert.equal(mini.hidden, true, "mini toolbar hides while the options dialog is open");
  h.userClick(h.document.querySelector("#slide-options-dialog .dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(6);
  canvas.selectElement(canvas.getSelectedElement().id);
  await flushAsyncTurns(6);
  assert.equal(mini.hidden, false, "mini toolbar returns after the options dialog closes");

  const seeded = await openMod("SLIDE", {
    localStorage: createMemoryStorage({ "consorsoffice.slide-options": JSON.stringify({ miniToolbar: false, livePreview: true }) }),
  });
  const seededCanvas = seeded.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  seededCanvas.addElement({ kind: "textbox", x: 100, y: 100, w: 240, h: 80, text: "제목", fontSizePt: 20 });
  await flushAsyncTurns(6);
  assert.equal(byId(seeded, "slide-mini-toolbar").hidden, true, "persisted off hides the slide mini toolbar");

  const damaged = await openMod("SLIDE", {
    localStorage: createMemoryStorage({ "consorsoffice.slide-options": JSON.stringify({ miniToolbar: 0 }) }),
  });
  const damagedCanvas = damaged.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  damagedCanvas.addElement({ kind: "textbox", x: 100, y: 100, w: 240, h: 80, text: "제목", fontSizePt: 20 });
  await flushAsyncTurns(6);
  assert.equal(byId(damaged, "slide-mini-toolbar").hidden, false, "damaged option fails closed to on");
});
