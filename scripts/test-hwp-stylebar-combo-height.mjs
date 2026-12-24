import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { styleRules } from "./design-guard.mjs";
import { UPSTREAM_CHECKOUT_SKIP_REASON } from "./hwp-studio-overrides.mjs";

// Regression guard for the HWP formatting toolbar combos: style/language/font combos take the reference
// `.sb-combo` 27px height, the line-spacing combo keeps its 27px exception and dialog combos take the 24px token.
// The reference file lives in the rhwp submodule, which CI does not check out, so the test is skipped
// when the file is absent (same pattern as the height test in scripts/test-hwp-studio.mjs).

const css = readText(fileURLToPath(new URL("../apps/hwp-studio/src/styles/custom-select.css", import.meta.url)));
const referencePath = fileURLToPath(new URL("../third_party/rhwp/rhwp-studio/src/styles/style-bar.css", import.meta.url));
const declaration = (selector, property) => {
  const rules = styleRules(css).filter((rule) => rule.selector === selector);
  for (const rule of rules) {
    const found = rule.declarations.find(([name]) => name === property);
    if (found) return found[1];
  }
  return undefined;
};

test("hwp-studio style-bar combos match the reference .sb-combo height and dialogs take the 24px token", { skip: !fs.existsSync(referencePath) && UPSTREAM_CHECKOUT_SKIP_REASON }, () => {
  const reference = readText(referencePath);
  const referenceHeight = styleRules(reference)
    .filter((rule) => rule.selector.split(",").map((part) => part.trim()).includes(".sb-combo"))
    .map((rule) => rule.declarations.find(([name]) => name === "height")?.[1])
    .find(Boolean);
  assert.equal(declaration("#style-bar .custom-select", "height"), referenceHeight);
  assert.equal(declaration("#style-bar .custom-select", "height"), "27px");
  assert.equal(declaration('#style-bar .custom-select[data-select-id="linespacing-select"]', "height"), "27px");
  assert.equal(declaration(".dialog-wrap .custom-select", "height"), "var(--control-height-sm)");
});
