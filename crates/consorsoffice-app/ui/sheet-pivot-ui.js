(function (host) {
  "use strict";

  // Dynamic pivot table dialog, contextual `#sheet-pivot-bar` toolbar (`피벗 테이블 분석`), in-place
  // refresh (`새로 고침` / `Alt+F5` / `모두 새로 고침`), source/field reconfiguration (`데이터 원본 변경`),
  // deletion, and shared-`cacheId` pivot slicer synchronization (PD-171, PD-255).

  const rules = host.__CONSORSOFFICE_SHEET_RULES__;
  const model = host.__CONSORSOFFICE_SHEET_PIVOT_MODEL__;
  const pivotOpsMod = () => host.__CONSORSOFFICE_SHEET_PIVOT_OPS__;
  const screenRect = (el) => host.__CONSORSOFFICE_ZOOM__?.screenRect(el) ?? el.getBoundingClientRect();
  const PIVOT_MAX_FIELDS = 256;
  const PLACEHOLDER = "범위 없음";
  const boundDocs = new WeakSet();
  const boundDialogDocs = new WeakSet();
  const boundOptionsDocs = new WeakSet();
  const KO_COLLATOR = new Intl.Collator("ko");
  let windowKeyBound = false;

  function formatSheetPrefix(sheetName) {
    const s = String(sheetName || "");
    if (/^[A-Za-z0-9_가-힣]+$/.test(s) && !/^[A-Za-z]{1,3}\d+$/.test(s)) return s + "!";
    return "'" + s.replaceAll("'", "''") + "'!";
  }

  function createSheetPivotUi(deps, kit) {
    const {
      document,
      sheetDataStore,
      sheetRowCounts,
      getActiveSheetName,
      getRange,
      sheetStoreHelpers,
      enqueueWorkspaceHistoryOp,
      sheetHistory,
      flushFocusedSheetCellBeforeSwitch,
      performSwitchSheetTabAsync,
      selectionText,
    } = deps;
    const { $, val, checked, setVal, setChecked, setSelect, openDialog, closeDialog, optionsOf, fireChange, note } = kit;
    const layoutApi = host.__CONSORSOFFICE_SHEET_LAYOUT__;

    const pivot = { names: [], editTarget: null, optionsTarget: null, fieldListSort: "dataSource" };

    const say = (text) => {
      const fb = document.getElementById("status-command-feedback");
      if (fb) fb.textContent = text;
    };

    function allSheetNames() {
      const seen = new Set();
      const out = [];
      for (const sh of [...Object.keys(sheetDataStore), ...Object.keys(layoutApi?.getAll() || {})]) {
        if (sh && !seen.has(sh)) {
          seen.add(sh);
          out.push(sh);
        }
      }
      return out;
    }

    function everyPivotEntry() {
      const out = [];
      for (const sh of allSheetNames()) {
        for (const p of layoutApi?.pivotsOf(sh) || []) out.push({ sheet: sh, pivot: p });
      }
      return out;
    }

    function parseRef1(refText) {
      const gridParse = host.__CONSORSOFFICE_SHEET_GRID_UTILS__?.parseRef;
      if (gridParse) return gridParse(refText);
      const p = rules.parseCell(refText);
      return p ? { row: p.row + 1, col: p.col + 1 } : null;
    }

    function activeCellPos1() {
      const runtimeRef = sheetHistory?.runtime?.getActiveSheetCellRef?.();
      if (runtimeRef) {
        const p = parseRef1(runtimeRef);
        if (p) return p;
      }
      const selectedTd = document.querySelector?.("#pane-sheet td.selected-cell");
      if (selectedTd?.dataset?.cell) {
        const p = parseRef1(selectedTd.dataset.cell);
        if (p) return p;
      }
      const r = getRange();
      return { row: r.r1, col: r.c1 };
    }

    function pivotAtActive() {
      if (!layoutApi?.pivotAt) return null;
      const pos = activeCellPos1();
      return layoutApi.pivotAt(getActiveSheetName(), pos.row, pos.col);
    }

    function usedRangeText() {
      const map = sheetDataStore[getActiveSheetName()] || {};
      let r1 = Infinity;
      let c1 = Infinity;
      let r0 = 0;
      let c0 = 0;
      for (const [ref, entry] of Object.entries(map)) {
        if (!entry || !(entry.value || entry.formula)) continue;
        const p = rules.parseCell(ref);
        if (!p) continue;
        r1 = Math.min(r1, p.row);
        c1 = Math.min(c1, p.col);
        r0 = Math.max(r0, p.row);
        c0 = Math.max(c0, p.col);
      }
      return Number.isFinite(r1) ? rules.formatRanges([{ row0: r1, col0: c1, row1: r0, col1: c0 }]) : "";
    }

    function findTableAcrossSheets(rawName, preferredSheet) {
      const folded = String(rawName || "").trim().toLowerCase();
      if (!folded || !layoutApi) return null;
      const order = [preferredSheet, getActiveSheetName(), ...allSheetNames()];
      const visited = new Set();
      for (const sh of order) {
        if (!sh || visited.has(sh)) continue;
        visited.add(sh);
        const table = layoutApi.tablesOf(sh).find((t) => String(t.name).toLowerCase() === folded);
        if (table) return { sheet: sh, table };
      }
      return null;
    }

    function resolveSourceInput(raw, fallbackSheet) {
      const trimmed = String(raw || "").trim();
      if (!trimmed) return null;
      const tblHit = findTableAcrossSheets(trimmed, fallbackSheet);
      if (tblHit) {
        const b = layoutApi.tableBox(tblHit.table);
        const r2 = b.r2 - (tblHit.table.totals === true ? 1 : 0);
        if (r2 < b.r1) return null;
        const box = { row0: b.r1 - 1, col0: b.c1 - 1, row1: r2 - 1, col1: b.c2 - 1 };
        return {
          sourceSheet: tblHit.sheet,
          sourceRange: rules.formatRanges([box]),
          sourceTable: tblHit.table.name,
          box,
          table: tblHit.table,
        };
      }
      if (trimmed.includes("!")) {
        const bang = trimmed.lastIndexOf("!");
        let rawSheet = trimmed.slice(0, bang).trim();
        const rawRange = trimmed.slice(bang + 1).trim();
        if (rawSheet.startsWith("'") && rawSheet.endsWith("'") && rawSheet.length >= 2) {
          rawSheet = rawSheet.slice(1, -1).replaceAll("''", "'");
        }
        const matchedSheet = allSheetNames().find((sh) => sh.toLowerCase() === rawSheet.toLowerCase());
        if (!matchedSheet) return null;
        const boxes = rules.parseRanges(rawRange);
        if (!boxes || boxes.length !== 1) return null;
        return {
          sourceSheet: matchedSheet,
          sourceRange: rules.formatRanges([boxes[0]]),
          sourceTable: null,
          box: boxes[0],
          table: null,
        };
      }
      const boxes = rules.parseRanges(trimmed);
      if (!boxes || boxes.length !== 1) return null;
      const sourceSheet = fallbackSheet || getActiveSheetName();
      return {
        sourceSheet,
        sourceRange: rules.formatRanges([boxes[0]]),
        sourceTable: null,
        box: boxes[0],
        table: null,
      };
    }

    function cellText(sheet, row0, col0) {
      const entry = sheetDataStore[sheet]?.[rules.refOf(row0, col0)];
      return String(entry?.value || entry?.formula || "");
    }

    function extractFieldNames(sourceSheet, box, hasHeader, table) {
      const width = box ? Math.min(box.col1 - box.col0 + 1, PIVOT_MAX_FIELDS) : 0;
      const names = [];
      for (let i = 0; i < width; i += 1) {
        const tableCol = table && hasHeader ? table.columns?.[i] || "" : "";
        const text = tableCol || (hasHeader ? cellText(sourceSheet, box.row0, box.col0 + i).trim() : "");
        names.push(text || "열 " + rules.refOf(0, box.col0 + i).replace(/\d+$/, ""));
      }
      return names;
    }

    function fallbackDialogSheet() {
      if (!pivot.editTarget) return getActiveSheetName();
      const held = layoutApi?.pivotsOf(pivot.editTarget.sheet).find((p) => p.name === pivot.editTarget.name);
      return held?.sourceSheet || getActiveSheetName();
    }

    function refreshPivotFields(opts = {}) {
      const src = resolveSourceInput(val("sheet-pivot-range"), fallbackDialogSheet());
      const header = checked("sheet-pivot-header");
      const names = src ? extractFieldNames(src.sourceSheet, src.box, header, src.table) : [];
      const sortMode = opts.fieldListSort || pivot.fieldListSort || "dataSource";
      const entries = names.map((name, i) => ({ name, i }));
      if (sortMode === "ascending") entries.sort((a, b) => KO_COLLATOR.compare(a.name, b.name) || a.i - b.i);
      const fill = (id, withNone) => {
        const el = $(id);
        if (!el) return;
        const prev = opts.resetDefaults ? "" : el.value;
        el.replaceChildren();
        if (withNone) {
          const none = document.createElement("option");
          none.value = "";
          none.textContent = "(없음)";
          el.appendChild(none);
        }
        entries.forEach((entry) => {
          const opt = document.createElement("option");
          opt.value = String(entry.i);
          opt.textContent = entry.name;
          el.appendChild(opt);
        });
        // Without a range a combo would collapse to its arrow; a placeholder gives it a width.
        if (names.length === 0 && !withNone) {
          const hint = document.createElement("option");
          hint.value = "";
          hint.textContent = PLACEHOLDER;
          el.appendChild(hint);
        }
        const all = optionsOf(el);
        el.value = prev !== "" && all.some((o) => o.value === prev) ? prev : (all[0]?.value ?? "");
        fireChange(el);
      };
      fill("sheet-pivot-filter-select", true);
      fill("sheet-pivot-row-select", false);
      fill("sheet-pivot-row2-select", true);
      fill("sheet-pivot-col-select", true);
      fill("sheet-pivot-col2-select", true);
      fill("sheet-pivot-value-select", false);
      fill("sheet-pivot-value2-select", true);
      // 새 피벗 기본 선택은 표시 순서가 아니라 데이터 원본 열(첫 열 행, 마지막 열 값)을 유지한다.
      if (opts.resetDefaults && names.length > 0) setSelect("sheet-pivot-row-select", "0");
      if (names.length > 1 && (opts.resetDefaults || val("sheet-pivot-value-select") === "0")) {
        setSelect("sheet-pivot-value-select", String(names.length - 1));
      }
      if (opts.resetDefaults) {
        setSelect("sheet-pivot-agg-select", "sum");
        setSelect("sheet-pivot-agg2-select", "sum");
      }
      pivot.names = names;
    }

    function ensurePivotControls() {
      if (boundDialogDocs.has(document)) return;
      boundDialogDocs.add(document);
      $("sheet-pivot-range")?.addEventListener("change", () => host.__CONSORSOFFICE_SHEET_PIVOT__?._onFieldInputChanged?.());
      $("sheet-pivot-header")?.addEventListener("change", () => host.__CONSORSOFFICE_SHEET_PIVOT__?._onFieldInputChanged?.());
      $("btn-sheet-pivot-apply")?.addEventListener("click", () => void host.__CONSORSOFFICE_SHEET_PIVOT__?._submitDialog?.());
    }

    function setApplyButtonLabel(text) {
      const btn = $("btn-sheet-pivot-apply");
      if (btn) btn.textContent = text;
    }

    const PIVOT_OPTION_FIELDS = [
      ["mergeLabels", "sheet-pivot-opt-merge-labels", "checkbox"],
      ["indent", "sheet-pivot-opt-indent", "number"],
      ["filterAreaDisplay", "sheet-pivot-opt-filter-area-display", "select"],
      ["filterFieldsPerColumn", "sheet-pivot-opt-filter-fields-per-column", "number"],
      ["showErrorValue", "sheet-pivot-opt-show-error-value", "checkbox"],
      ["errorValue", "sheet-pivot-opt-error-value", "text"],
      ["showBlankCells", "sheet-pivot-opt-show-blank-cells", "checkbox"],
      ["blankCellValue", "sheet-pivot-opt-blank-cell-value", "text"],
      ["autoFitColumns", "sheet-pivot-opt-auto-fit-columns", "checkbox"],
      ["preserveFormatting", "sheet-pivot-opt-preserve-formatting", "checkbox"],
      ["showRowGrandTotals", "sheet-pivot-opt-show-row-grand-totals", "checkbox"],
      ["showColumnGrandTotals", "sheet-pivot-opt-show-column-grand-totals", "checkbox"],
      ["filterPageItemsSubtotals", "sheet-pivot-opt-filter-page-items-subtotals", "checkbox"],
      ["allowMultipleFilters", "sheet-pivot-opt-allow-multiple-filters", "checkbox"],
      ["useCustomLists", "sheet-pivot-opt-use-custom-lists", "checkbox"],
      ["showExpandCollapse", "sheet-pivot-opt-show-expand-collapse", "checkbox"],
      ["showContextualTooltips", "sheet-pivot-opt-show-contextual-tooltips", "checkbox"],
      ["showPropertiesInTooltips", "sheet-pivot-opt-show-properties-in-tooltips", "checkbox"],
      ["showFieldCaptions", "sheet-pivot-opt-show-field-captions", "checkbox"],
      ["classicLayout", "sheet-pivot-opt-classic-layout", "checkbox"],
      ["showItemsNoDataRows", "sheet-pivot-opt-show-items-no-data-rows", "checkbox"],
      ["showItemsNoDataColumns", "sheet-pivot-opt-show-items-no-data-columns", "checkbox"],
      ["showLabelsNoField", "sheet-pivot-opt-show-labels-no-field", "checkbox"],
      ["printExpandCollapse", "sheet-pivot-opt-print-expand-collapse", "checkbox"],
      ["printRepeatRowLabels", "sheet-pivot-opt-print-repeat-row-labels", "checkbox"],
      ["printTitles", "sheet-pivot-opt-print-titles", "checkbox"],
      ["saveSourceData", "sheet-pivot-opt-save-source-data", "checkbox"],
      ["enableShowDetails", "sheet-pivot-opt-enable-show-details", "checkbox"],
      ["refreshOnOpen", "sheet-pivot-opt-refresh-on-open", "checkbox"],
      ["retainDeletedItems", "sheet-pivot-opt-retain-deleted-items", "checkbox"],
      ["itemsToRetain", "sheet-pivot-opt-items-to-retain", "select"],
      ["enableEditInValueArea", "sheet-pivot-opt-enable-edit-in-value-area", "checkbox"],
      ["altTitle", "sheet-pivot-opt-alt-title", "text"],
      ["altDescription", "sheet-pivot-opt-alt-desc", "text"],
    ];

    function activateOptionsTab(tab) {
      for (const other of document.querySelectorAll("#sheet-pivot-options-dialog [data-pivot-opt-tab]")) {
        const selected = other.dataset.pivotOptTab === tab;
        other.setAttribute("aria-selected", selected ? "true" : "false");
        other.classList.toggle("active", selected);
        other.tabIndex = selected ? 0 : -1;
      }
      for (const panel of document.querySelectorAll("#sheet-pivot-options-dialog [data-pivot-opt-panel]")) {
        panel.hidden = panel.dataset.pivotOptPanel !== tab;
      }
    }

    function syncPivotOptionsDependents() {
      const err = $("sheet-pivot-opt-error-value");
      if (err) err.disabled = !checked("sheet-pivot-opt-show-error-value");
      const blank = $("sheet-pivot-opt-blank-cell-value");
      if (blank) blank.disabled = !checked("sheet-pivot-opt-show-blank-cells");
    }

    function syncPivotOptionsForm(raw) {
      const opts = model.normalizePivotOptions(raw);
      for (const [key, id, kind] of PIVOT_OPTION_FIELDS) {
        const el = $(id);
        if (!el) continue;
        if (kind === "checkbox") el.checked = Boolean(opts[key]);
        else if (kind === "number") el.value = String(opts[key]);
        else if (kind === "select") {
          el.value = String(opts[key]);
          host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(el);
        } else el.value = String(opts[key] ?? "");
      }
      const sort = opts.fieldListSort === "dataSource" ? "dataSource" : "ascending";
      for (const radio of document.querySelectorAll('#sheet-pivot-options-dialog input[name="sheet-pivot-opt-field-list-sort"]')) {
        radio.checked = radio.value === sort;
      }
      syncPivotOptionsDependents();
    }

    function readPivotOptionsForm() {
      const out = {};
      for (const [key, id, kind] of PIVOT_OPTION_FIELDS) {
        const el = $(id);
        if (!el) continue;
        if (kind === "checkbox") out[key] = Boolean(el.checked);
        else if (kind === "number") {
          const n = el.value === "" ? NaN : Number(el.value);
          out[key] = Number.isInteger(n) ? n : undefined;
        } else out[key] = el.value;
      }
      const chosen = Array.from(
        document.querySelectorAll('#sheet-pivot-options-dialog input[name="sheet-pivot-opt-field-list-sort"]')
      ).find((radio) => radio.checked);
      out.fieldListSort = chosen?.value || "ascending";
      return out;
    }

    function ensurePivotOptionsControls() {
      if (boundOptionsDocs.has(document)) return;
      boundOptionsDocs.add(document);
      $("btn-sheet-pivot-options-ok")?.addEventListener("click", () => void submitPivotOptions());
      for (const id of ["sheet-pivot-opt-show-error-value", "sheet-pivot-opt-show-blank-cells"]) {
        $(id)?.addEventListener("change", () => syncPivotOptionsDependents());
      }
      $("btn-sheet-pivot-opt-custom-lists")?.addEventListener("click", () => {
        host.__CONSORSOFFICE_OFFICE_OPTIONS__?.openSheetCustomListsDialog?.();
      });
      const tabs = Array.from(document.querySelectorAll("#sheet-pivot-options-dialog [data-pivot-opt-tab]"));
      tabs.forEach((btn, idx) => {
        btn.addEventListener("click", () => activateOptionsTab(btn.dataset.pivotOptTab));
        btn.addEventListener("keydown", (ev) => {
          let nextIdx = -1;
          if (ev.key === "ArrowRight" || ev.key === "ArrowDown") nextIdx = (idx + 1) % tabs.length;
          else if (ev.key === "ArrowLeft" || ev.key === "ArrowUp") nextIdx = (idx - 1 + tabs.length) % tabs.length;
          else if (ev.key === "Home") nextIdx = 0;
          else if (ev.key === "End") nextIdx = tabs.length - 1;
          else return;
          ev.preventDefault?.();
          const next = tabs[nextIdx];
          if (!next) return;
          activateOptionsTab(next.dataset.pivotOptTab);
          next.focus?.();
        });
      });
    }

    function openPivotOptionsDialog(targetPivot) {
      const cur = targetPivot || pivotAtActive();
      if (!cur) {
        say("선택한 셀에 피벗 테이블이 없습니다.");
        return null;
      }
      const sheet = getActiveSheetName();
      if (host.__CONSORSOFFICE_SHEET_PROTECT__?.guardAction(sheet, "pivotTables") === false) return null;
      const held = layoutApi?.pivotsOf(sheet).find((p) => p.name === cur.name);
      if (!held) return null;
      pivot.optionsTarget = { sheet, name: held.name };
      const dlg = openDialog("sheet-pivot-options-dialog");
      if (!dlg) return null;
      ensurePivotOptionsControls();
      setVal("sheet-pivot-opt-name", held.name);
      syncPivotOptionsForm(held.options);
      activateOptionsTab("layout");
      note("sheet-pivot-options-status", "");
      $("sheet-pivot-opt-name")?.focus?.();
      return dlg;
    }

    async function submitPivotOptions() {
      const target = pivot.optionsTarget;
      const sheet = target?.sheet || getActiveSheetName();
      const held = target ? layoutApi?.pivotsOf(sheet).find((p) => p.name === target.name) : null;
      if (!held) {
        note("sheet-pivot-options-status", "피벗 테이블 옵션을 적용하지 못했습니다.");
        return false;
      }
      const name = String(val("sheet-pivot-opt-name") || "").trim();
      if (!name) {
        note("sheet-pivot-options-status", "피벗 테이블 이름이 비어 있습니다.");
        return false;
      }
      if (Array.from(name).length > 255) {
        note("sheet-pivot-options-status", "이름은 255자까지");
        return false;
      }
      const duplicate = everyPivotEntry().some(
        (e) => e.pivot !== held && String(e.pivot.name || "").toLowerCase() === name.toLowerCase()
      );
      if (duplicate) {
        note("sheet-pivot-options-status", "이미 있는 피벗 테이블 이름입니다.");
        return false;
      }
      const options = model.normalizePivotOptions(readPivotOptionsForm());
      let ok = false;
      try {
        ok = await updatePivotOptions(sheet, held.name, { name, options });
      } catch {
        ok = false;
      }
      if (!ok) {
        note("sheet-pivot-options-status", "피벗 테이블 옵션을 적용하지 못했습니다.");
        return false;
      }
      pivot.optionsTarget = null;
      closeDialog("sheet-pivot-options-dialog");
      return true;
    }

    function openPivotDialog() {
      if (host.__CONSORSOFFICE_SHEET_PROTECT__?.guardAction(getActiveSheetName(), "pivotTables") === false) return;
      sheetHistory?.runtime?.getController?.()?.snapshotDomSheetCells();
      ensurePivotControls();
      pivot.editTarget = null;
      pivot.fieldListSort = model.PIVOT_OPTIONS_DEFAULTS.fieldListSort;
      setApplyButtonLabel("만들기");
      const r = getRange();
      const multi = r.r1 !== r.r2 || r.c1 !== r.c2;
      setVal("sheet-pivot-range", multi ? selectionText() : usedRangeText());
      setChecked("sheet-pivot-header", true);
      refreshPivotFields({ resetDefaults: true });
      note("sheet-pivot-status", "");
      return openDialog("sheet-pivot-dialog");
    }

    function openPivotDialogForTable(table) {
      if (!table) return false;
      if (host.__CONSORSOFFICE_SHEET_PROTECT__?.guardAction(getActiveSheetName(), "pivotTables") === false) return false;
      sheetHistory?.runtime?.getController?.()?.snapshotDomSheetCells();
      ensurePivotControls();
      const b = layoutApi.tableBox(table);
      const dataRows = b.r2 - b.r1 + 1 - (table.header === false ? 0 : 1) - (table.totals === true ? 1 : 0);
      if (dataRows < 1) {
        say("요약할 데이터 행이 없음");
        return false;
      }
      pivot.editTarget = null;
      pivot.fieldListSort = model.PIVOT_OPTIONS_DEFAULTS.fieldListSort;
      setApplyButtonLabel("만들기");
      setVal("sheet-pivot-range", table.name);
      setChecked("sheet-pivot-header", table.header !== false);
      refreshPivotFields({ resetDefaults: true });
      note("sheet-pivot-status", "");
      return openDialog("sheet-pivot-dialog");
    }

    function openPivotSourceDialog(targetPivot) {
      const activeSheet = getActiveSheetName();
      if (!targetPivot) return false;
      if (host.__CONSORSOFFICE_SHEET_PROTECT__?.guardAction(activeSheet, "pivotTables") === false) return false;
      sheetHistory?.runtime?.getController?.()?.snapshotDomSheetCells();
      ensurePivotControls();
      pivot.editTarget = { sheet: activeSheet, name: targetPivot.name };
      pivot.fieldListSort = model.normalizePivotOptions(targetPivot.options).fieldListSort;
      setApplyButtonLabel("확인");
      const rangeDisplay = targetPivot.sourceTable
        ? targetPivot.sourceTable
        : targetPivot.sourceSheet && targetPivot.sourceSheet !== activeSheet
          ? formatSheetPrefix(targetPivot.sourceSheet) + targetPivot.sourceRange
          : targetPivot.sourceRange;
      setVal("sheet-pivot-range", rangeDisplay);
      setChecked("sheet-pivot-header", targetPivot.hasHeader !== false);
      refreshPivotFields({ resetDefaults: true });
      setSelect("sheet-pivot-filter-select", targetPivot.filterFields?.[0] !== undefined ? String(targetPivot.filterFields[0]) : "");
      setSelect("sheet-pivot-row-select", targetPivot.rowFields?.[0] !== undefined ? String(targetPivot.rowFields[0]) : "0");
      setSelect("sheet-pivot-row2-select", targetPivot.rowFields?.[1] !== undefined ? String(targetPivot.rowFields[1]) : "");
      setSelect("sheet-pivot-col-select", targetPivot.colFields?.[0] !== undefined ? String(targetPivot.colFields[0]) : "");
      setSelect("sheet-pivot-col2-select", targetPivot.colFields?.[1] !== undefined ? String(targetPivot.colFields[1]) : "");
      if (targetPivot.valueFields?.[0]) {
        setSelect("sheet-pivot-value-select", String(targetPivot.valueFields[0].col));
        setSelect("sheet-pivot-agg-select", targetPivot.valueFields[0].agg || "sum");
      }
      if (targetPivot.valueFields?.[1]) {
        setSelect("sheet-pivot-value2-select", String(targetPivot.valueFields[1].col));
        setSelect("sheet-pivot-agg2-select", targetPivot.valueFields[1].agg || "sum");
      } else {
        setSelect("sheet-pivot-value2-select", "");
        setSelect("sheet-pivot-agg2-select", "sum");
      }
      note("sheet-pivot-status", "");
      return openDialog("sheet-pivot-dialog");
    }

    function workbookPayload() {
      const cells = [];
      const sheets = Object.keys(sheetDataStore);
      for (const sheet of sheets) {
        for (const [cell, entry] of Object.entries(sheetDataStore[sheet] || {})) {
          const value = entry?.formula || entry?.value;
          if (value) cells.push({ sheet, cell, value });
        }
      }
      const namesApi = host.__CONSORSOFFICE_SHEET_NAMES__;
      return { sheets, cells, ...(namesApi?.hasAny() ? { names: namesApi.getAll() } : {}) };
    }

    function uniqueSheetKey() {
      const names = host.__CONSORSOFFICE_SHEET_TAB_NAMES__;
      const taken = Object.keys(sheetDataStore);
      let n = 1;
      while (names.isTaken("피벗" + n, taken)) n += 1;
      return "피벗" + n;
    }

    function readDialogSpec() {
      const src = resolveSourceInput(val("sheet-pivot-range"), fallbackDialogSheet());
      if (!src) return { error: "데이터 범위를 A1:D90 형식으로 입력하세요." };
      if (val("sheet-pivot-row-select") === "" || val("sheet-pivot-value-select") === "") {
        return { error: "데이터 범위를 입력하고 행과 값 열을 고르세요." };
      }
      const hasHeader = checked("sheet-pivot-header");
      const fieldNames = extractFieldNames(src.sourceSheet, src.box, hasHeader, src.table);
      const r1 = Number(val("sheet-pivot-row-select"));
      const r2Raw = val("sheet-pivot-row2-select");
      const rowFields = [r1];
      if (r2Raw !== "" && Number(r2Raw) !== r1) rowFields.push(Number(r2Raw));

      const c1Raw = val("sheet-pivot-col-select");
      const c2Raw = val("sheet-pivot-col2-select");
      const colFields = [];
      if (c1Raw !== "") colFields.push(Number(c1Raw));
      if (c2Raw !== "" && Number(c2Raw) !== colFields[0]) colFields.push(Number(c2Raw));

      const fRaw = val("sheet-pivot-filter-select");
      const filterFields = fRaw !== "" ? [Number(fRaw)] : [];

      const v1 = Number(val("sheet-pivot-value-select"));
      const agg1 = val("sheet-pivot-agg-select") || "sum";
      const aggText1 = optionsOf($("sheet-pivot-agg-select")).find((o) => o.value === agg1)?.textContent || model.aggLabelOf(agg1);
      const valueFields = [{ col: v1, agg: agg1, name: aggText1 + ": " + (fieldNames[v1] || "값") }];

      const v2Raw = val("sheet-pivot-value2-select");
      if (v2Raw !== "") {
        const v2 = Number(v2Raw);
        const agg2 = val("sheet-pivot-agg2-select") || "sum";
        if (!(v2 === v1 && agg2 === agg1)) {
          const aggText2 = optionsOf($("sheet-pivot-agg2-select"))?.find((o) => o.value === agg2)?.textContent || model.aggLabelOf(agg2);
          valueFields.push({ col: v2, agg: agg2, name: aggText2 + ": " + (fieldNames[v2] || "값") });
        }
      }
      return { src, hasHeader, fieldNames, rowFields, colFields, filterFields, valueFields };
    }

    async function submitDialog() {
      if (pivot.editTarget) {
        await submitEditSource();
        return;
      }
      await createPivot();
    }

    async function createPivot() {
      sheetHistory?.runtime?.getController?.()?.snapshotDomSheetCells();
      const spec = readDialogSpec();
      if (spec.error) {
        note("sheet-pivot-status", spec.error);
        return;
      }
      const allPivots = everyPivotEntry().map((e) => e.pivot);
      if (allPivots.length >= model.MAX_PIVOTS_TOTAL) {
        note("sheet-pivot-status", "통합 문서 피벗 테이블 수 한도를 초과했습니다.");
        return;
      }
      const request = model.buildPivotRequest(workbookPayload(), spec.src.sourceSheet, spec.src.sourceRange, spec);
      let result;
      try {
        result = await sheetStoreHelpers.callSheetAction(request);
      } catch (err) {
        note("sheet-pivot-status", "피벗을 만들지 못했습니다: " + (err?.message || err));
        return;
      }
      if (!result || !Array.isArray(result.rowKeys)) {
        note("sheet-pivot-status", "피벗을 만들지 못했습니다.");
        return;
      }
      const created = await enqueueWorkspaceHistoryOp(async () => {
        await flushFocusedSheetCellBeforeSwitch();
        const guard = host.__CONSORSOFFICE_SHEET_PROTECT__;
        if (guard && !(guard.guardAction(getActiveSheetName(), "pivotTables") && guard.guardStructure())) return false;
        const change = sheetHistory.begin({ addsSheets: true, parts: ["sheetRowCounts", "sheetOrder", "sheetLayout"] });
        const key = uniqueSheetKey();
        const existingPivots = everyPivotEntry().map((e) => e.pivot);
        const layout = model.normalizePivotLayout(
          host.__CONSORSOFFICE_OFFICE_OPTIONS__?.sheetDataPivotLayout?.() || model.PIVOT_LAYOUT_DEFAULTS
        );
        const built = model.buildPivotSheetCells(result, { ...spec, layout }, 0, 0);
        const pivotEntry = {
          name: model.uniquePivotName(existingPivots),
          cacheId: model.resolveCacheId(existingPivots, spec.src.sourceSheet, spec.src.sourceRange, spec.src.sourceTable),
          sourceSheet: spec.src.sourceSheet,
          sourceRange: spec.src.sourceRange,
          sourceTable: spec.src.sourceTable,
          hasHeader: spec.hasHeader,
          location: built.location,
          fieldNames: spec.fieldNames,
          rowFields: spec.rowFields,
          colFields: spec.colFields,
          filterFields: spec.filterFields,
          valueFields: spec.valueFields,
          filters: [],
          slicers: [],
          layout,
        };
        const itemCache = model.pivotItemCacheFromResult(result, pivotEntry);
        if (itemCache.length > 0) pivotEntry.itemCache = itemCache;
        model.rememberPivotRowItems(pivotEntry, itemCache);
        model.rememberPivotToggles(pivotEntry, built.toggles);
        model.rememberPivotTooltips(pivotEntry, built.tooltips);
        model.rememberPivotDetails(pivotEntry, built.details);
        sheetDataStore[key] = built.cells;
        sheetRowCounts[key] = Math.max(12, built.rows);
        if (built.merges?.length) layoutApi?.addMerges?.(key, built.merges);
        layoutApi?.setPivots(key, [pivotEntry]);
        host.__CONSORSOFFICE_SHEET_TAB_STRIP__.render({ document, keys: Object.keys(sheetDataStore), active: getActiveSheetName() });
        sheetHistory.commit(change);
        await performSwitchSheetTabAsync(key);
        syncBar();
        return true;
      });
      if (created !== false) closeDialog("sheet-pivot-dialog");
    }

    async function submitEditSource() {
      const target = pivot.editTarget;
      if (!target) return;
      sheetHistory?.runtime?.getController?.()?.snapshotDomSheetCells();
      const held = layoutApi?.pivotsOf(target.sheet).find((p) => p.name === target.name);
      if (!held) {
        closeDialog("sheet-pivot-dialog");
        return;
      }
      const spec = readDialogSpec();
      if (spec.error) {
        note("sheet-pivot-status", spec.error);
        return;
      }
      const maxField = spec.fieldNames.length;
      const keptFilters = (held.filters || []).filter((f) => f.col < maxField);
      const keptSlicers = (held.slicers || [])
        .filter((s) => s.col < maxField)
        .map((s) => ({ ...s, caption: spec.fieldNames[s.col] || s.caption }));
      const nextSpec = {
        ...spec,
        filters: keptFilters,
        layout: held.layout,
        options: held.options,
        ...(held.itemCache ? { itemCache: held.itemCache } : {}),
        ...(held.collapsed ? { collapsed: held.collapsed } : {}),
      };
      const request = model.buildPivotRequest(workbookPayload(), spec.src.sourceSheet, spec.src.sourceRange, nextSpec);
      let result;
      try {
        result = await sheetStoreHelpers.callSheetAction(request);
      } catch (err) {
        note("sheet-pivot-status", "피벗을 갱신하지 못했습니다: " + (err?.message || err));
        return;
      }
      if (!result || !Array.isArray(result.rowKeys)) {
        note("sheet-pivot-status", "피벗을 갱신하지 못했습니다.");
        return;
      }
      const retained = model.applyPivotRetainedItems(result, nextSpec);
      const nextCache = model.pivotItemCacheFromResult(retained, nextSpec);
      if (nextCache.length > 0) nextSpec.itemCache = nextCache;
      else delete nextSpec.itemCache;
      const oldBox = layoutApi.pivotBox(held);
      const anchorRow0 = Math.max(0, oldBox.r1 - 1);
      const anchorCol0 = Math.max(0, oldBox.c1 - 1);
      const built = model.buildPivotSheetCells(retained, nextSpec, anchorRow0, anchorCol0);
      const newBox = layoutApi.pivotBox({ location: built.location });
      const { boxesOverlap1, unionRefs } = pivotOpsMod();
      if (spec.src.sourceSheet === target.sheet) {
        const srcBox1 = { r1: spec.src.box.row0 + 1, c1: spec.src.box.col0 + 1, r2: spec.src.box.row1 + 1, c2: spec.src.box.col1 + 1 };
        if (boxesOverlap1(newBox, srcBox1)) {
          note("sheet-pivot-status", "피벗 테이블 배치 영역이 데이터 원본 범위와 겹칩니다.");
          return;
        }
      }
      const conflictPivot = layoutApi.pivotsOf(target.sheet).some((p) => p.name !== held.name && boxesOverlap1(layoutApi.pivotBox(p), newBox));
      const conflictTable = layoutApi.tablesIn(target.sheet, newBox.r1, newBox.c1, newBox.r2, newBox.c2).length > 0;
      if (conflictPivot || conflictTable) {
        note("sheet-pivot-status", "피벗 테이블 영역이 다른 표 또는 피벗 테이블과 겹칩니다.");
        return;
      }
      const done = await enqueueWorkspaceHistoryOp(async () => {
        await flushFocusedSheetCellBeforeSwitch();
        if (host.__CONSORSOFFICE_SHEET_PROTECT__?.guardAction(target.sheet, "pivotTables") === false) return false;
        sheetHistory?.runtime?.getController?.()?.snapshotDomSheetCells();
        const curHeld = layoutApi.pivotsOf(target.sheet).find((p) => p.name === target.name);
        if (!curHeld) return false;
        const allPivots = everyPivotEntry().map((e) => e.pivot);
        const updated = {
          ...curHeld,
          cacheId: model.resolveCacheId(allPivots, spec.src.sourceSheet, spec.src.sourceRange, spec.src.sourceTable, curHeld),
          ...(nextSpec.itemCache ? { itemCache: nextSpec.itemCache } : {}),
          ...(nextSpec.collapsed ? { collapsed: nextSpec.collapsed } : {}),
          sourceSheet: spec.src.sourceSheet,
          sourceRange: spec.src.sourceRange,
          sourceTable: spec.src.sourceTable,
          hasHeader: spec.hasHeader,
          location: built.location,
          fieldNames: spec.fieldNames,
          rowFields: spec.rowFields,
          colFields: spec.colFields,
          filterFields: spec.filterFields,
          valueFields: spec.valueFields,
          filters: keptFilters,
          slicers: keptSlicers,
        };
        if (!nextSpec.itemCache) delete updated.itemCache;
        model.rememberPivotRowItems(updated, nextSpec.itemCache || []);
        model.rememberPivotToggles(updated, built.toggles);
        model.rememberPivotTooltips(updated, built.tooltips);
        model.rememberPivotDetails(updated, built.details);
        const change = sheetHistory.begin({
          bySheet: { [target.sheet]: unionRefs(oldBox, newBox) },
          parts: ["sheetLayout", "sheetRowCounts"],
        });
        const preserveFormatting = curHeld.options?.preserveFormatting !== false;
        ops.clearCellsInBox(target.sheet, oldBox, preserveFormatting);
        layoutApi.removeMerges?.(target.sheet, oldBox.r1, oldBox.c1, oldBox.r2, oldBox.c2);
        ops.writePivotCellsIntoSheet(target.sheet, built.cells, preserveFormatting);
        if (built.merges?.length) layoutApi.addMerges?.(target.sheet, built.merges);
        sheetRowCounts[target.sheet] = Math.max(sheetRowCounts[target.sheet] || 12, built.rows);
        layoutApi.setPivots(
          target.sheet,
          layoutApi.pivotsOf(target.sheet).map((p) => (p.name === curHeld.name ? updated : p))
        );
        sheetHistory.commit(change);
        await ops.repaintActiveSheet();
        say("피벗 테이블 데이터 원본 변경");
        return true;
      });
      if (done) {
        pivot.editTarget = null;
        closeDialog("sheet-pivot-dialog");
      }
    }

    function uniqueDetailSheetKey() {
      const names = host.__CONSORSOFFICE_SHEET_TAB_NAMES__;
      const taken = Object.keys(sheetDataStore);
      let n = 1;
      while (names?.isTaken ? names.isTaken("상세" + n, taken) : taken.includes("상세" + n)) n += 1;
      return "상세" + n;
    }

    function isDetailBlank(value) {
      const text = String(value ?? "").trim();
      return text === "" || text === "(빈 셀)" || text === "(비어 있음)" || text.toLowerCase() === "(blank)";
    }

    async function showPivotDetails(pivotEntry, detail) {
      const box = model.parseSingleBox0(pivotEntry.sourceRange);
      if (!box) {
        say("하위 수준 표시할 데이터가 없습니다.");
        return false;
      }
      const controller = sheetHistory?.runtime?.getController?.();
      if (controller && pivotEntry.sourceSheet === getActiveSheetName()) controller.snapshotDomSheetCells?.();
      const srcMap = sheetDataStore[pivotEntry.sourceSheet] || {};
      const formulaTargets = [];
      for (let r0 = box.row0; r0 <= box.row1; r0 += 1) {
        for (let c0 = box.col0; c0 <= box.col1; c0 += 1) {
          const ref = rules.refOf(r0, c0);
          if (sheetStoreHelpers?.isFormulaStr?.(String(srcMap[ref]?.formula || ""))) {
            formulaTargets.push({ sheet: pivotEntry.sourceSheet, cell: ref });
          }
        }
      }
      // 하위 수준 시트에는 수식 문자열이 아니라 계산된 값을 복사한다.
      const computedValues = new Map();
      if (formulaTargets.length > 0 && typeof sheetStoreHelpers?.evaluateStatelessTargets === "function") {
        try {
          const values = await sheetStoreHelpers.evaluateStatelessTargets(
            sheetDataStore,
            pivotEntry.sourceSheet,
            formulaTargets
          );
          if (Array.isArray(values)) {
            formulaTargets.forEach((target, idx) => {
              if (values[idx] !== undefined && values[idx] !== null) {
                computedValues.set(target.cell, String(values[idx]));
              }
            });
          }
        } catch {
          // 평가에 실패하면 저장된 계산값으로 대체한다.
        }
      }
      const cellAt = (r0, c0) => {
        const ref = rules.refOf(r0, c0);
        if (computedValues.has(ref)) return computedValues.get(ref);
        const raw = String(srcMap[ref]?.value ?? "");
        return sheetStoreHelpers?.isFormulaStr?.(raw) ? "" : raw;
      };
      const width = box.col1 - box.col0 + 1;
      const filters = Array.isArray(pivotEntry.filters) ? pivotEntry.filters : [];
      const criteria = [...(detail.rowFields || []), ...(detail.colFields || [])];
      const matchesRow = (r0) => {
        for (const c of criteria) {
          const actual = cellAt(r0, box.col0 + c.col);
          if (isDetailBlank(c.value)) {
            if (actual.trim() !== "") return false;
          } else if (actual.trim().toLowerCase() !== String(c.value).trim().toLowerCase()) {
            return false;
          }
        }
        for (const f of filters) {
          const actual = cellAt(r0, box.col0 + f.col).trim().toLowerCase();
          const allowed = new Set((f.values || []).map((v) => String(v).trim().toLowerCase()));
          if (actual === "") {
            if (!f.blank) return false;
          } else if (!allowed.has(actual)) {
            return false;
          }
        }
        return true;
      };
      const detailCells = {};
      for (let c = 0; c < width; c += 1) {
        const ref = rules.refOf(0, c);
        const header =
          String(pivotEntry.fieldNames?.[c] || cellAt(box.row0, box.col0 + c) || "").trim() ||
          "열 " + rules.refOf(0, c).replace(/\d+$/, "");
        detailCells[ref] = { value: header, formula: "" };
      }
      let outRow = 1;
      const startRow = box.row0 + (pivotEntry.hasHeader !== false ? 1 : 0);
      for (let r0 = startRow; r0 <= box.row1; r0 += 1) {
        if (!matchesRow(r0)) continue;
        const values = [];
        for (let c = 0; c < width; c += 1) values.push(cellAt(r0, box.col0 + c));
        if (values.every((v) => v.trim() === "")) continue;
        values.forEach((value, c) => {
          if (value !== "") detailCells[rules.refOf(outRow, c)] = { value, formula: "" };
        });
        outRow += 1;
      }
      if (outRow === 1) {
        say("하위 수준 표시할 데이터가 없습니다.");
        return false;
      }
      const sheetKey = uniqueDetailSheetKey();
      const done = await enqueueWorkspaceHistoryOp(async () => {
        await flushFocusedSheetCellBeforeSwitch();
        const guard = host.__CONSORSOFFICE_SHEET_PROTECT__;
        if (guard && !(guard.guardAction(getActiveSheetName(), "pivotTables") && guard.guardStructure())) return false;
        const change = sheetHistory.begin({ addsSheets: true, parts: ["sheetRowCounts", "sheetOrder", "sheetLayout"] });
        sheetDataStore[sheetKey] = detailCells;
        sheetRowCounts[sheetKey] = Math.max(12, outRow);
        host.__CONSORSOFFICE_SHEET_TAB_STRIP__.render({
          document,
          keys: Object.keys(sheetDataStore),
          active: getActiveSheetName(),
        });
        sheetHistory.commit(change);
        await performSwitchSheetTabAsync(sheetKey);
        syncBar();
        say("하위 수준 표시");
        return true;
      });
      return done !== false;
    }

    async function handleDblClick(ev) {
      const td = ev.target?.closest?.("td[data-cell]");
      if (!td) return;
      const sheet = getActiveSheetName();
      const pv = layoutApi?.pivotAt?.(sheet, td._row, td._col);
      if (!pv) return;
      const opts = model.normalizePivotOptions(pv.options);
      if (opts.enableShowDetails !== true) return;
      const detail = model.pivotDetailAt(pv, td.dataset.cell);
      if (!detail) return;
      ev.preventDefault?.();
      ev.stopPropagation?.();
      ev.stopImmediatePropagation?.();
      await showPivotDetails(pv, detail);
    }

    const ops = pivotOpsMod().createSheetPivotOps({
      sheetDataStore,
      sheetRowCounts,
      getActiveSheetName,
      sheetStoreHelpers,
      enqueueWorkspaceHistoryOp,
      sheetHistory,
      flushFocusedSheetCellBeforeSwitch,
      layoutApi,
      say,
      everyPivotEntry,
      pivotAtActive,
      findTableAcrossSheets,
      extractFieldNames,
      workbookPayload,
      syncBar,
    });
    const {
      refreshPivot,
      refreshAllPivots,
      refreshOnOpenPivots,
      deletePivot,
      renamePivot,
      insertPivotSlicers,
      updatePivotSlicerMeta,
      updatePivotOptions,
      updatePivotOptionsMany,
      togglePivotGroup,
      removePivotSlicer,
      applySlicerFilter,
    } = ops;

    function syncBar() {
      const bar = $("sheet-pivot-bar");
      if (!bar) return;
      if ($("pane-sheet")?.hidden) {
        bar.hidden = true;
        return;
      }
      const cur = pivotAtActive();
      bar.hidden = !cur;
      if (!cur) return;
      const input = $("sheet-pivot-name");
      if (input && document.activeElement !== input) input.value = cur.name;
      const protectApi = host.__CONSORSOFFICE_SHEET_PROTECT__;
      const locked = Boolean(protectApi && protectApi.isOn(getActiveSheetName()) && !protectApi.allows(getActiveSheetName(), "pivotTables"));
      for (const el of bar.querySelectorAll("input, button")) el.disabled = locked;
    }

    function handleBarClick(ev) {
      const btn = ev.target?.closest?.("[data-pivot-act]");
      const cur = pivotAtActive();
      if (!btn || !cur) return;
      const act = btn.dataset.pivotAct;
      if (act === "refresh") void refreshPivot(cur);
      else if (act === "refresh-all") void refreshAllPivots();
      else if (act === "source") openPivotSourceDialog(cur);
      else if (act === "options") openPivotOptionsDialog(cur);
      else if (act === "slicer") {
        sheetHistory?.runtime?.getController?.()?.snapshotDomSheetCells();
        host.__CONSORSOFFICE_SHEET_SLICER__?.openDialogForPivot?.(cur);
      } else if (act === "pivot-chart") {
        host.__CONSORSOFFICE_SHEET_PIVOT_CHART__?.openDialogForPivot?.(cur);
      } else if (act === "delete") void deletePivot(cur);
    }

    function handleToggleMouseDown(ev) {
      if ((ev.button ?? 0) !== 0) return;
      const td = ev.target?.closest?.("td.pivot-toggle");
      if (!td) return;
      const box = screenRect(td);
      if (ev.clientX > box.left + 20) return;
      const sheet = getActiveSheetName();
      const pv = layoutApi?.pivotAt?.(sheet, td._row, td._col);
      if (!pv) return;
      const tg = model.pivotToggleAt(pv, td.dataset.cell);
      if (!tg) return;
      ev.preventDefault?.();
      ev.stopPropagation?.();
      void togglePivotGroup(sheet, pv.name, tg.key, !tg.expanded);
    }

    function handleAltF5(ev) {
      if (ev.defaultPrevented || ev.__eoPivotHandled) return;
      if (!(ev.altKey && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey && ev.key === "F5")) return;
      const hasModal = host.__CONSORSOFFICE_DOCKED_PANELS__?.hasForegroundModal?.(document) ?? Boolean(document.querySelector?.("dialog[open]"));
      if ($("pane-sheet")?.hidden || hasModal) return;
      const cur = pivotAtActive();
      if (!cur) return;
      ev.__eoPivotHandled = true;
      ev.preventDefault?.();
      void refreshPivot(cur);
    }

    function ensureBarBound() {
      if (!boundDocs.has(document)) {
        boundDocs.add(document);
        const bar = $("sheet-pivot-bar");
        bar?.addEventListener("click", (ev) => host.__CONSORSOFFICE_SHEET_PIVOT__?._handleBarClick?.(ev));
        const nameInput = $("sheet-pivot-name");
        nameInput?.addEventListener("keydown", (ev) => {
          const apiRef = host.__CONSORSOFFICE_SHEET_PIVOT__;
          const cur = apiRef?.pivotAtActive?.();
          if (ev.key === "Enter" && cur) {
            ev.preventDefault?.();
            void apiRef.renamePivot(cur, nameInput.value).then((done) => {
              if (!done) nameInput.value = apiRef.pivotAtActive()?.name ?? "";
              document.querySelector?.("#pane-sheet td.selected-cell")?.focus?.();
            });
          } else if (ev.key === "Escape") {
            ev.preventDefault?.();
            nameInput.value = cur?.name ?? "";
            document.querySelector?.("#pane-sheet td.selected-cell")?.focus?.();
          }
        });
        nameInput?.addEventListener("blur", () => {
          const apiRef = host.__CONSORSOFFICE_SHEET_PIVOT__;
          const cur = apiRef?.pivotAtActive?.();
          if (!cur || nameInput.value.trim() === cur.name) return;
          void apiRef.renamePivot(cur, nameInput.value).then((done) => {
            if (!done) nameInput.value = apiRef.pivotAtActive()?.name ?? "";
          });
        });
        const pane = $("pane-sheet");
        pane?.addEventListener("keydown", (ev) => host.__CONSORSOFFICE_SHEET_PIVOT__?._handleAltF5?.(ev));
        pane?.addEventListener("focusin", () => host.__CONSORSOFFICE_SHEET_PIVOT__?.syncBar?.());
        pane?.addEventListener("mousedown", (ev) => host.__CONSORSOFFICE_SHEET_PIVOT__?._handleToggleMouseDown?.(ev), true);
        pane?.addEventListener("dblclick", (ev) => host.__CONSORSOFFICE_SHEET_PIVOT__?._handleDblClick?.(ev), true);
        pane?.addEventListener("click", () => host.__CONSORSOFFICE_SHEET_PIVOT__?.syncBar?.());
        layoutApi?.onChange(["pivots", "tables", "filter", "hiddenRows", "outline", "merges"], () => host.__CONSORSOFFICE_SHEET_PIVOT__?.syncBar?.());
      }
      if (!windowKeyBound && typeof host.addEventListener === "function") {
        windowKeyBound = true;
        host.addEventListener("keydown", (ev) => host.__CONSORSOFFICE_SHEET_PIVOT__?._handleAltF5?.(ev));
      }
    }

    ensureBarBound();
    const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
    if (lazy?.onHydrate) {
      lazy.onHydrate("sheet-pivot-dialog", () => refreshPivotFields({ resetDefaults: true }), document);
      lazy.onHydrate("sheet-pivot-options-dialog", () => ensurePivotOptionsControls(), document);
    } else {
      refreshPivotFields({ resetDefaults: true });
      ensurePivotOptionsControls();
    }

    const api = {
      openPivotDialog,
      openPivotDialogForTable,
      openPivotSourceDialog,
      openPivotOptionsDialog,
      pivotCells: model.pivotCells,
      refreshPivot,
      refreshAllPivots,
      refreshOnOpenPivots,
      deletePivot,
      renamePivot,
      updatePivotOptions,
      updatePivotOptionsMany,
      togglePivotGroup,
      pivotAtActive,
      syncBar,
      insertPivotSlicers,
      updatePivotSlicerMeta,
      removePivotSlicer,
      applySlicerFilter,
      _onFieldInputChanged: () => refreshPivotFields(),
      _submitDialog: submitDialog,
      _submitPivotOptions: submitPivotOptions,
      _handleBarClick: handleBarClick,
      _handleToggleMouseDown: handleToggleMouseDown,
      _handleDblClick: handleDblClick,
      _handleAltF5: handleAltF5,
    };
    host.__CONSORSOFFICE_SHEET_PIVOT__ = api;
    return api;
  }

  host.__CONSORSOFFICE_CREATE_SHEET_PIVOT_UI__ = createSheetPivotUi;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
