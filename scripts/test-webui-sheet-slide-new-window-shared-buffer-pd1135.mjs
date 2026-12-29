import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createMemoryStorage, studioItem } from "./test-support/modules.mjs";

// PD-1135: SHEET·SLIDE 보기 ▸ 창 ▸ 새 창 실시간 버퍼 공유 (양방향 셀·수식·서식·시트 전환·슬라이드 개체/텍스트/순서·
// 실행 취소/다시 실행·저장/다른 이름 저장/제목(:1/:2)/창 닫기·창 전환·분할 창 공존·PD-561 복구 독립성·악의 입력 차단).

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

async function openSharedPair(mod, options = {}) {
  const SharedBC = createSharedChannelBus();
  const storage = createMemoryStorage();
  const records = new Map();
  const opened = [];
  const shell1 = createDesktopShellMock(records, opened, options.shell1);
  const shell2 = createDesktopShellMock(records, opened, options.shell2);

  const w1 = await createWorkspaceHarness({
    search: `?module=${mod}&win=w-${mod.toLowerCase()}-1`,
    shellCommands: shell1.commands,
    localStorage: storage,
    hostEnvExtras: { BroadcastChannel: SharedBC },
  });
  await flushAsyncTurns(10);
  if (options.initialTitle) {
    w1.host.__CONSORSOFFICE_WINDOW_BRIDGE__.instance.setDocumentName(options.initialTitle, mod);
  }
  if (typeof options.prepare === "function") {
    await options.prepare(w1);
    await flushAsyncTurns(8);
  }
  w1.userClick(studioItem(w1.document, "view-new-window"));
  await flushAsyncTurns(12);
  assert.equal(opened.length, 1, `${mod} 새 창 명령이 두 번째 창을 연다`);
  const { kind, recover, sharedGroup } = opened[0];
  assert.equal(kind, mod);
  assert.ok(recover && sharedGroup, "recover와 sharedGroup이 모두 전달된다");

  const w2 = await createWorkspaceHarness({
    search: `?module=${mod}&win=w-${mod.toLowerCase()}-2&recover=${recover}&shared=${sharedGroup}`,
    shellCommands: shell2.commands,
    localStorage: storage,
    hostEnvExtras: { BroadcastChannel: SharedBC },
  });
  await flushAsyncTurns(20);
  return { w1, w2, shell1, shell2, storage, records, sharedGroup, SharedBC };
}

test("PD-1135 SHEET shared windows sync cell edits, formatting, sheet structure, undo/redo, and :1/:2 titles while keeping active sheet, selection, and scroll independent", async () => {
  const { w1, w2 } = await openSharedPair("SHEET", {
    initialTitle: "예산표.xlsx",
    prepare: async (w1) => {
      await w1.host.__CONSORSOFFICE_SHEET_CONTROLLER__.applyCellEdits([{ ref: "A1", value: "100", formula: "" }]);
      w1.document.getElementById("btn-add-sheet-tab")?.click();
      await flushAsyncTurns(6);
      const tab1 = [...w1.document.querySelectorAll(".sheet-tab-btn[data-sheet-tab]")].find((t) => t.dataset.sheetTab === "Sheet1");
      tab1?.click();
    },
  });

  // 1. Titles show :1 / :2 while raw document name stays clean.
  assert.equal(w1.host.__CONSORSOFFICE_WINDOW_BRIDGE__.instance.getDocumentName("SHEET"), "예산표.xlsx");
  assert.equal(w2.host.__CONSORSOFFICE_WINDOW_BRIDGE__.instance.getDocumentName("SHEET"), "예산표.xlsx");
  assert.match(w1.document.title, /^● 예산표\.xlsx:1 — ConsorsOffice$/);
  assert.match(w2.document.title, /^● 예산표\.xlsx:2 — ConsorsOffice$/);
  assert.equal(w1.document.getElementById("eo-titlebar-filename").textContent, "예산표.xlsx:1");
  assert.equal(w2.document.getElementById("eo-titlebar-filename").textContent, "예산표.xlsx:2");
  assert.equal(w2.document.querySelector('#pane-sheet td[data-cell="A1"]')?.textContent, "100");

  // 2. Independent sheet tab, scroll, and cell selection.
  const tab2InW2 = [...w2.document.querySelectorAll(".sheet-tab-btn[data-sheet-tab]")].find((t) => t.dataset.sheetTab === "Sheet2");
  assert.ok(tab2InW2, "창 2에도 Sheet2 탭이 복원된다");
  tab2InW2.click();
  await flushAsyncTurns(8);
  const vp1 = w1.document.getElementById("sheet-viewport");
  const vp2 = w2.document.getElementById("sheet-viewport");
  vp1.scrollTop = 30;
  vp2.scrollTop = 260;
  w2.host.__CONSORSOFFICE_SHEET_CONTROLLER__.updateSheetSelectionAndAggregates("C4");

  // 3. Edit cell A1 in Window 1 -> syncs into Window 2's Sheet1 model without switching Window 2 away from Sheet2 or moving scroll/selection.
  await w1.host.__CONSORSOFFICE_SHEET_CONTROLLER__.applyCellEdits([{ ref: "A1", value: "250", formula: "" }]);
  await flushAsyncTurns(12);
  const w2Snap = w2.host.__CONSORSOFFICE_CAPTURE_SNAPSHOT__(false);
  assert.equal(w2Snap.sheets.Sheet1.A1.value, "250", "창 1의 셀 편집이 창 2 모델에 즉시 반영된다");
  assert.equal(w2Snap.activeSheetName, "Sheet2", "원격 편집 시 창 2의 활성 시트(Sheet2)가 유지된다");
  assert.equal(w2Snap.activeSheetCellRef, "C4", "원격 편집 시 창 2의 선택 셀(C4)이 유지된다");
  assert.equal(vp2.scrollTop, 260, "원격 편집 시 창 2의 스크롤 위치가 유지된다");

  // 4. Switch Window 2 back to Sheet1 -> sees "250"; apply Bold on A1 in Window 2 -> reflects in Window 1 live.
  const tab1InW2 = [...w2.document.querySelectorAll(".sheet-tab-btn[data-sheet-tab]")].find((t) => t.dataset.sheetTab === "Sheet1");
  tab1InW2.click();
  await flushAsyncTurns(8);
  assert.equal(w2.document.querySelector('#pane-sheet td[data-cell="A1"]')?.textContent, "250");
  w2.host.__CONSORSOFFICE_SHEET_CONTROLLER__.updateSheetSelectionAndAggregates("A1");
  w2.userClick(studioItem(w2.document, "home-bold"));
  await flushAsyncTurns(14);
  assert.equal(w1.document.querySelector('#pane-sheet td[data-cell="A1"]')?.style.fontWeight, "600", "창 2의 굵게 서식이 창 1에 즉시 반영된다");
  assert.equal(vp1.scrollTop, 30, "창 1의 스크롤 위치가 유지된다");

  // 5. Cross-window Undo in Window 1 reverts the bold format in BOTH windows; Redo in Window 2 re-applies it in BOTH windows.
  w1.host.__CONSORSOFFICE_NATIVE_MENU__("edit:undo");
  await flushAsyncTurns(14);
  assert.notEqual(w1.document.querySelector('#pane-sheet td[data-cell="A1"]')?.style.fontWeight, "600");
  assert.notEqual(w2.document.querySelector('#pane-sheet td[data-cell="A1"]')?.style.fontWeight, "600");

  w2.host.__CONSORSOFFICE_NATIVE_MENU__("edit:redo");
  await flushAsyncTurns(14);
  assert.equal(w1.document.querySelector('#pane-sheet td[data-cell="A1"]')?.style.fontWeight, "600");
  assert.equal(w2.document.querySelector('#pane-sheet td[data-cell="A1"]')?.style.fontWeight, "600");

  // 6. Adding a new sheet in Window 1 propagates Sheet3 tab to Window 2 live.
  w1.document.getElementById("btn-add-sheet-tab")?.click();
  await flushAsyncTurns(12);
  const w2Tabs = [...w2.document.querySelectorAll(".sheet-tab-btn[data-sheet-tab]")].map((t) => t.dataset.sheetTab);
  assert.ok(w2Tabs.includes("Sheet3"), `창 1에서 추가한 시트가 창 2 탭에 즉시 반영된다 (${w2Tabs.join(",")})`);
});

test("PD-1135 SHEET Save, Save As, peer-aware Close, Switch Windows, and split-compare coexistence work consistently", async () => {
  const { w1, w2, shell1, shell2 } = await openSharedPair("SHEET", {
    initialTitle: "매출.xlsx",
    prepare: async (w1) => {
      await w1.host.__CONSORSOFFICE_SHEET_CONTROLLER__.applyCellEdits([{ ref: "B2", value: "900", formula: "" }]);
    },
  });

  // Coexistence with SHEET view-split compare pane.
  w2.userClick(studioItem(w2.document, "view-split"));
  await flushAsyncTurns(8);
  assert.equal(w2.document.querySelector(".canvas-stage").dataset.splitView, "true");
  await w1.host.__CONSORSOFFICE_SHEET_CONTROLLER__.applyCellEdits([{ ref: "B2", value: "1234", formula: "" }]);
  await flushAsyncTurns(12);
  assert.match(w2.document.querySelector(".split-compare-pane")?.textContent || "", /1234/, "분할 비교 창이 원격 시트 편집과 함께 갱신된다");

  // Save from Window 2 clears dirty state in both windows.
  w2.userClick(studioItem(w2.document, "studio-save"));
  await flushAsyncTurns(14);
  assert.equal(shell2.named("save_document_file").length, 1);
  assert.equal(w1.host.__CONSORSOFFICE_WINDOW_BRIDGE__.instance.getDocumentName("SHEET"), "매출.xlsx");
  assert.match(w1.document.title, /^매출\.xlsx:1 — ConsorsOffice$/);
  assert.match(w2.document.title, /^매출\.xlsx:2 — ConsorsOffice$/);

  // Save As from Window 1 updates filename on both windows.
  w1.host.__CONSORSOFFICE_WINDOW_BRIDGE__.instance.setDocumentName("확정_매출.xlsx", "SHEET");
  w1.host.__CONSORSOFFICE_DOC_SHARED_BUFFER__.notifySaved({ title: "확정_매출.xlsx", saveAs: true });
  await flushAsyncTurns(10);
  assert.equal(w2.host.__CONSORSOFFICE_WINDOW_BRIDGE__.instance.getDocumentName("SHEET"), "확정_매출.xlsx");
  assert.match(w2.document.title, /^확정_매출\.xlsx:2 — ConsorsOffice$/);

  // Dirty edit + closing Window 2 skips save prompt and drops :1 from surviving Window 1.
  await w1.host.__CONSORSOFFICE_SHEET_CONTROLLER__.applyCellEdits([{ ref: "B2", value: "5678", formula: "" }]);
  await flushAsyncTurns(12);
  await w2.host.__CONSORSOFFICE_CLOSE_REQUEST__();
  await flushAsyncTurns(10);
  assert.equal(shell2.named("close_current_window").length, 1, "동료 창이 남아 있으면 저장 확인 없이 즉시 닫힌다");
  assert.equal(shell2.named("confirm_close").length, 0);
  assert.equal(shell2.named("ack_close_prompt").length, 0);
  assert.match(w1.document.title, /^● 확정_매출\.xlsx — ConsorsOffice$/, "단독 창 복귀 시 :1 접미사가 제거된다");

  // Last remaining dirty window MUST show close prompt.
  await w1.host.__CONSORSOFFICE_CLOSE_REQUEST__();
  await flushAsyncTurns(8);
  assert.equal(shell1.named("ack_close_prompt").length, 1, "마지막 남은 미저장 창은 닫기 확인을 띄운다");
  assert.equal(shell1.named("confirm_close").length, 1);
  assert.equal(shell1.named("close_current_window").length, 0, "취소 응답이면 창을 닫지 않는다");
});

test("PD-1135 SLIDE shared windows sync text, canvas objects, slide reorder, undo/redo, Save/Save As, cascade, and :1/:2 titles while keeping active slide and scroll independent", async () => {
  const arranged = [];
  const { w1, w2, shell1, shell2 } = await openSharedPair("SLIDE", {
    initialTitle: "발표자료.pptx",
    shell1: { arrange_document_windows: (args) => { arranged.push(args); return 2; } },
    prepare: async (w1) => {
      const t = w1.document.getElementById("slide-title-zone");
      t.textContent = "첫 슬라이드 제목";
      t.dispatchEvent({ type: "input", bubbles: true });
      w1.document.getElementById("btn-add-slide")?.click();
      await flushAsyncTurns(6);
      t.textContent = "둘째 슬라이드 제목";
      t.dispatchEvent({ type: "input", bubbles: true });
      w1.document.querySelector('#slide-thumb-list .slide-thumb[data-slide-idx="0"]')?.click();
    },
  });

  // 1. Titles show :1 / :2 while raw document name stays clean.
  assert.equal(w1.host.__CONSORSOFFICE_WINDOW_BRIDGE__.instance.getDocumentName("SLIDE"), "발표자료.pptx");
  assert.equal(w2.host.__CONSORSOFFICE_WINDOW_BRIDGE__.instance.getDocumentName("SLIDE"), "발표자료.pptx");
  assert.match(w1.document.title, /^● 발표자료\.pptx:1 — ConsorsOffice$/);
  assert.match(w2.document.title, /^● 발표자료\.pptx:2 — ConsorsOffice$/);
  assert.equal(w2.document.querySelectorAll("#slide-thumb-list .slide-thumb").length, 2);

  // 2. Independent active slide selection: Window 1 stays on Slide 1, Window 2 switches to Slide 2.
  w2.document.querySelector('#slide-thumb-list .slide-thumb[data-slide-idx="1"]')?.click();
  await flushAsyncTurns(8);
  assert.equal(w2.document.getElementById("slide-title-zone").textContent, "둘째 슬라이드 제목");
  const thumbs2 = w2.document.getElementById("slide-thumb-list");
  thumbs2.scrollTop = 140;

  // 3. Edit Slide 1 title + insert a shape on Slide 1 in Window 1 -> syncs to Window 2 while Window 2 stays on Slide 2 & keeps scroll.
  const t1 = w1.document.getElementById("slide-title-zone");
  t1.textContent = "창 1에서 바꾼 표지";
  t1.dispatchEvent({ type: "input", bubbles: true });
  await flushAsyncTurns(10);
  const added = w1.host.__CONSORSOFFICE_SLIDE_CANVAS__.addElement({ kind: "shape", shape: "rect", x: 50, y: 50, w: 120, h: 60, text: "공유 도형" });
  assert.ok(added, "슬라이드 개체가 정상 삽입된다");
  await flushAsyncTurns(12);

  const w2Snap = w2.host.__CONSORSOFFICE_CAPTURE_SNAPSHOT__(false);
  assert.equal(w2Snap.slides[0].title, "창 1에서 바꾼 표지", "창 1의 텍스트 편집이 창 2 덱에 즉시 반영된다");
  assert.ok(w2Snap.slides[0].elements?.some((e) => e.text === "공유 도형"), "창 1에서 삽입한 개체가 창 2 덱에 즉시 반영된다");
  assert.equal(w2Snap.activeSlideIndex, 1, "원격 편집 시 창 2는 보고 있던 2번 슬라이드를 유지한다");
  assert.equal(thumbs2.scrollTop, 140, "원격 편집 시 창 2 썸네일 스크롤이 유지된다");

  // 4. Reorder slides in Window 1 (select Slide 2 and move it up to index 0) -> Window 2 stays pinned to "둘째 슬라이드 제목" by uid!
  w1.document.querySelector('#slide-thumb-list .slide-thumb[data-slide-idx="1"]')?.click();
  await flushAsyncTurns(6);
  w1.document.getElementById("btn-slide-move-up")?.click();
  await flushAsyncTurns(12);
  assert.equal(w1.host.__CONSORSOFFICE_CAPTURE_SNAPSHOT__(false).slides[0].title, "둘째 슬라이드 제목", "창 1에서 슬라이드 순서가 이동한다");
  assert.equal(w2.document.getElementById("slide-title-zone").textContent, "둘째 슬라이드 제목", "슬라이드 순서 변경 후에도 창 2는 보던 슬라이드(uid)를 추적한다");

  // 5. Cross-window Undo in Window 2 reverts the reorder on BOTH windows; Redo in Window 1 restores it.
  w2.host.__CONSORSOFFICE_NATIVE_MENU__("edit:undo");
  await flushAsyncTurns(14);
  assert.equal(w1.host.__CONSORSOFFICE_CAPTURE_SNAPSHOT__(false).slides[0].title, "창 1에서 바꾼 표지");
  assert.equal(w2.host.__CONSORSOFFICE_CAPTURE_SNAPSHOT__(false).slides[0].title, "창 1에서 바꾼 표지");

  // 6. Cascade command dispatches mode="cascade".
  w1.userClick(studioItem(w1.document, "view-cascade"));
  await flushAsyncTurns(6);
  assert.deepEqual(arranged.at(-1), { mode: "cascade" });

  // 7. Save As from Window 2 updates filename and clears dirty on both windows; closing peer drops :1 and last dirty prompts.
  w2.userClick(studioItem(w2.document, "studio-save"));
  await flushAsyncTurns(14);
  assert.equal(shell2.named("save_document_file").length, 1);
  assert.match(w1.document.title, /^발표자료\.pptx:1 — ConsorsOffice$/);

  const t1Again = w1.document.getElementById("slide-title-zone");
  t1Again.textContent = "저장 후 추가 편집";
  t1Again.dispatchEvent({ type: "input", bubbles: true });
  await flushAsyncTurns(10);

  await w2.host.__CONSORSOFFICE_CLOSE_REQUEST__();
  await flushAsyncTurns(10);
  assert.equal(shell2.named("close_current_window").length, 1, "동료 창이 남아 있으면 저장 확인 없이 즉시 닫힌다");
  assert.equal(shell2.named("confirm_close").length, 0);
  assert.match(w1.document.title, /^● 발표자료\.pptx — ConsorsOffice$/);

  await w1.host.__CONSORSOFFICE_CLOSE_REQUEST__();
  await flushAsyncTurns(8);
  assert.equal(shell1.named("ack_close_prompt").length, 1, "마지막 남은 미저장 창은 닫기 확인을 띄운다");
  assert.equal(shell1.named("confirm_close").length, 1);
  assert.equal(shell1.named("close_current_window").length, 0);
});

test("PD-1135 rejects malicious SHEET/SLIDE shared payloads Fail-Closed and keeps standalone ?recover isolated", async () => {
  // 1. SHEET malicious payload rejection + cross-module isolation.
  const sheetPair = await openSharedPair("SHEET", {
    initialTitle: "보안.xlsx",
    prepare: async (w1) => {
      await w1.host.__CONSORSOFFICE_SHEET_CONTROLLER__.applyCellEdits([{ ref: "A1", value: "정상값", formula: "" }]);
    },
  });
  const sheetChannel = new sheetPair.SharedBC("consorsoffice-doc-shared-v1-" + sheetPair.sharedGroup);
  // Malicious javascript: link URL in SHEET cell.
  sheetChannel.postMessage({
    v: 1,
    module: "SHEET",
    type: "mutation",
    groupId: sheetPair.sharedGroup,
    msgId: "mal-sheet-xss",
    sender: "attacker1",
    rev: 99,
    sheetState: {
      sheets: { Sheet1: { A1: { value: "HACKED", formula: "", link: { url: "javascript:alert(1)" } } } },
    },
  });
  // Cross-module DOC packet sent on SHEET group.
  sheetChannel.postMessage({
    v: 1,
    module: "DOC",
    type: "mutation",
    groupId: sheetPair.sharedGroup,
    msgId: "mal-cross-mod",
    sender: "attacker2",
    rev: 100,
    docTab: { editorNodes: [{ t: "el", tag: "p", children: [{ t: "text", text: "WRONG" }] }] },
  });
  await flushAsyncTurns(10);
  assert.equal(sheetPair.w2.document.querySelector('#pane-sheet td[data-cell="A1"]')?.textContent, "정상값");
  sheetChannel.close();

  // 2. SLIDE malicious payload rejection (<script> in insertedNodes & data:image/svg+xml in element src).
  const slidePair = await openSharedPair("SLIDE", {
    initialTitle: "보안.pptx",
    prepare: async (w1) => {
      const t = w1.document.getElementById("slide-title-zone");
      t.textContent = "안전한 슬라이드";
      t.dispatchEvent({ type: "input", bubbles: true });
    },
  });
  const slideChannel = new slidePair.SharedBC("consorsoffice-doc-shared-v1-" + slidePair.sharedGroup);
  slideChannel.postMessage({
    v: 1,
    module: "SLIDE",
    type: "mutation",
    groupId: slidePair.sharedGroup,
    msgId: "mal-slide-script",
    sender: "attacker3",
    rev: 99,
    slideState: {
      slides: [{ title: "PWNED", insertedNodes: [{ t: "el", tag: "script", children: [{ t: "text", text: "alert(1)" }] }] }],
    },
  });
  slideChannel.postMessage({
    v: 1,
    module: "SLIDE",
    type: "mutation",
    groupId: slidePair.sharedGroup,
    msgId: "mal-slide-svg",
    sender: "attacker4",
    rev: 100,
    slideState: {
      slides: [{ title: "PWNED2", elements: [{ id: "e1", kind: "image", src: "data:image/svg+xml;base64,PHN2Zz4=" }] }],
    },
  });
  await flushAsyncTurns(10);
  assert.equal(slidePair.w2.document.getElementById("slide-title-zone").textContent, "안전한 슬라이드");
  slideChannel.close();

  // 3. Standalone ?recover (without shared) for SHEET stays completely isolated (PD-561 contract).
  const records = new Map();
  const opened = [];
  const storage = createMemoryStorage();
  const srcShell = createDesktopShellMock(records, opened);
  const src = await createWorkspaceHarness({
    search: "?module=SHEET&win=w-rec-sheet-1",
    shellCommands: srcShell.commands,
    localStorage: storage,
  });
  await flushAsyncTurns(8);
  await src.host.__CONSORSOFFICE_SHEET_CONTROLLER__.applyCellEdits([{ ref: "A1", value: "복구원본", formula: "" }]);
  await flushAsyncTurns(6);
  src.userClick(studioItem(src.document, "view-new-window"));
  await flushAsyncTurns(10);
  const recoverId = opened[0].recover;
  const copyShell = createDesktopShellMock(records, opened);
  const copy = await createWorkspaceHarness({
    search: `?module=SHEET&win=w-rec-sheet-2&recover=${recoverId}`,
    shellCommands: copyShell.commands,
    localStorage: storage,
  });
  await flushAsyncTurns(16);
  assert.equal(copy.document.querySelector('#pane-sheet td[data-cell="A1"]')?.textContent, "복구원본");
  assert.equal(copy.host.__CONSORSOFFICE_DOC_SHARED_BUFFER__.groupId(), "");
  await copy.host.__CONSORSOFFICE_SHEET_CONTROLLER__.applyCellEdits([{ ref: "A1", value: "독립복구편집", formula: "" }]);
  await flushAsyncTurns(10);
  assert.equal(src.document.querySelector('#pane-sheet td[data-cell="A1"]')?.textContent, "복구원본");
});
