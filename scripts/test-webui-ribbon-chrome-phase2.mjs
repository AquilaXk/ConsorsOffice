import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { cssDeclarations } from "./test-support/css-declarations.mjs";
import { readText } from "./test-support/read-text.mjs";

// 상단 리본 크롬 골격(2단계 1단계): DOC/SHEET/SLIDE 공통 3단 구조, 모듈별 탭 목록, 빠른 실행, 파일 탭 연결,
// 기존 명령을 호출하는 탭 본문, HWP/Pages 비침범.

const UI_DIR = new URL("../crates/consorsoffice-app/ui/", import.meta.url);
const readUi = (name) => readText(fileURLToPath(new URL(name, UI_DIR)));

async function openModule(module) {
  const harness = await createWorkspaceHarness({ search: `?module=${module}&win=w-ribbon-${module.toLowerCase()}` });
  await flushAsyncTurns(10);
  return harness;
}

test("상단 크롬 치수 토큰과 3단 골격 CSS가 참조 실측(38+32+80, 탭 막대 25×3)으로 정의된다", () => {
  const tokens = new Map(cssDeclarations(readUi("tokens.css")));
  assert.equal(tokens.get("--ribbon-titlebar-height"), "38px");
  assert.equal(tokens.get("--ribbon-tabs-height"), "32px");
  assert.equal(tokens.get("--ribbon-body-height"), "80px");
  assert.equal(tokens.get("--ribbon-tab-mark-width"), "25px");
  assert.equal(tokens.get("--ribbon-tab-mark-height"), "3px");
  const shell = readUi("shell.css");
  assert.match(shell, /#app\[data-eo-ribbon-chrome="true"\] > #menu-bar \{[^}]*grid-template-rows: var\(--ribbon-titlebar-height\) var\(--ribbon-tabs-height\);/);
  assert.match(shell, /\.eo-ribbon-tab-mark \{[^}]*width: var\(--ribbon-tab-mark-width\);[^}]*height: var\(--ribbon-tab-mark-height\);/);
  assert.match(shell, /\.eo-ribbon-tab\[aria-selected="true"\] \.eo-ribbon-tab-mark \{ display: block; \}/);
  assert.ok(!/--accent-doc\s*:/.test(shell) && !/--accent-slide\s*:/.test(shell) && !/--accent-sheet\s*:/.test(shell), "모듈별 강조색 토큰을 shell.css에 정의하지 않는다");
});

test("DOC·SHEET·SLIDE 탭 목록과 개수가 정확하고 HWP·PDF에는 리본 크롬이 켜지지 않는다", async () => {
  const expected = {
    DOC: ["파일", "홈", "삽입", "디자인", "레이아웃", "참조", "검토", "보기", "펜", "AI 도구"],
    SHEET: ["파일", "홈", "삽입", "페이지 레이아웃", "수식", "데이터", "검토", "보기", "펜", "AI 도구"],
    SLIDE: ["파일", "홈", "삽입", "아트 스페이스", "디자인", "전환", "애니메이션", "슬라이드 쇼", "검토", "보기", "펜", "AI 도구"],
  };
  const { document } = await openModule("DOC");
  for (const mod of ["DOC", "SHEET", "SLIDE"]) {
    switchModule(document, mod);
    await flushAsyncTurns(8);
    const app = document.getElementById("app");
    assert.equal(app.dataset.eoRibbonChrome, "true", mod);
    const tabs = [...document.querySelectorAll("#eo-ribbon-tabs .eo-ribbon-tab")];
    assert.deepEqual(tabs.map((el) => el.textContent.trim()), expected[mod], `${mod} 탭 목록`);
    assert.equal(tabs.filter((el) => el.getAttribute("aria-selected") === "true").length, 1, `${mod} 활성 탭 하나`);
    assert.equal(tabs.find((el) => el.getAttribute("aria-selected") === "true")?.dataset.ribbonTab, "home");
    assert.ok(tabs.every((el) => el.getAttribute("role") === "tab"));
    assert.equal(document.getElementById("eo-ribbon-tabs").hidden, false);
  }
  for (const mod of ["PDF", "HWP"]) {
    switchModule(document, mod);
    await flushAsyncTurns(8);
    const app = document.getElementById("app");
    assert.equal(app.dataset.eoRibbonChrome, undefined, `${mod}: 리본 크롬 없음`);
    assert.equal(document.getElementById("eo-ribbon-tabs").hidden, true, `${mod}: 탭 줄 숨김`);
  }
});

test("Pages 창도 리본 크롬과 Pages 전용 아이콘·탭을 사용한다 (PD-533)", async () => {
  const { document } = await openModule("DOC");
  assert.equal(document.getElementById("app").dataset.eoRibbonChrome, "true");
  document.getElementById("doc-editor").dataset.eoDocFlavor = "pages";
  switchModule(document, "DOC");
  await flushAsyncTurns(8);
  assert.equal(document.getElementById("app").dataset.eoRibbonChrome, "true");
  assert.equal(document.getElementById("eo-ribbon-tabs").hidden, false);
  assert.equal(document.getElementById("eo-titlebar-file-icon").dataset.icon, "file-pages");
  assert.equal(document.getElementById("eo-ribbon-tabs").getAttribute("aria-label"), "Pages 문서 리본 탭");
});

test("탭 전환은 활성 표시·본문을 바꾸고 탭 본문 버튼은 기존 명령을 호출한다", async () => {
  const { document, userClick } = await openModule("DOC");
  const insertTab = document.querySelector('.eo-ribbon-tab[data-ribbon-tab="insert"]');
  userClick(insertTab);
  assert.equal(insertTab.getAttribute("aria-selected"), "true");
  assert.equal(document.getElementById("app").dataset.eoRibbonTab, "insert");
  const body = document.getElementById("eo-ribbon-tab-body");
  assert.equal(body.hidden, false);
  const buttons = [...body.querySelectorAll(".eo-ribbon-btn")];
  assert.ok(buttons.length >= 8, "삽입 탭에 기존 명령 버튼 그룹");
  const target = document.querySelector('#icon-toolbar [data-studio-cmd="insert-table"]');
  let calls = 0;
  const orig = target.click;
  target.click = () => { calls += 1; };
  try {
    const tableBtn = buttons.find((btn) => btn.getAttribute("aria-label") === "표");
    assert.ok(tableBtn, "표 버튼");
    userClick(tableBtn);
    assert.equal(calls, 1);
  } finally {
    target.click = orig;
  }
  userClick(document.querySelector('.eo-ribbon-tab[data-ribbon-tab="home"]'));
  assert.equal(document.getElementById("eo-ribbon-tab-body").hidden, true);
  assert.equal(document.getElementById("app").dataset.eoRibbonTab, "home");
});

test("DOC 레이아웃 리본에는 단락 단추가 없고 명령 레지스트리의 단락 명령은 그대로 동작한다", async () => {
  const { document, userClick, host } = await openModule("DOC");
  userClick(document.querySelector('.eo-ribbon-tab[data-ribbon-tab="layout"]'));
  assert.equal(document.querySelector('#eo-ribbon-tab-body .eo-ribbon-btn[aria-label="단락…"]'), null, "DOC 레이아웃 탭에서 단락 단추를 뺀다");
  assert.equal(host.__CONSORSOFFICE_COMMAND_REGISTRY__.has("doc.paragraph-dialog"), true);
  userClick(document.querySelector('#eo-ribbon-tab-body .eo-ribbon-btn[aria-label="레이아웃 설정"]'));
  assert.equal(document.getElementById("doc-layout-settings-dialog").open, true);
});

test("명령 레지스트리는 리본·메뉴·포인터가 같은 명령 ID를 찾게 한다", async () => {
  const { document, userClick, host } = await openModule("SLIDE");
  const registry = host.__CONSORSOFFICE_COMMAND_REGISTRY__;
  userClick(document.querySelector('.eo-ribbon-tab[data-ribbon-tab="insert"]'));
  const button = document.querySelector('#eo-ribbon-tab-body .eo-ribbon-btn[aria-label="텍스트 상자"]');
  assert.equal(button.dataset.eoCommand, "slide.insert-textbox");
  assert.equal(registry.has("slide.insert-textbox"), true);
  assert.equal(registry.elementFor("slide.insert-textbox"), button, "the pointer finds the visible ribbon element by command id");
  const legacy = document.querySelector('.md-item[data-slide-act="insert-textbox"]');
  assert.equal(legacy.dataset.eoCommand, "slide.insert-textbox", "the legacy menu item carries the same command id");
});

test("파일 탭은 백스테이지를 열고 다시 누르면 닫는다", async () => {
  const { document, userClick } = await openModule("DOC");
  const fileTab = document.querySelector('.eo-ribbon-tab[data-ribbon-tab="file"]');
  const backstage = document.getElementById("eo-file-backstage");
  assert.ok(backstage, "backstage markup exists");
  assert.equal(backstage.hidden, true);
  userClick(fileTab);
  assert.equal(backstage.hidden, false, "the file tab opens the full-window backstage");
  userClick(fileTab);
  assert.equal(backstage.hidden, true, "a second click closes it");
});

test("빠른 실행 버튼은 현재 모듈의 새 문서·열기·저장·실행 취소·다시 실행·인쇄 명령을 호출한다", async () => {
  const { document, userClick } = await openModule("SHEET");
  const selectors = {
    new: '.md-item[data-window-new="SHEET"]',
    open: '.md-item[data-file-open="true"]',
    save: '.md-item[data-studio-menu-cmd="studio-save"]',
    undo: '.md-item[data-studio-menu-cmd="studio-undo"]',
    redo: '.md-item[data-studio-menu-cmd="studio-redo"]',
    print: '.md-item[data-studio-menu-cmd="print"]',
  };
  for (const [kind, selector] of Object.entries(selectors)) {
    const target = document.querySelector(selector);
    assert.ok(target, selector);
    let calls = 0;
    const orig = target.click;
    target.click = () => { calls += 1; };
    try {
      userClick(document.querySelector(`#eo-titlebar [data-eo-quick="${kind}"]`));
      assert.equal(calls, 1, kind);
    } finally {
      target.click = orig;
    }
  }
});

test("텍스트 글리프 아이콘은 선 SVG 아이콘으로 바뀌고 접근성 이름을 유지한다", async () => {
  const html = readUi("index.html");
  assert.ok(!html.includes("tb-icon-text"), "텍스트 글리프 아이콘 없음");
  const { document } = await openModule("DOC");
  for (const id of ["btn-toggle-ctrl-marks", "btn-toggle-para-marks", "btn-toggle-doc-grid"]) {
    const el = document.getElementById(id);
    assert.ok(el.getAttribute("aria-label"), `${id} 이름`);
  }
  for (const selector of [
    '#icon-toolbar [data-studio-cmd="para-numbering"]',
    '#icon-toolbar [data-studio-cmd="para-bullet"]',
    '#icon-toolbar [data-studio-cmd="para-checklist"]',
    '#icon-toolbar [data-sheet-numfmt="accounting"]',
    '#icon-toolbar [data-sheet-numfmt="comma"]',
    '#icon-toolbar [data-sheet-look="font-size-up"]',
    '#icon-toolbar [data-sheet-look="font-size-down"]',
  ]) {
    const btn = document.querySelector(selector);
    assert.ok(btn.querySelector(".tb-icon-svg svg.eo-icon"), `${selector} 선 아이콘`);
    assert.ok(btn.getAttribute("aria-label"), `${selector} 이름`);
  }
});

test("리본 탭 줄은 화살표 키로 탭 사이를 이동한다", async () => {
  const { document } = await openModule("DOC");
  const list = document.getElementById("eo-ribbon-tabs");
  const homeTab = document.querySelector('.eo-ribbon-tab[data-ribbon-tab="home"]');
  homeTab.focus?.();
  const ev = { type: "keydown", key: "ArrowRight", target: homeTab, preventDefault() {} };
  for (const fn of list._listeners.get("keydown") || []) fn(ev);
  assert.equal(document.getElementById("app").dataset.eoRibbonTab, "insert");
  const selected = document.querySelector('.eo-ribbon-tab[aria-selected="true"]');
  assert.equal(selected.dataset.ribbonTab, "insert");
});

test("80px 리본 큰 단추 치수(74px·32px·12px/15px), 화살표 여백, 콤팩트 모드와 비리본 도구줄 규칙이 전 확장자에 일관 적용된다", () => {
  const tokens = new Map(cssDeclarations(readUi("tokens.css")));
  assert.equal(tokens.get("--ribbon-btn-height"), "74px");
  assert.equal(tokens.get("--ribbon-btn-min-width"), "50px");
  assert.equal(tokens.get("--ribbon-btn-padding-top"), "var(--space-2)");
  assert.equal(tokens.get("--ribbon-btn-padding-bottom"), "var(--space-1)");
  assert.equal(tokens.get("--ribbon-btn-caret-padding-x"), "var(--space-5)");
  assert.equal(tokens.get("--ribbon-btn-label-size"), "var(--font-size-sm)");
  assert.equal(tokens.get("--ribbon-btn-label-line-height"), "15px");
  assert.equal(tokens.get("--icon-size-ribbon-lg"), "32px");
  assert.equal(tokens.get("--ribbon-slide-btn-height"), "var(--ribbon-btn-height)");
  assert.equal(tokens.get("--icon-size-ribbon-slide"), "var(--icon-size-ribbon-lg)");

  const shell = readUi("shell.css");
  assert.match(shell, /\.eo-ribbon-tab-group-row \{[^}]*height: 100%;/);
  assert.match(shell, /\.eo-ribbon-btn \{[^}]*height: var\(--ribbon-btn-height\);[^}]*min-width: var\(--ribbon-btn-min-width\);/);
  assert.match(shell, /\.eo-ribbon-btn:has\(> \.eo-ribbon-btn-caret\),\s*\.eo-ribbon-btn:has\(> \.eo-ribbon-caret\) \{[^}]*padding-right: var\(--ribbon-btn-caret-padding-x\);/);
  assert.match(shell, /\.eo-ribbon-btn \.eo-ribbon-btn-icon \.eo-icon \{ width: var\(--icon-size-ribbon-lg\); height: var\(--icon-size-ribbon-lg\); \}/);
  assert.match(shell, /\.eo-home-btn \{[^}]*height: var\(--ribbon-btn-height\);[^}]*min-width: var\(--ribbon-btn-min-width\);/);
  assert.match(shell, /\.eo-home-btn:has\(> \.eo-ribbon-caret\) \{[^}]*padding-right: var\(--ribbon-btn-caret-padding-x\);/);
  assert.doesNotMatch(shell, /\.eo-home-sheet-icon-btn \.eo-ribbon-caret \{[^}]*position: absolute/, "SHEET inline carets stay in flow");
  assert.match(shell, /\.eo-home-sheet-text-btn \.eo-ribbon-caret \{ position: static; margin-left: 0; transform: none; \}/);
  assert.match(shell, /\.eo-ribbon-tab-group\[aria-label="메모 표시"\] \.eo-ribbon-btn \{[^}]*height: var\(--control-height-sm\);/);
  assert.match(shell, /:root\[data-toolbar-labels="hidden"\] #app\[data-eo-ribbon-chrome="true"\] #icon-toolbar \.eo-home-btn-label/);
  assert.match(shell, /:root\[data-toolbar-labels="hidden"\] #app\[data-eo-ribbon-chrome="true"\]\[data-module="SHEET"\]\[data-eo-ribbon-tab="home"\] #icon-toolbar \.eo-home-btn \.eo-home-btn-icon \.eo-icon/);
  assert.match(shell, /#app:not\(\[data-eo-ribbon-chrome="true"\]\) #icon-toolbar \.eo-home-clipboard \{[^}]*align-items: stretch;/);
  assert.match(shell, /#app:not\(\[data-eo-ribbon-chrome="true"\]\) #icon-toolbar \.eo-home-clipboard-side,\s*#app:not\(\[data-eo-ribbon-chrome="true"\]\) #icon-toolbar \.eo-home-clipboard-row \{ display: contents; \}/);

  const toolbar = readUi("toolbar.css");
  assert.match(toolbar, /#pdf-toolbar #pdf-rotation-badge, #pdf-toolbar #pdf-page-indicator/);
});

test("비리본 창(BASE·BOARD) #icon-toolbar는 숨은 그룹을 접어 구분선을 1개만 표시한다", async () => {
  for (const mod of ["BASE", "BOARD"]) {
    const { document } = await openModule(mod);
    const track = document.querySelector("#icon-toolbar .tb-scroll-track") || document.getElementById("icon-toolbar");
    const visibleSeps = [...track.children].filter(
      (el) => String(el.className).split(/\s+/).includes("tb-sep") && !el.hidden,
    );
    assert.equal(visibleSeps.length, 1, `${mod} #icon-toolbar should render exactly 1 separator, got ${visibleSeps.length}`);
  }
});
