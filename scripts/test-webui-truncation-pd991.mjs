import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { boxWidthViolations, labelGapViolations } from "./design-guard.mjs";
import { designDocViolations } from "./design-tokens.mjs";
import {
  DOCUMENTED_UNRESOLVABLE_TRUNCATIONS,
  INPUT_OVERFLOW_TOLERANCE_PX,
  TRUNCATION_TOLERANCE_PX,
  analyzeBoxTruncations,
  collectBoxTruncations,
  summarizeBoxTruncations,
} from "./webkit-dom/box-truncation.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";

// Default and expanded value truncation guard (PD-991, extends PD-779 / PD-1093): every visible
// box control keeps its default and expanded values unclipped inside the shared width token
// (`--control-width-sm` / `--control-width-md` / `--control-width-full`) without screen-specific
// literal px widths or overly wide stretching.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI_DIR = path.join(REPO, "crates/consorsoffice-app/ui");
const ui = (name) => readText(path.join(UI_DIR, name));
const TOKENS = ui("tokens.css");
const SHELL = ui("shell.css");
const INDEX = ui("index.html");
const DESIGN_SYSTEM = readText(path.join(REPO, "docs/design-system.md"));
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));

const entry = (overrides = {}) => ({
  name: 'button[data-select-id="sample"].custom-select-trigger',
  kind: "custom-select",
  selectId: "sample",
  label: "샘플",
  width: 136,
  height: 24,
  unitText: "",
  defaultValue: "보통",
  default: { overflowPx: 0, scrollWidth: 40, clientWidth: 99, ellipsized: false, truncated: false, reasons: [] },
  expanded: { probed: true, probeValue: "조금 긴 값", overflowPx: 0, scrollWidth: 70, clientWidth: 99, ellipsized: false, truncated: false, reasons: [] },
  optionCount: 3,
  overflowOptions: [],
  ...overrides,
});

test("PD-991 CSS token reassignments stay strictly on shared width tokens without literal widths", () => {
  assert.deepEqual(boxWidthViolations(SHELL, "shell.css", TOKENS), []);
  assert.deepEqual(boxWidthViolations(TOKENS, "tokens.css", TOKENS), []);
  assert.deepEqual(labelGapViolations(SHELL, TOKENS), []);
  assert.deepEqual(designDocViolations(DESIGN_SYSTEM, TOKENS), []);

  // Reassigned sm -> md combos (paragraph outline, font advanced spacing/position).
  assert.match(SHELL, /#doc-paragraph-dialog \.custom-select\[data-select-id="doc-paragraph-outline"\] \{[^}]*width: var\(--control-width-md\);/);
  assert.match(SHELL, /#doc-font-dialog \.custom-select\[data-select-id="doc-font-spacing-kind"\] \{[^}]*width: var\(--control-width-md\);/);
  assert.match(SHELL, /#doc-font-dialog \.custom-select\[data-select-id="doc-font-position-kind"\] \{[^}]*width: var\(--control-width-md\);/);
  // Off-token literal 54px ribbon line-spacing combo moved onto --control-width-sm.
  assert.match(SHELL, /\.eo-home-spacing-row \.eo-home-spacing-combo \{[^}]*width: var\(--control-width-md\);/);
  assert.doesNotMatch(SHELL, /\.eo-home-spacing-row \.eo-home-spacing-combo \{[^}]*width:\s*54px/);
  assert.match(TOKENS, /--ribbon-home-spacing-width:\s*var\(--control-width-md\);/);
  // Long-choice combos in compact/standard dialogs use --control-width-full.
  for (const id of [
    "sheet-spark-min-mode", "sheet-spark-max-mode", "sheet-spark-empty-mode",
    "sheet-theme-fonts", "sheet-analysis-tool", "sheet-opt-calc-mode",
    "doc-design-fonts", "doc-restrict-edit", "doc-env-size", "doc-rule-kind", "doc-shape-type",
    "copilot-provider-kind", "copilot-mcp-target",
    "slide-colors-scheme", "slide-colors-bg", "slide-qs-preset", "slide-shape-type",
  ]) {
    assert.match(SHELL, new RegExp(`data-select-id="${id}"`), `long-choice combo ${id} is registered in shared full-width rule`);
  }
  // PD-1167: SHEET·SLIDE save-format combos use the shared lg width token instead of stretching to full row width.
  for (const [dialogId, id] of [["sheet-options-dialog", "sheet-opt-save-fmt"], ["slide-options-dialog", "slide-opt-save-fmt"]]) {
    assert.match(
      SHELL,
      new RegExp(`#${dialogId} \\.custom-select\\[data-select-id="${id}"\\][^{]*\\{[^}]*flex: 0 0 var\\(--control-width-lg\\);[^}]*width: var\\(--control-width-lg\\);`),
      `save format combo ${id} is pinned to --control-width-lg`,
    );
    assert.doesNotMatch(SHELL, new RegExp(`data-select-id="${id}"[^{]*\\{[^}]*width: var\\(--control-width-full\\)`));
  }
  assert.match(SHELL, /#doc-field-dialog \.doc-fld-props \.custom-select[^}]*width: var\(--control-width-full\);/);
  assert.match(SHELL, /#slide-size-dialog \.slide-size-row > \.custom-select\.dialog-select \{[^}]*width: var\(--control-width-full\);/);
  // Sparkline custom numeric inputs use the short numeric kit class.
  assert.match(INDEX, /id="sheet-spark-min-val" class="dialog-input"/);
  assert.match(INDEX, /id="sheet-spark-max-val" class="dialog-input"/);
});

test("runtime truncation analyzer accepts clean controls and flags default and expanded truncation", () => {
  assert.equal(TRUNCATION_TOLERANCE_PX, 1);
  assert.equal(INPUT_OVERFLOW_TOLERANCE_PX, 2);
  assert.deepEqual(analyzeBoxTruncations("dlg", [entry()]), []);

  const defTrunc = entry({
    selectId: "doc-paragraph-outline",
    name: 'button[data-select-id="doc-paragraph-outline"].custom-select-trigger',
    width: 88,
    defaultValue: "본문 텍스트",
    default: { overflowPx: 4, scrollWidth: 55, clientWidth: 51, ellipsized: true, truncated: true, reasons: ["scrollWidth(55)>clientWidth(51) [ellipsis]"] },
  });
  const defViolations = analyzeBoxTruncations("doc-paragraph-dialog", [defTrunc]);
  assert.equal(defViolations.length, 1);
  assert.equal(defViolations[0].rule, "default");
  assert.match(defViolations[0].message, /본문 텍스트/);
  assert.match(defViolations[0].message, /ellipsis/);

  const expTrunc = entry({
    selectId: "doc-font-position-kind",
    name: 'button[data-select-id="doc-font-position-kind"].custom-select-trigger',
    width: 88,
    defaultValue: "표준",
    expanded: { probed: true, probeValue: "글자 위치 올림", overflowPx: 18, scrollWidth: 69, clientWidth: 51, ellipsized: true, truncated: true, reasons: ["scrollWidth(69)>clientWidth(51) [ellipsis]"] },
  });
  const expViolations = analyzeBoxTruncations("doc-font-dialog", [expTrunc]);
  assert.equal(expViolations.length, 1);
  assert.equal(expViolations[0].rule, "expanded");
  assert.match(expViolations[0].message, /글자 위치 올림/);

  const stepperCollision = entry({
    name: "span#x.eo-stepper",
    kind: "eo-stepper",
    selectId: "",
    width: 88,
    unitText: "mm",
    defaultValue: "999.9",
    expanded: { probed: true, probeValue: "999.9", overflowPx: 6, scrollWidth: 44, clientWidth: 44, ellipsized: false, truncated: true, reasons: ["unit overlaps stepper buttons by 6px"] },
  });
  const stepViolations = analyzeBoxTruncations("dlg", [stepperCollision]);
  assert.equal(stepViolations.length, 1);
  assert.equal(stepViolations[0].rule, "expanded");
  assert.match(stepViolations[0].message, /stepper buttons/);
});

test("documented unresolvable items shrunk to zero after PD-994 and dialog guard stays strict", () => {
  const keys = Object.keys(DOCUMENTED_UNRESOLVABLE_TRUNCATIONS);
  assert.equal(keys.length, 0, "all eight PD-991 unresolvable truncations were resolved in PD-994");
  const unresolvable = entry({
    selectId: "export-format-select",
    name: 'button[data-select-id="export-format-select"].custom-select-trigger',
    defaultValue: "DOCX 문서 (.docx)",
    default: { overflowPx: 3, scrollWidth: 102, clientWidth: 99, ellipsized: true, truncated: true, reasons: ["scrollWidth(102)>clientWidth(99) [ellipsis]"] },
    expanded: { probed: true, probeValue: "Pages 문서 (.pages)", overflowPx: 10, scrollWidth: 109, clientWidth: 99, ellipsized: true, truncated: true, reasons: ["scrollWidth(109)>clientWidth(99) [ellipsis]"] },
  });
  // Both strict audit mode and dialog guard mode now flag regressions on export-format-select.
  assert.equal(analyzeBoxTruncations("export-dialog", [unresolvable]).length, 2);
  assert.equal(analyzeBoxTruncations("export-dialog", [unresolvable], { allowUnresolvable: true }).length, 2);
  const unknown = entry({
    selectId: "new-unlisted-combo",
    default: { overflowPx: 5, scrollWidth: 104, clientWidth: 99, ellipsized: true, truncated: true, reasons: ["scrollWidth(104)>clientWidth(99) [ellipsis]"] },
  });
  assert.equal(analyzeBoxTruncations("dlg", [unknown], { allowUnresolvable: true }).length, 1);

  const summary = summarizeBoxTruncations([{ theme: "light", module: "DOC", screen: "export", dialogId: "export-dialog", items: [unresolvable, entry()] }]);
  assert.equal(summary.totalControls, 2);
  assert.equal(summary.defaultCount, 1);
  assert.equal(summary.expandedCount, 1);
});

test("dialog layout, control gallery and full audit wire the runtime truncation guard", () => {
  const layout = readText(path.join(REPO, "scripts/webkit-dom/dialog-layout.mjs"));
  const gallery = readText(path.join(REPO, "scripts/webkit-dom/control-gallery.mjs"));
  const audit = readText(path.join(REPO, "scripts/webkit-dom/audit-truncation.mjs"));
  const trunc = readText(path.join(REPO, "scripts/webkit-dom/box-truncation.mjs"));
  assert.match(layout, /collectBoxTruncations/);
  assert.match(layout, /analyzeBoxTruncations/);
  assert.match(gallery, /collectBoxTruncations/);
  assert.match(gallery, /analyzeBoxTruncations/);
  assert.match(audit, /collectBoxTruncations/);
  assert.match(audit, /summarizeBoxTruncations/);
  assert.match(trunc, /PD-991/);
  assert.ok(fs.existsSync(path.join(REPO, "scripts/webkit-dom/audit-truncation.mjs")));
  assert.equal(typeof collectBoxTruncations, "function");
});

test("PD-991 policy, PD-779 rule, weights and vacant numbers are registered", () => {
  assert.match(POLICY, /^## PD-991: .*잘림/m);
  assert.match(POLICY, /- \*\*Decision \(`PD-991`\)\*\*/);
  assert.match(POLICY, /scripts\/test-webui-truncation-pd991\.mjs/);
  assert.match(POLICY, /scripts\/webkit-dom\/audit-truncation\.mjs/);
  const section779 = POLICY.slice(POLICY.indexOf("## PD-779:"), POLICY.indexOf("## PD-780:"));
  assert.match(section779, /PD-991/);
  assert.match(DESIGN_SYSTEM, /PD-991/);
  assert.ok(Number.isFinite(WEIGHTS["test-webui-truncation-pd991.mjs"]) && WEIGHTS["test-webui-truncation-pd991.mjs"] >= 1);
  for (let n = 961; n <= 990; n += 1) {
    const used = new RegExp(`^## PD-${n}:`, "m").test(POLICY);
    assert.ok(KNOWN_VACANT_PD_NUMBERS.has(n) !== used, `PD-${n} is either vacant or used by a policy section`);
  }
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(965), false, "PD-965 is used, not vacant");
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(991), false, "PD-991 is used, not vacant");
});
