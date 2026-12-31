// 모달 전수 매칭 배치 21 재작업 2차 (PD-964): SHEET 연속 데이터·하이퍼링크 삽입·이동의
// 크기 토큰별 글자 시작 인셋, 내용 종류별 너비 토큰, 라벨·박스 정렬선, 콤보·단위·스테퍼 대상 0 계약.
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createWebUiDom, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { readText } from "./test-support/read-text.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { openDemoWorkbook } from "./test-support/demo-fixtures.mjs";
import { readTokenMap, tokenPx } from "./design-tokens.mjs";
import { styleRules } from "./design-guard.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI = (name) => readText(path.join(REPO, "crates/consorsoffice-app/ui", name));
const TOKENS = UI("tokens.css");
const SHELL_CSS = UI("shell.css");
const INDEX_HTML = UI("index.html");
const DESIGN = readText(path.join(REPO, "docs/design-system.md"));
const PARITY = readText(path.join(REPO, "docs/parity/sheet.md"));
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));

const rules = styleRules(SHELL_CSS);
const declsFor = (selector) => rules.filter((r) => r.selector === selector || r.selector.split(",").map((p) => p.trim()).includes(selector)).flatMap((r) => r.declarations);
const lastDecl = (selector, property) => {
  const found = declsFor(selector).filter(([name]) => name === property);
  return found.length ? found.at(-1)[1] : undefined;
};

const byId = (h, id) => h.document.getElementById(id);
async function openSheet() {
  const { sandbox } = await createWebUiDom();
  const cat = sandbox.__CONSORSOFFICE_RIBBON_CATALOG__;
  const offline = sandbox.__CONSORSOFFICE_CREATE_OFFLINE_RPC__({
    getActiveModule: () => "SHEET",
    ribbonCategoryTools: cat.RIBBON_CATEGORY_TOOLS,
    ribbonStyleLabels: cat.RIBBON_STYLE_LABELS,
    contextualToolBadges: cat.CONTEXTUAL_TOOL_BADGES,
    moduleSpecs: cat.MODULE_SPECS,
    localRibbonState: cat.createDefaultRibbonState(),
  });
  const h = await createWebUiDom({
    testIpc: async (command, payload) => offline[command]?.(payload) ?? { status: "ok" },
  });
  await openDemoWorkbook(h.document);
  switchModule(h.document, "SHEET");
  await flushAsyncTurns(8);
  return h;
}
const clickMenu = async (h, selector) => {
  h.userClick(h.document.querySelector(selector));
  await flushAsyncTurns(8);
};

test("PD-964 size-token inset tokens exist once and replace every screen padding on the three dialogs", () => {
  const tokens = readTokenMap(TOKENS);
  assert.equal(tokenPx(tokens, "--control-inset-sm"), 10);
  assert.equal(tokenPx(tokens, "--control-inset-md"), 12);
  assert.equal(tokenPx(tokens, "--control-inset-lg"), 16);
  assert.equal(tokenPx(tokens, "--control-border-width"), 1);
  for (const name of ["--control-inset-sm", "--control-inset-md", "--control-inset-lg"]) {
    assert.equal([...TOKENS.matchAll(new RegExp(`${name}\\s*:`, "g"))].length, 1, `${name} defined once`);
  }
  assert.match(TOKENS, /PD-964/);
  for (const legacy of ["--modal-series-input-padding-x", "--modal-slink-field-padding-x", "--modal-goto-field-padding-x"]) {
    assert.equal(TOKENS.includes(legacy), false, `${legacy} removed`);
    assert.equal(SHELL_CSS.includes(legacy), false, `${legacy} not used in shell`);
  }
  const inset = "0 calc(var(--control-inset-sm) - var(--control-border-width))";
  assert.equal(lastDecl(".sheet-series-step-row .dialog-input, .sheet-series-stop-row .dialog-input", "padding"), inset);
  assert.equal(lastDecl("#sheet-link-dialog .dialog-text-input", "padding"), inset);
  assert.equal(lastDecl("#sheet-goto-dialog .sheet-goto-ref", "padding"), inset);
  assert.doesNotMatch(SHELL_CSS, /#sheet-(?:series|link|goto)-dialog[^{}]*\{[^}]*padding:\s*0\s+\d+px/);
  assert.equal(lastDecl(".sheet-series-step-row .dialog-input, .sheet-series-stop-row .dialog-input", "text-align"), "left");
  assert.equal(lastDecl("#sheet-link-dialog .dialog-text-input", "text-align"), "left");
  assert.equal(lastDecl("#sheet-goto-dialog .sheet-goto-ref", "text-align"), "left");
});

test("PD-964 content-kind width tokens drive the dialog boxes and keep label alignment lines", () => {
  const tokens = readTokenMap(TOKENS);
  assert.equal(tokenPx(tokens, "--control-width-sm"), 88);
  assert.equal(tokenPx(tokens, "--control-width-md"), 136);
  assert.equal(tokenPx(tokens, "--control-width-lg"), 200);
  assert.equal(tokens.get("--control-width-full"), "100%");
  assert.equal(tokenPx(tokens, "--dialog-label-col-width"), 125);
  assert.equal(SHELL_CSS.includes("--sheet-box-width-"), false, "temporary screen width tokens removed in PD-997");
  assert.equal(lastDecl(".sheet-series-step-row .dialog-input, .sheet-series-stop-row .dialog-input", "width"), "var(--control-width-sm)");
  for (const selector of [
    "#sheet-link-pane-web #sheet-link-text",
    "#sheet-link-pane-web #sheet-link-address",
    "#sheet-link-pane-doc #sheet-link-current-label",
    "#sheet-link-pane-doc #sheet-link-ref",
    "#sheet-link-pane-email #sheet-link-email-label",
    "#sheet-link-pane-email #sheet-link-email-address",
  ]) {
    assert.equal(lastDecl(selector, "width"), "calc(var(--control-width-full) - 2 * var(--modal-slink-list-left))", selector);
  }
  for (const selector of [
    "#sheet-link-pane-new #sheet-link-new-name",
    "#sheet-link-pane-email #sheet-link-email-subject",
  ]) {
    assert.equal(lastDecl(selector, "width"), "var(--control-width-md)", selector);
  }
  assert.equal(lastDecl("#sheet-goto-dialog .sheet-goto-ref", "width"), "calc(var(--control-width-full) - 2 * var(--modal-goto-list-left))");
  assert.equal(lastDecl("#sheet-link-dialog #sheet-link-list", "width"), "calc(var(--control-width-full) - 2 * var(--modal-slink-list-left))");
  assert.equal(lastDecl("#sheet-link-dialog #sheet-link-list", "left"), "var(--modal-slink-list-left)");
  assert.equal(tokenPx(tokens, "--modal-slink-list-left"), 0);
  // Link labels and boxes share the right content column edge; current document tab uses the same full width.
  for (const selector of [
    '#sheet-link-pane-web label[for="sheet-link-text"]',
    '#sheet-link-pane-web label[for="sheet-link-address"]',
    '#sheet-link-pane-doc label[for="sheet-link-current-label"]',
    '#sheet-link-pane-doc label[for="sheet-link-ref"]',
    '#sheet-link-pane-doc #sheet-link-list-label',
    '#sheet-link-pane-email label[for="sheet-link-email-label"]',
    '#sheet-link-pane-email label[for="sheet-link-email-address"]',
    '#sheet-link-pane-email label[for="sheet-link-email-subject"]',
  ]) {
    assert.equal(lastDecl(selector, "left"), "var(--modal-slink-list-left)", selector);
  }
  for (const selector of [
    '#sheet-link-pane-doc label[for="sheet-link-current-label"]',
    '#sheet-link-pane-email label[for="sheet-link-email-label"]',
  ]) {
    assert.equal(lastDecl(selector, "width"), "calc(var(--control-width-full) - var(--modal-slink-tip-width) - var(--modal-slink-tip-gap))", selector);
  }
  for (const selector of [
    '#sheet-link-pane-doc label[for="sheet-link-ref"]',
    '#sheet-link-pane-doc #sheet-link-list-label',
  ]) {
    assert.equal(lastDecl(selector, "width"), "calc(var(--control-width-full) - 2 * var(--modal-slink-list-left))", selector);
  }
  // Goto label and boxes share x10.
  assert.equal(tokenPx(tokens, "--modal-goto-ref-label-left"), 10);
  assert.equal(tokenPx(tokens, "--modal-goto-ref-left"), 10);
  assert.equal(tokenPx(tokens, "--modal-goto-list-left"), 10);
  // No per-field fixed pixel widths remain on the dialog inputs.
  assert.doesNotMatch(SHELL_CSS, /#sheet-link-(?:web|doc|email) #sheet-link-(?:text|address|current-label|ref|email-label|email-address|email-subject) \{[^}]*width:\s*33\dpx/);
  assert.doesNotMatch(SHELL_CSS, /#sheet-goto-dialog \.sheet-goto-ref \{[^}]*width:\s*371px/);
});

test("PD-964 dialogs keep zero visible combos, units and steppers and do not override shared glyph rules", () => {
  const scoped = rules.filter((r) => /#sheet-(?:series|link|goto)-dialog|\.sheet-(?:series|link|goto)-/.test(r.selector));
  assert.ok(scoped.length > 0);
  for (const rule of scoped) {
    const body = rule.declarations.map(([name, value]) => `${name}:${value}`).join(";");
    assert.doesNotMatch(body, /mask|clip-path|combo-caret|chevron|stepper|dialog-unit/, `screen-level override in ${rule.selector.trim()}`);
  }
  assert.ok(INDEX_HTML.includes('id="sheet-link-sheet" hidden'));
});

test("PD-964 and PD-1080 dialogs have no visible unit or stepper fields; only the look-in combo is visible and the sheet select stays hidden", async () => {
  const h = await openSheet();
  for (const [open, id, selects, combos] of [
    ['.md-item[data-sheet-act="fill-series"]', "sheet-series-dialog", 0, 0],
    ['.md-item[data-studio-menu-cmd="insert-link"]', "sheet-link-dialog", 2, 1],
    ['.md-item[data-sheet-act="goto"]', "sheet-goto-dialog", 0, 0],
  ]) {
    await clickMenu(h, open);
    const dlg = byId(h, id);
    assert.equal(dlg.querySelectorAll(".dialog-unit, .eo-stepper, input[type=number]").length, 0, id);
    assert.equal(dlg.querySelectorAll(".custom-select").length, combos, id);
    assert.equal(dlg.querySelectorAll("select").length, selects, id);
    assert.equal(dlg.querySelectorAll("select:not([hidden]):not(.native-select-hidden)").length, 0, id);
    if (id === "sheet-link-dialog") {
      assert.equal(dlg.querySelector("#sheet-link-sheet").hidden, true);
      assert.equal(dlg.querySelector("#sheet-link-lookin").classList.contains("native-select-hidden"), true);
      assert.equal(dlg.querySelector('.custom-select[data-select-id="sheet-link-lookin"]') !== null, true);
    } else {
      assert.equal(dlg.querySelectorAll("select:not([hidden])").length, 0, id);
    }
    dlg.close();
  }
});

test("PD-964 policy, parity, design system and weights record the decision", () => {
  assert.match(POLICY, /^## PD-964: /m);
  assert.match(POLICY, /- \*\*Decision \(`PD-964`\)\*\*/);
  assert.match(POLICY, /예약 번호 960/);
  assert.match(POLICY, /--control-inset-sm/);
  assert.match(DESIGN, /PD-964/);
  assert.match(DESIGN, /sheet-box-width-short/);
  assert.match(DESIGN, /--control-inset-sm/);
  assert.ok((PARITY.match(/PD-964/g) ?? []).length >= 3, "parity rows record PD-964");
  assert.ok(WEIGHTS["test-webui-modal-census-sheet-6-pd964.mjs"] >= 1);
  assert.match(SHELL_CSS, /PD-964/);
  assert.match(TOKENS, /PD-964/);
});
