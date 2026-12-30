(function (host) {
  "use strict";

  // Virtualized spreadsheet grid. The model lives in `sheetDataStore`; this module only
  // materializes the cells around the viewport (plus a small overscan) as real table rows.
  // Logical addressing covers the full 1,048,576 x 16,384 sheet while the DOM stays small.
  const { MAX_ROWS, MAX_COLS } = host.__CONSORSOFFICE_SHEET_REFS__;
  // `DEFAULT_COL_W`: the width of a column a sheet says nothing about (PD-305, PD-306: 8 characters of the 8 px digit of Malgun Gothic 11 pt, up to 8 px); a sheet that does has its own
  // (`defaultColW()`), which the engine works out from the file's `defaultColWidth` and `baseColWidth`.
  const GRID_METRICS = host.__CONSORSOFFICE_SHEET_UTILS__?.GRID_METRICS ?? Object.freeze({ ROW_H: 22, HEAD_H: 19, ROW_HEAD_W: 28, DEFAULT_COL_W: 72 });
  const { ROW_H, HEAD_H, ROW_HEAD_W, DEFAULT_COL_W } = GRID_METRICS;
  const MIN_COL_W = 36, MAX_COL_W = 720;
  host.__CONSORSOFFICE_SHEET_GRID_METRICS__ = GRID_METRICS;
  const OVERSCAN_ROWS = 8, OVERSCAN_COLS = 2, FALLBACK_ROWS = 60, FALLBACK_COLS = 40, DEFAULT_COLS = 8, MIN_ROWS = 12;
  const MAX_TD_POOL = 2048, MAX_TR_POOL = 128;

  const { PACK_STRIDE, colName, colIndex, packCoord, packRef, parseRef, refOf } = host.__CONSORSOFFICE_SHEET_REFS__;
  // The cell text helpers (`sheet-grid-text.js`), the selection classes (`sheet-grid-selection.js`) and the layout classes
  // (`sheet-grid-layout-paint.js`) are loaded before this file.

  const { isNumericText, formatGeneral, cloneSheetStore, measureWrapped, measureLine, setColumnWidthLookup, setDisplayValue, readTdValue } = host.__CONSORSOFFICE_SHEET_GRID_TEXT__;
  // Rows beyond each edge of the window whose formatted text is fetched ahead of a scroll.
  const NUMFMT_PREFETCH_ROWS = 60;

  function hasLayout(vp) {
    return Boolean(vp) && vp.clientHeight > 0 && vp.clientWidth > 0;
  }

  function rowOf(tr) {
    if (tr?.tagName !== "TR") return 0;
    const raw = tr.dataset.row || tr.querySelector("th[data-row]")?.dataset.row;
    return Number(raw) || 0;
  }

  function createSheetGrid(deps) {
    const { document, getSheetName, getEntry, getExtent, getCursor, hooks, getMap } = deps;
    const widthsBySheet = Object.create(null);
    const fallback = { firstRow: 1, cols: DEFAULT_COLS };
    const tdByPacked = new Map(), colHeadByCol = new Map(), rowHeadByRow = new Map();
    // Bounded DOM node pools for detached virtualized rows and cells to avoid GC spikes during scroll.
    const tdPool = [], trPool = [];
    let trCreated = 0, trReused = 0, tdCreated = 0, tdReused = 0;
    let widthCacheSheet = null, view = null, spacerTop = null, spacerBottom = null;
    let widthCacheCols = [], widthCachePrefix = [];
    // Hybrid Canvas 2D overlay state (mounted inside `#sheet-viewport` on demand, zero DOM `<td>` mutations).
    let overlayCanvas = null, overlayCtx = null, overlayRafId = null, overlayRafIsTimeout = false;
    let overlayPendingDraw = null;
    let overlayPersistentDraw = null;
    let syncingOverlay = false;
    let overlayW = -1, overlayH = -1, overlayDpr = -1, overlayScrollL = -1, overlayScrollT = -1;
    let overlayApi = null;
    // Hidden rows and columns and merged ranges of the active sheet (PD-194).
    const layoutApi = host.__CONSORSOFFICE_SHEET_LAYOUT__;
    let widthCacheVersion = -1;
    const layoutOf = () => layoutApi?.get(getSheetName()) || null;
    const defaultColW = () => layoutApi?.defaultColPxOf?.(getSheetName()) ?? DEFAULT_COL_W;
    // The height of a row with none of its own: the grid's `ROW_H` (the stylesheet's), or the default row height of the sheet when a user
    // set one (PD-286).
    const rowBase = () => host.__CONSORSOFFICE_SHEET_ROW_HEIGHT__.baseOf(layoutApi?.defaultRowHeightOf(getSheetName()), ROW_H);
    // Rows follow the height of their wrapped cells (PD-207); `null` where the page cannot measure text.
    const rowFit = host.__CONSORSOFFICE_CREATE_ROW_FIT__?.({
      rowH: rowBase,
      gridRowH: () => ROW_H,
      maxRows: MAX_ROWS,
      getSheetName,
      getMap: getMap || (() => null),
      columnWidth: (c) => colWidth(c),
      isRowHidden: (r) => rowIsHidden(r),
      isMerged: (r, c) => Boolean(layoutApi?.mergeAt(getSheetName(), r, c)),
      measure: (text, width, font, family) => measureWrapped(sampleTd(), text, width, font, family),
      packRef,
      // The heights a user set, as `[[row, px], ...]` (PD-278).
      customHeights: () => (rowHeightsOf() ? host.__CONSORSOFFICE_SHEET_ROW_HEIGHT__.pxEntries(rowHeightsOf()) : []),
    });
    function rowHeightsOf() {
      return layoutApi?.rowHeightsOf(getSheetName()) || null;
    }
    // The column letters and row numbers can be hidden (보기 > 머리글, PD-391): the header band and gutter then measure 0.
    let headersShown = true;
    const headH = () => (headersShown ? HEAD_H : 0);
    const rowHeadW = () => (headersShown ? ROW_HEAD_W : 0);
    // Frozen rows and columns stay in the window whatever the scroll (PD-208).
    const freeze = host.__CONSORSOFFICE_CREATE_SHEET_FREEZE__?.({
      layoutApi,
      getSheetName,
      rowTop: (r) => rowTop(r),
      colLeft: (c) => colLeft(c),
      headH,
      rowHeadW,
      maxRows: MAX_ROWS,
      maxCols: MAX_COLS,
    });
    const frozenCounts = () => (freeze ? freeze.counts() : { rows: 0, cols: 0 });
    const sampleTd = () => {
      seedDomMaps();
      return tdByPacked.values().next().value || null;
    };
    // Row heights are looked up only once a wrapped or large cell exists, a row has a height of a user, or one has been fitted before (it may be gone now).
    // A default row height other than the grid's moves every row, and a large font needs more than a short default row has.
    const wrapRowsPossible = () => Boolean(rowFit) && (lookApi.wrapSeen() || rowFit.any() || Boolean(rowHeightsOf()) || rowBase() !== ROW_H || Boolean(rowFit.baseTall?.()));
    // Works the row heights out again; a sync that ran out of its budget leaves the rest of the rows plain and says so.
    function syncRows() {
      const changed = rowFit.sync();
      const say = rowFit.overBudget() && document.getElementById("status-command-feedback");
      if (say) say.textContent = "행 높이를 맞추기에 시트가 너무 커서 일부 행은 기본 높이로 둠";
      return changed;
    }
    function syncRowFit() {
      if (!wrapRowsPossible() || !syncRows()) return false;
      renderWindow(true);
      return true;
    }
    // The look of a cell as the page paints it: neighbours decide the shared edges, and the edges the rules draw come over the cell's
    // own (PD-284). A rule edge changes the look of the cells beside it too: the rules ask for a "relook" when their edges moved.
    const lookApi = host.__CONSORSOFFICE_SHEET_LOOK__;
    const borderAt = (r, c) => (r < 1 || c < 1 ? undefined : host.__CONSORSOFFICE_SHEET_RULES__.withEdges(getSheetName(), r, c, getEntry(refOf(r, c))?.style?.border));
    const paintLook = (td, m = layoutApi?.mergeAt(getSheetName(), td._row, td._col)) =>
      lookApi?.paintTd(td, td._st, td._row, td._col, borderAt, m && m.r1 === td._row && m.c1 === td._col ? m : null);
    host.__CONSORSOFFICE_SHEET_RULES__?.on("relook", (td) => paintLook(td));

    const viewportEl = () => document.getElementById("sheet-viewport");
    const tbodyEl = () => document.querySelector("#pane-sheet tbody");
    const theadRowEl = () => document.querySelector("#pane-sheet thead tr");
    const tableEl = () => document.querySelector("#pane-sheet table");

    function widths() {
      const name = getSheetName();
      if (!widthsBySheet[name]) widthsBySheet[name] = {};
      return widthsBySheet[name];
    }

    function ensureWidthCache() {
      const name = getSheetName();
      const stamp = layoutApi ? layoutApi.version() : 0;
      if (widthCacheSheet === name && widthCacheVersion === stamp) return;
      widthCacheSheet = name;
      widthCacheVersion = stamp;
      const w = { ...widths() };
      for (const [a, b] of layoutApi ? layoutApi.hiddenColRuns(name) : []) {
        for (let c = a; c <= Math.min(b, MAX_COLS); c += 1) w[c] = 0;
      }
      const keys = Object.keys(w);
      if (keys.length === 0) {
        widthCacheCols = [];
        widthCachePrefix = [];
        return;
      }
      const cols = keys.map(Number).sort((a, b) => a - b);
      const prefix = new Array(cols.length);
      const plain = defaultColW();
      let acc = 0;
      for (let i = 0; i < cols.length; i += 1) {
        acc += w[cols[i]] - plain;
        prefix[i] = acc;
      }
      widthCacheCols = cols;
      widthCachePrefix = prefix;
    }

    function colWidth(c) {
      if (layoutApi?.colHidden(getSheetName(), c)) return 0;
      return widths()[c] || defaultColW();
    }

    // Top edge of `row` and the height of the rows between `first` and `last`, hidden rows counting 0.
    function rowTop(row) {
      const hidden = layoutApi ? layoutApi.rowsHiddenBefore(getSheetName(), row) : 0;
      return (row - 1 - hidden) * rowBase() + (rowFit ? rowFit.extraBefore(row) : 0);
    }

    // Height of the visible rows from `row` to the last one, with the taller rows counted at their height.
    function rowsHeightFrom(row) {
      const name = getSheetName();
      const hiddenAfter = layoutApi ? layoutApi.rowsHiddenTotal(name) - layoutApi.rowsHiddenBefore(name, row) : 0;
      const extra = rowFit ? rowFit.extraTotal() - rowFit.extraBefore(row) : 0;
      return Math.max(0, MAX_ROWS - row + 1 - hiddenAfter) * rowBase() + extra;
    }

    // The row whose band holds the vertical offset `y` of the scrolled content.
    function rowAtY(y) {
      if (!rowFit || !rowFit.any()) return rowAtVisible(Math.max(0, Math.floor(y / rowBase())));
      // Rows under the grid's height put the row below the guess too, so the search covers the whole sheet.
      let lo = 1;
      let hi = MAX_ROWS;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (rowTop(mid) <= y) lo = mid;
        else hi = mid - 1;
      }
      return lo;
    }

    const visibleIndexOf = (row) => row - 1 - (layoutApi ? layoutApi.rowsHiddenBefore(getSheetName(), row) : 0);

    // Sets the height of every materialized row to its height (a plain row keeps the stylesheet's). A row under the stylesheet's
    // takes its height from `--rh` (`row-short`), and a row whose height cuts its cells off keeps them on one line (`row-clip`).
    function applyRowHeights(tbody) {
      if (!rowFit) return;
      for (const tr of tbody.children) {
        const r = rowOf(tr);
        if (r === 0) continue;
        const th = tr.children[0];
        if (!th._rz) (th._rz = th.appendChild(document.createElement("span"))).className = "row-resizer"; // the edge to drag (the first rows come with the page)
        const h = rowFit.heightOf(r);
        const want = h === ROW_H ? "" : h + "px";
        if (tr.style.height !== want) {
          tr.style.height = want;
          if (h < ROW_H) tr.style.setProperty("--rh", want);
          else tr.style.removeProperty("--rh");
        }
        tr.classList.toggle("row-short", h < ROW_H);
        tr.classList.toggle("row-clip", rowFit.isClipped(r));
        const cap = h >= ROW_H && Boolean(want) && Boolean(rowFit.isCapped?.(r));
        tr.classList.toggle("row-cap", cap);
        if (cap) tr.style.setProperty("--rh-cap", want);
        else tr.style.removeProperty("--rh-cap");
      }
    }

    function rowAtVisible(v) {
      return layoutApi ? layoutApi.rowAtVisible(getSheetName(), v) : v + 1;
    }

    function colLeft(c) {
      let x = (c - 1) * defaultColW();
      ensureWidthCache();
      const cols = widthCacheCols;
      const n = cols.length;
      if (n === 0 || cols[0] >= c) return x;
      if (cols[n - 1] < c) return x + widthCachePrefix[n - 1];
      let lo = 0;
      let hi = n - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (cols[mid] < c) lo = mid;
        else hi = mid - 1;
      }
      return x + widthCachePrefix[lo];
    }

    function colAtX(x) {
      let c = Math.min(MAX_COLS, Math.max(1, Math.floor(x / defaultColW()) + 1));
      while (c > 1 && colLeft(c) > x) c -= 1;
      while (c < MAX_COLS && colLeft(c + 1) <= x) c += 1;
      return c;
    }

    function setColWidth(c, px) {
      const w = Math.max(MIN_COL_W, Math.min(MAX_COL_W, Math.round(px)));
      if (w === defaultColW()) delete widths()[c];
      else widths()[c] = w;
      widthCacheSheet = null;
      return w;
    }

    // Custom column widths of every sheet as `{ [sheet]: { [1-based column]: px } }` (a copy), and the
    // inverse used when a file is opened (PD-089). Widths are clamped like a manual resize.
    function getAllWidths() {
      const out = {};
      Object.keys(widthsBySheet).forEach((name) => {
        if (Object.keys(widthsBySheet[name]).length > 0) out[name] = { ...widthsBySheet[name] };
      });
      return out;
    }

    function replaceAllWidths(bySheet) {
      Object.keys(widthsBySheet).forEach((name) => delete widthsBySheet[name]);
      Object.keys(bySheet || {}).forEach((name) => {
        const next = {};
        Object.keys(bySheet[name] || {}).forEach((c) => {
          const w = Math.max(MIN_COL_W, Math.min(MAX_COL_W, Math.round(Number(bySheet[name][c]))));
          // A width equal to the sheet's default stays: the file wrote it down, and the default of the sheet may arrive after it.
          if (Number.isFinite(w)) next[Number(c)] = w;
        });
        widthsBySheet[name] = next;
      });
      widthCacheSheet = null;
      rowFit?.markAllDirty?.();
    }

    const frozenHeight = (n) => (n > 0 ? freeze.height(n) : 0);
    const frozenWidth = (n) => (n > 0 ? freeze.width(n) : 0);

    function computeView() {
      const vp = viewportEl();
      if (hasLayout(vp)) {
        const { rows: fr, cols: fc } = frozenCounts();
        const first = rowAtY(vp.scrollTop + frozenHeight(fr));
        const top = visibleIndexOf(first);
        // Rows under the grid's height put more of them in the viewport: the last one is found by its position.
        const visible = rowFit?.any() ? visibleIndexOf(rowAtY(vp.scrollTop + vp.clientHeight)) - top + 1 : Math.ceil((vp.clientHeight - headH()) / rowBase()) + 1;
        return {
          layout: true,
          fr,
          fc,
          r0: Math.max(fr + 1, rowAtVisible(Math.max(0, top - OVERSCAN_ROWS))),
          r1: Math.min(MAX_ROWS, rowAtVisible(top + visible + OVERSCAN_ROWS)),
          c0: Math.max(fc + 1, colAtX(vp.scrollLeft + frozenWidth(fc)) - OVERSCAN_COLS),
          c1: Math.min(MAX_COLS, colAtX(vp.scrollLeft + vp.clientWidth) + OVERSCAN_COLS),
        };
      }
      const ext = getExtent();
      const cur = getCursor();
      const rows = Math.min(FALLBACK_ROWS, Math.max(MIN_ROWS, ext.rows));
      if (cur.row < fallback.firstRow || cur.row >= fallback.firstRow + rows) {
        fallback.firstRow = Math.max(1, Math.min(MAX_ROWS - rows + 1, cur.row - 5));
        if (cur.row <= rows) fallback.firstRow = 1;
      }
      fallback.cols = Math.min(FALLBACK_COLS, Math.max(fallback.cols, DEFAULT_COLS, ext.cols, cur.col));
      return {
        layout: false,
        r0: fallback.firstRow,
        r1: fallback.firstRow + rows - 1,
        c0: 1,
        c1: fallback.cols,
      };
    }

    // `keepText`: the cell is being typed in, so its text and its type stay what they are (the model has not got them yet).
    function paintTd(td, entry, keepText = false) {
      const value = entry?.value ?? "";
      const formula = entry?.formula || "";
      td._nf = entry?.style?.numFmt || "";
      // The formula is on the cell before its text is drawn: 수식 표시 draws the formula in place of the value.
      if (formula) td.dataset.formula = formula;
      else delete td.dataset.formula;
      if (!keepText) {
        td._ct = formula ? "" : (entry?.t || "");
        setDisplayValue(td, value);
      }
      // A cell an array filled (PD-217) keeps the address of the formula that made it.
      if (entry?.spillOf) td.dataset.spillOf = entry.spillOf; else delete td.dataset.spillOf;
      host.__CONSORSOFFICE_SHEET_LINK__?.paint(td, entry?.link, entry);
      if (layoutApi?.noteAtRef(getSheetName(), td.dataset.cell)) td.dataset.note = "true";
      else if (td.dataset.note !== undefined) delete td.dataset.note;
      const errorColor = host.__CONSORSOFFICE_SHEET_ERROR_CHECK__?.indicatorOf?.(getSheetName(), td.dataset.cell, entry) || "";
      if (errorColor) {
        td.dataset.errorCheck = "true";
        td.style.setProperty("--cell-error-color", errorColor);
      } else {
        if (td.dataset.errorCheck !== undefined) delete td.dataset.errorCheck;
        td.style.removeProperty?.("--cell-error-color");
      }
      const st = entry?.style;
      td.style.fontWeight = st?.fontWeight || "";
      td.style.fontStyle = st?.fontStyle || "";
      td.style.textDecoration = st?.textDecoration || "";
      td.style.fontSize = st?.fontSize || "";
      td.style.fontFamily = st?.fontFamily || "";
      if (st?.baseline) td.dataset.baseline = st.baseline;
      else if (td.dataset.baseline !== undefined) delete td.dataset.baseline;
      td.classList.toggle("eo-cell-shrink", Boolean(st?.shrinkToFit));
      td.classList.toggle("eo-cell-sub", st?.baseline === "sub");
      td.classList.toggle("eo-cell-sup", st?.baseline === "sup");
      td._st = st;
      // A locked cell of a protected sheet cannot be typed into (PD-216).
      const guard = host.__CONSORSOFFICE_SHEET_PROTECT__;
      const editable = !guard || guard.cellEditable(getSheetName(), td._row, td._col, st);
      // A cell that cannot be typed into still takes the keyboard focus, so the arrows and the copy keys keep working on it.
      if ((td.getAttribute("contenteditable") === "true") !== editable) {
        td.setAttribute("contenteditable", editable ? "true" : "false");
        if (editable) td.removeAttribute("tabindex");
        else td.setAttribute("tabindex", "-1");
      }
      paintLook(td);
      host.__CONSORSOFFICE_SHEET_TABLE_STYLE__?.paintTd(td, getSheetName());
      host.__CONSORSOFFICE_SHEET_RULES__?.paintTd(td, getSheetName());
      host.__CONSORSOFFICE_SHEET_SPARK__?.paintTd(td, getSheetName());
    }

    function resetPooledTd(td) {
      hooks.onRecycleTd?.(td);
      td.textContent = "";
      td.className = "";
      td.removeAttribute("style");
      td.removeAttribute("tabindex");
      td.removeAttribute("title");
      td.removeAttribute("aria-label");
      td.setAttribute("contenteditable", "true");
      if (td.dataset) {
        for (const key of Object.keys(td.dataset)) delete td.dataset[key];
      }
      td._row = 0;
      td._col = 0;
      td._nf = "";
      td._ct = "";
      td._st = undefined;
      td._lk = undefined;
      td._nfColor = "";
      td._sparkKey = undefined;
      td._pinned = false;
      td._tsKey = undefined;
      td._cfKey = undefined;
    }

    function releaseTd(td) {
      if (!td || td === document.activeElement) return;
      if (td.classList?.contains?.("sheet-spacer-x")) return;
      if (tdPool.length >= MAX_TD_POOL) {
        hooks.onRecycleTd?.(td);
        return;
      }
      resetPooledTd(td);
      tdPool.push(td);
    }

    function releaseRow(tr) {
      if (!tr || (tr.className && String(tr.className).includes("sheet-spacer"))) return;
      const kids = Array.from(tr.children || []);
      let th = null;
      for (let i = 0; i < kids.length; i += 1) {
        const el = kids[i];
        if (i === 0 && el.tagName === "TH") {
          th = el;
          continue;
        }
        el.remove();
        if (el.tagName === "TD" && el.dataset?.cell) releaseTd(el);
      }
      if (!th || trPool.length >= MAX_TR_POOL) return;
      tr.className = "";
      tr.removeAttribute("style");
      if (tr.dataset) delete tr.dataset.row;
      tr._freezeKey = undefined;
      th.className = "";
      th.removeAttribute("style");
      if (th.dataset) {
        delete th.dataset.row;
        delete th.dataset.hiddenRun;
      }
      th._pinned = false;
      trPool.push(tr);
    }

    function createTd(ref, r, c) {
      let td;
      if (tdPool.length > 0) {
        td = tdPool.pop();
        tdReused += 1;
      } else {
        td = document.createElement("td");
        td.setAttribute("contenteditable", "true");
        tdCreated += 1;
      }
      td.dataset.cell = ref;
      td._row = r;
      td._col = c;
      paintTd(td, getEntry(ref));
      if (hooks.bindTd) hooks.bindTd(td);
      return td;
    }

    function createHeaderCell(c) {
      const th = document.createElement("th");
      th.dataset.col = colName(c);
      const r1c1 = host.__CONSORSOFFICE_OFFICE_OPTIONS__?.sheetR1C1?.() === true;
      th.textContent = r1c1 ? String(c) : colName(c);
      th.style.width = colWidth(c) + "px";
      const handle = document.createElement("span");
      handle.className = "col-resizer";
      handle.dataset.colResizer = colName(c);
      th.appendChild(handle);
      return th;
    }

    function frozenHead(c) {
      const th = createHeaderCell(c);
      colHeadByCol.set(c, th);
      return th;
    }

    function spacerHead(width) {
      const th = document.createElement("th");
      th.className = "sheet-spacer-head";
      th.style.width = width + "px";
      return th;
    }

    function spacerCell() {
      const td = document.createElement("td");
      td.className = "sheet-spacer-x";
      return td;
    }

    function rebuildHead(headRow, v) {
      colHeadByCol.clear();
      const corner = headRow.children[0];
      const list = [];
      if (corner) list.push(corner);
      const fc = v.layout ? v.fc : 0;
      for (let c = 1; c <= fc; c += 1) list.push(frozenHead(c));
      const left = colLeft(v.c0) - colLeft(fc + 1);
      if (v.layout && left > 0) list.push(spacerHead(left));
      for (let c = v.c0; c <= v.c1; c += 1) {
        const th = createHeaderCell(c);
        colHeadByCol.set(c, th);
        list.push(th);
      }
      const right = colLeft(MAX_COLS + 1) - colLeft(v.c1 + 1);
      if (v.layout && right > 0) list.push(spacerHead(right));
      headRow.replaceChildren(...list);
      if (corner) corner.style.width = rowHeadW() + "px";
    }

    function buildCells(tr, r, v) {
      const old = new Map();
      const children = Array.from(tr.children);
      const rowBase = r * PACK_STRIDE;
      const fc = v.layout ? v.fc : 0;
      const colInWindow = (c) => (c >= 1 && c <= fc) || (c >= v.c0 && c <= v.c1);
      for (let i = 0; i < children.length; i += 1) {
        const el = children[i];
        if (el.tagName === "TD" && el.dataset.cell) {
          const c = el._col > 0 ? el._col : (packRef(el.dataset.cell) & 0x7fff);
          if (c > 0) tdByPacked.delete(rowBase + c);
          if (c > 0 && colInWindow(c)) {
            old.set(el.dataset.cell, el);
          } else {
            el.remove();
            releaseTd(el);
          }
        }
      }
      const list = [children[0]];
      const place = (c) => {
        const ref = refOf(r, c);
        const td = old.get(ref) || createTd(ref, r, c);
        td._row = r;
        td._col = c;
        tdByPacked.set(rowBase + c, td);
        list.push(td);
      };
      for (let c = 1; c <= fc; c += 1) place(c);
      if (v.layout && v.c0 > fc + 1) list.push(spacerCell());
      for (let c = v.c0; c <= v.c1; c += 1) place(c);
      if (v.layout && v.c1 < MAX_COLS) list.push(spacerCell());
      // Reconcile children in place so surviving focused cells are never detached and blurred on horizontal scroll.
      const keep = new Set(list);
      for (let i = tr.children.length - 1; i >= 0; i -= 1) {
        const child = tr.children[i];
        if (!keep.has(child)) child.remove();
      }
      for (let i = 0; i < list.length; i += 1) {
        const node = list[i];
        const cur = tr.children[i];
        if (cur !== node) tr.insertBefore(node, cur || null);
      }
    }

    function buildRow(r, v) {
      let tr;
      let th;
      if (trPool.length > 0) {
        tr = trPool.pop();
        trReused += 1;
        tr.dataset.row = String(r);
        th = tr.children[0];
        th.dataset.row = String(r);
        if (th.firstChild && th.firstChild.nodeType === 3) {
          th.firstChild.nodeValue = String(r);
        } else {
          th.textContent = String(r);
          if (th._rz && th._rz.parentNode !== th) th.appendChild(th._rz);
        }
      } else {
        trCreated += 1;
        tr = document.createElement("tr");
        tr.dataset.row = String(r);
        th = document.createElement("th");
        th.dataset.row = String(r);
        th.textContent = String(r);
        tr.appendChild(th);
      }
      rowHeadByRow.set(r, th);
      buildCells(tr, r, v);
      return tr;
    }

    function makeSpacerRow(cls) {
      const tr = document.createElement("tr");
      tr.className = "sheet-spacer " + cls;
      const td = document.createElement("td");
      td.className = "sheet-spacer-y";
      tr.appendChild(td);
      return tr;
    }

    function syncSpacers(tbody, v) {
      if (!v.layout) {
        if (spacerTop) spacerTop.remove();
        if (spacerBottom) spacerBottom.remove();
        return;
      }
      if (!spacerTop) spacerTop = makeSpacerRow("sheet-spacer-top");
      if (!spacerBottom) spacerBottom = makeSpacerRow("sheet-spacer-bottom");
      // The frozen rows come before the top spacer.
      const kids = tbody.children;
      let first = null;
      let want = 0;
      for (let i = 0; i < kids.length; i += 1) {
        const tr = kids[i];
        if (tr === spacerTop) continue;
        if (rowOf(tr) > v.fr) { first = tr; break; }
        want += 1;
      }
      let topIndex = -1;
      for (let i = 0; i < kids.length; i += 1) {
        if (kids[i] === spacerTop) { topIndex = i; break; }
      }
      if (topIndex !== want) {
        spacerTop.remove();
        if (first) first.before(spacerTop);
        else tbody.appendChild(spacerTop);
      }
      if (tbody.children[tbody.children.length - 1] !== spacerBottom) {
        spacerBottom.remove();
        tbody.appendChild(spacerBottom);
      }
      spacerTop.children[0].style.height = rowTop(v.r0) - frozenHeight(v.fr) + "px";
      spacerBottom.children[0].style.height = rowsHeightFrom(v.r1 + 1) + "px";
    }

    function activeGridTd() {
      const ae = document.activeElement;
      const inGrid = ae?.tagName === "TD" && ae.dataset?.cell;
      return inGrid ? ae : null;
    }

    function willDropFocus(next, sameCols) {
      const ae = activeGridTd();
      if (!ae) return false;
      const p = parseRef(ae.dataset.cell);
      if (!p) return false;
      const fr = next.layout ? next.fr || 0 : 0;
      const fc = next.layout ? next.fc || 0 : 0;
      if (rowIsHidden(p.row)) return true;
      if (p.row > fr && (p.row < next.r0 || p.row > next.r1)) return true;
      if (sameCols) return false;
      return p.col > fc && (p.col < next.c0 || p.col > next.c1);
    }

    function syncTableWidth(table, v) {
      const inner = v.layout ? colLeft(MAX_COLS + 1) : colLeft(v.c1 + 1);
      table.style.width = rowHeadW() + inner + "px";
    }

    // A hidden row has no `tr`: an auto filter can hide nearly every row, so a window of visible rows spans thousands.
    const rowIsHidden = (r) => Boolean(layoutApi) && layoutApi.rowHidden(getSheetName(), r);

    // Drops rows outside the window and refreshes the survivors; returns them keyed by row number.
    function reconcileExistingRows(tbody, next, sameCols) {
      const existing = new Map();
      const children = Array.from(tbody.children);
      for (let idx = 0; idx < children.length; idx += 1) {
        const tr = children[idx];
        if (tr.className && String(tr.className).includes("sheet-spacer")) continue;
        const r = rowOf(tr);
        if ((r < next.r0 && !(next.layout && r <= next.fr)) || r > next.r1 || r === 0 || rowIsHidden(r)) {
          if (r > 0) {
            rowHeadByRow.delete(r);
            const rowBase = r * PACK_STRIDE;
            const ch = tr.children;
            for (let i = 0; i < ch.length; i += 1) {
              const el = ch[i];
              if (el._col > 0) tdByPacked.delete(rowBase + el._col);
              else if (el.dataset?.cell) tdByPacked.delete(packRef(el.dataset.cell));
            }
          }
          tr.remove();
          releaseRow(tr);
          continue;
        }
        existing.set(r, tr);
        if (tr.children[0]) rowHeadByRow.set(r, tr.children[0]);
        if (!tr.dataset.row) tr.dataset.row = String(r);
        if (!sameCols) buildCells(tr, r, next);
      }
      return existing;
    }

    function insertMissingRows(tbody, existing, next) {
      // Each new row goes before the next row that is already there, else at the end. `existing` keeps DOM order (ascending rows).
      const later = [...existing.keys()];
      let at = 0;
      const place = (r) => {
        while (at < later.length && later[at] < r) at += 1;
        if (existing.has(r) || rowIsHidden(r)) return;
        const tr = buildRow(r, next);
        // A frozen row with no frozen row after it goes before the top spacer.
        if (next.layout && r <= next.fr && (at >= later.length || later[at] > next.fr) && spacerTop?.parentElement === tbody) spacerTop.before(tr);
        else if (at < later.length) existing.get(later[at]).before(tr);
        else if (spacerBottom && spacerBottom.parentElement === tbody) spacerBottom.before(tr);
        else tbody.appendChild(tr);
      };
      for (let r = 1; next.layout && r <= next.fr; r += 1) place(r);
      for (let r = next.r0; r <= next.r1; r += 1) place(r);
    }

    // Asks for the display text of formatted cells just beyond the window (PD-193), so the rows a
    // scroll brings in are drawn with their format at once instead of being repainted when the
    // answer arrives. Only a sheet that has drawn a formatted cell pays the scan.
    function prefetchNumFmt(v) {
      const display = host.__CONSORSOFFICE_SHEET_NUMFMT_DISPLAY__;
      if (!display?.active() || !v.layout) return;
      const scan = (from, to) => {
        for (let r = Math.max(1, from); r <= Math.min(MAX_ROWS, to); r += 1) {
          if (rowIsHidden(r)) continue;
          for (let c = v.c0; c <= v.c1; c += 1) {
            const entry = getEntry(refOf(r, c));
            const code = entry?.style?.numFmt;
            if (code) display.shown(code, String(entry.value ?? ""));
          }
        }
      };
      scan(v.r0 - NUMFMT_PREFETCH_ROWS, v.r0 - 1);
      scan(v.r1 + 1, v.r1 + NUMFMT_PREFETCH_ROWS);
    }

    // Brings the DOM window in line with the viewport. Returns true when rows/cells changed.
    function renderWindow(force) {
      const tbody = tbodyEl();
      const headRow = theadRowEl();
      const table = tableEl();
      if (!tbody || !headRow || !table) return false;
      const next = computeView();
      const prev = view;
      const sameCols =
        Boolean(prev) && prev.c0 === next.c0 && prev.c1 === next.c1 && prev.layout === next.layout && prev.fc === next.fc;
      const sameRows = Boolean(prev) && prev.r0 === next.r0 && prev.r1 === next.r1 && prev.fr === next.fr;
      if (!force && sameCols && sameRows) return false;
      if (willDropFocus(next, sameCols) && hooks.beforeStructuralChange) hooks.beforeStructuralChange();
      view = next;
      // A forced render also rebuilds the header: column widths are per sheet (tab switch, file open).
      if (!sameCols || force) rebuildHead(headRow, next);

      const existing = reconcileExistingRows(tbody, next, sameCols);
      syncSpacers(tbody, next);
      insertMissingRows(tbody, existing, next);
      applyRowHeights(tbody);
      syncTableWidth(table, next);
      applyLayoutClasses();
      freeze?.paint(headRow, tbody, next);
      syncOverlay();
      if (hooks.afterRender) hooks.afterRender();
      prefetchNumFmt(next);
      return true;
    }

    const applyLayoutClasses = host.__CONSORSOFFICE_CREATE_SHEET_GRID_LAYOUT_PAINT__({
      document, layoutApi, layoutOf, getSheetName, tdByPacked, colHeadByCol, rowHeadByRow, seedDomMaps, colLeft, rowTop, colWidth, rowHeight: (r) => rowTop(r + 1) - rowTop(r),
    });

    // Shows or hides the column letters and row numbers and redraws with the geometry that follows.
    function setHeadersShown(shown) {
      if (headersShown === shown) return;
      headersShown = shown;
      const table = document.getElementById("sheet-grid");
      if (table) table.dataset.headings = shown ? "on" : "off";
      layoutChanged();
    }

    // The layout changed (hide, unhide, merge, edit): redraw with the new row and column geometry.
    function layoutChanged() {
      widthCacheSheet = null;
      rowFit?.markAllDirty?.();
      if (wrapRowsPossible()) syncRows();
      const rendered = renderWindow(true);
      hooks.afterLayout?.();
      return rendered;
    }

    function seedDomMaps() {
      if (tdByPacked.size > 0) return;
      const headRow = theadRowEl();
      if (headRow) {
        const ch = headRow.children;
        for (let i = 0; i < ch.length; i += 1) {
          const colStr = ch[i].dataset?.col;
          if (colStr) colHeadByCol.set(colIndex(colStr), ch[i]);
        }
      }
      const tbody = tbodyEl();
      if (!tbody) return;
      const rows = tbody.children;
      for (let i = 0; i < rows.length; i += 1) {
        const tr = rows[i];
        const r = rowOf(tr);
        if (r <= 0) continue;
        if (tr.children[0]) rowHeadByRow.set(r, tr.children[0]);
        const cells = tr.children;
        for (let j = 1; j < cells.length; j += 1) {
          const td = cells[j];
          const ref = td.dataset?.cell;
          if (!ref) continue;
          const packed = packRef(ref);
          if (packed !== 0) {
            td._row = r;
            td._col = packed & 0x7fff;
            tdByPacked.set(packed, td);
          }
        }
      }
    }

    function getTdAt(row, col) {
      seedDomMaps();
      const td = tdByPacked.get(packCoord(row, col));
      if (td && td.isConnected !== false) return td;
      const found = document.querySelector('#pane-sheet td[data-cell="' + refOf(row, col) + '"]');
      if (found) {
        found._row = row;
        found._col = col;
        tdByPacked.set(packCoord(row, col), found);
      }
      return found;
    }

    const paintSelectionRange = host.__CONSORSOFFICE_CREATE_SHEET_GRID_SELECTION__({ tdByPacked, colHeadByCol, rowHeadByRow, seedDomMaps, getView: () => view });

    // Repaints every materialized cell from the model (keeps the elements, so focus survives).
    // `isTyping(td)` marks a cell that keeps the text it is typed in.
    function refreshCells(isTyping = null) {
      const tbody = tbodyEl();
      if (!tbody) return [];
      seedDomMaps();
      host.__CONSORSOFFICE_SHEET_SPARK__?.invalidate();
      const tds = [];
      for (const td of tdByPacked.values()) {
        paintTd(td, getEntry(td.dataset.cell), isTyping ? isTyping(td) : false);
        tds.push(td);
      }
      applyLayoutClasses();
      if (wrapRowsPossible() && syncRows()) renderWindow(true);
      return tds;
    }

    // Shows the answers of the engine for formatted cells that were drawn before they arrived; a
    // cell being edited keeps its text.
    function repaintNumFmt() {
      seedDomMaps();
      for (const td of tdByPacked.values()) {
        if (td._nf && td.dataset.editMode === undefined) setDisplayValue(td, readTdValue(td));
      }
    }

    // 수식 표시 was switched: the cells with a formula show the formula or the value again; a cell being edited keeps its text.
    function repaintFormulas() {
      seedDomMaps();
      const dtApi = host.__CONSORSOFFICE_SHEET_DATA_TABLE__;
      const sheet = getSheetName();
      for (const td of tdByPacked.values()) {
        if (td.dataset.editMode !== undefined) continue;
        if (td.dataset.formula || dtApi?.tableFormulaAt?.(sheet, td._row, td._col)) {
          setDisplayValue(td, readTdValue(td));
        }
      }
    }

    // A column of another width shows its formatted numbers in full or as hash marks again.
    function repaintNumFmtColumn(c) {
      seedDomMaps();
      for (const td of tdByPacked.values()) {
        if (td._col === c && td._nf && td.dataset.editMode === undefined) setDisplayValue(td, readTdValue(td));
      }
    }

    // Repaints only the rule appearance (conditional formatting) of the materialized cells, so
    // a cell being edited keeps its text.
    function repaintFx() {
      seedDomMaps();
      const sheet = getSheetName();
      for (const td of tdByPacked.values()) host.__CONSORSOFFICE_SHEET_RULES__?.paintTd(td, sheet);
    }

    function ensureVisible(row, col) {
      const vp = viewportEl();
      if (hasLayout(vp)) {
        // A frozen row or column is always in view; the others scroll clear of the frozen ones.
        const { rows: fr, cols: fc } = frozenCounts();
        const viewH = vp.clientHeight - headH();
        const top = rowTop(row);
        const bottom = top + (rowFit ? rowFit.heightOf(row) : rowBase());
        if (row > fr && top < vp.scrollTop + frozenHeight(fr)) vp.scrollTop = top - frozenHeight(fr);
        else if (row > fr && bottom > vp.scrollTop + viewH) vp.scrollTop = bottom - viewH;
        const left = colLeft(col);
        const viewW = vp.clientWidth - rowHeadW();
        if (col > fc && left < vp.scrollLeft + frozenWidth(fc)) vp.scrollLeft = left - frozenWidth(fc);
        else if (col > fc && left + colWidth(col) > vp.scrollLeft + viewW) vp.scrollLeft = left + colWidth(col) - viewW;
      }
      return renderWindow(false);
    }

    // Applies a new column width to the live header cell and the table width.
    setColumnWidthLookup(colWidth);

    // Sets the widths of several columns (`[[column, px], ...]`) and brings the page up to date once: the row heights of wrapped
    // cells are worked out one time for the lot, not once per column. Returns the widths as set.
    function applyColWidths(list) {
      const set = list.map(([c, px]) => {
        const w = setColWidth(c, px);
        repaintNumFmtColumn(c);
        const th = colHeadByCol.get(c) || document.querySelector('#pane-sheet th[data-col="' + colName(c) + '"]');
        if (th) th.style.width = w + "px";
        return w;
      });
      rowFit?.markAllDirty?.();
      if (wrapRowsPossible() && syncRows()) renderWindow(true);
      const table = tableEl();
      if (table && view) syncTableWidth(table, view);
      syncOverlay(true);
      return set;
    }

    const applyColWidth = (c, px) => applyColWidths([[c, px]])[0];

    function visibleRowSpan() {
      const vp = viewportEl();
      if (hasLayout(vp)) return Math.max(1, Math.floor((vp.clientHeight - headH()) / rowBase()) - 1);
      return 20;
    }

    function getTdByRef(ref) {
      seedDomMaps();
      const packed = packRef(ref);
      const td = packed > 0 ? tdByPacked.get(packed) : null;
      return td && td.isConnected !== false ? td : null;
    }

    function forEachMaterializedTd(cb) {
      seedDomMaps();
      tdByPacked.forEach((td) => {
        if (td && td.isConnected !== false) cb(td);
      });
    }

    // ---- Hybrid Canvas 2D Overlay (zero DOM <td> mutations for sweeps & shadow diff) ----------

    function syncOverlay(redrawIfPersistent = false) {
      if (!overlayCanvas) return null;
      const vp = viewportEl();
      if (!vp) return null;
      if (overlayCanvas.parentElement !== vp) vp.appendChild(overlayCanvas);
      const w = Math.max(0, Math.round(vp.clientWidth || 0));
      const h = Math.max(0, Math.round(vp.clientHeight || 0));
      const dpr = Math.max(1, Number(host.devicePixelRatio) || 1);
      const sl = Math.max(0, vp.scrollLeft || 0);
      const st = Math.max(0, vp.scrollTop || 0);
      const sizeChanged = w !== overlayW || h !== overlayH || dpr !== overlayDpr;
      const scrollChanged = sl !== overlayScrollL || st !== overlayScrollT;
      if (sizeChanged) {
        overlayW = w;
        overlayH = h;
        overlayDpr = dpr;
        overlayCanvas.width = Math.round(w * dpr);
        overlayCanvas.height = Math.round(h * dpr);
        overlayCanvas.style.width = w + "px";
        overlayCanvas.style.height = h + "px";
      }
      if (scrollChanged) {
        overlayScrollL = sl;
        overlayScrollT = st;
        overlayCanvas.style.left = sl + "px";
        overlayCanvas.style.top = st + "px";
      }
      if (
        !syncingOverlay &&
        typeof overlayPersistentDraw === "function" &&
        (redrawIfPersistent || sizeChanged || scrollChanged) &&
        !overlayPendingDraw
      ) {
        syncingOverlay = true;
        try {
          requestOverlayDraw(overlayPersistentDraw);
        } finally {
          syncingOverlay = false;
        }
      }
      return overlayCanvas;
    }

    function ensureOverlayCanvas() {
      const vp = viewportEl();
      if (!vp) return null;
      if (!overlayCanvas || overlayCanvas.parentElement !== vp) {
        overlayCanvas = vp.querySelector?.(":scope > canvas.eo-sheet-canvas-overlay") || null;
        if (!overlayCanvas) {
          overlayCanvas = document.createElement("canvas");
          overlayCanvas.className = "eo-sheet-canvas-overlay";
          overlayCanvas.setAttribute("aria-hidden", "true");
          vp.appendChild(overlayCanvas);
        }
        overlayCtx = typeof overlayCanvas.getContext === "function" ? overlayCanvas.getContext("2d") : null;
        overlayW = -1;
        overlayH = -1;
        overlayDpr = -1;
        overlayScrollL = -1;
        overlayScrollT = -1;
      }
      const prevSyncing = syncingOverlay;
      syncingOverlay = true;
      try {
        return syncOverlay(false);
      } finally {
        syncingOverlay = prevSyncing;
      }
    }

    function getOverlayViewportMetrics() {
      const vp = viewportEl();
      const { rows: fr, cols: fc } = frozenCounts();
      const fh = frozenHeight(fr);
      const fw = frozenWidth(fc);
      const hh = headH();
      const rhw = rowHeadW();
      return {
        width: Math.max(0, Math.round(vp?.clientWidth || 0)),
        height: Math.max(0, Math.round(vp?.clientHeight || 0)),
        dpr: Math.max(1, Number(host.devicePixelRatio) || 1),
        scrollLeft: Math.max(0, vp?.scrollLeft || 0),
        scrollTop: Math.max(0, vp?.scrollTop || 0),
        headH: hh,
        rowHeadW: rhw,
        frozenRows: fr,
        frozenCols: fc,
        frozenHeight: fh,
        frozenWidth: fw,
        contentLeft: rhw + fw,
        contentTop: hh + fh,
        hasLayout: hasLayout(vp),
      };
    }

    function getOverlayCellRect(row, col) {
      if (!Number.isInteger(row) || !Number.isInteger(col) || row < 1 || row > MAX_ROWS || col < 1 || col > MAX_COLS) return null;
      if (rowIsHidden(row) || layoutApi?.colHidden(getSheetName(), col)) return null;
      const w = colWidth(col);
      const h = rowFit ? rowFit.heightOf(row) : rowBase();
      if (w <= 0 || h <= 0) return null;
      const vp = viewportEl();
      const { rows: fr, cols: fc } = frozenCounts();
      const sl = Math.max(0, vp?.scrollLeft || 0);
      const st = Math.max(0, vp?.scrollTop || 0);
      const frozenRow = row <= fr;
      const frozenCol = col <= fc;
      const rhw = rowHeadW();
      const hh = headH();
      const x = rhw + colLeft(col) - (frozenCol ? 0 : sl);
      const y = hh + rowTop(row) - (frozenRow ? 0 : st);
      const clipL = frozenCol ? rhw : rhw + frozenWidth(fc);
      const clipT = frozenRow ? hh : hh + frozenHeight(fr);
      const vpW = vp?.clientWidth || 0;
      const vpH = vp?.clientHeight || 0;
      const visible = hasLayout(vp) ? (x + w > clipL && x < vpW && y + h > clipT && y < vpH) : true;
      return { x, y, width: w, height: h, right: x + w, bottom: y + h, row, col, frozenRow, frozenCol, visible };
    }

    function getOverlayVisibleRowRange() {
      const vp = viewportEl();
      if (hasLayout(vp)) {
        const { rows: fr, cols: fc } = frozenCounts();
        const r0 = Math.max(fr + 1, rowAtY((vp.scrollTop || 0) + frozenHeight(fr)));
        const r1 = Math.min(MAX_ROWS, Math.max(r0, rowAtY((vp.scrollTop || 0) + vp.clientHeight)));
        const c0 = Math.max(fc + 1, colAtX((vp.scrollLeft || 0) + frozenWidth(fc)));
        const c1 = Math.min(MAX_COLS, Math.max(c0, colAtX((vp.scrollLeft || 0) + vp.clientWidth)));
        return { r0, r1, c0, c1, frozenRows: fr, frozenCols: fc };
      }
      return {
        r0: view?.r0 ?? fallback.firstRow,
        r1: view?.r1 ?? (fallback.firstRow + FALLBACK_ROWS - 1),
        c0: view?.c0 ?? 1,
        c1: view?.c1 ?? fallback.cols,
        frozenRows: 0,
        frozenCols: 0,
      };
    }

    function cancelOverlayFrame() {
      if (overlayRafId === null) return;
      const id = overlayRafId;
      overlayRafId = null;
      if (overlayRafIsTimeout) host.clearTimeout?.(id);
      else host.cancelAnimationFrame?.(id);
    }

    function clearOverlay() {
      cancelOverlayFrame();
      overlayPendingDraw = null;
      overlayPersistentDraw = null;
      if (overlayCtx && overlayCanvas) {
        overlayCtx.setTransform?.(1, 0, 0, 1, 0, 0);
        overlayCtx.clearRect?.(0, 0, overlayCanvas.width || 0, overlayCanvas.height || 0);
      }
    }

    function setPersistentDraw(drawFn) {
      const prev = overlayPersistentDraw;
      overlayPersistentDraw = typeof drawFn === "function" ? drawFn : null;
      if (overlayPersistentDraw) {
        requestOverlayDraw(overlayPersistentDraw);
      } else if (prev && overlayPendingDraw === prev) {
        cancelOverlayFrame();
        overlayPendingDraw = null;
      }
    }

    function requestOverlayDraw(drawFn) {
      if (typeof drawFn !== "function") return;
      ensureOverlayCanvas();
      overlayPendingDraw = drawFn;
      if (overlayRafId !== null) return;
      const runFrame = () => {
        overlayRafId = null;
        const fn = overlayPendingDraw;
        overlayPendingDraw = null;
        if (!fn) return;
        ensureOverlayCanvas();
        const metrics = getOverlayViewportMetrics();
        if (!overlayCtx) return;
        overlayCtx.setTransform?.(metrics.dpr, 0, 0, metrics.dpr, 0, 0);
        overlayCtx.clearRect?.(0, 0, metrics.width, metrics.height);
        fn(overlayCtx, metrics, overlayApi);
      };
      if (typeof host.requestAnimationFrame === "function") {
        overlayRafIsTimeout = false;
        overlayRafId = host.requestAnimationFrame(runFrame);
      } else {
        overlayRafIsTimeout = true;
        overlayRafId = host.setTimeout(runFrame, 16);
      }
    }

    function getCanvasOverlay() {
      ensureOverlayCanvas();
      if (!overlayApi) {
        overlayApi = {
          get canvas() {
            return ensureOverlayCanvas();
          },
          get ctx() {
            ensureOverlayCanvas();
            return overlayCtx;
          },
          getViewportMetrics: getOverlayViewportMetrics,
          getCellRect: getOverlayCellRect,
          getVisibleRowRange: getOverlayVisibleRowRange,
          requestDraw: requestOverlayDraw,
          setPersistentDraw,
          getPersistentDraw: () => overlayPersistentDraw,
          clear: clearOverlay,
        };
      }
      return overlayApi;
    }

    function install() {
      const vp = viewportEl();
      if (vp && typeof vp.addEventListener === "function") {
        vp.addEventListener("scroll", () => {
          renderWindow(false);
          syncOverlay(true);
        });
      }
      const RO = host.ResizeObserver;
      if (vp && typeof RO === "function") {
        new RO(() => {
          renderWindow(false);
          syncOverlay(true);
        }).observe(vp);
      }
    }

    // Pictures and charts on the content of the grid (PD-299). `anchorAt` gives the cells a rectangle of the content (`gx`, `gy`
    // from the top left of the first cell, in px) starts and ends on, with the EMU offsets in them, as a two-cell anchor says it.
    const emuPerPx = () => layoutApi?.EMU_PER_PX || 9525;
    const emuToPx = (emu) => Math.round((Number(emu) || 0) / emuPerPx());
    const rowAtContentY = (gy) => Math.min(MAX_ROWS, rowAtY(Math.max(0, gy)));

    function anchorAt(gxRaw, gyRaw, w, h) {
      const emu = emuPerPx();
      const gx = Math.max(0, gxRaw);
      const gy = Math.max(0, gyRaw);
      const c1 = colAtX(gx);
      const r1 = rowAtContentY(gy);
      const fromCol = Math.max(0, Math.min(MAX_COLS - 1, c1 - 1));
      const fromRow = Math.max(0, Math.min(MAX_ROWS - 1, r1 - 1));
      const gx1 = gx + w;
      const gy1 = gy + h;
      const toCol = Math.max(fromCol, Math.min(MAX_COLS - 1, colAtX(gx1) - 1));
      const toRow = Math.max(fromRow, Math.min(MAX_ROWS - 1, rowAtContentY(gy1) - 1));
      const off = (v) => Math.max(0, Math.round(Math.max(0, v) * emu));
      return {
        fromCol,
        fromRow,
        colOffEmu: off(gx - colLeft(c1)),
        rowOffEmu: off(gy - rowTop(r1)),
        toCol,
        toRow,
        toColOffEmu: off(gx1 - colLeft(toCol + 1)),
        toRowOffEmu: off(gy1 - rowTop(toRow + 1)),
      };
    }

    // The rectangle of the content an anchor lies on, from `anchor` and the size it keeps (`stored`: `left`, `top`, `width`,
    // `height` in px). A two-cell anchor (`editAs` missing or `twoCell`) is as large as its cells, and so grows and shrinks
    // with the rows and columns; a one-cell anchor starts on its cell and keeps its size; an absolute anchor keeps its place.
    function contentRectOf(anchor, stored) {
      if (anchor.editAs === "absolute") return { gx: stored.left, gy: stored.top, w: stored.width, h: stored.height };
      const gx = colLeft(anchor.fromCol + 1) + emuToPx(anchor.colOffEmu);
      const gy = rowTop(anchor.fromRow + 1) + emuToPx(anchor.rowOffEmu);
      if (anchor.editAs === "oneCell") return { gx, gy, w: stored.width, h: stored.height };
      const w = colLeft(anchor.toCol + 1) + emuToPx(anchor.toColOffEmu) - gx;
      const h = rowTop(anchor.toRow + 1) + emuToPx(anchor.toRowOffEmu) - gy;
      // An end that is not past the start (an anchor that has no end offsets) has no size of its cells: it keeps its own.
      return { gx, gy, w: w > 0 ? w : stored.width, h: h > 0 ? h : stored.height };
    }

    return {
      MAX_ROWS, MAX_COLS, get ROW_H() { return rowBase(); }, get ROW_HEAD_W() { return rowHeadW(); }, get HEAD_H() { return headH(); }, setHeadersShown, headersAreShown: () => headersShown, rowTop, rowAtY, anchorAt, contentRectOf, get DEFAULT_COL_W() { return defaultColW(); },
      colName, colIndex, packCoord, packRef, parseRef, refOf, colWidth, colLeft, colAtX,
      applyColWidth, applyColWidths, layoutChanged, rowAtVisible, MIN_COL_W, MAX_COL_W, rowHeight: (r) => rowFit?.heightOf(r) ?? rowBase(), rowFitOverBudget: () => Boolean(rowFit?.overBudget()),
      measureText: (font, family, text) => measureLine(sampleTd(), font, family, text),
      mergeAt: (r, c) => layoutApi?.mergeAt(getSheetName(), r, c) || null,
      mergesIn: (r1, c1, r2, c2) => layoutApi?.mergesIn(getSheetName(), r1, c1, r2, c2) ?? [],
      rowHidden: (r) => Boolean(layoutApi?.rowHidden(getSheetName(), r)),
      colHidden: (c) => Boolean(layoutApi?.colHidden(getSheetName(), c)),
      getAllWidths, replaceAllWidths, repaintFx, repaintNumFmt, repaintFormulas, renderWindow, refreshCells, syncRowFit,
      markRowFitDirty: (refs) => rowFit?.markRowsDirty?.(refs),
      markRowFitAllDirty: () => rowFit?.markAllDirty?.(),
      getCanvasOverlay,
      getPoolStats: () => ({
        trPoolSize: trPool.length,
        tdPoolSize: tdPool.length,
        trCreated,
        trReused,
        tdCreated,
        tdReused,
      }),
      ensureVisible, visibleRowSpan, frozenCounts, getTdAt, getTdByRef, forEachMaterializedTd,
      paintSelectionRange, paintTd, setDisplayValue, readTdValue, install, getView: () => view,
    };
  }

  host.__CONSORSOFFICE_CREATE_SHEET_GRID__ = createSheetGrid;
  host.__CONSORSOFFICE_SHEET_GRID_UTILS__ = {
    MAX_ROWS, MAX_COLS, colName, colIndex, packCoord, packRef, parseRef, refOf, isNumericText, formatGeneral, cloneSheetStore,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
