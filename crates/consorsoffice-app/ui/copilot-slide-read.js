// SLIDE 문맥과 읽기 도구 `read_slides`(PD-390). 직접 썼다: 문서의 `read_doc_blocks`, 시트 범위 읽기, 베이스 레코드 읽기와 같은 구조(번호 범위 + 상한 + 줄 목록)다.
// 요청에는 슬라이드가 `MAX_CONTEXT_SLIDES`장까지 실리고 활성 슬라이드만 자세하다. 나머지를 읽고 싶을 때 모델이 `read_slides(start, count)`를 부른다.
// 한 슬라이드를 문맥에 싣는 모양(`slideItem`)과 도구가 돌려주는 줄(`slideLine`)은 엔진의 문맥 줄(`copilot/compact.rs` `slide_line`)과 같은 항목을 쓴다.

(function (host) {
  "use strict";

  // 엔진이 프롬프트에 싣는 슬라이드 수(`MAX_PROMPT_SLIDES`)와 덱 상한(`MAX_SLIDES`), `read_slides` 한 번의 상한(`MAX_READ_SLIDES`, `DEFAULT_READ_SLIDES`).
  const MAX_CONTEXT_SLIDES = 64;
  const MAX_DECK_SLIDES = 256;
  const MAX_READ_SLIDES = 20;
  const DEFAULT_READ_SLIDES = 5;
  const MAX_ELEMENTS = 32;
  const MAX_ELEMENT_TEXT = 160;
  const STAGE_REF_W = 960;
  const STAGE_REF_H = 540;
  const CHART_RIGHT_REF_X = 500;
  const CHART_RIGHT_REF_Y = 180;
  const CHART_RIGHT_REF_W = 410;
  const CHART_RIGHT_REF_H = 270;
  const STAGE_EDGE_MARGIN = 24;
  const BODY_OVERLAP_X_RATIO = 0.48;
  const BODY_OVERLAP_Y_RATIO = 0.65;

  function numOrNull(value) {
    return value !== undefined && value !== null && value !== "" && Number.isFinite(Number(value)) ? Number(value) : null;
  }

  /**
   * 본문(`lower`)이 있는 슬라이드에 코파일럿이 `chart` 개체를 추가할 때 명시 좌표가 없거나 좌측 본문과 겹치는 위치면
   * 슬라이드 우측 영역(`16:9` 기준 `x: 500, y: 180, w: 410, h: 270`, 비율 비례)으로 배치한다 (PD-491).
   */
  function placeSlideChartBesideBody(raw, aspect = "16:9", hasBody = false, stageSizeOf = null) {
    if (!hasBody || !raw || typeof raw !== "object" || String(raw.kind || "").trim() !== "chart") return raw;
    const stage = (typeof stageSizeOf === "function" ? stageSizeOf(aspect) : null) || { w: STAGE_REF_W, h: STAGE_REF_H };
    const slotX = Math.round((stage.w * CHART_RIGHT_REF_X) / STAGE_REF_W);
    const slotY = Math.round((stage.h * CHART_RIGHT_REF_Y) / STAGE_REF_H);
    const maxRightW = Math.max(120, Math.floor(stage.w - slotX - STAGE_EDGE_MARGIN));
    const maxRightH = Math.max(120, Math.floor(stage.h - slotY - STAGE_EDGE_MARGIN));
    const slotW = Math.max(120, Math.min(Math.round((stage.w * CHART_RIGHT_REF_W) / STAGE_REF_W), maxRightW));
    const slotH = Math.max(120, Math.min(Math.round((stage.h * CHART_RIGHT_REF_H) / STAGE_REF_H), maxRightH));
    const rx = numOrNull(raw.x);
    const ry = numOrNull(raw.y);
    const rw = numOrNull(raw.w);
    const rh = numOrNull(raw.h);
    const missingPos = rx === null || ry === null;
    const overlapsBody = !missingPos && rx < stage.w * BODY_OVERLAP_X_RATIO && ry < stage.h * BODY_OVERLAP_Y_RATIO;
    if (!missingPos && !overlapsBody) {
      const clampedW = rw !== null && rx + rw > stage.w ? Math.max(120, Math.floor(stage.w - rx - STAGE_EDGE_MARGIN)) : rw;
      const clampedH = rh !== null && ry + rh > stage.h ? Math.max(120, Math.floor(stage.h - ry - STAGE_EDGE_MARGIN)) : rh;
      return clampedW === rw && clampedH === rh ? raw : { ...raw, ...(clampedW !== null ? { w: clampedW } : {}), ...(clampedH !== null ? { h: clampedH } : {}) };
    }
    const nextW = rw !== null && rw >= 120 && rw <= maxRightW ? Math.round(rw) : slotW;
    const nextH = rh !== null && rh >= 120 && rh <= maxRightH ? Math.round(rh) : slotH;
    return { ...raw, x: slotX, y: slotY, w: nextW, h: nextH };
  }

  function slideOpHasBody(op) {
    if (!op || typeof op !== "object") return false;
    if (Array.isArray(op.bullets)) return op.bullets.some((b) => String(b ?? "").trim() !== "");
    return String(op.body ?? op.lower ?? "").trim() !== "";
  }

  /** 슬라이드 연산 배열의 대상 슬라이드 번호를 고정하고, 본문이 있는 슬라이드의 차트를 우측 기본 영역으로 정규화한다 (PD-491). */
  function normalizeSlideOperations(operations, slideDeckState, activeIndex, stageSizeOf = null) {
    if (!Array.isArray(operations)) return operations;
    const aspect = String(slideDeckState?.[0]?.aspect || "16:9");
    const bodyBySlide = new Map();
    if (Array.isArray(slideDeckState)) {
      slideDeckState.forEach((s, idx) => bodyBySlide.set(idx, String(s?.lower || "").trim() !== ""));
    }
    let targetIdx = Number.isInteger(activeIndex) ? activeIndex : 0;
    let nextNewIdx = Array.isArray(slideDeckState) ? slideDeckState.length : 0;
    return operations.map((op) => {
      if (!op || typeof op !== "object") return op;
      const kind = String(op.op || op.type || op.kind || "").trim();
      if (kind === "slide.add") {
        const hasBody = slideOpHasBody(op);
        bodyBySlide.set(nextNewIdx, hasBody);
        targetIdx = nextNewIdx;
        nextNewIdx += 1;
        return Array.isArray(op.elements)
          ? { ...op, elements: op.elements.map((el) => placeSlideChartBesideBody(el, aspect, hasBody, stageSizeOf)) }
          : op;
      }
      if (kind === "slide.update") {
        const named = Number.isInteger(op.index) || Number.isInteger(op.slideIndex);
        const idx = named ? (Number.isInteger(op.index) ? op.index : op.slideIndex) : targetIdx;
        const updatesBody = Array.isArray(op.bullets) || op.body !== undefined || op.lower !== undefined;
        const hasBody = updatesBody ? slideOpHasBody(op) : Boolean(bodyBySlide.get(idx));
        bodyBySlide.set(idx, hasBody);
        const next = named ? op : { ...op, index: idx };
        return Array.isArray(next.elements)
          ? { ...next, elements: next.elements.map((el) => placeSlideChartBesideBody(el, aspect, hasBody, stageSizeOf)) }
          : next;
      }
      if (kind === "slide.add_element") {
        const named = Number.isInteger(op.index) || Number.isInteger(op.slideIndex);
        const idx = named ? (Number.isInteger(op.index) ? op.index : op.slideIndex) : targetIdx;
        const hasBody = Boolean(bodyBySlide.get(idx));
        const next = named ? { ...op } : { ...op, index: idx };
        if (next.element && typeof next.element === "object") {
          next.element = placeSlideChartBesideBody(next.element, aspect, hasBody, stageSizeOf);
        } else {
          Object.assign(next, placeSlideChartBesideBody(next, aspect, hasBody, stageSizeOf));
        }
        return next;
      }
      if (
        kind === "slide.update_element"
        || kind === "slide.delete_element"
        || kind === "slide.update_table_cell"
        || kind === "slide.set_theme_background"
      ) {
        const named = Number.isInteger(op.index) || Number.isInteger(op.slideIndex);
        const idx = named ? (Number.isInteger(op.index) ? op.index : op.slideIndex) : targetIdx;
        return named ? op : { ...op, index: idx };
      }
      if (kind === "slide.delete") {
        const named = Number.isInteger(op.index) || Number.isInteger(op.slideIndex);
        const idx = named ? (Number.isInteger(op.index) ? op.index : op.slideIndex) : targetIdx;
        return named ? op : { ...op, index: idx };
      }
      return op;
    });
  }

  // 인수가 없으면 기본값이고, 있는데 음수·소수·문자열이면 거부한다(엔진 `read_slides_call`과 같은 기준).
  function boundedArg(args, key, fallback) {
    const raw = args?.[key];
    if (raw === undefined || raw === null) return fallback;
    if (!Number.isSafeInteger(raw) || raw < 0) throw new Error(`read_slides: ${key}는 0 이상의 정수여야 합니다.`);
    return raw;
  }

  function createSlideReader({ slideDeckState, getWorkspacePanels, getActiveSlideIndex }) {
    const { clipCodePoints } = host.__CONSORSOFFICE_COPILOT_TEXT__;

    function slideItem(slide, index) {
      const bullets = String(slide?.lower || "").split(/\n+/).map((t) => t.trim()).filter(Boolean);
      const elements = (Array.isArray(slide?.elements) ? slide.elements : []).slice(0, MAX_ELEMENTS).map((el) => ({
        id: String(el.id || ""),
        kind: String(el.kind || ""),
        x: Number(el.x || 0),
        y: Number(el.y || 0),
        w: Number(el.w || 0),
        h: Number(el.h || 0),
        text: clipCodePoints(el.text || el.title || el.alt || "", MAX_ELEMENT_TEXT),
      }));
      const item = { index, title: String(slide?.title || ""), bullets };
      const notes = String(slide?.notes || "");
      if (notes.trim()) item.notes = notes;
      const layout = String(slide?.layout || "titleAndContent");
      if (layout && layout !== "titleAndContent") item.layout = layout;
      if (elements.length > 0) item.elements = elements;
      return item;
    }

    function slideLine(item) {
      const parts = [`  [${item.index}] 제목=${item.title}`];
      if (item.bullets.length > 0) parts.push(`항목=[${item.bullets.map((b) => JSON.stringify(b)).join(", ")}]`);
      if (item.notes) parts.push(`노트=${item.notes}`);
      if (item.layout) parts.push(`레이아웃=${item.layout}`);
      if (item.elements) parts.push(`개체=[${item.elements.map((el) => `${el.id}:${el.kind}(${el.x},${el.y},${el.w}x${el.h}):${el.text}`).join(", ")}]`);
      return parts.join(" | ");
    }

    // 화면에서 방금 바뀐 스타일이 덱에 반영된 뒤의 슬라이드를 읽는다.
    const syncedDeck = () => {
      getWorkspacePanels()?.syncActiveSlideDomStylesToDeck?.();
      return slideDeckState;
    };

    function extractSlideContext() {
      const slides = syncedDeck().slice(0, MAX_CONTEXT_SLIDES).map(slideItem);
      return { activeIndex: getActiveSlideIndex(), aspect: String(slideDeckState[0]?.aspect || "16:9"), slides };
    }

    // `start`번(0부터)부터 `count`장. 덱 끝을 넘으면 있는 데까지만 돌려주고, 상한(`MAX_READ_SLIDES`)을 넘는 `count`는 줄인다.
    function readSlidesTool(args) {
      const start = boundedArg(args, "start", 0);
      const count = boundedArg(args, "count", DEFAULT_READ_SLIDES);
      if (start >= MAX_DECK_SLIDES) throw new Error(`read_slides: start는 ${MAX_DECK_SLIDES}보다 작아야 합니다.`);
      if (count < 1) throw new Error("read_slides: count는 1 이상이어야 합니다.");
      const deck = syncedDeck();
      const end = Math.min(deck.length, start + Math.min(count, MAX_READ_SLIDES));
      const lines = [];
      for (let index = start; index < end; index += 1) lines.push(slideLine(slideItem(deck[index], index)));
      return { totalSlides: deck.length, lines };
    }

    return { extractSlideContext, readSlidesTool };
  }

  host.__CONSORSOFFICE_COPILOT_SLIDE_READ__ = Object.freeze({
    createSlideReader,
    placeSlideChartBesideBody,
    normalizeSlideOperations,
    MAX_READ_SLIDES,
    DEFAULT_READ_SLIDES,
  });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
