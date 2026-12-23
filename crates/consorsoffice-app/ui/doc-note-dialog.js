(function (host) {
  "use strict";

  // 각주 및 미주 대화상자 (PD-587): reference `PONoteNumberFormatSettingWindowController` geometry,
  // 각주·미주 radio, 번호 서식 10종, 시작 번호, 번호 매기기 3종, 취소·삽입·적용 buttons.
  function createDocNoteDialog(deps) {
    const { document, N, getEditor, activeRange, runMutation, insertNote, guard, setFeedback } = deps;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__?.(document) || null;
    let savedRange = null;
    const byId = (id) => document.getElementById(id);
    const dialog = () => byId("doc-note-dialog");
    const kindOf = (value) => (value === "endnote" ? "endnote" : "footnote");

    function setField(id, value) {
      const el = byId(id);
      if (id === "doc-note-start") {
        if (kit?.setVal) kit.setVal(id, value);
        else if (el) el.value = value;
      } else if (kit?.setSelect) {
        kit.setSelect(id, value);
      } else if (el) {
        el.value = value;
        host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(el);
      }
    }

    function readSettings() {
      const dlg = dialog();
      const checked = Array.from(dlg?.querySelectorAll('input[name="doc-note-kind"]') || []).find((radio) => radio.checked)?.value;
      const rawStart = Number(byId("doc-note-start")?.value);
      return {
        kind: kindOf(checked),
        format: byId("doc-note-format")?.value || "decimal",
        numbering: byId("doc-note-numbering")?.value || "continuous",
        start: Number.isInteger(rawStart) && rawStart >= 1 && rawStart <= 9999 ? rawStart : 1,
      };
    }

    function sync(kind) {
      const target = kindOf(kind);
      const settings = N.noteSettings(getEditor(), target);
      const dlg = dialog();
      if (!dlg) return;
      for (const radio of dlg.querySelectorAll('input[name="doc-note-kind"]')) radio.checked = radio.value === target;
      setField("doc-note-format", settings.format);
      setField("doc-note-numbering", settings.numbering);
      setField("doc-note-start", String(settings.start));
    }

    function bind() {
      const dlg = dialog();
      if (!dlg || dlg.dataset.eoNoteBound === "true") return;
      dlg.dataset.eoNoteBound = "true";
      for (const radio of dlg.querySelectorAll('input[name="doc-note-kind"]')) {
        radio.addEventListener("change", () => { if (radio.checked) sync(radio.value); });
      }
      byId("btn-doc-note-insert")?.addEventListener("click", () => apply(true));
      byId("btn-doc-note-apply")?.addEventListener("click", () => apply(false));
    }

    function close() {
      if (kit?.closeDialog) kit.closeDialog("doc-note-dialog");
      else dialog()?.close?.();
    }

    function apply(insert) {
      const { kind, format, start, numbering } = readSettings();
      if (insert) {
        const range = savedRange;
        savedRange = null;
        close();
        insertNote(kind, undefined, { range, settings: { format, start, numbering } });
        return { changed: true };
      }
      const root = getEditor();
      const res = root
        ? runMutation((r) => {
          N.writeNoteSettings(r, kind, { format, start, numbering });
          N.syncNotesDom(r);
          return { changed: true };
        }, {})
        : { changed: false };
      if (res.changed) setFeedback?.(kind === "endnote" ? "미주 서식 적용" : "각주 서식 적용");
      close();
      return res;
    }

    function open(kind) {
      if (guard?.()) return { changed: false };
      const dlg = host.__CONSORSOFFICE_DIALOG_LAZY__?.hydrateDialog?.("doc-note-dialog", document) || dialog();
      if (!getEditor() || !dlg) return { changed: false };
      savedRange = activeRange();
      bind();
      sync(kind);
      if (kit?.openDialog) kit.openDialog("doc-note-dialog");
      else if (typeof dlg.showModal === "function" && !dlg.open) dlg.showModal();
      else dlg.setAttribute("open", "");
      return { changed: false };
    }

    return { open };
  }

  host.__CONSORSOFFICE_CREATE_DOC_NOTE_DIALOG__ = createDocNoteDialog;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
