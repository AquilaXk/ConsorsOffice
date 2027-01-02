(function (host) {
  "use strict";

  // Slide studio: deck management (add / duplicate / delete / reorder with undo), live thumbnail
  // list, deck aspect ratio, and the slideshow (full screen with in-window fallback, navigation,
  // black/white screen, presenter view). Every mutation goes through the workspace undo snapshot
  // and autosave activity hook; the slide model itself stays in `slideDeckState` so save,
  // open and autosave keep reading one source of truth.
  const pageSize = host.__CONSORSOFFICE_SLIDE_STAGE_SIZE__;
  const ASPECT_CYCLE = ["16:9", "4:3", "A4"];
  const THUMB_REFRESH_MS = 150;
  const EMPTY_TITLE_LABEL = "(제목 없음)";
  // The side a transition moves toward as the file names it (`dir` of `p:push`).
  const DIR_CODE = Object.freeze({ left: "l", right: "r", top: "u", bottom: "d" });
  const NEXT_KEYS = new Set(["ArrowRight", "ArrowDown", " ", "PageDown", "Enter", "n", "N"]);
  const PREV_KEYS = new Set(["ArrowLeft", "ArrowUp", "PageUp", "Backspace"]);
  const MAX_SHOW_SLIDES = 2000;
  const MENU_ACTIONS = {
    cut: "cut",
    copy: "copy",
    paste: "paste",
    new: "add",
    duplicate: "duplicate",
    delete: "remove",
    up: "moveUp",
    down: "moveDown",
    "section-add": "sectionAdd",
    background: "background",
    hide: "toggleHidden",
    layout: "openLayout",
  };

  const DOCKED_SLIDE_DIALOGS = new Set(["slide-select-dialog", "slide-comments-dialog", "slide-anim-dialog", "outline-dialog", "a11y-check-dialog"]);
  function hasOpenModalDialog(doc) {
    return host.__CONSORSOFFICE_DOCKED_PANELS__
      ? host.__CONSORSOFFICE_DOCKED_PANELS__.hasForegroundModal(doc)
      : Array.from(doc?.querySelectorAll?.("dialog") || []).some((d) => d.open && !DOCKED_SLIDE_DIALOGS.has(d.id));
  }

  function slideLabel(slide) {
    return String(slide?.title || "").trim() || EMPTY_TITLE_LABEL;
  }

  function formatElapsed(totalSeconds) {
    const mm = String(Math.floor(totalSeconds / 60)).padStart(2, "0");
    const ss = String(totalSeconds % 60).padStart(2, "0");
    return mm + ":" + ss;
  }

  // The slide places a custom show plays, or null for a damaged list (wrong type, non-integer, dead reference, empty or
  // past the custom-show limit). The same slide may appear more than once on purpose.
  function normalizeShowSequence(sequence, count) {
    if (!Array.isArray(sequence) || sequence.length === 0 || sequence.length > MAX_SHOW_SLIDES) return null;
    const out = [];
    for (let i = 0; i < sequence.length; i += 1) {
      const place = sequence[i];
      if (!Number.isInteger(place) || place < 0 || place >= count) return null;
      out.push(place);
    }
    return out;
  }

  function thumbIndexFromEvent(ev) {
    const btn = ev.target?.closest?.(".slide-thumb");
    return btn ? Number(btn.dataset.slideIdx) : -1;
  }

  // Writes a thumbnail's state; the preview frame itself is drawn by `slide-thumb-view.js` in the visible window.
  function fillThumb(btn, slide, idx, isActive) {
    const label = slideLabel(slide);
    const hidden = Boolean(slide?.hidden);
    const key = idx + (isActive ? "\u0001" : "\u0000") + (hidden ? "\u0001" : "\u0000") + label;
    if (btn.thumbKey === key && btn._slide === slide) return;
    btn.thumbKey = key;
    btn._slide = slide;
    btn.className = "slide-thumb" + (isActive ? " active" : "") + (hidden ? " is-hidden-slide" : "");
    btn.dataset.slideIdx = String(idx);
    btn.setAttribute("title", idx + 1 + ". " + label + (hidden ? " (숨김)" : ""));
    btn.setAttribute("aria-label", idx + 1 + "번 슬라이드" + (hidden ? "(숨김)" : "") + ": " + label);
    if (isActive) btn.setAttribute("aria-current", "true");
    else btn.removeAttribute("aria-current");
    btn.querySelector(".slide-thumb-num").textContent = String(idx + 1);
  }

  function createSlideStudio(deps) {
    const {
      document,
      slideDeckState: deck,
      getActiveSlideIndex,
      getActiveModule,
      getPanels,
      pushUndoSnapshot,
      captureWorkspaceSnapshot,
      pushRawUndoSnapshot,
      getHistoryMutationEpoch,
      noteActivity,
    } = deps;
    const { restoreDomChildren } = host.__CONSORSOFFICE_SHEET_UTILS__;
    const byId = (id) => document.getElementById(id);
    const thumbView = host.__CONSORSOFFICE_CREATE_SLIDE_THUMB_VIEW__?.({
      document,
      list: byId("slide-thumb-list"),
      deck,
      getAspect: () => deckAspect(),
      getOrientation: () => deckOrientation(),
      buildFrame: (slide, idx) => buildSlideFrame(slide, idx),
    });

    let dragFrom = -1;
    let thumbTimer = null;
    let menuIdx = -1;
    let slideClip = null;
    let showIdx = 0;
    let showStartIdx = 0;
    let showSeq = null;
    let showPos = 0;
    let arrivedBack = false;
    let showing = false;
    // 읽기용 보기 (PD-465): the show plays in the window, not in the full screen; it keeps the slide timings and the deck end stops it.
    let inWindow = false;
    let fullscreenEntered = false;
    let elapsedSeconds = 0;
    let clockTimer = null;
    let returnFocusEl = null;
    let inDeckRender = false;
    const slideCanvas = host.__CONSORSOFFICE_CREATE_SLIDE_CANVAS__?.(deps, {
      scheduleThumbRefresh: () => scheduleThumbRefresh(),
      startShow: (fromCur, opts) => startShow(fromCur, opts),
      onCanvasRender: () => {
        if (!inDeckRender) {
          extraTools.forEach((m) => m?.onRender?.());
          scheduleThumbRefresh();
          host.__CONSORSOFFICE_DOC_SHARED_BUFFER__?.notifyLocalMutation?.();
        }
      },
      onSelectionChange: () => {
        if (!inDeckRender) extraTools.forEach((m) => m?.onSelectionChange?.());
      },
      onLeave: () => {
        slideDialogs?.closeAll?.();
        slideTools.forEach((m) => m?.closeAll?.());
        slideClip = null;
        slideClipboard?.clearClipboard?.();
        endShow();
      },
    });
    const slideDialogs = slideCanvas ? host.__CONSORSOFFICE_CREATE_SLIDE_DIALOGS__?.(deps, slideCanvas) : null;
    const slideFormat = slideCanvas ? host.__CONSORSOFFICE_CREATE_SLIDE_FORMAT__?.(deps, slideCanvas) : null;
    const slidePage = slideCanvas ? host.__CONSORSOFFICE_CREATE_SLIDE_PAGE__?.(deps, slideCanvas) : null;
    const slideAnim = slideCanvas ? host.__CONSORSOFFICE_CREATE_SLIDE_ANIM__?.(deps, slideCanvas) : null;
    // The tools of PD-398 (format painter, font, table, overview, show setup, size, colors) hang off one list: each has
    // `run(act)` for its menu items, `bind()` and `closeAll()`. `ops` is what they take from the studio.
    const ops = {
      endShow: () => endShow(), stepShow: (forward) => (forward ? advance() : retreat()), showPlace: () => ({ index: showIdx, count: deck.length, atFirst: prevShown(showIdx - 1) < 0, atLast: nextIndexOfShow() >= deck.length }),
      goToSlide: (idx) => goTo(idx), moveSlide: (from, to) => moveSlide(from, to), applyDeckChange: (change) => applyDeckChange(change), setDeckSize: (...a) => setDeckSize(...a), setDeckNumberStart: (...a) => setDeckNumberStart(...a), startShow: (...a) => startShow(...a),
      renderThumbs: () => renderThumbs(getActiveSlideIndex()),
      buildFrame: (slide, idx) => buildSlideFrame(slide, idx), paintTransition: (frame, slide, options) => paintTransition(frame, slide, options), deckAspect: () => deckAspect(), deckOrientation: () => deckOrientation(),
    };
    const extraTools = ["MASTER_VIEWS", "PAINTER", "FONT", "STYLE_BAR", "TABLE", "OUTLINE", "OVERVIEW", "SHOW_SETUP", "SIZE", "COLORS", "QUICK_STYLES", "THEMES", "COMPARE", "CROP", "GUIDES", "MEDIA", "WORDART", "MATH", "ANIM_PATH", "REHEARSE", "HANDOUT", "PARITY", "PREVIEW", "TEXT_CASE", "RESET", "SELECT_PANE", "SELECT_OBJECTS", "READING_VIEW", "ANIM_COPY", "SHOWS", "SECTION", "VIEW_COLOR", "TEXT_BODY", "TEXT_COLS", "ACTIONS"].map((name) => (slideCanvas ? host["__CONSORSOFFICE_CREATE_SLIDE_" + name + "__"]?.(deps, slideCanvas, ops) : null));
    const slideComments = slideCanvas ? host.__CONSORSOFFICE_CREATE_SLIDE_COMMENTS__?.(deps) : null;
    const slideTools = [slideFormat, slidePage, slideAnim, slideComments, ...extraTools];
    const showAnim = host.__CONSORSOFFICE_CREATE_SHOW_ANIM__?.();
    const timing = host.__CONSORSOFFICE_CREATE_SHOW_TIMING__?.();
    host.__CONSORSOFFICE_SLIDE_RUN_ACT__ = (act) => slideTools.some((m) => m?.run?.(act) === true);
    if (slideCanvas) {
      slideCanvas.dialogs = slideDialogs;
      host.__CONSORSOFFICE_SLIDE_CANVAS__ = slideCanvas;
    }

    function setFeedback(text) {
      const fb = byId("status-command-feedback");
      if (fb) fb.textContent = text;
    }

    const slideClipboard = host.__CONSORSOFFICE_CREATE_SLIDE_CLIPBOARD__?.({
      document, getActiveModule, getCanvas: () => slideCanvas, setFeedback, slideDeckState: deck,
    });
    if (slideClipboard) host.__CONSORSOFFICE_SLIDE_CLIPBOARD__ = slideClipboard;
    const slideContextMenu = host.__CONSORSOFFICE_CREATE_SLIDE_CONTEXT_MENU__?.({
      document, getActiveModule, getCanvas: () => slideCanvas, getClipboard: () => slideClipboard, setFeedback,
    });
    if (slideContextMenu) host.__CONSORSOFFICE_SLIDE_CONTEXT_MENU__ = slideContextMenu;

    function deckAspect() {
      const raw = deck[0]?.aspect;
      return pageSize.isKnownAspect(raw) ? raw : "16:9";
    }

    function deckOrientation() {
      return deck[0]?.orientation === "portrait" ? "portrait" : "landscape";
    }

    // ---- deck operations -------------------------------------------------------------------

    function applyDeckChange(change) {
      const hadListFocus = Boolean(byId("slide-thumb-list")?.contains(document.activeElement));
      pushUndoSnapshot(false);
      const before = deck.slice();
      const nextIdx = change();
      // The jumps to a slide (`slide:N`) follow their slide to its new place, in the same undo step.
      host.__CONSORSOFFICE_SLIDE_ACTIONS__.remapActions(before, deck);
      getPanels().renderSlideDeck(nextIdx);
      noteActivity();
      if (hadListFocus) focusThumb(nextIdx);
    }

    function focusThumb(idx) {
      byId("slide-thumb-list")?.querySelector('[data-slide-idx="' + idx + '"]')?.focus();
    }

    function addSlide() {
      applyDeckChange(() => {
        const base = deck[getActiveSlideIndex()] || deck[0];
        const empty = host.__CONSORSOFFICE_RIBBON_CATALOG__.createEmptySlideStyleFields();
        const codec = host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__;
        const baseLayout = codec?.normalizeLayout ? codec.normalizeLayout(base?.layout) : "titleAndContent";
        const nextLayout = baseLayout && baseLayout !== "titleSlide" ? baseLayout : "titleAndContent";
        deck.push({
          title: "",
          lower: "",
          notes: "",
          transition: "none",
          ...empty,
          layout: nextLayout,
          aspect: deckAspect(),
          orientation: deckOrientation(),
          ...host.__CONSORSOFFICE_SLIDE_EXT__.deckWire(deck[0]),
          ...(deck.some((s) => s.shows?.length > 0) ? { shows: structuredClone(host.__CONSORSOFFICE_SLIDE_LISTS__.showsOf(deck)) } : {}),
        });
        return deck.length - 1;
      });
    }

    function duplicateSlide(idx = getActiveSlideIndex()) {
      if (!deck[idx]) return;
      applyDeckChange(() => {
        // The copy is a slide of its own: a new id for the custom shows, and a section starts only where its first slide is (PD-445).
        const copy = structuredClone(deck[idx]);
        copy.uid = host.__CONSORSOFFICE_SLIDE_LISTS__.newUid();
        delete copy.section;
        deck.splice(idx + 1, 0, copy);
        return idx + 1;
      });
    }

    function removeSlide(idx = getActiveSlideIndex()) {
      if (!deck[idx]) return;
      if (deck.length <= 1) {
        setFeedback("마지막 슬라이드는 삭제할 수 없습니다. 새 슬라이드를 추가한 뒤 삭제하세요");
        return;
      }
      applyDeckChange(() => {
        // The section that started at the slide goes on from the next one (PD-445).
        const marker = deck[idx].section;
        deck.splice(idx, 1);
        if (marker && deck[idx] && !deck[idx].section) deck[idx].section = marker;
        return Math.min(idx, deck.length - 1);
      });
      setFeedback("슬라이드를 삭제했습니다");
    }

    function moveSlide(from, to) {
      if (!deck[from] || to < 0 || to >= deck.length || from === to) return;
      applyDeckChange(() => {
        const [moved] = deck.splice(from, 1);
        deck.splice(to, 0, moved);
        return to;
      });
    }

    const moveUp = (idx = getActiveSlideIndex()) => moveSlide(idx, idx - 1);
    const moveDown = (idx = getActiveSlideIndex()) => moveSlide(idx, idx + 1);
    const toggleHidden = (idx = getActiveSlideIndex()) => slidePage?.toggleHidden?.(idx);
    const openLayout = (idx = getActiveSlideIndex()) => {
      if (idx !== getActiveSlideIndex()) getPanels().switchToSlideIndex(idx);
      slideDialogs?.openLayoutDialog?.();
    };
    function copySlide(idx = getActiveSlideIndex()) {
      if (!deck[idx]) return;
      slideClip = structuredClone(deck[idx]);
      setFeedback("슬라이드 복사");
    }
    function cutSlide(idx = getActiveSlideIndex()) {
      if (!deck[idx]) return;
      if (deck.length <= 1) {
        setFeedback("마지막 슬라이드는 삭제할 수 없습니다. 새 슬라이드를 추가한 뒤 삭제하세요");
        return;
      }
      slideClip = structuredClone(deck[idx]);
      removeSlide(idx);
      setFeedback("슬라이드 잘라내기");
    }
    function pasteSlide(idx = getActiveSlideIndex()) {
      if (!slideClip) {
        setFeedback("붙여넣을 슬라이드가 없습니다");
        return;
      }
      applyDeckChange(() => {
        const copy = structuredClone(slideClip);
        copy.uid = host.__CONSORSOFFICE_SLIDE_LISTS__.newUid();
        delete copy.section;
        deck.splice(idx + 1, 0, copy);
        return idx + 1;
      });
      setFeedback("슬라이드 붙여넣기");
    }
    function addSectionAt(idx = getActiveSlideIndex()) {
      if (idx !== getActiveSlideIndex()) getPanels().switchToSlideIndex(idx);
      document.querySelector('#menu-bar [data-slide-act="section-add"]')?.click();
    }
    function openBackgroundAt(idx = getActiveSlideIndex()) {
      if (idx !== getActiveSlideIndex()) getPanels().switchToSlideIndex(idx);
      document.querySelector('#menu-bar [data-slide-act="format-background"]')?.click();
    }
    const operations = {
      add: addSlide, duplicate: duplicateSlide, remove: removeSlide, moveUp, moveDown, toggleHidden, openLayout,
      cut: cutSlide, copy: copySlide, paste: pasteSlide, sectionAdd: addSectionAt, background: openBackgroundAt,
    };

    function setDeckAspect(value, options = {}) {
      if (!pageSize.isKnownAspect(value) || value === deckAspect()) return;
      if (options.recordUndo !== false) pushUndoSnapshot(false);
      deck.forEach((s) => {
        s.aspect = value;
      });
      getPanels().renderSlideDeck(getActiveSlideIndex());
      noteActivity();
    }

    // The page size dialog (슬라이드 크기): the aspect (a preset or `custom:<cx>x<cy>`) and the orientation in one undo step.
    // An object outside the new page stays where it is, as in the presentation program; the editor clamps it on its next move.
    function setDeckSize(value, orientation, options = {}) {
      const nextOrientation = orientation === "portrait" ? "portrait" : "landscape";
      if (!pageSize.isKnownAspect(value) || (value === deckAspect() && nextOrientation === deckOrientation())) return false;
      if (options.recordUndo !== false) pushUndoSnapshot(false);
      deck.forEach((s) => {
        s.aspect = value;
        s.orientation = nextOrientation;
      });
      getPanels().renderSlideDeck(getActiveSlideIndex());
      noteActivity();
      return true;
    }

    // The first number of the deck (슬라이드 크기 ▸ 시작 번호): every slide carries the deck's value, as it does the aspect ratio.
    function setDeckNumberStart(value, options = {}) {
      const n = Number(value);
      if (!Number.isInteger(n) || n < 1 || n > 9999) return false;
      const current = Number.isInteger(deck[0]?.numberStart) && deck[0].numberStart >= 1 ? deck[0].numberStart : 1;
      if (n === current) return true;
      if (options.recordUndo !== false) pushUndoSnapshot(false);
      deck.forEach((s) => {
        s.numberStart = n;
      });
      getPanels().renderSlideDeck(getActiveSlideIndex());
      noteActivity();
      return true;
    }

    function cycleDeckAspect(options = {}) {
      const cur = deckAspect();
      const idx = ASPECT_CYCLE.indexOf(cur);
      const next = ASPECT_CYCLE[(idx + 1) % ASPECT_CYCLE.length];
      setDeckAspect(next, options);
      setFeedback("슬라이드 비율: " + next);
      return next;
    }

    function toggleDeckOrientation(options = {}) {
      const next = deckOrientation() === "portrait" ? "landscape" : "portrait";
      if (options.recordUndo !== false) pushUndoSnapshot(false);
      deck.forEach((s) => {
        s.orientation = next;
      });
      getPanels().renderSlideDeck(getActiveSlideIndex());
      noteActivity();
      setFeedback("슬라이드 용지 방향: " + (next === "portrait" ? "세로" : "가로"));
      return next;
    }

    function appendLink(url, label, elementId) {
      const linkText = label ? label + " (" + url + ")" : url;
      if (elementId) {
        const cur = slideCanvas?.getElements().find((e) => e.id === elementId);
        if (!cur) {
          setFeedback("개체를 먼저 선택하세요");
          return;
        }
        const prev = String(cur.text || "").trim();
        slideCanvas.updateElement(elementId, { text: prev ? prev + " " + linkText : linkText });
        setFeedback("하이퍼링크 적용: " + url);
        return;
      }
      const curSlide = deck[getActiveSlideIndex()];
      if (!curSlide) return;
      pushUndoSnapshot(false);
      curSlide.lower = curSlide.lower ? curSlide.lower + "\n" + linkText : linkText;
      getPanels().renderSlideDeck(getActiveSlideIndex());
      noteActivity();
      setFeedback("하이퍼링크 적용: " + url);
    }

    // ---- thumbnails ------------------------------------------------------------------------

    function buildThumb(slide, idx, isActive) {
      const btn = document.createElement("button");
      btn.setAttribute("type", "button");
      btn.setAttribute("draggable", "true");
      const num = document.createElement("span");
      num.className = "slide-thumb-num";
      const preview = document.createElement("span");
      preview.className = "slide-thumb-preview";
      preview.setAttribute("aria-hidden", "true");
      btn.appendChild(num);
      btn.appendChild(preview);
      fillThumb(btn, slide, idx, isActive);
      return btn;
    }

    // The buttons of a list with the deck's length are reused: only the ones that changed are written.
    function renderThumbs(activeIdx) {
      const list = byId("slide-thumb-list");
      if (!list) return;
      // A deck with sections has header rows among the buttons (PD-445).
      const sectioned = host.__CONSORSOFFICE_SLIDE_SECTION__?.renderThumbs(list, deck, activeIdx, buildThumb, fillThumb);
      if (!sectioned) {
        const items = list.children;
        if (items.length !== deck.length) {
          list.replaceChildren(...deck.map((s, i) => buildThumb(s, i, i === activeIdx)));
        } else {
          for (let i = 0; i < items.length; i += 1) fillThumb(items[i], deck[i], i, i === activeIdx);
        }
      }
      thumbView?.update(activeIdx);
    }

    function refreshThumbText() {
      thumbTimer = null;
      renderThumbs(getActiveSlideIndex());
    }

    function scheduleThumbRefresh() {
      if (thumbTimer !== null) host.clearTimeout?.(thumbTimer);
      thumbTimer = host.setTimeout?.(refreshThumbText, THUMB_REFRESH_MS) ?? null;
    }

    function updateToolbarState(activeIdx) {
      const setDisabled = (id, off) => {
        const el = byId(id);
        if (el) el.disabled = off;
      };
      setDisabled("btn-slide-delete", deck.length <= 1);
      setDisabled("btn-slide-move-up", activeIdx <= 0);
      setDisabled("btn-slide-move-down", activeIdx >= deck.length - 1);
    }

    // Called by the panels after every slide render (switch, undo/redo, open, management).
    function afterRender(activeIdx) {
      renderThumbs(activeIdx);
      updateToolbarState(activeIdx);
      const aspect = deckAspect();
      const orientation = deckOrientation();
      const layout = deck[activeIdx]?.layout || "titleAndContent";
      const stage = byId("slide-stage-box");
      if (stage) {
        pageSize.applyStageSize(stage, aspect, orientation);
        stage.dataset.layout = layout;
      }
      const select = byId("slide-aspect-select");
      if (select) select.value = pageSize.customSizeOf(aspect) ? "custom" : aspect;
      const layoutSel = byId("slide-layout-select");
      if (layoutSel) layoutSel.value = layout;
      document.querySelectorAll('#menu-bar [data-slide-act^="set-layout:"]').forEach((el) => {
        el.setAttribute("aria-checked", el.dataset.slideAct === "set-layout:" + layout ? "true" : "false");
      });
      if (stage) host.__CONSORSOFFICE_SLIDE_EXT__?.paintStage(document, stage, deck[activeIdx], activeIdx, slideCanvas?.stageSize?.() || { w: 960, h: 540 });
      slidePage?.refresh?.(activeIdx);
      inDeckRender = true;
      try {
        slideCanvas?.render?.();
      } finally {
        inDeckRender = false;
      }
      slideTools.forEach((m) => m?.onSlideChange?.());
      extraTools.forEach((m) => {
        m?.onSlideChange?.();
        m?.onRender?.();
      });
      host.__CONSORSOFFICE_RIBBON_TABS__?.scheduleSync?.();
    }

    // ---- editing: typing-granular undo snapshots for the stage zones and notes -----------------

    function bindEditing() {
      let snapEpoch = -1;
      let snapTarget = null;
      let snapSlide = -1;
      const reset = () => {
        snapEpoch = -1;
        snapTarget = null;
        snapSlide = -1;
      };
      const ensureSnapshot = (target) => {
        if (
          snapTarget === target &&
          snapSlide === getActiveSlideIndex() &&
          snapEpoch === getHistoryMutationEpoch()
        ) {
          return;
        }
        const preSnap = captureWorkspaceSnapshot(false);
        preSnap.slides = structuredClone(deck);
        pushRawUndoSnapshot(preSnap);
        snapEpoch = getHistoryMutationEpoch();
        snapTarget = target;
        snapSlide = getActiveSlideIndex();
      };
      const current = () => deck[getActiveSlideIndex()];
      const fields = [
        ["slide-presenter-notes", (el) => { current().notes = el.value; }],
        ["slide-title-zone", (el) => { current().title = el.textContent || ""; }],
        ["slide-lower-zone", () => getPanels().syncActiveSlideDomStylesToDeck()],
      ];
      for (const [id, apply] of fields) {
        const el = byId(id);
        if (!el) continue;
        el.addEventListener("focus", reset);
        el.addEventListener("blur", reset);
        el.addEventListener("beforeinput", () => ensureSnapshot(el));
        el.addEventListener("input", () => {
          ensureSnapshot(el);
          if (current()) apply(el);
          scheduleThumbRefresh();
          host.__CONSORSOFFICE_DOC_SHARED_BUFFER__?.notifyLocalMutation?.();
        });
      }
    }

    // ---- thumbnail list: select, drag and drop, context menu ---------------------------------

    function clearDropMarks() {
      byId("slide-thumb-list")
        ?.querySelectorAll(".slide-thumb")
        .forEach((b) => b.classList.remove("dragging", "drop-above", "drop-below"));
    }

    function onDragOver(ev) {
      const idx = thumbIndexFromEvent(ev);
      if (dragFrom < 0 || idx < 0) return;
      ev.preventDefault();
      if (ev.dataTransfer) ev.dataTransfer.dropEffect = "move";
      clearDropMarks();
      const btn = ev.target.closest(".slide-thumb");
      if (idx !== dragFrom) btn.classList.add(dragFrom > idx ? "drop-above" : "drop-below");
    }

    function closeMenu() {
      const menu = byId("slide-context-menu");
      if (menu && menuIdx >= 0) {
        menu.hidden = true;
        delete menu.dataset.mode;
      }
      menuIdx = -1;
    }

    function openMenu(idx, ev) {
      const menu = byId("slide-context-menu");
      if (!menu) return;
      slideContextMenu?.closeCanvasMenu?.();
      if (idx !== getActiveSlideIndex()) getPanels().switchToSlideIndex(idx);
      const thumbGrp = byId("slide-ctx-thumb-group");
      const canvasGrp = byId("slide-ctx-canvas-group");
      if (thumbGrp) thumbGrp.hidden = false;
      if (canvasGrp) canvasGrp.hidden = true;
      delete menu.dataset.mode;
      menuIdx = idx;
      menu.style.left = Math.max(0, ev.clientX || 0) + "px";
      menu.style.top = Math.max(0, ev.clientY || 0) + "px";
      const off = { cut: deck.length <= 1, delete: deck.length <= 1, up: idx <= 0, down: idx >= deck.length - 1 };
      host.__CONSORSOFFICE_ICONS__?.applyIcons?.(document, menu);
      menu.querySelectorAll("[data-slide-action]").forEach((b) => {
        b.disabled = Boolean(off[b.dataset.slideAction]);
      });
      menu.hidden = false;
      menu.querySelector("button:not([disabled])")?.focus();
    }

    function handleThumbKeydown(ev) {
      if (ev.defaultPrevented || ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return false;
      if (!deck.length) return false;
      const cur = getActiveSlideIndex();
      let next = -1;
      // The slides of a folded section are skipped (PD-445).
      const step = host.__CONSORSOFFICE_SLIDE_SECTION__?.stepVisible;
      if (ev.key === "ArrowUp") next = step ? step(deck, cur, -1) : Math.max(0, cur - 1);
      else if (ev.key === "ArrowDown") next = step ? step(deck, cur, 1) : Math.min(deck.length - 1, cur + 1);
      else if (ev.key === "Home") next = 0;
      else if (ev.key === "End") next = deck.length - 1;
      else return false;
      ev.preventDefault();
      getPanels().switchToSlideIndex(next);
      focusThumb(next);
      return true;
    }

    function bindThumbList() {
      const list = byId("slide-thumb-list");
      if (!list) return;
      list.addEventListener("keydown", handleThumbKeydown);
      list.addEventListener("click", (ev) => {
        const idx = thumbIndexFromEvent(ev);
        if (idx < 0) return;
        getPanels().switchToSlideIndex(idx);
        focusThumb(idx);
      });
      list.addEventListener("dragstart", (ev) => {
        const idx = thumbIndexFromEvent(ev);
        if (idx < 0) return;
        dragFrom = idx;
        if (ev.dataTransfer) {
          ev.dataTransfer.effectAllowed = "move";
          ev.dataTransfer.setData("text/plain", String(idx));
        }
        ev.target.closest(".slide-thumb").classList.add("dragging");
      });
      list.addEventListener("dragover", onDragOver);
      list.addEventListener("drop", (ev) => {
        const idx = thumbIndexFromEvent(ev);
        const from = dragFrom;
        dragFrom = -1;
        clearDropMarks();
        if (from < 0 || idx < 0) return;
        ev.preventDefault();
        moveSlide(from, idx);
      });
      list.addEventListener("dragend", () => {
        dragFrom = -1;
        clearDropMarks();
      });
      list.addEventListener("contextmenu", (ev) => {
        const idx = thumbIndexFromEvent(ev);
        if (idx < 0) return;
        ev.preventDefault();
        openMenu(idx, ev);
      });
    }

    function bindMenu() {
      const menu = byId("slide-context-menu");
      if (!menu) return;
      menu.addEventListener("click", (ev) => {
        const btn = ev.target?.closest?.("[data-slide-action]");
        if (!btn || btn.disabled) return;
        const target = menuIdx;
        closeMenu();
        operations[MENU_ACTIONS[btn.dataset.slideAction]]?.(target);
      });
      document.addEventListener("click", (ev) => {
        if (menuIdx >= 0 && !menu.contains(ev.target)) closeMenu();
      });
    }

    // ---- slideshow ---------------------------------------------------------------------------

    // The slide as the show draws it (title, body, objects, background, footer); the slide sorter draws its thumbnails with it too.
    function buildSlideFrame(slide, idx) {
      const frame = document.createElement("div");
      frame.className = "slide-show-frame";
      frame.dataset.layout = slide.layout || "titleAndContent";
      const title = document.createElement("h2");
      title.textContent = slide.title || "";
      Object.assign(title.style, {
        fontWeight: slide.titleStyle?.fontWeight || "",
        fontStyle: slide.titleStyle?.fontStyle || "",
        textDecoration: slide.titleStyle?.textDecoration || "",
      });
      const body = document.createElement("div");
      body.className = "slide-show-body";
      const text = document.createElement("p");
      text.textContent = slide.lower || "";
      body.appendChild(text);
      if (Array.isArray(slide.insertedNodes) && slide.insertedNodes.length > 0) {
        const holder = document.createElement("div");
        restoreDomChildren(holder, slide.insertedNodes, document);
        Array.from(holder.childNodes).forEach((node) => body.appendChild(node));
      }
      frame.appendChild(title);
      frame.appendChild(body);
      if (Array.isArray(slide.elements) && slide.elements.length > 0) {
        const layer = host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__?.renderStaticElementsLayer?.(document, slide, deckAspect(), { orientation: deckOrientation() });
        if (layer) frame.appendChild(layer);
      }
      host.__CONSORSOFFICE_SLIDE_EXT__?.paintStage(document, frame, slide, idx, host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__.stageSizeOf(deckAspect(), deckOrientation()));
      return frame;
    }

    // The transition of `slide` on a show frame: its effect, the side and the run time (`--slide-trans-dur`, PD-443). `effect: false`
    // is a frame that only appears (the animation preview).
    function paintTransition(frame, slide, { effect = true } = {}) {
      const skipBack = arrivedBack && host.__CONSORSOFFICE_OFFICE_OPTIONS__?.slideSkipTransitionOnBack?.() === true;
      const codec = host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__;
      const ext = host.__CONSORSOFFICE_SLIDE_EXT__;
      const transition = codec?.normalizeTransition ? codec.normalizeTransition(slide.transition) : "none";
      frame.dataset.transition = effect && !skipBack ? transition : "none";
      const dir = ext?.transitionDirFor ? ext.transitionDirFor(transition, slide.transitionDir) : (DIR_CODE[slide.transitionDir] ? slide.transitionDir : "left");
      frame.dataset.dir = DIR_CODE[dir] || "l";
      const ms = ext?.normalizeTransitionMs ? ext.normalizeTransitionMs(slide.transitionMs) : undefined;
      if (ms !== undefined) frame.style.setProperty("--slide-trans-dur", ms + "ms");
    }

    function paintShowSlide() {
      const slide = deck[showIdx];
      const viewport = byId("slide-show-viewport");
      if (!slide) {
        endShow();
        return;
      }
      if (!viewport) return;
      pageSize.applyStageSize(viewport, deckAspect(), deckOrientation());
      const frame = buildSlideFrame(slide, showIdx);
      frame.id = "slide-show-frame";
      frame.querySelector("h2").id = "slide-show-title";
      frame.querySelector(".slide-show-body").id = "slide-show-body";
      paintTransition(frame, slide);
      host.__CONSORSOFFICE_SLIDE_MEDIA__?.playTransitionSound?.(slide);
      viewport.replaceChildren(frame);
      showAnim?.start(frame, slide, { complete: arrivedBack });
      arrivedBack = false;
      paintShowChrome();
      // 예행 연습 times each slide and moves on by hand only (PD-408).
      extraTools.forEach((m) => m?.onShow?.("slide", showIdx));
      if (!rehearsing()) cueAutoAdvance(slide);
    }

    const rehearsing = () => extraTools.some((m) => m?.isRehearsing?.() === true);

    // 쇼 설정: the show moves on by itself after the slide's wait (`advanceAfterMs`) unless it is set to move by hand.
    function cueAutoAdvance(slide) {
      const isLast = showSeq ? showPos >= showSeq.length - 1 : nextShown(showIdx + 1) >= deck.length;
      const state = { manual: Boolean(deck[0]?.manualAdvance), loop: Boolean(deck[0]?.showLoop), isLast };
      timing?.cue(slide, state, () => {
        if (showing) goNext();
      });
    }

    // The slide after the one shown: the next one, the first again when the show repeats, `deck.length` at the end.
    function nextIndexOfShow() {
      const next = host.__CONSORSOFFICE_SHOW_TIMING__.nextIndex(showIdx, deck.length, Boolean(deck[0]?.showLoop), nextShown);
      return next < 0 ? deck.length : next;
    }

    function finishOrBlackSlide() {
      const overlay = byId("slide-show-overlay");
      if (!inWindow && host.__CONSORSOFFICE_OFFICE_OPTIONS__?.slideEndWithBlackSlide?.() === true && overlay?.dataset?.screen !== "end-black") {
        timing?.cancel();
        if (overlay) overlay.dataset.screen = "end-black";
        return;
      }
      return endShow();
    }

    // A custom show (PD-445) plays its own list of slides, in its order: `showSeq` holds their places in the deck and `showPos` the
    // one shown. The next step is the next entry, the first again when the show repeats, or the end.
    function goNext() {
      const overlay = byId("slide-show-overlay");
      if (overlay?.dataset?.screen === "end-black") return endShow();
      if (!showSeq) {
        const next = nextIndexOfShow();
        return inWindow && next >= deck.length ? undefined : goTo(next);
      }
      const pos = showPos + 1 < showSeq.length ? showPos + 1 : deck[0]?.showLoop ? 0 : -1;
      return pos < 0 ? finishOrBlackSlide() : goTo(showSeq[pos], pos);
    }

    function paintShowChrome() {
      const slide = deck[showIdx];
      const loop = deck[0]?.showLoop === true;
      const nextSeq = showSeq ? (showPos + 1 < showSeq.length ? showSeq[showPos + 1] : loop ? showSeq[0] : -1) : -1;
      const next = showSeq ? (nextSeq >= 0 ? deck[nextSeq] : null) : deck[nextIndexOfShow()] || null;
      byId("slide-show-counter").textContent = (showSeq ? showPos + 1 : showIdx + 1) + " / " + (showSeq ? showSeq.length : deck.length);
      byId("slide-show-notes").textContent = String(slide?.notes || "").trim() || "(노트 없음)";
      byId("slide-show-next").textContent = next ? slideLabel(next) : "(마지막 슬라이드)";
      byId("slide-show-timer").textContent = formatElapsed(elapsedSeconds);
    }

    function tickClock() {
      clockTimer = host.setTimeout?.(() => {
        elapsedSeconds += 1;
        const timer = byId("slide-show-timer");
        if (timer) timer.textContent = formatElapsed(elapsedSeconds);
        if (showing) tickClock();
      }, 1000) ?? null;
    }

    function enterFullscreen() {
      const root = document.documentElement;
      if (typeof root.requestFullscreen !== "function") return;
      try {
        Promise.resolve(root.requestFullscreen()).then(
          () => {
            fullscreenEntered = showing;
          },
          () => {
            fullscreenEntered = false;
          }
        );
      } catch {
        fullscreenEntered = false;
      }
    }

    function startShow(fromCurrent, options = {}) {
      if (showing || getActiveModule() !== "SLIDE" || deck.length === 0) return;
      if (options === null || typeof options !== "object" || Array.isArray(options)) return;
      const hasSequence = Object.hasOwn(options, "sequence") && options.sequence !== undefined;
      const sequence = hasSequence ? normalizeShowSequence(options.sequence, deck.length) : null;
      if (hasSequence && !sequence) return;
      const overlay = byId("slide-show-overlay");
      if (!overlay || !byId("slide-show-viewport")) return;
      getPanels().syncActiveSlideDomStylesToDeck();
      closeMenu();
      // A custom show names the slides it plays (`options.sequence`, places in the deck), hidden ones included.
      showSeq = sequence;
      showPos = 0;
      const activeIndex = Math.trunc(Number(getActiveSlideIndex()));
      showIdx = showSeq ? showSeq[0] : fromCurrent ? Math.min(Number.isInteger(activeIndex) && activeIndex >= 0 ? activeIndex : 0, deck.length - 1) : Math.min(nextShown(0), deck.length - 1);
      showStartIdx = showIdx;
      showing = true;
      elapsedSeconds = 0;
      if (typeof options.onStart === "function") options.onStart();
      if (!showing) return;
      returnFocusEl = document.activeElement;
      delete overlay.dataset.screen;
      inWindow = options.inWindow === true;
      if (inWindow) overlay.dataset.view = "reading";
      const display = host.__CONSORSOFFICE_SLIDE_SHOW_SETTINGS__?.get?.() || {
        monitor: deck[0]?.showMonitor || "auto",
        resolution: deck[0]?.showResolution || "current",
        usePresenterView: deck[0]?.usePresenterView === true,
      };
      overlay.dataset.showMonitor = display.monitor;
      overlay.dataset.showResolution = display.resolution;
      const presenter = byId("slide-show-presenter");
      const openPresenter = options.presenter === true || (options.presenter !== false && !inWindow && display.usePresenterView === true);
      if (presenter) presenter.hidden = !openPresenter;
      overlay.hidden = false;
      document.activeElement?.blur?.();
      overlay.focus?.();
      paintShowSlide();
      if (!showing) return;
      tickClock();
      if (!inWindow) enterFullscreen();
    }

    function endShow() {
      if (!showing) return;
      showing = false;
      host.__CONSORSOFFICE_SLIDE_MEDIA__?.stopTransitionSound?.();
      showAnim?.stopPreview?.();
      timing?.cancel();
      showAnim?.stopPreview?.();
      fullscreenEntered = false;
      if (clockTimer !== null) host.clearTimeout?.(clockTimer);
      clockTimer = null;
      const overlay = byId("slide-show-overlay");
      if (overlay) {
        overlay.hidden = true;
        delete overlay.dataset.view;
        delete overlay.dataset.screen;
        delete overlay.dataset.showMonitor;
        delete overlay.dataset.showResolution;
      }
      inWindow = false;
      byId("slide-show-viewport")?.replaceChildren();
      if (document.fullscreenElement && typeof document.exitFullscreen === "function") {
        Promise.resolve(document.exitFullscreen()).catch(() => {});
      }
      if (!showSeq && showIdx !== showStartIdx && deck[showIdx]) getPanels().switchToSlideIndex(showIdx);
      showSeq = null;
      showPos = 0;
      showIdx = 0;
      showStartIdx = 0;
      arrivedBack = false;
      elapsedSeconds = 0;
      const presenter = byId("slide-show-presenter");
      if (presenter) presenter.hidden = true;
      for (const [id, text] of [["slide-show-counter", "1 / 1"], ["slide-show-notes", ""], ["slide-show-next", ""], ["slide-show-timer", "00:00"]]) {
        const el = byId(id);
        if (el) el.textContent = text;
      }
      returnFocusEl?.focus?.();
      returnFocusEl = null;
      extraTools.forEach((m) => m?.onShow?.("end"));
    }

    function goTo(idx, pos) {
      if (!showing || !Number.isInteger(idx) || idx < 0) return false;
      if (idx >= deck.length) return finishOrBlackSlide();
      if (showSeq) {
        if (pos !== undefined) {
          if (!Number.isInteger(pos) || pos < 0 || pos >= showSeq.length || showSeq[pos] !== idx) return false;
          showPos = pos;
        } else if (showSeq.includes(idx)) {
          showPos = showSeq.indexOf(idx);
        }
      }
      showIdx = idx;
      const overlay = byId("slide-show-overlay");
      if (overlay) delete overlay.dataset.screen;
      paintShowSlide();
      return true;
    }

    // Hidden slides are skipped when moving through the show.
    const nextShown = (from) => {
      let i = from;
      while (i < deck.length && deck[i].hidden) i += 1;
      return i;
    };

    const prevShown = (from) => {
      let i = from;
      while (i >= 0 && deck[i].hidden) i -= 1;
      return i;
    };

    // The next click of the slide's animations, or the next slide once they have all played.
    function advance() {
      if (!showing) return;
      if (showAnim?.next()) return;
      goNext();
    }

    // The last played click taken back, or the previous slide shown as it ends.
    function retreat() {
      if (!showing) return;
      const overlay = byId("slide-show-overlay");
      if (overlay?.dataset?.screen === "end-black") {
        delete overlay.dataset.screen;
        paintShowSlide();
        return;
      }
      if (showAnim?.back()) return;
      const prev = showSeq ? (showPos > 0 ? showSeq[showPos - 1] : -1) : prevShown(showIdx - 1);
      if (prev < 0) return;
      arrivedBack = true;
      goTo(prev, showSeq ? showPos - 1 : undefined);
    }

    function toggleScreen(color) {
      if (!showing) return;
      const overlay = byId("slide-show-overlay");
      if (overlay.dataset.screen === color) delete overlay.dataset.screen;
      else overlay.dataset.screen = color;
    }

    function handleShowKey(e) {
      if (!showing || e.ctrlKey || e.metaKey || e.altKey) return;
      const k = typeof e.key === "string" ? e.key : "";
      const lower = k.length === 1 ? k.toLowerCase() : k;
      // A button of the reading controls in the status bar keeps its own Enter and Space.
      if (inWindow && k !== "Escape" && e.target?.closest?.("#status-reading-view, #status-reading-menu")) return;
      e.preventDefault();
      if (k === "Escape") endShow();
      else if (NEXT_KEYS.has(k)) advance();
      else if (PREV_KEYS.has(k)) retreat();
      else if (k === "Home") goTo(showSeq ? showSeq[0] : Math.min(nextShown(0), deck.length - 1), showSeq ? 0 : undefined);
      else if (k === "End") goTo(showSeq ? showSeq.at(-1) : Math.max(prevShown(deck.length - 1), 0), showSeq ? showSeq.length - 1 : undefined);
      else if (lower === "b") toggleScreen("black");
      else if (lower === "w") toggleScreen("white");
      else if (lower === "p") {
        const panel = byId("slide-show-presenter");
        panel.hidden = !panel.hidden;
      }
    }

    // Keyboard entry used by app.js before the shortcut table: owns every key while a show runs
    // and Esc for the thumbnail context menu. Returns true when the event was consumed.
    function handleKeydown(e) {
      if (showing) {
        handleShowKey(e);
        return true;
      }
      if (getActiveModule() !== "SLIDE") return false;
      if (menuIdx >= 0 && e.key === "Escape") {
        e.preventDefault();
        closeMenu();
        return true;
      }
      if (e.key === "Escape" && hasOpenModalDialog(document)) return false;
      const list = byId("slide-thumb-list");
      const target = e.target || document.activeElement;
      if (list && target && list.contains?.(target)) {
        if (handleThumbKeydown(e)) return true;
      }
      if (slideComments?.handleKeydown?.(e) === true) return true;
      if (slideAnim?.handleKeydown?.(e) === true) return true;
      if (extraTools.some((m) => m?.handleKeydown?.(e) === true)) return true;
      if (slideClipboard?.handleKeydown?.(e)) return true;
      if (slideCanvas?.handleKeydown?.(e)) return true;
      return false;
    }

    function bindShow() {
      // A slide set to move on by timing only (마우스를 클릭할 때 off) does not take a click.
      byId("slide-show-viewport")?.addEventListener("click", () => {
        if (!deck[showIdx]?.noClickAdvance || rehearsing()) advance();
      });
      byId("slide-show-overlay")?.addEventListener("click", (ev) => {
        const ov = byId("slide-show-overlay");
        if (ov && ev.target === ov && ov.dataset?.screen === "end-black") endShow();
      });
      byId("slide-show-overlay")?.addEventListener("keydown", (e) => {
        if (!showing) return;
        handleShowKey(e);
        e.stopPropagation?.();
      });
      host.__CONSORSOFFICE_SLIDE_SHOW_NEXT__ = () => { if (showing) advance(); };
      byId("slide-show-exit")?.addEventListener("click", () => endShow());
      document.addEventListener("fullscreenchange", () => {
        if (showing && fullscreenEntered && !document.fullscreenElement) endShow();
      });
    }

    function bindToolbar() {
      const clicks = {
        "btn-slide-duplicate": () => duplicateSlide(),
        "btn-slide-delete": () => removeSlide(),
        "btn-slide-move-up": () => moveUp(),
        "btn-slide-move-down": () => moveDown(),
        "btn-slide-show": () => startShow(false),
        "btn-slide-show-current": () => startShow(true),
      };
      for (const [id, run] of Object.entries(clicks)) byId(id)?.addEventListener("click", run);
      const aspect = byId("slide-aspect-select");
      // "사용자 지정" opens the size dialog; the select goes back to the size the deck has until the dialog applies another.
      aspect?.addEventListener("change", () => {
        if (aspect.value !== "custom") return setDeckAspect(aspect.value);
        aspect.value = pageSize.customSizeOf(deckAspect()) ? "custom" : deckAspect();
        host.__CONSORSOFFICE_SLIDE_RUN_ACT__?.("slide-size");
      });
    }

    function bind() {
      bindToolbar();
      bindThumbList();
      thumbView?.bind();
      bindMenu();
      bindShow();
      bindEditing();
      slideCanvas?.bind?.();
      slideDialogs?.bind?.();
      slideTools.forEach((m) => m?.bind?.());
      slideContextMenu?.bind?.();
    }

    return {
      bind,
      afterRender,
      scheduleThumbRefresh,
      handleKeydown,
      startShow,
      endShow,
      addSlide,
      duplicateSlide,
      removeSlide,
      moveUp,
      moveDown,
      setDeckAspect,
      setDeckSize,
      setDeckNumberStart,
      cycleDeckAspect,
      toggleDeckOrientation,
      appendLink,
      addComment: (text) => slideComments?.add(text) ?? false,
      runAct: (act) => host.__CONSORSOFFICE_SLIDE_RUN_ACT__?.(act) ?? false,      isShowing: () => showing,
    };
  }

  host.__CONSORSOFFICE_SLIDE_SHOW_RULES__ = { MAX_SHOW_SLIDES, normalizeShowSequence };
  host.__CONSORSOFFICE_CREATE_SLIDE_STUDIO__ = createSlideStudio;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
