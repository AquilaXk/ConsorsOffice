import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    clear: () => map.clear(),
  };
}

function createMockShell(overrides = {}) {
  const calls = [];
  const commands = {};
  for (const name of [
    "open_document_window",
    "open_file_in_new_window",
    "take_pending_open",
    "report_window_state",
    "close_current_window",
    "list_recent_documents",
    "clear_recent_documents",
    "open_recent_document",
    "list_user_templates",
    "read_user_template",
    "list_recovery_snapshots",
    "get_update_notice",
    "report_menu_state",
    "abandon_tracked_open",
  ]) {
    commands[name] = (args) => {
      calls.push({ cmd: name, args });
      if (Object.hasOwn(overrides, name)) {
        const handler = overrides[name];
        return typeof handler === "function" ? handler(args) : handler;
      }
      if (name === "list_recent_documents" || name === "list_user_templates" || name === "list_recovery_snapshots") return [];
      if (name === "get_update_notice") return { enabled: false, status: "idle" };
      if (name === "open_document_window" || name === "open_recent_document") return { status: "opened" };
      if (name === "open_file_in_new_window") return { status: "cancelled" };
      return null;
    };
  }
  return {
    calls,
    named: (cmd) => calls.filter((c) => c.cmd === cmd),
    commands,
  };
}

async function openStartWindow(shellOverrides = {}, extraEnv = {}) {
  const shell = createMockShell(shellOverrides);
  const localStorage = extraEnv.localStorage || createMemoryStorage();
  const harness = await createWorkspaceHarness({
    search: "?module=START&win=home-test",
    shellCommands: shell.commands,
    localStorage,
  });
  await flushAsyncTurns(16);
  return { ...harness, shell, localStorage };
}

test("home screen renders extension rail, local sidebar nav, and excludes removed commercial elements", async () => {
  const { document } = await openStartWindow();
  const screen = document.getElementById("home-screen");
  assert.ok(screen && !screen.hidden);

  // Rail has template trigger + all 9 supported document kinds in canonical order
  const railTemplate = screen.querySelector('.home-hero .home-action[data-home-nav="templates"]');
  assert.ok(railTemplate, "left rail has 템플릿 button");
  const railKinds = [...screen.querySelectorAll(".home-hero .home-action[data-window-new]")].map(
    (b) => b.dataset.windowNew,
  );
  assert.deepEqual(railKinds, ["DOC", "PAGES", "HWP", "SHEET", "SLIDE", "BASE", "BOARD", "PDF", "CONV"]);

  // Sidebar items are local-only and functional
  const navLabels = [...screen.querySelectorAll(".home-nav .home-nav-label")].map((el) => el.textContent.trim());
  assert.deepEqual(navLabels, ["홈", "내 컴퓨터", "최근 문서", "중요 문서", "휴지통"]);

  // None of the removed commercial elements exist anywhere on the home screen
  const allText = screen.textContent;
  for (const banned of ["NOVA", "크레딧", "무료 사용하기", "업그레이드", "드라이브", "공유 문서"]) {
    assert.equal(allText.includes(banned), false, `home screen must not contain ${banned}`);
  }
});

test("recent documents sort by modifiedAt, name, and kind, and toggle list/grid views", async () => {
  const entries = [
    { id: "id-sheet-1", name: "다_예산.xlsx", kind: "SHEET", modifiedAt: Date.UTC(2026, 10, 1, 9, 0) },
    { id: "id-doc-2", name: "가_보고서.docx", kind: "DOC", modifiedAt: Date.UTC(2026, 11, 15, 14, 30) },
    { id: "id-hwp-3", name: "나_계획.hwp", kind: "HWP", modifiedAt: Date.UTC(2026, 9, 10, 8, 15) },
  ];
  const { document, userClick } = await openStartWindow({
    list_recent_documents: () => entries,
  });

  const ids = () => [...document.querySelectorAll("#home-screen .home-recent-card[data-recent-id]")].map((b) => b.dataset.recentId);
  const track = document.querySelector("#home-screen .home-recent-track");

  // Default: list view, sorted by modifiedAt descending
  assert.equal(track.dataset.view, "list");
  assert.deepEqual(ids(), ["id-doc-2", "id-sheet-1", "id-hwp-3"]);

  // Dates are formatted without NaN
  const dates = [...document.querySelectorAll("#home-screen .home-recent-date")].map((d) => d.textContent);
  assert.equal(dates.length, 3);
  for (const dt of dates) {
    assert.match(dt, /^\d{4}\/\d{2}\/\d{2} (?:오전|오후) \d{1,2}:\d{2}$/);
  }

  // Click 수정 날짜 again -> ascending
  userClick(document.querySelector('[data-home-sort="modifiedAt"]'));
  assert.deepEqual(ids(), ["id-hwp-3", "id-sheet-1", "id-doc-2"]);

  // Click 이름 -> ascending, then descending
  userClick(document.querySelector('[data-home-sort="name"]'));
  assert.deepEqual(ids(), ["id-doc-2", "id-hwp-3", "id-sheet-1"]);
  userClick(document.querySelector('[data-home-sort="name"]'));
  assert.deepEqual(ids(), ["id-sheet-1", "id-hwp-3", "id-doc-2"]);

  // Click 형식 -> ascending (문서 < 스프레드시트 < 한글 문서)
  userClick(document.querySelector('[data-home-sort="kind"]'));
  assert.deepEqual(ids(), ["id-doc-2", "id-sheet-1", "id-hwp-3"]);

  // Toggle grid view and back to list view
  userClick(document.querySelector('[data-home-view="grid"]'));
  assert.equal(track.dataset.view, "grid");
  assert.equal(document.querySelector('[data-home-view="grid"]').getAttribute("aria-pressed"), "true");
  assert.equal(document.querySelector('[data-home-view="list"]').getAttribute("aria-pressed"), "false");

  userClick(document.querySelector('[data-home-view="list"]'));
  assert.equal(track.dataset.view, "list");
});

test("favorites (중요 문서) and trash (휴지통) persist locally, filter, restore, and empty cleanly", async () => {
  const entries = [
    { id: "rec-a", name: "계약서.docx", kind: "DOC", modifiedAt: Date.UTC(2026, 11, 10, 10, 0) },
    { id: "rec-b", name: "매출.xlsx", kind: "SHEET", modifiedAt: Date.UTC(2026, 11, 9, 10, 0) },
  ];
  const storage = createMemoryStorage();
  const { document, userClick } = await openStartWindow(
    { list_recent_documents: () => entries },
    { localStorage: storage },
  );
  const ids = () => [...document.querySelectorAll("#home-screen .home-recent-card[data-recent-id]")].map((b) => b.dataset.recentId);

  // Star rec-b and switch to 중요 문서
  userClick(document.querySelector('[data-recent-star="rec-b"]'));
  userClick(document.querySelector('[data-home-nav="starred"]'));
  assert.equal(document.querySelector(".home-section-title").textContent, "중요 문서");
  assert.deepEqual(ids(), ["rec-b"]);
  assert.deepEqual(JSON.parse(storage.getItem("consorsoffice.home.favorites.v1")), ["rec-b"]);

  // Switch back to 홈 and move rec-a to 휴지통
  userClick(document.querySelector('[data-home-nav="home"]'));
  userClick(document.querySelector('[data-recent-trash="rec-a"]'));
  assert.deepEqual(ids(), ["rec-b"]);

  // Open 휴지통, see rec-a, restore it
  userClick(document.querySelector('[data-home-nav="trash"]'));
  assert.equal(document.querySelector(".home-section-title").textContent, "휴지통");
  assert.deepEqual(ids(), ["rec-a"]);
  assert.equal(document.querySelector('[data-home-trash-empty="true"]').hidden, false);

  userClick(document.querySelector('[data-recent-restore="rec-a"]'));
  assert.deepEqual(ids(), []);
  userClick(document.querySelector('[data-home-nav="home"]'));
  assert.deepEqual(ids(), ["rec-a", "rec-b"]);

  // Move both to trash and empty trash
  userClick(document.querySelector('[data-recent-trash="rec-a"]'));
  userClick(document.querySelector('[data-home-nav="trash"]'));
  userClick(document.querySelector('[data-home-trash-empty="true"]'));
  assert.deepEqual(ids(), []);
});

test("templates card, 더보기(+) gallery, category filter, search, and user templates all work", async () => {
  const { document, shell, localStorage, userClick } = await openStartWindow({
    list_user_templates: () => [
      { id: "0123456789abcdef", name: "회사 공문 양식", format: "template", bytes: 1024, updatedAt: Date.now() },
    ],
  });

  // Home templates card shows 5 featured templates + 더보기(+)
  const featured = document.querySelectorAll(".home-templates-strip .home-tpl-item");
  assert.equal(featured.length, 5);
  const moreBtn = document.querySelector('[data-home-tpl-more="true"]');
  assert.ok(moreBtn);
  assert.equal(document.querySelector(".home-templates-gallery").hidden, true);

  // Clicking 더보기(+) opens the full gallery and loads user templates
  userClick(moreBtn);
  await flushAsyncTurns(10);
  assert.equal(document.querySelector(".home-templates-gallery").hidden, false);
  assert.equal(document.querySelector(".home-recent").hidden, true);
  assert.equal(document.querySelector(".home-templates").hidden, true);

  const galleryCards = () => [...document.querySelectorAll(".home-tpl-grid .home-tpl-gallery-card")];
  assert.equal(galleryCards().length, 13, "12 built-in + 1 user template");

  // Category filter: 스프레드시트
  userClick(document.querySelector('[data-tpl-category="SHEET"]'));
  assert.equal(galleryCards().length, 3);
  assert.ok(galleryCards().every((c) => c.dataset.kind === "SHEET"));

  // Category filter: 나의 템플릿
  userClick(document.querySelector('[data-tpl-category="USER"]'));
  assert.equal(galleryCards().length, 1);
  assert.equal(galleryCards()[0].dataset.homeTemplate, "user:0123456789abcdef");

  // Back to all and search
  userClick(document.querySelector('[data-tpl-category="all"]'));
  const search = document.querySelector(".home-tpl-search");
  search.value = "마케팅";
  search.dispatchEvent({ type: "input", target: search, bubbles: true });
  assert.equal(galleryCards().length, 1);
  assert.equal(galleryCards()[0].dataset.homeTemplate, "slide:marketing");

  // Clicking a template queues pending template and spawns a SLIDE window
  userClick(galleryCards()[0]);
  await flushAsyncTurns(10);
  const queued = JSON.parse(localStorage.getItem("consorsoffice.pending-template.v1"));
  assert.equal(queued.id, "slide:marketing");
  assert.equal(queued.kind, "SLIDE");
  assert.deepEqual(shell.named("open_document_window")[0].args, { kind: "SLIDE" });

  // Back button returns to Home
  userClick(document.querySelector('[data-home-tpl-back="true"]'));
  assert.equal(document.querySelector(".home-templates-gallery").hidden, true);
  assert.equal(document.querySelector(".home-recent").hidden, false);
  assert.equal(document.querySelector(".home-templates").hidden, false);
});

test("pending templates apply real content on new DOC, SHEET, and SLIDE windows and fail closed on bad data", async () => {
  // 1. DOC template handoff
  const docStorage = createMemoryStorage();
  docStorage.setItem(
    "consorsoffice.pending-template.v1",
    JSON.stringify({ id: "doc:report", kind: "DOC", ts: Date.now() }),
  );
  const docWin = await createWorkspaceHarness({
    search: "?module=DOC&win=tpl-doc",
    shellCommands: createMockShell().commands,
    localStorage: docStorage,
  });
  await flushAsyncTurns(16);
  assert.equal(docStorage.getItem("consorsoffice.pending-template.v1"), null, "pending template is consumed once");
  assert.ok(docWin.document.getElementById("doc-editor").textContent.includes("업무 추진 보고서"));

  // 2. SHEET template handoff
  const sheetStorage = createMemoryStorage();
  sheetStorage.setItem(
    "consorsoffice.pending-template.v1",
    JSON.stringify({ id: "sheet:budget", kind: "SHEET", ts: Date.now() }),
  );
  const sheetWin = await createWorkspaceHarness({
    search: "?module=SHEET&win=tpl-sheet",
    shellCommands: createMockShell().commands,
    localStorage: sheetStorage,
  });
  await flushAsyncTurns(16);
  const snapSheet = sheetWin.host.__CONSORSOFFICE_CAPTURE_SNAPSHOT__(false);
  assert.equal(snapSheet.sheets.Sheet1.A1.value, "항목");
  assert.equal(snapSheet.sheets.Sheet1.F2.formula, "=SUM(B2:E2)");
  assert.equal(snapSheet.sheets.Sheet1.F2.value, "50000");

  // 3. SLIDE template handoff
  const slideStorage = createMemoryStorage();
  slideStorage.setItem(
    "consorsoffice.pending-template.v1",
    JSON.stringify({ id: "slide:marketing", kind: "SLIDE", ts: Date.now() }),
  );
  const slideWin = await createWorkspaceHarness({
    search: "?module=SLIDE&win=tpl-slide",
    shellCommands: createMockShell().commands,
    localStorage: slideStorage,
  });
  await flushAsyncTurns(16);
  const snapSlide = slideWin.host.__CONSORSOFFICE_CAPTURE_SNAPSHOT__(false);
  assert.equal(snapSlide.slides.length, 3);
  assert.equal(snapSlide.slides[0].title, "브랜드 마케팅 제안서");

  // 4. Fail-closed on expired / corrupt storage
  const badStorage = createMemoryStorage();
  badStorage.setItem("consorsoffice.pending-template.v1", "{corrupt");
  badStorage.setItem("consorsoffice.home.favorites.v1", JSON.stringify(["../evil", "good_id-1"]));
  badStorage.setItem("consorsoffice.home.trash.v1", "{bad");
  const safeStart = await openStartWindow(
    { list_recent_documents: () => [{ id: "good_id-1", name: "안전.docx", kind: "DOC", modifiedAt: "invalid-date" }] },
    { localStorage: badStorage },
  );
  assert.equal(safeStart.document.querySelectorAll(".home-recent-date").length, 0, "invalid modifiedAt produces no NaN date");
  assert.equal(
    safeStart.document.querySelector('[data-recent-star="good_id-1"]').getAttribute("aria-pressed"),
    "true",
    "valid favorite id survives while invalid id is dropped",
  );
});
