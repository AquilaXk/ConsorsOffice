(function (host) {
  "use strict";

  // 보기 > 보기 > 읽기 모드 of the word processor window (PD-465, PD-1101), after the reference app's help page on reading documents: the
  // editing tools are hidden, the text runs in columns that fit the window width and is turned a window at a time (the arrow keys, PageUp
  // and PageDown, Space, or the arrows at the two sides), the document cannot be changed, and Esc or 보기 > 문서 편집 goes back. The view's
  // own 도구 menu has 찾기 (reusing #find-dialog in read-only find mode), and its 보기 menu has 문서 편집, 탐색 창 (reusing #outline-dialog),
  // 메모 표시 (reusing #doc-review-pane with mutating buttons hidden/blocked), 열 너비 (좁게, 넓게), 페이지 색 (없음, 세피아, 반전) and
  // 레이아웃 (열 레이아웃, 용지 레이아웃). The paper layout shows the pages as the print layout does, and width and color are grayed out there.
  // Display preferences persist in localStorage["consorsoffice.doc.readingMode"] with strict allowlist validation (fail-closed defaults).
  // Reuse (구현 원칙 3단계): (1) no library; (2) the document is the editor itself, restyled by `shell.css` (`#app[data-doc-reading]`), and
  // 탐색 창 / 메모 표시 / 찾기 reuse the existing #outline-dialog, #doc-review-pane, and #find-dialog controllers; (3) only the column page
  // arithmetic, menu coordination, and reading-mode preference persistence live here.
  const STORAGE_KEY = "consorsoffice.doc.readingMode";
  const LAYOUTS = Object.freeze(["columns", "paper"]);
  const WIDTHS = Object.freeze(["narrow", "wide"]);
  const COLORS = Object.freeze(["none", "sepia", "inverse"]);
  // Space between the columns, in px; `shell.css` reads it as `--reading-gap`.
  const GAP_PX = 48;
  const MAX_PAGES = 100000;
  const TURN_KEYS = Object.freeze({ ArrowRight: 1, PageDown: 1, " ": 1, ArrowLeft: -1, PageUp: -1, Home: -MAX_PAGES, End: MAX_PAGES });
  // The keys with Ctrl, Cmd or Alt the view leaves alone: copy, select all, find and the zoom keys.
  const FREE_MODIFIED_KEYS = new Set(["c", "a", "f", "=", "+", "-", "0"]);
  const MENUS = Object.freeze({
    tools: ["doc-reading-tools-menu", "btn-doc-reading-tools"],
    view: ["doc-reading-view-menu", "btn-doc-reading-menu"],
  });

  function readPrefs() {
    const fallback = { layout: "columns", width: "wide", color: "none", navPaneOpen: false, showComments: false };
    try {
      const raw = host.localStorage?.getItem?.(STORAGE_KEY);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return fallback;
      return {
        layout: LAYOUTS.includes(parsed.layout) ? parsed.layout : "columns",
        width: WIDTHS.includes(parsed.width) ? parsed.width : "wide",
        color: COLORS.includes(parsed.color) ? parsed.color : "none",
        navPaneOpen: parsed.navPaneOpen === true,
        showComments: parsed.showComments === true,
      };
    } catch {
      return fallback;
    }
  }

  function savePrefs(state) {
    try {
      host.localStorage?.setItem?.(STORAGE_KEY, JSON.stringify({
        layout: LAYOUTS.includes(state.layout) ? state.layout : "columns",
        width: WIDTHS.includes(state.width) ? state.width : "wide",
        color: COLORS.includes(state.color) ? state.color : "none",
        navPaneOpen: Boolean(state.navPaneOpen),
        showComments: Boolean(state.showComments),
      }));
    } catch {
      // Ignore unavailable or quota-limited storage.
    }
  }

  // The number of windows the columns fill: the scrolled width plus one gap, in turns of a window plus one gap.
  function pageCount({ scrollWidth, clientWidth, gap }) {
    const turn = clientWidth + gap;
    if (!Number.isFinite(scrollWidth) || !Number.isFinite(turn) || turn <= 0) return 1;
    return Math.min(MAX_PAGES, Math.max(1, Math.ceil((scrollWidth + gap) / turn - 1e-9)));
  }

  // The window the scroll position is nearest to, from 0.
  function pageIndex({ scrollLeft, clientWidth, gap }) {
    const turn = clientWidth + gap;
    return Number.isFinite(scrollLeft) && Number.isFinite(turn) && turn > 0 ? Math.max(0, Math.round(scrollLeft / turn)) : 0;
  }

  // The window after a turn of `delta` windows from `index`, kept within `0..pages - 1`.
  function turnTo({ index, delta, pages }) {
    const last = Math.max(0, pages - 1);
    const from = Number.isFinite(index) ? Math.min(Math.max(0, index), last) : 0;
    return Math.min(Math.max(0, from + (Number.isFinite(delta) ? delta : 0)), last);
  }

  function createDocReadingMode(env) {
    const { document } = env;
    const $ = (id) => document.getElementById(id);
    const prefs = readPrefs();
    const state = {
      open: false,
      layout: prefs.layout,
      width: prefs.width,
      color: prefs.color,
      navPaneOpen: prefs.navPaneOpen,
      showComments: prefs.showComments,
      editable: null,
    };
    let suppressNavClose = false;
    let outlineCloseBound = false;
    let paintFrame = 0;

    const feedback = (text) => {
      const el = $("status-command-feedback");
      if (el) el.textContent = text;
    };
    const app = () => $("app");
    const editor = () => $("doc-editor");
    const metrics = (ed) => ({ scrollWidth: ed.scrollWidth, clientWidth: ed.clientWidth, scrollLeft: ed.scrollLeft, gap: GAP_PX });

    function setMenu(which) {
      for (const [key, [menuId, btnId]] of Object.entries(MENUS)) {
        const on = key === which;
        $(menuId)?.classList.toggle("open", on);
        $(btnId)?.setAttribute("aria-expanded", String(on));
      }
    }

    const openMenuName = () => {
      for (const [key, [menuId]] of Object.entries(MENUS)) {
        if ($(menuId)?.classList.contains("open")) return key;
      }
      return null;
    };

    function syncMenuChecks() {
      const grayed = String(state.layout === "paper");
      for (const item of document.querySelectorAll("[data-doc-reading-act]")) {
        const act = item.dataset.docReadingAct;
        if (act === "nav-pane") {
          item.setAttribute("aria-checked", String(Boolean(state.navPaneOpen)));
          continue;
        }
        if (act === "show-comments") {
          item.setAttribute("aria-checked", String(Boolean(state.showComments)));
          continue;
        }
        const [group, value] = act.split(":");
        if (value === undefined) continue;
        item.setAttribute("aria-checked", String(state[group] === value));
        if (group !== "layout") item.setAttribute("aria-disabled", grayed);
      }
    }

    // The datasets of the app shell are what `shell.css` styles by; the paper layout shows the paper as it is, so the color is none there.
    function apply() {
      const shell = app();
      shell.dataset.docReading = state.layout;
      shell.dataset.docReadingWidth = state.width;
      shell.dataset.docReadingColor = state.layout === "columns" ? state.color : "none";
      if (state.navPaneOpen && $("outline-dialog")?.open) shell.dataset.docReadingNav = "open";
      else delete shell.dataset.docReadingNav;
      syncMenuChecks();
      schedulePaintPages();
    }

    function paintPages() {
      const ed = editor();
      if (!ed) return;
      const columns = state.layout === "columns";
      const m = metrics(ed);
      const pages = columns ? pageCount(m) : 1;
      const index = columns ? Math.min(pageIndex(m), pages - 1) : 0;
      const counter = $("doc-reading-counter");
      if (counter) counter.textContent = `${index + 1} / ${pages}`;
      const prev = $("btn-doc-reading-prev");
      const next = $("btn-doc-reading-next");
      if (prev) prev.disabled = index === 0;
      if (next) next.disabled = index >= pages - 1;
    }

    function schedulePaintPages() {
      paintPages();
      if (typeof host.requestAnimationFrame !== "function" || paintFrame) return;
      paintFrame = host.requestAnimationFrame(() => {
        paintFrame = 0;
        if (state.open) paintPages();
      });
    }

    function turn(delta) {
      const ed = editor();
      if (!state.open || state.layout !== "columns") return;
      const m = metrics(ed);
      const index = pageIndex(m);
      const to = turnTo({ index, delta, pages: pageCount(m) });
      if (to === index) return;
      const left = to * (m.clientWidth + GAP_PX);
      if (typeof ed.scrollTo === "function") ed.scrollTo({ left, behavior: "auto" });
      else ed.scrollLeft = left;
      paintPages();
    }

    function bindOutlineClose() {
      if (outlineCloseBound) return;
      const dlg = $("outline-dialog");
      if (!dlg || typeof dlg.addEventListener !== "function") return;
      outlineCloseBound = true;
      dlg.addEventListener("close", () => {
        if (suppressNavClose || !state.open) return;
        state.navPaneOpen = false;
        savePrefs(state);
        delete app()?.dataset.docReadingNav;
        syncMenuChecks();
        schedulePaintPages();
      });
    }

    function applyNavPane(on, { persist = true, silent = false } = {}) {
      const want = Boolean(on);
      state.navPaneOpen = want;
      if (persist) savePrefs(state);
      const shell = app();
      const dlg = $("outline-dialog");
      if (want) {
        document.querySelector('.md-item[data-studio-menu-cmd="view-outline"]')?.click?.();
        bindOutlineClose();
        const opened = Boolean($("outline-dialog")?.open);
        if (shell) {
          if (opened) shell.dataset.docReadingNav = "open";
          else delete shell.dataset.docReadingNav;
        }
        if (!silent) feedback("탐색 창");
      } else {
        if (shell) delete shell.dataset.docReadingNav;
        if (dlg?.open) {
          suppressNavClose = true;
          try {
            dlg.close?.();
          } finally {
            suppressNavClose = false;
          }
        }
        if (!silent) feedback("탐색 창 닫기");
      }
      syncMenuChecks();
      schedulePaintPages();
    }

    function applyShowComments(on, { persist = true, silent = false } = {}) {
      const want = Boolean(on);
      state.showComments = want;
      if (persist) savePrefs(state);
      const notesApi = host.__CONSORSOFFICE_DOC_NOTES_API__;
      if (typeof notesApi?.setReadingPaneVisible === "function") {
        notesApi.setReadingPaneVisible(want);
      } else {
        const pane = $("doc-review-pane");
        if (pane) pane.hidden = !want;
        host.__CONSORSOFFICE_DOCKED_PANELS__?.syncRightDockOffset?.(document);
      }
      syncMenuChecks();
      schedulePaintPages();
      if (!silent) feedback(want ? "메모 표시" : "메모 숨김");
    }

    function openFind() {
      const findCmd = document.querySelector('.md-item[data-studio-menu-cmd="find"]');
      if (findCmd) findCmd.click?.();
      feedback("찾기");
    }

    function syncStatusButtons() {
      $("btn-doc-view-reading")?.setAttribute("aria-pressed", String(state.open));
      $("btn-doc-view-print")?.setAttribute("aria-pressed", String(!state.open));
    }

    function open() {
      const ed = editor();
      if (state.open || !app() || !ed) return;
      if (app().dataset.module && app().dataset.module !== "DOC") return;
      if ($("find-dialog")?.open) $("find-dialog").close?.();
      host.__CONSORSOFFICE_PRINT_PREVIEW__?.close?.();
      host.__CONSORSOFFICE_DOC_PAGE_FRAME__?.endEdit?.();
      state.open = true;
      state.editable = ed.getAttribute("contenteditable");
      ed.setAttribute("contenteditable", "false");
      ed.setAttribute("aria-readonly", "true");
      app().style.setProperty("--reading-gap", GAP_PX + "px");
      $("doc-reading-bar").hidden = false;
      const miniBar = $("doc-mini-toolbar");
      if (miniBar) miniBar.hidden = true;
      host.getSelection?.()?.removeAllRanges?.();
      ed.scrollLeft = 0;
      apply();
      applyShowComments(state.showComments, { persist: false, silent: true });
      if (state.navPaneOpen) applyNavPane(true, { persist: false, silent: true });
      else bindOutlineClose();
      syncStatusButtons();
      host.__CONSORSOFFICE_PUSH_MENU_STATE__?.();
      feedback("읽기 모드");
    }

    function close(silent = false) {
      const ed = editor();
      if (!state.open) return;
      state.open = false;
      setMenu(null);
      const dlg = $("outline-dialog");
      if (dlg?.open) {
        suppressNavClose = true;
        try {
          dlg.close?.();
        } finally {
          suppressNavClose = false;
        }
      }
      if ($("find-dialog")?.open) $("find-dialog").close?.();
      if (state.editable === null) ed.removeAttribute("contenteditable");
      else ed.setAttribute("contenteditable", state.editable);
      ed.removeAttribute("aria-readonly");
      ed.scrollLeft = 0;
      $("doc-reading-bar").hidden = true;
      for (const name of ["docReading", "docReadingWidth", "docReadingColor", "docReadingNav"]) delete app().dataset[name];
      const notesApi = host.__CONSORSOFFICE_DOC_NOTES_API__;
      if (typeof notesApi?.setReadingPaneVisible === "function") notesApi.setReadingPaneVisible(null);
      else host.__CONSORSOFFICE_DOCKED_PANELS__?.syncRightDockOffset?.(document);
      syncStatusButtons();
      host.__CONSORSOFFICE_PUSH_MENU_STATE__?.();
      if (!silent) feedback("읽기 모드를 닫았습니다");
    }

    // A name of the menu: `group:value` from the lists, `edit`, `nav-pane`, `show-comments`, or `find`. A name outside the lists changes nothing.
    function run(name) {
      const lists = { layout: LAYOUTS, width: WIDTHS, color: COLORS };
      if (name === "edit") return close();
      if (name === "find") return openFind();
      if (name === "nav-pane") return applyNavPane(!state.navPaneOpen);
      if (name === "show-comments") return applyShowComments(!state.showComments);
      const [group, value] = String(name).split(":");
      if (!Object.hasOwn(lists, group) || !lists[group].includes(value)) return;
      // Width and color are grayed out under the paper layout.
      if (group !== "layout" && state.layout === "paper") return;
      state[group] = value;
      savePrefs(state);
      apply();
    }

    function onReviewPaneClosed() {
      if (!state.open) return;
      state.showComments = false;
      savePrefs(state);
      syncMenuChecks();
      schedulePaintPages();
    }

    function onOutlineOpened() {
      if (!state.open) return;
      bindOutlineClose();
      if ($("outline-dialog")?.open) {
        state.navPaneOpen = true;
        savePrefs(state);
        const shell = app();
        if (shell) shell.dataset.docReadingNav = "open";
        syncMenuChecks();
        schedulePaintPages();
      }
    }

    const consume = (e) => {
      e.preventDefault?.();
      e.stopImmediatePropagation?.();
    };

    const isEditableOutsideBar = (rawTarget) => {
      const target = rawTarget?.nodeType === 3 ? rawTarget.parentElement : rawTarget;
      if (!target || target.closest?.("#doc-reading-bar")) return false;
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName ?? "")) return true;
      if (target.isContentEditable) return true;
      const ce = target.closest?.("[contenteditable]")?.getAttribute?.("contenteditable");
      return ce === "" || ce === "true" || ce === "plaintext-only";
    };

    const hasForegroundModal = () => {
      const docked = host.__CONSORSOFFICE_DOCKED_PANELS__;
      if (typeof docked?.hasForegroundModal === "function") return docked.hasForegroundModal(document);
      return Array.from(document.querySelectorAll?.("dialog") || []).some(
        (dlg) => dlg.open && dlg.id !== "outline-dialog" && !dlg.classList?.contains?.("find-dialog"),
      );
    };

    const isFreeModifiedKey = (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return false;
      const k = String(e.key).toLowerCase();
      return e.shiftKey ? k === "+" : FREE_MODIFIED_KEYS.has(k);
    };

    // Runs before the editor's own keys (the window's capture phase): the view only turns pages, copies, finds and leaves.
    function onKeydown(e) {
      if (!state.open) return;
      if (hasForegroundModal() || isEditableOutsideBar(e.target)) return;
      const modified = e.ctrlKey || e.metaKey || e.altKey;
      if (e.key === "Escape") {
        if (openMenuName()) {
          consume(e);
          return setMenu(null);
        }
        if ($("outline-dialog")?.open || $("find-dialog")?.open) return;
        consume(e);
        return close();
      }
      if (modified) {
        if (!isFreeModifiedKey(e)) consume(e);
        return;
      }
      if (e.key === "/" || (e.shiftKey && e.key === "F3")) return consume(e);
      const delta = Object.hasOwn(TURN_KEYS, e.key) ? TURN_KEYS[e.key] : undefined;
      const inBar = e.target?.closest?.("#doc-reading-bar, .statusbar, #outline-dialog, #find-dialog, #doc-review-pane");
      if (delta === undefined || state.layout !== "columns" || (inBar && (e.key === " " || e.key === "ArrowLeft" || e.key === "ArrowRight"))) return;
      if (inBar) return;
      consume(e);
      turn(delta);
    }

    function bind() {
      host.addEventListener("keydown", onKeydown, true);
      host.addEventListener("resize", () => state.open && state.layout === "columns" && schedulePaintPages());
      $("btn-doc-reading-prev")?.addEventListener("click", () => turn(-1));
      $("btn-doc-reading-next")?.addEventListener("click", () => turn(1));
      let hoverOpenedKey = null;
      let hoverOpenedAt = 0;
      for (const [key, [menuId, btnId]] of Object.entries(MENUS)) {
        const btn = $(btnId);
        btn?.addEventListener("click", (e) => {
          e.stopPropagation?.();
          if (hoverOpenedKey === key && Date.now() - hoverOpenedAt < 400) {
            hoverOpenedKey = null;
            return;
          }
          hoverOpenedKey = null;
          setMenu($(menuId)?.classList.contains("open") ? null : key);
        });
        btn?.addEventListener("mouseenter", () => {
          if (state.open && openMenuName() && openMenuName() !== key) {
            hoverOpenedKey = key;
            hoverOpenedAt = Date.now();
            setMenu(key);
          }
        });
      }
      $("btn-doc-view-reading")?.addEventListener("click", () => open());
      $("btn-doc-view-print")?.addEventListener("click", () => close());
      host.__CONSORSOFFICE_DIALOG_LAZY__?.onHydrate?.("outline-dialog", bindOutlineClose, document);
      syncStatusButtons();
      syncMenuChecks();
      document.querySelectorAll("[data-doc-reading-act]").forEach((item) =>
        item.addEventListener("click", (e) => {
          e.stopPropagation?.();
          setMenu(null);
          run(item.dataset.docReadingAct);
        }));
      document.addEventListener("click", (e) => {
        if (state.open && !e.target?.closest?.("#doc-reading-bar .menu-item")) setMenu(null);
      });
    }

    return {
      open,
      close,
      run,
      bind,
      isOpen: () => state.open,
      sync: () => state.open && state.layout === "columns" && schedulePaintPages(),
      onReviewPaneClosed,
      onOutlineOpened,
      getPrefs: () => ({
        layout: state.layout,
        width: state.width,
        color: state.color,
        navPaneOpen: state.navPaneOpen,
        showComments: state.showComments,
      }),
    };
  }

  const mode = host.document ? createDocReadingMode({ document: host.document }) : null;
  mode?.bind();
  host.__CONSORSOFFICE_DOC_WORD_COMMANDS__?.register("view-reading", () => (mode.isOpen() ? mode.close() : mode.open()));
  host.__CONSORSOFFICE_DOC_READING_MODE__ = {
    close: (silent) => mode?.close(silent),
    isOpen: () => Boolean(mode?.isOpen()),
    sync: () => mode?.sync(),
    onReviewPaneClosed: () => mode?.onReviewPaneClosed(),
    onOutlineOpened: () => mode?.onOutlineOpened(),
    getPrefs: () => mode?.getPrefs() ?? null,
  };
  host.__CONSORSOFFICE_DOC_READING_RULES__ = {
    pageCount,
    pageIndex,
    turnTo,
    gapPx: () => GAP_PX,
    run: (name) => mode?.run(name),
    close: (silent) => mode?.close(silent),
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
