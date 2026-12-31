import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { buttonWidthViolations } from "./design-guard.mjs";
import { designDocViolations, readTokenMap, tokenPx } from "./design-tokens.mjs";
import { analyzeButtonWidths, BUTTON_WIDTH_TOKENS, buttonWidthException, collectButtons, expectedButtonWidthClass, measuredButtonWidthClass, summarizeButtonWidths } from "./webkit-dom/button-width.mjs";
import { analyzeDialog } from "./webkit-dom/dialog-layout.mjs";
import { KNOWN_DIALOG_VIOLATIONS } from "./webkit-dom/dialog-known.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI_DIR = path.join(REPO, "crates/consorsoffice-app/ui");
const ui = (name) => readText(path.join(UI_DIR, name));
const TOKENS = ui("tokens.css");
const DESIGN_SYSTEM = readText(path.join(REPO, "docs/design-system.md"));
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));

const CSS_FILES = ["home.css", "shell.css", "toolbar.css", "styles.css", "base.css", "board.css", "copilot.css", "content.css", "ribbon.css"].filter((name) => fs.existsSync(path.join(UI_DIR, name)));

test("PD-1161 button width tokens are defined once and documented", () => {
  const tokens = readTokenMap(TOKENS);
  assert.equal(tokenPx(tokens, "--button-width-sm"), 64);
  assert.equal(tokenPx(tokens, "--button-width-md"), 88);
  assert.equal(tokenPx(tokens, "--button-width-lg"), 120);
  assert.equal(tokenPx(tokens, "--button-width-xl"), 152);
  assert.equal(tokens.get("--button-width-full"), "100%");
  assert.match(TOKENS, /PD-1161/);
  assert.deepEqual(buttonWidthViolations(TOKENS, "tokens.css", TOKENS), []);
  const hwpHref = readText(path.join(REPO, "apps/hwp-studio/src/eo-overrides.css"));
  for (const [name, value] of [["--button-width-sm", "64px"], ["--button-width-md", "88px"], ["--button-width-lg", "120px"], ["--button-width-xl", "152px"], ["--button-width-full", "100%"]]) {
    assert.match(hwpHref, new RegExp(`${name}:\\s*${value};`), `HWP mirrors ${name}`);
  }
  assert.match(DESIGN_SYSTEM, /PD-1161/);
  assert.match(DESIGN_SYSTEM, /\| `--button-width-sm` \| 64px \|/);
  assert.match(DESIGN_SYSTEM, /\| `--button-width-md` \| 88px \|/);
  assert.match(DESIGN_SYSTEM, /\| `--button-width-lg` \| 120px \|/);
  assert.match(DESIGN_SYSTEM, /\| `--button-width-xl` \| 152px \|/);
  assert.deepEqual(designDocViolations(DESIGN_SYSTEM, TOKENS), []);
});

test("shared GUI CSS keeps dialog buttons on button width tokens", () => {
  for (const name of CSS_FILES) assert.deepEqual(buttonWidthViolations(ui(name), name, TOKENS), [], `${name}: button width token deviation`);
  const home = ui("home.css");
  assert.match(home, /\.dialog-btn \{[\s\S]*?min-width: var\(--button-width-sm\);/);
  for (const cls of ["sm", "md", "lg", "xl"]) assert.match(home, new RegExp(`\\.dialog-btn\\[data-button-width="${cls}"\\] \\{[^}]*width: var\\(--button-width-${cls}\\)`));
  const literal = ".dialog-btn { width: 50px; }";
  assert.ok(buttonWidthViolations(literal, "negative.css", TOKENS).some((v) => v.property === "width"));
  const badTokens = TOKENS.replace("--button-width-md: 88px;", "--button-width-md: 90px;");
  assert.ok(buttonWidthViolations(badTokens, "tokens.css", badTokens).some((v) => v.property === "--button-width-md"));
});

test("runtime analyzer accepts token widths and documented exceptions", () => {
  const mk = (overrides = {}) => ({
    name: "button.dialog-btn",
    classes: ["dialog-btn"],
    text: "확인",
    iconOnly: false, inGrid: false, findLayout: null, fillsRow: false,
    parentClasses: ["dialog-footer"], parentKey: "div.dialog-footer",
    box: { left: 0, right: 64, top: 0, bottom: 24, width: 64, height: 24 },
    contentBox: { left: 16, right: 48, top: 4, bottom: 20 },
    overflow: 0, clippedText: false,
    computed: { textOverflow: "clip" },
    ...overrides,
  });
  const tm = (item, expected) => assert.deepEqual(analyzeButtonWidths("dlg", [item], BUTTON_WIDTH_TOKENS), expected);
  tm(mk(), []);
  tm(mk({ box: { ...mk().box, width: 88 }, contentBox: { left: 10, right: 70, top: 4, bottom: 20 } }), []);
  const violations = (item) => analyzeButtonWidths("dlg", [item], BUTTON_WIDTH_TOKENS).map((v) => v.rule);
  assert.ok(violations(mk({ box: { ...mk().box, width: 50 } })).includes("token"));
  assert.ok(violations(mk({ clippedText: true })).includes("clip"));
  assert.ok(violations(mk({ overflow: 3 })).includes("overflow"));
  assert.ok(violations(mk({ computed: { textOverflow: "ellipsis" } })).includes("ellipsis"));
  assert.ok(violations(mk({ box: { ...mk().box, width: 64 }, contentBox: { left: 0, right: 80, top: 4, bottom: 20 } })).includes("bucket"));
  assert.equal(measuredButtonWidthClass(mk()), "sm");
  assert.equal(expectedButtonWidthClass(mk()), "sm");
  assert.equal(expectedButtonWidthClass(mk({ contentBox: { left: 0, right: 70, top: 4, bottom: 20 } })), "lg");
  for (const [item, category] of [
    [mk({ iconOnly: true }), "icon-only"],
    [mk({ findLayout: "word" }), "capture-fixed-layout"],
    [mk({ classes: ["dialog-btn"], parentClasses: ["doc-inspect-item"] }), null],
    [mk({ classes: ["custom-select-trigger"] }), "combo-trigger"],
    [mk({ classes: ["dialog-btn-group"] }), "segment-group"],
    [mk({ classes: ["md-item"] }), "menu-item"],
    [mk({ inGrid: true }), "tile-grid"],
    [mk({ classes: ["tb-btn"] }), "component-button"],
  ]) {
    assert.equal(buttonWidthException(item)?.category ?? null, category);
  }
  const summary = summarizeButtonWidths([{ theme: "light", module: "DOC", screen: "s", dialogId: "d", buttonItems: [mk()], buttonViolations: [] }], BUTTON_WIDTH_TOKENS);
  assert.equal(summary.count, 1);
  assert.equal(summary.byClass.sm, 1);
  assert.equal(summary.violations.length, 0);
  assert.equal(typeof collectButtons, "function");
});

test("audit wires the button width analyzer", () => {
  const audit = readText(path.join(REPO, "scripts/webkit-dom/audit-box-width.mjs"));
  assert.match(audit, /button-width\.mjs/);
  assert.match(audit, /collectButtons/);
  assert.match(audit, /analyzeButtonWidths/);
  assert.match(audit, /summarizeButtonWidths/);
  assert.match(audit, /buttonViolationCount/);
});

test("TOC and options dialogs declare button width tokens and drop legacy TOC button width rules", () => {
  const html = ui("index.html");
  const shell = ui("shell.css");
  const block = (id) => {
    const start = html.indexOf(`<dialog id="${id}"`);
    assert.ok(start >= 0, `${id} exists`);
    return html.slice(start, html.indexOf("</dialog>", start));
  };
  const expected = {
    "btn-doc-opt-ac-open": "xl",
    "btn-doc-opt-custom-dictionary": "xl",
    "btn-doc-opt-proof-settings": "md",
    "btn-doc-opt-proof-check": "lg",
    "btn-doc-opt-save-autorecover-browse": "lg",
    "btn-doc-opt-save-local-browse": "lg",
    "btn-doc-opt-save-cache-delete": "xl",
    "btn-sheet-opt-reset-ignored": "xl",
    "btn-sheet-opt-quick-reset": "md",
    "btn-slide-opt-ac-open": "lg",
    "btn-slide-opt-custom-dictionary": "lg",
    "btn-slide-opt-proof-check": "lg",
    "btn-slide-opt-quick-reset": "md",
    "btn-doc-toc-options": "md",
    "btn-doc-toc-modify": "md",
    "btn-doc-toc-index-mark": "lg",
    "btn-doc-toc-index-automark": "lg",
    "btn-doc-toc-index-modify": "md",
    "btn-doc-toc-fig-options": "md",
    "btn-doc-toc-fig-modify": "md",
    "btn-doc-toc-auth-mark": "lg",
    "btn-doc-toc-auth-modify": "md",
    "btn-doc-toc-options-reset": "md",
    "btn-doc-toc-options-ok": "sm",
    "btn-doc-toc-fig-options-ok": "sm",
    "btn-doc-toc-style-new": "lg",
    "btn-doc-toc-style-delete": "md",
    "btn-doc-toc-style-modify": "md",
    "btn-doc-toc-style-ok": "sm",
  };
  for (const [id, width] of Object.entries(expected)) {
    const tag = new RegExp(`<button\\b[^>]*\\bid="${id}"[^>]*>`).exec(html)?.[0];
    assert.ok(tag, `${id} button exists`);
    assert.match(tag, new RegExp(`data-button-width="${width}"`), `${id} declares ${width}`);
  }
  const actions = [...block("doc-toc-dialog").matchAll(/<button\b(?=[^>]*\bclass="[^"]*\bdoc-toc-action\b)[^>]*>/g)].map((m) => m[0]);
  assert.equal(actions.length, 9);
  for (const tag of actions) assert.match(tag, /data-button-width="(?:sm|md|lg|xl)"/, `${tag} declares a width token`);
  for (const id of ["doc-toc-options-dialog", "doc-toc-fig-options-dialog", "doc-toc-style-dialog"]) {
    for (const match of block(id).matchAll(/<button\b[^>]*\bdialog-btn\b[^>]*>/g)) {
      if (!/data-dialog-close/.test(match[0])) continue;
      assert.match(match[0], /data-button-width="sm"/, `${id} cancel declares sm`);
    }
  }
  assert.doesNotMatch(shell, /--modal-toc-(?:button|action)-width/);
  assert.match(shell, /#doc-toc-style-dialog \.doc-toc-style-side \.dialog-btn \{[^}]*flex: 0 0 auto !important;[^}]*height: var\(--control-height-sm\);/);
});

test("dialog layout runtime guard rejects button width violations with no baseline allowance and covers hidden option/TOC states", () => {
  const layout = readText(path.join(REPO, "scripts/webkit-dom/dialog-layout.mjs"));
  const widthSource = readText(path.join(REPO, "scripts/webkit-dom/button-width.mjs"));
  const dialogs = readText(path.join(REPO, "scripts/webkit-dom/dialogs.mjs"));
  assert.match(layout, /button-width\.mjs/);
  assert.match(layout, /collectButtons/);
  assert.match(layout, /analyzeButtonWidths/);
  assert.match(layout, /raw\.buttons/);
  assert.match(widthSource, /el\.dataset\.buttonWidth/);
  assert.deepEqual(
    Object.values(KNOWN_DIALOG_VIOLATIONS).flat().filter((key) => key.includes("button-width")),
    [],
    "button-width violations are never accepted as a known baseline",
  );
  for (const name of ["목차 색인 탭", "목차 그림 목차 탭", "목차 관련 근거 목차 탭", "시트 옵션 빠른 실행 도구 모음", "슬라이드 옵션 빠른 실행 도구 모음"]) {
    assert.ok(dialogs.includes(`"${name}"`), `dialogs.mjs measures ${name}`);
  }
  const button = {
    name: "button.dialog-btn",
    classes: ["dialog-btn"],
    text: "옵션(O)…",
    iconOnly: false, inGrid: false, findLayout: null, fillsRow: false,
    parentClasses: ["dialog-row"], parentKey: "div.dialog-row",
    box: { left: 0, right: 50, top: 0, bottom: 24, width: 50, height: 24 },
    contentBox: { left: 12, right: 38, top: 4, bottom: 20 },
    overflow: 0, clippedText: false,
    computed: { textOverflow: "clip" },
  };
  const violations = analyzeDialog({
    dialogId: "doc-toc-options-dialog", controls: [], clipped: [], classes: [], labels: [],
    units: [], labelGaps: [], unitSteppers: [], boxInsets: [], boxWidths: [], boxTruncations: [], buttons: [button],
  });
  assert.ok(violations.some((v) => v.key === "doc-toc-options-dialog button-width-token button.dialog-btn"));
});

test("PD-1161 policy, weights and numbering are registered", () => {
  assert.match(POLICY, /^## PD-1161: .*버튼 너비/m);
  assert.match(POLICY, /- \*\*Decision \(`PD-1161`\)\*\*/);
  assert.match(POLICY, /scripts\/test-webui-button-width-token-pd1161\.mjs/);
  assert.match(POLICY, /scripts\/webkit-dom\/button-width\.mjs/);
  assert.ok(Number.isFinite(WEIGHTS["test-webui-button-width-token-pd1161.mjs"]) && WEIGHTS["test-webui-button-width-token-pd1161.mjs"] >= 1);
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1150), false, "PD-1161 is used, not vacant");
});
