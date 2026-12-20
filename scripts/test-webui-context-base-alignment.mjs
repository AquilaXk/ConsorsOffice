import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { styleRules } from "./design-guard.mjs";

// Regression guards for the low-severity alignment fixes: the SLIDE context menu uses the shared
// `.context-menu` panel and 24px menu-item rows in both thumbnail and canvas modes; the BASE grouping
// combo centers itself in its toolbar row.

const read = (rel) => readText(fileURLToPath(new URL(rel, import.meta.url)));
const styles = read("../crates/consorsoffice-app/ui/styles.css");
const toolbar = read("../crates/consorsoffice-app/ui/toolbar.css");
const menuBar = read("../crates/consorsoffice-app/ui/menu-bar.css");
const baseCss = read("../crates/consorsoffice-app/ui/base.css");
const declaration = (css, selector, property) => {
  const rules = styleRules(css).filter((rule) => rule.selector === selector);
  for (const rule of rules) {
    const found = rule.declarations.find(([name]) => name === property);
    if (found) return found[1];
  }
  return undefined;
};
const hasRule = (css, predicate) => styleRules(css).some(predicate);

test("slide context menu uses the shared context-menu panel and 24px md-item rows in both modes", () => {
  assert.equal(hasRule(styles, (rule) => rule.selector === ".slide-context-menu"), false, "the panel has no slide-only chrome");
  assert.equal(hasRule(styles, (rule) => rule.selector.includes(".slide-context-menu") && rule.declarations.some(([name, value]) => name === "border-radius" && value === "6px")), false, "no 6px radius remains");
  assert.equal(declaration(styles, ".slide-context-menu button", "padding"), "var(--menu-item-padding)");
  assert.equal(declaration(styles, ".slide-context-menu button", "line-height"), "var(--menu-item-line-height)");
  assert.equal(declaration(styles, ".slide-context-menu button", "font-size"), "var(--font-size-base)");
  assert.equal(declaration(styles, ".slide-context-menu button", "border-radius"), "0");
  assert.equal(hasRule(toolbar, (rule) => rule.selector === '.slide-context-menu.context-menu[data-mode="canvas"]'), false, "canvas mode no longer overrides the panel");
  assert.equal(declaration(toolbar, "#slide-ctx-thumb-group", "gap"), "0");
  const panel = styleRules(menuBar).find((rule) => rule.selector === ".context-menu");
  assert.ok(panel, "the shared context-menu rule exists");
  for (const property of ["background", "border", "box-shadow", "padding"]) {
    assert.ok(panel.declarations.some(([name]) => name === property), `.context-menu declares ${property}`);
  }
});

test("the BASE grouping combo centers itself in the toolbar row", () => {
  assert.equal(declaration(baseCss, ".base-group-select", "align-self"), "center");
  assert.equal(declaration(baseCss, ".base-group-select", "min-width"), "124px");
});
