import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { boxInsetViolations } from "./design-guard.mjs";
import { designDocViolations, readTokenMap, tokenPx } from "./design-tokens.mjs";
import { analyzeBoxInsets, boxInsetException } from "./webkit-dom/box-inset.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";

// Box-control text-start inset contract (PD-952, extends PD-779): every text-bearing box control starts
// its left-aligned text at the inset of its height size token (--control-inset-sm/md/lg, measured from the
// outer left border). Documented exceptions are table/grid cell editors (including right-aligned numeric
// columns), boxes with an inline leading icon, and icon-preview combos; static and WebKit runtime guards
// reject per-screen paddings and inset drift.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI_DIR = path.join(REPO, "crates/consorsoffice-app/ui");
const ui = (name) => readText(path.join(UI_DIR, name));
const hwp = (rel) => readText(path.join(REPO, "apps/hwp-studio/src", rel));
const TOKENS = ui("tokens.css");
const HWP_OVERRIDES = hwp("eo-overrides.css");
const DESIGN_SYSTEM = readText(path.join(REPO, "docs/design-system.md"));
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));
const FORMULA = "calc(var(--control-inset-sm) - var(--control-border-width))";

const CSS_FILES = [
  ["styles.css", ui("styles.css")],
  ["shell.css", ui("shell.css")],
  ["toolbar.css", ui("toolbar.css")],
  ["base.css", ui("base.css")],
  ["board.css", ui("board.css")],
  ["content.css", ui("content.css")],
  ["copilot.css", ui("copilot.css")],
  ["HWP eo-overrides.css", HWP_OVERRIDES],
  ["HWP custom-select.css", hwp("styles/custom-select.css")],
  ["HWP modal-dialogs.css", hwp("styles/modal-dialogs.css")],
];

test("PD-952 inset tokens are defined once per size token in main and HWP CSS", () => {
  const tokens = readTokenMap(TOKENS);
  assert.equal(tokenPx(tokens, "--control-inset-sm"), 10);
  assert.equal(tokenPx(tokens, "--control-inset-md"), 12);
  assert.equal(tokenPx(tokens, "--control-inset-lg"), 16);
  assert.equal(tokenPx(tokens, "--control-inset-sm"), tokenPx(tokens, "--control-border-width") + tokenPx(tokens, "--control-padding-x"));
  assert.match(TOKENS, /PD-952/);
  for (const name of ["--control-inset-sm", "--control-inset-md", "--control-inset-lg"]) {
    assert.equal([...TOKENS.matchAll(new RegExp(`${name}\\s*:`, "g"))].length, 1, `tokens.css defines ${name} once`);
    assert.match(HWP_OVERRIDES, new RegExp(`${name}:\\s*\\d+px;`), `HWP eo-overrides.css mirrors ${name}`);
  }
  assert.equal(TOKENS.includes("--border-line-picker-padding-left"), false, "obsolete per-control picker padding token is removed");
  assert.match(DESIGN_SYSTEM, /PD-952/);
  assert.match(DESIGN_SYSTEM, /\| 상자 컨트롤 글자 시작 인셋\(테두리 바깥 왼쪽부터\) \| `--control-inset-sm` `--control-inset-md` `--control-inset-lg` \| 10px \/ 12px \/ 16px \|/);
  assert.match(DESIGN_SYSTEM, /`scripts\/webkit-dom\/box-inset\.mjs`/);
  assert.match(DESIGN_SYSTEM, /`scripts\/webkit-dom\/audit-box-inset\.mjs`/);
  assert.deepEqual(designDocViolations(DESIGN_SYSTEM, TOKENS), []);
});

test("shared box rules use the size-token inset and static CSS guard rejects drift", () => {
  assert.deepEqual(boxInsetViolations(TOKENS, "tokens.css", TOKENS), []);
  for (const [name, css] of CSS_FILES) {
    assert.deepEqual(boxInsetViolations(css, name, "", { requireRules: false }), [], `${name}: box inset padding deviation`);
  }
  for (const [name, css] of CSS_FILES.slice(0, 7)) {
    assert.deepEqual(boxInsetViolations(css, name, TOKENS, { requireRules: false }), [], `${name}: box inset padding deviation with tokens`);
  }
  assert.match(ui("shell.css"), /\.eo-stepper\.eo-stepper \{[^}]*padding: 0 0 0 calc\(var\(--control-inset-sm\) - var\(--control-border-width\)\);/);
  assert.match(ui("toolbar.css"), /\.custom-select-trigger \{[^}]*padding: 0 var\(--picker-padding-end\) 0 calc\(var\(--control-inset-sm\) - var\(--control-border-width\)\);/);
  assert.match(ui("toolbar.css"), /\.sb-size-group \{[^}]*padding: 0 0 0 calc\(var\(--control-inset-sm\) - var\(--control-border-width\)\);/);
  assert.match(ui("shell.css"), /\.sheet-filter-panel \.dialog-text-input \{ width: var\(--control-width-full\); padding-left: calc\(var\(--control-inset-sm\) \+ var\(--chevron-slot\) \+ var\(--space-2\) - var\(--control-border-width\)\); \}/);
  assert.match(hwp("styles/modal-dialogs.css"), /\.hwp-tc-input \{[^}]*padding: 0 calc\(var\(--stepper-width\) \+ var\(--space-2\)\) 0 calc\(var\(--control-inset-sm\) - var\(--control-border-width\)\) !important;/);
  assert.match(HWP_OVERRIDES, /input\[type="number"\]\.dialog-input \{[^}]*padding-inline-start: calc\(var\(--control-inset-sm\) - var\(--control-border-width\)\) !important;/);
  assert.match(HWP_OVERRIDES, /\.dialog-wrap input\[type="text"\]\.dialog-input,[\s\S]*?padding: 0 var\(--control-padding-x\) 0 calc\(var\(--control-inset-sm\) - var\(--control-border-width\)\);/);
  assert.equal(ui("shell.css").includes("var(--space-2);\n  border: var(--control-border-width) solid var(--color-border-input);"), false, "stepper box does not keep the old 4px inset");

  const oldStepper = ".eo-stepper.eo-stepper { padding: 0 0 0 var(--space-2); }";
  assert.ok(boxInsetViolations(oldStepper, "negative.css", "", { requireRules: false }).some((v) => v.selector === ".eo-stepper.eo-stepper" && v.property === "padding"));
  const perScreen = "#doc-paragraph-dialog .dialog-input { padding-left: 4px; }";
  assert.ok(boxInsetViolations(perScreen, "negative.css", "", { requireRules: false }).some((v) => v.selector === "#doc-paragraph-dialog .dialog-input"));
  const badLeading = ".sheet-filter-panel .dialog-text-input { padding-left: var(--space-12); }";
  assert.ok(boxInsetViolations(badLeading, "negative.css", "", { requireRules: false }).some((v) => v.selector === ".sheet-filter-panel .dialog-text-input"));
  const innerPadding = '.eo-stepper > input[type="number"].eo-stepper-input.eo-stepper-input { padding: 0 4px; }';
  assert.ok(boxInsetViolations(innerPadding, "negative.css", "", { requireRules: false }).some((v) => /inner field/.test(v.reason)));
  const wrongToken = TOKENS.replace("--control-inset-sm: 10px;", "--control-inset-sm: 9px;");
  assert.ok(boxInsetViolations(TOKENS, "tokens.css", wrongToken).some((v) => v.property === "--control-inset-sm"));
  const missingToken = TOKENS.replace("  --control-inset-lg: 16px;\n", "");
  assert.ok(boxInsetViolations(TOKENS, "tokens.css", missingToken).some((v) => v.property === "--control-inset-lg"));
});

const box = (overrides = {}) => ({
  name: "span.eo-stepper#x",
  kind: "eo-stepper",
  box: { left: 100, right: 188, top: 40, bottom: 64, width: 88, height: 24 },
  inset: 10,
  start: 110,
  textAlign: "left",
  textFound: true,
  iconOnly: false,
  text: null,
  leadingIcon: null,
  overflow: 0,
  textOverflow: 0,
  combo: null,
  inGrid: false,
  ...overrides,
});

test("runtime analyzer accepts the inset token per size and names each drift", () => {
  const tokens = { sm: 10, md: 12, lg: 16 };
  assert.deepEqual(analyzeBoxInsets("dialog", [box()], tokens), []);
  assert.deepEqual(analyzeBoxInsets("dialog", [box({ box: { ...box().box, height: 28 }, inset: 12 })], tokens), []);
  assert.deepEqual(analyzeBoxInsets("dialog", [box({ box: { ...box().box, height: 32 }, inset: 16 })], tokens), []);
  const rules = (item) => analyzeBoxInsets("dialog", [item], tokens).map((v) => v.rule);
  assert.ok(rules(box({ inset: 6 })).includes("inset"), "narrower value inset is refused");
  assert.ok(rules(box({ inset: 12 })).includes("inset"), "wider value inset is refused");
  assert.ok(rules(box({ box: { ...box().box, height: 30 } })).includes("size-token"), "unknown height is refused");
  assert.ok(rules(box({ textAlign: "right" })).includes("align"), "a right-aligned non-grid box is refused");
  assert.ok(rules(box({ overflow: 5 })).includes("overflow"), "content overflow is refused");
  assert.ok(rules(box({ textOverflow: 4 })).includes("text-overflow"), "text past the box right border is refused");
  assert.ok(rules(box({ combo: { arrowCount: 2, upChevrons: 0, textArrowOverlap: 0 } })).includes("combo-chevron"), "two combo chevrons are refused");
  assert.ok(rules(box({ combo: { arrowCount: 1, upChevrons: 1, textArrowOverlap: 0 } })).includes("combo-chevron"), "a stacked chevron-up in a combo is refused");
  assert.ok(rules(box({ combo: { arrowCount: 1, upChevrons: 0, textArrowOverlap: 3 } })).includes("combo-overlap"), "text overlapping the chevron is refused");

  const leading = box({
    kind: "sb-ls-group", inset: 28,
    leadingIcon: { name: "span.sb-ls-icon", left: 110, right: 124, inset: 10, width: 14 },
    text: { left: 128, right: 150, top: 46, bottom: 58 },
  });
  assert.deepEqual(analyzeBoxInsets("dialog", [leading], tokens), []);
  assert.equal(boxInsetException(leading).category, "leading-icon");
  assert.ok(rules({ ...leading, leadingIcon: { ...leading.leadingIcon, inset: 6 } }).includes("leading-icon-inset"), "leading icon must start at the inset token");
  assert.ok(rules({ ...leading, text: { ...leading.text, left: 120 } }).includes("leading-icon-overlap"), "leading icon overlapping the text is refused");

  const preview = box({ kind: "custom-select", inset: 10, iconOnly: true, textFound: false });
  assert.deepEqual(analyzeBoxInsets("dialog", [preview], tokens), []);
  assert.equal(boxInsetException(preview).category, "icon-preview");
  assert.ok(rules({ ...preview, inset: 4 }).includes("icon-inset"), "preview icon must start at the inset token");

  const grid = box({ kind: "input", inset: 4, textAlign: "right", inGrid: true });
  assert.deepEqual(analyzeBoxInsets("dialog", [grid], tokens), []);
  assert.equal(boxInsetException(grid).category, "grid-cell");
});

test("dialog layout and gallery guards and the audit run the box inset analyzer", () => {
  const layout = readText(path.join(REPO, "scripts/webkit-dom/dialog-layout.mjs"));
  const gallery = readText(path.join(REPO, "scripts/webkit-dom/control-gallery.mjs"));
  const boxInset = readText(path.join(REPO, "scripts/webkit-dom/box-inset.mjs"));
  const audit = readText(path.join(REPO, "scripts/webkit-dom/audit-box-inset.mjs"));
  assert.match(layout, /collectBoxInsets/);
  assert.match(layout, /analyzeBoxInsets/);
  assert.match(gallery, /collectBoxInsets/);
  assert.match(gallery, /analyzeBoxInsets/);
  assert.match(boxInset, /PD-952/);
  assert.match(audit, /collectBoxInsets/);
  assert.match(audit, /analyzeBoxInsets/);
  assert.match(audit, /box-inset\.mjs/);
  assert.match(audit, /themes/);
  assert.ok(fs.existsSync(path.join(REPO, "scripts/webkit-dom/audit-box-inset.mjs")));
});

test("PD-952 policy, PD-779 rule, weights and vacant numbers are registered", () => {
  assert.match(POLICY, /^## PD-952: .*인셋/m);
  assert.match(POLICY, /- \*\*Decision \(`PD-952`\)\*\*/);
  assert.match(POLICY, /scripts\/test-box-inset-token-pd952\.mjs/);
  assert.match(POLICY, /scripts\/webkit-dom\/audit-box-inset\.mjs/);
  const section779 = POLICY.slice(POLICY.indexOf("## PD-779:"), POLICY.indexOf("## PD-780:"));
  assert.match(section779, /PD-952/);
  assert.match(section779, /--control-inset-sm/);
  const section952 = POLICY.slice(POLICY.indexOf("## PD-952:"));
  assert.match(section952, /--control-inset-sm/);
  assert.match(section952, /오른쪽 정렬/);
  assert.match(section952, /앞 아이콘|leading icon/);
  assert.ok(Number.isFinite(WEIGHTS["test-box-inset-token-pd952.mjs"]) && WEIGHTS["test-box-inset-token-pd952.mjs"] >= 1);
  for (const reserved of [948]) assert.ok(KNOWN_VACANT_PD_NUMBERS.has(reserved), `PD-${reserved} remains reserved vacant`);
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(949), false, "PD-949 is used, not vacant");
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(951), false, "PD-951 is used, not vacant");
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(950), false, "PD-950 is used, not vacant");
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(952), false, "PD-952 is used, not vacant");
});
