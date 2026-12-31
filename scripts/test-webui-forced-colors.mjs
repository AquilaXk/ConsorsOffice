import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { sizeViolations } from "./design-guard.mjs";
import { cssDeclarations } from "./test-support/css-declarations.mjs";

const UI_DIR = new URL("../crates/consorsoffice-app/ui/", import.meta.url);
const readUi = (name) => readText(fileURLToPath(new URL(name, UI_DIR)));
const stripComments = (css) => css.replaceAll(/\/\*[\s\S]*?\*\//g, "");

const TARGET_FILES = ["tokens.css", "styles.css", "shell.css", "home.css"];

function extractMediaBlock(css, query) {
  const clean = stripComments(css);
  const marker = `@media (${query})`;
  const start = clean.indexOf(marker);
  if (start < 0) return null;
  const openBrace = clean.indexOf("{", start);
  if (openBrace < 0) return null;
  let depth = 0;
  for (let i = openBrace; i < clean.length; i += 1) {
    if (clean[i] === "{") depth += 1;
    else if (clean[i] === "}") {
      depth -= 1;
      if (depth === 0) return clean.slice(openBrace + 1, i);
    }
  }
  return null;
}

test("all four core UI stylesheets define @media (forced-colors: active) and @media (prefers-contrast: more) blocks", () => {
  for (const name of TARGET_FILES) {
    const css = readUi(name);
    const forced = extractMediaBlock(css, "forced-colors: active");
    const contrast = extractMediaBlock(css, "prefers-contrast: more");
    assert.ok(forced && forced.trim().length > 0, `${name} must define a non-empty @media (forced-colors: active) block`);
    assert.ok(contrast && contrast.trim().length > 0, `${name} must define a non-empty @media (prefers-contrast: more) block`);
  }
});

test("forced-colors rules use CSS System Colors, token-based focus outlines, and zero literal colours or px violations", () => {
  const hexRe = /#[0-9a-fA-F]{3,8}\b/;
  const rgbRe = /\brgba?\(\s*\d/;
  const requiredSystemColors = [
    "Canvas",
    "CanvasText",
    "ButtonFace",
    "ButtonText",
    "Highlight",
    "HighlightText",
    "GrayText",
    "LinkText",
    "SelectedItem",
    "SelectedItemText",
  ];

  const combinedForced = TARGET_FILES.map((name) => extractMediaBlock(readUi(name), "forced-colors: active") ?? "").join("\n");
  for (const sysColor of requiredSystemColors) {
    assert.ok(
      new RegExp(`\\b${sysColor}\\b`).test(combinedForced),
      `forced-colors rules must use CSS System Color '${sysColor}'`,
    );
  }

  for (const name of TARGET_FILES) {
    const forced = extractMediaBlock(readUi(name), "forced-colors: active") ?? "";
    const contrast = extractMediaBlock(readUi(name), "prefers-contrast: more") ?? "";
    for (const [label, block] of [
      ["forced-colors", forced],
      ["prefers-contrast", contrast],
    ]) {
      assert.ok(!hexRe.test(block), `${name} (${label}) must not contain literal hex colours`);
      assert.ok(!rgbRe.test(block), `${name} (${label}) must not contain literal rgb() colours`);
      assert.deepEqual(sizeViolations(block), [], `${name} (${label}) must have zero literal px size violations`);
    }
  }
});

test("forced-colors covers focus rings, buttons, menus, dialogs, tabs, inputs, disabled states, and icon/chevron visibility", () => {
  const stylesForced = extractMediaBlock(readUi("styles.css"), "forced-colors: active") ?? "";
  const shellForced = extractMediaBlock(readUi("shell.css"), "forced-colors: active") ?? "";
  const homeForced = extractMediaBlock(readUi("home.css"), "forced-colors: active") ?? "";

  assert.match(stylesForced, /:focus-visible[\s\S]*outline:\s*var\(--focus-ring-width[^)]*\)\s+solid\s+Highlight/);
  assert.match(stylesForced, /\.tb-btn/);
  assert.match(stylesForced, /GrayText/);

  for (const selector of [
    ".tool-dialog .dialog-wrap",
    ".menu-dropdown",
    ".md-item",
    ".dialog-tab",
    ".sb-btn",
    ".eo-chevron",
    ".eo-icon",
  ]) {
    assert.ok(shellForced.includes(selector), `shell.css forced-colors must cover '${selector}'`);
  }
  assert.match(shellForced, /\.eo-chevron\s*\{[^}]*background-color:\s*currentColor/);
  assert.match(shellForced, /\.eo-icon\s*\{[^}]*forced-color-adjust:\s*auto/);

  for (const selector of [
    ".dialog-btn",
    ".dialog-btn-primary",
    ".update-notice",
    ".update-notice__button",
    ".update-pill",
  ]) {
    assert.ok(homeForced.includes(selector), `home.css forced-colors must cover '${selector}'`);
  }
});

test("default light and dark theme token blocks in tokens.css remain completely untouched", () => {
  const tokens = readUi("tokens.css");
  const lightStart = tokens.indexOf("\n:root {");
  const darkStart = tokens.indexOf('\n:root[data-theme-effective="dark"] {');
  const forcedStart = tokens.indexOf("@media (forced-colors: active)");
  assert.ok(lightStart > 0 && darkStart > lightStart, "light and dark blocks keep their order");
  assert.ok(forcedStart > darkStart, "forced-colors block is appended after the dark theme block");

  const light = new Map(cssDeclarations(tokens.slice(lightStart, darkStart)));
  assert.equal(light.get("--ui-bg"), "#f0f0f0");
  assert.equal(light.get("--ui-surface"), "#ffffff");
  assert.equal(light.get("--ui-text"), "#333333");
  assert.equal(light.get("--accent-primary"), "#6182d6");
  assert.equal(light.get("--focus-ring-width"), "2px");

  const darkEnd = tokens.indexOf("\n}", darkStart);
  const dark = new Map(cssDeclarations(tokens.slice(darkStart, darkEnd)));
  assert.equal(dark.get("--ui-bg"), "#25292f");
});
