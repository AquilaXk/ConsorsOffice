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

test("대응 소스가 없는 리본 키는 기존 레이어를 유지한다", () => {
  const api = loadIconsApi();
  const fillColor = renderedPaths(api, "fill-color");
  assert.equal(fillColor.paths.at(-1).fill, "#f6e04c");
  const valign = renderedPaths(api, "valign-top");
  assert.equal(valign.paths.length, 1);
  assert.equal(valign.paths[0].d, "M3 3.5H21 M3 7.5H21 M3 11.5H21");
  assert.equal(valign.paths[0].stroke, "var(--ui-text)");
  const sheetOrientation = renderedPaths(api, "sheet-orientation");
  assert.equal(sheetOrientation.paths.length, 2);
  assert.equal(sheetOrientation.paths[1].stroke, "#357bff");
  const icons = api.ICONS;
  assert.ok(icons["file-pages"], "Pages-only keys stay registered");
  assert.ok(Array.isArray(icons.symbols) && icons.symbols.length >= 3, "symbols keeps the 3-segment glyph contract");
  const symbolsSvg = api.createIcon(fakeDocument, "symbols");
  assert.equal(symbolsSvg.children.length, 1);
  assert.equal(symbolsSvg.children[0].attributes.stroke, "#2B303A");
  assert.equal(symbolsSvg.children[0].attributes["stroke-width"], "1.7");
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
