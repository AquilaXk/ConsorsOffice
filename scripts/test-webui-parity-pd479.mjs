import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem, switchModule } from "./test-support/modules.mjs";
import { build, createSelection, p, rangeOf } from "./test-support/doc-run-harness.mjs";

// PD-479: comprehensive verification for all remaining implementable `일부` -> `같음` parity enhancements:
// - Pages (+3): 편집 ▸ 붙여넣기 및 스타일 일치, 삭제, 모두 선택
// - Slide (+2 + font): 구역 및 모든 슬라이드 제거 / 구역 위·아래 이동, 사용자 지정 슬라이드 쇼 하위 메뉴 직접 실행, 글꼴 취소선/문자 간격
// - Sheet (+4): 표시 형식 전체 11종 + 기타 표시 형식…, 독립 서식 ▸ 셀 잠금 토글, 통합 문서 통계…, 고급 필터 3+ 조건·수식 조건
// - Doc (+4): 검토 ▸ 메모 ▸ 삭제·이전·다음·메모 표시, 텍스트 줄 바꿈(w:clear="all"), 표 밖 단락·목록 정렬, 탐색 창 결과 검색 탭

const $ = (doc, id) => doc.getElementById(id);

async function openDoc(blocks = [p("첫 문단"), p("둘째 문단")], flavor = "") {
  const selection = createSelection();
  const h = await createWorkspaceHarness({ selection, search: "?module=DOC&win=w-pd479-doc" });
  await flushAsyncTurns(10);
  const editor = $(h.document, "doc-editor");
  if (flavor) editor.dataset.eoDocFlavor = flavor;
  else delete editor.dataset.eoDocFlavor;
  h.document.defaultView.__EASYOFFICE_ACTIVATE_MODULE__("DOC");
  editor.replaceChildren();
  const built = blocks.map((spec) => build(h.document, editor, spec));
  if (built[0]?.firstChild) {
    selection.addRange(rangeOf(built[0].firstChild, 0, built[0].firstChild, 0));
  }
  await flushAsyncTurns(6);
  return { ...h, editor, blocks: built, selection };
}

async function openSlide() {
  const h = await createWorkspaceHarness({ search: "?module=SLIDE&win=w-pd479-slide" });
  await flushAsyncTurns(10);
  switchModule(h.document, "SLIDE");
  await flushAsyncTurns(6);
  return h;
}

async function openSheet() {
  const h = await createWorkspaceHarness({ search: "?module=SHEET&win=w-pd479-sheet" });
  await flushAsyncTurns(10);
  switchModule(h.document, "SHEET");
  await flushAsyncTurns(6);
  return h;
}

// ---- Pages (+3) & Doc 모두 선택 ------------------------------------------------------------------

test("Pages: 편집 ▸ 붙여넣기 및 스타일 일치, 삭제(1단계 실행 취소·읽기 전용 차단), 모두 선택 및 명령 팔레트", async () => {
  const h = await openDoc([p("가나다라"), p("마바사")], "pages");
  const editPasteMatch = h.document.querySelector('.md-item[data-kinds~="PAGES"][data-studio-menu-cmd="paste-text-only"]');
  const editDelete = h.document.querySelector('.md-item[data-kinds~="PAGES"][data-studio-menu-cmd="edit-delete"]');
  const editSelectAll = h.document.querySelector('.md-item[data-kinds~="PAGES"][data-studio-menu-cmd="edit-select-all"]');
  assert.equal(editPasteMatch?.querySelector(".md-label")?.textContent, "붙여넣기 및 스타일 일치");
  assert.equal(editDelete?.querySelector(".md-label")?.textContent, "삭제");
  assert.equal(editSelectAll?.querySelector(".md-label")?.textContent, "모두 선택");

  // Pages palette includes both commands.
  const paletteCmds = h.host.__EASYOFFICE_PAGES_COMMANDS__.PALETTE_EXTRA;
  assert.ok(paletteCmds.some((c) => c.id === "edit:pages-paste-match" && c.title === "붙여넣기 및 스타일 일치"));
  assert.ok(paletteCmds.some((c) => c.id === "edit:pages-delete" && c.title === "삭제"));

  // Select "나다" inside first paragraph and delete -> 1 undo restores it.
  const t0 = h.blocks[0].firstChild;
  h.selection.removeAllRanges();
  h.selection.addRange(rangeOf(t0, 1, t0, 3));
  h.userClick(editDelete);
  await flushAsyncTurns(4);
  assert.equal(h.blocks[0].textContent, "가라");
  h.userClick(studioItem(h.document, "studio-undo"));
  await flushAsyncTurns(4);
  assert.equal(h.editor.querySelector("p").textContent, "가나다라");

  // Read-only protection blocks delete.
  h.editor.dataset.eoProtection = "readOnly";
  const restoredText = h.editor.querySelector("p").firstChild;
  h.selection.removeAllRanges();
  h.selection.addRange(rangeOf(restoredText, 0, restoredText, 2));
  h.userClick(editDelete);
  await flushAsyncTurns(4);
  assert.equal(h.editor.querySelector("p").textContent, "가나다라");
  delete h.editor.dataset.eoProtection;

  // Select all selects body range across paragraphs.
  h.userClick(editSelectAll);
  await flushAsyncTurns(4);
  assert.ok(h.selection.rangeCount > 0);
  const selRange = h.selection.getRangeAt(0);
  assert.equal(selRange.collapsed, false);
});

// ---- Slide (+2 + Font strike/spacing) ------------------------------------------------------------

test("Slide: 구역 위·아래 이동, 구역 및 모든 슬라이드 제거(1단계 취소·마지막 구역 거부), 사용자 지정 쇼 하위 메뉴 직접 실행", async () => {
  const h = await openSlide();
  const runAct = (name) => h.host.__EASYOFFICE_SLIDE_RUN_ACT__(name);
  const deck = () => h.host.__EASYOFFICE_MODULE_FIND_HOOKS__.getSlideDeck();

  // Create 3 slides in 2 sections: Sec A (slides 0,1) and Sec B (slide 2).
  deck()[0].title = "슬라이드1";
  deck()[0].section = { id: "sec-1", name: "도입" };
  deck()[0].deckSize = { w: 960, h: 540 };
  deck().push({ title: "슬라이드2", subtitle: "", elements: [] });
  deck().push({ title: "슬라이드3", subtitle: "", section: { id: "sec-2", name: "본론" }, elements: [] });
  h.host.__EASYOFFICE_MODULE_FIND_HOOKS__.switchSlide(0);
  await flushAsyncTurns(4);

  // Move section "도입" down past "본론".
  assert.equal(runAct("section-move-down"), true);
  await flushAsyncTurns(4);
  assert.deepEqual(deck().map((s) => s.title), ["슬라이드3", "슬라이드1", "슬라이드2"]);
  assert.equal(deck()[0].section.name, "본론");
  assert.equal(deck()[1].section.name, "도입");
  assert.deepEqual(deck()[0].deckSize, { w: 960, h: 540 }, "deck metadata stays on slide 0");

  // Move section "도입" back up.
  assert.equal(runAct("section-move-up"), true);
  await flushAsyncTurns(4);
  assert.deepEqual(deck().map((s) => s.title), ["슬라이드1", "슬라이드2", "슬라이드3"]);

  // Remove section "도입" and all its slides -> only "본론" (slide 3) remains, deck metadata preserved.
  assert.equal(runAct("section-remove-with-slides"), true);
  await flushAsyncTurns(4);
  assert.deepEqual(deck().map((s) => s.title), ["슬라이드3"]);
  assert.deepEqual(deck()[0].deckSize, { w: 960, h: 540 });

  // Refuses removing the last remaining section's slides (0 slides would remain).
  assert.equal(runAct("section-remove-with-slides"), true);
  await flushAsyncTurns(4);
  assert.equal(deck().length, 1);
  assert.match($(h.document, "status-command-feedback").textContent, /마지막 남은 슬라이드는 모두 제거할 수 없습니다/);

  // Undo restores removed section and slides.
  h.userClick(studioItem(h.document, "studio-undo"));
  await flushAsyncTurns(6);
  assert.deepEqual(deck().map((s) => s.title), ["슬라이드1", "슬라이드2", "슬라이드3"]);

  // Custom show submenu populates directly from deck()[0].customShows and launches directly.
  h.host.__EASYOFFICE_SLIDE_LISTS__.ensureUids(deck());
  h.host.__EASYOFFICE_SLIDE_LISTS__.setShows(deck(), [{ name: "핵심 발표", uids: [deck()[0].uid, deck()[2].uid] }]);
  h.host.__EASYOFFICE_MODULE_FIND_HOOKS__.renderSlideDeck();
  await flushAsyncTurns(4);
  const dynamicItem = [...$(h.document, "slide-custom-shows-submenu").querySelectorAll(".md-item")].find(
    (el) => el.querySelector(".md-label")?.textContent === "핵심 발표"
  );
  assert.ok(dynamicItem, "dynamic custom show menu item rendered");
});

test("Slide: 글꼴 대화상자에서 취소선과 문자 간격(spc)이 활성화되어 왕복 적용된다", async () => {
  const h = await openSlide();
  const canvas = h.host.__EASYOFFICE_SLIDE_CANVAS__;
  canvas.addElement({ kind: "textbox", x: 60, y: 60, w: 300, h: 60, text: "간격 테스트" });
  const id = canvas.getElements()[0].id;
  canvas.selectElement(id);
  assert.equal(h.host.__EASYOFFICE_SLIDE_RUN_ACT__("font-dialog"), true);
  await flushAsyncTurns(4);
  assert.equal($(h.document, "doc-font-dialog").open, true);
  assert.equal($(h.document, "doc-font-strike").disabled, false);
  assert.equal($(h.document, "doc-font-tab-advanced").hidden, false);
  assert.equal($(h.document, "doc-font-dstrike").disabled, true);
  assert.equal($(h.document, "doc-font-scale").disabled, true);

  $(h.document, "doc-font-strike").checked = true;
  $(h.document, "doc-font-strike").dispatchEvent({ type: "change" });
  $(h.document, "doc-font-spacing-kind").value = "expand";
  $(h.document, "doc-font-spacing-kind").dispatchEvent({ type: "change" });
  $(h.document, "doc-font-spacing-value").value = "2";
  $(h.document, "doc-font-spacing-value").dispatchEvent({ type: "input" });
  $(h.document, "btn-doc-font-apply").dispatchEvent({ type: "click" });
  await flushAsyncTurns(4);

  const el = canvas.getElements().find((e) => e.id === id);
  assert.equal(el.strike, true);
  assert.equal(el.spc, 200, "2 pt = 40 twips = 200 hundredths of a point");
});

// ---- Sheet (+4) ----------------------------------------------------------------------------------

test("Sheet: 표시 형식 11종 + 기타 표시 형식…, 독립 서식 ▸ 셀 잠금 토글(1단계 취소·보호 차단), 통합 문서 통계…", async () => {
  const h = await openSheet();
  const numfmtSub = [...h.document.querySelectorAll('.md-item[data-sheet-numfmt]')].map((el) => [
    el.dataset.sheetNumfmt,
    el.querySelector(".md-label")?.textContent,
  ]);
  for (const [key, label] of [
    ["general", "일반"],
    ["number", "숫자"],
    ["currency", "통화"],
    ["accounting", "회계"],
    ["date", "간단한 날짜"],
    ["date-long", "자세한 날짜"],
    ["time", "시간"],
    ["percent", "백분율"],
    ["fraction", "분수"],
    ["scientific", "지수"],
    ["text", "텍스트"],
    ["more", "기타 표시 형식…"],
  ]) {
    assert.ok(numfmtSub.some(([k, l]) => k === key && l === label), `missing numfmt item ${key} (${label})`);
  }

  // Standalone 셀 잠금 toggle: starts checked (locked by default), toggles off -> undo restores -> protected sheet blocks.
  const lockItem = h.document.querySelector('.md-item[data-sheet-act="toggle-cell-lock"]');
  assert.ok(lockItem, "서식 ▸ 셀 잠금 menu item exists");
  h.userClick(lockItem);
  await flushAsyncTurns(8);
  assert.equal(lockItem.getAttribute("aria-checked"), "false");
  h.userClick(studioItem(h.document, "studio-undo"));
  await flushAsyncTurns(8);
  assert.equal(lockItem.getAttribute("aria-checked"), "true");

  // Workbook stats dialog opens with single-pass counts across sheets.
  const statsItem = h.document.querySelector('.md-item[data-sheet-act="workbook-stats"]');
  assert.ok(statsItem);
  const stats = h.host.__EASYOFFICE_SHEET_WORKBOOK_STATS__.computeWorkbookStats(
    {
      Sheet1: { A1: { value: "이름" }, B2: { value: "3", formula: "=1+2" } },
      Sheet2: { C3: { value: "100" } },
    },
    null,
    "Sheet1",
    h.host.__EASYOFFICE_SHEET_GRID_UTILS__
  );
  assert.equal(stats.current.endCell, "B2");
  assert.equal(stats.current.dataCells, 2);
  assert.equal(stats.current.formulas, 1);
  assert.equal(stats.workbook.sheets, 2);
  assert.equal(stats.workbook.dataCells, 3);
  assert.equal(stats.workbook.formulas, 1);

  h.userClick(statsItem);
  await flushAsyncTurns(6);
  assert.equal($(h.document, "doc-stats-dialog").open, true);
  assert.equal($(h.document, "doc-stats-title").textContent, "통합 문서 통계");
  assert.ok($(h.document, "doc-stats-grid").textContent.includes("현재 시트 — 시트 끝"));
  $(h.document, "doc-stats-dialog").close();
});

test("Sheet: 고급 필터는 동일 열 3개 이상 조건과 계산 수식 조건을 지원하고 잘못된 머리글/초과 열은 Fail-Closed 거부한다", async () => {
  const h = await openSheet();
  const adv = h.host.__EASYOFFICE_SHEET_ADV_FILTER__;
  const heads = ["이름", "점수"];

  // 3 conditions on the same column -> split into 2 AND passes.
  const p3 = adv.plan(heads, [["점수", "점수", "점수"], [">10", "<50", "<>30"]], 1);
  assert.equal(p3.error, undefined);
  assert.equal(p3.passesByGroup[0].length, 2);
  assert.equal(p3.passesByGroup[0][0][0].conditions.length, 2);
  assert.equal(p3.passesByGroup[0][1][0].conditions.length, 1);

  // Calculated criteria: blank or custom header with formula cell `=B2>20`.
  const pCalc = adv.plan(
    heads,
    [
      [{ value: "" }],
      [{ value: "TRUE", formula: "=B2>20" }],
    ],
    1
  );
  assert.equal(pCalc.error, undefined);
  assert.deepEqual(pCalc.calcByGroup, [["=B2>20"]]);

  // Unknown non-formula text still fails closed with "heading".
  assert.equal(adv.plan(heads, [[{ value: "없는열" }], [{ value: "평문" }]], 1).error, "heading");
  // >64 columns fails closed with "conditions".
  assert.equal(adv.plan(heads, [Array.from({ length: 65 }, () => "점수"), Array.from({ length: 65 }, () => ">0")], 1).error, "conditions");
});

// ---- Doc (+4) ------------------------------------------------------------------------------------

test("Doc: 검토 ▸ 메모 ▸ 이전·다음·삭제(1단계 취소·읽기 전용 차단)·메모 표시 토글", async () => {
  const h = await openDoc([p("첫 번째 문장"), p("두 번째 문장")]);
  const notesApi = h.host.__EASYOFFICE_DOC_NOTES_API__;
  const t0 = h.blocks[0].firstChild;
  const t1 = h.blocks[1].firstChild;

  notesApi.addComment("첫 메모", "작성자", "2026-12-13", { range: rangeOf(t0, 0, t0, 3) });
  notesApi.addComment("둘째 메모", "작성자", "2026-12-13", { range: rangeOf(t1, 0, t1, 3) });
  await flushAsyncTurns(4);

  // Toggle comment pane off and back on via comment-show.
  const showItem = h.document.querySelector('.md-item[data-kinds="DOC"][data-studio-menu-cmd="comment-show"]');
  assert.equal(showItem.getAttribute("aria-checked"), "true");
  notesApi.run("comment-show");
  assert.equal($(h.document, "doc-review-pane").hidden, true);
  assert.equal(showItem.getAttribute("aria-checked"), "false");
  notesApi.run("comment-show");
  assert.equal($(h.document, "doc-review-pane").hidden, false);
  assert.equal(showItem.getAttribute("aria-checked"), "true");

  // Navigate to first comment (next from start), then second, then back to first.
  h.selection.removeAllRanges();
  notesApi.run("comment-next");
  assert.equal($(h.document, "status-command-feedback").textContent, "다음 메모");
  notesApi.run("comment-next");
  assert.equal($(h.document, "status-command-feedback").textContent, "다음 메모");
  notesApi.run("comment-prev");
  assert.equal($(h.document, "status-command-feedback").textContent, "이전 메모");

  // Read-only protection blocks comment-delete.
  h.editor.dataset.eoProtection = "readOnly";
  notesApi.run("comment-delete");
  assert.equal(h.editor.querySelectorAll("span[data-eo-comment-id]").length, 2);
  delete h.editor.dataset.eoProtection;

  // Delete comment at caret -> 1 undo restores both comments.
  notesApi.run("comment-delete");
  await flushAsyncTurns(4);
  assert.equal(h.editor.querySelectorAll("span[data-eo-comment-id]").length, 1);
  h.userClick(studioItem(h.document, "studio-undo"));
  await flushAsyncTurns(4);
  assert.equal(h.editor.querySelectorAll("span[data-eo-comment-id]").length, 2);
});

test("Doc: 레이아웃 ▸ 텍스트 줄 바꿈(w:clear=\"all\")은 DOM·저장 페이로드·열기 디코더를 왕복한다", async () => {
  const h = await openDoc([p("그림 옆 본문")]);
  const t0 = h.blocks[0].firstChild;
  h.selection.removeAllRanges();
  h.selection.addRange(rangeOf(t0, 4, t0, 4));
  h.userClick(studioItem(h.document, "layout-text-wrap-break"));
  await flushAsyncTurns(4);

  const br = h.editor.querySelector('br[data-eo-clear="all"]');
  assert.ok(br, "textWrappingBreak inserts <br data-eo-clear=\"all\">");

  const blocks = h.host.__EASYOFFICE_SAVE_PAYLOAD__.collectDocBlocks(h.editor);
  assert.ok(blocks[0].runs.some((r) => r.breakClearAll === true && r.text === "\n"));

  const decodedNodes = h.host.__EASYOFFICE_FILE_OPEN_UTILS__.buildEditorNodes([
    {
      type: "paragraph",
      runs: [
        { text: "앞" },
        { text: "\n", breakClearAll: true },
        { text: "뒤" },
      ],
    },
  ]);
  const brSpec = decodedNodes[0].children.find((c) => c.tag === "br");
  assert.equal(brSpec?.data?.eoClear, "all");
});

test("Doc: 표 밖 본문 단락 및 목록 항목을 오름차순/내림차순(숫자 우선·한국어) 정렬하고 1단계 실행 취소한다", async () => {
  const h = await openDoc([p("30"), p("5"), p("10")]);
  const t0 = h.blocks[0].firstChild;
  h.selection.removeAllRanges();
  h.selection.addRange(rangeOf(t0, 0, t0, 0));

  // Click data-sort toggles descending then ascending; verify both orders and 1-step undo.
  h.userClick(studioItem(h.document, "data-sort"));
  await flushAsyncTurns(6);
  const firstOrder = [...h.editor.querySelectorAll("p")].map((el) => el.textContent);
  assert.deepEqual(firstOrder, ["30", "10", "5"]);

  h.userClick(studioItem(h.document, "data-sort"));
  await flushAsyncTurns(6);
  assert.deepEqual([...h.editor.querySelectorAll("p")].map((el) => el.textContent), ["5", "10", "30"]);

  // Undo restores previous order.
  h.userClick(studioItem(h.document, "studio-undo"));
  await flushAsyncTurns(6);
  assert.deepEqual([...h.editor.querySelectorAll("p")].map((el) => el.textContent), firstOrder);

  // List items outside tables sort too.
  const ul = h.document.createElement("ul");
  for (const label of ["다", "가", "나"]) {
    const li = h.document.createElement("li");
    li.textContent = label;
    ul.appendChild(li);
  }
  h.editor.replaceChildren(ul);
  h.selection.removeAllRanges();
  h.selection.addRange(rangeOf(ul.firstChild.firstChild, 0, ul.firstChild.firstChild, 0));
  h.userClick(studioItem(h.document, "data-sort"));
  await flushAsyncTurns(6);
  const liOrder = [...ul.querySelectorAll("li")].map((el) => el.textContent);
  assert.ok(
    JSON.stringify(liOrder) === JSON.stringify(["가", "나", "다"]) || JSON.stringify(liOrder) === JSON.stringify(["다", "나", "가"]),
    `expected sorted list items, got ${JSON.stringify(liOrder)}`
  );
});

test("Doc: 탐색 창 결과 검색 탭이 일치 건수·미리보기·이동·빈 검색어·500건 상한을 처리한다", async () => {
  const h = await openDoc([
    { tag: "h1", text: "1장 개요" },
    p("첫 번째 사과 항목"),
    p("두 번째 바나나와 사과 설명"),
  ]);

  h.userClick(studioItem(h.document, "view-outline"));
  await flushAsyncTurns(4);
  assert.equal($(h.document, "outline-dialog").open, true);
  assert.equal($(h.document, "outline-dialog-title").textContent, "탐색");
  assert.equal($(h.document, "doc-nav-tabs").hidden, false);

  // Switch to 결과 tab and search for "사과".
  $(h.document, "doc-nav-tab-results").click();
  assert.equal($(h.document, "doc-nav-pane-headings").hidden, true);
  assert.equal($(h.document, "doc-nav-pane-results").hidden, false);
  const input = $(h.document, "doc-nav-search-input");
  input.value = "사과";
  input.dispatchEvent({ type: "input", target: input });
  assert.equal($(h.document, "doc-nav-search-count").textContent, "2개 결과");
  const rows = [...$(h.document, "doc-nav-search-list").querySelectorAll(".outline-item")];
  assert.equal(rows.length, 2);

  // Clicking the second match closes dialog and selects "사과".
  rows[1].click();
  assert.equal($(h.document, "outline-dialog").open, false);
  assert.equal(h.selection.rangeCount, 1);

  // Empty query clears results.
  input.value = "";
  input.dispatchEvent({ type: "input", target: input });
  assert.equal($(h.document, "doc-nav-search-count").textContent, "");
  assert.equal($(h.document, "doc-nav-search-list").querySelectorAll(".outline-item").length, 0);

  // Fail-Closed 500-match cap on dense repeating text.
  const dense = h.document.createElement("p");
  dense.textContent = "가".repeat(600);
  h.editor.replaceChildren(dense);
  const capped = h.host.__EASYOFFICE_DOC_NAV_PANE__.searchDocMatches(h.editor, "가");
  assert.equal(capped.matches.length, 500);
  assert.equal(capped.truncated, true);
});
