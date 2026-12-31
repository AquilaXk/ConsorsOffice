import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";

// Pivot table alternative text schema (PD-1175): fail-closed normalization and preservation
// through the page's pivot JSON contract (`options.altTitle` / `options.altDescription`).

const UI = (name) => fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url));
const env = {};
loadUiModule(UI("sheet-rules.js"), env);
loadUiModule(UI("sheet-pivot-model.js"), env);
const model = env.__CONSORSOFFICE_SHEET_PIVOT_MODEL__;

const pivot = (extra = {}) => ({
  name: "피벗1",
  cacheId: 1,
  sourceSheet: "Sheet1",
  sourceRange: "A1:B3",
  hasHeader: true,
  location: "D1:E4",
  fieldNames: ["지역", "매출"],
  rowFields: [0],
  colFields: [],
  filterFields: [],
  valueFields: [{ col: 1, agg: "sum", name: "합계: 매출" }],
  filters: [],
  slicers: [],
  ...extra,
});

test("PD-1175 pivot alt text normalizes fail-closed within UI input limits and UTF-8 byte bounds", () => {
  const normalized = model.normalizePivotOptions({
    altTitle: "  지역별 매출  ",
    altDescription: "지역별 매출 요약입니다.\n둘째 줄",
  });
  assert.equal(normalized.altTitle, "지역별 매출");
  assert.equal(normalized.altDescription, "지역별 매출 요약입니다.\n둘째 줄");

  assert.deepEqual(model.normalizePivotOptions(null), model.PIVOT_OPTIONS_DEFAULTS);
  assert.deepEqual(model.normalizePivotOptions([]), model.PIVOT_OPTIONS_DEFAULTS);
  assert.equal(model.normalizePivotOptions({ altTitle: 7 }).altTitle, "");
  assert.equal(model.normalizePivotOptions({ altTitle: "a\u0001b" }).altTitle, "");
  assert.equal(model.normalizePivotOptions({ altDescription: "a\u007fb" }).altDescription, "");

  const longTitle = model.normalizePivotOptions({ altTitle: "가".repeat(400) }).altTitle;
  const longDescription = model.normalizePivotOptions({ altDescription: "가".repeat(5000) }).altDescription;
  assert.equal(Array.from(longTitle).length, 255);
  assert.equal(Array.from(longDescription).length, 4096);
  assert.ok(Buffer.byteLength(longTitle, "utf8") <= 1024);
  assert.ok(Buffer.byteLength(longDescription, "utf8") <= 16384);
  assert.ok(Buffer.byteLength("😀".repeat(255), "utf8") <= 1024);
  assert.ok(Buffer.byteLength("😀".repeat(4096), "utf8") <= 16384);
});

test("PD-1175 pivotsFromJson preserves alt text options and omits absent options", () => {
  const withoutOptions = model.pivotsFromJson([pivot()]);
  assert.equal("options" in withoutOptions[0], false);

  const withOptions = model.pivotsFromJson([
    pivot({
      options: {
        altTitle: "지역별 매출",
        altDescription: "지역별 매출 요약입니다.\n둘째 줄",
        indent: "bad",
      },
    }),
  ]);
  assert.deepEqual(withOptions[0].options, {
    altTitle: "지역별 매출",
    altDescription: "지역별 매출 요약입니다.\n둘째 줄",
  });
  assert.equal(withOptions[0].name, "피벗1");
  assert.equal(withOptions[0].location, "D1:E4");

  const hostile = model.pivotsFromJson([
    pivot({ options: { altTitle: 7, altDescription: "a\u0001b" } }),
  ]);
  assert.deepEqual(hostile[0].options, { altTitle: "", altDescription: "" });
});
