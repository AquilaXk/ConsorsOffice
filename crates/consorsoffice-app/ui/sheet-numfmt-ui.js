(function (host) {
  "use strict";

  // Number format commands of the sheet window (PD-193): the 표시 형식 submenu and 셀 서식 dialog,
  // using OOXML presets and decimal editors from `sheet-numfmt.js` and engine display formatting via
  // `sheet-numfmt-display.js`.

  // [value, label] of the dialog's categories, in the order of the spreadsheet program's cell format dialog.
  const KINDS = [
    ["general", "일반"],
    ["number", "숫자"],
    ["currency", "통화"],
    ["accounting", "회계"],
    ["date", "날짜"],
    ["time", "시간"],
    ["percent", "백분율"],
    ["fraction", "분수"],
    ["scientific", "지수"],
    ["text", "텍스트"],
    ["special", "기타"],
    ["custom", "사용자 지정"],
  ];
  // The categories that choose their code from a list.
  const LIST_KINDS = new Set(["date", "time", "fraction", "special"]);
  const KIND_DESCRIPTIONS = Object.freeze({
    general: "일반 셀 서식에서는 특정 서식을 지원하지 않습니다.",
    number: "숫자 셀 서식은 소수 자릿수, 천 단위 구분 기호와 음수 표시를 정합니다.",
    currency: "통화 셀 서식은 통화 기호와 소수 자릿수를 표시합니다.",
    accounting: "회계 셀 서식은 통화 기호를 왼쪽에 맞추고 소수 자릿수를 표시합니다.",
    date: "날짜 셀 서식은 날짜를 선택한 형식으로 표시합니다.",
    time: "시간 셀 서식은 시간과 분을 선택한 형식으로 표시합니다.",
    percent: "백분율 셀 서식은 값을 100배로 표시하고 백분율 기호를 붙입니다.",
    fraction: "분수 셀 서식은 값을 분수로 표시합니다.",
    scientific: "지수 셀 서식은 값을 지수 표기로 표시합니다.",
    text: "텍스트 셀 서식은 입력한 값을 그대로 표시합니다.",
    special: "기타 셀 서식은 우편 번호나 전화 번호 같은 형식을 표시합니다.",
    custom: "사용자 지정 셀 서식은 직접 입력한 서식 코드를 적용합니다.",
  });
  // The fields each category shows.
  const FIELDS = {
    number: ["decimals", "thousands", "negative"],
    currency: ["decimals", "symbol", "negative"],
    accounting: ["decimals", "symbol"],
    percent: ["decimals"],
    scientific: ["decimals"],
    date: ["list"],
    time: ["list"],
    fraction: ["list"],
    special: ["list"],
  };
  const MENU_PRESETS = new Set([
    "general", "number", "currency", "accounting", "date", "date-long", "time", "percent", "fraction", "scientific", "comma", "text",
  ]);
  const SAMPLE_NUMBER = "-1234.5678";

  function createSheetNumfmtUi(deps) {
    const { document, format, kit, look } = deps;
    const N = host.__CONSORSOFFICE_SHEET_NUMFMT__;
    const D = host.__CONSORSOFFICE_SHEET_NUMFMT_DISPLAY__;
    const { $, val, checked, setVal, setChecked, setSelect, openDialog, closeDialog, fillOptions, note } = kit;
    let anchor = { code: "", raw: "" };
    let sampleToken = 0;
    let building = false;
    let ready = false;
    let styleMode = null;
    // Each dialog opening and closing starts a new session; async sample/apply work from an
    // earlier session is dropped instead of changing the closed dialog or the cells.
    let session = 0;
    let applying = false;

    const fieldRows = () => [...document.querySelectorAll("#sheet-numfmt-dialog [data-numfmt-field]")];
    const kindOfSelect = () => val("sheet-numfmt-kind-select") || "general";

    function applyPreset(id) {
      const preset = N.presetById(id);
      return preset ? format.formatNumbers((cells) => cells.map(() => preset.code), preset.label) : null;
    }

    function changeDecimals(delta) {
      const label = delta > 0 ? "자릿수 늘림" : "자릿수 줄임";
      return format.formatNumbers((cells) => N.planDecimalChange(cells, delta), label);
    }

    function applyAccountingSymbol(symbol) {
      if (!N.CURRENCY_SYMBOLS.includes(symbol)) return null;
      const decimals = symbol === "₩" || symbol === "¥" ? 0 : 2;
      const code = N.buildCode("accounting", { decimals, symbol });
      return format.formatNumbers((cells) => cells.map(() => code), `회계 표시 형식 (${symbol})`);
    }

    const ACCOUNTING_CODE_SYMBOLS = Object.freeze({
      "accounting-krw": "₩",
      "accounting-usd": "$",
      "accounting-eur": "€",
      "accounting-jpy": "¥",
      "accounting-gbp": "£",
    });

    function run(action) {
      if (action === "dialog" || action === "more") return openNumfmtDialog();
      if (action === "accounting-more") {
        openNumfmtDialog("numfmt");
        setSelect("sheet-numfmt-kind-select", "accounting");
        onKindChange();
        return true;
      }
      if (Object.hasOwn(ACCOUNTING_CODE_SYMBOLS, action)) return applyAccountingSymbol(ACCOUNTING_CODE_SYMBOLS[action]);
      if (action?.startsWith("accounting:")) return applyAccountingSymbol(action.slice(11));
      if (action === "decimal-up") return changeDecimals(1);
      if (action === "decimal-down") return changeDecimals(-1);
      return MENU_PRESETS.has(action) ? applyPreset(action) : null;
    }

    // Menu items and toolbar buttons carry `data-sheet-numfmt="<action>"`.
    function bindActions() {
      for (const el of document.querySelectorAll("[data-sheet-numfmt]")) {
        el.addEventListener("click", (ev) => {
          ev.stopPropagation?.();
          host.__CONSORSOFFICE_CLOSE_MENUS__?.(document);
          if (el.getAttribute("aria-disabled") === "true") return;
          void Promise.resolve(run(el.dataset.sheetNumfmt)).catch(() => {});
        });
      }
    }

    function setOptions(id, pairs, selected) {
      const el = $(id);
      if (!el) return;
      el.replaceChildren();
      for (const [value, label] of pairs) {
        const opt = document.createElement("option");
        opt.value = value;
        opt.textContent = label;
        el.appendChild(opt);
      }
      el.value = pairs.some(([value]) => value === selected) ? selected : (pairs[0]?.[0] ?? "");
      kit.fireChange(el);
    }

    const LISTS = { date: N.DATE_CODES, time: N.TIME_CODES, fraction: N.FRACTION_CODES, special: N.SPECIAL_CODES };
    const LIST_SAMPLES = { fraction: "0.7", special: "1234567" };
    const listCodes = (kind) => LISTS[kind];

    // The list of a date, time, fraction or 기타 category: the codes, labelled with their name where they have one
    // and else with what they show once the engine has answered.
    function fillList(kind, selected) {
      const codes = listCodes(kind);
      setOptions("sheet-numfmt-list-select", codes.map((code) => [code, N.LIST_LABELS[code] || code]), selected);
      const select = $("sheet-numfmt-list-select");
      if (select) {
        select.size = Math.max(4, Math.min(10, codes.length));
        select.hidden = false;
      }
      const raw = LIST_SAMPLES[kind] || N.DATE_SAMPLE;
      const run = session;
      void Promise.all(codes.map((code) => D.preview(code, [raw]))).then((shown) => {
        const list = $("sheet-numfmt-list-select");
        if (!list || run !== session || kindOfSelect() !== kind) return;
        kit.optionsOf(list).forEach((opt, at) => {
          const text = shown[at]?.[0]?.t;
          if (text && !N.LIST_LABELS[codes[at]]) opt.textContent = text;
        });
      });
    }

    function fields() {
      const rawDecimals = Number(val("sheet-numfmt-decimals"));
      return {
        decimals: Number.isFinite(rawDecimals)
          ? Math.min(N.MAX_DECIMALS, Math.max(0, Math.trunc(rawDecimals)))
          : 0,
        thousands: checked("sheet-numfmt-thousands"),
        symbol: val("sheet-numfmt-symbol-select") || N.DEFAULT_CURRENCY,
        negative: val("sheet-numfmt-negative-select") || "minus",
        code: val("sheet-numfmt-code"),
      };
    }

    // The sample line: what the code shows for the anchor cell's value (or a stock number).
    async function refreshSample() {
      const code = val("sheet-numfmt-code");
      const kind = kindOfSelect();
      const run = session;
      if (!N.codeWithinBounds(code)) {
        sampleToken += 1;
        $("sheet-numfmt-sample").textContent = "";
        note("sheet-numfmt-status", "서식 코드가 한도를 넘음");
        return;
      }
      const raw = N.isNumberText(anchor.raw) ? anchor.raw.trim() : kind === "date" || kind === "time" ? N.DATE_SAMPLE : kind === "special" ? LIST_SAMPLES.special : SAMPLE_NUMBER;
      const token = (sampleToken += 1);
      const [shown] = N.isDefaultFormat(code) ? [null] : await D.preview(code, [raw]);
      if (token !== sampleToken || run !== session) return;
      const out = $("sheet-numfmt-sample");
      if (!out) return;
      out.textContent = shown ? shown.t : host.__CONSORSOFFICE_SHEET_GRID_UTILS__.formatGeneral(raw);
      const red = shown?.c === "#ff0000";
      out.style.setProperty("--nf-color", red ? "" : shown?.c || "");
      out.classList.toggle("nf-colored", Boolean(shown?.c) && !red);
      out.classList.toggle("nf-red", red);
      note("sheet-numfmt-status", D.isBad(code) ? "서식 코드를 해석할 수 없음" : "");
    }

    function syncKindList(kind = kindOfSelect()) {
      const list = $("sheet-numfmt-kind-list");
      if (list) {
        for (const item of list.querySelectorAll("[data-kind]")) {
          const on = item.dataset.kind === kind;
          item.setAttribute("aria-selected", String(on));
          item.classList.toggle("selected", on);
        }
      }
      const desc = $("sheet-numfmt-desc");
      if (desc) desc.textContent = KIND_DESCRIPTIONS[kind] || "";
    }

    function syncFieldRows(kind) {
      const shown = new Set(FIELDS[kind] || []);
      const advanced = $("sheet-fmt-numfmt-advanced");
      if (advanced) advanced.hidden = kind === "general";
      for (const row of fieldRows()) {
        const field = row.dataset.numfmtField;
        if (field === "list") { row.hidden = true; continue; }
        if (field === "code") { row.hidden = kind === "general"; continue; }
        row.hidden = !shown.has(field);
      }
      const listSelect = $("sheet-numfmt-list-select");
      if (listSelect) listSelect.hidden = !LIST_KINDS.has(kind);
      const sample = $("sheet-numfmt-sample");
      if (sample) sample.hidden = kind === "general" || LIST_KINDS.has(kind);
      syncKindList(kind);
    }

    // A change of the category or one of its fields rebuilds the code.
    function rebuild() {
      if (building) return;
      const kind = kindOfSelect();
      syncFieldRows(kind);
      if (LIST_KINDS.has(kind)) {
        if (!kit.optionsOf($("sheet-numfmt-list-select")).some((o) => listCodes(kind).includes(o.value))) fillList(kind, "");
        setVal("sheet-numfmt-code", val("sheet-numfmt-list-select"));
      } else if (kind !== "custom") {
        setVal("sheet-numfmt-code", N.buildCode(kind, fields()));
      }
      void refreshSample();
    }

    function onKindChange() {
      if (building) return;
      const kind = kindOfSelect();
      if (LIST_KINDS.has(kind)) fillList(kind, "");
      rebuild();
      syncKindList(kind);
    }

    function onCodeInput() {
      if (building) return;
      building = true;
      setSelect("sheet-numfmt-kind-select", "custom");
      building = false;
      syncFieldRows("custom");
      void refreshSample();
    }

    function negativeOf(code) {
      if (code.includes("[Red](")) return "red-paren";
      if (/_\);\(/.test(code)) return "paren";
      return /\[Red\]-/.test(code) ? "red-minus" : "minus";
    }

    // Fills the controls from the anchor cell's code without changing the code itself.
    function loadFields(code) {
      let kind = N.patternKind(code);
      building = true;
      // A code listed before the Korean names carried their locale tag is still the listed entry.
      const listed = LIST_KINDS.has(kind) ? listCodes(kind).find((c) => c === code || c === "[$-412]" + code) : undefined;
      if (LIST_KINDS.has(kind) && !listed) kind = "custom";
      setSelect("sheet-numfmt-kind-select", kind);
      setVal("sheet-numfmt-decimals", String(N.decimalsOf(code, 2)));
      setChecked("sheet-numfmt-thousands", code.includes("#,##"));
      setSelect("sheet-numfmt-symbol-select", N.CURRENCY_SYMBOLS.find((s) => code.includes(s)) || N.DEFAULT_CURRENCY);
      setSelect("sheet-numfmt-negative-select", negativeOf(code));
      if (LIST_KINDS.has(kind)) fillList(kind, listed);
      setVal("sheet-numfmt-code", code);
      syncFieldRows(kind);
      building = false;
    }

    function ensureControls() {
      if (ready) return;
      ready = true;
      fillOptions("sheet-numfmt-kind-select", KINDS);
      fillOptions("sheet-numfmt-symbol-select", N.CURRENCY_SYMBOLS.map((s) => [s, s]));
      fillOptions("sheet-numfmt-negative-select", N.NEGATIVES.map((n) => [n.id, n.label]));
      const kindList = $("sheet-numfmt-kind-list");
      if (kindList) {
        kindList.replaceChildren();
        for (const [value, label] of KINDS) {
          const item = document.createElement("button");
          item.type = "button";
          item.className = "sheet-fmt-kind-item";
          item.setAttribute("role", "option");
          item.setAttribute("aria-selected", "false");
          item.dataset.kind = value;
          item.textContent = label;
          item.addEventListener("click", () => {
            if (building) return;
            building = true;
            setSelect("sheet-numfmt-kind-select", value);
            building = false;
            const kind = kindOfSelect();
            if (LIST_KINDS.has(kind)) fillList(kind, "");
            rebuild();
            syncKindList(kind);
          });
          kindList.appendChild(item);
        }
      }
      $("sheet-numfmt-kind-select")?.addEventListener("change", onKindChange);
      for (const id of ["sheet-numfmt-decimals", "sheet-numfmt-thousands", "sheet-numfmt-symbol-select", "sheet-numfmt-negative-select"]) {
        $(id)?.addEventListener("change", rebuild);
      }
      $("sheet-numfmt-list-select")?.addEventListener("change", rebuild);
      $("sheet-numfmt-code")?.addEventListener("input", onCodeInput);
      $("btn-sheet-numfmt-apply")?.addEventListener("click", () => void applyDialog());
      $("sheet-numfmt-dialog")?.addEventListener("close", () => {
        session += 1;
        sampleToken += 1;
        applying = false;
        styleMode = null;
      });
      // The dialog belongs to the sheet and module it was opened on: a sheet or module switch closes it
      // without applying its panes (a merge checkbox included) to the new selection.
      host.__CONSORSOFFICE_ON_MENUS_CLOSED__?.(document, () => {
        const dlg = $("sheet-numfmt-dialog");
        if (dlg && (dlg.open === true || dlg.hasAttribute?.("open"))) closeDialog("sheet-numfmt-dialog");
      });
    }

    // `pane` is the tab shown first: `numfmt`, `align` or `border` (PD-207).
    function openNumfmtDialog(pane = "numfmt") {
      ensureControls();
      session += 1;
      sampleToken += 1;
      applying = false;
      styleMode = null;
      anchor = format.anchorCell();
      loadFields(anchor.code);
      note("sheet-numfmt-status", "");
      void refreshSample();
      look?.open(pane, { sample: false });
      openDialog("sheet-numfmt-dialog");
      look?.refreshFontSample?.();
      if (pane === "numfmt") $("sheet-numfmt-code")?.focus?.();
    }

    // Style-dedicated format dialog (PD-476): edits a draft cell style without mutating any worksheet cell or undo stack.
    function openForStyle(initialStyle, onCommit, pane = "numfmt") {
      ensureControls();
      session += 1;
      sampleToken += 1;
      applying = false;
      const base = { ...(initialStyle || {}) };
      styleMode = { base, onCommit };
      anchor = { code: base.numFmt || "", raw: SAMPLE_NUMBER };
      loadFields(anchor.code);
      note("sheet-numfmt-status", "");
      void refreshSample();
      look?.openForStyle?.(base, pane, { sample: false });
      openDialog("sheet-numfmt-dialog");
      look?.refreshFontSample?.();
      if (pane === "numfmt") $("sheet-numfmt-code")?.focus?.();
      return true;
    }

    async function applyDialog() {
      if (applying) return;
      const run = session;
      const stale = () => run !== session || document.getElementById("sheet-numfmt-dialog")?.open === false;
      applying = true;
      try {
        if (look?.validate && !look.validate()) return;
        const code = N.isDefaultFormat(val("sheet-numfmt-code")) ? "" : val("sheet-numfmt-code");
        if (styleMode) {
          const { base, onCommit } = styleMode;
          if (code) {
            if (N.codeWithinBounds(code)) await D.preview(code, ["0"]);
            if (stale()) return;
            if (!N.codeWithinBounds(code) || D.isBad(code)) {
              sampleToken += 1;
              note("sheet-numfmt-status", "서식 코드가 한도를 넘음");
              return;
            }
          }
          const nextStyle = look?.collectStyle ? look.collectStyle(base) : { ...base };
          if (code) nextStyle.numFmt = code;
          else delete nextStyle.numFmt;
          styleMode = null;
          closeDialog("sheet-numfmt-dialog");
          onCommit?.(nextStyle);
          return;
        }
        // Another pane changed and the code did not: only that pane is written.
        const lookOnly = Boolean(look?.dirty()) && code === (N.isDefaultFormat(anchor.code) ? "" : anchor.code);
        if (!lookOnly && code) {
          if (N.codeWithinBounds(code)) await D.preview(code, ["0"]);
          if (stale()) return;
          if (!N.codeWithinBounds(code) || D.isBad(code)) {
            sampleToken += 1;
            note("sheet-numfmt-status", "서식 코드가 한도를 넘음");
            return;
          }
        }
        if (look?.dirty()) {
          const lookRes = await look.apply();
          if (stale()) return;
          if (typeof lookRes === "string") {
            note("sheet-numfmt-status", lookRes);
            return;
          }
        }
        if (!lookOnly) {
          if (stale()) return;
          const result = await format.formatNumbers((cells) => cells.map(() => code), "셀 서식");
          if (stale()) return;
          if (result?.refused) {
            note("sheet-numfmt-status", "서식 코드는 시트마다 " + N.MAX_CODES + "개까지");
            return;
          }
        }
        closeDialog("sheet-numfmt-dialog");
      } finally {
        if (run === session) applying = false;
      }
    }

    bindActions();
    return { openNumfmtDialog, openForStyle, run };
  }

  host.__CONSORSOFFICE_CREATE_SHEET_NUMFMT_UI__ = createSheetNumfmtUi;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
