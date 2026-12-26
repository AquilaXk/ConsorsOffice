import assert from "node:assert/strict";
import test from "node:test";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { createRunHarness, rangeOf, p } from "./test-support/doc-run-harness.mjs";

// PD-1073: the seven 서식(O) sub-dialogs of the style edit dialog (tabs, border, language, frame, numbering,
// shortcut key, text effects) edit the style definition, persist in eoWordMeta and apply to named paragraphs.

const byId = (h, id) => h.document.getElementById(id);
const fire = (el, type = "change") => el.dispatchEvent(new Event(type, { bubbles: true }));
const run = async (h, cmd) => {
  h.userClick(studioItem(h.document, cmd));
  await flushAsyncTurns(10);
};
const openSub = async (h, action) => {
  byId(h, "btn-doc-st-format").click();
  const item = byId(h, "doc-st-format-menu").querySelector(`[data-st-format-action="${action}"]`);
  assert.ok(item, `menu item ${action}`);
  h.userClick(item);
  await flushAsyncTurns(8);
};

test("PD-1073 서식(O) sub-dialogs edit the style, persist in eoWordMeta and apply to paragraphs", async () => {
  const h = await createRunHarness([p("가나다라")]);
  const text = h.blocks[0].firstChild;
  h.selection.addRange(rangeOf(text, 0, text, 2));
  h.document.dispatchEvent(new Event("selectionchange"));
  await flushAsyncTurns(8);
  await run(h, "format-styles");
  h.userClick(byId(h, "btn-doc-styles-new"));
  await flushAsyncTurns(6);
  const edit = byId(h, "doc-style-edit-dialog");
  assert.equal(edit.open, true);

  const labels = Array.from(edit.querySelectorAll("[data-st-format-action]"), (b) => b.textContent.trim());
  assert.deepEqual(labels, [
    "글꼴(F)…", "단락(P)…", "탭(T)…", "테두리(B)…", "언어(L)…",
    "프레임(R)…", "번호 매기기(N)…", "바로 가기 키(K)…", "텍스트 효과(E)…",
  ]);

  // 탭
  await openSub(h, "tabs");
  assert.equal(byId(h, "doc-tabs-dialog").open, true);
  byId(h, "doc-tab-pos").value = "30";
  fire(byId(h, "doc-tab-pos"), "input");
  byId(h, "doc-tab-align-select").value = "right";
  fire(byId(h, "doc-tab-align-select"));
  byId(h, "doc-tab-leader-select").value = "dot";
  fire(byId(h, "doc-tab-leader-select"));
  byId(h, "btn-doc-tab-set").click();
  h.userClick(byId(h, "btn-doc-tab-ok"));
  await flushAsyncTurns(6);
  assert.equal(byId(h, "doc-tabs-dialog").open, false);
  assert.match(byId(h, "doc-st-summary").textContent, /탭: 1개/);

  // 테두리
  await openSub(h, "border");
  assert.equal(byId(h, "doc-para-border-dialog").open, true);
  assert.equal(byId(h, "doc-para-border-dialog").querySelector('[data-pb-tab="page"]').hidden, true);
  h.userClick(byId(h, "doc-para-border-dialog").querySelector('[data-pb-preset="box"]'));
  h.userClick(byId(h, "btn-doc-pb-ok"));
  await flushAsyncTurns(6);
  assert.equal(byId(h, "doc-para-border-dialog").open, false);
  assert.match(byId(h, "doc-st-summary").textContent, /테두리: 4면/);

  // 언어
  await openSub(h, "language");
  assert.equal(byId(h, "doc-st-language-dialog").open, true);
  byId(h, "doc-st-lang-select").value = "en-US";
  fire(byId(h, "doc-st-lang-select"));
  h.userClick(byId(h, "btn-doc-st-lang-ok"));
  await flushAsyncTurns(6);
  assert.equal(byId(h, "doc-st-language-dialog").open, false);
  assert.match(byId(h, "doc-st-summary").textContent, /언어: 영어\(미국\)/);

  // 프레임
  await openSub(h, "frame");
  assert.equal(byId(h, "doc-st-frame-dialog").open, true);
  byId(h, "doc-st-frame-wrap").value = "none";
  fire(byId(h, "doc-st-frame-wrap"));
  byId(h, "doc-st-frame-top").value = "10";
  fire(byId(h, "doc-st-frame-top"), "input");
  byId(h, "doc-st-frame-width").value = "50";
  fire(byId(h, "doc-st-frame-width"), "input");
  h.userClick(byId(h, "btn-doc-st-frame-ok"));
  await flushAsyncTurns(6);
  assert.equal(byId(h, "doc-st-frame-dialog").open, false);
  assert.match(byId(h, "doc-st-summary").textContent, /프레임: none/);

  // 번호 매기기
  await openSub(h, "numbering");
  assert.equal(byId(h, "doc-st-numbering-dialog").open, true);
  byId(h, "doc-st-num-format").value = "%1)";
  fire(byId(h, "doc-st-num-format"), "input");
  byId(h, "doc-st-num-start").value = "3";
  fire(byId(h, "doc-st-num-start"), "input");
  byId(h, "doc-st-num-indent").value = "10";
  fire(byId(h, "doc-st-num-indent"), "input");
  h.userClick(byId(h, "btn-doc-st-num-ok"));
  await flushAsyncTurns(6);
  assert.equal(byId(h, "doc-st-numbering-dialog").open, false);
  assert.match(byId(h, "doc-st-summary").textContent, /번호 매기기: %1\)/);

  // 바로 가기 키
  await openSub(h, "shortcut");
  assert.equal(byId(h, "doc-st-shortcut-dialog").open, true);
  byId(h, "doc-st-sc-new").value = "Ctrl+Alt+1";
  fire(byId(h, "doc-st-sc-new"), "input");
  h.userClick(byId(h, "btn-doc-st-sc-ok"));
  await flushAsyncTurns(6);
  assert.equal(byId(h, "doc-st-shortcut-dialog").open, false);
  assert.match(byId(h, "doc-st-summary").textContent, /바로 가기 키: Ctrl\+Alt\+1/);

  // 텍스트 효과
  await openSub(h, "textfx");
  assert.equal(byId(h, "doc-textfx-dialog").open, true);
  const fillOn = byId(h, "doc-textfx-fill-on");
  fillOn.checked = true;
  fire(fillOn);
  byId(h, "doc-textfx-fill").value = "#ff0000";
  fire(byId(h, "doc-textfx-fill"), "input");
  h.userClick(byId(h, "btn-doc-textfx-ok"));
  await flushAsyncTurns(6);
  assert.equal(byId(h, "doc-textfx-dialog").open, false);
  assert.match(byId(h, "doc-st-summary").textContent, /텍스트 효과/);

  byId(h, "doc-st-name").value = "서식 번들";
  fire(byId(h, "doc-st-name"), "input");
  h.userClick(byId(h, "btn-doc-st-ok"));
  await flushAsyncTurns(8);
  assert.equal(edit.open, false);

  const saved = h.host.__CONSORSOFFICE_DOC_STYLES__.stylesOf(h.editor).find((s) => s.name === "서식 번들");
  assert.ok(saved);
  assert.deepEqual(saved.tabs, [{ pos: Math.round(30 * 1440 / 25.4), align: "right", leader: "dot" }]);
  assert.equal(Object.keys(saved.border).length, 4);
  assert.equal(saved.frame.wrap, "none");
  assert.equal(saved.frame.top, Math.round(10 * 1440 / 25.4));
  assert.equal(saved.frame.width, Math.round(50 * 1440 / 25.4));
  assert.deepEqual(saved.numbering, { kind: "ordered", numStyle: "decimal", format: "%1)", start: 3, indentTwips: Math.round(10 * 1440 / 25.4) });
  assert.equal(saved.language, "en-US");
  assert.equal(saved.shortcut, "Ctrl+Alt+1");
  assert.equal(saved.textFill, "FF0000");

  h.userClick(byId(h, "btn-doc-styles-apply"));
  await flushAsyncTurns(8);
  const para = h.blocks[0];
  assert.equal(para.dataset.eoStyle, "서식 번들");
  assert.ok(para.dataset.eoTabs.includes(":right:dot"));
  assert.ok(para.dataset.eoBorder.includes("top="));
  const runSpan = para.querySelector("span.eo-run");
  assert.equal(runSpan?.dataset.eoTfill, "FF0000");
  const payload = h.host.__CONSORSOFFICE_SAVE_DOC_META__.collectDocAnnotations(h.editor);
  assert.equal(payload.styles[0].language, "en-US");
  assert.equal(payload.styles[0].shortcut, "Ctrl+Alt+1");
});

test("PD-1073 saved style reopens with its sub-dialog values and cleans hostile values", async () => {
  const h = await createRunHarness([p("가나다")]);
  const text = h.blocks[0].firstChild;
  h.selection.addRange(rangeOf(text, 0, text, 1));
  h.document.dispatchEvent(new Event("selectionchange"));
  await flushAsyncTurns(8);
  const clean = h.host.__CONSORSOFFICE_DOC_WORD_BLOCKS__.cleanStyles([
    {
      name: "저장 스타일", tabs: [{ pos: 2000, align: "left", leader: "none" }],
      border: { top: { style: "single", eighths: 8, color: "000000", space: 1 } }, shade: "FFFF00",
      frame: { wrap: "around", top: 0, bottom: 0, left: 0, right: 0, hAnchor: "text", vAnchor: "text", hAlign: "left", vAlign: "top" },
      numbering: { kind: "ordered", numStyle: "decimal", format: "%1.", start: 1, indentTwips: 0 },
      language: "ko-KR", shortcut: "Ctrl+1", textFx: 0,
    },
    { name: "나쁜 스타일", tabs: [{ pos: 999999, align: "left", leader: "none" }], frame: { wrap: "bad", top: 0, bottom: 0, left: 0, right: 0, hAnchor: "text", vAnchor: "text", hAlign: "left", vAlign: "top" }, numbering: { kind: "ordered", numStyle: "bad", format: "%1." }, language: "xx-XX", shortcut: "a\nb", textFill: "zzzzzz" },
  ]);
  assert.equal(clean.length, 2);
  assert.equal(clean[0].tabs.length, 1);
  assert.equal(clean[0].language, "ko-KR");
  assert.equal(clean[1].tabs, undefined);
  assert.equal(clean[1].frame, undefined);
  assert.equal(clean[1].numbering, undefined);
  assert.equal(clean[1].language, undefined);
  assert.equal(clean[1].shortcut, undefined);
  assert.equal(clean[1].textFill, undefined);

  const settings = h.host.__CONSORSOFFICE_SAVE_DOC_META__.readWordMeta(h.editor.dataset.eoWordMeta);
  settings.styles = [clean[0]];
  h.editor.dataset.eoWordMeta = h.host.__CONSORSOFFICE_SAVE_DOC_META__.packWordMeta(settings);
  h.blocks[0].dataset.eoStyle = "저장 스타일";
  await run(h, "format-styles");
  h.userClick(byId(h, "btn-doc-styles-edit"));
  await flushAsyncTurns(6);
  assert.equal(byId(h, "doc-style-edit-dialog").open, true);
  const summary = byId(h, "doc-st-summary").textContent;
  assert.match(summary, /탭: 1개/);
  assert.match(summary, /테두리: 1면/);
  assert.match(summary, /음영: FFFF00/);
  assert.match(summary, /프레임: around/);
  assert.match(summary, /번호 매기기: %1\./);
  assert.match(summary, /언어: 한국어/);
  assert.match(summary, /바로 가기 키: Ctrl\+1/);

  await openSub(h, "language");
  assert.equal(byId(h, "doc-st-lang-select").value, "ko-KR");
  h.userClick(byId(h, "doc-st-language-dialog").querySelector("[data-dialog-close]"));
  await flushAsyncTurns(4);
  await openSub(h, "frame");
  assert.equal(byId(h, "doc-st-frame-wrap").value, "around");
  h.userClick(byId(h, "doc-st-frame-dialog").querySelector("[data-dialog-close]"));
  await flushAsyncTurns(4);
  await openSub(h, "numbering");
  assert.equal(byId(h, "doc-st-num-format").value, "%1.");
  h.userClick(byId(h, "doc-st-numbering-dialog").querySelector("[data-dialog-close]"));
  await flushAsyncTurns(4);
  await openSub(h, "shortcut");
  assert.equal(byId(h, "doc-st-sc-current").value, "Ctrl+1");
  assert.equal(byId(h, "doc-st-sc-new").value, "Ctrl+1");
});
