// Worksheet Advanced Filter dialog and criteria planner (PD-400, expanded PD-479): compiles
// header-matched AND/OR criteria blocks (`>`, `>=`, `<`, `<=`, `<>`, `=`, wildcard prefix, bounded
// conditions per column) and spreadsheet calculated criteria (`=...` formulas under
// blank or non-matching headers) evaluated per data row via the engine, optionally filtering in
// place or copying unique matching rows to a target range.
(function (host) {
  "use strict";
  const MAX_CRITERIA_ROWS = 64;
  const MAX_CRITERIA_COLS = 64;
  const MAX_COPY_CELLS = 2000000;
  const MAX_CALC_EVAL_CELLS = 20000;
  const CHUNK_CONDITIONS = 2;
  const MESSAGES = {
    list: "목록 범위가 올바르지 않습니다",
    criteria: "조건 범위가 올바르지 않습니다",
    target: "복사 위치가 올바르지 않습니다",
    rows: "목록에 데이터가 없습니다",
    heading: "조건 범위의 머리글이 목록에 없습니다",
    conditions: "조건 열이 너무 많습니다",
    many: "조건 행이 너무 많습니다",
    large: "목록이 너무 큽니다",
    overlap: "복사 위치가 목록 범위와 겹칩니다",
    bound: "복사 위치가 시트 범위를 벗어납니다",
    engine: "필터를 적용하지 못했습니다",
    cells: "복사할 칸이 너무 많습니다",
    protectedTarget: "보호된 칸에는 복사할 수 없습니다",
  };
  const OPERATORS = [[">=", "greaterThanOrEqual"], ["<=", "lessThanOrEqual"], ["<>", "notEqual"], [">", "greaterThan"], ["<", "lessThan"], ["=", null]];
  const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

  // The condition a criteria cell stands for, `null` for an empty cell (it has no condition).
  function criterionOf(raw) {
    const text = String(raw ?? "");
    if (text === "") return null;
    for (const [mark, op] of OPERATORS) {
      if (!text.startsWith(mark)) continue;
      const rest = text.slice(mark.length);
      if (mark === "<>" && rest === "") return { op: "notEqual", text: " " };
      if (mark === "=") return { text: rest };
      return rest === "" ? { text } : { op, text: rest };
    }
    return NUMBER.test(text.trim()) ? { text } : { text: text + "*" };
  }

  const headingKey = (text) => String(text ?? "").trim().toLowerCase();

  // Calculated criterion truthiness: TRUE or any finite non-zero number matches; FALSE, 0, blank or errors do not.
  function isCalcTruthy(raw) {
    if (raw === true) return true;
    if (raw === false || raw === null || raw === undefined) return false;
    if (typeof raw === "number") return Number.isFinite(raw) && raw !== 0;
    const s = String(raw).trim();
    if (!s || s.startsWith("#")) return false;
    const up = s.toUpperCase();
    if (up === "TRUE") return true;
    if (up === "FALSE") return false;
    const n = Number(s);
    return Number.isFinite(n) && n !== 0;
  }

  // Compiles criteria rows into `{ groups, calcGroups }`.
  // Each `criteria` entry may be a plain string (backward-compatible) or `{ value, formula }`.
  // A column whose header is blank or not in `headings` is a calculated criterion column when every
  // non-empty cell in that column is a formula (`=...`); plain non-empty text under an unknown header
  // still fails closed with `"heading"`.
  // Columns with >2 conditions in the same row are split into multiple AND `passes` (each <= 2 per col).
  function plan(headings, criteria, firstCol) {
    if (!Array.isArray(headings) || !Array.isArray(criteria)) return { error: "criteria" };
    if (!Number.isInteger(firstCol) || firstCol < 1) return { error: "criteria" };
    if (criteria.length < 1 || headings.length === 0) return { error: "criteria" };
    if (criteria.length - 1 > MAX_CRITERIA_ROWS) return { error: "many" };
    if (criteria.some((row) => !Array.isArray(row))) return { error: "criteria" };
    const width = criteria[0].length;
    if (criteria.some((row) => row.length !== width)) return { error: "criteria" };
    if (width > MAX_CRITERIA_COLS || headings.length > MAX_CRITERIA_COLS) return { error: "conditions" };
    const cellVal = (c) => (c && typeof c === "object" ? String(c.value ?? "") : String(c ?? ""));
    const cellFormula = (c) => (c && typeof c === "object" && typeof c.formula === "string" && c.formula.trim().startsWith("=") ? c.formula.trim() : "");
    const at = new Map();
    headings.forEach((text, i) => {
      if (headingKey(text) !== "" && !at.has(headingKey(text))) at.set(headingKey(text), i);
    });
    const own = criteria[0].map((cell) => at.get(headingKey(cellVal(cell))));
    const dataRows = criteria.slice(1);
    for (let j = 0; j < own.length; j += 1) {
      if (own[j] !== undefined) continue;
      // Calculated criterion column: must not hold non-formula text values.
      for (const row of dataRows) {
        const f = cellFormula(row[j]);
        const v = cellVal(row[j]).trim();
        if (!f && v !== "") return { error: "heading" };
      }
      // Header-only unknown column with no formulas anywhere is still an invalid heading.
      if (dataRows.length === 0 || !dataRows.some((row) => cellFormula(row[j]) !== "")) {
        return { error: "heading" };
      }
    }
    const groups = [];
    const passesByGroup = [];
    const calcByGroup = [];
    for (const row of dataRows) {
      const byCol = new Map();
      const calcs = [];
      for (let j = 0; j < own.length; j += 1) {
        if (own[j] === undefined) {
          const f = cellFormula(row[j]);
          if (f) calcs.push(f);
          continue;
        }
        const condition = criterionOf(cellVal(row[j]));
        if (!condition) continue;
        let list = byCol.get(own[j]);
        if (!list) {
          list = [];
          byCol.set(own[j], list);
        }
        list.push(condition);
      }
      const sorted = [...byCol].sort((a, b) => a[0] - b[0]);
      const maxPasses = sorted.reduce((m, [, conds]) => Math.max(m, Math.ceil(conds.length / CHUNK_CONDITIONS)), 0);
      const passes = [];
      for (let p = 0; p < maxPasses; p += 1) {
        const cols = [];
        for (const [index, conds] of sorted) {
          const slice = conds.slice(p * CHUNK_CONDITIONS, (p + 1) * CHUNK_CONDITIONS);
          if (slice.length === 0) continue;
          cols.push(slice.length === 2 ? { col: firstCol + index, conditions: slice, and: true } : { col: firstCol + index, conditions: slice });
        }
        if (cols.length > 0) passes.push(cols);
      }
      groups.push(passes[0] || []);
      passesByGroup.push(passes);
      calcByGroup.push(calcs);
    }
    if (groups.length === 0) return { groups: [[]], passesByGroup: [[]], calcByGroup: [[]] };
    return { groups, passesByGroup, calcByGroup };
  }

  // The rows (sheet rows `first..last`) that stay: a row stays when any of the criteria rows keeps it. `hiddenPerGroup[g]` are the runs
  // `[first, last]` that group `g` hides.
  function visibleRows(first, last, hiddenPerGroup) {
    if (!Number.isInteger(first) || !Number.isInteger(last) || last < first) return [];
    const kept = new Uint8Array(last - first + 1);
    for (const runs of hiddenPerGroup) {
      const out = new Uint8Array(last - first + 1).fill(1);
      for (const [a, b] of runs) out.fill(0, Math.max(a, first) - first, Math.min(b, last) - first + 1);
      for (let i = 0; i < kept.length; i += 1) kept[i] |= out[i];
    }
    const rows = [];
    for (let i = 0; i < kept.length; i += 1) if (kept[i]) rows.push(first + i);
    return rows;
  }

  // Merges multiple hidden-run arrays with logical AND (a row is hidden if ANY pass hides it).
  function unionHiddenRuns(first, last, runsList) {
    if (!Number.isInteger(first) || !Number.isInteger(last)) return [];
    const len = last - first + 1;
    if (len <= 0) return [];
    const hidden = new Uint8Array(len);
    for (const runs of runsList) {
      for (const [a, b] of runs) {
        const lo = Math.max(a, first) - first;
        const hi = Math.min(b, last) - first;
        if (lo <= hi) hidden.fill(1, lo, hi + 1);
      }
    }
    const out = [];
    let start = -1;
    for (let i = 0; i < len; i += 1) {
      if (hidden[i] && start < 0) start = first + i;
      else if (!hidden[i] && start >= 0) {
        out.push([start, first + i - 1]);
        start = -1;
      }
    }
    if (start >= 0) out.push([start, last]);
    return out;
  }

  // The runs of rows `first..last` that `kept` (ascending rows) leaves out.
  function runsOutside(first, last, kept) {
    const runs = [];
    let next = first;
    for (const row of kept) {
      if (row > next) runs.push([next, row - 1]);
      next = row + 1;
    }
    if (next <= last) runs.push([next, last]);
    return runs;
  }

  // 고유 레코드만: the first of the rows that read the same (the texts compared without case, as the program does).
  // The key is a JSON array so a separator character inside a cell cannot merge two different records.
  function uniqueRows(rows, textsOf) {
    const seen = new Set();
    return rows.filter((row) => {
      const key = JSON.stringify(textsOf(row).map((t) => String(t).toLowerCase()));
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function createSheetAdvFilter(deps) {
    const {
      document, kit, say, sheetDataStore, sheetStoreHelpers, shiftFormula,
      getActiveSheetName, getRange, getExtent, snapshotDomSheetCells, commitIfEditing, applyCellEdits, grid, getFilter,
    } = deps;
    const names = host.__CONSORSOFFICE_SHEET_NAMES__;
    const special = host.__CONSORSOFFICE_SHEET_SPECIAL_CELLS__;
    const refsApi = host.__CONSORSOFFICE_SHEET_REFS__;
    const filterCore = host.__CONSORSOFFICE_SHEET_FILTER_CORE__;
    const $ = (id) => document.getElementById(id);
    let bound = false;
    let openedSheet = null;
    let openedModule = "";

    // An address of the active sheet in the dialog: `$A$1:$D$9` or `Sheet1!A1:D9`.
    function resolve(text) {
      const raw = String(text ?? "").trim();
      const bang = raw.lastIndexOf("!");
      if (bang >= 0) {
        const sheet = raw.slice(0, bang).replace(/^'|'$/g, "").replaceAll("''", "'");
        if (names.fold(sheet) !== names.fold(getActiveSheetName())) return null;
        return names.parseAddress(raw.slice(bang + 1));
      }
      return names.parseAddress(raw);
    }

    const absolute = (r) => "$" + refsApi.colName(r.c1) + "$" + r.r1 + (r.r1 === r.r2 && r.c1 === r.c2 ? "" : ":$" + refsApi.colName(r.c2) + "$" + r.r2);
    const textAt = (map, row, col) => String(map[refsApi.refOf(row, col)]?.value ?? "");
    const cellObjAt = (map, row, col) => {
      const entry = map[refsApi.refOf(row, col)];
      return { value: String(entry?.value ?? ""), formula: String(entry?.formula ?? "") };
    };

    // Evaluates calculated criteria formulas for each data row `list.r1+1..list.r2` in one stateless IPC call.
    // Returns hidden runs `[start, end][]` for rows where any formula in `calcs` evaluates falsy, or null on error.
    async function evaluateCalcCriteria(list, block, calcs, map) {
      const firstRow = list.r1 + 1;
      const rowCount = list.r2 - list.r1;
      if (calcs.length === 0 || rowCount <= 0) return [];
      if (rowCount * calcs.length > MAX_CALC_EVAL_CELLS) return "large";
      if (!sheetStoreHelpers?.evaluateStatelessTargets || typeof shiftFormula !== "function") return null;
      const activeSheet = getActiveSheetName();
      const ext = getExtent?.() || { cols: list.c2 + 1 };
      let maxMapCol = Math.max(ext.cols || 0, list.c2, block.c2);
      for (const key of Object.keys(map)) {
        const parsed = refsApi.parseRef(key);
        if (parsed && parsed.col > maxMapCol) maxMapCol = parsed.col;
      }
      const baseCol = maxMapCol + 2;
      if (baseCol + calcs.length - 1 > grid.MAX_COLS) return "large";
      const scratchMap = { ...map };
      const targets = [];
      for (let i = 0; i < rowCount; i += 1) {
        const r = firstRow + i;
        for (let k = 0; k < calcs.length; k += 1) {
          const shifted = i === 0 ? calcs[k] : shiftFormula(calcs[k], i, 0);
          const ref = refsApi.refOf(r, baseCol + k);
          scratchMap[ref] = { value: "", formula: shifted };
          targets.push({ sheet: activeSheet, cell: ref });
        }
      }
      const sheetsClone = { ...(sheetDataStore || {}), [activeSheet]: scratchMap };
      let values;
      try {
        values = await sheetStoreHelpers.evaluateStatelessTargets(sheetsClone, activeSheet, targets);
      } catch {
        return null;
      }
      if (!Array.isArray(values) || values.length !== targets.length) return null;
      const kept = [];
      for (let i = 0; i < rowCount; i += 1) {
        let ok = true;
        for (let k = 0; k < calcs.length; k += 1) {
          if (!isCalcTruthy(values[i * calcs.length + k])) {
            ok = false;
            break;
          }
        }
        if (ok) kept.push(firstRow + i);
      }
      return runsOutside(firstRow, list.r2, kept);
    }

    // The list the command starts from: the selection, or the region around the active cell.
    function guessList() {
      const map = snapshotDomSheetCells();
      const rg = getRange();
      if (rg.r1 !== rg.r2 || rg.c1 !== rg.c2) return rg;
      const filled = (row, col) => {
        const entry = map[refsApi.refOf(row, col)];
        return Boolean(entry) && (Boolean(entry.formula) || String(entry.value ?? "") !== "");
      };
      return special.regionAround({ maxRows: grid.MAX_ROWS, maxCols: grid.MAX_COLS, isFilled: filled }, rg.r1, rg.c1) ?? rg;
    }

    function syncTarget() {
      const copy = kit.checked("sheet-advfilter-copy");
      const field = $("sheet-advfilter-target");
      if (field) field.disabled = !copy;
    }

    function open() {
      commitIfEditing();
      bound ||= bind();
      kit.setChecked("sheet-advfilter-inplace", true);
      kit.setChecked("sheet-advfilter-copy", false);
      kit.setVal("sheet-advfilter-list", absolute(guessList()));
      kit.setVal("sheet-advfilter-criteria", "");
      kit.setVal("sheet-advfilter-target", "");
      kit.setChecked("sheet-advfilter-unique", false);
      kit.note("sheet-advfilter-status", "");
      openedSheet = getActiveSheetName();
      openedModule = document.getElementById("app")?.dataset?.module ?? "";
      syncTarget();
      kit.openDialog("sheet-advfilter-dialog");
      return true;
    }

    function bind() {
      $("btn-sheet-advfilter-ok")?.addEventListener("click", () => void apply());
      for (const id of ["sheet-advfilter-inplace", "sheet-advfilter-copy"]) $(id)?.addEventListener("change", syncTarget);
      host.__CONSORSOFFICE_ON_MENUS_CLOSED__?.(document, () => {
        const dlg = $("sheet-advfilter-dialog");
        if (dlg && (dlg.open === true || dlg.hasAttribute?.("open"))) kit.closeDialog("sheet-advfilter-dialog");
      });
      return true;
    }

    const fail = (key) => {
      kit.note("sheet-advfilter-status", MESSAGES[key]);
      return false;
    };

    async function apply() {
      const moduleName = document.getElementById("app")?.dataset?.module ?? "";
      if (openedSheet !== getActiveSheetName() || (openedModule !== "" && moduleName !== "" && moduleName !== openedModule)) {
        kit.closeDialog("sheet-advfilter-dialog");
        return false;
      }
      const copy = kit.checked("sheet-advfilter-copy");
      const list = resolve(kit.val("sheet-advfilter-list"));
      if (!list) return fail("list");
      const block = resolve(kit.val("sheet-advfilter-criteria"));
      if (!block) return fail("criteria");
      if (list.r2 - list.r1 < 1) return fail("rows");
      if (list.r2 - list.r1 >= filterCore.MAX_FILTER_ROWS) return fail("large");
      const map = snapshotDomSheetCells();
      const headings = [];
      for (let c = list.c1; c <= list.c2; c += 1) headings.push(textAt(map, list.r1, c));
      const rows = [];
      for (let r = block.r1; r <= block.r2; r += 1) {
        const cells = [];
        for (let c = block.c1; c <= block.c2; c += 1) cells.push(cellObjAt(map, r, c));
        rows.push(cells);
      }
      const made = plan(headings, rows, list.c1);
      if (made.error) return fail(made.error);
      const totalCalcEvals = made.calcByGroup.reduce((sum, calcs) => sum + calcs.length * (list.r2 - list.r1), 0);
      if (totalCalcEvals > MAX_CALC_EVAL_CELLS) return fail("large");
      const filter = getFilter();
      const hiddenPerGroup = [];
      for (let g = 0; g < made.passesByGroup.length; g += 1) {
        const passes = made.passesByGroup[g];
        const calcs = made.calcByGroup[g];
        const passRuns = [];
        for (const columns of passes) {
          const answer = await filter.judge(list, columns);
          if (!answer) return fail("engine");
          passRuns.push(answer.hidden);
        }
        if (calcs.length > 0) {
          const calcHidden = await evaluateCalcCriteria(list, block, calcs, map);
          if (calcHidden === "large") return fail("large");
          if (!calcHidden) return fail("engine");
          passRuns.push(calcHidden);
        }
        hiddenPerGroup.push(passRuns.length === 0 ? [] : passRuns.length === 1 ? passRuns[0] : unionHiddenRuns(list.r1 + 1, list.r2, passRuns));
      }
      let kept = visibleRows(list.r1 + 1, list.r2, hiddenPerGroup);
      if (kit.checked("sheet-advfilter-unique")) {
        kept = uniqueRows(kept, (row) => headings.map((_, i) => textAt(map, row, list.c1 + i)));
      }
      if (!copy) {
        kit.closeDialog("sheet-advfilter-dialog");
        const done = await filter.showOnly(list, runsOutside(list.r1 + 1, list.r2, kept));
        say(done ? "고급 필터: " + kept.length + "행 표시" : MESSAGES.engine);
        return done;
      }
      const target = resolve(kit.val("sheet-advfilter-target"));
      if (!target) return fail("target");
      return copyOut(list, kept, target, map);
    }

    async function copyOut(list, kept, target, map) {
      const cols = list.c2 - list.c1 + 1;
      const total = kept.length + 1;
      if (total * cols > MAX_COPY_CELLS) return fail("cells");
      const area = { r1: target.r1, c1: target.c1, r2: target.r1 + total - 1, c2: target.c1 + cols - 1 };
      if (area.r2 > grid.MAX_ROWS || area.c2 > grid.MAX_COLS) return fail("bound");
      if (area.r1 <= list.r2 && area.r2 >= list.r1 && area.c1 <= list.c2 && area.c2 >= list.c1) return fail("overlap");
      const edits = [];
      [list.r1, ...kept].forEach((row, i) => {
        for (let j = 0; j < cols; j += 1) {
          const entry = map[refsApi.refOf(row, list.c1 + j)];
          const ref = refsApi.refOf(area.r1 + i, area.c1 + j);
          edits.push(entry ? { ref, value: entry.value ?? "", formula: "", style: entry.style ?? null } : { ref, value: "", formula: "", style: null });
        }
      });
      kit.closeDialog("sheet-advfilter-dialog");
      const done = await applyCellEdits(edits, "고급 필터");
      if (!done) say(MESSAGES.protectedTarget);
      return done;
    }

    return { open, actions: { "adv-filter": () => Promise.resolve(open()) } };
  }

  host.__CONSORSOFFICE_SHEET_ADV_FILTER__ = {
    MESSAGES, criterionOf, isCalcTruthy, plan, visibleRows, unionHiddenRuns, runsOutside, uniqueRows, MAX_CRITERIA_ROWS, MAX_CRITERIA_COLS,
  };
  host.__CONSORSOFFICE_CREATE_SHEET_ADV_FILTER__ = createSheetAdvFilter;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
