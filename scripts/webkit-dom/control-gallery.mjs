import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { REPO } from "./support.mjs";
import { analyzeUnitSteppers, collectUnitSteppers } from "./unit-stepper.mjs";
import { analyzeBoxInsets, collectBoxInsets } from "./box-inset.mjs";
import { analyzeBoxWidths, collectBoxWidths } from "./box-width.mjs";
import { analyzeBoxTruncations, collectBoxTruncations } from "./box-truncation.mjs";
import { readTokenMap, tokenPx } from "../design-tokens.mjs";
import {
  CONTROL_GALLERY_ID, CONTROL_GALLERY_HTML, caretGapViolations, layoutControlGallery, menuArrowGeometryViolations,
} from "../test-support/control-gallery.mjs";

// The control gallery screenshot regression (docs/design-system.md "가드 방식", PD-1096): one page with the combo,
// stepper, unit, colour, ribbon caret and menu controls, compared against OS-specific light and dark baseline PNGs in
// fixtures/design-controls/ (macOS: control-gallery-{light,dark}.png; Linux CI: control-gallery-{light,dark}-linux.png).
// The baseline is refreshed only on an intended control change with EO_UPDATE_CONTROL_GALLERY=1 on that target platform.

export const GALLERY_BASELINE_DIR = path.join(REPO, "fixtures/design-controls");
export const GALLERY_BASELINES = Object.freeze({
  light: "control-gallery-light.png",
  dark: "control-gallery-dark.png",
});
export const GALLERY_PLATFORM_BASELINES = Object.freeze({
  darwin: GALLERY_BASELINES,
  linux: Object.freeze({
    light: "control-gallery-light-linux.png",
    dark: "control-gallery-dark-linux.png",
  }),
});
export const MAX_CHANNEL_DELTA = 3;
export const MAX_MISMATCH_RATIO = 0.0005;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const paeth = (a, b, c) => {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

/** Decodes a non-interlaced 8-bit RGB/RGBA PNG (the screenshot output) into `{ width, height, channels, data }`. */
export function decodePng(buffer) {
  assert.ok(buffer.length >= 8 && buffer.subarray(0, 8).equals(PNG_SIGNATURE), "not a PNG file");
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  const idat = [];
  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      const bitDepth = data[8];
      colorType = data[9];
      const interlace = data[12];
      assert.equal(bitDepth, 8, "only 8-bit PNG screenshots are supported");
      assert.ok(colorType === 2 || colorType === 6, "only RGB/RGBA PNG screenshots are supported");
      assert.equal(interlace, 0, "interlaced PNG screenshots are not supported");
    } else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
  }
  assert.ok(width > 0 && height > 0, "PNG has no IHDR");
  const channels = colorType === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  assert.equal(raw.length, (stride + 1) * height, "PNG pixel data size does not match its header");
  const data = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = data.subarray(y * stride, (y + 1) * stride);
    const prev = y > 0 ? data.subarray((y - 1) * stride, y * stride) : null;
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? out[x - channels] : 0;
      const up = prev ? prev[x] : 0;
      const upLeft = prev && x >= channels ? prev[x - channels] : 0;
      const predictor = filter === 0 ? 0 : filter === 1 ? left : filter === 2 ? up : filter === 3 ? Math.floor((left + up) / 2) : paeth(left, up, upLeft);
      assert.ok(filter >= 0 && filter <= 4, `unsupported PNG filter ${filter}`);
      out[x] = (row[x] + predictor) & 0xff;
    }
  }
  return { width, height, channels, data };
}

/** Compares two decoded screenshots, allowing a tiny antialiasing delta and reporting the mismatch ratio. */
export function comparePng(actualBuffer, baselineBuffer, options = {}) {
  const maxChannelDelta = options.maxChannelDelta ?? MAX_CHANNEL_DELTA;
  const maxMismatchRatio = options.maxMismatchRatio ?? MAX_MISMATCH_RATIO;
  const actual = decodePng(actualBuffer);
  const baseline = decodePng(baselineBuffer);
  if (actual.width !== baseline.width || actual.height !== baseline.height || actual.channels !== baseline.channels) {
    return {
      ok: false,
      actual: { width: actual.width, height: actual.height, channels: actual.channels },
      baseline: { width: baseline.width, height: baseline.height, channels: baseline.channels },
      mismatched: actual.width * actual.height,
      total: actual.width * actual.height,
      ratio: 1,
      message: `dimensions differ: screenshot ${actual.width}x${actual.height} (${actual.channels}ch) vs baseline ${baseline.width}x${baseline.height} (${baseline.channels}ch)`,
    };
  }
  const total = actual.width * actual.height;
  let mismatched = 0;
  for (let i = 0; i < total; i += 1) {
    let different = false;
    for (let c = 0; c < actual.channels; c += 1) {
      if (Math.abs(actual.data[i * actual.channels + c] - baseline.data[i * baseline.channels + c]) > maxChannelDelta) {
        different = true;
        break;
      }
    }
    if (different) mismatched += 1;
  }
  const ratio = total === 0 ? 0 : mismatched / total;
  const ok = ratio <= maxMismatchRatio;
  return {
    ok,
    actual: { width: actual.width, height: actual.height, channels: actual.channels },
    baseline: { width: baseline.width, height: baseline.height, channels: baseline.channels },
    mismatched,
    total,
    ratio,
    message: ok
      ? `${mismatched}/${total} pixels differ (${(ratio * 100).toFixed(3)}%, channel delta <= ${maxChannelDelta})`
      : `${mismatched}/${total} pixels differ (${(ratio * 100).toFixed(3)}%, limit ${(maxMismatchRatio * 100).toFixed(3)}%, channel delta > ${maxChannelDelta})`,
  };
}

/** Resolves the OS-specific baseline PNG filename for `theme` and `platform`, failing closed on unsupported values. */
export function galleryBaselineFile(theme, platform = process.platform) {
  const table = Object.hasOwn(GALLERY_PLATFORM_BASELINES, platform) ? GALLERY_PLATFORM_BASELINES[platform] : null;
  if (!table) {
    throw new Error(
      `unsupported control gallery baseline platform ${JSON.stringify(platform)} (supported: ${Object.keys(GALLERY_PLATFORM_BASELINES).join(", ")})`,
    );
  }
  const file = Object.hasOwn(table, theme) ? table[theme] : null;
  if (!file) {
    throw new Error(
      `unknown control gallery theme ${JSON.stringify(theme)} (supported: ${Object.keys(table).join(", ")})`,
    );
  }
  return file;
}

export const galleryBaselinePath = (theme, platform = process.platform) =>
  path.join(GALLERY_BASELINE_DIR, galleryBaselineFile(theme, platform));

async function setTheme(page, theme) {
  await page.evaluate((mode) => {
    const controller = window.__CONSORSOFFICE_THEME__;
    if (controller?.setMode) controller.setMode(mode);
    else {
      document.documentElement.dataset.themeMode = mode;
      document.documentElement.dataset.themeEffective = mode;
    }
  }, theme);
  await page.waitForFunction((mode) => document.documentElement.dataset.themeEffective === mode, theme);
}

async function buildGallery(page) {
  await page.evaluate((html) => {
    const old = document.getElementById("eo-control-gallery");
    if (old) old.remove();
    const holder = document.createElement("div");
    holder.innerHTML = html;
    document.body.appendChild(holder.firstElementChild);
    window.__CONSORSOFFICE_CUSTOM_SELECT__?.enhanceCustomSelects?.(document);
    window.__CONSORSOFFICE_NUMBER_STEPPER__?.enhanceNumberFields?.(document);
    window.__CONSORSOFFICE_COLOR_PICKER__?.enhanceDialogColorPickers?.(document);
    window.__CONSORSOFFICE_ICONS__?.applyIcons?.(document);
  }, CONTROL_GALLERY_HTML);
  await page.evaluate(layoutControlGallery, CONTROL_GALLERY_ID);
  await page.waitForSelector(`#${CONTROL_GALLERY_ID}`);
  await page.waitForSelector(`#${CONTROL_GALLERY_ID} .custom-select.open`);
  await page.evaluate(async () => {
    await document.fonts?.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

async function assertGalleryControls(page) {
  const state = await page.evaluate(() => {
    const root = document.getElementById("eo-control-gallery");
    const combos = [...root.querySelectorAll(".custom-select-trigger")].map((trigger) => ({
      haspopup: trigger.getAttribute("aria-haspopup"),
      expanded: trigger.getAttribute("aria-expanded"),
      label: trigger.getAttribute("aria-label") || "",
      disabled: trigger.disabled,
    }));
    const colors = [...root.querySelectorAll("[data-color-toggle]")].map((toggle) => ({
      haspopup: toggle.getAttribute("aria-haspopup"),
      expanded: toggle.getAttribute("aria-expanded"),
      label: toggle.getAttribute("aria-label") || "",
      controls: toggle.getAttribute("aria-controls") || "",
    }));
    const steppers = [...root.querySelectorAll('input[type="number"]')].map((input) => ({
      inBox: input.parentElement.classList.contains("eo-stepper"),
      label: input.getAttribute("aria-label") || "",
      buttons: [...input.parentElement.querySelectorAll(".eo-stepper-button")].map((button) => button.getAttribute("aria-label") || ""),
    }));
    const stepperGlyphs = [...root.querySelectorAll(".eo-stepper-button")].map((button) => {
      const glyph = button.querySelector(".eo-chevron");
      const style = getComputedStyle(glyph);
      const rawMask = style.webkitMaskImage || style.maskImage;
      return {
        id: button.getAttribute("aria-label") || "",
        up: glyph.classList.contains("eo-chevron-up"),
        width: style.width,
        height: style.height,
        mask: rawMask.startsWith("url(") ? decodeURIComponent(rawMask) : rawMask,
      };
    });
    const comboMasks = [...root.querySelectorAll(".custom-select-arrow")].map((arrow) => {
      const style = getComputedStyle(arrow, "::before");
      const rawMask = style.webkitMaskImage || style.maskImage;
      return { width: style.width, height: style.height, mask: rawMask.startsWith("url(") ? decodeURIComponent(rawMask) : rawMask };
    });
    const menuTrigger = root.querySelector("#gallery-menu-trigger");
    const menu = root.querySelector("#gallery-menu");
    const tokenHeight = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--control-height-sm"));
    const rounded = (value) => Math.round(value * 10) / 10;
    const comboHeights = [...root.querySelectorAll(".custom-select")].map((box) => ({
      root: rounded(box.getBoundingClientRect().height),
      trigger: rounded(box.querySelector(".custom-select-trigger").getBoundingClientRect().height),
    }));
    const unitBoxes = [...root.querySelectorAll(".eo-stepper")].map((box) => {
      const frame = box.getBoundingClientRect();
      const input = box.querySelector(':scope > input[type="number"]').getBoundingClientRect();
      const unit = box.querySelector(":scope > .dialog-unit")?.getBoundingClientRect() ?? null;
      const buttonsEl = box.querySelector(":scope > .eo-stepper-buttons");
      const buttons = buttonsEl.getBoundingClientRect();
      const bs = getComputedStyle(buttonsEl);
      const after = getComputedStyle(buttonsEl, "::after");
      const boxStyle = getComputedStyle(box);
      return {
        height: rounded(frame.height),
        unitInside: Boolean(unit) && unit.left >= frame.left - 0.5 && unit.right <= frame.right + 0.5 && unit.top >= frame.top - 0.5 && unit.bottom <= frame.bottom + 0.5,
        unitAfterValue: Boolean(unit) && unit.left >= input.right - 1 && unit.left - input.right <= 2,
        valueLeft: rounded(input.left - frame.left),
        buttonsInside: buttons.left >= frame.left - 0.5 && buttons.right <= frame.right + 0.5 && buttons.top >= frame.top - 0.5 && buttons.bottom <= frame.bottom + 0.5,
        buttonsRightInset: rounded(frame.right - buttons.right),
        gap: rounded(buttons.left - Math.max(input.right, unit ? unit.right : input.right)),
        width: rounded(buttons.width),
        radius: bs.borderRadius,
        background: bs.backgroundColor,
        border: bs.borderTopWidth,
        dividerHeight: after.height,
        dividerContent: after.content,
        dividerColor: after.backgroundColor,
        frameBorder: boxStyle.borderTopWidth,
        inputAlign: getComputedStyle(box.querySelector(':scope > input[type="number"]')).textAlign,
      };
    });
    const outsideUnits = [...root.querySelectorAll(".dialog-unit")].filter((unit) => {
      if (unit.parentElement?.classList.contains("eo-stepper")) return false;
      return !unit.closest(".sb-size-group");
    }).length;
    const submenus = [...menu.querySelectorAll(".md-sub")].map((sub) => ({
      label: sub.querySelector(":scope > .md-label")?.textContent || "",
      hasArrow: Boolean(sub.querySelector(":scope > .md-arrow")),
      hasIcon: Boolean(sub.querySelector(":scope > .md-arrow .eo-icon")),
      panel: [...sub.querySelectorAll(":scope > .md-sub-panel [role='menuitemradio']")].map((item) => ({
        label: item.querySelector(".md-label")?.textContent || "",
        checked: item.getAttribute("aria-checked"),
      })),
    }));
    return { combos, colors, steppers, stepperGlyphs, comboMasks, comboHeights, unitBoxes, outsideUnits, tokenHeight, submenus, menu: {
      haspopup: menuTrigger.getAttribute("aria-haspopup"),
      expanded: menuTrigger.getAttribute("aria-expanded"),
      label: menuTrigger.getAttribute("aria-label") || "",
      role: menu.getAttribute("role"),
      items: [...menu.querySelectorAll('[role="menuitem"], [role="menuitemradio"]')].length,
      submenus,
    } };
  });
  assert.equal(state.combos.length, 3);
  for (const combo of state.combos) {
    assert.equal(combo.haspopup, "listbox");
    assert.ok(combo.expanded === "true" || combo.expanded === "false");
    assert.ok(combo.label.length > 0);
  }
  assert.deepEqual(state.combos.map((combo) => combo.disabled), [false, true, false]);
  assert.equal(state.colors.length, 2);
  for (const color of state.colors) {
    assert.ok(color.haspopup);
    assert.equal(color.expanded, "false");
    assert.ok(color.label.length > 0);
    assert.ok(color.controls.length > 0);
  }
  assert.equal(state.steppers.length, 2);
  for (const stepper of state.steppers) {
    assert.equal(stepper.inBox, true);
    assert.ok(stepper.label.length > 0);
    assert.equal(stepper.buttons.length, 2);
    assert.ok(stepper.buttons.every((label) => label.length > 0));
  }
  assert.equal(state.stepperGlyphs.length, 4, "two steppers expose an up and a down glyph button");
  assert.deepEqual(state.stepperGlyphs.map((glyph) => glyph.up), [true, false, true, false], "stepper buttons keep up then down order");
  for (const glyph of state.stepperGlyphs) {
    const expectedPath = glyph.up ? "M1.08 6.17L6 0.83L10.92 6.17" : "M1.08 0.83L6 6.17L10.92 0.83";
    assert.equal(glyph.width, "6px", `${glyph.id}: stepper chevron glyph box width`);
    assert.equal(glyph.height, "3.5px", `${glyph.id}: stepper chevron glyph box height`);
    assert.ok(glyph.mask.includes(expectedPath), `${glyph.id}: stepper glyph is the reference chevron`);
    assert.ok(glyph.mask.includes("viewBox='0 0 12 7'") && glyph.mask.includes("fill='none'") && glyph.mask.includes("stroke='black'") && glyph.mask.includes("stroke-width='1.66'"), `${glyph.id}: stepper chevron mask geometry`);
    assert.equal(glyph.mask.includes("M5.5 9L12 15.5L18.5 9") || glyph.mask.includes("M5.5 15L12 8.5L18.5 15"), false, `${glyph.id}: stepper glyph is not the shared combo chevron`);
  }
  assert.equal(state.comboMasks.length, 3, "gallery exposes the three combo carets");
  for (const combo of state.comboMasks) {
    assert.equal(combo.width, "12px", "combo caret keeps the 12px chevron-down box");
    assert.equal(combo.height, "12px", "combo caret keeps the 12px chevron-down box");
    assert.ok(combo.mask.includes("M5.5 9L12 15.5L18.5 9"), "combo caret is the single linear chevron-down");
    assert.ok(combo.mask.includes("fill='none'") && combo.mask.includes("stroke='black'"), "combo caret stays an unfilled outline chevron");
    assert.equal(combo.mask.includes("M1.08 6.17L6 0.83L10.92 6.17") || combo.mask.includes("M1.08 0.83L6 6.17L10.92 0.83"), false, "combo caret never uses the stepper chevron glyph");
    assert.equal([...combo.mask.matchAll(/<path\b/g)].length, 1, "combo caret has one path, never a stacked chevron pair");
  }
  assert.equal(state.menu.haspopup, "menu");
  assert.equal(state.menu.expanded, "true");
  assert.equal(state.menu.label, "보기 메뉴");
  assert.equal(state.menu.role, "menu");
  assert.equal(state.menu.items, 7);
  assert.deepEqual(state.menu.submenus, [{
    label: "테마",
    hasArrow: true,
    hasIcon: true,
    panel: [
      { label: "시스템 설정", checked: "false" },
      { label: "밝게", checked: "true" },
      { label: "어둡게", checked: "false" },
    ],
  }]);
  assert.equal(state.tokenHeight, 24, "gallery reads the shared control height token");
  assert.equal(state.comboHeights.length, 3);
  for (const combo of state.comboHeights) {
    assert.equal(combo.root, state.tokenHeight, "every combo root uses the control height token");
    assert.equal(combo.trigger, state.tokenHeight, "every combo trigger, including the open 보통 combo, uses the control height token");
  }
  assert.equal(state.outsideUnits, 0, "no unit label renders outside a control box");
  assert.equal(state.unitBoxes.length, 2);
  const measuredUnitBoxes = await page.evaluate(collectUnitSteppers, ["#eo-control-gallery"]);
  assert.equal(measuredUnitBoxes.length, 2, "the gallery exposes both unit/stepper fields to the runtime guard");
  assert.deepEqual(analyzeUnitSteppers("gallery", measuredUnitBoxes), [], "gallery unit/stepper form violations");
  const galleryTokens = readTokenMap(fs.readFileSync(path.join(REPO, "crates/consorsoffice-app/ui/tokens.css"), "utf8"));
  const insetTokens = {
    sm: tokenPx(galleryTokens, "--control-inset-sm"),
    md: tokenPx(galleryTokens, "--control-inset-md"),
    lg: tokenPx(galleryTokens, "--control-inset-lg"),
  };
  const measuredBoxControls = await page.evaluate(collectBoxInsets, ["#eo-control-gallery"]);
  assert.ok(measuredBoxControls.length >= 5, "the gallery exposes its combo and stepper box controls to the inset guard");
  assert.deepEqual(analyzeBoxInsets("gallery", measuredBoxControls, insetTokens), [], "gallery box-control inset violations");
  const widthTokens = {
    sm: tokenPx(galleryTokens, "--control-width-sm"),
    md: tokenPx(galleryTokens, "--control-width-md"),
    lg: tokenPx(galleryTokens, "--control-width-lg"),
    xl: tokenPx(galleryTokens, "--control-width-xl"),
    full: String(galleryTokens.get("--control-width-full") ?? "100%"),
  };
  const measuredBoxWidths = await page.evaluate(collectBoxWidths, ["#eo-control-gallery"]);
  assert.ok(measuredBoxWidths.length >= 5, "the gallery exposes its box controls to the width guard");
  assert.deepEqual(analyzeBoxWidths("gallery", measuredBoxWidths, widthTokens), [], "gallery box-control width violations");
  const measuredBoxTruncations = await page.evaluate(collectBoxTruncations, ["#eo-control-gallery", { probeExpanded: true }]);
  assert.ok(measuredBoxTruncations.length >= 5, "the gallery exposes its box controls to the truncation guard");
  assert.deepEqual(analyzeBoxTruncations("gallery", measuredBoxTruncations), [], "gallery box-control truncation violations");
  for (const box of state.unitBoxes) {
    assert.equal(box.height, state.tokenHeight, "every stepper uses the control height token");
    assert.equal(box.frameBorder, "1px", "one bordered field box holds the value and unit");
    assert.equal(box.inputAlign, "left", "the value aligns left with its unit");
    assert.equal(box.unitInside, true, "the unit sits inside the field box");
    assert.equal(box.unitAfterValue, true, "the unit sits immediately after the value");
    assert.equal(box.valueLeft, 10, `the value starts at the size-token inset of the box (${box.valueLeft}px)`);
    assert.equal(box.buttonsInside, true, "the chevron buttons sit inside the field box");
    assert.ok(box.buttonsRightInset <= 2, `the chevron buttons sit inside the box's right end (${box.buttonsRightInset}px)`);
    assert.equal(box.gap > 0, true, "the value+unit are clear of the chevron column");
    assert.equal(box.width, 16, "the chevron column is 16px wide");
    assert.equal(box.radius, "0px", "the chevron column has no separate box radius");
    assert.equal(box.border, "0px", "the chevron column has no border");
    assert.equal(box.background, "rgba(0, 0, 0, 0)", "the chevron column has no separate fill");
    assert.equal(box.dividerContent, "none", "there is no stepper divider pseudo-element");
  }
}

async function assertGalleryGeometry(page) {
  const metrics = await page.evaluate(() => {
    const root = document.getElementById("eo-control-gallery");
    const round = (n) => Math.round(n * 100) / 100;
    const rect = (el) => {
      const r = el.getBoundingClientRect();
      return { left: round(r.left), right: round(r.right), top: round(r.top), bottom: round(r.bottom), width: round(r.width), height: round(r.height), cx: round(r.left + r.width / 2), centerY: round(r.top + r.height / 2) };
    };
    const style = getComputedStyle(document.documentElement);
    const carets = [...root.querySelectorAll(".eo-ribbon-btn, .eo-home-btn")].map((button) => {
      const caretEl = button.querySelector(":scope > .eo-ribbon-btn-caret, :scope > .eo-ribbon-caret");
      const labelEl = button.querySelector(":scope > .eo-ribbon-btn-label, :scope > .eo-home-btn-label");
      const buttonRect = rect(button);
      const labelRect = rect(labelEl);
      const caretRect = rect(caretEl);
      return { id: button.id, button: buttonRect, label: labelRect, caret: caretRect };
    });
    const arrows = [...root.querySelectorAll("#gallery-menu .md-sub")].map((sub) => {
      const arrow = sub.querySelector(":scope > .md-arrow");
      const arrowRect = rect(arrow);
      const subRect = rect(sub);
      return {
        id: sub.querySelector(":scope > .md-label")?.textContent || "submenu",
        paths: [...arrow.querySelectorAll("svg path")].map((path) => path.getAttribute("d")),
        arrow: arrowRect,
        sub: { ...subRect, paddingRight: Number.parseFloat(getComputedStyle(sub).paddingRight) },
      };
    });
    const sections = [...root.querySelectorAll(".eo-control-gallery-section")].map((section) => ({
      name: section.dataset.gallerySection || "section",
      ...rect(section),
    }));
    const menu = root.querySelector("#gallery-menu");
    const menuPanel = root.querySelector("#gallery-menu .md-sub-panel");
    return {
      gapPx: Number.parseFloat(style.getPropertyValue("--ribbon-caret-gap")),
      slotPx: Number.parseFloat(style.getPropertyValue("--chevron-slot")),
      carets,
      arrows,
      frame: rect(root),
      sections,
      menu: menu ? rect(menu) : null,
      menuPanel: menuPanel ? rect(menuPanel) : null,
    };
  });
  const insideFrame = (box) => box.left >= metrics.frame.left - 0.5 && box.right <= metrics.frame.right + 0.5
    && box.top >= metrics.frame.top - 0.5 && box.bottom <= metrics.frame.bottom + 0.5;
  assert.equal(metrics.sections.length, 5, "gallery lays out all five sections");
  for (const section of metrics.sections) {
    assert.ok(insideFrame(section), `gallery section ${section.name} fits inside the 900x540 frame`);
  }
  assert.ok(metrics.menu && insideFrame(metrics.menu), "gallery menu dropdown fits inside the 900x540 frame");
  assert.ok(metrics.menuPanel && insideFrame(metrics.menuPanel), "gallery menu submenu panel fits inside the 900x540 frame");
  assert.ok(metrics.carets.length >= 4, "gallery shows one-line and two-line ribbon split-button carets");
  assert.ok(metrics.carets.some((item) => item.id === "gallery-caret-btn-3"), "gallery shows a two-line ribbon big button");
  assert.ok(metrics.carets.some((item) => item.id === "gallery-caret-btn-4"), "gallery shows a two-line home ribbon big button");
  assert.ok(metrics.arrows.length >= 1, "gallery shows a menu submenu arrow");
  assert.deepEqual(caretGapViolations(metrics.carets, metrics.gapPx), []);
  assert.deepEqual(menuArrowGeometryViolations(metrics.arrows, { slotPx: metrics.slotPx }), []);
}

async function checkSnapshot(page, theme, captureDir) {
  await setTheme(page, theme);
  await page.evaluate(async () => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const actual = await page.locator(`#${CONTROL_GALLERY_ID}`).screenshot({ animations: "disabled" });
  const baselinePath = galleryBaselinePath(theme);
  const capturePath = path.join(captureDir, GALLERY_BASELINES[theme]);
  fs.mkdirSync(path.dirname(capturePath), { recursive: true });
  fs.writeFileSync(capturePath, actual);
  if (process.env.EO_UPDATE_CONTROL_GALLERY === "1") {
    fs.mkdirSync(GALLERY_BASELINE_DIR, { recursive: true });
    fs.writeFileSync(baselinePath, actual);
    return;
  }
  assert.ok(fs.existsSync(baselinePath), `missing control gallery baseline ${path.relative(REPO, baselinePath)}: run with EO_ONLY=gallery EO_UPDATE_CONTROL_GALLERY=1`);
  const result = comparePng(actual, fs.readFileSync(baselinePath));
  if (!result.ok) {
    const failedDir = path.join(captureDir, "gallery-diff");
    fs.mkdirSync(failedDir, { recursive: true });
    fs.writeFileSync(path.join(failedDir, GALLERY_BASELINES[theme]), actual);
    throw new Error(`control gallery ${theme} differs from ${path.relative(REPO, baselinePath)}: ${result.message}; screenshot in ${capturePath}`);
  }
}

export const controlGallerySteps = [
  ["control gallery light: combo, stepper, unit, colour, ribbon caret and menu match the baseline and expose ARIA state", async (page, captureDir) => {
    await buildGallery(page);
    await assertGalleryControls(page);
    await assertGalleryGeometry(page);
    await checkSnapshot(page, "light", captureDir);
  }],
  ["control gallery dark: the same controls match the dark baseline", async (page, captureDir) => {
    await buildGallery(page);
    await checkSnapshot(page, "dark", captureDir);
  }],
];
