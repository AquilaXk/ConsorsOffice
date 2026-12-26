(function (host) {
  "use strict";

  // Page layout arithmetic of the document editor (`doc-pages.js`). The editor stays one editable flow; this
  // core decides, from measured block heights, where the page boundaries fall. It touches no DOM, so it runs
  // on fake heights in tests.
  //
  // Coordinates are CSS px from the top of the editor. Page k starts at k * pitch (pitch = paper height + the
  // gap between pages); its content area is [k * pitch + contentTop, k * pitch + contentBottom].
  //   - a block that does not split ("whole": pictures, flex headings) moves to the next page as one piece
  //     (a margin), unless it is taller than a page;
  //   - a table splits between its rows: each row keeps its measured height, a spacer carries the rest of
  //     the page to the next content top, and the first `headerRows` rows repeat on every later page when
  //     they leave room for at least one following row (rows taller than a page stay whole and overflow);
  //   - a block of text lines splits at the line that crosses the content bottom: the lines below the
  //     boundary move to the next page through a band (start, end in block-local px) that the page layer
  //     draws as an empty float shape, so the editing DOM keeps one element per paragraph;
  //   - orphan and widow control keep at least two lines of a split paragraph on each page;
  //   - a heading stays with the first line of what follows, and a block marked `brk` starts a page.

  const PAPER_PX = { A4: [794, 1123], Letter: [816, 1056] };
  const DEFAULT_PAPER = "A4";
  // The reference studio's gap between pages at 100% zoom (`rhwp-studio/src/view/page-gap.ts`).
  const PAGE_GAP_PX = 10;
  const EPS = 0.02;
  const MIN_LINES = 2;
  const MAX_BANDS = 4096;

  function pageGeometry({ paper, landscape, size, padding, gap = PAGE_GAP_PX }) {
    const [w, h] = PAPER_PX[paper] || PAPER_PX[DEFAULT_PAPER];
    const width = size ? size[0] : landscape ? h : w;
    const height = size ? size[1] : landscape ? w : h;
    const pad = { top: 0, right: 0, bottom: 0, left: 0, ...padding };
    return {
      width, height, gap, pitch: height + gap,
      padTop: pad.top, padRight: pad.right, padBottom: pad.bottom, padLeft: pad.left,
      contentTop: pad.top, contentBottom: height - pad.bottom, contentHeight: height - pad.top - pad.bottom,
    };
  }

  const round2 = (v) => Math.round(v * 100) / 100;

  // The landscape command marks the editor with this max-width (`ribbon-history.js`); the paper is `data-paper-size`.
  const LANDSCAPE_MAX_WIDTH = "980px";
  // A page setup (`data-eo-page`, `doc-page-setup.js`: width, height in twips first) gives the paper in px itself.
  const PX_PER_TWIP = 1 / 15;
  function setupSize(text) {
    const [width, height] = String(text ?? "").split(",").map(Number);
    return width > 0 && height > 0 ? [Math.round(width * PX_PER_TWIP * 100) / 100, Math.round(height * PX_PER_TWIP * 100) / 100] : null;
  }
  const paperOf = (editor) => ({ paper: editor.dataset.paperSize, landscape: editor.style.maxWidth === LANDSCAPE_MAX_WIDTH, size: setupSize(editor.dataset.eoPage) });

  // Where the lines of a block that starts at `y0` (page `k0`) fall. Returns `{ bands, h }` (bands null when it
  // fits) or null when the first lines would be orphaned and the block should move whole.
  function splitLines(u, y0, k0, geo, atTop) {
    const { pitch, contentBottom, contentTop } = geo;
    const { h, lh } = u;
    if (!(lh > 0) || y0 + h <= k0 * pitch + contentBottom + EPS) return { bands: null, h };
    const total = Math.max(1, Math.round(h / lh));
    const bands = [];
    let k = k0, m = 0, base = 0;
    for (let guard = 0; guard < MAX_BANDS; guard += 1) {
      const s = k * pitch + contentBottom - y0;
      if (base + h - m * lh <= s + EPS) break;
      let j = m + Math.max(0, Math.floor((s - base + EPS) / lh));
      let start = s;
      const after = total - j;
      if (after > 0 && after < MIN_LINES && j - m > MIN_LINES) {
        j -= MIN_LINES - after;
        start = base + (j - m) * lh;
      }
      if (m === 0 && j < MIN_LINES && !atTop) return null;
      const end = (k + 1) * pitch + contentTop - y0;
      bands.push([round2(start), round2(end)]);
      m = j;
      base = end;
      k += 1;
    }
    return { bands, h: base + h - m * lh };
  }

  const bandSignature = (bands) => (bands ? bands.map((b) => b[0] + ":" + b[1]).join(",") : "");

  // Places the rows of a table unit (`u.table = { rows, headerRows, safeBreak }`) from `y` on page `k`:
  // rows that fit stay, the rest breaks to the next content top with a spacer row, and column title rows
  // (`headerRows`) are drawn again at the top of later pages when they leave room for a following row.
  // Returns `{ height, breaks, fragments, sig }` or null when the table should move whole to the next page.
  function layoutTable(u, y, k, geo, atTop) {
    const spec = u.table;
    const rows = Array.isArray(spec?.rows) ? spec.rows : [];
    const count = rows.length;
    if (count === 0) return null;
    const { pitch, contentTop, contentBottom, contentHeight } = geo;
    const sumRows = rows.reduce((a, b) => a + b, 0);
    const extra = Math.max(0, (Number(u.h) || 0) - sumRows);
    const rowHeight = (r) => rows[r] + (r === count - 1 ? extra : 0);
    const rawHeader = Math.trunc(Number(spec.headerRows) || 0);
    const repeatCount = rawHeader > 0 && rawHeader < count ? rawHeader : 0;
    const repeatHeight = repeatCount > 0 ? rows.slice(0, repeatCount).reduce((a, b) => a + b, 0) : 0;
    const safeBreak = (r) => r > 0 && r < count && spec.safeBreak?.[r] !== false;
    const sumRange = (from, to) => {
      let total = 0;
      for (let r = from; r < to; r += 1) total += rowHeight(r);
      return total;
    };
    const breaks = [];
    const fragments = [];
    let currentPage = k;
    let cursor = y;
    let pageStartCursor = y;
    let pageStartRow = 0;
    let pageRepeat = 0;
    let pageRepeatHeight = 0;
    let row = 0;
    let guard = 0;
    while (row < count) {
      if (++guard > count * 8 + 64) return null;
      const bottom = currentPage * pitch + contentBottom;
      const placed = row - pageStartRow;
      const hRow = rowHeight(row);
      if (cursor + hRow <= bottom + EPS) {
        cursor += hRow;
        row += 1;
        continue;
      }
      if (placed === 0) {
        if (hRow > contentHeight + EPS) {
          cursor += hRow;
          row += 1;
          continue;
        }
        if (currentPage === k && !atTop) return null;
        cursor += hRow;
        row += 1;
        continue;
      }
      let cut = row;
      if (!safeBreak(cut)) {
        let back = cut - 1;
        while (back > pageStartRow && !safeBreak(back)) back -= 1;
        if (back <= pageStartRow) {
          cursor += hRow;
          row += 1;
          continue;
        }
        cut = back;
      }
      const cutCursor = pageStartCursor + sumRange(pageStartRow, cut);
      fragments.push({ page: currentPage, startRow: pageStartRow, endRow: cut, repeatHeaderRows: pageRepeat, repeatHeight: round2(pageRepeatHeight) });
      let nextPage = currentPage + 1;
      let nextTop = nextPage * pitch + contentTop;
      let spacer = nextTop - cutCursor;
      while (spacer < -EPS) {
        nextPage += 1;
        nextTop = nextPage * pitch + contentTop;
        spacer = nextTop - cutCursor;
      }
      spacer = Math.max(0, round2(spacer));
      let nextRepeat = repeatCount;
      let nextRepeatHeight = repeatHeight;
      const nextRowHeight = rowHeight(cut);
      if (!(cut > repeatCount && nextRepeat > 0 && nextRepeatHeight + nextRowHeight <= contentHeight + EPS)) {
        nextRepeat = 0;
        nextRepeatHeight = 0;
      }
      breaks.push({ beforeRow: cut, spacer, repeatHeaderRows: nextRepeat, repeatHeight: round2(nextRepeatHeight), page: nextPage });
      cursor = nextTop + nextRepeatHeight;
      pageStartCursor = cursor;
      currentPage = nextPage;
      pageStartRow = cut;
      pageRepeat = nextRepeat;
      pageRepeatHeight = nextRepeatHeight;
      row = cut;
    }
    const lastFragment = fragments.at(-1);
    if (!lastFragment || lastFragment.page !== currentPage || lastFragment.endRow !== count) {
      fragments.push({ page: currentPage, startRow: pageStartRow, endRow: count, repeatHeaderRows: pageRepeat, repeatHeight: round2(pageRepeatHeight) });
    }
    if (!atTop && fragments.length > 1 && fragments[0].endRow <= repeatCount && u.h <= contentHeight + EPS) return null;
    const height = cursor - y;
    const sig = breaks.map((b) => `${b.beforeRow}:${b.spacer}:${b.repeatHeaderRows}:${b.repeatHeight}`).join(",");
    return { height, breaks, fragments, sig };
  }

  // `units[i]`: `{ h, gap, lines, lh, brk, keep, keepMin, hAct, actSig, table }`: natural height, the natural gap to the
  // previous unit's bottom, whether it splits at lines and its line height, a forced break before it, heading
  // keep-with-next (with the height of the next block's first line), the height measured with the bands whose
  // signature is `actSig`, and the measured rows of a table (`rows`, `headerRows`, optional `safeBreak`).
  // Returns per unit `top`, `bottom`, `page`, `endPage`, `push` (px added above the unit), `bands`, `sig`,
  // `table` (`{ breaks, fragments }` for a table unit) and `pageCount`.
  function paginate(units, geo) {
    const n = units.length;
    const out = {
      top: new Float64Array(n), bottom: new Float64Array(n), push: new Float64Array(n), height: new Float64Array(n),
      page: new Int32Array(n), endPage: new Int32Array(n), bands: new Array(n).fill(null), sig: new Array(n).fill(""),
      table: new Array(n).fill(null), pageCount: 1,
    };
    const { pitch, contentTop, contentBottom, contentHeight } = geo;
    let prev = 0;
    for (let i = 0; i < n; i += 1) {
      const u = units[i];
      const natural = prev + u.gap;
      let y = natural;
      let bands = null;
      let tablePlan = null;
      let h = u.h;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        let k = Math.floor((y + EPS) / pitch);
        let o = y - k * pitch;
        if (o < contentTop - EPS) {
          y = k * pitch + contentTop;
          o = contentTop;
        } else if (o >= contentBottom - EPS) {
          k += 1;
          y = k * pitch + contentTop;
          o = contentTop;
        }
        const atTop = o <= contentTop + EPS;
        if (u.brk && !atTop) {
          y = (k + 1) * pitch + contentTop;
          continue;
        }
        const room = contentBottom - o;
        if (u.keep && !atTop && u.h + (u.keepMin || 0) > room + EPS && u.h + (u.keepMin || 0) <= contentHeight) {
          y = (k + 1) * pitch + contentTop;
          continue;
        }
        if (u.table?.rows?.length > 1) {
          const planned = layoutTable(u, y, k, geo, atTop);
          if (!planned) {
            y = (k + 1) * pitch + contentTop;
            continue;
          }
          tablePlan = planned;
          h = planned.height;
          break;
        }
        if (!u.lines) {
          if (u.h > room + EPS && !atTop && u.h <= contentHeight + EPS) {
            y = (k + 1) * pitch + contentTop;
            continue;
          }
          break;
        }
        const split = splitLines(u, y, k, geo, atTop);
        if (!split) {
          y = (k + 1) * pitch + contentTop;
          continue;
        }
        bands = split.bands;
        h = split.h;
        break;
      }
      const sig = tablePlan ? tablePlan.sig : bandSignature(bands);
      if (bands && u.actSig === sig && u.hAct > 0) h = u.hAct;
      out.top[i] = y;
      out.push[i] = Math.max(0, y - natural);
      out.height[i] = h;
      out.bottom[i] = y + h;
      out.page[i] = Math.floor((y + EPS) / pitch);
      out.endPage[i] = Math.max(out.page[i], Math.floor((y + h - EPS) / pitch));
      out.bands[i] = bands;
      out.sig[i] = sig;
      if (tablePlan) out.table[i] = { breaks: tablePlan.breaks, fragments: tablePlan.fragments };
      if (out.endPage[i] + 1 > out.pageCount) out.pageCount = out.endPage[i] + 1;
      prev = y + h;
    }
    const vAlign = geo.verticalAlign;
    if (n > 0 && (vAlign === "center" || vAlign === "bottom" || vAlign === "both")) {
      let idx = 0;
      while (idx < n) {
        const k = out.page[idx];
        let end = idx;
        let spans = out.endPage[idx] !== k;
        while (end + 1 < n && out.page[end + 1] === k) {
          end += 1;
          if (out.endPage[end] !== k) spans = true;
        }
        if (!spans) {
          const slack = Math.max(0, round2(k * pitch + contentBottom - out.bottom[end]));
          if (slack > EPS) {
            if (vAlign === "center" || vAlign === "bottom") {
              const delta = vAlign === "center" ? round2(slack / 2) : slack;
              for (let j = idx; j <= end; j += 1) {
                out.top[j] = round2(out.top[j] + delta);
                out.bottom[j] = round2(out.bottom[j] + delta);
              }
              out.push[idx] = round2(out.push[idx] + delta);
              if (end + 1 < n) out.push[end + 1] = Math.max(0, round2(out.push[end + 1] - delta));
            } else if (vAlign === "both" && end > idx) {
              const gaps = end - idx;
              const step = round2(slack / gaps);
              for (let r = 1; r <= gaps; r += 1) {
                const j = idx + r;
                const shift = round2(step * r);
                out.top[j] = round2(out.top[j] + shift);
                out.bottom[j] = round2(out.bottom[j] + shift);
                out.push[j] = round2(out.push[j] + step);
              }
              const totalShift = round2(step * gaps);
              if (end + 1 < n) out.push[end + 1] = Math.max(0, round2(out.push[end + 1] - totalShift));
            }
          }
        }
        idx = end + 1;
      }
    }
    return out;
  }

  // `shape-outside` polygon of a block's bands (block-local px): one rectangle per band, joined along the left
  // edge so the shape has no area between them, and the height of the float that carries it.
  function bandShape(bands) {
    const pts = [];
    for (const [s, e] of bands) pts.push("0 " + s + "px", "100% " + s + "px", "100% " + e + "px", "0 " + e + "px");
    return { shape: "polygon(" + pts.join(",") + ")", height: bands[bands.length - 1][1] };
  }

  // Character grid spacing (PD-1045): `charsPerLine` divides the body width, `linesPerPage` divides the body
  // height. A grid stores the resulting intervals as `charSpace` and `linePitch` in twips (1 CSS px = 15 twips).
  const TWIPS_PER_PT = 20;
  const MAX_GRID_CHARS_PER_LINE = 45;
  const MAX_GRID_LINES_PER_PAGE = 50;
  const MAX_GRID_LINE_PITCH = 65535;
  const MAX_GRID_CHAR_SPACE = 32767;
  function gridIntervals(bodyWidthTwips, bodyHeightTwips, grid) {
    const width = Number(bodyWidthTwips) > 0 ? Number(bodyWidthTwips) : 0;
    const height = Number(bodyHeightTwips) > 0 ? Number(bodyHeightTwips) : 0;
    const chars = Math.max(1, Math.min(MAX_GRID_CHARS_PER_LINE, Math.round(Number(grid?.charsPerLine) || 0) || 1));
    const lines = Math.max(1, Math.min(MAX_GRID_LINES_PER_PAGE, Math.round(Number(grid?.linesPerPage) || 0) || 1));
    const charPt = width > 0 ? round2(width / chars / TWIPS_PER_PT) : 0;
    const linePt = height > 0 ? round2(height / lines / TWIPS_PER_PT) : 0;
    return {
      type: typeof grid?.type === "string" ? grid.type : "default",
      chars,
      lines,
      charPt,
      linePt,
      charSpace: Math.max(0, Math.trunc(Number(grid?.charSpace) || 0)),
      linePitch: Math.max(0, Math.trunc(Number(grid?.linePitch) || 0)),
    };
  }
  function charsForCharInterval(bodyWidthTwips, charPt) {
    const width = Number(bodyWidthTwips) > 0 ? Number(bodyWidthTwips) : 0;
    const pt = Number(charPt);
    if (!(width > 0) || !(pt > 0)) return null;
    return Math.max(1, Math.min(MAX_GRID_CHARS_PER_LINE, Math.round(width / TWIPS_PER_PT / pt)));
  }
  function linesForLineInterval(bodyHeightTwips, linePt) {
    const height = Number(bodyHeightTwips) > 0 ? Number(bodyHeightTwips) : 0;
    const pt = Number(linePt);
    if (!(height > 0) || !(pt > 0)) return null;
    return Math.max(1, Math.min(MAX_GRID_LINES_PER_PAGE, Math.round(height / TWIPS_PER_PT / pt)));
  }

  function gridPitchPx(bodyWidthPx, bodyHeightPx, grid) {
    const width = Number(bodyWidthPx) > 0 ? Number(bodyWidthPx) : 0;
    const height = Number(bodyHeightPx) > 0 ? Number(bodyHeightPx) : 0;
    const linePitchTwips = Math.max(0, Math.trunc(Number(grid?.linePitch) || 0));
    const charSpaceTwips = Math.max(0, Math.trunc(Number(grid?.charSpace) || 0));
    const chars = Math.max(1, Math.min(MAX_GRID_CHARS_PER_LINE, Math.round(Number(grid?.charsPerLine) || 0) || 1));
    const lines = Math.max(1, Math.min(MAX_GRID_LINES_PER_PAGE, Math.round(Number(grid?.linesPerPage) || 0) || 1));
    return {
      linePitch: linePitchTwips > 0 ? linePitchTwips / 15 : height / lines,
      charPitch: charSpaceTwips > 0 ? charSpaceTwips / 15 : width / chars,
    };
  }

  host.__CONSORSOFFICE_DOC_PAGES_CORE__ = { PAPER_PX, PAGE_GAP_PX, EPS, LANDSCAPE_MAX_WIDTH, TWIPS_PER_PT, MAX_GRID_CHARS_PER_LINE, MAX_GRID_LINES_PER_PAGE, MAX_GRID_LINE_PITCH, MAX_GRID_CHAR_SPACE, paperOf, pageGeometry, paginate, bandShape, bandSignature, gridIntervals, gridPitchPx, charsForCharInterval, linesForLineInterval, round2 };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
