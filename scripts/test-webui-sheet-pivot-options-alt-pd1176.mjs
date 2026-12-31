import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createWebUiDom, createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { demoHtml, openDemoWorkbook } from "./test-support/demo-fixtures.mjs";

// PD-1176: 피벗 테이블 옵션 대화상자(대체 텍스트 탭) — 도구줄 `옵션` 진입, 제목/설명 입력,
// PD-1175 스키마(altTitle·altDescription) 저장·재열기·저장 payload 왕복, UI 상한 절단과 기존 피벗 회귀.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cell = (d, ref) => d.querySelector(`#pane-sheet td[data-cell="${ref}"]`);
const byId = (h, id) => h.document.getElementById(id);

const ALT_NOTE = "제목 및 설명에서는 표, 다이어그램, 이미지, 기타 개체에 들어 있는 정보를 텍스트로 대체하여 표현할 수 있습니다. 이 정보는 개체를 보거나 이해할 수 없는 시각 또는 인지 장애가 있는 사용자에게 유용합니다.";

const SOURCE = {
  sheets: [
    {
      name: "Sheet1",
      cells: [
        { ref: "A1", raw: "지역" }, { ref: "B1", raw: "수량" },
        { ref: "A2", raw: "서울" }, { ref: "B2", raw: "10" },
        { ref: "A3", raw: "부산" }, { ref: "B3", raw: "20" },
      ],
    },
  ],
};

const pivotRecord = (extra = {}) => ({
  name: "피벗 테이블1",
  cacheId: 1,
  sourceSheet: "Sheet1",
  sourceRange: "A1:B3",
  hasHeader: true,
  location: "D1:E3",
  fieldNames: ["지역", "수량"],
  rowFields: [0],
  colFields: [],
  filterFields: [],
  valueFields: [{ col: 1, agg: "sum", name: "합계: 수량" }],
  filters: [],
  slicers: [],
  ...extra,
});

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
  const capturedConverts = [];
  const testIpc = async (command, payload) => {
    const body = typeof payload === "string" && payload.trimStart().startsWith("{") ? JSON.parse(payload) : null;
    if (command === "convert_document_format" && body && !body.action) capturedConverts.push(body);
    return offline[command](payload);
  };
  const h = await createWorkspaceHarness({ transformHtml: demoHtml, testIpc });
  await openDemoWorkbook(h.document);
  switchModule(h.document, "SHEET");
  await flushAsyncTurns(6);
  h.capturedConverts = capturedConverts;
  return h;
}

async function loadFixture(h, model, fileName = "피벗옵션원본.xlsx") {
  const bytes = new TextEncoder().encode("EOFIXTURE:" + JSON.stringify(model));
  const res = await h.host.__CONSORSOFFICE_WORKSPACE_API__.openDocumentFromBytes(fileName, bytes);
  await flushAsyncTurns(12);
  assert.equal(res.ok, true);
}

function seedPivots(h, list = [pivotRecord()]) {
  h.host.__CONSORSOFFICE_SHEET_LAYOUT__.setPivots("Sheet1", list);
}

async function openOptions(h, ref = "D1") {
  const td = cell(h.document, ref);
  assert.ok(td, `missing cell ${ref}`);
  td.focus();
  await flushAsyncTurns(2);
  assert.equal(byId(h, "sheet-pivot-bar").hidden, false, "pivot toolbar shows inside the pivot");
  const btn = h.document.querySelector('#sheet-pivot-bar [data-pivot-act="options"]');
  assert.ok(btn, "pivot options button exists");
  h.userClick(btn);
  await flushAsyncTurns(6);
  const dlg = byId(h, "sheet-pivot-options-dialog");
  assert.equal(dlg.open, true, "pivot options dialog opens");
  return dlg;
}

function setField(h, id, value) {
  const el = byId(h, id);
  assert.ok(el, `missing #${id}`);
  el.value = value;
  el.dispatchEvent({ type: "input", bubbles: true });
  el.dispatchEvent({ type: "change", bubbles: true });
}

async function confirm(h) {
  h.userClick(byId(h, "btn-sheet-pivot-options-ok"));
  await flushAsyncTurns(8);
}

async function cancel(h) {
  h.userClick(h.document.querySelector("#sheet-pivot-options-dialog .dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(4);
}

const storedPivot = (h, name = "Sheet1") => h.host.__CONSORSOFFICE_SHEET_LAYOUT__.pivotsOf(name)[0];

test("PD-1176 pivot options dialog opens from the pivot toolbar with the alt text tab, inputs and cancel-first footer", async () => {
  const h = await openSheet();
  await loadFixture(h, SOURCE);
  seedPivots(h);
  const dlg = await openOptions(h);

  assert.equal(byId(h, "sheet-pivot-options-title").textContent.trim(), "피벗 테이블 옵션");
  assert.equal(byId(h, "sheet-pivot-opt-name").value, "피벗 테이블1");
  assert.equal(dlg.querySelector('label[for="sheet-pivot-opt-name"]').textContent.trim(), "피벗 테이블 이름:");

  const tabs = [...dlg.querySelectorAll("[data-pivot-opt-tab]")];
  assert.deepEqual(
    tabs.map((t) => t.textContent.trim()),
    ["레이아웃 및 서식", "요약 및 필터", "표시", "인쇄", "데이터", "대체 텍스트"],
  );
  const layoutTab = dlg.querySelector('[data-pivot-opt-tab="layout"]');
  const altTab = dlg.querySelector('[data-pivot-opt-tab="alt"]');
  const altPanel = dlg.querySelector('[data-pivot-opt-panel="alt"]');
  assert.equal(layoutTab.getAttribute("aria-selected"), "true", "the layout tab opens first");
  assert.equal(dlg.querySelector('[data-pivot-opt-panel="layout"]').hidden, false);
  assert.equal(altTab.getAttribute("role"), "tab");
  assert.equal(altTab.getAttribute("aria-selected"), "false");
  assert.equal(altTab.getAttribute("aria-controls"), altPanel.id);
  assert.equal(altPanel.getAttribute("role"), "tabpanel");
  assert.equal(altPanel.hidden, true);
  assert.equal(altPanel.getAttribute("aria-labelledby"), altTab.id);

  h.userClick(altTab);
  await flushAsyncTurns(2);
  assert.equal(altTab.getAttribute("aria-selected"), "true");
  assert.equal(altPanel.hidden, false);
  assert.equal(dlg.querySelector('[data-pivot-opt-panel="layout"]').hidden, true);

  assert.deepEqual(
    [...altPanel.querySelectorAll(".sheet-pivot-opt-alt-label")].map((l) => l.textContent.trim()),
    ["제목", "설명"],
  );
  const title = byId(h, "sheet-pivot-opt-alt-title");
  const desc = byId(h, "sheet-pivot-opt-alt-desc");
  assert.equal(title.tagName, "INPUT");
  assert.equal(desc.tagName, "TEXTAREA");
  assert.equal(title.getAttribute("maxlength"), "255");
  assert.equal(desc.getAttribute("maxlength"), "4096");
  assert.equal(title.dataset.widthToken, "xl", "the one-line title declares the xl 248px token");
  assert.equal(desc.dataset.widthToken, "full", "the multi-line description declares full width");
  assert.equal(altPanel.querySelector('label[for="sheet-pivot-opt-alt-title"]').tagName, "LABEL");
  assert.equal(altPanel.querySelector('label[for="sheet-pivot-opt-alt-desc"]').tagName, "LABEL");
  assert.equal(altPanel.querySelector(".sheet-pivot-opt-alt-note").textContent.trim(), ALT_NOTE);
  assert.equal(title.value, "");
  assert.equal(desc.value, "");

  const footer = [...dlg.querySelectorAll(".dialog-footer .dialog-btn")];
  assert.deepEqual(footer.map((b) => [b.textContent.trim(), b.dataset.buttonWidth]), [["취소", "sm"], ["확인", "sm"]]);

  // Cancel discards edits and leaves the stored pivot untouched.
  const before = JSON.stringify(storedPivot(h));
  setField(h, "sheet-pivot-opt-alt-title", "버릴 제목");
  setField(h, "sheet-pivot-opt-alt-desc", "버릴 설명");
  await cancel(h);
  assert.equal(dlg.open, false);
  assert.equal(JSON.stringify(storedPivot(h)), before);
});

test("PD-1176 alt text saves to pivot options, truncates at the UI limits, ignores control characters and restores on reopen", async () => {
  const h = await openSheet();
  await loadFixture(h, SOURCE);
  seedPivots(h);
  let dlg = await openOptions(h);

  setField(h, "sheet-pivot-opt-alt-title", "  지역별 수량  ");
  setField(h, "sheet-pivot-opt-alt-desc", "지역별 수량 집계입니다.\n둘째 줄");
  await confirm(h);
  assert.equal(dlg.open, false);
  assert.deepEqual(storedPivot(h).options, {
    altTitle: "지역별 수량",
    altDescription: "지역별 수량 집계입니다.\n둘째 줄",
  });

  // Reopen restores the saved values from the stored pivot.
  dlg = await openOptions(h);
  assert.equal(byId(h, "sheet-pivot-opt-alt-title").value, "지역별 수량");
  assert.equal(byId(h, "sheet-pivot-opt-alt-desc").value, "지역별 수량 집계입니다.\n둘째 줄");

  // Programmatic values beyond the input limit are truncated like normalizePivotOptions.
  setField(h, "sheet-pivot-opt-alt-title", "가".repeat(400));
  setField(h, "sheet-pivot-opt-alt-desc", "나".repeat(5000));
  await confirm(h);
  const capped = storedPivot(h).options;
  assert.equal(Array.from(capped.altTitle).length, 255);
  assert.equal(Array.from(capped.altDescription).length, 4096);
  assert.ok(Buffer.byteLength(capped.altTitle, "utf8") <= 1024);
  assert.ok(Buffer.byteLength(capped.altDescription, "utf8") <= 16384);

  // A forbidden control character resets that field to empty, matching normalizePivotOptions.
  dlg = await openOptions(h);
  assert.equal(byId(h, "sheet-pivot-opt-alt-title").value, "가".repeat(255));
  setField(h, "sheet-pivot-opt-alt-title", "a\u0001b");
  setField(h, "sheet-pivot-opt-alt-desc", "  정리된 설명  ");
  await confirm(h);
  assert.deepEqual(storedPivot(h).options, { altTitle: "", altDescription: "정리된 설명" });

  // Cancel after editing restores the stored values on the next open.
  dlg = await openOptions(h);
  assert.equal(byId(h, "sheet-pivot-opt-alt-title").value, "");
  assert.equal(byId(h, "sheet-pivot-opt-alt-desc").value, "정리된 설명");
  setField(h, "sheet-pivot-opt-alt-title", "저장 안 함");
  await cancel(h);
  assert.deepEqual(storedPivot(h).options, { altTitle: "", altDescription: "정리된 설명" });

  // Empty or duplicate names stay in the dialog with a status message; a valid rename saves with the options.
  seedPivots(h, [{ ...storedPivot(h) }, pivotRecord({ name: "피벗 테이블2", cacheId: 2, location: "G1:H3" })]);
  dlg = await openOptions(h);
  setField(h, "sheet-pivot-opt-name", "   ");
  await confirm(h);
  assert.equal(dlg.open, true);
  assert.equal(byId(h, "sheet-pivot-options-status").textContent.trim(), "피벗 테이블 이름이 비어 있습니다.");
  setField(h, "sheet-pivot-opt-name", "피벗 테이블2");
  await confirm(h);
  assert.equal(dlg.open, true);
  assert.equal(byId(h, "sheet-pivot-options-status").textContent.trim(), "이미 있는 피벗 테이블 이름입니다.");
  setField(h, "sheet-pivot-opt-name", "지역 요약");
  setField(h, "sheet-pivot-opt-alt-title", "지역별 수량");
  await confirm(h);
  assert.equal(dlg.open, false);
  const stored = storedPivot(h);
  assert.equal(stored.name, "지역 요약");
  assert.deepEqual(stored.options, { altTitle: "지역별 수량", altDescription: "정리된 설명" });
  assert.equal(h.host.__CONSORSOFFICE_SHEET_LAYOUT__.pivotsOf("Sheet1")[1].name, "피벗 테이블2");
});

test("PD-1176 alt text survives pivot refresh, rename and undo without regressing existing pivot behavior", async () => {
  const h = await openSheet();
  await loadFixture(h, SOURCE);
  seedPivots(h);
  let dlg = await openOptions(h);
  setField(h, "sheet-pivot-opt-alt-title", "첫 제목");
  setField(h, "sheet-pivot-opt-alt-desc", "첫 설명");
  await confirm(h);
  assert.equal(storedPivot(h).options.altTitle, "첫 제목");

  // A second save records one history step; undo brings the previous alt text back.
  dlg = await openOptions(h);
  setField(h, "sheet-pivot-opt-alt-title", "둘째 제목");
  await confirm(h);
  assert.equal(storedPivot(h).options.altTitle, "둘째 제목");
  h.sandbox.dispatchWindowKeydown({ key: "z", ctrlKey: true });
  await flushAsyncTurns(16);
  assert.equal(storedPivot(h).options.altTitle, "첫 제목", "undo returns the previous alt text");
  assert.equal(storedPivot(h).options.altDescription, "첫 설명");

  // Rename from the toolbar keeps the options.
  const nameInput = byId(h, "sheet-pivot-name");
  nameInput.focus();
  nameInput.value = "새 피벗";
  nameInput.dispatchEvent({ type: "keydown", key: "Enter", target: nameInput, bubbles: true });
  await flushAsyncTurns(12);
  assert.equal(storedPivot(h).name, "새 피벗");
  assert.deepEqual(storedPivot(h).options, { altTitle: "첫 제목", altDescription: "첫 설명" });

  // Editing the source and refreshing keeps the options while the cells update.
  const td = cell(h.document, "B2");
  td.focus();
  await flushAsyncTurns(2);
  td.textContent = "350";
  td.dispatchEvent({ type: "input", target: td });
  td.dispatchEvent({ type: "keydown", key: "Enter", target: td });
  await flushAsyncTurns(12);
  assert.equal(await h.host.__CONSORSOFFICE_SHEET_PIVOT__.refreshPivot({ name: "새 피벗" }), true);
  await flushAsyncTurns(16);
  assert.deepEqual(storedPivot(h).options, { altTitle: "첫 제목", altDescription: "첫 설명" });
  assert.equal(cell(h.document, "E4").textContent, "370");
});

test("PD-1176 alt text travels in the save payload pivots options and restores after file-open", async () => {
  const h = await openSheet();
  await loadFixture(h, SOURCE);
  seedPivots(h);
  let dlg = await openOptions(h);
  setField(h, "sheet-pivot-opt-alt-title", "지역별 매출");
  setField(h, "sheet-pivot-opt-alt-desc", "지역별 매출 요약입니다.\n둘째 줄");
  await confirm(h);
  assert.equal(dlg.open, false);

  switchModule(h.document, "CONV");
  await flushAsyncTurns(4);
  byId(h, "conv-src-fmt").value = "xlsx";
  byId(h, "conv-dst-fmt").value = "xlsx";
  h.userClick(byId(h, "btn-run-convert"));
  await flushAsyncTurns(12);
  const saved = h.capturedConverts.at(-1);
  assert.ok(saved && Array.isArray(saved.sheets));
  const savedSheet = saved.sheets.find((s) => s.name === "Sheet1");
  assert.ok(savedSheet && Array.isArray(savedSheet.pivots));
  assert.deepEqual(savedSheet.pivots[0].options, {
    altTitle: "지역별 매출",
    altDescription: "지역별 매출 요약입니다.\n둘째 줄",
  });

  const h2 = await openSheet();
  await loadFixture(h2, { sheets: saved.sheets }, "피벗옵션왕복.xlsx");
  const restored = await openOptions(h2);
  assert.equal(byId(h2, "sheet-pivot-opt-name").value, "피벗 테이블1");
  assert.equal(byId(h2, "sheet-pivot-opt-alt-title").value, "지역별 매출");
  assert.equal(byId(h2, "sheet-pivot-opt-alt-desc").value, "지역별 매출 요약입니다.\n둘째 줄");
  await cancel(h2);
  assert.equal(restored.open, false);
});

test("PD-1176 layout audit registers the pivot options alt tab dialog and its entry path", () => {
  const dialogs = fs.readFileSync(path.join(REPO, "scripts/webkit-dom/dialogs.mjs"), "utf8");
  assert.match(dialogs, /"sheet-pivot-options-dialog"/);
  assert.match(dialogs, /"피벗 테이블 옵션 대체 텍스트"/);
  assert.match(dialogs, /#sheet-pivot-bar \[data-pivot-act="options"\]/);
  const weights = JSON.parse(fs.readFileSync(path.join(REPO, "scripts/node-test-weights.json"), "utf8"));
  assert.ok(Number.isFinite(weights["test-webui-sheet-pivot-options-alt-pd1176.mjs"]) && weights["test-webui-sheet-pivot-options-alt-pd1176.mjs"] >= 1);
});
