import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { styleRules } from "./design-guard.mjs";

// W3 ribbon and panel caret contract: one linear chevron glyph, two size tokens, three placement
// exceptions, no text-glyph arrows and no negative caret offsets. W1 owns the custom-select and
// stepper internals, so their rules are outside this guard.

const UI_DIR = new URL("../crates/consorsoffice-app/ui/", import.meta.url);
const ui = (name) => readText(fileURLToPath(new URL(name, UI_DIR)));
const cssFiles = ["shell.css", "copilot.css", "menu-bar.css", "styles.css"];
const CARET_SELECTOR = /(?:eo-chevron|eo-ribbon-caret|eo-ribbon-btn-caret|eo-home-inline-caret|eo-home-strip-btn|md-arrow|md-caret|eo-copilot-caret|eo-copilot-steps-caret|sheet-grid td\.filter-head::before|sheet-grid td\.totals-cell\.selected-cell::before)/;
const CHEVRON_SELECTOR = /(?:\.eo-chevron|\.md-arrow\b|\.eo-copilot-caret\b|\.eo-copilot-steps-caret\b|sheet-grid td\.filter-head::before|sheet-grid td\.totals-cell\.selected-cell::before)/;
const FILTER_BEFORE = /sheet-grid td\.filter-head::before/;
const W1_STEPPER = /\.eo-stepper-button \.eo-chevron|\.sb-step-btn \.eo-chevron/;
const OFFSET_PROPS = new Set(["right", "bottom", "left", "top", "margin-left", "margin-top", "margin-right", "margin-bottom", "inset", "inset-inline-start", "inset-inline-end"]);
const NEGATIVE = /(^|\s)-(?:\d|\.\d)|calc\(\s*-/;
const CARET_GLYPHS = /[▼▲▾▽△]/;

const caretRules = () => cssFiles.flatMap((name) => styleRules(ui(name)).filter((rule) => CARET_SELECTOR.test(rule.selector)).map((rule) => ({ name, ...rule })));
const prop = (rule, name) => rule.declarations.find(([key]) => key === name)?.[1];

test("caret rules have no negative offsets and no scale shrink", () => {
  const violations = [];
  for (const rule of caretRules()) {
    for (const [name, value] of rule.declarations) {
      if (OFFSET_PROPS.has(name) && NEGATIVE.test(value)) violations.push(`${rule.name} ${rule.selector} ${name}: ${value}`);
      if ((name === "transform" || name === "scale") && /scale\(/.test(value)) violations.push(`${rule.name} ${rule.selector} ${name}: ${value}`);
    }
  }
  assert.deepEqual(violations, []);
});

test("the ribbon caret sits under its label with the gap token and the menu arrow keeps its fixed slot", () => {
  const shell = styleRules(ui("shell.css"));
  const rules = (file, selector) => styleRules(ui(file)).filter((rule) => rule.selector === selector);
  const stacked = rules("shell.css", ".eo-ribbon-btn > .eo-ribbon-btn-caret, .eo-ribbon-btn > .eo-ribbon-caret, .eo-home-btn > .eo-ribbon-caret")[0];
  assert.ok(stacked, "common stacked ribbon caret rule");
  assert.equal(prop(stacked, "position"), "static");
  assert.equal(prop(stacked, "align-self"), "center");
  assert.equal(prop(stacked, "margin"), "var(--ribbon-caret-gap) 0 0");
  assert.equal(shell.some((rule) => /\.eo-ribbon-(?:btn-)?caret\b/.test(rule.selector) && prop(rule, "position") === "absolute"), false, "no absolute ribbon caret placement");
  const arrow = rules("menu-bar.css", ".md-arrow").at(-1);
  assert.ok(arrow, "menu sub arrow rule");
  assert.equal(prop(arrow, "margin-left"), "auto");
  assert.equal(prop(arrow, "display"), "inline-flex");
  assert.equal(prop(arrow, "align-items"), "center");
  assert.equal(prop(arrow, "justify-content"), "center");
  assert.equal(prop(arrow, "width"), "var(--chevron-slot)");
  assert.equal(prop(arrow, "height"), "var(--chevron-slot)");
  assert.equal(prop(arrow, "padding-left"), "0");
  const arrowIcon = rules("menu-bar.css", ".md-arrow .eo-icon")[0];
  assert.equal(prop(arrowIcon, "width"), "var(--chevron-glyph-md)");
  assert.equal(prop(arrowIcon, "height"), "var(--chevron-glyph-md)");
  const filter = rules("styles.css", ".sheet-grid td.filter-head::before, .sheet-grid td.totals-cell.selected-cell::before")[0];
  assert.ok(filter, "sheet filter cell arrow rule");
  assert.deepEqual(["right", "bottom", "width", "height"].map((name) => [name, prop(filter, name)]), [
    ["right", "3px"], ["bottom", "2px"], ["width", "18px"], ["height", "18px"],
  ]);
  assert.match(prop(filter, "mask"), /center \/ var\(--chevron-glyph-sm\) var\(--chevron-glyph-sm\) no-repeat/);
  assert.equal(shell.some((rule) => rule.selector.includes(".md-arrow")), false, "menu arrows live in menu-bar.css");
});

test("chevron sizes come only from the two glyph tokens, and the old ribbon tuples are gone", () => {
  const tokens = ui("tokens.css");
  assert.equal((tokens.match(/--chevron-glyph-sm\s*:/g) ?? []).length, 1);
  assert.equal((tokens.match(/--chevron-glyph-md\s*:/g) ?? []).length, 1);
  assert.match(tokens, /--chevron-glyph-sm:\s*12px;/);
  assert.match(tokens, /--chevron-glyph-md:\s*16px;/);
  for (const old of ["--ribbon-caret-size", "--ribbon-caret-small-width", "--ribbon-caret-small-height", "--ribbon-caret-large-width", "--ribbon-caret-large-height", "--ribbon-home-doc-caret-size"]) {
    assert.equal(new RegExp(`${old}\\s*:`).test(tokens), false, `${old} is removed`);
  }
  const violations = [];
  const allowedSize = new Set(["var(--chevron-glyph-sm)", "var(--chevron-glyph-md)", "auto", "100%", "0", "inherit"]);
  for (const rule of caretRules()) {
    if (W1_STEPPER.test(rule.selector) || !CHEVRON_SELECTOR.test(rule.selector)) continue;
    const arrowSlot = /(?:^|,)\s*\.md-arrow\s*$/.test(rule.selector);
    for (const [name, value] of rule.declarations) {
      if (["width", "height", "min-width", "min-height", "inline-size", "block-size"].includes(name) && !FILTER_BEFORE.test(rule.selector) && !allowedSize.has(value) && !(arrowSlot && value === "var(--chevron-slot)")) {
        violations.push(`${rule.name} ${rule.selector} ${name}: ${value}`);
      }
      if (["mask-size", "-webkit-mask-size"].includes(name) && !/var\(--chevron-glyph-(?:sm|md)\)/.test(value)) {
        violations.push(`${rule.name} ${rule.selector} ${name}: ${value}`);
      }
      if (["mask", "-webkit-mask"].includes(name) && /(?:px|--space-|--chevron-size|--ribbon-caret)/.test(value) && !/var\(--chevron-glyph-(?:sm|md)\)/.test(value)) {
        // The 18px filter button places a 12px token mask at its centre; everything else uses `contain`.
        violations.push(`${rule.name} ${rule.selector} ${name}: ${value}`);
      }
    }
  }
  assert.deepEqual(violations, []);
});

test("caret markup has no text-glyph arrows or border triangles", () => {
  const files = fs.readdirSync(fileURLToPath(UI_DIR)).filter((name) => /\.(?:js|html|css)$/.test(name));
  const violations = [];
  for (const name of files) {
    if (name === "doc-symbol-dialog.js") continue; // the symbol picker's own table is document data, not an arrow widget
    let text = ui(name);
    if (name.endsWith(".js")) text = text.replaceAll(/\/\*[\s\S]*?\*\//g, "").replaceAll(/^\s*\/\/.*$/gm, "");
    if (name.endsWith(".html")) text = text.replaceAll(/<!--[\s\S]*?-->/g, "");
    if (name.endsWith(".css")) text = text.replaceAll(/\/\*[\s\S]*?\*\//g, "");
    if (CARET_GLYPHS.test(text) || /\\25(?:BE|BC|B2|BD|B3)/i.test(text)) violations.push(`${name}: caret glyph character`);
    if (text.includes("eo-home-strip-arrow")) violations.push(`${name}: .eo-home-strip-arrow border triangle`);
  }
  assert.deepEqual(violations, []);
});

test("the Control modifier sign stays only in keyboard shortcut notation", () => {
  const files = fs.readdirSync(fileURLToPath(UI_DIR)).filter((name) => /\.(?:js|html|css)$/.test(name));
  const allowed = /shortcut|md-shortcut|MAC_MODIFIER_ORDER|replaceShortcut|replaceAll|⌘|⌥|⇧|match|Ctrl|looksLikeShortcut/;
  const violations = [];
  for (const name of files) {
    if (name === "doc-symbol-dialog.js") continue; // symbol picker table
    let text = ui(name);
    if (name.endsWith(".js")) text = text.replaceAll(/\/\*[\s\S]*?\*\//g, "").replaceAll(/^\s*\/\/.*$/gm, "");
    if (name.endsWith(".html")) text = text.replaceAll(/<!--[\s\S]*?-->/g, "");
    if (name.endsWith(".css")) text = text.replaceAll(/\/\*[\s\S]*?\*\//g, "");
    for (const line of text.split("\n")) {
      if (line.includes("⌃") && !allowed.test(line)) violations.push(`${name}: ${line.trim().slice(0, 80)}`);
    }
  }
  assert.deepEqual(violations, []);
});
