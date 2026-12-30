import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { makeFixtureFile, pickFile } from "./test-support/fixture-files.mjs";
import { createMemoryStorage, switchModule } from "./test-support/modules.mjs";

// PD-1154: SHEET 옵션 ▸ 수식 탭 한국어 실캡처 1:1 정렬(계산 옵션·수식 작업·오류 검사·오류 검사 규칙 11종)과
// 저장·복원·fail-closed, 실시간 계산 옵션·오류 검사 규칙·오류 표시 색/표시·무시한 오류 초기화,
// 수식 자동 완성·표 이름 사용·이전 함수 제안 옵션 실배선.

const byId = (h, id) => h.document.getElementById(id);
const cell = (h, ref) => h.document.querySelector(`#pane-sheet td[data-cell="${ref}"]`);
const act = (h, name) => h.document.querySelector(`[data-sheet-act="${name}"]`);
const formulasPanel = (h) => h.document.querySelector('#sheet-options-dialog [data-sheet-opt-panel="formulas"]');

async function openSheet(extra = {}) {
  const h = await createWorkspaceHarness(extra);
  switchModule(h.document, "SHEET");
  await flushAsyncTurns(8);
  return h;
}

async function openFormulas(h) {
  const item = h.document.querySelector('#menu-bar .md-item[data-kinds~="SHEET"][data-studio-menu-cmd="doc-options"]');
  assert.ok(item, "SHEET options menu item exists");
  h.userClick(item);
  await flushAsyncTurns(6);
  const tab = h.document.querySelector('#sheet-options-dialog [data-sheet-opt-tab="formulas"]');
  assert.ok(tab, "formulas tab exists");
  h.userClick(tab);
  await flushAsyncTurns(4);
  assert.equal(byId(h, "sheet-options-dialog").open, true);
  return formulasPanel(h);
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

const RULE_IDS = [
  "sheet-opt-rule-eval-error",
  "sheet-opt-rule-inconsistent-table",
  "sheet-opt-rule-two-digit-years",
  "sheet-opt-rule-number-text",
  "sheet-opt-rule-inconsistent",
  "sheet-opt-rule-unsupported-types",
  "sheet-opt-rule-omitted",
  "sheet-opt-rule-unlocked-formula",
  "sheet-opt-rule-blank-refs",
  "sheet-opt-rule-dv-error",
  "sheet-opt-rule-misleading-formats",
];

const FIXTURE = {
  sheets: [
    {
      name: "Sheet1",
      numFmts: ["yy-mm-dd", "#,##0", "0.00"],
      cells: [
        { ref: "A1", raw: "=1/0" },
        { ref: "A2", raw: "123", t: "s" },
        { ref: "A3", raw: "2024-01-02", t: "d", style: { nf: 1 } },
        { ref: "A4", raw: "5", style: { nf: 2 } },
        { ref: "A5", raw: "=A4", style: { nf: 3 } },
        { ref: "B1", raw: "초록" },
        { ref: "C1", raw: "=1+1", style: { unlocked: true } },
      ],
      rules: { cf: [], dv: [{ r: "B1", t: "list", a: "빨강,파랑" }] },
      protect: { on: true, deny: [] },
    },
  ],
};

test("PD-1154 SHEET formulas tab matches the Korean real capture with 3 sections, 11 rules and capture defaults", async () => {
  const h = await openSheet();
  const panel = await openFormulas(h);

  assert.deepEqual([...panel.querySelectorAll("legend")].map((el) => el.textContent.trim()), [
    "계산 옵션",
    "수식 작업",
    "오류 검사",
  ]);
  assert.equal(panel.querySelector(".sheet-opt-intro"), null, "no explanation sentence paragraph above the sections");
  assert.doesNotMatch(panel.textContent, /(?:하세요|하십시오|해 주세요|옵션을 변경합니다)/);
  assert.equal(panel.querySelector(".sheet-opt-info"), null, "no info icons, same as the other option tabs");

  const labels = [...panel.querySelectorAll(".sheet-opt-calc-col .dialog-checkbox span, .sheet-opt-calc-col .dialog-label, .sheet-opt-check-list .dialog-checkbox span, .sheet-opt-error-row .dialog-label, .sheet-opt-rules-grid .dialog-checkbox span, #btn-sheet-opt-reset-ignored")].map((el) => el.textContent.trim());
  for (const label of labels) assert.doesNotMatch(label, /\([A-Z]\)$/, `keyboard mnemonic stripped: ${label}`);
  assert.ok(labels.includes("통합 문서를 저장하기 전에 항상 다시 계산"));
  assert.ok(labels.includes("최대 반복 횟수"));
  assert.ok(labels.includes("변화 한도값"));
  assert.ok(labels.some((label) => /^이전 버전의 .+에서 지원되는 수식 변형 제안$/.test(label)), "legacy formula variant suggestion label");
  assert.ok(labels.includes("다른 작업을 수행하면서 오류 검사"));
  assert.ok(labels.includes("오류 표시 색"));
  assert.ok(labels.includes("무시한 오류를 원래대로"));

  assert.deepEqual(
    [...panel.querySelectorAll('input[name="sheet-opt-calc-mode-radio"]')].map((el) => [el.id, el.value, el.parentElement.textContent.trim()]),
    [
      ["sheet-opt-calc-auto", "auto", "자동"],
      ["sheet-opt-calc-auto-no-table", "autoNoTable", "데이터 표만 수동"],
      ["sheet-opt-calc-manual", "manual", "수동"],
    ],
  );
  assert.equal(byId(h, "sheet-opt-calc-auto").checked, true);
  assert.equal(byId(h, "sheet-opt-calc-save").checked, true);
  assert.equal(byId(h, "sheet-opt-calc-save").disabled, true, "auto mode keeps save recalculation disabled as in the capture");
  assert.equal(byId(h, "sheet-opt-calc-iterate").checked, false);
  assert.equal(byId(h, "sheet-opt-calc-iterate-count").value, "100");
  assert.equal(byId(h, "sheet-opt-calc-iterate-delta").value, "0.001");

  for (const id of ["sheet-opt-r1c1"]) assert.equal(byId(h, id).checked, false, id + " default");
  for (const id of ["sheet-opt-formula-autocomplete", "sheet-opt-use-table-names", "sheet-opt-use-getpivotdata", "sheet-opt-suggest-legacy", "sheet-opt-errcheck-background"]) {
    assert.equal(byId(h, id).checked, true, id + " default");
  }
  assert.equal(byId(h, "sheet-opt-error-indicator-color").value, "#007c00");

  assert.deepEqual(
    RULE_IDS.map((id) => [id, byId(h, id).checked]),
    [
      ["sheet-opt-rule-eval-error", true],
      ["sheet-opt-rule-inconsistent-table", true],
      ["sheet-opt-rule-two-digit-years", true],
      ["sheet-opt-rule-number-text", true],
      ["sheet-opt-rule-inconsistent", true],
      ["sheet-opt-rule-unsupported-types", true],
      ["sheet-opt-rule-omitted", true],
      ["sheet-opt-rule-unlocked-formula", true],
      ["sheet-opt-rule-blank-refs", false],
      ["sheet-opt-rule-dv-error", true],
      ["sheet-opt-rule-misleading-formats", true],
    ],
    "capture defaults: only blank references is unchecked",
  );

  // The colour host opens the shared palette and applies a swatch to the native colour input.
  const colorHost = byId(h, "sheet-opt-error-indicator-color-host");
  h.userClick(colorHost.querySelector("[data-color-toggle]"));
  await flushAsyncTurns(2);
  assert.equal(colorHost.querySelector(".sb-hl-palette").hidden, false);
  const blue = [...colorHost.querySelectorAll(".sb-hl-palette .sb-hl-swatch")].find((sw) => sw.getAttribute("aria-label") === "#0000ff");
  assert.ok(blue, "palette has a blue swatch");
  h.userClick(blue);
  await flushAsyncTurns(2);
  assert.equal(byId(h, "sheet-opt-error-indicator-color").value, "#0000ff");
  assert.equal(colorHost.querySelector(".sb-hl-palette").hidden, true);

  // Selecting manual enables the save recalculation checkbox.
  const manual = byId(h, "sheet-opt-calc-manual");
  manual.checked = true;
  manual.dispatchEvent({ type: "change", bubbles: true });
  assert.equal(byId(h, "sheet-opt-calc-save").disabled, false);
  assert.equal(byId(h, "sheet-opt-calc-mode").value, "manual");

  // Cancel drops the draft.
  await cancel(h);
  assert.equal(h.host.__CONSORSOFFICE_SHEET_CALC_OPTIONS__.mode(), "auto");
});

test("PD-1154 SHEET formulas options persist, fail closed, and drive live calculation and error-check state on boot", async () => {
  const storage = createMemoryStorage({
    "consorsoffice.sheet-options": JSON.stringify({
      calcMode: "auto",
      calcOnSave: "no",
      calcIterate: "yes",
      calcIterateCount: 0,
      calcIterateDelta: -1,
      formulaAutocomplete: 0,
      useTableNames: "x",
      useGetPivotData: "yes",
      suggestLegacyFormulas: 1,
      backgroundErrorCheck: "no",
      errorIndicatorColor: "red",
    }),
    "consorsoffice.sheet.error-check-rules": JSON.stringify({
      evalError: "no",
      inconsistentTable: 0,
      twoDigitYears: null,
      unlockedFormula: "yes",
      blankReferences: "yes",
      extraRule: true,
    }),
  });
  const h = await openSheet({ localStorage: storage });
  await openFormulas(h);

  assert.equal(byId(h, "sheet-opt-calc-auto").checked, true);
  assert.equal(byId(h, "sheet-opt-calc-save").checked, true, "invalid calcOnSave fails closed to true");
  assert.equal(byId(h, "sheet-opt-calc-iterate").checked, false);
  assert.equal(byId(h, "sheet-opt-calc-iterate-count").value, "100");
  assert.equal(byId(h, "sheet-opt-calc-iterate-delta").value, "0.001");
  for (const id of ["sheet-opt-formula-autocomplete", "sheet-opt-use-table-names", "sheet-opt-use-getpivotdata", "sheet-opt-suggest-legacy", "sheet-opt-errcheck-background"]) {
    assert.equal(byId(h, id).checked, true, id + " fails closed to its default");
  }
  assert.equal(byId(h, "sheet-opt-error-indicator-color").value, "#007c00");
  for (const id of RULE_IDS) {
    const expected = id !== "sheet-opt-rule-blank-refs";
    assert.equal(byId(h, id).checked, expected, id + " fails closed to default");
  }

  // Change every new option, confirm, and check persistence + live state + boot restore.
  setChecked(h, "sheet-opt-calc-iterate", true);
  setVal(h, "sheet-opt-calc-iterate-count", "25");
  setVal(h, "sheet-opt-calc-iterate-delta", "0.01");
  setChecked(h, "sheet-opt-formula-autocomplete", false);
  setChecked(h, "sheet-opt-use-table-names", false);
  setChecked(h, "sheet-opt-use-getpivotdata", false);
  setChecked(h, "sheet-opt-suggest-legacy", false);
  setChecked(h, "sheet-opt-errcheck-background", false);
  setVal(h, "sheet-opt-error-indicator-color", "#112233");
  for (const id of RULE_IDS) if (id !== "sheet-opt-rule-blank-refs") setChecked(h, id, false);
  setChecked(h, "sheet-opt-rule-blank-refs", true);
  await confirm(h);

  const stored = JSON.parse(storage.getItem("consorsoffice.sheet-options"));
  assert.equal(stored.calcMode, "auto");
  assert.equal(stored.calcOnSave, true);
  assert.equal(stored.calcIterate, true);
  assert.equal(stored.calcIterateCount, 25);
  assert.equal(stored.calcIterateDelta, 0.01);
  assert.equal(stored.formulaAutocomplete, false);
  assert.equal(stored.useTableNames, false);
  assert.equal(stored.useGetPivotData, false);
  assert.equal(stored.suggestLegacyFormulas, false);
  assert.equal(stored.backgroundErrorCheck, false);
  assert.equal(stored.errorIndicatorColor, "#112233");
  assert.deepEqual(
    RULE_IDS.map((id) => [id, byId(h, id).checked]),
    RULE_IDS.map((id) => [id, id === "sheet-opt-rule-blank-refs"]),
  );
  const rulesStored = JSON.parse(storage.getItem("consorsoffice.sheet.error-check-rules"));
  assert.equal(rulesStored.evalError, false);
  assert.equal(rulesStored.blankReferences, true);
  assert.equal(rulesStored.unlockedFormula, false);
  assert.equal("extraRule" in rulesStored, false);

  const calc = h.host.__CONSORSOFFICE_SHEET_CALC_OPTIONS__.getAll();
  assert.equal(calc.mode, "auto");
  assert.equal(calc.calcOnSave, true);
  assert.equal(calc.iterate, true);
  assert.equal(calc.iterateCount, 25);
  assert.equal(calc.iterateDelta, 0.01);
  const opts = h.host.__CONSORSOFFICE_OFFICE_OPTIONS__;
  assert.equal(opts.sheetFormulaAutocomplete(), false);
  assert.equal(opts.sheetUseTableNames(), false);
  assert.equal(opts.sheetUseGetPivotData(), false);
  assert.equal(opts.sheetSuggestLegacyFormulas(), false);
  assert.equal(opts.sheetBackgroundErrorCheck(), false);
  assert.equal(opts.sheetErrorIndicatorColor(), "#112233");

  // A new window with the same storage restores the calculation options even though the mode is still auto.
  const h2 = await openSheet({ localStorage: storage });
  const calc2 = h2.host.__CONSORSOFFICE_SHEET_CALC_OPTIONS__.getAll();
  assert.equal(calc2.iterate, true);
  assert.equal(calc2.iterateCount, 25);
  assert.equal(calc2.iterateDelta, 0.01);
  assert.equal(calc2.calcOnSave, true);
  await openFormulas(h2);
  assert.equal(byId(h2, "sheet-opt-calc-iterate").checked, true);
  assert.equal(byId(h2, "sheet-opt-calc-iterate-count").value, "25");
  assert.equal(byId(h2, "sheet-opt-calc-iterate-delta").value, "0.01");
  assert.equal(byId(h2, "sheet-opt-error-indicator-color").value, "#112233");
  assert.equal(byId(h2, "sheet-opt-rule-blank-refs").checked, true);
});

test("PD-1154 error-check rules scan all 11 kinds and the background error indicator follows the color and toggle", async () => {
  const h = await openSheet();
  const api = h.host.__CONSORSOFFICE_SHEET_ERROR_CHECK__;
  const gridUtils = h.host.__CONSORSOFFICE_SHEET_GRID_UTILS__;
  const parseRef = gridUtils.parseRef;
  const refOf = (r, c) => gridUtils.refOf(r, c);
  const table = { name: "표1", range: "A10:B14", header: true, totals: false, columns: ["가", "값"] };
  const [a, b] = table.range.split(":").map(parseRef);
  const tableBox = () => ({ range: table.range, r1: a.row, c1: a.col, r2: b.row, c2: b.col });
  const dv = { r: "B2", t: "list", a: "빨강,파랑" };
  const ctx = {
    sheet: "Sheet1",
    tables: [table],
    tableBox,
    refOf,
    protected: true,
    validationAt: (ref) => (ref === "B2" ? dv : null),
    listItems: () => ["빨강", "파랑"],
  };
  const map = {
    A1: { value: "#DIV/0!", formula: "=1/0" },
    B1: { value: "123", t: "s" },
    B2: { value: "초록" },
    C1: { value: "2", formula: "=1+1", style: { unlocked: true } },
    D1: { value: "x", t: "weirdType" },
    E1: { value: "2024-01-02", t: "d", style: { numFmt: "yy-mm-dd" } },
    G1: { value: "5", style: { numFmt: "#,##0" } },
    H1: { value: "5", formula: "=G1", style: { numFmt: "0.00" } },
    J1: { value: "1", formula: "=Z9" },
    A11: { value: "1" }, B11: { value: "2", formula: "=A11*2" },
    A12: { value: "2" }, B12: { value: "4", formula: "=A12*2" },
    A13: { value: "3" }, B13: { value: "9", formula: "=A13*3" },
    A14: { value: "4" }, B14: { value: "12", formula: "=A14*3" },
  };

  const defaults = api.loadRules();
  assert.equal(defaults.unlockedFormula, true);
  assert.equal(defaults.blankReferences, false);
  const base = api.scan(map, parseRef, new Set(), { ...defaults, inconsistent: false }, ctx);
  const byRef = Object.fromEntries(base.errors.map((e) => [e.ref, e.error]));
  assert.equal(byRef.A1, "#DIV/0!");
  assert.equal(byRef.B1, "텍스트로 저장된 숫자");
  assert.equal(byRef.B2, "표 데이터 유효성 오류");
  assert.equal(byRef.C1, "수식을 포함한 셀 잠그지 않음");
  assert.equal(byRef.D1, "새로운 고칠 수 없는 데이터 형식이 있는 셀");
  assert.equal(byRef.E1, "2자리로 표시된 연도가 있는 셀");
  assert.equal(byRef.H1, "잘못된 숫자 형식");
  assert.equal(byRef.J1, undefined, "blank references are off by default");
  assert.equal(byRef.B13, "한 표에서 다른 계산된 열 수식이 사용된 셀 표시");
  assert.equal(byRef.B14, "한 표에서 다른 계산된 열 수식이 사용된 셀 표시");
  assert.equal(byRef.B11, undefined, "the majority table formula is not flagged");
  const withBlank = api.scan(map, parseRef, new Set(), { ...defaults, inconsistent: false, blankReferences: true }, ctx);
  assert.equal(withBlank.errors.find((e) => e.ref === "J1")?.error, "빈 셀을 참조하는 수식 사용");
  const inconsistent = api.scan(
    { C2: { value: "3", formula: "=1+2" }, C3: { value: "3", formula: "=1+2" }, C4: { value: "9", formula: "=4+5" } },
    parseRef,
    new Set(),
    defaults,
  );
  assert.deepEqual(inconsistent.errors.map((e) => [e.ref, e.error]), [["C4", "일관성 없는 수식"]]);
  const onlyTableOff = api.scan(map, parseRef, new Set(), { ...defaults, inconsistentTable: false }, ctx);
  assert.equal(onlyTableOff.errors.some((e) => e.error === "한 표에서 다른 계산된 열 수식이 사용된 셀 표시"), false);

  // Indicator function and grid markers.
  assert.equal(api.indicatorOf("Sheet1", "A1", map.A1), "#007c00");
  assert.equal(api.indicatorOf("Sheet1", "B1", map.B1), "#007c00");
  assert.equal(api.indicatorOf("Sheet1", "D1", map.D1), "#007c00");
  assert.equal(api.indicatorOf("Sheet1", "E1", map.E1), "#007c00");
  assert.equal(api.indicatorOf("Sheet1", "G1", map.G1), "");

  await openFormulas(h);
  setVal(h, "sheet-opt-error-indicator-color", "#ff8800");
  await confirm(h);
  assert.equal(api.indicatorOf("Sheet1", "A1", map.A1), "#ff8800");
  await openFormulas(h);
  setChecked(h, "sheet-opt-errcheck-background", false);
  await confirm(h);
  assert.equal(api.indicatorOf("Sheet1", "A1", map.A1), "", "turning off background checking clears the indicator");
  await openFormulas(h);
  assert.equal(byId(h, "sheet-opt-errcheck-background").checked, false);
  assert.equal(byId(h, "sheet-opt-error-indicator-color").value, "#ff8800");
});

test("PD-1154 error-check dialog scans the workbook with the saved rules and the options reset button clears ignored errors", async () => {
  const h = await openSheet();
  await pickFile(h.document, makeFixtureFile("formulas.xlsx", FIXTURE));
  await flushAsyncTurns(12);

  cell(h, "A1").focus();
  h.userClick(act(h, "error-check"));
  await flushAsyncTurns(8);
  const collect = () => {
    const kinds = [];
    for (let i = 0; i < 20; i += 1) {
      const kind = byId(h, "sheet-errcheck-kind").textContent;
      if (!kind || kinds.includes(kind)) break;
      kinds.push(kind);
      h.userClick(byId(h, "btn-sheet-errcheck-next"));
    }
    return kinds;
  };
  const first = collect();
  for (const kind of ["#DIV/0!", "텍스트로 저장된 숫자", "2자리로 표시된 연도가 있는 셀", "잘못된 숫자 형식", "표 데이터 유효성 오류", "수식을 포함한 셀 잠그지 않음"]) {
    assert.ok(first.includes(kind), `default rules find ${kind}: ${first.join(",")}`);
  }

  // Ignore one error through the dialog, then reset through the options tab.
  h.userClick(byId(h, "btn-sheet-errcheck-ignore"));
  await flushAsyncTurns(4);
  const layout = h.host.__CONSORSOFFICE_SHEET_LAYOUT__;
  assert.ok(layout.ignoredErrorsOf("Sheet1").length >= 1);
  h.userClick(h.document.querySelector("#sheet-errcheck-dialog .dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(3);

  await openFormulas(h);
  for (const id of ["sheet-opt-rule-number-text", "sheet-opt-rule-two-digit-years", "sheet-opt-rule-misleading-formats", "sheet-opt-rule-dv-error", "sheet-opt-rule-unlocked-formula"]) {
    setChecked(h, id, false);
  }
  h.userClick(byId(h, "btn-sheet-opt-reset-ignored"));
  await flushAsyncTurns(4);
  assert.deepEqual(layout.ignoredErrorsOf("Sheet1"), [], "reset ignored errors clears the sheet layout");
  assert.equal(byId(h, "status-command-feedback").textContent, "무시한 오류를 원래대로 되돌렸습니다");
  await confirm(h);

  cell(h, "A1").focus();
  h.userClick(act(h, "error-check"));
  await flushAsyncTurns(8);
  const second = collect();
  assert.ok(second.includes("#DIV/0!"), "remaining rule still reports");
  for (const kind of ["텍스트로 저장된 숫자", "2자리로 표시된 연도가 있는 셀", "잘못된 숫자 형식", "표 데이터 유효성 오류", "수식을 포함한 셀 잠그지 않음"]) {
    assert.equal(second.includes(kind), false, `disabled rule ${kind} is no longer reported: ${second.join(",")}`);
  }
});

test("PD-1154 formula AutoComplete offers functions and table names, follows the three formula-working options, and hides on Escape", async () => {
  const h = await openSheet();
  const layout = h.host.__CONSORSOFFICE_SHEET_LAYOUT__;
  layout.setTables("Sheet1", [{ name: "Table1", range: "A1:B4", header: true, totals: false, columns: ["이름", "값"] }]);
  const input = byId(h, "formula-input");
  const box = byId(h, "sheet-fn-autocomplete");
  const type = (text) => {
    input.value = text;
    input.dispatchEvent({ type: "input", bubbles: true });
    return flushAsyncTurns(3);
  };
  const items = () => [...box.querySelectorAll(".sheet-fn-autocomplete-item")].map((b) => [b.textContent, b.dataset.fnSuggestKind]);

  await type("=SU");
  const su = items();
  assert.equal(box.hidden, false);
  assert.ok(su.some(([name]) => name === "SUM"), "SUM is suggested: " + JSON.stringify(su));
  assert.ok(su.some(([name]) => name === "SUMIF"), "SUMIF is suggested");
  input.dispatchEvent({ type: "keydown", key: "ArrowDown", target: input });
  input.dispatchEvent({ type: "keydown", key: "Enter", target: input });
  await flushAsyncTurns(2);
  assert.equal(box.hidden, true);
  assert.equal(input.value, "=SUM", "Enter accepts the highlighted suggestion: " + input.value);

  await type("=Ta");
  const tableItems = items();
  assert.ok(tableItems.some(([name, kind]) => name === "Table1" && kind === "table"), "table name is offered: " + JSON.stringify(tableItems));
  box.querySelector('[data-fn-suggest="Table1"]').click();
  await flushAsyncTurns(2);
  assert.equal(input.value, "=Table1");

  await type("=CONCA");
  assert.ok(items().some(([name]) => name === "CONCATENATE"), "compatibility function is suggested by default");
  input.dispatchEvent({ type: "keydown", key: "Escape", target: input });
  await flushAsyncTurns(2);
  assert.equal(box.hidden, true, "Escape hides the list");

  await openFormulas(h);
  setChecked(h, "sheet-opt-suggest-legacy", false);
  setChecked(h, "sheet-opt-use-table-names", false);
  await confirm(h);
  await type("=Ta");
  assert.equal(items().some(([, kind]) => kind === "table"), false, "table names are not offered when the option is off");
  await type("=CONCA");
  assert.equal(items().some(([name]) => name === "CONCATENATE"), false);
  assert.ok(items().some(([name]) => name === "CONCAT"), "non-legacy function still offered");

  await openFormulas(h);
  setChecked(h, "sheet-opt-formula-autocomplete", false);
  await confirm(h);
  await type("=SU");
  assert.equal(box.hidden, true, "turning the option off hides the list");
  await openFormulas(h);
  setChecked(h, "sheet-opt-formula-autocomplete", true);
  await confirm(h);
  await type("=SU");
  assert.equal(box.hidden, false, "turning the option back on restores it");
});

test("PD-1154 turning off table names writes plain A1 references when pointing at a table column", async () => {
  const h = await openSheet();
  const layout = h.host.__CONSORSOFFICE_SHEET_LAYOUT__;
  layout.setTables("Sheet1", [{ name: "표일", range: "A1:B4", header: true, totals: false, columns: ["이름", "값"] }]);
  const key = (el, k) => el.dispatchEvent({ type: "keydown", key: k, target: el });
  const typeText = (el, text) => {
    for (const ch of text) {
      key(el, ch);
      el.dispatchEvent({ type: "beforeinput", inputType: "insertText", data: ch, target: el });
      el.textContent += ch;
      el.dispatchEvent({ type: "input", inputType: "insertText", data: ch, target: el });
    }
  };
  const press = (ref) => {
    const td = cell(h, ref);
    return td.dispatchEvent({ type: "mousedown", target: td, button: 0 });
  };
  const over = (ref) => {
    const td = cell(h, ref);
    td.dispatchEvent({ type: "mouseover", target: td });
  };
  const release = (ref) => {
    const td = cell(h, ref);
    td.dispatchEvent({ type: "mouseup", target: td });
  };

  const h10 = cell(h, "H10");
  h10.focus();
  typeText(h10, "=SUM(");
  assert.equal(press("B2"), false, "the press is kept in the cell being edited");
  over("B4");
  release("B4");
  assert.equal(h10.textContent, "=SUM(표일[값]", "table names on writes the structured reference");
  h10.dispatchEvent({ type: "keydown", key: "Escape", target: h10 });
  await flushAsyncTurns(4);

  await openFormulas(h);
  setChecked(h, "sheet-opt-use-table-names", false);
  await confirm(h);

  const h11 = cell(h, "H11");
  h11.focus();
  typeText(h11, "=SUM(");
  assert.equal(press("B2"), false, "the press is kept in the cell being edited");
  over("B4");
  release("B4");
  assert.equal(h11.textContent, "=SUM(B2:B4", "table names off writes the plain A1 range");
  h11.dispatchEvent({ type: "keydown", key: "Escape", target: h11 });
  await flushAsyncTurns(4);
});
