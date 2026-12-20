// 직접 썼다(PD-392): 시트(SHEET)의 연산을 실제 화면 조작 단계로 바꾸는 표다. 실행은 `copilot-real.js`가 맡는다. 단추는 위치가 아니라 id와 data 속성으로 찾는다
// (메뉴 배치가 바뀌어도 이 표는 그대로다).
//
//   sheet.write(cells)            : 셀을 누르고(click) → 글을 한 자씩 치고(type) → Enter로 확정한다                 기대: 셀의 값·수식이 쓴 글과 같다
//   sheet.format(range, bold)     : 범위를 끌어 선택(drag) → 서식 메뉴를 열고 굵게 항목을 누른다(click)              기대: 범위의 모든 셀이 굵다
//   sheet.structure(insert_rows)  : 행 머리글을 오른쪽 단추로 누르고(contextmenu) → "행 위에 삽입"을 누른다         기대: 아래 셀들이 한 줄 밀렸다
//   sheet.structure(insert_cols)  : 열 머리글 → "열 왼쪽에 삽입"                                                  기대: 오른쪽 셀들이 한 칸 밀렸다
//
// 채우기·글자색·숫자 서식·차트·정렬 같은 나머지 연산, 셀 값이 아닌 글(개행·표지 없는 빈 글), 다른 시트나 보호된 시트는 내부 경로로 적용한다. 셀 하나를 쓰는 단계는 셀을
// 하나씩 센다(`copilot-perform.js`의 `MAX_ANIMATED_CELLS`와 같은 상한 40).

(function (host) {
  "use strict";

  const MAX_CELLS = 40;
  const MAX_FORMAT_CELLS = 24;
  const COORD = /^[A-Z]{1,3}[1-9][0-9]{0,6}$/;
  const SAFE_HEX = /^#?([0-9a-f]{6})$/i;
  const FORMAT_KEYS = new Set(["op", "type", "kind", "sheet", "range", "bold", "italic", "underline", "fill", "color", "numFmt"]);
  const CHART_TYPES = new Set(["column", "bar", "line", "pie", "scatter", "doughnut", "radar", "bubble", "stock", "combo"]);
  const CF_CELL_OPS = new Set(["between", "notBetween", "equal", "notEqual", "greaterThan", "greaterThanOrEqual", "lessThan", "lessThanOrEqual"]);
  const CF_PRESETS = new Set([
    "cellIs", "greaterThan", "lessThan", "between", "equal", "notEqual", "greaterThanOrEqual", "lessThanOrEqual", "notBetween",
    "textContains", "containsText", "top10", "aboveAverage", "belowAverage", "duplicateValues", "expression",
    "dataBar", "colorScale", "iconSet",
  ]);
  const PIVOT_AGGS = new Set(["sum", "average", "count", "min", "max"]);
  const MAX_CF_CELLS = 500;
  // `contains` wraps the query as `*query*` in sheet-filter.js (`MAX_FILTER_TEXT = 255`), so 253 is the max query length.
  const MAX_FILTER_QUERY_CHARS = 253;
  const BOLD = /^(600|700|bold)$/;
  const opKind = (op) => String(op?.op || op?.type || op?.kind || "").trim();

  function normalizeHex(raw) {
    const m = SAFE_HEX.exec(String(raw ?? "").trim());
    return m ? `#${m[1].toLowerCase()}` : null;
  }

  function numFmtPlanFor(raw) {
    const fmt = String(raw ?? "").trim();
    if (!fmt || /^general$/i.test(fmt)) return { kind: "preset", btn: "general" };
    if (fmt === "0") return { kind: "preset", btn: "number" };
    if (/^#,##0(?:\.0+)?$/.test(fmt)) return { kind: "dialog", code: fmt };
    if (fmt.includes("%")) return { kind: "preset", btn: "percent" };
    if (fmt.includes("₩") || fmt.includes("$")) return { kind: "preset", btn: "currency" };
    if (/yyyy/i.test(fmt)) return { kind: "preset", btn: "date" };
    return null;
  }

  function createSheetPlanner({ document, getActiveSheetName, getSheetController }) {
    const cellEl = (coord) => () => document.querySelector(`#pane-sheet td[data-cell="${coord}"]`);
    const screenRect = (el) => (typeof el?.getBoundingClientRect === "function" ? (host.__CONSORSOFFICE_ZOOM__?.screenRect?.(el) ?? el.getBoundingClientRect()) : null);
    const store = () => getSheetController().snapshotDomSheetCells();
    const sameSheet = (op) => !op.sheet || String(op.sheet) === getActiveSheetName();
    const nameApi = () => host.__CONSORSOFFICE_SHEET_NAMES__;
    const refs = () => host.__CONSORSOFFICE_SHEET_REFS__;

    function writeSupport(op) {
      const cells = Array.isArray(op.cells) ? op.cells : [];
      if (cells.length === 0 || cells.length > MAX_CELLS || !sameSheet(op)) return 0;
      const plain = cells.every((cell) => {
        const raw = cell?.raw ?? cell?.formula ?? cell?.value;
        const text = raw === undefined || raw === null ? "" : String(raw);
        const styled = ["bold", "fill", "color", "numFmt", "t"].some((key) => cell[key] !== undefined);
        return COORD.test(String(cell.coord || "").trim().toUpperCase()) && text !== "" && !/[\n\t\r]/.test(text) && !text.startsWith("'") && !styled;
      });
      return plain ? cells.length : 0;
    }

    function formatSupport(op) {
      if (!sameSheet(op) || !Object.keys(op).every((key) => FORMAT_KEYS.has(key))) return 0;
      const range = nameApi()?.parseAddress(String(op.range || "").trim().toUpperCase());
      if (!range || (range.r2 - range.r1 + 1) * (range.c2 - range.c1 + 1) > MAX_FORMAT_CELLS) return 0;
      let actions = 0;
      if (op.bold !== undefined) {
        if (op.bold !== true) return 0;
        actions += 1;
      }
      if (op.italic !== undefined) {
        if (op.italic !== true) return 0;
        actions += 1;
      }
      if (op.underline !== undefined) {
        if (op.underline !== true) return 0;
        actions += 1;
      }
      if (op.fill !== undefined) {
        if (!normalizeHex(op.fill)) return 0;
        actions += 1;
      }
      if (op.color !== undefined) {
        if (!normalizeHex(op.color)) return 0;
        actions += 1;
      }
      if (op.numFmt !== undefined) {
        if (!numFmtPlanFor(op.numFmt)) return 0;
        actions += 1;
      }
      return actions > 0 ? actions : 0;
    }

    function chartSupport(op) {
      if (!sameSheet(op)) return 0;
      const raw = String(op.dataRange ?? op.range ?? "").trim().toUpperCase().replace(/^[^!]+!/, "");
      const range = nameApi()?.parseAddress(raw);
      const chartType = String(op.chartType || op.chartKind || "column").trim().toLowerCase();
      return range && CHART_TYPES.has(chartType) ? 2 : 0;
    }

    function sortFilterSupport(op) {
      if (!sameSheet(op)) return 0;
      const sheetName = getActiveSheetName();
      if (host.__CONSORSOFFICE_SHEET_PROTECT__?.isOn?.(sheetName)) return 0;
      const action = String(op.action || "").trim();
      if (action === "clear_filter") {
        return host.__CONSORSOFFICE_SHEET_LAYOUT__?.filterOf?.(sheetName) ? 2 : 0;
      }
      const range = nameApi()?.parseAddress(String(op.range || "").trim().toUpperCase().replace(/^[^!]+!/, ""));
      if (!range || range.r2 <= range.r1) return 0;
      if (action === "sort") return 2;
      if (action === "filter") {
        const q = op.query === undefined || op.query === null ? "" : String(op.query);
        const trimmed = q.trim();
        if (trimmed.length > MAX_FILTER_QUERY_CHARS || q.length > 255 || /[\u0000-\u001f\u007f]/.test(q)) return 0;
        return trimmed ? 4 : 2;
      }
      return 0;
    }

    function condFormatSupport(op) {
      if (!sameSheet(op)) return 0;
      const sheetName = getActiveSheetName();
      if (host.__CONSORSOFFICE_SHEET_PROTECT__?.isOn?.(sheetName)) return 0;
      const raw = String(op.range || "").trim().toUpperCase().replace(/^[^!]+!/, "");
      const range = nameApi()?.parseAddress(raw);
      if (!range || (range.r2 - range.r1 + 1) * (range.c2 - range.c1 + 1) > MAX_CF_CELLS) return 0;
      const preset = String(op.preset || op.ruleType || "cellIs").trim();
      if (!CF_PRESETS.has(preset)) return 0;
      if (op.fill !== undefined && !normalizeHex(op.fill)) return 0;
      if (op.color !== undefined && !normalizeHex(op.color)) return 0;
      const val1 = op.value1 ?? op.formula1 ?? op.value;
      const val2 = op.value2 ?? op.formula2;
      const stripVal = (v) => String(v ?? "").trim().replace(/^=/, "");
      if (preset === "textContains" || preset === "containsText") {
        if (String(val1 ?? "").trim() === "") return 0;
      } else if (preset === "expression") {
        if (stripVal(val1) === "") return 0;
      } else if (preset === "cellIs" || CF_CELL_OPS.has(preset)) {
        const cmp = CF_CELL_OPS.has(preset) ? preset : (CF_CELL_OPS.has(String(op.operator || "")) ? String(op.operator) : "greaterThan");
        if (stripVal(val1) === "") return 0;
        if ((cmp === "between" || cmp === "notBetween") && stripVal(val2) === "") return 0;
      }
      return 3;
    }

    function resolvePivotColumns(op, range) {
      if (op.hasHeader === false) return null;
      if (Array.isArray(op.filterFields) && op.filterFields.length > 0) return null;
      if (Array.isArray(op.rowFields) && op.rowFields.length > 2) return null;
      if (Array.isArray(op.colFields) && op.colFields.length > 2) return null;
      if (Array.isArray(op.valueFields) && op.valueFields.length > 1) return null;
      const { refOf } = refs();
      const snap = store();
      const colCount = range.c2 - range.c1 + 1;
      const headers = [];
      for (let i = 0; i < colCount; i += 1) {
        headers.push(String(snap[refOf(range.r1, range.c1 + i)]?.value ?? "").trim());
      }
      const findCol = (spec) => {
        if (spec === undefined || spec === null || spec === "") return null;
        if (typeof spec === "object") return null;
        if (typeof spec === "number" && Number.isInteger(spec) && spec >= 0 && spec < colCount) return spec;
        const text = String(spec).trim();
        if (/^\d+$/.test(text)) {
          const n = Number(text);
          if (n >= 0 && n < colCount) return n;
        }
        const idx = headers.findIndex((h) => h.toLowerCase() === text.toLowerCase());
        return idx >= 0 ? idx : null;
      };
      const rowSpec = Array.isArray(op.rowFields) ? (op.rowFields[0] ?? 0) : (op.rowField ?? 0);
      const row2Spec = Array.isArray(op.rowFields) && op.rowFields.length > 1 ? op.rowFields[1] : null;
      const colSpec = Array.isArray(op.colFields) ? op.colFields[0] : op.colField;
      const col2Spec = Array.isArray(op.colFields) && op.colFields.length > 1 ? op.colFields[1] : null;
      const valSpec = Array.isArray(op.valueFields) ? op.valueFields[0] : (op.valueField ?? (colCount - 1));
      const rowIdx = findCol(rowSpec);
      const row2Idx = row2Spec !== null && row2Spec !== undefined && row2Spec !== "" ? findCol(row2Spec) : null;
      const colIdx = colSpec !== undefined && colSpec !== null && colSpec !== "" ? findCol(colSpec) : null;
      const col2Idx = col2Spec !== null && col2Spec !== undefined && col2Spec !== "" ? findCol(col2Spec) : null;
      const valIdx = findCol(valSpec);
      if (rowIdx === null || valIdx === null) return null;
      if (row2Spec !== null && row2Spec !== undefined && row2Spec !== "" && row2Idx === null) return null;
      if (colSpec !== undefined && colSpec !== null && colSpec !== "" && colIdx === null) return null;
      if (col2Spec !== null && col2Spec !== undefined && col2Spec !== "" && col2Idx === null) return null;
      return { rowIdx, row2Idx, colIdx, col2Idx, valIdx };
    }

    function pivotSupport(op) {
      if (!sameSheet(op) || op.destSheet || op.destCell) return 0;
      const sheetName = getActiveSheetName();
      if (host.__CONSORSOFFICE_SHEET_PROTECT__?.isOn?.(sheetName)) return 0;
      const raw = String(op.sourceRange ?? op.range ?? "").trim().toUpperCase().replace(/^[^!]+!/, "");
      const range = nameApi()?.parseAddress(raw);
      if (!range || range.r2 <= range.r1) return 0;
      const agg = String(op.agg || "sum").trim().toLowerCase();
      if (!PIVOT_AGGS.has(agg)) return 0;
      return resolvePivotColumns(op, range) ? 3 : 0;
    }

    function structureSupport(op) {
      const action = String(op.action || "");
      const at = Number(op.at ?? op.index);
      const count = op.count === undefined ? 1 : Number(op.count);
      return (action === "insert_rows" || action === "insert_cols") && sameSheet(op) && Number.isInteger(at) && at >= 1 && at <= 99 && count === 1 ? 1 : 0;
    }

    /** 화면 조작으로 할 수 있는 모양이면 단계 수, 아니면 0. */
    function supports(op) {
      const kind = opKind(op);
      if (kind === "sheet.write") return writeSupport(op);
      if (kind === "sheet.format") return formatSupport(op);
      if (kind === "sheet.chart") return chartSupport(op);
      if (kind === "sheet.cond_format") return condFormatSupport(op);
      if (kind === "sheet.pivot") return pivotSupport(op);
      if (kind === "sheet.sort_filter") return sortFilterSupport(op);
      return kind === "sheet.structure" ? structureSupport(op) : 0;
    }

    const written = (coord, raw) => () => {
      const entry = store()[coord];
      return raw.startsWith("=") ? entry?.formula === raw : Boolean(entry) && (entry.formula || "") === "" && String(entry.value ?? "") === raw;
    };

    function planWrite(op) {
      const steps = [];
      for (const cell of op.cells) {
        const coord = String(cell.coord).trim().toUpperCase();
        const raw = String(cell.raw ?? cell.formula ?? cell.value);
        const find = cellEl(coord);
        steps.push(
          { act: "click", label: `${coord} 선택`, find, expect: () => document.activeElement === find() },
          { act: "type", label: `${coord} 입력`, text: raw, fast: true },
          { act: "key", key: "Enter", label: `${coord} 확정`, expect: written(coord, raw) },
        );
      }
      // 내부 경로(`executeSheetWrite`)와 같은 자리 표시: 쓴 셀을 모두 감싸는 범위.
      const { parseRef, refOf } = refs();
      const points = op.cells.map((cell) => parseRef(String(cell.coord).trim().toUpperCase()));
      const span = (pick, key) => pick(...points.map((p) => p[key]));
      const range = `${refOf(span(Math.min, "row"), span(Math.min, "col"))}:${refOf(span(Math.max, "row"), span(Math.max, "col"))}`;
      return { steps, locations: [{ module: "SHEET", label: range, sheet: getActiveSheetName(), range }] };
    }

    function selectRangeSteps(range) {
      const { refOf } = refs();
      const first = refOf(range.r1, range.c1);
      const last = refOf(range.r2, range.c2);
      const picked = () => {
        const sel = getSheetController().getSelectionRange?.();
        return Boolean(sel) && sel.r1 === range.r1 && sel.c1 === range.c1 && sel.r2 === range.r2 && sel.c2 === range.c2;
      };
      if (first === last) return { first, last, steps: [{ act: "click", label: `${first} 선택`, find: cellEl(first), expect: picked }] };
      return {
        first,
        last,
        steps: [
          {
            act: "drag",
            label: `${first}:${last} 선택`,
            find: cellEl(first),
            to: () => {
              const r = screenRect(cellEl(last)());
              return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : { x: 0, y: 0 };
            },
            selectionRect: (x, y) => {
              const a = screenRect(cellEl(first)());
              if (!a) return null;
              const hit = document.elementFromPoint?.(x, y)?.closest?.("td[data-cell]");
              const b = screenRect(hit) || a;
              const left = Math.min(a.left, b.left);
              const top = Math.min(a.top, b.top);
              const right = Math.max(a.right, b.right);
              const bottom = Math.max(a.bottom, b.bottom);
              return { left, top, right, bottom, width: right - left, height: bottom - top };
            },
            expect: picked,
          },
        ],
      };
    }

    function planFormat(op) {
      const { refOf } = refs();
      const range = nameApi().parseAddress(String(op.range).trim().toUpperCase());
      const coords = [];
      for (let r = range.r1; r <= range.r2; r += 1) for (let c = range.c1; c <= range.c2; c += 1) coords.push(refOf(r, c));
      const snap = store();
      if (op.bold === true && coords.some((coord) => BOLD.test(String(snap[coord]?.style?.fontWeight ?? "")))) return null;
      if (op.italic === true && coords.some((coord) => String(snap[coord]?.style?.fontStyle ?? "") === "italic")) return null;
      if (op.underline === true && coords.some((coord) => String(snap[coord]?.style?.textDecoration ?? "").includes("underline"))) return null;

      const { first, last, steps } = selectRangeSteps(range);
      const formatMenu = () => document.querySelector('[data-menu="format"] > .menu-title');
      const sheetFormatItem = (cmd) => () =>
        Array.from(document.querySelectorAll(`[data-menu="format"] [data-studio-menu-cmd="${cmd}"]`)).find((el) => (el.dataset.kinds || "").split(" ").includes("SHEET"));
      // 리본 홈의 보이는 서식 단추·표시 형식 콤보를 먼저 쓴다. 레거시 메뉴는 숨겨진 리본이 아닌 창에서만 연다.
      const visible = (el) => {
        const rect = el?.getBoundingClientRect?.();
        return Boolean(rect && rect.width > 0 && rect.height > 0);
      };
      const homeFormatButton = (kind) => () => {
        const el = document.getElementById("btn-sheet-home-" + kind);
        return visible(el) ? el : null;
      };
      const addFormatToggle = (kind, cmd, label, applied) => {
        const home = document.getElementById("btn-sheet-home-" + kind);
        if (visible(home)) {
          steps.push({ act: "click", label, find: homeFormatButton(kind), expect: applied });
          return;
        }
        const item = sheetFormatItem(cmd);
        steps.push(
          { act: "click", label: "서식 메뉴", find: formatMenu, expect: () => (item()?.getBoundingClientRect().height || 0) > 0 },
          { act: "click", label, find: item, expect: applied },
        );
      };

      if (op.bold === true) {
        addFormatToggle("bold", "home-bold", "굵게", () => { const now = store(); return coords.every((c) => BOLD.test(String(now[c]?.style?.fontWeight ?? ""))); });
      }
      if (op.italic === true) {
        addFormatToggle("italic", "home-italic", "기울임꼴", () => { const now = store(); return coords.every((c) => String(now[c]?.style?.fontStyle ?? "") === "italic"); });
      }
      if (op.underline === true) {
        addFormatToggle("underline", "home-underline", "밑줄", () => { const now = store(); return coords.every((c) => String(now[c]?.style?.textDecoration ?? "").includes("underline")); });
      }
      const fillHex = op.fill !== undefined ? normalizeHex(op.fill) : null;
      if (fillHex) {
        steps.push(
          { act: "setValue", label: "채우기 색 선택", find: () => document.getElementById("sheet-fill-input"), value: fillHex },
          { act: "click", label: "채우기 색 적용", find: () => document.getElementById("btn-sheet-fill"), expect: () => { const now = store(); return coords.every((c) => Boolean(now[c]?.style?.fill)); } },
        );
      }
      const colorHex = op.color !== undefined ? normalizeHex(op.color) : null;
      if (colorHex) {
        steps.push(
          { act: "setValue", label: "글꼴 색 선택", find: () => document.getElementById("sheet-font-color-input"), value: colorHex },
          { act: "click", label: "글꼴 색 적용", find: () => document.getElementById("btn-sheet-font-color"), expect: () => { const now = store(); return coords.every((c) => Boolean(now[c]?.style?.fontColor)); } },
        );
      }
      const fmtSpec = op.numFmt !== undefined ? numFmtPlanFor(op.numFmt) : null;
      if (fmtSpec?.kind === "dialog") {
        const dialogItem = () => document.querySelector('[data-menu="format"] [data-sheet-numfmt="dialog"]');
        steps.push(
          { act: "click", label: "서식 메뉴", mark: false, find: formatMenu, expect: () => (dialogItem()?.getBoundingClientRect().height || 0) > 0 },
          { act: "click", label: "셀 서식", mark: false, find: dialogItem, expect: () => document.getElementById("sheet-numfmt-dialog")?.open === true },
          { act: "setValue", label: `표시 형식 (${fmtSpec.code})`, mark: false, find: () => document.getElementById("sheet-numfmt-code"), value: fmtSpec.code },
          {
            act: "click",
            label: "셀 서식 확인",
            mark: false,
            find: () => document.getElementById("btn-sheet-numfmt-apply"),
            expect: () => {
              if (document.getElementById("sheet-numfmt-dialog")?.open !== false) return false;
              const now = store();
              return coords.every((c) => now[c]?.style?.numFmt === fmtSpec.code);
            },
          },
        );
      } else if (fmtSpec?.kind === "preset") {
        const fmtBtn = fmtSpec.btn;
        const toolbarSel = `#icon-toolbar button[data-sheet-numfmt="${fmtBtn}"]`;
        const toolbarEl = document.querySelector(toolbarSel);
        const expectNumFmt = () => {
          const now = store();
          return fmtBtn === "general" ? true : coords.every((c) => Boolean(now[c]?.style?.numFmt));
        };
        const homeCombo = document.getElementById("sheet-numfmt-combo");
        if (toolbarEl) {
          steps.push({
            act: "click",
            label: `표시 형식 (${fmtBtn})`,
            find: () => document.querySelector(toolbarSel),
            expect: expectNumFmt,
          });
        } else if (visible(homeCombo) && Array.from(homeCombo.options || []).some((option) => option.value === fmtBtn)) {
          steps.push({
            act: "setValue",
            label: `표시 형식 (${fmtBtn})`,
            find: () => document.getElementById("sheet-numfmt-combo"),
            value: fmtBtn,
            expect: expectNumFmt,
          });
        } else {
          const subTrigger = () =>
            Array.from(document.querySelectorAll('[data-menu="format"] .md-sub[data-kinds="SHEET"]')).find((el) =>
              Boolean(el.querySelector(`[data-sheet-numfmt="${fmtBtn}"]`)),
            ) || null;
          const menuItem = () => document.querySelector(`[data-menu="format"] [data-sheet-numfmt="${fmtBtn}"]`);
          steps.push(
            { act: "click", label: "서식 메뉴", mark: false, find: formatMenu, expect: () => (subTrigger()?.getBoundingClientRect().height || 0) > 0 },
            { act: "click", label: "표시 형식 메뉴", mark: false, find: subTrigger, expect: () => document.activeElement === subTrigger() },
            { act: "key", label: "표시 형식 열기", mark: false, key: "ArrowRight", expect: () => (menuItem()?.getBoundingClientRect().height || 0) > 0 },
            { act: "click", label: `표시 형식 (${fmtBtn})`, mark: false, find: menuItem, expect: expectNumFmt },
          );
        }
      }
      const label = first === last ? first : `${first}:${last}`;
      return { steps, locations: [{ module: "SHEET", label, sheet: getActiveSheetName(), range: label }] };
    }

    function planChart(op) {
      const raw = String(op.dataRange ?? op.range ?? "").trim().toUpperCase().replace(/^[^!]+!/, "");
      const range = nameApi().parseAddress(raw);
      const chartType = String(op.chartType || op.chartKind || "column").trim().toLowerCase();
      const { first, last, steps } = selectRangeSteps(range);
      const rangeLabel = first === last ? first : `${first}:${last}`;
      const sheetName = getActiveSheetName();
      const beforeCount = host.__CONSORSOFFICE_SHEET_LAYOUT__?.chartsOf?.(sheetName)?.length || 0;
      const chartMenuItem = () => document.querySelector('[data-menu="insert-object"] [data-studio-menu-cmd="insert-chart"]');
      steps.push(
        { act: "click", label: "삽입 메뉴", mark: false, find: () => document.querySelector('[data-menu="insert-object"] > .menu-title'), expect: () => (chartMenuItem()?.getBoundingClientRect().height || 0) > 0 },
        { act: "click", label: "차트", mark: false, find: chartMenuItem, expect: () => document.getElementById("sheet-chart-dialog")?.open === true },
        { act: "setValue", label: "차트 종류", mark: false, find: () => document.getElementById("sheet-chart-type"), value: chartType },
        { act: "setValue", label: "데이터 범위", mark: false, find: () => document.getElementById("sheet-chart-range"), value: rangeLabel },
      );
      if (op.title) {
        steps.push({ act: "setValue", label: "차트 제목", mark: false, find: () => document.getElementById("sheet-chart-heading"), value: String(op.title) });
      }
      steps.push(
        {
          act: "click",
          label: "차트 확인",
          mark: false,
          find: () => document.getElementById("btn-sheet-chart-ok"),
          expect: () => document.getElementById("sheet-chart-dialog")?.open === false && (host.__CONSORSOFFICE_SHEET_LAYOUT__?.chartsOf?.(sheetName)?.length || 0) > beforeCount,
        },
        {
          act: "click",
          label: "차트 배치",
          find: () => document.querySelector("#sheet-chart-layer > :last-child"),
        },
      );
      return { steps, locations: [{ module: "SHEET", label: `차트 (${rangeLabel})`, sheet: sheetName, range: rangeLabel }] };
    }

    function planSort(op) {
      const raw = String(op.range || "").trim().toUpperCase().replace(/^[^!]+!/, "");
      const range = nameApi().parseAddress(raw);
      const { first, last, steps } = selectRangeSteps(range);
      const rangeLabel = first === last ? first : `${first}:${last}`;
      const colOffset = Math.max(0, Math.min(range.c2 - range.c1, Number(op.colOffset) || 0));
      const targetCol = range.c1 + colOffset;
      const order = op.ascending === false ? "desc" : "asc";
      const hasHeader = op.hasHeader !== false;
      const sortItem = () => document.querySelector('[data-menu="data"] [data-sheet-act="sort-dialog"]');
      steps.push(
        { act: "click", label: "데이터 메뉴", mark: false, find: () => document.querySelector('[data-menu="data"] > .menu-title'), expect: () => (sortItem()?.getBoundingClientRect().height || 0) > 0 },
        { act: "click", label: "사용자 지정 정렬", mark: false, find: sortItem, expect: () => document.getElementById("sheet-sort-dialog")?.open === true },
        { act: "setValue", label: "머리글 행", mark: false, find: () => document.getElementById("sheet-sort-header"), checked: hasHeader },
        { act: "setValue", label: "정렬 기준 열", mark: false, find: () => document.getElementById("sheet-sort-col-0"), value: String(targetCol) },
        { act: "setValue", label: "정렬 순서", mark: false, find: () => document.getElementById("sheet-sort-order-0"), value: order },
        { act: "click", label: "정렬 확인", mark: false, find: () => document.getElementById("btn-sheet-sort-apply"), expect: () => document.getElementById("sheet-sort-dialog")?.open === false },
      );
      return { steps, locations: [{ module: "SHEET", label: rangeLabel, sheet: getActiveSheetName(), range: rangeLabel }] };
    }

    // 머리글 오른쪽 단추 메뉴로 한 줄(칸)을 넣는다. 기대: 넣은 자리 아래(오른쪽)의 값 있는 셀이 한 칸씩 밀렸다.
    function planInsert(op) {
      const { colName, parseRef, refOf } = refs();
      const isRow = op.action === "insert_rows";
      const at = Number(op.at ?? op.index);
      const header = isRow ? `#pane-sheet th[data-row="${at}"]` : `#pane-sheet th[data-col="${colName(at)}"]`;
      const act = isRow ? "row-insert-above" : "col-insert-left";
      const moved = [];
      for (const [coord, entry] of Object.entries(store())) {
        const p = parseRef(coord);
        if (!p || !(entry.formula || String(entry.value ?? "") !== "") || String(entry.formula || "").startsWith("=")) continue;
        if ((isRow ? p.row : p.col) >= at && moved.length < 40) moved.push({ to: isRow ? refOf(p.row + 1, p.col) : refOf(p.row, p.col + 1), value: String(entry.value ?? "") });
      }
      const label = isRow ? `A${at}` : `${colName(at)}1`;
      return {
        steps: [
          { act: "contextmenu", label: "머리글 메뉴", find: () => document.querySelector(header), expect: () => document.querySelector("#sheet-header-menu")?.hidden === false },
          {
            act: "click",
            label: isRow ? "행 위에 삽입" : "열 왼쪽에 삽입",
            find: () => document.querySelector(`#sheet-header-menu [data-sheet-act="${act}"]`),
            expect: () => {
              const now = store();
              return moved.every((item) => String(now[item.to]?.value ?? "") === item.value);
            },
          },
        ],
        locations: [{ module: "SHEET", label, sheet: getActiveSheetName(), range: label }],
      };
    }

    function planCondFormat(op) {
      const raw = String(op.range || "").trim().toUpperCase().replace(/^[^!]+!/, "");
      const range = nameApi().parseAddress(raw);
      const { first, last, steps } = selectRangeSteps(range);
      const rangeLabel = first === last ? first : `${first}:${last}`;
      const sheetName = getActiveSheetName();
      const beforeCount = host.__CONSORSOFFICE_SHEET_RULES__?.get?.(sheetName)?.cf?.length || 0;
      const preset = String(op.preset || op.ruleType || "cellIs").trim();
      const val1 = op.value1 ?? op.formula1 ?? op.value;
      const val2 = op.value2 ?? op.formula2;
      const bg = op.fill ? normalizeHex(op.fill) : "#ffc7ce";
      const fg = op.color ? normalizeHex(op.color) : "#9c0006";
      const dataMenu = () => document.querySelector('[data-menu="data"] > .menu-title');
      const cfItem = () => document.querySelector('[data-menu="data"] [data-studio-menu-cmd="sheet-mod-condfmt"]');
      steps.push(
        { act: "click", label: "데이터 메뉴", mark: false, find: dataMenu, expect: () => (cfItem()?.getBoundingClientRect().height || 0) > 0 },
        { act: "click", label: "조건부 서식", mark: false, find: cfItem, expect: () => document.getElementById("sheet-cf-dialog")?.open === true },
        { act: "click", label: "새 규칙", mark: false, find: () => document.getElementById("btn-sheet-cf-new") },
        { act: "setValue", label: "적용 범위", mark: false, find: () => document.getElementById("sheet-cf-range"), value: rangeLabel },
      );

      let needsStyle = true;
      if (preset === "dataBar") {
        needsStyle = false;
        steps.push({ act: "setValue", label: "규칙 종류 (데이터 막대)", mark: false, find: () => document.getElementById("sheet-cf-type-select"), value: "bar" });
        if (op.fill) steps.push({ act: "setValue", label: "막대 색", mark: false, find: () => document.getElementById("sheet-cf-bar-pos"), value: bg });
      } else if (preset === "colorScale") {
        needsStyle = false;
        steps.push({ act: "setValue", label: "규칙 종류 (색조)", mark: false, find: () => document.getElementById("sheet-cf-type-select"), value: "scale" });
      } else if (preset === "iconSet") {
        needsStyle = false;
        steps.push({ act: "setValue", label: "규칙 종류 (아이콘 집합)", mark: false, find: () => document.getElementById("sheet-cf-type-select"), value: "icons" });
      } else if (preset === "textContains" || preset === "containsText") {
        steps.push(
          { act: "setValue", label: "규칙 종류 (텍스트)", mark: false, find: () => document.getElementById("sheet-cf-type-select"), value: "text" },
          { act: "setValue", label: "텍스트 조건", mark: false, find: () => document.getElementById("sheet-cf-textop-select"), value: "contains" },
          { act: "setValue", label: "찾을 텍스트", mark: false, find: () => document.getElementById("sheet-cf-text"), value: String(val1 ?? "") },
        );
      } else if (preset === "top10") {
        const n = Math.max(1, Math.min(1000, Number.parseInt(String(val1 || "10"), 10) || 10));
        steps.push(
          { act: "setValue", label: "규칙 종류 (상위/하위)", mark: false, find: () => document.getElementById("sheet-cf-type-select"), value: "top" },
          { act: "setValue", label: "순위 방향", mark: false, find: () => document.getElementById("sheet-cf-top-select"), value: "top" },
          { act: "setValue", label: "순위 개수", mark: false, find: () => document.getElementById("sheet-cf-n"), value: String(n) },
          { act: "setValue", label: "백분율 해제", mark: false, find: () => document.getElementById("sheet-cf-percent"), checked: false },
        );
      } else if (preset === "aboveAverage" || preset === "belowAverage") {
        const avgMode = preset === "belowAverage" || op.operator === "below" ? "below" : "above";
        steps.push(
          { act: "setValue", label: "규칙 종류 (평균)", mark: false, find: () => document.getElementById("sheet-cf-type-select"), value: "average" },
          { act: "setValue", label: "평균 비교", mark: false, find: () => document.getElementById("sheet-cf-avg-select"), value: avgMode },
          { act: "setValue", label: "표준편차", mark: false, find: () => document.getElementById("sheet-cf-std"), value: "0" },
        );
      } else if (preset === "duplicateValues") {
        steps.push(
          { act: "setValue", label: "규칙 종류 (중복 값)", mark: false, find: () => document.getElementById("sheet-cf-type-select"), value: "dup" },
          { act: "setValue", label: "중복 선택", mark: false, find: () => document.getElementById("sheet-cf-dup-select"), value: "dup" },
        );
      } else if (preset === "expression") {
        steps.push(
          { act: "setValue", label: "규칙 종류 (수식)", mark: false, find: () => document.getElementById("sheet-cf-type-select"), value: "expr" },
          { act: "setValue", label: "수식", mark: false, find: () => document.getElementById("sheet-cf-formula"), value: String(val1 ?? "=TRUE") },
        );
      } else {
        const cmp = CF_CELL_OPS.has(preset) ? preset : (CF_CELL_OPS.has(String(op.operator || "")) ? String(op.operator) : "greaterThan");
        steps.push(
          { act: "setValue", label: "규칙 종류 (셀 값)", mark: false, find: () => document.getElementById("sheet-cf-type-select"), value: "cellIs" },
          { act: "setValue", label: "조건", mark: false, find: () => document.getElementById("sheet-cf-cmp-select"), value: cmp },
          { act: "setValue", label: "비교 값", mark: false, find: () => document.getElementById("sheet-cf-a"), value: String(val1 ?? "0") },
        );
        if (cmp === "between" || cmp === "notBetween") {
          steps.push({ act: "setValue", label: "끝 값", mark: false, find: () => document.getElementById("sheet-cf-b"), value: String(val2 ?? "") });
        }
      }

      if (needsStyle) {
        steps.push(
          { act: "setValue", label: "채우기 사용", mark: false, find: () => document.getElementById("sheet-cf-bg-on"), checked: true },
          { act: "setValue", label: "배경 색", mark: false, find: () => document.getElementById("sheet-cf-bg"), value: bg },
          { act: "setValue", label: "글꼴 색 사용", mark: false, find: () => document.getElementById("sheet-cf-fg-on"), checked: true },
          { act: "setValue", label: "글꼴 색", mark: false, find: () => document.getElementById("sheet-cf-fg"), value: fg },
        );
      }

      steps.push(
        {
          act: "click",
          label: "조건부 서식 적용",
          mark: false,
          find: () => document.getElementById("btn-sheet-cf-apply"),
          expect: () => (host.__CONSORSOFFICE_SHEET_RULES__?.get?.(sheetName)?.cf?.length || 0) > beforeCount,
        },
        {
          act: "click",
          label: "조건부 서식 닫기",
          mark: false,
          find: () => document.querySelector("#sheet-cf-dialog .dialog-footer [data-dialog-close]") || document.querySelector("#sheet-cf-dialog [data-dialog-close]"),
          expect: () => document.getElementById("sheet-cf-dialog")?.open === false,
        },
      );
      return { steps, locations: [{ module: "SHEET", label: `조건부 서식 ${rangeLabel}`, sheet: sheetName, range: rangeLabel }] };
    }

    function planPivot(op) {
      const raw = String(op.sourceRange ?? op.range ?? "").trim().toUpperCase().replace(/^[^!]+!/, "");
      const range = nameApi().parseAddress(raw);
      const cols = resolvePivotColumns(op, range);
      if (!cols) return null;
      const { first, last, steps } = selectRangeSteps(range);
      const rangeLabel = first === last ? first : `${first}:${last}`;
      const agg = String(op.agg || "sum").trim().toLowerCase();
      const sheetBefore = getActiveSheetName();
      const dataMenu = () => document.querySelector('[data-menu="data"] > .menu-title');
      const pivotItem = () => document.querySelector('[data-menu="data"] [data-studio-menu-cmd="sheet-mod-pivot"]');
      steps.push(
        { act: "click", label: "데이터 메뉴", mark: false, find: dataMenu, expect: () => (pivotItem()?.getBoundingClientRect().height || 0) > 0 },
        { act: "click", label: "피벗 테이블", mark: false, find: pivotItem, expect: () => document.getElementById("sheet-pivot-dialog")?.open === true },
        { act: "setValue", label: "데이터 범위", mark: false, find: () => document.getElementById("sheet-pivot-range"), value: rangeLabel },
        { act: "setValue", label: "첫 행은 머리글", mark: false, find: () => document.getElementById("sheet-pivot-header"), checked: true },
        { act: "setValue", label: "행 필드", mark: false, find: () => document.getElementById("sheet-pivot-row-select"), value: String(cols.rowIdx) },
        { act: "setValue", label: "행 필드 2", mark: false, find: () => document.getElementById("sheet-pivot-row2-select"), value: cols.row2Idx !== null ? String(cols.row2Idx) : "" },
        { act: "setValue", label: "열 필드", mark: false, find: () => document.getElementById("sheet-pivot-col-select"), value: cols.colIdx !== null ? String(cols.colIdx) : "" },
        { act: "setValue", label: "열 필드 2", mark: false, find: () => document.getElementById("sheet-pivot-col2-select"), value: cols.col2Idx !== null ? String(cols.col2Idx) : "" },
        { act: "setValue", label: "값 필드", mark: false, find: () => document.getElementById("sheet-pivot-value-select"), value: String(cols.valIdx) },
        { act: "setValue", label: "집계 함수", mark: false, find: () => document.getElementById("sheet-pivot-agg-select"), value: agg },
        {
          act: "click",
          label: "피벗 테이블 만들기",
          mark: false,
          find: () => document.getElementById("btn-sheet-pivot-apply"),
          expect: () => {
            if (document.getElementById("sheet-pivot-dialog")?.open !== false) return false;
            const nowSheet = getActiveSheetName();
            return (host.__CONSORSOFFICE_SHEET_LAYOUT__?.pivotsOf?.(nowSheet)?.length || 0) > 0;
          },
        },
      );
      return { steps, locations: [{ module: "SHEET", label: `피벗 테이블 (${rangeLabel})`, sheet: sheetBefore, range: rangeLabel }] };
    }

    function planFilter(op) {
      const sheetName = getActiveSheetName();
      const layout = host.__CONSORSOFFICE_SHEET_LAYOUT__;
      const dataMenu = () => document.querySelector('[data-menu="data"] > .menu-title');
      if (String(op.action || "").trim() === "clear_filter") {
        const clearItem = () => document.querySelector('[data-menu="data"] [data-sheet-act="filter-clear"]');
        const toggleItem = () => document.querySelector('[data-menu="data"] [data-sheet-act="filter-toggle"]');
        const hasCols = (layout?.filterOf?.(sheetName)?.columns?.length || 0) > 0;
        const steps = [];
        if (hasCols) {
          steps.push(
            { act: "click", label: "데이터 메뉴", mark: false, find: dataMenu, expect: () => (clearItem()?.getBoundingClientRect().height || 0) > 0 },
            { act: "click", label: "필터 지우기", mark: false, find: clearItem, expect: () => (layout?.filterOf?.(sheetName)?.columns?.length || 0) === 0 },
          );
        }
        steps.push(
          { act: "click", label: "데이터 메뉴", mark: false, find: dataMenu, expect: () => (toggleItem()?.getBoundingClientRect().height || 0) > 0 },
          { act: "click", label: "필터 해제", mark: false, find: toggleItem, expect: () => !layout?.filterOf?.(sheetName) },
        );
        return { steps, locations: [{ module: "SHEET", label: "필터 해제", sheet: sheetName, range: "A1" }] };
      }

      const raw = String(op.range || "").trim().toUpperCase().replace(/^[^!]+!/, "");
      const range = nameApi().parseAddress(raw);
      const { refOf } = refs();
      const { first, last, steps } = selectRangeSteps(range);
      const rangeLabel = first === last ? first : `${first}:${last}`;
      const colOffset = Math.max(0, Math.min(range.c2 - range.c1, Number(op.colOffset) || 0));
      const targetCol = range.c1 + colOffset;
      const query = String(op.query ?? "").trim();
      const toggleItem = () => document.querySelector('[data-menu="data"] [data-sheet-act="filter-toggle"]');
      const existing = layout?.filterOf?.(sheetName);
      const exRange = existing?.range || existing;
      const sameBounds = Boolean(exRange) && exRange.r1 === range.r1 && exRange.c1 === range.c1 && exRange.r2 === range.r2 && exRange.c2 === range.c2;

      if (existing && !sameBounds) {
        steps.push(
          { act: "click", label: "데이터 메뉴", mark: false, find: dataMenu, expect: () => (toggleItem()?.getBoundingClientRect().height || 0) > 0 },
          { act: "click", label: "기존 필터 해제", mark: false, find: toggleItem, expect: () => !layout?.filterOf?.(sheetName) },
        );
      }
      if (!sameBounds) {
        steps.push(
          { act: "click", label: "데이터 메뉴", mark: false, find: dataMenu, expect: () => (toggleItem()?.getBoundingClientRect().height || 0) > 0 },
          { act: "click", label: "필터 설정", mark: false, find: toggleItem, expect: () => Boolean(layout?.filterOf?.(sheetName)) },
        );
      }
      if (query) {
        const headerCoord = refOf(range.r1, targetCol);
        const headerEl = cellEl(headerCoord);
        steps.push(
          { act: "click", label: `${headerCoord} 필터 열 선택`, find: headerEl, hint: [0.2, 0.5], expect: () => document.activeElement === headerEl() },
          { act: "key", key: "ArrowDown", mods: { alt: true }, label: "필터 메뉴 열기", mark: false, expect: () => document.getElementById("sheet-filter-panel")?.hidden === false },
          { act: "click", label: "조건 필터", mark: false, find: () => document.querySelector('#sheet-filter-panel [data-filter-act="custom"]'), expect: () => document.getElementById("sheet-filter-dialog")?.open === true },
          { act: "setValue", label: "필터 조건 (포함)", mark: false, find: () => document.getElementById("sheet-filter-op1"), value: "contains" },
          { act: "setValue", label: "필터 값", mark: false, find: () => document.getElementById("sheet-filter-text1"), value: query },
          { act: "setValue", label: "두 번째 조건 해제", mark: false, find: () => document.getElementById("sheet-filter-op2"), value: "none" },
          {
            act: "click",
            label: "필터 적용",
            mark: false,
            find: () => document.getElementById("btn-sheet-filter-apply"),
            expect: () => {
              if (document.getElementById("sheet-filter-dialog")?.open !== false) return false;
              const cols = layout?.filterOf?.(sheetName)?.columns;
              if (!Array.isArray(cols)) return false;
              const expectedText = `*${query}*`;
              return cols.some((c) => {
                if (c.col !== targetCol) return false;
                if (Array.isArray(c.conditions)) {
                  return c.conditions.length === 1
                    && !c.conditions[0]?.op
                    && c.conditions[0]?.text === expectedText;
                }
                return c.op === "contains" && c.text === query;
              });
            },
          },
        );
      }
      return { steps, locations: [{ module: "SHEET", label: `필터 ${rangeLabel}`, sheet: sheetName, range: rangeLabel }] };
    }

    function planSortFilter(op) {
      const action = String(op.action || "").trim();
      if (action === "filter" || action === "clear_filter") return planFilter(op);
      return planSort(op);
    }

    function plan(op) {
      const kind = opKind(op);
      if (kind === "sheet.write") return planWrite(op);
      if (kind === "sheet.format") return planFormat(op);
      if (kind === "sheet.chart") return planChart(op);
      if (kind === "sheet.cond_format") return planCondFormat(op);
      if (kind === "sheet.pivot") return planPivot(op);
      if (kind === "sheet.sort_filter") return planSortFilter(op);
      return kind === "sheet.structure" ? planInsert(op) : null;
    }

    return { supports, plan };
  }

  host.__CONSORSOFFICE_COPILOT_REAL_SHEET__ = Object.freeze({ createSheetPlanner });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
