import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createWebUiDom, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { readText } from "./test-support/read-text.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { openDemoWorkbook } from "./test-support/demo-fixtures.mjs";

// 모달 전수 매칭 배치 21 재작업(PD-949): SHEET 연속 데이터(423×269, 내용 423×237), 하이퍼링크 삽입(415×382, 내용 415×350),
// 이동(391×368, 내용 391×336). 창 높이는 참조 nib 창 프레임(내용 + 32px 제목 줄)이다.

const UI = (name) => readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url)));
const TOKENS = UI("tokens.css");
const SHELL_CSS = UI("shell.css");
const INDEX_HTML = UI("index.html");

const byId = (h, id) => h.document.getElementById(id);
const cssRule = (selector) => {
  const css = SHELL_CSS.replace(/\/\*[\s\S]*?\*\//g, "");
  const found = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter((m) => m[1].split(",").map((part) => part.trim()).includes(selector))
    .map((m) => m[2]);
  assert.ok(found.length > 0, `missing CSS rule: ${selector}`);
  return found.join("\n");
};

async function openSheet() {
  const { sandbox } = await createWebUiDom();
  const cat = sandbox.__CONSORSOFFICE_RIBBON_CATALOG__;
  const offline = sandbox.__CONSORSOFFICE_CREATE_OFFLINE_RPC__({
    getActiveModule: () => "SHEET",
    ribbonCategoryTools: cat.RIBBON_CATEGORY_TOOLS,
    ribbonStyleLabels: cat.RIBBON_STYLE_LABELS,
    contextualToolBadges: cat.CONTEXTUAL_TOOL_BADGES,
    moduleSpecs: cat.MODULE_SPECS,
    localRibbonState: cat.createDefaultRibbonState(),
  });
  const h = await createWebUiDom({
    testIpc: async (command, payload) => offline[command]?.(payload) ?? { status: "ok" },
  });
  await openDemoWorkbook(h.document);
  switchModule(h.document, "SHEET");
  await flushAsyncTurns(8);
  return h;
}

const clickMenu = async (h, selector) => {
  h.userClick(h.document.querySelector(selector));
  await flushAsyncTurns(8);
};

test("PD-949 dialogs keep the measured reference window and content sizes in tokens and shell rules", () => {
  for (const [token, value] of [
    ["--modal-series-dialog-width", "423px"],
    ["--modal-series-content-height", "237px"],
    ["--modal-series-dialog-height", "261px"],
    ["--modal-series-button-width", "100px"],
    ["--control-width-sm", "88px"],
    ["--modal-series-button-top", "203px"],
    ["--modal-series-step-input-left", "100px"],
    ["--modal-series-stop-input-left", "310px"],
    ["--modal-slink-dialog-width", "415px"],
    ["--modal-slink-content-height", "350px"],
    ["--modal-slink-dialog-height", "374px"],
    ["--modal-slink-targets-left", "20px"],
    ["--modal-slink-targets-top", "25px"],
    ["--modal-slink-target-height", "60px"],
    ["--modal-slink-panel-left", "118px"],
    ["--modal-slink-panel-top", "25px"],
    ["--modal-slink-panel-width", "277px"],
    ["--modal-slink-pane-left", "0px"],
    ["--modal-slink-pane-top", "0px"],
    ["--modal-slink-pane-width", "277px"],
    ["--modal-slink-list-left", "0px"],
    ["--modal-slink-list-height", "97px"],
    ["--modal-slink-button-top", "310px"],
    ["--modal-slink-remove-width", "var\\(--button-width-md\\)"],
    ["--modal-slink-action-width", "50px"],
    ["--modal-goto-dialog-width", "391px"],
    ["--modal-goto-content-height", "336px"],
    ["--modal-goto-dialog-height", "360px"],
    ["--modal-goto-list-left", "10px"],
    ["--modal-goto-list-label-top", "10px"],
    ["--modal-goto-list-top", "31px"],
    ["--modal-goto-list-height", "200px"],
    ["--modal-goto-ref-label-top", "237px"],
    ["--modal-goto-button-top", "302px"],
    ["--modal-goto-button-width", "68.5px"],
  ]) {
    assert.match(TOKENS, new RegExp(`${token}:\\s*${value};`), token);
  }
  assert.match(SHELL_CSS, /#sheet-series-dialog\s*\{\s*width:\s*min\(var\(--modal-series-dialog-width\)/);
  assert.match(SHELL_CSS, /#sheet-series-dialog \.dialog-wrap\s*\{\s*height:\s*min\(var\(--modal-series-dialog-height\)/);
  assert.match(SHELL_CSS, /#sheet-link-dialog\s*\{\s*width:\s*min\(var\(--modal-slink-dialog-width\)/);
  assert.match(SHELL_CSS, /#sheet-link-dialog \.dialog-wrap\s*\{\s*height:\s*min\(var\(--modal-slink-dialog-height\)/);
  assert.match(SHELL_CSS, /#sheet-goto-dialog\s*\{\s*width:\s*min\(var\(--modal-goto-dialog-width\)/);
  assert.match(SHELL_CSS, /#sheet-goto-dialog \.dialog-wrap\s*\{\s*height:\s*min\(var\(--modal-goto-dialog-height\)/);
  assert.ok(INDEX_HTML.includes('class="dialog-wrap sheet-series-wrap"'));
  assert.ok(INDEX_HTML.includes('class="dialog-wrap sheet-link-wrap"'));
  assert.ok(INDEX_HTML.includes('class="dialog-wrap sheet-goto-wrap"'));
});

test("연속 데이터 follows the reference title, 3-column labels, accelerators and 취소→확인 order", async () => {
  const h = await openSheet();
  await clickMenu(h, '.md-item[data-sheet-act="fill-series"]');
  const dlg = byId(h, "sheet-series-dialog");
  assert.equal(dlg.open, true);
  assert.equal(byId(h, "sheet-series-dialog-title").textContent, "연속 데이터");
  assert.deepEqual([...dlg.querySelectorAll(".sheet-series-heading, .sheet-series-step-row .dialog-label, .sheet-series-stop-row .dialog-label")].map((n) => n.textContent), [
    "방향", "유형", "날짜 단위", "단계 값(S):", "종료 값(O):",
  ]);
  assert.deepEqual([...dlg.querySelectorAll(".sheet-series-choice .dialog-checkbox")].map((n) => n.textContent.replace(/\s+/g, " ").trim()), [
    "행(R)", "열(C)", "선형(L)", "급수(G)", "날짜(D)", "자동 채우기(F)", "일(A)", "평일(W)", "월(M)", "년(Y)",
  ]);
  assert.equal(byId(h, "sheet-series-trend").closest("label").hidden, false, "PD-997 exposes the implemented 추세 checkbox");
  assert.equal(byId(h, "sheet-series-step").value, "1");
  assert.deepEqual([...dlg.querySelectorAll(".sheet-series-footer .dialog-btn")].map((n) => n.textContent), ["취소", "확인"]);
  h.userClick(dlg.querySelector(".sheet-series-cancel"));
  await flushAsyncTurns(2);
  assert.equal(dlg.open, false);
});

test("하이퍼링크 삽입 has the four reference tabs, labels, icons and 링크 제거·취소·확인 order", async () => {
  const h = await openSheet();
  await clickMenu(h, '.md-item[data-studio-menu-cmd="insert-link"]');
  const dlg = byId(h, "sheet-link-dialog");
  assert.equal(dlg.open, true);
  assert.equal(byId(h, "sheet-link-dialog-title").textContent, "하이퍼링크 삽입");
  assert.deepEqual([...dlg.querySelectorAll(".dialog-tab")].map((n) => n.textContent.trim()), ["기존 파일/웹 페이지(X)", "현재 문서(A)", "새 문서 만들기(N)", "전자 메일 주소(M)"]);
  assert.deepEqual([...dlg.querySelectorAll(".dialog-label")].map((n) => n.textContent.trim()), [
    "연결 대상:",
    "표시할 텍스트(T):", "찾는 위치(L):", "주소(E):",
    "표시할 텍스트(T):", "참조할 셀 입력(E):", "이 문서에서 위치 선택(C):",
    "표시할 텍스트(T):", "새 문서 이름(D):", "전체 경로:", "문서 편집:",
    "표시할 텍스트(T):", "전자 메일 주소(E):", "제목(U):", "최근에 사용한 전자 메일 주소(C):",
  ]);
  assert.equal(dlg.querySelectorAll(".doc-link-icon").length, 3);
  assert.deepEqual([...dlg.querySelectorAll(".doc-link-icon svg")].map((svg) => [svg.getAttribute("width"), svg.getAttribute("height"), svg.getAttribute("viewBox")]), [
    ["16", "16", "0 0 16 16"],
    ["16", "16", "0 0 16 16"],
    ["16", "16", "0 0 16 16"],
  ]);
  assert.equal(dlg.querySelectorAll(".doc-link-icon path").length > 0, true, "all three 16×16 icons are drawn as inline SVG");
  assert.equal(byId(h, "btn-sheet-link-file-search").disabled, false, "the existing-file picker opens the shell file dialog (PD-1080)");
  assert.deepEqual([...dlg.querySelectorAll(".sheet-link-footer .dialog-btn")].map((n) => n.textContent), ["링크 제거", "취소", "확인"]);
  assert.equal(byId(h, "btn-sheet-link-remove").hidden, true);
  assert.equal(byId(h, "btn-sheet-link-apply").textContent, "확인");

  byId(h, "sheet-link-tab-doc").click();
  assert.equal(byId(h, "sheet-link-pane-web").hidden, true);
  assert.equal(byId(h, "sheet-link-pane-doc").hidden, false);
  const list = byId(h, "sheet-link-list");
  assert.ok(list.children.length >= 1, "the location list is filled with workbook locations");
  assert.equal(list.querySelector("[data-kind]").dataset.kind, "sheet");
  assert.equal(list.querySelector("[data-kind]").getAttribute("aria-selected"), "true");
  h.userClick(dlg.querySelector(".sheet-link-cancel"));
  await flushAsyncTurns(2);
  assert.equal(dlg.open, false);
});

test("전자 메일 tab makes a mailto link, reopens on that tab and keeps the mail address without the scheme", async () => {
  const h = await openSheet();
  const cell = h.document.querySelector('#pane-sheet td[data-cell="A1"]');
  cell.dispatchEvent({ type: "mousedown", target: cell, button: 0, bubbles: true });
  cell.dispatchEvent({ type: "mouseup", target: cell, button: 0, bubbles: true });
  await flushAsyncTurns(4);
  await clickMenu(h, '.md-item[data-studio-menu-cmd="insert-link"]');
  byId(h, "sheet-link-tab-email").click();
  assert.equal(byId(h, "sheet-link-pane-email").hidden, false);
  byId(h, "sheet-link-email-label").value = "메일";
  byId(h, "sheet-link-email-address").value = "me@example.com";
  h.userClick(byId(h, "btn-sheet-link-apply"));
  await flushAsyncTurns(20);
  assert.equal(byId(h, "sheet-link-dialog").open, false);
  assert.equal(cell.dataset.link, "external");
  assert.equal(cell.getAttribute("title"), "mailto:me@example.com");
  assert.equal(cell.textContent, "메일");

  await clickMenu(h, '.md-item[data-studio-menu-cmd="insert-link"]');
  assert.equal(byId(h, "sheet-link-dialog-title").textContent, "하이퍼링크 편집");
  assert.equal(byId(h, "sheet-link-tab-email").getAttribute("aria-selected"), "true");
  assert.equal(byId(h, "sheet-link-email-address").value, "me@example.com");
  assert.equal(byId(h, "sheet-link-email-label").value, "메일");
  assert.equal(byId(h, "btn-sheet-link-remove").hidden, false);
  byId(h, "sheet-link-dialog").close();
});

test("이동 follows the reference title, labels, full-width field and 옵션(S)…·취소·확인 order", async () => {
  const h = await openSheet();
  await clickMenu(h, '.md-item[data-sheet-act="goto"]');
  const dlg = byId(h, "sheet-goto-dialog");
  assert.equal(dlg.open, true);
  assert.equal(byId(h, "sheet-goto-title").textContent, "이동");
  assert.deepEqual([...dlg.querySelectorAll(".dialog-label")].map((n) => n.textContent.trim()), ["이동:", "참조(R):"]);
  assert.deepEqual([...dlg.querySelectorAll(".sheet-goto-footer .dialog-btn")].map((n) => n.textContent.trim()), ["옵션(S)…", "취소", "확인"]);
  h.userClick(dlg.querySelector(".sheet-goto-cancel"));
  await flushAsyncTurns(2);
  assert.equal(dlg.open, false);
});

test("PD-949 dialogs have no unit labels or steppers; the reference windows have none", async () => {
  const h = await openSheet();
  await clickMenu(h, '.md-item[data-sheet-act="fill-series"]');
  const series = byId(h, "sheet-series-dialog");
  assert.equal(series.querySelectorAll(".dialog-unit, .eo-stepper, input[type=number]").length, 0);
  series.close();
  await clickMenu(h, '.md-item[data-studio-menu-cmd="insert-link"]');
  const link = byId(h, "sheet-link-dialog");
  assert.equal(link.querySelectorAll(".dialog-unit, .eo-stepper, input[type=number]").length, 0);
  link.close();
  await clickMenu(h, '.md-item[data-sheet-act="goto"]');
  const goto = byId(h, "sheet-goto-dialog");
  assert.equal(goto.querySelectorAll(".dialog-unit, .eo-stepper, input[type=number]").length, 0);
  goto.close();
});

test("PD-949 dialogs keep the modal-scope box alignment and do not override shared caret or stepper masks", async () => {
  const seriesInput = cssRule(".sheet-series-step-row .dialog-input");
  assert.match(seriesInput, /text-align:\s*left;/);
  assert.match(seriesInput, /font-variant-numeric:\s*tabular-nums;/);
  const seriesLabel = cssRule(".sheet-series-step-row .dialog-label");
  assert.match(seriesLabel, /width:\s*calc\(var\(--modal-series-step-input-left\) - var\(--modal-series-step-label-left\) - var\(--label-control-gap\)\);/);
  assert.match(seriesLabel, /text-align:\s*right;/);
  const stopLabel = cssRule(".sheet-series-stop-row .dialog-label");
  assert.match(stopLabel, /width:\s*calc\(var\(--modal-series-stop-input-left\) - var\(--modal-series-stop-label-left\) - var\(--label-control-gap\)\);/);
  assert.match(stopLabel, /text-align:\s*right;/);
  assert.match(cssRule("#sheet-link-dialog .dialog-text-input"), /text-align:\s*left;/);
  assert.match(cssRule("#sheet-goto-dialog .sheet-goto-ref"), /text-align:\s*left;/);

  const css = SHELL_CSS.replace(/\/\*[\s\S]*?\*\//g, "");
  const scoped = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => /#sheet-(series|link|goto)-dialog|\.sheet-(series|link|goto)-/.test(m[1]));
  assert.ok(scoped.length > 0, "the three PD-949 dialog rules exist");
  for (const [, selector, body] of scoped) {
    assert.doesNotMatch(body, /mask|clip-path|combo-caret|chevron|stepper|dialog-unit/, `screen-level caret/stepper override in ${selector.trim()}`);
  }

  const h = await openSheet();
  for (const [open, id, svgs, selectors, shownSelects] of [
    ['.md-item[data-sheet-act="fill-series"]', "sheet-series-dialog", 0, 0, 0],
    ['.md-item[data-studio-menu-cmd="insert-link"]', "sheet-link-dialog", 7, 1, 1],
    ['.md-item[data-sheet-act="goto"]', "sheet-goto-dialog", 0, 0, 0],
  ]) {
    await clickMenu(h, open);
    const dlg = byId(h, id);
    assert.equal(dlg.querySelectorAll(".custom-select").length, selectors, `${id}: only 찾는 위치(L) is a combo (PD-1080)`);
    assert.equal(dlg.querySelectorAll(".dialog-unit, .eo-stepper, input[type=number]").length, 0);
    assert.equal(dlg.querySelectorAll("svg").length, svgs);
    assert.equal(dlg.querySelectorAll("select:not([hidden])").length, shownSelects);
    dlg.close();
  }
  await clickMenu(h, '.md-item[data-studio-menu-cmd="insert-link"]');
  const link = byId(h, "sheet-link-dialog");
  assert.equal(link.querySelectorAll("select").length, 2);
  assert.equal(byId(h, "sheet-link-lookin").hidden, false, "찾는 위치 is the visible combo (PD-1080)");
  assert.equal(byId(h, "sheet-link-sheet").hidden, true, "the compatibility sheet select stays hidden");
  link.close();
});
