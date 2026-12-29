(function (host) {
  "use strict";

  // 인용 삽입, 인용 편집, 자리 표시자, 원본 관리, 인용 스타일 and 참고 문헌 of the word processor window (PD-457, PD-560). A document keeps one list of sources
  // (`eoWordMeta.bibliography`, `doc-cite-model.js`) and the style the citations and the bibliography are written in. A citation is
  // the field `CITATION <tag> \l 1042` whose result is the style's text (`doc-cite-format.js`), the bibliography the block of the
  // sources the document cites, saved as the field `BIBLIOGRAPHY \l 1042` around entries of the style `Bibliography` (the engine's
  // `RichTocSource::Bibliography`); the list rides in the custom XML part `customXml/item1.xml` (`b:Sources`). A change of the
  // list or the style writes every citation and every bibliography again, in one undo step. The dialogs are `doc-cite-ui.js`.
  // Reuse (구현 원칙): (1) no library with a license this repository takes does it (`doc-cite-format.js`); (2) the field insertion and
  // the generated block are the word window's (`doc-word-fields.js`, `doc-gen-list.js`); (3) the rest is plain DOM work. One pass over
  // the fields reads the citations, one map finds a source by its tag, and every block is built once.

  const M = () => host.__CONSORSOFFICE_DOC_CITE_MODEL__;
  const FMT = () => host.__CONSORSOFFICE_DOC_CITE_FORMAT__;
  const G = () => host.__CONSORSOFFICE_DOC_GEN_LIST__;
  const META = () => host.__CONSORSOFFICE_SAVE_DOC_META__;
  const CITATION_SELECTOR = '[data-eo-field-code^="CITATION"]';
  const BIBLIOGRAPHY_SELECTOR = 'nav.eo-doc-toc[data-eo-toc-source="bibliography"]';
  const MAX_CITATIONS = 5000;
  const BIBLIOGRAPHY_TITLE = "참고 문헌";
  const MSG_NO_SOURCE = "오류! 원본을 찾을 수 없습니다.";
  const MSG_NO_CITED = "인용한 원본이 없습니다";
  const MSG_NO_BLOCK = "업데이트할 참고 문헌이 없습니다";

  const inBody = (el) => !el.closest("[data-eo-notes], [data-eo-comments], [data-eo-hf]");
  const feedback = (env, text) => {
    const el = env.document.getElementById("status-command-feedback");
    if (el) el.textContent = text;
  };

  // ---- the list of the document

  const emptyList = () => ({ style: M().DEFAULT_STYLE, sources: [] });
  const listOf = (editor) => META().readWordMeta(editor.dataset.eoWordMeta).bibliography ?? emptyList();

  function storeList(editor, list) {
    const settings = META().readWordMeta(editor.dataset.eoWordMeta);
    const clean = M().clean(list);
    if (clean) settings.bibliography = clean;
    else delete settings.bibliography;
    const packed = META().packWordMeta(settings);
    if (packed) editor.dataset.eoWordMeta = packed;
    else delete editor.dataset.eoWordMeta;
  }

  // ---- the citations and the bibliography of the editor

  const tagOf = (field) => String(field.dataset.eoFieldCode).trim().split(/\s+/)[1] ?? "";
  const citationFields = (root) => Array.from(root.querySelectorAll(CITATION_SELECTOR)).filter(inBody).slice(0, MAX_CITATIONS);

  // The tags the citations name, each once, in the order of their first citation.
  const citedTags = (fields) => [...new Set(fields.map(tagOf))];

  function entryNodes(document, text) {
    return FMT().entrySegments(text).map(({ text: part, italic }) => {
      if (!italic) return document.createTextNode(part);
      const el = document.createElement("i");
      el.textContent = part;
      return el;
    });
  }

  // The block of the entries of the cited sources, in the order of the style (`old` is the block it replaces).
  function buildBibliography(document, list, cited, bySource, old, meta = null) {
    const nav = G().createBlock(document, G().BIBLIOGRAPHY_SOURCE, old);
    const sdt = meta?.sdt ?? (old?.dataset?.eoBibSdt === "1");
    const bibTitle = meta?.title !== undefined ? meta.title : (old?.dataset?.eoBibTitle ?? "");
    if (sdt) {
      nav.dataset.eoBibSdt = "1";
      nav.classList.add("eo-bib-sdt");
    }
    if (bibTitle) nav.dataset.eoBibTitle = bibTitle;
    const present = [...new Set(cited)].filter((tag) => bySource.has(tag));
    const number = new Map(present.map((tag, i) => [tag, i + 1]));
    const sources = present.map((tag) => bySource.get(tag));
    for (const source of FMT().order(sources, list.style, present)) {
      const p = document.createElement("p");
      p.dataset.eoToc = "1";
      for (const node of entryNodes(document, FMT().entry(source, list.style, number.get(source.tag)))) p.appendChild(node);
      nav.appendChild(p);
    }
    return nav;
  }

  const editOf = (field) => M().parseCitationCode(field.dataset.eoFieldCode) ?? { page: "", hideAuthor: false, hideTitle: false, hideYear: false };

  // Every citation and every bibliography shown again from the list and the style; `{ citations, blocks, changed }`.
  function refresh(root) {
    const list = listOf(root);
    const bySource = new Map(list.sources.map((s) => [s.tag, s]));
    const fields = citationFields(root);
    const cited = citedTags(fields);
    const present = cited.filter((tag) => bySource.has(tag));
    const number = new Map(present.map((tag, i) => [tag, i + 1]));
    let changed = 0;
    for (const field of fields) {
      const source = bySource.get(tagOf(field));
      if (source && field.dataset.eoCitePlaceholder) delete field.dataset.eoCitePlaceholder;
      const text = source ? FMT().citation(source, list.style, number.get(source.tag), editOf(field)) : MSG_NO_SOURCE;
      if (field.textContent !== text) {
        field.textContent = text;
        changed += 1;
      }
    }
    const blocks = Array.from(root.querySelectorAll(BIBLIOGRAPHY_SELECTOR)).filter(inBody);
    for (const old of blocks) {
      const prevText = old.textContent;
      const next = buildBibliography(root.ownerDocument, list, cited, bySource, old);
      G().place(root, next, old, null);
      if (next.textContent !== prevText) changed += 1;
    }
    return { citations: fields.length, blocks: blocks.length, changed };
  }

  // The list written and every citation and block shown again; `rename` (`{ from, to }`) moves the citations of a source
  // to its new tag with the switches of each citation (쪽 번호 and the hides) kept.
  // Call it inside the undo wrapper of the command.
  function storeAndRefresh(editor, list, rename) {
    if (rename) {
      for (const field of citationFields(editor)) {
        if (tagOf(field) !== rename.from) continue;
        field.dataset.eoFieldCode = M().formatCitationCode({ ...editOf(field), tag: rename.to });
      }
    }
    storeList(editor, list);
    return refresh(editor);
  }

  // 인용 편집: the page number and the hides of `field` written into its switches and the citation shown again in one undo
  // step; false when the field is not a citation of the editor.
  function editCitation(env, field, edit) {
    if (!field || !env.editor.contains(field)) return false;
    const current = M().parseCitationCode(field.dataset.eoFieldCode);
    if (!current) return false;
    const code = M().formatCitationCode({ ...current, page: edit?.page ?? current.page, hideAuthor: edit?.hideAuthor ?? current.hideAuthor, hideTitle: edit?.hideTitle ?? current.hideTitle, hideYear: edit?.hideYear ?? current.hideYear });
    if (!code) return false;
    if (field.dataset.eoFieldCode === code) return true;
    env.runs.withUndo(() => {
      field.dataset.eoFieldCode = code;
      refresh(env.editor);
      return { changed: true };
    });
    return true;
  }

  // A citation of `tag` at `place` (a range kept from the command: a closed dialog can leave the caret elsewhere), else at the caret.
  // The field shows its text once the list is written again.
  function insertCitation(env, tag, place = null, options = null) {
    const F = host.__CONSORSOFFICE_DOC_WORD_FIELDS__;
    const point = place ? { container: place.endContainer, offset: place.endOffset } : F.caretPoint(env);
    if (!point) return false;
    const field = env.document.createElement("span");
    field.className = host.__CONSORSOFFICE_DOC_WORD_MODEL__.FIELD_CLASS;
    field.dataset.eoFieldCode = M().formatCitationCode({ tag });
    if (options?.placeholder) field.dataset.eoCitePlaceholder = "1";
    field.setAttribute("contenteditable", "false");
    env.runs.withUndo(() => {
      F.insertAt(env.document, point.container, point.offset, field);
      refresh(env.editor);
      return { changed: true };
    });
    F.placeCaretAfter(env.document, field);
    return true;
  }

  // 참고 문헌: the optional title and the bibliography block (with built-in content-control metadata when requested)
  // before the block the caret is in; `{ error }` when no source is cited.
  function insertBibliography(env, options = {}) {
    const root = env.editor;
    const list = listOf(root);
    const bySource = new Map(list.sources.map((s) => [s.tag, s]));
    const cited = citedTags(citationFields(root)).filter((tag) => bySource.has(tag));
    if (cited.length === 0) return { error: MSG_NO_CITED };
    const title = options.title !== undefined ? String(options.title) : BIBLIOGRAPHY_TITLE;
    const sdt = options.sdt !== undefined ? Boolean(options.sdt) : Boolean(title);
    const range = options.range ?? env.runs.currentRange();
    env.runs.withUndo(() => {
      const block = G().insertionPoint(root, range);
      if (title) {
        const heading = env.document.createElement("h1");
        heading.textContent = title;
        if (sdt) heading.dataset.eoBibHeading = "1";
        root.insertBefore(heading, block);
      }
      root.insertBefore(buildBibliography(env.document, list, cited, bySource, null, { sdt, title }), block);
      return { changed: true };
    });
    return { count: cited.length, title, sdt };
  }

  // The tags currently cited in the document body.
  const citedTagSet = (root) => new Set(citedTags(citationFields(root)));

  // Unlinked placeholder tags explicitly created via 새 자리 표시자 추가 (not orphaned deleted sources).
  function placeholderTags(root) {
    const known = new Set(listOf(root).sources.map((s) => s.tag));
    const fields = citationFields(root).filter((f) => f.dataset.eoCitePlaceholder === "1");
    return citedTags(fields).filter((tag) => tag && !known.has(tag));
  }

  // Converts an active CITATION field into static plain text in one undo step.
  function convertToStaticText(env, field) {
    if (!field || !env?.editor?.contains?.(field)) return false;
    const text = field.textContent ?? "";
    env.runs.withUndo(() => {
      const parent = field.parentNode ?? field.parentElement;
      if (!parent) return { changed: false };
      const textNode = env.document.createTextNode(text);
      parent.insertBefore(textNode, field);
      field.remove();
      return { changed: true };
    });
    return true;
  }

  // ---- the commands

  const commands = host.__CONSORSOFFICE_DOC_WORD_COMMANDS__;

  function setStyle(env, style) {
    env.runs.withUndo(() => {
      storeAndRefresh(env.editor, { ...listOf(env.editor), style }, null);
      return { changed: true };
    });
    feedback(env, "인용 스타일: " + style);
  }

  for (const style of M().STYLES) commands?.register("cite-style-" + style.toLowerCase(), (env) => setStyle(env, style));
  commands?.register("bibliography-insert", (env) => {
    const result = insertBibliography(env);
    feedback(env, result.error ?? "참고 문헌 " + result.count + "항목");
  });
  commands?.register("bibliography-update", (env) => {
    let result = null;
    env.runs.withUndo(() => {
      result = refresh(env.editor);
      return { changed: result.blocks > 0 };
    });
    feedback(env, result.blocks === 0 ? MSG_NO_BLOCK : "참고 문헌 " + result.blocks + "개 업데이트 완료");
  });

  // The dialogs bind on the first use of one of their commands (the editor window is then there).
  let dialogsInstalled = false;
  for (const cmd of ["insert-citation", "cite-manage", "cite-placeholder", "bibliography-gallery"]) {
    commands?.register(cmd, (env) => {
      if (!dialogsInstalled) {
        dialogsInstalled = true;
        host.__CONSORSOFFICE_DOC_CITE_UI__.install(env);
      }
      commands.run(cmd, env);
    });
  }

  host.__CONSORSOFFICE_DOC_CITE__ = { listOf, citationFields, citedTagSet, placeholderTags, convertToStaticText, refresh, storeAndRefresh, buildBibliography, insertCitation, insertBibliography, editCitation, editOf, CITATION_SELECTOR, BIBLIOGRAPHY_SELECTOR };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
