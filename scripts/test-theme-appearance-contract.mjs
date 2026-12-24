import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { readText } from "./test-support/read-text.mjs";

// Theme and appearance state contract: system/light/dark mode transitions, persistence and restore,
// corrupt stored values, cross-window sync, HWP theme forwarding, and docs/notices cross references.

const REPO = new URL("../", import.meta.url);
const read = (rel, base = REPO) => readText(fileURLToPath(new URL(rel, base)));
const ui = (name) => read(`crates/consorsoffice-app/ui/${name}`);
const STORAGE_KEY = "consorsoffice.theme-mode";
const MODES = ["system", "light", "dark"];

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    clear: () => map.clear(),
  };
}

function fakeMediaQuery(initialDark) {
  const listeners = [];
  const query = {
    matches: initialDark,
    addEventListener: (_type, fn) => listeners.push(fn),
    flip(dark) {
      query.matches = dark;
      for (const fn of listeners) fn({ matches: dark });
    },
  };
  return query;
}

const choice = (document, mode) => document.querySelector(`[data-theme-mode-choice="${mode}"]`);
const checkedChoices = (document) =>
  [...document.querySelectorAll("[data-theme-mode-choice]")]
    .filter((item) => item.getAttribute("aria-checked") === "true")
    .map((item) => item.dataset.themeModeChoice);
const metaContent = (document, name) => document.querySelector(`meta[name="${name}"]`)?.getAttribute("content");

function shellCommands(reports) {
  return {
    report_menu_state: (args) => {
      reports.push(args);
      return null;
    },
    report_window_state: () => null,
    take_pending_open: () => null,
    list_recent_documents: () => [],
  };
}

test("stored mode and OS scheme decide load state, metadata, radio group and toggle label", async () => {
  const cases = [
    { stored: undefined, osDark: false, mode: "system", effective: "light", label: "다크 모드로 전환", icon: "moon" },
    { stored: "dark", osDark: false, mode: "dark", effective: "dark", label: "라이트 모드로 전환", icon: "sun" },
    { stored: "light", osDark: true, mode: "light", effective: "light", label: "다크 모드로 전환", icon: "moon" },
    { stored: undefined, osDark: true, mode: "system", effective: "dark", label: "라이트 모드로 전환", icon: "sun" },
  ];
  for (const item of cases) {
    const storage = memoryStorage(item.stored === undefined ? {} : { [STORAGE_KEY]: item.stored });
    const { document } = await createWorkspaceHarness({
      search: "?module=DOC&win=w-theme-load",
      localStorage: storage,
      matchMedia: () => fakeMediaQuery(item.osDark),
    });
    await flushAsyncTurns(10);
    const html = document.documentElement;
    assert.equal(html.dataset.themeMode, item.mode, `mode for ${JSON.stringify(item)}`);
    assert.equal(html.dataset.themeEffective, item.effective);
    assert.equal(html.style.colorScheme, `only ${item.effective}`);
    assert.equal(metaContent(document, "color-scheme"), `only ${item.effective}`);
    assert.equal(metaContent(document, "theme-color"), item.effective === "dark" ? "#2b3037" : "#f5f5f5");
    assert.deepEqual(checkedChoices(document), [item.mode]);
    assert.equal(choice(document, item.mode).classList.contains("active"), true);
    for (const mode of MODES) {
      if (mode !== item.mode) assert.equal(choice(document, mode).getAttribute("aria-checked"), "false", mode);
    }
    const button = document.getElementById("btn-theme-toggle");
    assert.equal(button.getAttribute("aria-label"), item.label);
    assert.equal(button.title, item.label);
    assert.equal(button.dataset.icon, item.icon);
  }
});

test("mode changes persist, ignore OS changes outside system mode, and invalid modes are ignored", async () => {
  const storage = memoryStorage();
  const media = fakeMediaQuery(false);
  const { document, userClick } = await createWorkspaceHarness({
    search: "?module=DOC&win=w-theme-change",
    localStorage: storage,
    matchMedia: () => media,
  });
  await flushAsyncTurns(10);
  const html = document.documentElement;
  const button = document.getElementById("btn-theme-toggle");
  const api = document.defaultView.__CONSORSOFFICE_THEME__;

  userClick(choice(document, "dark"));
  await flushAsyncTurns(10);
  assert.equal(storage.getItem(STORAGE_KEY), "dark");
  assert.equal(html.dataset.themeMode, "dark");
  assert.equal(html.dataset.themeEffective, "dark");
  assert.deepEqual(checkedChoices(document), ["dark"]);
  assert.equal(button.getAttribute("aria-label"), "라이트 모드로 전환");
  media.flip(true);
  media.flip(false);
  media.flip(true);
  assert.equal(html.dataset.themeEffective, "dark", "an explicit mode ignores OS changes");

  userClick(choice(document, "system"));
  await flushAsyncTurns(10);
  assert.equal(storage.getItem(STORAGE_KEY), "system");
  assert.equal(html.dataset.themeEffective, "dark", "system mode uses the current OS scheme");
  media.flip(false);
  assert.equal(html.dataset.themeEffective, "light");
  assert.equal(storage.getItem(STORAGE_KEY), "system", "OS changes do not rewrite the stored mode");
  media.flip(true);
  assert.equal(html.dataset.themeEffective, "dark");

  for (const invalid of ["neon", "DARK", "", null, undefined, 1, {}]) {
    assert.equal(api.setMode(invalid), "dark");
    assert.equal(api.getMode(), "system");
    assert.equal(storage.getItem(STORAGE_KEY), "system");
  }

  assert.equal(api.toggle(), "light", "toggle from system dark chooses explicit light");
  assert.equal(storage.getItem(STORAGE_KEY), "light");
  assert.equal(api.toggle(), "dark");
  assert.equal(storage.getItem(STORAGE_KEY), "dark");
  assert.deepEqual(checkedChoices(document), ["dark"]);
});

test("corrupt, blocked or unreadable stored values fail closed to system and local choices still apply", async () => {
  for (const raw of ["neon", "DARK", " light", "dark\n", "null", "{}", "[]", "0", ""]) {
    const storage = memoryStorage({ [STORAGE_KEY]: raw });
    const { document } = await createWorkspaceHarness({
      search: "?module=DOC&win=w-theme-corrupt",
      localStorage: storage,
      matchMedia: () => fakeMediaQuery(true),
    });
    await flushAsyncTurns(10);
    assert.equal(document.documentElement.dataset.themeMode, "system", raw);
    assert.equal(document.documentElement.dataset.themeEffective, "dark", raw);
    assert.deepEqual(checkedChoices(document), ["system"], raw);
  }

  const blocked = {
    getItem() { throw new Error("denied"); },
    setItem() { throw new Error("full"); },
    removeItem() { throw new Error("denied"); },
  };
  const blockedHarness = await createWorkspaceHarness({
    search: "?module=DOC&win=w-theme-blocked",
    localStorage: blocked,
  });
  await flushAsyncTurns(10);
  assert.equal(blockedHarness.document.documentElement.dataset.themeMode, "system");
  assert.equal(blockedHarness.document.documentElement.dataset.themeEffective, "light");
  blockedHarness.userClick(choice(blockedHarness.document, "dark"));
  await flushAsyncTurns(10);
  assert.equal(blockedHarness.document.documentElement.dataset.themeMode, "dark", "the choice applies locally when storage rejects writes");
  assert.equal(blockedHarness.document.documentElement.dataset.themeEffective, "dark");
  assert.deepEqual(checkedChoices(blockedHarness.document), ["dark"]);

  const persisted = memoryStorage({ [STORAGE_KEY]: "dark" });
  const reloaded = await createWorkspaceHarness({ search: "?module=DOC&win=w-theme-reload", localStorage: persisted });
  await flushAsyncTurns(10);
  assert.equal(reloaded.document.documentElement.dataset.themeMode, "dark", "a saved mode restores on the next load");
  persisted.setItem(STORAGE_KEY, "neon");
  const recovered = await createWorkspaceHarness({ search: "?module=DOC&win=w-theme-reload", localStorage: persisted });
  await flushAsyncTurns(10);
  assert.equal(recovered.document.documentElement.dataset.themeMode, "system", "a corrupt saved mode recovers to system");
});

test("another window's stored choice reaches this window, its menu, toggle, metadata and native menu state", async () => {
  const storage = memoryStorage();
  const reports = [];
  const media = fakeMediaQuery(false);
  const { document, sandbox } = await createWorkspaceHarness({
    search: "?module=DOC&win=w-theme-storage",
    platform: "MacIntel",
    localStorage: storage,
    matchMedia: () => media,
    shellCommands: shellCommands(reports),
  });
  await flushAsyncTurns(20);
  assert.equal(document.documentElement.dataset.themeMode, "system");
  assert.equal(reports.at(-1).theme, "system");

  storage.setItem(STORAGE_KEY, "dark");
  sandbox.dispatchWindowEvent("storage", { key: STORAGE_KEY, newValue: "dark" });
  await flushAsyncTurns(10);
  assert.equal(document.documentElement.dataset.themeMode, "dark", "another window's choice reaches this window");
  assert.equal(document.documentElement.dataset.themeEffective, "dark");
  assert.equal(document.documentElement.style.colorScheme, "only dark");
  assert.equal(metaContent(document, "theme-color"), "#2b3037");
  assert.deepEqual(checkedChoices(document), ["dark"]);
  assert.equal(document.getElementById("btn-theme-toggle").getAttribute("aria-label"), "라이트 모드로 전환");
  assert.equal(document.getElementById("btn-theme-toggle").dataset.icon, "sun");
  assert.equal(reports.at(-1).theme, "dark", "the native menu follows the stored change");

  storage.setItem("unrelated-key", "dark");
  sandbox.dispatchWindowEvent("storage", { key: "unrelated-key", newValue: "dark" });
  await flushAsyncTurns(6);
  assert.deepEqual(checkedChoices(document), ["dark"], "an unrelated storage key is ignored");

  storage.setItem(STORAGE_KEY, "neon");
  sandbox.dispatchWindowEvent("storage", { key: STORAGE_KEY, newValue: "neon" });
  await flushAsyncTurns(10);
  assert.equal(document.documentElement.dataset.themeMode, "system", "a corrupt value from storage falls back to system");
  assert.equal(document.documentElement.dataset.themeEffective, "light");
  assert.deepEqual(checkedChoices(document), ["system"]);
  assert.equal(reports.at(-1).theme, "system");

  storage.setItem(STORAGE_KEY, "dark");
  sandbox.dispatchWindowEvent("storage", { key: STORAGE_KEY, newValue: "dark" });
  await flushAsyncTurns(6);
  assert.equal(document.documentElement.dataset.themeEffective, "dark");
  storage.removeItem(STORAGE_KEY);
  sandbox.dispatchWindowEvent("storage", { key: STORAGE_KEY, newValue: null });
  await flushAsyncTurns(10);
  assert.equal(document.documentElement.dataset.themeMode, "system", "removing the stored choice returns to system");
  assert.equal(document.documentElement.dataset.themeEffective, "light");

  storage.setItem(STORAGE_KEY, "light");
  sandbox.dispatchWindowEvent("storage", { key: STORAGE_KEY });
  await flushAsyncTurns(10);
  assert.equal(document.documentElement.dataset.themeMode, "light", "an event without newValue reads the stored mode");

  storage.setItem(STORAGE_KEY, "dark");
  sandbox.dispatchWindowEvent("storage", { key: STORAGE_KEY, newValue: "dark" });
  await flushAsyncTurns(6);
  storage.clear();
  sandbox.dispatchWindowEvent("storage", { key: null, newValue: null });
  await flushAsyncTurns(10);
  assert.equal(document.documentElement.dataset.themeMode, "system", "clearing storage returns to system");
});

test("native menu theme actions, menu choices and undo snapshots all use the mode string", async () => {
  const storage = memoryStorage();
  const reports = [];
  const { document, host, userClick } = await createWorkspaceHarness({
    search: "?module=DOC&win=w-theme-native",
    platform: "MacIntel",
    localStorage: storage,
    shellCommands: shellCommands(reports),
  });
  await flushAsyncTurns(20);
  const run = document.defaultView.__CONSORSOFFICE_NATIVE_MENU__;

  assert.equal(run("view:theme-dark"), true);
  await flushAsyncTurns(10);
  assert.equal(document.documentElement.dataset.themeMode, "dark");
  assert.equal(storage.getItem(STORAGE_KEY), "dark");
  assert.equal(reports.at(-1).theme, "dark");
  assert.equal(host.__CONSORSOFFICE_CAPTURE_SNAPSHOT__(true).theme, "dark", "undo snapshot stores the mode string");

  userClick(choice(document, "system"));
  await flushAsyncTurns(10);
  assert.equal(document.documentElement.dataset.themeMode, "system");
  assert.equal(storage.getItem(STORAGE_KEY), "system");
  assert.equal(reports.at(-1).theme, "system");
  assert.equal(host.__CONSORSOFFICE_CAPTURE_SNAPSHOT__(true).theme, "system");

  assert.equal(run("view:theme-light"), true);
  await flushAsyncTurns(10);
  assert.equal(document.documentElement.dataset.themeMode, "light");
  assert.equal(reports.at(-1).theme, "light");
  assert.equal(host.__CONSORSOFFICE_CAPTURE_SNAPSHOT__(true).theme, "light");
});

test("HWP overlay accepts only known theme modes and matches the shell theme choices and skins", async () => {
  const { SHELL_THEMES, parseShellTheme, sanitizeShellContext } = await import("../apps/hwp-studio/src/embed/shell-menu.ts");
  assert.deepEqual([...SHELL_THEMES], ["light", "dark", "system"]);
  assert.equal(parseShellTheme("?theme=dark"), "dark");
  assert.equal(parseShellTheme("?theme=light"), "light");
  assert.equal(parseShellTheme("?theme=system"), "system");
  for (const bad of ["?theme=neon", "?theme=DARK", "?theme=", "?theme=dark&theme=light", ""]) {
    const expected = bad === "?theme=dark&theme=light" ? "dark" : null;
    assert.equal(parseShellTheme(bad), expected, bad);
  }
  for (const mode of SHELL_THEMES) assert.equal(sanitizeShellContext({ theme: mode }).theme, mode);
  for (const bad of ["neon", "", "DARK", 1, true, null, undefined, ["dark"], { mode: "dark" }]) {
    assert.equal(sanitizeShellContext({ theme: bad }).theme, null, JSON.stringify(bad));
  }

  const hwpHost = ui("hwp-host.js");
  const shellChrome = ui("shell-chrome.js");
  assert.match(hwpHost, /const SHELL_THEMES = Object\.freeze\(\["light", "dark", "system"\]\);/);
  assert.match(hwpHost, /if \(shellContext\.theme !== "system"\) query\.push\("theme=" \+ shellContext\.theme\);/);
  assert.match(shellChrome, /report\(hwpHost\.setShellContext\(\{ theme: mode \}\)\);/);

  const overlayIndex = read("index.html", new URL("../apps/hwp-studio/", import.meta.url));
  for (const mode of MODES) {
    assert.ok(overlayIndex.includes(`data-shell-cmd="theme-${mode}"`), `HWP theme command ${mode}`);
    assert.ok(overlayIndex.includes(`data-theme-mode-choice="${mode}"`), `HWP theme choice ${mode}`);
  }
  const skins = [...overlayIndex.matchAll(/data-cmd="view:skin-([a-z]+)" data-theme-skin-choice="([a-z]+)"/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(skins, [["oldschool", "oldschool"], ["default", "default"], ["flat", "flat"]]);
  assert.equal((overlayIndex.match(/data-theme-skin-choice=/g) || []).length, 3);
});

test("theme documentation and notices cross-reference the implemented state contract", () => {
  const design = read("docs/design-system.md");
  const themeSection = design.slice(design.indexOf("## 2. 테마"), design.indexOf("## 3. 글꼴"));
  assert.ok(themeSection.includes("ui/theme.js"));
  assert.ok(themeSection.includes("consorsoffice.theme-mode"));
  assert.ok(themeSection.includes("data-theme-mode"));
  assert.ok(themeSection.includes("data-theme-effective"));
  assert.ok(themeSection.includes("color-scheme"));
  assert.ok(themeSection.includes("data-theme-mode-choice"));
  assert.ok(themeSection.includes("Ctrl+Alt+D"));
  assert.ok(themeSection.includes("한글 편집기"));
  assert.ok(themeSection.includes("storage"));
  assert.ok(themeSection.includes("손상"));

  const policy = read("docs/policy-decisions.md");
  const decision = policy.slice(policy.indexOf("- **Decision (`PD-098`)**"));
  const themeDecision = decision.slice(decision.indexOf("2. **테마**"), decision.indexOf("3. **모듈 강조색"));
  for (const token of ["data-theme-mode", "data-theme-effective", "color-scheme", "ui/theme.js", "consorsoffice.theme-mode", "toggle", "시스템 모드에서만 OS 변경", "한글 편집기에는 모드", "되돌리기 스냅샷의 `theme`은 모드 문자열"]) {
    assert.ok(themeDecision.includes(token), token);
  }

  const notices = read("THIRD_PARTY_NOTICES.md");
  assert.ok(notices.includes("crates/consorsoffice-app/ui/theme.js"));
  assert.ok(notices.includes("rhwp-studio/src/core/theme.ts"));
  assert.ok(notices.includes("public/theme-init.js"));
  assert.ok(notices.includes("data-theme-mode") && notices.includes("data-theme-effective"));
  const themeSource = ui("theme.js");
  assert.ok(themeSource.includes("Adapted from rhwp-studio"));
  assert.ok(themeSource.includes("THIRD_PARTY_NOTICES.md"));

  const shortcuts = read("docs/keyboard-shortcuts.md");
  assert.ok(shortcuts.includes("Ctrl+Alt+D"));
  assert.ok(shortcuts.includes("밝게/어둡게 전환"));
  const index = read("crates/consorsoffice-app/ui/index.html");
  assert.ok(index.indexOf("./theme.js") < index.indexOf("./tokens.css"));
  assert.ok(index.indexOf("./tokens.css") < index.indexOf("./styles.css"));
});
