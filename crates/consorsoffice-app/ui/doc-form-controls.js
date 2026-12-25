(function (host) {
  "use strict";

  // Interactive WordprocessingML inline form controls (`w:ffData`: checkbox, dropdown, text input; PD-426).
  const MAX_OPTIONS = 64;
  const MAX_FIELD_LEN = 1024;
  const KINDS = new Set(["checkbox", "dropdown", "text"]);
  const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;
  const UTF8_ENCODER = typeof TextEncoder === "function" ? new TextEncoder() : null;
  const utf8Bytes = (text) => (UTF8_ENCODER ? UTF8_ENCODER.encode(text).length : String(text).length * 3);

  const elSpec = (tag, attrs, data, children) => ({ t: "el", tag, attrs: attrs || {}, data: data || {}, style: {}, children: children || [] });
  const textSpec = (text) => ({ t: "text", v: String(text ?? "") });

  function validFieldText(value, allowEmpty = true) {
    return typeof value === "string" && (allowEmpty || value.length > 0) && utf8Bytes(value) <= MAX_FIELD_LEN && !CONTROL_CHARS.test(value);
  }

  // Rejects corrupted control data fail-closed: wrong types, control chars, duplicate/empty options,
  // out-of-range selection, oversized fields and too many options.
  function normalizeControl(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw) || !KINDS.has(raw.kind)) return null;
    const kind = raw.kind;
    const rawName = raw.name === undefined || raw.name === null ? "" : raw.name;
    if (!validFieldText(rawName)) return null;
    if (kind === "checkbox") {
      if (raw.checked !== undefined && typeof raw.checked !== "boolean") return null;
      const label = raw.label === undefined || raw.label === null ? "" : raw.label;
      if (!validFieldText(label)) return null;
      return { kind, name: rawName, checked: raw.checked === true, label };
    }
    if (kind === "dropdown") {
      if (!Array.isArray(raw.options) || raw.options.length === 0 || raw.options.length > MAX_OPTIONS) return null;
      const options = [];
      const seen = new Set();
      for (const option of raw.options) {
        if (!validFieldText(option, false) || seen.has(option)) return null;
        seen.add(option);
        options.push(option);
      }
      const selected = raw.selected === undefined ? 0 : raw.selected;
      if (typeof selected !== "number" || !Number.isInteger(selected) || selected < 0 || selected >= options.length) return null;
      return { kind, name: rawName, options, selected };
    }
    const value = raw.value === undefined || raw.value === null ? "" : raw.value;
    const defaultText = raw.defaultText === undefined || raw.defaultText === null ? "" : raw.defaultText;
    if (!validFieldText(value) || !validFieldText(defaultText)) return null;
    return { kind, name: rawName, value, defaultText };
  }

  function cleanOptions(raw) {
    const items = String(raw || "")
      .split(/[\n,|]/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (items.length === 0 || items.length > MAX_OPTIONS) return null;
    const options = [];
    const seen = new Set();
    for (const item of items) {
      if (!validFieldText(item, false) || seen.has(item)) return null;
      seen.add(item);
      options.push(item);
    }
    return options;
  }

  function renderTextForControl(ctrl) {
    if (ctrl.kind === "checkbox") {
      const mark = ctrl.checked ? "☑" : "☐";
      return ctrl.label ? mark + " " + ctrl.label : mark;
    }
    if (ctrl.kind === "dropdown") {
      const opts = Array.isArray(ctrl.options) ? ctrl.options : [];
      return opts[ctrl.selected] || "선택";
    }
    return ctrl.value || ctrl.defaultText || "입력";
  }

  function formControlSpec(run) {
    const fc = normalizeControl(run?.formControl);
    if (!fc) return null;
    const data = { eoForm: fc.kind, eoFormName: fc.name };
    const attrs = { class: "eo-form-ctrl", contenteditable: fc.kind === "text" ? "true" : "false" };
    if (fc.kind === "checkbox") {
      data.eoFormChecked = fc.checked ? "true" : "false";
      data.eoFormLabel = fc.label;
    } else if (fc.kind === "dropdown") {
      data.eoFormOptions = fc.options.join("\u001f");
      data.eoFormSelected = String(fc.selected);
    } else {
      data.eoFormDefault = fc.defaultText;
    }
    return elSpec("span", attrs, data, [textSpec(renderTextForControl(fc))]);
  }

  function readControlFromNode(node) {
    const ds = node?.dataset;
    if (!ds || !KINDS.has(ds.eoForm)) return null;
    const kind = ds.eoForm;
    const rawName = ds.eoFormName === undefined ? "" : ds.eoFormName;
    if (kind === "checkbox") {
      const rawChecked = ds.eoFormChecked;
      if (rawChecked !== undefined && rawChecked !== "true" && rawChecked !== "false") return null;
      const rawLabel = ds.eoFormLabel === undefined ? "" : ds.eoFormLabel;
      return normalizeControl({ kind, name: rawName, checked: rawChecked === "true", label: rawLabel });
    }
    if (kind === "dropdown") {
      const rawOptions = ds.eoFormOptions;
      if (typeof rawOptions !== "string" || rawOptions === "") return null;
      const rawSelected = ds.eoFormSelected;
      if (rawSelected !== undefined && (typeof rawSelected !== "string" || !/^(?:0|[1-9]\d*)$/.test(rawSelected))) return null;
      const selected = rawSelected === undefined ? 0 : Number(rawSelected);
      return normalizeControl({ kind, name: rawName, options: rawOptions.split("\u001f"), selected });
    }
    const rawDefault = ds.eoFormDefault === undefined ? "" : ds.eoFormDefault;
    const value = String(node.textContent ?? "");
    return normalizeControl({ kind, name: rawName, value, defaultText: rawDefault });
  }

  function formControlRun(node) {
    const fc = readControlFromNode(node);
    if (!fc) return null;
    return { text: renderTextForControl(fc), formControl: fc, _keepEmpty: true };
  }

  function applyControlToElement(el, ctrl) {
    const fc = normalizeControl(ctrl);
    if (!fc || !el?.dataset) return false;
    el.className = "eo-form-ctrl";
    el.dataset.eoForm = fc.kind;
    el.dataset.eoFormName = fc.name;
    el.setAttribute("contenteditable", fc.kind === "text" ? "true" : "false");
    delete el.dataset.eoFormChecked;
    delete el.dataset.eoFormLabel;
    delete el.dataset.eoFormOptions;
    delete el.dataset.eoFormSelected;
    delete el.dataset.eoFormDefault;
    if (fc.kind === "checkbox") {
      el.dataset.eoFormChecked = fc.checked ? "true" : "false";
      el.dataset.eoFormLabel = fc.label;
    } else if (fc.kind === "dropdown") {
      el.dataset.eoFormOptions = fc.options.join("\u001f");
      el.dataset.eoFormSelected = String(fc.selected);
    } else {
      el.dataset.eoFormDefault = fc.defaultText;
    }
    el.textContent = renderTextForControl(fc);
    return true;
  }

  let boundDialog = false;
  let boundEditor = false;
  let editingNode = null;
  let activeEnv = null;

  const FORM_KINDS = ["checkbox", "dropdown", "text"];

  function syncFieldVisibility(doc) {
    const raw = doc.getElementById("doc-form-kind")?.value || "checkbox";
    const kind = KINDS.has(raw) ? raw : "checkbox";
    for (const name of FORM_KINDS) {
      const pane = doc.getElementById("doc-form-pane-" + name);
      const tab = doc.getElementById("doc-form-tab-" + name);
      const active = name === kind;
      if (pane) pane.hidden = !active;
      if (tab) {
        tab.classList.toggle("active", active);
        tab.setAttribute("aria-selected", active ? "true" : "false");
        tab.tabIndex = active ? 0 : -1;
      }
    }
  }

  function chooseFormKind(doc, kind) {
    if (!KINDS.has(kind)) return;
    const select = doc.getElementById("doc-form-kind");
    if (!select) return;
    if (select.value !== kind) select.value = kind;
    const EventCtor = doc.defaultView?.Event || Event;
    select.dispatchEvent(new EventCtor("change", { bubbles: true }));
  }

  function insertNodeAtEditor(doc, env, node) {
    const editor = doc.getElementById("doc-editor");
    if (!editor) return;
    const range = env?.runs?.currentRange?.();
    if (range && editor.contains(range.startContainer) && typeof range.insertNode === "function") {
      range.deleteContents?.();
      range.insertNode(node);
      return;
    }
    let p = editor.querySelector("p");
    if (!p) {
      p = doc.createElement("p");
      editor.appendChild(p);
    }
    if (p.textContent) p.appendChild(doc.createTextNode(" "));
    p.appendChild(node);
  }

  function bindEditorInteractions(doc, env) {
    if (boundEditor) return;
    const editor = doc.getElementById("doc-editor");
    if (!editor) return;
    boundEditor = true;
    editor.addEventListener("click", (ev) => {
      const span = ev.target?.closest?.(".eo-form-ctrl");
      if (!span || !editor.contains(span)) return;
      const ctrl = readControlFromNode(span);
      if (!ctrl || ctrl.kind === "text") return;
      const review = host.__CONSORSOFFICE_DOC_REVIEW_PANE__;
      if (review?.isEditingBlocked?.(editor) && editor.dataset?.eoProtection !== "forms") {
        ev.preventDefault();
        review.guardEditing?.(doc, editor);
        return;
      }
      ev.preventDefault();
      const mutate = () => {
        if (ctrl.kind === "checkbox") {
          ctrl.checked = !ctrl.checked;
        } else if (ctrl.kind === "dropdown") {
          ctrl.selected = (ctrl.selected + 1) % ctrl.options.length;
        }
        return { changed: applyControlToElement(span, ctrl) };
      };
      if (typeof env?.runs?.withUndo === "function") env.runs.withUndo(mutate);
      else mutate();
    });
    editor.addEventListener("dblclick", (ev) => {
      const span = ev.target?.closest?.(".eo-form-ctrl");
      if (!span || !editor.contains(span)) return;
      ev.preventDefault();
      ev.stopPropagation();
      if (host.__CONSORSOFFICE_DOC_REVIEW_PANE__?.guardEditing?.(doc, editor)) return;
      openDialog(env, span);
    });
  }

  function bindDialogEvents(doc) {
    if (boundDialog) return;
    boundDialog = true;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(doc);
    doc.getElementById("doc-form-kind")?.addEventListener("change", () => syncFieldVisibility(doc));
    const tabs = Array.from(doc.querySelectorAll("#doc-form-dialog .dialog-tabs .dialog-tab"));
    for (const tab of tabs) {
      tab.addEventListener("click", () => chooseFormKind(doc, tab.dataset.formKind || "checkbox"));
      tab.addEventListener("keydown", (ev) => {
        if (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight" && ev.key !== "Home" && ev.key !== "End") return;
        ev.preventDefault();
        const current = Math.max(0, tabs.indexOf(tab));
        const next = ev.key === "Home" ? 0 : ev.key === "End" ? tabs.length - 1 : (current + (ev.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
        chooseFormKind(doc, tabs[next].dataset.formKind || "checkbox");
        tabs[next].focus?.();
      });
    }
    doc.getElementById("btn-doc-form-ok")?.addEventListener("click", () => {
      if (host.__CONSORSOFFICE_DOC_REVIEW_PANE__?.guardEditing?.(doc, doc.getElementById("doc-editor"))) {
        editingNode = null;
        kit.closeDialog("doc-form-dialog");
        return;
      }
      const kind = doc.getElementById("doc-form-kind")?.value || "checkbox";
      const name = String(doc.getElementById("doc-form-name")?.value || "").trim().slice(0, MAX_FIELD_LEN);
      let ctrl;
      const existing = editingNode ? readControlFromNode(editingNode) : null;
      if (kind === "checkbox") {
        ctrl = {
          kind,
          name: name || "Check1",
          checked: Boolean(doc.getElementById("doc-form-checked")?.checked),
          label: String(doc.getElementById("doc-form-label")?.value || "").trim(),
        };
      } else if (kind === "dropdown") {
        const options = cleanOptions(doc.getElementById("doc-form-options")?.value);
        if (options === null) {
          if (!String(doc.getElementById("doc-form-options")?.value || "").trim()) kit.note("doc-form-status", "목록 항목을 한 개 이상 입력하세요.");
          return;
        }
        ctrl = { kind, name: name || "Dropdown1", options, selected: 0 };
      } else {
        const defaultText = String(doc.getElementById("doc-form-default")?.value || "").trim() || "입력";
        const keptDefault = existing?.kind === "text" ? existing.defaultText : defaultText;
        ctrl = { kind: "text", name: name || "Text1", value: defaultText, defaultText: keptDefault };
      }
      const normalized = normalizeControl(ctrl);
      if (!normalized) return;
      const mutate = () => {
        if (editingNode && editingNode.parentNode) {
          return { changed: applyControlToElement(editingNode, normalized) };
        }
        const span = doc.createElement("span");
        if (!applyControlToElement(span, normalized)) return { changed: false };
        insertNodeAtEditor(doc, activeEnv, span);
        return { changed: true };
      };
      if (typeof activeEnv?.runs?.withUndo === "function") activeEnv.runs.withUndo(mutate);
      else mutate();
      editingNode = null;
      kit.closeDialog("doc-form-dialog");
      const fb = doc.getElementById("status-command-feedback");
      if (fb) fb.textContent = "양식 컨트롤 적용 완료";
    });
    doc.getElementById("btn-doc-form-delete")?.addEventListener("click", () => {
      if (host.__CONSORSOFFICE_DOC_REVIEW_PANE__?.guardEditing?.(doc, doc.getElementById("doc-editor"))) {
        editingNode = null;
        kit.closeDialog("doc-form-dialog");
        return;
      }
      if (editingNode && editingNode.parentNode) {
        const target = editingNode;
        const rm = () => {
          target.remove();
          return { changed: true };
        };
        if (typeof activeEnv?.runs?.withUndo === "function") activeEnv.runs.withUndo(rm);
        else rm();
      }
      editingNode = null;
      kit.closeDialog("doc-form-dialog");
    });
    doc.getElementById("doc-form-dialog")?.querySelectorAll("[data-dialog-close]")?.forEach((b) =>
      b.addEventListener("click", () => {
        editingNode = null;
        kit.closeDialog("doc-form-dialog");
      })
    );
  }

  function openDialog(env, targetNode) {
    const doc = env?.document;
    if (!doc) return false;
    if (host.__CONSORSOFFICE_DOC_REVIEW_PANE__?.guardEditing?.(doc, doc.getElementById("doc-editor"))) return false;
    activeEnv = env;
    bindEditorInteractions(doc, env);
    bindDialogEvents(doc);
    editingNode = targetNode || null;
    const existing = targetNode ? readControlFromNode(targetNode) : null;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(doc);
    kit.setSelect("doc-form-kind", existing?.kind || "checkbox");
    kit.setVal("doc-form-name", existing?.name || "");
    kit.setVal("doc-form-label", existing?.label ?? "동의함");
    kit.setChecked("doc-form-checked", existing?.checked === true);
    kit.setVal("doc-form-options", existing?.options ? existing.options.join(", ") : "승인, 보류, 반려");
    kit.setVal("doc-form-default", existing?.value || existing?.defaultText || "성명 입력");
    const delBtn = doc.getElementById("btn-doc-form-delete");
    if (delBtn) delBtn.hidden = !existing;
    kit.note("doc-form-status", "");
    syncFieldVisibility(doc);
    kit.openDialog("doc-form-dialog");
    doc.getElementById("btn-doc-form-ok")?.focus?.();
    return true;
  }

  host.__CONSORSOFFICE_DOC_WORD_COMMANDS__?.register?.("insert-form-control", (env) => openDialog(env, null));
  host.__CONSORSOFFICE_DOC_FORM_CONTROLS__ = {
    formControlSpec,
    formControlRun,
    readControlFromNode,
    applyControlToElement,
    normalizeControl,
    bindEditorInteractions,
    openDialog,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
