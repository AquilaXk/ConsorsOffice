// Document Table of Contents controller: scans visible headings (`h1`..`h6`) up to configured depth,
// emits an accessible `<nav class="eo-doc-toc">` with `<a href="#eo-h-N">` anchors and optional
// paginated dot-leader page numbers (`doc-pages.js`), and supports in-place refresh and heading jump.
(function (host) {
  "use strict";

  const TOC_CLASS = "eo-doc-toc";
  // The headings' block only: a table of figures or an index has the container class too and names its source (`doc-gen-list.js`).
  const TOC_SELECTOR = "nav." + TOC_CLASS + ":not([data-eo-toc-source])";
  const GENERATED_SELECTOR = "nav." + TOC_CLASS + "[data-eo-toc-source]";
  const LINK_TARGET_RE = /^#(eo-h-\d{1,10})$/;
  const HEADING_SELECTOR = "h1, h2, h3, h4, h5, h6";
  const OUTLINE_CANDIDATE_SELECTOR = HEADING_SELECTOR + ", [data-eo-outline]";
  const HEADING_ID_PREFIX = "eo-h-";
  const HEADING_ID_RE = /^eo-h-\d+$/;
  const DISPLAY_LEVELS = [1, 2, 3, 4, 5, 6];
  const DEFAULT_LEVELS = 3;
  const VALID_LEADERS = new Set(["none", "dot", "hyphen", "underscore"]);
  const VALID_FORMATS = new Set(["template", "classic", "distinctive", "fancy", "modern", "formal", "simple"]);
  const MAX_TOC_LEVEL = 6;
  const TOC_STYLE_RE = /^목차 ([1-9])$/;
  const INDEX_STYLE_RE = /^색인 ([1-9])$/;
  const TC_FIELD_SELECTOR = '[data-eo-field-code^="TC"]';
  const TOC_SCOPES = ["document", "section", "next"];
  const TITLE_ROLE = 0;
  // Limits of one block (fail-closed: a document over them keeps its block as it was).
  const MAX_HEADINGS = 5000;
  const MAX_TITLE_CHARS = 500;
  const DEFAULT_TITLE = "목차";
  const MSG_NO_HEADINGS = "제목 없음";
  const MSG_TOO_MANY = "제목 수 초과";
  const MSG_TITLE_LONG = "제목 길이 초과";
  const MSG_NO_TOC = "목차 없음";
  const MSG_NO_EDITOR = "삽입 위치 없음";
  const AUTOMARK_EXTS = new Set(["docx", "doc", "odt", "rtf"]);
  const AUTOMARK_MAX_BYTES = 64 * 1024 * 1024;
  const MSG_AUTOMARK_FILE = "자동 표시 파일을 읽지 못했습니다";

  const numericLevel = (value) => {
    if (typeof value === "number") return value;
    if (typeof value === "string" && value.trim() !== "") return Number(value);
    return NaN;
  };
  const normalizeLevels = (value) => {
    const n = numericLevel(value);
    return DISPLAY_LEVELS.includes(n) ? n : DEFAULT_LEVELS;
  };
  const normalizeScope = (value) => (TOC_SCOPES.includes(value) ? value : "document");
  function normalizeLevelSet(raw, maxLevel) {
    if (Array.isArray(raw) && raw.length > 0) {
      const set = new Set(raw.map(numericLevel).filter((n) => Number.isInteger(n) && n >= 1 && n <= 6));
      if (set.size > 0) return set;
    }
    const set = new Set();
    const limit = Number.isInteger(maxLevel) ? Math.max(0, Math.min(6, maxLevel)) : DEFAULT_LEVELS;
    for (let i = 1; i <= limit; i += 1) set.add(i);
    return set;
  }

  const outlineModel = () => host.__CONSORSOFFICE_DOC_WORD_MODEL__;
  const levelOf = (heading) => outlineModel()?.outlineLevelOf?.(heading) || 0;
  const isExcludedOutline = (el, root) => Boolean(outlineModel()?.isOutlineExcludedNode?.(el, root));
  const insideToc = (el) => Boolean(el.closest?.(TOC_SELECTOR));
  const outsideBody = (el) => Boolean(el.closest?.("[data-eo-notes], [data-eo-comments], [data-eo-hf], nav.eo-doc-toc"));
  const entryTitle = (el) => String(el?.textContent || "").replaceAll(/\s+/g, " ").trim();
  const outlineCandidates = (root) => Array.from(root?.querySelectorAll?.(OUTLINE_CANDIDATE_SELECTOR) || []);

  function topBlockOf(root, node) {
    let cur = node;
    while (cur && cur.parentNode !== root) cur = cur.parentNode;
    return cur || null;
  }

  // Returns the slice of top-level children in `root` belonging to `scope` ("document" | "section" | "next") around `anchor`.
  function scopedBlocks(root, scope, anchor) {
    const children = host.__CONSORSOFFICE_DOC_WORD_COLUMNS__?.flowBlocks?.(root) ?? Array.from(root.children || []);
    if (scope === "document" || children.length === 0) return children;
    const anchorIdx = anchor ? children.indexOf(anchor) : 0;
    const idx = anchorIdx >= 0 ? anchorIdx : 0;
    if (scope === "section") {
      let start = 0;
      for (let i = idx - 1; i >= 0; i -= 1) {
        if (children[i]?.dataset?.eoSectionBreak) {
          start = i + 1;
          break;
        }
      }
      let end = children.length;
      for (let i = idx; i < children.length; i += 1) {
        if (children[i]?.dataset?.eoSectionBreak) {
          end = i + 1;
          break;
        }
      }
      return children.slice(start, end);
    }
    // "next" (다음 항목으로 이동): headings from the anchor up to the end of the current section or next TOC.
    const out = [];
    for (let i = idx; i < children.length; i += 1) {
      const child = children[i];
      if (i > idx && child?.matches?.(TOC_SELECTOR)) break;
      out.push(child);
      if (child?.dataset?.eoSectionBreak) break;
    }
    return out;
  }

  // The headings (and `TC` entry fields when the options ask for them) matching the levels and the
  // options of the dialog, as `{ el, level, text }` or `{ error }`.
  function collectHeadings(root, maxLevel, scope = "document", anchor = null, levelSet = null, tocOptions = null) {
    if (!root || typeof root.querySelectorAll !== "function") return { error: MSG_NO_HEADINGS };
    const input = tocOptions && typeof tocOptions === "object" ? tocOptions : {};
    const allowed = normalizeLevelSet(levelSet ? Array.from(levelSet) : null, maxLevel);
    const kind = normalizeScope(scope);
    const styleMap = parseStyleMap(input.styles);
    const stylesOn = input.stylesEnabled !== false && Boolean(styleMap);
    const knownStyles = new Set(Array.isArray(input.knownStyles) ? input.knownStyles : Object.keys(styleMap || {}));
    const outlineOn = input.outlineLevels !== false;
    const cap = normalizeLevels(maxLevel);
    const fieldsOn = input.entryFields === true;
    const tcFields = () => fieldsOn ? Array.from(root.querySelectorAll(TC_FIELD_SELECTOR)) : [];
    const candidates = kind === "document"
      ? outlineCandidates(root).concat(tcFields())
      : scopedBlocks(root, kind, anchor).flatMap((blk) => {
          if (!blk || insideToc(blk) || outsideBody(blk) || isExcludedOutline(blk, root)) return [];
          const matched = /^H[1-6]$/.test(String(blk.tagName || "")) || (blk.dataset?.eoOutline !== undefined && levelOf(blk) > 0) || (fieldsOn && blk.matches?.(TC_FIELD_SELECTOR)) ? [blk] : [];
          const nested = typeof blk.querySelectorAll === "function"
            ? Array.from(blk.querySelectorAll(fieldsOn ? OUTLINE_CANDIDATE_SELECTOR + ", " + TC_FIELD_SELECTOR : OUTLINE_CANDIDATE_SELECTOR))
            : [];
          return matched.concat(nested);
        });
    const found = [];
    const seen = new Set();
    for (const el of candidates) {
      if (seen.has(el)) continue;
      seen.add(el);
      if (insideToc(el) || isExcludedOutline(el, root)) continue;
      if (el.matches?.(TC_FIELD_SELECTOR)) {
        if (!fieldsOn) continue;
        const info = tcFieldInfo(el);
        if (!info) continue;
        if (info.error) return { error: info.error };
        if (info.level > cap) continue;
        if (found.length >= MAX_HEADINGS) return { error: MSG_TOO_MANY };
        found.push({ el, level: info.level, text: info.text });
        continue;
      }
      const outlineLevel = levelOf(el);
      const text = entryTitle(el);
      if (!outlineLevel || text === "" || outsideBody(el)) continue;
      let level = outlineLevel;
      if (stylesOn) {
        const styleName = styleNameOfElement(el, outlineLevel);
        if (Object.hasOwn(styleMap, styleName)) level = styleMap[styleName];
        else if (outlineOn && !knownStyles.has(styleName) && allowed.has(outlineLevel)) level = outlineLevel;
        else continue;
      } else if (!outlineOn || !allowed.has(outlineLevel)) {
        continue;
      }
      if (level > cap) continue;
      if (!(level >= 1 && level <= MAX_TOC_LEVEL)) continue;
      if (found.length >= MAX_HEADINGS) return { error: MSG_TOO_MANY };
      if (text.length > MAX_TITLE_CHARS) return { error: MSG_TITLE_LONG };
      found.push({ el, level, text });
    }
    return found.length === 0 ? { error: MSG_NO_HEADINGS } : { headings: found, levels: found.map((f) => f.level) };
  }

  // Gives the shown headings their link targets; whole-document TOCs renumber cleanly while
  // partial-scope TOCs (`section` / `next`) preserve existing anchors of other sections so multiple
  // section TOCs never clobber each other's `#eo-h-*` links.
  function assignHeadingIds(root, headings, scope = "document") {
    const targets = outlineCandidates(root).filter((el) => levelOf(el) > 0 && !isExcludedOutline(el, root))
      .concat(Array.from(root.querySelectorAll?.(TC_FIELD_SELECTOR) || []).filter((el) => !isExcludedOutline(el, root) && !outsideBody(el)));
    if (scope === "document") {
      targets.forEach((el) => {
        if (HEADING_ID_RE.test(el.id)) el.removeAttribute("id");
      });
      headings.forEach((h, index) => {
        h.id = HEADING_ID_PREFIX + (index + 1);
        h.el.setAttribute("id", h.id);
      });
      return;
    }
    const used = new Set();
    let maxNum = 0;
    targets.forEach((el) => {
      if (HEADING_ID_RE.test(el.id)) {
        used.add(el.id);
        const n = Number(el.id.slice(HEADING_ID_PREFIX.length));
        if (n > maxNum) maxNum = n;
      }
    });
    const claimed = new Set();
    headings.forEach((h) => {
      if (HEADING_ID_RE.test(h.el.id) && !claimed.has(h.el.id)) {
        h.id = h.el.id;
        claimed.add(h.id);
        return;
      }
      do {
        maxNum += 1;
      } while (used.has(HEADING_ID_PREFIX + maxNum));
      h.id = HEADING_ID_PREFIX + maxNum;
      used.add(h.id);
      claimed.add(h.id);
      h.el.setAttribute("id", h.id);
    });
  }

  function tocParagraph(document, role) {
    const p = document.createElement("p");
    p.dataset.eoToc = String(role);
    return p;
  }

  const MAX_PAGE_PASSES = 3;

  // The page of every heading from the page layout of the editor (`doc-pages.js`), measured now; `null` when the
  // layout is off (the manuscript grid) or has no pages, so an entry then shows no number.
  function pageMap(root) {
    const api = host.__CONSORSOFFICE_DOC_PAGES__;
    if (!api?.isActive?.()) return null;
    api.layoutNow();
    if (api.pageCount() < 1) return null;
    const pageStart = host.__CONSORSOFFICE_SAVE_DOC_META__?.pageStartOf?.(root) ?? 1;
    return new Map(api.headingPages().map((h) => [h.el, h.page + pageStart - 1]));
  }

  const normalizeTocLevel = (value) => {
    const n = numericLevel(value);
    return Number.isInteger(n) && n >= 1 && n <= MAX_TOC_LEVEL ? n : 0;
  };
  const parseStyleMap = (raw) => {
    if (!raw) return null;
    let src = raw;
    if (typeof raw === "string") {
      try { src = JSON.parse(raw); } catch { return null; }
    }
    if (!src || typeof src !== "object") return null;
    const map = {};
    const entries = Array.isArray(src) ? src.map((item) => [item?.name, item?.level]) : Object.entries(src);
    for (const [name, level] of entries) {
      const lv = normalizeTocLevel(level);
      if (typeof name === "string" && name.trim() && lv > 0) map[name] = lv;
    }
    return Object.keys(map).length > 0 ? map : null;
  };
  const parseStyleDefs = (raw) => {
    if (!raw) return {};
    let src = raw;
    if (typeof raw === "string") {
      try { src = JSON.parse(raw); } catch { return {}; }
    }
    if (!src || typeof src !== "object") return {};
    const defs = {};
    for (const [key, def] of Object.entries(src)) {
      const n = numericLevel(key);
      const lv = Number.isInteger(n) && n >= 1 && n <= 9 ? n : 0;
      if (lv > 0 && def && typeof def === "object" && typeof def.name === "string") defs[lv] = def;
    }
    return defs;
  };
  const styleDefsOfDocument = (root, re) => {
    const all = host.__CONSORSOFFICE_DOC_STYLES__?.stylesOf?.(root) || [];
    const defs = {};
    for (const def of all) {
      const m = re.exec(def?.name || "");
      if (m) defs[Number(m[1])] = def;
    }
    return defs;
  };
  const styleNameOfElement = (el, level) => String(el?.dataset?.eoStyle || ("제목 " + level));
  const defaultStyleDef = (prefix, level) => ({
    name: prefix + " " + level,
    styleType: "paragraph",
    sizeHalfPt: 20,
    ...(level === 1 ? { bold: true } : {}),
  });
  const ensureStyleDefs = (defs, nav, prefix) => {
    const out = { ...(defs || {}) };
    for (const p of nav?.querySelectorAll?.("p[data-eo-toc]") || []) {
      const lv = Number(p.dataset.eoToc);
      if (lv >= 1 && lv <= 9 && !out[lv]) out[lv] = defaultStyleDef(prefix, lv);
    }
    return out;
  };
  const tcFieldInfo = (node) => {
    const code = String(node?.dataset?.eoFieldCode ?? "").trim();
    if (!/^TC(?:\s|$)/i.test(code)) return null;
    if (/[\u0000-\u001f\u007f-\u009f]/.test(code)) return null;
    const m = /^TC\s+"((?:[^"\\]|\\.)*)"([\s\S]*)$/i.exec(code);
    if (!m) return null;
    const text = m[1].replaceAll(/\\(.)/g, "$1").replaceAll(/\s+/g, " ").trim();
    if (!text || text.length > MAX_TITLE_CHARS) return { error: text ? MSG_TITLE_LONG : MSG_NO_HEADINGS };
    const lv = /\\l\s+["']?(\d)["']?/i.exec(m[2]);
    const level = lv ? normalizeTocLevel(lv[1]) : 1;
    return { text, level: level || 1 };
  };
  const normalizeLeader = (value, dotsFallback = true) =>
    VALID_LEADERS.has(value) ? value : (dotsFallback === false ? "none" : "dot");
  const normalizeFormat = (value) => (VALID_FORMATS.has(value) ? value : "template");

  function setEntryPage(p, page, dots, rightAlign = true, leader = "dot") {
    if (page === undefined) {
      delete p.dataset.eoTocPage;
      delete p.dataset.eoTocDots;
      delete p.dataset.eoTocRight;
      delete p.dataset.eoTocLeader;
      return;
    }
    const showLeader = rightAlign && leader !== "none" && dots !== false;
    p.dataset.eoTocPage = String(page);
    p.dataset.eoTocDots = String(showLeader);
    p.dataset.eoTocRight = String(rightAlign !== false);
    p.dataset.eoTocLeader = rightAlign ? leader : "none";
  }

  // The block itself can push headings to a later page, so the numbers are measured again with the block in
  // place until they stop changing (at most MAX_PAGE_PASSES times).
  function settlePages(toc, headings, options, root) {
    const entries = Array.from(toc.querySelectorAll("p[data-eo-toc]")).slice(1);
    const opts = typeof options === "boolean" ? { dots: options, rightAlign: true, leader: options ? "dot" : "none" } : options;
    for (let pass = 0; pass < MAX_PAGE_PASSES; pass += 1) {
      const pages = pageMap(root);
      if (!pages) return;
      let changed = false;
      headings.forEach((h, i) => {
        const page = pages.get(h.el);
        if (page === (entries[i].dataset.eoTocPage === undefined ? undefined : Number(entries[i].dataset.eoTocPage))) return;
        setEntryPage(entries[i], page, opts.dots, opts.rightAlign, opts.leader);
        changed = true;
      });
      if (!changed) return;
    }
  }

  function applyEntryStyles(toc, styleDefs) {
    const defs = parseStyleDefs(styleDefs);
    if (Object.keys(defs).length === 0) return;
    for (const p of toc.querySelectorAll("p[data-eo-toc]")) {
      const role = Number(p.dataset.eoToc);
      const def = defs[role];
      if (!def) continue;
      p.dataset.eoStyle = def.name;
      if (def.font) p.style.fontFamily = def.font;
      if (def.sizeHalfPt) p.style.fontSize = def.sizeHalfPt / 2 + "pt";
      if (def.bold) p.style.fontWeight = "700";
      if (def.italic) p.style.fontStyle = "italic";
      if (def.underline) p.style.textDecoration = "underline";
      if (def.color) p.style.color = "#" + String(def.color).toLowerCase();
      if (def.align) p.style.textAlign = def.align;
    }
  }

  function buildToc(document, headings, title, levels, options) {
    const nav = document.createElement("nav");
    const rightAlign = options.rightAlign !== false;
    const leader = normalizeLeader(options.leader, options.dots !== false);
    const showDots = rightAlign && leader !== "none";
    const hyperlinks = options.hyperlinks !== false;
    const format = normalizeFormat(options.format);
    const styleMap = parseStyleMap(options.styles);
    const styleDefs = parseStyleDefs(options.styleDefs);
    nav.className = TOC_CLASS;
    nav.dataset.docToc = "true";
    nav.dataset.tocLevels = String(levels);
    nav.dataset.tocPages = String(options.pages);
    nav.dataset.tocDots = String(showDots);
    nav.dataset.tocRight = String(rightAlign);
    nav.dataset.tocLeader = leader;
    nav.dataset.tocHyperlinks = String(hyperlinks);
    if (format !== "template") nav.dataset.tocFormat = format;
    if (options.scope && options.scope !== "document") nav.dataset.tocScope = options.scope;
    if (Array.isArray(options.includeLevels) && options.includeLevels.length > 0) {
      nav.dataset.tocLevelSet = options.includeLevels.join(",");
    }
    if (styleMap) nav.dataset.tocStyles = JSON.stringify(styleMap);
    if (styleMap || options.stylesEnabled === false) {
      nav.dataset.tocStylesOn = String(options.stylesEnabled !== false && Boolean(styleMap));
      nav.dataset.tocOutline = String(options.outlineLevels !== false);
    }
    if (Array.isArray(options.knownStyles) && options.knownStyles.length > 0) nav.dataset.tocKnownStyles = JSON.stringify(options.knownStyles);
    if (options.entryFields === true) nav.dataset.tocFields = "true";
    if (Object.keys(styleDefs).length > 0) nav.dataset.tocStyleDefs = JSON.stringify(styleDefs);
    nav.setAttribute("contenteditable", "false");
    const titleP = tocParagraph(document, TITLE_ROLE);
    titleP.textContent = title;
    nav.appendChild(titleP);
    for (const h of headings) {
      const p = tocParagraph(document, h.level);
      if (hyperlinks) {
        const a = document.createElement("a");
        a.setAttribute("href", "#" + h.id);
        a.textContent = h.text;
        p.appendChild(a);
      } else {
        const span = document.createElement("span");
        span.className = "eo-toc-entry-text";
        span.textContent = h.text;
        p.appendChild(span);
      }
      if (options.pages) setEntryPage(p, options.pageMap?.get(h.el), showDots, rightAlign, leader);
      nav.appendChild(p);
    }
    applyEntryStyles(nav, styleDefs);
    return nav;
  }

  const existingToc = (root) => (root && typeof root.querySelector === "function" ? root.querySelector(TOC_SELECTOR) : null);
  const titleOf = (nav) => {
    const titleP = nav.querySelector('p[data-eo-toc="0"]');
    return (titleP && entryTitle(titleP)) || DEFAULT_TITLE;
  };

  // The levels of a block: the number it was made with, else the deepest entry it holds (a file opened
  // from disk keeps no setting).
  function levelsOf(nav) {
    if (nav.dataset.tocLevels) return normalizeLevels(nav.dataset.tocLevels);
    const deepest = Math.max(0, ...Array.from(nav.querySelectorAll("p[data-eo-toc]"), (p) => Number(p.dataset.eoToc)));
    return normalizeLevels(deepest);
  }

  // The page options of a block: the ones it was made with, else what its entries show (a file opened from
  // disk keeps no setting).
  function optionsOf(nav) {
    if (!nav || !nav.dataset) {
      return { pages: false, dots: true, rightAlign: true, leader: "dot", hyperlinks: true, format: "template", scope: "document", includeLevels: null };
    }
    const shown = nav.querySelector("p[data-eo-toc-page]");
    const pages = nav.dataset.tocPages === undefined ? Boolean(shown) : nav.dataset.tocPages === "true";
    const rightAlign = nav.dataset.tocRight === undefined ? shown?.dataset.eoTocRight !== "false" : nav.dataset.tocRight === "true";
    const dotsFallback = nav.dataset.tocDots === undefined ? shown?.dataset.eoTocDots !== "false" : nav.dataset.tocDots === "true";
    const leader = normalizeLeader(nav.dataset.tocLeader ?? shown?.dataset.eoTocLeader, dotsFallback);
    const dots = rightAlign && leader !== "none";
    const hyperlinks = nav.dataset.tocHyperlinks === undefined ? Boolean(nav.querySelector("p[data-eo-toc] a")) || !nav.querySelector("p[data-eo-toc] .eo-toc-entry-text") : nav.dataset.tocHyperlinks === "true";
    const format = normalizeFormat(nav.dataset.tocFormat);
    const scope = normalizeScope(nav.dataset.tocScope || "document");
    const includeLevels = nav.dataset.tocLevelSet
      ? nav.dataset.tocLevelSet.split(",").map(numericLevel).filter((n) => Number.isInteger(n) && n >= 1 && n <= 6)
      : null;
    const root = nav.closest?.("#doc-editor") || nav.ownerDocument?.getElementById?.("doc-editor") || null;
    const styleDefs = { ...styleDefsOfDocument(root, TOC_STYLE_RE), ...parseStyleDefs(nav.dataset.tocStyleDefs) };
    return {
      pages, dots, rightAlign, leader, hyperlinks, format, scope,
      includeLevels: includeLevels?.length ? includeLevels : null,
      styles: parseStyleMap(nav.dataset.tocStyles),
      stylesEnabled: nav.dataset.tocStylesOn === undefined ? true : nav.dataset.tocStylesOn === "true",
      knownStyles: nav.dataset.tocKnownStyles ? (() => { try { const v = JSON.parse(nav.dataset.tocKnownStyles); return Array.isArray(v) ? v : null; } catch { return null; } })() : null,
      outlineLevels: nav.dataset.tocOutline === undefined ? null : nav.dataset.tocOutline === "true",
      entryFields: nav.dataset.tocFields === "true",
      styleDefs,
    };
  }

  // The block child of `root` that holds the range, or the first child.
  function insertionPoint(root, range) {
    let node = range?.startContainer ?? null;
    while (node && node.parentNode !== root) node = node.parentNode;
    return node ?? root.firstChild;
  }

  // Builds the block for headings matching `levels`/`scope`/`includeLevels` and puts it in place of `targetToc`
  // (or existing document TOC when `scope === "document"` and `replaceExisting !== false`), else before the caret block.
  function applyToc(root, levels, range = null, pageOptions = {}) {
    if (!root) return { changed: false, error: MSG_NO_EDITOR };
    const input = pageOptions && typeof pageOptions === "object" ? pageOptions : {};
    const includeLevels = Array.isArray(input.includeLevels)
      ? Array.from(new Set(input.includeLevels.map(numericLevel).filter((n) => Number.isInteger(n) && n >= 1 && n <= 6))).sort((a, b) => a - b)
      : [];
    const rightAlign = input.rightAlign !== false;
    const leader = normalizeLeader(input.leader, input.dots !== false);
    const styleMap = parseStyleMap(input.styles);
    const entryFields = input.entryFields === true;
    const knownStyles = Array.isArray(input.knownStyles) ? input.knownStyles : null;
    const options = {
      pages: input.pages === true,
      rightAlign,
      leader,
      dots: rightAlign && leader !== "none",
      hyperlinks: input.hyperlinks !== false,
      format: normalizeFormat(input.format),
      scope: normalizeScope(input.scope || "document"),
      includeLevels: includeLevels.length > 0 ? includeLevels : null,
      styles: styleMap,
      stylesEnabled: input.stylesEnabled !== false,
      knownStyles,
      outlineLevels: input.outlineLevels !== false,
      entryFields,
      styleDefs: input.styleDefs || {},
    };
    const shown = normalizeLevels(levels);
    const old = input.targetToc || (options.scope === "document" && input.replaceExisting !== false ? existingToc(root) : null);
    const anchor = old || topBlockOf(root, range?.startContainer ?? null) || root.firstChild;
    const collected = collectHeadings(root, shown, options.scope, anchor, options.includeLevels, {
      styles: styleMap,
      stylesEnabled: options.stylesEnabled,
      outlineLevels: options.outlineLevels,
      entryFields,
      knownStyles,
    });
    if (collected.error) return { changed: false, error: collected.error };
    assignHeadingIds(root, collected.headings, options.scope);
    const title = old ? titleOf(old) : (options.scope === "section" ? "섹션 목차" : DEFAULT_TITLE);
    const toc = buildToc(root.ownerDocument, collected.headings, title, shown, {
      ...options,
      pageMap: options.pages ? pageMap(root) : null,
    });
    if (old && old.parentNode) {
      old.parentNode.insertBefore(toc, old);
      old.remove();
    } else {
      root.insertBefore(toc, insertionPoint(root, range));
    }
    if (options.pages) settlePages(toc, collected.headings, options, root);
    return { changed: true, count: collected.headings.length, toc };
  }

  // Rebuilds the block that is in the document with its own levels and scope.
  function updateToc(root, targetToc = null) {
    if (!root) return { changed: false, error: MSG_NO_EDITOR };
    const old = targetToc || existingToc(root);
    return old ? applyToc(root, levelsOf(old), null, { ...optionsOf(old), targetToc: old }) : { changed: false, error: MSG_NO_TOC };
  }

  // Re-measures only the page numbers of the existing block, keeping its entries and settings.
  function refreshTocPages(root, targetToc = null) {
    if (!root) return { changed: false, error: MSG_NO_EDITOR };
    const toc = targetToc || existingToc(root);
    if (!toc) return { changed: false, error: MSG_NO_TOC };
    const entries = Array.from(toc.querySelectorAll("p[data-eo-toc]")).slice(1);
    const blockOptions = optionsOf(toc);
    if (!blockOptions.pages) return { changed: false, count: entries.length };
    const pages = pageMap(root);
    if (!pages) return { changed: false, count: entries.length };
    let changed = 0;
    for (const entry of entries) {
      const heading = headingFor(root, entry);
      const page = heading ? pages.get(heading) : undefined;
      const previous = entry.dataset.eoTocPage === undefined ? undefined : Number(entry.dataset.eoTocPage);
      if (page === previous) continue;
      setEntryPage(entry, page, blockOptions.dots, blockOptions.rightAlign, blockOptions.leader);
      changed += 1;
    }
    return { changed: changed > 0, count: entries.length };
  }

  // The heading an entry points at: by the link's id, else (an entry read from a file) the heading of the
  // same level and text that comes as often before it as the entry's twins do.
  function headingFor(root, entry) {
    if (!root || !entry || typeof root.querySelectorAll !== "function") return null;
    const id = String(entry.querySelector?.("a")?.getAttribute("href") || "").slice(1);
    const all = outlineCandidates(root).filter((el) => levelOf(el) > 0 && !isExcludedOutline(el, root))
      .concat(Array.from(root.querySelectorAll?.(TC_FIELD_SELECTOR) || []).filter((el) => !outsideBody(el)));
    if (id) {
      const byId = all.find((h) => h.id === id);
      if (byId) return byId;
    }
    const level = Number(entry.dataset?.eoToc);
    if (!Number.isInteger(level) || level < 1 || level > 9) return null;
    const text = entryTitle(entry);
    if (!text) return null;
    let ordinal = 0;
    const peers = entry.parentNode?.querySelectorAll?.("p[data-eo-toc]") || [];
    for (const p of peers) {
      if (p === entry) break;
      if (Number(p.dataset?.eoToc) === level && entryTitle(p) === text) ordinal += 1;
    }
    let seen = 0;
    for (const h of all) {
      if (levelOf(h) === level && entryTitle(h) === text) {
        if (seen === ordinal) return h;
        seen += 1;
      }
    }
    return null;
  }

  // ---- dialog and navigation ------------------------------------------------------------------

  const TOC_AUTH_CATEGORIES = [
    ["all", "모두"], ["cases", "판례"], ["statutes", "법령"], ["other", "기타 권한"],
    ["rules", "규칙"], ["treatises", "규약"], ["regulations", "법규"], ["constitutional", "조항"],
  ];
  const AUTH_CATEGORY_NUMBER = { cases: 1, statutes: 2, other: 3, rules: 4, treatises: 5, regulations: 6, constitutional: 7 };
  const AUTH_CATEGORY_BY_NUMBER = { 1: "cases", 2: "statutes", 3: "other", 4: "rules", 5: "treatises", 6: "regulations", 7: "constitutional" };
  const AUTH_CATEGORY_BY_LABEL = Object.fromEntries(TOC_AUTH_CATEGORIES.map(([key, label]) => [label, key]));
  // Labels written by earlier builds stay readable in saved TA instructions.
  const AUTH_CATEGORY_ALIASES = { "기타 근거": "other", "조약": "treatises", "규정": "regulations", "헌법": "constitutional" };
  const authCategoryOf = (raw) => AUTH_CATEGORY_BY_LABEL[raw] || AUTH_CATEGORY_ALIASES[raw] || (Object.hasOwn(AUTH_CATEGORY_NUMBER, raw) ? raw : raw === "all" ? "all" : raw);
  const AUTH_FORMAT_PROPS = ["fontFamily", "fontSize", "fontWeight", "fontStyle", "textDecoration", "color"];
  const AUTH_FORMAT_TAGS = {
    B: { fontWeight: "700" }, STRONG: { fontWeight: "700" },
    I: { fontStyle: "italic" }, EM: { fontStyle: "italic" },
    U: { textDecoration: "underline" },
    S: { textDecoration: "line-through" }, STRIKE: { textDecoration: "line-through" },
  };
  // 원래 설정된 서식을 유지: the formatting of the citation's TA entry in the body, nearest style first.
  function markFormatOf(span, root) {
    const format = {};
    for (let el = span; el && el !== root; el = el.parentElement) {
      if (el.nodeType !== 1) break;
      const tag = AUTH_FORMAT_TAGS[String(el.tagName || "").toUpperCase()];
      if (tag) for (const [prop, value] of Object.entries(tag)) if (!format[prop]) format[prop] = value;
      const style = el.style;
      if (!style) continue;
      for (const prop of AUTH_FORMAT_PROPS) {
        if (!format[prop] && style[prop]) format[prop] = style[prop];
      }
    }
    return format;
  }
  function applyMarkFormat(row, format) {
    for (const prop of AUTH_FORMAT_PROPS) {
      if (format && format[prop]) row.style[prop] = format[prop];
    }
  }

  function taFieldInfo(node) {
    const code = String(node?.dataset?.eoFieldCode ?? "").trim();
    if (!/^TA(?:\s|$)/i.test(code)) return null;
    if (/[\u0000-\u001f\u007f-\u009f]/.test(code)) return null;
    const m = /^TA\s+"((?:[^"\\]|\\.)*)"([\s\S]*)$/i.exec(code);
    if (!m) return null;
    const text = m[1].replaceAll(/\\(.)/g, "$1").replaceAll(/\s+/g, " ").trim();
    if (!text || text.length > MAX_TITLE_CHARS) return null;
    const quoted = /\\c\s+"([^"]{1,40})"/i.exec(m[2])?.[1]?.trim() || "";
    const numeral = /\\c\s+(\d+)(?![\d"'])/i.exec(m[2])?.[1] || "";
    const category = quoted ? authCategoryOf(quoted) : numeral ? (AUTH_CATEGORY_BY_NUMBER[Number(numeral)] || "cases") : "cases";
    return { text, category, rawCategory: quoted || numeral };
  }

  function createDocToc(deps) {
    const { document, getRange, withUndo, setFeedback, runCommand } = deps;
    const byId = (id) => document.getElementById(id);
    const stylesApi = () => host.__CONSORSOFFICE_DOC_STYLES__;
    const indexApi = () => host.__CONSORSOFFICE_DOC_INDEX__;
    const figuresApi = () => host.__CONSORSOFFICE_DOC_FIGURES__;
    const genApi = () => host.__CONSORSOFFICE_DOC_GEN_LIST__;
    const editor = () => byId("doc-editor");
    let kit = null;
    const dialogKit = () => kit || (kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document));
    const hydrate = (id) => host.__CONSORSOFFICE_DIALOG_LAZY__?.hydrateDialog?.(id, document) || byId(id);
    const openDlg = (id) => {
      hydrate(id);
      const dlg = byId(id);
      if (!dlg) return null;
      if (typeof dlg.showModal === "function") {
        if (!dlg.open) dlg.showModal();
      } else dlg.setAttribute("open", "");
      return dlg;
    };
    const closeDlg = (id) => {
      const dlg = byId(id);
      if (!dlg) return;
      if (typeof dlg.close === "function") {
        if (dlg.open || dlg.hasAttribute?.("open")) dlg.close();
      } else dlg.removeAttribute("open");
    };
    const cmdEnv = () => ({ document, module: "DOC", env: host, editor: editor(), runs: { currentRange: getRange, withUndo } });
    const runWordCommand = (cmd) => host.__CONSORSOFFICE_DOC_WORD_COMMANDS__?.run?.(cmd, cmdEnv()) ?? false;

    let draft = null;
    let optionsDraft = null;
    let styleDraft = null;

    const ui = () => ({
      dialog: byId("doc-toc-dialog"),
      tabs: Array.from(byId("doc-toc-dialog")?.querySelectorAll?.("[data-toc-tab]") || []),
      panes: Array.from(byId("doc-toc-dialog")?.querySelectorAll?.("[data-toc-pane]") || []),
      levels: byId("doc-toc-levels"),
      pages: byId("doc-toc-pages"),
      right: byId("doc-toc-right"),
      fill: byId("doc-toc-fill"),
      hyperlinks: byId("doc-toc-hyperlinks"),
      format: byId("doc-toc-format"),
      printPreview: byId("doc-toc-print-preview"),
      webPreview: byId("doc-toc-web-preview"),
      status: byId("doc-toc-status"),
      apply: byId("btn-doc-toc-apply"),
    });
    const updateUi = () => ({
      dialog: byId("doc-toc-update-dialog"), pages: byId("doc-toc-update-pages"), all: byId("doc-toc-update-all"),
      ok: byId("btn-doc-toc-update-ok"),
    });

    const availableStyles = (root) => {
      if (!root) return ["제목 1", "제목 2", "제목 3", "제목 4", "제목 5", "제목 6"];
      const list = ["제목 1", "제목 2", "제목 3", "제목 4", "제목 5", "제목 6"];
      const seen = new Set(list);
      for (const def of stylesApi()?.stylesOf?.(root) || []) {
        const name = def?.name;
        if (name && name !== "표준" && !seen.has(name)) { seen.add(name); list.push(name); }
      }
      for (const el of Array.from(root.querySelectorAll?.("[data-eo-style]") || [])) {
        const name = el.dataset?.eoStyle;
        if (name && name !== "표준" && !seen.has(name)) { seen.add(name); list.push(name); }
      }
      return list;
    };
    const defaultStyleMap = (levels) => {
      const map = {};
      for (let lv = 1; lv <= Math.min(6, normalizeLevels(levels)); lv += 1) map["제목 " + lv] = lv;
      return map;
    };

    const loadTocState = (root, old) => {
      const levels = old ? levelsOf(old) : DEFAULT_LEVELS;
      const opts = old ? optionsOf(old) : {
        pages: true, dots: true, rightAlign: true, leader: "dot", hyperlinks: true, format: "template",
        scope: "document", includeLevels: null, styles: null, stylesEnabled: true, knownStyles: null,
        outlineLevels: null, entryFields: false, styleDefs: {},
      };
      const names = availableStyles(root);
      const known = Array.from(new Set([...(opts.knownStyles || []), ...names, ...Object.keys(opts.styles || {})]));
      const styles = opts.styles || (opts.stylesEnabled === false ? null : defaultStyleMap(levels));
      const styleDefs = { ...styleDefsOfDocument(root, TOC_STYLE_RE), ...(opts.styleDefs || {}) };
      return {
        levels: String(levels), pages: opts.pages, rightAlign: opts.rightAlign !== false, leader: opts.leader || "dot",
        hyperlinks: opts.hyperlinks !== false, format: opts.format || "template",
        options: {
          stylesEnabled: opts.stylesEnabled !== false,
          styles: styles ? { ...styles } : {},
          usedStyles: Boolean(opts.styles),
          knownStyles: known,
          outlineLevels: opts.outlineLevels === null || opts.outlineLevels === undefined ? true : opts.outlineLevels,
          entryFields: opts.entryFields === true,
        },
        styleDefs,
        customizedOptions: Boolean(opts.styles || opts.knownStyles),
        old,
      };
    };
    const loadIndexState = (root) => {
      const first = genApi()?.blocksOf?.(root, "index")?.[0] || null;
      const opts = first ? indexApi().indexOptionsOf(first) : { columns: 2, rightAlign: false, type: "indented", leader: "dot", format: "template", lang: "ko" };
      return { ...opts, styleDefs: { ...styleDefsOfDocument(root, INDEX_STYLE_RE) }, old: first };
    };
    const figureStyleNames = (root) => Array.from(new Set(["캡션", ...availableStyles(root), "표준"]));
    const figureIdentifierNames = (root, current = "") => {
      const api = figuresApi();
      const base = api?.IDENTIFIER_CHOICES || ["A", "B", "C", "D", "E", "F"];
      const used = api?.tcIdentifiers?.(root) || [];
      return Array.from(new Set([...base, ...used, current].filter(Boolean)));
    };
    const loadFiguresState = (root) => {
      const labels = Array.from(new Set([...(figuresApi()?.captionParagraphs?.(root) || []).map((c) => c.label).filter(Boolean), "그림", "표", "수식"]));
      const first = genApi()?.blocksOf?.(root, "captions")?.[0] || null;
      const opts = first ? figuresApi().optionsOf(first) : { pages: true, dots: true, rightAlign: true, includeLabel: true, format: "template", leader: "dot", hyperlinks: true, source: "style", style: "캡션", identifier: "" };
      const label = genApi()?.sourceOf?.(first?.dataset?.eoTocSource)?.label || labels[0] || "그림";
      const source = opts.source === "fields" || opts.source === "both" ? opts.source : "style";
      const identifier = opts.identifier || figuresApi()?.tcIdentifiers?.(root)?.[0] || "F";
      return {
        label, labels, pages: opts.pages, rightAlign: opts.rightAlign !== false, includeLabel: opts.includeLabel !== false,
        format: opts.format || "template", leader: opts.leader || "dot", hyperlinks: opts.hyperlinks !== false,
        source, styleOn: source !== "fields", fieldsOn: source === "fields" || source === "both",
        style: opts.style || "캡션", identifier,
        styleDefs: { ...styleDefsOfDocument(root, TOC_STYLE_RE) },
      };
    };
    const loadAuthoritiesState = (root) => {
      const old = root?.querySelector?.('nav.eo-doc-toc[data-eo-toc-source="authorities"]') || null;
      const cat = old?.dataset?.tocAuthCategory;
      return {
        category: cat && TOC_AUTH_CATEGORIES.some(([key]) => key === cat) ? cat : "all",
        passim: old?.dataset?.tocAuthPassim === "true",
        keepFormat: old?.dataset?.tocAuthKeep === undefined ? true : old.dataset.tocAuthKeep === "true",
        leader: old?.dataset?.tocLeader || "dot",
        format: old?.dataset?.tocFormat || "template",
        styleDefs: { ...styleDefsOfDocument(root, TOC_STYLE_RE) },
        old,
      };
    };

    const paintPreviewRow = (row, level, defs) => {
      const def = defs?.[level];
      if (!def) return;
      row.dataset.eoStyle = def.name;
      if (def.font) row.style.fontFamily = def.font;
      if (def.sizeHalfPt) row.style.fontSize = def.sizeHalfPt / 2 + "pt";
      if (def.bold) row.style.fontWeight = "700";
      if (def.italic) row.style.fontStyle = "italic";
      if (def.underline) row.style.textDecoration = "underline";
      if (def.color) row.style.color = "#" + String(def.color).toLowerCase();
    };

    const previewLevels = () => {
      const els = ui();
      const levels = normalizeLevels(els.levels?.value ?? draft?.toc?.levels);
      const o = draft?.toc?.options;
      if (o && o.stylesEnabled && o.styles && Object.keys(o.styles).length > 0) {
        const set = new Set(Object.values(o.styles).filter((n) => n >= 1 && n <= levels));
        if (o.outlineLevels) {
          for (let lv = 1; lv <= levels; lv += 1) {
            const styleName = "제목 " + lv;
            if (!Object.hasOwn(o.styles, styleName) && !(o.knownStyles || []).includes(styleName)) set.add(lv);
          }
        }
        if (o.entryFields) set.add(1);
        if (set.size > 0) return Array.from(set).sort((a, b) => a - b);
      }
      return Array.from({ length: levels }, (_, i) => i + 1);
    };

    const renderPreviews = () => {
      const els = ui();
      const showPages = Boolean(els.pages?.checked);
      const rightAlign = els.right ? Boolean(els.right.checked) : true;
      const leader = normalizeLeader(els.fill?.value, true);
      const useLinks = els.hyperlinks ? Boolean(els.hyperlinks.checked) : true;
      const format = normalizeFormat(els.format?.value);
      const defs = draft?.toc?.styleDefs || {};
      const samplePages = [1, 3, 5, 6, 8, 9, 10, 11, 12];
      const levels = previewLevels();
      if (els.printPreview) {
        els.printPreview.dataset.tocFormat = format;
        const rows = [];
        for (const lv of levels) {
          const row = document.createElement("div");
          row.className = "doc-toc-pv-row";
          row.dataset.level = String(lv);
          if (!rightAlign) row.dataset.right = "false";
          paintPreviewRow(row, lv, defs);
          const title = document.createElement("span");
          title.className = "doc-toc-pv-title";
          title.textContent = "제목 " + lv;
          row.appendChild(title);
          if (showPages) {
            if (rightAlign && leader !== "none") {
              const lead = document.createElement("span");
              lead.className = "doc-toc-pv-leader";
              lead.dataset.leader = leader;
              row.appendChild(lead);
            }
            const num = document.createElement("span");
            num.className = "doc-toc-pv-page";
            num.textContent = String(samplePages[lv - 1] ?? lv);
            row.appendChild(num);
          }
          rows.push(row);
        }
        els.printPreview.replaceChildren(...rows);
      }
      if (els.webPreview) {
        els.webPreview.dataset.tocFormat = format;
        const rows = [];
        for (const lv of levels) {
          const row = document.createElement("div");
          row.className = "doc-toc-pv-row";
          row.dataset.level = String(lv);
          paintPreviewRow(row, lv, defs);
          const title = document.createElement("span");
          title.className = useLinks ? "doc-toc-pv-link" : "doc-toc-pv-title";
          title.textContent = "제목 " + lv;
          row.appendChild(title);
          if (!useLinks && showPages) {
            if (rightAlign && leader !== "none") {
              const lead = document.createElement("span");
              lead.className = "doc-toc-pv-leader";
              lead.dataset.leader = leader;
              row.appendChild(lead);
            }
            const num = document.createElement("span");
            num.className = "doc-toc-pv-page";
            num.textContent = String(samplePages[lv - 1] ?? lv);
            row.appendChild(num);
          }
          rows.push(row);
        }
        els.webPreview.replaceChildren(...rows);
      }
    };

    const syncFill = () => {
      const els = ui();
      const pagesOn = Boolean(els.pages?.checked);
      if (els.right) els.right.disabled = !pagesOn;
      const rightOn = els.right ? Boolean(els.right.checked) : true;
      if (els.fill) {
        els.fill.disabled = !pagesOn || !rightOn;
        els.fill.dispatchEvent?.(new Event("change", { bubbles: false }));
      }
      renderPreviews();
    };

    const indexDraftOptions = () => {
      const typeEl = byId("doc-toc-index-type-runin");
      const type = typeEl?.checked ? "runin" : "indented";
      const colsEl = byId("doc-toc-index-cols");
      const cols = Number(colsEl?.value);
      return {
        columns: Number.isInteger(cols) && cols >= 1 && cols <= 4 ? cols : 2,
        rightAlign: Boolean(byId("doc-toc-index-right")?.checked),
        type,
        leader: byId("doc-toc-index-leader")?.value || "dot",
        format: byId("doc-toc-index-format")?.value || "template",
        lang: byId("doc-toc-index-lang")?.value || "ko",
      };
    };
    const renderIndexPreview = () => {
      const box = byId("doc-toc-index-preview");
      if (!box) return;
      const opts = indexDraftOptions();
      box.dataset.idxType = opts.type;
      const root = editor();
      let lines = [];
      const collected = root && indexApi()?.collectMarks ? indexApi().collectMarks(root) : { error: MSG_NO_HEADINGS };
      if (collected.marks) {
        lines = indexApi().linesOf(indexApi().entriesOf(collected.marks), opts);
      } else {
        lines = [
          { role: 10, text: "ㄱ" }, { role: 1, text: "그래픽, 2" }, { role: 2, text: "소형성대, 목성 장조" },
          { role: 1, text: "대기" }, { role: 1, text: "지구" }, { role: 1, text: "외기권, 4" },
        ];
      }
      const rows = lines.slice(0, 24).map(({ role, text }) => {
        const row = document.createElement("div");
        row.className = "doc-toc-idx-line";
        row.dataset.role = String(role);
        row.textContent = String(text).replaceAll("\t", " ");
        return row;
      });
      box.replaceChildren(...rows);
    };
    const syncIndexControls = () => {
      const right = Boolean(byId("doc-toc-index-right")?.checked);
      const leader = byId("doc-toc-index-leader");
      if (leader) leader.disabled = !right;
      const auto = byId("btn-doc-toc-index-automark");
      if (auto) auto.disabled = false;
      renderIndexPreview();
    };

    const figuresDraftOptions = () => {
      const showPages = Boolean(byId("doc-toc-figures-pages")?.checked);
      const rightAlign = Boolean(byId("doc-toc-figures-right")?.checked);
      const leader = byId("doc-toc-figures-fill")?.value || "dot";
      return {
        label: byId("doc-toc-figures-label")?.value || "그림",
        pages: showPages,
        rightAlign,
        includeLabel: Boolean(byId("doc-toc-figures-include-label")?.checked),
        format: byId("doc-toc-figures-format")?.value || "template",
        leader,
        dots: rightAlign && leader !== "none",
        hyperlinks: Boolean(byId("doc-toc-figures-hyperlinks")?.checked),
        source: draft?.figures?.source === "fields" || draft?.figures?.source === "both" ? draft.figures.source : "style",
        style: draft?.figures?.style || "캡션",
        identifier: draft?.figures?.identifier || "F",
      };
    };
    const renderFiguresPreview = () => {
      const opts = figuresDraftOptions();
      const root = editor();
      let entries = [];
      const collected = root ? figuresApi()?.collectCaptions?.(root, opts.label, opts) : null;
      if (collected?.captions) entries = collected.captions.map((c) => c.text);
      if (entries.length === 0) entries = [`${opts.label} 1: 제목 1`, `${opts.label} 2: 제목 2`, `${opts.label} 3: 제목 3`];
      const samplePages = [1, 3, 5, 6];
      const defs = draft?.figures?.styleDefs || {};
      const build = (box, linked) => {
        if (!box) return;
        box.dataset.tocFormat = opts.format;
        const rows = entries.slice(0, 24).map((text, i) => {
          const row = document.createElement("div");
          row.className = "doc-toc-pv-row";
          row.dataset.level = "1";
          if (!opts.rightAlign) row.dataset.right = "false";
          paintPreviewRow(row, 1, defs);
          const span = document.createElement("span");
          span.className = linked ? "doc-toc-pv-link" : "doc-toc-pv-title";
          span.textContent = text;
          row.appendChild(span);
          if (opts.pages && (!linked || !opts.hyperlinks)) {
            if (opts.rightAlign && opts.leader !== "none") {
              const lead = document.createElement("span");
              lead.className = "doc-toc-pv-leader";
              lead.dataset.leader = opts.leader;
              row.appendChild(lead);
            }
            const num = document.createElement("span");
            num.className = "doc-toc-pv-page";
            num.textContent = String(samplePages[i % samplePages.length]);
            row.appendChild(num);
          }
          return row;
        });
        box.replaceChildren(...rows);
      };
      build(byId("doc-toc-figures-preview"), false);
      build(byId("doc-toc-figures-web-preview"), true);
    };
    const syncFiguresControls = () => {
      const pagesOn = Boolean(byId("doc-toc-figures-pages")?.checked);
      const right = byId("doc-toc-figures-right");
      const fill = byId("doc-toc-figures-fill");
      if (right) right.disabled = !pagesOn;
      if (fill) fill.disabled = !pagesOn || !right?.checked;
      renderFiguresPreview();
    };

    const authoritiesDraftOptions = () => ({
      category: draft?.authorities?.category || "all",
      passim: Boolean(byId("doc-toc-auth-passim")?.checked),
      keepFormat: Boolean(byId("doc-toc-auth-keep")?.checked),
      leader: byId("doc-toc-auth-leader")?.value || "dot",
      format: byId("doc-toc-auth-format")?.value || "template",
    });
    const collectAuthorityMarks = (root) => {
      if (!root) return [];
      const marks = [];
      for (const span of Array.from(root.querySelectorAll?.('[data-eo-field-code^="TA"]') || [])) {
        if (span.closest?.("[data-eo-notes], [data-eo-comments], [data-eo-hf], nav.eo-doc-toc")) continue;
        const info = taFieldInfo(span);
        if (info) marks.push({ span, ...info, format: markFormatOf(span, root) });
      }
      return marks;
    };
    const authorityEntries = (marks, opts) => {
      const groups = new Map();
      for (const m of marks) {
        const key = m.category + "\u0000" + m.text;
        let group = groups.get(key);
        if (!group) {
          group = { text: m.text, pages: [], format: {} };
          groups.set(key, group);
        }
        for (const [prop, value] of Object.entries(m.format || {})) {
          if (!group.format[prop] && value) group.format[prop] = value;
        }
        const page = genApi()?.pageOf?.(m.span);
        if (page !== undefined && !group.pages.includes(page)) group.pages.push(page);
      }
      return Array.from(groups.values()).map((group) => {
        const pageText = opts.passim && group.pages.length >= 5 ? "여러 곳에서 인용" : group.pages.join(", ");
        return { level: 1, text: group.text + (pageText ? ", " + pageText : ""), format: group.format };
      });
    };
    const renderAuthoritiesPreview = () => {
      const box = byId("doc-toc-auth-preview");
      if (!box) return;
      const opts = authoritiesDraftOptions();
      const marks = collectAuthorityMarks(editor()).filter((m) => opts.category === "all" || m.category === opts.category);
      const defs = draft?.authorities?.styleDefs || {};
      let lines;
      if (marks.length > 0) lines = authorityEntries(marks, opts);
      else lines = [{ level: 1, text: "Baldwin v. Alberti, 58 Wn. 2d 243 (1961), 6" }, { level: 1, text: "사례 인용 2" }];
      box.dataset.tocFormat = opts.format;
      box.replaceChildren(...lines.map(({ level, text, format }) => {
        const row = document.createElement("div");
        row.className = "doc-toc-pv-row";
        row.dataset.level = String(level);
        paintPreviewRow(row, level, defs);
        if (opts.keepFormat) applyMarkFormat(row, format);
        const span = document.createElement("span");
        span.className = "doc-toc-pv-title";
        span.textContent = text;
        row.appendChild(span);
        return row;
      }));
    };

    const renderAuthoritiesCategories = () => {
      const list = byId("doc-toc-auth-categories");
      if (!list) return;
      const selected = draft?.authorities?.category || "all";
      const items = TOC_AUTH_CATEGORIES.map(([value, label]) => {
        const li = document.createElement("li");
        li.dataset.value = value;
        li.setAttribute("role", "option");
        li.setAttribute("aria-selected", value === selected ? "true" : "false");
        li.textContent = label;
        return li;
      });
      list.replaceChildren(...items);
    };

    const saveStyleDefs = (root, re, defs) => {
      const api = stylesApi();
      if (!api?.storeStyles || !root) return false;
      const cleanDefs = [];
      for (const [key, raw] of Object.entries(defs || {})) {
        if (!raw || typeof raw !== "object" || typeof raw.name !== "string") continue;
        const cleaned = host.__CONSORSOFFICE_SAVE_DOC_META__?.readWordMeta?.(JSON.stringify({ styles: [raw] }))?.styles?.[0];
        if (cleaned) cleanDefs.push(cleaned);
      }
      if (cleanDefs.length === 0 && Object.keys(defs || {}).length === 0) {
        const current = api.stylesOf(root) || [];
        const kept = current.filter((s) => !re.test(s.name || ""));
        if (kept.length === current.length) return false;
        api.storeStyles({ editor: root }, kept);
        return true;
      }
      const current = api.stylesOf(root) || [];
      const kept = current.filter((s) => !re.test(s.name || ""));
      const names = new Set(cleanDefs.map((s) => s.name));
      const next = [...kept.filter((s) => !names.has(s.name)), ...cleanDefs];
      api.storeStyles({ editor: root }, next);
      return true;
    };

    function setTab(tab) {
      if (!draft) return;
      const valid = ["index", "toc", "figures", "authorities"].includes(tab) ? tab : "toc";
      draft.tab = valid;
      const title = byId("doc-toc-dialog-title");
      if (title) title.textContent = { index: "색인", toc: "목차", figures: "그림 목차", authorities: "관련 근거 목차" }[valid];
      const els = ui();
      for (const btn of els.tabs) {
        const on = btn.dataset.tocTab === valid;
        btn.classList.toggle("active", on);
        btn.setAttribute("aria-selected", on ? "true" : "false");
        btn.tabIndex = on ? 0 : -1;
      }
      for (const pane of els.panes) pane.hidden = pane.dataset.tocPane !== valid;
      if (valid === "index") renderIndexPreview();
      if (valid === "figures") renderFiguresPreview();
      if (valid === "authorities") renderAuthoritiesPreview();
      if (valid === "toc") renderPreviews();
    }

    function open() {
      const root = editor();
      if (!root) {
        setFeedback?.(MSG_NO_EDITOR);
        return false;
      }
      hydrate("doc-toc-dialog");
      const els = ui();
      const old = existingToc(root);
      draft = {
        root, old, tab: "toc",
        toc: loadTocState(root, old),
        index: loadIndexState(root),
        figures: loadFiguresState(root),
        authorities: loadAuthoritiesState(root),
      };
      els.levels.value = draft.toc.levels;
      els.pages.checked = draft.toc.pages;
      if (els.right) els.right.checked = draft.toc.rightAlign;
      els.fill.value = draft.toc.leader || "dot";
      if (els.hyperlinks) els.hyperlinks.checked = draft.toc.hyperlinks;
      if (els.format) els.format.value = draft.toc.format;
      els.fill.dispatchEvent?.(new Event("change", { bubbles: false }));
      els.format?.dispatchEvent?.(new Event("change", { bubbles: false }));

      const idx = draft.index;
      if (idx.type === "runin") byId("doc-toc-index-type-runin").checked = true;
      else byId("doc-toc-index-type-indented").checked = true;
      byId("doc-toc-index-cols").value = String(idx.columns);
      byId("doc-toc-index-right").checked = idx.rightAlign;
      byId("doc-toc-index-leader").value = idx.leader;
      byId("doc-toc-index-format").value = idx.format;
      byId("doc-toc-index-lang").value = idx.lang;

      const fig = draft.figures;
      const labelSel = byId("doc-toc-figures-label");
      const labelNames = Array.from(new Set([...fig.labels, fig.label].filter(Boolean)));
      labelSel.replaceChildren(...labelNames.map((label) => Object.assign(document.createElement("option"), { value: label, textContent: label })));
      labelSel.value = fig.label;
      populateFigOptionControls(root, fig);
      byId("doc-toc-figures-pages").checked = fig.pages;
      byId("doc-toc-figures-right").checked = fig.rightAlign;
      byId("doc-toc-figures-include-label").checked = fig.includeLabel;
      byId("doc-toc-figures-format").value = fig.format;
      byId("doc-toc-figures-fill").value = fig.leader;
      byId("doc-toc-figures-hyperlinks").checked = fig.hyperlinks;

      const auth = draft.authorities;
      byId("doc-toc-auth-passim").checked = auth.passim;
      byId("doc-toc-auth-keep").checked = auth.keepFormat;
      byId("doc-toc-auth-leader").value = auth.leader;
      byId("doc-toc-auth-format").value = auth.format;
      renderAuthoritiesCategories();

      for (const id of ["doc-toc-status", "doc-toc-index-status", "doc-toc-figures-status", "doc-toc-auth-status", "doc-toc-fig-options-status"]) {
        const st = byId(id);
        if (st) st.textContent = "";
      }
      syncFill();
      syncIndexControls();
      syncFiguresControls();
      setTab("toc");
      openDlg("doc-toc-dialog");
      els.levels.focus?.();
      return true;
    }

    const statusForTab = (tab) => ({
      toc: byId("doc-toc-status"), index: byId("doc-toc-index-status"),
      figures: byId("doc-toc-figures-status"), authorities: byId("doc-toc-auth-status"),
    }[tab] || byId("doc-toc-status"));
    const showPaneStatus = (tab, text) => {
      if (draft && draft.tab !== tab) setTab(tab);
      const el = statusForTab(tab);
      if (el) el.textContent = text;
    };

    function applyTocTab() {
      const root = editor();
      const els = ui();
      const levels = normalizeLevels(els.levels?.value);
      const rightAlign = els.right ? Boolean(els.right.checked) : true;
      const leader = normalizeLeader(els.fill?.value, true);
      const hyperlinks = els.hyperlinks ? Boolean(els.hyperlinks.checked) : true;
      const format = normalizeFormat(els.format?.value);
      const pages = Boolean(els.pages?.checked);
      const o = draft.toc.options;
      const useStyles = o.stylesEnabled && o.styles && Object.keys(o.styles).length > 0;
      const styles = useStyles ? { ...o.styles } : null;
      const tocOptions = {
        pages, rightAlign, leader, dots: rightAlign && leader !== "none", hyperlinks, format,
        styles, stylesEnabled: o.stylesEnabled !== false, knownStyles: o.knownStyles || Object.keys(styles || {}),
        outlineLevels: o.outlineLevels !== false, entryFields: o.entryFields === true,
        styleDefs: { ...draft.toc.styleDefs },
      };
      const collected = collectHeadings(root, levels, "document", null, null, tocOptions);
      if (collected.error) {
        showPaneStatus("toc", collected.error);
        return;
      }
      if (useStyles) {
        for (const lv of collected.levels || []) {
          if (lv >= 1 && lv <= 9 && !tocOptions.styleDefs[lv]) tocOptions.styleDefs[lv] = defaultStyleDef("목차", lv);
        }
      }
      closeDlg("doc-toc-dialog");
      const payload = { levels, ...tocOptions };
      draft = null;
      void runCommand(payload).catch(() => {});
    }

    function applyIndexTab() {
      const root = editor();
      const api = indexApi();
      const opts = indexDraftOptions();
      const collected = api?.collectMarks ? api.collectMarks(root) : { error: "색인 항목 없음" };
      if (collected.error) {
        showPaneStatus("index", collected.error);
        return;
      }
      const old = genApi()?.blocksOf?.(root, "index")?.[0] || null;
      const styleDefs = { ...(draft.index.styleDefs || {}) };
      let result = null;
      withUndo(() => {
        result = api.applyIndex(root, opts, { old, range: getRange() });
        const defs = ensureStyleDefs(styleDefs, result?.nav, "색인");
        saveStyleDefs(root, INDEX_STYLE_RE, defs);
        if (result?.nav) {
          result.nav.dataset.tocStyleDefs = JSON.stringify(defs);
          applyEntryStyles(result.nav, defs);
        }
        return { changed: !result?.error };
      });
      if (result?.error) {
        showPaneStatus("index", result.error);
        return;
      }
      closeDlg("doc-toc-dialog");
      draft = null;
      setFeedback?.(`색인 ${result?.count ?? 0}줄`);
      root.focus?.();
    }

    function applyFiguresTab() {
      const root = editor();
      const api = figuresApi();
      const opts = figuresDraftOptions();
      const collected = api?.collectCaptions ? api.collectCaptions(root, opts.label, opts) : { error: "캡션 없음" };
      if (collected.error) {
        showPaneStatus("figures", collected.error);
        return;
      }
      const old = genApi()?.blocksOf?.(root, "captions")?.find((nav) => genApi()?.sourceOf?.(nav.dataset?.eoTocSource)?.label === opts.label) || null;
      const styleDefs = { ...(draft.figures.styleDefs || {}) };
      let result = null;
      withUndo(() => {
        result = api.applyList(root, opts.label, { ...opts, styleDefs }, { old, range: getRange() });
        const defs = ensureStyleDefs(styleDefs, result?.nav, "목차");
        saveStyleDefs(root, TOC_STYLE_RE, defs);
        if (result?.nav) {
          result.nav.dataset.tocStyleDefs = JSON.stringify(defs);
          applyEntryStyles(result.nav, defs);
        }
        return { changed: !result?.error };
      });
      if (result?.error) {
        showPaneStatus("figures", result.error);
        return;
      }
      closeDlg("doc-toc-dialog");
      draft = null;
      setFeedback?.("그림 목차 " + (result?.count ?? 0) + "항목");
      root.focus?.();
    }

    function applyAuthoritiesTab() {
      const root = editor();
      const opts = authoritiesDraftOptions();
      const marks = collectAuthorityMarks(root).filter((m) => opts.category === "all" || m.category === opts.category);
      if (marks.length === 0) {
        showPaneStatus("authorities", "인용 표시 없음");
        return;
      }
      const styleDefs = { ...(draft.authorities.styleDefs || {}), ...(draft.authorities.styleDefs?.[1] ? {} : { 1: defaultStyleDef("목차", 1) }) };
      const old = root.querySelector('nav.eo-doc-toc[data-eo-toc-source="authorities"]') || null;
      const lines = authorityEntries(marks, opts);
      let nav = null;
      withUndo(() => {
        saveStyleDefs(root, TOC_STYLE_RE, styleDefs);
        nav = document.createElement("nav");
        nav.className = "eo-doc-toc";
        nav.dataset.docToc = "true";
        nav.dataset.eoTocSource = "authorities";
        nav.dataset.tocPages = String(false);
        nav.dataset.tocDots = String(false);
        nav.dataset.tocRight = String(false);
        nav.dataset.tocLeader = opts.leader;
        nav.dataset.tocFormat = opts.format;
        nav.dataset.tocAuthCategory = opts.category;
        nav.dataset.tocAuthPassim = String(opts.passim);
        nav.dataset.tocAuthKeep = String(opts.keepFormat);
        nav.dataset.tocStyleDefs = JSON.stringify(styleDefs);
        nav.setAttribute("contenteditable", "false");
        const rows = lines.map((line) => {
          const p = document.createElement("p");
          p.dataset.eoToc = String(line.level);
          p.textContent = line.text;
          nav.appendChild(p);
          return p;
        });
        applyEntryStyles(nav, styleDefs);
        if (opts.keepFormat) rows.forEach((p, i) => applyMarkFormat(p, lines[i].format));
        genApi()?.place?.(root, nav, old, getRange());
        return { changed: true };
      });
      closeDlg("doc-toc-dialog");
      draft = null;
      setFeedback?.("관련 근거 목차 " + marks.length + "항목");
      root.focus?.();
    }

    function apply() {
      if (!draft) return;
      if (draft.tab === "index") return applyIndexTab();
      if (draft.tab === "figures") return applyFiguresTab();
      if (draft.tab === "authorities") return applyAuthoritiesTab();
      return applyTocTab();
    }

    function applyOptions({
      levels, pages, dots, rightAlign, leader, hyperlinks, format,
      styles, stylesEnabled, knownStyles, outlineLevels, entryFields, styleDefs,
    }) {
      const root = editor();
      const defs = { ...(styleDefs || {}) };
      if (root && Object.keys(defs).length > 0) saveStyleDefs(root, TOC_STYLE_RE, defs);
      const result = applyToc(root, levels, getRange(), {
        pages, dots, rightAlign, leader, hyperlinks, format,
        styles, stylesEnabled, knownStyles, outlineLevels, entryFields, styleDefs: defs,
      });
      setFeedback?.(result.error || DEFAULT_TITLE + " " + result.count + "항목");
      root?.focus?.();
      return result;
    }

    function openUpdate() {
      const root = editor();
      if (!root) {
        setFeedback?.(MSG_NO_EDITOR);
        return false;
      }
      if (!existingToc(root)) {
        setFeedback?.(MSG_NO_TOC);
        return false;
      }
      hydrate("doc-toc-update-dialog");
      const els = updateUi();
      els.all.checked = true;
      els.pages.checked = false;
      els.dialog.showModal();
      return true;
    }

    function applyUpdate() {
      const root = editor();
      const els = updateUi();
      const pagesOnly = Boolean(els.pages?.checked);
      els.dialog.close();
      const result = withUndo(() => {
        if (!root) return { changed: false, error: MSG_NO_EDITOR };
        return pagesOnly ? refreshTocPages(root) : updateToc(root);
      });
      setFeedback?.(result.error || DEFAULT_TITLE + " " + result.count + "항목");
      return result;
    }

    function update() {
      const root = editor();
      const result = withUndo(() => (root ? updateToc(root) : { changed: false, error: MSG_NO_EDITOR }));
      setFeedback?.(result.error || DEFAULT_TITLE + " " + result.count + "항목");
      return result;
    }

    function goTo(entry) {
      const root = editor();
      const target = headingFor(root, entry);
      if (!target) return false;
      target.scrollIntoView?.({ block: "start" });
      const sel = deps.env.getSelection?.();
      const range = document.createRange?.();
      if (sel && range) {
        range.setStart(target, 0);
        range.setEnd(target, 0);
        sel.removeAllRanges();
        sel.addRange(range);
      }
      return true;
    }

    function goToCaption(entry) {
      const editorEl = editor();
      const id = LINK_TARGET_RE.exec(String(entry?.querySelector?.("a")?.getAttribute?.("href") || ""))?.[1];
      const target = id && editorEl ? Array.from(editorEl.querySelectorAll("[id^='eo-h-']")).find((el) => el.id === id) : null;
      target?.scrollIntoView?.({ block: "start" });
      return Boolean(target);
    }

    // ---- options subdialog ------------------------------------------------------------------
    const buildOptionsRows = () => {
      if (!optionsDraft) return;
      const list = byId("doc-toc-options-styles");
      if (!list) return;
      const root = editor();
      const names = Array.from(new Set([...(optionsDraft.knownStyles || []), ...Object.keys(optionsDraft.styles || {}), ...availableStyles(root)]));
      const rows = names.map((name) => {
        const row = document.createElement("div");
        row.className = "doc-toc-opt-row";
        row.dataset.styleName = name;
        const label = document.createElement("label");
        label.className = "dialog-checkbox";
        const cb = document.createElement("input");
        cb.setAttribute("type", "checkbox");
        cb.type = "checkbox";
        cb.className = "doc-toc-opt-style-check";
        cb.checked = Object.hasOwn(optionsDraft.styles || {}, name);
        cb.addEventListener("change", () => {
          const input = row.querySelector("input.doc-toc-opt-level");
          const enabled = Boolean(optionsDraft?.stylesEnabled);
          if (input) {
            input.disabled = !enabled || !cb.checked;
            if (cb.checked && !input.value) {
              const implicit = /^제목 ([1-6])$/.exec(name)?.[1] || "1";
              input.value = implicit;
            }
            if (!cb.checked) input.value = "";
          }
        });
        label.appendChild(cb);
        label.appendChild(document.createTextNode(name));
        const input = document.createElement("input");
        input.className = "dialog-input doc-toc-opt-level";
        input.setAttribute("type", "number");
        input.type = "number";
        input.setAttribute("min", "1");
        input.setAttribute("max", "6");
        input.setAttribute("step", "1");
        input.min = "1";
        input.max = "6";
        input.step = "1";
        input.value = cb.checked ? String(optionsDraft.styles[name]) : "";
        input.disabled = !optionsDraft.stylesEnabled || !cb.checked;
        row.appendChild(label);
        row.appendChild(input);
        return row;
      });
      list.replaceChildren(...rows);
      host.__CONSORSOFFICE_NUMBER_STEPPER__?.enhanceNumberFields?.(document, list);
      syncOptionsControls();
    };

    function populateOptionsDialog() {
      if (!optionsDraft) return;
      byId("doc-toc-options-title").textContent = optionsDraft.title || "목차 옵션";
      byId("doc-toc-opt-styles-enabled").checked = Boolean(optionsDraft.stylesEnabled);
      byId("doc-toc-opt-outline").checked = optionsDraft.outlineLevels !== false;
      byId("doc-toc-opt-fields").checked = optionsDraft.entryFields === true;
      const note = byId("doc-toc-options-status");
      if (note) note.textContent = "";
      buildOptionsRows();
      syncOptionsControls();
    }

    function syncOptionsControls() {
      if (!optionsDraft) return;
      const enabled = Boolean(byId("doc-toc-opt-styles-enabled")?.checked);
      optionsDraft.stylesEnabled = enabled;
      const list = byId("doc-toc-options-styles");
      if (list) {
        for (const row of list.querySelectorAll(".doc-toc-opt-row")) {
          const cb = row.querySelector(".doc-toc-opt-style-check");
          const input = row.querySelector("input.doc-toc-opt-level");
          if (cb) cb.disabled = !enabled;
          if (input) input.disabled = !enabled || !cb?.checked;
          const frame = row.querySelector(".eo-stepper");
          if (frame) frame.classList.toggle("disabled", Boolean(input?.disabled));
        }
      }
    }

    function openOptions() {
      const root = editor();
      if (!root || !draft) return;
      hydrate("doc-toc-options-dialog");
      const current = draft.toc.options;
      const names = Array.from(new Set([...(current.knownStyles || []), ...availableStyles(root)]));
      optionsDraft = {
        title: optionsDraft?.title || "목차 옵션",
        stylesEnabled: current.stylesEnabled !== false,
        styles: { ...(current.styles || {}) },
        knownStyles: names,
        outlineLevels: current.outlineLevels !== false,
        entryFields: current.entryFields === true,
        baseLevels: normalizeLevels(ui().levels?.value ?? draft.toc.levels),
        allowReset: true,
      };
      populateOptionsDialog();
      openDlg("doc-toc-options-dialog");
    }

    function resetOptions() {
      if (!optionsDraft) return;
      const levels = optionsDraft.baseLevels;
      optionsDraft.stylesEnabled = true;
      optionsDraft.styles = defaultStyleMap(levels);
      optionsDraft.outlineLevels = true;
      optionsDraft.entryFields = false;
      populateOptionsDialog();
    }

    function confirmOptions() {
      if (!optionsDraft || !draft) return;
      const styles = {};
      let bad = false;
      const enabled = Boolean(byId("doc-toc-opt-styles-enabled")?.checked);
      if (enabled) {
        for (const row of byId("doc-toc-options-styles")?.querySelectorAll(".doc-toc-opt-row") || []) {
          const cb = row.querySelector(".doc-toc-opt-style-check");
          if (!cb?.checked) continue;
          const raw = row.querySelector("input.doc-toc-opt-level")?.value;
          const lv = normalizeTocLevel(raw);
          if (!lv) { bad = true; break; }
          styles[row.dataset.styleName] = lv;
        }
      } else if (!byId("doc-toc-opt-fields")?.checked && !byId("doc-toc-opt-outline")?.checked) {
        bad = true;
      }
      if (bad) {
        const note = byId("doc-toc-options-status");
        if (note) note.textContent = enabled ? "목차 수준을 입력하세요" : "목차 만드는 방법을 선택하세요";
        return;
      }
      const nextOptions = {
        stylesEnabled: enabled,
        styles,
        knownStyles: optionsDraft.knownStyles,
        outlineLevels: Boolean(byId("doc-toc-opt-outline")?.checked),
        entryFields: Boolean(byId("doc-toc-opt-fields")?.checked),
      };
      if (enabled && Object.keys(styles).length === 0 && !nextOptions.entryFields && !nextOptions.outlineLevels) {
        const note = byId("doc-toc-options-status");
        if (note) note.textContent = "스타일을 선택하세요";
        return;
      }
      draft.toc.options = nextOptions;
      draft.toc.customizedOptions = true;
      closeDlg("doc-toc-options-dialog");
      optionsDraft = null;
      renderPreviews();
    }

    // ---- style picker subdialog --------------------------------------------------------------
    const styleNames = (prefix) => Array.from({ length: 9 }, (_, i) => prefix + " " + (i + 1));
    const styleDefFor = (prefix, level) => {
      const existing = styleDraft?.defs?.[level];
      return existing ? { ...existing } : (styleDraft?.baseDefs?.[level] ? { ...styleDraft.baseDefs[level] } : { ...defaultStyleDef(prefix, level) });
    };

    function renderStyleDialog() {
      if (!styleDraft) return;
      const prefix = styleDraft.prefix;
      const names = styleNames(prefix);
      const select = byId("doc-toc-style-select");
      const list = byId("doc-toc-style-list");
      if (select) {
        select.replaceChildren(...names.map((name) => Object.assign(document.createElement("option"), { value: name, textContent: name })));
        select.value = prefix + " " + styleDraft.selected;
      }
      if (list) {
        list.replaceChildren(...names.map((name, i) => {
          const li = document.createElement("li");
          li.setAttribute("role", "option");
          li.dataset.level = String(i + 1);
          li.setAttribute("aria-selected", i + 1 === styleDraft.selected ? "true" : "false");
          li.textContent = name;
          return li;
        }));
      }
      const def = styleDefFor(prefix, styleDraft.selected);
      const sample = byId("doc-toc-style-sample");
      const size = byId("doc-toc-style-size");
      if (sample) {
        sample.style.fontFamily = def.font ? `"${def.font}", sans-serif` : "";
        sample.style.fontSize = def.sizeHalfPt ? Math.max(11, Math.min(22, def.sizeHalfPt / 2)) + "px" : "";
        sample.style.fontWeight = def.bold ? "700" : "";
        sample.style.fontStyle = def.italic ? "italic" : "";
        sample.style.textDecoration = def.underline ? "underline" : "";
        sample.style.color = def.color ? "#" + String(def.color).toLowerCase() : "";
      }
      if (size) size.textContent = def.sizeHalfPt ? def.sizeHalfPt / 2 + "pt" : "10pt";
      const desc = byId("doc-toc-style-desc");
      if (desc) {
        const sizeText = def.sizeHalfPt ? def.sizeHalfPt / 2 + "포인트" : "10포인트";
        const traits = [def.font, def.bold ? "굵게" : "", def.italic ? "기울임꼴" : "", def.underline ? "밑줄" : ""].filter(Boolean);
        const lines = [`글꼴: ${sizeText}${traits.length ? ", " + traits.join(", ") : ""}`];
        lines.push(`기준 스타일: ${def.basedOn || "표준"}`);
        if (def.align) lines.push(`맞춤: ${def.align}`);
        desc.textContent = lines.join("\n");
      }
    }

    function openStyleDialog(tab) {
      const root = editor();
      if (!root || !draft) return;
      hydrate("doc-toc-style-dialog");
      const isIndex = tab === "index";
      const prefix = isIndex ? "색인" : "목차";
      const source = isIndex
        ? draft.index.styleDefs
        : tab === "figures"
          ? draft.figures.styleDefs
          : tab === "authorities"
            ? draft.authorities.styleDefs
            : draft.toc.styleDefs;
      const baseDefs = styleDefsOfDocument(root, isIndex ? INDEX_STYLE_RE : TOC_STYLE_RE);
      styleDraft = {
        prefix, tab, selected: 1,
        defs: { ...(source || {}) },
        baseDefs,
        original: { ...(source || {}) },
      };
      renderStyleDialog();
      openDlg("doc-toc-style-dialog");
    }

    function styleSelectLevel(level) {
      if (!styleDraft) return;
      const lv = Math.max(1, Math.min(9, Number(level) || 1));
      styleDraft.selected = lv;
      renderStyleDialog();
    }

    function styleModify() {
      if (!styleDraft) return;
      const root = editor();
      const prefix = styleDraft.prefix;
      const level = styleDraft.selected;
      const def = styleDefFor(prefix, level);
      const names = [...availableStyles(root), ...styleNames(prefix)];
      const env = cmdEnv();
      stylesApi()?.openStyleDraft?.(env, def, Array.from(new Set(names)), (saved) => {
        if (!styleDraft) return;
        styleDraft.defs[level] = saved;
        renderStyleDialog();
      });
    }

    function confirmStyleDialog() {
      if (!styleDraft || !draft) return;
      const { tab, defs } = styleDraft;
      if (tab === "index") draft.index.styleDefs = { ...defs };
      else if (tab === "figures") draft.figures.styleDefs = { ...defs };
      else if (tab === "authorities") draft.authorities.styleDefs = { ...defs };
      else draft.toc.styleDefs = { ...defs };
      closeDlg("doc-toc-style-dialog");
      styleDraft = null;
      if (tab === "index") renderIndexPreview();
      else if (tab === "figures") renderFiguresPreview();
      else if (tab === "authorities") renderAuthoritiesPreview();
      else renderPreviews();
    }

    // The reference dialog's two boxes are independent: the style box and the TC entry field box can both be on.
    const figureOptionSource = () => {
      const styleOn = Boolean(byId("doc-toc-fig-opt-style-on")?.checked);
      const fieldsOn = Boolean(byId("doc-toc-fig-opt-fields-on")?.checked);
      if (styleOn && fieldsOn) return "both";
      if (fieldsOn) return "fields";
      return styleOn ? "style" : "";
    };
    const syncFigOptionControls = () => {
      const styleOn = Boolean(byId("doc-toc-fig-opt-style-on")?.checked);
      const fieldsOn = Boolean(byId("doc-toc-fig-opt-fields-on")?.checked);
      const styleSel = byId("doc-toc-fig-opt-style");
      const idSel = byId("doc-toc-fig-opt-identifier");
      if (styleSel) styleSel.disabled = !styleOn;
      if (idSel) idSel.disabled = !fieldsOn;
    };
    function populateFigOptionControls(root, fig) {
      const styleSel = byId("doc-toc-fig-opt-style");
      if (styleSel) {
        const styles = figureStyleNames(root);
        const names = styles.includes(fig.style) ? styles : [...styles, fig.style];
        styleSel.replaceChildren(...names.map((name) => Object.assign(document.createElement("option"), { value: name, textContent: name })));
        styleSel.value = fig.style || "캡션";
      }
      const idSel = byId("doc-toc-fig-opt-identifier");
      if (idSel) {
        const identifiers = figureIdentifierNames(root, fig.identifier);
        idSel.replaceChildren(...identifiers.map((name) => Object.assign(document.createElement("option"), { value: name, textContent: name })));
        idSel.value = identifiers.includes(fig.identifier) ? fig.identifier : identifiers[0];
      }
      if (byId("doc-toc-fig-opt-style-on")) byId("doc-toc-fig-opt-style-on").checked = fig.styleOn !== false;
      if (byId("doc-toc-fig-opt-fields-on")) byId("doc-toc-fig-opt-fields-on").checked = fig.fieldsOn === true;
      syncFigOptionControls();
    }
    const openFigOptions = () => {
      if (!draft) return;
      hydrate("doc-toc-fig-options-dialog");
      populateFigOptionControls(editor(), draft.figures);
      const note = byId("doc-toc-fig-options-status");
      if (note) note.textContent = "";
      const row = byId("doc-toc-fig-options-status-row");
      if (row) row.hidden = true;
      openDlg("doc-toc-fig-options-dialog");
    };
    const confirmFigOptions = () => {
      if (!draft) return;
      const source = figureOptionSource();
      if (!source) {
        const note = byId("doc-toc-fig-options-status");
        if (note) note.textContent = "그림 목차 만드는 방법을 선택하세요";
        const row = byId("doc-toc-fig-options-status-row");
        if (row) row.hidden = false;
        return;
      }
      const style = byId("doc-toc-fig-opt-style")?.value || "캡션";
      const identifier = String(byId("doc-toc-fig-opt-identifier")?.value || "").replaceAll(/["\p{Cc}]/gu, "").trim()
        || figuresApi()?.DEFAULT_IDENTIFIER || "F";
      draft.figures.source = source;
      draft.figures.styleOn = source !== "fields";
      draft.figures.fieldsOn = source === "fields" || source === "both";
      draft.figures.style = style;
      draft.figures.identifier = identifier;
      closeDlg("doc-toc-fig-options-dialog");
      renderFiguresPreview();
    };

    let autoMarkBusy = false;
    const autoMarkFileInput = () => byId("doc-index-automark-file");
    async function runAutoMarkFile(file) {
      if (autoMarkBusy || !file) return;
      const root = editor();
      const api = indexApi();
      if (!root || !api?.autoMarkEntries || !api?.concordanceEntries) return showPaneStatus("index", MSG_AUTOMARK_FILE);
      const name = String(file.name || "");
      const ext = (/\.([A-Za-z0-9]+)$/.exec(name)?.[1] || "").toLowerCase();
      if (!AUTOMARK_EXTS.has(ext)) return showPaneStatus("index", "문서 파일을 선택하세요");
      const size = Number(file.size);
      if (!Number.isFinite(size) || size === 0) return showPaneStatus("index", "빈 파일은 열 수 없습니다");
      if (size > AUTOMARK_MAX_BYTES) return showPaneStatus("index", "파일이 너무 큽니다");
      const invoke = host.__CONSORSOFFICE_INVOKE_BACKEND__;
      if (typeof invoke !== "function") return showPaneStatus("index", MSG_AUTOMARK_FILE);
      autoMarkBusy = true;
      showPaneStatus("index", "자동 표시 중…");
      let result = null;
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const base64 = host.__CONSORSOFFICE_SHEET_UTILS__?.bytesToBase64?.(bytes) || "";
        if (!base64) return showPaneStatus("index", MSG_AUTOMARK_FILE);
        const decoded = await invoke("convert_document_format", JSON.stringify({
          action: "decode", fileName: name, sourceBase64: base64, maxRows: 1048576, maxCols: 16384,
        }));
        if (!decoded || decoded.status !== "OK") return showPaneStatus("index", MSG_AUTOMARK_FILE);
        const parsed = api.concordanceEntries(decoded.blocks);
        if (parsed.error) return showPaneStatus("index", parsed.error);
        const env = cmdEnv();
        result = api.autoMarkEntries(env, parsed.entries);
      } catch {
        return showPaneStatus("index", MSG_AUTOMARK_FILE);
      } finally {
        autoMarkBusy = false;
      }
      if (!result) return showPaneStatus("index", MSG_AUTOMARK_FILE);
      if (result.error) return showPaneStatus("index", result.error);
      if (result.count === 0) return showPaneStatus("index", "일치하는 항목 없음");
      showPaneStatus("index", `색인 항목 ${result.count}곳 자동 표시 완료`);
      renderIndexPreview();
    }

    function bind() {
      const bindMain = () => {
        const els = ui();
        if (!els.dialog || els.dialog.dataset.eoTocBound === "1") return;
        els.dialog.dataset.eoTocBound = "1";
        els.apply?.addEventListener("click", apply);
        els.pages?.addEventListener("change", syncFill);
        els.right?.addEventListener("change", syncFill);
        els.fill?.addEventListener("change", renderPreviews);
        els.hyperlinks?.addEventListener("change", renderPreviews);
        els.format?.addEventListener("change", renderPreviews);
        const onLevels = () => {
          if (draft && !draft.toc.customizedOptions) {
            draft.toc.options.styles = defaultStyleMap(els.levels?.value);
            draft.toc.options.usedStyles = false;
          }
          renderPreviews();
        };
        els.levels?.addEventListener("input", onLevels);
        els.levels?.addEventListener("change", onLevels);
        for (const btn of els.tabs) {
          btn.addEventListener("click", () => setTab(btn.dataset.tocTab));
        }
        byId("btn-doc-toc-options")?.addEventListener("click", openOptions);
        byId("btn-doc-toc-modify")?.addEventListener("click", () => openStyleDialog("toc"));
        byId("doc-toc-index-right")?.addEventListener("change", syncIndexControls);
        byId("doc-toc-index-leader")?.addEventListener("change", renderIndexPreview);
        byId("doc-toc-index-format")?.addEventListener("change", renderIndexPreview);
        byId("doc-toc-index-lang")?.addEventListener("change", renderIndexPreview);
        byId("doc-toc-index-cols")?.addEventListener("input", renderIndexPreview);
        byId("doc-toc-index-type-indented")?.addEventListener("change", renderIndexPreview);
        byId("doc-toc-index-type-runin")?.addEventListener("change", renderIndexPreview);
        byId("btn-doc-toc-index-modify")?.addEventListener("click", () => openStyleDialog("index"));
        const markFromIndex = () => {
          closeDlg("doc-toc-dialog");
          draft = null;
          runWordCommand("index-mark");
        };
        byId("btn-doc-toc-index-mark")?.addEventListener("click", markFromIndex);
        byId("btn-doc-toc-index-automark")?.addEventListener("click", () => {
          const input = autoMarkFileInput();
          if (!input) return showPaneStatus("index", "자동 표시 파일을 선택할 수 없습니다");
          input.value = "";
          input.click?.();
        });
        const autoInput = autoMarkFileInput();
        if (autoInput && autoInput.dataset.eoTocAutomarkBound !== "1") {
          autoInput.dataset.eoTocAutomarkBound = "1";
          autoInput.addEventListener("change", (ev) => {
            const file = ev.target?.files?.[0] || autoInput.files?.[0] || null;
            void runAutoMarkFile(file);
          });
        }
        for (const id of ["doc-toc-figures-pages", "doc-toc-figures-right"]) byId(id)?.addEventListener("change", syncFiguresControls);
        for (const id of ["doc-toc-figures-include-label", "doc-toc-figures-fill", "doc-toc-figures-format", "doc-toc-figures-hyperlinks"]) byId(id)?.addEventListener("change", renderFiguresPreview);
        byId("doc-toc-figures-label")?.addEventListener("change", renderFiguresPreview);
        byId("btn-doc-toc-fig-modify")?.addEventListener("click", () => openStyleDialog("figures"));
        byId("btn-doc-toc-fig-options")?.addEventListener("click", openFigOptions);
        byId("btn-doc-toc-auth-modify")?.addEventListener("click", () => openStyleDialog("authorities"));
        byId("btn-doc-toc-auth-mark")?.addEventListener("click", () => {
          const root = editor();
          const range = getRange();
          const text = range && !range.collapsed ? String(range.toString()).replaceAll(/\s+/g, " ").trim() : "";
          if (!text) return showPaneStatus("authorities", "인용할 텍스트를 선택하세요");
          const category = draft?.authorities?.category && draft.authorities.category !== "all" ? draft.authorities.category : "";
          const categoryNumber = AUTH_CATEGORY_NUMBER[category] || 0;
          const code = `TA "${text.replaceAll("\\", "\\\\").replaceAll('"', "'")}"` + (categoryNumber ? ` \\c ${categoryNumber}` : "");
          const field = host.__CONSORSOFFICE_DOC_WORD_FIELDS__?.insertField?.(cmdEnv(), code, "");
          if (!field) return showPaneStatus("authorities", "본문에서 삽입할 위치를 먼저 선택하세요");
          renderAuthoritiesPreview();
          showPaneStatus("authorities", "인용 표시 완료");
        });
        for (const id of ["doc-toc-auth-passim", "doc-toc-auth-keep", "doc-toc-auth-leader", "doc-toc-auth-format"]) {
          byId(id)?.addEventListener("change", renderAuthoritiesPreview);
        }
        byId("doc-toc-auth-categories")?.addEventListener("click", (ev) => {
          const li = ev.target?.closest?.("li[data-value]");
          if (!li || !draft) return;
          draft.authorities.category = li.dataset.value;
          renderAuthoritiesCategories();
          renderAuthoritiesPreview();
        });
        els.dialog.addEventListener("close", () => {
          if (byId("doc-toc-options-dialog")?.open) closeDlg("doc-toc-options-dialog");
          if (byId("doc-toc-style-dialog")?.open) closeDlg("doc-toc-style-dialog");
          if (byId("doc-toc-fig-options-dialog")?.open) closeDlg("doc-toc-fig-options-dialog");
          if (byId("doc-style-edit-dialog")?.open) closeDlg("doc-style-edit-dialog");
          optionsDraft = null;
          styleDraft = null;
          draft = null;
        });
      };
      const bindOptions = () => {
        const dialog = byId("doc-toc-options-dialog");
        if (!dialog || dialog.dataset.eoTocOptBound === "1") return;
        dialog.dataset.eoTocOptBound = "1";
        byId("doc-toc-opt-styles-enabled")?.addEventListener("change", syncOptionsControls);
        byId("btn-doc-toc-options-reset")?.addEventListener("click", resetOptions);
        byId("btn-doc-toc-options-ok")?.addEventListener("click", confirmOptions);
        dialog.addEventListener("close", () => { optionsDraft = null; });
      };
      const bindStyle = () => {
        const dialog = byId("doc-toc-style-dialog");
        if (!dialog || dialog.dataset.eoTocStyleBound === "1") return;
        dialog.dataset.eoTocStyleBound = "1";
        byId("doc-toc-style-select")?.addEventListener("change", (ev) => {
          const m = /(\d)$/.exec(ev.target?.value || "");
          if (m) styleSelectLevel(m[1]);
        });
        byId("doc-toc-style-list")?.addEventListener("click", (ev) => {
          const li = ev.target?.closest?.("li[data-level]");
          if (li) styleSelectLevel(li.dataset.level);
        });
        byId("doc-toc-style-list")?.addEventListener("keydown", (ev) => {
          if (!styleDraft) return;
          if (ev.key === "ArrowDown") { ev.preventDefault?.(); styleSelectLevel(styleDraft.selected + 1); }
          if (ev.key === "ArrowUp") { ev.preventDefault?.(); styleSelectLevel(styleDraft.selected - 1); }
        });
        byId("btn-doc-toc-style-modify")?.addEventListener("click", styleModify);
        byId("btn-doc-toc-style-ok")?.addEventListener("click", confirmStyleDialog);
        dialog.addEventListener("close", () => { styleDraft = null; });
      };
      const bindFigOptions = () => {
        const dialog = byId("doc-toc-fig-options-dialog");
        if (!dialog || dialog.dataset.eoTocFigOptBound === "1") return;
        dialog.dataset.eoTocFigOptBound = "1";
        for (const id of ["doc-toc-fig-opt-style-on", "doc-toc-fig-opt-fields-on"]) byId(id)?.addEventListener("change", syncFigOptionControls);
        byId("btn-doc-toc-fig-options-ok")?.addEventListener("click", confirmFigOptions);
      };
      const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
      if (lazy?.onHydrate) {
        lazy.onHydrate("doc-toc-dialog", bindMain, document);
        lazy.onHydrate("doc-toc-options-dialog", bindOptions, document);
        lazy.onHydrate("doc-toc-style-dialog", bindStyle, document);
        lazy.onHydrate("doc-toc-fig-options-dialog", bindFigOptions, document);
      } else {
        bindMain();
        bindOptions();
        bindStyle();
        bindFigOptions();
      }
      const bindUpdateDialog = () => {
        const els = updateUi();
        if (!els.dialog || !els.ok || els.ok.dataset.eoTocUpdateBound === "1") return;
        els.ok.dataset.eoTocUpdateBound = "1";
        els.ok.addEventListener("click", applyUpdate);
      };
      if (lazy?.onHydrate) {
        lazy.onHydrate("doc-toc-update-dialog", bindUpdateDialog, document);
      } else {
        bindUpdateDialog();
      }
      editor()?.addEventListener("click", (ev) => {
        const generated = ev.target.closest?.(GENERATED_SELECTOR) ? ev.target.closest("p[data-eo-toc]") : null;
        if (generated?.querySelector?.("a")) {
          ev.preventDefault?.();
          goToCaption(generated);
          return;
        }
        const entry = ev.target.closest?.(TOC_SELECTOR) ? ev.target.closest("p[data-eo-toc]") : null;
        if (!entry || Number(entry.dataset.eoToc) === TITLE_ROLE || !entry.querySelector?.("a")) return;
        ev.preventDefault?.();
        goTo(entry);
      });
    }

    return { bind, open, openUpdate, update, applyOptions, goTo };
  }

  host.__CONSORSOFFICE_DOC_TOC__ = { DISPLAY_LEVELS, DEFAULT_LEVELS, TOC_SCOPES, MAX_HEADINGS, MAX_TITLE_CHARS, collectHeadings, applyToc, updateToc, refreshTocPages, headingFor, optionsOf, levelsOf };
  host.__CONSORSOFFICE_CREATE_DOC_TOC__ = createDocToc;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
