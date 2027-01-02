(function (host) {
  "use strict";

  // F1 오프라인 내장 도움말 대화상자 (`#help-dialog`).
  // DOC·SHEET·SLIDE·HWP·PDF·PAGES·BASE·BOARD 공식 한국어 명령·단축키 색인을 오프라인 실시간 필터링한다.
  // 설명 문장 없이 간결한 표 형식(`모듈 | 명령 | 단축키`)만 표시한다.

  const DIALOG_ID = "help-dialog";
  const MODULE_LABELS = Object.freeze({
    ALL: "전체",
    DOC: "문서",
    SHEET: "시트",
    SLIDE: "슬라이드",
    HWP: "HWP",
    PDF: "PDF",
    PAGES: "Pages",
    BASE: "데이터베이스",
    BOARD: "보드",
  });

  const MAC_MODIFIER_MAP = Object.freeze({
    ctrl: "⌘",
    cmd: "⌘",
    alt: "⌥",
    option: "⌥",
    shift: "⇧",
  });
  const MAC_MODIFIER_ORDER = "⌃⌥⇧⌘";
  const PLUS_SEGMENT_RE = /^((?:(?:Ctrl|Cmd|Option|Alt|Shift)\+)+)([^+\s]+|\+)$/i;

  function isMacPlatform(doc) {
    const nav = doc?.defaultView?.navigator || host.navigator || {};
    const raw = String(
      nav.userAgentData?.platform ||
      nav.platform ||
      nav.userAgent ||
      host.navigator?.userAgentData?.platform ||
      host.navigator?.platform ||
      host.navigator?.userAgent ||
      "",
    );
    return /mac|iphone|ipad/i.test(raw);
  }

  function toMacShortcut(raw) {
    const text = String(raw || "");
    if (!text) return text;
    return text
      .split(/\s*,\s*/)
      .map((seg) => {
        const match = PLUS_SEGMENT_RE.exec(seg.trim());
        if (!match) return seg.trim();
        const mods = match[1].slice(0, -1).split("+");
        const key = match[2];
        const glyphs = mods.map((m) => MAC_MODIFIER_MAP[m.toLowerCase()] || m);
        const ordered = [...new Set(glyphs)].sort((a, b) => MAC_MODIFIER_ORDER.indexOf(a) - MAC_MODIFIER_ORDER.indexOf(b));
        return ordered.join("") + key;
      })
      .join(", ");
  }

  function formatShortcut(raw, isMac, macOverride) {
    if (isMac && typeof macOverride === "string" && macOverride) return macOverride;
    const text = String(raw || "");
    if (!text) return text;
    if (isMac) {
      if (/^Ctrl\+H$/i.test(text.trim())) return "⌃H";
      if (/^Ctrl\+Y$/i.test(text.trim())) return "⇧⌘Z";
    }
    return isMac ? toMacShortcut(text) : text;
  }

  function canonicalShortcutKey(raw) {
    const text = String(raw || "").trim();
    if (!text) return "";
    const expanded = text
      .replaceAll("⌘", "Ctrl+")
      .replaceAll("⌥", "Alt+")
      .replaceAll("⇧", "Shift+")
      .replaceAll("⌃", "Ctrl+")
      .replace(/\bCmd\+/gi, "Ctrl+")
      .replace(/\bOption\+/gi, "Alt+");
    return toMacShortcut(expanded).toLowerCase();
  }

  const HELP_ENTRIES = Object.freeze([
    // DOC
    { mod: "DOC", command: "새 문서", shortcut: "Ctrl+N", selector: 'button[data-window-new="DOC"]' },
    { mod: "DOC", command: "열기", shortcut: "Ctrl+O", selector: '.md-item[data-file-open="true"]' },
    { mod: "DOC", command: "저장", shortcut: "Ctrl+S", selector: '.md-item[data-studio-menu-cmd="studio-save"]' },
    { mod: "DOC", command: "인쇄", shortcut: "Ctrl+P", selector: '.md-item[data-studio-menu-cmd="print"]' },
    { mod: "DOC", command: "인쇄 미리 보기", shortcut: "", selector: '.md-item[data-verify-act="print-preview"]' },
    { mod: "DOC", command: "실행 취소", shortcut: "Ctrl+Z", selector: '.md-item[data-studio-menu-cmd="studio-undo"]' },
    { mod: "DOC", command: "다시 실행", shortcut: "Ctrl+Shift+Z", macShortcut: "⇧⌘Z", selector: '.md-item[data-studio-menu-cmd="studio-redo"]' },
    { mod: "DOC", command: "찾기", shortcut: "Ctrl+F", selector: '.md-item[data-studio-menu-cmd="find"]' },
    { mod: "DOC", command: "바꾸기", shortcut: "Ctrl+H", macShortcut: "⌃H", selector: '.md-item[data-studio-menu-cmd="replace"]' },
    { mod: "DOC", command: "굵게", shortcut: "Ctrl+B", selector: "#btn-stylebar-bold" },
    { mod: "DOC", command: "기울임꼴", shortcut: "Ctrl+I", selector: "#btn-stylebar-italic" },
    { mod: "DOC", command: "밑줄", shortcut: "Ctrl+U", selector: "#btn-stylebar-underline" },
    { mod: "DOC", command: "링크", shortcut: "Ctrl+K", selector: '.md-item[data-kinds~="DOC"][data-studio-menu-cmd="insert-link"]' },
    { mod: "DOC", command: "서식복사", shortcut: "Ctrl+Shift+C", selector: '.md-item[data-kinds="DOC"][data-studio-menu-cmd="format-painter"]' },
    { mod: "DOC", command: "페이지 나누기", shortcut: "Ctrl+Enter", selector: '.md-item[data-kinds~="DOC"][data-studio-menu-cmd="doc-mod-page-break"]' },
    { mod: "DOC", command: "선택 창", shortcut: "Alt+F10", selector: '.md-item[data-kinds~="DOC"][data-studio-menu-cmd="doc-obj-select-pane"]' },
    { mod: "DOC", command: "명령 검색", shortcut: "Ctrl+/", selector: '.md-item[data-studio-menu-cmd="palette"]' },
    { mod: "DOC", command: "코파일럿", shortcut: "Ctrl+Shift+K", selector: "#btn-copilot-toggle" },
    { mod: "DOC", command: "도움말", shortcut: "F1" },
    // SHEET
    { mod: "SHEET", command: "수식 표시", shortcut: "Ctrl+`", selector: '.md-item[data-sheet-act="view-formulas"]' },
    { mod: "SHEET", command: "이동", shortcut: "Ctrl+G", selector: '.md-item[data-sheet-act="goto"]' },
    { mod: "SHEET", command: "셀 서식", shortcut: "Ctrl+1", selector: '.md-item[data-sheet-numfmt="dialog"]' },
    { mod: "SHEET", command: "자동 필터", shortcut: "Ctrl+Shift+L", selector: '.md-item[data-sheet-act="filter-toggle"]' },
    { mod: "SHEET", command: "모두 새로 고침", shortcut: "Alt+F5", selector: '[data-pivot-act="refresh-all"]' },
    { mod: "SHEET", command: "찾기 및 바꾸기", shortcut: "Ctrl+H", macShortcut: "⌃H", selector: '.md-item[data-kinds~="SHEET"][data-studio-menu-cmd="replace"]' },
    { mod: "SHEET", command: "하이퍼링크", shortcut: "Ctrl+K", selector: '.md-item[data-studio-menu-cmd="insert-link"]:not([data-kinds])' },
    { mod: "SHEET", command: "인쇄 미리 보기", shortcut: "", selector: '.md-item[data-verify-act="print-preview"]' },
    { mod: "SHEET", command: "실행 취소", shortcut: "Ctrl+Z", selector: '.md-item[data-studio-menu-cmd="studio-undo"]' },
    { mod: "SHEET", command: "다시 실행", shortcut: "Ctrl+Shift+Z", macShortcut: "⇧⌘Z", selector: '.md-item[data-studio-menu-cmd="studio-redo"]' },
    // SLIDE
    { mod: "SLIDE", command: "처음부터 슬라이드 쇼", shortcut: "F5", selector: "#btn-slide-show" },
    { mod: "SLIDE", command: "현재 슬라이드부터", shortcut: "Shift+F5", selector: "#btn-slide-show-current" },
    { mod: "SLIDE", command: "발표자 보기", shortcut: "Alt+P", selector: '.md-item[data-studio-menu-cmd="slide-mod-presenter"]' },
    { mod: "SLIDE", command: "슬라이드 마스터", shortcut: "Ctrl+Shift+M", selector: '.md-item[data-studio-menu-cmd="slide-mod-master"]' },
    { mod: "SLIDE", command: "스마트 가이드", shortcut: "Ctrl+;", selector: '.md-item[data-slide-act="view-guides"]' },
    { mod: "SLIDE", command: "개체 그룹", shortcut: "Ctrl+G", selector: '.md-item[data-slide-act="group"]' },
    { mod: "SLIDE", command: "개체 그룹 해제", shortcut: "Ctrl+Shift+G", selector: '.md-item[data-slide-act="ungroup"]' },
    { mod: "SLIDE", command: "슬라이드 위로 이동", shortcut: "Alt+Up", selector: "#btn-slide-move-up" },
    { mod: "SLIDE", command: "슬라이드 아래로 이동", shortcut: "Alt+Down", selector: "#btn-slide-move-down" },
    { mod: "SLIDE", command: "인쇄 미리 보기", shortcut: "", selector: '.md-item[data-verify-act="print-preview"]' },
    // HWP
    { mod: "HWP", command: "글자 모양", shortcut: "Alt+L", selector: '.md-item[data-kinds~="HWP"][data-hwp-web-cmd="hwp-char-shape"]' },
    { mod: "HWP", command: "문단 모양", shortcut: "Alt+T", selector: '.md-item[data-kinds~="HWP"][data-hwp-web-cmd="hwp-para-shape"]' },
    { mod: "HWP", command: "편집 용지", shortcut: "F7", selector: '.md-item[data-kinds~="HWP"][data-studio-menu-cmd="layout-paper"]' },
    { mod: "HWP", command: "표 만들기", shortcut: "Ctrl+N, T", selector: '.md-item[data-kinds~="HWP"][data-studio-menu-cmd="insert-table"]' },
    { mod: "HWP", command: "문자표", shortcut: "Ctrl+F10", selector: '.md-item[data-kinds~="HWP"][data-studio-menu-cmd="mod-symbol"]' },
    { mod: "HWP", command: "찾기", shortcut: "Ctrl+F", selector: '.md-item[data-studio-menu-cmd="find"]' },
    { mod: "HWP", command: "찾아 바꾸기", shortcut: "Ctrl+H", macShortcut: "⌃H", selector: '.md-item[data-kinds~="HWP"][data-studio-menu-cmd="replace"]' },
    // PDF
    { mod: "PDF", command: "형광펜·밑줄 주석", shortcut: "Ctrl+Shift+H", selector: '.md-item[data-studio-menu-cmd="pdf-mod-highlight"]' },
    { mod: "PDF", command: "90° 회전", shortcut: "Ctrl+Shift+R", selector: "#btn-pdf-rotate" },
    { mod: "PDF", command: "지우개", shortcut: "", selector: "#btn-pdf-eraser" },
    { mod: "PDF", command: "잉크", shortcut: "", selector: "#btn-pdf-ink" },
    { mod: "PDF", command: "페이지 분할·병합", shortcut: "", selector: '.md-item[data-kinds~="PDF"][data-studio-menu-cmd="pdf-mod-splitmerge"]' },
    { mod: "PDF", command: "분할", shortcut: "", selector: "#btn-pdf-split" },
    { mod: "PDF", command: "인쇄 미리 보기", shortcut: "", selector: '.md-item[data-verify-act="print-preview"]' },
    // PAGES
    { mod: "PAGES", command: "눈금자", shortcut: "Ctrl+R", selector: "#btn-doc-status-ruler" },
    { mod: "PAGES", command: "레이아웃 보기", shortcut: "Ctrl+Shift+L", selector: '.md-item[data-kinds~="PAGES"][data-studio-menu-cmd="pages-layout-view"]' },
    { mod: "PAGES", command: "단락 표시", shortcut: "Ctrl+Shift+I", selector: "#btn-toggle-para-marks" },
    { mod: "PAGES", command: "단어 수", shortcut: "Ctrl+Shift+W", selector: '.md-item[data-kinds~="PAGES"][data-studio-menu-cmd="review-stats"]' },
    { mod: "PAGES", command: "도형으로 마스크", shortcut: "", selector: '.md-item[data-studio-menu-cmd="image-mask-shape"]' },
    { mod: "PAGES", command: "도구 막대 사용자화", shortcut: "", selector: '[data-pages-toolbar-customize="true"]' },
    { mod: "PAGES", command: "링크", shortcut: "Ctrl+K", selector: '.md-item[data-kinds~="PAGES"][data-studio-menu-cmd="insert-link"]' },
    { mod: "PAGES", command: "책갈피", shortcut: "Ctrl+Alt+B", selector: '.md-item[data-kinds~="PAGES"][data-studio-menu-cmd="insert-bookmark"]' },
    { mod: "PAGES", command: "인쇄 미리 보기", shortcut: "", selector: '.md-item[data-verify-act="print-preview"]' },
    // BASE
    { mod: "BASE", command: "새 레코드", shortcut: "", selector: "#btn-base-add-record" },
    { mod: "BASE", command: "필드 추가", shortcut: "", selector: "#btn-base-add-field" },
    { mod: "BASE", command: "필터", shortcut: "", selector: "#btn-base-filter" },
    { mod: "BASE", command: "정렬", shortcut: "", selector: "#btn-base-sort" },
    { mod: "BASE", command: "가져오기", shortcut: "", selector: "#btn-base-import" },
    { mod: "BASE", command: "XLSX로 내보내기", shortcut: "", selector: "#btn-base-export-xlsx" },
    { mod: "BASE", command: "새 테이블", shortcut: "", selector: "#btn-base-add-table" },
    // BOARD
    { mod: "BOARD", command: "선택", shortcut: "", selector: "#btn-board-select" },
    { mod: "BOARD", command: "도형", shortcut: "", selector: "#btn-board-add-shape" },
    { mod: "BOARD", command: "텍스트", shortcut: "", selector: "#btn-board-add-text" },
    { mod: "BOARD", command: "차트", shortcut: "", selector: "#btn-board-add-chart" },
    { mod: "BOARD", command: "직각 연결선", shortcut: "", selector: "#btn-board-connect-ortho" },
    { mod: "BOARD", command: "곡선 연결선", shortcut: "", selector: "#btn-board-connect-curved" },
    { mod: "BOARD", command: "전체 맞춤", shortcut: "", selector: "#btn-board-fit-all" },
    { mod: "BOARD", command: "요소 분석", shortcut: "", selector: "#btn-board-analyze" },
    { mod: "BOARD", command: "PDF로 내보내기", shortcut: "", selector: "#btn-board-export-pdf" },
  ]);

  function filterEntries(query, mod) {
    const q = String(query || "").trim().toLowerCase();
    const canonicalQ = canonicalShortcutKey(query);
    const targetMod = Object.hasOwn(MODULE_LABELS, mod) ? mod : "ALL";
    return HELP_ENTRIES.filter((entry) => {
      if (targetMod !== "ALL" && entry.mod !== targetMod) return false;
      if (!q) return true;
      const modLabel = (MODULE_LABELS[entry.mod] || entry.mod).toLowerCase();
      const macShortcut = formatShortcut(entry.shortcut, true, entry.macShortcut).toLowerCase();
      const canonicalEntry = canonicalShortcutKey(entry.shortcut);
      return (
        entry.mod.toLowerCase().includes(q)
        || modLabel.includes(q)
        || entry.command.toLowerCase().includes(q)
        || entry.shortcut.toLowerCase().includes(q)
        || macShortcut.includes(q)
        || (canonicalQ !== "" && canonicalEntry.includes(canonicalQ))
      );
    });
  }

  function createHelpDialog(deps = {}) {
    const document = deps.document || host.document;
    const shellChrome = deps.shellChrome || null;
    const byId = (id) => document?.getElementById?.(id) || null;
    let previousFocusEl = null;
    let hydratedBound = false;
    let globalBound = false;

    function activeModuleKind() {
      const app = byId("app");
      const mod = String(app?.dataset?.module || "DOC").toUpperCase();
      if (mod === "DOC" && (app?.dataset?.docFlavor === "pages" || byId("doc-editor")?.dataset?.eoDocFlavor === "pages")) {
        return "PAGES";
      }
      return mod;
    }

    function isElementActionable(el) {
      if (!el) return false;
      if (el.disabled || el.getAttribute?.("aria-disabled") === "true") return false;
      if (el.hidden) return false;
      const hiddenParent = el.closest?.("[hidden]");
      if (hiddenParent) return false;
      return true;
    }

    function isEntryActiveInCurrentModule(entry) {
      const active = activeModuleKind();
      if (entry.mod === active) return true;
      if (active === "PAGES" && entry.mod === "DOC") return true;
      if (entry.selector === '.md-item[data-file-open="true"]'
        || entry.selector === '.md-item[data-studio-menu-cmd="studio-save"]'
        || entry.selector === '.md-item[data-studio-menu-cmd="studio-undo"]'
        || entry.selector === '.md-item[data-studio-menu-cmd="studio-redo"]'
        || entry.selector === '.md-item[data-studio-menu-cmd="find"]'
        || entry.selector === '.md-item[data-studio-menu-cmd="print"]'
        || entry.selector === '.md-item[data-studio-menu-cmd="palette"]'
        || entry.selector === "#btn-copilot-toggle") {
        return true;
      }
      return false;
    }

    function activateEntry(entry) {
      close();
      if (!entry || !isEntryActiveInCurrentModule(entry)) return false;
      if (typeof entry.run === "function") {
        try {
          entry.run({ document, host, activeModule: activeModuleKind() });
          return true;
        } catch {
          return false;
        }
      }
      if (typeof entry.selector === "string" && entry.selector) {
        const candidates = Array.from(document?.querySelectorAll?.(entry.selector) || []);
        const target = candidates.find(isElementActionable) || null;
        if (target && typeof target.click === "function") {
          target.click();
          return true;
        }
      }
      return false;
    }

    function renderRows() {
      const tbody = byId("help-index-body");
      const status = byId("help-dialog-status");
      if (!tbody) return [];
      const query = byId("help-search-input")?.value || "";
      const mod = byId("help-module-select")?.value || "ALL";
      const mac = isMacPlatform(document);
      const items = filterEntries(query, mod);
      tbody.replaceChildren();
      for (const entry of items) {
        const actionable = Boolean(typeof entry.run === "function" || entry.selector);
        const tr = document.createElement("tr");
        tr.dataset.helpModule = entry.mod;
        tr.dataset.helpCommand = entry.command;
        tr.dataset.helpActionable = actionable ? "true" : "false";
        if (actionable) tr.setAttribute("tabindex", "0");
        const tdMod = document.createElement("td");
        tdMod.textContent = MODULE_LABELS[entry.mod] || entry.mod;
        const tdCmd = document.createElement("td");
        tdCmd.textContent = entry.command;
        const tdKey = document.createElement("td");
        tdKey.textContent = formatShortcut(entry.shortcut, mac, entry.macShortcut);
        tr.appendChild(tdMod);
        tr.appendChild(tdCmd);
        tr.appendChild(tdKey);
        if (actionable) {
          tr.addEventListener("click", () => {
            activateEntry(entry);
          });
          tr.addEventListener("keydown", (ev) => {
            if (ev.key === "Enter" || ev.key === " ") {
              ev.preventDefault?.();
              ev.stopPropagation?.();
              activateEntry(entry);
            }
          });
        }
        tbody.appendChild(tr);
      }
      if (status) status.textContent = `${items.length}건`;
      return items;
    }

    function restoreFocus() {
      const target = previousFocusEl;
      previousFocusEl = null;
      if (target && typeof target.focus === "function" && target.isConnected !== false) {
        target.focus();
      }
    }

    function bindDialogControls() {
      if (hydratedBound) return;
      const dialog = byId(DIALOG_ID);
      if (!dialog) return;
      hydratedBound = true;
      shellChrome?.enableDialogDrag?.(dialog);
      shellChrome?.enableDialogKeys?.(dialog);
      const searchInput = byId("help-search-input");
      const modSelect = byId("help-module-select");
      searchInput?.addEventListener("input", () => renderRows());
      modSelect?.addEventListener("change", () => renderRows());
      for (const closer of dialog.querySelectorAll("[data-dialog-close]")) {
        closer.addEventListener("click", () => close());
      }
      dialog.addEventListener("keydown", (ev) => {
        if (ev.key === "Escape") {
          ev.preventDefault?.();
          ev.stopPropagation?.();
          close();
        }
      });
      dialog.addEventListener("close", restoreFocus);
    }

    function open(options = {}) {
      const dialog = byId(DIALOG_ID);
      if (!dialog) return false;
      host.__CONSORSOFFICE_DIALOG_LAZY__?.hydrateDialog?.(DIALOG_ID, document);
      bindDialogControls();
      if (!dialog.open) {
        previousFocusEl = document.activeElement || null;
      }
      const searchInput = byId("help-search-input");
      const modSelect = byId("help-module-select");
      if (searchInput && options.query !== undefined) searchInput.value = String(options.query);
      if (modSelect) {
        const nextMod = options.module && Object.hasOwn(MODULE_LABELS, options.module) ? options.module : "ALL";
        modSelect.value = nextMod;
        host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(modSelect);
      }
      renderRows();
      if (typeof dialog.showModal === "function" && !dialog.open) {
        dialog.showModal();
      }
      searchInput?.focus?.();
      return true;
    }

    function close() {
      const dialog = byId(DIALOG_ID);
      if (dialog?.open && typeof dialog.close === "function") {
        dialog.close();
      }
      restoreFocus();
    }

    function bind() {
      if (globalBound || !document) return;
      globalBound = true;
      for (const item of document.querySelectorAll("[data-help-open]")) {
        item.addEventListener("click", (ev) => {
          ev.stopPropagation?.();
          host.__CONSORSOFFICE_CLOSE_MENUS__?.(document);
          open();
        });
      }
      const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
      if (lazy?.onHydrate) lazy.onHydrate(DIALOG_ID, bindDialogControls, document);
      else bindDialogControls();
    }

    const api = Object.freeze({
      bind,
      open,
      close,
      filterEntries,
      formatShortcut,
      isMacPlatform: () => isMacPlatform(document),
      entries: HELP_ENTRIES,
      moduleLabels: MODULE_LABELS,
    });
    host.__CONSORSOFFICE_HELP_DIALOG__ = api;
    return api;
  }

  host.__CONSORSOFFICE_CREATE_HELP_DIALOG__ = createHelpDialog;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
