import assert from "node:assert/strict";
import test from "node:test";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { acceptProposal, reviewButton } from "./test-support/copilot-accept.mjs";
import { open, answer } from "./test-support/copilot-open.mjs";

// PD-304: the pointer and typing also play for a slide (a new slide, an object put down or moved, the layout, the notes)
// and for a range of paragraphs replaced at once. The change is shown first and written once at the end, as before.

const layerOf = (document) => document.getElementById("eo-copilot-cursor-layer");
const cards = (document) => Array.from(document.querySelectorAll("#slide-canvas-layer .slide-el"));
const visibleCards = (document) => cards(document).filter((card) => !card.classList.contains("eo-copilot-ghost"));
const thumbs = (document) => document.querySelectorAll("#slide-thumb-list .slide-thumb");
const zoneText = (document, id) => document.getElementById(id).textContent.trim();

function withReviewSteps(h) {
  // A change that edits what is there waits for 바꾸기; new content only is typed into the document as a draft as soon as the answer is in (PD-386).
  h.begin = async () => {
    const accept = reviewButton(h.document, "accept");
    if (accept) h.userClick(accept);
    await flushAsyncTurns(6);
  };
  // Plays the change to its end (the harness's timers are virtual) and keeps a draft so its 실행 취소 chip is there.
  h.runAccepted = async (ms = 9000) => {
    await h.begin();
    await h.play(ms);
    const keep = reviewButton(h.document, "keep");
    if (keep) h.userClick(keep);
    await flushAsyncTurns(4);
  };
  // One 실행 취소 of the answer at `index` (a draft is kept first, which is what puts the chip there).
  h.undo = async (index) => {
    const keep = reviewButton(h.document, "keep");
    if (keep) h.userClick(keep);
    await flushAsyncTurns(2);
    h.userClick(h.assistants()[index].querySelector(".eo-copilot-undo-btn"));
    await flushAsyncTurns(12);
  };
  return h;
}

async function slides(run, motion = true) {
  const h = withReviewSteps(await open({ module: "SLIDE", motion, run }));
  h.select = async (index) => {
    thumbs(h.document)[index].click();
    await flushAsyncTurns(4);
  };
  return h;
}

// Plays frame by frame until `ready()` holds. The typing's step lengths are random, so a fixed time can land before the
// first letter or after the last one; a stop is pressed at a moment that is checked, not at a guessed one.
async function playUntil(h, ready, limitMs = 9000) {
  for (let t = 0; t < limitMs && !ready(); t += 16) await h.play(16);
  assert.ok(ready(), "the moment to stop never came");
}

const textbox = (text, extra = {}) => ({ kind: "textbox", x: 100, y: 140, w: 320, h: 80, text, ...extra });
const addElement = (element, extra = {}) => ({ op: "slide.add_element", element, ...extra });

// ---- 새 슬라이드

test("a new slide: the pointer presses 새 슬라이드, a blank slide opens, the title is typed, and one undo removes it", async () => {
  const h = await slides(() => answer([{ op: "slide.add", title: "새로 만든 슬라이드 제목", bullets: ["첫째 줄", "둘째 줄"], layout: "twoColumn" }]));
  await h.send("슬라이드를 추가해 주세요");
  assert.ok(layerOf(h.document) || thumbs(h.document).length >= 1, "new content is typed in as a draft without a preview (PD-386)");
  assert.equal(reviewButton(h.document, "accept"), undefined, "there is no 바꾸기 for new content");
  await h.begin();
  assert.ok(layerOf(h.document), "the pointer shows");
  let opened = false;
  const titles = new Set();
  for (let i = 0; i < 120; i += 1) {
    await h.play(32);
    if (thumbs(h.document).length === 2) {
      opened = true;
      assert.equal(h.document.getElementById("slide-stage-box").dataset.layout, "twoColumn", "the new slide shows its layout");
    }
    titles.add(zoneText(h.document, "slide-title-zone"));
  }
  assert.ok(opened, "a temporary thumbnail stands for the new slide");
  assert.ok([...titles].some((t) => t.length > 0 && t.length < "새로 만든 슬라이드 제목".length), "the title grows letter by letter: " + [...titles].join("|"));
  await h.play(6000);
  assert.equal(layerOf(h.document), null);
  assert.equal(thumbs(h.document).length, 2, "the real slide replaced the temporary thumbnail");
  assert.equal(zoneText(h.document, "slide-title-zone"), "새로 만든 슬라이드 제목");
  assert.equal(zoneText(h.document, "slide-lower-zone"), "첫째 줄\n둘째 줄");
  await h.undo(0);
  assert.equal(thumbs(h.document).length, 1, "one undo takes the slide back");
});

test("stopping while a new slide's title is typed leaves a slide with what was typed", async () => {
  const h = await slides(() => answer([{ op: "slide.add", title: "멈추기 전까지만 쓰는 긴 슬라이드 제목입니다", bullets: ["본문은 쓰지 못합니다"] }]));
  await h.send("슬라이드를 추가해 주세요");
  await h.begin();
  await playUntil(h, () => zoneText(h.document, "slide-title-zone").length >= 3);
  const typed = zoneText(h.document, "slide-title-zone");
  assert.ok(typed.length > 0 && typed.length < 20, "typing is under way: " + typed);
  h.userClick(h.document.getElementById("btn-copilot-send"));
  await flushAsyncTurns(14);
  assert.equal(layerOf(h.document), null);
  assert.equal(thumbs(h.document).length, 2);
  const kept = zoneText(h.document, "slide-title-zone");
  assert.ok(kept.length > 0 && "멈추기 전까지만 쓰는 긴 슬라이드 제목입니다".startsWith(kept), "the typed part stays: " + kept);
  assert.equal(zoneText(h.document, "slide-lower-zone"), "", "the body was never typed");
  await h.undo(0);
  assert.equal(thumbs(h.document).length, 1);
});

// ---- 개체

test("a text box is drawn open with the pointer, selected, typed into, and ends as the one real object", async () => {
  const h = await slides(() => answer([addElement(textbox("글상자에 쓰는 내용입니다"))]));
  await h.send("글상자를 넣어 주세요");
  assert.equal(reviewButton(h.document, "accept"), undefined, "there is no 바꾸기 for new content");
  await h.begin();
  const seen = new Set();
  let selected = false;
  for (let i = 0; i < 160; i += 1) {
    await h.play(32);
    const card = cards(h.document)[0];
    if (card) seen.add(card.querySelector(".slide-el-textbox").textContent);
    if (layerOf(h.document)?.querySelectorAll(".eo-copilot-selection").length > 0) selected = true;
  }
  assert.ok(selected, "the object is outlined as the pointer draws and selects it");
  assert.ok([...seen].some((t) => t.length > 0 && t.length < "글상자에 쓰는 내용입니다".length), "the text grows letter by letter: " + [...seen].join("|"));
  await h.play(6000);
  assert.equal(layerOf(h.document), null);
  assert.equal(cards(h.document).length, 1, "the temporary object is gone and the real one stands");
  assert.equal(cards(h.document)[0].querySelector(".slide-el-textbox").textContent, "글상자에 쓰는 내용입니다");
  await h.undo(0);
  assert.equal(cards(h.document).length, 0, "one undo removes it");
});

test("a chart is drawn as a frame and appears whole", async () => {
  const h = await slides(() => answer([addElement({ kind: "chart", chartType: "column", x: 460, y: 240, w: 360, h: 190, title: "실적 요약" })]));
  await h.send("차트를 넣어 주세요");
  await h.begin();
  let temp = 0;
  for (let i = 0; i < 80; i += 1) {
    await h.play(32);
    temp = Math.max(temp, cards(h.document).filter((c) => c.dataset.kind === "chart").length);
  }
  assert.equal(temp, 1, "the chart shows while the pointer is still on it");
  await h.play(4000);
  assert.equal(cards(h.document).filter((c) => c.dataset.kind === "chart").length, 1);
  assert.equal(layerOf(h.document), null);
});

test("accepting a previewed object move replays the pointer and one undo puts it back", async () => {
  let call = 0;
  const h = await slides(() => {
    call += 1;
    if (call === 1) return answer([addElement(textbox("옮길 글상자", { x: 40, y: 60 }))]);
    return answer([{ op: "slide.update", elements: [{ id: "el-1", ...textbox("옮길 글상자", { x: 300, y: 200 }) }] }]);
  });
  await h.send("글상자를 넣어 주세요");
  await h.runAccepted();
  assert.equal(cards(h.document).length, 1);
  const left = () => cards(h.document)[0].style.left;
  const original = left();
  await h.send("오른쪽 아래로 옮겨 주세요");
  await h.begin();
  assert.ok(layerOf(h.document), "accepting a previewed slide.update replays with the copilot pointer");
  assert.ok(h.document.querySelector(".eo-copilot-slide-stage-diff"), "the preview stays on screen while the move replays");
  await h.play(4000);
  assert.equal(layerOf(h.document), null, "the pointer layer is removed when the replay ends");
  assert.equal(h.document.querySelector(".eo-copilot-slide-stage-diff"), null, "the preview clears after the replay commits");
  assert.equal(cards(h.document).length, 1);
  assert.notEqual(left(), original);
  assert.equal(cards(h.document)[0].classList.contains("eo-copilot-ghost"), false);
  await h.undo(1);
  assert.equal(left(), original, "one undo puts it back");
});

test("accepting a previewed object removal replays the pointer and deletes it in one undo step", async () => {
  let call = 0;
  const h = await slides(() => {
    call += 1;
    if (call === 1) return answer([addElement(textbox("지울 글상자"))]);
    return answer([{ op: "slide.update", elements: [] }]);
  });
  await h.send("글상자를 넣어 주세요");
  await h.runAccepted();
  assert.equal(cards(h.document).length, 1);
  await h.send("글상자를 지워 주세요");
  await h.begin();
  assert.ok(layerOf(h.document), "accepting a previewed removal replays with the copilot pointer");
  await h.play(4000);
  assert.equal(layerOf(h.document), null);
  assert.equal(cards(h.document).length, 0);
  await h.undo(1);
  assert.equal(cards(h.document).length, 1, "one undo restores the removed object");
});

test("stopping in the middle of a text box's text keeps the box with the typed part", async () => {
  const text = "중간에 멈추면 쓴 만큼만 남는 글상자의 긴 내용입니다";
  const h = await slides(() => answer([addElement(textbox(text))]));
  await h.send("글상자를 넣어 주세요");
  await h.begin();
  const typed = () => cards(h.document)[0]?.querySelector(".slide-el-textbox").textContent ?? "";
  await playUntil(h, () => typed().length >= 3);
  const typing = typed();
  assert.ok(typing && typing.length > 0 && typing.length < text.length, "typing is under way: " + typing);
  h.userClick(h.document.getElementById("btn-copilot-send"));
  await flushAsyncTurns(14);
  assert.equal(cards(h.document).length, 1);
  const kept = cards(h.document)[0].querySelector(".slide-el-textbox").textContent;
  assert.ok(kept.length > 0 && text.startsWith(kept) && kept.length < text.length, "the typed part stays: " + kept);
  await h.undo(0);
  assert.equal(cards(h.document).length, 0);
});

test("stopping before the pointer has drawn the object leaves the slide as it was", async () => {
  const h = await slides(() => answer([addElement(textbox("그리기 전에 멈춥니다"))]));
  await h.send("글상자를 넣어 주세요");
  await h.begin();
  await h.play(100);
  h.userClick(h.document.getElementById("btn-copilot-send"));
  await flushAsyncTurns(14);
  assert.equal(cards(h.document).length, 0);
  assert.equal(layerOf(h.document), null);
  assert.equal(h.assistants()[0].querySelector(".eo-copilot-undo-btn"), null, "nothing was written, so there is nothing to undo");
});

// ---- 서식과 노트

test("the layout is picked with the pointer, shown on the stage, and written at the end", async () => {
  const h = await slides(() => answer([{ op: "slide.update", layout: "twoColumn" }]));
  const stage = h.document.getElementById("slide-stage-box");
  const select = h.document.getElementById("slide-layout-select");
  const before = stage.dataset.layout;
  await h.send("두 개의 내용으로 바꿔 주세요");
  await h.begin();
  let shown = false;
  for (let i = 0; i < 60; i += 1) {
    await h.play(32);
    if (stage.dataset.layout === "twoColumn" && select.value === "twoColumn") shown = true;
  }
  assert.ok(shown, "the stage and the picker show the layout while the pointer is on it");
  await h.play(4000);
  assert.equal(layerOf(h.document), null);
  assert.equal(stage.dataset.layout, "twoColumn");
  await h.undo(0);
  assert.equal(stage.dataset.layout, before);
});

test("accepting previewed speaker notes replays the pointer and commits in one undo step", async () => {
  const h = await slides(() => answer([{ op: "slide.update", notes: "발표할 때 강조할 요점입니다" }]));
  const notes = h.document.getElementById("slide-presenter-notes");
  await h.send("노트를 써 주세요");
  await h.begin();
  assert.ok(layerOf(h.document), "accepting previewed notes replays with the copilot pointer");
  assert.ok(h.document.querySelector(".eo-copilot-slide-stage-diff"), "the preview stays while the notes replay");
  await h.play(4000);
  assert.equal(notes.value, "발표할 때 강조할 요점입니다");
  assert.equal(layerOf(h.document), null);
  assert.equal(h.document.querySelector(".eo-copilot-slide-stage-diff"), null);
  await h.undo(0);
  assert.equal(notes.value, "");
});

test("with reduced motion a slide change is applied at once and no pointer is drawn", async () => {
  const h = await slides(() => answer([{ op: "slide.add", title: "바로 적용", bullets: ["본문"] }, addElement(textbox("바로 놓임"), { slideIndex: 1 })]), false);
  await h.send("슬라이드를 추가해 주세요");
  await acceptProposal(h.document, h.userClick);
  assert.equal(layerOf(h.document), null);
  assert.equal(thumbs(h.document).length, 2);
  assert.equal(cards(h.document).length, 1);
});

test("an object on a slide the same reply added is drawn on that slide's blank stage", async () => {
  const h = await slides(() => answer([{ op: "slide.add", title: "표지" }, addElement(textbox("새 슬라이드의 글상자"), { slideIndex: 1 })]));
  await h.send("슬라이드와 글상자를 만들어 주세요");
  await h.runAccepted();
  assert.equal(layerOf(h.document), null);
  assert.equal(thumbs(h.document).length, 2);
  assert.equal(zoneText(h.document, "slide-title-zone"), "표지");
  assert.equal(cards(h.document).length, 1);
  assert.equal(cards(h.document)[0].querySelector(".slide-el-textbox").textContent, "새 슬라이드의 글상자");
});

// ---- 미리보기

test("the preview names a layout change, a new object list and the kind of a new object before anything is written", async () => {
  const h = await slides(() => answer([{ op: "slide.update", layout: "twoColumn", transition: "push", elements: [textbox("개체")] }, addElement({ kind: "chart" })]));
  await h.send("바꿔 주세요");
  const labels = Array.from(h.document.querySelectorAll("#copilot-thread .eo-copilot-change-label")).map((b) => b.textContent);
  assert.deepEqual(labels, ["슬라이드 1 레이아웃", "슬라이드 1 전환", "슬라이드 1 개체", "개체 추가 (차트)"]);
  assert.equal(cards(h.document).length, 0);
  assert.ok(reviewButton(h.document, "accept") && reviewButton(h.document, "reject"));
});

test("an object moved by hand after the preview makes the change stale", async () => {
  const h = await slides(() => answer([{ op: "slide.update", layout: "blank" }]));
  await h.send("빈 화면으로 바꿔 주세요");
  const select = h.document.getElementById("slide-layout-select");
  select.value = "twoColumn";
  select.dispatchEvent({ type: "change", target: select });
  await flushAsyncTurns(4);
  h.document.getElementById("status-command-feedback").textContent = "";
  await acceptProposal(h.document, h.userClick);
  assert.equal(h.document.getElementById("status-command-feedback").textContent, "문서가 바뀌어 적용할 수 없습니다");
  assert.equal(h.document.getElementById("slide-stage-box").dataset.layout, "twoColumn");
});

// ---- 문서 범위 교체

const rangeOp = (extra, ...texts) => ({ op: "doc.replace_paragraphs", ...extra, blocks: texts.map((text) => ({ text })) });
const paragraphs = (editor) => Array.from(editor.querySelectorAll("p")).filter((p) => !p.classList.contains("manuscript-notice") && !p.classList.contains("eo-copilot-ghost")).map((p) => p.textContent);

async function range(op, motion = true) {
  const h = withReviewSteps(await open({ motion, run: () => answer([op]) }));
  h.editor.innerHTML = "<p>첫째 문단</p><p>둘째 문단입니다</p><p>셋째 문단</p><p>넷째 문단</p>";
  await h.send("바꿔 주세요");
  return h;
}

test("accepting a previewed range replacement replays the pointer while keeping the preview, then commits", async () => {
  const h = await range(rangeOp({ startIndex: 1, endIndex: 2 }, "새로 쓴 둘째 문단", "새로 쓴 셋째 문단"));
  assert.ok(h.document.querySelector(".eo-copilot-diff-block"), "diff overlay is visible before 바꾸기");
  await h.begin();
  assert.ok(layerOf(h.document), "accepting a previewed range shows the copilot pointer");
  assert.ok(h.document.querySelector(".eo-copilot-diff-block"), "diff overlay stays while the replay runs");
  await h.play(6000);
  assert.equal(layerOf(h.document), null, "the pointer layer is removed when the replay ends");
  assert.equal(h.document.querySelector(".eo-copilot-diff-block"), null, "diff overlay clears after the replay commits");
  assert.deepEqual(paragraphs(h.editor), ["첫째 문단", "새로 쓴 둘째 문단", "새로 쓴 셋째 문단", "넷째 문단"]);
  assert.equal(h.editor.querySelectorAll(".eo-copilot-ghost").length, 0);
  await h.undo(0);
  assert.deepEqual(paragraphs(h.editor), ["첫째 문단", "둘째 문단입니다", "셋째 문단", "넷째 문단"], "one undo puts the range back");
});

test("rejecting a previewed range replacement leaves the document untouched with no undo step", async () => {
  const h = await range(rangeOp({ startIndex: 0, endIndex: 1 }, "버려질 교체 문단"));
  const reject = reviewButton(h.document, "reject");
  h.userClick(reject);
  await flushAsyncTurns(6);
  assert.deepEqual(paragraphs(h.editor), ["첫째 문단", "둘째 문단입니다", "셋째 문단", "넷째 문단"]);
  assert.equal(h.document.querySelector(".eo-copilot-diff-block"), null);
  assert.equal(h.assistants()[0].querySelector(".eo-copilot-undo-btn"), null);
});

test("a replacement that names no range covers the whole document", async () => {
  const h = await range(rangeOp({}, "문서 전체를 바꾼 글"));
  await h.begin();
  await h.play(6000);
  assert.deepEqual(paragraphs(h.editor), ["문서 전체를 바꾼 글"]);
});

test("with reduced motion a range replacement is applied at once", async () => {
  const h = await range(rangeOp({ startIndex: 1, endIndex: 2 }, "바로 바뀜"), false);
  await acceptProposal(h.document, h.userClick);
  assert.equal(layerOf(h.document), null);
  assert.deepEqual(paragraphs(h.editor), ["첫째 문단", "바로 바뀜", "넷째 문단"]);
});
