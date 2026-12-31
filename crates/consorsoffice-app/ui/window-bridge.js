(function (host) {
  "use strict";

  // Per-document windows (PD-088). Every window hosts exactly one document, the converter, or the
  // start screen, chosen by its launch parameters (`?module=DOC|HWP|SHEET|SLIDE|PDF|CONV|START` and a
  // window id `win`). In the desktop shell the Rust side creates windows, shows the native open
  // dialog, reads files and tracks paths; this page only ever sees display names, kinds and bytes.
  // In the developer-only `--serve` mode the same model is emulated with `window.open`.

  const MODULES = Object.freeze(["DOC", "HWP", "SHEET", "SLIDE", "BASE", "BOARD", "PDF", "CONV"]);
  const PAGES_KIND = "PAGES";
  const NEW_KINDS = Object.freeze([...MODULES, PAGES_KIND]);
  const START = "START";
  const APP_TITLE = "ConsorsOffice";
  const UNTITLED = "제목 없음";
  const DIRTY_MARK = "● ";
  const CLOSE_CHOICES = Object.freeze(["save", "discard", "cancel"]);
  const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
  const EXTENSION_KINDS = Object.freeze({
    DOC: ["docx", "dotx", "doc", "odt", "rtf", "md", "markdown", "txt"],
    PAGES: ["pages", "template"],
    HWP: ["hwp", "hwpx", "hwt", "hwtx"],
    SHEET: ["xlsx", "xls", "ods", "csv", "tsv"],
    SLIDE: ["pptx", "ppt", "ppsx", "odp"],
    BASE: ["eobase"],
    BOARD: ["eoboard"],
    PDF: ["pdf"],
  });
  // Smoke step the second window reports once it has loaded (`smoke_steps.rs`).
  const SMOKE_WINDOW_STEP = "window_loaded";
  const POPUP_FEATURES = "popup=yes,width=1280,height=860";

  function kindForFileName(name) {
    const m = /\.([A-Za-z0-9]+)$/.exec(String(name || ""));
    const ext = m ? m[1].toLowerCase() : "";
    return Object.keys(EXTENSION_KINDS).find((kind) => EXTENSION_KINDS[kind].includes(ext)) || null;
  }

  function parseLaunch(search) {
    const params = new URLSearchParams(String(search || ""));
    const raw = String(params.get("module") || "").toUpperCase();
    const windowId = String(params.get("win") || "");
    const handoff = String(params.get("handoff") || "");
    const flavor = String(params.get("flavor") || "").toLowerCase();
    const recover = String(params.get("recover") || "");
    const shared = String(params.get("shared") || "");
    const parsed = {
      module: MODULES.includes(raw) || raw === START ? raw : null,
      windowId: ID_PATTERN.test(windowId) ? windowId : "",
      handoff: ID_PATTERN.test(handoff) ? handoff : "",
      flavor: flavor === "pages" ? "pages" : "",
      recover: ID_PATTERN.test(recover) ? recover : "",
    };
    if (ID_PATTERN.test(shared)) parsed.shared = shared;
    return parsed;
  }

  function formatWindowTitle(name, dirty, viewIndex = 0) {
    const shown = String(name || "").trim() || UNTITLED;
    const suffix = Number.isInteger(viewIndex) && viewIndex > 0 ? ":" + viewIndex : "";
    return (dirty ? DIRTY_MARK : "") + shown + suffix + " — " + APP_TITLE;
  }

  function baseName(raw) {
    return String(raw || "").split(/[\\/]/).pop().trim();
  }

  let fallbackIdCounter = 0;

  function randomId(env) {
    const c = env.crypto;
    if (c && typeof c.randomUUID === "function") return "w" + c.randomUUID().replaceAll("-", "").slice(0, 16);
    if (c && typeof c.getRandomValues === "function") {
      const bytes = c.getRandomValues(new Uint8Array(8));
      return "w" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    }
    fallbackIdCounter += 1;
    return "w" + Date.now().toString(36) + fallbackIdCounter.toString(36);
  }

  function isRecentEntry(item) {
    return Boolean(item) && ID_PATTERN.test(String(item.id)) && typeof item.name === "string" &&
      item.name !== "" && NEW_KINDS.includes(item.kind);
  }

  function popupUrl(kind, id, handoff, recover, shared) {
    const base = kind === PAGES_KIND
      ? "?module=DOC&flavor=pages&win=" + id
      : "?module=" + kind + "&win=" + id;
    return (
      base +
      (handoff ? "&handoff=" + handoff : "") +
      (recover ? "&recover=" + recover : "") +
      (shared ? "&shared=" + shared : "")
    );
  }

  function createWindowBridge(deps) {
    const { document } = deps;
    const env = deps.env || host;
    const desktop = deps.desktopBridge;
    const search = env.location && typeof env.location.search === "string" ? env.location.search : null;
    // A host without a query string (unit-test hosts) behaves as one unmanaged document window.
    const managed = search !== null;
    const launch = managed ? parseLaunch(search) : { module: null, windowId: "", handoff: "", flavor: "", recover: "", shared: "" };
    const module = launch.module || (managed ? START : "DOC");
    const isStart = module === START;
    const handoffs = new Map();
    // Document names (opened or saved file names) per module; a managed window only ever has its own.
    let titles = {};
    let dirty = false;
    let sharedViewIndex = 0;
    let sharedPeerCount = 0;
    let lastReported = "";
    let closePrompt = null;

    // Window commands exist only for managed windows; an unmanaged host never calls them.
    const desktopAvailable = () => managed && Boolean(desktop?.isAvailable());
    const popupAvailable = () => {
      const proto = env.location?.protocol;
      return managed && (proto === "http:" || proto === "https:") && typeof env.open === "function";
    };
    const canSpawnWindows = () => managed && (desktopAvailable() || popupAvailable());
    const shell = (key, args) => desktop.windowCommand(key, args);

    function feedback(message) {
      if (typeof deps.setFeedback === "function") deps.setFeedback(message);
    }

    function closeMenus() {
      host.__CONSORSOFFICE_CLOSE_MENUS__(document);
    }

    // ---- title and state -------------------------------------------------------------------

    const activeKind = () => (typeof deps.getActiveModule === "function" ? deps.getActiveModule() : module);
    const documentWindowKind = () => {
      const kind = activeKind();
      if (kind === "DOC" && (launch.flavor === "pages" || document.getElementById("doc-editor")?.dataset?.eoDocFlavor === "pages")) {
        return PAGES_KIND;
      }
      return kind;
    };

    // Managed windows name an unsaved document "제목 없음"; the unmanaged single-page host keeps
    // the older fallback so saved files still get their module-specific default name.
    function getDocumentName(mod) {
      const key = mod === PAGES_KIND ? "DOC" : (mod || activeKind());
      return titles[key] || (managed ? UNTITLED : "");
    }

    function activeSharedViewIndex(mod) {
      const target = mod || activeKind();
      return (target === "DOC" || target === PAGES_KIND || target === "SHEET" || target === "SLIDE" || target === "HWP" || target === "BASE" || target === "BOARD" || target === "PDF") && sharedPeerCount > 0 && sharedViewIndex > 0 ? sharedViewIndex : 0;
    }

    function getDisplayDocumentName(mod) {
      const base = getDocumentName(mod);
      const idx = activeSharedViewIndex(mod);
      if (!idx) return base;
      return (base || UNTITLED) + ":" + idx;
    }

    function setSharedViewState(state = {}) {
      const nextIndex = Number.isInteger(state.viewIndex) && state.viewIndex > 0 ? state.viewIndex : 0;
      const nextPeers = Number.isInteger(state.peerCount) && state.peerCount > 0 ? state.peerCount : 0;
      if (sharedViewIndex === nextIndex && sharedPeerCount === nextPeers) return;
      sharedViewIndex = nextIndex;
      sharedPeerCount = nextPeers;
      refresh();
      deps.onSharedViewChanged?.();
    }

    function refresh() {
      const name = getDocumentName() || UNTITLED;
      const viewIdx = activeSharedViewIndex();
      document.title = isStart ? APP_TITLE : formatWindowTitle(name, dirty, viewIdx);
      host.__CONSORSOFFICE_RIBBON_CHROME__?.syncTitle?.();
      if (isStart || !desktopAvailable()) return;
      const key = JSON.stringify([name, dirty]);
      if (key === lastReported) return;
      lastReported = key;
      void shell("reportWindowState", { name, dirty }).catch(() => {
        lastReported = "";
      });
    }

    function setDocumentName(next, mod) {
      const cleaned = baseName(next);
      const key = mod === PAGES_KIND ? "DOC" : (mod || activeKind());
      titles = { ...titles, [key]: cleaned };
      if (!cleaned) delete titles[key];
      refresh();
    }

    // Undo/redo and restored sessions carry the names with the rest of the document state.
    const getTitles = () => ({ ...titles });
    function applyTitles(next) {
      if (!next || typeof next !== "object") return;
      titles = {};
      for (const [mod, title] of Object.entries(next)) {
        if (typeof title === "string" && title) titles[mod] = baseName(title);
      }
      refresh();
    }

    function setDirty(next) {
      dirty = Boolean(next);
      refresh();
    }

    // ---- spawning windows ------------------------------------------------------------------

    function openPopup(kind, handoff, recover, shared) {
      const id = randomId(env);
      env.open(popupUrl(kind, id, handoff, recover, shared), "eo-" + id, POPUP_FEATURES);
    }

    // The home hub window stays open while documents open in their own windows (PD-1164).
    async function newDocument(kind, recoverId) {
      const wanted = String(kind || "").toUpperCase();
      if (!NEW_KINDS.includes(wanted)) throw new Error("알 수 없는 문서 종류입니다: " + kind);
      const recover = ID_PATTERN.test(String(recoverId || "")) ? String(recoverId) : "";
      if (desktopAvailable()) {
        await shell("openDocumentWindow", recover ? { kind: wanted, recover } : { kind: wanted });
        return true;
      }
      if (popupAvailable()) {
        openPopup(wanted, "", recover);
        return true;
      }
      return false;
    }

    // Opens a second window on the same document: `createRecord(id)` stores the initial handoff
    // snapshot under `id`, and when `options.sharedGroup` is present (PD-1130) both windows join
    // the live shared buffer instead of diverging as independent copies.
    async function duplicateDocument(createRecord, options = {}) {
      if (!canSpawnWindows()) return false;
      const kind = documentWindowKind();
      if (!NEW_KINDS.includes(kind)) return false;
      const id = randomId(env);
      const sharedGroup = ID_PATTERN.test(String(options?.sharedGroup || "")) ? String(options.sharedGroup) : "";
      const saved = await Promise.resolve(typeof createRecord === "function" ? createRecord(id) : false).catch(() => false);
      if (!saved) return false;
      if (desktopAvailable()) {
        await shell("openDocumentWindow", sharedGroup ? { kind, recover: id, sharedGroup } : { kind, recover: id });
      } else {
        openPopup(kind, "", id, sharedGroup);
      }
      return true;
    }

    // `tile` (모두 정렬) or `side-by-side` (나란히 보기); `windowIds` narrows the move to selected
    // windows from `[창 목록]` (PD-1152). Returns how many document windows moved.
    async function arrangeDocumentWindows(mode, windowIds) {
      if (!desktopAvailable()) return 0;
      const ids = Array.isArray(windowIds)
        ? Array.from(new Set(windowIds.map((id) => String(id || "").trim()).filter((id) => ID_PATTERN.test(id))))
        : [];
      const args = ids.length > 0 ? { mode: String(mode || ""), windowIds: ids } : { mode: String(mode || "") };
      const count = await shell("arrangeDocumentWindows", args);
      return Number.isInteger(count) && count > 0 ? count : 0;
    }

    async function listDocumentWindows() {
      if (!desktopAvailable()) {
        const sharedEntries = typeof deps.listSharedWindows === "function" ? deps.listSharedWindows() : [];
        if (Array.isArray(sharedEntries) && sharedEntries.length > 1) return sharedEntries;
        return [{ id: launch.windowId || "current", title: getDisplayDocumentName() || UNTITLED, active: true, path: "" }];
      }
      const rows = await shell("listDocumentWindows", {});
      if (!Array.isArray(rows)) return [];
      // `path` is display-only for `[창 목록]` (PD-088 amendment, PD-1152): never used to open, save
      // or command a file. Malformed values are dropped rather than shown.
      const displayPath = (value) =>
        typeof value === "string" && value.length <= 4096 && !/[\u0000-\u001f\u007f]/.test(value) ? value : "";
      return rows
        .filter((r) => r && ID_PATTERN.test(String(r.id || "")) && typeof r.title === "string")
        .map((r) => ({
          id: String(r.id),
          title: String(r.title).trim() || UNTITLED,
          active: r.active === true,
          path: displayPath(r.path),
        }));
    }

    // Runs the ordinary save flow in the selected windows, one at a time (PD-1152). The page only
    // sends opaque window ids and receives `{ id, saved }` rows; no path crosses the bridge.
    async function saveDocumentWindows(windowIds) {
      if (!desktopAvailable()) return [];
      const ids = Array.from(windowIds || []).map((id) => String(id || "").trim()).filter((id) => ID_PATTERN.test(id));
      if (ids.length === 0) return [];
      const rows = await shell("saveDocumentWindows", { windowIds: ids });
      if (!Array.isArray(rows)) return [];
      return rows
        .filter((r) => r && ID_PATTERN.test(String(r.id || "")))
        .map((r) => ({ id: String(r.id), saved: r.saved === true }));
    }

    async function reportWindowSaveResult(token, saved) {
      const value = String(token || "").trim();
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(value)) return false;
      if (!desktopAvailable()) return false;
      return (await shell("reportWindowSaveResult", { token: value, saved: saved === true })) === true;
    }

    async function focusDocumentWindow(windowId) {
      const id = String(windowId || "").trim();
      if (!ID_PATTERN.test(id)) return false;
      if (!desktopAvailable()) return id === (launch.windowId || "current");
      return (await shell("focusDocumentWindow", { windowId: id })) === true;
    }

    async function spawnWithFile(file) {
      const fileName = baseName(file?.name);
      const kind = kindForFileName(fileName);
      if (!kind) throw new Error("지원하지 않는 파일 형식입니다 (" + (fileName || "이름 없음") + ")");
      const bytes = new Uint8Array(await file.arrayBuffer());
      const handoff = randomId(env);
      handoffs.set(handoff, { name: fileName, bytes });
      openPopup(kind, handoff);
    }

    function handlePickedFile(input, resolve, reject) {
      const file = input.files?.[0];
      if (!file) {
        resolve({ status: "cancelled" });
        return;
      }
      spawnWithFile(file).then(() => resolve({ status: "opened" }), reject);
    }

    function pickFileForPopup() {
      return new Promise((resolve, reject) => {
        const input = document.createElement("input");
        input.type = "file";
        input.addEventListener("change", () => handlePickedFile(input, resolve, reject));
        input.click();
      });
    }

    async function openFile() {
      if (desktopAvailable()) return shell("openFileInNewWindow", {});
      if (popupAvailable()) return pickFileForPopup();
      return null;
    }

    async function openRecent(id) {
      if (!desktopAvailable()) return null;
      const key = String(id);
      const res = await shell("openRecentDocument", { id: key });
      if (res && (res.status === "opened" || res.status === "focused")) {
        if (home?.undismissRecent) home.undismissRecent(key);
        else host.__CONSORSOFFICE_HOME_UNDISMISS__?.(env, key);
      }
      return res;
    }

    // Serve-mode child windows pick their bytes up from the opener; the desktop shell queues them in Rust.
    async function takePendingOpen() {
      if (desktopAvailable()) {
        const res = await shell("takePendingOpen", {});
        if (!res || typeof res.base64 !== "string" || !res.name) return null;
        // The shared decoder uses the webview's `Uint8Array.fromBase64` when it has one and an
        // unrolled byte loop otherwise (`sheet-utils.js`, loaded before this file).
        const bytes = host.__CONSORSOFFICE_SHEET_UTILS__.base64ToBytes(res.base64);
        const path = typeof res.path === "string" && res.path ? res.path : undefined;
        return { name: baseName(res.name), bytes, base64: res.base64, path };
      }
      const opener = env.opener;
      if (!launch.handoff || !opener || typeof opener.__CONSORSOFFICE_TAKE_HANDOFF__ !== "function") return null;
      return opener.__CONSORSOFFICE_TAKE_HANDOFF__(launch.handoff) || null;
    }

    function takeHandoff(id) {
      const entry = handoffs.get(id);
      handoffs.delete(id);
      return entry || null;
    }

    // ---- recent documents ------------------------------------------------------------------

    function renderRecentButtons(container, entries, className) {
      for (const old of Array.from(container.querySelectorAll("[data-recent-id]"))) old.remove();
      for (const entry of entries) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = className;
        btn.dataset.recentId = entry.id;
        btn.title = entry.name;
        btn.textContent = entry.name;
        if (container.getAttribute("role") === "menu") {
          btn.setAttribute("role", "menuitem");
          btn.tabIndex = -1;
        }
        btn.addEventListener("click", (ev) => {
          if (ev.stopPropagation) ev.stopPropagation();
          closeMenus();
          openRecent(entry.id).catch((err) => feedback("최근 문서 열기 실패: " + (err.message || err)));
        });
        container.appendChild(btn);
      }
    }

    let recentEntries = [];
    let home = null;

    async function refreshRecents() {
      let entries = [];
      if (desktopAvailable()) {
        try {
          const list = await shell("listRecentDocuments", {});
          entries = Array.isArray(list) ? list.filter(isRecentEntry).slice(0, 10) : [];
        } catch {
          entries = [];
        }
      }
      const menuList = document.getElementById("recent-menu-list");
      if (menuList) {
        renderRecentButtons(menuList, entries, "md-item md-recent");
        const empty = document.getElementById("recent-menu-empty");
        if (empty) empty.hidden = entries.length > 0;
      }
      recentEntries = entries;
      for (const id of ["recent-menu-sep", "recent-dialog-open"]) {
        const el = document.getElementById(id);
        if (el) el.hidden = entries.length === 0;
      }
      if (home) home.setRecents(entries);
      return entries;
    }

    // 목록 비우기: the shell forgets the list, then the start screen, menus and editor menu follow.
    async function clearRecents() {
      await shell("clearRecentDocuments", {});
      const entries = await refreshRecents();
      if (typeof deps.onRecentsChanged === "function") await deps.onRecentsChanged(entries);
    }

    // The full list as a dialog (the reference app's recent-documents dialog); a pick opens like a menu item.
    async function chooseRecent() {
      const dialogs = host.__CONSORSOFFICE_RECENT_DIALOG__;
      if (!dialogs) return;
      if (recentEntries.length === 0) {
        if (typeof host.__CONSORSOFFICE_NOTICE__ === "function") host.__CONSORSOFFICE_NOTICE__("최근 문서가 없습니다.");
        return;
      }
      const picked = await dialogs.open(document, recentEntries, { clearRecentDocuments: clearRecents });
      if (picked) await openRecent(picked.id);
    }

    // ---- closing ---------------------------------------------------------------------------

    async function closeWindow() {
      deps.onBeforeCloseWindow?.();
      if (typeof deps.discardStoredState === "function") await Promise.resolve(deps.discardStoredState()).catch(() => {});
      if (desktopAvailable()) await shell("closeCurrentWindow", {});
      else if (typeof env.close === "function") env.close();
      return true;
    }

    // Quits the app: the shell closes the windows one at a time, each through its own close prompt.
    async function requestQuit() {
      if (desktopAvailable()) await shell("quitApp", {});
    }

    // The save prompt is the shell's native dialog (`confirm_close`, PD-136): it names the document
    // itself and answers save / discard / cancel. The page sends no wording and no file name. Any
    // other answer, a refused call included, counts as cancel so a close never discards by accident.
    // Without the shell (the `--serve` preview) the browser's own confirmation stands in.
    async function askCloseChoice() {
      if (!desktopAvailable()) {
        const ok = typeof env.confirm === "function" ? env.confirm("저장하지 않은 변경 사항이 있습니다. 저장하지 않고 닫을까요?") : true;
        return ok ? "discard" : "cancel";
      }
      try {
        const choice = await shell("confirmClose", {});
        return CLOSE_CHOICES.includes(choice) ? choice : "cancel";
      } catch (err) {
        feedback("저장 확인 창을 열지 못했습니다: " + (err?.message || String(err)));
        return "cancel";
      }
    }

    // The window stays open: its next close asks again, and a running "끝내기" (quit from the menu)
    // ends here instead of closing the rest.
    async function keepOpen() {
      if (desktopAvailable()) await shell("endClosePrompt", {}).catch((err) => feedback("닫기 확인을 마치지 못했습니다: " + (err?.message || String(err))));
      return false;
    }

    // Tells the shell the prompt is on its way to the screen. Until it hears this, a second close
    // request (Cmd+W, the close button, Cmd+Q) treats the page as hung and closes the window once
    // the shell's timeout has passed; after it, a second request only brings the window forward.
    function ackPrompt() {
      if (!desktopAvailable()) return;
      shell("ackClosePrompt", {}).catch((err) => feedback("닫기 확인을 알리지 못했습니다: " + (err?.message || String(err))));
    }

    async function runCloseRequest() {
      // A cell still being edited is committed and an edit the autosave has not compared yet is settled first.
      deps.beforeClose?.();
      await deps.settleDirty?.();
      if (!deps.isDirty() || deps.hasSharedPeers?.() === true) return closeWindow();
      ackPrompt();
      const choice = await askCloseChoice();
      if (choice === "cancel") return keepOpen();
      if (choice === "save") {
        let saved;
        try {
          saved = await deps.save();
        } catch {
          saved = false;
        }
        if (saved === false) {
          feedback("저장하지 못해 창을 닫지 않았습니다");
          return keepOpen();
        }
      }
      return closeWindow();
    }

    // One prompt at a time: a second close request while the dialog is open returns the same answer
    // and confirms it to the shell again (the shell may have asked for a prompt this page opened
    // itself, and has not heard about it).
    function requestClose() {
      if (closePrompt) {
        ackPrompt();
        return closePrompt;
      }
      closePrompt = runCloseRequest().finally(() => {
        closePrompt = null;
      });
      return closePrompt;
    }

    // Runs this window's ordinary save flow for `[창 목록]` batch save (PD-1152) and reports only the
    // boolean outcome under the single-use token. A token the shell did not issue is refused before
    // anything is saved.
    async function runSaveRequest(token) {
      const value = String(token || "").trim();
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(value)) return false;
      let saved = false;
      try {
        await deps.settleDirty?.();
        saved = (await deps.save()) !== false;
      } catch {
        saved = false;
      }
      await reportWindowSaveResult(value, saved).catch(() => false);
      return saved;
    }

    // ---- DOM -------------------------------------------------------------------------------

    function report(promise, label) {
      promise.catch((err) => feedback(label + ": " + (err?.message || String(err))));
    }

    function bindUi() {
      for (const el of document.querySelectorAll("[data-window-new]")) {
        el.addEventListener("click", (ev) => {
          if (ev.stopPropagation) ev.stopPropagation();
          closeMenus();
          report(newDocument(el.dataset.windowNew), "새 문서를 열지 못했습니다");
        });
      }
      for (const el of document.querySelectorAll("[data-window-close]")) {
        el.addEventListener("click", (ev) => {
          if (ev.stopPropagation) ev.stopPropagation();
          closeMenus();
          report(requestClose(), "창을 닫지 못했습니다");
        });
      }
      for (const el of document.querySelectorAll("[data-recent-dialog-open]")) {
        el.addEventListener("click", (ev) => {
          if (ev.stopPropagation) ev.stopPropagation();
          closeMenus();
          report(chooseRecent(), "최근 문서를 열지 못했습니다");
        });
      }
      env.__CONSORSOFFICE_CLOSE_REQUEST__ = managed ? () => requestClose() : undefined;
      env.__CONSORSOFFICE_SAVE_REQUEST__ = managed ? (token) => runSaveRequest(token) : undefined;
      if (env.__CONSORSOFFICE_TAKE_HANDOFF__ === undefined) env.__CONSORSOFFICE_TAKE_HANDOFF__ = takeHandoff;
    }

    // Menu, start screen and Ctrl+O open files in a NEW window (returns whether the bridge handled it).
    function requestOpenFile() {
      if (!canSpawnWindows()) return false;
      openFile().catch((err) => feedback("파일 열기 실패: " + (err?.message || String(err))));
      return true;
    }

    // Picker and drop in the --serve emulation spawn a window too; the desktop shell handles drops in Rust.
    function routeFile(file) {
      if (!canSpawnWindows() || desktopAvailable()) return false;
      spawnWithFile(file).catch((err) => feedback("파일 열기 실패: " + (err?.message || String(err))));
      return true;
    }

    const isSafeSnapshot = (snap) => {
      const fn = host.__CONSORSOFFICE_WORKSPACE_SESSION_UTILS__?.isRestorableSnapshot;
      return typeof fn === "function" ? fn(snap) : true;
    };

    async function refreshRecoveries() {
      let entries = [];
      if (desktopAvailable() && desktop.recovery?.list) {
        try {
          const list = await desktop.recovery.list();
          entries = Array.isArray(list) ? list : [];
        } catch {
          entries = [];
        }
      } else if (managed) {
        const recHelper = host.__CONSORSOFFICE_WORKSPACE_RECOVERY__;
        const storage = env.localStorage;
        if (storage && recHelper) entries = recHelper.listBrowserRecoveries(storage, isSafeSnapshot);
      }
      if (home?.setRecoveries) home.setRecoveries(entries);
      return entries;
    }

    async function discardRecoveryEntry(id) {
      const targetId = String(id || "").trim();
      if (!ID_PATTERN.test(targetId)) return false;
      if (desktopAvailable() && desktop.recovery?.remove) {
        await desktop.recovery.remove(targetId).catch(() => {});
      }
      const recHelper = host.__CONSORSOFFICE_WORKSPACE_RECOVERY__;
      if (env.localStorage && recHelper) recHelper.removeBrowserRecord(env.localStorage, targetId);
      if (isStart) await refreshRecoveries();
      return true;
    }

    async function recoverEntry(entry) {
      const targetId = String(entry?.id || "").trim();
      const wanted = String(entry?.module || "").toUpperCase();
      if (!ID_PATTERN.test(targetId) || !NEW_KINDS.includes(wanted)) {
        feedback("복구 정보가 올바르지 않습니다");
        return false;
      }
      if (desktopAvailable() && desktop.recovery?.load) {
        try {
          const loaded = await desktop.recovery.load(targetId);
          const parsed = loaded && typeof loaded.payloadJson === "string" ? JSON.parse(loaded.payloadJson) : null;
          if (!parsed || parsed.version !== 1 || !isSafeSnapshot(parsed.snapshot)) {
            throw new Error("손상된 복구 파일");
          }
        } catch {
          await discardRecoveryEntry(targetId);
          feedback("복구 데이터가 손상되어 복원할 수 없습니다");
          return false;
        }
        return newDocument(wanted, targetId);
      }
      if (popupAvailable()) {
        const recHelper = host.__CONSORSOFFICE_WORKSPACE_RECOVERY__;
        const parsed = env.localStorage && recHelper ? recHelper.readBrowserRecovery(env.localStorage, targetId) : null;
        if (!parsed || parsed.version !== 1 || !isSafeSnapshot(parsed.snapshot)) {
          await discardRecoveryEntry(targetId);
          feedback("복구 데이터가 손상되어 복원할 수 없습니다");
          return false;
        }
        return newDocument(wanted, targetId);
      }
      return false;
    }

    // A window shows the one module chosen at launch (or the start screen); no module switcher exists.
    // 옵션 ▸ 접근성 ▸ 이 응용 프로그램을 시작할 때 시작 화면 표시 (PD-1136, PD-1147):
    // off skips the start screen into DOC, SHEET, or SLIDE. In the desktop shell that target is a
    // real document window: the placeholder hub never hosts a document (PD-1164).
    async function applyLaunch(activatePane) {
      const skipDoc = host.__CONSORSOFFICE_DOC_OPTIONS__?.showStartScreen?.() === false;
      const skipSheet = host.__CONSORSOFFICE_OFFICE_OPTIONS__?.sheetShowStartScreen?.() === false;
      const skipSlide = host.__CONSORSOFFICE_OFFICE_OPTIONS__?.slideShowStartScreen?.() === false;
      if (isStart && (skipDoc || skipSheet || skipSlide)) {
        const targetMod = skipDoc ? "DOC" : skipSheet ? "SHEET" : "SLIDE";
        if (desktopAvailable()) {
          try {
            await shell("openDocumentWindow", { kind: targetMod });
          } catch (err) {
            feedback("새 문서를 열지 못했습니다: " + (err?.message || String(err)));
            return mountHome();
          }
          const shellEl = document.getElementById("app");
          if (shellEl) shellEl.dataset.windowKind = "start";
          await closeWindow();
          return;
        }
        if (targetMod !== activeKind()) await activatePane(targetMod);
        return;
      }
      if (!isStart) {
        if (launch.flavor === "pages" && module === "DOC") {
          const docEditor = document.getElementById("doc-editor");
          if (docEditor) docEditor.dataset.eoDocFlavor = "pages";
        }
        if (module !== activeKind()) await activatePane(module);
        return;
      }
      mountHome();
    }

    function mountHome() {
      const shellEl = document.getElementById("app");
      if (shellEl) shellEl.dataset.windowKind = "start";
      const create = host.__CONSORSOFFICE_CREATE_HOME_SCREEN__;
      if (!create || home) return;
      home = create({
        document,
        onOpenRecent: (id) => openRecent(id).catch((err) => feedback("최근 문서 열기 실패: " + (err?.message || err))),
        onOpenTemplate: (entry) => {
          const tplApi = host.__CONSORSOFFICE_HOME_TEMPLATES__;
          if (!entry || !entry.kind) return;
          const token = tplApi?.queuePending?.(entry, env);
          newDocument(entry.kind)
            .then((opened) => {
              if (!opened && token) tplApi?.cancelPending?.(token, env);
            })
            .catch((err) => {
              if (token) tplApi?.cancelPending?.(token, env);
              feedback("템플릿으로 새 문서를 열지 못했습니다: " + (err?.message || err));
            });
        },
        onRecover: (entry) => recoverEntry(entry).catch((err) => feedback("문서 복구 실패: " + (err?.message || err))),
        onDiscardRecovery: (id) => discardRecoveryEntry(id).catch(() => {}),
        loadPreview: desktopAvailable() ? (id) => shell("recentPreview", { id }) : null,
        env,
      });
      home.mount(shellEl || document.body);
      home.show();
    }

    // The desktop shell queues the bytes of the file this window was opened for; take them once.
    // `openBytes` resolves `{ ok }`. A file the page could not show (too large for its kind, damaged,
    // a password cancelled) leaves an empty window, and the shell forgets the file: Save from that
    // window must ask where to write, never replace the original. Only that result decides it;
    // `afterShown` (a step for a shown document, such as marking it saved) runs outside of it, so its
    // failure never takes the tracking of an opened file away.
    async function loadPending(openBytes, afterShown) {
      if (isStart) return;
      const pending = await takePendingOpen().catch(() => null);
      if (!pending) {
        const applied = await host.__CONSORSOFFICE_HOME_TEMPLATES__?.applyPending?.({
          document,
          env,
          module,
          flavor: launch.flavor,
        }).catch(() => false);
        if (applied !== true && !launch.recover) host.__CONSORSOFFICE_DOC_STYLES__?.applyTemplateStyles?.(document);
        if (applied === true) await afterShown?.();
        return;
      }
      let opened = false;
      let tracked = false;
      try {
        const outcome = await openBytes(pending.name, pending.bytes, { sourceBase64: pending.base64, path: pending.path });
        opened = outcome?.ok === true;
        // A text-only open (the editor could not show an HWP-family file) rebuilt the document from its text, and
        // a template (`.dotx`/`.template`) opens as a new untitled copy: Save asks where to write, never overwrites.
        tracked = opened && outcome.textOnly !== true && outcome.isTemplate !== true;
      } finally {
        if (!tracked && desktopAvailable()) {
          await shell("abandonTrackedOpen", opened ? { keepRecent: true } : {}).catch(() => {});
        }
      }
      if (opened) await afterShown?.();
    }

    // Long status texts are clipped with an ellipsis; hovering or focusing one shows the full text.
    function bindStatusTooltips() {
      const bar = document.getElementById("status-bar");
      for (const type of ["mouseover", "focusin"]) {
        if (!bar) break;
        bar.addEventListener(type, (ev) => {
          const el = ev.target;
          if (el?.tagName === "SPAN" && el.id && el.textContent) el.setAttribute("title", el.textContent.trim());
        });
      }
    }

    // `ConsorsOffice.exe --smoke`: the first window runs the steps in order (each resolves with its
    // detail text or rejects with the reason), then opens a second window; that window reports that
    // it loaded and closes itself again. Every result goes to the shell as a marker over an
    // ordinary engine call (`smoke.rs` lists the accepted names); the first failure stops the run.
    function reportSmoke(invokeIpc, ok, name, text) {
      const marker = ok ? "CONSORSOFFICE_SMOKE_STEP_OK " : "CONSORSOFFICE_SMOKE_STEP_FAIL ";
      return Promise.resolve(invokeIpc("scrub_pii", marker + name + " " + text)).catch(() => null);
    }

    function failureText(err) {
      return err instanceof Error ? err.message : String(err);
    }

    async function runSmokeStep(invokeIpc, name, run) {
      let detail;
      try {
        detail = String(await run());
      } catch (err) {
        await reportSmoke(invokeIpc, false, name, failureText(err));
        return false;
      }
      await reportSmoke(invokeIpc, true, name, detail);
      return true;
    }

    async function runSmoke({ invokeIpc, steps }) {
      const role = env.__CONSORSOFFICE_SMOKE__;
      if (!role) return;
      if (role === "secondary") {
        await reportSmoke(invokeIpc, true, SMOKE_WINDOW_STEP, module);
        await closeWindow();
        return;
      }
      for (const [name, run] of Object.entries(steps)) {
        if (!(await runSmokeStep(invokeIpc, name, run))) return;
      }
      await newDocument("DOC").catch((err) =>
        reportSmoke(invokeIpc, false, SMOKE_WINDOW_STEP, "두 번째 창: " + failureText(err))
      );
    }

    async function start() {
      bindUi();
      refresh();
      const [recents] = await Promise.all([refreshRecents(), isStart ? refreshRecoveries() : Promise.resolve([])]);
      return recents;
    }

    return {
      launch, module, isStart, isManaged: () => managed, canSpawnWindows, desktopAvailable,
      start, bindUi, refresh, setDocumentName, setDirty, getDocumentName, getDisplayDocumentName, setSharedViewState, getTitles, applyTitles,
      newDocument, duplicateDocument, arrangeDocumentWindows, listDocumentWindows, saveDocumentWindows, reportWindowSaveResult, focusDocumentWindow, openFile, openRecent, spawnWithFile, takePendingOpen, refreshRecents, getRecents: () => recentEntries.slice(), refreshRecoveries, discardRecoveryEntry,
      requestClose, requestQuit, closeWindow, requestOpenFile, chooseRecent, clearRecents, routeFile, applyLaunch, loadPending, bindStatusTooltips, runSmoke,
    };
  }

  host.__CONSORSOFFICE_WINDOW_BRIDGE__ = {
    MODULES, START, UNTITLED, createWindowBridge, parseLaunch, formatWindowTitle, kindForFileName,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
