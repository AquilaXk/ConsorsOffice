(function (host) {
  "use strict";

  // 이동 옵션 (Go To Special) of the sheet window (PD-391): which cells of a selection, or of the used range, are notes, constants,
  // formulas, blanks, the current region or array, the last cell, or in shown rows and columns. Pure functions of a small view of
  // the sheet. The cells found are returned as rectangles that the multi-range selection can take: runs of a row joined
  // under each other, at most `MAX_RANGES` of them (a result that needs more is refused, never cut).
  // Not covered: objects, row and column differences, precedents and dependents, conditional formats and validation, which
  // need the engine's dependency graph or the layers of the sheet.

  const MAX_RANGES = 64;
  // The blank search walks every cell of the scope, and every kind collects the cells it finds: past this many cells the
  // search is refused. The shown-cell search crosses row runs with column runs and walks rows and columns only.
  const MAX_SCAN_CELLS = 1000000;
  const MAX_GRAPH_DEPTH = 32;
  const MAX_ROWS = 1048576;
  const MAX_COLS = 16384;

  const KINDS = Object.freeze([
    "notes", "constants", "formulas", "blanks", "region", "array", "last", "visible",
    "objects", "rowDiff", "colDiff", "precedents", "dependents", "condFmt", "validation",
  ]);
  const VALUE_TYPES = Object.freeze(["number", "text", "logical", "error"]);
  const LOCAL_CELL_REF = /(?<![\p{L}\p{N}_.$!])(?:((?:'(?:[^']|'')+'|[\p{L}_][\p{L}\p{N}_.]*))!)?\$?([A-Za-z]{1,3})\$?(\d{1,7})(?::\$?([A-Za-z]{1,3})\$?(\d{1,7}))?(?![\p{L}\p{N}_.(])/gu;

  const isInt = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
  const validBox = (box, maxRows, maxCols) =>
    Boolean(box) && typeof box === "object" && !Array.isArray(box)
    && isInt(box.r1, 1, maxRows) && isInt(box.r2, 1, maxRows)
    && isInt(box.c1, 1, maxCols) && isInt(box.c2, 1, maxCols)
    && box.r1 <= box.r2 && box.c1 <= box.c2;

  function colToIndex(letters) {
    return host.__CONSORSOFFICE_SHEET_REFS__.colIndex(String(letters || "").toUpperCase());
  }

  function sameSheetPrefix(prefix, sheetName) {
    if (!prefix) return true;
    if (!sheetName) return false;
    const clean = prefix.startsWith("'") ? prefix.slice(1, -1).replaceAll("''", "'") : prefix;
    return clean.toLowerCase() === String(sheetName).toLowerCase();
  }

  // Formula text without string literals (`"A1"`) or structured-reference brackets (`Table1[A1]`), so a cell-like
  // name inside either is not read as a reference.
  function formulaRefText(formula) {
    let out = "";
    let quoted = false;
    let brackets = 0;
    for (let i = 0; i < formula.length; i += 1) {
      const ch = formula[i];
      if (quoted) {
        if (ch === '"') {
          if (formula[i + 1] === '"') {
            out += "  ";
            i += 1;
          } else {
            quoted = false;
            out += " ";
          }
        } else out += " ";
        continue;
      }
      if (ch === '"') {
        quoted = true;
        out += " ";
      } else if (ch === "[") {
        brackets += 1;
        out += " ";
      } else if (ch === "]" && brackets > 0) {
        brackets -= 1;
        out += " ";
      } else out += brackets > 0 ? " " : ch;
    }
    return out;
  }

  // Extract local-sheet cell references from a formula text as `{ r1, c1, r2, c2 }` boxes.
  function formulaLocalBoxes(formula, sheetName, maxRows, maxCols) {
    const out = [];
    if (!formula || typeof formula !== "string" || !formula.startsWith("=")) return out;
    const seen = new Set();
    for (const m of formulaRefText(formula).matchAll(LOCAL_CELL_REF)) {
      if (!sameSheetPrefix(m[1], sheetName)) continue;
      const c1 = colToIndex(m[2]);
      const r1 = Number(m[3]);
      const c2 = m[4] ? colToIndex(m[4]) : c1;
      const r2 = m[5] ? Number(m[5]) : r1;
      if (r1 < 1 || c1 < 1 || r2 < 1 || c2 < 1 || r1 > maxRows || r2 > maxRows || c1 > maxCols || c2 > maxCols) continue;
      const box = { r1: Math.min(r1, r2), c1: Math.min(c1, c2), r2: Math.max(r1, r2), c2: Math.max(c1, c2) };
      const key = box.r1 + ":" + box.c1 + ":" + box.r2 + ":" + box.c2;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(box);
    }
    return out;
  }

  function cellComparable(entry) {
    if (!entry) return "";
    if (entry.formula) return "F:" + String(entry.formula).trim().toUpperCase();
    return "V:" + String(entry.value ?? "");
  }

  const isFilled = (entry) => Boolean(entry) && (Boolean(entry.formula) || (entry.value !== undefined && entry.value !== null && entry.value !== ""));

  // The type of what a cell shows: a number, text, a logical value or an error.
  function valueTypeOf(entry, inferTag) {
    const tag = entry.t && entry.t !== "f" ? entry.t : inferTag(String(entry.value ?? ""));
    return tag === "n" ? "number" : tag === "b" ? "logical" : tag === "e" ? "error" : "text";
  }

  const inRect = (r, row, col) => row >= r.r1 && row <= r.r2 && col >= r.c1 && col <= r.c2;
  const inAny = (rects, row, col) => rects.some((r) => inRect(r, row, col));

  // A cell is one number, `row * STRIDE + col` (the sheet has 16,384 columns), so a list of cells is a flat array of numbers
  // that sorts by row and then column with one subtraction, and a found cell costs no pair of its own.
  const STRIDE = 32768;
  const keyOf = (row, col) => row * STRIDE + col;
  const rowOfKey = (key) => Math.floor(key / STRIDE);

  const validCellKey = (key) => {
    if (!Number.isInteger(key) || key < 0) return false;
    const row = Math.floor(key / STRIDE);
    const col = key - row * STRIDE;
    return row >= 1 && row <= MAX_ROWS && col >= 1 && col <= MAX_COLS;
  };

  // Joins cells (keys of `keyOf`) into rectangles: the runs of each row, then runs with the same columns on the next row.
  function rectsOf(cells) {
    if (!Array.isArray(cells)) return [];
    const sorted = cells.filter(validCellKey).sort((a, b) => a - b);
    const open = new Map();
    const done = [];
    let rowStart = 0;
    while (rowStart < sorted.length) {
      const row = rowOfKey(sorted[rowStart]);
      const rowLimit = (row + 1) * STRIDE;
      let rowEnd = rowStart;
      while (rowEnd < sorted.length && sorted[rowEnd] < rowLimit) rowEnd += 1;
      const runs = [];
      for (let i = rowStart; i < rowEnd; i += 1) {
        const col = sorted[i] - row * STRIDE;
        const last = runs[runs.length - 1];
        if (last && last.c2 === col - 1) last.c2 = col;
        else if (!last || last.c2 !== col) runs.push({ c1: col, c2: col });
      }
      const next = new Map();
      for (const run of runs) {
        const key = run.c1 + ":" + run.c2;
        const above = open.get(key);
        if (above && above.r2 === row - 1) {
          above.r2 = row;
          next.set(key, above);
          open.delete(key);
        } else {
          next.set(key, { r1: row, c1: run.c1, r2: row, c2: run.c2 });
        }
      }
      for (const rect of open.values()) done.push(rect);
      open.clear();
      for (const [key, rect] of next) open.set(key, rect);
      rowStart = rowEnd;
    }
    for (const rect of open.values()) done.push(rect);
    return done.sort((a, b) => a.r1 - b.r1 || a.c1 - b.c1);
  }

  // The runs `[first, last]` of `from..to` whose rows or columns `hidden` does not hide; `null` as soon as there are more than
  // `max` of them (the caller would refuse the result anyway).
  function shownRuns(from, to, hidden, max) {
    const runs = [];
    for (let i = from; i <= to; i += 1) {
      if (hidden(i)) continue;
      const last = runs[runs.length - 1];
      if (last && last[1] === i - 1) last[1] = i;
      else if (runs.length >= max) return null;
      else runs.push([i, i]);
    }
    return runs;
  }

  // The region around a cell: the bounding box of the filled cells that touch it, each other or the box (the Ctrl+* region).
  // The box is the smallest one that holds the cell and has no filled cell on the line just outside it (corners included), so
  // each side grows as long as its next line holds one, and the sides repeat until none grows. A side that grew one line per
  // pass made a block of N rows cost N passes of a scan along the whole left and right edge, quadratic in the block's height.
  function regionAround(view, row, col) {
    if (!view || typeof view !== "object"
      || !isInt(view.maxRows, 1, MAX_ROWS) || !isInt(view.maxCols, 1, MAX_COLS)
      || typeof view.isFilled !== "function"
      || !isInt(row, 1, view.maxRows) || !isInt(col, 1, view.maxCols)) return null;
    const box = { r1: row, c1: col, r2: row, c2: col };
    let probes = 0;
    let exhausted = false;
    const filledAt = (r, c) => {
      if (r < 1 || c < 1 || r > view.maxRows || c > view.maxCols) return false;
      if (exhausted) return false;
      probes += 1;
      if (probes > MAX_SCAN_CELLS) {
        exhausted = true;
        return false;
      }
      try {
        return view.isFilled(r, c) === true;
      } catch {
        exhausted = true;
        return false;
      }
    };
    const rowHolds = (at, from, to) => {
      for (let c = Math.max(1, from); c <= to; c += 1) {
        if (exhausted) return false;
        if (filledAt(at, c)) return true;
      }
      return false;
    };
    const colHolds = (at, from, to) => {
      for (let r = Math.max(1, from); r <= to; r += 1) {
        if (exhausted) return false;
        if (filledAt(r, at)) return true;
      }
      return false;
    };
    for (let grew = true; grew && !exhausted; ) {
      grew = false;
      while (rowHolds(box.r1 - 1, box.c1 - 1, box.c2 + 1)) {
        box.r1 -= 1;
        grew = true;
      }
      while (rowHolds(box.r2 + 1, box.c1 - 1, box.c2 + 1)) {
        box.r2 += 1;
        grew = true;
      }
      while (colHolds(box.c1 - 1, box.r1 - 1, box.r2 + 1)) {
        box.c1 -= 1;
        grew = true;
      }
      while (colHolds(box.c2 + 1, box.r1 - 1, box.r2 + 1)) {
        box.c2 += 1;
        grew = true;
      }
    }
    return exhausted ? null : box;
  }

  // `view`: `{ maxRows, maxCols, usedRows, usedCols, forEachEntry(visit(row, col, entry)), isFilled(row, col), hasNote(row, col),
  // rowHidden(row), colHidden(col), arrayAt(row, col), inferTag }`. `options`: `{ kind, types, scope, active }` where `scope` is the
  // selected rectangles (null for the whole used range), `active` the `{ row, col }` of the active cell and `types` the value
  // types a constants or formulas search keeps. Answers `{ ranges }` (empty when nothing matches) or `{ error }`.
  function findSpecial(view, options) {
    try {
      return findSpecialChecked(view, options);
    } catch {
      return { error: "view" };
    }
  }

  function findSpecialChecked(view, options) {
    if (!view || typeof view !== "object" || Array.isArray(view)) return { error: "view" };
    if (!options || typeof options !== "object" || Array.isArray(options)) return { error: "options" };
    const kind = options.kind;
    if (!KINDS.includes(kind)) return { error: "kind" };
    const maxRows = view.maxRows;
    const maxCols = view.maxCols;
    if (!isInt(maxRows, 1, MAX_ROWS) || !isInt(maxCols, 1, MAX_COLS)) return { error: "view" };
    if (!isInt(view.usedRows, 0, maxRows) || !isInt(view.usedCols, 0, maxCols)) return { error: "view" };
    if (view.sheetName !== undefined && typeof view.sheetName !== "string") return { error: "view" };
    const types = options.types === undefined ? VALUE_TYPES : options.types;
    if (!Array.isArray(types) || types.length > VALUE_TYPES.length
      || !types.every((type) => typeof type === "string" && VALUE_TYPES.includes(type))) return { error: "types" };
    const scope = options.scope === undefined ? null : options.scope;
    if (scope !== null) {
      if (!Array.isArray(scope) || scope.length > MAX_RANGES) return { error: "scope" };
      for (const box of scope) if (!validBox(box, maxRows, maxCols)) return { error: "scope" };
    }
    const active = options.active === undefined ? { row: 1, col: 1 } : options.active;
    if (!active || typeof active !== "object" || Array.isArray(active)
      || !isInt(active.row, 1, maxRows) || !isInt(active.col, 1, maxCols)) return { error: "active" };
    const used = { r1: 1, c1: 1, r2: Math.max(1, view.usedRows), c2: Math.max(1, view.usedCols) };
    const focused = Boolean(scope && scope.length > 0);
    const area = focused ? scope : [used];
    const keepTypes = new Set(types);
    const cells = [];
    let overflow = false;
    const take = (row, col) => {
      if (cells.length >= MAX_SCAN_CELLS) {
        overflow = true;
        return;
      }
      cells.push(keyOf(row, col));
    };
    const need = (name) => typeof view[name] === "function";

    if (kind === "region") {
      if (!need("isFilled")) return { error: "view" };
      const box = regionAround(view, active.row, active.col);
      return box ? { ranges: [box] } : { error: "scope" };
    }
    if (kind === "array") {
      if (!need("arrayAt")) return { error: "view" };
      const area2 = view.arrayAt(active.row, active.col);
      if (area2 === null || area2 === undefined) return { ranges: [] };
      if (typeof area2 !== "object" || !isInt(area2.r0, 1, maxRows) || !isInt(area2.r1, 1, maxRows)
        || !isInt(area2.c0, 1, maxCols) || !isInt(area2.c1, 1, maxCols)
        || area2.r0 > area2.r1 || area2.c0 > area2.c1) return { error: "view" };
      return { ranges: [{ r1: area2.r0, c1: area2.c0, r2: area2.r1, c2: area2.c1 }] };
    }
    if (kind === "last") {
      return { ranges: view.usedRows > 0 && view.usedCols > 0 ? [{ r1: view.usedRows, c1: view.usedCols, r2: view.usedRows, c2: view.usedCols }] : [] };
    }
    if (kind === "visible") {
      if (!need("rowHidden") || !need("colHidden")) return { error: "view" };
      // The shown rows and columns of each rectangle: runs of rows and runs of columns cross into rectangles.
      // The walk stops at the used range (a selection of whole rows or columns would walk a million lines), a count of runs
      // past the bound ends it, and the product is checked before it is made.
      const ranges = [];
      for (const r of area) {
        const lastRow = Math.min(r.r2, used.r2);
        const lastCol = Math.min(r.c2, used.c2);
        const rows = lastRow >= r.r1 ? shownRuns(r.r1, lastRow, view.rowHidden, MAX_RANGES) : [];
        const cols = rows && lastCol >= r.c1 ? shownRuns(r.c1, lastCol, view.colHidden, MAX_RANGES) : [];
        if (!rows || !cols || ranges.length + rows.length * cols.length > MAX_RANGES) return { error: "ranges" };
        for (const [r1, r2] of rows) for (const [c1, c2] of cols) ranges.push({ r1, c1, r2, c2 });
      }
      return { ranges };
    }
    if (kind === "blanks") {
      if (!need("isFilled")) return { error: "view" };
      // Each empty cell of the scope inside the used range is looked at; a scope with too many cells is refused.
      const bounds = area.map((r) => ({ r1: r.r1, c1: r.c1, r2: Math.min(r.r2, used.r2), c2: Math.min(r.c2, used.c2) }));
      const scanned = bounds.reduce((sum, r) => sum + Math.max(0, r.r2 - r.r1 + 1) * Math.max(0, r.c2 - r.c1 + 1), 0);
      if (scanned > MAX_SCAN_CELLS) return { error: "scope" };
      const seen = new Set();
      for (const r of bounds) {
        for (let row = r.r1; row <= r.r2; row += 1) {
          for (let col = r.c1; col <= r.c2; col += 1) {
            const key = keyOf(row, col);
            if (seen.has(key) || view.isFilled(row, col) === true) continue;
            seen.add(key);
            cells.push(key);
          }
        }
      }
      return rectsResult(cells);
    }

    if (kind === "objects") {
      if (view.objectCount !== undefined && !need("objectCount")) return { error: "view" };
      const count = need("objectCount") ? view.objectCount() : 0;
      if (!Number.isInteger(count) || count < 0) return { error: "view" };
      return { ranges: [], objects: count };
    }
    if (kind === "rowDiff" || kind === "colDiff") {
      if (!need("entryAt")) return { error: "view" };
      const bounds = area.map((r) => ({ r1: r.r1, c1: r.c1, r2: Math.min(r.r2, used.r2), c2: Math.min(r.c2, used.c2) }));
      const scanned = bounds.reduce((sum, r) => sum + Math.max(0, r.r2 - r.r1 + 1) * Math.max(0, r.c2 - r.c1 + 1), 0);
      if (scanned > MAX_SCAN_CELLS) return { error: "scope" };
      const getAt = (r, c) => view.entryAt(r, c);
      const seen = new Set();
      for (const r of bounds) {
        for (let row = r.r1; row <= r.r2; row += 1) {
          for (let col = r.c1; col <= r.c2; col += 1) {
            const key = keyOf(row, col);
            if (seen.has(key)) continue;
            seen.add(key);
            const refRow = kind === "rowDiff" ? row : active.row;
            const refCol = kind === "rowDiff" ? active.col : col;
            if (row === refRow && col === refCol) continue;
            if (cellComparable(getAt(row, col)) !== cellComparable(getAt(refRow, refCol))) cells.push(key);
          }
        }
      }
      return rectsResult(cells);
    }
    if (kind === "precedents" || kind === "dependents") {
      if (!need("forEachEntry")) return { error: "view" };
      const allLevels = view.allLevels === true;
      const seeds = focused ? scope : [{ r1: active.row, c1: active.col, r2: active.row, c2: active.col }];
      const seedKeys = new Set();
      let seedCount = 0;
      for (const r of seeds) {
        seedCount += (r.r2 - r.r1 + 1) * (r.c2 - r.c1 + 1);
        if (seedCount > MAX_SCAN_CELLS) return { error: "scope" };
        for (let row = r.r1; row <= r.r2; row += 1) {
          for (let col = r.c1; col <= r.c2; col += 1) seedKeys.add(keyOf(row, col));
        }
      }
      const formulaBoxes = new Map();
      view.forEachEntry((row, col, entry) => {
        if (!isInt(row, 1, maxRows) || !isInt(col, 1, maxCols)) return;
        if (!entry || typeof entry !== "object" || typeof entry.formula !== "string") return;
        const boxes = formulaLocalBoxes(entry.formula, view.sheetName, maxRows, maxCols);
        if (boxes.length > 0) formulaBoxes.set(keyOf(row, col), boxes);
      });
      // Dependents: build a reverse index (referenced cell -> formula owner cells) once, so each
      // BFS level is a lookup instead of scanning every formula box against the whole frontier.
      let dependentsOf = null;
      if (kind === "dependents" && allLevels && formulaBoxes.size > 0) {
        dependentsOf = new Map();
        let expanded = 0;
        for (const [owner, boxes] of formulaBoxes) {
          for (const b of boxes) {
            expanded += (b.r2 - b.r1 + 1) * (b.c2 - b.c1 + 1);
            if (expanded > MAX_SCAN_CELLS) return { error: "scope" };
            for (let row = b.r1; row <= b.r2; row += 1) {
              for (let col = b.c1; col <= b.c2; col += 1) {
                const target = keyOf(row, col);
                let owners = dependentsOf.get(target);
                if (!owners) { owners = new Set(); dependentsOf.set(target, owners); }
                owners.add(owner);
              }
            }
          }
        }
      }
      const found = new Set();
      let frontier = new Set(seedKeys);
      const maxSteps = allLevels ? MAX_GRAPH_DEPTH : 1;
      for (let step = 0; step < maxSteps && frontier.size > 0; step += 1) {
        const next = new Set();
        if (kind === "precedents") {
          for (const k of frontier) {
            const boxes = formulaBoxes.get(k);
            if (!boxes) continue;
            for (const b of boxes) {
              const areaSize = (b.r2 - b.r1 + 1) * (b.c2 - b.c1 + 1);
              if (found.size + areaSize > MAX_SCAN_CELLS) return { error: "scope" };
              for (let row = b.r1; row <= b.r2; row += 1) {
                for (let col = b.c1; col <= b.c2; col += 1) {
                  const target = keyOf(row, col);
                  if (!seedKeys.has(target) && !found.has(target)) {
                    found.add(target);
                    next.add(target);
                  }
                }
              }
            }
          }
        } else if (dependentsOf) {
          for (const fk of frontier) {
            const owners = dependentsOf.get(fk);
            if (!owners) continue;
            for (const k of owners) {
              if (found.has(k) || seedKeys.has(k)) continue;
              found.add(k);
              if (found.size > MAX_SCAN_CELLS) return { error: "scope" };
              next.add(k);
            }
          }
        } else {
          for (const [k, boxes] of formulaBoxes) {
            if (found.has(k) || seedKeys.has(k)) continue;
            let hit = false;
            for (const fk of frontier) {
              const fr = rowOfKey(fk);
              const fc = fk - fr * STRIDE;
              if (boxes.some((b) => inRect(b, fr, fc))) { hit = true; break; }
            }
            if (hit) {
              found.add(k);
              if (found.size > MAX_SCAN_CELLS) return { error: "scope" };
              next.add(k);
            }
          }
        }
        frontier = next;
      }
      return rectsResult([...found]);
    }
    if (kind === "condFmt" || kind === "validation") {
      if (view.ruleBoxes !== undefined && !need("ruleBoxes")) return { error: "view" };
      const ruleBoxes = need("ruleBoxes") ? view.ruleBoxes(kind) : [];
      if (!Array.isArray(ruleBoxes)) return { error: "view" };
      const searched = focused ? scope : null;
      const seen = new Set();
      for (const raw of ruleBoxes) {
        if (!validBox(raw, maxRows, maxCols)) continue;
        const { r1, c1, r2, c2 } = raw;
        if ((r2 - r1 + 1) * (c2 - c1 + 1) > MAX_SCAN_CELLS) {
          // Large full-column rule: clip to used range or scope so selection stays bounded.
          const cr2 = Math.min(r2, used.r2);
          const cc2 = Math.min(c2, used.c2);
          if (cr2 < r1 || cc2 < c1) continue;
          if ((cr2 - r1 + 1) * (cc2 - c1 + 1) > MAX_SCAN_CELLS) return { error: "scope" };
          for (let row = r1; row <= cr2; row += 1) {
            for (let col = c1; col <= cc2; col += 1) {
              if (searched && !inAny(searched, row, col)) continue;
              const key = keyOf(row, col);
              if (!seen.has(key)) { seen.add(key); cells.push(key); }
              if (cells.length > MAX_SCAN_CELLS) return { error: "scope" };
            }
          }
          continue;
        }
        for (let row = r1; row <= r2; row += 1) {
          for (let col = c1; col <= c2; col += 1) {
            if (searched && !inAny(searched, row, col)) continue;
            const key = keyOf(row, col);
            if (!seen.has(key)) { seen.add(key); cells.push(key); }
            if (cells.length > MAX_SCAN_CELLS) return { error: "scope" };
          }
        }
      }
      return rectsResult(cells);
    }

    // Notes, constants and formulas are looked for in the whole sheet when nothing but one cell is selected.
    if (!need("forEachEntry")) return { error: "view" };
    if (kind === "notes" ? !need("hasNote") : !need("inferTag")) return { error: "view" };
    const searched = focused ? scope : null;
    const wantFormula = kind === "formulas";
    // Every entry of the sheet is visited once; only the notes search visits a cell twice (as an entry and as a note).
    const seen = kind === "notes" ? new Set() : null;
    const visit = (row, col, entry) => {
      if (!isInt(row, 1, maxRows) || !isInt(col, 1, maxCols)) return;
      if (searched && !inAny(searched, row, col)) return;
      if (seen) {
        const key = keyOf(row, col);
        if (seen.has(key)) return;
        seen.add(key);
        if (view.hasNote(row, col) === true) take(row, col);
        return;
      }
      if (!isFilled(entry)) return;
      const isFormula = Boolean(entry.formula);
      if (isFormula !== wantFormula) return;
      if (keepTypes.has(valueTypeOf(entry, view.inferTag))) take(row, col);
    };
    view.forEachEntry(visit);
    if (seen && typeof view.forEachNote === "function") view.forEachNote((row, col) => visit(row, col, null));
    if (overflow) return { error: "scope" };
    return rectsResult(cells);
  }

  function rectsResult(cells) {
    if (cells.length > MAX_SCAN_CELLS) return { error: "scope" };
    const ranges = rectsOf(cells);
    return ranges.length > MAX_RANGES ? { error: "ranges", count: ranges.length } : { ranges };
  }

  host.__CONSORSOFFICE_SHEET_SPECIAL_CELLS__ = Object.freeze({ KINDS, VALUE_TYPES, MAX_RANGES, MAX_SCAN_CELLS, findSpecial, rectsOf, regionAround });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
