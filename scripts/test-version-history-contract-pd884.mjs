import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { build, createSelection, p, rangeOf } from "./test-support/doc-run-harness.mjs";
import { createMemoryStorage, typeIntoDocParagraph } from "./test-support/modules.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");
const byId = (h, id) => h.document.getElementById(id);
const AUTOSAVE_PREFIX = "consorsoffice.workspace.autosave.v1.";
const RECOVERY_INDEX_KEY = "consorsoffice.workspace.recovery.index.v1";

function recoveryShell(records, deleted = [], opened = []) {
  return {
    open_document_window: (args) => { opened.push(args); return { windowId: "w-opened" }; },
    list_recovery_snapshots: () => [...records.values()].map(({ id, module, title, savedAt, payloadJson }) => ({
      id, module, title, savedAt, bytes: payloadJson.length,
    })),
    load_recovery_snapshot: ({ id }) => (records.has(id) ? { payloadJson: records.get(id).payloadJson } : null),
    save_recovery_snapshot: (args) => { records.set(args.id, args); return true; },
    delete_recovery_snapshot: (args) => { deleted.push(args.id); return records.delete(args.id); },
    report_window_state: () => null,
    get_workspace_bootstrap: () => null,
  };
}

function parityRow(markdown, group, command) {
  for (const line of markdown.split(/\r?\n/)) {
    if (!line.startsWith("| ")) continue;
    const cells = line.slice(2, -2).split("|").map((cell) => cell.trim());
    if (cells.length === 6 && cells[0] === group && cells[1] === command) {
      return { ours: cells[2], status: cells[3], evidence: cells[4], memo: cells[5] };
    }
  }
  return null;
}

test("version history stays out of scope in DOC/SHEET/SLIDE/Pages and HWP history/compare names agree", () => {
  for (const file of ["doc.md", "sheet.md", "slide.md"]) {
    const row = parityRow(read(`docs/parity/${file}`), "파일", "정보 ▸ 버전 기록");
    assert.ok(row, `${file} has the 버전 기록 row`);
    assert.equal(row.ours, "—", `${file} has no version history UI`);
    assert.equal(row.status, "범위 밖", `${file} keeps version history out of scope`);
    assert.match(row.evidence, /PD-416/);
  }
  const pages = parityRow(read("docs/parity/pages.md"), "파일", "복제·이름 변경·다음으로 이동·되돌리기(버전)");
  assert.ok(pages);
  assert.equal(pages.status, "범위 밖");
  assert.match(pages.evidence, /PD-416/);

  const office = read("docs/office-parity.md");
  assert.match(office, /\|\s*클라우드·계정\s*\|[^\n]*버전 기록[^\n]*PD-393, PD-416/);

  const hwp = read("docs/parity/hwp.md");
  for (const [command, id] of [["문서 비교", "edit:compare-documents"], ["문서 이력 관리", "edit:document-history"]]) {
    const row = parityRow(hwp, "검토", command);
    assert.ok(row, `hwp.md has ${command}`);
    assert.equal(row.status, "같음");
    assert.match(row.evidence, new RegExp(id));
  }
  const staticMenu = read("apps/hwp-studio/index.html");
  const review = staticMenu.slice(staticMenu.indexOf('data-menu="review"'), staticMenu.indexOf('data-menu="tool"'));
  assert.ok(review.includes('data-cmd="edit:document-history"'));
  assert.ok(review.includes('data-cmd="edit:compare-documents"'));

  for (const rel of ["crates/consorsoffice-app/ui/index.html", "crates/consorsoffice-app/ui/ribbon-catalog.js"]) {
    assert.equal(read(rel).includes("버전 기록"), false, `${rel} has no orphan version history entry`);
  }
  assert.equal(/버전 기록/.test(read("crates/consorsoffice-desktop/src/native_menu/items.rs")), false);
});

test("HWP native compare item is disabled and unrunnable in the embed profile while history remains available", async () => {
  const h = await createWorkspaceHarness({ search: "?module=HWP&win=w-version-hwp-menu" });
  await flushAsyncTurns(10);
  const table = h.host.__CONSORSOFFICE_NATIVE_MENU_TABLE__;
  assert.equal(table.EMBED_UNAVAILABLE_EDITOR_IDS.has("tool:hwp-compare"), true);
  assert.equal(table.EMBED_UNAVAILABLE_EDITOR_IDS.has("tool:review-history"), false);
  byId(h, "app").dataset.hwpEmbed = "true";
  assert.equal(table.allowsNativeMenuContext("tool:hwp-compare", h.document, null, "HWP"), false);
  assert.equal(table.allowsNativeMenuContext("tool:review-history", h.document, null, "HWP"), true);
  assert.equal(h.host.__CONSORSOFFICE_NATIVE_MENU__("tool:hwp-compare"), false);
  assert.equal(h.host.__CONSORSOFFICE_NATIVE_MENU__("tool:review-history"), true);
});

test("DOC compare rejects empty and corrupt targets and combined revisions survive save payload and acceptance", async () => {
  let state = "ok";
  const h = await createWorkspaceHarness({
    search: "?module=DOC&win=w-version-doc-compare",
    tauriInvoke: async (command, args) => {
      if (command === "get_workspace_bootstrap") {
        return JSON.stringify({ platform: "Win32", shortcutModifier: "Ctrl", sheetSessions: false, openTabs: [] });
      }
      if (command === "run_smart_assistant") {
        const body = JSON.parse(args.payload);
        if (body.action !== "compare_documents") return null;
        if (state === "corrupt") throw new Error("손상된 문서를 읽을 수 없습니다.");
        return JSON.stringify({
          status: "OK", truncated: false, maxParagraphs: 512, beforeCount: body.before.length, afterCount: 2, warning: "",
          summary: { unchanged: 0, removed: 1, added: 1 },
          lines: [{ kind: "removed", text: "이전 문단" }, { kind: "added", text: "새 문단" }],
        });
      }
      return null;
    },
  });
  await flushAsyncTurns(10);
  const editor = byId(h, "doc-editor");
  editor.replaceChildren();
  const para = h.document.createElement("p");
  para.textContent = "이전 문단";
  editor.appendChild(para);

  const cmp = h.host.__CONSORSOFFICE_DOC_COMPARE__;
  assert.equal(h.host.__CONSORSOFFICE_NATIVE_MENU__("tool:doc-compare"), true);
  assert.equal(await cmp.compareBytes("empty.docx", new Uint8Array(0)), null);
  assert.match(byId(h, "doc-compare-status").textContent, /빈 파일/);
  assert.equal(byId(h, "btn-doc-compare-combine").disabled, true);

  state = "corrupt";
  assert.equal(await cmp.compareBytes("broken.docx", new Uint8Array([1, 2, 3])), null);
  assert.match(byId(h, "doc-compare-status").textContent, /손상/);
  assert.equal(byId(h, "btn-doc-compare-combine").disabled, true);
  assert.equal(editor.querySelector("ins, del"), null, "failed compare leaves the document untouched");

  state = "ok";
  const result = await cmp.compareBytes("rev2.docx", new Uint8Array([0x50, 0x4b, 0x03, 0x04]));
  assert.equal(result.summary.added, 1);
  assert.equal(byId(h, "btn-doc-compare-combine").disabled, false);
  assert.equal(cmp.combineIntoDocument(), true);
  const del = editor.querySelector("del.eo-rev-del[data-eo-rev-id]");
  const ins = editor.querySelector("ins.eo-rev-ins[data-eo-rev-id]");
  assert.ok(del && ins, "combined diff became tracked revisions");
  const saved = h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(editor);
  const revisions = saved.flatMap((block) => block.runs || []).map((run) => run.revision).filter(Boolean);
  assert.deepEqual([...new Set(revisions.map((rev) => rev.kind))].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)), ["delete", "insert"]);

  const notes = h.host.__CONSORSOFFICE_DOC_NOTES_API__;
  assert.equal(notes.acceptRevision(Number(ins.dataset.eoRevId)).changed, true);
  assert.equal(notes.acceptAllRevisions().changed, true);
  assert.equal(editor.querySelectorAll("ins[data-eo-rev-id], del[data-eo-rev-id]").length, 0);
  assert.equal(editor.textContent, "새 문단");
});

test("DOC track changes accept/reject keeps metadata and rejects malformed revision ids", async () => {
  const selection = createSelection();
  const h = await createWorkspaceHarness({ selection, search: "?module=DOC&win=w-version-track" });
  await flushAsyncTurns(10);
  const { document } = h;
  const host = document.defaultView;
  const editor = byId(h, "doc-editor");
  const api = host.__CONSORSOFFICE_DOC_NOTES_API__;
  const savePayload = host.__CONSORSOFFICE_SAVE_PAYLOAD__;

  editor.replaceChildren();
  const p1 = build(document, editor, p("원본 문장"));
  api.toggleTrackChanges(true);
  selection.addRange(rangeOf(p1.firstChild, 0, p1.firstChild, 2));
  api.recordDeletion(selection.getRangeAt(0), "검토자", "2026-12-25T00:00:00Z");
  const tail = p1.lastChild;
  selection.addRange(rangeOf(tail, tail.data.length, tail, tail.data.length));
  api.recordInsertion(" 추가", "검토자", "2026-12-25T00:05:00Z");

  const delEl = editor.querySelector("del.eo-rev-del[data-eo-rev-id]");
  const insEl = editor.querySelector("ins.eo-rev-ins[data-eo-rev-id]");
  assert.equal(delEl.textContent, "원본");
  assert.equal(insEl.textContent, " 추가");
  const saved = savePayload.collectDocBlocks(editor);
  const revisions = saved.flatMap((block) => block.runs || []).map((run) => run.revision).filter(Boolean);
  assert.equal(revisions.length, 2);
  assert.ok(revisions.every((rev) => rev.author === "검토자" && rev.date.startsWith("2026-12-25T00:")));

  assert.equal(api.rejectRevision(Number(delEl.dataset.eoRevId)).changed, true);
  assert.equal(api.acceptRevision(Number(insEl.dataset.eoRevId)).changed, true);
  assert.equal(p1.textContent, "원본 문장 추가");

  const malformed = document.createElement("ins");
  malformed.dataset.eoRevId = "-1";
  malformed.dataset.eoRevAuthor = "손상";
  malformed.textContent = "깨짐";
  p1.appendChild(malformed);
  assert.equal(api.acceptRevision(-1).changed, false);
  assert.equal(JSON.stringify(savePayload.collectDocBlocks(editor)).includes('"id":-1'), false);
});

test("workspace recovery roundtrips Pages, preserves module names, and rejects expired or corrupt records", async () => {
  const storage = createMemoryStorage();
  const first = await createWorkspaceHarness({
    search: "?module=DOC&flavor=pages&win=w-version-pages",
    localStorage: storage,
  });
  await flushAsyncTurns(10);
  typeIntoDocParagraph(first.document, "Pages 버전 왕복");
  first.advanceTimers(3000);
  await flushAsyncTurns(10);
  const index = JSON.parse(storage.getItem(RECOVERY_INDEX_KEY) || "[]");
  assert.ok(index.some((entry) => entry.id === "w-version-pages" && entry.module === "PAGES"));

  const second = await createWorkspaceHarness({
    search: "?module=DOC&flavor=pages&win=w-version-pages",
    localStorage: storage,
  });
  await flushAsyncTurns(12);
  assert.match(byId(second, "doc-editor").textContent, /Pages 버전 왕복/);
  assert.equal(byId(second, "doc-editor").dataset.eoDocFlavor, "pages");

  const recApi = second.host.__CONSORSOFFICE_WORKSPACE_RECOVERY__;
  for (const module of ["DOC", "SHEET", "SLIDE", "HWP", "PAGES"]) {
    assert.equal(recApi.normalizeMeta({ id: "w-module", module, title: "문서", savedAt: Date.now() })?.module, module);
  }
  assert.equal(recApi.normalizeMeta({ id: "../evil", module: "DOC", title: "문서", savedAt: Date.now() }), null);
  assert.equal(recApi.normalizeMeta({ id: "w-module", module: "START", title: "문서", savedAt: Date.now() }), null);
  assert.equal(recApi.readBrowserRecovery(storage, "../evil"), null);

  const staleKey = `${AUTOSAVE_PREFIX}w-version-stale`;
  const stale = {
    version: 1, savedAt: Date.now() - 8 * 24 * 60 * 60 * 1000, dirty: true, baseline: "x",
    snapshot: { activeModule: "DOC", docTabs: { DOC: { editorNodes: [{ t: "el", tag: "p", attrs: {}, data: {}, style: {}, children: [{ t: "text", v: "STALE-TEXT" }] }], layoutStyle: {} } }, sheets: {}, slides: [] },
  };
  const staleStorage = createMemoryStorage({ [staleKey]: JSON.stringify(stale) });
  const staleHarness = await createWorkspaceHarness({ search: "?module=DOC&win=w-version-stale", localStorage: staleStorage });
  await flushAsyncTurns(10);
  assert.equal(staleStorage.getItem(staleKey), null, "expired record is removed");
  assert.equal(byId(staleHarness, "doc-editor").textContent.includes("STALE-TEXT"), false);
  assert.match(byId(staleHarness, "status-command-feedback").textContent, /만료/);

  for (const [id, raw, pattern] of [
    ["w-version-corrupt-json", "{not json", /읽을 수 없어/],
    ["w-version-corrupt-shape", JSON.stringify({
      version: 1, savedAt: Date.now(), dirty: true,
      snapshot: { activeModule: "DOC", docTabs: { DOC: { editorNodes: [{ t: "el", tag: "script", attrs: {}, data: {}, children: [] }], layoutStyle: {} } }, sheets: {}, slides: [] },
    }), /형식이 올바르지/],
  ]) {
    const key = `${AUTOSAVE_PREFIX}${id}`;
    const badStorage = createMemoryStorage({ [key]: raw });
    const bad = await createWorkspaceHarness({ search: `?module=DOC&win=${id}`, localStorage: badStorage });
    await flushAsyncTurns(10);
    assert.equal(badStorage.getItem(key), null, `${id} record is removed`);
    assert.match(byId(bad, "status-command-feedback").textContent, pattern);
    assert.equal(byId(bad, "doc-editor").querySelector("script"), null);
  }
});

test("temporary handoff recovery records are cleaned after a clean duplicate opens in desktop and browser", async () => {
  const records = new Map();
  const deleted = [];
  const opened = [];
  const desktopSource = await createWorkspaceHarness({
    search: "?module=DOC&win=w-version-clean-src",
    shellCommands: recoveryShell(records, deleted, opened),
    localStorage: createMemoryStorage(),
  });
  await flushAsyncTurns(10);
  desktopSource.document.querySelector('.md-item[data-studio-menu-cmd="view-new-window"]').click();
  await flushAsyncTurns(10);
  const copyId = [...records.keys()][0];
  assert.ok(copyId, "desktop clean duplicate stored a temporary record");
  assert.equal(JSON.parse(records.get(copyId).payloadJson).dirty, false);

  const desktopCopy = await createWorkspaceHarness({
    search: `?module=DOC&win=w-version-clean-copy&recover=${copyId}`,
    shellCommands: recoveryShell(records, deleted, opened),
    localStorage: createMemoryStorage(),
  });
  await flushAsyncTurns(20);
  assert.equal(records.has(copyId), false, "desktop temporary copy record is removed");
  assert.ok(deleted.includes(copyId));
  assert.match(byId(desktopCopy, "status-command-feedback").textContent, /복원/);

  const browserStorage = createMemoryStorage();
  const browserOpened = [];
  const browserSource = await createWorkspaceHarness({
    search: "?module=DOC&win=w-version-clean-browser-src",
    protocol: "http:",
    open: (url) => { browserOpened.push(url); return {}; },
    localStorage: browserStorage,
  });
  await flushAsyncTurns(10);
  browserSource.document.querySelector('.md-item[data-studio-menu-cmd="view-new-window"]').click();
  await flushAsyncTurns(20);
  assert.equal(browserOpened.length, 1);
  const browserCopyId = new URLSearchParams(browserOpened[0].split("?")[1]).get("recover");
  assert.ok(browserCopyId);
  assert.ok(browserStorage.getItem(`${AUTOSAVE_PREFIX}${browserCopyId}`), "browser clean duplicate stored a temporary record");
  assert.ok(JSON.parse(browserStorage.getItem(RECOVERY_INDEX_KEY) || "[]").some((entry) => entry.id === browserCopyId));

  const browserCopy = await createWorkspaceHarness({
    search: `?module=DOC&win=w-version-clean-browser-copy&recover=${browserCopyId}`,
    protocol: "http:",
    open: () => ({}),
    localStorage: browserStorage,
  });
  await flushAsyncTurns(20);
  assert.equal(browserStorage.getItem(`${AUTOSAVE_PREFIX}${browserCopyId}`), null, "browser temporary copy record is removed");
  assert.equal(JSON.parse(browserStorage.getItem(RECOVERY_INDEX_KEY) || "[]").some((entry) => entry.id === browserCopyId), false);
  assert.match(byId(browserCopy, "status-command-feedback").textContent, /복원/);
});
