(function (host) {
  "use strict";

  const MAX_LINT_ISSUES = 1024;
  const MAX_SLIDE_ELEMENTS = 256;
  const DEFAULT_A4_CONTENT_W_PT = 481.89;
  const DEFAULT_A4_CONTENT_H_PT = 728.5;
  const PT_PER_PX = 0.75;
  const PT_PER_TWIP = 0.05;
  const EMU_PER_PT = 12700;
  const LINE_FACTOR = host.__CONSORSOFFICE_FONT_METRICS_DATA__?.DRAWINGML_SINGLE_LINE_FACTOR ?? 1.2;

  const KIND_LABELS = Object.freeze({
    overflow: "개체 넘침",
    overlap: "개체 겹침",
    emptyPlaceholder: "빈 자리표시자",
  });

  const DEFAULT_SLIDE_PROMPTS = new Set([
    "제목을 입력하려면 클릭하십시오",
    "부제목을 입력하려면 클릭하십시오",
    "텍스트를 입력하려면 클릭하십시오",
    "제목을 입력하십시오",
    "부제목을 입력하십시오",
    "내용을 입력하십시오",
    "click to add title",
    "click to add subtitle",
    "click to add text",
  ]);

  const SKIP_DOC_TAGS = new Set(["FOOTER", "SCRIPT", "STYLE", "BUTTON", "TEMPLATE", "NOSCRIPT"]);
  const PROP_KEYS = ["title", "subject", "author", "keywords", "comments"];

  // One left-to-right pass (PD-262), same walk as the engine's `contains_template_token`: the first
  // "}}" after an opener is remembered, and an opener whose inner text holds another "{{" hands over to it.
  function containsTemplateToken(text) {
    const str = String(text ?? "");
    let pos = 0;
    let closeCache = -1;
    for (;;) {
      const open = str.indexOf("{{", pos);
      if (open < 0) return false;
      const innerStart = open + 2;
      const close = closeCache >= innerStart ? closeCache : str.indexOf("}}", innerStart);
      if (close < 0) return false;
      closeCache = close;
      const nested = str.indexOf("{{", innerStart);
      if (nested >= 0 && nested < close) {
        pos = nested;
        continue;
      }
      const inner = str.slice(innerStart, close);
      if (!inner.includes("\n") && !inner.includes("\r")) {
        let nonWs = 0;
        for (const ch of inner) {
          if (ch.trim() !== "" && (nonWs += 1) > 64) break;
        }
        if (nonWs >= 1 && nonWs <= 64) return true;
      }
      pos = close + 2;
    }
  }

  function isDefaultSlidePrompt(trimmed) {
    return DEFAULT_SLIDE_PROMPTS.has(String(trimmed || "").toLowerCase());
  }

  function estimateWrappedLines(text, availW, fontPt) {
    const cleaned = String(text ?? "").replace(/[\r\n]+$/, "");
    const parts = cleaned.split("\n");
    let lines = 0;
    for (let i = 0; i < parts.length; i += 1) {
      const seg = parts[i].replace(/\r$/, "");
      lines += 1;
      if (!seg) continue;
      let lineW = 0;
      for (const ch of seg) {
        const code = ch.codePointAt(0) || 0;
        const cw = code <= 0x7f ? fontPt * 0.55 : fontPt;
        if (lineW > 0 && lineW + cw > availW + 1e-6) {
          lines += 1;
          lineW = cw;
        } else {
          lineW += cw;
        }
      }
    }
    return lines;
  }

  function createCollector() {
    const issues = [];
    const seen = new Set();
    const counts = { overflow: 0, overlap: 0, emptyPlaceholder: 0 };
    let truncated = false;

    function push(issue) {
      if (!issue || !KIND_LABELS[issue.kind]) return true;
      const key = String(issue.targetId || "") + "\u0000" + issue.kind;
      if (seen.has(key)) return true;
      if (issues.length >= MAX_LINT_ISSUES) {
        truncated = true;
        return false;
      }
      seen.add(key);
      counts[issue.kind] += 1;
      issues.push(issue);
      return true;
    }

    return {
      push,
      finish: (mod) => ({
        module: mod,
        issueCount: issues.length,
        overflowCount: counts.overflow,
        overlapCount: counts.overlap,
        emptyPlaceholderCount: counts.emptyPlaceholder,
        counts,
        truncated,
        issues,
      }),
    };
  }

  function lintSlides(collector) {
    const deck = host.__CONSORSOFFICE_OFFICE_PRINT__?.slideDeckState || [];
    const codec = host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__;
    const aspect = deck[0]?.aspect || "16:9";
    const stage = codec?.stageSizeOf?.(aspect) || { w: 960, h: 540 };
    const stageArea = stage.w * stage.h;

    for (let sIdx = 0; sIdx < deck.length; sIdx += 1) {
      const slide = deck[sIdx] || {};
      const slideNo = sIdx + 1;
      const els = (Array.isArray(slide.elements) ? slide.elements : []).slice(0, MAX_SLIDE_ELEMENTS);

      for (let eIdx = 0; eIdx < els.length; eIdx += 1) {
        const el = els[eIdx];
        if (!el || !el.id) continue;
        const x = Number(el.x);
        const y = Number(el.y);
        const w = Number(el.w);
        const h = Number(el.h);
        if (
          !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w) || !Number.isFinite(h)
          || x < -0.5 || y < -0.5 || x + w > stage.w + 0.5 || y + h > stage.h + 0.5
        ) {
          if (!collector.push({
            kind: "overflow",
            pageOrSlide: slideNo,
            blockIndex: null,
            slideIndex: sIdx,
            elementId: el.id,
            targetId: el.id,
            message: `슬라이드 ${slideNo} 개체 '${el.id}'가 스테이지 경계(${Math.round(stage.w)}x${Math.round(stage.h)}pt) 밖으로 벗어났습니다.`,
          })) return;
        }

        if (el.kind === "textbox") {
          const text = String(el.text ?? "");
          const trimmed = text.trim();
          if (!trimmed || isDefaultSlidePrompt(trimmed) || containsTemplateToken(text)) {
            if (!collector.push({
              kind: "emptyPlaceholder",
              pageOrSlide: slideNo,
              blockIndex: null,
              slideIndex: sIdx,
              elementId: el.id,
              targetId: el.id,
              message: `슬라이드 ${slideNo} 글상자 '${el.id}'에 미입력 또는 치환되지 않은 자리표시자가 있습니다.`,
            })) return;
          } else if (Number.isFinite(w) && Number.isFinite(h)) {
            const fontPt = Number(el.fontSizePt) > 0 ? Number(el.fontSizePt) : 18;
            const lines = estimateWrappedLines(text, Math.max(12, w - 12), fontPt);
            const estH = lines * fontPt * LINE_FACTOR;
            if (estH > h + fontPt * 0.35) {
              if (!collector.push({
                kind: "overflow",
                pageOrSlide: slideNo,
                blockIndex: null,
                slideIndex: sIdx,
                elementId: el.id,
                targetId: el.id,
                message: `슬라이드 ${slideNo} 글상자 '${el.id}' 텍스트 예상 높이(${estH.toFixed(1)}pt)가 상자 높이(${h.toFixed(1)}pt)를 초과했습니다.`,
              })) return;
            }
          }
        } else if (el.kind === "shape") {
          const text = String(el.text ?? "");
          const trimmed = text.trim();
          if (containsTemplateToken(text)) {
            if (!collector.push({
              kind: "emptyPlaceholder",
              pageOrSlide: slideNo,
              blockIndex: null,
              slideIndex: sIdx,
              elementId: el.id,
              targetId: el.id,
              message: `슬라이드 ${slideNo} 도형 '${el.id}'에 치환되지 않은 자리표시자가 있습니다.`,
            })) return;
          }
          if (trimmed && Number.isFinite(w) && Number.isFinite(h)) {
            const fontPt = Number(el.fontSizePt) > 0 ? Number(el.fontSizePt) : 16;
            const lines = estimateWrappedLines(text, Math.max(12, w - 12), fontPt);
            const estH = lines * fontPt * LINE_FACTOR;
            if (estH > h + fontPt * 0.35) {
              if (!collector.push({
                kind: "overflow",
                pageOrSlide: slideNo,
                blockIndex: null,
                slideIndex: sIdx,
                elementId: el.id,
                targetId: el.id,
                message: `슬라이드 ${slideNo} 도형 '${el.id}' 내부 텍스트가 높이(${h.toFixed(1)}pt)를 초과했습니다.`,
              })) return;
            }
          }
        } else if (el.kind === "table") {
          const rows = Array.isArray(el.rows) ? el.rows : [];
          const needH = rows.length * 16;
          if (Number.isFinite(h) && needH > h + 4) {
            if (!collector.push({
              kind: "overflow",
              pageOrSlide: slideNo,
              blockIndex: null,
              slideIndex: sIdx,
              elementId: el.id,
              targetId: el.id,
              message: `슬라이드 ${slideNo} 표 '${el.id}' 행 높이(${needH.toFixed(1)}pt)가 상자 높이(${h.toFixed(1)}pt)를 초과했습니다.`,
            })) return;
          }
          if (rows.length > 0) {
            let allEmpty = true;
            let hasToken = false;
            for (const row of rows) {
              for (const cell of Array.isArray(row) ? row : []) {
                const txt = String(cell ?? "");
                if (txt.trim()) allEmpty = false;
                if (!hasToken && containsTemplateToken(txt)) hasToken = true;
              }
            }
            if (allEmpty || hasToken) {
              if (!collector.push({
                kind: "emptyPlaceholder",
                pageOrSlide: slideNo,
                blockIndex: null,
                slideIndex: sIdx,
                elementId: el.id,
                targetId: el.id,
                message: `슬라이드 ${slideNo} 표 '${el.id}'에 빈 셀 또는 미치환 자리표시자가 있습니다.`,
              })) return;
            }
          }
        }
      }

      const boxes = [];
      for (let i = 0; i < els.length; i += 1) {
        const el = els[i];
        const x = Number(el?.x), y = Number(el?.y), w = Number(el?.w), h = Number(el?.h);
        if (!el?.id || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w) || !Number.isFinite(h)) continue;
        if (el.kind === "shape" && w * h >= stageArea * 0.9) continue;
        boxes.push({ x0: x, y0: y, x1: x + w, y1: y + h, idx: i });
      }
      boxes.sort((a, b) => (a.x0 - b.x0) || (a.idx - b.idx));
      for (let p = 0; p < boxes.length; p += 1) {
        const a = boxes[p];
        for (let q = p + 1; q < boxes.length; q += 1) {
          const b = boxes[q];
          if (b.x0 >= a.x1 - 1) break;
          const ix = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
          if (ix <= 1) continue;
          const iy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
          if (iy <= 1) continue;
          const area = ix * iy;
          if (area <= 4) continue;
          const first = els[Math.min(a.idx, b.idx)];
          const second = els[Math.max(a.idx, b.idx)];
          if (!collector.push({
            kind: "overlap",
            pageOrSlide: slideNo,
            blockIndex: null,
            slideIndex: sIdx,
            elementId: first.id,
            targetId: first.id,
            message: `슬라이드 ${slideNo} 개체 '${first.id}'와 '${second.id}'가 ${area.toFixed(1)}pt² 영역에서 겹쳤습니다.`,
          })) return;
        }
      }

      const titleText = String(slide.title ?? "");
      const lowerText = String(slide.lower ?? "");
      const bodyLines = lowerText.split(/\r?\n/).filter((line) => line.trim() !== "").length;
      const bodyChars = Array.from(lowerText).length;
      if (bodyLines > 10 || bodyChars > 500) {
        if (!collector.push({
          kind: "overflow",
          pageOrSlide: slideNo,
          blockIndex: null,
          slideIndex: sIdx,
          elementId: null,
          targetId: `slide-${slideNo}-body`,
          message: `슬라이드 ${slideNo} 본문이 허용량(${bodyLines}줄, ${bodyChars}자)을 초과해 넘칠 수 있습니다.`,
        })) return;
      }

      if (containsTemplateToken(titleText)) {
        if (!collector.push({
          kind: "emptyPlaceholder",
          pageOrSlide: slideNo,
          blockIndex: null,
          slideIndex: sIdx,
          elementId: null,
          targetId: `slide-${slideNo}-title`,
          message: `슬라이드 ${slideNo} 제목에 치환되지 않은 자리표시자가 있습니다.`,
        })) return;
      }
      if (containsTemplateToken(lowerText)) {
        if (!collector.push({
          kind: "emptyPlaceholder",
          pageOrSlide: slideNo,
          blockIndex: null,
          slideIndex: sIdx,
          elementId: null,
          targetId: `slide-${slideNo}-body`,
          message: `슬라이드 ${slideNo} 본문에 치환되지 않은 자리표시자가 있습니다.`,
        })) return;
      }

      const layout = codec?.normalizeLayout?.(slide.layout) || slide.layout || "titleAndContent";
      const hasTitle = titleText.trim() !== ""
        || els.some((e) => e?.kind === "textbox" && e.role === "title" && String(e.text || "").trim() !== "");
      const hasBody = lowerText.trim() !== ""
        || (Array.isArray(slide.insertedNodes) && slide.insertedNodes.length > 0)
        || els.length > 0;

      if ((layout === "titleSlide" || layout === "sectionHeader" || layout === "titleOnly") && !hasTitle) {
        if (!collector.push({
          kind: "emptyPlaceholder",
          pageOrSlide: slideNo,
          blockIndex: null,
          slideIndex: sIdx,
          elementId: null,
          targetId: `slide-${slideNo}-title`,
          message: `슬라이드 ${slideNo}의 제목 영역이 비어 있습니다.`,
        })) return;
      } else if (["titleAndContent", "twoColumn", "comparison", "contentWithCaption", "pictureWithCaption"].includes(layout)) {
        if (!hasTitle) {
          if (!collector.push({
            kind: "emptyPlaceholder",
            pageOrSlide: slideNo,
            blockIndex: null,
            slideIndex: sIdx,
            elementId: null,
            targetId: `slide-${slideNo}-title`,
            message: `슬라이드 ${slideNo}의 제목이 비어 있습니다.`,
          })) return;
        }
        if (!hasBody) {
          if (!collector.push({
            kind: "emptyPlaceholder",
            pageOrSlide: slideNo,
            blockIndex: null,
            slideIndex: sIdx,
            elementId: null,
            targetId: `slide-${slideNo}-body`,
            message: `슬라이드 ${slideNo}의 본문 영역이 비어 있습니다.`,
          })) return;
        }
      }
    }
  }

  function parseCssLengthPt(raw) {
    const s = String(raw || "").trim().toLowerCase();
    if (!s) return 0;
    const m = /^([\d.]+)\s*(pt|px|mm|cm|in)?$/.exec(s);
    if (!m) return 0;
    const val = Number(m[1]);
    if (!Number.isFinite(val) || val <= 0) return 0;
    const unit = m[2] || "px";
    if (unit === "pt") return val;
    if (unit === "px") return val * PT_PER_PX;
    if (unit === "mm") return (val * 72) / 25.4;
    if (unit === "cm") return (val * 72) / 2.54;
    if (unit === "in") return val * 72;
    return 0;
  }

  function isSkippedDocChild(el) {
    const tag = String(el?.tagName || "").toUpperCase();
    if (!tag || SKIP_DOC_TAGS.has(tag)) return true;
    if (el.id === "hwp-manuscript-preview") return true;
    if (el.classList?.contains("doc-table-toolbar") || el.classList?.contains("doc-page-layer")) return true;
    const ds = el.dataset;
    if (ds && (ds.eoHf !== undefined || ds.eoNotes !== undefined || ds.eoComments !== undefined)) return true;
    return typeof el.hasAttribute === "function" && el.hasAttribute("hidden");
  }

  function docContentBoundsPt(editor) {
    const savePayload = host.__CONSORSOFFICE_SAVE_PAYLOAD__;
    const frame = savePayload?.collectPageFrame?.(editor);
    if (frame?.margins) {
      const m = frame.margins;
      const isLandscape = frame.orientation === "landscape";
      const paperW = isLandscape ? 841.89 : 595.28;
      const paperH = isLandscape ? 595.28 : 841.89;
      return {
        wPt: Math.max(36, paperW - (Number(m.left) + Number(m.right)) * PT_PER_TWIP),
        hPt: Math.max(36, paperH - (Number(m.top) + Number(m.bottom)) * PT_PER_TWIP),
        frame,
      };
    }
    return { wPt: DEFAULT_A4_CONTENT_W_PT, hPt: DEFAULT_A4_CONTENT_H_PT, frame };
  }

  function tableWidthPt(tableEl) {
    const rawTwips = String(tableEl.dataset?.eoColWidths || "").trim();
    if (rawTwips) {
      const parts = rawTwips.split(",").map((v) => Number(v.trim())).filter((n) => Number.isFinite(n) && n > 0);
      if (parts.length > 0) return parts.reduce((a, b) => a + b, 0) * PT_PER_TWIP;
    }
    const cols = tableEl.querySelectorAll("col");
    if (cols.length > 0) {
      const sum = cols.reduce((acc, col) => acc + (parseCssLengthPt(col.style?.width) || parseCssLengthPt(col.getAttribute("width"))), 0);
      if (sum > 0) return sum;
    }
    const firstRow = Array.from(tableEl.querySelectorAll("tr")).find((row) => row.dataset?.eoPgArtifact === undefined);
    if (firstRow) {
      let rowSum = 0;
      for (const cell of firstRow.cells || []) {
        rowSum += parseCssLengthPt(cell.style?.width) || parseCssLengthPt(cell.getAttribute("width"));
      }
      if (rowSum > 0) return rowSum;
    }
    return parseCssLengthPt(tableEl.style?.width) || (Number(tableEl.offsetWidth) > 0 ? Number(tableEl.offsetWidth) * PT_PER_PX : 0);
  }

  function hasTableMergeCollision(tableEl) {
    const occupied = new Set();
    const rows = Array.from(tableEl.querySelectorAll("tr")).filter((row) => row.dataset?.eoPgArtifact === undefined);
    if (rows.length === 0) return false;
    const rowWidths = new Array(rows.length).fill(0);
    let hasMerge = false;
    for (let r = 0; r < rows.length; r += 1) {
      let colCursor = 0;
      for (const cell of rows[r].cells || []) {
        while (occupied.has(r + ":" + colCursor)) colCursor += 1;
        const rs = Math.max(1, Number(cell.rowSpan) || 1);
        const cs = Math.max(1, Number(cell.colSpan) || 1);
        if (rs > 1 || cs > 1) hasMerge = true;
        if (r + rs > rows.length) return true;
        for (let dr = 0; dr < rs; dr += 1) {
          rowWidths[r + dr] = Math.max(rowWidths[r + dr], colCursor + cs);
          for (let dc = 0; dc < cs; dc += 1) {
            const key = (r + dr) + ":" + (colCursor + dc);
            if (occupied.has(key)) return true;
            occupied.add(key);
          }
        }
        colCursor += cs;
      }
      while (occupied.has(r + ":" + colCursor)) colCursor += 1;
      rowWidths[r] = Math.max(rowWidths[r], colCursor);
    }
    return hasMerge && rowWidths.some((w) => w !== rowWidths[0]);
  }

  function imageSizePt(imgEl) {
    const wPt = parseCssLengthPt(imgEl.style?.width)
      || (Number(imgEl.dataset?.eoW) > 0 ? Number(imgEl.dataset.eoW) / EMU_PER_PT : 0)
      || parseCssLengthPt(imgEl.getAttribute("width"))
      || (Number(imgEl.naturalWidth) > 0 ? Number(imgEl.naturalWidth) * PT_PER_PX : 0);
    const hPt = parseCssLengthPt(imgEl.style?.height)
      || (Number(imgEl.dataset?.eoH) > 0 ? Number(imgEl.dataset.eoH) / EMU_PER_PT : 0)
      || parseCssLengthPt(imgEl.getAttribute("height"))
      || (Number(imgEl.naturalHeight) > 0 ? Number(imgEl.naturalHeight) * PT_PER_PX : 0);
    return { wPt, hPt };
  }

  function lintDocument(editor, collector) {
    const docBlocks = [];
    if (!editor) return docBlocks;
    const { wPt: contentWPt, hPt: contentHPt, frame } = docContentBoundsPt(editor);

    if (frame?.margins) {
      const m = frame.margins;
      const hasHeader = (frame.header?.length || frame.firstHeader?.length || frame.evenHeader?.length) > 0;
      if (hasHeader && Number(m.header) > Number(m.top)) {
        if (!collector.push({
          kind: "overlap",
          pageOrSlide: 1,
          blockIndex: null,
          targetId: "header",
          message: "머리말 여백이 본문 상단 여백보다 커서 본문과 겹칩니다.",
        })) return docBlocks;
      }
      const hasFooter = (frame.footer?.length || frame.firstFooter?.length || frame.evenFooter?.length) > 0;
      if (hasFooter && Number(m.footer) > Number(m.bottom)) {
        if (!collector.push({
          kind: "overlap",
          pageOrSlide: 1,
          blockIndex: null,
          targetId: "footer",
          message: "꼬리말 여백이 본문 하단 여백보다 커서 본문과 겹칩니다.",
        })) return docBlocks;
      }
    }

    let pageNo = 1;
    let blockIdx = 0;
    const flow = host.__CONSORSOFFICE_DOC_WORD_COLUMNS__?.flowBlocks?.(editor) || editor.children || [];
    for (const child of flow) {
      if (isSkippedDocChild(child)) continue;
      const idx = blockIdx++;
      docBlocks[idx] = child;
      if (idx > 0 && child.dataset?.eoBreak === "page") pageNo += 1;
      const tag = String(child.tagName || "").toUpperCase();

      if (tag === "TABLE") {
        const wPt = tableWidthPt(child);
        if (wPt > contentWPt + 1) {
          if (!collector.push({
            kind: "overflow",
            pageOrSlide: pageNo,
            blockIndex: idx,
            targetId: `table-${idx}`,
            message: `표(블록 ${idx}) 전체 열 너비(${wPt.toFixed(1)}pt)가 본문 폭(${contentWPt.toFixed(1)}pt)을 초과합니다.`,
          })) return docBlocks;
        }
        if (hasTableMergeCollision(child)) {
          if (!collector.push({
            kind: "overlap",
            pageOrSlide: pageNo,
            blockIndex: idx,
            targetId: `table-${idx}`,
            message: `표(블록 ${idx})의 병합 셀 영역이 서로 충돌합니다.`,
          })) return docBlocks;
        }
        const cells = Array.from(child.querySelectorAll("td, th")).filter((cell) => cell.closest?.("tr")?.dataset?.eoPgArtifact === undefined);
        if (cells.length > 0) {
          let allEmpty = child.querySelectorAll("img").length === 0;
          let hasToken = false;
          for (const cell of cells) {
            const txt = String(cell.textContent || "");
            if (txt.trim()) {
              allEmpty = false;
              if (!hasToken && containsTemplateToken(txt)) hasToken = true;
            }
          }
          if (allEmpty) {
            if (!collector.push({
              kind: "emptyPlaceholder",
              pageOrSlide: pageNo,
              blockIndex: idx,
              targetId: `table-${idx}`,
              message: `표(블록 ${idx})의 모든 셀이 비어 있습니다.`,
            })) return docBlocks;
          } else if (hasToken) {
            if (!collector.push({
              kind: "emptyPlaceholder",
              pageOrSlide: pageNo,
              blockIndex: idx,
              targetId: `table-${idx}`,
              message: `표(블록 ${idx}) 셀에 치환되지 않은 템플릿 자리표시자가 있습니다.`,
            })) return docBlocks;
          }
        }
        continue;
      }

      const imgs = tag === "IMG" ? [child] : child.querySelectorAll("img");
      for (const img of imgs) {
        const { wPt, hPt } = imageSizePt(img);
        if (wPt > contentWPt + 1 || hPt > contentHPt + 1) {
          if (!collector.push({
            kind: "overflow",
            pageOrSlide: pageNo,
            blockIndex: idx,
            targetId: `block-${idx}`,
            message: `그림(블록 ${idx}, ${wPt.toFixed(1)}pt)이 본문 가용 폭(${contentWPt.toFixed(1)}pt)을 초과합니다.`,
          })) return docBlocks;
          break;
        }
      }

      const text = String(child.textContent || "");
      const trimmed = text.trim();
      if (/^H[1-6]$/.test(tag) && !trimmed && imgs.length === 0) {
        if (!collector.push({
          kind: "emptyPlaceholder",
          pageOrSlide: pageNo,
          blockIndex: idx,
          targetId: `block-${idx}`,
          message: `제목 문단(블록 ${idx})이 비어 있습니다.`,
        })) return docBlocks;
      } else if (trimmed && containsTemplateToken(text)) {
        if (!collector.push({
          kind: "emptyPlaceholder",
          pageOrSlide: pageNo,
          blockIndex: idx,
          targetId: `block-${idx}`,
          message: `문단(블록 ${idx})에 치환되지 않은 템플릿 자리표시자가 있습니다.`,
        })) return docBlocks;
      }
    }
    return docBlocks;
  }

  function inspectDocPrivacy(editor) {
    if (!editor) return [];
    const meta = host.__CONSORSOFFICE_SAVE_DOC_META__;
    const settings = meta?.readWordMeta?.(editor.dataset?.eoWordMeta) || {};
    const props = settings.props || {};
    let propCount = 0;
    for (const k of PROP_KEYS) if (String(props[k] || "").trim()) propCount += 1;
    const commentItems = editor.querySelectorAll?.("section[data-eo-comments] article")?.length || 0;
    const revIds = new Set();
    for (const el of editor.querySelectorAll?.("ins[data-eo-rev-id], del[data-eo-rev-id]") || []) {
      revIds.add(String(el.dataset.eoRevId));
    }
    const reviewCount = commentItems + revIds.size;
    const hfCount = editor.querySelectorAll?.("section[data-eo-hf]")?.length || 0;
    const hasWm = Boolean(String(settings.watermark || editor.dataset?.eoWatermarkText || "").trim());
    return [
      { key: "props", label: "문서 속성 및 개인 정보", count: propCount },
      { key: "review", label: "메모 및 변경 내용", count: reviewCount },
      { key: "hfWatermark", label: "머리글, 바닥글 및 워터마크", count: hfCount + (hasWm ? 1 : 0) },
    ];
  }

  function removeDocPrivacy(doc, editor, kind) {
    if (!editor) return false;
    if (host.__CONSORSOFFICE_DOC_REVIEW_PANE__?.guardEditing?.(doc, editor)) return false;
    const meta = host.__CONSORSOFFICE_SAVE_DOC_META__;
    const runs = host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__ || host.__CONSORSOFFICE_DOC_RUNS_UI__;
    let changed = false;
    const mutate = () => {
      if (kind === "props" && meta) {
        const settings = meta.readWordMeta(editor.dataset.eoWordMeta);
        if (settings.props && PROP_KEYS.some((k) => String(settings.props[k] || "").trim())) {
          delete settings.props;
          const packed = meta.packWordMeta(settings);
          if (packed) editor.dataset.eoWordMeta = packed;
          else delete editor.dataset.eoWordMeta;
          changed = true;
        }
      } else if (kind === "review") {
        const notes = host.__CONSORSOFFICE_DOC_NOTES__;
        if (notes?.resolveRevisionsDom?.(editor, null, true)?.changed) changed = true;
        else {
          for (const el of Array.from(editor.querySelectorAll?.("ins[data-eo-rev-id], del[data-eo-rev-id]") || [])) {
            if (String(el.tagName).toUpperCase() === "INS") {
              while (el.firstChild) el.parentNode?.insertBefore(el.firstChild, el);
            }
            el.remove();
            changed = true;
          }
        }
        for (const sec of Array.from(editor.querySelectorAll?.("section[data-eo-comments]") || [])) {
          sec.remove();
          changed = true;
        }
        for (const mark of Array.from(editor.querySelectorAll?.("[data-eo-comment-id]") || [])) {
          while (mark.firstChild) mark.parentNode?.insertBefore(mark.firstChild, mark);
          mark.remove();
          changed = true;
        }
        notes?.syncCommentsDom?.(editor);
      } else if (kind === "hfWatermark") {
        for (const sec of Array.from(editor.querySelectorAll?.("section[data-eo-hf]") || [])) {
          sec.remove();
          changed = true;
        }
        if (editor.dataset?.eoFirstPage) {
          delete editor.dataset.eoFirstPage;
          changed = true;
        }
        if (editor.dataset?.eoEvenOdd) {
          delete editor.dataset.eoEvenOdd;
          changed = true;
        }
        if (meta) {
          const settings = meta.readWordMeta(editor.dataset.eoWordMeta);
          if (settings.watermark) {
            delete settings.watermark;
            const packed = meta.packWordMeta(settings);
            if (packed) editor.dataset.eoWordMeta = packed;
            else delete editor.dataset.eoWordMeta;
            changed = true;
          }
        }
        if (editor.dataset.eoWatermarkText) {
          delete editor.dataset.eoWatermarkText;
          changed = true;
        }
      }
      return { changed };
    };
    if (typeof runs?.withUndo === "function") runs.withUndo(mutate);
    else mutate();
    if (changed) {
      if (doc?.getElementById?.("doc-editor") === editor) host.__CONSORSOFFICE_DOC_PAGE_FRAME__?.sync?.();
      host.__CONSORSOFFICE_DOC_PAGES__?.schedule?.();
    }
    return changed;
  }

  const ONNARA_MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
  const ONNARA_MULTIPAGE_TABLE_MIN_ROWS = 15;
  const ONNARA_STANDARD_FONT_KEYS = new Set([
    "함초롬바탕", "함초롬돋움", "휴먼명조", "휴먼고딕", "휴먼매직체",
    "맑은고딕", "malgungothic", "바탕", "바탕체", "batang",
    "돋움", "돋움체", "dotum", "굴림", "굴림체", "gulim",
    "궁서", "궁서체", "gungsuh", "나눔고딕", "nanumgothic",
    "나눔명조", "nanummyeongjo", "본고딕", "notosanskr", "notoserifkr",
    "신명조", "견명조", "중고딕",
    "arial", "timesnewroman", "calibri", "cambria", "georgia",
    "sansserif", "serif", "monospace",
  ]);

  function normalizeOnnaraFontKey(raw) {
    return String(raw || "")
      .trim()
      .replace(/^['"]+|['"]+$/g, "")
      .toLowerCase()
      .replace(/[\s\-_]+/g, "");
  }

  function estimateDataUriBytes(src) {
    const s = String(src || "");
    if (!s.startsWith("data:")) return 0;
    const commaIdx = s.indexOf(",");
    if (commaIdx < 0) return 0;
    const meta = s.slice(0, commaIdx).toLowerCase();
    const body = s.slice(commaIdx + 1);
    return meta.includes(";base64") ? Math.floor((body.length * 3) / 4) : body.length;
  }

  function tableHasRepeatHeader(tableEl) {
    const headerRowsAttr = Number(tableEl?.dataset?.eoHeaderRows ?? tableEl?.getAttribute?.("data-eo-header-rows") ?? 0);
    if (Number.isFinite(headerRowsAttr) && headerRowsAttr > 0) return true;
    const repeatFlag = String(tableEl?.dataset?.eoRepeatHeader ?? tableEl?.getAttribute?.("data-eo-repeat-header") ?? "").toLowerCase();
    if (repeatFlag === "true" || repeatFlag === "1") return true;
    const thead = tableEl?.querySelector?.("thead");
    if (thead && (thead.querySelectorAll?.("tr")?.length || 0) > 0) return true;
    return false;
  }

  /**
   * Onnara e-approval preflight check engine (non-visual):
   * 1) 5 MiB attachment budget, 2) non-embedded non-standard font detection,
   * 3) multi-page table repeat-header check.
   */
  function lintOnnaraPreflight(editor, options = {}) {
    const maxAttachmentBytes = Number.isFinite(Number(options?.maxAttachmentBytes)) && Number(options.maxAttachmentBytes) > 0
      ? Math.floor(Number(options.maxAttachmentBytes))
      : ONNARA_MAX_ATTACHMENT_BYTES;
    const multipageTableMinRows = Number.isFinite(Number(options?.multipageTableMinRows)) && Number(options.multipageTableMinRows) >= 2
      ? Math.floor(Number(options.multipageTableMinRows))
      : ONNARA_MULTIPAGE_TABLE_MIN_ROWS;
    const embeddedKeys = new Set(
      (Array.isArray(options?.embeddedFonts) ? options.embeddedFonts : [])
        .map(normalizeOnnaraFontKey)
        .filter(Boolean),
    );

    const issues = [];
    const nonEmbeddedFonts = [];
    const missingRepeatHeaderTables = [];
    const seenFonts = new Set();
    let truncated = false;
    const pushIssue = (issue) => {
      if (issues.length >= MAX_LINT_ISSUES) {
        truncated = true;
        return false;
      }
      issues.push(issue);
      return true;
    };

    const explicitBytes = Number.isFinite(Number(options?.documentBytes)) && Number(options.documentBytes) >= 0
      ? Math.floor(Number(options.documentBytes))
      : 0;
    let inlineMediaBytes = 0;
    if (editor && typeof editor.querySelectorAll === "function") {
      for (const img of editor.querySelectorAll("img")) {
        inlineMediaBytes += estimateDataUriBytes(img.getAttribute?.("src") || img.src || "");
      }
    }
    const documentBytes = Math.max(explicitBytes, inlineMediaBytes);
    const attachmentBudgetExceeded = documentBytes > maxAttachmentBytes;
    if (attachmentBudgetExceeded) {
      const actualMb = (documentBytes / (1024 * 1024)).toFixed(2);
      const limitMb = (maxAttachmentBytes / (1024 * 1024)).toFixed(2);
      pushIssue({
        kind: "attachmentSizeExceeded",
        blockIndex: null,
        targetId: "attachment-size",
        message: `문서 크기(${actualMb}MB, ${documentBytes}바이트)가 온나라 전자결재 첨부 한도(${limitMb}MB, ${maxAttachmentBytes}바이트)를 초과했습니다.`,
      });
    }

    const inspectFontList = (rawFontSpec, blockIndex) => {
      const raw = String(rawFontSpec || "").trim();
      if (!raw) return true;
      const primary = raw.split(",")[0].trim().replace(/^['"]+|['"]+$/g, "");
      if (!primary || primary.startsWith("+")) return true;
      const key = normalizeOnnaraFontKey(primary);
      if (!key || ONNARA_STANDARD_FONT_KEYS.has(key) || embeddedKeys.has(key)) return true;
      if (seenFonts.has(key)) return true;
      seenFonts.add(key);
      nonEmbeddedFonts.push(primary);
      return pushIssue({
        kind: "nonEmbeddedFont",
        blockIndex,
        targetId: Number.isInteger(blockIndex) ? `font-block-${blockIndex}` : "font-doc",
        message: `미포함 비표준 글꼴('${primary}')이 사용되었습니다. 온나라 전자결재 호환을 위해 글꼴을 포함하거나 표준 글꼴(함초롬바탕·맑은 고딕 등)로 변경하세요.`,
      });
    };

    if (Array.isArray(options?.fonts)) {
      for (const f of options.fonts) {
        if (!inspectFontList(f, null)) break;
      }
    }

    if (editor && !truncated) {
      const flow = host.__CONSORSOFFICE_DOC_WORD_COLUMNS__?.flowBlocks?.(editor) || editor.children || [];
      let blockIdx = 0;
      for (const child of flow) {
        if (isSkippedDocChild(child)) continue;
        const idx = blockIdx++;
        const fontCandidates = [
          child.style?.fontFamily,
          child.dataset?.eoFont,
          child.getAttribute?.("face"),
        ];
        for (const fc of fontCandidates) {
          if (!inspectFontList(fc, idx)) break;
        }
        if (truncated) break;
        if (typeof child.querySelectorAll === "function") {
          for (const sub of child.querySelectorAll("[style], [data-eo-font], font[face]")) {
            const subFont = sub.style?.fontFamily || sub.dataset?.eoFont || sub.getAttribute?.("face") || "";
            if (!inspectFontList(subFont, idx)) break;
          }
        }
        if (truncated) break;
        const tag = String(child.tagName || "").toUpperCase();
        if (tag === "TABLE") {
          const rows = Array.from(child.querySelectorAll?.("tr") || []).filter(
            (row) => row.dataset?.eoPgArtifact === undefined,
          );
          if (rows.length >= multipageTableMinRows && !tableHasRepeatHeader(child)) {
            missingRepeatHeaderTables.push(idx);
            if (!pushIssue({
              kind: "missingRepeatHeader",
              blockIndex: idx,
              targetId: `table-${idx}`,
              message: `다중 쪽 표(블록 ${idx}, ${rows.length}행)에 제목 행 반복(header_rows)이 설정되지 않았습니다.`,
            })) break;
          }
        }
      }
    }

    return {
      ok: issues.length === 0,
      documentBytes,
      maxAttachmentBytes,
      attachmentBudgetExceeded,
      nonEmbeddedFonts,
      missingRepeatHeaderTables,
      issueCount: issues.length,
      truncated,
      issues,
    };
  }

  host.__CONSORSOFFICE_LAYOUT_LINT_ENGINE__ = {
    KIND_LABELS,
    ONNARA_MAX_ATTACHMENT_BYTES,
    ONNARA_MULTIPAGE_TABLE_MIN_ROWS,
    containsTemplateToken,
    createCollector,
    lintSlides,
    lintDocument,
    lintOnnaraPreflight,
    inspectDocPrivacy,
    removeDocPrivacy,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
