(function (host) {
  "use strict";

  // 인용 삽입, 원본 관리, 인용 스타일 and 참고 문헌 of the word processor window (PD-457). A document keeps one list of sources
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
  const LANGUAGE_SWITCH = "\\l 1042";
  const MAX_CITATIONS = 5000;
  const BIBLIOGRAPHY_TITLE = "참고 문헌";
  const MSG_NO_SOURCE = "오류! 원본을 찾을 수 없습니다.";
  const MSG_NO_CITED = "인용한 원본이 없습니다";
  const MSG_NO_BLOCK = "업데이트할 참고 문헌이 없습니다";
  const MSG_NO_PLACE = "본문에서 삽입할 위치를 먼저 선택하세요";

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

  // The tag and the 인용 편집 options of a citation field code: `CITATION <tag> \l 1042 [\p pages] [\t]`.
  function parseCitationCode(code) {
    const tokens = String(code || "").trim().split(/\s+/);
    const out = { tag: tokens[1] ?? "", pages: "", suppressAuthor: false };
    for (let i = 2; i < tokens.length; i += 1) {
      if (tokens[i] === "\\p" && tokens[i + 1] !== undefined && tokens[i + 1] !== "\\t") out.pages = tokens[++i];
      else if (tokens[i] === "\\t") out.suppressAuthor = true;
    }
    return out;
  }

  const safePages = (pages) => Array.from(String(pages ?? "").replace(/[\\\u0000-\u001f\u007f]/g, "").trim()).slice(0, 40).join("");
  function citationCode(tag, options = {}) {
    const pages = safePages(options.pages);
    return `CITATION ${tag} ${LANGUAGE_SWITCH}` + (pages ? ` \\p ${pages}` : "") + (options.suppressAuthor ? " \\t" : "");
  }

  const tagOf = (field) => parseCitationCode(field.dataset.eoFieldCode).tag;
  const citationFields = (root) => Array.from(root.querySelectorAll(CITATION_SELECTOR)).slice(0, MAX_CITATIONS).filter(inBody);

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
  function buildBibliography(document, list, cited, bySource, old) {
    const nav = G().createBlock(document, G().BIBLIOGRAPHY_SOURCE, old);
    const number = new Map(cited.map((tag, i) => [tag, i + 1]));
    const sources = cited.map((tag) => bySource.get(tag)).filter(Boolean);
    for (const source of FMT().order(sources, list.style, cited)) {
      const p = document.createElement("p");
      p.dataset.eoToc = "1";
      for (const node of entryNodes(document, FMT().entry(source, list.style, number.get(source.tag)))) p.appendChild(node);
      nav.appendChild(p);
    }
    return nav;
  }

  // Every citation and every bibliography shown again from the list and the style; `{ citations, blocks }`.
  function refresh(root) {
    const list = listOf(root);
    const bySource = new Map(list.sources.map((s) => [s.tag, s]));
    const fields = citationFields(root);
    const cited = citedTags(fields);
    const number = new Map(cited.map((tag, i) => [tag, i + 1]));
    for (const field of fields) {
      const code = parseCitationCode(field.dataset.eoFieldCode);
      const source = bySource.get(code.tag);
      const text = source ? FMT().citation(source, list.style, number.get(source.tag), { pages: code.pages, suppressAuthor: code.suppressAuthor }) : MSG_NO_SOURCE;
      if (field.textContent !== text) field.textContent = text;
    }
    const blocks = Array.from(root.querySelectorAll(BIBLIOGRAPHY_SELECTOR));
    for (const old of blocks) G().place(root, buildBibliography(root.ownerDocument, list, cited, bySource, old), old, null);
    return { citations: fields.length, blocks: blocks.length };
  }

  // The list written and every citation and block shown again; `rename` (`{ from, to }`) moves the citations of a source to its new tag.
  // Call it inside the undo wrapper of the command.
  function storeAndRefresh(editor, list, rename) {
    if (rename) {
      for (const field of citationFields(editor)) {
        if (tagOf(field) !== rename.from) continue;
        const code = parseCitationCode(field.dataset.eoFieldCode);
        field.dataset.eoFieldCode = citationCode(rename.to, code);
      }
    }
    storeList(editor, list);
    return refresh(editor);
  }

  // The citation field for `tag` at `place` (a range kept from the command: a closed dialog can leave the caret elsewhere), else at
  // the caret; null when there is no place. It does not undo or write the list itself.
  function putCitation(env, tag, place, options = {}) {
    const F = host.__CONSORSOFFICE_DOC_WORD_FIELDS__;
    const point = place ? { container: place.endContainer, offset: place.endOffset } : F.caretPoint(env);
    if (!point) return null;
    const field = env.document.createElement("span");
    field.className = host.__CONSORSOFFICE_DOC_WORD_MODEL__.FIELD_CLASS;
    field.dataset.eoFieldCode = citationCode(tag, options);
    field.setAttribute("contenteditable", "false");
    F.insertAt(env.document, point.container, point.offset, field);
    refresh(env.editor);
    return field;
  }

  // A citation of `tag` at `place`, else at the caret. The field shows its text once the list is written again.
  function insertCitation(env, tag, place = null, options = {}) {
    const F = host.__CONSORSOFFICE_DOC_WORD_FIELDS__;
    let field = null;
    env.runs.withUndo(() => {
      field = putCitation(env, tag, place, options);
      return { changed: Boolean(field) };
    });
    if (!field) return false;
    F.placeCaretAfter(env.document, field);
    return true;
  }

  // 새 자리 표시자 추가: a new placeholder source and its citation in one undo step. The tag is `Placeholder1`, `Placeholder2`, ...
  // against the list's other tags; its title is `자리 표시자 N` so the citation shows a readable placeholder until it is edited.
  function insertPlaceholderCitation(env, place = null) {
    const list = listOf(env.editor);
    if (list.sources.length >= M().MAX_SOURCES) return { error: "원본은 500개까지 넣을 수 있습니다" };
    const taken = new Set(list.sources.map((s) => s.tag));
    let n = 1;
    while (taken.has("Placeholder" + n)) n += 1;
    const tag = "Placeholder" + n;
    const source = M().cleanSource({ tag, type: "Book", authors: [], fields: { Title: "자리 표시자 " + n } });
    if (!source) return { error: "자리 표시자를 만들지 못했습니다" };
    const next = M().clean({ ...list, sources: [...list.sources, source] });
    let field = null;
    env.runs.withUndo(() => {
      storeAndRefresh(env.editor, next, null);
      field = putCitation(env, tag, place);
      return { changed: Boolean(field) };
    });
    if (!field) return { error: MSG_NO_PLACE };
    host.__CONSORSOFFICE_DOC_WORD_FIELDS__?.placeCaretAfter(env.document, field);
    return { tag };
  }

  // 인용 편집: the citation field at `range` or the one containing its start, else null.
  function citationAt(root, range) {
    const fields = citationFields(root);
    const node = range?.startContainer ?? null;
    const find = (el) => (el?.contains?.(node) ? el : null);
    const inside = el => fields.find((field) => field === el || field.contains(el));
    if (!node) return null;
    const direct = inside(node.nodeType === 1 ? node : node.parentElement ?? node);
    if (direct && inBody(direct)) return direct;
    if (range?.intersectsNode) return fields.find((field) => { try { return range.intersectsNode(field); } catch { return false; } }) || find(node) || null;
    return find(node);
  }

  // Writes the options of an edited citation field again in one undo step; `{ changed }`.
  function updateCitation(env, field, options = {}) {
    if (!field || !env.editor.contains(field)) return { changed: false };
    const code = parseCitationCode(field.dataset.eoFieldCode);
    const next = citationCode(code.tag, options);
    if (next === field.dataset.eoFieldCode) return { changed: false };
    env.runs.withUndo(() => {
      field.dataset.eoFieldCode = next;
      refresh(env.editor);
      return { changed: true };
    });
    return { changed: true };
  }

  // 참고 문헌: the title and the block before the block the caret is in; `{ error }` when no source is cited.
  function insertBibliography(env) {
    const root = env.editor;
    const list = listOf(root);
    const bySource = new Map(list.sources.map((s) => [s.tag, s]));
    const cited = citedTags(citationFields(root)).filter((tag) => bySource.has(tag));
    if (cited.length === 0) return { error: MSG_NO_CITED };
    const range = env.runs.currentRange();
    env.runs.withUndo(() => {
      const heading = env.document.createElement("h1");
      heading.textContent = BIBLIOGRAPHY_TITLE;
      const block = G().insertionPoint(root, range);
      root.insertBefore(heading, block);
      root.insertBefore(buildBibliography(env.document, list, cited, bySource, null), block);
      return { changed: true };
    });
    return { count: cited.length };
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

  for (const style of ["APA", "MLA", "Chicago", "IEEE", "GOST", "ISO690", "GB7714", "Harvard", "SIST02", "Turabian"]) commands?.register("cite-style-" + style.toLowerCase(), (env) => setStyle(env, style));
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
  for (const cmd of ["insert-citation", "cite-manage", "citation-edit"]) {
    commands?.register(cmd, (env) => {
      if (!dialogsInstalled) {
        dialogsInstalled = true;
        host.__CONSORSOFFICE_DOC_CITE_UI__.install(env);
      }
      commands.run(cmd, env);
    });
  }

  host.__CONSORSOFFICE_DOC_CITE__ = { listOf, citationFields, refresh, storeAndRefresh, buildBibliography, insertCitation, insertPlaceholderCitation, citationAt, updateCitation, citationCode, parseCitationCode, insertBibliography, CITATION_SELECTOR, BIBLIOGRAPHY_SELECTOR };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
