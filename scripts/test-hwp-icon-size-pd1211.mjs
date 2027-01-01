// PD-1211: HWP dialog glyph-character icons are same-size SVGs and a runtime guard keeps the
// rendered size spread of every icon group at zero.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  EXPECTED_ICON_GROUP_COUNTS,
  ICON_GROUP_SELECTORS,
  analyzeIconGroups,
} from "./webkit-dom/icon-size-pd1211.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");
const compareCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const item = (w, h, extra = {}) => ({
  title: "icon",
  text: "",
  hasSvg: true,
  inside: true,
  svg: { x: 0, y: 0, w, h },
  ...extra,
});

test("icon group analyzer accepts one SVG size per group and reports spread, missing SVG and count drift", () => {
  const clean = analyzeIconGroups(
    { "pp-wrap": { items: [item(16, 16), item(16, 16), item(16, 16), item(16, 16), item(16, 16)] } },
    { "pp-wrap": 5 },
  );
  assert.deepEqual(clean.problems, []);
  assert.equal(clean.maxSizeSpread, 0);
  assert.equal(clean.measuredIcons, 5);

  const drifted = analyzeIconGroups(
    { "pp-wrap": { items: [item(16, 16), item(16, 14), item(16, 16)] } },
    { "pp-wrap": 3 },
  );
  assert.ok(drifted.problems.some((p) => /size spread/.test(p)), "size spread is reported");
  assert.equal(drifted.maxSizeSpread, 2);

  const missing = analyzeIconGroups(
    { "pp-wrap": { items: [item(16, 16), item(16, 16, { hasSvg: false, svg: null })] } },
    { "pp-wrap": 2 },
  );
  assert.ok(missing.problems.some((p) => /without SVG/.test(p)));

  const outside = analyzeIconGroups(
    { "pp-wrap": { items: [item(16, 16, { inside: false }), item(16, 16)] } },
    { "pp-wrap": 2 },
  );
  assert.ok(outside.problems.some((p) => /outside button/.test(p)));

  const short = analyzeIconGroups(
    { "pp-wrap": { items: [item(16, 16), item(16, 16)] } },
    { "pp-wrap": 5 },
  );
  assert.ok(short.problems.some((p) => /expected 5 buttons, got 2/.test(p)));

  const empty = analyzeIconGroups({}, { "pp-wrap": 5 });
  assert.ok(empty.problems.some((p) => /no visible icon buttons/.test(p)));
});

test("runtime guard covers every converted icon group and is wired into the HWP WebKit steps", () => {
  assert.deepEqual(Object.keys(EXPECTED_ICON_GROUP_COUNTS).sort(compareCodeUnits), Object.keys(ICON_GROUP_SELECTORS).sort(compareCodeUnits));
  for (const selector of [
    ".pp-pos-detail .pp-wrap-btn",
    ".pp-caption-btn",
    ".pp-corner-btn",
    ".pp-grad-dir-btn",
    ".pp-valign-btn",
    ".pp-shadow-type-btn",
    ".pp-dir-btn",
    ".pp-sync-arrow-btn",
    ".tcp-border-preview-wrap .tcp-dir-btn, .tcp-preset-btn",
    ".eq-props-dialog .pp-wrap-btn",
    ".pp-reflect-grid .pp-preset-btn",
    ".pp-glow-grid .pp-preset-btn",
    ".pp-softedge-grid .pp-preset-btn",
  ]) {
    assert.ok(Object.values(ICON_GROUP_SELECTORS).includes(selector), `collector measures ${selector}`);
  }
  const step = read("scripts/webkit-dom/icon-size-pd1211.mjs");
  assert.match(step, /collectHwpIconGroups/);
  assert.match(step, /analyzeIconGroups/);
  assert.match(step, /assert\.equal\(shapeSummary\.maxSizeSpread, 0/);
  assert.match(step, /assert\.equal\(equationSummary\.maxSizeSpread, 0/);
  assert.match(step, /assert\.equal\(borderSummary\.maxSizeSpread, 0/);
  assert.match(step, /assert\.equal\(pictureSummary\.maxSizeSpread, 0/);
  for (const token of ["SHAPE_FIXTURE", "EQUATION_FIXTURE", "PICTURE_FIXTURE", "table:border-each", "format:object-properties", "insert:picture-props"]) {
    assert.ok(step.includes(token), `runtime step uses ${token}`);
  }
  const run = read("scripts/webkit-dom/run.mjs");
  assert.match(run, /import \{ hwpIconSizePd1211Steps \} from "\.\/icon-size-pd1211\.mjs";/);
  assert.match(run, /module: "HWP", initScript: keepEditorPort, recycleWeight: 10, steps: \[[^\]]*hwpIconSizePd1211Steps[^\]]*\]/);
  assert.match(run, /onlyMode === "hwp"[\s\S]*?hwpIconSizePd1211Steps/);
});

test("dialog icons share one 24×24 SVG helper and CSS sizes each group identically", () => {
  const icons = read("apps/hwp-studio/src/upstream/ui/dialog-icons.ts");
  assert.match(icons, /export function createDialogIcon/);
  assert.match(icons, /viewBox: `0 0 \$\{ICON_BOX\} \$\{ICON_BOX\}`/);
  assert.match(icons, /const ICON_BOX = 24;/);
  assert.match(icons, /data-accent/);
  assert.match(icons, /var\(--color-primary\)/);

  const ppCss = read("apps/hwp-studio/src/upstream/styles/picture-props.css");
  assert.match(ppCss, /\.pp-wrap-btn > svg,[\s\S]*?width: 16px;[\s\S]*?height: 16px;/);
  assert.match(ppCss, /\.pp-caption-btn > svg \{\s*width: 20px;\s*height: 20px;/);
  assert.match(ppCss, /\.pp-sync-arrow-btn > svg \{\s*width: 10px;\s*height: 10px;/);
  assert.match(ppCss, /\.pp-preset-btn > svg \{\s*width: 28px;\s*height: 28px;/);
  assert.match(ppCss, /\.pp-wrap-btn:disabled \[data-accent\][\s\S]*?fill: currentColor;/);

  const tcpCss = read("apps/hwp-studio/src/upstream/styles/table-cell-props.css");
  assert.match(tcpCss, /\.tcp-border-preview-wrap \.tcp-dir-btn > svg,\s*\.tcp-preset-btn > svg \{\s*width: 16px;\s*height: 16px;/);
  const overrides = read("apps/hwp-studio/src/eo-overrides.css");
  assert.match(overrides, /\.shape-picker-icon > svg \{\s*width: 20px;\s*height: 20px;/);
  assert.match(overrides, /\.cs-preset-btn > svg,[\s\S]*?\.page-border-side-btn > svg \{\s*width: 16px;\s*height: 16px;/);
  assert.match(overrides, /\.tcp-all-spinner-btn > svg \{\s*width: 10px;\s*height: 10px;/);
});

test("HWP dialogs no longer draw pictogram buttons with text glyphs", () => {
  const picture = read("apps/hwp-studio/src/upstream/ui/picture-props-dialog.ts");
  for (const legacy of [
    "const wrapIcons = ['⬒'",
    "const cornerIcons = ['▢'",
    "const arcIcons = ['⌒'",
    "const dirs = ['↗'",
    "const vaIcons = ['⬆'",
    "syncUp.textContent = '▲'",
    "syncDown.textContent = '▼'",
    "spacer.textContent = '✕'",
    "btn.textContent = shadowIcons[i]",
  ]) assert.equal(picture.includes(legacy), false, `picture dialog legacy glyph removed: ${legacy}`);
  assert.ok(!/shadowIcons = \[\s*'□'/.test(picture), "shadow type glyph array removed");
  assert.equal(picture.includes("btn.textContent = '🖼'"), false, "picture effect preset emoji removed");
  assert.equal(picture.includes("label: '🔍'"), false, "picture scale preset emoji removed");
  assert.match(picture, /label: '1×'/);
  assert.match(picture, /createDialogIcon\('preset-reflection'\)/);
  assert.match(picture, /createDialogIcon\('preset-glow'\)/);
  assert.match(picture, /createDialogIcon\('preset-softedge'\)/);

  const copilotPreview = read("crates/consorsoffice-app/ui/copilot-preview.js");
  assert.equal(copilotPreview.includes('["accept", "수락", "✓"]'), false, "copilot compact glyph removed");
  assert.match(copilotPreview, /function compactActionIcon/);
  assert.match(copilotPreview, /compactActionIcon\(act\)/);
  const copilotCss = read("crates/consorsoffice-app/ui/copilot.css");
  assert.match(copilotCss, /\.eo-copilot-item-btn > svg \{\s*width: var\(--copilot-u-3\);\s*height: var\(--copilot-u-3\);/);

  const endnote = read("apps/hwp-studio/src/upstream/ui/endnote-shape-dialog.ts");
  assert.equal(endnote.includes("arrow.textContent = '▾'"), false, "endnote dropdown glyph removed");
  assert.match(endnote, /createDialogIcon\('caret-down'\)/);

  const icons = read("apps/hwp-studio/src/upstream/ui/dialog-icons.ts");
  for (const name of ["preset-reflection", "preset-glow", "preset-softedge", "caret-down"]) {
    assert.ok(icons.includes(`'${name}'`), `dialog icons declare ${name}`);
  }

  const equation = read("apps/hwp-studio/src/upstream/ui/equation-props-dialog.ts");
  assert.equal(equation.includes("button.textContent = '▤'"), false, "equation wrap glyph removed");

  for (const file of [
    "apps/hwp-studio/src/upstream/ui/cell-border-bg-dialog.ts",
    "apps/hwp-studio/src/upstream/ui/table-cell-props-dialog.ts",
  ]) {
    const source = read(file);
    for (const glyph of ["'O'", "'▲'", "'◀'", "'▶'", "'▼'"]) {
      assert.equal(source.includes(`mkDirBtn(${glyph}`), false, `${file}: direction glyph ${glyph} removed`);
    }
    assert.match(source, /(?:mkDirBtn|createDialogIcon)\('border-line-all'/, `${file}: uses border line icon`);
  }
  const cellBorder = read("apps/hwp-studio/src/upstream/ui/cell-border-bg-dialog.ts");
  assert.match(cellBorder, /createDialogIcon\(p\.icon\)/);
  for (const glyph of ["btnNone.textContent = '┄'", "btnBox.textContent = '□'", "btnGrid.textContent = '╬'", "btnCustom.textContent = '▣'"]) {
    assert.equal(read("apps/hwp-studio/src/upstream/ui/char-shape-dialog.ts").includes(glyph), false, `char-shape preset glyph removed: ${glyph}`);
  }

  const shapePicker = read("apps/hwp-studio/src/upstream/ui/shape-picker.ts");
  assert.match(shapePicker, /icon\.appendChild\(createDialogIcon\(shape\.icon\)\)/);
  assert.equal(/icon: '[^a-zA-Z]'/.test(shapePicker), false, "shape picker declares icon names, not glyph characters");

  for (const [file, legacy] of [
    ["apps/hwp-studio/src/upstream/ui/page-border-dialog.ts", "button.textContent = side === 'All' ? '□' : '▦'"],
    ["apps/hwp-studio/src/upstream/ui/bookmark-dialog.ts", "renameBtn.textContent = '✏'"],
    ["apps/hwp-studio/src/upstream/ui/bookmark-dialog.ts", "deleteBtn.textContent = '✕'"],
    ["apps/hwp-studio/src/upstream/ui/font-set-dialog.ts", "addBtn.textContent = '+'"],
    ["apps/hwp-studio/src/upstream/ui/font-set-dialog.ts", "this.editBtn.textContent = '✎'"],
    ["apps/hwp-studio/src/upstream/ui/font-set-dialog.ts", "this.deleteBtn.textContent = '−'"],
    ["apps/hwp-studio/src/upstream/ui/para-shape-tab-builders.ts", "delBtn.textContent = '\\u2715'"],
    ["apps/hwp-studio/src/upstream/ui/para-shape-tab-builders.ts", "delAllBtn.textContent = '\\u2715\\u2715'"],
    ["apps/hwp-studio/src/upstream/ui/table-cell-props-dialog.ts", "upBtn.textContent = '▲'"],
    ["apps/hwp-studio/src/upstream/ui/table-cell-props-dialog.ts", "downBtn.textContent = '▼'"],
  ]) {
    assert.equal(read(file).includes(legacy), false, `${file}: legacy glyph assignment removed (${legacy})`);
  }
});
