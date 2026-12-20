(function (host) {
  "use strict";

  const TOTAL_LABEL = "요약";
  const MAX_EXPAND_STEPS = 100000;

  function createSheetTableGrow(deps) {
    const {
      STATUS,
      kit,
      sheetDataStore,
      layoutApi,
      styleApi,
      ops,
      protectApi,
      totalsApi,
      refOf,
      getActiveSheetName,
      selectRange,
      snapshotDomSheetCells,
      enqueueWorkspaceHistoryOp,
      drainInFlightSheetWork,
      sheetHistory,
      editAxis,
      filter,
      contextOf,
      columnTotal,
      allowed,
      writeCells,
      withTable,
      settle,
      changeTable,
      sync,
      say,
    } = deps;
    const { $ } = kit;

    const touchesBox = (a, c) => a.r1 <= c.r2 && a.r2 >= c.r1 && a.c1 <= c.c2 && a.c2 >= c.c1;

    const rowEmpty = (ctx, row, c1, c2) => {
      for (let c = c1; c <= c2; c += 1) {
        const entry = ctx.cellAt(row, c);
        if (entry && (entry.value || entry.formula)) return false;
      }
      return true;
    };

    // Turning the header row off takes the first row out of the table (its cells stay as they are) and removes the filter, as
    // the spreadsheet program does; turning it on writes the column names into the row above, or opens a row for them.
    function toggleHeader(table, on) {
      if (!on) {
        return changeTable(table, (held, ctx) => {
          const b = ctx.boxOf(held);
          if (b.r2 - b.r1 < 1 + (held.totals ? 1 : 0)) return { error: ops.MESSAGES.small };
          const next = { ...held, header: false, range: ops.rangeText(b.r1 + 1, b.c1, b.r2, b.c2) };
          delete next.filter;
          delete next.filterHidden;
          delete next.hiddenButtons;
          delete next.slicers;
          return { table: next, text: STATUS.header };
        });
      }
      const name = getActiveSheetName();
      const ctx = contextOf(name);
      const b = ctx.boxOf(table);
      const above = { r1: b.r1 - 1, c1: b.c1, r2: b.r1 - 1, c2: b.c2 };
      const fits = b.r1 > 1 && table.columns.every((colName, i) => {
        const entry = ctx.cellAt(above.r1, b.c1 + i);
        return !entry?.formula && (!entry?.value || entry.value === colName);
      });
      const room =
        fits &&
        !ctx.tables.some((t) => t !== table && touchesBox(layoutApi.tableBox(t), above)) &&
        !ctx.merges.some((m) => touchesBox(m, above)) &&
        !(ctx.filter && touchesBox(ctx.filter, above));
      const headerOf = (held, row) => {
        const now = layoutApi.tableBox(held);
        return {
          table: { ...held, header: true, filter: [], range: ops.rangeText(row, now.c1, now.r2, now.c2) },
          writes: held.columns.map((text, i) => ({ row, col: now.c1 + i, text })),
          text: STATUS.header,
        };
      };
      if (room) return changeTable(table, (held) => headerOf(held, above.r1));
      if (!allowed(name)) return Promise.resolve(false);
      if (ops.straddleConflict(ctx, b.r1, b.c1, b.c2, table)) {
        say(STATUS.noHeaderRoom);
        return Promise.resolve(false);
      }
      return editAxis("row", "insert", b.r1, 1, (sheet) => {
        const held = layoutApi.tablesOf(sheet).find((t) => t.name === table.name);
        if (!held) return;
        const made = headerOf(held, layoutApi.tableBox(held).r1 - 1);
        writeCells(sheet, made.writes);
        layoutApi.setTables(sheet, withTable(sheet, held, made.table));
      }, [b.c1, b.c2]).then((done) => {
        if (done) {
          sync();
          say(STATUS.header);
        }
        return done;
      });
    }

    function totalsCells(held, b, ctx) {
      const last = b.c2;
      const first = b.r1 + (held.header === false ? 0 : 1);
      const texts = [];
      for (let r = first; r <= b.r2; r += 1) texts.push(ctx.cellAt(r, last)?.value);
      const id = totalsApi.defaultFunction(texts);
      const cells = [{ row: b.r2 + 1, col: last, text: "", formula: totalsApi.formulaFor(held, held.columns.length - 1, id) }];
      if (held.columns.length > 1) cells.unshift({ row: b.r2 + 1, col: b.c1, text: TOTAL_LABEL });
      return cells;
    }

    function toggleTotals(table, on) {
      if (!on) {
        return changeTable(table, (held, ctx) => {
          const b = ctx.boxOf(held);
          if (b.r2 - b.r1 < 1 + (held.header === false ? 0 : 1)) return { error: ops.MESSAGES.small };
          const clear = [];
          for (let c = b.c1; c <= b.c2; c += 1) clear.push({ row: b.r2, col: c });
          const next = { ...held, totals: false, range: ops.rangeText(b.r1, b.c1, b.r2 - 1, b.c2) };
          return { table: next, clear, text: STATUS.totals };
        });
      }
      const name = getActiveSheetName();
      const ctx = contextOf(name);
      const b = ctx.boxOf(table);
      const below = { r1: b.r2 + 1, c1: b.c1, r2: b.r2 + 1, c2: b.c2 };
      const free =
        rowEmpty(ctx, below.r1, b.c1, b.c2) &&
        !ctx.tables.some((t) => t !== table && touchesBox(layoutApi.tableBox(t), below)) &&
        !ctx.merges.some((m) => touchesBox(m, below)) &&
        !(ctx.filter && touchesBox(ctx.filter, below));
      const totalsOf = (held) => ({ table: { ...held, totals: true, range: ops.rangeText(b.r1, b.c1, b.r2 + 1, b.c2) }, writes: totalsCells(held, b, ctx), text: STATUS.totals });
      if (b.r2 >= 1048576) {
        say(STATUS.sheetEnd);
        return Promise.resolve(false);
      }
      if (free) return changeTable(table, (held) => totalsOf(held));
      if (!allowed(name)) return Promise.resolve(false);
      return editAxis("row", "insert", b.r2 + 1, 1, (sheet) => {
        const held = layoutApi.tablesOf(sheet).find((t) => t.name === table.name);
        if (!held) return;
        const made = totalsOf(held);
        writeCells(sheet, made.writes.map((w) => ({ ...w, formula: w.formula ?? "" })));
        layoutApi.setTables(sheet, withTable(sheet, held, made.table));
      }).then((done) => {
        if (done) {
          sync();
          say(STATUS.totals);
        }
        return done;
      });
    }

    function startOwnFormula(table, index) {
      const name = getActiveSheetName();
      if (!allowed(name)) return Promise.resolve(false);
      const b = layoutApi.tableBox(table);
      selectRange({ r1: b.r2, c1: b.c1 + index, r2: b.r2, c2: b.c1 + index });
      const input = $("formula-input");
      if (input) {
        input.value = "=";
        input.focus?.();
        input.setSelectionRange?.(1, 1);
      }
      return Promise.resolve(true);
    }

    function setTotalsFunction(table, index, id) {
      if (id === "more") return startOwnFormula(table, index);
      return changeTable(table, (held, ctx) => {
        if (held.totals !== true || index < 0 || index >= held.columns.length) return null;
        const at = { row: ctx.boxOf(held).r2, col: ctx.boxOf(held).c1 + index };
        if (id === "none") return { table: held, clear: [at], text: STATUS.totals };
        const formula = totalsApi.formulaFor(held, index, id);
        return formula ? { table: held, writes: [{ ...at, text: "", formula }], text: STATUS.totals } : null;
      });
    }

    function growth(sheet, cells) {
      const tables = [...layoutApi.tablesOf(sheet)];
      const at = new Map(tables.map((t, i) => [t, i]));
      const below = new Map();
      const beside = new Map();
      const put = (map, key, t) => {
        const held = map.get(key);
        if (held) held.add(t);
        else map.set(key, new Set([t]));
      };
      const link = (t) => {
        const b = layoutApi.tableBox(t);
        put(below, b.r2 + 1, t);
        put(beside, b.c2 + 1, t);
      };
      const unlink = (t) => {
        const b = layoutApi.tableBox(t);
        below.get(b.r2 + 1)?.delete(t);
        beside.get(b.c2 + 1)?.delete(t);
      };
      tables.forEach(link);
      const ctx = contextOf(sheet, tables);
      const writes = [];
      let columns = columnTotal();
      let steps = 0;
      const ordered = [...cells].sort((a, b) => a.row - b.row || a.col - b.col);
      let again = true;
      while (again && steps < MAX_EXPAND_STEPS) {
        again = false;
        for (const cell of ordered) {
          const candidates = [...(below.get(cell.row) || []), ...(beside.get(cell.col) || [])];
          if (candidates.length === 0) continue;
          const plan = ops.planExpand({ row: cell.row, col: cell.col, ctx, totalColumns: columns, candidates });
          if (!plan) continue;
          const source = candidates.find((t) => t.name === plan.table.name);
          const i = at.get(source);
          unlink(source);
          tables[i] = plan.table;
          at.delete(source);
          at.set(plan.table, i);
          link(plan.table);
          writes.push(...plan.headerWrites);
          columns += plan.to === "column" ? 1 : 0;
          steps += 1;
          again = true;
        }
      }
      if (steps === 0) return null;
      return { tables, writes, reapply: tables.some((t) => Array.isArray(t.filter) && t.filter.length > 0) };
    }

    function expandAfter(sheet, refs) {
      if (sheet !== getActiveSheetName() || layoutApi.tablesOf(sheet).length === 0 || (protectApi && protectApi.isOn(sheet))) return Promise.resolve(false);
      const cells = refs.map((ref) => host.__CONSORSOFFICE_SHEET_GRID_UTILS__.parseRef(ref)).filter(Boolean);
      return enqueueWorkspaceHistoryOp(async () => {
        await drainInFlightSheetWork();
        sheetDataStore[sheet] = snapshotDomSheetCells();
        const grown = growth(sheet, cells);
        if (!grown) return false;
        const record = sheetHistory.begin({ refs: grown.writes.map((w) => refOf(w.row, w.col)), parts: ["sheetLayout"] });
        writeCells(sheet, grown.writes);
        layoutApi.setTables(sheet, grown.tables);
        sheetHistory.commit(record);
        await settle(sheet, STATUS.expanded);
        if (grown.reapply) await filter.reapplyAfterEdit(false);
        return true;
      });
    }

    function fillCalculated(sheet, ref) {
      if (sheet !== getActiveSheetName() || layoutApi.tablesOf(sheet).length === 0 || (protectApi && protectApi.isOn(sheet))) return Promise.resolve(false);
      const p = host.__CONSORSOFFICE_SHEET_GRID_UTILS__.parseRef(ref);
      if (!p) return Promise.resolve(false);
      return enqueueWorkspaceHistoryOp(async () => {
        await drainInFlightSheetWork();
        const map = snapshotDomSheetCells();
        sheetDataStore[sheet] = map;
        const held = styleApi.tableAt(sheet, p.row, p.col);
        if (!held) return false;
        const b = layoutApi.tableBox(held);
        const d1 = b.r1 + (held.header === false ? 0 : 1);
        const d2 = b.r2 - (held.totals === true ? 1 : 0);
        if (p.row < d1 || p.row > d2) return false;
        const colIdx = p.col - b.c1;
        const prevCalc = held.calculatedColumns?.[colIdx] || null;
        const formula = map[ref]?.formula || "";
        const dropPrevIfGone = () => {
          if (!prevCalc) return;
          for (let r = d1; r <= d2; r += 1) if (map[refOf(r, p.col)]?.formula === prevCalc) return;
          const nextCalc = [...(held.calculatedColumns || [])];
          nextCalc[colIdx] = null;
          const norm = ops.normalizeCalc(nextCalc, held.columns.length);
          const next = { ...held };
          if (norm) next.calculatedColumns = norm;
          else delete next.calculatedColumns;
          layoutApi.setTables(sheet, withTable(sheet, held, next));
        };
        if (!formula.startsWith("=") || formula.length <= 1) {
          dropPrevIfGone();
          return false;
        }
        const writes = [];
        for (let r = d1; r <= d2; r += 1) {
          if (r === p.row) continue;
          const cur = map[refOf(r, p.col)];
          const empty = !cur || (!cur.value && !cur.formula);
          const sameAsPrev = prevCalc !== null && cur?.formula === prevCalc;
          if (!empty && !sameAsPrev) {
            dropPrevIfGone();
            return false;
          }
          if (cur?.formula !== formula) writes.push({ row: r, col: p.col, text: "", formula });
        }
        const nextArr = Array.from({ length: held.columns.length }, (_, i) => (i === colIdx ? formula : held.calculatedColumns?.[i] ?? null));
        const nextTable = { ...held, calculatedColumns: nextArr };
        if (writes.length === 0) {
          if (prevCalc !== formula) layoutApi.setTables(sheet, withTable(sheet, held, nextTable));
          return false;
        }
        const record = sheetHistory.begin({ refs: writes.map((w) => refOf(w.row, w.col)), parts: ["sheetLayout"] });
        writeCells(sheet, writes);
        layoutApi.setTables(sheet, withTable(sheet, held, nextTable));
        sheetHistory.commit(record);
        await settle(sheet, STATUS.calculated);
        if (Array.isArray(nextTable.filter) && nextTable.filter.length > 0) await filter.reapplyAfterEdit(false);
        return true;
      });
    }

    return { toggleHeader, toggleTotals, setTotalsFunction, growth, expandAfter, fillCalculated };
  }

  host.__CONSORSOFFICE_CREATE_SHEET_TABLE_GROW__ = createSheetTableGrow;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
