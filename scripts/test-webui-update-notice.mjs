import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { hasColorLiteral, rulesFor } from "./test-support/css-rules.mjs";
import { readText } from "./test-support/read-text.mjs";

// Update notice (PD-103): a card in the bottom left corner when the shell reports a newer release.
// The page reads the state, switches the check, asks the shell to install the signed update (the
// shell refuses while a window has unsaved changes) or to open the release page, and polls the
// progress while a download or install runs.

const REPO = new URL("../", import.meta.url);
const read = (rel) => readText(fileURLToPath(new URL(rel, REPO)));
const FIRST_LOOK_MS = 3500;
const VIEW = (version, enabled = true, extra = {}) => ({ status: version ? "available" : "idle", version: version ?? null, enabled, supported: true, ...extra });
const WATCH_MS = 700;

const IDLE_COMMANDS = {
  list_recent_documents: () => [], open_document_window: () => null, open_file_in_new_window: () => null,
  take_pending_open: () => null, report_window_state: () => null, close_current_window: () => null, open_recent_document: () => null,
};

async function openWithNotice(handlers) {
  const calls = [];
  const state = { view: VIEW("1.2.0") };
  const commands = {
    ...IDLE_COMMANDS,
    get_update_notice: (args) => { calls.push(["get_update_notice", args]); return state.view; },
    set_update_check: (args) => { calls.push(["set_update_check", args]); state.view = VIEW(args.enabled ? "1.2.0" : null, args.enabled); return state.view; },
    open_release_page: (args) => { calls.push(["open_release_page", args]); return handlers?.open ? handlers.open() : null; },
    install_update: (args) => { calls.push(["install_update", args]); return handlers?.install ? handlers.install(state) : state.view; },
  };
  const harness = await createWorkspaceHarness({ search: "?module=DOC&win=w-update", shellCommands: commands });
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

test("a newer release shows the reference app's card with the version and three actions", async () => {
  const { card, document } = await openWithNotice();
  assert.ok(card, "the card exists");
  assert.equal(card.hidden, false);
  assert.equal(card.getAttribute("role"), "region");
  assert.equal(card.querySelector(".update-notice__title").textContent, "새 버전 1.2.0 사용 가능");
  assert.equal(card.querySelector(".update-notice__meta").hidden, true, "no explanation line");
  const buttons = card.querySelectorAll(".update-notice__actions .update-notice__button");
  assert.deepEqual(buttons.map((b) => b.textContent), ["설치하고 다시 시작", "릴리스 페이지", "나중에"]);
  assert.ok(buttons[0].classList.contains("update-notice__button--primary"));
  assert.equal(document.body.contains(card), true);
});

test("without a newer release there is no card, and outside the desktop app nothing is created or asked", async () => {
  const idle = await openWithNotice();
  idle.state.view = VIEW(null);
  idle.advanceTimers(20000);
  await flushAsyncTurns(10);
  assert.equal(idle.card.hidden, true);
  const web = await createWorkspaceHarness({ search: "?module=DOC&win=w-web" });
  web.advanceTimers(20000);
  assert.equal(web.document.querySelector(".update-notice"), null);
});

test("a newer release shows the update button left of Copilot and starts the same install flow", async () => {
  const { pill, card, calls, userClick, state, document } = await openWithNotice({
    install: (st) => { st.view = INSTALLING({ status: "downloading", downloadedBytes: 0, totalBytes: null }); return st.view; },
  });
  assert.ok(pill, "the title bar button exists");
  assert.equal(pill.tagName, "BUTTON");
  assert.equal(pill.type, "button");
  assert.equal(pill.hidden, false);
  const titlebarActions = document.querySelector(".topbar-actions");
  assert.equal(pill.parentElement, titlebarActions);
  assert.equal(titlebarActions.children[0], pill, "it is the first control in the right-hand title bar group");
  assert.deepEqual(
    [...titlebarActions.children].map((node) => node.id || node.className),
    ["update-pill", "btn-copilot-toggle", "btn-command-palette", "btn-theme-toggle"],
    "right-hand title bar order",
  );
  assert.equal(pill.dataset.label, "idle");
  assert.deepEqual(
    [...pill.querySelectorAll(".update-pill__label")].map((node) => [node.className, node.textContent]),
    [["update-pill__label update-pill__label--idle", "업데이트 설치"], ["update-pill__label update-pill__label--action", "설치하고 다시 시작"]],
    "the resting label is '업데이트 설치' and the hover label is '설치하고 다시 시작'",
  );
  assert.equal(pill.title, "새 버전 1.2.0 사용 가능");
  userClick(pill);
  await flushAsyncTurns(10);
  assert.deepEqual(calls.filter((c) => c[0] === "install_update"), [["install_update", {}]]);
  assert.equal(state.view.status, "downloading");
  assert.equal(card.dataset.state, "downloading", "the card keeps showing the progress");
  assert.equal(pill.hidden, true, "the button gives way once the install starts");
});

test("the update button swaps its label on hover and keyboard focus and returns when left", async () => {
  const { pill } = await openWithNotice();
  assert.equal(pill.dataset.label, "idle", "resting state shows '업데이트 설치'");
  pill.dispatchEvent({ type: "mouseenter" });
  assert.equal(pill.dataset.label, "action", "hover shows '설치하고 다시 시작'");
  pill.dispatchEvent({ type: "mouseleave" });
  assert.equal(pill.dataset.label, "idle", "leaving the button returns to '업데이트 설치'");
  pill.focus();
  assert.equal(pill.dataset.label, "action", "keyboard focus shows '설치하고 다시 시작'");
  pill.blur();
  assert.equal(pill.dataset.label, "idle", "blur returns to '업데이트 설치'");
});

test("only an available state with a version shows the card and title bar button; idle never does", async () => {
  const { card, pill, state, sandbox } = await openWithNotice();
  state.view = { ...VIEW("0.3.0"), status: "idle", version: "0.3.0" };
  sandbox.dispatchWindowEvent("focus");
  await flushAsyncTurns(10);
  assert.equal(card.hidden, true, "idle hides the card even when a version text is reported");
  assert.equal(pill.hidden, true, "idle hides the title bar button");
  state.view = VIEW("0.3.1");
  sandbox.dispatchWindowEvent("focus");
  await flushAsyncTurns(10);
  assert.equal(card.hidden, false, "a newer available release shows the card");
  assert.equal(pill.hidden, false, "a newer available release shows the title bar button");
  assert.equal(card.querySelector(".update-notice__title").textContent, "새 버전 0.3.1 사용 가능");
});

test("the title bar button shares the card's visibility condition: latest, later and non-desktop hide it", async () => {
  const first = await openWithNotice();
  assert.equal(first.pill.hidden, false);
  first.userClick(first.card.querySelectorAll(".update-notice__button")[2]);
  assert.equal(first.pill.hidden, true, "'나중에' hides both surfaces for this version");
  first.state.view = VIEW("1.3.0");
  first.sandbox.dispatchWindowEvent("focus");
  await flushAsyncTurns(10);
  assert.equal(first.pill.hidden, false, "a newer version shows the button again");
  first.state.view = VIEW(null);
  first.sandbox.dispatchWindowEvent("focus");
  await flushAsyncTurns(10);
  assert.equal(first.pill.hidden, true, "the latest release hides it");
  const web = await createWorkspaceHarness({ search: "?module=DOC&win=w-web-pill" });
  web.advanceTimers(20000);
  assert.equal(web.document.querySelector(".update-pill"), null, "the preview creates no button");
});

test("the title bar button goes through the card's unsaved-changes refusal and stays available", async () => {
  const refusal = "저장하지 않은 변경 사항이 있는 창이 있어 지금은 설치할 수 없습니다. 저장한 뒤 다시 시도하세요.";
  const { pill, card, userClick } = await openWithNotice({ install: () => { throw Object.assign(new Error(refusal), { status: "error" }); } });
  userClick(pill);
  await flushAsyncTurns(10);
  assert.equal(card.querySelector(".update-notice__error").textContent, refusal);
  assert.equal(card.dataset.state, "available");
  assert.equal(pill.hidden, false, "the button can be tried again");
  assert.equal(pill.disabled, false);
});

test("opening the release page asks the shell without passing any address", async () => {
  const { card, calls, userClick } = await openWithNotice();
  userClick(card.querySelectorAll(".update-notice__button")[1]);
  await flushAsyncTurns(10);
  assert.deepEqual(calls.filter((c) => c[0] === "open_release_page"), [["open_release_page", {}]]);
});

test("a failing open shows the shell's message on the card and keeps it", async () => {
  const { card, userClick } = await openWithNotice({ open: () => { throw Object.assign(new Error("브라우저를 열지 못했습니다."), { status: "error" }); } });
  userClick(card.querySelectorAll(".update-notice__button")[1]);
  await flushAsyncTurns(10);
  const error = card.querySelector(".update-notice__error");
  assert.equal(error.hidden, false);
  assert.match(error.textContent, /브라우저를 열지 못했습니다/);
  assert.equal(card.hidden, false);
});

test("'나중에' and Escape on the card hide it for that version; a newer version shows it again", async () => {
  const first = await openWithNotice();
  first.userClick(first.card.querySelectorAll(".update-notice__button")[2]);
  assert.equal(first.card.hidden, true);
  first.sandbox.dispatchWindowEvent("focus");
  await flushAsyncTurns(10);
  assert.equal(first.card.hidden, true, "the same version stays dismissed");
  first.state.view = VIEW("1.3.0");
  first.sandbox.dispatchWindowEvent("focus");
  await flushAsyncTurns(10);
  assert.equal(first.card.querySelector(".update-notice__title").textContent, "새 버전 1.3.0 사용 가능");
  assert.equal(first.card.hidden, false, "a newer version is shown again");
  const second = await openWithNotice();
  second.card.dispatchEvent({ type: "keydown", key: "Escape", preventDefault() {}, stopPropagation() {} });
  assert.equal(second.card.hidden, true, "Escape on the card is 'later'");
});

test("the help menu switch turns the check off in the shell and reflects the answer", async () => {
  const { document, calls, userClick, card } = await openWithNotice();
  const toggle = document.querySelector("[data-update-check-toggle]");
  assert.equal(toggle.hidden, false, "shown once the shell reports it supports the check");
  assert.equal(toggle.getAttribute("aria-checked"), "true");
  userClick(toggle);
  await flushAsyncTurns(10);
  assert.deepEqual(calls.filter((c) => c[0] === "set_update_check"), [["set_update_check", { enabled: false }]]);
  assert.equal(toggle.getAttribute("aria-checked"), "false");
  assert.equal(card.hidden, true, "no notice while the check is off");
});

test("the card is built from tokens only, the reference app's module names its source, and the shell grants the five update commands", () => {
  const css = read("crates/consorsoffice-app/ui/home.css");
  const rules = rulesFor(css, [".update-notice"]);
  assert.ok(rules.length >= 8, "the card rules were found");
  for (const { selector, body } of rules) assert.equal(hasColorLiteral(body), false, `${selector} has a literal colour`);
  const pillRules = rulesFor(css, [".update-pill"]);
  assert.ok(pillRules.length >= 4, "the title bar button rules were found");
  for (const { selector, body } of pillRules) assert.equal(hasColorLiteral(body), false, `${selector} has a literal colour`);
  const pillBase = pillRules.find(({ selector }) => selector === ".update-pill");
  assert.match(pillBase.body, /background:\s*var\(--accent-strong\)/);
  assert.match(pillBase.body, /color:\s*var\(--ui-text-on-accent\)/);
  const pillDark = pillRules.find(({ selector }) => selector === ':root[data-theme-effective="dark"] .update-pill');
  assert.match(pillDark.body, /color:\s*var\(--ui-bg\)/);
  const labelBase = pillRules.find(({ selector }) => selector === ".update-pill__label");
  assert.match(labelBase.body, /grid-area:\s*1\s*\/\s*1/, "both labels share one cell so the button width never jumps");
  assert.match(pillRules.find(({ selector }) => selector === ".update-pill__label--action").body, /visibility:\s*hidden/);
  assert.match(pillRules.find(({ selector }) => selector === '.update-pill[data-label="action"] .update-pill__label--idle').body, /visibility:\s*hidden/);
  assert.match(pillRules.find(({ selector }) => selector === '.update-pill[data-label="action"] .update-pill__label--action').body, /visibility:\s*visible/);
  const js = read("crates/consorsoffice-app/ui/update-notice.js");
  assert.match(js, /Adapted from the reference app/);
  assert.ok(js.includes("Edward Kim"));
  assert.ok(read("THIRD_PARTY_NOTICES.md").includes("ui/update-notice.js"));
  const permissions = JSON.parse(read("crates/consorsoffice-desktop/capabilities/main-window.json")).permissions;
  for (const name of ["allow-get-update-notice", "allow-check-for-updates", "allow-set-update-check", "allow-open-release-page", "allow-install-update"]) assert.ok(permissions.includes(name), name);
  assert.equal(permissions.some((name) => name.startsWith("updater:")), false, "the updater plugin's own commands are not granted to a page");
  const html = read("crates/consorsoffice-app/ui/index.html");
  assert.match(html, /data-update-check-toggle="true"[^>]*\bhidden\b/, "the switch is hidden until the shell supports it");
  assert.match(html, /data-update-check-now="true"[^>]*\bhidden\b/, "the manual check trigger is hidden until the shell supports it");
});

const INSTALLING = (extra) => VIEW("1.2.0", true, extra);

test("'설치하고 다시 시작' asks the shell to install without passing anything and shows its answer", async () => {
  const { card, calls, userClick, state } = await openWithNotice({
    install: (st) => { st.view = INSTALLING({ status: "downloading", downloadedBytes: 0, totalBytes: null }); return st.view; },
  });
  userClick(card.querySelector(".update-notice__button--primary"));
  await flushAsyncTurns(10);
  assert.deepEqual(calls.filter((c) => c[0] === "install_update"), [["install_update", {}]]);
  assert.equal(state.view.status, "downloading");
  assert.equal(card.querySelector(".update-notice__title").textContent, "버전 1.2.0 준비 중");
  assert.equal(card.querySelectorAll(".update-notice__button").length, 0, "no action while the download runs");
});

test("the shell's refusal for unsaved changes is shown on the card and the card stays", async () => {
  const refusal = "저장하지 않은 변경 사항이 있는 창이 있어 지금은 설치할 수 없습니다. 저장한 뒤 다시 시도하세요.";
  const { card, userClick } = await openWithNotice({ install: () => { throw Object.assign(new Error(refusal), { status: "error" }); } });
  userClick(card.querySelector(".update-notice__button--primary"));
  await flushAsyncTurns(10);
  const error = card.querySelector(".update-notice__error");
  assert.equal(error.hidden, false);
  assert.equal(error.textContent, refusal);
  assert.equal(card.hidden, false);
  assert.equal(card.dataset.state, "available");
  assert.equal(card.querySelector(".update-notice__button--primary").textContent, "설치하고 다시 시작", "it can be tried again");
});

test("the progress is polled while a download runs and ends on the install state", async () => {
  const { card, calls, state, advanceTimers } = await openWithNotice();
  const progressCalls = () => calls.filter((c) => c[0] === "get_update_notice").length;
  state.view = INSTALLING({ status: "downloading", downloadedBytes: 5 * 1024 * 1024, totalBytes: 20 * 1024 * 1024 });
  advanceTimers(20000);
  await flushAsyncTurns(10);
  assert.equal(card.dataset.state, "downloading");
  assert.equal(card.querySelector(".update-notice__meta").textContent, "5.0 MB / 20.0 MB (25%)");
  const before = progressCalls();
  state.view = INSTALLING({ status: "downloading", downloadedBytes: 12 * 1024 * 1024, totalBytes: 20 * 1024 * 1024 });
  advanceTimers(WATCH_MS);
  await flushAsyncTurns(10);
  assert.ok(progressCalls() > before, "asks again while downloading");
  assert.equal(card.querySelector(".update-notice__meta").textContent, "12.0 MB / 20.0 MB (60%)");
  state.view = INSTALLING({ status: "downloading", downloadedBytes: 2048, totalBytes: null });
  advanceTimers(WATCH_MS);
  await flushAsyncTurns(10);
  assert.equal(card.querySelector(".update-notice__meta").textContent, "2 KB 다운로드됨");
  state.view = INSTALLING({ status: "installing" });
  advanceTimers(WATCH_MS);
  await flushAsyncTurns(10);
  assert.equal(card.querySelector(".update-notice__title").textContent, "버전 1.2.0 설치 중");
  const during = progressCalls();
  state.view = VIEW("1.2.0");
  advanceTimers(WATCH_MS);
  await flushAsyncTurns(10);
  const afterEnd = progressCalls();
  assert.equal(card.dataset.state, "available");
  advanceTimers(WATCH_MS * 5);
  await flushAsyncTurns(10);
  assert.equal(progressCalls(), afterEnd, "no polling once nothing is running");
  assert.ok(afterEnd > during);
});

test("a running install cannot be dismissed; a failed one shows the reason with retry, release page and close", async () => {
  const { card, calls, state, userClick, advanceTimers } = await openWithNotice();
  state.view = INSTALLING({ status: "downloading", downloadedBytes: 1, totalBytes: 10 });
  advanceTimers(20000);
  await flushAsyncTurns(10);
  card.dispatchEvent({ type: "keydown", key: "Escape", preventDefault() {}, stopPropagation() {} });
  assert.equal(card.hidden, false, "Escape does not hide a running install");

  state.view = INSTALLING({ status: "error", message: "업데이트 파일의 서명을 확인하지 못해 설치하지 않았습니다." });
  advanceTimers(WATCH_MS);
  await flushAsyncTurns(10);
  assert.equal(card.querySelector(".update-notice__title").textContent, "버전 1.2.0 업데이트 실패");
  assert.equal(card.querySelector(".update-notice__body").textContent, "업데이트 파일의 서명을 확인하지 못해 설치하지 않았습니다.");
  const buttons = card.querySelectorAll(".update-notice__button");
  assert.deepEqual(buttons.map((b) => b.textContent), ["다시 시도", "릴리스 페이지", "닫기"]);
  state.view = INSTALLING({ status: "downloading", downloadedBytes: 0, totalBytes: null });
  userClick(buttons[0]);
  await flushAsyncTurns(10);
  assert.equal(calls.filter((c) => c[0] === "install_update").length, 1, "retry asks the shell again");
  assert.equal(card.dataset.state, "downloading");
});

test("an install held back by unsaved changes tells the user to restart and can be closed", async () => {
  const { card, state, userClick, advanceTimers } = await openWithNotice();
  state.view = INSTALLING({ status: "installed" });
  advanceTimers(20000);
  await flushAsyncTurns(10);
  assert.equal(card.querySelector(".update-notice__title").textContent, "버전 1.2.0 설치 완료");
  assert.match(card.querySelector(".update-notice__body").textContent, /저장한 뒤 앱을 다시 시작하세요/);
  userClick(card.querySelector(".update-notice__button"));
  assert.equal(card.hidden, true);
});

test("a state the page does not know, or one without a version, shows no card", async () => {
  const { card, state, advanceTimers } = await openWithNotice();
  for (const view of [{ ...VIEW("1.2.0"), status: "unknown" }, { ...VIEW("1.2.0"), status: "available", version: null }, { ...VIEW("1.2.0"), status: "downloading", version: null }, { status: "error" }]) {
    state.view = view;
    advanceTimers(20000);
    await flushAsyncTurns(10);
    assert.equal(card.hidden, true, JSON.stringify(view));
  }
});

test("manual update check triggers from Help menu and About dialog (preserving lazy hydration), polls checking -> up-to-date/check-error, and clears prior dismissal", async () => {
  const calls = [];
  const state = { view: VIEW(null, true) };
  let nextCheckResponse = () => ({ status: "checking", version: "0.3.0", enabled: true, supported: true });
  const commands = {
    ...IDLE_COMMANDS,
    get_update_notice: (args) => { calls.push(["get_update_notice", args]); return state.view; },
    set_update_check: (args) => { calls.push(["set_update_check", args]); state.view = VIEW(null, args.enabled); return state.view; },
    check_for_updates: (args) => { calls.push(["check_for_updates", args]); state.view = nextCheckResponse(); return state.view; },
    open_release_page: (args) => { calls.push(["open_release_page", args]); return null; },
    install_update: (args) => { calls.push(["install_update", args]); return state.view; },
  };
  const { document, host, userClick, advanceTimers } = await createWorkspaceHarness({ search: "?module=DOC&win=w-manual-upd", shellCommands: commands });
  const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
  assert.equal(lazy.isPending("about-dialog", document), true, "about-dialog stays unhydrated at boot");

  advanceTimers(FIRST_LOOK_MS);
  await flushAsyncTurns(10);
  assert.equal(lazy.isPending("about-dialog", document), true, "about-dialog stays unhydrated after initial refresh");

  const card = document.querySelector(".update-notice");
  const pill = document.querySelector(".update-pill");
  const menuItem = document.querySelector('.menu-dropdown[aria-label="도움말"] [data-update-check-now]');
  assert.ok(menuItem, "Help menu has manual check item");
  assert.equal(menuItem.hidden, false, "Help menu check item is visible when supported");
  assert.equal(menuItem.querySelector(".md-label").textContent, "업데이트 확인");

  // Open About dialog -> hydrates lazily and shows #btn-about-update-check left of #btn-about-close.
  const aboutDlg = document.getElementById("about-dialog");
  aboutDlg.showModal();
  assert.equal(lazy.isHydrated("about-dialog", document), true);
  const aboutBtn = document.getElementById("btn-about-update-check");
  assert.ok(aboutBtn, "About dialog has update check button");
  assert.equal(aboutBtn.hidden, false, "About dialog update check button is visible when supported");
  assert.equal(aboutBtn.textContent, "업데이트 확인");
  assert.deepEqual(
    [...aboutBtn.parentElement.children].map((node) => node.id),
    ["btn-about-update-check", "btn-about-close"],
    "update check button sits left of close button",
  );

  // Clicking #btn-about-update-check closes About dialog, invokes check_for_updates, shows checking card, and disables triggers.
  userClick(aboutBtn);
  await flushAsyncTurns(10);
  assert.equal(aboutDlg.open, false, "clicking update check closes About dialog so the card is not obscured");
  assert.deepEqual(calls.filter((c) => c[0] === "check_for_updates"), [["check_for_updates", {}]]);
  assert.equal(card.hidden, false);
  assert.equal(card.dataset.state, "checking");
  assert.equal(card.querySelector(".update-notice__title").textContent, "업데이트 확인 중");
  assert.equal(card.querySelector(".update-notice__body").textContent, "새 버전을 확인하고 있습니다.");
  assert.equal(card.querySelectorAll(".update-notice__button").length, 0);
  assert.equal(pill.hidden, true, "pill stays hidden while checking");
  assert.equal(menuItem.getAttribute("aria-disabled"), "true");
  assert.equal(aboutBtn.disabled, true);
  card.dispatchEvent({ type: "keydown", key: "Escape", preventDefault() {}, stopPropagation() {} });
  assert.equal(card.hidden, false, "checking state cannot be dismissed with Escape");

  // Poll transitions checking -> up-to-date -> close via Escape / 닫기.
  state.view = { status: "up-to-date", version: "0.3.0", enabled: true, supported: true };
  advanceTimers(WATCH_MS);
  await flushAsyncTurns(10);
  assert.equal(card.dataset.state, "up-to-date");
  assert.equal(card.querySelector(".update-notice__title").textContent, "최신 버전입니다");
  assert.equal(card.querySelector(".update-notice__body").textContent, "현재 버전 0.3.0");
  assert.deepEqual([...card.querySelectorAll(".update-notice__button")].map((b) => b.textContent), ["닫기"]);
  assert.equal(pill.hidden, true);
  assert.equal(aboutBtn.disabled, false);
  assert.equal(menuItem.getAttribute("aria-disabled"), null);

  // Dismiss up-to-date card via 닫기 button.
  userClick(card.querySelector(".update-notice__button"));
  assert.equal(card.hidden, true);

  // Re-checking via Help menu clears previous dismissal and handles check-error with 다시 시도.
  nextCheckResponse = () => ({ status: "check-error", version: "0.3.0", enabled: true, supported: true, message: "네트워크 분리 정책에 따라 외부 업데이트 확인이 차단되었습니다." });
  userClick(menuItem);
  await flushAsyncTurns(10);
  assert.equal(card.hidden, false, "manual check clears previous dismissal");
  assert.equal(card.dataset.state, "check-error");
  assert.equal(card.querySelector(".update-notice__title").textContent, "업데이트 확인 실패");
  assert.equal(card.querySelector(".update-notice__body").textContent, "네트워크 분리 정책에 따라 외부 업데이트 확인이 차단되었습니다.");
  const errBtns = [...card.querySelectorAll(".update-notice__button")];
  assert.deepEqual(errBtns.map((b) => b.textContent), ["다시 시도", "닫기"]);

  // Retry button invokes check_for_updates again and shows available release.
  nextCheckResponse = () => VIEW("0.4.0", true);
  userClick(errBtns[0]);
  await flushAsyncTurns(10);
  assert.equal(calls.filter((c) => c[0] === "check_for_updates").length, 3);
  assert.equal(card.dataset.state, "available");
  assert.equal(card.querySelector(".update-notice__title").textContent, "새 버전 0.4.0 사용 가능");
  assert.equal(pill.hidden, false);

  // Dismiss available card, then manually re-check via native menu -> card re-appears for same version.
  userClick(card.querySelectorAll(".update-notice__button")[2]);
  assert.equal(card.hidden, true);
  assert.equal(pill.hidden, true);
  assert.equal(host.__CONSORSOFFICE_NATIVE_MENU__("app:check-updates"), true);
  await flushAsyncTurns(10);
  assert.equal(calls.filter((c) => c[0] === "check_for_updates").length, 4);
  assert.equal(card.hidden, false, "manual re-check re-shows previously dismissed available version");
  assert.equal(pill.hidden, false);

  // Verify capability permission allow-check-for-updates is declared.
  const permissions = JSON.parse(read("crates/consorsoffice-desktop/capabilities/main-window.json")).permissions;
  assert.ok(permissions.includes("allow-check-for-updates"), "capability includes allow-check-for-updates");
});

test("manual check rejection from up-to-date/check-error replaces body cleanly without stacking errors, and available+message keeps install and pill active", async () => {
  const calls = [];
  const state = { view: { status: "up-to-date", version: "0.3.0", enabled: true, supported: true } };
  let checkBehavior = () => { throw new Error("첫 번째 확인 실패"); };
  const commands = {
    ...IDLE_COMMANDS,
    get_update_notice: (args) => { calls.push(["get_update_notice", args]); return state.view; },
    set_update_check: (args) => { calls.push(["set_update_check", args]); return state.view; },
    check_for_updates: (args) => { calls.push(["check_for_updates", args]); return checkBehavior(); },
    open_release_page: (args) => { calls.push(["open_release_page", args]); return null; },
    install_update: (args) => { calls.push(["install_update", args]); return state.view; },
  };
  const { document, userClick, advanceTimers } = await createWorkspaceHarness({ search: "?module=DOC&win=w-manual-err", shellCommands: commands });
  advanceTimers(FIRST_LOOK_MS);
  await flushAsyncTurns(10);

  const card = document.querySelector(".update-notice");
  const pill = document.querySelector(".update-pill");
  const menuItem = document.querySelector('.menu-dropdown[aria-label="도움말"] [data-update-check-now]');
  assert.equal(card.dataset.state, "up-to-date");

  // 1. Rejection from up-to-date transitions cleanly to check-error with hidden .update-notice__error.
  userClick(menuItem);
  await flushAsyncTurns(10);
  assert.equal(card.dataset.state, "check-error");
  assert.equal(card.querySelector(".update-notice__title").textContent, "업데이트 확인 실패");
  assert.equal(card.querySelector(".update-notice__body").textContent, "첫 번째 확인 실패");
  assert.equal(card.querySelector(".update-notice__error").hidden, true, "no duplicate red error line on check-error");

  // 2. Repeated rejection from check-error replaces body cleanly without stacking .update-notice__error.
  checkBehavior = () => { throw new Error("두 번째 확인 실패"); };
  userClick(card.querySelector(".update-notice__button--primary"));
  await flushAsyncTurns(10);
  assert.equal(card.dataset.state, "check-error");
  assert.equal(card.querySelector(".update-notice__body").textContent, "두 번째 확인 실패");
  assert.equal(card.querySelector(".update-notice__error").hidden, true, "repeated rejection still keeps error line hidden");

  // 3. Available view carrying a manual check error message keeps install/release buttons and pill active while showing the message.
  checkBehavior = () => {
    state.view = VIEW("0.4.0", true, { message: "네트워크 오류" });
    return state.view;
  };
  userClick(card.querySelector(".update-notice__button--primary"));
  await flushAsyncTurns(10);
  assert.equal(card.dataset.state, "available");
  assert.equal(card.querySelector(".update-notice__title").textContent, "새 버전 0.4.0 사용 가능");
  assert.equal(card.querySelector(".update-notice__error").hidden, false);
  assert.equal(card.querySelector(".update-notice__error").textContent, "네트워크 오류");
  assert.equal(pill.hidden, false, "pill stays visible when an update is already available");
  const availBtns = [...card.querySelectorAll(".update-notice__button")];
  assert.deepEqual(availBtns.map((b) => b.textContent), ["설치하고 다시 시작", "릴리스 페이지", "나중에"]);
  userClick(availBtns[0]);
  await flushAsyncTurns(10);
  assert.equal(calls.filter((c) => c[0] === "install_update").length, 1, "install still works from available+message card");
});
