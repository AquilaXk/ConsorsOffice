(function (host) {
  "use strict";

  // SLIDE 펜 탭: 형광펜·펜·자펜·지우개·모두 지우기, 색·두께, 잉크 표시, 올가미.
  // 슬라이드 무대 위의 투명 SVG 레이어에 path로 남기므로 슬라이드 모델·저장 스냅숏을 건드리지 않는다.
  const document = host.document;
  if (!document) return;

  const COLORS = Object.freeze([
    ["#111827", "검정"],
    ["#357bff", "파랑"],
    ["#e5483f", "빨강"],
    ["#3f9a48", "초록"],
    ["#e87a1f", "주황"],
    ["#f6e04c", "노랑"],
  ]);
  const WIDTHS = Object.freeze([[1, "1 pt"], [2, "2 pt"], [4, "4 pt"], [8, "8 pt"], [12, "12 pt"]]);
  const TOOLS = Object.freeze({
    highlighter: { label: "형광펜", width: 14, opacity: 0.45 },
    felt: { label: "펜", width: 3, opacity: 1 },
    ball: { label: "자펜", width: 1.5, opacity: 1 },
    eraser: { label: "지우개" },
    lasso: { label: "올가미" },
  });

  const state = { tool: "", lastTool: "", color: "#111827", width: 2, visible: true, seq: 0, drawing: null, lasso: null };
  const byId = (id) => document.getElementById(id);
  const stageEl = () => document.querySelector("#pane-slide .slide-stage") || byId("slide-stage-box");
  const layerEl = () => byId("slide-ink-layer");
  const feedback = (text) => { const el = byId("status-command-feedback"); if (el) el.textContent = text; };

  function ensureLayer() {
    const stage = stageEl();
    if (!stage) return null;
    let layer = layerEl();
    if (!layer) {
      const ns = "http://www.w3.org/2000/svg";
      const make = (tag) => (typeof document.createElementNS === "function" ? document.createElementNS(ns, tag) : document.createElement(tag));
      layer = make("svg");
      layer.id = "slide-ink-layer";
      layer.setAttribute("class", "slide-ink-layer");
      layer.setAttribute("aria-label", "잉크 주석");
      layer.setAttribute("role", "img");
      layer.dataset.eoInkLayer = "1";
      layer.style.position = "absolute";
      layer.style.left = "0";
      layer.style.top = "0";
      layer.style.width = "100%";
      layer.style.height = "100%";
      layer.style.zIndex = "60";
      layer.style.overflow = "visible";
      layer.addEventListener("pointerdown", onPointerDown);
      layer.addEventListener("pointermove", onPointerMove);
      layer.addEventListener("pointerup", onPointerUp);
      layer.addEventListener("pointercancel", onPointerUp);
      if (host.getComputedStyle?.(stage)?.position === "static") stage.style.position = "relative";
      stage.appendChild(layer);
    }
    syncLayerBox();
    return layer;
  }

  function syncLayerBox() {
    const stage = stageEl();
    const layer = layerEl();
    if (!stage || !layer) return;
    const rect = stage.getBoundingClientRect?.();
    const w = Math.max(1, Math.round(stage.clientWidth || rect?.width || 960));
    const h = Math.max(1, Math.round(stage.clientHeight || rect?.height || 540));
    layer.setAttribute("viewBox", `0 0 ${w} ${h}`);
    layer.style.display = state.visible ? "" : "none";
    layer.style.pointerEvents = state.tool ? "auto" : "none";
  }

  function pointOf(ev) {
    const stage = stageEl();
    const rect = stage?.getBoundingClientRect?.() || { left: 0, top: 0 };
    const x = (Number(ev.clientX) || 0) - (Number(rect.left) || 0);
    const y = (Number(ev.clientY) || 0) - (Number(rect.top) || 0);
    return [Math.max(0, Math.round(x * 10) / 10), Math.max(0, Math.round(y * 10) / 10)];
  }

  function makePath(d, stroke, width, tool) {
    const ns = "http://www.w3.org/2000/svg";
    const path = typeof document.createElementNS === "function" ? document.createElementNS(ns, "path") : document.createElement("path");
    path.dataset.eoInkId = String((state.seq += 1));
    path.dataset.eoInkTool = tool;
    path.setAttribute("d", d);
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", stroke);
    path.setAttribute("stroke-width", String(width));
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");
    path.setAttribute("opacity", String(TOOLS[tool]?.opacity ?? 1));
    return path;
  }

  function addStroke(points, tool = state.tool || "felt") {
    const layer = ensureLayer();
    if (!layer || !Array.isArray(points) || points.length === 0) return null;
    const spec = TOOLS[tool] || TOOLS.felt;
    const stroke = tool === "highlighter" ? (state.color === "#111827" ? "#f6e04c" : state.color) : state.color;
    const width = tool === "highlighter" ? Math.max(spec.width, state.width * 3) : state.width;
    const d = points.map((pt, idx) => `${idx === 0 ? "M" : "L"}${pt[0]} ${pt[1]}`).join(" ");
    const path = makePath(d, stroke, width, tool);
    layer.appendChild(path);
    syncEnabled();
    return path;
  }

  function clearAll() {
    const layer = layerEl();
    if (!layer) return false;
    const strokes = [...layer.querySelectorAll("[data-eo-ink-id]")];
    if (strokes.length === 0) return false;
    for (const path of strokes) path.remove();
    feedback("모두 지우기");
    syncEnabled();
    return true;
  }

  function selectedStrokes() {
    return [...(layerEl()?.querySelectorAll('[data-eo-ink-id][data-eo-ink-selected="true"]') || [])];
  }

  function clearLasso() {
    layerEl()?.querySelector("[data-eo-ink-lasso]")?.remove();
    state.lasso = null;
  }

  function onPointerDown(ev) {
    const layer = layerEl();
    if (!layer || layer.style.display === "none" || !state.tool) return;
    if (state.tool === "eraser") {
      const selected = selectedStrokes();
      const targets = selected.length > 0 ? selected : [...(ev.target?.closest?.("[data-eo-ink-id]") ? [ev.target.closest("[data-eo-ink-id]")] : [])];
      for (const path of targets) path.remove();
      if (targets.length > 0) { feedback("지우개"); syncEnabled(); }
      ev.preventDefault?.();
      return;
    }
    const point = pointOf(ev);
    if (state.tool === "lasso") {
      state.lasso = { start: point, rect: makePath(`M${point[0]} ${point[1]}`, state.color, 1, "lasso") };
      const rect = state.lasso.rect;
      rect.dataset.eoInkLasso = "1";
      rect.setAttribute("stroke-dasharray", "4 3");
      rect.removeAttribute("data-eo-ink-id");
      layer.appendChild(rect);
      ev.preventDefault?.();
      return;
    }
    const spec = TOOLS[state.tool] || TOOLS.felt;
    const stroke = state.tool === "highlighter" ? (state.color === "#111827" ? "#f6e04c" : state.color) : state.color;
    const width = state.tool === "highlighter" ? Math.max(spec.width, state.width * 3) : state.width;
    const path = makePath(`M${point[0]} ${point[1]}`, stroke, width, state.tool);
    layer.appendChild(path);
    state.drawing = { path, points: [point], pointerId: ev.pointerId };
    try { layer.setPointerCapture?.(ev.pointerId); } catch { /* synthetic events */ }
    ev.preventDefault?.();
  }

  function onPointerMove(ev) {
    if (!state.drawing && !state.lasso) return;
    const point = pointOf(ev);
    if (state.lasso) {
      const start = state.lasso.start;
      const x = Math.min(start[0], point[0]);
      const y = Math.min(start[1], point[1]);
      const w = Math.abs(point[0] - start[0]);
      const h = Math.abs(point[1] - start[1]);
      state.lasso.rect.setAttribute("d", `M${x} ${y}H${x + w}V${y + h}H${x}Z`);
      state.lasso.end = point;
      ev.preventDefault?.();
      return;
    }
    const drawing = state.drawing;
    if (!drawing) return;
    const last = drawing.points.at(-1);
    if (last && Math.hypot(point[0] - last[0], point[1] - last[1]) < 1) return;
    drawing.points.push(point);
    drawing.path.setAttribute("d", drawing.points.map((pt, idx) => `${idx === 0 ? "M" : "L"}${pt[0]} ${pt[1]}`).join(" "));
    ev.preventDefault?.();
  }

  function pathPoints(path) {
    const d = String(path.getAttribute("d") || "");
    const nums = [];
    for (const m of d.matchAll(/-?\d+(?:\.\d+)?/g)) nums.push(Number(m[0]));
    const pts = [];
    for (let i = 0; i + 1 < nums.length; i += 2) pts.push([nums[i], nums[i + 1]]);
    return pts;
  }

  function onPointerUp(ev) {
    if (state.lasso) {
      const start = state.lasso.start;
      const end = state.lasso.end || pointOf(ev);
      const x1 = Math.min(start[0], end[0]);
      const x2 = Math.max(start[0], end[0]);
      const y1 = Math.min(start[1], end[1]);
      const y2 = Math.max(start[1], end[1]);
      for (const path of layerEl()?.querySelectorAll("[data-eo-ink-id]") || []) {
        const hit = pathPoints(path).some(([x, y]) => x >= x1 && x <= x2 && y >= y1 && y <= y2);
        if (hit) path.dataset.eoInkSelected = "true";
        else delete path.dataset.eoInkSelected;
      }
      clearLasso();
      const count = selectedStrokes().length;
      feedback(count > 0 ? `올가미: ${count}개 선택` : "올가미: 선택한 잉크 없음");
      ev.preventDefault?.();
      return;
    }
    if (state.drawing) {
      state.drawing = null;
      try { if (ev.pointerId !== undefined) layerEl()?.releasePointerCapture?.(ev.pointerId); } catch { /* ignore */ }
      feedback(TOOLS[state.tool]?.label || "펜");
      syncEnabled();
      ev.preventDefault?.();
    }
  }

  function setTool(tool, button) {
    if (!Object.prototype.hasOwnProperty.call(TOOLS, tool) && tool !== "") return false;
    state.tool = tool;
    state.lastTool = tool || state.lastTool;
    if (tool) ensureLayer();
    const app = byId("app");
    if (app) app.dataset.eoPenActive = tool ? "true" : "false";
    const layer = layerEl();
    if (layer) {
      layer.dataset.eoTool = tool;
      layer.style.pointerEvents = tool ? "auto" : "none";
    }
    for (const btn of document.querySelectorAll('#eo-ribbon-tab-body .eo-ribbon-btn[data-eo-command^="slide.pen."]')) {
      const cmd = btn.dataset.eoCommand || "";
      const toolId = cmd.startsWith("slide.pen.tool:") ? cmd.slice(15) : "";
      const active = cmd === "slide.pen.lasso" ? tool === "lasso" : toolId === tool;
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    }
    if (button) button.setAttribute("aria-pressed", "true");
    if (tool) feedback(TOOLS[tool]?.label || tool);
    return true;
  }

  function setColor(color) {
    if (!COLORS.some(([hex]) => hex === color)) return false;
    state.color = color;
    for (const path of selectedStrokes()) path.setAttribute("stroke", color);
    feedback("색: " + (COLORS.find(([hex]) => hex === color)?.[1] || color));
    return true;
  }

  function setWidth(width) {
    const n = Number(width);
    if (!Number.isFinite(n) || n <= 0 || n > 48) return false;
    state.width = n;
    for (const path of selectedStrokes()) path.setAttribute("stroke-width", String(path.dataset.eoInkTool === "highlighter" ? Math.max(14, n * 3) : n));
    feedback("두께: " + n + " pt");
    return true;
  }

  function setVisible(visible) {
    state.visible = Boolean(visible);
    const layer = layerEl();
    if (layer) layer.style.display = state.visible ? "" : "none";
    feedback(state.visible ? "잉크 표시" : "잉크 숨기기");
    return state.visible;
  }

  function syncEnabled() {
    host.__CONSORSOFFICE_RIBBON_TABS__?.scheduleSync?.();
  }

  let menuBound = false;
  function closeMenus() {
    for (const id of ["slide-pen-color-menu", "slide-pen-width-menu"]) {
      const menu = byId(id);
      if (menu) menu.hidden = true;
    }
  }

  function openMenu(kind, button) {
    const id = kind === "color" ? "slide-pen-color-menu" : "slide-pen-width-menu";
    let menu = byId(id);
    if (!menu) {
      menu = document.createElement("div");
      menu.id = id;
      menu.className = "doc-pen-menu";
      menu.hidden = true;
      menu.setAttribute("role", "menu");
      menu.setAttribute("aria-label", kind === "color" ? "색" : "두께");
      const items = kind === "color" ? COLORS : WIDTHS.map(([v, l]) => [String(v), l]);
      for (const [value, label] of items) {
        const item = document.createElement("button");
        item.type = "button";
        item.className = "md-item";
        item.setAttribute("role", "menuitemradio");
        item.setAttribute("aria-checked", "false");
        item.dataset.value = value;
        if (kind === "color") {
          const chip = document.createElement("span");
          chip.style.cssText = "display:inline-block;width:12px;height:12px;border-radius:3px;margin-right:6px;border:1px solid var(--ui-border-subtle)";
          chip.style.background = value;
          item.appendChild(chip);
        }
        const text = document.createElement("span");
        text.className = "md-label";
        text.textContent = label;
        item.appendChild(text);
        item.addEventListener("click", (ev) => {
          ev.stopPropagation?.();
          closeMenus();
          if (kind === "color") setColor(value); else setWidth(value);
          syncEnabled();
        });
        menu.appendChild(item);
      }
      document.body.appendChild(menu);
    }
    for (const menuId of ["slide-pen-color-menu", "slide-pen-width-menu"]) {
      if (menuId !== id && byId(menuId)) byId(menuId).hidden = true;
    }
    if (!menu.hidden) { menu.hidden = true; return; }
    const current = kind === "color" ? state.color : String(state.width);
    for (const item of menu.querySelectorAll(".md-item")) item.setAttribute("aria-checked", String(item.dataset.value === current));
    menu.hidden = false;
    const rect = button?.getBoundingClientRect?.() || { left: 0, bottom: 0 };
    menu.style.position = "fixed";
    menu.style.left = Math.max(0, Math.round(rect.left || 0)) + "px";
    menu.style.top = Math.round((rect.bottom || 0) + 2) + "px";
    (menu.querySelector('.md-item[aria-checked="true"]') || menu.querySelector(".md-item"))?.focus?.();
    if (!menuBound) {
      menuBound = true;
      document.addEventListener("mousedown", (ev) => {
        const open = document.querySelector(".doc-pen-menu:not([hidden])");
        if (!open) return;
        if (open.contains(ev.target) || ev.target?.closest?.('[data-eo-command="slide.pen.color"], [data-eo-command="slide.pen.width"]')) return;
        open.hidden = true;
      });
      document.addEventListener("keydown", (ev) => {
        if (ev.key === "Escape") closeMenus();
        if (ev.key === "Delete" || ev.key === "Backspace") {
          if (byId("app")?.dataset?.eoPenActive !== "true") return;
          const selected = selectedStrokes();
          if (selected.length === 0) return;
          ev.preventDefault?.();
          for (const path of selected) path.remove();
          feedback("선택한 잉크 삭제");
          syncEnabled();
        }
      });
    }
  }

  function onRibbonClick(ev) {
    const tab = ev.target?.closest?.(".eo-ribbon-tab");
    if (tab && tab.dataset.ribbonTab !== "pen") {
      const app = byId("app");
      if (app) app.dataset.eoPenActive = "false";
    }
  }

  function bindGlobal() {
    const reg = host.__CONSORSOFFICE_COMMAND_REGISTRY__;
    const registerTool = (cmd, tool) => reg?.register?.(cmd, (arg) => setTool(tool, arg?.button), { label: TOOLS[tool]?.label || tool });
    registerTool("slide.pen.tool:highlighter", "highlighter");
    registerTool("slide.pen.tool:felt", "felt");
    registerTool("slide.pen.tool:ball", "ball");
    registerTool("slide.pen.tool:eraser", "eraser");
    registerTool("slide.pen.lasso", "lasso");
    reg?.register?.("slide.pen.clear", () => clearAll(), { label: "모두 지우기" });
    reg?.register?.("slide.pen.color", (arg) => openMenu("color", arg?.button), { label: "색" });
    reg?.register?.("slide.pen.width", (arg) => openMenu("width", arg?.button), { label: "두께" });
    reg?.register?.("slide.pen.show", (arg) => {
      const next = setVisible(!state.visible);
      arg?.button?.setAttribute("aria-pressed", String(next));
      if (!arg?.button) {
        const btn = document.querySelector('#eo-ribbon-tab-body .eo-ribbon-btn[data-eo-command="slide.pen.show"]');
        btn?.setAttribute("aria-pressed", String(next));
      }
      syncEnabled();
    }, { label: "잉크 표시" });
    document.addEventListener("click", onRibbonClick);
    host.addEventListener?.("resize", () => { if (layerEl()) syncLayerBox(); });
    host.__CONSORSOFFICE_SLIDE_PEN__ = Object.freeze({
      TOOLS, COLORS, WIDTHS, state, ensureLayer, addStroke, clearAll, selectedStrokes,
      setTool, setColor, setWidth, setVisible,
      hasInk: () => Boolean(layerEl()?.querySelector("[data-eo-ink-id]")),
    });
  }

  bindGlobal();
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
