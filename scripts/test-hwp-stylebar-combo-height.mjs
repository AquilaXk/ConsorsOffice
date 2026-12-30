import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { styleRules } from "./design-guard.mjs";

// Regression guard for the HWP formatting toolbar combos (PD-1162): style/language/font combos take the
// 24px control height token so they match their unit/stepper neighbours, and dialog combos take the same token.

const css = readText(fileURLToPath(new URL("../apps/hwp-studio/src/styles/custom-select.css", import.meta.url)));
const referencePath = fileURLToPath(new URL("../apps/hwp-studio/src/upstream/styles/style-bar.css", import.meta.url));
const declaration = (selector, property) => {
  const rules = styleRules(css).filter((rule) => rule.selector === selector);
  for (const rule of rules) {
    const found = rule.declarations.find(([name]) => name === property);
    if (found) return found[1];
  }
  return undefined;
};

test("hwp-studio style-bar combos take the 24px control height token like dialogs", () => {
  assert.ok(fs.existsSync(referencePath), `missing ${referencePath}`);
  assert.equal(declaration("#style-bar .custom-select", "height"), "var(--control-height-sm)");
  assert.equal(declaration('#style-bar .custom-select[data-select-id="linespacing-select"]', "height"), "100%");
  assert.equal(declaration(".dialog-wrap .custom-select", "height"), "var(--control-height-sm)");
});
