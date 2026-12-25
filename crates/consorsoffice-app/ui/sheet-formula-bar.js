(function (host) {
  "use strict";

  // The entry of the formula bar: its text is parsed into the active cell, the sheets are calculated by the engine with that cell
  // changed (`prepareFormulaBarEvaluation`), and the answer replaces the live model in one undo step (`commitPreparedFormulaBarEvaluation`).
  const cellTypeApi = host.__CONSORSOFFICE_SHEET_CELL_TYPE__;

  function inferAutoSumFormulaForCell(cellRef, sheetMap, isFormulaStr) {
    const m = /^([A-Z]+)(\d+)$/.exec(String(cellRef || "A1").toUpperCase());
    const col = m ? m[1] : "B";
    const row = m ? Number(m[2]) : 7;
    const isNum = (e) => Boolean(e && !isFormulaStr(e.formula || "") && String(e.value ?? "").trim() !== "" && Number.isFinite(Number(e.value)));
    if (row >= 3) {
      const startRow = isNum(sheetMap?.[col + "1"]) ? 1 : 2;
      let lastPlainRow = row - 1;
      for (let r = row - 1; r >= startRow; r -= 1) {
        const entry = sheetMap?.[col + r];
        if (entry && !isFormulaStr(entry.formula || "") && entry.value !== "") {
          lastPlainRow = r;
          break;
        }
      }
      return "=SUM(" + col + startRow + ":" + col + Math.max(startRow, lastPlainRow) + ")";
    }
    if (row === 2 && isNum(sheetMap?.[col + "1"])) {
      const gu = host.__CONSORSOFFICE_SHEET_GRID_UTILS__;
      const prev =
        gu?.colIndex && gu?.colName && gu.colIndex(col) > 1
          ? gu.colName(gu.colIndex(col) - 1)
          : col.length === 1 && col > "A"
            ? String.fromCharCode(col.charCodeAt(0) - 1)
            : "";
      if (!prev || !isNum(sheetMap?.[prev + "2"])) return "=SUM(" + col + "1:" + col + "1)";
    }
    return "=SUM(B" + row + ":E" + row + ")";
  }

  // `autoLink` is asked when it is used: the controller makes the structure part after this one.
  function createFormulaBar({
    document, sheetDataStore, sheetHistory, gridUtils, isFormulaStr, computeEvaluatedSheetStore, getActiveSheetName, getActiveSheetCellRef,
    snapshotDomSheetCells, trackSheetAsyncWork, getSnapshotEpoch, replaceLiveSheetDataStore, restoreDomSheetCells,
    refreshFocusedSheetCellPendingSnapshot, announceCircularReference, updateSheetSelectionAndAggregates, drainInFlightSheetWork,
    enqueueWorkspaceHistoryOp, autoLink,
  }) {
    // The formula bar writes its text into the active cell, so a locked cell of a protected sheet refuses it
    // (PD-216) and the bar shows the cell again.
    function formulaBarBlocked() {
      const ref = getActiveSheetCellRef() || "A1";
      const sheet = getActiveSheetName();
      const spill = host.__CONSORSOFFICE_SHEET_SPILL__;
      if (spill?.isChild(sheetDataStore[sheet]?.[ref])) {
        const fb = document.getElementById("status-command-feedback");
        if (fb) fb.textContent = "배열 수식 결과 셀은 바꿀 수 없습니다.";
        updateSheetSelectionAndAggregates(ref);
        return true;
      }
      const guard = host.__CONSORSOFFICE_SHEET_PROTECT__;
      const at = gridUtils.parseRef(ref);
      if (!guard || !at || guard.cellEditable(sheet, at.row, at.col, sheetDataStore[sheet]?.[ref]?.style)) return false;
      guard.alertBlocked();
      updateSheetSelectionAndAggregates(ref);
      return true;
    }

    async function prepareFormulaBarEvaluation(options = {}) {
      if (formulaBarBlocked()) return null;
      const input = document.getElementById("formula-input");
      const out = document.getElementById("sheet-eval-result");
      if (!input || !out) return null;
      const epoch = getSnapshotEpoch();
      const targetSheet = getActiveSheetName();
      const targetCellRef = getActiveSheetCellRef();
      sheetDataStore[targetSheet] = snapshotDomSheetCells();
      const candidateSheets = gridUtils.cloneSheetStore(sheetDataStore);
      if (!candidateSheets[targetSheet]) candidateSheets[targetSheet] = {};
      const prevCell = candidateSheets[targetSheet][targetCellRef];
      const prevRaw = cellTypeApi.editableRaw(prevCell?.value || "", prevCell?.formula || "", prevCell?.t, prevCell?.style?.numFmt).trim();
      let rawFormula = input.value.trim();
      const targetAt = gridUtils.parseRef(targetCellRef);
      const dtFormula = !prevCell?.formula && targetAt
        ? host.__CONSORSOFFICE_SHEET_DATA_TABLE__?.tableFormulaAt?.(targetSheet, targetAt.row, targetAt.col) || ""
        : "";
      if (dtFormula && rawFormula === dtFormula) rawFormula = prevRaw;
      if (options.autoSum && rawFormula === prevRaw && !isFormulaStr(rawFormula) && !rawFormula.startsWith("'")) {
        rawFormula = inferAutoSumFormulaForCell(targetCellRef, candidateSheets[targetSheet], isFormulaStr);
        input.value = rawFormula;
      }
      const parsed = cellTypeApi.parseTypedInput(rawFormula, prevCell?.style?.numFmt);
      const nextCell = { value: parsed.value, formula: parsed.formula };
      if (parsed.t) nextCell.t = parsed.t;
      if (prevCell?.style) nextCell.style = prevCell.style;
      if (prevCell?.link) nextCell.link = prevCell.link;
      if (!nextCell.formula && prevCell?.ph && prevCell.ph.b === nextCell.value) nextCell.ph = prevCell.ph;
      candidateSheets[targetSheet][targetCellRef] = nextCell;
      const prevValues = new Map();
      const calcApi = host.__CONSORSOFFICE_SHEET_CALC_OPTIONS__;
      if (calcApi?.isManual?.() === true) {
        for (const [sh, map] of Object.entries(sheetDataStore || {})) {
          for (const [ref, entry] of Object.entries(map || {})) {
            if (entry && isFormulaStr(entry.formula || "")) prevValues.set(sh + "!" + ref, entry.value ?? "");
          }
        }
      }
      const evaluated = await trackSheetAsyncWork(
        computeEvaluatedSheetStore(candidateSheets, targetSheet, { sheet: targetSheet, cell: targetCellRef })
      );
      if (calcApi?.isManual?.() === true) {
        const allowEdited = isFormulaStr(nextCell.formula || "");
        for (const [key, prevVal] of prevValues) {
          const bang = key.indexOf("!");
          const sh = key.slice(0, bang), ref = key.slice(bang + 1);
          if (allowEdited && sh === targetSheet && ref === targetCellRef) continue;
          const entry = evaluated.sheets[sh]?.[ref];
          if (entry && isFormulaStr(entry.formula || "")) entry.value = prevVal;
        }
      }
      const textChanged = parsed.editable.trim() !== prevRaw;
      return { epoch, targetSheet, targetCellRef, evaluated, textChanged };
    }

    function commitPreparedFormulaBarEvaluation(prep, change = null) {
      if (prep?.epoch !== getSnapshotEpoch()) return false;
      const out = document.getElementById("sheet-eval-result");
      if (change) sheetHistory.commit(change, { compact: false });
      replaceLiveSheetDataStore(prep.evaluated.sheets);
      restoreDomSheetCells(getActiveSheetName());
      refreshFocusedSheetCellPendingSnapshot();
      announceCircularReference(prep.evaluated.circular);
      const calcApi = host.__CONSORSOFFICE_SHEET_CALC_OPTIONS__;
      if (calcApi?.isManual?.() === true) {
        const anyFormula = Object.values(prep.evaluated.sheets || {}).some((m) =>
          Object.values(m || {}).some((e) => e && isFormulaStr(e.formula || ""))
        );
        if (anyFormula) calcApi.markPending(document);
      } else {
        calcApi?.clearPending(document);
      }
      if (out && getActiveSheetName() === prep.targetSheet) {
        out.textContent = "결과 (" + prep.targetCellRef + "): " + prep.evaluated.extraValue;
        updateSheetSelectionAndAggregates(getActiveSheetCellRef() || prep.targetCellRef);
      }
      void host.__CONSORSOFFICE_SHEET_DATA_TABLE__?.autoRecalculate?.();
      return true;
    }

    function evaluateActiveSheetFormulaBar(recordUndo) {
      const drainThenRun = async () => {
        await drainInFlightSheetWork();
        const change = recordUndo ? sheetHistory.begin({ refs: [getActiveSheetCellRef()] }) : null;
        const prep = await prepareFormulaBarEvaluation();
        const committed = commitPreparedFormulaBarEvaluation(prep, change);
        if (recordUndo && committed && prep.textChanged) autoLink(prep.targetSheet, prep.targetCellRef, false);
      };
      if (recordUndo) {
        return enqueueWorkspaceHistoryOp(drainThenRun);
      }
      return drainThenRun();
    }

    return { prepareFormulaBarEvaluation, commitPreparedFormulaBarEvaluation, evaluateActiveSheetFormulaBar };
  }

  host.__CONSORSOFFICE_CREATE_SHEET_FORMULA_BAR__ = createFormulaBar;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
