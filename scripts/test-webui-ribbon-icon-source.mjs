import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";

// The shared two-tone toolbar drawings control every format ribbon and the quick-access buttons.
// These checks pin representative paths, palettes, layer order, dashes, stroke opacity and the
// fallback for commands without a matching source drawing.

const ICONS_PATH = fileURLToPath(new URL("../crates/consorsoffice-app/ui/icons.js", import.meta.url));

const makeElement = (tag) => ({
  tagName: tag.toUpperCase(),
  tag,
  attributes: {},
  children: [],
  setAttribute(name, value) { this.attributes[name] = String(value); },
  appendChild(child) { this.children.push(child); return child; },
});
const fakeDocument = {
  createElementNS: (_ns, tag) => makeElement(tag),
  createElement: (tag) => makeElement(tag),
};

const loadIconsApi = () => {
  const host = {};
  const previous = globalThis.__CONSORSOFFICE_HOST_ENV__;
  globalThis.__CONSORSOFFICE_HOST_ENV__ = host;
  try {
    new Function(fs.readFileSync(ICONS_PATH, "utf8"))();
    return host.__CONSORSOFFICE_ICONS__;
  } finally {
    globalThis.__CONSORSOFFICE_HOST_ENV__ = previous;
  }
};

const renderedPaths = (api, key) => {
  const svg = api.createIcon(fakeDocument, key);
  return {
    viewBox: svg.attributes.viewBox,
    paths: svg.children.filter((child) => child.tag === "path").map((path) => path.attributes),
  };
};

test("공유 색 드로잉은 24px 소스 경로·팔레트·레이어 순서를 그대로 쓴다", () => {
  const source = fs.readFileSync(ICONS_PATH, "utf8");
  assert.match(source, /Object\.assign\(COLOR_ICONS, SOURCE_ICONS, EXTRA_SOURCE_DEFS, MANUAL_COLOR_ICONS, RIBBON_OVERRIDES\);/);
  assert.match(source, /const RIBBON_COLOR_B64 = \[/);
  assert.match(source, /const EXTENDED_COLOR_B64 = \[/);
  assert.match(source, /for \(const payload of \[RIBBON_COLOR_B64, EXTENDED_COLOR_B64\]\)/);
  assert.match(source, /if \(layer\.strokeOpacity != null\) path\.setAttribute\("stroke-opacity"/);
  const api = loadIconsApi();

  const bold = renderedPaths(api, "bold");
  assert.equal(bold.viewBox, "0 0 24 24");
  assert.equal(bold.paths.length, 1);
  assert.ok(bold.paths[0].d.startsWith("M7 4.5h6a3.5 3.5 0 0 1 0 7H7v-7Z"));
  assert.equal(bold.paths[0].fill, "#F1F5F9");
  assert.equal(bold.paths[0].stroke, "#2B303A");
  assert.equal(bold.paths[0]["stroke-width"], "2.1");

  const strike = renderedPaths(api, "strikethrough");
  assert.equal(strike.paths.length, 3);
  assert.ok(strike.paths[0].d.startsWith("M16.2 7.5C15.6 5.5"));
  assert.equal(strike.paths[2].stroke, "#C82333");
  assert.equal(strike.paths[2]["stroke-width"], "1.8");

  const sub = renderedPaths(api, "subscript");
  assert.equal(sub.paths.length, 2);
  assert.ok(sub.paths[0].d.startsWith("M4.5 6.5l8 10M12.5 6.5l-8 10"));
  assert.equal(sub.paths[1].stroke, "#185ABD");
  const align = renderedPaths(api, "align-left");
  assert.equal(align.paths.length, 1);
  assert.equal(align.paths[0].d, "M4 6h16M4 10h11M4 14h15M4 18h9");
  assert.equal(align.paths[0].stroke, "#2B303A");
  const textColor = renderedPaths(api, "text-color");
  assert.equal(textColor.paths.length, 2);
  assert.equal(textColor.paths[1].fill, "#C82333");
  assert.ok(textColor.paths[1].d.startsWith("M5 18H19A1 1 0 0 1 20 19"));
  const highlight = renderedPaths(api, "highlighter");
  assert.equal(highlight.paths.length, 2);
  assert.equal(highlight.paths[0].fill, "#FEF0C7");
  assert.equal(highlight.paths[1].fill, "#C27803");
  const chart = renderedPaths(api, "chart-bar");
  assert.equal(chart.paths.length, 4);
  assert.deepEqual(chart.paths.slice(1).map((path) => path.fill), ["#DCE8FA", "#D8F0E3", "#FCE2DB"]);
  const cf = renderedPaths(api, "conditional-format");
  assert.equal(cf.paths.length, 4);
  assert.deepEqual(cf.paths.slice(1).map((path) => path.fill), ["#107C41", "#C27803", "#C82333"]);
  const group = renderedPaths(api, "layout-group");
  assert.equal(group.paths[0]["stroke-dasharray"], "2.5 2");
  assert.ok(group.paths[0].d.startsWith("M5.5 4H18.5A1.5"));
  const watermark = renderedPaths(api, "watermark");
  assert.equal(watermark.paths[1]["stroke-opacity"], "0.55");
  const percent = renderedPaths(api, "percent");
  assert.equal(percent.paths.length, 3);
  assert.equal(percent.paths[0].stroke, "#107C41");
  assert.equal(percent.paths[0].d, "M18 6L6 18");
  const currency = renderedPaths(api, "currency");
  assert.equal(currency.paths.length, 2);
  assert.equal(currency.paths[1].stroke, "#2B303A");
  const cellInsert = renderedPaths(api, "cell-insert");
  assert.equal(cellInsert.paths.length, 3);
  assert.equal(cellInsert.paths[1].fill, "#D8F0E3");
  const note = renderedPaths(api, "new-note");
  assert.equal(note.paths.length, 2);
  assert.equal(note.paths[0].fill, "#FEF0C7");
  assert.equal(note.paths[1].stroke, "#C27803");
});

test("용지 방향 아이콘은 24px 소스 패스 1:1로 전 포맷 리본에 렌더된다", async () => {
  const SOURCE_D =
    "M6.75 4C6.33579 4 6 4.33579 6 4.75C6 5.16421 6.33579 5.5 6.75 5.5H8.25C8.66421 5.5 9 5.16421 9 4.75C9 4.33579 8.66421 4 8.25 4H6.75ZM3.5 8.75C3.5 8.33579 3.16421 8 2.75 8C2.33579 8 2 8.33579 2 8.75V10.25C2 10.6642 2.33579 11 2.75 11C3.16421 11 3.5 10.6642 3.5 10.25V8.75ZM3.9 11C2.85066 11 2 11.8507 2 12.9V18.1C2 19.1493 2.85066 20 3.9 20H14.1C15.1493 20 16 19.1493 16 18.1V12.9C16 11.8507 15.1493 11 14.1 11H12.25C12.6642 11 13 10.6642 13 10.25V8.75C13 8.33579 12.6642 8 12.25 8C11.8358 8 11.5 8.33579 11.5 8.75V10.25C11.5 10.6642 11.8358 11 12.25 11H3.9ZM3.5 12.9C3.5 12.6791 3.67909 12.5 3.9 12.5H14.1C14.3209 12.5 14.5 12.6791 14.5 12.9V18.1C14.5 18.3209 14.3209 18.5 14.1 18.5H3.9C3.67909 18.5 3.5 18.3209 3.5 18.1V12.9ZM3.75 5.5C3.61193 5.5 3.5 5.61193 3.5 5.75V6.25C3.5 6.66421 3.16421 7 2.75 7C2.33579 7 2 6.66421 2 6.25V5.75C2 4.7835 2.7835 4 3.75 4H4.25C4.66421 4 5 4.33579 5 4.75C5 5.16421 4.66421 5.5 4.25 5.5H3.75ZM11.5 5.75C11.5 5.61193 11.3881 5.5 11.25 5.5H10.75C10.3358 5.5 10 5.16421 10 4.75C10 4.33579 10.3358 4 10.75 4H11.25C12.2165 4 13 4.7835 13 5.75V6.25C13 6.66421 12.6642 7 12.25 7C11.8358 7 11.5 6.66421 11.5 6.25V5.75ZM17 16.0756C17 16.5601 17.419 16.9453 17.8879 16.8234C20.2535 16.2083 22 14.0581 22 11.5C22 8.80915 20.0676 6.56964 17.5149 6.09344L17.8194 5.73811C18.089 5.42361 18.0526 4.95014 17.7381 4.68057C17.4236 4.411 16.9501 4.44743 16.6806 4.76192L15.1806 6.51192C14.9398 6.79279 14.9398 7.20724 15.1806 7.48811L16.6806 9.23811C16.9501 9.5526 17.4236 9.58902 17.7381 9.31946C18.0526 9.04989 18.089 8.57641 17.8194 8.26192L17.2221 7.56501C19.0866 7.90493 20.5 9.5374 20.5 11.5C20.5 13.3298 19.2714 14.8726 17.5941 15.3485C17.2607 15.4431 17 15.7291 17 16.0756Z";
  const api = loadIconsApi();
  const icon = renderedPaths(api, "layout-orientation");
  assert.equal(icon.viewBox, "0 0 24 24");
  assert.equal(icon.paths.length, 1);
  assert.equal(icon.paths[0].d, SOURCE_D);
  assert.equal(icon.paths[0].fill, "var(--ui-text)");
  assert.equal(icon.paths[0].stroke, "none");

  const ribbonOrientationPaths = (doc) => {
    const btn = [...doc.querySelectorAll("#eo-ribbon-tab-body .eo-ribbon-btn")]
      .find((node) => (node.getAttribute("aria-label") || "").replace(/\s+/g, "") === "용지방향");
    return [...(btn?.querySelectorAll('[data-icon="layout-orientation"] svg.eo-icon path') || [])].map((path) => path.getAttribute("d"));
  };
  const harness = await createWorkspaceHarness({ search: "?module=DOC&win=w-orientation-icon" });
  await flushAsyncTurns(10);
  const doc = harness.document;
  const openLayout = async () => {
    harness.userClick(doc.querySelector('.eo-ribbon-tab[data-ribbon-tab="layout"]'));
    await flushAsyncTurns(4);
    return ribbonOrientationPaths(doc);
  };

  assert.deepEqual(await openLayout(), [SOURCE_D], "DOC layout ribbon renders the source path 1:1");
  harness.host.__CONSORSOFFICE_ACTIVATE_MODULE__("SHEET");
  await flushAsyncTurns(10);
  assert.deepEqual(await openLayout(), [SOURCE_D], "SHEET layout ribbon renders the source path 1:1");
  harness.host.__CONSORSOFFICE_ACTIVATE_MODULE__("DOC");
  await flushAsyncTurns(4);
  doc.getElementById("doc-editor").dataset.eoDocFlavor = "pages";
  harness.host.__CONSORSOFFICE_ACTIVATE_MODULE__("DOC");
  await flushAsyncTurns(10);
  assert.deepEqual(await openLayout(), [SOURCE_D], "PAGES layout ribbon renders the source path 1:1");
});

test("올가미 아이콘은 24px 참조 소스 패스 1:1로 전 포맷 펜 탭에 렌더된다 (PD-1098)", async () => {
  const LASSO_D =
    "M9.7 2.27a10 10 0 0 1 4.6 0 .75.75 0 1 1-.35 1.46 8.5 8.5 0 0 0-3.9 0 .75.75 0 1 1-.35-1.46M7.77 3.74c.22.35.11.81-.24 1.03a8.6 8.6 0 0 0-2.76 2.76.75.75 0 1 1-1.28-.79A10 10 0 0 1 6.74 3.5a.75.75 0 0 1 1.03.25m8.46 0a.75.75 0 0 1 1.03-.25c1.32.82 2.43 1.93 3.25 3.25a.75.75 0 1 1-1.28.8 8.6 8.6 0 0 0-2.76-2.77.75.75 0 0 1-.24-1.03M3.17 9.14c.4.1.65.5.56.9a8.5 8.5 0 0 0 0 3.91.75.75 0 1 1-1.46.35 10 10 0 0 1 0-4.6c.09-.4.5-.65.9-.56m17.66 0c.4-.09.81.16.9.56a10 10 0 0 1 0 4.6.75.75 0 1 1-1.46-.35 8.5 8.5 0 0 0 0-3.9c-.09-.4.16-.81.56-.9m-17.1 7.09a.75.75 0 0 1 1.04.24 8.6 8.6 0 0 0 2.76 2.76.75.75 0 0 1-.79 1.28 10 10 0 0 1-3.25-3.25.75.75 0 0 1 .25-1.03m16.7.86a.75.75 0 1 0-1.35-.68l-.02.04a5 5 0 0 1-.36.59c-.22.33-.54.77-.96 1.22A7 7 0 0 0 13 16.25c-2.35 0-3.99 1.2-3.99 2.88C9.01 20.8 10.65 22 13 22c1.94 0 3.5-.75 4.66-1.65a12 12 0 0 1 1.39 2.16l.01.04a.75.75 0 0 0 1.37-.6c-.08-.19 0 0 0 0v-.03l-.12-.24a12 12 0 0 0-1.54-2.33 11 11 0 0 0 1.62-2.2l.02-.04v-.02zm-7.43.66c1.43 0 2.64.65 3.62 1.51A6 6 0 0 1 13 20.5c-1.97 0-2.49-.92-2.49-1.37s.52-1.38 2.49-1.38";
  const api = loadIconsApi();
  const icon = renderedPaths(api, "pen-lasso");
  assert.equal(icon.viewBox, "0 0 24 24");
  assert.equal(icon.paths.length, 1);
  assert.equal(icon.paths[0].d, LASSO_D);
  assert.equal(icon.paths[0].fill, "var(--ui-text)");
  assert.equal(icon.paths[0].stroke, "none");

  const ribbonLassoPaths = (doc) => {
    const btn = [...doc.querySelectorAll("#eo-ribbon-tab-body .eo-ribbon-btn")]
      .find((node) => (node.getAttribute("aria-label") || "").replace(/\s+/g, "") === "올가미");
    return [...(btn?.querySelectorAll('[data-icon="pen-lasso"] svg.eo-icon path') || [])].map((path) => path.getAttribute("d"));
  };
  const harness = await createWorkspaceHarness({ search: "?module=DOC&win=w-lasso-icon" });
  await flushAsyncTurns(10);
  const doc = harness.document;
  const openPen = async () => {
    harness.userClick(doc.querySelector('.eo-ribbon-tab[data-ribbon-tab="pen"]'));
    await flushAsyncTurns(4);
    return ribbonLassoPaths(doc);
  };

  assert.deepEqual(await openPen(), [LASSO_D], "DOC pen ribbon renders the lasso source path 1:1");
  harness.host.__CONSORSOFFICE_ACTIVATE_MODULE__("SHEET");
  await flushAsyncTurns(10);
  assert.deepEqual(await openPen(), [LASSO_D], "SHEET pen ribbon renders the lasso source path 1:1");
  harness.host.__CONSORSOFFICE_ACTIVATE_MODULE__("SLIDE");
  await flushAsyncTurns(10);
  assert.deepEqual(await openPen(), [LASSO_D], "SLIDE pen ribbon renders the lasso source path 1:1");
  harness.host.__CONSORSOFFICE_ACTIVATE_MODULE__("DOC");
  await flushAsyncTurns(4);
  doc.getElementById("doc-editor").dataset.eoDocFlavor = "pages";
  harness.host.__CONSORSOFFICE_ACTIVATE_MODULE__("DOC");
  await flushAsyncTurns(10);
  assert.deepEqual(await openPen(), [LASSO_D], "PAGES pen ribbon renders the lasso source path 1:1");
});

test("확장 소스 드로잉이 남은 리본 키를 채우고 모든 리본 키가 렌더된다", () => {
  const api = loadIconsApi();
  const fillColor = renderedPaths(api, "fill-color");
  assert.equal(fillColor.paths.length, 3);
  assert.equal(fillColor.paths[2].fill, "#C27803");
  const valign = renderedPaths(api, "valign-top");
  assert.equal(valign.paths.length, 2);
  assert.equal(valign.paths[0].d, "M4 5.5h16");
  assert.equal(valign.paths[0].stroke, "#107C41");
  assert.equal(valign.paths[1].stroke, "#2B303A");
  const sheetOrientation = renderedPaths(api, "sheet-orientation");
  assert.equal(sheetOrientation.paths.length, 2);
  assert.equal(sheetOrientation.paths[0].stroke, "#107C41");
  const accept = renderedPaths(api, "accept");
  assert.equal(accept.paths.length, 2);
  assert.equal(accept.paths[0].fill, "#D8F0E3");
  assert.equal(accept.paths[0].stroke, "#107C41");
  assert.equal(accept.paths[1]["stroke-width"], "1.9");
  const fitPage = renderedPaths(api, "fit-page");
  assert.equal(fitPage.paths.length, 2);
  assert.ok(fitPage.paths[0].d.startsWith("M4.5 9V5.5"));
  assert.equal(fitPage.paths[1].fill, "#EDE9FE");
  assert.equal(fitPage.paths[1].stroke, "#6D28D9");
  const star = renderedPaths(api, "shape-star");
  assert.equal(star.paths.length, 1);
  assert.equal(star.paths[0].fill, "#FEF0C7");
  assert.ok(star.paths[0].d.startsWith("M12 3.6L14.1 9.1"));
  const fly = renderedPaths(api, "anim-fx-fly");
  assert.equal(fly.paths.length, 2);
  assert.equal(fly.paths[0].stroke, "#107C41");
  const wipe = renderedPaths(api, "transition-wipe");
  assert.equal(wipe.paths.length, 2);
  assert.equal(wipe.paths[1].fill, "#FCE2DB");
  const sheetMiddle = renderedPaths(api, "valign-middle");
  assert.equal(sheetMiddle.paths[0].stroke, "#107C41");
  const slideMiddle = renderedPaths(api, "valign-middle-slide");
  assert.equal(slideMiddle.paths[0].stroke, "#C43E1C");
  const icons = api.ICONS;
  assert.ok(icons["file-pages"], "Pages-only keys stay registered");
  assert.ok(Array.isArray(icons.symbols) && icons.symbols.length >= 3, "symbols keeps the 3-segment glyph contract");
  const symbolsSvg = api.createIcon(fakeDocument, "symbols");
  assert.equal(symbolsSvg.children.length, 1);
  assert.equal(symbolsSvg.children[0].attributes.stroke, "#2B303A");
  assert.equal(symbolsSvg.children[0].attributes["stroke-width"], "1.7");
});

test("HWP 도구줄·보기 드롭다운 38개 아이콘은 24px 컬러 소스 data URI를 쓴다", () => {
  const css = fs.readFileSync(new URL("../apps/hwp-studio/src/eo-overrides.css", import.meta.url), "utf8");
  assert.equal((css.match(/data:image\/svg\+xml;base64,/g) || []).length, 38);
  for (const cls of [
    "icon-cut", "icon-copy", "icon-paste", "icon-format-copy", "icon-ctrl-mark",
    "icon-para-mark", "icon-grid", "icon-char-shape", "icon-para-shape", "icon-table",
    "icon-shape", "icon-image", "icon-obj-props", "icon-symbols", "icon-hyperlink",
    "icon-header", "icon-footer", "icon-footnote", "icon-endnote", "icon-find",
  ]) {
    assert.match(css, new RegExp(`\\.tb-sprite\\.${cls} \\{ background-image: url\\("data:image/svg\\+xml;base64,`), `${cls} source drawing`);
  }
  for (const cls of [
    "icon-split-view", "icon-arrange-windows", "icon-switch-windows", "icon-new-window",
  ]) {
    assert.match(css, new RegExp(`\\.tb-sprite\\.${cls},\\n\\.md-icon\\.${cls} \\{ background-image: url\\("data:image/svg\\+xml;base64,`), `${cls} toolbar+menu source drawing`);
  }
  for (const cls of [
    "icon-split-none", "icon-split-horizontal", "icon-split-vertical", "icon-split-quad",
    "icon-arrange-horizontal", "icon-arrange-vertical", "icon-arrange-cascade", "icon-arrange-minimize",
  ]) {
    assert.match(css, new RegExp(`\\.md-icon\\.${cls},\\n\\.tb-split-icon\\.${cls} \\{ background-image: url\\("data:image/svg\\+xml;base64,`), `${cls} view dropdown source drawing`);
  }
  assert.match(css, /\.md-icon\.icon-window-list \{ background-image: url\("data:image\/svg\+xml;base64,/, "icon-window-list source drawing");
  for (const sel of [
    "#tb-numbering > .tb-icon-text",
    "#tb-bullet > .tb-icon-text",
    "#tb-level-up > .tb-icon-text",
    "#tb-level-down > .tb-icon-text",
    '.tb-btn[data-cmd="edit:document-history"] > .tb-icon-text',
  ]) {
    assert.ok(css.includes(`${sel} { background-image: url("data:image/svg+xml;base64,`), `${sel} source drawing`);
  }
  assert.match(css, /\.tb-sprite\.icon-ctrl-mark::before,\s*\.tb-sprite\.icon-para-mark::before \{ content: none; \}/);
});

test("빠른 실행·다른 포맷 도구줄도 같은 24px 소스 경로를 렌더한다", () => {
  const api = loadIconsApi();
  const save = renderedPaths(api, "save");
  assert.equal(save.paths.length, 3);
  assert.ok(save.paths[0].d.startsWith("M4.5 4.5A1.5 1.5 0 0 1 6 3h10.5L20 6.5"));
  assert.equal(save.paths[0].fill, "#DCE8FA");
  const undo = renderedPaths(api, "undo");
  assert.equal(undo.paths.length, 2);
  assert.ok(undo.paths[0].d.startsWith("M8.5 7L4 11.5 8.5 16"));
  assert.equal(undo.paths[0].stroke, "#185ABD");
  assert.ok(undo.paths[1].d.startsWith("M4.5 11.5h10a5 5 0 0 1 0 10H12"));
  assert.equal(undo.paths[1].stroke, "#2B303A");
  const redo = renderedPaths(api, "redo");
  assert.equal(redo.paths.length, 2);
  assert.equal(redo.paths[0].stroke, "#185ABD");
  const fileNew = renderedPaths(api, "file-plus");
  assert.equal(fileNew.paths.length, 3);
  assert.ok(fileNew.paths[0].d.startsWith("M6 3h8l4 4v14"));
  const folder = renderedPaths(api, "folder-open");
  assert.equal(folder.paths.length, 2);
  assert.equal(folder.paths[0].fill, "#FEF0C7");
  const exportPdf = renderedPaths(api, "file-export-pdf");
  assert.equal(exportPdf.paths.length, 5);
  assert.equal(exportPdf.paths[3].fill, "#FADCE0");
  const printer = renderedPaths(api, "printer");
  assert.equal(printer.paths.length, 4);
  assert.equal(printer.paths[3].fill, "#185ABD");
  const textBox = renderedPaths(api, "text-box");
  assert.equal(textBox.paths.length, 2);
  assert.equal(textBox.paths[0]["stroke-dasharray"], "3 2");
  const stamp = renderedPaths(api, "stamp");
  assert.equal(stamp.paths.length, 3);
  assert.equal(stamp.paths[1].fill, "#FADCE0");
});

test("소스 드로잉의 중립 먹색 선은 어두운 테마에서 테마 글자색으로 바뀐다", () => {
  const shell = fs.readFileSync(new URL("../crates/consorsoffice-app/ui/shell.css", import.meta.url), "utf8");
  assert.match(shell, /:root\[data-theme-effective="dark"\] \.eo-icon \[stroke\$="2B303A"\] \{ stroke: var\(--ui-text\); \}/);
  assert.match(shell, /:root\[data-theme-effective="dark"\] \.eo-icon \[fill\$="2B303A"\] \{ fill: var\(--ui-text\); \}/);
  assert.match(shell, /:root\[data-theme-effective="dark"\] \.eo-icon \[stroke\$="6B7280"\] \{ stroke: var\(--ui-text-muted\); \}/);
});

test("DOC·SHEET 리본 DOM이 공유 색 소스 아이콘 SVG를 렌더한다", async () => {
  const harness = await createWorkspaceHarness({ search: "?module=DOC&win=w-ribbon-icon-source" });
  await flushAsyncTurns(10);
  const doc = harness.document;
  const pathsOf = (root, key) => {
    const host = root.querySelector(`#icon-toolbar [data-icon="${key}"]`);
    return [...(host ? host.querySelectorAll("svg.eo-icon path") : [])];
  };
  const bold = pathsOf(doc, "bold");
  assert.equal(bold.length, 1);
  assert.equal(bold[0].getAttribute("fill"), "#F1F5F9");
  assert.equal(bold[0].getAttribute("stroke"), "#2B303A");
  assert.equal(bold[0].getAttribute("stroke-width"), "2.1");
  assert.ok(bold[0].getAttribute("d").startsWith("M7 4.5h6a3.5"));
  const align = pathsOf(doc, "align-left");
  assert.equal(align.length, 1);
  assert.equal(align[0].getAttribute("stroke"), "#2B303A");
  assert.equal(align[0].getAttribute("d"), "M4 6h16M4 10h11M4 14h15M4 18h9");
  const strike = pathsOf(doc, "strikethrough");
  assert.equal(strike.length, 3);
  assert.equal(strike[2].getAttribute("stroke"), "#C82333");
  const textColor = pathsOf(doc, "text-color");
  assert.equal(textColor.length, 2);
  assert.equal(textColor[1].getAttribute("fill"), "#C82333");

  harness.host.__CONSORSOFFICE_ACTIVATE_MODULE__("SHEET");
  await flushAsyncTurns(10);
  const sheet = harness.document;
  const sheetBold = pathsOf(sheet, "bold");
  assert.equal(sheetBold.length, 1);
  assert.equal(sheetBold[0].getAttribute("fill"), "#F1F5F9");
  assert.ok(sheetBold[0].getAttribute("d").startsWith("M7 4.5h6a3.5"));
  const percent = pathsOf(sheet, "percent");
  assert.equal(percent.length, 3);
  assert.equal(percent[0].getAttribute("stroke"), "#107C41");
  assert.equal(percent[0].getAttribute("d"), "M18 6L6 18");
  const cf = pathsOf(sheet, "conditional-format");
  assert.equal(cf.length, 4);
  assert.equal(cf[1].getAttribute("fill"), "#107C41");
});
