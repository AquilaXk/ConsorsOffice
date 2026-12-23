(function (host) {
  "use strict";

  // Document footnotes (`각주`), endnotes (`미주`), comments (`새 메모`) and track changes (`변경 내용 추적`).

  const NOTE_KINDS = ["footnote", "endnote"];
  const NOTE_KIND_SET = new Set(NOTE_KINDS);
  const NOTE_FORMAT_SET = new Set(["decimal", "lowerLetter", "upperLetter", "lowerRoman", "upperRoman", "symbol", "hangul", "jamo", "korean", "koreanUnit"]);
  const NOTE_NUMBERING_SET = new Set(["continuous", "page", "section"]);
  const NOTE_SYMBOLS = ["*", "†", "‡", "§", "‖", "¶"];
  const NOTE_HANGUL = ["가", "나", "다", "라", "마", "바", "사", "아", "자", "차", "카", "타", "파", "하"];
  const NOTE_JAMO = ["ㄱ", "ㄴ", "ㄷ", "ㄹ", "ㅁ", "ㅂ", "ㅅ", "ㅇ", "ㅈ", "ㅊ", "ㅋ", "ㅌ", "ㅍ", "ㅎ"];
  const NOTE_KOREAN_DIGITS = ["", "일", "이", "삼", "사", "오", "육", "칠", "팔", "구"];

  function alphaNumber(value, upper) {
    let n = Math.max(1, Math.trunc(value));
    let out = "";
    while (n > 0) {
      n -= 1;
      out = String.fromCharCode((upper ? 65 : 97) + (n % 26)) + out;
      n = Math.floor(n / 26);
    }
    return out;
  }

  function romanNumber(value, upper) {
    const n = Math.trunc(value);
    if (!Number.isInteger(n) || n < 1 || n > 3999) return String(n);
    const table = [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]];
    let rest = n;
    let out = "";
    for (const [num, sym] of table) {
      while (rest >= num) {
        out += sym;
        rest -= num;
      }
    }
    return upper ? out.toUpperCase() : out;
  }

  function koreanNumber(value) {
    const n = Math.trunc(value);
    if (n < 1 || n > 99) return String(n);
    if (n < 10) return NOTE_KOREAN_DIGITS[n];
    const tens = Math.floor(n / 10);
    const ones = n % 10;
    return (tens === 1 ? "십" : NOTE_KOREAN_DIGITS[tens] + "십") + (ones ? NOTE_KOREAN_DIGITS[ones] : "");
  }

  function koreanUnit(value) {
    const n = Math.trunc(value);
    if (n === 10) return "십";
    if (n === 100) return "백";
    if (n === 1000) return "천";
    if (n === 10000) return "만";
    return koreanNumber(n);
  }

  function formatNoteNumber(value, format) {
    const n = Math.trunc(value);
    switch (NOTE_FORMAT_SET.has(format) ? format : "decimal") {
      case "lowerLetter": return alphaNumber(n, false);
      case "upperLetter": return alphaNumber(n, true);
      case "lowerRoman": return romanNumber(n, false);
      case "upperRoman": return romanNumber(n, true);
      case "symbol": return NOTE_SYMBOLS[(Math.max(1, n) - 1) % NOTE_SYMBOLS.length];
      case "hangul": return n >= 1 && n <= NOTE_HANGUL.length ? NOTE_HANGUL[n - 1] : String(n);
      case "jamo": return n >= 1 && n <= NOTE_JAMO.length ? NOTE_JAMO[n - 1] : String(n);
      case "korean": return koreanNumber(n);
      case "koreanUnit": return koreanUnit(n);
      default: return String(n);
    }
  }

  function noteLabel(value, format) {
    const clean = NOTE_FORMAT_SET.has(format) ? format : "decimal";
    const text = formatNoteNumber(value, clean);
    return clean === "symbol" ? text : text + ")";
  }

  function noteSettings(root, kind) {
    const suffix = kind === "endnote" ? "Endnote" : "Footnote";
    const ds = root?.dataset || {};
    const rawFormat = ds[`eoNoteFormat${suffix}`] || "decimal";
    const rawNumbering = ds[`eoNoteNumbering${suffix}`] || "continuous";
    const rawStart = Number(ds[`eoNoteStart${suffix}`]);
    return {
      format: NOTE_FORMAT_SET.has(rawFormat) ? rawFormat : "decimal",
      start: Number.isInteger(rawStart) && rawStart >= 1 && rawStart <= 9999 ? rawStart : 1,
      numbering: NOTE_NUMBERING_SET.has(rawNumbering) ? rawNumbering : "continuous",
    };
  }

  function writeNoteSettings(root, kind, settings) {
    if (!root || !settings) return;
    const suffix = kind === "endnote" ? "Endnote" : "Footnote";
    const ds = root.dataset;
    const format = NOTE_FORMAT_SET.has(settings.format) ? settings.format : "decimal";
    const numbering = NOTE_NUMBERING_SET.has(settings.numbering) ? settings.numbering : "continuous";
    const start = Number.isInteger(settings.start) && settings.start >= 1 && settings.start <= 9999 ? settings.start : 1;
    const put = (key, value, fallback) => {
      const name = `eoNote${key}${suffix}`;
      if (value === fallback) delete ds[name];
      else ds[name] = String(value);
    };
    put("Format", format, "decimal");
    put("Start", start, 1);
    put("Numbering", numbering, "continuous");
  }

  function sectionIndexBefore(root, node) {
    let count = 0;
    for (const el of root.querySelectorAll("[data-eo-section-break]")) {
      if (el === node) continue;
      if (el.compareDocumentPosition?.(node) & 4) count += 1;
    }
    return count;
  }

  function noteNumberFor(root, ref, idx, settings) {
    if (settings.numbering === "section") return { key: sectionIndexBefore(root, ref), offset: null };
    if (settings.numbering === "page") {
      const pages = host.__CONSORSOFFICE_DOC_PAGES__;
      const page = pages?.pageOf?.(ref);
      return { key: Number.isInteger(page) && page >= 1 ? page : 0, offset: null };
    }
    return { key: 0, offset: idx };
  }
  const BODY_BLOCK_TAGS = new Set(["P", "H1", "H2", "H3", "H4", "H5", "H6", "LI", "BLOCKQUOTE", "PRE", "DIV"]);
  const MAX_NOTES = 2048, MAX_COMMENTS = 2048, MAX_REVISIONS = 8192, MAX_TEXT_CHARS = 65536, MAX_TEXT_BYTES = 65536;
  const MAX_NOTES_TOTAL = MAX_NOTES * NOTE_KINDS.length, MAX_NOTE_ID = 0xffffffff;
  const DEFAULT_AUTHOR = "작성자";
  const charByteLength = (ch) => {
    const cp = ch.codePointAt(0);
    return cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
  };
  // The structured save and DOCX/ODT models bound note text by UTF-8 bytes, not UTF-16 code units.
  function sliceUtf8Bytes(raw, maxBytes) {
    const text = raw === undefined || raw === null ? "" : String(raw);
    let total = 0;
    for (const ch of text) {
      total += charByteLength(ch);
      if (total > maxBytes) break;
    }
    if (total <= maxBytes) return text;
    let out = "", used = 0;
    for (const ch of text) {
      const bytes = charByteLength(ch);
      if (used + bytes > maxBytes) break;
      out += ch;
      used += bytes;
    }
    return out;
  }
  function isNoteId(raw) {
    if (typeof raw === "number") return Number.isInteger(raw) && raw >= 1 && raw <= MAX_NOTE_ID;
    if (typeof raw !== "string" || !/^[0-9]+$/.test(raw)) return false;
    const id = Number(raw);
    return Number.isSafeInteger(id) && id >= 1 && id <= MAX_NOTE_ID;
  }
  const currentDefaultAuthor = () => host.__CONSORSOFFICE_DOC_OPTIONS__?.userName?.() || DEFAULT_AUTHOR;
  const currentDefaultInitials = () => host.__CONSORSOFFICE_DOC_OPTIONS__?.userInitials?.() || "";
  const nowIso = () => new Date().toISOString();
  const sanitizeMeta = (raw, fallback, maxLen = 256) => String(raw ?? "").trim().slice(0, maxLen) || fallback;
  const tagOf = (el) => (el?.tagName || "").toUpperCase();
  const childIdx = (el) => Array.prototype.indexOf.call(el.parentElement.childNodes, el);
  const isLoneBrBlock = (b) => b?.childNodes?.length === 1 && tagOf(b.firstChild) === "BR";

  function isNoteOrMetaSection(el) {
    if (!el || el.nodeType !== 1) return false;
    if (tagOf(el) === "FOOTER" || el.id === "hwp-manuscript-preview") return true;
    const ds = el.dataset;
    return Boolean(ds && (ds.eoNotes !== undefined || ds.eoComments !== undefined || ds.eoHf !== undefined));
  }
  function insideNoteOrMeta(root, node) {
    for (let cur = node?.nodeType === 1 ? node : node?.parentElement; cur && cur !== root; cur = cur.parentElement) {
      if (isNoteOrMetaSection(cur)) return true;
    }
    return false;
  }
  function firstTrailingAnchor(root, stopAtEndnote, stopAtComments) {
    for (const child of Array.from(root.children || [])) {
      const ds = child.dataset || {};
      if ((stopAtEndnote && ds.eoNotes === "endnote") || (stopAtComments && ds.eoComments !== undefined)) return child;
      if (ds.eoHf !== undefined || child.id === "hwp-manuscript-preview" || tagOf(child) === "FOOTER") return child;
    }
    return null;
  }
  function ensureBodyParagraph(root) {
    const doc = root.ownerDocument;
    for (let i = 0; i < root.children.length; i += 1) {
      const el = root.children[i];
      if (isNoteOrMetaSection(el) || el.classList?.contains("eo-doc-toc")) continue;
      if (BODY_BLOCK_TAGS.has(tagOf(el))) return el;
      const nested = el.querySelector?.("li, td, th, p");
      if (nested) return nested;
    }
    const p = doc.createElement("p");
    p.appendChild(doc.createElement("br"));
    root.insertBefore(p, Array.from(root.children || []).find(isNoteOrMetaSection) ?? null);
    return p;
  }
  function enclosingBodyBlock(root, node) {
    for (let cur = node?.nodeType === 1 ? node : node?.parentElement; cur && cur !== root; cur = cur.parentElement) {
      const tag = tagOf(cur);
      if (tag === "TD" || tag === "TH" || tag === "LI" || BODY_BLOCK_TAGS.has(tag)) return cur;
    }
    return null;
  }

  function resolveBodyPoint(root, range, atStart = false) {
    const node = atStart ? range?.startContainer : range?.endContainer;
    const offset = atStart ? range?.startOffset : range?.endOffset;
    if (node && root.contains(node) && node !== root && !insideNoteOrMeta(root, node)) {
      const block = enclosingBodyBlock(root, node);
      if (block) return { block, node, offset: Number(offset) || 0 };
    }
    const block = ensureBodyParagraph(root);
    if (isLoneBrBlock(block)) return { block, node: block, offset: 0 };
    const last = block.lastChild;
    return last?.nodeType === 3 ? { block, node: last, offset: last.data.length } : { block, node: block, offset: block.childNodes.length };
  }

  function insertNodeAtPoint(point, newNode) {
    const { block, node, offset } = point;
    if (isLoneBrBlock(block)) block.replaceChildren();
    if (node.nodeType === 3) {
      if (offset > 0 && offset < node.data.length) node.splitText(offset).before(newNode);
      else if (offset <= 0) node.before(newNode);
      else node.parentElement.insertBefore(newNode, node.nextSibling ?? null);
      return;
    }
    const target = block.contains(node) ? node : block;
    target.insertBefore(newNode, target.childNodes[offset] ?? null);
  }

  function isolateInline(node, container) {
    let cur = node;
    while (cur.parentElement && cur.parentElement !== container) {
      const parent = cur.parentElement;
      const siblings = Array.from(parent.childNodes);
      const at = siblings.indexOf(cur);
      for (const [slice, ref] of [[siblings.slice(0, at), parent], [siblings.slice(at + 1), parent.nextSibling ?? null]]) {
        if (!slice.length) continue;
        const copy = parent.cloneNode(false);
        slice.forEach((n) => copy.appendChild(n));
        parent.parentElement.insertBefore(copy, ref);
      }
      cur = parent;
    }
    return cur;
  }

  function ensureSection(root, sel, anchor, setup) {
    let sec = root.querySelector(sel);
    if (!sec) { sec = root.ownerDocument.createElement("section"); setup(sec); root.insertBefore(sec, anchor); }
    else if (anchor && sec.nextSibling !== anchor) root.insertBefore(sec, anchor);
    return sec;
  }

  const ensureNotesSection = (root, kind) => ensureSection(root, `:scope > section[data-eo-notes="${kind}"]`, firstTrailingAnchor(root, kind === "footnote", true), (s) => {
    s.className = "eo-doc-notes eo-doc-" + kind;
    s.dataset.eoNotes = kind;
  });

  const ensureCommentsSection = (root) => {
    const sec = ensureSection(root, ":scope > section[data-eo-comments]", firstTrailingAnchor(root, false, false), (s) => { s.dataset.eoComments = ""; });
    sec.hidden = true;
    return sec;
  };

  function nextNoteId(root, kind) {
    let maxId = 0;
    const refs = root.querySelectorAll(`sup.eo-note-ref[data-eo-note-kind="${kind}"]`);
    if (refs.length >= MAX_NOTES) return 0;
    for (const r of refs) maxId = Math.max(maxId, isNoteId(r.dataset.eoNoteId) ? Number(r.dataset.eoNoteId) : 0);
    for (const it of root.querySelectorAll(`section[data-eo-notes="${kind}"] .eo-doc-note-item`)) maxId = Math.max(maxId, isNoteId(it.dataset.eoNoteId) ? Number(it.dataset.eoNoteId) : 0);
    return maxId + 1;
  }

  function buildNoteItem(doc, id, numLabel, text) {
    const item = Object.assign(doc.createElement("div"), { className: "eo-doc-note-item" });
    item.dataset.eoNoteId = String(id);
    const num = Object.assign(doc.createElement("span"), { className: "eo-doc-note-num", textContent: numLabel });
    num.setAttribute("contenteditable", "false");
    const body = Object.assign(doc.createElement("p"), { className: "eo-doc-note-body" });
    const clean = text === undefined || text === null ? "" : sliceUtf8Bytes(text, MAX_TEXT_BYTES);
    body.appendChild(clean.length > 0 ? doc.createTextNode(clean) : doc.createElement("br"));
    item.replaceChildren(num, body);
    return item;
  }

  function syncNotesDom(root) {
    if (!root) return;
    const doc = root.ownerDocument;
    const byKind = { footnote: [], endnote: [] };
    const walk = (node) => {
      for (const child of node.childNodes || []) {
        if (child.nodeType !== 1 || isNoteOrMetaSection(child)) continue;
        if (tagOf(child) === "SUP" && child.classList?.contains("eo-note-ref") && NOTE_KIND_SET.has(child.dataset?.eoNoteKind)) byKind[child.dataset.eoNoteKind].push(child);
        else walk(child);
      }
    };
    walk(root);
    for (const kind of NOTE_KINDS) {
      const refs = byKind[kind];
      if (!refs.length) { root.querySelector(`:scope > section[data-eo-notes="${kind}"]`)?.remove(); continue; }
      const sec = ensureNotesSection(root, kind);
      const itemMap = new Map();
      let maxId = 0;
      for (const item of Array.from(sec.children)) {
        const id = item.classList?.contains("eo-doc-note-item") && isNoteId(item.dataset?.eoNoteId) ? Number(item.dataset.eoNoteId) : NaN;
        if (Number.isInteger(id) && id >= 1 && !itemMap.has(id)) { itemMap.set(id, item); maxId = Math.max(maxId, id); } else item.remove();
      }
      for (const ref of refs) maxId = Math.max(maxId, isNoteId(ref.dataset?.eoNoteId) ? Number(ref.dataset.eoNoteId) : 0);
      const seen = new Set();
      const settings = noteSettings(root, kind);
      let groupKey = null;
      let groupOffset = 0;
      refs.forEach((ref, idx) => {
        let id = isNoteId(ref.dataset?.eoNoteId) ? Number(ref.dataset.eoNoteId) : NaN;
        if (!Number.isInteger(id) || id < 1 || seen.has(id)) { id = ++maxId; ref.dataset.eoNoteId = String(id); }
        seen.add(id);
        let number;
        if (settings.numbering === "continuous") {
          number = settings.start + idx;
        } else {
          const group = noteNumberFor(root, ref, idx, settings);
          if (group.key !== groupKey) { groupKey = group.key; groupOffset = 0; }
          number = settings.start + groupOffset;
          groupOffset += 1;
        }
        const numText = noteLabel(number, settings.format);
        if (ref.textContent !== numText) ref.textContent = numText;
        let item = itemMap.get(id);
        if (!item) { item = buildNoteItem(doc, id, numText, ""); itemMap.set(id, item); }
        else { const numEl = item.querySelector(".eo-doc-note-num"); if (numEl && numEl.textContent !== numText) numEl.textContent = numText; }
        if (sec.children[idx] !== item) sec.insertBefore(item, sec.children[idx] ?? null);
      });
      for (const [id, item] of itemMap.entries()) if (!seen.has(id)) item.remove();
    }
  }

  function insertNoteDom(root, range, kind, initialText) {
    if (!root || !NOTE_KIND_SET.has(kind)) return { changed: false };
    const id = nextNoteId(root, kind);
    if (id <= 0) return { changed: false };
    const doc = root.ownerDocument;
    const sup = doc.createElement("sup");
    sup.className = "eo-note-ref";
    sup.setAttribute("contenteditable", "false");
    sup.dataset.eoNoteKind = kind;
    sup.dataset.eoNoteId = String(id);
    sup.textContent = "1)";
    insertNodeAtPoint(resolveBodyPoint(root, range, false), sup);
    const item = buildNoteItem(doc, id, "1)", initialText);
    ensureNotesSection(root, kind).appendChild(item);
    syncNotesDom(root);
    return { changed: true, id, kind, refEl: sup, bodyEl: item.querySelector(".eo-doc-note-body") };
  }

  function wrapIsolatedRange(isolated, wrapper) {
    const tops = isolated.texts.map((t) => isolateInline(t, isolated.container));
    const last = tops.at(-1);
    let node = tops[0];
    node.before(wrapper);
    for (;;) { const next = node.nextSibling ?? null; wrapper.appendChild(node); if (node === last) break; node = next; }
  }

  function addCommentDom(root, range, text, author, date) {
    const cleanText = String(text ?? "").trim().slice(0, MAX_TEXT_CHARS);
    if (!root || !cleanText) return { changed: false };
    let maxId = 0;
    let count = 0;
    for (const el of root.querySelectorAll("[data-eo-comment-id]")) { maxId = Math.max(maxId, Number(el.dataset.eoCommentId) || 0); if (tagOf(el) === "ARTICLE") count += 1; }
    if (count >= MAX_COMMENTS) return { changed: false };
    const id = maxId + 1;
    const doc = root.ownerDocument;
    const R = host.__CONSORSOFFICE_DOC_RUNS__;
    const span = doc.createElement("span");
    span.className = "eo-comment-range";
    span.dataset.eoCommentId = String(id);
    const hasSel = range && !range.collapsed && root.contains(range.startContainer) && !insideNoteOrMeta(root, range.startContainer);
    const isolated = hasSel ? R?.isolateRangeText(root, range) : null;
    if (isolated?.texts.length) wrapIsolatedRange(isolated, span);
    else {
      const pt = resolveBodyPoint(root, range, true);
      const word = range?.collapsed && R ? R.wordRangeAt(root, pt.node, pt.offset) : null;
      const isolatedWord = word ? R.isolateRangeText(root, word) : null;
      if (isolatedWord?.texts.length) wrapIsolatedRange(isolatedWord, span);
      else { span.classList.add("eo-comment-point"); span.setAttribute("contenteditable", "false"); insertNodeAtPoint(pt, span); }
    }
    const article = doc.createElement("article");
    article.dataset.eoCommentId = String(id);
    article.dataset.eoAuthor = sanitizeMeta(author, currentDefaultAuthor(), 128);
    const init = currentDefaultInitials();
    if (init) article.dataset.eoInitials = init;
    article.dataset.eoDate = sanitizeMeta(date, nowIso(), 64);
    article.textContent = cleanText;
    ensureCommentsSection(root).appendChild(article);
    return { changed: true, id, span };
  }

  function deleteCommentDom(root, id) {
    const numId = Number(id);
    if (!root || !Number.isInteger(numId) || numId < 1) return { changed: false };
    const R = host.__CONSORSOFFICE_DOC_RUNS__;
    const spans = root.querySelectorAll(`span.eo-comment-range[data-eo-comment-id="${numId}"]`);
    const articles = root.querySelectorAll(`section[data-eo-comments] article[data-eo-comment-id="${numId}"]`);
    if (!spans.length && !articles.length) return { changed: false };
    const containers = new Set();
    for (const sp of spans) {
      if (sp.parentElement && R) containers.add(R.containerOf(sp.parentElement, root));
      if (!sp.classList?.contains("eo-comment-point")) while (sp.firstChild) sp.before(sp.firstChild);
      sp.remove();
    }
    containers.forEach((c) => { if (root.contains(c)) R.normalizeContainer(c); });
    for (const art of articles) art.remove();
    const sec = root.querySelector(":scope > section[data-eo-comments]");
    if (sec && !sec.children.length) sec.remove();
    return { changed: true };
  }

  function syncCommentsDom(root) {
    if (!root) return [];
    const quotes = new Map();
    const order = [];
    for (const sp of root.querySelectorAll("span.eo-comment-range[data-eo-comment-id]")) {
      if (insideNoteOrMeta(root, sp)) continue;
      const id = Number(sp.dataset.eoCommentId);
      if (!Number.isInteger(id) || id < 1) continue;
      if (!quotes.has(id)) { quotes.set(id, ""); order.push(id); }
      if (sp.textContent) quotes.set(id, quotes.get(id) + sp.textContent);
    }
    const sec = root.querySelector(":scope > section[data-eo-comments]");
    if (!sec) return [];
    const byId = new Map();
    for (const art of Array.from(sec.children)) {
      const id = Number(art.dataset?.eoCommentId);
      if (!Number.isInteger(id) || !quotes.has(id) || byId.has(id)) art.remove(); else byId.set(id, art);
    }
    if (!sec.children.length) { sec.remove(); return []; }
    return order.filter((id) => byId.has(id)).map((id) => {
      const art = byId.get(id);
      return { id, author: art.dataset.eoAuthor || DEFAULT_AUTHOR, initials: art.dataset.eoInitials || "", date: art.dataset.eoDate || "", text: art.textContent || "", quote: quotes.get(id) || "" };
    });
  }

  function nextRevId(root) {
    let maxId = 0;
    const all = root.querySelectorAll("[data-eo-rev-id]");
    if (all.length >= MAX_REVISIONS) return 0;
    for (const el of all) maxId = Math.max(maxId, Number(el.dataset.eoRevId) || 0);
    return maxId + 1;
  }

  function ancestorRev(node, root, tagUpper) {
    for (let cur = node?.nodeType === 1 ? node : node?.parentElement; cur && cur !== root; cur = cur.parentElement) {
      if (tagOf(cur) === tagUpper && cur.dataset?.eoRevId !== undefined) return cur;
    }
    return null;
  }

  function edgeTextInside(el, doc, atEnd) {
    const step = atEnd ? -1 : 1;
    for (let i = atEnd ? el.childNodes.length - 1 : 0; i >= 0 && i < el.childNodes.length; i += step) {
      const c = el.childNodes[i];
      if (c.nodeType === 3) return c;
      if (c.nodeType === 1 && c.getAttribute?.("contenteditable") !== "false") return edgeTextInside(c, doc, atEnd);
    }
    const fresh = doc.createTextNode("");
    if (atEnd) el.appendChild(fresh); else el.insertBefore(fresh, el.firstChild ?? null);
    return fresh;
  }

  function stepCharInBlock(block, node, offset, dir) {
    const R = host.__CONSORSOFFICE_DOC_RUNS__;
    const entries = [];
    const walk = (cur) => {
      for (const child of cur.childNodes || []) {
        if (child.nodeType === 3 && child.data.length > 0) entries.push(child);
        else if (child.nodeType === 1 && child.getAttribute?.("contenteditable") !== "false" && !child.hidden && !(tagOf(child) === "DEL" && child.dataset?.eoRevId !== undefined)) walk(child);
      }
    };
    walk(block);
    const backLen = (s, end) => (end >= 2 && s.codePointAt(end - 2) > 0xffff ? 2 : 1);
    const fwdLen = (s, start) => (s.codePointAt(start) > 0xffff ? 2 : 1);
    for (let i = 0; i < entries.length; i += 1) {
      const t = entries[i];
      const len = t.data.length;
      if (dir < 0) {
        if (t === node && offset > 0) return { node: t, start: offset - backLen(t.data, offset), end: offset };
        const cmpEnd = R ? R.comparePoints(block, t, len, node, offset) : 0;
        const cmpStart = R ? R.comparePoints(block, t, 0, node, offset) : 0;
        if (cmpEnd <= 0 && (i === entries.length - 1 || (R && R.comparePoints(block, entries[i + 1], 0, node, offset) >= 0))) return { node: t, start: len - backLen(t.data, len), end: len };
        if (cmpStart < 0 && cmpEnd > 0) return { node: t, start: Math.max(0, offset - backLen(t.data, offset)), end: offset };
      } else {
        if (t === node && offset < len) return { node: t, start: offset, end: Math.min(len, offset + fwdLen(t.data, offset)) };
        if ((R ? R.comparePoints(block, t, 0, node, offset) : 0) >= 0) return { node: t, start: 0, end: Math.min(len, fwdLen(t.data, 0)) };
      }
    }
    return null;
  }

  function makeRevEl(doc, tag, id, author, date) {
    const el = Object.assign(doc.createElement(tag), { className: tag === "del" ? "eo-rev-del" : "eo-rev-ins" });
    Object.assign(el.dataset, { eoRevId: String(id), eoRevAuthor: author, eoRevDate: date });
    const init = currentDefaultInitials();
    if (init) el.dataset.eoRevInitials = init;
    return el;
  }

  function markRangeDeletedDom(root, range, author, date) {
    const isolated = host.__CONSORSOFFICE_DOC_RUNS__?.isolateRangeText(root, range);
    if (!isolated?.texts.length) return { changed: false };
    const doc = root.ownerDocument;
    const revAuthor = sanitizeMeta(author, currentDefaultAuthor(), 128);
    const revDate = sanitizeMeta(date, nowIso(), 64);
    const block = enclosingBodyBlock(root, isolated.container) || isolated.container;
    let revId = 0;
    let lastAnchor = null;
    for (const t of isolated.texts) {
      const inDel = ancestorRev(t, root, "DEL");
      if (inDel) { lastAnchor = inDel; continue; }
      const inIns = ancestorRev(t, root, "INS");
      if (inIns) {
        const parent = inIns.parentElement;
        const idx = childIdx(inIns);
        t.remove();
        if (!inIns.textContent) { inIns.remove(); lastAnchor = { parent, offset: idx }; } else lastAnchor = inIns;
        continue;
      }
      if (!revId) revId = nextRevId(root);
      if (revId <= 0) break;
      const top = isolateInline(t, isolated.container);
      const prev = top.previousSibling;
      if (prev?.nodeType === 1 && tagOf(prev) === "DEL" && Number(prev.dataset?.eoRevId) === revId) { prev.appendChild(top); lastAnchor = prev; }
      else { const del = makeRevEl(doc, "del", revId, revAuthor, revDate); top.before(del); del.appendChild(top); lastAnchor = del; }
    }
    if (!block.childNodes.length) { block.appendChild(doc.createElement("br")); return { changed: true, caret: { node: block, offset: 0 } }; }
    if (lastAnchor?.parent) return { changed: true, caret: { node: lastAnchor.parent, offset: lastAnchor.offset } };
    if (lastAnchor?.parentElement) return { changed: true, id: revId || undefined, caret: { node: lastAnchor.parentElement, offset: childIdx(lastAnchor) + 1 } };
    return { changed: true };
  }

  function recordDeletionDom(root, range, dir, author, date) {
    if (!root) return { changed: false };
    if (range && !range.collapsed && root.contains(range.startContainer) && !insideNoteOrMeta(root, range.startContainer)) return markRangeDeletedDom(root, range, author, date);
    const pt = resolveBodyPoint(root, range, true);
    const step = stepCharInBlock(pt.block, pt.node, pt.offset, dir < 0 ? -1 : 1);
    if (!step) return { changed: false };
    const doc = root.ownerDocument;
    const { node: t, start, end } = step;
    const inIns = ancestorRev(t, root, "INS");
    if (inIns) {
      t.data = t.data.slice(0, start) + t.data.slice(end);
      if (!inIns.textContent) {
        const parent = inIns.parentElement;
        const idx = childIdx(inIns);
        inIns.remove();
        if (!pt.block.childNodes.length) { pt.block.appendChild(doc.createElement("br")); return { changed: true, caret: { node: pt.block, offset: 0 } }; }
        return { changed: true, caret: { node: parent, offset: idx } };
      }
      if (!t.data.length) { const parent = t.parentElement; const idx = childIdx(t); t.remove(); return { changed: true, caret: { node: parent, offset: idx } }; }
      return { changed: true, caret: { node: t, offset: start } };
    }
    const revAuthor = sanitizeMeta(author, currentDefaultAuthor(), 128);
    const revDate = sanitizeMeta(date, nowIso(), 64);
    const deleted = t.data.slice(start, end);
    const beforeStr = t.data.slice(0, start);
    const afterStr = t.data.slice(end);
    const parent = t.parentElement;
    let refAfter = t.nextSibling ?? null;
    if (beforeStr && afterStr) { t.data = beforeStr; refAfter = doc.createTextNode(afterStr); parent.insertBefore(refAfter, t.nextSibling ?? null); }
    else if (beforeStr) t.data = beforeStr;
    else if (afterStr) { t.data = afterStr; refAfter = t; }
    else t.remove();
    const prevSib = refAfter ? refAfter.previousSibling : parent.lastChild;
    if (dir < 0 && refAfter?.nodeType === 1 && tagOf(refAfter) === "DEL" && refAfter.dataset?.eoRevAuthor === revAuthor) {
      const ft = edgeTextInside(refAfter, doc, false);
      ft.data = deleted + ft.data;
      return { changed: true, id: Number(refAfter.dataset.eoRevId), caret: { node: parent, offset: childIdx(refAfter) } };
    }
    if (dir > 0 && prevSib?.nodeType === 1 && tagOf(prevSib) === "DEL" && prevSib.dataset?.eoRevAuthor === revAuthor) {
      edgeTextInside(prevSib, doc, true).data += deleted;
      return { changed: true, id: Number(prevSib.dataset.eoRevId), caret: { node: parent, offset: childIdx(prevSib) + 1 } };
    }
    const id = nextRevId(root);
    if (id <= 0) return { changed: false };
    const del = makeRevEl(doc, "del", id, revAuthor, revDate);
    del.appendChild(doc.createTextNode(deleted));
    parent.insertBefore(del, refAfter);
    const delIdx = childIdx(del);
    return { changed: true, id, caret: { node: parent, offset: dir < 0 ? delIdx : delIdx + 1 } };
  }

  function recordInsertionDom(root, range, text, author, date) {
    const str = String(text ?? "").slice(0, MAX_TEXT_CHARS);
    if (!root || !str.length) return { changed: false };
    const doc = root.ownerDocument;
    const revAuthor = sanitizeMeta(author, currentDefaultAuthor(), 128);
    const revDate = sanitizeMeta(date, nowIso(), 64);
    let working = range;
    if (working && !working.collapsed && root.contains(working.startContainer) && !insideNoteOrMeta(root, working.startContainer)) {
      const delRes = markRangeDeletedDom(root, working, revAuthor, revDate);
      if (delRes.caret) working = { startContainer: delRes.caret.node, startOffset: delRes.caret.offset, endContainer: delRes.caret.node, endOffset: delRes.caret.offset, collapsed: true };
    }
    let pt = resolveBodyPoint(root, working, false);
    const inDel = ancestorRev(pt.node, root, "DEL");
    if (inDel?.parentElement) pt = { block: pt.block, node: inDel.parentElement, offset: childIdx(inDel) + 1 };
    const inIns = ancestorRev(pt.node, root, "INS");
    if (inIns && (!author || inIns.dataset.eoRevAuthor === revAuthor)) {
      if (pt.node.nodeType === 3) {
        pt.node.data = pt.node.data.slice(0, pt.offset) + str + pt.node.data.slice(pt.offset);
        return { changed: true, id: Number(inIns.dataset.eoRevId), caret: { node: pt.node, offset: pt.offset + str.length } };
      }
      const lt = edgeTextInside(inIns, doc, true);
      lt.data += str;
      return { changed: true, id: Number(inIns.dataset.eoRevId), caret: { node: lt, offset: lt.data.length } };
    }
    const adjIns = pt.node.nodeType === 1 ? pt.node.childNodes[pt.offset - 1] : pt.offset === 0 ? pt.node.previousSibling : null;
    if (adjIns?.nodeType === 1 && tagOf(adjIns) === "INS" && adjIns.dataset?.eoRevId !== undefined && (!author || adjIns.dataset.eoRevAuthor === revAuthor)) {
      const lt = edgeTextInside(adjIns, doc, true);
      lt.data += str;
      return { changed: true, id: Number(adjIns.dataset.eoRevId), caret: { node: lt, offset: lt.data.length } };
    }
    const id = nextRevId(root);
    if (id <= 0) return { changed: false };
    const ins = makeRevEl(doc, "ins", id, revAuthor, revDate);
    const tn = doc.createTextNode(str);
    ins.appendChild(tn);
    insertNodeAtPoint(pt, ins);
    return { changed: true, id, caret: { node: tn, offset: str.length } };
  }

  function resolveRevisionsDom(root, targetId, accept) {
    if (!root) return { changed: false };
    const R = host.__CONSORSOFFICE_DOC_RUNS__;
    const wantedId = targetId === null ? null : Number(targetId);
    if (wantedId !== null && (!Number.isInteger(wantedId) || wantedId < 1)) return { changed: false };
    const all = Array.from(root.querySelectorAll("ins[data-eo-rev-id], del[data-eo-rev-id]")).filter((el) => {
      const id = Number(el.dataset.eoRevId);
      return Number.isInteger(id) && id >= 1 && (wantedId === null || id === wantedId);
    });
    if (!all.length) return { changed: false };
    const containers = new Set();
    const blocks = new Set();
    for (const el of all) {
      const parent = el.parentElement;
      if (!parent) continue;
      if (R) containers.add(R.containerOf(parent, root));
      const blk = enclosingBodyBlock(root, parent);
      if (blk) blocks.add(blk);
      if ((accept && tagOf(el) === "INS") || (!accept && tagOf(el) !== "INS")) while (el.firstChild) el.before(el.firstChild);
      el.remove();
    }
    containers.forEach((c) => { if (root.contains(c)) R.normalizeContainer(c); });
    blocks.forEach((b) => { if (root.contains(b) && !b.childNodes.length) b.appendChild(root.ownerDocument.createElement("br")); });
    syncNotesDom(root);
    syncCommentsDom(root);
    return { changed: true };
  }

  // ---- moving between notes (PD-446): 참조 ▸ 각주 ▸ 다음 각주, 이전 각주, 다음 미주, 이전 미주 and 메모 표시

  const isNoteRef = (el) => el?.nodeType === 1 && tagOf(el) === "SUP" && el.classList.contains("eo-note-ref") && NOTE_KIND_SET.has(el.dataset?.eoNoteKind);
  const noteRefsOf = (root, kind) => Array.from(root.querySelectorAll("sup.eo-note-ref")).filter((r) => r.dataset.eoNoteKind === kind && !insideNoteOrMeta(root, r));

  // The note references of `kind` that come before the point `(node, offset)`, one walk over the document in order.
  function noteRefsBefore(root, node, offset, kind) {
    let count = 0;
    const walk = (el) => {
      const kids = el.childNodes;
      for (let i = 0; i < kids.length; i += 1) {
        if (el === node && i === offset) return true;
        const child = kids[i];
        if (child === node && child.nodeType === 3) return true;
        if (child.nodeType !== 1) continue;
        if (isNoteRef(child) && child.dataset.eoNoteKind === kind) count += 1;
        if (walk(child)) return true;
      }
      return el === node;
    };
    walk(root);
    return count;
  }

  const noteItemOf = (root, node) => {
    for (let el = node?.nodeType === 1 ? node : node?.parentElement; el && el !== root; el = el.parentElement) {
      if (el.classList?.contains("eo-doc-note-item") && el.parentElement?.dataset?.eoNotes) return el;
    }
    return null;
  };
  const refOfItem = (root, item) => root.querySelector(`sup.eo-note-ref[data-eo-note-kind="${item.parentElement.dataset.eoNotes}"][data-eo-note-id="${item.dataset.eoNoteId}"]`);
  const itemOfRef = (root, ref) => root.querySelector(`section[data-eo-notes="${ref.dataset.eoNoteKind}"] .eo-doc-note-item[data-eo-note-id="${ref.dataset.eoNoteId}"]`);

  // The place just after a reference: `{ node, offset }`.
  const pointAfterRef = (ref) => ({ node: ref.parentElement, offset: Array.prototype.indexOf.call(ref.parentElement.childNodes, ref) + 1 });

  // The reference after (`dir` 1) or before (-1) the point, of one kind; null when there is none. A point inside a note counts as
  // the place of that note's reference, and one right behind a reference is not "before" it again.
  function adjacentNoteRef(root, node, offset, kind, dir) {
    const refs = noteRefsOf(root, kind);
    let point = { node, offset };
    const item = noteItemOf(root, node);
    const own = item && refOfItem(root, item);
    if (own?.parentElement) point = pointAfterRef(own);
    const before = noteRefsBefore(root, point.node, point.offset, kind);
    if (dir > 0) return refs[before] ?? null;
    let i = before - 1;
    const behind = refs[i];
    const justAfter = behind?.parentElement && (point.node === behind.parentElement ? point.offset === pointAfterRef(behind).offset : point.node.nodeType === 3 && point.offset === 0 && point.node.previousSibling === behind);
    if (justAfter) i -= 1;
    return i >= 0 ? refs[i] : null;
  }

  // 메모 표시: from a reference to its text, from the text back to the reference; from anywhere else to the text of the first
  // footnote (the first endnote when there is no footnote). `{ kind: "body" | "ref", el }` or null when the document has no note.
  function showNotesTarget(root, node, offset = 0) {
    const item = noteItemOf(root, node);
    const own = item && refOfItem(root, item);
    if (own) return { kind: "ref", el: own };
    // The reference the caret is in, right behind or right before.
    const beside = (() => {
      for (let el = node?.nodeType === 1 ? node : node?.parentElement; el && el !== root; el = el.parentElement) if (isNoteRef(el)) return el;
      const around = node?.nodeType === 1
        ? [node.childNodes[offset - 1], node.childNodes[offset]]
        : [offset === 0 ? node?.previousSibling : null, offset === node?.data?.length ? node.nextSibling : null];
      return around.find(isNoteRef) ?? null;
    })();
    const ref = beside ?? noteRefsOf(root, "footnote")[0] ?? noteRefsOf(root, "endnote")[0];
    const target = ref && itemOfRef(root, ref)?.querySelector(".eo-doc-note-body");
    return target ? { kind: "body", el: target } : null;
  }

  host.__CONSORSOFFICE_DOC_NOTES__ = {
    NOTE_KINDS, NOTE_KIND_SET, NOTE_FORMAT_SET, NOTE_NUMBERING_SET, DEFAULT_AUTHOR, MAX_NOTES, MAX_NOTES_TOTAL, MAX_NOTE_ID, MAX_COMMENTS, MAX_TEXT_CHARS, MAX_TEXT_BYTES,
    sliceUtf8Bytes, isNoteId,
    isNoteOrMetaSection, insideNoteOrMeta, syncNotesDom, insertNoteDom, noteSettings, writeNoteSettings, formatNoteNumber, noteLabel,
    adjacentNoteRef, showNotesTarget, pointAfterRef,
    addCommentDom, deleteCommentDom, syncCommentsDom,
    recordInsertionDom, recordDeletionDom, resolveRevisionsDom,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
