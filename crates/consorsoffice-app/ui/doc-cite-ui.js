(function (host) {
  "use strict";

  // The dialogs of the citations (PD-457, PD-560): 인용 삽입 (the sources of the document to cite, and 새 원본 추가…), 원본 만들기 (the form of one
  // source; the fields follow the source type), 원본 관리자 (the current list and the master list, copying a source to the current
  // list, search, sort, 새로 만들기, 편집 and 삭제), 새 자리 표시자 추가 (a name for a citation whose source is made later) and 인용
  // 편집 (쪽 번호 and the hides of 저자·연도·제목). The list and the writing of the citations are `doc-cite.js`; the checks of a source
  // are `doc-cite-model.js` (the engine's bounds), so a form that passes is a list the save accepts. Reuse (구현 원칙): (2) the
  // dialog kit of the sheet rule dialogs and the lists of the bookmark dialog's look; (3) the form is plain DOM work.
  //
  // The master list is the user's own list in local storage (`consorsoffice.doc-cite.master-list.v1`, `{ sources }`); the current
  // list is the document's (`eoWordMeta.bibliography`, saved in the document). A source made in either list is kept in both, a
  // source edited in one list is edited in the other with the same tag, a copy goes from the master list to the current list, and
  // 삭제 removes a source from the list shown only (the master list never takes a source of a document with it).

  const M = () => host.__CONSORSOFFICE_DOC_CITE_MODEL__;
  const C = () => host.__CONSORSOFFICE_DOC_CITE__;
  const MASTER_KEY = "consorsoffice.doc-cite.master-list.v1";
  const BIB_PRESET_KEY = "consorsoffice.doc-cite.bib-preset.v1";
  const MSG_NO_PLACE = "본문에서 삽입할 위치를 먼저 선택하세요";
  const MSG_TAG = "태그 이름은 글자·숫자·밑줄·하이픈 40자 이하여야 합니다";
  const MSG_TAG_TAKEN = "이미 있는 태그 이름입니다";
  const MSG_EMPTY = "저자나 제목을 입력하세요";
  const MSG_LONG = "항목은 512자 이하여야 합니다";
  const MSG_NAME_LONG = "이름은 128자 이하여야 합니다";
  const MSG_AUTHORS = "저자는 20명까지 넣을 수 있습니다";
  const MSG_FULL = "원본은 500개까지 넣을 수 있습니다";
  const MSG_NAME = "자리 표시자 이름은 글자·숫자·밑줄·하이픈 40자 이하여야 합니다";
  const MSG_NAME_EMPTY = "자리 표시자 이름을 입력하세요";
  const MSG_NAME_TAKEN = "이미 있는 자리 표시자 이름입니다";
  const MSG_PAGE = "쪽 번호는 숫자·영문·하이픈 16자 이하여야 합니다";
  const MSG_PICK_COPY = "복사할 원본을 선택하세요";
  const MSG_IN_CURRENT = "이미 현재 목록에 있는 태그 이름입니다";
  const MSG_IN_MASTER = "이미 마스터 목록에 있는 태그 이름입니다";
  const MSG_COPIED = "현재 목록에 복사했습니다";
  const MSG_COPIED_MASTER = "마스터 목록에 복사했습니다";
  const MSG_FIELD_GONE = "편집할 인용을 찾을 수 없습니다";
  const LIST_LABELS = { master: "마스터 목록", current: "현재 목록" };

  let sessionMaster = [];
  let sessionBibPreset = "bibliography";
  const listModels = new WeakMap();

  // The list boxes are focusable and follow the selection with the arrow keys, Home and End. The selected option is
  // pointed at with `aria-activedescendant` so a repaint keeps the focus on the list (PD-572).
  function paintList(document, id, items, selected, onPick) {
    const list = document.getElementById(id);
    const selectedIndex = items.findIndex((item) => item.value === selected);
    list.setAttribute("tabindex", "0");
    if (selectedIndex >= 0 && items.length > 0) list.setAttribute("aria-activedescendant", id + "-opt-" + selectedIndex);
    else list.removeAttribute("aria-activedescendant");
    list.replaceChildren(
      ...items.map((item, index) => {
        const li = document.createElement("li");
        li.id = id + "-opt-" + index;
        li.textContent = item.label;
        li.setAttribute("role", "option");
        li.setAttribute("aria-selected", item.value === selected ? "true" : "false");
        if (item.cited) {
          li.dataset.cited = "true";
          li.title = "문서에서 인용됨";
        }
        li.addEventListener("click", () => {
          onPick(item.value);
          list.focus?.();
        });
        return li;
      })
    );
    listModels.set(list, { values: items.map((item) => item.value), onPick });
  }

  const replaceOrAdd = (sources, from, source) => {
    const index = from === null || from === undefined ? -1 : sources.findIndex((s) => s.tag === from);
    return index >= 0 ? sources.map((s, i) => (i === index ? source : s)) : [...sources, source];
  };

  // `state` is what the dialogs share: the window (`env`), the list shown and the tag picked in it, the search and sort of
  // the lists, the source the form edits (`null`: a new one), the list the form was opened from and what to do with the tag
  // once the source is saved.
  function install(env0) {
    const document = env0.document;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
    const byId = (id) => document.getElementById(id);
    const state = {
      env: env0, list: "current", picked: "", sort: "author", query: "",
      editing: null, editingList: "current", afterSave: null, place: null, field: null, values: {},
    };
    const listOf = () => C().listOf(state.env.editor);
    const sourceOfPicked = () => activeSources().find((s) => s.tag === state.picked) ?? null;

    function focusIn(id, selector) {
      const dialog = byId(id);
      const target = dialog?.querySelector?.(selector);
      target?.focus?.();
    }

    function bindListKeys(id, onEnter) {
      const list = byId(id);
      if (!list) return;
      list.addEventListener("keydown", (ev) => {
        if (ev.altKey || ev.ctrlKey || ev.metaKey || ev.isComposing) return;
        const model = listModels.get(list);
        if (!model || model.values.length === 0) return;
        if (ev.key === "Enter") {
          ev.preventDefault?.();
          onEnter();
          return;
        }
        const current = model.values.indexOf(state.picked);
        let next = null;
        if (ev.key === "ArrowDown") next = current < 0 ? 0 : Math.min(model.values.length - 1, current + 1);
        else if (ev.key === "ArrowUp") next = current < 0 ? model.values.length - 1 : Math.max(0, current - 1);
        else if (ev.key === "Home") next = 0;
        else if (ev.key === "End") next = model.values.length - 1;
        if (next === null) return;
        ev.preventDefault?.();
        model.onPick(model.values[next]);
      });
    }

    function bindTabKeys(id, which) {
      const tab = byId(id);
      if (!tab) return;
      tab.addEventListener("keydown", (ev) => {
        if (ev.altKey || ev.ctrlKey || ev.metaKey || ev.isComposing) return;
        let next = null;
        if (ev.key === "ArrowLeft" || ev.key === "ArrowRight") next = which === "master" ? "current" : "master";
        else if (ev.key === "Home") next = "master";
        else if (ev.key === "End") next = "current";
        if (!next) return;
        ev.preventDefault?.();
        showList(next);
        byId(next === "master" ? "doc-sources-tab-master" : "doc-sources-tab-current")?.focus?.();
      });
    }

    function masterSources() {
      try {
        const storage = host.localStorage;
        const stored = storage?.getItem(MASTER_KEY);
        if (stored !== null && stored !== undefined) {
          const parsed = JSON.parse(stored);
          const raw = Array.isArray(parsed?.sources) ? parsed.sources : parsed;
          return M().clean({ style: M().DEFAULT_STYLE, sources: Array.isArray(raw) ? raw : [] })?.sources ?? [];
        }
      } catch {
        // Blocked storage falls back to session memory.
      }
      return sessionMaster;
    }

    function storeMaster(sources) {
      const clean = M().clean({ style: M().DEFAULT_STYLE, sources })?.sources ?? [];
      sessionMaster = clean;
      try {
        host.localStorage?.setItem(MASTER_KEY, JSON.stringify({ sources: clean }));
      } catch {
        // Blocked storage keeps the list for this session.
      }
      return clean;
    }

    const activeSources = () => (state.list === "master" ? masterSources() : listOf().sources);

    function paintCiteList() {
      const items = M().sortSources(listOf().sources, "author").map((s) => ({ label: M().labelOf(s), value: s.tag }));
      paintList(document, "doc-cite-list", items, state.picked, (tag) => {
        state.picked = tag;
        paintCiteList();
      });
    }

    // The list shown (마스터 목록 or 현재 목록) with the search and the sort key of the 원본 관리자.
    function paintAdmin() {
      const cited = state.list === "current" ? (C().citedTagSet?.(state.env.editor) ?? new Set()) : new Set();
      const shown = M().listSources(activeSources(), { sort: state.sort, query: state.query });
      paintList(document, "doc-sources-list", shown.map((s) => ({ label: M().labelOf(s), value: s.tag, cited: cited.has(s.tag) })), state.picked, (tag) => {
        state.picked = tag;
        paintAdmin();
      });
      const list = byId("doc-sources-list");
      if (list) list.setAttribute("aria-label", LIST_LABELS[state.list]);
      for (const [id, which] of [["doc-sources-tab-master", "master"], ["doc-sources-tab-current", "current"]]) {
        const tab = byId(id);
        if (!tab) continue;
        const on = state.list === which;
        tab.classList.toggle("active", on);
        tab.setAttribute("aria-selected", on ? "true" : "false");
        tab.tabIndex = on ? 0 : -1;
      }
      const copy = byId("btn-doc-sources-copy");
      if (copy) copy.disabled = !sourceOfPicked();
      paintCiteList();
    }

    function showList(which) {
      if (which !== "master" && which !== "current") return;
      if (state.list !== which) {
        state.list = which;
        state.picked = "";
        kit.note("doc-sources-status", "");
      }
      paintAdmin();
    }

    // ---- 원본 만들기

    // A typed value with each run of white space (a pasted tab or line break) as one space: the engine refuses control characters.
    const typed = (id) => kit.val(id).replaceAll(/\s+/g, " ").trim();
    const allFieldNames = () => Object.keys(M().FIELD_LABELS);

    // Reads the inputs on screen into the form's values so a change of type or of 모든 참고 문헌 필드 표시 keeps what was typed.
    function collectFields() {
      for (const name of allFieldNames()) {
        const input = byId("doc-src-f-" + name);
        if (input) state.values[name] = input.value;
      }
      return state.values;
    }

    // The fields the form shows for a type (or every field with 모든 참고 문헌 필드 표시), the values already typed kept.
    function paintFields() {
      const names = kit.checked("doc-src-show-all") ? allFieldNames() : M().typeOf(kit.val("doc-src-type")).fields;
      const rows = names.map((name) => {
        const row = document.createElement("div");
        row.className = "dialog-row";
        const label = document.createElement("label");
        label.className = "dialog-label";
        label.htmlFor = "doc-src-f-" + name;
        label.textContent = M().FIELD_LABELS[name];
        const input = document.createElement("input");
        Object.assign(input, { id: "doc-src-f-" + name, className: "dialog-text-input", type: "text", value: state.values[name] ?? "" });
        input.setAttribute("autocomplete", "off");
        row.appendChild(label);
        row.appendChild(input);
        return row;
      });
      byId("doc-src-fields").replaceChildren(...rows);
    }

    function openForm(source) {
      state.editing = source;
      state.values = { ...(source?.fields ?? {}) };
      byId("doc-src-type").replaceChildren(...M().TYPES.map((t) => Object.assign(document.createElement("option"), { value: t.id, textContent: t.label })));
      kit.setSelect("doc-src-type", source?.type ?? "Book");
      kit.setVal("doc-src-authors", source ? M().authorsToText(source) : "");
      kit.setVal("doc-src-tag", source?.tag ?? "");
      kit.setChecked("doc-src-show-all", false);
      paintFields();
      kit.note("doc-src-status", "");
      kit.openDialog("doc-source-dialog");
      focusIn("doc-source-dialog", "#doc-src-authors");
    }

    // The source of the form as the model keeps it, or `{ error }` (the message keeps the form open).
    function sourceOfForm(current, master) {
      const fields = Object.fromEntries(
        Object.entries(collectFields())
          .map(([name, value]) => [name, String(value ?? "").replaceAll(/\s+/g, " ").trim()])
          .filter(([, value]) => value)
      );
      const authorText = typed("doc-src-authors");
      const authorEntries = authorText.split(/[;；]/).map((entry) => entry.trim()).filter(Boolean);
      if (authorEntries.length > M().MAX_AUTHORS) return { error: MSG_AUTHORS };
      const authors = M().authorsFromText(authorText);
      if (!fields.Title && authors.length === 0) return { error: MSG_EMPTY };
      if (Object.values(fields).some((v) => Array.from(v).length > M().MAX_FIELD_CHARS)) return { error: MSG_LONG };
      if (authors.length > 0) {
        for (const entry of authorEntries) {
          const person = M().personFromText(entry);
          if ([person.last, person.first, person.middle].some((part) => Array.from(part).length > M().MAX_NAME_CHARS || /\p{Cc}/u.test(part))) {
            return { error: MSG_NAME_LONG };
          }
        }
      }
      const editingTag = state.editing?.tag ?? null;
      const others = new Set([...current.sources, ...master].filter((s) => s.tag !== editingTag).map((s) => s.tag));
      const draft = { tag: "", type: kit.val("doc-src-type"), authors, fields };
      if (authors.length === 0 && authorText) draft.corporate = authorText;
      draft.tag = typed("doc-src-tag") || M().makeTag(draft, others);
      if (!M().isTag(draft.tag)) return { error: MSG_TAG };
      if (others.has(draft.tag)) return { error: MSG_TAG_TAKEN };
      if (!state.editing && (current.sources.length >= M().MAX_SOURCES || master.length >= M().MAX_SOURCES)) return { error: MSG_FULL };
      const source = M().cleanSource(draft);
      if (!source || (draft.corporate && source.corporate !== draft.corporate)) return { error: MSG_LONG };
      return { source };
    }

    function saveForm() {
      const list = listOf();
      const master = masterSources();
      const { source, error } = sourceOfForm(list, master);
      if (error) return kit.note("doc-src-status", error);
      const editing = state.editing;
      const from = editing?.tag ?? null;
      const inCurrent = editing ? list.sources.some((s) => s.tag === from) : false;
      const editsCurrent = !editing || state.editingList === "current" || inCurrent;
      const nextCurrent = !editing
        ? [...list.sources, source]
        : editsCurrent ? replaceOrAdd(list.sources, from, source) : list.sources;
      const nextMaster = !editing || master.some((s) => s.tag === from) ? replaceOrAdd(master, from, source) : master;
      const rename = editing && editsCurrent && from !== source.tag ? { from, to: source.tag } : null;
      storeMaster(nextMaster);
      // 편집 from 마스터 목록 while 현재 목록 has the same tag: both lists follow it.
      if (editsCurrent) {
        state.env.runs.withUndo(() => {
          C().storeAndRefresh(state.env.editor, { ...list, sources: nextCurrent }, rename);
          return { changed: true };
        });
      }
      state.picked = source.tag;
      state.editing = null;
      state.editingList = "current";
      kit.closeDialog("doc-source-dialog");
      const done = state.afterSave;
      state.afterSave = null;
      done?.(source.tag);
      paintAdmin();
    }

    function removePicked() {
      const source = sourceOfPicked();
      if (!source) return;
      if (state.list === "master") {
        storeMaster(masterSources().filter((s) => s.tag !== source.tag));
      } else {
        const list = listOf();
        state.env.runs.withUndo(() => {
          C().storeAndRefresh(state.env.editor, { ...list, sources: list.sources.filter((s) => s.tag !== source.tag) }, null);
          return { changed: true };
        });
      }
      state.picked = "";
      paintAdmin();
    }

    function copyPicked() {
      const source = sourceOfPicked();
      if (!source) return kit.note("doc-sources-status", MSG_PICK_COPY);
      const copy = M().cleanSource(source);
      if (!copy) return;
      if (state.list === "master") {
        const list = listOf();
        if (list.sources.some((s) => s.tag === copy.tag)) return kit.note("doc-sources-status", MSG_IN_CURRENT);
        if (list.sources.length >= M().MAX_SOURCES) return kit.note("doc-sources-status", MSG_FULL);
        state.env.runs.withUndo(() => {
          C().storeAndRefresh(state.env.editor, { ...list, sources: [...list.sources, copy] }, null);
          return { changed: true };
        });
        state.list = "current";
        state.picked = copy.tag;
        paintAdmin();
        kit.note("doc-sources-status", MSG_COPIED);
        return;
      }
      const master = masterSources();
      if (master.some((s) => s.tag === copy.tag)) return kit.note("doc-sources-status", MSG_IN_MASTER);
      if (master.length >= M().MAX_SOURCES) return kit.note("doc-sources-status", MSG_FULL);
      storeMaster([...master, copy]);
      state.list = "master";
      state.picked = copy.tag;
      paintAdmin();
      kit.note("doc-sources-status", MSG_COPIED_MASTER);
    }

    // ---- 참고 문헌 갤러리 (PD-1120)

    function loadBibPreset() {
      try {
        const saved = host.localStorage?.getItem(BIB_PRESET_KEY);
        if (M().BIBLIOGRAPHY_GALLERY.some((g) => g.id === saved)) return saved;
      } catch { /* fallback to session */ }
      return sessionBibPreset;
    }

    function saveBibPreset(id) {
      sessionBibPreset = id;
      try { host.localStorage?.setItem(BIB_PRESET_KEY, id); } catch { /* noop */ }
    }

    function paintBibGallery(selectedId) {
      const grid = byId("doc-bib-gallery");
      if (!grid) return;
      const items = M().BIBLIOGRAPHY_GALLERY;
      const activeId = items.some((g) => g.id === selectedId) ? selectedId : items[0].id;
      state.bibPreset = activeId;
      grid.replaceChildren(
        ...items.map((item) => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "doc-bib-card";
          btn.dataset.bibPreset = item.id;
          btn.setAttribute("role", "radio");
          btn.setAttribute("aria-checked", item.id === activeId ? "true" : "false");
          btn.tabIndex = item.id === activeId ? 0 : -1;
          const head = document.createElement("span");
          head.className = "doc-bib-card-title";
          head.textContent = item.label;
          const sample = document.createElement("span");
          sample.className = "doc-bib-card-sample";
          sample.textContent = item.sdt ? "콘텐츠 컨트롤 · " + item.title : "제목 없이 필드만 삽입";
          btn.appendChild(head);
          btn.appendChild(sample);
          btn.addEventListener("click", () => {
            paintBibGallery(item.id);
            btn.focus?.();
          });
          return btn;
        })
      );
    }

    function openBibGallery(e) {
      state.env = e;
      const range = e.runs.currentRange();
      state.place = range?.cloneRange?.() ?? range ?? null;
      paintBibGallery(loadBibPreset());
      kit.note("doc-bib-status", "");
      kit.openDialog("doc-bib-dialog");
      focusIn("doc-bib-dialog", '.doc-bib-card[aria-checked="true"]');
    }

    function commitBibGallery() {
      const preset = M().BIBLIOGRAPHY_GALLERY.find((g) => g.id === state.bibPreset) ?? M().BIBLIOGRAPHY_GALLERY[0];
      const result = C().insertBibliography(state.env, { title: preset.title, sdt: preset.sdt, range: state.place });
      if (result.error) return kit.note("doc-bib-status", result.error);
      saveBibPreset(preset.id);
      kit.closeDialog("doc-bib-dialog");
      const fb = state.env.document.getElementById("status-command-feedback");
      if (fb) fb.textContent = (preset.title || "참고 문헌") + " " + result.count + "항목";
    }

    // ---- 새 자리 표시자 추가

    function openPlaceholderDialog(place) {
      // The place is kept: a closed dialog can leave the caret elsewhere.
      state.place = place;
      kit.setVal("doc-placeholder-name", "");
      kit.note("doc-placeholder-status", "");
      kit.openDialog("doc-placeholder-dialog");
      focusIn("doc-placeholder-dialog", "#doc-placeholder-name");
    }

    function openPlaceholder(e) {
      state.env = e;
      const range = e.runs.currentRange();
      if (!e.editor.contains(range?.endContainer ?? null)) {
        const feedback = e.document.getElementById("status-command-feedback");
        if (feedback) feedback.textContent = MSG_NO_PLACE;
        return;
      }
      openPlaceholderDialog(range.cloneRange?.() ?? range);
    }

    function savePlaceholder() {
      const name = kit.val("doc-placeholder-name").replaceAll(/\s+/g, " ").trim();
      if (!name) return kit.note("doc-placeholder-status", MSG_NAME_EMPTY);
      if (!M().isTag(name)) return kit.note("doc-placeholder-status", MSG_NAME);
      if ([...listOf().sources, ...masterSources()].some((s) => s.tag === name)) return kit.note("doc-placeholder-status", MSG_NAME_TAKEN);
      if (!C().insertCitation(state.env, name, state.place)) return kit.note("doc-placeholder-status", MSG_NO_PLACE);
      kit.closeDialog("doc-placeholder-dialog");
    }

    // ---- 인용 편집

    function openEdit(field, env = null) {
      if (env) state.env = env;
      const editor = state.env?.editor;
      if (!field || !editor?.contains?.(field) || !field.dataset?.eoFieldCode?.startsWith("CITATION")) return false;
      const edit = C().editOf(field);
      state.field = field;
      kit.setVal("doc-cite-edit-page", edit.page ?? "");
      kit.setChecked("doc-cite-edit-author", edit.hideAuthor);
      kit.setChecked("doc-cite-edit-year", edit.hideYear);
      kit.setChecked("doc-cite-edit-title", edit.hideTitle);
      kit.note("doc-cite-edit-status", "");
      kit.openDialog("doc-cite-edit-dialog");
      focusIn("doc-cite-edit-dialog", "#doc-cite-edit-page");
      return true;
    }

    function saveEdit() {
      const field = state.field;
      if (!field || !state.env.editor.contains(field)) return kit.note("doc-cite-edit-status", MSG_FIELD_GONE);
      const page = kit.val("doc-cite-edit-page").trim();
      if (page && !M().isPage(page)) return kit.note("doc-cite-edit-status", MSG_PAGE);
      const edit = {
        page,
        hideAuthor: kit.checked("doc-cite-edit-author"),
        hideYear: kit.checked("doc-cite-edit-year"),
        hideTitle: kit.checked("doc-cite-edit-title"),
      };
      if (!C().editCitation(state.env, field, edit)) return kit.note("doc-cite-edit-status", MSG_FIELD_GONE);
      state.field = null;
      kit.closeDialog("doc-cite-edit-dialog");
    }

    // ---- the buttons and the commands

    const on = (id, handler) => byId(id)?.addEventListener("click", handler);
    on("btn-doc-src-ok", saveForm);
    byId("doc-src-type")?.addEventListener("change", () => {
      collectFields();
      paintFields();
    });
    byId("doc-src-show-all")?.addEventListener("change", () => {
      collectFields();
      paintFields();
    });
    on("btn-doc-cite-placeholder", () => {
      const place = state.place;
      if (!state.env?.editor?.contains?.(place?.endContainer ?? null)) return kit.note("doc-cite-status", MSG_NO_PLACE);
      kit.closeDialog("doc-cite-dialog");
      openPlaceholderDialog(place);
    });
    on("btn-doc-cite-new", () => {
      state.editingList = "current";
      state.afterSave = (tag) => C().insertCitation(state.env, tag, state.place);
      kit.closeDialog("doc-cite-dialog");
      openForm(null);
    });
    on("btn-doc-cite-ok", () => {
      if (!sourceOfPicked()) return kit.note("doc-cite-status", "삽입할 원본을 선택하세요");
      if (C().insertCitation(state.env, state.picked, state.place)) kit.closeDialog("doc-cite-dialog");
    });
    on("btn-doc-sources-new", () => {
      state.editingList = state.list;
      state.afterSave = null;
      openForm(null);
    });
    on("btn-doc-sources-edit", () => {
      const source = sourceOfPicked();
      if (!source) return kit.note("doc-sources-status", "편집할 원본을 선택하세요");
      state.editingList = state.list;
      state.afterSave = null;
      openForm(source);
    });
    on("btn-doc-sources-delete", removePicked);
    on("btn-doc-sources-copy", copyPicked);
    on("btn-doc-bib-ok", commitBibGallery);
    byId("doc-bib-gallery")?.addEventListener("keydown", (ev) => {
      if (ev.altKey || ev.ctrlKey || ev.metaKey || ev.isComposing) return;
      const items = M().BIBLIOGRAPHY_GALLERY;
      const cur = Math.max(0, items.findIndex((g) => g.id === state.bibPreset));
      let next = null;
      if (ev.key === "ArrowDown" || ev.key === "ArrowRight") next = (cur + 1) % items.length;
      else if (ev.key === "ArrowUp" || ev.key === "ArrowLeft") next = (cur - 1 + items.length) % items.length;
      else if (ev.key === "Home") next = 0;
      else if (ev.key === "End") next = items.length - 1;
      else if (ev.key === "Enter") {
        ev.preventDefault?.();
        commitBibGallery();
        return;
      }
      if (next === null) return;
      ev.preventDefault?.();
      paintBibGallery(items[next].id);
      focusIn("doc-bib-dialog", `.doc-bib-card[data-bib-preset="${items[next].id}"]`);
    });
    byId("doc-sources-tab-master")?.addEventListener("click", () => showList("master"));
    byId("doc-sources-tab-current")?.addEventListener("click", () => showList("current"));
    bindTabKeys("doc-sources-tab-master", "master");
    bindTabKeys("doc-sources-tab-current", "current");
    bindListKeys("doc-cite-list", () => byId("btn-doc-cite-ok")?.click?.());
    bindListKeys("doc-sources-list", () => byId("btn-doc-sources-edit")?.click?.());
    byId("doc-sources-search")?.addEventListener("input", () => {
      state.query = kit.val("doc-sources-search");
      paintAdmin();
    });
    byId("doc-sources-sort")?.addEventListener("change", () => {
      state.sort = kit.val("doc-sources-sort");
      paintAdmin();
    });
    on("btn-doc-placeholder-ok", savePlaceholder);
    on("btn-doc-cite-edit-ok", saveEdit);

    const commands = host.__CONSORSOFFICE_DOC_WORD_COMMANDS__;
    commands.register("insert-citation", (e) => {
      state.env = e;
      state.picked = "";
      const range = e.runs.currentRange();
      if (!e.editor.contains(range?.endContainer ?? null)) {
        const feedback = e.document.getElementById("status-command-feedback");
        if (feedback) feedback.textContent = MSG_NO_PLACE;
        return;
      }
      // The place is kept: a closed dialog can leave the caret elsewhere (in a real window it goes back to the start of the text).
      state.place = range.cloneRange?.() ?? range;
      paintCiteList();
      kit.note("doc-cite-status", "");
      kit.openDialog("doc-cite-dialog");
      focusIn("doc-cite-dialog", "#doc-cite-list");
    });
    commands.register("cite-manage", (e) => {
      state.env = e;
      state.list = "current";
      state.picked = "";
      state.sort = "author";
      state.query = "";
      kit.setVal("doc-sources-search", "");
      kit.setVal("doc-sources-sort", "author");
      paintAdmin();
      kit.note("doc-sources-status", "");
      kit.openDialog("doc-sources-dialog");
      focusIn("doc-sources-dialog", "#doc-sources-list");
    });
    commands.register("cite-placeholder", openPlaceholder);
    commands.register("bibliography-gallery", openBibGallery);
    commands.register("citation-edit", (e) => {
      state.env = e;
      const range = e.runs.currentRange();
      const node = range?.startContainer;
      const el = node?.nodeType === 1 ? node : node?.parentElement;
      const field = el?.closest?.("[data-eo-field-code]") ?? e.editor.querySelector("[data-eo-field-code^='CITATION']");
      if (!field || !openEdit(field, e)) {
        const fb = e.document.getElementById("status-command-feedback");
        if (fb) fb.textContent = "편집할 인용을 선택하세요";
      }
    });

    // The citation list and the 관리자 list show their sources and nothing when empty (the rule list's "규칙 없음" is not
    // theirs); the sort key of the 관리자 is the list of `doc-cite-model.js`.
    return { setEnv: (env) => { state.env = env; }, openEdit };
  }

  // The citation field clicked in the editor shows the `인용 편집` button beside it (the reference app's citation options); the
  // button and the context menu of the field both open the 인용 편집 dialog. The editor and the button exist before the first
  // command, so the listeners are bound once the scripts are in place.
  function bindCitationButton() {
    const doc = host.document;
    const button = doc?.getElementById?.("doc-cite-edit-fab");
    const editor = doc?.getElementById?.("doc-editor");
    if (!doc || !button || !editor) return;
    let field = null;
    const hide = () => {
      button.hidden = true;
      field = null;
    };
    const place = (target) => {
      const rect = target.getBoundingClientRect?.() ?? { left: 0, top: 0, bottom: 0, right: 0 };
      const viewWidth = doc.defaultView?.innerWidth || rect.right || 0;
      const viewHeight = doc.defaultView?.innerHeight || rect.bottom || 0;
      const width = button.offsetWidth || 72;
      const height = button.offsetHeight || 28;
      const left = Math.max(4, Math.min(rect.left ?? 0, Math.max(4, viewWidth - width - 4)));
      const below = (rect.bottom ?? 0) + 4;
      const top = below + height <= viewHeight ? below : Math.max(4, (rect.top ?? 0) - height - 4);
      button.style.left = left + "px";
      button.style.top = top + "px";
      button.hidden = false;
    };
    const openFor = (target) => {
      const env = { document: doc, editor, module: "DOC", runs: host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__ ?? host.__CONSORSOFFICE_DOC_RUNS__ };
      if (!C()?.editCitation) return;
      ensure(env).openEdit(target, env);
    };
    editor.addEventListener("click", (ev) => {
      const target = ev.target?.closest?.(C()?.CITATION_SELECTOR ?? "");
      if (target && editor.contains(target)) {
        field = target;
        place(target);
      } else if (!button.contains(ev.target)) {
        hide();
      }
    });
    button.addEventListener("mousedown", (ev) => ev.preventDefault?.());
    button.addEventListener("click", (ev) => {
      ev.preventDefault?.();
      ev.stopPropagation?.();
      const target = field;
      hide();
      if (target && editor.contains(target)) openFor(target);
    });
    doc.addEventListener("click", (ev) => {
      if (button.hidden || button.contains(ev.target)) return;
      if (ev.target?.closest?.(C()?.CITATION_SELECTOR ?? "")) return;
      hide();
    });
    doc.addEventListener("scroll", hide, true);
    doc.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") hide();
    });
    doc.defaultView?.addEventListener?.("resize", hide);
  }

  let installed = null;
  function ensure(env) {
    if (installed) {
      if (env) installed.setEnv(env);
      return installed;
    }
    installed = install(env);
    return installed;
  }

  // The bibliography content control bar (`#doc-bib-sdt-bar`, PD-1120): clicking a bibliography block shows its
  // built-in content control header and `인용 및 참고 문헌 업데이트` action.
  function bindBibliographyBar() {
    const doc = host.document;
    const bar = doc?.getElementById?.("doc-bib-sdt-bar");
    const label = doc?.getElementById?.("doc-bib-sdt-title");
    const updateBtn = doc?.getElementById?.("btn-doc-bib-sdt-update");
    const editor = doc?.getElementById?.("doc-editor");
    if (!doc || !bar || !updateBtn || !editor) return;
    let activeNav = null;
    const hide = () => {
      bar.hidden = true;
      activeNav?.classList?.remove?.("is-sdt-active");
      activeNav = null;
    };
    const showFor = (nav) => {
      if (activeNav && activeNav !== nav) activeNav.classList?.remove?.("is-sdt-active");
      activeNav = nav;
      nav.classList?.add?.("is-sdt-active");
      const prev = nav.previousElementSibling;
      const title = nav.dataset?.eoBibTitle || (prev?.tagName === "H1" ? prev.textContent.trim() : "") || "참고 문헌";
      if (label) label.textContent = title;
      const rect = nav.getBoundingClientRect?.() ?? { left: 0, top: 0 };
      const barH = bar.offsetHeight || 26;
      const left = Math.max(4, rect.left ?? 0);
      const top = Math.max(4, (rect.top ?? 0) - barH - 2);
      bar.style.left = left + "px";
      bar.style.top = top + "px";
      bar.hidden = false;
    };
    editor.addEventListener("click", (ev) => {
      const nav = ev.target?.closest?.(C()?.BIBLIOGRAPHY_SELECTOR ?? "");
      if (nav && editor.contains(nav)) showFor(nav);
      else if (!bar.contains(ev.target)) hide();
    });
    updateBtn.addEventListener("mousedown", (ev) => ev.preventDefault?.());
    updateBtn.addEventListener("click", (ev) => {
      ev.preventDefault?.();
      ev.stopPropagation?.();
      const runs = host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__ ?? host.__CONSORSOFFICE_DOC_RUNS__;
      let result = null;
      runs?.withUndo?.(() => {
        result = C()?.refresh?.(editor) ?? { blocks: 0 };
        return { changed: result.blocks > 0 };
      });
      const fb = doc.getElementById("status-command-feedback");
      if (fb) fb.textContent = result?.blocks ? "참고 문헌 " + result.blocks + "개 업데이트 완료" : "업데이트할 참고 문헌이 없습니다";
      hide();
    });
    doc.addEventListener("click", (ev) => {
      if (bar.hidden || bar.contains(ev.target)) return;
      if (ev.target?.closest?.(C()?.BIBLIOGRAPHY_SELECTOR ?? "")) return;
      hide();
    });
    doc.addEventListener("scroll", hide, true);
    doc.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") hide();
    });
    doc.defaultView?.addEventListener?.("resize", hide);
  }

  bindCitationButton();
  bindBibliographyBar();

  host.__CONSORSOFFICE_DOC_CITE_UI__ = {
    install: (env) => { ensure(env); },
    openEdit: (field, env) => {
      const editor = env?.editor ?? host.document?.getElementById?.("doc-editor");
      const target = env ?? {
        document: host.document, editor, module: "DOC",
        runs: host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__ ?? host.__CONSORSOFFICE_DOC_RUNS__,
      };
      return ensure(target).openEdit(field, target);
    },
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
