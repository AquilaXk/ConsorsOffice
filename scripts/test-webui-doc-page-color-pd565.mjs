import test from "node:test";
import assert from "node:assert/strict";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { createRunHarness, p } from "./test-support/doc-run-harness.mjs";

// 문서 페이지 색의 테마 색 선택과 그림 채우기 (PD-565).

const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const PNG_BYTES = new Uint8Array(Buffer.from(PNG_B64, "base64"));

const byId = (h, id) => h.document.getElementById(id);
const run = async (h, cmd) => {
  h.userClick(studioItem(h.document, cmd));
  await flushAsyncTurns(8);
};
const click = (h, id) => h.userClick(byId(h, id));
const change = (h, id, value) => {
  const el = byId(h, id);
  el.value = String(value);
  el.dispatchEvent({ type: "change", target: el, bubbles: true });
};
const payload = (h) => h.host.__CONSORSOFFICE_SAVE_DOC_META__.collectDocAnnotations(h.editor);
const metaOf = (h) => h.host.__CONSORSOFFICE_SAVE_DOC_META__.readWordMeta(h.editor.dataset.eoWordMeta);
const pickFile = async (h, name, bytes) => {
  const input = byId(h, "doc-pc-file-input");
  input.files = [{ name, type: "image/png", size: bytes.length, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) }];
  input.dispatchEvent({ type: "change", target: input });
  await flushAsyncTurns(8);
};

test("페이지 색 offers the document theme colours and picks one", async () => {
  const h = await createRunHarness([p("본문")]);
  const colors = ["000000", "FFFFFF", "44546A", "E7E6E6", "4472C4", "ED7D31", "A5A5A5", "FFC000", "5B9BD5", "70AD47", "0563C1", "954F72"];
  h.editor.dataset.eoWordMeta = JSON.stringify({ docTheme: { name: "Office", colors, majorFont: "맑은 고딕", minorFont: "맑은 고딕" } });
  await run(h, "layout-page-color");
  const theme = byId(h, "doc-pc-color-host").querySelector(".eo-theme-colors");
  assert.ok(theme, "the palette has a theme colour row");
  assert.equal(theme.querySelector("div").textContent, "테마 색");
  const swatches = Array.from(theme.querySelectorAll(".sb-hl-swatch"));
  assert.equal(swatches.length, 12);
  const accent1 = swatches.find((b) => b.title === "#4472c4");
  assert.ok(accent1, "the theme's accent1 is in the row");
  h.userClick(accent1);
  click(h, "btn-doc-pc-ok");
  await flushAsyncTurns(6);
  assert.equal(payload(h).pageColor, "4472C4");
  assert.equal(h.editor.style.getPropertyValue("--doc-page-color"), "#4472C4");
});

test("그림 채우기 stores a page picture, shows it on pages, and follows the print option", async () => {
  const h = await createRunHarness([p("본문")]);
  await run(h, "layout-page-color");
  assert.equal(byId(h, "doc-pc-picture-row").hidden, true);
  change(h, "doc-pc-mode", "picture");
  assert.equal(byId(h, "doc-pc-color-row").hidden, true);
  assert.equal(byId(h, "doc-pc-picture-row").hidden, false);
  await pickFile(h, "배경.png", PNG_BYTES);
  assert.equal(byId(h, "doc-pc-file-name").textContent, "배경.png");
  assert.equal(byId(h, "doc-pc-preview").hidden, false);
  assert.match(byId(h, "doc-pc-preview").style.backgroundImage, /^url\(/);
  click(h, "btn-doc-pc-ok");
  await flushAsyncTurns(6);
  const image = metaOf(h).pageImage;
  assert.match(image.id, /^img\d+$/);
  assert.equal(payload(h).pageImage.format, "png");
  assert.equal(payload(h).pageImage.base64, PNG_B64);
  assert.equal(metaOf(h).pageColor, undefined);
  const overlays = h.host.__CONSORSOFFICE_DOC_PAGE_OVERLAYS__;
  const layer = h.document.createElement("div");
  const sheet = h.document.createElement("div");
  layer.appendChild(sheet);
  overlays.renderSheetOverlays(h.editor, layer, null);
  assert.match(sheet.style.backgroundImage, /^url\(/);
  assert.equal(sheet.style.backgroundSize, "100% 100%");
  const printed = h.document.createElement("div");
  overlays.renderPrintOverlays(h.document, h.editor, null, [printed]);
  assert.equal(printed.style.backgroundImage, "", "배경색 및 이미지 인쇄 is off by default");
  await run(h, "doc-options");
  h.userClick(byId(h, "doc-options-dialog").querySelector('[data-opt-tab="display"]'));
  byId(h, "doc-opt-print-background").checked = true;
  click(h, "btn-doc-opt-ok");
  await flushAsyncTurns(6);
  assert.equal(h.host.__CONSORSOFFICE_DOC_OPTIONS__.printBackground(), true);
  const printedOn = h.document.createElement("div");
  overlays.renderPrintOverlays(h.document, h.editor, null, [printedOn]);
  assert.match(printedOn.style.backgroundImage, /^url\(/);
});

test("a page picture reopens in 그림 mode and 그림 지우기 removes it in one undo step", async () => {
  const h = await createRunHarness([p("본문")]);
  await run(h, "layout-page-color");
  change(h, "doc-pc-mode", "picture");
  await pickFile(h, "배경.png", PNG_BYTES);
  click(h, "btn-doc-pc-ok");
  await flushAsyncTurns(6);
  assert.ok(metaOf(h).pageImage);
  await run(h, "layout-page-color");
  assert.equal(byId(h, "doc-pc-mode").value, "picture");
  assert.equal(byId(h, "doc-pc-preview").hidden, false);
  click(h, "btn-doc-pc-clear");
  assert.equal(byId(h, "doc-pc-preview").hidden, true);
  click(h, "btn-doc-pc-ok");
  await flushAsyncTurns(6);
  assert.equal(metaOf(h).pageImage, undefined);
  assert.equal(payload(h).pageImage, undefined);
  h.userClick(studioItem(h.document, "studio-undo"));
  await flushAsyncTurns(8);
  assert.ok(metaOf(h).pageImage, "undo brings the page picture back");
});

test("a hostile page picture is cleaned and unsupported files are refused", async () => {
  const h = await createRunHarness([p("본문")]);
  for (const bad of [{ id: "x" }, { id: "../img1" }, { id: 7 }, "img1", null, []]) {
    assert.equal(h.host.__CONSORSOFFICE_SAVE_DOC_META__.readWordMeta(JSON.stringify({ pageImage: bad })).pageImage, undefined, JSON.stringify(bad));
  }
  assert.deepEqual(h.host.__CONSORSOFFICE_SAVE_DOC_META__.readWordMeta(JSON.stringify({ pageImage: { id: "img12", alt: "배경" } })).pageImage, { id: "img12", alt: "배경" });
  await run(h, "layout-page-color");
  change(h, "doc-pc-mode", "picture");
  await pickFile(h, "그림.gif", new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]));
  assert.match(byId(h, "doc-pc-status").textContent, /PNG 또는 JPEG/);
  assert.equal(byId(h, "doc-pc-preview").hidden, true);
  const huge = { name: "큰.png", size: 33 * 1024 * 1024, arrayBuffer: async () => PNG_BYTES.buffer };
  const input = byId(h, "doc-pc-file-input");
  input.files = [huge];
  input.dispatchEvent({ type: "change", target: input });
  await flushAsyncTurns(6);
  assert.match(byId(h, "doc-pc-status").textContent, /한도/);
});

test("an opened page picture comes back into the settings and the save payload", async () => {
  const h = await createRunHarness([p("본문")]);
  const metaApi = h.host.__CONSORSOFFICE_SAVE_DOC_META__;
  const packed = metaApi.wordMetaOfOpen({ pageImage: { format: "png", base64: PNG_B64, alt: "배경" } }, "문서.docx");
  const meta = metaApi.readWordMeta(packed);
  assert.match(meta.pageImage.id, /^img\d+$/);
  assert.equal(meta.pageImage.alt, "배경");
  const stored = h.host.__CONSORSOFFICE_SHEET_UTILS__.getDocImage(meta.pageImage.id);
  assert.equal(stored.base64, PNG_B64);
  assert.equal(stored.format, "png");
});
