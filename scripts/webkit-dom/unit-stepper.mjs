// Unit/stepper form measurement (PD-946): every unit/stepper field is one bordered box with the value and its
// attached unit together at the left and the up/down chevrons inside the right end, with no separate stepper box,
// divider, right-edge unit or overlap/clipping. `collectUnitSteppers` runs in the page and returns plain geometry;
// `analyzeUnitSteppers` judges it in Node with the same rules the static design guard enforces in CSS.

export const UNIT_STEPPER_TOLERANCE_PX = 0.5;

/** Runs in the page: `[rootSelector]` in, one geometry entry per visible unit/stepper field out. */
export function collectUnitSteppers([rootSelector]) {
  const root = !rootSelector || rootSelector === "body" || rootSelector === "document"
    ? document
    : rootSelector === "__visible_hwp_dialog__"
      ? ([...document.querySelectorAll(".modal-overlay .dialog-wrap, .dialog-overlay .dialog-wrap, .find-dialog")].reverse().find((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden" && !el.closest("[hidden]");
        }) || null)
      : (document.getElementById(rootSelector) || document.querySelector(rootSelector));
  if (!root) return [];
  const shown = (el) => {
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && getComputedStyle(el).visibility !== "hidden" && !el.closest("[hidden]") && !el.closest(".visually-hidden");
  };
  const round = (n) => Math.round(n * 100) / 100;
  const boxOf = (el) => {
    const r = el.getBoundingClientRect();
    return { left: round(r.left), right: round(r.right), top: round(r.top), bottom: round(r.bottom), width: round(r.width), height: round(r.height) };
  };
  const unionRect = (rects) => {
    if (!rects.length) return null;
    const left = Math.min(...rects.map((r) => r.left));
    const right = Math.max(...rects.map((r) => r.right));
    const top = Math.min(...rects.map((r) => r.top));
    const bottom = Math.max(...rects.map((r) => r.bottom));
    return { left: round(left), right: round(right), top: round(top), bottom: round(bottom), width: round(right - left), height: round(bottom - top) };
  };
  const parseColor = (value) => {
    const match = /rgba?\(([^)]+)\)/.exec(value || "");
    if (!match) return { alpha: value && value !== "transparent" ? 1 : 0 };
    const parts = match[1].split(",").map((p) => p.trim());
    return { alpha: parts.length > 3 ? Number(parts[3]) : 1 };
  };
  const hasVisibleFrame = (el) => {
    const s = getComputedStyle(el);
    if (Number.parseFloat(s.borderTopWidth) > 0) return true;
    return parseColor(s.backgroundColor).alpha > 0;
  };
  const nameOf = (el) => {
    if (!el) return "?";
    const id = el.id ? `#${el.id}` : "";
    const cls = [...el.classList].slice(0, 2).map((c) => `.${c}`).join("");
    return `${el.tagName.toLowerCase()}${id}${cls}`;
  };
  const textBounds = (el) => {
    const rect = el.getBoundingClientRect();
    let left = rect.left; let top = rect.top; let right = rect.right; let bottom = rect.bottom; let lines = 0; let found = false;
    const tops = new Set();
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const line of range.getClientRects()) {
        if (line.width <= 1 || line.height <= 1) continue;
        tops.add(Math.round(line.top * 2) / 2);
        if (!found) { left = line.left; top = line.top; right = line.right; bottom = line.bottom; found = true; }
        else { left = Math.min(left, line.left); top = Math.min(top, line.top); right = Math.max(right, line.right); bottom = Math.max(bottom, line.bottom); }
      }
    }
    lines = tops.size;
    return { left: round(left), top: round(top), right: round(right), bottom: round(bottom), width: round(right - left), height: round(bottom - top), found, lines };
  };
  const boxes = [...root.querySelectorAll(".eo-stepper, .sb-size-group, .sb-ls-group, .hwp-unit-field, .hwp-nn-field, .hwp-zoom-field, .hwp-rc-count-field")].filter(shown);
  const items = [];
  for (const box of boxes) {
    const kind = box.classList.contains("eo-stepper") ? "eo-stepper"
      : box.classList.contains("sb-size-group") ? "sb-size-group"
      : box.classList.contains("sb-ls-group") ? "sb-ls-group"
      : box.classList.contains("hwp-unit-field") ? "hwp-unit-field"
      : box.classList.contains("hwp-nn-field") ? "hwp-nn-field"
      : box.classList.contains("hwp-zoom-field") ? "hwp-zoom-field"
      : "hwp-rc-count-field";
    const isHwp = kind.startsWith("hwp-");
    const input = kind === "eo-stepper" ? box.querySelector(':scope > input[type="number"], :scope > input')
      : kind === "sb-size-group" ? box.querySelector(":scope > .sb-size-input")
      : kind === "sb-ls-group" ? box.querySelector(":scope > input.sb-ls-select")
      : kind === "hwp-unit-field" ? box.querySelector(".hwp-unit-box input")
      : kind === "hwp-zoom-field" ? box.querySelector(".hwp-zoom-box input")
      : kind === "hwp-rc-count-field" ? box.querySelector(".hwp-rc-count")
      : box.querySelector("input");
    const unitEl = kind === "eo-stepper" ? box.querySelector(":scope > .dialog-unit")
      : kind === "sb-size-group" ? [...box.children].find((el) => el.classList.contains("sb-size-unit") && !el.hidden)
      : kind === "hwp-unit-field" ? box.querySelector(".hwp-unit-box > .dialog-unit")
      : kind === "hwp-zoom-field" ? box.querySelector(".hwp-zoom-unit")
      : null;
    const unit = unitEl && shown(unitEl) ? unitEl : null;
    const buttonsEl = box.querySelector(kind === "eo-stepper" ? ":scope > .eo-stepper-buttons" : isHwp ? ":scope > .hwp-stepper" : ":scope > .sb-stepper-col");
    const valueEl = input && shown(input) ? input : kind === "sb-ls-group" ? box.querySelector(".custom-select-trigger") : null;
    const boxesToUnion = [];
    if (valueEl) boxesToUnion.push(boxOf(valueEl));
    if (unit) boxesToUnion.push(boxOf(unit));
    let fieldBox;
    if (hasVisibleFrame(box)) fieldBox = boxOf(box);
    else if (kind === "sb-ls-group") {
      const trigger = box.querySelector(".custom-select-trigger") || valueEl;
      fieldBox = trigger ? boxOf(trigger) : boxOf(box);
    } else fieldBox = unionRect(boxesToUnion) || boxOf(box);
    const buttons = buttonsEl && shown(buttonsEl) ? boxOf(buttonsEl) : null;
    const buttonNodes = buttonsEl ? [...buttonsEl.querySelectorAll(kind === "eo-stepper" ? ".eo-stepper-button" : isHwp ? ".hwp-step" : ".sb-step-btn")].filter(shown) : [];
    const glyphNodes = buttonsEl ? [...buttonsEl.querySelectorAll(isHwp ? ".hwp-step" : ".eo-chevron")].filter(shown) : [];
    const bs = buttonsEl ? getComputedStyle(buttonsEl) : null;
    const after = buttonsEl ? getComputedStyle(buttonsEl, "::after") : null;
    const bstyle = getComputedStyle(box);
    const valueStyle = valueEl ? getComputedStyle(valueEl) : null;
    const unitBounds = unit ? textBounds(unit) : null;
    const valueRect = valueEl ? boxOf(valueEl) : null;
    const unitRect = unit ? boxOf(unit) : null;
    const inputOverflow = input ? Math.max(0, input.scrollWidth - input.clientWidth) : 0;
    const unitOverflow = unit ? Math.max(0, unit.scrollWidth - unit.clientWidth, unitBounds.found ? unitBounds.right - unitRect.right : 0, unitBounds.found ? unitBounds.left - unitRect.left : 0) : 0;
    const comboArrow = kind === "sb-ls-group" ? box.querySelector(".custom-select-arrow") : null;
    items.push({
      name: nameOf(box),
      kind,
      hasUnit: Boolean(unit),
      fieldBox,
      box: boxOf(box),
      value: valueRect,
      unit: unitRect,
      unitText: unitBounds,
      buttons,
      buttonRects: buttonNodes.map(boxOf),
      glyphRects: glyphNodes.map(boxOf),
      valueName: valueEl ? nameOf(valueEl) : null,
      unitName: unit ? nameOf(unit) : null,
      buttonsName: buttonsEl ? nameOf(buttonsEl) : null,
      textAlign: valueEl && input ? valueStyle.textAlign : valueStyle ? valueStyle.textAlign : null,
      fieldSizing: valueStyle?.fieldSizing || valueStyle?.webkitFieldSizing || null,
      boxBorder: Number.parseFloat(bstyle.borderTopWidth) || 0,
      boxBackgroundAlpha: parseColor(bstyle.backgroundColor).alpha,
      buttonsBackgroundAlpha: bs ? parseColor(bs.backgroundColor).alpha : null,
      buttonsBorder: bs ? Number.parseFloat(bs.borderTopWidth) || 0 : null,
      buttonsRadius: bs ? bs.borderTopLeftRadius : null,
      dividerContent: after ? after.content : null,
      dividerHeight: after ? after.height : null,
      inputOverflow: round(inputOverflow),
      unitOverflow: round(unitOverflow),
      comboArrowInside: comboArrow && shown(comboArrow) ? (() => { const r = boxOf(comboArrow); return r.left >= fieldBox.left - 0.5 && r.right <= fieldBox.right + 0.5; })() : null,
    });
  }
  return items;
}

const inside = (inner, outer, tolerance = UNIT_STEPPER_TOLERANCE_PX) =>
  inner.left >= outer.left - tolerance && inner.right <= outer.right + tolerance
  && inner.top >= outer.top - tolerance && inner.bottom <= outer.bottom + tolerance;
const overlapX = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left);
const overlapY = (a, b) => Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
const fmt = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

/** Violations of one scoped collection: `{ key, message, rule }` for rules a-f of PD-946. */
export function analyzeUnitSteppers(scopeId, items = [], tokens = {}) {
  const out = [];
  const tol = UNIT_STEPPER_TOLERANCE_PX;
  const maxInset = tokens.valueInsetMax ?? 14;
  const rightInset = tokens.chevronRightInsetMax ?? 8;
  const push = (rule, item, message) => out.push({
    rule,
    key: `${scopeId} unit-stepper-${rule} ${item.name}`,
    message: `#${scopeId} unit-stepper-${rule} ${item.name}: ${message}`,
  });
  for (const item of items) {
    const { fieldBox, value, unit, buttons } = item;
    // (a) value + unit together at the left of one box
    if (item.kind !== "sb-ls-group") {
      if (!value) push("value-left", item, "missing visible value field");
      else {
        if (!/^(?:left|start)$/.test(item.textAlign || "")) push("value-left", item, `value text-align is ${item.textAlign || "unset"}, expected left`);
        const inset = value.left - fieldBox.left;
        if (inset > maxInset) push("value-left", item, `value starts ${fmt(inset)}px from the box left (at most ${maxInset}px)`);
        if (unit) {
          const gap = unit.left - value.right;
          if (unit.left < value.right - tol) push("unit-attached", item, `unit overlaps the value by ${fmt(-gap)}px`);
          else if (gap > 2 + tol) push("unit-attached", item, `unit sits ${fmt(gap)}px after the value (at most 2px)`);
        }
      }
    }
    // (b) chevrons inside the field box at its right end
    if (!buttons) {
      push("chevrons-inside-right", item, "missing stepper button column");
    } else {
      if (!inside(buttons, fieldBox)) push("chevrons-inside-right", item, `button column [${fmt(buttons.left)}..${fmt(buttons.right)}] is outside the field box [${fmt(fieldBox.left)}..${fmt(fieldBox.right)}]`);
      else {
        const gap = fieldBox.right - buttons.right;
        if (gap > rightInset + tol) push("chevrons-inside-right", item, `button column ends ${fmt(gap)}px before the box right (at most ${rightInset}px)`);
      }
      for (const glyph of item.glyphRects) {
        if (!inside(glyph, buttons)) push("chevron-glyph-clip", item, `chevron [${fmt(glyph.left)}..${fmt(glyph.right)}] leaves its button [${fmt(buttons.left)}..${fmt(buttons.right)}]`);
        if (!inside(glyph, fieldBox)) push("chevron-glyph-clip", item, "chevron leaves the field box");
      }
      if (item.glyphRects.length >= 2) {
        const cy = (r) => (r.top + r.bottom) / 2;
        if (!(cy(item.glyphRects[0]) < cy(item.glyphRects[item.glyphRects.length - 1]))) push("chevron-order", item, "up chevron must sit above down chevron");
      }
    }
    // (c) unit never touches the right border
    if (unit) {
      if (fieldBox.right - unit.right < 2) push("unit-right-touch", item, `unit ends ${fmt(fieldBox.right - unit.right)}px from the box right border (at least 2px)`);
      if (!inside(unit, fieldBox)) push("unit-overflow", item, "unit leaves the field box");
      if (buttons && overlapX(unit, buttons) > tol && overlapY(unit, buttons) > tol) push("unit-buttons-overlap", item, "unit overlaps the chevron column");
    }
    // (d) old separate stepper box / divider remnants
    if (item.boxBorder <= 0) push("box-border", item, "the field box has no visible shared border");
    if (buttons) {
      if (item.buttonsBackgroundAlpha !== null && item.buttonsBackgroundAlpha > 0) push("old-stepper-box", item, `chevron column has a filled background (alpha ${item.buttonsBackgroundAlpha})`);
      if (item.buttonsBorder !== null && item.buttonsBorder > 0) push("old-stepper-box", item, `chevron column has a ${fmt(item.buttonsBorder)}px border`);
      if (item.buttonsRadius && !/^0(?:px)?$/.test(String(item.buttonsRadius).trim())) push("old-stepper-box", item, `chevron column has a border radius (${item.buttonsRadius})`);
      if (item.dividerContent && item.dividerContent !== "none") push("old-stepper-divider", item, `chevron column has a ::after divider (${item.dividerContent}, height ${item.dividerHeight})`);
    }
    // (f) overlap, clipping, wrap and border overflow
    if (value && !inside(value, fieldBox)) push("control-overflow", item, "value field leaves the field box");
    if (item.inputOverflow > 2) push("value-clip", item, `value field content overflows by ${fmt(item.inputOverflow)}px`);
    if (unit) {
      if (item.unitText?.found && item.unitText.lines > 1) push("unit-wrap", item, `unit wraps to ${item.unitText.lines} lines`);
      if (item.unitOverflow > 1) push("unit-clip", item, `unit content overflows by ${fmt(item.unitOverflow)}px`);
      if (value && overlapX(value, unit) > tol && overlapY(value, unit) > tol) push("value-unit-overlap", item, "unit overlaps the value field");
    }
    if (buttons && !inside(buttons, fieldBox)) push("control-overflow", item, "chevron column leaves the field box");
    if (item.glyphRects.some((g) => !inside(g, fieldBox))) push("control-overflow", item, "chevron leaves the field box");
  }
  return out;
}
