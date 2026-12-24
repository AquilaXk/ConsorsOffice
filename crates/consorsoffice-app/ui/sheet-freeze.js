(function (host) {
  "use strict";

  // Frozen rows and columns of a sheet (PD-208). The grid keeps the first rows and columns in its
  // window at all times (`view.fr`, `view.fc`); this module says how many there are and pins their
  // cells with `position: sticky` offsets, so they stay in place while the rest scrolls under them.
  // The counts are the first rows and columns of the sheet, as a file stores them (`pane`).

  const MAX_FREEZE_ROWS = 1000;
  const MAX_FREEZE_COLS = 100;

  function createFreeze({ layoutApi, getSheetName, rowTop, colLeft, headH, rowHeadW, maxRows, maxCols }) {
    let painted = false;

    const clampCount = (raw, max, cap) => {
      const n = typeof raw === "number" ? raw : NaN;
      return !Number.isFinite(n) || !Number.isFinite(max) || max <= 1 ? 0 : Math.max(0, Math.min(max - 1, cap, Math.trunc(n)));
    };

    function counts() {
      const f = layoutApi ? layoutApi.freezeOf(getSheetName()) : null;
      return f
        ? { rows: clampCount(f.rows, maxRows, MAX_FREEZE_ROWS), cols: clampCount(f.cols, maxCols, MAX_FREEZE_COLS) }
        : { rows: 0, cols: 0 };
    }

    // Height of the first `n` rows (hidden ones count 0) and width of the first `n` columns.
    const height = (n) => rowTop(n + 1);
    const width = (n) => colLeft(n + 1);

    function setStyle(el, prop, value) {
      if (el.style[prop] !== value) el.style[prop] = value;
    }

    // The last frozen row or column that is not hidden carries the dividing line.
    function lastShown(n, hidden) {
      for (let i = n; i >= 1; i -= 1) if (!hidden(i)) return i;
      return 0;
    }

    function paintRow(tr, r, fr, fc, edge, key, rowHeadWpx) {
      const rowFrozen = r >= 1 && r <= fr;
      const top = rowFrozen ? headH() + rowTop(r) + "px" : "";
      const rowKey = rowFrozen ? key + "|" + top : key;
      if (tr._freezeKey === rowKey) return;
      tr._freezeKey = rowKey;
      for (const el of tr.children) {
        const rowHead = el.tagName === "TH";
        const c = rowHead ? 0 : el._col || -1;
        const colFrozen = c >= 1 && c <= fc;
        if (!rowFrozen && !colFrozen && !el._pinned) continue;
        el._pinned = rowFrozen || colFrozen;
        setStyle(el, "top", top);
        if (!rowHead) setStyle(el, "left", colFrozen ? rowHeadWpx + colLeft(c) + "px" : "");
        el.classList.toggle("frozen-row", rowFrozen);
        el.classList.toggle("frozen-col", colFrozen);
        el.classList.toggle("frozen-edge-row", rowFrozen && r === edge.row);
        el.classList.toggle("frozen-edge-col", colFrozen && c === edge.col);
      }
    }

    // `rows` are the table rows of the window (`[row number, tr]`, or the tbody whose rows carry `dataset.row`), `head` the header row.
    function paint(head, rows, view) {
      const { rows: fr, cols: fc } = view.layout ? counts() : { rows: 0, cols: 0 };
      if (!painted && fr === 0 && fc === 0) return;
      painted = fr > 0 || fc > 0;
      const name = getSheetName();
      const edge = {
        row: lastShown(fr, (i) => Boolean(layoutApi?.rowHidden(name, i))),
        col: lastShown(fc, (i) => Boolean(layoutApi?.colHidden(name, i))),
      };
      const rowHeadWpx = rowHeadW();
      let colKey = "";
      for (let c = 1; c <= fc; c += 1) colKey += colLeft(c) + ",";
      const key = [
        name, fr, fc, edge.row, edge.col, headH(), rowHeadWpx,
        layoutApi?.version?.() ?? "", view.c0 ?? "", view.c1 ?? "", colKey,
      ].join("|");
      for (let i = 0; i < head.children.length; i += 1) {
        const th = head.children[i];
        if (th._freezeKey === key) continue;
        th._freezeKey = key;
        const c = th.dataset?.col ? host.__CONSORSOFFICE_SHEET_REFS__.colIndex(th.dataset.col) : 0;
        const colFrozen = c >= 1 && c <= fc;
        th.classList.toggle("frozen-col", colFrozen);
        th.classList.toggle("frozen-edge-col", colFrozen && c === edge.col);
        if (c > 0) setStyle(th, "left", colFrozen ? rowHeadWpx + colLeft(c) + "px" : "");
      }
      if (rows && !Array.isArray(rows) && rows.children) {
        const list = rows.children;
        for (let i = 0; i < list.length; i += 1) {
          const tr = list[i];
          paintRow(tr, Number(tr.dataset?.row) || 0, fr, fc, edge, key, rowHeadWpx);
        }
        return;
      }
      for (const [r, tr] of rows) paintRow(tr, r, fr, fc, edge, key, rowHeadWpx);
    }

    return { counts, height, width, paint };
  }

  host.__CONSORSOFFICE_CREATE_SHEET_FREEZE__ = createFreeze;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
