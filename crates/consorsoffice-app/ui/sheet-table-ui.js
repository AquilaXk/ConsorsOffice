(function (host) {
  "use strict";

  // The table commands of the sheet window (PD-231): the 표 만들기 dialog (the insert menu, the toolbar and Ctrl+T), the 표 디자인 bar that
  // shows while the active cell is in a table (the table's name, 표 크기 조정, 범위로 변환, the options of the style, the style
  // gallery) and the growth of a table over what is typed under or beside it. The plans are `sheet-table-ops.js`; each command is
  // ONE undoable step of the layout (and of the cells it writes), refused on a protected sheet.

  const STATUS = {
    created: (name) => "표 만들기: " + name,
    renamed: (name) => "표 이름: " + name,
    resized: "표 크기 조정",
    toRange: "범위로 변환",
    toRangeBare: "범위로 변환: 서식 제외",
    expanded: "표 자동 확장",
    calculated: "계산 열 채우기",
    style: "표 스타일",
    option: "표 스타일 옵션",
    header: "머리글 행",
    totals: "요약 행",
    sheetEnd: "시트의 끝에는 행을 넣을 수 없음",
    noHeaderRoom: "머리글 행을 넣을 수 없음",
    tableName: { empty: "표 이름을 입력", tooLong: "이름은 255자까지", name: "표 이름이 올바르지 않음", reserved: "함수나 시트 이름은 쓸 수 없음", duplicate: "이미 있는 이름", limit: "이름은 10,000개까지", unchecked: "이름을 확인하지 못함" },
  };
  const OPTIONS = {
    header: (t) => t.header !== false,
    totals: (t) => t.totals === true,
    rowStripes: (t) => t.rowStripes === true,
    firstColumn: (t) => t.firstColumn === true,
    lastColumn: (t) => t.lastColumn === true,
    columnStripes: (t) => t.columnStripes === true,
    filterButton: (t) => Array.isArray(t.filter),
  };

  function createSheetTableUi(deps) {
    const {
      document,
      kit,
      sheetDataStore,
      sheetStoreHelpers,
      grid,
      getActiveSheetName,
      getSelection,
      getRange,
      getRanges,
      getExtent,
      selectRange,
      commitIfEditing,
      focusAnchor,
      snapshotDomSheetCells,
      refreshWindowFromModel,
      recalculateActiveSheetFormulas,
      refreshChrome,
      enqueueWorkspaceHistoryOp,
      drainInFlightSheetWork,
      sheetHistory,
      editAxis,
      filter,
    } = deps;
    const layoutApi = host.__CONSORSOFFICE_SHEET_LAYOUT__;
    const styleApi = host.__CONSORSOFFICE_SHEET_TABLE_STYLE__;
    const ops = host.__CONSORSOFFICE_SHEET_TABLE_OPS__;
    const protectApi = host.__CONSORSOFFICE_SHEET_PROTECT__;
    const namesApi = host.__CONSORSOFFICE_SHEET_NAMES__;
    const totalsApi = host.__CONSORSOFFICE_SHEET_TABLE_TOTALS__;
    const bakeApi = host.__CONSORSOFFICE_SHEET_TABLE_BAKE__;
    const refOf = host.__CONSORSOFFICE_SHEET_REFS__.refOf;
    const { $, setChecked, openDialog, closeDialog, note } = kit;
    const state = { mode: "create", table: null, bound: false, pendingStyle: "", pendingStyleDef: null };
    let gallery = null;
    let totalsMenu = null;
    let styleEditor = null;
    let dedupeUi = null;
    let slicerUi = null;

    const say = (text) => {
      const fb = document.getElementById("status-command-feedback");
      if (fb) fb.textContent = text;
    };

    // ---- what the plans read ------------------------------------------------------------------------------------------
    function contextOf(name, tables = layoutApi.tablesOf(name)) {
      const layout = layoutApi.get(name);
      const map = sheetDataStore[name] || {};
      return {
        tables,
        merges: layout?.merges || [],
        filter: layout?.filter?.range || null,
        cellAt: (row, col) => map[refOf(row, col)],
        boxOf: (table) => layoutApi.tableBox(table),
      };
    }

    const everyTable = () => Object.keys(layoutApi.getAll()).flatMap((sheet) => layoutApi.tablesOf(sheet));
    const columnTotal = () => everyTable().reduce((n, t) => n + t.columns.length, 0);
    const usedNames = () => [...everyTable().map((t) => t.name), ...namesApi.getAll().map((d) => d.name)];

    // The table that has the active cell of the active sheet.
    function tableAtActive() {
      const sel = getSelection();
      return styleApi.tableAt(getActiveSheetName(), sel.ar, sel.ac);
    }

    // The sheet may be changed: a protected sheet answers with its message (PD-216).
    const allowed = (name) => !protectApi || protectApi.guardUnprotected(name);

    // Writes header (or label) texts into the model, keeping each cell's format and link.
    function writeCells(name, writes) {
      const map = sheetDataStore[name] || (sheetDataStore[name] = {});
      for (const w of writes) {
        const ref = refOf(w.row, w.col);
        const prev = map[ref];
        const next = { ...prev, value: w.text ?? "", formula: w.formula ?? "" };
        if (next.value === "" && next.formula === "" && !next.style && !next.link) delete map[ref];
        else map[ref] = next;
      }
    }

    const withTable = (name, replaced, next) => layoutApi.tablesOf(name).map((t) => (t === replaced ? next : t));

    // The last step of a command that changed the layout or the cells: the grid, the formulas, the bar.
    async function settle(name, text, recalc = true) {
      grid.layoutChanged();
      refreshWindowFromModel(true);
      if (recalc) await recalculateActiveSheetFormulas({ updateFocusedDisplay: true });
      refreshChrome();
      sync();
      if (text) say(text);
    }

    // ---- 표 만들기 ---------------------------------------------------------------------------------------------------------
    const absolute = (box) => ops.rangeText(box.r1, box.c1, box.r2, box.c2).replace(/([A-Z]+)(\d+)/g, "$$$1$$$2");

    function initialBox(name) {
      const map = sheetDataStore[name] || {};
      const e = getExtent();
      const has = (r, c) => {
        const entry = map[refOf(r, c)];
        return Boolean(entry && (entry.value || entry.formula));
      };
      const sel = getSelection();
      const filterCore = host.__CONSORSOFFICE_SHEET_FILTER_CORE__;
      const extent = { rows: e.dataRows, cols: e.dataCols };
      return sel.axis ? filterCore.rangeOfAxisSelection(sel, extent) : filterCore.regionFrom(getRange(), has, extent);
    }

    function openCreate(initialStyle = "", initialStyleDef = null) {
      commitIfEditing();
      const name = getActiveSheetName();
      if (!allowed(name)) return false;
      sheetDataStore[name] = snapshotDomSheetCells();
      const box = initialBox(name);
      const map = sheetDataStore[name] || {};
      const sort = host.__CONSORSOFFICE_SHEET_SORT_CORE__;
      state.mode = "create";
      state.table = null;
      state.pendingStyle = typeof initialStyle === "string" ? initialStyle : "";
      state.pendingStyleDef = state.pendingStyle && initialStyleDef && typeof initialStyleDef === "object"
        ? structuredClone(initialStyleDef)
        : null;
      $("sheet-table-dialog-title").textContent = "표 만들기";
      $("sheet-table-range-label").textContent = "표에 사용할 데이터를 지정하십시오";
      $("sheet-table-header-row").hidden = false;
      const resizeNote = $("sheet-table-resize-note");
      if (resizeNote) resizeNote.hidden = true;
      $("sheet-table-range").value = absolute(box);
      setChecked("sheet-table-header", box.r2 > box.r1 && sort.detectHeader(map, box, refOf, sort.numberOf));
      note("sheet-table-status", "");
      openDialog("sheet-table-dialog");
      const input = $("sheet-table-range");
      input.focus?.();
      input.select?.();
      return true;
    }

    // The plan of a create (or resize) from the dialog; the error is shown in the dialog.
    function planFromDialog() {
      const name = getActiveSheetName();
      const box = ops.parseRange($("sheet-table-range").value, name);
      if (box === "sheet" || !box) {
        note("sheet-table-status", box === "sheet" ? ops.MESSAGES.sheet : ops.MESSAGES.range);
        return null;
      }
      sheetDataStore[name] = snapshotDomSheetCells();
      const ctx = contextOf(name);
      const plan =
        state.mode === "create"
          ? ops.planCreate({ box, header: kit.checked("sheet-table-header"), ctx, totalTables: everyTable().length, totalColumns: columnTotal(), takenNames: usedNames() })
          : ops.planResize({ table: state.table, box, ctx, totalColumns: columnTotal() });
      if (plan.error) {
        note("sheet-table-status", plan.error);
        return null;
      }
      if (state.mode === "create" && state.pendingStyle && plan.table) {
        plan.table.style = state.pendingStyle;
        if (state.pendingStyleDef) plan.table.styleDef = structuredClone(state.pendingStyleDef);
        state.pendingStyle = "";
        state.pendingStyleDef = null;
      }
      return plan;
    }

    // The table the plan makes joins the layout inside the step that wrote its header cells.
    function addTable(name, plan) {
      writeCells(name, plan.headerWrites);
      layoutApi.setTables(name, [...layoutApi.tablesOf(name), plan.table]);
    }

    function selectTable(table) {
      const b = layoutApi.tableBox(table);
      selectRange({ r1: b.r1, c1: b.c1, r2: b.r2, c2: b.c2 });
    }

    function runCreate(plan) {
      const name = getActiveSheetName();
      if (plan.insertRow) {
        // The row for the header opens above the range (only the table's columns move down, PD-237) in the same step.
        return editAxis("row", "insert", plan.box.r1, 1, (sheet) => addTable(sheet, plan), [plan.box.c1, plan.box.c2]).then((done) => {
          if (done) afterCreate(name, plan.table);
          return done;
        });
      }
      return enqueueWorkspaceHistoryOp(async () => {
        await drainInFlightSheetWork();
        commitIfEditing();
        sheetDataStore[name] = snapshotDomSheetCells();
        const change = sheetHistory.begin({ refs: plan.headerWrites.map((w) => refOf(w.row, w.col)), parts: ["sheetLayout"] });
        addTable(name, plan);
        sheetHistory.commit(change);
        await settle(name, null);
        afterCreate(name, plan.table);
        return true;
      });
    }

    function afterCreate(name, table) {
      const made = layoutApi.tablesOf(name).find((t) => t.name === table.name);
      if (made) selectTable(made);
      sync();
      say(STATUS.created(table.name));
      focusAnchor();
    }

    // ---- 표 크기 조정 ------------------------------------------------------------------------------------------------------
    function openResize() {
      commitIfEditing();
      const name = getActiveSheetName();
      const table = tableAtActive();
      if (!table || !allowed(name)) return false;
      state.mode = "resize";
      state.table = table;
      $("sheet-table-dialog-title").textContent = "표 크기 조정";
      $("sheet-table-range-label").textContent = "표의 새 데이터 범위 선택:";
      $("sheet-table-header-row").hidden = true;
      const resizeNote = $("sheet-table-resize-note");
      if (resizeNote) resizeNote.hidden = false;
      const b = layoutApi.tableBox(table);
      $("sheet-table-range").value = absolute(b);
      note("sheet-table-status", "");
      openDialog("sheet-table-dialog");
      $("sheet-table-range").focus?.();
      return true;
    }

    // One step that replaces `table` of the active sheet by `next` and writes `writes`; `clear` empties cells (the totals row
    // that leaves). `change(table, ctx)` is asked inside the step and answers `{ table, writes?, clear?, text, recalc? }` or null.
    function changeTable(table, change) {
      const name = getActiveSheetName();
      return enqueueWorkspaceHistoryOp(async () => {
        await drainInFlightSheetWork();
        commitIfEditing();
        if (!allowed(name)) return false;
        sheetDataStore[name] = snapshotDomSheetCells();
        const held = layoutApi.tablesOf(name).find((t) => t.name === table.name);
        const result = held && change(held, contextOf(name));
        if (!result) return false;
        if (result.error) {
          say(result.error);
          return false;
        }
        const touched = [...(result.writes || []), ...(result.clear || [])].map((w) => refOf(w.row, w.col));
        const record = sheetHistory.begin({ refs: touched, parts: ["sheetLayout"] });
        writeCells(name, [...(result.clear || []).map((c) => ({ ...c, text: "" })), ...(result.writes || [])]);
        layoutApi.setTables(name, withTable(name, held, result.table));
        sheetHistory.commit(record);
        await settle(name, result.text, result.recalc !== false);
        if (result.reapply) await filter.reapplyAfterEdit(false);
        if (result.select) selectTable(result.table);
        return true;
      });
    }

    function runResize(plan) {
      const table = state.table;
      return changeTable(table, () => ({ table: plan.table, writes: plan.headerWrites, text: STATUS.resized, reapply: Array.isArray(plan.table.filter) && plan.table.filter.length > 0, select: true }));
    }

    function submit() {
      const plan = planFromDialog();
      if (!plan) return Promise.resolve(false);
      closeDialog("sheet-table-dialog");
      return state.mode === "create" ? runCreate(plan) : runResize(plan);
    }

    // ---- 표 이름 ----------------------------------------------------------------------------------------------------------
    // `null` when `to` may name `table`, else the message: no other table (anywhere) has the name, and the engine accepts it as
    // a name (syntax, reserved words, defined names).
    async function nameProblem(table, to) {
      if (to === "") return STATUS.tableName.empty;
      if (Array.from(to).length > 255) return STATUS.tableName.tooLong;
      if (to.includes("?")) return STATUS.tableName.name;
      if (everyTable().some((t) => t !== table && t.name.toLowerCase() === to.toLowerCase())) return STATUS.tableName.duplicate;
      try {
        const res = await sheetStoreHelpers.callSheetAction({
          sessionAction: "nameCheck",
          sheets: Object.keys(sheetDataStore),
          names: namesApi.getAll(),
          candidate: { name: to, refersTo: "=1" },
          replace: null,
        });
        if (res && "problem" in res) return res.problem === null ? null : STATUS.tableName[res.problem] || STATUS.tableName.name;
      } catch {
        // falls through
      }
      return STATUS.tableName.unchecked;
    }

    // The formulas of every sheet that may name a table called `name`, as the engine's request wants them.
    function formulasNaming(name) {
      const lower = name.toLowerCase();
      const out = [];
      for (const [sheet, map] of Object.entries(sheetDataStore)) {
        for (const [cell, held] of Object.entries(map || {})) {
          const text = held?.formula;
          if (text && (text.includes("[") || text.toLowerCase().includes(lower))) out.push({ sheet, cell, text });
        }
      }
      return out;
    }

    function tablesPayload() {
      const spill = host.__CONSORSOFFICE_SHEET_SPILL__;
      const out = {};
      for (const sheet of Object.keys(layoutApi.getAll())) {
        const list = spill.blockerPayload("tables", sheet, layoutApi);
        if (list.length > 0) out[sheet] = list;
      }
      return out;
    }

    // The engine writes the edit into the formulas and the names that name the table; null when it cannot.
    async function rewritesFor(extra) {
      try {
        const answer = await sheetStoreHelpers.callSheetAction({ sessionAction: "tableColumn", tables: tablesPayload(), names: namesApi.getAll(), ...extra });
        return Array.isArray(answer?.rewrites) ? answer : null;
      } catch {
        return null;
      }
    }

    // Applies the rewrites to the model; the cells they touch, by sheet, are what the step keeps.
    function refsOf(rewrites) {
      const by = {};
      for (const w of rewrites) (by[w.sheet] ||= []).push(w.cell);
      return by;
    }

    function applyRewrites(answer) {
      for (const w of answer.rewrites) {
        const held = sheetDataStore[w.sheet]?.[w.cell];
        if (held) held.formula = w.text;
      }
      if (answer.names) namesApi.replaceAll(answer.names, true);
    }

    async function renameTable(table, to) {
      const name = getActiveSheetName();
      if (to === table.name) return false;
      if (!allowed(name)) return false;
      const problem = await nameProblem(table, to);
      if (problem) {
        say(problem);
        return false;
      }
      return enqueueWorkspaceHistoryOp(async () => {
        await drainInFlightSheetWork();
        commitIfEditing();
        sheetDataStore[name] = snapshotDomSheetCells();
        const held = layoutApi.tablesOf(name).find((t) => t.name === table.name);
        if (!held) return false;
        const calcTexts = [];
        const calcIdx = [];
        (held.calculatedColumns || []).forEach((f, j) => {
          if (f && (f.includes("[") || f.toLowerCase().includes(held.name.toLowerCase()))) {
            calcTexts.push(f);
            calcIdx.push(j);
          }
        });
        const answer = await rewritesFor({
          op: "rename",
          table: held.name,
          to,
          formulas: formulasNaming(held.name),
          ...(calcTexts.length ? { texts: calcTexts } : {}),
        });
        if (!answer) {
          say(STATUS.tableName.unchecked);
          return false;
        }
        const record = sheetHistory.begin({ bySheet: refsOf(answer.rewrites), parts: ["sheetLayout", "definedNames"] });
        applyRewrites(answer);
        const nextCalc = held.calculatedColumns ? [...held.calculatedColumns] : null;
        for (const [idx, val] of answer.textRewrites || []) if (nextCalc) nextCalc[calcIdx[idx]] = val;
        layoutApi.setTables(name, withTable(name, held, { ...held, name: to, ...(nextCalc ? { calculatedColumns: nextCalc } : {}) }));
        sheetHistory.commit(record);
        await settle(name, STATUS.renamed(to));
        return true;
      });
    }

    // ---- 범위로 변환 -------------------------------------------------------------------------------------------------------
    function convertToRange(table) {
      const name = getActiveSheetName();
      if (!allowed(name)) return Promise.resolve(false);
      return enqueueWorkspaceHistoryOp(async () => {
        await drainInFlightSheetWork();
        commitIfEditing();
        sheetDataStore[name] = snapshotDomSheetCells();
        const held = layoutApi.tablesOf(name).find((t) => t.name === table.name);
        if (!held) return false;
        const answer = await rewritesFor({ op: "range", table: held.name, formulas: formulasNaming(held.name) });
        if (!answer) {
          say("범위로 변환하지 못함");
          return false;
        }
        const b = layoutApi.tableBox(held);
        // The table's look goes into the cells' own formats (the cells' own formats stay), inside the same step.
        const map = sheetDataStore[name] || (sheetDataStore[name] = {});
        const baked = bakeApi.plan(held, b, (row, col) => map[refOf(row, col)]?.style);
        const by = refsOf(answer.rewrites);
        by[name] = [...(by[name] || []), ...baked.cells.map((c) => c.ref)];
        const record = sheetHistory.begin({ bySheet: by, parts: ["sheetLayout", "definedNames"] });
        applyRewrites(answer);
        bakeApi.apply(baked, host.__CONSORSOFFICE_SHEET_STYLE_CODEC__.patchCell.bind(null, map));
        layoutApi.setTables(name, layoutApi.tablesOf(name).filter((t) => t !== held));
        sheetHistory.commit(record);
        await settle(name, baked.over ? STATUS.toRangeBare : STATUS.toRange);
        selectRange({ r1: b.r1, c1: b.c1, r2: b.r2, c2: b.c2 });
        // The rows the table's own filter hid show again.
        return true;
      });
    }

    // ---- the options of the style, the style ---------------------------------------------------------------------------------
    const grow = host.__CONSORSOFFICE_CREATE_SHEET_TABLE_GROW__({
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
    });
    const { toggleHeader, toggleTotals, setTotalsFunction, growth, expandAfter, fillCalculated } = grow;

    function toggleOption(table, key, on) {
      if (key === "header") return toggleHeader(table, on);
      if (key === "totals") return toggleTotals(table, on);
      if (key === "filterButton") return filter.setTableButtons(table.name, on);
      return changeTable(table, (held) => ({ table: { ...held, [key]: on }, text: STATUS.option, recalc: false }));
    }

    // The style the gallery chose: a built-in one by its name, or one the file defined (its definition goes along).
    function setStyle(table, name, def) {
      return changeTable(table, (held) => {
        const next = { ...held };
        if (name) next.style = name;
        else delete next.style;
        if (name && def) next.styleDef = structuredClone(def);
        else delete next.styleDef;
        return { table: next, text: STATUS.style, recalc: false };
      });
    }

    // The styles of the workbook's tables and session store that are not built in, by name.
    function customStyles() {
      const out = styleApi.getCustomStyles?.() || {};
      for (const t of everyTable()) if (t.style && t.styleDef && !styleApi.isBuiltIn(t.style) && !out[t.style]) out[t.style] = t.styleDef;
      return out;
    }

    function saveCustomStyle(styleName, def) {
      const name = getActiveSheetName();
      return enqueueWorkspaceHistoryOp(async () => {
        await drainInFlightSheetWork();
        commitIfEditing();
        if (!allowed(name)) return false;
        sheetDataStore[name] = snapshotDomSheetCells();
        const held = tableAtActive();
        const record = sheetHistory.begin({ parts: ["sheetLayout", "customTableStyles"] });
        styleApi.putCustomStyle(styleName, def);
        if (held) {
          const next = { ...held, style: styleName, styleDef: structuredClone(def) };
          layoutApi.setTables(name, withTable(name, held, next));
        }
        sheetHistory.commit(record);
        await settle(name, STATUS.style, false);
        return true;
      });
    }

    async function afterCellInput(sheet, ref) {
      await expandAfter(sheet, [ref]);
      const filled = await fillCalculated(sheet, ref);
      slicerUi?.syncLayer();
      return filled;
    }

    // ---- the bar ----------------------------------------------------------------------------------------------------------
    function sync() {
      slicerUi?.syncLayer();
      const bar = $("sheet-table-bar");
      if (!bar) return;
      // The 필터 menu item is checked while the active cell is in a table with buttons.
      filter.notify();
      const table = tableAtActive();
      bar.hidden = !table;
      if (!table) {
        gallery?.close();
        return;
      }
      const input = $("sheet-table-name");
      if (document.activeElement !== input) input.value = table.name;
      for (const box of bar.querySelectorAll("[data-table-opt]")) box.checked = OPTIONS[box.dataset.tableOpt](table);
      const locked = Boolean(protectApi && protectApi.isOn(getActiveSheetName()));
      for (const el of bar.querySelectorAll("input, button")) el.disabled = locked;
      // Without a header row there is nothing to carry the buttons or slicers.
      const buttons = bar.querySelector('[data-table-opt="filterButton"]');
      if (buttons && table.header === false) buttons.disabled = true;
      const slicerBtn = bar.querySelector('[data-table-act="slicer"]');
      if (slicerBtn && table.header === false) slicerBtn.disabled = true;
    }

    function openGallery() {
      const table = tableAtActive();
      if (!table) return;
      const options = Object.fromEntries(Object.keys(OPTIONS).filter((key) => key !== "filterButton").map((key) => [key, OPTIONS[key](table)]));
      gallery.open($("btn-table-style"), table.style || null, options, customStyles());
    }

    function bind() {
      if (state.bound) return;
      state.bound = true;
      styleEditor = host.__CONSORSOFFICE_CREATE_SHEET_TABLE_STYLE_UI__?.({
        document,
        kit,
        getCustomStyles: customStyles,
        onSave: (styleName, def) => void saveCustomStyle(styleName, def),
      });
      styleEditor?.ensureBound();
      dedupeUi = host.__CONSORSOFFICE_CREATE_SHEET_TABLE_DEDUPE_UI__?.({
        document,
        kit,
        sheetDataStore,
        getActiveSheetName,
        contextOf,
        allowed,
        enqueueWorkspaceHistoryOp,
        drainInFlightSheetWork,
        commitIfEditing,
        snapshotDomSheetCells,
        sheetHistory,
        withTable,
        settle,
        filter,
        selectTable,
        selectRange,
        say,
      });
      dedupeUi?.ensureBound();
      slicerUi = host.__CONSORSOFFICE_CREATE_SHEET_SLICER_UI__?.({
        document,
        kit,
        sheetDataStore,
        getActiveSheetName,
        everyTable,
        allowed,
        changeTable,
        filter,
        say,
      });
      slicerUi?.ensureBound();
      gallery = host.__CONSORSOFFICE_CREATE_SHEET_TABLE_GALLERY__({
        document,
        onPick: (name, def) => {
          const table = tableAtActive();
          if (table) void setStyle(table, name, def || customStyles()[name]);
        },
        onClear: () => {
          const table = tableAtActive();
          if (table) void setStyle(table, null, null);
        },
        onNewStyle: () => {
          const name = getActiveSheetName();
          if (!allowed(name)) return;
          const table = tableAtActive();
          const seed = table?.style && !styleApi.isBuiltIn(table.style) ? table.styleDef || customStyles()[table.style] : null;
          styleEditor?.open(seed);
        },
      });
      gallery.bind();
      const bindTableDialog = () => {
        $("btn-sheet-table-ok")?.addEventListener("click", () => void submit());
        $("sheet-table-range")?.addEventListener("keydown", (ev) => {
          if (ev.key !== "Enter") return;
          ev.preventDefault();
          void submit();
        });
      };
      const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
      if (lazy?.onHydrate) lazy.onHydrate("sheet-table-dialog", bindTableDialog, document);
      else bindTableDialog();
      $("btn-table-style")?.addEventListener("click", () => (gallery.isOpen() ? gallery.close() : openGallery()));
      const bar = $("sheet-table-bar");
      bar?.addEventListener("change", (ev) => {
        const box = ev.target?.closest?.("[data-table-opt]");
        const table = tableAtActive();
        if (box && table) void toggleOption(table, box.dataset.tableOpt, box.checked);
      });
      bar?.addEventListener("click", (ev) => {
        const button = ev.target?.closest?.("[data-table-act]");
        const table = tableAtActive();
        if (!button || !table) return;
        const act = button.dataset.tableAct;
        if (act === "resize") openResize();
        else if (act === "pivot") {
          commitIfEditing();
          sheetDataStore[getActiveSheetName()] = snapshotDomSheetCells();
          host.__CONSORSOFFICE_SHEET_PIVOT__?.openPivotDialogForTable(table);
        } else if (act === "dedupe") {
          commitIfEditing();
          if (allowed(getActiveSheetName())) dedupeUi?.open(table);
        } else if (act === "slicer") {
          commitIfEditing();
          sheetDataStore[getActiveSheetName()] = snapshotDomSheetCells();
          slicerUi?.openInsert(table);
        } else if (act === "to-range") void convertToRange(table);
      });
      const input = $("sheet-table-name");
      input?.addEventListener("keydown", (ev) => {
        const table = tableAtActive();
        if (ev.key === "Enter" && table) {
          ev.preventDefault();
          const to = input.value.trim();
          void renameTable(table, to).then((done) => {
            if (!done) input.value = tableAtActive()?.name ?? "";
            focusAnchor();
          });
        } else if (ev.key === "Escape") {
          ev.preventDefault();
          input.value = table?.name ?? "";
          focusAnchor();
        }
      });
      input?.addEventListener("blur", () => {
        const table = tableAtActive();
        if (!table || input.value.trim() === table.name) return;
        const to = input.value.trim();
        void renameTable(table, to).then((done) => {
          if (!done) input.value = tableAtActive()?.name ?? "";
        });
      });
      totalsMenu = host.__CONSORSOFFICE_CREATE_SHEET_TABLE_TOTALS_MENU__({
        document,
        getSheetName: getActiveSheetName,
        getSelection,
        tableAt: styleApi.tableAt,
        boxOf: layoutApi.tableBox,
        // The cell as the page shows it now (the model is behind a cell that was just edited).
        cellAt: (row, col) => {
          const td = document.querySelector('#pane-sheet td[data-cell="' + refOf(row, col) + '"]');
          return td?.dataset.formula ? { formula: td.dataset.formula } : sheetDataStore[getActiveSheetName()]?.[refOf(row, col)];
        },
        canEdit: () => allowed(getActiveSheetName()),
        pick: setTotalsFunction,
      });
      totalsMenu.bind();
      layoutApi.onChange(["tables", "pivots", "filter", "hiddenRows", "hiddenCols", "outline", "protect"], sync);
      host.__CONSORSOFFICE_SHEET_TABLE_BAR__ = { sync, expandAfter, fillCalculated, afterCellInput, growth };
    }

    function openDedupe() {
      commitIfEditing();
      const name = getActiveSheetName();
      if (!allowed(name)) return false;
      if ((getRanges?.()?.length ?? 1) > 1) { say("여러 선택 영역에서는 실행할 수 없음"); return false; }
      const table = tableAtActive();
      if (table) return Boolean(dedupeUi?.open(table));
      sheetDataStore[name] = snapshotDomSheetCells();
      const box = initialBox(name);
      const map = sheetDataStore[name] || {};
      const ctx = contextOf(name);
      if (ops.straddleConflict(ctx, box, ctx.tables)) {
        say("표와 겹쳐 실행할 수 없음");
        return false;
      }
      if (layoutApi.mergesIn(name, box.r1, box.c1, box.r2, box.c2).length > 0) {
        say("병합된 칸이 있어 실행할 수 없음");
        return false;
      }
      if (box.r2 <= box.r1) {
        say("중복된 값이 없습니다.");
        return false;
      }
      const sort = host.__CONSORSOFFICE_SHEET_SORT_CORE__;
      const hasHeader = sort.detectHeader(map, box, refOf, sort.numberOf);
      return Boolean(dedupeUi?.openRange(box, hasHeader));
    }

    function openTableFormatGallery() {
      commitIfEditing();
      const name = getActiveSheetName();
      if (!allowed(name)) return false;
      const gridEl = $("sheet-tformat-grid");
      const dlg = $("sheet-table-format-dialog");
      if (!gridEl || !dlg) return false;
      const activeTable = tableAtActive();
      const currentStyle = activeTable?.style || "";
      const previewOpts = activeTable
        ? {
            header: activeTable.header !== false,
            totals: activeTable.totals === true,
            rowStripes: activeTable.rowStripes !== false,
            columnStripes: activeTable.columnStripes === true,
            firstColumn: activeTable.firstColumn === true,
            lastColumn: activeTable.lastColumn === true,
          }
        : { header: true, rowStripes: true };
      const groups = [
        ["light", "밝게"],
        ["medium", "보통"],
        ["dark", "어둡게"],
      ];
      const custom = customStyles();
      const boxes = [];
      const makeSwatch = (styleName, def) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "sheet-table-swatch";
        btn.dataset.tableStyle = styleName;
        btn.title = styleName;
        btn.setAttribute("aria-label", styleName);
        btn.setAttribute("aria-pressed", styleName === currentStyle ? "true" : "false");
        btn.classList.toggle("selected", styleName === currentStyle);
        const cells = styleApi.previewCells(styleName, previewOpts, def);
        for (const row of cells || []) {
          for (const look of row) {
            const cell = document.createElement("span");
            cell.className = "sheet-table-sample-cell";
            if (look.fill) cell.style.backgroundColor = "#" + look.fill;
            const shadows = styleApi.shadowsOf(look);
            if (shadows.length > 0) cell.style.boxShadow = shadows.join(", ");
            const bar = document.createElement("span");
            bar.className = "sheet-table-sample-bar";
            const ink = look.color && !(look.color === "000000" && !look.fill)
              ? "#" + look.color
              : look.fill
                ? "#" + styleApi.autoTextColor(look.fill)
                : "var(--color-text)";
            bar.style.backgroundColor = ink;
            cell.appendChild(bar);
            btn.appendChild(cell);
          }
        }
        btn.addEventListener("click", () => {
          closeDialog("sheet-table-format-dialog");
          const cur = tableAtActive();
          if (cur) {
            void setStyle(cur, styleName, def);
          } else {
            openCreate(styleName, def);
          }
        });
        return btn;
      };
      const addGroup = (label, names, defs = {}) => {
        const box = document.createElement("div");
        box.className = "sheet-table-gallery-group";
        const title = document.createElement("div");
        title.className = "sheet-table-gallery-title";
        title.textContent = label;
        box.appendChild(title);
        for (let i = 0; i < names.length; i += 7) {
          const row = document.createElement("div");
          row.className = "sb-hl-palette-row sheet-table-gallery-row";
          for (const sName of names.slice(i, i + 7)) row.appendChild(makeSwatch(sName, defs[sName]));
          box.appendChild(row);
        }
        boxes.push(box);
      };
      for (const [kind, label] of groups) addGroup(label, styleApi.BUILT_IN[kind]);
      const customNames = Object.keys(custom);
      if (customNames.length > 0) addGroup("사용자 지정", customNames, custom);
      gridEl.replaceChildren(...boxes);
      openDialog("sheet-table-format-dialog");
      gridEl.querySelector(".sheet-table-swatch")?.focus?.();
      return true;
    }

    return {
      bind,
      sync,
      expandAfter,
      fillCalculated,
      afterCellInput,
      actions: {
        "table-create": () => Promise.resolve(openCreate()),
        "table-format-gallery": () => Promise.resolve(openTableFormatGallery()),
        "table-resize": () => Promise.resolve(openResize()),
        "dedupe-dialog": () => Promise.resolve(openDedupe()),
      },
    };
  }

  host.__CONSORSOFFICE_CREATE_SHEET_TABLE_UI__ = createSheetTableUi;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
