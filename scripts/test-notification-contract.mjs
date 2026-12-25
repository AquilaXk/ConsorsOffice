import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { readText } from "./test-support/read-text.mjs";

// Notification contract: one in-app toast surface, the desktop update notice, the shell's notice
// command and the native open-failure fallback. No OS notification permission API is used.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));
const UI = (name) => read(`crates/consorsoffice-app/ui/${name}`);
const FIRST_LOOK_MS = 3500;
const WATCH_MS = 700;

const IDLE_COMMANDS = {
  list_recent_documents: () => [],
  open_document_window: () => null,
  open_file_in_new_window: () => null,
  take_pending_open: () => null,
  report_window_state: () => null,
  close_current_window: () => null,
  open_recent_document: () => null,
};

const noticeView = (version, enabled = true, extra = {}) => ({
  status: version ? "available" : "idle",
  version: version ?? null,
  enabled,
  supported: true,
  ...extra,
});

async function openWithNotice(handlers = {}) {
  const calls = [];
  const state = { view: noticeView("1.2.0") };
  const commands = {
    ...IDLE_COMMANDS,
    get_update_notice: (args) => {
      calls.push(["get_update_notice", args]);
      return state.view;
    },
    set_update_check: (args) => {
      calls.push(["set_update_check", args]);
      state.view = noticeView(args.enabled ? "1.2.0" : null, args.enabled);
      return state.view;
    },
    open_release_page: (args) => {
      calls.push(["open_release_page", args]);
      if (handlers.open) return handlers.open();
      return null;
    },
    install_update: (args) => {
      calls.push(["install_update", args]);
      return handlers.install ? handlers.install(state) : state.view;
    },
  };
  const harness = await createWorkspaceHarness({ search: "?module=DOC&win=w-notice", shellCommands: commands });
  harness.advanceTimers(FIRST_LOOK_MS);
  await flushAsyncTurns(10);
  return {
    ...harness,
    calls,
    state,
    card: harness.document.querySelector(".update-notice"),
    pill: harness.document.querySelector(".update-pill"),
  };
}

test("status notices become one in-app toast only in the HWP editor, with normal and error durations", async () => {
  const { document, advanceTimers, host } = await createWorkspaceHarness({
    search: "?module=DOC&win=w-toast-contract",
    shellCommands: { ...IDLE_COMMANDS, get_update_notice: () => noticeView(null) },
  });
  const app = document.getElementById("app");
  const fb = document.getElementById("status-command-feedback");
  const toast = document.getElementById("shell-toast");
  assert.equal(document.querySelectorAll(".shell-toast").length, 1, "one shared toast element");
  assert.equal(toast.tagName, "OUTPUT");
  assert.equal(toast.getAttribute("aria-live"), "polite");
  assert.equal(toast.hidden, true);

  fb.textContent = "일반 안내";
  assert.equal(toast.hidden, true, "outside the editor the status line stays the only surface");

  app.dataset.hwpEmbed = "true";
  fb.textContent = "저장 완료";
  assert.equal(toast.hidden, false);
  assert.equal(toast.textContent, "저장 완료");
  advanceTimers(4499);
  assert.equal(toast.hidden, false, "a normal notice stays for 4.5 seconds");
  advanceTimers(1);
  assert.equal(toast.hidden, true);

  fb.textContent = "문서 저장 실패 (DOCX)";
  assert.equal(toast.hidden, false);
  advanceTimers(7999);
  assert.equal(toast.hidden, false, "an error-like notice stays for 8 seconds");
  advanceTimers(1);
  assert.equal(toast.hidden, true);

  fb.textContent = "첫 안내";
  advanceTimers(3000);
  fb.textContent = "둘째 안내";
  assert.equal(toast.textContent, "둘째 안내");
  assert.equal(document.querySelectorAll(".shell-toast").length, 1, "a new notice replaces the text, never stacks");
  advanceTimers(3000);
  assert.equal(toast.hidden, false, "the newer notice restarted the timer");
  advanceTimers(1500);
  assert.equal(toast.hidden, true);

  host.__CONSORSOFFICE_NOTICE__("   ");
  assert.equal(toast.hidden, true, "blank text never shows a toast");
});

test("the shell notice command works in every page and blank text is ignored", async () => {
  for (const search of ["?module=START&win=w-notice-start", "?module=DOC&win=w-notice-doc"]) {
    const { document, host } = await createWorkspaceHarness({
      search,
      shellCommands: { ...IDLE_COMMANDS, get_update_notice: () => noticeView(null) },
    });
    const toast = document.getElementById("shell-toast");
    assert.equal(typeof host.__CONSORSOFFICE_NOTICE__, "function", search);
    assert.equal(toast.hidden, true, search);
    host.__CONSORSOFFICE_NOTICE__("지원하지 않는 형식입니다 (a.exe)");
    assert.equal(toast.hidden, false, search);
    assert.equal(toast.textContent, "지원하지 않는 형식입니다 (a.exe)");
  }
});

test("hwp-session and hwp-host write each notice to one sink, even when a status setter is injected", async () => {
  const env = {};
  loadUiModule(path.join(REPO, "crates/consorsoffice-app/ui/hwp-session.js"), env);
  const makeFeedbackElement = () => {
    let value = "";
    const writes = [];
    return {
      writes,
      get textContent() {
        return value;
      },
      set textContent(next) {
        writes.push(String(next));
        value = String(next);
      },
    };
  };

  const idleHost = {
    getStatus: () => "idle",
    isEmbedActive: () => false,
    onChange: () => {},
    onStatus: () => {},
  };
  const sessionFb = makeFeedbackElement();
  const session = env.__CONSORSOFFICE_CREATE_HWP_SESSION__({
    document: { getElementById: (id) => (id === "status-command-feedback" ? sessionFb : null) },
    hwpHost: idleHost,
    env,
    getActiveModule: () => "HWP",
    setFeedback: (msg) => {
      sessionFb.textContent = msg;
    },
  });
  assert.equal(await session.saveAs("hwp"), null);
  assert.deepEqual(sessionFb.writes, ["이 저장 방식은 HWP 편집기에서만 사용할 수 있습니다"], "one status write per notice");

  const fallbackFb = makeFeedbackElement();
  const fallbackSession = env.__CONSORSOFFICE_CREATE_HWP_SESSION__({
    document: { getElementById: (id) => (id === "status-command-feedback" ? fallbackFb : null) },
    hwpHost: idleHost,
    env,
    getActiveModule: () => "HWP",
  });
  await fallbackSession.saveAs("hwp");
  assert.deepEqual(fallbackFb.writes, ["이 저장 방식은 HWP 편집기에서만 사용할 수 있습니다"], "direct fallback writes once");

  const hostEnv = {};
  loadUiModule(path.join(REPO, "crates/consorsoffice-app/ui/hwp-host.js"), hostEnv);
  const hostFb = makeFeedbackElement();
  const hostApi = hostEnv.__CONSORSOFFICE_CREATE_HWP_HOST__({
    document: { getElementById: (id) => (id === "status-command-feedback" ? hostFb : null) },
    env: hostEnv,
    getActiveModule: () => "DOC",
    setFeedback: (msg) => {
      hostFb.textContent = msg;
    },
  });
  hostApi.useLegacyEditor();
  assert.equal(hostFb.writes.length, 1, "hwp-host writes the notice through the injected setter only");
  assert.equal(hostFb.writes[0], hostEnv.__CONSORSOFFICE_HWP_HOST_CONSTANTS__.MSG_UNAVAILABLE);

  const hostFallbackFb = makeFeedbackElement();
  const hostFallback = hostEnv.__CONSORSOFFICE_CREATE_HWP_HOST__({
    document: { getElementById: (id) => (id === "status-command-feedback" ? hostFallbackFb : null) },
    env: hostEnv,
    getActiveModule: () => "DOC",
  });
  hostFallback.useLegacyEditor();
  assert.deepEqual(hostFallbackFb.writes, [hostEnv.__CONSORSOFFICE_HWP_HOST_CONSTANTS__.MSG_UNAVAILABLE]);
});

test("a stale update action error never sits on the next shell state, while the same state keeps it", async () => {
  const failure = "브라우저를 열지 못했습니다.";
  const { card, sandbox, state, userClick } = await openWithNotice({
    open: () => {
      throw Object.assign(new Error(failure), { status: "error" });
    },
  });
  userClick(card.querySelectorAll(".update-notice__button")[1]);
  await flushAsyncTurns(10);
  const error = card.querySelector(".update-notice__error");
  assert.equal(error.hidden, false);
  assert.equal(error.textContent, failure);

  sandbox.dispatchWindowEvent("focus");
  await flushAsyncTurns(10);
  assert.equal(card.dataset.state, "available");
  assert.equal(error.hidden, false, "a refresh of the same state keeps the sentence");
  assert.equal(error.textContent, failure);

  state.view = { ...noticeView("1.2.0"), status: "downloading", downloadedBytes: 0, totalBytes: null };
  sandbox.dispatchWindowEvent("focus");
  await flushAsyncTurns(10);
  assert.equal(card.dataset.state, "downloading");
  assert.equal(error.hidden, true, "a new shell state clears the old action error");
  assert.equal(error.textContent, "");

  state.view = { status: "error", version: "1.2.0", enabled: true, supported: true, message: "업데이트 파일의 서명을 확인하지 못해 설치하지 않았습니다." };
  sandbox.dispatchWindowEvent("focus");
  await flushAsyncTurns(10);
  assert.equal(card.dataset.state, "error");
  assert.equal(error.hidden, true, "the shell's error body is not duplicated in the action line");
  assert.equal(card.querySelector(".update-notice__body").textContent, "업데이트 파일의 서명을 확인하지 못해 설치하지 않았습니다.");
});

test("the update notice stays a single card for repeated checks and dismisses per version", async () => {
  const { document, card, pill, sandbox, state, userClick } = await openWithNotice();
  for (let i = 0; i < 4; i += 1) {
    sandbox.dispatchWindowEvent("focus");
    await flushAsyncTurns(4);
  }
  assert.equal(document.querySelectorAll(".update-notice").length, 1, "repeated status reads reuse one card");
  assert.equal(card.hidden, false);
  assert.equal(pill.hidden, false);

  userClick(card.querySelectorAll(".update-notice__button")[2]);
  assert.equal(card.hidden, true);
  assert.equal(pill.hidden, true);
  sandbox.dispatchWindowEvent("focus");
  await flushAsyncTurns(10);
  assert.equal(card.hidden, true, "the same version stays dismissed");
  assert.equal(pill.hidden, true);

  state.view = noticeView("1.3.0");
  sandbox.dispatchWindowEvent("focus");
  await flushAsyncTurns(10);
  assert.equal(card.hidden, false, "a newer version shows the single card again");
  assert.equal(card.querySelector(".update-notice__title").textContent, "새 버전 1.3.0 사용 가능");
  assert.equal(document.body.querySelectorAll(".update-notice").length, 1);
});

test("notification wiring uses the in-app toast and update commands without any OS notification permission API", () => {
  const uiDir = path.join(REPO, "crates/consorsoffice-app/ui");
  const pageScripts = fs
    .readdirSync(uiDir)
    .filter((name) => name.endsWith(".js"))
    .map((name) => read(`crates/consorsoffice-app/ui/${name}`));
  for (const source of pageScripts) {
    assert.doesNotMatch(source, /\bnew\s+Notification\s*\(/, "no browser Notification constructor");
    assert.doesNotMatch(source, /Notification\.requestPermission|requestPermission\s*\(\s*\)\s*\.then/, "no notification permission prompt to deny");
    assert.doesNotMatch(source, /navigator\.serviceWorker|PushManager/, "no push notification surface");
  }
  const html = UI("index.html");
  assert.match(html, /<output id="shell-toast" class="shell-toast" aria-live="polite" hidden><\/output>/);
  assert.match(UI("app.js"), /host\.__CONSORSOFFICE_NOTICE__ = \(message\) => shellChrome\.toast\(message\);/);
  assert.match(UI("shell-chrome.js"), /const TOAST_MS = 4500;/);
  assert.match(UI("shell-chrome.js"), /const TOAST_ERROR_MS = 8000;/);
  assert.match(UI("update-notice.js"), /bridge\.getUpdateNotice\(\)/);
  assert.match(UI("update-notice.js"), /bridge\.setUpdateCheck\(!view\.enabled\)/);
  assert.match(UI("update-notice.js"), /bridge\.openReleasePage\(\)/);
  assert.match(UI("update-notice.js"), /bridge\.installUpdate\(\)/);
});

test("desktop notice fallback and update commands are wired and documented together", () => {
  const openFeedback = read("crates/consorsoffice-desktop/src/open_feedback.rs");
  assert.match(openFeedback, /pub const UNSUPPORTED: &str = "지원하지 않는 형식입니다";/);
  assert.match(openFeedback, /const FAILURE_PREFIX: &str = "파일 로드 실패: ";/);
  assert.match(openFeedback, /window\.__CONSORSOFFICE_NOTICE__ && window\.__CONSORSOFFICE_NOTICE__\(\{literal\}\);/);
  assert.match(openFeedback, /if !show_notice\(app, &text\) \{[\s\S]{0,300}\.message\(crate::dialog_safe::message_text\(&text\)\)[\s\S]{0,200}\.title\(DIALOG_TITLE\)/);
  assert.match(openFeedback, /pub fn notice_target\(windows: &\[\(String, bool\)\]\) -> Option<&str>/);

  const appCommands = read("crates/consorsoffice-desktop/src/app_commands.rs");
  const capabilities = JSON.parse(read("crates/consorsoffice-desktop/capabilities/main-window.json"));
  for (const command of ["get_update_notice", "set_update_check", "open_release_page", "install_update"]) {
    assert.ok(appCommands.includes(`"${command}"`), command);
    assert.ok(capabilities.permissions.includes(`allow-${command.replaceAll("_", "-")}`), command);
  }
  assert.equal(capabilities.permissions.some((name) => name.startsWith("updater:")), false);

  const updateCheck = read("crates/consorsoffice-desktop/src/update_check.rs");
  assert.match(updateCheck, /const CHECK_INTERVAL_SECS: u64 = 86_400;/);
  assert.match(updateCheck, /if !self\.active \|\| !record\.enabled \|\| !record\.is_due\(now\) \{\s*return Ok\(\(\)\);/);
  assert.match(updateCheck, /record\.last_check = now;\s*self\.persist\(&record\);/);

  const architecture = read("docs/architecture.md");
  assert.match(architecture, /shell-chrome\.js[\s\S]*토스트/);
  assert.match(architecture, /update-notice\.js/);
  assert.match(architecture, /PD-892/);
  assert.ok(read("docs/policy-decisions.md").includes("## PD-892:"));
  assert.match(read("docs/product-spec.md"), /업데이트 알림\(`PD-103`\)/);
});
