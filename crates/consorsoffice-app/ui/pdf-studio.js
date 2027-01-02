(function (host) {
  "use strict";

  // PDF 지우개(화이트아웃)·필기(잉크) UI 도구.
  // 지우개는 화이트아웃 오버레이를 그리고 원본 PDF 세션이 활성일 때 `pdfEdit.addRedactionRegion`에 연결한다.
  // 잉크는 `#pdf-ink-layer` SVG에 자유곡선 `<path>` 주석을 남기며 모든 변경은 작업 공간 실행 취소/다시 실행 스냅숏과 동기화된다.

  const SVG_NS = "http://www.w3.org/2000/svg";
  const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
  const ALLOWED_COLORS = new Set(["#111827", "#2563eb", "#dc2626", "#16a34a", "#d97706"]);
  const ALLOWED_TOOLS = new Set(["", "eraser", "ink"]);
  const DEFAULT_COLOR = "#111827";
  const DEFAULT_WIDTH = 2;
  const MIN_WIDTH = 1;
  const MAX_WIDTH = 24;
  const MAX_STROKES = 512;
  const MAX_POINTS_PER_STROKE = 2048;
  const MAX_WHITEOUTS = 256;
  const MAX_COORD = 100000;
  const DEFAULT_VIEW_W = 595;
  const DEFAULT_VIEW_H = 842;

  function clampNumber(value, min, max) {
    const n = Number(value);
    if (!Number.isFinite(n)) return null;
    return Math.min(max, Math.max(min, n));
  }

  function sanitizeColor(raw) {
    const text = String(raw || "").trim().toLowerCase();
    if (ALLOWED_COLORS.has(text)) return text;
    return HEX_COLOR_RE.test(text) ? text : DEFAULT_COLOR;
  }

  function sanitizeWidth(raw) {
    const n = clampNumber(raw, MIN_WIDTH, MAX_WIDTH);
    return n === null ? DEFAULT_WIDTH : Math.round(n * 10) / 10;
  }

  function sanitizePoint(pt) {
    if (!Array.isArray(pt) || pt.length < 2) return null;
    const x = clampNumber(pt[0], 0, MAX_COORD);
    const y = clampNumber(pt[1], 0, MAX_COORD);
    if (x === null || y === null) return null;
    return [Math.round(x * 10) / 10, Math.round(y * 10) / 10];
  }

  function sanitizePoints(points) {
    if (!Array.isArray(points) || points.length === 0 || points.length > MAX_POINTS_PER_STROKE) return null;
    const out = [];
    for (let i = 0; i < points.length; i += 1) {
      const clean = sanitizePoint(points[i]);
      if (!clean) return null;
      out.push(clean);
    }
    return out;
  }

  function buildPathD(points) {
    return points.map((pt, idx) => `${idx === 0 ? "M" : "L"}${pt[0]} ${pt[1]}`).join(" ");
  }

  function sanitizeRect(raw, fallbackPage) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const pageRaw = raw.page === undefined ? fallbackPage : Number(raw.page);
    if (!Number.isSafeInteger(pageRaw) || pageRaw < 1) return null;
    const x = Number(raw.x);
    const y = Number(raw.y);
    const width = Number(raw.width ?? raw.w);
    const height = Number(raw.height ?? raw.h);
    if (
      !Number.isFinite(x) || !Number.isFinite(y) ||
      !Number.isFinite(width) || !Number.isFinite(height) ||
      x < 0 || y < 0 || width <= 0 || height <= 0 ||
      x > MAX_COORD || y > MAX_COORD || width > MAX_COORD || height > MAX_COORD
    ) return null;
    return {
      page: pageRaw,
      x: Math.round(x * 10) / 10,
      y: Math.round(y * 10) / 10,
      width: Math.round(width * 10) / 10,
      height: Math.round(height * 10) / 10,
    };
  }

  function createPdfStudio(deps = {}) {
    const document = deps.document || host.document;
    const pdfEdit = deps.pdfEdit || null;
    const ribbonHistory = deps.ribbonHistory || null;
    const getCurrentPage = typeof deps.getCurrentPage === "function" ? deps.getCurrentPage : () => 1;
    const setStatusFeedback = typeof deps.setStatusFeedback === "function" ? deps.setStatusFeedback : () => {};

    const state = {
      tool: "",
      color: DEFAULT_COLOR,
      width: DEFAULT_WIDTH,
      seq: 0,
      strokes: [],
      whiteouts: [],
      activeDraw: null,
      activeErase: null,
    };

    const byId = (id) => document?.getElementById?.(id) || null;
    const makeSvgEl = (tag) => (
      typeof document.createElementNS === "function"
        ? document.createElementNS(SVG_NS, tag)
        : document.createElement(tag)
    );

    function currentPageNum() {
      const p = Number(getCurrentPage());
      return Number.isSafeInteger(p) && p >= 1 ? p : 1;
    }

    function cardSize() {
      const card = byId("pdf-page-card");
      const rect = card?.getBoundingClientRect?.();
      const w = rect && rect.width > 0 ? Math.round(rect.width) : DEFAULT_VIEW_W;
      const h = rect && rect.height > 0 ? Math.round(rect.height) : DEFAULT_VIEW_H;
      return { w, h };
    }

    function ensureLayer() {
      const card = byId("pdf-page-card");
      if (!card) return null;
      let layer = byId("pdf-ink-layer");
      if (!layer) {
        layer = makeSvgEl("svg");
        layer.id = "pdf-ink-layer";
        layer.setAttribute("class", "pdf-ink-layer");
        layer.setAttribute("role", "img");
        layer.setAttribute("aria-label", "PDF 잉크 주석");
        card.appendChild(layer);
      }
      const { w, h } = cardSize();
      layer.setAttribute("viewBox", `0 0 ${w} ${h}`);
      return layer;
    }

    function syncLayerVisibility() {
      const layer = byId("pdf-ink-layer");
      if (!layer) return;
      const hasItems = state.strokes.length > 0 || state.whiteouts.length > 0;
      layer.hidden = !hasItems && !state.tool;
    }

    function renderAnnotations() {
      const layer = ensureLayer();
      if (!layer) return;
      layer.replaceChildren();
      const page = currentPageNum();

      const whiteoutGroup = makeSvgEl("g");
      whiteoutGroup.setAttribute("data-pdf-layer", "whiteout");
      for (const rect of state.whiteouts) {
        if (rect.page !== page) continue;
        const el = makeSvgEl("rect");
        el.setAttribute("class", "pdf-whiteout-rect");
        el.setAttribute("data-pdf-whiteout-id", String(rect.id));
        el.setAttribute("x", String(rect.x));
        el.setAttribute("y", String(rect.y));
        el.setAttribute("width", String(rect.width));
        el.setAttribute("height", String(rect.height));
        whiteoutGroup.appendChild(el);
      }
      layer.appendChild(whiteoutGroup);

      const inkGroup = makeSvgEl("g");
      inkGroup.setAttribute("data-pdf-layer", "ink");
      for (const stroke of state.strokes) {
        if (stroke.page !== page) continue;
        const path = makeSvgEl("path");
        path.setAttribute("class", "pdf-ink-path");
        path.setAttribute("data-pdf-ink-id", String(stroke.id));
        path.setAttribute("d", buildPathD(stroke.points));
        path.setAttribute("stroke", stroke.color);
        path.setAttribute("stroke-width", String(stroke.width));
        inkGroup.appendChild(path);
      }
      layer.appendChild(inkGroup);
      syncLayerVisibility();
    }

    function syncInkBridge() {
      if (typeof pdfEdit?.setInkStrokes !== "function") return;
      const { w, h } = cardSize();
      pdfEdit.setInkStrokes(
        state.strokes.map((s) => ({
          page: s.page,
          color: s.color,
          width: s.width,
          points: s.points.map((p) => [p[0], p[1]]),
          viewWidth: s.viewWidth || w,
          viewHeight: s.viewHeight || h,
        })),
      );
    }

    function syncRedactionBridge() {
      if (!pdfEdit?.isActive?.()) return;
      if (typeof pdfEdit.replaceRedactionRegions === "function") {
        pdfEdit.replaceRedactionRegions(
          state.whiteouts.map((r) => ({
            page: r.page,
            x: r.x,
            y: r.y,
            width: r.width,
            height: r.height,
            verifyZeroResidual: true,
          })),
        );
      }
    }

    function syncToolbarButtons() {
      const card = byId("pdf-page-card");
      if (card) {
        if (state.tool) card.dataset.pdfTool = state.tool;
        else delete card.dataset.pdfTool;
      }
      for (const [id, key] of [["btn-pdf-eraser", "eraser"], ["btn-pdf-ink", "ink"]]) {
        const btn = byId(id);
        if (!btn) continue;
        const active = state.tool === key;
        btn.classList.toggle("active", active);
        btn.setAttribute("aria-pressed", active ? "true" : "false");
      }
      syncLayerVisibility();
    }

    function setTool(nextTool) {
      const normalized = ALLOWED_TOOLS.has(nextTool) ? nextTool : "";
      const prevTool = state.tool;
      state.tool = state.tool === normalized && normalized !== "" ? "" : normalized;
      if (!state.tool) {
        state.activeDraw?.preview?.remove?.();
        state.activeDraw = null;
        state.activeErase?.preview?.remove?.();
        state.activeErase = null;
      }
      syncToolbarButtons();
      if (state.tool === "eraser") setStatusFeedback("지우개");
      else if (state.tool === "ink") setStatusFeedback("잉크");
      else if (prevTool) setStatusFeedback("선택 도구");
      return state.tool;
    }

    function setInkColor(raw) {
      state.color = sanitizeColor(raw);
      const sel = byId("pdf-ink-color");
      if (sel && sel.value !== state.color) {
        sel.value = state.color;
        host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(sel);
      }
      return state.color;
    }

    function setInkWidth(raw) {
      state.width = sanitizeWidth(raw);
      const sel = byId("pdf-ink-width");
      if (sel && Number(sel.value) !== state.width) {
        sel.value = String(state.width);
        host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(sel);
      }
      return state.width;
    }

    function pushHistoryBeforeMutation() {
      ribbonHistory?.pushUndoSnapshot?.(false);
    }

    function addInkStroke(points, opts = {}) {
      const cleanPoints = sanitizePoints(points);
      if (!cleanPoints) {
        throw new Error("유효하지 않은 잉크 경로입니다.");
      }
      if (state.strokes.length >= MAX_STROKES) {
        throw new Error(`PDF 잉크 주석 수가 한도(${MAX_STROKES}개)를 초과합니다.`);
      }
      const page = Number.isSafeInteger(Number(opts.page)) && Number(opts.page) >= 1
        ? Number(opts.page)
        : currentPageNum();
      const color = sanitizeColor(opts.color ?? state.color);
      const width = sanitizeWidth(opts.width ?? state.width);
      if (opts.recordUndo !== false) pushHistoryBeforeMutation();
      const { w, h } = cardSize();
      const stroke = {
        id: ++state.seq,
        page,
        color,
        width,
        points: cleanPoints,
        viewWidth: Number.isFinite(Number(opts.viewWidth)) && Number(opts.viewWidth) > 0 ? Number(opts.viewWidth) : w,
        viewHeight: Number.isFinite(Number(opts.viewHeight)) && Number(opts.viewHeight) > 0 ? Number(opts.viewHeight) : h,
      };
      state.strokes.push(stroke);
      syncInkBridge();
      renderAnnotations();
      host.__CONSORSOFFICE_PDF_WINDOW_SPLIT__?.syncMirrors?.();
      return { ...stroke, points: stroke.points.map((p) => [p[0], p[1]]) };
    }

    function eraseInkStrokeById(strokeId, opts = {}) {
      const id = Number(strokeId);
      const idx = state.strokes.findIndex((s) => s.id === id);
      if (idx < 0) return false;
      if (opts.recordUndo !== false) pushHistoryBeforeMutation();
      state.strokes.splice(idx, 1);
      syncInkBridge();
      renderAnnotations();
      host.__CONSORSOFFICE_PDF_WINDOW_SPLIT__?.syncMirrors?.();
      return true;
    }

    function clearPageInk(page, opts = {}) {
      const targetPage = page === undefined || page === null ? currentPageNum() : Number(page);
      if (!Number.isSafeInteger(targetPage) || targetPage < 1) return 0;
      let removed = 0;
      for (const stroke of state.strokes) {
        if (stroke.page === targetPage) removed += 1;
      }
      if (removed === 0) return 0;
      if (opts.recordUndo !== false) pushHistoryBeforeMutation();
      state.strokes = state.strokes.filter((s) => s.page !== targetPage);
      syncInkBridge();
      renderAnnotations();
      host.__CONSORSOFFICE_PDF_WINDOW_SPLIT__?.syncMirrors?.();
      setStatusFeedback(`현재 쪽 잉크 지움 (${removed}건)`);
      return removed;
    }

    function applyWhiteoutRect(rawRect, opts = {}) {
      const rect = sanitizeRect(rawRect, currentPageNum());
      if (!rect) {
        throw new Error("유효하지 않은 지우개 영역입니다.");
      }
      if (state.whiteouts.length >= MAX_WHITEOUTS) {
        throw new Error(`PDF 화이트아웃 영역 수가 한도(${MAX_WHITEOUTS}개)를 초과합니다.`);
      }
      if (opts.recordUndo !== false) pushHistoryBeforeMutation();
      let redactionSynced = false;
      if (pdfEdit?.isActive?.() && typeof pdfEdit.addRedactionRegion === "function") {
        pdfEdit.addRedactionRegion({
          page: rect.page,
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
          verifyZeroResidual: true,
        });
        redactionSynced = true;
      }
      const entry = { id: ++state.seq, ...rect };
      state.whiteouts.push(entry);
      renderAnnotations();
      host.__CONSORSOFFICE_PDF_WINDOW_SPLIT__?.syncMirrors?.();
      setStatusFeedback(redactionSynced ? "지우개 (원본 영구 가리기 등록)" : "지우개 적용");
      return { ...entry, redactionSynced };
    }

    function pointFromEvent(ev) {
      const card = byId("pdf-page-card");
      const rect = card?.getBoundingClientRect?.() || { left: 0, top: 0, width: DEFAULT_VIEW_W, height: DEFAULT_VIEW_H };
      const layoutPx = (px) => host.__CONSORSOFFICE_ZOOM__?.toLayout?.(px) ?? px;
      const x = clampNumber(layoutPx((Number(ev.clientX) || 0) - (Number(rect.left) || 0)), 0, MAX_COORD) ?? 0;
      const y = clampNumber(layoutPx((Number(ev.clientY) || 0) - (Number(rect.top) || 0)), 0, MAX_COORD) ?? 0;
      return [Math.round(x * 10) / 10, Math.round(y * 10) / 10];
    }

    function onPointerDown(ev) {
      if (!state.tool) return;
      const layer = ensureLayer();
      if (!layer) return;
      if (state.tool === "eraser") {
        const hitStrokeId = ev.target?.getAttribute?.("data-pdf-ink-id");
        if (hitStrokeId) {
          ev.preventDefault?.();
          eraseInkStrokeById(hitStrokeId);
          return;
        }
        const [x, y] = pointFromEvent(ev);
        const preview = makeSvgEl("rect");
        preview.setAttribute("class", "pdf-whiteout-rect");
        preview.setAttribute("x", String(x));
        preview.setAttribute("y", String(y));
        preview.setAttribute("width", "1");
        preview.setAttribute("height", "1");
        layer.appendChild(preview);
        state.activeErase = { x0: x, y0: y, x1: x, y1: y, preview };
        ev.preventDefault?.();
        return;
      }
      if (state.tool === "ink") {
        const pt = pointFromEvent(ev);
        const preview = makeSvgEl("path");
        preview.setAttribute("class", "pdf-ink-path");
        preview.setAttribute("stroke", state.color);
        preview.setAttribute("stroke-width", String(state.width));
        preview.setAttribute("d", buildPathD([pt]));
        layer.appendChild(preview);
        state.activeDraw = { points: [pt], preview };
        ev.preventDefault?.();
      }
    }

    function onPointerMove(ev) {
      if (state.activeDraw) {
        if (state.activeDraw.points.length >= MAX_POINTS_PER_STROKE) return;
        const pt = pointFromEvent(ev);
        state.activeDraw.points.push(pt);
        state.activeDraw.preview.setAttribute("d", buildPathD(state.activeDraw.points));
        return;
      }
      if (state.activeErase) {
        const [x, y] = pointFromEvent(ev);
        state.activeErase.x1 = x;
        state.activeErase.y1 = y;
        const rx = Math.min(state.activeErase.x0, x);
        const ry = Math.min(state.activeErase.y0, y);
        const rw = Math.max(1, Math.abs(x - state.activeErase.x0));
        const rh = Math.max(1, Math.abs(y - state.activeErase.y0));
        state.activeErase.preview.setAttribute("x", String(rx));
        state.activeErase.preview.setAttribute("y", String(ry));
        state.activeErase.preview.setAttribute("width", String(rw));
        state.activeErase.preview.setAttribute("height", String(rh));
      }
    }

    function onPointerUp() {
      if (state.activeDraw) {
        const { points, preview } = state.activeDraw;
        state.activeDraw = null;
        preview.remove();
        if (points.length >= 1) {
          try {
            addInkStroke(points.length === 1 ? [points[0], [points[0][0] + 0.5, points[0][1] + 0.5]] : points);
          } catch (err) {
            setStatusFeedback(err?.message || String(err));
          }
        }
        return;
      }
      if (state.activeErase) {
        const { x0, y0, x1, y1, preview } = state.activeErase;
        state.activeErase = null;
        preview.remove();
        const rx = Math.min(x0, x1);
        const ry = Math.min(y0, y1);
        const rw = Math.abs(x1 - x0);
        const rh = Math.abs(y1 - y0);
        if (rw >= 2 && rh >= 2) {
          try {
            applyWhiteoutRect({ page: currentPageNum(), x: rx, y: ry, width: rw, height: rh });
          } catch (err) {
            setStatusFeedback(err?.message || String(err));
          }
        }
      }
    }

    function captureAnnotations() {
      return {
        strokes: state.strokes.map((s) => ({
          id: s.id,
          page: s.page,
          color: s.color,
          width: s.width,
          points: s.points.map((p) => [p[0], p[1]]),
        })),
        whiteouts: state.whiteouts.map((r) => ({
          id: r.id,
          page: r.page,
          x: r.x,
          y: r.y,
          width: r.width,
          height: r.height,
        })),
      };
    }

    function restoreAnnotations(raw) {
      const nextStrokes = [];
      const nextWhiteouts = [];
      let maxId = state.seq;
      if (raw && typeof raw === "object") {
        if (Array.isArray(raw.strokes)) {
          for (const item of raw.strokes.slice(0, MAX_STROKES)) {
            const pts = sanitizePoints(item?.points);
            const page = Number(item?.page);
            if (!pts || !Number.isSafeInteger(page) || page < 1) continue;
            const id = Number.isSafeInteger(Number(item?.id)) && Number(item.id) > 0 ? Number(item.id) : ++maxId;
            maxId = Math.max(maxId, id);
            nextStrokes.push({
              id,
              page,
              color: sanitizeColor(item?.color),
              width: sanitizeWidth(item?.width),
              points: pts,
            });
          }
        }
        if (Array.isArray(raw.whiteouts)) {
          for (const item of raw.whiteouts.slice(0, MAX_WHITEOUTS)) {
            const rect = sanitizeRect(item, 1);
            if (!rect) continue;
            const id = Number.isSafeInteger(Number(item?.id)) && Number(item.id) > 0 ? Number(item.id) : ++maxId;
            maxId = Math.max(maxId, id);
            nextWhiteouts.push({ id, ...rect });
          }
        }
      }
      state.seq = maxId;
      state.strokes = nextStrokes;
      state.whiteouts = nextWhiteouts;
      syncInkBridge();
      syncRedactionBridge();
      renderAnnotations();
    }

    function reset() {
      state.tool = "";
      state.strokes = [];
      state.whiteouts = [];
      state.activeDraw = null;
      state.activeErase = null;
      syncInkBridge();
      syncToolbarButtons();
      renderAnnotations();
    }

    function isTextInputTarget(target) {
      if (!target) return false;
      const tag = String(target.tagName || "").toUpperCase();
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
      if (target.isContentEditable) return true;
      const ce = target.closest?.("[contenteditable]");
      if (ce) {
        const attr = ce.getAttribute?.("contenteditable");
        if (attr === "" || attr === "true" || attr === "plaintext-only") return true;
      }
      return false;
    }

    function hasOpenOverlay() {
      if (document.querySelector?.("dialog[open]")) return true;
      const dialogs = document.querySelectorAll?.("dialog") || [];
      for (const dlg of dialogs) {
        if (dlg?.open) return true;
      }
      if (document.querySelector?.(".menu-item.open, .custom-select.open")) return true;
      const popups = document.querySelectorAll?.(".context-menu, .eo-ribbon-popup-menu, .sb-hl-palette") || [];
      for (const popup of popups) {
        if (popup && !popup.hidden && !popup.closest?.("[hidden]")) return true;
      }
      return false;
    }

    const handledKeyEvents = new WeakSet();
    function onKeydown(ev) {
      if (!ev || ev.defaultPrevented || ev.isComposing) return;
      if (typeof ev === "object" && handledKeyEvents.has(ev)) return;
      if (!state.tool) return;
      const pane = byId("pane-pdf");
      if (pane?.hidden) return;
      if (hasOpenOverlay()) {
        if (typeof ev === "object") handledKeyEvents.add(ev);
        return;
      }

      if (ev.key === "Escape") {
        if (typeof ev === "object") handledKeyEvents.add(ev);
        ev.preventDefault?.();
        setTool("");
        return;
      }

      if (state.tool === "ink" && (ev.key === "Delete" || ev.key === "Backspace") && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
        if (isTextInputTarget(ev.target) || isTextInputTarget(document.activeElement)) return;
        const page = currentPageNum();
        let lastStroke = null;
        for (let i = state.strokes.length - 1; i >= 0; i -= 1) {
          if (state.strokes[i].page === page) {
            lastStroke = state.strokes[i];
            break;
          }
        }
        if (!lastStroke) return;
        if (typeof ev === "object") handledKeyEvents.add(ev);
        ev.preventDefault?.();
        if (eraseInkStrokeById(lastStroke.id)) {
          setStatusFeedback("마지막 잉크 획 제거");
        }
      }
    }

    let bound = false;
    function bind() {
      if (bound || !document) return;
      bound = true;
      byId("btn-pdf-eraser")?.addEventListener("click", () => setTool("eraser"));
      byId("btn-pdf-ink")?.addEventListener("click", () => setTool("ink"));
      const colorEl = byId("pdf-ink-color");
      if (colorEl) {
        state.color = sanitizeColor(colorEl.value);
        colorEl.addEventListener("change", () => setInkColor(colorEl.value));
      }
      const widthEl = byId("pdf-ink-width");
      if (widthEl) {
        state.width = sanitizeWidth(widthEl.value);
        widthEl.addEventListener("change", () => setInkWidth(widthEl.value));
      }
      const layer = ensureLayer();
      if (layer) {
        layer.addEventListener("pointerdown", onPointerDown);
        layer.addEventListener("pointermove", onPointerMove);
        layer.addEventListener("pointerup", onPointerUp);
        layer.addEventListener("pointercancel", onPointerUp);
      }
      document.addEventListener?.("keydown", onKeydown);
      host.addEventListener?.("keydown", onKeydown);
      syncToolbarButtons();
    }

    const api = Object.freeze({
      bind,
      reset,
      setTool,
      getTool: () => state.tool,
      setInkColor,
      getInkColor: () => state.color,
      setInkWidth,
      getInkWidth: () => state.width,
      addInkStroke,
      eraseInkStrokeById,
      clearPageInk,
      applyWhiteoutRect,
      getStrokes: () => state.strokes.map((s) => ({ ...s, points: s.points.map((p) => [p[0], p[1]]) })),
      getWhiteouts: () => state.whiteouts.map((r) => ({ ...r })),
      captureAnnotations,
      restoreAnnotations,
      renderAnnotations,
    });
    host.__CONSORSOFFICE_PDF_STUDIO__ = api;
    return api;
  }

  host.__CONSORSOFFICE_CREATE_PDF_STUDIO__ = createPdfStudio;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
