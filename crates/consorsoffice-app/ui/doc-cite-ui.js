(function (host) {
  "use strict";

  // The dialogs of the citations (PD-457, PD-560, PD-1120): 인용 삽입 (2-line source list + 새 원본 추가 / 새 자리 표시자 추가),
  // 원본 만들기 / 원본 편집 (원본 유형 17종, 회사 저자, 모든 참고 문헌 필드 표시 + 추천 필드 표시), 원본 관리자 (마스터 목록 ↔ 현재 목록
  // dual listboxes, 복사/삭제/편집/새로 만들기, 인용·자리 표시자 표시, 미리 보기), 자리 표시자 이름, 인용 편집 (추가/숨기기) and
  // 참고 문헌 갤러리 (기본 제공 3종 썸네일 카드 + 참고 문헌 삽입 + 내장 콘텐츠 컨트롤 바).

  const M = () => host.__CONSORSOFFICE_DOC_CITE_MODEL__;
  const C = () => host.__CONSORSOFFICE_DOC_CITE__;
  const FMT = () => host.__CONSORSOFFICE_DOC_CITE_FORMAT__;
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

  const BIB_THUMB_SAMPLES = Object.freeze([
    "김민수 (2023). 문서 작성과 인용. 서울출판사.",
    "이서연 (2024). 참고 문헌 형식 연구. 한빛미디어.",
    "박지훈 (2025). 학술 논문 편집 안내. 정보문화사.",
  ]);

  let sessionMaster = [];
  let sessionBibPreset = "bibliography";
  const listModels = new WeakMap();

  function mountIcon(document, el, iconName) {
    if (!el) return;
    const icons = host.__CONSORSOFFICE_ICONS__;
    if (!icons?.createIcon) return;
    const name = iconName || el.dataset?.icon;
    if (!name) return;
    if (el.dataset.mountedIcon === name && el.querySelector("svg")) return;
    el.replaceChildren(icons.createIcon(document, name));
    el.dataset.mountedIcon = name;
  }

  function mountIconsIn(document, root) {
    if (!root?.querySelectorAll) return;
    for (const el of root.querySelectorAll("[data-icon]")) mountIcon(document, el, el.dataset.icon);
  }

  function appendEntryNodes(document, container, text) {
    const segs = FMT()?.entrySegments?.(text);
    if (!segs) {
      container.textContent = text;
      return;
    }
    container.replaceChildren(
      ...segs.map(({ text: part, italic }) => {
        if (!italic) return document.createTextNode(part);
        const el = document.createElement("i");
        el.textContent = part;
        return el;
      })
    );
  }

  // Generic accessible listbox renderer keeping keyboard focus on the list via `aria-activedescendant`.
  function paintList(document, id, items, selected, onPick, renderRow) {
    const list = document.getElementById(id);
    if (!list) return;
    const selectedIndex = items.findIndex((item) => item.value === selected);
    list.setAttribute("tabindex", "0");
    if (selectedIndex >= 0 && items.length > 0) list.setAttribute("aria-activedescendant", id + "-opt-" + selectedIndex);
    else list.removeAttribute("aria-activedescendant");
    list.replaceChildren(
      ...items.map((item, index) => {
        const li = document.createElement("li");
        li.id = id + "-opt-" + index;
        li.setAttribute("role", "option");
        li.setAttribute("aria-selected", item.value === selected ? "true" : "false");
        if (renderRow) renderRow(li, item);
        else li.textContent = item.label;
        li.addEventListener("click", () => {
          onPick(item.value, item);
          list.focus?.();
        });
        return li;
      })
    );
    listModels.set(list, { items, values: items.map((item) => item.value), onPick });
  }

  const replaceOrAdd = (sources, from, source) => {
    const index = from === null || from === undefined ? -1 : sources.findIndex((s) => s.tag === from);
    return index >= 0 ? sources.map((s, i) => (i === index ? source : s)) : [...sources, source];
  };

  function install(env0) {
    const document = env0.document;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
    const byId = (id) => document.getElementById(id);
    const state = {
      env: env0, list: "current", picked: "", pickedPlaceholder: false, sort: "author", query: "",
      editing: null, editingList: "current", afterSave: null, place: null, field: null, values: {}, bibPreset: "bibliography",
    };
    const listOf = () => C().listOf(state.env.editor);

    function focusIn(id, selector) {
      const dialog = byId(id);
      const target = dialog?.querySelector?.(selector);
      target?.focus?.();
    }

    function bindListKeys(id, onEnter, selectedFor) {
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
        const activeVal = selectedFor ? selectedFor() : state.picked;
        const current = model.values.indexOf(activeVal);
        let next = null;
        if (ev.key === "ArrowDown") next = current < 0 ? 0 : Math.min(model.values.length - 1, current + 1);
        else if (ev.key === "ArrowUp") next = current < 0 ? model.values.length - 1 : Math.max(0, current - 1);
        else if (ev.key === "Home") next = 0;
        else if (ev.key === "End") next = model.values.length - 1;
        if (next === null) return;
        ev.preventDefault?.();
        model.onPick(model.values[next], model.items[next]);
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
    const sourceOfPicked = () => (state.pickedPlaceholder ? null : activeSources().find((s) => s.tag === state.picked) ?? null);

    // ---- 인용 삽입 (2-line entries matching reference capture)

    function paintCiteList() {
      const items = M().sortSources(listOf().sources, "author").map((s) => ({
        value: s.tag,
        author: M().authorsToText(s) || s.fields?.Title || s.tag,
        sub: [s.fields?.Title, s.fields?.Year ? `(${s.fields.Year})` : ""].filter(Boolean).join(", "),
      }));
      paintList(
        document,
        "doc-cite-list",
        items,
        state.picked,
        (tag) => {
          state.picked = tag;
          state.pickedPlaceholder = false;
          paintCiteList();
        },
        (li, item) => {
          const a = document.createElement("span");
          a.className = "doc-cite-author";
          a.textContent = item.author;
          li.appendChild(a);
          if (item.sub && item.sub !== item.author) {
            const sub = document.createElement("span");
            sub.className = "doc-cite-sub";
            sub.textContent = item.sub;
            li.appendChild(sub);
          }
          li.addEventListener("dblclick", () => {
            state.picked = item.value;
            byId("btn-doc-cite-ok")?.click?.();
          });
        }
      );
    }

    // ---- 원본 관리자 (side-by-side 마스터 목록 | actions | 현재 목록 + 미리 보기)

    function paintAdminPreview() {
      const style = listOf().style || M().DEFAULT_STYLE;
      const head = byId("doc-sources-preview-title");
      if (head) head.textContent = `미리 보기 (${style})`;
      const citeEl = byId("doc-sources-preview-cite");
      const bibEl = byId("doc-sources-preview-bib");
      if (!citeEl || !bibEl) return;
      if (state.pickedPlaceholder && state.picked) {
        citeEl.textContent = `(${state.picked})`;
        bibEl.textContent = "";
        return;
      }
      const source = sourceOfPicked();
      if (!source || !FMT()) {
        citeEl.textContent = "";
        bibEl.textContent = "";
        return;
      }
      citeEl.textContent = FMT().citation(source, style, 1);
      appendEntryNodes(document, bibEl, FMT().entry(source, style, 1));
    }

    function paintAdmin() {
      const master = M().listSources(masterSources(), { sort: state.sort, query: state.query });
      const current = M().listSources(listOf().sources, { sort: state.sort, query: state.query });
      const cited = C().citedTagSet?.(state.env.editor) ?? new Set();
      const needle = String(state.query ?? "").trim().toLowerCase();
      const placeholders = (C().placeholderTags?.(state.env.editor) ?? [])
        .filter((tag) => !needle || tag.toLowerCase().includes(needle))
        .map((tag) => ({ label: tag, value: tag, placeholder: true, cited: false }));

      const masterItems = master.map((s) => ({ label: M().labelOf(s), value: s.tag, cited: false, placeholder: false }));
      const currentItems = [
        ...placeholders,
        ...current.map((s) => ({ label: M().labelOf(s), value: s.tag, cited: cited.has(s.tag), placeholder: false })),
      ];

      const renderSourceRow = (li, item, showMarks) => {
        if (showMarks) {
          const mark = document.createElement("span");
          mark.className = "doc-sources-mark";
          mark.setAttribute("aria-hidden", "true");
          if (item.placeholder) {
            li.dataset.placeholder = "true";
            li.title = "자리 표시자 원본";
            mountIcon(document, mark, "cite-placeholder");
          } else if (item.cited) {
            li.dataset.cited = "true";
            li.title = "인용된 원본";
            mountIcon(document, mark, "cite-check");
          }
          li.appendChild(mark);
        }
        const txt = document.createElement("span");
        txt.className = "doc-sources-item-text";
        txt.textContent = item.label;
        li.appendChild(txt);
      };

      paintList(
        document,
        "doc-sources-master-list",
        masterItems,
        state.list === "master" ? state.picked : "",
        (tag) => {
          state.list = "master";
          state.picked = tag;
          state.pickedPlaceholder = false;
          kit.note("doc-sources-status", "");
          paintAdmin();
        },
        (li, item) => renderSourceRow(li, item, false)
      );

      paintList(
        document,
        "doc-sources-current-list",
        currentItems,
        state.list === "current" ? state.picked : "",
        (tag, item) => {
          state.list = "current";
          state.picked = tag;
          state.pickedPlaceholder = Boolean(item?.placeholder);
          kit.note("doc-sources-status", "");
          paintAdmin();
        },
        (li, item) => renderSourceRow(li, item, true)
      );

      const pickedSource = sourceOfPicked();
      const canCopy = Boolean(pickedSource);
      const canDelete = Boolean(pickedSource);
      const canEdit = Boolean(pickedSource || (state.pickedPlaceholder && state.picked));

      const copyBtn = byId("btn-doc-sources-copy");
      const copyIcon = byId("doc-sources-copy-icon");
      const delBtn = byId("btn-doc-sources-delete");
      const editBtn = byId("btn-doc-sources-edit");
      if (copyBtn) copyBtn.disabled = !canCopy;
      if (copyIcon) mountIcon(document, copyIcon, state.list === "current" ? "arrow-left" : "arrow-right");
      if (delBtn) delBtn.disabled = !canDelete;
      if (editBtn) editBtn.disabled = !canEdit;

      paintAdminPreview();
      paintCiteList();
    }

    // ---- 원본 만들기 / 원본 편집

    const typed = (id) => kit.val(id).replaceAll(/\s+/g, " ").trim();
    const allFieldNames = () => Object.keys(M().FIELD_LABELS);

    function collectFields() {
      for (const name of allFieldNames()) {
        const input = byId("doc-src-f-" + name);
        if (input) state.values[name] = input.value;
      }
      return state.values;
    }

    function syncCorpState() {
      const corpOn = kit.checked("doc-src-corp-on");
      const authorsEl = byId("doc-src-authors");
      const corpEl = byId("doc-src-corp");
      if (authorsEl) authorsEl.disabled = corpOn;
      if (corpEl) corpEl.disabled = !corpOn;
    }

    function paintFields() {
      const showAll = kit.checked("doc-src-show-all");
      const rec = new Set(M().typeOf(kit.val("doc-src-type")).fields);
      const names = showAll ? allFieldNames() : M().typeOf(kit.val("doc-src-type")).fields;
      const recLegend = byId("doc-src-rec-legend");
      if (recLegend) recLegend.hidden = !showAll;
      const rows = names.map((name) => {
        const row = document.createElement("div");
        row.className = "dialog-row";
        const label = document.createElement("label");
        label.className = "dialog-label";
        label.htmlFor = "doc-src-f-" + name;
        if (showAll && rec.has(name)) {
          const star = document.createElement("span");
          star.className = "doc-src-rec-mark";
          star.setAttribute("aria-hidden", "true");
          star.textContent = "*";
          label.appendChild(star);
        }
        label.appendChild(document.createTextNode(M().FIELD_LABELS[name]));
        const input = document.createElement("input");
        Object.assign(input, { id: "doc-src-f-" + name, className: "dialog-text-input", type: "text", value: state.values[name] ?? "" });
        if (name === "Title") input.dataset.widthToken = "xl";
        input.setAttribute("autocomplete", "off");
        row.appendChild(label);
        row.appendChild(input);
        return row;
      });
      byId("doc-src-fields").replaceChildren(...rows);
    }

    function openForm(source, prefillTag = "") {
      state.editing = source;
      state.values = { ...(source?.fields ?? {}) };
      const titleEl = byId("doc-src-title");
      if (titleEl) titleEl.textContent = source ? "원본 편집" : "원본 만들기";
      const legendEl = byId("doc-src-fields-legend");
      if (legendEl) legendEl.textContent = `${listOf().style || M().DEFAULT_STYLE}의 참고 문헌 필드`;
      byId("doc-src-type").replaceChildren(...M().TYPES.map((t) => Object.assign(document.createElement("option"), { value: t.id, textContent: t.label })));
      kit.setSelect("doc-src-type", source?.type ?? "Book");
      const hasCorp = Boolean(source?.corporate);
      kit.setChecked("doc-src-corp-on", hasCorp);
      kit.setVal("doc-src-corp", hasCorp ? source.corporate : "");
      kit.setVal("doc-src-authors", source && !hasCorp ? M().authorsToText(source) : "");
      syncCorpState();
      kit.setVal("doc-src-tag", source?.tag ?? prefillTag ?? "");
      kit.setChecked("doc-src-show-all", false);
      paintFields();
      kit.note("doc-src-status", "");
      kit.openDialog("doc-source-dialog");
      focusIn("doc-source-dialog", hasCorp ? "#doc-src-corp" : "#doc-src-authors");
    }

    function sourceOfForm(current, master) {
      const fields = Object.fromEntries(
        Object.entries(collectFields())
          .map(([name, value]) => [name, String(value ?? "").replaceAll(/\s+/g, " ").trim()])
          .filter(([, value]) => value)
      );
      const corpOn = kit.checked("doc-src-corp-on");
      const corpText = corpOn ? typed("doc-src-corp") : "";
      const authorText = corpOn ? "" : typed("doc-src-authors");
      const authorEntries = authorText ? authorText.split(/[;；]/).map((entry) => entry.trim()).filter(Boolean) : [];
      if (authorEntries.length > M().MAX_AUTHORS) return { error: MSG_AUTHORS };
      const authors = corpOn ? [] : M().authorsFromText(authorText);
      if (!fields.Title && authors.length === 0 && !corpText) return { error: MSG_EMPTY };
      if (Object.values(fields).some((v) => Array.from(v).length > M().MAX_FIELD_CHARS)) return { error: MSG_LONG };
      if (corpText && Array.from(corpText).length > M().MAX_FIELD_CHARS) return { error: MSG_LONG };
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
      if (corpText) draft.corporate = corpText;
      else if (authors.length === 0 && authorText) draft.corporate = authorText;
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
      if (editsCurrent) {
        state.env.runs.withUndo(() => {
          C().storeAndRefresh(state.env.editor, { ...list, sources: nextCurrent }, rename);
          return { changed: true };
        });
      }
      state.picked = source.tag;
      state.pickedPlaceholder = false;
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
      state.pickedPlaceholder = false;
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
        state.pickedPlaceholder = false;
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
      state.pickedPlaceholder = false;
      paintAdmin();
      kit.note("doc-sources-status", MSG_COPIED_MASTER);
    }

    // ---- 참고 문헌 갤러리 (PD-1120 real-capture 1:1: 기본 제공 3종 썸네일 카드 + 참고 문헌 삽입)

    const builtinBibItems = () => M().BIBLIOGRAPHY_GALLERY.filter((g) => g.sdt);

    function loadBibPreset() {
      try {
        const saved = host.localStorage?.getItem(BIB_PRESET_KEY);
        if (builtinBibItems().some((g) => g.id === saved)) return saved;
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
      const items = builtinBibItems();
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
          btn.appendChild(head);

          const thumb = document.createElement("span");
          thumb.className = "doc-bib-thumb";
          thumb.setAttribute("aria-hidden", "true");
          const thumbHead = document.createElement("span");
          thumbHead.className = "doc-bib-thumb-head";
          thumbHead.textContent = item.title;
          thumb.appendChild(thumbHead);
          for (const sampleText of BIB_THUMB_SAMPLES) {
            const line = document.createElement("span");
            line.className = "doc-bib-thumb-line";
            line.textContent = sampleText;
            thumb.appendChild(line);
          }
          btn.appendChild(thumb);

          btn.addEventListener("click", () => {
            paintBibGallery(item.id);
            btn.focus?.();
          });
          btn.addEventListener("dblclick", () => {
            paintBibGallery(item.id);
            commitBibGallery();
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
      mountIconsIn(document, byId("doc-bib-dialog"));
      focusIn("doc-bib-dialog", '.doc-bib-card[aria-checked="true"]');
    }

    function commitBibPreset(preset) {
      const result = C().insertBibliography(state.env, { title: preset.title, sdt: preset.sdt, range: state.place });
      if (result.error) return kit.note("doc-bib-status", result.error);
      if (preset.sdt) saveBibPreset(preset.id);
      kit.closeDialog("doc-bib-dialog");
      const fb = state.env.document.getElementById("status-command-feedback");
      if (fb) fb.textContent = (preset.title || "참고 문헌") + " " + result.count + "항목";
    }

    function commitBibGallery() {
      const items = builtinBibItems();
      const preset = items.find((g) => g.id === state.bibPreset) ?? items[0];
      commitBibPreset(preset);
    }

    // ---- 자리 표시자 이름

    function openPlaceholderDialog(place) {
      state.place = place;
      const taken = new Set([
        ...listOf().sources.map((s) => s.tag),
        ...masterSources().map((s) => s.tag),
        ...(C().placeholderTags?.(state.env.editor) ?? []),
      ]);
      const suggestion = M().makePlaceholderTag ? M().makePlaceholderTag(taken) : "Placeholder1";
      kit.setVal("doc-placeholder-name", suggestion);
      kit.note("doc-placeholder-status", "");
      kit.openDialog("doc-placeholder-dialog");
      const input = byId("doc-placeholder-name");
      input?.focus?.();
      input?.select?.();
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
      if (!C().insertCitation(state.env, name, state.place, { placeholder: true })) return kit.note("doc-placeholder-status", MSG_NO_PLACE);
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

    function openSourceEdit(field, env = null) {
      if (env) state.env = env;
      const editor = state.env?.editor;
      if (!field || !editor?.contains?.(field) || !field.dataset?.eoFieldCode?.startsWith("CITATION")) return false;
      const parsed = M().parseCitationCode(field.dataset.eoFieldCode);
      if (!parsed?.tag) return false;
      const existing = listOf().sources.find((s) => s.tag === parsed.tag) ?? null;
      state.editingList = "current";
      state.afterSave = null;
      openForm(existing, existing ? "" : parsed.tag);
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

    // ---- buttons & commands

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
    byId("doc-src-corp-on")?.addEventListener("change", () => {
      syncCorpState();
      focusIn("doc-source-dialog", kit.checked("doc-src-corp-on") ? "#doc-src-corp" : "#doc-src-authors");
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
      const found = listOf().sources.find((s) => s.tag === state.picked);
      if (!found) return kit.note("doc-cite-status", "삽입할 원본을 선택하세요");
      if (C().insertCitation(state.env, state.picked, state.place)) kit.closeDialog("doc-cite-dialog");
    });
    on("btn-doc-sources-new", () => {
      state.editingList = state.list;
      state.afterSave = null;
      openForm(null);
    });
    on("btn-doc-sources-edit", () => {
      if (state.pickedPlaceholder && state.picked) {
        state.editingList = "current";
        state.afterSave = null;
        openForm(null, state.picked);
        return;
      }
      const source = sourceOfPicked();
      if (!source) return kit.note("doc-sources-status", "편집할 원본을 선택하세요");
      state.editingList = state.list;
      state.afterSave = null;
      openForm(source);
    });
    on("btn-doc-sources-delete", removePicked);
    on("btn-doc-sources-copy", copyPicked);
    on("btn-doc-bib-ok", commitBibGallery);
    on("btn-doc-bib-plain", () => {
      const plainPreset = M().BIBLIOGRAPHY_GALLERY.find((g) => !g.sdt) ?? { id: "plain", title: "", sdt: false };
      commitBibPreset(plainPreset);
    });
    byId("doc-bib-gallery")?.addEventListener("keydown", (ev) => {
      if (ev.altKey || ev.ctrlKey || ev.metaKey || ev.isComposing) return;
      const items = builtinBibItems();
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

    bindListKeys("doc-cite-list", () => byId("btn-doc-cite-ok")?.click?.());
    bindListKeys("doc-sources-master-list", () => byId("btn-doc-sources-edit")?.click?.(), () => (state.list === "master" ? state.picked : ""));
    bindListKeys("doc-sources-current-list", () => byId("btn-doc-sources-edit")?.click?.(), () => (state.list === "current" ? state.picked : ""));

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
      state.pickedPlaceholder = false;
      const range = e.runs.currentRange();
      if (!e.editor.contains(range?.endContainer ?? null)) {
        const feedback = e.document.getElementById("status-command-feedback");
        if (feedback) feedback.textContent = MSG_NO_PLACE;
        return;
      }
      state.place = range.cloneRange?.() ?? range;
      paintCiteList();
      kit.note("doc-cite-status", "");
      kit.openDialog("doc-cite-dialog");
      mountIconsIn(document, byId("doc-cite-dialog"));
      focusIn("doc-cite-dialog", "#doc-cite-list");
    });
    commands.register("cite-manage", (e) => {
      state.env = e;
      state.list = "current";
      state.picked = "";
      state.pickedPlaceholder = false;
      state.sort = "author";
      state.query = "";
      kit.setVal("doc-sources-search", "");
      kit.setVal("doc-sources-sort", "author");
      paintAdmin();
      kit.note("doc-sources-status", "");
      kit.openDialog("doc-sources-dialog");
      mountIconsIn(document, byId("doc-sources-dialog"));
      focusIn("doc-sources-dialog", "#doc-sources-current-list");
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

    return { setEnv: (env) => { state.env = env; }, openEdit, openSourceEdit };
  }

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
      mountIconsIn(doc, bar);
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

  const targetEnv = (env) => env ?? {
    document: host.document,
    editor: host.document?.getElementById?.("doc-editor"),
    module: "DOC",
    runs: host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__ ?? host.__CONSORSOFFICE_DOC_RUNS__,
  };

  host.__CONSORSOFFICE_DOC_CITE_UI__ = {
    install: (env) => { ensure(env); },
    openEdit: (field, env) => {
      const target = targetEnv(env);
      return ensure(target).openEdit(field, target);
    },
    openSourceEdit: (field, env) => {
      const target = targetEnv(env);
      return ensure(target).openSourceEdit(field, target);
    },
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
