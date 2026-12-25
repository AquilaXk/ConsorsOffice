import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { styleRules } from "./design-guard.mjs";
import { designDocViolations, readTokenMap, tokenPx } from "./design-tokens.mjs";
import { analyzeLabelGaps } from "./webkit-dom/label-gap.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";

// PD-953: modal-doc-12 unit/stepper fields used a temporary 946 one-box form ahead of its merge. PD-946 has
// joined, so the screen block and --modal-doc-* temporary tokens are retired and the doc dialogs use the
// shared .eo-stepper rules and --stepper-* tokens. This test pins that retirement.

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

test("PD-953 temporary tokens are retired in favour of the shared stepper tokens", () => {
  const tokens = readTokenMap(TOKENS);
  assert.equal(tokenPx(tokens, "--stepper-width"), 16);
  assert.equal(tokenPx(tokens, "--stepper-glyph-width"), 6);
  assert.equal(tokenPx(tokens, "--stepper-glyph-height"), 3.5);
  for (const retired of ["--modal-doc-field-inset", "--modal-doc-stepper-width", "--modal-doc-stepper-glyph-width", "--modal-doc-stepper-glyph-height"]) {
    assert.equal(tokens.has(retired), false, `${retired} is retired`);
  }
  assert.equal(TOKENS.includes("PD-953"), false, "tokens.css no longer carries the temporary PD-953 block");
  assert.match(DESIGN_SYSTEM, /PD-946/);
  assert.equal(DESIGN_SYSTEM.includes("modal-doc-12 단위·스테퍼 임시 양식"), false, "design-system temp row is removed");
  assert.deepEqual(designDocViolations(DESIGN_SYSTEM, TOKENS), []);
});

test("the PD-953 screen block is gone and the doc dialogs inherit the shared one-box form", () => {
  assert.equal(SHELL.includes("/* PD-953:"), false, "the temporary PD-953 screen block is removed");
  assert.equal(SHELL.includes("--modal-doc-field-inset"), false, "no doc screen rule references the retired inset token");
  assert.equal(SHELL.includes("--modal-doc-stepper-width"), false, "no doc screen rule references the retired stepper width");

  const wrapper = declarations(".eo-stepper.eo-stepper");
  assert.equal(wrapper.get("grid-template-columns"), "auto auto minmax(0, 1fr) var(--stepper-width)");
  assert.equal(wrapper.get("padding"), "0 0 0 calc(var(--control-inset-sm) - var(--control-border-width))");
  assert.equal(wrapper.get("border"), "var(--control-border-width) solid var(--color-border-input)");
  assert.equal(wrapper.get("background"), "var(--color-surface)");
  assert.equal(wrapper.get("text-align"), "left");

  const input = declarations('.eo-stepper > input[type="number"].eo-stepper-input.eo-stepper-input');
  assert.equal(input.get("inline-size"), "auto !important");
  assert.equal(input.get("text-align"), "left");
  assert.equal(input.get("border"), "0");
  assert.equal(input.get("padding"), "0");
  assert.equal(input.get("background"), "transparent");
  assert.equal(input.get("field-sizing"), "content");
  assert.equal(input.get("font-variant-numeric"), "tabular-nums");

  const linevalue = declarations("#doc-paragraph-dialog #doc-paragraph-linevalue.eo-stepper-input");
  assert.equal(linevalue.get("text-align"), "left");
  assert.equal(linevalue.get("font-variant-numeric"), "tabular-nums");
  assert.equal(linevalue.get("field-sizing"), "content");
  assert.equal(linevalue.get("border"), "0");
  assert.equal(linevalue.get("padding"), "0");
  assert.equal(linevalue.get("background"), "transparent");

  const tabPos = declarations("#doc-tabs-dialog #doc-tab-pos");
  assert.equal(tabPos.get("text-align"), "left");
  assert.equal(tabPos.get("padding"), "0 var(--control-padding-x)");
  assert.equal(tabPos.get("font-variant-numeric"), "tabular-nums");

  const unit = declarations(".eo-stepper > .dialog-unit");
  assert.equal(unit.get("grid-area"), "1 / 2");
  assert.equal(unit.get("border"), "0");
  assert.equal(unit.get("padding"), "0");
  assert.equal(unit.get("background"), "transparent");
  assert.equal(unit.get("font-size"), "inherit");
  assert.equal(unit.get("color"), "inherit");

  const buttons = declarations(".eo-stepper-buttons");
  assert.equal(buttons.get("border"), "0");
  assert.equal(buttons.get("border-radius"), "0");
  assert.equal(buttons.get("background"), "transparent");
  assert.equal(rules.some((r) => /\.eo-stepper-buttons::after/.test(r.selector) && r.declarations.some(([n, v]) => n === "content" && v !== "none")), false, "no separate divider is generated");

  for (const dialog of ["#doc-font-dialog", "#doc-paragraph-dialog", "#doc-tabs-dialog"]) {
    const screenRules = rules.filter((rule) => rule.selector.split(",").some((part) => TARGET.test(part.trim())));
    for (const rule of screenRules) {
      assert.equal(/\.custom-select-arrow/.test(rule.selector), false, `${dialog} rules do not redraw the combo caret: ${rule.selector}`);
    }
  }
});

test("the doc dialogs keep their unit markup inside the stepper and the value stepper script supplies field sizing", () => {
  assert.match(HTML, /id="doc-paragraph-left"[^>]*\/><span class="dialog-unit">cm<\/span>/);
  assert.match(HTML, /id="doc-paragraph-linevalue"[^>]*data-stepper="true"/);
  assert.match(HTML, /id="doc-tab-default"[^>]*type="number"/);
  assert.match(STEPPER_JS, /PD-946/);
  assert.match(STEPPER_JS, /field-sizing/);
  assert.match(STEPPER_JS, /bindValueSync/);
  assert.match(STEPPER_JS, /makeWidthSync/);
  assert.match(STEPPER_JS, /input\[data-stepper="true"\]/);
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
  for (const reserved of [948, 949, 950]) assert.ok(KNOWN_VACANT_PD_NUMBERS.has(reserved), `PD-${reserved} remains reserved vacant`);
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(951), false, "PD-951 is used, not vacant");
  for (const used of [940, 941, 942, 943, 944, 945, 946, 947, 952]) assert.equal(KNOWN_VACANT_PD_NUMBERS.has(used), false, `PD-${used} is used, not vacant`);
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(953), false, "PD-953 is used, not vacant");
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(940), false, "PD-940 remains used");
});
