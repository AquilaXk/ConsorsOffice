(function (host) {
  "use strict";

  // Range-wide cell formatting (bold, italic, underline, strikethrough, font size). The format is
  // written to the sheet MODEL (`sheetDataStore`) for every cell of the selected range, so rows and
  // columns outside the virtualized DOM window receive it too and re-rendered cells show it.
  const SIZE_PRESETS = ["13px", "15px", "17px", "12px"];
  // Whole-sheet selections (Ctrl+A is 1,048,576 x 16,384) are clamped to the used extent above this.
  const MAX_FORMAT_CELLS = 1000000;
  // Selections larger than this refresh the toolbar state after a short delay while navigating.
  const EAGER_STATE_CELLS = 20000;
  const STATE_DELAY_MS = 120;
  // Ranges up to this many cells are read by address (see computeRangeMasks).
  const DIRECT_AREA_CELLS = 4096;
  // Alignment, wrapping and borders (PD-207) are keys of the same style object.
  const look = host.__CONSORSOFFICE_SHEET_LOOK__;
  const STYLE_KEYS = ["fontWeight", "fontStyle", "textDecoration", "fontSize", "fontFamily", "numFmt", "baseline", "shrinkToFit", ...look.LOOK_KEYS];
  const MAX_FONTS = 512;
  const FONT_NAME_RE = /^[^\u0000-\u001f"'\\;{}<>`]{1,64}$/u;

  function normalizeFontFamily(raw) {
    if (typeof raw !== "string") return "";
    const t = raw.trim();
    const inner = /^(['"])(.*)\1$/s.exec(t)?.[2]?.trim() ?? t;
    return FONT_NAME_RE.test(inner) ? inner : "";
  }
  const COMMANDS = {
    "sheet-home-bold": "bold",
    "sheet-home-italic": "italic",
    "sheet-home-underline": "underline",
    "sheet-home-strike": "strike",
    "sheet-home-style": "fontSize",
  };
  const BUTTON_IDS = {
    bold: "btn-stylebar-bold",
    italic: "btn-stylebar-italic",
    underline: "btn-stylebar-underline",
    strike: "btn-stylebar-strike",
  };
  const HOME_BUTTON_IDS = {
    bold: "btn-sheet-home-bold",
    italic: "btn-sheet-home-italic",
    underline: "btn-sheet-home-underline",
  };

  const FLAG_BITS = { bold: 1, italic: 2, underline: 4, strike: 8 };

  function entryMask(entry) {
    const st = entry?.style;
    if (!st) return 0;
    let m = 0;
    const fw = st.fontWeight;
    if (fw === "600" || fw === "bold" || Number(fw) >= 600) m |= 1;
    if (st.fontStyle === "italic") m |= 2;
    const td = st.textDecoration;
    if (typeof td === "string" && td.length > 0) {
      if (td.includes("underline")) m |= 4;
      if (td.includes("line-through")) m |= 8;
    }
    return m;
  }

  function hasFlag(entry, kind) {
    return (entryMask(entry) & (FLAG_BITS[kind] || 0)) !== 0;
  }

  function writeFlag(style, kind, on) {
    if (kind === "bold") style.fontWeight = on ? "600" : "";
    else if (kind === "italic") style.fontStyle = on ? "italic" : "";
    else {
      const td = typeof style.textDecoration === "string" ? style.textDecoration : "";
      const hasU = kind === "underline" ? on : td.includes("underline");
      const hasS = kind === "strike" ? on : td.includes("line-through");
      if (hasU && hasS) style.textDecoration = "underline line-through";
      else if (hasU) style.textDecoration = "underline";
      else if (hasS) style.textDecoration = "line-through";
      else style.textDecoration = "";
    }
  }

  // Editor style <-> save payload `style` (PD-089). The editor keeps CSS strings in the model
  // (`fontWeight`, `fontStyle`, `textDecoration`, `fontSize` in px) and the number format code
  // (`numFmt`, PD-193); the payload carries flags, `sizePt` (1 px = 0.75 pt) and `nf`, the 1-based
  // entry of the sheet's `numFmts` list (`internNf` adds a code to it, `codes` is that list).
  const PT_PER_PX = 0.75;
  const FLAG_KINDS = ["bold", "italic", "underline", "strike"];
  const MIN_SIZE_PT = 1;
  const MAX_SIZE_PT = 409;
  const closedFlag = (value) => value === true || (typeof value === "string" ? value !== "" : value !== undefined && value !== null && value !== false && value !== 0);

  function styleToPayload(style, internNf, internFn, internCs) {
    if (!style) return null;
    const out = {};
    const cs = style.cellStyle && internCs ? internCs(style.cellStyle) : 0;
    if (cs > 0) out.cs = cs;
    if (typeof style.numFmt === "string" && style.numFmt && internNf) {
      const nf = internNf(style.numFmt);
      if (nf > 0) out.nf = nf;
    }
    const cleanFont = normalizeFontFamily(style.fontFamily);
    if (cleanFont) {
      if (internFn) {
        const fn = internFn(cleanFont);
        if (fn > 0) out.fn = fn;
      } else {
        out.font = cleanFont;
      }
    }
    if (look.H_ALIGNS.includes(style.textAlign)) out.ha = style.textAlign;
    if (look.V_ALIGNS.includes(style.verticalAlign)) out.va = style.verticalAlign;
    if (style.wrap) out.wrap = true;
    const rot = look.normRot?.(style.textRotation) || 0;
    if (rot) out.rot = rot;
    const ind = look.normIndent?.(style.indent) || 0;
    if (ind) out.ind = ind;
    const border = look.freezeBorder(style.border);
    if (border) out.bd = { ...border };
    // Only an exact `true` unlocks a cell; a damaged locked or hidden flag stays closed.
    if (style.unlocked === true) out.unlocked = true;
    if (closedFlag(style.locked)) out.locked = true;
    if (closedFlag(style.hideFormula)) out.hideFormula = true;
    if (look.normalizeColor(style.fill) === style.fill) out.fill = style.fill;
    if (look.normalizeColor(style.fontColor) === style.fontColor) out.fc = style.fontColor;
    const mask = entryMask({ style });
    if (mask & 1) out.bold = true;
    if (mask & 2) out.italic = true;
    if (mask & 4) out.underline = true;
    if (mask & 8) out.strike = true;
    const px = /^(\d+(?:\.\d+)?)px$/.exec(String(style.fontSize || "").trim());
    if (px) {
      const pt = Math.round(Number(px[1]) * PT_PER_PX * 100) / 100;
      if (pt >= MIN_SIZE_PT && pt <= MAX_SIZE_PT) out.sizePt = pt;
    }
    return Object.keys(out).length > 0 ? out : null;
  }

  function styleFromPayload(payload, codes, fonts) {
    if (!payload || typeof payload !== "object") return null;
    const numfmt = host.__CONSORSOFFICE_SHEET_NUMFMT__;
    const maxCodes = numfmt?.MAX_CODES ?? 512;
    const code = Number.isInteger(payload.nf)
      && payload.nf >= 1
      && Array.isArray(codes)
      && codes.length <= maxCodes
      ? codes[payload.nf - 1]
      : "";
    const rawFont = Number.isInteger(payload.fn) && Array.isArray(fonts) ? fonts[payload.fn - 1] : payload.font;
    const fontFamily = normalizeFontFamily(rawFont);
    const style = { fontWeight: "", fontStyle: "", textDecoration: "", fontSize: "" };
    if (typeof code === "string" && code !== "" && (!numfmt || numfmt.codeWithinBounds(code))) style.numFmt = code;
    if (fontFamily) style.fontFamily = fontFamily;
    FLAG_KINDS.forEach((kind) => {
      if (payload[kind] === true) writeFlag(style, kind, true);
    });
    if (Number.isFinite(payload.sizePt) && payload.sizePt >= MIN_SIZE_PT && payload.sizePt <= MAX_SIZE_PT) {
      style.fontSize = Math.round((payload.sizePt / PT_PER_PX) * 100) / 100 + "px";
    }
    if (look.H_ALIGNS.includes(payload.ha)) style.textAlign = payload.ha;
    if (payload.va === "top" || payload.va === "middle") style.verticalAlign = payload.va;
    if (payload.wrap === true) style.wrap = true;
    if ((Number.isInteger(payload.rot) && payload.rot >= -90 && payload.rot <= 90 && payload.rot !== 0) || payload.rot === 255) style.textRotation = payload.rot;
    if (Number.isInteger(payload.ind) && payload.ind >= 1 && payload.ind <= 15) style.indent = payload.ind;
    const border = look.freezeBorder(payload.bd);
    if (border) style.border = border;
    if (payload.unlocked === true) style.unlocked = true;
    else if (payload.locked === true) style.locked = true;
    if (payload.hideFormula === true) style.hideFormula = true;
    if (style.unlocked && style.locked) {
      delete style.unlocked;
      style.locked = true;
    }
    const fill = look.normalizeColor(payload.fill);
    if (fill) style.fill = fill;
    const fontColor = look.normalizeColor(payload.fc);
    if (fontColor) style.fontColor = fontColor;
    const named = Number.isInteger(payload.cs) ? host.__CONSORSOFFICE_SHEET_CELL_STYLE_LIST__?.nameAt(payload.cs) : "";
    if (named) style.cellStyle = named;
    return Object.values(style).some(Boolean) ? internStyle(style) : null;
  }

  function isEmptyEntry(entry) {
    const st = entry.style;
    const styled = st && STYLE_KEYS.some((k) => st[k]);
    return !entry.value && !entry.formula && !styled;
  }

  // A range written with one format holds one frozen style object per distinct look instead of one
  // per cell; code that changes a cell's style writes a new object (never edits one in place).
  const internedStyles = new Map();

  function internStyle(style) {
    look.noteRowFit(style);
    const key = `${style.fontWeight}|${style.fontStyle}|${style.textDecoration}|${style.fontSize}|${style.fontFamily || ""}|${style.numFmt || ""}|${style.cellStyle || ""}|${look.lookKey(style)}`;
    let shared = internedStyles.get(key);
    if (!shared) {
      shared = Object.freeze(style);
      internedStyles.set(key, shared);
    }
    return shared;
  }

  function patchCell(map, ref, mutate) {
    const entry = map[ref] || { value: "", formula: "" };
    const style = { fontWeight: "", fontStyle: "", textDecoration: "", fontSize: "", ...entry.style };
    mutate(style);
    if (!style.fontFamily) delete style.fontFamily;
    if (!style.textRotation) delete style.textRotation;
    if (!style.indent) delete style.indent;
    if (STYLE_KEYS.some((k) => style[k])) {
      entry.style = internStyle(style);
      map[ref] = entry;
      return;
    }
    delete entry.style;
    if (isEmptyEntry(entry)) delete map[ref];
    else map[ref] = entry;
  }

  function setPressed(el, state) {
    if (el) el.setAttribute("aria-pressed", state);
  }

  function createSheetFormat(api) {
    const {
      document,
      gridUtils,
      sheetDataStore,
      getActiveSheetName,
      getActiveModule,
      getRange,
      getRanges,
      getSelection,
      getExtent,
      snapshotDomSheetCells,
      saveActiveSheetCellsToWorkbook,
      refreshWindowFromModel,
      refreshFocusedSheetCellPendingSnapshot,
      enqueueWorkspaceHistoryOp,
      drainInFlightSheetWork,
      sheetHistory,
    } = api;
    const numfmt = host.__CONSORSOFFICE_SHEET_NUMFMT__;
    const multiApi = host.__CONSORSOFFICE_SHEET_MULTI_RANGE__;
    let stateTimer = null;
    const currentModule = () => (typeof getActiveModule === "function" ? getActiveModule() : "") || document.getElementById("app")?.dataset?.module || "";
    const sameScope = (before) => getActiveSheetName() === before.sheet && (!before.module || !currentModule() || currentModule() === before.module);

    // A protected sheet refuses a change of format unless it allows 셀 서식; the lock state of a cell changes only on
    // a sheet that is not protected (PD-216). True when the change is refused (the status line says so).
    function formatBlocked(lock) {
      const guard = host.__CONSORSOFFICE_SHEET_PROTECT__;
      if (!guard) return false;
      return !(lock ? guard.guardUnprotected(getActiveSheetName()) : guard.guardAction(getActiveSheetName(), "formatCells"));
    }

    function clampOneRange(rg, ext) {
      const area = (rg.r2 - rg.r1 + 1) * (rg.c2 - rg.c1 + 1);
      if (area <= MAX_FORMAT_CELLS) return { ...rg, clamped: false };
      const r2 = Math.max(rg.r1, Math.min(rg.r2, ext.rows || 1));
      const c2 = Math.max(rg.c1, Math.min(rg.c2, ext.cols || 1));
      return { r1: rg.r1, r2, c1: rg.c1, c2, clamped: true };
    }

    // The selected range, clamped to the used extent when it is too large to materialize.
    function effectiveRange() {
      return clampOneRange(getRange(), getExtent());
    }

    function effectiveRanges() {
      const list = typeof getRanges === "function" ? getRanges() : [getRange()];
      const ext = getExtent();
      return list.map((rg) => clampOneRange(rg, ext));
    }

    function forEachRef(rangesOrRg, cb) {
      const list = Array.isArray(rangesOrRg) ? rangesOrRg : [rangesOrRg];
      if (list.length <= 1) {
        const rg = list[0];
        for (let r = rg.r1; r <= rg.r2; r += 1) {
          for (let c = rg.c1; c <= rg.c2; c += 1) cb(gridUtils.refOf(r, c));
        }
        return;
      }
      multiApi.forEachUniqueCoord(list, gridUtils.packCoord, (r, c) => cb(gridUtils.refOf(r, c)), MAX_FORMAT_CELLS);
    }

    function computeRangeMasks(map, rangesOrRg) {
      const list = Array.isArray(rangesOrRg) ? rangesOrRg : [rangesOrRg];
      if (list.length > 1) {
        let orMask = 0;
        let andMask = 15;
        multiApi.forEachUniqueCoord(list, gridUtils.packCoord, (r, c) => {
          const mask = entryMask(map[gridUtils.refOf(r, c)]);
          orMask |= mask;
          andMask &= mask;
        }, MAX_FORMAT_CELLS);
        return { orMask, andMask };
      }
      const rg = list[0];
      const area = (rg.r2 - rg.r1 + 1) * (rg.c2 - rg.c1 + 1);
      let orMask = 0;
      let andMask = 15;
      // A small range is read by address: listing the sheet's keys only to count them costs more than the range.
      const keys = area <= DIRECT_AREA_CELLS ? null : Object.keys(map);
      if (keys !== null && keys.length < area) {
        let visited = 0;
        for (let i = 0; i < keys.length; i += 1) {
          const ref = keys[i];
          const packed = gridUtils.packRef(ref);
          if (packed <= 0) continue;
          const col = packed & 32767;
          const row = (packed - col) / 32768;
          if (row >= rg.r1 && row <= rg.r2 && col >= rg.c1 && col <= rg.c2) {
            const mask = entryMask(map[ref]);
            orMask |= mask;
            andMask &= mask;
            visited += 1;
          }
        }
        if (visited < area) andMask = 0;
      } else {
        for (let r = rg.r1; r <= rg.r2; r += 1) {
          for (let c = rg.c1; c <= rg.c2; c += 1) {
            const mask = entryMask(map[gridUtils.refOf(r, c)]);
            orMask |= mask;
            andMask &= mask;
          }
        }
      }
      return { orMask, andMask };
    }

    function flagStateFromMasks(orMask, andMask, kind) {
      const bit = FLAG_BITS[kind] || 0;
      if ((orMask & bit) === 0) return "false";
      return (andMask & bit) !== 0 ? "true" : "mixed";
    }

    // "true" / "false" / "mixed" for a boolean format over the range (absent cells count as off).
    function rangeFlagState(map, rg, kind) {
      const { orMask, andMask } = computeRangeMasks(map, rg);
      return flagStateFromMasks(orMask, andMask, kind);
    }

    function nextSize(map) {
      const sel = getSelection();
      const cur = map[gridUtils.refOf(sel.ar, sel.ac)]?.style?.fontSize || "";
      const idx = SIZE_PRESETS.indexOf(cur);
      return SIZE_PRESETS[idx >= 0 ? (idx + 1) % SIZE_PRESETS.length : 1];
    }

    // Writes the format into the model for the whole range; returns the number of cells touched.
    function applyToModel(kind, value) {
      const curSheet = getActiveSheetName();
      const map = snapshotDomSheetCells();
      sheetDataStore[curSheet] = map;
      const ranges = effectiveRanges();
      let mutate;
      if (kind === "fontSize") {
        const size = value || nextSize(map);
        mutate = (st) => {
          st.fontSize = size;
        };
      } else if (kind === "baseline") {
        const target = value === "sup" ? "sup" : "sub";
        const anchor = map[gridUtils.refOf(ranges[0].r1, ranges[0].c1)];
        const next = anchor?.style?.baseline === target ? "" : target;
        mutate = (st) => {
          st.baseline = next;
        };
      } else if (kind === "shrinkToFit") {
        const anchor = map[gridUtils.refOf(ranges[0].r1, ranges[0].c1)];
        const next = !anchor?.style?.shrinkToFit;
        mutate = (st) => {
          st.shrinkToFit = next;
        };
      } else {
        const on = rangeFlagState(map, ranges, kind) !== "true";
        mutate = (st) => writeFlag(st, kind, on);
      }
      let touched = 0;
      forEachRef(ranges, (ref) => {
        patchCell(map, ref, mutate);
        touched += 1;
      });
      refreshWindowFromModel();
      saveActiveSheetCellsToWorkbook();
      syncToolbar();
      return touched;
    }

    // Number format of every cell of the selection (PD-193): `resolve(cells)` gets
    // `[{ ref, code, raw }]` and answers one new code per cell (undefined keeps it). Returns
    // `{ count }` or `{ refused }` when the sheet would hold more codes than it may.
    function applyNumFmtToModel(resolve) {
      const curSheet = getActiveSheetName();
      const map = snapshotDomSheetCells();
      sheetDataStore[curSheet] = map;
      const ranges = effectiveRanges();
      const cells = [];
      forEachRef(ranges, (ref) => {
        const e = map[ref];
        cells.push({ ref, code: e?.style?.numFmt || "", raw: e ? String(e.value ?? "") : "" });
      });
      const next = resolve(cells);
      const codes = new Set();
      Object.keys(map).forEach((ref) => map[ref]?.style?.numFmt && codes.add(map[ref].style.numFmt));
      let known = codes.size;
      for (const code of next) {
        if (code && !codes.has(code)) {
          if (!numfmt.codeWithinBounds(code) || known >= numfmt.MAX_CODES) return { refused: true };
          codes.add(code);
          known += 1;
        }
      }
      let count = 0;
      cells.forEach((cell, at) => {
        const code = next[at];
        if (code === undefined || code === cell.code) return;
        patchCell(map, cell.ref, (st) => {
          st.numFmt = code;
        });
        count += 1;
      });
      refreshWindowFromModel();
      saveActiveSheetCellsToWorkbook();
      return { count };
    }

    // One undoable operation: `resolve` as in applyNumFmtToModel.
    function formatNumbers(resolve, label) {
      return enqueueWorkspaceHistoryOp(async () => {
        await drainInFlightSheetWork();
        if (formatBlocked(false)) return { count: 0 };
        const ranges = effectiveRanges();
        const box = multiApi ? multiApi.boundingBox(ranges) : ranges[0];
        const change = sheetHistory.begin({ range: box });
        const result = applyNumFmtToModel(resolve);
        sheetHistory.commit(change);
        refreshFocusedSheetCellPendingSnapshot?.();
        const fb = document.getElementById("status-command-feedback");
        if (fb) fb.textContent = result.refused ? "서식 코드를 더 늘릴 수 없음" : (label || "표시 형식") + ": " + result.count + "칸";
        return result;
      });
    }

    // One undoable operation over the styles of the selection (PD-207): `edit({ map, rg, patch })` writes
    // through `patch(ref, mutate)` and answers the number of cells it changed (or a refusal note).
    function editStyles(label, edit, lock = false, guard = null) {
      return enqueueWorkspaceHistoryOp(async () => {
        await drainInFlightSheetWork();
        if (guard && !sameScope(guard)) return 0;
        if (formatBlocked(lock)) return 0;
        // A border also sets the edge the cell next to the range shares, and the locks of a row or column are layout.
        const ranges = effectiveRanges();
        const box = multiApi ? multiApi.boundingBox(ranges) : ranges[0];
        const change = sheetHistory.begin({
          range: { r1: Math.max(1, box.r1 - 1), c1: Math.max(1, box.c1 - 1), r2: box.r2 + 1, c2: box.c2 + 1 },
          parts: ["sheetLayout", "cellStyles"],
        });
        const curSheet = getActiveSheetName();
        const map = snapshotDomSheetCells();
        sheetDataStore[curSheet] = map;
        const result = edit({ map, rg: ranges[0], ranges, patch: (ref, mutate) => patchCell(map, ref, mutate) });
        sheetHistory.commit(change);
        refreshWindowFromModel();
        saveActiveSheetCellsToWorkbook();
        refreshFocusedSheetCellPendingSnapshot?.();
        const fb = document.getElementById("status-command-feedback");
        if (fb) fb.textContent = typeof result === "string" ? result : label + ": " + result + "칸";
        return result;
      });
    }

    // The anchor cell of the selection with its number format code and stored value.
    function anchorCell() {
      const sel = getSelection();
      const ref = gridUtils.refOf(sel.ar, sel.ac);
      const e = sheetDataStore[getActiveSheetName()]?.[ref];
      return { ref, code: e?.style?.numFmt || "", raw: e ? String(e.value ?? "") : "" };
    }

    // Ribbon / shortcut entry: runs inside the tracked ribbon op (one undo step). True when handled.
    function applyCommand(cmdId) {
      const kind = COMMANDS[cmdId];
      if (!kind) return false;
      // The ribbon sets its own status line after the effect, so the refusal is said again once that is done.
      if (formatBlocked(false)) host.setTimeout?.(() => host.__CONSORSOFFICE_SHEET_PROTECT__.alertBlocked(), 0);
      else applyToModel(kind);
      return true;
    }

    // Standalone entry (Ctrl+5 strikethrough, programmatic): its own single undoable operation.
    function formatRange(kind, value) {
      return enqueueWorkspaceHistoryOp(async () => {
        await drainInFlightSheetWork();
        if (formatBlocked(false)) return 0;
        const ranges = effectiveRanges();
        const box = multiApi ? multiApi.boundingBox(ranges) : ranges[0];
        const change = sheetHistory.begin({ range: box });
        const count = applyToModel(kind, value);
        sheetHistory.commit(change);
        refreshFocusedSheetCellPendingSnapshot?.();
        const fb = document.getElementById("status-command-feedback");
        if (fb) fb.textContent = "셀 서식: " + count + "칸";
        return count;
      });
    }

    let miniRoot = null;
    let quickRoot = null;
    let quickPanel = null;
    let quickTabs = null;
    let quickBody = null;
    let quickPrev = null;
    let quickNext = null;
    let miniBound = false;
    let miniArmed = false;
    let quickOpen = false;
    let quickActiveTab = "format";

    function officeOption(name, fallback) {
      const value = host.__CONSORSOFFICE_OFFICE_OPTIONS__?.[name]?.();
      return value === undefined ? fallback : value === true;
    }

    const QUICK_CHART_UNSUPPORTED_TAG = "미지원";
    const QUICK_CHART_UNSUPPORTED_REASON = "차트 엔진 미지원";

    const QUICK_TABS = Object.freeze([
      {
        id: "format",
        label: "서식",
        items: Object.freeze([
          { key: "data", label: "데이터", icon: "quick-data-bars", run: () => clickSheetCf("bar-grad-blue") },
          { key: "scale", label: "색조", icon: "quick-color-scale", run: () => clickSheetCf("scale-gyr") },
          { key: "icons", label: "아이콘", icon: "quick-icon-set", run: () => clickSheetCf("icons-3arrows") },
          { key: "greater", label: "보다 큼", icon: "arrow-up", run: () => clickSheetCf("quick-greater") },
          { key: "less", label: "보다 작음", icon: "arrow-down", run: () => clickSheetCf("quick-less") },
          { key: "equal", label: "같음", icon: "check", run: () => clickSheetCf("quick-equal") },
          { key: "top10", label: "상위 10%", icon: "star", run: () => clickSheetCf("quick-top-percent") },
          { key: "lastMonth", label: "지난 달", icon: "quick-date-month", run: () => clickSheetCf("quick-date", { period: "lastMonth" }) },
          { key: "lastWeek", label: "지난 주", icon: "quick-date-week", run: () => clickSheetCf("quick-date", { period: "lastWeek" }) },
          { key: "containsText", label: "텍스트 포함", icon: "search", run: () => clickSheetCf("quick-text") },
          { key: "duplicate", label: "중복 값", icon: "quick-dup-values", run: () => clickSheetCf("quick-dup", { unique: "dup" }) },
          { key: "unique", label: "고유 값", icon: "quick-unique-values", run: () => clickSheetCf("quick-dup", { unique: "unique" }) },
          { key: "clearFormat", label: "서식 지우기", icon: "quick-clear-format", run: () => clickSheetCf("clear-selection") },
        ]),
      },
      {
        id: "chart",
        label: "차트",
        items: Object.freeze([
          { key: "column", label: "묶은 세로 막대형", icon: "quick-chart-column", run: () => openChart("column") },
          { key: "bar", label: "묶은 가로 막대형", icon: "quick-chart-bar", run: () => openChart("bar") },
          { key: "scatter", label: "분산형", icon: "quick-chart-scatter", run: () => openChart("scatter") },
          { key: "line", label: "꺾은선형", icon: "quick-chart-line", run: () => openChart("line") },
          { key: "pie", label: "원형", icon: "quick-chart-pie", run: () => openChart("pie") },
          { key: "stackedColumn", label: "누적 세로 막대형", icon: "quick-chart-stacked-column", disabled: true },
          { key: "stackedBar", label: "누적 가로 막대형", icon: "quick-chart-stacked-bar", disabled: true },
          { key: "stock", label: "주식형", icon: "sheet-chart-stock", run: () => openChart("stock") },
          { key: "surface", label: "표면형", icon: "sheet-chart-surface", disabled: true },
          { key: "radar", label: "방사형", icon: "sheet-chart-radar", run: () => openChart("radar") },
          { key: "area", label: "영역형", icon: "sheet-chart-area", disabled: true },
        ]),
      },
      {
        id: "sum",
        label: "합계",
        items: Object.freeze([
          { key: "sum", label: "합계", icon: "quick-sum", run: () => quickSum("sum") },
          { key: "average", label: "평균", icon: "quick-average", run: () => quickSum("average") },
          { key: "count", label: "개수", icon: "quick-count", run: () => quickSum("count") },
          { key: "percent", label: "총 %", icon: "quick-percent", run: () => quickSum("percent") },
          { key: "cumulative", label: "누계", icon: "quick-cumulative", run: () => quickSum("cumulative") },
        ]),
      },
      {
        id: "table",
        label: "표",
        items: Object.freeze([
          { key: "table", label: "표", icon: "table", run: () => runStructureAct("table-create") },
          { key: "pivot", label: "새 피벗 테이블", icon: "quick-pivot-table", run: () => openPivot() },
        ]),
      },
      {
        id: "sparkline",
        label: "스파크라인",
        items: Object.freeze([
          { key: "line", label: "선", icon: "quick-sparkline-line", run: () => runStructureAct("spark-line") },
          { key: "column", label: "열", icon: "quick-sparkline-column", run: () => runStructureAct("spark-column") },
          { key: "winloss", label: "승패", icon: "quick-sparkline-winloss", run: () => runStructureAct("spark-winloss") },
        ]),
      },
    ]);

    function clickSheetCf(action, preset) {
      const root = document.documentElement;
      if (preset?.period && root?.dataset) root.dataset.eoCfPeriod = preset.period;
      if (preset?.unique && root?.dataset) root.dataset.eoCfUnique = preset.unique;
      const el = document.querySelector?.(`#menu-bar [data-sheet-cf="${action}"]`) || document.querySelector?.(`[data-sheet-cf="${action}"]`);
      el?.click?.();
    }

    function openChart(type) {
      host.__CONSORSOFFICE_SHEET_CONTROLLER__?.openChartDialog?.(null, type);
    }

    function openPivot() {
      host.__CONSORSOFFICE_SHEET_CONTROLLER__?.openPivotDialog?.();
    }

    function runStructureAct(act) {
      void host.__CONSORSOFFICE_SHEET_CONTROLLER__?.runSheetStructure?.(act);
    }

    function absoluteRefOf(r, c) {
      return gridUtils.refOf(r, c).replace(/^([A-Z]+)(\d+)$/, "$$$1$$$2");
    }

    // 합계 tab: SUM/AVERAGE/COUNT below each numeric column, 총 % and 누계 to the right of the selected rows.
    function quickSum(kind) {
      const apply = host.__CONSORSOFFICE_SHEET_CONTROLLER__?.applyCellEdits;
      if (typeof apply !== "function") return;
      const rg = effectiveRange();
      const map = sheetDataStore[getActiveSheetName()] || {};
      const isNumAt = (r, c) => {
        const entry = map[gridUtils.refOf(r, c)];
        if (!entry || entry.formula) return false;
        const raw = String(entry.value ?? "").trim();
        return raw !== "" && Number.isFinite(Number(raw));
      };
      const hasNumInColumn = (c) => {
        for (let r = rg.r1; r <= rg.r2; r += 1) if (isNumAt(r, c)) return true;
        return false;
      };
      const hasNumInRow = (r) => {
        for (let c = rg.c1; c <= rg.c2; c += 1) if (isNumAt(r, c)) return true;
        return false;
      };
      const edits = [];
      if (kind === "sum" || kind === "average" || kind === "count") {
        const fn = kind === "sum" ? "SUM" : kind === "average" ? "AVERAGE" : "COUNT";
        for (let c = rg.c1; c <= rg.c2; c += 1) {
          if (!hasNumInColumn(c)) continue;
          edits.push({
            ref: gridUtils.refOf(rg.r2 + 1, c),
            value: "",
            formula: `=${fn}(${gridUtils.refOf(rg.r1, c)}:${gridUtils.refOf(rg.r2, c)})`,
          });
        }
      } else if (kind === "percent" || kind === "cumulative") {
        const startAbs = absoluteRefOf(rg.r1, rg.c1);
        const endAbs = absoluteRefOf(rg.r2, rg.c2);
        for (let r = rg.r1; r <= rg.r2; r += 1) {
          if (!hasNumInRow(r)) continue;
          const rowPart = rg.c1 === rg.c2
            ? gridUtils.refOf(r, rg.c1)
            : `SUM(${gridUtils.refOf(r, rg.c1)}:${gridUtils.refOf(r, rg.c2)})`;
          const formula = kind === "percent"
            ? `=${rowPart}/SUM(${startAbs}:${endAbs})`
            : `=SUM(${startAbs}:${gridUtils.refOf(r, rg.c2)})`;
          edits.push({ ref: gridUtils.refOf(r, rg.c2 + 1), value: "", formula });
        }
      }
      if (!edits.length) return;
      const labels = { sum: "합계", average: "평균", count: "개수", percent: "총 %", cumulative: "누계" };
      void apply(edits, "빠른 분석: " + (labels[kind] || "합계"));
    }

    function hasOpenModal() {
      const docked = host.__CONSORSOFFICE_DOCKED_PANELS__;
      if (docked?.hasForegroundModal) return docked.hasForegroundModal(document);
      return Array.from(document.querySelectorAll?.("dialog") || []).some((dlg) => dlg.open);
    }

    function runLook(action) {
      const ops = host.__CONSORSOFFICE_SHEET_LOOK_OPS__;
      if (typeof ops?.run !== "function") return;
      void Promise.resolve(ops.run(action))
        .then(() => {
          ops.sync?.();
          refreshMiniUi();
        })
        .catch(() => {});
    }

    function miniSeparator() {
      const sep = document.createElement("span");
      sep.className = "eo-doc-mini-sep";
      sep.setAttribute("role", "separator");
      sep.setAttribute("aria-orientation", "vertical");
      return sep;
    }

    function miniColorHost(kind, label, icon, clearAction, clearLabel, recentKey, initial) {
      const hostEl = document.createElement("div");
      hostEl.className = "sb-color-host eo-sheet-mini-color";
      const apply = document.createElement("button");
      apply.type = "button";
      apply.id = "btn-sheet-mini-" + kind;
      apply.className = "eo-glyph-btn eo-sheet-mini-color-apply";
      apply.dataset.icon = icon;
      apply.dataset.eoMiniColor = kind;
      apply.setAttribute("title", label);
      apply.setAttribute("aria-label", label + " 적용");
      apply.style.setProperty("--bar-color", "#" + initial);
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.id = "sheet-mini-" + kind + "-toggle";
      toggle.className = "sb-color-arrow";
      toggle.setAttribute("data-color-toggle", "");
      toggle.setAttribute("aria-haspopup", "true");
      toggle.setAttribute("aria-expanded", "false");
      toggle.setAttribute("title", label + " 선택");
      toggle.setAttribute("aria-label", label + " 선택");
      const chevron = document.createElement("span");
      chevron.className = "eo-chevron";
      chevron.setAttribute("aria-hidden", "true");
      toggle.appendChild(chevron);
      const input = document.createElement("input");
      input.type = "color";
      input.id = "sheet-mini-" + kind + "-input";
      input.value = "#" + initial;
      input.tabIndex = -1;
      input.setAttribute("aria-label", label + " 선택");
      const palette = document.createElement("div");
      palette.id = "sheet-mini-" + kind + "-palette";
      palette.className = "sb-hl-palette";
      palette.hidden = true;
      hostEl.appendChild(apply);
      hostEl.appendChild(toggle);
      hostEl.appendChild(input);
      hostEl.appendChild(palette);
      let last = initial;
      apply.addEventListener("mousedown", (ev) => ev.preventDefault?.());
      apply.addEventListener("click", (ev) => {
        ev.preventDefault?.();
        ev.stopPropagation?.();
        runLook(kind + ":" + last);
      });
      const picker = host.__CONSORSOFFICE_COLOR_PICKER__;
      picker?.setupColorPicker(
        hostEl,
        (picked) => {
          if (picked === "") return runLook(clearAction);
          const rgb = look.normalizeColor(picked);
          if (!rgb) return undefined;
          last = rgb;
          apply.style.setProperty("--bar-color", "#" + rgb);
          return runLook(kind + ":" + rgb);
        },
        { remember: true, clear: true, clearLabel, recentKey }
      );
      return hostEl;
    }

    function ensureMiniUi() {
      if (miniRoot) return;
      const body = document?.body;
      if (!body) return;
      miniRoot = document.createElement("div");
      miniRoot.id = "sheet-mini-toolbar";
      miniRoot.className = "eo-sheet-mini-toolbar";
      miniRoot.setAttribute("role", "toolbar");
      miniRoot.setAttribute("aria-label", "선택 영역 미니 도구 모음");
      miniRoot.hidden = true;
      const defs = [
        ["bold", "굵게", "bold", "굵게 (Ctrl+B)"],
        ["italic", "기울임꼴", "italic", "기울임꼴 (Ctrl+I)"],
        ["underline", "밑줄", "underline", "밑줄 (Ctrl+U)"],
        ["strike", "취소선", "strikethrough", "취소선"],
      ];
      for (const [kind, label, icon, title] of defs) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.id = "btn-sheet-mini-" + kind;
        btn.className = "eo-glyph-btn";
        btn.dataset.eoMiniFormat = kind;
        btn.dataset.icon = icon;
        btn.setAttribute("title", title);
        btn.setAttribute("aria-label", label);
        btn.setAttribute("aria-pressed", "false");
        btn.addEventListener("mousedown", (ev) => ev.preventDefault?.());
        btn.addEventListener("click", (ev) => {
          ev.preventDefault?.();
          ev.stopPropagation?.();
          void formatRange(kind);
        });
        miniRoot.appendChild(btn);
      }
      miniRoot.appendChild(miniSeparator());
      for (const [action, label, icon] of [
        ["font-size-up", "글꼴 크기 늘리기", "font-increase"],
        ["font-size-down", "글꼴 크기 줄이기", "font-decrease"],
      ]) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.id = "btn-sheet-mini-" + action;
        btn.className = "eo-glyph-btn";
        btn.dataset.eoMiniLook = action;
        btn.dataset.icon = icon;
        btn.setAttribute("title", label);
        btn.setAttribute("aria-label", label);
        btn.addEventListener("mousedown", (ev) => ev.preventDefault?.());
        btn.addEventListener("click", (ev) => {
          ev.preventDefault?.();
          ev.stopPropagation?.();
          runLook(action);
        });
        miniRoot.appendChild(btn);
      }
      miniRoot.appendChild(miniSeparator());
      miniRoot.appendChild(miniColorHost("font-color", "글꼴 색", "text-color", "font-color-auto", "자동", "consorsoffice.recent-font-colors", "ff0000"));
      miniRoot.appendChild(miniColorHost("fill", "채우기 색", "fill-color", "fill-none", "채우기 없음", "consorsoffice.recent-fill-colors", "ffff00"));
      miniRoot.appendChild(miniSeparator());
      for (const [action, label, icon] of [
        ["align-left", "왼쪽 맞춤", "align-left"],
        ["align-center", "가운데 맞춤", "align-center"],
        ["align-right", "오른쪽 맞춤", "align-right"],
      ]) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.id = "btn-sheet-mini-" + action;
        btn.className = "eo-glyph-btn";
        btn.dataset.eoMiniLook = action;
        btn.dataset.icon = icon;
        btn.setAttribute("title", label);
        btn.setAttribute("aria-label", label);
        btn.setAttribute("aria-pressed", "false");
        btn.addEventListener("mousedown", (ev) => ev.preventDefault?.());
        btn.addEventListener("click", (ev) => {
          ev.preventDefault?.();
          ev.stopPropagation?.();
          runLook(action);
        });
        miniRoot.appendChild(btn);
      }
      miniRoot.appendChild(miniSeparator());
      for (const [action, label, icon] of [
        ["indent-dec", "내어쓰기", "indent-decrease"],
        ["indent-inc", "들여쓰기", "indent-increase"],
      ]) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.id = "btn-sheet-mini-" + action;
        btn.className = "eo-glyph-btn";
        btn.dataset.eoMiniLook = action;
        btn.dataset.icon = icon;
        btn.setAttribute("title", label);
        btn.setAttribute("aria-label", label);
        btn.addEventListener("mousedown", (ev) => ev.preventDefault?.());
        btn.addEventListener("click", (ev) => {
          ev.preventDefault?.();
          ev.stopPropagation?.();
          runLook(action);
        });
        miniRoot.appendChild(btn);
      }
      body.appendChild(miniRoot);
      host.__CONSORSOFFICE_ICONS__?.applyIcons?.(document, miniRoot);
    }

    function quickTabDef(id) {
      return QUICK_TABS.find((tab) => tab.id === id) || QUICK_TABS[0];
    }

    function updateQuickNav() {
      if (!quickBody || !quickPrev || !quickNext) return;
      const overflow = quickBody.scrollWidth > quickBody.clientWidth + 1;
      quickPrev.hidden = !overflow;
      quickNext.hidden = !overflow;
      if (!overflow) return;
      const max = quickBody.scrollWidth - quickBody.clientWidth;
      quickPrev.disabled = quickBody.scrollLeft <= 1;
      quickNext.disabled = quickBody.scrollLeft >= max - 1;
    }

    function scrollQuick(dir) {
      if (!quickBody) return;
      const step = Math.max(52, Math.round((quickBody.clientWidth || 278) * 0.8));
      if (typeof quickBody.scrollBy === "function") quickBody.scrollBy({ left: dir * step, behavior: "smooth" });
      else quickBody.scrollLeft += dir * step;
      host.setTimeout?.(() => updateQuickNav(), 0);
    }

    function renderQuickPanel() {
      if (!quickTabs || !quickBody) return;
      quickTabs.replaceChildren(
        ...QUICK_TABS.map((tab) => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "eo-sheet-quick-analysis-tab";
          btn.id = `sheet-quick-analysis-tab-${tab.id}`;
          btn.setAttribute("role", "tab");
          btn.setAttribute("aria-selected", tab.id === quickActiveTab ? "true" : "false");
          btn.setAttribute("aria-controls", "sheet-quick-analysis-body");
          btn.tabIndex = tab.id === quickActiveTab ? 0 : -1;
          btn.textContent = tab.label;
          btn.addEventListener("mousedown", (ev) => ev.preventDefault?.());
          btn.addEventListener("click", (ev) => {
            ev.preventDefault?.();
            ev.stopPropagation?.();
            quickActiveTab = tab.id;
            renderQuickPanel();
            quickTabs?.querySelector?.(`#sheet-quick-analysis-tab-${tab.id}`)?.focus?.();
          });
          return btn;
        }),
      );
      const active = quickTabDef(quickActiveTab);
      quickBody.setAttribute("aria-labelledby", `sheet-quick-analysis-tab-${active.id}`);
      quickBody.scrollLeft = 0;
      quickBody.replaceChildren(
        ...active.items.map((item) => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "eo-sheet-quick-analysis-item";
          btn.dataset.eoQuickAnalysisAction = item.key;
          const icon = document.createElement("span");
          icon.className = "eo-sheet-quick-analysis-icon";
          icon.dataset.icon = item.icon;
          icon.setAttribute("aria-hidden", "true");
          const text = document.createElement("span");
          text.className = "eo-sheet-quick-analysis-label";
          text.textContent = item.label;
          btn.appendChild(icon);
          btn.appendChild(text);
          if (item.disabled) {
            btn.setAttribute("aria-disabled", "true");
            btn.setAttribute("title", QUICK_CHART_UNSUPPORTED_REASON);
            btn.setAttribute("aria-label", item.label + ", " + QUICK_CHART_UNSUPPORTED_REASON);
            const tag = document.createElement("span");
            tag.className = "eo-sheet-quick-analysis-tag";
            tag.textContent = QUICK_CHART_UNSUPPORTED_TAG;
            btn.appendChild(tag);
          }
          btn.addEventListener("mousedown", (ev) => ev.preventDefault?.());
          btn.addEventListener("click", (ev) => {
            ev.preventDefault?.();
            ev.stopPropagation?.();
            if (item.disabled) return;
            closeQuickPanel();
            item.run();
            host.setTimeout?.(() => refreshMiniUi(), 0);
          });
          return btn;
        }),
      );
      host.__CONSORSOFFICE_ICONS__?.applyIcons?.(document, quickBody);
      updateQuickNav();
    }

    function ensureQuickUi() {
      if (quickRoot) return;
      const body = document?.body;
      if (!body) return;
      quickRoot = document.createElement("button");
      quickRoot.id = "btn-sheet-quick-analysis";
      quickRoot.type = "button";
      quickRoot.className = "eo-glyph-btn eo-sheet-quick-analysis-btn";
      quickRoot.dataset.icon = "quick-analysis";
      quickRoot.title = "빠른 분석(Ctrl+Q)";
      quickRoot.setAttribute("aria-label", "빠른 분석(Ctrl+Q)");
      quickRoot.setAttribute("aria-haspopup", "dialog");
      quickRoot.setAttribute("aria-expanded", "false");
      quickRoot.setAttribute("aria-controls", "sheet-quick-analysis-panel");
      quickRoot.hidden = true;
      quickPanel = document.createElement("div");
      quickPanel.id = "sheet-quick-analysis-panel";
      quickPanel.className = "eo-sheet-quick-analysis-panel";
      quickPanel.setAttribute("role", "dialog");
      quickPanel.setAttribute("aria-label", "빠른 분석");
      quickPanel.hidden = true;
      quickTabs = document.createElement("div");
      quickTabs.className = "eo-sheet-quick-analysis-tabs";
      quickTabs.setAttribute("role", "tablist");
      quickTabs.setAttribute("aria-label", "빠른 분석 범주");
      const strip = document.createElement("div");
      strip.className = "eo-sheet-quick-analysis-strip";
      quickPrev = document.createElement("button");
      quickPrev.id = "sheet-quick-analysis-prev";
      quickPrev.type = "button";
      quickPrev.className = "eo-glyph-btn eo-sheet-quick-analysis-nav";
      quickPrev.dataset.icon = "chevron-left";
      quickPrev.title = "이전 항목";
      quickPrev.setAttribute("aria-label", "이전 항목");
      quickPrev.hidden = true;
      quickNext = document.createElement("button");
      quickNext.id = "sheet-quick-analysis-next";
      quickNext.type = "button";
      quickNext.className = "eo-glyph-btn eo-sheet-quick-analysis-nav";
      quickNext.dataset.icon = "chevron-right";
      quickNext.title = "다음 항목";
      quickNext.setAttribute("aria-label", "다음 항목");
      quickNext.hidden = true;
      for (const nav of [quickPrev, quickNext]) {
        nav.addEventListener("mousedown", (ev) => ev.preventDefault?.());
      }
      quickPrev.addEventListener("click", (ev) => {
        ev.preventDefault?.();
        ev.stopPropagation?.();
        scrollQuick(-1);
      });
      quickNext.addEventListener("click", (ev) => {
        ev.preventDefault?.();
        ev.stopPropagation?.();
        scrollQuick(1);
      });
      quickBody = document.createElement("div");
      quickBody.id = "sheet-quick-analysis-body";
      quickBody.className = "eo-sheet-quick-analysis-body";
      quickBody.setAttribute("role", "tabpanel");
      quickBody.addEventListener("scroll", updateQuickNav);
      strip.appendChild(quickPrev);
      strip.appendChild(quickBody);
      strip.appendChild(quickNext);
      quickPanel.appendChild(quickTabs);
      quickPanel.appendChild(strip);
      quickRoot.addEventListener("mousedown", (ev) => ev.preventDefault?.());
      quickRoot.addEventListener("click", (ev) => {
        ev.preventDefault?.();
        ev.stopPropagation?.();
        if (quickOpen) closeQuickPanel();
        else openQuickPanel();
      });
      body.appendChild(quickRoot);
      body.appendChild(quickPanel);
      host.__CONSORSOFFICE_ICONS__?.applyIcons?.(document, quickRoot);
      host.__CONSORSOFFICE_ICONS__?.applyIcons?.(document, quickPanel);
    }

    function fitQuickPanel() {
      if (!quickPanel || !quickOpen) return;
      const anchor = quickRoot?.getBoundingClientRect?.() || { left: 0, right: 0, top: 0, bottom: 0 };
      const vw = host.innerWidth || document.documentElement?.clientWidth || 1200;
      const vh = host.innerHeight || document.documentElement?.clientHeight || 800;
      const width = quickPanel.offsetWidth || 328;
      const height = quickPanel.offsetHeight || 120;
      let left = anchor.right - width;
      let top = anchor.bottom + 4;
      if (left < 4) left = 4;
      if (left + width > vw - 4) left = Math.max(4, vw - width - 4);
      if (top + height > vh - 4) top = Math.max(4, anchor.top - height - 4);
      quickPanel.style.left = left + "px";
      quickPanel.style.top = top + "px";
    }

    function openQuickPanel() {
      ensureQuickUi();
      if (!quickPanel) return;
      quickOpen = true;
      quickPanel.hidden = false;
      quickRoot?.setAttribute?.("aria-expanded", "true");
      renderQuickPanel();
      fitQuickPanel();
      updateQuickNav();
    }

    function closeQuickPanel() {
      quickOpen = false;
      if (quickPanel) quickPanel.hidden = true;
      quickRoot?.setAttribute?.("aria-expanded", "false");
    }

    function bindMiniUi() {
      if (miniBound || !document?.addEventListener) return;
      miniBound = true;
      const pane = document.getElementById?.("pane-sheet");
      const eventTargets = Array.from(new Set([pane, document.body, document].filter(Boolean)));
      const hideOverCell = (ev) => {
        if (ev?.buttons) return;
        const td = ev?.target?.closest?.("#pane-sheet td[data-cell]");
        if (!td) return;
        const ref = gridUtils.parseRef(td.dataset.cell);
        if (!ref) return;
        const range = getRange();
        if (ref.row >= range.r1 && ref.row <= range.r2 && ref.col >= range.c1 && ref.col <= range.c2) return;
        miniArmed = false;
        if (miniRoot) miniRoot.hidden = true;
        if (quickRoot) quickRoot.hidden = true;
        closeQuickPanel();
      };
      const dismissMini = (ev) => {
        if (miniRoot?.contains?.(ev?.target) || quickRoot?.contains?.(ev?.target) || quickPanel?.contains?.(ev?.target)) return;
        miniArmed = false;
        if (miniRoot) miniRoot.hidden = true;
        if (quickOpen) closeQuickPanel();
      };
      for (const target of eventTargets) {
        target.addEventListener("pointermove", hideOverCell, true);
        target.addEventListener("mousemove", hideOverCell, true);
        target.addEventListener("pointerdown", dismissMini, true);
        target.addEventListener("mousedown", dismissMini, true);
        target.addEventListener("click", (ev) => {
          if (quickOpen && !quickRoot?.contains?.(ev.target) && !quickPanel?.contains?.(ev.target)) closeQuickPanel();
          host.setTimeout?.(() => refreshMiniUi(), 0);
        }, true);
        target.addEventListener("keydown", (ev) => {
          if (ev?.key === "Escape" && quickOpen) {
            ev.preventDefault?.();
            closeQuickPanel();
            return;
          }
          if (currentModule() !== "SHEET") return;
          const key = ev?.key || "";
          if (ev?.ctrlKey && !ev?.altKey && !ev?.shiftKey && String(key).toLowerCase() === "q") {
            if (document.activeElement?.closest?.("input, textarea, select")) return;
            const range = getRange();
            if ((range.r2 - range.r1 + 1) * (range.c2 - range.c1 + 1) <= 1) return;
            ev.preventDefault?.();
            if (quickOpen) closeQuickPanel();
            else openQuickPanel();
            return;
          }
          if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Tab", "PageUp", "PageDown", "Home", "End"].includes(key)) {
            if (document.activeElement?.closest?.("#sheet-quick-analysis-panel, #sheet-mini-toolbar")) return;
            miniArmed = false;
            if (miniRoot) miniRoot.hidden = true;
            host.setTimeout?.(() => refreshMiniUi(), 0);
          }
        }, true);
      }
      pane?.addEventListener("contextmenu", (ev) => {
        if (!ev?.target?.closest?.("#pane-sheet td[data-cell]")) return;
        miniArmed = true;
        host.setTimeout?.(() => refreshMiniUi(), 0);
      }, true);
      document.addEventListener("eo-doc-options-change", () => refreshMiniUi());
      document.addEventListener("focusin", () => refreshMiniUi());
    }

    function refreshMiniUi(orMask, andMask) {
      ensureMiniUi();
      ensureQuickUi();
      bindMiniUi();
      const app = document?.getElementById?.("app");
      const pane = document.getElementById?.("pane-sheet");
      const active = currentModule() === "SHEET";
      const ae = document?.activeElement;
      const inSheetCell = Boolean(ae?.closest?.("#pane-sheet td[data-cell]"));
      const editingCell = Boolean(ae?.closest?.("#pane-sheet td.editing"));
      const editing = editingCell || Boolean(ae && !inSheetCell && ae !== document.body && ae !== document.documentElement && (ae.tagName === "INPUT" || ae.tagName === "TEXTAREA" || ae.isContentEditable) && !ae.closest?.(".eo-sheet-mini-toolbar, .eo-sheet-quick-analysis-panel, .eo-sheet-quick-analysis-btn"));
      const visible = active && !app?.hidden && !pane?.hidden && !hasOpenModal() && !editing;
      if (!visible) {
        miniArmed = false;
        if (miniRoot) miniRoot.hidden = true;
        if (quickRoot) quickRoot.hidden = true;
        closeQuickPanel();
        return;
      }
      const sel = getSelection();
      const range = getRange();
      const area = (range.r2 - range.r1 + 1) * (range.c2 - range.c1 + 1);
      const topRightTd = document.querySelector?.('#pane-sheet td[data-cell="' + gridUtils.refOf(range.r1, range.c2) + '"]');
      const showMini = officeOption("sheetMiniToolbar", true) && (area > 1 || miniArmed) && Boolean(topRightTd);
      if (miniRoot) {
        miniRoot.hidden = !showMini;
        if (showMini) {
          const rect = topRightTd.getBoundingClientRect?.() || { left: 0, top: 0, right: 80, bottom: 24 };
          const vw = host.innerWidth || document.documentElement?.clientWidth || 1200;
          const width = miniRoot.offsetWidth || 420;
          const height = miniRoot.offsetHeight || 30;
          let left = rect.right + 4;
          if (left + width > vw - 4) left = Math.max(4, rect.left - width - 4);
          const above = rect.top - height - 4;
          const top = above >= 4 ? above : Math.max(4, rect.bottom + 4);
          miniRoot.style.left = Math.max(4, left) + "px";
          miniRoot.style.top = top + "px";
          const map = sheetDataStore[getActiveSheetName()] || {};
          const ranges = typeof getRanges === "function" ? getRanges() : [range];
          const masks = orMask !== undefined ? { orMask, andMask } : computeRangeMasks(map, ranges);
          for (const btn of Array.from(miniRoot.querySelectorAll?.("[data-eo-mini-format]") || [])) {
            const kind = btn.dataset.eoMiniFormat;
            const pressed = flagStateFromMasks(masks.orMask, masks.andMask, kind) === "true";
            btn.setAttribute("aria-pressed", String(pressed));
            btn.classList?.toggle?.("is-active", pressed);
          }
          const lookState = host.__CONSORSOFFICE_SHEET_LOOK_OPS__?.states?.(ranges) || null;
          for (const btn of Array.from(miniRoot.querySelectorAll?.("[data-eo-mini-look]") || [])) {
            const action = btn.dataset.eoMiniLook;
            if (!action?.startsWith("align-")) continue;
            const want = action.slice("align-".length);
            btn.setAttribute("aria-pressed", String(lookState?.textAlign === want));
          }
        }
      }
      const cornerTd = area > 1 ? document.querySelector?.('#pane-sheet td[data-cell="' + gridUtils.refOf(range.r2, range.c2) + '"]') : null;
      const showQuick = officeOption("sheetQuickAnalysis", true) && Boolean(cornerTd);
      if (quickRoot) {
        quickRoot.hidden = !showQuick;
        if (showQuick) {
          const rect = cornerTd.getBoundingClientRect?.() || { left: 0, top: 0, right: 80, bottom: 24 };
          const vw = host.innerWidth || document.documentElement?.clientWidth || 1200;
          const vh = host.innerHeight || document.documentElement?.clientHeight || 800;
          const size = quickRoot.offsetWidth || 24;
          let left = rect.right + 4;
          let top = rect.bottom + 4;
          if (left + size > vw - 4) left = Math.max(4, rect.left - size - 4);
          if (top + size > vh - 4) top = Math.max(4, rect.bottom - size - 4);
          quickRoot.style.left = left + "px";
          quickRoot.style.top = top + "px";
          if (quickOpen) fitQuickPanel();
        } else {
          closeQuickPanel();
        }
      }
      void sel;
    }

    function syncToolbar() {
      if (getActiveModule() !== "SHEET") {
        refreshMiniUi();
        return;
      }
      const map = sheetDataStore[getActiveSheetName()] || {};
      const ranges = typeof getRanges === "function" ? getRanges() : [getRange()];
      const { orMask, andMask } = computeRangeMasks(map, ranges);
      for (let i = 0; i < FLAG_KINDS.length; i += 1) {
        const kind = FLAG_KINDS[i];
        setPressed(document.getElementById(BUTTON_IDS[kind]), flagStateFromMasks(orMask, andMask, kind));
      }
      for (const kind of Object.keys(HOME_BUTTON_IDS)) {
        setPressed(document.getElementById(HOME_BUTTON_IDS[kind]), flagStateFromMasks(orMask, andMask, kind));
      }
      refreshMiniUi(orMask, andMask);
      // 홈 리본 글꼴·크기 콤보를 선택 칸의 서식에 맞춘다(홈 컨트롤이 있을 때만 추가로 읽는다).
      const homeFont = document.getElementById("sheet-font-select");
      const homeSize = document.getElementById("sheet-font-size-input");
      if (!homeFont && !homeSize) return;
      const sel = getSelection();
      const anchorStyle = map[gridUtils.refOf(sel.ar, sel.ac)]?.style || {};
      const fontSel = homeFont;
      if (fontSel) {
        const face = anchorStyle.fontFamily || "맑은 고딕";
        const has = Array.from(fontSel.options || []).some((o) => o.value === face);
        if (!has) {
          const opt = document.createElement("option");
          opt.value = face;
          opt.textContent = face;
          fontSel.appendChild(opt);
        }
        if (fontSel.value !== face) {
          fontSel.value = face;
          host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(fontSel);
        }
      }
      const sizeSel = homeSize;
      if (sizeSel) {
        const px = /^(\d+(?:\.\d+)?)px$/.exec(String(anchorStyle.fontSize || "").trim());
        const pt = px ? Math.round(Number(px[1]) * 0.75 * 10) / 10 : 11;
        const value = String(pt);
        const has = Array.from(sizeSel.options || sizeSel.querySelectorAll?.("option") || []).some((o) => o.value === value);
        if (has && sizeSel.value !== value) {
          sizeSel.value = value;
          host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(sizeSel);
        }
      }
    }

    // Selection moves while navigating: small ranges update at once, huge ones after a short delay.
    function scheduleToolbarSync() {
      const rg = getRange();
      if ((rg.r2 - rg.r1 + 1) * (rg.c2 - rg.c1 + 1) <= EAGER_STATE_CELLS) {
        syncToolbar();
        return;
      }
      refreshMiniUi();
      if (stateTimer !== null) host.clearTimeout?.(stateTimer);
      stateTimer =
        host.setTimeout?.(() => {
          stateTimer = null;
          syncToolbar();
        }, STATE_DELAY_MS) ?? null;
    }

    function setFontFamily(rawFamily) {
      return enqueueWorkspaceHistoryOp(async () => {
        await drainInFlightSheetWork();
        if (formatBlocked(false)) return { count: 0 };
        const clear = rawFamily === "" || rawFamily === null || rawFamily === undefined;
        const clean = clear ? "" : normalizeFontFamily(rawFamily);
        if (!clear && !clean) return { refused: true };
        const curSheet = getActiveSheetName();
        const map = snapshotDomSheetCells();
        sheetDataStore[curSheet] = map;
        if (clean) {
          const faces = new Set();
          Object.keys(map).forEach((ref) => {
            const f = map[ref]?.style?.fontFamily;
            if (f) faces.add(f.toLowerCase());
          });
          if (!faces.has(clean.toLowerCase()) && faces.size >= MAX_FONTS) return { refused: true };
        }
        const ranges = effectiveRanges();
        const box = multiApi ? multiApi.boundingBox(ranges) : ranges[0];
        const change = sheetHistory.begin({ range: box });
        let count = 0;
        forEachRef(ranges, (ref) => {
          const cur = map[ref]?.style?.fontFamily || "";
          if (cur === clean) return;
          patchCell(map, ref, (st) => {
            st.fontFamily = clean;
          });
          count += 1;
        });
        sheetHistory.commit(change);
        refreshWindowFromModel();
        saveActiveSheetCellsToWorkbook();
        refreshFocusedSheetCellPendingSnapshot?.();
        const fb = document.getElementById("status-command-feedback");
        if (fb) fb.textContent = "글꼴: " + count + "칸";
        syncToolbar();
        return { count };
      });
    }

    host.__CONSORSOFFICE_SHEET_FONT_API__ = { setFontFamily, formatRange };
    bindMiniUi();
    return { applyCommand, formatRange, formatNumbers, setFontFamily, editStyles, effectiveRange, effectiveRanges, anchorCell, syncToolbar, scheduleToolbarSync, refreshMiniUi, rangeFlagState: (kind) => rangeFlagState(sheetDataStore[getActiveSheetName()] || {}, typeof getRanges === "function" ? getRanges() : [getRange()], kind) };
  }

  host.__CONSORSOFFICE_CREATE_SHEET_FORMAT__ = createSheetFormat;
  host.__CONSORSOFFICE_SHEET_STYLE_CODEC__ = { styleToPayload, styleFromPayload, patchCell, normalizeFontFamily, MAX_FONTS };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
