import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { readText } from "./test-support/read-text.mjs";
import {
  CHEVRON_RIGHT_PATH, caretGapViolations, enhanceControlGallery, galleryStructureViolations, installControlGallery,
  menuArrowGeometryViolations,
} from "./test-support/control-gallery.mjs";
import { readTokenMap, tokenPx } from "./design-tokens.mjs";

// Ribbon caret separation: one linear chevron glyph at sm 12px in the ribbon and boxes, md 16px in
// panels and menus, with the three named placement exceptions and the matching icon sizes.

const UI_DIR = new URL("../crates/consorsoffice-app/ui/", import.meta.url);
const readUi = (name) => readText(fileURLToPath(new URL(name, UI_DIR)));

async function openModule(module) {
  const harness = await createWorkspaceHarness({ search: `?module=${module}&win=w-ribbon-caret-${module.toLowerCase()}` });
  await flushAsyncTurns(10);
  return harness;
}

test("리본 캐럿 CSS: 공통 선형 쉐브론 마스크·sm 12px·md 16px 토큰과 --ribbon-caret-gap 2px만 쓰고 절대 위치를 두지 않는다", () => {
  const toolbar = readUi("toolbar.css");
  assert.match(toolbar, /viewBox='0 0 24 24'[^"]*M5\.5 9L12 15\.5L18\.5 9/);
  assert.match(toolbar, /center \/ contain no-repeat/);
  assert.doesNotMatch(toolbar, /M0 0H10L5 6Z/);
  assert.match(toolbar, /--chevron-down-mask: url\("data:image\/svg\+xml,[^"]*viewBox='0 0 24 24'[^"]*M5\.5 9L12 15\.5L18\.5 9/);
  assert.match(toolbar, /--chevron-up-mask: url\("data:image\/svg\+xml,[^"]*viewBox='0 0 24 24'[^"]*M5\.5 15L12 8\.5L18\.5 15/);
  assert.match(toolbar, /--chevron-right-mask: url\("data:image\/svg\+xml,[^"]*viewBox='0 0 24 24'[^"]*M9 5\.5L15\.5 12L9 18\.5/);
  const shell = readUi("shell.css");
  const tokens = readUi("tokens.css");
  assert.match(tokens, /--chevron-glyph-sm:\s*12px;/);
  assert.match(tokens, /--chevron-glyph-md:\s*16px;/);
  for (const old of ["--ribbon-caret-size", "--ribbon-caret-small-width", "--ribbon-caret-small-height", "--ribbon-caret-large-width", "--ribbon-caret-large-height", "--ribbon-home-doc-caret-size"]) {
    assert.equal(tokens.includes(old + ":"), false, `${old} is replaced by the two chevron-glyph tokens`);
  }
  assert.equal(/--chevron-linear-|--chevron-(?:down|up|right)-mask\s*:/.test(shell), false, "shell reuses the common W1 masks and defines no duplicate mask");
  assert.match(shell, /\.eo-ribbon-caret \.eo-chevron,\s*\.eo-ribbon-btn-caret \.eo-chevron,[\s\S]*?\.sb-color-arrow \.eo-chevron \{\s*width: var\(--chevron-glyph-sm\);\s*height: var\(--chevron-glyph-sm\);\s*-webkit-mask: var\(--chevron-down-mask\) center \/ contain no-repeat;\s*mask: var\(--chevron-down-mask\) center \/ contain no-repeat;/);
  assert.match(tokens, /--ribbon-caret-gap:\s*2px;/);
  assert.equal((tokens.match(/--ribbon-caret-gap\s*:/g) ?? []).length, 1);
  const tokenMap = readTokenMap(tokens);
  assert.equal(tokenPx(tokenMap, "--ribbon-btn-multiline-icon-size"), 24, "two-line big button icon token resolves to 24px");
  assert.equal(tokenPx(tokenMap, "--ribbon-btn-multiline-label-line-height"), 12, "two-line big button label line-height resolves to 12px");
  assert.equal((tokens.match(/--ribbon-btn-multiline-icon-size\s*:/g) ?? []).length, 1);
  assert.equal((tokens.match(/--ribbon-btn-multiline-label-line-height\s*:/g) ?? []).length, 1);
  assert.match(shell, /\.eo-ribbon-btn\.eo-ribbon-btn-multiline \.eo-ribbon-btn-icon \.eo-icon,\s*\.eo-home-btn\.eo-home-btn-multiline \.eo-home-btn-icon \.eo-icon \{\s*width: var\(--ribbon-btn-multiline-icon-size\);\s*height: var\(--ribbon-btn-multiline-icon-size\);\s*\}/);
  assert.match(shell, /\.eo-ribbon-btn\.eo-ribbon-btn-multiline \.eo-ribbon-btn-label,\s*\.eo-home-btn\.eo-home-btn-multiline \.eo-home-btn-label \{\s*line-height: var\(--ribbon-btn-multiline-label-line-height\);\s*\}/);
  assert.match(shell, /\.eo-home-btn-label \{[^}]*white-space: pre-line;/);
  assert.equal(shell.includes("position: absolute; right: var(--space-1); bottom: var(--space-1)"), false, "ribbon carets are no longer pinned to a corner");
  assert.match(shell, /\.eo-ribbon-btn > \.eo-ribbon-btn-caret,\s*\.eo-ribbon-btn > \.eo-ribbon-caret,\s*\.eo-home-btn > \.eo-ribbon-caret \{[^}]*position: static;[^}]*align-self: center;[^}]*margin: var\(--ribbon-caret-gap\) 0 0;/);
  assert.match(shell, /\.eo-ribbon-btn > \.eo-ribbon-btn-icon \+ \.eo-ribbon-btn-label \{ margin-top: var\(--ribbon-btn-gap\); \}/);
  assert.match(shell, /\.eo-home-btn > \.eo-home-btn-icon \+ \.eo-home-btn-label \{ margin-top: var\(--ribbon-btn-gap\); \}/);
  assert.match(shell, /\.eo-home-icon-btn:has\(> \.eo-ribbon-caret\) \{ flex-direction: row; gap: var\(--space-1\); \}/);
  assert.match(shell, /\.eo-home-sheet-font \.eo-home-format-btn:has\(> \.eo-ribbon-caret\),[\s\S]*?\.eo-home-sheet-icon-btn:has\(> \.eo-ribbon-caret\) \{[^}]*min-width: 27px;[^}]*gap: var\(--space-2\);/);
  assert.match(shell, /\.eo-style-gallery-scroll-bar \{ width: var\(--chevron-glyph-sm\); height: 1px; background: currentColor; \}/);
  assert.equal(shell.includes("eo-home-strip-arrow"), false, "the border triangle is replaced by the shared chevron");
  assert.equal(/--ribbon-caret-(?:size|small-width|small-height|large-width|large-height)|5px 3px|7px 4px|scale\(0\.75\)/.test(shell), false, "no old tuple or scale shrink remains");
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

test("DOC·SHEET·SLIDE·PAGES 모든 탭의 두 줄 라벨 큰 단추는 multiline 표식을 갖고 애니메이션 탭 버튼도 포괄한다", async () => {
  const { document } = await openModule("DOC");
  const labelOf = (btn) => btn.querySelector(":scope > .eo-ribbon-btn-label, :scope > .eo-home-btn-label")?.textContent || "";
  const scan = async (name) => {
    const tabs = [...document.querySelectorAll("#eo-ribbon-tabs .eo-ribbon-tab")]
      .map((tab) => tab.dataset.ribbonTab)
      .filter((tab) => tab && tab !== "file");
    let found = 0;
    let withCaret = 0;
    for (const tab of tabs) {
      document.querySelector(`.eo-ribbon-tab[data-ribbon-tab="${tab}"]`)?.click();
      await flushAsyncTurns(8);
      for (const btn of document.querySelectorAll(".eo-ribbon-btn, .eo-home-btn")) {
        if (!labelOf(btn).includes("\n")) continue;
        found += 1;
        const marked = btn.classList.contains("eo-ribbon-btn-multiline") || btn.classList.contains("eo-home-btn-multiline");
        assert.equal(marked, true, `${name}:${tab} ${btn.getAttribute("aria-label")}: two-line big button keeps its multiline marker`);
        if (btn.querySelector(":scope > .eo-ribbon-btn-caret, :scope > .eo-ribbon-caret")) {
          withCaret += 1;
          assert.ok(btn.querySelector(":scope > .eo-ribbon-btn-caret .eo-chevron, :scope > .eo-ribbon-caret .eo-chevron"), `${name}:${tab}: two-line caret child`);
        }
      }
    }
    assert.ok(found > 0, `${name}: two-line big buttons exist`);
    return { found, withCaret };
  };
  for (const mod of ["DOC", "SHEET", "SLIDE"]) {
    switchModule(document, mod);
    await flushAsyncTurns(8);
    await scan(mod);
  }
  document.getElementById("doc-editor").dataset.eoDocFlavor = "pages";
  switchModule(document, "DOC");
  await flushAsyncTurns(8);
  await scan("PAGES");
});

test("애니메이션 탭 빌더는 두 줄 표시 라벨에 multiline 표식을 자동으로 붙인다", () => {
  const extras = readUi("ribbon-home-extras.js");
  assert.match(extras, /const btn = el\("button", "eo-ribbon-btn" \+ \(String\(display\)\.includes\("\\n"\) \? " eo-ribbon-btn-multiline" : ""\)\);/);
  assert.match(extras, /painter\.classList\.add\("eo-ribbon-btn-multiline"\);/);
});

test("아이콘 재점검: 리본 아이콘은 24px 소스 컬러 드로잉이 우선하고 슬롯 크기 CSS를 유지한다", async () => {
  const icons = readUi("icons.js");
  assert.equal(icons.includes("#f3852c"), false, "clipboard orange uses the shared ORANGE token");
  assert.match(icons, /Object\.assign\(COLOR_ICONS, SOURCE_ICONS, EXTRA_SOURCE_DEFS, MANUAL_COLOR_ICONS, RIBBON_OVERRIDES\);/);
  assert.match(icons, /const RIBBON_COLOR_B64 = \[/);
  assert.match(icons, /for \(const \[drawing, keys\] of Object\.entries\(ribbonColor\.k\)\)/);
  const { host } = await openModule("DOC");
  const registry = host.__CONSORSOFFICE_ICONS__.ICONS;
  for (const key of ["bold", "italic", "underline", "strikethrough", "subscript", "superscript", "align-left", "align-justify", "text-color", "highlighter", "list-bullet", "currency", "percent", "cell-insert", "conditional-format", "chart-bar"]) {
    const spec = registry[key];
    assert.ok(spec?.layers?.length, `${key} layers`);
    assert.ok(spec.layers.every((layer) => layer.d && layer.fill && layer.stroke && layer.width != null && layer.cap === "round" && layer.join === "round"), `${key} uses explicit 24px source layers`);
  }
  assert.ok(registry.bold.layers[0].d.startsWith("M7 4.5h6a3.5 3.5 0 0 1 0 7H7v-7Z"));
  assert.equal(registry.bold.layers[0].fill, "#F1F5F9");
  assert.equal(registry.bold.layers[0].stroke, "#2B303A");
  assert.equal(registry.bold.layers[0].width, 2.1);
  assert.ok(registry.italic.layers[0].d.startsWith("M10 4.5h7M7 19.5h7"));
  assert.equal(registry.strikethrough.layers.length, 3);
  assert.equal(registry.strikethrough.layers[2].stroke, "#C82333");
  assert.equal(registry.subscript.layers.length, 2);
  assert.equal(registry.superscript.layers.length, 2);
  assert.equal(registry["text-color"].layers[1].fill, "#C82333");
  assert.equal(registry.highlighter.layers[1].fill, "#C27803");
  assert.equal(registry["cell-insert"].layers.length, 3);
  assert.equal(registry["conditional-format"].layers.length, 4);
  assert.equal(registry["chart-bar"].layers.length, 4);
  assert.equal(registry["chart-bar"].layers[1].fill, "#DCE8FA");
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

test("컨트롤 갤러리는 실제 리본·메뉴 부품을 쓰고 캐럿 간격·하위 메뉴 화살표 검출기가 음성을 잡는다", async () => {
  const harness = await openModule("DOC");
  const root = installControlGallery(harness.document);
  enhanceControlGallery(harness.host, harness.document);
  assert.deepEqual(galleryStructureViolations(root), []);
  const ribbon = root.querySelector("#gallery-caret-btn");
  const home = root.querySelector("#gallery-caret-btn-2");
  assert.ok(ribbon?.classList.contains("eo-ribbon-btn") && ribbon.querySelector(":scope > .eo-ribbon-btn-caret .eo-chevron"), "actual tall ribbon button");
  assert.ok(home?.classList.contains("eo-home-btn") && home.querySelector(":scope > .eo-ribbon-caret .eo-chevron"), "actual home ribbon button");
  const sub = root.querySelector("#gallery-menu .md-sub");
  assert.equal(sub?.querySelector(":scope > .md-label")?.textContent, "테마");
  const arrowIcon = sub.querySelector(":scope > .md-arrow")?.querySelector("svg path");
  assert.equal(arrowIcon?.getAttribute("d"), CHEVRON_RIGHT_PATH);
  assert.equal(sub.querySelector(":scope > .md-arrow .eo-icon"), sub.querySelector(":scope > .md-arrow")?.querySelector("svg"));
  const bright = [...sub.querySelectorAll(":scope > .md-sub-panel .md-item")].find((item) => item.querySelector(".md-label")?.textContent === "밝게");
  assert.equal(bright?.getAttribute("role"), "menuitemradio");
  assert.equal(bright?.getAttribute("aria-checked"), "true");
  assert.equal(bright?.classList.contains("md-sub"), false, "밝게 is a theme radio item, not a submenu");

  assert.equal(root.querySelectorAll(".eo-ribbon-btn, .eo-home-btn").length, 4, "gallery shows one-line and two-line ribbon big buttons");
  assert.ok(root.querySelector("#gallery-caret-btn-3.eo-ribbon-btn-multiline > .eo-ribbon-btn-caret .eo-chevron"), "gallery two-line ribbon button");
  assert.ok(root.querySelector("#gallery-caret-btn-4.eo-home-btn-multiline > .eo-ribbon-caret .eo-chevron"), "gallery two-line home button");

  const brokenRoot = harness.document.createElement("div");
  brokenRoot.innerHTML = '<div class="md-sub"><span class="md-label">테마</span><div class="md-sub-panel"></div></div><button class="eo-ribbon-btn"><span class="eo-ribbon-btn-label">표</span></button>';
  assert.deepEqual(galleryStructureViolations(brokenRoot), [
    "ribbon button: missing icon slot",
    "ribbon button: missing caret chevron",
    "테마: missing .md-arrow",
  ]);

  const goodCaret = [{ id: "표", button: { left: 0, right: 54, bottom: 74 }, label: { cx: 27, bottom: 40 }, caret: { top: 42, bottom: 54, left: 21, right: 33, cx: 27 } }];
  assert.deepEqual(caretGapViolations(goodCaret, 2), []);
  assert.deepEqual(caretGapViolations([{ ...goodCaret[0], caret: { ...goodCaret[0].caret, top: 48, cx: 40 } }], 2), [
    "표: caret gap 8.00px, expected 2px",
    "표: caret centre 40.00px, label centre 27.00px",
  ]);
  const twoLine = { id: "페이지 번호", button: { left: 0, right: 54, bottom: 74 }, label: { cx: 27, bottom: 56 }, caret: { top: 58, bottom: 70, left: 21, right: 33, cx: 27 } };
  assert.deepEqual(caretGapViolations([twoLine], 2), []);
  assert.deepEqual(caretGapViolations([{ ...twoLine, caret: { ...twoLine.caret, bottom: 83 } }], 2), ["페이지 번호: caret below button bottom"]);
  const goodArrow = [{ id: "테마", paths: [CHEVRON_RIGHT_PATH], arrow: { width: 16, height: 16, centerY: 20, right: 204 }, sub: { centerY: 20, right: 220, paddingRight: 16 } }];
  assert.deepEqual(menuArrowGeometryViolations(goodArrow, { slotPx: 16 }), []);
  assert.deepEqual(
    menuArrowGeometryViolations(
      [{ id: "테마", paths: ["M0 0L1 1"], arrow: { width: 12, height: 12, centerY: 22, right: 216 }, sub: { centerY: 20, right: 220, paddingRight: 16 } }],
      { slotPx: 16 },
    ),
    [
      "테마: arrow path [\"M0 0L1 1\"] is not the common chevron-right",
      "테마: arrow slot 12.00x12.00px, expected 16x16px",
      "테마: arrow centre y 22.00px, submenu item centre y 20.00px",
      "테마: arrow right gap 4.00px, expected padding 16.00px",
    ],
  );
});
