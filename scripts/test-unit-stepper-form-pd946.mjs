import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { stepperGeometryViolations, styleRules } from "./design-guard.mjs";
import { designDocViolations, readTokenMap, tokenPx } from "./design-tokens.mjs";
import { analyzeUnitSteppers } from "./webkit-dom/unit-stepper.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";

// Unit/stepper form contract (PD-946): one bordered field box with the value and unit attached at the left
// and the up/down chevrons inside the box's right end. The old separate stepper box (20x24 filled box, 8px
// gap, divider, right-edge unit) must not come back; static CSS guards and the WebKit runtime guard fail on it.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI_DIR = path.join(REPO, "crates/consorsoffice-app/ui");
const ui = (name) => readText(path.join(UI_DIR, name));
const hwp = (rel) => readText(path.join(REPO, "apps/hwp-studio/src", rel));
const TOKENS = ui("tokens.css");
const SHELL = ui("shell.css");
const TOOLBAR = ui("toolbar.css");
const HWP_OVERRIDES = hwp("eo-overrides.css");
const HWP_MODAL = hwp("styles/modal-dialogs.css");
const DESIGN_SYSTEM = readText(path.join(REPO, "docs/design-system.md"));
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));

test("PD-946 tokens define the reference form and remove every old separate-box token", () => {
  const tokens = readTokenMap(TOKENS);
  assert.equal(tokenPx(tokens, "--stepper-width"), 16);
  assert.equal(tokenPx(tokens, "--stepper-glyph-width"), 6);
  assert.equal(tokenPx(tokens, "--stepper-glyph-height"), 3.5);
  for (const legacy of [
    "--stepper-gap", "--stepper-radius", "--stepper-glyph-offset-x", "--stepper-glyph-offset-y",
    "--stepper-divider-width", "--stepper-divider-color", "--stepper-fill-bg",
    "--stepper-fill-bg-hover", "--stepper-fill-bg-disabled",
  ]) {
    assert.equal(TOKENS.includes(`${legacy}:`), false, `tokens.css: ${legacy} is removed`);
    assert.equal(HWP_OVERRIDES.includes(`${legacy}:`), false, `HWP eo-overrides.css: ${legacy} is removed`);
  }
  for (const [file, css] of [["shell.css", SHELL], ["toolbar.css", TOOLBAR], ["modal-dialogs.css", HWP_MODAL]]) {
    for (const legacy of ["--stepper-gap", "--stepper-radius", "--stepper-divider-", "--stepper-fill-bg", "--stepper-glyph-offset-"]) {
      assert.equal(css.includes(legacy), false, `${file}: no legacy stepper token reference ${legacy}`);
    }
  }
  assert.match(DESIGN_SYSTEM, /PD-946/);
  assert.match(DESIGN_SYSTEM, /참조 캡처 실측\(PD-946\)/);
  assert.match(DESIGN_SYSTEM, /\| 스텝퍼 쉐브론 열 \| `--stepper-width` \| 16px \|/);
  assert.match(DESIGN_SYSTEM, /\| 스텝퍼 글리프 \| `--stepper-glyph-width` `--stepper-glyph-height` \| 6px \/ 3\.5px \|/);
  assert.deepEqual(designDocViolations(DESIGN_SYSTEM, TOKENS), []);
});

test("the shared CSS has one box with value+unit at left and chevrons inside the right end in main and HWP", () => {
  const combined = [SHELL, TOOLBAR, HWP_MODAL].join("\n");
  assert.deepEqual(stepperGeometryViolations(combined, "common", TOKENS), []);
  for (const [name, css] of [["shell.css", SHELL], ["toolbar.css", TOOLBAR], ["modal-dialogs.css", HWP_MODAL], ["HWP eo-overrides.css", HWP_OVERRIDES]]) {
    assert.deepEqual(stepperGeometryViolations(css, name, "", { requireRules: false }), [], `${name}: no old form or legacy token`);
  }
  const stepper = styleRules(SHELL).find((r) => r.selector === ".eo-stepper.eo-stepper");
  const decl = new Map(stepper.declarations);
  assert.equal(decl.get("grid-template-columns"), "auto auto minmax(0, 1fr) var(--stepper-width)");
  assert.equal(decl.get("padding"), "0 0 0 calc(var(--control-inset-sm) - var(--control-border-width))");
  assert.equal(decl.get("border"), "var(--control-border-width) solid var(--color-border-input)");
  assert.equal(decl.get("background"), "var(--color-surface)");
  const input = styleRules(SHELL).find((r) => r.selector === '.eo-stepper > input[type="number"].eo-stepper-input.eo-stepper-input');
  const inputDecl = new Map(input.declarations);
  assert.equal(inputDecl.get("inline-size"), "auto !important");
  assert.equal(inputDecl.get("text-align"), "left");
  assert.equal(inputDecl.get("field-sizing"), "content");
  assert.equal(inputDecl.get("border"), "0");
  const buttons = styleRules(SHELL).find((r) => r.selector === ".eo-stepper-buttons");
  const buttonsDecl = new Map(buttons.declarations);
  assert.equal(buttonsDecl.get("background"), "transparent");
  assert.equal(buttonsDecl.get("border"), "0");
  assert.equal(buttonsDecl.get("border-radius"), "0");
  assert.ok(styleRules(SHELL).filter((r) => r.selector.includes(".eo-stepper-buttons::after")).every((r) => new Map(r.declarations).get("content") === "none"), "no divider pseudo-element draws content");
  for (const css of [SHELL, TOOLBAR, HWP_MODAL]) {
    for (const rule of styleRules(css)) {
      if (!/(?:eo-stepper-buttons|sb-stepper-col|hwp-stepper)::after/.test(rule.selector)) continue;
      const content = new Map(rule.declarations).get("content");
      assert.equal(content, "none", `divider pseudo-element must not draw: ${rule.selector}`);
    }
  }
  assert.match(HWP_MODAL, /\.hwp-zoom-field \{[^}]*grid-template-columns: minmax\(0, 1fr\) var\(--stepper-width\);/);
  assert.match(HWP_MODAL, /\.hwp-zoom-unit \{[^}]*position: static;/);
  assert.match(HWP_MODAL, /\.hwp-tc-input \{[^}]*width: var\(--control-width-sm\) !important;[^}]*text-align: left;/);
  assert.match(HWP_MODAL, /\.hwp-rc-count-field \{[^}]*grid-template-columns: minmax\(0, 1fr\) var\(--stepper-width\);/);
  assert.match(HWP_MODAL, /\.hwp-nn-field \{[^}]*grid-template-columns: minmax\(0, 1fr\) var\(--stepper-width\);/);
  assert.match(TOOLBAR, /\.sb-size-group \{[^}]*grid-template-columns: auto auto minmax\(0, 1fr\) var\(--stepper-width\);/);
  assert.match(TOOLBAR, /\.sb-ls-group \{[^}]*grid-template-columns: auto minmax\(0, 1fr\) var\(--stepper-width\);/);
  assert.match(HWP_OVERRIDES, /--stepper-up-mask:/);
  assert.match(TOOLBAR, /--stepper-up-mask:/);
  assert.match(ui("number-stepper.js"), /field-sizing/);
  assert.match(ui("number-stepper.js"), /bindValueSync/);
});

test("old form arrival fails the static guard: separate box, divider, right-edge unit, old gap and per-screen cover", () => {
  const oldBox = `
    .eo-stepper.eo-stepper { grid-template-columns: minmax(0, 1fr) var(--stepper-gap) var(--stepper-width); padding: 0; border: 0; background: transparent; }
    .eo-stepper-buttons { inline-size: var(--stepper-width); block-size: 100%; border: 0; border-radius: var(--stepper-radius); background: var(--stepper-fill-bg); }
    .eo-stepper-buttons::after { content: ""; top: 50%; height: var(--stepper-divider-width); background: var(--stepper-divider-color); }
    .sb-size-group { grid-template-columns: minmax(0, 1fr) auto var(--stepper-gap) var(--stepper-width); padding: 0; border: 0; background: transparent; }
    .sb-size-group .sb-size-input { text-align: left; border: 0; padding: 0; field-sizing: content; }
    .sb-size-group .sb-size-unit:not([hidden]) { border: 0; padding: 0; background: transparent; color: var(--ui-text); }
    .sb-stepper-col { inline-size: var(--stepper-width); border: 0; border-radius: var(--stepper-radius); background: var(--stepper-fill-bg); }
    .hwp-stepper { width: var(--stepper-width); height: var(--control-height-sm); border: 0; border-radius: var(--stepper-radius); background: var(--stepper-fill-bg); }
    .hwp-step::before { width: var(--stepper-glyph-width); height: var(--stepper-glyph-height); mask: var(--stepper-down-mask) center / contain no-repeat; }
    .hwp-step-up::before { mask-image: var(--stepper-up-mask); }
  `;
  const found = stepperGeometryViolations(oldBox, "old.css", TOKENS);
  assert.ok(found.some((v) => v.selector === ".eo-stepper.eo-stepper" && v.property === "grid-template-columns"), "old gap grid is caught");
  assert.ok(found.some((v) => v.selector === ".eo-stepper-buttons" && v.property === "background"), "old filled stepper box is caught");
  assert.ok(found.some((v) => v.selector === ".eo-stepper-buttons" && v.property === "border-radius"), "old rounded stepper box is caught");
  assert.ok(found.some((v) => v.selector === ".eo-stepper-buttons::after"), "old divider is caught");
  assert.ok(found.some((v) => v.selector === ".sb-stepper-col" && v.property === "background"), "old toolbar stepper fill is caught");
  assert.ok(found.some((v) => v.selector === ".hwp-stepper" && v.property === "background"), "old HWP stepper fill is caught");
  const legacyToken = TOKENS.replace("  --stepper-width: 16px;", "  --stepper-width: 16px;\n  --stepper-gap: 8px;");
  assert.ok(stepperGeometryViolations(oldBox, "old.css", legacyToken).some((v) => v.property === "--stepper-gap"));
  const rightUnit = `.eo-stepper > .dialog-unit { grid-area: 1 / 2; border: 1px solid var(--color-border-input); border-inline-start: 0; padding: 0 4px 0 0; background: var(--color-surface); font-size: inherit; color: inherit; }`;
  const unitFound = stepperGeometryViolations(rightUnit, "old.css", TOKENS, { requireRules: false });
  assert.ok(unitFound.some((v) => v.selector === ".eo-stepper > .dialog-unit" && /right edge/.test(v.reason)), "right-edge unit border is caught");
  const screenCover = `${oldBox}\n#doc-note-dialog .eo-stepper-buttons { background: var(--ui-surface); border-radius: var(--control-radius); }`;
  assert.ok(stepperGeometryViolations(screenCover, "old.css", TOKENS).some((v) => /screen-specific/.test(v.reason)), "per-screen stepper cover is caught");
});

const goodBox = (overrides = {}) => ({
  name: "span.eo-stepper", kind: "eo-stepper", hasUnit: true,
  fieldBox: { left: 100, right: 188, top: 40, bottom: 64, width: 88, height: 24 },
  value: { left: 105, right: 113, top: 41, bottom: 63, width: 8, height: 22 },
  unit: { left: 113, right: 125, top: 41, bottom: 63, width: 12, height: 22 },
  unitText: { found: true, lines: 1, left: 113, right: 124, top: 46, bottom: 58, width: 11, height: 12 },
  buttons: { left: 171, right: 187, top: 41, bottom: 63, width: 16, height: 22 },
  glyphRects: [
    { left: 176, right: 182, top: 42, bottom: 45.5, width: 6, height: 3.5 },
    { left: 176, right: 182, top: 58.5, bottom: 62, width: 6, height: 3.5 },
  ],
  textAlign: "left", boxBorder: 1, buttonsBackgroundAlpha: 0, buttonsBorder: 0, buttonsRadius: "0px",
  dividerContent: "none", dividerHeight: "auto", inputOverflow: 0, unitOverflow: 0,
  ...overrides,
});

test("the runtime analyzer accepts the reference form and names each old-form or layout violation", () => {
  assert.deepEqual(analyzeUnitSteppers("dialog", [goodBox()], {}), []);
  const rulesOf = (items) => analyzeUnitSteppers("dialog", items, {}).map((v) => v.rule);
  assert.ok(rulesOf([goodBox({ textAlign: "right" })]).includes("value-left"), "right-aligned value is caught");
  assert.ok(rulesOf([goodBox({ unit: { ...goodBox().unit, left: 118, right: 130 } })]).includes("unit-attached"), "unit separated from the value is caught");
  assert.ok(rulesOf([goodBox({ buttons: { left: 196, right: 212, top: 41, bottom: 63, width: 16, height: 22 } })]).includes("chevrons-inside-right"), "separate stepper box outside the field is caught");
  assert.ok(rulesOf([goodBox({ unit: { ...goodBox().unit, left: 175, right: 187 } })]).includes("unit-right-touch"), "unit touching the right border is caught");
  assert.ok(rulesOf([goodBox({ buttonsBackgroundAlpha: 1, buttonsRadius: "6px" })]).includes("old-stepper-box"), "old grey stepper box is caught");
  assert.ok(rulesOf([goodBox({ dividerContent: '""', dividerHeight: "1px" })]).includes("old-stepper-divider"), "old divider pseudo-element is caught");
  assert.ok(rulesOf([goodBox({ unitText: { ...goodBox().unitText, lines: 2 } })]).includes("unit-wrap"), "wrapped unit is caught");
  assert.ok(rulesOf([goodBox({ unitOverflow: 4 })]).includes("unit-clip"), "clipped unit is caught");
  assert.ok(rulesOf([goodBox({ inputOverflow: 6 })]).includes("value-clip"), "clipped value is caught");
  assert.ok(rulesOf([goodBox({ boxBorder: 0 })]).includes("box-border"), "missing shared field border is caught");
  const overlap = goodBox({ unit: { ...goodBox().unit, left: 165, right: 177 } });
  assert.ok(rulesOf([overlap]).includes("unit-buttons-overlap"), "unit overlapping chevrons is caught");
  assert.ok(rulesOf([goodBox({ glyphRects: [{ left: 172, right: 178, top: 42, bottom: 45.5, width: 6, height: 3.5 }, goodBox().glyphRects[1]] })]).length === 0, "glyph inside box is accepted");
  const clippedGlyph = goodBox({ glyphRects: [{ left: 166, right: 172, top: 42, bottom: 45.5, width: 6, height: 3.5 }, goodBox().glyphRects[1]] });
  assert.ok(rulesOf([clippedGlyph]).includes("chevron-glyph-clip"), "chevron outside its button is caught");
  assert.ok(rulesOf([goodBox({ glyphRects: [goodBox().glyphRects[1], goodBox().glyphRects[0]] })]).includes("chevron-order"), "swapped up/down chevrons are caught");
});

test("the WebKit dialog and gallery guards and the audit script run the same analyzer", () => {
  const layout = readText(path.join(REPO, "scripts/webkit-dom/dialog-layout.mjs"));
  const gallery = readText(path.join(REPO, "scripts/webkit-dom/control-gallery.mjs"));
  const unitStepper = readText(path.join(REPO, "scripts/webkit-dom/unit-stepper.mjs"));
  const audit = readText(path.join(REPO, "scripts/webkit-dom/audit-unit-stepper.mjs"));
  assert.match(layout, /collectUnitSteppers/);
  assert.match(layout, /analyzeUnitSteppers/);
  assert.match(gallery, /collectUnitSteppers/);
  assert.match(gallery, /analyzeUnitSteppers/);
  assert.match(unitStepper, /PD-946/);
  assert.match(audit, /collectUnitSteppers/);
  assert.match(audit, /unit-stepper\.mjs/);
  assert.ok(fs.existsSync(path.join(REPO, "scripts/webkit-dom/audit-unit-stepper.mjs")));
  const gallerySource = readText(path.join(REPO, "scripts/webkit-dom/control-gallery.mjs"));
  assert.match(gallerySource, /collectUnitSteppers/);
});

test("PD-946 policy entry, weights and vacant numbers are registered without taking reserved numbers", () => {
  assert.match(POLICY, /^## PD-946: .*단위.*스테퍼/m);
  assert.match(POLICY, /- \*\*Decision \(`PD-946`\)\*\*/);
  assert.match(POLICY, /scripts\/test-unit-stepper-form-pd946\.mjs/);
  assert.match(POLICY, /scripts\/webkit-dom\/audit-unit-stepper\.mjs/);
  assert.ok(Number.isFinite(WEIGHTS["test-unit-stepper-form-pd946.mjs"]) && WEIGHTS["test-unit-stepper-form-pd946.mjs"] >= 1);
  for (const reserved of [948]) assert.ok(KNOWN_VACANT_PD_NUMBERS.has(reserved), `PD-${reserved} remains reserved vacant`);
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(949), false, "PD-949 is used, not vacant");
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(951), false, "PD-951 is used, not vacant");
  for (const used of [940, 941, 942, 943, 944, 945, 947, 950, 952]) assert.equal(KNOWN_VACANT_PD_NUMBERS.has(used), false, `PD-${used} is used, not vacant`);
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(946), false, "PD-946 is used, not vacant");
});
