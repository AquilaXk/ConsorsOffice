(function (host) {
  "use strict";

  // 코파일럿 대용량 AI-Aware 개요 눈금자 (Overview Ruler, PD-1129).
  // 문서(`#pane-doc`)·시트(`#pane-sheet`) 스크롤바 우측에 미검토·수락·숫자 불일치 3개 레인의
  // 클릭/키보드 점프 마커를 경량 DOM으로 렌더링한다.

  const MAX_MARKERS_PER_MODULE = 512;
  const LANES = Object.freeze([
    { id: "unreviewed", label: "미검토" },
    { id: "accepted", label: "수락" },
    { id: "mismatch", label: "숫자 불일치" },
  ]);
  const LANE_MAP = Object.freeze({
    unreviewed: "미검토",
    accepted: "수락",
    mismatch: "숫자 불일치",
  });
  const MODULES = Object.freeze(["DOC", "SHEET"]);
  const RULER_IDS = Object.freeze({
    DOC: "doc-overview-ruler",
    SHEET: "sheet-overview-ruler",
  });

  function clampRatio(raw) {
    const n = Number(raw);
    if (!Number.isFinite(n)) return 0;
    return Math.min(1, Math.max(0, n));
  }

  function sanitizeText(raw, maxLen = 120) {
    return String(raw || "")
      .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, maxLen);
  }

  function normalizeMarker(raw, index) {
    if (!raw || typeof raw !== "object") return null;
    const lane = Object.hasOwn(LANE_MAP, raw.lane) ? raw.lane : null;
    if (!lane) return null;
    const ratio = clampRatio(raw.ratio);
    const id = sanitizeText(raw.id || `${lane}-${index + 1}`, 64) || `${lane}-${index + 1}`;
    const target = sanitizeText(raw.target || "", 64);
    const label = sanitizeText(raw.label || "", 120);
    const paragraphIndex = Number.isInteger(raw.paragraphIndex) && raw.paragraphIndex >= 0
      ? raw.paragraphIndex
      : null;
    const cellRef = /^[A-Za-z]{1,3}[1-9][0-9]{0,6}$/.test(String(raw.cellRef || "").trim())
      ? String(raw.cellRef).trim().toUpperCase()
      : "";
    return {
      id,
      lane,
      ratio,
      target,
      label,
      paragraphIndex,
      cellRef,
    };
  }

  function compareMarkers(a, b) {
    if (a.ratio !== b.ratio) return a.ratio - b.ratio;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  }

  function createOverviewRuler(deps = {}) {
    const document = deps.document || host.document;
    const getSheetController = typeof deps.getSheetController === "function"
      ? deps.getSheetController
      : () => host.__CONSORSOFFICE_SHEET_CONTROLLER__ || null;
    const setStatusFeedback = typeof deps.setStatusFeedback === "function" ? deps.setStatusFeedback : () => {};

    const state = {
      DOC: [],
      SHEET: [],
      sources: {
        DOC: { pending: [], revisions: [], mismatches: [] },
        SHEET: { pending: [], revisions: [], mismatches: [] },
      },
      lastJumped: null,
    };

    const byId = (id) => document?.getElementById?.(id) || null;

    function mountHostFor(mod) {
      if (mod === "DOC") return byId("pane-doc");
      if (mod === "SHEET") return byId("sheet-frame") || byId("pane-sheet");
      return null;
    }

    function ensureRuler(mod) {
      if (!MODULES.includes(mod) || !document) return null;
      const id = RULER_IDS[mod];
      let nav = byId(id);
      if (!nav) {
        const container = mountHostFor(mod);
        if (!container) return null;
        nav = document.createElement("nav");
        nav.id = id;
        nav.className = "eo-copilot-overview-ruler";
        nav.setAttribute("role", "navigation");
        nav.setAttribute("aria-label", "개요 눈금자");
        nav.dataset.rulerModule = mod;
        nav.hidden = true;
        for (const lane of LANES) {
          const laneEl = document.createElement("div");
          laneEl.className = "eo-copilot-ruler-lane";
          laneEl.setAttribute("role", "group");
          laneEl.setAttribute("aria-label", lane.label);
          laneEl.dataset.rulerLane = lane.id;
          nav.appendChild(laneEl);
        }
        nav.addEventListener("keydown", (ev) => onRulerKeydown(nav, ev));
        container.appendChild(nav);
      }
      return nav;
    }

    function onRulerKeydown(nav, ev) {
      const markers = Array.from(nav.querySelectorAll(".eo-copilot-ruler-marker"));
      if (markers.length === 0) return;
      const idx = markers.indexOf(document.activeElement);
      if (ev.key === "ArrowDown" || ev.key === "ArrowRight") {
        ev.preventDefault?.();
        markers[(idx + 1 + markers.length) % markers.length]?.focus?.();
      } else if (ev.key === "ArrowUp" || ev.key === "ArrowLeft") {
        ev.preventDefault?.();
        markers[(idx - 1 + markers.length) % markers.length]?.focus?.();
      } else if (ev.key === "Home") {
        ev.preventDefault?.();
        markers[0]?.focus?.();
      } else if (ev.key === "End") {
        ev.preventDefault?.();
        markers[markers.length - 1]?.focus?.();
      }
    }

    function jumpToMarker(mod, marker) {
      if (!marker) return false;
      state.lastJumped = { module: mod, ...marker };
      if (mod === "DOC") {
        const editor = byId("doc-editor");
        const blocks = editor
          ? Array.from(editor.querySelectorAll("p, h1, h2, h3, h4, ul, ol, blockquote, table"))
          : [];
        const targetIndex = marker.paragraphIndex !== null
          ? marker.paragraphIndex
          : Math.min(blocks.length - 1, Math.max(0, Math.round(marker.ratio * Math.max(0, blocks.length - 1))));
        const targetEl = blocks[targetIndex] || editor;
        if (targetEl) {
          targetEl.scrollIntoView?.({ block: "center" });
          targetEl.focus?.();
        }
        setStatusFeedback(`${LANE_MAP[marker.lane]}${marker.label ? " · " + marker.label : ""}`);
        return true;
      }
      if (mod === "SHEET") {
        const ctrl = getSheetController();
        if (marker.cellRef) {
          if (typeof ctrl?.selectCell === "function") {
            ctrl.selectCell(marker.cellRef);
          } else {
            const td = document.querySelector(`#sheet-grid td[data-cell="${marker.cellRef}"]`);
            td?.scrollIntoView?.({ block: "center" });
            td?.focus?.();
          }
        }
        setStatusFeedback(`${LANE_MAP[marker.lane]}${marker.cellRef ? " · " + marker.cellRef : marker.label ? " · " + marker.label : ""}`);
        return true;
      }
      return false;
    }

    function render(mod) {
      const nav = ensureRuler(mod);
      if (!nav) return;
      const list = state[mod] || [];
      for (const lane of LANES) {
        const laneEl = nav.querySelector(`[data-ruler-lane="${lane.id}"]`);
        if (laneEl) laneEl.replaceChildren();
      }
      for (const marker of list) {
        const laneEl = nav.querySelector(`[data-ruler-lane="${marker.lane}"]`);
        if (!laneEl) continue;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "eo-copilot-ruler-marker";
        btn.dataset.lane = marker.lane;
        btn.dataset.markerId = marker.id;
        btn.dataset.ratio = String(marker.ratio);
        if (marker.target) btn.dataset.target = marker.target;
        if (marker.cellRef) btn.dataset.cellRef = marker.cellRef;
        if (marker.paragraphIndex !== null) btn.dataset.paragraphIndex = String(marker.paragraphIndex);
        const pct = Math.round(marker.ratio * 96 * 10) / 10;
        btn.style.top = `${pct}%`;
        const laneTitle = LANE_MAP[marker.lane];
        const detail = marker.label || marker.cellRef || marker.target || `${Math.round(marker.ratio * 100)}%`;
        const ariaText = `${laneTitle} · ${detail}`;
        btn.setAttribute("aria-label", ariaText);
        btn.title = ariaText;
        btn.addEventListener("click", () => jumpToMarker(mod, marker));
        laneEl.appendChild(btn);
      }
      nav.dataset.markerCount = String(list.length);
      nav.hidden = list.length === 0;
    }

    function applyMarkers(mod, markers) {
      const key = mod === "SHEET" ? "SHEET" : "DOC";
      const list = Array.isArray(markers) ? markers : [];
      const clean = [];
      for (let i = 0; i < list.length && clean.length < MAX_MARKERS_PER_MODULE; i += 1) {
        const item = normalizeMarker(list[i], i);
        if (item) clean.push(item);
      }
      clean.sort(compareMarkers);
      state[key] = clean;
      render(key);
      return clean.length;
    }

    function setMarkers(mod, markers) {
      const key = mod === "SHEET" ? "SHEET" : "DOC";
      state.sources[key] = { pending: [], revisions: [], mismatches: [] };
      return applyMarkers(key, markers);
    }

    function clear(mod) {
      if (mod && MODULES.includes(mod)) {
        state[mod] = [];
        state.sources[mod] = { pending: [], revisions: [], mismatches: [] };
        render(mod);
        return;
      }
      for (const m of MODULES) {
        state[m] = [];
        state.sources[m] = { pending: [], revisions: [], mismatches: [] };
        render(m);
      }
    }

    function extractCellRatio(cellRef) {
      const m = /^[A-Za-z]{1,3}([1-9][0-9]{0,6})$/.exec(String(cellRef || "").trim());
      if (!m) return 0;
      const row = Number(m[1]);
      return clampRatio((row - 1) / Math.max(1, 100));
    }

    function syncFromCopilot(payload = {}) {
      const key = payload?.module === "SHEET" ? "SHEET" : "DOC";
      const editor = byId("doc-editor");
      const totalBlocks = Math.max(
        1,
        editor ? editor.querySelectorAll("p, h1, h2, h3, h4, ul, ol, blockquote, table").length : 1,
      );
      const bucket = state.sources[key];

      if (payload.pending !== undefined) {
        const nextPending = [];
        const list = Array.isArray(payload.pending) ? payload.pending : [];
        for (let i = 0; i < list.length; i += 1) {
          const item = list[i];
          const pIdx = Number.isInteger(item?.paragraphIndex) ? item.paragraphIndex : i;
          const cellRef = String(item?.cellRef || item?.cell || "").trim().toUpperCase();
          nextPending.push({
            id: `unreviewed-${i + 1}`,
            lane: "unreviewed",
            ratio: key === "SHEET" && cellRef ? extractCellRatio(cellRef) : clampRatio(pIdx / totalBlocks),
            paragraphIndex: key === "DOC" ? pIdx : null,
            cellRef: key === "SHEET" ? cellRef : "",
            label: item?.label || item?.summary || (cellRef || `문단 ${pIdx + 1}`),
          });
        }
        bucket.pending = nextPending;
      }

      if (payload.revisions !== undefined) {
        const nextRevisions = [];
        const list = Array.isArray(payload.revisions) ? payload.revisions : [];
        for (let i = 0; i < list.length; i += 1) {
          const rev = list[i];
          if (!rev || rev.actor !== "ai") continue;
          const lane = rev.status === "pending" || rev.unreviewed ? "unreviewed" : "accepted";
          const pIdx = Number.isInteger(rev.paragraphIndex) ? rev.paragraphIndex : i;
          const cellRef = String(rev.cellRef || "").trim().toUpperCase();
          nextRevisions.push({
            id: `${lane}-rev-${i + 1}`,
            lane,
            ratio: key === "SHEET" && cellRef ? extractCellRatio(cellRef) : clampRatio(pIdx / totalBlocks),
            paragraphIndex: key === "DOC" ? pIdx : null,
            cellRef: key === "SHEET" ? cellRef : "",
            label: rev.summary || rev.title || (cellRef || `문단 ${pIdx + 1}`),
          });
        }
        bucket.revisions = nextRevisions;
      }

      if (payload.mismatches !== undefined) {
        const nextMismatches = [];
        const list = Array.isArray(payload.mismatches) ? payload.mismatches : [];
        for (let i = 0; i < list.length; i += 1) {
          const m = list[i];
          const pIdx = Number.isInteger(m?.paragraphIndex) ? m.paragraphIndex : i;
          const cellRef = String(m?.cellRef || m?.cell || "").trim().toUpperCase();
          nextMismatches.push({
            id: `mismatch-${i + 1}`,
            lane: "mismatch",
            ratio: key === "SHEET" && cellRef ? extractCellRatio(cellRef) : clampRatio(pIdx / totalBlocks),
            paragraphIndex: key === "DOC" ? pIdx : null,
            cellRef: key === "SHEET" ? cellRef : "",
            label: m?.label || m?.metric || (cellRef || `문단 ${pIdx + 1}`),
          });
        }
        bucket.mismatches = nextMismatches;
      }

      return applyMarkers(key, [...bucket.pending, ...bucket.revisions, ...bucket.mismatches]);
    }

    function bind() {
      ensureRuler("DOC");
      ensureRuler("SHEET");
    }

    const api = Object.freeze({
      bind,
      setMarkers,
      clear,
      syncFromCopilot,
      getMarkers: (mod) => (state[mod === "SHEET" ? "SHEET" : "DOC"] || []).map((m) => ({ ...m })),
      getLastJumped: () => (state.lastJumped ? { ...state.lastJumped } : null),
      jumpToMarkerById: (mod, id) => {
        const key = mod === "SHEET" ? "SHEET" : "DOC";
        const found = (state[key] || []).find((m) => m.id === id);
        return found ? jumpToMarker(key, found) : false;
      },
      lanes: LANES,
    });
    host.__CONSORSOFFICE_COPILOT_OVERVIEW_RULER__ = api;
    return api;
  }

  host.__CONSORSOFFICE_CREATE_COPILOT_OVERVIEW_RULER__ = createOverviewRuler;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
