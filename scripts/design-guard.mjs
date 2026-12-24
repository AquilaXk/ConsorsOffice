// Static design guard (docs/design-system.md, "대화상자 부품 키트"): what scripts/test-design-guard.mjs checks, as functions.
// The colour guard of test-webui-theme.mjs keeps literal colours out of the UI CSS; this one keeps literal sizes, new
// control classes and text-glyph arrows out. Rules that the tree already breaks are listed in design-guard-known.mjs and the
// lists may only shrink.

import { readTokenMap, resolveToken, tokenSizes } from "./design-tokens.mjs";

const SIZE_PROPS = /^(height|min-height|font-size|line-height|gap|row-gap|column-gap|font|padding(-top|-right|-bottom|-left|-inline|-block)?(-start|-end)?)$/;
const LITERAL_PX = /(?<![\w.-])(?:\d+\.?\d*|\.\d+)px\b/g;
const SKIPPED_AT_RULES = /^@(?:-webkit-)?(?:keyframes|font-face|page)\b/;

/** Selectors of dialogs and controls: a dialog, or one of the control words (a whole word, so `table` and `selected` do not count). */
const CONTROL_SELECTOR = /dialog|\.(?:tb|sb|md|cp)-|(?<![a-z])(?:input|select|textarea|button|btn|combo|spin|checkbox|radio|swatch|picker|palette|menu|tab|tabs)(?![a-z])/;

/** Where a control is a widget of its own: class names that stand for a control (a new one must be in the kit list). */
export const WIDGET_CLASS = /(?<![a-z])(?:combo|select|spin|stepper|input|list|swatch|slider|toggle|switch|dropdown|picker|checkbox|radio|tab|tabs|btn|button|field|chip|palette|grid)(?![a-z])/;

const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const STRING_LITERAL =/"((?:\\.|[^"\\\n])*)"|'((?:\\.|[^'\\\n])*)'|`((?:\\.|[^`\\])*)`/g;

const stripComments = (css) => css.replaceAll(/\/\*[\s\S]*?\*\//g, "");

/** Splits `text` at `separator` outside quotes and parentheses. */
function splitTop(text, separator) {
  const parts = [];
  let part = "";
  let depth = 0;
  let quote = "";
  for (const ch of text) {
    if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    else if (ch === separator && depth === 0) {
      parts.push(part);
      part = "";
      continue;
    }
    part += ch;
  }
  parts.push(part);
  return parts;
}

/** `{ selector, declarations: [[property, value]] }` of every style rule of a stylesheet, at-rules like `@media` unwrapped, `@keyframes` and `@font-face` left out. */
export function styleRules(css) {
  const rules = [];
  const open = [];
  let head = "";
  let depth = 0;
  let quote = "";
  const text = stripComments(css);
  for (let at = 0; at < text.length; at += 1) {
    const ch = text[at];
    if (quote) {
      if (ch === quote && text[at - 1] !== "\\") quote = "";
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    else if (ch === "{" && depth === 0) {
      open.push(head.trim());
      head = "";
      continue;
    } else if (ch === "}" && depth === 0) {
      const selector = open.pop() ?? "";
      const skipped = selector.startsWith("@") || open.some((outer) => SKIPPED_AT_RULES.test(outer));
      if (!skipped) {
        const declarations = splitTop(head, ";").map((d) => [d.slice(0, d.indexOf(":")).trim().toLowerCase(), d.slice(d.indexOf(":") + 1).trim()]).filter(([name]) => name && !name.includes(" "));
        rules.push({ selector: selector.replaceAll(/\s+/g, " "), declarations });
      }
      head = "";
      continue;
    }
    head += ch;
  }
  return rules;
}

const KEY_LENGTH = 110;
/** The name a selector has in the known-violation lists: the selector, cut at 110 characters (the long toolbar lists stay one line). */
export const selectorKey = (selector) => (selector.length > KEY_LENGTH ? `${selector.slice(0, KEY_LENGTH)}…` : selector);

/** True when `value` holds a px length other than 0. */
export const hasLiteralPx = (value) => (value.match(LITERAL_PX) ?? []).some((px) => Number.parseFloat(px) !== 0);

/**
 * Sizes that are the size of a drawing, not of a control (PD-383): an icon, a swatch or a preview sample has the pixels it
 * is drawn with, and the multi-line fields keep a minimum of rows. `selector -> properties` of rules the size guard skips.
 */
export const DRAWN_SIZES = new Map([
  [".statusbar-zoom-btn .eo-icon", ["height"]],
  [".cp-slash", ["height"]],
  [".tool-dialog .dialog-swatch-chip", ["height"]],
  [".tool-dialog .sheet-color-sample", ["height"]],
  [".tool-dialog .dialog-list li .cfp", ["height"]],
  ['.cf-dropdown-menu[aria-multiselectable="true"] li::before', ["height"]],
  ['.cf-dropdown-menu[aria-multiselectable="true"] li[aria-checked="true"]::after', ["height"]],
  [".icon-radio-icon", ["height"]],
  [".sheet-table-swatch", ["height", "padding"]],
  [".sheet-table-sample-bar", ["height"]],
  [".sheet-table-sample-bar.bold", ["height"]],
  [".sheet-slicer-btn .eo-icon", ["height"]],
  [".tool-dialog #sheet-font-sample", ["height", "min-height"]],
  ["#sheet-note-dialog .sheet-note-textarea", ["min-height"]],
  ["#doc-chart-series, #slide-chart-series", ["min-height"]],
  [".pages-insp-seg .eo-glyph-btn [data-icon], .pages-insp-seg .eo-glyph-btn svg", ["height"]],
  // toolbar.css (PD-384): toolbar icons, the colour-bar sprite, palette swatches and the notes field's rows.
  [".tb-sprite", ["height"]],
  [".tb-icon-text", ["height", "line-height"]],
  [".tb-icon-svg", ["height"]],
  [".tb-icon-svg .eo-icon", ["height"]],
  [".sb-ls-icon", ["height"]],
  ['.sb-color-host > input[type="color"]', ["height"]],
  [".tb-color-btn .tb-sprite", ["height"]],
  [".sb-hl-palette-row", ["gap"]],
  [".sb-hl-swatch", ["height"]],
  [".eo-recent-colors .sb-hl-palette-row", ["min-height"]],
  [".slide-presenter-notes-input", ["min-height"]],
  // styles.css (PD-384): the separator line between toolbar groups.
  [".tb-sep", ["height"]],
  // menu-bar.css (PD-384): the icon box and the sub-menu arrow of a menu item.
  [".md-icon", ["height"]],
  [".md-arrow .eo-icon", ["height"]],
  // board.css (PD-384): the chart series field's rows and the colour chip of the style bar.
  ["#board-chart-series", ["min-height"]],
  [".board-style-group .dialog-swatch-chip", ["height"]],
  // content.css (PD-384): the comment field keeps its rows.
  ["#doc-comment-dialog .doc-comment-textarea", ["min-height"]],
]);

/**
 * The size rules of a stylesheet that break the token rule: a dialog or control selector with a literal px in
 * `height`, `min-height`, `font-size`, `line-height`, `gap` or `padding`. One entry per `selector`, `properties` sorted.
 */
export function sizeViolations(css) {
  const found = new Map();
  for (const { selector, declarations } of styleRules(css)) {
    if (!CONTROL_SELECTOR.test(selector)) continue;
    const drawn = DRAWN_SIZES.get(selector) ?? [];
    for (const [name, value] of declarations) {
      if (SIZE_PROPS.test(name) && !drawn.includes(name) && hasLiteralPx(value)) found.set(selector, new Set([...(found.get(selector) ?? []), name]));
    }
  }
  return [...found].map(([selector, properties]) => ({ selector, key: selectorKey(selector), properties: [...properties].sort(byName) }));
}

/** CSS written inside JS: `el.style.height = "22px"`, `style.setProperty("font-size", "12px")` and string literals that hold a rule. Entries are `{ selector, properties }` too (`style` for the first two). */
export function scriptSizeViolations(js) {
  const found = [];
  const camel = (name) => name.replaceAll(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
  for (const m of js.matchAll(/\.style\.(\w+)\s*=\s*(["'`])([^"'`]*)\2/g)) {
    if (SIZE_PROPS.test(camel(m[1])) && hasLiteralPx(m[3])) found.push({ selector: "style", properties: [camel(m[1])] });
  }
  for (const m of js.matchAll(/\.setProperty\(\s*(["'])([a-z-]+)\1\s*,\s*(["'`])([^"'`$]*)\3/g)) {
    if (SIZE_PROPS.test(m[2]) && hasLiteralPx(m[4])) found.push({ selector: "style", properties: [m[2]] });
  }
  for (const m of js.matchAll(STRING_LITERAL)) {
    const text = m[1] ?? m[2] ?? m[3];
    if (text.includes("{") && text.includes("}") && text.includes(":")) found.push(...sizeViolations(text));
  }
  return found;
}

/** Text-glyph arrows. `▾` is the one the standard keeps (docs/design-system.md 3), the rest stand in for icons. */
const ARROW_GLYPHS = "←↑→↓↔↕↗↘↙↖⇐⇑⇒⇓⇔▲▼◀▶►◄▴▾▸◂▹◃▽△⏴⏵⏶⏷⌄˄˅‹›«»";

/**
 * Where a `▾` text glyph may stand: the exact line of text and how often it may occur there. Empty since PD-377: every drop-down
 * arrow is the SVG mask chevron (`.eo-chevron`, toolbar.css), so a `▾` anywhere is a violation.
 */
export const SANCTIONED_CARETS = [];

const SCRIPT_COMMENT = /^\s*(\/\/|\/\*|\*)/;
const quotedGlyphs = (line) => [...line.matchAll(/(["'`])([^"'`\n]{1,3})\1/g)].map((m) => m[2]).filter((text) => [...text].some((ch) => ARROW_GLYPHS.includes(ch)));

/**
 * The arrow glyphs a file draws as widgets, as `glyph -> count`, `sanctioned` caret lines left out. In HTML that is text
 * between tags, in CSS a `content:` value, in scripts a string of at most three characters (a longer sentence or a
 * symbol table is prose or data, not a drawn arrow).
 */
export function glyphArrows(file, text, kind) {
  const counts = new Map();
  const note = (glyph) => counts.set(glyph, (counts.get(glyph) ?? 0) + 1);
  const carets = SANCTIONED_CARETS.filter((s) => s.file === file);
  let body = text;
  for (const { text: sanctioned } of carets) body = body.replaceAll(sanctioned, "");
  if (kind === "html") {
    for (const m of body.matchAll(/>([^<>]*)</g)) for (const ch of m[1]) if (ARROW_GLYPHS.includes(ch)) note(ch);
  } else if (kind === "css") {
    // A CSS escape (`"\25BE"`) is the glyph too.
    const unescaped = (value) => value.replaceAll(/\\([0-9a-fA-F]{4,6})\s?/g, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)));
    for (const m of stripComments(body).matchAll(/content\s*:\s*([^;}]*)/g)) for (const ch of unescaped(m[1])) if (ARROW_GLYPHS.includes(ch)) note(ch);
  } else {
    for (const line of body.split("\n")) {
      if (SCRIPT_COMMENT.test(line)) continue;
      for (const glyphs of quotedGlyphs(line)) for (const ch of glyphs) if (ARROW_GLYPHS.includes(ch)) note(ch);
    }
  }
  return counts;
}

/** How often the sanctioned `▾` lines occur in `text` of `file` (the standard names the exact place). */
export const sanctionedCaretCounts = (file, text) => SANCTIONED_CARETS.filter((s) => s.file === file).map((s) => ({ ...s, found: text.split(s.text).length - 1 }));

/** Classes of the kit list: every backticked `.class` in the first cell of a table row under the "대화상자 부품 키트" heading, with its row (which must name a PD). */
export function kitRows(markdown) {
  const section = markdown.split(/^## /m).find((part) => /^(?:[\d-]+\.\s*)?대화상자 부품 키트/.test(part)) ?? "";
  return section.split("\n").filter((line) => line.startsWith("| `.")).map((line) => {
    const cells = line.split("|").map((cell) => cell.trim());
    return { classes: [...cells[1].matchAll(/`\.([A-Za-z0-9_-]+)`/g)].map((m) => m[1]), row: line };
  });
}

export const kitClasses = (markdown) => new Set(kitRows(markdown).flatMap((row) => row.classes));

/** The control-like classes of a list of class tokens that are neither in the kit nor in the grandfathered list. */
export function unregisteredWidgets(classes, kit, legacy) {
  return [...new Set(classes)].filter((name) => WIDGET_CLASS.test(name) && !kit.has(name) && !legacy.has(name)).sort(byName);
}

/** The class tokens used inside the `<dialog>` elements of an HTML page. */
export function dialogClasses(html) {
  const out = new Set();
  for (const dialog of html.matchAll(/<dialog\b[\s\S]*?<\/dialog>/g)) {
    for (const attr of dialog[0].matchAll(/\bclass="([^"]*)"/g)) for (const name of attr[1].split(/\s+/).filter(Boolean)) out.add(name);
  }
  return out;
}

/** Tags and class/id names of a box control whose own text alignment the style lint judges. */
const BOX_TAGS = new Set(["input", "select", "textarea", "option"]);
const BOX_CLASSES = new Set([
  "dialog-input", "dialog-text-input", "dialog-select", "dialog-swatch-chip", "dialog-swatch-text",
  "custom-select-trigger", "custom-select-value", "custom-select-option", "sb-combo", "sb-select",
  "sb-size-input", "sb-ls-select", "sb-spacing-input", "pages-insp-size", "pages-insp-num",
  "eo-ribbon-time-input", "eo-ribbon-popup-input", "eo-stepper-input", "sheet-fmt-format-list",
  "cell-ref", "symbol-code-label", "hwp-tc-input", "hwp-rc-count", "hwp-zoom-input", "hwp-nn-input",
]);
const BOX_IDS = new Set(["sheet-tc-other-char"]);

/**
 * The only box controls the standard allows to centre their text: the symbol code readout and the slide layout
 * thumbnail choice. Every other box is left-aligned (selects and values) or right-aligned (numeric fields).
 */
export const CENTER_BOX_EXCEPTIONS = [
  "#symbol-picker-dialog .symbol-code-label",
  ".slide-layout-grid-menu .custom-select-option",
];

function selectorTargetCompound(selector) {
  let depth = 0;
  let start = 0;
  for (let i = 0; i < selector.length; i += 1) {
    const ch = selector[i];
    if (ch === "(" || ch === "[") depth += 1;
    else if (ch === ")" || ch === "]") depth -= 1;
    else if (depth === 0 && (/\s/.test(ch) || ch === ">" || ch === "+" || ch === "~")) start = i + 1;
  }
  return selector.slice(start).trim();
}

function isBoxSelector(selector) {
  return selector.split(",").some((part) => {
    const compound = selectorTargetCompound(part);
    if (compound.includes("::")) return false;
    const tag = /^([a-zA-Z][\w-]*)/.exec(compound)?.[1]?.toLowerCase();
    if (tag && BOX_TAGS.has(tag)) return true;
    const classes = [...compound.matchAll(/\.([a-zA-Z_][\w-]*)/g)].map((m) => m[1]);
    if (classes.some((name) => BOX_CLASSES.has(name))) return true;
    return [...BOX_IDS].some((id) => compound.includes(`#${id}`));
  });
}

/** Box rules that centre their text outside `exceptions` (the standard keeps boxes left- or right-aligned). */
export function boxCenterViolations(css, exceptions = CENTER_BOX_EXCEPTIONS) {
  const allowed = new Set(exceptions);
  const out = [];
  for (const { selector, declarations } of styleRules(css)) {
    if (!isBoxSelector(selector)) continue;
    if (!declarations.some(([name, value]) => name === "text-align" && value === "center")) continue;
    if (allowed.has(selector.trim())) continue;
    out.push({ selector, key: selectorKey(selector.trim()) });
  }
  return out;
}

const TRIANGLE_SELECTOR = /(?:arrow|caret|chevron)/i;
const BORDER_TRIANGLE_PROP = /^border(?:-(?:top|right|bottom|left))?(?:-width|-color|-style)?$/;
const NONZERO_LENGTH = /(?:\d*\.)?\d+px|(?:\d*\.)?\d+[a-z%]+/i;

function svgTriangleMask(value) {
  for (const match of value.matchAll(/url\(\s*([^)]*)\)/gi)) {
    let payload = match[1].trim();
    if (payload.startsWith('"') || payload.startsWith("'")) payload = payload.slice(1, -1);
    if (!/^data:image\/svg\+xml,/i.test(payload)) continue;
    let svg = payload.slice(payload.indexOf(",") + 1);
    try { svg = decodeURIComponent(svg); } catch { /* keep the raw payload */ }
    const closed = /<path\b[^>]*\bd\s*=\s*["'][^"']*[Zz][^"']*["']/i.test(svg) || /<polygon\b/i.test(svg);
    const filled = /fill\s*=\s*["'](?!none["'])[^"']+["']/i.test(svg) || /fill\s*:\s*(?!none\b)[^;"']+/i.test(svg);
    if (closed && filled) return true;
  }
  return false;
}

/** Closed polygon with exactly three points (a triangle) in a clip-path or mask. */
function trianglePolygon(value) {
  for (const match of value.matchAll(/polygon\(([^)]*)\)/gi)) {
    const points = match[1].split(",").map((part) => part.trim()).filter(Boolean);
    if (points.length === 3) return true;
  }
  return false;
}

function borderTriangle(selector, declarations) {
  if (!TRIANGLE_SELECTOR.test(selector)) return false;
  const widthZero = declarations.some(([name, value]) => (name === "width" || name === "height") && /^0(?:px)?$/.test(value));
  const border = declarations.some(([name, value]) => BORDER_TRIANGLE_PROP.test(name) && NONZERO_LENGTH.test(value) && /transparent|currentcolor/i.test(value));
  return widthZero && border;
}

/**
 * Rules that draw an arrow with a filled triangle mask, a three-point polygon or the zero-box border trick. The
 * outline chevrons (`fill='none'`, no closed polygon) pass. Entries are `{ selector, key, properties }`.
 */
export function triangleMaskViolations(css) {
  const found = new Map();
  const note = (selector, property) => found.set(selector, new Set([...(found.get(selector) ?? []), property]));
  for (const { selector, declarations } of styleRules(css)) {
    if (borderTriangle(selector, declarations)) note(selector, "border");
    for (const [name, value] of declarations) {
      if (/mask/i.test(name) && svgTriangleMask(value)) {
        note(selector, name);
      } else if ((name === "clip-path" || name === "-webkit-clip-path" || name === "mask" || name === "mask-image") && trianglePolygon(value)) {
        note(selector, name);
      }
    }
  }
  return [...found].map(([selector, properties]) => ({ selector, key: selectorKey(selector), properties: [...properties].sort(byName) }));
}

const CARET_SELECTOR = /(?:eo-chevron|eo-ribbon-caret|eo-ribbon-btn-caret|eo-home-inline-caret|eo-home-strip-btn|md-arrow|md-caret|eo-copilot-caret|eo-copilot-steps-caret|sheet-grid td\.filter-head::before|sheet-grid td\.totals-cell\.selected-cell::before)/;
const OFFSET_PROPS = new Set(["right", "bottom", "left", "top", "margin-left", "margin-top", "margin-right", "margin-bottom", "inset", "inset-inline-start", "inset-inline-end"]);
const NEGATIVE_OFFSET = /(^|\s)-(?:\d|\.\d)|calc\(\s*-/;

const UNIT_TEXT = /^(?:mm|cm|pt|%|°|초|분|개|회|페이지)$/;
const UNIT_CLASSES = new Set(["dialog-unit", "pages-insp-unit", "hwp-zoom-unit", "sb-size-unit"]);

/**
 * Unit suffixes rendered outside their input box in HTML source. The shared number stepper absorbs an adjacent
 * `.dialog-unit` into `.eo-stepper` at runtime, so that pattern is allowed. A unit span with any other unit class
 * outside its own box (the shared `.sb-size-group` or `.hwp-zoom-box`) is a violation, as is a `.dialog-unit` that
 * is not next to a number field. `pages-insp-unit` must also carry the shared `dialog-unit` class.
 */
export function unitOutsideBoxViolations(html) {
  const out = [];
  const makeKey = (text, index) => `${text}@${html.slice(0, index).split("\n").length}`;
  for (const match of html.matchAll(/<span\b([^>]*)>([^<]*)<\/span>/g)) {
    const classes = (/\bclass="([^"]*)"/.exec(match[1])?.[1] ?? "").split(/\s+/).filter(Boolean);
    if (!classes.some((name) => UNIT_CLASSES.has(name))) continue;
    const text = match[2].trim();
    if (!UNIT_TEXT.test(text)) continue;
    const key = makeKey(text, match.index);
    if (classes.includes("pages-insp-unit") && !classes.includes("dialog-unit")) {
      out.push({ reason: "shared unit class missing", key });
      continue;
    }
    if (classes.includes("hwp-zoom-unit")) {
      const before = html.slice(0, match.index);
      if (!/<div\b[^>]*\bclass="[^"]*\bhwp-zoom-box\b[^"]*"[^>]*>\s*<input\b[^>]*>\s*$/.test(before)) {
        out.push({ reason: "outside hwp-zoom-box", key });
      }
      continue;
    }
    const before = html.slice(0, match.index).replace(/\s+$/, "");
    if (classes.includes("sb-size-unit")) {
      let group = -1;
      for (const groupMatch of before.matchAll(/<([a-z][\w-]*)\b[^>]*\bclass="[^"]*\bsb-size-group\b[^"]*"[^>]*>/g)) group = groupMatch;
      const closed = group >= 0 && before.slice(group.index + group[0].length).includes(`</${group[1]}>`);
      if (group < 0 || closed) out.push({ reason: "outside sb-size-group", key });
      continue;
    }
    const inputMatch = /<input\b[^>]*\btype="number"[^>]*>$/.exec(before);
    if (!inputMatch) {
      out.push({ reason: "not adjacent to a number input", key });
      continue;
    }
    if (classes.includes("dialog-unit") && !classes.includes("pages-insp-unit")) {
      // A unit span may still sit inside .sb-size-group only by mistake; keep the number-input adjacency rule.
      continue;
    }
  }
  for (const match of html.matchAll(/(<input\b[^>]*\btype="number"[^>]*>)\s*(<span\b[^>]*class="([^"]*)"[^>]*>([^<]*)<\/span>)/g)) {
    const classes = (match[3] ?? "").split(/\s+/).filter(Boolean);
    const text = (match[4] ?? "").trim();
    if (!UNIT_TEXT.test(text)) continue;
    if (classes.some((name) => UNIT_CLASSES.has(name)) && classes.includes("dialog-unit")) continue;
    out.push({ reason: "unit span after number input is not the shared dialog-unit", key: makeKey(text, match.index) });
  }
  return out;
}

const CONTROL_HEIGHT_CLASSES = new Set([
  "dialog-input", "dialog-select", "custom-select", "custom-select-trigger",
  "sb-select", "sb-combo", "sb-ls-select", "sb-size-group", "sb-ls-group",
  "sb-size-input", "sb-spacing-input", "eo-stepper", "eo-stepper-input",
  "pages-insp-size", "pages-insp-num", "hwp-tc-input", "hwp-rc-count", "hwp-zoom-input",
  "hwp-nn-input", "hwp-zoom-box", "hwp-zoom-field", "hwp-stepper",
]);
const NON_BOX_INPUT_TYPE = /\btype="(?:file|checkbox|radio|color|hidden|range)"/;

function isControlHeightSelector(selector) {
  return selector.split(",").some((part) => {
    const compound = selectorTargetCompound(part);
    if (!compound || compound.includes("::")) return false;
    if (NON_BOX_INPUT_TYPE.test(compound)) return false;
    const tag = /^([a-zA-Z][\w-]*)/.exec(compound)?.[1]?.toLowerCase();
    if (tag === "select") return true;
    return [...compound.matchAll(/\.([a-zA-Z_][\w-]*)/g)].some((m) => CONTROL_HEIGHT_CLASSES.has(m[1]));
  });
}

/** Resolves a CSS value through token var() references, returning the remaining text or undefined. */
function resolveValue(tokens, raw) {
  const clean = raw.replace(/\s*!important\s*$/i, "").trim();
  if (!clean.includes("var(")) return clean;
  let unresolved = false;
  const expanded = clean.replaceAll(/var\(\s*(--[a-z0-9-]+)\s*\)/g, (_, name) => {
    const value = resolveToken(tokens, name);
    if (value === undefined) unresolved = true;
    return value ?? `var(${name})`;
  });
  return unresolved ? undefined : expanded;
}

/**
 * Height declarations of combo, select, stepper and unit-box roots outside the control height tokens
 * (sm/md/lg, 24/28/32px). A `100%` fill of such a box is allowed; `auto` and any other px value is a violation.
 * `tokensCss` is the text of tokens.css.
 */
export function controlHeightViolations(css, tokensCss) {
  const tokens = readTokenMap(tokensCss);
  const allowed = new Set(tokenSizes("control-height-", tokensCss));
  const out = [];
  for (const { selector, declarations } of styleRules(css)) {
    if (!isControlHeightSelector(selector)) continue;
    for (const [name, raw] of declarations) {
      if (name !== "height") continue;
      const value = resolveValue(tokens, raw);
      const pxMatch = /^(-?[\d.]+)px$/.exec(value ?? "");
      if (pxMatch) {
        if (!allowed.has(Number(pxMatch[1]))) out.push({ selector: selectorKey(selector), value: value.trim(), px: Number(pxMatch[1]) });
        continue;
      }
      if (value === "100%" || value === "inherit" || value === "initial" || value === "unset") continue;
      out.push({ selector: selectorKey(selector), value: raw.trim(), px: undefined });
    }
  }
  return out;
}

const INLINE_CONTROL_TARGET = /^(?:frame|unit|menu|openRoot|openMenu|select|combo|trigger|stepper|input|box)s?\b/i;

/** Inline style heights in gallery/component mockups that bypass the shared component height tokens. */
export function inlineControlHeightViolations(js, tokensCss) {
  const tokens = readTokenMap(tokensCss);
  const allowed = new Set(tokenSizes("control-height-", tokensCss));
  const out = [];
  for (const match of js.matchAll(/([A-Za-z_$][\w$]*)\.style\.(cssText|height)\s*=\s*("|')([^"']*)\3/g)) {
    const [, target, property, , style] = match;
    if (!INLINE_CONTROL_TARGET.test(target)) continue;
    const declarations = property === "height" ? [`height:${style}`] : style.split(";");
    for (const declaration of declarations) {
      const colon = declaration.indexOf(":");
      if (colon < 0) continue;
      if (declaration.slice(0, colon).trim().toLowerCase() !== "height") continue;
      const raw = declaration.slice(colon + 1).trim();
      const value = resolveValue(tokens, raw);
      const pxMatch = /^(-?[\d.]+)px$/.exec(value ?? "");
      if (pxMatch) {
        if (!allowed.has(Number(pxMatch[1]))) out.push({ target, value: raw });
        continue;
      }
      if (value === "100%" || value === "inherit" || value === "initial" || value === "unset") continue;
      out.push({ target, value: raw });
    }
  }
  return out;
}

/** Caret rules with a negative offset or a scale shrink (the standard keeps the caret inside its cell). */
export function caretOffsetViolations(css) {
  const found = new Map();
  const note = (selector, property) => found.set(selector, new Set([...(found.get(selector) ?? []), property]));
  for (const { selector, declarations } of styleRules(css)) {
    if (!CARET_SELECTOR.test(selector)) continue;
    for (const [name, value] of declarations) {
      if (OFFSET_PROPS.has(name) && NEGATIVE_OFFSET.test(value)) note(selector, name);
      else if ((name === "transform" || name === "scale") && /scale\(/.test(value)) note(selector, name);
    }
  }
  return [...found].map(([selector, properties]) => ({ selector, key: selectorKey(selector), properties: [...properties].sort(byName) }));
}
