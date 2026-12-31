import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createMemoryStorage, studioItem, switchModule } from "./test-support/modules.mjs";
import { createRunHarness, p } from "./test-support/doc-run-harness.mjs";
import { readTokenMap, tokenPx } from "./design-tokens.mjs";

// PD-1172: DOC·SHEET·SLIDE 옵션 ▸ 접근성 탭 완성 번들. 실제 구현·영속화·배선을 소스로 감사하고
// 남은 잔여(비프리셋 SHEET 글꼴 크기 덮어쓰기, 접근성 콤보 너비 토큰, DOC 옵션 탭 키보드·ARIA)를 마감한다.

const REPO = fileURLToPath(new URL("../", import.meta.url));
const byId = (h, id) => h.document.getElementById(id);
const readUi = (name) => fs.readFileSync(path.join(REPO, "crates/consorsoffice-app/ui", name), "utf8");

const openMod = async (mod, extra = {}) => {
  const h = await createWorkspaceHarness(extra);
  switchModule(h.document, mod);
  await flushAsyncTurns(8);
  return h;
};
const openOptions = async (h, mod) => {
  const item = h.document.querySelector(`#menu-bar .md-item[data-kinds~="${mod}"][data-studio-menu-cmd="doc-options"]`);
  assert.ok(item, `${mod} options menu item exists`);
  h.userClick(item);
  await flushAsyncTurns(6);
};
const selectTab = async (h, dialogId, attr, name) => {
  const tab = h.document.querySelector(`#${dialogId} [${attr}="${name}"]`);
  assert.ok(tab, `${dialogId} tab ${name} exists`);
  h.userClick(tab);
  await flushAsyncTurns(3);
};
const confirm = async (h, btnId) => {
  h.userClick(byId(h, btnId));
  await flushAsyncTurns(6);
};

test("PD-1172 DOC options tabs expose vertical ARIA tab wiring and keyboard traversal into the accessibility tab", async () => {
  const h = await createRunHarness([p("본문")]);
  h.userClick(studioItem(h.document, "doc-options"));
  await flushAsyncTurns(6);

  const dialog = byId(h, "doc-options-dialog");
  const tablist = dialog.querySelector(".dialog-tabs");
  assert.equal(tablist.getAttribute("role"), "tablist");
  assert.equal(tablist.getAttribute("aria-orientation"), "vertical");

  const tabNames = [...dialog.querySelectorAll(".dialog-tab")].map((t) => t.textContent.trim());
  assert.deepEqual(tabNames, [
    "일반", "표시", "언어 교정", "저장", "언어", "접근성", "고급", "리본 사용자 지정", "빠른 실행 도구 모음", "추가 기능", "보안 센터",
  ]);
  for (const tab of dialog.querySelectorAll(".dialog-tab")) {
    const key = tab.getAttribute("data-opt-tab");
    assert.equal(tab.id, `doc-opt-tab-${key}`);
    assert.equal(tab.getAttribute("aria-controls"), `doc-opt-panel-${key}`);
    const panel = dialog.querySelector(`[data-opt-panel="${key}"]`);
    assert.ok(panel, `panel for ${key} exists`);
    assert.equal(panel.id, `doc-opt-panel-${key}`);
    assert.equal(panel.getAttribute("aria-labelledby"), tab.id);
    assert.equal(panel.getAttribute("aria-label"), null, `panel ${key} is named by its tab, not a duplicate aria-label`);
  }

  // Roving tabindex starts on the active tab; Down/Up/Home/End move activation and focus.
  const general = byId(h, "doc-opt-tab-general");
  const a11yTab = byId(h, "doc-opt-tab-accessibility");
  assert.equal(general.tabIndex, 0);
  assert.equal(a11yTab.tabIndex, -1);
  general.focus();
  for (let i = 0; i < 5; i += 1) {
    const active = h.document.activeElement;
    active.dispatchEvent({ type: "keydown", key: "ArrowDown", bubbles: true, preventDefault() {}, target: active });
  }
  assert.equal(a11yTab.getAttribute("aria-selected"), "true");
  assert.equal(a11yTab.tabIndex, 0);
  assert.equal(general.tabIndex, -1);
  assert.equal(h.document.activeElement, a11yTab);
  const panel = dialog.querySelector('[data-opt-panel="accessibility"]');
  assert.equal(panel.hidden, false);
  assert.equal(dialog.querySelector('[data-opt-panel="general"]').hidden, true);

  a11yTab.dispatchEvent({ type: "keydown", key: "ArrowUp", bubbles: true, preventDefault() {}, target: a11yTab });
  assert.equal(byId(h, "doc-opt-tab-language").getAttribute("aria-selected"), "true");
  byId(h, "doc-opt-tab-language").dispatchEvent({ type: "keydown", key: "Home", bubbles: true, preventDefault() {}, target: byId(h, "doc-opt-tab-language") });
  assert.equal(general.getAttribute("aria-selected"), "true");
  general.dispatchEvent({ type: "keydown", key: "End", bubbles: true, preventDefault() {}, target: general });
  assert.equal(byId(h, "doc-opt-tab-trust").getAttribute("aria-selected"), "true");
});

test("PD-1172 SHEET accessibility font-size mirror never overwrites a non-preset default font size and stays bidirectional", async () => {
  const storage = createMemoryStorage({
    "consorsoffice.sheet-options": JSON.stringify({ defaultFontSizePt: 13 }),
  });
  const h = await openMod("SHEET", { localStorage: storage });
  const opts = h.host.__CONSORSOFFICE_OFFICE_OPTIONS__;
  assert.equal(opts.sheetDefaultFontSizePt(), 13);

  await openOptions(h, "SHEET");
  await selectTab(h, "sheet-options-dialog", "data-sheet-opt-tab", "accessibility");
  const genFont = byId(h, "sheet-opt-font-size");
  const a11yFont = byId(h, "sheet-opt-a11y-font-size");
  // General keeps the exact stored value; the preset mirror shows the closest list entry without touching it.
  assert.equal(genFont.value, "13");
  assert.equal(a11yFont.value, "12");
  await confirm(h, "btn-sheet-opt-ok");
  assert.equal(opts.sheetDefaultFontSizePt(), 13);
  assert.equal(JSON.parse(storage.getItem("consorsoffice.sheet-options")).defaultFontSizePt, 13);

  // Choosing a preset in the accessibility tab updates the general input.
  await openOptions(h, "SHEET");
  await selectTab(h, "sheet-options-dialog", "data-sheet-opt-tab", "accessibility");
  a11yFont.value = "18";
  a11yFont.dispatchEvent({ type: "change", bubbles: true });
  assert.equal(genFont.value, "18");
  await confirm(h, "btn-sheet-opt-ok");
  assert.equal(opts.sheetDefaultFontSizePt(), 18);

  // Typing a non-preset size in the general tab wins on 확인 and leaves the preset mirror alone.
  await openOptions(h, "SHEET");
  genFont.value = "13";
  genFont.dispatchEvent({ type: "change", bubbles: true });
  assert.equal(a11yFont.value, "18", "non-preset general value leaves the preset mirror at its last preset");
  await confirm(h, "btn-sheet-opt-ok");
  assert.equal(opts.sheetDefaultFontSizePt(), 13);
});

test("PD-1172 accessibility combo widths use shared sm/md/xl tokens instead of stretching long ScreenTip combos to full width", () => {
  const tokens = readTokenMap(readUi("tokens.css"));
  assert.equal(tokenPx(tokens, "--control-width-sm"), 88);
  assert.equal(tokenPx(tokens, "--control-width-md"), 136);
  assert.equal(tokenPx(tokens, "--control-width-lg"), 200);
  assert.equal(tokenPx(tokens, "--control-width-xl"), 248);

  const css = readUi("shell.css");
  assert.match(
    css,
    /#sheet-options-dialog \.custom-select\[data-select-id="sheet-opt-a11y-sound-scheme"\],\s*#slide-options-dialog \.custom-select\[data-select-id="slide-opt-a11y-sound-scheme"\]\s*\{[^}]*width:\s*var\(--control-width-md\)/,
    "SHEET·SLIDE sound scheme combos use --control-width-md (136px)",
  );
  assert.match(
    css,
    /#doc-options-dialog \.custom-select\[data-select-id="doc-opt-a11y-sound-scheme"\]\s*\{[^}]*width:\s*var\(--control-width-md\)/,
    "DOC sound scheme combo converges on --control-width-md (136px) with SHEET·SLIDE",
  );
  assert.match(
    css,
    /#sheet-options-dialog \.custom-select\[data-select-id="sheet-opt-a11y-font-size"\]\s*\{\s*width:\s*var\(--control-width-sm\)/,
    "SHEET font size combo keeps --control-width-sm (88px)",
  );
});

test("PD-1172 every accessibility option key persists and restores fail-closed across DOC, SHEET, and SLIDE", () => {
  const docStorage = createMemoryStorage({
    "consorsoffice.doc-options": JSON.stringify({
      a11yLiveCheck: true,
      a11ySound: true,
      a11ySoundScheme: "classic",
      a11yAnimation: false,
      a11yScreenTipShortcuts: false,
      showStartScreen: false,
      a11yExpandHeadings: true,
    }),
  });
  const docEnv = { localStorage: docStorage };
  loadUiModule(path.join(REPO, "crates/consorsoffice-app/ui/doc-options.js"), docEnv);
  const doc = docEnv.__CONSORSOFFICE_DOC_OPTIONS__;
  assert.equal(doc.a11yLiveCheck(), true);
  assert.equal(doc.a11ySound(), true);
  assert.equal(doc.a11ySoundScheme(), "classic");
  assert.equal(doc.a11yAnimation(), false);
  assert.equal(doc.a11yScreenTipShortcuts(), false);
  assert.equal(doc.showStartScreen(), false);
  assert.equal(doc.a11yExpandHeadings(), true);

  const officeStorage = createMemoryStorage({
    "consorsoffice.sheet-options": JSON.stringify({
      defaultFontSizePt: 16,
      a11yLiveCheck: true,
      a11ySound: true,
      a11ySoundScheme: "classic",
      a11yAnimation: false,
      showFunctionScreenTips: false,
      showStartScreen: false,
    }),
    "consorsoffice.slide-options": JSON.stringify({
      a11yLiveCheck: true,
      a11ySound: true,
      a11ySoundScheme: "classic",
      a11yScreenTipShortcuts: false,
      showStartScreen: false,
    }),
  });
  const officeEnv = { localStorage: officeStorage };
  loadUiModule(path.join(REPO, "crates/consorsoffice-app/ui/office-options.js"), officeEnv);
  const office = officeEnv.__CONSORSOFFICE_OFFICE_OPTIONS__;
  assert.equal(office.sheetDefaultFontSizePt(), 16);
  assert.equal(office.sheetA11yLiveCheck(), true);
  assert.equal(office.sheetA11ySound(), true);
  assert.equal(office.sheetA11ySoundScheme(), "classic");
  assert.equal(office.sheetA11yAnimation(), false);
  assert.equal(office.sheetShowFunctionScreenTips(), false);
  assert.equal(office.sheetShowStartScreen(), false);
  assert.equal(office.slideA11yLiveCheck(), true);
  assert.equal(office.slideA11ySound(), true);
  assert.equal(office.slideA11ySoundScheme(), "classic");
  assert.equal(office.slideA11yScreenTipShortcuts(), false);
  assert.equal(office.slideShowStartScreen(), false);
});
