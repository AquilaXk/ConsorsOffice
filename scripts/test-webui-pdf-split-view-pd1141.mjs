import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createMemoryStorage } from "./test-support/modules.mjs";

// PD-1141: PDF 창 내부 분할 보기(분할 2분할 · 스프레드시트 분할 4분할 · 분할하지 않음)
// - 진입점(웹 보기 메뉴 · macOS 네이티브 메뉴 · #pdf-toolbar · 스크롤 상단 분할 핸들)
// - 2분할 독립 스크롤·페이지·배율·비율 조절·해제(끝단 드래그·더블클릭·키보드·명령)
// - 4분할 교차 `+` 핸들·행/열 연동 스크롤·4창 일괄 배율/페이지·축별 해제
// - PD-1140 새 창 실시간 공유 버퍼 공존
// - 문서별 분할 상태 영속화 및 악의적/손상된 저장소 페이로드 Fail-Closed 차단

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
  const commands = {};
  for (const name of [
    "open_document_window", "arrange_document_windows", "open_file_in_new_window", "take_pending_open",
    "report_window_state", "close_current_window", "list_recent_documents", "clear_recent_documents",
    "open_recent_document", "report_menu_state", "end_close_prompt", "ack_close_prompt", "confirm_close",
    "quit_app", "abandon_tracked_open", "list_document_windows", "focus_document_window",
    "save_recovery_snapshot", "list_recovery_snapshots", "load_recovery_snapshot", "delete_recovery_snapshot",
    "pdf_edit_open", "pdf_edit_apply", "pdf_edit_save", "pdf_edit_split_merge",
  ]) {
    commands[name] = (args) => (overrides[name] ? overrides[name](args) : null);
  }
  return commands;
}

function seedPdf(document, { title = "계약서.pdf", heading = "표준 계약서", body = "제1조 목적 본문", pages = 4 } = {}) {
  document.defaultView.__CONSORSOFFICE_WINDOW_BRIDGE__.instance.setDocumentName(title, "PDF");
  const pageList = Array.from({ length: pages }, (_, i) => ({
    pageNumber: i + 1,
    text: `${heading} — ${i + 1}페이지 상세 조항 내용`,
  }));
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
      formFields: [{ name: "docCode", value: "DOC-01" }],
      formVisible: false,
      highlightInput: "",
      highlightKind: "highlight",
      highlightColor: "#FFFF00",
      cardHeadingNodes: [{ t: "text", v: heading }],
      cardBodyParagraphsNodes: [[{ t: "text", v: body }]],
      formStatus: "",
      highlightText: "",
      splitMergeText: "",
      outlines: [
        { title: "제1조", page: 1 },
        { title: "제2조", page: 2 },
        { title: "제3조", page: 3 },
      ],
      pages: pageList,
      currentPage: 1,
    },
    docTabs: { DOC: null, HWP: null },
    sheets: {},
    slides: [],
  });
}

test("PD-1141 PDF 2-pane Split: menu/toolbar/native/handle entry points, independent page/zoom/scroll, live mirror, and dismiss", async () => {
  const storage = createMemoryStorage();
  const h = await createWorkspaceHarness({
    search: "?module=PDF&win=w-pdf-split-1",
    localStorage: storage,
    shellCommands: makeShell(),
  });
  const { document, host } = h;
  seedPdf(document, { title: "계약서.pdf", heading: "표준 계약서", pages: 4 });
  await flushAsyncTurns(6);

  const splitApi = host.__CONSORSOFFICE_PDF_WINDOW_SPLIT__;
  assert.ok(splitApi, "PDF split controller exposed");
  assert.equal(splitApi.mode(), "none");

  // Verify icons rendered on all 3 PDF split toolbar buttons and 2 page nav buttons.
  for (const [id, icon] of [
    ["btn-pdf-split", "doc-window-split"],
    ["btn-pdf-spreadsheet-split", "pdf-spreadsheet-split"],
    ["btn-pdf-remove-split", "pdf-remove-split"],
    ["btn-pdf-prev-page", "arrow-up"],
    ["btn-pdf-next-page", "arrow-down"],
  ]) {
    const btn = document.getElementById(id);
    assert.ok(btn, `${id} exists`);
    assert.ok(btn.querySelector(`.tb-icon-svg[data-icon="${icon}"] svg.eo-icon`), `${id} renders ${icon} SVG`);
  }

  const removeItem = document.querySelector('.md-item[data-studio-menu-cmd="view-pdf-remove-split"]');
  const splitItem = document.querySelector('.md-item[data-studio-menu-cmd="view-pdf-split"]');
  const sheetItem = document.querySelector('.md-item[data-studio-menu-cmd="view-pdf-spreadsheet-split"]');
  assert.equal(removeItem.dataset.splitActive, "false");
  assert.equal(document.getElementById("btn-pdf-remove-split").disabled, true);
  assert.equal(document.getElementById("pdf-split-top-handle").hidden, false);

  // Enter 2-pane split via top scrollbar handle click.
  document.getElementById("pdf-split-top-handle").click();
  await flushAsyncTurns(4);
  assert.equal(splitApi.mode(), "split");
  assert.equal(document.getElementById("pdf-split-host").dataset.pdfSplitMode, "split");
  assert.equal(document.getElementById("pdf-split-divider-h").hidden, false);
  assert.equal(document.getElementById("pdf-split-divider-v").hidden, true);
  assert.equal(document.getElementById("pdf-split-divider-cross").hidden, true);
  assert.equal(document.getElementById("pdf-split-pane-1").hidden, false);
  assert.equal(document.getElementById("pdf-split-pane-2").hidden, true);
  assert.equal(splitItem.getAttribute("aria-checked"), "true");
  assert.equal(sheetItem.getAttribute("aria-checked"), "false");
  assert.equal(removeItem.dataset.splitActive, "true");
  assert.equal(document.getElementById("btn-pdf-split").getAttribute("aria-pressed"), "true");
  assert.equal(document.getElementById("btn-pdf-remove-split").disabled, false);

  // Mirror pane reflects canonical content without duplicate IDs.
  const mirror1 = document.querySelector('#pdf-split-pane-1 [data-pdf-mirror-card="1"]');
  assert.equal(mirror1.hidden, false);
  assert.match(mirror1.textContent, /표준 계약서/);
  assert.equal(mirror1.querySelector("[id]"), null, "mirror card must not duplicate element IDs");

  // Adjust vertical ratio via keyboard on horizontal divider.
  const divH = document.getElementById("pdf-split-divider-h");
  divH.dispatchEvent({ type: "keydown", key: "ArrowUp", preventDefault() {} });
  assert.equal(splitApi.ratioY(), 45);
  assert.equal(divH.getAttribute("aria-valuenow"), "45");

  // Independent page, zoom, and scroll between Pane 0 and Pane 1.
  splitApi.setActivePane(0);
  host.__CONSORSOFFICE_ZOOM__.apply(125);
  document.getElementById("pdf-split-pane-0").scrollTop = 120;
  document.getElementById("pdf-split-pane-0").dispatchEvent({ type: "scroll" });

  // Switch active pane to Pane 1 via F6 shortcut.
  document.dispatchEvent({ type: "keydown", key: "F6", preventDefault() {} });
  assert.equal(splitApi.activePane(), 1);
  assert.equal(document.getElementById("status-zoom-label").textContent, "100%");

  // Navigate Pane 1 to page 3 and set zoom 75% and scrollTop 240.
  document.getElementById("btn-pdf-next-page").click();
  document.getElementById("btn-pdf-next-page").click();
  assert.equal(splitApi.getPaneState(1).page, 3);
  assert.equal(splitApi.getPaneState(0).page, 1, "Pane 0 stays on page 1");
  assert.equal(document.getElementById("pdf-page-indicator").textContent, "페이지 3 / 4");

  host.__CONSORSOFFICE_ZOOM__.apply(75);
  assert.equal(splitApi.getPaneState(1).zoom, 75);
  assert.equal(splitApi.getPaneState(0).zoom, 125, "Pane 0 keeps 125% zoom");
  assert.equal(document.querySelector(".canvas-stage").style.zoom || "", "", "canvas-stage stays unzoomed while split");
  assert.equal(document.querySelector('[data-pdf-pane-scale="0"]').style.zoom, "125%");
  assert.equal(document.querySelector('[data-pdf-pane-scale="1"]').style.zoom, "75%");

  document.getElementById("pdf-split-pane-1").scrollTop = 240;
  document.getElementById("pdf-split-pane-1").dispatchEvent({ type: "scroll" });
  assert.equal(document.getElementById("pdf-split-pane-0").scrollTop, 120, "Pane 0 scroll unaffected by Pane 1");

  // Live edit (rotate + stamp/watermark apply) reflects in mirror card without disturbing pane views.
  document.getElementById("btn-pdf-rotate").click();
  await flushAsyncTurns(6);
  assert.equal(mirror1.dataset.rotatedQuarter, "true");
  document.getElementById("pdf-stamp-select").value = "대외비";
  document.getElementById("pdf-watermark-input").value = "사내 보안";
  document.getElementById("btn-pdf-apply").click();
  await flushAsyncTurns(6);
  assert.match(mirror1.textContent, /대외비/);
  assert.match(mirror1.textContent, /사내 보안/);
  assert.equal(splitApi.getPaneState(1).page, 3);
  assert.equal(splitApi.getPaneState(1).zoom, 75);

  // Remove split via macOS native menu command -> adopts active pane (Pane 1: page 3, zoom 75%).
  await host.__CONSORSOFFICE_NATIVE_MENU__("view:pdf-remove-split");
  await flushAsyncTurns(4);
  assert.equal(splitApi.mode(), "none");
  assert.equal(document.getElementById("pdf-page-indicator").textContent, "페이지 3 / 4");
  assert.equal(document.getElementById("status-zoom-label").textContent, "75%");
  assert.equal(removeItem.dataset.splitActive, "false");
  assert.equal(document.getElementById("btn-pdf-remove-split").disabled, true);
});

test("PD-1141 PDF 4-pane Spreadsheet Split: cross handle, row/col coordinated scroll, unified zoom/page, and axis collapse", async () => {
  const storage = createMemoryStorage();
  const h = await createWorkspaceHarness({
    search: "?module=PDF&win=w-pdf-sheet-split",
    localStorage: storage,
    shellCommands: makeShell(),
  });
  const { document, host } = h;
  seedPdf(document, { title: "재무표.pdf", heading: "연간 재무표", pages: 3 });
  await flushAsyncTurns(6);

  const splitApi = host.__CONSORSOFFICE_PDF_WINDOW_SPLIT__;
  await host.__CONSORSOFFICE_NATIVE_MENU__("view:pdf-spreadsheet-split");
  await flushAsyncTurns(4);

  assert.equal(splitApi.mode(), "spreadsheet");
  assert.equal(document.getElementById("pdf-split-divider-h").hidden, false);
  assert.equal(document.getElementById("pdf-split-divider-v").hidden, false);
  assert.equal(document.getElementById("pdf-split-divider-cross").hidden, false);
  for (let i = 0; i < 4; i += 1) {
    assert.equal(document.getElementById(`pdf-split-pane-${i}`).hidden, false, `pane ${i} visible`);
  }

  // Cross handle keyboard adjusts both ratioX and ratioY.
  const cross = document.getElementById("pdf-split-divider-cross");
  cross.dispatchEvent({ type: "keydown", key: "ArrowRight", preventDefault() {} });
  cross.dispatchEvent({ type: "keydown", key: "ArrowDown", preventDefault() {} });
  assert.equal(splitApi.ratioX(), 55);
  assert.equal(splitApi.ratioY(), 55);

  // Unified zoom applies to all 4 panes simultaneously.
  splitApi.setActivePane(2);
  host.__CONSORSOFFICE_ZOOM__.apply(150);
  for (let i = 0; i < 4; i += 1) {
    assert.equal(splitApi.getPaneState(i).zoom, 150, `pane ${i} synced zoom 150%`);
    assert.equal(document.querySelector(`[data-pdf-pane-scale="${i}"]`).style.zoom, "150%");
  }

  // Unified page navigation applies to all 4 panes simultaneously.
  document.getElementById("btn-pdf-next-page").click();
  for (let i = 0; i < 4; i += 1) {
    assert.equal(splitApi.getPaneState(i).page, 2, `pane ${i} synced page 2`);
  }

  // Coordinated scroll: vertical 0<->1 & 2<->3, horizontal 0<->2 & 1<->3.
  const p0 = document.getElementById("pdf-split-pane-0");
  const p1 = document.getElementById("pdf-split-pane-1");
  const p2 = document.getElementById("pdf-split-pane-2");
  const p3 = document.getElementById("pdf-split-pane-3");
  p0.scrollTop = 90;
  p0.scrollLeft = 65;
  p0.dispatchEvent({ type: "scroll" });
  assert.equal(p1.scrollTop, 90, "top-right follows top-left vertical scroll");
  assert.equal(p2.scrollLeft, 65, "bottom-left follows top-left horizontal scroll");
  assert.equal(p2.scrollTop, 0, "bottom-left vertical scroll stays independent from top row");
  assert.equal(p1.scrollLeft, 0, "top-right horizontal scroll stays independent from left col");

  p3.scrollTop = 180;
  p3.scrollLeft = 110;
  p3.dispatchEvent({ type: "scroll" });
  assert.equal(p2.scrollTop, 180, "bottom-left follows bottom-right vertical scroll");
  assert.equal(p1.scrollLeft, 110, "top-right follows bottom-right horizontal scroll");

  // Double-click vertical divider collapses 4-pane spreadsheet split back to 2-pane split.
  document.getElementById("pdf-split-divider-v").dispatchEvent({ type: "dblclick", preventDefault() {} });
  assert.equal(splitApi.mode(), "split");
  assert.equal(document.getElementById("pdf-split-divider-v").hidden, true);
  assert.equal(document.getElementById("pdf-split-pane-2").hidden, true);

  // Double-click horizontal divider dismisses split completely.
  document.getElementById("pdf-split-divider-h").dispatchEvent({ type: "dblclick", preventDefault() {} });
  assert.equal(splitApi.mode(), "none");
});

test("PD-1141 per-document split persistence, PD-1140 shared-window coexistence, and Fail-Closed storage validation", async () => {
  const storage = createMemoryStorage();
  const SharedBC = createSharedChannelBus();
  const recoveryStore = new Map();
  const shell = makeShell({
    save_recovery_snapshot: (args) => { recoveryStore.set(args.id, args); return true; },
    load_recovery_snapshot: (args) => (recoveryStore.has(args.id) ? { payloadJson: recoveryStore.get(args.id).payloadJson } : null),
    delete_recovery_snapshot: (args) => { recoveryStore.delete(args.id); return true; },
    open_document_window: () => ({ status: "opened" }),
  });

  // 1) Per-document persistence across documents and reload.
  const h1 = await createWorkspaceHarness({
    search: "?module=PDF&win=w-persist-1",
    localStorage: storage,
    shellCommands: shell,
    hostEnvExtras: { BroadcastChannel: SharedBC },
  });
  seedPdf(h1.document, { title: "문서A.pdf", heading: "문서 A", pages: 5 });
  await flushAsyncTurns(4);
  const api1 = h1.host.__CONSORSOFFICE_PDF_WINDOW_SPLIT__;
  api1.setMode("split");
  api1.setRatioY(38, { persist: true });
  api1.setActivePane(1, { persist: true });
  api1.setActivePanePage(4);
  h1.host.__CONSORSOFFICE_ZOOM__.apply(125);
  api1.saveForCurrentDocument();

  // Switch to another document -> starts unsplit, configure spreadsheet split.
  seedPdf(h1.document, { title: "문서B.pdf", heading: "문서 B", pages: 3 });
  await flushAsyncTurns(4);
  assert.equal(api1.mode(), "none", "different PDF does not inherit 문서A split state");
  api1.setMode("spreadsheet");
  api1.setRatioX(40, { persist: true });
  api1.setRatioY(35, { persist: true });
  h1.host.__CONSORSOFFICE_ZOOM__.apply(150);
  api1.saveForCurrentDocument();

  // Reopen 문서A.pdf in a fresh window -> restores 2-pane split state.
  const hReload = await createWorkspaceHarness({
    search: "?module=PDF&win=w-persist-2",
    localStorage: storage,
    shellCommands: shell,
    hostEnvExtras: { BroadcastChannel: SharedBC },
  });
  seedPdf(hReload.document, { title: "문서A.pdf", heading: "문서 A", pages: 5 });
  await flushAsyncTurns(4);
  const apiReload = hReload.host.__CONSORSOFFICE_PDF_WINDOW_SPLIT__;
  assert.equal(apiReload.mode(), "split");
  assert.equal(apiReload.ratioY(), 38);
  assert.equal(apiReload.activePane(), 1);
  assert.equal(apiReload.getPaneState(1).page, 4);
  assert.equal(apiReload.getPaneState(1).zoom, 125);

  // Switch to 문서B.pdf -> restores 4-pane spreadsheet split state.
  seedPdf(hReload.document, { title: "문서B.pdf", heading: "문서 B", pages: 3 });
  await flushAsyncTurns(4);
  assert.equal(apiReload.mode(), "spreadsheet");
  assert.equal(apiReload.ratioX(), 40);
  assert.equal(apiReload.ratioY(), 35);
  assert.equal(apiReload.getPaneState(0).zoom, 150);

  // 2) Coexistence with PD-1140 live shared buffer across two windows.
  const wA = await createWorkspaceHarness({
    search: "?module=PDF&win=w-sh-1&shared=pdfsplitgrp1",
    localStorage: createMemoryStorage(),
    shellCommands: shell,
    hostEnvExtras: { BroadcastChannel: SharedBC },
  });
  const wB = await createWorkspaceHarness({
    search: "?module=PDF&win=w-sh-2&shared=pdfsplitgrp1",
    localStorage: createMemoryStorage(),
    shellCommands: shell,
    hostEnvExtras: { BroadcastChannel: SharedBC },
  });
  seedPdf(wA.document, { title: "공유분할.pdf", heading: "공유 분할 문서", pages: 4 });
  seedPdf(wB.document, { title: "공유분할.pdf", heading: "공유 분할 문서", pages: 4 });
  await flushAsyncTurns(6);

  const splitA = wA.host.__CONSORSOFFICE_PDF_WINDOW_SPLIT__;
  const splitB = wB.host.__CONSORSOFFICE_PDF_WINDOW_SPLIT__;
  splitA.setMode("split");
  splitA.setRatioY(42, { persist: true });
  splitB.setMode("spreadsheet");
  splitB.setRatioX(36, { persist: true });
  splitB.setRatioY(44, { persist: true });
  wB.host.__CONSORSOFFICE_ZOOM__.apply(125);
  wB.document.getElementById("pdf-split-pane-2").scrollTop = 145;
  wB.document.getElementById("pdf-split-pane-2").dispatchEvent({ type: "scroll" });

  // Edit in Window A -> syncs live into Window B's canonical + 3 mirror panes without touching Window B's split layout.
  wA.document.getElementById("pdf-watermark-input").value = "실시간공유";
  wA.document.getElementById("btn-pdf-apply").click();
  await flushAsyncTurns(10);

  assert.equal(wB.document.getElementById("pdf-watermark-layer").textContent, "실시간공유");
  assert.match(wB.document.querySelector('[data-pdf-mirror-card="3"]').textContent, /실시간공유/);
  assert.equal(splitB.mode(), "spreadsheet");
  assert.equal(splitB.ratioX(), 36);
  assert.equal(splitB.ratioY(), 44);
  assert.equal(splitB.getPaneState(0).zoom, 125);
  assert.equal(wB.document.getElementById("pdf-split-pane-2").scrollTop, 145);

  // 3) Fail-Closed validation on malicious / malformed localStorage payloads.
  const storageKey = h1.host.__CONSORSOFFICE_PDF_SPLIT_STORAGE_KEY__;
  for (const badPayload of [
    "{not-json",
    JSON.stringify({ version: 99, docs: {} }),
    '{"version":1,"docs":{"__proto__":{"mode":"split","ratioY":50,"ratioX":50,"activePane":0,"panes":[{"page":1,"zoom":100,"scrollTop":0,"scrollLeft":0},{"page":1,"zoom":100,"scrollTop":0,"scrollLeft":0},{"page":1,"zoom":100,"scrollTop":0,"scrollLeft":0},{"page":1,"zoom":100,"scrollTop":0,"scrollLeft":0}]}}}',
    JSON.stringify({ version: 1, docs: { "bad.pdf": { mode: "triple", ratioY: 50, ratioX: 50, activePane: 0, panes: [{}, {}, {}, {}] } } }),
    "x".repeat(70 * 1024),
  ]) {
    storage.setItem(storageKey, badPayload);
    assert.equal(apiReload.readPersistedStore(), null, `malformed payload rejected Fail-Closed: ${badPayload.slice(0, 40)}`);
  }
});
