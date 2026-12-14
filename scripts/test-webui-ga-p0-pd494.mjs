import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { typeIntoDocParagraph, createMemoryStorage } from "./test-support/modules.mjs";
import { createRunHarness, rangeOf, p, textNodeOf, click } from "./test-support/doc-run-harness.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RECOVERY_INDEX_KEY = "easyoffice.workspace.recovery.index.v1";
const AUTOSAVE_PREFIX = "easyoffice.workspace.autosave.v1.";

function recoveryShell(storeMap) {
  const calls = [];
  return {
    calls,
    commands: {
      open_document_window: (args) => { calls.push({ name: "open_document_window", args }); return { status: "opened" }; },
      list_recent_documents: () => [],
      report_window_state: () => null,
      report_menu_state: () => null,
      close_current_window: () => null,
      save_document_file: ({ fileName }) => {
        calls.push({ name: "save_document_file", args: { fileName } });
        return { status: "saved", name: fileName || "문서.docx", bytes: 16 };
      },
      save_recovery_snapshot: (args) => {
        calls.push({ name: "save_recovery_snapshot", args });
        storeMap.set(args.id, { ...args });
        return { id: args.id, module: args.module, title: args.title, savedAt: args.savedAt, bytes: args.payloadJson.length };
      },
      list_recovery_snapshots: () => {
        calls.push({ name: "list_recovery_snapshots" });
        return [...storeMap.values()].map(({ id, module, title, savedAt, payloadJson }) => ({
          id, module, title, savedAt, bytes: payloadJson.length,
        }));
      },
      load_recovery_snapshot: ({ id }) => {
        calls.push({ name: "load_recovery_snapshot", args: { id } });
        return storeMap.get(id) ?? null;
      },
      delete_recovery_snapshot: ({ id }) => {
        calls.push({ name: "delete_recovery_snapshot", args: { id } });
        return storeMap.delete(id);
      },
    },
  };
}

test("P0-1: macOS EDIT_PDF exposes cut/copy/paste and PDF inputs/selections execute edit commands", async () => {
  const bars = fs.readFileSync(path.join(REPO, "crates/easyoffice-desktop/src/native_menu/layout/bars.rs"), "utf8");
  const editPdf = bars.match(/const EDIT_PDF: MenuSpec = menu\(\s*"편집",\s*&\[([\s\S]*?)\],?\s*\);/);
  assert.ok(editPdf);
  for (const id of ['"edit:cut"', '"edit:copy"', "PASTE", "SELECT_ALL"]) {
    assert.ok(editPdf[1].includes(id), `EDIT_PDF missing ${id}`);
  }

  const states = [];
  const h = await createWorkspaceHarness({
    search: "?module=PDF&win=w-p01",
    platform: "MacIntel",
    shellCommands: { get_workspace_bootstrap: () => null, report_menu_state: (args) => { states.push(args); } },
  });
  await flushAsyncTurns(10);
  const state = states.at(-1);
  assert.ok(state, "report_menu_state invoked");
  assert.equal(state.kind, "PDF");
  assert.equal(state.disabled.includes("edit:cut"), false);
  assert.equal(state.disabled.includes("edit:copy"), false);

  const ran = [];
  h.document.execCommand = (cmd) => { ran.push(cmd); return true; };
  const copilot = h.document.getElementById("copilot-input");
  copilot.focus();
  assert.equal(h.host.__EASYOFFICE_NATIVE_MENU__("edit:cut"), true);
  assert.equal(h.host.__EASYOFFICE_NATIVE_MENU__("edit:copy"), true);
  assert.deepEqual(ran, ["cut", "copy"]);
});

test("P0-2a: desktop shell crash recovery isolates windows via file store, rejects unsafe payloads, and cleans up on save/close", async () => {
  const fileStore = new Map();
  const storage = createMemoryStorage();

  // Window A edits without saving -> stored in Rust file store, NOT leaked to localStorage.
  const shellA = recoveryShell(fileStore);
  const winA = await createWorkspaceHarness({
    search: "?module=DOC&win=doc-1-aaa",
    localStorage: storage,
    shellCommands: shellA.commands,
  });
  await flushAsyncTurns(8);
  typeIntoDocParagraph(winA.document, "충돌 복구 대상 본문");
  winA.advanceTimers(3000);
  await flushAsyncTurns(10);
  assert.equal(fileStore.has("doc-1-aaa"), true);
  assert.equal(storage.length, 0, "desktop shell uses app-data store without localStorage leaks");

  // Inject malicious record into store alongside genuine crash record.
  fileStore.set("evil-win", {
    id: "evil-win",
    module: "DOC",
    title: "위험 문서",
    savedAt: Date.now() - 1000,
    payloadJson: JSON.stringify({
      version: 1,
      savedAt: Date.now(),
      dirty: true,
      snapshot: {
        activeModule: "DOC",
        docTabs: { DOC: { editorNodes: [{ t: "el", tag: "img", attrs: { src: "javascript:alert(1)", onerror: "x()" }, data: {}, children: [] }], layoutStyle: {} } },
      },
    }),
  });

  // Start window displays both, rejects unsafe payload without spawning, and restores genuine one via &recover=.
  const shellStart = recoveryShell(fileStore);
  const start = await createWorkspaceHarness({
    search: "?module=START&win=main",
    localStorage: storage,
    shellCommands: shellStart.commands,
  });
  await flushAsyncTurns(10);
  const section = start.document.querySelector("#home-screen .home-recovery");
  assert.equal(section.hidden, false);
  assert.ok(start.document.querySelector('[data-recovery-restore="doc-1-aaa"]'));

  start.userClick(start.document.querySelector('[data-recovery-restore="evil-win"]'));
  await flushAsyncTurns(8);
  assert.equal(shellStart.calls.filter((c) => c.name === "open_document_window").length, 0, "unsafe snapshot refused");
  assert.equal(fileStore.has("evil-win"), false, "unsafe snapshot deleted");

  start.userClick(start.document.querySelector('[data-recovery-restore="doc-1-aaa"]'));
  await flushAsyncTurns(8);
  const openArgs = shellStart.calls.filter((c) => c.name === "open_document_window").map((c) => c.args);
  assert.deepEqual(openArgs, [{ kind: "DOC", recover: "doc-1-aaa" }]);

  // Newly opened window boots with &recover=doc-1-aaa, restores content, adopts under doc-2-bbb, and cleans up old doc-1-aaa.
  const shellB = recoveryShell(fileStore);
  const winB = await createWorkspaceHarness({
    search: "?module=DOC&win=doc-2-bbb&recover=doc-1-aaa",
    localStorage: storage,
    shellCommands: shellB.commands,
    tauriInvoke: (cmd) => JSON.stringify(
      cmd === "convert_document_format"
        ? { status: "ok", convertedBase64: "AQID", outputBytes: 2, targetFormat: "docx" }
        : { status: "ok" }
    ),
  });
  await flushAsyncTurns(12);
  assert.equal(winB.document.getElementById("doc-editor").querySelector("p").textContent, "충돌 복구 대상 본문");
  assert.equal(fileStore.has("doc-2-bbb"), true, "adopted under new window id");
  assert.equal(fileStore.has("doc-1-aaa"), false, "old crash file cleaned after handoff");

  // Explicit save via studio-save deletes recovery snapshot so START sees clean state.
  winB.userClick(winB.document.querySelector('.md-item[data-studio-menu-cmd="studio-save"]'));
  await flushAsyncTurns(12);
  assert.equal(fileStore.has("doc-2-bbb"), false, "explicit save clears recovery file");
});

test("P0-2b: browser fallback tracks one fixed index key, enforces 16 LRU + 7d TTL, and recovers/deletes on START", async () => {
  const storage = createMemoryStorage();
  const opened = [];
  // Seed 17 records + 1 expired record to verify cap & purge.
  const recApiHarness = await createWorkspaceHarness({
    search: "?module=START&win=main",
    localStorage: storage,
    protocol: "http:",
    open: (url, target) => { opened.push({ url, target }); return {}; },
  });
  const recApi = recApiHarness.host.__EASYOFFICE_WORKSPACE_RECOVERY__;
  const now = Date.now();
  const makePayload = (txt, ts, mod = "PAGES") => JSON.stringify({
    version: 1,
    savedAt: ts,
    dirty: true,
    baseline: "0-0",
    titles: { DOC: `${txt}.pages` },
    snapshot: {
      activeModule: "DOC",
      docTabs: { DOC: { editorNodes: [{ t: "el", tag: "p", attrs: {}, data: {}, style: {}, children: [{ t: "text", v: txt }] }], layoutStyle: { eoDocFlavor: mod === "PAGES" ? "pages" : "" } } },
      sheets: {},
      sheetRowCounts: {},
      slides: [],
    },
  });
  storage.setItem(`${AUTOSAVE_PREFIX}expired-1`, makePayload("오래됨", now - recApi.RECOVERY_MAX_AGE_MS - 5000, "DOC"));
  for (let i = 0; i < 18; i += 1) {
    recApi.pruneAndStoreBrowserRecord(
      storage,
      { id: `w-${i}`, module: i === 17 ? "PAGES" : "DOC", title: `문서-${i}`, savedAt: now + i },
      makePayload(`본문-${i}`, now + i, i === 17 ? "PAGES" : "DOC"),
      now + 100
    );
  }
  const index = JSON.parse(storage.getItem(RECOVERY_INDEX_KEY));
  assert.equal(index.length, 16, "bounded to 16 LRU entries");
  assert.equal(storage.getItem(`${AUTOSAVE_PREFIX}expired-1`), null, "expired key removed");
  assert.equal(storage.getItem(`${AUTOSAVE_PREFIX}w-0`), null, "oldest LRU key evicted");
  assert.ok(storage.getItem(`${AUTOSAVE_PREFIX}w-17`), "newest PAGES recovery preserved");

  // Reload START in --serve mode: shows bounded recoveries, deletes one, restores PAGES via popup URL.
  const startServe = await createWorkspaceHarness({
    search: "?module=START&win=main",
    localStorage: storage,
    protocol: "http:",
    open: (url, target) => { opened.push({ url, target }); return {}; },
  });
  await flushAsyncTurns(10);
  startServe.userClick(startServe.document.querySelector('[data-recovery-delete="w-16"]'));
  await flushAsyncTurns(6);
  assert.equal(storage.getItem(`${AUTOSAVE_PREFIX}w-16`), null);

  startServe.userClick(startServe.document.querySelector('[data-recovery-restore="w-17"]'));
  await flushAsyncTurns(6);
  assert.equal(opened.length, 1);
  assert.match(opened[0].url, /^\/?\?module=DOC&flavor=pages&win=[A-Za-z0-9_-]+&recover=w-17$/);
});

test("P0-3: #doc-paragraph-dialog roundtrips DOCX/ODT JSON fields and rejects hostile/out-of-range inputs", async () => {
  const h = await createRunHarness([p("테스트 문단")]);
  const [blk] = h.blocks;
  await click(h, "btn-align-left");
  h.selection.addRange(rangeOf(textNodeOf(blk), 0, textNodeOf(blk), 1));
  h.document.dispatchEvent({ type: "selectionchange" });
  await flushAsyncTurns(8);

  h.userClick(h.document.querySelector('.md-item[data-studio-menu-cmd="para-dialog"]'));
  await flushAsyncTurns(4);
  h.document.getElementById("doc-paragraph-left").value = "-5";
  h.userClick(h.document.getElementById("btn-doc-paragraph-apply"));
  await flushAsyncTurns(4);
  assert.equal(h.document.getElementById("doc-paragraph-dialog").open, true, "out-of-range stays open");
  assert.match(h.document.getElementById("doc-paragraph-status").textContent, /범위/);

  h.document.getElementById("doc-paragraph-left").value = "10";
  h.document.getElementById("doc-paragraph-firstkind").value = "firstLine";
  h.document.getElementById("doc-paragraph-firstkind").dispatchEvent({ type: "change" });
  h.document.getElementById("doc-paragraph-firstvalue").value = "14";
  h.document.getElementById("doc-paragraph-widow").checked = true;
  h.document.getElementById("doc-paragraph-page-break").checked = true;
  h.userClick(h.document.getElementById("btn-doc-paragraph-apply"));
  await flushAsyncTurns(4);

  const [out] = h.host.__EASYOFFICE_SAVE_PAYLOAD__.collectDocBlocks(h.editor);
  assert.equal(out.leftIndentTwips, 200);
  assert.equal(out.firstLineIndentTwips, 280);
  assert.equal(out.widowControl, true);
  assert.equal(out.pageBreakBefore, true);
});

test("P0-4: launching PAGES flavor initializes Pages menus/sidebar immediately and recents label PAGES distinctly", async () => {
  const { document, host } = await createWorkspaceHarness({
    search: "?module=DOC&flavor=pages&win=w-pages-1",
  });
  await flushAsyncTurns(10);
  assert.equal(document.getElementById("doc-editor").dataset.eoDocFlavor, "pages");
  assert.equal(host.__EASYOFFICE_MENU_KINDS__.menuKindOf("DOC", document), "PAGES");
  const titles = document.querySelectorAll(".studio-menubar > .menu-item")
    .filter((m) => !m.hidden)
    .map((m) => m.querySelector(".menu-title").textContent);
  assert.deepEqual(titles, ["파일", "편집", "삽입", "포맷", "정렬", "보기", "도구", "도움말"]);

  const start = await createWorkspaceHarness({
    search: "?module=START&win=main",
    shellCommands: {
      list_recent_documents: () => [
        { id: "r-doc", name: "일반.docx", kind: "DOC" },
        { id: "r-pages", name: "초안.pages", kind: "PAGES" },
      ],
    },
  });
  await flushAsyncTurns(10);
  const cards = start.document.querySelectorAll("#home-screen .home-recent-card[data-recent-id]");
  assert.equal(cards[0].dataset.kind, "DOC");
  assert.equal(cards[1].dataset.kind, "PAGES");
  assert.equal(cards[1].querySelector(".home-recent-path").textContent.trim(), "Pages 문서");
});
