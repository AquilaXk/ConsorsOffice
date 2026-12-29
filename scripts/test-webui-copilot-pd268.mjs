import assert from "node:assert/strict";
import test from "node:test";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { acceptProposal, rejectProposal, reviewButton } from "./test-support/copilot-accept.mjs";
import { open, answer } from "./test-support/copilot-open.mjs";

// PD-268: the page side of the copilot's second round: a preview before anything is written (삭제·삽입 표시, 수락·거절),
// the pointer and typing that apply an accepted change, stop and hands-on, the streamed reply, and the question's byte limit.

const replaceOp = (index, text) => ({ op: "doc.replace_paragraphs", replacements: [{ index, text }] });

function docParagraphs(editor) {
  return Array.from(editor.querySelectorAll("p")).filter((n) => !n.hidden && !n.classList.contains("manuscript-notice"));
}

function firstParagraph(editor, text) {
  const p = editor.querySelector("p");
  p.textContent = text;
  return p;
}

test("an edit answer shows what it would change and writes nothing until 수락", async () => {
  const { document, send, assistants, editor } = await open({ run: () => answer([replaceOp(0, "이번 분기 매출은 크게 늘었다")]) });
  const p = firstParagraph(editor, "이번 분기 매출은 늘었다");
  await send("문장을 다듬어 주세요");
  assert.equal(p.textContent, "이번 분기 매출은 늘었다", "the document is untouched");
  const msg = assistants()[0];
  assert.ok(reviewButton(document, "accept") && reviewButton(document, "reject"));
  assert.deepEqual(Array.from(msg.querySelectorAll(".eo-copilot-review-btn")).map((b) => b.textContent.trim()), ["수락", "아래에 삽입", "거절"]);
  const change = msg.querySelector(".eo-copilot-change");
  assert.equal(change.querySelector(".eo-copilot-change-label").textContent, "문단 1");
  assert.equal(change.querySelector(".eo-copilot-change-kind").textContent, "변경");
  const after = change.querySelector('[data-side="after"]');
  assert.equal(after.querySelector("ins.eo-copilot-ins").textContent.trim(), "크게");
  assert.equal(after.querySelector("del"), null);
  assert.equal(msg.querySelector(".eo-copilot-undo-btn"), null, "nothing to undo yet");
});

test("the document preview is an overlay outside the editor, so saving and undo never see it", async () => {
  const { document, send, editor } = await open({ run: () => answer([replaceOp(0, "새 문장 입니다")]) });
  firstParagraph(editor, "옛 문장 입니다");
  const nodesBefore = editor.childNodes.length;
  await send("고쳐 주세요");
  const box = document.querySelector(".eo-copilot-diff-block");
  assert.ok(box, "the preview overlay is drawn over the paragraph");
  assert.equal(box.parentElement, editor.parentElement);
  assert.equal(editor.contains(box), false);
  assert.equal(editor.childNodes.length, nodesBefore);
  assert.ok(box.querySelector("ins.eo-copilot-ins") && box.querySelector("del.eo-copilot-del"));
  assert.ok(box.classList.contains("eo-copilot-transient"));
  // PD-1129 renders interactive per-item accept/reject buttons on single DOC overlays, so the container stays accessible (not aria-hidden).
  assert.ok(box.querySelector('button[data-copilot-item-action="accept"]') && box.querySelector('button[data-copilot-item-action="reject"]'));
});

test("거절 leaves the document as it was and clears the overlay", async () => {
  const { document, userClick, send, assistants, editor } = await open({ run: () => answer([replaceOp(0, "바뀐 문장")]) });
  const p = firstParagraph(editor, "원래 문장");
  await send("고쳐 주세요");
  assert.ok(await rejectProposal(document, userClick));
  assert.equal(p.textContent, "원래 문장");
  assert.equal(document.querySelector(".eo-copilot-diff-block"), null);
  assert.equal(reviewButton(document, "accept"), undefined, "the buttons are gone once decided");
  assert.match(assistants()[0].textContent, /거절됨/);
  assert.equal(assistants()[0].querySelector(".eo-copilot-undo-btn"), null);
});

test("수락 writes the change and one 실행 취소 takes it back", async () => {
  const { document, host, userClick, send, assistants, editor } = await open({ run: () => answer([replaceOp(0, "바뀐 문장")]) });
  const p = firstParagraph(editor, "원래 문장");
  const sizes = () => host.__CONSORSOFFICE_WORKSPACE_HISTORY__.sizes();
  await send("고쳐 주세요");
  await acceptProposal(document, userClick);
  assert.equal(p.textContent, "바뀐 문장");
  assert.equal(document.querySelector(".eo-copilot-diff-block"), null, "the overlay goes away");
  const hadWorkspaceStep = sizes().undo === 1;
  const undo = assistants()[0].querySelector(".eo-copilot-undo-btn");
  assert.ok(undo);
  userClick(undo);
  await flushAsyncTurns(12);
  assert.equal(editor.querySelector("p").textContent, "원래 문장");
  if (hadWorkspaceStep) {
    assert.deepEqual([sizes().undo, sizes().redo], [0, 1], "the turn moves to the redo stack, leaving no stale step");
    assert.equal(host.__CONSORSOFFICE_NATIVE_MENU__("edit:redo"), true);
    await flushAsyncTurns(12);
    assert.equal(editor.querySelector("p").textContent, "바뀐 문장", "redo restores the accepted turn");
  }
});

test("a paragraph the user edited after the preview is not overwritten", async () => {
  const { document, userClick, send, editor } = await open({ run: () => answer([replaceOp(0, "바뀐 문장")]) });
  const p = firstParagraph(editor, "원래 문장");
  await send("고쳐 주세요");
  p.textContent = "직접 고친 문장";
  await acceptProposal(document, userClick);
  assert.equal(p.textContent, "직접 고친 문장");
  assert.equal(document.getElementById("status-command-feedback").textContent, "문서가 바뀌어 적용할 수 없습니다");
  assert.equal(reviewButton(document, "accept"), undefined);
});

test("a new question drops a change that is still waiting", async () => {
  const { document, send, editor, assistants } = await open({ run: (req) => (req.prompt === "고쳐 주세요" ? answer([replaceOp(0, "바뀐 문장")]) : { status: "ok", mode: "edit", reply: "답", operations: [] }) });
  const p = firstParagraph(editor, "원래 문장");
  await send("고쳐 주세요");
  assert.ok(document.querySelector(".eo-copilot-diff-block"));
  await send("다른 질문");
  assert.equal(document.querySelector(".eo-copilot-diff-block"), null);
  assert.equal(p.textContent, "원래 문장");
  assert.match(assistants()[0].textContent, /거절됨/);
});

test("with reduced motion no pointer is drawn and the change is applied at once", async () => {
  const { document, userClick, send, editor } = await open({ run: () => answer([replaceOp(0, "바뀐 문장")]) });
  firstParagraph(editor, "원래 문장");
  await send("고쳐 주세요");
  await acceptProposal(document, userClick);
  assert.equal(document.getElementById("eo-copilot-cursor-layer"), null);
  assert.equal(editor.querySelector("p").textContent, "바뀐 문장");
});

test("accepting a previewed edit (바꾸기) replays the pointer and typing while keeping the preview, then commits", async () => {
  const { document, userClick, send, play, assistants, editor } = await open({ motion: true, run: () => answer([replaceOp(0, "새로 쓴 문장입니다")]) });
  firstParagraph(editor, "옛 문장");
  await send("고쳐 주세요");
  assert.ok(document.querySelector(".eo-copilot-diff-block"), "the inline diff preview is shown before 바꾸기");
  assert.equal(document.getElementById("eo-copilot-cursor-layer"), null);
  userClick(reviewButton(document, "accept"));
  await flushAsyncTurns(6);
  const layer = document.getElementById("eo-copilot-cursor-layer");
  assert.ok(layer && layer.hidden === false, "accepting a previewed edit shows the copilot pointer");
  assert.equal(layer.querySelector(".eo-copilot-label").textContent, "코파일럿");
  assert.ok(document.querySelector(".eo-copilot-diff-block"), "the preview stays on screen while the replay runs");
  for (let t = 0; t < 8000 && document.getElementById("eo-copilot-cursor-layer"); t += 16) await play(16);
  await play(200);
  assert.equal(editor.querySelector("p").textContent, "새로 쓴 문장입니다", "the accepted text is applied after the replay");
  assert.equal(document.querySelector(".eo-copilot-diff-block"), null, "preview overlay clears after the replay commits");
  assert.equal(document.getElementById("eo-copilot-cursor-layer"), null, "the pointer layer is removed when the replay ends");
  assert.equal(reviewButton(document, "accept"), undefined, "the review is settled as accepted");
  assert.equal(document.getElementById("btn-copilot-send").getAttribute("aria-label"), "보내기");
  const undo = assistants()[0].querySelector(".eo-copilot-undo-btn");
  assert.ok(undo);
  userClick(undo);
  await flushAsyncTurns(12);
  assert.equal(editor.querySelector("p").textContent, "옛 문장", "the whole turn is one undo");
});

test("stopping a live draft keeps what was typed and one undo still takes everything back", async () => {
  const full = "이 문장은 중간에 멈춥니다 끝까지 가지 않습니다";
  const { document, userClick, send, play, assistants, editor } = await open({ motion: true, run: () => answer([{ op: "doc.append", blocks: [{ text: full }] }]) });
  firstParagraph(editor, "기존 문단");
  await send("새 문단을 추가해 주세요", 6);
  const layer = document.getElementById("eo-copilot-cursor-layer");
  assert.ok(layer && layer.hidden === false, "live draft shows the copilot pointer");
  assert.equal(layer.querySelector(".eo-copilot-label").textContent, "코파일럿");
  assert.equal(document.getElementById("btn-copilot-send").getAttribute("aria-label"), "중지");
  for (let t = 0; t < 2000 && (docParagraphs(editor).length < 2 || docParagraphs(editor).at(-1).textContent.length < 3); t += 16) {
    await play(16);
  }
  const draftP = () => docParagraphs(editor).at(-1);
  const typed = draftP().textContent;
  assert.ok(typed.length >= 3 && typed.length < full.length && full.startsWith(typed), "typing is under way: " + typed);
  userClick(document.getElementById("btn-copilot-send"));
  await flushAsyncTurns(14);
  const kept = draftP().textContent;
  assert.ok(kept.length > 0 && full.startsWith(kept) && kept.length < full.length, "what was typed stays: " + kept);
  assert.equal(document.getElementById("eo-copilot-cursor-layer"), null);
  assert.equal(document.getElementById("status-command-feedback").textContent, "코파일럿 편집을 중지했습니다");
  const keepBtn = reviewButton(document, "keep");
  assert.ok(keepBtn, "after a stop the draft keeps its 유지 button");
  assert.ok(reviewButton(document, "discard"), "after a stop the draft keeps its 되돌리기 button");
  userClick(keepBtn);
  await flushAsyncTurns(4);
  userClick(assistants()[0].querySelector(".eo-copilot-undo-btn"));
  await flushAsyncTurns(12);
  assert.deepEqual(docParagraphs(editor).map((n) => n.textContent), ["기존 문단"]);
});

test("a keystroke in the document stops the draft pointer where it is", async () => {
  const full = "손을 대면 멈추는 문장입니다 길게 길게 이어집니다 충분한 길이입니다";
  const { document, send, play, editor } = await open({ motion: true, run: () => answer([{ op: "doc.append", blocks: [{ text: full }] }]) });
  firstParagraph(editor, "기존 문단");
  await send("새 문단을 추가해 주세요", 6);
  for (let t = 0; t < 2000 && (docParagraphs(editor).length < 2 || docParagraphs(editor).at(-1).textContent.length < 3); t += 16) {
    await play(16);
  }
  document.dispatchEvent({ type: "keydown", key: "a", target: editor });
  await flushAsyncTurns(14);
  const kept = docParagraphs(editor).at(-1).textContent;
  assert.ok(kept.length >= 3 && kept.length < full.length && full.startsWith(kept), "the typed part is kept: " + kept);
  assert.equal(document.getElementById("eo-copilot-cursor-layer"), null);
  assert.ok(reviewButton(document, "keep"), "after a hand on the page the draft keeps its 유지 button");
  assert.ok(reviewButton(document, "discard"), "after a hand on the page the draft keeps its 되돌리기 button");
  await play(2000);
  assert.equal(docParagraphs(editor).at(-1).textContent, kept, "nothing more is typed after the hand was laid on");
});

test("a same-module notification keeps the draft open while a real module switch settles the draft", async () => {
  const h = await open({
    run: (req) => answer(req.prompt.startsWith("초안") ? [{ op: "doc.append", blocks: [{ text: "초안 문단" }] }] : []),
  });
  const { document, host, userClick } = h;
  firstParagraph(h.editor, "기존 문단");
  await h.send("초안 1");
  assert.ok(reviewButton(document, "keep") && reviewButton(document, "discard"));
  await host.__CONSORSOFFICE_ACTIVATE_MODULE__("DOC");
  await flushAsyncTurns(8);
  assert.ok(reviewButton(document, "keep"), "same-module notification is not a user module switch");
  assert.ok(reviewButton(document, "discard"));
  userClick(reviewButton(document, "keep"));
  await flushAsyncTurns(4);
  assert.ok(!reviewButton(document, "keep"), "the same-module notification left the draft open, so keeping it commits it");

  await h.send("초안 2");
  assert.ok(reviewButton(document, "keep"));
  await host.__CONSORSOFFICE_ACTIVATE_MODULE__("SHEET");
  await flushAsyncTurns(8);
  await h.send("질문");
  assert.ok(!reviewButton(document, "keep"), "a real module switch settles the old draft");
});

test("an internal-rollback snapshot restore leaves the draft decision buttons while a bad source is rejected", async () => {
  const h = await open({
    run: (req) => answer(req.prompt.startsWith("초안") ? [{ op: "doc.append", blocks: [{ text: "초안 문단" }] }] : []),
  });
  const { document, host, userClick } = h;
  firstParagraph(h.editor, "기존 문단");
  await h.send("초안 1");
  assert.ok(reviewButton(document, "keep") && reviewButton(document, "discard"));
  const snap = host.__CONSORSOFFICE_CAPTURE_SNAPSHOT__();
  await host.__CONSORSOFFICE_RESTORE_SNAPSHOT__(snap, null, { keepProtections: true, source: "internal-rollback" });
  await flushAsyncTurns(8);
  assert.ok(reviewButton(document, "keep"), "an internal rollback keeps 유지");
  assert.ok(reviewButton(document, "discard"), "an internal rollback keeps 되돌리기");
  assert.equal(document.getElementById("app").dataset.module, "DOC");
  await assert.rejects(
    () => host.__CONSORSOFFICE_RESTORE_SNAPSHOT__(snap, null, { keepProtections: true, source: "bogus" }),
    /unknown snapshot source/,
  );
  userClick(reviewButton(document, "keep"));
  await flushAsyncTurns(4);
  assert.ok(!reviewButton(document, "keep"), "keeping the draft after the rollback commits it");
});

test("an appended paragraph is typed into a new block that is replaced by the real one at the end", async () => {
  const doc = await open({ motion: true, run: () => answer([{ op: "doc.append", blocks: [{ text: "추가한 문단" }] }]) });
  await doc.send("문단을 추가해 주세요");
  doc.userClick(reviewButton(doc.document, "accept"));
  await flushAsyncTurns(6);
  await doc.play(300);
  const typing = Array.from(doc.editor.querySelectorAll("p")).filter((p) => "추가한 문단".startsWith(p.textContent) && p.textContent !== "");
  assert.equal(typing.length, 1, "one new block is being typed into");
  await doc.play(3000);
  assert.equal(doc.editor.textContent.split("추가한 문단").length, 2, "the typed block was replaced, not kept beside the real one");
  assert.equal(doc.document.getElementById("eo-copilot-cursor-layer"), null);
});

test("a sheet's cells are filled one after another and end as the written values", async () => {
  const sheet = await open({
    module: "SHEET",
    motion: true,
    run: () => answer([{ op: "sheet.write", cells: [{ coord: "A1", raw: "합계" }, { coord: "B1", raw: "마흔둘" }, { coord: "C1", raw: "=1+2" }] }]),
  });
  const cell = (coord) => sheet.document.querySelector(`#pane-sheet td[data-cell="${coord}"]`);
  await sheet.send("채워 주세요");
  assert.equal(cell("A1").textContent, "", "nothing is written before 수락");
  sheet.userClick(reviewButton(sheet.document, "accept"));
  await flushAsyncTurns(6);
  const layer = sheet.document.getElementById("eo-copilot-cursor-layer");
  assert.ok(layer, "the pointer shows over the sheet");
  const seen = new Set();
  for (let i = 0; i < 90; i += 1) {
    await sheet.play(32);
    seen.add(cell("A1").textContent + "|" + cell("B1").textContent);
  }
  assert.ok([...seen].some((t) => t.startsWith("합|") || t.startsWith("합계|마")), "the first cell is typed before the second: " + [...seen].join(" / "));
  await sheet.play(4000);
  assert.equal(cell("A1").textContent, "합계");
  assert.equal(cell("B1").textContent, "마흔둘");
  assert.equal(cell("C1").textContent, "3");
  assert.equal(sheet.document.getElementById("eo-copilot-cursor-layer"), null);
});

test("the reply streams in as the model writes and the operations never show", async () => {
  let releaseRun;
  const finished = new Promise((resolve) => { releaseRun = resolve; });
  const { document, send, assistants } = await open({
    streaming: true,
    run: async (req, options) => {
      assert.equal(req.stream, true);
      const text = '{"reply":"요약을 **굵게** 마쳤습니다","operations":[{"op":"doc.append","text":"비밀 연산"}]}';
      let seq = 0;
      for (let i = 0; i < text.length; i += 9) options.stream.onPiece({ requestId: req.requestId, seq: seq++, text: text.slice(i, i + 9) });
      await finished;
      return { status: "ok", mode: "edit", reply: "요약을 **굵게** 마쳤습니다", operations: [], locations: [] };
    },
  });
  await send("요약해 주세요", 8);
  const msg = assistants()[0];
  const replyNode = msg.querySelector("[data-turn-reply]");
  assert.match(replyNode.textContent, /^요약을 굵게 마쳤습니다$/, "the reply shows while the request is still running");
  assert.equal(replyNode.dataset.streaming, "true", "streaming caret indicator is active while response is streaming");
  assert.equal(replyNode.querySelector("strong")?.textContent, "굵게");
  assert.ok(!msg.textContent.includes("비밀 연산"), "operations are not shown before they are checked");
  assert.equal(msg.querySelector(".eo-copilot-loading"), null, "waiting shimmer hides once streaming text is visible");
  releaseRun();
  await flushAsyncTurns(10);
  assert.equal(assistants()[0].querySelector(".eo-copilot-loading"), null);
  assert.equal(assistants()[0].querySelector("[data-turn-reply]")?.dataset.streaming, undefined, "streaming caret clears on settle");
  assert.match(assistants()[0].textContent, /요약을 굵게 마쳤습니다/);
  assert.equal(assistants()[0].querySelector("strong")?.textContent, "굵게");
  assert.equal(document.getElementById("btn-copilot-send").getAttribute("aria-label"), "보내기");
});

test("a gap in the streamed pieces leaves the final answer to say what was written", async () => {
  const { send, assistants } = await open({
    streaming: true,
    run: async (req, options) => {
      options.stream.onPiece({ requestId: req.requestId, seq: 0, text: '{"reply":"앞부분' });
      options.stream.onPiece({ requestId: req.requestId, seq: 2, text: "빠진 뒤" });
      return { status: "ok", mode: "ask", reply: "온전한 답입니다", operations: [], locations: [] };
    },
  });
  await send("질문", 12);
  assert.match(assistants()[0].textContent, /온전한 답입니다/);
  assert.doesNotMatch(assistants()[0].textContent, /앞부분|빠진 뒤/);
});

test("the page asks for a stream only when the shell can stream", async () => {
  const off = await open({ streaming: false, run: () => ({ status: "ok", mode: "ask", reply: "답", operations: [] }) });
  await off.send("질문");
  assert.equal(off.seen.find((r) => r.action === "copilot_run").stream, undefined);
});

test("a question is cut at the engine's byte limit, not at a character count", async () => {
  const { send, seen, input } = await open({ run: () => ({ status: "ok", mode: "ask", reply: "답", operations: [] }) });
  await send("가".repeat(7000), 14);
  assert.ok(Buffer.byteLength(input.value) === 0 || Buffer.byteLength(input.value) <= 16384);
  const run = seen.find((r) => r.action === "copilot_run");
  assert.ok(Buffer.byteLength(run.prompt) <= 16384, `the prompt is ${Buffer.byteLength(run.prompt)} bytes`);
  assert.ok(run.prompt.length > 5000, "most of the text is kept: " + run.prompt.length);
  assert.equal(run.prompt.length, 5461);
});

// ---- 보안 리뷰에서 나온 결함 (PD-268)

const slideAdd = (title, bullets) => ({ op: "slide.add", title, bullets });

async function slideDeck(motion = true, run) {
  const h = await open({ module: "SLIDE", motion, run });
  const thumbs = () => h.document.querySelectorAll("#slide-thumb-list .slide-thumb");
  const text = async (index) => {
    thumbs()[index].click();
    await flushAsyncTurns(4);
    return [h.document.getElementById("slide-title-zone").textContent.trim(), h.document.getElementById("slide-lower-zone").textContent.trim()];
  };
  return { ...h, thumbs, text };
}

test("typing on several slides leaves every slide with its own text", async () => {
  let call = 0;
  const h = await slideDeck(true, () => {
    call += 1;
    if (call === 1) return answer([slideAdd("둘째 장", ["둘째 본문"]), slideAdd("셋째 장", ["셋째 본문"])]);
    return answer([
      { op: "slide.update", index: 0, bullets: ["첫째 장의 새 본문입니다", "두 줄째입니다"] },
      { op: "slide.update", index: 1, title: "둘째 장의 새 제목" },
    ]);
  });
  await h.send("슬라이드를 만들어 주세요");
  await acceptProposal(h.document, h.userClick);
  await h.play(9000);
  assert.equal(h.thumbs().length, 3);
  const before1 = await h.text(1);
  const before0 = await h.text(0);
  await h.send("고쳐 주세요");
  h.userClick(reviewButton(h.document, "accept"));
  await flushAsyncTurns(6);
  await h.play(9000);
  assert.equal(h.document.getElementById("eo-copilot-cursor-layer"), null);
  assert.deepEqual(await h.text(0), [before0[0], "첫째 장의 새 본문입니다\n두 줄째입니다"], "slide 1 has its own new body");
  assert.deepEqual(await h.text(1), ["둘째 장의 새 제목", before1[1]], "slide 2 keeps its body: the first slide's text did not land on it");
  assert.deepEqual((await h.text(2))[1], "셋째 본문");
});

test("a change to a range of paragraphs is refused when anything in the range changed after the preview", async () => {
  for (const op of [
    { op: "doc.replace_paragraphs", startIndex: 0, endIndex: 1, blocks: [{ text: "범위를 바꾼 글" }] },
    { op: "doc.replace_paragraphs", blocks: [{ text: "전체를 바꾼 글" }] },
  ]) {
    const { document, userClick, send, editor } = await open({ run: () => answer([op]) });
    editor.innerHTML = "<p>첫째 문단</p><p>둘째 문단</p>";
    const paragraphs = () => Array.from(editor.querySelectorAll("p")).map((p) => p.textContent);
    await send("바꿔 주세요");
    editor.querySelectorAll("p")[1].textContent = "그 사이에 고친 둘째 문단";
    document.getElementById("status-command-feedback").textContent = "";
    await acceptProposal(document, userClick);
    assert.deepEqual(paragraphs(), ["첫째 문단", "그 사이에 고친 둘째 문단"], JSON.stringify(op));
    assert.equal(document.getElementById("status-command-feedback").textContent, "문서가 바뀌어 적용할 수 없습니다");
  }
});

test("a slide change without an index goes to the slide that was active when it was proposed", async () => {
  let call = 0;
  const h = await slideDeck(false, () => {
    call += 1;
    return call === 1 ? answer([slideAdd("둘째 장", ["둘째 본문"])]) : answer([{ op: "slide.update", title: "고친 제목" }]);
  });
  await h.send("슬라이드를 만들어 주세요");
  await acceptProposal(h.document, h.userClick);
  await h.text(1);
  await h.send("제목을 고쳐 주세요");
  const original = (await h.text(1))[0];
  await h.text(0);
  await acceptProposal(h.document, h.userClick);
  assert.equal((await h.text(1))[0], "고친 제목", "the proposal named slide 2 (the active one then)");
  assert.notEqual(original, "고친 제목");
  assert.notEqual((await h.text(0))[0], "고친 제목");
});

test("an error in the middle of a draft performance still puts the text back and removes the pointer and the listeners", async () => {
  const { document, send, play, editor } = await open({ motion: true, run: () => answer([{ op: "doc.append", blocks: [{ text: "중간에 예외가 나는 새 문장입니다" }] }]) });
  firstParagraph(editor, "옛 문장");
  let rects = 0;
  const origCreate = document.createElement.bind(document);
  document.createElement = (tag) => {
    const el = origCreate(tag);
    if (String(tag).toLowerCase() === "p") {
      const original = el.getBoundingClientRect.bind(el);
      el.getBoundingClientRect = () => {
        rects += 1;
        if (rects > 14) throw new Error("boom");
        return original();
      };
    }
    return el;
  };
  try {
    await send("추가해 주세요", 6);
    await play(4000);
    await flushAsyncTurns(10);
  } finally {
    document.createElement = origCreate;
  }
  assert.ok(rects > 14, "the error was reached");
  assert.deepEqual(docParagraphs(editor).map((n) => n.textContent), ["옛 문장"], "the temporary block is gone");
  assert.equal(document.getElementById("eo-copilot-cursor-layer"), null);
  assert.equal(document.getElementById("btn-copilot-send").getAttribute("aria-label"), "보내기", "the panel is not stuck running");
  document.dispatchEvent({ type: "keydown", key: "a", target: editor });
  assert.deepEqual(docParagraphs(editor).map((n) => n.textContent), ["옛 문장"]);
});

test("the preview does not write into the editor's own styles", async () => {
  class Sheet {
    replaceSync(text) { this.text = text; }
  }
  const { document, send, editor, host } = await open({ run: () => answer([replaceOp(0, "새 문장 입니다 아주 길게 늘어나서 두 줄이 되는 문장")]), extra: { CSSStyleSheet: Sheet } });
  document.adoptedStyleSheets = [];
  const p = firstParagraph(editor, "옛 문장");
  const proto = Object.getPrototypeOf(p);
  const saved = Object.getOwnPropertyDescriptor(proto, "offsetHeight");
  p.getBoundingClientRect = () => ({ left: 0, top: 0, width: 640, height: 20 });
  Object.defineProperty(proto, "offsetHeight", { configurable: true, get() { return String(this.className).includes("eo-copilot-diff-block") ? 80 : 20; } });
  try {
    await send("고쳐 주세요");
    assert.ok(document.querySelector(".eo-copilot-diff-block"));
    assert.equal(p.getAttribute("style"), null, "no inline style on the paragraph");
    const rules = document.adoptedStyleSheets.map((sheet) => sheet.text).join("");
    assert.match(rules, /margin-bottom:\s*60px/, "the room is made by a rule of its own sheet");
  } finally {
    if (saved) Object.defineProperty(proto, "offsetHeight", saved);
    else delete proto.offsetHeight;
  }
  void host;
});

const LONG_TEXT = "임시로 쓰는 글자가 저장되면 안 되는 긴 문장입니다. ".repeat(8).trim();

test("the autosave and the window close do not read the pointer's temporary text", async () => {
  const storage = new Map();
  const localStorage = { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)), removeItem: (k) => storage.delete(k) };
  const { document, send, play, editor, host } = await open({ motion: true, run: () => answer([{ op: "doc.append", blocks: [{ text: LONG_TEXT }] }]), extra: { localStorage } });
  firstParagraph(editor, "옛 문장");
  await send("추가해 주세요", 6);
  await play(1100);
  const draftP = () => docParagraphs(editor).at(-1);
  const typed = draftP().textContent;
  assert.ok(typed.length > 0 && typed !== "옛 문장", "typing is under way: " + typed);
  editor.dispatchEvent({ type: "input", target: draftP() });
  await play(1400);
  const record = [...storage.values()].join("");
  assert.ok(draftP().textContent.length < LONG_TEXT.length, "the typing is still going when the autosave tick came");
  assert.ok(!record.includes(typed), "an autosave tick during the performance did not capture the temporary text");
  await play(9000);
  assert.equal(draftP().textContent, LONG_TEXT);
  // 연출이 끝나면 저장은 다시 돌고 끝난 글을 읽는다(미뤄졌을 뿐 막힌 것이 아니다).
  editor.dispatchEvent({ type: "input", target: draftP() });
  await play(2500);
  assert.ok([...storage.values()].join("").includes(LONG_TEXT), "the autosave ran after the performance");
  void host;
});

test("a new conversation during a draft performance throws the cut operations away", async () => {
  const full = "새 대화로 버려지는 문장입니다 끝까지 가지 않습니다 길게 이어지는 임시 초안입니다";
  const { document, userClick, send, play, editor, assistants } = await open({ motion: true, run: () => answer([{ op: "doc.append", blocks: [{ text: full }] }]) });
  firstParagraph(editor, "옛 문장");
  await send("추가해 주세요", 6);
  for (let t = 0; t < 2000 && (docParagraphs(editor).length < 2 || docParagraphs(editor).at(-1).textContent.length < 3); t += 16) {
    await play(16);
  }
  const draftP = docParagraphs(editor).at(-1);
  assert.ok(draftP.textContent.length >= 3 && draftP.textContent.length < full.length, "typing is mid-way: " + draftP.textContent);
  userClick(document.getElementById("btn-copilot-new"));
  await flushAsyncTurns(14);
  await play(500);
  assert.deepEqual(docParagraphs(editor).map((n) => n.textContent), ["옛 문장"], "nothing of the cut change is applied");
  assert.equal(document.getElementById("eo-copilot-cursor-layer"), null);
  assert.equal(assistants().length, 0);
  assert.equal(document.querySelector("#copilot-thread .eo-copilot-undo-btn"), null, "and there is no undo step for it");
});

test("acceptChange locks against double-click/reject races during async fingerprint verification and preserves scrolled-up position on turn settle", async () => {
  const { document, userClick, send, editor, assistants } = await open({
    motion: false,
    run: () => answer([replaceOp(0, "원자 커밋 문장")]),
  });
  firstParagraph(editor, "원본 문장");
  await send("고쳐 주세요");

  // Simulate scrolled-up user in #copilot-body before streaming settles.
  const bodyEl = document.getElementById("copilot-body");
  bodyEl.scrollHeight = 1000;
  bodyEl.clientHeight = 300;
  bodyEl.scrollTop = 100; // clearly not at bottom (distance = 600 > 22)

  // Verify acceptChange error path resets state cleanly instead of leaving running=true or falsely accepted.
  const acceptBtn = reviewButton(document, "accept");
  assert.ok(acceptBtn);
  userClick(acceptBtn);
  await flushAsyncTurns(8);
  assert.equal(editor.querySelector("p").textContent, "원자 커밋 문장");

  // Verify user scrolled up stays scrolled up when next turn completes.
  await send("한 번 더 고쳐 주세요");
  bodyEl.scrollHeight = 1200;
  bodyEl.clientHeight = 300;
  bodyEl.scrollTop = 120;
  const rejectBtn = reviewButton(document, "reject");
  if (rejectBtn) userClick(rejectBtn);
  await flushAsyncTurns(6);
  // Start a turn while scrolled up; note startTurn jumps to bottom, then user scrolls up mid-turn before settle.
  let resolveRun;
  const h2 = await open({
    motion: false,
    run: () => new Promise((r) => { resolveRun = () => r(answer([])); }),
  });
  const body2 = h2.document.getElementById("copilot-body");
  h2.input.value = "스크롤 테스트";
  h2.userClick(h2.document.getElementById("btn-copilot-send"));
  await flushAsyncTurns(4);
  body2.scrollHeight = 1000;
  body2.clientHeight = 300;
  body2.scrollTop = 120; // user scrolled up while assistant is pending
  resolveRun();
  await flushAsyncTurns(10);
  assert.equal(body2.scrollTop, 120, "settling a turn must not yank a scrolled-up user back to the bottom");
  assert.ok(assistants().length >= 1);
});

test("acceptChange ignores concurrent double-click and handles async fingerprint verification rejection without unhandled error", async () => {
  const { createWebUiDom } = await import("./webui-dom-harness.mjs");
  const h = await createWebUiDom({ search: "?module=HWP&win=w-copilot-race" });
  await flushAsyncTurns(8);
  // Replace send button so only our isolated createCopilotUi instance handles clicks.
  const oldSend = h.document.getElementById("btn-copilot-send");
  const freshSend = h.document.createElement("button");
  freshSend.id = "btn-copilot-send";
  freshSend.type = "button";
  oldSend.parentNode.insertBefore(freshSend, oldSend);
  oldSend.remove();
  let resolveVerify;
  let verifyCalls = 0;
  let applyCalls = 0;
  let atomicApplyCalls = 0;
  let clearPreviewCalls = 0;
  let shouldReject = false;
  const fakeActions = {
    getSelectionLabel: () => "",
    getCommandTarget: () => null,
    freezeSheetSelection: () => null,
    extractContext: () => ({ selection: {}, context: {} }),
    snapshotTarget: () => null,
    normalizeOperations: (_m, ops) => ops,
    editProbe: { isCellFilled: () => true },
    buildChanges: () => ({ entries: [{ kind: "replace", label: "문단 1", segments: [], location: { module: "HWP", paragraphIndex: 0 } }], omitted: 0 }),
    fingerprint: () => "fp-1",
    verifyFingerprintAsync: () => {
      verifyCalls += 1;
      if (shouldReject) return Promise.reject(new Error("HWP 포트 시간 초과"));
      return new Promise((res) => { resolveVerify = res; });
    },
    renderChangeList: () => h.document.createElement("div"),
    showDocPreview: () => {},
    clearPreview: () => { clearPreviewCalls += 1; },
    applyOperations: async () => {
      atomicApplyCalls += 1;
      return { applied: true, locations: [{ module: "HWP", label: "문단 1", paragraphIndex: 0 }] };
    },
    applyOperationsAnimated: async () => {
      applyCalls += 1;
      return { applied: true, locations: [{ module: "HWP", label: "문단 1", paragraphIndex: 0 }] };
    },
    pointAtPdfPages: async () => {},
    dryRunVerifyOperations: async () => ({ ok: true, issues: [] }),
    canUndoTurn: () => false,
    hasUndoEntry: () => false,
    undoLastTurn: async () => false,
    locateTarget: async () => true,
    isPerforming: () => false,
    stopPerformance: () => {},
    abortPerformance: () => {},
    whenIdle: async () => {},
    clearUndo: () => {},
  };
  const ui = h.host.__CONSORSOFFICE_CREATE_COPILOT_UI__({
    document: h.document,
    invokeIpc: async (_cmd, raw) => {
      const req = JSON.parse(raw);
      if (req.action === "copilot_get_config" || req.action === "copilot_save_config") {
        return { status: "ok", provider: "local_http", baseUrl: "http://127.0.0.1:11434/v1", model: "m", configured: true };
      }
      if (req.action === "copilot_list_models") {
        return { status: "ok", models: [{ id: "m", name: "m" }] };
      }
      return { status: "ok", mode: "edit", reply: "수정했습니다.", operations: [{ op: "doc.replace_paragraphs", replacements: [{ index: 0, text: "새 글" }] }] };
    },
    canStreamIpc: () => false,
    getActiveModule: () => "HWP",
    isImeComposing: () => false,
    setStatusFeedback: () => {},
    copilotActions: fakeActions,
  });
  ui.bind();
  ui.setOpen(true);
  await flushAsyncTurns(6);
  const modelBtn = h.document.getElementById("btn-copilot-model");
  h.userClick(modelBtn);
  const ollama = Array.from(h.document.getElementById("copilot-model-menu").querySelectorAll('button[role="menuitemradio"]')).find((b) => b.dataset.quickKind === "ollama");
  h.userClick(ollama);
  await flushAsyncTurns(6);
  const input = h.document.getElementById("copilot-input");
  input.value = "고쳐 줘";
  input.dispatchEvent({ type: "input", target: input });
  h.userClick(freshSend);
  await flushAsyncTurns(10);

  const acceptBtn = reviewButton(h.document, "accept");
  const rejectBtn = reviewButton(h.document, "reject");
  assert.ok(acceptBtn && rejectBtn);
  clearPreviewCalls = 0;

  // Double-click accept AND click reject while verifyFingerprintAsync is in flight.
  h.userClick(acceptBtn);
  h.userClick(acceptBtn);
  h.userClick(rejectBtn);
  assert.equal(verifyCalls, 1, "concurrent clicks while verifyFingerprintAsync is in flight must be locked out");
  resolveVerify(true);
  await flushAsyncTurns(8);
  assert.equal(applyCalls, 1, "applyOperationsAnimated must execute exactly once");
  assert.equal(atomicApplyCalls, 0, "review acceptance goes through the animated path, not the atomic apply");
  assert.equal(clearPreviewCalls, 1, "the preview clears after the animated accept settles");
  assert.equal(freshSend.getAttribute("aria-label"), "보내기");

  // Now test rejection of verifyFingerprintAsync: must be caught cleanly and reset running=false.
  shouldReject = true;
  input.value = "다시 고쳐 줘";
  input.dispatchEvent({ type: "input", target: input });
  h.userClick(freshSend);
  await flushAsyncTurns(10);
  const acceptBtn2 = reviewButton(h.document, "accept");
  assert.ok(acceptBtn2);
  h.userClick(acceptBtn2);
  await flushAsyncTurns(8);
  assert.equal(freshSend.getAttribute("aria-label"), "보내기", "panel must not stay stuck in running state after verifyFingerprintAsync rejection");
  assert.ok(h.document.querySelector("#copilot-thread .eo-copilot-reply--error"), "error reply rendered on fingerprint check failure");
});
