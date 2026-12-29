// ConsorsOffice 코파일럿 인라인 빠른 편집(Ctrl+Alt+K · 선택 플로팅 바), `/` 슬래시 명령 메뉴 및 Pages 모드 인식.
// 허용 라이선스 오픈소스 에디터의 버블 메뉴·타입어헤드 슬래시 명령·인라인 채팅 트리거 패턴을 바닐라 DOM 구조로 구현했다.

(function (host) {
  "use strict";

  const MAX_PAGES_LOSS_ITEMS = 16;
  const MAX_SLASH_QUERY_LEN = 32;

  // `.pages` 쓰기 손실 항목(`pages_write_loss` · `doc_save_loss`) 단일 진실 표(배열 인덱스가 비트 위치).
  const PAGES_LOSS_RULES = Object.freeze([
    Object.freeze({ label: "목차", match: (_el, _tag, ds, cls) => Boolean(cls?.contains?.("eo-doc-toc") || ds?.eoToc !== undefined) }),
    Object.freeze({ label: "내부 목차 링크", match: (el, tag) => tag === "A" && String(el.getAttribute?.("href") || "").startsWith("#_Toc") }),
    Object.freeze({ label: "구역 나누기", match: (_el, _tag, ds) => ds?.eoSectionBreak !== undefined }),
    Object.freeze({ label: "문단 테두리·음영", match: (_el, _tag, ds) => ds?.eoBorder !== undefined || ds?.eoShade !== undefined }),
    Object.freeze({ label: "탭 정지", match: (_el, _tag, ds, cls) => Boolean(ds?.eoTabs !== undefined || cls?.contains?.("eo-tab")) }),
    Object.freeze({ label: "드롭 캡", match: (_el, _tag, ds) => ds?.eoDropcap !== undefined }),
    Object.freeze({ label: "텍스트 상자", match: (_el, _tag, _ds, cls) => Boolean(cls?.contains?.("eo-textbox")) }),
    Object.freeze({ label: "메모", match: (_el, tag, ds, _cls, inComments) => ds?.eoCommentId !== undefined || (tag === "ARTICLE" && inComments) }),
    Object.freeze({ label: "변경 내용 추적", editorMatch: (editor) => editor.dataset?.eoTrackChanges === "true", match: (_el, tag, ds) => (tag === "INS" || tag === "DEL") && ds?.eoRevId !== undefined }),
    Object.freeze({
      label: "각주·미주",
      match: (_el, tag, ds) =>
        (tag === "SUP" && (ds?.eoNoteKind === "footnote" || ds?.eoNoteKind === "endnote"))
        || (tag === "SECTION" && (ds?.eoNotes === "footnote" || ds?.eoNotes === "endnote")),
    }),
    Object.freeze({ label: "도형 마스크", match: (_el, _tag, ds) => Boolean(ds?.eoImageMask && ds.eoImageMask !== "none") }),
    Object.freeze({ label: "개체 그룹·잠금", match: (_el, _tag, ds) => Boolean(ds?.eoObjGroup || ds?.eoObjLocked === "1" || ds?.eoObjLocked === "true") }),
    Object.freeze({ label: "차트", match: (_el, tag, _ds, cls) => Boolean(tag === "FIGURE" && cls?.contains?.("eo-doc-chart")) }),
    Object.freeze({ label: "표 안 그림", match: (_el, tag, _ds, _cls, _inComments, inTableCell) => tag === "IMG" && inTableCell }),
  ]);
  const ALL_LOSS_MASK = (1 << PAGES_LOSS_RULES.length) - 1;
  const PAGES_LOSS_CACHE = new WeakMap();

  // `PAGES_LOSS_RULES`가 실제로 읽는 속성만 감시한다(`data-eo-pg`·`style` 제외, 쪽 나눔이 Pages 손실 캐시를 무효화하지 않는다).
  const PAGES_LOSS_ATTR_FILTER = Object.freeze([
    "class", "href", "data-eo-toc", "data-eo-section-break", "data-eo-border", "data-eo-shade",
    "data-eo-tabs", "data-eo-dropcap", "data-eo-comment-id", "data-eo-comments", "data-eo-track-changes",
    "data-eo-rev-id", "data-eo-note-kind", "data-eo-notes", "data-eo-image-mask", "data-eo-obj-group",
    "data-eo-obj-locked", "data-eo-doc-flavor",
  ]);

  function getPagesLossCache(document) {
    if (!document || typeof document !== "object") return null;
    let entry = PAGES_LOSS_CACHE.get(document);
    if (!entry) {
      entry = {
        editor: null,
        flavor: "",
        trackChanges: "",
        items: [],
        dirty: true,
        deferredDirty: false,
        observedEditor: null,
        observer: null,
        unsubBatch: null,
      };
      PAGES_LOSS_CACHE.set(document, entry);
    }
    return entry;
  }

  function markPagesLossDirty(document) {
    const entry = PAGES_LOSS_CACHE.get(document);
    if (entry) entry.dirty = true;
  }

  function ensurePagesLossObserver(document, editor, entry) {
    if (!entry || !editor || typeof host.MutationObserver !== "function") return;
    if (entry.observedEditor === editor && entry.observer) return;
    if (entry.observer) {
      try { entry.observer.disconnect(); } catch {}
    }
    if (typeof entry.unsubBatch === "function") {
      try { entry.unsubBatch(); } catch {}
      entry.unsubBatch = null;
    }
    try {
      const docBatch = host.__CONSORSOFFICE_DOC_BATCH__;
      const obs = new host.MutationObserver(() => {
        if (docBatch?.isBatchActive?.(editor)) {
          entry.deferredDirty = true;
          return;
        }
        entry.dirty = true;
      });
      obs.observe(editor, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: PAGES_LOSS_ATTR_FILTER,
      });
      if (typeof docBatch?.onBatchEnd === "function") {
        entry.unsubBatch = docBatch.onBatchEnd(editor, () => {
          if (entry.deferredDirty) {
            entry.deferredDirty = false;
            entry.dirty = true;
          }
        });
      }
      entry.observer = obs;
      entry.observedEditor = editor;
    } catch {
      entry.observer = null;
      entry.observedEditor = null;
      entry.unsubBatch = null;
    }
  }

  const SLASH_COMMANDS = Object.freeze([
    { id: "inline", label: "코파일럿 편집…", prompt: "내용을 편집해 줘", icon: "message-square", keywords: ["편집", "코파일럿", "inline", "edit", "ai"] },
    { id: "rewrite", command: "rewrite", label: "다시 쓰기", prompt: "내용을 다시 써 줘", icon: "pencil", keywords: ["다시", "다듬기", "rewrite"] },
    { id: "summarize", command: "summarize", label: "요약", prompt: "내용을 요약해 줘", icon: "file-doc", keywords: ["요약", "summarize", "summary"] },
    { id: "shorten", command: "shorten", label: "더 짧게", prompt: "내용을 더 짧게 다듬어 줘", icon: "text-cursor", keywords: ["짧게", "줄이기", "shorten"] },
    { id: "lengthen", command: "lengthen", label: "더 길게", prompt: "내용을 더 길게 써 줘", icon: "text-cursor", keywords: ["길게", "늘리기", "lengthen"] },
    { id: "fix_spelling", command: "fix_spelling", label: "맞춤법 수정", prompt: "맞춤법을 고쳐 줘", icon: "pencil", keywords: ["맞춤법", "교정", "spelling", "grammar"] },
    { id: "translate", command: "translate", label: "번역", prompt: "영어로 번역해 줘", icon: "message-square", keywords: ["번역", "translate"] },
    { id: "visualize_table", command: "visualize_table", label: "표로 시각화", prompt: "표를 시각화해 줘", icon: "table", keywords: ["표", "시각화", "table"] },
    { id: "continue", label: "이어 쓰기", prompt: "이어서 써 줘", icon: "pencil", keywords: ["이어", "계속", "초안", "continue", "write"] },
  ]);

  const SHEET_SELECTION_COMMANDS = Object.freeze([
    { id: "sheet_formula", label: "수식 생성", prompt: "선택한 범위에 맞는 수식을 생성해 줘" },
    { id: "sheet_unmerge_fill", label: "병합셀 채우기", prompt: "선택한 범위의 병합된 셀을 해제하고 위 값으로 채워 줘" },
    { id: "sheet_normalize", label: "열 정리", prompt: "선택한 열의 날짜·숫자·공백 형식을 정리해 줘" },
    { id: "sheet_explain_error", label: "오류 설명", prompt: "선택한 범위의 수식 오류 원인과 해결 방법을 설명해 줘" },
  ]);

  const PAGES_SHORTCUT_HINT = Object.freeze({
    mac: "새 메모 ⇧⌘K · 인라인 편집 ⌥⌘K",
    other: "새 메모 Ctrl+Shift+K · 인라인 편집 Ctrl+Alt+K",
  });

  function isMacEnv() {
    const plat = String(host.navigator?.platform || host.navigator?.userAgent || "");
    return /Mac|iPhone|iPad|iPod/i.test(plat);
  }

  function isPagesMode(document, mod) {
    if (mod !== "DOC") return false;
    const app = document?.getElementById?.("app");
    if (app?.dataset?.hwpEmbed === "true" || app?.dataset?.windowKind === "start") return false;
    return document?.getElementById?.("doc-editor")?.dataset?.eoDocFlavor === "pages";
  }

  function collectPagesLossItems(document, opts) {
    const editor = document?.getElementById?.("doc-editor");
    const flavor = String(editor?.dataset?.eoDocFlavor || "");
    const cache = getPagesLossCache(document);
    if (!editor || flavor !== "pages") {
      if (cache) {
        cache.editor = editor || null;
        cache.flavor = flavor;
        cache.items = [];
        cache.dirty = true;
      }
      return [];
    }
    const trackChanges = String(editor.dataset?.eoTrackChanges || "");
    if (cache) {
      ensurePagesLossObserver(document, editor, cache);
      if (cache.observer?.takeRecords?.().length > 0) cache.dirty = true;
    }
    if (
      cache
      && opts?.cached
      && !opts?.force
      && !cache.dirty
      && cache.editor === editor
      && cache.flavor === flavor
      && cache.trackChanges === trackChanges
    ) {
      return cache.items;
    }
    let mask = 0;
    for (let i = 0; i < PAGES_LOSS_RULES.length; i += 1) {
      if (PAGES_LOSS_RULES[i].editorMatch?.(editor)) mask |= 1 << i;
    }
    const walk = (parent, inComments, inBodyTable, inTableCell) => {
      if (mask === ALL_LOSS_MASK) return;
      const children = parent?.children || parent?.childNodes || [];
      for (const el of children) {
        if (!el || el.nodeType !== 1) continue;
        const tag = String(el.tagName || "").toUpperCase();
        const ds = el.dataset;
        const cls = el.classList;
        for (let i = 0; i < PAGES_LOSS_RULES.length; i += 1) {
          const bit = 1 << i;
          if ((mask & bit) === 0 && PAGES_LOSS_RULES[i].match(el, tag, ds, cls, inComments, inTableCell)) {
            mask |= bit;
            if (mask === ALL_LOSS_MASK) return;
          }
        }
        const nextComments = inComments || (tag === "SECTION" && ds?.eoComments !== undefined);
        const nextBodyTable = tag === "TABLE" ? !cls?.contains?.("eo-doc-chart-data") : inBodyTable;
        const nextTableCell = inTableCell || (nextBodyTable && (tag === "TD" || tag === "TH"));
        walk(el, nextComments, nextBodyTable, nextTableCell);
      }
    };
    walk(editor, false, false, false);
    const found = [];
    for (let i = 0; i < PAGES_LOSS_RULES.length && found.length < MAX_PAGES_LOSS_ITEMS; i += 1) {
      if (mask & (1 << i)) found.push(PAGES_LOSS_RULES[i].label);
    }
    Object.freeze(found);
    if (cache) {
      cache.editor = editor;
      cache.flavor = flavor;
      cache.trackChanges = trackChanges;
      cache.items = found;
      cache.dirty = false;
    }
    return found;
  }

  function docFlavorMeta(document) {
    const editor = document?.getElementById?.("doc-editor");
    if (!editor || editor.dataset?.eoDocFlavor !== "pages") return null;
    const lossItems = collectPagesLossItems(document, { force: true });
    return lossItems.length > 0 ? { flavor: "pages", pagesLossItems: lossItems } : { flavor: "pages" };
  }

  function syncPagesBadge(document, mod, opts) {
    const row = document?.getElementById?.("copilot-pages-row");
    const labelEl = document?.getElementById?.("copilot-pages-badge");
    const lossEl = document?.getElementById?.("copilot-pages-loss");
    if (!row || !labelEl) return;
    if (!isPagesMode(document, mod)) {
      markPagesLossDirty(document);
      row.hidden = true;
      return;
    }
    const lossItems = collectPagesLossItems(document, opts);
    const shortcutHint = isMacEnv() ? PAGES_SHORTCUT_HINT.mac : PAGES_SHORTCUT_HINT.other;
    if (labelEl.textContent !== "Pages") labelEl.textContent = "Pages";
    if (labelEl.title !== shortcutHint) labelEl.title = shortcutHint;
    if (lossEl) {
      const nextText = lossItems.length > 0
        ? "저장 제외 " + lossItems.length + "종: " + lossItems.slice(0, 3).join(", ") + (lossItems.length > 3 ? " 외" : "")
        : shortcutHint;
      const nextTitle = lossItems.length > 0 ? lossItems.join(", ") : shortcutHint;
      if (lossEl.textContent !== nextText) lossEl.textContent = nextText;
      if (lossEl.title !== nextTitle) lossEl.title = nextTitle;
      lossEl.hidden = false;
    }
    row.hidden = false;
  }

  function docBlocksOf(editor) {
    if (host.__CONSORSOFFICE_COPILOT_DOC_HTML__?.docBlocksOf) {
      return host.__CONSORSOFFICE_COPILOT_DOC_HTML__.docBlocksOf(editor);
    }
    return Array.from(editor?.querySelectorAll?.("p, h1, h2, h3, h4, ul, ol, blockquote, table") || [])
      .filter((el) => el.parentElement === editor && !el.hidden && !el.classList.contains("manuscript-notice"));
  }

  function blockIndexOfNode(node, editor) {
    let cur = node && node.nodeType === 1 ? node : node?.parentElement;
    while (cur && cur.parentElement !== editor) cur = cur.parentElement;
    return cur ? docBlocksOf(editor).indexOf(cur) : -1;
  }

  function isSlashDisallowedNode(node, editor) {
    let cur = node && node.nodeType === 1 ? node : node?.parentElement;
    while (cur && cur !== editor) {
      const tag = String(cur.tagName || "").toUpperCase();
      if (cur.getAttribute?.("contenteditable") === "false") return true;
      if (tag === "SECTION" && (cur.dataset?.eoComments !== undefined || cur.dataset?.eoNotes !== undefined)) return true;
      if (cur.classList?.contains?.("eo-doc-toc") || cur.classList?.contains?.("eo-math") || cur.dataset?.eoHf !== undefined) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  // 같은 블록 안에서 현재 텍스트 노드 바로 앞 형제에 비공백 문자가 붙어 있으면(예: `<strong>1</strong>/2`) 슬래시 트리거로 보지 않는다.
  function prevCharBeforeNodeInBlock(node, editor) {
    let cur = node;
    while (cur && cur !== editor) {
      let prev = cur.previousSibling;
      while (prev) {
        const text = String(prev.textContent || "");
        if (text.length > 0) return text[text.length - 1];
        prev = prev.previousSibling;
      }
      const parent = cur.parentElement;
      if (!parent || parent === editor) break;
      const pTag = String(parent.tagName || "").toUpperCase();
      if (pTag === "P" || pTag === "DIV" || pTag === "LI" || pTag === "TD" || pTag === "TH" || pTag === "BLOCKQUOTE" || /^H[1-6]$/.test(pTag)) {
        break;
      }
      cur = parent;
    }
    return "";
  }

  function isDocEditable(document) {
    const app = document.getElementById("app");
    if (app?.dataset?.docReading) return false;
    const editor = document.getElementById("doc-editor");
    if (!editor) return false;
    if (editor.getAttribute?.("contenteditable") === "false") return false;
    if (host.__CONSORSOFFICE_DOC_REVIEW_PANE__?.isRestricted?.(document)) return false;
    return true;
  }

  function fallbackAnchorRect(document, mod) {
    const sel = host.getSelection?.();
    if (sel && sel.rangeCount > 0) {
      const rect = sel.getRangeAt(0)?.getBoundingClientRect?.();
      if (rect && (rect.width > 0 || rect.height > 0 || rect.top > 0 || rect.left > 0)) return rect;
    }
    const targetId = mod === "SHEET" ? "sheet-grid" : mod === "SLIDE" ? "slide-stage" : "doc-editor";
    const el = document.getElementById(targetId) || document.getElementById("editor-area") || document.body;
    const r = el?.getBoundingClientRect?.();
    if (r && (r.width > 0 || r.height > 0)) {
      return { left: r.left + 24, right: r.left + 240, top: r.top + 36, bottom: r.top + 56, width: 216, height: 20 };
    }
    return { left: 80, right: 320, top: 120, bottom: 140, width: 240, height: 20 };
  }

  // 작성기·인라인 입력칸의 `/` 명령 목록. 항목을 고르면 입력값에 명령 안내 문장을 넣고 초점을 입력칸에 남긴다.
  function createComposerSlashController(deps) {
    const { document, textarea, menuEl, getAnchorBox, preferred = "up" } = deps;
    const view = document.defaultView || host;
    const icons = host.__CONSORSOFFICE_ICONS__;
    const popup = host.__CONSORSOFFICE_COPILOT_POPUP__;
    const mentionsApi = host.__CONSORSOFFICE_COPILOT_MENTIONS__;

    let openMatch = null;
    let visibleOptions = [];
    let activeIdx = 0;
    let composing = false;

    function closeMenu() {
      openMatch = null;
      visibleOptions = [];
      activeIdx = 0;
      if (!menuEl) return;
      menuEl.hidden = true;
      textarea?.setAttribute?.("aria-expanded", "false");
      textarea?.removeAttribute?.("aria-activedescendant");
    }

    function syncActive() {
      if (!menuEl) return;
      const opts = Array.from(menuEl.querySelectorAll('[role="option"]'));
      opts.forEach((el, idx) => {
        const active = idx === activeIdx;
        el.setAttribute("aria-selected", active ? "true" : "false");
        if (active) {
          if (el.id) textarea?.setAttribute?.("aria-activedescendant", el.id);
          el.scrollIntoView?.({ block: "nearest" });
        }
      });
    }

    function chooseOption(option) {
      if (!option || !openMatch || !textarea) return;
      const match = openMatch;
      const val = String(textarea.value || "");
      const insert = String(option.prompt || option.label || "");
      const next = val.slice(0, match.start) + insert + val.slice(match.end);
      const caret = match.start + insert.length;
      closeMenu();
      textarea.value = next;
      if (typeof textarea.setSelectionRange === "function") {
        textarea.setSelectionRange(caret, caret);
      } else {
        textarea.selectionStart = caret;
        textarea.selectionEnd = caret;
      }
      textarea.dispatchEvent?.(typeof view.Event === "function" ? new view.Event("input", { bubbles: true }) : { type: "input", target: textarea });
      textarea.focus?.();
    }

    function renderMenu() {
      if (!menuEl || !textarea) return;
      if (visibleOptions.length === 0) {
        closeMenu();
        return;
      }
      activeIdx = Math.max(0, Math.min(activeIdx, visibleOptions.length - 1));
      const menuId = menuEl.id || "copilot-composer-slash-menu";
      const nodes = visibleOptions.map((opt, idx) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.id = `${menuId}-opt-${idx}`;
        btn.className = "eo-copilot-popup-item eo-copilot-slash-option";
        btn.setAttribute("role", "option");
        btn.setAttribute("aria-selected", idx === activeIdx ? "true" : "false");
        btn.dataset.slashId = opt.id;
        const icon = document.createElement("span");
        icon.className = "eo-copilot-popup-icon";
        icon.setAttribute("aria-hidden", "true");
        icons?.setIcon?.(document, icon, opt.icon || "message-square");
        const txt = document.createElement("span");
        txt.textContent = opt.label;
        btn.appendChild(icon);
        btn.appendChild(txt);
        btn.addEventListener("mousedown", (ev) => ev.preventDefault());
        btn.addEventListener("mouseenter", () => {
          activeIdx = idx;
          syncActive();
        });
        btn.addEventListener("click", () => chooseOption(opt));
        return btn;
      });
      menuEl.replaceChildren(...nodes);
      menuEl.hidden = false;
      textarea.setAttribute("aria-expanded", "true");
      textarea.setAttribute("aria-controls", menuId);
      if (nodes[activeIdx]?.id) textarea.setAttribute("aria-activedescendant", nodes[activeIdx].id);
      const box = (getAnchorBox ? getAnchorBox() : null) || textarea.getBoundingClientRect?.();
      if (box && popup?.placeMenu) {
        popup.placeMenu({ view, menu: menuEl, box, preferred, align: "start", gap: 6 });
      }
    }

    function evaluateTrigger() {
      if (!textarea || !menuEl || composing) return;
      const val = String(textarea.value || "");
      const pos = Number.isInteger(textarea.selectionStart) ? textarea.selectionStart : val.length;
      const before = val.slice(0, pos);
      const match = mentionsApi?.findTriggerMatch?.(before, "/", { startOfLine: false, maxQueryLen: MAX_SLASH_QUERY_LEN });
      if (!match) {
        closeMenu();
        return;
      }
      // 열려 있는 `@` 멘션 질의가 있으면 그쪽이 최신 트리거이므로 명령 목록을 겹쳐 띄우지 않는다.
      if (mentionsApi?.findTriggerMatch?.(before, "@", { startOfLine: false, maxQueryLen: 40 })) {
        closeMenu();
        return;
      }
      const q = match.query.toLowerCase();
      const options = q
        ? SLASH_COMMANDS.filter((c) => c.label.toLowerCase().includes(q) || c.keywords.some((k) => k.includes(q)))
        : [...SLASH_COMMANDS];
      if (options.length === 0) {
        closeMenu();
        return;
      }
      openMatch = match;
      visibleOptions = options;
      activeIdx = 0;
      renderMenu();
    }

    function handleKeydown(ev) {
      if (!menuEl || menuEl.hidden || visibleOptions.length === 0) return false;
      if (ev.isComposing || ev.keyCode === 229 || composing) return false;
      if (ev.key === "ArrowDown") {
        ev.preventDefault();
        activeIdx = (activeIdx + 1) % visibleOptions.length;
        syncActive();
        return true;
      }
      if (ev.key === "ArrowUp") {
        ev.preventDefault();
        activeIdx = (activeIdx - 1 + visibleOptions.length) % visibleOptions.length;
        syncActive();
        return true;
      }
      if (ev.key === "Home") {
        ev.preventDefault();
        activeIdx = 0;
        syncActive();
        return true;
      }
      if (ev.key === "End") {
        ev.preventDefault();
        activeIdx = visibleOptions.length - 1;
        syncActive();
        return true;
      }
      if (ev.key === "Escape") {
        ev.preventDefault();
        closeMenu();
        return true;
      }
      if ((ev.key === "Enter" && !ev.shiftKey) || ev.key === "Tab") {
        ev.preventDefault();
        chooseOption(visibleOptions[activeIdx]);
        return true;
      }
      return false;
    }

    function bind() {
      if (!textarea) return;
      textarea.addEventListener("compositionstart", () => { composing = true; closeMenu(); });
      textarea.addEventListener("compositionend", () => { composing = false; evaluateTrigger(); });
      textarea.addEventListener("input", () => evaluateTrigger());
      textarea.addEventListener("click", () => evaluateTrigger());
      textarea.addEventListener("keyup", (ev) => {
        if (menuEl && !menuEl.hidden && (ev.key === "ArrowLeft" || ev.key === "ArrowRight" || ev.key === "Home" || ev.key === "End")) evaluateTrigger();
      });
      document.addEventListener("mousedown", (ev) => {
        if (!menuEl || menuEl.hidden) return;
        if (!menuEl.contains(ev.target) && !textarea.contains(ev.target)) closeMenu();
      });
    }

    return { bind, closeMenu, evaluateTrigger, handleKeydown, isMenuOpen: () => Boolean(menuEl && !menuEl.hidden) };
  }

  function createInlineController(deps) {
    const {
      document,
      getActiveModule,
      isModuleSupported,
      isRunning,
      copilotActions,
      selectionCommands,
      isImeComposing,
      sheetDataStore,
      slideDeckState,
      onRunRequest,
      onOpenPanelOnly,
      onNotify,
    } = deps;

    const view = document.defaultView || host;
    const icons = host.__CONSORSOFFICE_ICONS__;
    const popup = host.__CONSORSOFFICE_COPILOT_POPUP__;
    const mentionsApi = host.__CONSORSOFFICE_COPILOT_MENTIONS__;
    const byId = (id) => document.getElementById(id);

    let inlineOpen = false;
    let inlineState = null;
    let previousFocus = null;
    let inlineMentions = null;
    let inlineSlash = null;

    let slashOpen = false;
    let slashCtx = null;
    let slashOptions = [];
    let slashActiveIdx = 0;
    let editorComposing = false;

    function captureInlineTarget(mod) {
      const direct = copilotActions.getCommandTarget(mod);
      if (direct) return direct;
      if (mod === "DOC") {
        const editor = byId("doc-editor");
        const sel = host.getSelection?.();
        if (editor && sel && sel.rangeCount > 0 && editor.contains(sel.getRangeAt(0).startContainer)) {
          const idx = blockIndexOfNode(sel.getRangeAt(0).startContainer, editor);
          if (idx >= 0) {
            return { selection: { range: "문단 " + (idx + 1), paragraphIndex: idx, paragraphEnd: idx } };
          }
        }
      }
      return null;
    }

    function closeInline(restoreFocus = false) {
      const bar = byId("copilot-inline-bar");
      inlineSlash?.closeMenu?.();
      if (!inlineOpen && (!bar || bar.hidden)) return;
      inlineOpen = false;
      inlineState = null;
      inlineMentions?.closeMenu();
      inlineMentions?.clear();
      if (bar) bar.hidden = true;
      if (restoreFocus && previousFocus?.focus) previousFocus.focus();
      previousFocus = null;
    }

    function openInline(options = {}) {
      const mod = getActiveModule();
      if (!isModuleSupported(mod)) return false;
      if (mod === "PDF") {
        onOpenPanelOnly?.();
        return true;
      }
      if (mod === "DOC" && !isDocEditable(document)) {
        onNotify?.("읽기 전용 문서에서는 편집할 수 없습니다");
        return false;
      }
      if (isRunning?.()) {
        onOpenPanelOnly?.();
        return false;
      }
      closeSlash();
      inlineSlash?.closeMenu?.();
      const miniBar = byId("doc-mini-toolbar");
      if (miniBar) miniBar.hidden = true;

      const bar = byId("copilot-inline-bar");
      const input = byId("copilot-inline-input");
      const targetChip = byId("copilot-inline-target");
      const pagesChip = byId("copilot-inline-pages");
      const chipsRow = byId("copilot-inline-chips");
      if (!bar || !input) return false;

      previousFocus = document.activeElement;
      const target = options.target !== undefined
        ? options.target
        : (captureInlineTarget(mod) || (mod === "SHEET" || mod === "HWP"
          ? { selection: { range: copilotActions?.getSelectionLabel?.(mod) || (mod === "SHEET" ? "A1" : "현재 문서") } }
          : null));
      const label = target?.selection?.range || copilotActions.getSelectionLabel(mod) || (mod === "DOC" ? "현재 문서" : mod);
      inlineState = { mod, target, label };
      inlineOpen = true;

      if (targetChip) targetChip.textContent = label;
      if (pagesChip) {
        if (isPagesMode(document, mod)) {
          const lossItems = collectPagesLossItems(document, { force: true });
          const shortcutHint = isMacEnv() ? PAGES_SHORTCUT_HINT.mac : PAGES_SHORTCUT_HINT.other;
          pagesChip.textContent = lossItems.length > 0 ? "Pages · 저장 제외 " + lossItems.length + "종" : "Pages";
          pagesChip.title = lossItems.length > 0 ? lossItems.join(", ") + " · " + shortcutHint : shortcutHint;
          pagesChip.hidden = false;
        } else {
          pagesChip.hidden = true;
        }
      }

      if (chipsRow) {
        const showChips = Boolean(target && (mod === "DOC" || mod === "HWP" || mod === "SHEET" || mod === "SLIDE"));
        chipsRow.hidden = !showChips;
        if (showChips) {
          const cmds = mod === "SHEET"
            ? SHEET_SELECTION_COMMANDS
            : (selectionCommands || []).filter((c) => !c.docOnly || mod === "DOC");
          const nodes = cmds.map(({ id, label: cmdLabel, prompt: cmdPrompt }) => {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "eo-copilot-chip-btn";
            btn.dataset.inlineCmd = id;
            btn.textContent = cmdLabel;
            btn.addEventListener("mousedown", (ev) => ev.preventDefault());
            btn.addEventListener("click", () => {
              const st = inlineState;
              const mentions = inlineMentions?.getMentions?.() || [];
              const images = inlineMentions?.getImages?.() || [];
              closeInline(false);
              if (st) onRunRequest?.({ prompt: cmdPrompt || cmdLabel, command: id, target: st.target, mode: "edit", mod: st.mod, mentions, ...(images.length > 0 ? { images } : {}) });
            });
            return btn;
          });
          chipsRow.replaceChildren(...nodes);
        }
      }

      input.value = String(options.initialPrompt || "");
      syncInlineSendState();
      bar.hidden = false;
      const box = options.anchorRect || fallbackAnchorRect(document, mod);
      if (popup?.placeMenu) {
        popup.placeMenu({ view, menu: bar, box, preferred: "down", align: "start", gap: 6 });
      }
      input.focus?.();
      return true;
    }

    function syncInlineSendState() {
      const input = byId("copilot-inline-input");
      const btn = byId("btn-copilot-inline-send");
      if (btn) btn.disabled = !String(input?.value || "").trim();
    }

    function submitInline() {
      const input = byId("copilot-inline-input");
      const prompt = String(input?.value || "").trim();
      if (!prompt || !inlineState) return false;
      const st = inlineState;
      const mentions = inlineMentions?.getMentions?.() || [];
      const images = inlineMentions?.getImages?.() || [];
      closeInline(false);
      onRunRequest?.({ prompt, target: st.target, mode: "edit", mod: st.mod, mentions, ...(images.length > 0 ? { images } : {}) });
      return true;
    }

    function closeSlash() {
      const menu = byId("copilot-slash-menu");
      slashOpen = false;
      slashCtx = null;
      slashOptions = [];
      slashActiveIdx = 0;
      if (menu) menu.hidden = true;
    }

    function syncSlashActive() {
      const menu = byId("copilot-slash-menu");
      if (!menu) return;
      const opts = Array.from(menu.querySelectorAll('[role="option"]'));
      opts.forEach((el, idx) => {
        const active = idx === slashActiveIdx;
        el.setAttribute("aria-selected", active ? "true" : "false");
        if (active) el.scrollIntoView?.({ block: "nearest" });
      });
    }

    function removeSlashTrigger(ctx) {
      if (!ctx?.node || ctx.node.nodeType !== 3) return;
      const data = String(ctx.node.data || "");
      const start = Math.max(0, Math.min(ctx.start, data.length));
      const end = Math.max(start, Math.min(ctx.end, data.length));
      ctx.node.data = data.slice(0, start) + data.slice(end);
      const sel = host.getSelection?.();
      if (sel && document.createRange) {
        const range = document.createRange();
        range.setStart(ctx.node, start);
        range.setEnd(ctx.node, start);
        sel.removeAllRanges?.();
        sel.addRange?.(range);
      }
      const editor = byId("doc-editor");
      if (editor?.dispatchEvent) {
        editor.dispatchEvent(typeof view.Event === "function" ? new view.Event("input", { bubbles: true }) : { type: "input", target: editor });
      }
    }

    function resolveSlashParagraphTarget(editor, blockIdx) {
      const blocks = docBlocksOf(editor);
      if (blockIdx >= 0 && blockIdx < blocks.length && String(blocks[blockIdx]?.textContent || "").trim()) {
        return { selection: { range: "문단 " + (blockIdx + 1), paragraphIndex: blockIdx, paragraphEnd: blockIdx } };
      }
      for (let i = Math.min(blockIdx - 1, blocks.length - 1); i >= 0; i -= 1) {
        if (String(blocks[i]?.textContent || "").trim()) {
          return { selection: { range: "문단 " + (i + 1), paragraphIndex: i, paragraphEnd: i } };
        }
      }
      return null;
    }

    function executeSlashOption(option) {
      if (!option || !slashCtx) return;
      const ctx = slashCtx;
      closeSlash();
      removeSlashTrigger(ctx);

      const editor = byId("doc-editor");
      const target = resolveSlashParagraphTarget(editor, ctx.blockIdx);
      if (option.id === "inline") {
        openInline({ target, anchorRect: ctx.anchorRect });
        return;
      }
      if (option.id === "continue") {
        onRunRequest?.({ prompt: "현재 문단 뒤를 자연스럽게 이어 써 주세요.", target, mode: "edit", mod: "DOC", mentions: [] });
        return;
      }
      if (option.command) {
        if (target) {
          onRunRequest?.({ prompt: option.label, command: option.command, target, mode: "edit", mod: "DOC", mentions: [] });
        } else if (option.command === "summarize") {
          onRunRequest?.({ prompt: "문서의 핵심 내용을 요약해 주세요.", mode: "edit", mod: "DOC", mentions: [] });
        } else {
          openInline({ target: null, initialPrompt: option.label + " ", anchorRect: ctx.anchorRect });
        }
      }
    }

    function renderSlashMenu(anchorRect) {
      const menu = byId("copilot-slash-menu");
      if (!menu) return;
      if (slashOptions.length === 0) {
        closeSlash();
        return;
      }
      slashActiveIdx = Math.max(0, Math.min(slashActiveIdx, slashOptions.length - 1));
      const nodes = slashOptions.map((opt, idx) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "eo-copilot-popup-item eo-copilot-slash-option";
        btn.setAttribute("role", "option");
        btn.setAttribute("aria-selected", idx === slashActiveIdx ? "true" : "false");
        btn.dataset.slashId = opt.id;
        const icon = document.createElement("span");
        icon.className = "eo-copilot-popup-icon";
        icon.setAttribute("aria-hidden", "true");
        icons?.setIcon?.(document, icon, opt.icon || "message-square");
        const txt = document.createElement("span");
        txt.textContent = opt.label;
        btn.appendChild(icon);
        btn.appendChild(txt);
        btn.addEventListener("mousedown", (ev) => ev.preventDefault());
        btn.addEventListener("mouseenter", () => {
          slashActiveIdx = idx;
          syncSlashActive();
        });
        btn.addEventListener("click", () => executeSlashOption(opt));
        return btn;
      });
      menu.replaceChildren(...nodes);
      menu.hidden = false;
      slashOpen = true;
      if (popup?.placeMenu) {
        popup.placeMenu({ view, menu, box: anchorRect, preferred: "down", align: "start", gap: 6 });
      }
    }

    function evaluateSlashTrigger() {
      if (getActiveModule() !== "DOC" || !isDocEditable(document) || editorComposing || isImeComposing?.() || inlineOpen) {
        closeSlash();
        return;
      }
      const editor = byId("doc-editor");
      const sel = host.getSelection?.();
      if (!editor || !sel || sel.rangeCount === 0 || !sel.isCollapsed) {
        closeSlash();
        return;
      }
      const range = sel.getRangeAt(0);
      if (!editor.contains(range.startContainer) || range.startContainer.nodeType !== 3 || isSlashDisallowedNode(range.startContainer, editor)) {
        closeSlash();
        return;
      }
      const node = range.startContainer;
      const offset = Number(range.startOffset) || 0;
      const before = String(node.data || "").slice(0, offset);
      const match = mentionsApi?.findTriggerMatch?.(before, "/", { startOfLine: false, maxQueryLen: MAX_SLASH_QUERY_LEN });
      if (!match) {
        closeSlash();
        return;
      }
      if (match.start === 0) {
        const prevCh = prevCharBeforeNodeInBlock(node, editor);
        if (prevCh && !/[\s(\u00A0]/.test(prevCh)) {
          closeSlash();
          return;
        }
      }
      const q = match.query.toLowerCase();
      slashOptions = q
        ? SLASH_COMMANDS.filter((c) => c.label.toLowerCase().includes(q) || c.keywords.some((k) => k.includes(q)))
        : [...SLASH_COMMANDS];
      if (slashOptions.length === 0) {
        closeSlash();
        return;
      }
      const rect = range.getBoundingClientRect?.();
      const anchorRect = rect && (rect.width > 0 || rect.height > 0 || rect.top > 0 || rect.left > 0)
        ? rect
        : fallbackAnchorRect(document, "DOC");
      slashCtx = {
        node,
        start: match.start,
        end: match.end,
        blockIdx: blockIndexOfNode(node, editor),
        anchorRect,
      };
      slashActiveIdx = 0;
      renderSlashMenu(anchorRect);
    }

    function bind() {
      const input = byId("copilot-inline-input");
      const sendBtn = byId("btn-copilot-inline-send");
      const closeBtn = byId("btn-copilot-inline-close");
      const bar = byId("copilot-inline-bar");
      const editor = byId("doc-editor");

      if (input && mentionsApi?.createMentionController) {
        inlineMentions = mentionsApi.createMentionController({
          document,
          textarea: input,
          menuEl: byId("copilot-inline-mention-menu"),
          chipRowEl: byId("copilot-inline-mentions"),
          menuPreferred: "down",
          getAnchorBox: () => byId("copilot-inline-bar")?.getBoundingClientRect?.(),
          skipKeydownBind: true,
          getActiveModule,
          copilotActions,
          sheetDataStore,
          slideDeckState,
          invokeIpc: deps.invokeIpc,
          extractOfficeAttachment: deps.extractOfficeAttachment,
          getOpenTabs: deps.getOpenTabs,
          onNotify,
        });
        inlineMentions.bind();
      }
      if (input) {
        inlineSlash = createComposerSlashController({
          document,
          textarea: input,
          menuEl: byId("copilot-inline-slash-menu"),
          preferred: "down",
          getAnchorBox: () => byId("copilot-inline-bar")?.getBoundingClientRect?.(),
        });
        inlineSlash.bind();
      }

      input?.addEventListener("input", () => syncInlineSendState());
      input?.addEventListener("keydown", (ev) => {
        if (ev.isComposing || ev.keyCode === 229 || isImeComposing?.()) return;
        if (inlineSlash?.handleKeydown?.(ev)) return;
        if (inlineMentions?.handleKeydown?.(ev)) return;
        if (ev.key === "Escape") {
          ev.preventDefault();
          closeInline(true);
        } else if (ev.key === "Enter" && !ev.shiftKey) {
          ev.preventDefault();
          submitInline();
        }
      });
      sendBtn?.addEventListener("click", () => submitInline());
      closeBtn?.addEventListener("click", () => closeInline(true));

      document.addEventListener("mousedown", (ev) => {
        if (inlineOpen && bar && !bar.contains(ev.target) && !byId("copilot-inline-mention-menu")?.contains?.(ev.target) && !byId("copilot-inline-slash-menu")?.contains?.(ev.target)) {
          closeInline(false);
        }
        const slashMenu = byId("copilot-slash-menu");
        if (slashOpen && slashMenu && !slashMenu.contains(ev.target) && !editor?.contains?.(ev.target)) {
          closeSlash();
        }
      });

      document.addEventListener("eo-doc-mutated", () => markPagesLossDirty(document));

      if (editor) {
        editor.addEventListener("compositionstart", () => { editorComposing = true; closeSlash(); });
        editor.addEventListener("compositionend", () => { editorComposing = false; evaluateSlashTrigger(); });
        editor.addEventListener("input", () => { markPagesLossDirty(document); evaluateSlashTrigger(); });
        editor.addEventListener("click", () => evaluateSlashTrigger());
        editor.addEventListener("keyup", (ev) => {
          if (slashOpen && (ev.key === "ArrowLeft" || ev.key === "ArrowRight")) evaluateSlashTrigger();
        });
        document.addEventListener("selectionchange", () => {
          if (slashOpen) evaluateSlashTrigger();
        });
        editor.addEventListener("keydown", (ev) => {
          if (!slashOpen || slashOptions.length === 0) return;
          if (ev.isComposing || ev.keyCode === 229 || editorComposing) return;
          if (ev.key === "ArrowDown") {
            ev.preventDefault();
            slashActiveIdx = (slashActiveIdx + 1) % slashOptions.length;
            syncSlashActive();
          } else if (ev.key === "ArrowUp") {
            ev.preventDefault();
            slashActiveIdx = (slashActiveIdx - 1 + slashOptions.length) % slashOptions.length;
            syncSlashActive();
          } else if (ev.key === "Home") {
            ev.preventDefault();
            slashActiveIdx = 0;
            syncSlashActive();
          } else if (ev.key === "End") {
            ev.preventDefault();
            slashActiveIdx = slashOptions.length - 1;
            syncSlashActive();
          } else if (ev.key === "Escape") {
            ev.preventDefault();
            closeSlash();
          } else if (ev.key === "Enter" || ev.key === "Tab") {
            ev.preventDefault();
            executeSlashOption(slashOptions[slashActiveIdx]);
          }
        });
      }

      host.__CONSORSOFFICE_COPILOT_INLINE_TRIGGER__ = (opts) => openInline(opts);
      view.addEventListener?.("resize", () => {
        if (inlineOpen) closeInline(false);
        if (slashOpen) closeSlash();
      });
    }

    return {
      bind,
      openInline,
      closeInline,
      isInlineOpen: () => inlineOpen,
      closeSlash,
      isSlashOpen: () => slashOpen,
      evaluateSlashTrigger,
      syncPagesBadge: (mod, opts) => syncPagesBadge(document, mod, opts),
      markPagesLossDirty: () => markPagesLossDirty(document),
      dismissAll: () => { closeInline(false); closeSlash(); },
    };
  }

  host.__CONSORSOFFICE_COPILOT_INLINE__ = Object.freeze({
    SLASH_COMMANDS,
    PAGES_LOSS_RULES,
    PAGES_SHORTCUT_HINT,
    isPagesMode,
    collectPagesLossItems,
    docFlavorMeta,
    syncPagesBadge,
    markPagesLossDirty,
    createComposerSlashController,
    createInlineController,
  });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
