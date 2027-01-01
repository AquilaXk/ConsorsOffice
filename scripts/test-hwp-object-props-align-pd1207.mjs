// HWP object property dialog label column and box start alignment: analyzer rules for stacked label
// columns, vertical centers and unpaired labels, plus the runtime guard that measures every dialog tab
// in the real WebKit bundle (scripts/webkit-dom/hwp-box-start-align.mjs).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { analyzeBoxStartAlign, BOX_START_CONTROL_SELECTOR } from "./webkit-dom/box-start-align.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const read = (rel) => readText(path.join(REPO, rel));

const pair = (label, labelLeft, controlLeft, extra = {}) => ({
  label,
  labelLeft,
  labelRight: labelLeft + 84,
  labelWidth: 84,
  textLeft: labelLeft + 8,
  textRight: labelLeft + 84,
  textCx: 100,
  control: "input.dialog-input",
  controlLeft,
  controlRight: controlLeft + 88,
  controlWidth: 88,
  controlCx: 100,
  gap: 8,
  tab: "margin",
  rowClass: "dialog-row",
  ...extra,
});

test("box start analyzer catches a drifted stacked label column with the measured spread", () => {
  const collected = {
    pairs: [pair("크기(S):", 564.5, 632.5), pair("개체와의 간격(G):", 564.5, 652.89)],
    unpaired: [],
  };
  const summary = analyzeBoxStartAlign("pp:margin", collected);
  assert.equal(summary.maxStartSpread, 20.39);
  assert.ok(summary.violations.some((v) => v.rule === "align-start" && /20\.39px/.test(v.message)), "align-start names the spread");
  assert.equal(summary.violations.length, 1, "the row that drifts from the column start is reported");
});

test("box start analyzer accepts aligned columns and flags center drift and unpaired labels", () => {
  const aligned = analyzeBoxStartAlign("ok", {
    pairs: [pair("크기(S):", 564.5, 656.5), pair("개체와의 간격(G):", 564.5, 656.5)],
    unpaired: [],
  });
  assert.deepEqual(aligned.violations, []);
  assert.equal(aligned.maxStartSpread, 0);

  const driftedCenter = analyzeBoxStartAlign("center", {
    pairs: [pair("왼쪽(L):", 384.5, 476.5, { textCx: 90 }), pair("오른쪽(R):", 384.5, 476.5, { textCx: 100 })],
    unpaired: [],
  });
  assert.ok(driftedCenter.violations.some((v) => v.rule === "center-y" && /10px/.test(v.message)));
  assert.equal(driftedCenter.maxCenterDelta, 10);

  const missing = analyzeBoxStartAlign("missing", { pairs: [], unpaired: [{ label: "기준", labelLeft: 392, labelRight: 464, textRight: 464, textCx: 651, tab: "basic" }] });
  assert.ok(missing.violations.some((v) => v.rule === "unpaired-label" && v.message.includes("기준")));
});

test("runtime guard measures combos, steppers and sliders and is wired into the HWP WebKit group", () => {
  for (const selector of [".custom-select", ".pp-sync-arrows", ".tcp-all-spinner", ".pp-slider", ".tcp-diag-button-grid", "button.pp-wrap-btn"]) {
    assert.ok(BOX_START_CONTROL_SELECTOR.includes(selector), `control selector measures ${selector}`);
  }
  const step = read("scripts/webkit-dom/hwp-box-start-align.mjs");
  assert.match(step, /collectBoxStartAlign/);
  assert.match(step, /analyzeBoxStartAlign/);
  assert.match(step, /assert\.equal\(maxStartSpread, 0/);
  assert.match(step, /assert\.equal\(maxCenterDelta, 0/);
  for (const token of ["PICTURE_TABS", "SHAPE_TABS", "EQUATION_TABS", "TABLE_OBJECT_TABS", "TABLE_CELL_TABS", "BORDER_BG_TABS"]) {
    assert.ok(step.includes(token), `runtime step covers ${token}`);
  }
  const run = read("scripts/webkit-dom/run.mjs");
  assert.match(run, /import \{ hwpBoxStartAlignSteps \} from "\.\/hwp-box-start-align\.mjs";/);
  assert.match(run, /module: "HWP"[\s\S]*?\.\.\.hwpBoxStartAlignSteps/);
  assert.match(run, /onlyMode === "hwp"[\s\S]*?\.\.\.hwpBoxStartAlignSteps/);
});

test("object property dialog styles keep fixed label columns and aligned margin grids", () => {
  const pp = read("apps/hwp-studio/src/upstream/styles/picture-props.css");
  assert.match(pp, /\.pp-dialog \.dialog-label \{[^}]*flex: 0 0 64px;[^}]*width: 64px;/);
  assert.match(pp, /\.pp-dialog \.dialog-row > \.dialog-label:first-child \{[^}]*flex-basis: 84px;[^}]*width: 84px;/);
  assert.match(pp, /\.pp-dialog \.pp-panel-row \{[^}]*padding-left: calc\(8px \+ var\(--control-border-width\)\);/);
  const eq = read("apps/hwp-studio/src/upstream/styles/equation-props.css");
  assert.match(eq, /\.eq-props-dialog \.dialog-label \{[^}]*flex: 0 0 72px;[^}]*width: 72px;/);
  assert.match(eq, /\.eq-props-pair \{[^}]*display: inline-flex;[^}]*gap: var\(--label-control-gap\);/);
  const modal = read("apps/hwp-studio/src/styles/modal-dialogs.css");
  assert.match(modal, /\.tcp-dialog \.dialog-row > \.dialog-label,\s*\.tcp-border-bg-dialog \.dialog-row > \.dialog-label \{[^}]*flex: 0 0 var\(--control-width-sm\);/);
  assert.match(modal, /\.tcp-dialog \.dialog-margin-grid \{[^}]*grid-template-columns: var\(--control-width-sm\) var\(--control-width-sm\) auto var\(--control-width-sm\) var\(--control-width-sm\) auto;/);
  assert.match(modal, /\.tcp-border-bg-dialog \.dialog-row \{[^}]*gap: var\(--label-control-gap\);/);
  const cellSplit = read("apps/hwp-studio/src/upstream/ui/cell-split-dialog.ts");
  assert.equal((cellSplit.match(/style\.flex = '0 0 42px'/g) ?? []).length, 2, "row and column labels share a 42px column");
  assert.equal((cellSplit.match(/style\.width = '42px'/g) ?? []).length, 2, "row and column labels keep the 42px width");
});
