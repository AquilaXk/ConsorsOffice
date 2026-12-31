(function (host) {
  "use strict";

  // 항목 표시, 색인 삽입 and 색인 업데이트 of the word processor window: an entry mark is the inline field `XE "항목"` (a
  // `항목:하위 항목` text makes a second level) with no result; the index is the block of the marks sorted by Korean rules,
  // grouped under a letter line (the first consonant of a Korean entry, the letter of a Latin one) with the pages the marks
  // are on, saved as the field `INDEX \e "<tab>" \h "A" \c "<columns>" \z "1042"` (ECMA-376-1 17.16.5.30 and 17.16.5.76; the
  // engine's `RichTocSource::Index`). Reuse (구현 원칙): (1) `Intl.Collator` of the platform sorts; no library does the rest;
  // (2) the field insertion, the dialog kit, the block and the page layer are the word window's (`doc-word-fields.js`,
  // `doc-gen-list.js`, `doc-pages.js`); (3) the grouping and the lines are plain code. One pass reads the marks and one sort
  // orders the entries; a page is a lookup in the page layer's table.

  const G = () => host.__CONSORSOFFICE_DOC_GEN_LIST__;
  const F = () => host.__CONSORSOFFICE_DOC_WORD_FIELDS__;
  const MARK_SELECTOR = '[data-eo-field-code^="XE"]';
  const LEVEL_SEPARATOR = ":";
  // The engine keeps an instruction of at most 256 bytes: `XE ""` and the text.
  const MAX_TEXT_BYTES = 240;
  const MAX_SELECTION_CHARS = 80;
  const MAX_MARK_ALL = 500;
  const VALID_INDEX_TYPES = new Set(["indented", "runin"]);
  const VALID_INDEX_LEADERS = new Set(["none", "dot", "hyphen", "underscore"]);
  const VALID_INDEX_FORMATS = new Set(["template", "classic", "fancy", "modern", "bulleted", "formal", "simple"]);
  const VALID_INDEX_LANGS = new Set(["ko", "en-US", "ja", "zh"]);
  // The reference app's language ids of the `\z` switch (the engine's default is Korean 1042).
  const INDEX_LANG_IDS = { ko: "1042", "en-US": "1033", ja: "1041", zh: "2052" };
  const INDEX_LANG_BY_ID = { 1042: "ko", 1033: "en-US", 1041: "ja", 2052: "zh" };
  const MAIN_ROLE = 1;
  const SUB_ROLE = 2;
  const LETTER_ROLE = 10;
  const SYMBOL_GROUP = "기호";
  const CHOSEONG = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ";
  const PLAIN_CONSONANT = { ㄲ: "ㄱ", ㄸ: "ㄷ", ㅃ: "ㅂ", ㅆ: "ㅅ", ㅉ: "ㅈ" };
  const HANGUL_FIRST = 0xac00;
  const HANGUL_LAST = 0xd7a3;
  const HANGUL_PER_CHOSEONG = 588;
  const MSG_NO_MARKS = "색인 항목 없음";
  const MSG_TOO_MANY = "색인 항목 수 초과";
  const MSG_NO_INDEX = "색인 없음";
  const MSG_EMPTY = "주 항목을 입력하세요";
  const MSG_LONG = "항목이 너무 깁니다";
  const MSG_COLON = "주 항목과 하위 항목에는 콜론(:)을 쓸 수 없습니다";
  const MSG_NO_PLACE = "본문에서 삽입할 위치를 먼저 선택하세요";
  const MSG_CONTROL = "사용할 수 없는 문자가 있습니다";
  const MSG_NO_CONCORDANCE = "자동 표시 항목 없음";
  const MAX_CONCORDANCE_ENTRIES = 200;

  const UTF8_ENCODER = typeof TextEncoder === "function" ? new TextEncoder() : null;
  const bytes = (text) => (UTF8_ENCODER ? UTF8_ENCODER.encode(text).length : String(text).length * 3);
  const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/;
  const clean = (text) => (typeof text === "string" ? text : "").replaceAll(/\s+/g, " ").replaceAll('"', "'").trim();
  const inBody = (el) => !el.closest("[data-eo-notes], [data-eo-comments], [data-eo-hf], nav.eo-doc-toc");

  // The switches of an index field as tokens (a quoted text stays one token); `\r` is the run-in form.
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
  const isRuninToken = (token) => !token.startsWith('"') && token.toLowerCase() === "\\r";
  const hasRuninSwitch = (switches) => switchTokens(switches).some(isRuninToken);
  function setRuninSwitch(switches, on) {
    const tokens = switchTokens(switches);
    const has = tokens.some(isRuninToken);
    if (on === has) return typeof switches === "string" && switches.trim() !== "" ? switches : undefined;
    const kept = tokens.filter((token) => !isRuninToken(token));
    if (on) kept.push("\\r");
    return kept.length > 0 ? kept.join(" ") : undefined;
  }
  // The argument after `name` (quoted, as the field instruction writes `\z "1042"`), or null.
  function switchArgument(tokens, name) {
    for (let i = 0; i < tokens.length; i += 1) {
      if (tokens[i].toLowerCase() !== name) continue;
      const next = tokens[i + 1];
      if (typeof next !== "string" || next.startsWith("\\")) return "";
      return next.startsWith('"') && next.endsWith('"') ? next.slice(1, -1).replaceAll(/\\(.)/g, "$1") : next;
    }
    return null;
  }
  // Sets or removes `name` and its quoted argument, leaving the other switches as they were.
  function setSwitchArgument(switches, name, value) {
    const tokens = switchTokens(switches);
    const kept = [];
    for (let i = 0; i < tokens.length; i += 1) {
      if (tokens[i].toLowerCase() !== name) { kept.push(tokens[i]); continue; }
      if (i + 1 < tokens.length && !tokens[i + 1].startsWith("\\")) i += 1;
    }
    if (value !== null && value !== undefined && value !== "") kept.push(name, '"' + String(value).replaceAll("\\", "\\\\").replaceAll('"', "'") + '"');
    return kept.length > 0 ? kept.join(" ") : undefined;
  }

  // The text of a selection: the slice of a text node when it is inside one, else what the range reports.
  const selectedText = (range) =>
    range.startContainer === range.endContainer && range.startContainer.nodeType === 3
      ? String(range.startContainer.data).slice(range.startOffset, range.endOffset)
      : String(range.toString());

  // The group an entry stands under: the first consonant of a Korean syllable (the double ones with the plain one), the capital of
  // a Latin letter, else the symbols.
  function groupOf(term) {
    const first = term.codePointAt(0) ?? 0;
    if (first >= HANGUL_FIRST && first <= HANGUL_LAST) {
      const consonant = CHOSEONG[Math.floor((first - HANGUL_FIRST) / HANGUL_PER_CHOSEONG)];
      return PLAIN_CONSONANT[consonant] ?? consonant;
    }
    const char = String.fromCodePoint(first);
    if (PLAIN_CONSONANT[char] || CHOSEONG.includes(char)) return PLAIN_CONSONANT[char] ?? char;
    return /^[A-Za-z]$/.test(char) ? char.toUpperCase() : SYMBOL_GROUP;
  }

  // The instruction text of a mark: `main` or `main:sub`, with optional `\t "xref"`, `\b`, `\i`, or `{ error }`.
  function markCode(main, sub, opts = {}) {
    const first = clean(main);
    const second = clean(sub);
    const xref = clean(opts?.xref);
    if (!first) return { error: MSG_EMPTY };
    if (CONTROL_RE.test(first) || CONTROL_RE.test(second) || CONTROL_RE.test(xref)) return { error: MSG_CONTROL };
    if (first.includes(LEVEL_SEPARATOR) || second.includes(LEVEL_SEPARATOR)) return { error: MSG_COLON };
    const text = (second ? first + LEVEL_SEPARATOR + second : first).replaceAll("\\", "\\\\");
    let code = `XE "${text}"`;
    if (xref) code += ` \\t "${xref.replaceAll("\\", "\\\\")}"`;
    if (opts?.bold) code += " \\b";
    if (opts?.italic) code += " \\i";
    return bytes(text) > MAX_TEXT_BYTES || bytes(code) > 256 ? { error: MSG_LONG } : { code };
  }

  // Every occurrence of `needle` in the body text (case-sensitive, substring), as `{ node, end }` offsets.
  function findOccurrences(env, needle) {
    const root = env?.editor;
    if (!root || !needle) return { error: MSG_EMPTY };
    const textNodes = [];
    const walk = (node) => {
      for (const child of Array.from(node.childNodes || [])) {
        if (child.nodeType === 3) {
          if (child.parentNode && inBody(child.parentNode) && !child.parentNode.closest?.("[data-eo-field-code]")) {
            textNodes.push(child);
          }
        } else if (child.nodeType === 1 && inBody(child) && !child.dataset?.eoFieldCode) {
          walk(child);
        }
      }
    };
    walk(root);
    const hits = [];
    for (const node of textNodes) {
      const data = String(node.data ?? "");
      let pos = 0;
      for (;;) {
        const idx = data.indexOf(needle, pos);
        if (idx < 0) break;
        hits.push({ node, end: idx + needle.length });
        pos = idx + needle.length;
      }
    }
    return { hits };
  }

  // Inserts one mark after each occurrence, from back to front per text node so earlier offsets stay valid.
  function insertMarks(doc, hits, code) {
    const byNode = new Map();
    for (const h of hits) {
      if (!byNode.has(h.node)) byNode.set(h.node, []);
      byNode.get(h.node).push(h.end);
    }
    let inserted = 0;
    for (const [node, offsets] of byNode.entries()) {
      for (const off of offsets.sort((a, b) => b - a)) {
        const span = doc.createElement("span");
        span.className = "eo-field-code";
        span.dataset.eoFieldCode = code;
        span.setAttribute("contenteditable", "false");
        if (typeof node.splitText === "function") {
          const tail = node.splitText(off);
          node.parentNode?.insertBefore(span, tail);
        } else {
          const full = String(node.data ?? "");
          node.data = full.slice(0, off);
          const tail = doc.createTextNode(full.slice(off));
          const parent = node.parentNode;
          if (parent) {
            parent.insertBefore(span, node.nextSibling);
            parent.insertBefore(tail, span.nextSibling);
          }
        }
        inserted += 1;
      }
    }
    return inserted;
  }

  function markAllOccurrences(env, main, sub, opts = {}) {
    const made = markCode(main, sub, opts);
    if (made.error) return { error: made.error };
    const needle = clean(main);
    const root = env?.editor;
    if (!root || !needle) return { error: MSG_EMPTY };
    const doc = env.document;
    const found = findOccurrences(env, needle);
    if (found.error) return found;
    if (found.hits.length > MAX_MARK_ALL) return { error: `모두 표시 한도(${MAX_MARK_ALL}건)를 초과했습니다` };
    if (found.hits.length === 0) return { count: 0 };
    let inserted = 0;
    const apply = () => {
      inserted = insertMarks(doc, found.hits, made.code);
      return { changed: inserted > 0 };
    };
    if (typeof env.runs?.withUndo === "function") env.runs.withUndo(apply);
    else apply();
    return { count: inserted };
  }

  // The entries of a concordance document: the two-column table's left column is the term to find and the right column the
  // XE entry (`main` or `main:sub`). Blocks come from the engine's decode answer; empty rows and invalid entries are skipped.
  function concordanceEntries(blocks) {
    const tables = [];
    const walk = (items) => {
      for (const block of Array.isArray(items) ? items : []) {
        if (!block || typeof block !== "object") continue;
        if (block.type === "table") tables.push(block);
        if (Array.isArray(block.blocks)) walk(block.blocks);
        if (Array.isArray(block.rows)) {
          for (const row of block.rows) {
            for (const cell of Array.isArray(row) ? row : []) {
              if (cell && Array.isArray(cell.blocks)) walk(cell.blocks);
            }
          }
        }
      }
    };
    walk(blocks);
    const cellText = (cell) => (typeof cell === "string" ? cell : String(cell?.text ?? "")).replaceAll(/\s+/g, " ").trim();
    for (const table of tables) {
      const entries = [];
      for (const row of Array.isArray(table.rows) ? table.rows : []) {
        if (!Array.isArray(row) || row.length < 2) continue;
        const term = cellText(row[0]);
        const entry = cellText(row[1]);
        if (!term || !entry) continue;
        const sep = entry.indexOf(LEVEL_SEPARATOR);
        const made = markCode(sep < 0 ? entry : entry.slice(0, sep), sep < 0 ? "" : entry.slice(sep + 1));
        if (made.error) continue;
        entries.push({ term, code: made.code });
        if (entries.length > MAX_CONCORDANCE_ENTRIES) return { error: `자동 표시 항목 한도(${MAX_CONCORDANCE_ENTRIES}건)를 초과했습니다` };
      }
      if (entries.length > 0) return { entries };
    }
    return { error: MSG_NO_CONCORDANCE };
  }

  // Inserts one mark per entry `{ node, end, code }` from back to front per text node, so earlier offsets stay valid.
  function insertEntryMarks(doc, entries) {
    const byNode = new Map();
    for (const entry of entries) {
      if (!byNode.has(entry.node)) byNode.set(entry.node, []);
      byNode.get(entry.node).push(entry);
    }
    let inserted = 0;
    for (const [node, list] of byNode.entries()) {
      for (const entry of list.sort((a, b) => b.end - a.end)) {
        const span = doc.createElement("span");
        span.className = "eo-field-code";
        span.dataset.eoFieldCode = entry.code;
        span.setAttribute("contenteditable", "false");
        if (typeof node.splitText === "function") {
          const tail = node.splitText(entry.end);
          node.parentNode?.insertBefore(span, tail);
        } else {
          const full = String(node.data ?? "");
          node.data = full.slice(0, entry.end);
          const tail = doc.createTextNode(full.slice(entry.end));
          const parent = node.parentNode;
          if (parent) {
            parent.insertBefore(span, node.nextSibling);
            parent.insertBefore(tail, span.nextSibling);
          }
        }
        inserted += 1;
      }
    }
    return inserted;
  }

  // The matches of every term over the text as it was before any mark went in, with overlapping terms resolved by the
  // longer one (then concordance order) so a mark of one term never hides another term's match.
  function concordanceHits(env, prepared) {
    const all = [];
    for (let order = 0; order < prepared.length; order += 1) {
      const { term, code } = prepared[order];
      const found = findOccurrences(env, term);
      if (found.error) return found;
      for (const hit of found.hits) all.push({ node: hit.node, start: hit.end - term.length, end: hit.end, code, order });
    }
    const byNode = new Map();
    for (const hit of all) {
      if (!byNode.has(hit.node)) byNode.set(hit.node, []);
      byNode.get(hit.node).push(hit);
    }
    const chosen = [];
    for (const list of byNode.values()) {
      list.sort((a, b) => a.start - b.start || b.end - a.end || a.order - b.order);
      let lastEnd = -1;
      for (const hit of list) {
        if (hit.start < lastEnd) continue;
        chosen.push(hit);
        lastEnd = hit.end;
      }
    }
    return { hits: chosen };
  }

  // 자동 표시: every concordance term is marked at every occurrence (case-sensitive), each with its own XE entry, in one undo.
  function autoMarkEntries(env, entries) {
    const prepared = [];
    const seen = new Set();
    for (const item of Array.isArray(entries) ? entries : []) {
      if (!item || typeof item.term !== "string" || typeof item.code !== "string") continue;
      const term = item.term.replaceAll(/\s+/g, " ").trim();
      if (!term || !item.code) continue;
      const key = term + "\u0000" + item.code;
      if (seen.has(key)) continue;
      seen.add(key);
      prepared.push({ term, code: item.code });
    }
    if (prepared.length === 0) return { error: MSG_NO_CONCORDANCE };
    const doc = env?.document;
    if (!env?.editor || !doc) return { error: MSG_EMPTY };
    const found = concordanceHits(env, prepared);
    if (found.error) return found;
    if (found.hits.length > MAX_MARK_ALL) return { error: `자동 표시 한도(${MAX_MARK_ALL}건)를 초과했습니다` };
    if (found.hits.length === 0) return { count: 0 };
    let inserted = 0;
    const apply = () => {
      inserted = insertEntryMarks(doc, found.hits);
      return { changed: inserted > 0 };
    };
    if (typeof env.runs?.withUndo === "function") env.runs.withUndo(apply);
    else apply();
    return { count: inserted };
  }

  // The marks of the body in document order as `{ span, main, sub }`, or `{ error }`.
  function collectMarks(root) {
    if (!root || typeof root.querySelectorAll !== "function") return { error: MSG_NO_MARKS };
    const marks = [];
    for (const span of root.querySelectorAll(MARK_SELECTOR)) {
      const text = G().markText(span.dataset.eoFieldCode);
      if (text === null || !inBody(span)) continue;
      if (marks.length >= G().MAX_ENTRIES) return { error: MSG_TOO_MANY };
      const sep = text.indexOf(LEVEL_SEPARATOR);
      const main = sep < 0 ? text : text.slice(0, sep);
      const sub = sep < 0 ? "" : text.slice(sep + 1);
      if (main.trim()) marks.push({ span, main: main.trim(), sub: sub.trim() });
    }
    return marks.length === 0 ? { error: MSG_NO_MARKS } : { marks };
  }

  // One pass over the marks: `main` to its own pages and its sub entries' (`Set`s of page numbers; a page the layer does not know is left out).
  function entriesOf(marks) {
    const entries = new Map();
    for (const { span, main, sub } of marks) {
      const page = G().pageOf(span);
      let entry = entries.get(main);
      if (!entry) entries.set(main, (entry = { pages: new Set(), subs: new Map() }));
      let pages = entry.pages;
      if (sub) {
        if (!entry.subs.has(sub)) entry.subs.set(sub, new Set());
        pages = entry.subs.get(sub);
      }
      if (page !== undefined) pages.add(page);
    }
    return entries;
  }

  const pagesText = (pages) => Array.from(pages).sort((a, b) => a - b).join(", ");

  // The lines of the index as `{ role, text }`: a letter line, then its entries (an entry and under it its sub entries).
  function linesOf(entries, rightAlignOrOpts) {
    const opts = typeof rightAlignOrOpts === "object" && rightAlignOrOpts !== null
      ? rightAlignOrOpts
      : { rightAlign: rightAlignOrOpts === true };
    const rightAlign = opts.rightAlign === true;
    const runin = opts.type === "runin";
    const lang = VALID_INDEX_LANGS.has(opts.lang) ? opts.lang : "ko";
    const collator = new Intl.Collator(lang);
    const line = (term, pages) => {
      const shown = pagesText(pages);
      return shown ? term + (rightAlign ? "\t" : ", ") + shown : term;
    };
    const lines = [];
    let group = "";
    for (const main of Array.from(entries.keys()).sort(collator.compare)) {
      const letter = groupOf(main);
      if (letter !== group) {
        group = letter;
        lines.push({ role: LETTER_ROLE, text: group });
      }
      const entry = entries.get(main);
      const subKeys = Array.from(entry.subs.keys()).sort(collator.compare);
      if (runin && subKeys.length > 0) {
        const subParts = subKeys.map((sub) => {
          const shown = pagesText(entry.subs.get(sub));
          return shown ? `${sub}, ${shown}` : sub;
        });
        const mainShown = pagesText(entry.pages);
        const prefix = mainShown ? `${main}, ${mainShown}` : main;
        lines.push({ role: MAIN_ROLE, text: `${prefix}; ${subParts.join("; ")}` });
      } else {
        lines.push({ role: MAIN_ROLE, text: line(main, entry.pages) });
        for (const sub of subKeys) lines.push({ role: SUB_ROLE, text: line(sub, entry.subs.get(sub)) });
      }
    }
    return lines;
  }

  function render(nav, marks, options) {
    const document = nav.ownerDocument;
    const leader = VALID_INDEX_LEADERS.has(options.leader) ? options.leader : "dot";
    const paragraphs = linesOf(entriesOf(marks), options).map(({ role, text }) => {
      const p = document.createElement("p");
      p.dataset.eoToc = String(role);
      if (options.rightAlign === true && role !== LETTER_ROLE) p.dataset.eoTabs = G().rightTabStop(leader);
      p.textContent = text;
      return p;
    });
    nav.replaceChildren(...paragraphs);
    G().applyEntryStyleDefs?.(nav);
  }

  function indexOptionsOf(nav) {
    const source = G().sourceOf(nav.dataset.eoTocSource) || { columns: 1, rightAlign: true };
    const type = VALID_INDEX_TYPES.has(nav.dataset.idxType)
      ? nav.dataset.idxType
      : hasRuninSwitch(nav.dataset.eoTocSwitches) ? "runin" : "indented";
    const switchLang = INDEX_LANG_BY_ID[switchArgument(switchTokens(nav.dataset.eoTocSwitches), "\\z") || ""] || "";
    let styleDefs = {};
    try { styleDefs = nav.dataset.tocStyleDefs ? JSON.parse(nav.dataset.tocStyleDefs) : {}; } catch { styleDefs = {}; }
    return {
      columns: source.columns,
      rightAlign: source.rightAlign,
      type,
      leader: VALID_INDEX_LEADERS.has(nav.dataset.idxLeader) ? nav.dataset.idxLeader : "dot",
      format: VALID_INDEX_FORMATS.has(nav.dataset.idxFormat) ? nav.dataset.idxFormat : "template",
      lang: VALID_INDEX_LANGS.has(nav.dataset.idxLang) ? nav.dataset.idxLang : VALID_INDEX_LANGS.has(switchLang) ? switchLang : "ko",
      styleDefs,
    };
  }

  const indexColumns = (value) => {
    const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
    return Number.isInteger(n) && n >= 1 && n <= 4 ? n : 1;
  };

  // Puts the index in place of `old`, or before the block the caret is in. `{ count, nav }` or `{ error }`.
  function applyIndex(root, options, { old = null, range = null } = {}) {
    const collected = collectMarks(root);
    if (collected.error) return { error: collected.error };
    const input = options && typeof options === "object" ? options : {};
    const norm = {
      columns: indexColumns(input.columns),
      rightAlign: input.rightAlign === true,
      type: VALID_INDEX_TYPES.has(input.type) ? input.type : "indented",
      leader: VALID_INDEX_LEADERS.has(input.leader) ? input.leader : "dot",
      format: VALID_INDEX_FORMATS.has(input.format) ? input.format : "template",
      lang: VALID_INDEX_LANGS.has(input.lang) ? input.lang : "ko",
    };
    const nav = G().createBlock(root.ownerDocument, G().encodeIndex(norm.columns, norm.rightAlign), old);
    let switches = setRuninSwitch(nav.dataset.eoTocSwitches, norm.type === "runin");
    switches = setSwitchArgument(switches, "\\z", norm.lang === "ko" ? null : INDEX_LANG_IDS[norm.lang]);
    if (switches === undefined) delete nav.dataset.eoTocSwitches;
    else nav.dataset.eoTocSwitches = switches;
    nav.dataset.idxType = norm.type;
    nav.dataset.idxLeader = norm.leader;
    nav.dataset.idxFormat = norm.format;
    nav.dataset.idxLang = norm.lang;
    if (input.styleDefs && typeof input.styleDefs === "object" && Object.keys(input.styleDefs).length > 0) {
      nav.dataset.tocStyleDefs = JSON.stringify(input.styleDefs);
    }
    render(nav, collected.marks, norm);
    G().place(root, nav, old, range);
    G().settle(
      () => collected.marks.map((m) => G().pageOf(m.span)),
      () => render(nav, collected.marks, norm)
    );
    return { count: nav.childElementCount, nav };
  }

  // 색인 업데이트: every index of the document is made again with its own columns and alignment; `{ count, error }`.
  function updateIndexes(root) {
    if (!root || typeof root.querySelectorAll !== "function") return { count: 0, error: MSG_NO_INDEX };
    const indexes = G().blocksOf(root, "index");
    let count = 0;
    let error = indexes.length === 0 ? MSG_NO_INDEX : "";
    for (const old of indexes) {
      const result = applyIndex(root, indexOptionsOf(old), { old });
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
    const document = env0.document;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);

    function openMark(e) {
      env = e;
      const range = e.runs.currentRange();
      const selected = range && !range.collapsed ? clean(selectedText(range)).slice(0, MAX_SELECTION_CHARS) : "";
      kit.setVal("doc-xe-main", selected.includes(LEVEL_SEPARATOR) ? "" : selected);
      kit.setVal("doc-xe-sub", "");
      if (document.getElementById("doc-xe-xref")) kit.setVal("doc-xe-xref", "");
      if (document.getElementById("doc-xe-bold")) kit.setChecked("doc-xe-bold", false);
      if (document.getElementById("doc-xe-italic")) kit.setChecked("doc-xe-italic", false);
      kit.note("doc-xe-status", "");
      kit.openDialog("doc-xe-dialog");
    }

    function markOpts() {
      return {
        xref: document.getElementById("doc-xe-xref") ? kit.val("doc-xe-xref") : "",
        bold: document.getElementById("doc-xe-bold") ? kit.checked("doc-xe-bold") : false,
        italic: document.getElementById("doc-xe-italic") ? kit.checked("doc-xe-italic") : false,
      };
    }

    // 표시: the mark goes in after the selection (the field insertion of `doc-word-fields.js`).
    function mark() {
      const made = markCode(kit.val("doc-xe-main"), kit.val("doc-xe-sub"), markOpts());
      if (made.error) return kit.note("doc-xe-status", made.error);
      const field = F().insertField(env, made.code, "");
      if (!field) return kit.note("doc-xe-status", MSG_NO_PLACE);
      kit.closeDialog("doc-xe-dialog");
      feedback(env, "색인 항목 표시 완료");
    }

    function markAll() {
      const res = markAllOccurrences(env, kit.val("doc-xe-main"), kit.val("doc-xe-sub"), markOpts());
      if (res.error) return kit.note("doc-xe-status", res.error);
      if (res.count === 0) return kit.note("doc-xe-status", "일치하는 항목 없음");
      kit.closeDialog("doc-xe-dialog");
      feedback(env, `색인 항목 ${res.count}곳 모두 표시 완료`);
    }

    function openIndex(e) {
      env = e;
      const first = G().blocksOf(e.editor, "index")[0];
      const opts = first ? indexOptionsOf(first) : { columns: 1, rightAlign: true, type: "indented", leader: "dot", format: "template", lang: "ko" };
      kit.setSelect("doc-idx-cols", String(opts.columns));
      kit.setChecked("doc-idx-right", opts.rightAlign);
      if (document.getElementById("doc-idx-type")) kit.setSelect("doc-idx-type", opts.type);
      if (document.getElementById("doc-idx-leader")) kit.setSelect("doc-idx-leader", opts.leader);
      if (document.getElementById("doc-idx-format")) kit.setSelect("doc-idx-format", opts.format);
      if (document.getElementById("doc-idx-lang")) kit.setSelect("doc-idx-lang", opts.lang);
      kit.note("doc-idx-status", "");
      kit.openDialog("doc-index-dialog");
    }

    // 확인: a document without marks keeps the dialog open with the reason.
    function insertIndex() {
      const options = {
        columns: Number(kit.val("doc-idx-cols")) || 1,
        rightAlign: kit.checked("doc-idx-right"),
        type: document.getElementById("doc-idx-type") ? kit.val("doc-idx-type") : "indented",
        leader: document.getElementById("doc-idx-leader") ? kit.val("doc-idx-leader") : "dot",
        format: document.getElementById("doc-idx-format") ? kit.val("doc-idx-format") : "template",
        lang: document.getElementById("doc-idx-lang") ? kit.val("doc-idx-lang") : "ko",
      };
      const old = G().blocksOf(env.editor, "index")[0] ?? null;
      const range = env.runs.currentRange();
      let result = null;
      env.runs.withUndo(() => {
        result = applyIndex(env.editor, options, { old, range });
        return { changed: !result.error };
      });
      if (result.error) return kit.note("doc-idx-status", result.error);
      kit.closeDialog("doc-index-dialog");
      feedback(env, "색인 " + result.count + "줄");
    }

    function update(e) {
      env = e;
      let result = null;
      env.runs.withUndo(() => {
        result = updateIndexes(env.editor);
        return { changed: result.count > 0 };
      });
      feedback(env, result.error || "색인 업데이트 완료");
    }

    document.getElementById("btn-doc-xe-mark")?.addEventListener("click", mark);
    document.getElementById("btn-doc-xe-mark-all")?.addEventListener("click", markAll);
    document.getElementById("btn-doc-idx-ok")?.addEventListener("click", insertIndex);
    const commands = host.__CONSORSOFFICE_DOC_WORD_COMMANDS__;
    commands.register("index-mark", openMark);
    commands.register("index-insert", openIndex);
    commands.register("index-update", update);
  }

  // The dialogs bind on the first use of one of the commands (the editor window is then there).
  let installed = false;
  for (const cmd of ["index-mark", "index-insert", "index-update"]) {
    host.__CONSORSOFFICE_DOC_WORD_COMMANDS__?.register(cmd, (env) => {
      if (!installed) {
        installed = true;
        install(env);
      }
      host.__CONSORSOFFICE_DOC_WORD_COMMANDS__.run(cmd, env);
    });
  }

  host.__CONSORSOFFICE_DOC_INDEX__ = { groupOf, markCode, markAllOccurrences, concordanceEntries, autoMarkEntries, collectMarks, entriesOf, linesOf, applyIndex, updateIndexes, indexOptionsOf };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
