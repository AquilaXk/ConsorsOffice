(function (host) {
  "use strict";

  // The view commands of the sheet window (PD-208): freezing rows and columns, grouping rows and
  // columns and folding the groups. Each command changes the layout store only, as one undo step
  // that keeps the cells as they are, and redraws the grid.

  const MAX_FREEZE_ROWS = 1000;
  const MAX_FREEZE_COLS = 100;
  const layoutApi = host.__CONSORSOFFICE_SHEET_LAYOUT__;
  const outlineApi = host.__CONSORSOFFICE_SHEET_OUTLINE__;

  const GROUP_ERRORS = {
    level: "묶을 수 있는 수준은 7까지",
    limit: "묶을 수 있는 행·열은 100,000개까지",
    none: "대상 그룹 없음",
    invalid: "선택한 범위가 올바르지 않습니다",
  };

  function createSheetView(deps) {
    const {
      document,
      kit,
      grid,
      getRange,
      getSelection,
      commitIfEditing,
      refreshChrome,
      getActiveSheetName,
      enqueueWorkspaceHistoryOp,
      drainInFlightSheetWork,
      sheetHistory,
    } = deps;

    function say(text) {
      const fb = document.getElementById("status-command-feedback");
      if (fb) fb.textContent = text;
    }

    const currentModule = () => document.getElementById("app")?.dataset?.module ?? "";
    const scope = () => ({ sheet: getActiveSheetName(), module: currentModule() });
    const sameScope = (before) => getActiveSheetName() === before.sheet && (!before.module || !currentModule() || currentModule() === before.module);

    // One undo step over the layout: `change(name)` returns a message to show, or null to leave the
    // sheet as it is. A guard captured when the control was used keeps a switch from applying the step to another sheet.
    function step(change, guard = null) {
      return enqueueWorkspaceHistoryOp(async () => {
        await drainInFlightSheetWork();
        if (guard && !sameScope(guard)) return false;
        commitIfEditing();
        const name = getActiveSheetName();
        const record = sheetHistory.begin({ parts: ["sheetLayout"] });
        const message = change(name);
        if (message === null) return false;
        sheetHistory.commit(record);
        grid.layoutChanged();
        refreshChrome();
        say(message);
        return true;
      });
    }

    // ---- frozen rows and columns -----------------------------------------------------------------
    function freezeTo(rows, cols) {
      if (!Number.isInteger(rows) || !Number.isInteger(cols) || rows < 0 || cols < 0) {
        say("고정할 행·열 없음");
        return Promise.resolve(false);
      }
      if (rows > MAX_FREEZE_ROWS || cols > MAX_FREEZE_COLS) {
        say("고정할 수 있는 행은 " + MAX_FREEZE_ROWS + "개, 열은 " + MAX_FREEZE_COLS + "개까지");
        return Promise.resolve(false);
      }
      if (rows === 0 && cols === 0) {
        say("고정할 행·열 없음");
        return Promise.resolve(false);
      }
      const before = scope();
      return step((name) => {
        // Freeze Panes and Split Panes are mutually exclusive on the same sheet (PD-1142).
        host.__CONSORSOFFICE_SHEET_SPLIT__?.closeForSheet?.(name, { silent: true });
        layoutApi.setFreeze(name, { rows, cols });
        return "틀 고정";
      }, before);
    }

    const unfreeze = () => {
      const before = scope();
      return step((name) => {
        if (!layoutApi.freezeOf(name)) return null;
        layoutApi.setFreeze(name, null);
        return "틀 고정 취소";
      }, before);
    };

    function freezeAtSelection() {
      const rg = getRange();
      return freezeTo(rg.r1 - 1, rg.c1 - 1);
    }

    // Grouping rows or columns changes how they show, so a protected sheet needs 행 서식 or 열 서식 (PD-216).
    // True when the sheet refuses (the status line says so).
    function groupBlocked(axis) {
      const guard = host.__CONSORSOFFICE_SHEET_PROTECT__;
      const name = getActiveSheetName();
      if (!guard || !guard.isOn(name)) return false;
      const flags = axis === "col" ? ["formatColumns"] : axis === "row" ? ["formatRows"] : ["formatRows", "formatColumns"];
      return !flags.every((flag) => guard.guardAction(name, flag));
    }

    // ---- groups -----------------------------------------------------------------------------------
    // The rows or columns of the selection along `axis`.
    function target(axis) {
      const rg = getRange();
      return axis === "row" ? { axis, first: rg.r1, last: rg.r2 } : { axis, first: rg.c1, last: rg.c2 };
    }

    // A selected header names the axis; a range of cells asks which one, in the dialog of the spreadsheet
    // program's 그룹 and 그룹 해제 commands (`행`, `열`). Resolves "row", "col" or null when it is cancelled.
    function axisOfSelection(title) {
      const axis = getSelection().axis;
      // Showing and hiding detail has no question: it works on the rows unless columns are selected.
      if (axis || !title) return Promise.resolve(axis || "row");
      const $ = kit.$;
      if (!$("sheet-group-dialog")) return Promise.resolve("row");
      $("sheet-group-title").textContent = title;
      $("sheet-group-rows").checked = true;
      $("sheet-group-cols").checked = false;
      return kit.modal("sheet-group-dialog", "btn-sheet-group-ok", () => ($("sheet-group-cols").checked ? "col" : "row"), null, () => $("sheet-group-rows").focus());
    }

    // Applies `edit(outline, target)` (`{ outline }` or `{ error }`) to the active sheet's outline, on the axis the
    // selection names or the dialog answers.
    async function editOutline(edit, message, title) {
      // A protected sheet that allows neither rows nor columns to be formatted does not even ask.
      if (title && !getSelection().axis && groupBlocked(null)) return false;
      const before = scope();
      const axis = await axisOfSelection(title);
      if (!axis || groupBlocked(axis) || !sameScope(before)) return false;
      return step((name) => {
        const t = target(axis);
        const result = edit(layoutApi.outlineOf(name) || {}, t);
        if (result.error) {
          say(GROUP_ERRORS[result.error]);
          return null;
        }
        layoutApi.setOutline(name, result.outline);
        return message;
      }, before);
    }

    const group = () => editOutline((o, t) => outlineApi.group(o, t.axis, t.first, t.last), "그룹", "그룹");
    const ungroup = () => editOutline((o, t) => outlineApi.ungroup(o, t.axis, t.first, t.last), "그룹 해제", "그룹 해제");
    const hideDetail = () => editOutline((o, t) => outlineApi.fold(o, t.axis, t.first, t.last, true), "세부 정보 숨기기");
    const showDetail = () => editOutline((o, t) => outlineApi.fold(o, t.axis, t.first, t.last, false), "세부 정보 표시");
    const clearOutline = () => {
      if (groupBlocked(null)) return Promise.resolve(false);
      const before = scope();
      return step((name) => {
        const outline = layoutApi.outlineOf(name);
        if (!outline || !outlineApi.hasGroups(outline)) return null;
        layoutApi.setOutline(name, outlineApi.clear(outline));
        return "윤곽 지우기";
      }, before);
    };

    // The outline bar's buttons: one group, or a level button for a whole axis.
    function toggleGroup(axis, g, fold) {
      if (groupBlocked(axis)) return Promise.resolve(false);
      const before = scope();
      return step((name) => {
        layoutApi.setOutline(name, outlineApi.setFolded(layoutApi.outlineOf(name) || {}, axis, g, fold));
        return fold ? "세부 정보 숨기기" : "세부 정보 표시";
      }, before);
    }

    function showLevel(axis, n) {
      if (groupBlocked(axis) || !Number.isInteger(n) || n < 1 || n > outlineApi.MAX_LEVEL + 1) return Promise.resolve(false);
      const before = scope();
      return step((name) => {
        layoutApi.setOutline(name, outlineApi.showLevel(layoutApi.outlineOf(name) || {}, axis, n));
        return "수준 " + n;
      }, before);
    }

    // The group dialog belongs to the sheet and module it was opened from: a switch closes it without answering.
    function bind() {
      host.__CONSORSOFFICE_ON_MENUS_CLOSED__?.(document, () => {
        const dlg = document.getElementById("sheet-group-dialog");
        if (dlg && (dlg.open === true || dlg.hasAttribute?.("open"))) kit.closeDialog("sheet-group-dialog");
      });
    }

    const ACTIONS = {
      "freeze-first-row": () => freezeTo(1, 0),
      "freeze-first-col": () => freezeTo(0, 1),
      "freeze-selection": freezeAtSelection,
      "freeze-clear": unfreeze,
      group,
      ungroup,
      "hide-detail": hideDetail,
      "show-detail": showDetail,
      "outline-clear": clearOutline,
    };

    return { actions: ACTIONS, toggleGroup, showLevel, bind };
  }

  host.__CONSORSOFFICE_CREATE_SHEET_VIEW__ = createSheetView;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
