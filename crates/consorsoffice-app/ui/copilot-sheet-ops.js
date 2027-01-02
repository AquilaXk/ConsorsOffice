// 시트(SHEET) 코파일럿 확장 연산(표·피벗 테이블·조건부 서식·정렬/필터·행열 구조/틀 고정·메모),
// 전송 시점 선택 고정(FrozenSelection), 온디맨드 읽기 도구, 지문(미커밋 DOM 편집 감지 포함) 및 수식 오류 점검 (PD-360).

(function (host) {
  "use strict";

  const MAX_RANGE_CELLS = 4096;
  const MAX_VECTOR_JS_CELLS = 50000;
  const MAX_SYNC_HYDRATION_CELLS = 2048;
  const MAX_VIEWPORT_READ_CELLS = 4096;
  const MAX_SESSION_MIRROR_CELLS = 16384;
  const COMPARE_INLINE_MAX_CELLS = 1024;
  const JS_VECTOR_CHUNK_ROWS = 4096;
  const MAX_FILTER_ROWS = 200000;
  const MAX_FILTER_QUERY_CHARS = 253;
  const MAX_READ_TOOL_CELLS = 512;
  const escapeFilterWildcard = (text) => text.replace(/[~*?]/g, "~$&");
  const MAX_FIND_MATCHES = 64;
  const KO_COLLATOR = new Intl.Collator("ko");
  const FORMULA_ERROR_CODES = new Set([
    "#REF!", "#NAME?", "#VALUE!", "#CYCLE!", "#DIV/0!", "#N/A", "#NUM!", "#NULL!", "#SPILL!",
  ]);

  const compareCoordEntries = (a, b) => a.row - b.row || a.col - b.col;
  const formatSelectionA1 = (rg, colName) => (
    !rg || !Number.isInteger(rg.r1) || !Number.isInteger(rg.c1)
      ? "A1"
      : colName(rg.c1) + rg.r1 + (rg.r1 === rg.r2 && rg.c1 === rg.c2 ? "" : ":" + colName(rg.c2) + rg.r2)
  );

  function normalizeBoundsBox1(bounds) {
    if (!bounds || typeof bounds !== "object") return null;
    if (Number.isInteger(bounds.r1) && Number.isInteger(bounds.c1)) {
      const r2 = Number.isInteger(bounds.r2) ? bounds.r2 : bounds.r1;
      const c2 = Number.isInteger(bounds.c2) ? bounds.c2 : bounds.c1;
      return {
        r1: Math.min(bounds.r1, r2),
        c1: Math.min(bounds.c1, c2),
        r2: Math.max(bounds.r1, r2),
        c2: Math.max(bounds.c1, c2),
      };
    }
    if (Number.isInteger(bounds.row0) && Number.isInteger(bounds.col0)) {
      const r1 = bounds.row0 + 1;
      const c1 = bounds.col0 + 1;
      const r2 = (Number.isInteger(bounds.row1) ? bounds.row1 : bounds.row0) + 1;
      const c2 = (Number.isInteger(bounds.col1) ? bounds.col1 : bounds.col0) + 1;
      return {
        r1: Math.min(r1, r2),
        c1: Math.min(c1, c2),
        r2: Math.max(r1, r2),
        c2: Math.max(c1, c2),
      };
    }
    if (typeof bounds.range === "string" && bounds.range.trim()) {
      return parseRangeBox1(bounds.range);
    }
    return null;
  }

  function parseRangeBox1(rawRange) {
    const names = host.__CONSORSOFFICE_SHEET_NAMES__;
    const { parseRef } = host.__CONSORSOFFICE_SHEET_REFS__;
    const cleaned = String(rawRange || "").trim().toUpperCase().replace(/^[^!]+!/, "");
    if (!cleaned) return null;
    const rg = names?.parseAddress?.(cleaned);
    if (rg && Number.isInteger(rg.r1) && Number.isInteger(rg.c1)) {
      return {
        r1: Math.min(rg.r1, rg.r2),
        c1: Math.min(rg.c1, rg.c2),
        r2: Math.max(rg.r1, rg.r2),
        c2: Math.max(rg.c1, rg.c2),
      };
    }
    const single = parseRef(cleaned);
    if (!single) return null;
    return { r1: single.row, c1: single.col, r2: single.row, c2: single.col };
  }

  function freezeSelection(sheetName, sheetController) {
    const { colName } = host.__CONSORSOFFICE_SHEET_REFS__;
    const rg = sheetController?.getSelectionRange?.();
    if (!rg || !Number.isInteger(rg.r1) || !Number.isInteger(rg.c1)) {
      return Object.freeze({ sheet: sheetName, range: "A1", r1: 1, c1: 1, r2: 1, c2: 1 });
    }
    const box = {
      r1: Math.min(rg.r1, rg.r2),
      c1: Math.min(rg.c1, rg.c2),
      r2: Math.max(rg.r1, rg.r2),
      c2: Math.max(rg.c1, rg.c2),
    };
    return Object.freeze({
      sheet: sheetName,
      range: formatSelectionA1(box, colName),
      ...box,
    });
  }

  function cellValueKindForPivot(entry) {
    if (!entry) return { kind: "empty", display: "" };
    const rawVal = String(entry.value ?? "");
    const rawFormula = String(entry.formula ?? "");
    if (rawVal === "" && rawFormula === "") return { kind: "empty", display: "" };
    if (FORMULA_ERROR_CODES.has(rawVal.trim().toUpperCase())) {
      return { kind: "error", display: rawVal.trim() };
    }
    if (entry.t === "b" || rawVal === "TRUE" || rawVal === "FALSE") {
      return { kind: "bool", text: rawVal.toUpperCase(), display: rawVal.toUpperCase() };
    }
    const num = Number(rawVal);
    if (entry.t !== "s" && rawVal.trim() !== "" && Number.isFinite(num)) {
      return { kind: "number", num, display: rawVal };
    }
    return { kind: "text", text: rawVal, display: rawVal };
  }

  function executeSheetTable(op, sheetName, sheetDataStore, sheetRowCounts, locations, options = {}) {
    const guard = host.__CONSORSOFFICE_SHEET_PROTECT__;
    if (guard?.isOn(sheetName)) throw new Error("보호된 시트에서는 표를 편집할 수 없습니다.");
    const layout = host.__CONSORSOFFICE_SHEET_LAYOUT__;
    const tableOps = host.__CONSORSOFFICE_SHEET_TABLE_OPS__;
    const tableBake = host.__CONSORSOFFICE_SHEET_TABLE_BAKE__;
    const { colName, refOf } = host.__CONSORSOFFICE_SHEET_REFS__;
    if (!layout || !tableOps) throw new Error("표 모듈을 사용할 수 없습니다.");

    const map = sheetDataStore[sheetName] || (sheetDataStore[sheetName] = Object.create(null));
    const existing = layout.tablesOf(sheetName).map((t) => structuredClone(t));
    const action = String(op.action || "create").trim();

    if (action === "create") {
      const box = parseRangeBox1(op.range);
      if (!box) throw new Error("유효하지 않은 표 범위입니다: " + String(op.range || ""));
      if ((box.r2 - box.r1 + 1) * (box.c2 - box.c1 + 1) > MAX_RANGE_CELLS) {
        throw new Error("표 범위가 허용 한도를 초과했습니다.");
      }
      const takenNames = Object.keys(sheetDataStore).flatMap((s) => layout.tablesOf(s).map((t) => t.name));
      const ctx = {
        tables: existing,
        merges: layout.mergesIn(sheetName, 1, 1, 1048576, 16384),
        filter: layout.filterOf(sheetName),
        boxOf: (t) => layout.tableBox(t),
        cellAt: (r, c) => map[refOf(r, c)] || null,
      };
      const plan = tableOps.planCreate({
        box,
        header: true,
        name: op.tableName || tableOps.defaultName(takenNames),
        ctx,
        totalTables: takenNames.length,
        takenNames,
      });
      if (plan.error) throw new Error(plan.error);
      if (op.style) plan.table.style = String(op.style);
      for (const hw of plan.headerWrites || []) {
        const ref = refOf(hw.row, hw.col);
        map[ref] = { ...(map[ref] || {}), value: hw.text, formula: "" };
      }
      let boxAfter = layout.tableBox(plan.table);
      if (op.totalRow === true && !plan.table.totals) {
        const totRow = boxAfter.r2 + 1;
        plan.table.range = formatSelectionA1({ r1: boxAfter.r1, c1: boxAfter.c1, r2: totRow, c2: boxAfter.c2 }, colName);
        plan.table.totals = true;
        const firstRef = refOf(totRow, boxAfter.c1);
        if (!map[firstRef]?.value && !map[firstRef]?.formula) {
          map[firstRef] = { value: "합계", formula: "" };
        }
        if (boxAfter.c2 > boxAfter.c1) {
          const lastCol = colName(boxAfter.c2);
          const sumRef = refOf(totRow, boxAfter.c2);
          map[sumRef] = { value: "", formula: `=SUBTOTAL(109,${lastCol}${boxAfter.r1 + 1}:${lastCol}${boxAfter.r2})` };
        }
        boxAfter = layout.tableBox(plan.table);
      } else if (typeof op.totalRow === "boolean") {
        plan.table.totals = op.totalRow;
      }
      if (boxAfter.r2 > (sheetRowCounts[sheetName] || 12)) sheetRowCounts[sheetName] = boxAfter.r2;
      if (!options.dryRun) layout.setTables(sheetName, [...existing, plan.table]);
      locations.push({ module: "SHEET", label: plan.table.name, sheet: sheetName, range: plan.table.range });
      return;
    }

    // The name picks the table, else the range does; one that was asked for and is not there fails and is never
    // swapped for another table. An operation with neither acts on the sheet's first table.
    const named = op.tableName ? String(op.tableName).toLowerCase() : "";
    const ranged = op.range ? String(op.range).toUpperCase() : "";
    const idx = named
      ? existing.findIndex((t) => t.name.toLowerCase() === named)
      : ranged
        ? existing.findIndex((t) => t.range.toUpperCase() === ranged)
        : (existing.length > 0 ? 0 : -1);
    if (idx < 0) {
      throw new Error("대상 시트 표를 찾을 수 없습니다" + (named || ranged ? ": " + String(op.tableName || op.range) : "."));
    }
    const target = existing[idx];

    if (action === "style" && op.style) {
      target.style = String(op.style);
      if (!options.dryRun) layout.setTables(sheetName, existing);
    } else if (action === "total_row") {
      const nextTotals = typeof op.totalRow === "boolean" ? op.totalRow : !target.totals;
      const b = layout.tableBox(target);
      if (nextTotals && !target.totals) {
        const totRow = b.r2 + 1;
        target.range = formatSelectionA1({ r1: b.r1, c1: b.c1, r2: totRow, c2: b.c2 }, colName);
        target.totals = true;
        const firstRef = refOf(totRow, b.c1);
        if (!map[firstRef]?.value && !map[firstRef]?.formula) {
          map[firstRef] = { value: "합계", formula: "" };
        }
        if (b.c2 > b.c1) {
          const lastCol = colName(b.c2);
          const sumRef = refOf(totRow, b.c2);
          map[sumRef] = { value: "", formula: `=SUBTOTAL(109,${lastCol}${b.r1 + 1}:${lastCol}${b.r2})` };
        }
        if (totRow > (sheetRowCounts[sheetName] || 12)) sheetRowCounts[sheetName] = totRow;
      } else if (!nextTotals && target.totals && b.r2 > b.r1 + 1) {
        for (let c = b.c1; c <= b.c2; c += 1) delete map[refOf(b.r2, c)];
        target.range = formatSelectionA1({ r1: b.r1, c1: b.c1, r2: b.r2 - 1, c2: b.c2 }, colName);
        target.totals = false;
      }
      if (!options.dryRun) layout.setTables(sheetName, existing);
    } else if (action === "to_range") {
      if (tableBake?.plan && tableBake?.apply) {
        const baked = tableBake.plan(target, layout.tableBox(target), (r, c) => map[refOf(r, c)]);
        if (!baked.error) tableBake.apply(baked, map, refOf);
      }
      existing.splice(idx, 1);
      if (!options.dryRun) layout.setTables(sheetName, existing);
    }
    locations.push({ module: "SHEET", label: target.name, sheet: sheetName, range: target.range });
  }

  function executeSheetPivot(op, sheetName, sheetDataStore, sheetRowCounts, locations) {
    const pivotModel = host.__CONSORSOFFICE_SHEET_PIVOT_MODEL__;
    const layout = host.__CONSORSOFFICE_SHEET_LAYOUT__;
    const guard = host.__CONSORSOFFICE_SHEET_PROTECT__;
    const { colName, refOf } = host.__CONSORSOFFICE_SHEET_REFS__;
    if (!pivotModel || !layout) throw new Error("피벗 테이블 모듈을 사용할 수 없습니다.");

    const srcBox = parseRangeBox1(op.sourceRange);
    if (!srcBox || srcBox.r2 <= srcBox.r1) {
      throw new Error("유효한 피벗 데이터 원본 범위(머리글 포함 2행 이상)가 필요합니다.");
    }
    const srcMap = sheetDataStore[sheetName] || {};
    const headers = [];
    for (let c = srcBox.c1; c <= srcBox.c2; c += 1) {
      headers.push(String(srcMap[refOf(srcBox.r1, c)]?.value ?? "").trim());
    }
    const resolveColOffset = (fieldSpec, fallbackIdx) => {
      if (fieldSpec === undefined || fieldSpec === null || fieldSpec === "") return fallbackIdx;
      const cleaned = String(fieldSpec).trim();
      const idxByName = headers.findIndex((h) => h.toLowerCase() === cleaned.toLowerCase());
      if (idxByName >= 0) return idxByName;
      const asNum = Number(cleaned);
      if (Number.isInteger(asNum) && asNum >= 0 && asNum < headers.length) return asNum;
      return fallbackIdx;
    };

    const rawRowSpecs = Array.isArray(op.rowFields) ? op.rowFields : (op.rowField ? [op.rowField] : []);
    const rowCols = rawRowSpecs
      .map((f) => resolveColOffset(f, -1))
      .filter((i) => i >= 0);
    if (rowCols.length === 0) rowCols.push(0);
    const rawColSpecs = Array.isArray(op.colFields) ? op.colFields : (op.colField ? [op.colField] : []);
    const colCols = rawColSpecs
      .map((f) => resolveColOffset(f, -1))
      .filter((i) => i >= 0 && !rowCols.includes(i));
    const valCol = resolveColOffset(op.valueField, Math.min(headers.length - 1, Math.max(0, headers.length - 1)));
    const agg = String(op.agg || "sum").toLowerCase();

    const destSheet = String(op.destSheet || sheetName).trim() || sheetName;
    if (!Object.hasOwn(sheetDataStore, destSheet)) {
      if (destSheet !== sheetName) throw new Error("대상 시트가 존재하지 않습니다: " + destSheet);
      sheetDataStore[destSheet] = Object.create(null);
    }
    if (guard?.isOn(destSheet)) throw new Error("보호된 시트에는 피벗 테이블을 배치할 수 없습니다.");

    let destCoord = op.destCell ? parseRangeBox1(op.destCell) : null;
    if (!destCoord) {
      const autoCol = destSheet === sheetName ? srcBox.c2 + 2 : 1;
      destCoord = { r1: 1, c1: autoCol, r2: 1, c2: autoCol };
    }

    const srcA1 = formatSelectionA1(srcBox, colName);
    const docSpec = {
      range: srcA1,
      header: true,
      rowFields: rowCols,
      colFields: colCols,
      valueFields: [{
        col: valCol,
        agg,
        name: pivotModel.defaultValueFieldName(agg, headers[valCol] || colName(srcBox.c1 + valCol)),
      }],
    };
    const computed = pivotModel.computePivotWithReader(docSpec, (r0, c0) =>
      cellValueKindForPivot(srcMap[refOf(r0 + 1, c0 + 1)]),
    );
    const destRow0 = destCoord.r1 - 1;
    const destCol0 = destCoord.c1 - 1;
    const built = pivotModel.buildPivotSheetCells(computed, destRow0, destCol0, (r0, c0) => refOf(r0 + 1, c0 + 1));

    const dstMap = sheetDataStore[destSheet];
    for (const [ref, cell] of Object.entries(built.cells || {})) {
      dstMap[ref] = { value: String(cell.value ?? ""), formula: "", ...(cell.style ? { style: cell.style } : {}) };
    }
    const endRow = destCoord.r1 + Math.max(1, (computed.grid?.length || 1)) - 1;
    const endCol = destCoord.c1 + Math.max(1, (computed.grid?.[0]?.length || 1)) - 1;
    if (endRow > (sheetRowCounts[destSheet] || 12)) sheetRowCounts[destSheet] = endRow;

    const allPivots = Object.keys(sheetDataStore).flatMap((s) => layout.pivotsOf(s));
    const pivotName = pivotModel.uniquePivotName(allPivots);
    const destRange = formatSelectionA1({ r1: destCoord.r1, c1: destCoord.c1, r2: endRow, c2: endCol }, colName);
    const pivotRecord = {
      name: pivotName,
      cacheId: pivotModel.resolveCacheId(allPivots, sheetName, srcA1),
      sourceSheet: sheetName,
      sourceRange: srcA1,
      location: destRange,
      rowFields: rowCols,
      colFields: colCols,
      filterFields: [],
      dataFields: docSpec.valueFields,
    };
    layout.setPivots(destSheet, [...layout.pivotsOf(destSheet), pivotRecord]);
    locations.push({ module: "SHEET", label: pivotName, sheet: destSheet, range: destRange });
  }

  function executeSheetCondFormat(op, sheetName, locations) {
    const guard = host.__CONSORSOFFICE_SHEET_PROTECT__;
    if (guard?.isOn(sheetName)) throw new Error("보호된 시트에서는 조건부 서식을 변경할 수 없습니다.");
    const sheetRules = host.__CONSORSOFFICE_SHEET_RULES__;
    const presets = host.__CONSORSOFFICE_SHEET_CF_PRESETS__;
    const look = host.__CONSORSOFFICE_SHEET_LOOK__;
    const { colName } = host.__CONSORSOFFICE_SHEET_REFS__;
    if (!sheetRules) throw new Error("조건부 서식 모듈을 사용할 수 없습니다.");

    const box = parseRangeBox1(op.range);
    if (!box) throw new Error("유효하지 않은 조건부 서식 범위입니다: " + String(op.range || ""));
    const rangeStr = formatSelectionA1(box, colName);
    const bg = op.fill ? (look?.normalizeColor?.(op.fill) ? "#" + look.normalizeColor(op.fill).replace(/^#/, "") : String(op.fill)) : "#ffc7ce";
    const fg = op.color ? (look?.normalizeColor?.(op.color) ? "#" + look.normalizeColor(op.color).replace(/^#/, "") : String(op.color)) : "#9c0006";

    let rule;
    const preset = String(op.preset || op.ruleType || "cellIs").trim();
    const val1 = op.value1 ?? op.formula1 ?? op.value;
    const val2 = op.value2 ?? op.formula2;
    if (preset === "dataBar" && presets?.barRule) {
      rule = presets.barRule(rangeStr, { pos: op.fill || "#638ec6", gradient: true });
    } else if (preset === "colorScale" && presets?.scaleRule) {
      rule = presets.scaleRule(rangeStr, presets.SCALES?.[0] || { colors: ["#63be7b", "#ffeb84", "#f8696b"] });
    } else if (preset === "iconSet" && presets?.iconRule) {
      rule = presets.iconRule(rangeStr, presets.ICONS?.[0] || "3TrafficLights1");
    } else if (preset === "textContains" || preset === "containsText") {
      rule = { r: rangeStr, t: "text", op: "contains", text: String(val1 ?? ""), bg, fg, stop: false, fl: 0 };
    } else if (preset === "top10") {
      const n = Math.max(1, Math.min(1000, Number.parseInt(String(val1 || "10"), 10) || 10));
      rule = { r: rangeStr, t: "top", n, percent: false, bottom: false, bg, fg, stop: false, fl: 0 };
    } else if (preset === "aboveAverage" || preset === "belowAverage") {
      rule = { r: rangeStr, t: "average", above: preset !== "belowAverage" && op.operator !== "below", equal: false, std: 0, bg, fg, stop: false, fl: 0 };
    } else if (preset === "duplicateValues") {
      rule = { r: rangeStr, t: "dup", unique: false, bg, fg, stop: false, fl: 0 };
    } else if (preset === "expression") {
      rule = { r: rangeStr, t: "expr", f: String(val1 || "=TRUE"), bg, fg, stop: false, fl: 0 };
    } else {
      const cellOp = ["greaterThan", "lessThan", "between", "equal"].includes(preset)
        ? preset
        : String(op.operator || "greaterThan");
      rule = {
        r: rangeStr,
        t: "cellIs",
        op: cellOp,
        a: String(val1 ?? "0"),
        b: String(val2 ?? ""),
        bg,
        fg,
        stop: false,
        fl: 0,
      };
    }

    const cur = sheetRules.get(sheetName);
    sheetRules.set(sheetName, { cf: [...(cur.cf || []), rule], dv: cur.dv || [] });
    locations.push({ module: "SHEET", label: "조건부 서식 " + rangeStr, sheet: sheetName, range: rangeStr });
  }

  function executeSheetSortFilter(op, sheetName, sheetDataStore, locations) {
    const guard = host.__CONSORSOFFICE_SHEET_PROTECT__;
    const layout = host.__CONSORSOFFICE_SHEET_LAYOUT__;
    const { colName, refOf } = host.__CONSORSOFFICE_SHEET_REFS__;
    const action = String(op.action || "").trim();
    const box = parseRangeBox1(op.range);
    if (!box) throw new Error("유효하지 않은 정렬/필터 범위입니다: " + String(op.range || ""));
    const rangeStr = formatSelectionA1(box, colName);

    if (action === "clear_filter") {
      layout?.setFilter?.(sheetName, null);
      locations.push({ module: "SHEET", label: "필터 해제", sheet: sheetName, range: rangeStr });
      return;
    }

    const map = sheetDataStore[sheetName] || (sheetDataStore[sheetName] = Object.create(null));
    const colOffset = Math.max(0, Math.min(box.c2 - box.c1, Number(op.colOffset) || 0));
    const targetCol = box.c1 + colOffset;

    if (action === "filter") {
      if (guard?.isOn(sheetName) && !guard.guardAction?.(sheetName, "autoFilter")) {
        throw new Error("보호된 시트에서는 자동 필터를 사용할 수 없습니다.");
      }
      if (box.r2 - box.r1 + 1 > MAX_FILTER_ROWS) {
        throw new Error("필터 범위 행 개수가 허용 한도(200,000행)를 초과했습니다.");
      }
      const hiddenRuns = [];
      const rawQuery = String(op.query ?? "").trim();
      const escapedQuery = escapeFilterWildcard(rawQuery);
      if (Array.from(escapedQuery).length > MAX_FILTER_QUERY_CHARS) {
        throw new Error("필터 검색어는 253자 이하만 지원합니다.");
      }
      const query = rawQuery.toLowerCase();
      if (query && box.r2 > box.r1) {
        let runStart = null;
        for (let r = box.r1 + 1; r <= box.r2; r += 1) {
          const val = String(map[refOf(r, targetCol)]?.value ?? "").toLowerCase();
          const hide = !val.includes(query);
          if (hide && runStart === null) runStart = r;
          else if (!hide && runStart !== null) {
            hiddenRuns.push([runStart, r - 1]);
            runStart = null;
          }
        }
        if (runStart !== null) hiddenRuns.push([runStart, box.r2]);
      }
      layout?.setFilter?.(sheetName, {
        range: { r1: box.r1, c1: box.c1, r2: box.r2, c2: box.c2 },
        columns: rawQuery ? [{ col: targetCol, conditions: [{ text: "*" + escapedQuery + "*" }] }] : [],
        hidden: hiddenRuns,
      });
      locations.push({ module: "SHEET", label: "필터 " + rangeStr, sheet: sheetName, range: rangeStr });
      return;
    }

    // sort
    if (guard?.isOn(sheetName) && !guard.guardAction?.(sheetName, "sort")) {
      throw new Error("보호된 시트에서는 정렬할 수 없습니다.");
    }
    if ((box.r2 - box.r1 + 1) * (box.c2 - box.c1 + 1) > MAX_RANGE_CELLS) {
      throw new Error("정렬 범위가 허용 한도를 초과했습니다.");
    }
    const sortCore = host.__CONSORSOFFICE_SHEET_SORT_CORE__;
    const hasHeader = box.r2 > box.r1 && sortCore?.detectHeader
      ? sortCore.detectHeader(box, (r, c) => map[refOf(r, c)])
      : box.r2 > box.r1;
    const dataStart = box.r1 + (hasHeader ? 1 : 0);
    if (dataStart > box.r2) return;

    const rows = [];
    for (let r = dataStart; r <= box.r2; r += 1) {
      const cells = [];
      for (let c = box.c1; c <= box.c2; c += 1) {
        const cur = map[refOf(r, c)];
        cells.push(cur ? structuredClone(cur) : null);
      }
      const keyRaw = String(map[refOf(r, targetCol)]?.value ?? "").trim();
      const keyNum = keyRaw !== "" ? Number(keyRaw) : NaN;
      rows.push({ origRow: r, cells, isBlank: keyRaw === "", isNum: Number.isFinite(keyNum), num: keyNum, text: keyRaw });
    }
    const dir = op.ascending === false ? -1 : 1;
    rows.sort((a, b) => {
      if (a.isBlank !== b.isBlank) return a.isBlank ? 1 : -1;
      if (a.isBlank) return a.origRow - b.origRow;
      if (a.isNum && b.isNum) return (a.num - b.num) * dir || (a.origRow - b.origRow);
      if (a.isNum !== b.isNum) return (a.isNum ? -1 : 1) * dir;
      return KO_COLLATOR.compare(a.text, b.text) * dir || (a.origRow - b.origRow);
    });
    for (let idx = 0; idx < rows.length; idx += 1) {
      const dstR = dataStart + idx;
      const rowCells = rows[idx].cells;
      for (let c = box.c1; c <= box.c2; c += 1) {
        const ref = refOf(dstR, c);
        const cell = rowCells[c - box.c1];
        if (cell) map[ref] = cell;
        else delete map[ref];
      }
    }
    locations.push({ module: "SHEET", label: "정렬 " + rangeStr, sheet: sheetName, range: rangeStr });
  }

  const ENDPOINT_PARTS_RE = /^(\$?)([A-Za-z]{1,3})?(\$?)(\d+)?$/;

  function parseFormulaRefEndpoint(rawPart, colIndex) {
    const m = ENDPOINT_PARTS_RE.exec(String(rawPart || "").trim());
    if (!m || (!m[2] && !m[4])) return null;
    const col = m[2] ? colIndex(m[2].toUpperCase()) : null;
    const row = m[4] ? Number(m[4]) : null;
    if (col !== null && (!Number.isInteger(col) || col < 1)) return null;
    if (row !== null && (!Number.isInteger(row) || row < 1)) return null;
    return { colDollar: m[1] || "", col, rowDollar: m[3] || "", row };
  }

  function remapAxisSpan(edit, lo, hi, maxBound) {
    if (edit.op === "insert") {
      const nextLo = lo < edit.at ? lo : Math.min(maxBound, lo + edit.count);
      const nextHi = hi < edit.at ? hi : Math.min(maxBound, hi + edit.count);
      return [nextLo, nextHi];
    }
    const delEnd = edit.at + edit.count - 1;
    if (hi < edit.at) return [lo, hi];
    if (lo > delEnd) return [lo - edit.count, hi - edit.count];
    if (lo >= edit.at && hi <= delEnd) return null;
    const nextLo = lo < edit.at ? lo : edit.at;
    const nextHi = hi > delEnd ? hi - edit.count : edit.at - 1;
    return nextLo <= nextHi ? [nextLo, nextHi] : null;
  }

  function formatFormulaRefEndpoint(ep, col, row, colName) {
    return (col !== null ? ep.colDollar + colName(col) : "") + (row !== null ? ep.rowDollar + String(row) : "");
  }

  function unquoteSheetPrefix(prefixWithBang) {
    const body = String(prefixWithBang || "").slice(0, -1).trim();
    if (!body) return null;
    if (body.startsWith("'") && body.endsWith("'")) {
      const inner = body.slice(1, -1);
      if (inner.includes("':'")) return null;
      return inner.replaceAll("''", "'");
    }
    if (body.includes(":")) return null;
    return body;
  }

  function remapFormulaForStructureEdit(formula, edit, editedSheet, formulaSheet) {
    const tokenRe = host.__CONSORSOFFICE_SHEET_REF_TOKENS__?.TOKEN_RE;
    const refs = host.__CONSORSOFFICE_SHEET_REFS__;
    if (!tokenRe || !refs || typeof formula !== "string" || !formula.startsWith("=")) return formula;
    const { colName, colIndex, MAX_ROWS = 1048576, MAX_COLS = 16384 } = refs;
    const editedLower = String(editedSheet || "").toLowerCase();
    return formula.replace(tokenRe, (match, sheetPrefix, refToken) => {
      if (!refToken) return match;
      if (host.__CONSORSOFFICE_SHEET_REF_TOKENS__?.isExternalSheetPrefix?.(sheetPrefix)) return match;
      const targetSheet = sheetPrefix ? unquoteSheetPrefix(sheetPrefix) : formulaSheet;
      if (!targetSheet || targetSheet.toLowerCase() !== editedLower) return match;
      if (!refToken.includes(":")) {
        const ep = parseFormulaRefEndpoint(refToken, colIndex);
        if (!ep || ep.row === null || ep.col === null) return match;
        const rSpan = edit.axis === "row" ? remapAxisSpan(edit, ep.row, ep.row, MAX_ROWS) : [ep.row, ep.row];
        const cSpan = edit.axis === "col" ? remapAxisSpan(edit, ep.col, ep.col, MAX_COLS) : [ep.col, ep.col];
        if (!rSpan || !cSpan) return "#REF!";
        return (sheetPrefix || "") + formatFormulaRefEndpoint(ep, cSpan[0], rSpan[0], colName);
      }
      const [rawA, rawB] = refToken.split(":");
      const epA = parseFormulaRefEndpoint(rawA, colIndex);
      const epB = parseFormulaRefEndpoint(rawB, colIndex);
      if (!epA || !epB) return match;
      let rPair = [epA.row, epB.row];
      if (epA.row !== null && epB.row !== null && edit.axis === "row") {
        const lo = Math.min(epA.row, epB.row);
        const hi = Math.max(epA.row, epB.row);
        const mapped = remapAxisSpan(edit, lo, hi, MAX_ROWS);
        if (!mapped) return "#REF!";
        rPair = epA.row <= epB.row ? mapped : [mapped[1], mapped[0]];
      }
      let cPair = [epA.col, epB.col];
      if (epA.col !== null && epB.col !== null && edit.axis === "col") {
        const lo = Math.min(epA.col, epB.col);
        const hi = Math.max(epA.col, epB.col);
        const mapped = remapAxisSpan(edit, lo, hi, MAX_COLS);
        if (!mapped) return "#REF!";
        cPair = epA.col <= epB.col ? mapped : [mapped[1], mapped[0]];
      }
      return (sheetPrefix || "")
        + formatFormulaRefEndpoint(epA, cPair[0], rPair[0], colName)
        + ":"
        + formatFormulaRefEndpoint(epB, cPair[1], rPair[1], colName);
    });
  }

  function executeSheetStructure(op, sheetName, sheetDataStore, sheetRowCounts, locations, options = {}) {
    const guard = host.__CONSORSOFFICE_SHEET_PROTECT__;
    const layout = host.__CONSORSOFFICE_SHEET_LAYOUT__;
    const { colName, parseRef, refOf } = host.__CONSORSOFFICE_SHEET_REFS__;
    const action = String(op.action || "").trim();

    if (action === "freeze" || action === "unfreeze") {
      const rows = action === "unfreeze" ? 0 : Math.max(0, Math.min(64, Number(op.freezeRows ?? op.index ?? op.count ?? 1) || 0));
      const cols = action === "unfreeze" ? 0 : Math.max(0, Math.min(64, Number(op.freezeCols) || 0));
      if (!options.dryRun) layout?.setFreeze?.(sheetName, { rows, cols });
      const label = rows === 0 && cols === 0 ? "틀 고정 해제" : `틀 고정 (${rows}행 ${cols}열)`;
      locations.push({ module: "SHEET", label, sheet: sheetName, range: "A1" });
      return;
    }

    if (guard?.isOn(sheetName)) throw new Error("보호된 시트에서는 행·열 구조를 변경할 수 없습니다.");
    const at = Math.max(1, Number(op.at ?? op.index) || 1);
    const count = Math.max(1, Math.min(64, Number(op.count) || 1));
    const isRow = action === "insert_rows" || action === "delete_rows";
    const isInsert = action === "insert_rows" || action === "insert_cols";
    const edit = { axis: isRow ? "row" : "col", op: isInsert ? "insert" : "delete", at, count };

    const map = sheetDataStore[sheetName] || Object.create(null);
    const nextMap = Object.create(null);
    for (const [coord, entry] of Object.entries(map)) {
      const p = parseRef(coord);
      if (!p) continue;
      const nextRow = isRow ? layout.mapIndex(edit, p.row) : p.row;
      const nextCol = !isRow ? layout.mapIndex(edit, p.col) : p.col;
      if (nextRow === null || nextCol === null) continue;
      nextMap[refOf(nextRow, nextCol)] = { ...entry };
    }
    sheetDataStore[sheetName] = nextMap;
    for (const [sName, sMap] of Object.entries(sheetDataStore)) {
      if (!sMap || typeof sMap !== "object") continue;
      for (const coord of Object.keys(sMap)) {
        const rec = sMap[coord];
        if (rec && typeof rec.formula === "string" && rec.formula.startsWith("=")) {
          const nextF = remapFormulaForStructureEdit(rec.formula, edit, sheetName, sName);
          if (nextF !== rec.formula) sMap[coord] = { ...rec, formula: nextF };
        }
      }
    }
    if (!options.dryRun && layout?.notesOf && layout?.setNotes) {
      const curNotes = layout.notesOf(sheetName);
      if (curNotes.length > 0) {
        const movedNotes = [];
        for (const n of curNotes) {
          const nextRef = layout.remapRef(edit, String(n.ref || "").toUpperCase());
          if (nextRef) movedNotes.push({ ...n, ref: nextRef });
        }
        layout.setNotes(sheetName, movedNotes);
      }
    }
    if (!options.dryRun) layout?.applyEdit?.(sheetName, edit);
    if (isRow) {
      const curRows = sheetRowCounts[sheetName] || 12;
      sheetRowCounts[sheetName] = isInsert ? curRows + count : Math.max(12, curRows - count);
    }
    const labelRef = isRow ? `A${at}` : `${colName(at)}1`;
    locations.push({ module: "SHEET", label: labelRef, sheet: sheetName, range: labelRef });
  }

  function executeSheetNote(op, sheetName, locations) {
    const guard = host.__CONSORSOFFICE_SHEET_PROTECT__;
    const layout = host.__CONSORSOFFICE_SHEET_LAYOUT__;
    if (!layout) throw new Error("시트 메모 모듈을 사용할 수 없습니다.");
    if (guard?.isOn(sheetName)) throw new Error("보호된 시트에서는 메모를 편집할 수 없습니다.");

    const cell = String(op.coord || op.cell || "").trim().toUpperCase();
    const notes = layout.notesOf(sheetName).map((n) => ({ ...n }));
    const idx = notes.findIndex((n) => String(n.ref || "").toUpperCase() === cell);
    const text = String(op.text ?? "").trim();

    if (!text) {
      if (idx >= 0) notes.splice(idx, 1);
    } else if (idx >= 0) {
      notes[idx] = { ...notes[idx], text };
    } else {
      notes.push({ ref: cell, author: "코파일럿", text });
    }
    layout.setNotes(sheetName, notes);
    locations.push({ module: "SHEET", label: "메모 " + cell, sheet: sheetName, range: cell });
  }

  const TABLE_ACTION_LABELS = Object.freeze({
    create: "표 만들기",
    style: "표 스타일",
    total_row: "요약 행",
    to_range: "범위로 변환",
  });
  const PIVOT_AGG_LABELS = Object.freeze({
    sum: "합계",
    count: "개수",
    average: "평균",
    min: "최소값",
    max: "최대값",
  });
  const COND_PRESET_LABELS = Object.freeze({
    greaterThan: "보다 큼",
    lessThan: "보다 작음",
    top10: "상위 10개 항목",
    aboveAverage: "평균 초과",
    duplicateValues: "중복 값",
    dataBar: "데이터 막대",
    colorScale: "색조",
    iconSet: "아이콘 집합",
    cellIs: "셀 값",
  });
  const SORT_FILTER_LABELS = Object.freeze({
    sort: "정렬",
    filter: "자동 필터",
    clear_filter: "필터 지우기",
  });
  const STRUCTURE_ACTION_LABELS = Object.freeze({
    insert_rows: "행 삽입",
    delete_rows: "행 삭제",
    insert_cols: "열 삽입",
    delete_cols: "열 삭제",
    freeze: "틀 고정",
    unfreeze: "틀 고정 해제",
  });

  const INVALID_SHEET_NAME_RE = /[:\\/?*\[\]]/;
  function validateSheetTabName(rawName) {
    const clean = String(rawName || "").trim();
    if (!clean || clean.length > 31 || INVALID_SHEET_NAME_RE.test(clean) || clean.startsWith("'") || clean.endsWith("'")) {
      return "";
    }
    return clean;
  }

  function executeSheetAddSheet(op, sheetDataStore, sheetRowCounts, locations, options = {}) {
    const name = validateSheetTabName(op.name);
    if (!name) throw new Error("유효하지 않은 시트 이름입니다: " + String(op.name || ""));
    if (Object.keys(sheetDataStore).some((k) => k.toLowerCase() === name.toLowerCase())) {
      throw new Error("이미 존재하는 시트 이름입니다: " + name);
    }
    if (Object.keys(sheetDataStore).length >= 64) {
      throw new Error("시트 개수가 허용 상한(64개)을 초과했습니다.");
    }
    if (!options.dryRun) {
      sheetDataStore[name] = Object.create(null);
      sheetRowCounts[name] = 12;
    }
    locations.push({ module: "SHEET", label: "시트 추가: " + name, sheet: name, range: "A1" });
  }

  function executeSheetDeleteSheet(op, sheetDataStore, sheetRowCounts, locations, options = {}) {
    const target = String(op.sheet || "").trim();
    if (!target || !Object.hasOwn(sheetDataStore, target)) {
      throw new Error("삭제할 시트를 찾을 수 없습니다: " + target);
    }
    if (Object.keys(sheetDataStore).length <= 1) {
      throw new Error("마지막 시트는 삭제할 수 없습니다.");
    }
    const guard = host.__CONSORSOFFICE_SHEET_PROTECT__;
    if (guard?.isOn?.(target)) throw new Error("보호된 시트는 삭제할 수 없습니다: " + target);
    if (!options.dryRun) {
      delete sheetDataStore[target];
      delete sheetRowCounts[target];
      host.__CONSORSOFFICE_SHEET_WATCH_INSTANCE__?.deleteSheet?.(target);
    }
    locations.push({ module: "SHEET", label: "시트 삭제: " + target, sheet: target, range: "A1" });
  }

  function executeSheetRenameSheet(op, sheetDataStore, sheetRowCounts, locations, options = {}) {
    const src = String(op.sheet || "").trim();
    const dst = validateSheetTabName(op.newName);
    if (!src || !Object.hasOwn(sheetDataStore, src)) {
      throw new Error("이름을 바꿀 시트를 찾을 수 없습니다: " + src);
    }
    if (!dst) throw new Error("유효하지 않은 새 시트 이름입니다: " + String(op.newName || ""));
    if (src.toLowerCase() !== dst.toLowerCase() && Object.keys(sheetDataStore).some((k) => k.toLowerCase() === dst.toLowerCase())) {
      throw new Error("이미 존재하는 시트 이름입니다: " + dst);
    }
    if (!options.dryRun && src !== dst) {
      const cells = sheetDataStore[src];
      const rows = sheetRowCounts[src];
      delete sheetDataStore[src];
      delete sheetRowCounts[src];
      sheetDataStore[dst] = cells;
      sheetRowCounts[dst] = rows || 12;
      host.__CONSORSOFFICE_SHEET_WATCH_INSTANCE__?.renameSheet?.(src, dst);
    }
    locations.push({ module: "SHEET", label: `시트 이름 변경: ${src} -> ${dst}`, sheet: dst, range: "A1" });
  }

  function previewEntryForExtendedSheetOp(op, change, getActiveSheetName) {
    const kind = String(op.op || op.type || op.kind || "");
    const sheet = String(op.sheet || getActiveSheetName());
    if (kind === "sheet.table") {
      const target = String(op.range || op.tableName || op.name || "");
      const actLabel = TABLE_ACTION_LABELS[op.action || "create"] || "표";
      return change("format", `${actLabel} ${target}`.trim(), "", "", { module: "SHEET", sheet, range: String(op.range || "A1") });
    }
    if (kind === "sheet.pivot") {
      const dst = String(op.destSheet || sheet);
      const rFields = Array.isArray(op.rowFields) ? op.rowFields : (op.rowField ? [op.rowField] : []);
      const aggLabel = PIVOT_AGG_LABELS[op.agg || "sum"] || "합계";
      return change("insert", `피벗 테이블 (${op.sourceRange})`, "", `${rFields.join(", ")} · ${aggLabel}`, { module: "SHEET", sheet: dst, range: String(op.destCell || "A1") });
    }
    if (kind === "sheet.cond_format") {
      const ruleKey = String(op.preset || op.ruleType || "cellIs");
      const ruleLabel = COND_PRESET_LABELS[ruleKey] || "셀 값";
      return change("format", `조건부 서식 (${ruleLabel}) ${op.range || ""}`.trim(), "", "", { module: "SHEET", sheet, range: String(op.range || "A1") });
    }
    if (kind === "sheet.sort_filter") {
      return change("format", `${SORT_FILTER_LABELS[op.action] || "정렬"} ${op.range || ""}`, "", String(op.query || ""), { module: "SHEET", sheet, range: String(op.range || "A1") });
    }
    if (kind === "sheet.structure") {
      const structLabel = STRUCTURE_ACTION_LABELS[op.action] || "틀 고정";
      return change("format", structLabel, "", "", { module: "SHEET", sheet, range: "A1" });
    }
    if (kind === "sheet.note") {
      const cell = String(op.coord || op.cell || "A1").toUpperCase();
      return change(op.text ? "insert" : "replace", `메모 ${cell}`, "", String(op.text || "(삭제)"), { module: "SHEET", sheet, range: cell });
    }
    if (kind === "sheet.apply_range_formula") {
      const range = String(op.range || "").toUpperCase();
      return change("replace", `범위 수식 ${range}`.trim(), "", String(op.formula || ""), { module: "SHEET", sheet, range });
    }
    if (kind === "sheet.normalize_column") {
      const range = String(op.range || "").toUpperCase();
      const labels = {
        trim_whitespace: "공백 정리",
        collapse_spaces: "중복 공백 정리",
        date_iso: "날짜 정규화",
        number_clean: "숫자 정규화",
        uppercase: "대문자 변환",
        lowercase: "소문자 변환",
        phone_kr: "전화번호 정규화",
      };
      return change("replace", `${labels[op.normalizer] || "열 정규화"} ${range}`.trim(), "", String(op.normalizer || ""), { module: "SHEET", sheet, range });
    }
    if (kind === "sheet.merge_by_schema") {
      const target = String(op.targetSheet || sheet);
      const sources = Array.isArray(op.sourceSheets) ? op.sourceSheets.join(", ") : "";
      return change("insert", `시트 병합 (${target})`, "", sources, { module: "SHEET", sheet: target, range: "A1" });
    }
    if (kind === "sheet.unmerge_fill") {
      const range = String(op.range || "").toUpperCase();
      return change("replace", `병합 해제 후 채우기 ${range}`.trim(), "", range, { module: "SHEET", sheet, range });
    }
    if (kind === "sheet.add_sheet") {
      const name = String(op.name || "");
      return change("insert", `시트 추가 (${name})`, "", name, { module: "SHEET", sheet: name, range: "A1" });
    }
    if (kind === "sheet.delete_sheet") {
      const target = String(op.sheet || sheet);
      return change("replace", `시트 삭제 (${target})`, target, "", { module: "SHEET", sheet: target, range: "A1" });
    }
    if (kind === "sheet.rename_sheet") {
      const src = String(op.sheet || sheet);
      const dst = String(op.newName || "");
      return change("replace", `시트 이름 변경 (${src})`, src, dst, { module: "SHEET", sheet: src, range: "A1" });
    }
    return null;
  }

  function detectUncommittedDomEdit(document, sheetDataStore, activeSheet) {
    if (!document) return "";
    const inlineEditor = document.getElementById("sheet-inline-editor");
    if (inlineEditor && !inlineEditor.hidden) {
      return "inline:" + String(inlineEditor.value ?? inlineEditor.textContent ?? "");
    }
    const activeEl = document.activeElement;
    const formulaBar = document.getElementById("formula-input");
    const activeRefText = String(document.getElementById("active-cell-ref")?.textContent || "A1").trim().toUpperCase().split(":")[0];
    if (formulaBar && !formulaBar.disabled && !formulaBar.readOnly) {
      const cell = sheetDataStore[activeSheet]?.[activeRefText];
      const cellTypeApi = host.__CONSORSOFFICE_SHEET_CELL_TYPE__;
      const stored = cellTypeApi?.editableRaw
        ? cellTypeApi.editableRaw(cell?.value || "", cell?.formula || "", cell?.t, cell?.style?.numFmt)
        : (cell ? String(cell.formula || cell.value || "") : "");
      const draft = String(formulaBar.value ?? "");
      if (draft !== stored) return "fbar:" + activeRefText + ":" + draft;
    }
    const focusedTd = activeEl?.tagName?.toUpperCase() === "TD" ? activeEl : activeEl?.closest?.(".sheet-grid td");
    if (focusedTd?.dataset?.cell) {
      const ref = String(focusedTd.dataset.cell).toUpperCase();
      const cell = sheetDataStore[activeSheet]?.[ref];
      const storedVal = String(cell?.value ?? "");
      const domText = String(focusedTd.textContent ?? "");
      if (focusedTd.isContentEditable && domText !== storedVal) {
        return "td:" + ref + ":" + domText;
      }
    }
    return "";
  }

  function snapshotRangeState(store, rawRange) {
    const { refOf } = host.__CONSORSOFFICE_SHEET_REFS__;
    const box = parseRangeBox1(rawRange);
    if (!box) return null;
    const out = [];
    const capR = Math.min(box.r2, box.r1 + 63);
    const capC = Math.min(box.c2, box.c1 + 31);
    for (let r = box.r1; r <= capR; r += 1) {
      for (let c = box.c1; c <= capC; c += 1) {
        const e = store[refOf(r, c)];
        if (e) out.push([r, c, e.formula || "", e.value ?? "", e.style || null]);
      }
    }
    return out;
  }

  function computeSheetFingerprint(operations, deps) {
    const { document, sheetDataStore, getActiveSheetName, getSheetController } = deps;
    const layout = host.__CONSORSOFFICE_SHEET_LAYOUT__;
    const sheetRules = host.__CONSORSOFFICE_SHEET_RULES__;
    const activeSheet = getActiveSheetName();
    const liveActiveStore = getSheetController?.()?.snapshotDomSheetCells?.() || sheetDataStore[activeSheet] || {};
    const domPending = detectUncommittedDomEdit(document, { ...sheetDataStore, [activeSheet]: liveActiveStore }, activeSheet);

    const perOp = (Array.isArray(operations) ? operations : []).map((op) => {
      const kind = String(op?.op || op?.type || op?.kind || "");
      const sheet = String(op?.sheet || activeSheet);
      const store = sheet === activeSheet ? liveActiveStore : (sheetDataStore[sheet] || {});
      if (kind === "sheet.write") {
        return (Array.isArray(op?.cells) ? op.cells : []).map((c) => {
          const e = store[String(c?.coord || "").toUpperCase()];
          return e ? [e.formula || "", e.value ?? "", e.style || null] : null;
        });
      }
      if (kind === "sheet.format") {
        return snapshotRangeState(store, op.range);
      }
      if (kind === "sheet.chart") {
        return [snapshotRangeState(store, op.dataRange), layout?.chartsOf?.(sheet)?.length || 0];
      }
      if (kind === "sheet.table") {
        return [snapshotRangeState(store, op.range), layout?.tablesOf?.(sheet) || []];
      }
      if (kind === "sheet.pivot") {
        const dst = String(op?.destSheet || sheet);
        return [snapshotRangeState(store, op.sourceRange), layout?.pivotsOf?.(dst) || []];
      }
      if (kind === "sheet.cond_format") {
        return [op.range, sheetRules?.get?.(sheet)?.cf || []];
      }
      if (kind === "sheet.sort_filter") {
        return [snapshotRangeState(store, op.range), layout?.filterOf?.(sheet) || null];
      }
      if (kind === "sheet.structure") {
        return [Object.keys(store).length, layout?.freezeOf?.(sheet) || null];
      }
      if (kind === "sheet.note") {
        const cell = String(op?.coord || op?.cell || "").toUpperCase();
        return layout?.noteAtRef?.(sheet, cell) || null;
      }
      if (kind === "sheet.apply_range_formula" || kind === "sheet.normalize_column") {
        return snapshotRangeState(store, op.range);
      }
      if (kind === "sheet.unmerge_fill") {
        const box = parseRangeBox1(op.range);
        const merges = box && layout?.mergesIn ? layout.mergesIn(sheet, box.r1, box.c1, box.r2, box.c2) : [];
        return [snapshotRangeState(store, op.range), merges];
      }
      if (kind === "sheet.merge_by_schema") {
        const srcs = Array.isArray(op?.sourceSheets) ? op.sourceSheets : [];
        return srcs.map((s) => [s, Object.keys(sheetDataStore[s] || {}).length]);
      }
      if (kind === "sheet.add_sheet" || kind === "sheet.delete_sheet" || kind === "sheet.rename_sheet") {
        return Object.keys(sheetDataStore).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      }
      return null;
    });

    return JSON.stringify({ domPending, ops: perOp });
  }

  function collectSheetFormulaErrors(sheetDataStore, targetSheet) {
    const sheets = targetSheet ? [targetSheet] : Object.keys(sheetDataStore || {});
    const found = [];
    for (const sName of sheets) {
      const store = sheetDataStore[sName] || {};
      for (const coord of Object.keys(store)) {
        const val = String(store[coord]?.value ?? "").trim().toUpperCase();
        if (FORMULA_ERROR_CODES.has(val)) {
          found.push({
            key: `${sName}!${coord}=${val}`,
            sheet: sName,
            coord,
            error: val,
            formula: String(store[coord]?.formula || ""),
          });
        }
      }
    }
    return found;
  }

  function readSheetRangeTool(args, deps) {
    const { sheetDataStore, getActiveSheetName, getSheetController } = deps;
    const { colName, refOf } = host.__CONSORSOFFICE_SHEET_REFS__;
    const sc = getSheetController?.();
    const active = getActiveSheetName();
    if (sc && (!args.sheet || args.sheet === active)) {
      sheetDataStore[active] = sc.snapshotDomSheetCells();
    }
    const sheet = String(args.sheet || active);
    const store = sheetDataStore[sheet] || {};
    const box = parseRangeBox1(args.range);
    if (!box) return { sheet, range: String(args.range || ""), tsv: "", error: "유효하지 않은 범위입니다." };

    const colsSet = new Set();
    const rowsMap = new Map();
    let cellCount = 0;
    let truncated = false;
    for (let r = box.r1; r <= box.r2; r += 1) {
      for (let c = box.c1; c <= box.c2; c += 1) {
        if (cellCount >= MAX_READ_TOOL_CELLS) {
          truncated = true;
          break;
        }
        const coord = refOf(r, c);
        const rec = store[coord];
        if (!rec || (!rec.value && !rec.formula)) continue;
        const raw = rec.formula ? String(rec.formula) : String(rec.value ?? "");
        const val = String(rec.value ?? "");
        const disp = val && raw && val !== raw ? `${raw}=${val}` : raw || val;
        colsSet.add(c);
        if (!rowsMap.has(r)) rowsMap.set(r, new Map());
        rowsMap.get(r).set(c, disp.replace(/[\t\r\n]+/g, " "));
        cellCount += 1;
      }
      if (truncated) break;
    }
    const cols = Array.from(colsSet).sort((a, b) => a - b);
    const lines = [`시트: ${sheet} | 범위: ${String(args.range || "")}${truncated ? " (일부 생략)" : ""}`];
    if (cols.length > 0) {
      lines.push("열: " + cols.map((c) => colName(c)).join("\t"));
      for (const r of Array.from(rowsMap.keys()).sort((a, b) => a - b)) {
        const rMap = rowsMap.get(r);
        const rowCells = cols.map((c) => rMap.get(c) ?? "");
        while (rowCells.length > 0 && rowCells[rowCells.length - 1] === "") rowCells.pop();
        lines.push(`  [${r}] ${rowCells.join("\t")}`);
      }
    }
    return { sheet, range: String(args.range || ""), truncated, tsv: lines.join("\n") };
  }

  function findSheetCellsTool(args, deps) {
    const { sheetDataStore, getActiveSheetName, getSheetController } = deps;
    const { parseRef, refOf } = host.__CONSORSOFFICE_SHEET_REFS__;
    const sc = getSheetController?.();
    const active = getActiveSheetName();
    if (sc) sheetDataStore[active] = sc.snapshotDomSheetCells();

    const q = String(args.query || "").trim().toLowerCase();
    if (!q) return { lines: [] };
    const sheetNames = args.sheet && Object.hasOwn(sheetDataStore, args.sheet)
      ? [args.sheet]
      : Object.keys(sheetDataStore);
    const lines = [];
    let truncated = false;
    for (const sName of sheetNames) {
      const store = sheetDataStore[sName] || {};
      const coords = [];
      for (const k of Object.keys(store)) {
        const p = parseRef(k);
        if (p) coords.push({ row: p.row, col: p.col, key: refOf(p.row, p.col) });
      }
      coords.sort(compareCoordEntries);
      for (const item of coords) {
        const rec = store[item.key];
        const val = String(rec?.value ?? "");
        const raw = String(rec?.formula || val);
        if (val.toLowerCase().includes(q) || raw.toLowerCase().includes(q)) {
          const disp = val && raw && val !== raw ? `${raw}=${val}` : raw || val;
          lines.push(`${sName}!${item.key}: ${disp.replace(/[\r\n]+/g, " ")}`);
          if (lines.length >= MAX_FIND_MATCHES) {
            truncated = true;
            break;
          }
        }
      }
      if (truncated) break;
    }
    return { query: args.query, truncated, lines };
  }

  const VECTOR_SHEET_KINDS = new Set([
    "sheet.apply_range_formula", "sheet.normalize_column", "sheet.merge_by_schema", "sheet.unmerge_fill",
  ]);
  const EXTENDED_SHEET_KINDS = new Set([
    "sheet.table", "sheet.pivot", "sheet.cond_format", "sheet.sort_filter", "sheet.structure", "sheet.note",
    "sheet.apply_range_formula", "sheet.normalize_column", "sheet.merge_by_schema", "sheet.unmerge_fill",
    "sheet.add_sheet", "sheet.delete_sheet", "sheet.rename_sheet",
    "sheet.define_named_range", "sheet.set_validation",
  ]);

  const FALLBACK_FORMULA_REF_RE = /"(?:[^"]|"")*"|(?<![A-Za-z0-9_.$!])(\$?[A-Za-z]{1,3})(\$?)([1-9]\d{0,6})(?![A-Za-z0-9_(!])/g;

  function shiftFormulaRelativeRows(formula, rowDelta) {
    if (rowDelta === 0 || typeof formula !== "string" || !formula.startsWith("=")) return formula;
    const tokenRe = host.__CONSORSOFFICE_SHEET_REF_TOKENS__?.TOKEN_RE;
    const refs = host.__CONSORSOFFICE_SHEET_REFS__;
    if (!tokenRe || !refs) {
      return formula.replace(FALLBACK_FORMULA_REF_RE, (m, colPart, rowDollar, rowDigits) => {
        if (!colPart || rowDollar === "$") return m;
        const nextRow = Math.max(1, Math.min(1048576, Number(rowDigits) + rowDelta));
        return `${colPart}${nextRow}`;
      });
    }
    const { colName, colIndex, MAX_ROWS = 1048576 } = refs;
    return formula.replace(tokenRe, (match, sheetPrefix, refToken) => {
      if (!refToken) return match;
      const shiftEp = (part) => {
        const ep = parseFormulaRefEndpoint(part, colIndex);
        if (!ep) return part;
        const nextRow = ep.row !== null && !ep.rowDollar ? Math.max(1, Math.min(MAX_ROWS, ep.row + rowDelta)) : ep.row;
        return formatFormulaRefEndpoint(ep, ep.col, nextRow, colName);
      };
      if (!refToken.includes(":")) return (sheetPrefix || "") + shiftEp(refToken);
      const [a, b] = refToken.split(":");
      return (sheetPrefix || "") + shiftEp(a) + ":" + shiftEp(b);
    });
  }

  function isValidYmd(y, mo, d) {
    if (!Number.isInteger(y) || !Number.isInteger(mo) || !Number.isInteger(d)) return false;
    if (y < 1 || y > 9999 || mo < 1 || mo > 12 || d < 1 || d > 31) return false;
    const dt = new Date(Date.UTC(y, mo - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
  }

  function formatIsoYmd(y, mo, d) {
    return `${String(y).padStart(4, "0")}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  }

  function spreadsheetSerialToIso(serial) {
    const whole = Math.floor(serial);
    if (!Number.isFinite(whole) || whole < 1 || whole > 2958465 || whole === 60) return null;
    // Standard 1900 spreadsheet date system: serial 1..59 map to 1900-01-01..1900-02-28; serial >= 61 offsets from 1899-12-30.
    const baseMs = whole < 60 ? Date.UTC(1899, 11, 31) : Date.UTC(1899, 11, 30);
    const dt = new Date(baseMs + whole * 86400000);
    return formatIsoYmd(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
  }

  const KO_UNIT_MULTIPLIERS = Object.freeze([
    ["억원", 1e8],
    ["억", 1e8],
    ["천만원", 1e7],
    ["백만원", 1e6],
    ["십만원", 1e5],
    ["만원", 1e4],
    ["만", 1e4],
    ["천원", 1e3],
    ["천", 1e3],
    ["원", 1],
  ]);

  const CURRENCY_PREFIXES = Object.freeze(["₩", "$", "€", "£", "¥", "KRW", "USD", "EUR"]);
  const CURRENCY_SUFFIXES = Object.freeze(["₩", "$", "€", "£", "¥", "KRW", "USD", "EUR"]);

  function stripLeadingCurrency(text) {
    let cur = text;
    let changed = true;
    while (changed) {
      changed = false;
      for (const prefix of CURRENCY_PREFIXES) {
        if (cur.startsWith(prefix)) {
          cur = cur.slice(prefix.length).trim();
          changed = true;
          break;
        }
      }
    }
    return cur;
  }

  function stripTrailingCurrency(text) {
    let cur = text;
    let changed = true;
    while (changed) {
      changed = false;
      for (const suffix of CURRENCY_SUFFIXES) {
        if (cur.endsWith(suffix)) {
          cur = cur.slice(0, -suffix.length).trim();
          changed = true;
          break;
        }
      }
    }
    return cur;
  }

  function stripKoreanUnitSuffix(text) {
    for (const [suffix, factor] of KO_UNIT_MULTIPLIERS) {
      if (text.endsWith(suffix)) {
        return { rest: text.slice(0, -suffix.length).trim(), factor, matched: true };
      }
    }
    return { rest: text, factor: 1, matched: false };
  }

  function applyJsNormalizer(rawVal, normalizer, targetUnit = null) {
    const s = String(rawVal ?? "");
    if (s === "") return { value: "", warned: false };
    if (normalizer === "trim_whitespace") return { value: s.trim(), warned: false };
    if (normalizer === "collapse_spaces") return { value: s.trim().replace(/\s+/g, " "), warned: false };
    if (normalizer === "uppercase") return { value: s.toUpperCase(), warned: false };
    if (normalizer === "lowercase") return { value: s.toLowerCase(), warned: false };
    if (normalizer === "number_clean") {
      let body = s.trim();
      if (body === "") return { value: "", warned: false };
      let isAccountingNeg = false;
      let isPct = false;
      let multiplier = 1;
      let unitMatched = false;

      if (body.startsWith("\u25B3") || body.startsWith("\u25B2")) {
        isAccountingNeg = true;
        body = body.slice(1).trim();
      }
      if (body.endsWith("%")) {
        isPct = true;
        body = body.slice(0, -1).trim();
      }
      body = stripLeadingCurrency(body);
      body = stripTrailingCurrency(body);
      const outerUnit = stripKoreanUnitSuffix(body);
      if (outerUnit.matched) {
        body = outerUnit.rest;
        multiplier = outerUnit.factor;
        unitMatched = true;
      }
      if (body.startsWith("(") && body.endsWith(")") && body.length >= 3) {
        isAccountingNeg = true;
        body = body.slice(1, -1).trim();
        if (!isPct && body.endsWith("%")) {
          isPct = true;
          body = body.slice(0, -1).trim();
        }
        body = stripLeadingCurrency(body);
        body = stripTrailingCurrency(body);
        if (!unitMatched) {
          const innerUnit = stripKoreanUnitSuffix(body);
          if (innerUnit.matched) {
            body = innerUnit.rest;
            multiplier = innerUnit.factor;
            unitMatched = true;
          }
        }
        body = stripTrailingCurrency(body);
      }
      body = body.replace(/[,\s]/g, "");
      if (body === "" || !/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(body)) {
        return { value: s, warned: true, reason: "숫자 변환 불가" };
      }
      const baseNum = Number(body);
      if (!Number.isFinite(baseNum)) return { value: s, warned: true, reason: "숫자 변환 불가" };
      let scaled = baseNum * multiplier;
      if (!isPct && targetUnit) {
        const divisor = targetUnit === "thousand"
          ? 1e3
          : targetUnit === "million"
            ? 1e6
            : targetUnit === "hundred_million"
              ? 1e8
              : 1;
        scaled /= divisor;
      }
      if (isAccountingNeg) scaled = -Math.abs(scaled);
      if (isPct) scaled /= 100;
      if (!Number.isFinite(scaled)) return { value: s, warned: true, reason: "숫자 변환 불가" };
      const cleanNum = Number(scaled.toPrecision(12));
      return { value: String(Object.is(cleanNum, -0) ? 0 : cleanNum), warned: false };
    }
    if (normalizer === "date_iso") {
      const trimmed = s.trim();
      // 1. YYYY.MM.DD / YYYY-MM-DD / YYYY/MM/DD / YYYY년 M월 D일
      let m = /^(\d{4})[./\-년\s]+(\d{1,2})[./\-월\s]+(\d{1,2})일?$/.exec(trimmed);
      if (m) {
        const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
        if (!isValidYmd(y, mo, d)) return { value: s, warned: true, reason: "유효하지 않은 날짜" };
        return { value: formatIsoYmd(y, mo, d), warned: false };
      }
      // 2. Short-year YY.MM.DD / YY-MM-DD / YY/MM/DD / YY년 M월 D일
      m = /^(\d{2})[./\-년\s]+(\d{1,2})[./\-월\s]+(\d{1,2})일?$/.exec(trimmed);
      if (m) {
        const yy = Number(m[1]);
        const y = yy <= 29 ? 2000 + yy : 1900 + yy;
        const mo = Number(m[2]), d = Number(m[3]);
        if (!isValidYmd(y, mo, d)) return { value: s, warned: true, reason: "유효하지 않은 날짜" };
        return { value: formatIsoYmd(y, mo, d), warned: false };
      }
      // 3. MM/DD/YYYY (US slash date)
      m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(trimmed);
      if (m) {
        const mo = Number(m[1]), d = Number(m[2]), y = Number(m[3]);
        if (!isValidYmd(y, mo, d)) return { value: s, warned: true, reason: "유효하지 않은 날짜" };
        return { value: formatIsoYmd(y, mo, d), warned: false };
      }
      // 4. Spreadsheet serial date (1..2958465)
      if (/^\d{1,7}(?:\.\d+)?$/.test(trimmed)) {
        const serial = Number(trimmed);
        const iso = spreadsheetSerialToIso(serial);
        if (iso) return { value: iso, warned: false };
      }
      return { value: s, warned: true, reason: "날짜 형식 불일치" };
    }
    if (normalizer === "phone_kr") {
      const digits = s.replace(/\D+/g, "");
      if (digits.length === 11 && digits.startsWith("01")) return { value: `${digits.slice(0, 3)}-${digits.slice(3, 7)}-${digits.slice(7)}`, warned: false };
      if (digits.length === 10 && digits.startsWith("02")) return { value: `02-${digits.slice(2, 6)}-${digits.slice(6)}`, warned: false };
      if (digits.length === 10) return { value: `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`, warned: false };
      if (digits.length === 9 && digits.startsWith("02")) return { value: `02-${digits.slice(2, 5)}-${digits.slice(5)}`, warned: false };
      return { value: s, warned: true, reason: "전화번호 자릿수 불일치" };
    }
    throw new Error("지원하지 않는 정규화 규칙입니다: " + normalizer);
  }

  const sessionBackedByStore = new WeakMap();
  const sessionMirrorLruByStore = new WeakMap();
  const sessionMirrorGenByStore = new WeakMap();

  function getSessionMirrorGeneration(sheetDataStore) {
    if (!sheetDataStore || typeof sheetDataStore !== "object") return 0;
    return sessionMirrorGenByStore.get(sheetDataStore) || 0;
  }

  function bumpSessionMirrorGeneration(sheetDataStore) {
    if (!sheetDataStore || typeof sheetDataStore !== "object") return 0;
    const next = (sessionMirrorGenByStore.get(sheetDataStore) || 0) + 1;
    sessionMirrorGenByStore.set(sheetDataStore, next);
    return next;
  }

  function getSessionMirrorLru(sheetDataStore, create = false) {
    if (!sheetDataStore || typeof sheetDataStore !== "object") return null;
    let lru = sessionMirrorLruByStore.get(sheetDataStore);
    if (!lru && create) {
      lru = new Map();
      sessionMirrorLruByStore.set(sheetDataStore, lru);
    }
    return lru || null;
  }

  function getSessionBackedMap(sheetDataStore, create = false) {
    if (!sheetDataStore || typeof sheetDataStore !== "object") return null;
    let map = sessionBackedByStore.get(sheetDataStore);
    if (!map && create) {
      map = new Map();
      sessionBackedByStore.set(sheetDataStore, map);
    }
    return map || null;
  }

  function markSessionBackedRange(sheetDataStore, sheetName, box, totalChanged = 0) {
    if (!box || !sheetName) return;
    const map = getSessionBackedMap(sheetDataStore, true);
    if (!map) return;
    const list = map.get(sheetName) || [];
    list.push({ r1: box.r1, c1: box.c1, r2: box.r2, c2: box.c2, totalChanged: Number(totalChanged) || 0 });
    if (list.length > 64) list.splice(0, list.length - 64);
    map.set(sheetName, list);
  }

  function getSessionBackedRanges(sheetDataStore, sheetName) {
    const map = getSessionBackedMap(sheetDataStore, false);
    const list = map?.get(sheetName);
    return Array.isArray(list) ? list.slice() : [];
  }

  function isSessionBackedCell(sheetDataStore, sheetName, row, col) {
    if (!Number.isInteger(row) || !Number.isInteger(col) || row < 1 || col < 1) return false;
    const list = getSessionBackedRanges(sheetDataStore, sheetName);
    for (let i = 0; i < list.length; i += 1) {
      const b = list[i];
      if (row >= b.r1 && row <= b.r2 && col >= b.c1 && col <= b.c2) return true;
    }
    return false;
  }

  function clearSessionBackedRanges(sheetDataStore, sheetName = null) {
    bumpSessionMirrorGeneration(sheetDataStore);
    const map = getSessionBackedMap(sheetDataStore, false);
    if (map) {
      if (sheetName) map.delete(sheetName);
      else map.clear();
    }
    const lru = getSessionMirrorLru(sheetDataStore, false);
    if (lru) {
      if (!sheetName) {
        lru.clear();
      } else {
        const prefix = `${sheetName}\0`;
        for (const key of [...lru.keys()]) {
          if (key.startsWith(prefix)) lru.delete(key);
        }
      }
    }
  }

  function hasFilteredHiddenRowsOnSheet(sheetName, deps) {
    if (typeof deps?.hasFilteredHiddenRows === "function") return Boolean(deps.hasFilteredHiddenRows(sheetName));
    const layoutApi = host.__CONSORSOFFICE_SHEET_LAYOUT__;
    if (!layoutApi || !sheetName) return false;
    const runs = layoutApi.hiddenRunsOf?.(sheetName);
    if (runs && ((Array.isArray(runs.filtered) && runs.filtered.length > 0) || (Array.isArray(runs.hidden) && runs.hidden.length > 0))) return true;
    const layout = layoutApi.get?.(sheetName);
    if (Array.isArray(layout?.filter?.hidden) && layout.filter.hidden.length > 0) return true;
    if (Array.isArray(layout?.tables) && layout.tables.some((t) => Array.isArray(t?.filterHidden) && t.filterHidden.length > 0)) {
      return true;
    }
    return false;
  }

  function isRowHiddenForVector(sheetName, row, deps) {
    if (typeof deps?.isRowHidden === "function") return Boolean(deps.isRowHidden(row, sheetName));
    const layoutApi = host.__CONSORSOFFICE_SHEET_LAYOUT__;
    return Boolean(layoutApi?.rowHidden?.(sheetName, row));
  }

  function normalizeExcludeRefSet(rawRefs, targetSheet) {
    const set = new Set();
    const list = [];
    if (!Array.isArray(rawRefs)) return { set, list };
    const sheetPrefix = targetSheet ? `${String(targetSheet).toUpperCase()}!` : "";
    for (const item of rawRefs) {
      const raw = typeof item === "string" ? item : (item && typeof item === "object" ? (item.ref || item.coord || item.cell || "") : "");
      const cleaned = String(raw || "").trim().toUpperCase();
      if (!cleaned) continue;
      const bang = cleaned.indexOf("!");
      let bare = cleaned;
      if (bang > 0) {
        const prefix = cleaned.slice(0, bang + 1);
        if (sheetPrefix && prefix !== sheetPrefix) continue;
        bare = cleaned.slice(bang + 1);
      }
      if (!bare || set.has(bare)) continue;
      set.add(bare);
      list.push(bare);
    }
    return { set, list };
  }

  function resolveCompareColIndex(rawCompareCol, colIndex) {
    if (rawCompareCol === undefined || rawCompareCol === null || rawCompareCol === "") return null;
    if (Number.isInteger(rawCompareCol) && rawCompareCol >= 1) return rawCompareCol;
    const s = String(rawCompareCol).trim().toUpperCase().replace(/[^A-Z]/g, "");
    if (!s) return null;
    const idx = colIndex(s);
    return Number.isInteger(idx) && idx >= 1 ? idx : null;
  }

  /**
   * Viewport-windowed mirror helper: hydrates ONLY the visible viewport window (bounded to 4,096 cells,
   * fail-closed) from the active Rust sheet session (`sessionAction: "readViewport"`), avoiding 200k-cell
   * main-thread JS allocations.
   */
  async function syncVisibleViewportFromSession({
    sheet,
    sheetDataStore,
    sheetRowCounts,
    store,
    sheetController,
    viewportRange,
    overscanRows = 16,
    maxCachedCells = MAX_SESSION_MIRROR_CELLS,
    isStale = null,
  } = {}) {
    if (!sheet || !sheetDataStore || !store) return { ok: false, syncedCount: 0, syncedRefs: [], evictedCount: 0 };
    const hasReadViewport = typeof store.readViewport === "function";
    const hasCallAction = typeof store.callSheetAction === "function";
    if (!hasReadViewport && !hasCallAction) return { ok: false, syncedCount: 0, syncedRefs: [], evictedCount: 0 };

    const { parseRef } = host.__CONSORSOFFICE_SHEET_REFS__ || {};
    const vr = viewportRange || sheetController?.getCanvasOverlay?.()?.getVisibleRowRange?.() || { r0: 1, r1: 60, c0: 1, c1: 26 };
    const safeOverscan = Math.max(0, Math.min(64, Math.floor(Number(overscanRows) || 0)));
    const rawR0 = Math.max(1, Math.floor(Number(vr.r0 ?? vr.startRow ?? vr.rowStart) || 1));
    const rawR1 = Math.max(rawR0, Math.floor(Number(vr.r1 ?? vr.endRow ?? vr.rowEnd) || (rawR0 + 59)));
    const rawC0 = Math.max(1, Math.floor(Number(vr.c0 ?? vr.startCol ?? vr.colStart) || 1));
    const rawC1 = Math.max(rawC0, Math.floor(Number(vr.c1 ?? vr.endCol ?? vr.colEnd) || (rawC0 + 25)));

    const rowStart = Math.max(1, rawR0 - safeOverscan);
    let rowEnd = Math.min(1048576, rawR1 + safeOverscan);
    const colStart = rawC0;
    let colEnd = Math.min(16384, rawC1);
    const colSpan = Math.max(1, colEnd - colStart + 1);
    if (colSpan > MAX_VIEWPORT_READ_CELLS) {
      colEnd = colStart + MAX_VIEWPORT_READ_CELLS - 1;
    }
    const maxRowsForBudget = Math.max(1, Math.floor(MAX_VIEWPORT_READ_CELLS / Math.max(1, colEnd - colStart + 1)));
    if (rowEnd - rowStart + 1 > maxRowsForBudget) {
      rowEnd = rowStart + maxRowsForBudget - 1;
    }

    const req = { sheet, rowStart, rowEnd, colStart, colEnd };
    const startGen = getSessionMirrorGeneration(sheetDataStore);
    const hadBackedRanges = getSessionBackedRanges(sheetDataStore, sheet).length > 0;
    let res = null;
    try {
      res = hasReadViewport
        ? await store.readViewport(req)
        : await store.callSheetAction({ sessionAction: "readViewport", ...req });
    } catch {
      return { ok: false, syncedCount: 0, syncedRefs: [], evictedCount: 0, range: req };
    }
    const invalidated = getSessionMirrorGeneration(sheetDataStore) !== startGen
      || (hadBackedRanges && getSessionBackedRanges(sheetDataStore, sheet).length === 0);
    if (invalidated || (typeof isStale === "function" && isStale())) {
      return { ok: false, stale: true, syncedCount: 0, syncedRefs: [], evictedCount: 0, range: req };
    }
    const payload = res?.answer && typeof res.answer === "object" ? res.answer : res;
    if (!payload || payload.ok === false || payload.refused) {
      return { ok: false, syncedCount: 0, syncedRefs: [], evictedCount: 0, range: req };
    }
    const cells = Array.isArray(payload.cells)
      ? payload.cells
      : Array.isArray(payload.deltaCells)
        ? payload.deltaCells
        : [];
    const targetMap = Object.hasOwn(sheetDataStore, sheet) ? sheetDataStore[sheet] : (sheetDataStore[sheet] = Object.create(null));
    const lru = getSessionMirrorLru(sheetDataStore, true);
    const syncedRefs = [];
    const cap = Math.min(cells.length, MAX_VIEWPORT_READ_CELLS);
    for (let i = 0; i < cap; i += 1) {
      const d = cells[i];
      if (!d || typeof d.cell !== "string") continue;
      const cellSheet = typeof d.sheet === "string" && d.sheet ? d.sheet : sheet;
      const map = Object.hasOwn(sheetDataStore, cellSheet) ? sheetDataStore[cellSheet] : (sheetDataStore[cellSheet] = Object.create(null));
      const raw = String(d.raw ?? "");
      const val = d.value !== undefined && d.value !== null ? String(d.value) : (raw.startsWith("=") ? "" : raw);
      const p = parseRef?.(d.cell);
      const lruKey = `${cellSheet}\0${d.cell}`;
      if (raw === "" && val === "") {
        delete map[d.cell];
        lru?.delete(lruKey);
      } else {
        const prev = map[d.cell];
        map[d.cell] = {
          ...(prev?.style ? { style: prev.style } : {}),
          value: val,
          formula: raw.startsWith("=") ? raw : "",
        };
        if (lru) {
          lru.delete(lruKey);
          lru.set(lruKey, { sheet: cellSheet, cell: d.cell, row: p?.row || 0, col: p?.col || 0 });
        }
      }
      if (p && sheetRowCounts && p.row > (sheetRowCounts[cellSheet] || 12)) sheetRowCounts[cellSheet] = p.row;
      if (cellSheet === sheet) syncedRefs.push(d.cell);
    }

    // Bounded LRU/window eviction: keep offscreen session-backed mirror memory capped at <= 16,384 cells.
    const cacheCap = Math.max(1, Math.min(MAX_SESSION_MIRROR_CELLS, Math.floor(Number(maxCachedCells) || MAX_SESSION_MIRROR_CELLS)));
    let evictedCount = 0;
    if (lru && lru.size > cacheCap) {
      for (const [key, meta] of lru.entries()) {
        if (lru.size <= cacheCap) break;
        const inActiveViewport = meta.sheet === sheet
          && meta.row >= rowStart && meta.row <= rowEnd
          && meta.col >= colStart && meta.col <= colEnd;
        if (inActiveViewport) continue;
        lru.delete(key);
        const ownerMap = sheetDataStore[meta.sheet];
        if (ownerMap && Object.hasOwn(ownerMap, meta.cell)) {
          delete ownerMap[meta.cell];
          evictedCount += 1;
        }
      }
    }
    void targetMap;
    return { ok: true, syncedCount: syncedRefs.length, syncedRefs, evictedCount, cachedCount: lru ? lru.size : 0, range: req };
  }

  /**
   * 결정적 벡터 시트 연산(`sheet.apply_range_formula`, `sheet.normalize_column`, `sheet.merge_by_schema`)을 실행한다.
   * Rust 시트 세션(`sheetStore.runVectorOp`)이 활성이면 Rust 엔진에서 실행하고, 대규모 변경(`deltaTruncated`/`mirrorInvalidated`) 시
   * 200k 셀 동기 JS 할당 대신 뷰포트 윈도우 미러(`syncVisibleViewportFromSession`)로 가시 영역만 동기화한다.
   */
  async function executeVectorSheetOp(kind, op, deps, options = {}) {
    const { sheetName, sheetDataStore, sheetRowCounts, locations, getSheetController, sheetStoreHelpers } = deps;
    const guard = host.__CONSORSOFFICE_SHEET_PROTECT__;
    const { colName, colIndex, refOf, parseRef } = host.__CONSORSOFFICE_SHEET_REFS__;
    const sc = typeof getSheetController === "function" ? getSheetController() : null;
    const store = sc?.store || sheetStoreHelpers || null;
    const targetSheet = kind === "sheet.merge_by_schema" ? String(op.targetSheet || sheetName) : String(op.sheet || sheetName);
    if (guard?.isOn(targetSheet)) throw new Error("보호된 시트에서는 벡터 연산을 실행할 수 없습니다.");

    const visibleRowsOnly = op.visibleRowsOnly !== undefined
      ? Boolean(op.visibleRowsOnly)
      : options.visibleRowsOnly !== undefined
        ? Boolean(options.visibleRowsOnly)
        : hasFilteredHiddenRowsOnSheet(targetSheet, deps);
    const excludeInfo = normalizeExcludeRefSet(
      Array.isArray(op.excludeRefs) && op.excludeRefs.length > 0 ? op.excludeRefs : options.excludeRefs,
      targetSheet,
    );
    const compareColIdx = resolveCompareColIndex(op.compareColumn, colIndex);

    const markDirty = (sh, refs) => {
      if (!refs || refs.length === 0 || options.dryRun) return;
      sc?.markCellsDirty?.(sh, refs);
      store?.markCellsDirty?.(sh, refs);
    };

    const applyDeterministicJsVectorOp = async (maxCells = MAX_VECTOR_JS_CELLS) => {
      const dirtyRefs = [];
      const coercionWarnings = [];
      const sampleDiff = [];
      if (kind === "sheet.apply_range_formula") {
        const box = parseRangeBox1(op.range);
        if (!box) throw new Error("유효하지 않은 수식 적용 범위입니다: " + String(op.range || ""));
        const area = (box.r2 - box.r1 + 1) * (box.c2 - box.c1 + 1);
        if (area <= 0 || area > maxCells) throw new Error("범위 수식 셀 수가 허용 상한을 초과했습니다.");
        const formula = String(op.formula || "").trim();
        if (!formula.startsWith("=")) throw new Error("수식은 '='로 시작해야 합니다.");
        const map = sheetDataStore[targetSheet] || (sheetDataStore[targetSheet] = Object.create(null));
        const colDelta = compareColIdx !== null ? compareColIdx - box.c1 : 0;
        if (box.c1 + colDelta < 1 || box.c2 + colDelta > 16384) {
          throw new Error("비교 열 위치가 시트 열 범위(1~16384)를 벗어났습니다.");
        }
        let processedInChunk = 0;
        for (let r = box.r1; r <= box.r2; r += 1) {
          if (visibleRowsOnly && isRowHiddenForVector(targetSheet, r, deps)) continue;
          const shifted = shiftFormulaRelativeRows(formula, r - box.r1);
          for (let c = box.c1; c <= box.c2; c += 1) {
            const dstCol = c + colDelta;
            const srcRef = refOf(r, c);
            const dstRef = refOf(r, dstCol);
            if (excludeInfo.set.has(srcRef) || excludeInfo.set.has(dstRef)) continue;
            const prev = map[dstRef];
            const before = prev ? String(prev.formula || prev.value || "") : "";
            if (!options.dryRun) {
              map[dstRef] = { ...(prev?.style ? { style: prev.style } : {}), value: "", formula: shifted };
            }
            dirtyRefs.push(dstRef);
            if (sampleDiff.length < 32) sampleDiff.push({ sheet: targetSheet, cell: dstRef, before, after: shifted, raw: shifted });
          }
          processedInChunk += 1;
          if (processedInChunk >= JS_VECTOR_CHUNK_ROWS) {
            processedInChunk = 0;
            await Promise.resolve();
          }
        }
        if (!options.dryRun && box.r2 > (sheetRowCounts[targetSheet] || 12)) sheetRowCounts[targetSheet] = box.r2;
        const outBox = colDelta !== 0 ? { r1: box.r1, r2: box.r2, c1: box.c1 + colDelta, c2: box.c2 + colDelta } : box;
        return { changedCount: dirtyRefs.length, coercionWarnings, sampleDiff, affectedBounds: outBox, dirtyRefs };
      }

      if (kind === "sheet.normalize_column") {
        const box = parseRangeBox1(op.range);
        if (!box) throw new Error("유효하지 않은 정규화 범위입니다: " + String(op.range || ""));
        const area = (box.r2 - box.r1 + 1) * (box.c2 - box.c1 + 1);
        if (area <= 0 || area > maxCells) throw new Error("정규화 셀 수가 허용 상한을 초과했습니다.");
        const map = sheetDataStore[targetSheet] || (sheetDataStore[targetSheet] = Object.create(null));
        const colDelta = compareColIdx !== null ? compareColIdx - box.c1 : 0;
        if (box.c1 + colDelta < 1 || box.c2 + colDelta > 16384) {
          throw new Error("비교 열 위치가 시트 열 범위(1~16384)를 벗어났습니다.");
        }
        let changedCount = 0;
        let processedInChunk = 0;
        for (let r = box.r1; r <= box.r2; r += 1) {
          if (visibleRowsOnly && isRowHiddenForVector(targetSheet, r, deps)) continue;
          for (let c = box.c1; c <= box.c2; c += 1) {
            const srcRef = refOf(r, c);
            const dstRef = refOf(r, c + colDelta);
            if (excludeInfo.set.has(srcRef) || excludeInfo.set.has(dstRef)) continue;
            const prev = map[srcRef];
            if (!prev) continue;
            if (prev.formula) {
              if (colDelta !== 0) {
                const rawFormula = String(prev.formula);
                if (!options.dryRun) map[dstRef] = { ...(map[dstRef]?.style ? { style: map[dstRef].style } : {}), value: String(prev.value ?? ""), formula: rawFormula };
                dirtyRefs.push(dstRef);
                changedCount += 1;
                if (sampleDiff.length < 32) sampleDiff.push({ sheet: targetSheet, cell: dstRef, before: rawFormula, after: rawFormula, raw: rawFormula });
              }
              continue;
            }
            const before = String(prev.value ?? "");
            if (before === "") continue;
            const res = applyJsNormalizer(before, String(op.normalizer || ""), op.targetUnit || null);
            if (res.warned) {
              coercionWarnings.push({ sheet: targetSheet, cell: srcRef, original: before, reason: res.reason || "정규화 주의" });
              if (colDelta === 0) continue;
            }
            if (colDelta !== 0 || res.value !== before) {
              if (!options.dryRun) {
                const baseEntry = colDelta !== 0 ? map[dstRef] : prev;
                map[dstRef] = { ...(baseEntry?.style ? { style: baseEntry.style } : {}), value: res.value, formula: "" };
              }
              dirtyRefs.push(dstRef);
              changedCount += 1;
              if (sampleDiff.length < 32) sampleDiff.push({ sheet: targetSheet, cell: dstRef, before, after: res.value, raw: res.value });
            }
          }
          processedInChunk += 1;
          if (processedInChunk >= JS_VECTOR_CHUNK_ROWS) {
            processedInChunk = 0;
            await Promise.resolve();
          }
        }
        if (!options.dryRun && box.r2 > (sheetRowCounts[targetSheet] || 12)) sheetRowCounts[targetSheet] = box.r2;
        const outBox = colDelta !== 0 ? { r1: box.r1, r2: box.r2, c1: box.c1 + colDelta, c2: box.c2 + colDelta } : box;
        return { changedCount, coercionWarnings, sampleDiff, affectedBounds: outBox, dirtyRefs };
      }

      if (kind === "sheet.merge_by_schema") {
        const sourceSheets = Array.isArray(op.sourceSheets) ? op.sourceSheets.map((s) => String(s || "").trim()).filter(Boolean) : [];
        if (sourceSheets.length === 0 || sourceSheets.length > 32) throw new Error("병합할 원본 시트가 1~32개여야 합니다.");
        const aliasMap = new Map();
        const rawAliases = op.headerAliases && typeof op.headerAliases === "object" ? op.headerAliases : {};
        for (const [canonical, list] of Object.entries(rawAliases)) {
          aliasMap.set(canonical.toLowerCase(), canonical);
          for (const a of Array.isArray(list) ? list : []) aliasMap.set(String(a).trim().toLowerCase(), canonical);
        }
        const canonicalOf = (h) => aliasMap.get(String(h || "").trim().toLowerCase()) || String(h || "").trim();
        const headers = [];
        const headerIdx = new Map();
        const addHeader = (name) => {
          if (!name || headerIdx.has(name)) return;
          headerIdx.set(name, headers.length);
          headers.push(name);
        };
        if (op.includeSourceCol === true) addHeader("원본 시트");
        const parsedSheets = [];
        for (const sh of sourceSheets) {
          const srcMap = sheetDataStore[sh];
          if (!srcMap) throw new Error("없는 시트입니다: " + sh);
          let maxR = 0, maxC = 0;
          for (const k of Object.keys(srcMap)) {
            const p = parseRef(k);
            if (!p) continue;
            if (p.row > maxR) maxR = p.row;
            if (p.col > maxC) maxC = p.col;
          }
          const colToHeader = new Map();
          for (let c = 1; c <= maxC; c += 1) {
            const h = canonicalOf(srcMap[refOf(1, c)]?.value ?? "");
            if (h) {
              addHeader(h);
              colToHeader.set(c, h);
            }
          }
          parsedSheets.push({ sh, srcMap, maxR, maxC, colToHeader });
        }
        const dedupeKey = op.deduplicateBy ? canonicalOf(op.deduplicateBy) : "";
        const seenKeys = new Set();
        const mergedRows = [];
        for (const item of parsedSheets) {
          for (let r = 2; r <= item.maxR; r += 1) {
            if (visibleRowsOnly && isRowHiddenForVector(item.sh, r, deps)) continue;
            const rowObj = Object.create(null);
            let hasAny = false;
            for (const [c, h] of item.colToHeader.entries()) {
              const val = String(item.srcMap[refOf(r, c)]?.value ?? "");
              if (val !== "") hasAny = true;
              rowObj[h] = val;
            }
            if (!hasAny) continue;
            if (dedupeKey) {
              const kv = String(rowObj[dedupeKey] ?? "").trim();
              if (kv && seenKeys.has(kv)) continue;
              if (kv) seenKeys.add(kv);
            }
            if (op.includeSourceCol === true) rowObj["원본 시트"] = item.sh;
            mergedRows.push(rowObj);
            if (mergedRows.length * Math.max(1, headers.length) > maxCells) {
              throw new Error("시트 병합 결과 셀 수가 허용 상한을 초과했습니다.");
            }
          }
        }
        const existingDst = sheetDataStore[targetSheet] || Object.create(null);
        const dstMap = options.dryRun
          ? Object.create(null)
          : (excludeInfo.set.size > 0 ? existingDst : (sheetDataStore[targetSheet] = Object.create(null)));
        headers.forEach((h, idx) => {
          const ref = refOf(1, idx + 1);
          if (excludeInfo.set.has(ref)) return;
          dstMap[ref] = { value: h, formula: "" };
          dirtyRefs.push(ref);
        });
        mergedRows.forEach((rowObj, rIdx) => {
          headers.forEach((h, cIdx) => {
            const ref = refOf(rIdx + 2, cIdx + 1);
            if (excludeInfo.set.has(ref)) return;
            const val = String(rowObj[h] ?? "");
            if (val !== "") {
              dstMap[ref] = { value: val, formula: "" };
              dirtyRefs.push(ref);
            }
          });
        });
        const endRow = Math.max(1, mergedRows.length + 1);
        const endCol = Math.max(1, headers.length);
        if (!options.dryRun && endRow > (sheetRowCounts[targetSheet] || 12)) sheetRowCounts[targetSheet] = endRow;
        const box = { r1: 1, c1: 1, r2: endRow, c2: endCol };
        return { changedCount: dirtyRefs.length, coercionWarnings, sampleDiff, affectedBounds: box, dirtyRefs };
      }

      if (kind === "sheet.unmerge_fill") {
        const box = parseRangeBox1(op.range);
        if (!box) throw new Error("유효하지 않은 병합 해제 범위입니다: " + String(op.range || ""));
        const area = (box.r2 - box.r1 + 1) * (box.c2 - box.c1 + 1);
        if (area <= 0 || area > maxCells) throw new Error("병합 해제 범위 셀 수가 허용 상한을 초과했습니다.");
        const layout = host.__CONSORSOFFICE_SHEET_LAYOUT__;
        let merges = typeof layout?.mergesIn === "function"
          ? layout.mergesIn(targetSheet, box.r1, box.c1, box.r2, box.c2)
          : [];
        if (merges.length === 0 && Array.isArray(op.merges)) {
          merges = op.merges
            .map((m) => normalizeBoundsBox1(m))
            .filter((m) => m && m.r1 <= box.r2 && m.r2 >= box.r1 && m.c1 <= box.c2 && m.c2 >= box.c1);
        }
        const map = sheetDataStore[targetSheet] || (sheetDataStore[targetSheet] = Object.create(null));
        let filledCount = 0;
        let totalTouched = 0;
        for (const m of merges) {
          const mArea = (m.r2 - m.r1 + 1) * (m.c2 - m.c1 + 1);
          totalTouched += mArea;
          if (totalTouched > maxCells) throw new Error("병합 해제 채우기 셀 수가 허용 상한을 초과했습니다.");
          const anchorRef = refOf(m.r1, m.c1);
          const anchor = map[anchorRef];
          const anchorFormula = String(anchor?.formula || "");
          const anchorVal = anchorFormula ? "" : String(anchor?.value ?? "");
          const anchorStyle = anchor?.style ? { ...anchor.style } : null;
          for (let r = m.r1; r <= m.r2; r += 1) {
            if (visibleRowsOnly && isRowHiddenForVector(targetSheet, r, deps)) continue;
            for (let c = m.c1; c <= m.c2; c += 1) {
              if (r === m.r1 && c === m.c1) continue;
              const dstRef = refOf(r, c);
              if (excludeInfo.set.has(dstRef)) continue;
              const prev = map[dstRef];
              const before = prev ? String(prev.formula || prev.value || "") : "";
              const nextFormula = anchorFormula ? shiftFormulaRelativeRows(anchorFormula, r - m.r1) : "";
              const after = nextFormula || anchorVal;
              if (!options.dryRun) {
                map[dstRef] = {
                  ...(prev?.style ? { style: prev.style } : anchorStyle ? { style: { ...anchorStyle } } : {}),
                  value: nextFormula ? "" : anchorVal,
                  formula: nextFormula,
                };
              }
              dirtyRefs.push(dstRef);
              filledCount += 1;
              if (sampleDiff.length < 32) sampleDiff.push({ sheet: targetSheet, cell: dstRef, before, after, raw: after });
            }
          }
        }
        if (!options.dryRun && merges.length > 0) {
          layout?.removeMerges?.(targetSheet, box.r1, box.c1, box.r2, box.c2);
          let maxR = box.r2;
          for (const m of merges) if (m.r2 > maxR) maxR = m.r2;
          if (maxR > (sheetRowCounts[targetSheet] || 12)) sheetRowCounts[targetSheet] = maxR;
        }
        return { changedCount: filledCount, unmergedCount: merges.length, coercionWarnings, sampleDiff, affectedBounds: box, dirtyRefs };
      }

      throw new Error("지원하지 않는 벡터 시트 작업입니다: " + kind);
    };

    // 1. Prefer Rust session `runVectorOp` when active.
    if (typeof store?.runVectorOp === "function") {
      const forwardedOp = {
        ...op,
        kind,
        sheet: targetSheet,
        visibleRowsOnly,
        ...(excludeInfo.list.length > 0 ? { excludeRefs: excludeInfo.list } : {}),
        ...(compareColIdx !== null ? { compareColumn: colName(compareColIdx) } : {}),
      };
      const reqPayload = {
        operation: forwardedOp,
        dryRun: Boolean(options.dryRun),
      };
      const res = await store.runVectorOp(reqPayload, sheetDataStore);
      if (res?.ok && res.answer) {
        const ans = res.answer;
        const dirtyBySheet = new Map();
        const addDirty = (sh, cell) => {
          let set = dirtyBySheet.get(sh);
          if (!set) {
            set = new Set();
            dirtyBySheet.set(sh, set);
          }
          set.add(cell);
        };
        let viewportWindowed = false;
        let sessionBackedBounds = null;
        if (!options.dryRun) {
          if (kind === "sheet.unmerge_fill" && op.range) {
            const box = parseRangeBox1(op.range);
            if (box) host.__CONSORSOFFICE_SHEET_LAYOUT__?.removeMerges?.(targetSheet, box.r1, box.c1, box.r2, box.c2);
          }
          for (const addedSh of Array.isArray(ans.addedSheets) ? ans.addedSheets : []) {
            if (!Object.hasOwn(sheetDataStore, addedSh)) sheetDataStore[addedSh] = Object.create(null);
          }
          if (typeof ans.addedSheet === "string" && !Object.hasOwn(sheetDataStore, ans.addedSheet)) {
            sheetDataStore[ans.addedSheet] = Object.create(null);
          }
          const deltaList = Array.isArray(ans.deltaCells) ? ans.deltaCells : [];
          const rustChangedCount = Number(ans.changedCount) || 0;
          const needsHydration =
            ans.deltaTruncated === true ||
            ans.mirrorInvalidated === true ||
            (rustChangedCount > deltaList.length && rustChangedCount > 0);
          if (needsHydration) {
            const hasViewportReader = typeof store.readViewport === "function" || typeof store.callSheetAction === "function";
            const useViewportWindow =
              options.viewportWindowed === true ||
              hasViewportReader ||
              rustChangedCount > MAX_SYNC_HYDRATION_CELLS;
            if (useViewportWindow) {
              // Viewport-windowed mirror: never run synchronous JS expansion across 200k cells on the main thread.
              viewportWindowed = true;
              sessionBackedBounds = normalizeBoundsBox1(ans.affectedBounds) || (op.range ? parseRangeBox1(op.range) : null);
              if (sessionBackedBounds) {
                markSessionBackedRange(sheetDataStore, targetSheet, sessionBackedBounds, rustChangedCount);
                if (sessionBackedBounds.r2 > (sheetRowCounts[targetSheet] || 12)) {
                  sheetRowCounts[targetSheet] = sessionBackedBounds.r2;
                }
              }
              if (hasViewportReader) {
                const vpRes = await syncVisibleViewportFromSession({
                  sheet: targetSheet,
                  sheetDataStore,
                  sheetRowCounts,
                  store,
                  sheetController: sc,
                  viewportRange: options.viewportRange,
                });
                for (const ref of vpRes.syncedRefs || []) addDirty(targetSheet, ref);
              }
            } else {
              // Small-sheet fallback (<= MAX_SYNC_HYDRATION_CELLS when readViewport is unavailable).
              const jsHydrated = await applyDeterministicJsVectorOp(MAX_SYNC_HYDRATION_CELLS);
              for (const ref of jsHydrated.dirtyRefs) addDirty(targetSheet, ref);
            }
          }
          for (const d of deltaList) {
            if (!d || typeof d.sheet !== "string" || typeof d.cell !== "string") continue;
            if (!Object.hasOwn(sheetDataStore, d.sheet)) sheetDataStore[d.sheet] = Object.create(null);
            const raw = String(d.raw ?? "");
            const val = d.value !== undefined && d.value !== null ? String(d.value) : (raw.startsWith("=") ? "" : raw);
            if (raw === "" && val === "") {
              delete sheetDataStore[d.sheet][d.cell];
            } else {
              const prev = sheetDataStore[d.sheet][d.cell];
              sheetDataStore[d.sheet][d.cell] = {
                ...(prev?.style ? { style: prev.style } : {}),
                value: val,
                formula: raw.startsWith("=") ? raw : "",
              };
            }
            const p = parseRef?.(d.cell);
            if (p && p.row > (sheetRowCounts[d.sheet] || 12)) sheetRowCounts[d.sheet] = p.row;
            addDirty(d.sheet, d.cell);
          }
          for (const c of Array.isArray(ans.changed) ? ans.changed : []) {
            if (!c || typeof c.sheet !== "string" || typeof c.cell !== "string") continue;
            if (sheetDataStore[c.sheet]?.[c.cell]) {
              sheetDataStore[c.sheet][c.cell].value = String(c.value ?? "");
            }
            addDirty(c.sheet, c.cell);
          }
          for (const [sh, refs] of dirtyBySheet.entries()) markDirty(sh, [...refs]);
        }
        const boundsRange = typeof ans.affectedBounds?.range === "string" && ans.affectedBounds.range.trim()
          ? ans.affectedBounds.range.trim()
          : (() => {
            const box = normalizeBoundsBox1(ans.affectedBounds);
            return box ? formatSelectionA1(box, colName) : "";
          })();
        const rangeLabel = String(op.range || boundsRange || "A1");
        locations?.push({ module: "SHEET", label: rangeLabel, sheet: targetSheet, range: rangeLabel });
        return {
          viaSession: true,
          viewportWindowed,
          sessionBackedBounds,
          changedCount: Number(ans.changedCount) || 0,
          coercionWarnings: Array.isArray(ans.coercionWarnings) ? ans.coercionWarnings : [],
          errorSamples: Array.isArray(ans.errorSamples) ? ans.errorSamples : [],
          sampleDiff: Array.isArray(ans.sampleDiff) ? ans.sampleDiff : [],
          affectedBounds: ans.affectedBounds || null,
          dirtyRefs: dirtyBySheet.has(targetSheet) ? [...dirtyBySheet.get(targetSheet)] : [],
        };
      }
    }

    // 2. Deterministic stateless JS fallback (bounded fail-closed, chunked async for large ranges).
    const jsRes = await applyDeterministicJsVectorOp(MAX_VECTOR_JS_CELLS);
    markDirty(targetSheet, jsRes.dirtyRefs);
    const rangeStr = formatSelectionA1(jsRes.affectedBounds, colName);
    locations?.push({ module: "SHEET", label: rangeStr, sheet: targetSheet, range: rangeStr });
    return {
      viaSession: false,
      viewportWindowed: false,
      sessionBackedBounds: null,
      changedCount: jsRes.changedCount,
      coercionWarnings: jsRes.coercionWarnings,
      errorSamples: [],
      sampleDiff: jsRes.sampleDiff,
      affectedBounds: jsRes.affectedBounds,
      dirtyRefs: jsRes.dirtyRefs,
    };
  }

  /**
   * "새 열에 나란히 비교": 원본 열을 덮어쓰지 않고 바로 오른쪽에 새 열을 삽입해 제안 값·수식을 배치한다.
   * 입력 `operations`와 `sheetDataStore`는 변경하지 않고 새 연산 배열을 반환한다.
   */
  function toSideBySideCompareOps(operations, sheetDataStore, activeSheet, options = {}) {
    const ops = Array.isArray(operations) ? operations : [];
    const { colName, parseRef, refOf } = host.__CONSORSOFFICE_SHEET_REFS__;
    const out = [];
    const insertedSpanBySheet = new Map();

    const columnBoundsOfOp = (op) => {
      const kind = String(op?.op || op?.type || op?.kind || "").trim();
      if (kind === "sheet.write" && Array.isArray(op.cells) && op.cells.length > 0) {
        let minC = Infinity, maxC = 0, minR = Infinity, maxR = 0;
        for (const c of op.cells) {
          const p = parseRef(String(c?.coord || "").trim().toUpperCase());
          if (!p) continue;
          if (p.col < minC) minC = p.col;
          if (p.col > maxC) maxC = p.col;
          if (p.row < minR) minR = p.row;
          if (p.row > maxR) maxR = p.row;
        }
        return maxC >= minC ? { c1: minC, c2: maxC, r1: minR, r2: maxR } : null;
      }
      if ((kind === "sheet.apply_range_formula" || kind === "sheet.normalize_column") && op.range) {
        return parseRangeBox1(op.range);
      }
      return null;
    };

    // Group target column bounds per sheet to emit one adjacent `insert_cols` per sheet.
    const boundsBySheet = new Map();
    for (const op of ops) {
      if (!op || typeof op !== "object") continue;
      const box = columnBoundsOfOp(op);
      if (!box) continue;
      const sh = String(op.sheet || activeSheet || "");
      const prev = boundsBySheet.get(sh);
      if (!prev) boundsBySheet.set(sh, { ...box });
      else {
        prev.c1 = Math.min(prev.c1, box.c1);
        prev.c2 = Math.max(prev.c2, box.c2);
        prev.r1 = Math.min(prev.r1, box.r1);
        prev.r2 = Math.max(prev.r2, box.r2);
      }
    }

    for (const [sh, box] of boundsBySheet.entries()) {
      const insertCol = box.c2 + 1;
      const span = Math.max(1, box.c2 - box.c1 + 1);
      insertedSpanBySheet.set(sh, { insertCol, baseCol: box.c1, span });
      out.push({
        kind: "sheet.structure",
        sheet: sh,
        action: "insert_cols",
        index: insertCol,
        at: insertCol,
        count: span,
      });
    }

    for (const op of ops) {
      if (!op || typeof op !== "object") continue;
      const kind = String(op.op || op.type || op.kind || "").trim();
      const sh = String(op.sheet || activeSheet || "");
      const shiftInfo = insertedSpanBySheet.get(sh);
      if (!shiftInfo) {
        out.push(op);
        continue;
      }
      const colOffset = shiftInfo.insertCol - shiftInfo.baseCol;
      if (kind === "sheet.write" && Array.isArray(op.cells)) {
        const shiftedCells = [];
        let hasRow1 = false;
        for (const c of op.cells) {
          const p = parseRef(String(c?.coord || "").trim().toUpperCase());
          if (!p) continue;
          if (p.row === 1) hasRow1 = true;
          shiftedCells.push({ ...c, coord: refOf(p.row, p.col + colOffset) });
        }
        if (!hasRow1 && sheetDataStore?.[sh]) {
          for (let offset = 0; offset < shiftInfo.span; offset += 1) {
            const origHeader = String(sheetDataStore[sh][refOf(1, shiftInfo.baseCol + offset)]?.value ?? "").trim();
            if (origHeader) {
              shiftedCells.unshift({ coord: refOf(1, shiftInfo.insertCol + offset), raw: `${origHeader} (AI 비교)` });
            }
          }
        }
        out.push({ ...op, kind: "sheet.write", sheet: sh, cells: shiftedCells });
      } else if (kind === "sheet.apply_range_formula" && op.range) {
        const box = parseRangeBox1(op.range);
        if (box) {
          const nextRange = formatSelectionA1({ r1: box.r1, r2: box.r2, c1: box.c1 + colOffset, c2: box.c2 + colOffset }, colName);
          out.push({ ...op, kind: "sheet.apply_range_formula", sheet: sh, range: nextRange });
        } else {
          out.push(op);
        }
      } else if (kind === "sheet.normalize_column" && op.range) {
        const box = parseRangeBox1(op.range);
        if (box) {
          const store = sheetDataStore?.[sh] || {};
          const area = (box.r2 - box.r1 + 1) * (box.c2 - box.c1 + 1);
          const headerCells = [];
          if (box.r1 > 1) {
            for (let c = box.c1; c <= box.c2; c += 1) {
              const hdr = String(store[refOf(1, c)]?.value ?? "").trim();
              if (hdr) headerCells.push({ coord: refOf(1, c + colOffset), raw: `${hdr} (AI 비교)` });
            }
          }
          // Delegate full-column comparisons (>1,024 rows or active session) via `compareColumn` to avoid silent truncation.
          if (options.hasSession === true || area > COMPARE_INLINE_MAX_CELLS) {
            if (headerCells.length > 0) {
              out.push({ kind: "sheet.write", sheet: sh, cells: headerCells });
            }
            out.push({
              ...op,
              kind: "sheet.normalize_column",
              sheet: sh,
              range: op.range,
              compareColumn: colName(box.c1 + colOffset),
            });
          } else {
            const copyCells = [...headerCells];
            for (let r = box.r1; r <= box.r2; r += 1) {
              for (let c = box.c1; c <= box.c2; c += 1) {
                const src = store[refOf(r, c)];
                if (!src) continue;
                const raw = String(src.formula || src.value || "");
                if (raw === "") continue;
                const norm = src.formula ? { value: raw } : applyJsNormalizer(raw, String(op.normalizer || ""));
                copyCells.push({ coord: refOf(r, c + colOffset), raw: norm.value });
              }
            }
            if (copyCells.length > 0) {
              out.push({ kind: "sheet.write", sheet: sh, cells: copyCells });
            } else {
              out.push({
                ...op,
                kind: "sheet.normalize_column",
                sheet: sh,
                range: op.range,
                compareColumn: colName(box.c1 + colOffset),
              });
            }
          }
        } else {
          out.push(op);
        }
      } else {
        out.push(op);
      }
    }
    return out;
  }

  function executeSheetDefineNamedRange(op, sheetName, locations, options = {}) {
    const name = String(op?.name || "").trim();
    const range = String(op?.range || "").trim().toUpperCase();
    if (!name || !/^[A-Za-z_\uAC00-\uD7A3][A-Za-z0-9_.\uAC00-\uD7A3]{0,63}$/.test(name)) {
      throw new Error("유효하지 않은 이름 정의 식별자입니다: " + name);
    }
    const box = parseRangeBox1(range);
    if (!box) throw new Error("유효하지 않은 이름 정의 범위입니다: " + range);
    const namesApi = host.__CONSORSOFFICE_SHEET_NAMES__;
    if (!options.dryRun && typeof namesApi?.define === "function") {
      namesApi.define(name, { sheet: sheetName, range });
    }
    locations?.push({ module: "SHEET", label: `${name} (${sheetName}!${range})`, sheet: sheetName, range });
  }

  function executeSheetSetValidation(op, sheetName, locations, options = {}) {
    const range = String(op?.range || "").trim().toUpperCase();
    const box = parseRangeBox1(range);
    if (!box) throw new Error("유효하지 않은 유효성 검사 범위입니다: " + range);
    const rawType = String(op?.validationType || op?.ruleType || op?.type || "list").trim();
    const normalizedType = rawType.toLowerCase() === "textlength" || rawType.toLowerCase() === "text_length"
      ? "textLength"
      : rawType.toLowerCase();
    const allowedTypes = new Set(["list", "whole", "decimal", "date", "textLength", "custom"]);
    if (!allowedTypes.has(normalizedType)) {
      throw new Error("지원하지 않는 유효성 검사 유형입니다: " + rawType);
    }
    const layout = host.__CONSORSOFFICE_SHEET_LAYOUT__;
    if (!options.dryRun && typeof layout?.setValidation === "function") {
      layout.setValidation(sheetName, range, {
        type: normalizedType,
        values: Array.isArray(op?.values) ? op.values.map((v) => String(v)) : undefined,
        min: op?.min,
        max: op?.max,
      });
    }
    locations?.push({ module: "SHEET", label: `${sheetName}!${range} 유효성 검사`, sheet: sheetName, range });
  }

  function extractFormulaDirectRefs(formula, defaultSheet) {
    const refs = [];
    if (typeof formula !== "string" || !formula.startsWith("=")) return refs;
    const { parseRef, refOf } = host.__CONSORSOFFICE_SHEET_REFS__;
    const re = /(?:(?:'([^']{1,31})'|([A-Za-z0-9_\uAC00-\uD7A3]{1,31}))!)?(\$?[A-Za-z]{1,3}\$?\d{1,7})(?::(\$?[A-Za-z]{1,3}\$?\d{1,7}))?/g;
    let m;
    while ((m = re.exec(formula)) !== null && refs.length < 128) {
      const sh = m[1] || m[2] || defaultSheet;
      const start = parseRef(m[3].replace(/\$/g, "").toUpperCase());
      if (!start) continue;
      if (!m[4]) {
        refs.push({ sheet: sh, coord: refOf(start.row, start.col) });
        continue;
      }
      const end = parseRef(m[4].replace(/\$/g, "").toUpperCase());
      if (!end) continue;
      const r1 = Math.min(start.row, end.row);
      const r2 = Math.max(start.row, end.row);
      const c1 = Math.min(start.col, end.col);
      const c2 = Math.max(start.col, end.col);
      for (let r = r1; r <= r2 && refs.length < 128; r += 1) {
        for (let c = c1; c <= c2 && refs.length < 128; c += 1) {
          refs.push({ sheet: sh, coord: refOf(r, c) });
        }
      }
    }
    return refs;
  }

  function traceSheetDependenciesTool(args, deps) {
    const sheetName = String(args?.sheet || deps?.getActiveSheetName?.() || "Sheet1").trim();
    const coord = String(args?.cell || args?.coord || "").trim().toUpperCase().replace(/\$/g, "");
    if (!coord) throw new Error("trace_sheet_dependencies: cell 또는 coord가 필요합니다.");
    const maxDepth = Math.min(16, Math.max(1, Number(args?.maxDepth) || 8));
    const store = deps?.sheetDataStore || {};
    const targetKey = `${sheetName}!${coord}`;

    const precedents = [];
    const seenPrec = new Set();
    let cycleDetected = false;

    const walkPrecedents = (sh, ref, depth, stack) => {
      if (depth > maxDepth || precedents.length >= 128) return;
      const key = `${sh}!${ref}`;
      if (stack.has(key)) {
        cycleDetected = true;
        return;
      }
      const entry = store[sh]?.[ref];
      const formula = String(entry?.formula || "");
      if (!formula.startsWith("=")) return;
      stack.add(key);
      for (const next of extractFormulaDirectRefs(formula, sh)) {
        const nextKey = `${next.sheet}!${next.coord}`;
        if (stack.has(nextKey)) {
          cycleDetected = true;
          continue;
        }
        if (!seenPrec.has(nextKey)) {
          seenPrec.add(nextKey);
          const cell = store[next.sheet]?.[next.coord];
          precedents.push({
            sheet: next.sheet,
            coord: next.coord,
            depth,
            formula: String(cell?.formula || ""),
            value: String(cell?.value ?? ""),
          });
        }
        walkPrecedents(next.sheet, next.coord, depth + 1, stack);
      }
      stack.delete(key);
    };

    walkPrecedents(sheetName, coord, 1, new Set());

    // Scan direct dependents across workbook sheets (bounded)
    const dependents = [];
    for (const sh of Object.keys(store)) {
      const cells = store[sh] || {};
      for (const cellCoord of Object.keys(cells)) {
        if (dependents.length >= 128) break;
        const f = String(cells[cellCoord]?.formula || "");
        if (!f.startsWith("=")) continue;
        const refs = extractFormulaDirectRefs(f, sh);
        if (refs.some((r) => `${r.sheet}!${r.coord}` === targetKey)) {
          dependents.push({
            sheet: sh,
            coord: cellCoord,
            formula: f,
            value: String(cells[cellCoord]?.value ?? ""),
          });
        }
      }
    }

    return {
      target: targetKey,
      formula: String(store[sheetName]?.[coord]?.formula || ""),
      precedents,
      dependents,
      cycleDetected,
    };
  }

  function executeExtendedSheetOp(kind, op, deps, options = {}) {
    const { sheetName, sheetDataStore, sheetRowCounts, locations } = deps;
    if (kind === "sheet.table") return executeSheetTable(op, sheetName, sheetDataStore, sheetRowCounts, locations, options);
    if (kind === "sheet.pivot") return executeSheetPivot(op, sheetName, sheetDataStore, sheetRowCounts, locations);
    if (kind === "sheet.cond_format") return executeSheetCondFormat(op, sheetName, locations);
    if (kind === "sheet.sort_filter") return executeSheetSortFilter(op, sheetName, sheetDataStore, locations);
    if (kind === "sheet.structure") return executeSheetStructure(op, sheetName, sheetDataStore, sheetRowCounts, locations, options);
    if (kind === "sheet.note") return executeSheetNote(op, sheetName, locations);
    if (kind === "sheet.add_sheet") return executeSheetAddSheet(op, sheetDataStore, sheetRowCounts, locations, options);
    if (kind === "sheet.delete_sheet") return executeSheetDeleteSheet(op, sheetDataStore, sheetRowCounts, locations, options);
    if (kind === "sheet.rename_sheet") return executeSheetRenameSheet(op, sheetDataStore, sheetRowCounts, locations, options);
    if (kind === "sheet.define_named_range") return executeSheetDefineNamedRange(op, sheetName, locations, options);
    if (kind === "sheet.set_validation") return executeSheetSetValidation(op, sheetName, locations, options);
    if (VECTOR_SHEET_KINDS.has(kind)) return executeVectorSheetOp(kind, op, deps, options);
    throw new Error("지원하지 않는 시트 작업입니다: " + kind);
  }

  const FORMULA_REF_FALLBACK_RE = /((?:'(?:[^']|'')+'|[A-Za-z0-9_가-힣.-]+)!)?(\$?[A-Za-z]{1,3}\$?\d{1,7}(?::\$?[A-Za-z]{1,3}\$?\d{1,7})?)/g;

  function extractFormulaCellRefs(formula, defaultSheet) {
    if (typeof formula !== "string" || !formula.startsWith("=")) return [];
    const { parseRef, refOf } = host.__CONSORSOFFICE_SHEET_REFS__;
    const sharedRe = host.__CONSORSOFFICE_SHEET_REF_TOKENS__?.TOKEN_RE;
    const activeRe = sharedRe && sharedRe.global ? sharedRe : FORMULA_REF_FALLBACK_RE;
    const out = [];
    const seen = new Set();
    for (const m of formula.matchAll(activeRe)) {
      const sheetPrefix = m[1] || "";
      const refToken = m[2] || "";
      if (!refToken) continue;
      if (host.__CONSORSOFFICE_SHEET_REF_TOKENS__?.isExternalSheetPrefix?.(sheetPrefix)) continue;
      const targetSheet = sheetPrefix ? unquoteSheetPrefix(sheetPrefix) : defaultSheet;
      if (!targetSheet) continue;
      const cleanToken = refToken.replace(/\$/g, "").toUpperCase();
      if (cleanToken.includes(":")) {
        const [a, b] = cleanToken.split(":");
        const p1 = parseRef(a);
        const p2 = parseRef(b);
        if (!p1 || !p2) continue;
        const r1 = Math.min(p1.row, p2.row), r2 = Math.max(p1.row, p2.row);
        const c1 = Math.min(p1.col, p2.col), c2 = Math.max(p1.col, p2.col);
        let added = 0;
        for (let r = r1; r <= r2 && added < 64; r += 1) {
          for (let c = c1; c <= c2 && added < 64; c += 1) {
            const coord = refOf(r, c);
            const key = `${targetSheet}!${coord}`;
            if (!seen.has(key)) {
              seen.add(key);
              out.push({ sheet: targetSheet, cell: coord, key });
              added += 1;
            }
          }
        }
      } else {
        const p = parseRef(cleanToken);
        if (!p) continue;
        const coord = refOf(p.row, p.col);
        const key = `${targetSheet}!${coord}`;
        if (!seen.has(key)) {
          seen.add(key);
          out.push({ sheet: targetSheet, cell: coord, key });
        }
      }
    }
    return out;
  }

  function formatTraceLines(res) {
    const lines = [`[수식 참조 추적] ${res.sheet}!${res.cell}`];
    if (res.formula) lines.push(`수식: ${res.formula} (값: ${res.value ?? ""})`);
    else lines.push(`값: ${res.value ?? ""}`);
    if (Array.isArray(res.precedents) && res.precedents.length > 0) {
      lines.push(`선행 셀(${res.precedents.length}): ${res.precedents.slice(0, 32).join(", ")}`);
    }
    if (Array.isArray(res.dependents) && res.dependents.length > 0) {
      lines.push(`종속 셀(${res.dependents.length}): ${res.dependents.slice(0, 32).join(", ")}`);
    }
    if (Array.isArray(res.crossSheetRefs) && res.crossSheetRefs.length > 0) {
      lines.push(`다른 시트 참조(${res.crossSheetRefs.length}): ${res.crossSheetRefs.slice(0, 32).join(", ")}`);
    }
    if (res.truncated) lines.push("(결과 상한으로 일부 생략)");
    return lines;
  }

  async function traceSheetPrecedentsTool(args, deps) {
    const { sheetDataStore, getActiveSheetName, getSheetController, sheetStoreHelpers } = deps;
    const { parseRef, refOf } = host.__CONSORSOFFICE_SHEET_REFS__;
    const sc = getSheetController?.();
    const active = getActiveSheetName();
    if (sc && (!args.sheet || args.sheet === active)) {
      sheetDataStore[active] = sc.snapshotDomSheetCells();
    }
    const sheet = String(args.sheet || active || "").trim();
    const rawCell = String(args.cell || "").trim().toUpperCase().replace(/^[^!]+!/, "").replace(/\$/g, "");
    const parsedCell = parseRef(rawCell);
    if (!parsedCell) {
      return { ok: false, sheet, cell: rawCell, error: "유효하지 않은 셀 좌표입니다.", lines: ["유효하지 않은 셀 좌표입니다."] };
    }
    const cell = refOf(parsedCell.row, parsedCell.col);
    const maxDepth = Math.max(1, Math.min(5, Math.floor(Number(args.maxDepth) || 2)));
    const store = sc?.store || sheetStoreHelpers || null;

    if (typeof store?.tracePrecedents === "function") {
      try {
        const res = await store.tracePrecedents({ sheet, cell, maxDepth }, sheetDataStore);
        const ans = res?.ok && res.answer ? res.answer : (res?.ok ? res : null);
        if (ans && ans.ok !== false) {
          return { ...ans, viaSession: true, lines: formatTraceLines(ans) };
        }
      } catch {
        // Fall through to deterministic JS tracer
      }
    }

    const MAX_TRACE_NODES = 256;
    const rootRec = sheetDataStore?.[sheet]?.[cell];
    const rootFormula = String(rootRec?.formula || "");
    const rootValue = String(rootRec?.value ?? "");
    const precedents = [];
    const seenPrec = new Set([`${sheet}!${cell}`]);
    const crossSheetSet = new Set();
    let truncated = false;

    const queue = [{ sheet, cell, depth: 0 }];
    while (queue.length > 0) {
      const cur = queue.shift();
      if (cur.depth >= maxDepth) continue;
      const rec = sheetDataStore?.[cur.sheet]?.[cur.cell];
      const f = String(rec?.formula || "");
      if (!f.startsWith("=")) continue;
      for (const ref of extractFormulaCellRefs(f, cur.sheet)) {
        if (ref.sheet !== sheet) crossSheetSet.add(ref.key);
        if (seenPrec.has(ref.key)) continue;
        if (precedents.length >= MAX_TRACE_NODES) {
          truncated = true;
          break;
        }
        seenPrec.add(ref.key);
        precedents.push(ref.key);
        queue.push({ sheet: ref.sheet, cell: ref.cell, depth: cur.depth + 1 });
      }
      if (truncated) break;
    }

    const dependents = [];
    const seenDep = new Set();
    let scannedCells = 0;
    const targetKey = `${sheet}!${cell}`;
    for (const sName of Object.keys(sheetDataStore || {})) {
      const sMap = sheetDataStore[sName] || {};
      for (const coord of Object.keys(sMap)) {
        scannedCells += 1;
        if (scannedCells > 50000) {
          truncated = true;
          break;
        }
        const rec = sMap[coord];
        const f = String(rec?.formula || "");
        if (!f.startsWith("=")) continue;
        const refs = extractFormulaCellRefs(f, sName);
        if (refs.some((r) => r.key === targetKey)) {
          const depKey = `${sName}!${coord}`;
          if (!seenDep.has(depKey) && depKey !== targetKey) {
            if (dependents.length >= MAX_TRACE_NODES) {
              truncated = true;
              break;
            }
            seenDep.add(depKey);
            dependents.push(depKey);
            if (sName !== sheet) crossSheetSet.add(depKey);
          }
        }
      }
      if (truncated) break;
    }

    const out = {
      ok: true,
      viaSession: false,
      sheet,
      cell,
      formula: rootFormula,
      value: rootValue,
      precedents,
      dependents,
      crossSheetRefs: Array.from(crossSheetSet),
      truncated,
    };
    return { ...out, lines: formatTraceLines(out) };
  }

  function formatAnomalyLines(res) {
    const lines = [`[시트 이상 탐지] ${res.sheet}!${res.range} · 총 ${Number(res.totalAnomalies) || 0}건`];
    const dups = Array.isArray(res.duplicates) ? res.duplicates : [];
    const fmts = Array.isArray(res.formatMismatches) ? res.formatMismatches : [];
    const outs = Array.isArray(res.outliers) ? res.outliers : [];
    if (dups.length > 0) {
      lines.push(`중복(${dups.length}건): ${dups.slice(0, 8).map((d) => `${d.row ?? d.cell ?? "?"}행(${d.key ?? d.value ?? ""})`).join(", ")}`);
    }
    if (fmts.length > 0) {
      lines.push(`서식·타입 불일치(${fmts.length}건): ${fmts.slice(0, 8).map((f) => `${f.cell || "?"}(${f.reason || f.kind || ""})`).join(", ")}`);
    }
    if (outs.length > 0) {
      lines.push(`수치 이상치(${outs.length}건): ${outs.slice(0, 8).map((o) => `${o.cell || "?"}=${o.value ?? ""}`).join(", ")}`);
    }
    if (res.truncated) lines.push("(검사 상한으로 일부 생략)");
    return lines;
  }

  async function detectSheetAnomaliesTool(args, deps) {
    const { sheetDataStore, getActiveSheetName, getSheetController, sheetStoreHelpers } = deps;
    const { colIndex, colName, refOf } = host.__CONSORSOFFICE_SHEET_REFS__;
    const sc = getSheetController?.();
    const active = getActiveSheetName();
    if (sc && (!args.sheet || args.sheet === active)) {
      sheetDataStore[active] = sc.snapshotDomSheetCells();
    }
    const sheet = String(args.sheet || active || "").trim();
    const rawRange = String(args.range || "").trim().toUpperCase().replace(/^[^!]+!/, "");
    const box = parseRangeBox1(rawRange);
    if (!box) {
      return { ok: false, sheet, range: rawRange, error: "유효하지 않은 범위입니다.", lines: ["유효하지 않은 범위입니다."] };
    }
    const method = ["all", "duplicates", "format", "outliers"].includes(String(args.method || "all"))
      ? String(args.method || "all")
      : "all";
    const keyColumn = typeof args.keyColumn === "string" && args.keyColumn.trim() ? args.keyColumn.trim() : undefined;
    const store = sc?.store || sheetStoreHelpers || null;

    if (typeof store?.detectAnomalies === "function") {
      try {
        const res = await store.detectAnomalies(
          { sheet, range: rawRange, ...(keyColumn ? { keyColumn } : {}), method },
          sheetDataStore,
        );
        const ans = res?.ok && res.answer ? res.answer : (res?.ok ? res : null);
        if (ans && ans.ok !== false) {
          return { ...ans, viaSession: true, lines: formatAnomalyLines(ans) };
        }
      } catch {
        // Fall through to deterministic JS anomaly scanner
      }
    }

    const MAX_SCAN_CELLS = 100000;
    const MAX_PER_KIND = 128;
    const cols = box.c2 - box.c1 + 1;
    const rows = box.r2 - box.r1 + 1;
    let truncated = false;
    let maxRow = box.r2;
    if (rows * cols > MAX_SCAN_CELLS) {
      maxRow = box.r1 + Math.max(1, Math.floor(MAX_SCAN_CELLS / Math.max(1, cols))) - 1;
      truncated = true;
    }
    const map = sheetDataStore?.[sheet] || {};
    const headerNames = new Map();
    let headerTextCount = 0;
    for (let c = box.c1; c <= box.c2; c += 1) {
      const v = String(map[refOf(box.r1, c)]?.value ?? "").trim();
      headerNames.set(c, v);
      if (v && !Number.isFinite(Number(v.replace(/,/g, "")))) headerTextCount += 1;
    }
    const hasHeader = maxRow > box.r1 && headerTextCount >= Math.max(1, Math.ceil(cols / 2));
    const dataStart = hasHeader ? box.r1 + 1 : box.r1;

    let keyColIdx = null;
    if (keyColumn) {
      for (const [c, hdr] of headerNames.entries()) {
        if (hdr && hdr.toLowerCase() === keyColumn.toLowerCase()) {
          keyColIdx = c;
          break;
        }
      }
      if (keyColIdx === null && /^[A-Za-z]{1,3}$/.test(keyColumn)) {
        const idx = colIndex(keyColumn.toUpperCase());
        if (idx >= box.c1 && idx <= box.c2) keyColIdx = idx;
      }
    }

    const duplicates = [];
    const formatMismatches = [];
    const outliers = [];
    const seenKeys = new Map();
    const colNumeric = new Map();
    const colText = new Map();
    let scannedRows = 0;
    let scannedCells = 0;

    for (let r = dataStart; r <= maxRow; r += 1) {
      scannedRows += 1;
      const rowVals = [];
      let nonEmpty = false;
      for (let c = box.c1; c <= box.c2; c += 1) {
        scannedCells += 1;
        const ref = refOf(r, c);
        const rec = map[ref];
        const rawVal = String(rec?.value ?? "");
        const trimmed = rawVal.trim();
        rowVals.push(trimmed);
        if (trimmed !== "") nonEmpty = true;

        if (method === "all" || method === "format") {
          if (rawVal !== "" && (rawVal !== trimmed || /\s{2,}/.test(trimmed))) {
            if (formatMismatches.length < MAX_PER_KIND) {
              formatMismatches.push({ cell: ref, value: rawVal, reason: "불필요한 공백" });
            } else truncated = true;
          } else if (FORMULA_ERROR_CODES.has(trimmed.toUpperCase())) {
            if (formatMismatches.length < MAX_PER_KIND) {
              formatMismatches.push({ cell: ref, value: rawVal, reason: "수식 오류" });
            } else truncated = true;
          }
        }
        if (trimmed !== "") {
          const cleanNumStr = trimmed.replace(/[₩$€£¥,\s]/g, "");
          const n = Number(cleanNumStr);
          if (rec?.t !== "s" && cleanNumStr !== "" && Number.isFinite(n)) {
            if (!colNumeric.has(c)) colNumeric.set(c, []);
            colNumeric.get(c).push({ row: r, cell: ref, value: n });
          } else {
            if (!colText.has(c)) colText.set(c, []);
            colText.get(c).push({ row: r, cell: ref, value: trimmed });
          }
        }
      }
      if (!nonEmpty) continue;
      if (method === "all" || method === "duplicates") {
        const keyVal = keyColIdx !== null ? rowVals[keyColIdx - box.c1] : rowVals.join("\u001F");
        if (keyVal !== "") {
          if (seenKeys.has(keyVal)) {
            if (duplicates.length < MAX_PER_KIND) {
              duplicates.push({
                row: r,
                firstRow: seenKeys.get(keyVal),
                column: keyColIdx !== null ? colName(keyColIdx) : undefined,
                key: keyVal,
              });
            } else truncated = true;
          } else {
            seenKeys.set(keyVal, r);
          }
        }
      }
    }

    // Type-mismatch check on numeric-majority columns
    if (method === "all" || method === "format") {
      for (const [c, nums] of colNumeric.entries()) {
        const texts = colText.get(c) || [];
        if (nums.length >= 3 && texts.length > 0 && texts.length < nums.length) {
          for (const t of texts) {
            if (formatMismatches.length < MAX_PER_KIND) {
              formatMismatches.push({ cell: t.cell, value: t.value, reason: "숫자 열 내 문자열 혼입" });
            } else {
              truncated = true;
              break;
            }
          }
        }
      }
    }

    // IQR / Z-score numeric outlier detection
    if (method === "all" || method === "outliers") {
      for (const [, nums] of colNumeric.entries()) {
        if (nums.length < 4) continue;
        const vals = nums.map((x) => x.value).sort((a, b) => a - b);
        const q1 = vals[Math.floor((vals.length - 1) * 0.25)];
        const q3 = vals[Math.floor((vals.length - 1) * 0.75)];
        const iqr = q3 - q1;
        const loFence = q1 - 1.5 * iqr;
        const hiFence = q3 + 1.5 * iqr;
        const mean = vals.reduce((acc, v) => acc + v, 0) / vals.length;
        const variance = vals.reduce((acc, v) => acc + (v - mean) ** 2, 0) / vals.length;
        const std = Math.sqrt(variance);
        for (const item of nums) {
          const z = std > 0 ? Math.abs((item.value - mean) / std) : 0;
          const isIqrOut = iqr > 0 && (item.value < loFence || item.value > hiFence);
          const isZOut = std > 0 && z >= 2.5;
          if (isIqrOut || isZOut) {
            if (outliers.length < MAX_PER_KIND) {
              outliers.push({ cell: item.cell, value: item.value, zScore: Math.round(z * 100) / 100 });
            } else {
              truncated = true;
              break;
            }
          }
        }
      }
    }

    const out = {
      ok: true,
      viaSession: false,
      sheet,
      range: rawRange,
      scannedRows,
      scannedCells,
      duplicates,
      formatMismatches,
      outliers,
      totalAnomalies: duplicates.length + formatMismatches.length + outliers.length,
      truncated,
    };
    return { ...out, lines: formatAnomalyLines(out) };
  }

  host.__CONSORSOFFICE_COPILOT_SHEET_OPS__ = Object.freeze({
    EXTENDED_SHEET_KINDS,
    VECTOR_SHEET_KINDS,
    FORMULA_ERROR_CODES,
    MAX_SESSION_MIRROR_CELLS,
    freezeSelection,
    parseRangeBox1,
    normalizeBoundsBox1,
    shiftFormulaRelativeRows,
    applyJsNormalizer,
    remapFormulaForStructureEdit,
    executeExtendedSheetOp,
    executeVectorSheetOp,
    syncVisibleViewportFromSession,
    getSessionBackedRanges,
    isSessionBackedCell,
    clearSessionBackedRanges,
    getSessionMirrorGeneration,
    toSideBySideCompareOps,
    previewEntryForExtendedSheetOp,
    computeSheetFingerprint,
    collectSheetFormulaErrors,
    readSheetRangeTool,
    findSheetCellsTool,
    traceSheetDependenciesTool,
    traceSheetPrecedentsTool,
    detectSheetAnomaliesTool,
  });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
