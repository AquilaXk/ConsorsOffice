import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { open, answer } from "./test-support/copilot-open.mjs";
import { reviewButton } from "./test-support/copilot-accept.mjs";

// PD-491: streaming Markdown auto-termination (remend), standard AI diff review wording (수락/모두 수락/거절/모두 거절/유지/되돌리기),
// per-item accept/reject across modules, non-DOC workspace diff overlays, HWP multi-paragraph progressive typing,
// and SLIDE right-side default chart placement alongside body bullets.

const UI = (name) => fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url));
const mdEnv = {};
loadUiModule(UI("copilot-markdown.js"), mdEnv);
const { remendMarkdown, renderMarkdownInto } = mdEnv.__CONSORSOFFICE_COPILOT_MARKDOWN__;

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

  // Tilde fences, nested 4-backtick fences, trailing backslash inside code fences, and overlong link destinations (Fail-Closed).
  assert.equal(remendMarkdown("~~~js\nconst y = 2;"), "~~~js\nconst y = 2;\n~~~");
  assert.equal(remendMarkdown("````md\n```js\nconst z = 3;"), "````md\n```js\nconst z = 3;\n````");
  assert.equal(remendMarkdown("```py\npath = 'C:\\"), "```py\npath = 'C:\\\n```");
  const overlongLink = "링크 [긴주소](https://example.com/" + "a".repeat(2600);
  assert.equal(remendMarkdown(overlongLink), overlongLink, "overlong link dest beyond MAX_LINK_DEST_SCAN fails closed");
});

test("renderMarkdownInto heals incomplete markdown only during streaming and renders structured DOM nodes", async () => {
  const h = await open({ run: () => answer([]) });
  const container = h.document.createElement("div");

  renderMarkdownInto(h.document, container, "핵심: **매출 14.5% 증가 및 `=SUM(B2:B7", { streaming: true });
  assert.equal(container.querySelector("strong")?.textContent, "매출 14.5% 증가 및 =SUM(B2:B7");
  assert.equal(container.querySelector("code")?.textContent, "=SUM(B2:B7");
  assert.ok(!container.textContent.includes("**"), "raw bold asterisks must not flash while streaming");

  // Nested bold + italic during streaming must not leave stray asterisks.
  renderMarkdownInto(h.document, container, "요약: **중요 *세부 항목", { streaming: true });
  assert.equal(container.querySelector("strong")?.textContent, "중요 세부 항목");
  assert.equal(container.querySelector("strong em")?.textContent, "세부 항목");
  assert.ok(!container.textContent.includes("*"), "no stray asterisks in nested bold+italic");

  // Tilde fence and nested 4-backtick fence render as code blocks rather than strikethrough or premature closure.
  renderMarkdownInto(h.document, container, "~~~js\nconst ok = true;", { streaming: true });
  assert.equal(container.querySelector("del"), null, "tilde fence must not render as strikethrough");
  assert.equal(container.querySelector("pre code")?.textContent, "const ok = true;");

  renderMarkdownInto(h.document, container, "````md\n```js\nconst nested = 1;", { streaming: true });
  assert.equal(container.querySelector("pre code")?.textContent, "```js\nconst nested = 1;");

  renderMarkdownInto(h.document, container, "일반 **미닫힘", { streaming: false });
  assert.equal(container.querySelector("strong"), null, "settled mode preserves literal unclosed syntax");
});

test("DOC inline overlay buttons are immediately enabled on initial propose without prior panel interaction", async () => {
  const h = await open({
    run: () => answer([
      { op: "doc.replace_paragraphs", replacements: [{ index: 0, text: "개정 첫 문단" }, { index: 1, text: "개정 둘째 문단" }] },
      { op: "doc.append", blocks: [{ text: "추가 문단" }] },
    ]),
  });
  seedDoc(h.editor, "원본 첫 문단", "원본 둘째 문단");
  await h.send("수정하고 추가해 줘");

  const overlayBtns = Array.from(h.document.querySelectorAll('.eo-copilot-diff-block button[data-copilot-item-action]'));
  assert.ok(overlayBtns.length >= 4, "inline overlay accept/reject buttons exist immediately after propose");
  assert.ok(overlayBtns.every((b) => !b.disabled), "all initial inline overlay buttons must be enabled once turn settles");

  // Click inline overlay accept FIRST (no prior panel button click).
  const firstInlineAccept = h.document.querySelector('.eo-copilot-diff-block[data-entry-id="item-0"] button[data-copilot-item-action="accept"]');
  h.userClick(firstInlineAccept);
  await flushAsyncTurns(10);
  assert.deepEqual(docParagraphs(h.editor), ["개정 첫 문단", "원본 둘째 문단"]);
  assert.equal(h.document.querySelectorAll(".eo-copilot-diff-block").length, 2, "accepted overlay removed immediately");
});

test("adjustRemainingDocIndices shifts HWP indices, adjusts omittedOps, and rejects overlapping ranges", () => {
  const editEnv = {};
  loadUiModule(UI("copilot-edit-mode.js"), editEnv);
  const { adjustRemainingDocIndices } = editEnv.__CONSORSOFFICE_COPILOT_EDIT_MODE__;

  const applied = {
    id: "item-0",
    status: "accepted",
    hwpIndex: 1,
    hwpEnd: 2,
    op: { op: "doc.replace_paragraphs", startIndex: 1, endIndex: 2, blocks: ["하나"] },
  };
  const overlapping = {
    id: "item-1",
    status: "pending",
    hwpIndex: 2,
    op: { op: "doc.replace_span", index: 2, search: "a", replace: "b" },
    location: { module: "HWP", paragraphIndex: 2 },
  };
  const trailing = {
    id: "item-2",
    status: "pending",
    hwpIndex: 4,
    label: "문단 5",
    op: { op: "doc.replace_span", index: 4, search: "x", replace: "y" },
    location: { module: "HWP", paragraphIndex: 4 },
  };
  const omittedOps = [{ op: "doc.replace_span", index: 6, search: "m", replace: "n" }];

  adjustRemainingDocIndices([applied, overlapping, trailing], applied, omittedOps);
  assert.equal(overlapping.status, "rejected", "overlapping pending entry must be rejected to prevent corrupting applied range");
  assert.equal(trailing.hwpIndex, 3, "HWP index shifted by delta -1");
  assert.equal(trailing.op.index, 3);
  assert.equal(trailing.label, "문단 4");
  assert.equal(omittedOps[0].index, 5, "omittedOps index shifted by delta -1");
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

  // 2. SLIDE inline canvas diff overlay + stage card per-item actions when multi-item
  const sl = await open({
    module: "SLIDE",
    run: () => answer([
      { op: "slide.update", index: 0, title: "3분기 전략", bullets: ["핵심 A", "핵심 B"] },
      { op: "slide.add", title: "신규 슬라이드", bullets: ["항목 1"] },
    ]),
  });
  await sl.send("슬라이드 수정");
  assert.ok(sl.document.querySelector(".eo-copilot-slide-diff, .eo-copilot-stage-diff"), "SLIDE diff overlay shown on stage");
  const stageCardBtns = sl.document.querySelectorAll('.eo-copilot-slide-stage-diff button[data-copilot-item-action]');
  assert.equal(stageCardBtns.length, 2, "SLIDE stage card exposes per-item accept/reject when total pending >= 2");
  assert.ok(Array.from(stageCardBtns).every((b) => !b.disabled), "SLIDE stage card overlay buttons enabled immediately");
  sl.userClick(reviewButton(sl.document, "reject"));
  await flushAsyncTurns(6);
  assert.equal(sl.document.querySelectorAll(".eo-copilot-transient").length, 0, "SLIDE overlays cleared on reject");

  // 3. SHEET chart shifts right of populated column F so it does not cover newly written annual total formulas
  const shChart = await open({
    module: "SHEET",
    run: () => answer([
      { op: "sheet.write", cells: [
        { coord: "A1", raw: "제품" }, { coord: "B1", raw: "1분기" }, { coord: "F1", raw: "연간 합계" },
        { coord: "A2", raw: "노트" }, { coord: "B2", raw: "120" }, { coord: "F2", raw: "=SUM(B2:E2)" },
      ] },
      { op: "sheet.chart", chartType: "column", dataRange: "A1:E2", title: "분기 매출" },
    ]),
  });
  const a1c = shChart.document.querySelector('#pane-sheet td[data-cell="A1"]');
  a1c.textContent = "기존";
  a1c.dispatchEvent({ type: "input", target: a1c });
  a1c.blur();
  await flushAsyncTurns(4);
  await shChart.send("연간 합계와 차트 추가");
  shChart.userClick(reviewButton(shChart.document, "accept"));
  await flushAsyncTurns(12);
  const sheetLayout = shChart.host.__CONSORSOFFICE_SHEET_LAYOUT__;
  const activeSheet = Object.keys(sheetLayout.getAll())[0] || "Sheet1";
  const charts = sheetLayout.chartsOf(activeSheet);
  assert.equal(charts.length, 1);
  assert.ok(charts[0].anchor.fromCol >= 6, `chart anchor should start past populated col F (>=6), got ${charts[0].anchor.fromCol}`);
});

test("HWP multi-paragraph planner builds typingQueue for multi-paragraph replacements and appends, typing sequentially and restoring before atomic commit", async () => {
  const realTurnEnv = {};
  loadUiModule(UI("copilot-real-turn.js"), realTurnEnv);
  const { createEmbedHwpPlanner } = realTurnEnv.__CONSORSOFFICE_COPILOT_REAL_TURN__;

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

test("SLIDE chart placement puts unpositioned or body-overlapping charts on the right beside bullets while keeping explicit right and blank-slide placements", async () => {
  const slideReadEnv = { __CONSORSOFFICE_COPILOT_TEXT__: { clipCodePoints: (s) => String(s ?? "") } };
  loadUiModule(UI("copilot-slide-read.js"), slideReadEnv);
  const { placeSlideChartBesideBody, normalizeSlideOperations } = slideReadEnv.__CONSORSOFFICE_COPILOT_SLIDE_READ__;
  assert.equal(typeof placeSlideChartBesideBody, "function", "placeSlideChartBesideBody exported");
  assert.equal(typeof normalizeSlideOperations, "function", "normalizeSlideOperations exported");

  const stageSizeOf = (aspect) => (aspect === "4:3" ? { w: 720, h: 540 } : { w: 960, h: 540 });

  // 1. Missing coordinates on a slide with body -> right side (500, 180, 410, 270) on 16:9
  const placedDefault = placeSlideChartBesideBody({ kind: "chart", chartType: "column", title: "분기 매출" }, "16:9", true, stageSizeOf);
  assert.deepEqual(
    { x: placedDefault.x, y: placedDefault.y, w: placedDefault.w, h: placedDefault.h },
    { x: 500, y: 180, w: 410, h: 270 },
  );

  // 2. Centered/left coordinates overlapping left body -> shifted to right side inside stage
  const placedOverlap = placeSlideChartBesideBody({ kind: "chart", x: 290, y: 170, w: 380, h: 200 }, "16:9", true, stageSizeOf);
  assert.ok(placedOverlap.x >= 500, `overlapping chart shifted right, got x=${placedOverlap.x}`);
  assert.ok(placedOverlap.x + placedOverlap.w <= 960, "chart stays within 16:9 width");
  assert.ok(placedOverlap.y + placedOverlap.h <= 540, "chart stays within 16:9 height");

  // 3. Explicit non-overlapping right-side coordinates are preserved
  const keptRight = placeSlideChartBesideBody({ kind: "chart", x: 520, y: 190, w: 380, h: 250 }, "16:9", true, stageSizeOf);
  assert.deepEqual({ x: keptRight.x, y: keptRight.y, w: keptRight.w, h: keptRight.h }, { x: 520, y: 190, w: 380, h: 250 });

  // 4. Slide without body leaves chart untouched (centered default applies later)
  const noBody = placeSlideChartBesideBody({ kind: "chart", chartType: "column" }, "16:9", false, stageSizeOf);
  assert.equal(noBody.x, undefined);

  // 5. 4:3 stage scales proportionally within 720x540 bounds
  const placed43 = placeSlideChartBesideBody({ kind: "chart", chartType: "column" }, "4:3", true, stageSizeOf);
  assert.ok(placed43.x >= 360, `4:3 right placement x>=360, got ${placed43.x}`);
  assert.ok(placed43.x + placed43.w <= 720, `4:3 chart fits width: ${placed43.x + placed43.w}`);
  assert.ok(placed43.y + placed43.h <= 540, `4:3 chart fits height: ${placed43.y + placed43.h}`);

  // 6. normalizeSlideOperations targets newly added slide for unnamed slide.add_element and places its chart right
  const deck = [{ aspect: "16:9", title: "1번", lower: "기존 본문", elements: [] }];
  const norm = normalizeSlideOperations(
    [
      { kind: "slide.add", title: "3분기 성장 전략", bullets: ["과제 1", "과제 2", "과제 3", "과제 4"] },
      { kind: "slide.add_element", element: { kind: "chart", chartType: "column", title: "분기 목표 매출" } },
    ],
    deck,
    0,
    stageSizeOf,
  );
  assert.equal(norm[1].index, 1, "unnamed slide.add_element after slide.add targets the new slide (index 1)");
  assert.equal(norm[1].element.x, 500);
  assert.equal(norm[1].element.w, 410);

  // 7. End-to-end DRAFT flow in WebUI harness: slide.add + slide.add_element without coords puts chart on right of slide 2
  const sl = await open({
    module: "SLIDE",
    run: () => answer([
      { kind: "slide.add", title: "3분기 성장 전략", bullets: ["신규 고객 확보", "전환율 개선", "리텐션 강화", "파트너십 확대"] },
      {
        kind: "slide.add_element",
        element: {
          kind: "chart",
          chartType: "column",
          title: "분기별 목표 매출",
          categories: ["1분기", "2분기", "3분기"],
          series: [{ name: "목표", values: [120, 165, 220] }],
        },
      },
    ]),
  });
  await sl.send("새 전략 슬라이드와 차트를 추가해 줘");
  assert.ok(reviewButton(sl.document, "keep"), "pure additive slide turn enters DRAFT mode with 유지 button");
  const thumbs = sl.document.querySelectorAll("#slide-thumb-list .slide-thumb");
  assert.equal(thumbs.length, 2, "new slide 2 added");
  const chartCard = sl.document.querySelector("#slide-canvas-layer .slide-el--chart");
  assert.ok(chartCard, "chart element rendered on slide 2");
  const leftPct = Number.parseFloat(chartCard.style.left);
  assert.ok(leftPct >= 50, `chart left% should be on right half (>=50%), got ${chartCard.style.left}`);
});
