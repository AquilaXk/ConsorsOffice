import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { DOC_DIALOGS } from "./webkit-dom/dialogs.mjs";
import { KNOWN_DIALOG_VIOLATIONS } from "./webkit-dom/dialog-known.mjs";
import { COMBO_XL_EXCEPTIONS, analyzeBoxWidths } from "./webkit-dom/box-width.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";

// PD-1188: the three hidden TOC tabs (색인 · 그림 목차 · 관련 근거 목차) measure their combos and
// preview rows in the shared dialog layout stage. The 220px row (label 76 + gap 8 + md combo 136)
// fits the preview and options columns without shrink, overflow or ellipsis.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ui = (name) => readText(path.join(REPO, "crates/consorsoffice-app/ui", name));
const SHELL = ui("shell.css");
const HTML = ui("index.html");
const DIALOGS = readText(path.join(REPO, "scripts/webkit-dom/dialogs.mjs"));
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const DESIGN_SYSTEM = readText(path.join(REPO, "docs/design-system.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));
const TOKENS = ui("tokens.css");

const HIDDEN_TABS = [
  ["목차 색인 탭", "doc-toc-tab-index"],
  ["목차 그림 목차 탭", "doc-toc-tab-figures"],
  ["목차 관련 근거 목차 탭", "doc-toc-tab-authorities"],
];

test("TOC preview and options columns hold the 220px label-gap-md-combo row", () => {
  const row = "calc(var(--modal-toc-label-width) + var(--label-control-gap) + var(--control-width-md))";
  const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  assert.match(SHELL, new RegExp(`#doc-toc-dialog \\.doc-toc-previews \\{ display: grid; grid-template-columns: minmax\\(0, ${escape(row)}\\) minmax\\(0, 1fr\\);`));
  assert.match(SHELL, new RegExp(`#doc-toc-dialog \\.doc-toc-index-layout,\\n#doc-toc-dialog \\.doc-toc-auth-layout \\{ display: grid; grid-template-columns: minmax\\(0, 1fr\\) minmax\\(0, ${escape(row)}\\);`));
  assert.doesNotMatch(SHELL, /#doc-toc-dialog \.doc-toc-previews \{[^}]*0\.9fr/);
  assert.doesNotMatch(SHELL, /#doc-toc-dialog \.doc-toc-index-layout,[\s\S]*?grid-template-columns: minmax\(0, 1\.05fr\) minmax\(0, 0\.95fr\)/);
  assert.match(SHELL, /#doc-toc-dialog \.doc-toc-type-row \{[^}]*flex-wrap: wrap;/);
  const tokens = Object.fromEntries([...TOKENS.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
  assert.equal(tokens["modal-toc-label-width"], "76px");
  assert.equal(tokens["label-control-gap"], "var(--dialog-gap)");
  assert.equal(tokens["dialog-gap"], "var(--space-4)");
  assert.equal(tokens["space-4"], "8px");
  assert.equal(tokens["control-width-md"], "136px");
  assert.equal(76 + 8 + 136, 220);
});

test("hidden TOC tab combos stay on the md token and never need an xl exception", () => {
  const html = HTML;
  const ids = [
    "doc-toc-index-leader", "doc-toc-index-format", "doc-toc-index-lang", "doc-toc-index-category",
    "doc-toc-figures-fill", "doc-toc-figures-format", "doc-toc-figures-label",
    "doc-toc-auth-leader", "doc-toc-auth-format",
  ];
  for (const id of ids) {
    assert.match(html, new RegExp(`<select id="${id}"[^>]*class="sb-combo dialog-select"`), `${id} is a dialog combo`);
    assert.equal(COMBO_XL_EXCEPTIONS.some((entry) => entry.id === `#${id}`), false, `${id} needs med, not an xl exception`);
  }
  assert.match(SHELL, /#doc-toc-dialog \.dialog-row \.custom-select, #doc-toc-dialog \.dialog-row > select \{ width: var\(--control-width-md\);/);
  assert.equal(analyzeBoxWidths("doc-toc-dialog", [
    {
      name: 'button[data-select-id="doc-toc-index-lang"].custom-select-trigger',
      controlId: "#doc-toc-index-lang",
      kind: "custom-select",
      classes: ["custom-select-trigger"],
      box: { left: 100, right: 236, top: 40, bottom: 64, width: 136, height: 24 },
      fillGap: 80, leftInset: 0, trailing: false,
      contentWidth: 464,
      comboNeed: { longest: "영어(미국)", requiredWidth: 88.2, comboBoxWidth: 136 },
    },
  ], { sm: 88, md: 136, lg: 200, xl: 248, full: "100%" }).length, 0);
});

test("hidden TOC tabs are part of the shared dialog layout stage with an empty baseline", () => {
  const tocSteps = DOC_DIALOGS.filter(([, dialogId]) => dialogId === "doc-toc-dialog");
  assert.deepEqual(tocSteps.map(([name]) => name), ["목차", ...HIDDEN_TABS.map(([name]) => name)]);
  for (const [name, tabId] of HIDDEN_TABS) {
    const step = tocSteps.find(([stepName]) => stepName === name);
    assert.ok(step, `${name} step exists`);
    assert.match(DIALOGS, new RegExp(`\\["${name}", "doc-toc-dialog", \\[click\\('\\[data-studio-menu-cmd="doc-mod-toc"\\]'\\), click\\('#${tabId}'\\)\\]\\]`));
  }
  assert.equal(KNOWN_DIALOG_VIOLATIONS["목차"], undefined);
  for (const [name] of HIDDEN_TABS) assert.equal(KNOWN_DIALOG_VIOLATIONS[name], undefined, `${name} starts with no allowed violation`);
  assert.deepEqual(Object.values(KNOWN_DIALOG_VIOLATIONS).flat().filter((key) => key.includes("doc-toc-dialog")), [], "no doc-toc-dialog baseline allowance");
});

test("PD-1188 policy, design note and test weight are registered", () => {
  assert.match(POLICY, /^## PD-1188: .*목차 숨김 3탭/m);
  assert.match(POLICY, /- \*\*Decision \(`PD-1188`\)\*\*/);
  assert.match(POLICY, /scripts\/test-webui-doc-toc-hidden-combo-width-pd1188\.mjs/);
  assert.match(DESIGN_SYSTEM, /PD-1188/);
  assert.ok(Number.isFinite(WEIGHTS["test-webui-doc-toc-hidden-combo-width-pd1188.mjs"]) && WEIGHTS["test-webui-doc-toc-hidden-combo-width-pd1188.mjs"] >= 1);
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1166), false, "PD-1188 is used, not vacant");
});
