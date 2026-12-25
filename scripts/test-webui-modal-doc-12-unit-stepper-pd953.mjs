import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { styleRules } from "./design-guard.mjs";
import { designDocViolations, readTokenMap, tokenPx } from "./design-tokens.mjs";
import { analyzeLabelGaps } from "./webkit-dom/label-gap.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";

// PD-953: modal-doc-12 unit/stepper fields use the 946 one-box form ahead of its merge. The screen rules
// put the value and unit together at the left inset of one bordered box and the stacked chevrons inside the
// right end (16px column, 6x3.5px glyphs) with no separate stepper box, divider or right-edge unit. When
// 946 joins, remove the screen block and these temporary tokens together.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI = (name) => readText(path.join(REPO, "crates/consorsoffice-app/ui", name));
const TOKENS = UI("tokens.css");
const SHELL = UI("shell.css");
const HTML = UI("index.html");
const STEPPER_JS = UI("number-stepper.js");
const DESIGN_SYSTEM = readText(path.join(REPO, "docs/design-system.md"));
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const PARITY = readText(path.join(REPO, "docs/parity/doc.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));

const TARGET = /^#doc-(?:font|paragraph|tabs)-dialog(?:[\s.>:]|$)/;
const rules = styleRules(SHELL);
const ruleWith = (selector) => rules.filter((r) => r.selector.split(",").map((p) => p.trim()).includes(selector));
const declarations = (selector) => {
  const map = new Map();
  for (const rule of ruleWith(selector)) for (const [name, value] of rule.declarations) map.set(name, value);
  return map;
};

test("PD-953 tokens define the doc unit/stepper form on the shared inset and stay scoped to the doc dialogs", () => {
  const tokens = readTokenMap(TOKENS);
  assert.equal(tokenPx(tokens, "--modal-doc-stepper-width"), 16);
  assert.equal(tokenPx(tokens, "--modal-doc-stepper-glyph-width"), 6);
  assert.equal(tokenPx(tokens, "--modal-doc-stepper-glyph-height"), 3.5);
  assert.equal(tokenPx(tokens, "--modal-doc-field-inset"), 9);
  assert.match(TOKENS, /--modal-doc-field-inset:\s*var\(--control-padding-x\);/);
  assert.match(TOKENS, /PD-953/);
  assert.match(TOKENS, /952 inset token/);
  assert.match(DESIGN_SYSTEM, /PD-953/);
  assert.match(DESIGN_SYSTEM, /946/);
  assert.match(DESIGN_SYSTEM, /\| modal-doc-12 단위·스테퍼 임시 양식 \| `--modal-doc-stepper-width`/);
  assert.deepEqual(designDocViolations(DESIGN_SYSTEM, TOKENS), []);
});

test("the PD-953 screen block builds one bordered box with value+unit at left and chevrons at the right end", () => {
  const blockStart = SHELL.indexOf("/* PD-953:");
  const blockEnd = SHELL.indexOf("/* 모달 전수 매칭 배치 20(PD-607)", blockStart);
  assert.ok(blockStart >= 0 && blockEnd > blockStart, "the PD-953 screen block exists");
  const block = SHELL.slice(blockStart, blockEnd);
  assert.match(block, /when 946 joins|946 joins/i);
  for (const legacy of ["--stepper-gap", "--stepper-radius", "--stepper-divider", "--stepper-fill-bg", "--stepper-glyph-offset"]) {
    assert.equal(block.includes(legacy), false, `PD-953 block has no legacy stepper token ${legacy}`);
  }
  const blockRules = styleRules(block);
  for (const rule of blockRules) {
    const parts = rule.selector.split(",").map((p) => p.trim()).filter(Boolean);
    assert.ok(parts.every((part) => TARGET.test(part)), `PD-953 selector stays in the three doc dialogs: ${rule.selector}`);
    assert.equal(/\.custom-select-arrow/.test(rule.selector), false, `PD-953 block does not redraw the combo caret: ${rule.selector}`);
  }

  for (const dialog of ["#doc-font-dialog", "#doc-paragraph-dialog", "#doc-tabs-dialog"]) {
    const wrapper = declarations(`${dialog} .eo-stepper.eo-stepper`);
    assert.equal(wrapper.get("grid-template-columns"), "auto auto minmax(0, 1fr) var(--modal-doc-stepper-width)");
    assert.equal(wrapper.get("padding"), "0 0 0 var(--modal-doc-field-inset)");
    assert.equal(wrapper.get("border"), "var(--control-border-width) solid var(--color-border-input)");
    assert.equal(wrapper.get("background"), "var(--color-surface)");
    assert.equal(wrapper.get("text-align"), "left");
  }
  const input = declarations("#doc-font-dialog .eo-stepper > input.eo-stepper-input.eo-stepper-input");
  assert.equal(input.get("inline-size"), "auto !important");
  assert.equal(input.get("text-align"), "left");
  assert.equal(input.get("border"), "0");
  assert.equal(input.get("padding"), "0");
  assert.equal(input.get("background"), "transparent");
  assert.equal(input.get("field-sizing"), "content");
  assert.equal(input.get("font-variant-numeric"), "tabular-nums");
  const linevalue = declarations("#doc-paragraph-dialog #doc-paragraph-linevalue.eo-stepper-input.eo-stepper-input");
  assert.equal(linevalue.get("text-align"), "left");
  assert.equal(linevalue.get("field-sizing"), "content");

  const unit = declarations("#doc-font-dialog .eo-stepper > .dialog-unit");
  assert.equal(unit.get("grid-area"), "1 / 2");
  assert.equal(unit.get("border"), "0");
  assert.equal(unit.get("padding"), "0");
  assert.equal(unit.get("background"), "transparent");
  assert.equal(unit.get("font-size"), "inherit");
  assert.equal(unit.get("color"), "inherit");
  const unitRule = rules.find((r) => r.selector.split(",").map((p) => p.trim()).includes("#doc-font-dialog .eo-stepper > .dialog-unit"));
  assert.ok(unitRule);
  assert.equal(unitRule.selector.split(",").length, 3, "the unit reset applies to exactly the three doc dialogs");

  const buttons = declarations("#doc-font-dialog .eo-stepper > .eo-stepper-buttons");
  assert.equal(buttons.get("grid-area"), "1 / 4");
  assert.equal(buttons.get("inline-size"), "var(--modal-doc-stepper-width)");
  assert.equal(buttons.get("border"), "0");
  assert.equal(buttons.get("border-radius"), "0");
  assert.equal(buttons.get("background"), "transparent");
  const divider = declarations("#doc-font-dialog .eo-stepper > .eo-stepper-buttons::after");
  assert.equal(divider.get("content"), "none");
  assert.equal(blockRules.some((r) => /\.eo-stepper-buttons::after/.test(r.selector) && r.declarations.some(([n, v]) => n === "content" && v !== "none")), false, "no separate divider is generated");

  const glyph = declarations("#doc-font-dialog .eo-stepper-button .eo-chevron");
  assert.equal(glyph.get("inline-size"), "var(--modal-doc-stepper-glyph-width)");
  assert.equal(glyph.get("block-size"), "var(--modal-doc-stepper-glyph-height)");
  assert.equal(glyph.get("transform"), "none");
  assert.match(SHELL, /#doc-tabs-dialog #doc-tab-pos \{ padding: 0 var\(--modal-doc-field-inset\); text-align: left; \}/);
});

test("the doc dialogs keep their unit markup inside the stepper and the value stepper script supplies field sizing", () => {
  assert.match(HTML, /id="doc-paragraph-left"[^>]*\/><span class="dialog-unit">cm<\/span>/);
  assert.match(HTML, /id="doc-paragraph-linevalue"[^>]*data-stepper="true"/);
  assert.match(HTML, /id="doc-tab-default"[^>]*type="number"/);
  assert.match(STEPPER_JS, /PD-953/);
  assert.match(STEPPER_JS, /field-sizing/);
  assert.match(STEPPER_JS, /bindValueSync/);
  assert.match(STEPPER_JS, /makeWidthSync/);
});

test("combos stay single chevron-down and the doc parity rows record the new unit/stepper form", () => {
  for (const line of PARITY.split("\n").filter((row) => /^\| 홈 ▸ (글꼴|단락) \|/.test(row) && /PD-953/.test(row))) {
    assert.ok(line.includes("PD-953"), "parity rows name PD-953");
  }
  assert.equal((PARITY.match(/PD-953/g) ?? []).length >= 3, true, "font, paragraph and tabs parity rows record PD-953");
  const masked = SHELL.match(/--combo-caret-mask|--combo-caret-size/g) ?? [];
  assert.deepEqual(masked, [], "no stacked combo caret token returns");
});

test("PD-953 keeps label gap analysis within the shared tokens", () => {
  const gaps = [{ label: "label.dialog-label", labelText: "왼쪽:", control: "span.eo-stepper", relation: "beside", gap: 8, elementGap: 8 }];
  assert.deepEqual(analyzeLabelGaps("doc-paragraph-dialog", gaps, { beside: 8, above: 10 }), []);
  const over = analyzeLabelGaps("doc-paragraph-dialog", [{ ...gaps[0], gap: 9.5 }], { beside: 8, above: 10 });
  assert.equal(over.length, 1);
});

test("PD-953 policy entry, weights and vacant numbers are registered", () => {
  assert.match(POLICY, /^## PD-953: .*단위.*스테퍼/m);
  assert.match(POLICY, /- \*\*Decision \(`PD-953`\)\*\*/);
  assert.match(POLICY, /scripts\/test-webui-modal-doc-12-unit-stepper-pd953\.mjs/);
  assert.ok(Number.isFinite(WEIGHTS["test-webui-modal-doc-12-unit-stepper-pd953.mjs"]) && WEIGHTS["test-webui-modal-doc-12-unit-stepper-pd953.mjs"] >= 1);
  for (const reserved of [946, 948, 949, 950, 951, 952]) assert.ok(KNOWN_VACANT_PD_NUMBERS.has(reserved), `PD-${reserved} remains reserved vacant`);
  for (const used of [940, 941, 942, 943, 944, 945, 947]) assert.equal(KNOWN_VACANT_PD_NUMBERS.has(used), false, `PD-${used} is used, not vacant`);
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(953), false, "PD-953 is used, not vacant");
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(940), false, "PD-940 remains used");
});
