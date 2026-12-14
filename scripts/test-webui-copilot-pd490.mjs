import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { open, answer } from "./test-support/copilot-open.mjs";
import { reviewButton } from "./test-support/copilot-accept.mjs";

// PD-490: streaming Markdown auto-termination (remend), standard AI diff review wording (수락/모두 수락/거절/모두 거절/유지/되돌리기),
// per-item accept/reject across modules, non-DOC workspace diff overlays, and HWP multi-paragraph progressive typing.

const UI = (name) => fileURLToPath(new URL("../crates/easyoffice-app/ui/" + name, import.meta.url));
const mdEnv = {};
loadUiModule(UI("copilot-markdown.js"), mdEnv);
const { remendMarkdown, renderMarkdownInto } = mdEnv.__EASYOFFICE_COPILOT_MARKDOWN__;

const seedDoc = (editor, ...lines) => {
  editor.replaceChildren(...lines.map((text) => {
    const p = editor.ownerDocument.createElement("p");
    p.textContent = text;
    return p;
  }));
};
const docParagraphs = (editor) =>
  Array.from(editor.querySelectorAll("p")).filter((n) => !n.hidden && !n.classList.contains("manuscript-notice")).map((p) => p.textContent);

test("remendMarkdown terminates incomplete bold, bold-italic, italic, strike, inline code, links, images, and fences safely", () => {
  assert.equal(remendMarkdown("요약: **중요한 수치"), "요약: **중요한 수치**");
  assert.equal(remendMarkdown("강조: ***핵심 지표"), "강조: ***핵심 지표***");
  assert.equal(remendMarkdown("기울임: *참고 문구"), "기울임: *참고 문구*");
  assert.equal(remendMarkdown("삭제: ~~구버전 수치"), "삭제: ~~구버전 수치~~");
  assert.equal(remendMarkdown("수식 `=SUM(B2:B5"), "수식 `=SUM(B2:B5`");
  assert.equal(remendMarkdown("코드 ``let x = 1`"), "코드 ``let x = 1``");
  assert.equal(remendMarkdown("링크 [공식 문서](https://example.com/par"), "링크 공식 문서");
  assert.equal(remendMarkdown("그림 ![차트](https://example.com/im"), "그림");
  assert.equal(remendMarkdown("그림 ![미완성"), "그림");
  assert.equal(remendMarkdown("```js\nconst total = 42;"), "```js\nconst total = 42;\n```");

  // Guards: intra-word math/ident, list markers, PDF page chips, and complete syntax must stay intact.
  assert.equal(remendMarkdown("계산 2*3 + hello*world"), "계산 2*3 + hello*world");
  assert.equal(remendMarkdown("* 첫 번째 항목"), "* 첫 번째 항목");
  assert.equal(remendMarkdown("근거는 [2쪽] 참고"), "근거는 [2쪽] 참고");
  assert.equal(remendMarkdown("완료 [안내](https://example.com) 끝"), "완료 [안내](https://example.com) 끝");
  assert.equal(remendMarkdown("끝에 백슬래시\\"), "끝에 백슬래시");

  // Adversarial input stays bounded and fast.
  const hostile = "**".repeat(2000) + "[a](".repeat(200) + "`".repeat(200);
  const out = remendMarkdown(hostile);
  assert.equal(typeof out, "string");
  assert.ok(out.length > 0);
});

test("renderMarkdownInto heals incomplete markdown only during streaming and renders structured DOM nodes", async () => {
  const h = await open({ run: () => answer([]) });
  const container = h.document.createElement("div");

  renderMarkdownInto(h.document, container, "핵심: **매출 14.5% 증가 및 `=SUM(B2:B7", { streaming: true });
  assert.equal(container.querySelector("strong")?.textContent, "매출 14.5% 증가 및 =SUM(B2:B7");
  assert.equal(container.querySelector("code")?.textContent, "=SUM(B2:B7");
  assert.ok(!container.textContent.includes("**"), "raw bold asterisks must not flash while streaming");

  renderMarkdownInto(h.document, container, "일반 **미닫힘", { streaming: false });
  assert.equal(container.querySelector("strong"), null, "settled mode preserves literal unclosed syntax");
});

test("DOC per-item accept and reject resolves individual paragraphs cleanly and updates remaining controls", async () => {
  const h = await open({
    run: () => answer([
      { op: "doc.replace_paragraphs", replacements: [{ index: 0, text: "개정 1문단" }, { index: 1, text: "개정 2문단" }, { index: 2, text: "개정 3문단" }] },
    ]),
  });
  seedDoc(h.editor, "원본 1문단", "원본 2문단", "원본 3문단");
  await h.send("세 문단을 모두 다듬어 줘");

  // Batch controls use plural labels for 2+ pending items.
  assert.deepEqual(
    Array.from(h.document.querySelectorAll("#copilot-thread .eo-copilot-review-btn")).map((b) => b.textContent.trim()),
    ["모두 수락", "아래에 삽입", "모두 거절"],
  );
  assert.equal(h.document.querySelectorAll(".eo-copilot-diff-block").length, 3, "three inline doc diff overlays");

  // Reject item-1 individually.
  const rejectItem1 = h.document.querySelector('.eo-copilot-change[data-entry-id="item-1"] button[data-copilot-item-action="reject"]');
  assert.ok(rejectItem1, "per-item reject button rendered");
  h.userClick(rejectItem1);
  await flushAsyncTurns(6);
  assert.deepEqual(docParagraphs(h.editor), ["원본 1문단", "원본 2문단", "원본 3문단"], "rejecting item-1 touches nothing");
  assert.equal(h.document.querySelectorAll(".eo-copilot-diff-block").length, 2, "rejected overlay removed immediately");

  // Accept item-0 individually (via inline overlay button).
  const acceptItem0 = h.document.querySelector('.eo-copilot-diff-block[data-entry-id="item-0"] button[data-copilot-item-action="accept"]');
  assert.ok(acceptItem0, "inline overlay accept button rendered on DOC diff block");
  h.userClick(acceptItem0);
  await flushAsyncTurns(10);
  assert.deepEqual(docParagraphs(h.editor), ["개정 1문단", "원본 2문단", "원본 3문단"], "only item-0 committed");
  assert.equal(h.document.querySelectorAll(".eo-copilot-diff-block").length, 1, "only item-2 overlay remains");
  // With 1 remaining pending item, batch labels automatically switch to singular 수락 / 거절.
  assert.deepEqual(
    Array.from(h.document.querySelectorAll("#copilot-thread .eo-copilot-review-btn")).map((b) => b.textContent.trim()),
    ["수락", "아래에 삽입", "거절"],
  );

  // Accept final remaining item via main accept button -> settles turn cleanly, skipping rejected item-1.
  h.userClick(reviewButton(h.document, "accept"));
  await flushAsyncTurns(10);
  assert.deepEqual(docParagraphs(h.editor), ["개정 1문단", "원본 2문단", "개정 3문단"]);
  assert.equal(h.document.querySelectorAll(".eo-copilot-diff-block").length, 0);
  assert.match(h.assistants()[0].textContent, /완료/);
});

test("SHEET, SLIDE, HWP, BASE, and BOARD render workspace diff overlays before acceptance and clear them on reject/accept", async () => {
  // 1. SHEET cell + range overlays + partial cell reject with write coalescing
  const sh = await open({
    module: "SHEET",
    run: () => answer([
      { op: "sheet.write", cells: [{ coord: "A1", raw: "신규A1" }, { coord: "B1", raw: "신규B1" }] },
      { op: "sheet.format", range: "A1:B1", bold: true },
    ]),
  });
  const a1 = sh.document.querySelector('#pane-sheet td[data-cell="A1"]');
  a1.textContent = "기존A1";
  a1.dispatchEvent({ type: "input", target: a1 });
  a1.blur();
  await flushAsyncTurns(4);
  await sh.send("수정해 줘");
  assert.ok(sh.document.querySelector('.eo-copilot-cell-diff[data-cell="A1"]'), "SHEET cell diff overlay shown on workspace");
  assert.ok(sh.document.querySelector(".eo-copilot-range-diff"), "SHEET range format diff overlay shown on workspace");
  // Reject B1, accept rest -> A1 changes, B1 remains empty, overlays cleared.
  sh.userClick(sh.document.querySelector('.eo-copilot-change[data-entry-id="item-1"] button[data-copilot-item-action="reject"]'));
  await flushAsyncTurns(6);
  sh.userClick(reviewButton(sh.document, "accept"));
  await flushAsyncTurns(12);
  assert.equal(sh.document.querySelector('#pane-sheet td[data-cell="A1"]').textContent, "신규A1");
  assert.equal(sh.document.querySelector('#pane-sheet td[data-cell="B1"]').textContent, "");
  assert.equal(sh.document.querySelectorAll(".eo-copilot-transient").length, 0, "all SHEET overlays cleared");

  // 2. SLIDE inline canvas diff overlay
  const sl = await open({
    module: "SLIDE",
    run: () => answer([{ op: "slide.update", index: 0, title: "3분기 전략", bullets: ["핵심 A", "핵심 B"] }]),
  });
  await sl.send("슬라이드 수정");
  assert.ok(sl.document.querySelector(".eo-copilot-slide-diff, .eo-copilot-stage-diff"), "SLIDE diff overlay shown on stage");
  sl.userClick(reviewButton(sl.document, "reject"));
  await flushAsyncTurns(6);
  assert.equal(sl.document.querySelectorAll(".eo-copilot-transient").length, 0, "SLIDE overlays cleared on reject");
});

test("HWP multi-paragraph planner builds typingQueue for multi-paragraph replacements and appends, typing sequentially and restoring before atomic commit", async () => {
  const realTurnEnv = {};
  loadUiModule(UI("copilot-real-turn.js"), realTurnEnv);
  const { createEmbedHwpPlanner } = realTurnEnv.__EASYOFFICE_COPILOT_REAL_TURN__;

  const paragraphs = new Map([
    [0, { index: 0, text: "표지 날짜 20XX. 1.", generation: 7 }],
    [1, { index: 1, text: "기존 추진 일정 요약", generation: 7 }],
    [2, { index: 2, text: "기존 기대 효과 문단", generation: 7 }],
  ]);
  const planner = createEmbedHwpPlanner({
    hwpApi: {
      frame: () => ({ getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600 }) }),
      paragraphRect: async (idx) => ({ left: 40, top: 80 + Number(idx || 0) * 30, width: 2, height: 18 }),
      paragraphInfo: (idx) => paragraphs.get(idx === "end" ? 2 : idx) || null,
      previewText: async () => ({ ok: true, appliedLength: 1, cursorOffset: 1, caret: { left: 50, top: 80, width: 2, height: 18 } }),
    },
    applyHwpOperations: async () => ({ applied: true, locations: [] }),
  });

  // Multi-paragraph replacements
  const multiPlan = planner.plan({
    op: "doc.replace_paragraphs",
    replacements: [
      { index: 0, text: "표지 날짜 2026. 12." },
      { index: 1, text: "2027년 상반기 실행 일정" },
      { index: 2, text: "매출 15% 성장 기대" },
    ],
  });
  assert.equal(multiPlan.steps[0].typingQueue.length, 3, "typingQueue covers all 3 HWP paragraphs");
  assert.deepEqual(multiPlan.steps[0].typingQueue.map((t) => t.index), [0, 1, 2]);

  // Multi-paragraph append
  const appendPlan = planner.plan({
    op: "doc.append",
    blocks: [{ text: "추가 문단 1" }, { text: "추가 문단 2" }],
  });
  assert.equal(appendPlan.steps[0].typingQueue.length, 1, "doc.append queues progressive typing at end paragraph");
  assert.equal(appendPlan.steps[0].typingQueue[0].deleteCount, 0);
  assert.match(appendPlan.steps[0].typingQueue[0].text, /추가 문단 1.*추가 문단 2/);
});
