(function (host) {
  "use strict";

  // Dynamic pivot table model, schema validation, single-pass O(R) grouping fallback, and tabular sheet
  // cell layout (PD-255). Shares the `"pivots"` JSON contract with the workbook format decoder/writer and
  // the `"pivot"` session action of `evaluate_sheet`.

  const rules = host.__CONSORSOFFICE_SHEET_RULES__;

  const MAX_PIVOTS_PER_SHEET = 32;
  const MAX_PIVOTS_TOTAL = 128;
  const MAX_PIVOT_FIELDS = 256;
  const MAX_PIVOT_AXIS_FIELDS = 16;
  const MAX_PIVOT_VALUE_FIELDS = 16;
  const MAX_PIVOT_FILTERS = 64;
  const MAX_PIVOT_CELLS = 250000;
  const MAX_SLICERS_PER_PIVOT = 32;
  const MAX_FILTER_VALUES = 2000;
  const MAX_NAME_LEN = 255;
  const MAX_POS = 65535;
  const MIN_SLICER_DIM = 80;
  const MAX_SLICER_DIM = 2000;
  const TUPLE_SEP = "\u001f";
  const PIVOT_SUBTOTALS = new Set(["top", "bottom", "none"]);
  const PIVOT_GRAND_TOTALS = new Set(["rowsAndColumns", "rows", "columns", "off"]);
  const PIVOT_REPORT_LAYOUTS = new Set(["compact", "outline", "tabular"]);
  const PIVOT_LAYOUT_DEFAULTS = Object.freeze({
    subtotals: "top",
    includeFiltered: false,
    grandTotals: "rowsAndColumns",
    reportLayout: "compact",
    repeatLabels: false,
    blankRows: false,
  });
  const PIVOT_OPTIONS_DEFAULTS = Object.freeze({
    mergeLabels: false,
    indent: 1,
    filterAreaDisplay: "rowFirst",
    filterFieldsPerColumn: 0,
    showErrorValue: false,
    errorValue: "",
    showBlankCells: true,
    blankCellValue: "",
    autoFitColumns: false,
    preserveFormatting: true,
    showRowGrandTotals: true,
    showColumnGrandTotals: true,
    filterPageItemsSubtotals: false,
    allowMultipleFilters: false,
    useCustomLists: true,
    showExpandCollapse: true,
    showContextualTooltips: true,
    showPropertiesInTooltips: true,
    showFieldCaptions: true,
    classicLayout: false,
    showItemsNoDataRows: false,
    showItemsNoDataColumns: false,
    showLabelsNoField: true,
    fieldListSort: "ascending",
    printExpandCollapse: false,
    printRepeatRowLabels: false,
    printTitles: false,
    saveSourceData: true,
    enableShowDetails: true,
    refreshOnOpen: true,
    retainDeletedItems: false,
    itemsToRetain: "none",
    enableEditInValueArea: false,
    altTitle: "",
    altDescription: "",
  });
  const PIVOT_FILTER_AREA_DISPLAYS = new Set(["rowFirst", "columnFirst"]);
  const PIVOT_FIELD_LIST_SORTS = new Set(["ascending", "dataSource"]);
  const PIVOT_ITEMS_TO_RETAIN = new Set(["none", "automatic", "max"]);
  const MAX_PIVOT_ITEM_CACHE = 5000;
  const MAX_PIVOT_COLLAPSED = 1000;
  const PIVOT_ITEMS_TO_RETAIN_LIMITS = Object.freeze({ none: 0, automatic: 1000, max: MAX_PIVOT_ITEM_CACHE });
  const pivotRowItemsByObject = new WeakMap();
  const pivotToggleMapByObject = new WeakMap();
  const pivotTooltipMapByObject = new WeakMap();
  const pivotDetailMapByObject = new WeakMap();
  const MAX_PIVOT_ADDED_ITEMS = 5000;
  // Built-in custom lists (Korean and English weekday and month names), used when `useCustomLists` orders items.
  const PIVOT_CUSTOM_LISTS = Object.freeze([
    Object.freeze(["일요일", "월요일", "화요일", "수요일", "목요일", "금요일", "토요일"]),
    Object.freeze(["1월", "2월", "3월", "4월", "5월", "6월", "7월", "8월", "9월", "10월", "11월", "12월"]),
    Object.freeze(["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]),
    Object.freeze(["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]),
    Object.freeze(["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]),
    Object.freeze(["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]),
  ]);
  // Blank item keys stay in the model and files as `(Blank)`; the Korean UI shows the display label.
  const PIVOT_BLANK_KEY = "(Blank)";
  const PIVOT_BLANK_DISPLAY = "(비어 있음)";
  const PIVOT_BLANK_ITEM_TEXTS = new Set(["", PIVOT_BLANK_KEY, "(빈 셀)", PIVOT_BLANK_DISPLAY]);
  const MAX_CUSTOM_LISTS = 20;
  const MAX_CUSTOM_LIST_ITEMS = 255;

  function isPivotBlankText(value) {
    return PIVOT_BLANK_ITEM_TEXTS.has(String(value ?? "").trim());
  }

  function canonicalPivotItem(value) {
    const text = String(value ?? "");
    const trimmed = text.trim();
    return trimmed !== "" && PIVOT_BLANK_ITEM_TEXTS.has(trimmed) ? PIVOT_BLANK_KEY : text;
  }

  function pivotItemDisplay(value) {
    const text = String(value ?? "");
    return isPivotBlankText(text) && text.trim() !== "" ? PIVOT_BLANK_DISPLAY : text;
  }

  function cleanCustomListSource(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    for (const list of raw) {
      if (out.length >= MAX_CUSTOM_LISTS) break;
      if (!Array.isArray(list)) continue;
      const items = [];
      for (const item of list) {
        if (items.length >= MAX_CUSTOM_LIST_ITEMS) break;
        const text = typeof item === "string" ? item.trim() : "";
        if (text) items.push(text);
      }
      if (items.length > 0) out.push(items);
    }
    return out;
  }

  // Sort list candidates in priority order: workbook lists, then global settings lists, then built-in.
  // User lists apply from one matching item; built-in lists need at least two matching items so a
  // single weekday or month name in data does not accidentally jump ahead.
  function customListCandidates() {
    const api = host.__CONSORSOFFICE_OFFICE_OPTIONS__;
    const workbook = cleanCustomListSource(
      typeof api?.sheetWorkbookCustomLists === "function" ? api.sheetWorkbookCustomLists() : []
    );
    const global = cleanCustomListSource(
      typeof api?.sheetCustomLists === "function" ? api.sheetCustomLists() : []
    );
    const out = [];
    const seen = new Set();
    const entries = [
      ...workbook.map((list) => ({ list, builtin: false })),
      ...global.map((list) => ({ list, builtin: false })),
      ...PIVOT_CUSTOM_LISTS.map((list) => ({ list, builtin: true })),
    ];
    for (const { list, builtin } of entries) {
      const key = list.map((item) => String(item).trim().toLowerCase()).join("\u001f");
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ items: list.map((item) => String(item)), minMatches: builtin ? 2 : 1 });
    }
    return out;
  }

  const AGG_KINDS = Object.freeze(["sum", "average", "count", "min", "max"]);
  const AGG_SET = new Set(AGG_KINDS);
  const AGG_LABELS = Object.freeze({
    sum: "합계",
    average: "평균",
    count: "개수",
    min: "최소",
    max: "최대",
  });

  const ERROR_TEXTS = new Set(["#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#N/A", "#NUM!", "#SPILL!", "#CALC!", "#CONNECT!", "#BLOCKED!"]);
  // An aggregation over an error value is that error, written as its literal (the engine sends it as a string).
  const numberText = (n) => {
    if (typeof n === "number") return Number.isFinite(n) ? String(Math.round(n * 1e10) / 1e10) : "";
    return typeof n === "string" && ERROR_TEXTS.has(n) ? n : "";
  };

  function aggLabelOf(agg) {
    return AGG_LABELS[agg] || AGG_LABELS.sum;
  }

  function defaultValueFieldName(agg, fieldName) {
    return aggLabelOf(agg) + ": " + (fieldName || "값");
  }

  function trimChars(raw, maxChars) {
    const s = String(raw ?? "").trim();
    const chars = Array.from(s);
    return chars.length > maxChars ? chars.slice(0, maxChars).join("") : s;
  }

  function isPlainObject(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
  }

  function hasForbiddenControl(text) {
    return /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(text);
  }

  function checkedText(raw, label, maxChars = MAX_NAME_LEN) {
    if (typeof raw !== "string") throw new Error("피벗 " + label + " 값은 문자열이어야 합니다.");
    if (hasForbiddenControl(raw)) throw new Error("피벗 " + label + " 값에 허용되지 않는 제어 문자가 있습니다.");
    return trimChars(raw, maxChars);
  }

  function strictBool(raw, label, fallback) {
    if (raw === undefined || raw === null) return fallback;
    if (typeof raw !== "boolean") throw new Error("피벗 " + label + " 값은 참/거짓이어야 합니다.");
    return raw;
  }

  function strictIntInRange(raw, min, max, label) {
    if (!Number.isInteger(raw) || raw < min || raw > max) {
      throw new Error("유효하지 않은 피벗 " + label + " 값입니다.");
    }
    return raw;
  }

  function isValidSlicerSpec(slicer, maxCol) {
    return Boolean(
      isPlainObject(slicer) &&
        Number.isInteger(slicer.col) &&
        slicer.col >= 0 &&
        slicer.col < maxCol &&
        typeof slicer.caption === "string" &&
        slicer.caption.trim() !== "" &&
        Array.from(slicer.caption).length <= MAX_NAME_LEN &&
        !hasForbiddenControl(slicer.caption) &&
        Number.isInteger(slicer.left) &&
        slicer.left >= 0 &&
        slicer.left <= MAX_POS &&
        Number.isInteger(slicer.top) &&
        slicer.top >= 0 &&
        slicer.top <= MAX_POS &&
        Number.isInteger(slicer.width) &&
        slicer.width >= MIN_SLICER_DIM &&
        slicer.width <= MAX_SLICER_DIM &&
        Number.isInteger(slicer.height) &&
        slicer.height >= MIN_SLICER_DIM &&
        slicer.height <= MAX_SLICER_DIM &&
        typeof slicer.multiSelect === "boolean"
    );
  }

  function parseSingleBox0(rawRange) {
    const text = String(rawRange || "").trim();
    if (!text) return null;
    const parts = text.includes(":") ? text : text + ":" + text;
    const boxes = rules.parseRanges(parts);
    return boxes && boxes.length === 1 ? boxes[0] : null;
  }

  function normalizeRangeA1(rawRange) {
    const box = parseSingleBox0(rawRange);
    return box ? rules.formatRanges([box]) : "";
  }

  function checkNonNegInt(val, label) {
    if (!Number.isInteger(val) || val < 0 || val >= 16384) {
      throw new Error("유효하지 않은 피벗 " + label + " 열 번호입니다.");
    }
    return val;
  }

  function normalizeFieldIndexList(raw, label) {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) throw new Error("피벗 " + label + " 필드 목록은 배열이어야 합니다.");
    if (raw.length > MAX_PIVOT_AXIS_FIELDS) throw new Error("피벗 필드 개수가 허용 한도를 초과했습니다.");
    const seen = new Set();
    const out = [];
    for (const item of raw) {
      const idx = checkNonNegInt(item, label);
      if (!seen.has(idx)) {
        seen.add(idx);
        out.push(idx);
      }
    }
    return out;
  }

  function normalizeValueFields(raw, fieldNames, allowEmpty = false) {
    if (allowEmpty && (raw === undefined || raw === null)) return [];
    if (!Array.isArray(raw) || (!allowEmpty && raw.length === 0)) {
      throw new Error("피벗 값 필드는 최소 1개 이상이어야 합니다.");
    }
    if (raw.length === 0) return [];
    if (raw.length > MAX_PIVOT_VALUE_FIELDS) {
      throw new Error("피벗 값 필드 개수가 허용 한도를 초과했습니다.");
    }
    return raw.map((vf) => {
      if (!isPlainObject(vf)) throw new Error("피벗 값 필드 항목이 올바르지 않습니다.");
      const col = checkNonNegInt(vf.col, "값");
      const agg = vf.agg === undefined || vf.agg === null || vf.agg === "" ? "sum" : vf.agg;
      if (typeof agg !== "string" || !AGG_SET.has(agg)) {
        throw new Error("피벗 집계는 sum, average, count, min, max 중 하나입니다.");
      }
      const fallback = defaultValueFieldName(agg, fieldNames[col]);
      const name = vf.name === undefined || vf.name === null ? fallback : checkedText(vf.name, "값 필드 이름") || fallback;
      return { col, agg, name };
    });
  }

  function normalizePivotLayout(raw) {
    const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    return {
      subtotals: PIVOT_SUBTOTALS.has(src.subtotals) ? src.subtotals : PIVOT_LAYOUT_DEFAULTS.subtotals,
      includeFiltered: src.includeFiltered === true,
      grandTotals: PIVOT_GRAND_TOTALS.has(src.grandTotals) ? src.grandTotals : PIVOT_LAYOUT_DEFAULTS.grandTotals,
      reportLayout: PIVOT_REPORT_LAYOUTS.has(src.reportLayout) ? src.reportLayout : PIVOT_LAYOUT_DEFAULTS.reportLayout,
      repeatLabels: src.repeatLabels === true,
      blankRows: src.blankRows === true,
    };
  }

  function normalizePivotItemCache(raw, arity) {
    if (!Array.isArray(raw) || arity <= 0) return [];
    const out = [];
    const seen = new Set();
    for (const item of raw) {
      if (out.length >= MAX_PIVOT_ITEM_CACHE) break;
      if (!Array.isArray(item)) continue;
      const tuple = [];
      let ok = true;
      for (let i = 0; i < arity; i += 1) {
        const value = item[i];
        if (typeof value !== "string" || hasForbiddenControl(value)) {
          ok = false;
          break;
        }
        tuple.push(trimChars(value, MAX_NAME_LEN));
      }
      if (!ok) continue;
      const key = JSON.stringify(tuple);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(tuple);
    }
    return out;
  }

  function normalizePivotCollapsed(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    const seen = new Set();
    for (const item of raw) {
      if (out.length >= MAX_PIVOT_COLLAPSED) break;
      if (typeof item !== "string" || hasForbiddenControl(item)) continue;
      if (Array.from(item).length > MAX_NAME_LEN * MAX_PIVOT_AXIS_FIELDS) continue;
      if (!item || seen.has(item)) continue;
      seen.add(item);
      out.push(item);
    }
    return out;
  }

  function normalizePivotOptions(raw) {
    const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    const d = PIVOT_OPTIONS_DEFAULTS;
    const bool = (k) => (typeof src[k] === "boolean" ? src[k] : d[k]);
    const text = (k, max, fallback) => {
      if (typeof src[k] !== "string" || hasForbiddenControl(src[k])) return fallback;
      return trimChars(src[k], max);
    };
    const int = (k, min, max) =>
      Number.isInteger(src[k]) && src[k] >= min && src[k] <= max ? src[k] : d[k];
    return {
      mergeLabels: bool("mergeLabels"),
      indent: int("indent", 0, 250),
      filterAreaDisplay: PIVOT_FILTER_AREA_DISPLAYS.has(src.filterAreaDisplay) ? src.filterAreaDisplay : d.filterAreaDisplay,
      filterFieldsPerColumn: int("filterFieldsPerColumn", 0, 1000),
      showErrorValue: bool("showErrorValue"),
      errorValue: text("errorValue", MAX_NAME_LEN, d.errorValue),
      showBlankCells: bool("showBlankCells"),
      blankCellValue: text("blankCellValue", MAX_NAME_LEN, d.blankCellValue),
      autoFitColumns: bool("autoFitColumns"),
      preserveFormatting: bool("preserveFormatting"),
      showRowGrandTotals: bool("showRowGrandTotals"),
      showColumnGrandTotals: bool("showColumnGrandTotals"),
      filterPageItemsSubtotals: bool("filterPageItemsSubtotals"),
      allowMultipleFilters: bool("allowMultipleFilters"),
      useCustomLists: bool("useCustomLists"),
      showExpandCollapse: bool("showExpandCollapse"),
      showContextualTooltips: bool("showContextualTooltips"),
      showPropertiesInTooltips: bool("showPropertiesInTooltips"),
      showFieldCaptions: bool("showFieldCaptions"),
      classicLayout: bool("classicLayout"),
      showItemsNoDataRows: bool("showItemsNoDataRows"),
      showItemsNoDataColumns: bool("showItemsNoDataColumns"),
      showLabelsNoField: bool("showLabelsNoField"),
      fieldListSort: PIVOT_FIELD_LIST_SORTS.has(src.fieldListSort) ? src.fieldListSort : d.fieldListSort,
      printExpandCollapse: bool("printExpandCollapse"),
      printRepeatRowLabels: bool("printRepeatRowLabels"),
      printTitles: bool("printTitles"),
      saveSourceData: bool("saveSourceData"),
      enableShowDetails: bool("enableShowDetails"),
      refreshOnOpen: bool("refreshOnOpen"),
      retainDeletedItems: bool("retainDeletedItems"),
      itemsToRetain: PIVOT_ITEMS_TO_RETAIN.has(src.itemsToRetain) ? src.itemsToRetain : d.itemsToRetain,
      enableEditInValueArea: bool("enableEditInValueArea"),
      altTitle: text("altTitle", 255, d.altTitle),
      altDescription: text("altDescription", 4096, d.altDescription),
    };
  }

  // Stored pivot options keep both alternative-text fields and only the other options that differ from defaults.
  function compactPivotOptions(raw) {
    const o = normalizePivotOptions(raw);
    const d = PIVOT_OPTIONS_DEFAULTS;
    const out = { altTitle: o.altTitle, altDescription: o.altDescription };
    for (const key of Object.keys(d)) {
      if (key === "altTitle" || key === "altDescription") continue;
      if (o[key] !== d[key]) out[key] = o[key];
    }
    return out;
  }

  function normalizeFilters(raw, allowMultiple = false) {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) throw new Error("피벗 필터 목록은 배열이어야 합니다.");
    if (raw.length > MAX_PIVOT_FILTERS) throw new Error("피벗 필터 개수가 허용 한도를 초과했습니다.");
    const byCol = new Map();
    const all = [];
    for (const f of raw) {
      if (!isPlainObject(f)) throw new Error("피벗 필터 항목이 올바르지 않습니다.");
      const col = checkNonNegInt(f.col, "필터");
      if (f.values !== undefined && f.values !== null && !Array.isArray(f.values)) {
        throw new Error("피벗 필터 값 목록은 배열이어야 합니다.");
      }
      const vals = Array.isArray(f.values) ? f.values : [];
      if (vals.length > MAX_FILTER_VALUES) {
        throw new Error("피벗 필터 선택 항목 수가 허용 한도를 초과했습니다.");
      }
      const entry = {
        col,
        values: vals.map((v) => {
          if (typeof v !== "string") throw new Error("피벗 필터 값은 문자열이어야 합니다.");
          if (hasForbiddenControl(v)) throw new Error("피벗 필터 값에 허용되지 않는 제어 문자가 있습니다.");
          return v;
        }),
        blank: strictBool(f.blank, "필터 blank", false),
      };
      if (allowMultiple) all.push(entry);
      else byCol.set(col, entry);
    }
    return allowMultiple ? all : [...byCol.values()];
  }

  // The filters the pivot engine applies: multiple conditions on one field are kept only when
  // `allowMultipleFilters` is on; otherwise the last condition for each field replaces the earlier ones.
  function effectivePivotFilters(filters, options) {
    const list = Array.isArray(filters) ? filters : [];
    if (normalizePivotOptions(options).allowMultipleFilters) return list.map((f) => ({ ...f }));
    const byCol = new Map();
    for (const f of list) byCol.set(f.col, f);
    return [...byCol.values()].map((f) => ({ ...f }));
  }

  // Report-filter area geometry: each filter takes two cells (caption and summary). Row-first fills a
  // column before moving to the next pair of columns; column-first fills a row before wrapping down.
  function pivotFilterPositions(filterCount, options) {
    const o = normalizePivotOptions(options);
    const per = o.filterFieldsPerColumn > 0 ? o.filterFieldsPerColumn : Math.max(1, filterCount);
    const positions = [];
    let rows = 0;
    let cols = 0;
    for (let fi = 0; fi < filterCount; fi += 1) {
      let rowOff;
      let colOff;
      if (o.filterAreaDisplay === "columnFirst") {
        rowOff = Math.floor(fi / per);
        colOff = (fi % per) * 2;
      } else {
        rowOff = fi % per;
        colOff = Math.floor(fi / per) * 2;
      }
      positions.push({ rowOff, colOff });
      rows = Math.max(rows, rowOff + 1);
      cols = Math.max(cols, colOff + 2);
    }
    return { positions, rows, cols };
  }

  function pivotFilterAreaRows(filterCount, options) {
    return filterCount > 0 ? pivotFilterPositions(filterCount, options).rows : 0;
  }

  function normalizeSlicers(raw, fieldNames, knownWidth) {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) throw new Error("피벗 슬라이서 목록은 배열이어야 합니다.");
    if (raw.length > MAX_SLICERS_PER_PIVOT) {
      throw new Error("피벗 슬라이서 개수가 허용 한도를 초과했습니다.");
    }
    const seen = new Set();
    return raw.map((s) => {
      if (!isPlainObject(s)) throw new Error("피벗 슬라이서 항목이 올바르지 않습니다.");
      const col = checkNonNegInt(s.col, "슬라이서");
      if (knownWidth > 0 && col >= knownWidth) {
        throw new Error("피벗 슬라이서 열이 원본 범위를 벗어났습니다.");
      }
      if (seen.has(col)) throw new Error("피벗 슬라이서 열이 중복되었습니다.");
      seen.add(col);
      let caption;
      if (s.caption === undefined || s.caption === null) {
        caption = trimChars(fieldNames[col] || "열 " + (col + 1), MAX_NAME_LEN);
      } else {
        caption = checkedText(s.caption, "슬라이서 캡션");
        if (!caption) throw new Error("피벗 슬라이서 캡션이 비어 있습니다.");
      }
      const left = strictIntInRange(s.left, 0, MAX_POS, "슬라이서 left");
      const top = strictIntInRange(s.top, 0, MAX_POS, "슬라이서 top");
      const width = strictIntInRange(s.width, MIN_SLICER_DIM, MAX_SLICER_DIM, "슬라이서 width");
      const height = strictIntInRange(s.height, MIN_SLICER_DIM, MAX_SLICER_DIM, "슬라이서 height");
      const multiSelect = strictBool(s.multiSelect, "슬라이서 multiSelect", false);
      return { col, caption, left, top, width, height, multiSelect };
    });
  }

  function pivotsFromJson(rawList) {
    if (rawList === undefined || rawList === null) return [];
    if (!Array.isArray(rawList)) throw new Error("피벗 테이블 목록 형식이 올바르지 않습니다.");
    if (rawList.length > MAX_PIVOTS_PER_SHEET) {
      throw new Error("시트당 피벗 테이블 수 한도(" + MAX_PIVOTS_PER_SHEET + "개)를 초과했습니다.");
    }
    const names = new Set();
    return rawList.map((item, idx) => {
      if (!isPlainObject(item)) throw new Error("피벗 테이블 항목이 올바르지 않습니다.");
      let name;
      if (item.name === undefined || item.name === null) name = "피벗 테이블" + (idx + 1);
      else {
        name = checkedText(item.name, "이름");
        if (!name) throw new Error("피벗 테이블 이름이 비어 있습니다.");
      }
      const foldedName = name.toLowerCase();
      if (names.has(foldedName)) throw new Error("피벗 테이블 이름이 중복되었습니다.");
      names.add(foldedName);
      let cacheId;
      if (item.cacheId === undefined || item.cacheId === null) cacheId = idx + 1;
      else {
        if (!Number.isInteger(item.cacheId) || item.cacheId < 1 || item.cacheId > 0xffffffff) {
          throw new Error("피벗 cacheId가 올바르지 않습니다.");
        }
        cacheId = item.cacheId;
      }
      if (typeof item.sourceSheet !== "string") throw new Error("피벗 테이블 원본 시트 이름이 올바르지 않습니다.");
      const sourceSheet = checkedText(item.sourceSheet, "원본 시트");
      if (!sourceSheet) throw new Error("피벗 테이블 원본 시트 이름이 비어 있습니다.");
      if (typeof item.sourceRange !== "string" || hasForbiddenControl(item.sourceRange)) {
        throw new Error("피벗 테이블 원본 범위가 올바르지 않습니다.");
      }
      const sourceRange = normalizeRangeA1(item.sourceRange);
      if (!sourceRange) throw new Error("피벗 테이블 원본 범위가 올바르지 않습니다.");
      if (typeof item.location !== "string" || hasForbiddenControl(item.location)) {
        throw new Error("피벗 테이블 배치 범위가 올바르지 않습니다.");
      }
      const location = normalizeRangeA1(item.location);
      if (!location) throw new Error("피벗 테이블 배치 범위가 올바르지 않습니다.");
      let sourceTable = null;
      if (item.sourceTable !== undefined && item.sourceTable !== null) {
        if (typeof item.sourceTable !== "string") throw new Error("피벗 테이블 원본 표 이름이 올바르지 않습니다.");
        sourceTable = checkedText(item.sourceTable, "원본 표");
        if (!sourceTable) throw new Error("피벗 테이블 원본 표 이름이 비어 있습니다.");
      }
      const hasHeader = strictBool(item.hasHeader, "hasHeader", true);
      if (item.fieldNames !== undefined && item.fieldNames !== null && !Array.isArray(item.fieldNames)) {
        throw new Error("피벗 필드 이름 목록은 배열이어야 합니다.");
      }
      const rawFields = Array.isArray(item.fieldNames) ? item.fieldNames : [];
      if (rawFields.length > MAX_PIVOT_FIELDS) {
        throw new Error("피벗 필드 개수가 허용 한도를 초과했습니다.");
      }
      const fieldNames = rawFields.map((fn, i) => {
        if (typeof fn !== "string") throw new Error("피벗 필드 이름은 문자열이어야 합니다.");
        return checkedText(fn, "필드 이름") || "열 " + (i + 1);
      });
      const sourceBox = parseSingleBox0(sourceRange);
      const knownWidth = sourceBox ? sourceBox.col1 - sourceBox.col0 + 1 : fieldNames.length;
      const rowFields = normalizeFieldIndexList(item.rowFields, "행");
      const colFields = normalizeFieldIndexList(item.colFields, "열");
      const filterFields = normalizeFieldIndexList(item.filterFields, "보고서 필터");
      const valueFields = normalizeValueFields(item.valueFields, fieldNames, true);
      if (rowFields.length === 0 && valueFields.length === 0) {
        throw new Error("피벗 테이블은 행 필드 또는 값 필드를 하나 이상 가져야 합니다.");
      }
      const options =
        item.options !== undefined && item.options !== null ? compactPivotOptions(item.options) : null;
      const filters = normalizeFilters(item.filters, options?.allowMultipleFilters === true);
      const slicers = normalizeSlicers(item.slicers, fieldNames, knownWidth);
      const layout = item.layout === undefined || item.layout === null ? null : normalizePivotLayout(item.layout);
      const itemCache = normalizePivotItemCache(item.itemCache, rowFields.length);
      const collapsed = normalizePivotCollapsed(item.collapsed);
      for (const col of [
        ...rowFields,
        ...colFields,
        ...filterFields,
        ...valueFields.map((vf) => vf.col),
        ...filters.map((f) => f.col),
      ]) {
        if (knownWidth > 0 && col >= knownWidth) {
          throw new Error("피벗 열이 원본 범위를 벗어났습니다.");
        }
      }
      return {
        name,
        cacheId,
        sourceSheet,
        sourceRange,
        sourceTable,
        hasHeader,
        location,
        fieldNames,
        rowFields,
        colFields,
        filterFields,
        valueFields,
        filters,
        slicers,
        ...(layout ? { layout } : {}),
        ...(itemCache.length > 0 ? { itemCache } : {}),
        ...(collapsed.length > 0 ? { collapsed } : {}),
        ...(options ? { options } : {}),
      };
    });
  }

  function cacheSourceKey(sourceSheet, sourceRange, sourceTable) {
    const sheetKey = String(sourceSheet || "").trim().toUpperCase();
    const refKey = sourceTable
      ? "T:" + String(sourceTable).trim().toLowerCase()
      : "R:" + normalizeRangeA1(sourceRange);
    return sheetKey + "|" + refKey;
  }

  function resolveCacheId(allPivots, sourceSheet, sourceRange, sourceTable, excludePivot = null) {
    const targetKey = cacheSourceKey(sourceSheet, sourceRange, sourceTable);
    let maxId = 0;
    for (const p of allPivots || []) {
      if (!p || p === excludePivot) continue;
      const cid = Number(p.cacheId);
      if (Number.isInteger(cid) && cid > maxId) maxId = cid;
      if (
        Number.isInteger(cid) &&
        cid >= 1 &&
        cacheSourceKey(p.sourceSheet, p.sourceRange, p.sourceTable) === targetKey
      ) {
        return cid;
      }
    }
    return maxId + 1;
  }

  function uniquePivotName(allPivots) {
    const taken = new Set((allPivots || []).map((p) => String(p?.name || "").toLowerCase()));
    let n = 1;
    while (taken.has(("피벗 테이블" + n).toLowerCase())) n += 1;
    return "피벗 테이블" + n;
  }

  // ---- Request builder (`sessionAction: "pivot"`) ------------------------------------------------
  function buildPivotRequest(wbPayload, sourceSheet, sourceRange, spec) {
    const rowFields = Array.isArray(spec.rowFields) ? spec.rowFields : [0];
    const colFields = spec.colFields || [];
    const filterFields = spec.filterFields || [];
    const valueFields = Array.isArray(spec.valueFields) ? spec.valueFields : [{ col: 0, agg: "sum", name: "합계: 값" }];
    const filters = effectivePivotFilters(spec.filters || [], spec.options);
    const multipleFilters = normalizePivotOptions(spec.options).allowMultipleFilters;
    const base = {
      sessionAction: "pivot",
      sheet: sourceSheet,
      ...wbPayload,
      range: sourceRange,
      header: spec.hasHeader !== false,
      row: rowFields[0] ?? 0,
      col: colFields.length > 0 ? colFields[0] : null,
      value: valueFields[0]?.col ?? 0,
      agg: valueFields[0]?.agg || "sum",
    };
    const isSimple =
      rowFields.length === 1 &&
      colFields.length <= 1 &&
      filterFields.length === 0 &&
      valueFields.length === 1 &&
      filters.length === 0;
    if (isSimple) return base;
    return {
      ...base,
      rowFields: [...rowFields],
      colFields: [...colFields],
      filterFields: [...filterFields],
      valueFields: valueFields.map((vf) => ({ col: vf.col, agg: vf.agg, name: vf.name })),
      filters: filters.map((f) => ({ col: f.col, values: [...(f.values || [])], blank: Boolean(f.blank) })),
      ...(multipleFilters ? { allowMultipleFilters: true } : {}),
      ...(spec.layout?.includeFiltered === true || spec.includeFiltered === true ? { includeFiltered: true } : {}),
    };
  }

  // ---- Single-pass O(R) pivot engine (used by offline-rpc and test verification) ------------------
  function createAcc() {
    return { count: 0, sum: 0, min: Infinity, max: -Infinity };
  }

  function addAcc(acc, val) {
    if (typeof val === "string") {
      acc.error ??= val;
      return;
    }
    acc.count += 1;
    acc.sum += val;
    if (val < acc.min) acc.min = val;
    if (val > acc.max) acc.max = val;
  }

  function evalAcc(acc, agg) {
    if (acc?.error) return acc.error;
    if (!acc || acc.count === 0) return 0;
    if (agg === "sum") return acc.sum;
    if (agg === "average") return acc.sum / acc.count;
    if (agg === "count") return acc.count;
    if (agg === "min") return acc.min;
    if (agg === "max") return acc.max;
    return 0;
  }

  function normalizePivotKeyPair(cell) {
    let disp = "";
    if (cell.kind === "number") {
      disp = numberText(cell.num);
    } else if (cell.kind === "text") {
      const raw = String(cell.text ?? "");
      const trimmed = raw.trim();
      const strictNum = trimmed !== "" && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed) ? Number(trimmed) : NaN;
      disp = Number.isFinite(strictNum) ? numberText(strictNum) : raw;
    } else {
      disp = String(cell.display ?? "");
    }
    return { disp, canon: disp.toLowerCase() };
  }

  function numericContribution(cell, agg) {
    if (cell.kind === "number" && Number.isFinite(cell.num)) return cell.num;
    if (cell.kind === "error" && agg !== "count") return ERROR_TEXTS.has(cell.display) ? cell.display : "#VALUE!";
    if (agg === "count" && cell.kind !== "empty" && String(cell.display ?? "") !== "") return 1;
    return null;
  }

  function parseRequestSpec(doc, width) {
    const rowFields = Array.isArray(doc.rowFields)
      ? normalizeFieldIndexList(doc.rowFields, "행")
      : doc.row !== undefined && doc.row !== null
        ? [checkNonNegInt(doc.row, "행")]
        : [];

    const colFields = Array.isArray(doc.colFields)
      ? normalizeFieldIndexList(doc.colFields, "열")
      : doc.col !== undefined && doc.col !== null
        ? [checkNonNegInt(doc.col, "열")]
        : [];

    const filterFields = Array.isArray(doc.filterFields) ? normalizeFieldIndexList(doc.filterFields, "필터") : [];

    let valueFields;
    if (Array.isArray(doc.valueFields)) {
      valueFields = normalizeValueFields(doc.valueFields, [], true);
    } else {
      if (doc.value === undefined || doc.value === null) {
        throw new Error("InvalidArgument: 피벗 값 열이 필요합니다.");
      }
      const vCol = checkNonNegInt(doc.value, "값");
      const agg = String(doc.agg || "sum");
      if (!AGG_SET.has(agg)) {
        throw new Error("InvalidArgument: 피벗 집계는 sum, average, count, min, max 중 하나입니다.");
      }
      valueFields = [{ col: vCol, agg, name: defaultValueFieldName(agg, "") }];
    }

    if (rowFields.length === 0 && valueFields.length === 0) {
      throw new Error("InvalidArgument: 피벗 테이블은 행 필드 또는 값 필드를 하나 이상 가져야 합니다.");
    }

    const filters = normalizeFilters(doc.filters, doc.allowMultipleFilters === true);
    const allCols = [...rowFields, ...colFields, ...filterFields, ...valueFields.map((v) => v.col), ...filters.map((f) => f.col)];
    if (allCols.some((c) => c >= width)) {
      throw new Error("InvalidArgument: 피벗 열이 선택한 범위를 벗어났습니다.");
    }
    return { header: doc.header !== false, rowFields, colFields, filterFields, valueFields, filters };
  }

  // `readCell(row0, col0)` returns `{ kind: "empty"|"number"|"text"|"bool"|"error", num?, text?, display }`.
  function computePivotWithReader(doc, readCell) {
    const box = parseSingleBox0(doc.range);
    if (!box) throw new Error("InvalidArgument: 유효하지 않은 피벗 범위입니다.");
    const height = box.row1 - box.row0 + 1;
    const width = box.col1 - box.col0 + 1;
    const spec = parseRequestSpec(doc, width);
    const startOff = spec.header ? 1 : 0;
    const vCount = spec.valueFields.length;
    const includeFiltered = doc.includeFiltered === true;
    const subLevels = Math.max(0, spec.rowFields.length - 1);

    const compiledFilters = spec.filters.map((f) => ({
      col: f.col,
      set: new Set((f.values || []).filter((v) => v !== "").map((v) => String(v).toLowerCase())),
      blank: Boolean(f.blank),
    }));
    const trackedCols = [...new Set([...spec.rowFields, ...spec.colFields, ...spec.filterFields])];
    const fieldItems = {};
    const availableFieldItems = {};
    const fieldBlanks = {};
    const availableFieldBlanks = {};
    const fieldSeen = new Map();
    const availSeen = new Map();
    for (const c of trackedCols) {
      fieldItems[c] = [];
      availableFieldItems[c] = [];
      fieldSeen.set(c, new Set());
      availSeen.set(c, new Set());
    }

    const rowIndexMap = new Map();
    const rowKeys = [];
    const rowTuples = [];
    const rowCanonKeys = [];
    const rowAccs = [];

    const colIndexMap = new Map();
    const columnKeys = [];
    const columnTuples = [];
    const colCanonKeys = [];
    const colAccs = [];

    const rowKeyFor = (canons) => (spec.rowFields.length === 0 ? "total" : canons.join(TUPLE_SEP));
    const colKeyFor = (canons) => (spec.colFields.length === 0 ? "total" : canons.join(TUPLE_SEP));

    if (spec.colFields.length === 0) {
      colIndexMap.set("total", 0);
      columnKeys.push("Total");
      columnTuples.push([]);
      colCanonKeys.push("total");
      colAccs.push(Array.from({ length: vCount }, createAcc));
    }

    const buckets = new Map();
    const grandAccs = Array.from({ length: vCount }, createAcc);
    const newAccList = () => Array.from({ length: vCount }, createAcc);
    const accsAt = (map, key) => {
      let list = map.get(key);
      if (!list) {
        list = newAccList();
        map.set(key, list);
      }
      return list;
    };
    const makeGroup = (tuple, columnKey) => ({
      tuple,
      totals: newAccList(),
      cells: new Map([[columnKey, newAccList()]]),
    });
    const groupCellAccs = (group, columnKey) => {
      let list = group.cells.get(columnKey);
      if (!list) {
        list = newAccList();
        group.cells.set(columnKey, list);
      }
      return list;
    };
    const rowSubtotalLevels = Array.from({ length: subLevels }, () => new Map());
    const allRowAccs = includeFiltered ? new Map() : null;
    const allColAccs = includeFiltered ? new Map() : null;
    const allGrandAccs = includeFiltered ? newAccList() : null;
    const allSubtotalLevels = includeFiltered ? Array.from({ length: subLevels }, () => new Map()) : null;

    for (let rOff = startOff; rOff < height; rOff += 1) {
      const r0 = box.row0 + rOff;
      const rowCache = new Map();
      for (const c of trackedCols) rowCache.set(c, normalizePivotKeyPair(readCell(r0, box.col0 + c)));
      for (const c of trackedCols) {
        const pair = rowCache.get(c);
        if (pair.disp === "") {
          fieldBlanks[c] = true;
          continue;
        }
        const seen = fieldSeen.get(c);
        if (!seen.has(pair.canon)) {
          seen.add(pair.canon);
          fieldItems[c].push(pair.disp);
        }
      }
      for (const c of trackedCols) {
        const pair = rowCache.get(c);
        let passesOther = true;
        for (const cf of compiledFilters) {
          if (cf.col === c) continue;
          const other = rowCache.get(cf.col) || normalizePivotKeyPair(readCell(r0, box.col0 + cf.col));
          if (!(other.disp === "" ? cf.blank : cf.set.has(other.canon))) {
            passesOther = false;
            break;
          }
        }
        if (pair.disp === "") {
          if (passesOther) availableFieldBlanks[c] = true;
          continue;
        }
        if (!passesOther) continue;
        const seen = availSeen.get(c);
        if (!seen.has(pair.canon)) {
          seen.add(pair.canon);
          availableFieldItems[c].push(pair.disp);
        }
      }
      let passFilter = true;
      for (let fi = 0; fi < compiledFilters.length; fi += 1) {
        const cf = compiledFilters[fi];
        const { disp, canon } = normalizePivotKeyPair(readCell(r0, box.col0 + cf.col));
        if (!(disp === "" ? cf.blank : cf.set.has(canon))) {
          passFilter = false;
          break;
        }
      }

      const rTuple = [];
      const rCanons = [];
      let anyNonEmptyRow = false;
      for (let i = 0; i < spec.rowFields.length; i += 1) {
        const pair = normalizePivotKeyPair(readCell(r0, box.col0 + spec.rowFields[i]));
        if (pair.disp !== "") anyNonEmptyRow = true;
        rTuple.push(pair.disp);
        rCanons.push(pair.canon);
      }
      if (spec.rowFields.length === 0) {
        for (let j = 0; j < spec.colFields.length && !anyNonEmptyRow; j += 1) {
          if (normalizePivotKeyPair(readCell(r0, box.col0 + spec.colFields[j])).disp !== "") anyNonEmptyRow = true;
        }
        for (let v = 0; v < vCount && !anyNonEmptyRow; v += 1) {
          const cell = readCell(r0, box.col0 + spec.valueFields[v].col);
          if (cell.kind !== "empty" && String(cell.display ?? "") !== "") anyNonEmptyRow = true;
        }
      }
      if (!anyNonEmptyRow) continue;
      for (let i = 0; i < rTuple.length; i += 1) {
        if (rTuple[i] === "") {
          rTuple[i] = PIVOT_BLANK_KEY;
          rCanons[i] = "(blank)";
        }
      }

      const cTuple = [];
      const cCanons = [];
      if (spec.colFields.length > 0) {
        for (let j = 0; j < spec.colFields.length; j += 1) {
          const pair = normalizePivotKeyPair(readCell(r0, box.col0 + spec.colFields[j]));
          cTuple.push(pair.disp === "" ? PIVOT_BLANK_KEY : pair.disp);
          cCanons.push(pair.disp === "" ? "(blank)" : pair.canon);
        }
      }
      const rCanonKey = rCanons.join(TUPLE_SEP);
      const cCanonKey = cCanons.join(TUPLE_SEP);
      const rowCanon = rowKeyFor(rCanons);
      const colCanon = colKeyFor(cCanons);

      if (includeFiltered && vCount > 0) {
        const rAll = accsAt(allRowAccs, rowCanon);
        const cAll = accsAt(allColAccs, colCanon);
        for (let v = 0; v < vCount; v += 1) {
          const vf = spec.valueFields[v];
          const num = numericContribution(readCell(r0, box.col0 + vf.col), vf.agg);
          if (num === null) continue;
          addAcc(rAll[v], num);
          addAcc(cAll[v], num);
          addAcc(allGrandAccs[v], num);
          for (let l = 0; l < subLevels; l += 1) {
            const prefixKey = rCanons.slice(0, l + 1).join(TUPLE_SEP);
            let group = allSubtotalLevels[l].get(prefixKey);
            if (!group) {
              group = makeGroup(rTuple.slice(0, l + 1), colCanon);
              allSubtotalLevels[l].set(prefixKey, group);
            }
            addAcc(group.totals[v], num);
            addAcc(groupCellAccs(group, colCanon)[v], num);
          }
        }
      }
      if (!passFilter) continue;

      let rIdx = rowIndexMap.get(rCanonKey);
      if (rIdx === undefined) {
        rIdx = rowKeys.length;
        rowIndexMap.set(rCanonKey, rIdx);
        rowKeys.push(rTuple.length === 0 ? "Total" : rTuple.length === 1 ? rTuple[0] : rTuple.join(" / "));
        rowTuples.push(rTuple);
        rowCanonKeys.push(rowCanon);
        rowAccs.push(newAccList());
        if (rowKeys.length * Math.max(1, columnKeys.length) * Math.max(1, vCount) > MAX_PIVOT_CELLS) {
          throw new Error("ResourceBudgetExceeded: 피벗 결과가 " + MAX_PIVOT_CELLS + "칸을 넘습니다. 행·열 항목을 줄여 주세요.");
        }
      }

      let cIdx = 0;
      if (spec.colFields.length > 0) {
        const foundC = colIndexMap.get(cCanonKey);
        if (foundC !== undefined) {
          cIdx = foundC;
        } else {
          cIdx = columnKeys.length;
          colIndexMap.set(cCanonKey, cIdx);
          columnKeys.push(cTuple.length === 1 ? cTuple[0] : cTuple.join(" / "));
          columnTuples.push(cTuple);
          colCanonKeys.push(colCanon);
          colAccs.push(newAccList());
          if (rowKeys.length * columnKeys.length * Math.max(1, vCount) > MAX_PIVOT_CELLS) {
            throw new Error("ResourceBudgetExceeded: 피벗 결과가 " + MAX_PIVOT_CELLS + "칸을 넘습니다. 행·열 항목을 줄여 주세요.");
          }
        }
      }

      if (vCount > 0) {
        const bKey = rIdx * 16777216 + cIdx;
        let cellAccList = buckets.get(bKey);
        for (let v = 0; v < vCount; v += 1) {
          const vf = spec.valueFields[v];
          const num = numericContribution(readCell(r0, box.col0 + vf.col), vf.agg);
          if (num === null) continue;
          if (!cellAccList) {
            cellAccList = newAccList();
            buckets.set(bKey, cellAccList);
          }
          addAcc(cellAccList[v], num);
          addAcc(rowAccs[rIdx][v], num);
          addAcc(colAccs[cIdx][v], num);
          addAcc(grandAccs[v], num);
          for (let l = 0; l < subLevels; l += 1) {
            const prefixKey = rCanons.slice(0, l + 1).join(TUPLE_SEP);
            let group = rowSubtotalLevels[l].get(prefixKey);
            if (!group) {
              group = makeGroup(rTuple.slice(0, l + 1), colCanon);
              rowSubtotalLevels[l].set(prefixKey, group);
            }
            addAcc(group.totals[v], num);
            addAcc(groupCellAccs(group, colCanon)[v], num);
          }
        }
      }
    }

    if (spec.rowFields.length === 0 && rowKeys.length === 0) {
      rowKeys.push("Total");
      rowTuples.push([]);
      rowCanonKeys.push("total");
      rowAccs.push(newAccList());
    }
    if (columnKeys.length === 0) {
      columnKeys.push("Total");
      columnTuples.push([]);
      colCanonKeys.push("total");
      colAccs.push(newAccList());
    }
    if (includeFiltered) {
      const combo = Math.max(1, allRowAccs.size) * Math.max(1, allColAccs.size) * Math.max(1, vCount);
      if (combo > MAX_PIVOT_CELLS) {
        throw new Error("ResourceBudgetExceeded: 피벗 결과가 " + MAX_PIVOT_CELLS + "칸을 넘습니다. 행·열 항목을 줄여 주세요.");
      }
    }

    const accPresent = (acc) => Boolean(acc && (acc.error || acc.count > 0));
    const valuesMatrix = Array.from({ length: rowKeys.length }, (_, r) =>
      Array.from({ length: columnKeys.length }, (__, c) => {
        const list = buckets.get(r * 16777216 + c);
        return spec.valueFields.map((vf, v) => (list ? evalAcc(list[v], vf.agg) : 0));
      })
    );
    const valuesPresent = Array.from({ length: rowKeys.length }, (_, r) =>
      Array.from({ length: columnKeys.length }, (__, c) => {
        const list = buckets.get(r * 16777216 + c);
        return spec.valueFields.map((vf, v) => Boolean(list && accPresent(list[v])));
      })
    );
    const rowTotalAccs = rowAccs.map((accs, r) => (includeFiltered && allRowAccs.has(rowCanonKeys[r]) ? allRowAccs.get(rowCanonKeys[r]) : accs));
    const colTotalAccs = colAccs.map((accs, c) => (includeFiltered && allColAccs.has(colCanonKeys[c]) ? allColAccs.get(colCanonKeys[c]) : accs));
    const valueRowTotals = rowTotalAccs.map((accs) => spec.valueFields.map((vf, v) => evalAcc(accs[v], vf.agg)));
    const valueRowTotalsPresent = rowTotalAccs.map((accs) => spec.valueFields.map((vf, v) => accPresent(accs[v])));
    const valueColumnTotals = colTotalAccs.map((accs) => spec.valueFields.map((vf, v) => evalAcc(accs[v], vf.agg)));
    const valueColumnTotalsPresent = colTotalAccs.map((accs) => spec.valueFields.map((vf, v) => accPresent(accs[v])));
    const grandAccsChosen = includeFiltered ? allGrandAccs : grandAccs;
    const valueGrandTotals = spec.valueFields.map((vf, v) => evalAcc(grandAccsChosen[v], vf.agg));
    const valueGrandTotalsPresent = spec.valueFields.map((vf, v) => accPresent(grandAccsChosen[v]));
    const rowSubtotals = rowSubtotalLevels.map((levelMap, l) =>
      [...levelMap.entries()].map(([prefixKey, group]) => {
        const src = includeFiltered ? allSubtotalLevels[l].get(prefixKey) || group : group;
        return {
          tuple: [...group.tuple],
          matrix: columnKeys.map((_, c) => {
            const accs = src.cells.get(colCanonKeys[c]);
            return spec.valueFields.map((vf, v) => (accs ? evalAcc(accs[v], vf.agg) : 0));
          }),
          matrixPresent: columnKeys.map((_, c) => {
            const accs = src.cells.get(colCanonKeys[c]);
            return spec.valueFields.map((vf, v) => Boolean(accs && accPresent(accs[v])));
          }),
          totals: spec.valueFields.map((vf, v) => evalAcc(src.totals[v], vf.agg)),
          totalsPresent: spec.valueFields.map((vf, v) => accPresent(src.totals[v])),
        };
      })
    );

    const values = spec.valueFields.map((vf, v) => ({
      col: vf.col,
      agg: vf.agg,
      matrix: valuesMatrix.map((row) => row.map((cell) => cell[v])),
      present: valuesPresent.map((row) => row.map((cell) => cell[v])),
      rowTotals: valueRowTotals.map((rt) => rt[v]),
      rowTotalsPresent: valueRowTotalsPresent.map((rt) => rt[v]),
      columnTotals: valueColumnTotals.map((ct) => ct[v]),
      columnTotalsPresent: valueColumnTotalsPresent.map((ct) => ct[v]),
      grandTotal: valueGrandTotals[v],
      grandTotalPresent: valueGrandTotalsPresent[v],
    }));

    const first = values[0] || {
      matrix: valuesMatrix.map(() => columnKeys.map(() => 0)),
      rowTotals: rowKeys.map(() => 0),
      columnTotals: columnKeys.map(() => 0),
      grandTotal: 0,
    };
    return {
      rowKeys,
      rowTuples,
      columnKeys,
      columnTuples,
      colTuples: columnTuples,
      matrix: first.matrix,
      rowTotals: first.rowTotals,
      columnTotals: first.columnTotals,
      grandTotal: first.grandTotal,
      valuesMatrix,
      valuesPresent,
      valueRowTotals,
      valueRowTotalsPresent,
      valueColumnTotals,
      valueColumnTotalsPresent,
      valueGrandTotals,
      valueGrandTotalsPresent,
      values,
      grandTotals: valueGrandTotals,
      rowSubtotals,
      fieldItems,
      availableFieldItems,
      fieldBlanks,
      availableFieldBlanks,
    };
  }

  // ---- Result normalization & Sheet cell rendering ------------------------------------------------
  function splitFallbackTuple(keyText, arity) {
    if (arity <= 0) return [];
    const s = String(keyText ?? "");
    if (arity === 1) return [s];
    const parts = s.includes(TUPLE_SEP) ? s.split(TUPLE_SEP) : s.split(" / ");
    const out = parts.slice(0, arity);
    while (out.length < arity) out.push("");
    return out;
  }

  function normalizePivotResult(result, spec) {
    const rowArity = Array.isArray(spec.rowFields) ? spec.rowFields.length : 1;
    const colArity = spec.colFields?.length || 0;
    const vCount = Array.isArray(spec.valueFields) ? spec.valueFields.length : 1;
    const rowKeys = Array.isArray(result.rowKeys) ? result.rowKeys.map(String) : [];
    const columnKeys = Array.isArray(result.columnKeys) ? result.columnKeys.map(String) : [];
    const numCols = Math.max(1, columnKeys.length);

    const rowTuples = Array.isArray(result.rowTuples) && result.rowTuples.length === rowKeys.length
      ? result.rowTuples.map((t) => (Array.isArray(t) ? t.map(String) : splitFallbackTuple(t, rowArity)))
      : rowKeys.map((k) => splitFallbackTuple(k, rowArity));

    const rawColTuples = result.columnTuples || result.colTuples;
    const columnTuples = colArity === 0
      ? []
      : Array.isArray(rawColTuples) && rawColTuples.length === columnKeys.length
        ? rawColTuples.map((t) => (Array.isArray(t) ? t.map(String) : splitFallbackTuple(t, colArity)))
        : columnKeys.map((k) => splitFallbackTuple(k, colArity));
    for (const tuple of rowTuples) {
      for (let i = 0; i < tuple.length; i += 1) tuple[i] = canonicalPivotItem(tuple[i]);
    }
    for (const tuple of columnTuples) {
      for (let i = 0; i < tuple.length; i += 1) tuple[i] = canonicalPivotItem(tuple[i]);
    }

    const rawValues = result.values || result.valueResults;
    let values;
    if (vCount === 0) {
      values = [];
    } else if (Array.isArray(result.valuesMatrix)) {
      values = Array.from({ length: vCount }, (_, v) => ({
        matrix: result.valuesMatrix.map((row) => (Array.isArray(row) ? row.map((cell) => cell?.[v] ?? 0) : [])),
        rowTotals: (result.valueRowTotals || []).map((rt) => (Array.isArray(rt) ? rt[v] ?? 0 : 0)),
        columnTotals: (result.valueColumnTotals || []).map((ct) => (Array.isArray(ct) ? ct[v] ?? 0 : 0)),
        grandTotal: Array.isArray(result.valueGrandTotals) ? result.valueGrandTotals[v] ?? 0 : result.grandTotal ?? 0,
      }));
    } else if (Array.isArray(rawValues) && rawValues.length >= vCount) {
      values = Array.from({ length: vCount }, (_, v) => ({
        matrix: rawValues[v]?.matrix || [],
        rowTotals: rawValues[v]?.rowTotals || [],
        columnTotals: rawValues[v]?.columnTotals || [],
        grandTotal: rawValues[v]?.grandTotal ?? 0,
      }));
    } else if (Array.isArray(result.matrix?.[0]?.[0])) {
      values = Array.from({ length: vCount }, (_, v) => ({
        matrix: result.matrix.map((row) => row.map((cell) => cell?.[v] ?? 0)),
        rowTotals: (result.rowTotals || []).map((rt) => (Array.isArray(rt) ? rt[v] ?? 0 : rt ?? 0)),
        columnTotals: (result.columnTotals || []).map((ct) => (Array.isArray(ct) ? ct[v] ?? 0 : ct ?? 0)),
        grandTotal: Array.isArray(result.grandTotals) ? result.grandTotals[v] ?? 0 : result.grandTotal ?? 0,
      }));
    } else if (vCount > 1 && Array.isArray(result.matrix?.[0]) && result.matrix[0].length === numCols * vCount) {
      values = Array.from({ length: vCount }, (_, v) => ({
        matrix: result.matrix.map((row) => Array.from({ length: numCols }, (__, c) => row[c * vCount + v] ?? 0)),
        rowTotals: (result.rowTotals || []).map((rt, r) =>
          Array.isArray(rt) ? rt[v] ?? 0 : result.rowTotals[r * vCount + v] ?? 0
        ),
        columnTotals: Array.from({ length: numCols }, (_, c) => result.columnTotals?.[c * vCount + v] ?? 0),
        grandTotal: Array.isArray(result.grandTotals) ? result.grandTotals[v] ?? 0 : result.grandTotal ?? 0,
      }));
    } else {
      const single = {
        matrix: Array.isArray(result.matrix) ? result.matrix : [],
        rowTotals: Array.isArray(result.rowTotals) ? result.rowTotals : [],
        columnTotals: Array.isArray(result.columnTotals) ? result.columnTotals : [],
        grandTotal: result.grandTotal ?? 0,
      };
      values = Array.from({ length: vCount }, (_, v) => (v === 0 ? single : {
        matrix: single.matrix.map((r) => r.map(() => 0)),
        rowTotals: single.rowTotals.map(() => 0),
        columnTotals: single.columnTotals.map(() => 0),
        grandTotal: 0,
      }));
    }
    const presentFlag = (raw) => raw !== false;
    for (let v = 0; v < vCount; v += 1) {
      const val = values[v] || (values[v] = { matrix: [], rowTotals: [], columnTotals: [], grandTotal: 0 });
      const matrix = Array.isArray(val.matrix) ? val.matrix : [];
      val.matrix = matrix;
      val.present = matrix.map((row, r) =>
        (Array.isArray(row) ? row : []).map((_, c) => {
          const raw = result.valuesPresent?.[r]?.[c];
          return Array.isArray(raw) ? presentFlag(raw[v]) : true;
        })
      );
      val.rowTotals = Array.isArray(val.rowTotals) ? val.rowTotals : [];
      val.rowTotalsPresent = val.rowTotals.map((_, r) => {
        const raw = result.valueRowTotalsPresent?.[r];
        return Array.isArray(raw) ? presentFlag(raw[v]) : true;
      });
      val.columnTotals = Array.isArray(val.columnTotals) ? val.columnTotals : [];
      val.columnTotalsPresent = val.columnTotals.map((_, c) => {
        const raw = result.valueColumnTotalsPresent?.[c];
        return Array.isArray(raw) ? presentFlag(raw[v]) : true;
      });
      const grandRaw = result.valueGrandTotalsPresent;
      val.grandTotalPresent = Array.isArray(grandRaw) ? presentFlag(grandRaw[v]) : true;
    }

    const rawSubLevels = Array.isArray(result.rowSubtotals) ? result.rowSubtotals : [];
    let rowSubtotals = rawSubLevels.slice(0, Math.max(0, rowArity - 1)).map((level) =>
      (Array.isArray(level) ? level : []).map((group) => {
        const matrix = Array.isArray(group?.matrix)
          ? group.matrix.map((cell) => (Array.isArray(cell) ? cell.map((n) => (typeof n === "number" ? n : 0)) : []))
          : [];
        const totals = Array.isArray(group?.totals) ? group.totals.map((n) => (typeof n === "number" ? n : 0)) : [];
        return {
          tuple: Array.isArray(group?.tuple) ? group.tuple.map(String) : [],
          matrix,
          matrixPresent: matrix.map((cell, c) =>
            cell.map((_, v) => {
              const raw = group?.matrixPresent?.[c];
              return Array.isArray(raw) ? presentFlag(raw[v]) : true;
            })
          ),
          totals,
          totalsPresent: totals.map((_, v) => {
            const raw = group?.totalsPresent;
            return Array.isArray(raw) ? presentFlag(raw[v]) : true;
          }),
        };
      })
    );
    if (rowSubtotals.length === 0 && rowArity > 1) {
      rowSubtotals = Array.from({ length: rowArity - 1 }, (_, l) => {
        const groups = new Map();
        for (let r = 0; r < rowTuples.length; r += 1) {
          const tuple = rowTuples[r] || [];
          const prefix = tuple.slice(0, l + 1);
          const key = prefix.join(TUPLE_SEP);
          let group = groups.get(key);
          if (!group) {
            group = {
              tuple: prefix,
              matrix: Array.from({ length: numCols }, () => values.map(() => 0)),
              matrixPresent: Array.from({ length: numCols }, () => values.map(() => false)),
              totals: values.map(() => 0),
              totalsPresent: values.map(() => false),
            };
            groups.set(key, group);
          }
          for (let c = 0; c < numCols; c += 1) {
            for (let v = 0; v < values.length; v += 1) {
              const n = values[v].matrix?.[r]?.[c];
              if (typeof n === "number" && Number.isFinite(n)) {
                group.matrix[c][v] += n;
                if (values[v].present?.[r]?.[c] !== false) group.matrixPresent[c][v] = true;
              }
            }
          }
          for (let v = 0; v < values.length; v += 1) {
            const n = values[v].rowTotals?.[r];
            if (typeof n === "number" && Number.isFinite(n)) {
              group.totals[v] += n;
              if (values[v].rowTotalsPresent?.[r] !== false) group.totalsPresent[v] = true;
            }
          }
        }
        return [...groups.values()];
      });
    }

    const plainMap = (raw) => (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {});
    const trueMap = (raw) => {
      const out = {};
      for (const [key, value] of Object.entries(plainMap(raw))) if (value === true) out[key] = true;
      return out;
    };
    return {
      rowKeys,
      rowTuples,
      columnKeys,
      columnTuples,
      values,
      rowSubtotals,
      fieldItems: plainMap(result.fieldItems),
      availableFieldItems: plainMap(result.availableFieldItems),
      fieldBlanks: trueMap(result.fieldBlanks),
      availableFieldBlanks: trueMap(result.availableFieldBlanks),
    };
  }

  function tupleCanon(tuple) {
    return JSON.stringify(
      tuple.map((v) => {
        const text = String(v ?? "").trim();
        return PIVOT_BLANK_ITEM_TEXTS.has(text) ? "(blank)" : text.toLowerCase();
      })
    );
  }

  // Priority: workbook lists, then global lists, then built-in lists. User lists apply from one
  // matching item; built-in lists require two distinct matching items. The first qualifying list
  // orders its matched items by list order; unmatched items (and blanks) follow in the existing
  // source order.
  function customListRanks(values) {
    const cleaned = values.map((v) => String(v ?? "").trim()).filter((v) => !isPivotBlankText(v));
    if (cleaned.length === 0) return null;
    for (const { items: list, minMatches } of customListCandidates()) {
      const lower = new Map();
      for (let i = 0; i < list.length; i += 1) {
        const key = list[i].trim().toLowerCase();
        if (key && !lower.has(key)) lower.set(key, i);
      }
      const matched = new Set();
      for (const value of cleaned) {
        const key = value.toLowerCase();
        if (lower.has(key)) matched.add(key);
      }
      if (matched.size < minMatches) continue;
      const ranks = new Map();
      for (const v of values) {
        const key = String(v ?? "");
        const trimmed = key.trim();
        ranks.set(
          key,
          isPivotBlankText(trimmed) || !lower.has(trimmed.toLowerCase())
            ? Number.POSITIVE_INFINITY
            : lower.get(trimmed.toLowerCase())
        );
      }
      return ranks;
    }
    return null;
  }

  function customListOrder(tuples, levels) {
    if (!levels.some(Boolean)) return null;
    const order = tuples.map((_, i) => i);
    order.sort((ia, ib) => {
      const a = tuples[ia] || [];
      const b = tuples[ib] || [];
      for (let l = 0; l < levels.length; l += 1) {
        const ranks = levels[l];
        if (!ranks) continue;
        const ra = ranks.get(String(a[l] ?? "")) ?? Number.POSITIVE_INFINITY;
        const rb = ranks.get(String(b[l] ?? "")) ?? Number.POSITIVE_INFINITY;
        if (ra !== rb) return ra - rb;
      }
      return ia - ib;
    });
    return order.every((v, i) => v === i) ? null : order;
  }

  function applyCustomListOrder(norm, rowFields, colFields) {
    if (rowFields.length > 0 && norm.rowTuples.length > 1) {
      const levels = rowFields.map((_, l) => customListRanks(norm.rowTuples.map((t) => t[l] ?? "")));
      const order = customListOrder(norm.rowTuples, levels);
      if (order) {
        norm.rowTuples = order.map((i) => norm.rowTuples[i]);
        norm.rowKeys = order.map((i) => norm.rowKeys[i]);
        for (const val of norm.values) {
          val.matrix = order.map((i) => val.matrix?.[i] || []);
          val.present = order.map((i) => val.present?.[i] || []);
          val.rowTotals = order.map((i) => val.rowTotals?.[i] ?? 0);
          val.rowTotalsPresent = order.map((i) => val.rowTotalsPresent?.[i] !== false);
        }
      }
    }
    if (colFields.length > 0 && norm.columnTuples.length > 1) {
      const levels = colFields.map((_, l) => customListRanks(norm.columnTuples.map((t) => t[l] ?? "")));
      const order = customListOrder(norm.columnTuples, levels);
      if (order) {
        norm.columnTuples = order.map((i) => norm.columnTuples[i]);
        norm.columnKeys = order.map((i) => norm.columnKeys[i]);
        for (const val of norm.values) {
          val.matrix = (val.matrix || []).map((row) => order.map((i) => row?.[i] ?? 0));
          val.present = (val.present || []).map((row) => order.map((i) => row?.[i] !== false));
          val.columnTotals = order.map((i) => val.columnTotals?.[i] ?? 0);
          val.columnTotalsPresent = order.map((i) => val.columnTotalsPresent?.[i] !== false);
        }
        for (const level of norm.rowSubtotals || []) {
          for (const group of level || []) {
            group.matrix = order.map((i) => group.matrix?.[i] || (norm.values.length ? Array(norm.values.length).fill(0) : []));
            group.matrixPresent = order.map((i) => group.matrixPresent?.[i] || (norm.values.length ? Array(norm.values.length).fill(false) : []));
          }
        }
      }
    }
  }

  function noDataItems(norm, col) {
    const pick = (map) => (map ? map[col] ?? map[String(col)] : undefined);
    const raw = pick(norm.availableFieldItems) ?? pick(norm.fieldItems) ?? [];
    const items = Array.isArray(raw) ? raw.filter((v) => !PIVOT_BLANK_ITEM_TEXTS.has(String(v).trim())) : [];
    const hasBlank =
      norm.availableFieldBlanks !== undefined
        ? pick(norm.availableFieldBlanks) === true
        : pick(norm.fieldBlanks) === true;
    if (hasBlank) items.push(PIVOT_BLANK_KEY);
    return items;
  }

  function missingNoDataTuples(norm, fieldCols, existingRows, cap) {
    const lists = fieldCols.map((col) => noDataItems(norm, col));
    if (cap <= 0 || lists.some((l) => l.length === 0)) return [];
    const total = lists.reduce((acc, l) => acc * l.length, 1);
    if (!Number.isFinite(total) || total > 1e7) return [];
    const out = [];
    const idx = new Array(fieldCols.length).fill(0);
    for (let n = 0; n < total && out.length < cap; n += 1) {
      const tuple = idx.map((k, l) => lists[l][k]);
      if (!existingRows.has(tupleCanon(tuple))) out.push(tuple);
      for (let l = fieldCols.length - 1; l >= 0; l -= 1) {
        idx[l] += 1;
        if (idx[l] < lists[l].length) break;
        idx[l] = 0;
      }
    }
    return out;
  }

  function appendNoDataRows(norm, rowFields) {
    const colCount = Math.max(1, norm.columnKeys.length);
    const vCount = Math.max(1, norm.values.length);
    const cap = Math.min(
      MAX_PIVOT_ADDED_ITEMS,
      Math.max(0, Math.floor(MAX_PIVOT_CELLS / (colCount * vCount)) - norm.rowTuples.length)
    );
    const existing = new Set(norm.rowTuples.map(tupleCanon));
    const added = missingNoDataTuples(norm, rowFields, existing, cap);
    if (added.length === 0) return;
    for (const tuple of added) {
      norm.rowTuples.push(tuple);
      norm.rowKeys.push(tuple.join(" / "));
    }
    for (const val of norm.values) {
      val.matrix = Array.isArray(val.matrix) ? val.matrix : [];
      val.present = Array.isArray(val.present) ? val.present : [];
      for (let i = 0; i < added.length; i += 1) {
        val.matrix.push(Array.from({ length: colCount }, () => 0));
        val.present.push(Array.from({ length: colCount }, () => false));
      }
      val.rowTotals = [...(val.rowTotals || []), ...added.map(() => 0)];
      val.rowTotalsPresent = [...(val.rowTotalsPresent || []), ...added.map(() => false)];
    }
  }

  function appendNoDataColumns(norm, colFields) {
    const rowCount = Math.max(1, norm.rowTuples.length);
    const vCount = Math.max(1, norm.values.length);
    const cap = Math.min(
      MAX_PIVOT_ADDED_ITEMS,
      Math.max(0, Math.floor(MAX_PIVOT_CELLS / (rowCount * vCount)) - norm.columnTuples.length)
    );
    const existing = new Set(norm.columnTuples.map(tupleCanon));
    const added = missingNoDataTuples(norm, colFields, existing, cap);
    if (added.length === 0) return;
    for (const tuple of added) {
      norm.columnTuples.push(tuple);
      norm.columnKeys.push(tuple.join(" / "));
    }
    for (const val of norm.values) {
      val.matrix = (val.matrix || []).map((row) => [...(Array.isArray(row) ? row : []), ...added.map(() => 0)]);
      val.present = (val.present || []).map((row) => [...(Array.isArray(row) ? row : []), ...added.map(() => false)]);
      val.columnTotals = [...(val.columnTotals || []), ...added.map(() => 0)];
      val.columnTotalsPresent = [...(val.columnTotalsPresent || []), ...added.map(() => false)];
    }
    for (const level of norm.rowSubtotals || []) {
      for (const group of level || []) {
        for (let i = 0; i < added.length; i += 1) {
          group.matrix = Array.isArray(group.matrix) ? group.matrix : [];
          group.matrixPresent = Array.isArray(group.matrixPresent) ? group.matrixPresent : [];
          group.matrix.push(Array.from({ length: norm.values.length }, () => 0));
          group.matrixPresent.push(Array.from({ length: norm.values.length }, () => false));
        }
      }
    }
  }

  function applyPivotResultOptions(norm, rowFields, colFields, options) {
    if (options.showItemsNoDataRows && rowFields.length > 0) appendNoDataRows(norm, rowFields);
    if (options.showItemsNoDataColumns && colFields.length > 0) appendNoDataColumns(norm, colFields);
    if (options.useCustomLists) applyCustomListOrder(norm, rowFields, colFields);
  }

  function formatFilterSummary(cond) {
    if (!cond) return "(모두)";
    const parts = [
      ...(cond.values || []).map(pivotItemDisplay),
      ...(cond.blank ? [PIVOT_BLANK_DISPLAY] : []),
    ];
    return parts.length === 0 ? "(없음)" : parts.join(", ");
  }

  function pivotRetainLimit(options) {
    const o = normalizePivotOptions(options);
    if (!o.retainDeletedItems) return 0;
    return PIVOT_ITEMS_TO_RETAIN_LIMITS[o.itemsToRetain] || 0;
  }

  function normalizedRowTuplesOfResult(result, arity) {
    const rowKeys = Array.isArray(result?.rowKeys) ? result.rowKeys.map(String) : [];
    let rowTuples;
    if (Array.isArray(result?.rowTuples) && result.rowTuples.length === rowKeys.length) {
      rowTuples = result.rowTuples.map((t) => (Array.isArray(t) ? t.map(String) : splitFallbackTuple(t, arity)));
    } else if (rowKeys.length > 0) {
      rowTuples = rowKeys.map((k) => splitFallbackTuple(k, arity));
    } else {
      return { rowKeys: [], rowTuples: [] };
    }
    for (let i = 0; i < rowKeys.length; i += 1) {
      const tuple = rowTuples[i] || (rowTuples[i] = []);
      while (tuple.length < arity) tuple.push("");
      if (tuple.length > arity) tuplesTrim(tuple, arity);
    }
    return { rowKeys, rowTuples };
  }

  function tuplesTrim(tuple, arity) {
    tuple.length = arity;
  }

  function applyPivotRetainedItems(result, pivot) {
    const arity = Array.isArray(pivot?.rowFields) ? pivot.rowFields.length : 0;
    const limit = pivotRetainLimit(pivot?.options);
    if (!result || arity === 0 || limit <= 0) return result;
    const { rowKeys, rowTuples } = normalizedRowTuplesOfResult(result, arity);
    const seen = new Set(rowTuples.map((t) => JSON.stringify(t)));
    const cached = normalizePivotItemCache(pivot.itemCache, arity);
    const added = [];
    for (const tuple of cached) {
      if (rowTuples.length + added.length >= limit) break;
      const key = JSON.stringify(tuple);
      if (seen.has(key)) continue;
      seen.add(key);
      added.push(tuple);
    }
    if (added.length === 0) return result;
    const vCount = Math.max(1, Array.isArray(pivot.valueFields) ? pivot.valueFields.length : 1);
    const columnCount = Math.max(1, Array.isArray(result.columnKeys) ? result.columnKeys.length : 1);
    const out = { ...result };
    out.rowKeys = [...rowKeys, ...added.map((t) => t.join(TUPLE_SEP))];
    out.rowTuples = [...rowTuples, ...added];
    if (Array.isArray(result.valuesMatrix)) {
      out.valuesMatrix = result.valuesMatrix.map((row) =>
        Array.isArray(row) ? row.map((cell) => (Array.isArray(cell) ? cell.map((n) => (typeof n === "number" ? n : 0)) : [0])) : []
      );
      for (let i = 0; i < added.length; i += 1) {
        out.valuesMatrix.push(Array.from({ length: columnCount }, () => Array(vCount).fill(0)));
      }
    } else if (Array.isArray(result.values) || Array.isArray(result.valueResults)) {
      const key = Array.isArray(result.values) ? "values" : "valueResults";
      out[key] = (result[key] || []).map((val) => {
        const matrix = Array.isArray(val?.matrix) ? [...val.matrix] : [];
        const sample = Array.isArray(matrix[0]) ? matrix[0] : [];
        for (let i = 0; i < added.length; i += 1) {
          matrix.push(sample.map((cell) => (Array.isArray(cell) ? cell.map(() => 0) : 0)));
        }
        const rowTotals = Array.isArray(val?.rowTotals) ? [...val.rowTotals, ...added.map(() => 0)] : val?.rowTotals;
        return { ...val, matrix, ...(rowTotals !== undefined ? { rowTotals } : {}) };
      });
    } else if (Array.isArray(result.matrix)) {
      const sample = Array.isArray(result.matrix[0]) ? result.matrix[0] : [];
      out.matrix = [...result.matrix];
      for (let i = 0; i < added.length; i += 1) {
        out.matrix.push(sample.map((cell) => (Array.isArray(cell) ? cell.map(() => 0) : 0)));
      }
    }
    if (Array.isArray(result.valuesPresent)) {
      out.valuesPresent = result.valuesPresent.map((row) =>
        Array.isArray(row) ? row.map((cell) => (Array.isArray(cell) ? cell.map(() => false) : false)) : []
      );
      for (let i = 0; i < added.length; i += 1) {
        out.valuesPresent.push(Array.from({ length: columnCount }, () => Array(vCount).fill(false)));
      }
    }
    if (Array.isArray(result.valueRowTotals)) {
      out.valueRowTotals = [...result.valueRowTotals, ...added.map(() => Array(vCount).fill(0))];
    }
    if (Array.isArray(result.valueRowTotalsPresent)) {
      out.valueRowTotalsPresent = [...result.valueRowTotalsPresent, ...added.map(() => Array(vCount).fill(false))];
    }
    if (Array.isArray(result.rowTotals)) {
      out.rowTotals = [...result.rowTotals, ...added.map(() => 0)];
    }
    return out;
  }

  function pivotItemCacheFromResult(result, pivot) {
    const arity = Array.isArray(pivot?.rowFields) ? pivot.rowFields.length : 0;
    const limit = pivotRetainLimit(pivot?.options);
    if (!result || arity === 0 || limit <= 0) return [];
    return normalizePivotItemCache(normalizedRowTuplesOfResult(result, arity).rowTuples, arity).slice(0, limit);
  }

  function rememberPivotRowItems(pivot, tuples) {
    if (!pivot || typeof pivot !== "object") return;
    const arity = Array.isArray(pivot.rowFields) ? pivot.rowFields.length : 0;
    if (arity <= 0) return;
    pivotRowItemsByObject.set(pivot, normalizePivotItemCache(tuples, arity));
    pivotToggleMapByObject.delete(pivot);
  }

  function rememberPivotToggles(pivot, toggles) {
    if (!pivot || typeof pivot !== "object") return;
    const map = new Map();
    for (const tg of toggles || []) {
      if (!tg || typeof tg.ref !== "string") continue;
      map.set(tg.ref, { key: String(tg.key || ""), level: Number(tg.level) || 0, expanded: tg.expanded !== false });
    }
    pivotToggleMapByObject.set(pivot, map);
  }

  function rememberPivotTooltips(pivot, tooltips) {
    if (!pivot || typeof pivot !== "object") return;
    const map = new Map();
    for (const tip of tooltips || []) {
      if (!tip || typeof tip.ref !== "string" || typeof tip.text !== "string" || tip.text === "") continue;
      map.set(tip.ref, tip.text);
    }
    pivotTooltipMapByObject.set(pivot, map);
  }

  function pivotTooltipAt(pivot, ref) {
    if (!pivot || typeof pivot !== "object") return null;
    return pivotTooltipMapByObject.get(pivot)?.get(String(ref || "")) || null;
  }

  function rememberPivotDetails(pivot, details) {
    if (!pivot || typeof pivot !== "object") return;
    const map = new Map();
    for (const d of details || []) {
      if (!d || typeof d.ref !== "string") continue;
      map.set(d.ref, {
        rowFields: Array.isArray(d.rowFields) ? d.rowFields.map((x) => ({ col: x.col, value: String(x.value ?? "") })) : [],
        colFields: Array.isArray(d.colFields) ? d.colFields.map((x) => ({ col: x.col, value: String(x.value ?? "") })) : [],
      });
    }
    pivotDetailMapByObject.set(pivot, map);
  }

  function pivotDetailAt(pivot, ref) {
    if (!pivot || typeof pivot !== "object") return null;
    return pivotDetailMapByObject.get(pivot)?.get(String(ref || "")) || null;
  }

  function adoptPivotRuntime(previous, next) {
    if (!previous || !next || typeof previous !== "object" || typeof next !== "object") return;
    if (pivotRowItemsByObject.has(previous)) pivotRowItemsByObject.set(next, pivotRowItemsByObject.get(previous));
    if (pivotToggleMapByObject.has(previous)) pivotToggleMapByObject.set(next, pivotToggleMapByObject.get(previous));
    if (pivotTooltipMapByObject.has(previous)) pivotTooltipMapByObject.set(next, pivotTooltipMapByObject.get(previous));
    if (pivotDetailMapByObject.has(previous)) pivotDetailMapByObject.set(next, pivotDetailMapByObject.get(previous));
  }

  function pivotToggleAt(pivot, ref) {
    if (!pivot || typeof pivot !== "object") return null;
    const map = pivotToggleMapByObject.get(pivot);
    if (!map) return null;
    return map.get(String(ref || "")) || null;
  }

  function pivotRowItems(pivot) {
    if (!pivot || typeof pivot !== "object") return [];
    const arity = Array.isArray(pivot.rowFields) ? pivot.rowFields.length : 0;
    if (arity <= 0) return [];
    const runtime = pivotRowItemsByObject.get(pivot);
    if (runtime) return runtime;
    return normalizePivotItemCache(pivot.itemCache, arity);
  }

  function buildPivotSheetCells(result, spec, anchorRow0 = 0, anchorCol0 = 0) {
    const cells = {};
    const merges = [];
    const put = (row0, col0, text, style) => {
      const str = String(text ?? "");
      if (str !== "") cells[rules.refOf(row0, col0)] = { value: str, formula: "", ...(style ? { style } : {}) };
    };
    const centerAt = (row0, col0) => {
      const ref = rules.refOf(row0, col0);
      if (cells[ref]) cells[ref] = { ...cells[ref], style: { ...(cells[ref].style || {}), textAlign: "center", verticalAlign: "middle" } };
    };
    const mergeAndCenter = (r1, c1, r2, c2) => {
      if (r1 === r2 && c1 === c2) return;
      merges.push({ r1: r1 + 1, c1: c1 + 1, r2: r2 + 1, c2: c2 + 1 });
      centerAt(r1, c1);
    };

    const fieldNames = spec.fieldNames || [];
    const rowFields = Array.isArray(spec.rowFields) ? spec.rowFields : [0];
    const colFields = spec.colFields || [];
    const filterFields = spec.filterFields || [];
    const valueFields = Array.isArray(spec.valueFields)
      ? spec.valueFields
      : [{ col: 0, agg: "sum", name: defaultValueFieldName("sum", fieldNames[0]) }];
    const filters = spec.filters || [];
    const tableLayout = normalizePivotLayout(spec.layout);
    const tableOptions = normalizePivotOptions(spec.options);
    const showRowTotals =
      (tableLayout.grandTotals === "rowsAndColumns" || tableLayout.grandTotals === "rows") &&
      tableOptions.showRowGrandTotals;
    const showColTotals =
      (tableLayout.grandTotals === "rowsAndColumns" || tableLayout.grandTotals === "columns") &&
      tableOptions.showColumnGrandTotals;
    const isErrorText = (raw) => typeof raw === "string" && ERROR_TEXTS.has(raw);
    const valueText = (raw, present = true) => {
      if (isErrorText(raw)) return tableOptions.showErrorValue ? tableOptions.errorValue : raw;
      if (present === false) {
        if (!tableOptions.showBlankCells) return "";
        if (tableOptions.blankCellValue !== "") return tableOptions.blankCellValue;
        return numberText(raw);
      }
      return numberText(raw);
    };

    const tooltips = [];
    const details = [];
    const propText = (fields, tuple) =>
      fields
        .map((col, i) => {
          const value = pivotItemDisplay(tuple?.[i] ?? "");
          return value === "" ? "" : (fieldNames[col] || "열 " + (col + 1)) + ": " + value;
        })
        .filter(Boolean)
        .join(", ");
    const tipFor = (valueField, text, rowTuple, colTuple) => {
      if (!tableOptions.showContextualTooltips || !text) return "";
      const base = (valueField?.name || "값") + " = " + text;
      if (!tableOptions.showPropertiesInTooltips) return base;
      const props = [propText(rowFields, rowTuple), propText(colFields, colTuple)].filter(Boolean).join(", ");
      return props ? props + " · " + base : base;
    };
    const detailOf = (rowTuple, colTuple) => ({
      rowFields: rowFields.map((col, i) => ({ col, value: rowTuple?.[i] ?? "" })),
      colFields: colFields.map((col, i) => ({ col, value: colTuple?.[i] ?? "" })),
    });
    const putValue = (row0, col0, text, valueField, rowTuple, colTuple, recordDetail = false) => {
      if (text === "") return;
      put(row0, col0, text);
      const ref = rules.refOf(row0, col0);
      const tip = tipFor(valueField, text, rowTuple, colTuple);
      if (tip) tooltips.push({ ref, text: tip });
      if (recordDetail) details.push({ ref, ...detailOf(rowTuple, colTuple) });
    };

    const norm = normalizePivotResult(result, { rowFields, colFields, valueFields });
    applyPivotResultOptions(norm, rowFields, colFields, tableOptions);
    const colTupleOf = (c) => (colFields.length > 0 ? norm.columnTuples?.[c] || [] : []);
    const R = rowFields.length;
    const classic = tableOptions.classicLayout === true;
    const reportLayout = classic && tableLayout.reportLayout === "compact" ? "tabular" : tableLayout.reportLayout;
    const compact = reportLayout === "compact";
    const outline = reportLayout === "outline";
    const repeatLabels = classic ? true : tableLayout.repeatLabels || (!compact && !outline);
    const mergeLabels = tableOptions.mergeLabels === true && !compact;
    const L = R === 0 ? 1 : compact ? 1 : R;
    const V = valueFields.length;
    const F = filterFields.length;
    const twoWay = colFields.length > 0 || (V === 1 && norm.columnKeys.length > 1);
    const colLabels = twoWay
      ? (norm.columnKeys.length > 0 ? norm.columnKeys : [PIVOT_BLANK_KEY])
      : ["Total"];
    const colLabel = (c) => {
      const tuple = norm.columnTuples?.[c];
      if (Array.isArray(tuple) && tuple.length > 0) return tuple.map(pivotItemDisplay).join(" / ");
      return pivotItemDisplay(colLabels[c]);
    };
    const C = colLabels.length;

    const filterArea = pivotFilterPositions(F, tableOptions);
    for (let fi = 0; fi < F; fi += 1) {
      const fCol = filterFields[fi];
      const pos = filterArea.positions[fi];
      const conds = filters.filter((c) => c.col === fCol);
      const summary = conds.length <= 1 ? formatFilterSummary(conds[0]) : conds.map(formatFilterSummary).join(" & ");
      if (tableOptions.showFieldCaptions) {
        put(anchorRow0 + pos.rowOff, anchorCol0 + pos.colOff, fieldNames[fCol] || "필터 " + (fi + 1));
      }
      put(anchorRow0 + pos.rowOff, anchorCol0 + pos.colOff + 1, summary);
    }

    const bodyStartRow = anchorRow0 + (F > 0 ? filterArea.rows + 1 : 0);
    const multiHeader = twoWay && V > 1;
    const rowHeaderRow = multiHeader ? bodyStartRow + 1 : bodyStartRow;
    const dataStartRow = rowHeaderRow + 1;

    if (tableOptions.showFieldCaptions) {
      if (R === 0) {
        put(rowHeaderRow, anchorCol0, "값");
      } else if (compact) {
        const headerText = R === 1 ? fieldNames[rowFields[0]] || "행" : "행 레이블";
        put(rowHeaderRow, anchorCol0, headerText);
      } else {
        for (let rf = 0; rf < R; rf += 1) {
          const fCol = rowFields[rf];
          put(rowHeaderRow, anchorCol0 + rf, fieldNames[fCol] || "행");
        }
      }
    }

    let totalCols;
    if (V === 0) {
      if (twoWay) {
        for (let c = 0; c < C; c += 1) {
          const label = colLabel(c);
          put(rowHeaderRow, anchorCol0 + L + c, label);
        }
        totalCols = L + C;
      } else {
        totalCols = L;
      }
    } else if (!twoWay && V === 1) {
      if (tableOptions.showFieldCaptions) put(rowHeaderRow, anchorCol0 + L, valueFields[0].name);
      totalCols = L + 1;
    } else if (!twoWay) {
      if (tableOptions.showFieldCaptions) {
        for (let v = 0; v < V; v += 1) {
          put(rowHeaderRow, anchorCol0 + L + v, valueFields[v].name);
        }
      }
      totalCols = L + V;
    } else if (V === 1) {
      for (let c = 0; c < C; c += 1) {
        const label = colLabel(c);
        put(rowHeaderRow, anchorCol0 + L + c, label);
      }
      if (showRowTotals) put(rowHeaderRow, anchorCol0 + L + C, "합계");
      totalCols = L + C + (showRowTotals ? 1 : 0);
    } else {
      for (let c = 0; c < C; c += 1) {
        const label = colLabel(c);
        put(bodyStartRow, anchorCol0 + L + c * V, label);
        if (mergeLabels) mergeAndCenter(bodyStartRow, anchorCol0 + L + c * V, bodyStartRow, anchorCol0 + L + c * V + V - 1);
        if (tableOptions.showFieldCaptions) {
          for (let v = 0; v < V; v += 1) {
            put(rowHeaderRow, anchorCol0 + L + c * V + v, valueFields[v].name);
          }
        }
      }
      if (showRowTotals) {
        put(bodyStartRow, anchorCol0 + L + C * V, "합계");
        if (mergeLabels) mergeAndCenter(bodyStartRow, anchorCol0 + L + C * V, bodyStartRow, anchorCol0 + L + C * V + V - 1);
        if (tableOptions.showFieldCaptions) {
          for (let v = 0; v < V; v += 1) {
            put(rowHeaderRow, anchorCol0 + L + C * V + v, valueFields[v].name);
          }
        }
      }
      totalCols = L + C * V + (showRowTotals ? V : 0);
    }
    if (F > 0) totalCols = Math.max(totalCols, filterArea.cols);

    const collapsedKeys = new Set(normalizePivotCollapsed(spec.collapsed));
    const collapsedPrefixes = [];
    if (R > 1 && collapsedKeys.size > 0) {
      for (const key of collapsedKeys) {
        try {
          const parsed = JSON.parse(key);
          if (Array.isArray(parsed) && parsed.length >= 1 && parsed.length <= R - 1 && parsed.every((x) => typeof x === "string")) {
            collapsedPrefixes.push({ key, tuple: parsed, level: parsed.length - 1 });
          }
        } catch {
          /* ignore malformed collapse keys */
        }
      }
      collapsedPrefixes.sort((a, b) => a.tuple.length - b.tuple.length);
    }
    const collapsedPrefixOf = (tuple) => {
      for (const cp of collapsedPrefixes) {
        if (cp.tuple.length > tuple.length) continue;
        let match = true;
        for (let i = 0; i < cp.tuple.length; i += 1) {
          if ((tuple[i] ?? "") !== cp.tuple[i]) {
            match = false;
            break;
          }
        }
        if (match) return cp;
      }
      return null;
    };
    const subMaps = (norm.rowSubtotals || []).map((level) =>
      new Map((level || []).map((group) => [(group.tuple || []).join(TUPLE_SEP), group]))
    );
    const makeSub = (level, tuple) => {
      const prefix = tuple.slice(0, level + 1);
      const group = subMaps[level]?.get(prefix.join(TUPLE_SEP));
      if (!group) return null;
      return {
        kind: "subtotal",
        level,
        tuple: prefix,
        matrix: group.matrix || [],
        matrixPresent: group.matrixPresent || [],
        totals: group.totals || [],
        totalsPresent: group.totalsPresent || [],
      };
    };

    let displayRows = R === 0
      ? []
      : norm.rowTuples.map((tuple, r) => ({ kind: "detail", r, tuple: tuple || [] }));
    if (collapsedPrefixes.length > 0 && displayRows.length > 0) {
      const done = new Set();
      const filtered = [];
      for (const row of displayRows) {
        const cp = collapsedPrefixOf(row.tuple);
        if (!cp) {
          filtered.push(row);
          continue;
        }
        if (done.has(cp.key)) continue;
        done.add(cp.key);
        const sub = makeSub(cp.level, row.tuple);
        if (sub) {
          filtered.push({
            kind: "collapsed",
            level: cp.level,
            tuple: cp.tuple,
            matrix: sub.matrix,
            matrixPresent: sub.matrixPresent,
            totals: sub.totals,
            totalsPresent: sub.totalsPresent,
            r: row.r,
          });
        } else {
          filtered.push({ kind: "detail", r: row.r, tuple: row.tuple });
        }
      }
      displayRows = filtered;
    }
    if (R > 1 && tableLayout.subtotals !== "none" && displayRows.length > 0) {
      const isCollapsedGroup = (tuple) => Boolean(collapsedPrefixOf(tuple));
      if (tableLayout.subtotals === "top") {
        const withSubs = [];
        for (let r = 0; r < displayRows.length; r += 1) {
          const tuple = displayRows[r].tuple;
          const prev = displayRows[r - 1]?.tuple;
          for (let l = 0; l < R - 1; l += 1) {
            const key = tuple.slice(0, l + 1).join(TUPLE_SEP);
            const prevKey = prev ? prev.slice(0, l + 1).join(TUPLE_SEP) : null;
            if (prevKey !== key && !isCollapsedGroup(tuple)) {
              const sub = makeSub(l, tuple);
              if (sub) withSubs.push(sub);
            }
          }
          withSubs.push(displayRows[r]);
        }
        displayRows = withSubs;
      } else if (tableLayout.subtotals === "bottom") {
        const withSubs = [];
        for (let r = 0; r < displayRows.length; r += 1) {
          const tuple = displayRows[r].tuple;
          withSubs.push(displayRows[r]);
          const next = displayRows[r + 1]?.tuple;
          for (let l = R - 2; l >= 0; l -= 1) {
            const key = tuple.slice(0, l + 1).join(TUPLE_SEP);
            const nextKey = next ? next.slice(0, l + 1).join(TUPLE_SEP) : null;
            if (nextKey !== key && !isCollapsedGroup(tuple)) {
              const sub = makeSub(l, tuple);
              if (sub) withSubs.push(sub);
            }
          }
        }
        displayRows = withSubs;
      }
    }
    const seenTogglePrefixes = Array.from({ length: Math.max(0, R - 1) }, () => new Set());
    const toggles = [];

    let dataRow = dataStartRow;
    let prevTuple = null;
    let prevDetail = null;
    const rowRecords = [];
    for (const displayRow of displayRows) {
      const row0 = dataRow;
      const isCollapsed = displayRow.kind === "collapsed";
      if (displayRow.kind === "detail" || isCollapsed) {
        const r = displayRow.r;
        const tuple = displayRow.tuple;
        if (R > 0) {
          if (compact) {
            let text = "";
            const indentStep = 2 * Math.max(0, tableOptions.indent);
            for (let rf = 0; rf < tuple.length; rf += 1) {
              const raw = tuple[rf] ?? "";
              const show = repeatLabels || rf === 0 || raw === "" || !prevTuple || prevTuple[rf] !== raw;
              if (show) text += (text ? " " : "") + " ".repeat(indentStep * rf) + pivotItemDisplay(raw);
            }
            put(row0, anchorCol0, text);
          } else {
            for (let rf = 0; rf < tuple.length; rf += 1) {
              const raw = tuple[rf] ?? "";
              if (mergeLabels && rf < R - 1) {
                const sameRun = prevDetail && prevDetail.row0 === row0 - 1 && prevDetail.tuple[rf] === raw && raw !== "";
                if (sameRun) continue;
              } else if (outline && rf < R - 1 && !repeatLabels && prevTuple && prevTuple[rf] === raw && raw !== "") {
                continue;
              }
              put(row0, anchorCol0 + rf, pivotItemDisplay(raw));
            }
          }
        }
        prevTuple = tuple;
        prevDetail = { row0, tuple };
        rowRecords.push({ kind: "detail", row0, tuple });
        const valueAt = (c, v) => {
          if (isCollapsed) return valueText(displayRow.matrix?.[c]?.[v], displayRow.matrixPresent?.[c]?.[v] !== false);
          const val = norm.values[v];
          return valueText(val.matrix?.[r]?.[c], val.present?.[r]?.[c] !== false);
        };
        const rowTotalAt = (v) => {
          if (isCollapsed) return valueText(displayRow.totals?.[v], displayRow.totalsPresent?.[v] !== false);
          const val = norm.values[v];
          return valueText(val.rowTotals?.[r], val.rowTotalsPresent?.[r] !== false);
        };
        if (V > 0) {
          if (!twoWay) {
            for (let v = 0; v < V; v += 1) {
              putValue(row0, anchorCol0 + L + v, valueAt(0, v), valueFields[v], tuple, [], true);
            }
          } else if (V === 1) {
            for (let c = 0; c < C; c += 1) {
              putValue(row0, anchorCol0 + L + c, valueAt(c, 0), valueFields[0], tuple, colTupleOf(c), true);
            }
            if (showRowTotals) putValue(row0, anchorCol0 + L + C, rowTotalAt(0), valueFields[0], tuple, [], true);
          } else {
            for (let c = 0; c < C; c += 1) {
              for (let v = 0; v < V; v += 1) {
                putValue(row0, anchorCol0 + L + c * V + v, valueAt(c, v), valueFields[v], tuple, colTupleOf(c), true);
              }
            }
            if (showRowTotals) {
              for (let v = 0; v < V; v += 1) {
                putValue(row0, anchorCol0 + L + C * V + v, rowTotalAt(v), valueFields[v], tuple, [], true);
              }
            }
          }
        }
      } else {
        const labelTuple = displayRow.tuple || [];
        const lastLabel = labelTuple[labelTuple.length - 1] ?? "";
        const labelText = lastLabel ? pivotItemDisplay(lastLabel) + " 합계" : "합계";
        const labelCol = compact ? 0 : Math.min(displayRow.level, Math.max(0, L - 1));
        put(row0, anchorCol0 + labelCol, labelText);
        rowRecords.push({ kind: "subtotal", row0, tuple: [] });
        if (V > 0) {
          const subTuple = displayRow.tuple || [];
          if (!twoWay) {
            for (let v = 0; v < V; v += 1) {
              putValue(row0, anchorCol0 + L + v, valueText(displayRow.totals[v], displayRow.totalsPresent?.[v] !== false), valueFields[v], subTuple, []);
            }
          } else if (V === 1) {
            for (let c = 0; c < C; c += 1) {
              putValue(row0, anchorCol0 + L + c, valueText(displayRow.matrix?.[c]?.[0], displayRow.matrixPresent?.[c]?.[0] !== false), valueFields[0], subTuple, colTupleOf(c));
            }
            if (showRowTotals) {
              putValue(row0, anchorCol0 + L + C, valueText(displayRow.totals[0], displayRow.totalsPresent?.[0] !== false), valueFields[0], subTuple, []);
            }
          } else {
            for (let c = 0; c < C; c += 1) {
              for (let v = 0; v < V; v += 1) {
                putValue(row0, anchorCol0 + L + c * V + v, valueText(displayRow.matrix?.[c]?.[v], displayRow.matrixPresent?.[c]?.[v] !== false), valueFields[v], subTuple, colTupleOf(c));
              }
            }
            if (showRowTotals) {
              for (let v = 0; v < V; v += 1) {
                putValue(row0, anchorCol0 + L + C * V + v, valueText(displayRow.totals[v], displayRow.totalsPresent?.[v] !== false), valueFields[v], subTuple, []);
              }
            }
          }
        }
      }
      if (R > 1 && tableOptions.showExpandCollapse !== false) {
        const tuple = displayRow.tuple || [];
        const maxLevel = isCollapsed ? Math.min(displayRow.level, R - 2) : Math.min(tuple.length - 2, R - 2);
        for (let l = 0; l <= maxLevel; l += 1) {
          const prefix = tuple.slice(0, l + 1);
          if (prefix.length < l + 1 || prefix[l] === "") continue;
          const prefixKey = prefix.join(TUPLE_SEP);
          if (seenTogglePrefixes[l]?.has(prefixKey)) continue;
          seenTogglePrefixes[l].add(prefixKey);
          const key = JSON.stringify(prefix);
          const col0 = compact ? 0 : Math.min(l, Math.max(0, L - 1));
          const toggleCol0 = anchorCol0 + col0;
          toggles.push({ row0, col0: toggleCol0, ref: rules.refOf(row0, toggleCol0), level: l, key, expanded: !collapsedKeys.has(key) });
        }
      }
      dataRow += tableLayout.blankRows ? 2 : 1;
    }

    if (mergeLabels && R > 1) {
      for (let rf = 0; rf < R - 1; rf += 1) {
        let start = null;
        let last = null;
        let label = "";
        const flush = () => {
          if (start !== null && last !== null && last > start) mergeAndCenter(start, anchorCol0 + rf, last, anchorCol0 + rf);
          start = null;
          last = null;
          label = "";
        };
        for (const rec of rowRecords) {
          if (rec.kind !== "detail") {
            flush();
            continue;
          }
          const cur = rec.tuple[rf] ?? "";
          if (cur === "") {
            flush();
            continue;
          }
          if (start !== null && cur === label && last !== null && rec.row0 === last + 1) {
            last = rec.row0;
          } else {
            flush();
            start = rec.row0;
            last = rec.row0;
            label = cur;
          }
        }
        flush();
      }
    }

    const displayCount = displayRows.length;
    const lastWrittenRow = dataStartRow + (tableLayout.blankRows ? Math.max(0, displayCount * 2 - 2) : Math.max(0, displayCount - 1));
    const baseLastRow = V === 0 ? Math.max(rowHeaderRow, lastWrittenRow) : lastWrittenRow;
    const totalRow = V > 0 && showColTotals ? dataRow : baseLastRow;
    if (V > 0 && showColTotals) {
      put(totalRow, anchorCol0, "합계");
      if (!twoWay) {
        for (let v = 0; v < V; v += 1) {
          const val = norm.values[v];
          putValue(totalRow, anchorCol0 + L + v, valueText(val.grandTotal, val.grandTotalPresent !== false), valueFields[v], [], []);
        }
      } else if (V === 1) {
        const val = norm.values[0];
        for (let c = 0; c < C; c += 1) {
          putValue(totalRow, anchorCol0 + L + c, valueText(val.columnTotals[c] ?? 0, val.columnTotalsPresent?.[c] !== false), valueFields[0], [], colTupleOf(c));
        }
        if (showRowTotals) putValue(totalRow, anchorCol0 + L + C, valueText(val.grandTotal, val.grandTotalPresent !== false), valueFields[0], [], []);
      } else {
        for (let c = 0; c < C; c += 1) {
          for (let v = 0; v < V; v += 1) {
            const val = norm.values[v];
            putValue(totalRow, anchorCol0 + L + c * V + v, valueText(val.columnTotals[c] ?? 0, val.columnTotalsPresent?.[c] !== false), valueFields[v], [], colTupleOf(c));
          }
        }
        if (showRowTotals) {
          for (let v = 0; v < V; v += 1) {
            const val = norm.values[v];
            putValue(totalRow, anchorCol0 + L + C * V + v, valueText(val.grandTotal, val.grandTotalPresent !== false), valueFields[v], [], []);
          }
        }
      }
    }

    const lastCol0 = anchorCol0 + Math.max(1, totalCols) - 1;
    const location = rules.refOf(anchorRow0, anchorCol0) + ":" + rules.refOf(totalRow, lastCol0);
    const toggleByRef = new Map();
    for (const tg of toggles) {
      const prev = toggleByRef.get(tg.ref);
      if (!prev || tg.level > prev.level) toggleByRef.set(tg.ref, tg);
    }
    const dedupedToggles = [...toggleByRef.values()];
    rememberPivotToggles(spec, dedupedToggles);
    rememberPivotTooltips(spec, tooltips);
    rememberPivotDetails(spec, details);
    return {
      cells,
      rows: totalRow + 1,
      location,
      merges,
      rowTuples: norm.rowTuples,
      toggles: dedupedToggles,
      tooltips,
      details,
    };
  }

  // Legacy 1-row, 1-value helper preserved for existing callers and unit tests.
  function pivotCells(result, labels) {
    const hasCol = Boolean(labels?.col);
    const built = buildPivotSheetCells(
      result,
      {
        fieldNames: [labels?.row || "행", labels?.col || "열"],
        rowFields: [0],
        colFields: hasCol ? [1] : [],
        filterFields: [],
        valueFields: [{ col: 0, agg: "sum", name: labels?.value || "값" }],
        filters: [],
      },
      0,
      0
    );
    return { cells: built.cells, rows: built.rows };
  }

  const boxesOverlap1 = (a, b) => a.r2 >= a.r1 && b.r2 >= b.r1 && a.r1 <= b.r2 && a.r2 >= b.r1 && a.c1 <= b.c2 && a.c2 >= b.c1;

  // Why a refresh may not go on: a grown pivot may not cover another pivot table (one of the refresh or one that stays), a table
  // or its own source (the same rule as 데이터 원본 변경). `plans` hold `{ sheet, oldName, newBox, working }`; `layout` is the sheet
  // layout (`pivotsOf`, `pivotBox`, `tablesIn`). `null` when the refresh may go on.
  function refreshBlockedBy(plans, layout) {
    for (const plan of plans) {
      const { sheet, newBox, working } = plan;
      const src = working.sourceSheet === sheet ? parseSingleBox0(working.sourceRange) : null;
      if (src && boxesOverlap1(newBox, { r1: src.row0 + 1, c1: src.col0 + 1, r2: src.row1 + 1, c2: src.col1 + 1 })) {
        return "피벗 테이블 배치 영역이 데이터 원본 범위와 겹칩니다.";
      }
      const staying = layout.pivotsOf(sheet)
        .filter((p) => !plans.some((q) => q.sheet === sheet && q.oldName === p.name))
        .map((p) => layout.pivotBox(p));
      const refreshed = plans.filter((q) => q !== plan && q.sheet === sheet).map((q) => q.newBox);
      if ([...staying, ...refreshed].some((b) => boxesOverlap1(b, newBox)) || layout.tablesIn(sheet, newBox.r1, newBox.c1, newBox.r2, newBox.c2).length > 0) {
        return "피벗 테이블 영역이 다른 표 또는 피벗 테이블과 겹칩니다.";
      }
    }
    return null;
  }

  // Whether the grown pivot of `plan` covers a cell of `cells` (the sheet's cell map) outside its old area that holds a value or a formula.
  // The 1-based sheet rows and columns a pivot repeats in printings: its report-header rows and its row-label columns.
  // `box` is the pivot's 1-based location rectangle (`sheet-layout.js pivotBox`).
  function pivotPrintRanges(pivot, box) {
    if (!pivot || !box || box.r2 < box.r1) return null;
    const rows = Array.isArray(pivot.rowFields) ? pivot.rowFields.length : 1;
    const filters = Array.isArray(pivot.filterFields) ? pivot.filterFields.length : 0;
    const values = Array.isArray(pivot.valueFields) ? pivot.valueFields.length : 1;
    const layout = normalizePivotLayout(pivot.layout);
    const options = normalizePivotOptions(pivot.options);
    const classic = options.classicLayout === true;
    const reportLayout = classic && layout.reportLayout === "compact" ? "tabular" : layout.reportLayout;
    const labels = rows === 0 ? 1 : reportLayout === "compact" ? 1 : rows;
    const filterRows = pivotFilterAreaRows(filters, options);
    const bodyStart = box.r1 + (filters > 0 ? filterRows + 1 : 0);
    const multiHeader = (Array.isArray(pivot.colFields) ? pivot.colFields.length : 0) > 0 && values > 1;
    const rowsEnd = Math.min(box.r2, bodyStart + (multiHeader ? 1 : 0));
    const colsEnd = Math.min(box.c2, box.c1 + labels - 1);
    return { rows: [bodyStart, rowsEnd], cols: [box.c1, colsEnd] };
  }

  // Whether the pivot's options let `row`/`col` (1-based sheet coordinates inside `box`) be edited: only value-area cells
  // when `enableEditInValueArea` is on; row labels, filter area and headers stay read-only.
  function pivotAllowsEdit(pivot, box, row, col) {
    if (!pivot || !box) return false;
    const options = normalizePivotOptions(pivot.options);
    if (options.enableEditInValueArea !== true) return false;
    const rows = Array.isArray(pivot.rowFields) ? pivot.rowFields.length : 1;
    const filters = Array.isArray(pivot.filterFields) ? pivot.filterFields.length : 0;
    const values = Array.isArray(pivot.valueFields) ? pivot.valueFields.length : 1;
    const layout = normalizePivotLayout(pivot.layout);
    const classic = options.classicLayout === true;
    const reportLayout = classic && layout.reportLayout === "compact" ? "tabular" : layout.reportLayout;
    const compact = reportLayout === "compact";
    const labels = rows === 0 ? 1 : compact ? 1 : rows;
    const filterRows = pivotFilterAreaRows(filters, options);
    const bodyStart = box.r1 + (filters > 0 ? filterRows + 1 : 0);
    const multiHeader = (Array.isArray(pivot.colFields) ? pivot.colFields.length : 0) > 0 && values > 1;
    const dataStart = bodyStart + (multiHeader ? 2 : 1);
    const valueStartCol = box.c1 + labels;
    return row >= dataStart && row <= box.r2 && col >= valueStartCol && col <= box.c2;
  }

  // Data rows a pivot reads from its source range: the source box rows minus the header row.
  function pivotSourceRowCount(pivot) {
    const box = parseSingleBox0(pivot?.sourceRange);
    if (!box) return 0;
    const rows = box.row1 - box.row0 + 1;
    return Math.max(0, rows - (pivot?.hasHeader !== false ? 1 : 0));
  }

  function coversOtherData({ oldBox, newBox }, cells, refOf) {
    if (!cells) return false;
    for (let r = newBox.r1; r <= newBox.r2; r += 1) {
      for (let c = newBox.c1; c <= newBox.c2; c += 1) {
        if (r >= oldBox.r1 && r <= oldBox.r2 && c >= oldBox.c1 && c <= oldBox.c2) continue;
        const cur = cells[refOf(r - 1, c - 1)];
        if (cur && (String(cur.value ?? "") !== "" || String(cur.formula ?? "") !== "")) return true;
      }
    }
    return false;
  }

  host.__CONSORSOFFICE_SHEET_PIVOT_MODEL__ = {
    MAX_PIVOTS_PER_SHEET,
    MAX_PIVOTS_TOTAL,
    MAX_PIVOT_FIELDS,
    MAX_PIVOT_CELLS,
    MAX_SLICERS_PER_PIVOT,
    isValidSlicerSpec,
    AGG_KINDS,
    AGG_LABELS,
    aggLabelOf,
    defaultValueFieldName,
    numberText,
    PIVOT_BLANK_KEY,
    PIVOT_BLANK_DISPLAY,
    isPivotBlankText,
    pivotItemDisplay,
    builtinCustomLists: () => PIVOT_CUSTOM_LISTS.map((list) => [...list]),
    parseSingleBox0,
    normalizeRangeA1,
    normalizePivotLayout,
    PIVOT_LAYOUT_DEFAULTS,
    normalizePivotOptions,
    compactPivotOptions,
    PIVOT_OPTIONS_DEFAULTS,
    effectivePivotFilters,
    pivotFilterPositions,
    pivotFilterAreaRows,
    pivotsFromJson,
    resolveCacheId,
    uniquePivotName,
    buildPivotRequest,
    computePivotWithReader,
    normalizePivotResult,
    buildPivotSheetCells,
    pivotCells,
    refreshBlockedBy,
    pivotSourceRowCount,
    coversOtherData,
    pivotAllowsEdit,
    pivotPrintRanges,
    normalizePivotItemCache,
    normalizePivotCollapsed,
    pivotRetainLimit,
    applyPivotRetainedItems,
    pivotItemCacheFromResult,
    rememberPivotRowItems,
    pivotRowItems,
    rememberPivotToggles,
    rememberPivotTooltips,
    pivotTooltipAt,
    rememberPivotDetails,
    pivotDetailAt,
    adoptPivotRuntime,
    pivotToggleAt,
    pivotToggleMapByObject,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
