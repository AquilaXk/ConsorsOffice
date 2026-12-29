(function (host) {
  "use strict";

  // 레이아웃 > 단 (하나, 둘, 셋, 왼쪽, 오른쪽, 기타 단…) and 단 나누기 (`ECMA-376-1` §17.6.4 `w:cols`, W3C CSS Multi-column Layout,
  // `PD-401` / `PD-415` / `PD-558`): renders multi-column layout via CSS `column-count`, `column-gap`, and `column-rule`, storing
  // asymmetric two-column preset metadata (`narrow`) and the per-column widths and gaps of three or more columns (`widthsMm`,
  // `gapsMm`) in `eoWordMeta.columns`, per-section dimensions in `data-eo-col-widths`/`data-eo-col-gaps`, and column breaks in
  // `data-eo-col-break`.

  const TWIPS_PER_MM = 1440 / 25.4;
  const TWIPS_PER_PX = 15;
  const MAX_COLUMNS = 12;
  const MAX_GAP_TWIPS = 5000;
  const MIN_WIDTH_MM = 10;
  const MAX_WIDTH_MM = 400;
  const DEFAULT_GAP = 720;
  const A4_TEXT_WIDTH_MM = (11906 - 1440 * 2) / TWIPS_PER_MM;
  const RULE = "1px solid #000000";
  const PRESETS = {
    "layout-columns-1": { count: 1, narrow: "none" },
    "layout-columns-2": { count: 2, narrow: "none" },
    "layout-columns-3": { count: 3, narrow: "none" },
    "layout-columns-left": { count: 2, narrow: "first" },
    "layout-columns-right": { count: 2, narrow: "last" },
  };
  const meta = () => host.__CONSORSOFFICE_SAVE_DOC_META__;
  const feedback = (env, text) => {
    const el = env.document.getElementById("status-command-feedback");
    if (el) el.textContent = text;
  };
  const toTwips = (mm) => Math.round(mm * TWIPS_PER_MM);
  const roundMm = (mm) => Math.round(mm * 10) / 10;
  const mmOfTwips = (twips) => roundMm(twips / TWIPS_PER_MM);
  const parseNum = (raw) => {
    const text = String(raw ?? "").trim();
    return text === "" ? Number.NaN : Number(text);
  };
  const narrowOf = (w1, w2) => (Number.isFinite(w1) && Number.isFinite(w2) && Math.abs(w1 - w2) > 0.05 ? (w1 < w2 ? "first" : "last") : "none");
  const sameList = (a, b) => {
    if (!Array.isArray(a) || !Array.isArray(b)) return a === b || (!a && !b);
    return a.length === b.length && a.every((v, i) => v === b[i]);
  };

  const columnsOf = (editor) => (meta().peekWordMeta || meta().readWordMeta)(editor.dataset.eoWordMeta).columns ?? { gap: DEFAULT_GAP, sep: false, narrow: "none" };

  const SECTION_COLS_RE = /^(\d+),([01]),(\d+)$/;

  // Twip lists of per-column widths and gaps in the data attributes of a paragraph block (`"1701,2551,1701"`).
  function parseTwipList(raw, count, min, max) {
    if (count < 2) return null;
    const parts = String(raw ?? "").split(",");
    if (parts.length !== count) return null;
    const out = [];
    for (const part of parts) {
      if (!/^\d+$/.test(part)) return null;
      const n = Number(part);
      if (!Number.isInteger(n) || n < min || n > max) return null;
      out.push(n);
    }
    return out;
  }

  const sectionDims = (el, count) => {
    const widths = parseTwipList(el?.dataset?.eoColWidths, count, 1, 31680);
    const gaps = parseTwipList(el?.dataset?.eoColGaps, count, 0, 65535);
    return widths && gaps ? { widths, gaps } : null;
  };

  const gridObservers = new WeakMap();
  const SECTION_WRAP_TAG = "DIV";
  let sectionSyncing = false;
  const isSectionWrap = (el) => el?.dataset?.eoColSection !== undefined;

  const gridConfigOf = (el) => {
    if (!el?.dataset || isSectionWrap(el)) return null;
    const m = SECTION_COLS_RE.exec(String(el.dataset.eoCols || ""));
    if (!m) return null;
    const count = Number.parseInt(m[1], 10);
    if (count < 2 || count > 16) return null;
    const dims = sectionDims(el, count);
    if (!dims) return null;
    const look = String(el.dataset?.eoColLook || el.dataset?.eoColsLook || "");
    return { count, widths: dims.widths, gaps: dims.gaps, gap: Number.parseInt(m[3], 10), sep: look.startsWith("1,") };
  };
  const sameGridConfig = (a, b) =>
    Boolean(a && b) && a.count === b.count && a.sep === b.sep && sameList(a.widths, b.widths) && sameList(a.gaps, b.gaps);

  function unwrapSectionGroups(editor) {
    for (const wrap of Array.from(editor.children || [])) {
      if (!isSectionWrap(wrap)) continue;
      while (wrap.firstChild) editor.insertBefore(wrap.firstChild, wrap);
      wrap.remove();
    }
  }

  function flattenTopLevel(editor) {
    const out = [];
    for (const child of Array.from(editor.children || [])) {
      if (isSectionWrap(child)) {
        for (const inner of Array.from(child.children)) out.push(inner);
      } else {
        out.push(child);
      }
    }
    return out;
  }

  function styleSectionWrap(wrap, cfg) {
    const parts = [];
    cfg.widths.forEach((w, i) => {
      parts.push(w + "fr");
      if (i < cfg.widths.length - 1) parts.push(gapTrackPx(cfg.gaps[i], cfg.gap));
    });
    const tracks = parts.join(" ");
    wrap.style.setProperty("--col-cols", tracks);
    wrap.style.gridTemplateColumns = tracks;
    wrap.style.columnGap = "0px";
    wrap.style.columnRule = cfg.sep ? RULE : "";
    applyGridSeparators(wrap, cfg);
    syncSectionTail(wrap);
    placeGridChildren(wrap, cfg.count);
    watchGridChildren(wrap);
  }

  function syncSectionTail(wrap) {
    const tail = Array.from(wrap.children || []).at(-1);
    const brk = tail?.dataset?.eoSectionBreak;
    if (brk) wrap.dataset.eoColTailBreak = brk;
    else delete wrap.dataset.eoColTailBreak;
  }

  // The columns the editor root holds (`eoWordMeta.columns`), in the same shape as a block grid config. A block whose
  // attributes repeat the document-wide columns is drawn by the root and is not wrapped into a section of its own (`PD-1122`).
  function docColumnsConfig(editor) {
    if (!editor) return null;
    const count = Number.parseInt(editor.style?.columnCount || "1", 10) || 1;
    if (count < 2) return null;
    const { gap, sep, narrow, w1Mm, w2Mm, widthsMm, gapsMm } = columnsOf(editor);
    if (count === 2 && (narrow === "first" || narrow === "last")) {
      const a = Number.isFinite(w1Mm) && w1Mm > 0 ? w1Mm : narrow === "first" ? 50 : 100;
      const b = Number.isFinite(w2Mm) && w2Mm > 0 ? w2Mm : narrow === "first" ? 100 : 50;
      return { count, widths: [toTwips(a), toTwips(b)], gaps: [gap, 0], gap, sep, narrow };
    }
    if (count >= 3 && Array.isArray(widthsMm) && Array.isArray(gapsMm) && widthsMm.length === count && gapsMm.length === count) {
      return { count, widths: widthsMm.map(toTwips), gaps: gapsMm.map(toTwips), gap, sep, narrow };
    }
    return { count, widths: null, gaps: null, gap, sep, narrow };
  }

  const closeTwipsList = (a, b) =>
    Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= 4);

  function blockMatchesDocColumns(el, docCfg) {
    if (!docCfg || !el?.dataset) return false;
    const m = SECTION_COLS_RE.exec(String(el.dataset.eoCols || ""));
    if (!m) return false;
    const count = Number.parseInt(m[1], 10);
    if (count !== docCfg.count || Number.parseInt(m[3], 10) !== docCfg.gap) return false;
    const look = String(el.dataset.eoColLook || el.dataset.eoColsLook || "");
    if (look.startsWith("1,") !== Boolean(docCfg.sep)) return false;
    const dims = sectionDims(el, count);
    if (docCfg.widths) return Boolean(dims) && closeTwipsList(dims.widths, docCfg.widths) && closeTwipsList(dims.gaps, docCfg.gaps);
    if (dims) return false;
    if (count === 2) {
      const narrow = /(?:^|,)(first|last)$/.exec(look)?.[1] || "none";
      return docCfg.narrow === "none" ? m[2] === "1" && narrow === "none" : m[2] === "0" && narrow === docCfg.narrow;
    }
    return m[2] === "1";
  }

  function desiredGroups(editor, docCfg = null) {
    const flat = flattenTopLevel(editor).filter((el) => {
      const ds = el?.dataset || {};
      return !ds.eoHf && !ds.eoNotes && !ds.eoComments && el?.tagName !== "FOOTER";
    });
    const groups = [];
    let cur = null;
    let prev = null;
    for (const el of flat) {
      const cfg = docCfg && blockMatchesDocColumns(el, docCfg) ? null : gridConfigOf(el);
      const continues = cur && !prev?.dataset?.eoSectionBreak && sameGridConfig(cur.cfg, cfg) && !isSectionWrap(prev);
      if (!cfg) {
        cur = null;
      } else if (continues) {
        cur.blocks.push(el);
      } else {
        cur = { cfg, blocks: [el] };
        groups.push(cur);
      }
      prev = el;
    }
    return groups;
  }

  function adoptWrapperMembers(editor) {
    for (const wrap of Array.from(editor.children || [])) {
      if (!isSectionWrap(wrap)) continue;
      for (const child of Array.from(wrap.children)) {
        if (gridConfigOf(child)) continue;
        adoptSectionChild(wrap, child);
      }
    }
  }

  function syncSections(editor) {
    if (!editor || sectionSyncing) return;
    const docCfg = docColumnsConfig(editor);
    adoptWrapperMembers(editor);
    const desired = desiredGroups(editor, docCfg);
    const current = [];
    for (const child of Array.from(editor.children || [])) {
      if (isSectionWrap(child)) {
        const blocks = Array.from(child.children);
        const cfg = blocks.map(gridConfigOf).find(Boolean) ?? null;
        current.push({ wrap: child, blocks, cfg });
      } else if (gridConfigOf(child)) {
        current.push({ wrap: null, blocks: [child], cfg: gridConfigOf(child) });
      }
    }
    const same = current.length === desired.length && current.every((g, i) => {
      const d = desired[i];
      return g.wrap && g.cfg && sameGridConfig(g.cfg, d.cfg) && g.blocks.length === d.blocks.length && g.blocks.every((b, k) => b === d.blocks[k]);
    });
    sectionSyncing = true;
    try {
      if (!same) {
        unwrapSectionGroups(editor);
        for (const el of editor.querySelectorAll("[data-eo-cols]")) {
          if (docCfg && blockMatchesDocColumns(el, docCfg)) clearSectionColumns(el);
          else syncSectionBlock(el);
        }
        const groups = desiredGroups(editor, docCfg);
        for (const group of groups) {
          const wrap = editor.ownerDocument.createElement(SECTION_WRAP_TAG);
          wrap.className = "eo-doc-col-section";
          wrap.dataset.eoColSection = String(group.cfg.count);
          editor.insertBefore(wrap, group.blocks[0]);
          for (const block of group.blocks) wrap.appendChild(block);
          styleSectionWrap(wrap, group.cfg);
        }
      } else {
        for (const g of current) if (g.wrap) styleSectionWrap(g.wrap, g.cfg);
      }
    } finally {
      sectionSyncing = false;
    }
  }

  function clearSectionGrid(el, clearChildren = false) {
    if (!el) return;
    delete el.dataset.eoColColumns;
    el.style.removeProperty("--col-cols");
    el.style.gridTemplateColumns = "";
    for (let i = 1; i <= 16; i += 1) el.style.removeProperty("--col-w" + i);
    if (!clearChildren) return;
    for (const child of Array.from(el.children || [])) {
      child.style?.removeProperty?.("grid-column");
      child.style?.removeProperty?.("grid-row");
    }
  }

  // PD-1066: the document-wide three-or-more-column grid puts each gap between columns in its own track, so the
  // per-column gaps stored in `gapsMm` render as distinct distances. Direct blocks are placed explicitly on the
  // column tracks (odd lines; even tracks are the gap tracks) and re-placed when the body gains or loses blocks.
  const gapTrackNumber = (twips, fallback) => Math.max(0, Math.round(((Number.isFinite(twips) ? twips : fallback) || 0) / TWIPS_PER_PX));
  const gapTrackPx = (twips, fallback) => gapTrackNumber(twips, fallback) + "px";

  // A CSS grid ignores `column-rule`, so a section grid draws its line between the tracked columns (PD-1122).
  function applyGridSeparators(el, cfg) {
    const count = cfg.widths.length;
    if (!cfg.sep || count < 2) {
      el.style.backgroundImage = "";
      el.style.backgroundRepeat = "";
      el.style.backgroundSize = "";
      return;
    }
    const total = cfg.widths.reduce((a, b) => a + b, 0);
    const gapPx = [];
    let totalGap = 0;
    for (let i = 0; i < count - 1; i += 1) {
      const px = gapTrackNumber(cfg.gaps[i], cfg.gap);
      gapPx.push(px);
      totalGap += px;
    }
    const layers = [];
    let cumulativeWidth = 0;
    let beforeGap = 0;
    for (let i = 0; i < count - 1; i += 1) {
      cumulativeWidth += cfg.widths[i];
      const frac = Math.round((cumulativeWidth / total) * 10000) / 10000;
      const offset = Math.round((beforeGap + gapPx[i] / 2) * 100) / 100;
      const pos = (delta) => `calc((100% - ${totalGap}px) * ${frac} + ${offset}px ${delta > 0 ? "+" : "-"} ${Math.abs(delta)}px)`;
      layers.push(`linear-gradient(to right, transparent ${pos(-0.5)}, #000000 ${pos(-0.5)}, #000000 ${pos(0.5)}, transparent ${pos(0.5)})`);
      beforeGap += gapPx[i];
    }
    el.style.backgroundImage = layers.join(", ");
    el.style.backgroundRepeat = "no-repeat";
    el.style.backgroundSize = "100% 100%";
  }

  function placeGridChildren(el, count) {
    topLevelBlocks(el).forEach((child, index) => {
      child.style.gridColumn = String((index % count) * 2 + 1);
      child.style.gridRow = String(Math.floor(index / count) + 1);
    });
  }

  function adoptSectionChild(wrap, child) {
    if (child.nodeType !== 1 || isSectionWrap(child) || child.dataset?.eoHf !== undefined) return;
    if (child.previousElementSibling?.dataset?.eoSectionBreak) return;
    const source = Array.from(wrap.children).find((c) => c !== child && gridConfigOf(c));
    if (!source) return;
    for (const key of ["eoCols", "eoColLook", "eoColWidths", "eoColGaps"]) {
      if (source.dataset?.[key] !== undefined) child.dataset[key] = source.dataset[key];
    }
    syncSectionBlock(child);
  }

  function watchGridChildren(el) {
    if (typeof MutationObserver !== "function" || gridObservers.has(el)) return;
    const observer = new MutationObserver((records) => {
      if (isSectionWrap(el)) {
        const count = Number.parseInt(el.dataset.eoColSection || "0", 10);
        if (sectionSyncing) return;
        for (const record of records) {
          for (const node of Array.from(record.addedNodes || [])) adoptSectionChild(el, node);
        }
        if (!el.children.length) {
          const parent = el.parentNode;
          gridObservers.delete(el);
          if (parent) parent.removeChild(el);
          return;
        }
        syncSectionTail(el);
        if (count >= 3) placeGridChildren(el, count);
        return;
      }
      const count = Number.parseInt(el.dataset.eoColColumns || "0", 10);
      if (count >= 3) placeGridChildren(el, count);
      if (sectionSyncing) return;
      for (const record of records) {
        const before = record.previousSibling;
        for (const node of Array.from(record.addedNodes || [])) {
          if (node.nodeType !== 1 || isSectionWrap(node) || gridConfigOf(node)) continue;
          const prevWrap = before && isSectionWrap(before) ? before : null;
          const tail = prevWrap ? Array.from(prevWrap.children).at(-1) : null;
          if (prevWrap && tail && !tail.dataset?.eoSectionBreak) {
            prevWrap.appendChild(node);
            adoptSectionChild(prevWrap, node);
          }
        }
      }
    });
    observer.observe(el, { childList: true });
    gridObservers.set(el, observer);
  }

  // `widths` are the track ratios written as `fr` (mm for the document, twips for a section block); `gapsTwips` and
  // `gapTwips` are twips. The document grid renders every between-column gap as a fixed track (PD-1066); a section
  // block is still CSS multi-column text, which has one `column-gap`, so it keeps the uniform or mean gap.
  function applyGridDims(el, widths, gapsTwips, gapTwips, root = false) {
    el.dataset.eoColColumns = String(widths.length);
    widths.forEach((w, i) => el.style.setProperty("--col-w" + (i + 1), w + "fr"));
    if (root) {
      const parts = [];
      widths.forEach((w, i) => {
        parts.push(w + "fr");
        if (i < widths.length - 1) parts.push(gapTrackPx(gapsTwips[i], gapTwips));
      });
      const tracks = parts.join(" ");
      el.style.setProperty("--col-cols", tracks);
      el.style.gridTemplateColumns = tracks;
      el.style.columnGap = "0px";
      placeGridChildren(el, widths.length);
      watchGridChildren(el);
      return;
    }
    const tracks = widths.map((w) => w + "fr").join(" ");
    el.style.setProperty("--col-cols", tracks);
    el.style.gridTemplateColumns = tracks;
    const uniform = gapsTwips.every((g) => Math.abs(g - gapsTwips[0]) < 0.05);
    const gap = uniform ? gapsTwips[0] : Math.round(gapsTwips.reduce((a, b) => a + b, 0) / gapsTwips.length);
    el.style.columnGap = Math.round((gap || gapTwips) / TWIPS_PER_PX) + "px";
  }

  function clearSectionColumns(el) {
    if (!el) return;
    clearSectionGrid(el);
    el.style.columnCount = "";
    el.style.columnGap = "";
    el.style.columnRule = "";
  }

  function syncSectionBlock(el) {
    const m = SECTION_COLS_RE.exec(String(el?.dataset?.eoCols || ""));
    clearSectionGrid(el);
    if (!m) {
      clearSectionColumns(el);
      return;
    }
    const count = Number.parseInt(m[1], 10);
    const gap = Number.parseInt(m[3], 10);
    if (count >= 2 && count <= 16) {
      el.style.columnCount = String(count);
      el.style.columnGap = Math.round(gap / TWIPS_PER_PX) + "px";
      const look = String(el.dataset?.eoColLook || el.dataset?.eoColsLook || "");
      el.style.columnRule = look.startsWith("1,") ? RULE : "";
      const dims = sectionDims(el, count);
      if (dims && count >= 2) applyGridDims(el, dims.widths, dims.gaps, gap);
    } else {
      clearSectionColumns(el);
    }
  }

  // Draws the document's columns (including asymmetric left/right narrow column visual widths, the individual widths and gaps of
  // three or more columns and per-section columns; PD-429, PD-558).
  function sync(editor) {
    if (!editor) return;
    const count = Number.parseInt(editor.style.columnCount || "1", 10) || 1;
    const { gap, sep, narrow, w1Mm, w2Mm, widthsMm, gapsMm } = columnsOf(editor);
    clearSectionGrid(editor, true);
    delete editor.dataset.eoColNarrow;
    if (count > 1) {
      const dims = count >= 3 && Array.isArray(widthsMm) && Array.isArray(gapsMm) && widthsMm.length === count && gapsMm.length === count;
      if (dims) {
        applyGridDims(editor, widthsMm, gapsMm.map(toTwips), gap, true);
        editor.style.columnRule = sep ? RULE : "";
      } else {
        editor.style.columnGap = Math.round(gap / TWIPS_PER_PX) + "px";
        editor.style.columnRule = sep ? RULE : "";
        if (count === 2 && (narrow === "first" || narrow === "last")) {
          editor.dataset.eoColNarrow = narrow;
          const a = Number.isFinite(w1Mm) && w1Mm > 0 ? w1Mm : narrow === "first" ? 50 : 100;
          const b = Number.isFinite(w2Mm) && w2Mm > 0 ? w2Mm : narrow === "first" ? 100 : 50;
          editor.style.setProperty("--col-w1", a + "fr");
          editor.style.setProperty("--col-w2", b + "fr");
        }
      }
    } else {
      editor.style.columnGap = "";
      editor.style.columnRule = "";
    }
    const docCfg = docColumnsConfig(editor);
    for (const el of editor.querySelectorAll("[data-eo-cols]")) {
      if (docCfg && blockMatchesDocColumns(el, docCfg)) clearSectionColumns(el);
      else syncSectionBlock(el);
    }
    syncSections(editor);
  }

  function topLevelBlocks(editor) {
    return Array.from(editor.children || []).filter((el) => {
      const ds = el.dataset || {};
      return !ds.eoHf && !ds.eoNotes && !ds.eoComments && el.tagName !== "FOOTER";
    });
  }

  // Finds top-level blocks in the section surrounding the active block (between `data-eo-section-break` markers).
  function sectionBlocksOf(editor, activeBlock) {
    const kids = flattenTopLevel(editor);
    if (kids.length === 0) return [];
    let idx = activeBlock ? kids.indexOf(activeBlock) : 0;
    if (idx < 0) idx = 0;
    let start = idx;
    while (start > 0 && !kids[start - 1].dataset?.eoSectionBreak) start -= 1;
    let end = idx;
    while (end < kids.length - 1 && !kids[end].dataset?.eoSectionBreak) end += 1;
    return kids.slice(start, end + 1);
  }

  // Finds the blocks from the active block forward in its section (`이 지점부터`): the block before starts a new continuous
  // section when it does not break one already.
  function pointBlocksOf(editor, activeBlock) {
    const kids = flattenTopLevel(editor);
    if (kids.length === 0) return { blocks: [], before: null };
    let idx = activeBlock ? kids.indexOf(activeBlock) : 0;
    if (idx < 0) idx = 0;
    let end = idx;
    while (end < kids.length - 1 && !kids[end].dataset?.eoSectionBreak) end += 1;
    return { blocks: kids.slice(idx, end + 1), before: idx > 0 ? kids[idx - 1] : null };
  }

  function cleanColumnDims(count, widthsMm, gapsMm) {
    if (count < 3 || !Array.isArray(widthsMm) || !Array.isArray(gapsMm) || widthsMm.length !== count || gapsMm.length !== count) return null;
    const widths = widthsMm.map(Number);
    const gaps = gapsMm.map(Number);
    if (!widths.every((w) => Number.isFinite(w) && w >= MIN_WIDTH_MM && w <= MAX_WIDTH_MM)) return null;
    if (!gaps.every((g) => Number.isFinite(g) && g >= 0 && toTwips(g) <= MAX_GAP_TWIPS)) return null;
    return { widthsMm: widths.map(roundMm), gapsMm: gaps.map(roundMm) };
  }

  function setColumns(env, { count, gap, sep, narrow, w1Mm, w2Mm, widthsMm, gapsMm, applyTo = "whole", startNewColumn = false, activeBlock = null }) {
    const root = env.editor;
    const dims = cleanColumnDims(count, widthsMm, gapsMm);
    if (widthsMm !== undefined || gapsMm !== undefined) {
      if (!dims) return false;
    }
    const effectiveGap = dims ? toTwips(dims.gapsMm[0]) : gap;
    if (applyTo === "section" || applyTo === "point") {
      const range = env.runs.currentRange?.();
      const liveActive = range && host.__CONSORSOFFICE_DOC_RUNS__?.blocksInRange?.(root, range)?.[0];
      const active = liveActive || (activeBlock && root.contains?.(activeBlock) ? activeBlock : null);
      let blocks;
      let before = null;
      if (applyTo === "point") {
        const picked = pointBlocksOf(root, active);
        blocks = picked.blocks;
        before = picked.before;
      } else {
        blocks = sectionBlocksOf(root, active);
      }
      if (blocks.length === 0) return false;
      const secNarrow = count === 2 && (narrow === "first" || narrow === "last") ? narrow : "none";
      const twoCustom = count === 2 && secNarrow !== "none"
        && Number.isFinite(w1Mm) && w1Mm >= MIN_WIDTH_MM && w1Mm <= MAX_WIDTH_MM
        && Number.isFinite(w2Mm) && w2Mm >= MIN_WIDTH_MM && w2Mm <= MAX_WIDTH_MM;
      const eqBit = dims ? 0 : secNarrow === "none" ? 1 : 0;
      const colsAttr = `${count},${eqBit},${effectiveGap}`;
      const lookAttr = sep || secNarrow !== "none" ? `${sep ? 1 : 0},${secNarrow}` : "";
      const widthsAttr = dims
        ? dims.widthsMm.map(toTwips).join(",")
        : twoCustom ? `${toTwips(roundMm(w1Mm))},${toTwips(roundMm(w2Mm))}` : "";
      const gapsAttr = dims
        ? dims.gapsMm.map(toTwips).join(",")
        : twoCustom ? `${effectiveGap},0` : "";
      env.runs.withUndo(() => {
        if (before && !before.dataset.eoSectionBreak) before.dataset.eoSectionBreak = "continuous";
        if (applyTo === "point" && startNewColumn) blocks[0].dataset.eoColBreak = "1";
        for (const el of blocks) {
          if (count > 1) {
            el.dataset.eoCols = colsAttr;
            if (lookAttr) el.dataset.eoColLook = lookAttr;
            else delete el.dataset.eoColLook;
            if (widthsAttr) {
              el.dataset.eoColWidths = widthsAttr;
              el.dataset.eoColGaps = gapsAttr;
            } else {
              delete el.dataset.eoColWidths;
              delete el.dataset.eoColGaps;
            }
          } else {
            delete el.dataset.eoCols;
            delete el.dataset.eoColLook;
            delete el.dataset.eoColWidths;
            delete el.dataset.eoColGaps;
          }
          syncSectionBlock(el);
        }
        syncSections(root);
        return { changed: true };
      });
      return true;
    }
    const settings = meta().readWordMeta(root.dataset.eoWordMeta);
    const cols = {
      gap: effectiveGap,
      sep,
      narrow: count === 2 ? narrow : "none",
      ...(count === 2 && narrow !== "none" && w1Mm > 0 && w2Mm > 0 ? { w1Mm, w2Mm } : {}),
      ...(dims ? { widthsMm: dims.widthsMm, gapsMm: dims.gapsMm } : {}),
    };
    const now = columnsOf(root);
    const same = Number.parseInt(root.style.columnCount || "1", 10) === count && now.gap === cols.gap && now.sep === cols.sep && now.narrow === cols.narrow && now.w1Mm === cols.w1Mm && now.w2Mm === cols.w2Mm && sameList(now.widthsMm, cols.widthsMm) && sameList(now.gapsMm, cols.gapsMm);
    if (same && !root.querySelector("[data-eo-cols]")) return false;
    env.runs.withUndo(() => {
      settings.columns = cols;
      const packed = meta().packWordMeta(settings);
      if (packed) root.dataset.eoWordMeta = packed;
      else delete root.dataset.eoWordMeta;
      root.style.columnCount = count > 1 ? String(count) : "";
      // The columns the file gave to single paragraphs give way to the document's.
      for (const el of root.querySelectorAll("[data-eo-cols], [data-eo-cols-look], [data-eo-col-look]")) {
        delete el.dataset.eoCols;
        delete el.dataset.eoColLook;
        delete el.dataset.eoColsLook;
        delete el.dataset.eoColWidths;
        delete el.dataset.eoColGaps;
        syncSectionBlock(el);
      }
      sync(root);
      return { changed: true };
    });
    return true;
  }

  // The rows of the 너비 및 간격 table (`PD-558`); all twelve exist so a count change fills only what it shows.
  const DIM_MAX_ROWS = MAX_COLUMNS;
  const DIM_MIN_SPACING_MM = 0;
  const DIM_MAX_SPACING_MM = Math.floor((MAX_GAP_TWIPS / TWIPS_PER_MM) * 10) / 10;

  function dimRows(doc) {
    const body = doc.getElementById("doc-col-dims-body");
    if (!body) return [];
    for (let i = body.children.length + 1; i <= DIM_MAX_ROWS; i += 1) {
      const tr = doc.createElement("tr");
      tr.dataset.eoColRow = String(i);
      const no = doc.createElement("td");
      no.className = "doc-col-dim-index";
      no.textContent = String(i);
      const wCell = doc.createElement("td");
      const wWrap = doc.createElement("div");
      wWrap.className = "doc-col-dim-cell";
      const w = doc.createElement("input");
      w.id = "doc-col-width-" + i;
      w.className = "dialog-input";
      w.type = "number";
      w.setAttribute("min", String(MIN_WIDTH_MM));
      w.setAttribute("max", String(MAX_WIDTH_MM));
      w.setAttribute("step", "0.5");
      w.setAttribute("aria-label", i + "열 너비");
      const wUnit = doc.createElement("span");
      wUnit.className = "dialog-unit";
      wUnit.textContent = "mm";
      wWrap.appendChild(w);
      wWrap.appendChild(wUnit);
      wCell.appendChild(wWrap);
      const gCell = doc.createElement("td");
      const gWrap = doc.createElement("div");
      gWrap.className = "doc-col-dim-cell";
      const g = doc.createElement("input");
      g.id = "doc-col-spacing-" + i;
      g.className = "dialog-input";
      g.type = "number";
      g.setAttribute("min", String(DIM_MIN_SPACING_MM));
      g.setAttribute("max", String(DIM_MAX_SPACING_MM));
      g.setAttribute("step", "0.1");
      g.setAttribute("aria-label", i + "열 간격");
      const gUnit = doc.createElement("span");
      gUnit.className = "dialog-unit";
      gUnit.textContent = "mm";
      gWrap.appendChild(g);
      gWrap.appendChild(gUnit);
      gCell.appendChild(gWrap);
      tr.appendChild(no);
      tr.appendChild(wCell);
      tr.appendChild(gCell);
      body.appendChild(tr);
      const stepper = host.__CONSORSOFFICE_NUMBER_STEPPER__;
      stepper?.enhanceNumberField?.(doc, w);
      stepper?.enhanceNumberField?.(doc, g);
    }
    return Array.from(body.children);
  }

  function defaultWidthMm(count, gapMm) {
    const width = (A4_TEXT_WIDTH_MM - (count - 1) * gapMm) / count;
    return roundMm(Math.max(MIN_WIDTH_MM, Math.min(MAX_WIDTH_MM, width)));
  }

  function fillDimTable(kit, doc, count, columns) {
    const { gap, widthsMm, gapsMm } = columns;
    const gapMm = mmOfTwips(gap);
    const custom = Array.isArray(widthsMm) && Array.isArray(gapsMm) && widthsMm.length === count && gapsMm.length === count;
    const table = doc.getElementById("doc-col-dims-table");
    if (table) {
      table.dataset.custom = custom ? "1" : "0";
      table.dataset.prevCount = String(count);
    }
    const equalWidth = defaultWidthMm(count, gapMm);
    for (const tr of dimRows(doc)) {
      const i = Number.parseInt(tr.dataset.eoColRow || "0", 10);
      const wInput = doc.getElementById("doc-col-width-" + i);
      const gInput = doc.getElementById("doc-col-spacing-" + i);
      if (!wInput || !gInput) continue;
      const width = custom && i <= count ? widthsMm[i - 1] : equalWidth;
      const spacing = custom && i <= count ? gapsMm[i - 1] : gapMm;
      wInput.value = String(width);
      gInput.value = String(spacing);
      wInput.dataset.baseWidth = String(width);
      gInput.dataset.baseGap = String(spacing);
    }
  }

  function showDims(doc, count) {
    const fieldset = doc.getElementById("doc-col-dims");
    const show = count >= 3;
    if (fieldset) fieldset.hidden = !show;
    const gapRow = doc.getElementById("doc-col-gap-row");
    if (gapRow) gapRow.hidden = show;
    const widthsRow = doc.getElementById("doc-col-widths-row");
    if (widthsRow) widthsRow.hidden = show;
    const narrowRow = doc.getElementById("doc-col-narrow-row");
    if (narrowRow) narrowRow.hidden = show;
    const body = doc.getElementById("doc-col-dims-body");
    if (!body) return;
    for (const tr of Array.from(body.children)) {
      const i = Number.parseInt(tr.dataset.eoColRow || "0", 10);
      tr.hidden = i > count;
    }
  }

  // A count change keeps edited rows and gives untouched or newly revealed rows the equal width of the new count.
  function resyncDimWidths(kit, doc, count) {
    const table = doc.getElementById("doc-col-dims-table");
    if (!table) return;
    const prevCount = Number.parseInt(table.dataset.prevCount || "0", 10) || 0;
    table.dataset.prevCount = String(count);
    const gapMm = parseNum(kit.val("doc-col-gap"));
    if (!Number.isFinite(gapMm) || gapMm < 0 || toTwips(gapMm) > MAX_GAP_TWIPS) return;
    const equalWidth = defaultWidthMm(count, gapMm);
    const isCustom = table.dataset.custom === "1";
    for (let i = 1; i <= count; i += 1) {
      if (isCustom && i <= prevCount) continue;
      const input = doc.getElementById("doc-col-width-" + i);
      if (!input) continue;
      const base = Number(input.dataset.baseWidth);
      if (Math.abs(Number(input.value) - base) <= 1e-6) {
        input.value = String(equalWidth);
        input.dataset.baseWidth = String(equalWidth);
      }
      if (isCustom && i > prevCount) {
        const gInput = doc.getElementById("doc-col-spacing-" + i);
        if (gInput && Math.abs(Number(gInput.value) - Number(gInput.dataset.baseGap)) <= 1e-6) {
          gInput.value = String(roundMm(gapMm));
          gInput.dataset.baseGap = String(roundMm(gapMm));
        }
      }
    }
  }

  // Visible 너비와 간격 table (`PD-995`): always shows at least 3 rows (matching the reference columns dialog),
  // expands with vertical scroll up to 12 columns, honors 단 너비 동일, and syncs through to the layout fields.
  const WS_MIN_VISIBLE_ROWS = 3;

  function setUnitVisible(input, visible) {
    const box = input?.closest?.(".eo-stepper") || input?.parentNode;
    const unit = box?.querySelector?.(".dialog-unit");
    if (unit) unit.hidden = !visible;
  }

  function wsRows(doc) {
    const body = doc.getElementById("doc-col-ws-body");
    if (!body) return [];
    for (let i = body.children.length + 1; i <= DIM_MAX_ROWS; i += 1) {
      const tr = doc.createElement("tr");
      tr.dataset.eoWsRow = String(i);
      const noTd = doc.createElement("td");
      const noBox = doc.createElement("span");
      noBox.id = "doc-col-ws-num-" + i;
      noBox.className = "doc-col-ws-num-box";
      noBox.textContent = i + ":";
      noTd.appendChild(noBox);

      const wTd = doc.createElement("td");
      const wWrap = doc.createElement("div");
      wWrap.className = "doc-col-ws-cell";
      const w = doc.createElement("input");
      w.id = "doc-col-ws-width-" + i;
      w.className = "dialog-input";
      w.type = "number";
      w.dataset.eoWsKind = "width";
      w.dataset.eoWsIndex = String(i);
      w.setAttribute("min", String(MIN_WIDTH_MM));
      w.setAttribute("max", String(MAX_WIDTH_MM));
      w.setAttribute("step", "0.5");
      w.setAttribute("aria-label", i + "단 너비");
      if (i === 1) w.setAttribute("data-accesskey", "c");
      const wUnit = doc.createElement("span");
      wUnit.className = "dialog-unit";
      wUnit.textContent = "mm";
      wWrap.appendChild(w);
      wWrap.appendChild(wUnit);
      wTd.appendChild(wWrap);

      const gTd = doc.createElement("td");
      const gWrap = doc.createElement("div");
      gWrap.className = "doc-col-ws-cell";
      const g = doc.createElement("input");
      g.id = "doc-col-ws-spacing-" + i;
      g.className = "dialog-input";
      g.type = "number";
      g.dataset.eoWsKind = "spacing";
      g.dataset.eoWsIndex = String(i);
      g.setAttribute("min", String(DIM_MIN_SPACING_MM));
      g.setAttribute("max", String(DIM_MAX_SPACING_MM));
      g.setAttribute("step", "0.1");
      g.setAttribute("aria-label", i + "단 간격");
      if (i === 1) g.setAttribute("data-accesskey", "s");
      const gUnit = doc.createElement("span");
      gUnit.className = "dialog-unit";
      gUnit.textContent = "mm";
      gWrap.appendChild(g);
      gWrap.appendChild(gUnit);
      gTd.appendChild(gWrap);

      tr.appendChild(noTd);
      tr.appendChild(wTd);
      tr.appendChild(gTd);
      body.appendChild(tr);
      const stepper = host.__CONSORSOFFICE_NUMBER_STEPPER__;
      stepper?.enhanceNumberField?.(doc, w);
      stepper?.enhanceNumberField?.(doc, g);
    }
    return Array.from(body.children);
  }

  function syncWsTable(doc, { count, equalWidth, gapMm, w1Mm, w2Mm, widthsMm, gapsMm }) {
    const safeCount = Math.max(1, Math.min(MAX_COLUMNS, count));
    const equalCheck = doc.getElementById("doc-col-equal-width");
    const effectiveEqual = safeCount <= 1 ? true : Boolean(equalWidth);
    if (equalCheck) {
      equalCheck.checked = effectiveEqual;
      equalCheck.disabled = safeCount <= 1;
    }
    const safeGap = Number.isFinite(gapMm) && gapMm >= 0 ? roundMm(gapMm) : mmOfTwips(DEFAULT_GAP);
    const equalW = defaultWidthMm(safeCount, safeGap);
    const widths = [];
    const gaps = [];
    if (safeCount === 1) {
      widths.push(roundMm(A4_TEXT_WIDTH_MM));
    } else if (effectiveEqual) {
      for (let i = 0; i < safeCount; i += 1) widths.push(equalW);
      for (let i = 0; i < safeCount - 1; i += 1) gaps.push(safeGap);
    } else if (safeCount === 2) {
      widths.push(roundMm(Number.isFinite(w1Mm) && w1Mm > 0 ? w1Mm : equalW));
      widths.push(roundMm(Number.isFinite(w2Mm) && w2Mm > 0 ? w2Mm : equalW));
      gaps.push(safeGap);
    } else {
      const hasCustom = Array.isArray(widthsMm) && widthsMm.length === safeCount && Array.isArray(gapsMm) && gapsMm.length >= safeCount - 1;
      for (let i = 0; i < safeCount; i += 1) widths.push(roundMm(hasCustom ? widthsMm[i] : equalW));
      for (let i = 0; i < safeCount - 1; i += 1) gaps.push(roundMm(hasCustom ? gapsMm[i] : safeGap));
    }
    const visibleRows = Math.max(WS_MIN_VISIBLE_ROWS, safeCount);
    for (const tr of wsRows(doc)) {
      const i = Number.parseInt(tr.dataset.eoWsRow || "0", 10);
      tr.hidden = i > visibleRows;
      const active = i <= safeCount;
      const locked = active && (safeCount === 1 || (effectiveEqual && i > 1));
      tr.classList.toggle("doc-col-ws-inactive", !active);
      tr.classList.toggle("doc-col-ws-locked", locked);
      const numBox = doc.getElementById("doc-col-ws-num-" + i);
      const wInput = doc.getElementById("doc-col-ws-width-" + i);
      const gInput = doc.getElementById("doc-col-ws-spacing-" + i);
      if (numBox) numBox.textContent = active ? i + ":" : "";
      if (wInput) {
        if (active) {
          wInput.value = String(widths[i - 1]);
          wInput.disabled = locked;
          setUnitVisible(wInput, true);
        } else {
          wInput.value = "";
          wInput.disabled = true;
          setUnitVisible(wInput, false);
        }
      }
      if (gInput) {
        if (active && i < safeCount) {
          gInput.value = String(gaps[i - 1]);
          gInput.disabled = effectiveEqual && i > 1;
          setUnitVisible(gInput, true);
        } else {
          gInput.value = "";
          gInput.disabled = true;
          setUnitVisible(gInput, false);
        }
      }
    }
  }

  function syncStartNewColumn(doc) {
    const applyTo = doc.getElementById("doc-col-apply-to")?.value || "whole";
    const startNew = doc.getElementById("doc-col-start-new");
    if (!startNew) return;
    const allow = applyTo === "point";
    startNew.disabled = !allow;
    if (!allow) startNew.checked = false;
  }

  function previewFractions(doc, count, narrow) {
    const widths = [];
    for (let i = 1; i <= count; i += 1) {
      const raw = Number(doc.getElementById("doc-col-ws-width-" + i)?.value);
      if (Number.isFinite(raw) && raw > 0) widths.push(raw);
    }
    if (widths.length === count) return widths;
    if (count === 2 && narrow === "first") return [1, 2];
    if (count === 2 && narrow === "last") return [2, 1];
    return Array(count).fill(1);
  }

  // 단 dialog controls (PD-601, PD-995): five neutral-line preset cards, columns stepper, line-between check,
  // width-and-spacing table + equal-width check, live preview, apply-to combo + start-new-column check.
  const PRESET_CHOICES = Object.freeze({
    one: { count: 1, narrow: "none", equal: true },
    two: { count: 2, narrow: "none", equal: true },
    three: { count: 3, narrow: "none", equal: true },
    left: { count: 2, narrow: "first", equal: false },
    right: { count: 2, narrow: "last", equal: false },
  });

  function presetChoiceOf(count, narrow) {
    if (count === 1) return "one";
    if (count === 2) return narrow === "first" ? "left" : narrow === "last" ? "right" : "two";
    if (count === 3 && narrow === "none") return "three";
    return "";
  }

  function syncPresetCards(doc, count, narrow) {
    const active = presetChoiceOf(count, narrow);
    for (const input of doc.querySelectorAll('input[name="doc-col-preset"]')) {
      input.checked = input.value === active;
      input.closest(".icon-radio-card")?.classList.toggle("selected", input.checked);
    }
  }

  function columnOrientation(editor) {
    const core = host.__CONSORSOFFICE_DOC_PAGE_SETUP_CORE__;
    const setup = core?.parse?.(editor?.dataset?.eoPage);
    return setup && setup.width > setup.height ? "landscape" : "portrait";
  }

  function syncOrientationChoice(doc, editor) {
    const value = columnOrientation(editor);
    for (const input of doc.querySelectorAll('input[name="doc-col-orient"]')) input.checked = input.value === value;
    return value;
  }

  function paintColumnPreview(doc) {
    const page = doc.getElementById("doc-col-pv-page");
    const shadow = doc.getElementById("doc-col-pv-shadow");
    const group = doc.getElementById("doc-col-pv-cols");
    if (!page || !group) return;
    const count = Math.max(1, Math.min(MAX_COLUMNS, Math.round(Number(doc.getElementById("doc-col-count")?.value)) || 1));
    const narrow = count === 2 ? (doc.getElementById("doc-col-narrow")?.value ?? "none") : "none";
    const sep = Boolean(doc.getElementById("doc-col-sep")?.checked);
    const applyTo = doc.getElementById("doc-col-apply-to")?.value || "whole";
    const left = 14;
    const top = 6;
    const width = 82;
    const height = 118;
    const setRect = (el, x, y, w, h) => {
      if (!el) return;
      el.setAttribute("x", String(x));
      el.setAttribute("y", String(y));
      el.setAttribute("width", String(w));
      el.setAttribute("height", String(h));
    };
    setRect(page, left, top, width, height);
    setRect(shadow, left + 2, top + 2, width, height);
    group.replaceChildren();
    const ns = "http://www.w3.org/2000/svg";
    const addLine = (x1, y1, x2, y2, cls = "doc-col-pv-line") => {
      const el = doc.createElementNS(ns, "line");
      el.setAttribute("x1", String(Math.round(x1 * 10) / 10));
      el.setAttribute("y1", String(Math.round(y1 * 10) / 10));
      el.setAttribute("x2", String(Math.round(x2 * 10) / 10));
      el.setAttribute("y2", String(Math.round(y2 * 10) / 10));
      el.setAttribute("class", cls);
      group.appendChild(el);
    };
    const marginX = 9;
    const innerLeft = left + marginX;
    const innerWidth = width - marginX * 2;
    const colGap = count > 1 ? Math.min(5, Math.max(2.5, innerWidth / (count * 5))) : 0;
    const fractions = previewFractions(doc, count, narrow);
    const total = fractions.reduce((a, b) => a + b, 0);
    const availWidth = Math.max(8, innerWidth - colGap * (count - 1));

    const drawSingleRows = (yStart, rows, cls) => {
      for (let r = 0; r < rows; r += 1) {
        const y = yStart + r * 3.5;
        addLine(innerLeft, y, innerLeft + innerWidth, y, cls);
      }
    };
    const drawColumnRows = (yStart, rows) => {
      const yEnd = yStart + (rows - 1) * 3.5;
      let x = innerLeft;
      for (let i = 0; i < count; i += 1) {
        const w = (availWidth * fractions[i]) / total;
        if (i > 0 && sep) addLine(x - colGap / 2, yStart - 1, x - colGap / 2, yEnd + 1, "doc-col-pv-rule");
        for (let r = 0; r < rows; r += 1) {
          const y = yStart + r * 3.5;
          addLine(x, y, x + w, y, "doc-col-pv-line");
        }
        x += w + colGap;
      }
    };

    if (applyTo === "section") {
      drawSingleRows(top + 11, 5, "doc-col-pv-line-muted");
      drawColumnRows(top + 33, 14);
      drawSingleRows(top + 88, 5, "doc-col-pv-line-muted");
    } else if (applyTo === "point") {
      drawSingleRows(top + 11, 6, "doc-col-pv-line-muted");
      drawColumnRows(top + 38, 19);
    } else {
      drawColumnRows(top + 12, 26);
    }
  }

  function setPageOrientation(env, landscape) {
    if (columnOrientation(env.editor) === (landscape ? "landscape" : "portrait")) return;
    const item = env.document.querySelector('.md-item[data-kinds~="DOC"][data-studio-menu-cmd="layout-orientation"]');
    item?.click();
  }

  const HELP_NOTE = "단 설정 도움말: 미리 설정·개수(1~12)·너비/간격(mm)·적용 대상";
  let openedActiveBlock = null;

  function clearHelpState(doc) {
    doc.getElementById("btn-doc-col-help")?.setAttribute("aria-pressed", "false");
  }

  function activeBlockOf(env) {
    const root = env.editor;
    const range = env.runs?.currentRange?.();
    return (range && host.__CONSORSOFFICE_DOC_RUNS__?.blocksInRange?.(root, range)?.[0]) || null;
  }

  function activeSectionColumns(env, activeOverride = null) {
    const active = activeOverride || activeBlockOf(env);
    if (!active) return null;
    const block = active.dataset?.eoCols
      ? active
      : (isSectionWrap(active) ? Array.from(active.children || []).find((c) => c.dataset?.eoCols) : active.closest?.("[data-eo-cols]"));
    if (!block?.dataset?.eoCols) return null;
    if (blockMatchesDocColumns(block, docColumnsConfig(env.editor))) return null;
    const m = SECTION_COLS_RE.exec(String(block.dataset.eoCols));
    if (!m) return null;
    const count = Math.max(1, Math.min(MAX_COLUMNS, Number.parseInt(m[1], 10) || 1));
    const gap = Number.parseInt(m[3], 10);
    const look = String(block.dataset.eoColLook || block.dataset.eoColsLook || "");
    const lookParts = look.split(",");
    const sep = lookParts[0] === "1";
    const dims = count >= 2 ? sectionDims(block, count) : null;
    const w1Mm = count === 2 && dims ? mmOfTwips(dims.widths[0]) : undefined;
    const w2Mm = count === 2 && dims ? mmOfTwips(dims.widths[1]) : undefined;
    const narrow = count === 2
      ? (lookParts[1] === "first" || lookParts[1] === "last" ? lookParts[1] : narrowOf(w1Mm, w2Mm))
      : "none";
    const widthsMm = count >= 3 && dims ? dims.widths.map(mmOfTwips) : undefined;
    const gapsMm = count >= 3 && dims ? dims.gaps.map(mmOfTwips) : undefined;
    return { count, columns: { gap: Number.isFinite(gap) ? gap : DEFAULT_GAP, sep, narrow, w1Mm, w2Mm, widthsMm, gapsMm } };
  }

  function openDialog(env, kit) {
    const root = env.editor;
    openedActiveBlock = activeBlockOf(env);
    const sectionState = activeSectionColumns(env, openedActiveBlock);
    const count = sectionState ? sectionState.count : Math.max(1, Number.parseInt(root.style.columnCount || "1", 10) || 1);
    const columns = sectionState ? sectionState.columns : columnsOf(root);
    const { gap, sep, narrow, w1Mm, w2Mm, widthsMm, gapsMm } = columns;
    const gapMm = mmOfTwips(gap);
    const resolvedW1 = w1Mm || (narrow === "first" ? 50 : narrow === "last" ? 100 : defaultWidthMm(2, gapMm));
    const resolvedW2 = w2Mm || (narrow === "first" ? 100 : narrow === "last" ? 50 : defaultWidthMm(2, gapMm));
    kit.setVal("doc-col-count", String(count));
    kit.setChecked("doc-col-sep", sep);
    kit.setVal("doc-col-gap", (gap / TWIPS_PER_MM).toFixed(1));
    kit.setSelect("doc-col-narrow", narrow);
    kit.setVal("doc-col-w1", String(w1Mm || (narrow === "first" ? 50 : narrow === "last" ? 100 : 75)));
    kit.setVal("doc-col-w2", String(w2Mm || (narrow === "first" ? 100 : narrow === "last" ? 50 : 75)));
    fillDimTable(kit, env.document, count, columns);
    showDims(env.document, count);
    const hasCustomWidths = Array.isArray(widthsMm) && widthsMm.length === count && widthsMm.some((w) => Math.abs(w - widthsMm[0]) > 0.05);
    const hasCustomGaps = Array.isArray(gapsMm) && gapsMm.length >= count - 1 && gapsMm.slice(0, count - 1).some((g) => Math.abs(g - gapsMm[0]) > 0.05);
    const equalWidth = count <= 1 ? true : count === 2 ? narrow === "none" : !(hasCustomWidths || hasCustomGaps);
    const wsTable = env.document.getElementById("doc-col-ws-table");
    if (wsTable) wsTable.dataset.wsEdited = "0";
    syncWsTable(env.document, { count, equalWidth, gapMm, w1Mm: resolvedW1, w2Mm: resolvedW2, widthsMm, gapsMm });
    kit.setSelect("doc-col-apply-to", sectionState ? "section" : "whole");
    kit.setChecked("doc-col-start-new", false);
    syncStartNewColumn(env.document);
    syncPresetCards(env.document, count, narrow);
    syncOrientationChoice(env.document, root);
    paintColumnPreview(env.document);
    clearHelpState(env.document);
    kit.note("doc-col-status", "");
    kit.openDialog("doc-columns-dialog");
  }

  function applyDialog(env, kit) {
    const doc = env.document;
    const count = Math.round(parseNum(kit.val("doc-col-count")));
    const gapMm = parseNum(kit.val("doc-col-gap"));
    const gap = Math.round(gapMm * TWIPS_PER_MM);
    if (!(count >= 1 && count <= MAX_COLUMNS)) return kit.note("doc-col-status", "단 개수는 1에서 " + MAX_COLUMNS + " 사이여야 합니다");
    if (!(gap >= 0 && gap <= MAX_GAP_TWIPS)) return kit.note("doc-col-status", "간격은 0에서 " + (MAX_GAP_TWIPS / TWIPS_PER_MM).toFixed(0) + "mm 사이여야 합니다");
    const wsTable = doc.getElementById("doc-col-ws-table");
    if (wsTable?.dataset?.wsEdited === "1" && count >= 2) {
      const equal = Boolean(doc.getElementById("doc-col-equal-width")?.checked);
      const checkCount = equal ? 1 : count;
      for (let i = 1; i <= checkCount; i += 1) {
        const w = parseNum(doc.getElementById("doc-col-ws-width-" + i)?.value);
        if (!(w >= MIN_WIDTH_MM && w <= MAX_WIDTH_MM)) return kit.note("doc-col-status", "단 너비는 10에서 400mm 사이여야 합니다");
      }
      const gapCount = equal ? 1 : count - 1;
      for (let i = 1; i <= gapCount; i += 1) {
        const g = parseNum(doc.getElementById("doc-col-ws-spacing-" + i)?.value);
        if (!(g >= 0 && toTwips(g) <= MAX_GAP_TWIPS)) return kit.note("doc-col-status", "간격은 0에서 " + (MAX_GAP_TWIPS / TWIPS_PER_MM).toFixed(0) + "mm 사이여야 합니다");
      }
    }
    const narrow = count === 2 ? kit.val("doc-col-narrow") : "none";
    const w1Mm = parseNum(kit.val("doc-col-w1"));
    const w2Mm = parseNum(kit.val("doc-col-w2"));
    if (count === 2 && narrow !== "none" && (!(w1Mm >= MIN_WIDTH_MM && w1Mm <= MAX_WIDTH_MM) || !(w2Mm >= MIN_WIDTH_MM && w2Mm <= MAX_WIDTH_MM))) {
      return kit.note("doc-col-status", "단 너비는 10에서 400mm 사이여야 합니다");
    }
    let widthsMm;
    let gapsMm;
    if (count >= 3) {
      const table = doc.getElementById("doc-col-dims-table");
      const customMeta = table?.dataset?.custom === "1";
      let custom = customMeta;
      const widths = [];
      const gaps = [];
      for (let i = 1; i <= count; i += 1) {
        const wInput = doc.getElementById("doc-col-width-" + i);
        const gInput = doc.getElementById("doc-col-spacing-" + i);
        const w = parseNum(wInput?.value);
        const g = parseNum(gInput?.value);
        if (!(w >= MIN_WIDTH_MM && w <= MAX_WIDTH_MM)) return kit.note("doc-col-status", "단 너비는 10에서 400mm 사이여야 합니다");
        if (!(g >= 0 && toTwips(g) <= MAX_GAP_TWIPS)) return kit.note("doc-col-status", "간격은 0에서 " + (MAX_GAP_TWIPS / TWIPS_PER_MM).toFixed(0) + "mm 사이여야 합니다");
        if (Math.abs(w - Number(wInput?.dataset?.baseWidth)) > 1e-6 || Math.abs(g - Number(gInput?.dataset?.baseGap)) > 1e-6) custom = true;
        widths.push(roundMm(w));
        gaps.push(roundMm(g));
      }
      if (custom) {
        widthsMm = widths;
        gapsMm = gaps;
      }
    }
    const applyValue = kit.val("doc-col-apply-to");
    const applyTo = applyValue === "point" ? "point" : applyValue === "section" ? "section" : "whole";
    const startNewColumn = applyTo === "point" && kit.checked("doc-col-start-new");
    const landscape = doc.getElementById("doc-col-orient-landscape")?.checked === true;
    const activeBlock = openedActiveBlock;
    openedActiveBlock = null;
    setColumns(env, { count, gap, sep: kit.checked("doc-col-sep"), narrow, w1Mm, w2Mm, widthsMm, gapsMm, applyTo, startNewColumn, activeBlock });
    setPageOrientation(env, landscape);
    kit.closeDialog("doc-columns-dialog");
    feedback(env, count > 1 ? "단 " + count + "개 적용 완료" : "한 단으로 되돌렸습니다");
  }

  // 단 나누기: the paragraph at the caret starts in the next column.
  function columnBreak(env) {
    const range = env.runs.currentRange();
    const block = range && host.__CONSORSOFFICE_DOC_RUNS__.blocksInRange(env.editor, range)[0];
    if (!block || block.parentNode !== env.editor) return feedback(env, "단 나누기를 넣을 문단 안에 커서를 놓으세요");
    const on = block.dataset.eoColBreak !== "1";
    env.runs.withUndo(() => {
      if (on) block.dataset.eoColBreak = "1";
      else delete block.dataset.eoColBreak;
      return { changed: true };
    });
    feedback(env, on ? "단 나누기 삽입 완료" : "단 나누기를 지웠습니다");
  }

  function install(env0) {
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(env0.document);
    let env = env0;
    const doc = env0.document;
    const toggleHelp = () => {
      const btn = doc.getElementById("btn-doc-col-help");
      const dlg = doc.getElementById("doc-columns-dialog");
      const active = btn?.getAttribute("aria-pressed") === "true";
      if (active) {
        clearHelpState(doc);
        kit.note("doc-col-status", "");
        return;
      }
      btn?.setAttribute("aria-pressed", "true");
      kit.note("doc-col-status", HELP_NOTE);
      if (dlg) {
        const EventCtor = doc.defaultView?.CustomEvent || host.CustomEvent;
        const ev = typeof EventCtor === "function"
          ? new EventCtor("eo-dialog-help", { bubbles: true, detail: { dialogId: "doc-columns-dialog", topic: "columns" } })
          : { type: "eo-dialog-help", bubbles: true, detail: { dialogId: "doc-columns-dialog", topic: "columns" } };
        dlg.dispatchEvent(ev);
      }
    };
    doc.getElementById("btn-doc-col-help")?.addEventListener("click", toggleHelp);
    doc.getElementById("doc-columns-dialog")?.addEventListener("close", () => {
      if (doc.getElementById("doc-columns-dialog")?.open) return;
      openedActiveBlock = null;
      clearHelpState(doc);
    });
    doc.getElementById("doc-columns-dialog")?.addEventListener("keydown", (ev) => {
      if (ev.key === "F1" && !ev.ctrlKey && !ev.metaKey && !ev.altKey && !ev.shiftKey) {
        ev.preventDefault?.();
        toggleHelp();
      }
    });
    doc.getElementById("btn-doc-col-ok")?.addEventListener("click", () => {
      clearHelpState(doc);
      applyDialog(env, kit);
    });
    const syncVisible = () => {
      const count = Math.max(1, Math.round(Number(kit.val("doc-col-count"))) || 1);
      const narrow = count === 2 ? kit.val("doc-col-narrow") || "none" : "none";
      syncPresetCards(doc, count, narrow);
      paintColumnPreview(doc);
    };
    const refreshWsFromLegacy = (equalOverride) => {
      const count = Math.max(1, Math.min(MAX_COLUMNS, Math.round(parseNum(kit.val("doc-col-count"))) || 1));
      const rawGap = parseNum(kit.val("doc-col-gap"));
      const gapMm = Number.isFinite(rawGap) && rawGap >= 0 ? rawGap : mmOfTwips(DEFAULT_GAP);
      const equalCheck = doc.getElementById("doc-col-equal-width");
      const equalWidth = count <= 1 ? true : equalOverride !== undefined ? equalOverride : Boolean(equalCheck?.checked);
      const w1Mm = parseNum(kit.val("doc-col-w1"));
      const w2Mm = parseNum(kit.val("doc-col-w2"));
      if (count === 2) kit.setSelect("doc-col-narrow", equalWidth ? "none" : narrowOf(w1Mm, w2Mm));
      const widthsMm = [];
      const gapsMm = [];
      if (count >= 3 && !equalWidth) {
        for (let i = 1; i <= count; i += 1) {
          const wi = parseNum(doc.getElementById("doc-col-width-" + i)?.value);
          const gi = parseNum(doc.getElementById("doc-col-spacing-" + i)?.value);
          widthsMm.push(Number.isFinite(wi) && wi > 0 ? wi : defaultWidthMm(count, gapMm));
          gapsMm.push(Number.isFinite(gi) && gi >= 0 ? gi : gapMm);
        }
      }
      syncWsTable(doc, { count, equalWidth, gapMm, w1Mm, w2Mm, widthsMm: widthsMm.length === count ? widthsMm : undefined, gapsMm: gapsMm.length === count ? gapsMm : undefined });
    };
    const updateDims = (equalOverride) => {
      clearHelpState(doc);
      kit.note("doc-col-status", "");
      const count = Math.max(1, Math.round(parseNum(kit.val("doc-col-count"))) || 1);
      if (count !== 2 || equalOverride === true) kit.setSelect("doc-col-narrow", "none");
      showDims(doc, count);
      resyncDimWidths(kit, doc, count);
      refreshWsFromLegacy(equalOverride);
      syncVisible();
    };
    for (const id of ["doc-col-count"]) {
      const el = doc.getElementById(id);
      el?.addEventListener("input", () => updateDims());
      el?.addEventListener("change", () => updateDims());
    }
    const presetGroup = doc.getElementById("doc-col-preset-one")?.closest?.("div[role='radiogroup']");
    const applyPresetChoice = (value) => {
      const choice = PRESET_CHOICES[value];
      if (!choice) return;
      clearHelpState(doc);
      kit.note("doc-col-status", "");
      const curGap = parseNum(kit.val("doc-col-gap"));
      if (!Number.isFinite(curGap) || curGap < 0 || toTwips(curGap) > MAX_GAP_TWIPS) {
        kit.setVal("doc-col-gap", mmOfTwips(DEFAULT_GAP).toFixed(1));
      }
      kit.setVal("doc-col-count", String(choice.count));
      kit.setSelect("doc-col-narrow", choice.narrow);
      kit.setVal("doc-col-w1", String(choice.narrow === "first" ? 50 : choice.narrow === "last" ? 100 : 75));
      kit.setVal("doc-col-w2", String(choice.narrow === "first" ? 100 : choice.narrow === "last" ? 50 : 75));
      const dimsTable = doc.getElementById("doc-col-dims-table");
      if (dimsTable && choice.equal) dimsTable.dataset.custom = "0";
      showDims(doc, choice.count);
      resyncDimWidths(kit, doc, choice.count);
      refreshWsFromLegacy(choice.equal);
      syncVisible();
    };
    presetGroup?.addEventListener("change", (ev) => applyPresetChoice(ev.target?.value));
    presetGroup?.addEventListener("click", (ev) => {
      const input = ev.target?.matches?.('input[name="doc-col-preset"]') ? ev.target : null;
      if (input) {
        input.checked = true;
        applyPresetChoice(input.value);
      }
    });
    doc.getElementById("doc-col-equal-width")?.addEventListener("change", (ev) => {
      clearHelpState(doc);
      kit.note("doc-col-status", "");
      const equal = Boolean(ev.target?.checked);
      const count = Math.max(1, Math.min(MAX_COLUMNS, Math.round(parseNum(kit.val("doc-col-count"))) || 1));
      const wsTable = doc.getElementById("doc-col-ws-table");
      if (wsTable) wsTable.dataset.wsEdited = "1";
      const dimsTable = doc.getElementById("doc-col-dims-table");
      if (equal) {
        kit.setSelect("doc-col-narrow", "none");
        if (dimsTable) dimsTable.dataset.custom = "0";
        const s1 = parseNum(doc.getElementById("doc-col-ws-spacing-1")?.value);
        const fallbackGap = parseNum(kit.val("doc-col-gap"));
        const gapMm = Number.isFinite(s1) && s1 >= 0 && toTwips(s1) <= MAX_GAP_TWIPS
          ? roundMm(s1)
          : Number.isFinite(fallbackGap) && fallbackGap >= 0 && toTwips(fallbackGap) <= MAX_GAP_TWIPS
            ? roundMm(fallbackGap)
            : mmOfTwips(DEFAULT_GAP);
        const w = defaultWidthMm(count, gapMm);
        kit.setVal("doc-col-gap", String(gapMm));
        kit.setVal("doc-col-w1", String(w));
        kit.setVal("doc-col-w2", String(w));
        for (let i = 1; i <= count; i += 1) {
          const wi = doc.getElementById("doc-col-width-" + i);
          const gi = doc.getElementById("doc-col-spacing-" + i);
          if (wi) { wi.value = String(w); wi.dataset.baseWidth = String(w); }
          if (gi) { gi.value = String(gapMm); gi.dataset.baseGap = String(gapMm); }
        }
        syncWsTable(doc, { count, equalWidth: true, gapMm });
      } else {
        for (let i = 1; i <= count; i += 1) {
          const tr = doc.getElementById("doc-col-ws-num-" + i)?.closest?.("tr");
          if (tr) tr.classList.remove("doc-col-ws-locked");
          const wi = doc.getElementById("doc-col-ws-width-" + i);
          if (wi) wi.disabled = false;
          const gi = doc.getElementById("doc-col-ws-spacing-" + i);
          if (gi && i < count) gi.disabled = false;
        }
      }
      syncVisible();
    });
    const onWsField = (ev) => {
      const target = ev.target;
      const kind = target?.dataset?.eoWsKind;
      if (kind !== "width" && kind !== "spacing") return;
      clearHelpState(doc);
      kit.note("doc-col-status", "");
      const wsTable = doc.getElementById("doc-col-ws-table");
      if (wsTable) wsTable.dataset.wsEdited = "1";
      const count = Math.max(1, Math.min(MAX_COLUMNS, Math.round(parseNum(kit.val("doc-col-count"))) || 1));
      if (count < 2) return;
      const equal = Boolean(doc.getElementById("doc-col-equal-width")?.checked);
      const dimsTable = doc.getElementById("doc-col-dims-table");
      if (equal) {
        if (kind === "spacing") {
          const rawS = doc.getElementById("doc-col-ws-spacing-1")?.value ?? "";
          kit.setVal("doc-col-gap", String(rawS));
          const s = parseNum(rawS);
          if (Number.isFinite(s) && s >= 0 && toTwips(s) <= MAX_GAP_TWIPS) {
            const w = defaultWidthMm(count, s);
            for (let i = 1; i <= count; i += 1) {
              const wi = doc.getElementById("doc-col-ws-width-" + i);
              if (wi) wi.value = String(w);
              const dwi = doc.getElementById("doc-col-width-" + i);
              if (dwi) { dwi.value = String(w); dwi.dataset.baseWidth = String(w); }
              const dgi = doc.getElementById("doc-col-spacing-" + i);
              if (dgi) { dgi.value = String(roundMm(s)); dgi.dataset.baseGap = String(roundMm(s)); }
              if (i >= 2 && i < count) {
                const gi = doc.getElementById("doc-col-ws-spacing-" + i);
                if (gi) gi.value = String(roundMm(s));
              }
            }
            kit.setVal("doc-col-w1", String(w));
            kit.setVal("doc-col-w2", String(w));
          }
        } else {
          const rawW = doc.getElementById("doc-col-ws-width-1")?.value ?? "";
          const w = parseNum(rawW);
          for (let i = 2; i <= count; i += 1) {
            const wi = doc.getElementById("doc-col-ws-width-" + i);
            if (wi) wi.value = String(rawW);
          }
          if (Number.isFinite(w) && w >= MIN_WIDTH_MM && w <= MAX_WIDTH_MM) {
            const s = roundMm(Math.max(0, Math.min(DIM_MAX_SPACING_MM, (A4_TEXT_WIDTH_MM - count * w) / (count - 1))));
            kit.setVal("doc-col-gap", String(s));
            kit.setVal("doc-col-w1", String(roundMm(w)));
            kit.setVal("doc-col-w2", String(roundMm(w)));
            for (let i = 1; i <= count; i += 1) {
              if (i < count) {
                const gi = doc.getElementById("doc-col-ws-spacing-" + i);
                if (gi) gi.value = String(s);
              }
              const dwi = doc.getElementById("doc-col-width-" + i);
              if (dwi) { dwi.value = String(roundMm(w)); dwi.dataset.baseWidth = String(roundMm(w)); }
              const dgi = doc.getElementById("doc-col-spacing-" + i);
              if (dgi) { dgi.value = String(s); dgi.dataset.baseGap = String(s); }
            }
          }
        }
        kit.setSelect("doc-col-narrow", "none");
        if (dimsTable) dimsTable.dataset.custom = "0";
      } else {
        const rawS1 = doc.getElementById("doc-col-ws-spacing-1")?.value ?? "";
        kit.setVal("doc-col-gap", String(rawS1));
        if (count === 2) {
          const rawW1 = doc.getElementById("doc-col-ws-width-1")?.value ?? "";
          const rawW2 = doc.getElementById("doc-col-ws-width-2")?.value ?? "";
          kit.setVal("doc-col-w1", String(rawW1));
          kit.setVal("doc-col-w2", String(rawW2));
          kit.setSelect("doc-col-narrow", narrowOf(parseNum(rawW1), parseNum(rawW2)));
        } else {
          if (dimsTable) dimsTable.dataset.custom = "1";
          const lastGap = doc.getElementById("doc-col-ws-spacing-" + (count - 1))?.value ?? rawS1;
          for (let i = 1; i <= count; i += 1) {
            const dwi = doc.getElementById("doc-col-width-" + i);
            const dgi = doc.getElementById("doc-col-spacing-" + i);
            if (dwi) dwi.value = String(doc.getElementById("doc-col-ws-width-" + i)?.value ?? "");
            if (dgi) dgi.value = String(i < count ? (doc.getElementById("doc-col-ws-spacing-" + i)?.value ?? "") : lastGap);
          }
        }
      }
      syncVisible();
    };
    const wsBody = doc.getElementById("doc-col-ws-body");
    wsBody?.addEventListener("input", onWsField);
    wsBody?.addEventListener("change", onWsField);
    doc.getElementById("doc-col-apply-to")?.addEventListener("change", () => {
      clearHelpState(doc);
      kit.note("doc-col-status", "");
      syncStartNewColumn(doc);
      paintColumnPreview(doc);
    });
    doc.getElementById("doc-col-start-new")?.addEventListener("change", () => {
      clearHelpState(doc);
      kit.note("doc-col-status", "");
    });
    for (const input of doc.querySelectorAll('input[name="doc-col-orient"]')) {
      input.addEventListener("change", () => paintColumnPreview(doc));
    }
    doc.getElementById("doc-col-sep")?.addEventListener("change", () => {
      clearHelpState(doc);
      kit.note("doc-col-status", "");
      paintColumnPreview(doc);
    });
    const commands = host.__CONSORSOFFICE_DOC_WORD_COMMANDS__;
    for (const [cmd, preset] of Object.entries(PRESETS)) {
      commands.register(cmd, (e) => {
        env = e;
        const { gap, sep } = columnsOf(e.editor);
        if (setColumns(e, { count: preset.count, gap, sep: preset.count === 1 ? false : sep, narrow: preset.narrow })) {
          feedback(e, preset.count > 1 ? "단 " + preset.count + "개 적용 완료" : "한 단으로 되돌렸습니다");
        }
      });
    }
    // The ribbon's 단 command (`doc-effect` in `ribbon-history.js`) and the menu's 기타 단… open the dialog through `open`.
    commands.register("layout-columns-dialog", (e) => ((env = e), openDialog(e, kit)));
    commands.register("layout-column-break", columnBreak);
  }

  const installed = { done: false };
  for (const cmd of [...Object.keys(PRESETS), "layout-columns-dialog", "layout-column-break"]) {
    host.__CONSORSOFFICE_DOC_WORD_COMMANDS__?.register(cmd, (env) => {
      if (!installed.done) {
        installed.done = true;
        install(env);
      }
      host.__CONSORSOFFICE_DOC_WORD_COMMANDS__.run(cmd, env);
    });
  }

  // Opens the 단 dialog for `env` (`{ document, editor, runs }`): the ribbon command and the menu's 기타 단… call it.
  const open = (env) => host.__CONSORSOFFICE_DOC_WORD_COMMANDS__.run("layout-columns-dialog", { module: "DOC", ...env });
  host.__CONSORSOFFICE_DOC_WORD_COLUMNS__ = { sync, open, columnsOf, setColumns, flowBlocks: flattenTopLevel, PRESETS };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
