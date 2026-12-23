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

  function clearSectionGrid(el) {
    if (!el) return;
    delete el.dataset.eoColColumns;
    el.style.removeProperty("--col-cols");
    el.style.gridTemplateColumns = "";
    for (let i = 1; i <= 16; i += 1) el.style.removeProperty("--col-w" + i);
  }

  // `widths` are the track ratios written as `fr` (mm for the document, twips for a section block); `gapsTwips` and
  // `gapTwips` are twips, so the column gap is the mean of the individual gaps (or the first when they are uniform).
  function applyGridDims(el, widths, gapsTwips, gapTwips) {
    el.dataset.eoColColumns = String(widths.length);
    const tracks = widths.map((w) => w + "fr").join(" ");
    el.style.setProperty("--col-cols", tracks);
    widths.forEach((w, i) => el.style.setProperty("--col-w" + (i + 1), w + "fr"));
    el.style.gridTemplateColumns = tracks;
    const uniform = gapsTwips.every((g) => Math.abs(g - gapsTwips[0]) < 0.05);
    const gap = uniform ? gapsTwips[0] : Math.round(gapsTwips.reduce((a, b) => a + b, 0) / gapsTwips.length);
    el.style.columnGap = Math.round((gap || gapTwips) / TWIPS_PER_PX) + "px";
  }

  function syncSectionBlock(el) {
    const m = SECTION_COLS_RE.exec(String(el?.dataset?.eoCols || ""));
    clearSectionGrid(el);
    if (!m) {
      el.style.columnCount = "";
      el.style.columnGap = "";
      el.style.columnRule = "";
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
      if (dims && count >= 3) applyGridDims(el, dims.widths, dims.gaps, gap);
    } else {
      el.style.columnCount = "";
      el.style.columnGap = "";
      el.style.columnRule = "";
    }
  }

  // Draws the document's columns (including asymmetric left/right narrow column visual widths, the individual widths and gaps of
  // three or more columns and per-section columns; PD-429, PD-558).
  function sync(editor) {
    if (!editor) return;
    const count = Number.parseInt(editor.style.columnCount || "1", 10) || 1;
    const { gap, sep, narrow, w1Mm, w2Mm, widthsMm, gapsMm } = columnsOf(editor);
    clearSectionGrid(editor);
    delete editor.dataset.eoColNarrow;
    if (count > 1) {
      const dims = count >= 3 && Array.isArray(widthsMm) && Array.isArray(gapsMm) && widthsMm.length === count && gapsMm.length === count;
      if (dims) {
        applyGridDims(editor, widthsMm, gapsMm.map(toTwips), gap);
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
    for (const el of editor.querySelectorAll("[data-eo-cols]")) syncSectionBlock(el);
  }

  function topLevelBlocks(editor) {
    return Array.from(editor.children || []).filter((el) => {
      const ds = el.dataset || {};
      return !ds.eoHf && !ds.eoNotes && !ds.eoComments && el.tagName !== "FOOTER";
    });
  }

  // Finds top-level blocks in the section surrounding the active block (between `data-eo-section-break` markers).
  function sectionBlocksOf(editor, activeBlock) {
    const kids = topLevelBlocks(editor);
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
    const kids = topLevelBlocks(editor);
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

  function setColumns(env, { count, gap, sep, narrow, w1Mm, w2Mm, widthsMm, gapsMm, applyTo = "whole" }) {
    const root = env.editor;
    const dims = cleanColumnDims(count, widthsMm, gapsMm);
    if (widthsMm !== undefined || gapsMm !== undefined) {
      if (!dims) return false;
    }
    const effectiveGap = dims ? toTwips(dims.gapsMm[0]) : gap;
    if (applyTo === "section" || applyTo === "point") {
      const range = env.runs.currentRange?.();
      const active = range && host.__CONSORSOFFICE_DOC_RUNS__?.blocksInRange?.(root, range)?.[0];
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
      const eqBit = dims ? 0 : secNarrow === "none" ? 1 : 0;
      const colsAttr = `${count},${eqBit},${effectiveGap}`;
      const lookAttr = sep || secNarrow !== "none" ? `${sep ? 1 : 0},${secNarrow}` : "";
      const widthsAttr = dims ? dims.widthsMm.map(toTwips).join(",") : "";
      const gapsAttr = dims ? dims.gapsMm.map(toTwips).join(",") : "";
      env.runs.withUndo(() => {
        if (before && !before.dataset.eoSectionBreak) before.dataset.eoSectionBreak = "continuous";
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
      w.setAttribute("data-unit-inside", "true");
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
      g.setAttribute("data-unit-inside", "true");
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
    if (table) table.dataset.custom = custom ? "1" : "0";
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

  // A count change keeps edited rows and gives the untouched rows the equal width of the new count.
  function resyncDimWidths(kit, doc, count) {
    const table = doc.getElementById("doc-col-dims-table");
    if (!table || table.dataset.custom === "1") return;
    const gapMm = Number(kit.val("doc-col-gap"));
    if (!Number.isFinite(gapMm) || gapMm < 0) return;
    const equalWidth = defaultWidthMm(count, gapMm);
    for (let i = 1; i <= count; i += 1) {
      const input = doc.getElementById("doc-col-width-" + i);
      if (!input) continue;
      const base = Number(input.dataset.baseWidth);
      if (Math.abs(Number(input.value) - base) <= 1e-6) {
        input.value = String(equalWidth);
        input.dataset.baseWidth = String(equalWidth);
      }
    }
  }

  // 단 dialog reference controls (PD-601): five preset cards, line-between check, orientation radios and a 150x150 preview.
  const PRESET_CHOICES = Object.freeze({
    one: { count: 1, narrow: "none" },
    two: { count: 2, narrow: "none" },
    three: { count: 3, narrow: "none" },
    left: { count: 2, narrow: "first" },
    right: { count: 2, narrow: "last" },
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
    const group = doc.getElementById("doc-col-pv-cols");
    if (!page || !group) return;
    const count = Math.max(1, Math.min(MAX_COLUMNS, Math.round(Number(doc.getElementById("doc-col-count")?.value)) || 1));
    const narrow = count === 2 ? (doc.getElementById("doc-col-narrow")?.value ?? "none") : "none";
    const sep = Boolean(doc.getElementById("doc-col-sep")?.checked);
    const landscape = doc.getElementById("doc-col-orient-landscape")?.checked === true;
    const left = landscape ? 10 : 28;
    const top = landscape ? 28 : 10;
    const width = landscape ? 130 : 94;
    const height = landscape ? 94 : 130;
    const setRect = (el, x, y, w, h) => {
      el.setAttribute("x", String(x));
      el.setAttribute("y", String(y));
      el.setAttribute("width", String(w));
      el.setAttribute("height", String(h));
    };
    setRect(page, left, top, width, height);
    group.replaceChildren();
    const ns = "http://www.w3.org/2000/svg";
    const line = (x1, y1, x2, y2) => {
      const el = doc.createElementNS(ns, "line");
      el.setAttribute("x1", String(Math.round(x1 * 10) / 10));
      el.setAttribute("y1", String(Math.round(y1 * 10) / 10));
      el.setAttribute("x2", String(Math.round(x2 * 10) / 10));
      el.setAttribute("y2", String(Math.round(y2 * 10) / 10));
      el.setAttribute("class", "doc-col-pv-line");
      group.appendChild(el);
    };
    const fractions = count === 2 && narrow === "first" ? [1, 2] : count === 2 && narrow === "last" ? [2, 1] : Array(count).fill(1);
    const total = fractions.reduce((a, b) => a + b, 0);
    let x = left;
    for (let i = 0; i < count; i += 1) {
      const w = (width * fractions[i]) / total;
      if (i > 0 && sep) line(x, top + 4, x, top + height - 4);
      const inset = Math.max(2, Math.min(4, w * 0.14));
      for (let row = 1; row <= 4; row += 1) {
        const y = top + 7 + (row - 1) * 9;
        line(x + inset, y, x + w - inset, y);
      }
      x += w;
    }
  }

  function setPageOrientation(env, landscape) {
    if (columnOrientation(env.editor) === (landscape ? "landscape" : "portrait")) return;
    const item = env.document.querySelector('.md-item[data-kinds~="DOC"][data-studio-menu-cmd="layout-orientation"]');
    item?.click();
  }

  function openDialog(env, kit) {
    const root = env.editor;
    const count = Math.max(1, Number.parseInt(root.style.columnCount || "1", 10) || 1);
    const columns = columnsOf(root);
    const { gap, sep, narrow, w1Mm, w2Mm } = columns;
    kit.setVal("doc-col-count", String(count));
    kit.setChecked("doc-col-sep", sep);
    kit.setVal("doc-col-gap", (gap / TWIPS_PER_MM).toFixed(1));
    kit.setSelect("doc-col-narrow", narrow);
    kit.setVal("doc-col-w1", String(w1Mm || (narrow === "first" ? 50 : narrow === "last" ? 100 : 75)));
    kit.setVal("doc-col-w2", String(w2Mm || (narrow === "first" ? 100 : narrow === "last" ? 50 : 75)));
    fillDimTable(kit, env.document, count, columns);
    showDims(env.document, count);
    kit.setSelect("doc-col-apply-to", "whole");
    syncPresetCards(env.document, count, narrow);
    syncOrientationChoice(env.document, root);
    paintColumnPreview(env.document);
    kit.note("doc-col-status", "");
    kit.openDialog("doc-columns-dialog");
  }

  function applyDialog(env, kit) {
    const doc = env.document;
    const count = Math.round(Number(kit.val("doc-col-count")));
    const gapMm = Number(kit.val("doc-col-gap"));
    const gap = Math.round(gapMm * TWIPS_PER_MM);
    if (!(count >= 1 && count <= MAX_COLUMNS)) return kit.note("doc-col-status", "단 개수는 1에서 " + MAX_COLUMNS + " 사이여야 합니다");
    if (!(gap >= 0 && gap <= MAX_GAP_TWIPS)) return kit.note("doc-col-status", "간격은 0에서 " + (MAX_GAP_TWIPS / TWIPS_PER_MM).toFixed(0) + "mm 사이여야 합니다");
    const narrow = count === 2 ? kit.val("doc-col-narrow") : "none";
    const w1Mm = Number(kit.val("doc-col-w1"));
    const w2Mm = Number(kit.val("doc-col-w2"));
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
        const w = Number(wInput?.value);
        const g = Number(gInput?.value);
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
    const landscape = doc.getElementById("doc-col-orient-landscape")?.checked === true;
    setColumns(env, { count, gap, sep: kit.checked("doc-col-sep"), narrow, w1Mm, w2Mm, widthsMm, gapsMm, applyTo });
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
    env0.document.getElementById("btn-doc-col-ok")?.addEventListener("click", () => applyDialog(env, kit));
    const syncVisible = () => {
      const count = Math.max(1, Math.round(Number(kit.val("doc-col-count"))) || 1);
      const narrow = count === 2 ? kit.val("doc-col-narrow") || "none" : "none";
      syncPresetCards(env0.document, count, narrow);
      paintColumnPreview(env0.document);
    };
    const updateDims = () => {
      const count = Math.max(1, Math.round(Number(kit.val("doc-col-count"))) || 1);
      showDims(env0.document, count);
      resyncDimWidths(kit, env0.document, count);
      syncVisible();
    };
    for (const id of ["doc-col-count"]) {
      const el = env0.document.getElementById(id);
      el?.addEventListener("input", updateDims);
      el?.addEventListener("change", updateDims);
    }
    const presetGroup = env0.document.getElementById("doc-col-preset-one")?.closest?.("div[role='radiogroup']");
    presetGroup?.addEventListener("change", (ev) => {
      const value = ev.target?.value;
      const choice = PRESET_CHOICES[value];
      if (!choice) return;
      kit.setVal("doc-col-count", String(choice.count));
      kit.setSelect("doc-col-narrow", choice.narrow);
      kit.setVal("doc-col-w1", String(choice.narrow === "first" ? 50 : choice.narrow === "last" ? 100 : 75));
      kit.setVal("doc-col-w2", String(choice.narrow === "first" ? 100 : choice.narrow === "last" ? 50 : 75));
      updateDims();
    });
    for (const input of env0.document.querySelectorAll('input[name="doc-col-orient"]')) {
      input.addEventListener("change", () => paintColumnPreview(env0.document));
    }
    env0.document.getElementById("doc-col-sep")?.addEventListener("change", () => paintColumnPreview(env0.document));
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
  host.__CONSORSOFFICE_DOC_WORD_COLUMNS__ = { sync, open, columnsOf, setColumns, PRESETS };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
