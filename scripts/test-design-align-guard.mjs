import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { styleRules } from "./design-guard.mjs";
import { readText } from "./test-support/read-text.mjs";

// Box alignment standard (QA 2026-12-24, revised PD-946): select/combobox/color values are left-aligned,
// and the unit/stepper form puts the numeric value and its attached unit together at the left of the box
// with tabular digits; the up/down chevrons sit inside the box's right end. The only centered box selectors
// are the symbol code label and the slide layout thumbnail option; color swatch chips have no text and no center rule.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(ROOT, rel));
const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const CSS_FILES = [
  "crates/consorsoffice-app/ui/styles.css",
  "crates/consorsoffice-app/ui/shell.css",
  "crates/consorsoffice-app/ui/toolbar.css",
  "crates/consorsoffice-app/ui/base.css",
  "crates/consorsoffice-app/ui/board.css",
  "crates/consorsoffice-app/ui/content.css",
  "apps/hwp-studio/src/styles/custom-select.css",
  "apps/hwp-studio/src/eo-overrides.css",
  "apps/hwp-studio/src/styles/modal-dialogs.css",
];

const BOX_TAGS = new Set(["input", "select", "textarea", "option"]);
const BOX_CLASSES = new Set([
  "dialog-input",
  "dialog-text-input",
  "dialog-select",
  "dialog-swatch-chip",
  "dialog-swatch-text",
  "custom-select-trigger",
  "custom-select-value",
  "custom-select-option",
  "sb-combo",
  "sb-select",
  "sb-size-input",
  "sb-ls-select",
  "sb-spacing-input",
  "pages-insp-size",
  "pages-insp-num",
  "eo-ribbon-time-input",
  "eo-ribbon-popup-input",
  "eo-stepper-input",
  "sheet-fmt-format-list",
  "cell-ref",
  "symbol-code-label",
  "hwp-tc-input",
  "hwp-rc-count",
  "hwp-zoom-input",
  "hwp-nn-input",
]);
const BOX_IDS = new Set(["sheet-tc-other-char"]);
const NUMERIC_CLASSES = new Set([
  "sb-size-input",
  "sb-ls-select",
  "sb-spacing-input",
  "pages-insp-size",
  "pages-insp-num",
  "eo-ribbon-time-input",
  "eo-ribbon-popup-input",
  "eo-stepper-input",
  "hwp-tc-input",
  "hwp-rc-count",
  "hwp-zoom-input",
  "hwp-nn-input",
]);
const SELECT_VALUE_CLASSES = new Set([
  "custom-select-trigger",
  "custom-select-value",
  "custom-select-option",
  "dialog-select",
  "sb-combo",
  "sb-select",
  "dialog-swatch-text",
  "sheet-fmt-format-list",
  "cell-ref",
]);

// The exact centered box selectors allowed by the standard.
const CENTER_BOX_EXCEPTIONS = [
  "#symbol-picker-dialog .symbol-code-label",
  ".slide-layout-grid-menu .custom-select-option",
];

function selectorParts(selector) {
  const parts = [];
  let part = "";
  let depth = 0;
  for (const ch of selector) {
    if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    if (ch === "," && depth === 0) {
      parts.push(part.trim());
      part = "";
      continue;
    }
    part += ch;
  }
  parts.push(part.trim());
  return parts.filter(Boolean);
}

function targetCompound(selector) {
  let depth = 0;
  let start = 0;
  for (let i = 0; i < selector.length; i += 1) {
    const ch = selector[i];
    if (ch === "(" || ch === "[") depth += 1;
    else if (ch === ")" || ch === "]") depth -= 1;
    else if (depth === 0 && (/\s/.test(ch) || ch === ">" || ch === "+" || ch === "~")) start = i + 1;
  }
  return selector.slice(start).trim();
}

function classesOf(compound) {
  return [...compound.matchAll(/\.([a-zA-Z_][\w-]*)/g)].map((m) => m[1]);
}

function isBoxSelector(selector) {
  return selectorParts(selector).some((part) => {
    const compound = targetCompound(part);
    if (compound.includes("::")) return false;
    const tag = /^([a-zA-Z][\w-]*)/.exec(compound)?.[1]?.toLowerCase();
    if (tag && BOX_TAGS.has(tag)) return true;
    if (classesOf(compound).some((name) => BOX_CLASSES.has(name))) return true;
    return [...BOX_IDS].some((id) => compound.includes(`#${id}`));
  });
}

function isNumericSelector(selector) {
  return selectorParts(selector).some((part) => {
    const compound = targetCompound(part);
    if (compound.includes("::")) return false;
    return classesOf(compound).some((name) => NUMERIC_CLASSES.has(name));
  });
}

function isSelectValueSelector(selector) {
  return selectorParts(selector).some((part) => {
    const compound = targetCompound(part);
    if (compound.includes("::")) return false;
    return classesOf(compound).some((name) => SELECT_VALUE_CLASSES.has(name));
  });
}

const allRules = CSS_FILES.map((file) => ({ file, rules: styleRules(read(file)) }));
const rulesIn = (file) => allRules.find((entry) => entry.file === file).rules;

const declaration = (rules, selectorPart, property) => {
  for (const rule of rules) {
    const parts = selectorParts(rule.selector);
    if (!parts.includes(selectorPart)) continue;
    const found = rule.declarations.find(([name]) => name === property);
    if (found) return found[1];
  }
  return undefined;
};

test("box selectors with text-align center match the exception list exactly", () => {
  const centered = [];
  for (const { file, rules } of allRules) {
    for (const rule of rules) {
      if (!isBoxSelector(rule.selector)) continue;
      const center = rule.declarations.find(([name, value]) => name === "text-align" && value === "center");
      if (center) centered.push({ file, selector: rule.selector.trim() });
    }
  }
  assert.deepEqual(
    centered.map((entry) => entry.selector).sort(byCodeUnit),
    [...CENTER_BOX_EXCEPTIONS].sort(byCodeUnit),
    `centered box selectors changed: ${centered.map((entry) => `${entry.file}: ${entry.selector}`).join(" | ")}`,
  );
});

test("select, combobox and color values stay left-aligned", () => {
  const bad = [];
  for (const { file, rules } of allRules) {
    for (const rule of rules) {
      if (!isSelectValueSelector(rule.selector)) continue;
      const align = rule.declarations.find(([name]) => name === "text-align");
      if (!align) continue;
      if (align[1] === "left" || align[1] === "start") continue;
      if (CENTER_BOX_EXCEPTIONS.includes(rule.selector.trim()) && align[1] === "center") continue;
      bad.push(`${file}: ${rule.selector} text-align: ${align[1]}`);
    }
  }
  assert.deepEqual(bad, [], "select/combobox/color values must be left-aligned");
});

test("numeric inputs of the unit/stepper form are left-aligned with tabular-nums", () => {
  const bad = [];
  for (const { file, rules } of allRules) {
    for (const rule of rules) {
      const align = rule.declarations.find(([name]) => name === "text-align");
      if (!align || !isNumericSelector(rule.selector)) continue;
      const numeric = rule.declarations.some(([name, value]) => name === "font-variant-numeric" && value.includes("tabular-nums"));
      if ((align[1] !== "left" && align[1] !== "start") || !numeric) bad.push(`${file}: ${rule.selector} (text-align: ${align[1]}, tabular: ${numeric})`);
    }
  }
  const required = [
    ["crates/consorsoffice-app/ui/styles.css", ".sb-size-input"],
    ["crates/consorsoffice-app/ui/shell.css", ".tool-dialog .dialog-input"],
    ["crates/consorsoffice-app/ui/shell.css", '.eo-stepper > input[type="number"].eo-stepper-input.eo-stepper-input'],
    ["crates/consorsoffice-app/ui/shell.css", ".pages-insp-size"],
    ["crates/consorsoffice-app/ui/shell.css", ".pages-insp-num"],
    ["crates/consorsoffice-app/ui/shell.css", ".eo-ribbon-time-input"],
    ["crates/consorsoffice-app/ui/shell.css", ".eo-ribbon-popup-input"],
    ["crates/consorsoffice-app/ui/toolbar.css", "input.sb-ls-select"],
    ["crates/consorsoffice-app/ui/toolbar.css", ".sb-spacing-input"],
  ];
  for (const [file, selector] of required) {
    const rules = rulesIn(file);
    assert.equal(declaration(rules, selector, "text-align"), "left", `${file} ${selector} text-align`);
    assert.match(declaration(rules, selector, "font-variant-numeric") ?? "", /tabular-nums/, `${file} ${selector} tabular-nums`);
  }
  const hwp = rulesIn("apps/hwp-studio/src/eo-overrides.css");
  assert.equal(declaration(hwp, 'input[type="number"].dialog-input', "text-align"), "left");
  assert.match(declaration(hwp, 'input[type="number"].dialog-input', "font-variant-numeric") ?? "", /tabular-nums/);
  const hwpModal = rulesIn("apps/hwp-studio/src/styles/modal-dialogs.css");
  for (const selector of [".hwp-tc-input", ".hwp-rc-count", ".hwp-zoom-box input.dialog-input", ".hwp-nn-field input.dialog-input"]) {
    assert.equal(declaration(hwpModal, selector, "text-align"), "left", `${selector} text-align`);
    assert.match(declaration(hwpModal, selector, "font-variant-numeric") ?? "", /tabular-nums/, `${selector} tabular-nums`);
  }
  assert.deepEqual(bad, [], "numeric inputs of the unit/stepper form must be left-aligned with tabular-nums");
});

test("the unit stepper layout is shared, and screen rules set width only", () => {
  const shell = rulesIn("crates/consorsoffice-app/ui/shell.css");
  const unitRules = shell.filter((rule) => rule.selector.includes("dialog-unit"));
  const unitSelectorParts = unitRules.reduce((sum, rule) => sum + selectorParts(rule.selector).length, 0);
  assert.equal(unitSelectorParts, 10, "dialog-unit rules keep the common stepper, review-pane rules, hidden guard and the PD-1003 sheet page unit and disabled resets; the font advanced pane keeps its units inside the boxes");
  const common = shell.find((rule) => rule.selector === ".eo-stepper:has(> .dialog-unit:not([hidden]))");
  assert.ok(common, "the shared unit minimum-width rule exists");
  assert.equal(declaration(shell, ".eo-stepper:has(> .dialog-unit:not([hidden]))", "min-width"), "var(--control-unit-width)");
  assert.equal(declaration(shell, ".eo-stepper.eo-stepper", "grid-template-columns"), "auto auto minmax(0, 1fr) var(--stepper-width)");
  assert.equal(declaration(shell, ".eo-stepper.eo-stepper", "padding"), "0 0 0 calc(var(--control-inset-sm) - var(--control-border-width))");
  assert.equal(declaration(shell, ".eo-stepper.eo-stepper", "border"), "var(--control-border-width) solid var(--color-border-input)");
  assert.equal(declaration(shell, ".eo-stepper.eo-stepper", "background"), "var(--color-surface)");
  assert.equal(declaration(shell, ".dialog-unit[hidden]", "display"), "none !important");
  assert.equal(declaration(shell, ".eo-stepper > .eo-stepper-buttons", "grid-area"), "1 / 4");
  assert.equal(declaration(shell, ".eo-stepper > .dialog-unit", "grid-area"), "1 / 2");
  assert.equal(declaration(shell, ".eo-stepper > .dialog-unit", "border"), "0");
  assert.equal(declaration(shell, ".eo-stepper > .dialog-unit", "padding"), "0");
  assert.equal(declaration(shell, ".eo-stepper > .dialog-unit", "background"), "transparent");
  assert.equal(declaration(shell, ".eo-stepper > .dialog-unit", "font-size"), "inherit");
  assert.equal(declaration(shell, ".eo-stepper > .dialog-unit", "color"), "inherit");
  assert.equal(declaration(shell, ".eo-stepper.eo-stepper:focus-within", "border-color"), "var(--color-focus-border)");
  assert.equal(declaration(shell, ".eo-stepper-buttons", "background"), "transparent");
  assert.equal(declaration(shell, ".eo-stepper-buttons", "border-radius"), "0");
  assert.equal(declaration(shell, ".eo-stepper-buttons::after", "content"), undefined, "no separate divider rule");
  assert.equal(declaration(shell, ".eo-stepper:has(> .dialog-unit:not([hidden])) > .eo-stepper-input.eo-stepper-input", "border-inline-end"), undefined, "the old split input border is gone");
  const screenSpecific = unitRules.filter((rule) =>
    rule.selector.includes(":has(> .dialog-unit") && selectorParts(rule.selector).some((part) => part.trim().startsWith("#")));
  for (const rule of screenSpecific) {
    assert.deepEqual(rule.declarations.map(([name]) => name), ["width"], `screen rule repeats shared unit layout: ${rule.selector}`);
  }
  assert.equal(
    declaration(shell, "#slide-cols-dialog .eo-stepper:has(> .dialog-unit:not([hidden]))", "width"),
    "var(--control-width-sm)",
  );
});

const SELECT_EXCEPTIONS = [
  { id: "doc-pc-mode", className: "", reason: "hidden state holder for the page color tabs" },
  { id: "doc-env-size", className: "", reason: "hidden compatibility state holder backed by the Envelope Options sub-dialog" },
  { id: "doc-lbl-preset", className: "", reason: "hidden compatibility state holder backed by the Label Options sub-dialog" },
  { id: "sheet-link-sheet", className: "", reason: "hidden state holder for the current-document sheet list" },
  { id: "sheet-paste-kind-select", className: "", reason: "hidden state holder for the paste-kind radios" },
  { id: "sheet-opt-calc-mode", className: "sb-combo dialog-select", reason: "hidden state holder for the calculation mode radios" },
  { id: "sheet-numfmt-kind-select", className: "", reason: "hidden state holder for the number-format category list" },
  { id: "sheet-numfmt-list-select", className: "sheet-fmt-format-list", reason: "visible multi-row native listbox (size >= 4) for format codes" },
  { id: "pdf-splitmerge-mode", className: "", reason: "hidden state holder for the PDF split/merge tabs" },
  { id: "doc-form-kind", className: "visually-hidden", reason: "visually hidden state holder for the form-kind tabs" },
  { id: "slide-footer-date-kind", className: "", reason: "hidden state holder for the footer date radios" },
  { id: "slide-hf-date-kind", className: "", reason: "hidden state holder for the handout date radios" },
  { id: "doc-tab-list", className: "sb-combo dialog-select", reason: "native multi-row listbox (size=5, data-native-select=true)" },
  { id: "doc-ps-source-first", className: "doc-ps-source-list", reason: "visible native listbox (size=2) for the first-page printer paper source" },
  { id: "doc-ps-source-other", className: "doc-ps-source-list", reason: "visible native listbox (size=2) for the other-pages printer paper source" },
];
const DYNAMIC_SELECT_EXCEPTIONS = [
  "apps/hwp-studio/src/command/column-settings.ts",
  "apps/hwp-studio/src/upstream/ui/column-settings-dialog.ts",
  "apps/hwp-studio/src/upstream/ui/style-edit-dialog.ts",
];

test("selects without the shared custom-select layer are only the registered exceptions", () => {
  const html = read("crates/consorsoffice-app/ui/index.html");
  const selects = [...html.matchAll(/<select\b[\s\S]*?>/g)].map((match) => {
    const tag = match[0];
    return {
      id: /\bid="([^"]*)"/.exec(tag)?.[1] ?? "",
      className: /\bclass="([^"]*)"/.exec(tag)?.[1] ?? "",
      native: /\bdata-native-select="true"/.test(tag),
    };
  });
  const common = /\b(?:sb-combo|sb-ls-select|dialog-select|formula-select|fse-select)\b/;
  const unapplied = selects
    .filter((select) => !common.test(select.className) || select.native)
    .map((select) => ({ id: select.id, className: select.className }))
    .sort((a, b) => a.id.localeCompare(b.id));
  assert.deepEqual(
    unapplied,
    SELECT_EXCEPTIONS.map(({ id, className }) => ({ id, className })).sort((a, b) => a.id.localeCompare(b.id)),
    "an unapplied select must use the common classes or be registered with a reason in SELECT_EXCEPTIONS",
  );
  for (const exception of SELECT_EXCEPTIONS) assert.ok(exception.reason.length > 0, `${exception.id} has no reason`);

  const hwpIndex = read("apps/hwp-studio/index.html");
  const hwpBad = [...hwpIndex.matchAll(/<select\b[\s\S]*?>/g)].filter((match) => !common.test(/\bclass="([^"]*)"/.exec(match[0])?.[1] ?? ""));
  assert.deepEqual(hwpBad.map((match) => match[0].slice(0, 60)), [], "HWP index selects use custom-select classes");

  const dynamicSources = [
    ...fs.readdirSync(path.join(ROOT, "crates/consorsoffice-app/ui"))
      .filter((name) => name.endsWith(".js"))
      .map((name) => `crates/consorsoffice-app/ui/${name}`),
  ];
  const walkTs = (dir) => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return walkTs(rel);
    return entry.name.endsWith(".ts") ? [rel] : [];
  });
  dynamicSources.push(...walkTs("apps/hwp-studio/src"));
  const dynamicExceptions = [];
  for (const rel of dynamicSources) {
    const lines = read(rel).split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      if (!/createElement\(\s*["']select["']\s*\)|\bel\(\s*["']select["']/.test(lines[i])) continue;
      const snippet = lines.slice(i, i + 5).join("\n");
      if (!common.test(snippet)) dynamicExceptions.push(rel);
    }
  }
  assert.deepEqual([...new Set(dynamicExceptions)].sort(byCodeUnit), [...DYNAMIC_SELECT_EXCEPTIONS].sort(byCodeUnit), "dynamic selects must carry the common classes or be registered");
});
