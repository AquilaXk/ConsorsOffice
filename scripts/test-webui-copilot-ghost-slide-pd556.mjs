import assert from "node:assert/strict";
import test from "node:test";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { open } from "./test-support/copilot-open.mjs";

// PD-556: 텍스트 예측(ghost)을 SLIDE 텍스트 개체 편집으로 확대한다. 예측 표시·Esc/입력 해제·Tab 수락·실행 취소.
test("PD-556: SLIDE 글상자 편집에서 텍스트 예측을 표시·해제·수락하고 한 번의 실행 취소로 되돌린다", async () => {
  const seen = [];
  const h = await open({
    module: "SLIDE",
    run: (req) => {
      seen.push(req);
      return { status: "ok", mode: "ask", reply: "이어지는 예측 구절입니다.", operations: [] };
    },
  });
  const { document, host, userClick, advanceTimers } = h;

  const ghostBtn = document.getElementById("btn-copilot-ghost");
  assert.ok(ghostBtn, "ghost toggle exists");
  assert.equal(ghostBtn.hidden, false, "텍스트 예측 항목이 SLIDE에서 보인다");
  userClick(ghostBtn);
  assert.equal(ghostBtn.getAttribute("aria-pressed"), "true");

  const canvas = host.__CONSORSOFFICE_SLIDE_CANVAS__;
  const original = "슬라이드 초안 문장 ";
  const element = canvas.addElement({ kind: "textbox", x: 120, y: 160, w: 360, h: 90, text: original });
  assert.ok(element, "text box added");
  const card = document.querySelector(`#slide-canvas-layer .slide-el[data-element-id="${element.id}"]`);
  assert.ok(card, "text box card rendered");
  const box = card.querySelector(".slide-el-textbox");
  card.dispatchEvent({ type: "dblclick", target: box });
  assert.equal(box.getAttribute("contenteditable"), "plaintext-only", "inline edit started");
  assert.equal(box.textContent, original);

  let range = null;
  host.getSelection = () => ({
    rangeCount: 1,
    isCollapsed: true,
    getRangeAt: () => range,
    removeAllRanges() {},
    addRange() {},
  });
  const setCaretAt = (offset) => {
    const text = box.firstChild;
    const r = document.createRange();
    r.setStart(text, offset);
    r.setEnd(text, offset);
    range = r;
  };
  const triggerInput = async () => {
    setCaretAt(String(box.textContent || "").length);
    box.dispatchEvent({ type: "input", target: box });
    advanceTimers(1000);
    await flushAsyncTurns(10);
  };

  await triggerInput();
  const ghostReq = seen.find((req) => req.lightweight === true);
  assert.ok(ghostReq, "ghost request sent");
  assert.equal(ghostReq.module, "SLIDE");
  assert.equal(ghostReq.context.slide.slides[0].bullets[0], original);
  let overlay = card.querySelector(".eo-copilot-ghost-overlay");
  assert.ok(overlay, "ghost overlay rendered in the slide card");
  assert.equal(box.contains(overlay), false, "overlay stays outside the editable text box");
  assert.match(overlay.textContent, /이어지는 예측 구절입니다\./);
  assert.equal(element.text, original, "deck text unchanged while previewing");

  // Esc 해제
  box.dispatchEvent({ type: "keydown", key: "Escape", preventDefault() {}, stopPropagation() {} });
  assert.equal(card.querySelector(".eo-copilot-ghost-overlay"), null, "Esc dismisses the suggestion");
  assert.equal(box.textContent, original);

  // 입력 변경 시 기존 예측을 즉시 지우고 다시 예약한다.
  await triggerInput();
  assert.ok(card.querySelector(".eo-copilot-ghost-overlay"));
  setCaretAt(String(box.textContent || "").length);
  box.dispatchEvent({ type: "input", target: box });
  assert.equal(card.querySelector(".eo-copilot-ghost-overlay"), null, "new input clears stale suggestion immediately");
  advanceTimers(1000);
  await flushAsyncTurns(10);
  overlay = card.querySelector(".eo-copilot-ghost-overlay");
  assert.ok(overlay, "suggestion appears again after input settles");

  // Tab 수락 → 편집 DOM과 덱 텍스트 반영, 오버레이 제거
  box.dispatchEvent({ type: "keydown", key: "Tab", preventDefault() {}, stopPropagation() {} });
  const accepted = original + "이어지는 예측 구절입니다.";
  assert.equal(box.textContent, accepted, "Tab inserts prediction at the end of the text box");
  assert.equal(element.text, accepted, "deck element keeps the accepted text");
  assert.equal(card.querySelector(".eo-copilot-ghost-overlay"), null, "overlay removed after accept");

  // 실행 취소 1회로 예측 삽입만 되돌린다(글상자는 남는다).
  userClick(studioItem(document, "studio-undo"));
  await flushAsyncTurns(8);
  const restoredEl = canvas.getElements()[0];
  assert.ok(restoredEl, "text box remains after undo");
  assert.equal(restoredEl.text, original, "one undo restores text before ghost insertion");
  const restoredBox = document.querySelector(`#slide-canvas-layer .slide-el[data-element-id="${restoredEl.id}"] .slide-el-textbox`);
  assert.ok(restoredBox, "text box card remains after undo");
  assert.match(restoredBox.textContent, /^슬라이드 초안 문장 /);
  assert.equal(restoredBox.textContent.includes("이어지는 예측 구절입니다."), false, "DOM text is restored after undo");
});
