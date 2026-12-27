import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { readTokenMap, tokenPx } from "./design-tokens.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";

// PD-1084: the six unresolved origin/main CI baseline failures. The checks below pin the shared control tokens,
// the style gallery tile box, the Word find direction width, the macOS HWP shortcut presentation and the WebKit
// expectations that drifted from the sources.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));
const UI = (name) => read(`crates/consorsoffice-app/ui/${name}`);

test("PD-1084 doc dialogs use the shared compact control text size and height tokens", () => {
  const tokens = readTokenMap(UI("tokens.css"));
  assert.equal(tokenPx(tokens, "--modal-doc-font-size"), 12);
  assert.equal(tokenPx(tokens, "--modal-doc-font-button-height"), 24);
  assert.match(UI("tokens.css"), /--modal-doc-font-size:\s*12px;/);
  assert.match(UI("tokens.css"), /--modal-doc-font-button-height:\s*24px;/);
  assert.match(read("scripts/test-webui-modal-doc-4-pd597.mjs"), /\["--modal-doc-font-size", "12px"\]/);
  assert.match(read("scripts/test-webui-modal-doc-4-pd597.mjs"), /\["--modal-doc-font-button-height", "24px"\]/);
});

test("PD-1084 style tiles keep their 65x62 outer size and the find direction combo fits its widest option", () => {
  const shell = UI("shell.css");
  const tile = shell.match(/\.eo-style-tile \{([^}]*)\}/)?.[1] ?? "";
  assert.match(tile, /box-sizing: border-box;/);
  assert.match(tile, /width: var\(--ribbon-home-gallery-tile-width\);/);
  assert.match(tile, /height: var\(--ribbon-home-gallery-tile-height\);/);
  assert.match(tile, /padding: var\(--space-1\) 0;/);
  assert.match(shell, /\.eo-style-tile-preview \{ font-family: "Liberation Sans", var\(--font-family-ui\); font-size: var\(--font-size-xs\); line-height: 1; white-space: nowrap; \}/);
  assert.match(
    shell,
    /#find-dialog\[data-find-layout="word"\] \.custom-select\[data-select-id="find-direction"\] \{ left: 123px; top: 151px; width: auto; min-width: 86px; \}/,
  );
});

test("PD-1084 HWP shortcut labels carry the Mac forward-delete key once and the WebKit test normalizes it", () => {
  const chrome = read("apps/hwp-studio/src/embed/desktop-chrome.ts");
  assert.match(chrome, /\.replace\(\/\\bAlt\\\+Delete\\b\/g, '⌥\+fn\+Delete'\)/);
  assert.match(chrome, /\.replace\(\/\\bAlt\\\+\/g, '⌥'\)/);
  const menu = read("scripts/webkit-dom/hwp-menu.mjs");
  assert.match(menu, /replaceAll\("⌥\+fn\+", "Alt\+"\)/);
  assert.match(menu, /shortcut\("table:delete-row-col"\), "Alt\+Delete"/);
  assert.match(read("scripts/test-hwp-studio.mjs"), /macShortcutLabel\("Alt\+Delete"\), "⌥\+fn\+Delete"/);
});

test("PD-1084 WebKit steps drive the numeric table dialog and read the unit inside the stepper", () => {
  const menu = read("scripts/webkit-dom/hwp-menu.mjs");
  assert.equal(menu.includes("div[data-row="), false, "the removed grid picker is no longer clicked");
  assert.match(menu, /async function createTable\(page, studio, cols, rows\)/);
  assert.match(menu, /dialog\.locator\("#hwp-tc-cols"\)\.fill\(String\(cols\)\)/);
  assert.match(menu, /dialog\.locator\("#hwp-tc-rows"\)\.fill\(String\(rows\)\)/);
  assert.match(menu, /await createTable\(page, studio, 2, 4\);/);
  assert.match(menu, /await createTable\(page, studio, 2, 1\);/);
  assert.match(read("scripts/webkit-dom/doc.mjs"), /\.eo-stepper:has\(#doc-font-spacing-value\) > \.dialog-unit/);
  assert.match(read("scripts/webkit-dom/doc.mjs"), /\["HTML 형식", "서식 없는 텍스트", "그림"\]/);
  assert.match(read("scripts/webkit-dom/doc.mjs"), /the old style combo stays hidden compatibility state/);
  assert.match(read("scripts/webkit-dom/doc.mjs"), /doc-font-color-host/);
  assert.match(read("scripts/webkit-dom/doc.mjs"), /async function setHiddenCheckbox\(page, selector, checked = true\)/);
  assert.match(read("scripts/webkit-dom/doc.mjs"), /setHiddenCheckbox\(page, "#doc-font-kerning"\)/);
  assert.match(read("scripts/webkit-dom/doc.mjs"), /setHiddenCheckbox\(page, "#doc-font-dstrike"\)/);
  assert.match(read("scripts/webkit-dom/doc.mjs"), /setHiddenCheckbox\(page, "#doc-font-allcaps"\)/);
  assert.ok(read("scripts/test-webui-modal-slide-pdf-4-pd609.mjs").includes(".eo-stepper:has\\(> \\.dialog-unit:not\\(\\[hidden\\]\\)\\) \\{"));
});

test("PD-1084 policy entry, parity rows, weights and vacant numbers are registered", () => {
  const policy = read("docs/policy-decisions.md");
  assert.match(policy, /^## PD-1084: .*CI/m);
  assert.match(policy, /- \*\*Decision \(`PD-1084`\)\*\*/);
  assert.match(policy, /scripts\/test-webui-ci-baseline-fix-pd1084\.mjs/);
  const parity = read("docs/parity/doc.md");
  for (const row of parity.split("\n").filter((line) => /^\| 홈 ▸ (글꼴|단락) \|/.test(line) && /PD-1084/.test(line))) {
    assert.match(row, /12px 글자/);
  }
  const weights = JSON.parse(read("scripts/node-test-weights.json"));
  assert.ok(Number.isFinite(weights["test-webui-ci-baseline-fix-pd1084.mjs"]) && weights["test-webui-ci-baseline-fix-pd1084.mjs"] >= 1);
  for (const reserved of [948, 966, 1006, 1072]) assert.ok(KNOWN_VACANT_PD_NUMBERS.has(reserved), `PD-${reserved} remains reserved vacant`);
  for (const used of [953, 954, 955, 956, 957, 958, 959, 960, 961, 962, 1082, 1083, 1084]) assert.equal(KNOWN_VACANT_PD_NUMBERS.has(used), false, `PD-${used} is used, not vacant`);
});
