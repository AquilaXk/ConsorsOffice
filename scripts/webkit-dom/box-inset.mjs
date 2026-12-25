// Box-control text-start inset measurement (PD-952): every text-bearing box control (plain input, textarea,
// custom-select combo, stepper/unit field and HWP field wrapper) starts its left-aligned text at the inset
// token of its height size (`--control-inset-sm` / `-md` / `-lg`, measured from the outer left border).
// `collectBoxInsets` runs in the page and returns plain geometry; `analyzeBoxInsets` judges it in Node with the
// same tokens and documented exceptions the static design guard enforces.

export const BOX_INSET_TOLERANCE_PX = 0.5;
export const BOX_OVERFLOW_TOLERANCE_PX = 2;

/** Runs in the page: `[rootSelector]` in, one geometry entry per visible box control out. */
export function collectBoxInsets([rootSelector]) {
  const WRAPPER_SELECTOR = ".eo-stepper, .sb-size-group, .sb-ls-group, .hwp-rc-count-field, .hwp-zoom-field, .hwp-nn-field, .hwp-unit-field";
  const GRID_SELECTOR = ".base-grid-table, #board-chart-data, .sheet-grid";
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
    const ownId = el.id ? `#${el.id}` : "";
    const dataId = el.dataset?.selectId || el.closest?.(".custom-select")?.dataset?.selectId;
    const childId = !ownId && !dataId ? el.querySelector("input[id], select[id], [id]")?.id : "";
    const id = ownId || (dataId ? `[data-select-id="${dataId}"]` : childId ? `#${childId}` : "");
    const cls = [...el.classList].slice(0, 2).map((c) => `.${c}`).join("");
    return `${el.tagName.toLowerCase()}${id}${cls}`;
  };
  const textRect = (el) => {
    if (!el) return null;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let left = Infinity; let right = -Infinity; let top = Infinity; let bottom = -Infinity; let found = false;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const r of range.getClientRects()) {
        if (r.width <= 1 || r.height <= 0) continue;
        found = true;
        left = Math.min(left, r.left); right = Math.max(right, r.right);
        top = Math.min(top, r.top); bottom = Math.max(bottom, r.bottom);
      }
    }
    return found ? { left: round(left), right: round(right), top: round(top), bottom: round(bottom) } : null;
  };
  const wrapped = (el) => {
    const wrapper = el.closest(WRAPPER_SELECTOR);
    return wrapper && wrapper !== el ? wrapper : null;
  };
  const leadingIconOf = (box) => {
    let icon = box.querySelector(":scope > .sb-ls-icon");
    if (!icon) icon = box.closest(".sheet-filter-search")?.querySelector(".sheet-filter-search-icon") || box.closest(".cp-input-wrap")?.querySelector(".cp-slash") || null;
    if (!icon || !shown(icon)) return null;
    const r = icon.getBoundingClientRect();
    const b = box.getBoundingClientRect();
    return { name: nameOf(icon), left: round(r.left), right: round(r.right), inset: round(r.left - b.left), width: round(r.width) };
  };
  const items = [];
  const seen = new Set();
  const record = (box, kind, valueEl) => {
    if (!box || seen.has(box) || !shown(box)) return;
    seen.add(box);
    const rect = boxOf(box);
    const style = getComputedStyle(box);
    const valueStyle = valueEl ? getComputedStyle(valueEl) : null;
    const isField = Boolean(valueEl && (valueEl.tagName === "INPUT" || valueEl.tagName === "TEXTAREA"));
    let text = null;
    let iconOnly = false;
    let start = null;
    if (isField) {
      const r = valueEl.getBoundingClientRect();
      start = r.left + (Number.parseFloat(valueStyle.borderLeftWidth) || 0) + (Number.parseFloat(valueStyle.paddingLeft) || 0);
    } else if (valueEl) {
      text = textRect(valueEl);
      const svg = valueEl.querySelector("svg");
      if (text) start = text.left;
      else if (svg) { iconOnly = true; start = svg.getBoundingClientRect().left; }
      else start = valueEl.getBoundingClientRect().left;
    }
    const overflow = isField ? Math.max(0, valueEl.scrollWidth - valueEl.clientWidth) : 0;
    const textOverflow = text ? Math.max(0, text.right - (rect.right - (Number.parseFloat(style.borderRightWidth) || 0))) : 0;
    const comboRoot = box.classList.contains("custom-select-trigger") ? box.closest(".custom-select") : null;
    const arrow = comboRoot?.querySelector(".custom-select-arrow") || null;
    const arrowRect = arrow && shown(arrow) ? boxOf(arrow) : null;
    const valueRect = valueEl && !isField ? boxOf(valueEl) : null;
    const textArrowOverlap = valueRect && arrowRect
      ? Math.max(0, Math.min(valueRect.right, arrowRect.right) - Math.max(valueRect.left, arrowRect.left))
      : 0;
    items.push({
      name: nameOf(box),
      kind,
      value: valueEl ? nameOf(valueEl) : null,
      box: rect,
      start: start === null ? null : round(start),
      inset: start === null ? null : round(start - rect.left),
      textAlign: valueStyle ? valueStyle.textAlign : null,
      textFound: Boolean(text || isField),
      iconOnly,
      text,
      leadingIcon: leadingIconOf(box),
      borderLeft: round(Number.parseFloat(style.borderLeftWidth) || 0),
      paddingLeft: round(Number.parseFloat(style.paddingLeft) || 0),
      overflow: round(overflow),
      textOverflow: round(textOverflow),
      combo: comboRoot ? {
        arrowCount: comboRoot.querySelectorAll(".custom-select-arrow").length,
        upChevrons: comboRoot.querySelectorAll(".eo-chevron-up").length,
        textArrowOverlap: round(textArrowOverlap),
      } : null,
      inGrid: Boolean(box.closest(GRID_SELECTOR)),
    });
  };

  for (const box of root.querySelectorAll(".eo-stepper")) {
    if (box.closest(".sb-color-host")) continue;
    record(box, "eo-stepper", box.querySelector(':scope > input[type="number"], :scope > input'));
  }
  for (const box of root.querySelectorAll(".sb-size-group")) record(box, "sb-size-group", box.querySelector(":scope > .sb-size-input"));
  for (const box of root.querySelectorAll(".sb-ls-group")) {
    record(box, "sb-ls-group", box.querySelector(".custom-select-value") || box.querySelector(":scope > input.sb-ls-select") || box.querySelector(":scope > .custom-select-trigger"));
  }
  for (const box of root.querySelectorAll(".hwp-rc-count-field")) record(box, "hwp-rc-count-field", box.querySelector(".hwp-rc-count"));
  for (const box of root.querySelectorAll(".hwp-zoom-field")) record(box, "hwp-zoom-field", box.querySelector(".hwp-zoom-box input") || box.querySelector("input"));
  for (const box of root.querySelectorAll(".hwp-unit-field")) record(box, "hwp-unit-field", box.querySelector(".hwp-unit-box input") || box.querySelector("input"));
  for (const box of root.querySelectorAll(".hwp-nn-field")) record(box, "hwp-nn-field", box.querySelector("input"));
  for (const el of root.querySelectorAll(".custom-select-trigger")) {
    if (wrapped(el)) continue;
    record(el, "custom-select", el.querySelector(".custom-select-value") || el);
  }
  const inputSelector = 'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="color"]):not([type="file"]):not([type="range"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="image"])';
  for (const el of root.querySelectorAll(inputSelector)) {
    if (wrapped(el) || el.classList.contains("native-select-hidden")) continue;
    record(el, "input", el);
  }
  for (const el of root.querySelectorAll("textarea")) {
    if (wrapped(el)) continue;
    record(el, "textarea", el);
  }
  return items;
}

const heightToken = (item) => {
  if (item.kind === "textarea") return "sm";
  const h = Math.round(item.box?.height ?? 0);
  if (h === 24) return "sm";
  if (h === 28) return "md";
  if (h === 32) return "lg";
  return null;
};

const SIZE_BY_HEIGHT = { sm: 24, md: 28, lg: 32 };

/** Documented exception category of one collected box control, or null for a normal box. */
export function boxInsetException(item) {
  if (item.inGrid) return { category: "grid-cell", reason: "table/grid cell editor without its own box border; numeric columns keep right alignment" };
  if (item.leadingIcon) return { category: "leading-icon", reason: "box with an inline leading icon; the icon starts at the inset token and the text follows it" };
  if (item.iconOnly) return { category: "icon-preview", reason: "combo whose value is a visual preview icon rather than text; the preview starts at the inset token" };
  return null;
}

/** Violations of one scoped collection: `{ key, message, rule }` for PD-952. */
export function analyzeBoxInsets(scopeId, items = [], tokens = { sm: 10, md: 12, lg: 16 }) {
  const out = [];
  const tol = BOX_INSET_TOLERANCE_PX;
  const fmt = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
  const push = (rule, item, message) => out.push({
    rule,
    key: `${scopeId} box-inset-${rule} ${item.name}`,
    message: `#${scopeId} box-inset-${rule} ${item.name}: ${message}`,
  });
  for (const item of items) {
    if (item.inGrid) continue;
    const size = heightToken(item);
    if (!size) {
      push("size-token", item, `height ${fmt(item.box?.height ?? 0)}px matches no control height token (24/28/32px)`);
      continue;
    }
    const expected = tokens[size];
    if (!Number.isFinite(expected)) continue;
    const align = item.textAlign || "";
    if (!/^(?:left|start|)$/.test(align)) {
      push("align", item, `text-align is ${align}, expected left`);
      continue;
    }
    if (item.leadingIcon) {
      const iconInset = item.leadingIcon.inset;
      if (Math.abs(iconInset - expected) > tol) {
        push("leading-icon-inset", item, `leading icon starts ${fmt(iconInset)}px from the box left, expected ${fmt(expected)}px (${size})`);
      }
      if (item.text && item.leadingIcon.right - item.text.left > tol) {
        push("leading-icon-overlap", item, `leading icon ends at ${fmt(item.leadingIcon.right)}px past the text start ${fmt(item.text.left)}px`);
      }
    } else if (item.iconOnly) {
      if (item.inset === null || Math.abs(item.inset - expected) > tol) {
        push("icon-inset", item, `preview icon starts ${item.inset === null ? "?" : fmt(item.inset)}px from the box left, expected ${fmt(expected)}px (${size})`);
      }
    } else if (item.inset === null) {
      push("missing-text-start", item, "no text start could be measured");
    } else if (Math.abs(item.inset - expected) > tol) {
      push("inset", item, `text starts ${fmt(item.inset)}px from the box left, expected ${fmt(expected)}px (${size}, --control-inset-${size})`);
    }
    if (item.overflow > BOX_OVERFLOW_TOLERANCE_PX) {
      push("overflow", item, `content overflows its field by ${fmt(item.overflow)}px`);
    }
    if (item.textOverflow > BOX_OVERFLOW_TOLERANCE_PX) {
      push("text-overflow", item, `text extends ${fmt(item.textOverflow)}px past the box right border`);
    }
    if (item.combo) {
      if (item.combo.arrowCount !== 1) push("combo-chevron", item, `${item.combo.arrowCount} combo chevrons, expected exactly one chevron-down`);
      if (item.combo.upChevrons > 0) push("combo-chevron", item, `combo contains ${item.combo.upChevrons} stacked chevron-up glyphs`);
      if (item.combo.textArrowOverlap > tol) push("combo-overlap", item, `value overlaps the chevron by ${fmt(item.combo.textArrowOverlap)}px`);
    }
  }
  return out;
}

/** Summarizes full measurement rows: per-size inset distribution, exceptions and violation counts. */
export function summarizeBoxInsets(rows) {
  const bySize = {};
  const exceptions = [];
  const violations = [];
  for (const row of rows ?? []) {
    for (const item of row.items ?? []) {
      const exc = boxInsetException(item);
      if (exc) {
        exceptions.push({ theme: row.theme, module: row.module, screen: row.screen, scope: row.dialogId || "surface", name: item.name, kind: item.kind, inset: item.inset, align: item.textAlign, iconInset: item.leadingIcon?.inset ?? (item.iconOnly ? item.inset : null), ...exc });
        continue;
      }
      if (item.inGrid) continue;
      const size = heightToken(item);
      if (!size) continue;
      const bucket = bySize[size] ?? (bySize[size] = { token: `--control-inset-${size}`, height: SIZE_BY_HEIGHT[size], items: 0, min: Infinity, max: -Infinity, values: {} });
      const value = item.inset;
      if (value === null || value === undefined) continue;
      bucket.items += 1;
      bucket.min = Math.min(bucket.min, value);
      bucket.max = Math.max(bucket.max, value);
      const key = String(value);
      bucket.values[key] = (bucket.values[key] ?? 0) + 1;
    }
    for (const v of row.violations ?? []) violations.push({ module: row.module, screen: row.screen, ...v });
  }
  for (const bucket of Object.values(bySize)) {
    if (!Number.isFinite(bucket.min)) { bucket.min = null; bucket.max = null; }
  }
  return { bySize, exceptions, violations };
}
