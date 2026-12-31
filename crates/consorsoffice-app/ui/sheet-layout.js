(function (host) {
  "use strict";

  // Position-bound layout of every sheet (PD-194): merged ranges and hidden rows and columns.
  // Rows and columns are 1-based. A run is `[first, last]`; the runs of one axis are sorted and
  // disjoint. A merge is `{ r1, c1, r2, c2 }` (the anchor is its top-left cell). The engine moves
  // them with the cells (`structure` session action), so this module only stores and looks up.
  // The auto filter (PD-198) is `{ range: { r1, c1, r2, c2 }, columns, hidden }`: `columns` are the
  // engine's column conditions as sent and received, `hidden` the rows the filter hides, kept apart
  // from `hiddenRows` (the user's). The grid asks for the union through a per-sheet row index.
  // The tables (PD-224) are the engine's JSON as sent and received: `[{ name, range: "A1:C5", header, totals, columns,
  // style, firstColumn, lastColumn, rowStripes, columnStripes, filter? }]`. The engine moves their ranges with the cells
  // (`structure` session action); this module stores them and gives a copied sheet's tables names of their own.
  // The sheet is hidden (PD-209): `hidden` is true for a sheet without a tab; `veryHidden` marks one the sheet menu
  // does not list either (a file's `veryHidden` sheet), which is hidden as well.
  // The protection (PD-216): `protect` is the engine's JSON `{ on, deny: [flag], pwd, ranges }` (the password only as the
  // digest the engine made), `unlockedRows` and `unlockedCols` are runs of rows and columns whose own format is
  // unlocked (`sheet-protect.js` reads them).
  // The view (PD-208): `freeze` `{ rows, cols }` (counts), `tabColor` `"rrggbb"` and the outline
  // (`sheet-outline.js` owns its rules): level runs `[first, last, level]` and the folded runs
  // `foldedRows`, `foldedCols`, which are hidden like `hiddenRows` but belong to the groups.

  const OBJ = host.__CONSORSOFFICE_SHEET_LAYOUT_OBJECTS__;
  const MAX_MERGES = 100000;
  const MAX_CHARTS_PER_SHEET = OBJ?.MAX_CHARTS_PER_SHEET ?? 64, MAX_CHART_SERIES = OBJ?.MAX_CHART_SERIES ?? 32;
  const MAX_IMAGES_PER_SHEET = OBJ?.MAX_IMAGES_PER_SHEET ?? 64, MAX_IMAGES_WORKBOOK = OBJ?.MAX_IMAGES_WORKBOOK ?? 256, MAX_SINGLE_IMAGE_BYTES = OBJ?.MAX_SINGLE_IMAGE_BYTES ?? 32 * 1024 * 1024, MAX_TOTAL_IMAGE_BYTES = OBJ?.MAX_TOTAL_IMAGE_BYTES ?? 128 * 1024 * 1024;
  const MAX_SHAPES_PER_SHEET = OBJ?.MAX_SHAPES_PER_SHEET ?? 64, MAX_SHAPES_WORKBOOK = OBJ?.MAX_SHAPES_WORKBOOK ?? 256, MAX_SHAPE_TEXT_BYTES = OBJ?.MAX_SHAPE_TEXT_BYTES ?? 8192;
  const MAX_NOTES_PER_SHEET = OBJ?.MAX_NOTES_PER_SHEET ?? 4096, MAX_NOTES_WORKBOOK = OBJ?.MAX_NOTES_WORKBOOK ?? 16384, MAX_NOTE_AUTHOR_BYTES = OBJ?.MAX_NOTE_AUTHOR_BYTES ?? 256, MAX_NOTE_TEXT_BYTES = OBJ?.MAX_NOTE_TEXT_BYTES ?? 32768, EMU_PER_PX = OBJ?.EMU_PER_PX ?? 9525;
  const CHART_TYPES = OBJ?.CHART_TYPES ?? Object.freeze(["column", "bar", "line", "pie", "scatter", "doughnut", "radar", "bubble", "stock", "combo"]);
  const CHART_LEGENDS = OBJ?.CHART_LEGENDS ?? Object.freeze(["right", "bottom", "top", "none", "left"]);
  const BLOCK = 64, TALL_BLOCKS = 4096, DEFAULT_COL_PX = OBJ?.DEFAULT_COL_PX ?? host.__CONSORSOFFICE_SHEET_UTILS__?.GRID_METRICS?.DEFAULT_COL_W ?? 72, MIN_COL_PX = 8, MAX_DEFAULT_COL_PX = 2000; // the last three: PD-305, PD-306, `default_col_px`
  const MAX_ROW_INDEX = 1048576, MAX_COL_INDEX = 16384;

  // Runs of rows or columns as `[first, last]` (1-based): damaged, inverted or out-of-range pairs are dropped (fail-closed).
  const normalizeRuns = (list, last) =>
    (Array.isArray(list) ? list : [])
      .filter((p) => Array.isArray(p) && Number.isInteger(p[0]) && Number.isInteger(p[1]) && p[0] >= 1 && p[1] >= p[0] && p[1] <= last)
      .map((p) => [p[0], p[1]]);

  // Protection JSON is normalized by `sheet-protect.js` when it is loaded; the fallback keeps a damaged marker
  // closed instead of silently dropping it.
  const normalizeProtectJson = (raw) => {
    const normalize = host.__CONSORSOFFICE_SHEET_PROTECT_NORMALIZE__;
    if (typeof normalize === "function") return normalize(raw);
    if (raw === null || raw === undefined) return null;
    if (typeof raw !== "object" || Array.isArray(raw)) return { on: true, deny: [] };
    return structuredClone(raw);
  };

  const bySheet = Object.create(null), listeners = [];
  let version = 0;
  // Listeners may name the layout topics they watch (`onChange([topics], fn)`) and receive a patch of the
  // changed fields; a bare `onChange(fn)` keeps watching every topic.
  const normalizeTopics = (selector) => {
    if (typeof selector === "function") return null;
    const list = (Array.isArray(selector) ? selector : [selector]).filter((t) => typeof t === "string" && t);
    return list.includes("*") || list.includes("all") ? null : new Set(list);
  };
  function onChange(selector, maybeFn) {
    const fn = typeof selector === "function" ? selector : maybeFn;
    if (typeof fn !== "function") return () => {};
    const topics = typeof selector === "function" ? null : normalizeTopics(selector);
    const record = { fn, topics };
    listeners.push(record);
    return () => {
      const at = listeners.indexOf(record);
      if (at >= 0) listeners.splice(at, 1);
    };
  }

  function blank() {
    return { merges: [], hiddenRows: [], hiddenCols: [], rowHeights: new Map(), defaultRowHeight: null, defaultColWidth: null, defaultColPx: null, filter: null, freeze: null, tabColor: null, hidden: false, veryHidden: false, outline: null, page: null, protect: null, unlockedRows: [], unlockedCols: [], tables: [], charts: [], pivots: [], images: [], shapes: [], objectArrange: null, notes: [], sparklines: null, whatIf: null, background: null, ignoredErrors: [], noteMap: null, index: null, rows: null };
  }

  const entry = (name) => bySheet[name] || (bySheet[name] = blank());

  function isEmpty(l) {
    return !l || (!l.merges.length && !l.hiddenRows.length && !l.hiddenCols.length && !l.rowHeights.size && l.defaultRowHeight === null && !l.defaultColWidth && !l.filter && !l.freeze && !l.tabColor && !l.hidden && !l.veryHidden && !l.outline && !l.page && !l.protect && !l.unlockedRows.length && !l.unlockedCols.length && !l.tables.length && !l.charts.length && !l.pivots.length && !l.images.length && !l.shapes.length && !l.objectArrange && !l.notes.length && !l.sparklines && !l.whatIf && !l.background && !l.ignoredErrors?.length);
  }

  function touch(topics, detail = {}) {
    version += 1;
    const all = detail.all === true;
    const list = all ? ["*"] : [...new Set((Array.isArray(topics) ? topics : [topics]).filter(Boolean))];
    const sheet = detail.sheet || "";
    const patch = { version, all, topics: list, sheets: {}, changes: [] };
    if (sheet) patch.sheets[sheet] = list.slice();
    if (!all) {
      if (Array.isArray(detail.changes)) {
        patch.changes.push(...detail.changes);
        for (const ch of detail.changes) {
          if (!ch?.sheet) continue;
          const fields = patch.sheets[ch.sheet] || (patch.sheets[ch.sheet] = []);
          if (ch.topic && !fields.includes(ch.topic)) fields.push(ch.topic);
        }
      } else {
        for (const topic of list) patch.changes.push({ sheet, topic, before: detail.before, after: detail.after });
      }
    } else if (sheet) {
      patch.sheets[sheet] = ["*"];
    }
    for (const record of listeners.slice()) {
      if (record.topics && !all && !list.some((t) => record.topics.has(t))) continue;
      record.fn(patch);
    }
  }

  // ---- runs -----------------------------------------------------------------------------------
  function runContains(runs, i) {
    let lo = 0;
    let hi = runs.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (runs[mid][1] < i) lo = mid + 1;
      else if (runs[mid][0] > i) hi = mid - 1;
      else return true;
    }
    return false;
  }

  // The run that holds `i`, or null.
  function runAt(runs, i) {
    for (const run of runs) {
      if (run[0] > i) return null;
      if (run[1] >= i) return run;
    }
    return null;
  }

  // Number of hidden indexes below `i`.
  function hiddenBefore(runs, i) {
    let n = 0;
    for (let k = 0; k < runs.length && runs[k][0] < i; k += 1) n += Math.min(runs[k][1], i - 1) - runs[k][0] + 1;
    return n;
  }

  function hiddenTotal(runs) {
    let n = 0;
    for (const [a, b] of runs) n += b - a + 1;
    return n;
  }

  // The index of the `v`-th (0-based) visible position, counting from 1.
  function visibleToIndex(runs, v) {
    let i = v + 1;
    for (const [a, b] of runs) {
      if (a > i) break;
      i += b - a + 1;
    }
    return i;
  }

  function addRun(runs, a, b) {
    const next = runs.concat([[a, b]]).sort((x, y) => x[0] - y[0]);
    const out = [];
    for (const run of next) {
      const last = out[out.length - 1];
      if (last && run[0] <= last[1] + 1) last[1] = Math.max(last[1], run[1]);
      else out.push([run[0], run[1]]);
    }
    return out;
  }

  function removeRun(runs, a, b) {
    const out = [];
    for (const [s, e] of runs) {
      if (e < a || s > b) out.push([s, e]);
      else {
        if (s < a) out.push([s, a - 1]);
        if (e > b) out.push([b + 1, e]);
      }
    }
    return out;
  }

  // ---- merges ---------------------------------------------------------------------------------
  const MERGE_MAX_ROWS = 1048576, MERGE_MAX_COLS = 16384;
  const isCoord = (v, max) => Number.isInteger(v) && v >= 1 && v <= max;
  // A merged rectangle is a non-single, ordered, in-sheet rectangle of integer cells (fail-closed on damaged input).
  function mergeBox(r1, c1, r2, c2) {
    if (!isCoord(r1, MERGE_MAX_ROWS) || !isCoord(r2, MERGE_MAX_ROWS) || !isCoord(c1, MERGE_MAX_COLS) || !isCoord(c2, MERGE_MAX_COLS)) return null;
    if (r1 > r2 || c1 > c2 || (r1 === r2 && c1 === c2)) return null;
    return { r1, c1, r2, c2 };
  }
  function normalizeMerge(m) {
    if (!m || typeof m !== "object" || Array.isArray(m)) return null;
    return mergeBox(m.r1, m.c1, m.r2, m.c2);
  }
  function mergeRect(r1, c1, r2, c2) {
    if (!isCoord(r1, MERGE_MAX_ROWS) || !isCoord(r2, MERGE_MAX_ROWS) || !isCoord(c1, MERGE_MAX_COLS) || !isCoord(c2, MERGE_MAX_COLS)) return null;
    return r1 <= r2 && c1 <= c2 ? { r1, c1, r2, c2 } : null;
  }
  const overlaps = (a, b) => a.r1 <= b.r2 && a.r2 >= b.r1 && a.c1 <= b.c2 && a.c2 >= b.c1;
  function indexAdd(index, m) {
    const first = Math.floor(m.r1 / BLOCK);
    const last = Math.floor(m.r2 / BLOCK);
    if (last - first > TALL_BLOCKS) {
      index.tall.push(m);
      return;
    }
    for (let b = first; b <= last; b += 1) {
      const list = index.buckets.get(b);
      if (list) list.push(m);
      else index.buckets.set(b, [m]);
    }
  }
  function buildIndex(layout) {
    const index = { buckets: new Map(), tall: [] };
    for (const m of layout.merges) indexAdd(index, m);
    layout.index = index;
  }
  function ensureIndex(layout) {
    if (!layout.index) buildIndex(layout);
    return layout.index;
  }
  function overlapsExisting(layout, m) {
    const index = ensureIndex(layout);
    for (const k of index.tall) if (overlaps(k, m)) return true;
    const first = Math.floor(m.r1 / BLOCK), last = Math.floor(m.r2 / BLOCK);
    if (last - first > TALL_BLOCKS) return layout.merges.some((k) => overlaps(k, m));
    for (let b = first; b <= last; b += 1) {
      const list = index.buckets.get(b);
      if (list) for (const k of list) if (overlaps(k, m)) return true;
    }
    return false;
  }
  function mergeRefsFromJson(list) {
    if (!Array.isArray(list)) return [];
    const parse = host.__CONSORSOFFICE_SHEET_GRID_UTILS__.parseRef;
    const layout = { merges: [], index: null };
    for (const text of list) {
      if (layout.merges.length >= MAX_MERGES) break;
      if (typeof text !== "string") continue;
      const parts = text.split(":");
      if (parts.length !== 2) continue;
      const p = parse(parts[0]);
      const q = parse(parts[1]);
      if (!p || !q) continue;
      const m = mergeBox(p.row, p.col, q.row, q.col);
      if (!m || overlapsExisting(layout, m)) continue;
      layout.merges.push(m);
      indexAdd(layout.index, m);
    }
    return layout.merges;
  }

  function contains(m, r, c) {
    return r >= m.r1 && r <= m.r2 && c >= m.c1 && c <= m.c2;
  }

  function mergeAt(name, r, c) {
    const layout = bySheet[name];
    if (!layout || layout.merges.length === 0) return null;
    if (!isCoord(r, MERGE_MAX_ROWS) || !isCoord(c, MERGE_MAX_COLS)) return null;
    if (!layout.index) buildIndex(layout);
    const list = layout.index.buckets.get(Math.floor(r / BLOCK));
    if (list) for (const m of list) if (contains(m, r, c)) return m;
    for (const m of layout.index.tall) if (contains(m, r, c)) return m;
    return null;
  }

  function mergesIn(name, r1, c1, r2, c2) {
    const layout = bySheet[name];
    if (!layout) return [];
    const rect = mergeRect(r1, c1, r2, c2);
    if (!rect) return [];
    return layout.merges.filter((m) => overlaps(m, rect));
  }

  // Merges the range; merges it overlaps are replaced (the reference's add-merge rule). A damaged rectangle changes nothing.
  function addMerge(name, r1, c1, r2, c2) {
    const m = mergeBox(r1, c1, r2, c2);
    if (!m) return false;
    const layout = entry(name);
    const before = layout.merges;
    const kept = before.filter((x) => !overlaps(x, m));
    if (kept.length >= MAX_MERGES) return false;
    layout.merges = [...kept, m];
    layout.index = null;
    touch("merges", { sheet: name, before, after: layout.merges });
    return true;
  }

  // Adds the merges of a pasted block in one pass and one version step. Damaged, out-of-sheet, single-cell and
  // overlapping rectangles are dropped fail-closed; the sheet's bound ends the list.
  function addMerges(name, list) {
    if (!Array.isArray(list)) return 0;
    const layout = entry(name);
    const before = layout.merges.slice();
    ensureIndex(layout);
    let added = 0;
    for (const raw of list) {
      if (layout.merges.length >= MAX_MERGES) break;
      const m = normalizeMerge(raw);
      if (!m || overlapsExisting(layout, m)) continue;
      layout.merges.push(m);
      indexAdd(layout.index, m);
      added += 1;
    }
    if (added > 0) touch("merges", { sheet: name, before, after: layout.merges });
    return added;
  }

  // Unmerges every merge that touches the range; returns how many it removed. A damaged range removes none.
  function removeMerges(name, r1, c1, r2, c2) {
    const rect = mergeRect(r1, c1, r2, c2);
    if (!rect) return 0;
    const layout = bySheet[name];
    if (!layout) return 0;
    const was = layout.merges;
    const before = was.length;
    layout.merges = was.filter((m) => !overlaps(m, rect));
    layout.index = null;
    if (layout.merges.length !== before) touch("merges", { sheet: name, before: was, after: layout.merges });
    return before - layout.merges.length;
  }

  // ---- hidden rows and columns ------------------------------------------------------------------
  function setHidden(name, axis, a, b, hidden) {
    const layout = entry(name);
    const key = axis === "row" ? "hiddenRows" : "hiddenCols";
    const before = layout[key];
    layout[key] = hidden ? addRun(layout[key], a, b) : removeRun(layout[key], a, b);
    layout.rows = null;
    touch(key, { sheet: name, before, after: layout[key] });
  }

  // ---- the rows the user or the filter hides ------------------------------------------------------
  // Sorted union of two sorted run lists.
  function unionRuns(a, b) {
    if (b.length === 0) return a;
    if (a.length === 0) return b;
    const out = [];
    let i = 0;
    let j = 0;
    while (i < a.length || j < b.length) {
      const next = j >= b.length || (i < a.length && a[i][0] <= b[j][0]) ? a[i++] : b[j++];
      const last = out[out.length - 1];
      if (last && next[0] <= last[1] + 1) last[1] = Math.max(last[1], next[1]);
      else out.push([next[0], next[1]]);
    }
    return out;
  }

  // Typed arrays over the union of the two kinds of hidden rows: every lookup is a binary search
  // (the filter can hide tens of thousands of separate runs, so a scan per row is not an option).
  function rowIndex(layout) {
    if (layout.rows) return layout.rows;
    const folded = layout.outline?.foldedRows || [];
    const tableRuns = (layout.tables || []).reduce((all, t) => unionRuns(all, t.filterHidden || []), []);
    const runs = unionRuns(unionRuns(unionRuns(layout.hiddenRows, layout.filter ? layout.filter.hidden : []), tableRuns), folded);
    const n = runs.length;
    const starts = new Int32Array(n);
    const ends = new Int32Array(n);
    const before = new Int32Array(n + 1);
    for (let k = 0; k < n; k += 1) {
      starts[k] = runs[k][0];
      ends[k] = runs[k][1];
      before[k + 1] = before[k] + (runs[k][1] - runs[k][0] + 1);
    }
    layout.rows = { n, starts, ends, before };
    return layout.rows;
  }

  // Number of runs whose first row is below `i` (`strict`) or at most `i`.
  function runsStartingBefore(ix, i, strict) {
    let lo = 0;
    let hi = ix.n;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (strict ? ix.starts[mid] < i : ix.starts[mid] <= i) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  const NO_ROWS = { n: 0, starts: new Int32Array(0), ends: new Int32Array(0), before: new Int32Array(1) };
  const NO_RUNS = { hidden: [], filtered: [] };
  const rowsOf = (name) => (bySheet[name] ? rowIndex(bySheet[name]) : NO_ROWS);

  // What the engine is told of the hidden rows of a sheet (PD-232): the rows a user hid or a folded group hid, and the rows the sheet's
  // filter and the tables' filters hid (1-based runs). `SUBTOTAL` and `AGGREGATE` leave them out. Held in the row index, which a
  // change of the layout may drop, so two answers are compared by `sameHiddenRuns`.
  function hiddenRunsOf(name) {
    const layout = bySheet[name];
    if (!layout) return NO_RUNS;
    const ix = rowIndex(layout);
    if (!ix.engine) {
      const tableRuns = (layout.tables || []).reduce((all, t) => unionRuns(all, t.filterHidden || []), []);
      ix.engine = { hidden: unionRuns(layout.hiddenRows, layout.outline?.foldedRows || []), filtered: unionRuns(layout.filter ? layout.filter.hidden : [], tableRuns) };
    }
    return ix.engine;
  }
  const sameRuns = (a, b) => a.length === b.length && a.every((run, i) => run[0] === b[i][0] && run[1] === b[i][1]);
  const sameHiddenRuns = (a, b) => a === b || (sameRuns(a.hidden, b.hidden) && sameRuns(a.filtered, b.filtered));

  // Rows hidden above row `i`.
  function rowsHiddenBefore(name, i) {
    const ix = rowsOf(name);
    const k = runsStartingBefore(ix, i, true);
    if (k === 0) return 0;
    const cut = ix.ends[k - 1] >= i ? ix.ends[k - 1] - i + 1 : 0;
    return ix.before[k] - cut;
  }

  const rowsHiddenTotal = (name) => rowsOf(name).before[rowsOf(name).n];

  // The row at 0-based visible position `v`.
  function rowAtVisible(name, v) {
    const ix = rowsOf(name);
    let lo = 0;
    let hi = ix.n;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ix.starts[mid] - 1 - ix.before[mid] <= v) lo = mid + 1;
      else hi = mid;
    }
    return v + 1 + ix.before[lo];
  }

  function rowHidden(name, r) {
    const ix = rowsOf(name);
    const k = runsStartingBefore(ix, r, false);
    return k > 0 && ix.ends[k - 1] >= r;
  }
  // Columns the user hid and the ones a folded group hid.
  const hiddenColRuns = (name) => unionRuns(bySheet[name]?.hiddenCols || [], bySheet[name]?.outline?.foldedCols || []);
  const colHidden = (name, c) =>
    Boolean(bySheet[name]) && (runContains(bySheet[name].hiddenCols, c) || runContains(bySheet[name].outline?.foldedCols || [], c));

  // Row and column groups (`sheet-outline.js` owns the rules): the engine refuses a damaged outline on
  // load and save, so the layout reads the same bounds and drops one that breaks them.
  const OUTLINE_MAX_LEVEL = 7, OUTLINE_MAX_GROUPED = 100000, OUTLINE_MAX_RUNS = 100000, OUTLINE_MAX_ROWS = 1048576, OUTLINE_MAX_COLS = 16384;

  function outlineLevels(value, limit) {
    if (!Array.isArray(value)) return [];
    const items = [];
    for (const item of value) {
      if (!Array.isArray(item) || item.length !== 3) continue;
      const [first, last, level] = item;
      if (!Number.isInteger(first) || !Number.isInteger(last) || !Number.isInteger(level)) continue;
      if (first < 1 || first > last || last > limit || level < 1 || level > OUTLINE_MAX_LEVEL) continue;
      items.push([first, last, level]);
    }
    items.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
    const runs = [];
    let total = 0;
    for (const [first, last, level] of items) {
      if (runs.length >= OUTLINE_MAX_RUNS) break;
      const prev = runs[runs.length - 1];
      if (prev && first <= prev[1]) {
        if (prev[2] === level && last > prev[1] && total + last - prev[1] <= OUTLINE_MAX_GROUPED) {
          total += last - prev[1];
          prev[1] = last;
        }
        continue;
      }
      const count = last - first + 1;
      if (total + count > OUTLINE_MAX_GROUPED) break;
      total += count;
      if (prev && prev[1] + 1 === first && prev[2] === level) prev[1] = last;
      else runs.push([first, last, level]);
    }
    return runs;
  }

  function outlineFolded(value, limit) {
    if (!Array.isArray(value)) return [];
    const items = [];
    for (const item of value) {
      if (!Array.isArray(item) || item.length !== 2) continue;
      const [first, last] = item;
      if (!Number.isInteger(first) || !Number.isInteger(last)) continue;
      if (first < 1 || first > last || last > limit) continue;
      items.push([first, last]);
    }
    items.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const runs = [];
    let total = 0;
    for (const item of items) {
      if (runs.length >= OUTLINE_MAX_RUNS) break;
      const prev = runs[runs.length - 1];
      if (prev && item[0] <= prev[1] + 1) prev[1] = Math.max(prev[1], item[1]);
      else runs.push(item);
    }
    for (const [first, last] of runs) {
      total += last - first + 1;
      if (total > OUTLINE_MAX_GROUPED) return null;
    }
    return runs;
  }

  function outlineOpen(value, limit) {
    if (!Array.isArray(value)) return [];
    const items = [];
    for (const item of value) {
      if (!Array.isArray(item) || item.length !== 3) continue;
      const [first, last, level] = item;
      if (!Number.isInteger(first) || !Number.isInteger(last) || !Number.isInteger(level)) continue;
      if (first < 1 || first > last || last > limit || level < 1 || level > OUTLINE_MAX_LEVEL) continue;
      items.push([first, last, level]);
    }
    items.sort((a, b) => a[2] - b[2] || a[0] - b[0] || a[1] - b[1]);
    const runs = [];
    for (const run of items) {
      if (runs.length >= OUTLINE_MAX_RUNS) break;
      const prev = runs[runs.length - 1];
      if (prev && prev[2] === run[2] && prev[0] === run[0]) continue;
      runs.push(run);
    }
    return runs;
  }

  function outlineTrimFolded(folded, levels) {
    if (!levels.length) return folded;
    const plain = [];
    for (const [first, last] of levels) {
      const prev = plain[plain.length - 1];
      if (prev && first <= prev[1] + 1) prev[1] = Math.max(prev[1], last);
      else plain.push([first, last]);
    }
    const out = [];
    for (let i = 0, j = 0; i < folded.length && j < plain.length; ) {
      const first = Math.max(folded[i][0], plain[j][0]);
      const last = Math.min(folded[i][1], plain[j][1]);
      if (first <= last) out.push([first, last]);
      if (folded[i][1] < plain[j][1]) i += 1;
      else j += 1;
    }
    return out;
  }

  function outlineSegmentsByLevel(levels) {
    const byLevel = [];
    for (let depth = 1; depth <= OUTLINE_MAX_LEVEL; depth += 1) {
      const segments = [];
      let current = null;
      for (const [first, last, level] of levels) {
        if (level < depth) continue;
        if (current && current[1] + 1 === first) current[1] = last;
        else {
          if (current) segments.push(current);
          current = [first, last];
        }
      }
      if (current) segments.push(current);
      byLevel[depth] = segments;
    }
    return byLevel;
  }

  function outlineRunCovers(runs, first, last) {
    let lo = 0;
    let hi = runs.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (runs[mid][1] < first) lo = mid + 1;
      else if (runs[mid][0] > first) hi = mid - 1;
      else return runs[mid][1] >= last;
    }
    return false;
  }

  function outlineFromJson(json) {
    if (!json || typeof json !== "object" || Array.isArray(json)) return null;
    const axis = (limit, levelsKey, foldedKey, openKey) => {
      const levels = outlineLevels(json[levelsKey], limit);
      const rawFolded = outlineFolded(json[foldedKey], limit);
      const folded = rawFolded === null ? [] : outlineTrimFolded(rawFolded, levels);
      const byLevel = outlineSegmentsByLevel(levels);
      const whole = new Set();
      for (let depth = 1; depth <= OUTLINE_MAX_LEVEL; depth += 1) for (const [first, last] of byLevel[depth]) whole.add(depth + ":" + first + ":" + last);
      const rawOpen = outlineOpen(json[openKey], limit);
      const openKeys = new Set(rawOpen.map(([first, last, level]) => level + ":" + first + ":" + last));
      const open = rawOpen.filter(([first, last, level]) => {
        if (!whole.has(level + ":" + first + ":" + last) || !outlineRunCovers(folded, first, last)) return false;
        for (let outer = 1; outer < level; outer += 1) {
          for (const [first2, last2] of byLevel[outer]) {
            if (first2 <= first && last2 >= last && !openKeys.has(outer + ":" + first2 + ":" + last2) && outlineRunCovers(folded, first2, last2)) return true;
          }
        }
        return false;
      });
      return { levels, folded, open, refused: rawFolded === null };
    };
    const rows = axis(OUTLINE_MAX_ROWS, "rows", "foldedRows", "openRows");
    if (rows.refused) return null;
    const cols = axis(OUTLINE_MAX_COLS, "cols", "foldedCols", "openCols");
    if (cols.refused) return null;
    const out = {};
    if (rows.levels.length) out.rows = rows.levels;
    if (cols.levels.length) out.cols = cols.levels;
    if (rows.folded.length) out.foldedRows = rows.folded;
    if (cols.folded.length) out.foldedCols = cols.folded;
    if (rows.open.length) out.openRows = rows.open;
    if (cols.open.length) out.openCols = cols.open;
    if (json.summaryAbove === true) out.summaryAbove = true;
    if (json.summaryLeft === true) out.summaryLeft = true;
    return Object.keys(out).length ? out : null;
  }

  // ---- JSON form (the page's save payload and the engine's `structure` answer) ---------------------
  function toJson(layout) {
    const out = {};
    if (layout.merges.length) {
      out.merges = layout.merges.map((m) => refOf(m.r1, m.c1) + ":" + refOf(m.r2, m.c2));
    }
    if (layout.hiddenRows.length) out.hiddenRows = layout.hiddenRows.map((r) => [r[0], r[1]]);
    if (layout.hiddenCols.length) out.hiddenCols = layout.hiddenCols.map((r) => [r[0], r[1]]);
    if (layout.rowHeights?.size) out.rowHeights = host.__CONSORSOFFICE_SHEET_ROW_HEIGHT__.toJson(layout.rowHeights);
    const defaultHeight = host.__CONSORSOFFICE_SHEET_ROW_HEIGHT__.defaultToJson(layout.defaultRowHeight);
    if (defaultHeight) out.defaultRowHeight = defaultHeight;
    if (layout.defaultColWidth) Object.assign(out, { defaultColWidth: { ...layout.defaultColWidth } }, layout.defaultColPx ? { defaultColPx: layout.defaultColPx } : null);
    if (layout.filter) out.filter = filterToJson(layout.filter);
    if (layout.freeze) out.freeze = { rows: layout.freeze.rows, cols: layout.freeze.cols };
    if (layout.tabColor) out.tabColor = layout.tabColor;
    if (layout.hidden) out.hidden = true;
    if (layout.veryHidden) out.veryHidden = true;
    if (layout.outline) out.outline = structuredClone(layout.outline);
    if (layout.page) out.page = structuredClone(layout.page);
    if (layout.protect) out.protect = structuredClone(layout.protect);
    if (layout.unlockedRows?.length) out.unlockedRows = layout.unlockedRows.map((r) => [r[0], r[1]]);
    if (layout.unlockedCols?.length) out.unlockedCols = layout.unlockedCols.map((r) => [r[0], r[1]]);
    if (layout.tables?.length) out.tables = structuredClone(layout.tables);
    if (layout.charts?.length) out.charts = structuredClone(layout.charts);
    if (layout.pivots?.length) out.pivots = structuredClone(layout.pivots);
    if (layout.images?.length) out.images = structuredClone(layout.images);
    if (layout.shapes?.length) out.shapes = structuredClone(layout.shapes);
    if (layout.objectArrange) out.objectArrange = structuredClone(layout.objectArrange);
    if (layout.notes?.length) out.notes = structuredClone(layout.notes);
    if (layout.sparklines) out.sparklines = structuredClone(layout.sparklines);
    if (layout.whatIf) out.whatIf = structuredClone(layout.whatIf);
    if (layout.background) out.background = { ...layout.background };
    if (layout.ignoredErrors?.length) out.ignoredErrors = structuredClone(layout.ignoredErrors);
    return out;
  }

  function filterToJson(f) {
    const out = {
      range: refOf(f.range.r1, f.range.c1) + ":" + refOf(f.range.r2, f.range.c2),
      columns: structuredClone(f.columns),
    };
    if (f.hidden.length) out.hidden = f.hidden.map((r) => [r[0], r[1]]);
    if (f.hiddenButtons?.length) out.hiddenButtons = [...f.hiddenButtons];
    return out;
  }

  // Valid 1-based inclusive runs clipped nowhere: an entry that is not a run inside `lo..hi` is dropped,
  // and overlapping or out-of-order runs are sorted and merged so the row index stays binary-searchable.
  function filterRuns(list, lo, hi) {
    const out = [];
    for (const run of Array.isArray(list) ? list : []) {
      if (!Array.isArray(run) || run.length < 2) continue;
      const [a, b] = run;
      if (!Number.isInteger(a) || !Number.isInteger(b) || a > b || a < lo || b > hi) continue;
      out.push([a, b]);
    }
    out.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    const merged = [];
    for (const run of out) {
      const last = merged[merged.length - 1];
      if (last && run[0] <= last[1] + 1) last[1] = Math.max(last[1], run[1]);
      else merged.push([run[0], run[1]]);
    }
    return merged;
  }

  function filterFromJson(json) {
    if (!json || typeof json !== "object") return null;
    const parse = host.__CONSORSOFFICE_SHEET_GRID_UTILS__.parseRef;
    const parts = String(json.range ?? "").split(":");
    if (parts.length !== 2) return null;
    const p = parse(parts[0]);
    const q = parse(parts[1]);
    if (!p || !q) return null;
    // The engine normalizes the corners of a cell box; the page does the same for a saved payload.
    const range = {
      r1: Math.min(p.row, q.row),
      c1: Math.min(p.col, q.col),
      r2: Math.max(p.row, q.row),
      c2: Math.max(p.col, q.col),
    };
    const columns = [];
    if (Array.isArray(json.columns)) {
      const byCol = new Map();
      for (const column of json.columns) {
        if (!column || typeof column !== "object" || Array.isArray(column)) continue;
        if (!Number.isInteger(column.col) || column.col < range.c1 || column.col > range.c2 || byCol.has(column.col)) continue;
        byCol.set(column.col, structuredClone(column));
      }
      columns.push(...[...byCol.values()].sort((a, b) => a.col - b.col));
    }
    const out = {
      range,
      columns,
      hidden: filterRuns(json.hidden, range.r1 + 1, range.r2),
    };
    if (Array.isArray(json.hiddenButtons)) {
      const cols = [...new Set(json.hiddenButtons.filter((c) => Number.isInteger(c) && c >= range.c1 && c <= range.c2))].sort((a, b) => a - b);
      if (cols.length) out.hiddenButtons = cols;
    }
    return out;
  }

  // `whatIf` JSON (`{ scenarios, dataTables }`, PD-464): damaged types, out-of-grid or non-integer
  // positions, broken input cells, text over the limit and excess counts are dropped fail-closed.
  const MAX_WHATIF_SCENARIOS = 256;
  const MAX_WHATIF_CELLS = 32;
  const MAX_WHATIF_TABLES = 256;
  const MAX_WHATIF_TABLE_CELLS = 20000;
  const MAX_WHATIF_TEXT_CHARS = 1024;
  const WHATIF_MAX_ROWS = 1048576;
  const WHATIF_MAX_COLS = 16384;

  function whatIfCell(text) {
    if (typeof text !== "string") return null;
    const clean = text.trim().replaceAll("$", "");
    if (!clean || clean.includes("!")) return null;
    const match = /^([A-Za-z]{1,3})([1-9]\d{0,6})$/.exec(clean);
    if (!match) return null;
    let col = 0;
    for (const ch of match[1].toUpperCase()) col = col * 26 + ch.charCodeAt(0) - 64;
    const row = Number(match[2]);
    if (col < 1 || col > WHATIF_MAX_COLS || row < 1 || row > WHATIF_MAX_ROWS) return null;
    return { row, col, ref: match[1].toUpperCase() + row };
  }

  function whatIfText(value, { empty = "" } = {}) {
    if (value === undefined || value === null) return empty;
    if (typeof value !== "string" || value.includes("\0") || [...value].length > MAX_WHATIF_TEXT_CHARS) return null;
    return value;
  }

  function whatIfFromJson(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    let rawScenarios = [];
    if (raw.scenarios !== undefined && raw.scenarios !== null) {
      if (!Array.isArray(raw.scenarios)) return null;
      rawScenarios = raw.scenarios;
    }
    let rawTables = [];
    if (raw.dataTables !== undefined && raw.dataTables !== null) {
      if (!Array.isArray(raw.dataTables)) return null;
      rawTables = raw.dataTables;
    }
    const scenarios = [];
    for (const item of rawScenarios) {
      if (scenarios.length >= MAX_WHATIF_SCENARIOS) break;
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const name = whatIfText(item.name);
      if (!name) continue;
      const user = whatIfText(item.user);
      const comment = whatIfText(item.comment);
      if (user === null || comment === null) continue;
      const flagOf = (value) => (value === undefined || value === null ? false : typeof value === "boolean" ? value : null);
      const locked = flagOf(item.locked);
      const hidden = flagOf(item.hidden);
      if (locked === null || hidden === null) continue;
      const rawCells = item.cells === undefined || item.cells === null ? [] : item.cells;
      if (!Array.isArray(rawCells) || rawCells.length > MAX_WHATIF_CELLS) continue;
      const cells = [];
      let ok = true;
      for (const rawCell of rawCells) {
        if (!rawCell || typeof rawCell !== "object" || Array.isArray(rawCell)) {
          ok = false;
          break;
        }
        const at = whatIfCell(rawCell.ref);
        const value = whatIfText(rawCell.value);
        if (!at || value === null) {
          ok = false;
          break;
        }
        cells.push({ ref: at.ref, value });
      }
      if (!ok) continue;
      scenarios.push({ name, locked, hidden, user, comment, cells });
    }
    const dataTables = [];
    let sheetCells = 0;
    for (const item of rawTables) {
      if (dataTables.length >= MAX_WHATIF_TABLES) break;
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const { top, left, bottom, right } = item;
      if (![top, left, bottom, right].every((v) => Number.isInteger(v) && v >= 0)) continue;
      if (bottom <= top || right <= left || bottom >= WHATIF_MAX_ROWS || right >= WHATIF_MAX_COLS) continue;
      const cells = (bottom - top) * (right - left);
      if (!Number.isSafeInteger(cells) || cells <= 0 || cells > MAX_WHATIF_TABLE_CELLS || sheetCells + cells > MAX_WHATIF_TABLE_CELLS) continue;
      const rowText = item.rowInput === undefined || item.rowInput === null ? "" : item.rowInput;
      const colText = item.colInput === undefined || item.colInput === null ? "" : item.colInput;
      if (typeof rowText !== "string" || typeof colText !== "string") continue;
      const rowCell = rowText.trim() === "" ? { ref: "" } : whatIfCell(rowText);
      const colCell = colText.trim() === "" ? { ref: "" } : whatIfCell(colText);
      if (!rowCell || !colCell || (!rowCell.ref && !colCell.ref)) continue;
      const inside = (cell) => cell.ref && cell.row > top + 1 && cell.row <= bottom + 1 && cell.col > left + 1 && cell.col <= right + 1;
      if (inside(rowCell) || inside(colCell)) continue;
      sheetCells += cells;
      dataTables.push({ top, left, bottom, right, rowInput: rowCell.ref, colInput: colCell.ref });
    }
    return scenarios.length > 0 || dataTables.length > 0 ? { scenarios, dataTables } : null;
  }

  function refOf(r, c) {
    return host.__CONSORSOFFICE_SHEET_GRID_UTILS__.refOf(r, c);
  }

  const objApi = () => host.__CONSORSOFFICE_SHEET_LAYOUT_OBJECTS__;
  const trimUtf8 = (str, maxBytes) => (objApi() ? objApi().trimUtf8(str, maxBytes) : String(str ?? ""));
  const chartsFromJson = (rawList) => (objApi() ? objApi().chartsFromJson(rawList) : Array.isArray(rawList) ? structuredClone(rawList) : []);
  const parseImageHeader = (u8) => objApi()?.parseImageHeader(u8) ?? null;
  const normalizeImageAnchor = (raw, w, h) => objApi()?.normalizeImageAnchor(raw, w, h) ?? raw;
  const imagesFromJson = (rawList) => (objApi() ? objApi().imagesFromJson(rawList) : Array.isArray(rawList) ? structuredClone(rawList) : []);
  const shapesFromJson = (rawList) => (objApi() ? objApi().shapesFromJson(rawList) : Array.isArray(rawList) ? structuredClone(rawList) : []);
  const objectArrangeFromJson = (raw) => (objApi() ? objApi().objectArrangeFromJson(raw) : raw && typeof raw === "object" ? structuredClone(raw) : null);
  const validateObjectReferences = (layout) => (objApi()?.validateObjectReferences ? objApi().validateObjectReferences(layout) : layout);
  const notesFromJson = (rawList) => (objApi() ? objApi().notesFromJson(rawList) : Array.isArray(rawList) ? structuredClone(rawList) : []);
  const backgroundFromJson = (raw) => (objApi() ? objApi().backgroundFromJson(raw) : raw && typeof raw === "object" ? { ...raw } : null);

  const MAX_IGNORED_ERRORS = 4096;
  function ignoredErrorsFromJson(rawList) {
    if (!Array.isArray(rawList)) return [];
    const out = [];
    for (const raw of rawList) {
      if (out.length >= MAX_IGNORED_ERRORS) break;
      if (!raw || typeof raw !== "object") continue;
      const sqref = String(raw.sqref || raw.ref || "").trim();
      if (!sqref || sqref.length > 2048) continue;
      const evalError = raw.evalError === true;
      const numberStoredAsText = raw.numberStoredAsText === true;
      const formula = raw.formula === true;
      const formulaRange = raw.formulaRange === true;
      if (!evalError && !numberStoredAsText && !formula && !formulaRange) continue;
      const item = { sqref };
      if (evalError) item.evalError = true;
      if (numberStoredAsText) item.numberStoredAsText = true;
      if (formula) item.formula = true;
      if (formulaRange) item.formulaRange = true;
      out.push(item);
    }
    return out;
  }

  // Drops corrupt, out-of-range, duplicate or dangling table slicers as a decoded payload loads.
  // The pivot model owns the shared slicer bounds contract (`isValidSlicerSpec`).
  function sanitizeTableSlicers(tables) {
    const valid = host.__CONSORSOFFICE_SHEET_PIVOT_MODEL__?.isValidSlicerSpec;
    return tables.map((table) => {
      if (!table || typeof table !== "object" || Array.isArray(table)) return table;
      if (!Object.prototype.hasOwnProperty.call(table, "slicers")) return table;
      const width = Array.isArray(table.columns) ? table.columns.length : 0;
      const seen = new Set();
      const kept = Array.isArray(table.slicers) && valid && table.header !== false
        ? table.slicers.filter((slicer) => {
            if (!valid(slicer, width) || seen.has(slicer.col)) return false;
            seen.add(slicer.col);
            return true;
          })
        : [];
      const next = { ...table };
      if (kept.length > 0) next.slicers = kept;
      else delete next.slicers;
      return next;
    });
  }

  function fromJson(json) {
    const layout = blank();
    layout.merges = mergeRefsFromJson(json?.merges);
    layout.hiddenRows = normalizeRuns(json?.hiddenRows, MAX_ROW_INDEX);
    layout.hiddenCols = normalizeRuns(json?.hiddenCols, MAX_COL_INDEX);
    layout.rowHeights = host.__CONSORSOFFICE_SHEET_ROW_HEIGHT__.fromJson(json?.rowHeights);
    layout.defaultRowHeight = host.__CONSORSOFFICE_SHEET_ROW_HEIGHT__.defaultFromJson(json?.defaultRowHeight);
    layout.defaultColWidth = json?.defaultColWidth && typeof json.defaultColWidth === "object" ? { ...json.defaultColWidth } : null; // XLSX `defaultColWidth`, `baseColWidth`: kept so a save writes them back (PD-303)
    layout.defaultColPx = layout.defaultColWidth && Number.isInteger(json.defaultColPx) && json.defaultColPx >= MIN_COL_PX && json.defaultColPx <= MAX_DEFAULT_COL_PX ? json.defaultColPx : null; // the width the engine worked out for them (PD-305)
    layout.filter = json?.filter ? filterFromJson(json.filter) : null;
    layout.freeze = normalizeFreeze(json?.freeze);
    layout.tabColor = /^[0-9a-f]{6}$/i.test(json?.tabColor || "") ? json.tabColor.toLowerCase() : null;
    layout.veryHidden = json?.veryHidden === true;
    layout.hidden = json?.hidden === true || layout.veryHidden;
    layout.outline = outlineFromJson(json?.outline);
    layout.page = json?.page && Object.keys(json.page).length > 0 ? structuredClone(json.page) : null;
    layout.protect = normalizeProtectJson(json?.protect);
    layout.unlockedRows = normalizeRuns(json?.unlockedRows, MAX_ROW_INDEX);
    layout.unlockedCols = normalizeRuns(json?.unlockedCols, MAX_COL_INDEX);
    layout.tables = Array.isArray(json?.tables) ? sanitizeTableSlicers(structuredClone(json.tables)) : [];    layout.charts = chartsFromJson(json?.charts);
    layout.pivots = host.__CONSORSOFFICE_SHEET_PIVOT_MODEL__
      ? host.__CONSORSOFFICE_SHEET_PIVOT_MODEL__.pivotsFromJson(json?.pivots)
      : Array.isArray(json?.pivots)
        ? structuredClone(json.pivots)
        : [];
    layout.images = imagesFromJson(json?.images);
    layout.shapes = shapesFromJson(json?.shapes);
    layout.objectArrange = objectArrangeFromJson(json?.objectArrange);
    layout.notes = notesFromJson(json?.notes);
    layout.sparklines = Array.isArray(json?.sparklines?.groups) && json.sparklines.groups.length > 0 ? structuredClone(json.sparklines) : null; // PD-406
    layout.whatIf = whatIfFromJson(json?.whatIf); // PD-464
    layout.background = backgroundFromJson(json?.background); // PD-470
    layout.ignoredErrors = ignoredErrorsFromJson(json?.ignoredErrors); // PD-489
    validateObjectReferences(layout);
    return layout;
  }

  function getAll() {
    const out = {};
    for (const name of Object.keys(bySheet)) {
      const json = toJson(bySheet[name]);
      if (Object.keys(json).length > 0) out[name] = json;
    }
    return out;
  }


  function pruneObjectArrangeRefs(arrange, shapes, charts, images) {
    if (!arrange) return { arrange: null, changed: false };
    const objectIds = new Set([
      ...(shapes || []).map((s) => s.id),
      ...(charts || []).map((c) => c.id),
      ...(images || []).map((i) => i.id),
    ]);
    let live = (arrange.groups || []).map((g) => ({ ...g, members: [...(g.members || [])] }));
    for (let changedLoop = true; changedLoop;) {
      changedLoop = false;
      const known = new Set([...objectIds, ...live.map((g) => g.id)]);
      for (const g of live) {
        const members = [...new Set(g.members.filter((m) => known.has(m) && m !== g.id))];
        if (members.length !== g.members.length) {
          g.members = members;
          changedLoop = true;
        }
      }
      const dead = live.find((g) => g.members.length < 2);
      if (dead) {
        const heir = dead.members[0] || "";
        live = live.filter((g) => g !== dead);
        for (const g of live) g.members = [...new Set(g.members.map((m) => (m === dead.id ? heir : m)).filter(Boolean))];
        changedLoop = true;
      }
    }
    const groupIds = new Set(live.map((g) => g.id));
    const known = new Set([...objectIds, ...groupIds]);
    const order = (arrange.order || []).filter((id) => known.has(id));
    const hiddenIds = (arrange.hiddenIds || []).filter((id) => known.has(id));
    const transforms = Object.create(null);
    for (const id of Object.keys(arrange.transforms || {})) {
      if (objectIds.has(id)) transforms[id] = arrange.transforms[id];
    }
    const out = {};
    if (order.length) out.order = order;
    if (hiddenIds.length) out.hiddenIds = hiddenIds;
    if (Object.keys(transforms).length) out.transforms = transforms;
    if (live.length) out.groups = live;
    const next = Object.keys(out).length ? out : null;
    return { arrange: next, changed: JSON.stringify(next) !== JSON.stringify(arrange) };
  }

  function replaceAll(all) {
    const nextMap = Object.create(null);
    for (const name of Object.keys(all || {})) {
      const layout = fromJson(all[name]);
      if (!isEmpty(layout)) nextMap[name] = layout;
    }
    for (const name of Object.keys(bySheet)) delete bySheet[name];
    Object.assign(bySheet, nextMap);
    touch("*", { all: true });
  }

  // Replaces one sheet's layout with the JSON the engine answered.
  function setSheet(name, json) {
    const prev = bySheet[name];
    const prevCharts = json && json.charts === undefined ? prev?.charts : undefined;
    const prevPivots = json && json.pivots === undefined ? prev?.pivots : undefined;
    const prevImages = json && json.images === undefined ? prev?.images : undefined;
    const prevShapes = json && json.shapes === undefined ? prev?.shapes : undefined;
    const prevObjectArrange = json && json.objectArrange === undefined ? prev?.objectArrange : undefined;
    const prevNotes = json && json.notes === undefined ? prev?.notes : undefined;
    const prevSparklines = json && json.sparklines === undefined ? prev?.sparklines : undefined;
    const prevWhatIf = json && json.whatIf === undefined ? prev?.whatIf : undefined;
    const prevBackground = json && json.background === undefined ? prev?.background : undefined;
    const prevIgnoredErrors = json && json.ignoredErrors === undefined ? prev?.ignoredErrors : undefined;
    // The engine's answer to a row or column edit does not carry the default row height: the sheet keeps its own.
    const prevDefault = json && json.defaultRowHeight === undefined ? prev?.defaultRowHeight : null;
    let hydrated = json;
    if (Array.isArray(json?.images) && prev?.images?.length) {
      const byId = new Map(prev.images.map((im) => [im.id, im]));
      hydrated = {
        ...json,
        images: json.images.map((im) => {
          if (!im || typeof im !== "object" || im.imageId || im.data) return im;
          const old = byId.get(im.id);
          return old ? { imageId: old.imageId, naturalWidthPx: old.naturalWidthPx, naturalHeightPx: old.naturalHeightPx, ...im } : im;
        }),
      };
    }
    const layout = fromJson(hydrated);
    if (prevDefault) layout.defaultRowHeight = prevDefault;
    if (prevCharts?.length && layout.charts.length === 0) layout.charts = structuredClone(prevCharts);
    if (prevPivots?.length && layout.pivots.length === 0) layout.pivots = structuredClone(prevPivots);
    if (prevImages?.length && layout.images.length === 0) layout.images = structuredClone(prevImages);
    if (prevShapes?.length && layout.shapes.length === 0) layout.shapes = structuredClone(prevShapes);
    if (prevObjectArrange && !layout.objectArrange) layout.objectArrange = structuredClone(prevObjectArrange);
    // A fresh layout has no note index (`noteMap` is null), so the kept notes need none either.
    if (prevNotes?.length && layout.notes.length === 0) layout.notes = structuredClone(prevNotes);
    if (prevSparklines && !layout.sparklines) layout.sparklines = structuredClone(prevSparklines);
    if (prevWhatIf && !layout.whatIf) layout.whatIf = structuredClone(prevWhatIf);
    if (prevBackground && !layout.background) layout.background = { ...prevBackground };
    if (prevIgnoredErrors?.length && layout.ignoredErrors.length === 0) layout.ignoredErrors = structuredClone(prevIgnoredErrors);
    if (isEmpty(layout)) delete bySheet[name];
    else bySheet[name] = layout;
    touch("*", { sheet: name, all: true });
  }

  const chartsOf = (name) => bySheet[name]?.charts || [];
  function setCharts(name, charts) {
    const next = chartsFromJson(charts);
    const layout = entry(name);
    const before = layout.charts;
    const beforeArrange = layout.objectArrange;
    const pruned = pruneObjectArrangeRefs(beforeArrange, layout.shapes, next, layout.images);
    layout.charts = next;
    if (pruned.changed) layout.objectArrange = pruned.arrange;
    validateObjectReferences(layout);
    if (isEmpty(layout)) delete bySheet[name];
    if (pruned.changed) touch(["charts", "objectArrange"], { sheet: name, changes: [{ sheet: name, topic: "charts", before, after: next }, { sheet: name, topic: "objectArrange", before: beforeArrange, after: pruned.arrange }] });
    else touch("charts", { sheet: name, before, after: next });
  }

  const imagesOf = (name) => bySheet[name]?.images || [];
  function setImages(name, images) {
    const next = imagesFromJson(images);
    const layout = entry(name);
    const before = layout.images;
    const beforeArrange = layout.objectArrange;
    const pruned = pruneObjectArrangeRefs(beforeArrange, layout.shapes, layout.charts, next);
    layout.images = next;
    if (pruned.changed) layout.objectArrange = pruned.arrange;
    validateObjectReferences(layout);
    if (isEmpty(layout)) delete bySheet[name];
    if (pruned.changed) touch(["images", "objectArrange"], { sheet: name, changes: [{ sheet: name, topic: "images", before, after: next }, { sheet: name, topic: "objectArrange", before: beforeArrange, after: pruned.arrange }] });
    else touch("images", { sheet: name, before, after: next });
  }

  const shapesOf = (name) => bySheet[name]?.shapes || [];
  function setShapes(name, shapes) {
    const next = shapesFromJson(shapes);
    const layout = entry(name);
    const before = layout.shapes;
    const beforeArrange = layout.objectArrange;
    const pruned = pruneObjectArrangeRefs(beforeArrange, next, layout.charts, layout.images);
    layout.shapes = next;
    if (pruned.changed) layout.objectArrange = pruned.arrange;
    validateObjectReferences(layout);
    if (isEmpty(layout)) delete bySheet[name];
    if (pruned.changed) touch(["shapes", "objectArrange"], { sheet: name, changes: [{ sheet: name, topic: "shapes", before, after: next }, { sheet: name, topic: "objectArrange", before: beforeArrange, after: pruned.arrange }] });
    else touch("shapes", { sheet: name, before, after: next });
  }

  const objectArrangeOf = (name) => bySheet[name]?.objectArrange || null;
  function setObjectArrange(name, arrange) {
    const next = objectArrangeFromJson(arrange);
    const layout = entry(name);
    const before = layout.objectArrange;
    validateObjectReferences({ ...layout, objectArrange: next });
    layout.objectArrange = next;
    if (isEmpty(layout)) delete bySheet[name];
    touch("objectArrange", { sheet: name, before, after: next });
  }

  function setFloatingObjects(name, patch) {
    const layout = entry(name);
    const next = {
      charts: patch.charts !== undefined ? chartsFromJson(patch.charts) : layout.charts,
      images: patch.images !== undefined ? imagesFromJson(patch.images) : layout.images,
      shapes: patch.shapes !== undefined ? shapesFromJson(patch.shapes) : layout.shapes,
      objectArrange: patch.objectArrange !== undefined ? objectArrangeFromJson(patch.objectArrange) : layout.objectArrange,
    };
    const changes = [];
    const change = (topic, before, after) => changes.push({ sheet: name, topic, before, after });
    const nextCharts = patch.charts !== undefined ? chartsFromJson(patch.charts) : layout.charts;
    const nextImages = patch.images !== undefined ? imagesFromJson(patch.images) : layout.images;
    const nextShapes = patch.shapes !== undefined ? shapesFromJson(patch.shapes) : layout.shapes;
    const nextArrange = patch.objectArrange !== undefined ? objectArrangeFromJson(patch.objectArrange) : layout.objectArrange;
    validateObjectReferences({ ...layout, charts: nextCharts, images: nextImages, shapes: nextShapes, objectArrange: nextArrange });
    if (patch.charts !== undefined) {
      const before = layout.charts;
      layout.charts = nextCharts;
      change("charts", before, layout.charts);
    }
    if (patch.images !== undefined) {
      const before = layout.images;
      layout.images = nextImages;
      change("images", before, layout.images);
    }
    if (patch.shapes !== undefined) {
      const before = layout.shapes;
      layout.shapes = nextShapes;
      change("shapes", before, layout.shapes);
    }
    if (patch.objectArrange !== undefined) {
      const before = layout.objectArrange;
      layout.objectArrange = nextArrange;
      change("objectArrange", before, layout.objectArrange);
    }
    if (isEmpty(layout)) delete bySheet[name];
    touch(changes.map((c) => c.topic), { sheet: name, changes });
  }

  const notesOf = (name) => bySheet[name]?.notes || [];
  function setNotes(name, notes) {
    const next = notesFromJson(notes);
    const layout = entry(name);
    const before = layout.notes;
    layout.notes = next;
    layout.noteMap = null;
    if (isEmpty(layout)) delete bySheet[name];
    touch("notes", { sheet: name, before, after: next });
  }

  function noteAtRef(name, ref) {
    const layout = bySheet[name];
    if (!layout || layout.notes.length === 0 || !ref) return null;
    let map = layout.noteMap;
    if (!map) {
      map = new Map();
      for (let i = 0; i < layout.notes.length; i += 1) map.set(layout.notes[i].ref, layout.notes[i]);
      layout.noteMap = map;
    }
    const key = host.__CONSORSOFFICE_SHEET_UTILS__ ? host.__CONSORSOFFICE_SHEET_UTILS__.asciiUpperJs(ref) : String(ref).toUpperCase();
    return map.get(key) || null;
  }

  const pivotBoxes = new WeakMap();
  const pivotsOf = (name) => bySheet[name]?.pivots || [];
  function setPivots(name, pivots) {
    const model = host.__CONSORSOFFICE_SHEET_PIVOT_MODEL__;
    const next = model ? model.pivotsFromJson(pivots) : structuredClone(pivots || []);
    const layout = entry(name);
    const before = layout.pivots;
    if (model?.adoptPivotRuntime) {
      const raw = Array.isArray(pivots) ? pivots : [];
      for (let i = 0; i < next.length; i += 1) {
        if (before[i]) model.adoptPivotRuntime(before[i], next[i]);
        if (raw[i] && raw[i] !== before[i]) model.adoptPivotRuntime(raw[i], next[i]);
      }
    }
    layout.pivots = next;
    if (isEmpty(layout)) delete bySheet[name];
    touch("pivots", { sheet: name, before, after: next });
  }

  function parseRef1(refText) {
    const gridParse = host.__CONSORSOFFICE_SHEET_GRID_UTILS__?.parseRef;
    if (gridParse) return gridParse(refText);
    const p = host.__CONSORSOFFICE_SHEET_RULES__?.parseCell(refText);
    return p ? { row: p.row + 1, col: p.col + 1 } : null;
  }

  function pivotBox(pivot) {
    const loc = String(pivot?.location || "");
    const held = pivot && typeof pivot === "object" ? pivotBoxes.get(pivot) : null;
    if (held && held.location === loc) return held;
    const [rawA, rawB] = loc.split(":");
    const a = parseRef1(rawA);
    const b = parseRef1(rawB ?? rawA);
    const box = a && b
      ? { location: loc, r1: Math.min(a.row, b.row), c1: Math.min(a.col, b.col), r2: Math.max(a.row, b.row), c2: Math.max(a.col, b.col) }
      : { location: loc, r1: 1, c1: 1, r2: 0, c2: 0 };
    if (pivot && typeof pivot === "object") pivotBoxes.set(pivot, box);
    return box;
  }

  function pivotsIn(name, r1, c1, r2, c2) {
    return pivotsOf(name).filter((p) => {
      const b = pivotBox(p);
      return b.r2 >= b.r1 && b.r1 <= r2 && b.r2 >= r1 && b.c1 <= c2 && b.c2 >= c1;
    });
  }

  const pivotAt = (name, row1, col1) => pivotsIn(name, row1, col1, row1, col1)[0] || null;

  // ---- the auto filter ---------------------------------------------------------------------------
  const filterOf = (name) => bySheet[name]?.filter || null;

  // Sets (or with null removes) the sheet's filter.
  function setFilter(name, filter) {
    const layout = entry(name);
    const before = layout.filter;
    layout.filter = filter;
    layout.rows = null;
    if (isEmpty(layout)) delete bySheet[name];
    touch("filter", { sheet: name, before, after: filter });
  }

  // Sets the rows (1-based runs) the conditions of a table's own filter hide (PD-226).
  function setTableFilterHidden(name, tableName, runs) {
    const layout = bySheet[name];
    const table = layout?.tables?.find((t) => t.name === tableName);
    if (!table) return false;
    if (runs.length) table.filterHidden = runs.map((r) => [r[0], r[1]]);
    else delete table.filterHidden;
    layout.rows = null;
    touch(["tables", "filter"], { sheet: name, before: table, after: table });
    return true;
  }

  // Sets the conditions of a table's own filter (a list, empty for buttons without conditions; `null` for a table
  // without filter buttons) and the rows they hide.
  function setTableFilter(name, tableName, columns, runs) {
    const layout = bySheet[name];
    const table = layout?.tables?.find((t) => t.name === tableName);
    if (!table) return false;
    if (columns === null) {
      delete table.filter;
      delete table.hiddenButtons;
    } else {
      table.filter = columns;
    }
    if (runs?.length) table.filterHidden = runs.map((r) => [r[0], r[1]]);
    else delete table.filterHidden;
    layout.rows = null;
    touch(["tables", "filter"], { sheet: name, before: table, after: table });
    return true;
  }

  // Who owns the filter button of the header cell `row`, `col` of a sheet (PD-232, PD-237): a table's name for a table with filter buttons whose
  // header row has the cell (unless `hiddenButtons` hides that column's button), `null` for the sheet's filter when its header row has it
  // (unless `hiddenButtons` hides it), `undefined` for a cell with no button. The grid draws the button and the panel opens by this answer.
  function filterOwnerAt(name, row, col) {
    const table = host.__CONSORSOFFICE_SHEET_TABLE_STYLE__?.tableAt(name, row, col);
    if (table && table.header !== false && Array.isArray(table.filter) && tableBox(table).r1 === row) {
      return table.hiddenButtons?.includes(col) ? undefined : table.name;
    }
    const f = bySheet[name]?.filter;
    if (f && row === f.range.r1 && col >= f.range.c1 && col <= f.range.c2) {
      return f.hiddenButtons?.includes(col) ? undefined : null;
    }
    return undefined;
  }

  // Clears the conditions of a table's own filter and the rows they hide (the table keeps its filter buttons).
  // True when there was anything to clear.
  function clearTableFilter(name, tableName) {
    const layout = bySheet[name];
    const table = layout?.tables?.find((t) => t.name === tableName);
    if (!table || (!table.filter?.length && !table.filterHidden?.length)) return false;
    if (table.filter) table.filter = [];
    delete table.filterHidden;
    layout.rows = null;
    touch(["tables", "filter"], { sheet: name, before: table, after: table });
    return true;
  }

  // ---- the tables (PD-224) ----------------------------------------------------------------------------------------
  const tablesOf = (name) => bySheet[name]?.tables || [];

  // A table's rectangle `{ range, r1, c1, r2, c2 }` (1-based), parsed once per range text; `r2 < r1` for a range that is none.
  const boxes = new WeakMap();
  function tableBox(table) {
    const held = boxes.get(table);
    if (held && held.range === table.range) return held;
    const parse = host.__CONSORSOFFICE_SHEET_GRID_UTILS__.parseRef;
    const [a, b] = String(table.range).split(":").map((ref) => parse(ref));
    const box = a && b ? { range: table.range, r1: a.row, c1: a.col, r2: b.row, c2: b.col } : { range: table.range, r1: 1, c1: 1, r2: 0, c2: 0 };
    boxes.set(table, box);
    return box;
  }

  // The tables of the sheet that share a cell with the rectangle `r1..r2` by `c1..c2`.
  function tablesIn(name, r1, c1, r2, c2) {
    return tablesOf(name).filter((t) => {
      const b = tableBox(t);
      return b.r2 >= b.r1 && b.r1 <= r2 && b.r2 >= r1 && b.c1 <= c2 && b.c2 >= c1;
    });
  }

  // Replaces the tables of a sheet (the page's own changes to them: a new table, a new style, a new size); one version step.
  function setTables(name, tables) {
    const layout = entry(name);
    const before = layout.tables;
    layout.tables = tables;
    layout.rows = null;
    if (isEmpty(layout)) delete bySheet[name];
    touch("tables", { sheet: name, before, after: tables });
  }

  // A header cell holds the text of its name: a formula typed there is fixed as the text of its result, as the
  // spreadsheet program does. `map` is the sheet's cell model, whose formula cells already hold their values.
  // True when a cell changed.
  function settleTableHeaders(map, name) {
    let changed = false;
    for (const t of tablesIn(name, 1, 1, 1048576, 16384)) {
      if (!t.header || !map) continue;
      const [from, to] = String(t.range).split(":").map((ref) => host.__CONSORSOFFICE_SHEET_GRID_UTILS__.parseRef(ref));
      for (let c = from.col; c <= to.col; c += 1) {
        const entry = map[refOf(from.row, c)];
        if (entry && String(entry.formula || "").startsWith("=")) {
          entry.formula = "";
          changed = true;
        }
      }
    }
    return changed;
  }

  // ---- the column names of a table follow its header cells (PD-225) ----------------------------------------------
  // `columns` of a table is what structured references are resolved against. A header cell the user changes names its
  // column anew: the list says which columns got a new name, the page rewrites the formulas that name them with the engine
  // (`tableColumn`) and then sets the name here. A header seen for the first time (a file just opened) only becomes the
  // baseline, and a header that is empty, a formula, over 255 characters or the name of another column of the table is left
  // to the engine, which repairs such names when the file is written.
  const seenHeaders = new Map();

  function tableColumnRenames(stores) {
    const renames = [];
    const parse = host.__CONSORSOFFICE_SHEET_GRID_UTILS__.parseRef;
    for (const name of Object.keys(bySheet)) {
      const map = stores?.[name];
      for (const t of tablesOf(name)) {
        if (!t.header || !map) continue;
        const from = parse(String(t.range).split(":")[0]);
        if (!from) continue;
        t.columns.forEach((column, i) => {
          const cell = map[refOf(from.row, from.col + i)];
          const text = String(cell?.value ?? "");
          const key = name + "|" + t.name + "|" + i;
          const before = seenHeaders.get(key);
          seenHeaders.set(key, text);
          const same = (other) => other.toLowerCase() === text.toLowerCase();
          if (before === undefined || text === before || text === column || text === "" || String(cell?.formula || "").startsWith("=")) return;
          if (Array.from(text).length > MAX_TABLE_NAME || t.columns.some((other, j) => j !== i && same(other))) return;
          renames.push({ sheet: name, table: t.name, index: i, from: column, to: text });
        });
      }
    }
    return renames;
  }

  // Forgets the header texts seen: a document opened or closed starts its tables afresh (the next look is a baseline).
  const resetTableHeaders = () => seenHeaders.clear();

  // Gives column `index` of the table the name `columnName`; true when it changed.
  function setTableColumn(sheet, table, index, columnName) {
    const t = tablesOf(sheet).find((x) => x.name === table);
    if (!t || index < 0 || index >= t.columns.length || t.columns[index] === columnName) return false;
    const before = t.columns[index];
    t.columns[index] = columnName;
    touch("tables", { sheet, before, after: columnName });
    return true;
  }

  // The table of that name on any sheet, or the table of `sheet` that has the cell (1-based row and column).
  function tableNamed(name) {
    const folded = String(name).toLowerCase();
    for (const sheet of Object.keys(bySheet)) {
      const found = tablesOf(sheet).find((t) => String(t.name).toLowerCase() === folded);
      if (found) return found;
    }
    return null;
  }

  const tableAt = (sheet, row, col) => tablesIn(sheet, row, col, row, col)[0] || null;

  const MAX_TABLE_NAME = 255;

  // `tables` of a copied sheet with names that no table of `layouts` (sheet name -> layout JSON) has: `Name_2`, `Name_3`, ...
  // cut so that the name keeps within the 255 characters a file allows.
  function copiedTables(tables, layouts) {
    const taken = new Set();
    for (const json of Object.values(layouts || {})) for (const t of json?.tables || []) taken.add(String(t.name).toLowerCase());
    return structuredClone(tables).map((t) => {
      let name = t.name;
      for (let n = 2; taken.has(name.toLowerCase()); n += 1) {
        const suffix = "_" + n;
        name = Array.from(t.name).slice(0, MAX_TABLE_NAME - suffix.length).join("") + suffix;
      }
      taken.add(name.toLowerCase());
      return { ...t, name };
    });
  }

  // ---- the view: frozen panes, tab colour and groups (PD-208) -------------------------------------
  const freezeOf = (name) => bySheet[name]?.freeze || null;
  const tabColorOf = (name) => bySheet[name]?.tabColor || null;
  const outlineOf = (name) => bySheet[name]?.outline || null;
  const hiddenOf = (name) => bySheet[name]?.hidden === true;
  const veryHiddenOf = (name) => bySheet[name]?.veryHidden === true;

  function setView(name, key, value) {
    const layout = entry(name);
    const before = layout[key];
    layout[key] = value;
    layout.rows = null;
    if (isEmpty(layout)) delete bySheet[name];
    touch(key, { sheet: name, before, after: value });
  }

  const MAX_FREEZE_ROWS = 1000, MAX_FREEZE_COLS = 100;
  const freezeAxis = (v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.trunc(v) : 0);
  const normalizeFreeze = (f) => {
    const rows = freezeAxis(f?.rows), cols = freezeAxis(f?.cols);
    if (rows > MAX_FREEZE_ROWS || cols > MAX_FREEZE_COLS) return null;
    return rows > 0 || cols > 0 ? { rows, cols } : null;
  };
  const setFreeze = (name, freeze) => setView(name, "freeze", normalizeFreeze(freeze));
  // The colour of the sheet's tab as "rrggbb", null for none (PD-229).
  const setTabColor = (name, rgb) => setView(name, "tabColor", /^[0-9a-f]{6}$/i.test(rgb || "") ? rgb.toLowerCase() : null);
  const setHiddenSheet = (name, hidden) => setView(name, "hidden", hidden === true);
  // The page setup of the sheet (`sheet-page.js`): the engine's `page` JSON, null for the default.
  const pageOf = (name) => bySheet[name]?.page || null;
  const setPage = (name, page) => setView(name, "page", page && Object.keys(page).length > 0 ? structuredClone(page) : null);
  // The protection of the sheet (`sheet-protect.js`): the engine's `protect` JSON, null for none.
  const protectOf = (name) => bySheet[name]?.protect || null;
  const setProtect = (name, protect) => setView(name, "protect", normalizeProtectJson(protect));
  // Rows and columns whose own format is unlocked, as runs.
  const unlockedOf = (name, axis) => bySheet[name]?.[axis === "row" ? "unlockedRows" : "unlockedCols"] || [];
  const setUnlocked = (name, axis, runs) => setView(name, axis === "row" ? "unlockedRows" : "unlockedCols", normalizeRuns(runs, axis === "row" ? MAX_ROW_INDEX : MAX_COL_INDEX));
  // The heights a user set (`sheet-row-height.js`): a `Map` of the row to points, replaced whole.
  const rowHeightsOf = (name) => bySheet[name]?.rowHeights || null;
  const setRowHeights = (name, map) => setView(name, "rowHeights", map);
  // The default row height in points (`sheet-row-height.js`), null for the grid's own: the height of every row with none of its own.
  const defaultRowHeightOf = (name) => bySheet[name]?.defaultRowHeight ?? null;
  const setDefaultRowHeight = (name, pt) => setView(name, "defaultRowHeight", host.__CONSORSOFFICE_SHEET_ROW_HEIGHT__.defaultFromJson([pt]));
  const setOutline = (name, outline) => setView(name, "outline", outlineFromJson(outline));
  const sparklinesOf = (name) => bySheet[name]?.sparklines || null, setSparklines = (name, value) => setView(name, "sparklines", Array.isArray(value?.groups) && value.groups.length > 0 ? value : null); // the engine's `sparklines` JSON, null for none (PD-406)

  // The scenarios and data tables of a sheet (`{ scenarios: [...], dataTables: [...] }`), null for none (PD-464).
  const whatIfOf = (name) => bySheet[name]?.whatIf || null;
  const setWhatIf = (name, value) => setView(name, "whatIf", whatIfFromJson(value));
  // The worksheet page background picture (`{ mime, imageId, widthPx, heightPx }`), null for none (PD-470).
  const backgroundOf = (name) => bySheet[name]?.background || null;
  const setBackground = (name, value) => setView(name, "background", value ? backgroundFromJson(value) : null);
  const ignoredErrorsOf = (name) => bySheet[name]?.ignoredErrors || [];
  const setIgnoredErrors = (name, value) => setView(name, "ignoredErrors", ignoredErrorsFromJson(value));

  // ---- how a row or column edit moves a position (the engine moves the formulas) -----------------
  // `edit` is `{ axis: "row"|"col", op: "insert"|"delete", at, count }`, `at` 1-based.
  function mapIndex(edit, i) {
    if (i < edit.at) return i;
    if (edit.op === "insert") return i + edit.count;
    return i >= edit.at + edit.count ? i - edit.count : null;
  }

  // `ref` after the edit; null when a deletion removes it.
  function remapRef(edit, ref) {
    const p = host.__CONSORSOFFICE_SHEET_GRID_UTILS__.parseRef(ref);
    if (!p) return ref;
    const scope = edit.axis === "row" ? edit.cols : edit.rows;
    const across = edit.axis === "row" ? p.col : p.row;
    if (scope && (across < scope[0] || across > scope[1])) return ref;
    const row = edit.axis === "row" ? mapIndex(edit, p.row) : p.row;
    const col = edit.axis === "col" ? mapIndex(edit, p.col) : p.col;
    return row === null || col === null ? null : refOf(row, col);
  }

  function mapSpanEnd(edit, i, isHi) {
    if (i < edit.at) return i;
    if (edit.op === "insert") return i + edit.count;
    if (i >= edit.at + edit.count) return i - edit.count;
    return isHi ? edit.at - 1 : edit.at;
  }

  function remapBoxToken(edit, tokA, tokB) {
    const parse = host.__CONSORSOFFICE_SHEET_GRID_UTILS__.parseRef;
    const p1 = parse(tokA);
    const p2 = parse(tokB);
    if (!p1 || !p2) return null;
    let r1 = Math.min(p1.row, p2.row);
    let r2 = Math.max(p1.row, p2.row);
    let c1 = Math.min(p1.col, p2.col);
    let c2 = Math.max(p1.col, p2.col);
    const scope = edit.axis === "row" ? edit.cols : edit.rows;
    const acrossLo = edit.axis === "row" ? c1 : r1;
    const acrossHi = edit.axis === "row" ? c2 : r2;
    if (scope && (acrossLo < scope[0] || acrossHi > scope[1])) {
      return refOf(r1, c1) + ":" + refOf(r2, c2);
    }
    if (edit.axis === "row") {
      if (edit.op === "insert") {
        if (edit.at <= r1) { r1 += edit.count; r2 += edit.count; }
        else if (edit.at <= r2) { r2 += edit.count; }
      } else {
        r1 = mapSpanEnd(edit, r1, false);
        r2 = mapSpanEnd(edit, r2, true);
        if (r1 > r2 || r1 < 1) return null;
      }
    } else if (edit.op === "insert") {
      if (edit.at <= c1) { c1 += edit.count; c2 += edit.count; }
      else if (edit.at <= c2) { c2 += edit.count; }
    } else {
      c1 = mapSpanEnd(edit, c1, false);
      c2 = mapSpanEnd(edit, c2, true);
      if (c1 > c2 || c1 < 1) return null;
    }
    if (r1 > 1048576 || c1 > 16384) return null;
    r2 = Math.min(r2, 1048576);
    c2 = Math.min(c2, 16384);
    const a = refOf(r1, c1);
    const b = refOf(r2, c2);
    return a === b ? a : a + ":" + b;
  }

  function remapSqref(edit, sqref) {
    const tokens = String(sqref || "").trim().split(/\s+/).filter(Boolean);
    const out = [];
    for (const tok of tokens) {
      const clean = tok.replaceAll("$", "").toUpperCase();
      const colon = clean.indexOf(":");
      const mapped = colon < 0
        ? remapRef(edit, clean)
        : remapBoxToken(edit, clean.slice(0, colon), clean.slice(colon + 1));
      if (mapped) out.push(mapped);
    }
    return out.join(" ");
  }

  function applyEdit(name, edit) {
    const layout = bySheet[name];
    if (!layout || !edit) return false;
    let changed = false;
    if (Array.isArray(layout.ignoredErrors) && layout.ignoredErrors.length > 0) {
      const nextIgnored = [];
      for (const item of layout.ignoredErrors) {
        const mapped = remapSqref(edit, item.sqref);
        if (!mapped) {
          changed = true;
          continue;
        }
        if (mapped !== item.sqref) changed = true;
        nextIgnored.push(mapped === item.sqref ? item : { ...item, sqref: mapped });
      }
      if (changed) {
        const before = layout.ignoredErrors;
        layout.ignoredErrors = nextIgnored;
        if (isEmpty(layout)) delete bySheet[name];
        touch("ignoredErrors", { sheet: name, before, after: nextIgnored });
      }
    }
    return changed;
  }

  host.__CONSORSOFFICE_SHEET_LAYOUT__ = {
    mapIndex, remapRef, remapSqref, applyEdit, get: (name) => bySheet[name] || null, version: () => version, onChange,
    isEmpty, runContains, runAt, addRun, removeRun, hiddenBefore, hiddenTotal, visibleToIndex,
    mergeAt, mergesIn, addMerge, addMerges, removeMerges, setHidden, rowHidden, rowsHiddenBefore, rowsHiddenTotal, rowAtVisible,
    tablesOf, tablesIn, tableBox, setTables, settleTableHeaders, tableColumnRenames, resetTableHeaders, tableNamed, tableAt, setTableColumn, copiedTables,
    filterOf, setFilter, setTableFilterHidden, setTableFilter, filterOwnerAt, hiddenRunsOf, sameHiddenRuns, NO_RUNS, clearTableFilter, filterToJson,
    colHidden, hiddenColRuns, freezeOf, setFreeze, MAX_FREEZE_ROWS, MAX_FREEZE_COLS, tabColorOf, setTabColor, hiddenOf, veryHiddenOf, setHiddenSheet,
    outlineOf, setOutline, outlineFromJson, rowHeightsOf, setRowHeights, defaultRowHeightOf, setDefaultRowHeight, defaultColPxOf: (name) => bySheet[name]?.defaultColPx || host.__CONSORSOFFICE_SHEET_DEFAULT_FONT__?.colPx() || DEFAULT_COL_PX, DEFAULT_COL_PX, pageOf, setPage, protectOf, setProtect, unlockedOf, setUnlocked,
    getAll, replaceAll, setSheet, toJson, chartsOf, setCharts, pivotsOf, setPivots, pivotBox, pivotsIn, pivotAt,
    imagesOf, setImages, shapesOf, setShapes, objectArrangeOf, setObjectArrange, setFloatingObjects, notesOf, setNotes, noteAtRef, sparklinesOf, setSparklines, whatIfOf, setWhatIf, backgroundOf, setBackground, ignoredErrorsOf, setIgnoredErrors, backgroundFromJson, parseImageHeader, normalizeImageAnchor, trimUtf8,
    MAX_MERGES, MAX_IGNORED_ERRORS, MAX_CHARTS_PER_SHEET, MAX_CHART_SERIES, CHART_TYPES, CHART_LEGENDS,
    MAX_IMAGES_PER_SHEET, MAX_IMAGES_WORKBOOK, MAX_SINGLE_IMAGE_BYTES, MAX_TOTAL_IMAGE_BYTES,
    MAX_SHAPES_PER_SHEET, MAX_SHAPES_WORKBOOK, MAX_SHAPE_TEXT_BYTES,
    MAX_NOTES_PER_SHEET, MAX_NOTES_WORKBOOK, MAX_NOTE_AUTHOR_BYTES, MAX_NOTE_TEXT_BYTES, EMU_PER_PX,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
