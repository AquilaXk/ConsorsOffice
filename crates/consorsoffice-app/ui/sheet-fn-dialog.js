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

  function readRecent() {
    try {
      const storage = host.localStorage;
      const mig = host.__CONSORSOFFICE_STORAGE_MIGRATION__;
      const stored = mig?.readStorageItem ? mig.readStorageItem(storage, RECENT_KEY) : storage?.getItem(RECENT_KEY);
      const raw = JSON.parse(stored || "[]");
      if (!Array.isArray(raw)) return [];
      const out = [];
      for (const item of raw.slice(0, MAX_RECENT)) {
        const name = String(item || "").toUpperCase();
        if (FUNCTION_NAME_RE.test(name) && !out.includes(name)) out.push(name);
      }
      return out;
    } catch {
      return [];
    }
  }

  function writeRecent(name) {
    const next = [name, ...readRecent().filter((item) => item !== name)].slice(0, MAX_RECENT);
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

  bind();
  host.__CONSORSOFFICE_SHEET_FN_DIALOG__ = { CATEGORIES, open, insertFunction, functionsOf };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
