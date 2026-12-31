(function (host) {
  "use strict";

  // Dialogs and in-cell behavior of the sheet rules (PD-171): the conditional formatting rule
  // manager, data validation settings (with the entry check and the list arrow), and the pivot
  // table dialog. The dialogs are static markup in index.html; this file reads and fills them.

  const rules = host.__CONSORSOFFICE_SHEET_RULES__;

  const VALUE_KINDS = [
    ["min", "최소"],
    ["max", "최대"],
    ["num", "숫자"],
    ["percent", "백분율"],
    ["percentile", "백분위수"],
    ["formula", "수식"],
  ];
  // Rule types that format by style (the rest draw their own colors, bars or icons).
  const STYLE_TYPES = new Set(["cellIs", "text", "top", "average", "dup", "expr", "blanks", "errors", "period"]);
  const CMP_LABELS = {
    between: "사이",
    notBetween: "사이 아님",
    equal: "=",
    notEqual: "≠",
    greaterThan: ">",
    greaterThanOrEqual: "≥",
    lessThan: "<",
    lessThanOrEqual: "≤",
  };
  const TYPE_LABELS = {
    cellIs: "셀 값",
    text: "텍스트",
    top: "상위/하위",
    average: "평균",
    dup: "중복/고유",
    expr: "수식",
    blanks: "빈 셀",
    errors: "오류",
    period: "날짜",
    scale: "색조",
    bar: "데이터 막대",
    icons: "아이콘 집합",
  };
  const PERIOD_LABELS = {
    yesterday: "어제",
    today: "오늘",
    tomorrow: "내일",
    last7Days: "지난 7일",
    lastWeek: "지난주",
    thisWeek: "이번 주",
    nextWeek: "다음 주",
    lastMonth: "지난달",
    thisMonth: "이번 달",
    nextMonth: "다음 달",
  };
  const COLOR_FIELDS = [
    "sheet-cf-stop0-color",
    "sheet-cf-stop1-color",
    "sheet-cf-stop2-color",
    "sheet-cf-bar-pos",
    "sheet-cf-bar-neg",
    "sheet-cf-bar-bpos",
    "sheet-cf-bar-bneg",
    "sheet-cf-bar-axis-color",
    "sheet-cf-bg",
    "sheet-cf-fg",
    "sheet-cf-bd",
  ];
  const LIST_KINDS = new Set(["list", "listMultiple"]);
  const DEFAULT_MESSAGE = "입력한 값이 이 셀에 설정된 제한을 만족하지 않습니다.";

  const strip = (text) => String(text ?? "").trim().replace(/^=/, "");

  function createSheetRulesUi(deps) {
    const {
      document,
      sheetDataStore,
      sheetRowCounts,
      getActiveSheetName,
      getRange,
      getSelection,
      onClearMenuStateChanged,
      isFormulaStr,
      sheetStoreHelpers,
      enqueueWorkspaceHistoryOp,
      drainInFlightSheetWork,
      sheetHistory,
      flushFocusedSheetCellBeforeSwitch,
      performSwitchSheetTabAsync,
      applyCellEdits,
      readTdValue,
    } = deps;

    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
    const { $, val, checked, setVal, setChecked, bindColors, setSelect, openDialog, closeDialog, fillOptions, note } = kit;

    // The current selection as the boxes the rules use (1-based grid range -> zero-based boxes), and as "A1:B9".
    function selectionBoxes() {
      const r = getRange();
      return [{ row0: r.r1 - 1, col0: r.c1 - 1, row1: r.r2 - 1, col1: r.c2 - 1 }];
    }

    function selectionText() {
      return rules.formatRanges(selectionBoxes());
    }

    // Applies `mutate` to a copy of the active sheet's rules as one undoable step. A `mutate` that answers `false` changed
    // nothing, and no step is made.
    function commitRules(mutate) {
      return enqueueWorkspaceHistoryOp(async () => {
        await drainInFlightSheetWork();
        const sheet = getActiveSheetName();
        // Conditional formatting and validation are formats of the cells (PD-216).
        if (host.__CONSORSOFFICE_SHEET_PROTECT__?.guardAction(sheet, "formatCells") === false) return false;
        const next = structuredClone(rules.get(sheet));
        if (mutate(next) === false) return false;
        const record = sheetHistory.begin({ parts: ["sheetRules"] });
        rules.set(sheet, next);
        sheetHistory.commit(record);
        return true;
      });
    }

    // A change that shows on the sheet before it is accepted (a dialog that previews): `beginStep` keeps the rules as they are and
    // the undo record, `finishStep` puts the accepted rules in and pushes the record, so the whole change is one step and a
    // dialog that is cancelled leaves none (the caller puts `before` back).
    function beginStep() {
      return enqueueWorkspaceHistoryOp(async () => {
        await drainInFlightSheetWork();
        const sheet = getActiveSheetName();
        return { sheet, before: structuredClone(rules.get(sheet)), record: sheetHistory.begin({ parts: ["sheetRules"] }) };
      });
    }

    function finishStep(step, next) {
      return enqueueWorkspaceHistoryOp(async () => {
        if (host.__CONSORSOFFICE_SHEET_PROTECT__?.guardAction(step.sheet, "formatCells") === false) {
          rules.set(step.sheet, step.before);
          return false;
        }
        // Rules the preview already put in are left as they are: setting them again drops the engine's answer for them, which the
        // session does not send twice for the same rules.
        if (JSON.stringify(rules.get(step.sheet)) !== JSON.stringify(next)) rules.set(step.sheet, next);
        sheetHistory.commit(step.record);
        return true;
      });
    }

    // Synchronous non-modal preview step for gallery hover/focus (never opens a protection alert on hover).
    function beginPreview() {
      const sheet = getActiveSheetName();
      if (host.__CONSORSOFFICE_SHEET_PROTECT__?.allows(sheet, "formatCells") === false) return null;
      return { sheet, before: structuredClone(rules.get(sheet)), record: sheetHistory.begin({ parts: ["sheetRules"], sync: false }) };
    }

    function colorOf(id, fallback) {
      return val(id) || fallback;
    }

    // ---- conditional formatting dialog ---------------------------------------------------------

    // `scope` is what the list shows: the rules that meet the selection, or all of the sheet's.
    const cf = { selected: -1, ready: false, scope: "selection", editing: false };
    const presets = host.__CONSORSOFFICE_SHEET_CF_PRESETS__;
    const previews = host.__CONSORSOFFICE_SHEET_CF_PREVIEW__;
    const barUi = host.__CONSORSOFFICE_SHEET_CF_BAR_UI__;

    const tableBox = () => barUi?.activeTableBox(getActiveSheetName(), getRange, getSelection) || null;
    const pivotBox = () => barUi?.activePivotBox(getActiveSheetName(), getRange, getSelection) || null;

    function syncClearMenu() {
      const hasTable = Boolean(tableBox());
      const hasPivot = Boolean(pivotBox());
      const changed = barUi ? barUi.syncClearMenu(document, hasTable, hasPivot) : false;
      if (changed) onClearMenuStateChanged?.();
      return { hasTable, hasPivot };
    }

    function scopeBoxes() {
      if (cf.scope === "table") {
        const box = tableBox();
        return box ? [box] : [];
      }
      if (cf.scope === "pivot") {
        const box = pivotBox();
        return box ? [box] : [];
      }
      return selectionBoxes();
    }

    // The indexes of the rules the list shows (indexes into the sheet's whole list, whose order is the priority).
    function shownIndexes() {
      return presets.rulesInScope(rules.get(getActiveSheetName()).cf, cf.scope, scopeBoxes(), rules.parseRanges);
    }

    function describe(rule) {
      if (!rule || typeof rule !== "object") return "";
      const label = (table, key) => (Object.hasOwn(table, key) ? table[key] : key);
      const kind = label(TYPE_LABELS, rule.t);
      let detail = "";
      if (rule.t === "cellIs") detail = " " + label(CMP_LABELS, rule.op) + " " + rule.a + (rule.b ? "~" + rule.b : "");
      else if (rule.t === "text") detail = " " + rule.op + " " + rule.text;
      else if (rule.t === "top") detail = (rule.bottom ? " 하위 " : " 상위 ") + rule.n + (rule.percent ? "%" : "");
      else if (rule.t === "expr") detail = " " + rule.formula;
      else if (rule.t === "period") detail = " " + label(PERIOD_LABELS, rule.period);
      else if (rule.t === "icons") detail = " " + label(rules.ICON_SET_LABELS, rule.set);
      return String(kind) + detail;
    }

    function refreshKindRows(dialogId, type, styleTypes) {
      const dlg = $(dialogId);
      if (!dlg) return;
      for (const row of dlg.querySelectorAll("[data-cf-kinds]")) {
        const kinds = row.dataset.cfKinds.split(/\s+/);
        row.hidden = !(kinds.includes(type) || (styleTypes && kinds.includes("style") && styleTypes.has(type)));
      }
    }

    function valueRows() {
      return [
        ["sheet-cf-stop0-kind", "sheet-cf-stop0-val"],
        ["sheet-cf-stop1-kind", "sheet-cf-stop1-val"],
        ["sheet-cf-stop2-kind", "sheet-cf-stop2-val"],
        ["sheet-cf-bar-min-kind", "sheet-cf-bar-min-val"],
        ["sheet-cf-bar-max-kind", "sheet-cf-bar-max-val"],
      ];
    }

    function iconCount() {
      const set = val("sheet-cf-icon-set-select") || rules.ICON_SET_NAMES[0];
      return Number(set[0]) || 3;
    }

    // One threshold row per icon (the lowest icon needs none).
    function buildThresholdRows(thresholds) {
      const box = $("sheet-cf-icon-th");
      if (!box) return;
      box.replaceChildren();
      const n = iconCount();
      for (let i = 1; i < n; i += 1) {
        const row = document.createElement("div");
        row.className = "dialog-row";
        const label = document.createElement("label");
        label.className = "dialog-label";
        label.textContent = "아이콘 " + (i + 1);
        const kind = document.createElement("select");
        kind.id = "sheet-cf-icon-kind-" + i;
        kind.className = "sb-combo dialog-select";
        const input = document.createElement("input");
        input.id = "sheet-cf-icon-val-" + i;
        input.type = "text";
        input.className = "dialog-text-input";
        input.dataset.widthToken = "sm";
        input.setAttribute("aria-label", "아이콘 " + (i + 1) + " 기준 값");
        label.setAttribute("for", kind.id);
        for (const [value, text] of VALUE_KINDS.filter(([v]) => v !== "min" && v !== "max")) {
          const opt = document.createElement("option");
          opt.value = value;
          opt.textContent = text;
          kind.appendChild(opt);
        }
        const given = Array.isArray(thresholds) ? thresholds[i] : null;
        const preset = given && typeof given === "object" ? given : { k: "percent", v: String(Math.round((100 * i) / n)) };
        kind.value = typeof preset.k === "string" ? preset.k : "percent";
        input.value = preset.v ?? "";
        for (const part of [label, kind, input]) row.appendChild(part);
        box.appendChild(row);
      }
      host.__CONSORSOFFICE_CUSTOM_SELECT__?.enhanceCustomSelects?.(document, box);
    }

    function readThresholds() {
      const out = [{ k: "percent", v: "0" }];
      for (let i = 1; i < iconCount(); i += 1) {
        out.push({ k: val("sheet-cf-icon-kind-" + i) || "percent", v: val("sheet-cf-icon-val-" + i) });
      }
      return out;
    }

    // What the dialog shows for a rule kind: filled selects and the rows of the chosen kind. Bound
    // when the page starts, so the dialog is right however it gets opened.
    function bindCfLayout() {
      for (const [kindId] of valueRows()) fillOptions(kindId, VALUE_KINDS);
      fillOptions("sheet-cf-period-select", Object.entries(PERIOD_LABELS));
      fillOptions("sheet-cf-icon-set-select", rules.ICON_SET_NAMES.map((n) => [n, rules.ICON_SET_LABELS[n]]));
      $("sheet-cf-type-select")?.addEventListener("change", () => {
        const type = val("sheet-cf-type-select");
        refreshKindRows("sheet-cf-dialog", type, STYLE_TYPES);
        if (type === "icons" && !$("sheet-cf-icon-th")?.children.length) buildThresholdRows();
      });
      $("sheet-cf-icon-set-select")?.addEventListener("change", () => buildThresholdRows());
    }

    function setCfMode(editing, title) {
      const dlg = $("sheet-cf-dialog");
      if (!dlg) return;
      cf.editing = Boolean(editing);
      dlg.classList.toggle("sheet-cf-editing", cf.editing);
      const manage = $("sheet-cf-manage");
      const editor = $("sheet-cf-editor");
      if (manage) manage.hidden = cf.editing;
      if (editor) editor.hidden = !cf.editing;
      if (title) note("sheet-cf-dialog-title", title);
    }

    function updateCfButtons() {
      const shown = shownIndexes();
      const at = shown.indexOf(cf.selected);
      const has = at >= 0;
      const edit = $("btn-sheet-cf-edit");
      const del = $("btn-sheet-cf-delete");
      const up = $("btn-sheet-cf-up");
      const down = $("btn-sheet-cf-down");
      if (edit) edit.disabled = !has;
      if (del) del.disabled = !has;
      if (up) up.disabled = !has || at <= 0;
      if (down) down.disabled = !has || at >= shown.length - 1;
    }

    // Buttons and colour popups, bound when the dialog is first opened.
    function ensureCfControls() {
      if (cf.ready) return;
      cf.ready = true;
      bindColors(COLOR_FIELDS);
      $("btn-sheet-cf-apply")?.addEventListener("click", () => void applyCfForm());
      $("btn-sheet-cf-ok")?.addEventListener("click", async () => {
        if (!cf.editing) {
          closeDialog("sheet-cf-dialog");
          return;
        }
        if (await applyCfForm()) closeDialog("sheet-cf-dialog");
      });
      $("btn-sheet-cf-new")?.addEventListener("click", () => {
        selectCf(-1);
        setCfMode(true, "새 서식 규칙");
        $("sheet-cf-range")?.focus?.();
      });
      $("btn-sheet-cf-edit")?.addEventListener("click", () => {
        if (cf.selected < 0) return;
        setCfMode(true, "새 서식 규칙");
        $("sheet-cf-range")?.focus?.();
      });
      $("btn-sheet-cf-delete")?.addEventListener("click", () => void deleteCf());
      $("btn-sheet-cf-up")?.addEventListener("click", () => void moveCf(-1));
      $("btn-sheet-cf-down")?.addEventListener("click", () => void moveCf(1));
      $("sheet-cf-list")?.addEventListener("click", (ev) => {
        const li = ev.target.closest?.("li[data-index]");
        if (li) selectCf(Number(li.dataset.index));
      });
      $("sheet-cf-list")?.addEventListener("change", async (ev) => {
        const box = ev.target?.closest?.("input[data-cf-stop]");
        if (!box) return;
        const index = Number(box.dataset.cfStop);
        await commitRules((next) => {
          if (!next.cf[index]) return false;
          next.cf[index].stop = Boolean(box.checked);
          return true;
        });
        renderCfList();
      });
      $("sheet-cf-scope-select")?.addEventListener("change", () => {
        const next = val("sheet-cf-scope-select");
        cf.scope = ["sheet", "table", "pivot"].includes(next) ? next : "selection";
        if (!shownIndexes().includes(cf.selected)) selectCf(-1);
        else renderCfList();
      });
    }

    // One row per shown rule: its number and description, range, preview and stop check box.
    function renderCfList() {
      const list = $("sheet-cf-list");
      if (!list) return;
      list.replaceChildren();
      const all = rules.get(getActiveSheetName()).cf;
      for (const index of shownIndexes()) {
        const rule = all[index];
        if (!rule || typeof rule !== "object") continue;
        const li = document.createElement("li");
        li.dataset.index = String(index);
        li.setAttribute("role", "option");
        li.setAttribute("aria-selected", index === cf.selected ? "true" : "false");
        const ruleCell = document.createElement("span");
        ruleCell.className = "sheet-cf-rule-cell";
        const text = document.createElement("span");
        text.className = "cf-row-text";
        text.textContent = index + 1 + ". " + describe(rule);
        const preview = document.createElement("span");
        preview.className = "cfp";
        previews.paint(preview, rule, rules.ICON_SETS, rules.iconMask);
        ruleCell.appendChild(text);
        ruleCell.appendChild(preview);
        const rangeCell = document.createElement("span");
        rangeCell.className = "sheet-cf-range-cell";
        rangeCell.textContent = typeof rule.r === "string" ? rule.r : "";
        const stopCell = document.createElement("label");
        stopCell.className = "sheet-cf-stop-cell";
        const stop = document.createElement("input");
        stop.type = "checkbox";
        stop.checked = Boolean(rule.stop);
        stop.dataset.cfStop = String(index);
        stop.setAttribute("aria-label", "True일 경우 중지");
        stopCell.appendChild(stop);
        li.appendChild(ruleCell);
        li.appendChild(rangeCell);
        li.appendChild(stopCell);
        list.appendChild(li);
      }
      updateCfButtons();
    }

    function defaultCfForm() {
      setVal("sheet-cf-range", selectionText());
      setSelect("sheet-cf-type-select", "cellIs");
      setSelect("sheet-cf-cmp-select", "greaterThan");
      setVal("sheet-cf-a", "");
      setVal("sheet-cf-b", "");
      setSelect("sheet-cf-textop-select", "contains");
      setVal("sheet-cf-text", "");
      setSelect("sheet-cf-top-select", "top");
      setVal("sheet-cf-n", "10");
      setChecked("sheet-cf-percent", false);
      setSelect("sheet-cf-avg-select", "above");
      setVal("sheet-cf-std", "0");
      setSelect("sheet-cf-dup-select", "dup");
      setChecked("sheet-cf-not", false);
      setSelect("sheet-cf-period-select", "today");
      setVal("sheet-cf-formula", "");
      const stops = [
        ["min", "", "#f8696b"],
        ["percentile", "50", "#ffeb84"],
        ["max", "", "#63be7b"],
      ];
      stops.forEach(([k, v, c], i) => {
        setSelect("sheet-cf-stop" + i + "-kind", k);
        setVal("sheet-cf-stop" + i + "-val", v);
        setVal("sheet-cf-stop" + i + "-color", c);
      });
      setChecked("sheet-cf-mid", true);
      barUi?.defaultBarForm(kit);
      setSelect("sheet-cf-icon-set-select", "3TrafficLights1");
      setChecked("sheet-cf-icon-rev", false);
      setChecked("sheet-cf-show", true);
      buildThresholdRows();
      setChecked("sheet-cf-bg-on", true);
      setVal("sheet-cf-bg", "#ffc7ce");
      setChecked("sheet-cf-fg-on", true);
      setVal("sheet-cf-fg", "#9c0006");
      for (const id of ["bold", "italic", "underline", "strike"]) setChecked("sheet-cf-" + id, false);
      fillBorderRow(null);
      setChecked("sheet-cf-stop-if-true", false);
    }

    // The border row of the form (PD-284): `bd` is the edges of the rule being shown, null for none. The edges the form cannot show
    // (a rule from a file may draw a different line on each side) stay as they are until the row is changed.
    const BORDER_IDS = { t: "sheet-cf-bd-t", r: "sheet-cf-bd-r", b: "sheet-cf-bd-b", l: "sheet-cf-bd-l" };
    const borderState = { shown: null, key: "" };

    function borderControls() {
      return {
        on: checked("sheet-cf-bd-on"),
        line: val("sheet-cf-bd-line"),
        color: val("sheet-cf-bd"),
        sides: presets.BORDER_SIDES.filter((side) => checked(BORDER_IDS[side])),
      };
    }

    function fillBorderRow(bd) {
      const controls = presets.controlsFromBorder(bd);
      setChecked("sheet-cf-bd-on", controls.on);
      setSelect("sheet-cf-bd-line", controls.line);
      setVal("sheet-cf-bd", controls.color);
      for (const side of presets.BORDER_SIDES) setChecked(BORDER_IDS[side], controls.sides.includes(side));
      borderState.shown = bd || null;
      borderState.key = JSON.stringify(borderControls());
    }

    // The edges the row says: the rule's own when the row was left as it was shown, else what its inputs make. `undefined` when no
    // side is ticked on a row that is on.
    function readBorderRow() {
      const controls = borderControls();
      if (!controls.on) return null;
      if (borderState.shown && JSON.stringify(controls) === borderState.key) return borderState.shown;
      return presets.borderFromControls(controls) || undefined;
    }

    function fillCfForm(rule) {
      const r = rule && typeof rule === "object" ? rule : {};
      defaultCfForm();
      setVal("sheet-cf-range", typeof r.r === "string" ? r.r : "");
      if (typeof r.t === "string" && r.t) setSelect("sheet-cf-type-select", r.t);
      setChecked("sheet-cf-stop-if-true", Boolean(r.stop));
      switch (r.t) {
        case "cellIs":
          if (typeof r.op === "string" && r.op) setSelect("sheet-cf-cmp-select", r.op);
          setVal("sheet-cf-a", r.a ?? "");
          setVal("sheet-cf-b", r.b ?? "");
          break;
        case "text":
          if (typeof r.op === "string" && r.op) setSelect("sheet-cf-textop-select", r.op);
          setVal("sheet-cf-text", r.text ?? "");
          break;
        case "top":
          setSelect("sheet-cf-top-select", r.bottom ? "bottom" : "top");
          setVal("sheet-cf-n", r.n === undefined || r.n === null ? "" : String(r.n));
          setChecked("sheet-cf-percent", Boolean(r.percent));
          break;
        case "average":
          setSelect(
            "sheet-cf-avg-select",
            (r.above ? "above" : "below") + (r.equal ? "Equal" : "")
          );
          setVal("sheet-cf-std", String(r.std || 0));
          break;
        case "dup":
          setSelect("sheet-cf-dup-select", r.unique ? "unique" : "dup");
          break;
        case "blanks":
        case "errors":
          setChecked("sheet-cf-not", Boolean(r.not));
          break;
        case "expr":
          setVal("sheet-cf-formula", r.formula ?? "");
          break;
        case "period":
          if (typeof r.period === "string" && r.period) setSelect("sheet-cf-period-select", r.period);
          break;
        case "scale": {
          const input = Array.isArray(r.stops) ? r.stops : [];
          const stops = input.length === 2 ? [input[0], null, input[1]] : input;
          setChecked("sheet-cf-mid", Boolean(stops[1]));
          stops.forEach((stop, i) => {
            if (!stop || typeof stop !== "object") return;
            if (typeof stop.k === "string" && stop.k) setSelect("sheet-cf-stop" + i + "-kind", stop.k);
            setVal("sheet-cf-stop" + i + "-val", stop.v ?? "");
            if (typeof stop.c === "string" && stop.c) setVal("sheet-cf-stop" + i + "-color", stop.c);
          });
          break;
        }
        case "bar":
          barUi?.fillBarForm(kit, r);
          break;
        case "icons":
          if (typeof r.set === "string" && r.set) setSelect("sheet-cf-icon-set-select", r.set);
          setChecked("sheet-cf-icon-rev", Boolean(r.rev));
          setChecked("sheet-cf-show", r.show !== false);
          buildThresholdRows(Array.isArray(r.th) ? r.th : []);
          break;
        default:
      }
      setChecked("sheet-cf-bg-on", Boolean(r.bg));
      if (typeof r.bg === "string" && r.bg) setVal("sheet-cf-bg", r.bg.toLowerCase());
      setChecked("sheet-cf-fg-on", Boolean(r.fg));
      if (typeof r.fg === "string" && r.fg) setVal("sheet-cf-fg", r.fg.toLowerCase());
      const flags = Number.isInteger(r.fl) ? r.fl : 0;
      setChecked("sheet-cf-bold", flags & 1);
      setChecked("sheet-cf-italic", flags & 2);
      setChecked("sheet-cf-underline", flags & 4);
      setChecked("sheet-cf-strike", flags & 8);
      fillBorderRow(r.bd && typeof r.bd === "object" ? r.bd : null);
    }

    function selectCf(index) {
      cf.selected = index;
      const rule = rules.get(getActiveSheetName()).cf[index];
      if (rule) fillCfForm(rule);
      else defaultCfForm();
      renderCfList();
      note("sheet-cf-status", "");
    }

    // The rule the form describes, or a message when it is incomplete.
    function readCfForm() {
      const r = val("sheet-cf-range").trim();
      if (!rules.parseRanges(r)) return { error: "적용 범위를 A1:B9 형식으로 입력하세요." };
      const t = val("sheet-cf-type-select");
      const rule = { r, t, stop: checked("sheet-cf-stop-if-true") };
      switch (t) {
        case "cellIs": {
          rule.op = val("sheet-cf-cmp-select");
          rule.a = strip(val("sheet-cf-a"));
          rule.b = strip(val("sheet-cf-b"));
          if (!rule.a || ((rule.op === "between" || rule.op === "notBetween") && !rule.b)) {
            return { error: "비교할 값을 입력하세요." };
          }
          break;
        }
        case "text":
          rule.op = val("sheet-cf-textop-select");
          rule.text = val("sheet-cf-text");
          if (!rule.text) return { error: "찾을 텍스트를 입력하세요." };
          break;
        case "top": {
          const n = Number(val("sheet-cf-n"));
          const percent = checked("sheet-cf-percent");
          if (!Number.isInteger(n) || n < 1 || n > (percent ? 100 : 1000000)) return { error: "개수는 1 이상의 정수입니다." };
          rule.n = n;
          rule.bottom = val("sheet-cf-top-select") === "bottom";
          rule.percent = percent;
          break;
        }
        case "average": {
          const mode = val("sheet-cf-avg-select");
          rule.above = mode.startsWith("above");
          rule.equal = mode.endsWith("Equal");
          rule.std = Math.max(0, Math.min(3, Math.floor(Number(val("sheet-cf-std")) || 0)));
          break;
        }
        case "dup":
          rule.unique = val("sheet-cf-dup-select") === "unique";
          break;
        case "blanks":
        case "errors":
          rule.not = checked("sheet-cf-not");
          break;
        case "expr":
          rule.formula = strip(val("sheet-cf-formula"));
          if (!rule.formula) return { error: "수식을 입력하세요." };
          break;
        case "period":
          rule.period = val("sheet-cf-period-select");
          break;
        case "scale": {
          const stop = (i) => ({
            k: val("sheet-cf-stop" + i + "-kind"),
            v: val("sheet-cf-stop" + i + "-val"),
            c: colorOf("sheet-cf-stop" + i + "-color", "#ffffff"),
          });
          rule.stops = checked("sheet-cf-mid") ? [stop(0), stop(1), stop(2)] : [stop(0), stop(2)];
          break;
        }
        case "bar":
          Object.assign(rule, barUi ? barUi.readBarForm(kit, colorOf) : {});
          break;
        case "icons":
          rule.set = val("sheet-cf-icon-set-select");
          rule.th = readThresholds();
          rule.rev = checked("sheet-cf-icon-rev");
          rule.show = checked("sheet-cf-show");
          break;
        default:
          return { error: "알 수 없는 규칙입니다." };
      }
      if (STYLE_TYPES.has(t)) {
        if (checked("sheet-cf-bg-on")) rule.bg = colorOf("sheet-cf-bg", "#ffc7ce");
        if (checked("sheet-cf-fg-on")) rule.fg = colorOf("sheet-cf-fg", "#9c0006");
        rule.fl =
          (checked("sheet-cf-bold") ? 1 : 0) |
          (checked("sheet-cf-italic") ? 2 : 0) |
          (checked("sheet-cf-underline") ? 4 : 0) |
          (checked("sheet-cf-strike") ? 8 : 0);
        const bd = readBorderRow();
        if (bd === undefined) return { error: "테두리를 그릴 변을 하나 이상 고르세요." };
        if (bd) rule.bd = { ...bd };
        if (!rule.bg && !rule.fg && !rule.fl && !rule.bd) return { error: "채우기, 글꼴 색, 글꼴, 테두리 중 하나는 정해야 합니다." };
      }
      return { rule };
    }

    async function applyCfForm() {
      const { rule, error } = readCfForm();
      if (error) {
        note("sheet-cf-status", error);
        return false;
      }
      const index = cf.selected;
      const applied = await commitRules((next) => {
        if (index >= 0 && index < next.cf.length) next.cf[index] = rule;
        else {
          // A new rule is the first of the list, as the spreadsheet program puts it (the highest priority).
          next.cf.unshift(rule);
          cf.selected = 0;
        }
      });
      if (applied === false) return false;
      if (cf.editing) setCfMode(false, "조건부 서식 규칙 관리자");
      // A rule outside what the list shows would vanish from it, so the list then shows the whole sheet.
      if (cf.scope !== "sheet" && !shownIndexes().includes(cf.selected)) setSelect("sheet-cf-scope-select", "sheet");
      else renderCfList();
      note("sheet-cf-status", "규칙을 적용했습니다.");
      return true;
    }

    async function deleteCf() {
      const index = cf.selected;
      if (index < 0) return;
      await commitRules((next) => next.cf.splice(index, 1));
      selectCf(-1);
    }

    // Moves the selected rule past its neighbour in the list as it is shown (a rule the list hides stays where it is).
    async function moveCf(delta) {
      const index = cf.selected;
      const shown = shownIndexes();
      const to = shown[shown.indexOf(index) + delta];
      if (index < 0 || to === undefined) return;
      await commitRules((next) => {
        const [moved] = next.cf.splice(index, 1);
        next.cf.splice(to, 0, moved);
      });
      cf.selected = to;
      renderCfList();
    }

    // The two dialogs change formats of the cells, so a protected sheet opens neither without 셀 서식 (PD-216).
    const rulesBlocked = () => host.__CONSORSOFFICE_SHEET_PROTECT__?.guardAction(getActiveSheetName(), "formatCells") === false;

    // A sheet switch closes a dialog that edits the sheet's rules: the selected index, scope and form belong to the sheet
    // they were opened on and must not carry over to another sheet's rules.
    function onSheetSwitch() {
      const dlg = $("sheet-cf-dialog");
      if (dlg?.open) closeDialog("sheet-cf-dialog");
      cf.selected = -1;
      cf.scope = "selection";
      if (cf.ready) setCfMode(false, "조건부 서식 규칙 관리자");
      quickUi.onSheetSwitch?.();
    }

    // Opens the manager on its rules for the selection. `draft` is a rule the form starts with (the quick dialogs' custom format
    // and `기타 규칙…`); it is a new rule until 적용.
    function openConditionalFormatDialog(draft, mode = "manage") {
      if (rulesBlocked()) return;
      ensureCfControls();
      const editing = mode === "new" || Boolean(draft?.t);
      setCfMode(editing, editing ? "새 서식 규칙" : "조건부 서식 규칙 관리자");
      cf.selected = -1;
      const hasTable = Boolean(tableBox());
      const hasPivot = Boolean(pivotBox());
      barUi?.syncScopeOptions(document, hasTable, hasPivot);
      cf.scope = "selection";
      setSelect("sheet-cf-scope-select", "selection");
      if (draft?.t) fillCfForm(draft);
      else defaultCfForm();
      renderCfList();
      note("sheet-cf-status", "");
      return openDialog("sheet-cf-dialog");
    }

    // ---- data validation -----------------------------------------------------------------------

    const dv = { ready: false, original: null };
    const DV_FIELD_LABELS = {
      whole: ["최솟값", "최댓값"],
      decimal: ["최솟값", "최댓값"],
      date: ["시작 날짜", "끝 날짜"],
      time: ["시작 시간", "종료 시간"],
      textLength: ["최솟값", "최댓값"],
      list: ["원본", ""],
      listMultiple: ["원본", ""],
      checkbox: ["선택 값", "해제 값"],
      custom: ["수식", ""],
    };

    function syncDvKind() {
      const type = val("sheet-dv-type-select") || "whole";
      const labels = DV_FIELD_LABELS[type] || DV_FIELD_LABELS.whole;
      const aLabel = $("sheet-dv-a-label");
      const bLabel = $("sheet-dv-b-label");
      if (aLabel) aLabel.textContent = labels[0];
      if (bLabel) bLabel.textContent = labels[1];
      const aInput = $("sheet-dv-a");
      if (aInput) aInput.setAttribute("aria-label", labels[0]);
      refreshKindRows("sheet-dv-dialog", type);
      syncDvAlertIcon();
    }

    function syncDvAlertIcon() {
      const alert = val("sheet-dv-alert-select") || "stop";
      for (const icon of document.querySelectorAll("#sheet-dv-error-preview [data-dv-alert-icon]")) {
        if (icon.dataset.dvAlertIcon !== alert) icon.setAttribute("hidden", "");
        else icon.removeAttribute("hidden");
      }
    }

    function bindDvLayout() {
      $("sheet-dv-type-select")?.addEventListener("change", syncDvKind);
      $("sheet-dv-alert-select")?.addEventListener("change", syncDvAlertIcon);
      syncDvKind();
    }

    // 설정 / 설명 메시지 / 오류 메시지: one pane at a time.
    function showDvPane(name) {
      for (const tab of document.querySelectorAll("#sheet-dv-dialog [data-dv-tab]")) {
        const on = tab.dataset.dvTab === name;
        tab.classList.toggle("active", on);
        tab.setAttribute("aria-selected", on ? "true" : "false");
        tab.tabIndex = on ? 0 : -1;
      }
      for (const pane of document.querySelectorAll("#sheet-dv-dialog [data-dv-pane]")) pane.hidden = pane.dataset.dvPane !== name;
    }

    function clearDvPane(which) {
      if (which === "prompt") {
        setChecked("sheet-dv-show-prompt", false);
        setVal("sheet-dv-prompt-title", "");
        setVal("sheet-dv-prompt", "");
      } else if (which === "error") {
        setChecked("sheet-dv-show-error", false);
        setVal("sheet-dv-err-title", "");
        setVal("sheet-dv-err", "");
      }
    }

    function ensureDvControls() {
      if (dv.ready) return;
      dv.ready = true;
      const tabs = Array.from(document.querySelectorAll("#sheet-dv-dialog [data-dv-tab]"));
      for (const tab of tabs) tab.addEventListener("click", () => showDvPane(tab.dataset.dvTab));
      document.querySelector("#sheet-dv-dialog .dialog-tabs")?.addEventListener("keydown", (ev) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(ev.key)) return;
        const at = tabs.indexOf(document.activeElement);
        if (at < 0) return;
        ev.preventDefault();
        const next = ev.key === "Home" ? 0 : ev.key === "End" ? tabs.length - 1 : (at + (ev.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
        showDvPane(tabs[next].dataset.dvTab);
        tabs[next].focus();
      });
      $("btn-sheet-dv-apply")?.addEventListener("click", () => void applyDvForm());
      $("btn-sheet-dv-clear")?.addEventListener("click", () => void clearDv());
      $("btn-sheet-dv-clear-prompt")?.addEventListener("click", () => clearDvPane("prompt"));
      $("btn-sheet-dv-clear-error")?.addEventListener("click", () => clearDvPane("error"));
    }

    function fillDvForm(rule) {
      const d = rule || { t: "whole", op: "between", a: "", b: "", blank: true, drop: true, alert: "stop", showErr: true };
      dv.original = rule ? structuredClone(rule) : null;
      setSelect("sheet-dv-type-select", d.t);
      setSelect("sheet-dv-cmp-select", d.op || "between");
      const own = LIST_KINDS.has(d.t) || d.t === "checkbox";
      setVal("sheet-dv-a", own ? "" : d.a);
      setVal("sheet-dv-b", own ? "" : d.b || "");
      setVal("sheet-dv-list", LIST_KINDS.has(d.t) ? d.a : "");
      setVal("sheet-dv-on", d.t === "checkbox" ? d.a : "");
      setVal("sheet-dv-off", d.t === "checkbox" ? d.b || "" : "");
      setChecked("sheet-dv-blank", d.blank !== false);
      setChecked("sheet-dv-drop", d.drop !== false);
      setSelect("sheet-dv-alert-select", d.alert || "stop");
      setChecked("sheet-dv-show-error", d.showErr !== false);
      setVal("sheet-dv-err-title", d.errTitle || "");
      setVal("sheet-dv-err", d.err || "");
      setChecked("sheet-dv-show-prompt", Boolean(d.showPrompt));
      setVal("sheet-dv-prompt-title", d.promptTitle || "");
      setVal("sheet-dv-prompt", d.prompt || "");
      setChecked("sheet-dv-apply-all", false);
      syncDvKind();
    }

    function readDvForm() {
      const r = val("sheet-dv-range").trim();
      if (!rules.parseRanges(r)) return { error: "적용 범위를 A1:B9 형식으로 입력하세요." };
      const t = val("sheet-dv-type-select");
      const rule = {
        r,
        t,
        op: val("sheet-dv-cmp-select") || "between",
        a: strip(val("sheet-dv-a")),
        b: strip(val("sheet-dv-b")),
        blank: checked("sheet-dv-blank"),
        drop: checked("sheet-dv-drop"),
        alert: val("sheet-dv-alert-select") || "stop",
        showErr: checked("sheet-dv-show-error"),
        errTitle: val("sheet-dv-err-title"),
        err: val("sheet-dv-err"),
        showPrompt: checked("sheet-dv-show-prompt"),
        promptTitle: val("sheet-dv-prompt-title"),
        prompt: val("sheet-dv-prompt"),
      };
      if (LIST_KINDS.has(t)) {
        rule.a = val("sheet-dv-list").trim();
        rule.op = "between";
        rule.b = "";
        if (!rule.a) return { error: "목록 항목을 쉼표로 구분해 입력하거나 =범위를 입력하세요." };
      } else if (t === "checkbox") {
        rule.a = val("sheet-dv-on").trim();
        rule.b = val("sheet-dv-off").trim();
        rule.op = "between";
        const on = (rule.a || "TRUE").toLowerCase();
        const off = (rule.b || "FALSE").toLowerCase();
        if (on === off) return { error: "선택 값과 해제 값이 같음" };
      } else if (!rule.a) {
        return { error: "값을 입력하세요." };
      } else if ((rule.op === "between" || rule.op === "notBetween") && t !== "custom" && !rule.b) {
        return { error: "끝 값을 입력하세요." };
      }
      return { rule, applyAll: checked("sheet-dv-apply-all") };
    }

    // Replaces the validation of exactly the same ranges, or adds one.
    async function applyDvForm() {
      const { rule, error, applyAll } = readDvForm();
      if (error) {
        showDvPane("setting");
        note("sheet-dv-status", error);
        return;
      }
      const sameSettings = (candidate) => {
        if (!dv.original) return false;
        const strip = (value) => {
          const { r: _range, ...rest } = value;
          return JSON.stringify(rest);
        };
        return strip(candidate) === strip(dv.original);
      };
      const applied = await commitRules((next) => {
        const at = next.dv.findIndex((d) => d.r === rule.r);
        if (at >= 0) {
          next.dv[at] = rule;
          if (applyAll) {
            for (let i = 0; i < next.dv.length; i += 1) {
              if (i === at) continue;
              if (sameSettings(next.dv[i])) next.dv[i] = { ...rule, r: next.dv[i].r };
            }
          }
        } else next.dv.push(rule);
      });
      if (applied === false) return;
      dv.original = null;
      closeDialog("sheet-dv-dialog");
    }

    async function clearDv() {
      const target = rules.parseRanges(val("sheet-dv-range")) || [];
      await commitRules((next) => {
        next.dv = next.dv.filter((d) => {
          const boxes = rules.parseRanges(d.r) || [];
          return !boxes.some((b) =>
            target.some((t) => b.row0 <= t.row1 && b.row1 >= t.row0 && b.col0 <= t.col1 && b.col1 >= t.col0)
          );
        });
      });
      closeDialog("sheet-dv-dialog");
    }

    function openDataValidationDialog() {
      if (rulesBlocked()) return;
      ensureDvControls();
      const sheet = getActiveSheetName();
      const r = getRange();
      const existing = rules.validationAt(sheet, rules.refOf(r.r1 - 1, r.c1 - 1));
      fillDvForm(existing);
      setVal("sheet-dv-range", existing ? existing.r : selectionText());
      note("sheet-dv-status", "");
      showDvPane("setting");
      return openDialog("sheet-dv-dialog");
    }

    const alertState = { resolve: null, bound: false };

    function settleAlert(answer) {
      const resolve = alertState.resolve;
      alertState.resolve = null;
      if (!resolve) return;
      closeDialog("sheet-dv-alert-dialog");
      resolve(answer);
    }

    // Resolves true to accept, false to cancel; the dialog is the page's own (no native alert).
    function showAlert(title, message, confirmable) {
      const dlg = $("sheet-dv-alert-dialog");
      if (!dlg) return Promise.resolve(!confirmable);
      if (!alertState.bound) {
        alertState.bound = true;
        $("btn-sheet-dv-alert-ok")?.addEventListener("click", () => settleAlert(true));
        $("btn-sheet-dv-alert-cancel")?.addEventListener("click", () => settleAlert(false));
        dlg.addEventListener("close", () => settleAlert(false));
      }
      settleAlert(false);
      return new Promise((resolve) => {
        alertState.resolve = resolve;
        note("sheet-dv-alert-title", title);
        note("sheet-dv-alert-message", message);
        const cancel = $("btn-sheet-dv-alert-cancel");
        if (cancel) cancel.hidden = !confirmable;
        openDialog("sheet-dv-alert-dialog");
      });
    }

    // Judges an entry that is about to be committed. Resolves true to commit, false to take the
    // old value back. A cell without a rule, a formula entry and an empty entry under a rule that
    // ignores blanks pass at once.
    async function checkEntry(sheet, ref, text) {
      const verdict = await sheetStoreHelpers.validateEntry(sheet, ref, text);
      if (!verdict || verdict.ok) return true;
      if (verdict.show === false) return true;
      const title = verdict.title || (verdict.alert === "stop" ? "입력 제한" : "확인");
      const message = verdict.message || DEFAULT_MESSAGE;
      if (verdict.alert === "stop") {
        await showAlert(title, message, false);
        return false;
      }
      if (verdict.alert === "information") {
        await showAlert(title, message, false);
        return true;
      }
      return showAlert(title, message + (verdict.alert === "warning" ? "\n계속하시겠습니까?" : ""), true);
    }

    // A promise for the commit of an edited cell when a validation applies to it; `null` otherwise
    // (the commit then needs no waiting).
    function gateEntry(td, st) {
      if (!st || !rules.hasAny()) return null;
      const sheet = getActiveSheetName();
      if (st.sheetName !== sheet) return null;
      const text = readTdValue(td);
      const changed = Boolean(st.userEdited) || text !== st.initialText;
      const ref = td.dataset.cell;
      const rule = changed && !isFormulaStr(text) ? rules.validationAt(sheet, ref) : null;
      if (!rule || (!text.trim() && rule.blank !== false)) return null;
      return checkEntry(sheet, ref, text);
    }

    // The arrow and menu of lists and the check box cells (PD-204).
    const widgets = host.__CONSORSOFFICE_CREATE_SHEET_DV_WIDGETS__({ document, rules, getActiveSheetName, applyCellEdits });
    widgets.bind();

    const pivotUi = host.__CONSORSOFFICE_CREATE_SHEET_PIVOT_UI__(
      {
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
      },
      kit
    );

    // The conditional formatting submenu of the 서식 menu and its quick dialogs (PD-282).
    const quickUi = host.__CONSORSOFFICE_CREATE_SHEET_CF_QUICK_UI__({
      document,
      kit,
      rules,
      sheetDataStore,
      getActiveSheetName,
      getRange,
      selectionBoxes,
      selectionText,
      tableBox,
      pivotBox,
      syncClearMenu,
      commitRules,
      beginStep,
      finishStep,
      beginPreview,
      isBlocked: rulesBlocked,
      openManager: openConditionalFormatDialog,
    });
    quickUi.bind();
    // 편집 > 지우기 (`sheet-clear-ui.js`) clears the conditional formats of the selection as 규칙 지우기 > 선택한 셀에서 does.
    host.__CONSORSOFFICE_SHEET_CF_RUN__ = (action) => quickUi.run(action);

    // The dialogs answer their kind selects from the start, however they get opened.
    const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
    const initCfDialog = () => {
      bindCfLayout();
      defaultCfForm();
    };
    const initDvDialog = () => {
      bindDvLayout();
      fillDvForm();
    };
    if (lazy?.onHydrate) {
      lazy.onHydrate("sheet-cf-dialog", initCfDialog, document);
      lazy.onHydrate("sheet-dv-dialog", initDvDialog, document);
    } else {
      initCfDialog();
      initDvDialog();
    }
    syncClearMenu();
    host.__CONSORSOFFICE_SHEET_CF_SYNC_CLEAR__ = () => syncClearMenu();

    return {
      openConditionalFormatDialog,
      runCfAction: quickUi.run,
      openDataValidationDialog,
      openPivotDialog: pivotUi.openPivotDialog,
      gateEntry,
      syncArrow: widgets.sync,
      hideArrow: widgets.hide,
      pivotCells: pivotUi.pivotCells,
      syncClearMenu,
      onSheetSwitch,
    };
  }

  host.__CONSORSOFFICE_CREATE_SHEET_RULES_UI__ = createSheetRulesUi;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
