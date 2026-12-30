import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { typeIntoDocParagraph, createMemoryStorage } from "./test-support/modules.mjs";

// Document window commands (PD-561): 보기 ▸ 새 창 opens a second window on the same document,
// 모두 정렬 and 나란히 보기 ask the desktop shell to lay the open document windows out.

function recordingShell(overrides = {}) {
  const calls = [];
  const commands = {};
  for (const name of [
    "open_document_window", "arrange_document_windows", "open_file_in_new_window", "take_pending_open",
    "report_window_state", "close_current_window", "list_recent_documents", "clear_recent_documents",
    "open_recent_document", "report_menu_state", "end_close_prompt", "ack_close_prompt", "confirm_close",
    "quit_app", "abandon_tracked_open",
  ]) {
    commands[name] = (args) => {
      calls.push({ name, args });
      return overrides[name] ? overrides[name](args) : null;
    };
  }
  for (const name of ["save_recovery_snapshot", "list_recovery_snapshots", "load_recovery_snapshot", "delete_recovery_snapshot"]) {
    commands[name] = (args) => {
      calls.push({ name, args });
      return overrides[name] ? overrides[name](args) : null;
    };
  }
  const named = (name) => calls.filter((c) => c.name === name);
  return { commands, calls, named };
}

async function openWindow(search, shellOverrides = {}, options = {}) {
  const shell = recordingShell(shellOverrides);
  const harness = await createWorkspaceHarness({
    search,
    shellCommands: shell.commands,
    localStorage: options.localStorage ?? createMemoryStorage(),
    ...options.harness,
  });
  return { ...harness, shell };
}

const menuItem = (document, cmd) => document.querySelector(`.md-item[data-studio-menu-cmd="${cmd}"]`);
const shown = (el) => Boolean(el) && !el.closest("[hidden]");

test("the document, sheet and slide view menus show their window commands and other windows hide them", async () => {
  const doc = await openWindow("?module=DOC&win=w-doc-window-menu");
  const items = [["view-new-window", "새 창"], ["view-arrange-all", "모두 정렬"], ["view-side-by-side", "나란히 보기"]];
  for (const [cmd, label] of items) {
    const item = menuItem(doc.document, cmd);
    assert.ok(item, `${cmd} item exists`);
    assert.equal(shown(item), true, `${cmd} is shown in the document window`);
    assert.equal(item.querySelector(".md-label").textContent, label);
    assert.equal(item.getAttribute("aria-disabled"), "false");
  }
  const sheet = await openWindow("?module=SHEET&win=w-doc-window-SHEET");
  for (const [cmd, label] of items) {
    const item = menuItem(sheet.document, cmd);
    assert.equal(shown(item), true, `SHEET shows ${cmd}`);
    assert.equal(item.querySelector(".md-label").textContent, label);
  }
  const slide = await openWindow("?module=SLIDE&win=w-doc-window-SLIDE");
  assert.equal(shown(menuItem(slide.document, "view-new-window")), true, "SLIDE shows view-new-window");
  assert.equal(shown(menuItem(slide.document, "view-arrange-all")), true, "SLIDE shows view-arrange-all");
  assert.equal(shown(menuItem(slide.document, "view-cascade")), true, "SLIDE shows view-cascade");
  assert.equal(shown(menuItem(slide.document, "view-switch-windows")), true, "SLIDE shows view-switch-windows");
  assert.equal(shown(menuItem(slide.document, "view-side-by-side")), false, "SLIDE hides view-side-by-side");
  const hwp = await openWindow("?module=HWP&win=w-doc-window-HWP");
  assert.equal(shown(menuItem(hwp.document, "view-new-window")), true, "HWP shows view-new-window");
  assert.equal(shown(menuItem(hwp.document, "view-arrange-horizontal")), true, "HWP shows view-arrange-horizontal");
  assert.equal(shown(menuItem(hwp.document, "view-arrange-vertical")), true, "HWP shows view-arrange-vertical");
  assert.equal(shown(menuItem(hwp.document, "view-arrange-cascade")), true, "HWP shows view-arrange-cascade");
  assert.equal(shown(menuItem(hwp.document, "view-minimize-all")), true, "HWP shows view-minimize-all");
  assert.equal(shown(menuItem(hwp.document, "view-switch-windows")), true, "HWP shows view-switch-windows");
  assert.equal(shown(menuItem(hwp.document, "view-side-by-side")), false, "HWP hides view-side-by-side");
  const pages = await openWindow("?module=DOC&flavor=pages&win=w-doc-window-PAGES");
  for (const [cmd, label] of items) {
    const item = menuItem(pages.document, cmd);
    assert.equal(shown(item), true, `PAGES shows ${cmd}`);
    assert.equal(item.querySelector(".md-label").textContent, label);
  }
  assert.equal(shown(menuItem(pages.document, "view-doc-split")), true, "PAGES shows view-doc-split");
  assert.equal(shown(menuItem(pages.document, "view-switch-windows")), true, "PAGES shows view-switch-windows");
  const pdf = await openWindow("?module=PDF&win=w-doc-window-PDF");
  assert.equal(shown(menuItem(pdf.document, "view-new-window")), true, "PDF shows view-new-window");
  assert.equal(shown(menuItem(pdf.document, "view-arrange-all")), true, "PDF shows view-arrange-all");
  assert.equal(shown(menuItem(pdf.document, "view-cascade")), true, "PDF shows view-cascade");
  assert.equal(shown(menuItem(pdf.document, "view-pdf-split")), true, "PDF shows view-pdf-split");
  assert.equal(shown(menuItem(pdf.document, "view-pdf-spreadsheet-split")), true, "PDF shows view-pdf-spreadsheet-split");
  assert.equal(shown(menuItem(pdf.document, "view-pdf-remove-split")), true, "PDF shows view-pdf-remove-split");
  assert.equal(shown(menuItem(pdf.document, "view-switch-windows")), true, "PDF shows view-switch-windows");
  assert.equal(shown(menuItem(pdf.document, "view-side-by-side")), false, "PDF hides view-side-by-side");
  assert.equal(shown(menuItem(doc.document, "view-pdf-split")), false, "DOC hides view-pdf-split");
  assert.equal(shown(menuItem(sheet.document, "view-pdf-spreadsheet-split")), false, "SHEET hides view-pdf-spreadsheet-split");
  for (const mod of ["BASE", "BOARD"]) {
    const win = await openWindow(`?module=${mod}&win=w-doc-window-${mod}`);
    assert.equal(shown(menuItem(win.document, "view-new-window")), true, `${mod} shows view-new-window`);
    assert.equal(shown(menuItem(win.document, "view-arrange-all")), true, `${mod} shows view-arrange-all`);
    assert.equal(shown(menuItem(win.document, "view-cascade")), true, `${mod} shows view-cascade`);
    assert.equal(shown(menuItem(win.document, "view-switch-windows")), true, `${mod} shows view-switch-windows`);
    assert.equal(shown(menuItem(win.document, "view-side-by-side")), false, `${mod} hides view-side-by-side`);
  }
  for (const mod of ["START", "CONV"]) {
    const other = await openWindow(`?module=${mod}&win=w-doc-window-${mod}`);
    for (const [cmd] of items) {
      assert.equal(shown(menuItem(other.document, cmd)), false, `${mod} hides ${cmd}`);
    }
  }
});

test("새 창 stores a copy of the document under a new window id and opens a document window for it", async () => {
  const saved = [];
  const opened = [];
  const deleted = [];
  const { document, shell, host } = await openWindow(
    "?module=DOC&win=w-source-doc",
    {
      save_recovery_snapshot: (args) => { saved.push(args); return true; },
      delete_recovery_snapshot: (args) => { deleted.push(args); return true; },
      open_document_window: (args) => { opened.push(args); return { windowId: "w-new-doc" }; },
    },
  );
  typeIntoDocParagraph(document, "복제할 본문");
  await flushAsyncTurns(5);
  menuItem(document, "view-new-window").click();
  await flushAsyncTurns(10);

  assert.equal(saved.length, 1, "one copy record is stored");
  const record = saved[0];
  assert.match(record.id, /^[A-Za-z0-9_-]{1,64}$/);
  assert.notEqual(record.id, "w-source-doc");
  assert.equal(record.module, "DOC");
  assert.equal(record.title, "제목 없음");
  const payload = JSON.parse(record.payloadJson);
  assert.equal(payload.version, 1);
  assert.equal(payload.dirty, true, "the edited source is copied as unsaved");
  assert.equal(typeof payload.baseline, "string");
  assert.equal(typeof payload.titles, "object");
  assert.match(JSON.stringify(payload.snapshot), /복제할 본문/);
  assert.equal(opened.length, 1);
  assert.equal(opened[0].kind, "DOC");
  assert.equal(opened[0].recover, record.id);
  assert.match(opened[0].sharedGroup, /^[A-Za-z0-9_-]{1,64}$/);
  assert.deepEqual(deleted, [], "the source window's own recovery record stays");

  // The same action from the native macOS menu runs the page item and reuses the shared group.
  menuItem(document, "view-new-window").click();
  await flushAsyncTurns(10);
  assert.equal(saved.length, 2);
  assert.equal(opened.length, 2);
  assert.notEqual(saved[1].id, saved[0].id, "each new window gets its own id");
  assert.equal(opened[1].sharedGroup, opened[0].sharedGroup, "subsequent 새 창 calls share the same document group");

  host.__CONSORSOFFICE_NATIVE_MENU__("view:doc-new-window");
  await flushAsyncTurns(10);
  assert.equal(saved.length, 3);
  assert.equal(opened.length, 3);
  assert.equal(opened[2].kind, "DOC");
  assert.equal(opened[2].sharedGroup, opened[0].sharedGroup);
  assert.equal(shell.named("delete_recovery_snapshot").length, 0);
});

test("a clean document is copied with its saved baseline and no dirty flag", async () => {
  const saved = [];
  const { document } = await openWindow(
    "?module=DOC&win=w-clean-source",
    {
      save_recovery_snapshot: (args) => { saved.push(args); return true; },
      open_document_window: () => null,
    },
  );
  menuItem(document, "view-new-window").click();
  await flushAsyncTurns(10);
  assert.equal(saved.length, 1);
  const payload = JSON.parse(saved[0].payloadJson);
  assert.equal(payload.dirty, false);
  assert.equal(typeof payload.baseline, "string");
});

test("모두 정렬 and 나란히 보기 ask the shell to arrange the document windows and report the count", async () => {
  const arranged = [];
  const { document } = await openWindow(
    "?module=DOC&win=w-arrange-doc",
    {
      arrange_document_windows: (args) => { arranged.push(args); return args.mode === "tile" ? 3 : 2; },
    },
  );
  const feedback = document.getElementById("status-command-feedback");
  menuItem(document, "view-arrange-all").click();
  await flushAsyncTurns(10);
  assert.deepEqual(arranged.at(-1), { mode: "tile" });
  assert.equal(feedback.textContent, "3개 문서 창을 모두 정렬했습니다");

  menuItem(document, "view-side-by-side").click();
  await flushAsyncTurns(10);
  assert.deepEqual(arranged.at(-1), { mode: "side-by-side" });
  assert.equal(feedback.textContent, "2개 문서 창을 나란히 배치했습니다");

  document.defaultView.__CONSORSOFFICE_NATIVE_MENU__("view:doc-arrange-all");
  await flushAsyncTurns(10);
  assert.deepEqual(arranged.at(-1), { mode: "tile" });
});

test("나란히 보기 tells the user when there are fewer than two document windows", async () => {
  const { document } = await openWindow(
    "?module=DOC&win=w-arrange-one",
    { arrange_document_windows: () => 0 },
  );
  menuItem(document, "view-side-by-side").click();
  await flushAsyncTurns(10);
  assert.equal(document.getElementById("status-command-feedback").textContent, "나란히 볼 문서 창이 2개 이상 있어야 합니다");
  menuItem(document, "view-arrange-all").click();
  await flushAsyncTurns(10);
  assert.equal(document.getElementById("status-command-feedback").textContent, "정렬할 문서 창이 없습니다");
});

test("without the desktop shell the document window commands explain where they work", async () => {
  const opened = [];
  const storage = createMemoryStorage();
  const { document } = await createWorkspaceHarness({
    search: "?module=DOC&win=w-serve-doc",
    protocol: "http:",
    open: (url, target, features) => { opened.push({ url, target, features }); return {}; },
    localStorage: storage,
  });
  const feedback = document.getElementById("status-command-feedback");
  menuItem(document, "view-arrange-all").click();
  await flushAsyncTurns(10);
  assert.equal(feedback.textContent, "창 정렬은 데스크톱 앱에서 사용할 수 있습니다");

  menuItem(document, "view-new-window").click();
  await flushAsyncTurns(20);
  assert.equal(opened.length, 1, "the browser fallback opens a popup window");
  assert.match(opened[0].url, /^\?module=DOC&win=[A-Za-z0-9_-]+&recover=[A-Za-z0-9_-]+&shared=[A-Za-z0-9_-]+$/);
  const recoverId = new URLSearchParams(opened[0].url.split("?")[1]).get("recover");
  const stored = JSON.parse(storage.getItem("consorsoffice.workspace.autosave.v1." + recoverId));
  assert.equal(stored.version, 1);
  assert.equal(stored.snapshot.activeModule, "DOC");
});

test("a recovery-only window (?recover without shared) restores the snapshot independently (PD-561 recovery contract)", async () => {
  const records = new Map();
  const deleted = [];
  const source = await openWindow(
    "?module=DOC&win=w-source-copy",
    {
      save_recovery_snapshot: (args) => { records.set(args.id, args); return true; },
      delete_recovery_snapshot: (args) => { deleted.push(args.id); records.delete(args.id); return true; },
      open_document_window: () => null,
    },
  );
  typeIntoDocParagraph(source.document, "원본 본문");
  await flushAsyncTurns(5);
  menuItem(source.document, "view-new-window").click();
  await flushAsyncTurns(10);
  const copyId = [...records.keys()][0];
  assert.ok(copyId, "the copy record was stored");
  const saved = [...records.values()][0];
  assert.match(saved.payloadJson, /원본 본문/);

  const copy = await openWindow(
    `?module=DOC&win=w-copy-window&recover=${copyId}`,
    {
      load_recovery_snapshot: (args) => (records.has(args.id) ? { payloadJson: records.get(args.id).payloadJson } : null),
      save_recovery_snapshot: (args) => { records.set(args.id, args); return true; },
      delete_recovery_snapshot: (args) => { deleted.push(args.id); records.delete(args.id); return true; },
    },
  );
  await flushAsyncTurns(20);
  assert.match(copy.document.getElementById("doc-editor").textContent, /원본 본문/);
  assert.ok(records.has("w-copy-window"), "the copy window adopts the record under its own id");
  assert.ok(deleted.includes(copyId), "the temporary copy record is removed after adoption");

  typeIntoDocParagraph(copy.document, "복사본 수정");
  await flushAsyncTurns(10);
  assert.match(copy.document.getElementById("doc-editor").textContent, /복사본 수정/);
  assert.doesNotMatch(source.document.getElementById("doc-editor").textContent, /복사본 수정/, "edits in the two windows do not sync");
});
