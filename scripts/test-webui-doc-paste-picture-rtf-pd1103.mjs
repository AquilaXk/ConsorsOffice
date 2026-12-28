import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openPasteEditor, shape, shapes } from "./test-support/paste-harness.mjs";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";

// PD-1103: 붙여넣기 옵션 ▸ 그림 (선택 구간 그림 변환·RTF 단독 변환·글꼴/첨자 SVG) 및
// 선택하여 붙여넣기 ▸ 서식 있는 텍스트(RTF) 파싱·비활성/숨김·콤보 말줄임 방지 계약 시험.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function systemClipboard(entries) {
  const item = {
    types: Object.keys(entries),
    async getType(type) {
      const val = entries[type];
      if (val && typeof val === "object" && !(val instanceof Uint8Array)) return val;
      if (val instanceof Uint8Array) {
        return { size: val.byteLength, type, arrayBuffer: async () => val.buffer.slice(val.byteOffset, val.byteOffset + val.byteLength) };
      }
      return { size: Buffer.byteLength(val, "utf8"), type, text: async () => val };
    },
  };
  return {
    items: Object.keys(entries).length === 0 ? [] : [item],
    text: typeof entries["text/plain"] === "string" ? entries["text/plain"] : "",
    async read() { return this.items; },
    async readText() { return this.text; },
  };
}

function attachCloneContents(range) {
  range.cloneContents = () => {
    const sc = range.startContainer;
    const ec = range.endContainer ?? sc;
    const text = sc === ec && sc?.nodeType === 3 ? String(sc.data ?? "").slice(range.startOffset, range.endOffset) : "";
    const frag = sc.ownerDocument.createElement("div");
    if (text) frag.appendChild(sc.ownerDocument.createTextNode(text));
    return frag;
  };
  range.toString = () => {
    const sc = range.startContainer;
    const ec = range.endContainer ?? sc;
    return sc === ec && sc?.nodeType === 3 ? String(sc.data ?? "").slice(range.startOffset, range.endOffset) : "";
  };
  return range;
}

test("paste-picture converts selected body text to an inline picture when clipboard is empty, with 1-step undo and save payload", async () => {
  const t = await openPasteEditor({ paragraphs: ["앞선택글뒤"], clipboard: systemClipboard({}) });
  const p = t.blocks()[0];
  t.select(p.firstChild, 1, p.firstChild, 4);
  attachCloneContents(t.host.getSelection().getRangeAt(0));
  t.userClick(studioItem(t.document, "paste-picture"));
  await flushAsyncTurns(24);

  const imgs = t.editor.querySelectorAll("img.doc-inline-image");
  assert.equal(imgs.length, 1);
  assert.equal(imgs[0].dataset.eoImageFormat, "png");
  assert.equal(imgs[0].getAttribute("alt"), "선택한 글 그림");
  assert.ok(Number(imgs[0].dataset.eoImageWidthEmu) > 0);
  assert.ok(Number(imgs[0].dataset.eoImageHeightEmu) > 0);
  assert.ok(!t.editor.textContent.includes("선택글"), "selected text is replaced by picture");
  assert.equal(t.editor.textContent, "앞뒤");
  assert.equal(t.steps(), 1);
  assert.equal(t.feedback(), "붙여넣기 완료");

  const saved = t.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(t.editor, {});
  const savedImgs = saved.filter((b) => b.type === "image");
  assert.equal(savedImgs.length, 1);
  assert.equal(savedImgs[0].format, "png");
  assert.equal(savedImgs[0].alt, "선택한 글 그림");
  assert.ok(savedImgs[0].widthEmu > 0 && savedImgs[0].heightEmu > 0);

  await t.undo();
  assert.deepEqual(shapes(t.editor), ["p[앞선택글뒤]"]);
});

test("paste-picture replacing an entire paragraph leaves no ghost empty paragraph before the image", async () => {
  const t = await openPasteEditor({ paragraphs: ["전체문장", "다음"], clipboard: systemClipboard({}) });
  const p = t.blocks()[0];
  t.select(p.firstChild, 0, p.firstChild, 4);
  attachCloneContents(t.host.getSelection().getRangeAt(0));
  t.userClick(studioItem(t.document, "paste-picture"));
  await flushAsyncTurns(24);

  const kids = t.editor.childNodes.filter((n) => n.nodeType === 1 && n.tagName !== "FOOTER");
  assert.equal(kids[0].tagName, "IMG", "image replaces whole paragraph without leading empty <p>");
  assert.equal(t.steps(), 1);
  await t.undo();
  assert.deepEqual(shapes(t.editor), ["p[전체문장]", "p[다음]"]);
});

test("paste-picture refuses header selection and over-limit RTF clipboard without falling back", async () => {
  const hf = await openPasteEditor({
    markup: '<section data-eo-hf="header"><p>머리말</p></section><p>본문</p>',
    clipboard: systemClipboard({}),
  });
  const hfP = hf.editor.querySelector('section[data-eo-hf="header"] p');
  hf.select(hfP.firstChild, 0, hfP.firstChild, 3);
  attachCloneContents(hf.host.getSelection().getRangeAt(0));
  hf.userClick(studioItem(hf.document, "paste-picture"));
  await flushAsyncTurns(24);
  assert.equal(hf.editor.querySelectorAll("img").length, 0);
  assert.equal(hf.feedback(), "그림으로 붙여넣을 내용이 없습니다");

  const R = hf.host.__CONSORSOFFICE_DOC_RTF__;
  const overRtf = { size: R.LIMITS.MAX_RTF_CHARS + 1, type: "text/rtf", text: async () => "{\\rtf1 x}" };
  const over = await openPasteEditor({ paragraphs: ["선택"], clipboard: systemClipboard({ "text/rtf": overRtf }) });
  const op = over.blocks()[0];
  over.select(op.firstChild, 0, op.firstChild, 2);
  attachCloneContents(over.host.getSelection().getRangeAt(0));
  over.userClick(studioItem(over.document, "paste-picture"));
  await flushAsyncTurns(24);
  assert.equal(over.editor.querySelectorAll("img").length, 0);
  assert.equal(over.feedback(), "붙여넣을 내용이 너무 큽니다");
});

test("text-picture SVG keeps validated font family, superscript/subscript, and supports RTF-only clipboards", async () => {
  const t = await openPasteEditor({
    paragraphs: [""],
    clipboard: systemClipboard({ "text/rtf": String.raw`{\rtf1\ansi\ansicpg949{\fonttbl{\f0\fnil Malgun Gothic;}}\b\f0 \u-10916?\par}` }),
  });
  const TP = t.host.__CONSORSOFFICE_DOC_TEXT_PICTURE__;
  const built = TP.buildSvg([
    {
      type: "text",
      tag: "p",
      runs: [
        { text: "글꼴", fmt: { font: "Malgun Gothic", eastfont: "Noto Sans KR" } },
        { text: "위", fmt: { superscript: true } },
        { text: "아래", fmt: { subscript: true } },
        { text: "위험", fmt: { font: 'Bad"font' } },
      ],
    },
  ]);
  assert.match(built.svg, /font-family="'Malgun Gothic', 'Noto Sans KR', sans-serif"/);
  assert.match(built.svg, /font-family="sans-serif"/, "unsafe font name is rejected");
  assert.ok(!built.svg.includes("Bad"));
  assert.match(built.svg, /font-size="10\.56"/, "superscript/subscript size scaled down");

  t.caretAt(t.blocks()[0], 0);
  t.userClick(studioItem(t.document, "paste-special"));
  await flushAsyncTurns(24);
  assert.deepEqual(
    Array.from(t.document.getElementById("doc-ps-format").querySelectorAll("option"), (o) => o.textContent),
    ["서식 있는 텍스트(RTF)", "그림"],
  );
  t.document.getElementById("doc-ps-format").value = "picture";
  t.userClick(t.document.getElementById("btn-doc-ps-ok"));
  await flushAsyncTurns(24);
  assert.equal(t.editor.querySelectorAll("img.doc-inline-image").length, 1);
});

test("doc-rtf decodes CP949/Unicode font names, leading RGB color table, continuation table rows, and drops empty RTF", async () => {
  const t = await openPasteEditor({ paragraphs: [""], clipboard: systemClipboard({ "text/rtf": String.raw`{\rtf1\ansi\pard\par}` }) });
  const R = t.host.__CONSORSOFFICE_DOC_RTF__;

  // Empty paragraph and line-break-only RTF return empty string so paste-special hides RTF.
  assert.equal(R.rtfToHtml(String.raw`{\rtf1\ansi\pard\par}`), "");
  assert.equal(R.rtfToHtml(String.raw`{\rtf1\ansi\line}`), "");
  t.caretAt(t.blocks()[0], 0);
  t.userClick(studioItem(t.document, "paste-special"));
  await flushAsyncTurns(24);
  assert.equal(t.document.getElementById("doc-paste-special-dialog").open, false);
  assert.equal(t.feedback(), "붙일 클립보드 내용이 없습니다");

  // CP949 hex font name (맑은 고딕), Unicode font escape, index-0 RGB color, and continuation table row via \intbl.
  const cp949Font = String.raw`{\rtf1\ansi\ansicpg949{\fonttbl{\f0\fnil \'b8\'bc\'c0\'ba \'b0\'ed\'b5\'f1;}{\f1\fnil \u-17967?\u-14528?;}}{\colortbl\red255\green0\blue0;}\pard\f0\cf0 첫째\par\pard\f1 둘째\par\trowd A\cell B\cell\row\intbl C\cell D\cell\row}`;
  const html = R.rtfToHtml(cp949Font);
  assert.match(html, /font-family:&quot;맑은 고딕&quot;/);
  assert.match(html, /font-family:&quot;맑은&quot;/);
  assert.match(html, /color:#FF0000/);
  assert.equal((html.match(/<table>/g) || []).length, 1, "continuation row stays inside the same table");
  assert.equal((html.match(/<tr>/g) || []).length, 2, "two rows parsed");

  // Paste-special oversized RTF reports size message instead of empty clipboard.
  const over = await openPasteEditor({
    paragraphs: [""],
    clipboard: systemClipboard({ "text/rtf": { size: R.LIMITS.MAX_RTF_CHARS + 1, type: "text/rtf", text: async () => "" } }),
  });
  over.caretAt(over.blocks()[0], 0);
  over.userClick(studioItem(over.document, "paste-special"));
  await flushAsyncTurns(24);
  assert.equal(over.document.getElementById("doc-paste-special-dialog").open, false);
  assert.equal(over.feedback(), "붙여넣을 내용이 너무 큽니다");
});

test("doc-paste-special-dialog uses --modal-doc-box-width-lg token to prevent RTF label ellipsis", () => {
  const css = fs.readFileSync(path.join(REPO, "crates/consorsoffice-app/ui/shell.css"), "utf8");
  assert.match(css, /#doc-paste-special-dialog \.custom-select\.dialog-select\s*\{\s*width:\s*var\(--modal-doc-box-width-lg\);/);
  assert.match(css, /#doc-paste-special-dialog \.custom-select-menu\s*\{\s*min-width:\s*var\(--control-width-full\);/);
});
