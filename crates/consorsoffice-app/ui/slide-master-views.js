(function (host) {
  "use strict";

  // 보기 > 노트 마스터 & 유인물 마스터 interactive editing views (PD-488).
  // Persists settings into `deck[*].handoutMaster` and `deck[*].notesMaster`, which round-trip
  // through PPTX (`ppt/handoutMasters/handoutMaster1.xml`, `ppt/notesMasters/notesMaster1.xml`)
  // and ODP (`settings.xml`), and synchronizes print handout layouts (`slide-handout.js`).
  const DEFAULT_HANDOUT = Object.freeze({
    slidesPerPage: 6,
    landscape: false,
    backgroundHex: "",
    showHeader: true,
    showDate: true,
    showFooter: true,
    showPageNumber: true,
  });
  const DEFAULT_NOTES = Object.freeze({
    landscape: false,
    backgroundHex: "",
    font: "",
    fontSizePt: 12,
    colorHex: "",
    showHeader: true,
    showDate: true,
    showFooter: true,
    showPageNumber: true,
  });

  function createSlideMasterViews(deps) {
    const { document, slideDeckState: deck, pushUndoSnapshot, noteActivity } = deps;
    const $ = (id) => document.getElementById(id);
    const fx = () => host.__CONSORSOFFICE_SLIDE_FX__;
    const ext = () => host.__CONSORSOFFICE_SLIDE_EXT__;
    const say = (msg) => {
      const fb = $("status-command-feedback");
      if (fb) fb.textContent = msg;
    };

    let activeMode = null; // null | "handout" | "notes"
    let boundFirst = null;

    const currentHandout = () => ({ ...DEFAULT_HANDOUT, ...(ext()?.normalizeHandoutMaster?.(deck[0]?.handoutMaster) || {}) });
    const currentNotes = () => ({ ...DEFAULT_NOTES, ...(ext()?.normalizeNotesMaster?.(deck[0]?.notesMaster) || {}) });

    function setDeckMaster(key, normalized) {
      pushUndoSnapshot(false);
      for (const s of deck) {
        if (normalized) s[key] = structuredClone(normalized);
        else delete s[key];
      }
      noteActivity();
    }

    function syncControls() {
      const panel = $("slide-master-view-panel");
      if (!panel) return;
      const isHandout = activeMode === "handout";
      const isNotes = activeMode === "notes";
      panel.hidden = !activeMode;
      panel.dataset.masterMode = activeMode || "";
      const ws = $("slide-workspace");
      if (ws) ws.hidden = Boolean(activeMode);
      const title = $("slide-master-view-title");
      if (title) title.textContent = isHandout ? "유인물 마스터" : isNotes ? "노트 마스터" : "";
      const hSec = $("slide-master-handout-controls");
      const nSec = $("slide-master-notes-controls");
      if (hSec) hSec.hidden = !isHandout;
      if (nSec) nSec.hidden = !isNotes;
      if (isHandout) {
        const hm = currentHandout();
        const set = (id, v) => { const el = $(id); if (el) el.value = v; };
        const chk = (id, v) => { const el = $(id); if (el) el.checked = Boolean(v); };
        set("slide-hm-count", String(hm.slidesPerPage));
        set("slide-hm-orient", hm.landscape ? "landscape" : "portrait");
        set("slide-hm-bg", "#" + (fx()?.hex6(hm.backgroundHex, "FFFFFF") || "FFFFFF").toLowerCase());
        chk("slide-hm-hdr", hm.showHeader);
        chk("slide-hm-dt", hm.showDate);
        chk("slide-hm-ftr", hm.showFooter);
        chk("slide-hm-num", hm.showPageNumber);
      } else if (isNotes) {
        const nm = currentNotes();
        const set = (id, v) => { const el = $(id); if (el) el.value = v; };
        const chk = (id, v) => { const el = $(id); if (el) el.checked = Boolean(v); };
        set("slide-nm-orient", nm.landscape ? "landscape" : "portrait");
        set("slide-nm-bg", "#" + (fx()?.hex6(nm.backgroundHex, "FFFFFF") || "FFFFFF").toLowerCase());
        const fontSel = $("slide-nm-font");
        const wantFont = nm.font || "";
        if (fontSel && wantFont && !Array.from(fontSel.options || []).some((o) => o.value === wantFont)) {
          const opt = document.createElement("option");
          opt.value = wantFont;
          opt.textContent = wantFont;
          fontSel.appendChild(opt);
        }
        set("slide-nm-font", wantFont);
        host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(fontSel);
        set("slide-nm-size", String(nm.fontSizePt || 12));
        set("slide-nm-color", "#" + (fx()?.hex6(nm.colorHex, "111827") || "111827").toLowerCase());
        chk("slide-nm-hdr", nm.showHeader);
        chk("slide-nm-dt", nm.showDate);
        chk("slide-nm-ftr", nm.showFooter);
        chk("slide-nm-num", nm.showPageNumber);
      }
      renderPreview();
    }

    function renderPreview() {
      const sheet = $("slide-master-view-preview");
      if (!sheet || !activeMode) return;
      const isHandout = activeMode === "handout";
      const cfg = isHandout ? currentHandout() : currentNotes();
      sheet.className = "slide-master-page" + (cfg.landscape ? " is-landscape" : "");
      sheet.style.backgroundColor = cfg.backgroundHex ? "#" + cfg.backgroundHex : "";
      const hf = deck[0]?.handoutFooter || {};
      const makeCorner = (cls, text, visible) => {
        const div = document.createElement("div");
        div.className = "slide-master-ph " + cls;
        div.hidden = !visible;
        div.textContent = text;
        return div;
      };
      const topBar = document.createElement("div");
      topBar.className = "slide-master-bar";
      topBar.appendChild(makeCorner("is-left", hf.header || "머리글", cfg.showHeader));
      topBar.appendChild(makeCorner("is-right", hf.date?.kind === "fixed" ? hf.date.text : "날짜", cfg.showDate));
      const body = document.createElement("div");
      if (isHandout) {
        body.className = "slide-master-handout-grid";
        const grids = host.__CONSORSOFFICE_SLIDE_HANDOUT__?.GRIDS || { 1: [1, 1], 2: [1, 2], 3: [1, 3], 4: [2, 2], 6: [2, 3], 9: [3, 3] };
        const [cols, rows] = grids[cfg.slidesPerPage] || [2, 3];
        body.style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
        body.style.gridTemplateRows = `repeat(${rows}, 1fr)`;
        for (let i = 0; i < cfg.slidesPerPage; i += 1) {
          const box = document.createElement("div");
          box.className = "slide-master-slot";
          box.textContent = String(i + 1);
          body.appendChild(box);
        }
      } else {
        body.className = "slide-master-notes-body";
        const slideBox = document.createElement("div");
        slideBox.className = "slide-master-notes-slide";
        slideBox.textContent = deck[0]?.title || "슬라이드 이미지";
        const textBox = document.createElement("div");
        textBox.className = "slide-master-notes-text";
        if (cfg.font) textBox.style.fontFamily = `"${cfg.font}"`;
        if (cfg.fontSizePt) textBox.style.fontSize = cfg.fontSizePt + "pt";
        if (cfg.colorHex) textBox.style.color = "#" + cfg.colorHex;
        textBox.textContent = typeof deck[0]?.notes === "string" && deck[0].notes ? deck[0].notes : "발표자 메모 본문";
        body.appendChild(slideBox);
        body.appendChild(textBox);
      }
      const botBar = document.createElement("div");
      botBar.className = "slide-master-bar";
      botBar.appendChild(makeCorner("is-left", hf.footer || "바닥글", cfg.showFooter));
      botBar.appendChild(makeCorner("is-right", "1", cfg.showPageNumber));
      sheet.replaceChildren(topBar, body, botBar);
    }

    function commitHandout() {
      const spp = Number($("slide-hm-count")?.value || 6);
      const rawBg = fx()?.hex6($("slide-hm-bg")?.value, "FFFFFF") || "FFFFFF";
      const next = ext()?.normalizeHandoutMaster?.({
        slidesPerPage: spp,
        landscape: $("slide-hm-orient")?.value === "landscape",
        backgroundHex: rawBg === "FFFFFF" ? "" : rawBg,
        showHeader: Boolean($("slide-hm-hdr")?.checked),
        showDate: Boolean($("slide-hm-dt")?.checked),
        showFooter: Boolean($("slide-hm-ftr")?.checked),
        showPageNumber: Boolean($("slide-hm-num")?.checked),
      });
      setDeckMaster("handoutMaster", next);
      host.__CONSORSOFFICE_SLIDE_HANDOUT__?.setLayout?.("handout" + (next || DEFAULT_HANDOUT).slidesPerPage);
      renderPreview();
      say("유인물 마스터를 적용했습니다");
    }

    function commitNotes() {
      const rawBg = fx()?.hex6($("slide-nm-bg")?.value, "FFFFFF") || "FFFFFF";
      const rawClr = fx()?.hex6($("slide-nm-color")?.value, "111827") || "111827";
      const next = ext()?.normalizeNotesMaster?.({
        landscape: $("slide-nm-orient")?.value === "landscape",
        backgroundHex: rawBg === "FFFFFF" ? "" : rawBg,
        font: String($("slide-nm-font")?.value || "").trim(),
        fontSizePt: Number($("slide-nm-size")?.value || 12),
        colorHex: rawClr === "111827" ? "" : rawClr,
        showHeader: Boolean($("slide-nm-hdr")?.checked),
        showDate: Boolean($("slide-nm-dt")?.checked),
        showFooter: Boolean($("slide-nm-ftr")?.checked),
        showPageNumber: Boolean($("slide-nm-num")?.checked),
      });
      setDeckMaster("notesMaster", next);
      renderPreview();
      say("노트 마스터를 적용했습니다");
    }

    function open(mode) {
      if (!activeMode) host.__CONSORSOFFICE_SLIDE_RUN_ACT__?.("view-normal");
      activeMode = mode;
      boundFirst = deck[0] || null;
      syncControls();
      say(mode === "handout" ? "유인물 마스터" : "노트 마스터");
    }

    function close() {
      if (!activeMode) return;
      activeMode = null;
      boundFirst = null;
      syncControls();
      say("마스터 보기를 닫았습니다");
    }

    function hasOpenDialog() {
      return Array.from(document.querySelectorAll("dialog") || []).some((d) => d.open);
    }

    function handleKeydown(ev) {
      if (activeMode && ev.key === "Escape") {
        if (hasOpenDialog()) return false;
        ev.preventDefault?.();
        close();
        return true;
      }
      return false;
    }

    const LEAVE_ACTS = new Set(["view-normal", "view-sorter", "view-reading", "view-outline", "slide-master", "show-start", "show-current", "show-presenter"]);

    function run(act) {
      if (act === "handout-master") {
        open("handout");
        return true;
      }
      if (act === "notes-master") {
        open("notes");
        return true;
      }
      if (activeMode && LEAVE_ACTS.has(act)) {
        close();
        return false;
      }
      return false;
    }

    function bind() {
      for (const id of ["slide-hm-count", "slide-hm-orient", "slide-hm-bg", "slide-hm-hdr", "slide-hm-dt", "slide-hm-ftr", "slide-hm-num"]) {
        $(id)?.addEventListener("change", commitHandout);
      }
      for (const id of ["slide-nm-orient", "slide-nm-bg", "slide-nm-font", "slide-nm-size", "slide-nm-color", "slide-nm-hdr", "slide-nm-dt", "slide-nm-ftr", "slide-nm-num"]) {
        $(id)?.addEventListener("change", commitNotes);
      }
      $("btn-slide-master-view-hf")?.addEventListener("click", () => {
        host.__CONSORSOFFICE_SLIDE_RUN_ACT__?.("handout-footer");
      });
      $("btn-slide-master-view-close")?.addEventListener("click", close);
    }

    function onRender() {
      if (!activeMode) return;
      if ((deck[0] || null) !== boundFirst) {
        activeMode = null;
        boundFirst = null;
        syncControls();
        return;
      }
      syncControls();
    }

    return { bind, run, handleKeydown, closeAll: close, onRender, isOpen: () => Boolean(activeMode), mode: () => activeMode };
  }

  host.__CONSORSOFFICE_CREATE_SLIDE_MASTER_VIEWS__ = createSlideMasterViews;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
