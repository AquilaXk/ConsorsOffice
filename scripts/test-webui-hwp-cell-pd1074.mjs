import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import {
  comboCaretViolations,
  boxInsetViolations,
  boxWidthViolations,
  labelGapViolations,
  stepperGeometryViolations,
  stepperGlyphViolations,
  styleRules,
} from "./design-guard.mjs";
import { designDocViolations, readTokenMap, tokenPx } from "./design-tokens.mjs";
import { analyzeLabelGaps } from "./webkit-dom/label-gap.mjs";
import { analyzeDialog } from "./webkit-dom/dialog-layout.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";

// PD-1074: HWP cell border/background dialog (#doc-cell-border-dialog, HWP flavor) uses the shared box
// width tokens (sm 88px / md 136px), the shared 10px outer text-start inset (1px border + 9px
// --control-padding-x), right-aligned labels with the PD-912 8px label-control gap token, single
// chevron-down combos, and the one-box unit/stepper form (value left, stacked 6x3.5px chevrons inside
// the right end with no separate gray stepper box or divider) on the border tab, the background tab,
// the gradient fields and the picture brightness/contrast fields.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI = (name) => readText(path.join(REPO, "crates/consorsoffice-app/ui", name));
const TOKENS = UI("tokens.css");
const SHELL = UI("shell.css");
const INDEX = UI("index.html");
const DESIGN_SYSTEM = readText(path.join(REPO, "docs/design-system.md"));
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));

const TARGET = /^#doc-cell-border-dialog\s+\.hwp-shade-(?:gradient|picture)(?:[\s.>:]|$)/;
const rules = styleRules(SHELL);
const ruleWith = (selector) => rules.filter((r) => r.selector.split(",").map((p) => p.trim()).includes(selector));
const declarations = (selector) => {
  const map = new Map();
  for (const rule of ruleWith(selector)) for (const [name, value] of rule.declarations) map.set(name, value);
  return map;
};
const oneBoxBlock = () => {
  const blockStart = SHELL.indexOf("/* PD-1074: HWP gradient fields");
  const blockEnd = SHELL.indexOf("/* PD-1074 end */", blockStart);
  assert.ok(blockStart >= 0 && blockEnd > blockStart, "the PD-1074 HWP one-box stepper block exists");
  return SHELL.slice(blockStart, blockEnd);
};

test("PD-1074 shared box width, label column and gap tokens match tokens.css and docs/design-system.md", () => {
  const tokens = readTokenMap(TOKENS);
  assert.equal(tokenPx(tokens, "--control-width-sm"), 88);
  assert.equal(tokenPx(tokens, "--control-width-md"), 136);
  assert.equal(tokenPx(tokens, "--control-width-lg"), 200);
  assert.equal(tokens.get("--control-width-full"), "100%");
  assert.equal(tokenPx(tokens, "--dialog-label-col-width"), 125);
  assert.equal(tokenPx(tokens, "--control-padding-x"), 9);
  assert.equal(tokenPx(tokens, "--control-border-width"), 1);
  assert.equal(tokenPx(tokens, "--picker-padding-end"), 5.5);
  assert.equal(tokenPx(tokens, "--picker-text-gap"), 5);
  assert.equal(tokenPx(tokens, "--label-control-gap"), 8);
  assert.equal(tokenPx(tokens, "--label-control-gap-above"), 10);
  assert.match(TOKENS, /PD-1074/);
  assert.match(DESIGN_SYSTEM, /PD-1074/);
  for (const name of ["--control-width-sm", "--control-width-md", "--control-width-lg", "--control-width-full", "--dialog-label-col-width"]) {
    assert.ok(DESIGN_SYSTEM.includes(name), `docs/design-system.md documents ${name}`);
  }
  assert.deepEqual(designDocViolations(DESIGN_SYSTEM, TOKENS), []);
});

test("HWP border tab aligns labels to 8px gap, sets combos and swatch to md (136px), and restores 10px icon combo inset", () => {
  assert.equal(declarations(".hwp-border-top").get("gap"), "var(--space-8)");
  assert.equal(declarations(".hwp-border-top .dialog-row").get("gap"), "var(--label-control-gap)", "top rows use --label-control-gap (8px)");
  assert.equal(declarations(".hwp-border-color-row").get("gap"), "var(--label-control-gap)", "color row uses --label-control-gap (8px)");

  for (const sel of [
    ".hwp-border-top .dialog-label",
    ".hwp-border-color-row .dialog-label",
    ".hwp-border-pane .hwp-apply-row .dialog-label",
  ]) {
    const label = declarations(sel);
    assert.equal(label.get("min-width"), "50px", `${sel} keeps the 50px label column`);
    assert.equal(label.get("text-align"), "right", `${sel} right-aligns so label text stays 8px from its control`);
  }
  const secondTopLabel = declarations(".hwp-border-top > .dialog-row + .dialog-row .dialog-label");
  assert.equal(secondTopLabel.get("min-width"), "max-content", "두께: label hugs its text with 8px gap to width combo");

  for (const sel of [
    ".hwp-border-top .custom-select",
    ".hwp-border-top .hwp-width-style",
    ".hwp-color-host .dialog-swatch",
    ".hwp-border-pane .hwp-apply-row .custom-select",
  ]) {
    const ctrl = declarations(sel);
    assert.equal(ctrl.get("width"), "var(--control-width-md)", `${sel} uses md width token (136px)`);
  }

  for (const prefix of [".tool-dialog .hwp-border-pane", ".tool-dialog .hwp-shade-pane"]) {
    const iconTrigger = declarations(`${prefix} .custom-select.has-icon .custom-select-trigger`);
    assert.equal(iconTrigger.get("padding-left"), "calc(var(--control-inset-sm) - var(--control-border-width))", `${prefix} icon combo restores the shared 9px text-start inset (10px outer)`);
    assert.equal(iconTrigger.get("padding-right"), "var(--picker-padding-end)", `${prefix} icon combo uses shared --picker-padding-end (5.5px)`);
    assert.equal(iconTrigger.get("column-gap"), "var(--picker-text-gap)", `${prefix} icon combo uses shared --picker-text-gap (5px)`);

    const iconSvg = declarations(`${prefix} .custom-select.has-icon .custom-select-value svg`);
    assert.equal(iconSvg.get("max-width"), "100%", `${prefix} icon SVG fits within the 136px combo value track without overflowing`);
    assert.equal(iconSvg.get("flex"), "0 1 auto", `${prefix} icon SVG shrinks inside the value cell instead of colliding with the chevron`);
  }

  const borderTabRules = rules.filter((r) => /\.hwp-border-|\.hwp-color-host|\.hwp-width-style/.test(r.selector));
  for (const rule of borderTabRules) {
    assert.equal(/\.custom-select-arrow/.test(rule.selector), false, `border tab does not redraw combo carets: ${rule.selector}`);
    for (const [prop, value] of rule.declarations) {
      if (prop === "width") {
        assert.equal(
          /^(?:152|157|151|141)px$/.test(value),
          false,
          `legacy off-token width ${value} is removed from ${rule.selector}`,
        );
      }
    }
  }
  assert.equal(SHELL.includes("--border-hwp-color-width"), false, "legacy 131px border color width token is removed");
});

test("HWP gradient fields use sm/md width tokens, right-aligned labels, the 8px gap and md swatches", () => {
  const fields = declarations(".hwp-gradient-fields");
  assert.equal(
    fields.get("grid-template-columns"),
    "max-content var(--control-width-sm) max-content var(--control-width-sm)",
    "gradient grid columns use the sm width token instead of literal 60px",
  );
  assert.equal(
    fields.get("gap"),
    "var(--space-2) var(--label-control-gap)",
    "gradient grid horizontal gap uses --label-control-gap (8px)",
  );
  assert.equal(declarations(".hwp-gradient-fields .dialog-label").get("text-align"), "right", "gradient labels right-align so 기울임: stays 8px from its control");
  assert.equal(declarations(".hwp-gradient-fields > .dialog-label:nth-of-type(even)").get("margin-inline-start"), "var(--space-4)");
  assert.equal(declarations(".hwp-gradient-fields .dialog-input").get("width"), "var(--control-width-sm)", "gradient numeric box uses sm width token (88px) instead of 56px");
  assert.equal(declarations(".hwp-shade-row .doc-border-color-host .dialog-swatch").get("width"), "var(--control-width-md)", "gradient and fill color swatches use md width token (136px)");
  assert.equal(declarations(".hwp-pattern-style").get("width"), "var(--control-width-md)");
  assert.equal(declarations(".hwp-shade-range .custom-select").get("width"), "var(--control-width-md)");
  assert.equal(ruleWith(".hwp-small-color .dialog-swatch").length, 0, "legacy 62px .hwp-small-color width rule is removed");
  assert.equal(INDEX.includes("hwp-small-color"), false, "legacy .hwp-small-color class is removed from the gradient swatch hosts");
});

test("HWP picture section uses sm/md width tokens and the 8px label gap token without per-screen padding", () => {
  assert.equal(declarations(".hwp-shade-picture .hwp-shade-row").get("gap"), "var(--label-control-gap)", "picture rows use --label-control-gap (8px)");
  assert.equal(declarations(".hwp-shade-picture .custom-select").get("width"), "var(--control-width-md)", "picture combos use md width token (136px)");
  assert.equal(declarations(".hwp-shade-picture .dialog-input").get("width"), "var(--control-width-sm)", "picture numeric boxes use sm width token (88px)");
  assert.equal(
    declarations(".hwp-shade-picture .hwp-shade-row > .dialog-label + .eo-stepper + .dialog-label").get("margin-inline-start"),
    "var(--space-4)",
    "대비: keeps 16px separation from 밝기 box",
  );
});

test("PD-1074 one-box stepper block covers gradient and picture sections with no legacy stepper remnants or combo caret overrides", () => {
  const block = oneBoxBlock();
  assert.match(block, /PD-1074/);
  for (const legacy of ["--stepper-gap", "--stepper-radius", "--stepper-divider", "--stepper-fill-bg", "--stepper-glyph-offset"]) {
    assert.equal(block.includes(legacy), false, `PD-1074 block has no legacy stepper token ${legacy}`);
  }
  const blockRules = styleRules(block);
  assert.ok(blockRules.length >= 8, "PD-1074 block defines the one-box stepper rules");
  for (const rule of blockRules) {
    const parts = rule.selector.split(",").map((p) => p.trim()).filter(Boolean);
    assert.ok(parts.every((part) => TARGET.test(part)), `PD-1074 selector stays scoped to HWP gradient/picture sections: ${rule.selector}`);
    assert.equal(/\.custom-select-arrow/.test(rule.selector), false, `PD-1074 block does not redraw combo carets: ${rule.selector}`);
  }

  for (const section of [".hwp-shade-gradient", ".hwp-shade-picture"]) {
    const prefix = `#doc-cell-border-dialog ${section}`;
    const wrapper = declarations(`${prefix} .eo-stepper.eo-stepper`);
    assert.equal(wrapper.get("grid-template-columns"), "auto auto minmax(0, 1fr) var(--stepper-width)");
    assert.equal(wrapper.get("width"), "var(--control-width-sm)");
    assert.equal(wrapper.get("height"), "var(--control-height-sm)");
    assert.equal(wrapper.get("padding"), "0 0 0 calc(var(--control-inset-sm) - var(--control-border-width))");
    assert.equal(wrapper.get("border"), "var(--control-border-width) solid var(--color-border-input)");
    assert.equal(wrapper.get("border-radius"), "var(--control-radius)");
    assert.equal(wrapper.get("background"), "var(--color-surface)");
    assert.equal(wrapper.get("text-align"), "left");

    const input = declarations(`${prefix} .eo-stepper > input.eo-stepper-input.eo-stepper-input`);
    assert.equal(input.get("text-align"), "left");
    assert.equal(input.get("font-variant-numeric"), "tabular-nums");
    assert.equal(input.get("border"), "0");
    assert.equal(input.get("padding"), "0");
    assert.equal(input.get("background"), "transparent");
    assert.equal(input.get("inline-size"), "auto !important");
    assert.equal(input.get("min-inline-size"), "1ch !important");
    assert.equal(input.get("field-sizing"), "content");

    const unitless = declarations(`${prefix} .eo-stepper:not(.has-unit) > input.eo-stepper-input.eo-stepper-input`);
    assert.equal(unitless.get("grid-column"), "1 / 4");
    assert.equal(unitless.get("inline-size"), "100% !important");
    assert.equal(unitless.get("width"), "100% !important");

    const buttons = declarations(`${prefix} .eo-stepper > .eo-stepper-buttons`);
    assert.equal(buttons.get("grid-area"), "1 / 4");
    assert.equal(buttons.get("inline-size"), "var(--stepper-width)");
    assert.equal(buttons.get("border"), "0");
    assert.equal(buttons.get("border-radius"), "0");
    assert.equal(buttons.get("background"), "transparent");

    const divider = declarations(`${prefix} .eo-stepper > .eo-stepper-buttons::after`);
    assert.equal(divider.get("content"), "none");

    const glyph = declarations(`${prefix} .eo-stepper-button .eo-chevron`);
    assert.equal(glyph.get("inline-size"), "var(--stepper-glyph-width)");
    assert.equal(glyph.get("block-size"), "var(--stepper-glyph-height)");
    assert.equal(glyph.get("transform"), "none");
  }
});

test("HWP border tab mounts style/width/range combos with single chevron-down, icon sets, color swatch and presets", async () => {
  const h = await createWorkspaceHarness({ search: "?module=HWP&win=w-hwp-border-pd1074" });
  await flushAsyncTurns(10);
  switchModule(h.document, "HWP");
  await flushAsyncTurns(8);
  h.host.__CONSORSOFFICE_DIALOG_LAZY__?.hydrateDialog?.("doc-cell-border-dialog", h.document);
  await flushAsyncTurns(4);
  const dlg = h.document.getElementById("doc-cell-border-dialog");
  const pane = dlg.querySelector(".hwp-border-pane");
  assert.ok(pane, ".hwp-border-pane exists");
  assert.equal(pane.querySelectorAll(".eo-stepper").length, 0, "border tab has no legacy stepper remnants");

  for (const [id, expectedCount, expectedIconSet] of [
    ["doc-hwp-border-style", 11, "hwp"],
    ["doc-hwp-border-width", 16, "hwpWidth"],
    ["doc-hwp-border-range", 2, null],
  ]) {
    const select = h.document.getElementById(id);
    assert.ok(select, `${id} exists`);
    assert.equal(select.querySelectorAll("option").length, expectedCount, `${id} option count`);
    assert.equal(select.dataset.iconSet ?? null, expectedIconSet, `${id} icon set`);
    const custom = pane.querySelector(`.custom-select[data-select-id="${id}"]`);
    assert.ok(custom, `${id} mounts shared .custom-select`);
    assert.ok(custom.querySelector(".custom-select-trigger"), `${id} has trigger`);
    assert.equal(custom.querySelectorAll(".custom-select-arrow").length, 1, `${id} has single combo chevron-down arrow`);
    if (expectedIconSet) {
      assert.equal(custom.classList.contains("has-icon"), true, `${id} renders icon mode`);
      assert.ok(custom.querySelector(".custom-select-value svg"), `${id} renders SVG preview`);
    }
  }

  const swatchHost = h.document.getElementById("doc-cell-border-color-host-hwp");
  assert.ok(swatchHost?.querySelector(".dialog-swatch"), "border color swatch button exists");
  assert.ok(swatchHost?.querySelector(".dialog-swatch-chip"), "border color swatch chip exists");
  assert.equal(swatchHost?.querySelectorAll(".eo-chevron").length, 1, "border color swatch has single chevron");
  assert.equal(pane.querySelectorAll("[data-hwp-border-preset]").length, 3, "border tab has 3 presets");
  assert.equal(pane.querySelectorAll("[data-hwp-border-pos]").length, 8, "border tab has 8 edge toggles");
  assert.ok(h.document.getElementById("doc-hwp-border-immediate"), "immediate apply checkbox exists");
  assert.equal(pane.querySelectorAll('input[name="doc-hwp-border-range-kind"]').length, 2, "range kind radios exist");
});

test("HWP gradient fields mount steppers with default values and step interactively", async () => {
  const h = await createWorkspaceHarness({ search: "?module=HWP&win=w-hwp-grad-pd1074" });
  await flushAsyncTurns(10);
  switchModule(h.document, "HWP");
  await flushAsyncTurns(8);
  h.host.__CONSORSOFFICE_DIALOG_LAZY__?.hydrateDialog?.("doc-cell-border-dialog", h.document);
  await flushAsyncTurns(4);
  const dlg = h.document.getElementById("doc-cell-border-dialog");
  h.userClick(h.document.getElementById("doc-cb-tab-bg"));

  const expected = [
    ["doc-hwp-grad-center-x", "50", "51"],
    ["doc-hwp-grad-center-y", "50", "51"],
    ["doc-hwp-grad-tilt", "0", "1"],
    ["doc-hwp-grad-blur-level", "0", "1"],
    ["doc-hwp-grad-blur-center", "0", "1"],
  ];
  for (const [id, initial, stepped] of expected) {
    const input = h.document.getElementById(id);
    assert.ok(input, `${id} exists`);
    assert.equal(input.value, initial, `${id} default value`);
    const frame = input.closest(".eo-stepper");
    assert.ok(frame, `${id} is wrapped in .eo-stepper`);
    const btns = frame.querySelectorAll(".eo-stepper-button");
    assert.equal(btns.length, 2, `${id} has up and down stepper buttons`);
    h.userClick(btns[0]);
    assert.equal(input.value, stepped, `${id} steps up cleanly`);
    h.userClick(btns[1]);
    assert.equal(input.value, initial, `${id} steps back down cleanly`);
  }

  for (const hostId of ["doc-hwp-grad-start-host", "doc-hwp-grad-end-host"]) {
    const hostEl = h.document.getElementById(hostId);
    assert.ok(hostEl?.querySelector(".dialog-swatch"), `${hostId} has swatch button`);
    assert.ok(hostEl?.querySelector(".sb-hl-palette"), `${hostId} has color palette`);
    assert.equal(hostEl?.querySelectorAll("input[type=color]").length, 1, `${hostId} keeps the hidden native color input`);
    assert.equal(hostEl?.querySelector('input[type=color]').getAttribute("aria-hidden"), "true", `${hostId} native input stays hidden`);
  }
  assert.equal(dlg.querySelectorAll(".hwp-gradient-presets [data-grad-preset]").length, 4);
});

test("HWP picture section mounts bright/contrast steppers and fill-type/effect combos interactively", async () => {
  const h = await createWorkspaceHarness({ search: "?module=HWP&win=w-hwp-pic-pd1074" });
  await flushAsyncTurns(10);
  switchModule(h.document, "HWP");
  await flushAsyncTurns(8);
  h.host.__CONSORSOFFICE_DIALOG_LAZY__?.hydrateDialog?.("doc-cell-border-dialog", h.document);
  await flushAsyncTurns(4);
  const dlg = h.document.getElementById("doc-cell-border-dialog");
  h.userClick(h.document.getElementById("doc-cb-tab-bg"));

  for (const id of ["doc-hwp-pic-bright", "doc-hwp-pic-contrast"]) {
    const input = h.document.getElementById(id);
    assert.ok(input, `${id} exists`);
    assert.equal(input.value, "0", `${id} default value`);
    const frame = input.closest(".eo-stepper");
    assert.ok(frame, `${id} is wrapped in .eo-stepper`);
    const btns = frame.querySelectorAll(".eo-stepper-button");
    assert.equal(btns.length, 2, `${id} has up and down stepper buttons`);
    h.userClick(btns[0]);
    assert.equal(input.value, "1", `${id} steps up cleanly`);
    h.userClick(btns[1]);
    assert.equal(input.value, "0", `${id} steps back down cleanly`);
    h.userClick(btns[1]);
    assert.equal(input.value, "-1", `${id} steps into negative values cleanly`);
    h.userClick(btns[0]);
    assert.equal(input.value, "0", `${id} restores 0 cleanly`);
  }

  for (const [id, expectedCount] of [["doc-hwp-pic-type", 3], ["doc-hwp-pic-effect", 4]]) {
    const select = h.document.getElementById(id);
    assert.ok(select, `${id} exists`);
    assert.equal(select.querySelectorAll("option").length, expectedCount, `${id} option count`);
    const custom = dlg.querySelector(`.custom-select[data-select-id="${id}"]`);
    assert.ok(custom, `${id} mounts shared .custom-select`);
    assert.ok(custom.querySelector(".custom-select-trigger"), `${id} has trigger`);
    assert.equal(custom.querySelectorAll(".custom-select-arrow").length, 1, `${id} has single combo chevron arrow`);
  }
  assert.ok(h.document.getElementById("doc-hwp-pic-file"), "picture file button exists");
  assert.ok(h.document.getElementById("doc-hwp-pic-embed"), "picture embed checkbox exists");
  assert.ok(h.document.getElementById("doc-hwp-pic-watermark"), "picture watermark checkbox exists");
});

test("PD-1074 runtime guard accepts 8px pairs and clean layout, and rejects historical gap and clip regressions", () => {
  const okPairs = [
    { label: "label.dialog-label", labelText: "스타일:", control: "div.custom-select.sb-combo", relation: "beside", gap: 8, elementGap: 8 },
    { label: "label.dialog-label", labelText: "두께:", control: "div.custom-select.sb-combo", relation: "beside", gap: 8, elementGap: 8 },
    { label: "span.dialog-label", labelText: "색:", control: "div#doc-cell-border-color-host-hwp.sb-color-host.dialog-color-host", relation: "beside", gap: 8, elementGap: 8 },
    { label: "label.dialog-label", labelText: "적용 범위:", control: "div.custom-select.sb-combo", relation: "beside", gap: 8, elementGap: 8 },
    { label: "label.dialog-label", labelText: "가로 중심:", control: "span.eo-stepper", relation: "beside", gap: 8, elementGap: 8 },
    { label: "label.dialog-label", labelText: "기울임:", control: "span.eo-stepper", relation: "beside", gap: 8, elementGap: 8 },
    { label: "label.dialog-label", labelText: "밝기:", control: "span.eo-stepper", relation: "beside", gap: 8, elementGap: 8 },
    { label: "label.dialog-label", labelText: "대비:", control: "span.eo-stepper", relation: "beside", gap: 8, elementGap: 8 },
  ];
  assert.deepEqual(analyzeLabelGaps("doc-cell-border-dialog", okPairs, { beside: 8, above: 10 }), []);

  const borderRegressions = [
    { ...okPairs[0], gap: 21.3 },
    { ...okPairs[1], gap: 31.7 },
    { ...okPairs[2], gap: 42.1 },
    okPairs[3],
  ];
  assert.equal(
    analyzeLabelGaps("doc-cell-border-dialog", borderRegressions, { beside: 8, above: 10 }).length,
    3,
    "rejects the 3 historical HWP border tab label-gap regressions (21.3px, 31.7px, 42.1px)",
  );
  for (const [index, gap] of [[4, 16.4], [6, 12], [7, 12]]) {
    assert.equal(
      analyzeLabelGaps("doc-cell-border-dialog", [{ ...okPairs[index], gap }], { beside: 8, above: 10 }).length,
      1,
      `rejects the ${gap}px HWP background tab label gap`,
    );
  }

  const okRaw = {
    dialogId: "doc-cell-border-dialog",
    controls: [
      { name: "div.custom-select.sb-combo", row: 0, stacked: false, top: 186, height: 24, fontSize: 12 },
      { name: "div.custom-select.sb-combo", row: 1, stacked: false, top: 186, height: 24, fontSize: 12 },
      { name: "div#doc-cell-border-color-host-hwp.sb-color-host.dialog-color-host", row: 2, stacked: false, top: 216, height: 24, fontSize: 12 },
      { name: "div.custom-select.sb-combo", row: 3, stacked: false, top: 460, height: 24, fontSize: 12 },
    ],
    units: [],
    clipped: [],
    classes: ["custom-select", "dialog-swatch", "dialog-label", "dialog-checkbox"],
    labels: [
      { name: "label.dialog-label", text: "스타일:", lines: 1, overWidth: 0, overHeight: 0, left: 418, top: 191, right: 453, bottom: 205 },
      { name: "label.dialog-label", text: "두께:", lines: 1, overWidth: 0, overHeight: 0, left: 613, top: 191, right: 637, bottom: 205 },
      { name: "span.dialog-label", text: "색:", lines: 1, overWidth: 0, overHeight: 0, left: 439, top: 221, right: 453, bottom: 235 },
      { name: "label.dialog-label", text: "적용 범위:", lines: 1, overWidth: 0, overHeight: 0, left: 405, top: 465, right: 453, bottom: 479 },
    ],
    labelGaps: okPairs.slice(0, 4),
  };
  assert.deepEqual(analyzeDialog(okRaw), [], "clean border tab passes layout and label-gap guard");

  const clippedRaw = {
    ...okRaw,
    clipped: [{ name: "span.custom-select-value", scrollWidth: 125, clientWidth: 99, scrollHeight: 20, clientHeight: 20 }],
  };
  assert.equal(analyzeDialog(clippedRaw).some((v) => v.key.includes(" clip ")), true, "layout guard rejects overflowing icon combo value");
});

test("PD-1074 static design guards accept the HWP dialog rules and reject out-of-scope one-box overrides", () => {
  assert.deepEqual(boxInsetViolations(SHELL, "shell.css", TOKENS), []);
  assert.deepEqual(boxWidthViolations(SHELL, "shell.css", TOKENS), []);
  assert.deepEqual(labelGapViolations(SHELL, TOKENS), []);
  assert.deepEqual(comboCaretViolations(SHELL), []);
  assert.deepEqual(stepperGlyphViolations(SHELL, "shell.css"), []);

  const overrideViolations = (css) => stepperGeometryViolations(css, "shell.css", TOKENS, { requireRules: false })
    .filter((violation) => violation.reason === "screen-specific stepper appearance override");
  assert.deepEqual(overrideViolations(SHELL), [], "current HWP gradient/picture one-box overrides stay inside the allowed screen scope");
  const hwpScoped = SHELL + "\n#doc-cell-border-dialog .hwp-shade-picture .eo-stepper.eo-stepper { background: transparent; }\n";
  assert.deepEqual(overrideViolations(hwpScoped), [], "HWP picture one-box overrides are allowed inside the PD-1074 scope");
  const outOfScope = SHELL + "\n#doc-font-dialog .eo-stepper.eo-stepper { background: transparent; border: 1px solid red; }\n";
  assert.equal(overrideViolations(outOfScope).length, 2, "the one-box stepper override is rejected outside the PD-946/PD-1074 screens");
});

test("PD-1074 policy entry, weights and vacant numbers are registered consistently", () => {
  assert.match(POLICY, /^## PD-1074: .*HWP/m);
  assert.match(POLICY, /- \*\*Decision \(`PD-1074`\)\*\*/);
  assert.match(POLICY, /scripts\/test-webui-hwp-cell-pd1074\.mjs/);
  assert.ok(
    Number.isFinite(WEIGHTS["test-webui-hwp-cell-pd1074.mjs"])
      && WEIGHTS["test-webui-hwp-cell-pd1074.mjs"] >= 1,
    "PD-1074 test weight is registered",
  );
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1074), false, "PD-1074 is used, not vacant");
  for (const n of [1062, 1063, 1072]) {
    assert.ok(KNOWN_VACANT_PD_NUMBERS.has(n), `PD-${n} remains reserved vacant`);
  }
  for (const n of [1070, 1071]) {
    assert.equal(KNOWN_VACANT_PD_NUMBERS.has(n), false, `PD-${n} is used, not vacant`);
  }
});
