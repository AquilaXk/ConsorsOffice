(function (host) {
  "use strict";

  // Slide canvas object clipboard (Cut / Copy / Paste / Duplicate) with offset placement
  // and 1-step undo. Only acts when focus is on the slide stage or canvas elements, never
  // hijacking <input>, <textarea>, <select>, or contenteditable zones.

  const MAX_ELEMENTS_PER_SLIDE = 256;
  const OFFSET_PT = 16;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const round2 = (v) => Math.round(v * 100) / 100;

  function isEditableField(el) {
    const node = el?.nodeType === 3 ? el.parentElement : el;
    if (!node || node.nodeType !== 1) return false;
    const tag = String(node.tagName || "").toUpperCase();
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || node.isContentEditable) return true;
    const ceEl = node.closest?.("#slide-title-zone, #slide-lower-zone, [contenteditable]");
    if (!ceEl) return false;
    if (ceEl.id === "slide-title-zone" || ceEl.id === "slide-lower-zone") return true;
    const ce = ceEl.getAttribute?.("contenteditable");
    return ce === "" || ce === "true" || ce === "plaintext-only";
  }

  const cssEsc = (v) => (typeof host.CSS?.escape === "function" ? host.CSS.escape(String(v)) : String(v).replace(/["\\]/g, "\\$&"));

  function createSlideClipboard(deps) {
    const { document, getActiveModule, getCanvas, setFeedback, slideDeckState: deck } = deps;
    let clipItems = [];
    let clipGroups = [];
    let pasteSeq = 0;
    let clipDeckSlides = new Set();

    function rememberDeck() {
      clipDeckSlides = new Set(Array.isArray(deck) ? deck : []);
    }

    function dropStaleClip() {
      if (clipItems.length === 0 || clipDeckSlides.size === 0) return false;
      if (Array.isArray(deck) && deck.some((s) => clipDeckSlides.has(s))) return false;
      clipItems = [];
      clipGroups = [];
      pasteSeq = 0;
      clipDeckSlides = new Set();
      return true;
    }

    function cloneElement(el) {
      return typeof structuredClone === "function" ? structuredClone(el) : JSON.parse(JSON.stringify(el));
    }

    function selectedElements(canvas) {
      const els = canvas?.getElements?.() || [];
      const ids = canvas?.getSelectedIds?.() || [];
      if (ids.length > 0) {
        const set = new Set(ids);
        return els.filter((e) => set.has(e.id));
      }
      const one = canvas?.getSelectedElement?.();
      return one ? [one] : [];
    }

    // Groups whose whole leaf set is part of the copied objects, so paste ties the copies back together.
    function selectedGroups(canvas, items) {
      const slide = canvas?.currentSlide?.();
      const groups = Array.isArray(slide?.groups) ? slide.groups : [];
      if (groups.length === 0) return [];
      const leaves = (id, depth = 0) => {
        const g = depth <= 8 ? groups.find((x) => x.id === id) : null;
        return g ? g.members.flatMap((m) => leaves(m, depth + 1)) : [id];
      };
      const chosen = new Set(items.map((e) => e.id));
      return groups.filter((g) => {
        const ids = leaves(g.id);
        return ids.length > 0 && ids.every((id) => chosen.has(id));
      }).map((g) => ({ ...g, members: Array.isArray(g.members) ? [...g.members] : [] }));
    }

    function copySelected() {
      const canvas = getCanvas?.();
      if (!canvas) return false;
      const items = selectedElements(canvas);
      if (items.length === 0) {
        setFeedback?.("복사할 슬라이드 개체를 먼저 선택하세요.");
        return false;
      }
      clipItems = items.map(cloneElement);
      clipGroups = selectedGroups(canvas, items);
      pasteSeq = 0;
      rememberDeck();
      setFeedback?.("슬라이드 개체 " + clipItems.length + "개 복사");
      return true;
    }

    function cutSelected() {
      const canvas = getCanvas?.();
      if (!canvas) return false;
      const items = selectedElements(canvas);
      if (items.length === 0) {
        setFeedback?.("잘라낼 슬라이드 개체를 먼저 선택하세요.");
        return false;
      }
      const cutIds = new Set(items.map((e) => e.id));
      clipItems = items.map(cloneElement);
      clipGroups = selectedGroups(canvas, items);
      pasteSeq = 0;
      rememberDeck();
      const cut = canvas.mutateWithUndo?.((els) => {
        for (let i = els.length - 1; i >= 0; i -= 1) {
          if (cutIds.has(els[i].id)) els.splice(i, 1);
        }
        canvas.clearSelection?.();
        return true;
      });
      if (cut) host.__CONSORSOFFICE_SLIDE_EXT__?.prune?.(canvas.currentSlide?.());
      document.getElementById("slide-stage-box")?.focus?.();
      setFeedback?.("슬라이드 개체 " + clipItems.length + "개 잘라내기");
      return true;
    }

    function appendRemappedGroups(canvas, els, groups, elemMap) {
      if (!Array.isArray(groups) || groups.length === 0) return;
      const slide = canvas.currentSlide?.();
      if (!slide) return;
      const existing = Array.isArray(slide.groups) ? slide.groups : [];
      const used = new Set([...els.map((e) => String(e.id || "")), ...existing.map((g) => String(g.id || ""))]);
      let seq = existing.length + 1;
      const nextId = () => {
        while (used.has("grp-" + seq)) seq += 1;
        const id = "grp-" + seq;
        used.add(id);
        return id;
      };
      const groupMap = new Map();
      for (const g of groups) groupMap.set(g.id, nextId());
      const mappedGroupIds = new Set(groupMap.values());
      let pending = groups.map((g) => {
        const members = [];
        for (const m of g.members) {
          const mapped = elemMap.get(m) || groupMap.get(m);
          if (mapped && !members.includes(mapped)) members.push(mapped);
        }
        return { id: groupMap.get(g.id), old: g, members };
      }).filter((g) => g.members.length >= 2);
      for (let changed = true; changed;) {
        changed = false;
        const live = new Set(pending.map((g) => g.id));
        const next = [];
        for (const g of pending) {
          const members = g.members.filter((m) => !mappedGroupIds.has(m) || live.has(m));
          if (members.length !== g.members.length) { g.members = members; changed = true; }
          if (g.members.length >= 2) next.push(g);
          else changed = true;
        }
        pending = next;
      }
      if (pending.length === 0) return;
      const added = pending.map((g) => {
        const out = { id: g.id, members: g.members };
        if (g.old.name) out.name = g.old.name;
        if (g.old.hidden === true) out.hidden = true;
        return out;
      });
      slide.groups = [...existing, ...added];
    }

    function insertOffsetBatch(items, stepCount, label, groups = []) {
      const canvas = getCanvas?.();
      if (!canvas || !Array.isArray(items) || items.length === 0) return false;
      const stage = canvas.stageSize?.() || { w: 960, h: 540 };
      const codec = host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__;
      const delta = OFFSET_PT * stepCount;
      let addedIds = [];
      let blocked = false;
      const ok = canvas.mutateWithUndo?.((els) => {
        if (els.length + items.length > MAX_ELEMENTS_PER_SLIDE) {
          blocked = true;
          return false;
        }
        const used = new Set(els.map((e) => String(e.id || "")));
        let nextNum = els.length + 1;
        const freshId = () => {
          while (used.has("el-" + nextNum)) nextNum += 1;
          const id = "el-" + nextNum;
          used.add(id);
          return id;
        };
        addedIds = [];
        const elemMap = new Map();
        for (const src of items) {
          const copy = cloneElement(src);
          const id = freshId();
          const w = Number(copy.w) || 80;
          const h = Number(copy.h) || 40;
          const nx = round2(clamp((Number(copy.x) || 0) + delta, 0, Math.max(0, stage.w - w)));
          const ny = round2(clamp((Number(copy.y) || 0) + delta, 0, Math.max(0, stage.h - h)));
          copy.id = id;
          copy.x = nx;
          copy.y = ny;
          const aspect = document.getElementById("slide-stage-box")?.dataset.aspect || "16:9";
          const orientation = document.getElementById("slide-stage-box")?.dataset.orientation || "landscape";
          const norm = codec?.normalizeSlideElement ? codec.normalizeSlideElement(copy, aspect, id, orientation) : copy;
          if (norm) {
            els.push(norm);
            addedIds.push(norm.id);
            elemMap.set(src.id, norm.id);
          }
        }
        if (addedIds.length > 0) appendRemappedGroups(canvas, els, groups, elemMap);
        return addedIds.length > 0;
      });
      if (blocked) {
        setFeedback?.("슬라이드당 개체 수 한도(" + MAX_ELEMENTS_PER_SLIDE + "개)를 초과했습니다.");
        return false;
      }
      if (!ok) return false;
      canvas.setSelectedIds?.(addedIds);
      const lastCard = document.querySelector('#slide-canvas-layer .slide-el[data-element-id="' + cssEsc(addedIds.at(-1)) + '"]');
      lastCard?.focus?.();
      setFeedback?.("슬라이드 개체 " + addedIds.length + "개 " + label);
      return true;
    }

    function pasteClipboard() {
      dropStaleClip();
      if (clipItems.length === 0) {
        setFeedback?.("붙여넣을 슬라이드 개체가 없습니다.");
        return false;
      }
      pasteSeq += 1;
      return insertOffsetBatch(clipItems, pasteSeq, "붙여넣기", clipGroups);
    }

    function pasteTextOnly() {
      dropStaleClip();
      if (clipItems.length === 0) {
        setFeedback?.("붙여넣을 슬라이드 개체가 없습니다.");
        return false;
      }
      const texts = clipItems.filter((item) => typeof item.text === "string" && item.text.length > 0);
      if (texts.length === 0) {
        setFeedback?.("붙여넣을 텍스트가 없습니다.");
        return false;
      }
      pasteSeq += 1;
      const stage = getCanvas?.()?.stageSize?.() || { w: 960, h: 540 };
      const delta = OFFSET_PT * pasteSeq;
      const items = texts.map((item) => ({
        kind: "textbox",
        x: round2(clamp((Number(item.x) || 0) + delta, 0, Math.max(0, stage.w - (Number(item.w) || 160)))),
        y: round2(clamp((Number(item.y) || 0) + delta, 0, Math.max(0, stage.h - (Number(item.h) || 60)))),
        w: Math.max(80, Number(item.w) || 160),
        h: Math.max(30, Number(item.h) || 60),
        text: item.text,
        fontSizePt: 18,
        color: "111827",
      }));
      return insertOffsetBatch(items, 0, "텍스트만 붙여넣기");
    }

    function duplicateSelected() {
      const canvas = getCanvas?.();
      if (!canvas) return false;
      const items = selectedElements(canvas);
      if (items.length === 0) {
        setFeedback?.("복제할 슬라이드 개체를 먼저 선택하세요.");
        return false;
      }
      return insertOffsetBatch(items.map(cloneElement), 1, "복제", selectedGroups(canvas, items));
    }

    function canHandleKey(ev) {
      if (getActiveModule?.() !== "SLIDE") return false;
      if (ev.isComposing || ev.altKey || !(ev.ctrlKey || ev.metaKey)) return false;
      const hasModal = host.__CONSORSOFFICE_DOCKED_PANELS__
        ? host.__CONSORSOFFICE_DOCKED_PANELS__.hasForegroundModal(document)
        : Boolean(document.querySelector("dialog[open]:not(#slide-select-dialog):not(#slide-comments-dialog):not(#slide-anim-dialog):not(#outline-dialog):not(#a11y-check-dialog)"));
      if (hasModal || document.querySelector("#slide-show-overlay:not([hidden])")) return false;
      const target = ev.target || document.activeElement;
      if (isEditableField(target)) return false;
      const stageBox = document.getElementById("slide-stage-box");
      const activeEl = document.activeElement;
      const inStage = Boolean(stageBox && ((target && stageBox.contains?.(target)) || (activeEl && stageBox.contains?.(activeEl))));
      if (!inStage) return false;
      if (activeEl && isEditableField(activeEl)) return false;
      return true;
    }

    function handleKeydown(ev) {
      if (!canHandleKey(ev)) return false;
      const key = String(ev.key || "").toUpperCase();
      const code = String(ev.code || "");
      const letter = /^Key([XCVD])$/.exec(code)?.[1] || (["X", "C", "V", "D"].includes(key) ? key : "");
      if (!letter || ev.shiftKey) return false;
      const canvas = getCanvas?.();
      const hasSel = selectedElements(canvas).length > 0;
      if (letter === "C" && hasSel) {
        ev.preventDefault?.();
        return copySelected();
      }
      if (letter === "X" && hasSel) {
        ev.preventDefault?.();
        return cutSelected();
      }
      if (letter === "D" && hasSel) {
        ev.preventDefault?.();
        return duplicateSelected();
      }
      if (letter === "V" && clipItems.length > 0) {
        ev.preventDefault?.();
        return pasteClipboard();
      }
      return false;
    }

    function runMenuClipboard(cmd, writeClip) {
      if (isEditableField(document.activeElement)) {
        const execName = { "clip-cut": "cut", "clip-copy": "copy", "clip-paste": "paste" }[cmd];
        if (!execName) return false;
        const util = host.__CONSORSOFFICE_WORKSPACE_SESSION_UTILS__?.execTextFieldEdit;
        if (typeof util === "function") return util(execName, document, writeClip);
        try {
          return typeof document.execCommand === "function" ? Boolean(document.execCommand(execName)) : false;
        } catch {
          return false;
        }
      }
      if (cmd === "clip-cut") return cutSelected();
      if (cmd === "clip-copy") return copySelected();
      if (cmd === "clip-paste") return pasteClipboard();
      if (cmd === "paste-text-only") return pasteTextOnly();
      return false;
    }

    return {
      copySelected,
      cutSelected,
      pasteClipboard,
      pasteTextOnly,
      duplicateSelected,
      runMenuClipboard,
      handleKeydown,
      hasClipboard: () => { dropStaleClip(); return clipItems.length > 0; },
      clearClipboard: () => { clipItems = []; clipGroups = []; pasteSeq = 0; clipDeckSlides = new Set(); },
    };
  }

  host.__CONSORSOFFICE_CREATE_SLIDE_CLIPBOARD__ = createSlideClipboard;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
