// Button width measurement (PD-1161, extends PD-779 / PD-1093): every visible button on a surface is
// measured for its width token. `collectButtons` runs in the page and returns plain geometry only;
// `analyzeButtonWidths` judges it in Node with the shared button width tokens and documented
// exception categories.

export const BUTTON_WIDTH_TOLERANCE_PX = 0.5;
export const BUTTON_WIDTH_TOKENS = { sm: 64, md: 88, lg: 120, xl: 152, paddingX: 12, borderWidth: 1 };
const TOKEN_ORDER = ["sm", "md", "lg", "xl"];

/** Runs in the page: `[rootSelector]` in, one geometry entry per visible button out. */
export function collectButtons([rootSelector]) {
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
  const nameOf = (el) => {
    if (!el) return "?";
    const ownId = el.id ? `#${el.id}` : "";
    const cls = [...el.classList].slice(0, 2).map((c) => `.${c}`).join("");
    const text = (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 24);
    return `${el.tagName.toLowerCase()}${ownId}${cls}${text ? `:${text}` : ""}`;
  };
  const textRect = (el) => {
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
  const contentRect = (el, textBounds) => {
    let left = textBounds ? textBounds.left : Infinity;
    let right = textBounds ? textBounds.right : -Infinity;
    let top = textBounds ? textBounds.top : Infinity;
    let bottom = textBounds ? textBounds.bottom : -Infinity;
    let found = Boolean(textBounds);
    for (const icon of el.querySelectorAll("svg, img, canvas, [data-icon], .eo-chevron")) {
      if (!shown(icon)) continue;
      const r = icon.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      found = true;
      left = Math.min(left, r.left); right = Math.max(right, r.right);
      top = Math.min(top, r.top); bottom = Math.max(bottom, r.bottom);
    }
    return found ? { left: round(left), right: round(right), top: round(top), bottom: round(bottom) } : null;
  };
  const parentKeyOf = (el) => {
    if (!el) return "?";
    return `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""}${el.classList.length ? `.${[...el.classList].join(".")}` : ""}`;
  };
  const layoutOf = (parent) => {
    if (!parent) return { parentKey: "?", parentName: "?", parentClasses: [], vertical: false, fillGap: null, leftGap: null, fillsRow: false };
    const ps = getComputedStyle(parent);
    const pr = parent.getBoundingClientRect();
    const contentLeft = pr.left + (Number.parseFloat(ps.borderLeftWidth) || 0) + (Number.parseFloat(ps.paddingLeft) || 0);
    const contentRight = pr.right - (Number.parseFloat(ps.borderRightWidth) || 0) - (Number.parseFloat(ps.paddingRight) || 0);
    const display = ps.display;
    const flexDirection = ps.flexDirection;
    const gridColumns = display.includes("grid") ? (ps.gridTemplateColumns || "").trim().split(/\s+/).filter(Boolean).length : 0;
    const vertical = display.includes("flex") ? flexDirection.startsWith("column") : display.includes("grid") ? gridColumns <= 1 : true;
    return { parentKey: parentKeyOf(parent), parentName: nameOf(parent), parentClasses: [...parent.classList], vertical, contentLeft: round(contentLeft), contentRight: round(contentRight), display, flexDirection };
  };
  const items = [];
  const seen = new Set();
  for (const el of root.querySelectorAll('button, [role="button"]')) {
    if (seen.has(el) || !shown(el)) continue;
    seen.add(el);
    const r = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    const text = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
    const textBounds = textRect(el);
    const bounds = contentRect(el, textBounds);
    const hasIcon = Boolean(el.querySelector("svg, img, canvas, [data-icon], .eo-chevron"));
    const iconOnly = Boolean(!text && (hasIcon || el.classList.contains("dialog-close") || el.classList.contains("dialog-help") || el.classList.contains("icon-btn")));
    const parent = el.parentElement;
    const layout = layoutOf(parent);
    const fillGap = layout.contentRight === undefined ? null : round(layout.contentRight - r.right);
    const leftGap = layout.contentLeft === undefined ? null : round(r.left - layout.contentLeft);
    const fillsRow = Boolean(layout.vertical && fillGap !== null && fillGap <= 1.5 && leftGap !== null && leftGap <= 1.5);
    const dialogEl = el.closest("dialog[open]")
      || el.closest(".find-dialog")
      || el.closest(".modal-overlay, .dialog-overlay")?.querySelector(".dialog-wrap, .find-dialog")
      || null;
    const dialog = dialogEl?.id || null;
    let dialogBox = null;
    if (dialogEl) {
      const dr = dialogEl.getBoundingClientRect();
      if (dr.width > 0 && dr.height > 0) dialogBox = { left: round(dr.left), right: round(dr.right), top: round(dr.top), bottom: round(dr.bottom) };
    }
    const inGrid = Boolean(el.closest(".slide-wa-grid, #doc-clipart-grid, .symbol-grid, .ribbon-cust-symbol-grid, .doc-opt-ribbon-sym-grid, .sheet-table-swatch-grid"));
    const findLayout = el.closest("#find-dialog[data-find-layout]")?.dataset.findLayout
      ?? (el.closest("#find-dialog") ? "legacy" : null);
    items.push({
      name: nameOf(el),
      id: el.id || null,
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute("role"),
      type: el.getAttribute("type") || (el.tagName === "BUTTON" ? "submit" : null),
      classes: [...el.classList],
      text,
      ariaLabel: el.getAttribute("aria-label") || null,
      title: el.getAttribute("title") || null,
      iconOnly,
      inGrid,
      findLayout,
      widthToken: el.dataset.buttonWidth || el.dataset.widthToken || null,
      dialog,
      dialogBox,
      parentName: layout.parentName,
      parentKey: layout.parentKey,
      parentClasses: layout.parentClasses,
      inFooter: Boolean(el.closest(".dialog-footer, .dialog-footer-split, .find-footer, .export-footer, .doc-dt-footer, .doc-nt-footer, .sheet-ranges-footer, .sheet-range-edit-footer, .sheet-password-footer, .sheet-series-footer, .sheet-goto-footer, .slide-size-footer, .slide-para-footer, .slide-layout-footer, .sa-footer, .sheet-filter-foot, .sheet-groups-footer, .sheet-group-footer, .pdf-sm-footer, .board-chart-footer, .dock-footer, .symbol-footer, .doc-wm-footer, .doc-cite-actions, .doc-sources-actions, .doc-opt-ribbon-actions, .doc-opt-lang-actions, .ribbon-cust-actions")),
      fillsRow,
      fillGap,
      leftGap,
      box: { left: round(r.left), right: round(r.right), top: round(r.top), bottom: round(r.bottom), width: round(r.width), height: round(r.height) },
      textBox: textBounds,
      contentBox: bounds,
      overflow: round(Math.max(0, el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight)),
      clippedText: Boolean(bounds && (bounds.left < r.left - 0.5 || bounds.right > r.right + 0.5 || bounds.top < r.top - 0.5 || bounds.bottom > r.bottom + 0.5)),
      computed: {
        display: style.display,
        position: style.position,
        width: style.width,
        minWidth: style.minWidth,
        maxWidth: style.maxWidth,
        flex: style.flex,
        paddingLeft: style.paddingLeft,
        paddingRight: style.paddingRight,
        borderLeftWidth: style.borderLeftWidth,
        borderRightWidth: style.borderRightWidth,
        fontSize: style.fontSize,
        whiteSpace: style.whiteSpace,
        textOverflow: style.textOverflow,
        textAlign: style.textAlign,
      },
    });
  }
  return items;
}

const ICON_ONLY_CLASSES = ["dialog-close", "slide-select-arrow", "slide-anim-arrow", "doc-mm-nav-icon", "sheet-hf-icon-btn", "sheet-cf-move", "sheet-sort-move"];
const SEGMENT_CLASSES = ["dialog-btn-group", "doc-mm-steps", "slide-para-align-group", "pages-insp-seg", "ribbon-cust-symbol-list", "doc-opt-ribbon-sym-list"];
const TILE_CLASSES = ["symbol-cell", "slide-wa-style", "eo-shape-tile", "eo-theme-tile", "eo-style-tile", "eo-ribbon-gallery-tile", "ribbon-cust-item", "doc-opt-qat-item", "ribbon-cust-symbol-cell", "doc-opt-ribbon-sym-item", "sheet-table-swatch", "sb-hl-swatch", "doc-edge-mark", "doc-preset-choice", "pages-insp-mode-btn"];
const TAB_CLASSES = ["dialog-tab", "eo-ribbon-tab", "pages-insp-tab", "dialog-tabset"];
const CHROME_CLASSES = ["tb-btn", "eo-home", "eo-quick-btn", "eo-ribbon-btn", "statusbar", "palette-btn", "copilot-topbar-btn", "ribbon-cust-disclosure", "icon-btn", "eo-glyph-btn", "sb-color-arrow", "eo-style-gallery-scroll", "eo-stepper-button", "sb-step-btn", "hwp-step"];
const MENU_CLASSES = ["md-item", "studio-menu-item", "menu-title", "context-menu-item", "cp-item"];

/** Documented width exception category of one button item, or null for a normal `.dialog-btn` label button. */
export function buttonWidthException(item) {
  const classes = item.classes ?? [];
  const parents = item.parentClasses ?? [];
  const hasAny = (list, source = classes) => list.some((name) => source.some((value) => value === name || value.startsWith(`${name}-`)));
  if (item.findLayout) return { category: "capture-fixed-layout", reason: "find dialog legacy fixed-coordinate capture layout; button widths are geometry tokens (PD-779/PD-1093 capture contract)" };
  if (hasAny(["custom-select-trigger"])) return { category: "combo-trigger", reason: "combo trigger (role=button); width is governed by the box-control width tokens (PD-1093)" };
  if (classes.includes("eo-stepper-button") || classes.includes("sb-step-btn") || classes.includes("hwp-step")) return { category: "stepper-part", reason: "inside number/unit stepper; square chevron button sized inside the stepper box" };
  if (item.iconOnly || hasAny(ICON_ONLY_CLASSES) || !item.text) return { category: "icon-only", reason: "icon-only square action button (close, help, arrow, nav); width is the control height" };
  if (hasAny(TAB_CLASSES)) return { category: "tab", reason: "tab/dialog-tab control sized by the tab track, not an action button" };
  if (item.inGrid) return { category: "tile-grid", reason: "gallery/tile grid button sized by the grid track" };
  if (hasAny(TILE_CLASSES)) return { category: "tile-grid", reason: "tile/swatch/preset button sized by its tile track" };
  if (hasAny(SEGMENT_CLASSES) || parents.some((value) => hasAny(SEGMENT_CLASSES, [value])) || classes.includes("doc-mm-step")) return { category: "segment-group", reason: "segmented/group button sharing one track (dialog-btn-group, mail-merge steps, align group)" };
  if (classes.includes("dialog-swatch")) return { category: "color-chip", reason: "colour swatch button; chip and chevron size the button (--dialog-swatch-width)" };
  if (hasAny(MENU_CLASSES)) return { category: "menu-item", reason: "menu item sized by the menu width, not a dialog action button" };
  if (hasAny(CHROME_CLASSES) || !classes.includes("dialog-btn")) return { category: "component-button", reason: "non-dialog component button sized by its own component tokens (ribbon, toolbar, menu, tab, tile, stepper, select)" };
  return null;
}

const orderOf = (cls) => TOKEN_ORDER.indexOf(cls);

/** Width class measured for one item: `sm` / `md` / `lg` / `xl` / `full` / `other`. */
export function measuredButtonWidthClass(item, tokens = BUTTON_WIDTH_TOKENS, tol = BUTTON_WIDTH_TOLERANCE_PX) {
  if (item.fillsRow) return "full";
  const width = item.box?.width ?? 0;
  for (const cls of TOKEN_ORDER) {
    if (Number.isFinite(tokens[cls]) && Math.abs(width - tokens[cls]) <= tol) return cls;
  }
  return "other";
}

/** Smallest token that fits the label content (content width + horizontal button padding + border). */
export function expectedButtonWidthClass(item, tokens = BUTTON_WIDTH_TOKENS, tol = BUTTON_WIDTH_TOLERANCE_PX) {
  const box = item.contentBox;
  if (!box) return null;
  const contentWidth = box.right - box.left;
  const paddingX = Number.isFinite(tokens.paddingX) ? tokens.paddingX : BUTTON_WIDTH_TOKENS.paddingX;
  const border = Number.isFinite(tokens.borderWidth) ? tokens.borderWidth : BUTTON_WIDTH_TOKENS.borderWidth;
  const required = contentWidth + 2 * paddingX + 2 * border;
  for (const cls of TOKEN_ORDER) {
    if (Number.isFinite(tokens[cls]) && required <= tokens[cls] + tol) return cls;
  }
  return "overflow";
}

/** Violations of one scoped collection: `{ rule, key, message }` for PD-1161. */
export function analyzeButtonWidths(scopeId, items = [], tokens = BUTTON_WIDTH_TOKENS) {
  const out = [];
  const fmt = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
  const push = (rule, item, message) => out.push({
    rule,
    key: `${scopeId} button-width-${rule} ${item.name}`,
    message: `#${scopeId} button-width-${rule} ${item.name}: ${message}`,
  });
  const normal = [];
  for (const item of items) {
    if (buttonWidthException(item)) continue;
    normal.push(item);
  }
  const measured = new Map();
  const expected = new Map();
  for (const item of normal) {
    const m = measuredButtonWidthClass(item, tokens);
    const e = expectedButtonWidthClass(item, tokens);
    measured.set(item, m);
    expected.set(item, e);
    if (item.clippedText) push("clip", item, `label content is clipped by the button box (${fmt(item.contentBox?.left ?? 0)}-${fmt(item.contentBox?.right ?? 0)} inside ${fmt(item.box.left)}-${fmt(item.box.right)})`);
    if (item.overflow > 0.5) push("overflow", item, `content overflows the button box by ${fmt(item.overflow)}px`);
    if (item.computed?.textOverflow === "ellipsis") push("ellipsis", item, "button label uses text-overflow: ellipsis (truncation is forbidden)");
    if (item.dialogBox && (item.box.left < item.dialogBox.left - 0.5 || item.box.right > item.dialogBox.right + 0.5)) push("dialog-overflow", item, `button box (${fmt(item.box.left)}-${fmt(item.box.right)}) leaves the dialog (${fmt(item.dialogBox.left)}-${fmt(item.dialogBox.right)})`);
    if (m === "other") {
      push("token", item, `width ${fmt(item.box.width)}px is none of --button-width-sm ${fmt(tokens.sm)}px, --button-width-md ${fmt(tokens.md)}px, --button-width-lg ${fmt(tokens.lg)}px, --button-width-xl ${fmt(tokens.xl)}px, or a full-width action row`);
      continue;
    }
    if (m === "full") continue;
    if (e === "overflow") {
      push("bucket", item, `label needs ${fmt((item.contentBox?.right ?? 0) - (item.contentBox?.left ?? 0) + 2 * tokens.paddingX + 2 * tokens.borderWidth)}px, more than --button-width-xl ${fmt(tokens.xl)}px`);
      continue;
    }
    if (m === e) continue;
    if (orderOf(m) > orderOf(e)) continue;
    push("bucket", item, `width token ${m} (${fmt(item.box.width)}px) is smaller than the label token ${e}`);
  }
  return out;
}

export function summarizeButtonWidths(rows, tokens = BUTTON_WIDTH_TOKENS) {
  const byWidth = {};
  const byClass = { sm: 0, md: 0, lg: 0, xl: 0, full: 0, other: 0 };
  const exceptionCategories = {};
  const exceptions = [];
  const violations = [];
  const items = [];
  for (const row of rows ?? []) {
    for (const item of row.buttonItems ?? []) {
      const w = String(item.box.width);
      byWidth[w] = (byWidth[w] ?? 0) + 1;
      const exc = buttonWidthException(item);
      if (exc) {
        exceptionCategories[exc.category] = (exceptionCategories[exc.category] ?? 0) + 1;
        exceptions.push({ theme: row.theme, module: row.module, screen: row.screen, scope: row.dialogId ?? row.screen ?? "surface", name: item.name, width: item.box.width, text: item.text, ...exc });
        continue;
      }
      const cls = measuredButtonWidthClass(item, tokens);
      byClass[cls] = (byClass[cls] ?? 0) + 1;
      items.push({ theme: row.theme, module: row.module, screen: row.screen, scope: row.dialogId ?? row.screen ?? "surface", ...item });
    }
    for (const v of row.buttonViolations ?? []) {
      violations.push({ theme: row.theme, module: row.module, screen: row.screen, scope: row.dialogId ?? row.screen ?? "surface", ...v });
    }
  }
  return { count: items.length + exceptions.length, analyzed: items.length, byWidth, byClass, exceptionCategories, exceptions, violations, items };
}
