import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { readText } from "./test-support/read-text.mjs";
import { createRunHarness, p, rangeOf, textNodeOf } from "./test-support/doc-run-harness.mjs";
import { readTokenMap, tokenPx } from "./design-tokens.mjs";
import { analyzeBoxWidths } from "./webkit-dom/box-width.mjs";

// PD-1119: DOC window sync scroll, editing exception ranges, options 10-tab vertical nav
// (display 17 items, language, accessibility, ribbon customization, quick access, trust center),
// and common dialog footer / no-explanation rules.

const byId = (h, id) => h.document.getElementById(id);
const run = async (h, cmd) => {
  h.userClick(studioItem(h.document, cmd));
  await flushAsyncTurns(8);
};
const confirm = async (h) => {
  h.userClick(byId(h, "btn-doc-opt-ok"));
  await flushAsyncTurns(6);
};
const tab = async (h, name) => {
  h.userClick(h.document.querySelector(`#doc-options-dialog [data-opt-tab="${name}"]`));
  await flushAsyncTurns(3);
};
const check = (h, id, value) => {
  byId(h, id).checked = value;
};

test("PD-1119 options: all 17 display items, language, accessibility, ribbon/quick customization (checked=shown), and trust center apply live", async () => {
  const h = await createRunHarness([p("본문 단어")]);
  const opts = h.host.__CONSORSOFFICE_DOC_OPTIONS__;
  const comment = h.document.createElement("span");
  comment.dataset.eoCommentId = "1";
  comment.dataset.eoInitials = "HK";
  comment.textContent = "메모";
  h.blocks[0].appendChild(comment);
  h.editor.dataset.eoWordMeta = JSON.stringify({ props: { title: "제목", author: "작성자" } });
  opts.getAll();
  h.host.__CONSORSOFFICE_DOC_STATUS_TEXT__.render({ document: h.document, module: "DOC", current: 1, total: 1, insertMode: "삽입" });
  assert.equal(byId(h, "status-doc-language").textContent, "한국어");

  await run(h, "doc-options");
  const dlg = byId(h, "doc-options-dialog");
  assert.equal(dlg.querySelectorAll(".dialog-note").length, 0, "options dialog carries no explanatory prose");
  const footerBtns = [...dlg.querySelectorAll(".dialog-footer button")].map((b) => b.textContent);
  assert.deepEqual(footerBtns, ["취소", "확인"]);

  await tab(h, "general");
  check(h, "doc-opt-live-preview", false);
  byId(h, "doc-opt-screentip-style").value = "name";
  check(h, "doc-opt-keep-page-color", true);
  await tab(h, "display");
  check(h, "doc-opt-show-page-gap", false);
  check(h, "doc-opt-show-spaces", true);
  check(h, "doc-opt-show-hidden", false);
  check(h, "doc-opt-show-opt-hyphens", true);
  check(h, "doc-opt-show-anchors", true);
  check(h, "doc-opt-show-opt-breaks", true);
  check(h, "doc-opt-doc-tooltips", false);
  check(h, "doc-opt-print-drawings", false);
  check(h, "doc-opt-print-hidden", true);
  check(h, "doc-opt-print-update-fields", true);
  check(h, "doc-opt-print-update-links", true);
  check(h, "doc-opt-print-doc-props", true);
  await tab(h, "language");
  h.userClick(h.document.querySelector('#doc-opt-authoring-list [data-lang-code="en-US"]'));
  h.userClick(byId(h, "btn-doc-opt-authoring-preferred"));
  await tab(h, "accessibility");
  check(h, "doc-opt-a11y-live", true);
  check(h, "doc-opt-a11y-sound", true);
  byId(h, "doc-opt-a11y-sound").dispatchEvent({ type: "change", bubbles: true });
  byId(h, "doc-opt-a11y-sound-scheme").value = "classic";
  check(h, "doc-opt-a11y-animation", false);
  check(h, "doc-opt-a11y-shortcuts", false);
  check(h, "doc-opt-a11y-start-screen", false);
  check(h, "doc-opt-a11y-expand-headings", true);
  await tab(h, "advanced");
  check(h, "doc-opt-ctrl-click-link", false);
  check(h, "doc-opt-show-bookmarks", true);
  check(h, "doc-opt-show-text-bounds", true);
  await tab(h, "ribbon");
  // Checked = shown by default; unchecking hides the tab, and up/down reorders tabs.
  const designTabCheck = h.document.querySelector('#doc-opt-ribbon-tabs [data-ribbon-tab-key="design"]');
  assert.equal(designTabCheck.checked, true);
  designTabCheck.checked = false;
  designTabCheck.dispatchEvent({ type: "change", bubbles: true });
  const insertRow = h.document.querySelector('#doc-opt-ribbon-tabs [data-ribbon-order-key="insert"]');
  h.userClick(insertRow);
  h.userClick(byId(h, "btn-doc-opt-ribbon-up"));
  await flushAsyncTurns(3);
  await tab(h, "quick");
  // 2-column QAT customizer: remove print, add cut, move cut up, and verify show toggle.
  const printQuickItem = h.document.querySelector('#doc-opt-quick-commands [data-quick-cmd-key="print"]');
  assert.ok(printQuickItem, "print is in active QAT list by default");
  h.userClick(printQuickItem);
  h.userClick(byId(h, "btn-doc-opt-quick-remove"));
  await flushAsyncTurns(3);
  const cutAvailItem = h.document.querySelector('#doc-opt-quick-available [data-quick-cmd-key="cut"]');
  assert.ok(cutAvailItem, "cut is available to add to QAT");
  h.userClick(cutAvailItem);
  h.userClick(byId(h, "btn-doc-opt-quick-add"));
  await flushAsyncTurns(3);
  h.userClick(byId(h, "btn-doc-opt-quick-up"));
  await flushAsyncTurns(3);
  await tab(h, "trust");
  check(h, "doc-opt-privacy-warn-review", true);
  check(h, "doc-opt-privacy-remove-save", true);
  await confirm(h);

  assert.equal(opts.livePreview(), false);
  assert.equal(opts.screenTipStyle(), "name");
  assert.equal(opts.keepPageColor(), true);
  assert.equal(opts.showPageGap(), false);
  assert.equal(opts.showSpaces(), true);
  assert.equal(opts.showHidden(), false);
  assert.equal(opts.showOptionalHyphens(), true);
  assert.equal(opts.showAnchors(), true);
  assert.equal(opts.showOptionalBreaks(), true);
  assert.equal(opts.docTooltips(), false);
  assert.equal(opts.printDrawings(), false);
  assert.equal(opts.printHidden(), true);
  assert.equal(opts.printUpdateFields(), true);
  assert.equal(opts.printUpdateLinks(), true);
  assert.equal(opts.printDocProps(), true);
  assert.equal(opts.defaultLanguage(), "en-US");
  assert.equal(opts.a11yLiveCheck(), true);
  assert.equal(opts.a11ySound(), true);
  assert.equal(opts.a11ySoundScheme(), "classic");
  assert.equal(opts.a11yAnimation(), false);
  assert.equal(opts.a11yScreenTipShortcuts(), false);
  assert.equal(opts.showStartScreen(), false);
  assert.equal(opts.a11yExpandHeadings(), true);
  assert.equal(opts.ctrlClickLink(), false);
  assert.equal(opts.showBookmarks(), true);
  assert.equal(opts.showTextBounds(), true);
  assert.deepEqual(opts.hiddenRibbonTabs(), ["design"]);
  assert.equal(opts.ribbonTabOrder()[0], "insert");
  assert.equal(opts.ribbonTabOrder()[1], "home");
  assert.deepEqual(opts.quickCommands(), ["new", "open", "save", "undo", "cut", "redo"]);
  assert.deepEqual(opts.hiddenQuickCommands(), ["print"]);
  assert.equal(opts.showQuickToolbar(), true);
  assert.equal(opts.privacyWarnReview(), true);
  assert.equal(opts.privacyRemoveOnSave(), true);

  const root = h.document.documentElement;
  assert.equal(root.dataset.eoLivePreview, "false");
  assert.equal(root.dataset.eoScreentipStyle, "name");
  assert.equal(root.dataset.eoKeepPageColor, "true");
  assert.equal(root.dataset.eoShowPageGap, "false");
  assert.equal(root.dataset.eoShowSpaces, "true");
  assert.equal(root.dataset.eoShowHidden, "false");
  assert.equal(root.dataset.eoShowOptionalHyphens, "true");
  assert.equal(root.dataset.eoShowAnchors, "true");
  assert.equal(root.dataset.eoShowOptionalBreaks, "true");
  assert.equal(root.dataset.eoDocTooltips, "false");
  assert.equal(root.dataset.eoDefaultLanguage, "en-US");
  assert.equal(root.dataset.eoCtrlClickLink, "false");
  assert.equal(root.dataset.eoShowBookmarks, "true");
  assert.equal(root.dataset.eoShowTextBounds, "true");
  assert.equal(h.editor.dataset.eoWordMeta.includes("en-US"), true);
  assert.equal(byId(h, "status-doc-language").textContent, "영어(미국)");
  assert.equal(comment.getAttribute("title"), null);

  // The unchecked ribbon tab is hidden while 파일 stays first and 삽입 precedes 홈.
  assert.equal(h.document.querySelector('.eo-ribbon-tab[data-ribbon-tab="design"]'), null);
  const liveTabs = [...h.document.querySelectorAll(".eo-ribbon-tab")].map((b) => b.dataset.ribbonTab);
  assert.equal(liveTabs[0], "file");
  assert.equal(liveTabs[1], "insert");
  assert.equal(liveTabs[2], "home");
  const visibleQuick = [...h.document.querySelectorAll("#eo-titlebar [data-eo-quick]")].filter((b) => !b.hidden).map((b) => b.dataset.eoQuick);
  assert.deepEqual(visibleQuick, ["new", "open", "save", "undo", "cut", "redo"]);
  assert.equal(h.document.querySelector('#eo-titlebar [data-eo-quick="print"]').hidden, true);

  // Toggling showQuickToolbar off hides the titlebar quick group, and 원래대로 restores defaults.
  await run(h, "doc-options");
  await tab(h, "quick");
  check(h, "doc-opt-quick-show", false);
  await confirm(h);
  assert.equal(opts.showQuickToolbar(), false);
  assert.equal(h.document.querySelector("#eo-titlebar .eo-titlebar-quick").hidden, true);
  await run(h, "doc-options");
  await tab(h, "quick");
  h.userClick(byId(h, "btn-doc-opt-quick-reset"));
  await flushAsyncTurns(3);
  h.userClick(byId(h, "btn-doc-opt-quick-reset-quick"));
  await flushAsyncTurns(3);
  await confirm(h);
  assert.equal(opts.showQuickToolbar(), true);
  assert.deepEqual(opts.quickCommands(), ["new", "open", "save", "undo", "redo", "print"]);
  assert.equal(h.document.querySelector("#eo-titlebar .eo-titlebar-quick").hidden, false);

  // Live accessibility status bar reflects current findings when a11yLiveCheck is on.
  const statusA11y = byId(h, "status-a11y-check");
  assert.ok(statusA11y, "status-a11y-check exists");
  assert.equal(statusA11y.hidden, false);
  assert.equal(statusA11y.textContent, "접근성: 계속 진행 가능");

  // Saving drops document properties while the trust center option is on.
  const saved = h.host.__CONSORSOFFICE_SAVE_DOC_META__.collectDocAnnotations(h.editor);
  assert.equal(saved.properties, undefined);

  // Turning the tooltip option back on restores a description on newly hovered items.
  await run(h, "doc-options");
  await tab(h, "display");
  check(h, "doc-opt-doc-tooltips", true);
  await confirm(h);
  h.document.dispatchEvent({ type: "mouseover", bubbles: true, target: comment });
  assert.equal(comment.getAttribute("title"), "메모: HK");
});

test("PD-1119 sync scroll shares the scroll ratio between document windows and updates menu aria-checked", async () => {
  const stored = new Map();
  const localStorage = { getItem: (k) => (stored.has(k) ? stored.get(k) : null), setItem: (k, v) => stored.set(k, String(v)), removeItem: (k) => stored.delete(k) };
  const h = await createRunHarness([p("본문")], { localStorage });
  const actions = h.host.__CONSORSOFFICE_DOC_WINDOW_ACTIONS__;
  const item = studioItem(h.document, "view-sync-scroll");
  const vp = h.document.querySelector(".doc-scroll-container");
  vp.scrollHeight = 1000;
  vp.clientHeight = 200;
  vp.scrollTop = 400;
  assert.equal(actions.syncScroll(), true);
  assert.equal(item.getAttribute("aria-checked"), "true");
  assert.equal(actions.broadcastScroll(), true);
  const saved = JSON.parse(stored.get("consorsoffice.doc-sync-scroll-pos"));
  assert.equal(Math.round(saved.ratio * 100), 50);
  assert.equal(actions.applyRemoteScroll({ ratio: 0.25, at: Date.now(), source: "other-window" }), true);
  assert.equal(vp.scrollTop, 200);
  assert.equal(actions.applyRemoteScroll({ ratio: 9, at: Date.now(), source: "other-window" }), false);

  await run(h, "view-sync-scroll");
  assert.equal(actions.syncScroll(), false);
  assert.equal(item.getAttribute("aria-checked"), "false");
  assert.equal(stored.get("consorsoffice.doc-sync-scroll"), "false");
  assert.equal(byId(h, "status-command-feedback").textContent, "동시 스크롤 꺼짐");
  await run(h, "view-sync-scroll");
  assert.equal(actions.syncScroll(), true);
  assert.equal(item.getAttribute("aria-checked"), "true");
  // DOC View ribbon has the official Window group with all 7 commands in reference order.
  const viewTab = h.document.querySelector('.eo-ribbon-tab[data-ribbon-tab="view"]');
  h.userClick(viewTab);
  await flushAsyncTurns(6);
  const winGroup = h.document.querySelector('#eo-ribbon-tab-body .eo-ribbon-tab-group[aria-label="창"]');
  assert.ok(winGroup, "DOC 보기 탭에 창 그룹이 존재한다");
  assert.deepEqual(
    [...winGroup.querySelectorAll(".eo-ribbon-btn")].map((b) => b.getAttribute("aria-label")),
    ["새 창", "모두 정렬", "나누기", "나란히 보기", "동시 스크롤", "창 위치 다시 정렬", "창 전환"],
  );
  // Clicking 창 전환 opens the document window switcher dropdown with the current window checked.
  const switchBtn = winGroup.querySelector('.eo-ribbon-btn[aria-label="창 전환"]');
  h.userClick(switchBtn);
  await flushAsyncTurns(8);
  const switchMenu = byId(h, "eo-doc-switch-windows-menu");
  assert.ok(switchMenu, "창 전환 드롭다운 메뉴가 생성된다");
  assert.equal(switchMenu.hidden, false);
  const switchItems = [...switchMenu.querySelectorAll(".md-item")];
  assert.ok(switchItems.length >= 1, "현재 문서 창 항목이 나열된다");
  assert.equal(switchItems[0].getAttribute("aria-checked"), "true");
});

test("PD-1119 editing exceptions allow the chosen range under read-only protection, survive the payload, and follow dialog rules", async () => {
  const h = await createRunHarness([p("첫째 문단"), p("둘째 문단")]);
  const review = h.host.__CONSORSOFFICE_DOC_REVIEW_PANE__;
  const first = h.blocks[0];
  const second = h.blocks[1];
  const text = textNodeOf(first);
  h.selection.addRange(rangeOf(text, 0, text, 2));
  await run(h, "doc-restrict-editing");

  const restrictDlg = byId(h, "doc-restrict-dialog");
  const legends = [...restrictDlg.querySelectorAll("legend")].map((el) => el.textContent);
  assert.deepEqual(legends, ["1. 서식 제한", "2. 편집 제한", "예외(선택 사항)", "3. 보호 적용 시작", "사용 권한"]);
  const restrictFooter = [...restrictDlg.querySelectorAll(".dialog-footer button")].map((b) => b.textContent);
  assert.equal(restrictFooter[0], "취소");

  byId(h, "doc-restrict-format-enable").checked = true;
  byId(h, "doc-restrict-enable").checked = true;
  byId(h, "doc-restrict-edit").value = "readOnly";
  h.userClick(byId(h, "btn-doc-restrict-add-exception"));
  await flushAsyncTurns(4);
  assert.match(byId(h, "doc-restrict-exceptions").textContent, /모든 사용자/);
  h.userClick(byId(h, "btn-doc-restrict-start"));
  await flushAsyncTurns(10);

  assert.equal(h.editor.dataset.eoProtection, "readOnly");
  assert.equal(h.editor.dataset.eoFormatRestricted, "true");
  assert.equal(first.dataset.eoPermException, "1");
  assert.equal(first.getAttribute("contenteditable"), "true");
  assert.equal(review.isExceptionEditable(h.editor, text), true);
  assert.equal(review.isExceptionEditable(h.editor, textNodeOf(second)), false);
  assert.equal(review.guardEditing(h.document, h.editor, text), false);
  assert.equal(review.guardEditing(h.document, h.editor, textNodeOf(second)), true);
  const payload = h.host.__CONSORSOFFICE_SAVE_DOC_META__.wordMetaPayload(h.editor.dataset.eoWordMeta);
  assert.equal(payload.docProtection.formatting, true);
  assert.equal(payload.docProtection.exceptions.length, 1);
  assert.deepEqual(
    { from: payload.docProtection.exceptions[0].from, to: payload.docProtection.exceptions[0].to, principal: payload.docProtection.exceptions[0].principal },
    { from: 0, to: 2, principal: "" },
  );
  h.userClick(byId(h, "btn-doc-restrict-clear-exceptions"));
  await flushAsyncTurns(4);
  assert.equal(first.dataset.eoPermException, undefined);
  const cleared = h.host.__CONSORSOFFICE_SAVE_DOC_META__.wordMetaPayload(h.editor.dataset.eoWordMeta);
  assert.equal(cleared.docProtection.exceptions, undefined);
});

test("PD-1119 design dialog footer follows 취소->확인 standard and ribbon theme tiles show distinct palette swatches", async () => {
  const h = await createRunHarness([p("디자인 본문")]);
  await run(h, "doc-design");
  h.userClick(h.document.querySelector("#eo-theme-popup .eo-theme-popup-options"));
  await flushAsyncTurns(6);
  const dlg = byId(h, "doc-design-dialog");
  assert.equal(dlg.open, true);
  const footerBtns = [...dlg.querySelectorAll(".dialog-footer button")].map((b) => b.textContent);
  assert.deepEqual(footerBtns, ["기본값으로 설정", "취소", "확인"]);

  // Verify DOC design ribbon tiles read scheme.colors rather than falling back to reference defaults.
  const designTab = h.document.querySelector('.eo-ribbon-tab[data-ribbon-tab="design"]');
  assert.ok(designTab, "DOC design ribbon tab must exist");
  h.userClick(designTab);
  await flushAsyncTurns(6);
  const tileSwatches = (id) => {
    const tile = h.document.querySelector(`.eo-doc-theme-tile[data-doc-theme="${id}"]`);
    assert.ok(tile, `DOC design ribbon tile ${id} must render`);
    return [...tile.querySelectorAll(".eo-doc-theme-swatch")].map((s) => s.style.backgroundColor);
  };
  const officeSwatches = tileSwatches("office");
  const facetSwatches = tileSwatches("facet");
  const grayscaleSwatches = tileSwatches("grayscale");
  assert.equal(officeSwatches.length, 4);
  assert.notDeepEqual(officeSwatches, facetSwatches);
  assert.notDeepEqual(officeSwatches, grayscaleSwatches);
  assert.notDeepEqual(facetSwatches, grayscaleSwatches);
  // Design ribbon has official Document Formatting controls: 테마, 색, 글꼴, 단락 간격, 효과, 기본값으로 설정.
  for (const label of ["테마", "색", "글꼴", "단락 간격", "효과", "기본값으로 설정", "문서 서식…"]) {
    assert.ok(h.document.querySelector(`#eo-ribbon-tab-body button[aria-label="${label}"]`), `design ribbon button ${label}`);
  }
  // Review ribbon includes 검토 창 and 보호 > 편집 제한.
  h.userClick(h.document.querySelector('.eo-ribbon-tab[data-ribbon-tab="review"]'));
  await flushAsyncTurns(6);
  assert.ok(h.document.querySelector('#eo-ribbon-tab-body .eo-ribbon-btn[aria-label="검토 창"]'), "review ribbon has 검토 창");
  assert.ok(h.document.querySelector('#eo-ribbon-tab-body .eo-ribbon-btn[aria-label="편집 제한"]'), "review ribbon has 편집 제한");
});

test("PD-1119 cross-OS font-width guard: long option selects use --control-width-xl and #doc-design-dialog keeps browse button unclipped", () => {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const tokensCss = readText(path.join(repo, "crates/consorsoffice-app/ui/tokens.css"));
  const shellCss = readText(path.join(repo, "crates/consorsoffice-app/ui/shell.css"));
  const tokens = readTokenMap(tokensCss);

  // Linux Noto Sans CJK KR renders "화면 설명에 기능 설명 표시 안 함" at ~179px and
  // "OpenDocument 텍스트 (*.odt)" above the 163px clientWidth of a 200px (--control-width-lg) select.
  // Both selects must use --control-width-xl (248px) so neither truncates across macOS/Linux/Windows fonts.
  assert.equal(tokenPx(tokens, "--control-width-xl"), 248);
  assert.match(
    shellCss,
    /#doc-options-dialog\s+\.custom-select\[data-select-id="doc-opt-screentip-style"\][\s\S]*?width:\s*var\(--control-width-xl\)/,
    "doc-opt-screentip-style must use --control-width-xl to prevent Linux CJK ellipsis truncation",
  );
  assert.match(
    shellCss,
    /#doc-options-dialog\s+\.custom-select\[data-select-id="doc-opt-save-fmt"\][\s\S]*?width:\s*var\(--control-width-xl\)/,
    "doc-opt-save-fmt must use --control-width-xl to prevent Linux CJK ellipsis truncation",
  );

  // #doc-design-dialog hosts a label (~125px) + gap + 200px (--control-width-lg) select + gap + "테마 찾아보기…" (~114px on Linux)
  // totaling ~455px inside the row (~481px with dialog padding/border). Keep the dialog width >= 490px so neither the button
  // nor its row/body/wrap clips across macOS/Linux/Windows fonts.
  const designWidth = tokenPx(tokens, "--modal-doc-design-dialog-width");
  const lgWidth = tokenPx(tokens, "--control-width-lg");
  assert.ok(
    designWidth >= lgWidth + 290,
    `--modal-doc-design-dialog-width (${designWidth}px) must leave room for label + ${lgWidth}px select + unclipped browse button`,
  );
  assert.match(
    shellCss,
    /#doc-design-dialog\s*\{\s*width:\s*min\(var\(--modal-doc-design-dialog-width\)/,
    "#doc-design-dialog must apply --modal-doc-design-dialog-width",
  );
  assert.match(
    shellCss,
    /#doc-design-dialog\s+#btn-doc-design-browse\s*\{[^}]*flex:\s*0\s+0\s+auto;[^}]*white-space:\s*nowrap;/,
    "#btn-doc-design-browse must not shrink or clip its label",
  );

  // Runtime box-width analyzer accepts xl (248px) custom-select combos alongside sm/md/lg/full.
  const xlCombo = {
    name: 'button[data-select-id="doc-opt-screentip-style"].custom-select-trigger',
    kind: "custom-select",
    classes: ["custom-select-trigger"],
    expectedToken: null,
    box: { left: 200, right: 448, top: 80, bottom: 104, width: 248, height: 24 },
    fillGap: 80,
    leftInset: 0,
    trailing: false,
    inGrid: false,
    iconOnly: false,
    leadingIcon: null,
    colorChip: false,
    label: { name: "label.dialog-label", text: "화면 설명 스타일", relation: "beside", gap: 8, left: 24, right: 192 },
  };
  assert.deepEqual(
    analyzeBoxWidths("#doc-options-dialog", [xlCombo], { sm: 88, md: 136, lg: 200, xl: 248, full: "100%" }),
    [],
    "custom-select using --control-width-xl (248px) must pass box-width-class guard",
  );
});
