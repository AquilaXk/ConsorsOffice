// Static design guard (docs/design-system.md, "대화상자 부품 키트"): what scripts/test-design-guard.mjs checks, as functions.
// The colour guard of test-webui-theme.mjs keeps literal colours out of the UI CSS; this one keeps literal sizes, new
// control classes and text-glyph arrows out. Rules that the tree already breaks are listed in design-guard-known.mjs and the
// lists may only shrink.

import { readTokenMap, resolveToken, tokenPx, tokenSizes } from "./design-tokens.mjs";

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

/** The two stepper chevron masks (PD-779, PD-946: 12x7 viewBox glyph rendered at the reference 6x3.5px inside the box). */
export const STEPPER_MASKS = Object.freeze({
  "--stepper-up-mask": "M1.08 6.17L6 0.83L10.92 6.17",
  "--stepper-down-mask": "M1.08 0.83L6 6.17L10.92 0.83",
});

function maskSvgPayload(value) {
  const payloads = [];
  for (const match of value.matchAll(/url\(\s*([^)]*)\)/gi)) {
    let payload = match[1].trim();
    if (payload.startsWith('"') || payload.startsWith("'")) payload = payload.slice(1, -1);
    if (!/^data:image\/svg\+xml,/i.test(payload)) continue;
    let svg = payload.slice(payload.indexOf(",") + 1);
    try { svg = decodeURIComponent(svg); } catch { /* keep the raw payload */ }
    payloads.push(svg);
  }
  return payloads;
}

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
 * outline chevrons (`fill='none'`, no closed polygon) pass; filled triangles, including the retired stepper triangles, fail.
 * Entries are `{ selector, key, properties }`.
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

const COMBO_ARROW_SELECTOR = /\.custom-select-arrow(?![\w-])/;
const COMBO_ARROW_PSEUDO = /\.custom-select-arrow::?(?:before|after)(?![\w-])/;

function svgMaskPaths(value) {
  const paths = [];
  for (const match of value.matchAll(/url\(\s*(["']?)(data:image\/svg\+xml,[^)]+?)\1\s*\)/gi)) {
    let svg = match[2].slice("data:image/svg+xml,".length);
    try { svg = decodeURIComponent(svg); } catch { /* keep the raw payload */ }
    paths.push(...[...svg.matchAll(/<path\b[^>]*\bd\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1]));
  }
  return paths;
}

/**
 * Combo box caret rule (PD-779, QA decision 2026-12-25): every combo keeps one linear chevron-down, drawn by the shared
 * `.custom-select-arrow::before` rule from `--chevron-glyph-sm` and `--chevron-down-mask`. A legacy `--combo-caret-mask`
 * stacked up/down pair, a multi-path caret mask or a per-screen override that redraws the arrow is a violation.
 * The stepper's `.eo-chevron-up`/`.eo-chevron-down` buttons are separate and not matched here.
 */
export function comboCaretViolations(css, file = "") {
  const out = [];
  const note = (selector, property, reason) => out.push({ file, selector: selectorKey(selector.trim()), property, reason });
  for (const { selector, declarations } of styleRules(css)) {
    const comboArrow = COMBO_ARROW_SELECTOR.test(selector);
    const comboArrowPseudo = COMBO_ARROW_PSEUDO.test(selector);
    const map = new Map(declarations);
    if (comboArrowPseudo) {
      const expected = [
        ["width", "var(--chevron-glyph-sm)"],
        ["height", "var(--chevron-glyph-sm)"],
        ["mask", "var(--chevron-down-mask) center / contain no-repeat"],
      ];
      for (const [property, value] of expected) {
        if (map.get(property) !== value) note(selector, property, `combo caret must use ${value}`);
      }
    }
    for (const [name, value] of declarations) {
      if (/^--/.test(name) && /combo.*caret.*mask|caret.*combo.*mask/.test(name)) {
        note(selector, name, "legacy stacked combo caret mask is forbidden");
        continue;
      }
      const maskLike = /mask|background-image/.test(name) && /data:image\/svg\+xml/i.test(value);
      const caretNamed = /caret|combo/i.test(name) || comboArrow;
      if (maskLike && caretNamed) {
        if (comboArrow && !comboArrowPseudo) {
          note(selector, name, "combo caret is drawn only by .custom-select-arrow::before");
          continue;
        }
        const paths = svgMaskPaths(value);
        if (paths.length !== 1) note(selector, name, `combo/caret mask has ${paths.length} chevron paths; one chevron-down only`);
      }
      if (/^--/.test(name) && /caret|combo/i.test(name) && /mask/i.test(name)) {
        const paths = svgMaskPaths(value);
        if (paths.length !== 1) note(selector, name, `caret mask has ${paths.length} chevron paths; one chevron-down only`);
      }
    }
  }
  return out;
}

const STEPPER_GLYPH_SELECTOR = /(?:\.eo-stepper-button|\.sb-step-btn)(?![\w-])[^{}]*\.eo-chevron(?:-up)?(?![\w-])|\.hwp-step(?:-up)?::before(?![\w-])/;
const STEPPER_BUTTON_SELECTOR = /\.(?:eo-stepper-button|sb-step-btn|hwp-step(?:-up|-down)?)(?![\w-])/;

const STEPPER_SHARED_CHEVRON = /var\(--chevron-(?:up|down)-mask\)|\bM5\.5\s+9L12\s+15\.5|\bM5\.5\s+15L12\s+8\.5/i;

/**
 * Stepper glyph rule (PD-779, QA decision 2026-12-25): the up/down buttons draw the reference stepper's 12x7
 * chevrons through the dedicated `--stepper-up-mask`/`--stepper-down-mask` tokens, never the shared combo
 * chevron masks. A stepper selector that uses the combo chevron, swaps up/down, rotates or copies an inline SVG
 * mask is a violation.
 */
export function stepperGlyphViolations(css, file = "") {
  const out = [];
  const note = (selector, property, reason) => out.push({ file, selector: selectorKey(selector.trim()), property, reason });
  for (const { selector, declarations } of styleRules(css)) {
    if (!STEPPER_BUTTON_SELECTOR.test(selector)) continue;
    const glyphRule = STEPPER_GLYPH_SELECTOR.test(selector);
    const expected = glyphRule
      ? (/(?:\.eo-chevron-up|\.hwp-step-up)(?![\w-])/.test(selector) ? "var(--stepper-up-mask)" : "var(--stepper-down-mask)")
      : null;
    for (const [name, value] of declarations) {
      const maskLike = /^(?:-(?:webkit-)?)?mask(?:-image)?$/.test(name) || name === "background-image";
      if (maskLike) {
        if (STEPPER_SHARED_CHEVRON.test(value)) {
          note(selector, name, "stepper glyph must use the dedicated stepper chevron masks, not the shared combo chevron");
          continue;
        }
        if (expected) {
          if (!value.includes(expected)) note(selector, name, `stepper glyph must use ${expected}`);
          const opposite = expected === "var(--stepper-up-mask)" ? "--stepper-down-mask" : "--stepper-up-mask";
          if (value.includes(opposite)) note(selector, name, `stepper glyph must use ${expected}`);
          if (/data:image\/svg\+xml/i.test(value)) note(selector, name, `stepper glyph must use the shared ${expected} token`);
        }
      } else if (name === "transform" && /rotate\(/.test(value) && glyphRule && /::?before|::?after|\.eo-chevron/.test(selector)) {
        note(selector, name, "stepper chevron is drawn without rotating a glyph");
      }
    }
  }
  return out;
}

const STEPPER_GEOMETRY_RULES = [
  [".eo-stepper.eo-stepper", [
    ["grid-template-columns", /^auto auto minmax\(0, 1fr\) var\(--stepper-width\)$/],
    ["padding", /^0 0 0 calc\(var\(--control-inset-sm\) - var\(--control-border-width\)\)$/],
    ["border", /^var\(--control-border-width\) solid var\(--color-border-input\)$/],
    ["background", /^var\(--color-surface\)$/],
  ]],
  ['.eo-stepper > input[type="number"].eo-stepper-input.eo-stepper-input', [
    ["inline-size", /^auto(?: !important)?$/],
    ["text-align", /^left$/],
    ["border", /^0$/],
    ["padding", /^0$/],
    ["background", /^transparent$/],
    ["field-sizing", /^content$/],
  ]],
  [".eo-stepper > .dialog-unit", [
    ["grid-area", /^1 \/ 2$/],
    ["border", /^0$/],
    ["padding", /^0$/],
    ["background", /^transparent$/],
    ["font-size", /^inherit$/],
    ["color", /^inherit$/],
  ]],
  [".eo-stepper-buttons", [
    ["inline-size", /^var\(--stepper-width\)$/],
    ["block-size", /^100%$/],
    ["border", /^0$/],
    ["border-radius", /^0$/],
    ["background", /^transparent$/],
  ]],
  [".eo-stepper-button .eo-chevron", [
    ["inline-size", /^var\(--stepper-glyph-width\)$/],
    ["block-size", /^var\(--stepper-glyph-height\)$/],
    ["-webkit-mask-image", /^var\(--stepper-down-mask\)$/],
    ["mask-image", /^var\(--stepper-down-mask\)$/],
  ]],
  [".sb-step-btn .eo-chevron", [
    ["inline-size", /^var\(--stepper-glyph-width\)$/],
    ["block-size", /^var\(--stepper-glyph-height\)$/],
    ["-webkit-mask-image", /^var\(--stepper-down-mask\)$/],
    ["mask-image", /^var\(--stepper-down-mask\)$/],
  ]],
  [".eo-stepper-button .eo-chevron-up", [["-webkit-mask-image", /^var\(--stepper-up-mask\)$/], ["mask-image", /^var\(--stepper-up-mask\)$/]]],
  [".sb-step-btn .eo-chevron-up", [["-webkit-mask-image", /^var\(--stepper-up-mask\)$/], ["mask-image", /^var\(--stepper-up-mask\)$/]]],
  [".sb-size-group", [
    ["grid-template-columns", /^auto auto minmax\(0, 1fr\) var\(--stepper-width\)$/],
    ["padding", /^0 0 0 calc\(var\(--control-inset-sm\) - var\(--control-border-width\)\)$/],
    ["border", /^var\(--control-border-width\) solid var\(--color-border-input\)$/],
    ["background", /^var\(--color-surface\)$/],
  ]],
  [".sb-size-group .sb-size-input", [
    ["text-align", /^left$/],
    ["border", /^0$/],
    ["padding", /^0$/],
    ["field-sizing", /^content$/],
  ]],
  [".sb-size-group .sb-size-unit:not([hidden])", [
    ["border", /^0$/],
    ["padding", /^0$/],
    ["background", /^transparent$/],
    ["color", /^var\(--ui-text\)$/],
  ]],
  [".sb-stepper-col", [
    ["inline-size", /^var\(--stepper-width\)$/],
    ["border", /^0$/],
    ["border-radius", /^0$/],
    ["background", /^transparent$/],
  ]],
  [".hwp-stepper", [
    ["width", /^var\(--stepper-width\)$/],
    ["height", /^var\(--control-height-sm\)$/],
    ["border", /^0$/],
    ["border-radius", /^0$/],
    ["background", /^transparent$/],
  ]],
  [".hwp-step::before", [["width", /^var\(--stepper-glyph-width\)$/], ["height", /^var\(--stepper-glyph-height\)$/], ["mask", /^var\(--stepper-down-mask\) center \/ contain no-repeat$/]]],
  [".hwp-step-up::before", [["mask-image", /^var\(--stepper-up-mask\)$/]]],
];

const STEPPER_TOKEN_EXPECT = Object.freeze({
  "--stepper-width": "16px",
  "--stepper-glyph-width": "6px",
  "--stepper-glyph-height": "3.5px",
  "--stepper-glyph-color": "#767676",
});

const STEPPER_DARK_EXPECT = Object.freeze({
  "--stepper-glyph-color": "#aaaaaa",
});

const LEGACY_STEPPER_TOKENS = [
  "--stepper-gap", "--stepper-radius", "--stepper-glyph-offset-x", "--stepper-glyph-offset-y",
  "--stepper-divider-width", "--stepper-divider-color", "--stepper-fill-bg",
  "--stepper-fill-bg-hover", "--stepper-fill-bg-disabled",
];

const LEGACY_STEPPER_DIVIDERS = [".eo-stepper-buttons::after", ".sb-stepper-col::after", ".hwp-stepper::after"];

const STEPPER_MASK_EXPECT = Object.freeze({
  "--stepper-up-mask": { path: "M1.08 6.17L6 0.83L10.92 6.17" },
  "--stepper-down-mask": { path: "M1.08 0.83L6 6.17L10.92 0.83" },
});

function normalizeCssValue(value) { return String(value).replace(/\s+/g, " ").trim().toLowerCase(); }

/**
 * Unit/stepper form rule (PD-779, PD-946): one bordered field box holds the value and unit together at the left
 * and the tiny up/down chevrons inside its right end. The old separate stepper box, divider, gap and right-edge
 * unit arrangement are rejected. Tokens, common box geometry, masks and the absence of per-screen appearance
 * overrides are checked here; the WebKit audit measures the rendered DOM against the same rules.
 */
export function stepperGeometryViolations(css, file = "", tokensCss = "", { requireRules = true } = {}) {
  const out = [];
  const note = (selector, property, reason) => out.push({ file, selector: selectorKey(selector.trim()), property, reason });
  const rules = styleRules(css);
  if (requireRules) for (const [wanted, checks] of STEPPER_GEOMETRY_RULES) {
    const matches = rules.filter((r) => r.selector.split(",").map((p) => p.trim()).includes(wanted));
    if (matches.length === 0) { note(wanted, "selector", "required shared stepper rule is missing"); continue; }
    const map = new Map();
    for (const match of matches) for (const [name, value] of match.declarations) map.set(name, value);
    for (const [prop, pattern] of checks) {
      const got = map.get(prop);
      if (got === undefined) note(wanted, prop, `stepper geometry requires ${prop}`);
      else if (!pattern.test(normalizeCssValue(got))) note(wanted, prop, `stepper geometry requires ${prop} to match ${pattern}`);
    }
  }
  for (const { selector, declarations } of rules) {
    for (const [name, value] of declarations) {
      if (Object.hasOwn(STEPPER_MASK_EXPECT, name)) {
        const payloads = maskSvgPayload(value);
        const spec = STEPPER_MASK_EXPECT[name];
        const ok = payloads.length === 1
          && /viewBox\s*=\s*["']0 0 12 7["']/i.test(payloads[0])
          && /fill\s*=\s*["']none["']/i.test(payloads[0])
          && /stroke\s*=\s*["']black["']/i.test(payloads[0])
          && /stroke-width\s*=\s*["']1\.66["']/i.test(payloads[0])
          && /stroke-linecap\s*=\s*["']round["']/i.test(payloads[0])
          && /stroke-linejoin\s*=\s*["']round["']/i.test(payloads[0])
          && [...payloads[0].matchAll(/<path\b[^>]*\bd\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1]).join("|") === spec.path;
        if (!ok) note(selector, name, `stepper mask must be the exact 12x7 reference chevron (${spec.path})`);
      }
      for (const legacy of LEGACY_STEPPER_TOKENS) {
        if (name === legacy || value.includes(`var(${legacy})`)) note(selector, name, `legacy separate stepper token ${legacy} must be removed`);
      }
      if (selector.includes("::after") && LEGACY_STEPPER_DIVIDERS.includes(selector.trim()) && name === "content") {
        note(selector, name, "legacy stepper divider pseudo-element must be removed");
      }
      if (/\.eo-stepper\s*>\s*\.dialog-unit/.test(selector) && /^border(?:-|$)/.test(name) && !/^(?:0|none)$/.test(normalizeCssValue(value))) {
        note(selector, name, "the unit inside the box must not carry a border against a right edge");
      }
    }
  }
  for (const divider of LEGACY_STEPPER_DIVIDERS) {
    if (rules.some((r) => r.selector.split(",").map((p) => p.trim()).includes(divider))) note(divider, "selector", "legacy stepper divider rule must be removed");
  }
  // Screen-specific selectors must not redraw the stepper box, divider or glyphs.
  const INLINE_STEPPER_SCREEN = /^(?:#sheet-page-dialog|#doc-cell-border-dialog\s+\.hwp-shade-(?:gradient|picture))(?=[\s.>:]|$)/;
  const isInlineStepperScreen = (selector) => {
    const parts = selector.split(",").map((part) => part.trim()).filter(Boolean);
    return parts.length > 0 && parts.every((part) => INLINE_STEPPER_SCREEN.test(part));
  };
  const OVERRIDE_PROPS = /^(?:border(?:-.+)?|border-radius|background(?:-.+)?|box-shadow|mask(?:-.+)?|-webkit-mask(?:-.+)?|margin-inline-start)$/;
  for (const { selector, declarations } of rules) {
    if (!/^#/.test(selector.trim())) continue;
    if (isInlineStepperScreen(selector.trim())) continue;
    if (!/\.(?:eo-stepper(?:-buttons|-button)?|sb-stepper-col|sb-step-btn|hwp-stepper|hwp-step(?:-up|-down)?)(?![\w-])/.test(selector)) continue;
    if (/\.eo-stepper-input(?<![-\w])/.test(selector) && !/\.eo-stepper(?:-buttons|-button)?(?![\w-])|::/.test(selector)) continue;
    for (const [name] of declarations) if (OVERRIDE_PROPS.test(name)) note(selector, name, "screen-specific stepper appearance override");
  }
  if (tokensCss) {
    const parseBlock = (blockSelector) => {
      const block = styleRules(tokensCss).find((r) => r.selector.trim() === blockSelector);
      return new Map(block ? block.declarations : []);
    };
    const light = parseBlock(":root");
    const dark = parseBlock(':root[data-theme-effective="dark"]');
    for (const [name, expected] of Object.entries(STEPPER_TOKEN_EXPECT)) {
      const got = light.get(name);
      if (normalizeCssValue(got ?? "") !== expected) note(":root", name, `stepper token must be ${expected}`);
    }
    for (const [name, expected] of Object.entries(STEPPER_DARK_EXPECT)) {
      const got = dark.get(name);
      if (normalizeCssValue(got ?? "") !== expected) note(':root[data-theme-effective="dark"]', name, `dark stepper token must be ${expected}`);
    }
    for (const legacy of LEGACY_STEPPER_TOKENS) {
      if (light.has(legacy) || dark.has(legacy)) note(":root", legacy, `legacy stepper token ${legacy} must be removed`);
    }
  }
  return out;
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

const RIBBON_CARET_CLASSES = new Set(["eo-ribbon-caret", "eo-ribbon-btn-caret"]);
const RIBBON_CARET_PLACEMENT = new Set([
  "position", "top", "right", "bottom", "left", "inset", "inset-inline-start", "inset-inline-end",
  "margin", "margin-top", "margin-left", "transform", "scale", "align-self",
]);
const ZERO_OR_AUTO = /^(?:auto|0|0px)$/;
const CARET_GAP_TOKEN = "var(--ribbon-caret-gap)";

function classesOfCompound(compound) {
  return [...compound.matchAll(/\.([a-zA-Z_][\w-]*)/g)].map((m) => m[1]);
}

function effectiveRowGap(css, selectorClass) {
  let rowGap;
  for (const { selector, declarations } of styleRules(css)) {
    const exact = splitTop(selector, ",").some((part) => part.trim() === selectorClass);
    if (!exact) continue;
    for (const [name, value] of declarations) {
      if (name === "gap") rowGap = splitTop(value, " ")[0]?.trim() || value;
      else if (name === "row-gap") rowGap = value;
    }
  }
  return rowGap;
}

/**
 * Ribbon split-button caret gap deviations (PD-779): stacked carets under `.eo-ribbon-btn` or `.eo-home-btn`
 * keep `margin-top: var(--ribbon-caret-gap)` and centre alignment; inline carets stay in flow with no vertical
 * offset; the tall buttons keep flex gap 0 so the token is the exact distance from text/icon bottom to caret top.
 * Returns `{ selector, key, properties }` per offending selector in `css`.
 */
export function ribbonCaretGapViolations(css) {
  const found = new Map();
  const note = (selector, property) => found.set(selector, new Set([...(found.get(selector) ?? []), property]));
  const marginTop = (declarations) => {
    const map = new Map(declarations);
    if (map.has("margin-top")) return map.get("margin-top");
    if (map.has("margin")) return splitTop(map.get("margin"), " ")[0]?.trim() ?? "";
    return undefined;
  };
  for (const { selector, declarations } of styleRules(css)) {
    for (const rawPart of splitTop(selector, ",")) {
      const part = rawPart.trim();
      if (!part) continue;
      const target = selectorTargetCompound(part);
      const targets = classesOfCompound(target);
      if (!targets.some((name) => RIBBON_CARET_CLASSES.has(name))) continue;
      if (!declarations.some(([name]) => RIBBON_CARET_PLACEMENT.has(name))) continue;
      const rowVariant = /data-toolbar-labels\s*=\s*["']hidden["']/.test(part);
      const stacked = !rowVariant && /\.(?:eo-ribbon-btn|eo-home-btn)(?![\w-])/.test(part);
      const map = new Map(declarations);
      if (stacked) {
        if (map.has("position") && map.get("position") !== "static") note(part, "position");
        for (const [name, value] of declarations) {
          if (["top", "right", "bottom", "left", "inset", "inset-inline-start", "inset-inline-end"].includes(name) && !ZERO_OR_AUTO.test(value)) note(part, name);
          if ((name === "transform" || name === "scale") && value !== "none" && value !== "1" && value !== "scale(1)") note(part, name);
        }
        if (map.has("align-self") && map.get("align-self") !== "center") note(part, "align-self");
        if (marginTop(declarations) !== CARET_GAP_TOKEN) note(part, "margin-top");
      } else {
        if (map.has("position") && map.get("position") !== "static") note(part, "position");
        for (const [name, value] of declarations) {
          if (["top", "right", "bottom", "left", "inset", "inset-inline-start", "inset-inline-end"].includes(name) && !ZERO_OR_AUTO.test(value)) note(part, name);
          if ((name === "transform" || name === "scale") && value !== "none" && value !== "1" && value !== "scale(1)") note(part, name);
        }
        const top = marginTop(declarations);
        if (top !== undefined && !ZERO_OR_AUTO.test(top)) note(part, "margin-top");
      }
    }
  }
  for (const button of [".eo-ribbon-btn", ".eo-home-btn"]) {
    const definesButton = styleRules(css).some(({ selector }) => splitTop(selector, ",").some((part) => part.trim() === button));
    if (!definesButton) continue;
    const rowGap = effectiveRowGap(css, button);
    if (rowGap !== "0" && rowGap !== "0px") note(button, "gap");
  }
  return [...found].map(([selector, properties]) => ({ selector, key: selectorKey(selector), properties: [...properties].sort(byName) }));
}

const normalizeSelector = (part) => part.trim().replaceAll(/\s+/g, " ");

/** Last value of `property` among rules whose selector list contains `wanted` exactly. */
function declaredValue(css, wanted, property) {
  const target = normalizeSelector(wanted);
  let last;
  for (const rule of styleRules(css)) {
    if (!splitTop(rule.selector, ",").some((part) => normalizeSelector(part) === target)) continue;
    for (const [name, value] of rule.declarations) if (name === property) last = value.trim();
  }
  return last;
}

const tokenOrPx = (tokens, value) => {
  if (value === undefined) return undefined;
  const text = value.trim();
  const ref = /^var\(\s*(--[a-z0-9-]+)\s*\)$/.exec(text);
  if (ref) return tokenPx(tokens, ref[1]);
  const px = /^(-?[\d.]+)px$/.exec(text);
  return px ? Number(px[1]) : undefined;
};

function ribbonPaddingY(css, selector, tokens) {
  const topDecl = declaredValue(css, selector, "padding-top");
  const bottomDecl = declaredValue(css, selector, "padding-bottom");
  let top = topDecl;
  let bottom = bottomDecl;
  if (top === undefined || bottom === undefined) {
    const shorthand = declaredValue(css, selector, "padding");
    if (shorthand !== undefined) {
      const parts = splitTop(shorthand, " ").filter(Boolean);
      const topPart = parts[0];
      const bottomPart = parts.length === 1 ? parts[0] : parts.length === 2 ? parts[0] : parts[2];
      if (top === undefined) top = topPart;
      if (bottom === undefined) bottom = bottomPart;
    }
  }
  return [tokenOrPx(tokens, top), tokenOrPx(tokens, bottom)];
}

function ribbonBorderPx(css, selector, tokens) {
  for (const property of ["border-top-width", "border-width", "border"]) {
    const value = declaredValue(css, selector, property);
    if (value === undefined) continue;
    const px = tokenOrPx(tokens, splitTop(value, " ").filter(Boolean)[0]);
    if (px !== undefined) return px;
  }
  return undefined;
}

const RIBBON_MULTILINE_RULES = Object.freeze([
  [".eo-ribbon-btn.eo-ribbon-btn-multiline .eo-ribbon-btn-icon .eo-icon", "width", "--ribbon-btn-multiline-icon-size"],
  [".eo-ribbon-btn.eo-ribbon-btn-multiline .eo-ribbon-btn-icon .eo-icon", "height", "--ribbon-btn-multiline-icon-size"],
  [".eo-ribbon-btn.eo-ribbon-btn-multiline .eo-ribbon-btn-label", "line-height", "--ribbon-btn-multiline-label-line-height"],
  [".eo-home-btn.eo-home-btn-multiline .eo-home-btn-icon .eo-icon", "width", "--ribbon-btn-multiline-icon-size"],
  [".eo-home-btn.eo-home-btn-multiline .eo-home-btn-icon .eo-icon", "height", "--ribbon-btn-multiline-icon-size"],
  [".eo-home-btn.eo-home-btn-multiline .eo-home-btn-label", "line-height", "--ribbon-btn-multiline-label-line-height"],
]);

/**
 * Ribbon two-line big buttons fit inside the shared big-button height (PD-779): the multiline icon size and label
 * line-height tokens, together with the 2px icon/label gap, 2px caret gap and 12px caret glyph, fit the 74px button's
 * content box for two label lines without shrinking the caret or clipping the label. The rules must use those tokens.
 * Returns missing/mismatched rule entries and fit violations with the content overflow and below-button overflow in px.
 */
export function ribbonMultilineFitViolations(css, tokensCss) {
  const tokens = typeof tokensCss === "string" ? readTokenMap(tokensCss) : tokensCss;
  const out = [];
  for (const [selector, property, token] of RIBBON_MULTILINE_RULES) {
    const expected = `var(${token})`;
    const actual = declaredValue(css, selector, property);
    if (actual !== expected) out.push({ selector, property, expected, actual: actual ?? "unset" });
  }
  const caretGap = tokenPx(tokens, "--ribbon-caret-gap");
  const glyph = tokenPx(tokens, "--chevron-glyph-sm");
  for (const [base, multiline] of [
    [".eo-ribbon-btn", ".eo-ribbon-btn.eo-ribbon-btn-multiline"],
    [".eo-home-btn", ".eo-home-btn.eo-home-btn-multiline"],
  ]) {
    const height = tokenOrPx(tokens, declaredValue(css, base, "height"));
    const [padTop, padBottom] = ribbonPaddingY(css, base, tokens);
    const border = ribbonBorderPx(css, base, tokens);
    const gap = tokenOrPx(tokens, declaredValue(css, `${base} > ${base}-icon + ${base}-label`, "margin-top"));
    const iconSize = tokenOrPx(tokens, declaredValue(css, `${multiline} .${base.slice(1)}-icon .eo-icon`, "width"));
    const lineHeight = tokenOrPx(tokens, declaredValue(css, `${multiline} .${base.slice(1)}-label`, "line-height"));
    const values = { height, padTop, padBottom, border, gap, iconSize, lineHeight, caretGap, glyph };
    const missing = Object.entries(values).filter(([, value]) => value === undefined).map(([name]) => name);
    if (missing.length > 0) {
      out.push({ selector: multiline, property: "fit", expected: "resolved button geometry", actual: `missing ${missing.join(", ")}` });
      continue;
    }
    const content = height - 2 * border - padTop - padBottom;
    const children = iconSize + gap + 2 * lineHeight + caretGap + glyph;
    const overflow = children - content;
    if (overflow > 0) {
      out.push({
        selector: multiline,
        property: "fit",
        expected: `two-line children <= ${content}px content height`,
        actual: `${children}px children`,
        overflowPx: overflow,
        belowButtonPx: Math.max(0, border + padTop + children - height),
      });
    }
  }
  return out;
}

const HTML_VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const CHEVRON_RIGHT_DATA_ICON = /\bdata-icon\s*=\s*["']chevron-right["']/;

/**
 * Menu submenu `.md-sub` items with no direct `.md-arrow` chevron-right child. Each violation names the line
 * and reason. `requireIcon` demands `data-icon="chevron-right"`; `forbidTextGlyph` refuses text inside the arrow
 * slot (the bundled HWP overlay draws the common mask through `::before`).
 */
export function menuSubArrowViolations(html, options = {}) {
  const requireIcon = options.requireIcon !== false;
  const forbidTextGlyph = Boolean(options.forbidTextGlyph);
  const clean = html.replaceAll(/<!--[\s\S]*?-->/g, "");
  const violations = [];
  const evaluate = (el) => {
    const arrow = el.children.find((child) => child.classes.includes("md-arrow"));
    const line = clean.slice(0, el.start).split("\n").length;
    if (!arrow) {
      violations.push({ line, reason: "missing .md-arrow chevron-right", tag: el.attrs.trim().slice(0, 100) });
      return;
    }
    if (requireIcon && !CHEVRON_RIGHT_DATA_ICON.test(arrow.attrs)) {
      violations.push({ line, reason: ".md-arrow is not data-icon=chevron-right", tag: arrow.attrs.trim().slice(0, 100) });
    }
    if (forbidTextGlyph && (arrow.innerText ?? "").trim().length > 0) {
      violations.push({ line, reason: ".md-arrow carries a text glyph instead of the common mask slot", tag: arrow.attrs.trim().slice(0, 100) });
    }
  };
  const stack = [];
  for (const match of clean.matchAll(/<(\/?)([a-zA-Z][\w:-]*)([^>]*)>/g)) {
    const closing = match[1] === "/";
    const tag = match[2].toLowerCase();
    const attrs = match[3];
    if (closing) {
      let index = stack.length - 1;
      while (index >= 0 && stack[index].tag !== tag) index -= 1;
      if (index < 0) continue;
      while (stack.length > index) {
        const el = stack.pop();
        el.innerText = clean.slice(el.innerStart, match.index);
        if (el.classes.includes("md-sub")) evaluate(el);
      }
      continue;
    }
    if (HTML_VOID_TAGS.has(tag) || /\/\s*$/.test(attrs)) continue;
    const attrMatch = /\bclass\s*=\s*(["'])(.*?)\1/i.exec(attrs);
    const classes = attrMatch ? attrMatch[2].split(/\s+/).filter(Boolean) : [];
    const el = { tag, attrs, classes, start: match.index, innerStart: match.index + match[0].length, children: [], innerText: "" };
    const parent = stack[stack.length - 1];
    if (parent) parent.children.push(el);
    stack.push(el);
  }
  return violations;
}

/** JavaScript menu builders that create `.md-sub` without a `.md-arrow` chevron-right sibling. */
export function menuSubArrowBuilderViolations(source, file = "") {
  const hits = [...source.matchAll(/\.className\s*=\s*["']md-sub["']|\.classList\.add\(\s*["']md-sub["']|class=["']md-sub["']/g)];
  const out = [];
  for (let i = 0; i < hits.length; i += 1) {
    const start = hits[i].index;
    const end = i + 1 < hits.length ? hits[i + 1].index : source.length;
    const chunk = source.slice(start, end);
    const arrow = /["'`][^"'`]*\bmd-arrow\b|\bmd-arrow\b[^"'`]*["'`]/.test(chunk) || /className\s*=\s*["'][^"']*\bmd-arrow\b/.test(chunk);
    const chevron = /chevron-right/.test(chunk);
    if (!arrow || !chevron) out.push({ file, offset: start, reason: `md-sub builder lacks ${!arrow ? ".md-arrow" : "chevron-right"}` });
  }
  return out;
}

/** Menu submenu arrow rule: fixed `--chevron-slot` box at the right end, vertically centred, with a `--chevron-glyph-md` glyph. */
export function menuArrowSlotViolations(css, options = {}) {
  const selector = options.selector ?? ".md-arrow";
  const glyphSelector = options.glyphSelector ?? ".md-arrow .eo-icon";
  const requiredBox = [
    ["display", "inline-flex"],
    ["align-items", "center"],
    ["justify-content", "center"],
    ["flex", "0 0 var(--chevron-slot)"],
    ["width", "var(--chevron-slot)"],
    ["height", "var(--chevron-slot)"],
    ["margin-left", "auto"],
    ["padding-left", "0"],
  ];
  const requiredGlyph = [["width", "var(--chevron-glyph-md)"], ["height", "var(--chevron-glyph-md)"]];
  const declarationsOf = (wanted) => styleRules(css)
    .filter((rule) => splitTop(rule.selector, ",").some((part) => part.trim().replaceAll(/\s+/g, " ") === wanted))
    .flatMap((rule) => rule.declarations);
  const out = [];
  const check = (wanted, required) => {
    const declarations = declarationsOf(wanted);
    for (const [property, expected] of required) {
      const found = declarations.filter(([name]) => name === property).at(-1)?.[1];
      if (found !== expected) out.push({ selector: wanted, property, expected, actual: found ?? "unset" });
    }
  };
  check(selector, requiredBox);
  check(glyphSelector, requiredGlyph);
  return out;
}

/** Dialog row selectors whose horizontal gap is the label-to-control gap token (PD-912). */
const LABEL_GAP_SELECTOR = /\.(?:dialog-row|dialog-label|dialog-grid|dialog-inline-row|dialog-inline-cell|find-row)(?![a-z])/;

/** The horizontal (column) gap value of a `gap` or `column-gap` declaration. */
function horizontalGapValue(property, value) {
  if (property === "column-gap") return value.trim();
  const parts = splitTop(value.trim(), " ").map((part) => part.trim()).filter(Boolean);
  if (parts.length <= 1) return value.trim();
  return parts[1];
}

/** Largest px length inside a gap value, or undefined when it holds no px/token length. */
function gapPx(value, tokens) {
  let largest;
  for (const match of value.matchAll(/var\(\s*(--[a-z0-9-]+)\s*\)|(-?[\d.]+)px\b/g)) {
    const px = match[2] !== undefined ? Number(match[2]) : tokenPx(tokens, match[1]);
    if (px !== undefined && (largest === undefined || px > largest)) largest = px;
  }
  return largest;
}

/**
 * Dialog rows, grids and labels whose horizontal gap goes past `--label-control-gap` (tokens.css, PD-912).
 * A larger literal px or a token that resolves past the limit is a violation; the per-screen overrides of the
 * kit rows must use the shared token instead of widening a label column.
 */
export function labelGapViolations(css, tokensCss) {
  const tokens = readTokenMap(tokensCss);
  const limit = tokenPx(tokens, "--label-control-gap");
  if (limit === undefined) return [{ selector: ":root", property: "--label-control-gap", value: "missing", px: null }];
  const out = [];
  for (const { selector, declarations } of styleRules(css)) {
    if (!LABEL_GAP_SELECTOR.test(selector)) continue;
    for (const [property, value] of declarations) {
      if (property !== "gap" && property !== "column-gap") continue;
      const column = horizontalGapValue(property, value);
      const px = gapPx(column, tokens);
      if (px !== undefined && px > limit + 0.5) {
        out.push({ selector, property, value: column, px });
      }
    }
  }
  return out;
}

const BOX_INSET_FORMULA = "calc(var(--control-inset-sm) - var(--control-border-width))";
const BOX_INSET_LEADING_SELECTORS = new Map([
  [".sheet-filter-panel .dialog-text-input", [BOX_INSET_FORMULA, "calc(var(--control-inset-sm) + var(--chevron-slot) + var(--space-2) - var(--control-border-width))"]],
  [".cmd-input.cp-input", ["0", "calc(var(--control-inset-sm) + var(--chevron-slot) + var(--space-4))"]],
]);
const BOX_INSET_CLASSES = new Set([
  "dialog-input", "dialog-text-input", "dialog-select", "custom-select-trigger", "sb-select", "sb-size-input",
  "sb-ls-select", "pages-insp-size", "pages-insp-num", "eo-ribbon-time-input", "eo-ribbon-popup-input",
  "sheet-tab-edit", "board-style-select", "board-style-input", "sheet-pl-hf-input", "hwp-tc-input",
  "hwp-rc-count-field", "hwp-zoom-field", "hwp-nn-field", "hwp-unit-field", "hwp-zoom-input", "hwp-nn-input", "cp-input",
]);
const BOX_INSET_COMPOSITE = /^(?:\.eo-stepper\.eo-stepper|\.sb-size-group|\.sb-ls-group|\.hwp-rc-count-field|\.hwp-zoom-field|\.hwp-nn-field|\.hwp-unit-field)$/;
const BOX_INSET_INNER = /(?:\.eo-stepper\s*>\s*input|\.eo-stepper\s*>\s*\.dialog-unit|\.sb-size-group\s+\.sb-size-input|^\.sb-size-input$|\.sb-ls-group\s+(?:\.custom-select-trigger|input\.sb-ls-select)|^input\.sb-ls-select$|\.custom-select\.(?:dialog-select|sb-ls-select|sb-combo)|\.hwp-rc-count(?![-\w])|\.hwp-zoom-box\s+input|\.hwp-unit-box\s+input|\.hwp-nn-field\s+input|\.hwp-zoom-unit(?![-\w])|\.dialog-unit(?![-\w]))/;

/** Splits a CSS shorthand value at spaces outside parentheses. */
function splitBoxShorthand(value) {
  const parts = [];
  let part = "";
  let depth = 0;
  for (const ch of value) {
    if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    if (/\s/.test(ch) && depth === 0) {
      if (part) { parts.push(part); part = ""; }
      continue;
    }
    part += ch;
  }
  if (part) parts.push(part);
  return parts;
}

/** The left-side value of a `padding` shorthand, or undefined for an unknown form. */
function boxPaddingLeftValue(value) {
  const parts = splitBoxShorthand(value.replace(/!important/gi, "").trim());
  if (parts.length === 1) return parts[0];
  if (parts.length === 2) return parts[1];
  if (parts.length === 3) return parts[2];
  if (parts.length === 4) return parts[3];
  return undefined;
}

function boxInsetSelectorTargets(selector) {
  return splitTop(selector, ",").map((part) => part.trim().replaceAll(/\s+/g, " ")).filter(Boolean);
}

function boxInsetTargetIsBox(part) {
  const compound = selectorTargetCompound(part);
  if (compound.includes("::")) return false;
  if (/\.(?:board-chart-cell|base-cell-input|base-cell-select)(?![\w-])/.test(part)) return false;
  if (BOX_INSET_COMPOSITE.test(part)) return true;
  const tag = /^([a-zA-Z][\w-]*)/.exec(compound)?.[1]?.toLowerCase();
  if (tag === "input" && /\[type\s*=\s*["']?(?:checkbox|radio|color|file|hidden|range|button|submit|reset|image)\b/i.test(compound)) return false;
  if (tag && tag !== "option" && (BOX_TAGS.has(tag) || tag === "textarea")) return true;
  const classes = [...compound.matchAll(/\.([a-zA-Z_][\w-]*)/g)].map((m) => m[1]);
  return classes.some((name) => BOX_INSET_CLASSES.has(name));
}

/**
 * Box-control text-start inset rule (PD-952, extends PD-779): every box control uses the size-token inset
 * (`calc(var(--control-inset-sm) - var(--control-border-width))` inside its 1px border) instead of a per-screen
 * padding, zero padding belongs only to the inner field inside a shared wrapper, and leading-icon boxes use
 * their documented icon+text formula. Tokens must define sm = border + control padding, plus md and lg.
 */
export function boxInsetViolations(css, file = "", tokensCss = "", { requireRules = true } = {}) {
  const out = [];
  const note = (selector, property, reason) => out.push({ file, selector: selectorKey(selector.trim()), property, reason });
  if (requireRules && tokensCss) {
    const tokens = readTokenMap(tokensCss);
    const border = tokenPx(tokens, "--control-border-width");
    const paddingX = tokenPx(tokens, "--control-padding-x");
    const expected = { "--control-inset-sm": (border ?? 0) + (paddingX ?? 0), "--control-inset-md": 12, "--control-inset-lg": 16 };
    for (const [name, px] of Object.entries(expected)) {
      const actual = tokenPx(tokens, name);
      if (actual !== px) note(":root", name, `${name} must be ${px}px (got ${actual === undefined ? "missing" : `${actual}px`})`);
    }
    for (const [name, count] of [["--control-inset-sm", 1], ["--control-inset-md", 1], ["--control-inset-lg", 1]]) {
      if ([...tokens.keys()].filter((key) => key === name).length !== count) note(":root", name, `${name} is defined once in tokens.css`);
    }
  }
  for (const { selector, declarations } of styleRules(css)) {
    for (const [property, rawValue] of declarations) {
      if (property !== "padding" && property !== "padding-left" && property !== "padding-inline-start") continue;
      if (!["padding", "padding-left", "padding-inline-start"].includes(property)) continue;
      const value = rawValue.replace(/!important/gi, "").trim().replaceAll(/\s+/g, " ");
      const left = property === "padding" ? boxPaddingLeftValue(rawValue) : value;
      if (left === undefined) continue;
      for (const part of boxInsetSelectorTargets(selector)) {
        if (!boxInsetTargetIsBox(part)) continue;
        if (BOX_INSET_INNER.test(part)) {
          if (left !== "0") note(part, property, `inner field of a shared box keeps zero padding (got ${left})`);
          continue;
        }
        const allowLeading = BOX_INSET_LEADING_SELECTORS.get(part);
        if (allowLeading) {
          if (!allowLeading.includes(left)) note(part, property, `leading-icon field must use ${allowLeading.join(" or ")} (got ${left})`);
          continue;
        }
        if (left !== BOX_INSET_FORMULA) note(part, property, `box text inset must use ${BOX_INSET_FORMULA} (got ${left})`);
      }
    }
  }
  return out;
}

const BOX_WIDTH_SELECTOR = /\.dialog-input(?![\w-])|\.dialog-text-input(?![\w-])|\.dialog-select(?![\w-])|\.custom-select(?![\w-])|\.eo-stepper(?![\w-])|\.sb-size-group(?![\w-])|\.sb-ls-group(?![\w-])|\.sb-select(?![\w-])|\.sb-spacing-input(?![\w-])|\.pages-insp-size(?![\w-])|\.pages-insp-num(?![\w-])|\.eo-ribbon-time-input(?![\w-])|\.eo-ribbon-popup-input(?![\w-])|\.hwp-tc-input(?![\w-])|\.hwp-rc-count-field(?![\w-])|\.hwp-zoom-field(?![\w-])|\.hwp-nn-field(?![\w-])|\.hwp-unit-field(?![\w-])|#doc-ribbon-markup-wrap(?![\w-])/;
const BOX_WIDTH_SKIP_SELECTOR = /svg|::before|::after|\.custom-select-(?:menu|option|value|sizer|arrow|group|trigger)|\.eo-stepper-(?:button|buttons|input)|\.eo-stepper\s*>|native-select-hidden|::-webkit|dialog-swatch|color-host|chip|sample|preview|\.hwp-zoom-box input|\.hwp-unit-box input|\.hwp-nn-field input|\.hwp-rc-count(?!-field)|\.sb-size-input|\.dialog-checkbox/;
const SHARED_WIDTH_TOKENS = ["--control-width-sm", "--control-width-md", "--control-width-lg", "--control-width-xl", "--control-width-full"];

/**
 * Box-control width token guard (PD-1093, PD-994, PD-1127). The five width tokens (sm/md/lg/xl/full) are defined once in
 * tokens.css and mirrored in the HWP bundle; shared rules use them; no box-control rule keeps a literal px
 * width or a per-screen width token. A token whose resolved value matches the shared value (for example
 * --control-unit-width aliasing --control-width-sm) is accepted. Returns `[{ file, selector, property, reason }]`.
 */
export function buttonWidthViolations(css, file = "", tokensCss = "") {
  const out = [];
  const note = (selector, property, reason) => out.push({ file, selector: selectorKey(selector.trim()), property, reason });
  if (file === "tokens.css") {
    const tokens = readTokenMap(css);
    const expected = { "--button-width-sm": 64, "--button-width-md": 88, "--button-width-lg": 120, "--button-width-xl": 152 };
    for (const [name, value] of Object.entries(expected)) {
      const count = [...css.replaceAll(/\/\*[\s\S]*?\*\//g, "").matchAll(new RegExp(`${name}\\s*:`, "g"))].length;
      if (count !== 1) note(`:root`, name, `${name} must be defined once (found ${count})`);
      if (tokenPx(tokens, name) !== value) note(`:root`, name, `${name} must resolve to ${value}px`);
    }
    if (!/--button-width-full\s*:\s*100%\s*;/.test(css)) note(":root", "--button-width-full", "--button-width-full must be 100%");
    return out;
  }
  const tokenMap = tokensCss ? readTokenMap(tokensCss) : new Map();
  const buttonValues = new Set(["--button-width-sm", "--button-width-md", "--button-width-lg", "--button-width-xl"].map((name) => resolveToken(tokenMap, name)).filter(Boolean));
  const allowed = (value) => {
    const v = value.trim().replace(/\s*!important$/, "");
    if (/^(?:auto|0|100%|none|inherit|initial|unset)$/.test(v)) return true;
    if (/^var\(--button-width-(?:sm|md|lg|xl|full)\)$/.test(v)) return true;
    if (/^var\(--(?:[a-z0-9-]*(?:button|action|footer|tools)[a-z0-9-]*(?:width)?)\)$/.test(v)) {
      const token = /^var\(--([a-z0-9-]+)\)$/.exec(v)[1];
      const resolved = resolveToken(tokenMap, `--${token}`);
      return resolved !== undefined && !resolved.startsWith("var(");
    }
    if (/^calc\(/.test(v) && /var\(--button-width-(?:sm|md|lg|xl|full)\)/.test(v)) return true;
    return false;
  };
  for (const { selector, declarations } of styleRules(css)) {
    if (!/\.dialog-btn\b/.test(selector)) continue;
    if (/\.dialog-btn-group\b|\.slide-para-align-group\b|\.pages-insp-seg\b|\.ribbon-cust-symbol-list\b|\.print-preview-btn\b|\.ribbon-cust-move\b|\.doc-opt-order-move\b|\.doc-swatch\b|\.dialog-swatch\b|\.dialog-close\b|\.dialog-help\b/.test(selector)) continue;
    for (const [name, value] of declarations) {
      if (!["width", "min-width", "max-width", "flex", "flex-basis"].includes(name)) continue;
      if (/\d+px/.test(value.replace(/var\([^)]*\)/g, "")) && !allowed(value)) note(selector, name, `dialog button width must use a --button-width-* token (found ${value})`);
      else if (/(?:^|\s)var\(--[a-z0-9-]+\)/.test(value) && /^(?:width|min-width|max-width|flex|flex-basis)$/.test(name)) {
        const refs = [...value.matchAll(/var\(--([a-z0-9-]+)\)/g)].map((m) => `--${m[1]}`);
        for (const token of refs) {
          if (/^--(?:button-width|control-width|dialog-swatch-width|dialog-label-column)/.test(token)) continue;
          if (/(?:-button-width|-action-width)$/.test(token)) continue;
          if (buttonValues.size === 0) continue;
          note(selector, name, `dialog button width must use a --button-width-* token (found ${value})`);
          break;
        }
      }
    }
  }
  return out;
}

export function boxWidthViolations(css, file = "", tokensCss = "") {
  const out = [];
  const note = (selector, property, reason) => out.push({ file, selector: selectorKey(selector.trim()), property, reason });
  if (file === "tokens.css") {
    const tokens = readTokenMap(css);
    const expected = { "--control-width-sm": 88, "--control-width-md": 136, "--control-width-lg": 200, "--control-width-xl": 248, "--dialog-label-column": 125, "--dialog-swatch-width": 58 };
    for (const [name, value] of Object.entries(expected)) {
      const count = [...css.replaceAll(/\/\*[\s\S]*?\*\//g, "").matchAll(new RegExp(`${name}\\s*:`, "g"))].length;
      if (count !== 1) note(`:root`, name, `${name} must be defined once (found ${count})`);
      if (tokenPx(tokens, name) !== value) note(`:root`, name, `${name} must resolve to ${value}px`);
    }
    if (resolveToken(tokens, "--control-width-full") !== "100%") note(":root", "--control-width-full", "--control-width-full must be 100%");
    if (tokenPx(tokens, "--control-unit-width") !== tokenPx(tokens, "--control-width-sm")) note(":root", "--control-unit-width", "--control-unit-width must alias --control-width-sm");
    return out;
  }
  const tokenMap = tokensCss ? readTokenMap(tokensCss) : new Map();
  const sharedValues = new Set(SHARED_WIDTH_TOKENS.map((name) => resolveToken(tokenMap, name)).filter(Boolean));
  const sharedPx = new Set([...sharedValues].filter((v) => /^-?[\d.]+px$/.test(v)).map((v) => Number.parseFloat(v)));
  const valueAllowed = (value) => {
    const v = value.trim().replace(/\s*!important$/, "");
    if (/^var\(--control-width-(?:sm|md|lg|xl|full)\)$/.test(v)) return true;
    if (/^calc\(var\(--control-width-full\)/.test(v)) return true;
    if (/^calc\(.*\)$/.test(v) && /var\(--control-width-(?:sm|md|lg|xl|full)\)/.test(v)
      && /^[\d.\s+\-*/()%]+$/.test(v.slice(5, -1).replace(/var\(--[a-z0-9-]+\)/g, "0"))
      && [...v.matchAll(/var\(--([a-z0-9-]+)\)/g)].every((m) => /^--control-width-(?:sm|md|lg|xl|full)$/.test(`--${m[1]}`) || sharedValues.has(resolveToken(tokenMap, `--${m[1]}`)))) return true;
    if (/^var\(--([a-z0-9-]+)\)$/.test(v)) {
      const resolved = resolveToken(tokenMap, `--${/^var\(--([a-z0-9-]+)\)$/.exec(v)[1]}`);
      if (resolved && sharedValues.has(resolved)) return true;
      if (["--dialog-label-column", "--dialog-swatch-width", "--ribbon-home-size-width", "modal-slink-lookin-width"].includes(/^var\(--([a-z0-9-]+)\)$/.exec(v)[1])) return true;
      if (resolved && sharedPx.has(Number.parseFloat(resolved)) && /px$/.test(resolved)) return true;
    }
    if (/^(?:auto|0|100%|none)$/.test(v)) return true;
    if (/^(?:inherit|initial|unset)$/.test(v)) return true;
    return false;
  };
  for (const { selector, declarations } of styleRules(css)) {
    if (!BOX_WIDTH_SELECTOR.test(selector) || BOX_WIDTH_SKIP_SELECTOR.test(selector)) continue;
    for (const [name, value] of declarations) {
      if (name === "width" && !valueAllowed(value)) note(selector, "width", `box width must use a --control-width-* token (found ${value})`);
      if (name === "flex" || name === "flex-basis") {
        if (/\d+px/.test(value) || /var\(--[^)]*(?:width|col)[^)]*\)/.test(value)) {
          const tokenRefs = [...value.matchAll(/var\((--[a-z0-9-]+)\)/g)].map((m) => m[1]);
          const allShared = tokenRefs.length > 0 && tokenRefs.every((token) => {
            if (/^--control-width-(?:sm|md|lg|xl|full)$/.test(token)) return true;
            const resolved = resolveToken(tokenMap, token);
            return resolved !== undefined && [...sharedValues, "125px", "58px"].includes(resolved);
          });
          if (!allShared) note(selector, name, `box flex basis must use a --control-width-* token (found ${value})`);
        }
      }
    }
  }
  return out;
}
