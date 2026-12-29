import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { labelGapViolations } from "./design-guard.mjs";
import { designDocViolations, readTokenMap, tokenPx } from "./design-tokens.mjs";
import { analyzeLabelGaps } from "./webkit-dom/label-gap.mjs";

// Label-to-control gap token and guard (PD-912). Measures the side and above spacing from the rendered
// label text edge to the control box, defines one shared CSS token pair, and rejects a dialog row that
// widens past the side token. The browser dialog layout guard runs the same analyzer on every dialog.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI = (name) => readText(path.join(REPO, "crates/consorsoffice-app/ui", name));
const TOKENS = UI("tokens.css");
const SHELL = UI("shell.css");
const DESIGN_SYSTEM = readText(path.join(REPO, "docs/design-system.md"));
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));

test("PD-912 label-control tokens are defined once and documented in the PD-779 design rules", () => {
  const tokens = readTokenMap(TOKENS);
  assert.equal(tokenPx(tokens, "--label-control-gap"), 8);
  assert.equal(tokenPx(tokens, "--label-control-gap-above"), 10);
  assert.match(TOKENS, /--label-control-gap:\s*var\(--dialog-gap\);/);
  assert.match(TOKENS, /--label-control-gap-above:\s*var\(--space-5\);/);
  assert.match(TOKENS, /PD-912/);
  assert.match(DESIGN_SYSTEM, /\| 라벨-컨트롤 간격\(옆\) \| `--label-control-gap` \| 8px \|/);
  assert.match(DESIGN_SYSTEM, /\| 라벨-컨트롤 간격\(위\) \| `--label-control-gap-above` \| 10px \|/);
  assert.match(DESIGN_SYSTEM, /PD-912/);
  assert.match(DESIGN_SYSTEM, /`scripts\/webkit-dom\/label-gap\.mjs`/);
  assert.deepEqual(designDocViolations(DESIGN_SYSTEM, TOKENS), []);
});

test("shared dialog rows use the label-control token and no row widens past it", () => {
  assert.match(SHELL, /\.tool-dialog \.dialog-row \{ display: flex; align-items: center; gap: var\(--label-control-gap\);/);
  assert.match(SHELL, /\.find-dialog \.find-row \{ display: flex; align-items: center; gap: var\(--label-control-gap\);/);
  assert.match(SHELL, /\.tool-dialog \.dialog-grid \{[^}]*column-gap: var\(--label-control-gap\)|\.tool-dialog \.dialog-grid \{[^}]*gap: var\(--dialog-row-gap\) var\(--label-control-gap\)/);
  for (const name of fs.readdirSync(path.join(REPO, "crates/consorsoffice-app/ui")).filter((f) => f.endsWith(".css") && f !== "tokens.css")) {
    assert.deepEqual(labelGapViolations(UI(name), TOKENS), [], `${name}: label-control gap exceeds the token`);
  }
  const bad = [
    [".dialog-row { gap: var(--space-5); }", ".dialog-row"],
    ["#x .dialog-label { column-gap: 12px; }", "#x .dialog-label"],
    [".dialog-row { gap: 12px 14px; }", ".dialog-row"],
    [".tool-dialog .dialog-grid { gap: var(--dialog-row-gap) var(--space-6); }", ".tool-dialog .dialog-grid"],
  ];
  for (const [css, selector] of bad) {
    const found = labelGapViolations(css, TOKENS);
    assert.equal(found.length, 1, css);
    assert.equal(found[0].selector, selector, css);
  }
  assert.deepEqual(labelGapViolations(".dialog-row { gap: var(--label-control-gap); }\n.dialog-row { gap: 6px; }", TOKENS), []);
});

test("the series 단계 값 and 종료 값 rows keep the reference label column and token gap", () => {
  assert.match(
    SHELL,
    /\.sheet-series-step-row \.dialog-label,\s*#sheet-series-dialog \.sheet-series-step-row > \.dialog-label:first-child \{ left: var\(--modal-series-step-label-left\); width: calc\(var\(--modal-series-step-input-left\) - var\(--modal-series-step-label-left\) - var\(--label-control-gap\)\); min-width: 0; \}/,
  );
  assert.match(
    SHELL,
    /\.sheet-series-stop-row \.dialog-label,\s*#sheet-series-dialog \.sheet-series-stop-row > \.dialog-label:first-child \{ left: var\(--modal-series-stop-label-left\); width: calc\(var\(--modal-series-stop-input-left\) - var\(--modal-series-stop-label-left\) - var\(--label-control-gap\)\); min-width: 0; \}/,
  );
  assert.match(SHELL, /\.sheet-series-step-row \.dialog-label, \.sheet-series-stop-row \.dialog-label \{[^}]*text-align: right;[^}]*white-space: nowrap;/);
  assert.match(SHELL, /\.sheet-series-step-row \.dialog-input, \.sheet-series-stop-row \.dialog-input \{[^}]*width: var\(--control-width-sm\);/);
  assert.doesNotMatch(SHELL, /\.sheet-series-(?:step|stop)-row \.dialog-input[^}]*left:\s*92px/);
  assert.doesNotMatch(SHELL, /\.sheet-series-(?:step|stop)-row \.dialog-label[^}]*text-align:\s*left/);
});

test("the HWP overlay token bundle mirrors the gap tokens and its custom label columns use them", () => {
  const hwpHref = readText(path.join(REPO, "apps/hwp-studio/src/eo-overrides.css"));
  const hwpModal = readText(path.join(REPO, "apps/hwp-studio/src/styles/modal-dialogs.css"));
  assert.match(hwpHref, /--label-control-gap:\s*8px;/);
  assert.match(hwpHref, /--label-control-gap-above:\s*10px;/);
  for (const selector of [".hwp-tc-label", ".hwp-zoom-label", ".hwp-nn-label"]) {
    const rule = new RegExp(`${selector.replace(".", "\\.")} \\{[^}]*width: calc\\([^}]*var\\(--label-control-gap\\)\\);[^}]*text-align: right;`).exec(hwpModal);
    assert.ok(rule, `${selector}: label column ends at the gap token`);
  }
  assert.match(hwpModal, /\.hwp-rc-count-label \{[^}]*text-align: right;/);
});

test("the gap analyzer allows the tokens with tolerance and rejects wider side and above gaps", () => {
  const tokens = { beside: 8, above: 10 };
  const pair = (relation, gap, extra = {}) => ({
    label: "label.dialog-label", labelText: "단계 값(S):", control: "input#x.dialog-input",
    relation, gap, elementGap: gap, labelLeft: 0, labelRight: 50, controlLeft: 58, controlTop: 20, ...extra,
  });
  assert.deepEqual(analyzeLabelGaps("dlg", [pair("beside", 8), pair("beside", 8.5), pair("beside", 4), pair("above", 5), pair("above", 10.5)], tokens), []);
  const side = analyzeLabelGaps("dlg", [pair("beside", 9.4)], tokens);
  assert.equal(side.length, 1);
  assert.match(side[0].key, /^dlg label-gap label\.dialog-label -> input#x\.dialog-input$/);
  assert.match(side[0].message, /9\.4px from the label text to the control/);
  const above = analyzeLabelGaps("dlg", [pair("above", 11)], tokens);
  assert.equal(above.length, 1);
  assert.match(above[0].key, /^dlg label-gap-above /);
  assert.match(above[0].message, /11px above the control/);
});

test("the WebKit dialog layout and audit script run the label gap guard", () => {
  const layout = readText(path.join(REPO, "scripts/webkit-dom/dialog-layout.mjs"));
  const audit = readText(path.join(REPO, "scripts/audit-label-gap.mjs"));
  const labelGap = readText(path.join(REPO, "scripts/webkit-dom/label-gap.mjs"));
  assert.match(layout, /collectLabelGaps/);
  assert.match(layout, /analyzeLabelGaps/);
  assert.match(labelGap, /--label-control-gap/);
  assert.match(labelGap, /PD-912/);
  assert.match(audit, /collectLabelGaps/);
  assert.match(audit, /label-gap\.mjs/);
  assert.ok(fs.existsSync(path.join(REPO, "scripts/audit-label-gap.mjs")));
});

test("PD-912 policy entry, weights and vacant numbers are registered", () => {
  assert.match(POLICY, /^## PD-912: .*라벨.*간격/m);
  assert.match(POLICY, /- \*\*Decision \(`PD-912`\)\*\*/);
  assert.match(POLICY, /scripts\/test-label-gap-token-contract-pd912\.mjs/);
  assert.match(POLICY, /scripts\/audit-label-gap\.mjs/);
  assert.ok(Number.isFinite(WEIGHTS["test-label-gap-token-contract-pd912.mjs"]) && WEIGHTS["test-label-gap-token-contract-pd912.mjs"] >= 1);
});
