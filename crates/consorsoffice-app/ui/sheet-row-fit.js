// Automatic worksheet row-height layout and W3C Unicode line-wrap measurement (PD-207, PD-278).
// Computes derived row heights in a single sparse pass over cell styles and cached Canvas metrics
// under hard measurement and virtual scroll height budgets, keeping user custom heights exact.
(function (host) {
  "use strict";

  const MAX_ROW_PX = 545; // 409 pt, the tallest row a spreadsheet file holds
  const FALLBACK_FONT_PX = 14.67; // Normal font (Malgun Gothic 11 pt) when `sheet-default-font.js` is absent
  const METRICS = host.__CONSORSOFFICE_FONT_METRICS_DATA__ || {};
  const lineMetricOf = METRICS.fontLineMetric || (() => METRICS.FALLBACK_LINE_METRIC ?? 1.2);
  const CACHE_LIMIT = 50000;
  const MIN_CELL_PX = 12; // a column narrower than this holds no text
  const CELL_INSET_PX = host.__CONSORSOFFICE_SHEET_UTILS__?.CELL_INSET_PX ?? 5; // 2px each side and the 1px border (ECMA-376-1 §18.3.1.81, PD-528)
  const MAX_MEASURES = 200000; // measurements one sync may make
  const BUDGET_MS = 1500; // and the time it may take
  const CLOCK_EVERY = 256; // measurements between two looks at the clock
  // A scrolled box stops growing near 33 million px: the grid's rows plus the extra height of the taller rows stay
  // under this, and the rows past the budget keep the plain height (fail closed).
  const MAX_TOTAL_PX = 30000000;
  const MIN_EXTRA_BUDGET = 2000000;

  function createRowFit(deps) {
    // `rowH()` is the height of a row with none of its own on the active sheet: the grid's row height, or the sheet's default row height
    // (PD-286). The extra heights of a sheet are relative to the one it had at its last `sync()`.
    const { rowH, maxRows, getSheetName, getMap, columnWidth, isRowHidden, isMerged, measure, packRef, customHeights } = deps;
    const now = deps.now || (() => host.performance?.now?.() ?? Date.now());
    const dfApi = deps.defaultFont || host.__CONSORSOFFICE_SHEET_DEFAULT_FONT__;
    const baseFontPx = () => (typeof deps.baseFontPx === "function" ? deps.baseFontPx() : dfApi?.baseFontPx?.() ?? FALLBACK_FONT_PX);
    const baseFontFamily = () => (typeof deps.baseFontFamily === "function" ? deps.baseFontFamily() : dfApi?.baseFontFamily?.() ?? "");
    const fontVersion = () => (typeof deps.fontVersion === "function" ? deps.fontVersion() : dfApi?.version?.() ?? 0);
    const gridRowH = () => (typeof deps.gridRowH === "function" ? deps.gridRowH() : (host.__CONSORSOFFICE_SHEET_UTILS__?.GRID_METRICS?.ROW_H ?? 22));
    const baseMetric = () => lineMetricOf(baseFontFamily());
    const isDefaultFontTall = (base) => Math.ceil(baseFontPx() * baseMetric()) > Math.max(base, gridRowH());
    // The rows' own height may already fill the scrolled box (a tall default row height): the taller rows still get this much.
    const extraBudgetOf = (base) => Math.max(MAX_TOTAL_PX - maxRows * base, MIN_EXTRA_BUDGET);
    const look = host.__CONSORSOFFICE_SHEET_LOOK__;
    const cacheLimit = Number.isInteger(deps.cacheLimit) && deps.cacheLimit > 0 ? deps.cacheLimit : CACHE_LIMIT;
    const lineCache = new Map();
    const bySheet = Object.create(null);
    let fontPxOf = new WeakMap();
    let measures = 0;
    let started = 0;
    let overBudget = false;
    let lastScanned = 0;
    let lastFontSig = fontVersion() + "\u0000" + baseFontPx() + "\u0000" + baseFontFamily();
    let fontDirty = false;

    function syncFontCache() {
      const sig = fontVersion() + "\u0000" + baseFontPx() + "\u0000" + baseFontFamily();
      if (sig === lastFontSig) return;
      lastFontSig = sig;
      fontDirty = true;
      lineCache.clear();
      fontPxOf = new WeakMap();
      for (const name of Object.keys(bySheet)) delete bySheet[name];
    }

    const emptyState = () => ({
      rows: [],
      extra: [],
      total: 0,
      heights: new Map(),
      clipped: new Set(),
      capRows: new Set(),
      min: rowH(),
      base: rowH(),
      autoHeights: new Map(),
      wrapRows: new Set(),
      multiWrap: new Set(),
      rowRefs: new Map(),
      mapRef: null,
      allDirty: true,
      dirtyRows: new Set(),
      hasDirtyTracking: false,
    });
    const stateOf = (name = getSheetName()) => {
      syncFontCache();
      return bySheet[name] || (bySheet[name] = emptyState());
    };

    // Lines `text` takes in `width` px of `font` (an explicit line break starts a new line); `measure` answers null while the page cannot measure.
    // Bounded LRU via Map insertion order: promotes hits and evicts the single oldest entry at capacity without cliff-clearing.
    function linesOf(text, width, font, family = "") {
      syncFontCache();
      const key = (family || baseFontFamily()) + "|" + font + "|" + width + "|" + text;
      let n = lineCache.get(key);
      if (n !== undefined) {
        lineCache.delete(key);
        lineCache.set(key, n);
        return n;
      }
      measures += 1;
      if (measures > MAX_MEASURES || (measures % CLOCK_EVERY === 0 && now() - started > BUDGET_MS)) {
        overBudget = true;
        return 1;
      }
      n = measure(text, width, font, family);
      // An unmeasurable cell (no canvas yet) is one line and is asked again at the next sync.
      if (n === null) return 1;
      while (lineCache.size >= cacheLimit) {
        const oldest = lineCache.keys().next().value;
        if (oldest === undefined) break;
        lineCache.delete(oldest);
      }
      lineCache.set(key, n);
      return n;
    }

    function fontOf(st) {
      return (st?.fontStyle || "normal") + " " + (st?.fontWeight || "400") + " " + (st?.fontSize || baseFontPx() + "px");
    }

    // The font size of a style in px; a style is shared by every cell that wears it, so it is parsed once.
    function fontPx(st) {
      syncFontCache();
      if (!st) return baseFontPx();
      let px = fontPxOf.get(st);
      if (px === undefined) {
        px = Number.parseFloat(st.fontSize) || baseFontPx();
        fontPxOf.set(st, px);
      }
      return px;
    }

    // The height a cell needs: its font on one line, or its lines when it wraps.
    function cellHeight(st, text, width, px) {
      const metric = lineMetricOf(st?.fontFamily || baseFontFamily());
      const oneLine = Math.ceil(px * metric);
      if (!st?.wrap || text === "" || width < MIN_CELL_PX) return oneLine;
      const lines = linesOf(text, width, fontOf(st), st.fontFamily || baseFontFamily());
      if (lines <= 1) return oneLine;
      const lineH = Math.round(px * metric);
      return Math.min(MAX_ROW_PX, lines * lineH + 2 * look.WRAP_PAD_V + 1);
    }

    function trackRowRef(rowRefs, row, ref) {
      let set = rowRefs.get(row);
      if (!set) rowRefs.set(row, (set = new Set()));
      set.add(ref);
    }

    function markRowDirty(row, sheetName) {
      if (!Number.isInteger(row) || row < 1 || row > maxRows) return;
      const state = stateOf(sheetName);
      state.hasDirtyTracking = true;
      if (!state.allDirty) state.dirtyRows.add(row);
    }

    function markRowsDirty(refs, sheetName) {
      if (!refs || typeof refs[Symbol.iterator] !== "function") return;
      const state = stateOf(sheetName);
      state.hasDirtyTracking = true;
      for (const ref of refs) {
        if (typeof ref !== "string" || !ref) continue;
        const packed = packRef(ref);
        if (packed <= 0) continue;
        const col = packed & 32767;
        const row = (packed - col) / 32768;
        if (row < 1 || row > maxRows) continue;
        trackRowRef(state.rowRefs, row, ref);
        if (!state.allDirty) state.dirtyRows.add(row);
      }
    }

    function markAllDirty(sheetName) {
      const state = stateOf(sheetName);
      state.allDirty = true;
      state.dirtyRows.clear();
    }

    function evaluateEntry(ref, entry, base, defaultPx, defaultTall, auto, wrapRows, multiWrap, rowRefs) {
      const st = entry.style;
      if (!st && (!defaultTall || entry.value === undefined || entry.value === null || entry.value === "")) return;
      const px = st ? fontPx(st) : defaultPx;
      const metric = lineMetricOf(st?.fontFamily || baseFontFamily());
      if (!st?.wrap && !(st?.fontFamily || st?.fontSize ? Math.ceil(px * metric) > base : defaultTall)) return;
      const packed = packRef(ref);
      if (packed <= 0) return;
      const col = packed & 32767;
      const row = (packed - col) / 32768;
      if (rowRefs) trackRowRef(rowRefs, row, ref);
      if (isRowHidden(row) || isMerged(row, col)) return;
      const h = Math.min(MAX_ROW_PX, cellHeight(st, String(entry.value ?? ""), columnWidth(col) - CELL_INSET_PX, px));
      if (h > base && h > (auto.get(row) || 0)) auto.set(row, h);
      if (st?.wrap) {
        wrapRows.add(row);
        if (h > Math.max(base, Math.ceil(px * metric))) multiWrap.add(row);
      }
    }

    // Full sparse scan of the active sheet; populates per-row ref index so subsequent dirty edits stay O(dirty rows).
    function scanAllAutoHeights(state, map, base) {
      const auto = new Map();
      const wrapRows = new Set();
      const multiWrap = new Set();
      const rowRefs = new Map();
      if (map && measure) {
        const defaultPx = baseFontPx();
        const defaultTall = isDefaultFontTall(base);
        for (const ref in map) {
          if (overBudget) break;
          lastScanned += 1;
          evaluateEntry(ref, map[ref], base, defaultPx, defaultTall, auto, wrapRows, multiWrap, rowRefs);
        }
      }
      state.autoHeights = auto;
      state.wrapRows = wrapRows;
      state.multiWrap = multiWrap;
      state.rowRefs = rowRefs;
      state.mapRef = map || null;
      state.allDirty = overBudget;
      state.dirtyRows.clear();
    }

    // Incremental rescan of only the rows marked dirty since the last sync.
    function scanDirtyRows(state, map, base) {
      if (!map || !measure) {
        state.dirtyRows.clear();
        return;
      }
      const defaultPx = baseFontPx();
      const defaultTall = isDefaultFontTall(base);
      for (const row of state.dirtyRows) {
        if (overBudget) break;
        state.autoHeights.delete(row);
        state.wrapRows.delete(row);
        state.multiWrap.delete(row);
        if (isRowHidden(row)) continue;
        const refsSet = state.rowRefs.get(row);
        if (!refsSet || refsSet.size === 0) continue;
        for (const ref of Array.from(refsSet)) {
          if (overBudget) break;
          lastScanned += 1;
          const entry = map[ref];
          if (!entry) {
            refsSet.delete(ref);
            continue;
          }
          evaluateEntry(ref, entry, base, defaultPx, defaultTall, state.autoHeights, state.wrapRows, state.multiWrap, null);
        }
        if (refsSet.size === 0) state.rowRefs.delete(row);
      }
      if (overBudget) state.allDirty = true;
      state.dirtyRows.clear();
    }

    // Recomputes the heights of the active sheet; true when any row got another height.
    function sync() {
      syncFontCache();
      const state = stateOf();
      const wasFontDirty = fontDirty;
      fontDirty = false;
      measures = 0;
      lastScanned = 0;
      started = now();
      overBudget = false;
      const base = rowH();
      const fontNeed = Math.ceil(baseFontPx() * baseMetric());
      const extraBudget = extraBudgetOf(base);
      const map = getMap();
      const needFull = !state.hasDirtyTracking || state.allDirty || state.mapRef !== (map || null) || wasFontDirty || base !== state.base;
      if (needFull) {
        scanAllAutoHeights(state, map, base);
      } else if (state.dirtyRows.size > 0) {
        scanDirtyRows(state, map, base);
      }
      const heights = new Map(state.autoHeights);
      const wrapRows = state.wrapRows;
      const multiWrap = new Set(state.multiWrap);
      const clipped = new Set();
      for (const [row, px] of customHeights ? customHeights() : []) {
        if (isRowHidden(row)) continue;
        // A user's height under what the cells need cuts them off (a wrapped cell stops wrapping).
        if ((heights.get(row) || 0) > px) {
          clipped.add(row);
          multiWrap.delete(row);
        } else if (multiWrap.has(row) && px < (heights.get(row) || 0)) {
          multiWrap.delete(row);
        }
        if (px === base) heights.delete(row);
        else heights.set(row, px);
      }
      const all = [...heights.keys()].sort((a, b) => a - b);
      const rows = [];
      const extra = [];
      const capRows = new Set();
      let acc = 0;
      let min = base;
      for (const row of all) {
        const h = heights.get(row);
        const next = acc + h - base;
        if (next > extraBudget) {
          heights.delete(row);
          multiWrap.delete(row);
          continue;
        }
        acc = next;
        min = Math.min(min, h);
        rows.push(row);
        extra.push(acc);
        if (clipped.has(row) || h < fontNeed || (wrapRows.has(row) && !multiWrap.has(row))) {
          capRows.add(row);
        }
      }
      const same = (a, b) => a.size === b.size && [...a].every(([k, v]) => b.get(k) === v);
      const sameSet = (a, b) => a.size === b.size && [...a].every((k) => b.has(k));
      const changed = wasFontDirty || base !== state.base || !same(heights, state.heights) || !sameSet(clipped, state.clipped) || !sameSet(capRows, state.capRows);
      Object.assign(state, { rows, extra, total: acc, heights, clipped, capRows, min, base });
      return changed;
    }

    // Sum of the extra heights (negative for a row under the grid's) of the rows above `row`.
    function extraBefore(row) {
      const { rows, extra } = stateOf();
      let lo = 0;
      let hi = rows.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (rows[mid] < row) lo = mid + 1;
        else hi = mid;
      }
      return lo === 0 ? 0 : extra[lo - 1];
    }

    return {
      sync,
      markRowDirty,
      markRowsDirty,
      markAllDirty,
      lastScannedCount: () => lastScanned,
      cacheSize: () => lineCache.size,
      extraBefore,
      extraTotal: () => stateOf().total,
      heightOf: (row) => stateOf().heights.get(row) || rowH(),
      isClipped: (row) => stateOf().clipped.has(row),
      isCapped: (row) => stateOf().capRows.has(row),
      // The shortest row: the window must hold enough rows to fill the viewport.
      minHeight: () => stateOf().min,
      any: () => stateOf().rows.length > 0,
      // Whether the last sync stopped at its budget: the rows it had not reached keep the plain height.
      overBudget: () => overBudget,
      baseTall: () => isDefaultFontTall(rowH()),
    };
  }

  // Number of lines `text` takes in `width` px, measured with `widthOf(text)` of the canvas whose font
  // is already set. Latin text breaks at spaces, a word wider than the cell and every other script
  // break anywhere (the cell's `overflow-wrap: anywhere`).
  function countLines(text, width, widthOf) {
    let lines = 0;
    for (const paragraph of text.split("\n")) {
      lines += paragraphLines(paragraph, width, widthOf);
    }
    return Math.max(1, lines);
  }

  function paragraphLines(text, width, widthOf) {
    if (text === "" || widthOf(text) <= width) return 1;
    let lines = 1;
    let line = "";
    for (const token of text.match(/[A-Za-z0-9_'’.,;:!?%()\-+/]+|\s+|[^\sA-Za-z0-9_'’.,;:!?%()\-+/]/gu) || []) {
      const next = line + token;
      if (line === "" || widthOf(next) <= width) {
        line = next;
        if (widthOf(line) > width) line = breakWide(line, width, widthOf, () => (lines += 1));
        continue;
      }
      lines += 1;
      line = /^\s+$/.test(token) ? "" : token;
      if (widthOf(line) > width) line = breakWide(line, width, widthOf, () => (lines += 1));
    }
    return lines;
  }

  // Splits a word wider than the line by characters; returns the last (partial) line.
  function breakWide(word, width, widthOf, newLine) {
    let line = "";
    for (const ch of word) {
      if (line !== "" && widthOf(line + ch) > width) {
        newLine();
        line = ch;
      } else line += ch;
    }
    return line;
  }

  host.__CONSORSOFFICE_CREATE_ROW_FIT__ = createRowFit;
  host.__CONSORSOFFICE_SHEET_LINE_COUNT__ = countLines;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
