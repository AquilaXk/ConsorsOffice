import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createRunHarness, p } from "./test-support/doc-run-harness.mjs";

// PD-553: 패리티 잔여 2차 — 디자인 탭 문서 서식 갤러리, 수식 함수 라이브러리 메뉴.

const byId = (h, id) => h.document.getElementById(id);

test("DOC 디자인 탭 has the inline 문서 서식 gallery of 12 presets and applies one", async () => {
  const h = await createRunHarness([p("본문")]);
  const tab = h.document.querySelector('.eo-ribbon-tab[data-ribbon-tab="design"]');
  assert.ok(tab, "디자인 탭 exists");
  assert.equal(tab.textContent.trim(), "디자인");
  h.userClick(tab);
  await flushAsyncTurns(8);
  const tiles = [...h.document.querySelectorAll("#eo-ribbon-tab-body .eo-doc-theme-tile")];
  assert.equal(tiles.length, 12);
  assert.deepEqual(tiles.map((t) => t.dataset.docTheme), [
    "office", "consorsoffice", "facet", "ion", "organic", "retrospect", "slice", "grayscale", "classic", "blue", "green", "orange",
  ]);
  assert.ok(tiles[0].querySelector(".eo-doc-theme-swatches"), "each tile shows color chips");
  assert.equal(tiles[0].querySelector(".eo-ribbon-gallery-caption").textContent, "Office");
  // The page background group is in the same design tab; the page color command opens its dialog.
  const labels = [...h.document.querySelectorAll("#eo-ribbon-tab-body .eo-ribbon-btn")].map((b) => b.getAttribute("aria-label"));
  assert.deepEqual(labels, ["워터마크", "페이지 색", "페이지 테두리"]);
  h.userClick(tiles.find((t) => t.dataset.docTheme === "facet"));
  await flushAsyncTurns(10);
  const meta = h.host.__CONSORSOFFICE_SAVE_DOC_META__.readWordMeta(h.editor.dataset.eoWordMeta);
  assert.equal(meta.docTheme.name, "패싯");
  assert.equal(tiles.find((t) => t.dataset.docTheme === "facet").getAttribute("aria-pressed"), "true");
  h.userClick(h.document.querySelector('.eo-ribbon-tab[data-ribbon-tab="layout"]'));
  await flushAsyncTurns(4);
  h.userClick(h.document.querySelector('.eo-ribbon-tab[data-ribbon-tab="design"]'));
  await flushAsyncTurns(4);
  assert.equal(h.document.querySelector('.eo-doc-theme-tile[data-doc-theme="facet"]').getAttribute("aria-pressed"), "true", "the gallery marks the stored theme");
  // Another preset: the 문서 서식… button opens the existing dialog.
  h.userClick(h.document.querySelector(".eo-ribbon-doc-design-more"));
  await flushAsyncTurns(8);
  assert.equal(byId(h, "doc-design-dialog").open, true);
  byId(h, "doc-design-dialog").querySelector("[data-dialog-close]").click();
  await flushAsyncTurns(4);
});

test("SHEET 수식 ▸ 함수 라이브러리 lists the eight official categories and inserts a function into the formula bar", async () => {
  const stored = new Map();
  const localStorage = { getItem: (k) => (stored.has(k) ? stored.get(k) : null), setItem: (k, v) => stored.set(k, String(v)), removeItem: (k) => stored.delete(k) };
  const h = await createWorkspaceHarness({ search: "?module=SHEET&win=w-fn-library-pd553", localStorage });
  await flushAsyncTurns(10);
  const sub = byId(h, "sheet-fn-library-sub");
  assert.ok(sub, "함수 라이브러리 submenu exists");
  assert.equal(sub.querySelector(":scope > .md-label").textContent, "함수 라이브러리");
  const root = byId(h, "sheet-fn-library-menu");
  assert.deepEqual([...root.children].map((el) => el.querySelector(":scope > .md-label").textContent), [
    "최근 사용 항목", "재무", "논리", "텍스트", "날짜 및 시간", "찾기/참조 영역", "수학/삼각", "기타 함수",
  ]);
  const names = (category) => [...root.children].find((el) => el.querySelector(":scope > .md-label").textContent === category)
    .querySelectorAll("[data-sheet-fn]");
  assert.ok(names("재무").length >= 5);
  assert.ok(names("기타 함수").length >= 10, "기타 함수 groups the remaining function categories");
  const input = byId(h, "formula-input");
  assert.equal(input.value, "");
  h.userClick(root.querySelector('[data-sheet-fn="PMT"]'));
  await flushAsyncTurns(4);
  assert.equal(input.value, "=PMT(");
  assert.equal(byId(h, "status-command-feedback").textContent, "함수 삽입: PMT");
  assert.deepEqual(JSON.parse(stored.get("consorsoffice.sheet.recentFunctions")), ["PMT"]);
  // The recent category is rebuilt with the function used last.
  root.children[0].dispatchEvent({ type: "mouseenter" });
  assert.ok(root.children[0].querySelector('[data-sheet-fn="PMT"]'));
  h.userClick(root.children[3].querySelector('[data-sheet-fn="TEXT"]'));
  await flushAsyncTurns(4);
  assert.equal(input.value, "=PMT(TEXT(");
});
