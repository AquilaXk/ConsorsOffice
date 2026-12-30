(function (host) {
  "use strict";

  // SHEET 함수 삽입 대화상자(4단계 C28): 수식 탭의 함수 범주 아이콘과 삽입 메뉴의 함수 삽입이 같은 범주 목록을
  // 쓴다. 선택한 함수는 수식 입력줄의 커서 자리에 `=NAME(` 형태로 넣는다. 외부 요청·평가는 하지 않는다.

  const document = host.document;
  if (!document) return;

  const CATEGORIES = Object.freeze([
    { id: "auto", label: "자동 합계", icon: "sheet-autosum", functions: ["SUM", "AVERAGE", "COUNT", "COUNTA", "MAX", "MIN"] },
    { id: "recent", label: "최근 항목", icon: "fn-recent", functions: [] },
    { id: "financial", label: "재무", icon: "fn-financial", functions: ["PMT", "PV", "FV", "RATE", "NPER", "NPV", "IRR", "IPMT", "PPMT"] },
    { id: "logical", label: "논리", icon: "fn-logical", functions: ["IF", "AND", "OR", "NOT", "XOR", "IFERROR", "IFNA", "IFS", "SWITCH"] },
    { id: "text", label: "텍스트", icon: "fn-text", functions: ["LEN", "LEFT", "RIGHT", "MID", "TRIM", "TEXT", "VALUE", "CONCAT", "SUBSTITUTE", "UPPER", "LOWER", "FIND"] },
    { id: "datetime", label: "날짜 및 시간", icon: "fn-datetime", functions: ["TODAY", "NOW", "DATE", "TIME", "YEAR", "MONTH", "DAY", "HOUR", "MINUTE", "WEEKDAY", "NETWORKDAYS", "EDATE"] },
    { id: "lookup", label: "찾기/참조 영역", icon: "fn-lookup", functions: ["VLOOKUP", "HLOOKUP", "XLOOKUP", "INDEX", "MATCH", "CHOOSE", "OFFSET", "INDIRECT", "ROW", "COLUMN", "TRANSPOSE"] },
    { id: "math", label: "수학/삼각", icon: "fn-math", functions: ["SUM", "SUMIF", "SUMIFS", "SUMPRODUCT", "ROUND", "ROUNDUP", "ROUNDDOWN", "INT", "ABS", "MOD", "SQRT", "POWER", "SIN", "COS", "TAN", "LOG", "LN", "EXP", "PI"] },
    { id: "statistical", label: "통계", icon: "fn-stat", functions: ["AVERAGE", "AVERAGEIF", "COUNTIF", "COUNTIFS", "MAX", "MIN", "MEDIAN", "STDEV.P", "VAR.P", "PERCENTILE.INC", "RANK.EQ"] },
    { id: "compatibility", label: "호환성", icon: "fn-compat", functions: ["CONCATENATE", "DAYS360", "NETWORKDAYS.INTL", "RANK", "STDEV", "VAR", "PERCENTILE", "MODE"] },
    { id: "engineering", label: "공학", icon: "fn-engineering", functions: ["DEC2BIN", "BIN2DEC", "HEX2DEC", "DEC2HEX", "COMPLEX", "IMREAL", "IMAGINARY", "BITAND", "BITOR", "CONVERT"] },
    { id: "information", label: "정보", icon: "fn-info", functions: ["ISBLANK", "ISERROR", "ISNUMBER", "ISTEXT", "TYPE", "CELL", "INFO", "NA", "ERROR.TYPE", "N"] },
  ]);
  const CATEGORY_BY_ID = new Map(CATEGORIES.map((c) => [c.id, c]));
  const RECENT_KEY = "consorsoffice.sheet.recentFunctions";
  const MAX_RECENT = 12;
  const FUNCTION_NAME_RE = /^[A-Z][A-Z0-9._]{0,63}$/;

  let selectedFunction = "";
  let bound = false;

  function cleanRecentName(item) {
    if (typeof item !== "string") return "";
    const name = item.trim().toUpperCase();
    return name.length <= 64 && FUNCTION_NAME_RE.test(name) ? name : "";
  }

  function readRecent() {
    try {
      const storage = host.localStorage;
      const stored = storage?.getItem(RECENT_KEY);
      const raw = JSON.parse(stored || "[]");
      if (!Array.isArray(raw)) return [];
      const out = [];
      for (const item of raw.slice(0, MAX_RECENT)) {
        const name = cleanRecentName(item);
        if (name && !out.includes(name)) out.push(name);
      }
      return out;
    } catch {
      return [];
    }
  }

  function writeRecent(name) {
    const clean = cleanRecentName(name);
    if (!clean) return readRecent();
    const next = [clean, ...readRecent().filter((item) => item !== clean)].slice(0, MAX_RECENT);
    try {
      host.localStorage?.setItem(RECENT_KEY, JSON.stringify(next));
    } catch {
      // 저장소가 막히면 이번 창에서만 기억한다.
    }
    return next;
  }

  function functionsOf(categoryId) {
    if (categoryId === "recent") return readRecent();
    return CATEGORY_BY_ID.get(categoryId)?.functions || [];
  }

  function insertFunction(name) {
    if (!FUNCTION_NAME_RE.test(name)) return false;
    const input = document.getElementById("formula-input");
    if (!input) return false;
    const current = String(input.value || "");
    let next;
    let caret;
    if (!current.startsWith("=")) {
      next = "=" + name + "(";
      caret = next.length;
    } else {
      const start = Number.isInteger(input.selectionStart) ? input.selectionStart : current.length;
      const end = Number.isInteger(input.selectionEnd) ? input.selectionEnd : start;
      next = current.slice(0, start) + name + "(" + current.slice(end);
      caret = start + name.length + 1;
    }
    input.value = next;
    input.focus?.();
    try {
      input.setSelectionRange?.(caret, caret);
    } catch {
      // 범위 선택을 지원하지 않는 입력 칸은 끝에서 이어 쓴다.
    }
    const EventCtor = host.Event;
    if (typeof EventCtor === "function") input.dispatchEvent(new EventCtor("input", { bubbles: true }));
    writeRecent(name);
    const fb = document.getElementById("status-command-feedback");
    if (fb) fb.textContent = "함수 삽입: " + name;
    kit?.closeDialog("sheet-fn-dialog");
    return true;
  }

  function renderList() {
    const select = document.getElementById("sheet-fn-category");
    const list = document.getElementById("sheet-fn-list");
    const preview = document.getElementById("sheet-fn-preview");
    if (!select || !list) return;
    const categoryId = CATEGORY_BY_ID.has(select.value) ? select.value : "auto";
    const names = functionsOf(categoryId);
    list.replaceChildren();
    if (names.length === 0) {
      const empty = document.createElement("div");
      empty.className = "dialog-status";
      empty.textContent = "최근 항목 없음";
      list.appendChild(empty);
    }
    for (const name of names) {
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("role", "option");
      button.setAttribute("aria-selected", String(name === selectedFunction));
      button.dataset.fnName = name;
      button.textContent = name + "(";
      button.addEventListener("click", () => {
        selectedFunction = name;
        renderList();
      });
      button.addEventListener("dblclick", () => insertFunction(name));
      list.appendChild(button);
    }
    if (!names.includes(selectedFunction)) selectedFunction = names[0] || "";
    for (const button of list.querySelectorAll("button[data-fn-name]")) {
      button.setAttribute("aria-selected", String(button.dataset.fnName === selectedFunction));
    }
    if (preview) {
      preview.textContent = selectedFunction ? "=" + selectedFunction + "()" : "";
    }
    const ok = document.getElementById("btn-sheet-fn-ok");
    if (ok) ok.disabled = !selectedFunction;
  }

  let kit = null;

  function open(categoryId = "auto") {
    kit = kit || host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__?.(document) || null;
    const select = document.getElementById("sheet-fn-category");
    const list = document.getElementById("sheet-fn-list");
    if (!select || !list) return false;
    if (select.querySelectorAll("option").length === 0) {
      for (const category of CATEGORIES) {
        const option = document.createElement("option");
        option.value = category.id;
        option.textContent = category.label;
        select.appendChild(option);
      }
      host.__CONSORSOFFICE_CUSTOM_SELECT__?.enhanceCustomSelects?.(document, document.getElementById("sheet-fn-dialog"));
    }
    if (CATEGORY_BY_ID.has(categoryId)) select.value = categoryId;
    else select.value = "auto";
    host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(select);
    selectedFunction = "";
    renderList();
    kit?.openDialog("sheet-fn-dialog");
    document.getElementById("btn-sheet-fn-ok")?.focus?.();
    return true;
  }

  function bind() {
    if (bound) return;
    bound = true;
    const dialog = document.getElementById("sheet-fn-dialog");
    if (!dialog) return;
    const bindDialog = () => {
      document.getElementById("sheet-fn-category")?.addEventListener("change", () => {
        selectedFunction = "";
        renderList();
      });
      document.getElementById("sheet-fn-list")?.addEventListener("keydown", (ev) => {
        if (ev.key !== "ArrowDown" && ev.key !== "ArrowUp") return;
        const buttons = [...document.querySelectorAll("#sheet-fn-list button[data-fn-name]")];
        const at = buttons.findIndex((b) => b.dataset.fnName === selectedFunction);
        const next = buttons[(at + (ev.key === "ArrowDown" ? 1 : -1) + buttons.length) % Math.max(1, buttons.length)];
        if (next) {
          selectedFunction = next.dataset.fnName;
          renderList();
          document.querySelector("#sheet-fn-list button[aria-selected='true']")?.focus?.();
        }
        ev.preventDefault?.();
      });
      document.getElementById("btn-sheet-fn-ok")?.addEventListener("click", () => {
        if (selectedFunction) insertFunction(selectedFunction);
      });
      dialog.querySelectorAll?.("[data-dialog-close]").forEach((btn) =>
        btn.addEventListener("click", () => kit?.closeDialog("sheet-fn-dialog"))
      );
      dialog.addEventListener("close", () => {
        selectedFunction = "";
      });
    };
    const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
    if (lazy?.onHydrate) lazy.onHydrate("sheet-fn-dialog", bindDialog, document);
    else bindDialog();
  }

  // The 수식 ▸ 함수 라이브러리 submenu of the menu bar: the eight official categories, each with its functions.
  // A function item inserts the function into the formula bar through the same path as the dialog (PD-453).
  const LIBRARY_CATEGORIES = Object.freeze([
    { id: "recent", label: "최근 사용 항목", categories: ["recent"] },
    { id: "financial", label: "재무", categories: ["financial"] },
    { id: "logical", label: "논리", categories: ["logical"] },
    { id: "text", label: "텍스트", categories: ["text"] },
    { id: "datetime", label: "날짜 및 시간", categories: ["datetime"] },
    { id: "lookup", label: "찾기/참조 영역", categories: ["lookup"] },
    { id: "math", label: "수학/삼각", categories: ["math"] },
    { id: "other", label: "기타 함수", categories: ["statistical", "compatibility", "engineering", "information"] },
  ]);

  function libraryFunctions(category) {
    const names = [];
    for (const id of category.categories) {
      for (const name of functionsOf(id)) if (!names.includes(name)) names.push(name);
    }
    return names;
  }

  function buildLibraryMenu() {
    const root = document.getElementById("sheet-fn-library-menu");
    if (!root || root.dataset.eoBuilt === "true") return;
    root.dataset.eoBuilt = "true";
    for (const category of LIBRARY_CATEGORIES) {
      const sub = document.createElement("div");
      sub.className = "md-sub";
      sub.setAttribute("role", "menuitem");
      sub.setAttribute("aria-haspopup", "menu");
      sub.tabIndex = -1;
      sub.setAttribute("tabindex", "-1");
      const label = document.createElement("span");
      label.className = "md-label";
      label.textContent = category.label;
      const arrow = document.createElement("span");
      arrow.className = "md-arrow md-caret";
      arrow.dataset.icon = "chevron-right";
      const panel = document.createElement("div");
      panel.className = "md-sub-panel menu-dropdown md-submenu";
      panel.setAttribute("role", "menu");
      panel.setAttribute("aria-label", category.label);
      const renderItems = () => {
        const names = libraryFunctions(category);
        panel.replaceChildren();
        if (names.length === 0) {
          const empty = document.createElement("div");
          empty.className = "md-item disabled";
          empty.setAttribute("role", "menuitem");
          empty.tabIndex = -1;
          empty.setAttribute("tabindex", "-1");
          const emptyLabel = document.createElement("span");
          emptyLabel.className = "md-label";
          emptyLabel.textContent = "최근 항목 없음";
          empty.appendChild(emptyLabel);
          panel.appendChild(empty);
          return;
        }
        for (const name of names) {
          const item = document.createElement("button");
          item.type = "button";
          item.className = "md-item";
          item.setAttribute("role", "menuitem");
          item.tabIndex = -1;
          item.setAttribute("tabindex", "-1");
          item.dataset.sheetFn = name;
          const text = document.createElement("span");
          text.className = "md-label";
          text.textContent = name + "(";
          item.appendChild(text);
          panel.appendChild(item);
        }
      };
      renderItems();
      sub.addEventListener("mouseenter", renderItems);
      sub.addEventListener("focusin", renderItems);
      sub.appendChild(label);
      sub.appendChild(arrow);
      sub.appendChild(panel);
      root.appendChild(sub);
    }
  }

  (document.documentElement || document.body || document).addEventListener("click", (ev) => {
    const item = ev.target?.closest?.("[data-sheet-fn]");
    if (!item) return;
    ev.preventDefault?.();
    ev.stopPropagation?.();
    const name = item.dataset.sheetFn || "";
    if (name) {
      insertFunction(name);
      item.closest(".menu-dropdown")?.classList?.remove("open");
      document.querySelectorAll("#menu-bar .menu-item.open").forEach((menu) => menu.classList.remove("open"));
    }
  });
  buildLibraryMenu();

  const fnSlug = (name) => String(name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const FUNCTIONS_BY_SLUG = new Map();
  for (const category of CATEGORIES) for (const name of category.functions) FUNCTIONS_BY_SLUG.set(fnSlug(name), name);
  function insertFunctionBySlug(slug) {
    const name = FUNCTIONS_BY_SLUG.get(String(slug || ""));
    return name ? insertFunction(name) : false;
  }

  // SHEET 옵션 ▸ 접근성 ▸ 함수 화면 설명 표시 (PD-1147): 수식 입력줄에서 함수 입력 중 구문과 현재 인수를 표시한다.
  const FN_SIGNATURES = Object.freeze({
    SUM: ["number1", "[number2]", "..."],
    AVERAGE: ["number1", "[number2]", "..."],
    COUNT: ["value1", "[value2]", "..."],
    COUNTA: ["value1", "[value2]", "..."],
    MAX: ["number1", "[number2]", "..."],
    MIN: ["number1", "[number2]", "..."],
    IF: ["logical_test", "[value_if_true]", "[value_if_false]"],
    AND: ["logical1", "[logical2]", "..."],
    OR: ["logical1", "[logical2]", "..."],
    NOT: ["logical"],
    XOR: ["logical1", "[logical2]", "..."],
    IFERROR: ["value", "value_if_error"],
    IFNA: ["value", "value_if_na"],
    IFS: ["logical_test1", "value_if_true1", "..."],
    SWITCH: ["expression", "value1", "result1", "..."],
    VLOOKUP: ["lookup_value", "table_array", "col_index_num", "[range_lookup]"],
    HLOOKUP: ["lookup_value", "table_array", "row_index_num", "[range_lookup]"],
    XLOOKUP: ["lookup_value", "lookup_array", "return_array", "[if_not_found]"],
    INDEX: ["array", "row_num", "[column_num]"],
    MATCH: ["lookup_value", "lookup_array", "[match_type]"],
    CHOOSE: ["index_num", "value1", "[value2]", "..."],
    OFFSET: ["reference", "rows", "cols", "[height]", "[width]"],
    INDIRECT: ["ref_text", "[a1]"],
    ROW: ["[reference]"],
    COLUMN: ["[reference]"],
    TRANSPOSE: ["array"],
    SUMIF: ["range", "criteria", "[sum_range]"],
    SUMIFS: ["sum_range", "criteria_range1", "criteria1", "..."],
    SUMPRODUCT: ["array1", "[array2]", "..."],
    AVERAGEIF: ["range", "criteria", "[average_range]"],
    COUNTIF: ["range", "criteria"],
    COUNTIFS: ["criteria_range1", "criteria1", "..."],
    ROUND: ["number", "num_digits"],
    ROUNDUP: ["number", "num_digits"],
    ROUNDDOWN: ["number", "num_digits"],
    INT: ["number"],
    ABS: ["number"],
    MOD: ["number", "divisor"],
    SQRT: ["number"],
    POWER: ["number", "power"],
    LEN: ["text"],
    LEFT: ["text", "[num_chars]"],
    RIGHT: ["text", "[num_chars]"],
    MID: ["text", "start_num", "num_chars"],
    TRIM: ["text"],
    TEXT: ["value", "format_text"],
    VALUE: ["text"],
    CONCAT: ["text1", "[text2]", "..."],
    CONCATENATE: ["text1", "[text2]", "..."],
    SUBSTITUTE: ["text", "old_text", "new_text", "[instance_num]"],
    UPPER: ["text"],
    LOWER: ["text"],
    FIND: ["find_text", "within_text", "[start_num]"],
    TODAY: [],
    NOW: [],
    DATE: ["year", "month", "day"],
    TIME: ["hour", "minute", "second"],
    YEAR: ["serial_number"],
    MONTH: ["serial_number"],
    DAY: ["serial_number"],
    HOUR: ["serial_number"],
    MINUTE: ["serial_number"],
    WEEKDAY: ["serial_number", "[return_type]"],
    NETWORKDAYS: ["start_date", "end_date", "[holidays]"],
    EDATE: ["start_date", "months"],
    PMT: ["rate", "nper", "pv", "[fv]", "[type]"],
    PV: ["rate", "nper", "pmt", "[fv]", "[type]"],
    FV: ["rate", "nper", "pmt", "[pv]", "[type]"],
    RATE: ["nper", "pmt", "pv", "[fv]", "[type]"],
    NPER: ["rate", "pmt", "pv", "[fv]", "[type]"],
    NPV: ["rate", "value1", "[value2]", "..."],
    IRR: ["values", "[guess]"],
    MEDIAN: ["number1", "[number2]", "..."],
    ISBLANK: ["value"],
    ISERROR: ["value"],
    ISNUMBER: ["value"],
    ISTEXT: ["value"],
  });

  const MAX_FORMULA_SCAN = 2048;

  function parseActiveFunctionCall(formula, caret) {
    if (typeof formula !== "string" || !formula.startsWith("=") || formula.length > MAX_FORMULA_SCAN) return null;
    const end = Number.isInteger(caret) && caret >= 0 ? Math.min(caret, formula.length) : formula.length;
    const stack = [];
    let inQuote = false;
    for (let i = 1; i < end; i += 1) {
      const ch = formula[i];
      if (ch === '"') {
        inQuote = !inQuote;
        continue;
      }
      if (inQuote) continue;
      if (ch === "(") {
        let s = i - 1;
        while (s >= 1 && /[A-Za-z0-9._]/.test(formula[s])) s -= 1;
        const name = formula.slice(s + 1, i).toUpperCase();
        stack.push({ name: FUNCTION_NAME_RE.test(name) ? name : "", argIndex: 0 });
      } else if (ch === ")" && stack.length > 0) {
        stack.pop();
      } else if (ch === "," && stack.length > 0) {
        stack[stack.length - 1].argIndex += 1;
      }
    }
    for (let j = stack.length - 1; j >= 0; j -= 1) {
      const top = stack[j];
      if (top.name && Object.prototype.hasOwnProperty.call(FN_SIGNATURES, top.name)) return top;
      if (top.name && FUNCTIONS_BY_SLUG.has(fnSlug(top.name))) return top;
    }
    return null;
  }

  function syncFunctionScreenTip() {
    const tip = document.getElementById("sheet-fn-screentip");
    const input = document.getElementById("formula-input");
    if (!tip || !input) return null;
    const enabled = host.__CONSORSOFFICE_OFFICE_OPTIONS__?.sheetShowFunctionScreenTips?.() !== false;
    if (!enabled) {
      tip.hidden = true;
      tip.replaceChildren();
      return null;
    }
    const call = parseActiveFunctionCall(String(input.value || ""), input.selectionStart);
    if (!call) {
      tip.hidden = true;
      tip.replaceChildren();
      return null;
    }
    const params = FN_SIGNATURES[call.name] || ["..."];
    tip.replaceChildren();
    tip.appendChild(document.createTextNode(call.name + "("));
    const highlightIdx = params.length > 0 ? Math.min(call.argIndex, params.length - 1) : -1;
    params.forEach((param, idx) => {
      if (idx > 0) tip.appendChild(document.createTextNode(", "));
      if (idx === highlightIdx) {
        const strong = document.createElement("strong");
        strong.textContent = param;
        tip.appendChild(strong);
      } else {
        tip.appendChild(document.createTextNode(param));
      }
    });
    tip.appendChild(document.createTextNode(")"));
    tip.hidden = false;
    return { name: call.name, argIndex: call.argIndex, text: tip.textContent };
  }

  function bindFunctionScreenTip() {
    const input = document.getElementById("formula-input");
    if (!input || input.dataset?.eoFnTipBound === "1") return;
    if (input.dataset) input.dataset.eoFnTipBound = "1";
    const onUpdate = () => syncFunctionScreenTip();
    input.addEventListener("input", onUpdate);
    input.addEventListener("keyup", onUpdate);
    input.addEventListener("click", onUpdate);
    input.addEventListener("blur", () => {
      const tip = document.getElementById("sheet-fn-screentip");
      if (tip) tip.hidden = true;
    });
    document.addEventListener("eo-doc-options-change", () => {
      if (host.__CONSORSOFFICE_OFFICE_OPTIONS__?.sheetShowFunctionScreenTips?.() === false) {
        const tip = document.getElementById("sheet-fn-screentip");
        if (tip) tip.hidden = true;
      } else if (document.activeElement === input) {
        syncFunctionScreenTip();
      }
    });
  }

  const COMPATIBILITY_NAMES = new Set(CATEGORIES.find((c) => c.id === "compatibility")?.functions || []);

  function allFunctionNames() {
    const seen = new Set();
    const out = [];
    for (const category of CATEGORIES) {
      if (category.id === "recent" || category.id === "auto") continue;
      for (const name of category.functions) {
        if (!seen.has(name)) {
          seen.add(name);
          out.push(name);
        }
      }
    }
    for (const name of CATEGORIES.find((c) => c.id === "auto")?.functions || []) {
      if (!seen.has(name)) {
        seen.add(name);
        out.push(name);
      }
    }
    return out;
  }

  function worksheetTableNames() {
    const layout = host.__CONSORSOFFICE_SHEET_LAYOUT__;
    const out = [];
    const add = (tables) => {
      for (const table of Array.isArray(tables) ? tables : []) {
        const name = typeof table?.name === "string" ? table.name.trim() : "";
        if (name && !out.includes(name)) out.push(name);
      }
    };
    const all = layout?.getAll?.();
    if (Array.isArray(all)) {
      for (const item of all) add(item?.tables);
    } else if (all && typeof all === "object") {
      if (Array.isArray(all.tables)) add(all.tables);
      else for (const sheet of Object.values(all)) add(sheet?.tables);
    }
    return out.slice(0, 32);
  }

  function autocompleteContext() {
    const input = document.getElementById("formula-input");
    if (!input) return null;
    const raw = String(input.value || "");
    if (!raw.startsWith("=")) return null;
    const caret = Number.isInteger(input.selectionStart) ? input.selectionStart : raw.length;
    const before = raw.slice(0, caret);
    let quotes = 0;
    for (let i = 0; i < before.length; i += 1) {
      if (before[i] === '"') quotes += 1;
    }
    if (quotes % 2 === 1) return null;
    const m = /([A-Za-z][A-Za-z0-9._]*)$/.exec(before);
    if (!m) return null;
    const token = m[1];
    const start = caret - token.length;
    if (start > 0) {
      const prev = before[start - 1];
      if (prev === "!" || prev === ".") return null;
    }
    const lower = token.toLowerCase();
    const opts = host.__CONSORSOFFICE_OFFICE_OPTIONS__;
    const allowLegacy = opts?.sheetSuggestLegacyFormulas?.() !== false;
    const useTableNames = opts?.sheetUseTableNames?.() !== false;
    const candidates = [];
    if (useTableNames) {
      for (const name of worksheetTableNames()) {
        if (name.toLowerCase().startsWith(lower)) candidates.push({ value: name, kind: "table" });
      }
    }
    for (const name of allFunctionNames()) {
      if (!allowLegacy && COMPATIBILITY_NAMES.has(name)) continue;
      if (name.toLowerCase().startsWith(lower)) candidates.push({ value: name, kind: "function" });
    }
    if (candidates.length === 0) return null;
    return { input, raw, start, end: caret, token, items: candidates.slice(0, 8), index: 0 };
  }

  let autocompleteState = null;
  let acceptingAutocomplete = false;

  function hideFormulaAutocomplete() {
    autocompleteState = null;
    const box = document.getElementById("sheet-fn-autocomplete");
    if (box) {
      box.hidden = true;
      box.replaceChildren();
    }
  }

  function chooseFormulaAutocomplete(name) {
    const input = document.getElementById("formula-input");
    if (!input || !autocompleteState || !name) return false;
    const raw = String(input.value || "");
    const next = raw.slice(0, autocompleteState.start) + name + raw.slice(autocompleteState.end);
    input.value = next;
    const caret = autocompleteState.start + name.length;
    try {
      input.setSelectionRange?.(caret, caret);
    } catch {}
    hideFormulaAutocomplete();
    const EventCtor = typeof host.Event === "function" ? host.Event : null;
    acceptingAutocomplete = true;
    try {
      input.dispatchEvent(EventCtor ? new EventCtor("input", { bubbles: true }) : { type: "input", bubbles: true });
    } finally {
      acceptingAutocomplete = false;
    }
    hideFormulaAutocomplete();
    input.focus?.();
    return true;
  }

  function renderFormulaAutocomplete() {
    const box = document.getElementById("sheet-fn-autocomplete");
    if (!box) return;
    if (!autocompleteState || !autocompleteState.items.length) {
      hideFormulaAutocomplete();
      return;
    }
    box.replaceChildren();
    autocompleteState.items.forEach((item, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "sheet-fn-autocomplete-item" + (idx === autocompleteState.index ? " active" : "");
      btn.setAttribute("role", "option");
      btn.setAttribute("aria-selected", idx === autocompleteState.index ? "true" : "false");
      btn.dataset.fnSuggest = item.value;
      btn.dataset.fnSuggestKind = item.kind;
      btn.textContent = item.value;
      btn.addEventListener("mousedown", (event) => event.preventDefault?.());
      btn.addEventListener("click", () => chooseFormulaAutocomplete(item.value));
      box.appendChild(btn);
    });
    box.hidden = false;
  }

  function syncFormulaAutocomplete() {
    if (acceptingAutocomplete) return null;
    const input = document.getElementById("formula-input");
    if (!input) return null;
    const enabled = host.__CONSORSOFFICE_OFFICE_OPTIONS__?.sheetFormulaAutocomplete?.() !== false;
    if (!enabled) {
      hideFormulaAutocomplete();
      return null;
    }
    const next = autocompleteContext();
    if (!next) {
      hideFormulaAutocomplete();
      return null;
    }
    const prevIndex = autocompleteState && autocompleteState.token === next.token ? autocompleteState.index : 0;
    next.index = Math.min(prevIndex, next.items.length - 1);
    autocompleteState = next;
    renderFormulaAutocomplete();
    return next;
  }

  function bindFormulaAutocomplete() {
    const input = document.getElementById("formula-input");
    if (!input || input.dataset?.eoAutocompleteBound === "1") return;
    if (input.dataset) input.dataset.eoAutocompleteBound = "1";
    input.addEventListener("input", () => syncFormulaAutocomplete());
    input.addEventListener("keyup", (event) => {
      if (["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"].includes(event.key)) return;
      syncFormulaAutocomplete();
    });
    input.addEventListener("keydown", (event) => {
      if (!autocompleteState) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault?.();
        const count = autocompleteState.items.length;
        const step = event.key === "ArrowDown" ? 1 : -1;
        autocompleteState.index = (autocompleteState.index + step + count) % count;
        renderFormulaAutocomplete();
      } else if (event.key === "Enter" || event.key === "Tab") {
        const item = autocompleteState.items[autocompleteState.index];
        if (item) {
          event.preventDefault?.();
          chooseFormulaAutocomplete(item.value);
        }
      } else if (event.key === "Escape") {
        event.preventDefault?.();
        hideFormulaAutocomplete();
      }
    });
    input.addEventListener("blur", () => hideFormulaAutocomplete());
    document.addEventListener("eo-doc-options-change", () => {
      if (host.__CONSORSOFFICE_OFFICE_OPTIONS__?.sheetFormulaAutocomplete?.() === false) hideFormulaAutocomplete();
      else if (document.activeElement === input) syncFormulaAutocomplete();
    });
  }

  bind();
  bindFunctionScreenTip();
  bindFormulaAutocomplete();
  host.__CONSORSOFFICE_SHEET_FN_DIALOG__ = {
    CATEGORIES,
    LIBRARY_CATEGORIES,
    libraryFunctions,
    insertFunctionBySlug,
    open,
    insertFunction,
    functionsOf,
    parseActiveFunctionCall,
    syncFunctionScreenTip,
    syncFormulaAutocomplete,
    hideFormulaAutocomplete,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
