// PD-1206: runtime alignment guard for HWP object-property dialogs. The analyzer rejects a label whose
// control wrapped to another line, a label gap/centre drift, and a box start x that leaves the shared
// label column line. The WebKit step runs the same collector/analyzer against the real dialogs.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import {
  HWP_ALIGN_TOLERANCE_PX,
  HWP_LABEL_GAP_TOLERANCE_PX,
  analyzeHwpDialogAlignment,
  collectHwpDialogAlignment,
} from "./webkit-dom/hwp-object-props-align.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const read = (rel) => readText(path.join(REPO, rel));
const TOKENS = { labelGap: 8, tolerance: HWP_ALIGN_TOLERANCE_PX, gapTolerance: HWP_LABEL_GAP_TOLERANCE_PX };

const rect = (left, top, width, height) => ({
  left, right: left + width, top, bottom: top + height, width, height,
  centerX: left + width / 2, centerY: top + height / 2,
});
const pair = ({ label, labelBox, controlBox, kind = "input", name = "input.dialog-input", subId = -1, row = { index: 0, cls: "dialog-row" }, gap, centerDelta, topDelta }) => ({
  label,
  labelBox,
  control: { name, kind, box: controlBox },
  gap: gap ?? Math.round((controlBox.left - labelBox.right) * 100) / 100,
  centerDelta: centerDelta ?? Math.round((controlBox.centerY - labelBox.centerY) * 100) / 100,
  topDelta: topDelta ?? Math.round((controlBox.top - labelBox.top) * 100) / 100,
  subId,
  subKey: subId === -1 ? "top" : "sub",
  row,
});
const measurement = (overrides = {}) => ({
  dialog: ".pp-dialog",
  tab: "margin",
  dialogBox: rect(302.5, 40, 675, 720),
  panelBox: rect(315.5, 112, 556, 635),
  pairs: [],
  controls: [],
  composites: [],
  rows: [],
  ...overrides,
});
const rules = (result) => result.violations.map((v) => v.rule);

test("PD-1206 analyzer accepts aligned rows, the token label gap, centred labels and a top-aligned caption textarea", () => {
  const label = (left, top) => rect(left, top, 84, 13);
  const field = (left, top) => rect(left, top, 88, 24);
  const pairs = [
    pair({ label: "왼쪽(L):", labelBox: label(324.5, 192.5), controlBox: field(416.5, 187), row: { index: 0, cls: "dialog-row" } }),
    pair({ label: "위쪽(T):", labelBox: label(538.14, 192.5), controlBox: field(630.14, 187), row: { index: 0, cls: "dialog-row" } }),
    pair({ label: "오른쪽(R):", labelBox: label(324.5, 222.5), controlBox: field(416.5, 217), row: { index: 1, cls: "dialog-row" } }),
    pair({ label: "아래쪽(B):", labelBox: label(538.14, 222.5), controlBox: field(630.14, 217), row: { index: 1, cls: "dialog-row" } }),
    pair({ label: "모두", labelBox: label(324.5, 261), controlBox: rect(416.5, 247, 22, 41), kind: "stepper", name: "div.pp-sync-arrows", row: { index: 2, cls: "dialog-row pp-sync-row" } }),
    pair({ label: "캡션 내용:", labelBox: rect(324.5, 476, 84, 17), controlBox: rect(416.5, 476, 446, 56), kind: "textarea", name: "textarea.pp-caption-textarea", row: { index: 3, cls: "dialog-row pp-caption-text-row" } }),
  ];
  const rows = [
    { index: 0, cls: "dialog-row", signature: "label|ctrl:input|unit:17.64|label|ctrl:input|unit:17.64", subId: -1, controls: [{ name: "input", kind: "input", left: 416.5, centerY: 199 }, { name: "input", kind: "input", left: 630.14, centerY: 199 }] },
    { index: 1, cls: "dialog-row", signature: "label|ctrl:input|unit:17.64|label|ctrl:input|unit:17.64", subId: -1, controls: [{ name: "input", kind: "input", left: 416.5, centerY: 229 }, { name: "input", kind: "input", left: 630.14, centerY: 229 }] },
  ];
  const result = analyzeHwpDialogAlignment(measurement({ pairs, rows }), TOKENS);
  assert.deepEqual(result.violations, []);
  assert.equal(result.stats.maxStartSpread, 0, "box start spread is 0");
  assert.equal(result.stats.maxGapDelta, 0, "label gap is the 8px token");
  assert.equal(result.stats.maxCenterDelta, 0, "labels share the control centre line");
  const composite = analyzeHwpDialogAlignment(measurement({
    pairs: [],
    composites: [{ name: "div.tcp-all-spinner", labelBox: rect(786.28, 210.5, 35.05, 13), buttons: [rect(825.33, 206, 22, 22), rect(825.33, 229, 22, 22)], gap: 4, centerDelta: 0 }],
  }), TOKENS);
  assert.deepEqual(composite.violations, []);
});

test("PD-1206 analyzer catches a wrapped 모두 stepper, label gap and centre drift", () => {
  const wrapped = analyzeHwpDialogAlignment(measurement({
    pairs: [pair({
      label: "모두",
      labelBox: rect(751.78, 192.5, 84, 13),
      controlBox: rect(326.5, 219, 22, 41),
      kind: "stepper",
      name: "div.pp-sync-arrows",
    })],
  }), TOKENS);
  assert.ok(rules(wrapped).includes("wrapped-control"), "a stepper left of and below its label is rejected");
  const gap = analyzeHwpDialogAlignment(measurement({
    pairs: [pair({ label: "왼쪽", labelBox: rect(324.5, 192.5, 84, 13), controlBox: rect(420.5, 187, 88, 24), gap: 12, centerDelta: 0 })],
  }), TOKENS);
  assert.ok(rules(gap).includes("label-gap"), "a 12px label gap is rejected");
  const center = analyzeHwpDialogAlignment(measurement({
    pairs: [pair({ label: "왼쪽", labelBox: rect(324.5, 192.5, 84, 13), controlBox: rect(416.5, 181, 88, 24), gap: 8, centerDelta: -3 })],
  }), TOKENS);
  assert.ok(rules(center).includes("label-center"), "a 3px centre drift is rejected");
  assert.ok(rules(analyzeHwpDialogAlignment(null, TOKENS)).includes("missing"));
});

test("PD-1206 analyzer catches box start x drift in a label column, the first column line and repeated rows", () => {
  const column = analyzeHwpDialogAlignment(measurement({
    pairs: [
      pair({ label: "왼쪽", labelBox: rect(324.5, 192.5, 84, 13), controlBox: rect(416.5, 187, 88, 24), row: { index: 0, cls: "dialog-row" } }),
      pair({ label: "오른쪽", labelBox: rect(324.5, 222.5, 88, 13), controlBox: rect(420.5, 217, 88, 24), row: { index: 1, cls: "dialog-row" } }),
    ],
  }), TOKENS);
  assert.ok(rules(column).includes("column-start"), "boxes in one label column keep one start x");
  assert.ok(column.stats.maxColumnStartSpread >= 4);
  const firstLine = analyzeHwpDialogAlignment(measurement({
    pairs: [
      pair({ label: "왼쪽", labelBox: rect(324.5, 192.5, 84, 13), controlBox: rect(416.5, 187, 88, 24), row: { index: 0, cls: "dialog-row" } }),
      pair({ label: "투명도", labelBox: rect(315.5, 476, 84, 13), controlBox: rect(407.5, 470, 88, 24), row: { index: 1, cls: "dialog-row pp-trans-row" } }),
    ],
  }), TOKENS);
  assert.ok(rules(firstLine).includes("start-line"), "a row 9px left of the first column line is rejected");
  assert.ok(firstLine.stats.maxCanonicalDeviation >= 9);
  const repeated = analyzeHwpDialogAlignment(measurement({
    rows: [
      { index: 0, cls: "dialog-row eq-props-row", signature: "label|ctrl:combo|unit:8.66|ctrl:combo|unit:17.31|ctrl:input|unit:17.64", subId: -1, controls: [{ name: "combo", kind: "combo", left: 404, centerY: 423 }, { name: "input", kind: "input", left: 733.97, centerY: 423 }] },
      { index: 1, cls: "dialog-row eq-props-row", signature: "label|ctrl:combo|unit:8.66|ctrl:combo|unit:17.31|ctrl:input|unit:17.64", subId: -1, controls: [{ name: "combo", kind: "combo", left: 404, centerY: 453 }, { name: "input", kind: "input", left: 737.97, centerY: 453 }] },
    ],
  }), TOKENS);
  assert.ok(rules(repeated).includes("row-start"), "identical rows keep identical control start x");
  assert.ok(repeated.stats.maxRowStartSpread >= 4);
  const composite = analyzeHwpDialogAlignment(measurement({
    composites: [{ name: "div.tcp-all-spinner", labelBox: rect(786.28, 210.5, 35.05, 13), buttons: [rect(825.33, 206, 22, 22)], gap: 20, centerDelta: 3 }],
  }), TOKENS);
  assert.ok(rules(composite).includes("composite-gap"));
  assert.ok(rules(composite).includes("composite-center"));
  assert.equal(composite.stats.maxStartSpread, 0);
});

test("PD-1206 fixes are wired into the picture, shape, equation and table object-property dialogs", () => {
  const picture = read("apps/hwp-studio/src/upstream/ui/picture-props-dialog.ts");
  assert.equal((picture.match(/pp-sync-row/g) ?? []).length, 4, "margin, crop, pad and textbox 모두 rows use their own aligned row");
  assert.doesNotMatch(picture, /row1\.appendChild\(syncWrap\)/);
  assert.match(picture, /transRow\.classList\.add\('pp-panel-row'\)/);
  const css = read("apps/hwp-studio/src/upstream/styles/picture-props.css");
  const syncBlock = /\.pp-sync-arrows \{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.doesNotMatch(syncBlock, /margin-left/, "the sync stepper uses only the row gap token");
  assert.match(css, /\.pp-dialog \.pp-panel-row \{[^}]*padding-left: calc\(8px \+ var\(--control-border-width\)\);/);
  assert.match(css, /\.pp-desc-textarea \{[^}]*padding: 6px var\(--control-padding-x\) 6px calc\(var\(--control-inset-sm\) - var\(--control-border-width\)\);/);
  const equation = read("apps/hwp-studio/src/upstream/ui/equation-props-dialog.ts");
  assert.equal((equation.match(/this\.unit\(t\('dialog\.equationProps\.label\.label\.x63402b'\)\)/g) ?? []).length, 2, "equation 기준 is an inline unit like the picture and table dialogs");
  assert.doesNotMatch(equation, /this\.label\(t\('dialog\.equationProps\.label\.label\.x63402b'\)\)/);
  const steps = read("scripts/webkit-dom/hwp-object-props-align-steps.mjs");
  assert.match(steps, /collectHwpDialogAlignment/);
  assert.match(steps, /analyzeHwpDialogAlignment/);
  assert.match(steps, /row\.style\[prop\] = val/, "the runtime step proves the guard rejects a shifted box");
  assert.match(steps, /"wrapped-control"/);
  assert.match(steps, /"start-line"/);
  const run = read("scripts/webkit-dom/run.mjs");
  assert.match(run, /import \{ hwpObjectPropsAlignSteps \} from "\.\/hwp-object-props-align-steps\.mjs";/);
  assert.match(run, /\.\.\.hwpObjectPropsAlignSteps/);
  assert.equal(typeof collectHwpDialogAlignment, "function");
});

test("PD-1206 policy, design note, policy contract and test weight are registered", () => {
  const policy = read("docs/policy-decisions.md");
  assert.match(policy, /## PD-1206: HWP 여백\/캡션 '모두' 스테퍼·개체 속성 대화상자 라벨 열과 박스 시작 정렬/);
  assert.match(policy, /- \*\*Decision \(`PD-1206`\)\*\*/);
  assert.match(policy, /test-hwp-object-props-align-pd1206\.mjs/);
  assert.match(read("docs/design-system.md"), /PD-1206/);
  const maxMatch = read("scripts/test-policy-decisions-contract.mjs").match(/assert\.equal\(stats\.max, (\d+)\);/);
  assert.ok(maxMatch && Number(maxMatch[1]) >= 1206, "policy contract test tracks stats.max >= 1206");
  const weights = JSON.parse(read("scripts/node-test-weights.json"));
  assert.ok(Number.isFinite(weights["test-hwp-object-props-align-pd1206.mjs"]) && weights["test-hwp-object-props-align-pd1206.mjs"] >= 1);
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1206), false, "PD-1206 is used, not vacant");
});
