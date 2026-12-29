(function (host) {
  "use strict";

  // Pages of the document editor. `#doc-editor` stays one contenteditable flow; this module measures its blocks,
  // runs the page arithmetic of `doc-pages-core.js` and shows the result: a layer of paper sheets (with the
  // page number) behind the text, a margin on blocks that move to the next page, and a float shape on the
  // paragraphs that split between two pages. It owns the page numbers: `pageCount()`, `currentPage()`,
  // `pageOf(block)` and `headingPages()` are the API the status bar and the table of contents read.
  //
  // Cost: a keystroke marks one block dirty; the next animation frame measures that block (and the one before
  // it, for the gap) in one read phase, and only when its height or gap changed does it re-run the arithmetic
  // over the cached heights (no DOM reads) and write the margins and bands that moved, then read the heights
  // of the split paragraphs once to confirm the estimate.

  const core = host.__CONSORSOFFICE_DOC_PAGES_CORE__;
  const LAYER_CLASS = "doc-page-layer";
  const SHEET_CLASS = "doc-page-sheet";
  const PAGED_CLASS = "eo-paged";
  const SKIPPED_TAGS = new Set(["BR", "SCRIPT", "STYLE", "TEMPLATE", "FOOTER"]);
  const FLOW_CONTAINERS = new Set(["UL", "OL"]);
  const WHOLE_TAGS = new Set(["TABLE", "FIGURE", "IMG", "HR", "SVG", "CANVAS", "VIDEO"]);
  const HEADING_RE = /^H[1-6]$/;
  const TEXT_BLOCK_RE = /^(P|H[1-6]|LI|DIV)$/;
  const SPLIT_DISPLAYS = new Set(["block", "list-item", "flow-root"]);
  const MAX_VERIFY_ROUNDS = 3;
  const VERIFY_TOLERANCE_PX = 0.5;
  const WATCHED_ATTRS = ["style", "class", "dir", "data-eo-text-direction", "data-eo-break", "data-eo-section-break", "data-eo-keep-next", "data-eo-keep-lines", "data-eo-header-rows", "data-eo-table-repeat-hdr", "hidden", "data-paper-size", "data-eo-page", "data-eo-word-meta", "data-eo-watermark-text", "data-eo-hyphenation", "data-eo-vertical-align", "data-eo-suppress-endnotes", "data-eo-drawing-grid-display", "data-eo-drawing-grid-use-margins", "data-eo-drawing-grid-h", "data-eo-drawing-grid-v", "data-eo-drawing-grid-origin-x", "data-eo-drawing-grid-origin-y", "data-eo-drawing-grid-every-h", "data-eo-drawing-grid-every-v"];
  // A block that follows a section break which starts a page (the continuous one starts none) begins a page, as after a page break.
  const sectionBreakOf = (el) => el?.dataset?.eoSectionBreak ?? el?.dataset?.eoColTailBreak;
  const startsPage = (el) => el.dataset.eoBreak === "page" || ["nextPage", "evenPage", "oddPage"].includes(sectionBreakOf(el.previousElementSibling));
  const DEFAULT_LINE_FACTOR = host.__CONSORSOFFICE_FONT_METRICS_DATA__?.DEFAULT_LINE_HEIGHT_FACTOR ?? 1.2;
  const TABLE_TAG = "TABLE";
  const isPageArtifactRow = (el) => el?.dataset?.eoPgArtifact !== undefined;

  // The real rows of a table (the spacer and repeated header rows the page layout inserts are not rows of the document).
  function tableRows(table) {
    const rows = [];
    for (const child of Array.from(table.children || [])) {
      const tag = String(child.tagName || "").toUpperCase();
      if (tag === "TR") {
        if (!isPageArtifactRow(child)) rows.push(child);
      } else if (tag === "THEAD" || tag === "TBODY" || tag === "TFOOT") {
        for (const row of Array.from(child.children || [])) {
          if (String(row.tagName || "").toUpperCase() === "TR" && !isPageArtifactRow(row)) rows.push(row);
        }
      }
    }
    return rows;
  }

  function tableColumns(table) {
    let width = 1;
    for (const row of tableRows(table)) {
      let cols = 0;
      for (const cell of Array.from(row.children || [])) {
        const tag = String(cell.tagName || "").toUpperCase();
        if (tag === "TD" || tag === "TH") cols += Math.max(1, Math.trunc(Number(cell.getAttribute?.("colspan") ?? cell.colSpan ?? 1)) || 1);
      }
      if (cols > width) width = cols;
    }
    return width;
  }

  // Measured row heights and repeated-header count of a table, the input of the page arithmetic.
  function measureTable(table, scale, rectOf) {
    const rows = tableRows(table);
    if (rows.length === 0) return null;
    const rowHeights = rows.map((row) => core.round2(rectOf(row).height / scale));
    const rawHeader = Number.parseInt(table.dataset?.eoHeaderRows ?? "", 10);
    const fallbackHeader = table.dataset?.eoTableRepeatHdr === "1" ? 1 : 0;
    const headerRows = Math.max(0, Math.min(rows.length, Number.isInteger(rawHeader) && rawHeader > 0 ? rawHeader : fallbackHeader));
    const blocked = new Array(rows.length + 1).fill(false);
    rows.forEach((row, r) => {
      for (const cell of Array.from(row.children || [])) {
        const tag = String(cell.tagName || "").toUpperCase();
        if (tag !== "TD" && tag !== "TH") continue;
        const span = Math.max(1, Math.trunc(Number(cell.getAttribute?.("rowspan") ?? cell.rowSpan ?? 1)) || 1);
        for (let k = r + 1; k < Math.min(rows.length, r + span); k += 1) blocked[k] = true;
      }
    });
    const safeBreak = blocked.map((crossed) => !crossed);
    return { rows: rowHeights, headerRows, safeBreak };
  }

  function sameTableMeta(a, b) {
    if (a === b) return true;
    if (!a || !b) return false;
    if (a.headerRows !== b.headerRows || a.rows.length !== b.rows.length) return false;
    for (let i = 0; i < a.rows.length; i += 1) {
      if (Math.abs(a.rows[i] - b.rows[i]) > 0.01) return false;
      if (a.safeBreak[i] !== b.safeBreak[i]) return false;
    }
    return true;
  }

  function clearTableArtifacts(table) {
    for (const row of Array.from(table.querySelectorAll?.("tr[data-eo-pg-artifact]") || [])) row.remove();
  }

  function makeSpacerRow(document, table, height) {
    const row = document.createElement("tr");
    row.dataset.eoPgArtifact = "spacer";
    row.setAttribute("aria-hidden", "true");
    row.setAttribute("contenteditable", "false");
    row.style.height = height + "px";
    const cell = document.createElement("td");
    cell.colSpan = tableColumns(table);
    cell.style.height = height + "px";
    cell.style.padding = "0";
    cell.style.border = "0";
    cell.style.background = "transparent";
    cell.style.lineHeight = "0";
    cell.style.fontSize = "0";
    row.appendChild(cell);
    return row;
  }

  function repeatHeaderRow(document, source) {
    const clone = source.cloneNode(true);
    for (const node of [clone, ...clone.querySelectorAll("[id], [contenteditable]")]) {
      node.removeAttribute("id");
      node.removeAttribute("contenteditable");
    }
    clone.removeAttribute("data-eo-pg");
    clone.setAttribute("aria-hidden", "true");
    clone.setAttribute("contenteditable", "false");
    clone.dataset.eoPgArtifact = "repeat";
    return clone;
  }

  // Inserts the spacer and repeated header rows of a table plan; the real rows stay where they are.
  function applyTablePlan(document, table, plan) {
    clearTableArtifacts(table);
    const rows = tableRows(table);
    if (!plan || !Array.isArray(plan.breaks)) return;
    for (const br of plan.breaks) {
      const target = rows[br.beforeRow];
      const parent = target?.parentNode;
      if (!parent) continue;
      parent.insertBefore(makeSpacerRow(document, table, br.spacer), target);
      for (let h = 0; h < (br.repeatHeaderRows || 0); h += 1) {
        if (!rows[h]) break;
        parent.insertBefore(repeatHeaderRow(document, rows[h]), target);
      }
    }
  }

  function createDocPages(deps) {
    const document = deps.document;
    const env = deps.env || host;
    const raf = (fn) => (env.requestAnimationFrame ? env.requestAnimationFrame(fn) : env.setTimeout(fn, 16));
    const canSplit = !env.CSS?.supports || env.CSS.supports("shape-outside", "polygon(0 0, 1px 0, 1px 1px)");

    let editor = null;
    let layer = null;
    let observer = null;
    let sizeObserver = null;
    let geo = null;
    let geoKey = "";
    let scheduled = false;
    let allDirty = true;
    let active = false;
    let batchDirty = false;
    let units = [];
    let unitIndex = new Map();
    let result = null;
    let lastCurrent = 1;
    let lastCount = 1;
    let selectionQueued = false;
    let lastPlanStats = { totalUnits: 0, plannedUnits: 0, startIndex: 0, incremental: false };
    const recs = new WeakMap();
    const dirty = new Set();
    const styleCache = new Map();
    const listeners = new Set(deps.onChange ? [deps.onChange] : []);
    const sheetListeners = new Set();
    const bound = [];
    const batchApi = () => env.__CONSORSOFFICE_DOC_BATCH__ || host.__CONSORSOFFICE_DOC_BATCH__ || null;

    // ---- units ------------------------------------------------------------------------------

    // The header and footer sections (`doc-page-frame.js`) are drawn in the margins, not laid out in the flow.
    const isUnitSkipped = (el) => SKIPPED_TAGS.has(el.tagName) || el.hidden || el.dataset?.eoHf !== undefined;
    const isFlowContainer = (el) => FLOW_CONTAINERS.has(el.tagName) || el.classList.contains("eo-doc-toc");

    // The blocks the pages are cut between: the editor's children, with lists and the table-of-contents block
    // replaced by their items so a long list splits between its items.
    function collectUnits() {
      const out = [];
      for (const child of editor.children) {
        if (isUnitSkipped(child)) continue;
        if (isFlowContainer(child) && child.children.length > 0) {
          for (const item of child.children) if (!isUnitSkipped(item)) out.push(item);
        } else {
          out.push(child);
        }
      }
      return out;
    }

    function unitOf(node) {
      let el = node?.nodeType === 1 ? node : node?.parentElement;
      while (el && el !== editor) {
        const parent = el.parentElement;
        if (parent === editor || (parent && parent.parentElement === editor && isFlowContainer(parent))) return recs.has(el) ? el : null;
        el = parent;
      }
      return null;
    }

    function styleInfo(el) {
      const keepNext = el.dataset?.eoKeepNext === "1";
      const keepLines = el.dataset?.eoKeepLines === "1";
      const key = el.tagName + "|" + el.className + "|" + (el.getAttribute("style") || "") + "|" + (keepNext ? "1" : "0") + (keepLines ? "1" : "0");
      let info = styleCache.get(key);
      if (!info) {
        const cs = env.getComputedStyle(el);
        const size = Number.parseFloat(cs.fontSize) || 16;
        const lh = Number.parseFloat(cs.lineHeight) || size * DEFAULT_LINE_FACTOR;
        const lines = canSplit && !keepLines && !WHOLE_TAGS.has(el.tagName) && SPLIT_DISPLAYS.has(cs.display);
        info = { lines, lh, keep: HEADING_RE.test(el.tagName) || keepNext };
        styleCache.set(key, info);
      }
      return info;
    }

    // ---- geometry ---------------------------------------------------------------------------

    function readGeometry() {
      const cs = env.getComputedStyle(editor);
      const px = (v) => Number.parseFloat(v) || 0;
      // A header or footer that needs more room than the margin raises the body's start or end on every page
      // (`doc-page-frame.js`); the first block of the document is then pushed down like any block that starts early.
      const hf = (name) => px(cs.getPropertyValue?.(name));
      const padding = {
        top: Math.max(px(cs.paddingTop), hf("--pg-hf-top")),
        right: px(cs.paddingRight),
        bottom: Math.max(px(cs.paddingBottom), hf("--pg-hf-bottom")),
        left: px(cs.paddingLeft),
      };
      // 옵션 ▸ 표시 ▸ 페이지 사이에 공백 표시 (PD-1119): off removes the gap between pages.
      const showGap = host.__CONSORSOFFICE_DOC_OPTIONS__?.showPageGap?.() !== false;
      const next = core.pageGeometry({ ...core.paperOf(editor), padding, gap: showGap ? core.PAGE_GAP_PX : 0 });
      next.cssPadTop = px(cs.paddingTop);
      const rawVAlign = editor.dataset?.eoVerticalAlign;
      next.verticalAlign = ["top", "center", "both", "bottom"].includes(rawVAlign) ? rawVAlign : "top";
      const key = [next.width, next.height, next.padTop, next.padBottom, next.padLeft, next.padRight, next.verticalAlign, next.gap].join(",");
      return { next, changed: key !== geoKey, key };
    }

    function applyGeometry(next) {
      editor.style.setProperty("--pg-w", next.width + "px");
      editor.style.setProperty("--pg-h", next.height + "px");
      // The margins the header and footer are drawn in.
      editor.style.setProperty("--pg-pad-t", next.padTop + "px");
      editor.style.setProperty("--pg-pad-b", next.padBottom + "px");
      editor.style.setProperty("--pg-pad-l", next.padLeft + "px");
      editor.style.setProperty("--pg-pad-r", next.padRight + "px");
    }

    // The grid line and character pitch in CSS px (PD-1045): a custom spacing (twips, 15 twips = 1 px) wins over the
    // count-derived pitch. Applied every run so a grid change repaints without a geometry change.
    function applyGridMetrics(next) {
      const kind = editor.dataset?.eoDocGridKind;
      const active = Boolean(kind && kind !== "default");
      let linePitch = 0;
      let charPitch = 0;
      if (active) {
        const pitch = core.gridPitchPx(next.width - next.padLeft - next.padRight, next.contentHeight, {
          charsPerLine: editor.dataset.eoDocGridChars,
          linesPerPage: editor.dataset.eoDocGridLinesPerPage,
          linePitch: editor.dataset.eoDocGridLinePitch,
          charSpace: editor.dataset.eoDocGridCharSpace,
        });
        linePitch = pitch.linePitch;
        charPitch = pitch.charPitch;
      }
      const set = (name, value) => {
        if (value > 0) editor.style.setProperty(name, value + "px");
        else editor.style.removeProperty(name);
      };
      set("--doc-grid-line-pitch", linePitch);
      set("--doc-grid-char-pitch", charPitch);
      // Drawing grid pitch & origin in CSS px (PD-1091; 15 twips = 1 px).
      const drawDisplay = editor.dataset?.eoDrawingGridDisplay === "true";
      if (drawDisplay) {
        const hTwips = Math.max(1, Number(editor.dataset.eoDrawingGridH) || 180);
        const vTwips = Math.max(1, Number(editor.dataset.eoDrawingGridV) || 180);
        const rawEveryH = editor.dataset.eoDrawingGridEveryH;
        const rawEveryV = editor.dataset.eoDrawingGridEveryV;
        const everyH = rawEveryH !== undefined && rawEveryH !== "" ? Math.max(0, Number(rawEveryH)) : 2;
        const everyV = rawEveryV !== undefined && rawEveryV !== "" ? Math.max(0, Number(rawEveryV)) : 1;
        const useMargins = editor.dataset.eoDrawingGridUseMargins !== "false";
        const originX = useMargins ? 0 : Math.max(0, Number(editor.dataset.eoDrawingGridOriginX) || 0) / 15;
        const originY = useMargins ? 0 : Math.max(0, Number(editor.dataset.eoDrawingGridOriginY) || 0) / 15;
        if (everyV > 0) {
          set("--doc-draw-grid-x", (hTwips * everyV) / 15);
          editor.style.removeProperty("--doc-draw-grid-x-color");
        } else {
          editor.style.setProperty("--doc-draw-grid-x", "12px");
          editor.style.setProperty("--doc-draw-grid-x-color", "transparent");
        }
        if (everyH > 0) {
          set("--doc-draw-grid-y", (vTwips * everyH) / 15);
          editor.style.removeProperty("--doc-draw-grid-y-color");
        } else {
          editor.style.setProperty("--doc-draw-grid-y", "24px");
          editor.style.setProperty("--doc-draw-grid-y-color", "transparent");
        }
        editor.style.setProperty("--doc-draw-grid-origin-x", originX + "px");
        editor.style.setProperty("--doc-draw-grid-origin-y", originY + "px");
      } else {
        for (const prop of ["--doc-draw-grid-x", "--doc-draw-grid-y", "--doc-draw-grid-x-color", "--doc-draw-grid-y-color", "--doc-draw-grid-origin-x", "--doc-draw-grid-origin-y"]) {
          editor.style.removeProperty(prop);
        }
      }
    }

    // ---- paper layer ------------------------------------------------------------------------

    function ensureLayer() {
      if (layer?.parentNode === editor) return layer;
      layer = editor.querySelector(":scope > footer." + LAYER_CLASS);
      if (!layer) {
        layer = document.createElement("footer");
        layer.className = LAYER_CLASS;
        layer.setAttribute("aria-hidden", "true");
        layer.setAttribute("contenteditable", "false");
        editor.appendChild(layer);
      }
      return layer;
    }

    function syncSheets(count, force) {
      const host = ensureLayer();
      if (force) while (host.lastChild) host.lastChild.remove();
      while (host.children.length > count) host.lastChild.remove();
      for (let k = host.children.length; k < count; k += 1) {
        const sheet = document.createElement("i");
        sheet.className = SHEET_CLASS;
        sheet.style.top = k * geo.pitch + "px";
        host.appendChild(sheet);
      }
      editor.style.setProperty("--pg-doc-h", count * geo.pitch - geo.gap + "px");
    }

    // ---- measuring --------------------------------------------------------------------------

    function clearApplied(el, rec) {
      if (el.tagName === TABLE_TAG) clearTableArtifacts(el);
      if (!rec.flags) return;
      el.removeAttribute("data-eo-pg");
      el.style.removeProperty("--pg-mt");
      el.style.removeProperty("--pg-shape");
      el.style.removeProperty("--pg-fh");
      rec.flags = "";
      rec.mt = 0;
      rec.sig = "";
    }

    // Reads the natural height and gap of every block in `need` (their page styling cleared first): one write
    // phase, then one read phase.
    function measure(list, need, indexOf) {
      for (const el of need) {
        const rec = recs.get(el);
        if (rec) clearApplied(el, rec);
      }
      const ed = editor.getBoundingClientRect();
      const scale = editor.offsetWidth > 0 ? ed.width / editor.offsetWidth : 1;
      const rects = new Map();
      const rectOf = (el) => {
        let r = rects.get(el);
        if (!r) {
          r = el.getBoundingClientRect();
          rects.set(el, r);
        }
        return r;
      };
      let changed = false;
      for (const el of need) {
        const index = indexOf.get(el) ?? list.indexOf(el);
        const r = rectOf(el);
        const prevBottom = index > 0 ? rectOf(list[index - 1]).bottom : ed.top;
        const info = styleInfo(el);
        const h = r.height / scale;
        const gap = (r.top - prevBottom) / scale;
        const table = el.tagName === TABLE_TAG ? measureTable(el, scale, rectOf) : null;
        let rec = recs.get(el);
        if (!rec) {
          rec = { flags: "", mt: 0, sig: "", h: NaN, gap: NaN, hAct: 0, actSig: "", table: null };
          recs.set(el, rec);
        }
        if (Math.abs(rec.h - h) > 0.01 || Math.abs(rec.gap - gap) > 0.01 || !sameTableMeta(rec.table, table)) changed = true;
        Object.assign(rec, { h, gap, lines: info.lines, lh: info.lh, keep: info.keep, brk: startsPage(el), hAct: 0, actSig: "", table });
      }
      return changed;
    }

    // The first measure of a whole document: one pass in order, the previous block's bottom carried along.
    function measureAll(list) {
      const ed = editor.getBoundingClientRect();
      const scale = editor.offsetWidth > 0 ? ed.width / editor.offsetWidth : 1;
      for (const el of list) {
        const rec = recs.get(el);
        if (rec) clearApplied(el, rec);
      }
      const rects = new Map();
      const rectOf = (el) => {
        let r = rects.get(el);
        if (!r) {
          r = el.getBoundingClientRect();
          rects.set(el, r);
        }
        return r;
      };
      let prevBottom = ed.top;
      for (const el of list) {
        const r = rectOf(el);
        const info = styleInfo(el);
        const table = el.tagName === TABLE_TAG ? measureTable(el, scale, rectOf) : null;
        const rec = { flags: "", mt: 0, sig: "", h: r.height / scale, gap: (r.top - prevBottom) / scale, hAct: 0, actSig: "",
          lines: info.lines, lh: info.lh, keep: info.keep, brk: startsPage(el), table };
        recs.set(el, rec);
        prevBottom = r.bottom;
      }
    }

    // ---- applying ---------------------------------------------------------------------------

    // The margin that carries a block to where the plan puts it: its measured gap plus the push. The first block's
    // gap is measured from the editor's edge, so it holds the editor's own top padding, which is not margin.
    function marginFor(rec, plan, i) {
      if (!(plan.push[i] > core.EPS)) return 0;
      return core.round2(rec.gap - (i === 0 ? geo.cssPadTop : 0) + plan.push[i]);
    }

    function applyPlan(list, plan, fromIndex = 0) {
      for (let i = fromIndex; i < list.length; i += 1) {
        const rec = recs.get(list[i]);
        const mt = marginFor(rec, plan, i);
        const sig = plan.sig[i];
        if (mt === rec.mt && sig === rec.sig) continue;
        const el = list[i];
        if (mt !== rec.mt) {
          if (mt) el.style.setProperty("--pg-mt", mt + "px");
          else el.style.removeProperty("--pg-mt");
          rec.mt = mt;
        }
        const isTable = el.tagName === TABLE_TAG;
        if (sig !== rec.sig) {
          if (isTable) {
            applyTablePlan(document, el, plan.table?.[i]);
          } else if (plan.bands[i]) {
            const { shape, height } = core.bandShape(plan.bands[i]);
            el.style.setProperty("--pg-shape", shape);
            el.style.setProperty("--pg-fh", height + "px");
          } else {
            el.style.removeProperty("--pg-shape");
            el.style.removeProperty("--pg-fh");
          }
          rec.sig = sig;
        }
        const flags = isTable ? (mt ? "m t" : sig ? "t" : "") : (mt && sig ? "m b" : mt ? "m" : sig ? "b" : "");
        if (flags !== rec.flags) {
          if (flags) el.setAttribute("data-eo-pg", flags);
          else el.removeAttribute("data-eo-pg");
          rec.flags = flags;
        }
      }
    }

    // Heights of the split paragraphs as the browser laid them out; a block whose height differs from the plan
    // keeps the measured value for the same bands, and the plan is made again.
    function verify(list, plan, scale, fromIndex = 0) {
      let again = false;
      for (let i = fromIndex; i < list.length; i += 1) {
        if (!plan.bands[i]) continue;
        const actual = list[i].getBoundingClientRect().height / scale;
        if (Math.abs(actual - plan.height[i]) <= VERIFY_TOLERANCE_PX) continue;
        const rec = recs.get(list[i]);
        rec.hAct = actual;
        rec.actSig = plan.sig[i];
        again = true;
      }
      return again;
    }

    // ---- the pass ---------------------------------------------------------------------------

    function isShown() {
      return editor.isConnected && editor.getClientRects().length > 0;
    }

    function setActive(on) {
      if (on === active) return;
      active = on;
      editor.classList.toggle(PAGED_CLASS, on);
      if (!on) {
        for (const el of units) {
          const rec = recs.get(el);
          if (rec) clearApplied(el, rec);
        }
        layer?.remove();
        layer = null;
        units = [];
        unitIndex = new Map();
        result = null;
      }
      allDirty = true;
    }

    function run() {
      scheduled = false;
      if (!editor || !isShown()) return;
      setActive(!editor.classList.contains("manuscript-grid"));
      if (!active) return;
      const g = readGeometry();
      const geoChanged = g.changed || !geo;
      if (geoChanged) {
        geo = g.next;
        geoKey = g.key;
        applyGeometry(geo);
        allDirty = true;
      }
      applyGridMetrics(geo);
      const wasAllDirty = allDirty;
      if (allDirty) styleCache.clear();
      const prevUnits = units;
      const list = collectUnits();
      const need = list.filter((el) => allDirty || dirty.has(el) || !recs.has(el));
      let firstDiffIdx = -1;
      const minLen = Math.min(list.length, prevUnits.length);
      for (let i = 0; i < minLen; i += 1) {
        if (list[i] !== prevUnits[i]) {
          firstDiffIdx = i;
          break;
        }
      }
      if (firstDiffIdx < 0 && list.length !== prevUnits.length) firstDiffIdx = minLen;
      const structure = firstDiffIdx >= 0;
      if (structure) {
        units = list;
        unitIndex = new Map(list.map((el, i) => [el, i]));
      }
      let firstDirtyIdx = wasAllDirty ? 0 : (firstDiffIdx >= 0 ? firstDiffIdx : list.length);
      if (!wasAllDirty) {
        for (let i = 0; i < need.length; i += 1) {
          const idx = unitIndex.get(need[i]);
          if (idx !== undefined && idx < firstDirtyIdx) firstDirtyIdx = idx;
        }
      }
      let changed = structure;
      if (need.length === list.length && need.length > 64) {
        measureAll(list);
        changed = true;
      } else if (need.length > 0) {
        changed = measure(list, need, unitIndex) || changed;
      }
      allDirty = false;
      dirty.clear();
      if (!changed && result && !needsWrites(list, result)) return finish();
      plan(list, { forceFull: wasAllDirty || geoChanged, dirtyIdx: firstDirtyIdx, prevCount: prevUnits.length });
    }

    // Whether the measure cleared page styling that the current plan still wants on a block.
    function needsWrites(list, plan) {
      for (let i = 0; i < list.length; i += 1) {
        const rec = recs.get(list[i]);
        if (rec.mt !== marginFor(rec, plan, i) || rec.sig !== plan.sig[i]) return true;
      }
      return false;
    }

    function computePrefixMaxEndPage(endPage, startFrom = 0, prevMaxArr = null) {
      const n = endPage.length;
      const out = new Int32Array(n);
      if (startFrom > 0 && prevMaxArr) out.set(prevMaxArr.subarray(0, startFrom), 0);
      let running = startFrom > 0 ? out[startFrom - 1] : 0;
      for (let i = startFrom; i < n; i += 1) {
        if (endPage[i] > running) running = endPage[i];
        out[i] = running;
      }
      return out;
    }

    function resolveIncrementalStart(list, prevResult, meta) {
      if (!meta || meta.forceFull || !prevResult || geo.verticalAlign !== "top") return 0;
      const n = list.length;
      const prevN = prevResult.page?.length || 0;
      if (n === 0 || prevN === 0) return 0;
      const dirtyIdx = meta.dirtyIdx;
      if (!(dirtyIdx > 0)) return 0;
      let start = Math.min(dirtyIdx, n - 1, prevN - 1);
      if (dirtyIdx > 0 && start === dirtyIdx && recs.get(list[start - 1])?.keep) start -= 1;
      while (start > 0) {
        const page = prevResult.page[start];
        if (prevResult.page[start - 1] === page || prevResult.endPage[start - 1] >= page || recs.get(list[start - 1])?.keep) {
          start -= 1;
        } else {
          break;
        }
      }
      return start > 0 ? start : 0;
    }

    function mergePlanPrefix(prevResult, tailOut, start, totalLen) {
      const out = {
        top: new Float64Array(totalLen),
        bottom: new Float64Array(totalLen),
        push: new Float64Array(totalLen),
        height: new Float64Array(totalLen),
        page: new Int32Array(totalLen),
        endPage: new Int32Array(totalLen),
        bands: new Array(totalLen),
        sig: new Array(totalLen),
        table: new Array(totalLen),
        pageCount: 1,
        prefixMaxEndPage: null,
      };
      out.top.set(prevResult.top.subarray(0, start), 0);
      out.bottom.set(prevResult.bottom.subarray(0, start), 0);
      out.push.set(prevResult.push.subarray(0, start), 0);
      out.height.set(prevResult.height.subarray(0, start), 0);
      out.page.set(prevResult.page.subarray(0, start), 0);
      out.endPage.set(prevResult.endPage.subarray(0, start), 0);
      for (let i = 0; i < start; i += 1) {
        out.bands[i] = prevResult.bands[i];
        out.sig[i] = prevResult.sig[i];
        out.table[i] = prevResult.table[i];
      }
      out.top.set(tailOut.top, start);
      out.bottom.set(tailOut.bottom, start);
      out.push.set(tailOut.push, start);
      out.height.set(tailOut.height, start);
      out.page.set(tailOut.page, start);
      out.endPage.set(tailOut.endPage, start);
      for (let i = 0; i < tailOut.sig.length; i += 1) {
        out.bands[start + i] = tailOut.bands[i];
        out.sig[start + i] = tailOut.sig[i];
        out.table[start + i] = tailOut.table[i];
      }
      out.prefixMaxEndPage = computePrefixMaxEndPage(out.endPage, start, prevResult.prefixMaxEndPage);
      const prefixPages = start > 0 ? out.prefixMaxEndPage[start - 1] + 1 : 1;
      out.pageCount = Math.max(1, prefixPages, tailOut.pageCount);
      return out;
    }

    function plan(list, meta) {
      const prevResult = result;
      const start = resolveIncrementalStart(list, prevResult, meta);
      const n = list.length;
      const tailLen = n - start;
      const tailRecs = new Array(tailLen);
      for (let i = 0; i < tailLen; i += 1) {
        tailRecs[i] = recs.get(list[start + i]);
      }
      for (let i = tailLen - 1; i >= 0; i -= 1) {
        const next = tailRecs[i + 1];
        if (!next || next.brk) {
          tailRecs[i].keepMin = 0;
        } else if (next.keep) {
          tailRecs[i].keepMin = Math.max(0, next.gap) + next.h + (next.keepMin || 0);
        } else {
          tailRecs[i].keepMin = Math.max(0, next.gap) + (next.lines ? Math.min(next.h, next.lh || next.h) : next.h);
        }
        tailRecs[i].index = start + i;
      }
      const ed = editor.getBoundingClientRect();
      const scale = editor.offsetWidth > 0 ? ed.width / editor.offsetWidth : 1;
      let out = null;
      if (start > 0 && tailLen > 0) {
        const prevBottom = prevResult.bottom[start - 1];
        const pagedInput = tailRecs.slice();
        pagedInput[0] = { ...tailRecs[0], gap: prevBottom + tailRecs[0].gap };
        for (let round = 0; round < MAX_VERIFY_ROUNDS; round += 1) {
          pagedInput[0].hAct = tailRecs[0].hAct;
          pagedInput[0].actSig = tailRecs[0].actSig;
          const tailOut = core.paginate(pagedInput, geo);
          out = mergePlanPrefix(prevResult, tailOut, start, n);
          applyPlan(list, out, start);
          if (!verify(list, out, scale, start)) break;
        }
      } else {
        for (let round = 0; round < MAX_VERIFY_ROUNDS; round += 1) {
          out = core.paginate(tailRecs, geo);
          out.prefixMaxEndPage = computePrefixMaxEndPage(out.endPage, 0, null);
          applyPlan(list, out, 0);
          if (!verify(list, out, scale, 0)) break;
        }
      }
      lastPlanStats = {
        totalUnits: n,
        plannedUnits: tailLen,
        startIndex: start,
        incremental: start > 0,
      };
      result = out;
      finish();
    }

    function finish() {
      const count = result ? result.pageCount : 1;
      syncSheets(count, false);
      host.__CONSORSOFFICE_DOC_PAGE_OVERLAYS__?.renderSheetOverlays(editor, layer, printPlan());
      // The writes of this pass (styles, attributes, sheets, overlays) are not changes to measure.
      observer?.takeRecords();
      // What the listeners write (the header and footer's room, `--pg-hf-top`) is: the next pass sees it.
      for (const fn of sheetListeners) fn(layer, count);
      const countChanged = count !== lastCount;
      lastCount = count;
      const current = computeCurrentPage();
      if (countChanged || current !== lastCurrent) {
        lastCurrent = current;
        emit();
      }
    }

    function emit() {
      const state = { pageCount: lastCount, currentPage: lastCurrent };
      for (const fn of listeners) fn(state);
    }

    function schedule() {
      if (scheduled || !editor) return;
      scheduled = true;
      raf(run);
    }

    // ---- change tracking --------------------------------------------------------------------

    function recordMutations(records) {
      let touched = false;
      for (const record of records) {
        const target = record.target;
        if (target === editor) {
          touched = true;
          if (record.type === "attributes") allDirty = true;
          else markNext(record);
          continue;
        }
        if (layer && layer.contains(target)) continue;
        touched = true;
        const el = unitOf(target);
        if (el) {
          dirty.add(el);
          if (record.type === "attributes" && record.attributeName === "data-eo-section-break" && el.nextElementSibling) {
            dirty.add(el.nextElementSibling);
          }
        } else {
          markNext(record);
        }
      }
      return touched;
    }

    function onMutations(records) {
      if (!recordMutations(records)) return;
      if (batchApi()?.isBatchActive?.(editor)) {
        batchDirty = true;
        return;
      }
      schedule();
    }

    // A block added or removed changes the gap of the one after it.
    function markNext(record) {
      if (record.nextSibling?.nodeType === 1) dirty.add(record.nextSibling);
    }

    function queueSelection() {
      if (selectionQueued || !editor) return;
      selectionQueued = true;
      raf(() => {
        selectionQueued = false;
        if (!result) return;
        const current = computeCurrentPage();
        if (current === lastCurrent) return;
        lastCurrent = current;
        emit();
      });
    }

    // ---- API --------------------------------------------------------------------------------

    function pageIndexAtY(y) {
      return Math.max(0, Math.min(lastCount - 1, Math.floor((y + core.EPS) / geo.pitch)));
    }

    function caretPage(rec) {
      if (!rec.sig) return result.page[rec.index] + 1;
      const sel = env.getSelection?.();
      const range = sel?.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
      range?.collapse(false);
      const rect = range?.getClientRects()[0] || range?.getBoundingClientRect();
      if (!rect || (rect.top === 0 && rect.height === 0)) return result.page[rec.index] + 1;
      const ed = editor.getBoundingClientRect();
      const scale = editor.offsetWidth > 0 ? ed.width / editor.offsetWidth : 1;
      return pageIndexAtY((rect.top - ed.top) / scale) + 1;
    }

    function computeCurrentPage() {
      if (!result || !editor) return lastCurrent;
      const sel = env.getSelection?.();
      const node = sel?.focusNode;
      if (!node || !editor.contains(node)) return lastCurrent;
      const el = unitOf(node);
      if (!el) return lastCurrent;
      return caretPage(recs.get(el));
    }

    function pageOf(block) {
      if (!result) return 1;
      const rec = recs.get(unitOf(block));
      return rec ? result.page[rec.index] + 1 : 1;
    }

    function headingPages() {
      const out = [];
      if (!result) return out;
      units.forEach((el, i) => {
        if (HEADING_RE.test(el.tagName)) out.push({ el, level: Number(el.tagName[1]), page: result.page[i] + 1 });
      });
      return out;
    }

    // What printing needs of the last pass: the page geometry and, per unit, the top (px from the editor's top edge) and
    // the pages it spans (`doc-page-print.js` draws each page as a window on the same layout the screen shows).
    function printPlan() {
      if (!result || !geo) return null;
      return {
        geo,
        pageCount: lastCount,
        units: units.map((el, i) => ({
          el,
          top: result.top[i],
          height: result.height[i],
          lh: recs.get(el)?.lh || 20,
          lines: Boolean(recs.get(el)?.lines),
          page: result.page[i],
          endPage: result.endPage[i],
          table: result.table?.[i] || null,
        })),
      };
    }

    function blockPages() {
      return result ? units.map((el, i) => ({ el, page: result.page[i] + 1, endPage: result.endPage[i] + 1 })) : [];
    }

    // ---- forced page breaks -----------------------------------------------------------------

    function caretBlock() {
      const node = env.getSelection?.()?.focusNode;
      return node && editor.contains(node) ? unitOf(node) || topBlockOf(node) : null;
    }

    function topBlockOf(node) {
      let el = node?.nodeType === 1 ? node : node?.parentElement;
      while (el && el.parentElement !== editor) el = el.parentElement;
      return el;
    }

    // The browser copies a block's attributes to the half it splits off; the break stays on the first half.
    function onInput(ev) {
      const block = caretBlock();
      // A paragraph the user types in is no longer a copy of the page frame's text (a new half keeps the mark the browser copied).
      if (block?.dataset.eoFrameCopy) delete block.dataset.eoFrameCopy;
      if (ev.inputType !== "insertParagraph") return;
      if (block?.dataset.eoBreak && block.previousElementSibling?.dataset.eoBreak) delete block.dataset.eoBreak;
      if (block?.dataset.eoSectionBreak && block.previousElementSibling?.dataset.eoSectionBreak) delete block.dataset.eoSectionBreak;
    }

    // Splits the block at the caret and starts the page with the second half. The split is done on
    // the range, not by `execCommand`, so it is one undo step and fires no `input` event of its own.
    function splitAtCaret(mark = (_first, next) => { next.dataset.eoBreak = "page"; }) {
      const sel = env.getSelection();
      const block = caretBlock();
      if (!sel?.rangeCount || !block || !TEXT_BLOCK_RE.test(block.tagName)) return { changed: false };
      const range = sel.getRangeAt(0);
      range.deleteContents();
      const tail = document.createRange();
      tail.setStart(range.startContainer, range.startOffset);
      tail.setEnd(block, block.childNodes.length);
      const next = block.cloneNode(false);
      next.removeAttribute("id");
      next.append(tail.extractContents());
      for (const part of [block, next]) if (!part.hasChildNodes()) part.append(document.createElement("br"));
      mark(block, next);
      block.after(next);
      const caret = document.createRange();
      caret.setStart(next, 0);
      caret.collapse(true);
      sel.removeAllRanges();
      sel.addRange(caret);
      return { changed: true };
    }

    function insertPageBreak() {
      if (!editor || !caretBlock()) return false;
      const res = deps.withUndo ? deps.withUndo(splitAtCaret) : splitAtCaret();
      schedule();
      return res.changed;
    }

    // 구역 나누기: the block is split at the caret and its first half ends the section (`eoSectionBreak` is how the next one begins).
    function insertSectionBreak(kind) {
      if (!editor || !caretBlock()) return false;
      const split = () => splitAtCaret((first) => { first.dataset.eoSectionBreak = kind; });
      const res = deps.withUndo ? deps.withUndo(split) : split();
      schedule();
      return res.changed;
    }

    function onKeydown(ev) {
      if (ev.key !== "Enter" || !(ev.ctrlKey || ev.metaKey) || ev.shiftKey || ev.altKey) return;
      ev.preventDefault();
      insertPageBreak();
    }

    function listen(target, type, fn, options) {
      target.addEventListener(type, fn, options);
      bound.push(() => target.removeEventListener(type, fn, options));
    }

    function attach(root) {
      detach();
      editor = root;
      allDirty = true;
      const Observer = env.MutationObserver;
      if (typeof Observer === "function") {
        observer = new Observer(onMutations);
        observer.observe(editor, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: WATCHED_ATTRS });
      }
      const offBatch = batchApi()?.onBatchEnd?.(editor, () => {
        const pending = observer?.takeRecords?.() || [];
        if (pending.length > 0 && recordMutations(pending)) batchDirty = true;
        if (batchDirty) {
          batchDirty = false;
          schedule();
        }
      });
      if (typeof offBatch === "function") bound.push(offBatch);
      if (typeof env.ResizeObserver === "function") {
        sizeObserver = new env.ResizeObserver(() => {
          if (!active || !result) schedule();
        });
        sizeObserver.observe(editor);
      }
      listen(editor, "load", (ev) => {
        const el = unitOf(ev.target);
        if (el) dirty.add(el);
        schedule();
      }, true);
      listen(document, "selectionchange", queueSelection);
      listen(document, "eo-doc-options-change", () => {
        allDirty = true;
        schedule();
      });
      listen(editor, "input", onInput);
      listen(editor, "keydown", onKeydown);
      document.fonts?.addEventListener?.("loadingdone", () => {
        allDirty = true;
        schedule();
      });
      schedule();
    }

    function detach() {
      observer?.disconnect();
      sizeObserver?.disconnect();
      observer = sizeObserver = null;
      for (const off of bound.splice(0)) off();
      if (editor) setActive(false);
      editor = null;
    }

    // Runs the pass now (tests, the benchmark and callers that need current numbers).
    function layoutNow() {
      if (observer) onMutations(observer.takeRecords());
      scheduled = false;
      run();
      return { pageCount: lastCount, currentPage: lastCurrent };
    }

    const api = {
      attach, detach, layoutNow, schedule,
      pageCount: () => lastCount,
      currentPage: () => lastCurrent,
      pageOf, headingPages, blockPages, printPlan, insertPageBreak, insertSectionBreak,
      geometry: () => geo,
      isActive: () => active,
      lastPlanStats: () => ({ ...lastPlanStats }),
      onChange(fn) {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
      // Called after the sheets of the page layer were made or removed.
      onSheets(fn) {
        sheetListeners.add(fn);
        return () => sheetListeners.delete(fn);
      },
    };
    host.__CONSORSOFFICE_DOC_PAGES__ = api;
    return api;
  }

  host.__CONSORSOFFICE_CREATE_DOC_PAGES__ = createDocPages;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
