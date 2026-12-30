import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createMemoryStorage, typeIntoDocParagraph } from "./test-support/modules.mjs";

// PD-1140: PDF·Pages 새 창 동일 문서 실시간 버퍼 공유
// (동시 편집 동기화, 독립 보기(스크롤·페이지·선택·양식 패널), 교차 창 실행 취소/다시 실행,
// 저장/다른 이름 저장/제목(:1/:2), 창 전환, 동료 창 즉시 닫기, 단독 복귀 시 접미사 제거,
// Pages 나누기 공존 및 워드 기준 보기 ▸ 창 리본 7종, PDF 클론 세션 연결, PD-561 복구 독립성,
// Fail-Closed 모듈·크기·프로토타입·DOM·URL·파일명 경계 검증).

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

function makeShell(overrides = {}) {
  const calls = [];
  const commands = {};
  for (const name of [
    "open_document_window", "arrange_document_windows", "open_file_in_new_window", "take_pending_open",
    "report_window_state", "close_current_window", "list_recent_documents", "clear_recent_documents",
    "open_recent_document", "report_menu_state", "end_close_prompt", "ack_close_prompt", "confirm_close",
    "quit_app", "abandon_tracked_open", "list_document_windows", "focus_document_window",
    "save_recovery_snapshot", "list_recovery_snapshots", "load_recovery_snapshot", "delete_recovery_snapshot",
    "pdf_edit_open", "pdf_edit_apply", "pdf_edit_save", "pdf_edit_split_merge",
  ]) {
    commands[name] = (args) => {
      calls.push({ name, args });
      return overrides[name] ? overrides[name](args) : null;
    };
  }
  return { commands, calls };
}

function seedPdfContent(document, { heading = "공유 PDF 보고서", body = "원본 PDF 본문 1페이지", pages = 3 } = {}) {
  const card = document.getElementById("pdf-page-card");
  const h3 = card.querySelector("h3");
  h3.textContent = heading;
  let p = card.querySelector("p:not(#pdf-form-status)");
  if (!p) {
    p = document.createElement("p");
    const status = document.getElementById("pdf-form-status");
    if (status && status.parentElement === card) status.before(p);
    else card.appendChild(p);
  }
  p.textContent = body;
  const pageList = Array.from({ length: pages }, (_, i) => ({ pageNumber: i + 1, text: `페이지 ${i + 1} 본문` }));
  document.defaultView.__CONSORSOFFICE_RESTORE_SNAPSHOT__({
    activeModule: "PDF",
    pdfRotationDeg: 0,
    pdfStudio: {
      stampValue: "승인필",
      stampBadge: "",
      watermarkInput: "",
      watermarkLayer: "",
      applicant: "",
      dept: "",
      formFields: [{ name: "contractNo", value: "C-100" }],
      formVisible: false,
      highlightInput: "",
      highlightKind: "highlight",
      highlightColor: "#FFFF00",
      cardHeadingNodes: [{ t: "text", v: heading }],
      cardBodyParagraphsNodes: [[{ t: "text", v: body }]],
      formStatus: "",
      highlightText: "",
      splitMergeText: "",
      outlines: [{ title: "1장 개요", page: 1 }, { title: "2장 상세", page: 2 }],
      pages: pageList,
      currentPage: 1,
    },
    docTabs: { DOC: null, HWP: null },
    sheets: {},
    slides: [],
  });
}

test("PD-1140 Pages shared windows sync edits, undo/redo, split coexistence, Save/Save As, :1/:2 titles, Switch Windows, and peer close", async () => {
  const storage = createMemoryStorage();
  const SharedBC = createSharedChannelBus();
  const recoveryStore = new Map();
  const openedWindows = [];
  const focused = [];

  const shell1 = makeShell({
    save_recovery_snapshot: (args) => { recoveryStore.set(args.id, args); return true; },
    load_recovery_snapshot: (args) => (recoveryStore.has(args.id) ? { payloadJson: recoveryStore.get(args.id).payloadJson } : null),
    delete_recovery_snapshot: (args) => { recoveryStore.delete(args.id); return true; },
    open_document_window: (args) => { openedWindows.push(args); return { status: "opened" }; },
    list_document_windows: () => [
      { id: "w-pages-1", title: "기획서.pages:1", active: true },
      { id: "w-pages-2", title: "기획서.pages:2", active: false },
    ],
    focus_document_window: (args) => { focused.push(args.windowId); return true; },
  });

  const w1 = await createWorkspaceHarness({
    search: "?module=DOC&flavor=pages&win=w-pages-1",
    localStorage: storage,
    shellCommands: shell1.commands,
    hostEnvExtras: { BroadcastChannel: SharedBC },
  });
  w1.host.__CONSORSOFFICE_WINDOW_BRIDGE__.instance.setDocumentName("기획서.pages", "DOC");
  typeIntoDocParagraph(w1.document, "Pages 초기 문단");
  await flushAsyncTurns(6);

  // Verify Pages View ribbon tab exposes the Word-standard 7-command 창 group.
  const viewTabBtn = w1.document.querySelector('#eo-ribbon-tabs .eo-ribbon-tab[data-ribbon-tab="view"]');
  assert.ok(viewTabBtn, "Pages ribbon has 보기 tab");
  viewTabBtn.click();
  await flushAsyncTurns(4);
  const winGroup = w1.document.querySelector('#eo-ribbon-tab-body .eo-ribbon-tab-group[aria-label="창"]');
  assert.ok(winGroup, "Pages 보기 tab has 창 group");
  const winLabels = [...winGroup.querySelectorAll(".eo-ribbon-btn")].map((b) => b.getAttribute("aria-label"));
  assert.deepEqual(winLabels, [
    "새 창",
    "모두 정렬",
    "나누기",
    "나란히 보기",
    "동시 스크롤",
    "창 위치 다시 정렬",
    "창 전환",
  ]);

  // Spawn Window 2 via 새 창 -> opens kind "PAGES" with sharedGroup.
  w1.document.querySelector('.md-item[data-studio-menu-cmd="view-new-window"]').click();
  await flushAsyncTurns(8);
  assert.equal(openedWindows.length, 1);
  assert.equal(openedWindows[0].kind, "PAGES");
  assert.match(openedWindows[0].sharedGroup, /^[A-Za-z0-9_-]{1,64}$/);
  assert.equal(w1.host.__CONSORSOFFICE_DOC_SHARED_BUFFER__.module(), "PAGES");

  const shell2 = makeShell({
    save_recovery_snapshot: (args) => { recoveryStore.set(args.id, args); return true; },
    load_recovery_snapshot: (args) => (recoveryStore.has(args.id) ? { payloadJson: recoveryStore.get(args.id).payloadJson } : null),
    delete_recovery_snapshot: (args) => { recoveryStore.delete(args.id); return true; },
    close_current_window: () => true,
  });

  const w2 = await createWorkspaceHarness({
    search: `?module=DOC&flavor=pages&win=w-pages-2&recover=${openedWindows[0].recover}&shared=${openedWindows[0].sharedGroup}`,
    localStorage: storage,
    shellCommands: shell2.commands,
    hostEnvExtras: { BroadcastChannel: SharedBC },
  });
  await flushAsyncTurns(10);

  // Titles show :1 and :2, and flavor stays "pages".
  assert.equal(w2.document.getElementById("doc-editor").dataset.eoDocFlavor, "pages");
  assert.match(w1.document.title, /기획서\.pages:1 — ConsorsOffice$/);
  assert.match(w2.document.title, /기획서\.pages:2 — ConsorsOffice$/);
  assert.match(w2.document.getElementById("doc-editor").textContent, /Pages 초기 문단/);

  // Independent scroll + Pages 나누기 coexistence.
  const scroll1 = w1.document.querySelector(".doc-scroll-container");
  const scroll2 = w2.document.querySelector(".doc-scroll-container");
  if (scroll1) scroll1.scrollTop = 120;
  if (scroll2) scroll2.scrollTop = 480;
  assert.equal(w2.host.__CONSORSOFFICE_DOC_SPLIT__.open(), true, "Pages supports 나누기 split view");

  // Live edit in Window 1 propagates to Window 2 (and Window 2's split mirror) while preserving scroll & flavor.
  const preSnap = w1.host.__CONSORSOFFICE_CAPTURE_SNAPSHOT__(false);
  typeIntoDocParagraph(w1.document, "Pages 창1 실시간 수정");
  w1.host.__CONSORSOFFICE_DOC_SHARED_BUFFER__.onLocalUndoRecord(preSnap);
  await flushAsyncTurns(10);

  assert.match(w2.document.getElementById("doc-editor").textContent, /Pages 창1 실시간 수정/);
  assert.match(w2.document.getElementById("doc-editor-split").textContent, /Pages 창1 실시간 수정/);
  assert.equal(w2.document.getElementById("doc-editor").dataset.eoDocFlavor, "pages");
  if (scroll2) assert.equal(scroll2.scrollTop, 480, "Window 2 scroll stays independent");

  // Cross-window Undo from Window 2 reverts Window 1 too.
  w2.host.__CONSORSOFFICE_NATIVE_MENU__("edit:undo");
  await flushAsyncTurns(10);
  assert.match(w1.document.getElementById("doc-editor").textContent, /Pages 초기 문단/);
  assert.match(w2.document.getElementById("doc-editor").textContent, /Pages 초기 문단/);

  // Cross-window Redo from Window 1 restores edit in both.
  w1.host.__CONSORSOFFICE_NATIVE_MENU__("edit:redo");
  await flushAsyncTurns(10);
  assert.match(w1.document.getElementById("doc-editor").textContent, /Pages 창1 실시간 수정/);
  assert.match(w2.document.getElementById("doc-editor").textContent, /Pages 창1 실시간 수정/);

  // Save As notification updates title & clean state in both windows.
  w1.host.__CONSORSOFFICE_WINDOW_BRIDGE__.instance.setDocumentName("기획서_최종.pages", "DOC");
  w1.host.__CONSORSOFFICE_DOC_SHARED_BUFFER__.notifySaved({ title: "기획서_최종.pages", saveAs: true });
  await flushAsyncTurns(8);
  assert.match(w2.document.title, /기획서_최종\.pages:2 — ConsorsOffice$/);

  // Switch Windows menu lists both and focuses target.
  w1.document.querySelector('.md-item[data-studio-menu-cmd="view-switch-windows"]').click();
  await flushAsyncTurns(6);
  const switchMenu = w1.document.getElementById("eo-doc-switch-windows-menu");
  assert.ok(switchMenu, "Switch Windows menu opens in Pages");
  const targetItem = [...switchMenu.querySelectorAll(".md-item")].find((el) => el.dataset.windowSwitchId === "w-pages-2");
  assert.ok(targetItem);
  targetItem.click();
  await flushAsyncTurns(4);
  assert.deepEqual(focused, ["w-pages-2"]);

  // Peer close succeeds without confirm prompt and surviving Window 1 drops :1.
  await w2.host.__CONSORSOFFICE_CLOSE_REQUEST__();
  await flushAsyncTurns(8);
  assert.equal(shell2.calls.filter((c) => c.name === "confirm_close").length, 0);
  assert.equal(shell2.calls.filter((c) => c.name === "close_current_window").length, 1);
  assert.ok(!w1.document.title.includes(":1"), `surviving Pages window drops :1 (actual=${w1.document.title})`);
  assert.match(w1.document.title, /기획서_최종\.pages — ConsorsOffice$/);
});

test("PD-1140 PDF shared windows sync rotation, stamp/watermark/form/highlight, undo/redo, Save/Save As, :1/:2 titles, independent page/scroll/form panel, and cloned pdfEdit session", async () => {
  const storage = createMemoryStorage();
  const SharedBC = createSharedChannelBus();
  const recoveryStore = new Map();
  const openedWindows = [];
  const pdfApplyCalls2 = [];

  const shell1 = makeShell({
    save_recovery_snapshot: (args) => { recoveryStore.set(args.id, args); return true; },
    load_recovery_snapshot: (args) => (recoveryStore.has(args.id) ? { payloadJson: recoveryStore.get(args.id).payloadJson } : null),
    delete_recovery_snapshot: (args) => { recoveryStore.delete(args.id); return true; },
    open_document_window: (args) => { openedWindows.push(args); return { status: "opened" }; },
    pdf_edit_apply: (args) => ({ pages: 3, sources: 1, turn: args?.op?.degrees ?? 0 }),
  });

  const w1 = await createWorkspaceHarness({
    search: "?module=PDF&win=w-pdf-1",
    localStorage: storage,
    shellCommands: shell1.commands,
    hostEnvExtras: { BroadcastChannel: SharedBC },
  });
  w1.host.__CONSORSOFFICE_WINDOW_BRIDGE__.instance.setDocumentName("계약서.pdf", "PDF");
  seedPdfContent(w1.document);
  await flushAsyncTurns(6);

  // Trigger 새 창 via #btn-pdf-new-window toolbar button.
  const btnNew = w1.document.getElementById("btn-pdf-new-window");
  assert.ok(btnNew, "PDF toolbar has #btn-pdf-new-window");
  btnNew.click();
  await flushAsyncTurns(10);
  assert.equal(openedWindows.length, 1);
  assert.equal(openedWindows[0].kind, "PDF");
  assert.match(openedWindows[0].sharedGroup, /^[A-Za-z0-9_-]{1,64}$/);

  const shell2 = makeShell({
    save_recovery_snapshot: (args) => { recoveryStore.set(args.id, args); return true; },
    load_recovery_snapshot: (args) => (recoveryStore.has(args.id) ? { payloadJson: recoveryStore.get(args.id).payloadJson } : null),
    delete_recovery_snapshot: (args) => { recoveryStore.delete(args.id); return true; },
    close_current_window: () => true,
    pdf_edit_apply: (args) => {
      pdfApplyCalls2.push(args);
      return { pages: 3, sources: 1, turn: args?.op?.degrees ?? 0 };
    },
  });

  const w2 = await createWorkspaceHarness({
    search: `?module=PDF&win=w-pdf-2&recover=${openedWindows[0].recover}&shared=${openedWindows[0].sharedGroup}`,
    localStorage: storage,
    shellCommands: shell2.commands,
    hostEnvExtras: { BroadcastChannel: SharedBC },
  });
  await flushAsyncTurns(10);

  // Titles show :1 and :2; cloned pdfEdit session was attached via pdf_edit_apply.
  assert.match(w1.document.title, /계약서\.pdf:1 — ConsorsOffice$/);
  assert.match(w2.document.title, /계약서\.pdf:2 — ConsorsOffice$/);
  assert.ok(pdfApplyCalls2.length >= 1, "Window 2 attached cloned Rust PdfEdits session");

  // Set independent view state on Window 2: page 3, form panel visible, scrollTop = 340.
  w2.host.__CONSORSOFFICE_MODULE_FIND_HOOKS__.goToPdfPage(3);
  w2.document.getElementById("btn-pdf-form-toggle").click();
  const pane2 = w2.document.getElementById("pane-pdf");
  pane2.scrollTop = 340;
  assert.equal(w2.host.__CONSORSOFFICE_MODULE_FIND_HOOKS__.getPdfCurrentPage(), 3);
  assert.equal(w2.document.getElementById("pdf-acroform-grid").hidden, false);
  assert.equal(w1.host.__CONSORSOFFICE_MODULE_FIND_HOOKS__.getPdfCurrentPage(), 1);
  assert.equal(w1.document.getElementById("pdf-acroform-grid").hidden, true);

  // Rotate + Stamp + Watermark + Form edit in Window 1 -> live sync into Window 2.
  w1.document.getElementById("btn-pdf-rotate").click();
  await flushAsyncTurns(10);
  assert.equal(w2.document.getElementById("pdf-rotation-badge").textContent, "회전: 90°");

  w1.document.getElementById("pdf-stamp-select").value = "대외비";
  w1.document.getElementById("pdf-watermark-input").value = "사내 검토용";
  w1.document.getElementById("pdf-form-applicant").value = "홍길동";
  w1.document.getElementById("pdf-form-dept").value = "법무팀";
  const extInput1 = w1.document.querySelector('#pdf-form-extracted input[data-pdf-form-field="contractNo"]');
  assert.ok(extInput1);
  extInput1.value = "C-2026-99";
  w1.document.getElementById("btn-pdf-apply").click();
  await flushAsyncTurns(10);

  assert.equal(w2.document.getElementById("pdf-stamp-badge").textContent, "대외비");
  assert.equal(w2.document.getElementById("pdf-watermark-layer").textContent, "사내 검토용");
  assert.equal(w2.document.getElementById("pdf-form-applicant").value, "홍길동");
  assert.equal(w2.document.getElementById("pdf-form-dept").value, "법무팀");
  assert.equal(w2.document.querySelector('#pdf-form-extracted input[data-pdf-form-field="contractNo"]').value, "C-2026-99");

  // Window 2 independent view state (page 3, formVisible=true, scrollTop=340) is untouched!
  assert.equal(w2.host.__CONSORSOFFICE_MODULE_FIND_HOOKS__.getPdfCurrentPage(), 3);
  assert.equal(w2.document.getElementById("pdf-acroform-grid").hidden, false);
  assert.equal(pane2.scrollTop, 340);

  // Cross-window Undo from Window 2 reverts Window 1's stamp/watermark/form apply.
  w2.document.activeElement?.blur?.();
  w2.host.__CONSORSOFFICE_NATIVE_MENU__("edit:undo");
  await flushAsyncTurns(10);
  assert.equal(w1.document.getElementById("pdf-watermark-layer").textContent, "");
  assert.equal(w2.document.getElementById("pdf-watermark-layer").textContent, "");

  // Cross-window Redo from Window 1 restores it in both.
  w1.document.activeElement?.blur?.();
  w1.host.__CONSORSOFFICE_NATIVE_MENU__("edit:redo");
  await flushAsyncTurns(10);
  assert.equal(w1.document.getElementById("pdf-watermark-layer").textContent, "사내 검토용");
  assert.equal(w2.document.getElementById("pdf-watermark-layer").textContent, "사내 검토용");

  // Save As notification updates peer title and clears dirty state.
  w1.host.__CONSORSOFFICE_WINDOW_BRIDGE__.instance.setDocumentName("계약서-편집.pdf", "PDF");
  w1.host.__CONSORSOFFICE_DOC_SHARED_BUFFER__.notifySaved({ title: "계약서-편집.pdf", saveAs: true });
  await flushAsyncTurns(8);
  assert.match(w2.document.title, /계약서-편집\.pdf:2 — ConsorsOffice$/);

  // Peer close skips confirm prompt and drops :1 on surviving Window 1.
  await w2.host.__CONSORSOFFICE_CLOSE_REQUEST__();
  await flushAsyncTurns(8);
  assert.equal(shell2.calls.filter((c) => c.name === "confirm_close").length, 0);
  assert.equal(shell2.calls.filter((c) => c.name === "close_current_window").length, 1);
  assert.ok(!w1.document.title.includes(":1"));
  assert.match(w1.document.title, /계약서-편집\.pdf — ConsorsOffice$/);
});

test("PD-1140 Fail-Closed boundaries: module isolation (DOC vs PAGES vs PDF), malicious PDF payloads, size caps, and standalone ?recover isolation", async () => {
  const storage = createMemoryStorage();
  const SharedBC = createSharedChannelBus();
  const wPdf = await createWorkspaceHarness({
    search: "?module=PDF&win=w-fc-pdf&shared=grp-fc-1",
    localStorage: storage,
    hostEnvExtras: { BroadcastChannel: SharedBC },
  });
  seedPdfContent(wPdf.document, { heading: "안전 PDF", body: "원본 본문" });
  wPdf.host.__CONSORSOFFICE_DOC_SHARED_BUFFER__.join("grp-fc-1");
  await flushAsyncTurns(4);

  const utils = wPdf.host.__CONSORSOFFICE_DOC_SHARED_BUFFER_UTILS__;
  assert.equal(utils.SHARED_MODULES.has("PDF"), true);
  assert.equal(utils.SHARED_MODULES.has("PAGES"), true);

  // Direct validator Fail-Closed checks.
  assert.equal(utils.isSafePdfState(null), false);
  assert.equal(utils.isSafePdfState({ pdfRotationDeg: 45, pdfStudio: {} }), false, "invalid rotation rejected");
  assert.equal(utils.isSafePdfState({ pdfRotationDeg: 0, pdfStudio: JSON.parse('{"__proto__":{"polluted":true}}') }), false, "prototype key rejected");
  assert.equal(
    utils.isSafePdfState({ pdfRotationDeg: 0, pdfStudio: { highlightInput: "bad\nline" } }),
    false,
    "control char in highlight rejected",
  );
  assert.equal(
    utils.isSafePdfState({ pdfRotationDeg: 0, pdfStudio: { highlightColor: "red" } }),
    false,
    "non-hex highlight color rejected",
  );
  assert.equal(
    utils.isSafePdfState({
      pdfRotationDeg: 0,
      pdfStudio: { cardHeadingNodes: [{ t: "el", tag: "script", attrs: {}, children: [] }] },
    }),
    false,
    "blocked script tag in PDF heading rejected",
  );
  assert.equal(
    utils.isSafePdfState({
      pdfRotationDeg: 0,
      pdfStudio: { cardBodyParagraphsNodes: [[{ t: "el", tag: "p", attrs: { onclick: "alert(1)" }, children: [] }]] },
    }),
    false,
    "event handler attr in PDF body rejected",
  );
  assert.equal(
    utils.isSafePdfState({
      pdfRotationDeg: 0,
      pdfStudio: { outlines: [{ title: "bad", url: "javascript:alert(1)" }] },
    }),
    false,
    "javascript: URL in outline rejected",
  );
  assert.equal(
    utils.isSafePdfState({
      pdfRotationDeg: 0,
      pdfStudio: { outlines: [{ title: "bad", url: "file:///etc/passwd" }] },
    }),
    false,
    "file: URL in outline rejected",
  );
  assert.equal(
    utils.isSafePdfState({
      pdfRotationDeg: 0,
      pdfStudio: { formFields: Array.from({ length: 513 }, (_, i) => ({ name: `f${i}`, value: "x" })) },
    }),
    false,
    "excessive formFields rejected",
  );
  assert.equal(
    utils.isSafePagesDocTab({ editorNodes: [], layoutStyle: { eoDocFlavor: "doc-spoof" } }),
    false,
    "spoofed Pages flavor rejected",
  );

  // Cross-module packet injection (DOC packet sent onto PDF channel, and PAGES vs DOC isolation).
  const attacker = new SharedBC("consorsoffice-doc-shared-v1-grp-fc-1");
  attacker.postMessage({
    v: 1,
    module: "DOC",
    groupId: "grp-fc-1",
    msgId: "m-cross-1",
    sender: "v-attacker",
    type: "mutation",
    rev: 99,
    docTab: { editorNodes: [{ t: "text", v: "교차 모듈 오염" }] },
    title: "../evil.pdf",
  });
  attacker.postMessage({
    v: 1,
    module: "PDF",
    groupId: "grp-fc-1",
    msgId: "m-bad-rot",
    sender: "v-attacker",
    type: "mutation",
    rev: 100,
    pdfState: { pdfRotationDeg: 135, pdfStudio: { watermarkLayer: "오염" } },
    title: "../../etc/passwd",
  });
  await flushAsyncTurns(6);
  assert.equal(wPdf.document.getElementById("pdf-rotation-badge").textContent, "회전: 0°");
  assert.equal(wPdf.document.getElementById("pdf-watermark-layer").textContent, "");

  // DOC vs PAGES strict isolation on the same group ID.
  const wPages = await createWorkspaceHarness({
    search: "?module=DOC&flavor=pages&win=w-iso-pages&shared=grp-iso-1",
    localStorage: storage,
    hostEnvExtras: { BroadcastChannel: SharedBC },
  });
  const wDoc = await createWorkspaceHarness({
    search: "?module=DOC&win=w-iso-doc&shared=grp-iso-1",
    localStorage: storage,
    hostEnvExtras: { BroadcastChannel: SharedBC },
  });
  await flushAsyncTurns(6);
  typeIntoDocParagraph(wDoc.document, "DOC 전용 문단");
  await flushAsyncTurns(8);
  assert.equal(wPages.document.getElementById("doc-editor").textContent.includes("DOC 전용 문단"), false, "DOC edits never leak into PAGES window");

  // Standalone ?recover without shared stays isolated (PD-561 recovery contract).
  const standalonePdf = await createWorkspaceHarness({
    search: "?module=PDF&win=w-solo-pdf&recover=rec-solo-1",
    localStorage: storage,
    hostEnvExtras: { BroadcastChannel: SharedBC },
  });
  assert.equal(standalonePdf.host.__CONSORSOFFICE_DOC_SHARED_BUFFER__.groupId(), "");
  assert.equal(standalonePdf.host.__CONSORSOFFICE_DOC_SHARED_BUFFER__.isShared("PDF"), false);
});
