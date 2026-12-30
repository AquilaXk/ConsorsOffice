// Box-control width and alignment measurement (PD-1093): every visible box control (input, textarea,
// combo, stepper/unit field, HWP field, colour chip) is measured for its width token and its place in
// the modal's label column and box start/end alignment lines. `collectBoxWidths` runs in the page and
// returns plain geometry only; `analyzeBoxWidths` judges it in Node with the shared width tokens and the
// documented exception categories.

export const BOX_WIDTH_TOLERANCE_PX = 0.5;
export const BOX_ALIGN_TOLERANCE_PX = 1;

/** Runs in the page: `[rootSelector, controlSelector]` in, one geometry entry per visible box control out. */
export function collectBoxWidths([rootSelector, controlSelector]) {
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
    return { name: nameOf(icon), left: round(r.left), right: round(r.right), width: round(r.width) };
  };
  const contentRightOf = (el) => {
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return rect.right - (Number.parseFloat(style.borderRightWidth) || 0) - (Number.parseFloat(style.paddingRight) || 0);
  };
  const fillOf = (el, rect) => {
    const style = getComputedStyle(el);
    const isAbs = style.position === "absolute" || style.position === "fixed";
    const parent = isAbs ? (el.offsetParent || el.parentElement) : el.parentElement;
    if (!parent) return { fillGap: null, leftInset: null, trailing: false, positioned: isAbs };
    const parentStyle = getComputedStyle(parent);
    const parentRect = parent.getBoundingClientRect();
    const leftInset = round(rect.left - (parentRect.left + (Number.parseFloat(parentStyle.borderLeftWidth) || 0) + (Number.parseFloat(parentStyle.paddingLeft) || 0)));
    if (!isAbs) {
      // A control with a visible sibling to its right fills the row up to that sibling minus the row gap.
      const rowRight = contentRightOf(parent);
      const siblings = [...parent.children].filter((c) => c !== el && shown(c));
      const trailing = siblings.map((c) => ({ c, r: c.getBoundingClientRect() }))
        .filter(({ r }) => r.left >= rect.right - 1 && Math.min(r.bottom, rect.bottom) - Math.max(r.top, rect.top) > 1)
        .sort((a, b) => a.r.left - b.r.left);
      const gap = Number.parseFloat(parentStyle.columnGap) || Number.parseFloat(parentStyle.gap) || 0;
      const isGrid = parentStyle.display.includes("grid") || parentStyle.display.includes("flex");
      if (trailing.length) {
        return { fillGap: round(trailing[0].r.left - gap - rect.right), leftInset, trailing: true, positioned: false, flow: isGrid ? parentStyle.display : "block" };
      }
      return { fillGap: round(rowRight - rect.right), leftInset, trailing: false, positioned: false, flow: isGrid ? parentStyle.display : "block" };
    }
    return { fillGap: round(contentRightOf(parent) - rect.right), leftInset, trailing: false, positioned: true, flow: "absolute" };
  };
  const expectedTokenOf = (box) => {
    if (box?.dataset?.widthToken) return box.dataset.widthToken;
    const cs = box?.closest?.(".custom-select");
    if (cs?.dataset?.widthToken) return cs.dataset.widthToken;
    const selId = cs?.dataset?.selectId;
    if (selId) {
      const sel = document.getElementById(selId);
      if (sel?.dataset?.widthToken) return sel.dataset.widthToken;
    }
    return null;
  };
  const items = [];
  const seen = new Set();
  const record = (box, kind, valueEl) => {
    if (!box || seen.has(box) || !shown(box)) return;
    seen.add(box);
    const rect = boxOf(box);
    const style = getComputedStyle(box);
    const valueStyle = valueEl ? getComputedStyle(valueEl) : null;
    const iconOnly = Boolean(valueEl && valueEl.querySelector("svg") && !textRect(valueEl));
    const leadingIcon = leadingIconOf(box);
    const inGrid = Boolean(box.closest(GRID_SELECTOR));
    const fill = fillOf(box, rect);
    items.push({
      name: nameOf(box),
      kind,
      value: valueEl ? nameOf(valueEl) : null,
      classes: [...box.classList],
      expectedToken: expectedTokenOf(box),
      box: rect,
      textAlign: valueEl && valueStyle ? valueStyle.textAlign : null,
      overflow: round(Math.max(0, box.scrollWidth - box.clientWidth, box.scrollHeight - box.clientHeight)),
      leadingIcon,
      iconOnly,
      colorChip: kind === "color-chip",
      inGrid,
      position: style.position,
      ...fill,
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
  for (const el of root.querySelectorAll(".dialog-swatch, .sb-color-host > button.dialog-swatch")) {
    if (el.closest(".dialog-swatch-text")) continue;
    record(el, "color-chip", null);
  }
  // Labels: associate each visible dialog label with its nearest control to the right or below it.
  const labels = [...root.querySelectorAll(".dialog-label, .hwp-nn-label")].filter(shown).map((el) => {
    const bounds = textRect(el);
    if (!bounds) return null;
    const center = (bounds.top + bounds.bottom) / 2;
    let beside = null;
    let above = null;
    for (const item of items) {
      if (item.inGrid || item.colorChip) continue;
      const b = item.box;
      const bCenter = (b.top + b.bottom) / 2;
      const sameLine = Math.abs(center - bCenter) <= Math.max(8, Math.min(bounds.bottom - bounds.top, b.height) / 2);
      if (sameLine && b.left >= bounds.right - 3) {
        const gap = b.left - bounds.right;
        if (gap <= 40 && (!beside || gap < beside.gap)) beside = { item, gap };
      }
      const verticalGap = b.top - bounds.bottom;
      const overlap = Math.min(b.right, bounds.right) - Math.max(b.left, bounds.left);
      if (verticalGap >= -3 && verticalGap <= 20 && (overlap >= -12 || Math.abs(b.left - bounds.left) <= 12)) {
        if (!above || verticalGap < above.gap) above = { item, gap: verticalGap };
      }
    }
    const best = beside ?? above;
    if (!best) return null;
    return {
      name: nameOf(el),
      text: el.textContent.replace(/\s+/g, " ").trim(),
      boxName: best.item.name,
      boxIndex: items.indexOf(best.item),
      relation: beside ? "beside" : "above",
      gap: round(best.gap),
      left: bounds.left,
      right: bounds.right,
      top: bounds.top,
      bottom: bounds.bottom,
    };
  }).filter(Boolean);
  for (const label of labels) {
    const item = items[label.boxIndex];
    if (item && !item.label) item.label = { name: label.name, text: label.text, relation: label.relation, gap: label.gap, left: label.left, right: label.right };
  }
  return items;
}

/** Documented width exception category of one box item, or null for a normal box. */
export function boxWidthException(item) {
  if (item.inGrid) return { category: "grid-cell", reason: "table/grid cell editor without its own box border; width follows the data cell" };
  if (item.colorChip) return { category: "color-chip", reason: "colour swatch button; the chip and chevron size the button" };
  if (item.leadingIcon) return { category: "leading-icon", reason: "box with an inline leading icon; icon and field share one compact toolbar box" };
  if (item.iconOnly) return { category: "icon-preview", reason: "combo whose value is a visual preview icon rather than text" };
  return null;
}

const WIDTH_CLASS_OF = (kind) => {
  if (kind === "eo-stepper" || kind === "sb-size-group" || kind === "hwp-rc-count-field" || kind === "hwp-zoom-field" || kind === "hwp-nn-field" || kind === "hwp-unit-field") return "sm";
  if (kind === "custom-select" || kind === "sb-ls-group") return "md";
  return "full";
};

const isFull = (item, tol) => {
  if (item.fillGap === null) return false;
  const inset = item.leftInset ?? 0;
  const allowed = inset >= -0.5 && inset <= 32 ? Math.max(tol + 0.5, inset + 0.5) : tol + 0.5;
  return item.fillGap <= allowed;
};

/** Width class measured for one item: `sm` / `md` / `lg` / `xl` / `full` / `other`. */
export function measuredWidthClass(item, tokens = { sm: 88, md: 136, lg: 200, xl: 248 }, tol = BOX_WIDTH_TOLERANCE_PX) {
  const width = item.box?.width ?? 0;
  if (Number.isFinite(tokens.sm) && Math.abs(width - tokens.sm) <= tol) return "sm";
  if (Number.isFinite(tokens.md) && Math.abs(width - tokens.md) <= tol) return "md";
  if (Number.isFinite(tokens.lg) && Math.abs(width - tokens.lg) <= tol) return "lg";
  if (Number.isFinite(tokens.xl) && Math.abs(width - tokens.xl) <= tol) return "xl";
  if (isFull(item, BOX_ALIGN_TOLERANCE_PX)) return "full";
  return "other";
}

/** Violations of one scoped collection: `{ rule, key, message }` for PD-1093 / PD-994 / PD-1127. */
export function analyzeBoxWidths(scopeId, items = [], tokens = { sm: 88, md: 136, lg: 200, xl: 248, full: "100%" }) {
  const out = [];
  const fmt = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
  const push = (rule, item, message) => out.push({
    rule,
    key: `${scopeId} box-width-${rule} ${item.name}`,
    message: `#${scopeId} box-width-${rule} ${item.name}: ${message}`,
  });
  const normal = [];
  for (const item of items) {
    if (boxWidthException(item)) continue;
    normal.push(item);
    const measured = measuredWidthClass(item, tokens);
    if (measured === "other") {
      const lgPart = Number.isFinite(tokens.lg) ? `, --control-width-lg ${fmt(tokens.lg)}px` : "";
      const xlPart = Number.isFinite(tokens.xl) ? `, --control-width-xl ${fmt(tokens.xl)}px` : "";
      push("token", item, `width ${fmt(item.box.width)}px is none of --control-width-sm ${fmt(tokens.sm)}px, --control-width-md ${fmt(tokens.md)}px${lgPart}${xlPart}, or full (gap ${item.fillGap === null ? "?" : fmt(item.fillGap)}px)`);
      continue;
    }
    // PD-1127: when a control declares an explicit content-type width token (`data-width-token`),
    // its rendered width must match that exact token (prevents silently stretching short/date fields to 100%).
    if (item.expectedToken) {
      const wanted = item.expectedToken;
      if (wanted === "full") {
        if (measured !== "full") push("token-mismatch", item, `width ${fmt(item.box.width)}px (${measured}) does not match declared data-width-token="full"`);
      } else if (Number.isFinite(tokens[wanted])) {
        if (Math.abs(item.box.width - tokens[wanted]) > BOX_WIDTH_TOLERANCE_PX) {
          push("token-mismatch", item, `width ${fmt(item.box.width)}px does not match declared --control-width-${wanted} (${fmt(tokens[wanted])}px)`);
        }
      } else {
        push("token-mismatch", item, `unknown or missing token for data-width-token="${wanted}"`);
      }
      continue;
    }
    const expected = WIDTH_CLASS_OF(item.kind);
    const classes = item.classes ?? [];
    const isShortClass = classes.includes("eo-ribbon-time-input") || classes.includes("eo-ribbon-popup-input") || classes.includes("dialog-field") || classes.includes("sb-spacing-input");
    const isTextInput = classes.includes("dialog-text-input") || item.kind === "textarea" || classes.includes("cmd-input") || classes.includes("cp-input") || classes.includes("sb-formula-input");
    if (item.kind === "custom-select" || item.kind === "sb-ls-group") {
      // Ordinary combos keep md; long choices take lg (PD-994), xl (248px, PD-1127), or full,
      // and compact two-column dialogs keep sm so column start/end lines match.
      if (measured !== "md" && measured !== "lg" && measured !== "xl" && measured !== "full" && measured !== "sm") push("class", item, `combo width class ${measured} (${fmt(item.box.width)}px), expected a width token`);
    } else if (expected === "sm") {
      // Numeric fields use the short token; in a mixed column they take the medium token so the column end line matches.
      if (measured !== "sm" && measured !== "md") push("class", item, `numeric/unit width class ${measured} (${fmt(item.box.width)}px), expected sm or md token`);
    } else if (item.kind === "input") {
      if (isShortClass || classes.includes("dialog-input")) {
        if (measured !== "sm" && measured !== "md" && measured !== "lg" && measured !== "xl" && measured !== "full") push("class", item, `short input width class ${measured} (${fmt(item.box.width)}px), expected a width token`);
      } else if (isTextInput) {
        if (measured !== "full" && !(classes.includes("dialog-field") && (measured === "sm" || measured === "md"))) {
          push("class", item, `text input width class ${measured} (${fmt(item.box.width)}px), expected full --control-width-full ${tokens.full}`);
        }
      } else if (measured !== "full" && measured !== "sm" && measured !== "md" && measured !== "lg" && measured !== "xl") {
        push("class", item, `text input width class ${measured} (${fmt(item.box.width)}px), expected a width token`);
      }
    } else if (item.kind === "textarea") {
      if (measured !== "full") push("class", item, `textarea width class ${measured} (${fmt(item.box.width)}px), expected full --control-width-full ${tokens.full}`);
    }
  }
  // Alignment lines: boxes stacked in the same vertical column (their left start lines fall within one
  // column band) share the left start line and the right end line; labels beside them share the
  // right-aligned label column edge. Adjacent columns are at least one field width apart, so a 24px
  // band never joins two columns and still catches the 88/136px token drift.
  const clustered = [];
  const fixed = normal.filter((item) => measuredWidthClass(item, tokens) !== "full");
  for (const item of fixed) {
    let found = null;
    for (const cluster of clustered) {
      if (cluster.some((other) => Math.abs(other.box.left - item.box.left) <= 8)) { found = cluster; break; }
    }
    if (found) found.push(item);
    else clustered.push([item]);
  }
  for (const cluster of clustered) {
    if (cluster.length < 2) continue;
    const lefts = cluster.map((item) => item.box.left);
    const leftSpread = round(Math.max(...lefts) - Math.min(...lefts));
    if (leftSpread > BOX_ALIGN_TOLERANCE_PX) {
      const first = cluster[0];
      for (const item of cluster.slice(1)) {
        if (Math.abs(item.box.left - first.box.left) <= BOX_ALIGN_TOLERANCE_PX) continue;
        push("align-start", item, `box start ${fmt(item.box.left)}px differs from ${first.name} start ${fmt(first.box.left)}px (spread ${fmt(leftSpread)}px)`);
      }
    }
    // The end line is compared among boxes of the same width token; a short field beside a medium
    // combo shares the start line while its end line is the token value (88px vs 136px) by design.
    const byClass = new Map();
    for (const item of cluster) {
      const cls = measuredWidthClass(item, tokens);
      byClass.set(cls, [...(byClass.get(cls) ?? []), item]);
    }
    for (const list of byClass.values()) {
      if (list.length < 2) continue;
      const rights = list.map((item) => item.box.right);
      const rightSpread = round(Math.max(...rights) - Math.min(...rights));
      if (rightSpread <= BOX_ALIGN_TOLERANCE_PX) continue;
      const first = list[0];
      for (const item of list.slice(1)) {
        if (Math.abs(item.box.right - first.box.right) <= BOX_ALIGN_TOLERANCE_PX) continue;
        push("align-end", item, `box end ${fmt(item.box.right)}px differs from ${first.name} end ${fmt(first.box.right)}px (spread ${fmt(rightSpread)}px)`);
      }
    }
    const beside = cluster.filter((item) => item.label?.relation === "beside");
    if (beside.length >= 2) {
      const labelRights = beside.map((item) => item.label.right);
      const labelSpread = round(Math.max(...labelRights) - Math.min(...labelRights));
      if (labelSpread > BOX_ALIGN_TOLERANCE_PX) {
        const first = beside[0];
        for (const item of beside.slice(1)) {
          if (Math.abs(item.label.right - first.label.right) <= BOX_ALIGN_TOLERANCE_PX) continue;
          push("label-column", item, `label end ${fmt(item.label.right)}px differs from ${first.label.name} end ${fmt(first.label.right)}px (spread ${fmt(labelSpread)}px)`);
        }
      }
    }
  }
  return out;
}

/** Summarizes a full measurement: width class counts, alignment spreads and exceptions. */
export function summarizeBoxWidths(rows, tokens = { sm: 88, md: 136, lg: 200, xl: 248, full: "100%" }) {
  const byClass = Number.isFinite(tokens.xl)
    ? { sm: 0, md: 0, lg: 0, xl: 0, full: 0, other: 0 }
    : Number.isFinite(tokens.lg)
      ? { sm: 0, md: 0, lg: 0, full: 0, other: 0 }
      : { sm: 0, md: 0, full: 0, other: 0 };
  const exceptions = [];
  const violations = [];
  const widths = {};
  let maxStartSpread = 0;
  let maxEndSpread = 0;
  let maxLabelSpread = 0;
  for (const row of rows ?? []) {
    for (const item of row.items ?? []) {
      const exc = boxWidthException(item);
      if (exc) {
        exceptions.push({ theme: row.theme, module: row.module, screen: row.screen, scope: row.scope, name: item.name, kind: item.kind, width: item.box.width, ...exc });
        continue;
      }
      const measured = measuredWidthClass(item, tokens);
      byClass[measured] = (byClass[measured] ?? 0) + 1;
      const w = String(item.box.width);
      widths[w] = (widths[w] ?? 0) + 1;
    }
    for (const v of row.violations ?? []) {
      violations.push({ theme: row.theme, module: row.module, screen: row.screen, ...v });
      const m = /spread ([\d.]+)px/.exec(v.message);
      const spread = m ? Number(m[1]) : 0;
      if (v.rule === "align-start") maxStartSpread = Math.max(maxStartSpread, spread);
      else if (v.rule === "align-end") maxEndSpread = Math.max(maxEndSpread, spread);
      else if (v.rule === "label-column") maxLabelSpread = Math.max(maxLabelSpread, spread);
    }
  }
  return { byClass, widths, exceptions, violations, maxStartSpread: round(maxStartSpread), maxEndSpread: round(maxEndSpread), maxLabelSpread: round(maxLabelSpread) };
}

const round = (n) => Math.round(n * 100) / 100;
