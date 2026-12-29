import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createMemoryStorage, studioItem } from "./test-support/modules.mjs";
import { createRunHarness, p } from "./test-support/doc-run-harness.mjs";

// PD-1136: DOC 옵션 ▸ 접근성 탭 한국어 실캡처 1:1 정렬 및 실시간 상태 표시줄·오프라인 피드백 소리·
// 화면 설명 스타일/바로 가기 키·시작 화면 표시·문서 열기 시 모든 제목 확장 실배선.

const REPO = fileURLToPath(new URL("../", import.meta.url));
const byId = (h, id) => h.document.getElementById(id);
const run = async (h, cmd) => {
  h.userClick(studioItem(h.document, cmd));
  await flushAsyncTurns(8);
};
const tab = async (h, name) => {
  h.userClick(h.document.querySelector(`#doc-options-dialog [data-opt-tab="${name}"]`));
  await flushAsyncTurns(3);
};
const confirm = async (h) => {
  h.userClick(byId(h, "btn-doc-opt-ok"));
  await flushAsyncTurns(6);
};

test("PD-1136 accessibility tab matches Korean real captures 1:1 with no fabricated items or banned imperative text", async () => {
  const h = await createRunHarness([p("본문")]);
  await run(h, "doc-options");
  await tab(h, "accessibility");

  const panel = h.document.querySelector('#doc-options-dialog [data-opt-panel="accessibility"]');
  assert.ok(panel && !panel.hidden, "accessibility panel is active");
  assert.equal(byId(h, "doc-opt-a11y-tips"), null, "fabricated tips checkbox is absent");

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
    "화면 설명에 바로 가기 키 표시",
    "이 응용 프로그램을 시작할 때 시작 화면 표시",
    "문서를 열 때 모든 제목 확장",
  ]);

  const labels = [...panel.querySelectorAll(".dialog-label")].map((el) => el.textContent.trim());
  assert.deepEqual(labels, ["소리 구성표", "화면 설명 스타일"]);

  const soundSchemes = [...byId(h, "doc-opt-a11y-sound-scheme").querySelectorAll("option")].map((o) => [o.value, o.textContent.trim()]);
  assert.deepEqual(soundSchemes, [["modern", "현대형"], ["classic", "클래식"]]);

  const tipStyles = [...byId(h, "doc-opt-a11y-screentip-style").querySelectorAll("option")].map((o) => [o.value, o.textContent.trim()]);
  assert.deepEqual(tipStyles, [
    ["full", "화면 설명에 기능 설명 표시"],
    ["name", "화면 설명에 기능 설명 표시 안 함"],
    ["none", "화면 설명 표시 안 함"],
  ]);

  // Sound scheme combo starts disabled while sound feedback is off, and enables when checked.
  const soundCb = byId(h, "doc-opt-a11y-sound");
  const schemeSel = byId(h, "doc-opt-a11y-sound-scheme");
  assert.equal(soundCb.checked, false);
  assert.equal(schemeSel.disabled, true);
  soundCb.checked = true;
  soundCb.dispatchEvent({ type: "change", bubbles: true });
  assert.equal(schemeSel.disabled, false);
  soundCb.checked = false;
  soundCb.dispatchEvent({ type: "change", bubbles: true });
  assert.equal(schemeSel.disabled, true);
});

test("PD-1136 live accessibility status bar shows 계속 진행 가능 vs 조사 필요 and opens checker on click", async () => {
  const h = await createRunHarness([p("정상 본문")]);
  const statusBtn = byId(h, "status-a11y-check");
  assert.ok(statusBtn, "status-a11y-check button exists");
  assert.equal(statusBtn.hidden, true, "hidden by default when a11yLiveCheck is off");

  await run(h, "doc-options");
  await tab(h, "accessibility");
  byId(h, "doc-opt-a11y-live").checked = true;
  await confirm(h);

  assert.equal(statusBtn.hidden, false);
  assert.equal(statusBtn.textContent, "접근성: 계속 진행 가능");

  // Adding an image without alt text triggers an accessibility finding.
  const img = h.document.createElement("img");
  img.setAttribute("src", "data:image/png;base64,iVBORw0KGgo=");
  h.blocks[0].appendChild(img);
  const res = h.host.__CONSORSOFFICE_A11Y_CHECK__.syncStatusBar();
  assert.ok(res && res.total >= 1);
  assert.equal(statusBtn.textContent, "접근성: 조사 필요");

  // Clicking the status bar button opens the accessibility checker dialog.
  h.userClick(statusBtn);
  await flushAsyncTurns(4);
  assert.equal(byId(h, "a11y-check-dialog").open, true);

  // Turning a11yLiveCheck off hides the status bar button again.
  await run(h, "doc-options");
  await tab(h, "accessibility");
  byId(h, "doc-opt-a11y-live").checked = false;
  await confirm(h);
  assert.equal(statusBtn.hidden, true);
});

test("PD-1136 sound feedback plays offline Web Audio tones for modern/classic schemes and fails closed", async () => {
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
  const h = await createRunHarness([p("본문")]);
  h.host.AudioContext = MockAudioContext;
  const opts = h.host.__CONSORSOFFICE_DOC_OPTIONS__;
  assert.equal(opts.playFeedbackSound("complete"), false, "no sound while disabled");
  assert.equal(calls.length, 0);

  await run(h, "doc-options");
  await tab(h, "accessibility");
  byId(h, "doc-opt-a11y-sound").checked = true;
  byId(h, "doc-opt-a11y-sound").dispatchEvent({ type: "change", bubbles: true });
  byId(h, "doc-opt-a11y-sound-scheme").value = "modern";
  await confirm(h);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].type, "sine");
  assert.equal(calls[0].freqs.length, 2);

  await run(h, "doc-options");
  await tab(h, "accessibility");
  byId(h, "doc-opt-a11y-sound-scheme").value = "classic";
  await confirm(h);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].type, "triangle");
  assert.equal(calls[1].freqs[0][0], 880);
});

test("PD-1136 ScreenTip style syncs between General and Accessibility tabs and controls ribbon button titles", async () => {
  const h = await createRunHarness([p("본문")]);
  const opts = h.host.__CONSORSOFFICE_DOC_OPTIONS__;

  // Open options: changing Accessibility ScreenTip style syncs General tab immediately.
  await run(h, "doc-options");
  await tab(h, "accessibility");
  byId(h, "doc-opt-a11y-screentip-style").value = "none";
  byId(h, "doc-opt-a11y-screentip-style").dispatchEvent({ type: "change", bubbles: true });
  assert.equal(byId(h, "doc-opt-screentip-style").value, "none");
  await confirm(h);
  assert.equal(opts.screenTipStyle(), "none");

  const quickSave = h.document.querySelector('#eo-titlebar [data-eo-quick="save"]');
  assert.ok(quickSave, "quick save button exists");
  assert.equal(quickSave.getAttribute("title"), null, "none hides title tooltip");
  assert.ok(quickSave.getAttribute("aria-label"), "aria-label remains intact");

  // Re-enable full ScreenTips with shortcut keys off -> title shows label without shortcut suffix.
  await run(h, "doc-options");
  await tab(h, "general");
  byId(h, "doc-opt-screentip-style").value = "full";
  byId(h, "doc-opt-screentip-style").dispatchEvent({ type: "change", bubbles: true });
  assert.equal(byId(h, "doc-opt-a11y-screentip-style").value, "full");
  await tab(h, "accessibility");
  byId(h, "doc-opt-a11y-shortcuts").checked = false;
  await confirm(h);

  const redoBtn = h.document.querySelector('#eo-titlebar [data-eo-quick="redo"]');
  assert.equal(redoBtn.getAttribute("title"), "다시 실행");
  assert.doesNotMatch(redoBtn.getAttribute("title"), /\(/);

  // Turning shortcuts back on restores shortcut suffix when one exists.
  await run(h, "doc-options");
  await tab(h, "accessibility");
  byId(h, "doc-opt-a11y-shortcuts").checked = true;
  await confirm(h);
  assert.equal(opts.a11yScreenTipShortcuts(), true);
});

test("PD-1136 showStartScreen false skips home screen into DOC workspace on start launch", async () => {
  const storage = createMemoryStorage({
    "consorsoffice.doc-options": JSON.stringify({ showStartScreen: false }),
  });
  const docRoot = { dataset: {} };
  let mountedHome = false;
  let activatedMod = null;
  const appEl = { dataset: {} };
  const fakeDoc = {
    documentElement: docRoot,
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
  loadUiModule(path.join(REPO, "crates/consorsoffice-app/ui/doc-options.js"), env);
  loadUiModule(path.join(REPO, "crates/consorsoffice-app/ui/window-bridge.js"), env);
  const bridge = env.__CONSORSOFFICE_WINDOW_BRIDGE__.createWindowBridge({
    document: fakeDoc,
    env,
    getActiveModule: () => "START",
    setFeedback() {},
  });
  await bridge.applyLaunch(async (mod) => { activatedMod = mod; });
  assert.equal(mountedHome, false, "home screen is skipped when showStartScreen is false");
  assert.equal(activatedMod, "DOC", "launches directly into DOC workspace");
});

test("PD-1136 expandAllHeadings expands collapsed headings on document open and preserves them when off", async () => {
  const h = await createRunHarness([p("소개")]);
  const h1 = h.document.createElement("h1");
  h1.textContent = "1장";
  h1.dataset.eoCollapsed = "true";
  const h2 = h.document.createElement("h2");
  h2.textContent = "1.1절";
  h.editor.replaceChildren(h1, h2);

  // With expandAllHeadings off (default), opening nav pane respects data-eo-collapsed="true".
  assert.equal(h.host.__CONSORSOFFICE_DOC_OPTIONS__.a11yExpandHeadings(), false);
  await run(h, "view-outline");
  const collapsedItems = [...h.document.querySelectorAll("#outline-list .outline-item")];
  assert.equal(collapsedItems.length, 1, "sub-heading is hidden while parent heading is collapsed");

  // Enabling 문서를 열 때 모든 제목 확장 clears data-eo-collapsed and reveals all headings.
  await run(h, "doc-options");
  await tab(h, "accessibility");
  byId(h, "doc-opt-a11y-expand-headings").checked = true;
  await confirm(h);
  assert.equal(h1.dataset.eoCollapsed, undefined);

  await run(h, "view-outline");
  const expandedItems = [...h.document.querySelectorAll("#outline-list .outline-item")];
  assert.equal(expandedItems.length, 2, "all headings expand when option is enabled");
});

test("PD-1136 corrupt accessibility option storage fails closed to defaults", () => {
  const storage = createMemoryStorage({
    "consorsoffice.doc-options": JSON.stringify({
      a11yLiveCheck: "yes",
      a11ySound: 1,
      a11ySoundScheme: "retro-bogus",
      a11yAnimation: 0,
      a11yScreenTipShortcuts: "no",
      showStartScreen: null,
      a11yExpandHeadings: "true",
    }),
  });
  const env = {
    localStorage: storage,
    document: { documentElement: { dataset: {} }, getElementById: () => null, querySelectorAll: () => [], addEventListener() {}, dispatchEvent() {} },
  };
  loadUiModule(path.join(REPO, "crates/consorsoffice-app/ui/doc-options.js"), env);
  const got = env.__CONSORSOFFICE_DOC_OPTIONS__.getAll();
  assert.equal(got.a11yLiveCheck, false);
  assert.equal(got.a11ySound, false);
  assert.equal(got.a11ySoundScheme, "modern");
  assert.equal(got.a11yAnimation, true);
  assert.equal(got.a11yScreenTipShortcuts, true);
  assert.equal(got.showStartScreen, true);
  assert.equal(got.a11yExpandHeadings, false);
});
