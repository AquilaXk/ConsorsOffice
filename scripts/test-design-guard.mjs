import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import {
  CENTER_BOX_EXCEPTIONS, SANCTIONED_CARETS, STEPPER_MASKS, boxCenterViolations, caretOffsetViolations, comboCaretViolations, controlHeightViolations,
  dialogClasses, glyphArrows, hasLiteralPx, inlineControlHeightViolations, kitClasses, kitRows,
  menuArrowSlotViolations, menuSubArrowBuilderViolations, menuSubArrowViolations, ribbonCaretGapViolations,
  ribbonMultilineFitViolations, sanctionedCaretCounts, scriptSizeViolations, selectorKey, sizeViolations, stepperGeometryViolations, stepperGlyphViolations, styleRules,
  triangleMaskViolations, unitOutsideBoxViolations, unregisteredWidgets,
} from "./design-guard.mjs";
import {
  KNOWN_CARET_OFFSETS, KNOWN_CENTERED_BOXES, KNOWN_GLYPH_ARROWS, KNOWN_SCRIPT_SIZE_VIOLATIONS, KNOWN_SIZE_VIOLATIONS,
  KNOWN_TRIANGLE_MASKS, KNOWN_WIDGET_CLASSES,
} from "./design-guard-known.mjs";
import { designDocViolations, readTokenMap, tokenPx, tokenSizes } from "./design-tokens.mjs";
import { analyzeDialog } from "./webkit-dom/dialog-layout.mjs";

// The design standard as a machine check (PD-098, docs/design-system.md "대화상자 부품 키트"). The colour guard of
// test-webui-theme.mjs keeps literal colours out; this keeps literal sizes, new control classes and text-glyph arrows out.
// What the tree already breaks sits in design-guard-known.mjs. The counts below are the lock: fixing a line lowers its
// count in the same commit, and a line that is added raises one and shows in the diff, so the lists only shrink.

const UI_DIR = new URL("../crates/consorsoffice-app/ui/", import.meta.url);
const ui = (name) => readText(fileURLToPath(new URL(name, UI_DIR)));
const uiFiles = (extension) => fs.readdirSync(fileURLToPath(UI_DIR)).filter((name) => name.endsWith(extension));
const DESIGN_SYSTEM = readText(fileURLToPath(new URL("../docs/design-system.md", import.meta.url)));
const TOKENS = ui("tokens.css");

const SIZE_VIOLATION_COUNTS = {};
const GLYPH_ARROW_COUNT = 0;
const WIDGET_CLASS_COUNT = 0;
const CENTERED_BOX_COUNT = 0;
const TRIANGLE_MASK_COUNT = 0;
const CARET_OFFSET_COUNT = 0;
const knownCount = (lists) => Object.values(lists).reduce((sum, items) => sum + items.length, 0);

const sameList = (actual, known, what) => {
  const added = actual.filter((item) => !known.includes(item));
  const stale = known.filter((item) => !actual.includes(item));
  assert.deepEqual(added, [], `${what}: new violations (use the tokens and kit classes of docs/design-system.md instead of listing them)`);
  assert.deepEqual(stale, [], `${what}: fixed, remove these lines from design-guard-known.mjs and lower the count in this test`);
};

test("size rules of dialogs and controls use tokens, not literal px (only the known list is left)", () => {
  const files = uiFiles(".css").filter((name) => name !== "tokens.css");
  for (const name of files) {
    const actual = sizeViolations(ui(name)).map((v) => v.key);
    const known = KNOWN_SIZE_VIOLATIONS[name] ?? [];
    sameList(actual, known, name);
    assert.equal(known.length, SIZE_VIOLATION_COUNTS[name] ?? 0, `${name}: the known list and its count in this test differ`);
  }
  assert.deepEqual(Object.keys(KNOWN_SIZE_VIOLATIONS).filter((name) => !files.includes(name)), [], "a known file is gone");
});

test("CSS written inside scripts has no literal px sizes either", () => {
  for (const name of uiFiles(".js")) {
    const actual = scriptSizeViolations(ui(name)).map((v) => `${v.selector} {${v.properties.join(",")}}`);
    sameList(actual, KNOWN_SCRIPT_SIZE_VIOLATIONS[name] ?? [], name);
  }
});

test("unit suffixes are inside the input box; an outside unit or shared class missing is caught", () => {
  const html = readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/index.html", import.meta.url)));
  const hwpHtml = readText(fileURLToPath(new URL("../apps/hwp-studio/index.html", import.meta.url)));
  const good = '<div class="dialog-row"><input class="dialog-input" type="number" /><span class="dialog-unit">pt</span></div>'
    + '<span class="sb-size-group"><input class="sb-size-input" type="text" /><span class="sb-size-unit">pt</span></span>'
    + '<div class="pages-insp-row"><input class="pages-insp-num" type="number" /><span class="pages-insp-unit dialog-unit">cm</span></div>';
  assert.deepEqual(unitOutsideBoxViolations(good), []);
  assert.deepEqual(unitOutsideBoxViolations(html), [], "the app has no unit outside its input box");
  assert.deepEqual(unitOutsideBoxViolations(hwpHtml), [], "HWP keeps its unit in the shared size box");
  const badCases = [
    '<input type="number" /><span class="sb-size-unit">pt</span>',
    '<input type="number" /><span class="pages-insp-unit">mm</span>',
    '<div class="sb-spacing-group"><input type="number" /><span class="sb-size-unit">pt</span></div>',
    '<div class="dialog-row"><label>크기</label><span class="dialog-unit">pt</span></div>',
    '<div class="dialog-row"><input type="number" /><span class="hwp-zoom-unit">%</span></div>',
  ];
  for (const bad of badCases) assert.ok(unitOutsideBoxViolations(bad).length > 0, `negative unit case: ${bad}`);
});

test("combo, select, stepper and unit boxes use only the control height tokens; a wrong height is caught", () => {
  const good = `
    .custom-select { height: var(--control-height-sm); }
    .custom-select-trigger { height: 100%; }
    .sb-size-input { height: 100%; }
    .eo-stepper { height: var(--control-height-md); }
    .dialog-input { height: 32px; }
  `;
  assert.deepEqual(controlHeightViolations(good, TOKENS), []);
  const bad = controlHeightViolations(`
    .custom-select { height: 22px; }
    .eo-stepper { height: auto; }
    #style-bar .custom-select { height: 27px; }
    .dialog-input { height: 26px; }
    .custom-select-trigger { height: 100%; }
  `, TOKENS);
  assert.deepEqual(bad.map((v) => [v.selector, v.value]), [
    [".custom-select", "22px"],
    [".eo-stepper", "auto"],
    ["#style-bar .custom-select", "27px"],
    [".dialog-input", "26px"],
  ]);
  for (const name of uiFiles(".css").filter((file) => file !== "tokens.css")) {
    assert.deepEqual(controlHeightViolations(ui(name), TOKENS), [], `${name}: control height token deviation`);
  }
  const gallerySource = readText(fileURLToPath(new URL("./test-support/control-gallery.mjs", import.meta.url)));
  assert.deepEqual(inlineControlHeightViolations(gallerySource, TOKENS), [], "gallery mockup uses the token height");
  assert.deepEqual(inlineControlHeightViolations('openRoot.style.cssText = "display:flex;height:auto;";', TOKENS).length, 1);
  assert.deepEqual(inlineControlHeightViolations('openRoot.style.height = "22px";', TOKENS).length, 1);
});

test("size rules are read per rule: px, zero, tokens, at-rules and keyframes", () => {
  const css = `
    .dialog-row { gap: 8px; margin-bottom: 6px; }
    .dialog-input { height: var(--control-height-sm); padding: 0 var(--space-2); font-size: var(--font-size-sm); }
    .dialog-label { padding: 0px; min-height: 0; line-height: 1.4; }
    @media (max-width: 520px) { .dialog-wrap > .dialog-footer { padding: 0 16px 16px; } }
    @keyframes spin { from { height: 4px; } }
    .grid-cell { height: 24px; }
    .custom-select-trigger { height: calc(100% - 2px); font: 12px/1.4 sans-serif; }
  `;
  assert.deepEqual(sizeViolations(css).map((v) => [v.selector, v.properties]), [
    [".dialog-row", ["gap"]],
    [".dialog-wrap > .dialog-footer", ["padding"]],
    [".custom-select-trigger", ["font", "height"]],
  ]);
  assert.equal(styleRules(css).some((rule) => rule.selector === "from"), false, "keyframe steps are not rules");
  assert.equal(hasLiteralPx("0px"), false);
  assert.equal(hasLiteralPx("var(--space-2) 4px"), true);
  assert.equal(hasLiteralPx("1.5"), false);
  assert.equal(selectorKey("a".repeat(200)).length, 111);
});

test("a literal px size in a script is found: style properties and rule text", () => {
  const js = `
    el.style.height = "22px";
    el.style.setProperty("font-size", "12px");
    el.style.setProperty("--dialog-swatch", "#fff");
    sheet.insertRule(".custom-select { height: 22px; }");
    el.style.width = "40px";
  `;
  assert.deepEqual(scriptSizeViolations(js).map((v) => `${v.selector} ${v.properties}`), ["style height", "style font-size", ".custom-select height"]);
});

test("arrows made of text glyphs are known and nothing new is added; the caret of the standard keeps its places", () => {
  const files = [...uiFiles(".html").map((n) => [n, "html"]), ...uiFiles(".css").map((n) => [n, "css"]), ...uiFiles(".js").map((n) => [n, "js"])];
  const actual = {};
  for (const [name, kind] of files) {
    const text = ui(name);
    const hits = Object.fromEntries(glyphArrows(name, text, kind));
    if (Object.keys(hits).length) actual[name] = hits;
    for (const caret of sanctionedCaretCounts(name, text)) assert.equal(caret.found, caret.count, `${name}: ${caret.why} (${caret.text}) occurs ${caret.found} times, the standard lists ${caret.count}`);
  }
  assert.deepEqual(actual, KNOWN_GLYPH_ARROWS, "text-glyph arrows: draw an icon of ui/icons.js; a fixed one leaves design-guard-known.mjs");
  assert.equal(Object.values(KNOWN_GLYPH_ARROWS).flatMap((glyphs) => Object.values(glyphs)).reduce((a, b) => a + b, 0), GLYPH_ARROW_COUNT);
});

test("glyph arrows are told from prose and data", () => {
  assert.deepEqual([...glyphArrows("x.html", '<button title="Alt+↑">위</button><span>→</span><span aria-hidden="true">▾</span>', "html")], [["→", 1], ["▾", 1]]);
  assert.deepEqual([...glyphArrows("index.html", '<span aria-hidden="true">▾</span>', "html")], [["▾", 1]], "no place keeps the text caret since PD-377");
  assert.deepEqual([...glyphArrows("custom-select.js", 'arrow.textContent = "▾";\nconst glyphs = Array.from("→←↑↓↔↕");\n// "▸"\nconst a = "▸";', "js")], [["▾", 1], ["▸", 1]]);
  assert.deepEqual([...glyphArrows("x.css", '.a::after { content: "›"; }\n/* content: "»" */', "css")], [["›", 1]]);
  assert.deepEqual([...glyphArrows("x.css", '.a::after { content: "\\25BE"; }\n.b::after { content: "\\25BC"; }', "css")], [["▾", 1], ["▼", 1]], "a CSS escape is the glyph too");
  assert.deepEqual(SANCTIONED_CARETS, [], "every drop-down arrow is the chevron of toolbar.css");
});

test("the kit list names its classes with a PD, and dialogs use only kit classes or the grandfathered ones", () => {
  const rows = kitRows(DESIGN_SYSTEM);
  assert.ok(rows.length >= 12, "the kit table is missing");
  for (const row of rows) assert.match(row.row, /PD-\d+/, `kit row without a PD: ${row.row.slice(0, 60)}`);
  const kit = kitClasses(DESIGN_SYSTEM);
  const legacy = new Set(KNOWN_WIDGET_CLASSES);
  assert.equal(KNOWN_WIDGET_CLASSES.length, WIDGET_CLASS_COUNT);
  assert.deepEqual(KNOWN_WIDGET_CLASSES.filter((name) => kit.has(name)), [], "a class in the kit leaves the grandfathered list");
  assert.deepEqual(unregisteredWidgets(dialogClasses(ui("index.html")), kit, legacy), [], "register the new control class in docs/design-system.md 4-2 (one line, with a PD) or use a kit class");
  const everything = [...uiFiles(".html"), ...uiFiles(".css"), ...uiFiles(".js")].map(ui).join("\n");
  assert.deepEqual(KNOWN_WIDGET_CLASSES.filter((name) => !everything.includes(name)), [], "a grandfathered class that no file uses any more leaves the list");
});

test("a new control class in a dialog is refused until the kit lists it", () => {
  const kit = new Set(["dialog-input"]);
  const html = '<dialog class="tool-dialog"><div class="dialog-row"><select class="dialog-combo"></select><input class="dialog-input"><button class="dialog-spin-btn dialog-row"></button></div></dialog><div class="outside-combo"></div>';
  assert.deepEqual([...dialogClasses(html)].sort((a, b) => a.localeCompare(b)), ["dialog-combo", "dialog-input", "dialog-row", "dialog-spin-btn", "tool-dialog"]);
  assert.deepEqual(unregisteredWidgets(dialogClasses(html), kit, new Set()), ["dialog-combo", "dialog-spin-btn"]);
  assert.deepEqual(unregisteredWidgets(dialogClasses(html), new Set([...kit, "dialog-combo", "dialog-spin-btn"]), new Set()), []);
  assert.deepEqual(kitRows("## 4-2. 대화상자 부품 키트 (PD-1)\n\n| 클래스 | 부품 |\n| --- | --- |\n| `.a` `.b-c` | x PD-1 |\n").map((r) => r.classes), [["a", "b-c"]]);
});

test("every token the kit table names is defined in tokens.css", () => {
  const section = DESIGN_SYSTEM.split(/^## /m).find((part) => part.startsWith("4-2."));
  const named = new Set([...section.matchAll(/`(--[a-z0-9-]+)`/g)].map((m) => m[1]));
  assert.ok(named.size >= 10);
  for (const token of named) assert.ok(new RegExp(`${token}\\s*:`).test(TOKENS), `${token} is named by the kit table and missing from tokens.css`);
});

test("every <dialog id> in index.html is measured by scripts/webkit-dom/dialogs.mjs", () => {
  const html = ui("index.html");
  const dialogsScript = readText(fileURLToPath(new URL("./webkit-dom/dialogs.mjs", import.meta.url)));
  const ids = [...html.matchAll(/<dialog\b[^>]*\bid="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(ids.length >= 100);
  const missing = ids.filter((id) => !dialogsScript.includes(`"${id}"`));
  assert.deepEqual(missing, [], "add every new <dialog> to scripts/webkit-dom/dialogs.mjs");
});

test("the control heights and font sizes of the layout guard are the tokens of tokens.css", () => {
  assert.deepEqual(tokenSizes("control-height-"), [24, 28, 32]);
  assert.deepEqual(tokenSizes("control-font-size"), [12]);
});

test("box controls centre text only in the two standard exceptions; every other centred box is a known legacy row", () => {
  assert.deepEqual(CENTER_BOX_EXCEPTIONS, ["#symbol-picker-dialog .symbol-code-label", ".slide-layout-grid-menu .custom-select-option"]);
  const found = boxCenterViolations(`
    .custom-select-trigger { text-align: left; }
    .custom-select-option { text-align: center; }
    .slide-layout-grid-menu .custom-select-option { text-align: center; }
    #symbol-picker-dialog .symbol-code-label { text-align: center; }
    input.dialog-input { text-align: center; }
  `);
  assert.deepEqual(found.map((v) => v.selector), [".custom-select-option", "input.dialog-input"]);
  assert.deepEqual(boxCenterViolations("#symbol-picker-dialog .symbol-code-label { text-align: center; }"), []);
  for (const name of uiFiles(".css").filter((file) => file !== "tokens.css")) {
    sameList(boxCenterViolations(ui(name)).map((v) => v.key), KNOWN_CENTERED_BOXES[name] ?? [], `${name}: centred boxes`);
  }
  assert.deepEqual(Object.keys(KNOWN_CENTERED_BOXES).filter((name) => !uiFiles(".css").includes(name)), [], "a centred-box known file is gone");
  assert.equal(knownCount(KNOWN_CENTERED_BOXES), CENTERED_BOX_COUNT, "the centred-box known list and its count in this test differ");
});

test("combo carets are one linear chevron-down in the shared rule; stacked chevron pairs and per-screen redraws are refused", () => {
  const toolbar = ui("toolbar.css");
  const hwpSelect = readText(fileURLToPath(new URL("../apps/hwp-studio/src/styles/custom-select.css", import.meta.url)));
  const hwpOverrides = readText(fileURLToPath(new URL("../apps/hwp-studio/src/eo-overrides.css", import.meta.url)));
  const hwpModal = readText(fileURLToPath(new URL("../apps/hwp-studio/src/styles/modal-dialogs.css", import.meta.url)));
  const downPath = "M5.5 9L12 15.5L18.5 9";
  const downMask = [...toolbar.matchAll(/--chevron-down-mask\s*:\s*url\("([^"]+)"\)/g)].map((m) => decodeURIComponent(m[1]));
  assert.equal(downMask.length, 1, "one shared chevron-down mask");
  assert.deepEqual([...downMask[0].matchAll(/<path\b[^>]*\bd='([^']+)'/g)].map((m) => m[1]), [downPath], "shared chevron-down path");
  assert.equal(toolbar.includes("--combo-caret-mask"), false, "the stacked combo caret mask token is gone");
  assert.equal(hwpOverrides.includes("--combo-caret-size"), false, "the stacked combo caret size token is gone");
  for (const [name, css] of [
    ["toolbar.css", toolbar],
    ["shell.css", ui("shell.css")],
    ["styles.css", ui("styles.css")],
    ["menu-bar.css", ui("menu-bar.css")],
    ["copilot.css", ui("copilot.css")],
    ["base.css", ui("base.css")],
    ["board.css", ui("board.css")],
    ["HWP custom-select.css", hwpSelect],
    ["HWP eo-overrides.css", hwpOverrides],
    ["HWP modal-dialogs.css", hwpModal],
  ]) {
    assert.deepEqual(comboCaretViolations(css, name), [], `${name}: combo caret deviations`);
  }
  const pair = ':root { --combo-caret-mask: url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 16 16\'%3E%3Cpath d=\'M4.65 6.5L8 3.3L11.35 6.5\'/%3E%3Cpath d=\'M4.65 9.5L8 12.7L11.35 9.5\'/%3E%3C/svg%3E"); } .custom-select-arrow::before { width: var(--combo-caret-size); height: var(--combo-caret-size); mask: var(--combo-caret-mask) center / contain no-repeat; }';
  const pairFound = comboCaretViolations(pair, "negative.css");
  assert.ok(pairFound.some((v) => v.property === "--combo-caret-mask" && /legacy stacked/.test(v.reason)), "legacy pair token is refused");
  assert.ok(pairFound.some((v) => v.selector === ".custom-select-arrow::before" && v.property === "mask"), "pair mask on the combo arrow is refused");
  const pairInline = ':root { --dropdown-caret-mask: url("data:image/svg+xml,%3Csvg viewBox=\'0 0 24 24\'%3E%3Cpath d=\'M5.5 9L12 15.5L18.5 9\'/%3E%3Cpath d=\'M5.5 15L12 8.5L18.5 15\'/%3E%3C/svg%3E"); }';
  assert.ok(comboCaretViolations(pairInline, "negative.css").some((v) => v.property === "--dropdown-caret-mask"), "any two-path caret mask is refused");
  const cover = '.tool-dialog .custom-select-arrow::before { width: var(--chevron-glyph-sm); height: var(--chevron-glyph-sm); mask: var(--chevron-down-mask) center / contain no-repeat; }\n.custom-select-arrow { background-image: url("data:image/svg+xml,%3Csvg%3E%3Cpath d=\'M5.5 9L12 15.5L18.5 9\'/%3E%3C/svg%3E"); }';
  const coverFound = comboCaretViolations(cover, "negative.css");
  assert.ok(coverFound.some((v) => v.selector === ".custom-select-arrow" && v.property === "background-image"), "a per-screen caret redraw is refused");
  const wrongSize = ".custom-select-arrow::before { width: var(--combo-caret-size); height: var(--combo-caret-size); mask: var(--chevron-down-mask) center / contain no-repeat; }";
  assert.ok(comboCaretViolations(wrongSize, "negative.css").some((v) => v.property === "width"), "a non-token combo caret box is refused");
});

test("stepper glyphs use the dedicated reference chevron masks and never the shared combo chevron", () => {
  const toolbar = ui("toolbar.css");
  const hwpOverrides = readText(fileURLToPath(new URL("../apps/hwp-studio/src/eo-overrides.css", import.meta.url)));
  const hwpModal = readText(fileURLToPath(new URL("../apps/hwp-studio/src/styles/modal-dialogs.css", import.meta.url)));
  for (const [label, css] of [["toolbar.css", toolbar], ["HWP eo-overrides.css", hwpOverrides]]) {
    for (const [name, path] of Object.entries(STEPPER_MASKS)) {
      const defs = [...css.matchAll(new RegExp(`${name}\\s*:\\s*url\\("([^"]+)"\\)`, "g"))].map((m) => decodeURIComponent(m[1]));
      assert.equal(defs.length, 1, `${label}: one ${name} definition`);
      assert.match(defs[0], /viewBox='0 0 12 7'/, `${label}: ${name} 12x7 viewBox`);
      assert.match(defs[0], /fill='none'/, `${label}: ${name} unfilled mask`);
      assert.match(defs[0], /stroke='black'/, `${label}: ${name} stroke mask ink`);
      assert.match(defs[0], /stroke-width='1\.66'/, `${label}: ${name} 1.66 stroke`);
      assert.match(defs[0], /stroke-linecap='round'/, `${label}: ${name} round cap`);
      assert.match(defs[0], /stroke-linejoin='round'/, `${label}: ${name} round join`);
      assert.deepEqual([...defs[0].matchAll(/<path\b[^>]*\bd='([^']+)'/g)].map((m) => m[1]), [path], `${label}: ${name} exact path`);
    }
  }
  const valid = `
    .eo-stepper-button .eo-chevron,
    .sb-step-btn .eo-chevron { mask-image: var(--stepper-down-mask); }
    .eo-stepper-button .eo-chevron-up,
    .sb-step-btn .eo-chevron-up { mask-image: var(--stepper-up-mask); }
    .hwp-step::before { mask: var(--stepper-down-mask) center / contain no-repeat; }
    .hwp-step-up::before { mask-image: var(--stepper-up-mask); }
  `;
  assert.deepEqual(stepperGlyphViolations(valid, "valid.css"), []);
  for (const [name, css] of [
    ["toolbar.css", toolbar],
    ["shell.css", ui("shell.css")],
    ["styles.css", ui("styles.css")],
    ["HWP eo-overrides.css", hwpOverrides],
    ["HWP modal-dialogs.css", hwpModal],
  ]) {
    assert.deepEqual(stepperGlyphViolations(css, name), [], `${name}: stepper glyph deviations`);
  }
  const combo = '.eo-stepper-button .eo-chevron { mask-image: var(--chevron-down-mask); }';
  assert.ok(stepperGlyphViolations(combo, "negative.css").some((v) => /shared combo chevron/.test(v.reason)), "the shared combo chevron mask is refused for steppers");
  const inlineCombo = '.hwp-step::before { background-image: url("data:image/svg+xml,%3Csvg%3E%3Cpath d=\'M5.5 9L12 15.5L18.5 9\' stroke=\'black\'/%3E%3C/svg%3E"); }';
  assert.ok(stepperGlyphViolations(inlineCombo, "negative.css").some((v) => /shared combo chevron/.test(v.reason)), "an inline shared chevron mask is refused for steppers");
  const swapped = '.eo-stepper-button .eo-chevron-up { mask-image: var(--stepper-down-mask); }';
  assert.ok(stepperGlyphViolations(swapped, "negative.css").some((v) => /--stepper-up-mask/.test(v.reason)), "swapped up/down stepper mask is refused");
  const rotated = ".hwp-step-up::before { transform: translate(-50%, -50%) rotate(180deg); }";
  assert.ok(stepperGlyphViolations(rotated, "negative.css").some((v) => /without rotating/.test(v.reason)), "a rotated stepper chevron is refused");
  const copied = '.hwp-step::before { mask: url("data:image/svg+xml,%3Csvg%3E%3Cpath d=\'M1.08 0.83L6 6.17L10.92 0.83\'/%3E%3C/svg%3E") center / contain no-repeat; }';
  assert.ok(stepperGlyphViolations(copied, "negative.css").some((v) => /shared/.test(v.reason)), "a copied inline stepper chevron is refused");
});

function toolbarWithMask(css, maskPattern, path) {
  return css.replace(maskPattern, `$1data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 7' fill='none' stroke='black' stroke-width='1.66' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='${path}'/%3E%3C/svg%3E`);
}

test("stepper unit form: one box with unit at left and chevrons inside the right end, old box rejected", () => {
  const tokens = ui("tokens.css");
  const combined = [ui("shell.css"), ui("toolbar.css"), readText(fileURLToPath(new URL("../apps/hwp-studio/src/styles/modal-dialogs.css", import.meta.url)))].join("\n");
  assert.deepEqual(stepperGeometryViolations(combined, "common", tokens), [], "the shared unit/stepper form matches the reference rule");
  const hwpOverrides = readText(fileURLToPath(new URL("../apps/hwp-studio/src/eo-overrides.css", import.meta.url)));
  assert.deepEqual(stepperGeometryViolations(hwpOverrides, "HWP eo-overrides.css", "", { requireRules: false }), [], "HWP masks match the reference chevrons");
  const cssScan = [];
  for (const dir of [fileURLToPath(UI_DIR), fileURLToPath(new URL("../apps/hwp-studio/src/", import.meta.url)), fileURLToPath(new URL("../apps/hwp-studio/src/styles/", import.meta.url))]) {
    for (const name of fs.readdirSync(dir)) if (name.endsWith(".css")) cssScan.push([path.join(dir, name), fs.readFileSync(path.join(dir, name), "utf8")]);
  }
  for (const [file, css] of cssScan) {
    assert.deepEqual(stepperGeometryViolations(css, path.basename(file), "", { requireRules: false }), [], `${path.basename(file)}: stepper mask, legacy token or screen override deviation`);
  }
  assert.equal(tokens.includes("--stepper-gap:"), false, "the old gap token is removed");
  assert.equal(tokens.includes("--stepper-fill-bg:"), false, "the old fill token is removed");
  const wrongWidth = tokens.replace("--stepper-width: 16px;", "--stepper-width: 20px;");
  assert.ok(stepperGeometryViolations(combined, "negative.css", wrongWidth).some((v) => v.property === "--stepper-width" && /16px/.test(v.reason)), "a wrong chevron column token is refused");
  const legacyGap = tokens.replace("  --stepper-width: 16px;", "  --stepper-width: 16px;\n  --stepper-gap: 8px;");
  assert.ok(stepperGeometryViolations(combined, "negative.css", legacyGap).some((v) => v.property === "--stepper-gap" && /removed/.test(v.reason)), "the old separate-box gap token is refused");
  const legacyCss = combined + "\n.eo-stepper-buttons::after { content: \"\"; height: 1px; background: var(--ui-border); }";
  assert.ok(stepperGeometryViolations(legacyCss, "negative.css", tokens).some((v) => v.selector === ".eo-stepper-buttons::after" && /divider/.test(v.reason)), "a restored stepper divider is refused");
  const legacyFill = combined + "\n.eo-stepper-buttons { background: #ebebeb; }";
  assert.ok(stepperGeometryViolations(legacyFill, "negative.css", tokens).some((v) => v.selector === ".eo-stepper-buttons" && v.property === "background"), "a restored separate stepper fill is refused");
  const rightUnit = combined + "\n.eo-stepper > .dialog-unit { border-inline-end: 1px solid var(--color-border); }";
  assert.ok(stepperGeometryViolations(rightUnit, "negative.css", tokens).some((v) => v.selector === ".eo-stepper > .dialog-unit" && v.property === "border-inline-end"), "a unit styled against a right border is refused");
  const wrongGlyph = combined.replace("inline-size: var(--stepper-glyph-width);", "inline-size: 12px;");
  assert.ok(stepperGeometryViolations(wrongGlyph, "negative.css", tokens).some((v) => /eo-stepper-button \.eo-chevron/.test(v.selector) && v.property === "inline-size"), "a literal glyph width is refused");
  const wrongMask = toolbarWithMask(ui("toolbar.css"), /(--stepper-up-mask\s*:\s*url\(")[^"]+/, "M1.08 0.83L6 6.17L10.92 0.83");
  assert.ok(stepperGeometryViolations(wrongMask, "negative.css", "", { requireRules: false }).some((v) => v.property === "--stepper-up-mask"), "a swapped stepper mask definition is refused");
  const wrongDarkGlyph = tokens.replace("  --stepper-glyph-color: #aaaaaa;", "  --stepper-glyph-color: #2f343c;");
  assert.ok(stepperGeometryViolations(combined, "negative.css", wrongDarkGlyph).some((v) => /dark stepper token/.test(v.reason) && v.property === "--stepper-glyph-color"), "a wrong dark glyph token is refused");
  const screenOverride = combined + "\n#doc-note-dialog .eo-stepper-buttons { background: var(--ui-surface); border-radius: var(--control-radius); }";
  assert.ok(stepperGeometryViolations(screenOverride, "negative.css", tokens).some((v) => /screen-specific/.test(v.reason)), "a per-screen stepper override is refused");
  const noRule = combined.replace(/^\.eo-stepper-buttons \{[^}]*\}/m, "");
  assert.ok(stepperGeometryViolations(noRule, "negative.css", tokens).some((v) => v.selector === ".eo-stepper-buttons" && /missing/.test(v.reason)), "a missing shared button column rule is refused");
  const missingUnitRule = combined.replace(/\.eo-stepper > \.dialog-unit\s*\{[^}]*\}/, "");
  assert.ok(stepperGeometryViolations(missingUnitRule, "negative.css", tokens).some((v) => v.selector === ".eo-stepper > .dialog-unit" && /missing/.test(v.reason)), "a missing shared unit rule is refused");
});

test("arrow triangle masks, border triangles and triangle glyphs are refused", () => {
  const filled = ':root { --chevron-down-mask: url("data:image/svg+xml,%3Csvg viewBox=\'0 0 10 6\'%3E%3Cpath d=\'M0 0H10L5 6Z\' fill=\'black\'/%3E%3C/svg%3E"); }';
  const linear = ':root { --chevron-down-mask: url("data:image/svg+xml,%3Csvg viewBox=\'0 0 24 24\' fill=\'none\' stroke=\'black\'%3E%3Cpath d=\'M5.5 9L12 15.5L18.5 9\'/%3E%3C/svg%3E"); }';
  assert.deepEqual(triangleMaskViolations(filled).map((v) => [v.key, v.properties]), [[":root", ["--chevron-down-mask"]]]);
  assert.deepEqual(triangleMaskViolations(linear), []);
  const retired = ':root { --stepper-up-mask: url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 24 24\' fill=\'black\'%3E%3Cpath d=\'M12 8.25L18 15.75H6Z\'/%3E%3C/svg%3E"); --stepper-down-mask: url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 24 24\' fill=\'black\'%3E%3Cpath d=\'M12 15.75L18 8.25H6Z\'/%3E%3C/svg%3E"); }';
  assert.deepEqual(triangleMaskViolations(retired).map((v) => v.key), [":root"], "the retired filled stepper triangles are refused");
  const referenceSteppers = ':root { --stepper-up-mask: url("data:image/svg+xml,%3Csvg viewBox=\'0 0 12 7\' fill=\'none\' stroke=\'black\'%3E%3Cpath d=\'M1.08 6.17L6 0.83L10.92 6.17\'/%3E%3C/svg%3E"); --stepper-down-mask: url("data:image/svg+xml,%3Csvg viewBox=\'0 0 12 7\' fill=\'none\' stroke=\'black\'%3E%3Cpath d=\'M1.08 0.83L6 6.17L10.92 0.83\'/%3E%3C/svg%3E"); }';
  assert.deepEqual(triangleMaskViolations(referenceSteppers), [], "the reference unfilled stepper chevrons pass the triangle guard");
  const wrongStepper = ':root { --stepper-down-mask: url("data:image/svg+xml,%3Csvg viewBox=\'0 0 24 24\' fill=\'black\'%3E%3Cpath d=\'M0 0H10L5 6Z\'/%3E%3C/svg%3E"); }';
  assert.deepEqual(triangleMaskViolations(wrongStepper).map((v) => v.key), [":root"], "a different filled stepper triangle is refused");
  assert.deepEqual(triangleMaskViolations(".eo-home-strip-arrow { width: 0; height: 0; border-top: 4px solid transparent; border-left: 5px solid currentColor; }").map((v) => v.key), [".eo-home-strip-arrow"]);
  assert.deepEqual(triangleMaskViolations(".caret { clip-path: polygon(50% 0, 100% 100%, 0 100%); }").map((v) => v.key), [".caret"]);
  assert.deepEqual(triangleMaskViolations(".triangle-shape { clip-path: polygon(50% 0, 100% 100%, 0 100%); }").map((v) => v.key), [".triangle-shape"]);
  for (const name of uiFiles(".css").filter((file) => file !== "tokens.css")) {
    sameList(triangleMaskViolations(ui(name)).map((v) => v.key), KNOWN_TRIANGLE_MASKS[name] ?? [], `${name}: triangle masks`);
  }
  const hwpOverrides = readText(fileURLToPath(new URL("../apps/hwp-studio/src/eo-overrides.css", import.meta.url)));
  assert.deepEqual(
    triangleMaskViolations(hwpOverrides).map((v) => v.key),
    KNOWN_TRIANGLE_MASKS["apps/hwp-studio/src/eo-overrides.css"] ?? [],
    "HWP overlay triangle masks",
  );
  assert.equal(knownCount(KNOWN_TRIANGLE_MASKS), TRIANGLE_MASK_COUNT, "the triangle-mask known list and its count in this test differ");
  assert.deepEqual(
    [...glyphArrows("x.css", '.a::after { content: "\\25BC"; }\n.b::before { content: "▲"; }', "css")],
    [["▼", 1], ["▲", 1]],
    "triangle glyph characters and their CSS escapes are caught by the glyph rule",
  );
});

test("caret rules keep the caret inside its cell: no negative offset and no scale shrink", () => {
  const css = `
    .eo-ribbon-caret { position: absolute; right: var(--space-1); bottom: var(--space-1); }
    .eo-home-sheet-icon-btn .eo-ribbon-caret { right: -3px; bottom: -1px; transform: scale(0.75); }
    .eo-home-sheet-font .eo-home-format-btn .eo-ribbon-caret { margin-left: -4px; }
    .md-arrow { margin-left: auto; }
  `;
  assert.deepEqual(caretOffsetViolations(css).map((v) => [v.selector, v.properties]), [
    [".eo-home-sheet-icon-btn .eo-ribbon-caret", ["bottom", "right", "transform"]],
    [".eo-home-sheet-font .eo-home-format-btn .eo-ribbon-caret", ["margin-left"]],
  ]);
  for (const name of uiFiles(".css").filter((file) => file !== "tokens.css")) {
    sameList(caretOffsetViolations(ui(name)).map((v) => v.key), KNOWN_CARET_OFFSETS[name] ?? [], `${name}: caret offsets`);
  }
  assert.deepEqual(Object.keys(KNOWN_CARET_OFFSETS).filter((name) => !uiFiles(".css").includes(name)), [], "a caret known file is gone");
  assert.equal(knownCount(KNOWN_CARET_OFFSETS), CARET_OFFSET_COUNT, "the caret-offset known list and its count in this test differ");
});

test("ribbon split-button carets use --ribbon-caret-gap 2px under the icon/label and tall buttons keep flex gap 0", () => {
  assert.equal(tokenPx(readTokenMap(TOKENS), "--ribbon-caret-gap"), 2);
  for (const name of uiFiles(".css").filter((file) => file !== "tokens.css")) {
    assert.deepEqual(ribbonCaretGapViolations(ui(name)).map((v) => [v.selector, v.properties]), [], `${name}: ribbon caret gap deviations`);
  }
  const valid = `
    .eo-ribbon-btn { gap: 0; }
    .eo-home-btn { gap: 0; }
    .eo-ribbon-btn > .eo-ribbon-btn-caret,
    .eo-ribbon-btn > .eo-ribbon-caret,
    .eo-home-btn > .eo-ribbon-caret { position: static; inset: auto; transform: none; align-self: center; margin: var(--ribbon-caret-gap) 0 0; }
    .eo-home-icon-btn > .eo-ribbon-caret { position: static; margin: 0; }
  `;
  assert.deepEqual(ribbonCaretGapViolations(valid), []);
  const broken = `
    .eo-ribbon-btn { gap: var(--ribbon-btn-gap); }
    .eo-home-btn { gap: 4px; }
    .eo-ribbon-btn-caret { position: absolute; right: var(--space-1); bottom: var(--space-1); }
    .eo-ribbon-btn > .eo-ribbon-caret { position: static; align-self: flex-end; margin: var(--space-2) 0 0; }
    .eo-home-btn > .eo-ribbon-caret { position: absolute; bottom: 2px; }
    .eo-home-icon-btn > .eo-ribbon-caret { position: absolute; margin-top: 4px; }
  `;
  assert.deepEqual(ribbonCaretGapViolations(broken).map((v) => [v.selector, v.properties]), [
    [".eo-ribbon-btn-caret", ["bottom", "position", "right"]],
    [".eo-ribbon-btn > .eo-ribbon-caret", ["align-self", "margin-top"]],
    [".eo-home-btn > .eo-ribbon-caret", ["bottom", "margin-top", "position"]],
    [".eo-home-icon-btn > .eo-ribbon-caret", ["margin-top", "position"]],
    [".eo-ribbon-btn", ["gap"]],
    [".eo-home-btn", ["gap"]],
  ]);
});

test("ribbon two-line big buttons fit the 74px button box with the multiline icon and line-height tokens", () => {
  assert.deepEqual(ribbonMultilineFitViolations(ui("shell.css"), TOKENS), []);
  const valid = `
    .eo-ribbon-btn { height: var(--ribbon-btn-height); padding: var(--ribbon-btn-padding-top) var(--ribbon-btn-padding-x) var(--ribbon-btn-padding-bottom); border: 1px solid transparent; }
    .eo-home-btn { height: var(--ribbon-btn-height); padding: var(--ribbon-btn-padding-top) var(--ribbon-btn-padding-x) var(--ribbon-btn-padding-bottom); border: 1px solid transparent; }
    .eo-ribbon-btn > .eo-ribbon-btn-icon + .eo-ribbon-btn-label { margin-top: var(--ribbon-btn-gap); }
    .eo-home-btn > .eo-home-btn-icon + .eo-home-btn-label { margin-top: var(--ribbon-btn-gap); }
    .eo-ribbon-btn.eo-ribbon-btn-multiline .eo-ribbon-btn-icon .eo-icon,
    .eo-home-btn.eo-home-btn-multiline .eo-home-btn-icon .eo-icon { width: var(--ribbon-btn-multiline-icon-size); height: var(--ribbon-btn-multiline-icon-size); }
    .eo-ribbon-btn.eo-ribbon-btn-multiline .eo-ribbon-btn-label,
    .eo-home-btn.eo-home-btn-multiline .eo-home-btn-label { line-height: var(--ribbon-btn-multiline-label-line-height); }
  `;
  assert.deepEqual(ribbonMultilineFitViolations(valid, TOKENS), []);
  const overflow = valid.replaceAll("var(--ribbon-btn-multiline-icon-size)", "var(--icon-size-ribbon-lg)").replaceAll("var(--ribbon-btn-multiline-label-line-height)", "var(--ribbon-btn-label-line-height)");
  const found = ribbonMultilineFitViolations(overflow, TOKENS);
  assert.ok(found.some((v) => v.selector === ".eo-ribbon-btn.eo-ribbon-btn-multiline" && v.overflowPx === 12 && v.belowButtonPx === 9), "two-line 32px icon/15px line-height overflows by 9px below the button");
  assert.ok(found.some((v) => v.selector === ".eo-home-btn.eo-home-btn-multiline" && v.overflowPx === 12 && v.belowButtonPx === 9), "home two-line overflow is caught too");
  assert.ok(found.some((v) => v.selector === ".eo-ribbon-btn.eo-ribbon-btn-multiline .eo-ribbon-btn-label" && v.property === "line-height"), "wrong line-height token is reported");
});

test("menu submenu items carry the common linear chevron-right arrow in a fixed slot and never a text glyph", () => {
  assert.deepEqual(menuSubArrowViolations(ui("index.html")), []);
  assert.deepEqual(menuSubArrowViolations(
    readText(fileURLToPath(new URL("../apps/hwp-studio/index.html", import.meta.url))),
    { requireIcon: false, forbidTextGlyph: true },
  ), []);
  for (const name of uiFiles(".js")) {
    assert.deepEqual(menuSubArrowBuilderViolations(ui(name), name), [], `${name}: dynamic md-sub builders`);
  }
  assert.deepEqual(menuArrowSlotViolations(ui("menu-bar.css")), []);
  assert.deepEqual(
    menuArrowSlotViolations(
      readText(fileURLToPath(new URL("../apps/hwp-studio/src/eo-overrides.css", import.meta.url))),
      { glyphSelector: ".md-arrow::before" },
    ),
    [],
  );
  const missing = '<div class="md-sub" role="menuitem"><span class="md-label">테마</span><div class="md-sub-panel" role="menu"></div></div>';
  assert.deepEqual(menuSubArrowViolations(missing).map((v) => v.reason), ["missing .md-arrow chevron-right"]);
  const wrong = '<div class="md-sub"><span class="md-label">테마</span><span class="md-arrow md-caret" data-icon="chevron-down"></span><div class="md-sub-panel"></div></div>';
  assert.deepEqual(menuSubArrowViolations(wrong).map((v) => v.reason), [".md-arrow is not data-icon=chevron-right"]);
  const textArrow = '<div class="md-sub"><span class="md-label">테마</span><span class="md-arrow">▶</span><div class="md-sub-panel"></div></div>';
  assert.deepEqual(menuSubArrowViolations(textArrow, { requireIcon: false, forbidTextGlyph: true }).map((v) => v.reason), [".md-arrow carries a text glyph instead of the common mask slot"]);
  assert.equal(menuSubArrowBuilderViolations('sub.className = "md-sub";\nconst label = document.createElement("span");').length, 1);
  assert.deepEqual(menuSubArrowBuilderViolations('sub.className = "md-sub";\narrow.className = "md-arrow md-caret"; arrow.dataset.icon = "chevron-right";'), []);
  const badSlot = '.md-arrow { margin-left: auto; padding-left: var(--space-8); }\n.md-arrow .eo-icon { width: var(--chevron-glyph-sm); height: var(--chevron-glyph-sm); }';
  const slotViolations = menuArrowSlotViolations(badSlot);
  assert.ok(slotViolations.some((v) => v.property === "width" && v.actual === "unset"));
  assert.ok(slotViolations.some((v) => v.property === "padding-left" && v.actual === "var(--space-8)"));
  assert.ok(slotViolations.some((v) => v.selector === ".md-arrow .eo-icon" && v.actual === "var(--chevron-glyph-sm)"));
});

test("docs/design-system.md rule numbers match the values of tokens.css", () => {
  assert.deepEqual(designDocViolations(DESIGN_SYSTEM, TOKENS), []);
  assert.match(TOKENS, /--control-height-sm:\s*24px;/);
  const tokens = readTokenMap(TOKENS);
  assert.equal(tokens.get("--dialog-padding"), "var(--space-6)");
  const broken = DESIGN_SYSTEM.replace("| 칸·콤보·단추 높이 | `--control-height-sm` | 24px |", "| 칸·콤보·단추 높이 | `--control-height-sm` | 28px |");
  assert.ok(designDocViolations(broken, TOKENS).some((message) => message.includes("기준값 28px")));
  const brokenCompact = DESIGN_SYSTEM.replace("| 높이 `--control-height-sm`, 글자 `--control-font-size`, 좌우 안쪽 `--control-padding-x`", "| 높이 `--control-height-sm`, 글자 `--control-font-size`, 좌우 안쪽 `--control-padding-x`")
    .replace("| 높이 24px, 글자 12px, 글자 시작 9px, 테두리 1px, 모서리 2px |", "| 높이 24px, 글자 13px, 글자 시작 9px, 테두리 1px, 모서리 2px |");
  assert.ok(designDocViolations(brokenCompact, TOKENS).some((message) => message.includes("콤팩트 규격 13px")));
  const brokenToken = DESIGN_SYSTEM.replace("`--control-height-sm`", "`--missing-height`");
  assert.ok(designDocViolations(brokenToken, TOKENS).some((message) => message.includes("--missing-height")));
  const brokenProse = DESIGN_SYSTEM.replace("`--dialog-padding`(12px)", "`--dialog-padding`(16px)");
  assert.ok(designDocViolations(brokenProse, TOKENS).some((message) => message.includes("--dialog-padding")));
});

const dialogOf = (controls, clipped = []) => ({ dialogId: "x-dialog", controls, clipped });
const field = (name, row, top, height, fontSize = 12) => ({ name, row, top, height, fontSize });
const tokens = { height: [24], font: [12] };

test("layout guard: a unit label sits next to its field, and the units of one container share their distance (the page setup's 제본 row)", () => {
  const unit = (name, parent, gap, dy = 0) => ({ name, parent, gap, dy });
  const aligned = [unit("span.dialog-unit", 0, 6), unit("span.dialog-unit", 0, 6), unit("span#doc-ps-gutter-unit.dialog-unit", 0, 6), unit("span.dialog-unit", 1, 8)];
  assert.deepEqual(analyzeDialog({ ...dialogOf([]), units: aligned }, tokens), []);
  const drifted = [unit("span.dialog-unit", 0, 6), unit("span#doc-ps-gutter-unit.dialog-unit", 0, 52), unit("span#far.dialog-unit", 1, 8, 5)];
  const found = analyzeDialog({ ...dialogOf([]), units: drifted }, tokens);
  assert.deepEqual(found.map((v) => v.key), [
    "x-dialog unit-gap span#doc-ps-gutter-unit.dialog-unit", "x-dialog unit-gap span#far.dialog-unit", "x-dialog unit-column span#doc-ps-gutter-unit.dialog-unit",
  ]);
  assert.match(found[0].message, /52px from its field/);
});

test("layout guard: a row of equal controls passes, mismatches name the dialog, the element and the numbers", () => {
  assert.deepEqual(analyzeDialog(dialogOf([field("input#a", 0, 100, 24), field("div.custom-select", 0, 100, 24), field("button.dialog-btn", 1, 140, 24, 12)]), tokens), []);
  const found = analyzeDialog(dialogOf([
    field("input#a", 0, 100, 24), field("select#b", 0, 102, 28),
    field("input#c", 1, 140, 25, 15),
    field("input#d", 2, 180, 24), field("input#e", 2, 183, 24),
  ], [{ name: "span#f", scrollWidth: 140, clientWidth: 100, scrollHeight: 18, clientHeight: 18 }]), tokens);
  assert.deepEqual(found.map((v) => v.key), [
    "x-dialog height select#b", "x-dialog height input#c", "x-dialog font input#c", "x-dialog same-height select#b", "x-dialog same-top input#e", "x-dialog clip span#f",
  ]);
  assert.match(found[3].message, /#x-dialog same-height select#b: row 0: 28px beside input#a 24px/);
  assert.match(found[5].message, /content 140x18 in a 100x18 box/);
});

const label = (name, text, lines, box, over = [0, 0]) => ({ name, text, lines, left: box[0], top: box[1], right: box[2], bottom: box[3], overWidth: over[0], overHeight: over[1] });

test("layout guard: labels, check labels and units stay on one line, inside their box, clear of other labels", () => {
  const ok = [label("span.dialog-unit", "페이지", 1, [0, 0, 30, 14]), label("label.dialog-checkbox", "그라데이션", 1, [0, 20, 80, 44])];
  assert.deepEqual(analyzeDialog({ ...dialogOf([]), labels: ok }, tokens), []);
  const found = analyzeDialog({
    ...dialogOf([]),
    labels: [
      label("label.dialog-checkbox", "그라데이션", 5, [0, 0, 40, 75]),
      label("span.dialog-unit", "페이지", 1, [100, 0, 125, 26], [4, 2]),
      label("span#a.dialog-label", "너비", 1, [0, 100, 40, 114]),
      label("span#b.dialog-label", "높이", 1, [35, 100, 70, 114]),
    ],
  }, tokens);
  assert.deepEqual(found.map((v) => v.key), [
    "x-dialog label-wrap label.dialog-checkbox",
    "x-dialog label-clip span.dialog-unit",
    "x-dialog label-overlap span#a.dialog-label + span#b.dialog-label",
  ]);
  assert.match(found[0].message, /5 lines for "그라데이션"/);
  assert.match(found[1].message, /overflows by 4x2px for "페이지"/);
  assert.match(found[2].message, /overlap 5x14px: "너비" \/ "높이"/);
});
