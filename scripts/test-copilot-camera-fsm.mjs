import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createFakeClock, settle } from "./test-support/fake-clock.mjs";
import { createWorkspaceHarness } from "./webui-dom-harness.mjs";

const UI = (name) => fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url));

function loadFsm() {
  const env = {};
  loadUiModule(UI("copilot-camera-fsm.js"), env);
  return env.__CONSORSOFFICE_COPILOT_CAMERA_FSM__;
}

function assertAllStateInvariants(state, context) {
  // Invariant 1: NoFocusTheft
  assert.equal(
    state.userFocused && state.camera === "FOLLOWING",
    false,
    `NoFocusTheft violated at ${context}: ${JSON.stringify(state)}`,
  );
  // Invariant 2: CleanIdleShadow
  if (state.phase === "IDLE") {
    assert.equal(state.shadowDirty, false, `CleanIdleShadow (shadowDirty) violated at ${context}`);
    assert.equal(state.collision, false, `CleanIdleShadow (collision) violated at ${context}`);
  }
  // Invariant 3: NoSilentConflictAccept (state form)
  assert.equal(
    state.collision && state.phase === "STAGED_REVIEW",
    false,
    `NoSilentConflictAccept (collision in STAGED_REVIEW) violated at ${context}`,
  );
  // Invariant 4: CameraFreeWhenIdle (+ active states never FREE)
  if (state.phase === "IDLE") {
    assert.equal(state.camera, "FREE", `CameraFreeWhenIdle (camera) violated at ${context}`);
    assert.equal(state.targetLabel, "", `CameraFreeWhenIdle (targetLabel) violated at ${context}`);
    assert.equal(state.targetDirection, null, `CameraFreeWhenIdle (targetDirection) violated at ${context}`);
  } else {
    assert.ok(
      state.camera === "DETACHED_BADGE" || state.camera === "FOLLOWING",
      `Active state camera must be DETACHED_BADGE or FOLLOWING at ${context}: ${state.camera}`,
    );
  }
}

test("deterministic BFS verifies all 7 (phase, camera) pairs and all 5 safety invariants with 0 violations", () => {
  const api = loadFsm();
  assert.deepEqual(api.STATES, {
    IDLE: "IDLE",
    STREAMING: "STREAMING",
    STAGED_REVIEW: "STAGED_REVIEW",
    CONFLICT_REVIEW: "CONFLICT_REVIEW",
  });
  assert.deepEqual(api.CAMERA, {
    FREE: "FREE",
    DETACHED_BADGE: "DETACHED_BADGE",
    FOLLOWING: "FOLLOWING",
  });

  const ACTIONS = [
    { name: "startRun", run: (f) => f.startRun({ aiBaseRev: 1, targetLabel: "C12", targetDirection: "down" }) },
    { name: "focusTrue", run: (f) => f.setUserFocused(true) },
    { name: "focusFalse", run: (f) => f.setUserFocused(false) },
    { name: "clickFollow", run: (f) => f.clickFollow() },
    { name: "userInputDetach", run: (f) => f.userInputDetach() },
    { name: "updateTarget", run: (f) => f.updateTarget({ targetLabel: "D20", targetDirection: "right" }) },
    { name: "detectCollisionSameRev", run: (f) => f.detectCollision({ liveRev: 1 }) },
    { name: "detectCollisionBumpRev", run: (f) => f.detectCollision({ liveRev: 2 }) },
    { name: "completeStagingClean", run: (f) => f.completeStaging({ hasConflict: false }) },
    { name: "completeStagingConflict", run: (f) => f.completeStaging({ hasConflict: true }) },
    { name: "accept", run: (f) => f.accept() },
    { name: "resolveKeepMine", run: (f) => f.resolveConflict("keep_mine") },
    { name: "resolveMergeAi", run: (f) => f.resolveConflict("merge_ai") },
    { name: "resolveDiscard", run: (f) => f.resolveConflict("discard") },
    { name: "resolveInvalid", run: (f) => f.resolveConflict("invalid_action") },
    { name: "cancel", run: (f) => f.cancel() },
  ];

  const keyOf = (s) => [
    s.phase,
    s.camera,
    s.userFocused ? 1 : 0,
    s.shadowDirty ? 1 : 0,
    s.collision ? 1 : 0,
    s.targetLabel ? 1 : 0,
    s.targetDirection || "none",
  ].join("|");

  const replayPath = (path) => {
    const fsm = api.createCameraFsm();
    for (const action of path) action.run(fsm);
    return fsm;
  };

  const initialFsm = api.createCameraFsm();
  const initialState = initialFsm.getState();
  assertAllStateInvariants(initialState, "initial");

  const visited = new Map();
  const queue = [];
  const initKey = keyOf(initialState);
  visited.set(initKey, { state: initialState, path: [] });
  queue.push({ key: initKey, path: [] });

  const reachablePhaseCamera = new Set();
  let totalTransitions = 0;

  while (queue.length > 0) {
    const { path } = queue.shift();
    const baseFsm = replayPath(path);
    const before = baseFsm.getState();
    reachablePhaseCamera.add(`${before.phase}:${before.camera}`);
    assertAllStateInvariants(before, `state(${path.map((a) => a.name).join("->") || "init"})`);

    // Assert canAutoScroll exact formula on every reachable state.
    assert.equal(
      baseFsm.canAutoScroll(),
      before.camera === "FOLLOWING" && !before.userFocused && before.phase !== "IDLE",
      `canAutoScroll mismatch on ${JSON.stringify(before)}`,
    );

    // Invariant 5: NoDeadlock — verify clean exit to (IDLE, FREE) from every reachable state.
    {
      const cancelFsm = replayPath(path);
      cancelFsm.cancel();
      const afterCancel = cancelFsm.getState();
      assert.equal(afterCancel.phase, "IDLE", "NoDeadlock: cancel must reach IDLE");
      assert.equal(afterCancel.camera, "FREE", "NoDeadlock: cancel must reach FREE");
      assertAllStateInvariants(afterCancel, "post-cancel");
    }
    if (before.phase === "STAGED_REVIEW") {
      const acceptFsm = replayPath(path);
      const ok = acceptFsm.accept();
      assert.equal(ok, true, "NoDeadlock: STAGED_REVIEW accept must succeed");
      const afterAccept = acceptFsm.getState();
      assert.equal(afterAccept.phase, "IDLE");
      assert.equal(afterAccept.camera, "FREE");
      assertAllStateInvariants(afterAccept, "post-accept");
    }
    if (before.phase === "CONFLICT_REVIEW") {
      for (const resolution of ["keep_mine", "merge_ai", "discard"]) {
        const resFsm = replayPath(path);
        const ok = resFsm.resolveConflict(resolution);
        assert.equal(ok, true, `NoDeadlock: CONFLICT_REVIEW resolveConflict(${resolution}) must succeed`);
        const afterRes = resFsm.getState();
        assert.equal(afterRes.phase, "IDLE");
        assert.equal(afterRes.camera, "FREE");
        assert.equal(afterRes.lastResolution, resolution);
        assertAllStateInvariants(afterRes, `post-resolve-${resolution}`);
      }
    }

    // Explore all outgoing transitions.
    for (const action of ACTIONS) {
      const nextFsm = replayPath(path);
      const result = action.run(nextFsm);
      const after = nextFsm.getState();
      totalTransitions += 1;

      const label = `${path.map((a) => a.name).join("->") || "init"} + ${action.name}`;
      assertAllStateInvariants(after, label);

      // Transition-level Invariant 1 (NoFocusTheft): clickFollow while userFocused must be rejected.
      if (action.name === "clickFollow" && before.userFocused) {
        assert.equal(result, false, `clickFollow must reject while userFocused at ${label}`);
        assert.notEqual(after.camera, "FOLLOWING", `camera must not become FOLLOWING while userFocused at ${label}`);
      }

      // Transition-level Invariant 3 (NoSilentConflictAccept):
      // accept() while collision===true must NEVER succeed or enter IDLE.
      if (action.name === "accept" && before.collision) {
        assert.equal(result, false, `accept must be rejected when collision===true at ${label}`);
        assert.notEqual(after.phase, "IDLE", `collision must never silently return to IDLE on accept at ${label}`);
      }
      if (action.name === "completeStagingClean" && before.phase === "STREAMING" && before.collision) {
        assert.equal(after.phase, "CONFLICT_REVIEW", `latched collision must enter CONFLICT_REVIEW at ${label}`);
      }
      if (action.name === "completeStagingConflict" && before.phase === "STREAMING") {
        assert.equal(after.phase, "CONFLICT_REVIEW", `hasConflict must enter CONFLICT_REVIEW at ${label}`);
      }
      if (action.name === "resolveInvalid") {
        assert.equal(result, false, `invalid resolution action must fail closed at ${label}`);
      }

      const nextKey = keyOf(after);
      if (!visited.has(nextKey)) {
        const nextPath = [...path, action];
        visited.set(nextKey, { state: after, path: nextPath });
        queue.push({ key: nextKey, path: nextPath });
      }
    }
  }

  const expectedPairs = [
    "CONFLICT_REVIEW:DETACHED_BADGE",
    "CONFLICT_REVIEW:FOLLOWING",
    "IDLE:FREE",
    "STAGED_REVIEW:DETACHED_BADGE",
    "STAGED_REVIEW:FOLLOWING",
    "STREAMING:DETACHED_BADGE",
    "STREAMING:FOLLOWING",
  ];
  const actualPairs = Array.from(reachablePhaseCamera).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  assert.deepEqual(actualPairs, expectedPairs, "exactly 7 (phase, camera) pairs must be reachable");
  assert.ok(visited.size >= 14, `expected thorough finite state-space coverage, got ${visited.size} states`);
  assert.equal(totalTransitions, visited.size * ACTIONS.length);
});

test("cursor supports setHiddenByPref, 60ms throttled ingestTarget, and sibling non-aria-hidden review layer", async () => {
  const { document } = await createWorkspaceHarness();
  const env = {};
  loadUiModule(UI("copilot-cursor.js"), env);
  const api = env.__CONSORSOFFICE_COPILOT_CURSOR__;
  assert.equal(api.TARGET_THROTTLE_MS, 60);

  const clock = createFakeClock();
  const win = { innerWidth: 1200, innerHeight: 800, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout };
  const cursor = api.createCopilotCursor({ document, win, now: clock.now, scheduler: clock });

  cursor.show();
  const cursorLayer = document.getElementById("eo-copilot-cursor-layer");
  assert.equal(cursorLayer.getAttribute("aria-hidden"), "true");
  assert.equal(cursorLayer.hidden, false);

  // Sibling top-layer review bar container has NO aria-hidden and pointer-events: none.
  const reviewLayer = cursor.ensureReviewLayer();
  assert.equal(reviewLayer.id, "eo-copilot-review-bar-layer");
  assert.equal(reviewLayer.className, "eo-copilot-review-bar-layer");
  assert.equal(reviewLayer.hasAttribute("aria-hidden"), false, "review layer must never be aria-hidden");
  assert.equal(reviewLayer.style.getPropertyValue("pointer-events"), "none");
  assert.notEqual(reviewLayer, cursorLayer);
  assert.equal(cursorLayer.contains(reviewLayer), false, "review layer must be a sibling, not inside aria-hidden cursor layer");

  // Throttled ingestTarget coalesces burst coordinates within TARGET_THROTTLE_MS (60ms).
  cursor.place(0, 0);
  const first = cursor.ingestTarget(100, 100, { duration: 120 });
  assert.equal(first, true, "first ingest dispatches immediately");
  clock.advance(20);
  assert.equal(cursor.ingestTarget(200, 200, { duration: 120 }), false, "second burst within 60ms is throttled");
  assert.equal(cursor.ingestTarget(300, 300, { duration: 120 }), false, "third burst overwrites pending target");
  clock.advance(50); // crosses 60ms trailing window
  clock.drain();
  assert.deepEqual(cursor.position, { x: 300, y: 300 }, "trailing coalesced target completes smoothly");

  // setHiddenByPref suppresses visual cursor without breaking review layer.
  cursor.setHiddenByPref(true);
  assert.equal(cursor.isHiddenByPref(), true);
  assert.equal(cursorLayer.hidden, true);
  assert.equal(document.getElementById("eo-copilot-review-bar-layer"), reviewLayer, "review layer stays mounted when cursor hidden");
  cursor.show();
  assert.equal(cursorLayer.hidden, true, "show() respects hiddenByPref");
  cursor.setHiddenByPref(false);
  assert.equal(cursorLayer.hidden, false, "unhiding pref restores visible cursor");

  cursor.destroy();
  assert.equal(document.getElementById("eo-copilot-cursor-layer"), null);
  assert.equal(document.getElementById("eo-copilot-review-bar-layer"), null, "destroy cleans up sibling review layer");
  await settle();
});

test("presence supports conflict_review, 4Hz ticker with completion-only aria-live, and 0ms passive capture detach", async () => {
  const { document } = await createWorkspaceHarness();
  const env = {};
  loadUiModule(UI("icons.js"), env);
  loadUiModule(UI("copilot-camera-fsm.js"), env);
  loadUiModule(UI("copilot-cursor.js"), env);
  loadUiModule(UI("copilot-presence.js"), env);

  const clock = createFakeClock();
  const winListeners = new Map();
  const win = {
    innerWidth: 1200,
    innerHeight: 800,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    addEventListener(type, fn, opts) {
      const list = winListeners.get(type) || [];
      list.push({ fn, opts });
      winListeners.set(type, list);
    },
    removeEventListener(type, fn) {
      winListeners.set(type, (winListeners.get(type) || []).filter((entry) => entry.fn !== fn));
    },
    dispatch(type) {
      for (const entry of (winListeners.get(type) || []).slice()) entry.fn({ type });
    },
  };

  const fsm = env.__CONSORSOFFICE_COPILOT_CAMERA_FSM__.createCameraFsm();
  const cursor = env.__CONSORSOFFICE_COPILOT_CURSOR__.createCopilotCursor({ document, win, now: clock.now, scheduler: clock });
  const presence = env.__CONSORSOFFICE_COPILOT_PRESENCE__.createCopilotPresence({
    document,
    win,
    now: clock.now,
    isReducedMotion: () => false,
    setTimeoutFn: clock.setTimeout,
    clearTimeoutFn: clock.clearTimeout,
  });
  presence.attachCursor(cursor);

  // conflict_review state label
  presence.setState("conflict_review");
  assert.equal(presence.getState(), "conflict_review");
  assert.equal(presence.getLabel(), "충돌 검토");
  assert.equal(document.getElementById("eo-copilot-presence-pill").querySelector(".eo-copilot-presence-state").textContent, "충돌 검토");

  // 4Hz ticker throttling & completion-only aria-live="polite"
  assert.equal(env.__CONSORSOFFICE_COPILOT_PRESENCE__.TICKER_INTERVAL_MS, 250);
  let domTickerWrites = 0;
  let liveWrites = 0;
  presence.pushTicker("초기 단계", { completed: false });
  const tickerNode = document.getElementById("eo-copilot-presence-ticker");
  const liveNode = document.getElementById("eo-copilot-presence-live");
  assert.ok(tickerNode, "ticker node created");
  assert.ok(liveNode, "aria-live status node created");
  assert.equal(liveNode.getAttribute("aria-live"), "polite");
  assert.equal(liveNode.textContent, "", "aria-live must stay empty mid-stream");

  const origTickerDesc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(tickerNode), "textContent")
    || Object.getOwnPropertyDescriptor(tickerNode, "textContent");
  const origLiveDesc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(liveNode), "textContent")
    || Object.getOwnPropertyDescriptor(liveNode, "textContent");
  if (origTickerDesc?.set && origLiveDesc?.set) {
    Object.defineProperty(tickerNode, "textContent", {
      get: () => origTickerDesc.get.call(tickerNode),
      set: (v) => { domTickerWrites += 1; origTickerDesc.set.call(tickerNode, v); },
    });
    Object.defineProperty(liveNode, "textContent", {
      get: () => origLiveDesc.get.call(liveNode),
      set: (v) => { liveWrites += 1; origLiveDesc.set.call(liveNode, v); },
    });
  }

  // Push 20 rapid updates over 200ms (< 250ms): 0 immediate DOM writes, coalesced to 1 trailing write at 250ms.
  for (let i = 1; i <= 20; i += 1) {
    clock.advance(10);
    presence.pushTicker(`단계 ${i}`, { completed: false });
  }
  assert.equal(domTickerWrites, 0, "no extra DOM ticker writes inside 250ms window");
  assert.equal(liveWrites, 0, "no aria-live writes mid-stream");
  assert.equal(liveNode.textContent, "", "aria-live remains silent mid-stream");

  clock.advance(60); // reaches >= 250ms -> single trailing flush
  assert.equal(domTickerWrites, 1, "exactly 1 coalesced flush per 250ms (max 4Hz)");
  assert.equal(tickerNode.textContent, "단계 20");
  assert.equal(liveNode.textContent, "", "trailing non-completed flush still does not spam aria-live");

  // Completion flushes both visible ticker and aria-live="polite"
  presence.pushTicker("편집 완료", { completed: true });
  assert.equal(tickerNode.textContent, "편집 완료");
  assert.equal(liveNode.textContent, "편집 완료");
  assert.equal(liveWrites, 1, "aria-live updated exactly once on completion");

  // bindCameraFsm: directional badge + Follow AI pill + SVG icon + 0ms passive capture detach
  const followCalls = [];
  const conflictJumps = [];
  const unbind = presence.bindCameraFsm(fsm, {
    onFollowClick: (st, ok) => followCalls.push([st.camera, ok]),
    onJumpConflict: (st) => conflictJumps.push(st.phase),
    win,
    document,
  });

  // Verify passive capture listeners attached for wheel, touchstart, keydown.
  for (const evType of ["wheel", "touchstart", "keydown"]) {
    const regs = winListeners.get(evType) || [];
    assert.equal(regs.length, 1, `${evType} listener registered on window`);
    assert.equal(regs[0].opts.capture, true, `${evType} uses capture phase`);
    assert.equal(regs[0].opts.passive, true, `${evType} uses passive listener`);
  }

  const reviewLayer = document.getElementById("eo-copilot-review-bar-layer");
  assert.ok(reviewLayer && !reviewLayer.hasAttribute("aria-hidden"), "badge mounted in non-aria-hidden review layer");
  const badge = reviewLayer.querySelector(".eo-copilot-camera-badge");
  const followBtn = badge.querySelector(".eo-copilot-follow-btn");
  assert.equal(badge.hidden, true, "badge hidden when IDLE");

  fsm.startRun({ aiBaseRev: 10, targetLabel: "C12", targetDirection: "down" });
  assert.equal(badge.hidden, false);
  assert.equal(followBtn.textContent, "AI 따라가기");
  assert.equal(followBtn.getAttribute("aria-pressed"), "false");
  assert.equal(badge.querySelector(".eo-copilot-camera-target").textContent, "C12");
  const dirIcon = badge.querySelector(".eo-copilot-camera-dir svg");
  assert.ok(dirIcon, "directional badge renders SVG icon via __CONSORSOFFICE_ICONS__");
  assert.equal(/[↓↑→←▸▾▼▲]/.test(badge.textContent), false, "zero Unicode arrow glyphs allowed");

  // Click Follow AI -> enters FOLLOWING
  followBtn.click();
  assert.equal(fsm.getState().camera, "FOLLOWING");
  assert.equal(followBtn.textContent, "추적 중");
  assert.equal(followBtn.getAttribute("aria-pressed"), "true");
  assert.deepEqual(followCalls, [["FOLLOWING", true]]);

  // 0ms synchronous detach on wheel, touchstart, keydown!
  win.dispatch("wheel");
  assert.equal(fsm.getState().camera, "DETACHED_BADGE", "wheel detaches synchronously in 0ms");
  assert.equal(followBtn.textContent, "AI 따라가기");

  fsm.clickFollow();
  assert.equal(fsm.getState().camera, "FOLLOWING");
  win.dispatch("touchstart");
  assert.equal(fsm.getState().camera, "DETACHED_BADGE", "touchstart detaches synchronously in 0ms");

  fsm.clickFollow();
  assert.equal(fsm.getState().camera, "FOLLOWING");
  win.dispatch("keydown");
  assert.equal(fsm.getState().camera, "DETACHED_BADGE", "keydown detaches synchronously in 0ms");

  // Conflict review jump hook
  fsm.completeStaging({ hasConflict: true });
  assert.equal(fsm.getState().phase, "CONFLICT_REVIEW");
  followBtn.click();
  assert.deepEqual(conflictJumps, ["CONFLICT_REVIEW"]);

  // Unbind removes listeners and badge cleanly.
  unbind();
  for (const evType of ["wheel", "touchstart", "keydown"]) {
    assert.equal((winListeners.get(evType) || []).length, 0, `${evType} listener cleaned up on unbind`);
  }
  assert.equal(reviewLayer.querySelector(".eo-copilot-camera-badge"), null);
  cursor.destroy();
  presence.destroy();
  await settle();
});

test("copilot-prefs hideAiCursor, copilot-spatial canAutoScroll guard, and copilot-step-labels vector/HWP tools", async () => {
  // 1. copilot-prefs hideAiCursor (WCAG 2.2.2)
  const prefsEnv = {
    __CONSORSOFFICE_COPILOT_TEXT__: { utf8ByteLength: (t) => Buffer.byteLength(String(t), "utf8") },
  };
  loadUiModule(UI("copilot-prefs.js"), prefsEnv);
  const prefsApi = prefsEnv.__CONSORSOFFICE_COPILOT_PREFS__;
  assert.equal(prefsApi.DEFAULT_HIDE_AI_CURSOR, false);

  const backing = new Map();
  const storage = {
    getItem: (k) => (backing.has(k) ? backing.get(k) : null),
    setItem: (k, v) => backing.set(k, String(v)),
  };
  const store = prefsApi.createCopilotPrefsStore({
    catalog: { DEFAULT_REASONING_EFFORT: "medium" },
    getStorage: () => storage,
  });
  assert.equal(store.getHideAiCursor(), false);
  await store.setHideAiCursor(true);
  assert.equal(store.getHideAiCursor(), true);

  const reloaded = prefsApi.createCopilotPrefsStore({
    catalog: { DEFAULT_REASONING_EFFORT: "medium" },
    getStorage: () => storage,
  });
  let synced = null;
  await reloaded.sync((snap) => { synced = snap; });
  assert.equal(synced?.hideAiCursor, true);
  assert.equal(reloaded.getHideAiCursor(), true);

  // 2. copilot-spatial canAutoScroll guard
  const spatialEnv = {};
  loadUiModule(UI("copilot-spatial.js"), spatialEnv);
  const spatial = spatialEnv.__CONSORSOFFICE_COPILOT_SPATIAL__;
  const boardState = { viewport: { panX: 0, panY: 0, zoom: 100 } };
  let transformCount = 0;
  const studio = {
    _styleHooks: {
      getMutableState: () => boardState,
      applyViewportTransform: () => { transformCount += 1; },
    },
  };
  const blockedBoard = await spatial.panBoardToBounds(studio, { x: 2000, y: 1500, w: 200, h: 100 }, {
    canvasRect: { left: 0, top: 0, width: 800, height: 600 },
    reducedMotion: true,
    canAutoScroll: () => false,
  });
  assert.equal(blockedBoard, false);
  assert.equal(transformCount, 0, "panBoardToBounds skipped when canAutoScroll returns false");

  let scrollIntoViewCalls = 0;
  const plainStage = { parentElement: null, scrollIntoView: () => { scrollIntoViewCalls += 1; } };
  const blockedSlide = await spatial.focusSlideArea(plainStage, { left: 1000, top: 800, width: 200, height: 100 }, {
    reducedMotion: true,
    canAutoScroll: () => false,
  });
  assert.equal(blockedSlide, false);
  assert.equal(scrollIntoViewCalls, 0, "focusSlideArea skipped scrollIntoView when canAutoScroll returns false");

  // 3. copilot-step-labels safe Korean labels (no sheet names, no PII, no explanatory sentences)
  const labelEnv = {};
  loadUiModule(UI("copilot-step-labels.js"), labelEnv);
  const { describeToolCall } = labelEnv.__CONSORSOFFICE_COPILOT_STEP_LABELS__;

  const cases = [
    [{ name: "sheet.apply_range_formula", range: "b2:d50", sheet: "급여비밀시트" }, "B2:D50 수식 적용"],
    [{ name: "sheet.apply_range_formula", range: "invalid", sheet: "비밀" }, "시트 범위 수식 적용"],
    [{ name: "sheet.normalize_column", column: "c", sheet: "고객목록" }, "C열 정규화"],
    [{ name: "sheet.normalize_column", column: "비밀컬럼" }, "시트 열 정규화"],
    [{ name: "sheet.merge_by_schema", leftSheet: "인사", rightSheet: "급여" }, "시트 스키마 병합"],
    [{ name: "doc.table_patch_rows", rows: [{ row: 0 }, { row: 1 }], secret: "주민번호" }, "표 2행 수정"],
    [{ name: "read_hwp_outline", title: "대외비" }, "HWP 문서 개요 읽음"],
    [{ name: "read_hwp_table_rows", startRow: 0, rowCount: 10, sheet: "비밀" }, "HWP 표 1~10행 읽음"],
  ];
  for (const [tc, expected] of cases) {
    const out = describeToolCall(tc);
    assert.equal(out, expected);
    assert.equal(/급여|고객|인사|주민|대외비|비밀|하세요|하십시오/.test(out), false, `label must stay PII-free and non-explanatory: ${out}`);
  }
});
