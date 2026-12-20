(function (host) {
  "use strict";

  // DOC 펜 탭: 형광펜·펜·자펜·지우개·모두 지우기, 색·두께, 잉크 표시, 올가미.
  // 필기는 #doc-editor 위의 투명 SVG 레이어에 path로 남기므로 문서 DOM·저장 스냅숏을 건드리지 않는다.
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
  const WIDTHS = Object.freeze([
    [1, "1 pt"],
    [2, "2 pt"],
    [4, "4 pt"],
    [8, "8 pt"],
    [12, "12 pt"],
  ]);
  const TOOLS = Object.freeze({
    highlighter: { label: "형광펜", width: 14, opacity: 0.45 },
    felt: { label: "펜", width: 3, opacity: 1 },
    ball: { label: "자펜", width: 1.5, opacity: 1 },
    eraser: { label: "지우개" },
    lasso: { label: "올가미" },
  });

  const state = {
    tool: "",
    lastTool: "",
    color: "#111827",
    width: 2,
    visible: true,
    seq: 0,
    drawing: null,
    lasso: null,
  };

  const byId = (id) => document.getElementById(id);
  const editorEl = () => byId("doc-editor");
  const feedback = (text) => {
    const el = byId("status-command-feedback");
    if (el) el.textContent = text;
  };

  function ensureLayer() {
    const editor = editorEl();
    const container = editor?.closest?.(".doc-scroll-container") || editor?.parentElement;
    if (!editor || !container) return null;
    let layer = byId("doc-ink-layer");
    if (!layer) {
      const ns = "http://www.w3.org/2000/svg";
      const make = (tag) => (typeof document.createElementNS === "function" ? document.createElementNS(ns, tag) : document.createElement(tag));
      layer = make("svg");
      layer.id = "doc-ink-layer";
      layer.setAttribute("class", "doc-ink-layer");
      layer.setAttribute("aria-label", "잉크 주석");
      layer.setAttribute("role", "img");
      layer.dataset.eoInkLayer = "1";
      layer.addEventListener("pointerdown", onPointerDown);
      layer.addEventListener("pointermove", onPointerMove);
      layer.addEventListener("pointerup", onPointerUp);
      layer.addEventListener("pointercancel", onPointerUp);
      container.appendChild(layer);
    }
    syncLayerBox();
    return layer;
  }

  function syncLayerBox() {
    const editor = editorEl();
    const layer = byId("doc-ink-layer");
    if (!editor || !layer) return;
    layer.style.left = Math.round(editor.offsetLeft || 0) + "px";
    layer.style.top = Math.round(editor.offsetTop || 0) + "px";
    layer.style.width = Math.round(Math.max(editor.offsetWidth || 0, editor.scrollWidth || 0) || 794) + "px";
    layer.style.height = Math.round(Math.max(editor.offsetHeight || 0, editor.scrollHeight || 0) || 1050) + "px";
    layer.setAttribute("viewBox", `0 0 ${Math.round(Math.max(editor.offsetWidth || 0, editor.scrollWidth || 0) || 794)} ${Math.round(Math.max(editor.offsetHeight || 0, editor.scrollHeight || 0) || 1050)}`);
    layer.style.display = state.visible ? "" : "none";
  }

  function pointOf(ev) {
    const editor = editorEl();
    const rect = editor?.getBoundingClientRect?.() || { left: 0, top: 0 };
    const layoutPx = (px) => host.__CONSORSOFFICE_ZOOM__?.toLayout?.(px) ?? px;
    const x = layoutPx((Number(ev.clientX) || 0) - (Number(rect.left) || 0));
    const y = layoutPx((Number(ev.clientY) || 0) - (Number(rect.top) || 0));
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

  function removePath(path) {
    if (!path || !path.parentNode) return false;
    path.remove();
    syncEnabled();
    return true;
  }

  function clearAll() {
    const layer = byId("doc-ink-layer");
    if (!layer) return false;
    const strokes = [...layer.querySelectorAll("[data-eo-ink-id]")];
    if (strokes.length === 0) return false;
    for (const path of strokes) path.remove();
    feedback("모두 지우기");
    syncEnabled();
    return true;
  }

  function selectedStrokes() {
    return [...(byId("doc-ink-layer")?.querySelectorAll('[data-eo-ink-id][data-eo-ink-selected="true"]') || [])];
  }

  function clearLasso() {
    byId("doc-ink-layer")?.querySelector("[data-eo-ink-lasso]")?.remove();
    state.lasso = null;
  }

  function onPointerDown(ev) {
    const layer = byId("doc-ink-layer");
    if (!layer || layer.style.display === "none") return;
    if (!state.tool) return;
    if (state.tool === "eraser") {
      const selected = selectedStrokes();
      if (selected.length > 0) {
        for (const path of selected) path.remove();
        feedback("지우개");
        syncEnabled();
        ev.preventDefault?.();
        return;
      }
      const hit = ev.target?.closest?.("[data-eo-ink-id]");
      if (hit) {
        removePath(hit);
        feedback("지우개");
      }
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
      rect.setAttribute("d", `M${point[0]} ${point[1]}`);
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
    try {
      layer.setPointerCapture?.(ev.pointerId);
    } catch {
      // synthetic events in tests have no pointer capture
    }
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
    const out = [];
    for (const m of d.matchAll(/-?\d+(?:\.\d+)?/g)) out.push(Number(m[0]));
    const pts = [];
    for (let i = 0; i + 1 < out.length; i += 2) pts.push([out[i], out[i + 1]]);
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
      const paths = [...(byId("doc-ink-layer")?.querySelectorAll("[data-eo-ink-id]") || [])];
      for (const path of paths) {
        const pts = pathPoints(path);
        const hit = pts.some(([x, y]) => x >= x1 && x <= x2 && y >= y1 && y <= y2);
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
      try {
        if (ev.pointerId !== undefined) byId("doc-ink-layer")?.releasePointerCapture?.(ev.pointerId);
      } catch {
        // ignore synthetic events
      }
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
    if (app) app.dataset.eoPenActive = tool && tool !== "eraser" && tool !== "lasso" ? "true" : tool ? "true" : "false";
    const layer = byId("doc-ink-layer");
    if (layer) layer.dataset.eoTool = tool;
    for (const btn of document.querySelectorAll('#eo-ribbon-tab-body .eo-ribbon-btn[data-eo-command^="doc.pen."]')) {
      const cmd = btn.dataset.eoCommand || "";
      const toolId = cmd.startsWith("doc.pen.tool:") ? cmd.slice(13) : "";
      const active = cmd === "doc.pen.lasso" ? tool === "lasso" : toolId === tool;
      if (btn.disabled && active) continue;
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    }
    if (button) button.setAttribute("aria-pressed", "true");
    if (tool) feedback(TOOLS[tool]?.label || tool);
    return true;
  }

  function setColor(color) {
    if (!COLORS.some(([hex]) => hex === color)) return false;
    state.color = color;
    const selected = selectedStrokes();
    for (const path of selected) path.setAttribute("stroke", color);
    feedback("색: " + (COLORS.find(([hex]) => hex === color)?.[1] || color));
    return true;
  }

  function setWidth(width) {
    const n = Number(width);
    if (!Number.isFinite(n) || n <= 0 || n > 48) return false;
    state.width = n;
    const selected = selectedStrokes();
    for (const path of selected) path.setAttribute("stroke-width", String(path.dataset.eoInkTool === "highlighter" ? Math.max(14, n * 3) : n));
    feedback("두께: " + n + " pt");
    return true;
  }

  function setVisible(visible) {
    state.visible = Boolean(visible);
    const layer = byId("doc-ink-layer");
    if (layer) layer.style.display = state.visible ? "" : "none";
    feedback(state.visible ? "잉크 표시" : "잉크 숨기기");
    return state.visible;
  }

  function syncEnabled() {
    host.__CONSORSOFFICE_RIBBON_TABS__?.scheduleSync?.();
  }

  let menuBound = false;
  function closeMenus() {
    for (const id of ["doc-pen-color-menu", "doc-pen-width-menu"]) {
      const menu = byId(id);
      if (menu) menu.hidden = true;
    }
    closePositionIfOpen();
  }

  function closePositionIfOpen() {
    // position menu belongs to doc-ribbon-identical; closing it is left to its own outside handler.
  }

  function openMenu(kind, button) {
    const id = kind === "color" ? "doc-pen-color-menu" : "doc-pen-width-menu";
    let menu = byId(id);
    if (!menu) {
      menu = document.createElement("div");
      menu.id = id;
      menu.className = "menu-dropdown doc-pen-menu";
      menu.hidden = true;
      menu.setAttribute("role", "menu");
      menu.setAttribute("aria-label", kind === "color" ? "색" : "두께");
      const items = kind === "color" ? COLORS.map(([hex, label]) => [hex, label]) : WIDTHS.map(([value, label]) => [String(value), label]);
      for (const [value, label] of items) {
        const item = document.createElement("button");
        item.type = "button";
        item.className = "md-item";
        item.setAttribute("role", "menuitemradio");
        item.setAttribute("aria-checked", "false");
        item.dataset.value = value;
        const text = document.createElement("span");
        text.className = "md-label";
        text.textContent = label;
        item.appendChild(text);
        item.addEventListener("click", (ev) => {
          ev.stopPropagation?.();
          closeMenus();
          if (kind === "color") setColor(value);
          else setWidth(value);
          syncEnabled();
        });
        menu.appendChild(item);
      }
      document.body.appendChild(menu);
    }
    for (const menuId of ["doc-pen-color-menu", "doc-pen-width-menu"]) {
      if (menuId !== id) byId(menuId) && (byId(menuId).hidden = true);
    }
    if (!menu.hidden) {
      menu.hidden = true;
      return;
    }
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
        if (open.contains(ev.target) || ev.target?.closest?.('[data-eo-command="doc.pen.color"], [data-eo-command="doc.pen.width"]')) return;
        open.hidden = true;
      });
      document.addEventListener("keydown", (ev) => {
        if (ev.key === "Escape") closeMenus();
        if (ev.key === "Delete" || ev.key === "Backspace") {
          if (!byId("app")?.dataset?.eoPenActive) return;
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
    const registry = host.__CONSORSOFFICE_COMMAND_REGISTRY__;
    const registerTool = (cmd, tool) => registry?.register?.(cmd, (arg) => setTool(tool, arg?.button), { label: TOOLS[tool]?.label || tool });
    registerTool("doc.pen.tool:highlighter", "highlighter");
    registerTool("doc.pen.tool:felt", "felt");
    registerTool("doc.pen.tool:ball", "ball");
    registerTool("doc.pen.tool:eraser", "eraser");
    registerTool("doc.pen.lasso", "lasso");
    registry?.register?.("doc.pen.clear", () => clearAll(), { label: "모두 지우기" });
    registry?.register?.("doc.pen.color", (arg) => openMenu("color", arg?.button), { label: "색" });
    registry?.register?.("doc.pen.width", (arg) => openMenu("width", arg?.button), { label: "두께" });
    registry?.register?.("doc.pen.show", (arg) => {
      const next = setVisible(!state.visible);
      arg?.button?.setAttribute("aria-pressed", String(next));
      if (!arg?.button) {
        const btn = document.querySelector('#eo-ribbon-tab-body .eo-ribbon-btn[data-eo-command="doc.pen.show"]');
        btn?.setAttribute("aria-pressed", String(next));
      }
      syncEnabled();
    }, { label: "잉크 표시" });
    document.addEventListener("click", onRibbonClick);
    host.addEventListener?.("resize", () => {
      if (byId("doc-ink-layer")) syncLayerBox();
    });
    host.__CONSORSOFFICE_DOC_PEN__ = Object.freeze({
      TOOLS, COLORS, WIDTHS, state, ensureLayer, addStroke, clearAll, selectedStrokes,
      setTool, setColor, setWidth, setVisible,
    });
  }

  bindGlobal();
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
