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

  // The headings matching `levelSet` in document order within `scope`, as `{ el, level, text }`, or `{ error }`.
  function collectHeadings(root, maxLevel, scope = "document", anchor = null, levelSet = null) {
    if (!root || typeof root.querySelectorAll !== "function") return { error: MSG_NO_HEADINGS };
    const allowed = normalizeLevelSet(levelSet ? Array.from(levelSet) : null, maxLevel);
    const kind = normalizeScope(scope);
    const candidates = kind === "document"
      ? outlineCandidates(root)
      : scopedBlocks(root, kind, anchor).flatMap((blk) => {
          if (!blk || insideToc(blk) || outsideBody(blk) || isExcludedOutline(blk, root)) return [];
          const matched = /^H[1-6]$/.test(String(blk.tagName || "")) || (blk.dataset?.eoOutline !== undefined && levelOf(blk) > 0) ? [blk] : [];
          const nested = typeof blk.querySelectorAll === "function" ? Array.from(blk.querySelectorAll(OUTLINE_CANDIDATE_SELECTOR)) : [];
          return matched.concat(nested);
        });
    const found = [];
    const seen = new Set();
    for (const el of candidates) {
      if (seen.has(el)) continue;
      seen.add(el);
      if (insideToc(el) || isExcludedOutline(el, root)) continue;
      const level = levelOf(el);
      const text = entryTitle(el);
      if (!allowed.has(level) || text === "" || outsideBody(el)) continue;
      if (found.length >= MAX_HEADINGS) return { error: MSG_TOO_MANY };
      if (text.length > MAX_TITLE_CHARS) return { error: MSG_TITLE_LONG };
      found.push({ el, level, text });
    }
    return found.length === 0 ? { error: MSG_NO_HEADINGS } : { headings: found };
  }

  // Gives the shown headings their link targets; whole-document TOCs renumber cleanly while
  // partial-scope TOCs (`section` / `next`) preserve existing anchors of other sections so multiple
  // section TOCs never clobber each other's `#eo-h-*` links.
  function assignHeadingIds(root, headings, scope = "document") {
    const targets = outlineCandidates(root).filter((el) => levelOf(el) > 0 && !isExcludedOutline(el, root));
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

  function buildToc(document, headings, title, levels, options) {
    const nav = document.createElement("nav");
    const rightAlign = options.rightAlign !== false;
    const leader = normalizeLeader(options.leader, options.dots !== false);
    const showDots = rightAlign && leader !== "none";
    const hyperlinks = options.hyperlinks !== false;
    const format = normalizeFormat(options.format);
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
    return { pages, dots, rightAlign, leader, hyperlinks, format, scope, includeLevels: includeLevels?.length ? includeLevels : null };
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
    const options = {
      pages: input.pages === true,
      rightAlign,
      leader,
      dots: rightAlign && leader !== "none",
      hyperlinks: input.hyperlinks !== false,
      format: normalizeFormat(input.format),
      scope: normalizeScope(input.scope || "document"),
      includeLevels: includeLevels.length > 0 ? includeLevels : null,
    };
    const shown = normalizeLevels(levels);
    const old = input.targetToc || (options.scope === "document" && input.replaceExisting !== false ? existingToc(root) : null);
    const anchor = old || topBlockOf(root, range?.startContainer ?? null) || root.firstChild;
    const collected = collectHeadings(root, shown, options.scope, anchor, options.includeLevels);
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
    const all = outlineCandidates(root).filter((el) => levelOf(el) > 0 && !isExcludedOutline(el, root));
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

  function createDocToc(deps) {
    const { document, getRange, withUndo, setFeedback, runCommand } = deps;
    const byId = (id) => document.getElementById(id);
    const ui = () => ({
      dialog: byId("doc-toc-dialog"),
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

    const renderPreviews = () => {
      const els = ui();
      const levels = normalizeLevels(els.levels?.value);
      const showPages = Boolean(els.pages?.checked);
      const rightAlign = els.right ? Boolean(els.right.checked) : true;
      const leader = normalizeLeader(els.fill?.value, true);
      const useLinks = els.hyperlinks ? Boolean(els.hyperlinks.checked) : true;
      const format = normalizeFormat(els.format?.value);
      const samplePages = [1, 3, 5, 6, 8, 9];
      if (els.printPreview) {
        els.printPreview.dataset.tocFormat = format;
        const rows = [];
        for (let lv = 1; lv <= levels; lv += 1) {
          const row = document.createElement("div");
          row.className = "doc-toc-pv-row";
          row.dataset.level = String(lv);
          if (!rightAlign) row.dataset.right = "false";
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
        for (let lv = 1; lv <= levels; lv += 1) {
          const row = document.createElement("div");
          row.className = "doc-toc-pv-row";
          row.dataset.level = String(lv);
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

    // 페이지 번호 오른쪽 맞춤 & 탭 채움선 only mean something while the page numbers are on.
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

    function open() {
      const root = byId("doc-editor");
      if (!root) {
        setFeedback?.(MSG_NO_EDITOR);
        return false;
      }
      const els = ui();
      const old = existingToc(root);
      const shown = old ? optionsOf(old) : { pages: true, dots: true, rightAlign: true, leader: "dot", hyperlinks: true, format: "template" };
      els.levels.value = String(old ? levelsOf(old) : DEFAULT_LEVELS);
      els.pages.checked = shown.pages;
      if (els.right) els.right.checked = shown.rightAlign !== false;
      els.fill.value = shown.leader || (shown.dots ? "dot" : "none");
      if (els.hyperlinks) els.hyperlinks.checked = shown.hyperlinks !== false;
      if (els.format) els.format.value = shown.format || "template";
      els.fill.dispatchEvent?.(new Event("change", { bubbles: false }));
      els.format?.dispatchEvent?.(new Event("change", { bubbles: false }));
      syncFill();
      els.status.textContent = "";
      els.dialog.showModal();
      els.levels.focus();
      return true;
    }

    // 확인: a document the block cannot be made for keeps the dialog open with the reason; else the command runs with the levels.
    function apply() {
      const root = byId("doc-editor");
      const els = ui();
      const levels = normalizeLevels(els.levels.value);
      const refused = collectHeadings(root, levels).error;
      if (refused) {
        els.status.textContent = refused;
        return;
      }
      const rightAlign = els.right ? Boolean(els.right.checked) : true;
      const leader = normalizeLeader(els.fill.value, true);
      const hyperlinks = els.hyperlinks ? Boolean(els.hyperlinks.checked) : true;
      const format = normalizeFormat(els.format?.value);
      els.dialog.close();
      void runCommand({
        levels,
        pages: els.pages.checked,
        rightAlign,
        leader,
        dots: rightAlign && leader !== "none",
        hyperlinks,
        format,
      }).catch(() => {});
    }

    // The command's effect (inside its undo step): the block is made at the caret, the result is on the status line.
    function applyOptions({ levels, pages, dots, rightAlign, leader, hyperlinks, format }) {
      const root = byId("doc-editor");
      const result = applyToc(root, levels, getRange(), { pages, dots, rightAlign, leader, hyperlinks, format });
      setFeedback?.(result.error || DEFAULT_TITLE + " " + result.count + "항목");
      root.focus?.();
      return result;
    }

    // The 목차 업데이트 command asks for the update scope first; the dialog shows the reference update option window.
    function openUpdate() {
      const root = byId("doc-editor");
      if (!root) {
        setFeedback?.(MSG_NO_EDITOR);
        return false;
      }
      if (!existingToc(root)) {
        setFeedback?.(MSG_NO_TOC);
        return false;
      }
      const els = updateUi();
      els.all.checked = true;
      els.pages.checked = false;
      els.dialog.showModal();
      return true;
    }

    function applyUpdate() {
      const root = byId("doc-editor");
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

    // Rebuilds the block in place; kept for callers that do not need the scope dialog.
    function update() {
      const root = byId("doc-editor");
      const result = withUndo(() => (root ? updateToc(root) : { changed: false, error: MSG_NO_EDITOR }));
      setFeedback?.(result.error || DEFAULT_TITLE + " " + result.count + "항목");
      return result;
    }

    function goTo(entry) {
      const root = byId("doc-editor");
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

    // An entry of a table of figures: the caption its link names (`eo-h-<number>`).
    function goToCaption(entry) {
      const editor = byId("doc-editor");
      const id = LINK_TARGET_RE.exec(String(entry?.querySelector?.("a")?.getAttribute?.("href") || ""))?.[1];
      const target = id && editor ? Array.from(editor.querySelectorAll("[id^='eo-h-']")).find((el) => el.id === id) : null;
      target?.scrollIntoView?.({ block: "start" });
      return Boolean(target);
    }

    function bind() {
      const bindDialog = () => {
        const els = ui();
        if (!els.dialog) return;
        els.apply.addEventListener("click", apply);
        els.pages.addEventListener("change", syncFill);
        els.right?.addEventListener("change", syncFill);
        els.fill?.addEventListener("change", renderPreviews);
        els.hyperlinks?.addEventListener("change", renderPreviews);
        els.format?.addEventListener("change", renderPreviews);
        els.levels?.addEventListener("input", renderPreviews);
        els.levels?.addEventListener("change", renderPreviews);
      };
      const bindUpdateDialog = () => {
        const els = updateUi();
        if (!els.dialog || !els.ok || els.ok.dataset.eoTocUpdateBound === "1") return;
        els.ok.dataset.eoTocUpdateBound = "1";
        els.ok.addEventListener("click", applyUpdate);
      };
      const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
      if (lazy?.onHydrate) {
        lazy.onHydrate("doc-toc-dialog", bindDialog, document);
        lazy.onHydrate("doc-toc-update-dialog", bindUpdateDialog, document);
      } else {
        bindDialog();
        bindUpdateDialog();
      }
      byId("doc-editor")?.addEventListener("click", (ev) => {
        const generated = ev.target.closest?.(GENERATED_SELECTOR) ? ev.target.closest("p[data-eo-toc]") : null;
        if (generated?.querySelector("a")) {
          ev.preventDefault?.();
          goToCaption(generated);
          return;
        }
        const entry = ev.target.closest?.(TOC_SELECTOR) ? ev.target.closest("p[data-eo-toc]") : null;
        if (!entry || Number(entry.dataset.eoToc) === TITLE_ROLE || !entry.querySelector("a")) return;
        ev.preventDefault?.();
        goTo(entry);
      });
    }

    return { bind, open, openUpdate, update, applyOptions, goTo };
  }

  host.__CONSORSOFFICE_DOC_TOC__ = { DISPLAY_LEVELS, DEFAULT_LEVELS, TOC_SCOPES, MAX_HEADINGS, MAX_TITLE_CHARS, collectHeadings, applyToc, updateToc, refreshTocPages, headingFor, optionsOf, levelsOf };
  host.__CONSORSOFFICE_CREATE_DOC_TOC__ = createDocToc;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
