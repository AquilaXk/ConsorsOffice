(function (host) {
  "use strict";

  // 수식 > 수식 분석 > 수식 계산 (PD-454): the dialog of the formula of the selected cell. 계산 replaces the underlined part by its
  // value, 들어가기 opens the formula of a cell the underlined reference names and 나가기 gives back to the reference what
  // that formula comes to. The steps are the model of `sheet-formula-steps.js`; the engine calculates each part in a scratch
  // cell of a copy of the sheet, so the cells of the sheet are not touched and nothing is saved or undone.

  // A cell far from the data holds the part being calculated, in the copy the engine is sent.
  const SCRATCH = "XFD1000000";
  const MESSAGES = {
    noFormula: "수식이 있는 셀을 선택",
    long: "수식이 너무 길어 단계별로 계산할 수 없음",
    deep: "수식 중첩이 너무 깊어 단계별로 계산할 수 없음",
    unsupported: "이 수식은 단계별로 계산할 수 없음",
    engine: "계산하지 못했습니다",
    limit: "계산 단계가 너무 많음",
  };

  function createSheetFormulaEvalUi(deps) {
    const { document, kit, say, sheetDataStore, getActiveSheetName, getSelection, commitIfEditing, snapshotDomSheetCells, sheetStoreHelpers, grid } = deps;
    const stepsApi = host.__CONSORSOFFICE_SHEET_FORMULA_STEPS__;
    const $ = (id) => document.getElementById(id);
    let evaluation = null;
    let dialogSheet = null;
    let bound = false;
    let busy = false;

    const fold = (name) => String(name).toLowerCase();
    const sheetKey = (name) => Object.keys(sheetDataStore).find((key) => fold(key) === fold(name)) ?? null;
    const mapOf = (key) => (key === getActiveSheetName() ? snapshotDomSheetCells() : sheetDataStore[key] || {});
    const formulaOf = (map, ref) => String(map[ref]?.formula ?? "").replace(/^=/, "");

    const pickScratchRef = (map) => {
      for (let row = 1000000; row <= 1000256; row += 1) {
        const candidate = "XEU" + row;
        if (!map[candidate]) return candidate;
      }
      return "XEU1000000";
    };

    async function evaluate(text, sheet) {
      const key = sheetKey(sheet);
      if (!key) return null;
      const baseMap = mapOf(key);
      const scratchRef = pickScratchRef(baseMap);
      const copy = { ...baseMap, [scratchRef]: { value: "", formula: "=" + text } };
      const nextStore = { ...sheetDataStore, [key]: copy };
      if (sheetStoreHelpers.evaluateStatelessRaw) {
        const res = await sheetStoreHelpers.evaluateStatelessRaw(nextStore, key, [{ sheet: key, cell: scratchRef }]);
        if (!res) return null;
        const spills = Array.isArray(res.rpcRes?.spills) ? res.rpcRes.spills : [];
        const arr = spills.find((s) => s.sheet === key && s.cell === scratchRef && !s.blocked && (s.rows > 1 || s.cols > 1));
        if (arr && Array.isArray(arr.values)) {
          return { kind: "array", rows: arr.rows, cols: arr.cols, values: arr.values };
        }
        const val = res.values?.[0];
        return val === undefined || val === null ? null : String(val);
      }
      const live = await sheetStoreHelpers.evaluateLiveFormulaTargets(nextStore, key);
      const at = live ? live.formulaTargets.findIndex((target) => target.sheet === key && target.cell === scratchRef) : -1;
      if (at < 0) return null;
      const raw = sheetStoreHelpers.extractEvaluatedTargetValue(live.rpcRes, live.targetValues, live.batchValues, live.formulaTargets[at], at, live.formulaTargets.length);
      return raw === undefined || raw === null ? null : String(raw);
    }

    const cellFormula = (sheet, ref) => {
      const key = sheetKey(sheet);
      return key ? formulaOf(mapOf(key), ref) : "";
    };

    function renderTreeNodes(nodes) {
      return nodes.map((nd) => {
        if (nd.t === "text") return document.createTextNode(nd.v);
        const el = document.createElement(nd.t === "u" ? "u" : "em");
        el.replaceChildren(...renderTreeNodes(nd.c || []));
        return el;
      });
    }

    function render() {
      if (!evaluation) return;
      const view = evaluation.view();
      $("sheet-evalformula-ref").textContent = view.reference;
      const box = $("sheet-evalformula-box");
      if (Array.isArray(view.tree)) {
        box.replaceChildren(...renderTreeNodes(view.tree));
      } else {
        const underlined = document.createElement("u");
        underlined.textContent = view.mark;
        box.replaceChildren(document.createTextNode(view.before), underlined, document.createTextNode(view.after));
      }
      $("btn-sheet-evalformula-step").textContent = view.finished ? "다시 시작" : "계산";
      $("btn-sheet-evalformula-in").disabled = busy || !view.canStepIn;
      $("btn-sheet-evalformula-out").disabled = busy || !view.nested;
      $("btn-sheet-evalformula-step").disabled = busy;
    }

    // Closes the dialog and forgets its evaluation: a sheet or module switch must not carry the old formula to another sheet.
    function dismiss() {
      const dialog = $("sheet-evalformula-dialog");
      if (dialog && (dialog.open === true || dialog.hasAttribute?.("open"))) kit.closeDialog("sheet-evalformula-dialog");
      evaluation = null;
      dialogSheet = null;
    }

    // Runs one request of a button; a refusal of the engine or of a limit is shown under the formula.
    async function request(work) {
      if (!evaluation || dialogSheet !== getActiveSheetName()) {
        if (evaluation) dismiss();
        return false;
      }
      if (busy) return false;
      busy = true;
      render();
      kit.note("sheet-evalformula-status", "");
      let answer = null;
      try {
        answer = await work();
      } finally {
        busy = false;
      }
      if (answer?.limit) kit.note("sheet-evalformula-status", MESSAGES.limit);
      else if (answer?.failed) kit.note("sheet-evalformula-status", MESSAGES.engine);
      else if (answer?.error) kit.note("sheet-evalformula-status", MESSAGES[answer.error] ?? "");
      render();
      return Boolean(answer?.ok);
    }

    function restart() {
      if (!evaluation || dialogSheet !== getActiveSheetName()) {
        if (evaluation) dismiss();
        return;
      }
      const answer = evaluation.start();
      if (answer.error) kit.note("sheet-evalformula-status", MESSAGES[answer.error]);
      render();
    }

    function bind() {
      $("btn-sheet-evalformula-step")?.addEventListener("click", () => {
        if (evaluation.view().finished) restart();
        else void request(() => evaluation.evaluateNext());
      });
      $("btn-sheet-evalformula-in")?.addEventListener("click", () => void request(async () => evaluation.stepIn()));
      $("btn-sheet-evalformula-out")?.addEventListener("click", () => void request(() => evaluation.stepOut()));
      $("sheet-evalformula-dialog")?.addEventListener("close", () => {
        evaluation = null;
        dialogSheet = null;
      });
      return true;
    }

    function open() {
      commitIfEditing();
      const sel = getSelection();
      const ref = grid.refOf(sel.ar, sel.ac);
      const sheet = getActiveSheetName();
      const formula = formulaOf(snapshotDomSheetCells(), ref);
      if (!formula) {
        say(MESSAGES.noFormula);
        return false;
      }
      bound ||= bind();
      const next = stepsApi.createEvaluation({ formula, sheet, ref, evaluate, cellFormula });
      const started = next.start();
      if (started.error) {
        say(MESSAGES[started.error]);
        return false;
      }
      evaluation = next;
      dialogSheet = sheet;
      kit.note("sheet-evalformula-status", "");
      render();
      kit.openDialog("sheet-evalformula-dialog");
      return true;
    }

    return { open, onSheetSwitch: dismiss, onLeaveModule: dismiss, actions: { "formula-eval": () => Promise.resolve(open()) } };
  }

  host.__CONSORSOFFICE_CREATE_SHEET_FORMULA_EVAL_UI__ = createSheetFormulaEvalUi;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
