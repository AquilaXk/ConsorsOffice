import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createMemoryStorage, switchModule } from "./test-support/modules.mjs";

// PD-1147: SHEET·SLIDE 옵션 ▸ 접근성 탭 한국어 실캡처 1:1 정렬 및 실시간 상태 표시줄·
// 오프라인 피드백 소리·애니메이션·화면 설명 스타일/바로 가기 키·함수 화면 설명 표시·
// 문서 표시 옵션 글꼴 크기 양방향 동기화·시작 화면 표시 실배선.

const REPO = fileURLToPath(new URL("../", import.meta.url));
const byId = (h, id) => h.document.getElementById(id);

async function openMod(mod, extra = {}) {
  const h = await createWorkspaceHarness(extra);
  switchModule(h.document, mod);
  await flushAsyncTurns(8);
  return h;
}

async function openOptions(h, mod) {
  const item = h.document.querySelector(`#menu-bar .md-item[data-kinds~="${mod}"][data-studio-menu-cmd="doc-options"]`);
  assert.ok(item, `${mod} options menu item exists`);
  h.userClick(item);
  await flushAsyncTurns(6);
}

async function selectTab(h, dialogId, attr, name) {
  const tab = h.document.querySelector(`#${dialogId} [${attr}="${name}"]`);
  assert.ok(tab, `${dialogId} tab ${name} exists`);
  h.userClick(tab);
  await flushAsyncTurns(3);
}

async function confirm(h, btnId) {
  h.userClick(byId(h, btnId));
  await flushAsyncTurns(6);
}

test("PD-1147 SHEET accessibility tab matches Korean real capture 1:1 with left nav, 4 sections, 8 controls, and 취소->확인 footer", async () => {
  const h = await openMod("SHEET");
  await openOptions(h, "SHEET");
  const dlg = byId(h, "sheet-options-dialog");
  assert.equal(dlg.open, true);

  assert.deepEqual(
    [...dlg.querySelectorAll(".dialog-tab")].map((t) => t.textContent.trim()),
    ["일반", "수식", "언어 교정", "저장", "접근성", "고급", "리본 사용자 지정", "빠른 실행 도구 모음"],
  );
  assert.deepEqual(
    [...dlg.querySelectorAll(".dialog-footer button")].map((b) => b.textContent.trim()),
    ["취소", "확인"],
  );

  await selectTab(h, "sheet-options-dialog", "data-sheet-opt-tab", "accessibility");
  const panel = h.document.querySelector('#sheet-options-dialog [data-sheet-opt-panel="accessibility"]');
  assert.ok(panel && !panel.hidden, "SHEET accessibility panel is visible");

  const legends = [...panel.querySelectorAll("legend")].map((el) => el.textContent.trim());
  assert.deepEqual(legends, [
    "다른 사람이 문서에 액세스할 수 있도록 설정",
    "피드백 옵션",
    "응용 프로그램 표시 옵션",
    "문서 표시 옵션",
  ]);
  for (const text of legends) {
    assert.doesNotMatch(text, /(?:하세요|하십시오|해 주세요)/, "legend carries no banned instruction ending");
  }

  const checkboxes = [...panel.querySelectorAll(".dialog-checkbox span")].map((el) => el.textContent.trim());
  assert.deepEqual(checkboxes, [
    "작업 중 접근성 검사 계속 실행",
    "작업 완료 후 소리로 알림",
    "작업 완료 후 애니메이션으로 알림",
    "함수 화면 설명 표시",
    "이 응용 프로그램을 시작할 때 시작 화면 표시",
  ]);

  const labels = [...panel.querySelectorAll(".dialog-label")].map((el) => el.textContent.trim());
  assert.deepEqual(labels, ["소리 구성표", "화면 설명 스타일", "글꼴 크기"]);

  const soundSchemes = [...byId(h, "sheet-opt-a11y-sound-scheme").querySelectorAll("option")].map((o) => [o.value, o.textContent.trim()]);
  assert.deepEqual(soundSchemes, [["modern", "현대형"], ["classic", "클래식"]]);

  const tipStyles = [...byId(h, "sheet-opt-a11y-screentip-style").querySelectorAll("option")].map((o) => [o.value, o.textContent.trim()]);
  assert.deepEqual(tipStyles, [
    ["full", "화면 설명에 기능 설명 표시"],
    ["name", "화면 설명에 기능 설명 표시 안 함"],
    ["none", "화면 설명 표시 안 함"],
  ]);

  // Sound scheme combo starts disabled while sound feedback is off and enables when checked.
  const soundCb = byId(h, "sheet-opt-a11y-sound");
  const schemeSel = byId(h, "sheet-opt-a11y-sound-scheme");
  assert.equal(soundCb.checked, false);
  assert.equal(schemeSel.disabled, true);
  soundCb.checked = true;
  soundCb.dispatchEvent({ type: "change", bubbles: true });
  assert.equal(schemeSel.disabled, false);
  soundCb.checked = false;
  soundCb.dispatchEvent({ type: "change", bubbles: true });
  assert.equal(schemeSel.disabled, true);

  // Bidirectional font size sync between Accessibility Document Display and General tab.
  const a11yFont = byId(h, "sheet-opt-a11y-font-size");
  const genFont = byId(h, "sheet-opt-font-size");
  assert.equal(a11yFont.value, "11");
  assert.equal(genFont.value, "11");
  a11yFont.value = "14";
  a11yFont.dispatchEvent({ type: "change", bubbles: true });
  assert.equal(genFont.value, "14");
  genFont.value = "18";
  genFont.dispatchEvent({ type: "change", bubbles: true });
  assert.equal(a11yFont.value, "18");
  await confirm(h, "btn-sheet-opt-ok");
  assert.equal(h.host.__CONSORSOFFICE_OFFICE_OPTIONS__.sheetDefaultFontSizePt(), 18);
  assert.equal(h.host.__CONSORSOFFICE_SHEET_DEFAULT_FONT__.get()?.size, 18);
});

test("PD-1147 SLIDE accessibility tab matches reference captures 1:1 with left nav, 3 local sections, 6 controls, and no fabricated alt-text or animation toggle", async () => {
  const h = await openMod("SLIDE");
  await openOptions(h, "SLIDE");
  const dlg = byId(h, "slide-options-dialog");
  assert.equal(dlg.open, true);

  assert.deepEqual(
    [...dlg.querySelectorAll(".dialog-tab")].map((t) => t.textContent.trim()),
    ["일반", "언어 교정", "저장", "접근성", "고급", "리본 사용자 지정", "빠른 실행 도구 모음"],
  );
  assert.deepEqual(
    [...dlg.querySelectorAll(".dialog-footer button")].map((b) => b.textContent.trim()),
    ["취소", "확인"],
  );

  await selectTab(h, "slide-options-dialog", "data-slide-opt-tab", "accessibility");
  const panel = h.document.querySelector('#slide-options-dialog [data-slide-opt-panel="accessibility"]');
  assert.ok(panel && !panel.hidden, "SLIDE accessibility panel is visible");

  const legends = [...panel.querySelectorAll("legend")].map((el) => el.textContent.trim());
  assert.deepEqual(legends, [
    "다른 사람이 문서에 액세스할 수 있도록 설정",
    "피드백 옵션",
    "응용 프로그램 표시 옵션",
  ]);
  for (const text of legends) {
    assert.doesNotMatch(text, /(?:하세요|하십시오|해 주세요)/, "legend carries no banned instruction ending");
  }

  const checkboxes = [...panel.querySelectorAll(".dialog-checkbox span")].map((el) => el.textContent.trim());
  assert.deepEqual(checkboxes, [
    "작업 중 접근성 검사 계속 실행",
    "작업 완료 후 소리로 알림",
    "화면 설명에 바로 가기 키 표시",
    "이 응용 프로그램을 시작할 때 시작 화면 표시",
  ]);
  assert.equal(byId(h, "slide-opt-a11y-animation"), null, "reference presentation accessibility tab has no animation feedback toggle");
  assert.equal(byId(h, "slide-opt-a11y-auto-alt"), null, "cloud AI automatic alt text is not fabricated offline");

  const labels = [...panel.querySelectorAll(".dialog-label")].map((el) => el.textContent.trim());
  assert.deepEqual(labels, ["소리 구성표", "화면 설명 스타일"]);

  const soundCb = byId(h, "slide-opt-a11y-sound");
  const schemeSel = byId(h, "slide-opt-a11y-sound-scheme");
  assert.equal(soundCb.checked, false);
  assert.equal(schemeSel.disabled, true);
  soundCb.checked = true;
  soundCb.dispatchEvent({ type: "change", bubbles: true });
  assert.equal(schemeSel.disabled, false);
});

test("PD-1147 SHEET live status bar, animation reduce-motion, function ScreenTips, and ScreenTip style work end-to-end", async () => {
  const h = await openMod("SHEET");
  const statusBtn = byId(h, "status-module-a11y-check");
  assert.ok(statusBtn, "status-module-a11y-check button exists");
  assert.equal(statusBtn.hidden, true, "hidden by default when SHEET a11yLiveCheck is off");

  await openOptions(h, "SHEET");
  await selectTab(h, "sheet-options-dialog", "data-sheet-opt-tab", "accessibility");
  byId(h, "sheet-opt-a11y-live").checked = true;
  byId(h, "sheet-opt-a11y-animation").checked = false;
  byId(h, "sheet-opt-a11y-screentip-style").value = "none";
  await confirm(h, "btn-sheet-opt-ok");

  // Default Sheet1 triggers default sheet name finding -> 조사 필요.
  assert.equal(statusBtn.hidden, false);
  assert.equal(statusBtn.textContent, "접근성: 조사 필요");
  assert.equal(h.document.documentElement.dataset.eoReduceMotion, "true");

  // Clicking the status bar button opens the accessibility checker dialog.
  h.userClick(statusBtn);
  await flushAsyncTurns(4);
  assert.equal(byId(h, "a11y-check-dialog").open, true);

  // Ribbon ScreenTip style = none hides title tooltip while keeping aria-label intact.
  const quickSave = h.document.querySelector('#eo-titlebar [data-eo-quick="save"]');
  assert.ok(quickSave);
  assert.equal(quickSave.getAttribute("title"), null);
  assert.ok(quickSave.getAttribute("aria-label"));

  // Function ScreenTip shows active argument while showFunctionScreenTips is on, and hides when off.
  const formulaInput = byId(h, "formula-input");
  const fnTip = byId(h, "sheet-fn-screentip");
  assert.ok(formulaInput && fnTip);
  formulaInput.value = "=SUM(A1, B1";
  formulaInput.selectionStart = formulaInput.value.length;
  const shown = h.host.__CONSORSOFFICE_SHEET_FN_DIALOG__.syncFunctionScreenTip();
  assert.ok(shown && shown.name === "SUM" && shown.argIndex === 1);
  assert.equal(fnTip.hidden, false);
  assert.equal(fnTip.textContent, "SUM(number1, [number2], ...)");
  assert.equal(fnTip.querySelector("strong")?.textContent, "[number2]");

  // Oversized formula fails closed without rendering a ScreenTip.
  assert.equal(h.host.__CONSORSOFFICE_SHEET_FN_DIALOG__.parseActiveFunctionCall("=SUM(" + "1,".repeat(1500), 3000), null);

  // Disabling 함수 화면 설명 표시 hides #sheet-fn-screentip.
  await openOptions(h, "SHEET");
  await selectTab(h, "sheet-options-dialog", "data-sheet-opt-tab", "accessibility");
  byId(h, "sheet-opt-a11y-fn-screentips").checked = false;
  byId(h, "sheet-opt-a11y-live").checked = false;
  await confirm(h, "btn-sheet-opt-ok");
  assert.equal(fnTip.hidden, true);
  assert.equal(statusBtn.hidden, true);
});

test("PD-1147 SLIDE live status bar, sound feedback, and ScreenTip style/shortcuts work end-to-end", async () => {
  const calls = [];
  class MockAudioContext {
    constructor() {
      this.state = "running";
      this.currentTime = 1;
      this.destination = { dest: true };
    }
    createOscillator() {
      const osc = {
        type: "",
        freqs: [],
        frequency: { setValueAtTime: (f, t) => osc.freqs.push([f, t]) },
        connect() {},
        start(t) { calls.push({ type: osc.type, freqs: [...osc.freqs], start: t }); },
        stop() {},
      };
      return osc;
    }
    createGain() {
      return {
        gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
        connect() {},
      };
    }
  }
  const h = await openMod("SLIDE");
  h.host.AudioContext = MockAudioContext;
  const statusBtn = byId(h, "status-module-a11y-check");
  assert.equal(statusBtn.hidden, true);
  assert.equal(h.host.__CONSORSOFFICE_OFFICE_OPTIONS__.playSlideFeedbackSound("complete"), false);

  await openOptions(h, "SLIDE");
  await selectTab(h, "slide-options-dialog", "data-slide-opt-tab", "accessibility");
  byId(h, "slide-opt-a11y-live").checked = true;
  byId(h, "slide-opt-a11y-sound").checked = true;
  byId(h, "slide-opt-a11y-sound").dispatchEvent({ type: "change", bubbles: true });
  byId(h, "slide-opt-a11y-sound-scheme").value = "classic";
  byId(h, "slide-opt-a11y-shortcuts").checked = false;
  await confirm(h, "btn-slide-opt-ok");

  assert.equal(calls.length, 1);
  assert.equal(calls[0].type, "triangle");
  assert.equal(calls[0].freqs[0][0], 880);

  // Blank slide without title triggers slideTitle finding -> 조사 필요.
  assert.equal(statusBtn.hidden, false);
  assert.equal(statusBtn.textContent, "접근성: 조사 필요");

  // Adding a title clears the finding -> 계속 진행 가능.
  const deck = h.host.__CONSORSOFFICE_OFFICE_PRINT__.slideDeckState;
  deck[0].title = "분기 보고";
  const res = h.host.__CONSORSOFFICE_A11Y_CHECK__.syncStatusBar();
  assert.equal(res?.total, 0);
  assert.equal(statusBtn.textContent, "접근성: 계속 진행 가능");

  // Shortcuts off strips shortcut suffix from quick button titles.
  const redoBtn = h.document.querySelector('#eo-titlebar [data-eo-quick="redo"]');
  assert.equal(redoBtn.getAttribute("title"), "다시 실행");
  assert.doesNotMatch(redoBtn.getAttribute("title"), /\(/);

  // ScreenTip style = none removes title tooltip completely while keeping aria-label.
  await openOptions(h, "SLIDE");
  await selectTab(h, "slide-options-dialog", "data-slide-opt-tab", "accessibility");
  byId(h, "slide-opt-a11y-screentip-style").value = "none";
  await confirm(h, "btn-slide-opt-ok");
  assert.equal(redoBtn.getAttribute("title"), null);
  assert.ok(redoBtn.getAttribute("aria-label"));
});

test("PD-1147 SHEET and SLIDE showStartScreen=false skip home screen into respective workspaces on start launch", async () => {
  for (const [key, expectedMod] of [
    ["consorsoffice.sheet-options", "SHEET"],
    ["consorsoffice.slide-options", "SLIDE"],
  ]) {
    const storage = createMemoryStorage({
      [key]: JSON.stringify({ showStartScreen: false }),
    });
    let mountedHome = false;
    let activatedMod = null;
    const appEl = { dataset: {} };
    const fakeDoc = {
      documentElement: { dataset: {} },
      body: {},
      getElementById: (id) => (id === "app" ? appEl : null),
      querySelectorAll: () => [],
      addEventListener() {},
      dispatchEvent() {},
    };
    const env = {
      localStorage: storage,
      document: fakeDoc,
      location: { search: "?module=START" },
      __CONSORSOFFICE_CREATE_HOME_SCREEN__: () => ({
        mount() { mountedHome = true; },
        show() { mountedHome = true; },
      }),
    };
    loadUiModule(path.join(REPO, "crates/consorsoffice-app/ui/office-options.js"), env);
    loadUiModule(path.join(REPO, "crates/consorsoffice-app/ui/window-bridge.js"), env);
    const bridge = env.__CONSORSOFFICE_WINDOW_BRIDGE__.createWindowBridge({
      document: fakeDoc,
      env,
      getActiveModule: () => "START",
      setFeedback() {},
    });
    await bridge.applyLaunch(async (mod) => { activatedMod = mod; });
    assert.equal(mountedHome, false, `${expectedMod} skips home screen when showStartScreen is false`);
    assert.equal(activatedMod, expectedMod, `launches directly into ${expectedMod}`);
  }
});

test("PD-1147 corrupt SHEET and SLIDE accessibility storage fails closed to defaults", () => {
  const storage = createMemoryStorage({
    "consorsoffice.sheet-options": JSON.stringify({
      a11yLiveCheck: "yes",
      a11ySound: 1,
      a11ySoundScheme: "retro",
      a11yAnimation: 0,
      screenTipStyle: "bogus",
      showFunctionScreenTips: "no",
      showStartScreen: null,
    }),
    "consorsoffice.slide-options": JSON.stringify({
      a11yLiveCheck: 1,
      a11ySound: "true",
      a11ySoundScheme: "vintage",
      screenTipStyle: 42,
      a11yScreenTipShortcuts: "false",
      showStartScreen: 0,
    }),
  });
  const env = { localStorage: storage };
  loadUiModule(path.join(REPO, "crates/consorsoffice-app/ui/office-options.js"), env);
  const sheet = env.__CONSORSOFFICE_OFFICE_OPTIONS__.getSheetOptions();
  assert.equal(sheet.a11yLiveCheck, false);
  assert.equal(sheet.a11ySound, false);
  assert.equal(sheet.a11ySoundScheme, "modern");
  assert.equal(sheet.a11yAnimation, true);
  assert.equal(sheet.screenTipStyle, "full");
  assert.equal(sheet.showFunctionScreenTips, true);
  assert.equal(sheet.showStartScreen, true);

  const slide = env.__CONSORSOFFICE_OFFICE_OPTIONS__.getSlideOptions();
  assert.equal(slide.a11yLiveCheck, false);
  assert.equal(slide.a11ySound, false);
  assert.equal(slide.a11ySoundScheme, "modern");
  assert.equal(slide.screenTipStyle, "full");
  assert.equal(slide.a11yScreenTipShortcuts, true);
  assert.equal(slide.showStartScreen, true);
});
