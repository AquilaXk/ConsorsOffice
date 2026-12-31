(function (host) {
  "use strict";

  // Pivot table lifecycle and mutation operations (refresh, delete, rename, slicer linking)
  // extracted from `sheet-pivot-ui.js`.

  const rules = host.__CONSORSOFFICE_SHEET_RULES__;
  const model = host.__CONSORSOFFICE_SHEET_PIVOT_MODEL__;

  function refsInBox1(box) {
    const out = [];
    if (!box || box.r2 < box.r1 || box.c2 < box.c1) return out;
    for (let r = box.r1; r <= box.r2; r += 1) {
      for (let c = box.c1; c <= box.c2; c += 1) {
        out.push(rules.refOf(r - 1, c - 1));
      }
    }
    return out;
  }

  function unionRefs(boxA, boxB) {
    const set = new Set(refsInBox1(boxA));
    for (const ref of refsInBox1(boxB)) set.add(ref);
    return [...set];
  }

  function boxesOverlap1(a, b) {
    return a.r2 >= a.r1 && b.r2 >= b.r1 && a.r1 <= b.r2 && a.r2 >= b.r1 && a.c1 <= b.c2 && a.c2 >= b.c1;
  }

  function createSheetPivotOps(ctx) {
    const {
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
    } = ctx;

    function clearCellsInBox(sheet, box1, preserveFormatting = true) {
      const map = sheetDataStore[sheet];
      if (!map || !box1 || box1.r2 < box1.r1) return;
      for (let r = box1.r1; r <= box1.r2; r += 1) {
        for (let c = box1.c1; c <= box1.c2; c += 1) {
          const ref = rules.refOf(r - 1, c - 1);
          const cur = map[ref];
          if (!cur) continue;
          if (preserveFormatting !== false) {
            if (!cur.style && !cur.link) delete map[ref];
            else map[ref] = { ...cur, value: "", formula: "" };
          } else if (cur.link) {
            map[ref] = { link: cur.link, value: "", formula: "" };
          } else {
            delete map[ref];
          }
        }
      }
    }

    function writePivotCellsIntoSheet(sheet, cellsMap, preserveFormatting = true) {
      const map = sheetDataStore[sheet] || (sheetDataStore[sheet] = {});
      for (const [ref, entry] of Object.entries(cellsMap)) {
        const prev = map[ref];
        if (preserveFormatting === false) {
          map[ref] = {
            value: entry.value,
            formula: "",
            ...(prev?.link ? { link: prev.link } : {}),
            ...(entry.style ? { style: { ...entry.style } } : {}),
          };
          continue;
        }
        const style = entry.style ? { ...(prev?.style || {}), ...entry.style } : null;
        map[ref] = prev
          ? { ...prev, ...(style ? { style } : {}), value: entry.value, formula: "" }
          : { value: entry.value, formula: "", ...(style ? { style } : {}) };
      }
    }

    async function repaintActiveSheet() {
      const controller = sheetHistory?.runtime?.getController?.();
      if (controller) {
        const active = getActiveSheetName();
        controller.restoreDomSheetCells(active);
        await controller.recalculateActiveSheetFormulas({ updateFocusedDisplay: true });
        const curRef = sheetHistory?.runtime?.getActiveSheetCellRef?.() || "A1";
        controller.updateSheetSelectionAndAggregates(curRef);
      }
      syncBar();
      host.__CONSORSOFFICE_SHEET_SLICER__?.syncLayer?.();
    }

    function syncPivotLiveSource(working) {
      if (working.sourceTable) {
        const tblHit = findTableAcrossSheets(working.sourceTable, working.sourceSheet);
        if (tblHit) {
          const b = layoutApi.tableBox(tblHit.table);
          const r2 = b.r2 - (tblHit.table.totals === true ? 1 : 0);
          if (r2 >= b.r1) {
            const box = { row0: b.r1 - 1, col0: b.c1 - 1, row1: r2 - 1, col1: b.c2 - 1 };
            working.sourceSheet = tblHit.sheet;
            working.sourceRange = rules.formatRanges([box]);
            working.hasHeader = tblHit.table.header !== false;
            working.fieldNames = extractFieldNames(tblHit.sheet, box, working.hasHeader, tblHit.table);
          }
        }
      } else {
        const box = model.parseSingleBox0(working.sourceRange);
        if (box) {
          working.fieldNames = extractFieldNames(working.sourceSheet, box, working.hasHeader !== false, null);
        }
      }
      const maxCol = working.fieldNames.length;
      if (maxCol > 0) {
        working.valueFields = working.valueFields
          .filter((vf) => vf.col < maxCol)
          .map((vf) => ({ ...vf, name: model.defaultValueFieldName(vf.agg, working.fieldNames[vf.col]) }));
        working.filters = (working.filters || []).filter((f) => f.col < maxCol);
        working.slicers = (working.slicers || [])
          .filter((s) => s.col < maxCol)
          .map((s) => ({ ...s, caption: working.fieldNames[s.col] || s.caption }));
      }
      return working;
    }

    // 대용량 피벗 새로 고침 실행 취소 해제: 켜져 있고 데이터 원본 행 수가 임계값 이상이면 이번 새로 고침의 되돌리기 단계를 남기지 않는다.
    function skipRefreshUndo(plans) {
      const api = host.__CONSORSOFFICE_OFFICE_OPTIONS__;
      if (!api?.sheetDataPivotRefreshUndoDisabled?.()) return false;
      const minRowsK = Number(api.sheetDataPivotRefreshUndoMinRowsK?.());
      if (!Number.isFinite(minRowsK) || minRowsK <= 0) return false;
      const minRows = minRowsK * 1000;
      return plans.some((plan) => model.pivotSourceRowCount(plan.working) >= minRows);
    }

    async function refreshPivotTargets(targets, statusText) {
      if (!targets || targets.length === 0) return false;
      let autoFitCols = [];
      const done = await enqueueWorkspaceHistoryOp(async () => {
        await flushFocusedSheetCellBeforeSwitch();
        const controller = sheetHistory?.runtime?.getController?.();
        if (controller) sheetDataStore[getActiveSheetName()] = controller.snapshotDomSheetCells();
        const protectApi = host.__CONSORSOFFICE_SHEET_PROTECT__;
        const touchedSheets = new Set(targets.map((t) => t.sheet));
        for (const sh of touchedSheets) {
          if (protectApi && !protectApi.guardAction(sh, "pivotTables")) return false;
        }
        const wbPayload = workbookPayload();
        const plans = [];
        for (const t of targets) {
          const held = layoutApi.pivotsOf(t.sheet).find((p) => p.name === t.name);
          if (!held) continue;
          let working = structuredClone(held);
          if (t.mutate) working = t.mutate(working);
          syncPivotLiveSource(working);
          const req = model.buildPivotRequest(wbPayload, working.sourceSheet, working.sourceRange, working);
          let result;
          try {
            result = await sheetStoreHelpers.callSheetAction(req);
          } catch (err) {
            say("피벗 새로 고침 실패: " + (err?.message || err));
            return false;
          }
          if (!result || !Array.isArray(result.rowKeys)) return false;
          const retained = model.applyPivotRetainedItems(result, working);
          const itemCache = model.pivotItemCacheFromResult(retained, working);
          if (itemCache.length > 0) working.itemCache = itemCache;
          else delete working.itemCache;
          model.rememberPivotRowItems(working, itemCache);
          const oldBox = layoutApi.pivotBox(held);
          const built = model.buildPivotSheetCells(
            retained,
            working,
            Math.max(0, oldBox.r1 - 1),
            Math.max(0, oldBox.c1 - 1)
          );
          const newBox = layoutApi.pivotBox({ location: built.location });
          working.location = built.location;
          plans.push({ sheet: t.sheet, oldName: held.name, oldBox, newBox, built, working });
        }
        if (plans.length === 0) return false;
        const activeSheet = getActiveSheetName();
        for (const plan of plans) {
          if (plan.sheet !== activeSheet || plan.working.options?.autoFitColumns !== true) continue;
          const c1 = Math.min(plan.oldBox.c1, plan.newBox.c1);
          const c2 = Math.max(plan.oldBox.c2, plan.newBox.c2);
          for (let c = c1; c <= c2; c += 1) autoFitCols.push(c);
        }
        const blocked = model.refreshBlockedBy(plans, layoutApi);
        if (blocked) {
          say(blocked);
          return false;
        }
        if (plans.some((plan) => model.coversOtherData(plan, sheetDataStore[plan.sheet], rules.refOf))) {
          const replace = await host.__CONSORSOFFICE_DESKTOP_BRIDGE__.confirm("replace-pivot-cells");
          if (!replace) {
            say("피벗 새로 고침 취소");
            return false;
          }
        }

        const bySheet = {};
        for (const plan of plans) {
          const prev = bySheet[plan.sheet] || [];
          bySheet[plan.sheet] = [...new Set([...prev, ...unionRefs(plan.oldBox, plan.newBox)])];
        }
        const skipUndo = skipRefreshUndo(plans);
        const change = sheetHistory.begin({ bySheet, parts: ["sheetLayout", "sheetRowCounts"] });
        const nextPivotsBySheet = new Map();
        for (const sh of touchedSheets) {
          nextPivotsBySheet.set(sh, [...layoutApi.pivotsOf(sh)]);
        }
        for (const plan of plans) {
          const preserveFormatting = plan.working.options?.preserveFormatting !== false;
          clearCellsInBox(plan.sheet, plan.oldBox, preserveFormatting);
          layoutApi.removeMerges?.(plan.sheet, plan.oldBox.r1, plan.oldBox.c1, plan.oldBox.r2, plan.oldBox.c2);
        }
        for (const plan of plans) {
          writePivotCellsIntoSheet(plan.sheet, plan.built.cells, plan.working.options?.preserveFormatting !== false);
          if (plan.built.merges?.length) layoutApi.addMerges?.(plan.sheet, plan.built.merges);
          sheetRowCounts[plan.sheet] = Math.max(sheetRowCounts[plan.sheet] || 12, plan.built.rows);
          const list = nextPivotsBySheet.get(plan.sheet) || [];
          const idx = list.findIndex((p) => p.name === plan.oldName);
          if (idx >= 0) list[idx] = plan.working;
        }
        for (const [sh, list] of nextPivotsBySheet.entries()) {
          layoutApi.setPivots(sh, list);
        }
        const record = sheetHistory.commit(change);
        if (skipUndo) sheetHistory.retract?.(record);
        for (const plan of plans) {
          if (plan.working.name && plan.working.name !== plan.oldName) {
            host.__CONSORSOFFICE_SHEET_PIVOT_CHART__?.onPivotRenamed?.(plan.oldName, plan.working.name);
          }
        }
        await repaintActiveSheet();
        if (statusText) say(statusText);
        return true;
      });
      if (done && autoFitCols.length > 0) {
        const cols = [...new Set(autoFitCols)].sort((a, b) => a - b);
        await sheetHistory?.runtime?.getController?.()?.fitSheetColumns?.(cols);
      }
      return done;
    }

    function refreshPivot(targetPivot) {
      const p = targetPivot || pivotAtActive();
      if (!p) return Promise.resolve(false);
      return refreshPivotTargets([{ sheet: getActiveSheetName(), name: p.name }], "피벗 테이블 새로 고침");
    }

    function refreshAllPivots() {
      const targets = everyPivotEntry().map((e) => ({ sheet: e.sheet, name: e.pivot.name }));
      if (targets.length === 0) return Promise.resolve(false);
      return refreshPivotTargets(targets, "모든 피벗 테이블 새로 고침");
    }

    function refreshOnOpenPivots() {
      const targets = everyPivotEntry()
        .filter((e) => e.pivot.options?.refreshOnOpen !== false)
        .map((e) => ({ sheet: e.sheet, name: e.pivot.name }));
      if (targets.length === 0) return Promise.resolve(false);
      return refreshPivotTargets(targets, "");
    }

    function deletePivot(targetPivot) {
      const p = targetPivot || pivotAtActive();
      if (!p) return Promise.resolve(false);
      const sheet = getActiveSheetName();
      return enqueueWorkspaceHistoryOp(async () => {
        await flushFocusedSheetCellBeforeSwitch();
        if (host.__CONSORSOFFICE_SHEET_PROTECT__?.guardAction(sheet, "pivotTables") === false) return false;
        const controller = sheetHistory?.runtime?.getController?.();
        if (controller) sheetDataStore[sheet] = controller.snapshotDomSheetCells();
        const held = layoutApi.pivotsOf(sheet).find((x) => x.name === p.name);
        if (!held) return false;
        const oldBox = layoutApi.pivotBox(held);
        const change = sheetHistory.begin({
          bySheet: { [sheet]: refsInBox1(oldBox) },
          parts: ["sheetLayout"],
        });
        clearCellsInBox(sheet, oldBox);
        layoutApi.setPivots(
          sheet,
          layoutApi.pivotsOf(sheet).filter((x) => x.name !== held.name)
        );
        host.__CONSORSOFFICE_SHEET_PIVOT_CHART__?.onPivotDeleted?.(held.name);
        sheetHistory.commit(change);
        await repaintActiveSheet();
        say("피벗 테이블 삭제");
        return true;
      });
    }

    function renamePivot(targetPivot, toRaw) {
      const to = String(toRaw || "").trim();
      const sheet = getActiveSheetName();
      if (!targetPivot || to === targetPivot.name) return Promise.resolve(false);
      if (!to) {
        say("피벗 테이블 이름을 입력");
        return Promise.resolve(false);
      }
      if (Array.from(to).length > 255) {
        say("이름은 255자까지");
        return Promise.resolve(false);
      }
      const dup = everyPivotEntry().some((e) => e.pivot !== targetPivot && e.pivot.name.toLowerCase() === to.toLowerCase());
      if (dup) {
        say("이미 있는 이름");
        return Promise.resolve(false);
      }
      return enqueueWorkspaceHistoryOp(async () => {
        await flushFocusedSheetCellBeforeSwitch();
        if (host.__CONSORSOFFICE_SHEET_PROTECT__?.guardAction(sheet, "pivotTables") === false) return false;
        const held = layoutApi.pivotsOf(sheet).find((x) => x.name === targetPivot.name);
        if (!held) return false;
        const change = sheetHistory.begin({ parts: ["sheetLayout"] });
        layoutApi.setPivots(
          sheet,
          layoutApi.pivotsOf(sheet).map((x) => (x === held ? { ...held, name: to } : x))
        );
        host.__CONSORSOFFICE_SHEET_PIVOT_CHART__?.onPivotRenamed?.(held.name, to);
        sheetHistory.commit(change);
        syncBar();
        host.__CONSORSOFFICE_SHEET_SLICER__?.syncLayer?.();
        say("피벗 테이블 이름: " + to);
        return true;
      });
    }

    function mutatePivotLayoutOnly(sheet, pivotName, mutator, statusText) {
      return enqueueWorkspaceHistoryOp(async () => {
        await flushFocusedSheetCellBeforeSwitch();
        if (host.__CONSORSOFFICE_SHEET_PROTECT__?.guardAction(sheet, "pivotTables") === false) return false;
        const held = layoutApi.pivotsOf(sheet).find((x) => x.name === pivotName);
        if (!held) return false;
        const nextPivot = mutator(structuredClone(held));
        if (!nextPivot) return false;
        const change = sheetHistory.begin({ parts: ["sheetLayout"] });
        layoutApi.setPivots(
          sheet,
          layoutApi.pivotsOf(sheet).map((x) => (x.name === pivotName ? nextPivot : x))
        );
        sheetHistory.commit(change);
        syncBar();
        host.__CONSORSOFFICE_SHEET_SLICER__?.syncLayer?.();
        if (statusText) say(statusText);
        return true;
      });
    }

    function insertPivotSlicers(sheet, pivotName, addedSlicers) {
      return mutatePivotLayoutOnly(
        sheet,
        pivotName,
        (held) => ({ ...held, slicers: [...(held.slicers || []), ...addedSlicers] }),
        "슬라이서 삽입"
      );
    }

    function updatePivotSlicerMeta(sheet, pivotName, slicerIdx, patch, statusText) {
      return mutatePivotLayoutOnly(
        sheet,
        pivotName,
        (held) => {
          if (!Array.isArray(held.slicers) || !held.slicers[slicerIdx]) return null;
          const slicers = held.slicers.map((s, idx) => (idx === slicerIdx ? { ...s, ...patch } : s));
          return { ...held, slicers };
        },
        statusText
      );
    }

    function removePivotSlicer(sheet, pivotName, slicerIdx) {
      return mutatePivotLayoutOnly(
        sheet,
        pivotName,
        (held) => {
          if (!Array.isArray(held.slicers) || !held.slicers[slicerIdx]) return null;
          return { ...held, slicers: held.slicers.filter((_, idx) => idx !== slicerIdx) };
        },
        "슬라이서 삭제"
      );
    }

    function applySlicerFilter(sheet, pivotName, fieldCol, criteria) {
      const origin = layoutApi.pivotsOf(sheet).find((p) => p.name === pivotName);
      if (!origin) return Promise.resolve(false);
      const cacheId = origin.cacheId;
      const linked = everyPivotEntry().filter(
        (e) => e.pivot === origin || (Number.isInteger(cacheId) && cacheId > 0 && e.pivot.cacheId === cacheId)
      );
      const applyFilterPatch = (working) => {
        const rest = (working.filters || []).filter((f) => f.col !== fieldCol);
        if (criteria !== null && criteria !== undefined) {
          rest.push({
            col: fieldCol,
            values: [...(criteria.values || [])],
            blank: Boolean(criteria.blank),
          });
        }
        working.filters = rest;
        return working;
      };
      const targets = linked.map((e) => ({
        sheet: e.sheet,
        name: e.pivot.name,
        mutate: applyFilterPatch,
      }));
      return refreshPivotTargets(targets, criteria ? "피벗 슬라이서 필터 적용" : "피벗 슬라이서 필터 해제");
    }

    function updatePivotOptionsMany(entries, patch, statusText) {
      if (!Array.isArray(entries) || entries.length === 0) return Promise.resolve(false);
      const source = patch && typeof patch === "object" ? patch : {};
      const apply = (held) => {
        const next = { ...held };
        if (typeof source.name === "string") next.name = source.name;
        if (source.layout !== undefined) next.layout = model.normalizePivotLayout(source.layout);
        if (source.options !== undefined) next.options = model.compactPivotOptions(source.options);
        return next;
      };
      const targets = entries
        .filter((entry) => entry && typeof entry.sheet === "string" && typeof entry.name === "string")
        .map((entry) => ({ sheet: entry.sheet, name: entry.name, mutate: apply }));
      if (targets.length === 0) return Promise.resolve(false);
      return refreshPivotTargets(targets, statusText || "피벗 테이블 옵션");
    }

    function updatePivotOptions(sheet, pivotName, patch, statusText) {
      return updatePivotOptionsMany([{ sheet, name: pivotName }], patch, statusText);
    }

    function togglePivotGroup(sheet, pivotName, key, expanded) {
      return refreshPivotTargets(
        [
          {
            sheet,
            name: pivotName,
            mutate: (held) => {
              const set = new Set(Array.isArray(held.collapsed) ? held.collapsed : []);
              if (expanded) set.delete(key);
              else set.add(key);
              const collapsed = model.normalizePivotCollapsed([...set]);
              const next = { ...held };
              if (collapsed.length > 0) next.collapsed = collapsed;
              else delete next.collapsed;
              return next;
            },
          },
        ],
        ""
      );
    }

    return {
      clearCellsInBox,
      writePivotCellsIntoSheet,
      repaintActiveSheet,
      refreshPivot,
      refreshAllPivots,
      refreshOnOpenPivots,
      deletePivot,
      renamePivot,
      updatePivotOptions,
      updatePivotOptionsMany,
      togglePivotGroup,
      insertPivotSlicers,
      updatePivotSlicerMeta,
      removePivotSlicer,
      applySlicerFilter,
    };
  }

  host.__CONSORSOFFICE_SHEET_PIVOT_OPS__ = {
    refsInBox1,
    unionRefs,
    boxesOverlap1,
    createSheetPivotOps,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
