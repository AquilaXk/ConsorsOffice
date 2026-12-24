(function (host) {
  "use strict";

  // The sort dialog (PD-203): the range, one row per sort key (column and direction), the header
  // row and case options. The sort itself is `sheet-sort.js` (through `sortRange` of the sheet
  // operations); this file reads and fills the static markup of `#sheet-sort-dialog`.

  const MAX_KEYS = 64;
  const MAX_COLUMN_CHOICES = 256; // a column list longer than the used columns is no help
  const FIRST_LABEL = "정렬 기준";
  const NEXT_LABEL = "다음 기준";

  const colName = (col) => host.__CONSORSOFFICE_SHEET_RULES__.refOf(0, col - 1).replace(/\d+$/, "");

  function createSheetSortUi(deps) {
    const {
      document,
      kit,
      sheetDataStore,
      getRange,
      getSelection,
      getExtent,
      getActiveSheetName,
      commitIfEditing,
      snapshotDomSheetCells,
      sortRange,
      enqueueWorkspaceHistoryOp,
      drainInFlightSheetWork,
      sheetHistory,
    } = deps;
    const { $, setChecked, openDialog, closeDialog, note } = kit;
    const filterCore = host.__CONSORSOFFICE_SHEET_FILTER_CORE__;
    const sortCore = host.__CONSORSOFFICE_SHEET_SORT_CORE__;
    const refOf = (r, c) => host.__CONSORSOFFICE_SHEET_RULES__.refOf(r - 1, c - 1);

    // The dialog's state: the sorted range, one `{ col, asc }` per key row, the selected row, the sheet
    // and module it was opened in, and the snapshot taken when the 정렬 옵션 dialog opens (취소 restores it).
    const state = { range: null, keys: [], active: 0, bound: false, optionsSnapshot: false, optionsConfirmed: true, sheet: null, opening: false };

    const hasHeader = () => $("sheet-sort-header")?.checked === true;
    const activeModule = () => document.getElementById("app")?.dataset?.module ?? "";
    const dialogOpen = (id) => {
      const dlg = $(id);
      return Boolean(dlg && (dlg.open === true || dlg.hasAttribute?.("open")));
    };
    const stale = () => state.sheet !== getActiveSheetName() || (activeModule() !== "" && activeModule() !== "SHEET");
    function dismissDialogs() {
      for (const id of ["sheet-sort-options-dialog", "sheet-sort-dialog"]) if (dialogOpen(id)) closeDialog(id);
    }
    function openWithFlag(id) {
      state.opening = true;
      try {
        return openDialog(id);
      } finally {
        state.opening = false;
      }
    }

    // The range a sort covers: the selection, or the region around a single cell, clipped to the
    // cells that hold something.
    function targetRange() {
      const name = getActiveSheetName();
      const map = sheetDataStore[name] || {};
      const e = getExtent();
      const has = (r, c) => {
        const entry = map[refOf(r, c)];
        return Boolean(entry && (entry.value || entry.formula));
      };
      const sel = getSelection();
      const extent = { rows: e.dataRows, cols: e.dataCols };
      const range = sel.axis ? filterCore.rangeOfAxisSelection(sel, extent) : filterCore.regionFrom(getRange(), has, extent);
      return { ...range, c2: Math.min(range.c2, range.c1 + MAX_COLUMN_CHOICES - 1) };
    }

    // The text of a column's choice: the header cell when the first row is a header.
    function columnLabel(col) {
      const head = hasHeader() ? String((sheetDataStore[getActiveSheetName()] || {})[refOf(state.range.r1, col)]?.value ?? "").trim() : "";
      return head || "열 " + colName(col);
    }

    function fillColumns(select, current) {
      select.replaceChildren();
      for (let c = state.range.c1; c <= state.range.c2; c += 1) {
        const option = document.createElement("option");
        option.value = String(c);
        option.textContent = columnLabel(c);
        select.appendChild(option);
      }
      select.value = String(current);
    }

    const maxKeys = () => Math.min(MAX_KEYS, state.range ? state.range.c2 - state.range.c1 + 1 : 1);

    function rowFor(index) {
      const key = state.keys[index];
      const row = document.createElement("div");
      row.className = "dialog-row sheet-sort-row";
      row.dataset.rowIndex = String(index);
      row.dataset.active = index === state.active ? "true" : "false";
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", index === state.active ? "true" : "false");
      const label = document.createElement("label");
      label.className = "dialog-label";
      label.textContent = index === 0 ? FIRST_LABEL : NEXT_LABEL;
      const col = document.createElement("select");
      col.className = "sb-combo dialog-select";
      col.id = "sheet-sort-col-" + index;
      col.dataset.sortCol = "1";
      label.htmlFor = col.id;
      fillColumns(col, key.col);
      const order = document.createElement("select");
      order.className = "sb-combo dialog-select";
      order.id = "sheet-sort-order-" + index;
      order.setAttribute("aria-label", "순서");
      for (const [value, text] of [["asc", "오름차순"], ["desc", "내림차순"]]) {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = text;
        order.appendChild(option);
      }
      order.value = key.asc ? "asc" : "desc";
      col.addEventListener("change", () => {
        key.col = Number(col.value);
      });
      order.addEventListener("change", () => {
        key.asc = order.value === "asc";
      });
      for (const part of [label, col, order]) row.appendChild(part);
      return row;
    }

    function updateActions() {
      const full = state.keys.length >= maxKeys();
      const add = $("btn-sheet-sort-add");
      if (add) add.disabled = full;
      const copy = $("btn-sheet-sort-copy");
      if (copy) copy.disabled = state.keys.length >= MAX_KEYS || state.keys.length === 0;
      const del = $("btn-sheet-sort-delete");
      if (del) del.disabled = state.keys.length <= 1;
      const up = $("btn-sheet-sort-up");
      if (up) up.disabled = state.active <= 0;
      const down = $("btn-sheet-sort-down");
      if (down) down.disabled = state.active >= state.keys.length - 1;
    }

    function setActive(index) {
      if (index < 0 || index >= state.keys.length) return;
      state.active = index;
      for (const row of document.querySelectorAll("#sheet-sort-keys .sheet-sort-row")) {
        const on = Number(row.dataset.rowIndex) === index;
        row.dataset.active = on ? "true" : "false";
        row.setAttribute("aria-selected", on ? "true" : "false");
      }
      updateActions();
    }

    function render() {
      const box = $("sheet-sort-keys");
      if (!box) return;
      if (state.active >= state.keys.length) state.active = Math.max(0, state.keys.length - 1);
      box.replaceChildren();
      state.keys.forEach((_, i) => box.appendChild(rowFor(i)));
      host.__CONSORSOFFICE_CUSTOM_SELECT__?.enhanceCustomSelects?.(document, box);
      updateActions();
    }

    function addKey() {
      if (state.keys.length >= maxKeys()) return;
      const used = new Set(state.keys.map((k) => k.col));
      for (let c = state.range.c1; c <= state.range.c2; c += 1) {
        if (!used.has(c)) {
          state.keys.push({ col: c, asc: true });
          state.active = state.keys.length - 1;
          note("sheet-sort-status", "");
          render();
          return;
        }
      }
    }

    function removeKey(index = state.active) {
      if (state.keys.length <= 1) return;
      state.keys.splice(index, 1);
      state.active = Math.min(index, state.keys.length - 1);
      render();
    }

    function copyKey() {
      if (state.keys.length >= MAX_KEYS) return;
      const key = state.keys[state.active];
      if (!key) return;
      state.keys.push({ col: key.col, asc: key.asc });
      state.active = state.keys.length - 1;
      render();
    }

    function moveKey(delta) {
      const to = state.active + delta;
      if (to < 0 || to >= state.keys.length) return;
      const [key] = state.keys.splice(state.active, 1);
      state.keys.splice(to, 0, key);
      state.active = to;
      render();
    }

    function restoreOptionsSnapshot() {
      setChecked("sheet-sort-case", state.optionsSnapshot);
    }

    function openOptions() {
      state.optionsSnapshot = $("sheet-sort-case")?.checked === true;
      state.optionsConfirmed = false;
      setChecked("sheet-sort-direction-vertical", true);
      openWithFlag("sheet-sort-options-dialog");
    }

    function open() {
      commitIfEditing();
      const name = getActiveSheetName();
      sheetDataStore[name] = snapshotDomSheetCells();
      state.range = targetRange();
      if (state.range.r2 <= state.range.r1) {
        const fb = document.getElementById("status-command-feedback");
        if (fb) fb.textContent = "정렬할 두 행 이상의 데이터 없음";
        return false;
      }
      const active = getRange().c1;
      const first = active >= state.range.c1 && active <= state.range.c2 ? active : state.range.c1;
      state.keys = [{ col: first, asc: true }];
      state.active = 0;
      state.sheet = name;
      setChecked("sheet-sort-header", sortCore.detectHeader(sheetDataStore[name] || {}, state.range, refOf, sortCore.numberOf));
      setChecked("sheet-sort-case", false);
      note("sheet-sort-status", "");
      render();
      openWithFlag("sheet-sort-dialog");
      return true;
    }

    // The sort as one undoable step; the dialog closes first. A dialog left open across a sheet or
    // module switch is dismissed without touching the newly active sheet.
    function apply() {
      if (!state.range || stale()) {
        dismissDialogs();
        return Promise.resolve(false);
      }
      const sheet = state.sheet;
      const cols = state.keys.map((k) => k.col);
      if (new Set(cols).size !== cols.length) {
        note("sheet-sort-status", "같은 열을 두 번 고를 수 없음");
        return Promise.resolve(false);
      }
      const spec = {
        range: { ...state.range, keyCol: cols[0] },
        keys: state.keys.map((k) => ({ col: k.col, asc: k.asc })),
        hasHeader: hasHeader(),
        caseSensitive: $("sheet-sort-case")?.checked === true,
      };
      closeDialog("sheet-sort-dialog");
      return enqueueWorkspaceHistoryOp(async () => {
        await drainInFlightSheetWork();
        if (stale() || getActiveSheetName() !== sheet) return false;
        sheetDataStore[sheet] = snapshotDomSheetCells();
        const change = sheetHistory.begin({ range: spec.range });
        const moved = await sortRange(spec);
        if (moved) sheetHistory.commit(change);
        return moved;
      });
    }

    // 정렬 > 오름차순 or 내림차순 of the cell menu: the range around the active cell sorted by its column, the first row left
    // out when it looks like a header, as one undoable step.
    function quick(asc) {
      commitIfEditing();
      const name = getActiveSheetName();
      sheetDataStore[name] = snapshotDomSheetCells();
      const range = targetRange();
      if (range.r2 <= range.r1) {
        const fb = document.getElementById("status-command-feedback");
        if (fb) fb.textContent = "정렬할 두 행 이상의 데이터 없음";
        return Promise.resolve(false);
      }
      const active = getRange().c1;
      const col = active >= range.c1 && active <= range.c2 ? active : range.c1;
      const spec = {
        range: { ...range, keyCol: col },
        keys: [{ col, asc }],
        hasHeader: sortCore.detectHeader(sheetDataStore[name] || {}, range, refOf, sortCore.numberOf),
        caseSensitive: false,
      };
      return enqueueWorkspaceHistoryOp(async () => {
        await drainInFlightSheetWork();
        sheetDataStore[getActiveSheetName()] = snapshotDomSheetCells();
        const change = sheetHistory.begin({ range: spec.range });
        const moved = await sortRange(spec);
        if (moved) sheetHistory.commit(change);
        return moved;
      });
    }

    function bind() {
      if (state.bound) return;
      state.bound = true;
      const selectRow = (ev) => {
        const row = ev.target.closest?.(".sheet-sort-row");
        if (row && row.dataset.rowIndex !== undefined) setActive(Number(row.dataset.rowIndex));
      };
      const bindDialog = () => {
        $("btn-sheet-sort-apply")?.addEventListener("click", () => void apply());
        $("btn-sheet-sort-add")?.addEventListener("click", addKey);
        $("btn-sheet-sort-delete")?.addEventListener("click", () => removeKey());
        $("btn-sheet-sort-copy")?.addEventListener("click", copyKey);
        $("btn-sheet-sort-up")?.addEventListener("click", () => moveKey(-1));
        $("btn-sheet-sort-down")?.addEventListener("click", () => moveKey(1));
        $("btn-sheet-sort-option")?.addEventListener("click", openOptions);
        $("sheet-sort-keys")?.addEventListener("click", selectRow);
        $("sheet-sort-keys")?.addEventListener("focusin", selectRow);
        // The column names show the header cells when the first row is a header.
        $("sheet-sort-header")?.addEventListener("change", render);
      };
      const bindOptionsDialog = () => {
        $("btn-sheet-sort-options-ok")?.addEventListener("click", () => {
          state.optionsConfirmed = true;
          closeDialog("sheet-sort-options-dialog");
        });
        $("btn-sheet-sort-options-cancel")?.addEventListener("click", () => {
          if (!state.optionsConfirmed) restoreOptionsSnapshot();
          state.optionsConfirmed = true;
        });
        $("sheet-sort-options-dialog")?.addEventListener("close", () => {
          if (!state.optionsConfirmed) restoreOptionsSnapshot();
          state.optionsConfirmed = true;
        });
      };
      host.__CONSORSOFFICE_ON_MENUS_CLOSED__?.(document, () => {
        if (state.opening) return;
        if (dialogOpen("sheet-sort-dialog") || dialogOpen("sheet-sort-options-dialog")) dismissDialogs();
      });
      const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
      if (lazy?.onHydrate) {
        lazy.onHydrate("sheet-sort-dialog", bindDialog, document);
        lazy.onHydrate("sheet-sort-options-dialog", bindOptionsDialog, document);
      } else {
        bindDialog();
        bindOptionsDialog();
      }
    }

    return { open, apply, quick, bind, state: () => state };
  }

  host.__CONSORSOFFICE_CREATE_SHEET_SORT_UI__ = createSheetSortUi;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
