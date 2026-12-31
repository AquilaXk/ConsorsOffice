import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule, studioItem } from "./test-support/modules.mjs";
import { readText } from "./test-support/read-text.mjs";
import { withoutAtRuleBlocks } from "./test-support/css-rules.mjs";

// 5단계(C13·C08·C09·C10·C11·C12·C23): 상태바, 로컬 백스테이지, 단축키 표기, 상황 메뉴, 대화상자 배치.

const UI = (name) => readText(fileURLToPath(new URL(`../crates/consorsoffice-app/ui/${name}`, import.meta.url)));
const TOKENS = withoutAtRuleBlocks(UI("tokens.css"));
const SHELL = UI("shell.css");
const HTML = UI("index.html");

function contrast(fg, bg) {
  const lum = (hex) => {
    const clean = String(hex).trim().replace(/^#/, "");
    const nums = [0, 2, 4].map((i) => parseInt(clean.slice(i, i + 2), 16) / 255);
    const channels = nums.map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
  };
  const a = lum(fg);
  const b = lum(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function themeTokens(theme) {
  const darkAt = TOKENS.indexOf('\n:root[data-theme-effective="dark"] {');
  const map = new Map([...TOKENS.slice(0, darkAt).matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)].map((m) => [m[1], m[2].trim()]));
  if (theme === "dark") {
    for (const m of TOKENS.slice(darkAt).matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) map.set(m[1], m[2].trim());
  }
  const resolve = (value, depth = 0) => {
    const ref = /^var\((--[a-z0-9-]+)\)$/i.exec(value);
    return ref && map.has(ref[1]) && depth < 8 ? resolve(map.get(ref[1]), depth + 1) : value;
  };
  for (const key of map.keys()) map.set(key, resolve(map.get(key)));
  return map;
}

test("phase5 tokens: status bar 23px, backstage 215px, dialogs 570/560 and 540/640, check/radio contrast", () => {
  for (const [name, value] of [
    ["--statusbar-height", "23px"],
    ["--statusbar-zoom-label-width", "44px"],
    ["--statusbar-zoom-label-height", "18px"],
    ["--statusbar-view-btn-width", "32px"],
    ["--statusbar-view-btn-height", "20px"],
    ["--backstage-side-width", "215px"],
    ["--numfmt-dialog-width", "570px"],
    ["--numfmt-dialog-height", "500px"],
    ["--page-setup-dialog-width", "540px"],
    ["--page-setup-dialog-height", "640px"],
    ["--control-height-sm", "24px"],
    ["--stepper-width", "16px"],
    ["--checkbox-size", "12px"],
    ["--radio-dot-size", "4px"],
  ]) {
    assert.match(TOKENS, new RegExp(`${name}:\\s*${value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")};`), `${name}=${value}`);
  }
  assert.match(SHELL, /#sheet-numfmt-dialog \.dialog-title, #doc-page-setup-dialog \.dialog-title \{[^}]*justify-content:\s*center;/);
  assert.match(SHELL, /#sheet-numfmt-dialog \.dialog-tabs, #doc-page-setup-dialog \.dialog-tabs \{[^}]*justify-content:\s*center;/);
  for (const theme of ["light", "dark"]) {
    const t = themeTokens(theme);
    const checkBg = t.get("--accent-strong");
    const checkInk = t.get("--ui-text-on-accent");
    assert.ok(contrast(theme === "dark" ? t.get("--ui-bg") : checkInk, checkBg) >= 4.5, `${theme} checkbox/check contrast`);
    assert.ok(contrast(checkBg, t.get("--color-surface")) >= 3, `${theme} radio dot/box contrast`);
  }
});

test("C13: module status bars show page/word/char/language/track, sheet ready, slide position, view toggles and save state", async () => {
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-phase5-status" });
  await flushAsyncTurns(8);
  const { document } = h;
  const byId = (id) => document.getElementById(id);
  assert.equal(byId("status-studio-pos").textContent, "1/1 페이지");
  assert.equal(byId("status-word-count").hidden, false);
  assert.match(byId("status-word-count").textContent, /^\d+개 단어$/);
  assert.match(byId("status-char-count").textContent, /^\d+자$/);
  assert.equal(byId("status-doc-language").textContent, "한국어");
  assert.equal(byId("status-track-changes").textContent, "변경 내용 추적:해제");
  assert.equal(byId("status-save-state").textContent, "저장됨");
  const docViewButtons = [...byId("status-doc-views").querySelectorAll("button")];
  assert.equal(docViewButtons.length, 4, "DOC 4 view icons");
  assert.ok(byId("btn-doc-status-ruler") && byId("btn-doc-status-grid"));

  const editor = byId("doc-editor");
  editor.querySelector("p").textContent = "하나 둘 셋";
  editor.dispatchEvent({ type: "input", target: editor, bubbles: true });
  await flushAsyncTurns(6);
  const counted = h.host.__CONSORSOFFICE_DOC_WORD_COUNT__.count(editor, { lines: false });
  assert.equal(byId("status-char-count").textContent, `${counted.charsWithoutSpaces}자`);
  assert.ok(counted.charsWithoutSpaces > 0);
  assert.equal(byId("status-word-count").textContent, "3개 단어");

  h.userClick(studioItem(document, "review-track"));
  await flushAsyncTurns(4);
  assert.equal(byId("status-track-changes").textContent, "변경 내용 추적:켜짐");

  assert.equal(byId("app").dataset.docRuler, "hidden", "DOC 눈금자는 기본 숨김");
  assert.equal(byId("btn-doc-status-ruler").getAttribute("aria-pressed"), "false");
  h.userClick(byId("btn-doc-status-ruler"));
  await flushAsyncTurns(4);
  assert.equal(byId("app").dataset.docRuler, undefined);
  assert.equal(byId("btn-doc-status-ruler").getAttribute("aria-pressed"), "true");
  h.userClick(byId("btn-doc-status-ruler"));
  await flushAsyncTurns(4);
  assert.equal(byId("app").dataset.docRuler, "hidden");
  assert.equal(byId("btn-doc-status-ruler").getAttribute("aria-pressed"), "false");
  h.userClick(byId("btn-doc-status-grid"));
  await flushAsyncTurns(2);
  assert.equal(byId("btn-doc-status-grid").getAttribute("aria-pressed"), "true");
  assert.equal(byId("btn-toggle-doc-grid").getAttribute("aria-pressed"), "true");

  switchModule(document, "SHEET");
  await flushAsyncTurns(6);
  assert.equal(byId("status-sheet-ready").textContent, "준비");
  assert.equal(byId("status-sheet-views").querySelectorAll("button").length, 3);

  switchModule(document, "SLIDE");
  await flushAsyncTurns(6);
  assert.equal(byId("status-slide-pos").textContent, "슬라이드 1/1");
  assert.equal(byId("status-slide-language").textContent, "한국어");
  assert.equal(byId("status-slide-views").querySelectorAll("button").length, 5);
  assert.equal(byId("btn-slide-status-ruler").getAttribute("aria-pressed"), "true");
  h.userClick(byId("btn-slide-status-ruler"));
  await flushAsyncTurns(4);
  assert.equal(byId("btn-slide-status-ruler").getAttribute("aria-pressed"), "false");
  assert.equal(document.querySelector('#menu-bar .md-item[data-slide-act="view-ruler"]').getAttribute("aria-checked"), "false");
});

test("C08: file tab opens a local-only backstage with recent list, kind filter, Esc/back and real commands", async () => {
  const opened = [];
  const entries = [
    { id: "a1", name: "예산.xlsx", kind: "SHEET" },
    { id: "a2", name: "보고서.docx", kind: "DOC" },
    { id: "a3", name: "발표.pptx", kind: "SLIDE" },
  ];
  const h = await createWorkspaceHarness({
    search: "?module=DOC&win=w-phase5-backstage",
    platform: "MacIntel",
    shellCommands: {
      list_recent_documents: () => entries,
      open_recent_document: (args) => { opened.push(args); return { status: "opened" }; },
      open_document_window: () => null, open_file_in_new_window: () => null, take_pending_open: () => null,
      report_window_state: () => null, close_current_window: () => null,
    },
  });
  await flushAsyncTurns(20);
  const { document, userClick } = h;
  const byId = (id) => document.getElementById(id);
  const backstage = byId("eo-file-backstage");
  const fileTab = document.querySelector('.eo-ribbon-tab[data-ribbon-tab="file"]');
  assert.equal(backstage.hidden, true);
  fileTab.focus?.();
  userClick(fileTab);
  await flushAsyncTurns(8);
  assert.equal(backstage.hidden, false);
  const nav = [...backstage.querySelectorAll(".file-backstage-nav-item")].map((b) => b.textContent.trim());
  assert.deepEqual(nav, ["새 문서", "열기", "저장", "다른 이름으로 저장", "내보내기", "인쇄", "문서 정보", "옵션"]);
  assert.ok(!/공유 문서|중요 문서|전자 메일/.test(backstage.textContent), "no cloud or email entries");
  assert.deepEqual([...backstage.querySelectorAll(".file-backstage-center-item")].map((b) => b.textContent.trim()), ["최근 문서", "내 컴퓨터"]);
  const items = () => [...backstage.querySelectorAll(".file-backstage-recent-item")];
  assert.deepEqual(items().map((i) => i.querySelector(".file-backstage-recent-name").textContent), ["예산.xlsx", "보고서.docx", "발표.pptx"]);
  assert.equal(byId("eo-backstage-filter").parentElement.textContent.trim(), "WORD만 보기");
  const filter = byId("eo-backstage-filter");
  filter.checked = true;
  filter.dispatchEvent({ type: "change", target: filter });
  assert.deepEqual(items().map((i) => i.querySelector(".file-backstage-recent-name").textContent), ["보고서.docx"]);
  userClick(items()[0]);
  await flushAsyncTurns(4);
  assert.equal(backstage.hidden, true, "picking a recent item closes the backstage");
  assert.deepEqual(opened.at(-1), { id: "a2" });

  userClick(fileTab);
  await flushAsyncTurns(4);
  userClick(byId("eo-backstage-back"));
  assert.equal(backstage.hidden, true, "back arrow closes");
  assert.equal(document.activeElement, fileTab, "focus returns to the file tab");

  userClick(fileTab);
  await flushAsyncTurns(4);
  document.dispatchEvent({ type: "keydown", key: "Escape", target: document.activeElement, preventDefault() {}, stopPropagation() {} });
  assert.equal(backstage.hidden, true, "Escape closes");

  userClick(fileTab);
  await flushAsyncTurns(4);
  userClick(backstage.querySelector('[data-backstage-action="new"]'));
  assert.equal(byId("eo-backstage-title").textContent, "새 문서");
  assert.equal(backstage.querySelectorAll(".file-backstage-panel-item").length, 9);
  userClick(backstage.querySelector('[data-backstage-action="export"]'));
  assert.equal(byId("eo-backstage-title").textContent, "내보내기");
  assert.ok(backstage.querySelectorAll(".file-backstage-panel-item").length >= 3);
  userClick(backstage.querySelector('[data-backstage-action="print"]'));
  assert.equal(byId("eo-backstage-title").textContent, "인쇄");
  assert.ok([...backstage.querySelectorAll(".file-backstage-panel-item")].some((b) => b.textContent.trim().startsWith("인쇄")));
  const saveAs = document.querySelector('.md-item[data-studio-menu-cmd="studio-save-as"]');
  let saveAsCalls = 0;
  const origClick = saveAs.click;
  saveAs.click = () => { saveAsCalls += 1; };
  try {
    userClick(backstage.querySelector('[data-backstage-action="save-as"]'));
    assert.equal(saveAsCalls, 1);
    assert.equal(backstage.hidden, true);
  } finally {
    saveAs.click = origClick;
  }
});

test("C09: web menus use platform glyphs on macOS and ribbon tooltips carry the same shortcut", async () => {
  const mac = await createWorkspaceHarness({ search: "?module=DOC&win=w-phase5-shortcuts", platform: "MacIntel" });
  await flushAsyncTurns(8);
  const { document, userClick } = mac;
  const open = document.getElementById("eo-quick-open");
  assert.equal(open.getAttribute("title"), "열기 (⌘O)");
  assert.equal(document.querySelector(".md-item[data-file-open='true'] .md-shortcut").textContent, "⌘O");
  userClick(document.querySelector('.eo-ribbon-tab[data-ribbon-tab="view"]'));
  await flushAsyncTurns(4);
  const zoomBtn = document.querySelector('#eo-ribbon-tab-body .eo-ribbon-btn[aria-label="확대/축소"]');
  assert.ok(zoomBtn, "view tab zoom command");
  assert.equal(zoomBtn.title, "확대/축소 (⌘+)");
  const win = await createWorkspaceHarness({ search: "?module=DOC&win=w-phase5-shortcuts-win", platform: "Win32" });
  await flushAsyncTurns(8);
  assert.equal(win.document.getElementById("eo-quick-open").getAttribute("title"), "열기 (Ctrl+O)");
  const menu = HTML.slice(HTML.indexOf('<div class="studio-menubar"'), HTML.indexOf('class="topbar-actions"'));
  assert.ok(menu.includes("새 문서") && menu.includes("열기…"), "text menu row is kept");
  for (const file of ["items.rs", "items_doc.rs", "items_sheet.rs", "items_slide.rs"]) {
    const rust = readText(fileURLToPath(new URL(`../crates/consorsoffice-desktop/src/native_menu/${file}`, import.meta.url)));
    assert.ok(!/Drive|업그레이드|공유 문서|전자 메일/.test(rust), `${file} has no cloud/account item`);
  }
});

test("C10: DOC/SHEET/SLIDE context menus have icons, shortcuts, sections and working new actions", async () => {
  const docH = await createWorkspaceHarness({ search: "?module=DOC&win=w-phase5-ctx-doc", platform: "MacIntel" });
  await flushAsyncTurns(8);
  const doc = docH.document;
  const p = doc.querySelector("#doc-editor p");
  p.dispatchEvent({ type: "contextmenu", target: p, clientX: 120, clientY: 140, bubbles: true, cancelable: true });
  const docMenu = doc.getElementById("doc-context-menu");
  assert.equal(docMenu.hidden, false);
  const docLabels = [...docMenu.querySelectorAll(":scope > .md-item, :scope > .md-sub")].map((el) => el.querySelector(":scope > .md-label").textContent);
  assert.deepEqual(docLabels, ["잘라내기", "복사하기", "붙여넣기", "붙여넣기 옵션", "글꼴…", "단락…", "텍스트 방향…", "기호 삽입…", "하이퍼링크", "새 메모…", "코파일럿 편집…", "코파일럿", "자동 완성"]);
  assert.equal(docMenu.querySelectorAll(":scope > .md-sep").length, 6, "six section separators make seven sections");
  const docSections = [];
  let section = [];
  for (const child of docMenu.children) {
    if (child.classList.contains("md-sep")) {
      docSections.push(section);
      section = [];
    } else {
      section.push(child.querySelector(":scope > .md-label")?.textContent);
    }
  }
  docSections.push(section);
  assert.deepEqual(docSections, [
    ["잘라내기", "복사하기", "붙여넣기", "붙여넣기 옵션"],
    ["글꼴…", "단락…"],
    ["텍스트 방향…"],
    ["기호 삽입…"],
    ["하이퍼링크"],
    ["새 메모…"],
    ["코파일럿 편집…", "코파일럿", "자동 완성"],
  ], "context menu sections: edit / format / direction / symbol / link / note / copilot+autocomplete");
  assert.ok(docMenu.querySelector('[data-icon] svg'), "left icons render");
  assert.equal(docMenu.querySelector(".md-item .md-shortcut")?.textContent, "⌘X");
  assert.equal(docMenu.querySelector('[data-icon="link"]')?.closest(".md-item")?.querySelector(".md-shortcut")?.textContent, "⌘K");
  const rowByLabel = (menu, text) => [...menu.querySelectorAll(".md-item, .md-sub")].find((row) => row.querySelector(":scope > .md-label")?.textContent === text);
  for (const label of ["글꼴…", "단락…"]) {
    const slot = rowByLabel(docMenu, label).querySelector(":scope > .md-icon");
    assert.equal(slot?.querySelector?.("svg") ?? null, null, `DOC context ${label} keeps the reference blank icon column`);
    assert.equal(slot?.dataset?.icon, undefined, `DOC context ${label} has no icon name`);
  }
  assert.equal(rowByLabel(docMenu, "붙여넣기 옵션").querySelector(":scope > .md-icon")?.querySelector("svg") ?? null, null, "paste options follows the reference with no icon");
  assert.equal(rowByLabel(docMenu, "새 메모…").querySelector(":scope > .md-icon").dataset.icon, "new-note", "새 메모 uses the reference sticky-note icon");
  assert.equal(rowByLabel(docMenu, "기호 삽입…").querySelector(":scope > .md-icon").dataset.icon, "symbols", "기호 uses the Omega icon");
  assert.equal(rowByLabel(docMenu, "자동 완성").querySelector(":scope > .md-icon").dataset.icon, "autocomplete", "자동 완성 uses the reference text-box pencil icon");
  assert.ok(rowByLabel(docMenu, "자동 완성").querySelector(":scope > .md-arrow"), "자동 완성 opens a submenu");
  const docIcons = doc.defaultView.__CONSORSOFFICE_ICONS__.ICONS;
  assert.ok(docIcons.symbols.length >= 3, "symbols draws the Omega glyph");
  assert.ok(docIcons["new-note"].layers.length === 2 && docIcons["new-note"].layers[0].fill === "#FEF0C7" && docIcons["new-note"].layers[1].stroke === "#C27803", "new-note draws the two-tone comment bubble");
  const pasteOpt = [...docMenu.querySelectorAll(":scope > .md-sub")].find((el) => el.querySelector(":scope > .md-label").textContent === "붙여넣기 옵션");
  assert.equal(pasteOpt.querySelectorAll(".md-sub-panel .md-item").length, 4);
  const dirItem = [...docMenu.querySelectorAll(".md-item")].find((el) => el.querySelector(":scope > .md-label")?.textContent === "텍스트 방향…");
  docH.userClick(dirItem);
  await flushAsyncTurns(4);
  assert.equal(p.getAttribute("dir"), "rtl", "text direction toggles the current paragraph");

  const sheetH = await createWorkspaceHarness({ search: "?module=SHEET&win=w-phase5-ctx-sheet", platform: "MacIntel" });
  await flushAsyncTurns(8);
  const sd = sheetH.document;
  const td = sd.querySelector('#pane-sheet td[data-cell="B2"]');
  td.dispatchEvent({ type: "contextmenu", target: td, clientX: 50, clientY: 50, bubbles: true });
  const sheetMenu = sd.getElementById("sheet-cell-menu");
  assert.equal(sheetMenu.hidden, false);
  const sheetLabels = [...sheetMenu.children].filter((c) => !c.classList.contains("md-sep")).map((c) => c.querySelector(":scope > .md-label").textContent);
  assert.deepEqual(sheetLabels, ["잘라내기", "복사하기", "붙여넣기", "붙여넣기 옵션", "삽입…", "삭제…", "내용 지우기", "정렬", "메모 삽입", "셀 서식…", "하이퍼링크", "자동 완성", "코파일럿 편집…", "코파일럿"]);
  assert.equal(sheetMenu.querySelector('[data-sheet-ctx="cell-format"] .md-shortcut').textContent, "⌘1");
  assert.equal(sheetMenu.querySelector('[data-sheet-ctx="link-edit"] .md-shortcut').textContent, "⌘H");
  assert.equal(sheetMenu.querySelector('[data-sheet-ctx="cell-insert"] .md-shortcut').textContent, "⌘I");
  assert.equal(sheetMenu.querySelector('[data-sheet-ctx="cell-delete"] .md-shortcut').textContent, "⌘D");
  assert.equal(sheetMenu.querySelector('[data-sheet-ctx="clear-contents"] .md-shortcut').textContent, "⌘N");
  assert.ok(sheetMenu.querySelector('[data-sheet-ctx="clip-cut"] .md-icon svg'), "sheet context icon");
  for (const act of ["cell-insert", "cell-delete", "clear-contents", "cell-format"]) {
    assert.ok(sheetMenu.querySelector(`[data-sheet-ctx="${act}"] .md-icon svg`), `SHEET context ${act} icon`);
  }
  const pasteOptions = [...sheetMenu.querySelectorAll(":scope > .md-sub")].find((sub) => sub.querySelector(":scope > .md-label").textContent === "붙여넣기 옵션");
  assert.equal(pasteOptions.querySelector(":scope > .md-icon").querySelector("svg"), null, "SHEET paste options row has no icon");
  assert.equal(sheetMenu.querySelectorAll(".md-icon svg").length, 12, "SHEET menu paints only the reference icon rows plus PD-1129 copilot rows (paste options/sort stay blank)");
  assert.equal(sheetMenu.querySelector('[data-sheet-ctx="note-insert"] .md-icon').dataset.icon, "new-note", "SHEET note insert uses the sticky-note icon");

  const slideH = await createWorkspaceHarness({ search: "?module=SLIDE&win=w-phase5-ctx-slide", platform: "MacIntel" });
  await flushAsyncTurns(10);
  const sl = slideH.document;
  const thumb = sl.querySelector("#slide-thumb-list .slide-thumb");
  thumb.dispatchEvent({ type: "contextmenu", target: thumb, clientX: 40, clientY: 60, bubbles: true, cancelable: true });
  const slideMenu = sl.getElementById("slide-context-menu");
  assert.equal(slideMenu.hidden, false);
  assert.equal(slideMenu.querySelectorAll("#slide-ctx-thumb-group .md-icon").length, 0, "SLIDE context thumbnail menu matches the reference with no icons");
  const actions = [...slideMenu.querySelectorAll("#slide-ctx-thumb-group [data-slide-action]")].map((b) => b.dataset.slideAction);
  for (const act of ["cut", "copy", "paste", "new", "duplicate", "delete", "section-add", "background", "hide"]) assert.ok(actions.includes(act), act);
  slideH.userClick(slideMenu.querySelector('[data-slide-action="copy"]'));
  await flushAsyncTurns(4);
  thumb.dispatchEvent({ type: "contextmenu", target: thumb, clientX: 40, clientY: 60, bubbles: true, cancelable: true });
  slideH.userClick(slideMenu.querySelector('[data-slide-action="paste"]'));
  await flushAsyncTurns(6);
  assert.equal(sl.querySelectorAll("#slide-thumb-list .slide-thumb").length, 2, "slide copy/paste adds a slide");
});

test("C11/C12/C23: dialog tabs, footer hierarchy, merged fill pane, page setup tabs and preview", async () => {
  const sheetH = await createWorkspaceHarness({ search: "?module=SHEET&win=w-phase5-dialogs-sheet" });
  await flushAsyncTurns(8);
  sheetH.userClick(sheetH.document.querySelector('[data-sheet-numfmt="dialog"]'));
  await flushAsyncTurns(4);
  const sd = sheetH.document;
  assert.deepEqual([...sd.querySelectorAll("#sheet-numfmt-dialog [data-fmt-tab]")].map((t) => t.textContent), ["표시 형식", "맞춤", "글꼴", "테두리 및 채우기", "보호"]);
  const numFooter = [...sd.querySelectorAll("#sheet-numfmt-dialog .dialog-footer .dialog-btn")].map((b) => b.textContent.trim());
  assert.deepEqual(numFooter, ["취소", "확인"], "cancel left, primary confirm right");
  assert.equal(sd.querySelector("#sheet-numfmt-dialog .dialog-footer .dialog-btn-primary").textContent.trim(), "확인");
  sd.querySelector('[data-fmt-tab="border"]').click();
  assert.equal(sd.querySelector('[data-fmt-pane="border"]').hidden, false);
  assert.equal(sd.querySelector('[data-fmt-pane="fill"]').hidden, false, "border and fill share one tab");
  sd.getElementById("sheet-numfmt-dialog").close();

  const docH = await createWorkspaceHarness({ search: "?module=DOC&win=w-phase5-dialogs-doc" });
  await flushAsyncTurns(8);
  const dd = docH.document;
  docH.userClick(studioItem(dd, "layout-paper"));
  await flushAsyncTurns(4);
  assert.deepEqual([...dd.querySelectorAll("#doc-ps-tabs [data-ps-tab]")].map((t) => t.textContent), ["여백", "용지", "레이아웃", "문자 수/줄 수"]);
  assert.equal(dd.getElementById("doc-ps-preview-section").hidden, false, "DOC page setup has the shared paper preview");
  const docFooter = [...dd.querySelectorAll("#doc-page-setup-dialog .dialog-footer .dialog-btn")].map((b) => b.textContent.trim());
  assert.deepEqual(docFooter, ["기본값으로 설정(D)", "취소", "확인"]);
  assert.equal(dd.querySelector("#doc-page-setup-dialog .dialog-footer .dialog-btn-primary").textContent.trim(), "확인");
  const marginPaneLabels = [...dd.querySelectorAll('#doc-page-setup-dialog [data-ps-pane="margins"] .dialog-section-title')].filter((el) => !el.closest("[hidden]")).map((el) => el.textContent);
  assert.deepEqual(marginPaneLabels, ["여백", "용지 방향", "페이지"], "margins tab sections match the reference");
  assert.equal(dd.getElementById("doc-ps-paper-title").textContent, "용지 크기(R):");
  assert.equal(dd.getElementById("doc-ps-orient-title").textContent, "용지 방향");
});
