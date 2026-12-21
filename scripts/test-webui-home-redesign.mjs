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

  // Star rec-a, move to trash, and empty trash -> must NOT reappear in home, recent, starred, or after reload
  userClick(document.querySelector('[data-recent-star="rec-a"]'));
  userClick(document.querySelector('[data-recent-trash="rec-a"]'));
  userClick(document.querySelector('[data-home-nav="trash"]'));
  userClick(document.querySelector('[data-home-trash-empty="true"]'));
  assert.deepEqual(ids(), []);
  assert.equal(document.querySelector(".home-empty-state").hidden, false);

  userClick(document.querySelector('[data-home-nav="home"]'));
  assert.deepEqual(ids(), ["rec-b"], "emptied item must not reappear in 홈");
  userClick(document.querySelector('[data-home-nav="recent"]'));
  assert.deepEqual(ids(), ["rec-b"], "emptied item must not reappear in 최근 문서");
  userClick(document.querySelector('[data-home-nav="starred"]'));
  assert.deepEqual(ids(), ["rec-b"], "emptied item must be removed from 중요 문서");
  assert.deepEqual(JSON.parse(storage.getItem("consorsoffice.home.dismissed.v1")), {
    "rec-a": { modifiedAt: entries[0].modifiedAt, openedAt: 0, ahead: [] },
  });

  // Reload start window with persisted storage -> rec-a stays dismissed, and per-item purge removes rec-b
  const reloaded = await openStartWindow(
    { list_recent_documents: () => entries },
    { localStorage: storage },
  );
  const reloadedIds = () =>
    [...reloaded.document.querySelectorAll("#home-screen .home-recent-card[data-recent-id]")].map((b) => b.dataset.recentId);
  assert.deepEqual(reloadedIds(), ["rec-b"]);
  reloaded.userClick(reloaded.document.querySelector('[data-recent-trash="rec-b"]'));
  reloaded.userClick(reloaded.document.querySelector('[data-home-nav="trash"]'));
  reloaded.userClick(reloaded.document.querySelector('[data-recent-purge="rec-b"]'));
  reloaded.userClick(reloaded.document.querySelector('[data-home-nav="home"]'));
  assert.deepEqual(reloadedIds(), []);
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
  assert.equal(Array.isArray(queued), true);
  assert.equal(queued[0].id, "slide:marketing");
  assert.equal(queued[0].kind, "SLIDE");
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
  assert.equal(snapSheet.sheets.Sheet1.A1.style.fontWeight, "600");
  assert.equal(snapSheet.sheets.Sheet1.F2.formula, "=SUM(B2:E2)");
  assert.equal(snapSheet.sheets.Sheet1.F2.value, "50000");
  assert.deepEqual(Object.keys(snapSheet.sheetRowCounts), ["Sheet1"]);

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

  // 4. PAGES built-in template handoff starts clean (no dirty close prompt)
  const pagesStorage = createMemoryStorage();
  const pagesShell = createMockShell({ confirm_close: () => "cancel" });
  pagesStorage.setItem(
    "consorsoffice.pending-template.v1",
    JSON.stringify([{ id: "pages:report", kind: "PAGES", ts: Date.now() }]),
  );
  const pagesWin = await createWorkspaceHarness({
    search: "?module=DOC&flavor=pages&win=tpl-pages",
    shellCommands: pagesShell.commands,
    localStorage: pagesStorage,
  });
  await flushAsyncTurns(16);
  assert.equal(pagesStorage.getItem("consorsoffice.pending-template.v1"), null);
  assert.ok(pagesWin.document.getElementById("doc-editor").textContent.includes("업무 추진 보고서"));
  await pagesWin.host.__CONSORSOFFICE_CLOSE_REQUEST__();
  assert.equal(pagesShell.named("confirm_close").length, 0, "freshly applied template starts clean");
  assert.equal(pagesShell.named("close_current_window").length, 1);

  // 5. Fail-closed on expired / corrupt storage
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

test("template queue isolates unmatched modules, cancels failed launches, and applies user templates", async () => {
  const sharedStorage = createMemoryStorage();
  const start = await openStartWindow({}, { localStorage: sharedStorage });

  // Rapidly click two different templates: SLIDE then DOC
  start.userClick(start.document.querySelector('[data-home-template="slide:marketing"]'));
  start.userClick(start.document.querySelector('[data-home-template="doc:report"]'));
  await flushAsyncTurns(10);

  // Opening an unrelated SHEET window must NOT consume either queued template
  const sheetWin = await createWorkspaceHarness({
    search: "?module=SHEET&win=unrelated-sheet",
    shellCommands: createMockShell().commands,
    localStorage: sharedStorage,
  });
  await flushAsyncTurns(16);
  assert.equal(sheetWin.host.__CONSORSOFFICE_CAPTURE_SNAPSHOT__(false).sheets.Sheet1.A1?.value || "", "");
  assert.equal(JSON.parse(sharedStorage.getItem("consorsoffice.pending-template.v1")).length, 2);

  // Opening DOC consumes only doc:report and leaves slide:marketing intact
  const docShell = createMockShell({ confirm_close: () => "cancel" });
  const docWin = await createWorkspaceHarness({
    search: "?module=DOC&win=queued-doc",
    shellCommands: docShell.commands,
    localStorage: sharedStorage,
  });
  await flushAsyncTurns(16);
  assert.ok(docWin.document.getElementById("doc-editor").textContent.includes("업무 추진 보고서"));
  assert.equal(JSON.parse(sharedStorage.getItem("consorsoffice.pending-template.v1")).length, 1);
  await docWin.host.__CONSORSOFFICE_CLOSE_REQUEST__();
  assert.equal(docShell.named("confirm_close").length, 0);

  // Opening SLIDE consumes slide:marketing and clears the storage key
  const slideWin = await createWorkspaceHarness({
    search: "?module=SLIDE&win=queued-slide",
    shellCommands: createMockShell().commands,
    localStorage: sharedStorage,
  });
  await flushAsyncTurns(16);
  assert.equal(slideWin.host.__CONSORSOFFICE_CAPTURE_SNAPSHOT__(false).slides[0].title, "브랜드 마케팅 제안서");
  assert.equal(sharedStorage.getItem("consorsoffice.pending-template.v1"), null);

  // Failed window spawn cancels its queued template entry
  const failStorage = createMemoryStorage();
  const failStart = await openStartWindow(
    {
      open_document_window: () => {
        throw new Error("spawn refused");
      },
    },
    { localStorage: failStorage },
  );
  failStart.userClick(failStart.document.querySelector('[data-home-template="doc:report"]'));
  await flushAsyncTurns(10);
  assert.equal(failStorage.getItem("consorsoffice.pending-template.v1"), null, "failed spawn cleans up pending template");

  // User template handoff reads from user template store and opens bytes
  const userStorage = createMemoryStorage();
  userStorage.setItem(
    "consorsoffice.pending-template.v1",
    JSON.stringify([{ id: "user:0123456789abcdef", userTemplateId: "0123456789abcdef", kind: "DOC", ts: Date.now() }]),
  );
  const userShell = createMockShell({
    read_user_template: ({ id }) => ({
      id,
      name: "사내 메모",
      format: "dotx",
      fileName: "사내 메모.txt",
      base64: Buffer.from("사용자 템플릿 본문", "utf8").toString("base64"),
    }),
  });
  const userWin = await createWorkspaceHarness({
    search: "?module=DOC&win=user-tpl",
    shellCommands: userShell.commands,
    localStorage: userStorage,
  });
  await flushAsyncTurns(16);
  assert.equal(userShell.named("read_user_template").length, 1);
  assert.equal(userStorage.getItem("consorsoffice.pending-template.v1"), null);
});

test("home screen preserves category tab focus, handles Escape, shows empty states, and sorts NaN dates safely", async () => {
  const entries = [
    { id: "nan-1", name: "가.docx", kind: "DOC", modifiedAt: Number.NaN },
    { id: "ok-2", name: "나.docx", kind: "DOC", modifiedAt: Date.UTC(2026, 11, 1, 10, 0) },
    { id: "nan-3", name: "다.docx", kind: "DOC", modifiedAt: undefined },
  ];
  const { document, userClick } = await openStartWindow({
    list_recent_documents: () => entries,
  });
  const ids = () => [...document.querySelectorAll("#home-screen .home-recent-card[data-recent-id]")].map((b) => b.dataset.recentId);
  assert.deepEqual(ids(), ["ok-2", "nan-1", "nan-3"]);

  // Empty 중요 문서 shows message, while empty 홈 does not show .home-empty-state
  userClick(document.querySelector('[data-home-nav="starred"]'));
  assert.equal(document.querySelector(".home-empty-state").hidden, false);
  assert.ok(document.querySelector(".home-empty-state").textContent.includes("중요 문서"));

  // Category tab DOM node stays stable when clicked (no focus loss)
  userClick(document.querySelector('[data-home-nav="templates"]'));
  const sheetTabBefore = document.querySelector('[data-tpl-category="SHEET"]');
  userClick(sheetTabBefore);
  const sheetTabAfter = document.querySelector('[data-tpl-category="SHEET"]');
  assert.equal(sheetTabBefore, sheetTabAfter, "tab button must not be destroyed and recreated on click");
  assert.equal(sheetTabAfter.getAttribute("aria-selected"), "true");

  // Search with no results shows empty message; Escape clears search first, then returns to home
  const search = document.querySelector(".home-tpl-search");
  search.value = "존재하지않는서식";
  search.dispatchEvent({ type: "input", target: search, bubbles: true });
  assert.equal(document.querySelector(".home-tpl-empty").hidden, false);

  const gallery = document.querySelector(".home-templates-gallery");
  gallery.dispatchEvent({ type: "keydown", key: "Escape", bubbles: true });
  assert.equal(search.value, "");
  assert.equal(gallery.hidden, false, "first Escape clears search");
  gallery.dispatchEvent({ type: "keydown", key: "Escape", bubbles: true });
  assert.equal(gallery.hidden, true, "second Escape returns to home");
});

test("purged recent files resurface when later modified or reopened, without false positives", async () => {
  const tA = Date.UTC(2026, 11, 10, 10, 0);
  const tB = Date.UTC(2026, 11, 9, 10, 0);
  const tC = Date.UTC(2026, 11, 11, 10, 0);
  const visibleIds = (doc) =>
    [...doc.querySelectorAll("#home-screen .home-recent-card[data-recent-id]")].map((b) => b.dataset.recentId);

  // 1. Modified later: rec-a is purged at index 0, stays hidden when unchanged, then reappears when modifiedAt advances
  const modStorage = createMemoryStorage();
  let modEntries = [
    { id: "rec-a", name: "계약서.docx", kind: "DOC", modifiedAt: tA },
    { id: "rec-b", name: "매출.xlsx", kind: "SHEET", modifiedAt: tB },
  ];
  const s1 = await openStartWindow({ list_recent_documents: () => modEntries }, { localStorage: modStorage });
  s1.userClick(s1.document.querySelector('[data-recent-trash="rec-a"]'));
  s1.userClick(s1.document.querySelector('[data-home-nav="trash"]'));
  s1.userClick(s1.document.querySelector('[data-recent-purge="rec-a"]'));
  s1.userClick(s1.document.querySelector('[data-home-nav="home"]'));
  assert.deepEqual(visibleIds(s1.document), ["rec-b"]);

  // File modified -> modifiedAt increases -> rec-a resurfaces and dismissal entry is cleared
  modEntries = [
    { id: "rec-a", name: "계약서.docx", kind: "DOC", modifiedAt: tA + 60_000 },
    { id: "rec-b", name: "매출.xlsx", kind: "SHEET", modifiedAt: tB },
  ];
  s1.host.__CONSORSOFFICE_RECENTS_CHANGED__();
  await flushAsyncTurns(10);
  assert.deepEqual(visibleIds(s1.document), ["rec-a", "rec-b"], "modified file must resurface");
  assert.deepEqual(JSON.parse(modStorage.getItem("consorsoffice.home.dismissed.v1")), {});

  // 2. Reopened without modification: rec-b behind rec-a is purged; deleting rec-a must NOT falsely un-dismiss rec-b,
  //    but reopening rec-b ahead of rec-a MUST resurface rec-b
  const reopenStorage = createMemoryStorage();
  let reopenEntries = [
    { id: "rec-a", name: "계약서.docx", kind: "DOC", modifiedAt: tA },
    { id: "rec-b", name: "매출.xlsx", kind: "SHEET", modifiedAt: tB },
  ];
  const s2 = await openStartWindow({ list_recent_documents: () => reopenEntries }, { localStorage: reopenStorage });
  s2.userClick(s2.document.querySelector('[data-recent-trash="rec-b"]'));
  s2.userClick(s2.document.querySelector('[data-home-nav="trash"]'));
  s2.userClick(s2.document.querySelector('[data-recent-purge="rec-b"]'));
  s2.userClick(s2.document.querySelector('[data-home-nav="home"]'));
  assert.deepEqual(visibleIds(s2.document), ["rec-a"]);

  // Predecessor rec-a disappears from disk -> rec-b shifts to index 0 but was NOT reopened, so stays hidden
  reopenEntries = [{ id: "rec-b", name: "매출.xlsx", kind: "SHEET", modifiedAt: tB }];
  s2.host.__CONSORSOFFICE_RECENTS_CHANGED__();
  await flushAsyncTurns(10);
  assert.deepEqual(visibleIds(s2.document), [], "disappearing predecessor must not falsely resurface rec-b");

  // Restore [rec-a, rec-b], then reopen rec-b (moves ahead of rec-a with identical modifiedAt) -> rec-b resurfaces
  reopenEntries = [
    { id: "rec-b", name: "매출.xlsx", kind: "SHEET", modifiedAt: tB },
    { id: "rec-a", name: "계약서.docx", kind: "DOC", modifiedAt: tA },
  ];
  s2.host.__CONSORSOFFICE_RECENTS_CHANGED__();
  await flushAsyncTurns(10);
  assert.deepEqual(visibleIds(s2.document), ["rec-a", "rec-b"], "reopened file moved ahead of predecessor resurfaces");

  // 3. Top entry purged at index 0, another file rec-c opened in between, then top entry reopened without modification
  const topStorage = createMemoryStorage();
  let topEntries = [
    { id: "rec-a", name: "계약서.docx", kind: "DOC", modifiedAt: tA },
    { id: "rec-b", name: "매출.xlsx", kind: "SHEET", modifiedAt: tB },
  ];
  const s3 = await openStartWindow({ list_recent_documents: () => topEntries }, { localStorage: topStorage });
  s3.userClick(s3.document.querySelector('[data-recent-trash="rec-a"]'));
  s3.userClick(s3.document.querySelector('[data-home-nav="trash"]'));
  s3.userClick(s3.document.querySelector('[data-recent-purge="rec-a"]'));
  s3.userClick(s3.document.querySelector('[data-home-nav="home"]'));

  topEntries = [
    { id: "rec-c", name: "신규.docx", kind: "DOC", modifiedAt: tC },
    { id: "rec-a", name: "계약서.docx", kind: "DOC", modifiedAt: tA },
    { id: "rec-b", name: "매출.xlsx", kind: "SHEET", modifiedAt: tB },
  ];
  s3.host.__CONSORSOFFICE_RECENTS_CHANGED__();
  await flushAsyncTurns(10);
  assert.deepEqual(visibleIds(s3.document), ["rec-c", "rec-b"], "opening rec-c keeps rec-a hidden while tracking predecessor");

  topEntries = [
    { id: "rec-a", name: "계약서.docx", kind: "DOC", modifiedAt: tA },
    { id: "rec-c", name: "신규.docx", kind: "DOC", modifiedAt: tC },
    { id: "rec-b", name: "매출.xlsx", kind: "SHEET", modifiedAt: tB },
  ];
  s3.host.__CONSORSOFFICE_RECENTS_CHANGED__();
  await flushAsyncTurns(10);
  assert.deepEqual(visibleIds(s3.document), ["rec-c", "rec-a", "rec-b"], "reopening rec-a ahead of rec-c resurfaces it");

  // 4. Cleared/evicted from recents then reopened -> resurfaces
  const evictStorage = createMemoryStorage();
  let evictEntries = [{ id: "rec-a", name: "계약서.docx", kind: "DOC", modifiedAt: tA }];
  const s4 = await openStartWindow({ list_recent_documents: () => evictEntries }, { localStorage: evictStorage });
  s4.userClick(s4.document.querySelector('[data-recent-trash="rec-a"]'));
  s4.userClick(s4.document.querySelector('[data-home-nav="trash"]'));
  s4.userClick(s4.document.querySelector('[data-recent-purge="rec-a"]'));
  s4.userClick(s4.document.querySelector('[data-home-nav="home"]'));
  assert.deepEqual(visibleIds(s4.document), []);

  evictEntries = [];
  s4.host.__CONSORSOFFICE_RECENTS_CHANGED__();
  await flushAsyncTurns(10);
  evictEntries = [{ id: "rec-a", name: "계약서.docx", kind: "DOC", modifiedAt: tA }];
  s4.host.__CONSORSOFFICE_RECENTS_CHANGED__();
  await flushAsyncTurns(10);
  assert.deepEqual(visibleIds(s4.document), ["rec-a"], "evicted/cleared item resurfaces when re-added");

  // 5. Explicit openRecent from a document window's menu clears dismissal even at index 0 with identical modifiedAt
  const menuStorage = createMemoryStorage();
  menuStorage.setItem(
    "consorsoffice.home.dismissed.v1",
    JSON.stringify({ "rec-a": { modifiedAt: tA, ahead: [] } }),
  );
  const docWin = await createWorkspaceHarness({
    search: "?module=DOC&win=menu-open-recent",
    shellCommands: createMockShell({
      list_recent_documents: () => [{ id: "rec-a", name: "계약서.docx", kind: "DOC", modifiedAt: tA }],
    }).commands,
    localStorage: menuStorage,
  });
  await flushAsyncTurns(16);
  docWin.userClick(docWin.document.querySelector("#recent-menu-list .md-recent"));
  await flushAsyncTurns(10);
  assert.deepEqual(JSON.parse(menuStorage.getItem("consorsoffice.home.dismissed.v1")), {});

  // 6. Legacy array storage format hydrates cleanly on first sight and resurfaces on subsequent modification
  const legacyStorage = createMemoryStorage();
  legacyStorage.setItem("consorsoffice.home.dismissed.v1", JSON.stringify(["rec-a", "../evil"]));
  let legacyEntries = [
    { id: "rec-a", name: "계약서.docx", kind: "DOC", modifiedAt: tA },
    { id: "rec-b", name: "매출.xlsx", kind: "SHEET", modifiedAt: tB },
  ];
  const s6 = await openStartWindow({ list_recent_documents: () => legacyEntries }, { localStorage: legacyStorage });
  assert.deepEqual(visibleIds(s6.document), ["rec-b"], "legacy dismissed array stays hidden on first load");
  assert.deepEqual(JSON.parse(legacyStorage.getItem("consorsoffice.home.dismissed.v1")), {
    "rec-a": { modifiedAt: tA, openedAt: 0, ahead: [] },
  });

  legacyEntries = [
    { id: "rec-a", name: "계약서.docx", kind: "DOC", modifiedAt: tA + 120_000 },
    { id: "rec-b", name: "매출.xlsx", kind: "SHEET", modifiedAt: tB },
  ];
  s6.host.__CONSORSOFFICE_RECENTS_CHANGED__();
  await flushAsyncTurns(10);
  assert.deepEqual(visibleIds(s6.document), ["rec-a", "rec-b"], "hydrated legacy entry resurfaces when modified");

  // 7. Index-0 purged file reopened unmodified via OS/dialog (openedAt advances) resurfaces deterministically
  const openAtStorage = createMemoryStorage();
  let openAtEntries = [
    { id: "rec-a", name: "계약서.docx", kind: "DOC", modifiedAt: tA, openedAt: 1_766_000_000_000 },
    { id: "rec-b", name: "매출.xlsx", kind: "SHEET", modifiedAt: tB, openedAt: 1_765_000_000_000 },
  ];
  const s7 = await openStartWindow({ list_recent_documents: () => openAtEntries }, { localStorage: openAtStorage });
  s7.userClick(s7.document.querySelector('[data-recent-trash="rec-a"]'));
  s7.userClick(s7.document.querySelector('[data-home-nav="trash"]'));
  s7.userClick(s7.document.querySelector('[data-recent-purge="rec-a"]'));
  s7.userClick(s7.document.querySelector('[data-home-nav="home"]'));
  assert.deepEqual(visibleIds(s7.document), ["rec-b"]);

  // Reopened without modifying the file and without opening any other file first -> openedAt bumps
  openAtEntries = [
    { id: "rec-a", name: "계약서.docx", kind: "DOC", modifiedAt: tA, openedAt: 1_766_000_000_001 },
    { id: "rec-b", name: "매출.xlsx", kind: "SHEET", modifiedAt: tB, openedAt: 1_765_000_000_000 },
  ];
  s7.host.__CONSORSOFFICE_RECENTS_CHANGED__();
  await flushAsyncTurns(10);
  assert.deepEqual(visibleIds(s7.document), ["rec-a", "rec-b"], "top purged file resurfaces when openedAt advances");

  // 8. Prior-schema storage (missing openedAt) hydrates without false positive, then resurfaces on next open
  const upgradeStorage = createMemoryStorage();
  upgradeStorage.setItem("consorsoffice.home.dismissed.v1", JSON.stringify({ "rec-a": { modifiedAt: tA, ahead: [] } }));
  let upgradeEntries = [{ id: "rec-a", name: "계약서.docx", kind: "DOC", modifiedAt: tA, openedAt: 1_766_000_000_010 }];
  const s8 = await openStartWindow({ list_recent_documents: () => upgradeEntries }, { localStorage: upgradeStorage });
  assert.deepEqual(visibleIds(s8.document), [], "upgraded schema without openedAt stays hidden on first sight");
  upgradeEntries = [{ id: "rec-a", name: "계약서.docx", kind: "DOC", modifiedAt: tA, openedAt: 1_766_000_000_011 }];
  s8.host.__CONSORSOFFICE_RECENTS_CHANGED__();
  await flushAsyncTurns(10);
  assert.deepEqual(visibleIds(s8.document), ["rec-a"], "upgraded entry resurfaces once reopened afterwards");

  // 9. Cross-window undismiss: open Start window picks up localStorage undismissal from another DOC window
  const sharedStorage = createMemoryStorage();
  const sharedEntries = [
    { id: "rec-a", name: "계약서.docx", kind: "DOC", modifiedAt: tA, openedAt: 1_766_000_000_000 },
    { id: "rec-b", name: "매출.xlsx", kind: "SHEET", modifiedAt: tB, openedAt: 1_765_000_000_000 },
  ];
  const liveStart = await openStartWindow({ list_recent_documents: () => sharedEntries }, { localStorage: sharedStorage });
  liveStart.userClick(liveStart.document.querySelector('[data-recent-trash="rec-a"]'));
  liveStart.userClick(liveStart.document.querySelector('[data-home-nav="trash"]'));
  liveStart.userClick(liveStart.document.querySelector('[data-recent-purge="rec-a"]'));
  liveStart.userClick(liveStart.document.querySelector('[data-home-nav="home"]'));
  assert.deepEqual(visibleIds(liveStart.document), ["rec-b"]);

  const otherDoc = await createWorkspaceHarness({
    search: "?module=DOC&win=other-doc-undismiss",
    shellCommands: createMockShell({
      list_recent_documents: () => sharedEntries,
      open_recent_document: () => ({ status: "focused" }),
    }).commands,
    localStorage: sharedStorage,
  });
  await flushAsyncTurns(16);
  otherDoc.userClick(otherDoc.document.querySelector('#recent-menu-list .md-recent[data-recent-id="rec-a"]'));
  await flushAsyncTurns(10);
  liveStart.host.__CONSORSOFFICE_RECENTS_CHANGED__();
  await flushAsyncTurns(10);
  assert.deepEqual(visibleIds(liveStart.document), ["rec-a", "rec-b"], "open Start window syncs cross-window undismissal");
});

test("file backstage formats numeric RecentView.modifiedAt cleanly instead of showing raw epoch milliseconds", async () => {
  const ts = Date.UTC(2026, 11, 16, 14, 24);
  const h = await createWorkspaceHarness({
    search: "?module=DOC&win=backstage-date",
    shellCommands: createMockShell({
      list_recent_documents: () => [
        { id: "a1", name: "보고서.docx", kind: "DOC", modifiedAt: ts },
        { id: "a2", name: "깨진날짜.docx", kind: "DOC", modifiedAt: Number.NaN },
      ],
    }).commands,
  });
  await flushAsyncTurns(16);
  h.userClick(h.document.querySelector('.eo-ribbon-tab[data-ribbon-tab="file"]'));
  await flushAsyncTurns(8);
  const times = [...h.document.querySelectorAll("#eo-file-backstage .file-backstage-recent-time")].map((el) => el.textContent);
  assert.equal(times.length, 2);
  assert.match(times[0], /^\d{4}\/\d{2}\/\d{2} (?:오전|오후) \d{1,2}:\d{2}$/);
  assert.equal(times[0].includes(String(ts)), false, "raw epoch ms must never appear in backstage UI");
  assert.equal(times[1], "", "NaN modifiedAt renders empty");
});

test("home screen uses confirmed brand logo asset, direct rail icons, folded-page file icons, and SVG template thumbnails", async () => {
  const entries = [
    { id: "r1", name: "보고서.docx", kind: "DOC", modifiedAt: Date.UTC(2026, 11, 16, 14, 24) },
    { id: "r2", name: "계획.hwp", kind: "HWP", modifiedAt: Date.UTC(2026, 11, 15, 10, 0) },
    { id: "r3", name: "예산.xlsx", kind: "SHEET", modifiedAt: Date.UTC(2026, 11, 14, 9, 0) },
    { id: "r4", name: "발표.pptx", kind: "SLIDE", modifiedAt: Date.UTC(2026, 11, 13, 8, 0) },
    { id: "r5", name: "초안.pages", kind: "PAGES", modifiedAt: Date.UTC(2026, 11, 12, 7, 0) },
  ];
  const { document, host, userClick } = await openStartWindow({
    list_recent_documents: () => entries,
    list_user_templates: () => [
      { id: "0123456789abcdef", name: "사용자 양식", format: "dotx", bytes: 512, updatedAt: Date.now() },
    ],
  });

  // 1. Home brand uses confirmed favicon.svg asset (navy+gold quill squircle) and icons.js logo is updated too
  const brandImg = document.querySelector("#home-screen .home-brand-logo");
  assert.ok(brandImg, "home brand renders <img> for confirmed favicon.svg logo");
  assert.equal(brandImg.getAttribute("src"), "./favicon.svg");
  const logoSpec = host.__CONSORSOFFICE_ICONS__.ICONS["consorsoffice-logo"];
  assert.ok(logoSpec.layers.some((l) => l.fill === "#0b254c"), "icons.js consorsoffice-logo uses navy squircle");
  assert.ok(logoSpec.layers.some((l) => l.fill === "#d4a234"), "icons.js consorsoffice-logo uses gold quill");
  assert.equal(logoSpec.layers.some((l) => l.fill === "#357bff"), false, "old blue logo must not remain in icons.js");

  // 2. Rail uses direct home-rail-* glyphs (never nested file-* document outlines)
  const railIcons = [...document.querySelectorAll("#home-screen .home-hero .home-action-icon")].map((el) => el.dataset.icon);
  assert.deepEqual(railIcons, [
    "home-rail-template",
    "home-rail-doc",
    "home-rail-pages",
    "home-rail-hwp",
    "home-rail-sheet",
    "home-rail-slide",
    "home-rail-base",
    "home-rail-board",
    "home-rail-pdf",
    "home-rail-convert",
  ]);
  for (const slot of document.querySelectorAll("#home-screen .home-hero .home-action-icon")) {
    assert.ok(slot.querySelector("svg.eo-icon"), `rail icon ${slot.dataset.icon} renders SVG`);
  }

  // 3. Recent file rows use folded-page home-file-* icons and format-tagged preview skeletons
  const recentIcons = [...document.querySelectorAll("#home-screen .home-recent-icon")].map((el) => el.dataset.icon);
  assert.deepEqual(recentIcons, [
    "home-file-doc",
    "home-file-hwp",
    "home-file-sheet",
    "home-file-slide",
    "home-file-pages",
  ]);
  const previewKinds = [...document.querySelectorAll("#home-screen .home-recent-preview[data-kind]")].map((el) => el.dataset.kind);
  assert.deepEqual(previewKinds, ["DOC", "HWP", "SHEET", "SLIDE", "PAGES"]);

  // 4. All 5 featured templates and all 13 gallery templates (12 built-in + 1 user) render crisp SVG thumbnails
  const featuredSvgs = document.querySelectorAll("#home-screen .home-templates-strip .home-tpl-paper svg.home-tpl-svg");
  assert.equal(featuredSvgs.length, 5);
  userClick(document.querySelector('[data-home-tpl-more="true"]'));
  await flushAsyncTurns(10);
  const gallerySvgs = document.querySelectorAll("#home-screen .home-tpl-grid .home-tpl-paper svg.home-tpl-svg");
  assert.equal(gallerySvgs.length, 13);

  // 5. Dead home-template icon is removed, rail icons satisfy safe-paint white contract, and renderThumb guards edge entries
  assert.equal(host.__CONSORSOFFICE_ICONS__.ICONS["home-template"], undefined, "dead home-template icon must be removed");
  for (const name of railIcons) {
    const spec = host.__CONSORSOFFICE_ICONS__.ICONS[name];
    assert.ok(
      spec?.layers?.every((l) => (l.fill && l.fill !== "none" ? l.fill : l.stroke) === "#ffffff"),
      `${name} uses safe white paint`,
    );
  }
  const tplApi = host.__CONSORSOFFICE_HOME_TEMPLATES__;
  const fallbackUserThumb = tplApi.renderThumb(document, { thumb: "user" });
  assert.equal(fallbackUserThumb.querySelector("text")?.textContent, "나의 템플릿");
  const longUserThumb = tplApi.renderThumb(document, { thumb: "user", name: "2026년 1분기 사업계획서 양식" });
  assert.equal(longUserThumb.querySelector("text")?.textContent, "2026년 1분기…");
  assert.ok(tplApi.renderThumb(document, null).querySelector("svg.home-tpl-svg"), "null entry falls back to blank SVG");
});
