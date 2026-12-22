import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";

// The view menu, status bar and print preview branch their zoom-fit terms by product: HWP keeps
// 쪽 맞춤/폭 맞춤, SLIDE uses 창 크기에 맞춤/슬라이드 너비에 맞춤, DOC/SHEET/PDF use 페이지 terms,
// and Pages uses 페이지 맞추기/페이지 너비에 맞추기.

const $ = (doc, id) => doc.getElementById(id);
const shown = (el) => Boolean(el && !el.hidden && !el.closest("[hidden]"));

function viewLabel(doc, cmd) {
  const item = [...doc.querySelectorAll(`#menu-bar .md-item[data-studio-menu-cmd="${cmd}"]`)].find(shown);
  assert.ok(item, `visible view menu item ${cmd}`);
  return item.querySelector(".md-label")?.textContent?.trim();
}

function statusLabel(doc, id) {
  const el = $(doc, id);
  assert.ok(el, id);
  return { title: el.getAttribute("title"), aria: el.getAttribute("aria-label") };
}

function previewTerms(doc) {
  const preview = doc.defaultView.__CONSORSOFFICE_PRINT_PREVIEW__;
  assert.ok(preview?.syncModuleTerms, "print preview API");
  preview.syncModuleTerms();
  return {
    single: $(doc, "btn-pp-single")?.textContent,
    spread: $(doc, "btn-pp-spread")?.textContent,
    fitPage: $(doc, "btn-pp-fit-page")?.textContent,
    fitWidth: $(doc, "btn-pp-fit-width")?.textContent,
    prev: $(doc, "btn-pp-prev")?.getAttribute("aria-label"),
    next: $(doc, "btn-pp-next")?.getAttribute("aria-label"),
    status: $(doc, "pp-page-status")?.textContent,
  };
}

const OFFICE_PAGE = {
  viewPage: "한 페이지",
  viewWidth: "페이지 너비",
  statusPage: "한 페이지",
  statusWidth: "페이지 너비",
  previewPage: "페이지 맞춤",
  previewWidth: "페이지 너비",
  previewSingle: "한 페이지",
  previewSpread: "두 페이지",
  unit: "페이지",
};

const EXPECTED = {
  DOC: OFFICE_PAGE,
  SHEET: OFFICE_PAGE,
  PDF: OFFICE_PAGE,
  SLIDE: {
    viewPage: "창 크기에 맞춤",
    viewWidth: "슬라이드 너비에 맞춤",
    statusPage: "창 크기에 맞춤",
    statusWidth: "슬라이드 너비에 맞춤",
    previewPage: "창 크기에 맞춤",
    previewWidth: "슬라이드 너비에 맞춤",
    previewSingle: "한 페이지",
    previewSpread: "두 페이지",
    unit: "페이지",
  },
  HWP: {
    viewPage: "쪽 맞춤",
    viewWidth: "폭 맞춤",
    statusPage: "쪽 맞춤",
    statusWidth: "폭 맞춤",
    previewPage: "쪽 맞춤",
    previewWidth: "폭 맞춤",
    previewSingle: "한 쪽",
    previewSpread: "두 쪽",
    unit: "쪽",
  },
  PAGES: {
    viewPage: "페이지 맞추기",
    viewWidth: "페이지 너비에 맞추기",
    statusPage: "페이지 맞추기",
    statusWidth: "페이지 너비에 맞추기",
    previewPage: "페이지 맞추기",
    previewWidth: "페이지 너비에 맞추기",
    previewSingle: "한 페이지",
    previewSpread: "두 페이지",
    unit: "페이지",
  },
};

test("view menu, status bar and print preview branch zoom-fit terms by product official names", async () => {
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-print-terms" });
  await flushAsyncTurns(10);
  const { document } = h;

  for (const mod of ["DOC", "SHEET", "SLIDE", "PDF", "HWP"]) {
    if (mod !== "DOC") {
      switchModule(document, mod);
      await flushAsyncTurns(8);
    }
    const want = EXPECTED[mod];
    assert.equal(viewLabel(document, "zoom-fit-page"), want.viewPage, `${mod} view fit page`);
    assert.equal(viewLabel(document, "zoom-fit-width"), want.viewWidth, `${mod} view fit width`);
    assert.deepEqual(statusLabel(document, "btn-zoom-fit-page"), { title: want.statusPage, aria: want.statusPage }, `${mod} status fit page`);
    assert.deepEqual(statusLabel(document, "btn-zoom-fit-width"), { title: want.statusWidth, aria: want.statusWidth }, `${mod} status fit width`);
    const preview = previewTerms(document);
    assert.equal(preview.single, want.previewSingle, `${mod} preview single`);
    assert.equal(preview.spread, want.previewSpread, `${mod} preview spread`);
    assert.equal(preview.fitPage, want.previewPage, `${mod} preview fit page`);
    assert.equal(preview.fitWidth, want.previewWidth, `${mod} preview fit width`);
    assert.equal(preview.prev, `이전 ${want.unit}`, `${mod} preview prev`);
    assert.equal(preview.next, `다음 ${want.unit}`, `${mod} preview next`);
    assert.equal(preview.status, `1 / 1 ${want.unit}`, `${mod} preview status`);
  }

  const pages = await createWorkspaceHarness({ search: "?module=DOC&win=w-print-terms-pages" });
  await flushAsyncTurns(10);
  pages.document.getElementById("doc-editor").dataset.eoDocFlavor = "pages";
  pages.document.defaultView.__CONSORSOFFICE_ACTIVATE_MODULE__("DOC");
  await flushAsyncTurns(10);
  const pagesWant = EXPECTED.PAGES;
  assert.equal(viewLabel(pages.document, "zoom-fit-page"), pagesWant.viewPage, "PAGES view fit page");
  assert.equal(viewLabel(pages.document, "zoom-fit-width"), pagesWant.viewWidth, "PAGES view fit width");
  assert.deepEqual(statusLabel(pages.document, "btn-zoom-fit-page"), { title: pagesWant.statusPage, aria: pagesWant.statusPage }, "PAGES status fit page");
  assert.deepEqual(statusLabel(pages.document, "btn-zoom-fit-width"), { title: pagesWant.statusWidth, aria: pagesWant.statusWidth }, "PAGES status fit width");
  const pagesPreview = previewTerms(pages.document);
  assert.equal(pagesPreview.single, pagesWant.previewSingle, "PAGES preview single");
  assert.equal(pagesPreview.spread, pagesWant.previewSpread, "PAGES preview spread");
  assert.equal(pagesPreview.fitPage, pagesWant.previewPage, "PAGES preview fit page");
  assert.equal(pagesPreview.fitWidth, pagesWant.previewWidth, "PAGES preview fit width");
  assert.equal(pagesPreview.status, `1 / 1 ${pagesWant.unit}`, "PAGES preview status");
});
