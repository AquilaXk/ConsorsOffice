// Update install and restart contract (PD-103, PD-670): the card asks the shell to install the
// signed release, the shell blocks the start and the install while a window has unsaved changes,
// the post-install restart is held with the same notice, and every supported installer shape is
// covered. The tests pin the Rust messages against the page wording and the documented limits.
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = new URL("../", import.meta.url);
const read = (rel) => readText(fileURLToPath(new URL(rel, REPO)));
const FIRST_LOOK_MS = 3500;
const INSTALL_SOURCE = read("crates/consorsoffice-desktop/src/update_install.rs");

function rustString(name) {
  const at = INSTALL_SOURCE.indexOf(`const ${name}: &str =`);
  const match = at < 0 ? null : /^\s*"([^"]*)";/.exec(INSTALL_SOURCE.slice(at + name.length + 14));
  assert.ok(match, `${name} must be a string constant in update_install.rs`);
  return match[1];
}

const MESSAGES = {
  NOTHING_TO_INSTALL: "설치할 새 버전이 없습니다.",
  ALREADY_RUNNING: "업데이트를 이미 진행하고 있습니다.",
  ALREADY_INSTALLED: "새 버전이 이미 설치되었습니다. 저장한 뒤 앱을 다시 시작하세요.",
  UNSAVED_BEFORE: "저장하지 않은 변경 사항이 있는 창이 있어 지금은 설치할 수 없습니다. 저장한 뒤 다시 시도하세요.",
  UNSAVED_AFTER_DOWNLOAD: "업데이트를 내려받는 동안 저장하지 않은 변경 사항이 생겨 설치하지 않았습니다. 저장한 뒤 다시 시도하세요.",
  DEBUG_BUILD: "업데이트 설치는 릴리스 빌드에서만 사용할 수 있습니다.",
  UNSUPPORTED: "이 설치 형태는 자동 설치를 지원하지 않습니다. 릴리스 페이지에서 받아 설치하세요.",
  SIGNATURE_FAILED: "업데이트 파일의 서명을 확인하지 못해 설치하지 않았습니다.",
};
const INSTALLED_CARD_BODY = "저장하지 않은 변경 사항이 있어 다시 시작하지 않았습니다. 저장한 뒤 앱을 다시 시작하세요.";

const VIEW = (extra = {}) => ({ status: "available", version: "1.2.0", enabled: true, supported: true, ...extra });
const IDLE_COMMANDS = {
  list_recent_documents: () => [], open_document_window: () => null, open_file_in_new_window: () => null,
  take_pending_open: () => null, report_window_state: () => null, close_current_window: () => null, open_recent_document: () => null,
};

async function openWithNotice(handlers) {
  const calls = [];
  const state = { view: VIEW() };
  const commands = {
    ...IDLE_COMMANDS,
    get_update_notice: (args) => { calls.push(["get_update_notice", args]); return state.view; },
    set_update_check: (args) => { calls.push(["set_update_check", args]); state.view = VIEW({ enabled: args.enabled }); return state.view; },
    open_release_page: (args) => { calls.push(["open_release_page", args]); return handlers?.open ? handlers.open() : null; },
    install_update: (args) => { calls.push(["install_update", args]); return handlers?.install ? handlers.install(state) : state.view; },
  };
  const harness = await createWorkspaceHarness({ search: "?module=DOC&win=w-update-install", shellCommands: commands });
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

test("the shell's install, refusal and restart messages match the page wording and the PD record", () => {
  for (const [name, text] of Object.entries(MESSAGES)) {
    assert.equal(rustString(name), text, `${name} wording`);
  }
  const notice = read("crates/consorsoffice-app/ui/update-notice.js");
  assert.ok(notice.includes(`body.textContent = "${INSTALLED_CARD_BODY}";`), "the held-restart card uses the exact message");
  assert.ok(notice.includes('"설치하고 다시 시작"'), "the primary action names install and restart");
  assert.ok(notice.includes('title.textContent = "버전 " + view.version + " 설치 완료";'), "the installed state title");

  const policy = read("docs/policy-decisions.md");
  const start = policy.indexOf("## PD-670: v0.3.0 업데이트 설치·재시작 계약 고정");
  assert.ok(start >= 0, "the PD-670 record exists");
  const rest = policy.slice(start + 1);
  const next = rest.search(/\n## PD-/);
  const section = next < 0 ? policy.slice(start) : policy.slice(start, start + 1 + next);
  for (const token of ["UNSAVED_BEFORE", "UNSAVED_AFTER_DOWNLOAD", "Windows NSIS", "macOS", "AppImage", "deb", "rpm", "미확인", "PD-670 번호"]) {
    assert.ok(section.includes(token), `PD-670 mentions ${token}`);
  }
});

test("unsaved windows block the install before downloading and the card shows the refusal with retry", async () => {
  const { card, pill, calls, userClick } = await openWithNotice({
    install: () => { throw Object.assign(new Error(MESSAGES.UNSAVED_BEFORE), { status: "error" }); },
  });
  userClick(card.querySelector(".update-notice__button--primary"));
  await flushAsyncTurns(10);
  assert.deepEqual(calls.filter((call) => call[0] === "install_update"), [["install_update", {}]]);
  const error = card.querySelector(".update-notice__error");
  assert.equal(error.hidden, false);
  assert.equal(error.textContent, MESSAGES.UNSAVED_BEFORE);
  assert.equal(card.hidden, false);
  assert.equal(card.dataset.state, "available");
  assert.equal(pill.hidden, false);
  assert.equal(pill.disabled, false);
  const primary = card.querySelector(".update-notice__button--primary");
  assert.equal(primary.textContent, "설치하고 다시 시작");
  assert.equal(primary.disabled, false, "the user can save and try again");
});

test("a window made dirty during the download stops the install and is shown as an error with retry", async () => {
  const { card, pill, state, calls, userClick, advanceTimers } = await openWithNotice({
    install: (st) => { st.view = VIEW({ status: "downloading", downloadedBytes: 0, totalBytes: null }); return st.view; },
  });
  userClick(card.querySelector(".update-notice__button--primary"));
  await flushAsyncTurns(10);
  state.view = VIEW({ status: "error", message: MESSAGES.UNSAVED_AFTER_DOWNLOAD });
  advanceTimers(20000);
  await flushAsyncTurns(10);
  assert.equal(card.querySelector(".update-notice__title").textContent, "버전 1.2.0 업데이트 실패");
  assert.equal(card.querySelector(".update-notice__body").textContent, MESSAGES.UNSAVED_AFTER_DOWNLOAD);
  assert.equal(card.querySelector(".update-notice__error").hidden, true, "the error state carries its reason in the body");
  assert.equal(pill.hidden, true, "the title bar button does not show an error action");
  const buttons = [...card.querySelectorAll(".update-notice__button")];
  assert.deepEqual(buttons.map((node) => node.textContent), ["다시 시도", "릴리스 페이지", "닫기"]);
  state.view = VIEW({ status: "downloading", downloadedBytes: 0, totalBytes: null });
  userClick(buttons[0]);
  await flushAsyncTurns(10);
  assert.equal(calls.filter((call) => call[0] === "install_update").length, 2, "retry asks the shell again");
  assert.equal(card.dataset.state, "downloading");
});

test("an installed update holds the restart with the exact unsaved-change notice and only a close action", async () => {
  const { card, pill, state, advanceTimers } = await openWithNotice();
  state.view = VIEW({ status: "installed" });
  advanceTimers(20000);
  await flushAsyncTurns(10);
  assert.equal(card.dataset.state, "installed");
  assert.equal(card.querySelector(".update-notice__title").textContent, "버전 1.2.0 설치 완료");
  assert.equal(card.querySelector(".update-notice__body").textContent, INSTALLED_CARD_BODY);
  const buttons = [...card.querySelectorAll(".update-notice__button")];
  assert.deepEqual(buttons.map((node) => node.textContent), ["닫기"]);
  assert.equal(pill.hidden, true, "there is no second install action after it is installed");
  card.dispatchEvent({ type: "keydown", key: "Escape", preventDefault() {}, stopPropagation() {} });
  assert.equal(card.hidden, true, "the held-restart notice may be dismissed");
});

test("an unsupported install shape explains manual download and keeps the release page action", async () => {
  const { card, state, calls, userClick, advanceTimers } = await openWithNotice();
  state.view = VIEW({ status: "error", message: MESSAGES.UNSUPPORTED });
  advanceTimers(20000);
  await flushAsyncTurns(10);
  assert.equal(card.querySelector(".update-notice__body").textContent, MESSAGES.UNSUPPORTED);
  const buttons = [...card.querySelectorAll(".update-notice__button")];
  assert.deepEqual(buttons.map((node) => node.textContent), ["다시 시도", "릴리스 페이지", "닫기"]);
  userClick(buttons[1]);
  await flushAsyncTurns(10);
  assert.deepEqual(calls.filter((call) => call[0] === "open_release_page"), [["open_release_page", {}]]);
});

test("the shell source pins the platform install and restart branches and the payload boundary", () => {
  const own = INSTALL_SOURCE.split("#[cfg(test)]")[0];
  const command = own.split("pub fn install_update(")[1].split("\n}")[0];
  for (const token of [
    "_caller: ShellCaller",
    "app: AppHandle",
    "service: State<'_, Arc<UpdateService>>",
    "if cfg!(debug_assertions)",
    "return Err(DEBUG_BUILD.to_string());",
    "let version = service.begin_install(any_unsaved(&app))?;",
    "tauri::async_runtime::spawn(drive(app, worker, version));",
    "Ok(service.view())",
  ]) {
    assert.ok(command.includes(token), `install_update: ${token}`);
  }
  assert.equal(/version\s*:/.test(command.split("-> Result")[0]), false, "the page passes no version");
  assert.equal(/url\s*:/.test(command.split("-> Result")[0]), false, "the page passes no address");
  assert.equal(/bytes\s*:/.test(command.split("-> Result")[0]), false, "the page passes no package bytes");

  const drive = own.split("async fn drive(")[1].split("\n}")[0];
  for (const token of [
    "find_update(&app, &version).await",
    "run_install(&package, &service.install, &version, move || {",
    "any_unsaved(&probe)",
    "Err(message) => service.install.fail(&version, message)",
    "Ok(()) if any_unsaved(&app) => service.install.installed(&version)",
    "Ok(()) => app.restart()",
  ]) {
    assert.ok(drive.includes(token), `drive: ${token}`);
  }
  assert.ok(drive.indexOf("service.install.fail") < drive.indexOf("service.install.installed"));
  assert.ok(drive.indexOf("service.install.installed") < drive.indexOf("app.restart()"));
  assert.equal(own.split("app.restart()").length - 1, 1, "one restart site");
  assert.equal(own.includes("restart_after_install("), false, "Windows NSIS keeps the plugin's default restart");
  assert.equal(own.includes(".installer_arg"), false, "the passive NSIS arguments stay untouched");

  const conf = JSON.parse(read("crates/consorsoffice-desktop/tauri.conf.json"));
  assert.deepEqual(conf.plugins.updater.windows, { installMode: "passive" });
  assert.equal(conf.plugins.updater.requireSignedVersion, true);
  for (const target of ["nsis", "app", "dmg", "appimage", "deb", "rpm"]) {
    assert.ok(conf.bundle.targets.includes(target), `bundle target ${target}`);
  }
  assert.equal(conf.bundle.createUpdaterArtifacts, undefined, "signing artifacts stay release-only");
  const capability = JSON.parse(read("crates/consorsoffice-desktop/capabilities/main-window.json")).permissions;
  assert.equal(capability.some((name) => name.startsWith("updater:")), false);
  for (const name of ["allow-get-update-notice", "allow-set-update-check", "allow-open-release-page", "allow-install-update"]) {
    assert.ok(capability.includes(name), `capability ${name}`);
  }
});

test("a restart saves and restores window geometry on every exit path", () => {
  const main = read("crates/consorsoffice-desktop/src/main.rs");
  const handle = main.split("fn handle_run_event(")[1].split("\n#[cfg(test)]")[0];
  const requested = handle.split("tauri::RunEvent::ExitRequested {")[1].split("tauri::RunEvent::Exit =>")[0];
  assert.ok(requested.includes("code: None"), "only an exit without a code enters the quit queue");
  assert.ok(requested.includes("api.prevent_exit();"));
  assert.ok(requested.includes("app_quit::request_app_quit(app);"));
  assert.equal(requested.includes("restart"), false, "the updater restart carries an exit code");
  const exit = handle.split("tauri::RunEvent::Exit =>")[1].split("_ => {")[0];
  assert.ok(exit.includes("windows.persist_geometry();"));
  const commands = read("crates/consorsoffice-desktop/src/window_commands.rs");
  for (const token of [
    "geometry: Mutex::new(recents_dir.as_deref().and_then(WindowGeometry::load))",
    "let remembered = remembered_geometry(app);",
    "note_geometry(&app, &window);",
    "state.persist_geometry();",
  ]) {
    assert.ok(commands.includes(token), `window geometry: ${token}`);
  }
  const updater = read("crates/consorsoffice-desktop/src/update_install.rs");
  assert.ok(updater.includes("windows.persist_geometry()"));
});
