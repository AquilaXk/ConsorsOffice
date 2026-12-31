import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { boxWidthViolations } from "./design-guard.mjs";
import { designDocViolations, readTokenMap, tokenPx } from "./design-tokens.mjs";
import { COMBO_XL_EXCEPTIONS, FULL_WIDTH_ALLOWLIST, MAX_TOKEN_CONTENT_RATIO, analyzeBoxWidths, boxWidthException, collectBoxWidths, comboXlExceptionEntry, fullWidthAllowlistEntry, measuredWidthClass, summarizeBoxWidths } from "./webkit-dom/box-width.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";

// Box-control width token contract (PD-1093, extends PD-779): number/unit/stepper fields take the short
// token, combos the medium token, and names/long text the full token. Box start/end lines and the label
// column align inside one dialog. Static CSS guard plus WebKit runtime measurement guard.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI_DIR = path.join(REPO, "crates/consorsoffice-app/ui");
const ui = (name) => readText(path.join(UI_DIR, name));
const hwp = (rel) => readText(path.join(REPO, "apps/hwp-studio/src", rel));
const TOKENS = ui("tokens.css");
const DESIGN_SYSTEM = readText(path.join(REPO, "docs/design-system.md"));
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));

const CSS_FILES = [
  ["shell.css", ui("shell.css")],
  ["toolbar.css", ui("toolbar.css")],
  ["styles.css", ui("styles.css")],
  ["base.css", ui("base.css")],
  ["board.css", ui("board.css")],
  ["copilot.css", ui("copilot.css")],
  ["content.css", ui("content.css")],
  ["HWP eo-overrides.css", hwp("eo-overrides.css")],
  ["HWP modal-dialogs.css", hwp("styles/modal-dialogs.css")],
  ["HWP custom-select.css", hwp("styles/custom-select.css")],
];

test("PD-1093 width tokens are defined once per bundle and documented in PD-779", () => {
  const tokens = readTokenMap(TOKENS);
  assert.equal(tokenPx(tokens, "--control-width-sm"), 88);
  assert.equal(tokenPx(tokens, "--control-width-md"), 136);
  assert.equal(tokens.get("--control-width-full"), "100%");
  assert.equal(tokenPx(tokens, "--dialog-label-column"), 125);
  assert.equal(tokenPx(tokens, "--dialog-label-column") + tokenPx(tokens, "--label-control-gap"), 133, "label column + gap 133 CSS px closes the reference capture measurement");
  assert.equal(tokenPx(tokens, "--dialog-swatch-width"), 58);
  assert.equal(tokenPx(tokens, "--control-unit-width"), tokenPx(tokens, "--control-width-sm"));
  assert.match(TOKENS, /PD-1093/);
  assert.deepEqual(boxWidthViolations(TOKENS, "tokens.css", TOKENS), []);
  const hwpHref = hwp("eo-overrides.css");
  for (const [name, value] of [["--control-width-sm", "88px"], ["--control-width-md", "136px"], ["--control-width-full", "100%"], ["--dialog-label-column", "125px"], ["--dialog-swatch-width", "58px"]]) {
    assert.match(hwpHref, new RegExp(`${name}:\\s*${value};`), `HWP mirrors ${name}`);
  }
  assert.match(DESIGN_SYSTEM, /PD-1093/);
  assert.match(DESIGN_SYSTEM, /\| `--control-width-sm` \| 88px \|/);
  assert.match(DESIGN_SYSTEM, /\| `--control-width-md` \| 136px \|/);
  assert.match(DESIGN_SYSTEM, /\| `--control-width-full` \| 100% \|/);
  assert.match(DESIGN_SYSTEM, /\| 라벨 열 너비\(상자 시작까지\) \| `--dialog-label-column` `--label-control-gap` \| 125px \|/);
  assert.deepEqual(designDocViolations(DESIGN_SYSTEM, TOKENS), []);
});

test("shared CSS encodes the width tokens; no box-control rule uses a literal or per-screen width", () => {
  for (const [name, css] of CSS_FILES) {
    assert.deepEqual(boxWidthViolations(css, name, TOKENS), [], `${name}: box width token deviation`);
  }
  const shell = ui("shell.css");
  assert.match(shell, /\.tool-dialog \.dialog-input \{[^}]*width: var\(--control-width-sm\);/);
  assert.match(shell, /\.tool-dialog \.dialog-text-input \{[^}]*width: var\(--control-width-full\);/);
  assert.match(shell, /\.tool-dialog \.custom-select\.dialog-select \{[^}]*width: var\(--control-width-md\);/);
  assert.match(shell, /\.tool-dialog \.dialog-row > \.dialog-label:first-child \{[^}]*width: var\(--dialog-label-column\);/);
  assert.match(shell, /\.eo-stepper\.eo-stepper \{[^}]*width: var\(--control-width-sm\);/);
  assert.match(ui("toolbar.css"), /\.custom-select \{[^}]*width: var\(--control-width-md\);/);
  assert.match(hwp("styles/modal-dialogs.css"), /\.hwp-tc-input \{[^}]*width: var\(--control-width-sm\) !important;/);
  assert.match(hwp("styles/modal-dialogs.css"), /\.hwp-zoom-field \{[^}]*width: var\(--control-width-sm\);/);
  assert.match(hwp("styles/modal-dialogs.css"), /\.hwp-nn-field \{[^}]*width: var\(--control-width-sm\);/);
  assert.match(hwp("styles/modal-dialogs.css"), /\.hwp-rc-count-field \{[^}]*width: var\(--control-width-sm\);/);
  // Negative guards: literal px and old per-screen token width are refused.
  const literal = ".tool-dialog .dialog-input { width: 72px; }";
  assert.ok(boxWidthViolations(literal, "negative.css", TOKENS).some((v) => v.selector === ".tool-dialog .dialog-input" && v.property === "width"));
  const screenToken = "#doc-note-dialog .custom-select { width: var(--modal-nt-control-width); }";
  assert.ok(boxWidthViolations(screenToken, "negative.css", TOKENS).some((v) => v.selector.includes("#doc-note-dialog")));
  const flexPx = ".tool-dialog .eo-stepper { flex: 0 0 72px; }";
  assert.ok(boxWidthViolations(flexPx, "negative.css", TOKENS).some((v) => v.property === "flex"));
  const badTokens = TOKENS.replace("--control-width-md: 136px;", "--control-width-md: 140px;");
  assert.ok(boxWidthViolations(badTokens, "tokens.css", badTokens).some((v) => v.property === "--control-width-md"));
});

const box = (overrides = {}) => ({
  name: "span.eo-stepper#x",
  kind: "eo-stepper",
  classes: ["eo-stepper", "dialog-input"],
  box: { left: 100, right: 188, top: 40, bottom: 64, width: 88, height: 24 },
  fillGap: 80, leftInset: 0, trailing: false,
  inGrid: false, iconOnly: false, leadingIcon: null, colorChip: false,
  label: null,
  ...overrides,
});

test("runtime analyzer accepts the token widths, aligned columns and documented exceptions", () => {
  const tokens = { sm: 88, md: 136, full: "100%" };
  const combo = box({ name: "button.combo", kind: "custom-select", classes: ["custom-select-trigger"], width: 136, box: { left: 100, right: 236, top: 40, bottom: 64, width: 136, height: 24 }, label: { name: "label", text: "가", relation: "beside", gap: 8, left: 50, right: 92 } });
  const stepper = box({ name: "span.eo-stepper#y", label: { name: "label2", text: "나", relation: "beside", gap: 8, left: 50, right: 92 } });
  assert.deepEqual(analyzeBoxWidths("dialog", [combo, stepper], tokens), []);
  const text = box({ name: "input.text", controlId: "#doc-prop-comments", kind: "input", classes: ["dialog-text-input"], width: 300, box: { left: 100, right: 400, top: 40, bottom: 64, width: 300, height: 24 }, fillGap: 0, leftInset: 0 });
  assert.equal(fullWidthAllowlistEntry(text)?.reason, "문서 설명(긴 텍스트)");
  assert.deepEqual(analyzeBoxWidths("dialog", [text], tokens), []);
  assert.equal(measuredWidthClass(stepper, tokens), "sm");
  assert.equal(measuredWidthClass(combo, tokens), "md");
  assert.equal(measuredWidthClass(text, tokens), "full");
  for (const [item, category] of [
    [box({ inGrid: true, box: { ...box().box, width: 480 }, fillGap: null }), "grid-cell"],
    [box({ colorChip: true, kind: "color-chip", box: { ...box().box, width: 58 } }), "color-chip"],
    [box({ leadingIcon: { name: "icon", left: 110, right: 124, inset: 10, width: 14 }, width: 136, box: { ...box().box, width: 136 } }), "leading-icon"],
    [box({ iconOnly: true, kind: "custom-select", box: { ...box().box, width: 159 } }), "icon-preview"],
  ]) {
    assert.equal(boxWidthException(item).category, category);
    assert.deepEqual(analyzeBoxWidths("dialog", [item], tokens), []);
  }
  const summary = summarizeBoxWidths([{ theme: "light", module: "DOC", screen: "s", scope: "d", items: [combo, stepper, text], violations: [] }], tokens);
  assert.deepEqual(summary.byClass, { sm: 1, md: 1, full: 1, other: 0 });
  assert.equal(summary.maxStartSpread, 0);
  assert.equal(summary.maxEndSpread, 0);
});

test("runtime analyzer names each width and alignment violation", () => {
  const tokens = { sm: 88, md: 136, full: "100%" };
  const rules = (items) => analyzeBoxWidths("dlg", items, tokens).map((v) => v.rule);
  assert.ok(rules([box({ box: { ...box().box, width: 72, right: 172 }, fillGap: 10 })]).includes("token"), "literal width outside tokens is refused");
  assert.ok(rules([box({ name: "combo", kind: "custom-select", classes: ["custom-select-trigger"], box: { ...box().box, width: 200, right: 300 }, fillGap: 20 })]).includes("token"), "off-token combo width is refused");
  const a = box({ name: "a", box: { left: 100, right: 188, top: 40, bottom: 64, width: 88, height: 24 } });
  const b = box({ name: "b", box: { left: 106, right: 194, top: 80, bottom: 104, width: 88, height: 24 } });
  assert.ok(rules([a, b]).includes("align-start"), "stacked start-line drift is refused");
  const c = box({ name: "c", box: { left: 106, right: 194, top: 80, bottom: 104, width: 88, height: 24 } });
  assert.ok(rules([a, c]).includes("align-end"), "same-token end-line drift is refused");
  const l1 = box({ name: "l1", label: { name: "l", text: "x", relation: "beside", gap: 8, left: 40, right: 92 } });
  const l2 = box({ name: "l2", box: { left: 100, right: 188, top: 80, bottom: 104, width: 88, height: 24 }, label: { name: "l", text: "y", relation: "beside", gap: 8, left: 40, right: 90 } });
  assert.ok(rules([l1, l2]).includes("label-column"), "label column right-edge drift is refused");
  const input = box({ name: "input", kind: "input", classes: ["dialog-text-input"], box: { ...box().box, width: 136, right: 236 }, fillGap: 30, trailing: true });
  assert.deepEqual(rules([input]), [], "text input may take a width token (PD-1186)");
  const unallowlistedFull = box({ name: "input.free", kind: "input", classes: ["dialog-text-input"], box: { ...box().box, width: 300, right: 400 }, fillGap: 0, trailing: true });
  assert.ok(rules([unallowlistedFull]).includes("full-abuse"), "full width outside the name/long-text allowlist is refused");
  const fullCombo = box({ name: "button[data-select-id=\"combo\"]", kind: "custom-select", classes: ["custom-select-trigger"], box: { ...box().box, width: 300, right: 400 }, fillGap: 0, trailing: true });
  assert.ok(rules([fullCombo]).includes("full-abuse"), "full-width combo is refused");
  assert.ok(rules([fullCombo]).includes("class"), "combo width class full is refused");
  assert.ok(FULL_WIDTH_ALLOWLIST.length > 0 && FULL_WIDTH_ALLOWLIST.every((entry) => typeof entry.id === "string" && entry.id && typeof entry.reason === "string" && entry.reason), "every full-width allowlist entry carries an id and reason");
  assert.equal(new Set(FULL_WIDTH_ALLOWLIST.map((entry) => entry.id)).size, FULL_WIDTH_ALLOWLIST.length, "full-width allowlist ids are unique");
});


test("PD-1187: full width is allowed for long text, paths, URLs and name/title fields", () => {
  const ids = new Set(FULL_WIDTH_ALLOWLIST.map((entry) => entry.id));
  for (const kept of ["#doc-prop-comments", "#doc-link-address", "#doc-opt-save-local-path", "#formula-input", "#doc-image-alt", "#doc-comment-input", "#hyperlink-uri", "#doc-info-description"]) {
    assert.ok(ids.has(kept), `${kept} remains an allowlisted long-text field`);
  }
  for (const restored of ["#doc-opt-user-name", "#sheet-opt-user-name", "#slide-opt-user-name", "#doc-prop-title", "#doc-prop-subject", "#doc-prop-author", "#doc-prop-keywords", "#doc-bm-name", "#doc-st-name", "#doc-info-title", "#doc-info-subject", "#base-field-name", "#board-chart-title", "aria:파일 이름", "aria:파일 이름만 미리 보기", "input.bm-name-input", "input.field-edit-input"]) {
    assert.ok(ids.has(restored), `${restored} is an allowlisted name/title field that spans the field column`);
  }
  assert.equal(FULL_WIDTH_ALLOWLIST.length, 130, "the reference-measured allowlist carries 130 name, title and long-text entries");
  const tokens = { sm: 88, md: 136, lg: 200, xl: 248, full: "100%" };
  const userName = box({ name: "input#doc-opt-user-name.dialog-text-input", controlId: "#doc-opt-user-name", kind: "input", classes: ["dialog-text-input"], box: { ...box().box, width: 300, right: 400 }, fillGap: 0, leftInset: 0 });
  assert.deepEqual(analyzeBoxWidths("dialog", [userName], tokens), [], "user name spans the field column like the reference capture");
  const propTitle = box({ name: "input#doc-prop-title.dialog-text-input", controlId: "#doc-prop-title", kind: "input", classes: ["dialog-text-input"], box: { ...box().box, width: 272, right: 400 }, fillGap: 0, leftInset: 0, contentWidth: 400 });
  assert.deepEqual(analyzeBoxWidths("dialog", [propTitle], tokens), [], "document title full width matches the reference properties dialog (272px in 371px)");
  const free = box({ name: "input#free-field.dialog-text-input", controlId: "#free-field", kind: "input", classes: ["dialog-text-input"], box: { ...box().box, width: 300, right: 400 }, fillGap: 0, leftInset: 0 });
  assert.ok(analyzeBoxWidths("dialog", [free], tokens).some((v) => v.rule === "full-abuse"), "full width outside the allowlist is still refused");
});

test("PD-1187: combos default to md, need measured longest choices for lg, and document xl exceptions", () => {
  const tokens = { sm: 88, md: 136, lg: 200, xl: 248, full: "100%" };
  const combo = (overrides = {}) => box({
    name: "button[data-select-id=\"combo\"].custom-select-trigger",
    controlId: "#combo",
    kind: "custom-select",
    classes: ["custom-select-trigger"],
    box: { ...box().box, width: 136, right: 236 },
    fillGap: 20,
    comboNeed: { longest: "짧은 값", textWidth: 40, requiredWidth: 120, optionCount: 2, comboBoxWidth: 136 },
    label: null,
    ...overrides,
  });
  const rules = (items) => analyzeBoxWidths("dlg", items, tokens).map((v) => v.rule);
  assert.deepEqual(rules([combo()]), [], "md combo that fits its longest choice passes");
  assert.ok(rules([combo({ box: { ...box().box, width: 88, right: 188 } })]).includes("combo-width"), "sm combo is refused: default md");
  const longNeed = { longest: "긴 선택지", textWidth: 120, requiredWidth: 160, optionCount: 2, comboBoxWidth: 200 };
  assert.deepEqual(rules([combo({ box: { ...box().box, width: 200, right: 300 }, comboNeed: longNeed })]), [], "lg combo justified by measured longest choice");
  assert.ok(rules([combo({ box: { ...box().box, width: 200, right: 300 }, comboNeed: { longest: "짧은 값", textWidth: 40, requiredWidth: 120, optionCount: 2, comboBoxWidth: 200 } })]).includes("combo-overwidth"), "lg without measured need is refused");
  assert.ok(rules([combo({ comboNeed: { longest: "긴 선택지", textWidth: 120, requiredWidth: 160, optionCount: 2, comboBoxWidth: 136 } })]).includes("combo-clip"), "md that clips its longest choice is refused");
  const xlNeed = { longest: "진한 빨강 텍스트가 있는 연한 빨강 채우기", textWidth: 200, requiredWidth: 235, optionCount: 2, comboBoxWidth: 248 };
  const xlCombo = combo({ name: "button[data-select-id=\"sheet-cfq-format-select\"].custom-select-trigger", controlId: "#sheet-cfq-format-select", box: { ...box().box, width: 248, right: 348 }, comboNeed: xlNeed });
  assert.deepEqual(rules([xlCombo]), [], "xl combo listed in COMBO_XL_EXCEPTIONS with measured need passes");
  assert.equal(COMBO_XL_EXCEPTIONS.length, 12, "the re-verified xl combo list keeps the 12 measured exceptions");
  assert.ok(COMBO_XL_EXCEPTIONS.every((entry) => entry.id && entry.reason && entry.longestChoice && entry.requiredWidth > 200), "every xl combo exception carries a reason and measurement above lg");
  assert.ok(comboXlExceptionEntry(xlCombo));
  assert.ok(rules([combo({ name: "button[data-select-id=\"sheet-cfq-format-select\"].custom-select-trigger", controlId: "#sheet-cfq-format-select", box: { ...box().box, width: 248, right: 348 }, comboNeed: { ...xlNeed, longest: "다른 선택지" } })]).includes("combo-xl-exception"), "an xl exception whose documented longest choice differs from the measured one is refused");
  const xlUnlisted = combo({ name: "button[data-select-id=\"other\"].custom-select-trigger", controlId: "#other", box: { ...box().box, width: 248, right: 348 }, comboNeed: xlNeed });
  assert.ok(rules([xlUnlisted]).includes("combo-xl-exception"), "xl combo without a documented exception is refused");
  assert.ok(rules([combo({ box: { ...box().box, width: 248, right: 348 }, comboNeed: { longest: "중간", textWidth: 120, requiredWidth: 160, optionCount: 2, comboBoxWidth: 248 } })]).some((rule) => rule === "combo-overwidth"), "xl whose choice fits lg is refused");
});

test("PD-1187: a token box wider than the dialog content ratio is refused", () => {
  const tokens = { sm: 88, md: 136, lg: 200, xl: 248, full: "100%" };
  assert.equal(MAX_TOKEN_CONTENT_RATIO, 0.60);
  const wide = box({ name: "input#wide.dialog-text-input", controlId: "#wide", kind: "input", classes: ["dialog-text-input"], box: { ...box().box, width: 200, right: 300 }, fillGap: 66, leftInset: 0, contentWidth: 280 });
  const violations = analyzeBoxWidths("dlg", [wide], tokens);
  assert.ok(violations.some((v) => v.rule === "row-dominance" && /71\.4%/.test(v.message)), "200px in 280px content is refused even though it is a token");
  const fits = { ...wide, contentWidth: 412 };
  assert.deepEqual(analyzeBoxWidths("dlg", [fits], tokens), [], "200px in 412px content passes");
  const comboOver = box({ name: "button[data-select-id=\"combo\"].custom-select-trigger", controlId: "#combo", kind: "custom-select", classes: ["custom-select-trigger"], box: { ...box().box, width: 248, right: 348 }, fillGap: 20, comboNeed: { longest: "긴 선택지", textWidth: 200, requiredWidth: 235, optionCount: 2, comboBoxWidth: 248 }, contentWidth: 400 });
  assert.ok(analyzeBoxWidths("dlg", [comboOver], tokens).some((v) => v.rule === "row-dominance" && /62%/.test(v.message)), "a 248px combo in 400px content dominates the row and is refused");
  const numericOver = box({ name: "span.eo-stepper#n", kind: "eo-stepper", classes: ["eo-stepper", "dialog-input"], box: { ...box().box, width: 88, right: 188 }, fillGap: 40, contentWidth: 140 });
  assert.ok(analyzeBoxWidths("dlg", [numericOver], tokens).some((v) => v.rule === "row-dominance"), "a numeric stepper in 140px content dominates the row and is refused");
});

test("dialog layout, gallery and the full audit run the box width analyzer", () => {
  const layout = readText(path.join(REPO, "scripts/webkit-dom/dialog-layout.mjs"));
  const gallery = readText(path.join(REPO, "scripts/webkit-dom/control-gallery.mjs"));
  const audit = readText(path.join(REPO, "scripts/webkit-dom/audit-box-width.mjs"));
  const boxWidth = readText(path.join(REPO, "scripts/webkit-dom/box-width.mjs"));
  assert.match(layout, /collectBoxWidths/);
  assert.match(layout, /analyzeBoxWidths/);
  assert.match(gallery, /collectBoxWidths/);
  assert.match(gallery, /analyzeBoxWidths/);
  assert.match(boxWidth, /PD-1093/);
  assert.match(audit, /collectBoxWidths/);
  assert.match(audit, /analyzeBoxWidths/);
  assert.match(audit, /box-width\.mjs/);
  assert.ok(fs.existsSync(path.join(REPO, "scripts/webkit-dom/audit-box-width.mjs")));
  assert.ok(typeof collectBoxWidths === "function");
});

test("PD-1093 policy, PD-779 rule, weights and vacant numbers are registered", () => {
  assert.match(POLICY, /^## PD-1093: .*너비/m);
  assert.match(POLICY, /- \*\*Decision \(`PD-1093`\)\*\*/);
  assert.match(POLICY, /scripts\/test-webui-box-width-token-pd1093\.mjs/);
  assert.match(POLICY, /scripts\/webkit-dom\/audit-box-width\.mjs/);
  const section779 = POLICY.slice(POLICY.indexOf("## PD-779:"), POLICY.indexOf("## PD-780:"));
  assert.match(section779, /PD-1093/);
  assert.match(section779, /--control-width-sm/);
  assert.match(section779, /272×56 raw px/);
  assert.match(section779, /136×28 CSS px/);
  assert.match(section779, /125px/);
  assert.ok(Number.isFinite(WEIGHTS["test-webui-box-width-token-pd1093.mjs"]) && WEIGHTS["test-webui-box-width-token-pd1093.mjs"] >= 1);
  for (const reserved of [966, 968]) assert.ok(KNOWN_VACANT_PD_NUMBERS.has(reserved), `PD-${reserved} remains reserved vacant`);
  for (const used of [953, 954, 955, 956, 957, 958, 959, 960, 961, 962]) assert.equal(KNOWN_VACANT_PD_NUMBERS.has(used), false, `PD-${used} is used, not vacant`);
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1093), false, "PD-1093 is used, not vacant");
});
