import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { boxWidthViolations, styleRules } from "./design-guard.mjs";
import { designDocViolations, readTokenMap } from "./design-tokens.mjs";
import { analyzeBoxWidths, collectBoxWidths, measuredWidthClass } from "./webkit-dom/box-width.mjs";
import { analyzeDialog } from "./webkit-dom/dialog-layout.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";

// PD-967: modal-doc-15 box-width specification. PD-960 has joined, so the temporary --modal-doc15-box-width-*
// tokens and the modal-doc-15-only runtime guard are retired; the three dialogs use the shared
// --control-width-{sm,md,full} tokens and the shared static/runtime box-width guards.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI = (name) => readText(path.join(REPO, "crates/consorsoffice-app/ui", name));
const TOKENS = UI("tokens.css");
const SHELL = UI("shell.css");
const DESIGN_SYSTEM = readText(path.join(REPO, "docs/design-system.md"));
const DESIGN_GUARD = readText(path.join(REPO, "scripts/design-guard.mjs"));
const BOX_WIDTH = readText(path.join(REPO, "scripts/webkit-dom/box-width.mjs"));
const DIALOG_LAYOUT = readText(path.join(REPO, "scripts/webkit-dom/dialog-layout.mjs"));
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const PARITY = readText(path.join(REPO, "docs/parity/doc.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));

const rules = styleRules(SHELL);
const ruleWith = (selector) => rules.filter((r) => r.selector.split(",").map((p) => p.trim()).includes(selector));
const declarations = (selector) => {
  const map = new Map();
  for (const rule of ruleWith(selector)) for (const [name, value] of rule.declarations) map.set(name, value);
  return map;
};

test("PD-967 box widths use the shared control-width tokens and the temporary tokens are retired", () => {
  const tokens = readTokenMap(TOKENS);
  assert.match(TOKENS, /--modal-col-count-row-width:\s*calc\(var\(--modal-col-count-label-width\) \+ var\(--modal-col-count-gap\) \+ var\(--modal-col-count-field-width\)\);/);
  assert.match(TOKENS, /--modal-col-count-field-width:\s*var\(--control-width-sm\);/);
  assert.match(TOKENS, /--modal-col-apply-field-width:\s*var\(--control-width-md\);/);
  assert.match(TOKENS, /--modal-pwd-row-width:\s*350px;/);
  assert.match(TOKENS, /--modal-pwd-field-width:\s*var\(--control-width-full\);/);
  assert.match(TOKENS, /--modal-openpwd-label-left:\s*var\(--modal-openpwd-field-left\);/);
  assert.match(TOKENS, /--modal-openpwd-field-width:\s*calc\(var\(--control-width-full\) - 2 \* var\(--modal-openpwd-field-left\)\);/);
  for (const retired of ["--modal-doc15-box-width-short", "--modal-doc15-box-width-medium", "--modal-doc15-box-width-full"]) {
    assert.equal(tokens.has(retired), false, `${retired} is retired`);
    assert.equal(TOKENS.includes(retired), false, `tokens.css does not keep ${retired}`);
  }
  assert.equal(TOKENS.includes("PD-967"), false, "tokens.css no longer carries the temporary PD-967 tokens");
  assert.equal(DESIGN_SYSTEM.includes("modal-doc-15 박스 너비 임시 규격"), false, "design-system temp row is removed");
  assert.match(DESIGN_SYSTEM, /PD-967/);
  assert.deepEqual(designDocViolations(DESIGN_SYSTEM, TOKENS), []);
});

test("static CSS guard applies to modal-doc-15 without a PD-967 exception", () => {
  assert.equal(DESIGN_GUARD.includes("modalDoc15BoxWidthViolations"), false, "the temporary modal-doc-15 static guard is removed");
  assert.deepEqual(boxWidthViolations(SHELL, "shell.css", TOKENS), []);
  for (const css of [
    "#doc-col-count-row .eo-stepper { width: 121px; }",
    "#doc-columns-dialog .custom-select { width: 162px; }",
    "#office-pwd-input.dialog-text-input { width: 227px; }",
    ".dialog-text-input { width: 340px; }",
    "#doc-columns-dialog .eo-stepper.eo-stepper { width: var(--modal-col-preview-size); }",
  ]) {
    assert.ok(boxWidthViolations(css, "negative.css", TOKENS).some((v) => v.property === "width"), css);
  }
});

test("modal-doc-15 shell rules encode the shared width tokens and alignment lines", () => {
  const pwdRow = declarations("#office-pwd-input-row");
  assert.equal(pwdRow.get("width"), "var(--modal-pwd-row-width)");
  const pwdInput = declarations("#office-pwd-input");
  assert.equal(pwdInput.get("flex"), "1 1 0");
  assert.equal(pwdInput.get("width"), "var(--modal-pwd-field-width)");
  assert.equal(pwdInput.get("min-width"), "0");
  const combo = declarations("#doc-columns-dialog .custom-select");
  assert.equal(combo.get("width"), "var(--control-width-md)");
  const count = declarations("#doc-col-count-row .eo-stepper");
  assert.equal(count.get("width"), "var(--control-width-sm)");
  const openPwd = declarations("#office-open-password-dialog .open-pwd-input");
  assert.equal(openPwd.get("width"), "var(--modal-openpwd-field-width)");
  const retired = SHELL.match(/--modal-doc15-box-width-[a-z]+/g) ?? [];
  assert.deepEqual(retired, [], "no shell rule references the retired PD-967 width tokens");
});

const box = (overrides = {}) => ({
  name: "span.eo-stepper#x",
  kind: "eo-stepper",
  classes: ["eo-stepper", "dialog-input"],
  box: { left: 100, right: 188, top: 40, bottom: 64, width: 88, height: 24 },
  fillGap: 80, leftInset: 0, trailing: false,
  inGrid: false, iconOnly: false, leadingIcon: null, colorChip: false,
  label: null,
  ...overrides,
});

test("the shared runtime box-width guard covers modal-doc-15 without a scoped module", () => {
  assert.equal(BOX_WIDTH.includes("MODAL_DOC15_DIALOGS"), false, "box-width.mjs no longer carries a modal-doc-15-only scope");
  assert.match(BOX_WIDTH, /PD-960/);
  assert.match(DIALOG_LAYOUT, /collectBoxWidths/);
  assert.match(DIALOG_LAYOUT, /analyzeBoxWidths/);
  assert.ok(typeof collectBoxWidths === "function");

  const tokens = { sm: 88, md: 136, full: "100%" };
  const stepper = box({ name: "span.eo-stepper#doc-col-count", label: { name: "label", text: "단 개수:", relation: "beside", gap: 8, left: 50, right: 92 } });
  const combo = box({ name: "button.combo", kind: "custom-select", classes: ["custom-select-trigger"], box: { left: 100, right: 236, top: 40, bottom: 64, width: 136, height: 24 }, fillGap: 20, label: { name: "label", text: "가", relation: "beside", gap: 8, left: 50, right: 92 } });
  assert.equal(measuredWidthClass(stepper, tokens), "sm");
  assert.equal(measuredWidthClass(combo, tokens), "md");
  assert.deepEqual(analyzeBoxWidths("doc-columns-dialog", [stepper, combo], tokens), []);

  const overlong = box({ name: "span.eo-stepper#doc-col-count", box: { left: 100, right: 221, top: 40, bottom: 64, width: 121, height: 24 }, fillGap: 10 });
  const violations = analyzeBoxWidths("doc-columns-dialog", [overlong], tokens);
  assert.ok(violations.some((v) => v.rule === "token"), "a 121px number box is refused by the shared guard");

  const dialogViolations = analyzeDialog({
    dialogId: "doc-columns-dialog",
    controls: [],
    units: [],
    clipped: [],
    classes: [],
    labels: [],
    labelGaps: [],
    boxWidths: [overlong],
  });
  assert.ok(dialogViolations.some((v) => v.key.includes("doc-columns-dialog") && /box-width|width|token/.test(v.key)));
});

test("PD-967 policy entry, PD-779 amendment, parity rows, weights and vacant numbers are registered", () => {
  assert.match(POLICY, /^## PD-967: .*박스 너비 규격/m);
  assert.match(POLICY, /- \*\*Decision \(`PD-967`\)\*\*/);
  const section779 = POLICY.slice(POLICY.indexOf("## PD-779:"), POLICY.indexOf("## PD-780:"));
  assert.match(section779, /PD-967/);
  assert.match(section779, /--control-width-sm/);
  assert.match(POLICY, /scripts\/test-webui-modal-doc-15-width-pd967\.mjs/);
  assert.equal((PARITY.match(/PD-967/g) ?? []).length >= 3, true, "columns, protect and open-password parity rows record PD-967");
  assert.equal(PARITY.includes("임시 인셋"), false, "parity rows no longer describe a temporary inset");
  assert.ok(Number.isFinite(WEIGHTS["test-webui-modal-doc-15-width-pd967.mjs"]) && WEIGHTS["test-webui-modal-doc-15-width-pd967.mjs"] >= 1);
  for (const reserved of [956, 957, 958, 959, 966]) assert.ok(KNOWN_VACANT_PD_NUMBERS.has(reserved), `PD-${reserved} remains reserved vacant`);
  for (const used of [955, 960]) assert.equal(KNOWN_VACANT_PD_NUMBERS.has(used), false, `PD-${used} is used, not vacant`);
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(967), false, "PD-967 is used, not vacant");
});
