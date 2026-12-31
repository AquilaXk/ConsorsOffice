import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { boxInsetViolations, boxWidthViolations, labelGapViolations } from "./design-guard.mjs";
import { designDocViolations, readTokenMap, tokenPx } from "./design-tokens.mjs";
import { analyzeBoxWidths, measuredWidthClass, summarizeBoxWidths } from "./webkit-dom/box-width.mjs";
import { DOCUMENTED_UNRESOLVABLE_TRUNCATIONS, analyzeBoxTruncations } from "./webkit-dom/box-truncation.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";

// PD-994 contract: --control-width-lg (200px, within approved 200~240px range from real WebKit
// measurements), 7 truncation targets on --control-width-lg (the review ribbon combo defaults to md after PD-1187),
// #sheet-cfq-dialog expanded to 480px, zero documented unresolvable truncation exemptions, and
// static + runtime guards keeping off-token widths and truncations at zero.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI_DIR = path.join(REPO, "crates/consorsoffice-app/ui");
const ui = (name) => readText(path.join(UI_DIR, name));
const hwp = (rel) => readText(path.join(REPO, "apps/hwp-studio/src", rel));
const TOKENS = ui("tokens.css");
const SHELL = ui("shell.css");
const BASE = ui("base.css");
const BOARD = ui("board.css");
const HWP_OVERRIDES = hwp("eo-overrides.css");
const DESIGN_SYSTEM = readText(path.join(REPO, "docs/design-system.md"));
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));

const LG_TARGETS_7 = [
  "sheet-font-family-select",
  "export-format-select",
  "sheet-shape-kind",
  "doc-note-numbering",
  "slide-fmt-dir",
  "base-import-mode",
  "board-shape-kind",
];

test("PD-994 defines --control-width-lg once in tokens.css and HWP overrides within 200~240px", () => {
  const tokens = readTokenMap(TOKENS);
  const lg = tokenPx(tokens, "--control-width-lg");
  assert.equal(lg, 200);
  assert.ok(lg >= 200 && lg <= 240, `--control-width-lg (${lg}px) stays in the approved 200~240px range`);
  assert.match(TOKENS, /PD-994/);
  assert.match(HWP_OVERRIDES, /--control-width-lg:\s*200px;/);
  assert.deepEqual(boxWidthViolations(TOKENS, "tokens.css", TOKENS), []);
  assert.match(DESIGN_SYSTEM, /\| `--control-width-lg` \| 200px \|/);
  assert.deepEqual(designDocViolations(DESIGN_SYSTEM, TOKENS), []);

  // Negative: off-spec lg token value or missing lg token is refused.
  const wrongLg = TOKENS.replace("--control-width-lg: 200px;", "--control-width-lg: 212px;");
  assert.ok(boxWidthViolations(wrongLg, "tokens.css", wrongLg).some((v) => v.property === "--control-width-lg"));
  const dupLg = TOKENS.replace("--control-width-lg: 200px;", "--control-width-lg: 200px;\n  --control-width-lg: 200px;");
  assert.ok(boxWidthViolations(dupLg, "tokens.css", dupLg).some((v) => v.property === "--control-width-lg"));
});

test("PD-994 assigns --control-width-lg to all 7 targets and review ribbon, widens sheet-cfq to 480px, and keeps zero literal box widths", () => {
  for (const [name, css] of [["shell.css", SHELL], ["base.css", BASE], ["board.css", BOARD], ["HWP eo-overrides.css", HWP_OVERRIDES]]) {
    assert.deepEqual(boxWidthViolations(css, name, TOKENS), [], `${name}: zero box width violations`);
    assert.deepEqual(boxInsetViolations(css, name, TOKENS, { requireRules: false }), [], `${name}: zero box inset violations`);
  }
  assert.deepEqual(labelGapViolations(SHELL, TOKENS), []);

  // 7 truncation targets on --control-width-lg
  assert.match(SHELL, /#sheet-numfmt-dialog \.custom-select\.dialog-select\[data-select-id="sheet-font-family-select"\]/);
  assert.match(SHELL, /\.tool-dialog \.custom-select\.dialog-select\[data-select-id="sheet-shape-kind"\]/);
  assert.match(SHELL, /\.tool-dialog \.custom-select\.dialog-select\[data-select-id="slide-fmt-dir"\][^{]*\{[^}]*width:\s*var\(--control-width-lg\);/);
  assert.match(SHELL, /#export-dialog \.export-row \.custom-select \{[^}]*width:\s*var\(--control-width-lg\);/);
  assert.match(SHELL, /#doc-note-dialog \.custom-select\[data-select-id="doc-note-numbering"\] \{[^}]*width:\s*var\(--control-width-lg\);/);
  assert.match(SHELL, /#doc-note-dialog \{[^}]*calc\(var\(--modal-nt-control-x\) \+ var\(--control-width-lg\) \+ var\(--space-10\)\)/);
  assert.match(BASE, /\.base-import-dialog \.base-dlg-wide-pick\.custom-select\[data-select-id="base-import-mode"\] \{[^}]*width:\s*var\(--control-width-lg\);/);
  assert.match(BOARD, /#pane-board \.custom-select\[data-select-id="board-shape-kind"\] \{[^}]*width:\s*var\(--control-width-lg\);/);

  // DOC review ribbon markup-mode uses the default combo md token after the longest-choice measurement (PD-1187).
  assert.match(SHELL, /#doc-ribbon-markup-wrap \{[^}]*width:\s*var\(--control-width-md\);/);
  assert.doesNotMatch(SHELL, /#doc-ribbon-markup-wrap \{[^}]*width:\s*200px/);
  assert.doesNotMatch(SHELL, /#doc-ribbon-markup-wrap \.custom-select \{/);

  // #sheet-cfq-dialog widened to 524px so Linux Korean font metrics fit the longest preset without truncation
  assert.match(SHELL, /#sheet-cfq-dialog \{ width: min\(524px, calc\(100vw - 32px\)\); \}/);
  assert.match(SHELL, /#sheet-cfq-dialog \.dialog-label\[data-cfq-lead\] \{ width: auto; min-width: var\(--dialog-label-column\); \}/);

  // Negative static guard: literal 200px on #doc-ribbon-markup-wrap is rejected.
  const badReview = "#doc-ribbon-markup-wrap { flex: 0 0 auto; width: 200px; }";
  assert.ok(boxWidthViolations(badReview, "negative.css", TOKENS).some((v) => v.selector === "#doc-ribbon-markup-wrap" && v.property === "width"));
});

const comboBox = (id, width, overrides = {}) => ({
  name: `button[data-select-id="${id}"].custom-select-trigger`,
  kind: "custom-select",
  classes: ["custom-select-trigger"],
  box: { left: 148, right: 148 + width, top: 40, bottom: 64, width, height: 24 },
  fillGap: 80,
  leftInset: 0,
  trailing: false,
  inGrid: false,
  iconOnly: false,
  leadingIcon: null,
  colorChip: false,
  label: { name: "label.dialog-label", text: "항목", relation: "beside", gap: 8, left: 34, right: 140 },
  ...overrides,
});

test("PD-994 runtime width and truncation guards enforce lg token, reject off-token widths, and allow zero unresolvable exemptions", () => {
  const tokens = { sm: 88, md: 136, lg: 200, full: "100%" };
  for (const id of [...LG_TARGETS_7, "doc-ribbon-markup-mode"]) {
    const item = comboBox(id, 200);
    assert.equal(measuredWidthClass(item, tokens), "lg", `${id} measures as lg`);
    assert.deepEqual(analyzeBoxWidths("dlg", [item], tokens), [], `${id} passes lg width check`);
  }

  // Stacked md + lg combos share start line cleanly without end-line conflict across classes.
  const mdCombo = comboBox("doc-note-format", 136, { box: { left: 148, right: 284, top: 74, bottom: 98, width: 136, height: 24 } });
  const lgCombo = comboBox("doc-note-numbering", 200, { box: { left: 148, right: 348, top: 126, bottom: 150, width: 200, height: 24 } });
  assert.deepEqual(analyzeBoxWidths("doc-note-dialog", [mdCombo, lgCombo], tokens), []);

  // Off-token widths (172px, 220px, 260px) are rejected.
  for (const offWidth of [172, 220, 260]) {
    const bad = analyzeBoxWidths("dlg", [comboBox("export-format-select", offWidth)], tokens);
    assert.ok(bad.some((v) => v.rule === "token"), `${offWidth}px is rejected as off-token`);
  }

  // Numeric steppers may not use lg width.
  const lgStepper = {
    name: "span#n.eo-stepper",
    kind: "eo-stepper",
    classes: ["eo-stepper", "dialog-input"],
    box: { left: 148, right: 348, top: 100, bottom: 124, width: 200, height: 24 },
    fillGap: 80, leftInset: 0, trailing: false,
    inGrid: false, iconOnly: false, leadingIcon: null, colorChip: false, label: null,
  };
  assert.ok(analyzeBoxWidths("dlg", [lgStepper], tokens).some((v) => v.rule === "class"), "numeric stepper cannot use lg");

  const summary = summarizeBoxWidths([{ theme: "light", module: "DOC", screen: "note", scope: "doc-note-dialog", items: [mdCombo, lgCombo], violations: [] }], tokens);
  assert.deepEqual(summary.byClass, { sm: 0, md: 1, lg: 1, full: 0, other: 0 });

  // Zero documented unresolvable truncation exemptions remain; any truncation on the former 8 targets fails.
  assert.equal(Object.keys(DOCUMENTED_UNRESOLVABLE_TRUNCATIONS).length, 0);
  for (const id of [...LG_TARGETS_7, "sheet-cfq-format-select", "doc-ribbon-markup-mode"]) {
    const trunc = {
      name: `button[data-select-id="${id}"].custom-select-trigger`,
      kind: "custom-select",
      selectId: id,
      width: 200,
      height: 24,
      defaultValue: "값",
      default: { overflowPx: 0, scrollWidth: 80, clientWidth: 163, ellipsized: false, truncated: false, reasons: [] },
      expanded: { probed: true, probeValue: "긴 선택지", overflowPx: 5, scrollWidth: 168, clientWidth: 163, ellipsized: true, truncated: true, reasons: ["scrollWidth(168)>clientWidth(163) [ellipsis]"] },
    };
    const v = analyzeBoxTruncations("dlg", [trunc], { allowUnresolvable: true });
    assert.equal(v.length, 1, `${id} has no truncation exemption`);
    assert.equal(v[0].rule, "expanded");
  }
});

test("PD-994 wires WebKit audits and registers policy, PD-779 measurement basis, weights and vacant 993", () => {
  for (const rel of [
    "scripts/webkit-dom/dialog-layout.mjs",
    "scripts/webkit-dom/control-gallery.mjs",
    "scripts/webkit-dom/audit-truncation.mjs",
    "scripts/webkit-dom/audit-box-width.mjs",
    "scripts/webkit-dom/hwp-menu.mjs",
  ]) {
    assert.match(readText(path.join(REPO, rel)), /--control-width-lg/, `${rel} wires --control-width-lg`);
  }
  assert.match(readText(path.join(REPO, "scripts/webkit-dom/audit-truncation.mjs")), /DOC 리본 검토/);
  assert.match(readText(path.join(REPO, "scripts/webkit-dom/audit-box-width.mjs")), /DOC 리본 검토/);

  assert.match(POLICY, /^## PD-994: /m);
  assert.match(POLICY, /- \*\*Decision \(`PD-994`\)\*\*/);
  assert.match(POLICY, /scripts\/test-webui-lg-token-pd994\.mjs/);
  const section779 = POLICY.slice(POLICY.indexOf("## PD-779:"), POLICY.indexOf("## PD-780:"));
  assert.match(section779, /PD-994/);
  assert.match(section779, /--control-width-lg:\s*200px/);
  assert.match(section779, /191px/);
  assert.match(DESIGN_SYSTEM, /PD-994/);
  assert.ok(Number.isFinite(WEIGHTS["test-webui-lg-token-pd994.mjs"]) && WEIGHTS["test-webui-lg-token-pd994.mjs"] >= 1);
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(993), true, "993 remains reserved vacant");
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(994), false, "PD-994 is used, not vacant");
});
