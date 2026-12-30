(function (host) {
  "use strict";

  // Document/Pages/Sheet/Slide/HWP/Base/Board/PDF window commands in 보기 (`PD-561`, `PD-1119`, `PD-1130`, `PD-1135`, `PD-1137`, `PD-1139`, `PD-1140`):
  // 새 창 opens a second live-shared window on the same document/Pages/workbook/presentation/HWP/database/board/PDF file,
  // 모두 정렬/가로로 배열/세로로 배열/계단식 배열/겹치게 배열 arrange windows, and 창 전환 lists open windows.
  const COMMANDS = Object.freeze({
    "view-new-window": "new-window",
    "view-arrange-all": "arrange-all",
    "view-arrange-horizontal": "arrange-horizontal",
    "view-arrange-vertical": "arrange-vertical",
    "view-arrange-cascade": "cascade",
    "view-minimize-all": "minimize-all",
    "view-doc-split": "doc-split",
    "view-sheet-split": "sheet-split",
    "view-side-by-side": "side-by-side",
    "view-sync-scroll": "sync-scroll",
    "view-reset-window-pos": "reset-window-pos",
    "view-cascade": "cascade",
    "view-pdf-split": "pdf-split",
    "view-pdf-spreadsheet-split": "pdf-spreadsheet-split",
    "view-pdf-remove-split": "pdf-remove-split",
    "view-switch-windows": "switch-windows",
    "view-window-list": "window-list",
  });
  const SHARED_WINDOW_MODULES = new Set(["DOC", "SHEET", "SLIDE", "HWP", "BASE", "BOARD", "PDF"]);
  const SIDE_BY_SIDE_MODULES = new Set(["DOC", "SHEET"]);
  const SYNC_SCROLL_KEY = "consorsoffice.doc-sync-scroll";
  const SYNC_POS_KEY = "consorsoffice.doc-sync-scroll-pos";
  const SYNC_CHANNEL = "consorsoffice-doc-sync-scroll";

  function createDocWindowActions(deps) {
    const { windowBridge, getActiveModule } = deps;
    const doc = host.document;
    const storage = () => {
      try {
        return host.localStorage || null;
      } catch {
        return null;
      }
    };
    const loadSyncScroll = () => {
      try {
        return storage()?.getItem(SYNC_SCROLL_KEY) !== "false";
      } catch {
        return true;
      }
    };
    const saveSyncScroll = (on) => {
      try {
        storage()?.setItem(SYNC_SCROLL_KEY, on ? "true" : "false");
      } catch {
        // A blocked store keeps the choice for this session only.
      }
    };
    const feedback = (text) => {
      if (typeof deps.setStatusFeedback === "function") deps.setStatusFeedback(text);
    };

    // 동기 스크롤 (`PD-1119`, `PD-1135`): scroll ratio of the active document/sheet viewport is shared
    // between same-module windows through localStorage + BroadcastChannel without echoing back.
    let syncScroll = loadSyncScroll();
    let suppressUntil = 0;
    const instanceId = Math.random().toString(36).slice(2);
    const viewportFor = (mod) => {
      if (mod === "SHEET") return doc?.getElementById?.("sheet-viewport") || null;
      if (mod === "DOC") return doc?.querySelector?.(".doc-scroll-container") || null;
      return null;
    };
    const viewport = () => viewportFor(getActiveModule());
    let channel = null;
    try {
      if (typeof host.BroadcastChannel === "function") channel = new host.BroadcastChannel(SYNC_CHANNEL);
    } catch {
      channel = null;
    }

    function syncMenuChecked() {
      const checked = syncScroll ? "true" : "false";
      for (const item of doc?.querySelectorAll?.('.md-item[data-studio-menu-cmd="view-sync-scroll"]') || []) {
        item.setAttribute("aria-checked", checked);
      }
      for (const btn of doc?.querySelectorAll?.('#eo-ribbon-tab-body .eo-ribbon-btn[data-eo-ribbon-target*="view-sync-scroll"]') || []) {
        btn.setAttribute("aria-pressed", checked);
      }
    }

    function applyRemoteScroll(payload) {
      const ratio = Number(payload?.ratio);
      if (!Number.isFinite(ratio) || ratio < 0 || ratio > 1) return false;
      if (payload?.source && payload.source === instanceId) return false;
      const mod = getActiveModule();
      if (payload?.module && payload.module !== mod) return false;
      if (!SIDE_BY_SIDE_MODULES.has(mod)) return false;
      const vp = viewportFor(mod);
      if (!vp) return false;
      const max = Math.max(0, Number(vp.scrollHeight || 0) - Number(vp.clientHeight || 0));
      suppressUntil = Date.now() + 120;
      vp.scrollTop = Math.round(Math.max(0, Math.min(1, ratio)) * max);
      return true;
    }

    function broadcastScroll() {
      const mod = getActiveModule();
      if (!syncScroll || !SIDE_BY_SIDE_MODULES.has(mod)) return false;
      const vp = viewportFor(mod);
      if (!vp) return false;
      const max = Math.max(0, Number(vp.scrollHeight || 0) - Number(vp.clientHeight || 0));
      const ratio = max > 0 ? Math.max(0, Math.min(1, Number(vp.scrollTop || 0) / max)) : 0;
      const payload = { module: mod, ratio, at: Date.now(), source: instanceId };
      try {
        storage()?.setItem(SYNC_POS_KEY, JSON.stringify(payload));
      } catch {
        // Storage blocked: the channel below still reaches windows of this process.
      }
      try {
        channel?.postMessage?.(payload);
      } catch {
        // Channel closed.
      }
      return true;
    }

    for (const el of [viewportFor("DOC"), viewportFor("SHEET")]) {
      el?.addEventListener?.("scroll", () => {
        if (Date.now() < suppressUntil) return;
        broadcastScroll();
      });
    }
    const onStorage = (ev) => {
      if (!syncScroll || ev?.key !== SYNC_POS_KEY || typeof ev.newValue !== "string") return;
      try {
        applyRemoteScroll(JSON.parse(ev.newValue));
      } catch {
        // Ignore a damaged value from another window.
      }
    };
    host.addEventListener?.("storage", onStorage);
    if (channel) {
      channel.onmessage = (ev) => {
        if (syncScroll) applyRemoteScroll(ev?.data);
      };
    }

    function setSyncScroll(next) {
      syncScroll = Boolean(next);
      saveSyncScroll(syncScroll);
      syncMenuChecked();
      if (syncScroll) broadcastScroll();
      return syncScroll;
    }

    syncMenuChecked();

    async function openNewWindow() {
      const mod = getActiveModule();
      if (!SHARED_WINDOW_MODULES.has(mod)) return;
      if (!windowBridge?.canSpawnWindows?.()) {
        feedback("새 창은 데스크톱 앱에서 열 수 있습니다");
        return;
      }
      if (mod === "HWP" && typeof deps.isHwpPasswordProtected === "function") {
        const isProtected = await Promise.resolve(deps.isHwpPasswordProtected()).catch(() => true);
        if (isProtected) {
          feedback("암호가 설정된 보안 문서에서는 새 창을 열 수 없습니다");
          return;
        }
      }
      const sharedGroup = mod === "HWP" && typeof deps.prepareHwpSharedGroup === "function"
        ? await Promise.resolve(deps.prepareHwpSharedGroup()).catch(() => "")
        : (typeof deps.ensureSharedGroup === "function" ? deps.ensureSharedGroup() : "");
      let opened = false;
      try {
        opened = await windowBridge.duplicateDocument(deps.duplicateRecord, sharedGroup ? { sharedGroup } : undefined);
      } catch {
        opened = false;
      }
      if (!opened) feedback("새 창을 열지 못했습니다");
    }

    async function arrange(mode, label) {
      const mod = getActiveModule();
      const allowed = mode === "side-by-side" ? SIDE_BY_SIDE_MODULES.has(mod) : SHARED_WINDOW_MODULES.has(mod);
      if (!allowed) return;
      if (!windowBridge?.desktopAvailable?.()) {
        feedback("창 정렬은 데스크톱 앱에서 사용할 수 있습니다");
        return;
      }
      let count = 0;
      try {
        count = await windowBridge.arrangeDocumentWindows(mode);
      } catch {
        count = 0;
      }
      if (count > 0) feedback(`${count}개 문서 창을 ${label}`);
      else if (mode === "side-by-side") feedback("나란히 볼 문서 창이 2개 이상 있어야 합니다");
      else feedback("정렬할 문서 창이 없습니다");
    }

    async function listWindowsWithFallback() {
      let entries = [];
      try {
        if (typeof windowBridge?.listDocumentWindows === "function") {
          entries = await windowBridge.listDocumentWindows();
        }
      } catch {
        entries = [];
      }
      if (!Array.isArray(entries) || entries.length === 0) {
        entries = [{ id: "current", title: windowBridge?.getDocumentName?.() || "제목 없음", active: true, path: "" }];
      }
      return entries;
    }

    async function openWindowList() {
      if (getActiveModule() !== "HWP" || !doc) return;
      const dialog = host.__CONSORSOFFICE_WINDOW_LIST_DIALOG__;
      if (!dialog) return;
      const entries = await listWindowsWithFallback();
      await dialog.open(doc, entries, {
        onFocus: (id) => Promise.resolve(windowBridge?.focusDocumentWindow?.(id)).then((ok) => ok === true, () => false),
        onSave: async (ids) => {
          let results = [];
          try {
            results = await windowBridge?.saveDocumentWindows?.(ids);
          } catch {
            results = [];
          }
          const savedCount = Array.isArray(results) ? results.filter((row) => row?.saved === true).length : 0;
          if (ids.length > 0 && savedCount === ids.length) feedback(`${savedCount}개 문서 창을 저장했습니다`);
          else if (savedCount > 0) feedback(`${savedCount}개 문서 창을 저장하고 ${ids.length - savedCount}개는 저장하지 못했습니다`);
          else feedback("선택한 창을 저장하지 못했습니다");
          try {
            const rows = await windowBridge?.listDocumentWindows?.();
            return Array.isArray(rows) ? rows : [];
          } catch {
            return [];
          }
        },
        onArrange: async (mode, ids) => {
          let count = 0;
          try {
            count = await windowBridge?.arrangeDocumentWindows?.(mode, ids);
          } catch {
            count = 0;
          }
          const horizontal = mode === "horizontal";
          if (count > 0) feedback(`${count}개 문서 창을 ${horizontal ? "가로로 배열했습니다" : "세로로 배열했습니다"}`);
          else feedback(horizontal ? "가로로 배열하지 못했습니다" : "세로로 배열하지 못했습니다");
        },
        onFeedback: feedback,
      });
    }

    let switchMenu = null;
    function closeSwitchMenu() {
      if (!switchMenu) return;
      const { menu, trigger, onOutside, onKey } = switchMenu;
      menu.remove();
      trigger?.setAttribute?.("aria-expanded", "false");
      doc?.removeEventListener?.("mousedown", onOutside, true);
      doc?.removeEventListener?.("keydown", onKey, true);
      switchMenu = null;
    }

    async function openSwitchWindowsMenu(anchorBtn, anchorPoint) {
      const mod = getActiveModule();
      if (!SHARED_WINDOW_MODULES.has(mod) || !doc) return;
      const defaultTrigger = mod === "BASE"
        ? doc.getElementById?.("btn-base-switch-windows")
        : mod === "BOARD"
          ? doc.getElementById?.("btn-board-switch-windows")
          : mod === "PDF"
            ? doc.getElementById?.("btn-pdf-switch-windows")
            : doc.querySelector?.('#eo-ribbon-tab-body .eo-ribbon-btn[data-eo-ribbon-menu="doc.switch-windows"]');
      const trigger = anchorBtn || defaultTrigger || null;
      if (switchMenu && !anchorPoint && switchMenu.trigger === trigger) {
        closeSwitchMenu();
        return;
      }
      closeSwitchMenu();
      const entries = await listWindowsWithFallback();
      const menu = doc.createElement("div");
      menu.id = "eo-doc-switch-windows-menu";
      menu.className = "menu-dropdown eo-doc-switch-windows-menu";
      menu.setAttribute("role", "menu");
      menu.setAttribute("aria-label", "창 전환");
      const isHwp = getActiveModule() === "HWP";
      entries.forEach((entry, idx) => {
        const item = doc.createElement("button");
        item.type = "button";
        item.className = "md-item";
        item.setAttribute("role", "menuitemradio");
        item.setAttribute("aria-checked", entry.active ? "true" : "false");
        item.dataset.windowSwitchId = entry.id;
        item.dataset.windowTitle = entry.title;
        const icon = doc.createElement("span");
        icon.className = "md-icon";
        const label = doc.createElement("span");
        label.className = "md-label";
        label.textContent = isHwp && idx < 9 ? `${idx + 1} ${entry.title}` : entry.title;
        item.appendChild(icon);
        item.appendChild(label);
        item.addEventListener("click", () => {
          closeSwitchMenu();
          if (entry.active) return;
          void Promise.resolve(windowBridge?.focusDocumentWindow?.(entry.id))
            .then((ok) => {
              if (ok) feedback(`창 전환: ${entry.title}`);
              else feedback("선택한 창으로 전환하지 못했습니다");
            })
            .catch(() => feedback("선택한 창으로 전환하지 못했습니다"));
        });
        menu.appendChild(item);
      });
      if (isHwp) {
        const sep = doc.createElement("div");
        sep.className = "md-sep";
        sep.setAttribute("role", "separator");
        const listItem = doc.createElement("button");
        listItem.type = "button";
        listItem.className = "md-item";
        listItem.setAttribute("role", "menuitem");
        listItem.dataset.windowListOpen = "true";
        const icon = doc.createElement("span");
        icon.className = "md-icon";
        const label = doc.createElement("span");
        label.className = "md-label";
        label.textContent = "창 목록(L)…";
        listItem.appendChild(icon);
        listItem.appendChild(label);
        listItem.addEventListener("click", () => {
          closeSwitchMenu();
          void openWindowList();
        });
        menu.appendChild(sep);
        menu.appendChild(listItem);
      }
      doc.body?.appendChild?.(menu);
      const rect = trigger ? (host.__CONSORSOFFICE_ZOOM__?.screenRect?.(trigger) ?? trigger.getBoundingClientRect?.()) : null;
      menu.style.position = "fixed";
      menu.style.zIndex = "12000";
      const vw = Number(host.innerWidth || doc.documentElement?.clientWidth || 1280);
      const vh = Number(host.innerHeight || doc.documentElement?.clientHeight || 860);
      const mRect = menu.getBoundingClientRect?.();
      const mw = Number(mRect?.width || 220);
      const mh = Number(mRect?.height || 80);
      const hasAnchorPt = anchorPoint && Number.isFinite(anchorPoint.x) && Number.isFinite(anchorPoint.y);
      const rawLeft = Math.round(hasAnchorPt ? anchorPoint.x : (rect?.left || 16));
      const rawTop = Math.round(hasAnchorPt ? (anchorPoint.y + 2) : ((rect?.bottom || 120) + 2));
      const clampedLeft = Math.max(8, Math.min(rawLeft, Math.max(8, Math.floor(vw - mw - 8))));
      const clampedTop = Math.max(8, Math.min(rawTop, Math.max(8, Math.floor(vh - mh - 8))));
      menu.style.left = clampedLeft + "px";
      menu.style.top = clampedTop + "px";
      trigger?.setAttribute?.("aria-expanded", "true");
      const onOutside = (ev) => {
        if (!menu.contains(ev.target) && (!trigger || !trigger.contains(ev.target))) closeSwitchMenu();
      };
      const onKey = (ev) => {
        if (ev.key === "Escape") {
          ev.preventDefault?.();
          closeSwitchMenu();
          trigger?.focus?.();
        }
      };
      doc.addEventListener?.("mousedown", onOutside, true);
      doc.addEventListener?.("keydown", onKey, true);
      switchMenu = { menu, trigger, onOutside, onKey };
    }

    host.__CONSORSOFFICE_COMMAND_REGISTRY__?.register?.(
      "doc.switch-windows",
      (arg) => { void openSwitchWindowsMenu(arg?.button); },
      { label: "창 전환" },
    );

    function run(cmd) {
      const action = COMMANDS[cmd];
      if (!action) return false;
      if (action === "new-window") void openNewWindow();
      else if (action === "arrange-all") void arrange("tile", "모두 정렬했습니다");
      else if (action === "arrange-horizontal") void arrange("horizontal", "가로로 배열했습니다");
      else if (action === "arrange-vertical") void arrange("vertical", "세로로 배열했습니다");
      else if (action === "minimize-all") void arrange("minimize-all", "모두 아이콘으로 최소화했습니다");
      else if (action === "cascade") void arrange("cascade", "겹치게 배열했습니다");
      else if (action === "doc-split") return Boolean(host.__CONSORSOFFICE_DOC_SPLIT__?.toggle?.() !== undefined);
      else if (action === "pdf-split") return Boolean(host.__CONSORSOFFICE_PDF_WINDOW_SPLIT__?.toggleSplit?.());
      else if (action === "pdf-spreadsheet-split") return Boolean(host.__CONSORSOFFICE_PDF_WINDOW_SPLIT__?.toggleSpreadsheetSplit?.());
      else if (action === "pdf-remove-split") return Boolean(host.__CONSORSOFFICE_PDF_WINDOW_SPLIT__?.removeSplit?.());
      else if (action === "sheet-split") return Boolean(host.__CONSORSOFFICE_SHEET_SPLIT__?.toggle?.() !== undefined);
      else if (action === "side-by-side") void arrange("side-by-side", "나란히 배치했습니다");
      else if (action === "reset-window-pos") void arrange("side-by-side", "창 위치를 다시 정렬했습니다");
      else if (action === "switch-windows") void openSwitchWindowsMenu(null);
      else if (action === "window-list") void openWindowList();
      else if (!SIDE_BY_SIDE_MODULES.has(getActiveModule())) return false;
      else feedback(setSyncScroll(!syncScroll) ? "동시 스크롤 켜짐" : "동시 스크롤 꺼짐");
      return true;
    }

    return { run, syncScroll: () => syncScroll, setSyncScroll, broadcastScroll, applyRemoteScroll, openSwitchWindowsMenu, closeSwitchMenu, openWindowList };
  }

  host.__CONSORSOFFICE_CREATE_DOC_WINDOW_ACTIONS__ = createDocWindowActions;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
