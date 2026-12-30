import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { readText } from "./test-support/read-text.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { makeFixtureFile, pickFile } from "./test-support/fixture-files.mjs";
import { fakeFilterEngine } from "./test-support/fake-filter-engine.mjs";

// 모달 전수 매칭 배치 27(PD-615): SHEET 필터 패널(330×397 참조), 그룹(182×136), 시트 숨기기 취소(240×250).

const UI = (name) => readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url)));
const TOKENS = UI("tokens.css");
const SHELL_CSS = UI("shell.css");
const INDEX_HTML = UI("index.html");
const FILTER_UI = UI("sheet-filter-ui.js");

const byId = (h, id) => h.document.getElementById(id);

const MODEL = {
  sheets: [
    {
      name: "표",
      cells: [
        { ref: "A1", raw: "부서" },
        { ref: "B1", raw: "매출" },
        ...[["영업", "10"], ["개발", "20"], ["영업", "30"], ["기획", "40"], ["영업", "50"], ["개발", ""]].flatMap(([dept, sales], i) => [
          { ref: "A" + (i + 2), raw: dept },
          ...(sales ? [{ ref: "B" + (i + 2), raw: sales }] : []),
        ]),
      ],
    },
  ],
};

async function openHarness(override = () => undefined) {
  const fake = fakeFilterEngine();
  const cat = (await createWorkspaceHarness()).sandbox.__CONSORSOFFICE_RIBBON_CATALOG__;
  const offline = (await createWorkspaceHarness()).sandbox.__CONSORSOFFICE_CREATE_OFFLINE_RPC__({
    getActiveModule: () => "DOC",
    ribbonCategoryTools: cat.RIBBON_CATEGORY_TOOLS,
    ribbonStyleLabels: cat.RIBBON_STYLE_LABELS,
    contextualToolBadges: cat.CONTEXTUAL_TOOL_BADGES,
    moduleSpecs: cat.MODULE_SPECS,
    localRibbonState: cat.createDefaultRibbonState(),
  });
  const h = await createWorkspaceHarness({
    testIpc: async (command, payload) => {
      const body = typeof payload === "string" && payload.startsWith("{") ? JSON.parse(payload) : null;
      if (body?.sessionAction === "filter") return override(body) ?? fake(body);
      return offline[command](payload);
    },
  });
  switchModule(h.document, "SHEET");
  await flushAsyncTurns();
  await pickFile(h.document, makeFixtureFile("필터.xlsx", MODEL));
  await flushAsyncTurns(8);
  return h;
}

const cell = (h, ref) => h.document.querySelector(`#pane-sheet td[data-cell="${ref}"]`);

async function openPanel(h, col = "B") {
  cell(h, col + "2").focus();
  h.userClick(h.document.querySelector('.md-item[data-sheet-act="filter-toggle"]'));
  await flushAsyncTurns(10);
  const td = cell(h, col + "1");
  td.getBoundingClientRect = () => ({ left: 0, right: 100, top: 0, bottom: 24 });
  td.dispatchEvent({ type: "mousedown", target: td, button: 0, clientX: 95, clientY: 20, bubbles: true });
  await flushAsyncTurns(10);
}

test("PD-615 targets keep the reference dimensions in tokens and shell rules", () => {
  for (const [token, value] of [
    ["--sheet-filter-panel-width", "330px"],
    ["--sheet-filter-panel-list-height", "200px"],
    ["--sheet-filter-panel-button-width", "100px"],
    ["--sheet-filter-panel-button-gap", "10px"],
    ["--sheet-group-dialog-width", "182px"],
    ["--sheet-group-dialog-height", "136px"],
    ["--sheet-group-button-width", "46.5px"],
    ["--sheet-group-button-gap", "8px"],
    ["--sheet-tab-unhide-dialog-width", "240px"],
    ["--sheet-tab-unhide-dialog-height", "250px"],
    ["--sheet-tab-unhide-list-width", "200px"],
    ["--sheet-tab-unhide-list-height", "155px"],
    ["--sheet-tab-unhide-button-width", "70px"],
    ["--sheet-tab-unhide-button-gap", "10px"],
  ]) {
    assert.match(TOKENS, new RegExp(`${token}:\\s*${value.replace(/[.]/g, "\\.")};`), token);
  }
  assert.match(SHELL_CSS, /\.sheet-filter-panel\s*\{[^}]*width:\s*var\(--sheet-filter-panel-width\)/);
  assert.match(SHELL_CSS, /#sheet-group-dialog\s*\{\s*width:\s*min\(var\(--sheet-group-dialog-width\)/);
  assert.match(SHELL_CSS, /#sheet-group-dialog \.dialog-wrap\s*\{[^}]*height:\s*var\(--sheet-group-dialog-height\)/);
  assert.match(SHELL_CSS, /#sheet-tab-unhide-dialog\s*\{\s*width:\s*min\(var\(--sheet-tab-unhide-dialog-width\)/);
  assert.match(SHELL_CSS, /#sheet-tab-unhide-dialog \.dialog-wrap\s*\{[^}]*height:\s*var\(--sheet-tab-unhide-dialog-height\)/);
  assert.match(SHELL_CSS, /#sheet-group-dialog \.dialog-footer \.dialog-btn\s*\{[^}]*width:\s*var\(--sheet-group-button-width\)/);
  assert.match(SHELL_CSS, /#sheet-tab-unhide-dialog \.dialog-footer \.dialog-btn\s*\{[^}]*width:\s*var\(--sheet-tab-unhide-button-width\)/);
  assert.match(SHELL_CSS, /\.sheet-filter-foot \.dialog-btn\s*\{[^}]*width:\s*var\(--sheet-filter-panel-button-width\)/);
  assert.ok(INDEX_HTML.includes('<span id="sheet-tab-unhide-label" class="dialog-label">시트 숨기기 취소:</span>'));
  assert.ok(FILTER_UI.includes("const LIST_ROWS = 9;"));
  assert.ok(FILTER_UI.includes("list.style.height = LIST_ROWS * ROW_H + 2"));
});

test("필터 패널 keeps the reference actions, labels, fixed list and 취소→확인 order", async () => {
  const h = await openHarness();
  const d = h.document;
  await openPanel(h, "B");
  const panel = byId(h, "sheet-filter-panel");
  assert.equal(panel.hidden, false);
  const rows = [...panel.children].filter((el) => el.matches(".md-item, .md-sub"));
  assert.deepEqual(rows.slice(0, 3).map((el) => el.dataset.filterAct), ["sort-asc", "sort-desc", "clear-column"]);
  assert.deepEqual(rows.slice(0, 3).map((el) => el.querySelector(".md-label").textContent), ["오름차순으로 정렬", "내림차순으로 정렬", "필터 해제"]);
  assert.deepEqual(rows.slice(0, 3).map((el) => el.querySelector(".md-icon")?.dataset.icon), ["arrow-up", "arrow-down", "filter-clear"]);
  assert.equal(rows[3].dataset.filterAct, "custom");
  assert.equal(rows[4].id, "sheet-filter-date");
  assert.equal(rows[5].id, "sheet-filter-color");
  assert.equal(byId(h, "sheet-filter-search").getAttribute("placeholder"), "검색");
  assert.equal(panel.querySelector(".sheet-filter-search .md-icon")?.dataset.icon, "search");
  assert.equal(byId(h, "sheet-filter-list").style.height, "200px");
  assert.deepEqual([...panel.querySelectorAll(".sheet-filter-foot .dialog-btn")].map((b) => b.textContent.trim()), ["취소", "확인"]);
  const labels = [...d.querySelectorAll("#sheet-filter-rows .sheet-filter-row:not([hidden])")].map((r) => r.children[2].textContent);
  assert.ok(labels.includes("(필드 값 없음)"), labels.join());
  // A search lists its results under the reference wording, in the fixed 200px list.
  const search = byId(h, "sheet-filter-search");
  search.value = "1";
  search.dispatchEvent(new Event("input", { bubbles: true }));
  h.advanceTimers(300);
  await flushAsyncTurns(10);
  const searched = [...d.querySelectorAll("#sheet-filter-rows .sheet-filter-row:not([hidden])")].map((r) => r.children[2].textContent);
  assert.equal(searched[0], "(모든 검색 결과 선택)");
});

test("그룹 dialog uses the reference 182×136 structure and 취소→확인 order", async () => {
  const h = await openHarness();
  const d = h.document;
  for (const [ref, shiftKey] of [["B2", false], ["B3", true]]) {
    const td = cell(h, ref);
    td.dispatchEvent({ type: "mousedown", target: td, shiftKey, button: 0 });
  }
  h.userClick(d.querySelector('.md-item[data-sheet-act="group"]'));
  await flushAsyncTurns(10);
  const dlg = byId(h, "sheet-group-dialog");
  assert.equal(dlg.open, true);
  assert.equal(byId(h, "sheet-group-title").textContent, "그룹");
  assert.deepEqual([...dlg.querySelectorAll(".dialog-body .dialog-checkbox")].map((el) => el.textContent.trim()), ["행", "열"]);
  assert.deepEqual([...dlg.querySelectorAll(".dialog-footer .dialog-btn")].map((b) => b.textContent.trim()), ["취소", "확인"]);
  assert.equal(dlg.querySelector(".dialog-footer .dialog-btn-primary").id, "btn-sheet-group-ok");
  h.userClick(dlg.querySelector(".dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(2);
  assert.equal(dlg.open, false);
});

test("시트 숨기기 취소 dialog has the reference label and 취소→확인 order", () => {
  assert.ok(INDEX_HTML.includes('id="sheet-tab-unhide-dialog"'));
  const un = /<dialog id="sheet-tab-unhide-dialog"[\s\S]*?<\/dialog>/.exec(INDEX_HTML)[0];
  assert.ok(un.includes('<span id="sheet-tab-unhide-label" class="dialog-label">시트 숨기기 취소:</span>'));
  assert.ok(un.includes('aria-labelledby="sheet-tab-unhide-label"'));
  assert.deepEqual([...un.matchAll(/class="dialog-btn[^"]*"[^>]*>([^<]+)</g)].map((m) => m[1]), ["취소", "확인"]);
  assert.ok(un.includes('id="btn-sheet-tab-unhide-ok" type="button" class="dialog-btn dialog-btn-primary" data-button-width="sm">확인</button>'));
});
