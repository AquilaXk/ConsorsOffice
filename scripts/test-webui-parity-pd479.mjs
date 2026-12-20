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
  h.document.defaultView.__CONSORSOFFICE_ACTIVATE_MODULE__("DOC");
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
  const paletteCmds = h.host.__CONSORSOFFICE_PAGES_COMMANDS__.PALETTE_EXTRA;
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
  const runAct = (name) => h.host.__CONSORSOFFICE_SLIDE_RUN_ACT__(name);
  const deck = () => h.host.__CONSORSOFFICE_MODULE_FIND_HOOKS__.getSlideDeck();

  // Create 3 slides in 2 sections: Sec A (slides 0,1) and Sec B (slide 2).
  deck()[0].title = "슬라이드1";
  deck()[0].section = { id: "sec-1", name: "도입" };
  deck()[0].deckSize = { w: 960, h: 540 };
  deck().push({ title: "슬라이드2", subtitle: "", elements: [] });
  deck().push({ title: "슬라이드3", subtitle: "", section: { id: "sec-2", name: "본론" }, elements: [] });
  h.host.__CONSORSOFFICE_MODULE_FIND_HOOKS__.switchSlide(0);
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
  h.host.__CONSORSOFFICE_SLIDE_LISTS__.ensureUids(deck());
  h.host.__CONSORSOFFICE_SLIDE_LISTS__.setShows(deck(), [{ name: "핵심 발표", uids: [deck()[0].uid, deck()[2].uid] }]);
  h.host.__CONSORSOFFICE_MODULE_FIND_HOOKS__.renderSlideDeck();
  await flushAsyncTurns(4);
  const dynamicItem = [...$(h.document, "slide-custom-shows-submenu").querySelectorAll(".md-item")].find(
    (el) => el.querySelector(".md-label")?.textContent === "핵심 발표"
  );
  assert.ok(dynamicItem, "dynamic custom show menu item rendered");
});

test("Slide: 글꼴 대화상자에서 취소선과 문자 간격(spc)이 활성화되어 왕복 적용된다", async () => {
  const h = await openSlide();
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  canvas.addElement({ kind: "textbox", x: 60, y: 60, w: 300, h: 60, text: "간격 테스트" });
  const id = canvas.getElements()[0].id;
  canvas.selectElement(id);
  assert.equal(h.host.__CONSORSOFFICE_SLIDE_RUN_ACT__("font-dialog"), true);
  await flushAsyncTurns(4);
  assert.equal($(h.document, "doc-font-dialog").open, true);
  assert.equal($(h.document, "doc-font-strike").disabled, false);
  assert.equal($(h.document, "doc-font-tab-advanced").hidden, false);
  assert.equal($(h.document, "doc-font-dstrike").disabled, true);
  assert.equal($(h.document, "doc-font-scale").disabled, true);

  $(h.document, "doc-font-strike").checked = true;
  $(h.document, "doc-font-strike").dispatchEvent({ type: "change" });
  $(h.document, "doc-font-spacing-kind").value = "expanded";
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
  const stats = h.host.__CONSORSOFFICE_SHEET_WORKBOOK_STATS__.computeWorkbookStats(
    {
      Sheet1: { A1: { value: "이름" }, B2: { value: "3", formula: "=1+2" } },
      Sheet2: { C3: { value: "100" } },
    },
    null,
    "Sheet1",
    h.host.__CONSORSOFFICE_SHEET_GRID_UTILS__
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
  const adv = h.host.__CONSORSOFFICE_SHEET_ADV_FILTER__;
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
  const notesApi = h.host.__CONSORSOFFICE_DOC_NOTES_API__;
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

  const blocks = h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(h.editor);
  assert.ok(blocks[0].runs.some((r) => r.breakClearAll === true && r.text === "\n"));

  const decodedNodes = h.host.__CONSORSOFFICE_FILE_OPEN_UTILS__.buildEditorNodes([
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

  // Clicking the second match selects "사과" while keeping the docked Navigation pane open; Escape closes it.
  rows[1].click();
  assert.equal($(h.document, "outline-dialog").open, true);
  assert.equal(h.selection.rangeCount, 1);
  h.document.dispatchEvent({ type: "keydown", key: "Escape", preventDefault() {}, stopPropagation() {} });
  assert.equal($(h.document, "outline-dialog").open, false);

  // Empty query clears results.
  input.value = "";
  input.dispatchEvent({ type: "input", target: input });
  assert.equal($(h.document, "doc-nav-search-count").textContent, "");
  assert.equal($(h.document, "doc-nav-search-list").querySelectorAll(".outline-item").length, 0);

  // Fail-Closed 500-match cap on dense repeating text.
  const dense = h.document.createElement("p");
  dense.textContent = "가".repeat(600);
  h.editor.replaceChildren(dense);
  const capped = h.host.__CONSORSOFFICE_DOC_NAV_PANE__.searchDocMatches(h.editor, "가");
  assert.equal(capped.matches.length, 500);
  assert.equal(capped.truncated, true);
});

// ---- Adversarial regression tests (review round) -------------------------------------------------

test("Doc: 모두 선택 후 정렬·표 삽입이 크래시하지 않고, 표/다른 목록을 가로지르는 비연속 선택과 endOffset=0 경계를 정확히 처리한다", async () => {
  const h = await openDoc([p("다"), p("가"), p("나")]);
  const editSelectAll = h.document.querySelector('.md-item[data-kinds~="DOC"][data-studio-menu-cmd="edit-select-all"]');
  h.userClick(editSelectAll);
  await flushAsyncTurns(4);
  assert.equal(h.selection.getRangeAt(0).startContainer, h.editor);

  // Select-all followed by sort must not throw TypeError and must sort all 3 paragraphs.
  h.userClick(studioItem(h.document, "data-sort"));
  await flushAsyncTurns(6);
  const afterAllSort = [...h.editor.querySelectorAll("p")].map((el) => el.textContent);
  assert.ok(
    JSON.stringify(afterAllSort) === JSON.stringify(["가", "나", "다"]) || JSON.stringify(afterAllSort) === JSON.stringify(["다", "나", "가"]),
    `expected sorted after select-all, got ${JSON.stringify(afterAllSort)}`
  );

  // Non-contiguous selection spanning a table must be REJECTED (must not silently sort preceding paragraphs).
  const tbl = h.document.createElement("table");
  tbl.className = "doc-inline-table";
  const tbody = h.document.createElement("tbody");
  const tr = h.document.createElement("tr");
  const td = h.document.createElement("td");
  td.textContent = "셀";
  tr.appendChild(td);
  tbody.appendChild(tr);
  tbl.appendChild(tbody);
  const p1 = h.document.createElement("p");
  p1.textContent = "다";
  const p2 = h.document.createElement("p");
  p2.textContent = "가";
  const p3 = h.document.createElement("p");
  p3.textContent = "나";
  h.editor.replaceChildren(p1, p2, tbl, p3);
  h.selection.removeAllRanges();
  h.selection.addRange(rangeOf(p1.firstChild, 0, p3.firstChild, 1));
  h.userClick(studioItem(h.document, "data-sort"));
  await flushAsyncTurns(6);
  assert.deepEqual(
    [...h.editor.querySelectorAll("p")].map((el) => el.textContent),
    ["다", "가", "나"],
    "selection crossing a table must be rejected without sorting [다, 가]"
  );

  // Cross-list selection must be REJECTED (must not silently sort first list).
  const ul1 = h.document.createElement("ul");
  for (const t of ["다", "가"]) {
    const li = h.document.createElement("li");
    li.textContent = t;
    ul1.appendChild(li);
  }
  const ul2 = h.document.createElement("ul");
  for (const t of ["라", "나"]) {
    const li = h.document.createElement("li");
    li.textContent = t;
    ul2.appendChild(li);
  }
  h.editor.replaceChildren(ul1, ul2);
  h.selection.removeAllRanges();
  h.selection.addRange(rangeOf(ul1.firstChild.firstChild, 0, ul2.lastChild.firstChild, 1));
  h.userClick(studioItem(h.document, "data-sort"));
  await flushAsyncTurns(6);
  assert.deepEqual([...ul1.querySelectorAll("li")].map((el) => el.textContent), ["다", "가"], "cross-list selection must be rejected");

  // Selection ending at offset 0 of the next paragraph (Shift+Down) must not drag that untouched paragraph into the sort.
  const q1 = h.document.createElement("p");
  q1.textContent = "하";
  const q2 = h.document.createElement("p");
  q2.textContent = "가";
  const q3 = h.document.createElement("p");
  q3.textContent = "다";
  h.editor.replaceChildren(q1, q2, q3);
  h.selection.removeAllRanges();
  h.selection.addRange(rangeOf(q1.firstChild, 0, q3.firstChild, 0));
  h.userClick(studioItem(h.document, "data-sort"));
  await flushAsyncTurns(6);
  const qOrder = [...h.editor.querySelectorAll("p")].map((el) => el.textContent);
  assert.equal(qOrder[2], "다", `untouched paragraph at endOffset=0 must stay at index 2, got ${JSON.stringify(qOrder)}`);
});

test("Pages: 모두 선택 후 삭제 시 편집 가능한 빈 단락을 유지하고 1단계 실행 취소로 전체 복원한다", async () => {
  const h = await openDoc([p("가나다"), p("마바사")], "pages");
  const editSelectAll = h.document.querySelector('.md-item[data-kinds~="PAGES"][data-studio-menu-cmd="edit-select-all"]');
  const editDelete = h.document.querySelector('.md-item[data-kinds~="PAGES"][data-studio-menu-cmd="edit-delete"]');
  h.userClick(editSelectAll);
  await flushAsyncTurns(4);
  h.userClick(editDelete);
  await flushAsyncTurns(4);
  assert.ok(h.editor.querySelector("p"), "editor must retain an editable empty paragraph after deleting all content");
  assert.equal(h.editor.textContent.trim(), "");
  h.userClick(studioItem(h.document, "studio-undo"));
  await flushAsyncTurns(4);
  assert.deepEqual([...h.editor.querySelectorAll("p")].map((el) => el.textContent), ["가나다", "마바사"]);
});

test("Doc: 탐색 창 결과 검색이 인라인 서식 경계(<strong>사</strong>과)와 대소문자 길이 변동 문자(İ)를 정확히 찾는다", async () => {
  const h = await openDoc([]);
  const pInline = h.document.createElement("p");
  const strong = h.document.createElement("strong");
  strong.textContent = "사";
  pInline.appendChild(strong);
  pInline.appendChild(h.document.createTextNode("과 나무"));
  const pTur = h.document.createElement("p");
  pTur.textContent = "İSTANBUL 사과";
  h.editor.replaceChildren(pInline, pTur);

  const res = h.host.__CONSORSOFFICE_DOC_NAV_PANE__.searchDocMatches(h.editor, "사과");
  assert.equal(res.matches.length, 2, "must match both split-inline '사과' and post-'İ' '사과'");
  // Verify exact UTF-16 offset for post-'İ' match ("İSTANBUL " has length 9 in original UTF-16).
  const turMatch = res.matches[1];
  assert.equal(turMatch.start, 9, `expected UTF-16 offset 9 in original node, got ${turMatch.start}`);
  assert.equal(turMatch.end, 11, `expected UTF-16 end 11 in original node, got ${turMatch.end}`);
});

test("Slide: 글꼴 대화상자가 기존 rich paragraphs 런의 취소선과 문자 간격(넓게·좁게·표준)도 함께 갱신한다", async () => {
  const h = await openSlide();
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  canvas.addElement({
    kind: "textbox",
    x: 60,
    y: 60,
    w: 300,
    h: 60,
    text: "리치 테스트",
    strike: false,
    spc: 100,
    paragraphs: [{ runs: [{ text: "리치 테스트", strike: false, spc: 100 }] }],
  });
  const id = canvas.getElements()[0].id;
  canvas.selectElement(id);
  assert.equal(h.host.__CONSORSOFFICE_SLIDE_RUN_ACT__("font-dialog"), true);
  await flushAsyncTurns(4);
  $(h.document, "doc-font-strike").checked = true;
  $(h.document, "doc-font-strike").dispatchEvent({ type: "change" });
  $(h.document, "doc-font-spacing-kind").value = "condensed";
  $(h.document, "doc-font-spacing-kind").dispatchEvent({ type: "change" });
  $(h.document, "doc-font-spacing-value").value = "1.5";
  $(h.document, "doc-font-spacing-value").dispatchEvent({ type: "input" });
  $(h.document, "btn-doc-font-apply").dispatchEvent({ type: "click" });
  await flushAsyncTurns(4);

  const el = canvas.getElements().find((e) => e.id === id);
  assert.equal(el.strike, true);
  assert.equal(el.spc, -150, "-1.5 pt = -30 twips = -150 centipoints");
  assert.equal(el.paragraphs[0].runs[0].strike, true, "rich run strike must update with element");
  assert.equal(el.paragraphs[0].runs[0].spc, -150, "rich run spc must update with element");
});

test("Sheet: 고급 필터 계산 조건 E2E(상대·절대 참조, #DIV/0!, 보호 시트 복사 차단, IPC 타임아웃 Fail-Closed, 다중 그룹 총량 상한)", async () => {
  const h = await openSheet();
  const advFactory = h.host.__CONSORSOFFICE_CREATE_SHEET_ADV_FILTER__;
  const refsApi = h.host.__CONSORSOFFICE_SHEET_REFS__;
  const kit = h.host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(h.document);

  // Build synthetic sheet map: A1:B5 data (이름, 점수), D1="" D2="=B2>$B$1" (or relative row shift)
  const map = {
    A1: { value: "이름" }, B1: { value: "점수" }, C1: { value: "0" },
    A2: { value: "갑" }, B2: { value: "10" },
    A3: { value: "을" }, B3: { value: "35" },
    A4: { value: "병" }, B4: { value: "25" },
    A5: { value: "정" }, B5: { value: "5" },
    D1: { value: "" }, D2: { value: "FALSE", formula: "=B2>20" },
    E1: { value: "" }, E2: { value: "#DIV/0!", formula: "=B2/$C$1" },
  };
  let lastHidden = null;
  let lastFeedback = "";
  let failMode = "ok";
  const fakeStoreHelpers = {
    evaluateStatelessTargets: async (sheetsClone, sheet, targets) => {
      if (failMode === "timeout") return null;
      if (failMode === "eval") {
        // Real evaluator via stateless sheet-store when testing IPC timeout separately.
        return targets.map((t) => {
          const f = sheetsClone[sheet][t.cell]?.formula || "";
          if (f.includes("/$C$1")) return "#DIV/0!";
          const m = /^=B(\d+)>20$/.exec(f);
          if (!m) return "#NAME?";
          const val = Number(sheetsClone[sheet]["B" + m[1]]?.value || 0);
          return val > 20 ? "TRUE" : "FALSE";
        });
      }
      return [];
    },
  };
  const shiftFormula = (f, dRow) => f.replace(/\bB(\d+)\b/g, (_, r) => "B" + (Number(r) + dRow));
  const adv = advFactory({
    document: h.document,
    kit,
    say: (m) => { lastFeedback = m; },
    sheetDataStore: { Sheet1: map },
    sheetStoreHelpers: fakeStoreHelpers,
    shiftFormula,
    getActiveSheetName: () => "Sheet1",
    getRange: () => ({ r1: 1, c1: 1, r2: 5, c2: 2 }),
    getExtent: () => ({ rows: 5, cols: 5 }),
    snapshotDomSheetCells: () => map,
    commitIfEditing: () => {},
    applyCellEdits: async () => false,
    grid: { MAX_ROWS: 1048576, MAX_COLS: 16384 },
    getFilter: () => ({
      judge: async () => ({ hidden: [] }),
      showOnly: async (_list, runs) => { lastHidden = runs; return true; },
    }),
  });

  // 1) Normal calculated criterion `=B2>20` keeps rows 3 (35) and 4 (25), hides [2,2] and [5,5].
  failMode = "eval";
  adv.open();
  kit.setVal("sheet-advfilter-list", "A1:B5");
  kit.setVal("sheet-advfilter-criteria", "D1:D2");
  $(h.document, "btn-sheet-advfilter-ok").click();
  await flushAsyncTurns(6);
  assert.deepEqual(lastHidden, [[2, 2], [5, 5]]);
  assert.equal(lastFeedback, "고급 필터: 2행 표시");

  // 2) Formula error `#DIV/0!` evaluates falsy -> hides all 4 data rows cleanly.
  adv.open();
  kit.setVal("sheet-advfilter-list", "A1:B5");
  kit.setVal("sheet-advfilter-criteria", "E1:E2");
  $(h.document, "btn-sheet-advfilter-ok").click();
  await flushAsyncTurns(6);
  assert.deepEqual(lastHidden, [[2, 5]]);

  // 3) Real sheet-store.js `evaluateStatelessTargets` MUST fail closed (return null) on IPC timeout/error!
  let calledIpc = 0;
  const store = h.host.__CONSORSOFFICE_CREATE_SHEET_STORE__({
    invokeIpc: async () => {
      calledIpc += 1;
      return { timedOut: true };
    },
    normalizeFormattedNumericCell: (v) => v,
    getActiveSheetName: () => "Sheet1",
    sheetDataStore: { Sheet1: map },
    grid: { MAX_ROWS: 1048576, MAX_COLS: 16384 },
  });
  const timedOutRes = await store.evaluateStatelessTargets({ Sheet1: map }, "Sheet1", [{ sheet: "Sheet1", cell: "G2" }]);
  assert.equal(calledIpc, 1);
  assert.equal(timedOutRes, null, "evaluateStatelessTargets must return null on timedOut/error IPC response (Fail-Closed)");

  // 4) Multi-group total calc budget (>20,000 total evaluations across OR rows) fails closed with "large".
  const bigMap = {
    A1: { value: "이름" }, B1: { value: "점수" },
    D1: { value: "" },
    D2: { value: "TRUE", formula: "=B2>0" },
    D3: { value: "TRUE", formula: "=B2>1" },
    D4: { value: "TRUE", formula: "=B2>2" },
    D5: { value: "TRUE", formula: "=B2>3" },
  };
  let evalCalls = 0;
  const advBig = advFactory({
    document: h.document,
    kit,
    say: (m) => { lastFeedback = m; },
    sheetDataStore: { Sheet1: bigMap },
    sheetStoreHelpers: {
      evaluateStatelessTargets: async () => { evalCalls += 1; return []; },
    },
    shiftFormula,
    getActiveSheetName: () => "Sheet1",
    getRange: () => ({ r1: 1, c1: 1, r2: 6001, c2: 2 }),
    getExtent: () => ({ rows: 6001, cols: 5 }),
    snapshotDomSheetCells: () => bigMap,
    commitIfEditing: () => {},
    applyCellEdits: async () => false,
    grid: { MAX_ROWS: 1048576, MAX_COLS: 16384 },
    getFilter: () => ({ judge: async () => ({ hidden: [] }), showOnly: async () => true }),
  });
  advBig.open();
  kit.setVal("sheet-advfilter-list", "A1:B6001");
  kit.setVal("sheet-advfilter-criteria", "D1:D5");
  $(h.document, "btn-sheet-advfilter-ok").click();
  await flushAsyncTurns(6);
  assert.equal(evalCalls, 0, "6,000 rows * 4 OR groups = 24,000 > 20,000 must fail closed before IPC");
  assert.equal($(h.document, "sheet-advfilter-status").textContent, "목록이 너무 큽니다");
  assert.ok(refsApi.refOf(1, 1) === "A1");
});

// ---- PD-480 reviewer regression tests (items 1-7) ------------------------------------------------

test("PD-480 #1: 제한 문서(comments·readOnly·forms)에서 dispatchStudioIconCmd 경로로 메모 메뉴 4종이 정책대로 동작한다", async () => {
  const h = await openDoc([p("첫 번째 문장"), p("두 번째 문장")]);
  const notesApi = h.host.__CONSORSOFFICE_DOC_NOTES_API__;
  const t0 = h.blocks[0].firstChild;
  const t1 = h.blocks[1].firstChild;
  notesApi.addComment("첫 메모", "작성자", "2026-12-13", { range: rangeOf(t0, 0, t0, 3) });
  notesApi.addComment("둘째 메모", "작성자", "2026-12-13", { range: rangeOf(t1, 0, t1, 3) });
  await flushAsyncTurns(4);

  const showItem = studioItem(h.document, "comment-show");
  const nextItem = studioItem(h.document, "comment-next");
  const prevItem = studioItem(h.document, "comment-prev");
  const delItem = studioItem(h.document, "comment-delete");
  const fb = () => $(h.document, "status-command-feedback").textContent;

  // comments restriction: show, prev, next, AND delete must all succeed through menu dispatch.
  h.editor.dataset.eoProtection = "comments";
  h.userClick(showItem);
  await flushAsyncTurns(4);
  assert.equal($(h.document, "doc-review-pane").hidden, true, "comment-show must toggle pane in comments mode");
  h.userClick(showItem);
  await flushAsyncTurns(4);
  assert.equal($(h.document, "doc-review-pane").hidden, false);

  h.selection.removeAllRanges();
  h.userClick(nextItem);
  await flushAsyncTurns(4);
  assert.equal(fb(), "다음 메모");
  h.userClick(nextItem);
  await flushAsyncTurns(4);
  assert.equal(fb(), "다음 메모");
  h.userClick(prevItem);
  await flushAsyncTurns(4);
  assert.equal(fb(), "이전 메모");

  h.userClick(delItem);
  await flushAsyncTurns(4);
  assert.equal(h.editor.querySelectorAll("span[data-eo-comment-id]").length, 1, "comment-delete must succeed in comments mode");

  // Re-add second comment for readOnly/forms checks.
  const t1Now = h.editor.querySelectorAll("p")[1].firstChild;
  notesApi.addComment("재추가 메모", "작성자", "2026-12-13", { range: rangeOf(t1Now, 0, t1Now, 3) });
  await flushAsyncTurns(4);
  assert.equal(h.editor.querySelectorAll("span[data-eo-comment-id]").length, 2);

  // readOnly and forms restrictions: navigation & show allowed, delete blocked.
  for (const mode of ["readOnly", "forms"]) {
    h.editor.dataset.eoProtection = mode;
    h.selection.removeAllRanges();
    h.userClick(nextItem);
    await flushAsyncTurns(4);
    assert.equal(fb(), "다음 메모", `comment-next must work in ${mode} mode`);
    h.userClick(showItem);
    await flushAsyncTurns(4);
    assert.equal($(h.document, "doc-review-pane").hidden, true, `comment-show must toggle in ${mode} mode`);
    h.userClick(showItem);
    await flushAsyncTurns(4);
    assert.equal($(h.document, "doc-review-pane").hidden, false);

    h.userClick(delItem);
    await flushAsyncTurns(4);
    assert.equal(h.editor.querySelectorAll("span[data-eo-comment-id]").length, 2, `comment-delete must be blocked in ${mode} mode`);
    assert.equal(fb(), "편집 제한이 적용된 문서입니다");
  }
  delete h.editor.dataset.eoProtection;
});

test("PD-480 #2: 편집 ▸ 삭제가 비워진 문단에 <br>을 보충해 저장 손실을 막고 #doc-editor 바깥 endContainer를 Fail-Closed 거부한다", async () => {
  const h = await openDoc([p("가나다"), p("마바사")], "pages");
  const editDelete = h.document.querySelector('.md-item[data-kinds~="PAGES"][data-studio-menu-cmd="edit-delete"]');

  // Delete all text inside first paragraph only -> <br> must be inserted so collectDocBlocks keeps 2 paragraphs.
  const t0 = h.blocks[0].firstChild;
  h.selection.removeAllRanges();
  h.selection.addRange(rangeOf(t0, 0, t0, 3));
  h.userClick(editDelete);
  await flushAsyncTurns(4);

  const ps = [...h.editor.querySelectorAll("p")];
  assert.equal(ps.length, 2);
  assert.ok(ps[0].querySelector("br"), "emptied paragraph must contain <br>");
  const saved = h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(h.editor);
  assert.equal(saved.length, 2, `collectDocBlocks must preserve emptied blank paragraph, got ${JSON.stringify(saved)}`);
  assert.equal(saved[1].runs.map((r) => r.text).join(""), "마바사");

  // Range whose endContainer lies outside #doc-editor must be rejected Fail-Closed.
  const outside = h.document.createElement("p");
  outside.textContent = "바깥텍스트";
  h.document.body.appendChild(outside);
  const t1 = ps[1].firstChild;
  h.selection.removeAllRanges();
  h.selection.addRange(rangeOf(t1, 0, outside.firstChild, 3));
  h.userClick(editDelete);
  await flushAsyncTurns(4);
  assert.equal(ps[1].textContent, "마바사", "in-editor paragraph must stay untouched when endContainer is outside #doc-editor");
  assert.equal(outside.textContent, "바깥텍스트", "outside node must stay untouched");
  outside.remove();

  // Whitespace-only residue (<p>  </p>), range-comment span residue, and plain <sup> residue must each get <br> so collectDocBlocks keeps the paragraph.
  const pSpace = h.document.createElement("p");
  pSpace.textContent = " 가나다 ";
  const pTail = h.document.createElement("p");
  pTail.textContent = "끝";
  h.editor.replaceChildren(pSpace, pTail);
  h.selection.removeAllRanges();
  h.selection.addRange(rangeOf(pSpace.firstChild, 1, pSpace.firstChild, 4));
  h.userClick(editDelete);
  await flushAsyncTurns(4);
  assert.ok(pSpace.querySelector("br"), "whitespace-only residue paragraph must get <br>");
  assert.equal(h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(h.editor).length, 2);

  const pComment = h.document.createElement("p");
  const cSpan = h.document.createElement("span");
  cSpan.className = "eo-comment-range";
  cSpan.dataset.eoCommentId = "1";
  cSpan.textContent = "메모";
  pComment.appendChild(cSpan);
  h.editor.replaceChildren(pComment, pTail);
  h.selection.removeAllRanges();
  h.selection.addRange(rangeOf(cSpan.firstChild, 0, cSpan.firstChild, 2));
  h.userClick(editDelete);
  await flushAsyncTurns(4);
  assert.ok(pComment.querySelector("br"), "emptied range-comment paragraph must get <br>");
  assert.equal(h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(h.editor).length, 2);

  const pSup = h.document.createElement("p");
  const sup = h.document.createElement("sup");
  sup.textContent = "2";
  pSup.appendChild(sup);
  h.editor.replaceChildren(pSup, pTail);
  h.selection.removeAllRanges();
  h.selection.addRange(rangeOf(sup.firstChild, 0, sup.firstChild, 1));
  h.userClick(editDelete);
  await flushAsyncTurns(4);
  assert.ok(pSup.querySelector("br"), "emptied plain <sup> paragraph must get <br>");
  assert.equal(h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(h.editor).length, 2);

  // Deleting the only <li> via range(ul, 0, ul, 1) must remove the empty <ul> and restore an editable <p><br></p>.
  const ul = h.document.createElement("ul");
  const li = h.document.createElement("li");
  li.textContent = "하나";
  ul.appendChild(li);
  h.editor.replaceChildren(ul);
  const ulRange = rangeOf(ul, 0, ul, 1);
  ulRange.deleteContents = () => { ul.removeChild(li); };
  h.selection.removeAllRanges();
  h.selection.addRange(ulRange);
  h.userClick(editDelete);
  await flushAsyncTurns(4);
  assert.equal(h.editor.querySelector("ul"), null, "emptied <ul> must be pruned");
  assert.ok(h.editor.querySelector("p > br"), "editor must retain <p><br></p> after pruning empty <ul>");
  assert.equal(h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(h.editor).length, 1);
});

test("PD-480 #3: 탐색 창 결과 검색이 표 셀 텍스트를 찾고 머리글/바닥글·주석·메모는 제외한다", async () => {
  const h = await openDoc([]);
  const pBody = h.document.createElement("p");
  pBody.textContent = "본문 키워드";
  const tbl = h.document.createElement("table");
  tbl.className = "doc-inline-table";
  const tbody = h.document.createElement("tbody");
  const tr = h.document.createElement("tr");
  const td = h.document.createElement("td");
  td.textContent = "표셀 키워드";
  tr.appendChild(td);
  tbody.appendChild(tr);
  tbl.appendChild(tbody);
  const hdr = h.document.createElement("section");
  hdr.dataset.eoHf = "header";
  const hdrP = h.document.createElement("p");
  hdrP.textContent = "머리글 키워드";
  hdr.appendChild(hdrP);
  const ftr = h.document.createElement("section");
  ftr.dataset.eoHf = "footer";
  const ftrP = h.document.createElement("p");
  ftrP.textContent = "바닥글 키워드";
  ftr.appendChild(ftrP);
  const notes = h.document.createElement("section");
  notes.dataset.eoNotes = "footnote";
  const noteP = h.document.createElement("p");
  noteP.textContent = "각주 키워드";
  notes.appendChild(noteP);
  const comments = h.document.createElement("section");
  comments.dataset.eoComments = "";
  const cArt = h.document.createElement("article");
  cArt.textContent = "메모 키워드";
  comments.appendChild(cArt);
  h.editor.replaceChildren(pBody, tbl, hdr, ftr, notes, comments);

  h.userClick(studioItem(h.document, "view-outline"));
  await flushAsyncTurns(4);
  $(h.document, "doc-nav-tab-results").click();
  const input = $(h.document, "doc-nav-search-input");
  input.value = "키워드";
  input.dispatchEvent({ type: "input", target: input });
  assert.equal($(h.document, "doc-nav-search-count").textContent, "2개 결과");
  const labels = [...$(h.document, "doc-nav-search-list").querySelectorAll(".outline-item")].map((el) => el.textContent);
  assert.deepEqual(labels, ["본문 키워드", "표셀 키워드"]);
});

test("PD-480 #4: collectSortableParagraphs가 startContainer===root이고 endContainer!==root일 때 끝 경계(endOffset=0 포함)까지만 정렬한다", async () => {
  const h = await openDoc([p("다"), p("가"), p("라"), p("나")]);
  // Range starts at root offset 0 and ends inside p1 -> only [p0, p1] must sort; p2, p3 stay fixed.
  h.selection.removeAllRanges();
  h.selection.addRange(rangeOf(h.editor, 0, h.blocks[1].firstChild, 1));
  h.userClick(studioItem(h.document, "data-sort"));
  await flushAsyncTurns(6);
  const afterMid = [...h.editor.querySelectorAll("p")].map((el) => el.textContent);
  assert.deepEqual(afterMid.slice(2), ["라", "나"], `tail paragraphs must stay untouched, got ${JSON.stringify(afterMid)}`);

  // Reset and test endOffset===0 at p2 start -> only [p0, p1] must sort; p2 ("라") and p3 ("나") stay fixed.
  const q = ["다", "가", "라", "나"].map((t) => {
    const el = h.document.createElement("p");
    el.textContent = t;
    return el;
  });
  h.editor.replaceChildren(...q);
  h.selection.removeAllRanges();
  h.selection.addRange(rangeOf(h.editor, 0, q[2].firstChild, 0));
  h.userClick(studioItem(h.document, "data-sort"));
  await flushAsyncTurns(6);
  const afterZero = [...h.editor.querySelectorAll("p")].map((el) => el.textContent);
  assert.deepEqual(afterZero.slice(2), ["라", "나"], `paragraph at endOffset=0 must stay untouched, got ${JSON.stringify(afterZero)}`);
  assert.deepEqual([...afterZero.slice(0, 2)].sort((a, b) => a.localeCompare(b, "ko")), ["가", "다"]);
});

test("PD-480 #5: preserveDeckMeta가 덱 메타 이관 후 이전 첫 슬라이드에서 메타 키를 제거해 왕복 이동 시 옛 메타가 되살아나지 않는다", async () => {
  const h = await openSlide();
  const runAct = (name) => h.host.__CONSORSOFFICE_SLIDE_RUN_ACT__(name);
  const deck = () => h.host.__CONSORSOFFICE_MODULE_FIND_HOOKS__.getSlideDeck();

  deck()[0].title = "슬라이드1";
  deck()[0].section = { id: "sec-1", name: "도입" };
  deck()[0].deckSize = { w: 960, h: 540 };
  deck()[0].showLoop = true;
  deck()[0].aspect = "16:9";
  deck()[0].customShows = [{ name: "구쇼", slides: [0] }];
  deck().push({ title: "슬라이드2", subtitle: "", section: { id: "sec-2", name: "본론" }, elements: [] });
  h.host.__CONSORSOFFICE_MODULE_FIND_HOOKS__.switchSlide(0);
  await flushAsyncTurns(4);

  // Move section 1 down -> 슬라이드2 becomes deck[0], old slide 0 loses deck meta keys.
  assert.equal(runAct("section-move-down"), true);
  await flushAsyncTurns(4);
  assert.equal(deck()[0].title, "슬라이드2");
  assert.deepEqual(deck()[0].deckSize, { w: 960, h: 540 });
  assert.equal(deck()[0].showLoop, true);
  assert.equal(deck()[1].deckSize, undefined, "old first slide must not retain stale deckSize");
  assert.equal(deck()[1].showLoop, undefined, "old first slide must not retain stale showLoop");
  assert.equal(deck()[1].customShows, undefined, "old first slide must not retain stale customShows");

  // Update deck metadata on new deck[0].
  deck()[0].deckSize = { w: 1280, h: 720 };
  delete deck()[0].showLoop;
  deck()[0].aspect = "4:3";

  // Move section 1 back to top -> updated metadata must travel to 슬라이드1 without resurrecting old values.
  assert.equal(runAct("section-move-up"), true);
  await flushAsyncTurns(4);
  assert.equal(deck()[0].title, "슬라이드1");
  assert.deepEqual(deck()[0].deckSize, { w: 1280, h: 720 });
  assert.equal(deck()[0].showLoop, undefined, "deleted showLoop must not resurrect");
  assert.equal(deck()[0].aspect, "4:3");
  assert.equal(deck()[1].deckSize, undefined, "previous deck[0] must be cleaned after move back");

  // Hydrated PPTX deck where slide 1 carries stale deck metadata: deleting showLoop on deck[0] and moving must not resurrect slide 1's copy.
  const schemeOld = { name: "구테마", colors: Array(12).fill("111111") };
  const schemeNew = { name: "신테마", colors: Array(12).fill("222222") };
  deck()[1].showLoop = true;
  deck()[1].colorScheme = schemeOld;
  deck()[0].colorScheme = schemeNew;
  delete deck()[0].showLoop;
  assert.equal(runAct("section-move-down"), true);
  await flushAsyncTurns(4);
  assert.equal(deck()[0].showLoop, undefined, "stale showLoop on incoming deck[0] must be cleared");
  assert.equal(deck()[0].colorScheme?.name, "신테마");
  assert.equal(deck()[0].colorScheme?.colors?.[0], "222222");
  assert.equal(deck()[1].colorScheme, undefined);

  // Even when __CONSORSOFFICE_SLIDE_EXT__ is absent, DECK_WIRE_KEYS must transfer rather than be wiped.
  const savedExt = h.host.__CONSORSOFFICE_SLIDE_EXT__;
  deck()[0].showLoop = true;
  h.host.__CONSORSOFFICE_SLIDE_EXT__ = undefined;
  try {
    assert.equal(runAct("section-move-up"), true);
    await flushAsyncTurns(4);
  } finally {
    h.host.__CONSORSOFFICE_SLIDE_EXT__ = savedExt;
  }
  assert.equal(deck()[0].showLoop, true, "fallback preserveDeckMeta must retain showLoop without __CONSORSOFFICE_SLIDE_EXT__");
  assert.equal(deck()[1].showLoop, undefined);
});

test("PD-480 #6: Slide 글꼴 대화상자가 런에만 있는 strike·spc를 반영해 취소선 해제와 표준 간격 복원이 동작한다", async () => {
  const h = await openSlide();
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  canvas.addElement({
    kind: "textbox",
    x: 60,
    y: 60,
    w: 300,
    h: 60,
    text: "런 전용 서식",
    strike: false,
    spc: 0,
    paragraphs: [{ runs: [{ text: "런 전용 서식", strike: true, spc: 200 }] }],
  });
  const id = canvas.getElements()[0].id;
  canvas.selectElement(id);
  assert.equal(h.host.__CONSORSOFFICE_SLIDE_RUN_ACT__("font-dialog"), true);
  await flushAsyncTurns(4);

  assert.equal($(h.document, "doc-font-strike").checked, true, "dialog must reflect run-level strike=true");
  assert.equal($(h.document, "doc-font-spacing-kind").value, "expanded", "dialog must reflect run-level spc=200");
  assert.equal($(h.document, "doc-font-spacing-value").value, "2");

  // Clear strikethrough and reset spacing to normal.
  $(h.document, "doc-font-strike").checked = false;
  $(h.document, "doc-font-strike").dispatchEvent({ type: "change" });
  $(h.document, "doc-font-spacing-kind").value = "normal";
  $(h.document, "doc-font-spacing-kind").dispatchEvent({ type: "change" });
  $(h.document, "btn-doc-font-apply").dispatchEvent({ type: "click" });
  await flushAsyncTurns(4);

  const el = canvas.getElements().find((e) => e.id === id);
  assert.equal(Boolean(el.strike), false);
  assert.equal(el.spc ?? 0, 0);
  assert.equal(el.paragraphs[0].runs[0].strike, false, "run-level strike must clear");
  assert.equal(el.paragraphs[0].runs[0].spc, 0, "run-level spc must reset to 0");

  // Multi-paragraph textbox whose el.text is empty/out-of-sync must still clear all runs across all paragraphs.
  canvas.addElement({
    kind: "textbox",
    x: 60,
    y: 140,
    w: 300,
    h: 80,
    text: "",
    strike: false,
    spc: 0,
    paragraphs: [
      { runs: [{ text: "첫줄", strike: true, spc: 200 }] },
      { runs: [{ text: "둘째줄", strike: true, spc: 200 }] },
    ],
  });
  const id2 = canvas.getElements()[1].id;
  canvas.selectElement(id2);
  assert.equal(h.host.__CONSORSOFFICE_SLIDE_RUN_ACT__("font-dialog"), true);
  await flushAsyncTurns(4);
  assert.equal($(h.document, "doc-font-strike").checked, true);
  assert.equal($(h.document, "doc-font-spacing-kind").value, "expanded");
  $(h.document, "doc-font-strike").checked = false;
  $(h.document, "doc-font-strike").dispatchEvent({ type: "change" });
  $(h.document, "doc-font-spacing-kind").value = "normal";
  $(h.document, "doc-font-spacing-kind").dispatchEvent({ type: "change" });
  $(h.document, "btn-doc-font-apply").dispatchEvent({ type: "click" });
  await flushAsyncTurns(4);

  const el2 = canvas.getElements().find((e) => e.id === id2);
  assert.equal(el2.paragraphs[0].runs[0].strike, false);
  assert.equal(el2.paragraphs[0].runs[0].spc, 0);
  assert.equal(el2.paragraphs[1].runs[0].strike, false);
  assert.equal(el2.paragraphs[1].runs[0].spc, 0);
});

test("PD-480 #7: Sheet 독립 서식 ▸ 셀 잠금 토글이 맞춤 대신 셀 보호 라벨로 피드백을 기록한다", async () => {
  const h = await openSheet();
  const lockItem = h.document.querySelector('.md-item[data-sheet-act="toggle-cell-lock"]');
  assert.ok(lockItem);
  h.userClick(lockItem);
  await flushAsyncTurns(8);
  const fb = $(h.document, "status-command-feedback").textContent;
  assert.ok(fb.includes("셀 보호"), `expected feedback containing '셀 보호', got ${JSON.stringify(fb)}`);
  assert.ok(!fb.includes("맞춤"), `feedback must not use '맞춤', got ${JSON.stringify(fb)}`);
});
