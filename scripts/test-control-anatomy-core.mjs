import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { styleRules } from "./design-guard.mjs";

// W1 control anatomy core: one linear chevron glyph for drop-downs, reference chevron steppers, one size tuple
// of tokens. The shared combo, stepper and the bundled HWP overlay CSS all follow the same rules (docs/design-system.md 4-8).

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));
const UI_DIR = path.join(REPO, "crates/consorsoffice-app/ui");
const HWP_SRC = path.join(REPO, "apps/hwp-studio/src");

const tokens = read("crates/consorsoffice-app/ui/tokens.css");
const toolbar = read("crates/consorsoffice-app/ui/toolbar.css");
const shell = read("crates/consorsoffice-app/ui/shell.css");
const icons = read("crates/consorsoffice-app/ui/icons.js");
const indexHtml = read("crates/consorsoffice-app/ui/index.html");
const hwpSelect = read("apps/hwp-studio/src/styles/custom-select.css");
const hwpOverrides = read("apps/hwp-studio/src/eo-overrides.css");
const hwpModal = read("apps/hwp-studio/src/styles/modal-dialogs.css");
const numberStepper = read("crates/consorsoffice-app/ui/number-stepper.js");

const DOWN = "M5.5 9L12 15.5L18.5 9";
const UP = "M5.5 15L12 8.5L18.5 15";
const RIGHT = "M9 5.5L15.5 12L9 18.5";
const STEPPER_UP = "M1.08 6.17L6 0.83L10.92 6.17";
const STEPPER_DOWN = "M1.08 0.83L6 6.17L10.92 0.83";

const NO_SPACE = (value) => value.replace(/\s+/g, " ").trim();
const rulesOf = (css, selector) => styleRules(css)
  .filter((rule) => rule.selector.split(",").map((part) => NO_SPACE(part)).includes(NO_SPACE(selector)));
const declared = (css, selector, property) => {
  const matches = rulesOf(css, selector)
    .flatMap((rule) => rule.declarations.filter(([name]) => name === property).map(([, value]) => NO_SPACE(value)));
  return matches.at(-1);
};
const bodyOf = (css, selector) => rulesOf(css, selector).map((rule) => rule.declarations.map(([name, value]) => `${name}: ${value}`).join("; ")).join("; ");

const maskSvg = (css, name) => {
  // nosemgrep: detect-non-literal-regexp name은 시험이 넘기는 CSS 변수 이름 리터럴이다
  const match = new RegExp(`--${name}\\s*:\\s*url\\("([^"]+)"\\)`).exec(css);
  assert.ok(match, `${name} is defined`);
  return decodeURIComponent(match[1]);
};

const assertLinearChevron = (css, name, expectedPath) => {
  const svg = maskSvg(css, name);
  assert.match(svg, /viewBox='0 0 24 24'/, `${name}: 24 viewBox`);
  assert.match(svg, /fill='none'/, `${name}: unfilled stroke drawing`);
  assert.match(svg, /stroke='black'/, `${name}: mask ink`);
  assert.match(svg, /stroke-width='1\.75'/, `${name}: 1.75 stroke`);
  assert.match(svg, /stroke-linecap='round'/, `${name}: round cap`);
  assert.match(svg, /stroke-linejoin='round'/, `${name}: round join`);
  const paths = [...svg.matchAll(/<path\b[^>]*\bd='([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(paths, [expectedPath], `${name}: one chevron path`);
};

const assertStepperChevron = (css, name, expectedPath) => {
  const svg = maskSvg(css, name);
  assert.match(svg, /viewBox='0 0 12 7'/, `${name}: 12x7 viewBox`);
  assert.match(svg, /fill='none'/, `${name}: unfilled stroke drawing`);
  assert.match(svg, /stroke='black'/, `${name}: mask ink`);
  assert.match(svg, /stroke-width='1\.66'/, `${name}: 1.66 stroke`);
  assert.match(svg, /stroke-linecap='round'/, `${name}: round cap`);
  assert.match(svg, /stroke-linejoin='round'/, `${name}: round join`);
  const paths = [...svg.matchAll(/<path\b[^>]*\bd='([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(paths, [expectedPath], `${name}: one reference stepper chevron path`);
};

test("① stepper glyphs use the dedicated unfilled reference chevron masks and other arrows stay linear chevrons", () => {
  const cssFiles = [];
  for (const dir of [UI_DIR, HWP_SRC]) {
    const walk = (current) => {
      for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== "hwp-studio") walk(full);
        } else if (entry.name.endsWith(".css")) cssFiles.push(full);
      }
    };
    walk(dir);
  }
  for (const file of cssFiles) {
    const css = fs.readFileSync(file, "utf8");
    const rel = path.relative(REPO, file);
    assert.doesNotMatch(css, /M0 0H10L5 6Z|M0 6H10L5 0Z|M0\.75 1\.25H11\.25L6 6\.75Z/, `${rel}: old filled triangle path`);
    for (const match of css.matchAll(/--chevron-(?:down|up|right)-mask\s*:\s*url\("([^"]+)"\)/g)) {
      const svg = decodeURIComponent(match[1]);
      assert.doesNotMatch(svg, /fill=['"]black['"]/, `${rel}: chevron mask is a filled shape`);
      assert.doesNotMatch(svg, /Z['"]\s*\/?>/, `${rel}: chevron mask closes a filled polygon`);
    }
    for (const match of css.matchAll(/--stepper-(?:up|down)-mask\s*:\s*url\("([^"]+)"\)/g)) {
      const svg = decodeURIComponent(match[1]);
      assert.match(svg, /viewBox='0 0 12 7'/, `${rel}: stepper mask is a 12x7 viewBox glyph`);
      assert.match(svg, /fill='none'/, `${rel}: stepper mask is unfilled`);
      assert.match(svg, /stroke='black'/, `${rel}: stepper mask has black stroke`);
      assert.match(svg, /stroke-width='1\.66'/, `${rel}: stepper mask has 1.66 stroke`);
    }
  }
  assertStepperChevron(toolbar, "stepper-up-mask", STEPPER_UP);
  assertStepperChevron(toolbar, "stepper-down-mask", STEPPER_DOWN);
  assertStepperChevron(hwpOverrides, "stepper-up-mask", STEPPER_UP);
  assertStepperChevron(hwpOverrides, "stepper-down-mask", STEPPER_DOWN);
  for (const [label, css] of [["toolbar.css", toolbar], ["HWP eo-overrides.css", hwpOverrides]]) {
    assert.equal([...css.matchAll(/--stepper-up-mask\s*:/g)].length, 1, `${label}: one stepper-up-mask`);
    assert.equal([...css.matchAll(/--stepper-down-mask\s*:/g)].length, 1, `${label}: one stepper-down-mask`);
  }
  assert.doesNotMatch(toolbar, /--stepper-(?:up|down)-mask[^;]*fill='black'/);
  assert.doesNotMatch(shell, /--stepper-chevron-size|mask-size:\s*6px 6px|mask-size:\s*var\(--stepper-chevron-size\)/);
});

test("② the chevron glyph has one linear path family across icons and CSS masks", () => {
  assertLinearChevron(toolbar, "chevron-down-mask", DOWN);
  assertLinearChevron(toolbar, "chevron-up-mask", UP);
  assertLinearChevron(toolbar, "chevron-right-mask", RIGHT);
  assertLinearChevron(hwpOverrides, "chevron-down-mask", DOWN);
  assertLinearChevron(hwpOverrides, "chevron-up-mask", UP);
  assertLinearChevron(hwpOverrides, "chevron-right-mask", RIGHT);

  assert.ok(icons.includes(`"chevron-down": ["${DOWN}"]`), "icons.js chevron-down path");
  assert.ok(icons.includes(`"chevron-up": ["${UP}"]`), "icons.js chevron-up path");
  assert.ok(icons.includes(`"chevron-right": ["${RIGHT}"]`), "icons.js chevron-right path");
  assert.equal(icons.includes("chevron-down-thin"), false, "the duplicate thin chevron is removed");
  assert.equal(indexHtml.includes("chevron-down-thin"), false, "the page uses chevron-down");
  for (const entry of fs.readdirSync(UI_DIR, { withFileTypes: true })) {
    if (!entry.isFile() || !/\.(?:js|css|html)$/.test(entry.name)) continue;
    const text = fs.readFileSync(path.join(UI_DIR, entry.name), "utf8");
    assert.equal(text.includes("chevron-down-thin"), false, `${entry.name}: no duplicate chevron-down-thin`);
  }
});

test("③ combo boxes and steppers use only the size tuple tokens", () => {
  const expectedTokens = [
    ["--control-height-sm", "24px"],
    ["--control-height-md", "28px"],
    ["--control-height-lg", "32px"],
    ["--control-padding-x", "9px"],
    ["--picker-padding-end", "5.5px"],
    ["--picker-text-gap", "5px"],
    ["--chevron-glyph-sm", "12px"],
    ["--chevron-glyph-md", "16px"],
    ["--chevron-slot", "16px"],
    ["--stepper-width", "16px"],
    ["--stepper-glyph-width", "6px"],
    ["--stepper-glyph-height", "3.5px"],
  ];
  for (const [name, value] of expectedTokens) {
    // nosemgrep: detect-non-literal-regexp name은 시험이 넘기는 CSS 변수 이름 리터럴이다
    assert.match(tokens, new RegExp(`${name}:\\s*${value};`), `tokens.css ${name} ${value}`);
    // nosemgrep: detect-non-literal-regexp name은 시험이 넘기는 CSS 변수 이름 리터럴이다
    assert.match(hwpOverrides, new RegExp(`${name}:\\s*${value};`), `HWP token ${name} ${value}`);
  }
  assert.match(tokens, /--ribbon-caret-gap:\s*2px;/, "tokens.css --ribbon-caret-gap 2px");

  for (const [label, css] of [["toolbar.css", toolbar], ["HWP custom-select.css", hwpSelect]]) {
    assert.equal(declared(css, ".custom-select-trigger", "grid-template-columns"), "minmax(0, 1fr) var(--chevron-slot)", `${label}: chevron slot`);
    assert.equal(declared(css, ".custom-select-trigger", "column-gap"), "var(--picker-text-gap)", `${label}: text gap`);
    assert.equal(declared(css, ".custom-select-trigger", "padding"), "0 var(--picker-padding-end) 0 calc(var(--control-inset-sm) - var(--control-border-width))", `${label}: picker padding`);
    assert.equal(declared(css, ".custom-select-trigger", "align-items"), "center", `${label}: vertical center`);
    assert.equal(declared(css, ".custom-select-trigger", "text-align"), "left", `${label}: left value`);
  }
  assert.equal(toolbar.includes("--combo-caret-mask"), false, "toolbar: the stacked chevron-pair caret mask is removed");
  assert.equal(tokens.includes("--combo-caret-size"), false, "tokens.css: the stacked chevron-pair caret box token is removed");
  for (const [label, css] of [["toolbar.css", toolbar], ["HWP custom-select.css", hwpSelect]]) {
    assert.equal(declared(css, ".custom-select-arrow::before", "width"), "var(--chevron-glyph-sm)", `${label}: combo caret single 12px chevron-down`);
    assert.equal(declared(css, ".custom-select-arrow::before", "height"), "var(--chevron-glyph-sm)", `${label}: combo caret single 12px chevron-down`);
    assert.equal(declared(css, ".custom-select-arrow::before", "mask"), "var(--chevron-down-mask) center / contain no-repeat", `${label}: shared single chevron-down mask`);
  }
  assert.equal(declared(toolbar, ".custom-select-value", "text-overflow"), "ellipsis");
  assert.equal(declared(toolbar, ".custom-select-value", "overflow"), "hidden");
  assert.equal(declared(toolbar, ".custom-select-value", "white-space"), "nowrap");
  assert.equal(declared(toolbar, ".eo-chevron", "width"), "var(--chevron-glyph-sm)");
  assert.equal(declared(toolbar, ".eo-chevron", "height"), "var(--chevron-glyph-sm)");
  assert.equal(declared(toolbar, ".eo-chevron", "mask"), "var(--chevron-down-mask) center / contain no-repeat");
  assert.equal(declared(hwpSelect, ".custom-select", "height"), "var(--control-height-sm)");
  assert.equal(declared(hwpSelect, ".dialog-wrap .custom-select", "height"), "var(--control-height-sm)");
  assert.equal(declared(hwpSelect, ".dialog-wrap .custom-select-trigger", "padding-left"), "calc(var(--control-inset-sm) - var(--control-border-width))");

  assert.equal(declared(shell, ".eo-stepper.eo-stepper", "grid-template-columns"), "auto auto minmax(0, 1fr) var(--stepper-width)");
  assert.equal(declared(shell, ".eo-stepper.eo-stepper", "padding"), "0 0 0 calc(var(--control-inset-sm) - var(--control-border-width))");
  assert.equal(declared(shell, ".eo-stepper.eo-stepper", "border"), "var(--control-border-width) solid var(--color-border-input)");
  assert.equal(declared(shell, ".eo-stepper.eo-stepper", "background"), "var(--color-surface)");
  assert.equal(declared(shell, ".eo-stepper:has(> .dialog-unit:not([hidden]))", "min-width"), "var(--control-unit-width)");
  assert.equal(declared(shell, ".eo-stepper > .eo-stepper-buttons", "grid-area"), "1 / 4");
  assert.equal(declared(shell, ".eo-stepper > .dialog-unit", "grid-area"), "1 / 2");
  assert.equal(declared(shell, ".eo-stepper > .dialog-unit", "border"), "0");
  assert.equal(declared(shell, ".eo-stepper > .dialog-unit", "background"), "transparent");
  assert.equal(declared(shell, ".eo-stepper > .dialog-unit", "font-size"), "inherit");
  assert.equal(declared(shell, ".eo-stepper > .dialog-unit", "color"), "inherit");
  assert.equal(declared(shell, ".eo-stepper-buttons", "inline-size"), "var(--stepper-width)");
  assert.equal(declared(shell, ".eo-stepper-buttons", "border-radius"), "0");
  assert.equal(declared(shell, ".eo-stepper-buttons", "background"), "transparent");
  assert.equal(declared(shell, ".eo-stepper-buttons", "border"), "0");
  assert.equal(declared(shell, ".eo-stepper-buttons::after", "content"), undefined, "the separate stepper divider is gone");
  assert.equal(declared(shell, ".eo-stepper::after", "content"), undefined, "no pseudo divider on the field");
  const stepperInputStart = shell.indexOf(".eo-stepper > input[type=\"number\"].eo-stepper-input.eo-stepper-input");
  const stepperInputRule = shell.slice(stepperInputStart, shell.indexOf(".eo-stepper:has(> .dialog-unit:not([hidden]))", stepperInputStart));
  assert.match(stepperInputRule, /text-align:\s*left/);
  assert.match(stepperInputRule, /field-sizing:\s*content/);
  for (const selector of [".eo-stepper-button .eo-chevron", ".sb-step-btn .eo-chevron"]) {
    assert.equal(declared(shell, selector, "inline-size"), "var(--stepper-glyph-width)", `${selector}: chevron glyph box width`);
    assert.equal(declared(shell, selector, "block-size"), "var(--stepper-glyph-height)", `${selector}: chevron glyph box height`);
    assert.equal(declared(shell, selector, "mask-image"), "var(--stepper-down-mask)", `${selector}: down stepper chevron`);
    assert.equal(declared(shell, selector, "mask-size"), undefined, "no squashed stepper mask-size");
    assert.equal(declared(shell, selector, "mask"), undefined, "glyph keeps the shared mask placement");
  }
  for (const selector of [".eo-stepper-button .eo-chevron-up", ".sb-step-btn .eo-chevron-up"]) {
    assert.equal(declared(shell, selector, "mask-image"), "var(--stepper-up-mask)", `${selector}: up stepper chevron`);
  }
  assert.match(numberStepper, /eo-chevron \$\{?chevron\}?|eo-chevron-\$\{chevron\}/u, "number-stepper.js builds up/down glyph directives");
  assert.match(numberStepper, /chevron: "up"[\s\S]*chevron: "down"/, "number-stepper.js keeps the two stacked directions");
  for (const file of ["ribbon-home.js", "sheet-ribbon-identical.js", "base-studio.js"]) {
    assert.match(read(`crates/consorsoffice-app/ui/${file}`), /__CONSORSOFFICE_NUMBER_STEPPER__\?\.enhanceNumberFields/, `${file}: dynamic number fields route through the shared stepper`);
  }
  assert.match(read("crates/consorsoffice-app/ui/doc-word-columns.js"), /enhanceNumberField\?\.\(doc, [wg]\);[\s\S]*enhanceNumberField\?\.\(doc, [wg]\);/, "doc-word-columns.js: dynamic column fields route through the shared stepper");
  assert.equal(declared(hwpModal, ".hwp-step::before", "width"), "var(--stepper-glyph-width)", "HWP stepper down glyph box width");
  assert.equal(declared(hwpModal, ".hwp-step::before", "height"), "var(--stepper-glyph-height)", "HWP stepper down glyph box height");
  assert.equal(declared(hwpModal, ".hwp-step::before", "mask"), "var(--stepper-down-mask) center / contain no-repeat", "HWP stepper down chevron");
  assert.equal(declared(hwpModal, ".hwp-step-up::before", "mask-image"), "var(--stepper-up-mask)", "HWP stepper up chevron");
  assert.doesNotMatch(declared(hwpModal, ".hwp-step-up::before", "transform") ?? "", /rotate\(/, "HWP stepper up uses its own chevron without rotation");
  assert.equal(declared(hwpModal, ".hwp-stepper", "background"), "transparent", "HWP stepper column is transparent");
  assert.equal(declared(hwpModal, ".hwp-stepper", "border"), "0", "HWP stepper column has no box border");
  assert.equal(declared(hwpModal, ".hwp-stepper::after", "content"), undefined, "HWP separate stepper divider is gone");
  assert.equal(declared(hwpModal, ".hwp-zoom-field", "border"), "var(--control-border-width) solid var(--color-border-input)", "HWP zoom field is one bordered box");
  assert.equal(declared(hwpModal, ".hwp-zoom-unit", "position"), "static", "HWP zoom unit sits beside the value, not on the right edge");
  const stepperInput = bodyOf(shell, ".eo-stepper > input[type=\"number\"].eo-stepper-input.eo-stepper-input");
  assert.match(stepperInput, /text-align: left/, "numeric stepper value aligns left with its unit");
  assert.match(stepperInput, /font-variant-numeric: tabular-nums/, "numeric stepper value uses tabular digits");
});
