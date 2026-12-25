(function (host) {
  "use strict";

  // 필드 삽입 dialog (PD-599): the standard word processor field dialog over the fields the document model keeps
  // (`DATE`, `TIME`, `SEQ`, `REF`, `PAGEREF`). It lists categories and field names, shows the field's own properties,
  // keeps the field code editable and inserts the field as one undo step.

  const FIELD_CATEGORIES = Object.freeze([
    {
      label: "날짜 및 시간",
      fields: Object.freeze([
        { name: "Date", code: "DATE", desc: "날짜", prop: "dateFormat" },
        { name: "Time", code: "TIME", desc: "시간", prop: "timeFormat" },
      ]),
    },
    {
      label: "번호 매기기",
      fields: Object.freeze([{ name: "Seq", code: "SEQ", desc: "번호 매기기", prop: "seq" }]),
    },
    {
      label: "참조",
      fields: Object.freeze([
        { name: "Ref", code: "REF", desc: "책갈피 참조", prop: "bookmark" },
        { name: "PageRef", code: "PAGEREF", desc: "책갈피 페이지", prop: "bookmark" },
      ]),
    },
  ]);
  const FIELD_VERBS = new Set(["DATE", "TIME", "SEQ", "REF", "PAGEREF"]);
  const fieldsApi = () => host.__CONSORSOFFICE_DOC_WORD_FIELDS__;
  const datePictures = () => fieldsApi().DATE_PICTURES.slice(0, 5);
  const timePictures = () => fieldsApi().DATE_PICTURES.slice(5);
  const verbOf = (code) => String(code).trim().split(/\s+/)[0].toUpperCase();
  const fieldDefOf = (categoryIndex, nameIndex) => {
    const category = FIELD_CATEGORIES[categoryIndex] || FIELD_CATEGORIES[0];
    return category.fields[nameIndex] || category.fields[0];
  };

  function paintFieldList(document, list, items, selected, onPick) {
    if (!list) return;
    list.replaceChildren(
      ...items.map((label, index) => {
        const li = document.createElement("li");
        li.textContent = label;
        li.setAttribute("role", "option");
        li.setAttribute("aria-selected", index === selected ? "true" : "false");
        li.dataset.index = String(index);
        li.addEventListener("click", () => onPick(index));
        return li;
      })
    );
  }

  function buildFieldProps(env, def, state) {
    const document = env.document;
    const hostEl = document.getElementById("doc-fld-props");
    if (!hostEl) return;
    const row = (labelText, control) => {
      const div = document.createElement("div");
      div.className = "dialog-row";
      const label = document.createElement("label");
      label.className = "dialog-label";
      label.textContent = labelText;
      if (control.id) label.htmlFor = control.id;
      div.appendChild(label);
      div.appendChild(control);
      return div;
    };
    const select = (id, options, value) => {
      const sel = document.createElement("select");
      sel.id = id;
      sel.className = "sb-combo dialog-select";
      sel.replaceChildren(
        ...options.map(({ value: v, label }) => {
          const opt = document.createElement("option");
          opt.value = v;
          opt.textContent = label;
          return opt;
        })
      );
      sel.value = value;
      return sel;
    };
    const now = new Date();
    if (def.prop === "dateFormat" || def.prop === "timeFormat") {
      const pictures = def.prop === "dateFormat" ? datePictures() : timePictures();
      const control = select("doc-fld-format", pictures.map((picture) => ({ value: picture, label: fieldsApi().formatPicture(picture, now) })), pictures[0]);
      hostEl.replaceChildren(row(def.prop === "dateFormat" ? "날짜 형식:" : "시간 형식:", control));
    } else if (def.prop === "seq") {
      const labelInput = document.createElement("input");
      labelInput.id = "doc-fld-seq-label";
      labelInput.className = "dialog-text-input";
      labelInput.type = "text";
      labelInput.maxLength = 40;
      labelInput.value = state.seqLabel || "그림";
      const formatSel = select("doc-fld-seq-format", fieldsApi().CAPTION_NUMBER_FORMATS.map((f) => ({ value: f.field, label: f.label })), state.seqFormat || "ARABIC");
      hostEl.replaceChildren(row("레이블:", labelInput), row("번호 서식:", formatSel));
    } else if (def.prop === "bookmark") {
      const bookmarks = fieldsApi().visibleBookmarks(env.editor);
      const sel = select(
        "doc-fld-bookmark",
        bookmarks.length > 0 ? bookmarks.map((b) => ({ value: b.name, label: b.name })) : [{ value: "", label: "(책갈피 없음)" }],
        state.bookmark || bookmarks[0]?.name || ""
      );
      const check = document.createElement("input");
      check.type = "checkbox";
      check.id = "doc-fld-hyperlink";
      check.checked = state.hyperlink !== false;
      const checkLabel = document.createElement("label");
      checkLabel.className = "dialog-checkbox";
      checkLabel.appendChild(check);
      checkLabel.appendChild(document.createTextNode("하이퍼링크 만들기(H)"));
      const checkRow = document.createElement("div");
      checkRow.className = "dialog-row";
      checkRow.appendChild(checkLabel);
      hostEl.replaceChildren(row("책갈피:", sel), checkRow);
    }
    host.__CONSORSOFFICE_CUSTOM_SELECT__?.enhanceCustomSelects?.(document, hostEl);
  }

  function syncFieldCode(env, def) {
    const document = env.document;
    const codeInput = document.getElementById("doc-fld-code");
    const desc = document.getElementById("doc-fld-desc");
    if (!codeInput) return;
    let code = def.code;
    if (def.prop === "dateFormat" || def.prop === "timeFormat") {
      const picture = document.getElementById("doc-fld-format")?.value || (def.prop === "dateFormat" ? datePictures()[0] : timePictures()[0]);
      code = `${def.code} \\@ "${picture}"`;
    } else if (def.prop === "seq") {
      const label = (document.getElementById("doc-fld-seq-label")?.value || "그림").trim() || "그림";
      const format = document.getElementById("doc-fld-seq-format")?.value || "ARABIC";
      code = `SEQ ${label} \\* ${format}`;
    } else if (def.prop === "bookmark") {
      const target = document.getElementById("doc-fld-bookmark")?.value || "";
      const link = document.getElementById("doc-fld-hyperlink")?.checked ? " \\h" : "";
      code = `${def.code}${target ? " " + target : ""}${link}`;
    }
    codeInput.value = code;
    if (desc) desc.textContent = def.desc;
  }

  function openFieldDialog(env, kit) {
    const document = env.document;
    const state = { category: 0, name: 0 };
    const dialog = document.getElementById("doc-field-dialog");
    const props = document.getElementById("doc-fld-props");
    const categoryList = document.getElementById("doc-fld-category");
    const nameList = document.getElementById("doc-fld-names");
    const codeInput = document.getElementById("doc-fld-code");
    const status = document.getElementById("doc-fld-status");
    const defOf = () => fieldDefOf(state.category, state.name);
    const sync = () => syncFieldCode(env, defOf());
    const paint = () => {
      paintFieldList(document, categoryList, FIELD_CATEGORIES.map((c) => c.label), state.category, (index) => {
        state.category = index;
        state.name = 0;
        paint();
      });
      paintFieldList(document, nameList, (FIELD_CATEGORIES[state.category] || FIELD_CATEGORIES[0]).fields.map((f) => f.name), state.name, (index) => {
        state.name = index;
        paint();
      });
      buildFieldProps(env, defOf(), state);
      sync();
    };
    if (dialog) dialog._eoFieldCtx = { env, kit, state, defOf, sync, paint };
    if (dialog && dialog.dataset.eoFldBound !== "1") {
      dialog.dataset.eoFldBound = "1";
      const chooseSelected = (list) => {
        const selected = list?.querySelector('li[aria-selected="true"]');
        selected?.click();
      };
      categoryList?.addEventListener("keydown", (ev) => {
        if (ev.key !== "Enter" && ev.key !== " ") return;
        ev.preventDefault();
        chooseSelected(categoryList);
      });
      nameList?.addEventListener("keydown", (ev) => {
        if (ev.key !== "Enter" && ev.key !== " ") return;
        ev.preventDefault();
        chooseSelected(nameList);
      });
      const readPropState = () => {
        const ctx = dialog._eoFieldCtx;
        if (!ctx) return;
        const bookmark = document.getElementById("doc-fld-bookmark");
        if (bookmark) ctx.state.bookmark = bookmark.value;
        const hyperlink = document.getElementById("doc-fld-hyperlink");
        if (hyperlink) ctx.state.hyperlink = hyperlink.checked;
        const seqLabel = document.getElementById("doc-fld-seq-label");
        if (seqLabel) ctx.state.seqLabel = seqLabel.value;
        const seqFormat = document.getElementById("doc-fld-seq-format");
        if (seqFormat) ctx.state.seqFormat = seqFormat.value;
        ctx.sync();
      };
      props?.addEventListener("input", readPropState);
      props?.addEventListener("change", readPropState);
      document.getElementById("btn-doc-fld-ok")?.addEventListener("click", () => {
        const ctx = dialog._eoFieldCtx;
        if (!ctx) return;
        const code = String(codeInput?.value || "").trim();
        if (!code) {
          if (status) status.textContent = "필드 코드를 입력하세요";
          return;
        }
        const verb = verbOf(code);
        const model = host.__CONSORSOFFICE_DOC_WORD_MODEL__;
        if (verb === "REF" || verb === "PAGEREF") {
          const picked = code.split(/\s+/)[1] ?? "";
          if (!picked || picked.startsWith("\\")) {
            if (status) status.textContent = "책갈피를 먼저 선택하세요";
            return;
          }
        }
        if (!FIELD_VERBS.has(verb) || (model && !model.isFieldCode(code))) {
          if (status) status.textContent = "지원하지 않는 필드 코드입니다";
          return;
        }
        if (verb === "REF" || verb === "PAGEREF") {
          const target = code.split(/\s+/)[1] ?? "";
          const known = fieldsApi().allBookmarks(ctx.env.editor).some((b) => b.name === target);
          if (!target || (model && !model.isBookmarkName(target)) || !known) {
            if (status) status.textContent = "책갈피를 먼저 선택하세요";
            return;
          }
        }
        const field = fieldsApi().insertField(ctx.env, code, (made) => {
          fieldsApi().updateFields(ctx.env.editor);
          return made.textContent;
        });
        if (!field) {
          if (status) status.textContent = "본문에서 삽입할 위치를 먼저 선택하세요";
          return;
        }
        ctx.kit.closeDialog("doc-field-dialog");
        const feedback = ctx.env.document.getElementById("status-command-feedback");
        if (feedback) feedback.textContent = "필드 삽입 완료";
      });
    }
    if (status) status.textContent = "";
    paint();
    kit.openDialog("doc-field-dialog");
  }

  const commands = host.__CONSORSOFFICE_DOC_WORD_COMMANDS__;
  commands?.register("insert-field", (env) => {
    openFieldDialog(env, host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(env.document));
  });
  host.__CONSORSOFFICE_DOC_FIELD_DIALOG__ = { FIELD_CATEGORIES, openFieldDialog };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
