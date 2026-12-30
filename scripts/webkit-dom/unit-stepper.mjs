// Unit/stepper form measurement (PD-946, PD-1162): every unit/stepper field is one bordered box with the value and its
// attached unit together at the left and the up/down chevrons inside the right end, with no separate stepper box,
// divider, right-edge unit or overlap/clipping. `collectUnitSteppers` runs in the page and returns plain geometry;
// `analyzeUnitSteppers` judges it in Node with the same rules the static design guard enforces in CSS.
// `collectUnitBoundaries`/`analyzeUnitBoundaries` additionally keep each unit label's glyph bounds inside its nearest
// group/dialog border and any non-scrollable overflow clip chain.

export const UNIT_STEPPER_TOLERANCE_PX = 0.5;
export const UNIT_BOUNDARY_TOLERANCE_PX = 0.5;
export const UNIT_BOUNDARY_MIN_CLEARANCE_PX = 1;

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

/** Runs in the page: `[rootSelector]` in, one geometry entry per visible unit label and its nearest group/dialog box out. */
export function collectUnitBoundaries([rootSelector]) {
  const UNIT_BOUNDARY_WRAPPER_SELECTOR = ".eo-stepper, .sb-size-group, .sb-ls-group, .hwp-unit-field, .hwp-nn-field, .hwp-zoom-field, .hwp-rc-count-field";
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
  const borderOf = (el) => {
    const s = getComputedStyle(el);
    return {
      top: s.borderTopStyle === "none" || s.borderTopStyle === "hidden" ? 0 : Number.parseFloat(s.borderTopWidth) || 0,
      right: s.borderRightStyle === "none" || s.borderRightStyle === "hidden" ? 0 : Number.parseFloat(s.borderRightWidth) || 0,
      bottom: s.borderBottomStyle === "none" || s.borderBottomStyle === "hidden" ? 0 : Number.parseFloat(s.borderBottomWidth) || 0,
      left: s.borderLeftStyle === "none" || s.borderLeftStyle === "hidden" ? 0 : Number.parseFloat(s.borderLeftWidth) || 0,
    };
  };
  const findBoundary = (unit) => {
    let el = unit.parentElement;
    let fallbackDialog = null;
    while (el && el !== document.documentElement && el !== document.body) {
      const isDialog = el.tagName.toLowerCase() === "dialog" || el.classList.contains("dialog-wrap") || el.classList.contains("find-dialog");
      if (isDialog && !fallbackDialog) fallbackDialog = el;
      if (!el.matches(UNIT_BOUNDARY_WRAPPER_SELECTOR)) {
        const border = borderOf(el);
        const style = getComputedStyle(el);
        const box = boxOf(el);
        if (style.display !== "contents" && box.width > 0 && box.height > 0 && border.top > 0 && border.right > 0 && border.bottom > 0 && border.left > 0) {
          const legend = el.querySelector(":scope > legend, :scope > .dialog-title");
          const title = legend ? (legend.textContent || "").replace(/\s+/g, " ").trim() : "";
          return {
            name: nameOf(el),
            kind: isDialog ? "dialog" : "group",
            title,
            box,
            border,
            inner: {
              left: round(box.left + border.left),
              right: round(box.right - border.right),
              top: round(box.top + border.top),
              bottom: round(box.bottom - border.bottom),
            },
          };
        }
      }
      if (el === root) break;
      el = el.parentElement;
    }
    if (fallbackDialog) {
      const box = boxOf(fallbackDialog);
      const border = borderOf(fallbackDialog);
      const legend = fallbackDialog.querySelector(":scope > .dialog-title");
      const title = legend ? (legend.textContent || "").replace(/\s+/g, " ").trim() : "";
      return {
        name: nameOf(fallbackDialog),
        kind: "dialog",
        title,
        box,
        border,
        inner: {
          left: round(box.left + border.left),
          right: round(box.right - border.right),
          top: round(box.top + border.top),
          bottom: round(box.bottom - border.bottom),
        },
      };
    }
    return null;
  };
  const clipOf = (unit) => {
    let clip = null;
    const names = [];
    let el = unit;
    while (el && el !== document.documentElement && el !== document.body) {
      const s = getComputedStyle(el);
      const ox = s.overflowX;
      const oy = s.overflowY;
      const clipX = ox === "hidden" || ox === "clip";
      const clipY = oy === "hidden" || oy === "clip";
      if (clipX || clipY) {
        const border = borderOf(el);
        const box = boxOf(el);
        const inner = {
          left: clipX ? box.left + border.left : -Infinity,
          right: clipX ? box.right - border.right : Infinity,
          top: clipY ? box.top + border.top : -Infinity,
          bottom: clipY ? box.bottom - border.bottom : Infinity,
        };
        clip = clip
          ? { left: Math.max(clip.left, inner.left), right: Math.min(clip.right, inner.right), top: Math.max(clip.top, inner.top), bottom: Math.min(clip.bottom, inner.bottom) }
          : inner;
        names.push(`${nameOf(el)}[${ox}/${oy}]`);
      }
      if (el === root) break;
      el = el.parentElement;
    }
    if (!clip || !Number.isFinite(clip.left) || !Number.isFinite(clip.top) || !Number.isFinite(clip.right) || !Number.isFinite(clip.bottom)) return null;
    return { name: names.join(" > "), inner: { left: round(clip.left), right: round(clip.right), top: round(clip.top), bottom: round(clip.bottom) } };
  };
  const contextOf = (unit) => {
    const row = unit.closest(".dialog-row, .ps-spacing-cell, .hwp-pb-row, .hwp-col-row");
    const rowLabel = row?.querySelector(".dialog-label, .ps-inline-label, label");
    const rowText = rowLabel ? (rowLabel.textContent || "").replace(/\s+/g, " ").trim() : "";
    const fs = unit.closest("fieldset");
    const legend = fs?.querySelector(":scope > legend");
    const groupText = legend ? (legend.textContent || "").replace(/\s+/g, " ").trim() : "";
    return { row: rowText, group: groupText };
  };
  const items = [];
  for (const unit of root.querySelectorAll(".dialog-unit, .sb-size-unit, .hwp-zoom-unit")) {
    if (!shown(unit)) continue;
    const boundary = findBoundary(unit);
    if (!boundary) continue;
    const clip = clipOf(unit);
    const unitRect = boxOf(unit);
    const text = textBounds(unit);
    const wrapper = unit.closest(UNIT_BOUNDARY_WRAPPER_SELECTOR);
    items.push({
      name: nameOf(unit),
      text: (unit.textContent || "").replace(/\s+/g, " ").trim(),
      context: contextOf(unit),
      unit: unitRect,
      unitText: text.found ? { left: text.left, right: text.right, top: text.top, bottom: text.bottom, width: text.width, height: text.height, lines: text.lines } : { ...unitRect, lines: 1 },
      field: wrapper ? nameOf(wrapper) : null,
      boundary,
      clip,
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

/** Violations of one scoped unit-label boundary collection: unit labels must sit inside their nearest group/dialog box with clearance. */
export function analyzeUnitBoundaries(scopeId, items = [], tokens = {}) {
  const out = [];
  const tol = tokens.boundaryTolerance ?? UNIT_BOUNDARY_TOLERANCE_PX;
  const minClearance = tokens.minClearance ?? UNIT_BOUNDARY_MIN_CLEARANCE_PX;
  const fmt = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
  const push = (rule, item, message) => out.push({
    rule,
    key: `${scopeId} unit-boundary-${rule} ${item.name} "${item.text}"${item.context?.row ? ` (${item.context.row})` : item.context?.group ? ` (${item.context.group})` : ""}`,
    message: `#${scopeId} unit-boundary-${rule} ${item.name} "${item.text}"${item.context?.row ? ` (${item.context.row})` : item.context?.group ? ` (${item.context.group})` : ""}: ${message}`,
  });
  for (const item of items || []) {
    if (!item.boundary || !item.unitText) continue;
    const u = item.unitText;
    const b = item.boundary.inner;
    const overflow = {
      right: u.right - b.right,
      left: b.left - u.left,
      top: b.top - u.top,
      bottom: u.bottom - b.bottom,
    };
    const outside = Object.entries(overflow).filter(([, amount]) => amount > tol);
    if (outside.length > 0) {
      const description = outside.map(([side, amount]) => `${side} by ${fmt(amount)}px`).join(", ");
      push("overflow", item, `label [${fmt(u.left)}..${fmt(u.right)}] x [${fmt(u.top)}..${fmt(u.bottom)}] crosses ${item.boundary.name}${item.boundary.title ? ` (${item.boundary.title})` : ""} inner box [${fmt(b.left)}..${fmt(b.right)}] x [${fmt(b.top)}..${fmt(b.bottom)}] ${description}`);
      continue;
    }
    if (item.clip) {
      const c = item.clip.inner;
      const clipped = [
        ["right", u.right - c.right],
        ["left", c.left - u.left],
        ["top", c.top - u.top],
        ["bottom", u.bottom - c.bottom],
      ].filter(([, amount]) => amount > tol);
      if (clipped.length > 0) {
        const description = clipped.map(([side, amount]) => `${side} by ${fmt(amount)}px`).join(", ");
        push("clip", item, `label [${fmt(u.left)}..${fmt(u.right)}] x [${fmt(u.top)}..${fmt(u.bottom)}] is clipped by ${item.clip.name} inner box [${fmt(c.left)}..${fmt(c.right)}] x [${fmt(c.top)}..${fmt(c.bottom)}] (${description})`);
        continue;
      }
    }
    const clearance = Math.min(b.right - u.right, u.left - b.left, b.bottom - u.bottom, u.top - b.top);
    if (clearance < minClearance - tol) {
      push("touch", item, `label ends ${fmt(clearance)}px from ${item.boundary.name}${item.boundary.title ? ` (${item.boundary.title})` : ""} inner edge (at least ${fmt(minClearance)}px)`);
    }
  }
  return out;
}
