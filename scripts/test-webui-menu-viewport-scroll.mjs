import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { styleRules } from "./design-guard.mjs";

// Regression guard for the viewport scroll cap of menu dropdowns and sub-menus: tall menus scroll inside
// the window instead of running past its bottom edge (measured in WebKit on DOC 삽입 and SLIDE 서식).

const css = readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/menu-bar.css", import.meta.url)));
const declaration = (selector, property) => {
  const rules = styleRules(css).filter((rule) => rule.selector === selector);
  for (const rule of rules) {
    const found = rule.declarations.find(([name]) => name === property);
    if (found) return found[1];
  }
  return undefined;
};

test("menu dropdown panels cap their height to the viewport and scroll their items", () => {
  for (const selector of [".menu-dropdown", ".md-sub-panel"]) {
    assert.equal(declaration(selector, "max-height"), "calc(100vh - 28px - var(--space-4))", `${selector} max-height`);
    assert.equal(declaration(selector, "overflow-y"), "auto", `${selector} overflow-y`);
  }
});
