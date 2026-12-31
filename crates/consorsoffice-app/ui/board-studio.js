// ConsorsOffice 캔버스 보드 편집기 (도형·텍스트·그림·차트 노드, 8방향 크기 조절 핸들, 4방향 연결 포트).

(function (host) {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";
  const MAX_NODES = 512, MAX_CONNECTORS = 1024, MIN_COORD = -100000, MAX_COORD = 100000;
  const MIN_NODE_W = 36, MIN_NODE_H = 28, MAX_NODE_SIZE = 10000, MAX_TEXT_CHARS = 16384;
  const MAX_SINGLE_IMAGE_BYTES = 32 * 1024 * 1024, MAX_TOTAL_IMAGE_BYTES = 128 * 1024 * 1024;
  const MAX_DIMENSION_PX = 65535, MAX_SLIDE_ELEMENTS = 256, MIN_ZOOM = 25, MAX_ZOOM = 400;
  const ZOOM_STEPS = [25, 33, 50, 67, 75, 90, 100, 125, 150, 200, 300, 400];
  const RESIZE_DIRS = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
  const PORT_DIRS = [["top", "위쪽 연결점"], ["right", "오른쪽 연결점"], ["bottom", "아래쪽 연결점"], ["left", "왼쪽 연결점"]];
  const VALID_PORTS = new Set(["auto", "top", "right", "bottom", "left"]);
  const CTRL_CHAR_RE = /[\u0000-\u001f\u007f-\u009f]/, TEXT_CTRL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;
  const isPlainObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
  const SHAPE_LABELS = Object.freeze({
    rect: "직사각형", roundRect: "모서리가 둥근 직사각형", ellipse: "타원",
    diamond: "마름모", rightArrow: "오른쪽 화살표", callout: "설명선",
  });
  const CHART_LABELS = Object.freeze({
    column: "묶은 세로 막대형", bar: "묶은 가로 막대형", line: "꺾은선형", pie: "원형", scatter: "분산형",
  });
  const NODE_KINDS = new Set(["shape", "text", "image", "chart"]);
  const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const IHDR_SIG = [0x49, 0x48, 0x44, 0x52];
  const CHART_PALETTE = ["#4472c4", "#ed7d31", "#a5a5a5", "#ffc000", "#5b9bd5", "#70ad47"];

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const round2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
  const u32be = (u8, at) => (((u8[at] << 24) >>> 0) + (u8[at + 1] << 16) + (u8[at + 2] << 8) + u8[at + 3]) >>> 0;

  function domEl(doc, tag, attrs, children) {
    const node = doc.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined || v === null) continue;
        if (k === "text") node.textContent = String(v);
        else if (k === "className") node.className = String(v);
        else if (k === "hidden") node.hidden = Boolean(v);
        else node.setAttribute(k, String(v));
      }
    }
    if (children) for (const c of children) if (c) node.appendChild(c);
    return node;
  }

  function svgEl(doc, tag, attrs, text) {
    const el = doc.createElementNS(SVG_NS, tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) el.setAttribute(k, String(v));
    if (text !== undefined) el.textContent = String(text);
    return el;
  }

  function normalizeHex6(raw, fallback) {
    if (raw === null || raw === undefined || raw === "") return fallback;
    const c = String(raw).trim().replace(/^#/, "");
    if (/^[0-9A-Fa-f]{6}$/.test(c)) return c.toUpperCase();
    if (/^[0-9A-Fa-f]{3}$/.test(c)) return (c[0] + c[0] + c[1] + c[1] + c[2] + c[2]).toUpperCase();
    return fallback;
  }

  function parseImageHeader(u8) {
    if (!(u8 instanceof Uint8Array) || u8.length < 4) return null;
    const ext = host.__CONSORSOFFICE_SHEET_LAYOUT__?.parseImageHeader || host.__CONSORSOFFICE_DOC_IMAGE_API__?.parseImageHeader;
    if (typeof ext === "function") return ext(u8);
    if (u8.length >= 24 && u32be(u8, 8) === 13 && PNG_SIG.every((b, i) => u8[i] === b) && IHDR_SIG.every((b, i) => u8[12 + i] === b)) {
      const widthPx = u32be(u8, 16), heightPx = u32be(u8, 20);
      if (widthPx >= 1 && heightPx >= 1 && widthPx <= MAX_DIMENSION_PX && heightPx <= MAX_DIMENSION_PX) return { format: "png", widthPx, heightPx };
    }
    if (u8[0] === 0xff && u8[1] === 0xd8 && u8[2] === 0xff) {
      let pos = 2;
      while (pos < u8.length) {
        while (pos < u8.length && u8[pos] === 0xff) pos += 1;
        if (pos >= u8.length) return null;
        const marker = u8[pos++];
        if (marker === 0xd9 || marker === 0xda) return null;
        if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
        if (pos + 2 > u8.length) return null;
        const segLen = (u8[pos] << 8) | u8[pos + 1];
        if (segLen < 2 || pos + segLen > u8.length) return null;
        if (marker >= 0xc0 && marker <= 0xc2) {
          if (segLen < 7) return null;
          const heightPx = (u8[pos + 3] << 8) | u8[pos + 4], widthPx = (u8[pos + 5] << 8) | u8[pos + 6];
          return widthPx >= 1 && heightPx >= 1 ? { format: "jpg", widthPx, heightPx } : null;
        }
        pos += segLen;
      }
    }
    return null;
  }

  function chartText(raw, label, max) {
    if (raw === undefined || raw === null) return "";
    if (typeof raw !== "string" || raw.length > max || TEXT_CTRL_RE.test(raw)) throw new Error(label + " 값이 올바르지 않습니다.");
    return raw;
  }

  function sanitizeChart(rawCategories, rawSeries) {
    let categories = ["1분기", "2분기", "3분기"];
    if (rawCategories !== undefined && rawCategories !== null) {
      if (!Array.isArray(rawCategories) || rawCategories.length === 0 || rawCategories.length > 128) throw new Error("차트 항목이 올바르지 않습니다.");
      categories = rawCategories.map((c) => chartText(c, "차트 항목", 128));
    }
    let series = [{ name: "실적", values: [120, 165, 210] }];
    if (rawSeries !== undefined && rawSeries !== null) {
      if (!Array.isArray(rawSeries) || rawSeries.length === 0 || rawSeries.length > 16) throw new Error("차트 계열이 올바르지 않습니다.");
      series = rawSeries.map((s, idx) => {
        if (!isPlainObj(s) || (s.values !== undefined && (!Array.isArray(s.values) || s.values.length > 128))) throw new Error("차트 계열이 올바르지 않습니다.");
        const vals = s.values || [];
        if (vals.some((v) => typeof v !== "number" || !Number.isFinite(v))) throw new Error("차트 값이 올바르지 않습니다.");
        const name = s.name === undefined || s.name === null || s.name === "" ? "계열 " + (idx + 1) : chartText(s.name, "차트 계열 이름", 128);
        return { name, values: categories.map((_, i) => (i < vals.length ? vals[i] : 0)) };
      });
    }
    return { categories, series };
  }

  const createInitialBoardState = () => ({ nodes: [], connectors: [], viewport: { panX: 0, panY: 0, zoom: 100 } });

  function validateCoord(val, label) {
    if (typeof val !== "number" || !Number.isFinite(val) || val < MIN_COORD || val > MAX_COORD) throw new Error(label + " 좌표가 허용 범위(-100,000..100,000)를 벗어났습니다.");
    return round2(val);
  }

  function validateSize(val, def, min, max, label) {
    if (val === undefined) return def;
    if (typeof val !== "number" || !Number.isFinite(val) || val < min || val > max) throw new Error(label + " 크기가 허용 범위(" + min + ".." + max + ")를 벗어났습니다.");
    return round2(val);
  }

  function validateNum(val, def, min, max, label) {
    if (val === undefined) return def;
    if (typeof val !== "number" || !Number.isFinite(val) || val < min || val > max) throw new Error(label + " 값이 허용 범위(" + min + ".." + max + ")를 벗어났습니다.");
    return val;
  }

  function validateHex(val, fallback, label) {
    if (val === undefined || val === null || val === "") return fallback;
    if (typeof val !== "string" || !/^#?(?:[0-9A-Fa-f]{3}|[0-9A-Fa-f]{6})$/.test(val.trim())) throw new Error(label + " 색상 값이 올바르지 않습니다.");
    return normalizeHex6(val, fallback);
  }

  function validateText(val, def, max, label) {
    if (val === undefined || val === null) return def;
    if (typeof val !== "string" || val.length > max || TEXT_CTRL_RE.test(val)) throw new Error(label + " 값이 올바르지 않습니다.");
    return val;
  }

  function normalizeBoardNode(raw, fallbackId) {
    if (!isPlainObj(raw)) throw new Error("잘못된 보드 요소 입력입니다.");
    if (raw.kind !== undefined && typeof raw.kind !== "string") throw new Error("지원하지 않는 보드 요소 종류입니다: " + String(raw.kind));
    const rawKind = String(raw.kind || "").trim(), kind = rawKind === "textbox" ? "text" : rawKind;
    if (!NODE_KINDS.has(kind)) throw new Error("지원하지 않는 보드 요소 종류입니다: " + rawKind);
    const defW = kind === "chart" ? 340 : kind === "image" ? 220 : kind === "text" ? 200 : 150;
    const defH = kind === "chart" ? 210 : kind === "image" ? 160 : kind === "text" ? 72 : 84;
    const x = raw.x === undefined ? 120 : validateCoord(raw.x, "X"), y = raw.y === undefined ? 120 : validateCoord(raw.y, "Y");
    const w = validateSize(raw.w, defW, MIN_NODE_W, MAX_NODE_SIZE, "요소 너비"), h = validateSize(raw.h, defH, MIN_NODE_H, MAX_NODE_SIZE, "요소 높이");
    if (raw.id !== undefined && (typeof raw.id !== "string" || !raw.id.trim() || raw.id.length > 64 || CTRL_CHAR_RE.test(raw.id))) throw new Error("요소 ID가 올바르지 않습니다.");
    const id = String(raw.id || fallbackId).trim() || fallbackId;
    if (kind === "shape") {
      if (raw.shapeType !== undefined && (typeof raw.shapeType !== "string" || !Object.hasOwn(SHAPE_LABELS, raw.shapeType))) throw new Error("지원하지 않는 도형 종류입니다.");
      const shapeType = raw.shapeType || "rect";
      return {
        id, kind, x, y, w, h, shapeType, text: validateText(raw.text, SHAPE_LABELS[shapeType], MAX_TEXT_CHARS, "요소 글"),
        fill: validateHex(raw.fill, "EFF6FF", "채우기"), stroke: validateHex(raw.stroke, "2563EB", "선"), strokeWidthPt: validateNum(raw.strokeWidthPt, 1.5, 0, 24, "선 두께"),
        color: validateHex(raw.color, "1E293B", "글자"), fontSizePt: validateNum(raw.fontSizePt, 10, 8, 96, "글자 크기"),
      };
    }
    if (kind === "text") {
      return { id, kind, x, y, w, h, text: validateText(raw.text, "텍스트", MAX_TEXT_CHARS, "요소 글"), fontSizePt: validateNum(raw.fontSizePt, 9.5, 8, 96, "글자 크기"),
        color: validateHex(raw.color, "", "글자"), fill: validateHex(raw.fill, "", "채우기") };
    }
    if (kind === "image") {
      const utils = host.__CONSORSOFFICE_SHEET_UTILS__;
      if (raw.imageId !== undefined && (typeof raw.imageId !== "string" || !raw.imageId.trim() || raw.imageId.length > 128 || CTRL_CHAR_RE.test(raw.imageId))) throw new Error("그림 핸들(imageId)이 올바르지 않습니다.");
      if (raw.mime !== undefined && raw.mime !== "image/png" && raw.mime !== "image/jpeg") throw new Error("그림 형식이 올바르지 않습니다.");
      let imageId = raw.imageId ? raw.imageId : "", mime = raw.mime === "image/jpeg" ? "image/jpeg" : "image/png";
      let naturalWidthPx = raw.naturalWidthPx === undefined ? 0 : validateNum(raw.naturalWidthPx, 0, 1, MAX_DIMENSION_PX, "그림 너비");
      let naturalHeightPx = raw.naturalHeightPx === undefined ? 0 : validateNum(raw.naturalHeightPx, 0, 1, MAX_DIMENSION_PX, "그림 높이");
      const rawB64 = typeof raw.data === "string" ? raw.data : (typeof raw.dataBase64 === "string" ? raw.dataBase64 : "");
      if (raw.data !== undefined && typeof raw.data !== "string") throw new Error("그림 데이터가 올바르지 않습니다.");
      if (raw.dataBase64 !== undefined && typeof raw.dataBase64 !== "string") throw new Error("그림 데이터가 올바르지 않습니다.");
      if (!imageId && rawB64.length > 0 && utils) {
        let bytes = null;
        try { bytes = utils.base64ToBytes(rawB64); } catch { bytes = null; }
        if (!bytes || bytes.length === 0 || bytes.length > MAX_SINGLE_IMAGE_BYTES) throw new Error("유효하지 않거나 용량 한도를 초과한 그림입니다.");
        const header = parseImageHeader(bytes);
        if (!header) throw new Error("지원하지 않거나 손상된 그림 파일입니다.");
        if (utils.imageAreaProblem(header)) throw new Error(utils.imageAreaProblem(header) + ".");
        imageId = utils.registerDocImage(rawB64, header.format);
        mime = header.format === "jpg" ? "image/jpeg" : "image/png";
        naturalWidthPx = header.widthPx;
        naturalHeightPx = header.heightPx;
      }
      if (!imageId) throw new Error("그림 핸들(imageId)이 필요합니다.");
      return { id, kind, x, y, w, h, mime, imageId, alt: validateText(raw.alt, "", 512, "그림 대체 글"), naturalWidthPx: naturalWidthPx || Math.round(w), naturalHeightPx: naturalHeightPx || Math.round(h) };
    }
    if (raw.chartType !== undefined && (typeof raw.chartType !== "string" || !Object.hasOwn(CHART_LABELS, raw.chartType))) throw new Error("지원하지 않는 차트 종류입니다.");
    if (raw.legend !== undefined && !["right", "bottom", "top", "left", "none"].includes(raw.legend)) throw new Error("차트 범례 위치가 올바르지 않습니다.");
    return { id, kind: "chart", x, y, w, h, chartType: raw.chartType || "column", title: validateText(raw.title, "차트", 160, "차트 제목"), legend: raw.legend || "right", ...sanitizeChart(raw.categories, raw.series) };
  }

  // The nodes and connectors of a board model, checked one by one. `strict` (a file being opened) refuses the whole
  // model at the first node or connector that is not valid, so nothing is silently lost; otherwise (a restored
  // snapshot) such an entry is left out and counted, and every other node still comes back.
  function normalizeBoardState(next, strict) {
    if (!isPlainObj(next)) {
      if (strict) throw new Error("보드 모델 형식이 올바르지 않습니다.");
      next = {};
    }
    if (strict && next.nodes !== undefined && !Array.isArray(next.nodes)) throw new Error("보드 요소 목록이 올바르지 않습니다.");
    if (strict && next.connectors !== undefined && !Array.isArray(next.connectors)) throw new Error("보드 연결선 목록이 올바르지 않습니다.");
    if (strict && next.viewport !== undefined && !isPlainObj(next.viewport)) throw new Error("보드 보기 영역이 올바르지 않습니다.");
    const rawNodes = Array.isArray(next.nodes) ? next.nodes : [], rawConns = Array.isArray(next.connectors) ? next.connectors : [];
    if (strict && (rawNodes.length > MAX_NODES || rawConns.length > MAX_CONNECTORS)) throw new Error("보드 요소 또는 연결선 수가 한도를 넘었습니다.");
    const nodes = [], ids = new Set(), conns = [], connIds = new Set();
    let dropped = Math.max(0, rawNodes.length - MAX_NODES) + Math.max(0, rawConns.length - MAX_CONNECTORS);
    const keep = (make) => { try { return make(); } catch (err) { if (strict) throw err; dropped += 1; return null; } };
    rawNodes.slice(0, MAX_NODES).forEach((raw, i) => {
      const node = keep(() => {
        const n = normalizeBoardNode(raw, "bn-" + (i + 1));
        if (ids.has(n.id)) throw new Error("요소 ID가 중복되었습니다: " + n.id);
        return n;
      });
      if (node) { ids.add(node.id); nodes.push(node); }
    });
    rawConns.slice(0, MAX_CONNECTORS).forEach((c, i) => {
      const conn = keep(() => {
        if (!isPlainObj(c)) throw new Error("연결선 항목이 올바르지 않습니다.");
        if (typeof c.fromId !== "string" || typeof c.toId !== "string" || !ids.has(c.fromId) || !ids.has(c.toId) || c.fromId === c.toId) throw new Error("연결선이 없는 요소를 가리킵니다.");
        if (c.id !== undefined && (typeof c.id !== "string" || !c.id.trim() || c.id.length > 64 || CTRL_CHAR_RE.test(c.id))) throw new Error("연결선 ID가 올바르지 않습니다.");
        const id = String(c.id || "bc-" + (i + 1));
        if (connIds.has(id)) throw new Error("연결선 ID가 중복되었습니다: " + id);
        if (c.fromPort !== undefined && !VALID_PORTS.has(c.fromPort)) throw new Error("연결선 포트가 올바르지 않습니다.");
        if (c.toPort !== undefined && !VALID_PORTS.has(c.toPort)) throw new Error("연결선 포트가 올바르지 않습니다.");
        if (c.routing !== undefined && c.routing !== "orthogonal" && c.routing !== "curved") throw new Error("연결선 방식이 올바르지 않습니다.");
        if (c.stroke !== undefined && c.stroke !== null && c.stroke !== "") validateHex(c.stroke, "", "연결선");
        const conn = { id, fromId: c.fromId, toId: c.toId, fromPort: c.fromPort || "auto", toPort: c.toPort || "auto", routing: c.routing === "curved" ? "curved" : "orthogonal", label: validateText(c.label, "", 128, "연결선 이름표") };
        if (c.stroke) conn.stroke = normalizeHex6(c.stroke, "");
        if (c.strokeWidthPt !== undefined) conn.strokeWidthPt = validateNum(c.strokeWidthPt, 0.5, 0.5, 24, "연결선 두께");
        connIds.add(id);
        return conn;
      });
      if (conn) conns.push(conn);
    });
    const vp = next.viewport === undefined ? {} : next.viewport;
    let panX = 0, panY = 0, zoom = 100;
    if (strict) {
      if (vp.panX !== undefined) panX = validateNum(vp.panX, 0, MIN_COORD, MAX_COORD, "보기 영역 X");
      if (vp.panY !== undefined) panY = validateNum(vp.panY, 0, MIN_COORD, MAX_COORD, "보기 영역 Y");
      if (vp.zoom !== undefined) zoom = Math.round(validateNum(vp.zoom, 100, MIN_ZOOM, MAX_ZOOM, "배율"));
    } else {
      panX = round2(clamp(validNumOr(vp.panX, 0), MIN_COORD, MAX_COORD));
      panY = round2(clamp(validNumOr(vp.panY, 0), MIN_COORD, MAX_COORD));
      zoom = clamp(Math.round(validNumOr(vp.zoom, 100)), MIN_ZOOM, MAX_ZOOM);
    }
    return { nodes, connectors: conns, viewport: { panX, panY, zoom }, dropped };
  }

  function validNumOr(v, fallback) {
    const n = Number(v);
    return typeof v === "number" && Number.isFinite(n) ? n : fallback;
  }

  function buildShapeSvg(doc, node) {
    const vw = Math.max(24, Math.round(node.w)), vh = Math.max(20, Math.round(node.h));
    const sw = clamp(Number(node.strokeWidthPt ?? 2), 0, 24), pad = Math.max(1, sw / 2), st = node.shapeType || "rect";
    const svg = svgEl(doc, "svg", { class: "board-shape-svg", viewBox: `0 0 ${vw} ${vh}`, preserveAspectRatio: "none", "aria-hidden": "true" });
    let geom;
    if (st === "ellipse") {
      geom = svgEl(doc, "ellipse", { cx: round2(vw / 2), cy: round2(vh / 2), rx: round2(Math.max(2, vw / 2 - pad)), ry: round2(Math.max(2, vh / 2 - pad)) });
    } else if (st === "diamond" || st === "rightArrow" || st === "callout") {
      const hx = round2(Math.max(pad + 6, vw * 0.66)), by = round2(Math.max(pad + 8, vh * 0.78));
      const pts = st === "diamond"
        ? [`${round2(vw / 2)},${round2(pad)}`, `${round2(vw - pad)},${round2(vh / 2)}`, `${round2(vw / 2)},${round2(vh - pad)}`, `${round2(pad)},${round2(vh / 2)}`]
        : st === "rightArrow"
          ? [`${round2(pad)},${round2(vh * 0.26)}`, `${hx},${round2(vh * 0.26)}`, `${hx},${round2(pad)}`, `${round2(vw - pad)},${round2(vh / 2)}`, `${hx},${round2(vh - pad)}`, `${hx},${round2(vh * 0.74)}`, `${round2(pad)},${round2(vh * 0.74)}`]
          : [`${round2(pad)},${round2(pad)}`, `${round2(vw - pad)},${round2(pad)}`, `${round2(vw - pad)},${by}`, `${round2(vw * 0.36)},${by}`, `${round2(vw * 0.16)},${round2(vh - pad)}`, `${round2(vw * 0.22)},${by}`, `${round2(pad)},${by}`];
      geom = svgEl(doc, "polygon", { points: pts.join(" ") });
    } else {
      const attrs = { x: round2(pad), y: round2(pad), width: round2(Math.max(2, vw - pad * 2)), height: round2(Math.max(2, vh - pad * 2)) };
      if (st === "roundRect") { const r = round2(Math.min(18, Math.min(vw, vh) * 0.2)); attrs.rx = r; attrs.ry = r; }
      geom = svgEl(doc, "rect", attrs);
    }
    geom.setAttribute("fill", "#" + normalizeHex6(node.fill, "EFF6FF"));
    geom.setAttribute("stroke", sw > 0 ? "#" + normalizeHex6(node.stroke, "2563EB") : "none");
    geom.setAttribute("stroke-width", String(sw));
    svg.appendChild(geom);
    return svg;
  }

  function buildFallbackChartSvg(doc, node) {
    const w = Math.max(160, Math.round(node.w)), h = Math.max(110, Math.round(node.h)), ct = node.chartType || "column";
    const svg = svgEl(doc, "svg", { class: "eo-chart-svg", viewBox: `0 0 ${w} ${h}`, width: w, height: h, "aria-hidden": "true" });
    const seriesList = Array.isArray(node.series) && node.series.length > 0 ? node.series : [{ values: [120, 165, 210] }];
    const vals = seriesList[0].values || [120, 165, 210];
    const maxV = Math.max(1, ...seriesList.flatMap((s) => (s.values || []).map((v) => Math.abs(Number(v) || 0))));
    if (ct === "pie") {
      const cx = w * 0.5, cy = h * 0.54, r = Math.min(w, h) * 0.32;
      // PD-1132: render a full circle for a single slice and set large-arc-flag for slices over 180 deg.
      const weights = vals.map((v) => Math.max(0, Math.abs(Number(v) || 0)));
      const sum = weights.reduce((a, b) => a + b, 0);
      const nonZero = weights.map((v, idx) => ({ v: sum > 0 ? v : 1, idx })).filter((item) => item.v > 0);
      const total = nonZero.reduce((a, b) => a + b.v, 0) || 1;
      if (nonZero.length <= 1) {
        const fill = CHART_PALETTE[(nonZero[0]?.idx ?? 0) % CHART_PALETTE.length];
        svg.appendChild(svgEl(doc, "circle", { class: "eo-chart-slice", cx: round2(cx), cy: round2(cy), r: round2(r), fill }));
      } else {
        let a0 = -Math.PI / 2;
        for (const item of nonZero) {
          const sweep = (item.v / total) * Math.PI * 2;
          const a1 = a0 + sweep;
          const largeArc = sweep > Math.PI ? 1 : 0;
          svg.appendChild(svgEl(doc, "path", {
            class: "eo-chart-slice",
            d: `M ${round2(cx)} ${round2(cy)} L ${round2(cx + r * Math.cos(a0))} ${round2(cy + r * Math.sin(a0))} A ${round2(r)} ${round2(r)} 0 ${largeArc} 1 ${round2(cx + r * Math.cos(a1))} ${round2(cy + r * Math.sin(a1))} Z`,
            fill: CHART_PALETTE[item.idx % CHART_PALETTE.length],
          }));
          a0 = a1;
        }
      }
    } else if (ct === "line" || ct === "scatter") {
      seriesList.forEach((ser, sIdx) => {
        const sv = ser.values || vals, col = CHART_PALETTE[sIdx % CHART_PALETTE.length];
        const pts = sv.map((v, i) => [round2(32 + (i + 0.5) * ((w - 52) / Math.max(1, sv.length))), round2(h - 24 - (Math.max(0, v) / maxV) * (h - 54))]);
        if (ct === "line" && pts.length > 1) svg.appendChild(svgEl(doc, "path", { class: "eo-chart-line", d: pts.map((p, i) => (i ? "L " : "M ") + p[0] + " " + p[1]).join(" "), fill: "none", stroke: col, "stroke-width": 2 }));
        pts.forEach((p) => svg.appendChild(svgEl(doc, "circle", { class: "eo-chart-point", cx: p[0], cy: p[1], r: 3.5, fill: col })));
      });
    } else {
      vals.forEach((v, i) => {
        const ratio = Math.max(0.05, Math.abs(Number(v) || 0) / maxV);
        const bx = ct === "bar" ? 36 : round2(32 + i * ((w - 52) / Math.max(1, vals.length)));
        const by = ct === "bar" ? round2(28 + i * ((h - 48) / Math.max(1, vals.length))) : round2(h - 24 - ratio * (h - 54));
        const bw = ct === "bar" ? round2(ratio * (w - 60)) : Math.max(8, round2(((w - 52) / Math.max(1, vals.length)) * 0.6));
        const bh = ct === "bar" ? Math.max(8, round2(((h - 48) / Math.max(1, vals.length)) * 0.6)) : round2(ratio * (h - 54));
        svg.appendChild(svgEl(doc, "rect", { class: "eo-chart-bar", x: bx, y: by, width: bw, height: bh, fill: CHART_PALETTE[i % CHART_PALETTE.length] }));
      });
    }
    return svg;
  }

  function buildBoardChartSvg(doc, node, forPrint) {
    const svgApi = host.__CONSORSOFFICE_SHEET_CHART_SVG__, utils = host.__CONSORSOFFICE_SHEET_UTILS__;
    if (svgApi?.renderChartSvg && utils?.colIndexToLetters) {
      const { categories, series } = sanitizeChart(node.categories, node.series);
      const map = Object.create(null);
      map.A1 = { value: "", t: "s" };
      for (let r = 0; r < categories.length; r += 1) {
        const cat = String(categories[r] ?? ""), num = Number(cat);
        map["A" + (r + 2)] = node.chartType === "scatter" && cat !== "" && Number.isFinite(num) ? { value: String(num) } : { value: cat, t: "s" };
      }
      for (let s = 0; s < series.length; s += 1) {
        const col = utils.colIndexToLetters(s + 1);
        map[col + "1"] = { value: String(series[s].name || "계열 " + (s + 1)), t: "s" };
        for (let r = 0; r < categories.length; r += 1) map[col + (r + 2)] = { value: Number.isFinite(series[s].values[r]) ? String(series[s].values[r]) : "0" };
      }
      const svg = svgApi.renderChartSvg({
        document: doc, sheetName: "BoardChart", sheetDataStore: { BoardChart: map },
        chart: { chartType: node.chartType || "column", title: node.title || "", legend: node.legend || "right", dataRange: "A1:" + utils.colIndexToLetters(series.length) + (categories.length + 1) },
        width: Math.max(160, Math.round(node.w)), height: Math.max(110, Math.round(node.h)), forPrint: Boolean(forPrint),
      });
      if (svg) { svg.style.width = "100%"; svg.style.height = "100%"; return svg; }
    }
    return buildFallbackChartSvg(doc, node);
  }

  function createBoardStudio(deps = {}) {
    const doc = deps.document || host.document, router = host.__CONSORSOFFICE_BOARD_ROUTER__;
    const utils = host.__CONSORSOFFICE_SHEET_UTILS__, kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__?.(doc);
    const notify = typeof deps.notify === "function" ? deps.notify : (msg) => { const fb = doc.getElementById("status-command-feedback"); if (fb) fb.textContent = msg; };

    const state = createInitialBoardState(), routeCache = new Map(), connectorEls = new Map(), remoteImageBySig = new Map();
    let connectorDefsReady = false;
    let mode = "select", selectedNodeId = null, selectedConnectorId = null, pendingConnect = null, styleBar = null;
    const selectedNodeIds = new Set();
    let editingChartId = null, activeDrag = null, spacePressed = false;
    let root = deps.rootEl || doc.getElementById("pane-board") || null;
    let viewportEl = null, worldEl = null, connectorLayerEl = null, nodeLayerEl = null, shapeSelectEl = null, imageInputEl = null;
    const $ = (id) => doc.getElementById(id);

    const nextId = (prefix, items) => {
      const used = new Set(items.map((item) => String(item.id)));
      let n = items.length + 1;
      while (used.has(prefix + "-" + n)) n += 1;
      return prefix + "-" + n;
    };
    const nodeMap = () => new Map(state.nodes.map((n) => [n.id, n]));
    const totalBoardImageBytes = () => state.nodes.reduce((sum, n) => sum + (n.kind === "image" && n.imageId ? utils?.getDocImage?.(n.imageId)?.bytesLen || 0 : 0), 0);

    function applyViewportTransform(options = {}) {
      if (worldEl) worldEl.style.transform = `translate(${round2(state.viewport.panX)}px, ${round2(state.viewport.panY)}px) scale(${state.viewport.zoom / 100})`;
      if (options.syncHost !== false && (!deps.getActiveModule || deps.getActiveModule() === "BOARD")) {
        host.__CONSORSOFFICE_ZOOM__?.syncExternal?.(state.viewport.zoom);
      }
    }

    function setMode(nextMode) {
      mode = nextMode;
      pendingConnect = null;
      for (const [id, m] of [["btn-board-select", "select"], ["btn-board-connect-ortho", "connect-ortho"], ["btn-board-connect-curved", "connect-curved"]]) {
        const btn = $(id);
        if (btn) { btn.setAttribute("aria-pressed", mode === m ? "true" : "false"); btn.classList.toggle("active", mode === m); }
      }
      renderNodes();
    }

    const dragCrossPad = () => (Number(router?.PAD) || 14) + 1;

    function routeCrossesRect(route, rect) {
      const pts = route?.points;
      if (!rect || !Array.isArray(pts) || pts.length === 0) return false;
      const pad = dragCrossPad();
      const x0 = rect.x - pad, y0 = rect.y - pad, x1 = rect.x + rect.w + pad, y1 = rect.y + rect.h + pad;
      if (pts.length === 1) return pts[0].x >= x0 && pts[0].x <= x1 && pts[0].y >= y0 && pts[0].y <= y1;
      for (let i = 0; i < pts.length - 1; i += 1) {
        const a = pts[i], b = pts[i + 1];
        if (Math.max(a.x, b.x) >= x0 && Math.min(a.x, b.x) <= x1 && Math.max(a.y, b.y) >= y0 && Math.min(a.y, b.y) <= y1) return true;
      }
      return false;
    }

    function dragNeedsReroute(conn, cached, drag) {
      if (conn.fromId === drag.node.id || conn.toId === drag.node.id) return true;
      if (conn.routing === "curved") return false;
      return routeCrossesRect(cached, drag.prevRect) || routeCrossesRect(cached, drag.node);
    }

    function applyConnectorLabel(rec, conn, route) {
      if (conn.label) {
        const textW = Math.max(28, conn.label.length * 10 + 10);
        if (!rec.lblBg) {
          rec.lblBg = svgEl(doc, "rect", { class: "board-connector-label-bg", height: 20 });
          rec.g.appendChild(rec.lblBg);
        }
        if (!rec.lblText) {
          rec.lblText = svgEl(doc, "text", { class: "board-connector-label", "text-anchor": "middle" });
          rec.g.appendChild(rec.lblText);
        }
        rec.lblBg.setAttribute("x", String(round2(route.labelPos.x - textW * 0.5)));
        rec.lblBg.setAttribute("y", String(round2(route.labelPos.y - 10)));
        rec.lblBg.setAttribute("width", String(textW));
        rec.lblText.setAttribute("x", String(route.labelPos.x));
        rec.lblText.setAttribute("y", String(round2(route.labelPos.y + 4)));
        rec.lblText.textContent = conn.label;
      } else if (rec.lblBg || rec.lblText) {
        rec.lblBg?.remove();
        rec.lblText?.remove();
        rec.lblBg = null;
        rec.lblText = null;
      }
    }

    function renderConnectors(options = {}) {
      if (!connectorLayerEl || !router) return;
      const drag = options.drag || null, byId = nodeMap();
      if (!drag) routeCache.clear();
      if (!connectorDefsReady) {
        const defs = svgEl(doc, "defs");
        for (const [mid, cls] of [["board-arrow-end", "board-arrow-head"], ["board-arrow-end-selected", "board-arrow-head board-arrow-head--selected"]]) {
          const mk = svgEl(doc, "marker", { id: mid, markerWidth: 8, markerHeight: 8, refX: 7, refY: 4, orient: "auto", markerUnits: "strokeWidth" });
          mk.appendChild(svgEl(doc, "path", { d: "M 0 0 L 8 4 L 0 8 z", class: cls }));
          defs.appendChild(mk);
        }
        connectorLayerEl.appendChild(defs);
        connectorDefsReady = true;
      }
      const activeIds = new Set();
      for (let i = 0; i < state.connectors.length; i += 1) {
        const conn = state.connectors[i];
        let route;
        if (drag) {
          const cached = routeCache.get(conn.id);
          const reroute = !cached || dragNeedsReroute(conn, cached, drag);
          if (!reroute && connectorEls.has(conn.id)) { activeIds.add(conn.id); continue; }
          route = reroute ? router.routeConnector(conn, byId, state.nodes) : cached;
        } else {
          route = router.routeConnector(conn, byId, state.nodes);
        }
        if (!route) { routeCache.delete(conn.id); continue; }
        routeCache.set(conn.id, route);
        activeIds.add(conn.id);
        const isSel = conn.id === selectedConnectorId;
        let rec = connectorEls.get(conn.id);
        if (!rec) {
          const g = svgEl(doc, "g", { class: "board-connector", "data-connector-id": conn.id, "data-routing": conn.routing });
          const hit = svgEl(doc, "path", { class: "board-connector-hit", fill: "none" });
          const path = svgEl(doc, "path", { class: "board-connector-path", fill: "none" });
          g.appendChild(hit);
          g.appendChild(path);
          g.addEventListener("mousedown", (ev) => { ev.stopPropagation?.(); selectConnector(conn.id); });
          connectorLayerEl.appendChild(g);
          rec = { g, hit, path, lblBg: null, lblText: null };
          connectorEls.set(conn.id, rec);
        }
        const { g, hit, path } = rec;
        g.setAttribute("class", "board-connector" + (isSel ? " is-selected" : ""));
        g.dataset.routing = conn.routing;
        hit.setAttribute("d", route.pathD);
        path.setAttribute("d", route.pathD);
        path.setAttribute("marker-end", isSel ? "url(#board-arrow-end-selected)" : "url(#board-arrow-end)");
        path.style.stroke = conn.stroke ? "#" + normalizeHex6(conn.stroke, "335095") : "";
        path.style.strokeWidth = Number.isFinite(Number(conn.strokeWidthPt)) ? String(conn.strokeWidthPt) + "px" : "";
        applyConnectorLabel(rec, conn, route);
      }
      for (const [id, rec] of Array.from(connectorEls.entries())) {
        if (activeIds.has(id)) continue;
        rec.g.remove();
        connectorEls.delete(id);
        routeCache.delete(id);
      }
    }

    function renderNodeStyle(node) {
      const card = nodeLayerEl && Array.from(nodeLayerEl.children).find((el) => el.dataset?.nodeId === node.id);
      if (!card) return false;
      const replaceFirst = (next) => { if (!card.firstChild) return false; card.firstChild.replaceWith(next); return true; };
      if (node.kind === "shape") {
        const svg = card.querySelector(".board-shape-svg");
        if (svg) svg.replaceWith(buildShapeSvg(doc, node));
        const lbl = card.querySelector(".board-node-label");
        if (lbl) {
          lbl.textContent = node.text || "";
          lbl.style.color = "#" + normalizeHex6(node.color, "1E293B");
          lbl.style.fontSize = (node.fontSizePt || 10) + "pt";
        }
        return Boolean(svg && lbl);
      }
      if (node.kind === "text") {
        const body = card.querySelector(".board-node-text");
        if (!body) return false;
        body.textContent = node.text || "";
        body.style.fontSize = (node.fontSizePt || 9.5) + "pt";
        body.style.color = node.color ? "#" + normalizeHex6(node.color, "1F2937") : "";
        body.style.backgroundColor = node.fill ? "#" + normalizeHex6(node.fill, "FFFFFF") : "";
        return true;
      }
      if (node.kind === "image") {
        const img = card.querySelector(".board-node-image");
        if (!img) return false;
        img.setAttribute("alt", node.alt || "");
        return true;
      }
      return replaceFirst(buildBoardChartSvg(doc, node, false));
    }

    function renderConnectorStyle(conn) {
      const rec = connectorEls.get(conn.id), route = routeCache.get(conn.id);
      if (!rec || !route) return false;
      rec.path.style.stroke = conn.stroke ? "#" + normalizeHex6(conn.stroke, "335095") : "";
      rec.path.style.strokeWidth = Number.isFinite(Number(conn.strokeWidthPt)) ? String(conn.strokeWidthPt) + "px" : "";
      applyConnectorLabel(rec, conn, route);
      return true;
    }

    function positionNodeDom(card, node) {
      card.style.left = round2(node.x) + "px";
      card.style.top = round2(node.y) + "px";
      card.style.width = round2(node.w) + "px";
      card.style.height = round2(node.h) + "px";
    }

    function buildNodeContent(docTarget, node, forPrint) {
      if (node.kind === "shape") {
        const lbl = domEl(docTarget, "div", { className: "board-node-label", text: node.text || "" });
        lbl.style.color = "#" + normalizeHex6(node.color, "1E293B");
        lbl.style.fontSize = (node.fontSizePt || 10) + "pt";
        return [buildShapeSvg(docTarget, node), lbl];
      }
      if (node.kind === "text") {
        const body = domEl(docTarget, "div", { className: "board-node-text", text: node.text || "" });
        body.style.fontSize = (node.fontSizePt || 9.5) + "pt";
        if (node.color) body.style.color = "#" + normalizeHex6(node.color, "1F2937");
        if (node.fill) body.style.backgroundColor = "#" + normalizeHex6(node.fill, "FFFFFF");
        return [body];
      }
      if (node.kind === "image") {
        const url = node.imageId ? utils?.docImageUrl?.(node.imageId) : "";
        const b64 = !url && node.imageId ? utils?.getDocImage?.(node.imageId)?.base64 : "";
        return [domEl(docTarget, "img", { className: "board-node-image", src: url || (b64 ? `data:${node.mime || "image/png"};base64,${b64}` : null), alt: node.alt || "", draggable: "false" })];
      }
      return [buildBoardChartSvg(docTarget, node, forPrint)];
    }

    function bindNodeEvents(card, node) {
      card.addEventListener("mousedown", (ev) => {
        if (ev.button !== 0) return;
        const portEl = ev.target?.closest?.(".board-port");
        if (portEl) { ev.preventDefault?.(); ev.stopPropagation?.(); handleConnectClick(node.id, portEl.dataset.port || "auto"); return; }
        if (mode === "connect-ortho" || mode === "connect-curved") { ev.preventDefault?.(); ev.stopPropagation?.(); handleConnectClick(node.id, "auto"); return; }
        const handle = ev.target?.closest?.(".board-resize-handle");
        if (handle) { ev.preventDefault?.(); ev.stopPropagation?.(); activeDrag = { kind: "resize", dir: handle.dataset.dir || "se", node, card, startX: ev.clientX || 0, startY: ev.clientY || 0, orig: { ...node } }; return; }
        if (ev.target?.getAttribute?.("contenteditable") === "plaintext-only") { selectNode(node.id); return; }
        ev.stopPropagation?.();
        selectNode(node.id, { toggle: Boolean(ev.shiftKey) });
        card.focus?.();
        activeDrag = { kind: "move", dir: "", node, card, startX: ev.clientX || 0, startY: ev.clientY || 0, orig: { ...node } };
      });
      card.addEventListener("dblclick", (ev) => {
        ev.stopPropagation?.();
        selectNode(node.id);
        if (node.kind === "chart") { openChartDialog(node); return; }
        const t = card.querySelector(node.kind === "shape" ? ".board-node-label" : ".board-node-text");
        if (!t) return;
        t.setAttribute("contenteditable", "plaintext-only");
        t.focus?.();
        // One undo step per edit session: the state before the first change is taken when it comes, not for every key.
        let undoTaken = false;
        const onInput = () => {
          if (!undoTaken) { deps.recordUndo?.(); undoTaken = true; }
          node.text = String(t.textContent || "").slice(0, MAX_TEXT_CHARS);
          styleBar?.sync?.();
          deps.noteActivity?.();
        };
        const onBlur = () => { t.removeAttribute("contenteditable"); t.removeEventListener("input", onInput); t.removeEventListener("blur", onBlur); };
        t.addEventListener("input", onInput);
        t.addEventListener("blur", onBlur);
      });
    }

    function attachCardHandles(card) {
      for (const dir of RESIZE_DIRS) {
        const handle = domEl(doc, "span", { className: "board-resize-handle", "aria-hidden": "true" });
        handle.dataset.dir = dir;
        card.appendChild(handle);
      }
      for (const [port, aria] of PORT_DIRS) {
        const portBtn = domEl(doc, "button", { type: "button", className: "board-port", "aria-label": aria });
        portBtn.dataset.port = port;
        card.appendChild(portBtn);
      }
    }

    function renderNodes() {
      if (!nodeLayerEl) return;
      const cards = state.nodes.map((node) => {
        const cls = `board-node board-node--${node.kind}` + (selectedNodeIds.has(node.id) || node.id === selectedNodeId ? " is-selected" : "") + (pendingConnect?.fromId === node.id ? " is-connect-source" : "");
        const card = domEl(doc, "div", { className: cls, tabindex: 0 }, buildNodeContent(doc, node, false));
        card.dataset.nodeId = node.id;
        card.dataset.kind = node.kind;
        if (node.shapeType) card.dataset.shapeType = node.shapeType;
        positionNodeDom(card, node);
        attachCardHandles(card);
        bindNodeEvents(card, node);
        return card;
      });
      nodeLayerEl.replaceChildren(...cards);
    }

    const renderAll = () => { applyViewportTransform(); renderNodes(); renderConnectors(); styleBar?.sync?.(); deps.onStateChange?.(getState()); };

    // A style-bar edit changes one selected node or connector: update that element only, keeping the other cards and routes.
    function renderStyle(target = {}) {
      let patched = true;
      if (target.node) patched = renderNodeStyle(target.node) && patched;
      if (target.connector) patched = renderConnectorStyle(target.connector) && patched;
      if (!patched) return renderAll();
      styleBar?.sync?.();
    }

    function selectNode(id, opts) {
      const exists = Boolean(id && state.nodes.some((n) => n.id === id));
      if (!exists) { selectedNodeIds.clear(); selectedNodeId = null; }
      else if (opts?.toggle) {
        if (selectedNodeIds.has(id)) selectedNodeIds.delete(id); else selectedNodeIds.add(id);
        selectedNodeId = selectedNodeIds.has(id) ? id : (Array.from(selectedNodeIds).pop() || null);
      } else { selectedNodeIds.clear(); selectedNodeIds.add(id); selectedNodeId = id; }
      selectedConnectorId = null;
      nodeLayerEl?.querySelectorAll(".board-node").forEach((el) => el.classList.toggle("is-selected", selectedNodeIds.has(el.dataset.nodeId) || el.dataset.nodeId === selectedNodeId));
      connectorLayerEl?.querySelectorAll(".board-connector").forEach((el) => el.classList.remove("is-selected"));
      styleBar?.sync?.();
      return selectedNodeId;
    }

    function selectConnector(id) {
      selectedConnectorId = id && state.connectors.some((c) => c.id === id) ? id : null;
      selectedNodeIds.clear(); selectedNodeId = null;
      nodeLayerEl?.querySelectorAll(".board-node").forEach((el) => el.classList.remove("is-selected"));
      renderConnectors();
      styleBar?.sync?.();
      return selectedConnectorId;
    }

    function handleConnectClick(nodeId, port) {
      const routing = mode === "connect-curved" ? "curved" : "orthogonal";
      if (!pendingConnect) { pendingConnect = { fromId: nodeId, fromPort: port || "auto", routing }; renderNodes(); return; }
      if (pendingConnect.fromId === nodeId) { pendingConnect = null; renderNodes(); return; }
      const conn = addConnector({ fromId: pendingConnect.fromId, toId: nodeId, fromPort: pendingConnect.fromPort, toPort: port || "auto", routing: pendingConnect.routing });
      pendingConnect = null;
      setMode("select");
      if (conn) selectConnector(conn.id);
    }

    function onDocMouseMove(ev) {
      if (!activeDrag) return;
      const d = activeDrag;
      if (d.kind === "pan") {
        state.viewport.panX = round2(clamp(d.origPanX + ((ev.clientX || 0) - d.startX), MIN_COORD, MAX_COORD));
        state.viewport.panY = round2(clamp(d.origPanY + ((ev.clientY || 0) - d.startY), MIN_COORD, MAX_COORD));
        applyViewportTransform();
        return;
      }
      const scale = Math.max(0.25, state.viewport.zoom / 100), dx = ((ev.clientX || 0) - d.startX) / scale, dy = ((ev.clientY || 0) - d.startY) / scale, n = d.node;
      const prevRect = { x: n.x, y: n.y, w: n.w, h: n.h };
      if (d.kind === "move") { n.x = round2(clamp(d.orig.x + dx, MIN_COORD, MAX_COORD)); n.y = round2(clamp(d.orig.y + dy, MIN_COORD, MAX_COORD)); }
      else {
        if (d.dir.includes("e")) n.w = round2(clamp(d.orig.w + dx, MIN_NODE_W, MAX_NODE_SIZE));
        if (d.dir.includes("s")) n.h = round2(clamp(d.orig.h + dy, MIN_NODE_H, MAX_NODE_SIZE));
        if (d.dir.includes("w")) { const r = d.orig.x + d.orig.w; n.x = round2(clamp(d.orig.x + dx, MIN_COORD, r - MIN_NODE_W)); n.w = round2(clamp(r - n.x, MIN_NODE_W, MAX_NODE_SIZE)); }
        if (d.dir.includes("n")) { const b = d.orig.y + d.orig.h; n.y = round2(clamp(d.orig.y + dy, MIN_COORD, b - MIN_NODE_H)); n.h = round2(clamp(b - n.y, MIN_NODE_H, MAX_NODE_SIZE)); }
      }
      positionNodeDom(d.card, n);
      renderConnectors({ drag: { node: n, prevRect } });
    }

    function onDocMouseUp() {
      if (!activeDrag) return;
      const d = activeDrag;
      activeDrag = null;
      if (d.kind === "pan") return;
      const n = d.node, o = d.orig;
      const changed = n && o && (n.x !== o.x || n.y !== o.y || n.w !== o.w || n.h !== o.h);
      if (changed && typeof deps.recordUndo === "function") {
        const cur = { x: n.x, y: n.y, w: n.w, h: n.h };
        Object.assign(n, { x: o.x, y: o.y, w: o.w, h: o.h });
        deps.recordUndo();
        Object.assign(n, cur);
      }
      if (d.kind === "resize" && (d.node.kind === "shape" || d.node.kind === "chart")) renderNodes();
      if (changed) deps.noteActivity?.();
      deps.onStateChange?.(getState());
    }

    function addNode(spec) {
      if (state.nodes.length >= MAX_NODES) throw new Error("보드 요소 수 한도(512개)를 초과했습니다.");
      const norm = normalizeBoardNode(spec, nextId("bn", state.nodes));
      deps.recordUndo?.();
      state.nodes.push(norm);
      selectedNodeIds.clear(); selectedNodeIds.add(norm.id); selectedNodeId = norm.id;
      selectedConnectorId = null;
      renderAll();
      deps.noteActivity?.();
      return norm;
    }

    function addConnector(spec) {
      if (!isPlainObj(spec)) return null;
      if (state.connectors.length >= MAX_CONNECTORS) throw new Error("연결선 수 한도(1,024개)를 초과했습니다.");
      if (typeof spec.fromId !== "string" || typeof spec.toId !== "string") return null;
      const fromId = spec.fromId, toId = spec.toId;
      if (!fromId || !toId || fromId === toId || !state.nodes.some((n) => n.id === fromId) || !state.nodes.some((n) => n.id === toId)) return null;
      if (spec.id !== undefined && (typeof spec.id !== "string" || !spec.id.trim() || spec.id.length > 64 || CTRL_CHAR_RE.test(spec.id) || state.connectors.some((c) => c.id === spec.id))) return null;
      if (spec.fromPort !== undefined && !VALID_PORTS.has(spec.fromPort) || spec.toPort !== undefined && !VALID_PORTS.has(spec.toPort)) return null;
      if (spec.routing !== undefined && spec.routing !== "orthogonal" && spec.routing !== "curved") return null;
      if (spec.label !== undefined && spec.label !== null && (typeof spec.label !== "string" || spec.label.length > 128 || CTRL_CHAR_RE.test(spec.label))) return null;
      const conn = {
        id: String(spec.id || nextId("bc", state.connectors)), fromId, toId,
        fromPort: spec.fromPort || "auto", toPort: spec.toPort || "auto",
        routing: spec.routing === "curved" ? "curved" : "orthogonal", label: String(spec.label ?? ""),
      };
      deps.recordUndo?.();
      state.connectors.push(conn);
      renderConnectors();
      deps.noteActivity?.();
      deps.onStateChange?.(getState());
      return conn;
    }

    function reorderSelected(toFront) {
      if (!selectedNodeId) return false;
      const idx = state.nodes.findIndex((n) => n.id === selectedNodeId);
      if (idx < 0 || (toFront ? idx === state.nodes.length - 1 : idx === 0)) return false;
      deps.recordUndo?.();
      const [picked] = state.nodes.splice(idx, 1);
      if (toFront) state.nodes.push(picked); else state.nodes.unshift(picked);
      renderAll();
      deps.noteActivity?.();
      return true;
    }

    function deleteSelected() {
      if (selectedConnectorId) {
        const idx = state.connectors.findIndex((c) => c.id === selectedConnectorId);
        if (idx < 0) return false;
        deps.recordUndo?.();
        state.connectors.splice(idx, 1);
        selectedConnectorId = null;
      } else if (selectedNodeIds.size > 0 || selectedNodeId) {
        const delIds = selectedNodeIds.size > 0 ? new Set(selectedNodeIds) : new Set([selectedNodeId]);
        if (!state.nodes.some((n) => delIds.has(n.id))) return false;
        deps.recordUndo?.();
        state.nodes = state.nodes.filter((n) => !delIds.has(n.id));
        state.connectors = state.connectors.filter((c) => !delIds.has(c.fromId) && !delIds.has(c.toId));
        selectedNodeIds.clear(); selectedNodeId = null;
      } else return false;
      renderAll();
      deps.noteActivity?.();
      return true;
    }

    async function insertPictureFromBytes(bytes, nameOrMime = "") {
      const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
      const fail = (error) => { notify(error); return { ok: false, error }; };
      if (u8.length === 0) return fail("그림을 넣지 못했습니다: 빈 파일입니다.");
      if (u8.length > MAX_SINGLE_IMAGE_BYTES) return fail("그림을 넣지 못했습니다: 최대 32 MiB까지 넣을 수 있습니다.");
      const header = parseImageHeader(u8);
      if (!header) return fail("그림을 넣지 못했습니다: 지원하지 않거나 손상된 그림 파일입니다.");
      if (utils?.imageAreaProblem(header)) return fail("그림을 넣지 못했습니다: " + utils.imageAreaProblem(header) + ".");
      if (totalBoardImageBytes() + u8.length > MAX_TOTAL_IMAGE_BYTES) return fail("전체 그림 용량 한도(128 MiB)를 초과했습니다.");
      if (state.nodes.length >= MAX_NODES) return fail("보드 요소 수 한도(512개)를 초과했습니다.");
      if (!utils?.registerDocImage) return fail("이미지 저장소가 초기화되지 않았습니다.");
      const scale = Math.min(1, 320 / Math.max(MIN_NODE_W, header.widthPx), 240 / Math.max(MIN_NODE_H, header.heightPx));
      const offset = (state.nodes.length % 5) * 24;
      const imageId = utils.registerDocImage(utils.bytesToBase64(u8), header.format);
      const alt = String(nameOrMime || "").split(/[\\/]/).pop().replace(/\.(?:png|jpe?g)$/i, "").slice(0, 256);
      const node = addNode({
        kind: "image", x: 140 + offset, y: 120 + offset,
        w: round2(Math.max(120, header.widthPx * scale)), h: round2(Math.max(90, header.heightPx * scale)),
        mime: header.format === "jpg" ? "image/jpeg" : "image/png", imageId, alt, naturalWidthPx: header.widthPx, naturalHeightPx: header.heightPx,
      });
      return { ok: true, node };
    }

    const setZoom = (z, options) => { state.viewport.zoom = clamp(Math.round(Number(z) || 100), MIN_ZOOM, MAX_ZOOM); applyViewportTransform(options); };
    const stepZoom = (delta) => setZoom(delta > 0 ? (ZOOM_STEPS.find((z) => z > state.viewport.zoom) ?? MAX_ZOOM) : ([...ZOOM_STEPS].sort((a, b) => b - a).find((z) => z < state.viewport.zoom) ?? MIN_ZOOM));

    function fitAll() {
      if (state.nodes.length === 0) { state.viewport = { panX: 0, panY: 0, zoom: 100 }; applyViewportTransform(); return; }
      const b = router.analyzeBoard(state).bounds, rect = viewportEl?.getBoundingClientRect?.() || { width: 960, height: 540 };
      const vw = Math.max(240, Number(rect.width) || 960), vh = Math.max(180, Number(rect.height) || 540);
      const z = clamp(Math.round(Math.min(vw / Math.max(1, b.width + 80), vh / Math.max(1, b.height + 80)) * 100), MIN_ZOOM, MAX_ZOOM), s = z / 100;
      state.viewport = { zoom: z, panX: round2((vw - b.width * s) * 0.5 - b.minX * s), panY: round2((vh - b.height * s) * 0.5 - b.minY * s) };
      applyViewportTransform();
    }

    function renderAnalysisDialog() {
      const body = $("board-analysis-body");
      if (!body || !router) return;
      const rep = router.analyzeBoard(state), fmt = (arr) => (arr.length === 0 ? "없음" : arr.slice(0, 6).map((n) => n.label).join(", "));
      const rows = [
        ["전체 요소", String(rep.totalNodes)], ["도형", String(rep.shapeCount)], ["텍스트", String(rep.textCount)],
        ["그림", String(rep.imageCount)], ["차트", String(rep.chartCount)],
        ["연결선", `${rep.connectorCount} (직각 ${rep.orthogonalConnectorCount} · 곡선 ${rep.curvedConnectorCount})`],
        ["연결 그룹", String(rep.connectedComponents)], ["시작 요소", fmt(rep.startNodes)], ["종점 요소", fmt(rep.endNodes)],
        ["고립 요소", fmt(rep.isolatedNodes)], ["순환 연결", rep.hasCycle ? "있음" : "없음"],
        ["최다 연결 요소", rep.topHub ? `${rep.topHub.label} (${rep.topHub.degree}개 연결)` : "없음"],
        ["캔버스 범위", rep.totalNodes ? `${Math.round(rep.bounds.width)} × ${Math.round(rep.bounds.height)} pt` : "0 × 0 pt"],
      ];
      const grid = domEl(doc, "dl", { className: "dialog-kv" });
      for (const [k, v] of rows) { grid.appendChild(domEl(doc, "dt", { text: k })); grid.appendChild(domEl(doc, "dd", { text: v })); }
      body.replaceChildren(grid);
    }

    const openAnalysisDialog = () => { renderAnalysisDialog(); kit ? kit.openDialog("board-analysis-dialog") : $("board-analysis-dialog")?.showModal?.(); };

    function openChartDialog(node) {
      if (!node || node.kind !== "chart") return;
      editingChartId = node.id;
      if ($("board-chart-type")) {
        $("board-chart-type").value = node.chartType || "column";
        host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.($("board-chart-type"));
      }
      if ($("board-chart-title")) $("board-chart-title").value = node.title || "";
      if ($("board-chart-categories")) $("board-chart-categories").value = (node.categories || []).join(", ");
      if ($("board-chart-series")) $("board-chart-series").value = (node.series || []).map((s) => `${s.name}: ${(s.values || []).join(", ")}`).join("\n");
      if ($("board-chart-status")) $("board-chart-status").textContent = "";
      host.__CONSORSOFFICE_BOARD_CHART_EDITOR__?.sync?.($("board-chart-dialog"));
      kit ? kit.openDialog("board-chart-dialog") : $("board-chart-dialog")?.showModal?.();
    }

    function applyChartDialog() {
      const node = state.nodes.find((n) => n.id === editingChartId);
      if (!node) { kit?.closeDialog("board-chart-dialog"); return; }
      const categories = String($("board-chart-categories")?.value || "").split(",").map((s) => s.trim()).filter(Boolean);
      const series = String($("board-chart-series")?.value || "").split(/\r?\n/).map((line, idx) => {
        const t = line.trim();
        if (!t) return null;
        const c = t.indexOf(":");
        const name = c >= 0 ? t.slice(0, c).trim() || "계열 " + (idx + 1) : "계열 " + (idx + 1);
        const vals = (c >= 0 ? t.slice(c + 1) : t).split(",").map((v) => Number(v.trim())).filter(Number.isFinite);
        return vals.length > 0 ? { name, values: vals } : null;
      }).filter(Boolean);
      if (categories.length === 0 || series.length === 0) {
        if ($("board-chart-status")) $("board-chart-status").textContent = "항목과 최소 1개 이상의 숫자 계열을 입력하세요.";
        return;
      }
      const rawType = $("board-chart-type")?.value || "column";
      deps.recordUndo?.();
      node.chartType = Object.hasOwn(CHART_LABELS, rawType) ? rawType : "column";
      node.title = String($("board-chart-title")?.value || "").trim().slice(0, 160);
      Object.assign(node, sanitizeChart(categories, series));
      editingChartId = null;
      kit ? kit.closeDialog("board-chart-dialog") : $("board-chart-dialog")?.close?.();
      renderNodes();
      deps.noteActivity?.();
    }

    function computeContentBounds() {
      const byId = nodeMap(), routes = [];
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      const expand = (x, y) => { if (x < minX) minX = x; if (y < minY) minY = y; if (x > maxX) maxX = x; if (y > maxY) maxY = y; };
      for (const n of state.nodes) { expand(n.x, n.y); expand(n.x + n.w, n.y + n.h); }
      for (const conn of state.connectors) {
        const route = router?.routeConnector(conn, byId, state.nodes);
        if (!route) continue;
        routes.push({ conn, route });
        for (const p of route.points) expand(p.x, p.y);
        if (route.controlPoints) for (const cp of route.controlPoints) expand(cp.x, cp.y);
      }
      if (!Number.isFinite(minX)) return { minX: 0, minY: 0, width: 960, height: 540, routes };
      return { minX, minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY), routes };
    }

    function buildPrintPage(docArg, rules) {
      const d = docArg || doc;
      if (state.nodes.length === 0) throw new Error("인쇄할 내용이 없습니다.");
      const b = computeContentBounds(), pageW = 1046, pageH = 718, pad = 28;
      const scale = Math.min((pageW - pad * 2) / b.width, (pageH - pad * 2) / b.height, 1.5);
      const offX = round2((pageW - b.width * scale) * 0.5 - b.minX * scale), offY = round2((pageH - b.height * scale) * 0.5 - b.minY * scale);
      const page = domEl(d, "div", { className: ("eo-print-page board-print-page " + (rules?.classFor ? rules.classFor(297, 210) : "")).trim() });
      const stage = domEl(d, "div", { className: "board-print-stage" });
      const svg = svgEl(d, "svg", { class: "board-print-connectors", viewBox: `0 0 ${pageW} ${pageH}`, "aria-hidden": "true" });
      const defs = svgEl(d, "defs"), marker = svgEl(d, "marker", { id: "board-print-arrow", markerWidth: 8, markerHeight: 8, refX: 7, refY: 4, orient: "auto" });
      marker.appendChild(svgEl(d, "path", { d: "M 0 0 L 8 4 L 0 8 z", fill: "var(--accent-strong)" }));
      defs.appendChild(marker);
      svg.appendChild(defs);
      const mapPt = (p) => `${round2(offX + p.x * scale)} ${round2(offY + p.y * scale)}`;
      for (const { conn, route } of b.routes) {
        const dStr = route.routing === "curved" && route.controlPoints?.length === 2
          ? `M ${mapPt(route.points[0])} C ${mapPt(route.controlPoints[0])}, ${mapPt(route.controlPoints[1])}, ${mapPt(route.points[1])}`
          : route.points.map((p, idx) => (idx === 0 ? "M " : "L ") + mapPt(p)).join(" ");
        svg.appendChild(svgEl(d, "path", { d: dStr, fill: "none", stroke: conn.stroke ? "#" + normalizeHex6(conn.stroke, "335095") : "var(--accent-strong)", "stroke-width": conn.strokeWidthPt ?? 2, "marker-end": "url(#board-print-arrow)" }));
      }
      stage.appendChild(svg);
      for (const n of state.nodes) {
        const card = domEl(d, "div", { className: `board-node board-node--${n.kind} board-print-node` }, buildNodeContent(d, n, true));
        card.style.left = round2(offX + n.x * scale) + "px";
        card.style.top = round2(offY + n.y * scale) + "px";
        card.style.width = Math.max(12, round2(n.w * scale)) + "px";
        card.style.height = Math.max(12, round2(n.h * scale)) + "px";
        stage.appendChild(card);
      }
      page.appendChild(stage);
      return page;
    }

    function toSlideDeckPdfPayload(title = "보드") {
      const SW = 960, SH = 540, pad = 24, b = computeContentBounds();
      const scale = Math.min((SW - pad * 2) / b.width, (SH - pad * 2) / b.height);
      const offX = (SW - b.width * scale) * 0.5 - b.minX * scale, offY = (SH - b.height * scale) * 0.5 - b.minY * scale;
      const mapX = (x) => round2(clamp(offX + x * scale, 0, SW - 1)), mapY = (y) => round2(clamp(offY + y * scale, 0, SH - 1));
      const elements = [];
      for (const n of state.nodes) {
        if (elements.length >= MAX_SLIDE_ELEMENTS) break;
        const x = mapX(n.x), y = mapY(n.y), w = round2(clamp(n.w * scale, 1, SW - x)), h = round2(clamp(n.h * scale, 1, SH - y));
        if (n.kind === "shape") elements.push({ id: n.id, kind: "shape", x, y, w, h, shapeType: n.shapeType || "rect", text: n.text || "", fill: n.fill || "EFF6FF", stroke: n.stroke || "2563EB", strokeWidthPt: n.strokeWidthPt ?? 1.5, color: n.color || "1E293B", fontSizePt: n.fontSizePt || 10, bold: false, align: "center" });
        else if (n.kind === "text") elements.push({ id: n.id, kind: "textbox", x, y, w, h, text: n.text || "", fontSizePt: n.fontSizePt || 9.5, bold: false, italic: false, underline: false, align: "left", color: n.color || "1F2937", fill: n.fill || "", role: null });
        else if (n.kind === "image") { const data = n.imageId ? utils?.getDocImage?.(n.imageId)?.base64 || "" : ""; if (data) elements.push({ id: n.id, kind: "image", x, y, w, h, mime: n.mime || "image/png", data, alt: n.alt || "" }); }
        else if (n.kind === "chart") elements.push({ id: n.id, kind: "chart", x, y, w, h, chartType: n.chartType || "column", title: n.title || "", legend: n.legend || "right", ...sanitizeChart(n.categories, n.series) });
      }
      const pushSeg = (id, x0, y0, x1, y1, colorHex = "335095") => {
        if (elements.length >= MAX_SLIDE_ELEMENTS) return;
        const sx = round2(clamp(Math.min(x0, x1), 0, SW - 1.5)), sy = round2(clamp(Math.min(y0, y1), 0, SH - 1.5));
        elements.push({ id, kind: "shape", x: sx, y: sy, w: round2(clamp(Math.max(1.5, Math.abs(x1 - x0)), 1, SW - sx)), h: round2(clamp(Math.max(1.5, Math.abs(y1 - y0)), 1, SH - sy)), shapeType: "rect", text: "", fill: colorHex, stroke: colorHex, strokeWidthPt: 0, color: "FFFFFF", fontSizePt: 8, bold: false, align: "center" });
      };
      for (const { conn, route } of b.routes) {
        if (elements.length >= MAX_SLIDE_ELEMENTS) break;
        const cStroke = conn.stroke ? normalizeHex6(conn.stroke, "335095") : "335095";
        if (route.routing === "curved" && route.controlPoints?.length === 2) {
          const p0 = route.points[0], p3 = route.points[1], [c1, c2] = route.controlPoints;
          let prev = { x: mapX(p0.x), y: mapY(p0.y) };
          for (let s = 1; s <= 6; s += 1) {
            const t = s / 6, u = 1 - t;
            const cur = { x: mapX(u * u * u * p0.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * p3.x), y: mapY(u * u * u * p0.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * p3.y) };
            pushSeg(`${conn.id}-c${s}`, prev.x, prev.y, cur.x, cur.y, cStroke);
            prev = cur;
          }
        } else {
          for (let i = 0; i < route.points.length - 1; i += 1) pushSeg(`${conn.id}-s${i}`, mapX(route.points[i].x), mapY(route.points[i].y), mapX(route.points[i + 1].x), mapY(route.points[i + 1].y), cStroke);
        }
      }
      return { sourceFormat: "pptx", targetFormat: "pdf", title: String(title || deps.getTitle?.() || "보드"), aspect: "16:9", slides: [{ title: "", bullets: [], notes: "", layout: "blank", transition: "none", elements }] };
    }

    async function exportPdf(title) {
      if (state.nodes.length === 0) { notify("PDF로 내보낼 보드 요소가 없습니다."); return null; }
      const invokeIpc = deps.invokeIpc || host.__CONSORSOFFICE_INVOKE_BACKEND__;
      if (typeof invokeIpc !== "function") { notify("PDF 내보내기 실패: PDF 변환 백엔드를 사용할 수 없습니다."); return null; }
      try {
        const payload = toSlideDeckPdfPayload(title);
        const res = await invokeIpc("convert_document_format", JSON.stringify(payload));
        const b64 = String(res?.convertedBase64 || "");
        if (!b64) throw new Error("PDF 변환 결과가 비어 있습니다.");
        const baseTitle = String(payload.title || "보드"), fileName = baseTitle + ".pdf";
        if (typeof deps.deliverExport === "function") {
          const delivery = await deps.deliverExport(b64, baseTitle, "pdf");
          if (delivery?.cancelled) { notify("PDF 저장 취소: 저장 위치를 선택하지 않았습니다."); return null; }
          if (!delivery?.ok) { notify("PDF 내보내기 실패 (" + fileName + "): " + (delivery?.error || "파일 저장에 실패했습니다.")); return null; }
        } else {
          const bridge = deps.desktopBridge || host.__CONSORSOFFICE_DESKTOP_BRIDGE__;
          if (bridge?.isAvailable?.()) {
            const saved = await bridge.saveFile(b64, fileName, { inPlace: false, exportOnly: true });
            if (saved?.status === "cancelled") { notify("PDF 저장 취소: 저장 위치를 선택하지 않았습니다."); return null; }
          }
        }
        notify("PDF 내보내기 완료 (" + fileName + ")");
        return res;
      } catch (err) {
        notify("PDF 내보내기 실패: " + (err?.message || String(err)));
        return null;
      }
    }

    function createDialogShell(id, titleId, titleText, xId, bodyEl, footSpecs) {
      const dlg = domEl(doc, "dialog", { id, className: "tool-dialog board-dialog", "aria-labelledby": titleId });
      const xBtn = domEl(doc, "button", { id: xId, type: "button", className: "dialog-close", text: "×", "aria-label": "닫기" });
      const head = domEl(doc, "div", { className: "dialog-title" }, [domEl(doc, "span", { id: titleId, text: titleText }), xBtn]);
      const foot = domEl(doc, "div", { className: "dialog-footer" }, footSpecs.map(([fid, ftext, p]) => domEl(doc, "button", { id: fid, type: "button", className: "dialog-btn" + (p ? " dialog-btn-primary" : ""), text: ftext })));
      dlg.appendChild(domEl(doc, "div", { className: "dialog-wrap" }, [head, bodyEl, foot]));
      doc.body.appendChild(dlg);
      return { dlg, xBtn };
    }

    function ensureDialogs() {
      $("board-analysis-dialog")?.remove?.();
      $("board-chart-dialog")?.remove?.();
      {
        const body = domEl(doc, "div", { id: "board-analysis-body", className: "dialog-body" });
        const { dlg, xBtn } = createDialogShell("board-analysis-dialog", "board-analysis-title", "요소 분석", "btn-board-analysis-x", body, [["btn-board-analysis-refresh", "새로 고침", false], ["btn-board-analysis-close", "닫기", true]]);
        $("btn-board-analysis-refresh").addEventListener("click", renderAnalysisDialog);
        const closeFn = () => (kit ? kit.closeDialog("board-analysis-dialog") : dlg.close?.());
        $("btn-board-analysis-close").addEventListener("click", closeFn);
        xBtn.addEventListener("click", closeFn);
      }
      {
        const typeSel = domEl(doc, "select", { id: "board-chart-type", className: "dialog-select", "aria-label": "차트 종류" }, Object.entries(CHART_LABELS).map(([value, text]) => domEl(doc, "option", { value, text })));
        const titleIn = domEl(doc, "input", { id: "board-chart-title", type: "text", className: "dialog-text-input", "aria-label": "제목", "data-width-token": "xl" });
        const addCat = domEl(doc, "button", { id: "btn-board-chart-add-cat", type: "button", className: "dialog-btn", "aria-label": "항목 추가", text: "+ 항목" });
        const addSeries = domEl(doc, "button", { id: "btn-board-chart-add-series", type: "button", className: "dialog-btn", "aria-label": "계열 추가", text: "+ 계열" });
        const top = domEl(doc, "div", { className: "board-chart-top" }, [
          domEl(doc, "label", { className: "board-chart-caption", for: "board-chart-type", text: "차트 종류" }), typeSel,
          domEl(doc, "label", { className: "board-chart-caption", for: "board-chart-title", text: "제목" }), titleIn, addCat, addSeries,
        ]);
        const catsIn = domEl(doc, "input", { id: "board-chart-categories", type: "text", className: "dialog-text-input", "aria-label": "항목", hidden: true });
        const serIn = domEl(doc, "textarea", { id: "board-chart-series", className: "dialog-text-input", "aria-label": "계열", hidden: true });
        const compat = domEl(doc, "div", { className: "board-chart-compat", hidden: true }, [catsIn, serIn]);
        const data = domEl(doc, "div", { id: "board-chart-data", className: "board-chart-data", role: "grid", "aria-label": "차트 데이터" });
        const body = domEl(doc, "div", { className: "dialog-body board-chart-body" }, [top, data, compat]);
        const { dlg, xBtn } = createDialogShell("board-chart-dialog", "board-chart-dialog-title", "데이터 편집", "btn-board-chart-x", body, [["btn-board-chart-cancel", "취소", false], ["btn-board-chart-ok", "확인", true]]);
        const status = domEl(doc, "p", { id: "board-chart-status", className: "dialog-pdf-note", role: "status" });
        const foot = dlg.querySelector(".dialog-footer");
        if (foot) foot.insertBefore(status, foot.firstChild);
        host.__CONSORSOFFICE_CUSTOM_SELECT__?.enhanceCustomSelects?.(doc, dlg);
        host.__CONSORSOFFICE_BOARD_CHART_EDITOR__?.mount?.(doc, dlg);
        $("btn-board-chart-ok").addEventListener("click", applyChartDialog);
        const closeFn = () => closeChartDialog();
        $("btn-board-chart-cancel").addEventListener("click", closeFn);
        xBtn.addEventListener("click", closeFn);
      }
    }

    function mount(targetEl) {
      root = targetEl || root || $("pane-board");
      if (!root) return false;
      // A toolbar button in the reference format: the sprite icon above the label (`toolbar.css`).
      const tbBtn = (id, icon, text, pressed) => domEl(doc, "button", { id, type: "button", className: "tb-btn" + (pressed === "true" ? " active" : ""), "aria-label": text, "aria-pressed": pressed }, [
        domEl(doc, "span", { className: "tb-sprite icon-" + icon, "aria-hidden": "true" }), domEl(doc, "span", { className: "tb-label", text }),
      ]);
      const tbSvg = (id, iconName, text, pressed) => domEl(doc, "button", { id, type: "button", className: "tb-btn" + (pressed === "true" ? " active" : ""), "aria-label": text, "aria-pressed": pressed }, [
        domEl(doc, "span", { className: "tb-icon-svg", "data-icon": iconName, "aria-hidden": "true" }), domEl(doc, "span", { className: "tb-label", text }),
      ]);
      const sep = () => domEl(doc, "span", { className: "tb-sep", "aria-hidden": "true" });
      const grp = (cls, items) => domEl(doc, "div", { className: ("tb-group " + cls).trim() }, items);

      shapeSelectEl = domEl(doc, "select", { id: "board-shape-kind", className: "sb-combo sb-select", "aria-label": "도형 종류" }, Object.entries(SHAPE_LABELS).map(([value, text]) => domEl(doc, "option", { value, text })));
      imageInputEl = domEl(doc, "input", { id: "board-image-file-input", type: "file", accept: ".png,.jpg,.jpeg,image/png,image/jpeg", hidden: true, "aria-label": "그림 파일 선택" });

      const switchBtn = domEl(doc, "button", { id: "btn-board-switch-windows", type: "button", className: "tb-btn", "aria-label": "창 전환", "aria-haspopup": "menu", "aria-expanded": "false" }, [
        domEl(doc, "span", { className: "tb-icon-svg", "data-icon": "doc-window-switch", "aria-hidden": "true" }),
        domEl(doc, "span", { className: "tb-label-row" }, [
          domEl(doc, "span", { className: "tb-label", text: "창 전환" }),
          domEl(doc, "span", { className: "eo-chevron tb-btn-chevron", "aria-hidden": "true" }),
        ]),
      ]);

      const bar = domEl(doc, "div", { id: "board-toolbar", className: "eo-doc-style-bar board-toolbar", role: "toolbar", "aria-label": "보드 도구 모음" }, [
        grp("", [tbSvg("btn-board-select", "cursor", "선택", "true")]),
        sep(),
        grp("", [tbBtn("btn-board-add-shape", "shape", "도형"), shapeSelectEl, tbSvg("btn-board-add-text", "text-box", "텍스트"), tbBtn("btn-board-add-image", "image", "그림"), imageInputEl, tbSvg("btn-board-add-chart", "chart-bar", "차트")]),
        sep(),
        grp("", [tbSvg("btn-board-connect-ortho", "connect-ortho", "직각 연결선", "false"), tbSvg("btn-board-connect-curved", "connect-curved", "곡선 연결선", "false")]),
        sep(),
        grp("", [tbSvg("btn-board-front", "layers-front", "맨 앞으로 가져오기"), tbSvg("btn-board-back", "layers-back", "맨 뒤로 보내기"), tbSvg("btn-board-delete", "trash", "개체 지우기")]),
        sep(),
        grp("board-tools-group", [tbSvg("btn-board-fit-all", "fit-page", "전체 맞춤"), tbSvg("btn-board-analyze", "activity", "요소 분석"), tbSvg("btn-board-print", "printer", "인쇄"), tbSvg("btn-board-export-pdf", "file-export-pdf", "PDF로 내보내기")]),
        sep(),
        grp("board-window-group", [tbSvg("btn-board-new-window", "doc-window-new", "새 창"), tbSvg("btn-board-arrange-all", "doc-window-arrange", "모두 정렬"), tbSvg("btn-board-cascade", "doc-window-cascade", "계단식 배열"), switchBtn]),
      ]);

      connectorLayerEl = svgEl(doc, "svg", { id: "board-connector-layer", class: "board-connector-layer", "aria-label": "연결선 영역" });
      connectorEls.clear();
      routeCache.clear();
      connectorDefsReady = false;
      nodeLayerEl = domEl(doc, "div", { id: "board-node-layer", className: "board-node-layer" });
      worldEl = domEl(doc, "div", { id: "board-world", className: "board-world" }, [connectorLayerEl, nodeLayerEl]);
      viewportEl = domEl(doc, "div", { id: "board-viewport", className: "board-viewport", role: "region", "aria-label": "보드 캔버스" }, [worldEl]);
      root.replaceChildren(bar, viewportEl);
      host.__CONSORSOFFICE_TOOLBAR_SCROLL__?.attach?.(bar, doc);
      styleBar = host.__CONSORSOFFICE_BOARD_STYLE_BAR__?.create?.(styleHooks, { document: doc, toolbarEl: bar }) || null;
      host.__CONSORSOFFICE_ICONS__?.applyIcons?.(doc, bar);
      host.__CONSORSOFFICE_CUSTOM_SELECT__?.enhanceCustomSelects?.(doc, bar);
      ensureDialogs();

      const on = (id, fn) => $(id).addEventListener("click", fn);
      on("btn-board-select", () => setMode("select"));
      on("btn-board-add-shape", () => { const st = (state.nodes.length % 6) * 28; addNode({ kind: "shape", shapeType: shapeSelectEl.value || "rect", x: 100 + st, y: 100 + st, w: 150, h: 84 }); });
      on("btn-board-add-text", () => { const st = (state.nodes.length % 6) * 28; addNode({ kind: "text", x: 120 + st, y: 120 + st, w: 200, h: 72, text: "텍스트" }); });
      on("btn-board-add-image", () => imageInputEl.click?.());
      imageInputEl.addEventListener("change", async () => { const f = imageInputEl.files?.[0]; if (f) { const buf = await f.arrayBuffer?.(); if (buf) await insertPictureFromBytes(new Uint8Array(buf), f.name); imageInputEl.value = ""; } });
      on("btn-board-add-chart", () => { const st = (state.nodes.length % 5) * 28; addNode({ kind: "chart", chartType: "column", x: 140 + st, y: 140 + st, w: 340, h: 210, title: "분기 실적" }); });
      on("btn-board-connect-ortho", () => setMode(mode === "connect-ortho" ? "select" : "connect-ortho"));
      on("btn-board-connect-curved", () => setMode(mode === "connect-curved" ? "select" : "connect-curved"));
      on("btn-board-front", () => reorderSelected(true));
      on("btn-board-back", () => reorderSelected(false));
      on("btn-board-delete", deleteSelected);
      on("btn-board-analyze", openAnalysisDialog);
      on("btn-board-print", () => host.__CONSORSOFFICE_OFFICE_PRINT__?.print?.());
      on("btn-board-export-pdf", () => void exportPdf());
      on("btn-board-fit-all", fitAll);
      on("btn-board-new-window", () => host.__CONSORSOFFICE_DOC_WINDOW_ACTIONS__?.run?.("view-new-window"));
      on("btn-board-arrange-all", () => host.__CONSORSOFFICE_DOC_WINDOW_ACTIONS__?.run?.("view-arrange-all"));
      on("btn-board-cascade", () => host.__CONSORSOFFICE_DOC_WINDOW_ACTIONS__?.run?.("view-cascade"));
      on("btn-board-switch-windows", () => host.__CONSORSOFFICE_DOC_WINDOW_ACTIONS__?.openSwitchWindowsMenu?.(switchBtn));

      viewportEl.addEventListener("mousedown", (ev) => {
        if (ev.button !== 0 || ev.target?.closest?.(".board-node") || ev.target?.closest?.(".board-connector")) return;
        selectNode(null);
        pendingConnect = null;
        if (spacePressed || ev.target === viewportEl || ev.target === worldEl) activeDrag = { kind: "pan", startX: ev.clientX || 0, startY: ev.clientY || 0, origPanX: state.viewport.panX, origPanY: state.viewport.panY };
      });
      viewportEl.addEventListener("wheel", (ev) => {
        ev.preventDefault?.();
        if (ev.ctrlKey || ev.metaKey) stepZoom(ev.deltaY < 0 ? 1 : -1);
        else { state.viewport.panX = round2(clamp(state.viewport.panX - (ev.deltaX || 0), MIN_COORD, MAX_COORD)); state.viewport.panY = round2(clamp(state.viewport.panY - (ev.deltaY || 0), MIN_COORD, MAX_COORD)); applyViewportTransform({ syncHost: false }); }
      });

      doc.addEventListener("mousemove", onDocMouseMove);
      doc.addEventListener("mouseup", onDocMouseUp);
      doc.addEventListener("keyup", (ev) => { if (ev.key === " ") spacePressed = false; });
      renderAll();
      return true;
    }

    function closeChartDialog() { editingChartId = null; kit ? kit.closeDialog("board-chart-dialog") : $("board-chart-dialog")?.close?.(); }
    function clearBoardTransient(commitDrag) {
      if (activeDrag) { if (commitDrag) onDocMouseUp(); else activeDrag = null; }
      closeChartDialog();
      activeDrag = null; pendingConnect = null; spacePressed = false; mode = "select";
      for (const [id, m] of [["btn-board-select", "select"], ["btn-board-connect-ortho", "connect-ortho"], ["btn-board-connect-curved", "connect-curved"]]) {
        const btn = $(id); if (btn) { btn.setAttribute("aria-pressed", String(mode === m)); btn.classList.toggle("active", mode === m); }
      }
      selectedNodeIds.clear(); selectedNodeId = null; selectedConnectorId = null;
    }
    function leaveModule() { clearBoardTransient(true); renderAll(); }
    const styleHooks = {
      getMutableState: () => state,
      getViewportEl: () => viewportEl,
      applyViewportTransform,
      notify,
      nextId,
      recordUndo: () => deps.recordUndo?.(),
      noteActivity: () => deps.noteActivity?.(),
      renderAll,
      renderStyle,
      getSelection: () => ({
        node: selectedNodeId ? state.nodes.find((n) => n.id === selectedNodeId) || null : null,
        nodeIds: Array.from(selectedNodeIds),
        connector: selectedConnectorId ? state.connectors.find((c) => c.id === selectedConnectorId) || null : null,
      }),
      setSelection: (nodeIds, connId) => {
        selectedNodeIds.clear();
        for (const nid of nodeIds || []) selectedNodeIds.add(nid);
        selectedNodeId = nodeIds?.length ? nodeIds[nodeIds.length - 1] : null;
        selectedConnectorId = connId || null;
        renderAll();
      },
    };
    host.__CONSORSOFFICE_BOARD_STYLE_BAR__?.registerHooks?.(styleHooks);

    function handleKeydown(ev) {
      if (ev.defaultPrevented) return false;
      if (deps.getActiveModule && deps.getActiveModule() !== "BOARD") return false;
      if (ev.key === " ") spacePressed = ev.type !== "keyup";
      if (doc.querySelector("dialog[open]")) return false;
      const t = ev.target || doc.activeElement, tag = String(t?.tagName || "").toUpperCase();
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || t?.isContentEditable || t?.closest?.('[contenteditable="true"],[contenteditable="plaintext-only"],[contenteditable=""]')) return false;
      if (host.__CONSORSOFFICE_BOARD_STYLE_BAR__?.handleKeydown?.(ev, doc)) return true;
      if (ev.key === "Escape") { pendingConnect = null; setMode("select"); selectNode(null); return true; }
      if ((ev.key === "Delete" || ev.key === "Backspace") && deleteSelected()) { ev.preventDefault?.(); return true; }
      return false;
    }

    const getState = () => ({ nodes: state.nodes.map((n) => ({ ...n })), connectors: state.connectors.map((c) => ({ ...c })), viewport: { ...state.viewport } });

    function resolveSharedBoardImages(nextState) {
      if (!isPlainObj(nextState) || !Array.isArray(nextState.nodes)) return nextState;
      const images = isPlainObj(nextState.images) ? nextState.images : null;
      if (!images || !utils) return nextState;
      const nodes = nextState.nodes.map((node) => {
        if (!isPlainObj(node) || node.kind !== "image" || !node.imageId) return node;
        if (utils.getDocImage?.(node.imageId)) return node;
        const entry = Object.hasOwn(images, node.imageId) ? images[node.imageId] : null;
        if (!isPlainObj(entry) || typeof entry.base64 !== "string" || entry.base64.length === 0) return node;
        const bytes = utils.base64ToBytes(entry.base64);
        if (!bytes || bytes.length === 0 || bytes.length > MAX_SINGLE_IMAGE_BYTES) throw new Error("유효하지 않거나 용량 한도를 초과한 그림입니다.");
        const header = parseImageHeader(bytes);
        if (!header) throw new Error("지원하지 않거나 손상된 그림 파일입니다.");
        if (utils.imageAreaProblem?.(header)) throw new Error(utils.imageAreaProblem(header) + ".");
        const sig = `${header.format}:${bytes.length}:${entry.base64.slice(0, 64)}:${entry.base64.slice(-64)}`;
        let localId = remoteImageBySig.get(sig);
        if (!localId || !utils.getDocImage?.(localId)) {
          localId = utils.registerDocImage(entry.base64, header.format);
          remoteImageBySig.set(sig, localId);
        }
        return { ...node, imageId: localId, mime: header.format === "jpg" ? "image/jpeg" : "image/png" };
      });
      return { ...nextState, nodes };
    }

    function replaceState(nextState, options = {}) {
      const prepared = resolveSharedBoardImages(nextState);
      const next = normalizeBoardState(prepared, false);
      state.nodes = next.nodes; state.connectors = next.connectors;
      if (options?.preserveViewport !== true) state.viewport = next.viewport;
      clearBoardTransient(false);
      renderAll();
      if (next.dropped > 0) notify("복원하지 못한 항목 " + next.dropped + "개를 건너뛰었습니다.");
      return { dropped: next.dropped };
    }

    // Applies a remote shared-buffer update (PD-1139) with strict validation while preserving this
    // window's own canvas pan/zoom (`viewport`), active selection (filtered to live IDs), and tool mode.
    function applyRemoteState(nextState) {
      let next;
      try {
        const prepared = resolveSharedBoardImages(nextState);
        next = normalizeBoardState(prepared, true);
      } catch {
        return { ok: false };
      }
      state.nodes = next.nodes;
      state.connectors = next.connectors;
      const liveNodeIds = new Set(state.nodes.map((n) => n.id));
      const liveConnIds = new Set(state.connectors.map((c) => c.id));
      for (const nid of Array.from(selectedNodeIds)) {
        if (!liveNodeIds.has(nid)) selectedNodeIds.delete(nid);
      }
      if (selectedNodeId && !liveNodeIds.has(selectedNodeId)) {
        selectedNodeId = Array.from(selectedNodeIds).pop() || null;
      }
      if (selectedConnectorId && !liveConnIds.has(selectedConnectorId)) {
        selectedConnectorId = null;
      }
      if (pendingConnect && !liveNodeIds.has(pendingConnect.fromId)) pendingConnect = null;
      renderNodes();
      renderConnectors();
      styleBar?.sync?.();
      if ($("board-analysis-dialog")?.open) renderAnalysisDialog();
      deps.onStateChange?.(getState());
      return { ok: true };
    }

    const getConnectorRoute = (id) => routeCache.get(id) || (state.connectors.find((c) => c.id === id) ? router?.routeConnector(state.connectors.find((c) => c.id === id), nodeMap(), state.nodes) : null);

    if (root) mount(root);
    const api = {
      mount, getState, replaceState, applyRemoteState, leaveModule, addNode, addConnector, selectNode, selectConnector, deleteSelected,
      bringToFront: () => reorderSelected(true), sendToBack: () => reorderSelected(false),
      insertPictureFromBytes, setZoom, stepZoom, fitAll, setMode, centerOnItem: (k, id) => host.__CONSORSOFFICE_BOARD_STYLE_BAR__?.centerOnItem?.(styleHooks, k, id),
      analyze: () => router?.analyzeBoard(state), openAnalysisDialog, openChartDialog, getConnectorRoute,
      buildPrintPage, toSlideDeckPdfPayload, exportPdf, handleKeydown, render: renderAll, _styleHooks: styleHooks,
    };
    host.__CONSORSOFFICE_BOARD_STUDIO__ = api;
    return api;
  }

  host.__CONSORSOFFICE_CREATE_BOARD_STUDIO__ = createBoardStudio;
  host.__CONSORSOFFICE_BOARD_CODEC__ = { SHAPE_LABELS, CHART_LABELS, createInitialBoardState, normalizeBoardNode, normalizeBoardState };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
