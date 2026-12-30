import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createMemoryStorage } from "./test-support/modules.mjs";

// PD-1137: HWP 보기 ▸ 창 ▸ 새 창 실시간 버퍼 공유 (동시 편집 동기화, 독립 스크롤·선택·쪽,
// 교차 창 실행 취소/다시 실행, 저장/다른 이름 저장/제목(:1/:2), 창 전환, 동료 창 즉시 닫기,
// 단독 복귀 시 접미사 제거, 보안(암호) 문서 차단, PD-561 복구 독립성, Fail-Closed 경계 검증).

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI_DIR = path.join(REPO, "crates/consorsoffice-app/ui");
const SHARED_JS = path.join(UI_DIR, "doc-shared-buffer.js");
const BRIDGE_JS = path.join(UI_DIR, "window-bridge.js");
const ACTIONS_JS = path.join(UI_DIR, "doc-window-actions.js");
const SHEET_UTILS_JS = path.join(UI_DIR, "sheet-utils.js");

function makeHwpxBase64(tag) {
  const payload = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from(`hwpx:${tag}`, "utf8")]);
  return { format: "hwpx", bytesBase64: payload.toString("base64"), byteLength: payload.length, fileName: "보고서.hwpx" };
}

function makeHwpBase64(tag) {
  const payload = Buffer.concat([
    Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
    Buffer.from(`hwp5:${tag}`, "utf8"),
  ]);
  return { format: "hwp", bytesBase64: payload.toString("base64"), byteLength: payload.length, fileName: "보고서.hwp" };
}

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

function createMockHwpPeer(winId, sharedStorage, SharedBC, initialState) {
  const env = {
    BroadcastChannel: SharedBC,
    localStorage: sharedStorage,
    setTimeout,
    clearTimeout,
    atob: (s) => Buffer.from(s, "base64").toString("binary"),
    btoa: (s) => Buffer.from(s, "binary").toString("base64"),
    crypto: globalThis.crypto,
    location: { search: `?module=HWP&win=${winId}`, protocol: "http:", href: `http://127.0.0.1/?module=HWP&win=${winId}` },
    addEventListener: () => {},
    removeEventListener: () => {},
    innerWidth: 1280,
    innerHeight: 860,
  };
  const doc = {
    title: "",
    documentElement: { clientWidth: 1280, clientHeight: 860 },
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  loadUiModule(SHEET_UTILS_JS, env);
  loadUiModule(SHARED_JS, env);
  loadUiModule(BRIDGE_JS, env);

  const changeListeners = new Set();
  const contextPushes = [];
  const appliedHistory = [];
  const savedCalls = [];
  let currentState = structuredClone(initialState);
  let dirty = false;
  let passwordProtected = false;
  const localView = { scrollTop: 0, scrollLeft: 0, page: 1, cursor: { sectionIndex: 0, paragraphIndex: 0, charOffset: 0 } };

  const hwpHost = {
    getStatus: () => "ready",
    onChange: (fn) => {
      changeListeners.add(fn);
      return () => changeListeners.delete(fn);
    },
    setShellContext: (ctx) => {
      contextPushes.push(structuredClone(ctx));
      return Promise.resolve(true);
    },
    emit: (reason) => {
      for (const fn of changeListeners) fn({ payload: { reason } });
    },
  };

  let bridge = null;
  const hwpSession = {
    isDirty: () => dirty,
    isPasswordProtected: async () => passwordProtected,
    exportSharedState: async () => structuredClone(currentState),
    applyRemoteSharedState: async (state, opts = {}) => {
      currentState = structuredClone(state);
      if (typeof opts.dirty === "boolean") dirty = opts.dirty;
      if (opts.title && opts.title !== "제목 없음") bridge.setDocumentName(opts.title, "HWP");
      appliedHistory.push({ state: structuredClone(state), opts: structuredClone(opts), viewSnapshot: structuredClone(localView) });
      return true;
    },
    applyRemoteSavedState: async ({ name } = {}) => {
      dirty = false;
      if (name) {
        currentState.fileName = name;
        bridge.setDocumentName(name, "HWP");
      }
      savedCalls.push({ name });
      return true;
    },
  };

  let shared = null;
  const reportedStates = [];
  const closeCalls = [];
  const desktopBridge = {
    isAvailable: () => true,
    windowCommand: async (key, args) => {
      if (key === "reportWindowState") reportedStates.push(args);
      if (key === "closeCurrentWindow") closeCalls.push(args);
      if (key === "confirmClose") return "cancel";
      return null;
    },
  };
  bridge = env.__CONSORSOFFICE_WINDOW_BRIDGE__.createWindowBridge({
    document: doc,
    env,
    desktopBridge,
    getActiveModule: () => "HWP",
    isDirty: () => dirty,
    hasSharedPeers: () => shared?.hasOtherPeers?.() === true,
    beforeClose: () => shared?.flushPendingSync?.(),
    onBeforeCloseWindow: () => shared?.leave?.(),
    listSharedWindows: () => shared?.listPeerWindows?.() || [],
    onSharedViewChanged: () => shared?.syncHwpShellContext?.(),
  });
  bridge.setDocumentName(initialState.fileName, "HWP");

  shared = env.__CONSORSOFFICE_CREATE_DOC_SHARED_BUFFER__({
    document: doc,
    env,
    getActiveModule: () => "HWP",
    getWindowId: () => winId,
    getWindowBridge: () => bridge,
    getWorkspaceSession: () => ({
      isDirty: () => dirty,
      setExternalDirty: (next) => { dirty = Boolean(next); bridge.setDirty(dirty); },
    }),
    getHwpHost: () => hwpHost,
    getHwpSession: () => hwpSession,
  });

  return {
    env,
    doc,
    bridge,
    shared,
    hwpHost,
    hwpSession,
    localView,
    contextPushes,
    appliedHistory,
    savedCalls,
    reportedStates,
    closeCalls,
    getState: () => currentState,
    setStateLocal: (next, markDirty = true) => {
      currentState = structuredClone(next);
      dirty = markDirty;
      bridge.setDirty(dirty);
    },
    setPasswordProtected: (v) => { passwordProtected = Boolean(v); },
  };
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test("PD-1137 HWP shared buffer syncs edits, independent view state, cross-window undo/redo, save/save-as, :1/:2 titles, peer close, and single-window recovery", async () => {
  const SharedBC = createSharedChannelBus();
  const storage = createMemoryStorage();
  const s0 = makeHwpxBase64("v0-initial");

  const p1 = createMockHwpPeer("hwp-win-1", storage, SharedBC, s0);
  const gid = p1.shared.ensureGroup();
  p1.shared.seedHwpState(s0);
  assert.match(gid, /^s[A-Za-z0-9_-]{1,63}$/);

  const p2 = createMockHwpPeer("hwp-win-2", storage, SharedBC, s0);
  p2.shared.seedHwpState(s0);
  assert.equal(p2.shared.join(gid), true);
  await wait(20);

  // 1. :1 / :2 titles and clean raw document name.
  assert.equal(p1.bridge.getDocumentName("HWP"), "보고서.hwpx");
  assert.equal(p2.bridge.getDocumentName("HWP"), "보고서.hwpx");
  assert.equal(p1.bridge.getDisplayDocumentName("HWP"), "보고서.hwpx:1");
  assert.equal(p2.bridge.getDisplayDocumentName("HWP"), "보고서.hwpx:2");
  assert.match(p1.doc.title, /보고서\.hwpx:1 — ConsorsOffice$/);
  assert.match(p2.doc.title, /보고서\.hwpx:2 — ConsorsOffice$/);

  // Switch Windows peer list reports both :1 and :2.
  const list2 = p2.shared.listPeerWindows();
  assert.deepEqual(
    list2.map((x) => ({ title: x.title, active: x.active })),
    [
      { title: "보고서.hwpx:1", active: false },
      { title: "보고서.hwpx:2", active: true },
    ],
  );

  // 2. Independent scroll/page/cursor in Window 2 while Window 1 edits.
  p2.localView.scrollTop = 480;
  p2.localView.page = 3;
  p2.localView.cursor = { sectionIndex: 0, paragraphIndex: 7, charOffset: 4 };

  const s1 = makeHwpxBase64("v1-edit-from-win1");
  p1.setStateLocal(s1, true);
  p1.hwpHost.emit("edited");
  await wait(180);

  assert.equal(p2.getState().bytesBase64, s1.bytesBase64, "창 1의 편집이 창 2에 실시간 반영된다");
  assert.equal(p2.hwpSession.isDirty(), true, "dirty 상태가 창 2에 동기화된다");
  assert.equal(p2.localView.scrollTop, 480, "원격 갱신 중 창 2 스크롤이 유지된다");
  assert.equal(p2.localView.page, 3, "원격 갱신 중 창 2 쪽 위치가 유지된다");
  assert.equal(p2.localView.cursor.paragraphIndex, 7, "원격 갱신 중 창 2 커서 위치가 유지된다");

  // 3. Cross-window Undo from Window 2 reverts both Window 2 and Window 1 to s0.
  const undone = await p2.shared.performSharedHwpHistoryStep("undo");
  await wait(30);
  assert.equal(undone, true, "창 2에서 교차 창 되돌리기 성공");
  assert.equal(p2.getState().bytesBase64, s0.bytesBase64, "창 2가 v0으로 되돌아간다");
  assert.equal(p1.getState().bytesBase64, s0.bytesBase64, "창 1도 v0으로 동시 되돌아간다");

  // 4. Cross-window Redo from Window 1 restores s1 in both windows.
  const redone = await p1.shared.performSharedHwpHistoryStep("redo");
  await wait(30);
  assert.equal(redone, true, "창 1에서 교차 창 다시 실행 성공");
  assert.equal(p1.getState().bytesBase64, s1.bytesBase64);
  assert.equal(p2.getState().bytesBase64, s1.bytesBase64);

  // 5. Save As in Window 2 propagates new name and clean state to Window 1.
  p2.bridge.setDocumentName("최종보고서.hwpx", "HWP");
  p2.shared.notifySaved({ title: "최종보고서.hwpx", savedAt: Date.now(), saveAs: true });
  await wait(30);
  assert.equal(p1.bridge.getDocumentName("HWP"), "최종보고서.hwpx");
  assert.equal(p1.bridge.getDisplayDocumentName("HWP"), "최종보고서.hwpx:1");
  assert.equal(p1.hwpSession.isDirty(), false);
  assert.equal(p1.savedCalls.at(-1)?.name, "최종보고서.hwpx");

  // 6. Mark dirty again, then close Window 2 -> skips save prompt, surviving Window 1 drops :1.
  const s2 = makeHwpxBase64("v2-unsaved");
  p2.setStateLocal(s2, true);
  p2.hwpHost.emit("edited");
  await wait(180);
  assert.equal(p1.hwpSession.isDirty(), true);

  await p2.bridge.requestClose();
  await wait(30);
  assert.equal(p2.closeCalls.length, 1, "동료 창이 살아 있으면 저장 확인 없이 즉시 닫힌다");
  assert.equal(p1.shared.hasOtherPeers(), false);
  assert.equal(p1.bridge.getDisplayDocumentName("HWP"), "최종보고서.hwpx", "단독 복귀 시 :1 접미사가 제거된다");
  assert.doesNotMatch(p1.doc.title, /:1/);
});

test("PD-1137 HWP password-protected document blocks New Window and auto-leaves shared group on password_set (Fail-Closed)", async () => {
  const SharedBC = createSharedChannelBus();
  const storage = createMemoryStorage();
  const s0 = makeHwpBase64("secret-check");
  const p1 = createMockHwpPeer("hwp-sec-1", storage, SharedBC, s0);
  p1.setPasswordProtected(true);

  const feedbackMessages = [];
  let spawned = false;
  loadUiModule(ACTIONS_JS, p1.env);
  const actions = p1.env.__CONSORSOFFICE_CREATE_DOC_WINDOW_ACTIONS__({
    windowBridge: {
      canSpawnWindows: () => true,
      duplicateDocument: async () => { spawned = true; return true; },
    },
    getActiveModule: () => "HWP",
    isHwpPasswordProtected: () => p1.hwpSession.isPasswordProtected(),
    prepareHwpSharedGroup: async () => p1.shared.ensureGroup(),
    setStatusFeedback: (msg) => feedbackMessages.push(msg),
  });
  actions.run("view-new-window");
  await wait(20);
  assert.equal(spawned, false, "암호 보호 문서에서는 새 창을 열지 않는다");
  assert.ok(feedbackMessages.some((m) => m.includes("암호가 설정된 보안 문서")));

  // Setting password on an already shared HWP window leaves the shared group immediately.
  p1.setPasswordProtected(false);
  const gid = p1.shared.ensureGroup();
  const p2 = createMockHwpPeer("hwp-sec-2", storage, SharedBC, s0);
  p2.shared.join(gid);
  await wait(20);
  assert.equal(p1.shared.hasOtherPeers(), true);
  p1.hwpHost.emit("password_set");
  await wait(20);
  assert.equal(p1.shared.groupId(), "", "문서 암호 설정 시 공유 그룹에서 즉시 탈퇴한다");
  assert.equal(p2.shared.hasOtherPeers(), false, "동료 창도 탈퇴 이벤트를 수신해 단독 상태로 복귀한다");
});

test("PD-1137 Fail-Closed boundaries: module isolation, magic bytes, size cap, prototype pollution, URL schemes, filename sanitization", async () => {
  const SharedBC = createSharedChannelBus();
  const storage = createMemoryStorage();
  const validHwpx = makeHwpxBase64("ok");
  const validHwp = makeHwpBase64("ok");
  const peer = createMockHwpPeer("hwp-guard-1", storage, SharedBC, validHwpx);
  const utils = peer.env.__CONSORSOFFICE_DOC_SHARED_BUFFER_UTILS__;

  assert.equal(utils.isSafeHwpState(validHwpx), true);
  assert.equal(utils.isSafeHwpState(validHwp), true);

  // Wrong magic bytes rejected Fail-Closed.
  const badMagic = { ...validHwpx, format: "hwp" };
  assert.equal(utils.isSafeHwpState(badMagic), false, "ZIP 매직을 HWP로 위장하면 거부");
  const badMagic2 = { ...validHwp, format: "hwpx" };
  assert.equal(utils.isSafeHwpState(badMagic2), false, "OLE2 매직을 HWPX로 위장하면 거부");

  // Prototype pollution rejected Fail-Closed.
  const protoPoison = JSON.parse('{"format":"hwpx","bytesBase64":"UEsDBGFhYWFhYWFh","byteLength":12,"fileName":"a.hwpx","__proto__":{"polluted":true}}');
  assert.equal(utils.isSafeHwpState(protoPoison), false, "__proto__ 키가 있으면 거부");

  // Oversized byteLength or mismatched length rejected.
  assert.equal(utils.isSafeHwpState({ ...validHwpx, byteLength: utils.MAX_HWP_SHARED_BYTES + 1 }), false);
  assert.equal(utils.isSafeHwpState({ ...validHwpx, byteLength: validHwpx.byteLength + 1 }), false);

  // Path traversal / dot names / control chars in fileName rejected.
  assert.equal(utils.isSafeHwpState({ ...validHwpx, fileName: "../etc/passwd.hwpx" }), false);
  assert.equal(utils.isSafeHwpState({ ...validHwpx, fileName: "." }), false);
  assert.equal(utils.isSafeHwpState({ ...validHwpx, fileName: ".." }), false);
  assert.equal(utils.isSafeHwpState({ ...validHwpx, fileName: "bad\u0000name.hwpx" }), false);

  // Malicious URL schemes in linkUrls rejected (including file: for HWP).
  assert.equal(utils.isSafeHwpState({ ...validHwpx, linkUrls: ["https://example.com"] }), true);
  assert.equal(utils.isSafeHwpState({ ...validHwpx, linkUrls: ["file:///etc/passwd"] }), false);
  assert.equal(utils.isSafeHwpState({ ...validHwpx, linkUrls: ["javascript:alert(1)"] }), false);
  assert.equal(utils.isSafeHwpState({ ...validHwpx, linkUrls: ["data:text/html,<h1>blocked</h1>"] }), false);
  assert.equal(utils.isSafeHwpState({ ...validHwpx, linkUrls: ["data:image/svg+xml,<svg/>"] }), false);

  // Cross-module packet (module: "DOC") is ignored by an HWP shared window.
  const gid = peer.shared.ensureGroup();
  const rogue = new SharedBC("consorsoffice-doc-shared-v1-" + gid);
  const before = peer.getState().bytesBase64;
  rogue.postMessage({
    v: 1,
    module: "DOC",
    groupId: gid,
    msgId: "m-cross-mod-1",
    sender: "doc-attacker",
    type: "mutation",
    rev: 99,
    hwpState: makeHwpxBase64("hijack"),
  });
  await wait(30);
  assert.equal(peer.getState().bytesBase64, before, "다른 모듈(DOC)의 패킷은 HWP 공유 버퍼에 적용되지 않는다");
  rogue.close();
});

test("PD-1137 HWP View menu & toolbar window group match reference capture order (편집 화면 나누기 · 창 배열 · 창 전환 · 새 창)", () => {
  const html = fs.readFileSync(path.join(REPO, "apps/hwp-studio/index.html"), "utf8");
  const viewMenu = html.slice(html.indexOf('data-menu="view"'), html.indexOf('data-menu="insert"'));
  const idxSplit = viewMenu.indexOf("편집 화면 나누기");
  const idxArrange = viewMenu.indexOf("창 배열");
  const idxSwitch = viewMenu.indexOf('data-shell-cmd="switch-windows"');
  const idxNew = viewMenu.indexOf('data-shell-cmd="new-window"');
  assert.ok(idxSplit > 0 && idxArrange > idxSplit && idxSwitch > idxArrange && idxNew > idxSwitch, "보기 메뉴 창 항목 순서가 참조 캡처와 1:1 일치");

  const toolbar = html.slice(html.indexOf('aria-label="창"'), html.indexOf("<!-- 머리말/꼬리말"));
  const tSplit = toolbar.indexOf("tb-hwp-split-main");
  const tArrange = toolbar.indexOf("tb-hwp-arrange-main");
  const tSwitch = toolbar.indexOf("tb-hwp-switch-windows");
  const tNew = toolbar.indexOf("tb-hwp-new-window");
  assert.ok(tSplit > 0 && tArrange > tSplit && tSwitch > tArrange && tNew > tSwitch, "도구줄 창 그룹 순서가 참조 캡처와 1:1 일치");

  const rustHwpMenu = fs.readFileSync(path.join(REPO, "crates/consorsoffice-desktop/src/native_menu/layout/hwp.rs"), "utf8");
  const viewHwpBlock = rustHwpMenu.slice(rustHwpMenu.indexOf("const VIEW_HWP"), rustHwpMenu.indexOf("const INSERT_HWP"));
  const nSplit = viewHwpBlock.indexOf("HWP_SPLIT_VIEW");
  const nArrange = viewHwpBlock.indexOf("HWP_ARRANGE_WINDOWS");
  const nSwitch = viewHwpBlock.indexOf('"view:doc-switch-windows"');
  const nNew = viewHwpBlock.indexOf('"view:doc-new-window"');
  assert.ok(nSplit > 0 && nArrange > nSplit && nSwitch > nArrange && nNew > nSwitch, "macOS 네이티브 보기 메뉴 창 항목 순서가 참조 캡처와 1:1 일치");

  const wsSrc = fs.readFileSync(path.join(REPO, "crates/consorsoffice-app/ui/workspace-session.js"), "utf8");
  const hwpEmbedBlock = wsSrc.slice(wsSrc.indexOf("const HWP_EMBED_COMMANDS"), wsSrc.indexOf("const START_COMMANDS"));
  for (const cmd of [
    "view-new-window", "view-arrange-horizontal", "view-arrange-vertical",
    "view-arrange-cascade", "view-minimize-all", "view-switch-windows",
  ]) {
    assert.ok(hwpEmbedBlock.includes(`"${cmd}"`), `HWP_EMBED_COMMANDS에 ${cmd} 포함`);
  }
});
