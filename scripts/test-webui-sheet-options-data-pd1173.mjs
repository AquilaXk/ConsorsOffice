import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { makeFixtureFile, pickFile } from "./test-support/fixture-files.mjs";
import { createMemoryStorage, switchModule } from "./test-support/modules.mjs";

// PD-1173: SHEET 옵션 ▸ 데이터 탭 한국어 실캡처 4구역·기본값·오프라인/미지원 경계와 fail-closed 영속화,
// 피벗 새로 고침 실행 취소 해제 임계값 실시간 배선, 수식 탭 반복 계산 옵션 실시간 배선.

const byId = (h, id) => h.document.getElementById(id);
const cell = (h, ref) => h.document.querySelector(`#pane-sheet td[data-cell="${ref}"]`);

async function openSheet(extra = {}) {
  const h = await createWorkspaceHarness(extra);
  switchModule(h.document, "SHEET");
  await flushAsyncTurns(8);
  return h;
}

async function openData(h) {
  const item = h.document.querySelector('#menu-bar .md-item[data-kinds~="SHEET"][data-studio-menu-cmd="doc-options"]');
  assert.ok(item, "SHEET options menu item exists");
  h.userClick(item);
  await flushAsyncTurns(6);
  const tab = h.document.querySelector('#sheet-options-dialog [data-sheet-opt-tab="data"]');
  assert.ok(tab, "data tab exists");
  h.userClick(tab);
  await flushAsyncTurns(4);
  assert.equal(byId(h, "sheet-options-dialog").open, true);
  return h.document.querySelector('#sheet-options-dialog [data-sheet-opt-panel="data"]');
}

async function openFormulas(h) {
  const item = h.document.querySelector('#menu-bar .md-item[data-kinds~="SHEET"][data-studio-menu-cmd="doc-options"]');
  h.userClick(item);
  await flushAsyncTurns(6);
  h.userClick(h.document.querySelector('#sheet-options-dialog [data-sheet-opt-tab="formulas"]'));
  await flushAsyncTurns(4);
}

async function confirm(h) {
  h.userClick(byId(h, "btn-sheet-opt-ok"));
  await flushAsyncTurns(8);
}

async function cancel(h) {
  h.userClick(h.document.querySelector("#sheet-options-dialog .dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(4);
}

function setChecked(h, id, checked) {
  const el = byId(h, id);
  el.checked = checked;
  el.dispatchEvent({ type: "change", bubbles: true });
}

function setVal(h, id, value) {
  const el = byId(h, id);
  el.value = value;
  el.dispatchEvent({ type: "input", bubbles: true });
  el.dispatchEvent({ type: "change", bubbles: true });
}

const DATA_CHECKS = [
  ["pivot-refresh-undo", "새로 고침 시간 단축을 위해 대용량 피벗 테이블 새로 고침 작업을 실행 취소할 수 없도록 설정", true, false],
  ["prefer-model", "피벗 테이블, 쿼리 테이블, 데이터 연결을 만들 때 SHEET 데이터 모델을 기본으로 설정", false, false],
  ["model-undo", "대용량 데이터 모델 작업을 실행 취소할 수 없도록 설정", true, false],
  ["analysis-addins", "데이터 분석 추가 기능 사용", false, true],
  ["disable-date-group", "피벗 테이블에서 날짜/시간 열의 자동 그룹화 사용 안 함", false, false],
  ["legacy-access", "Access에서(레거시)", false, true],
  ["legacy-odata", "OData 데이터 피드에서(레거시)", false, true],
  ["legacy-web", "웹에서(레거시)", false, true],
  ["legacy-xml", "XML 데이터 가져오기에서(레거시)", false, true],
  ["legacy-text", "텍스트에서(레거시)", false, true],
  ["legacy-dataconn", "데이터 연결 마법사에서(레거시)", false, true],
  ["legacy-sql", "SQL Server에서(레거시)", false, true],
  ["legacy-query", "쿼리에서(레거시)", false, true],
  ["auto-all", "SHEET에서 텍스트를 입력, 붙여넣기 또는 로드할 때 아래의 모든 기본 데이터 변환 사용", false, false],
  ["auto-leading-zeros", "선행 0을 제거하고 숫자로 변환", false, false],
  ["auto-long-numbers", "긴 숫자의 첫 15자를 유지하고 과학적 표기법으로 표시", false, false],
  ["auto-scientific-e", '문자 "E" 주위의 숫자를 과학적 표기법의 숫자로 변환', false, false],
  ["auto-dates", "연속 문자와 숫자를 날짜로 변환", false, false],
  ["notify-auto", ".csv 파일 또는 유사한 파일을 로드할 때 자동 데이터 변환 알림", true, false],
];

test("PD-1173 SHEET data tab sits after 수식 with four captured sections, defaults and offline boundaries", async () => {
  const h = await openSheet();
  const panel = await openData(h);
  const dialog = byId(h, "sheet-options-dialog");

  assert.deepEqual(
    [...dialog.querySelectorAll(".dialog-tab")].map((t) => t.textContent.trim()),
    ["일반", "수식", "데이터", "언어 교정", "저장", "접근성", "고급", "리본 사용자 지정", "빠른 실행 도구 모음", "추가 기능"],
  );
  assert.equal(panel.getAttribute("aria-labelledby"), "sheet-opt-tab-data");
  assert.equal(dialog.querySelector('[data-sheet-opt-tab="data"]').id, "sheet-opt-tab-data");
  assert.deepEqual(
    [...panel.querySelectorAll("legend")].map((el) => el.textContent.trim()),
    ["데이터 옵션", "레거시 데이터 가져오기 마법사 표시", "자동 데이터 변환", "추가 옵션"],
  );
  assert.equal(panel.querySelector(".sheet-opt-intro"), null, "no explanation paragraph");
  assert.doesNotMatch(panel.textContent, /(?:하세요|하십시오|해 주세요|옵션을 변경합니다)/);
  assert.equal(panel.querySelector(".dialog-key"), null, "no keyboard mnemonics, same as the formulas tab");

  const layoutLabel = panel.querySelector(".sheet-opt-data-layout-row .dialog-label");
  assert.equal(layoutLabel.textContent.trim(), "피벗 테이블의 기본 레이아웃 변경:");
  const layoutBtn = byId(h, "btn-sheet-opt-data-edit-layout");
  assert.equal(layoutBtn.textContent.trim(), "기본 레이아웃 편집…");
  assert.equal(layoutBtn.disabled, true);
  assert.match(layoutBtn.getAttribute("title"), /아직 지원하지/);
  assert.equal(layoutBtn.dataset.buttonWidth, "xl");

  const checks = [...panel.querySelectorAll('.dialog-checkbox input[type="checkbox"]')];
  assert.deepEqual(
    checks.map((cb) => [
      cb.id.replace("sheet-opt-data-", ""),
      cb.closest("label").querySelector("span").textContent.trim(),
      cb.checked,
      cb.disabled,
    ]),
    DATA_CHECKS,
    "data checkboxes, labels, defaults and offline-disabled boundary",
  );

  const rowsLabel = panel.querySelector('label[for="sheet-opt-data-pivot-rows"]');
  const mbLabel = panel.querySelector('label[for="sheet-opt-data-model-mb"]');
  assert.equal(rowsLabel.textContent.trim(), "피벗 테이블을 실행 취소할 수 없도록 설정할 최소 데이터 원본 행 수(천 단위):");
  assert.equal(mbLabel.textContent.trim(), "데이터 모델 작업을 실행 취소할 수 없도록 설정할 최소 모델 크기(MB):");
  const rowsInput = byId(h, "sheet-opt-data-pivot-rows");
  const mbInput = byId(h, "sheet-opt-data-model-mb");
  assert.equal(rowsInput.value, "300");
  assert.equal(mbInput.value, "8");
  assert.equal(rowsInput.getAttribute("min"), "1");
  assert.equal(rowsInput.getAttribute("max"), "1000000");
  assert.equal(mbInput.getAttribute("min"), "1");
  assert.equal(mbInput.getAttribute("max"), "1024");
  assert.equal(rowsInput.disabled, false);
  assert.equal(mbInput.disabled, false);
  assert.ok(panel.querySelector(".sheet-opt-data-legacy-grid"), "legacy wizard two-column grid exists");
  assert.ok(panel.querySelector(".sheet-opt-data-auto-list"), "automatic conversion sub-list exists");

  // Dependent controls follow their parent checkboxes.
  setChecked(h, "sheet-opt-data-pivot-refresh-undo", false);
  setChecked(h, "sheet-opt-data-model-undo", false);
  setChecked(h, "sheet-opt-data-auto-all", true);
  assert.equal(rowsInput.disabled, true);
  assert.equal(mbInput.disabled, true);
  for (const slug of ["leading-zeros", "long-numbers", "scientific-e", "dates"]) {
    assert.equal(byId(h, `sheet-opt-data-auto-${slug}`).disabled, true, slug);
  }

  // Cancel drops every draft change.
  await cancel(h);
  const opts = h.host.__CONSORSOFFICE_OFFICE_OPTIONS__;
  assert.equal(opts.sheetDataPivotRefreshUndoDisabled(), true);
  assert.equal(opts.sheetDataPivotRefreshUndoMinRowsK(), 300);
  await openData(h);
  assert.equal(byId(h, "sheet-opt-data-pivot-refresh-undo").checked, true);
  assert.equal(byId(h, "sheet-opt-data-pivot-rows").disabled, false);
  assert.equal(byId(h, "sheet-opt-data-auto-all").checked, false);
});

test("PD-1173 SHEET data options reject corrupt values, persist on confirm, and restore on boot", async () => {
  const invalidStorage = createMemoryStorage({
    "consorsoffice.sheet-options": JSON.stringify({
      pivotRefreshUndoDisabled: "no",
      pivotRefreshUndoMinRowsK: 0,
      preferDataModel: "true",
      dataModelUndoDisabled: 0,
      dataModelUndoMinSizeMB: "9999",
      disableDateAutoGroup: "yes",
      autoDataConversionAll: 1,
      autoDataConversionLeadingZeros: "true",
      autoDataConversionLongNumbers: null,
      autoDataConversionScientificE: "yes",
      autoDataConversionDates: 1,
      notifyAutoDataConversion: "false",
    }),
  });
  const h = await openSheet({ localStorage: invalidStorage });
  await openData(h);
  assert.equal(byId(h, "sheet-opt-data-pivot-refresh-undo").checked, true);
  assert.equal(byId(h, "sheet-opt-data-pivot-rows").value, "300");
  assert.equal(byId(h, "sheet-opt-data-prefer-model").checked, false);
  assert.equal(byId(h, "sheet-opt-data-model-undo").checked, true);
  assert.equal(byId(h, "sheet-opt-data-model-mb").value, "8");
  assert.equal(byId(h, "sheet-opt-data-disable-date-group").checked, false);
  for (const id of ["sheet-opt-data-auto-all", "sheet-opt-data-auto-leading-zeros", "sheet-opt-data-auto-long-numbers", "sheet-opt-data-auto-scientific-e", "sheet-opt-data-auto-dates"]) {
    assert.equal(byId(h, id).checked, false, id + " fails closed to false");
  }
  assert.equal(byId(h, "sheet-opt-data-notify-auto").checked, true);
  await cancel(h);

  await openData(h);
  setChecked(h, "sheet-opt-data-pivot-refresh-undo", false);
  setVal(h, "sheet-opt-data-pivot-rows", "1");
  setChecked(h, "sheet-opt-data-prefer-model", true);
  setChecked(h, "sheet-opt-data-model-undo", false);
  setVal(h, "sheet-opt-data-model-mb", "16");
  setChecked(h, "sheet-opt-data-disable-date-group", true);
  setChecked(h, "sheet-opt-data-auto-all", true);
  setChecked(h, "sheet-opt-data-auto-leading-zeros", true);
  setChecked(h, "sheet-opt-data-auto-long-numbers", true);
  setChecked(h, "sheet-opt-data-auto-scientific-e", true);
  setChecked(h, "sheet-opt-data-auto-dates", true);
  setChecked(h, "sheet-opt-data-notify-auto", false);
  await confirm(h);

  const stored = JSON.parse(invalidStorage.getItem("consorsoffice.sheet-options"));
  assert.equal(stored.pivotRefreshUndoDisabled, false);
  assert.equal(stored.pivotRefreshUndoMinRowsK, 1);
  assert.equal(stored.preferDataModel, true);
  assert.equal(stored.dataModelUndoDisabled, false);
  assert.equal(stored.dataModelUndoMinSizeMB, 16);
  assert.equal(stored.disableDateAutoGroup, true);
  assert.equal(stored.autoDataConversionAll, true);
  assert.equal(stored.autoDataConversionLeadingZeros, true);
  assert.equal(stored.autoDataConversionLongNumbers, true);
  assert.equal(stored.autoDataConversionScientificE, true);
  assert.equal(stored.autoDataConversionDates, true);
  assert.equal(stored.notifyAutoDataConversion, false);

  const opts = h.host.__CONSORSOFFICE_OFFICE_OPTIONS__;
  assert.equal(opts.sheetDataPivotRefreshUndoDisabled(), false);
  assert.equal(opts.sheetDataPivotRefreshUndoMinRowsK(), 1);
  assert.equal(opts.sheetDataPreferModel(), true);
  assert.equal(opts.sheetDataModelUndoDisabled(), false);
  assert.equal(opts.sheetDataModelUndoMinSizeMB(), 16);
  assert.equal(opts.sheetDataDisableDateAutoGroup(), true);
  assert.equal(opts.sheetDataAutoConversionAll(), true);
  assert.equal(opts.sheetDataAutoConversionLeadingZeros(), true);
  assert.equal(opts.sheetDataAutoConversionLongNumbers(), true);
  assert.equal(opts.sheetDataAutoConversionScientificE(), true);
  assert.equal(opts.sheetDataAutoConversionDates(), true);
  assert.equal(opts.sheetDataNotifyAutoConversion(), false);
  const data = h.document.documentElement.dataset;
  assert.equal(data.eoDataPivotRefreshUndo, "false");
  assert.equal(data.eoDataPivotRefreshUndoMinRowsK, "1");
  assert.equal(data.eoDataPreferModel, "true");
  assert.equal(data.eoDataModelUndo, "false");
  assert.equal(data.eoDataModelUndoMinSizeMB, "16");
  assert.equal(data.eoDataDisableDateAutoGroup, "true");
  assert.equal(data.eoDataAutoConversionAll, "true");
  assert.equal(data.eoDataAutoConversionLeadingZeros, "true");
  assert.equal(data.eoDataAutoConversionLongNumbers, "true");
  assert.equal(data.eoDataAutoConversionScientificE, "true");
  assert.equal(data.eoDataAutoConversionDates, "true");
  assert.equal(data.eoDataNotifyAutoConversion, "false");

  const h2 = await openSheet({ localStorage: invalidStorage });
  await openData(h2);
  assert.equal(byId(h2, "sheet-opt-data-pivot-refresh-undo").checked, false);
  assert.equal(byId(h2, "sheet-opt-data-pivot-rows").value, "1");
  assert.equal(byId(h2, "sheet-opt-data-pivot-rows").disabled, true);
  assert.equal(byId(h2, "sheet-opt-data-prefer-model").checked, true);
  assert.equal(byId(h2, "sheet-opt-data-model-undo").checked, false);
  assert.equal(byId(h2, "sheet-opt-data-model-mb").value, "16");
  assert.equal(byId(h2, "sheet-opt-data-model-mb").disabled, true);
  assert.equal(byId(h2, "sheet-opt-data-auto-all").checked, true);
  assert.equal(byId(h2, "sheet-opt-data-auto-leading-zeros").disabled, true);
  assert.equal(byId(h2, "sheet-opt-data-notify-auto").checked, false);
});

test("PD-1173 large pivot refresh skips undo when the data option threshold is met and records again when off", async () => {
  const h = await openSheet();
  await pickFile(h.document, makeFixtureFile("pivot-undo.xlsx", {
    sheets: [
      {
        name: "Sheet1",
        cells: [
          { ref: "J1", raw: "지역" }, { ref: "K1", raw: "수량" },
          { ref: "J2", raw: "서울" }, { ref: "K2", raw: "10" },
          { ref: "J3", raw: "부산" }, { ref: "K3", raw: "20" },
        ],
      },
    ],
  }));
  await flushAsyncTurns(12);
  const layoutApi = h.host.__CONSORSOFFICE_SHEET_LAYOUT__;
  layoutApi.setPivots("Sheet1", [
    {
      name: "피벗1",
      sourceSheet: "Sheet1",
      sourceRange: "J1:K1001",
      hasHeader: true,
      location: "A1:B6",
      fieldNames: ["지역", "수량"],
      rowFields: [0],
      colFields: [],
      filterFields: [],
      valueFields: [{ col: 1, agg: "sum", name: "합계: 수량" }],
      filters: [],
      slicers: [],
    },
  ]);
  cell(h, "A1").focus();
  await flushAsyncTurns(3);

  await openData(h);
  setVal(h, "sheet-opt-data-pivot-rows", "1");
  assert.equal(byId(h, "sheet-opt-data-pivot-refresh-undo").checked, true);
  await confirm(h);
  assert.equal(h.host.__CONSORSOFFICE_OFFICE_OPTIONS__.sheetDataPivotRefreshUndoMinRowsK(), 1);

  const sizes = () => h.host.__CONSORSOFFICE_WORKSPACE_HISTORY__.sizes();
  const refresh = async () => {
    assert.equal(await h.host.__CONSORSOFFICE_SHEET_PIVOT__.refreshPivot({ name: "피벗1" }), true);
    await flushAsyncTurns(16);
  };
  assert.equal(h.host.__CONSORSOFFICE_OFFICE_OPTIONS__.sheetDataPivotRefreshUndoDisabled(), true);
  assert.equal(h.host.__CONSORSOFFICE_SHEET_PIVOT_MODEL__.pivotSourceRowCount({ sourceRange: "J1:K1001", hasHeader: true }), 1000);
  const before = sizes().undo;
  await refresh();
  assert.equal(sizes().undo, before, `large refresh leaves no undo step while the option is on (before=${before}, after=${sizes().undo})`);
  assert.equal(layoutApi.pivotsOf("Sheet1").length, 1);

  await openData(h);
  setChecked(h, "sheet-opt-data-pivot-refresh-undo", false);
  await confirm(h);
  const before2 = sizes().undo;
  await refresh();
  assert.equal(sizes().undo, before2 + 1, "refresh records undo again after the option is off");
});

test("PD-1173 enabling iterative calculation in the formulas tab converges circular references on the next calculation", async () => {
  const h = await openSheet();
  await pickFile(h.document, makeFixtureFile("circular.xlsx", {
    sheets: [
      {
        name: "Sheet1",
        cells: [
          { ref: "A1", raw: "=B1+1" },
          { ref: "B1", raw: "=A1/2" },
        ],
      },
    ],
  }));
  await flushAsyncTurns(12);

  await openFormulas(h);
  setChecked(h, "sheet-opt-calc-iterate", true);
  setVal(h, "sheet-opt-calc-iterate-count", "100");
  setVal(h, "sheet-opt-calc-iterate-delta", "0.0001");
  await confirm(h);
  const calc = h.host.__CONSORSOFFICE_SHEET_CALC_OPTIONS__.getAll();
  assert.equal(calc.iterate, true);
  assert.equal(calc.iterateCount, 100);
  assert.equal(calc.iterateDelta, 0.0001);

  h.document.dispatchEvent({ type: "keydown", key: "F9", shiftKey: false, ctrlKey: false, metaKey: false, altKey: false });
  await flushAsyncTurns(16);
  const a1 = Number(cell(h, "A1").textContent);
  const b1 = Number(cell(h, "B1").textContent);
  assert.ok(Math.abs(a1 - 2) < 1e-3, "A1 converges near 2: " + cell(h, "A1").textContent);
  assert.ok(Math.abs(b1 - 1) < 1e-3, "B1 converges near 1: " + cell(h, "B1").textContent);
});
