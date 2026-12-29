(function (host) {
  "use strict";

  // Screen and print page overlays for watermarks and margin line numbers (`PD-421`).
  // Renders one watermark and margin line-number rail on every `.doc-page-sheet` in paged mode
  // and on every `.eo-print-doc-page` during print so multi-page documents show both consistently.

  const MAX_LINE_NUMBERS = 20000;
  const MAX_WATERMARK_CHARS = 64;
  const TWIPS_PER_PX = 15;
  const DEFAULT_LINE_GAP_PX = 18;
  const DEFAULT_LINE_HEIGHT_PX = 20;
  const NON_TEXT_TAGS = new Set(["HR", "IMG", "FIGURE", "SVG", "CANVAS", "VIDEO", "FOOTER"]);
  const WM_CLASS = "eo-page-watermark";
  const LN_RAIL_CLASS = "eo-page-linenums";
  const LN_ITEM_CLASS = "eo-line-num";
  // The page border's box (`doc-page-look.js`).
  const BORDER_CLASS = "eo-page-border";

  const meta = () => host.__CONSORSOFFICE_SAVE_DOC_META__;
  const px = (value) => Math.round(value * 100) / 100 + "px";

  function clearOverlays(container) {
    if (!container) return;
    for (const child of Array.from(container.children || [])) {
      if (child.classList?.contains(WM_CLASS) || child.classList?.contains(LN_RAIL_CLASS) || child.classList?.contains(BORDER_CLASS)) {
        child.remove();
      }
    }
  }

  function tableRowCount(el) {
    const rows = el?.querySelectorAll ? Array.from(el.querySelectorAll("tr")).filter((row) => row.dataset?.eoPgArtifact === undefined).length : 1;
    return Math.max(1, rows);
  }

  function unitLineCount(el, sliceH, lh, isFirstSlice) {
    if (sliceH > 0) return Math.max(1, Math.round(sliceH / lh));
    return isFirstSlice ? 1 : 0;
  }

  // Computes margin line numbers per page in document order, honoring start, countBy, and restart mode.
  function computeLineNumbers(plan, ln) {
    if (!plan || !ln || !plan.geo || !Array.isArray(plan.units)) return null;
    const count = Math.max(0, Number(plan.pageCount) || 0);
    if (count === 0) return null;
    const byPage = Array.from({ length: count }, () => []);
    const { geo } = plan;
    const start = Number.isInteger(ln.start) ? ln.start : 1;
    const step = Number.isInteger(ln.countBy) && ln.countBy >= 1 ? ln.countBy : 1;
    const restart = ln.restart || "newPage";
    let lineNo = start;
    let lastPage = -1;
    let sectionResetPending = false;
    let emitted = 0;

    for (const unit of plan.units) {
      if (emitted >= MAX_LINE_NUMBERS) break;
      const el = unit.el;
      if (!el || el.dataset?.eoHf !== undefined) continue;
      if (NON_TEXT_TAGS.has(el.tagName)) {
        if (el.dataset?.eoSectionBreak ?? el.dataset?.eoColTailBreak) sectionResetPending = true;
        continue;
      }
      const unitHeight = Math.max(0, Number(unit.height) || 0);
      const lh = Math.max(12, Number(unit.lh) || DEFAULT_LINE_HEIGHT_PX);
      const startPage = Math.max(0, Math.min(count - 1, Number(unit.page) || 0));
      const endPage = Math.max(startPage, Math.min(count - 1, Number(unit.endPage ?? startPage)));
      const isTable = el.tagName === "TABLE";
      const totalTableRows = isTable ? tableRowCount(el) : 0;
      let remainingTableRows = totalTableRows;

      for (let k = startPage; k <= endPage && emitted < MAX_LINE_NUMBERS; k += 1) {
        if (restart === "newPage" && k !== lastPage) {
          lineNo = start;
        }
        if (restart === "newSection" && sectionResetPending) {
          lineNo = start;
          sectionResetPending = false;
        }
        lastPage = k;
        const winTop = k * geo.pitch + geo.contentTop;
        const winBottom = winTop + geo.contentHeight;
        const sliceTop = Math.max(unit.top, winTop);
        const sliceBottom = unitHeight > 0 ? Math.min(unit.top + unitHeight, winBottom) : sliceTop + lh;
        const sliceH = Math.max(0, sliceBottom - sliceTop);
        let lines;
        if (isTable) {
          if (k === endPage) {
            lines = Math.max(0, remainingTableRows);
          } else {
            const pagesLeft = endPage - k;
            const share = unitHeight > 0 ? Math.round(totalTableRows * (sliceH / unitHeight)) : Math.ceil(remainingTableRows / (pagesLeft + 1));
            lines = remainingTableRows > pagesLeft ? Math.max(1, Math.min(remainingTableRows - pagesLeft, share)) : Math.min(1, remainingTableRows);
          }
          remainingTableRows = Math.max(0, remainingTableRows - lines);
        } else {
          lines = unitLineCount(el, sliceH, lh, k === startPage);
        }
        const stepY = isTable && lines > 0 && sliceH > 0 ? sliceH / lines : lh;
        const baseY = sliceTop - k * geo.pitch;

        for (let j = 0; j < lines && emitted < MAX_LINE_NUMBERS; j += 1) {
          const show = step === 1 || (lineNo > 0 && lineNo % step === 0) || (lineNo === 0 && start === 0);
          if (show) {
            byPage[k].push({ y: baseY + j * stepY, text: String(lineNo) });
            emitted += 1;
          }
          lineNo += 1;
        }
      }
      if (el.dataset?.eoSectionBreak ?? el.dataset?.eoColTailBreak) {
        sectionResetPending = true;
      }
    }
    return byPage;
  }

  function appendOverlaysToPage(document, pageEl, watermark, items, gapPx, border, geo) {
    host.__CONSORSOFFICE_DOC_PAGE_LOOK__?.showOn(document, pageEl, border, geo);
    if (watermark) {
      const wm = document.createElement("div");
      wm.className = WM_CLASS;
      wm.setAttribute("aria-hidden", "true");
      const style = typeof watermark === "string" ? { kind: "text", text: watermark } : watermark;
      if (style.kind === "picture") {
        const url = pageImageUrl(style.picture);
        if (url) {
          const img = document.createElement("img");
          img.className = "eo-page-watermark-image";
          img.src = url;
          img.alt = "";
          const scale = Math.max(50, Math.min(200, Number(style.scale) || 100)) / 100;
          img.dataset.scale = String(scale);
          img.style.width = `${Math.round(60 * scale)}%`;
          wm.appendChild(img);
        }
      } else {
        const wmText = document.createElement("span");
        wmText.className = "eo-page-watermark-text";
        wmText.textContent = style.text || "";
        wmText.dataset.layout = style.layout === "diagonal" ? "diagonal" : "horizontal";
        wmText.style.fontFamily = `"${style.font || "맑은 고딕"}", sans-serif`;
        wmText.style.fontSize = `${Math.max(18, Math.min(160, Number(style.size) || 60))}px`;
        wmText.style.color = style.color || "var(--ui-border)";
        if (style.translucent) wmText.style.opacity = "0.25";
        wm.appendChild(wmText);
      }
      pageEl.appendChild(wm);
    }
    if (items && items.length > 0) {
      const rail = document.createElement("div");
      rail.className = LN_RAIL_CLASS;
      rail.setAttribute("aria-hidden", "true");
      rail.style.setProperty("--pg-ln-gap", px(gapPx));
      for (const item of items) {
        const span = document.createElement("span");
        span.className = LN_ITEM_CLASS;
        span.style.top = px(item.y);
        span.textContent = item.text;
        rail.appendChild(span);
      }
      pageEl.appendChild(rail);
    }
  }

  function overlaySettings(editor) {
    const read = meta()?.readWordMeta;
    const settings = typeof read === "function" ? read(editor?.dataset?.eoWordMeta) : {};
    const text = String(editor?.dataset?.eoWatermarkText || settings.watermark || "").trim().slice(0, MAX_WATERMARK_CHARS);
    const style = settings.watermarkStyle || {};
    const picture = settings.watermarkPicture || null;
    const watermark = style.kind === "picture" && picture?.id ? { kind: "picture", picture, scale: style.scale || "100", washout: style.washout !== false }
      : text ? { kind: "text", text, layout: style.layout === "diagonal" ? "diagonal" : "horizontal", font: style.font || "맑은 고딕", size: style.size || "60", color: style.color || "", translucent: style.translucent === true } : null;
    const lineNumbers = settings.lineNumbers || null;
    const gapPx = lineNumbers && lineNumbers.distance > 0
      ? Math.round((lineNumbers.distance / TWIPS_PER_PX) * 100) / 100
      : DEFAULT_LINE_GAP_PX;
    return { watermark, lineNumbers, gapPx, pageBorder: settings.pageBorder || null, sectionSetups: settings.sectionSetups || null, pageColor: settings.pageColor || "", pageImage: settings.pageImage || null, pageFill: settings.pageFill || null, pageImageTile: settings.pageImage?.tile === true };
  }

  function gradientCss(style, c1, c2) {
    switch (style) {
      case "vertical": return "linear-gradient(to bottom, " + c1 + ", " + c2 + ")";
      case "horizontal": return "linear-gradient(to right, " + c1 + ", " + c2 + ")";
      case "diagonalDown": return "linear-gradient(to bottom right, " + c1 + ", " + c2 + ")";
      case "diagonalUp": return "linear-gradient(to top right, " + c1 + ", " + c2 + ")";
      case "corner": return "radial-gradient(circle at 0% 0%, " + c1 + ", " + c2 + ")";
      default: return "radial-gradient(circle at center, " + c1 + ", " + c2 + ")";
    }
  }

  function fillBackground(fill) {
    if (!fill || typeof fill !== "object") return null;
    if (fill.kind === "gradient") {
      const c1 = "#" + String(fill.color1 || "ffffff").toLowerCase();
      const c2 = "#" + String(fill.color2 || "000000").toLowerCase();
      return { color: c1, image: gradientCss(fill.style, c1, c2) };
    }
    if (fill.kind === "pattern") {
      const bg = "#" + String(fill.background || "ffffff").toLowerCase();
      const css = host.__CONSORSOFFICE_BORDER_STYLES__?.fillPatternCss?.("f" + fill.pattern, fill.foreground) || "";
      return { color: bg, image: css };
    }
    return null;
  }

  function pageFillCss(fill) {
    const bg = fillBackground(fill);
    return bg ? bg.image : "";
  }

  // PD-565: the page picture (a document-wide image-store entry) as a URL, or "".
  function pageImageUrl(pageImage) {
    const id = pageImage?.id;
    if (!id) return "";
    const utils = host.__CONSORSOFFICE_SHEET_UTILS__;
    if (!utils) return "";
    const url = utils.docImageUrl?.(id) || "";
    if (url) return url;
    const stored = utils.getDocImage?.(id);
    return stored?.base64 ? "data:image/" + (stored.format === "jpg" ? "jpeg" : "png") + ";base64," + stored.base64 : "";
  }

  function paintPageImage(page, url, tile) {
    if (!page?.style) return;
    if (url) {
      page.style.backgroundImage = 'url("' + url + '")';
      page.style.backgroundSize = tile ? "auto" : "100% 100%";
      page.style.backgroundRepeat = tile ? "repeat" : "no-repeat";
      page.style.backgroundPosition = tile ? "left top" : "center";
    } else {
      page.style.backgroundImage = "";
      page.style.backgroundSize = "";
      page.style.backgroundRepeat = "";
      page.style.backgroundPosition = "";
    }
  }

  function paintPageFill(page, fill) {
    const bg = fillBackground(fill);
    if (!bg) return false;
    if (page?.style) {
      const tile = fill.kind === "pattern";
      page.style.backgroundColor = bg.color;
      page.style.backgroundImage = bg.image;
      page.style.backgroundSize = tile ? "12px 12px" : "100% 100%";
      page.style.backgroundRepeat = tile ? "repeat" : "no-repeat";
      page.style.backgroundPosition = tile ? "left top" : "center";
    }
    return true;
  }

  function sectionIndicesByPage(plan, pageCount) {
    const out = new Array(pageCount).fill(0);
    if (!plan || !Array.isArray(plan.units) || pageCount === 0) return out;
    const assigned = new Array(pageCount).fill(false);
    let sec = 0;
    for (const unit of plan.units) {
      const el = unit.el;
      if (!el || el.dataset?.eoHf !== undefined) continue;
      const p0 = Math.max(0, Math.min(pageCount - 1, Number(unit.page) || 0));
      const p1 = Math.max(p0, Math.min(pageCount - 1, Number(unit.endPage ?? p0)));
      for (let k = p0; k <= p1; k += 1) {
        if (!assigned[k]) {
          out[k] = sec;
          assigned[k] = true;
        }
      }
      if (el.dataset?.eoSectionBreak ?? el.dataset?.eoColTailBreak) sec += 1;
    }
    for (let k = 1; k < pageCount; k += 1) {
      if (!assigned[k]) out[k] = out[k - 1];
    }
    return out;
  }

  function borderAppliesToPage(border, secPageIdx) {
    if (!border) return null;
    if (border.display === "firstPage" && secPageIdx !== 0) return null;
    if (border.display === "notFirstPage" && secPageIdx === 0) return null;
    return border;
  }

  function borderForPage(pageBorder, sectionSetups, secIdx, secPageIdx = 0) {
    const entry = sectionSetups?.[secIdx];
    const resolved = entry && Object.hasOwn(entry, "pageBorder") ? (entry.pageBorder || null) : (pageBorder || null);
    return borderAppliesToPage(resolved, secPageIdx);
  }

  function backgroundForPage(pageColor, sectionSetups, secIdx) {
    const entry = sectionSetups?.[secIdx];
    if (entry && Object.hasOwn(entry, "backgroundColor")) return entry.backgroundColor || "";
    return pageColor || "";
  }

  function renderSheetOverlays(editor, layer, plan) {
    if (!editor || !layer) return;
    const document = editor.ownerDocument || host.document;
    if (!document) return;
    const { watermark, lineNumbers, gapPx, pageBorder, sectionSetups, pageColor, pageImage, pageFill, pageImageTile } = overlaySettings(editor);
    const imageUrl = pageImageUrl(pageImage);
    const lnByPage = lineNumbers && plan ? computeLineNumbers(plan, lineNumbers) : null;
    const sheets = Array.from(layer.children || []);
    const pageSecs = sectionSetups ? sectionIndicesByPage(plan, sheets.length) : null;
    let prevSec = -1;
    let secPageIdx = 0;
    for (let k = 0; k < sheets.length; k += 1) {
      const sheet = sheets[k];
      clearOverlays(sheet);
      const secIdx = pageSecs ? pageSecs[k] : 0;
      secPageIdx = secIdx === prevSec ? secPageIdx + 1 : 0;
      prevSec = secIdx;
      const bg = backgroundForPage(pageColor, sectionSetups, secIdx);
      if (pageFill) {
        paintPageImage(sheet, "");
        paintPageFill(sheet, pageFill);
      } else {
        if (bg) sheet.style.backgroundColor = "#" + bg;
        else if (pageColor) sheet.style.backgroundColor = "var(--doc-paper)";
        else sheet.style.backgroundColor = "";
        paintPageImage(sheet, imageUrl, pageImageTile);
      }
      const border = pageSecs ? borderForPage(pageBorder, sectionSetups, secIdx, secPageIdx) : borderAppliesToPage(pageBorder, k);
      appendOverlaysToPage(document, sheet, watermark, lnByPage?.[k] || null, gapPx, border, plan?.geo);
    }
  }

  function renderPrintOverlays(document, editor, plan, pages) {
    if (!document || !editor || !Array.isArray(pages)) return;
    const { watermark, lineNumbers, gapPx, pageBorder, sectionSetups, pageColor: docPageColor, pageImage, pageFill, pageImageTile } = overlaySettings(editor);
    const lnByPage = lineNumbers && plan ? computeLineNumbers(plan, lineNumbers) : null;
    const pageSecs = sectionSetups ? sectionIndicesByPage(plan, pages.length) : null;
    const hyp = editor.dataset?.eoHyphenation || "";
    const hypLimit = editor.style?.getPropertyValue?.("hyphenate-limit-lines") || "";
    const printBg = Boolean(host.__CONSORSOFFICE_DOC_OPTIONS__?.printBackground?.());
    const isPages = editor.dataset?.eoDocFlavor === "pages";
    let prevSec = -1;
    let secPageIdx = 0;
    for (let k = 0; k < pages.length; k += 1) {
      const page = pages[k];
      const secIdx = pageSecs ? pageSecs[k] : 0;
      secPageIdx = secIdx === prevSec ? secPageIdx + 1 : 0;
      prevSec = secIdx;
      const entry = sectionSetups?.[secIdx];
      const hasExplicitSecBg = Boolean(entry && Object.hasOwn(entry, "backgroundColor") && entry.backgroundColor);
      const effBg = backgroundForPage(docPageColor, sectionSetups, secIdx);
      // Pages section background shows on thumbnails/print; document-wide page color follows 옵션 ▸ 표시 ▸ 배경색 및 이미지 인쇄.
      const color = (isPages && hasExplicitSecBg) ? effBg : (printBg ? effBg : "");
      if (pageFill && printBg) {
        paintPageImage(page, "");
        paintPageFill(page, pageFill);
      } else {
        if (color) page.style.backgroundColor = "#" + color;
        else page.style.backgroundColor = "";
        paintPageImage(page, printBg ? pageImageUrl(pageImage) : "", pageImageTile);
      }
      if (hyp) {
        page.dataset.eoHyphenation = hyp;
        if (hypLimit) {
          page.style.setProperty("-webkit-hyphenate-limit-lines", hypLimit);
          page.style.setProperty("hyphenate-limit-lines", hypLimit);
        }
      }
      clearOverlays(page);
      const border = pageSecs ? borderForPage(pageBorder, sectionSetups, secIdx, secPageIdx) : borderAppliesToPage(pageBorder, k);
      appendOverlaysToPage(document, page, watermark, lnByPage?.[k] || null, gapPx, border, plan?.geo);
    }
  }

  host.__CONSORSOFFICE_DOC_PAGE_OVERLAYS__ = {
    computeLineNumbers,
    sectionIndicesByPage,
    backgroundForPage,
    pageImageUrl,
    pageFillCss,
    fillBackground,
    renderSheetOverlays,
    renderPrintOverlays,
    WM_CLASS,
    LN_RAIL_CLASS,
    LN_ITEM_CLASS,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
