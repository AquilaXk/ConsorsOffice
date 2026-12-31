(function (host) {
  "use strict";

  // 그림 목차 삽입 and 표 업데이트 of the word processor window: the captions of one label (`doc-word-fields.js` makes them,
  // a paragraph `data-eo-caption` with a `SEQ <label>` field) as a list of entries with their pages, saved as the field
  // `TOC \h \z \c "<label>"` (ECMA-376-1 17.16.5.68; the engine's `RichTocSource::Captions`). Reuse (구현 원칙): (1) no library
  // does this on the editor's DOM; (2) the block, the page layer and the dialog kit are the table of contents' (`doc-toc.js`,
  // `doc-gen-list.js`, `doc-pages.js`); (3) the rest is plain DOM work. Every caption of a list is a link target
  // (`eo-h-<number>`, the engine's `_Toc<number>` bookmark) with a number from `CAPTION_ID_BASE` up, apart from the headings'.

  const G = () => host.__CONSORSOFFICE_DOC_GEN_LIST__;
  const DEFAULT_LABELS = ["그림", "표", "수식"];
  const VALID_FORMATS = new Set(["template", "classic", "distinctive", "centered", "formal", "simple"]);
  const VALID_LEADERS = new Set(["none", "dot", "hyphen", "underscore"]);
  const CAPTION_ID_BASE = 1000000;
  const CAPTION_ID_RE = /^eo-h-(\d{7,10})$/;
  const MAX_ID = 4294967295;
  const MAX_TEXT_CHARS = 500;
  const LABEL_RE = /^[^"\p{Cc}]{1,40}$/u;
  const MSG_NO_CAPTIONS = "캡션 없음";
  const MSG_TOO_MANY = "캡션 수 초과";
  const MSG_TEXT_LONG = "캡션 길이 초과";
  const MSG_NO_LIST = "그림 목차 없음";
  const SEQ_VERB_RE = /^SEQ(?:\s+|$)/i;
  const TC_VERB_RE = /^TC(?:\s|$)/i;
  const TC_CODE_RE = /^TC\s+"((?:[^"\\]|\\.)*)"([\s\S]*)$/i;
  const DEFAULT_STYLE = "캡션";
  const DEFAULT_IDENTIFIER = "F";
  const IDENTIFIER_CHOICES = ["A", "B", "C", "D", "E", "F"];
  const IDENTIFIER_RE = /^[^"\p{Cc}]{1,40}$/u;
  const DEFAULT_FIGURE_SWITCHES = "\\h \\z";

  // The switches of a TOC caption field as tokens (a quoted text stays one token), the same reading as the index field.
  function switchTokens(text) {
    if (typeof text !== "string" || text.trim() === "") return [];
    const tokens = [];
    let i = 0;
    while (i < text.length) {
      while (i < text.length && /\s/.test(text[i])) i += 1;
      if (i >= text.length) break;
      if (text[i] === '"') {
        let j = i + 1;
        while (j < text.length) {
          if (text[j] === "\\" && j + 1 < text.length) { j += 2; continue; }
          if (text[j] === '"') { j += 1; break; }
          j += 1;
        }
        tokens.push(text.slice(i, j));
        i = j;
      } else {
        let j = i;
        while (j < text.length && !/\s/.test(text[j]) && text[j] !== '"') j += 1;
        tokens.push(text.slice(i, j));
        i = j;
      }
    }
    return tokens;
  }
  const unquoteArg = (token) => {
    if (typeof token !== "string") return null;
    if (token.startsWith('"') && token.endsWith('"') && token.length >= 2) return token.slice(1, -1).replaceAll(/\\(.)/g, "$1");
    return token.startsWith("\\") ? null : token;
  };
  const quoteArg = (raw) => '"' + String(raw).replaceAll("\\", "\\\\").replaceAll('"', "'") + '"';

  // `\h` (links), `\f "id"` (TC entry fields), `\t "style,1"` (paragraph style) of a caption field.
  function parseFigureSwitches(text) {
    const tokens = switchTokens(text);
    const out = { hasH: false, hasFields: false, hasStyle: false, identifier: "", style: "" };
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i];
      if (token === "\\h") { out.hasH = true; continue; }
      const lower = token.toLowerCase();
      if (lower === "\\f") {
        const arg = i + 1 < tokens.length ? unquoteArg(tokens[i + 1]) : null;
        if (arg !== null) { out.hasFields = true; if (arg.trim()) out.identifier = arg.trim(); i += 1; }
      } else if (lower === "\\t") {
        const arg = i + 1 < tokens.length ? unquoteArg(tokens[i + 1]) : null;
        if (arg !== null) {
          out.hasStyle = true;
          const name = arg.split(",")[0].trim();
          if (name) out.style = name;
          i += 1;
        }
      }
    }
    return out;
  }

  // The switches a list is saved with: the options the field instruction can carry (links, style, TC identifier)
  // are set, and tokens the editor does not own (`\z`, `\p " "`, ...) stay as they were. The engine's default
  // `\h \z` is left implicit when no option differs from it.
  function figureSwitches(oldText, options) {
    const hadTokens = typeof oldText === "string" && oldText.trim() !== "";
    const source = typeof oldText === "string" && hadTokens ? switchTokens(oldText) : ["\\h", "\\z"];
    const kept = [];
    for (let i = 0; i < source.length; i += 1) {
      const token = source[i];
      if (token === "\\h") continue;
      const lower = token.toLowerCase();
      if (lower === "\\f" || lower === "\\t") {
        if (i + 1 < source.length && unquoteArg(source[i + 1]) !== null) i += 1;
        continue;
      }
      kept.push(token);
    }
    const tokens = [];
    if (options.hyperlinks !== false) tokens.push("\\h");
    tokens.push(...kept);
    const style = clean(options.style || DEFAULT_STYLE);
    if (options.source !== "fields" && style && (style !== DEFAULT_STYLE || options.source === "both")) tokens.push("\\t", quoteArg(style + ",1"));
    if (options.source === "fields" || options.source === "both") {
      const identifier = clean(options.identifier || DEFAULT_IDENTIFIER) || DEFAULT_IDENTIFIER;
      tokens.push("\\f", quoteArg(identifier));
    }
    const text = tokens.join(" ");
    if (!hadTokens && text === DEFAULT_FIGURE_SWITCHES) return undefined;
    return text || undefined;
  }

  // The TC `\f` identifiers used in the body (the reference's identifier combo lists the letters it offers plus them).
  const tcIdentifiers = (root) => {
    const found = [];
    for (const el of Array.from(root?.querySelectorAll?.('[data-eo-field-code]') || [])) {
      if (!inBodyBlock(el)) continue;
      const info = tcFieldInfo(el);
      if (info?.identifier && !found.includes(info.identifier)) found.push(info.identifier);
    }
    return found;
  };

  const textOf = (el) => String(el.textContent || "").replaceAll(/\s+/g, " ").trim();
  const clean = (text) => (typeof text === "string" ? text : "").replaceAll(/\s+/g, " ").replaceAll('"', "'").trim();
  const inBody = (el) => !el.closest("[data-eo-notes], [data-eo-comments], [data-eo-hf]");
  const seqField = (p) =>
    Array.from(p.querySelectorAll("[data-eo-field-code]")).find((f) => SEQ_VERB_RE.test(String(f.dataset.eoFieldCode ?? "").trim())) ?? null;
  // The label of a `SEQ <label> \* <format>` field; a label may contain spaces.
  const labelOf = (p) => {
    const code = String(seqField(p)?.dataset.eoFieldCode ?? "").trim();
    const head = SEQ_VERB_RE.exec(code);
    if (!head) return "";
    const rest = code.slice(head[0].length);
    const sw = /\\\*\s*[A-Za-z]+/.exec(rest);
    return (sw ? rest.slice(0, sw.index) : rest).trim();
  };

  // The caption paragraphs of the body, in document order, as `{ p, label }`.
  const captionParagraphs = (root) =>
    Array.from(root.querySelectorAll("p[data-eo-caption]"))
      .filter((p) => inBody(p))
      .map((p) => ({ p, label: labelOf(p) }))
      .filter((c) => c.label);

  // A `TC "text" \f "identifier"` entry mark of the body, or null for another field.
  const tcFieldInfo = (el) => {
    const code = String(el?.dataset?.eoFieldCode ?? "").trim();
    if (!TC_VERB_RE.test(code) || /[\u0000-\u001f\u007f-\u009f]/.test(code)) return null;
    const m = TC_CODE_RE.exec(code);
    if (!m) return null;
    const text = m[1].replaceAll(/\\(.)/g, "$1").replaceAll(/\s+/g, " ").trim();
    if (!text || text.length > MAX_TEXT_CHARS) return null;
    const id = /\\f\s+"((?:[^"\\]|\\.)*)"/i.exec(m[2])?.[1]?.replaceAll(/\\(.)/g, "$1").trim()
      || /\\f\s+([^\s\\"]+)/i.exec(m[2])?.[1]?.trim() || "";
    return { text, identifier: id };
  };
  const inBodyBlock = (el) => inBody(el) && !el.closest("nav.eo-doc-toc");
  const styleNameOf = (el) => {
    if (el.dataset?.eoStyle) return String(el.dataset.eoStyle);
    if (el.dataset?.eoCaption !== undefined) return DEFAULT_STYLE;
    const m = /^H([1-6])$/.exec(String(el.tagName || "").toUpperCase());
    return m ? "제목 " + m[1] : "";
  };

  const tcEntries = (root, identifier) => {
    const found = [];
    for (const el of Array.from(root.querySelectorAll?.('[data-eo-field-code]') || [])) {
      if (!inBodyBlock(el) || !TC_VERB_RE.test(String(el.dataset.eoFieldCode ?? "").trim())) continue;
      const info = tcFieldInfo(el);
      if (!info) continue;
      if (identifier && info.identifier !== identifier) continue;
      if (found.length >= G().MAX_ENTRIES) return { error: MSG_TOO_MANY };
      found.push({ p: el, text: info.text });
    }
    return found.length === 0 ? { error: MSG_NO_CAPTIONS } : { captions: found };
  };

  const styledEntries = (root, style) => {
    const found = [];
    for (const el of Array.from(root.querySelectorAll?.("p, h1, h2, h3, h4, h5, h6, li") || [])) {
      // A paragraph without an explicit style is the document's default paragraph style (표준), as in the reference list.
      const name = styleNameOf(el) || (String(el.tagName || "").toUpperCase() === "P" ? "표준" : "");
      if (!inBodyBlock(el) || name !== style) continue;
      const text = textOf(el);
      if (!text) continue;
      if (found.length >= G().MAX_ENTRIES) return { error: MSG_TOO_MANY };
      if (text.length > MAX_TEXT_CHARS) return { error: MSG_TEXT_LONG };
      found.push({ p: el, text });
    }
    return found.length === 0 ? { error: MSG_NO_CAPTIONS } : { captions: found };
  };

  const styleEntries = (root, label, style) => {
    if (style !== DEFAULT_STYLE) return styledEntries(root, style);
    const found = [];
    for (const c of captionParagraphs(root)) {
      if (c.label !== label) continue;
      const text = textOf(c.p);
      if (found.length >= G().MAX_ENTRIES) return { error: MSG_TOO_MANY };
      if (text.length > MAX_TEXT_CHARS) return { error: MSG_TEXT_LONG };
      found.push({ p: c.p, text });
    }
    return found.length === 0 ? { error: MSG_NO_CAPTIONS } : { captions: found };
  };

  // The captions of `label` as `{ p, text }`, or `{ error }` (fail-closed: a document over a bound keeps its lists as they were).
  // `options.source` is "style" (the caption label or another paragraph style), "fields" (TC entry fields of an
  // identifier) or "both" (the reference lets both boxes be checked); the two sources are merged in document order.
  function collectCaptions(root, label, options = {}) {
    if (!root || typeof root.querySelectorAll !== "function") return { error: MSG_NO_CAPTIONS };
    const opts = options && typeof options === "object" ? options : {};
    const source = opts.source === "fields" || opts.source === "both" ? opts.source : "style";
    const style = typeof opts.style === "string" && opts.style ? opts.style : DEFAULT_STYLE;
    const lists = [];
    let firstError = "";
    if (source !== "fields") {
      const styled = styleEntries(root, label, style);
      if (styled.error) firstError = styled.error;
      else lists.push(styled.captions);
    }
    if (source === "fields" || source === "both") {
      const fields = tcEntries(root, opts.identifier || label);
      if (fields.error) firstError = firstError || fields.error;
      else lists.push(fields.captions);
    }
    const byParagraph = new Map();
    for (const item of lists.flat()) {
      if (byParagraph.has(item.p)) continue;
      byParagraph.set(item.p, item);
    }
    const merged = Array.from(byParagraph.values());
    if (merged.length > G().MAX_ENTRIES) return { error: MSG_TOO_MANY };
    if (merged.some((item) => item.text.length > MAX_TEXT_CHARS)) return { error: MSG_TEXT_LONG };
    if (merged.length === 0) return { error: firstError || MSG_NO_CAPTIONS };
    if (typeof merged[0]?.p?.compareDocumentPosition === "function") {
      merged.sort((a, b) => (a.p.compareDocumentPosition(b.p) & 4 ? -1 : a.p === b.p ? 0 : 1));
    }
    return { captions: merged };
  }

  // A link target for every caption that has none: the numbers go up from the biggest one of the document.
  function assignIds(root, captions) {
    let top = CAPTION_ID_BASE;
    for (const el of Array.from(root.querySelectorAll?.("[id]") || [])) {
      const n = Number(CAPTION_ID_RE.exec(el.id)?.[1]);
      if (n > top) top = n;
    }
    for (const c of captions) {
      if (!CAPTION_ID_RE.test(c.p.id) && top < MAX_ID) {
        top += 1;
        c.p.setAttribute("id", "eo-h-" + top);
      }
      c.id = c.p.id;
    }
  }

  function setEntryPage(p, page, options) {
    const rightAlign = options.rightAlign !== false;
    const leader = VALID_LEADERS.has(options.leader) ? options.leader : options.dots ? "dot" : "none";
    if (page === undefined) {
      delete p.dataset.eoTocPage;
      delete p.dataset.eoTocDots;
      delete p.dataset.eoTocLeader;
      delete p.dataset.eoTocRight;
      return;
    }
    p.dataset.eoTocPage = String(page);
    p.dataset.eoTocDots = String(rightAlign && leader !== "none");
    p.dataset.eoTocLeader = rightAlign ? leader : "none";
    p.dataset.eoTocRight = String(rightAlign);
    if (!rightAlign) {
      const a = p.querySelector("a");
      const base = a?.dataset?.eoBaseText ?? a?.textContent ?? "";
      if (a) {
        a.dataset.eoBaseText = base;
        a.textContent = `${base} ${page}`;
      }
    }
  }

  // The caption text without its label and number (레이블과 번호 제외): the number can be digits, letters,
  // Roman letters, Hangul syllables or jamo, so the shown `SEQ` result is removed instead of a digits-only pattern.
  function formatCaptionText(text, label, includeLabel, numberText = "") {
    if (includeLabel !== false) return text;
    let rest = text.trim();
    if (label && rest.startsWith(label)) rest = rest.slice(label.length).trimStart();
    const number = String(numberText ?? "").trim();
    if (number && rest.startsWith(number)) {
      const after = rest.slice(number.length);
      if (!after || !/[\p{L}\p{N}]/u.test(after.charAt(0))) rest = after.replace(/^\s*[.:\-]?\s*/, "");
    }
    return rest.trim() || text;
  }

  function buildList(document, label, captions, options, old) {
    const nav = G().createBlock(document, G().encodeCaptions(label), old);
    const rightAlign = options.rightAlign !== false;
    const includeLabel = options.includeLabel !== false;
    const format = VALID_FORMATS.has(options.format) ? options.format : "template";
    const leader = VALID_LEADERS.has(options.leader) ? options.leader : options.dots === false ? "none" : "dot";
    const hyperlinks = options.hyperlinks !== false;
    const source = options.source === "fields" || options.source === "both" ? options.source : "style";
    const style = typeof options.style === "string" && options.style ? options.style : DEFAULT_STYLE;
    const identifier = typeof options.identifier === "string" && options.identifier.trim() ? options.identifier.trim() : label;
    nav.dataset.tocPages = String(options.pages === true);
    nav.dataset.tocDots = String(rightAlign && leader !== "none");
    nav.dataset.tocRight = String(rightAlign);
    nav.dataset.tocIncludeLabel = String(includeLabel);
    nav.dataset.tocHyperlinks = String(hyperlinks);
    nav.dataset.tocFormat = format;
    nav.dataset.tocLeader = leader;
    nav.dataset.tocFigSource = source;
    nav.dataset.tocFigStyle = style;
    nav.dataset.tocFigIdentifier = identifier;
    const switches = figureSwitches(old?.dataset?.eoTocSwitches, { hyperlinks, source, style, identifier });
    if (switches === undefined) delete nav.dataset.eoTocSwitches;
    else nav.dataset.eoTocSwitches = switches;
    if (options.styleDefs && Object.keys(options.styleDefs).length > 0) nav.dataset.tocStyleDefs = JSON.stringify(options.styleDefs);
    for (const c of captions) {
      const p = document.createElement("p");
      p.dataset.eoToc = "1";
      const display = formatCaptionText(c.text, label, includeLabel, seqField(c.p) ? textOf(seqField(c.p)) : "");
      if (hyperlinks) {
        const a = document.createElement("a");
        a.setAttribute("href", "#" + c.id);
        a.dataset.eoBaseText = display;
        a.textContent = display;
        p.appendChild(a);
      } else {
        const span = document.createElement("span");
        span.className = "eo-toc-entry-text";
        span.dataset.eoBaseText = display;
        span.textContent = display;
        p.appendChild(span);
      }
      nav.appendChild(p);
    }
    G().applyEntryStyleDefs?.(nav);
    return nav;
  }

  // The page options of a list: the ones it was made with, else what its entries show (a file opened from disk keeps no setting).
  function optionsOf(nav) {
    const shown = nav.querySelector("p[data-eo-toc-page]");
    const pages = nav.dataset.tocPages === undefined ? Boolean(shown) : nav.dataset.tocPages === "true";
    const rightAlign = nav.dataset.tocRight === undefined ? shown?.dataset.eoTocRight !== "false" : nav.dataset.tocRight === "true";
    const includeLabel = nav.dataset.tocIncludeLabel === undefined ? true : nav.dataset.tocIncludeLabel === "true";
    const format = VALID_FORMATS.has(nav.dataset.tocFormat) ? nav.dataset.tocFormat : "template";
    const leader = VALID_LEADERS.has(nav.dataset.tocLeader)
      ? nav.dataset.tocLeader
      : (nav.dataset.tocDots === undefined ? shown?.dataset.eoTocDots !== "false" : nav.dataset.tocDots === "true")
        ? "dot"
        : "none";
    const dots = rightAlign && leader !== "none";
    const switches = typeof nav.dataset.eoTocSwitches === "string" ? parseFigureSwitches(nav.dataset.eoTocSwitches) : null;
    const hyperlinks = nav.dataset.tocHyperlinks === undefined
      ? (switches ? switches.hasH : true)
      : nav.dataset.tocHyperlinks === "true";
    const storedSource = nav.dataset.tocFigSource;
    const source = storedSource === "fields" || storedSource === "both"
      ? storedSource
      : storedSource === "style"
        ? "style"
        : switches?.hasFields && switches?.hasStyle
          ? "both"
          : switches?.hasFields
            ? "fields"
            : "style";
    const style = nav.dataset.tocFigStyle || switches?.style || DEFAULT_STYLE;
    const identifier = nav.dataset.tocFigIdentifier || switches?.identifier || "";
    let styleDefs = {};
    try { styleDefs = nav.dataset.tocStyleDefs ? JSON.parse(nav.dataset.tocStyleDefs) : {}; } catch { styleDefs = {}; }
    return { pages, dots, rightAlign, includeLabel, format, leader, hyperlinks, source, style, identifier, styleDefs };
  }

  // Puts the list for `label` in place of `old`, or before the block the caret is in. `{ count, nav }` or `{ error }`.
  function applyList(root, label, options, { old = null, range = null } = {}) {
    if (typeof label !== "string" || !LABEL_RE.test(label)) return { error: MSG_NO_CAPTIONS };
    const opts = options && typeof options === "object" ? { ...options, pages: options.pages === true } : { pages: false };
    opts.source = opts.source === "fields" || opts.source === "both" ? opts.source : "style";
    opts.style = typeof opts.style === "string" && opts.style ? opts.style : DEFAULT_STYLE;
    opts.identifier = typeof opts.identifier === "string" && opts.identifier.trim() ? opts.identifier.trim() : label;
    if ((opts.source === "fields" || opts.source === "both") && !IDENTIFIER_RE.test(opts.identifier)) return { error: MSG_NO_CAPTIONS };
    const collected = collectCaptions(root, label, opts);
    if (collected.error) return { error: collected.error };
    assignIds(root, collected.captions);
    const nav = buildList(root.ownerDocument, label, collected.captions, opts, old);
    G().place(root, nav, old, range);
    if (opts.pages) {
      const entries = Array.from(nav.querySelectorAll("p[data-eo-toc]"));
      G().settle(
        () => collected.captions.map((c) => G().pageOf(c.p)),
        (pages) => entries.forEach((p, i) => setEntryPage(p, pages[i], opts))
      );
    }
    return { count: collected.captions.length, nav };
  }

  // 표 업데이트: every list of the document is made again with its own label and options; `{ count, error }`.
  function updateLists(root) {
    if (!root || typeof root.querySelectorAll !== "function") return { count: 0, error: MSG_NO_LIST };
    const lists = G().blocksOf(root, "captions");
    let count = 0;
    let error = lists.length === 0 ? MSG_NO_LIST : "";
    for (const old of lists) {
      const label = G().sourceOf(old.dataset.eoTocSource)?.label ?? "";
      const result = applyList(root, label, optionsOf(old), { old });
      if (result.error) error = result.error;
      else count += 1;
    }
    return { count, error };
  }

  const feedback = (env, text) => {
    const el = env.document.getElementById("status-command-feedback");
    if (el) el.textContent = text;
  };

  function install(env0) {
    let env = env0;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(env0.document);
    const status = (text) => kit.note("doc-fig-status", text);

    const labelOptions = (root) => [...new Set([...DEFAULT_LABELS, ...captionParagraphs(root).map((c) => c.label)])].filter((l) => LABEL_RE.test(l));

    // 확인: a label the document has no captions of keeps the dialog open with the reason.
    function apply() {
      const root = env.editor;
      const label = kit.val("doc-fig-label");
      const pages = kit.checked("doc-fig-pages");
      const rightAlign = env.document.getElementById("doc-fig-right") ? kit.checked("doc-fig-right") : true;
      const includeLabel = env.document.getElementById("doc-fig-include-label") ? kit.checked("doc-fig-include-label") : true;
      const format = kit.val("doc-fig-format") || "template";
      const leader = kit.val("doc-fig-fill") || "dot";
      const hyperlinks = env.document.getElementById("doc-fig-hyperlinks") ? kit.checked("doc-fig-hyperlinks") : true;
      const options = { pages, rightAlign, includeLabel, format, leader, hyperlinks, dots: rightAlign && leader !== "none" };
      const old = G().blocksOf(root, "captions").find((nav) => G().sourceOf(nav.dataset.eoTocSource)?.label === label) ?? null;
      const range = env.runs.currentRange();
      let result = null;
      env.runs.withUndo(() => {
        result = applyList(root, label, options, { old, range });
        return { changed: !result.error };
      });
      if (result.error) return status(result.error);
      kit.closeDialog("doc-figures-dialog");
      feedback(env, "그림 목차 " + result.count + "항목");
    }

    function syncFigControls() {
      const pagesOn = kit.checked("doc-fig-pages");
      const rightEl = env.document.getElementById("doc-fig-right");
      if (rightEl) rightEl.disabled = !pagesOn;
      const rightOn = rightEl ? rightEl.checked : true;
      const fillEl = env.document.getElementById("doc-fig-fill");
      if (fillEl) fillEl.disabled = !pagesOn || !rightOn;
    }

    function open(e) {
      env = e;
      const els = labelOptions(e.editor).map((label) => Object.assign(e.document.createElement("option"), { value: label, textContent: label }));
      e.document.getElementById("doc-fig-label").replaceChildren(...els);
      const first = G().blocksOf(e.editor, "captions")[0];
      const shown = first ? optionsOf(first) : { pages: true, dots: true, rightAlign: true, includeLabel: true, format: "template", leader: "dot", hyperlinks: true };
      kit.setSelect("doc-fig-label", G().sourceOf(first?.dataset.eoTocSource)?.label ?? DEFAULT_LABELS[0]);
      kit.setChecked("doc-fig-pages", shown.pages);
      if (e.document.getElementById("doc-fig-right")) kit.setChecked("doc-fig-right", shown.rightAlign);
      if (e.document.getElementById("doc-fig-include-label")) kit.setChecked("doc-fig-include-label", shown.includeLabel);
      if (e.document.getElementById("doc-fig-format")) kit.setSelect("doc-fig-format", shown.format);
      if (e.document.getElementById("doc-fig-hyperlinks")) kit.setChecked("doc-fig-hyperlinks", shown.hyperlinks !== false);
      kit.setSelect("doc-fig-fill", shown.leader);
      syncFigControls();
      kit.note("doc-fig-status", "");
      kit.openDialog("doc-figures-dialog");
    }

    function update(e) {
      env = e;
      let result = null;
      env.runs.withUndo(() => {
        result = updateLists(env.editor);
        return { changed: result.count > 0 };
      });
      feedback(env, result.error || "그림 목차 " + result.count + "개 업데이트 완료");
    }

    env0.document.getElementById("btn-doc-fig-ok")?.addEventListener("click", apply);
    env0.document.getElementById("doc-fig-pages")?.addEventListener("change", syncFigControls);
    env0.document.getElementById("doc-fig-right")?.addEventListener("change", syncFigControls);
    const commands = host.__CONSORSOFFICE_DOC_WORD_COMMANDS__;
    commands.register("insert-figures", open);
    commands.register("update-figures", update);
  }

  // The dialog binds on the first use of one of the commands (the editor window is then there).
  let installed = false;
  for (const cmd of ["insert-figures", "update-figures"]) {
    host.__CONSORSOFFICE_DOC_WORD_COMMANDS__?.register(cmd, (env) => {
      if (!installed) {
        installed = true;
        install(env);
      }
      host.__CONSORSOFFICE_DOC_WORD_COMMANDS__.run(cmd, env);
    });
  }

  host.__CONSORSOFFICE_DOC_FIGURES__ = {
    captionParagraphs, collectCaptions, applyList, updateLists, optionsOf,
    tcIdentifiers, DEFAULT_IDENTIFIER, IDENTIFIER_CHOICES,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
