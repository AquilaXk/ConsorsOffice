import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { styleRules } from "./design-guard.mjs";
import { designDocViolations, readTokenMap, tokenPx } from "./design-tokens.mjs";
import { analyzeLabelGaps } from "./webkit-dom/label-gap.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";

// PD-1033: modal-doc-15 columns dialog rework follow-up. The width/spacing table header labels ("너비:", "간격:")
// are measured as above-label/control pairs by the shared label-gap guard and use --label-control-gap-above 10px.
// Numeric input truncation evidence separates visual clipping from WebKit input scroll metrics.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI = (name) => readText(path.join(REPO, "crates/consorsoffice-app/ui", name));
const TOKENS = UI("tokens.css");
const SHELL = UI("shell.css");
const HTML = UI("index.html");
const LABEL_GAP = readText(path.join(REPO, "scripts/webkit-dom/label-gap.mjs"));
const DESIGN_SYSTEM = readText(path.join(REPO, "docs/design-system.md"));
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const PARITY = readText(path.join(REPO, "docs/parity/doc.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));

const declarations = (selector) => {
  const map = new Map();
  for (const rule of styleRules(SHELL)) {
    if (!rule.selector.split(",").map((part) => part.trim()).includes(selector)) continue;
    for (const [name, value] of rule.declarations) map.set(name, value);
  }
  return map;
};

test("PD-1033 width/spacing table header labels use the shared above-label gap token", () => {
  const tokens = readTokenMap(TOKENS);
  assert.equal(tokenPx(tokens, "--label-control-gap-above"), 10);
  assert.match(TOKENS, /--label-control-gap-above:\s*var\(--space-5\);/);

  const wsTh = declarations("#doc-col-ws-table th");
  assert.match(wsTh.get("padding") ?? "", /var\(--label-control-gap-above\)/);
  assert.equal(wsTh.get("line-height"), "normal");
  const legacyTh = declarations("#doc-col-dims-table th");
  assert.match(legacyTh.get("padding") ?? "", /var\(--label-control-gap-above\)/);
  const legacyTd = declarations("#doc-col-dims-table td");
  assert.equal(legacyTd.get("padding"), "0 0 var(--space-1)");
  assert.match(SHELL, /PD-1033/);

  const start = HTML.indexOf('<dialog id="doc-columns-dialog"');
  const end = HTML.indexOf("</dialog>", start);
  const dialogHtml = HTML.slice(start, end);
  assert.match(dialogHtml, /<th scope="col" class="doc-col-ws-val-col">너비:<\/th>/);
  assert.match(dialogHtml, /<th scope="col" class="doc-col-ws-gap-col">간격:<\/th>/);
});

test("PD-1033 label-gap guard pairs table header labels with the control in the same column", () => {
  assert.match(LABEL_GAP, /PD-1033/);
  assert.match(LABEL_GAP, /querySelectorAll\("\.dialog-label, \.hwp-nn-label, \.pages-insp-sublabel, \.pages-insp-label, table th"\)/);
  assert.match(LABEL_GAP, /label\.tagName === "TH"/);
  assert.match(LABEL_GAP, /row\.cells\[column\]/);
  assert.match(LABEL_GAP, /verticalGap <= 80/);

  const tokens = { beside: 8, above: 10 };
  const pair = (relation, gap, label = "th.doc-col-ws-val-col", control = "span.eo-stepper.dialog-input") => ({
    label, labelText: "너비:", control, relation, gap, elementGap: gap,
    labelLeft: 484, labelRight: 510, controlLeft: 484, controlTop: 439.5,
  });
  assert.deepEqual(analyzeLabelGaps("doc-columns-dialog", [pair("above", 10), pair("above", 10.5)], tokens), []);
  const over = analyzeLabelGaps("doc-columns-dialog", [pair("above", 11), pair("above", 21)], tokens);
  assert.equal(over.length, 2);
  assert.match(over[0].key, /^doc-columns-dialog label-gap-above th\.doc-col-ws-val-col -> span\.eo-stepper\.dialog-input$/);
  assert.match(over[0].message, /11px above the control/);
  assert.match(over[1].message, /21px above the control/);
});

test("PD-1033 documents the above-label measurement and keeps the 3+ column gap renderer decision pending", () => {
  assert.match(DESIGN_SYSTEM, /PD-1033/);
  assert.match(DESIGN_SYSTEM, /위 라벨|표 머리글|table th/);
  assert.match(PARITY, /PD-1033/);
  assert.match(POLICY, /^## PD-1033: /m);
  assert.match(POLICY, /- \*\*Decision \(`PD-1033`\)\*\*/);
  assert.match(POLICY, /scripts\/test-webui-modal-doc-15-rework-pd1033\.mjs/);
  assert.match(POLICY, /3단 이상.*간격.*결정 대기|개별 간격.*QA 결정 대기/);
  assert.ok(Number.isFinite(WEIGHTS["test-webui-modal-doc-15-rework-pd1033.mjs"]) && WEIGHTS["test-webui-modal-doc-15-rework-pd1033.mjs"] >= 1);
  for (let n = 1000; n <= 1032; n += 1) {
    const used = new RegExp(`^## PD-${n}: `, "m").test(POLICY);
    assert.equal(KNOWN_VACANT_PD_NUMBERS.has(n), !used, `PD-${n} vacancy matches its policy section`);
  }
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1033), false, "PD-1033 is used, not vacant");
  assert.deepEqual(designDocViolations(DESIGN_SYSTEM, TOKENS), []);
});
