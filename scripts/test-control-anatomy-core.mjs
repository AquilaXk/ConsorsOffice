import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { styleRules } from "./design-guard.mjs";

// W1 control anatomy core: one linear chevron glyph, one size tuple of tokens, no filled triangle masks.
// The shared combo, stepper and the bundled HWP overlay CSS all follow the same rules (docs/design-system.md 4-8).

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

const DOWN = "M5.5 9L12 15.5L18.5 9";
const UP = "M5.5 15L12 8.5L18.5 15";
const RIGHT = "M9 5.5L15.5 12L9 18.5";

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

test("① no filled triangle mask remains in the box CSS", () => {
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
    assert.doesNotMatch(css, /M0 0H10L5 6Z|M0 6H10L5 0Z|M0\.75 1\.25H11\.25L6 6\.75Z/, `${rel}: filled triangle path`);
    for (const match of css.matchAll(/--chevron-(?:down|up|right)-mask\s*:\s*url\("([^"]+)"\)/g)) {
      const svg = decodeURIComponent(match[1]);
      assert.doesNotMatch(svg, /fill=['"]black['"]/, `${rel}: chevron mask is a filled shape`);
      assert.doesNotMatch(svg, /Z['"]\s*\/?>/, `${rel}: chevron mask closes a filled polygon`);
    }
  }
  assert.doesNotMatch(toolbar, /mask:\s*var\(--chevron-down-mask\)\s+center\s*\/\s*5px 3px/);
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
    ["--combo-caret-size", "16px"],
    ["--stepper-width", "20px"],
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
    assert.equal(declared(css, ".custom-select-trigger", "padding"), "0 var(--picker-padding-end) 0 var(--control-padding-x)", `${label}: picker padding`);
    assert.equal(declared(css, ".custom-select-trigger", "align-items"), "center", `${label}: vertical center`);
    assert.equal(declared(css, ".custom-select-trigger", "text-align"), "left", `${label}: left value`);
  }
  assert.equal(declared(toolbar, ".custom-select-arrow::before", "width"), "var(--combo-caret-size)", "toolbar: reference combo caret box width");
  assert.equal(declared(toolbar, ".custom-select-arrow::before", "height"), "var(--combo-caret-size)", "toolbar: reference combo caret box height");
  assert.equal(declared(toolbar, ".custom-select-arrow::before", "mask"), "var(--combo-caret-mask) center / contain no-repeat");
  const comboMask = maskSvg(toolbar, "combo-caret-mask");
  assert.match(comboMask, /viewBox='0 0 16 16'/, "combo caret: 16 box");
  assert.match(comboMask, /stroke='black'/, "combo caret: mask ink");
  assert.match(comboMask, /stroke-width='1'/, "combo caret: 1px stroke");
  assert.match(comboMask, /stroke-linecap='round'/, "combo caret: round cap");
  assert.match(comboMask, /stroke-linejoin='round'/, "combo caret: round join");
  assert.deepEqual([...comboMask.matchAll(/<path\b[^>]*\bd='([^']+)'/g)].map((m) => m[1]), ["M4.65 6.5L8 3.3L11.35 6.5", "M4.65 9.5L8 12.7L11.35 9.5"], "combo caret: up/down chevron pair");
  assert.equal(declared(hwpSelect, ".custom-select-arrow::before", "width"), "var(--chevron-glyph-sm)", "HWP: overlaid bundle keeps its 12px glyph");
  assert.equal(declared(hwpSelect, ".custom-select-arrow::before", "height"), "var(--chevron-glyph-sm)", "HWP: overlaid bundle keeps its 12px glyph");
  assert.equal(declared(toolbar, ".custom-select-value", "text-overflow"), "ellipsis");
  assert.equal(declared(toolbar, ".custom-select-value", "overflow"), "hidden");
  assert.equal(declared(toolbar, ".custom-select-value", "white-space"), "nowrap");
  assert.equal(declared(toolbar, ".eo-chevron", "width"), "var(--chevron-glyph-sm)");
  assert.equal(declared(toolbar, ".eo-chevron", "height"), "var(--chevron-glyph-sm)");
  assert.equal(declared(toolbar, ".eo-chevron", "mask"), "var(--chevron-down-mask) center / contain no-repeat");
  assert.equal(declared(hwpSelect, ".custom-select", "height"), "var(--control-height-sm)");
  assert.equal(declared(hwpSelect, ".dialog-wrap .custom-select", "height"), "var(--control-height-sm)");
  assert.equal(declared(hwpSelect, ".dialog-wrap .custom-select-trigger", "padding-left"), "var(--control-padding-x)");

  assert.equal(declared(shell, ".eo-stepper.eo-stepper", "grid-template-columns"), "minmax(0, 1fr) var(--stepper-width)");
  assert.equal(declared(shell, ".eo-stepper-buttons", "inline-size"), "var(--stepper-width)");
  assert.equal(declared(shell, ".eo-stepper-button .eo-chevron", "inline-size"), "var(--chevron-glyph-sm)");
  assert.equal(declared(shell, ".eo-stepper-button .eo-chevron", "block-size"), "var(--chevron-glyph-sm)");
  assert.equal(declared(shell, ".eo-stepper-button .eo-chevron", "mask-size"), undefined, "no squashed stepper mask-size");
  assert.equal(declared(shell, ".eo-stepper-button .eo-chevron", "mask"), undefined, "glyph inherits the shared mask");
  const stepperInput = bodyOf(shell, ".eo-stepper > input[type=\"number\"].eo-stepper-input.eo-stepper-input");
  assert.match(stepperInput, /text-align: right/, "numeric stepper value aligns right");
  assert.match(stepperInput, /font-variant-numeric: tabular-nums/, "numeric stepper value uses tabular digits");
});
