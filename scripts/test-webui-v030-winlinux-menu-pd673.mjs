import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createMemoryStorage, switchModule } from "./test-support/modules.mjs";
import { readText } from "./test-support/read-text.mjs";

// v0.3.0 실기기 점검 고정(PD-673): Windows·Linux는 네이티브 메뉴 막대가 없으므로 모든 창이
// 페이지가 그리는 메뉴/리본 chrome을 쓴다. HWP 창은 임베드 편집기가 활성이면 셸 메뉴 줄을 숨기고
// 편집기 #menu-bar가 창의 메뉴 줄이며, macOS(⌘)만 nativeMenu=1로 편집기 줄을 숨긴다.
// Ctrl+Q는 모든 창(임베드 HWP 포함)에서 셸 끝내기 큐 하나로 이어지고, 큐는 저장 안 된 창마다
// 저장 확인을 순서대로 물은 뒤 취소 시 멈추고 마지막 창이 닫히면 앱을 끝낸다.

const REPO = new URL("../", import.meta.url);
const read = (rel) => readText(fileURLToPath(new URL(rel, REPO)));
const PLATFORMS = ["Win32", "Linux x86_64"];

const WINDOW_COMMAND_NAMES = [
  "open_document_window", "open_file_in_new_window", "take_pending_open", "report_window_state",
  "close_current_window", "list_recent_documents", "clear_recent_documents", "open_recent_document",
  "report_menu_state", "end_close_prompt", "ack_close_prompt", "confirm_close", "quit_app", "abandon_tracked_open",
];

function recordingShell(overrides = {}) {
  const calls = [];
  const commands = {};
  for (const name of WINDOW_COMMAND_NAMES) {
    commands[name] = (args) => {
      calls.push({ name, args });
      if (Object.hasOwn(overrides, name)) return overrides[name](args);
      return name === "list_recent_documents" ? [] : null;
    };
  }
  commands.save_document_file = (args) => {
    calls.push({ name: "save_document_file", args });
    if (Object.hasOwn(overrides, "save_document_file")) return overrides.save_document_file(args);
    return { status: "saved", name: "보고서.docx", bytes: 1 };
  };
  const named = (name) => calls.filter((call) => call.name === name);
  return { commands, calls, named };
}

function answerQueue(...answers) {
  const queue = [...answers];
  return () => queue.shift();
}

async function openWindow(search, { platform = "Win32", shell = recordingShell(), localStorage = createMemoryStorage() } = {}) {
  const harness = await createWorkspaceHarness({
    search,
    platform,
    localStorage,
    shellCommands: shell.commands,
  });
  await flushAsyncTurns(12);
  return { ...harness, shell };
}

function fakeStudio() {
  const requests = [];
  const state = { port2: null };
  class FakeMessageChannel {
    constructor() {
      const port1 = {
        onmessage: null,
        postMessage: (msg) => {
          requests.push(msg);
          queueMicrotask(() => {
            const result = msg.method === "createBlankDocument" ? { pageCount: 1 } : { ok: true };
            state.port2.postMessage({ type: "rhwp-response", version: 1, sessionId: msg.sessionId, id: msg.id, result });
          });
        },
        close() {},
      };
      this.port1 = port1;
      this.port2 = { postMessage: (msg) => queueMicrotask(() => port1.onmessage?.({ data: msg })) };
      state.port2 = this.port2;
    }
  }
  const attach = (frame) => {
    frame.contentWindow = {
      postMessage(message) {
        queueMicrotask(() => state.port2.postMessage({
          type: "rhwp-connected",
          version: 1,
          sessionId: message.sessionId,
          capabilities: ["blank-document-v1", "shell-context-v1"],
        }));
      },
    };
  };
  return { requests, state, FakeMessageChannel, attach };
}

const settle = async (turns = 20) => {
  for (let i = 0; i < turns; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

async function openEmbeddedHwp(platform, shellOverrides = {}) {
  const shell = recordingShell(shellOverrides);
  const studio = fakeStudio();
  const frames = [];
  const harness = await createWorkspaceHarness({
    search: `?module=DOC&win=w-hwp-${platform.replace(/[^A-Za-z0-9]/g, "")}`,
    platform,
    localStorage: createMemoryStorage(),
    shellCommands: shell.commands,
    hostEnvExtras: {
      MessageChannel: studio.FakeMessageChannel,
      crypto: { randomUUID: () => "session-int" },
      fetch: async () => ({ ok: true }),
    },
  });
  const { document, host } = harness;
  const createElement = document.createElement.bind(document);
  document.createElement = (tag) => {
    const el = createElement(tag);
    if (String(tag).toLowerCase() === "iframe") {
      frames.push(el);
      studio.attach(el);
      queueMicrotask(() => el.dispatchEvent?.({ type: "load" }));
      el.addEventListener?.("load", () => {});
    }
    return el;
  };
  switchModule(document, "HWP");
  await settle();
  return { ...harness, host, shell, studio, frames };
}

const shown = (el) => !el.hidden && !el.closest("[hidden]");
const shownMenuTitles = (document) =>
  [...document.querySelectorAll(".studio-menubar > .menu-item")].filter(shown).map((menu) => menu.querySelector(".menu-title").textContent);

test("Windows and Linux draw page chrome in every window kind; only the embedded HWP window gives way to the editor menu row", async () => {
  for (const platform of PLATFORMS) {
    const ribbonKinds = [
      ["DOC", "?module=DOC&win=w-v030-doc", 10],
      ["PAGES", "?module=DOC&flavor=pages&win=w-v030-pages", 10],
      ["SHEET", "?module=SHEET&win=w-v030-sheet", 10],
      ["SLIDE", "?module=SLIDE&win=w-v030-slide", 12],
    ];
    for (const [kind, search, tabCount] of ribbonKinds) {
      const { document } = await openWindow(search, { platform });
      const app = document.getElementById("app");
      assert.equal(app.dataset.eoRibbonChrome, "true", `${platform} ${kind}: page ribbon chrome`);
      assert.notEqual(app.dataset.hwpEmbed, "true", `${platform} ${kind}: shell menu bar is not hidden`);
      const tabs = document.querySelectorAll("#eo-ribbon-tabs .eo-ribbon-tab");
      assert.equal(document.getElementById("eo-ribbon-tabs").hidden, false, `${platform} ${kind}: tab row shown`);
      assert.equal(tabs.length, tabCount, `${platform} ${kind}: tab count`);
      assert.equal(tabs[0].textContent.trim(), "파일", `${platform} ${kind}: file tab is the menu entry`);
      assert.ok(document.querySelector(".studio-menubar .menu-item[data-menu=\"file\"]"), `${platform} ${kind}: page menu DOM kept for the file tab`);
      if (kind === "PAGES") assert.equal(document.getElementById("doc-editor").dataset.eoDocFlavor, "pages", `${platform} Pages flavor`);
    }

    const menuKinds = [
      ["PDF", "?module=PDF&win=w-v030-pdf", ["파일", "편집", "보기", "주석", "페이지", "도구", "도움말"]],
      ["BASE", "?module=BASE&win=w-v030-base", ["파일", "편집", "보기", "도구", "도움말"]],
      ["BOARD", "?module=BOARD&win=w-v030-board", ["파일", "편집", "보기", "도구", "도움말"]],
      ["CONV", "?module=CONV&win=w-v030-conv", ["파일", "편집", "보기", "도구", "도움말"]],
      ["START", "?module=START&win=w-v030-start", ["파일", "편집", "보기", "도구", "도움말"]],
      // The fallback editor without the bundle still uses the page menu row with the HWP kind.
      ["HWP-fallback", "?module=HWP&win=w-v030-hwp", ["파일", "편집", "보기", "입력", "서식", "쪽", "표", "도구", "도움말"]],
    ];
    for (const [kind, search, expected] of menuKinds) {
      const { document } = await openWindow(search, { platform });
      const app = document.getElementById("app");
      assert.equal(app.dataset.eoRibbonChrome, undefined, `${platform} ${kind}: no ribbon chrome`);
      assert.equal(document.getElementById("eo-ribbon-tabs").hidden, true, `${platform} ${kind}: no ribbon tab row`);
      assert.notEqual(app.dataset.hwpEmbed, "true", `${platform} ${kind}: shell menu bar stays`);
      assert.deepEqual(shownMenuTitles(document), expected, `${platform} ${kind}: page menu row titles`);
    }
  }

  const shellCss = read("crates/consorsoffice-app/ui/shell.css");
  assert.ok(!shellCss.includes("data-native-menu"), "no platform flag hides the page menu row");
  assert.match(
    shellCss,
    /\.app-shell\[data-hwp-embed="true"\] #menu-bar,\s*\.app-shell\[data-hwp-embed="true"\] #status-bar\s*\{\s*display:\s*none/,
    "only the embedded HWP window hides the shell menu bar",
  );
  assert.match(
    read("crates/consorsoffice-app/ui/home.css"),
    /\[data-window-kind="start"\] > :not\(#home-screen\):not\(#menu-bar\):not\(#status-bar\)/,
    "the start window keeps its page menu row",
  );
  assert.match(
    read("crates/consorsoffice-app/ui/shell.css"),
    /#app\[data-eo-ribbon-chrome="true"\] > #menu-bar > \.eo-ribbon-tabs \{\s*display:\s*flex;/,
    "ribbon windows draw their tab row inside the page menu bar",
  );
  const editorCss = read("apps/hwp-studio/src/eo-overrides.css");
  assert.match(editorCss, /:root\[data-native-menu="true"\] #menu-bar\s*\{\s*display:\s*none;\s*\}/);
  assert.ok(!/^\s*(?:#menu-bar|\.app-shell #menu-bar)\s*\{[^}]*display:\s*none/m.test(editorCss), "the editor row is hidden only by the native-menu flag");
});

test("the embedded HWP window on Windows and Linux keeps the editor menu row, forwards Ctrl+Q to the quit queue and prompts per dirty window", async () => {
  for (const platform of PLATFORMS) {
    const { document, host, frames, shell: usedShell, studio } = await openEmbeddedHwp(platform, { confirm_close: answerQueue("cancel", "discard") });
    const app = document.getElementById("app");
    assert.equal(app.dataset.hwpEmbed, "true", `${platform}: shell menu bar hidden under the editor`);
    assert.equal(frames.length, 1, `${platform}: editor frame created`);
    const src = frames[0].getAttribute("src");
    const params = new URL(src, "http://local").searchParams;
    const shellKeys = (params.get("shellKeys") || "").split(",");
    assert.ok(shellKeys.includes("Ctrl+Q"), `${platform}: editor asks the shell for Ctrl+Q`);
    assert.equal(params.get("nativeMenu"), null, `${platform}: no nativeMenu flag, so the editor #menu-bar stays visible`);
    assert.ok(!/[?&]nativeMenu=1(?:&|$)/.test(src), `${platform}: editor menu row is not hidden`);

    // The editor forwards only the combo string over the embed port; the shell runs app-quit.
    studio.state.port2.postMessage({
      type: "rhwp-event", version: 1, sessionId: "session-int",
      payload: { schemaVersion: 1, reason: "shell_shortcut", shortcut: "Ctrl+Q" },
    });
    await settle();
    assert.equal(usedShell.named("quit_app").length, 1, `${platform}: Ctrl+Q starts the quit queue`);
    assert.equal(usedShell.named("close_current_window").length, 0, `${platform}: Ctrl+Q does not close only this window directly`);
    assert.equal(usedShell.named("confirm_close").length, 0, `${platform}: the Rust queue asks each window in turn`);

    // A dirty HWP window reports its state and asks before closing; cancel keeps it and ends the prompt.
    studio.state.port2.postMessage({
      type: "rhwp-event", version: 1, sessionId: "session-int",
      payload: { schemaVersion: 1, reason: "dirty_changed", dirty: true },
    });
    await settle(6);
    assert.deepEqual(usedShell.named("report_window_state").at(-1).args, { name: "제목 없음", dirty: true }, `${platform}: dirty HWP window reported to the shell`);
    assert.equal(typeof host.__CONSORSOFFICE_CLOSE_REQUEST__, "function");
    await host.__CONSORSOFFICE_CLOSE_REQUEST__();
    await settle(6);
    assert.equal(usedShell.named("confirm_close").length, 1, `${platform}: dirty window prompt shown`);
    assert.equal(usedShell.named("end_close_prompt").length, 1, `${platform}: cancel ends the close prompt and stops the quit`);
    assert.equal(usedShell.named("close_current_window").length, 0, `${platform}: cancel keeps the window open`);

    // The next close answers 저장 안 함: the window destroys so the queue can ask the next one.
    await host.__CONSORSOFFICE_CLOSE_REQUEST__();
    await settle(6);
    assert.equal(usedShell.named("confirm_close").length, 2, `${platform}: a cancelled close asks again`);
    assert.equal(usedShell.named("close_current_window").length, 1, `${platform}: discard closes the window through the queue`);
  }

  // macOS contrast: the native bar replaces the editor row with nativeMenu=1.
  const mac = await openEmbeddedHwp("MacIntel");
  const macParams = new URL(mac.frames[0].getAttribute("src"), "http://local").searchParams;
  assert.equal(macParams.get("nativeMenu"), "1", "macOS hides the editor menu row behind the native bar");
  assert.ok((macParams.get("shellKeys") || "").split(",").includes("Ctrl+Q"), "macOS still forwards Ctrl+Q");
});

test("Ctrl+Q is a desktop-only forwarded shortcut and the editor resolves it to app-quit", async () => {
  const catalog = read("crates/consorsoffice-app/ui/ribbon-catalog.js");
  assert.ok(catalog.includes('{ keys: "Ctrl+Q", action: "app-quit", desktopOnly: true, forwardFromEditor: true }'));
  const app = read("crates/consorsoffice-app/ui/app.js");
  assert.ok(app.includes("shellShortcuts: workspaceSession.forwardedKeys()"));
  assert.ok(app.includes('hasNativeMenu: () => desktopBridge.isAvailable() && activeShortcutModifier === "⌘"'));
  assert.ok(app.includes("hwpHost.onShortcut((combo) => handleForwardedShortcut(combo))"));
  assert.ok(app.includes("workspaceSession.runForwardedShortcut(combo, shortcutActions(modal, input))"));
  assert.ok(app.includes('"app-quit": () => void windowBridge.requestQuit().catch(() => {})'));

  const { parseShellKeys, comboFromKeyEvent, matchShellShortcut, createShellShortcutRelay } = await import("../apps/hwp-studio/src/embed/shell-shortcuts.ts");
  const keys = parseShellKeys("?shellKeys=" + encodeURIComponent("Ctrl+O,Ctrl+N,Ctrl+W,Ctrl+Q,Ctrl+S"));
  assert.deepEqual(keys, ["Ctrl+O", "Ctrl+N", "Ctrl+W", "Ctrl+Q", "Ctrl+S"]);
  const base = { ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, isComposing: false };
  for (const event of [
    { ...base, key: "q", code: "KeyQ" },
    { ...base, key: "Q", code: "KeyQ" },
    { ...base, key: "ㅂ", code: "KeyQ" },
    { ...base, key: "Process", code: "KeyQ" },
  ]) {
    assert.equal(matchShellShortcut(event, keys), "Ctrl+Q", JSON.stringify(event));
    assert.equal(comboFromKeyEvent(event), "Ctrl+Q", JSON.stringify(event));
  }
  assert.equal(matchShellShortcut({ ...base, isComposing: true, key: "q", code: "KeyQ" }, keys), null);
  assert.equal(matchShellShortcut({ ...base, ctrlKey: false, key: "q", code: "KeyQ" }, keys), null);
  assert.equal(matchShellShortcut({ ...base, key: "a", code: "KeyA" }, keys), null);

  const relay = createShellShortcutRelay();
  const delivered = [];
  const off = relay.add((payload) => delivered.push(payload));
  assert.equal(relay.hasListener(), true);
  relay.forward("Ctrl+Q");
  off();
  assert.equal(relay.hasListener(), false);
  assert.deepEqual(delivered, [{ schemaVersion: 1, reason: "shell_shortcut", shortcut: "Ctrl+Q" }]);

  const main = read("apps/hwp-studio/src/main.ts");
  assert.match(main, /if \(chromeMode === 'embed'\) \{\s*const shellKeys = parseShellKeys\(window\.location\.search\);[\s\S]*?const combo = matchShellShortcut\(e, shellKeySet\);[\s\S]*?e\.preventDefault\(\);\s*e\.stopPropagation\(\);\s*shellShortcutRelay\.forward\(combo\);\s*\}, true\);/);
  assert.ok(main.includes("if (parseShellNativeMenu(window.location.search)) document.documentElement.dataset.nativeMenu = 'true';"));
  const hwpHost = read("crates/consorsoffice-app/ui/hwp-host.js");
  assert.ok(hwpHost.includes('if (typeof deps.hasNativeMenu === "function" && deps.hasNativeMenu() === true) query.push("nativeMenu=1");'));
});

test("Ctrl+Q reaches quit_app from every window kind on Windows and Linux", async () => {
  const kinds = [
    ["DOC", "?module=DOC&win=w-q-doc"],
    ["PAGES", "?module=DOC&flavor=pages&win=w-q-pages"],
    ["SHEET", "?module=SHEET&win=w-q-sheet"],
    ["SLIDE", "?module=SLIDE&win=w-q-slide"],
    ["HWP-fallback", "?module=HWP&win=w-q-hwp"],
    ["PDF", "?module=PDF&win=w-q-pdf"],
    ["BASE", "?module=BASE&win=w-q-base"],
    ["BOARD", "?module=BOARD&win=w-q-board"],
    ["CONV", "?module=CONV&win=w-q-conv"],
    ["START", "?module=START&win=w-q-start"],
  ];
  for (const platform of PLATFORMS) {
    for (const [kind, search] of kinds) {
      const shell = recordingShell();
      const { sandbox } = await openWindow(search, { platform, shell });
      const event = sandbox.dispatchWindowKeydown({ key: "q", code: "KeyQ", ctrlKey: true });
      await flushAsyncTurns(4);
      assert.equal(event.defaultPrevented, true, `${platform} ${kind}: Ctrl+Q consumed by the page`);
      assert.equal(shell.named("quit_app").length, 1, `${platform} ${kind}: quit_app called once`);
      assert.equal(shell.named("close_current_window").length, 0, `${platform} ${kind}: not a single close`);
      assert.equal(shell.named("confirm_close").length, 0, `${platform} ${kind}: no prompt before the queue`);
      assert.equal(shell.named("save_document_file").length, 0, `${platform} ${kind}: nothing saved before the queue`);
      assert.equal(shell.named("end_close_prompt").length, 0, `${platform} ${kind}: no close prompt ended`);
    }
  }
});

test("the quit queue contract stays one focused-first sequential queue that stops on cancel and stays open on a failed save", () => {
  const appQuit = read("crates/consorsoffice-desktop/src/app_quit.rs");
  const queue = appQuit.split("#[cfg(test)]")[0];
  assert.ok(queue.includes("pub fn quit_app(_caller: ShellCaller, app: AppHandle) {\n    request_app_quit(&app);\n}"));
  assert.ok(queue.includes("pub fn request_app_quit(app: &AppHandle) {\n    let labels = open_labels(app, None);"));
  assert.ok(queue.includes(".begin(labels, |label| close_prompt(app, label))"));
  assert.ok(queue.includes("ask(app, &first);"));
  assert.ok(queue.includes("pub fn window_destroyed(app: &AppHandle, label: &str) {"));
  assert.ok(queue.includes("match app.state::<AppQuit>().advance_after_close(label) {"));
  assert.ok(queue.includes("Advance::Next(next) => ask(app, &next),"));
  assert.ok(queue.includes("Advance::Complete => {"));
  assert.ok(queue.includes("None => app.exit(0),"));
  assert.ok(queue.includes("pub fn cancel_quit(app: &AppHandle) {"));
  assert.ok(queue.includes("if app.state::<AppQuit>().cancel() {"));
  assert.ok(queue.includes("fn ask(app: &AppHandle, label: &str) {"));
  assert.ok(queue.includes("crate::window_commands::raise_and_close(&window)"));
  assert.ok(!queue.includes(".close()"), "the queue never closes a window behind its own prompt");
  for (const name of [
    "windows_are_asked_in_order_and_the_last_one_completes",
    "a_window_closed_out_of_turn_only_leaves_the_queue",
    "cancel_ends_the_quit_and_a_second_request_while_running_is_ignored",
    "a_quit_waiting_on_a_confirmed_prompt_is_not_started_over",
    "the_focused_window_comes_first_and_the_rest_are_sorted",
    "every_quit_goes_through_the_one_queue",
  ]) {
    assert.ok(appQuit.includes(`fn ${name}(`), `${name} stays in app_quit tests`);
  }

  const windowCommands = read("crates/consorsoffice-desktop/src/window_commands.rs");
  assert.ok(windowCommands.includes("pub fn end_close_prompt(_caller: ShellCaller, app: AppHandle, window: WebviewWindow) {\n    locked(&app.state::<AppWindows>().registry).end_close_prompt(window.label());\n    crate::app_quit::cancel_quit(&app);"));
  assert.ok(windowCommands.includes("pub fn raise_and_close(window: &WebviewWindow) -> bool {\n    focus::raise(window);\n    window.close().is_ok()"));
  assert.ok(windowCommands.includes("if action == CloseAction::CloseNow {"));
  assert.ok(windowCommands.includes("api.prevent_close();"));
  assert.ok(windowCommands.includes("let _ = window.eval(CLOSE_REQUEST_SCRIPT);"));
  assert.ok(windowCommands.includes("crate::app_quit::window_destroyed(&app, &label);"));

  const windows = read("crates/consorsoffice-desktop/src/windows.rs");
  assert.ok(windows.includes("if !entry.dirty {\n            entry.close_prompt = None;\n            return CloseAction::CloseNow;\n        }"));
  assert.ok(windows.includes("CloseAction::AskPage"));
  assert.ok(windows.includes("Some(prompt) if prompt.acked => CloseAction::KeepPrompt,"));
  assert.ok(windows.includes("pub fn end_close_prompt(&mut self, label: &str) {"));

  const main = read("crates/consorsoffice-desktop/src/main.rs");
  assert.ok(main.includes("app_quit::quit_app,"));
  assert.match(main, /#\[cfg\(target_os = "macos"\)\]\s*\{\s*app\.manage\(menu_state::MenuStates::default\(\)\);\s*native_menu::install\(app\)\?;\s*\}/, "no native menu exists on Windows or Linux");
  const capability = JSON.parse(read("crates/consorsoffice-desktop/capabilities/main-window.json"));
  const appCommands = read("crates/consorsoffice-desktop/src/app_commands.rs");
  for (const command of ["quit_app", "end_close_prompt", "ack_close_prompt"]) {
    assert.ok(appCommands.includes(`"${command}"`), `${command} is an app command`);
    assert.ok(capability.permissions.includes(`allow-${command.replaceAll("_", "-")}`), `${command} capability`);
  }

  const bridge = read("crates/consorsoffice-app/ui/window-bridge.js");
  assert.ok(bridge.includes('if (desktopAvailable()) await shell("quitApp", {});'));
  assert.ok(bridge.includes('if (choice === "cancel") return keepOpen();'));
  assert.ok(bridge.includes('feedback("저장하지 못해 창을 닫지 않았습니다");\n          return keepOpen();'));
  assert.ok(bridge.includes('if (desktopAvailable()) await shell("endClosePrompt", {})'));
  const desktopBridge = read("crates/consorsoffice-app/ui/desktop-bridge.js");
  for (const entry of ['quitApp: "quit_app"', 'endClosePrompt: "end_close_prompt"', 'ackClosePrompt: "ack_close_prompt"']) {
    assert.ok(desktopBridge.includes(entry), entry);
  }
});
