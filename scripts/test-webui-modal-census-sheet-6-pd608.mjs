import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createWebUiDom, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { readText } from "./test-support/read-text.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { openDemoWorkbook } from "./test-support/demo-fixtures.mjs";

// 모달 전수 매칭 배치 21(PD-608): SHEET 연속 데이터(423×237), 하이퍼링크 삽입(415×350), 이동(391×336).

const UI = (name) => readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url)));
const TOKENS = UI("tokens.css");
const SHELL_CSS = UI("shell.css");
const INDEX_HTML = UI("index.html");

const byId = (h, id) => h.document.getElementById(id);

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

test("PD-608 dialogs keep the measured reference content sizes in tokens and shell rules", () => {
  for (const [token, value] of [
    ["--modal-series-dialog-width", "423px"],
    ["--modal-series-dialog-height", "237px"],
    ["--modal-series-button-width", "100px"],
    ["--modal-series-field-width", "80px"],
    ["--modal-slink-dialog-width", "415px"],
    ["--modal-slink-dialog-height", "350px"],
    ["--modal-slink-list-height", "108px"],
    ["--modal-slink-remove-width", "73px"],
    ["--modal-slink-action-width", "50px"],
    ["--modal-goto-dialog-width", "391px"],
    ["--modal-goto-dialog-height", "336px"],
    ["--modal-goto-list-height", "200px"],
    ["--modal-goto-button-width", "68.5px"],
  ]) {
    assert.match(TOKENS, new RegExp(`${token}:\\s*${value};`), token);
  }
  assert.match(SHELL_CSS, /#sheet-series-dialog\s*\{\s*width:\s*min\(var\(--modal-series-dialog-width\)/);
  assert.match(SHELL_CSS, /#sheet-series-dialog \.sheet-series-wrap\s*\{\s*height:\s*min\(var\(--modal-series-dialog-height\)/);
  assert.match(SHELL_CSS, /#sheet-link-dialog\s*\{\s*width:\s*min\(var\(--modal-slink-dialog-width\)/);
  assert.match(SHELL_CSS, /#sheet-link-dialog \.sheet-link-wrap\s*\{\s*height:\s*min\(var\(--modal-slink-dialog-height\)/);
  assert.match(SHELL_CSS, /#sheet-goto-dialog\s*\{\s*width:\s*min\(var\(--modal-goto-dialog-width\)/);
  assert.match(SHELL_CSS, /#sheet-goto-dialog \.sheet-goto-wrap\s*\{\s*height:\s*min\(var\(--modal-goto-dialog-height\)/);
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
    "방향:", "유형:", "날짜:", "단계 값(S):", "종료 값(O):",
  ]);
  assert.deepEqual([...dlg.querySelectorAll(".sheet-series-choice .dialog-checkbox")].map((n) => n.textContent.replace(/\s+/g, " ").trim()), [
    "행(R)", "열(C)", "선형(L)", "급수(G)", "날짜(D)", "자동 채우기(F)", "일(A)", "평일(W)", "월(M)", "년(Y)",
  ]);
  assert.equal(byId(h, "sheet-series-trend").closest("label").hidden, true, "the reference window has no 추세 control; the compatibility input is hidden");
  assert.equal(byId(h, "sheet-series-step").value, "1");
  assert.deepEqual([...dlg.querySelectorAll(".sheet-series-footer .dialog-btn")].map((n) => n.textContent), ["취소", "확인"]);
  h.userClick(dlg.querySelector(".sheet-series-cancel"));
  await flushAsyncTurns(2);
  assert.equal(dlg.open, false);
});

test("하이퍼링크 삽입 has the three reference tabs, labels, icons and 링크 제거·취소·확인 order", async () => {
  const h = await openSheet();
  await clickMenu(h, '.md-item[data-studio-menu-cmd="insert-link"]');
  const dlg = byId(h, "sheet-link-dialog");
  assert.equal(dlg.open, true);
  assert.equal(byId(h, "sheet-link-dialog-title").textContent, "하이퍼링크 삽입");
  assert.deepEqual([...dlg.querySelectorAll(".dialog-tab")].map((n) => n.textContent.trim()), ["기존 파일/웹 페이지", "현재 문서", "전자 메일"]);
  assert.deepEqual([...dlg.querySelectorAll(".dialog-label")].map((n) => n.textContent.trim()), [
    "표시할 텍스트(T)", "웹 주소 및 파일 위치(E)",
    "표시할 텍스트(T)", "참조할 셀 입력(E)", "이 문서에서 위치 선택(C)",
    "표시할 텍스트(T)", "전자 메일 주소:",
  ]);
  assert.equal(dlg.querySelectorAll(".doc-link-icon").length, 2);
  assert.equal(byId(h, "btn-sheet-link-file-search").disabled, true, "local file targets stay refused");
  assert.deepEqual([...dlg.querySelectorAll(".sheet-link-footer .dialog-btn")].map((n) => n.textContent), ["링크 제거", "취소", "확인"]);
  assert.equal(byId(h, "btn-sheet-link-remove").hidden, true);
  assert.equal(byId(h, "btn-sheet-link-apply").textContent, "확인");

  byId(h, "sheet-link-tab-doc").click();
  assert.equal(byId(h, "sheet-link-pane-web").hidden, true);
  assert.equal(byId(h, "sheet-link-pane-doc").hidden, false);
  const list = byId(h, "sheet-link-list");
  assert.ok(list.children.length >= 1, "the location list is filled with workbook locations");
  assert.equal(list.firstElementChild.dataset.kind, "sheet");
  assert.equal(list.firstElementChild.getAttribute("aria-selected"), "true");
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

test("이동 follows the reference title, labels, full-width field and 옵션…·취소·확인 order", async () => {
  const h = await openSheet();
  await clickMenu(h, '.md-item[data-sheet-act="goto"]');
  const dlg = byId(h, "sheet-goto-dialog");
  assert.equal(dlg.open, true);
  assert.equal(byId(h, "sheet-goto-title").textContent, "이동");
  assert.deepEqual([...dlg.querySelectorAll(".dialog-label")].map((n) => n.textContent.trim()), ["이동:", "참조:"]);
  assert.deepEqual([...dlg.querySelectorAll(".sheet-goto-footer .dialog-btn")].map((n) => n.textContent.trim()), ["옵션…", "취소", "확인"]);
  h.userClick(dlg.querySelector(".sheet-goto-cancel"));
  await flushAsyncTurns(2);
  assert.equal(dlg.open, false);
});
