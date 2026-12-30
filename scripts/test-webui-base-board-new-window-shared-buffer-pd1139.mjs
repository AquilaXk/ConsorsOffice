import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createMemoryStorage, studioItem } from "./test-support/modules.mjs";

// PD-1139: BASE·BOARD 보기 ▸ 창 ▸ 새 창 실시간 버퍼 공유
// (메뉴·도구줄·네이티브 메뉴 4종 창 명령, 양방향 실시간 편집/구조/그림 동기화, 창별 독립 보기,
// 교차 창 실행 취소/다시 실행, 저장/다른 이름 저장/제목(:1/:2)/창 전환/동료 창 닫기/단독 복귀,
// Fail-Closed 경계: 이종 모듈 차단·크기 상한·프로토타입 오염·URL 스킴·그림 매직·PD-561 복구 창 격리).

const TINY_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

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
      : { status: "saved", name: args.fileName, bytes: 256 };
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
  await flushAsyncTurns(12);
  if (options.initialTitle) {
    w1.host.__CONSORSOFFICE_WINDOW_BRIDGE__.instance.setDocumentName(options.initialTitle, mod);
  }
  if (typeof options.prepare === "function") {
    await options.prepare(w1);
    await flushAsyncTurns(10);
  }
  const triggerBtn = options.triggerId ? w1.document.getElementById(options.triggerId) : studioItem(w1.document, "view-new-window");
  w1.userClick(triggerBtn);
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

test("PD-1139 BASE and BOARD expose 4 window commands in View menu, toolbars, and native menu with linear chevron", async () => {
  for (const [mod, prefix] of [["BASE", "base"], ["BOARD", "board"]]) {
    const arranged = [];
    const shell = createDesktopShellMock(new Map(), [], {
      arrange_document_windows: (args) => { arranged.push(args); return 2; },
    });
    const { document, host, userClick } = await createWorkspaceHarness({
      search: `?module=${mod}&win=w-ui-${prefix}`,
      shellCommands: shell.commands,
      localStorage: createMemoryStorage(),
    });
    await flushAsyncTurns(12);

    const expectedBtns = [
      [`btn-${prefix}-new-window`, "doc-window-new", "새 창"],
      [`btn-${prefix}-arrange-all`, "doc-window-arrange", "모두 정렬"],
      [`btn-${prefix}-cascade`, "doc-window-cascade", "계단식 배열"],
      [`btn-${prefix}-switch-windows`, "doc-window-switch", "창 전환"],
    ];
    for (const [id, iconKey, label] of expectedBtns) {
      const btn = document.getElementById(id);
      assert.ok(btn, `${mod} toolbar button #${id} exists`);
      assert.equal(btn.querySelector(".tb-icon-svg")?.dataset?.icon, iconKey, `${id} uses reference icon ${iconKey}`);
      assert.equal(btn.querySelector(".tb-label")?.textContent, label, `${id} label matches`);
      assert.equal(/[▾▼▸►]/.test(btn.textContent), false, `${id} has no literal arrow glyph`);
    }
    const switchBtn = document.getElementById(`btn-${prefix}-switch-windows`);
    assert.equal(switchBtn.getAttribute("aria-haspopup"), "menu");
    assert.equal(switchBtn.querySelectorAll(".eo-chevron").length, 1, `${mod} switch button has single linear chevron`);

    // Toolbar + native menu arrange & cascade dispatch
    userClick(document.getElementById(`btn-${prefix}-arrange-all`));
    await flushAsyncTurns(6);
    assert.deepEqual(arranged.at(-1), { mode: "tile" });

    userClick(document.getElementById(`btn-${prefix}-cascade`));
    await flushAsyncTurns(6);
    assert.deepEqual(arranged.at(-1), { mode: "cascade" });

    host.__CONSORSOFFICE_NATIVE_MENU__("view:slide-cascade");
    await flushAsyncTurns(6);
    assert.deepEqual(arranged.at(-1), { mode: "cascade" });
    assert.equal(document.getElementById("status-command-feedback").textContent, "2개 문서 창을 겹치게 배열했습니다");
  }
});

test("PD-1139 BASE shared windows sync tables/fields/records/cells, keep independent table/view/panel/selection/zoom, support cross-window undo/redo, save/Save As, :1/:2 titles, and peer close", async () => {
  const { w1, w2, shell1, shell2 } = await openSharedPair("BASE", {
    initialTitle: "재고관리.eobase",
    triggerId: "btn-base-new-window",
    prepare: async (w1) => {
      const s1 = w1.host.__CONSORSOFFICE_BASE_BOARD_HOST__.getBaseStudio();
      s1.addField({ name: "수량", type: "number" });
      const tbl1 = s1.getState().tables[0];
      const fTitle = tbl1.fields[0].id;
      const fQty = tbl1.fields.find((f) => f.name === "수량").id;
      s1.addRecord({ [fTitle]: "초기 품목", [fQty]: 10 });
      s1.addTable({ name: "거래처" });
      // Return Window 1 to Table 1
      const tab1 = w1.document.querySelector(`.base-table-tab[data-table-id="${tbl1.id}"]`);
      tab1?.click?.();
    },
  });

  const s1 = w1.host.__CONSORSOFFICE_BASE_BOARD_HOST__.getBaseStudio();
  const s2 = w2.host.__CONSORSOFFICE_BASE_BOARD_HOST__.getBaseStudio();

  // :1 / :2 titles on both windows
  assert.match(w1.document.title, /재고관리\.eobase:1 — ConsorsOffice$/);
  assert.match(w2.document.title, /재고관리\.eobase:2 — ConsorsOffice$/);
  assert.equal(s2.getState().tables.length, 2, "두 번째 창에 테이블 2개가 초기 동기화된다");

  // Independent view in Window 2: switch to Table 2, switch Table 1 to kanban, open filter panel, change zoom
  const t1Id = s1.getState().tables[0].id;
  const t2Id = s1.getState().tables[1].id;
  w2.document.querySelector(`.base-table-tab[data-table-id="${t2Id}"]`)?.click?.();
  w2.userClick(w2.document.getElementById("btn-base-filter"));
  w2.host.__CONSORSOFFICE_ZOOM__.apply(125);
  await flushAsyncTurns(6);
  assert.equal(s2.getState().activeTableId, t2Id);
  assert.equal(w2.document.getElementById("base-query-bar").hidden, false);

  // Edit record cell in Window 1 -> syncs into Window 2 while preserving Window 2's active table, filter panel, and zoom!
  const recId = s1.getState().tables[0].records[0].id;
  const titleFieldId = s1.getState().tables[0].fields[0].id;
  s1.updateCell(recId, titleFieldId, "실시간 수정 품목");
  await flushAsyncTurns(10);

  assert.equal(s2.getState().tables[0].records[0].values[titleFieldId], "실시간 수정 품목", "셀 편집이 창 2에 실시간 반영된다");
  assert.equal(s2.getState().activeTableId, t2Id, "창 2의 활성 테이블 탭이 유지된다");
  assert.equal(w2.document.getElementById("base-query-bar").hidden, false, "창 2의 필터 패널 열림 상태가 유지된다");
  assert.equal(w2.document.getElementById("status-zoom-label").textContent, "125%", "창 2 배율이 독립 유지된다");
  assert.equal(w1.document.getElementById("status-zoom-label").textContent, "100%", "창 1 배율이 독립 유지된다");

  // Cross-window Undo (base-cells delta!) from Window 2 reverts Window 1 and Window 2
  w2.sandbox.dispatchWindowKeydown({ key: "z", ctrlKey: true });
  await flushAsyncTurns(12);
  assert.equal(s2.getState().tables[0].records[0].values[titleFieldId], "초기 품목", "창 2 실행 취소가 base-cells 델타를 되돌린다");
  assert.equal(s1.getState().tables[0].records[0].values[titleFieldId], "초기 품목", "창 2 실행 취소가 창 1에도 반영된다");

  // Cross-window Redo from Window 1 restores edit in BOTH windows
  w1.sandbox.dispatchWindowKeydown({ key: "z", ctrlKey: true, shiftKey: true });
  await flushAsyncTurns(12);
  assert.equal(s1.getState().tables[0].records[0].values[titleFieldId], "실시간 수정 품목");
  assert.equal(s2.getState().tables[0].records[0].values[titleFieldId], "실시간 수정 품목");

  // Switch Windows menu in BASE shows both :1 and :2
  w2.userClick(w2.document.getElementById("btn-base-switch-windows"));
  await flushAsyncTurns(6);
  const swMenu = w2.document.getElementById("eo-doc-switch-windows-menu");
  assert.ok(swMenu, "BASE 창 전환 팝업이 열린다");
  w2.host.__CONSORSOFFICE_DOC_WINDOW_ACTIONS__.closeSwitchMenu();

  // Save As in Window 2 clears dirty and updates filename on BOTH windows
  const origSave = shell2.commands.save_document_file;
  shell2.commands.save_document_file = (args) => {
    origSave(args);
    return { status: "saved", name: "재고관리_v2.eobase", bytes: 512 };
  };
  w2.userClick(w2.document.querySelector('.md-item[data-studio-menu-cmd="studio-save-as"]'));
  await flushAsyncTurns(16);
  assert.equal(w1.document.getElementById("app").dataset.dirty, "false", "창 2 저장이 창 1 dirty를 해제한다");
  assert.equal(w2.document.getElementById("app").dataset.dirty, "false");
  assert.match(w1.document.title, /^재고관리_v2\.eobase:1 — ConsorsOffice$/);
  assert.match(w2.document.title, /^재고관리_v2\.eobase:2 — ConsorsOffice$/);

  // Edit again so dirty=true, then close Window 2: peer exists -> immediate close without confirm_close; Window 1 drops :1
  s1.updateCell(recId, titleFieldId, "닫기 전 편집");
  await flushAsyncTurns(10);
  await w2.host.__CONSORSOFFICE_CLOSE_REQUEST__();
  await flushAsyncTurns(12);
  assert.equal(shell2.named("confirm_close").length, 0, "동료 창이 남아 있으면 저장 확인 없이 닫힌다");
  assert.equal(shell2.named("close_current_window").length, 1);
  assert.match(w1.document.title, /재고관리_v2\.eobase — ConsorsOffice$/, "단독 복귀 시 :1 접미사가 제거된다");
  assert.ok(!w1.document.title.includes(":1"));

  // Closing the last remaining dirty window prompts confirm_close
  shell1.commands.confirm_close = () => "cancel";
  await w1.host.__CONSORSOFFICE_CLOSE_REQUEST__();
  await flushAsyncTurns(10);
  assert.equal(shell1.named("close_current_window").length, 0, "마지막 창은 저장 확인에서 취소 시 닫히지 않는다");
});

test("PD-1139 BOARD shared windows sync shapes/text/images/connectors, preserve independent viewport/selection/dialog, support cross-window undo/redo, save, and peer close", async () => {
  const { w1, w2, shell1, shell2 } = await openSharedPair("BOARD", {
    initialTitle: "시스템도.eoboard",
    triggerId: "btn-board-new-window",
    prepare: async (w1) => {
      const b1 = w1.host.__CONSORSOFFICE_BASE_BOARD_HOST__.getBoardStudio();
      const n1 = b1.addNode({ kind: "shape", shapeType: "rect", x: 100, y: 100, w: 150, h: 80, text: "API 게이트웨이" });
      const n2 = b1.addNode({ kind: "shape", shapeType: "diamond", x: 360, y: 100, w: 150, h: 80, text: "인증 서버" });
      b1.addConnector({ fromId: n1.id, toId: n2.id, routing: "orthogonal", label: "검증" });
    },
  });

  const b1 = w1.host.__CONSORSOFFICE_BASE_BOARD_HOST__.getBoardStudio();
  const b2 = w2.host.__CONSORSOFFICE_BASE_BOARD_HOST__.getBoardStudio();

  assert.match(w1.document.title, /시스템도\.eoboard:1 — ConsorsOffice$/);
  assert.match(w2.document.title, /시스템도\.eoboard:2 — ConsorsOffice$/);
  assert.equal(b2.getState().nodes.length, 2);
  assert.equal(b2.getState().connectors.length, 1);

  // Independent viewport (zoom + pan) and selection and analysis dialog in Window 2
  b2.setZoom(150);
  b2._styleHooks.getMutableState().viewport.panX = 80;
  b2._styleHooks.getMutableState().viewport.panY = -40;
  b2.selectNode(b2.getState().nodes[0].id);
  b2.openAnalysisDialog();
  await flushAsyncTurns(6);

  // Add a text node and a PNG image node in Window 1 -> syncs into Window 2 (with real image registration!)
  const addedText = b1.addNode({ kind: "text", x: 120, y: 260, w: 200, h: 72, text: "실시간 메모 노드" });
  const pngBytes = Uint8Array.from(Buffer.from(TINY_PNG_B64, "base64"));
  const imgRes = await b1.insertPictureFromBytes(pngBytes, "diagram.png");
  assert.equal(imgRes.ok, true);
  await flushAsyncTurns(12);

  const st2 = b2.getState();
  assert.equal(st2.nodes.length, 4, "텍스트·그림 노드가 창 2에 실시간 동기화된다");
  assert.ok(st2.nodes.some((n) => n.id === addedText.id && n.text === "실시간 메모 노드"));
  const syncedImg = st2.nodes.find((n) => n.kind === "image");
  assert.ok(syncedImg && syncedImg.imageId, "그림 노드가 창 2로 동기화된다");
  assert.ok(w2.host.__CONSORSOFFICE_SHEET_UTILS__.getDocImage(syncedImg.imageId), "창 2 이미지 저장소에 실제 그림 바이트가 등록된다");
  // Independent viewport & selection & analysis dialog in Window 2 preserved!
  assert.equal(st2.viewport.zoom, 150, "창 2 캔버스 배율이 독립 유지된다");
  assert.equal(st2.viewport.panX, 80, "창 2 캔버스 팬 X가 독립 유지된다");
  assert.equal(st2.viewport.panY, -40, "창 2 캔버스 팬 Y가 독립 유지된다");
  assert.equal(b2._styleHooks.getSelection().node?.id, st2.nodes[0].id, "창 2 선택 노드가 유지된다");
  assert.match(w2.document.getElementById("board-analysis-body").textContent, /4/, "열려 있던 요소 분석 대화상자 수치가 갱신된다");

  // Close modal analysis dialog before keyboard Undo in Window 2
  w2.userClick(w2.document.getElementById("btn-board-analysis-close"));
  await flushAsyncTurns(4);

  // Cross-window Undo from Window 2 removes the image node in BOTH windows while preserving Window 2's zoom!
  w2.sandbox.dispatchWindowKeydown({ key: "z", ctrlKey: true });
  await flushAsyncTurns(12);
  assert.equal(b2.getState().nodes.length, 3, "창 2 실행 취소가 그림 추가를 되돌린다");
  assert.equal(b1.getState().nodes.length, 3, "창 2 실행 취소가 창 1에도 반영된다");
  assert.equal(b2.getState().viewport.zoom, 150, "교차 창 실행 취소 후에도 창 2 배율이 유지된다");

  // Cross-window Redo from Window 1 restores the image node in BOTH windows
  w1.sandbox.dispatchWindowKeydown({ key: "z", ctrlKey: true, shiftKey: true });
  await flushAsyncTurns(12);
  assert.equal(b1.getState().nodes.length, 4);
  assert.equal(b2.getState().nodes.length, 4);

  // Save in Window 1 clears dirty on BOTH windows
  w1.sandbox.dispatchWindowKeydown({ key: "s", ctrlKey: true });
  await flushAsyncTurns(16);
  assert.equal(w1.document.getElementById("app").dataset.dirty, "false");
  assert.equal(w2.document.getElementById("app").dataset.dirty, "false");

  // Dirty again and close Window 2 -> immediate close, Window 1 returns to solo title
  b1.addNode({ kind: "text", x: 500, y: 260, w: 160, h: 64, text: "종료 테스트" });
  await flushAsyncTurns(10);
  await w2.host.__CONSORSOFFICE_CLOSE_REQUEST__();
  await flushAsyncTurns(12);
  assert.equal(shell2.named("confirm_close").length, 0);
  assert.match(w1.document.title, /시스템도\.eoboard — ConsorsOffice$/);
  assert.ok(!w1.document.title.includes(":1"));

  shell1.commands.confirm_close = () => "cancel";
  await w1.host.__CONSORSOFFICE_CLOSE_REQUEST__();
  await flushAsyncTurns(10);
  assert.equal(shell1.named("close_current_window").length, 0);
});

test("PD-1139 Fail-Closed boundaries: cross-module isolation, prototype pollution, invalid URL/image magic, size cap, and PD-561 standalone recovery isolation", async () => {
  const SharedBC = createSharedChannelBus();
  const storage = createMemoryStorage();
  const records = new Map();
  const opened = [];
  const shellBase = createDesktopShellMock(records, opened);
  const shellBoard = createDesktopShellMock(records, opened);

  const baseWin = await createWorkspaceHarness({
    search: "?module=BASE&win=w-fc-base&shared=grp-cross-test",
    shellCommands: shellBase.commands,
    localStorage: storage,
    hostEnvExtras: { BroadcastChannel: SharedBC },
  });
  const boardWin = await createWorkspaceHarness({
    search: "?module=BOARD&win=w-fc-board&shared=grp-cross-test",
    shellCommands: shellBoard.commands,
    localStorage: storage,
    hostEnvExtras: { BroadcastChannel: SharedBC },
  });
  await flushAsyncTurns(16);

  const baseStudio = baseWin.host.__CONSORSOFFICE_BASE_BOARD_HOST__.getBaseStudio();
  const boardStudio = boardWin.host.__CONSORSOFFICE_BASE_BOARD_HOST__.getBoardStudio();
  const utils = baseWin.host.__CONSORSOFFICE_DOC_SHARED_BUFFER_UTILS__;

  // Cross-module edits on the same groupId must NOT cross-contaminate BASE <-> BOARD
  const tbl0 = baseStudio.getState().tables[0];
  baseStudio.addRecord({ [tbl0.fields[0].id]: "BASE 전용 데이터" });
  boardStudio.addNode({ kind: "text", x: 100, y: 100, w: 180, h: 64, text: "BOARD 전용 노드" });
  await flushAsyncTurns(10);
  assert.equal(boardStudio.getState().nodes.length, 1);
  assert.equal(baseStudio.getState().tables[0].records.length, 1);
  assert.equal(baseWin.host.__CONSORSOFFICE_DOC_SHARED_BUFFER__.peerCount(), 0, "이종 모듈 창은 동료 수에 포함되지 않는다");
  assert.equal(boardWin.host.__CONSORSOFFICE_DOC_SHARED_BUFFER__.peerCount(), 0);

  // Prototype pollution rejected Fail-Closed
  const pollutedBase = JSON.parse('{"version":1,"activeTableId":"tbl-1","tables":[{"id":"tbl-1","name":"T","fields":[{"id":"f1","name":"A","type":"text"}],"records":[{"id":"r1","values":{"__proto__":{"polluted":true}}}]}]}');
  assert.equal(utils.isSafeBaseState(pollutedBase), false, "중첩 __proto__ 키가 포함된 BASE 상태 거부");

  const pollutedBoard = JSON.parse('{"nodes":[{"id":"bn-1","kind":"text","x":10,"y":10,"w":100,"h":40,"text":"ok","constructor":{"bad":1}}],"connectors":[]}');
  assert.equal(utils.isSafeBoardState(pollutedBoard), false, "중첩 constructor 키가 포함된 BOARD 상태 거부");

  // Unsafe URL scheme in BASE url field rejected Fail-Closed
  const badUrlBase = structuredClone(baseStudio.getState());
  badUrlBase.tables[0].fields.push({ id: "fld-url", name: "링크", type: "url", validation: {} });
  badUrlBase.tables[0].records[0].values["fld-url"] = "javascript:alert(1)";
  assert.equal(utils.isSafeBaseState(badUrlBase), false, "javascript: 스킴 BASE 상태 거부");

  // Bad image magic in BOARD shared payload rejected Fail-Closed
  assert.equal(
    utils.isSafeBoardState({
      nodes: [],
      connectors: [],
      images: { "img-1": { format: "png", base64: Buffer.from("NOT_A_PNG_FILE_HEADER").toString("base64") } },
    }),
    false,
    "PNG 매직 불일치 BOARD 이미지 거부",
  );

  // Oversized node/table counts rejected Fail-Closed
  assert.equal(
    utils.isSafeBoardState({ nodes: new Array(utils.MAX_BOARD_NODES + 1).fill({ id: "x", kind: "text" }), connectors: [] }),
    false,
    "보드 노드 상한 초과 거부",
  );

  // Hostile BroadcastChannel injection on active group must leave state intact
  const rogue = new SharedBC("consorsoffice-doc-shared-v1-grp-cross-test");
  rogue.postMessage({
    v: 1,
    module: "BASE",
    groupId: "grp-cross-test",
    msgId: "m-rogue-1",
    sender: "evil-peer",
    type: "mutation",
    rev: 999,
    baseState: pollutedBase,
  });
  rogue.postMessage({
    v: 1,
    module: "BOARD",
    groupId: "grp-cross-test",
    msgId: "m-rogue-2",
    sender: "evil-peer",
    type: "mutation",
    rev: 999,
    boardState: pollutedBoard,
  });
  await flushAsyncTurns(8);
  assert.equal(baseStudio.getState().tables[0].records[0].values[tbl0.fields[0].id], "BASE 전용 데이터");
  assert.equal(boardStudio.getState().nodes[0].text, "BOARD 전용 노드");
  rogue.close();

  // PD-561 standalone recovery window (?recover without shared) stays strictly isolated for BOTH BASE and BOARD
  for (const mod of ["BASE", "BOARD"]) {
    const recMap = new Map();
    const openLog = [];
    const sA = createDesktopShellMock(recMap, openLog);
    const sB = createDesktopShellMock(recMap, openLog);
    const src = await createWorkspaceHarness({
      search: `?module=${mod}&win=w-rec-src-${mod}`,
      shellCommands: sA.commands,
      localStorage: createMemoryStorage(),
      hostEnvExtras: { BroadcastChannel: SharedBC },
    });
    await flushAsyncTurns(12);
    if (mod === "BASE") {
      const bs = src.host.__CONSORSOFFICE_BASE_BOARD_HOST__.getBaseStudio();
      bs.addRecord({ [bs.getState().tables[0].fields[0].id]: "복구 원본" });
    } else {
      src.host.__CONSORSOFFICE_BASE_BOARD_HOST__.getBoardStudio().addNode({ kind: "text", x: 50, y: 50, w: 160, h: 60, text: "복구 원본" });
    }
    src.userClick(studioItem(src.document, "view-new-window"));
    await flushAsyncTurns(12);
    const recId = openLog[0].recover;
    const standalone = await createWorkspaceHarness({
      search: `?module=${mod}&win=w-rec-copy-${mod}&recover=${recId}`,
      shellCommands: sB.commands,
      localStorage: createMemoryStorage(),
      hostEnvExtras: { BroadcastChannel: SharedBC },
    });
    await flushAsyncTurns(20);
    assert.equal(standalone.host.__CONSORSOFFICE_DOC_SHARED_BUFFER__.groupId(), "", `${mod} 순수 복구 창은 공유 그룹에 참여하지 않는다`);
    if (mod === "BASE") {
      const bsCopy = standalone.host.__CONSORSOFFICE_BASE_BOARD_HOST__.getBaseStudio();
      const bsSrc = src.host.__CONSORSOFFICE_BASE_BOARD_HOST__.getBaseStudio();
      bsCopy.addRecord({ [bsCopy.getState().tables[0].fields[0].id]: "복구본 단독 편집" });
      await flushAsyncTurns(8);
      assert.equal(bsCopy.getState().tables[0].records.length, 2);
      assert.equal(bsSrc.getState().tables[0].records.length, 1, "BASE 복구 창 편집이 원본으로 전파되지 않는다");
    } else {
      const brdCopy = standalone.host.__CONSORSOFFICE_BASE_BOARD_HOST__.getBoardStudio();
      const brdSrc = src.host.__CONSORSOFFICE_BASE_BOARD_HOST__.getBoardStudio();
      brdCopy.addNode({ kind: "text", x: 220, y: 50, w: 160, h: 60, text: "복구본 단독 노드" });
      await flushAsyncTurns(8);
      assert.equal(brdCopy.getState().nodes.length, 2);
      assert.equal(brdSrc.getState().nodes.length, 1, "BOARD 복구 창 편집이 원본으로 전파되지 않는다");
    }
  }
});
