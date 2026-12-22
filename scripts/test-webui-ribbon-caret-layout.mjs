import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { readText } from "./test-support/read-text.mjs";

// Ribbon caret separation: compact 5x3 carets beside the icon/label, 7x4 carets centred below
// 74px ribbon button labels, and the matching icon sizes measured from the reference window.

const UI_DIR = new URL("../crates/consorsoffice-app/ui/", import.meta.url);
const readUi = (name) => readText(fileURLToPath(new URL(name, UI_DIR)));

async function openModule(module) {
  const harness = await createWorkspaceHarness({ search: `?module=${module}&win=w-ribbon-caret-${module.toLowerCase()}` });
  await flushAsyncTurns(10);
  return harness;
}

test("리본 캐럿 CSS: 5x3·7x4 채움 삼각형 마스크와 아이콘/라벨 옆 분리 배치를 쓴다", () => {
  const toolbar = readUi("toolbar.css");
  assert.match(toolbar, /viewBox='0 0 10 6'[^"]*M0 0H10L5 6Z/);
  assert.match(toolbar, /center \/ 5px 3px no-repeat/);
  const shell = readUi("shell.css");
  const tokens = readUi("tokens.css");
  assert.match(tokens, /--ribbon-caret-small-width:\s*5px;/);
  assert.match(tokens, /--ribbon-caret-small-height:\s*3px;/);
  assert.match(tokens, /--ribbon-caret-large-width:\s*7px;/);
  assert.match(tokens, /--ribbon-caret-large-height:\s*4px;/);
  assert.match(shell, /\.eo-ribbon-caret \.eo-chevron,\s*\.eo-ribbon-btn-caret \.eo-chevron,\s*\.eo-home-inline-caret \.eo-chevron \{ width: var\(--ribbon-caret-small-width\); height: var\(--ribbon-caret-small-height\);/);
  assert.match(shell, /#eo-ribbon-tab-body \.eo-ribbon-btn-caret \.eo-chevron,\s*#eo-ribbon-tab-body \.eo-ribbon-caret \.eo-chevron,\s*#app\[data-eo-ribbon-chrome="true"\] \.eo-home-btn > \.eo-ribbon-caret \.eo-chevron \{ width: var\(--ribbon-caret-large-width\); height: var\(--ribbon-caret-large-height\);/);
  assert.match(shell, /#eo-ribbon-tab-body \.eo-ribbon-btn > \.eo-ribbon-btn-caret,\s*#eo-ribbon-tab-body \.eo-ribbon-btn > \.eo-ribbon-caret,\s*#app\[data-eo-ribbon-chrome="true"\] \.eo-home-btn > \.eo-ribbon-caret \{[^}]*position: static;[^}]*margin: var\(--space-2\) 0 0;/);
  assert.match(shell, /#eo-ribbon-tab-body \.eo-ribbon-btn-multiline > \.eo-ribbon-btn-caret,[\s\S]*?\.eo-home-btn-multiline > \.eo-ribbon-caret \{ margin-top: -1px; \}/);
  assert.match(shell, /\.eo-home-icon-btn:has\(> \.eo-ribbon-caret\) \{ flex-direction: row; gap: var\(--space-1\); \}/);
  assert.match(shell, /\.eo-home-sheet-font \.eo-home-format-btn:has\(> \.eo-ribbon-caret\),[\s\S]*?\.eo-home-sheet-icon-btn:has\(> \.eo-ribbon-caret\) \{[^}]*min-width: 27px;[^}]*gap: var\(--space-2\);/);
  assert.match(shell, /\.eo-style-gallery-scroll-bar \{ width: var\(--ribbon-caret-large-width\); height: 1px; background: currentColor; \}/);
});

test("DOC·PAGES 홈: 색 단추에 겹치는 캐럿을 붙이지 않고 분리 화살표와 아이콘 옆 캐럿만 둔다", async () => {
  const { document } = await openModule("DOC");
  for (const id of ["btn-stylebar-textcolor", "btn-stylebar-highlight"]) {
    const host = document.getElementById(id)?.closest(".sb-color-host");
    assert.ok(host, id);
    assert.equal(host.querySelector(`#${id} > .eo-ribbon-caret`), null, `${id}: main button has no overlay caret`);
    assert.ok(host.querySelector(".sb-color-arrow .eo-chevron"), `${id}: split arrow keeps its chevron`);
  }
  const bullet = document.querySelector('#icon-toolbar [aria-label="글머리 기호"]');
  assert.ok(bullet, "글머리 기호");
  assert.ok(bullet.querySelector(":scope > .eo-ribbon-caret .eo-chevron"), "글머리 기호 caret child");
  assert.ok(bullet.querySelector(".tb-icon-svg"), "para icon slot");
  const scroll = [...document.querySelectorAll("#icon-toolbar .eo-style-gallery-scroll")];
  assert.equal(scroll.length, 3);
  assert.ok(scroll.every((btn) => btn.querySelector(".eo-style-gallery-scroll-icon .eo-chevron")));
  assert.ok(scroll[2].querySelector(".eo-style-gallery-scroll-bar"), "style menu button keeps its bar");
  assert.equal(document.querySelector("#eo-ribbon-tab-body .eo-ribbon-btn-multiline"), null, "home tab body stays hidden");
});

test("SHEET 홈과 다른 탭: 두 줄 라벨 버튼과 여러 줄 캐럿이 같은 클래스 규칙을 쓴다", async () => {
  const sheet = await openModule("SHEET");
  const cf = sheet.document.querySelector("#btn-sheet-home-cf");
  assert.ok(cf?.classList.contains("eo-home-btn-multiline"), "조건부 서식 two-line label marker");
  assert.ok(cf.querySelector(":scope > .eo-ribbon-caret .eo-chevron"));
  const underline = sheet.document.querySelector("#btn-sheet-home-underline");
  assert.ok(underline?.querySelector(":scope > .eo-home-inline-caret .eo-chevron"));
  const filter = sheet.document.querySelector("#icon-toolbar .eo-home-sheet-quick .eo-home-inline-caret-right")?.closest("button");
  assert.ok(filter, "filter quick button");
  const doc = await openModule("DOC");
  doc.document.querySelector('#eo-ribbon-tabs .eo-ribbon-tab[data-ribbon-tab="insert"]')?.click();
  await flushAsyncTurns(8);
  const multiline = [...doc.document.querySelectorAll("#eo-ribbon-tab-body .eo-ribbon-btn-multiline")];
  assert.ok(multiline.length > 0, "two-line big ribbon buttons are marked");
  const pageNumber = multiline.find((btn) => btn.getAttribute("aria-label") === "페이지 번호");
  assert.ok(pageNumber?.querySelector(":scope > .eo-ribbon-btn-caret .eo-chevron"), "페이지 번호 caret");
  const withCaret = multiline.filter((btn) => btn.querySelector(".eo-ribbon-btn-caret"));
  assert.ok(withCaret.length > 0);
  assert.ok(withCaret.every((btn) => btn.querySelector(":scope > .eo-ribbon-btn-caret .eo-chevron")));
});

test("아이콘 재점검: 색 막대·형광펜·목록·취소선·첨자 도형이 참조 실측 비율로 다시 그려졌다", () => {
  const icons = readUi("icons.js");
  assert.equal(icons.includes("#f3852c"), false, "clipboard orange uses the shared ORANGE token");
  assert.match(icons, /paste: \{\s*layers: \[\s*\{ d: "[^"]+", fill: "#1a1a1b", stroke: ORANGE,/);
  assert.match(icons, /paintbrush: \{\s*layers: \[\s*\{ d: "[^"]+", fill: "#6d4930", stroke: ORANGE,/);
  assert.match(icons, /"text-color": \{ layers: \[ink\("M6\.1 17\.2L11 5H13L17\.9 17\.2 M8 13\.2H16", 1\.7\), fill\("M0 19H24V24\.3H0Z", RED\)\] \}/);
  assert.match(icons, /highlighter: \{ layers: \[ink\("M3\.4 17L6\.3 5H8L10\.9 17 M4\.7 12\.9H9\.6", 1\.4\),[\s\S]*?fill\("M0 19H24V24\.3H0Z", YELLOW\)\] \}/);
  assert.match(icons, /"fill-color": \{ layers: \[[\s\S]*?fill\("M0 19H24V24\.3H0Z", YELLOW\)\] \}/);
  assert.match(icons, /shading: \{ layers: \[[\s\S]*?shape\("M0 19\.2H24V24\.2H0Z", "#1a1a1b", MUTED, 0\.9\)\] \}/);
  assert.match(icons, /"list-bullet": \{ layers: \[fill\(circle\(5, 5\.5, 1\.9\), BLUE\), ink\("M9\.5 5\.5H20\.5", 1\.5\), fill\(circle\(5, 12, 1\.9\), BLUE\), ink\("M9\.5 12H20\.5", 1\.5\), fill\(circle\(5, 18\.5, 1\.9\), BLUE\), ink\("M9\.5 18\.5H20\.5", 1\.5\)\] \}/);
  assert.match(icons, /const RIBBON_STRIKE = \{ layers: \[ink\("M6 7H18 M6 7V8\.6 M18 7V8\.6 M12 7V18\.2 M9 18\.2H15", 1\.6\), ink\("M4\.5 12H19\.5", 1\.7\)\] \}/);
  const shell = readUi("shell.css");
  assert.match(shell, /\[data-icon="text-color"\] \.eo-icon,[\s\S]*?\[data-icon="fill-color"\] \.eo-icon,[\s\S]*?\{ width: 18px; height: 18px; \}/);
  assert.match(shell, /\[data-icon="strikethrough"\] \.eo-icon,[\s\S]*?\[data-icon="sheet-sub"\] \.eo-icon,[\s\S]*?\{ width: 22px; height: 22px; \}/);
  assert.match(shell, /\[data-icon\^="align-"\] \.eo-icon,[\s\S]*?\{ width: 18px; height: 18px; \}/);
});

test("SHEET 색 막대는 동적 --bar-color를 아이콘 마지막 경로에 입히고 중복 테두리 막대를 없앤다", () => {
  const shell = readUi("shell.css");
  assert.match(shell, /\.tb-color-host \.tb-icon-svg \{ border-bottom: 0; \}/);
  assert.match(shell, /\.tb-color-host \.tb-icon-svg \.eo-icon path:last-child \{ fill: var\(--bar-color, transparent\); \}/);
  const homeSheet = readUi("ribbon-home-sheet.js");
  assert.match(homeSheet, /cf\.classList\.add\("eo-home-btn-multiline"\)/);
});

test("switchModule로 SHEET와 DOC를 오가도 잘못된 캐럿이 붙지 않는다", async () => {
  const { document } = await openModule("DOC");
  switchModule(document, "SHEET");
  await flushAsyncTurns(8);
  assert.equal(document.querySelector("#btn-stylebar-textcolor > .eo-ribbon-caret")?.closest("#icon-toolbar")?.hidden ?? false, false);
  assert.ok(document.querySelector("#btn-sheet-home-underline .eo-home-inline-caret"), "SHEET underline caret remains");
  switchModule(document, "DOC");
  await flushAsyncTurns(8);
  assert.equal(document.querySelector("#btn-stylebar-textcolor > .eo-ribbon-caret"), null);
});
