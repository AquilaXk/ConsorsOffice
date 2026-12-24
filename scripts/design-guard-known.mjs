// What the static design guard (design-guard.mjs, scripts/test-design-guard.mjs) found in the tree on the day each rule
// was introduced. These lists only shrink: a fix removes its line (the test fails on a line that no longer breaks the rule)
// and the matching count in test-design-guard.mjs goes down with it. A new entry is not a fix. Use the tokens of tokens.css,
// the classes of the kit list in docs/design-system.md, and an icon of ui/icons.js instead.

/** Dialog and control rules with a literal px in height, min-height, font-size, line-height, gap or padding, per stylesheet (selector, cut at 110 characters). */
export const KNOWN_SIZE_VIOLATIONS = {};

/** CSS written inside scripts with a literal px in those properties, per script. None yet. */
export const KNOWN_SCRIPT_SIZE_VIOLATIONS = {};

/** Arrows drawn from text glyphs (not the `▾` of the standard), as `file -> glyph -> count`. Each is an icon of ui/icons.js or a plain word in waiting. */
export const KNOWN_GLYPH_ARROWS = {};

/** Control-like classes inside dialogs that predate the kit list (docs/design-system.md). A new one belongs in the kit list, with a PD, or is a kit class. */
export const KNOWN_WIDGET_CLASSES = [];

// Legacy rows of this base tree, waiting for the control anatomy (linear chevrons, one size tuple), box alignment and
// ribbon caret changes. They are explicit so each disappears in the same change that fixes the rule.

/** Box rules that centre text outside CENTER_BOX_EXCEPTIONS, per stylesheet (selector, cut at 110 characters). */
export const KNOWN_CENTERED_BOXES = {
  "shell.css": [
    "#sheet-tc-other-char",
    ".eo-home-doc-font .sb-size-group .sb-size-input, #app[data-eo-ribbon-chrome=\"true\"][data-module=\"SLIDE\"][data-…",
  ],
  "styles.css": [".sb-size-input", ".cell-ref"],
  "toolbar.css": ["input.sb-ls-select"],
};

/** Rules drawing arrows with a filled triangle mask or a zero-box border triangle, per stylesheet (selector, cut at 110 characters). */
export const KNOWN_TRIANGLE_MASKS = {
  "shell.css": [".eo-home-strip-arrow"],
  "toolbar.css": [":root"],
  "apps/hwp-studio/src/eo-overrides.css": [":root"],
};

/** Caret rules with a negative offset or a scale shrink, per stylesheet (selector, cut at 110 characters). */
export const KNOWN_CARET_OFFSETS = {
  "shell.css": [
    ".eo-home-sheet-icon-btn .eo-ribbon-caret",
    ".eo-home-sheet-font .eo-home-format-btn .eo-ribbon-caret",
    ".eo-home-sheet-quick .eo-home-inline-caret",
    "#app[data-eo-ribbon-chrome=\"true\"][data-module=\"DOC\"][data-eo-ribbon-tab=\"home\"] #icon-toolbar .eo-home-icon-b…",
    "#app[data-eo-ribbon-chrome=\"true\"][data-module=\"DOC\"][data-eo-ribbon-tab=\"home\"] #icon-toolbar .eo-home-doc-pa…",
    "#eo-ribbon-tab-body .eo-ribbon-btn-multiline > .eo-ribbon-btn-caret, #eo-ribbon-tab-body .eo-ribbon-btn-multil…",
  ],
};
