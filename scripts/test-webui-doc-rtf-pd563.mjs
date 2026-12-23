import test from "node:test";
import assert from "node:assert/strict";
import { allElements, openPasteEditor, shape } from "./test-support/paste-harness.mjs";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";

// 선택하여 붙여넣기 ▸ 서식 있는 텍스트(RTF) of the word processor window (PD-563): the RTF of the clipboard is read by
// `doc-rtf.js` into the HTML the paste model already takes, and goes through the same clean-up, inert parser and limits as
// the HTML format. The RTF is untrusted: escaped text stays text, skipped destinations do not reach the page.

function systemClipboard(entries) {
  const item = {
    types: Object.keys(entries),
    async getType(type) {
      const val = entries[type];
      if (val instanceof Uint8Array) return { size: val.byteLength, type, arrayBuffer: async () => val.buffer.slice(val.byteOffset, val.byteOffset + val.byteLength) };
      if (val && typeof val === "object") return val;
      return { size: Buffer.byteLength(val, "utf8"), type, text: async () => val };
    },
  };
  return {
    items: Object.keys(entries).length === 0 ? [] : [item],
    text: typeof entries["text/plain"] === "string" ? entries["text/plain"] : "",
    async read() {
      return this.items;
    },
    async readText() {
      return this.text;
    },
  };
}

const RTF = String.raw`{\rtf1\ansi\ansicpg949\deff0
{\fonttbl{\f0\fnil\fcharset0 Malgun Gothic;}}
{\colortbl;\red255\green0\blue0;\red255\green255\blue0;}
{\*\generator ConsorsOffice;}{\stylesheet{\s0 Normal;}}
\pard\qc\b\i\ul\strike\fs32\cf1\highlight2\f0 \u-10916?\par
\pard\ql\plain\fs24\cf0\highlight0 plain \{<script>alert(1)</script>\}\par
{\field{\*\fldinst HYPERLINK "https://evil.example/"}{\fldrslt 보임}}\par
{\pict\pngblip\picw1\pich1 89504e47}\par
\trowd\cellx2000\cellx4000 A\cell B\cell\row
\pard\plain 끝\par}`;

async function openWith(entries, paragraphs = ["앞뒤"]) {
  const t = await openPasteEditor({ paragraphs, clipboard: systemClipboard(entries) });
  const para = t.blocks()[0];
  t.select(para.firstChild, 1, para.firstChild, 1);
  const run = async (cmd) => {
    t.userClick(studioItem(t.document, cmd));
    await flushAsyncTurns(24);
  };
  return { ...t, run };
}

const options = (t) => Array.from(t.document.getElementById("doc-ps-format").querySelectorAll("option"), (o) => o.textContent);

test("RTF reads paragraphs, Korean escapes, character formats, tables and skipped destinations", async () => {
  const t = await openWith({ "text/rtf": RTF, "text/plain": "한 plain 보임 A B 끝" });
  const R = t.host.__CONSORSOFFICE_DOC_RTF__;
  const html = R.rtfToHtml(RTF);
  assert.match(html, /<p style="text-align:center">/);
  assert.match(html, /font-weight:bold/);
  assert.match(html, /font-size:16pt/);
  assert.match(html, /color:#FF0000/);
  assert.match(html, /background-color:#FFFF00/);
  assert.match(html, /font-family:&quot;Malgun Gothic&quot;/);
  assert.match(html, /<table>/);
  assert.match(html, /한/);
  assert.ok(!/ConsorsOffice|Normal|HYPERLINK|evil\.example|89504e47/.test(html), "skipped destinations do not reach the HTML");
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/, "text is escaped");
});

test("선택하여 붙여넣기 lists RTF and pastes its formatting through the model", async () => {
  const t = await openPasteEditor({ paragraphs: [""], clipboard: systemClipboard({ "text/rtf": RTF, "text/plain": "한 plain 보임 A B 끝" }) });
  t.caretAt(t.blocks()[0], 0);
  t.userClick(studioItem(t.document, "paste-special"));
  await flushAsyncTurns(24);
  assert.equal(t.document.getElementById("doc-paste-special-dialog").open, true);
  assert.deepEqual(options(t), ["서식 있는 텍스트(RTF)", "서식 없는 텍스트", "그림"]);
  t.userClick(t.document.getElementById("btn-doc-ps-ok"));
  await flushAsyncTurns(24);
  assert.equal(t.document.getElementById("doc-paste-special-dialog").open, false);
  assert.equal(t.steps(), 1, "one undo step");
  assert.equal(t.editor.querySelector("script"), null);
  assert.equal(t.editor.textContent.includes("ConsorsOffice"), false);
  const html = t.blocks().map(shape).join("");
  assert.match(html, /al:center/);
  assert.match(html, /span\(b,i,u,s32,cFF0000\)/);
  assert.match(html, /table/);
  const els = allElements(t.editor);
  assert.ok(els.some((el) => el.dataset?.eoStrike === "true"), "strike");
  assert.ok(els.some((el) => el.dataset?.eoHighlight === "FFFF00"), "highlight");
  assert.ok(els.some((el) => el.dataset?.eoFont === "Malgun Gothic"), "font");
  for (const el of els) {
    assert.ok(!el.hasAttribute?.("onerror") && !el.hasAttribute?.("onclick"), "no event attribute");
  }
});

test("HTML and RTF on the clipboard are both listed, HTML first", async () => {
  const t = await openWith({ "text/html": "<p>HTML</p>", "text/rtf": RTF, "text/plain": "글" });
  await t.run("paste-special");
  assert.deepEqual(options(t), ["HTML 형식", "서식 있는 텍스트(RTF)", "서식 없는 텍스트", "그림"]);
});

test("RTF without text in it is not listed, and RTF over the limits falls back to the plain text", async () => {
  const empty = await openWith({ "text/rtf": String.raw`{\rtf1\ansi{\pict\pngblip 89504e47}}`, "text/plain": "글" });
  await empty.run("paste-special");
  assert.deepEqual(options(empty), ["서식 없는 텍스트", "그림"]);
  const R = empty.host.__CONSORSOFFICE_DOC_RTF__;
  assert.equal(R.rtfToHtml("{\\rtf1 " + "x".repeat(R.LIMITS.MAX_RTF_CHARS)), "");
  assert.equal(R.rtfToHtml("{\\rtf1 hello}", { maxHtmlChars: 4 }), "");
  const huge = await openWith({ "text/rtf": "{\\rtf1 " + "a".repeat(R.LIMITS.MAX_RTF_CHARS), "text/plain": "글" });
  await huge.run("paste-special");
  assert.deepEqual(options(huge), ["서식 없는 텍스트", "그림"]);
  huge.document.getElementById("doc-ps-format").value = "text";
  huge.userClick(huge.document.getElementById("btn-doc-ps-ok"));
  await flushAsyncTurns(24);
  assert.equal(huge.editor.textContent, "앞글뒤");
});

test("RTF-only clipboard with a picture destination and no text says there is nothing to paste", async () => {
  const t = await openWith({ "text/rtf": String.raw`{\rtf1\ansi{\pict\pngblip 89504e47}}` });
  await t.run("paste-special");
  assert.equal(t.document.getElementById("doc-paste-special-dialog").open, false);
  assert.equal(t.feedback(), "붙일 클립보드 내용이 없습니다");
});

test("RTF-only clipboard without text/plain is listed and pasted with its formatting", async () => {
  const t = await openPasteEditor({ paragraphs: [""], clipboard: systemClipboard({ "text/rtf": RTF }) });
  t.caretAt(t.blocks()[0], 0);
  t.userClick(studioItem(t.document, "paste-special"));
  await flushAsyncTurns(24);
  assert.equal(t.document.getElementById("doc-paste-special-dialog").open, true);
  assert.ok(options(t).includes("서식 있는 텍스트(RTF)"), options(t).join(", "));
  t.document.getElementById("doc-ps-format").value = "rtf";
  t.userClick(t.document.getElementById("btn-doc-ps-ok"));
  await flushAsyncTurns(24);
  assert.equal(t.document.getElementById("doc-paste-special-dialog").open, false);
  assert.equal(t.steps(), 1);
  assert.match(t.blocks().map(shape).join(""), /al:center/);
  assert.match(t.blocks().map(shape).join(""), /span\(b,i,u,s32,cFF0000\)/);
  assert.equal(t.editor.querySelector("script"), null);
});

test("RTF keeps superscript, subscript, right alignment, underline off and refuses deep groups", async () => {
  const t = await openWith({ "text/plain": "x" });
  const R = t.host.__CONSORSOFFICE_DOC_RTF__;
  const html = R.rtfToHtml(String.raw`{\rtf1\ansi\ansicpg949{\fonttbl{\f0\fnil Arial;}}{\colortbl;\red0\green0\blue255;}\pard\qr A{\super 2}B{\sub 3}C\ul\strike D\ulnone E\cf1 F\highlight1 G\par}`);
  assert.match(html, /<p style="text-align:right">/);
  assert.match(html, /vertical-align:super/);
  assert.match(html, /vertical-align:sub/);
  assert.match(html, /text-decoration:underline line-through/);
  assert.match(html, /color:#0000FF/);
  assert.match(html, /background-color:#0000FF/);
  assert.match(html, />D<\/span>|D/, "D stays text after ulnone");
  assert.equal(R.rtfToHtml("{\\rtf1 " + "{".repeat(R.LIMITS.MAX_DEPTH + 2) + "x"), "", "groups past the depth limit give nothing");
});
