(function (host) {
  "use strict";

  // 필드 dialog (PD-599, PD-1004): three-column standard word processor field dialog over the fields the document model keeps
  // (`DATE`, `TIME`, `SEQ`, `REF`, `PAGEREF`). Column 1 filters categories with a combo (`(모두)` + categories) and lists field names;
  // column 2 shows field properties; column 3 shows field options; a checkbox preserves formatting during updates (`\* MERGEFORMAT`),
  // and the bottom-left button toggles the advanced field-code editor (`필드 코드(O)` / `코드 숨기기(H)`).

  const DATE_FIELD = Object.freeze({ name: "Date", code: "DATE", desc: "오늘 날짜를 삽입합니다.", prop: "dateFormat", syntax: 'DATE [\\@ "Date-Time-Picture"] [\\* MERGEFORMAT]' });
  const TIME_FIELD = Object.freeze({ name: "Time", code: "TIME", desc: "현재 시간을 삽입합니다.", prop: "timeFormat", syntax: 'TIME [\\@ "Date-Time-Picture"] [\\* MERGEFORMAT]' });
  const SEQ_FIELD = Object.freeze({ name: "Seq", code: "SEQ", desc: "항목에 연속 번호를 매깁니다.", prop: "seq", syntax: "SEQ Identifier [\\* Format] [\\* MERGEFORMAT]" });
  const REF_FIELD = Object.freeze({ name: "Ref", code: "REF", desc: "책갈피가 지정된 텍스트를 삽입합니다.", prop: "bookmark", syntax: "REF Bookmark [\\h] [\\p] [\\n] [\\* MERGEFORMAT]" });
  const PAGEREF_FIELD = Object.freeze({ name: "PageRef", code: "PAGEREF", desc: "책갈피가 있는 페이지 번호를 삽입합니다.", prop: "bookmark", syntax: "PAGEREF Bookmark [\\h] [\\* MERGEFORMAT]" });

  const FIELD_CATEGORIES = Object.freeze([
    {
      label: "(모두)",
      fields: Object.freeze([DATE_FIELD, PAGEREF_FIELD, REF_FIELD, SEQ_FIELD, TIME_FIELD]),
    },
    {
      label: "날짜 및 시간",
      fields: Object.freeze([DATE_FIELD, TIME_FIELD]),
    },
    {
      label: "번호 매기기",
      fields: Object.freeze([SEQ_FIELD]),
    },
    {
      label: "참조",
      fields: Object.freeze([REF_FIELD, PAGEREF_FIELD]),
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

  function makeCheckboxRow(document, id, text, checked) {
    const check = document.createElement("input");
    check.type = "checkbox";
    check.id = id;
    check.checked = checked;
    const label = document.createElement("label");
    label.className = "dialog-checkbox";
    label.appendChild(check);
    label.appendChild(document.createTextNode(text));
    const row = document.createElement("div");
    row.className = "doc-fld-opt-row";
    row.appendChild(label);
    return row;
  }

  function buildFieldProps(env, def, state) {
    const document = env.document;
    const propsEl = document.getElementById("doc-fld-props");
    const optsEl = document.getElementById("doc-fld-options");
    if (!propsEl) return;
    const stackedField = (labelText, control) => {
      const box = document.createElement("div");
      box.className = "doc-fld-stack";
      const label = document.createElement("label");
      label.className = "dialog-label doc-fld-label";
      label.textContent = labelText;
      if (control.id) label.htmlFor = control.id;
      box.appendChild(label);
      box.appendChild(control);
      return box;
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
      const selectedPic = state[def.prop] && pictures.includes(state[def.prop]) ? state[def.prop] : pictures[0];
      const control = select("doc-fld-format", pictures.map((picture) => ({ value: picture, label: fieldsApi().formatPicture(picture, now) })), selectedPic);
      propsEl.replaceChildren(stackedField(def.prop === "dateFormat" ? "날짜 형식:" : "시간 형식:", control));
    } else if (def.prop === "seq") {
      const labelInput = document.createElement("input");
      labelInput.id = "doc-fld-seq-label";
      labelInput.className = "dialog-text-input";
      labelInput.type = "text";
      labelInput.maxLength = 40;
      labelInput.value = state.seqLabel || "그림";
      const formatSel = select("doc-fld-seq-format", fieldsApi().CAPTION_NUMBER_FORMATS.map((f) => ({ value: f.field, label: f.label })), state.seqFormat || "ARABIC");
      propsEl.replaceChildren(stackedField("레이블:", labelInput), stackedField("번호 서식:", formatSel));
    } else if (def.prop === "bookmark") {
      const bookmarks = fieldsApi().visibleBookmarks(env.editor);
      const sel = select(
        "doc-fld-bookmark",
        bookmarks.length > 0 ? bookmarks.map((b) => ({ value: b.name, label: b.name })) : [{ value: "", label: "(책갈피 없음)" }],
        state.bookmark || bookmarks[0]?.name || ""
      );
      propsEl.replaceChildren(stackedField("책갈피 이름:", sel));
    }
    if (optsEl) {
      if (def.code === "REF") {
        optsEl.replaceChildren(
          makeCheckboxRow(document, "doc-fld-hyperlink", "하이퍼링크 삽입(H)", state.hyperlink !== false),
          makeCheckboxRow(document, "doc-fld-rel-pos", "위/아래 상대 위치 삽입(P)", state.relPos === true),
          makeCheckboxRow(document, "doc-fld-para-num", "단락 번호 삽입(N)", state.paraNum === true)
        );
      } else if (def.code === "PAGEREF") {
        optsEl.replaceChildren(
          makeCheckboxRow(document, "doc-fld-hyperlink", "하이퍼링크 삽입(H)", state.hyperlink !== false)
        );
      } else {
        const empty = document.createElement("div");
        empty.className = "doc-fld-options-empty";
        empty.textContent = "이 필드에는 사용할 수 있는 필드 옵션이 없습니다.";
        optsEl.replaceChildren(empty);
      }
    }
    host.__CONSORSOFFICE_CUSTOM_SELECT__?.enhanceCustomSelects?.(document, propsEl);
  }

  function syncFieldCode(env, def, state) {
    const document = env.document;
    const codeInput = document.getElementById("doc-fld-code");
    const desc = document.getElementById("doc-fld-desc");
    const syntax = document.getElementById("doc-fld-syntax");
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
      const relPos = def.code === "REF" && document.getElementById("doc-fld-rel-pos")?.checked ? " \\p" : "";
      const paraNum = def.code === "REF" && document.getElementById("doc-fld-para-num")?.checked ? " \\n" : "";
      code = `${def.code}${target ? " " + target : ""}${link}${relPos}${paraNum}`;
    }
    const preserve = document.getElementById("doc-fld-preserve-format");
    if (preserve ? preserve.checked : state?.preserveFormat !== false) {
      code += " \\* MERGEFORMAT";
    }
    codeInput.value = code;
    if (desc) desc.textContent = def.desc;
    if (syntax) syntax.textContent = def.syntax || "";
  }

  function openFieldDialog(env, kit) {
    const document = env.document;
    const state = { category: 0, name: 0, preserveFormat: true, showCodes: false };
    const dialog = document.getElementById("doc-field-dialog");
    const props = document.getElementById("doc-fld-props");
    const options = document.getElementById("doc-fld-options");
    const categorySel = document.getElementById("doc-fld-category");
    const nameList = document.getElementById("doc-fld-names");
    const codeInput = document.getElementById("doc-fld-code");
    const preserveEl = document.getElementById("doc-fld-preserve-format");
    const codesBtn = document.getElementById("btn-doc-fld-codes");
    const normalPanes = document.getElementById("doc-fld-normal-panes");
    const codePane = document.getElementById("doc-fld-code-pane");
    const status = document.getElementById("doc-fld-status");
    const defOf = () => fieldDefOf(state.category, state.name);
    const sync = () => syncFieldCode(env, defOf(), state);
    const applyCodeMode = () => {
      const open = Boolean(state.showCodes);
      if (normalPanes) normalPanes.hidden = open;
      if (codePane) codePane.hidden = !open;
      if (codesBtn) {
        codesBtn.textContent = open ? "코드 숨기기(H)" : "필드 코드(O)";
        codesBtn.setAttribute("aria-pressed", open ? "true" : "false");
      }
    };
    const paintCategoryCombo = () => {
      if (!categorySel) return;
      categorySel.replaceChildren(
        ...FIELD_CATEGORIES.map((c, index) => {
          const opt = document.createElement("option");
          opt.value = String(index);
          opt.textContent = c.label;
          return opt;
        })
      );
      kit.setSelect("doc-fld-category", String(state.category));
    };
    const paint = () => {
      paintFieldList(document, nameList, (FIELD_CATEGORIES[state.category] || FIELD_CATEGORIES[0]).fields.map((f) => f.name), state.name, (index) => {
        state.name = index;
        paint();
      });
      buildFieldProps(env, defOf(), state);
      sync();
    };
    if (dialog) dialog._eoFieldCtx = { env, kit, state, defOf, sync, paint, applyCodeMode };
    if (dialog && dialog.dataset.eoFldBound !== "1") {
      dialog.dataset.eoFldBound = "1";
      const chooseSelected = (list) => {
        const selected = list?.querySelector('li[aria-selected="true"]');
        selected?.click();
      };
      categorySel?.addEventListener("change", () => {
        const ctx = dialog._eoFieldCtx;
        if (!ctx) return;
        const nextIdx = Number(categorySel.value);
        ctx.state.category = Number.isInteger(nextIdx) && nextIdx >= 0 && nextIdx < FIELD_CATEGORIES.length ? nextIdx : 0;
        ctx.state.name = 0;
        ctx.paint();
      });
      nameList?.addEventListener("keydown", (ev) => {
        if (ev.key !== "Enter" && ev.key !== " ") return;
        ev.preventDefault();
        chooseSelected(nameList);
      });
      const readPropState = () => {
        const ctx = dialog._eoFieldCtx;
        if (!ctx) return;
        const def = ctx.defOf();
        const fmt = document.getElementById("doc-fld-format");
        if (fmt && (def.prop === "dateFormat" || def.prop === "timeFormat")) ctx.state[def.prop] = fmt.value;
        const bookmark = document.getElementById("doc-fld-bookmark");
        if (bookmark) ctx.state.bookmark = bookmark.value;
        const hyperlink = document.getElementById("doc-fld-hyperlink");
        if (hyperlink) ctx.state.hyperlink = hyperlink.checked;
        const relPos = document.getElementById("doc-fld-rel-pos");
        if (relPos) ctx.state.relPos = relPos.checked;
        const paraNum = document.getElementById("doc-fld-para-num");
        if (paraNum) ctx.state.paraNum = paraNum.checked;
        const seqLabel = document.getElementById("doc-fld-seq-label");
        if (seqLabel) ctx.state.seqLabel = seqLabel.value;
        const seqFormat = document.getElementById("doc-fld-seq-format");
        if (seqFormat) ctx.state.seqFormat = seqFormat.value;
        const preserve = document.getElementById("doc-fld-preserve-format");
        if (preserve) ctx.state.preserveFormat = preserve.checked;
        ctx.sync();
      };
      props?.addEventListener("input", readPropState);
      props?.addEventListener("change", readPropState);
      options?.addEventListener("change", readPropState);
      preserveEl?.addEventListener("change", readPropState);
      codesBtn?.addEventListener("click", () => {
        const ctx = dialog._eoFieldCtx;
        if (!ctx) return;
        ctx.state.showCodes = !ctx.state.showCodes;
        ctx.applyCodeMode();
        if (ctx.state.showCodes) codeInput?.focus?.();
      });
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
    if (preserveEl) preserveEl.checked = true;
    paintCategoryCombo();
    applyCodeMode();
    paint();
    kit.openDialog("doc-field-dialog");
  }

  const commands = host.__CONSORSOFFICE_DOC_WORD_COMMANDS__;
  commands?.register("insert-field", (env) => {
    openFieldDialog(env, host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(env.document));
  });
  host.__CONSORSOFFICE_DOC_FIELD_DIALOG__ = { FIELD_CATEGORIES, openFieldDialog };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
