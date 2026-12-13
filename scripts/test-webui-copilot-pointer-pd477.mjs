import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";

// Copilot real-pointer actuation extended to conditional formatting, pivot table, and filter dialogs (PD-433 · PD-477).

async function createSheetPlannerHarness(cells = {}) {
  const h = await createWorkspaceHarness();
  switchModule(h.document, "SHEET");
  await flushAsyncTurns(10);
  const sc = {
    snapshotDomSheetCells: () => cells,
    getSelectionRange: () => ({ r1: 1, c1: 1, r2: 4, c2: 2 }),
  };
  const planner = h.host.__EASYOFFICE_COPILOT_REAL_SHEET__.createSheetPlanner({
    document: h.document,
    getActiveSheetName: () => "Sheet1",
    getSheetController: () => sc,
  });
  return { ...h, planner };
}

test("PD-477: sheet real planner actuates #sheet-cf-dialog for conditional formatting presets and fails closed on invalid inputs", async () => {
  const { planner, host } = await createSheetPlannerHarness();

  assert.equal(planner.supports({ op: "sheet.cond_format", range: "B2:B5", preset: "greaterThan", value1: "100", fill: "#d9ead3", color: "#274e13" }), 3);
  assert.equal(planner.supports({ op: "sheet.cond_format", range: "B2:B5", preset: "dataBar" }), 3);
  assert.equal(planner.supports({ op: "sheet.cond_format", range: "B2:B5", preset: "colorScale" }), 3);
  assert.equal(planner.supports({ op: "sheet.cond_format", range: "B2:B5", preset: "iconSet" }), 3);
  assert.equal(planner.supports({ op: "sheet.cond_format", range: "B2:B5", preset: "textContains", value1: "완료" }), 3);
  assert.equal(planner.supports({ op: "sheet.cond_format", range: "B2:B5", preset: "top10", value1: "5" }), 3);
  assert.equal(planner.supports({ op: "sheet.cond_format", range: "B2:B5", preset: "belowAverage" }), 3);
  assert.equal(planner.supports({ op: "sheet.cond_format", range: "B2:B5", preset: "duplicateValues" }), 3);
  assert.equal(planner.supports({ op: "sheet.cond_format", range: "B2:B5", preset: "expression", value1: "=B2>0" }), 3);

  // Fail-closed rejections fall back to internal path.
  assert.equal(planner.supports({ op: "sheet.cond_format", sheet: "Sheet2", range: "B2:B5", preset: "greaterThan", value1: "10" }), 0);
  assert.equal(planner.supports({ op: "sheet.cond_format", range: "B2:B5", preset: "unsupportedPreset" }), 0);
  assert.equal(planner.supports({ op: "sheet.cond_format", range: "B2:B5", preset: "greaterThan", fill: "invalid" }), 0);
  assert.equal(planner.supports({ op: "sheet.cond_format", range: "A1:Z50", preset: "greaterThan" }), 0, "over MAX_CF_CELLS falls back");

  for (const op of [
    { op: "sheet.cond_format", range: "B2:B5", preset: "between", value1: "10", value2: "50", fill: "#fff2cc", color: "#7f6000" },
    { op: "sheet.cond_format", range: "B2:B5", preset: "textContains", value1: "합계" },
    { op: "sheet.cond_format", range: "B2:B5", preset: "dataBar", fill: "#638ec6" },
    { op: "sheet.cond_format", range: "B2:B5", preset: "iconSet" },
  ]) {
    const plan = planner.plan(op);
    assert.ok(plan, `plan produced for ${op.preset}`);
    assert.ok(plan.steps.some((s) => s.label === "조건부 서식"));
    assert.ok(plan.steps.some((s) => s.label === "조건부 서식 적용"));
    assert.ok(plan.steps.some((s) => s.label === "조건부 서식 닫기"));
    for (const step of plan.steps) {
      if (typeof step.find === "function") {
        assert.ok(step.find(), `CF step '${step.label}' (${op.preset}) resolves a real DOM element`);
      }
    }
  }

  // Protected sheet refuses real UI path.
  const prevProtect = host.__EASYOFFICE_SHEET_PROTECT__;
  host.__EASYOFFICE_SHEET_PROTECT__ = { isOn: () => true };
  assert.equal(planner.supports({ op: "sheet.cond_format", range: "B2:B5", preset: "greaterThan", value1: "10" }), 0);
  host.__EASYOFFICE_SHEET_PROTECT__ = prevProtect;
});

test("PD-477: sheet real planner actuates #sheet-pivot-dialog and falls back for explicit destination or unresolvable fields", async () => {
  const cells = {
    A1: { value: "부서" },
    B1: { value: "분기" },
    C1: { value: "매출" },
    A2: { value: "영업" },
    B2: { value: "1분기" },
    C2: { value: "120" },
  };
  const { planner } = await createSheetPlannerHarness(cells);

  assert.equal(planner.supports({ op: "sheet.pivot", sourceRange: "A1:C2", rowField: "부서", colField: "분기", valueField: "매출", agg: "sum" }), 3);
  assert.equal(planner.supports({ op: "sheet.pivot", sourceRange: "A1:C2", rowFields: ["부서", "분기"], valueField: "매출", agg: "sum" }), 3);
  assert.equal(planner.supports({ op: "sheet.pivot", sourceRange: "A1:C2", rowFields: ["부서", "분기", "매출"], valueField: "매출" }), 0, "over 2 rowFields falls back");
  assert.equal(planner.supports({ op: "sheet.pivot", sourceRange: "A1:C2", rowField: "부서", hasHeader: false }), 0, "headerless pivot falls back");
  assert.equal(planner.supports({ op: "sheet.pivot", sourceRange: "A1:C2", rowField: "부서", valueField: "매출", destCell: "E1" }), 0, "explicit destCell uses internal path");
  assert.equal(planner.supports({ op: "sheet.pivot", sourceRange: "A1:C2", rowField: "부서", valueField: "매출", destSheet: "Summary" }), 0, "explicit destSheet uses internal path");
  assert.equal(planner.supports({ op: "sheet.pivot", sourceRange: "A1:C2", rowField: "없는열", valueField: "매출" }), 0, "unknown column falls back");
  assert.equal(planner.supports({ op: "sheet.pivot", sourceRange: "A1:C2", rowField: "부서", valueField: "매출", agg: "median" }), 0, "unsupported agg falls back");

  // Default valueField matches executeSheetPivot / sheet-pivot-ui (last column index = 2).
  const defaultValPlan = planner.plan({ op: "sheet.pivot", sourceRange: "A1:C2", rowField: "부서" });
  assert.ok(defaultValPlan.steps.some((s) => s.label === "값 필드" && s.value === "2"));

  const plan = planner.plan({ op: "sheet.pivot", sourceRange: "A1:C2", rowField: "부서", colField: "분기", valueField: "매출", agg: "average" });
  assert.ok(plan);
  assert.ok(plan.steps.some((s) => s.label === "피벗 테이블"));
  assert.ok(plan.steps.some((s) => s.label === "행 필드" && s.value === "0"));
  assert.ok(plan.steps.some((s) => s.label === "열 필드" && s.value === "1"));
  assert.ok(plan.steps.some((s) => s.label === "값 필드" && s.value === "2"));
  assert.ok(plan.steps.some((s) => s.label === "집계 함수" && s.value === "average"));
  assert.ok(plan.steps.some((s) => s.label === "피벗 테이블 만들기"));
  for (const step of plan.steps) {
    if (typeof step.find === "function") {
      assert.ok(step.find(), `Pivot step '${step.label}' resolves a real DOM element`);
    }
  }
});

test("PD-477: sheet real planner actuates filter toggle, custom filter dialog, and clear_filter", async () => {
  const { planner, host } = await createSheetPlannerHarness();

  // Filter without query toggles AutoFilter on the range.
  assert.equal(planner.supports({ op: "sheet.sort_filter", action: "filter", range: "A1:C5" }), 2);
  const togglePlan = planner.plan({ op: "sheet.sort_filter", action: "filter", range: "A1:C5" });
  assert.ok(togglePlan.steps.some((s) => s.label === "필터 설정"));

  // Filter with query opens panel via Alt+ArrowDown (`mods.alt === true`, matching copilot-actuator.js) and fills #sheet-filter-dialog.
  assert.equal(planner.supports({ op: "sheet.sort_filter", action: "filter", range: "A1:C5", colOffset: 1, query: "서울" }), 4);
  const queryPlan = planner.plan({ op: "sheet.sort_filter", action: "filter", range: "A1:C5", colOffset: 1, query: "서울" });
  assert.ok(queryPlan.steps.some((s) => s.act === "key" && s.key === "ArrowDown" && s.mods?.alt === true));
  assert.ok(queryPlan.steps.some((s) => s.label === "조건 필터"));
  assert.ok(queryPlan.steps.some((s) => s.label === "필터 조건 (포함)" && s.value === "contains"));
  assert.ok(queryPlan.steps.some((s) => s.label === "필터 값" && s.value === "서울"));
  assert.ok(queryPlan.steps.some((s) => s.label === "필터 적용"));
  for (const step of queryPlan.steps) {
    if (typeof step.find === "function") {
      assert.ok(step.find(), `Filter step '${step.label}' resolves a real DOM element`);
    }
  }

  // Hostile query with control characters or over 255 chars fails closed.
  assert.equal(planner.supports({ op: "sheet.sort_filter", action: "filter", range: "A1:C5", query: "bad\u0007" }), 0);
  assert.equal(planner.supports({ op: "sheet.sort_filter", action: "filter", range: "A1:C5", query: "a".repeat(256) }), 0);

  // clear_filter is supported only when a filter is active.
  assert.equal(planner.supports({ op: "sheet.sort_filter", action: "clear_filter", range: "A1:C5" }), 0);
  host.__EASYOFFICE_SHEET_LAYOUT__.setFilter("Sheet1", { range: { r1: 1, c1: 1, r2: 5, c2: 3 }, columns: [{ col: 2, op: "contains", text: "서울" }], hidden: [] });
  assert.equal(planner.supports({ op: "sheet.sort_filter", action: "clear_filter", range: "A1:C5" }), 2);
  const clearPlan = planner.plan({ op: "sheet.sort_filter", action: "clear_filter", range: "A1:C5" });
  assert.ok(clearPlan.steps.some((s) => s.label === "필터 지우기"));
  assert.ok(clearPlan.steps.some((s) => s.label === "필터 해제"));
  for (const step of clearPlan.steps) {
    if (typeof step.find === "function") {
      assert.ok(step.find(), `Clear-filter step '${step.label}' resolves a real DOM element`);
    }
  }
});
