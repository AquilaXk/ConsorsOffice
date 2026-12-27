import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { createRunHarness, p } from "./test-support/doc-run-harness.mjs";
import { readText } from "./test-support/read-text.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";

// 모달 전수 매칭 배치 23 재작업 4차 (PD-1049): 페이지 색 채우기 효과 3탭(그라데이션·질감·패턴)의
// UI·저장 페이로드·페이지 렌더·실행 취소, 그리고 새 탭의 참조 문구.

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
const labels = (h, selector) => Array.from(byId(h, "doc-page-color-dialog").querySelectorAll(selector), (el) => el.textContent.trim());

test("PD-1049 페이지 색 dialog adds 그라데이션·질감·패턴 tabs with the reference labels", async () => {
  const h = await createRunHarness([p("본문")]);
  await run(h, "layout-page-color");
  assert.deepEqual(labels(h, ".dialog-tabs .dialog-tab"), ["단색", "그림", "그라데이션", "질감", "패턴"]);
  click(h, "doc-pc-tab-gradient");
  assert.equal(byId(h, "doc-pc-mode").value, "gradient");
  assert.equal(byId(h, "doc-pc-pane-gradient").hidden, false);
  assert.deepEqual(labels(h, "#doc-pc-pane-gradient .dialog-label"), ["색 1:", "색 2:", "음영 스타일:", "예제:"]);
  assert.deepEqual(
    Array.from(byId(h, "doc-pc-grad-style").querySelectorAll("option"), (el) => el.textContent.trim()),
    ["모서리에서", "하향 대각선", "가로", "가운데에서", "상향 대각선", "세로"],
  );
  click(h, "doc-pc-tab-texture");
  assert.equal(byId(h, "doc-pc-pane-texture").hidden, false);
  assert.deepEqual(labels(h, "#doc-pc-pane-texture .dialog-label"), ["질감:", "파일:", "예제:"]);
  assert.equal(byId(h, "btn-doc-pc-texture").textContent.trim(), "질감 선택…");
  click(h, "doc-pc-tab-pattern");
  assert.equal(byId(h, "doc-pc-pane-pattern").hidden, false);
  assert.deepEqual(labels(h, "#doc-pc-pane-pattern .dialog-label"), ["무늬:", "전경색:", "배경색:", "예제:"]);
  assert.equal(byId(h, "doc-pc-pattern").querySelectorAll("option").length, 48);
});

test("PD-1049 gradient stores colors and shading style and renders on pages", async () => {
  const h = await createRunHarness([p("본문")]);
  await run(h, "layout-page-color");
  click(h, "doc-pc-tab-gradient");
  change(h, "doc-pc-grad1", "#ff0000");
  change(h, "doc-pc-grad2", "#0000ff");
  change(h, "doc-pc-grad-style", "vertical");
  assert.match(byId(h, "doc-pc-grad-preview").style.background, /linear-gradient\(to bottom/);
  click(h, "btn-doc-pc-ok");
  await flushAsyncTurns(8);
  assert.deepEqual(payload(h).pageFill, { kind: "gradient", color1: "FF0000", color2: "0000FF", style: "vertical" });
  assert.equal(payload(h).pageColor, "FF0000");
  assert.equal(metaOf(h).pageFill.style, "vertical");
  const overlays = h.host.__CONSORSOFFICE_DOC_PAGE_OVERLAYS__;
  const layer = h.document.createElement("div");
  const sheet = h.document.createElement("div");
  layer.appendChild(sheet);
  overlays.renderSheetOverlays(h.editor, layer, null);
  assert.match(sheet.style.backgroundImage, /^linear-gradient\(to bottom, #ff0000, #0000ff\)$/);
  assert.equal(sheet.style.backgroundColor, "#ff0000");
  const printed = h.document.createElement("div");
  overlays.renderPrintOverlays(h.document, h.editor, null, [printed]);
  assert.equal(printed.style.backgroundImage, "", "배경색 및 이미지 인쇄 is off by default");
  await run(h, "layout-page-color");
  assert.equal(byId(h, "doc-pc-mode").value, "gradient");
  assert.equal(byId(h, "doc-pc-grad1").value, "#ff0000");
  assert.equal(byId(h, "doc-pc-grad2").value, "#0000ff");
  assert.equal(byId(h, "doc-pc-grad-style").value, "vertical");
  click(h, "doc-pc-tab-solid");
  click(h, "btn-doc-pc-ok");
  await flushAsyncTurns(8);
  assert.equal(payload(h).pageFill, undefined);
  assert.equal(payload(h).pageColor, "FF0000");
});

test("PD-1049 pattern stores tile and colors and renders the pattern over the background color", async () => {
  const h = await createRunHarness([p("본문")]);
  await run(h, "layout-page-color");
  click(h, "doc-pc-tab-pattern");
  change(h, "doc-pc-pattern", "f37");
  change(h, "doc-pc-pat-fg", "#112233");
  change(h, "doc-pc-pat-bg", "#ffffff");
  assert.equal(byId(h, "doc-pc-pattern-preview").style.backgroundColor, "#ffffff");
  assert.match(byId(h, "doc-pc-pattern-preview").style.backgroundImage, /repeating-linear-gradient/);
  assert.equal(byId(h, "doc-pc-pattern-preview").style.backgroundRepeat, "repeat");
  assert.equal(byId(h, "doc-pc-pattern-preview").style.backgroundSize, "12px 12px");
  click(h, "btn-doc-pc-ok");
  await flushAsyncTurns(8);
  assert.deepEqual(payload(h).pageFill, { kind: "pattern", pattern: 37, foreground: "112233", background: "FFFFFF" });
  assert.equal(payload(h).pageColor, "FFFFFF");
  const overlays = h.host.__CONSORSOFFICE_DOC_PAGE_OVERLAYS__;
  const layer = h.document.createElement("div");
  const sheet = h.document.createElement("div");
  layer.appendChild(sheet);
  overlays.renderSheetOverlays(h.editor, layer, null);
  assert.equal(sheet.style.backgroundColor, "#ffffff");
  assert.match(sheet.style.backgroundImage, /repeating-linear-gradient/);
  assert.equal(sheet.style.backgroundRepeat, "repeat");
  assert.equal(sheet.style.backgroundSize, "12px 12px");
  await run(h, "layout-page-color");
  assert.equal(byId(h, "doc-pc-mode").value, "pattern");
  assert.equal(byId(h, "doc-pc-pattern").value, "f37");
  assert.equal(byId(h, "doc-pc-pat-fg").value, "#112233");
});

test("PD-1049 texture tiles a picture, survives reopen and undo, and follows the print option", async () => {
  const h = await createRunHarness([p("본문")]);
  await run(h, "layout-page-color");
  click(h, "doc-pc-tab-texture");
  const input = byId(h, "doc-pc-texture-input");
  input.files = [{ name: "천.png", type: "image/png", size: PNG_BYTES.length, arrayBuffer: async () => PNG_BYTES.buffer.slice(PNG_BYTES.byteOffset, PNG_BYTES.byteOffset + PNG_BYTES.byteLength) }];
  input.dispatchEvent({ type: "change", target: input });
  await flushAsyncTurns(8);
  assert.equal(byId(h, "doc-pc-texture-name").textContent, "천.png");
  assert.equal(byId(h, "doc-pc-texture-preview").style.backgroundRepeat, "repeat");
  click(h, "btn-doc-pc-ok");
  await flushAsyncTurns(8);
  assert.equal(payload(h).pageImage.tile, true);
  assert.equal(payload(h).pageFill, undefined);
  assert.equal(metaOf(h).pageImage.tile, true);
  const overlays = h.host.__CONSORSOFFICE_DOC_PAGE_OVERLAYS__;
  const layer = h.document.createElement("div");
  const sheet = h.document.createElement("div");
  layer.appendChild(sheet);
  overlays.renderSheetOverlays(h.editor, layer, null);
  assert.match(sheet.style.backgroundImage, /^url\(/);
  assert.equal(sheet.style.backgroundRepeat, "repeat");
  assert.equal(sheet.style.backgroundSize, "auto");
  await run(h, "layout-page-color");
  assert.equal(byId(h, "doc-pc-mode").value, "texture");
  click(h, "doc-pc-tab-solid");
  click(h, "btn-doc-pc-ok");
  await flushAsyncTurns(8);
  assert.equal(payload(h).pageImage, undefined);
  h.userClick(studioItem(h.document, "studio-undo"));
  await flushAsyncTurns(8);
  assert.equal(metaOf(h).pageImage.tile, true, "undo brings the texture back");
});

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const PARITY = readText(path.join(REPO, "docs/parity/doc.md"));
const DESIGN_SYSTEM = readText(path.join(REPO, "docs/design-system.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));

test("PD-1049 policy entry, weight, vacant numbers and parity/design docs are registered", () => {
  assert.match(POLICY, /^## PD-1049:/m);
  assert.match(POLICY, /- \*\*Decision \(`PD-1049`\)\*\*/);
  assert.ok(Number.isFinite(WEIGHTS["test-webui-modal-doc-23-rework4-pd1049.mjs"]) && WEIGHTS["test-webui-modal-doc-23-rework4-pd1049.mjs"] >= 1);
  assert.equal((PARITY.match(/PD-1049/g) ?? []).length >= 2, true);
  assert.match(PARITY, /그라데이션·질감·패턴 5탭/);
  assert.match(DESIGN_SYSTEM, /PD-1049/);
  for (const n of [1039, 1040, 1043, 1044, 1047, 1048]) assert.ok(KNOWN_VACANT_PD_NUMBERS.has(n), `PD-${n} is registered vacant`);
  for (const n of [1041, 1042, 1045, 1046]) assert.equal(KNOWN_VACANT_PD_NUMBERS.has(n), false, `PD-${n} is used, not vacant`);
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1049), false, "PD-1049 is used, not vacant");
});
