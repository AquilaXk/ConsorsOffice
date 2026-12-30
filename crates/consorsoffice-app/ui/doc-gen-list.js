(function (host) {
  "use strict";

  // What the 그림 목차 (`doc-figures.js`), the 색인 (`doc-index.js`) and the 참고 문헌 (`doc-cite.js`, source `bibliography`) share: the block a field of the file generates is a
  // `nav.eo-doc-toc` of the table of contents' container class (so the page layer, the print and the copilot treat it the
  // same) that names its source in `data-eo-toc-source` (`captions:그림` or `index:2:1`, the engine's `tocSource`), the page
  // of an element from the page layout, where a block goes, and the passes that settle the page numbers after the block has
  // pushed the text on. Reuse (구현 원칙 2단계): `doc-toc.js` holds the same steps for the headings; they work on its own
  // heading list, so the three generated blocks share this part and not that file.

  const SOURCE_ATTR = "data-eo-toc-source";
  const SOURCE_RE = /^(?:captions:([^"\p{Cc}]{1,40})|index:([1-4]):([01])|(bibliography))$/u;
  const BIBLIOGRAPHY_SOURCE = "bibliography";
  // Most entries one generated block holds (fail-closed: a document over it keeps its block as it was).
  const MAX_ENTRIES = 5000;
  const MAX_PAGE_PASSES = 3;
  // The text width of an A4 page with the 2 cm margins in twips: where the page numbers of an index sit (as the engine's).
  const RIGHT_TAB_TWIPS = 9026;

  // The source a block names, as the payload keeps it: `{ kind: "captions", label }`, `{ kind: "index", columns, rightAlign }`
  // or null.
  function sourceOf(attr) {
    const m = SOURCE_RE.exec(String(attr ?? ""));
    if (!m) return null;
    if (m[4] !== undefined) return { kind: "bibliography" };
    return m[1] === undefined ? { kind: "index", columns: Number(m[2]), rightAlign: m[3] === "1" } : { kind: "captions", label: m[1] };
  }

  // The source of a block element with the other switches of its field instruction that the file had (`data-eo-toc-switches`,
  // kept as they were so a save writes them back; the page never reads them).
  function sourceOfNode(el) {
    const source = sourceOf(el?.dataset?.eoTocSource);
    if (source && typeof el.dataset.eoTocSwitches === "string") source.switches = el.dataset.eoTocSwitches;
    return source;
  }

  const encodeCaptions = (label) => "captions:" + label;
  const encodeIndex = (columns, rightAlign) => "index:" + columns + ":" + (rightAlign ? 1 : 0);

  const blocksOf = (root, prefix) => Array.from(root.querySelectorAll("nav.eo-doc-toc[" + SOURCE_ATTR + "^='" + prefix + ":']"));

  function applyEntryStyleDefs(nav) {
    let defs = {};
    try { defs = nav?.dataset?.tocStyleDefs ? JSON.parse(nav.dataset.tocStyleDefs) : {}; } catch { defs = {}; }
    if (!defs || typeof defs !== "object") return;
    for (const p of nav.querySelectorAll("p[data-eo-toc]")) {
      const def = defs[Number(p.dataset.eoToc)];
      if (!def || typeof def !== "object") continue;
      if (typeof def.name === "string" && def.name) p.dataset.eoStyle = def.name;
      if (def.font) p.style.fontFamily = def.font;
      if (def.sizeHalfPt) p.style.fontSize = def.sizeHalfPt / 2 + "pt";
      if (def.bold) p.style.fontWeight = "700";
      if (def.italic) p.style.fontStyle = "italic";
      if (def.underline) p.style.textDecoration = "underline";
      if (def.color) p.style.color = "#" + String(def.color).toLowerCase();
      if (def.align) p.style.textAlign = def.align;
    }
  }

  // `old` is the block this one replaces: its kept switches and entry styles go on to the new one.
  function createBlock(document, encoded, old = null) {
    const nav = document.createElement("nav");
    nav.className = "eo-doc-toc";
    nav.dataset.docToc = "true";
    nav.dataset.eoTocSource = encoded;
    if (typeof old?.dataset?.eoTocSwitches === "string") nav.dataset.eoTocSwitches = old.dataset.eoTocSwitches;
    if (typeof old?.dataset?.tocStyleDefs === "string") nav.dataset.tocStyleDefs = old.dataset.tocStyleDefs;
    nav.setAttribute("contenteditable", "false");
    return nav;
  }

  // The page of an element from the page layout of the editor (`doc-pages.js`), measured now; undefined when the layout is
  // off (the manuscript grid) or has no pages, so an entry then shows no number.
  function pageOf(el) {
    const api = host.__CONSORSOFFICE_DOC_PAGES__;
    if (!api?.isActive?.() || api.pageCount() < 1) return undefined;
    const root = el?.closest?.("#doc-editor") ?? el?.ownerDocument?.getElementById?.("doc-editor") ?? null;
    const pageStart = host.__CONSORSOFFICE_SAVE_DOC_META__?.pageStartOf?.(root) ?? 1;
    return api.pageOf(el) + pageStart - 1;
  }

  const measure = () => host.__CONSORSOFFICE_DOC_PAGES__?.layoutNow?.();

  // The block child of `root` that holds the range, or the first child.
  function insertionPoint(root, range) {
    let node = range?.startContainer ?? null;
    while (node && node.parentNode !== root) node = node.parentNode;
    return node ?? root.firstChild;
  }

  // Puts `block` in place of `old`, or before the block the caret is in.
  function place(root, block, old, range) {
    if (old) {
      old.parentNode.insertBefore(block, old);
      old.remove();
    } else {
      root.insertBefore(block, insertionPoint(root, range));
    }
  }

  // Runs `measureAll` and `show` again with the block in place until the numbers stop changing (at most MAX_PAGE_PASSES
  // times): the block itself can push its source to a later page.
  function settle(measureAll, show) {
    let before = null;
    for (let pass = 0; pass < MAX_PAGE_PASSES; pass += 1) {
      measure();
      const now = measureAll();
      const key = JSON.stringify(now);
      if (key === before) return;
      show(now);
      before = key;
    }
  }

  const VALID_LEADERS = new Set(["none", "dot", "hyphen", "underscore"]);
  // The tab stop of the entries of an index that puts the page numbers at the right margin (`doc-word-tabs.js`).
  const rightTabStop = (leader = "dot") => RIGHT_TAB_TWIPS + ":right:" + (VALID_LEADERS.has(leader) ? leader : "dot");

  // ---- open: the decoded blocks of a generated block as editor specs (`file-open.js`)

  const TOC_TARGET_RE = /^#_Toc([1-9]\d{0,9})$/;
  const encodeSource = (source) => {
    if (source?.kind === "captions") return encodeCaptions(source.label);
    if (source?.kind === "index") return encodeIndex(source.columns, source.rightAlign);
    return source?.kind === "bibliography" ? BIBLIOGRAPHY_SOURCE : "";
  };

  // The block a paragraph belongs to, so a table of figures right after an index stays two blocks.
  const sourceKey = (block) => encodeSource(block.tocSource);

  // The container of an opened block; `elSpec(tag, children, style, attrs)` is the opener's own.
  function navSpec(block, elSpec) {
    const isBib = block.tocSource?.kind === "bibliography";
    const attrs = { class: isBib ? "eo-doc-toc eo-bib-sdt" : "eo-doc-toc", "data-doc-toc": "true", contenteditable: "false" };
    if (sourceKey(block)) attrs["data-eo-toc-source"] = sourceKey(block);
    if (isBib) attrs["data-eo-bib-sdt"] = "1";
    if (typeof block.tocSource?.switches === "string") attrs["data-eo-toc-switches"] = block.tocSource.switches;
    return elSpec("nav", [], {}, attrs);
  }

  // One paragraph of an opened block: the title or the letter line as text, an entry as a link to its target (the
  // headings' and the captions') or, in an index, as plain text with the right tab stop when its pages sit at the margin.
  function entrySpec(block, inline, elSpec) {
    const isIndex = block.tocSource?.kind === "index";
    // The entries of an index and of a bibliography are plain text (no link to a heading or a caption).
    const linked = block.toc >= 1 && block.toc <= 9 && !isIndex && block.tocSource?.kind !== "bibliography";
    const target = TOC_TARGET_RE.exec(block.runs?.find((r) => TOC_TARGET_RE.test(r.link))?.link ?? "")?.[1];
    const p = elSpec("p", linked ? [elSpec("a", inline, {}, { href: target ? "#eo-h-" + target : "#" })] : inline);
    p.data.eoToc = String(block.toc);
    if (Number.isInteger(block.tocPage) && block.tocPage > 0) {
      p.data.eoTocPage = String(block.tocPage);
      p.data.eoTocDots = String(block.tocDots === true);
    }
    if (isIndex && block.tocSource.rightAlign && block.toc >= 1 && block.toc <= 9) p.data.eoTabs = rightTabStop();
    return p;
  }

  // ---- save: the editor's block to the payload (`save-payload.js`)

  // An entry mark `XE "text" \b \i \f "x" ...`: the text is the first quoted argument (`\"` and `\\` inside it are escapes);
  // the switches after it are checked in shape and left as they are.
  const MARK_RE = /^XE\s+"((?:[^"\\]|\\.)*)"(?:\s+\\[a-z]\b(?:\s+"(?:[^"\\]|\\.)*")?)*$/i;

  // The entry text of a mark instruction, or null for an instruction that is not one.
  function markText(code) {
    if (typeof code !== "string") return null;
    const raw = code.trim();
    if (/[\u0000-\u001f\u007f-\u009f]/.test(raw)) return null;
    const text = MARK_RE.exec(raw)?.[1];
    return text === undefined ? null : text.replaceAll(/\\(.)/g, "$1");
  }

  // The empty run an entry mark (`XE`, `TA`, `TC`) stands for, or null for a field that is not one.
  const MARK_VERB_RE = /^(?:XE|TA|TC)(?:\s|$)/i;
  function markRun(node) {
    const code = node.dataset?.eoFieldCode;
    if (typeof code !== "string" || !MARK_VERB_RE.test(code.trim())) return null;
    if (/[\u0000-\u001f\u007f-\u009f]/.test(code.trim())) return null;
    if (/^XE(?:\s|$)/i.test(code.trim()) && markText(code) === null) return null;
    return host.__CONSORSOFFICE_DOC_WORD_MODEL__?.isFieldCode(code) ? { text: "", fieldCode: code.trim(), _keepEmpty: true } : null;
  }

  host.__CONSORSOFFICE_DOC_GEN_LIST__ = {
    MAX_ENTRIES, SOURCE_ATTR, BIBLIOGRAPHY_SOURCE, sourceOf, encodeCaptions, encodeIndex, blocksOf, createBlock, applyEntryStyleDefs, pageOf, insertionPoint, place, settle, rightTabStop,
    sourceKey, sourceOfNode, navSpec, entrySpec, markText, markRun,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
