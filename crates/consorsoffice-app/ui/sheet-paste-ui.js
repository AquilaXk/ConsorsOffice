(function (host) {
  "use strict";

  // The 선택하여 붙여넣기 dialog and 붙여넣기 옵션 gallery of the sheet window (PD-206, PD-487, PD-579):
  // the part of the copied cells to paste (모두, 값, 서식, 수식, 열 너비), 행/열 바꿈 and 내용 있는 셀만 붙여넣기.
  // Menu items carry `data-sheet-paste="special|all|formulas|values|formats|transpose|widths"`.
  const QUICK_MODES = Object.freeze({
    all: { mode: "all", transpose: false },
    formulas: { mode: "formulas", transpose: false },
    values: { mode: "values", transpose: false },
    formats: { mode: "formats", transpose: false },
    widths: { mode: "widths", transpose: false },
    transpose: { mode: "all", transpose: true },
  });

  function createSheetPasteUi(deps) {
    const { document, clip, getRange, commitIfEditing, kit } = deps;
    const { $, val, checked, setChecked, setSelect, openDialog, closeDialog } = kit;
    let ready = false;

    function syncKindRadios(value) {
      for (const radio of document.querySelectorAll("#sheet-paste-dialog [data-paste-kind]")) {
        radio.checked = radio.value === value;
      }
    }

    async function apply() {
      const options = {
        mode: val("sheet-paste-kind-select") || "all",
        transpose: checked("sheet-paste-transpose"),
        skipBlank: checked("sheet-paste-skip-blank"),
      };
      closeDialog("sheet-paste-dialog");
      await clip.pasteSpecial(getRange(), options).catch(() => {});
    }

    async function pasteQuick(kind) {
      const spec = QUICK_MODES[kind];
      if (!spec) return false;
      commitIfEditing();
      await clip.pasteSpecial(getRange(), spec).catch(() => {});
      return true;
    }

    function open() {
      if (!ready) {
        ready = true;
        $("btn-sheet-paste-apply")?.addEventListener("click", () => void apply());
        for (const radio of document.querySelectorAll("#sheet-paste-dialog [data-paste-kind]")) {
          radio.addEventListener("change", () => {
            if (!radio.checked) return;
            const select = $("sheet-paste-kind-select");
            if (select) select.value = radio.value;
          });
        }
      }
      commitIfEditing();
      setSelect("sheet-paste-kind-select", "all");
      syncKindRadios("all");
      setChecked("sheet-paste-transpose", false);
      setChecked("sheet-paste-skip-blank", false);
      openDialog("sheet-paste-dialog");
    }

    for (const el of document.querySelectorAll("[data-sheet-paste]")) {
      el.addEventListener("click", (ev) => {
        ev.stopPropagation?.();
        host.__CONSORSOFFICE_CLOSE_MENUS__?.(document);
        if (el.getAttribute("aria-disabled") === "true") return;
        const kind = el.dataset.sheetPaste;
        if (kind === "special") open();
        else void pasteQuick(kind);
      });
    }

    const api = { open, pasteQuick, QUICK_MODES };
    host.__CONSORSOFFICE_SHEET_PASTE_UI__ = api;
    return api;
  }

  host.__CONSORSOFFICE_CREATE_SHEET_PASTE_UI__ = createSheetPasteUi;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
