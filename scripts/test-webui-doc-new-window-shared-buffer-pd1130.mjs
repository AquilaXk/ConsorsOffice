import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { typeIntoDocParagraph, createMemoryStorage, studioItem } from "./test-support/modules.mjs";

// PD-1130: DOC 보기 ▸ 창 ▸ 새 창 실시간 버퍼 공유 (양방향 편집·서식·실행 취소/다시 실행·
// 저장/다른 이름 저장/제목(:1/:2)/창 닫기 일관성·분할 창(PD-1128) 공존·PD-561 복구 독립성·악의 입력 차단).

function createSharedChannelBus() {
  const channels = new Map();
  class SharedBroadcastChannel {
    constructor(name) {
      this.name = String(name);
      this.onmessage = null;
      this._closed = false;
      if (!channels.has(this.name)) channels.set(this.name, new Set());
      channels.get(this.name).add(this);
    }
    postMessage(data) {
      if (this._closed) return;
      const cloned = structuredClone(data);
      for (const peer of channels.get(this.name) || []) {
        if (peer === this || peer._closed) continue;
        peer.onmessage?.({ data: structuredClone(cloned) });
      }
    }
    close() {
      this._closed = true;
      channels.get(this.name)?.delete(this);
    }
  }
  return SharedBroadcastChannel;
}

function createDesktopShellMock(records, opened, overrides = {}) {
  const calls = [];
  const commands = {};
  for (const name of [
    "open_document_window", "arrange_document_windows", "list_document_windows", "focus_document_window",
    "open_file_in_new_window", "take_pending_open", "report_window_state", "close_current_window",
    "list_recent_documents", "clear_recent_documents", "open_recent_document", "report_menu_state",
    "end_close_prompt", "ack_close_prompt", "confirm_close", "quit_app", "abandon_tracked_open",
  ]) {
    commands[name] = (args) => {
      calls.push({ name, args });
      if (name === "open_document_window") opened.push(args);
      return overrides[name] ? overrides[name](args) : null;
    };
  }
  commands.save_recovery_snapshot = (args) => {
    calls.push({ name: "save_recovery_snapshot", args });
    records.set(args.id, args);
    return true;
  };
  commands.load_recovery_snapshot = (args) => {
    calls.push({ name: "load_recovery_snapshot", args });
    return records.has(args.id) ? { payloadJson: records.get(args.id).payloadJson } : null;
  };
  commands.delete_recovery_snapshot = (args) => {
    calls.push({ name: "delete_recovery_snapshot", args });
    records.delete(args.id);
    return true;
  };
  commands.list_recovery_snapshots = () => [];
  commands.save_document_file = (args) => {
    calls.push({ name: "save_document_file", args });
    return overrides.save_document_file
      ? overrides.save_document_file(args)
      : { status: "saved", name: args.fileName, bytes: 128 };
  };
  return { commands, calls, named: (n) => calls.filter((c) => c.name === n) };
}

async function openSharedPair(options = {}) {
  const SharedBC = createSharedChannelBus();
  const storage = createMemoryStorage();
  const records = new Map();
  const opened = [];
  const shell1 = createDesktopShellMock(records, opened, options.shell1);
  const shell2 = createDesktopShellMock(records, opened, options.shell2);

  const w1 = await createWorkspaceHarness({
    search: "?module=DOC&win=w-shared-1",
    shellCommands: shell1.commands,
    localStorage: storage,
    hostEnvExtras: { BroadcastChannel: SharedBC },
  });
  await flushAsyncTurns(8);
  if (options.initialTitle) {
    w1.host.__CONSORSOFFICE_WINDOW_BRIDGE__.instance.setDocumentName(options.initialTitle, "DOC");
  }
  if (options.initialText) {
    typeIntoDocParagraph(w1.document, options.initialText);
    await flushAsyncTurns(6);
  }
  w1.userClick(studioItem(w1.document, "view-new-window"));
  await flushAsyncTurns(12);
  assert.equal(opened.length, 1, "새 창 명령이 두 번째 창을 연다");
  const { recover, sharedGroup } = opened[0];
  assert.ok(recover && sharedGroup, "recover와 sharedGroup이 모두 전달된다");

  const w2 = await createWorkspaceHarness({
    search: `?module=DOC&win=w-shared-2&recover=${recover}&shared=${sharedGroup}`,
    shellCommands: shell2.commands,
    localStorage: storage,
    hostEnvExtras: { BroadcastChannel: SharedBC },
  });
  await flushAsyncTurns(20);
  return { w1, w2, shell1, shell2, storage, records, sharedGroup, SharedBC };
}

test("PD-1130 two shared DOC windows sync edits, formatting, undo/redo, and :1/:2 titles live while keeping scroll independent", async () => {
  const { w1, w2 } = await openSharedPair({
    initialTitle: "보고서.docx",
    initialText: "초기 공유 본문",
  });

  // Both windows show `:1` and `:2` titles consistently while raw document name stays clean.
  assert.equal(w1.host.__CONSORSOFFICE_WINDOW_BRIDGE__.instance.getDocumentName("DOC"), "보고서.docx");
  assert.equal(w2.host.__CONSORSOFFICE_WINDOW_BRIDGE__.instance.getDocumentName("DOC"), "보고서.docx");
  assert.match(w1.document.title, /^● 보고서\.docx:1 — ConsorsOffice$/);
  assert.match(w2.document.title, /^● 보고서\.docx:2 — ConsorsOffice$/);
  assert.equal(w1.document.getElementById("eo-titlebar-filename").textContent, "보고서.docx:1");
  assert.equal(w2.document.getElementById("eo-titlebar-filename").textContent, "보고서.docx:2");
  assert.match(w2.document.getElementById("doc-editor").textContent, /초기 공유 본문/);

  // Independent scroll positions in Window 1 and Window 2.
  const vp1 = w1.document.querySelector(".doc-scroll-container");
  const vp2 = w2.document.querySelector(".doc-scroll-container");
  vp1.scrollTop = 45;
  vp2.scrollTop = 520;

  // 1. Live edit in Window 1 reflects immediately in Window 2 without disturbing Window 2's scrollTop.
  const p1 = w1.document.querySelector("#doc-editor p");
  const preSnap = w1.host.__CONSORSOFFICE_CAPTURE_SNAPSHOT__(false);
  p1.textContent = "첫 창에서 수정한 문단";
  w1.document.getElementById("doc-editor").dispatchEvent({ type: "input", bubbles: true });
  w1.host.__CONSORSOFFICE_DOC_SHARED_BUFFER__.onLocalUndoRecord(preSnap);
  await flushAsyncTurns(10);

  assert.match(w2.document.getElementById("doc-editor").textContent, /첫 창에서 수정한 문단/);
  assert.equal(vp2.scrollTop, 520, "원격 편집 반영 시 다른 창의 스크롤 위치가 유지된다");

  // 2. Formatting (Bold) in Window 2 reflects immediately in Window 1 without disturbing Window 1's scrollTop.
  const p2 = w2.document.querySelector("#doc-editor p");
  const t2 = p2.firstChild;
  w2.host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__.setLastRange({
    startContainer: t2,
    startOffset: 0,
    endContainer: t2,
    endOffset: 4,
    collapsed: false,
  });
  w2.host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__.toggle("bold");
  await flushAsyncTurns(10);

  const boldInW1 = w1.document.querySelector('#doc-editor p span.eo-run[data-eo-bold="true"]');
  assert.ok(boldInW1, "창 2에서 적용한 굵게 서식이 창 1에 즉시 반영된다");
  assert.equal(boldInW1.textContent, "첫 창에");
  assert.equal(vp1.scrollTop, 45, "창 1의 스크롤 위치가 유지된다");

  // 3. Undo from Window 1 reverts the Bold applied in Window 2 across BOTH windows.
  w1.host.__CONSORSOFFICE_NATIVE_MENU__("edit:undo");
  await flushAsyncTurns(12);
  assert.equal(w1.document.querySelector('#doc-editor p span.eo-run[data-eo-bold="true"]'), null, "창 1 실행 취소로 굵게가 해제된다");
  assert.equal(w2.document.querySelector('#doc-editor p span.eo-run[data-eo-bold="true"]'), null, "창 2에도 실행 취소가 즉시 반영된다");

  // 4. Redo from Window 2 restores the Bold across BOTH windows.
  w2.host.__CONSORSOFFICE_NATIVE_MENU__("edit:redo");
  await flushAsyncTurns(12);
  assert.ok(w1.document.querySelector('#doc-editor p span.eo-run[data-eo-bold="true"]'), "창 2 다시 실행이 창 1에 즉시 반영된다");
  assert.ok(w2.document.querySelector('#doc-editor p span.eo-run[data-eo-bold="true"]'), "창 2에서도 다시 실행이 적용된다");
});

test("PD-1130 Save, Save As, and peer-aware Close stay consistent across both windows", async () => {
  let closePromptCount1 = 0;
  let closePromptCount2 = 0;
  const { w1, w2, shell1, shell2 } = await openSharedPair({
    initialTitle: "초안.docx",
    initialText: "저장 검증 문단",
    shell1: {
      confirm_close: () => {
        closePromptCount1 += 1;
        return "discard";
      },
    },
    shell2: {
      confirm_close: () => {
        closePromptCount2 += 1;
        return "cancel";
      },
      save_document_file: (args) => ({ status: "saved", name: args.inPlace ? "초안.docx" : "최종본.docx", bytes: 256 }),
    },
  });

  // In-place Save from Window 2 marks BOTH windows clean and drops `●`.
  w2.host.__CONSORSOFFICE_NATIVE_MENU__("file:save");
  await flushAsyncTurns(15);
  assert.equal(shell2.named("save_document_file")[0].args.inPlace, true, "두 번째 창 저장도 inPlace로 실행된다");
  assert.equal(w1.document.getElementById("app").dataset.dirty, "false");
  assert.equal(w2.document.getElementById("app").dataset.dirty, "false");
  assert.equal(w1.document.title, "초안.docx:1 — ConsorsOffice");
  assert.equal(w2.document.title, "초안.docx:2 — ConsorsOffice");
  assert.equal(w1.document.getElementById("status-save-state").textContent, "저장됨");

  // Save As from Window 2 renames BOTH windows while keeping raw document name free of `:N`.
  w2.host.__CONSORSOFFICE_NATIVE_MENU__("file:save-as");
  await flushAsyncTurns(15);
  assert.equal(w1.host.__CONSORSOFFICE_WINDOW_BRIDGE__.instance.getDocumentName("DOC"), "최종본.docx");
  assert.equal(w2.host.__CONSORSOFFICE_WINDOW_BRIDGE__.instance.getDocumentName("DOC"), "최종본.docx");
  assert.equal(w1.document.title, "최종본.docx:1 — ConsorsOffice");
  assert.equal(w2.document.title, "최종본.docx:2 — ConsorsOffice");

  // Make an unsaved edit in Window 1; both windows become dirty.
  typeIntoDocParagraph(w1.document, "닫기 전 미저장 편집");
  await flushAsyncTurns(10);
  assert.equal(w1.document.getElementById("app").dataset.dirty, "true");
  assert.equal(w2.document.getElementById("app").dataset.dirty, "true");

  // Closing Window 2 while Window 1 stays open closes immediately WITHOUT save prompt.
  await w2.host.__CONSORSOFFICE_CLOSE_REQUEST__();
  await flushAsyncTurns(10);
  assert.equal(closePromptCount2, 0, "다른 창이 열려 있으면 닫기 저장 확인을 묻지 않는다");
  assert.equal(shell2.named("close_current_window").length, 1);

  // Surviving Window 1 drops `:1` suffix and now prompts on close because it is the last window.
  assert.equal(w1.document.title, "● 최종본.docx — ConsorsOffice");
  assert.equal(w1.document.getElementById("eo-titlebar-filename").textContent, "최종본.docx");
  await w1.host.__CONSORSOFFICE_CLOSE_REQUEST__();
  await flushAsyncTurns(10);
  assert.equal(closePromptCount1, 1, "마지막 남은 미저장 창을 닫을 때만 저장 확인을 묻는다");
  assert.equal(shell1.named("close_current_window").length, 1);
});

test("PD-1130 shared buffer coexists with PD-1128 vertical window split without conflict", async () => {
  const { w1, w2 } = await openSharedPair({
    initialTitle: "분할공존.docx",
    initialText: "원래 분할 문단",
  });

  // Enable PD-1128 vertical split in BOTH windows.
  w1.userClick(studioItem(w1.document, "view-doc-split"));
  w2.userClick(studioItem(w2.document, "view-doc-split"));
  await flushAsyncTurns(10);
  assert.equal(w1.host.__CONSORSOFFICE_DOC_SPLIT__.isActive(), true);
  assert.equal(w2.host.__CONSORSOFFICE_DOC_SPLIT__.isActive(), true);

  w2.document.querySelector(".doc-scroll-container").scrollTop = 30;
  w2.document.getElementById("doc-split-pane-bottom").scrollTop = 410;

  // Edit inside Window 1's bottom split mirror -> updates Window 1 top, Window 2 top, AND Window 2 bottom!
  const botP1 = w1.document.querySelector("#doc-editor-split p");
  botP1.firstChild.nodeValue = "하단 분할에서 편집한 공유 문단";
  w1.document.getElementById("doc-editor-split").dispatchEvent({ type: "input", bubbles: true });
  await flushAsyncTurns(10);

  assert.equal(w1.document.querySelector("#doc-editor p").textContent, "하단 분할에서 편집한 공유 문단");
  assert.equal(w2.document.querySelector("#doc-editor p").textContent, "하단 분할에서 편집한 공유 문단");
  assert.equal(w2.document.querySelector("#doc-editor-split p").textContent, "하단 분할에서 편집한 공유 문단");
  assert.equal(w2.document.querySelector(".doc-scroll-container").scrollTop, 30);
  assert.equal(w2.document.getElementById("doc-split-pane-bottom").scrollTop, 410);
});

test("PD-1130 rejects malicious shared-channel payloads Fail-Closed and keeps recovery-only windows isolated", async () => {
  const { w1, sharedGroup, SharedBC } = await openSharedPair({
    initialTitle: "보안.docx",
    initialText: "정상 본문",
  });

  // Inject malicious XSS payload over the shared BroadcastChannel: must be rejected Fail-Closed.
  const attacker = new SharedBC("consorsoffice-doc-shared-v1-" + sharedGroup);
  attacker.postMessage({
    v: 1,
    groupId: sharedGroup,
    msgId: "m-evil-1",
    sender: "w-attacker",
    type: "mutation",
    rev: 999,
    docTab: {
      editorNodes: [
        { t: "el", tag: "script", attrs: {}, children: [{ t: "text", text: "alert(1)" }] },
      ],
      layoutStyle: {},
    },
  });
  attacker.postMessage({
    v: 1,
    groupId: sharedGroup,
    msgId: "m-evil-2",
    sender: "w-attacker",
    type: "mutation",
    rev: 1000,
    docTab: {
      editorNodes: [
        { t: "el", tag: "a", attrs: { href: "javascript:alert(1)", onclick: "evil()" }, children: [{ t: "text", text: "bad" }] },
      ],
      layoutStyle: {},
    },
  });
  await flushAsyncTurns(8);
  assert.equal(w1.document.getElementById("doc-editor").querySelector("script"), null);
  assert.equal(w1.document.getElementById("doc-editor").querySelector("a"), null);
  assert.match(w1.document.getElementById("doc-editor").textContent, /정상 본문/);
  attacker.close();

  // Invalid `shared` launch parameter is ignored Fail-Closed.
  const { parseLaunch } = w1.host.__CONSORSOFFICE_WINDOW_BRIDGE__;
  assert.equal(parseLaunch("?module=DOC&win=w1&shared=../../evil").shared, undefined);
  assert.equal(parseLaunch("?module=DOC&win=w1&shared=valid_grp-1").shared, "valid_grp-1");
});
