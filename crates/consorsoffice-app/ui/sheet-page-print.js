(function (host) {
  "use strict";

  // The pages of a printed sheet (PD-213). The page setup (`sheet-page.js`) decides the paper, the margins, the scale, the
  // centring, the repeated rows and columns, the grid lines and the headings; the print area (or the used range) decides the
  // cells. The pages are cut from the same column widths and row heights the grid shows, so a printed page holds the cells
  // its screen size says it holds; nothing is measured in the browser. Pages go down first, then over (the usual print order).
  //
  // Cost: one pass over the rows and columns of a range to size them, one greedy pass to cut each axis, and one table cell per
  // printed cell; a range over the cell cap or the page cap is refused (fail-closed).

  const PX_PER_MM = 96 / 25.4;
  const DEFAULT_MARGIN_MM = 10;
  const MM_PER_MIL = 0.0254;
  const HEADING_WIDTH_PX = 36;
  const HEADING_HEIGHT_PX = 22;
  const MAX_PRINT_CELLS = 200000;
  const MAX_PRINT_PAGES = 5000;
  const MSG_TOO_BIG = "인쇄 범위가 너무 커서 한 번에 인쇄할 수 없습니다.";
  const PAGE_CLASS = "eo-print-sheet-page";
  const SHEET_CLASS = "eo-print-sheet";

  const mm = (v) => Math.round(v * 100) / 100;
  const px = (v) => Math.round(v * 100) / 100 + "px";

  // The sizes (px) of the lines `first` to `last` of one axis; a hidden line is 0.
  function sizesOf(first, last, sizeOf) {
    const out = new Float64Array(last - first + 1);
    for (let i = first; i <= last; i += 1) out[i - first] = sizeOf(i);
    return out;
  }

  // Cuts `sizes` into groups of at most `budget` (a line wider than the budget has a group of its own); the groups after the
  // first one carry the repeated lines `title` (`[first, last]`, indexes into `sizes`) when those lie before the group. A group
  // never runs over a manual page break: `breaks` are the sorted indexes into `sizes` that start a page.
  function cut(sizes, budget, title, breaks = []) {
    const prefix = new Float64Array(sizes.length + 1);
    for (let i = 0; i < sizes.length; i += 1) prefix[i + 1] = prefix[i] + sizes[i];
    const titleSize = title ? prefix[title[1] + 1] - prefix[title[0]] : 0;
    const groups = [];
    let i = 0;
    let nextBreak = 0;
    while (i < sizes.length) {
      const repeated = groups.length > 0 && title && i > title[1];
      const room = budget - (repeated ? titleSize : 0);
      while (nextBreak < breaks.length && breaks[nextBreak] <= i) nextBreak += 1;
      const stop = nextBreak < breaks.length ? breaks[nextBreak] : sizes.length;
      let j = i + 1;
      while (j < sizes.length && j < stop && prefix[j + 1] - prefix[i] <= room) j += 1;
      groups.push({ first: i, last: j - 1, title: Boolean(repeated) });
      i = j;
    }
    return { groups, total: prefix[sizes.length] };
  }

  // The manual breaks of a page setup (`rowBreaks` or `colBreaks`: the first line of each new page, 1-based) as indexes into the
  // lines `first` and after that a range holds, `size` of them; a break at the first line or outside the range is no break.
  function breaksIn(breaks, first, size) {
    return (breaks || []).map((b) => b - first).filter((at) => at > 0 && at < size).sort((a, b) => a - b);
  }

  // The scale a setup prints at for a range of `width` by `height` px on a content box `boxW` by `boxH`: its percentage, or the
  // largest scale (never above 100%) at which the range fits the pages across and down (0 leaves that direction free).
  function scaleOf(page, width, height, boxW, boxH) {
    const s = page?.scale;
    if (!s || s.percent !== undefined) return (s?.percent ?? 100) / 100;
    let fit = 1;
    if (s.fitWidth > 0 && width > 0) fit = Math.min(fit, (s.fitWidth * boxW) / width);
    if (s.fitHeight > 0 && height > 0) fit = Math.min(fit, (s.fitHeight * boxH) / height);
    return Math.max(fit, 0.1);
  }

  const paperOf = (page, core) => core.paperMm(page);

  const hfTokenValue = (token, ctx) => {
    if (token === "&&") return "&";
    if (token === "&[페이지]" || token === "&P") return String(ctx.page);
    if (token === "&[전체 페이지 수]" || token === "&N") return String(ctx.total);
    if (token === "&[날짜]" || token === "&D") return ctx.date;
    if (token === "&[시간]" || token === "&T") return ctx.time;
    if (token === "&[파일]" || token === "&F") return ctx.file;
    if (token === "&[경로]" || token === "&Z") return ctx.path;
    if (token === "&[탭]" || token === "&A") return ctx.sheet;
    if (token === "&[그림]" || token === "&G") return "";
    return token;
  };
  const hfReadFormatCode = (text, at) => {
    const rest = text.slice(at);
    if (rest.startsWith("&&")) return null;
    if (rest.startsWith('&"')) {
      const close = rest.indexOf('"', 2);
      if (close < 0) return null;
      const spec = rest.slice(2, close);
      const comma = spec.lastIndexOf(",");
      const font = (comma >= 0 ? spec.slice(0, comma) : spec).trim();
      const style = comma >= 0 ? spec.slice(comma + 1).trim() : "";
      let next = close + 1;
      let size;
      const after = rest.slice(next);
      const m = /^&(\d{1,3})/.exec(after);
      if (m) {
        size = Number(m[1]);
        next += m[0].length;
      }
      return { next, font, style, size };
    }
    const m = /^&(\d{1,3})/.exec(rest);
    return m ? { next: m[0].length, size: Number(m[1]) } : null;
  };
  const hfApplyFormat = (state, fmt) => {
    if (fmt.font !== undefined) {
      state.font = fmt.font;
      state.bold = /bold|굵게/i.test(fmt.style || "");
      state.italic = /italic|기울임/i.test(fmt.style || "");
    }
    if (fmt.size !== undefined) state.size = fmt.size;
  };
  function hfParseRuns(raw, ctx) {
    const text = String(raw ?? "");
    const runs = [];
    const state = { font: "", bold: false, italic: false, size: 0 };
    let current = { ...state };
    let buf = "";
    const flush = () => {
      if (buf !== "") runs.push({ text: buf, ...current });
      buf = "";
    };
    let at = 0;
    while (at < text.length) {
      const rest = text.slice(at);
      if (rest.startsWith("&&")) {
        buf += "&";
        at += 2;
        continue;
      }
      if (rest.startsWith("&[")) {
        const close = rest.indexOf("]");
        if (close > 0) {
          const token = rest.slice(0, close + 1);
          if (token === "&[그림]") {
            flush();
            runs.push({ picture: true });
          } else {
            buf += hfTokenValue(token, ctx);
          }
          at += token.length;
          continue;
        }
      }
      if (/^&[PNTDZFG]/.test(rest)) {
        const token = rest.slice(0, 2);
        if (token === "&G") {
          flush();
          runs.push({ picture: true });
        } else {
          buf += hfTokenValue(token, ctx);
        }
        at += 2;
        continue;
      }
      const fmt = hfReadFormatCode(text, at);
      if (fmt) {
        flush();
        hfApplyFormat(state, fmt);
        current = { ...state };
        at += fmt.next;
        continue;
      }
      buf += rest[0];
      at += 1;
    }
    flush();
    return runs;
  }
  function hfExpandText(raw, ctx) {
    return hfParseRuns(raw, ctx)
      .map((run) => (run.picture ? "" : run.text))
      .join("");
  }
  const hfPresetText = (preset) => {
    if (preset === "page") return { left: "", center: "&[페이지]", right: "" };
    if (preset === "pageTotal") return { left: "", center: "&[페이지] / &[전체 페이지 수]", right: "" };
    if (preset === "date") return { left: "", center: "", right: "&[날짜]" };
    if (preset === "time") return { left: "", center: "", right: "&[시간]" };
    if (preset === "fileName") return { left: "", center: "", right: "&[파일]" };
    if (preset === "sheetName") return { left: "", center: "", right: "&[탭]" };
    return null;
  };
  function hfSidesOf(page, which) {
    const hf = page?.headerFooter;
    if (!hf || typeof hf !== "object") return null;
    let sides = hf[which];
    const hasText = sides && ["left", "center", "right"].some((k) => String(sides[k] ?? "") !== "");
    if (!hasText) sides = hfPresetText(hf[which + "Preset"]);
    if (!sides) return null;
    const out = { left: String(sides.left ?? ""), center: String(sides.center ?? ""), right: String(sides.right ?? "") };
    return ["left", "center", "right"].some((k) => out[k] !== "") ? out : null;
  }
  function hfPictureFor(hf, which, side) {
    const variant = hf?.pictures && typeof hf.pictures === "object" ? hf.pictures[which] : null;
    const picture = variant && typeof variant === "object" ? variant[side] : null;
    if (picture && typeof picture === "object" && typeof picture.data === "string") return picture;
    return hf?.picture && typeof hf.picture === "object" && typeof hf.picture.data === "string" ? hf.picture : null;
  }
  function hfPictureImage(document, picture) {
    if (!picture?.data) return null;
    const img = document.createElement("img");
    img.className = "eo-print-hf-picture";
    img.src = "data:" + (picture.mime || "image/png") + ";base64," + picture.data;
    img.alt = "";
    const w = Math.max(1, Number(picture.widthPx) || 64);
    const h = Math.max(1, Number(picture.heightPx) || 32);
    img.style.width = px(w);
    img.style.height = px(h);
    const bright = Number(picture.brightness) || 0;
    if (bright) img.style.filter = "brightness(" + (1 + bright / 100).toFixed(2) + ")";
    return img;
  }
  function appendHeaderFooter(el, page, ctx, margin) {
    const hf = page?.headerFooter;
    if (!hf || typeof hf !== "object") return;
    const m = page?.margins;
    const headerDist = m ? m.header * MM_PER_MIL : 7.62;
    const footerDist = m ? m.footer * MM_PER_MIL : 7.62;
    const align = hf.alignWithMargins !== false;
    const leftInset = align ? margin.left : 0;
    const rightInset = align ? margin.right : 0;
    const factor = hf.scaleWithDoc === false ? 1 : Math.max(0.1, Math.min(1, ctx.scale || 1));
    const fontPt = 9 * factor;
    const keys = { header: "header", footer: "footer" };
    if (hf.firstPageDifferent && ctx.first) {
      keys.header = "firstHeader";
      keys.footer = "firstFooter";
    } else if (hf.oddEvenDifferent) {
      const even = Number(ctx.page) % 2 === 0;
      keys.header = even ? "evenHeader" : "header";
      keys.footer = even ? "evenFooter" : "footer";
    }
    const document = el.ownerDocument;
    for (const which of ["header", "footer"]) {
      const sides = hfSidesOf(page, keys[which]);
      if (!sides) continue;
      const box = document.createElement("div");
      box.className = "eo-print-hf eo-print-hf-" + which;
      box.style.left = mm(leftInset) + "mm";
      box.style.right = mm(rightInset) + "mm";
      box.style[which === "header" ? "top" : "bottom"] = mm(which === "header" ? headerDist : footerDist) + "mm";
      box.style.fontSize = fontPt.toFixed(2) + "pt";
      for (const side of ["left", "center", "right"]) {
        const span = document.createElement("span");
        for (const run of hfParseRuns(sides[side], ctx)) {
          if (run.picture) {
            const img = hfPictureImage(document, hfPictureFor(hf, keys[which], side));
            if (img) span.appendChild(img);
            continue;
          }
          const styled = Boolean(run.font || run.bold || run.italic || run.size);
          if (!styled) {
            span.appendChild(document.createTextNode(run.text));
            continue;
          }
          const inner = document.createElement("span");
          if (run.font) inner.style.fontFamily = '"' + run.font.replace(/"/g, "") + '"';
          if (run.bold) inner.style.fontWeight = "bold";
          if (run.italic) inner.style.fontStyle = "italic";
          inner.style.fontSize = ((run.size || 9) * factor).toFixed(2) + "pt";
          inner.textContent = run.text;
          span.appendChild(inner);
        }
        box.appendChild(span);
      }
      el.appendChild(box);
    }
  }

  function marginsMm(page) {
    const m = page?.margins;
    if (!m) return { top: DEFAULT_MARGIN_MM, bottom: DEFAULT_MARGIN_MM, left: DEFAULT_MARGIN_MM, right: DEFAULT_MARGIN_MM };
    return { top: m.top * MM_PER_MIL, bottom: m.bottom * MM_PER_MIL, left: m.left * MM_PER_MIL, right: m.right * MM_PER_MIL };
  }

  // The printed pages of `boxes` (1-based `{ r1, c1, r2, c2 }`), or throws when a range is too big. `cellAt(row, col)` is the
  // cell's `{ text, entry }` or null; `renderCell(td, cell)` fills a printed cell.
  function buildPages({ document, boxes, geometry, page, core, cellAt, renderCell, rules, pageClass }) {
    const paper = paperOf(page, core);
    const margin = marginsMm(page);
    const paperClass = rules.classFor(mm(paper.width), mm(paper.height));
    const boxW = (paper.width - margin.left - margin.right) * PX_PER_MM;
    const boxH = (paper.height - margin.top - margin.bottom) * PX_PER_MM;
    const headings = page?.headings === true;
    const headW = headings ? HEADING_WIDTH_PX : 0;
    const headH = headings ? HEADING_HEIGHT_PX : 0;
    const out = [];
    let cells = 0;
    for (const box of boxes) {
      cells += (box.r2 - box.r1 + 1) * (box.c2 - box.c1 + 1);
      if (cells > MAX_PRINT_CELLS) throw new Error(MSG_TOO_BIG);
      const colSizes = sizesOf(box.c1, box.c2, (c) => (geometry.colHidden(c) ? 0 : geometry.colWidth(c)));
      const rowSizes = sizesOf(box.r1, box.r2, (r) => (geometry.rowHidden(r) ? 0 : geometry.rowTop(r + 1) - geometry.rowTop(r)));
      const totalW = colSizes.reduce((a, b) => a + b, 0) + headW;
      const totalH = rowSizes.reduce((a, b) => a + b, 0) + headH;
      const scale = scaleOf(page, totalW, totalH, boxW, boxH);
      const titleRows = page?.titleRows ? [page.titleRows[0] - box.r1, page.titleRows[1] - box.r1] : null;
      const titleCols = page?.titleCols ? [page.titleCols[0] - box.c1, page.titleCols[1] - box.c1] : null;
      const inside = (t, size) => (t && t[0] >= 0 && t[1] < size ? t : null);
      const colCut = cut(colSizes, boxW / scale - headW, inside(titleCols, colSizes.length), breaksIn(page?.colBreaks, box.c1, colSizes.length));
      const rowCut = cut(rowSizes, boxH / scale - headH, inside(titleRows, rowSizes.length), breaksIn(page?.rowBreaks, box.r1, rowSizes.length));
      if (out.length + colCut.groups.length * rowCut.groups.length > MAX_PRINT_PAGES) throw new Error(MSG_TOO_BIG);
      for (const cg of colCut.groups) {
        for (const rg of rowCut.groups) {
          out.push(tilePage({ document, box, cg, rg, colSizes, rowSizes, titleRows: inside(titleRows, rowSizes.length), titleCols: inside(titleCols, colSizes.length), geometry, page, scale, margin, paperClass, pageClass, headW, headH, cellAt, renderCell }));
        }
      }
    }
    const start = Math.max(1, Number(page?.firstPageNumber) || 1);
    const now = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const base = {
      total: out.length,
      date: now.getFullYear() + "-" + pad(now.getMonth() + 1) + "-" + pad(now.getDate()),
      time: pad(now.getHours()) + ":" + pad(now.getMinutes()),
      sheet: geometry.sheetName || "Sheet1",
      file: "통합 문서1",
      path: "통합 문서1",
      scale: 1,
    };
    for (let i = 0; i < out.length; i += 1) {
      const el = out[i];
      const sc = Number(el.dataset.printScale) || 1;
      appendHeaderFooter(el, page, { ...base, page: start + i, first: i === 0, scale: sc }, margin);
    }
    return out;
  }

  // The lines a group shows: its own and, after the first group, the repeated ones before them.
  function linesOf(group, title) {
    const own = [];
    if (group.title && title) for (let i = title[0]; i <= title[1]; i += 1) own.push(i);
    for (let i = group.first; i <= group.last; i += 1) own.push(i);
    return own;
  }

  function tilePage(t) {
    const { document, box, page, scale, margin } = t;
    const el = document.createElement("div");
    el.className = t.pageClass + " " + t.paperClass + " " + PAGE_CLASS;
    el.dataset.printScale = String(scale);
    el.style.padding = [margin.top, margin.right, margin.bottom, margin.left].map((v) => mm(v) + "mm").join(" ");
    el.style.justifyContent = page?.centerH ? "center" : "flex-start";
    el.style.alignItems = page?.centerV ? "center" : "flex-start";
    const cols = linesOf(t.cg, t.titleCols);
    const rows = linesOf(t.rg, t.titleRows);
    const table = document.createElement("table");
    table.className = SHEET_CLASS + (page?.grid ? " eo-print-grid" : "");
    let width = t.headW;
    let height = t.headH;
    const colgroup = document.createElement("colgroup");
    if (t.headW > 0) colgroup.appendChild(sized(document, "col", "width", t.headW));
    for (const i of cols) {
      width += t.colSizes[i];
      if (t.colSizes[i] > 0) colgroup.appendChild(sized(document, "col", "width", t.colSizes[i]));
    }
    table.appendChild(colgroup);
    const body = document.createElement("tbody");
    if (t.headH > 0) body.appendChild(headingRow(document, cols, box, t));
    for (const i of rows) {
      if (t.rowSizes[i] <= 0) continue;
      height += t.rowSizes[i];
      const r = box.r1 + i;
      const tr = sized(document, "tr", "height", t.rowSizes[i]);
      if (t.headW > 0) tr.appendChild(heading(document, "td", String(r)));
      for (const k of cols) {
        if (t.colSizes[k] <= 0) continue;
        const td = document.createElement("td");
        const cell = t.cellAt(r, box.c1 + k);
        if (cell) t.renderCell(td, cell);
        tr.appendChild(td);
      }
      body.appendChild(tr);
    }
    table.appendChild(body);
    table.style.width = px(width);
    const holder = document.createElement("div");
    holder.className = "eo-print-sheet-box";
    holder.style.width = px(width * scale);
    holder.style.height = px(height * scale);
    if (scale !== 1) {
      table.style.transform = "scale(" + scale + ")";
      table.style.transformOrigin = "0 0";
    }
    holder.appendChild(table);
    appendChartOverlays(holder, t);
    el.appendChild(holder);
    return el;
  }

  function spanSum(sizes, fromIdx, toIdx) {
    let s = 0;
    const lo = Math.max(0, fromIdx);
    const hi = Math.min(sizes.length - 1, toIdx);
    for (let i = lo; i <= hi; i += 1) s += sizes[i];
    return s;
  }

  function appendChartOverlays(holder, t) {
    const charts = t.geometry?.charts;
    const svgApi = host.__CONSORSOFFICE_SHEET_CHART_SVG__;
    if (!Array.isArray(charts) || charts.length === 0 || !svgApi?.renderChartSvg) return;
    const { document, box, cg, rg, colSizes, rowSizes, scale, headW, headH } = t;
    const tileC1 = box.c1 + cg.first;
    const tileC2 = box.c1 + cg.last;
    const tileR1 = box.r1 + rg.first;
    const tileR2 = box.r1 + rg.last;
    const titleW = cg.title && t.titleCols ? spanSum(colSizes, t.titleCols[0], t.titleCols[1]) : 0;
    const titleH = rg.title && t.titleRows ? spanSum(rowSizes, t.titleRows[0], t.titleRows[1]) : 0;
    const ownStartX = headW + titleW;
    const ownStartY = headH + titleH;

    for (const chart of charts) {
      const a = chart?.anchor;
      if (!a) continue;
      const c1 = Math.max(1, (Number(a.fromCol) || 0) + 1);
      const r1 = Math.max(1, (Number(a.fromRow) || 0) + 1);
      const c2 = Math.max(c1, (Number(a.toCol) || 0) + 1);
      const r2 = Math.max(r1, (Number(a.toRow) || 0) + 1);
      if (r2 < tileR1 || r1 > tileR2 || c2 < tileC1 || c1 > tileC2) continue;

      const relX = c1 >= tileC1
        ? ownStartX + spanSum(colSizes, cg.first, c1 - box.c1 - 1)
        : ownStartX - spanSum(colSizes, Math.max(0, c1 - box.c1), cg.first - 1);
      const relY = r1 >= tileR1
        ? ownStartY + spanSum(rowSizes, rg.first, r1 - box.r1 - 1)
        : ownStartY - spanSum(rowSizes, Math.max(0, r1 - box.r1), rg.first - 1);
      const subX = t.geometry.colLeft && Number(a.left) >= 56
        ? Math.max(0, Math.min(48, Number(a.left) - 56 - t.geometry.colLeft(c1)))
        : 0;
      const subY = t.geometry.rowTop && Number(a.top) >= 26
        ? Math.max(0, Math.min(22, Number(a.top) - 26 - t.geometry.rowTop(r1)))
        : 0;
      const w = Math.max(180, Number(a.width) || 420);
      const h = Math.max(140, Number(a.height) || 260);
      const wrap = document.createElement("div");
      wrap.className = "eo-print-chart";
      wrap.dataset.chartId = chart.id || "";
      wrap.style.left = px((relX + subX) * scale);
      wrap.style.top = px((relY + subY) * scale);
      wrap.style.width = px(w * scale);
      wrap.style.height = px(h * scale);
      wrap.appendChild(
        svgApi.renderChartSvg({
          document,
          chart,
          sheetName: t.geometry.sheetName || "Sheet1",
          sheetDataStore: t.geometry.sheetStore || {},
          width: w,
          height: h,
          forPrint: true,
        })
      );
      holder.appendChild(wrap);
    }
  }

  function sized(document, tag, prop, size) {
    const el = document.createElement(tag);
    el.style[prop] = px(size);
    return el;
  }

  function heading(document, tag, text) {
    const el = document.createElement(tag);
    el.className = "eo-print-head";
    el.textContent = text;
    return el;
  }

  // The row of column letters above the cells.
  function headingRow(document, cols, box, t) {
    const tr = sized(document, "tr", "height", t.headH);
    if (t.headW > 0) tr.appendChild(heading(document, "td", ""));
    for (const k of cols) {
      if (t.colSizes[k] <= 0) continue;
      tr.appendChild(heading(document, "td", host.__CONSORSOFFICE_SHEET_REFS__.colName(box.c1 + k)));
    }
    return tr;
  }

  host.__CONSORSOFFICE_SHEET_PAGE_PRINT__ = { buildPages, cut, breaksIn, scaleOf, MAX_PRINT_CELLS, MAX_PRINT_PAGES, MSG_TOO_BIG };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
