import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { analyzeUnitBoundaries, UNIT_BOUNDARY_MIN_CLEARANCE_PX, UNIT_BOUNDARY_TOLERANCE_PX } from "./webkit-dom/unit-stepper.mjs";

// PD-1162 follow-up: HWP 문단 모양 .ps-dialog unit labels must stay inside the nearest group/dialog border and
// every non-scrollable overflow clip chain. The runtime guard must catch the original 들여쓰기(A) pt clip and the
// 4-tab audit must keep measuring it.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

const UNIT_STEPPER = read("scripts/webkit-dom/unit-stepper.mjs");
const AUDIT_BOX = read("scripts/webkit-dom/audit-box-width.mjs");
const AUDIT_TRUNCATION = read("scripts/webkit-dom/audit-truncation.mjs");
const BOX_WIDTH = read("scripts/webkit-dom/box-width.mjs");
const NUMBER_STEPPER = read("apps/hwp-studio/src/ui/number-stepper.ts");
const PARA_SHAPE = read("apps/hwp-studio/src/upstream/ui/para-shape-dialog.ts");
const TAB_BUILDERS = read("apps/hwp-studio/src/upstream/ui/para-shape-tab-builders.ts");
const HWP_OVERRIDES = read("apps/hwp-studio/src/eo-overrides.css");
const POLICY = read("docs/policy-decisions.md");
const DESIGN_SYSTEM = read("docs/design-system.md");
const WEIGHTS = JSON.parse(read("scripts/node-test-weights.json"));

const item = (overrides = {}) => {
  const base = {
    name: "span.dialog-unit",
    text: "pt",
    context: { row: "들여쓰기(A)", group: "첫 줄" },
    unit: { left: 700, right: 712, top: 200, bottom: 215, width: 12, height: 15 },
    unitText: { left: 700, right: 711, top: 202, bottom: 213, width: 11, height: 11, lines: 1, found: true },
    boundary: {
      name: "fieldset.cs-fieldset", kind: "group", title: "첫 줄",
      inner: { left: 600, right: 716, top: 180, bottom: 230 },
    },
    clip: { name: "div.dialog-body[auto/auto]", inner: { left: 610, right: 715, top: 190, bottom: 220 } },
  };
  return { ...base, ...overrides };
};

test("PD-1162 unit-boundary analyzer accepts contained labels and catches overflow, clip and touch", () => {
  assert.equal(UNIT_BOUNDARY_TOLERANCE_PX, 0.5);
  assert.equal(UNIT_BOUNDARY_MIN_CLEARANCE_PX, 1);
  assert.deepEqual(analyzeUnitBoundaries("hwp:format:para-shape:basic", [item()], {}), []);

  const overflow = analyzeUnitBoundaries("hwp:format:para-shape:basic", [item({
    unitText: { left: 700, right: 718, top: 202, bottom: 213, width: 18, height: 11, lines: 1, found: true },
  })], {});
  assert.deepEqual(overflow.map((v) => v.rule), ["overflow"]);
  assert.match(overflow[0].key, /들여쓰기\(A\)/);
  assert.match(overflow[0].message, /crosses fieldset\.cs-fieldset \(첫 줄\) inner box/);

  const clipped = analyzeUnitBoundaries("hwp:format:para-shape:basic", [item({
    boundary: { name: "fieldset.cs-fieldset", kind: "group", title: "첫 줄", inner: { left: 600, right: 720, top: 180, bottom: 230 } },
    unitText: { left: 700, right: 716, top: 202, bottom: 213, width: 16, height: 11, lines: 1, found: true },
  })], {});
  assert.deepEqual(clipped.map((v) => v.rule), ["clip"]);
  assert.match(clipped[0].message, /is clipped by div\.dialog-body/);

  const touching = analyzeUnitBoundaries("hwp:format:para-shape:basic", [item({
    boundary: { name: "fieldset.cs-fieldset", kind: "group", title: "첫 줄", inner: { left: 600, right: 711.4, top: 180, bottom: 230 } },
    clip: null,
  })], {});
  assert.deepEqual(touching.map((v) => v.rule), ["touch"]);
  assert.match(touching[0].message, /at least 1px/);

  const both = analyzeUnitBoundaries("hwp:format:para-shape:basic", [item({
    unitText: { left: 700, right: 718, top: 202, bottom: 213, width: 18, height: 11, lines: 1, found: true },
    clip: { name: "div.dialog-body[auto/auto]", inner: { left: 610, right: 715, top: 190, bottom: 220 } },
  })], {});
  assert.deepEqual(both.map((v) => v.rule), ["overflow"]);
});

test("PD-1162 runtime collector only treats hidden/clip overflow as clipping and ignores display:contents wrappers", () => {
  assert.match(UNIT_STEPPER, /PD-1162/);
  assert.match(UNIT_STEPPER, /export function collectUnitBoundaries/);
  assert.match(UNIT_STEPPER, /export function analyzeUnitBoundaries/);
  assert.match(UNIT_STEPPER, /const clipX = ox === "hidden" \|\| ox === "clip";/);
  assert.match(UNIT_STEPPER, /const clipY = oy === "hidden" \|\| oy === "clip";/);
  assert.match(UNIT_STEPPER, /style\.display !== "contents" && box\.width > 0 && box\.height > 0/);
  assert.match(UNIT_STEPPER, /\.hwp-unit-field/);
  assert.match(UNIT_STEPPER, /__visible_hwp_dialog__/);
});

test("PD-1162 paragraph shape enhancement and CSS remove the label clip without literal widths", () => {
  assert.match(NUMBER_STEPPER, /function enhanceUnitDialog\(dialog: Element, classifyCombos: boolean\)/);
  assert.match(NUMBER_STEPPER, /export function enhanceParaShapeDialog\(dialog: Element\)/);
  assert.match(NUMBER_STEPPER, /root\.querySelectorAll\('\.ps-dialog'\)\.forEach\(enhanceParaShapeDialog\)/);
  assert.match(NUMBER_STEPPER, /prev\.classList\.contains\('dialog-label'\) \|\| prev\.classList\.contains\('ps-inline-label'\)/);
  assert.doesNotMatch(PARA_SHAPE, /vaLabel\.style\.marginRight\s*=\s*'8px'/);
  assert.doesNotMatch(TAB_BUILDERS, /style\.width\s*=\s*'(?:80|55)px'/);
  assert.match(TAB_BUILDERS, /changeBtn\.className = 'dialog-btn ps-tab-change-btn'/);
  assert.match(TAB_BUILDERS, /tabFillSelect\.className = 'dialog-select ps-fill-select'/);
  assert.match(HWP_OVERRIDES, /\.ps-dialog \.dialog-row > \.dialog-label,\s*\.ps-dialog \.ps-spacing-cell \.dialog-label,\s*\.ps-dialog \.ps-spacing-row-label \{[^}]*flex: 0 0 62px;[^}]*width: 62px;[^}]*min-width: 62px;[^}]*text-align: right;[^}]*white-space: nowrap;[^}]*\}/s);
  assert.match(HWP_OVERRIDES, /\.ps-dialog \.dialog-section \{\s*padding: 10px 8px;\s*\}/);
  assert.match(HWP_OVERRIDES, /\.ps-dialog \.ps-spacing-cell \{\s*gap: var\(--label-control-gap\);\s*\}/);
  assert.match(HWP_OVERRIDES, /\.ps-dialog \.ps-tab-change-btn \{\s*width: var\(--button-width-md\);\s*min-width: var\(--button-width-md\);\s*\}/);
  assert.match(HWP_OVERRIDES, /\.ps-dialog \.custom-select\.ps-fill-select \{\s*width: var\(--control-width-lg\);\s*\}/);
  assert.match(HWP_OVERRIDES, /\.ps-dialog \.hwp-unit-field \.hwp-unit-box > \.dialog-unit \{\s*font-size: var\(--font-size-xs\);\s*\}/);
});

test("PD-1162 audits wire the unit-boundary guard and measure all four paragraph shape tabs", () => {
  for (const [name, source] of [["audit-box-width.mjs", AUDIT_BOX], ["audit-truncation.mjs", AUDIT_TRUNCATION]]) {
    assert.match(source, /analyzeUnitBoundaries/, name);
    assert.match(source, /collectUnitBoundaries/, name);
    assert.match(source, /UNIT_BOUNDARY_MIN_CLEARANCE_PX/, name);
    assert.match(source, /format:para-shape/, name);
    for (const tab of ["basic", "extended", "tabStops", "borderFill"]) {
      assert.match(source, new RegExp(`\\["${tab}", "[^"]+"\\]`), `${name}: ${tab} tab`);
    }
  }
  assert.match(AUDIT_BOX, /unitBoundaryItems/);
  assert.match(AUDIT_BOX, /unitBoundaryViolations/);
  assert.match(AUDIT_TRUNCATION, /unitBoundaryViolations/);
  assert.match(AUDIT_TRUNCATION, /HWP_FULL_GUARD_CMDS = new Set\(\[[\s\S]*?"format:para-shape"[\s\S]*?\]\)/);
  assert.match(BOX_WIDTH, /boxIndex: items\.indexOf\(best\.item\)/);
  assert.match(BOX_WIDTH, /const item = items\[label\.boxIndex\];/);
});

test("PD-1162 policy, design system and weights register the paragraph-unit guard", () => {
  assert.match(POLICY, /^## PD-1162: /m);
  assert.match(POLICY, /- \*\*Decision \(`PD-1162`\)\*\*/);
  assert.match(POLICY, /scripts\/test-webui-hwp-paragraph-unit-pd1162\.mjs/);
  assert.match(POLICY, /scripts\/webkit-dom\/unit-stepper\.mjs/);
  assert.match(POLICY, /\.scratch\/report-hwp-paragraph-unit-clip\.md/);
  assert.match(DESIGN_SYSTEM, /PD-1162/);
  assert.match(DESIGN_SYSTEM, /collectUnitBoundaries/);
  assert.match(DESIGN_SYSTEM, /overflow:hidden\|clip/);
  assert.ok(Number.isFinite(WEIGHTS["test-webui-hwp-paragraph-unit-pd1162.mjs"]) && WEIGHTS["test-webui-hwp-paragraph-unit-pd1162.mjs"] >= 1);
});
