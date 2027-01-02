(function (host) {
  "use strict";

  // F1 오프라인 내장 도움말 대화상자 (`#help-dialog`).
  // DOC·SHEET·SLIDE·HWP·PDF·PAGES 공식 한국어 명령·단축키 색인을 오프라인 실시간 필터링한다.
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
  });

  const HELP_ENTRIES = Object.freeze([
    // DOC
    { mod: "DOC", command: "새 문서", shortcut: "Ctrl+N" },
    { mod: "DOC", command: "열기", shortcut: "Ctrl+O" },
    { mod: "DOC", command: "저장", shortcut: "Ctrl+S" },
    { mod: "DOC", command: "인쇄", shortcut: "Ctrl+P" },
    { mod: "DOC", command: "실행 취소", shortcut: "Ctrl+Z" },
    { mod: "DOC", command: "다시 실행", shortcut: "Ctrl+Y" },
    { mod: "DOC", command: "찾기", shortcut: "Ctrl+F" },
    { mod: "DOC", command: "바꾸기", shortcut: "Ctrl+H" },
    { mod: "DOC", command: "굵게", shortcut: "Ctrl+B" },
    { mod: "DOC", command: "기울임꼴", shortcut: "Ctrl+I" },
    { mod: "DOC", command: "밑줄", shortcut: "Ctrl+U" },
    { mod: "DOC", command: "링크", shortcut: "Ctrl+K" },
    { mod: "DOC", command: "서식복사", shortcut: "Ctrl+Shift+C" },
    { mod: "DOC", command: "페이지 나누기", shortcut: "Ctrl+Enter" },
    { mod: "DOC", command: "선택 창", shortcut: "Alt+F10" },
    { mod: "DOC", command: "명령 검색", shortcut: "Ctrl+/" },
    { mod: "DOC", command: "코파일럿", shortcut: "Ctrl+Shift+K" },
    { mod: "DOC", command: "도움말", shortcut: "F1" },
    // SHEET
    { mod: "SHEET", command: "수식 표시", shortcut: "Ctrl+`" },
    { mod: "SHEET", command: "이동", shortcut: "Ctrl+G" },
    { mod: "SHEET", command: "셀 서식", shortcut: "Ctrl+1" },
    { mod: "SHEET", command: "자동 필터", shortcut: "Ctrl+Shift+L" },
    { mod: "SHEET", command: "모두 새로 고침", shortcut: "Alt+F5" },
    { mod: "SHEET", command: "찾기 및 바꾸기", shortcut: "Ctrl+H" },
    { mod: "SHEET", command: "하이퍼링크", shortcut: "Ctrl+K" },
    { mod: "SHEET", command: "실행 취소", shortcut: "Ctrl+Z" },
    { mod: "SHEET", command: "다시 실행", shortcut: "Ctrl+Y" },
    // SLIDE
    { mod: "SLIDE", command: "처음부터 슬라이드 쇼", shortcut: "F5" },
    { mod: "SLIDE", command: "현재 슬라이드부터", shortcut: "Shift+F5" },
    { mod: "SLIDE", command: "발표자 보기", shortcut: "Alt+P" },
    { mod: "SLIDE", command: "슬라이드 마스터", shortcut: "Ctrl+Shift+M" },
    { mod: "SLIDE", command: "스마트 가이드", shortcut: "Ctrl+;" },
    { mod: "SLIDE", command: "개체 그룹", shortcut: "Ctrl+G" },
    { mod: "SLIDE", command: "개체 그룹 해제", shortcut: "Ctrl+Shift+G" },
    { mod: "SLIDE", command: "슬라이드 위로 이동", shortcut: "Alt+Up" },
    { mod: "SLIDE", command: "슬라이드 아래로 이동", shortcut: "Alt+Down" },
    // HWP
    { mod: "HWP", command: "글자 모양", shortcut: "Alt+L" },
    { mod: "HWP", command: "문단 모양", shortcut: "Alt+T" },
    { mod: "HWP", command: "편집 용지", shortcut: "F7" },
    { mod: "HWP", command: "표 만들기", shortcut: "Ctrl+N, T" },
    { mod: "HWP", command: "문자표", shortcut: "Ctrl+F10" },
    { mod: "HWP", command: "찾기", shortcut: "Ctrl+F" },
    { mod: "HWP", command: "찾아 바꾸기", shortcut: "Ctrl+H" },
    // PDF
    { mod: "PDF", command: "형광펜·밑줄 주석", shortcut: "Ctrl+Shift+H" },
    { mod: "PDF", command: "90° 회전", shortcut: "Ctrl+Shift+R" },
    { mod: "PDF", command: "지우개", shortcut: "도구 막대" },
    { mod: "PDF", command: "잉크", shortcut: "도구 막대" },
    { mod: "PDF", command: "페이지 분할·병합", shortcut: "도구 메뉴" },
    { mod: "PDF", command: "분할", shortcut: "도구 막대" },
    // PAGES
    { mod: "PAGES", command: "눈금자", shortcut: "Ctrl+R" },
    { mod: "PAGES", command: "레이아웃 보기", shortcut: "Ctrl+Shift+L" },
    { mod: "PAGES", command: "단락 표시", shortcut: "Ctrl+Shift+I" },
    { mod: "PAGES", command: "단어 수", shortcut: "Ctrl+Shift+W" },
    { mod: "PAGES", command: "도형으로 마스크", shortcut: "서식 메뉴" },
    { mod: "PAGES", command: "도구 막대 사용자화", shortcut: "보기 메뉴" },
    { mod: "PAGES", command: "링크", shortcut: "Ctrl+K" },
    { mod: "PAGES", command: "책갈피", shortcut: "Ctrl+Alt+B" },
  ]);

  function filterEntries(query, mod) {
    const q = String(query || "").trim().toLowerCase();
    const targetMod = Object.hasOwn(MODULE_LABELS, mod) ? mod : "ALL";
    return HELP_ENTRIES.filter((entry) => {
      if (targetMod !== "ALL" && entry.mod !== targetMod) return false;
      if (!q) return true;
      const modLabel = (MODULE_LABELS[entry.mod] || entry.mod).toLowerCase();
      return (
        entry.mod.toLowerCase().includes(q)
        || modLabel.includes(q)
        || entry.command.toLowerCase().includes(q)
        || entry.shortcut.toLowerCase().includes(q)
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

    function renderRows() {
      const tbody = byId("help-index-body");
      const status = byId("help-dialog-status");
      if (!tbody) return [];
      const query = byId("help-search-input")?.value || "";
      const mod = byId("help-module-select")?.value || "ALL";
      const items = filterEntries(query, mod);
      tbody.replaceChildren();
      for (const entry of items) {
        const tr = document.createElement("tr");
        tr.dataset.helpModule = entry.mod;
        const tdMod = document.createElement("td");
        tdMod.textContent = MODULE_LABELS[entry.mod] || entry.mod;
        const tdCmd = document.createElement("td");
        tdCmd.textContent = entry.command;
        const tdKey = document.createElement("td");
        tdKey.textContent = entry.shortcut;
        tr.appendChild(tdMod);
        tr.appendChild(tdCmd);
        tr.appendChild(tdKey);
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
      entries: HELP_ENTRIES,
      moduleLabels: MODULE_LABELS,
    });
    host.__CONSORSOFFICE_HELP_DIALOG__ = api;
    return api;
  }

  host.__CONSORSOFFICE_CREATE_HELP_DIALOG__ = createHelpDialog;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
