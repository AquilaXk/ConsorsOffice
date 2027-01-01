import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { readText } from "./test-support/read-text.mjs";
import { switchModule, commandItem } from "./test-support/modules.mjs";
import { demoHtml, openDemoWorkbook } from "./test-support/demo-fixtures.mjs";
import { makeFixtureFile, pickFile } from "./test-support/fixture-files.mjs";
import { fakeFilterEngine } from "./test-support/fake-filter-engine.mjs";

// 모달 전수 매칭 배치 24(PD-612): SHEET 표 만들기(298×151), 이동 옵션(522×323), 사용자 지정 자동 필터.

const UI = (name) => readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url)));
const TOKENS = UI("tokens.css");
const SHELL_CSS = UI("shell.css");
const INDEX_HTML = UI("index.html");
const TABLE_UI = UI("sheet-table-ui.js");

const byId = (h, id) => h.document.getElementById(id);

async function openSheet() {
  const h = await createWorkspaceHarness({ transformHtml: demoHtml });
  await openDemoWorkbook(h.document);
  switchModule(h.document, "SHEET");
  await flushAsyncTurns();
  return h;
}

const FILTER_MODEL = {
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

async function openFilter() {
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
      if (body?.sessionAction === "filter") return fake(body);
      return offline[command](payload);
    },
  });
  switchModule(h.document, "SHEET");
  await flushAsyncTurns();
  await pickFile(h.document, makeFixtureFile("필터.xlsx", FILTER_MODEL));
  await flushAsyncTurns(8);
  const d = h.document;
  const cell = (ref) => d.querySelector(`#pane-sheet td[data-cell="${ref}"]`);
  cell("B2").focus();
  h.userClick(d.querySelector('.md-item[data-sheet-act="filter-toggle"]'));
  await flushAsyncTurns(10);
  const td = cell("B1");
  td.getBoundingClientRect = () => ({ left: 0, right: 100, top: 0, bottom: 24 });
  td.dispatchEvent({ type: "mousedown", target: td, button: 0, clientX: 95, clientY: 20, bubbles: true });
  await flushAsyncTurns(10);
  h.userClick(d.querySelector('[data-filter-act="custom"]'));
  await flushAsyncTurns(4);
  return h;
}

test("PD-612 dialogs keep the reference content sizes in tokens and shell rules", () => {
  for (const [token, value] of [
    ["--modal-tbl-dialog-width", "298px"],
    ["--modal-tbl-dialog-height", "151px"],
    ["--modal-tbl-input-width", "238px"],
    ["--modal-tbl-button-width", "100px"],
    ["--modal-sp-dialog-width", "522px"],
    ["--modal-sp-dialog-height", "323px"],
    ["--modal-sp-button-width", "66px"],
    ["--modal-flt-dialog-width", "420px"],
  ]) {
    assert.match(TOKENS, new RegExp(`${token}:\\s*${value};`), token);
  }
  assert.match(SHELL_CSS, /#sheet-table-dialog\s*\{\s*width:\s*min\(var\(--modal-tbl-dialog-width\)/);
  assert.match(SHELL_CSS, /#sheet-special-dialog\s*\{\s*width:\s*min\(var\(--modal-sp-dialog-width\)/);
  assert.match(SHELL_CSS, /#sheet-special-dialog \.dialog-wrap\s*\{\s*position:\s*relative;\s*height:\s*var\(--modal-sp-dialog-height\)/);
  assert.match(SHELL_CSS, /#sheet-filter-dialog\s*\{\s*width:\s*min\(var\(--modal-flt-dialog-width\)/);
});

test("표 만들기 has the reference label, header check box and 취소→확인 order", async () => {
  const h = await openSheet();
  h.userClick(commandItem(h.document, "sheet-insert-table"));
  await flushAsyncTurns(6);
  const dlg = byId(h, "sheet-table-dialog");
  assert.equal(dlg.open, true);
  assert.equal(byId(h, "sheet-table-dialog-title").textContent, "표 만들기");
  assert.equal(byId(h, "sheet-table-range-label").textContent, "표에 사용할 데이터를 지정하십시오");
  assert.equal(dlg.querySelector(".sheet-table-check").textContent.trim(), "머리글 포함");
  assert.equal(byId(h, "sheet-table-resize-note"), null, "the table dialog carries no guidance note");
  assert.deepEqual([...dlg.querySelectorAll(".dialog-footer .dialog-btn")].map((b) => b.textContent.trim()), ["취소", "확인"]);
  assert.ok(TABLE_UI.includes('"표의 새 데이터 범위 선택:"'));
  h.userClick(dlg.querySelector(".dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(2);
  assert.equal(dlg.open, false);
});

test("사용자 지정 자동 필터 shows the condition prompt, operator labels and 취소→확인 order", async () => {
  const h = await openFilter();
  const d = h.document;
  const dlg = byId(h, "sheet-filter-dialog");
  assert.equal(dlg.open, true);
  assert.equal(byId(h, "sheet-filter-prompt").textContent, "다음을 충족하는 행 표시:");
  assert.equal(byId(h, "sheet-filter-op1").getAttribute("aria-label"), "조건");
  assert.equal(byId(h, "sheet-filter-op2").getAttribute("aria-label"), "조건");
  assert.equal(d.querySelectorAll("#sheet-filter-dialog .sheet-filter-condition").length, 2);
  assert.equal(d.querySelectorAll("#sheet-filter-dialog .sheet-filter-condition select").length, 2);
  assert.deepEqual([...dlg.querySelectorAll(".dialog-footer .dialog-btn")].map((b) => b.textContent.trim()), ["취소", "확인"]);
  assert.equal(byId(h, "sheet-filter-text1").hidden, true, "없음 hides the value box");
  byId(h, "sheet-filter-op1").value = "equals";
  byId(h, "sheet-filter-op1").dispatchEvent({ type: "change", target: byId(h, "sheet-filter-op1"), bubbles: true });
  assert.equal(byId(h, "sheet-filter-text1").hidden, false, "a condition with a value shows the value box");
  h.userClick(dlg.querySelector(".dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(2);
  assert.equal(dlg.open, false);
});

test("이동 옵션 has the two reference columns, Korean labels, level options and 취소→확인 order", async () => {
  const h = await openSheet();
  h.userClick(h.document.querySelector('.md-item[data-sheet-act="goto"]'));
  await flushAsyncTurns(6);
  h.userClick(byId(h, "btn-sheet-goto-special"));
  await flushAsyncTurns(6);
  const dlg = byId(h, "sheet-special-dialog");
  assert.equal(dlg.open, true);
  assert.equal(byId(h, "sheet-special-heading").textContent, "종류");
  assert.deepEqual(
    [...dlg.querySelectorAll('input[name="sheet-special-kind"]')].map((r) => r.value),
    ["notes", "constants", "formulas", "blanks", "region", "array", "objects", "rowDiff", "colDiff", "precedents", "dependents", "last", "visible", "condFmt", "validation"],
  );
  const labels = [...dlg.querySelectorAll(".sheet-special-opt")].map((n) => n.textContent.replace(/\s+/g, " ").trim());
  for (const text of [
    "메모", "상수", "수식", "숫자", "텍스트", "논리값", "오류", "빈 셀", "현재 셀이 있는 영역", "현재 배열", "개체",
    "동일 행에서 값이 다른 셀", "동일 열에서 값이 다른 셀", "참조되는 셀", "참조하는 셀", "직접 연관된 셀만", "연관된 모든 셀",
    "마지막 데이터 셀", "화면에 보이는 셀만", "조건부 서식", "데이터 유효성",
  ]) assert.ok(labels.includes(text), text);
  assert.equal(byId(h, "sheet-special-direct-only").hasAttribute("checked"), true);
  assert.equal(byId(h, "sheet-special-all-levels").hasAttribute("checked"), false);
  assert.deepEqual([...dlg.querySelectorAll(".dialog-footer .dialog-btn")].map((b) => b.textContent.trim()), ["취소", "확인"]);
  assert.match(SHELL_CSS, /#sheet-special-dialog:has\(input\[name="sheet-special-kind"\]\[value="formulas"\]:checked\) \.sheet-special-formula-type/);
  h.userClick(dlg.querySelector(".dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(2);
  assert.equal(dlg.open, false);
});
