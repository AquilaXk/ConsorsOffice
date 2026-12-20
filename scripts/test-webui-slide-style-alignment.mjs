import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { styleRules } from "./design-guard.mjs";

// Regression guards for the SLIDE formatting and notes master toolbars: each `.sb-group` is an inline flex row
// with a 4px gap (replacing inline whitespace, all controls share one top), and the notes master size stepper
// gets the 24px frame outside a dialog.

const toolbar = readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/toolbar.css", import.meta.url)));
const content = readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/content.css", import.meta.url)));
const declaration = (css, selector, property) => {
  const rules = styleRules(css).filter((rule) => rule.selector === selector);
  for (const rule of rules) {
    const found = rule.declarations.find(([name]) => name === property);
    if (found) return found[1];
  }
  return undefined;
};

test("slide style bar groups center their controls and the notes master stepper uses the 24px frame", () => {
  assert.equal(declaration(toolbar, "#slide-style-bar .sb-group", "display"), "inline-flex");
  assert.equal(declaration(toolbar, "#slide-style-bar .sb-group", "align-items"), "center");
  assert.equal(declaration(toolbar, "#slide-style-bar .sb-group", "gap"), "var(--space-2)");
  assert.equal(declaration(content, ".slide-master-controls .eo-stepper", "height"), "var(--control-height-sm)");
  assert.equal(declaration(content, ".slide-master-controls .eo-stepper", "border"), "var(--control-border-width) solid var(--color-border)");
  assert.equal(declaration(content, ".slide-master-controls .eo-stepper", "border-radius"), "var(--control-radius)");
  assert.equal(declaration(content, ".slide-master-controls .eo-stepper", "background"), "var(--color-surface)");
});
