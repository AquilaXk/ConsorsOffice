(function (host) {
  "use strict";

  // Floating object & note normalizers shared by `sheet-layout.js` (charts, pictures, notes).
  const MAX_CHARTS_PER_SHEET = 64;
  const MAX_CHART_SERIES = 32;
  const MAX_IMAGES_PER_SHEET = 64;
  const MAX_IMAGES_WORKBOOK = 256;
  const MAX_SHAPES_PER_SHEET = 64;
  const MAX_SHAPES_WORKBOOK = 256;
  const MAX_SHAPE_TEXT_BYTES = 8192;
  const MAX_SHAPE_OMML_BYTES = 32768;
  // UTF-8 byte length without a TextEncoder buffer; a lone surrogate counts as three bytes like TextEncoder.
  function utf8ByteLength(text) {
    const s = String(text);
    let bytes = 0;
    for (let i = 0; i < s.length; i += 1) {
      const code = s.charCodeAt(i);
      if (code < 0x80) {
        bytes += 1;
      } else if (code < 0x800) {
        bytes += 2;
      } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < s.length) {
        const trail = s.charCodeAt(i + 1);
        if (trail >= 0xdc00 && trail <= 0xdfff) {
          bytes += 4;
          i += 1;
        } else {
          bytes += 3;
        }
      } else {
        bytes += 3;
      }
    }
    return bytes;
  }
  const MAX_OBJECT_ARRANGE_ENTRIES = 256;
  const MAX_OBJECT_GROUPS_PER_SHEET = 64;
  const MAX_OBJECT_GROUP_MEMBERS = 64;
  const MAX_OBJECT_GROUP_DEPTH = 8;
  const MAX_OBJECT_ID_BYTES = 256;
  const SHAPE_KINDS = Object.freeze(["rect", "roundRect", "ellipse", "triangle", "diamond", "rightArrow", "callout", "textBox"]);
  const SHAPE_KIND_SET = new Set(SHAPE_KINDS);
  const MAX_SINGLE_IMAGE_BYTES = 32 * 1024 * 1024;
  const MAX_TOTAL_IMAGE_BYTES = 128 * 1024 * 1024;
  const MAX_NOTES_PER_SHEET = 4096;
  const MAX_NOTES_WORKBOOK = 16384;
  const MAX_NOTE_AUTHOR_BYTES = 256;
  const MAX_NOTE_TEXT_BYTES = 32768;
  const EMU_PER_PX = 9525;
  const DEFAULT_COL_PX = host.__CONSORSOFFICE_SHEET_UTILS__?.GRID_METRICS?.DEFAULT_COL_W ?? 72;
  const DEFAULT_ROW_PX = host.__CONSORSOFFICE_SHEET_UTILS__?.GRID_METRICS?.ROW_H ?? 22;

  const CHART_TYPES = Object.freeze(["column", "bar", "line", "pie", "scatter", "doughnut", "radar", "bubble", "stock", "combo"]);
  const CHART_LEGENDS = Object.freeze(["right", "bottom", "top", "none", "left"]);
  const CHART_TYPE_SET = new Set(CHART_TYPES);
  const CHART_LEGEND_SET = new Set(CHART_LEGENDS);

  function refOf(r, c) {
    return host.__CONSORSOFFICE_SHEET_GRID_UTILS__.refOf(r, c);
  }

  function parseRef1(refText) {
    const gridParse = host.__CONSORSOFFICE_SHEET_GRID_UTILS__?.parseRef;
    if (gridParse) return gridParse(refText);
    const p = host.__CONSORSOFFICE_SHEET_RULES__?.parseCell(refText);
    return p ? { row: p.row + 1, col: p.col + 1 } : null;
  }

  // What an anchor does when the rows and columns under it change: `twoCell` (moves and sizes with them, the default),
  // `oneCell` (moves, keeps its size) or `absolute` (stays). Any other value is `twoCell`.
  const editAsOf = (v) => (v === "oneCell" || v === "absolute" ? v : "twoCell");

  // The offsets of the two corners inside their cells, in EMU.
  function emuOffsets(a) {
    const emu = (v) => Math.max(0, Math.min(0x7fffffff, Math.round(Number(v) || 0)));
    return { colOffEmu: emu(a.colOffEmu), rowOffEmu: emu(a.rowOffEmu), toColOffEmu: emu(a.toColOffEmu), toRowOffEmu: emu(a.toRowOffEmu) };
  }

  function trimUtf8(str, maxBytes) {
    const s = String(str ?? "");
    if (s.length * 3 <= maxBytes) return s;
    if (utf8ByteLength(s) <= maxBytes) return s;
    let out = "";
    let used = 0;
    for (const ch of s) {
      const b = utf8ByteLength(ch);
      if (used + b > maxBytes) break;
      out += ch;
      used += b;
    }
    return out;
  }

  // The 22 px row and 72 px column fallbacks of the anchor readers below only stand in for a value a malformed anchor lacks (PD-299, PD-528).
  function normalizeChartAnchor(raw) {
    const a = raw && typeof raw === "object" ? raw : {};
    const fcNum = Number(a.fromCol);
    const frNum = Number(a.fromRow);
    const fromCol = Math.max(0, Math.min(16383, Number.isFinite(fcNum) ? Math.trunc(fcNum) : 4));
    const fromRow = Math.max(0, Math.min(1048575, Number.isFinite(frNum) ? Math.trunc(frNum) : 1));
    const tcNum = Number(a.toCol);
    const trNum = Number(a.toRow);
    const toCol = Math.max(fromCol, Math.min(16383, Number.isFinite(tcNum) ? Math.trunc(tcNum) : fromCol + 6));
    const toRow = Math.max(fromRow, Math.min(1048575, Number.isFinite(trNum) ? Math.trunc(trNum) : fromRow + 11));
    const leftNum = Number(a.left);
    const topNum = Number(a.top);
    const left = Math.max(0, Math.min(50000000, Math.round(Number.isFinite(leftNum) ? leftNum : fromCol * DEFAULT_COL_PX)));
    const top = Math.max(0, Math.min(50000000, Math.round(Number.isFinite(topNum) ? topNum : fromRow * DEFAULT_ROW_PX)));
    // A size from the engine is kept as it is: the lower limits of a chart a user drags apply to the drag only.
    const width = Math.max(1, Math.min(8192, Math.round(Number(a.width) || 420)));
    const height = Math.max(1, Math.min(8192, Math.round(Number(a.height) || 260)));
    return { fromCol, fromRow, ...emuOffsets(a), toCol, toRow, left, top, width, height, editAs: editAsOf(a.editAs) };
  }

  function chartsFromJson(rawList) {
    if (rawList === undefined || rawList === null) return [];
    if (!Array.isArray(rawList)) throw new Error("차트 목록 형식이 올바르지 않습니다.");
    if (rawList.length > MAX_CHARTS_PER_SHEET) {
      throw new Error("시트당 차트 수 한도(" + MAX_CHARTS_PER_SHEET + "개)를 초과했습니다.");
    }
    return rawList.map((item, idx) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("차트 항목이 올바르지 않습니다.");
      const chartType = String(item.chartType || "");
      if (!CHART_TYPE_SET.has(chartType)) {
        throw new Error("지원하지 않는 차트 종류입니다: " + chartType);
      }
      let series;
      if (item.series !== undefined && item.series !== null) {
        if (!Array.isArray(item.series)) throw new Error("차트 계열 형식이 올바르지 않습니다.");
        if (item.series.length > MAX_CHART_SERIES) {
          throw new Error("차트 계열 수 한도(" + MAX_CHART_SERIES + "개)를 초과했습니다.");
        }
        series = item.series.map((s) => {
          if (!s || typeof s !== "object") throw new Error("차트 계열 항목이 올바르지 않습니다.");
          const out = {};
          if (typeof s.name === "string") out.name = trimUtf8(s.name, 512);
          if (typeof s.nameRef === "string" && s.nameRef.trim()) out.nameRef = trimUtf8(s.nameRef.trim(), 512);
          if (typeof s.categoriesRef === "string" && s.categoriesRef.trim()) out.categoriesRef = trimUtf8(s.categoriesRef.trim(), 512);
          if (typeof s.valuesRef === "string" && s.valuesRef.trim()) out.valuesRef = trimUtf8(s.valuesRef.trim(), 512);
          return out;
        });
      }
      const chartId = trimUtf8(item.id || "chart-" + (idx + 1), 128);
      if (!chartId.trim()) throw new Error("차트 id가 비어 있습니다.");
      const out = {
        id: chartId,
        chartType,
        title: trimUtf8(item.title ?? "", 512),
        dataRange: trimUtf8(String(item.dataRange ?? "").trim(), 512),
        switchRowCol: item.switchRowCol === true,
        legend: CHART_LEGEND_SET.has(item.legend) ? item.legend : "right",
        anchor: normalizeChartAnchor(item.anchor),
      };
      if (typeof item.pivotSource === "string" && item.pivotSource.trim()) {
        out.pivotSource = trimUtf8(item.pivotSource.trim(), 512);
      }
      if (typeof item.alt === "string" && item.alt.trim()) {
        const clean = item.alt.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim();
        if (clean) out.alt = trimUtf8(clean, 1024);
      }
      if (series && series.length > 0) out.series = series;
      return host.__CONSORSOFFICE_SHEET_CHART_FORMAT__ ? host.__CONSORSOFFICE_SHEET_CHART_FORMAT__.copyFormat(item, out, { strict: false }) : out;
    });
  }

  const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52];
  const u32be = (u8, at) => (((u8[at] << 24) >>> 0) + (u8[at + 1] << 16) + (u8[at + 2] << 8) + u8[at + 3]) >>> 0;

  function parseImageHeader(u8) {
    if (u8.length >= 24 && PNG_SIG.every((b, i) => u8[i] === b)) {
      const widthPx = u32be(u8, 16), heightPx = u32be(u8, 20);
      return widthPx >= 1 && widthPx <= 65535 && heightPx >= 1 && heightPx <= 65535 ? { format: "png", widthPx, heightPx } : null;
    }
    if (u8.length < 4 || u8[0] !== 0xff || u8[1] !== 0xd8 || u8[2] !== 0xff) return null;
    for (let pos = 2; pos < u8.length;) {
      while (pos < u8.length && u8[pos] === 0xff) pos += 1;
      if (pos >= u8.length) return null;
      const m = u8[pos++];
      if (m === 0xd9 || m === 0xda) return null;
      if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) continue;
      if (pos + 2 > u8.length) return null;
      const len = (u8[pos] << 8) | u8[pos + 1];
      if (len < 2 || pos + len > u8.length) return null;
      if (m === 0xc0 || m === 0xc1 || m === 0xc2) {
        if (len < 7) return null;
        const heightPx = (u8[pos + 3] << 8) | u8[pos + 4], widthPx = (u8[pos + 5] << 8) | u8[pos + 6];
        return widthPx >= 1 && heightPx >= 1 ? { format: "jpg", widthPx, heightPx } : null;
      }
      pos += len;
    }
    return null;
  }

  function normalizeImageAnchor(raw, fallbackW, fallbackH) {
    const a = raw && typeof raw === "object" ? raw : {};
    const fromCol = Math.max(0, Math.min(16383, Number.isFinite(Number(a.fromCol)) ? Math.trunc(Number(a.fromCol)) : 0));
    const fromRow = Math.max(0, Math.min(1048575, Number.isFinite(Number(a.fromRow)) ? Math.trunc(Number(a.fromRow)) : 0));
    const colOffEmu = Math.max(0, Math.min(0x7fffffff, Math.round(Number(a.colOffEmu) || 0)));
    const rowOffEmu = Math.max(0, Math.min(0x7fffffff, Math.round(Number(a.rowOffEmu) || 0)));
    const widthPx = Math.max(1, Math.min(8192, Math.round(Number(a.widthPx ?? a.width) || fallbackW || 240)));
    const heightPx = Math.max(1, Math.min(8192, Math.round(Number(a.heightPx ?? a.height) || fallbackH || 160)));
    const leftRaw = a.leftPx !== undefined ? Number(a.leftPx) : Number(a.left);
    const topRaw = a.topPx !== undefined ? Number(a.topPx) : Number(a.top);
    const leftPx = Math.max(0, Math.min(50000000, Math.round(Number.isFinite(leftRaw) ? leftRaw : fromCol * DEFAULT_COL_PX + Math.round(colOffEmu / EMU_PER_PX))));
    const topPx = Math.max(0, Math.min(50000000, Math.round(Number.isFinite(topRaw) ? topRaw : fromRow * DEFAULT_ROW_PX + Math.round(rowOffEmu / EMU_PER_PX))));
    const toCol = Math.max(fromCol, Math.min(16383, Number.isFinite(Number(a.toCol)) ? Math.trunc(Number(a.toCol)) : Math.min(16383, Math.floor((leftPx + widthPx) / DEFAULT_COL_PX))));
    const toRow = Math.max(fromRow, Math.min(1048575, Number.isFinite(Number(a.toRow)) ? Math.trunc(Number(a.toRow)) : Math.min(1048575, Math.floor((topPx + heightPx) / DEFAULT_ROW_PX))));
    const toColOffEmu = Math.max(0, Math.min(0x7fffffff, Math.round(Number(a.toColOffEmu) || 0)));
    const toRowOffEmu = Math.max(0, Math.min(0x7fffffff, Math.round(Number(a.toRowOffEmu) || 0)));
    return { fromCol, fromRow, colOffEmu, rowOffEmu, toCol, toRow, toColOffEmu, toRowOffEmu, leftPx, topPx, widthPx, heightPx, editAs: editAsOf(a.editAs) };
  }

  function imagesFromJson(rawList) {
    if (rawList === undefined || rawList === null) return [];
    if (!Array.isArray(rawList)) throw new Error("그림 목록 형식이 올바르지 않습니다.");
    if (rawList.length > MAX_IMAGES_PER_SHEET) throw new Error("시트당 그림 수 한도(" + MAX_IMAGES_PER_SHEET + "개)를 초과했습니다.");
    const utils = host.__CONSORSOFFICE_SHEET_UTILS__;
    const seenImageIds = new Set();
    return rawList.map((item, idx) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("그림 항목이 올바르지 않습니다.");
      let mime = item.mime === "image/jpeg" || item.mime === "image/jpg" ? "image/jpeg" : item.mime === "image/png" || (!item.mime && item.imageId) ? "image/png" : null;
      if (!mime) throw new Error("지원하지 않는 그림 형식입니다: " + String(item.mime || ""));
      let imageId = typeof item.imageId === "string" && item.imageId ? item.imageId : "";
      let naturalWidthPx = Math.max(1, Math.round(Number(item.naturalWidthPx) || 0));
      let naturalHeightPx = Math.max(1, Math.round(Number(item.naturalHeightPx) || 0));
      if (typeof item.data === "string" && item.data.length > 0) {
        const u8 = utils.base64ToBytes(item.data);
        if (u8.length === 0 || u8.length > MAX_SINGLE_IMAGE_BYTES) throw new Error("그림 크기가 허용 범위를 벗어났습니다.");
        const hdr = parseImageHeader(u8);
        if (!hdr) throw new Error("손상되었거나 지원하지 않는 그림 데이터입니다.");
        const areaErr = utils.imageAreaProblem?.(hdr) || "";
        if (areaErr) throw new Error(areaErr);
        mime = hdr.format === "jpg" ? "image/jpeg" : "image/png";
        imageId = utils.registerDocImage(item.data, hdr.format);
        naturalWidthPx = hdr.widthPx;
        naturalHeightPx = hdr.heightPx;
      } else if (!imageId) {
        throw new Error("그림 데이터가 비어 있습니다.");
      } else {
        if (!Number(item.naturalWidthPx)) naturalWidthPx = Math.max(1, Math.round(Number(item.anchor?.widthPx) || 240));
        if (!Number(item.naturalHeightPx)) naturalHeightPx = Math.max(1, Math.round(Number(item.anchor?.heightPx) || 160));
      }
      const alt = typeof item.alt === "string" ? trimUtf8(item.alt.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim(), 1024) : "";
      const imageCardId = trimUtf8(item.id || "pic-" + (idx + 1), 128);
      if (!imageCardId.trim()) throw new Error("그림 id가 비어 있습니다.");
      if (seenImageIds.has(imageCardId)) throw new Error("중복된 그림 id입니다: " + imageCardId);
      seenImageIds.add(imageCardId);
      return {
        id: imageCardId,
        name: trimUtf8(item.name || "그림 " + (idx + 1), 256),
        alt,
        mime,
        imageId,
        naturalWidthPx,
        naturalHeightPx,
        anchor: normalizeImageAnchor(item.anchor, naturalWidthPx, naturalHeightPx),
      };
    });
  }

  function notesFromJson(rawList) {
    if (rawList === undefined || rawList === null) return [];
    if (!Array.isArray(rawList)) throw new Error("셀 메모 목록 형식이 올바르지 않습니다.");
    if (rawList.length > MAX_NOTES_PER_SHEET) throw new Error("시트당 셀 메모 수 한도(" + MAX_NOTES_PER_SHEET + "개)를 초과했습니다.");
    const byRef = new Map();
    for (const item of rawList) {
      if (!item || typeof item !== "object") throw new Error("셀 메모 항목이 올바르지 않습니다.");
      const p = parseRef1(String(item.ref ?? "").trim());
      if (!p) throw new Error("유효하지 않은 셀 메모 참조입니다: " + String(item.ref ?? ""));
      const author = String(item.author ?? "");
      const text = String(item.text ?? "");
      if (utf8ByteLength(author) > MAX_NOTE_AUTHOR_BYTES) throw new Error("메모 작성자 길이가 256바이트 한도를 초과했습니다.");
      if (utf8ByteLength(text) > MAX_NOTE_TEXT_BYTES) throw new Error("메모 본문 길이가 32768바이트 한도를 초과했습니다.");
      const normRef = refOf(p.row, p.col);
      byRef.set(normRef, { ref: normRef, author, text, visible: item.visible === true });
    }
    return [...byRef.values()];
  }

  const HEX6_RE = /^#?[0-9a-f]{6}$/i;
  const SHAPE_ANCHOR_LIMITS = Object.freeze({
    fromCol: [0, 16383], fromRow: [0, 1048575], toCol: [0, 16383], toRow: [0, 1048575],
    colOffEmu: [0, 0x7fffffff], rowOffEmu: [0, 0x7fffffff], toColOffEmu: [0, 0x7fffffff], toRowOffEmu: [0, 0x7fffffff],
    leftPx: [0, 50000000], topPx: [0, 50000000], left: [0, 50000000], top: [0, 50000000],
    widthPx: [1, 8192], heightPx: [1, 8192], width: [1, 8192], height: [1, 8192],
  });

  function normalizeShapeColor(val, fallback) {
    if (val === "none" || val === null) return "none";
    const s = String(val ?? "").trim();
    if (!s) return fallback;
    if (s.toLowerCase() === "none") return "none";
    return /^#[0-9a-f]{6}$/i.test(s) ? s.toUpperCase() : fallback;
  }

  function normalizeDeg360(raw) {
    const n = Number(raw);
    if (!Number.isFinite(n)) return 0;
    const deg = Math.round(n) % 360;
    return deg < 0 ? deg + 360 : deg;
  }

  function normalizeGradient(raw) {
    if (!raw || typeof raw !== "object") return null;
    const from = normalizeShapeColor(raw.from, "");
    const to = normalizeShapeColor(raw.to, "");
    if (!from || from === "none" || !to || to === "none") return null;
    return { from, to, angleDeg: normalizeDeg360(raw.angleDeg) };
  }

  function parseHexColor(raw, label, fallback) {
    if (raw === undefined) return fallback;
    if (raw === null) return "none";
    if (typeof raw !== "string") throw new Error(label + " 값이 문자열이어야 합니다.");
    const s = raw.trim();
    if (!s || s.toLowerCase() === "none") return "none";
    if (!HEX6_RE.test(s)) throw new Error(label + " 색상 형식이 올바르지 않습니다.");
    return "#" + s.replace(/^#/, "").toUpperCase();
  }

  function parseShapeNumber(v, label) {
    if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(label + " 값이 유한한 숫자여야 합니다.");
    return v;
  }

  function parseShapeDegrees(raw, label) {
    if (raw === undefined || raw === null) return 0;
    const n = Math.round(parseShapeNumber(raw, label));
    if (n < 0 || n >= 360) throw new Error(label + " 값이 허용 범위(0..360)를 벗어났습니다.");
    return n;
  }

  function parseShapeBool(raw, label) {
    if (raw === undefined || raw === null) return false;
    if (typeof raw !== "boolean") throw new Error(label + " 값이 불리언이어야 합니다.");
    return raw;
  }

  function parseShapeGradient(raw) {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("도형 그라데이션 값이 객체여야 합니다.");
    const from = parseHexColor(raw.from, "도형 그라데이션 시작 색", "none");
    const to = parseHexColor(raw.to, "도형 그라데이션 끝 색", "none");
    if (from === "none" || to === "none") throw new Error("도형 그라데이션 색이 필요합니다.");
    return { from, to, angleDeg: parseShapeDegrees(raw.angleDeg, "도형 그라데이션 각도") };
  }

  function validateShapeAnchor(raw) {
    if (raw === undefined || raw === null) return;
    if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("도형 anchor 형식이 올바르지 않습니다.");
    for (const [key, [lo, hi]] of Object.entries(SHAPE_ANCHOR_LIMITS)) {
      const v = raw[key];
      if (v === undefined || v === null) continue;
      if (typeof v !== "number" || !Number.isFinite(v) || !Number.isInteger(v) || v < lo || v > hi) {
        throw new Error("도형 anchor." + key + " 값이 유효하지 않습니다.");
      }
    }
  }

  function shapesFromJson(rawList) {
    if (rawList === undefined || rawList === null) return [];
    if (!Array.isArray(rawList)) throw new Error("도형 목록 형식이 올바르지 않습니다.");
    if (rawList.length > MAX_SHAPES_PER_SHEET) {
      throw new Error("시트당 도형 수 한도(" + MAX_SHAPES_PER_SHEET + "개)를 초과했습니다.");
    }
    const seen = new Set();
    return rawList.map((item, idx) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("도형 항목이 올바르지 않습니다.");
      const idRaw = item.id === undefined || item.id === null ? "" : item.id;
      if (typeof idRaw !== "string") throw new Error("도형 id가 문자열이어야 합니다.");
      const id = idRaw === "" ? "shape-" + (idx + 1) : idRaw.trim();
      if (!id) throw new Error("도형 id가 비어 있습니다.");
      if (id !== idRaw && idRaw !== "") throw new Error("도형 id 앞뒤에 공백이 있습니다.");
      if (utf8ByteLength(id) > 128) throw new Error("도형 id 길이가 허용 상한을 초과했습니다.");
      if (seen.has(id)) throw new Error("중복된 도형 id입니다: " + id);
      seen.add(id);
      const kindRaw = item.kind === undefined || item.kind === null ? "rect" : item.kind;
      if (typeof kindRaw !== "string" || !SHAPE_KIND_SET.has(kindRaw)) {
        throw new Error("지원하지 않는 도형 종류입니다: " + String(kindRaw));
      }
      const kind = kindRaw;
      const isTb = kind === "textBox";
      const nameRaw = item.name === undefined || item.name === null ? "" : item.name;
      if (typeof nameRaw !== "string") throw new Error("도형 이름이 문자열이어야 합니다.");
      if (utf8ByteLength(nameRaw) > 256) throw new Error("도형 이름 길이가 허용 상한을 초과했습니다.");
      const name = nameRaw || (isTb ? "텍스트 상자 " : "도형 ") + (idx + 1);
      const textRaw = item.text === undefined || item.text === null ? "" : item.text;
      if (typeof textRaw !== "string") throw new Error("도형 텍스트가 문자열이어야 합니다.");
      if (utf8ByteLength(textRaw) > MAX_SHAPE_TEXT_BYTES) throw new Error("도형 텍스트 길이가 허용 상한을 초과했습니다.");
      const fill = parseHexColor(item.fill, "도형 fill", isTb ? "#FFFFFF" : "#D9E1F2");
      const gradient = parseShapeGradient(item.gradient);
      const stroke = parseHexColor(item.stroke, "도형 stroke", "#4472C4");
      const swRaw = item.strokeWidthPt === undefined || item.strokeWidthPt === null
        ? (stroke === "none" ? 0 : 1.25)
        : parseShapeNumber(item.strokeWidthPt, "도형 선 두께");
      if (swRaw < 0) throw new Error("도형 선 두께가 0 이상의 숫자여야 합니다.");
      const strokeWidthPt = Math.round(swRaw * 100) / 100;
      if (strokeWidthPt > 100) throw new Error("도형 선 두께가 허용 상한(100pt)을 초과했습니다.");
      const textColorParsed = parseHexColor(item.textColor, "도형 텍스트 색", "#1F2937");
      const textColor = textColorParsed === "none" ? "#1F2937" : textColorParsed;
      const fsRaw = item.fontSizePt === undefined || item.fontSizePt === null ? 11 : parseShapeNumber(item.fontSizePt, "도형 글꼴 크기");
      const fontSizePt = Math.round(fsRaw);
      if (fontSizePt < 6 || fontSizePt > 144) throw new Error("도형 글꼴 크기가 허용 범위(6..144pt)를 벗어났습니다.");
      validateShapeAnchor(item.anchor);
      const out = {
        id,
        name,
        kind,
        text: textRaw,
        fill,
        stroke,
        strokeWidthPt,
        textColor,
        fontSizePt,
        bold: parseShapeBool(item.bold, "도형 bold"),
        italic: parseShapeBool(item.italic, "도형 italic"),
        anchor: normalizeImageAnchor(item.anchor, isTb ? 200 : 180, isTb ? 76 : 96),
      };
      if (item.alt !== undefined && item.alt !== null) {
        if (typeof item.alt !== "string") throw new Error("도형 대체 텍스트가 문자열이어야 합니다.");
        if (utf8ByteLength(item.alt) > 1024) throw new Error("도형 대체 텍스트 길이가 허용 상한(1024바이트)을 초과했습니다.");
        const clean = item.alt.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim();
        if (clean) out.alt = clean;
      }
      if (gradient) out.gradient = gradient;
      const rot = parseShapeDegrees(item.rot, "도형 회전 각도");
      if (rot !== 0) out.rot = rot;
      if (parseShapeBool(item.flipH, "도형 flipH")) out.flipH = true;
      if (parseShapeBool(item.flipV, "도형 flipV")) out.flipV = true;
      if (parseShapeBool(item.hidden, "도형 hidden")) out.hidden = true;
      if (item.groupId !== undefined && item.groupId !== null) {
        if (typeof item.groupId !== "string") throw new Error("도형 groupId가 문자열이어야 합니다.");
        const gid = item.groupId.trim();
        if (gid) {
          if (utf8ByteLength(gid) > MAX_OBJECT_ID_BYTES) throw new Error("도형 groupId 길이가 허용 상한을 초과했습니다.");
          out.groupId = gid;
        }
      }
      if (item.mathOmml !== undefined && item.mathOmml !== null && item.mathOmml !== "") {
        const omml = validateMathOmml(item.mathOmml);
        out.mathOmml = omml;
      }
      return out;
    });
  }

  function validateMathOmml(raw) {
    if (typeof raw !== "string") throw new Error("수식 OMML 형식이 올바르지 않습니다.");
    const trimmed = raw.trim();
    const byteLen = utf8ByteLength(trimmed);
    if (!trimmed.startsWith("<m:oMath") || byteLen > MAX_SHAPE_OMML_BYTES) {
      throw new Error("수식 OMML 크기가 허용 상한을 초과했거나 형식이 올바르지 않습니다.");
    }
    const conv = host.__CONSORSOFFICE_DOC_MATH_CONVERT__;
    if (!conv || typeof conv.withinBounds !== "function" || !conv.withinBounds(trimmed)) {
      throw new Error("수식 OMML 구조가 허용 상한을 초과했습니다.");
    }
    return trimmed;
  }

  function backgroundFromJson(raw) {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("페이지 배경 형식이 올바르지 않습니다.");
    const utils = host.__CONSORSOFFICE_SHEET_UTILS__;
    let mime = raw.mime === "image/jpeg" || raw.mime === "image/jpg" ? "image/jpeg" : raw.mime === "image/png" || (!raw.mime && raw.imageId) ? "image/png" : null;
    if (!mime) throw new Error("지원하지 않는 배경 그림 형식입니다: " + String(raw.mime || ""));
    let imageId = typeof raw.imageId === "string" && raw.imageId ? raw.imageId : "";
    let widthPx = Math.max(1, Math.round(Number(raw.widthPx) || 0));
    let heightPx = Math.max(1, Math.round(Number(raw.heightPx) || 0));
    if (typeof raw.data === "string" && raw.data.length > 0) {
      const cleanB64 = raw.data.replace(/\s+/g, "");
      if (!cleanB64 || !/^[A-Za-z0-9+/]*={0,2}$/.test(cleanB64)) {
        throw new Error("배경 그림 Base64 데이터가 올바르지 않습니다.");
      }
      const u8 = utils.base64ToBytes(cleanB64);
      if (u8.length === 0 || u8.length > MAX_SINGLE_IMAGE_BYTES) throw new Error("배경 그림 크기가 허용 범위를 벗어났습니다.");
      const hdr = parseImageHeader(u8);
      if (!hdr) throw new Error("손상되었거나 지원하지 않는 배경 그림 데이터입니다.");
      const areaErr = utils.imageAreaProblem?.(hdr);
      if (areaErr) throw new Error(areaErr);
      mime = hdr.format === "jpg" ? "image/jpeg" : "image/png";
      imageId = utils.registerDocImage(cleanB64, hdr.format);
      widthPx = hdr.widthPx;
      heightPx = hdr.heightPx;
    } else if (!imageId) {
      throw new Error("배경 그림 데이터가 비어 있습니다.");
    }
    return { mime, imageId, widthPx: widthPx || 1, heightPx: heightPx || 1 };
  }

  function parseArrangeDegrees(raw, label) {
    if (raw === undefined || raw === null) return 0;
    if (typeof raw !== "number" || !Number.isFinite(raw)) throw new Error(label + " 값이 유한한 숫자여야 합니다.");
    const n = Math.round(raw);
    if (n < 0 || n >= 360) throw new Error(label + " 값이 허용 범위(0..360)를 벗어났습니다.");
    return n;
  }

  function parseArrangeBool(raw, label) {
    if (raw === undefined || raw === null) return false;
    if (typeof raw !== "boolean") throw new Error(label + " 값이 불리언이어야 합니다.");
    return raw;
  }

  function objectArrangeFromJson(raw) {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("개체 정렬 메타데이터 형식이 올바르지 않습니다.");
    const normIds = (list, label, cap) => {
      if (list === undefined || list === null) return [];
      if (!Array.isArray(list)) throw new Error(label + " 목록이 배열이어야 합니다.");
      if (list.length > cap) throw new Error(label + " 수가 허용 상한(" + cap + ")을 초과했습니다.");
      const seen = new Set();
      const out = [];
      for (const item of list) {
        if (typeof item !== "string") throw new Error(label + " 항목이 문자열이어야 합니다.");
        const id = item.trim();
        if (!id) throw new Error(label + " 항목이 비어 있습니다.");
        if (id !== item) throw new Error(label + " 항목 앞뒤에 공백이 있습니다.");
        if (utf8ByteLength(id) > MAX_OBJECT_ID_BYTES) throw new Error(label + " 항목 길이가 허용 상한(" + MAX_OBJECT_ID_BYTES + "바이트)을 초과했습니다.");
        if (seen.has(id)) throw new Error(label + " 항목이 중복되었습니다: " + id);
        seen.add(id);
        out.push(id);
      }
      return out;
    };
    const order = normIds(raw.order, "개체 순서", MAX_OBJECT_ARRANGE_ENTRIES);
    const hiddenIds = normIds(raw.hiddenIds, "숨김 개체", MAX_OBJECT_ARRANGE_ENTRIES);
    const transforms = Object.create(null);
    if (raw.transforms !== undefined && raw.transforms !== null) {
      if (typeof raw.transforms !== "object" || Array.isArray(raw.transforms)) {
        throw new Error("개체 변형 형식이 올바르지 않습니다.");
      }
      const keys = Object.keys(raw.transforms);
      if (keys.length > MAX_OBJECT_ARRANGE_ENTRIES) {
        throw new Error("개체 변형 수가 허용 상한(" + MAX_OBJECT_ARRANGE_ENTRIES + ")을 초과했습니다.");
      }
      const seenKeys = new Set();
      for (const k of keys) {
        const trimmedKey = k.trim();
        if (!trimmedKey) throw new Error("개체 변형 id가 비어 있습니다.");
        if (trimmedKey !== k) throw new Error("개체 변형 id 앞뒤에 공백이 있습니다.");
        if (utf8ByteLength(trimmedKey) > MAX_OBJECT_ID_BYTES) throw new Error("개체 변형 id 길이가 허용 상한(" + MAX_OBJECT_ID_BYTES + "바이트)을 초과했습니다.");
        if (seenKeys.has(trimmedKey)) throw new Error("개체 변형 id가 중복되었습니다: " + trimmedKey);
        seenKeys.add(trimmedKey);
        const tf = Object.prototype.hasOwnProperty.call(raw.transforms, k) ? raw.transforms[k] : null;
        if (!tf || typeof tf !== "object" || Array.isArray(tf)) throw new Error("개체 변형 항목이 올바르지 않습니다.");
        const rot = parseArrangeDegrees(tf.rot, "개체 회전 각도");
        const flipH = parseArrangeBool(tf.flipH, "개체 flipH");
        const flipV = parseArrangeBool(tf.flipV, "개체 flipV");
        if (rot !== 0 || flipH || flipV) {
          transforms[trimmedKey] = { rot, flipH, flipV };
        }
      }
    }
    const groups = [];
    if (raw.groups !== undefined && raw.groups !== null) {
      if (!Array.isArray(raw.groups)) throw new Error("개체 그룹 형식이 올바르지 않습니다.");
      if (raw.groups.length > MAX_OBJECT_GROUPS_PER_SHEET) {
        throw new Error("개체 그룹 수가 허용 상한(" + MAX_OBJECT_GROUPS_PER_SHEET + ")을 초과했습니다.");
      }
      const byId = new Map();
      const owner = new Map();
      for (const g of raw.groups) {
        if (!g || typeof g !== "object" || Array.isArray(g) || typeof g.id !== "string" || !g.id.trim()) {
          throw new Error("개체 그룹 항목이 올바르지 않습니다.");
        }
        if (g.id.trim() !== g.id) throw new Error("개체 그룹 id 앞뒤에 공백이 있습니다.");
        const id = g.id.trim();
        if (utf8ByteLength(id) > MAX_OBJECT_ID_BYTES) throw new Error("개체 그룹 id 길이가 허용 상한(" + MAX_OBJECT_ID_BYTES + "바이트)을 초과했습니다.");
        if (byId.has(id)) throw new Error("중복된 개체 그룹 id입니다: " + id);
        const members = normIds(g.members, "개체 그룹 구성원", MAX_OBJECT_GROUP_MEMBERS);
        for (const m of members) {
          if (owner.has(m)) throw new Error("개체 '" + m + "'이 둘 이상의 그룹에 중복 소속되어 있습니다.");
          owner.set(m, id);
        }
        byId.set(id, members);
        groups.push({ id, members });
      }
      const checkDepth = (gid, visiting, depth) => {
        if (depth > MAX_OBJECT_GROUP_DEPTH) throw new Error("개체 그룹 중첩 깊이 한도(" + MAX_OBJECT_GROUP_DEPTH + ")를 초과했습니다.");
        if (visiting.has(gid)) throw new Error("개체 그룹에 순환 참조가 있습니다: " + gid);
        visiting.add(gid);
        for (const m of byId.get(gid) || []) {
          if (byId.has(m)) checkDepth(m, visiting, depth + 1);
        }
        visiting.delete(gid);
      };
      for (const g of groups) checkDepth(g.id, new Set(), 1);
    }
    if (!order.length && !hiddenIds.length && Object.keys(transforms).length === 0 && !groups.length) return null;
    const out = {};
    if (order.length) out.order = order;
    if (hiddenIds.length) out.hiddenIds = hiddenIds;
    if (Object.keys(transforms).length > 0) out.transforms = transforms;
    if (groups.length) out.groups = groups;
    return out;
  }

  /// Checks that object ids do not collide across kinds and that the arrangement metadata only names live objects and groups.
  /// Charts may share an id (a sheet keeps them by position), so chart ids are only checked against other kinds.
  function validateObjectReferences(layout) {
    const chartIds = new Set();
    for (const item of Array.isArray(layout?.charts) ? layout.charts : []) {
      const id = item?.id;
      if (typeof id !== "string" || !id) throw new Error("chart id가 비어 있습니다.");
      chartIds.add(id);
    }
    const objects = new Set(chartIds);
    for (const [kind, list] of [["image", layout?.images], ["shape", layout?.shapes]]) {
      const seen = new Set();
      for (const item of Array.isArray(list) ? list : []) {
        const id = item?.id;
        if (typeof id !== "string" || !id) throw new Error(kind + " id가 비어 있습니다.");
        if (objects.has(id) || seen.has(id)) throw new Error("중복된 개체 id입니다: " + id);
        seen.add(id);
        objects.add(id);
      }
    }
    const arrange = layout?.objectArrange || null;
    const groups = Array.isArray(arrange?.groups) ? arrange.groups : [];
    const groupIds = new Set();
    for (const g of groups) {
      if (objects.has(g.id)) throw new Error("개체 그룹 id가 개체 id와 겹칩니다: " + g.id);
      if (groupIds.has(g.id)) throw new Error("중복된 개체 그룹 id입니다: " + g.id);
      groupIds.add(g.id);
    }
    const known = new Set([...objects, ...groupIds]);
    for (const [label, list] of [["개체 순서", arrange?.order], ["숨김 개체", arrange?.hiddenIds]]) {
      for (const id of Array.isArray(list) ? list : []) {
        if (!known.has(id)) throw new Error(label + "가 없는 개체를 참조합니다: " + id);
      }
    }
    for (const id of Object.keys(arrange?.transforms || {})) {
      if (!known.has(id)) throw new Error("개체 변형이 없는 개체를 참조합니다: " + id);
    }
    for (const g of groups) {
      for (const m of g.members || []) {
        if (!known.has(m)) throw new Error("개체 그룹 '" + g.id + "'이 없는 구성원 '" + m + "'을 참조합니다.");
      }
    }
    for (const sh of Array.isArray(layout?.shapes) ? layout.shapes : []) {
      if (!sh.groupId) continue;
      if (!groupIds.has(sh.groupId)) throw new Error("도형 '" + sh.id + "'이 없는 그룹 '" + sh.groupId + "'을 참조합니다.");
      const group = groups.find((g) => g.id === sh.groupId);
      if (!group || !group.members.includes(sh.id)) throw new Error("도형 '" + sh.id + "'이 그룹 '" + sh.groupId + "'의 구성원이 아닙니다.");
    }
    return layout;
  }

  host.__CONSORSOFFICE_SHEET_LAYOUT_OBJECTS__ = {
    MAX_CHARTS_PER_SHEET, MAX_CHART_SERIES, MAX_IMAGES_PER_SHEET, MAX_IMAGES_WORKBOOK,
    MAX_SHAPES_PER_SHEET, MAX_SHAPES_WORKBOOK, MAX_SHAPE_TEXT_BYTES, MAX_SHAPE_OMML_BYTES, SHAPE_KINDS,
    MAX_OBJECT_ARRANGE_ENTRIES, MAX_OBJECT_GROUPS_PER_SHEET, MAX_OBJECT_GROUP_MEMBERS, MAX_OBJECT_GROUP_DEPTH,
    MAX_SINGLE_IMAGE_BYTES, MAX_TOTAL_IMAGE_BYTES, MAX_NOTES_PER_SHEET, MAX_NOTES_WORKBOOK,
    MAX_NOTE_AUTHOR_BYTES, MAX_NOTE_TEXT_BYTES, EMU_PER_PX, DEFAULT_COL_PX,
    CHART_TYPES, CHART_LEGENDS, editAsOf, emuOffsets, trimUtf8, parseRef1, normalizeDeg360, normalizeGradient,
    normalizeChartAnchor, chartsFromJson, parseImageHeader, normalizeImageAnchor, imagesFromJson, shapesFromJson, validateMathOmml, backgroundFromJson, objectArrangeFromJson, validateObjectReferences, notesFromJson,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
