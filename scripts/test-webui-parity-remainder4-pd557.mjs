import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createRunHarness, p } from "./test-support/doc-run-harness.mjs";
import { makeTestPng, openPasteEditor } from "./test-support/paste-harness.mjs";
import { switchModule, studioItem } from "./test-support/modules.mjs";

// PD-557: 패리티 잔여 4차 — 문서 붙여넣기 그림의 글 그림 변환, 슬라이드 오디오 녹음, Pages 도구 막대,
// 한글 정렬(기존 구현 확인).

function mp4(len = 64) {
  const b = new Uint8Array(len).fill(5);
  b.set([0, 0, 0, 20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
  return b;
}

function clipOf(entries) {
  return {
    items: Object.keys(entries).length ? [{
      types: Object.keys(entries),
      async getType(type) {
        const val = entries[type];
        if (val instanceof Uint8Array) {
          return { size: val.byteLength, type, arrayBuffer: async () => val.buffer.slice(val.byteOffset, val.byteOffset + val.byteLength) };
        }
        return { size: Buffer.byteLength(String(val), "utf8"), type, text: async () => String(val) };
      },
    }] : [],
    text: typeof entries["text/plain"] === "string" ? entries["text/plain"] : "",
    async read() { return this.items; },
    async readText() { return this.text; },
  };
}

test("DOC 붙여넣기 옵션 > 그림 turns plain text and rich HTML text into an inline picture", async () => {
  const text = await openPasteEditor({ paragraphs: ["앞뒤"], clipboard: clipOf({ "text/plain": "둘째 줄\n셋째 줄" }) });
  const para = text.blocks()[0];
  text.select(para.firstChild, 1, para.firstChild, 1);
  text.userClick(studioItem(text.document, "paste-picture"));
  await flushAsyncTurns(24);
  assert.equal(text.editor.querySelectorAll("img.doc-inline-image").length, 1, "text becomes a picture");
  assert.equal(text.editor.textContent, "앞뒤", "the converted text is not also pasted as text");
  assert.equal(text.feedback(), "붙여넣기 완료");

  const rich = await openPasteEditor({
    paragraphs: ["앞뒤"],
    clipboard: clipOf({ "text/html": '<p style="text-align:center"><b>굵게</b> <span style="color:#00ff00">초록</span></p>', "text/plain": "굵게 초록" }),
  });
  const richPara = rich.blocks()[0];
  rich.select(richPara.firstChild, 1, richPara.firstChild, 1);
  rich.userClick(studioItem(rich.document, "paste-picture"));
  await flushAsyncTurns(24);
  assert.equal(rich.editor.querySelectorAll("img.doc-inline-image").length, 1, "HTML text becomes a picture");
  assert.equal(rich.editor.textContent, "앞뒤");
  // The SVG built from the inert model carries the text and the emphasis, never raw HTML.
  const built = rich.host.__CONSORSOFFICE_DOC_TEXT_PICTURE__.buildSvg([
    { type: "text", tag: "p", align: "center", runs: [
      { text: "굵게", fmt: { bold: true, color: "FF0000" }, href: null },
      { text: " 초록", fmt: { color: "00FF00" }, href: null },
    ] },
  ]);
  assert.match(built.svg, /<svg [^>]*width="720"/);
  assert.match(built.svg, /font-weight="bold"/);
  assert.match(built.svg, /fill="#ff0000"/);
  assert.match(built.svg, /fill="#00ff00"/);
  assert.ok(!/script|onload|onerror/i.test(built.svg));

  // A picture file is still taken as it is, not redrawn.
  const image = await openPasteEditor({ paragraphs: ["앞뒤"], clipboard: clipOf({ "image/png": makeTestPng(5, 3) }) });
  const imagePara = image.blocks()[0];
  image.select(imagePara.firstChild, 1, imagePara.firstChild, 1);
  image.userClick(studioItem(image.document, "paste-picture"));
  await flushAsyncTurns(24);
  assert.equal(image.editor.querySelectorAll("img.doc-inline-image").length, 1);
  assert.equal(image.feedback(), "붙여넣기 완료");
});

async function openSlide() {
  const h = await createWorkspaceHarness({ search: "?module=SLIDE&win=w-rem4-slide" });
  await flushAsyncTurns(10);
  switchModule(h.document, "SLIDE");
  await flushAsyncTurns(6);
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  const tool = h.host.__CONSORSOFFICE_CREATE_SLIDE_MEDIA__({ document: h.document, slideDeckState: [canvas.currentSlide()] }, canvas);
  return { h, canvas, tool };
}

test("SLIDE 삽입 > 미디어 > 오디오 carries 오디오 녹음… and inserts the recorded audio", async () => {
  const { h, canvas, tool } = await openSlide();
  const label = h.document.querySelector('[data-slide-act="record-audio"] .md-label');
  assert.equal(label?.textContent, "오디오 녹음…");
  assert.equal(h.host.__CONSORSOFFICE_NATIVE_MENU_SLIDE__.ACTIONS["slide:record-audio"], "slide-act:record-audio");
  let tracksStopped = 0;
  let started = 0;
  class FakeRecorder {
    static isTypeSupported(type) { return type === "audio/mp4" || type === "audio/mp4;codecs=mp4a.40.2"; }
    constructor(stream, opts = {}) {
      this.stream = stream;
      this.mimeType = opts.mimeType || "audio/mp4";
      this.state = "inactive";
    }
    start() { this.state = "recording"; started += 1; }
    stop() {
      this.state = "inactive";
      this.ondataavailable?.({ data: new Blob([mp4()], { type: this.mimeType }) });
      this.onstop?.();
    }
  }
  h.host.MediaRecorder = FakeRecorder;
  h.host.navigator.mediaDevices = { getUserMedia: async () => ({ getTracks: () => [{ stop() { tracksStopped += 1; } }] }) };
  assert.equal(tool.run("record-audio"), true);
  await flushAsyncTurns(6);
  const dialog = h.document.getElementById("slide-audio-record-dialog");
  assert.ok(dialog, "the recording dialog is built");
  assert.ok(dialog.open || dialog.hasAttribute("open"), "the dialog opens");
  assert.equal(h.document.getElementById("slide-audio-record-title").textContent, "소리 녹음");
  h.document.getElementById("btn-slide-record-record").click();
  await flushAsyncTurns(8);
  assert.equal(started, 1);
  assert.equal(h.document.getElementById("btn-slide-record-stop").disabled, false);
  h.document.getElementById("btn-slide-record-stop").click();
  await flushAsyncTurns(20);
  assert.equal(tracksStopped, 1, "the microphone tracks are released");
  const insert = h.document.getElementById("btn-slide-record-insert");
  assert.equal(insert.textContent, "확인");
  assert.equal(insert.disabled, false, "the recording is ready to insert");
  assert.equal(h.document.getElementById("slide-audio-record-status").textContent, "");
  insert.click();
  await flushAsyncTurns(20);
  const elements = canvas.getElements();
  assert.equal(elements.length, 1);
  assert.equal(elements[0].mediaKind, "audio");
  assert.equal(h.document.getElementById("status-command-feedback").textContent, "오디오 삽입");

  const wav = h.host.__CONSORSOFFICE_SLIDE_MEDIA__.encodeWavBytes(new Float32Array([0, 0.5, -0.5, 1]), 16000);
  assert.ok(wav instanceof Uint8Array && wav.length === 44 + 8);
  assert.equal(h.host.__CONSORSOFFICE_SLIDE_MEDIA__.headerMatches("wav", wav), true);
});

test("SLIDE 오디오 녹음 without a microphone reports it in the dialog", async () => {
  const { h, tool } = await openSlide();
  delete h.host.MediaRecorder;
  delete h.host.navigator.mediaDevices;
  assert.equal(tool.run("record-audio"), true);
  await flushAsyncTurns(5);
  h.document.getElementById("btn-slide-record-record").click();
  await flushAsyncTurns(5);
  assert.equal(h.document.getElementById("slide-audio-record-status").textContent, "마이크를 사용할 수 없습니다");
  h.document.getElementById("btn-slide-record-cancel").click();
  await flushAsyncTurns(5);
});

test("PAGES 도구 막대 carries 보기·확대/축소·삽입·포맷·문서 and opens their command menus", async () => {
  const h = await createRunHarness([p("가나다라")]);
  h.editor.dataset.eoDocFlavor = "pages";
  h.document.defaultView.__CONSORSOFFICE_ACTIVATE_MODULE__("DOC");
  await flushAsyncTurns(10);
  const buttons = [...h.document.querySelectorAll('[data-kinds="PAGES"] .tb-btn')].filter((btn) => btn.closest("#icon-toolbar") && btn.parentElement.getAttribute("data-kinds") === "PAGES");
  assert.deepEqual(buttons.map((b) => b.getAttribute("aria-label")), ["보기", "확대/축소", "삽입", "서식", "문서"]);
  const byTool = (name) => h.document.querySelector(`#icon-toolbar [data-pages-tool="${name}"]`);
  const popup = () => h.document.getElementById("pages-tool-popup");
  const labels = () => [...popup().querySelectorAll(".eo-ribbon-popup-item")].map((item) => item.querySelector(".md-label").textContent);
  h.userClick(byTool("view"));
  await flushAsyncTurns(4);
  assert.equal(byTool("view").getAttribute("aria-expanded"), "true");
  assert.deepEqual(labels(), ["페이지 썸네일", "목차 보기", "레이아웃 보기", "단락 표시", "단어 수"]);
  h.document.dispatchEvent({ type: "keydown", key: "Escape", preventDefault() {} });
  assert.equal(byTool("view").getAttribute("aria-expanded"), "false");
  h.userClick(byTool("zoom"));
  await flushAsyncTurns(4);
  assert.deepEqual(labels(), ["확대", "축소", "한 페이지", "페이지 너비", "100%"]);
  let clicked = 0;
  const fit = h.document.querySelector('.md-item[data-kinds~="PAGES"][data-studio-menu-cmd="zoom-fit-page"]');
  const orig = fit.click;
  fit.click = () => { clicked += 1; };
  h.userClick([...popup().querySelectorAll(".eo-ribbon-popup-item")].find((item) => item.textContent === "한 페이지"));
  await flushAsyncTurns(4);
  fit.click = orig;
  assert.equal(clicked, 1, "the popup item runs the Pages command");
  h.userClick(byTool("insert"));
  await flushAsyncTurns(4);
  assert.ok(labels().includes("표") && labels().includes("차트") && labels().includes("텍스트 상자"));
  assert.ok(labels().includes("새 메모"));
});
