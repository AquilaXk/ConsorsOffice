import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { stepperGeometryViolations, styleRules } from "./design-guard.mjs";
import { designDocViolations, readTokenMap, tokenPx } from "./design-tokens.mjs";
import { analyzeLabelGaps } from "./webkit-dom/label-gap.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";

// PD-1092: modal-doc-15 unit/stepper fields used a temporary 946 one-box form ahead of its merge. PD-946 and
// PD-952 have joined, so the screen block and --modal-doc15-* temporary tokens are retired and the doc
// dialogs use the shared .eo-stepper rules and --stepper-* tokens. This test pins that retirement.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI = (name) => readText(path.join(REPO, "crates/consorsoffice-app/ui", name));
const TOKENS = UI("tokens.css");
const SHELL = UI("shell.css");
const TOOLBAR = UI("toolbar.css");
const HTML = UI("index.html");
const STEPPER_JS = UI("number-stepper.js");
const DESIGN_SYSTEM = readText(path.join(REPO, "docs/design-system.md"));
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const PARITY = readText(path.join(REPO, "docs/parity/doc.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));

const TARGET = /^#(?:doc-columns-dialog|office-password-dialog|office-open-password-dialog)(?:[\s.>:]|$)/;
const rules = styleRules(SHELL);
const ruleWith = (selector) => rules.filter((r) => r.selector.split(",").map((p) => p.trim()).includes(selector));
const declarations = (selector) => {
  const map = new Map();
  for (const rule of ruleWith(selector)) for (const [name, value] of rule.declarations) map.set(name, value);
  return map;
};

test("PD-1092 temporary tokens are retired in favour of the shared stepper and inset tokens", () => {
  const tokens = readTokenMap(TOKENS);
  assert.equal(tokenPx(tokens, "--stepper-width"), 16);
  assert.equal(tokenPx(tokens, "--stepper-glyph-width"), 6);
  assert.equal(tokenPx(tokens, "--stepper-glyph-height"), 3.5);
  for (const retired of ["--modal-doc15-field-inset", "--modal-doc15-stepper-width", "--modal-doc15-stepper-glyph-width", "--modal-doc15-stepper-glyph-height"]) {
    assert.equal(tokens.has(retired), false, `${retired} is retired`);
  }
  assert.equal(TOKENS.includes("--modal-doc15-"), false, "tokens.css no longer carries the temporary PD-1092 tokens");
  assert.match(DESIGN_SYSTEM, /PD-946/);
  assert.equal(DESIGN_SYSTEM.includes("modal-doc-15 단위·스테퍼 임시 양식"), false, "design-system temp row is removed");
  assert.deepEqual(designDocViolations(DESIGN_SYSTEM, TOKENS), []);
});

test("the PD-1092 screen block is gone and the modal-doc-15 dialogs inherit the shared one-box form", () => {
  assert.equal(SHELL.includes("/* PD-955:"), false, "the temporary PD-955 screen block is removed");
  assert.equal(SHELL.includes("/* PD-1092:"), false, "the temporary PD-1092 screen block is removed");
  assert.equal(SHELL.includes("--modal-doc15-"), false, "no screen rule references the retired modal-doc-15 tokens");
  assert.deepEqual(stepperGeometryViolations(SHELL, "shell.css", TOKENS, { requireRules: false }), [], "shell.css passes the shared stepper geometry guard without PD-1092 exceptions");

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

  const countField = declarations("#doc-col-count-row .eo-stepper");
  assert.equal(countField.get("width"), "var(--modal-col-count-field-width)");
  assert.equal(countField.get("height"), "var(--control-height-sm)");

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

  for (const dialog of ["#doc-columns-dialog", "#office-password-dialog", "#office-open-password-dialog"]) {
    const screenRules = rules.filter((rule) => rule.selector.split(",").some((part) => TARGET.test(part.trim())));
    for (const rule of screenRules) {
      assert.equal(/\.custom-select-arrow/.test(rule.selector), false, `${dialog} rules do not redraw the combo caret: ${rule.selector}`);
      assert.equal(/\.eo-stepper(?:-buttons|-button)?(?![\w-])/.test(rule.selector), false, `${dialog} has no screen-specific stepper appearance override: ${rule.selector}`);
    }
  }

  const sharedTextInput = declarations(".tool-dialog .dialog-text-input");
  assert.equal(sharedTextInput.get("padding"), "0 var(--control-padding-x) 0 calc(var(--control-inset-sm) - var(--control-border-width))");
  // PD-1066: the combo trigger keeps the shared toolbar rule; no per-dialog combo part override remains.
  const perDialogCombo = declarations("#doc-columns-dialog .custom-select-trigger");
  assert.equal(perDialogCombo.size, 0, "no per-dialog combo trigger override remains");
  const combo = new Map();
  for (const rule of styleRules(TOOLBAR)) {
    if (!rule.selector.split(",").map((part) => part.trim()).includes(".custom-select-trigger")) continue;
    for (const [name, value] of rule.declarations) combo.set(name, value);
  }
  assert.equal(combo.get("padding"), "0 var(--picker-padding-end) 0 calc(var(--control-inset-sm) - var(--control-border-width))");
});

test("the doc columns dialog keeps its unit markup inside the stepper and the shared stepper script supplies field sizing", () => {
  assert.match(HTML, /id="doc-col-count"[^>]*class="dialog-input"[^>]*type="number"/);
  assert.match(HTML, /id="doc-col-gap"[^>]*\/><span class="dialog-unit">mm<\/span>/);
  assert.match(HTML, /id="doc-col-w1"[^>]*\/><span class="dialog-unit">mm<\/span>/);
  assert.match(HTML, /id="doc-col-w2"[^>]*\/><span class="dialog-unit">mm<\/span>/);
  assert.equal(/id="doc-col-count"[^>]*\/><span class="dialog-unit"/.test(HTML), false, "the visible count field keeps no unit");
  assert.match(STEPPER_JS, /PD-946/);
  assert.equal(STEPPER_JS.includes("PD-955"), false, "the temporary PD-955 script branch is removed");
  assert.equal(STEPPER_JS.includes("PD-1092"), false, "the temporary PD-1092 script branch is removed");
  assert.equal(STEPPER_JS.includes("#doc-columns-dialog"), false, "the stepper script has no modal-doc-15 screen scope");
  assert.match(STEPPER_JS, /field-sizing/);
  assert.match(STEPPER_JS, /bindValueSync/);
  assert.match(STEPPER_JS, /makeWidthSync/);
});

test("combos stay single chevron-down and the modal-doc-15 parity rows record the shared one-box form and inset", () => {
  assert.equal((PARITY.match(/PD-1092/g) ?? []).length >= 3, true, "columns, protect and open-password parity rows record PD-1092");
  assert.equal(PARITY.includes("임시 인셋"), false, "parity rows no longer describe a temporary inset");
  assert.match(PARITY, /\| 레이아웃 ▸ 페이지 설정 \| 단 ▸ 하나·둘·셋·왼쪽·오른쪽·기타 단 \|[^\n]*PD-1092[^\n]*한 상자 양식/);
  assert.match(PARITY, /\| 파일 \| 열기 \| 열기… \|[^\n]*PD-1092[^\n]*공통 인셋 10px/);
  assert.match(PARITY, /\| 파일 \| 정보 ▸ 문서 보호 ▸ 암호로 암호화 \|[^\n]*PD-1092[^\n]*공통 인셋 10px/);
  const masked = SHELL.match(/--combo-caret-mask|--combo-caret-size/g) ?? [];
  assert.deepEqual(masked, [], "no stacked combo caret token returns");
});

test("PD-1092 keeps label gap analysis within the shared tokens", () => {
  const gaps = [{ label: "label.dialog-label", labelText: "단 개수:", control: "span.eo-stepper", relation: "beside", gap: 8, elementGap: 8 }];
  assert.deepEqual(analyzeLabelGaps("doc-columns-dialog", gaps, { beside: 8, above: 10 }), []);
  const over = analyzeLabelGaps("doc-columns-dialog", [{ ...gaps[0], gap: 9.5 }], { beside: 8, above: 10 });
  assert.equal(over.length, 1);
});

test("PD-1092 policy entry, weights and vacant numbers are registered", () => {
  assert.match(POLICY, /^## PD-1092: .*단위.*스테퍼.*양식/m);
  assert.match(POLICY, /- \*\*Decision \(`PD-1092`\)\*\*/);
  assert.match(POLICY, /scripts\/test-webui-modal-doc-15-unit-stepper-pd1092\.mjs/);
  assert.ok(Number.isFinite(WEIGHTS["test-webui-modal-doc-15-unit-stepper-pd1092.mjs"]) && WEIGHTS["test-webui-modal-doc-15-unit-stepper-pd1092.mjs"] >= 1);
  for (const reserved of [948, 966]) assert.ok(KNOWN_VACANT_PD_NUMBERS.has(reserved), `PD-${reserved} remains reserved vacant`);
  for (const used of [934, 940, 946, 949, 950, 952, 953, 954, 955, 956, 957, 958, 959, 960, 961, 962, 1092]) assert.equal(KNOWN_VACANT_PD_NUMBERS.has(used), false, `PD-${used} is used, not vacant`);
});
