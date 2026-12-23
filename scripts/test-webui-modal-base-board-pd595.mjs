import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { readText } from "./test-support/read-text.mjs";

// 모달 전수 매칭 배치 10(PD-595): BASE 데이터 가져오기·BOARD 차트 데이터 편집·공통 내보내기 창을
// 참조 앱의 대응 창 치수·구조·문구에 맞춘다.

const tokens = readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/tokens.css", import.meta.url)));
const baseCss = readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/base.css", import.meta.url)));
const boardCss = readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/board.css", import.meta.url)));
const shellCss = readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/shell.css", import.meta.url)));
const html = readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/index.html", import.meta.url)));

const byId = (h, id) => h.document.getElementById(id);
const click = (h, id) => h.userClick(byId(h, id));

test("PD-595 dialogs keep the reference window sizes in tokens and stylesheet rules", () => {
  for (const [token, value] of [
    ["--modal-import-dialog-width", "450px"],
    ["--modal-import-dialog-height", "287px"],
    ["--modal-import-field-width", "303px"],
    ["--modal-import-button-width", "64px"],
    ["--modal-chart-dialog-width", "651px"],
    ["--modal-chart-dialog-height", "518px"],
    ["--modal-chart-pane-width", "611px"],
    ["--modal-chart-top-height", "31px"],
    ["--modal-chart-data-height", "399px"],
    ["--modal-chart-footer-height", "62px"],
    ["--modal-chart-button-width", "50px"],
    ["--modal-export-dialog-width", "700px"],
    ["--modal-export-dialog-height", "452px"],
    ["--modal-export-side-width", "220px"],
    ["--modal-export-main-width", "450px"],
    ["--modal-export-browser-height", "300px"],
    ["--modal-export-field-width", "617px"],
    ["--modal-export-button-width", "70px"],
  ]) {
    assert.match(tokens, new RegExp(`${token}:\\s*${value};`), token);
  }
  assert.match(baseCss, /#base-import-dialog\s*\{\s*width:\s*min\(var\(--modal-import-dialog-width\)/);
  assert.match(boardCss, /#board-chart-dialog\s*\{\s*width:\s*min\(var\(--modal-chart-dialog-width\)/);
  assert.match(shellCss, /#export-dialog\s*\{\s*width:\s*min\(var\(--modal-export-dialog-width\)/);
  assert.match(html, /class="dialog-wrap export-wrap"/);
  assert.match(html, /id="export-category-list"/);
});

test("BASE 데이터 가져오기 opens as the reference 450×287 dialog and keeps the import fields", async () => {
  const { document, host, userClick } = await createWorkspaceHarness({ search: "?module=BASE&win=w-pd595-import" });
  await flushAsyncTurns(12);
  switchModule(document, "BASE");
  await flushAsyncTurns(8);
  userClick(document.getElementById("btn-base-import"));
  await flushAsyncTurns(8);
  const dlg = document.getElementById("base-import-dialog");
  assert.ok(dlg?.open);
  assert.equal(dlg.querySelector("#base-import-dialog-title")?.textContent, "데이터 가져오기");
  assert.ok(dlg.querySelector(".base-import-header")?.classList.contains("dialog-checkbox"));
  assert.equal(dlg.querySelector("#base-import-file")?.type, "file");
  assert.equal(dlg.querySelector("#base-import-table-name")?.tagName, "INPUT");
  assert.deepEqual(Array.from(dlg.querySelectorAll(".dialog-footer .dialog-btn"), (el) => el.textContent.trim()), ["취소", "가져오기"]);
  assert.ok(host.__CONSORSOFFICE_BASE_IMPORT__?.open);
  dlg.close();
});

test("BOARD 데이터 편집 uses the 651×518 grid window, edits cells and mirrors the compatibility inputs", async () => {
  const { document, host } = await createWorkspaceHarness({ search: "?module=BOARD&win=w-pd595-chart" });
  await flushAsyncTurns(12);
  switchModule(document, "BOARD");
  await flushAsyncTurns(8);
  const board = host.__CONSORSOFFICE_BASE_BOARD_HOST__.getBoardStudio();
  const node = board.addNode({ kind: "chart", chartType: "bar", x: 40, y: 40, w: 280, h: 160, title: "실적" });
  board.openChartDialog(node);
  await flushAsyncTurns(4);
  const dlg = document.getElementById("board-chart-dialog");
  assert.equal(dlg.open, true);
  assert.equal(dlg.querySelector("#board-chart-dialog-title")?.textContent, "데이터 편집");
  assert.equal(dlg.querySelector("#board-chart-type")?.value, "bar");
  assert.equal(dlg.querySelector("#board-chart-title")?.value, "실적");
  assert.equal(dlg.querySelector("#board-chart-title")?.getAttribute("aria-label"), "제목");
  assert.ok(dlg.querySelector("#board-chart-data")?.getAttribute("role") === "grid");
  assert.equal(dlg.querySelectorAll("#board-chart-data .board-chart-data-headcell").length, 1);
  assert.equal(dlg.querySelectorAll("#board-chart-data .board-chart-data-row").length, 3);
  assert.deepEqual(Array.from(dlg.querySelectorAll(".dialog-footer .dialog-btn"), (el) => el.textContent.trim()), ["취소", "확인"]);

  const firstValue = dlg.querySelector('.board-chart-data-value[data-series="0"]');
  firstValue.value = "77";
  firstValue.dispatchEvent(new Event("input", { bubbles: true }));
  assert.match(dlg.querySelector("#board-chart-series")?.value || "", /^실적: 77, /);
  const firstName = dlg.querySelector(".board-chart-data-name");
  firstName.value = "1월";
  firstName.dispatchEvent(new Event("input", { bubbles: true }));
  assert.match(dlg.querySelector("#board-chart-categories")?.value || "", /^1월, /);

  clickNode(document, "#btn-board-chart-add-cat");
  assert.equal(dlg.querySelectorAll("#board-chart-data .board-chart-data-row").length, 4);
  clickNode(document, "#btn-board-chart-add-series");
  assert.equal(dlg.querySelectorAll("#board-chart-data .board-chart-data-headcell").length, 2);
  assert.match(dlg.querySelector("#board-chart-series")?.value || "", /계열 2: 0, 0, 0, 0/);

  document.getElementById("btn-board-chart-ok").click();
  await flushAsyncTurns(4);
  assert.equal(dlg.open, false);
  const saved = board.getState().nodes.find((n) => n.id === node.id);
  assert.equal(saved.chartType, "bar");
  assert.deepEqual(saved.categories.slice(0, 2), ["1월", "2분기"]);
  assert.equal(saved.series[0].values[0], 77);
  assert.equal(saved.series.length, 2);
  assert.equal(saved.series[1].name, "계열 2");
});

test("export dialog carries the reference browser, document name/format rows and footer buttons", async () => {
  const { document, host, userClick } = await createWorkspaceHarness({ search: "?module=DOC&win=w-pd595-export" });
  await flushAsyncTurns(12);
  assert.equal(host.__CONSORSOFFICE_NATIVE_MENU__("file:exp-dlg"), true);
  await flushAsyncTurns(8);
  const dlg = document.getElementById("export-dialog");
  assert.equal(dlg.open, true);
  assert.equal(dlg.querySelector(".export-row-name .dialog-label")?.textContent, "문서 이름:");
  assert.equal(dlg.querySelector(".export-row-format .dialog-label")?.textContent, "문서 형식:");
  assert.deepEqual(Array.from(dlg.querySelectorAll(".export-footer .dialog-btn"), (el) => el.textContent.trim()), ["취소", "내보내기"]);
  assert.equal(dlg.querySelectorAll("#export-category-list .export-cat").length, 3);
  assert.equal(dlg.querySelectorAll("#export-format-list .export-pick").length, 7);
  const odt = dlg.querySelector('#export-format-list .export-pick[data-ext="odt"]');
  assert.ok(odt);
  odt.dispatchEvent(new Event("click", { bubbles: true }));
  assert.equal(dlg.querySelector("#export-format-select")?.value, "odt");
  assert.equal(dlg.querySelector('#export-format-list .export-pick[data-ext="odt"]')?.getAttribute("aria-selected"), "true");

  const pdfCat = Array.from(dlg.querySelectorAll("#export-category-list .export-cat")).find((el) => el.textContent === "PDF");
  pdfCat.dispatchEvent(new Event("click", { bubbles: true }));
  assert.deepEqual(Array.from(dlg.querySelectorAll("#export-format-list .export-pick"), (el) => el.dataset.ext), ["pdf"]);
  dlg.querySelector("#export-format-select").value = "odt";
  dlg.querySelector("#export-format-select").dispatchEvent(new Event("change", { bubbles: true }));
  assert.equal(dlg.querySelector('#export-format-select')?.value, "odt");
  const allCat = Array.from(dlg.querySelectorAll("#export-category-list .export-cat")).find((el) => el.dataset.kind === "all");
  allCat.dispatchEvent(new Event("click", { bubbles: true }));
  assert.equal(dlg.querySelectorAll("#export-format-list .export-pick").length, 7);
  dlg.close();
});

function clickNode(document, selector) {
  const el = document.querySelector(selector);
  assert.ok(el, selector);
  el.dispatchEvent(new Event("click", { bubbles: true }));
}
