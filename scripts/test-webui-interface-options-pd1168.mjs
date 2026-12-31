import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createMemoryStorage, switchModule } from "./test-support/modules.mjs";
import { readText } from "./test-support/read-text.mjs";

// PD-1168: 사용자 인터페이스 옵션 정리(미니 도구 모음·빠른 분석·실시간 미리 보기 유지, 나머지 5개 제거)와
// 참조 앱의 빠른 분석(서식·차트·합계·표·스파크라인) 패널을 우리 디자인 토큰으로 구현한다.

const REPO = fileURLToPath(new URL("../", import.meta.url));
const INDEX_HTML = readText(path.join(REPO, "crates/consorsoffice-app/ui/index.html"));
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

async function openOptions(h, mod) {
  const item = h.document.querySelector(`#menu-bar .md-item[data-kinds~="${mod}"][data-studio-menu-cmd="doc-options"]`);
  assert.ok(item, `${mod} options menu item exists`);
  h.userClick(item);
  await flushAsyncTurns(6);
}

async function confirm(h, btnId) {
  h.userClick(byId(h, btnId));
  await flushAsyncTurns(8);
}

async function selectSheetRange(h, from, keys) {
  const reset = cell(h, from === "A1" ? "B2" : "A1");
  if (reset) {
    h.userClick(reset);
    await flushAsyncTurns(2);
  }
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

test("PD-1168 general tabs keep only the three interface options and remove the five fixed options everywhere", () => {
  const dialogBlock = (id) => {
    const start = INDEX_HTML.indexOf(`<dialog id="${id}"`);
    const end = INDEX_HTML.indexOf("</dialog>", start);
    return INDEX_HTML.slice(start, end);
  };
  for (const id of ["doc-options-dialog", "sheet-options-dialog", "slide-options-dialog"]) {
    const block = dialogBlock(id);
    for (const gone of [
      "다중 디스플레이를 사용하는 경우",
      "가장 보기 좋은 모습으로 최적화",
      "호환성에 최적화",
      "끌어오는 동안 문서 내용 업데이트",
      "자동으로 리본 축소",
      "기본적으로 검색 상자 축소",
      "화면 설명 스타일",
    ]) {
      assert.equal(block.includes(gone), false, `${id} removes ${gone}`);
    }
  }
  assert.ok(dialogBlock("doc-options-dialog").includes("선택 영역에 미니 도구 모음 표시"));
  assert.ok(dialogBlock("doc-options-dialog").includes("실시간 미리 보기 사용"));
  assert.ok(dialogBlock("sheet-options-dialog").includes("선택 영역에 대한 빠른 분석 옵션 표시"));
  assert.ok(dialogBlock("slide-options-dialog").includes("선택 영역에 미니 도구 모음 표시"));
});

test("PD-1168 DOC, SHEET and SLIDE general tabs expose the kept options with defaults and no removed controls", async () => {
  const h = await openMod("DOC");
  await openOptions(h, "DOC");
  const docPanel = h.document.querySelector('#doc-options-dialog [data-opt-panel="general"]');
  assert.deepEqual(
    [...docPanel.querySelectorAll(".dialog-checkbox span")].map((el) => el.textContent.trim()).slice(0, 2),
    ["선택 영역에 미니 도구 모음 표시", "실시간 미리 보기 사용"],
  );
  assert.equal(byId(h, "doc-opt-mini-toolbar").checked, true);
  assert.equal(byId(h, "doc-opt-live-preview").checked, true);
  for (const gone of ["doc-opt-multi-display-best", "doc-opt-drag-update", "doc-opt-auto-hide-ribbon", "doc-opt-screentip-style", "doc-opt-a11y-screentip-style"]) {
    assert.equal(byId(h, gone), null, `${gone} removed`);
  }
  h.userClick(byId(h, "doc-options-dialog").querySelector(".dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(4);

  const s = await openMod("SHEET");
  await openOptions(s, "SHEET");
  const sheetPanel = s.document.querySelector('#sheet-options-dialog [data-sheet-opt-panel="general"]');
  assert.deepEqual(
    [...sheetPanel.querySelectorAll(".dialog-checkbox span")].map((el) => el.textContent.trim()),
    [
      "선택 영역에 미니 도구 모음 표시",
      "선택 영역에 대한 빠른 분석 옵션 표시",
      "실시간 미리 보기 사용",
      "이 응용 프로그램을 시작할 때 시작 화면 표시",
    ].slice(0, 3).concat([]),
  );
  assert.equal(byId(s, "sheet-opt-mini-toolbar").checked, true);
  assert.equal(byId(s, "sheet-opt-quick-analysis").checked, true);
  assert.equal(byId(s, "sheet-opt-live-preview").checked, true);
  for (const gone of ["sheet-opt-auto-hide-ribbon", "sheet-opt-collapse-search", "sheet-opt-screentip-style", "sheet-opt-a11y-screentip-style"]) {
    assert.equal(byId(s, gone), null, `${gone} removed`);
  }
  s.userClick(byId(s, "sheet-options-dialog").querySelector(".dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(4);

  const p = await openMod("SLIDE");
  await openOptions(p, "SLIDE");
  const slidePanel = p.document.querySelector('#slide-options-dialog [data-slide-opt-panel="general"]');
  assert.deepEqual(
    [...slidePanel.querySelectorAll(".dialog-checkbox span")].map((el) => el.textContent.trim()),
    ["선택 영역에 미니 도구 모음 표시", "실시간 미리 보기 사용"],
  );
  assert.equal(byId(p, "slide-opt-mini-toolbar").checked, true);
  assert.equal(byId(p, "slide-opt-live-preview").checked, true);
  assert.equal(byId(p, "slide-opt-screentip-style"), null);
  assert.equal(byId(p, "slide-opt-a11y-screentip-style"), null);
});

test("PD-1168 SHEET and SLIDE kept options persist on 확인, discard drafts on 취소 and fail closed", async () => {
  const h = await openMod("SHEET");
  await openOptions(h, "SHEET");
  byId(h, "sheet-opt-mini-toolbar").checked = false;
  byId(h, "sheet-opt-quick-analysis").checked = false;
  byId(h, "sheet-opt-live-preview").checked = false;
  await confirm(h, "btn-sheet-opt-ok");
  const stored = JSON.parse(h.localStorage.getItem("consorsoffice.sheet-options"));
  assert.deepEqual([stored.miniToolbar, stored.quickAnalysis, stored.livePreview], [false, false, false]);
  assert.equal("screenTipStyle" in stored, false);
  assert.equal("autoHideRibbon" in stored, false);
  const ds = h.document.documentElement.dataset;
  assert.equal(ds.eoMiniToolbar, "false");
  assert.equal(ds.eoQuickAnalysis, "false");
  assert.equal(ds.eoLivePreview, "false");
  assert.equal(ds.eoScreentipStyle, undefined);
  const api = h.host.__CONSORSOFFICE_OFFICE_OPTIONS__;
  assert.equal(api.sheetMiniToolbar(), false);
  assert.equal(api.sheetQuickAnalysis(), false);
  assert.equal(api.sheetLivePreview(), false);

  await openOptions(h, "SHEET");
  assert.equal(byId(h, "sheet-opt-quick-analysis").checked, false);
  byId(h, "sheet-opt-quick-analysis").checked = true;
  h.userClick(byId(h, "sheet-options-dialog").querySelector(".dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(4);
  assert.equal(api.sheetQuickAnalysis(), false, "cancel discards drafts");

  const s = await openMod("SLIDE");
  await openOptions(s, "SLIDE");
  byId(s, "slide-opt-mini-toolbar").checked = false;
  byId(s, "slide-opt-live-preview").checked = false;
  await confirm(s, "btn-slide-opt-ok");
  const slideStored = JSON.parse(s.localStorage.getItem("consorsoffice.slide-options"));
  assert.deepEqual([slideStored.miniToolbar, slideStored.livePreview], [false, false]);
  assert.equal("screenTipStyle" in slideStored, false);
  assert.equal(s.host.__CONSORSOFFICE_OFFICE_OPTIONS__.slideMiniToolbar(), false);
  assert.equal(s.host.__CONSORSOFFICE_OFFICE_OPTIONS__.slideLivePreview(), false);

  const corrupt = createMemoryStorage({
    "consorsoffice.sheet-options": JSON.stringify({ miniToolbar: "no", quickAnalysis: 0, livePreview: null }),
    "consorsoffice.slide-options": JSON.stringify({ miniToolbar: "no", livePreview: 1 }),
  });
  const env = { localStorage: corrupt };
  loadUiModule(path.join(REPO, "crates/consorsoffice-app/ui/office-options.js"), env);
  const sheet = env.__CONSORSOFFICE_OFFICE_OPTIONS__.getSheetOptions();
  assert.deepEqual([sheet.miniToolbar, sheet.quickAnalysis, sheet.livePreview], [true, true, true]);
  const slide = env.__CONSORSOFFICE_OFFICE_OPTIONS__.getSlideOptions();
  assert.deepEqual([slide.miniToolbar, slide.livePreview], [true, true]);
});

test("PD-1168 SHEET quick analysis follows the reference categories, labels and real actions", async () => {
  const h = await openMod("SHEET");
  const controller = h.host.__CONSORSOFFICE_SHEET_CONTROLLER__;
  await controller.applyCellEdits([
    { ref: "B2", value: "10", formula: "" },
    { ref: "C2", value: "20", formula: "" },
    { ref: "B3", value: "30", formula: "" },
    { ref: "C3", value: "40", formula: "" },
  ]);
  await selectSheetRange(h, "B2", [["ArrowRight", 1], ["ArrowDown", 1]]);

  const mini = byId(h, "sheet-mini-toolbar");
  assert.ok(mini && mini.hidden === false, "mini toolbar appears on a multi-cell selection");
  const quick = byId(h, "btn-sheet-quick-analysis");
  assert.ok(quick && quick.hidden === false, "quick analysis button appears on a multi-cell selection");
  assert.equal(quick.getAttribute("aria-label"), "빠른 분석(Ctrl+Q)");
  h.userClick(quick);
  const panel = byId(h, "sheet-quick-analysis-panel");
  assert.equal(panel.hidden, false);
  assert.deepEqual(
    [...panel.querySelectorAll(".eo-sheet-quick-analysis-tab")].map((el) => el.textContent.trim()),
    ["서식", "차트", "합계", "표", "스파크라인"],
  );
  assert.deepEqual(
    [...panel.querySelectorAll(".eo-sheet-quick-analysis-item")].map((el) => el.textContent.trim()),
    ["데이터", "색조", "아이콘", "보다 큼", "보다 작음", "같음", "상위 10%", "지난 달", "지난 주", "텍스트 포함", "중복 값", "고유 값", "서식 지우기"],
  );

  // 서식 ▸ 데이터 adds the bar preset (the reference data bar gallery tile).
  h.userClick(panel.querySelector('[data-eo-quick-analysis-action="data"]'));
  await flushAsyncTurns(12);
  const rules = h.host.__CONSORSOFFICE_SHEET_RULES__;
  assert.equal(rules.get("Sheet1").cf.some((r) => r.t === "bar"), true, "데이터 applies a data bar rule");

  // 차트 ▸ 꺾은선형 opens the chart dialog with the line type selected.
  await selectSheetRange(h, "B2", [["ArrowRight", 1], ["ArrowDown", 1]]);
  h.userClick(byId(h, "btn-sheet-quick-analysis"));
  h.userClick(panel.querySelector("#sheet-quick-analysis-tab-chart"));
  assert.deepEqual(
    [...panel.querySelectorAll(".eo-sheet-quick-analysis-item .eo-sheet-quick-analysis-label")].map((el) => el.textContent.trim()),
    [
      "묶은 세로 막대형", "묶은 가로 막대형", "분산형", "꺾은선형", "원형",
      "누적 세로 막대형", "누적 가로 막대형", "주식형", "표면형", "방사형", "영역형",
    ],
  );
  const disabledChart = ["stackedColumn", "stackedBar", "surface", "area"].map((key) =>
    panel.querySelector(`[data-eo-quick-analysis-action="${key}"]`),
  );
  for (const item of disabledChart) {
    assert.ok(item, "unsupported chart item renders");
    assert.equal(item.getAttribute("aria-disabled"), "true");
    assert.equal(item.getAttribute("title"), "차트 엔진 미지원");
    assert.match(item.getAttribute("aria-label"), /, 차트 엔진 미지원$/);
    assert.equal(item.querySelector(".eo-sheet-quick-analysis-tag")?.textContent.trim(), "미지원");
  }
  h.userClick(disabledChart[0]);
  await flushAsyncTurns(4);
  assert.equal(byId(h, "sheet-chart-dialog").open, false, "a disabled chart item opens nothing");
  assert.equal(byId(h, "sheet-quick-analysis-panel").hidden, false, "a disabled chart item keeps the panel open");
  h.userClick(panel.querySelector('[data-eo-quick-analysis-action="line"]'));
  await flushAsyncTurns(10);
  assert.equal(byId(h, "sheet-chart-dialog").open, true, "chart dialog opens");
  assert.equal(byId(h, "sheet-chart-type").value, "line", "chart type is line");
  h.userClick(h.document.querySelector("#sheet-chart-dialog .dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(4);

  // 합계 ▸ 합계 writes SUM formulas below each numeric column.
  await selectSheetRange(h, "B2", [["ArrowRight", 1], ["ArrowDown", 1]]);
  h.userClick(byId(h, "btn-sheet-quick-analysis"));
  h.userClick(panel.querySelector("#sheet-quick-analysis-tab-sum"));
  assert.deepEqual(
    [...panel.querySelectorAll(".eo-sheet-quick-analysis-item")].map((el) => el.textContent.trim()),
    ["합계", "평균", "개수", "총 %", "누계"],
  );
  h.userClick(panel.querySelector('[data-eo-quick-analysis-action="sum"]'));
  await flushAsyncTurns(12);
  const sumB = controller.getEntry("B4");
  const sumC = controller.getEntry("C4");
  assert.match(String(sumB?.formula || ""), /^=SUM\(B2:B3\)$/i);
  assert.match(String(sumC?.formula || ""), /^=SUM\(C2:C3\)$/i);

  // 표 ▸ 표 and 새 피벗 테이블 open their real dialogs.
  await selectSheetRange(h, "B2", [["ArrowRight", 1], ["ArrowDown", 1]]);
  h.userClick(byId(h, "btn-sheet-quick-analysis"));
  h.userClick(panel.querySelector("#sheet-quick-analysis-tab-table"));
  h.userClick(panel.querySelector('[data-eo-quick-analysis-action="table"]'));
  await flushAsyncTurns(10);
  assert.equal(byId(h, "sheet-table-dialog").open, true, "표 opens the table dialog");
  h.userClick(h.document.querySelector("#sheet-table-dialog .dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(4);
  h.userClick(byId(h, "btn-sheet-quick-analysis"));
  h.userClick(panel.querySelector("#sheet-quick-analysis-tab-table"));
  h.userClick(panel.querySelector('[data-eo-quick-analysis-action="pivot"]'));
  await flushAsyncTurns(10);
  assert.equal(byId(h, "sheet-pivot-dialog").open, true, "새 피벗 테이블 opens the pivot dialog");
  h.userClick(h.document.querySelector("#sheet-pivot-dialog .dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(4);

  // 스파크라인 ▸ 선 opens the sparkline dialog.
  await selectSheetRange(h, "B2", [["ArrowRight", 1], ["ArrowDown", 1]]);
  h.userClick(byId(h, "btn-sheet-quick-analysis"));
  h.userClick(panel.querySelector("#sheet-quick-analysis-tab-sparkline"));
  assert.deepEqual(
    [...panel.querySelectorAll(".eo-sheet-quick-analysis-item")].map((el) => el.textContent.trim()),
    ["선", "열", "승패"],
  );
  h.userClick(panel.querySelector('[data-eo-quick-analysis-action="line"]'));
  await flushAsyncTurns(10);
  assert.equal(byId(h, "sheet-spark-dialog").open, true, "선 opens the sparkline dialog");
});

test("PD-1168 turning SHEET quick analysis and mini toolbar off hides them and Ctrl+Q toggles the panel", async () => {
  const h = await openMod("SHEET");
  await selectSheetRange(h, "B2", [["ArrowRight", 1], ["ArrowDown", 1]]);
  const mini = byId(h, "sheet-mini-toolbar");
  const quick = byId(h, "btn-sheet-quick-analysis");
  assert.equal(mini.hidden, false);
  assert.equal(quick.hidden, false);
  h.userClick(quick);
  assert.equal(byId(h, "sheet-quick-analysis-panel").hidden, false);
  h.document.dispatchEvent({ type: "keydown", key: "Escape", target: h.document.activeElement, ctrlKey: false });
  await flushAsyncTurns(4);
  assert.equal(byId(h, "sheet-quick-analysis-panel").hidden, true, "Escape closes the panel");

  h.document.dispatchEvent({ type: "keydown", key: "q", target: h.document.activeElement, ctrlKey: true });
  await flushAsyncTurns(4);
  assert.equal(byId(h, "sheet-quick-analysis-panel").hidden, false, "Ctrl+Q opens the panel");

  await openOptions(h, "SHEET");
  byId(h, "sheet-opt-mini-toolbar").checked = false;
  byId(h, "sheet-opt-quick-analysis").checked = false;
  await confirm(h, "btn-sheet-opt-ok");
  assert.equal(mini.hidden, true);
  assert.equal(quick.hidden, true);
  assert.equal(byId(h, "sheet-quick-analysis-panel").hidden, true);
});

test("PD-1168 SHEET mini toolbar formats the selection and live preview gates the conditional-format gallery", async () => {
  const h = await openMod("SHEET");
  await selectSheetRange(h, "B2", [["ArrowRight", 1], ["ArrowDown", 1]]);
  const mini = byId(h, "sheet-mini-toolbar");
  const bold = mini.querySelector('[data-eo-mini-format="bold"]');
  h.userClick(bold);
  await flushAsyncTurns(12);
  for (const ref of ["B2", "C2", "B3", "C3"]) assert.equal(cell(h, ref).style.fontWeight, "600", `${ref} bold`);
  assert.equal(bold.getAttribute("aria-pressed"), "true");

  const rules = h.host.__CONSORSOFFICE_SHEET_RULES__;
  rules.replaceAll({});
  await openOptions(h, "SHEET");
  byId(h, "sheet-opt-live-preview").checked = false;
  await confirm(h, "btn-sheet-opt-ok");
  const tile = h.document.querySelector('.cfg-tile[data-sheet-cf="bar-grad-blue"]');
  assert.ok(tile, "CF bar tile exists");
  tile.dispatchEvent({ type: "mouseenter", target: tile });
  await flushAsyncTurns(6);
  assert.equal(rules.get("Sheet1").cf.length, 0, "live preview off adds no hover preview rule");
  await openOptions(h, "SHEET");
  byId(h, "sheet-opt-live-preview").checked = true;
  await confirm(h, "btn-sheet-opt-ok");
  tile.dispatchEvent({ type: "mouseenter", target: tile });
  await flushAsyncTurns(6);
  assert.equal(rules.get("Sheet1").cf.length, 1, "live preview on previews the hovered gallery rule");
  tile.dispatchEvent({ type: "mouseleave", target: tile });
  await flushAsyncTurns(4);
  assert.equal(rules.get("Sheet1").cf.length, 0, "leaving the tile reverts the preview");
});

test("PD-1168 SLIDE mini toolbar formats selected text and live previews theme tiles", async () => {
  const h = await openMod("SLIDE");
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  canvas.addElement({
    kind: "textbox", x: 100, y: 100, w: 320, h: 120,
    text: "제목", font: "Pretendard", fontSizePt: 24, bold: true, italic: false, underline: false, align: "center", color: "2563EB",
  });
  await flushAsyncTurns(6);
  const mini = byId(h, "slide-mini-toolbar");
  assert.ok(mini, "slide mini toolbar exists");
  assert.equal(mini.hidden, false, "mini toolbar shown for a selected text object");
  assert.equal(mini.querySelector('[data-eo-slide-mini-format="bold"]').getAttribute("aria-pressed"), "true");
  h.userClick(mini.querySelector('[data-eo-slide-mini-format="italic"]'));
  await flushAsyncTurns(6);
  assert.equal(canvas.getSelectedElement().italic, true);

  const runAct = (act) => h.document.defaultView.__CONSORSOFFICE_SLIDE_RUN_ACT__(act);
  const before = canvas.currentSlide().colorScheme?.name || "";
  assert.equal(runAct("theme-gallery"), true);
  const popup = byId(h, "eo-theme-popup");
  assert.equal(popup.hidden, false);
  const tile = popup.querySelector('.eo-theme-tile[data-theme-id="ion"]');
  assert.ok(tile, "ion theme tile exists");
  tile.dispatchEvent({ type: "mouseenter", target: tile });
  await flushAsyncTurns(4);
  assert.notEqual(canvas.currentSlide().colorScheme?.name || "", before, "hovering previews the theme live");
  tile.dispatchEvent({ type: "mouseleave", target: tile });
  await flushAsyncTurns(4);
  assert.equal(canvas.currentSlide().colorScheme?.name || "", before, "leaving restores the original theme");

  await openOptions(h, "SLIDE");
  byId(h, "slide-opt-mini-toolbar").checked = false;
  byId(h, "slide-opt-live-preview").checked = false;
  await confirm(h, "btn-slide-opt-ok");
  assert.equal(byId(h, "slide-mini-toolbar").hidden, true, "mini toolbar hidden when option is off");
  tile.dispatchEvent({ type: "mouseenter", target: tile });
  await flushAsyncTurns(4);
  assert.equal(canvas.currentSlide().colorScheme?.name || "", before, "live preview off keeps the theme unchanged");
});

test("PD-1168 PAGES uses the cleaned DOC options general tab through the backstage", async () => {
  const h = await openMod("DOC");
  h.document.getElementById("doc-editor").dataset.eoDocFlavor = "pages";
  h.document.defaultView.__CONSORSOFFICE_ACTIVATE_MODULE__("DOC");
  await flushAsyncTurns(10);
  h.userClick(h.document.querySelector('.eo-ribbon-tab[data-ribbon-tab="file"]'));
  await flushAsyncTurns(4);
  h.userClick(h.document.querySelector('[data-backstage-action="options"]'));
  await flushAsyncTurns(8);
  assert.equal(byId(h, "doc-options-dialog").open, true, "Pages options open the DOC dialog");
  const panel = h.document.querySelector('#doc-options-dialog [data-opt-panel="general"]');
  assert.ok(panel && !panel.hidden);
  assert.equal(panel.querySelector("#doc-opt-mini-toolbar"), byId(h, "doc-opt-mini-toolbar"));
  assert.equal(panel.querySelector("#doc-opt-live-preview"), byId(h, "doc-opt-live-preview"));
  assert.equal(panel.querySelector("#doc-opt-screentip-style"), null);
});

test("PD-1168 DOC live preview previews design gallery tiles without saving and follows the option", async () => {
  const h = await openMod("DOC");
  h.userClick(h.document.querySelector('.eo-ribbon-tab[data-ribbon-tab="design"]'));
  await flushAsyncTurns(8);
  const tile = h.document.querySelector('.eo-doc-theme-tile[data-doc-theme="facet"]');
  assert.ok(tile, "facet theme tile exists");
  const editor = byId(h, "doc-editor");
  const meta = h.host.__CONSORSOFFICE_SAVE_DOC_META__;
  const beforeMeta = meta.readWordMeta(editor.dataset.eoWordMeta)?.docTheme?.name || "";
  assert.equal(editor.dataset.eoThemeName, undefined);

  tile.dispatchEvent({ type: "mouseenter", target: tile });
  await flushAsyncTurns(4);
  assert.equal(editor.dataset.eoThemeName, "패싯", "hover previews the theme look");
  assert.equal(meta.readWordMeta(editor.dataset.eoWordMeta)?.docTheme?.name || "", beforeMeta, "preview does not write document metadata");
  tile.dispatchEvent({ type: "mouseleave", target: tile });
  await flushAsyncTurns(4);
  assert.equal(editor.dataset.eoThemeName, undefined, "leaving restores the previous look");

  await openOptions(h, "DOC");
  byId(h, "doc-opt-live-preview").checked = false;
  await confirm(h, "btn-doc-opt-ok");
  h.userClick(h.document.querySelector('.eo-ribbon-tab[data-ribbon-tab="design"]'));
  await flushAsyncTurns(6);
  const offTile = h.document.querySelector('.eo-doc-theme-tile[data-doc-theme="facet"]');
  offTile.dispatchEvent({ type: "mouseenter", target: offTile });
  await flushAsyncTurns(4);
  assert.equal(editor.dataset.eoThemeName, undefined, "live preview off keeps the hovered theme unapplied");
});
