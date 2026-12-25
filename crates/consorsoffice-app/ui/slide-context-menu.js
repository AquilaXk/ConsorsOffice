(function (host) {
  "use strict";

  // Slide canvas right-click context menu (#slide-context-menu canvas mode) and multi-object
  // alignment / distribution (`맞춤`, official Korean office suite terminology).

  const round2 = (v) => Math.round(v * 100) / 100;
  const ALIGN_LABELS = Object.freeze({
    "align-left": "왼쪽 맞춤",
    "align-center": "가운데 맞춤",
    "align-right": "오른쪽 맞춤",
    "align-top": "위쪽 맞춤",
    "align-middle": "중간 맞춤",
    "align-bottom": "아래쪽 맞춤",
    "distribute-h": "가로 간격을 동일하게",
    "distribute-v": "세로 간격을 동일하게",
  });

  function createSlideContextMenu(deps) {
    const { document, getActiveModule, getCanvas, getClipboard, setFeedback } = deps;

    const byId = (id) => document.getElementById(id);

    const isAnyMenuOpen = () => {
      const menu = byId("slide-context-menu");
      return Boolean(menu && !menu.hidden);
    };

    const isCanvasMenuOpen = () => {
      const menu = byId("slide-context-menu");
      return Boolean(menu && !menu.hidden && menu.dataset.mode === "canvas");
    };

    function closeCanvasMenu() {
      const menu = byId("slide-context-menu");
      if (menu && !menu.hidden) {
        menu.hidden = true;
        delete menu.dataset.mode;
      }
    }

    function selectedList(canvas) {
      const els = canvas?.getElements?.() || [];
      const ids = canvas?.getSelectedIds?.() || [];
      if (ids.length > 0) {
        const idSet = new Set(ids);
        return els.filter((e) => idSet.has(e.id));
      }
      const one = canvas?.getSelectedElement?.();
      return one ? [one] : [];
    }

    function selectionUnits(canvas) {
      const els = canvas?.getElements?.() || [];
      const ids = canvas?.getSelectedIds?.() || [];
      const chosen = ids.length > 0
        ? els.filter((e) => ids.includes(e.id))
        : (canvas?.getSelectedElement?.() ? [canvas.getSelectedElement()] : []);
      if (chosen.length === 0) return [];
      const slide = canvas.currentSlide?.();
      const api = host.__CONSORSOFFICE_SLIDE_GROUP__;
      if (!slide || typeof api?.topOf !== "function" || typeof api?.leavesOf !== "function" || typeof api?.unionBounds !== "function") {
        return chosen.map((el) => ({ els: [el], box: { x: el.x, y: el.y, w: el.w, h: el.h } }));
      }
      const byId = new Map(els.map((e) => [e.id, e]));
      const seen = new Set();
      const units = [];
      for (const el of chosen) {
        const top = api.topOf(slide, el.id);
        if (seen.has(top)) continue;
        seen.add(top);
        const leaves = api.leavesOf(slide, top).map((id) => byId.get(id)).filter(Boolean);
        if (leaves.length === 0) continue;
        units.push({ els: leaves, box: api.unionBounds(leaves) });
      }
      return units;
    }

    function shiftUnit(unit, dxRaw, dyRaw, stage) {
      const minX = Math.min(...unit.els.map((e) => e.x));
      const maxX = Math.max(...unit.els.map((e) => e.x + e.w));
      const minY = Math.min(...unit.els.map((e) => e.y));
      const maxY = Math.max(...unit.els.map((e) => e.y + e.h));
      const dx = dxRaw > 0 ? Math.min(dxRaw, Math.max(0, stage.w - maxX)) : Math.max(dxRaw, -minX);
      const dy = dyRaw > 0 ? Math.min(dyRaw, Math.max(0, stage.h - maxY)) : Math.max(dyRaw, -minY);
      if (dx === 0 && dy === 0) return false;
      for (const el of unit.els) {
        el.x = round2(el.x + dx);
        el.y = round2(el.y + dy);
      }
      return true;
    }

    function alignElements(mode) {
      const canvas = getCanvas?.();
      if (!canvas || !Object.hasOwn(ALIGN_LABELS, mode)) return false;
      const units = selectionUnits(canvas);
      if (mode === "distribute-h" || mode === "distribute-v") {
        if (units.length < 3) {
          setFeedback?.("간격을 동일하게 맞추려면 개체를 3개 이상 선택하세요.");
          return false;
        }
        const horiz = mode === "distribute-h";
        const stage = canvas.stageSize?.() || { w: 960, h: 540 };
        let changed = false;
        canvas.mutateWithUndo?.(() => {
          changed = false;
          const sorted = units.slice().sort((a, b) => (horiz ? a.box.x - b.box.x : a.box.y - b.box.y));
          const first = sorted[0].box;
          const last = sorted[sorted.length - 1].box;
          const totalSpan = horiz ? last.x + last.w - first.x : last.y + last.h - first.y;
          const totalSize = sorted.reduce((acc, unit) => acc + (horiz ? unit.box.w : unit.box.h), 0);
          const gap = (totalSpan - totalSize) / (sorted.length - 1);
          let cursor = horiz ? first.x + first.w + gap : first.y + first.h + gap;
          for (let i = 1; i < sorted.length - 1; i += 1) {
            const unit = sorted[i];
            const dx = horiz ? round2(cursor - unit.box.x) : 0;
            const dy = horiz ? 0 : round2(cursor - unit.box.y);
            if (shiftUnit(unit, dx, dy, stage)) changed = true;
            cursor += (horiz ? unit.box.w : unit.box.h) + gap;
          }
          return changed;
        });
        if (changed) setFeedback?.(ALIGN_LABELS[mode] + " 적용");
        return changed;
      }

      if (units.length === 0) {
        setFeedback?.("맞춤할 슬라이드 개체를 먼저 선택하세요.");
        return false;
      }
      const stage = canvas.stageSize?.() || { w: 960, h: 540 };
      const box = units.length === 1
        ? { minX: 0, maxX: stage.w, minY: 0, maxY: stage.h }
        : {
            minX: Math.min(...units.map((u) => u.box.x)),
            maxX: Math.max(...units.map((u) => u.box.x + u.box.w)),
            minY: Math.min(...units.map((u) => u.box.y)),
            maxY: Math.max(...units.map((u) => u.box.y + u.box.h)),
          };
      const midX = (box.minX + box.maxX) / 2;
      const midY = (box.minY + box.maxY) / 2;
      let changed = false;
      canvas.mutateWithUndo?.(() => {
        changed = false;
        for (const unit of units) {
          let dx = 0;
          let dy = 0;
          if (mode === "align-left") dx = box.minX - unit.box.x;
          else if (mode === "align-center") dx = midX - (unit.box.x + unit.box.w / 2);
          else if (mode === "align-right") dx = box.maxX - (unit.box.x + unit.box.w);
          else if (mode === "align-top") dy = box.minY - unit.box.y;
          else if (mode === "align-middle") dy = midY - (unit.box.y + unit.box.h / 2);
          else if (mode === "align-bottom") dy = box.maxY - (unit.box.y + unit.box.h);
          if (shiftUnit(unit, round2(dx), round2(dy), stage)) changed = true;
        }
        return changed;
      });
      if (changed) setFeedback?.(ALIGN_LABELS[mode] + " 적용");
      return changed;
    }

    function openCanvasMenu(ev) {
      const menu = byId("slide-context-menu");
      const thumbGrp = byId("slide-ctx-thumb-group");
      const canvasGrp = byId("slide-ctx-canvas-group");
      const canvas = getCanvas?.();
      if (!menu || !thumbGrp || !canvasGrp || !canvas) return;
      thumbGrp.hidden = true;
      canvasGrp.hidden = false;
      menu.dataset.mode = "canvas";
      const hasSel = selectedList(canvas).length > 0;
      const canPaste = Boolean(getClipboard?.()?.hasClipboard?.());
      canvasGrp.querySelectorAll("[data-slide-canvas-act]").forEach((item) => {
        const act = item.dataset.slideCanvasAct;
        const ok = act === "paste" ? canPaste : hasSel;
        item.setAttribute("aria-disabled", ok ? "false" : "true");
      });
      const vw = Number(host.innerWidth) || 1280;
      const vh = Number(host.innerHeight) || 760;
      const left = Math.max(0, Math.min(vw - 216, Number(ev.clientX) || 0));
      const top = Math.max(0, Math.min(vh - 280, Number(ev.clientY) || 0));
      menu.style.left = left + "px";
      menu.style.top = top + "px";
      menu.hidden = false;
    }

    function runCanvasAction(act) {
      const canvas = getCanvas?.();
      const clip = getClipboard?.();
      if (!canvas) return false;
      if (act === "edit-object") return Boolean(host.__CONSORSOFFICE_SLIDE_RUN_ACT__?.("edit-object"));
      if (act === "cut") return Boolean(clip?.cutSelected?.());
      if (act === "copy") return Boolean(clip?.copySelected?.());
      if (act === "paste") return Boolean(clip?.pasteClipboard?.());
      if (act === "duplicate") return Boolean(clip?.duplicateSelected?.());
      if (act === "bring-front") return Boolean(canvas.bringToFront?.());
      if (act === "bring-forward") return Boolean(canvas.bringForward?.());
      if (act === "send-backward") return Boolean(canvas.sendBackward?.());
      if (act === "send-back") return Boolean(canvas.sendToBack?.());
      if (act === "delete") return Boolean(canvas.deleteElement?.());
      return false;
    }

    function bind() {
      const stage = byId("slide-stage-box");
      const menu = byId("slide-context-menu");
      const canvasGrp = byId("slide-ctx-canvas-group");
      stage?.addEventListener("contextmenu", (ev) => {
        if (getActiveModule?.() !== "SLIDE") return;
        const card = ev.target?.closest?.(".slide-el");
        if (!card && (ev.target?.closest?.("#slide-title-zone") || ev.target?.closest?.("#slide-lower-zone"))) return;
        const canvas = getCanvas?.();
        if (card) {
          const elId = card.dataset.elementId;
          const ids = canvas?.getSelectedIds?.() || [];
          if (elId && !ids.includes(elId)) canvas?.selectElement?.(elId);
        }
        ev.preventDefault?.();
        openCanvasMenu(ev);
      });
      canvasGrp?.addEventListener("click", (ev) => {
        const item = ev.target?.closest?.("[data-slide-canvas-act]");
        if (!item || item.getAttribute("aria-disabled") === "true") return;
        ev.stopPropagation?.();
        const act = item.dataset.slideCanvasAct;
        closeCanvasMenu();
        runCanvasAction(act);
      });
      document.addEventListener("mousedown", (ev) => {
        if (isAnyMenuOpen() && menu && !menu.contains(ev.target)) closeCanvasMenu();
      });
      const closeIfOutside = (ev) => {
        if (isAnyMenuOpen() && (ev.target?.closest?.("dialog[open]") || (menu && !menu.contains?.(ev.target)))) {
          closeCanvasMenu();
        }
      };
      document.addEventListener("focusin", closeIfOutside);
      document.addEventListener("focus", closeIfOutside, true);
      const wrapDialogForCtxMenu = (dlg) => {
        for (const m of ["showModal", "show"]) {
          const orig = dlg[m];
          if (typeof orig === "function" && !orig._eoSlideCtxWrapped) {
            const wrapped = function (...args) { closeCanvasMenu(); return orig.apply(this, args); };
            wrapped._eoSlideCtxWrapped = true;
            dlg[m] = wrapped;
          }
        }
      };
      const dialogLazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
      dialogLazy?.addGlobalEnhancer?.(wrapDialogForCtxMenu, document);
      for (const dlg of document.querySelectorAll?.("dialog") || []) {
        if (dialogLazy?.isPending?.(dlg, document)) continue;
        wrapDialogForCtxMenu(dlg);
      }
      if (typeof host.MutationObserver === "function" && document.body) {
        const obs = new host.MutationObserver(() => {
          if (isAnyMenuOpen() && document.querySelector("dialog[open]")) closeCanvasMenu();
        });
        obs.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["open"] });
      }
      byId("menu-bar")?.addEventListener("mousedown", () => {
        if (isAnyMenuOpen()) closeCanvasMenu();
      });
      host.addEventListener?.("blur", () => {
        if (isAnyMenuOpen()) closeCanvasMenu();
      });
      document.addEventListener("keydown", (ev) => {
        if (isCanvasMenuOpen() && ev.key === "Escape") {
          ev.preventDefault?.();
          ev.stopPropagation?.();
          closeCanvasMenu();
        }
      }, true);
    }

    return {
      bind,
      alignElements,
      openCanvasMenu,
      closeCanvasMenu,
      runCanvasAction,
      isCanvasMenuOpen,
    };
  }

  host.__CONSORSOFFICE_CREATE_SLIDE_CONTEXT_MENU__ = createSlideContextMenu;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
