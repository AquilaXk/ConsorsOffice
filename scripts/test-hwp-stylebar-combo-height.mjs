import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { styleRules } from "./design-guard.mjs";

// Regression guard for the HWP formatting toolbar combos: style/language/font combos take the reference
// `.sb-combo` 27px height, the line-spacing combo keeps its 27px exception and dialog combos stay 22px.

const css = readText(fileURLToPath(new URL("../apps/hwp-studio/src/styles/custom-select.css", import.meta.url)));
const reference = readText(fileURLToPath(new URL("../third_party/rhwp/rhwp-studio/src/styles/style-bar.css", import.meta.url)));
const declaration = (selector, property) => {
  const rules = styleRules(css).filter((rule) => rule.selector === selector);
  for (const rule of rules) {
    const found = rule.declarations.find(([name]) => name === property);
    if (found) return found[1];
  }
  return undefined;
};

test("hwp-studio style-bar combos match the reference .sb-combo height and dialogs keep 22px", () => {
  const referenceHeight = styleRules(reference)
    .filter((rule) => rule.selector.split(",").map((part) => part.trim()).includes(".sb-combo"))
    .map((rule) => rule.declarations.find(([name]) => name === "height")?.[1])
    .find(Boolean);
  assert.equal(declaration("#style-bar .custom-select", "height"), referenceHeight);
  assert.equal(declaration("#style-bar .custom-select", "height"), "27px");
  assert.equal(declaration('#style-bar .custom-select[data-select-id="linespacing-select"]', "height"), "27px");
  assert.equal(declaration(".dialog-wrap .custom-select", "height"), "22px");
});
