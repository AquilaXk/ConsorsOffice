import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createMemoryStorage } from "./test-support/modules.mjs";
import { readText } from "./test-support/read-text.mjs";

// Startup & window-open visual flash regressions:
// 1. Synchronous <head> boot guard in theme.js (all modules, flavor=pages, showStartScreen=false precedence,
//    pre-applied UI attrs, unmanaged host safety, finishBoot() cleanup).
// 2. Pre-paint CSS guards in shell.css and home.css using tokens.css variables only.
// 3. app.js initWorkspace() ordering (no premature DOC applyModuleContext/ribbon chrome before applyLaunch),
//    Fail-Closed finishBoot() in finally, early START recents, concurrent loadPending vs start,
//    and setupRibbonChrome() skipping redundant start-screen applyModuleContext.
// 4. ribbon-history.js hiding #pane-doc before awaiting BASE/BOARD lazy chunk load (with rollback on error).
// 5. apps/hwp-studio/static/theme-init.js honoring ?theme= query before localStorage/prefers-color-scheme.

const THEME_JS = new URL("../crates/consorsoffice-app/ui/theme.js", import.meta.url);
const SHELL_CSS = new URL("../crates/consorsoffice-app/ui/shell.css", import.meta.url);
const HOME_CSS = new URL("../crates/consorsoffice-app/ui/home.css", import.meta.url);
const HWP_THEME_INIT_JS = new URL("../apps/hwp-studio/static/theme-init.js", import.meta.url);

function makeFakeRoot() {
  const metas = new Map();
  const rootEl = { dataset: {}, style: {} };
  const doc = {
    documentElement: rootEl,
    querySelector: (sel) => {
      const m = /^meta\[name="([^"]+)"\]$/.exec(sel);
      if (!m) return null;
      if (!metas.has(m[1])) {
        metas.set(m[1], {
          content: "",
          setAttribute(k, v) {
            if (k === "content") this.content = String(v);
          },
        });
      }
      return metas.get(m[1]);
    },
    querySelectorAll: () => [],
  };
  return { rootEl, doc, metas };
}

function loadThemeInEnv({ search, localStorage, prefersDark = false, extraEnv } = {}) {
  const { rootEl, doc, metas } = makeFakeRoot();
  const env = {
    document: doc,
    localStorage,
    matchMedia: () => ({ matches: prefersDark, addEventListener() {} }),
    ...(extraEnv || {}),
  };
  if (search !== undefined) env.location = { search };
  loadUiModule(THEME_JS, env);
  return { env, rootEl, metas, api: env.__CONSORSOFFICE_THEME__ };
}

function runHwpThemeInit({ search = "", stored = null, throwStorage = false, prefersDark = false } = {}) {
  const { rootEl, doc, metas } = makeFakeRoot();
  const storage = {
    getItem(key) {
      if (throwStorage) throw new Error("SecurityError: opaque origin");
      if (key === "rhwp-settings" && stored !== null) return typeof stored === "string" ? stored : JSON.stringify(stored);
      return null;
    },
  };
  const win = {
    location: { search },
    matchMedia: () => ({ matches: prefersDark }),
  };
  const context = vm.createContext({
    window: win,
    document: doc,
    localStorage: storage,
    URLSearchParams,
  });
  const code = readText(fileURLToPath(HWP_THEME_INIT_JS));
  vm.runInContext(code, context, { filename: fileURLToPath(HWP_THEME_INIT_JS) });
  return { rootEl, metas };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function baseShellCommands(overrides = {}) {
  const calls = [];
  const names = [
    "open_document_window", "open_file_in_new_window", "take_pending_open", "report_window_state",
    "close_current_window", "list_recent_documents", "clear_recent_documents", "open_recent_document",
    "report_menu_state", "end_close_prompt", "ack_close_prompt", "confirm_close", "quit_app", "abandon_tracked_open",
  ];
  const commands = {};
  for (const name of names) {
    commands[name] = (args) => {
      calls.push({ name, args });
      return overrides[name] ? overrides[name](args) : null;
    };
  }
  return { commands, calls };
}

test("theme.js keeps unmanaged hosts without location.search untouched", () => {
  const storage = createMemoryStorage();
  storage.setItem("toolbar-labels", "hidden");
  storage.setItem("consorsoffice.doc-options", JSON.stringify({ showStartScreen: false, officeBackground: "clouds" }));
  const { rootEl, api } = loadThemeInEnv({ search: undefined, localStorage: storage });
  assert.equal(rootEl.dataset.bootPending, undefined);
  assert.equal(rootEl.dataset.bootKind, undefined);
  assert.equal(rootEl.dataset.bootModule, undefined);
  assert.equal(rootEl.dataset.bootFlavor, undefined);
  assert.equal(rootEl.dataset.toolbarLabels, undefined);
  assert.equal(rootEl.dataset.eoOfficeBackground, undefined);
  assert.equal(typeof api.finishBoot, "function");
});

test("theme.js stamps pre-paint boot attributes for all launch modes, Pages flavor, and finishBoot() clears them", () => {
  const startCase = loadThemeInEnv({ search: "?module=START&win=main" });
  assert.equal(startCase.rootEl.dataset.bootPending, "true");
  assert.equal(startCase.rootEl.dataset.bootKind, "start");
  assert.equal(startCase.rootEl.dataset.bootModule, "START");
  assert.equal(startCase.rootEl.dataset.bootFlavor, undefined);

  const emptySearch = loadThemeInEnv({ search: "" });
  assert.equal(emptySearch.rootEl.dataset.bootPending, "true");
  assert.equal(emptySearch.rootEl.dataset.bootKind, "start");
  assert.equal(emptySearch.rootEl.dataset.bootModule, "START");

  const badMod = loadThemeInEnv({ search: "?module=EVIL&win=w1" });
  assert.equal(badMod.rootEl.dataset.bootKind, "start");
  assert.equal(badMod.rootEl.dataset.bootModule, "START");

  for (const mod of ["DOC", "HWP", "SHEET", "SLIDE", "BASE", "BOARD", "PDF", "CONV"]) {
    const res = loadThemeInEnv({ search: `?module=${mod.toLowerCase()}&win=w-${mod}` });
    assert.equal(res.rootEl.dataset.bootPending, "true", mod);
    assert.equal(res.rootEl.dataset.bootKind, "document", mod);
    assert.equal(res.rootEl.dataset.bootModule, mod, mod);
    assert.equal(res.rootEl.dataset.bootFlavor, undefined, mod);
  }

  const pages = loadThemeInEnv({ search: "?module=DOC&flavor=pages&win=w-pages" });
  assert.equal(pages.rootEl.dataset.bootPending, "true");
  assert.equal(pages.rootEl.dataset.bootKind, "document");
  assert.equal(pages.rootEl.dataset.bootModule, "DOC");
  assert.equal(pages.rootEl.dataset.bootFlavor, "pages");

  const sheetPages = loadThemeInEnv({ search: "?module=SHEET&flavor=pages&win=w-sp" });
  assert.equal(sheetPages.rootEl.dataset.bootModule, "SHEET");
  assert.equal(sheetPages.rootEl.dataset.bootFlavor, undefined);

  pages.api.finishBoot();
  assert.equal(pages.rootEl.dataset.bootPending, undefined);
  assert.equal(pages.rootEl.dataset.bootKind, undefined);
  assert.equal(pages.rootEl.dataset.bootModule, undefined);
  assert.equal(pages.rootEl.dataset.bootFlavor, undefined);
  // Idempotent second call.
  pages.api.finishBoot();
  assert.equal(pages.rootEl.dataset.bootPending, undefined);
});

test("theme.js resolves showStartScreen=false precedence (DOC > SHEET > SLIDE) and pre-applies safe UI prefs", () => {
  const slideOnly = createMemoryStorage();
  slideOnly.setItem("consorsoffice.slide-options", JSON.stringify({ showStartScreen: false }));
  const r1 = loadThemeInEnv({ search: "?module=START&win=main", localStorage: slideOnly });
  assert.equal(r1.rootEl.dataset.bootKind, "document");
  assert.equal(r1.rootEl.dataset.bootModule, "SLIDE");

  const sheetAndSlide = createMemoryStorage();
  sheetAndSlide.setItem("consorsoffice.sheet-options", JSON.stringify({ showStartScreen: false }));
  sheetAndSlide.setItem("consorsoffice.slide-options", JSON.stringify({ showStartScreen: false }));
  const r2 = loadThemeInEnv({ search: "?module=START&win=main", localStorage: sheetAndSlide });
  assert.equal(r2.rootEl.dataset.bootKind, "document");
  assert.equal(r2.rootEl.dataset.bootModule, "SHEET");

  const allThree = createMemoryStorage();
  allThree.setItem("consorsoffice.doc-options", JSON.stringify({ showStartScreen: false, officeBackground: "clouds" }));
  allThree.setItem("consorsoffice.sheet-options", JSON.stringify({ showStartScreen: false }));
  allThree.setItem("consorsoffice.slide-options", JSON.stringify({ showStartScreen: false }));
  allThree.setItem("toolbar-labels", "hidden");
  const r3 = loadThemeInEnv({ search: "?module=START&win=main", localStorage: allThree });
  assert.equal(r3.rootEl.dataset.bootKind, "document");
  assert.equal(r3.rootEl.dataset.bootModule, "DOC");
  assert.equal(r3.rootEl.dataset.toolbarLabels, "hidden");
  assert.equal(r3.rootEl.dataset.eoOfficeBackground, "clouds");

  // Malicious / corrupt localStorage fails closed.
  const corrupt = createMemoryStorage();
  corrupt.setItem("consorsoffice.doc-options", "{not-json");
  corrupt.setItem("consorsoffice.sheet-options", JSON.stringify({ showStartScreen: "false" }));
  corrupt.setItem("consorsoffice.slide-options", "x".repeat(70000));
  corrupt.setItem("toolbar-labels", "shown");
  const r4 = loadThemeInEnv({ search: "?module=START&win=main", localStorage: corrupt });
  assert.equal(r4.rootEl.dataset.bootKind, "start");
  assert.equal(r4.rootEl.dataset.bootModule, "START");
  assert.equal(r4.rootEl.dataset.toolbarLabels, undefined);
  assert.equal(r4.rootEl.dataset.eoOfficeBackground, undefined);

  const unsafeBg = createMemoryStorage();
  unsafeBg.setItem("consorsoffice.doc-options", JSON.stringify({ officeBackground: "clouds; color: red" }));
  const r5 = loadThemeInEnv({ search: "?module=DOC&win=w1", localStorage: unsafeBg });
  assert.equal(r5.rootEl.dataset.eoOfficeBackground, undefined);
});

test("shell.css and home.css contain token-only pre-paint boot guard rules and preserve existing contracts", () => {
  const shellCss = readText(fileURLToPath(SHELL_CSS));
  const homeCss = readText(fileURLToPath(HOME_CSS));
  assert.match(shellCss, /:root\[data-boot-pending="true"\] \.app-shell\s*\{\s*background:\s*var\(--ui-bg\);\s*\}/);
  assert.match(shellCss, /:root\[data-boot-pending="true"\] \.app-shell > \*\s*\{\s*visibility:\s*hidden;\s*\}/);
  assert.match(homeCss, /:root\[data-boot-pending="true"\]\[data-boot-kind="start"\] \.app-shell\s*\{\s*background:\s*var\(--home-canvas-bg\);\s*\}/);
  assert.match(homeCss, /:root\[data-boot-pending="true"\]\[data-boot-kind="start"\] \.app-shell > :not\(#home-screen\):not\(#menu-bar\):not\(#status-bar\)\s*\{\s*display:\s*none;\s*\}/);
  assert.match(homeCss, /\[data-window-kind="start"\] > :not\(#home-screen\):not\(#menu-bar\):not\(#status-bar\) \{ display: none; \}/);
});

test("START launch never flashes DOC ribbon chrome, clears bootPending, starts recents before bootstrap, and skips redundant setupRibbonChrome", async () => {
  const bootstrapGate = deferred();
  const ribbonApplies = [];
  const shell = baseShellCommands({
    list_recent_documents: () => [{ id: "r1", name: "보고서.docx", kind: "DOC" }],
  });

  const harness = await createWorkspaceHarness({
    search: "?module=START&win=main",
    shellCommands: shell.commands,
    testIpc: async (cmd) => {
      if (cmd === "get_workspace_bootstrap") return await bootstrapGate.promise;
      return {};
    },
    hostEnvExtras: {},
  });

  // While bootstrap is still pending, START screen is already mounted, bootPending is already cleared,
  // and recents IPC already ran and populated #home-screen without waiting for bootstrap.
  assert.equal(harness.document.documentElement.dataset.bootPending, undefined);
  assert.equal(harness.document.getElementById("app").dataset.windowKind, "start");
  assert.equal(harness.document.getElementById("app").dataset.eoRibbonChrome, undefined);
  assert.ok(shell.calls.some((c) => c.name === "list_recent_documents"), "START kicks off recents before bootstrap finishes");
  assert.equal(harness.document.querySelectorAll("#home-screen .home-recent-card[data-recent-id]").length, 1);

  // Instrument ribbonChrome.apply to verify setupRibbonChrome does not redundantly re-run applyModuleContext on start screen.
  const ribbonChrome = harness.host.__CONSORSOFFICE_RIBBON_CHROME__;
  const origApply = ribbonChrome.apply;
  ribbonChrome.apply = (mod) => {
    ribbonApplies.push(mod);
    return origApply(mod);
  };
  bootstrapGate.resolve({ appVersion: "0.4.0", platform: "darwin", sheetSessions: false, openTabs: [] });
  await flushAsyncTurns(10);
  assert.deepEqual(ribbonApplies, [], "setupRibbonChrome skips redundant applyModuleContext on start screen");
  assert.equal(harness.document.getElementById("app").dataset.windowKind, "start");
  assert.equal(harness.document.getElementById("app").dataset.eoRibbonChrome, undefined);
});

test("theme.js schedules a fail-safe timer that clears bootPending if init never calls finishBoot", () => {
  const scheduled = [];
  const cleared = [];
  let nextId = 1;
  const { rootEl, api } = loadThemeInEnv({
    search: "?module=BASE&win=w-hang",
    extraEnv: {
      setTimeout: (fn, ms) => {
        const id = nextId++;
        scheduled.push({ id, fn, ms });
        return id;
      },
      clearTimeout: (id) => {
        cleared.push(id);
      },
    },
  });
  assert.equal(rootEl.dataset.bootPending, "true");
  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0].ms, 1500);
  // Simulate timeout firing when app.js or a lazy chunk hangs.
  scheduled[0].fn();
  assert.equal(rootEl.dataset.bootPending, undefined);
  assert.deepEqual(cleared, [scheduled[0].id]);

  // Normal boot cancels the timer on finishBoot().
  const scheduled2 = [];
  const cleared2 = [];
  const res2 = loadThemeInEnv({
    search: "?module=START&win=main",
    extraEnv: {
      setTimeout: (fn, ms) => {
        const id = nextId++;
        scheduled2.push({ id, fn, ms });
        return id;
      },
      clearTimeout: (id) => {
        cleared2.push(id);
      },
    },
  });
  res2.api.finishBoot();
  assert.equal(res2.rootEl.dataset.bootPending, undefined);
  assert.deepEqual(cleared2, [scheduled2[0].id]);
  assert.equal(typeof api.finishBoot, "function");
});

test("app.js initWorkspace does not apply plain DOC context before switching to SHEET or START", async () => {
  const shell = baseShellCommands();
  const hStart = await createWorkspaceHarness({
    search: "?module=START&win=main",
    shellCommands: shell.commands,
  });
  assert.equal(hStart.document.documentElement.dataset.bootPending, undefined);
  assert.equal(hStart.document.getElementById("app").dataset.windowKind, "start");
  assert.equal(hStart.document.getElementById("app").dataset.eoRibbonChrome, undefined);

  const hSheet = await createWorkspaceHarness({ search: "?module=SHEET&win=w-sheet", shellCommands: shell.commands });
  assert.equal(hSheet.document.documentElement.dataset.bootPending, undefined);
  assert.equal(hSheet.document.getElementById("app").dataset.module, "SHEET");
  assert.equal(hSheet.document.getElementById("pane-sheet").hidden, false);
  assert.equal(hSheet.document.getElementById("pane-doc").hidden, true);

  const hPages = await createWorkspaceHarness({ search: "?module=DOC&flavor=pages&win=w-pages", shellCommands: shell.commands });
  assert.equal(hPages.document.documentElement.dataset.bootPending, undefined);
  assert.equal(hPages.document.getElementById("app").dataset.docFlavor, "pages");
  assert.equal(hPages.document.getElementById("pages-inspector").hidden, false);

  // Verify app.js invokes windowBridge.applyLaunch before any workspaceSession.applyModuleContext call.
  const appSrc = readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/app.js", import.meta.url)));
  const initIdx = appSrc.indexOf("async function initWorkspace()");
  const launchIdx = appSrc.indexOf("await windowBridge.applyLaunch(", initIdx);
  const preLaunchSlice = appSrc.slice(initIdx, launchIdx);
  assert.equal(preLaunchSlice.includes("workspaceSession.applyModuleContext("), false, "must not call applyModuleContext before applyLaunch");
});

test("document window loadPending does not block behind slow list_recent_documents IPC", async () => {
  const recentsGate = deferred();
  let pendingTaken = false;
  const shell = baseShellCommands({
    list_recent_documents: () => recentsGate.promise,
    take_pending_open: () => {
      pendingTaken = true;
      return {
        name: "메모.txt",
        base64: Buffer.from("즉시 열기 본문", "utf8").toString("base64"),
      };
    },
  });

  const harness = await createWorkspaceHarness({
    search: "?module=DOC&win=w-doc-pending",
    shellCommands: shell.commands,
  });

  assert.equal(pendingTaken, true, "take_pending_open executed without waiting for list_recent_documents");
  assert.match(harness.document.getElementById("doc-editor").textContent, /즉시 열기 본문/);
  assert.equal(harness.document.documentElement.dataset.bootPending, undefined);

  recentsGate.resolve([]);
  await flushAsyncTurns(6);
});

test("finishBoot() still clears bootPending in finally even when boot setup/launch throws", async () => {
  const shell = baseShellCommands();
  let observedPendingBeforeThrow = null;
  const harness = await createWorkspaceHarness({
    search: "?module=START&win=w-boot-fail",
    shellCommands: shell.commands,
    hostEnvExtras: {
      ResizeObserver: class {
        observe(el) {
          if (el?.classList?.contains?.("slide-main-col")) {
            observedPendingBeforeThrow = el.ownerDocument?.documentElement?.dataset?.bootPending ?? null;
            throw new Error("simulated boot crash");
          }
        }
      },
    },
  });
  // Before the crash inside initWorkspace(), bootPending was stamped "true" by theme.js;
  // after the crash, finally MUST have called finishBoot() to clear all boot attributes (Fail-Closed).
  assert.equal(observedPendingBeforeThrow, "true");
  assert.equal(harness.document.documentElement.dataset.bootPending, undefined);
  assert.equal(harness.document.documentElement.dataset.bootKind, undefined);
  assert.equal(harness.document.documentElement.dataset.bootModule, undefined);
  assert.equal(harness.document.documentElement.dataset.bootFlavor, undefined);
});

test("ribbon-history hides #pane-doc before awaiting BASE/BOARD lazy chunk and restores on chunk error", async () => {
  const harness = await createWorkspaceHarness();
  const docPane = harness.document.getElementById("pane-doc");
  const basePane = harness.document.getElementById("pane-base");
  assert.equal(docPane.hidden, false);
  assert.equal(basePane.hidden, true);

  const host = harness.host.__CONSORSOFFICE_BASE_BOARD_HOST__;
  const origEnsureLoaded = host.ensureLoaded;
  const gate = deferred();
  let docHiddenWhileLoading = null;
  host.ensureLoaded = async () => {
    docHiddenWhileLoading = docPane.hidden;
    await gate.promise;
    return origEnsureLoaded();
  };

  const pendingSwitch = harness.host.__CONSORSOFFICE_ACTIVATE_MODULE__("BASE");
  await flushAsyncTurns(4);
  assert.equal(docHiddenWhileLoading, true, "#pane-doc must be hidden before awaiting ensureLoaded()");
  assert.equal(docPane.hidden, true);

  gate.resolve();
  await pendingSwitch;
  assert.equal(docPane.hidden, true);
  assert.equal(basePane.hidden, false);

  // Switch back to DOC, then simulate a chunk load rejection for BOARD: #pane-doc must be restored.
  await harness.host.__CONSORSOFFICE_ACTIVATE_MODULE__("DOC");
  assert.equal(docPane.hidden, false);
  host.ensureLoaded = async () => {
    assert.equal(docPane.hidden, true, "#pane-doc hidden while BOARD chunk is loading");
    throw new Error("chunk load failed");
  };
  await assert.rejects(() => harness.host.__CONSORSOFFICE_ACTIVATE_MODULE__("BOARD"), /chunk load failed/);
  assert.equal(docPane.hidden, false, "#pane-doc restored when lazy chunk fails");
});

test("apps/hwp-studio/static/theme-init.js prioritizes ?theme= query over localStorage and OS prefers-color-scheme", () => {
  const qDark = runHwpThemeInit({
    search: "?theme=dark",
    stored: { theme: { mode: "light", skin: "flat" } },
    prefersDark: false,
  });
  assert.equal(qDark.rootEl.dataset.themeMode, "dark");
  assert.equal(qDark.rootEl.dataset.themeEffective, "dark");
  assert.equal(qDark.rootEl.style.colorScheme, "only dark");
  assert.equal(qDark.rootEl.dataset.themeSkin, "flat");
  assert.equal(qDark.metas.get("theme-color")?.content, "#2b3037");

  const qLight = runHwpThemeInit({
    search: "?shellKeys=Cmd%2BS&theme=light&toolbarLabels=hidden",
    stored: { theme: { mode: "dark" } },
    prefersDark: true,
  });
  assert.equal(qLight.rootEl.dataset.themeMode, "light");
  assert.equal(qLight.rootEl.dataset.themeEffective, "light");
  assert.equal(qLight.rootEl.style.colorScheme, "only light");
  assert.equal(qLight.metas.get("theme-color")?.content, "#f5f5f5");

  const qSandbox = runHwpThemeInit({
    search: "?theme=dark",
    throwStorage: true,
    prefersDark: false,
  });
  assert.equal(qSandbox.rootEl.dataset.themeMode, "dark");
  assert.equal(qSandbox.rootEl.dataset.themeEffective, "dark");

  const qSystem = runHwpThemeInit({
    search: "?theme=system",
    stored: { theme: { mode: "light" } },
    prefersDark: true,
  });
  assert.equal(qSystem.rootEl.dataset.themeMode, "system");
  assert.equal(qSystem.rootEl.dataset.themeEffective, "dark");

  const fallbackStored = runHwpThemeInit({
    search: "?theme=invalid",
    stored: { theme: { mode: "dark", skin: "oldschool" } },
    prefersDark: false,
  });
  assert.equal(fallbackStored.rootEl.dataset.themeMode, "dark");
  assert.equal(fallbackStored.rootEl.dataset.themeEffective, "dark");
  assert.equal(fallbackStored.rootEl.dataset.themeSkin, "oldschool");
});
