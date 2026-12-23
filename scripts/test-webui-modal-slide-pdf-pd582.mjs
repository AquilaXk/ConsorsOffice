import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, createWebUiDom, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { readText } from "./test-support/read-text.mjs";
import { commandItem, switchModule } from "./test-support/modules.mjs";
import { makeFixtureFile, pickFile } from "./test-support/fixture-files.mjs";

// 모달 전수 매칭 5배치(PD-582): PDF 분할·병합 두 창(480×270), 슬라이드 크기(380×322, 시작 번호), 표 삽입(236×146).

const UI = (name) => readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url)));
const TOKENS = UI("tokens.css");
const SHELL_CSS = UI("shell.css");
const INDEX_HTML = UI("index.html");

const byId = (h, id) => h.document.getElementById(id);
const fire = (el, type = "change") => el.dispatchEvent(new Event(type, { bubbles: true }));
const slideHarness = async (win) => {
  const h = await createWorkspaceHarness({ search: `?module=SLIDE&win=${win}` });
  await flushAsyncTurns(10);
  switchModule(h.document, "SLIDE");
  await flushAsyncTurns(6);
  return h;
};
const pdfHarness = async (win) => {
  const { sandbox } = await createWebUiDom();
  const cat = sandbox.__CONSORSOFFICE_RIBBON_CATALOG__;
  const offline = sandbox.__CONSORSOFFICE_CREATE_OFFLINE_RPC__({
    getActiveModule: () => "PDF",
    ribbonCategoryTools: cat.RIBBON_CATEGORY_TOOLS,
    ribbonStyleLabels: cat.RIBBON_STYLE_LABELS,
    contextualToolBadges: cat.CONTEXTUAL_TOOL_BADGES,
    moduleSpecs: cat.MODULE_SPECS,
    localRibbonState: cat.createDefaultRibbonState(),
  });
  const state = () => ({ pages: 3, sources: 1, turn: 0, stamp: null, watermark: null });
  const commands = {
    ipc_dispatch: async (args) => JSON.stringify(await offline[args.command](args.payload)),
    report_menu_state: () => null,
    take_pending_open: () => null,
    report_window_state: () => null,
    save_document_file: () => ({ status: "saved", name: "텍스트.pdf", bytes: 10 }),
    pdf_edit_open: () => state(),
    pdf_edit_apply: () => state(),
    pdf_edit_split_merge: () => ({ action: "merged", count: 2, pages: 7, ...state() }),
    pdf_edit_save: () => ({ status: "saved", name: "계약서-편집.pdf", bytes: 4096, pages: 3 }),
  };
  const h = await createWorkspaceHarness({ search: `?module=PDF&win=${win}`, shellCommands: commands });
  await pickFile(h.document, makeFixtureFile("계약서.pdf", { title: "계약서", blocks: [{ type: "paragraph", runs: [{ text: "제1조 목적" }] }] }));
  await flushAsyncTurns(6);
  return h;
};

test("PD-582 dialogs keep the reference window sizes in tokens and shell rules", () => {
  for (const [token, value] of [
    ["--modal-pdf-dialog-width", "480px"],
    ["--modal-pdf-dialog-height", "270px"],
    ["--modal-size-dialog-width", "380px"],
    ["--modal-size-dialog-height", "322px"],
    ["--modal-table-dialog-width", "236px"],
    ["--modal-table-dialog-height", "146px"],
  ]) {
    assert.match(TOKENS, new RegExp(`${token}:\\s*${value};`), token);
  }
  assert.match(SHELL_CSS, /#pdf-splitmerge-dialog\s*\{\s*width:\s*min\(var\(--modal-pdf-dialog-width\)/);
  assert.match(SHELL_CSS, /#slide-size-dialog\s*\{\s*width:\s*min\(var\(--modal-size-dialog-width\)/);
  assert.match(SHELL_CSS, /#slide-table-dialog\s*\{\s*width:\s*min\(var\(--modal-table-dialog-width\)/);
});

test("PDF split and merge carry the two reference panes, titles, labels and actions", async () => {
  const h = await pdfHarness("w-pd582-pdf");
  h.userClick(commandItem(h.document, "pdf-mod-splitmerge"));
  await flushAsyncTurns(10);
  const dlg = byId(h, "pdf-splitmerge-dialog");
  assert.equal(dlg.open, true);
  assert.equal(byId(h, "pdf-splitmerge-title").textContent, "PDF 병합");
  assert.deepEqual(Array.from(dlg.querySelectorAll(".dialog-tab"), (el) => el.textContent.trim()), ["PDF 병합", "PDF 나누기"]);
  const merge = byId(h, "pdf-sm-pane-merge");
  const split = byId(h, "pdf-sm-pane-split");
  assert.equal(merge.hidden, false);
  assert.equal(split.hidden, true);
  assert.deepEqual(Array.from(merge.querySelectorAll(".dialog-label"), (el) => el.textContent.trim()), ["병합 파일:", "저장 파일명:", "저장 위치:", "삽입 위치"]);
  assert.deepEqual(Array.from(dlg.querySelectorAll(".dialog-footer .dialog-btn"), (el) => el.textContent.trim()), ["취소", "실행"]);
  assert.deepEqual(Array.from(dlg.querySelectorAll('input[name="pdf-merge-insert"]'), (el) => el.closest("label").textContent.trim()), ["처음", "마지막"]);
  assert.equal(byId(h, "pdf-merge-first").disabled, true);
  assert.equal(byId(h, "pdf-merge-last").hasAttribute("checked"), true);
  assert.equal(byId(h, "pdf-merge-files").value, "계약서.pdf");
  assert.equal(byId(h, "pdf-merge-savename").value, "계약서_병합.pdf");

  h.userClick(dlg.querySelector('[data-pdf-sm-tab="split"]'));
  assert.equal(byId(h, "pdf-splitmerge-title").textContent, "PDF 나누기");
  assert.equal(merge.hidden, true);
  assert.equal(split.hidden, false);
  assert.equal(byId(h, "pdf-splitmerge-mode").value, "range");
  assert.deepEqual(Array.from(split.querySelectorAll(".dialog-label"), (el) => el.textContent.trim()), ["파일명", "저장 위치"]);
  assert.equal(split.querySelector(".dialog-section-title").textContent.trim(), "PDF 나누기 옵션");
  assert.deepEqual(
    Array.from(split.querySelectorAll('input[name="pdf-split-kind"]'), (el) => el.closest("label").textContent.trim()),
    ["원본 PDF에서 나누기 할 페이지 번호나 범위를 입력하세요", "원본 PDF에서 삭제할 페이지 번호나 범위를 입력하세요"],
  );
  assert.equal(byId(h, "pdf-split-delete-radio").disabled, true);
  assert.equal(byId(h, "pdf-splitmerge-range").getAttribute("placeholder"), "예) 1, 3, 5-7");
  assert.equal(byId(h, "pdf-split-filename").value, "계약서.pdf");

  byId(h, "pdf-split-individual").checked = true;
  fire(byId(h, "pdf-split-individual"));
  assert.equal(byId(h, "pdf-splitmerge-mode").value, "each");
  assert.equal(byId(h, "pdf-splitmerge-range").disabled, true);
  byId(h, "pdf-split-individual").checked = false;
  fire(byId(h, "pdf-split-individual"));
  assert.equal(byId(h, "pdf-splitmerge-mode").value, "range");
  assert.equal(byId(h, "pdf-splitmerge-range").disabled, false);
  assert.equal(byId(h, "btn-pdf-splitmerge-run").textContent.trim(), "실행");
  dlg.close();
});

test("슬라이드 크기 has the reference labels, start number and orientation radios and stores the start", async () => {
  const h = await slideHarness("w-pd582-size");
  assert.equal(h.host.__CONSORSOFFICE_SLIDE_RUN_ACT__("slide-size"), true);
  const dlg = byId(h, "slide-size-dialog");
  assert.equal(dlg.open, true);
  assert.deepEqual(Array.from(dlg.querySelectorAll(".dialog-label"), (el) => el.textContent.trim()), ["크기:", "너비:", "높이:", "시작 번호:", "방향:"]);
  assert.deepEqual(Array.from(dlg.querySelectorAll(".dialog-footer .dialog-btn"), (el) => el.textContent.trim()), ["취소", "확인"]);
  assert.deepEqual(
    Array.from(dlg.querySelectorAll('input[name="slide-size-orientation"]'), (el) => el.closest("label").textContent.trim()),
    ["가로", "세로"],
  );
  assert.equal(dlg.querySelector(".slide-size-heading").textContent.trim(), "슬라이드");
  assert.equal(byId(h, "slide-size-start").value, "1");

  byId(h, "slide-size-start").value = "5";
  h.userClick(byId(h, "btn-slide-size-ok"));
  await flushAsyncTurns(4);
  assert.equal(dlg.open, false);
  assert.equal(h.host.__CONSORSOFFICE_SLIDE_CANVAS__.currentSlide().numberStart, 5);

  h.host.__CONSORSOFFICE_SLIDE_RUN_ACT__("slide-size");
  assert.equal(byId(h, "slide-size-start").value, "5");
  byId(h, "slide-size-start").value = "0";
  h.userClick(byId(h, "btn-slide-size-ok"));
  assert.equal(dlg.open, true);
  assert.match(byId(h, "slide-size-status").textContent, /1~9999/);
  byId(h, "slide-size-start").value = "1";
  h.userClick(byId(h, "btn-slide-size-ok"));
  assert.equal(dlg.open, false);
  assert.equal(h.host.__CONSORSOFFICE_SLIDE_CANVAS__.currentSlide().numberStart, 1);
});

test("표 삽입 shows the reference two field rows and keeps the compatibility fields hidden", async () => {
  const h = await slideHarness("w-pd582-table");
  h.host.__CONSORSOFFICE_SLIDE_CANVAS__.dialogs.openTableDialog();
  const dlg = byId(h, "slide-table-dialog");
  assert.equal(dlg.open, true);
  assert.deepEqual(Array.from(dlg.querySelectorAll(".slide-table-row .dialog-label"), (el) => el.textContent.trim()), ["열 개수:", "행 개수:"]);
  assert.deepEqual(Array.from(dlg.querySelectorAll(".dialog-footer .dialog-btn")).filter((el) => !el.hidden).map((el) => el.textContent.trim()), ["취소", "확인"]);
  assert.equal(byId(h, "slide-table-cols").value, "3");
  assert.equal(byId(h, "slide-table-rows").value, "3");
  assert.equal(dlg.querySelector(".slide-table-extra").hidden, true);
  byId(h, "slide-table-cols").value = "4";
  byId(h, "slide-table-rows").value = "2";
  h.userClick(byId(h, "btn-slide-table-ok"));
  await flushAsyncTurns(4);
  const table = h.host.__CONSORSOFFICE_SLIDE_CANVAS__.getElements().find((el) => el.kind === "table");
  assert.equal(table.rows.length, 2);
  assert.equal(table.rows[0].length, 4);
  assert.equal(INDEX_HTML.includes('id="slide-table-dialog"'), true);
});
