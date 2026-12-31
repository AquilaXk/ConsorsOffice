import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stripTypeScriptTypes } from "node:module";
import { readText } from "./test-support/read-text.mjs";
import { boxInsetViolations, boxWidthViolations, labelGapViolations, stepperGeometryViolations } from "./design-guard.mjs";
import { designDocViolations } from "./design-tokens.mjs";
import { analyzeBoxTruncations } from "./webkit-dom/box-truncation.mjs";
import { analyzeBoxWidths } from "./webkit-dom/box-width.mjs";
import { analyzeBoxInsets } from "./webkit-dom/box-inset.mjs";
import { analyzeUnitSteppers } from "./webkit-dom/unit-stepper.mjs";
import { analyzeLabelGaps } from "./webkit-dom/label-gap.mjs";

// PD-992 contract: HWP 3 previously-unopened modals (format:char-shape, page:new-page-num / page:new-number,
// tool:sort) + Pages inspector boxWidth alignment (pages-insp-lineamount vs pages-insp-size 7px drift).

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI_DIR = path.join(REPO, "crates/consorsoffice-app/ui");
const HWP_SRC = path.join(REPO, "apps/hwp-studio/src");
const ui = (name) => readText(path.join(UI_DIR, name));
const hwp = (rel) => readText(path.join(HWP_SRC, rel));

const TOKENS = ui("tokens.css");
const SHELL = ui("shell.css");
const HWP_OVERRIDES = hwp("eo-overrides.css");
const HWP_MODAL = hwp("styles/modal-dialogs.css");
const HWP_SELECT = hwp("styles/custom-select.css");
const HWP_MAIN = hwp("main.ts");
const HWP_SORT = hwp("command/sort.ts");
const HWP_STEPPER = hwp("ui/number-stepper.ts");
const DESIGN_SYSTEM = readText(path.join(REPO, "docs/design-system.md"));
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));

test("PD-992 restores missing HWP border/radius/dark-stepper tokens and enforces static CSS contracts", () => {
  assert.match(HWP_OVERRIDES, /--control-border-width:\s*1px;/, "HWP mirrors --control-border-width so calc(inset - border) does not collapse");
  assert.match(HWP_OVERRIDES, /--control-radius:\s*2px;/, "HWP mirrors --control-radius");
  assert.match(HWP_OVERRIDES, /:root\[data-theme-effective="dark"\]\s*\{[^}]*--stepper-glyph-color:\s*#aaaaaa;/, "HWP mirrors dark --stepper-glyph-color");
  assert.match(HWP_OVERRIDES, /#style-bar \.sb-field-grid\s*\{[^}]*var\(--control-width-md\)\s+var\(--control-width-md\)\s+var\(--control-width-md\)\s+var\(--control-width-sm\)\s+var\(--control-width-md\)/);

  for (const [name, css] of [
    ["shell.css", SHELL],
    ["HWP eo-overrides.css", HWP_OVERRIDES],
    ["HWP modal-dialogs.css", HWP_MODAL],
    ["HWP custom-select.css", HWP_SELECT],
  ]) {
    assert.deepEqual(boxWidthViolations(css, name, TOKENS), [], `${name}: box width token contract`);
    assert.deepEqual(boxInsetViolations(css, name, "", { requireRules: false }), [], `${name}: box inset contract`);
    assert.deepEqual(stepperGeometryViolations(css, name, "", { requireRules: false }), [], `${name}: stepper geometry contract`);
  }
  assert.deepEqual(labelGapViolations(SHELL, TOKENS), []);
  assert.deepEqual(labelGapViolations(HWP_MODAL, TOKENS), []);
  assert.deepEqual(designDocViolations(DESIGN_SYSTEM, TOKENS), []);
});

test("PD-992 wires HWP CharShapeDialog unit-stepper enhancement, SortDialog class, and Pages inspector alignment", () => {
  assert.match(HWP_MAIN, /enhanceCharShapeDialogs/);
  assert.match(HWP_STEPPER, /export function enhanceCharShapeDialogs/);
  assert.match(HWP_STEPPER, /hwp-unit-field/);
  assert.match(HWP_STEPPER, /data-cs-width|dataset\.csWidth/);
  assert.match(HWP_SORT, /classList\.add\('hwp-sort-dialog'\)/);
  assert.match(HWP_MODAL, /\.hwp-unit-field\s*\{[^}]*width:\s*var\(--control-width-sm\);[^}]*height:\s*var\(--control-height-sm\);/s);
  assert.match(HWP_MODAL, /\.hwp-unit-box\s*\{[^}]*overflow:\s*hidden;/s);
  assert.match(HWP_MODAL, /\.cs-dialog \.dialog-row > \.dialog-label:first-child\s*\{[^}]*width:\s*auto;\s*min-width:\s*68px;/s);
  assert.match(HWP_MODAL, /\.cs-dialog \.dialog-row > \.dialog-label:nth-of-type\(2\)\s*\{[^}]*width:\s*auto;\s*min-width:\s*56px;/s);
  assert.match(HWP_MODAL, /\.hwp-sort-dialog \.dialog-input\s*\{[^}]*width:\s*var\(--control-width-sm\);[^}]*height:\s*var\(--control-height-sm\);/s);
  assert.doesNotMatch(HWP_MODAL, /\.cs-dialog \.custom-select\[data-cs-width="sm"\]\s*\{\s*width:\s*var\(--control-width-sm\);\s*\}/);
  assert.match(HWP_MODAL, /\.cs-dialog \.custom-select\[data-cs-width="full"\]\s*\{[^}]*width:\s*var\(--control-width-full\);/);

  // Pages inspector: keep fixed label column + 8px gap and 2-combo rows on the default md token (PD-1187).
  assert.match(SHELL, /\.pages-insp-row > \.pages-insp-sublabel:first-child\s*\{\s*flex:\s*0 0 var\(--pages-insp-label-col\);\s*width:\s*var\(--pages-insp-label-col\);\s*text-align:\s*right;\s*\}/);
  assert.match(SHELL, /\.pages-insp-row:has\(> \.custom-select \+ \.custom-select\) > \.custom-select\s*\{\s*width:\s*var\(--control-width-md\);\s*\}/);
  assert.doesNotMatch(SHELL, /\.pages-insp-row:has\(> \.pages-insp-sublabel:first-child \+ \.pages-insp-num:last-child\) > \.pages-insp-num\s*\{\s*margin-inline-end:\s*calc\(18px \+ var\(--space-2\)\);/);

  assert.match(HWP_MAIN, /import\s*\{[^}]*enhanceCharShapeDialogs[^}]*\}\s*from\s*['"]\.\/ui\/number-stepper\.ts['"]/);
});

test("PD-992 runtime guards accept aligned HWP/Pages fields and catch regressions (7px drift, 0px border, 1px inset, 72px literal)", () => {
  const widthTokens = { sm: 88, md: 136, full: "100%" };
  const insetTokens = { sm: 10, md: 12, lg: 16 };
  const labelTokens = { beside: 8, above: 10 };

  // Pages inspector aligned column passes; 7px drift fails both align-start and align-end.
  const sizeBox = {
    name: "span#pages-insp-size.eo-stepper.pages-insp-size",
    kind: "eo-stepper",
    classes: ["eo-stepper", "pages-insp-size"],
    box: { left: 1180, right: 1268, top: 200, bottom: 224, width: 88, height: 24 },
    fillGap: 0, leftInset: 147, trailing: false, inGrid: false, iconOnly: false, leadingIcon: null, colorChip: false, label: null,
  };
  const lineAligned = { ...sizeBox, name: "span#pages-insp-lineamount.eo-stepper.pages-insp-num", classes: ["eo-stepper", "pages-insp-num"], box: { left: 1180, right: 1268, top: 440, bottom: 464, width: 88, height: 24 } };
  const lineDrifted = { ...lineAligned, box: { left: 1173, right: 1261, top: 440, bottom: 464, width: 88, height: 24 }, fillGap: 7 };
  assert.deepEqual(analyzeBoxWidths("body", [sizeBox, lineAligned], widthTokens), []);
  const driftRules = analyzeBoxWidths("body", [sizeBox, lineDrifted], widthTokens).map((v) => v.rule);
  assert.deepEqual(driftRules, ["align-start", "align-end"]);

  // HWP .hwp-unit-field / .hwp-nn-field: clean unified box passes; missing border or 1px inset fails.
  const hwpUnitOk = {
    name: "div.hwp-unit-field", kind: "hwp-unit-field", hasUnit: true,
    fieldBox: { left: 400, right: 488, top: 100, bottom: 124, width: 88, height: 24 },
    value: { left: 410, right: 432, top: 101, bottom: 123, width: 22, height: 22 },
    unit: { left: 432, right: 443, top: 101, bottom: 123, width: 11, height: 22 },
    unitText: { found: true, lines: 1, left: 432, right: 443, top: 106, bottom: 118, width: 11, height: 12 },
    buttons: { left: 471, right: 487, top: 101, bottom: 123, width: 16, height: 22 },
    glyphRects: [
      { left: 471, right: 487, top: 101, bottom: 112, width: 16, height: 11 },
      { left: 471, right: 487, top: 112, bottom: 123, width: 16, height: 11 },
    ],
    textAlign: "left", boxBorder: 1, buttonsBackgroundAlpha: 0, buttonsBorder: 0, buttonsRadius: "0px",
    dividerContent: "none", dividerHeight: "auto", inputOverflow: 0, unitOverflow: 0,
  };
  assert.deepEqual(analyzeUnitSteppers("hwp:format:char-shape:basic", [hwpUnitOk], {}), []);
  assert.ok(analyzeUnitSteppers("hwp:page:new-page-num", [{ ...hwpUnitOk, boxBorder: 0 }], {}).some((v) => v.rule === "box-border"));

  const hwpInsetBad = {
    name: "button.custom-select-trigger", kind: "custom-select",
    box: { left: 450, right: 586, top: 298, bottom: 322, width: 136, height: 24 },
    inset: 1, start: 451, textAlign: "left", textFound: true, iconOnly: false, text: null, leadingIcon: null,
    overflow: 0, textOverflow: 0, combo: { arrowCount: 1, upChevrons: 0, textArrowOverlap: 0 }, inGrid: false,
  };
  assert.ok(analyzeBoxInsets("hwp:tool:sort", [hwpInsetBad], insetTokens).some((v) => v.rule === "inset"));
  assert.deepEqual(analyzeBoxInsets("hwp:tool:sort", [{ ...hwpInsetBad, inset: 10, start: 460 }], insetTokens), []);

  // SortDialog 72px off-token input caught by analyzeBoxWidths; 88px sm passes.
  const sortInput72 = { ...sizeBox, name: "input.dialog-input", kind: "input", classes: ["dialog-input"], box: { left: 640, right: 712, top: 400, bottom: 422, width: 72, height: 22 }, fillGap: 101 };
  assert.ok(analyzeBoxWidths("hwp:tool:sort", [sortInput72], widthTokens).some((v) => v.rule === "token"));
  assert.deepEqual(analyzeBoxWidths("hwp:tool:sort", [{ ...sortInput72, box: { ...sortInput72.box, width: 88, right: 728, height: 24 } }], widthTokens), []);

  // Label gap + truncation analyzers accept clean HWP entries.
  assert.deepEqual(analyzeLabelGaps("hwp:page:new-page-num", [{ label: "label.hwp-nn-label", labelText: "시작 번호:", control: "div.hwp-nn-field", relation: "beside", gap: 8 }], labelTokens), []);
  assert.deepEqual(analyzeBoxTruncations("hwp:format:char-shape:basic", [{
    name: "button.custom-select-trigger", kind: "custom-select", selectId: "", width: 229, height: 24,
    defaultValue: "함초롬바탕",
    default: { overflowPx: 0, scrollWidth: 55, clientWidth: 192, ellipsized: false, truncated: false, reasons: [] },
    expanded: { probed: true, probeValue: "Noto Sans CJK JP Regular", overflowPx: 0, scrollWidth: 138, clientWidth: 192, ellipsized: false, truncated: false, reasons: [] },
  }]), []);
});

test("PD-992 wires audit-truncation.mjs and hwp-menu.mjs for all 3 HWP modals and registers policy + weights", () => {
  const audit = readText(path.join(REPO, "scripts/webkit-dom/audit-truncation.mjs"));
  const hwpMenu = readText(path.join(REPO, "scripts/webkit-dom/hwp-menu.mjs"));
  const unitStepper = readText(path.join(REPO, "scripts/webkit-dom/unit-stepper.mjs"));
  assert.match(audit, /"page:new-page-num"/);
  assert.match(audit, /format:char-shape/);
  assert.match(audit, /tool:sort/);
  assert.match(audit, /borderFill/);
  assert.match(hwpMenu, /PD-992: HWP 3 modals/);
  assert.match(unitStepper, /\.hwp-unit-field/);
  assert.match(unitStepper, /\.hwp-nn-field/);
  for (const rel of [
    "scripts/webkit-dom/box-width.mjs",
    "scripts/webkit-dom/box-inset.mjs",
    "scripts/webkit-dom/unit-stepper.mjs",
    "scripts/webkit-dom/label-gap.mjs",
  ]) {
    assert.match(readText(path.join(REPO, rel)), /__visible_hwp_dialog__/, `${rel} resolves topmost visible HWP dialog`);
  }

  assert.match(POLICY, /^## PD-992: /m);
  assert.match(POLICY, /- \*\*Decision \(`PD-992`\)\*\*/);
  assert.match(POLICY, /scripts\/test-webui-hwp-truncation-pd992\.mjs/);
  const section779 = POLICY.slice(POLICY.indexOf("## PD-779:"), POLICY.indexOf("## PD-780:"));
  assert.match(section779, /PD-992/);
  assert.match(DESIGN_SYSTEM, /PD-992/);
  assert.ok(Number.isFinite(WEIGHTS["test-webui-hwp-truncation-pd992.mjs"]) && WEIGHTS["test-webui-hwp-truncation-pd992.mjs"] >= 1);
  assert.ok(fs.existsSync(path.join(REPO, "apps/hwp-studio/src/ui/number-stepper.ts")));
});

test("PD-992 number-stepper.ts stepField and locale-independent classifyCharShapeCombos execute cleanly", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eo-hwp-stepper-pd992-"));
  let mod;
  try {
    const out = path.join(dir, "number-stepper.mjs");
    fs.writeFileSync(out, stripTypeScriptTypes(HWP_STEPPER));
    mod = await import(pathToFileURL(out).href);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  const makeInput = ({ value, min = "", max = "", step = "1", disabled = false, readOnly = false }) => {
    const attrs = new Map([["min", String(min)], ["max", String(max)], ["step", String(step)]]);
    const events = [];
    return {
      value: String(value),
      disabled,
      readOnly,
      events,
      getAttribute: (k) => (attrs.get(k) === "" ? null : attrs.get(k) ?? null),
      dispatchEvent: (ev) => { events.push(ev.type); return true; },
    };
  };

  // Decimal stepping (기준 크기 0.5pt) + clamping
  const size = makeInput({ value: "10.0", min: "1", max: "4096", step: "0.5" });
  assert.equal(mod.stepField(size, 1), true);
  assert.equal(size.value, "10.5");
  assert.deepEqual(size.events, ["input", "change"]);
  assert.equal(mod.stepField(size, 1), true);
  assert.equal(size.value, "11");
  assert.equal(mod.stepField(size, -1), true);
  assert.equal(size.value, "10.5");

  // Negative stepping & lower bound clamp (자간 -50..50)
  const spacing = makeInput({ value: "0", min: "-50", max: "50", step: "1" });
  assert.equal(mod.stepField(spacing, -1), true);
  assert.equal(spacing.value, "-1");
  spacing.value = "-50";
  spacing.events.length = 0;
  assert.equal(mod.stepField(spacing, -1), false);
  assert.equal(spacing.value, "-50");
  assert.deepEqual(spacing.events, []);

  // Disabled / readOnly / empty input
  const off = makeInput({ value: "10", min: "1", max: "100", step: "1", disabled: true });
  assert.equal(mod.stepField(off, 1), false);
  assert.equal(off.value, "10");
  const ro = makeInput({ value: "10", min: "1", max: "100", step: "1", readOnly: true });
  assert.equal(mod.stepField(ro, 1), false);
  const empty = makeInput({ value: "", min: "1", max: "4096", step: "0.5" });
  assert.equal(mod.stepField(empty, 1), true);
  assert.equal(empty.value, "1");

  // Locale-independent combo classification: works identically with English labels (no Korean regex).
  const makeSelect = ({ tab, optionValues = [], hasOptgroup = false }) => {
    const wrapper = { dataset: {} };
    const panel = { dataset: { tab }, _selects: [] };
    const sel = {
      options: optionValues.map((v) => ({ value: v })),
      closest: (s) => (s === ".custom-select" ? wrapper : s === ".dialog-tab-panel" ? panel : null),
      querySelector: (s) => {
        if (s === "optgroup") return hasOptgroup ? {} : null;
        const m = /^option\[value="([^"]+)"\]$/.exec(s);
        return m && optionValues.includes(m[1]) ? {} : null;
      },
      _wrapper: wrapper,
      _panel: panel,
    };
    return sel;
  };
  const langEn = makeSelect({ tab: "basic", optionValues: ["0", "1", "2", "3", "4", "5", "6", "7"] });
  const fontEn = makeSelect({ tab: "basic", optionValues: ["Noto Sans"], hasOptgroup: true });
  const ulPosEn = makeSelect({ tab: "extended", optionValues: ["None", "Bottom", "Center", "Top"] });
  const ulShapeEn = makeSelect({ tab: "extended", optionValues: ["0", "1", "2"] });
  const borderTypeEn = makeSelect({ tab: "borderFill", optionValues: ["0", "1", "2"] });
  const mockDialog = {
    querySelectorAll: (sel) => (sel === "select.dialog-select" ? [langEn, fontEn, ulPosEn, ulShapeEn, borderTypeEn] : []),
  };
  mod.classifyCharShapeCombos(mockDialog);
  assert.equal(langEn._wrapper.dataset.csWidth, undefined, "basic langSelect stays default md regardless of locale");
  assert.equal(fontEn._wrapper.dataset.csWidth, "full", "basic fontSelect tagged full regardless of locale");
  assert.equal(ulPosEn._wrapper.dataset.csWidth, undefined, "extended ulPosSelect stays default md regardless of locale");
  assert.equal(ulShapeEn._wrapper.dataset.csWidth, undefined, "extended ulShapeSelect stays default md");
  assert.equal(borderTypeEn._wrapper.dataset.csWidth, undefined, "borderFill selects stay default md");
});
