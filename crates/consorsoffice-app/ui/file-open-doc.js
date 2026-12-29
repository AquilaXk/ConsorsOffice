(function (host) {
  "use strict";

  // Decoded rich-document model -> editor DOM spec builders (extracted from file-open.js, PD-483).
  const textSpec = (v) => ({ t: "text", v: String(v) });
  const elSpec = (tag, children, style, attrs) => ({
    t: "el", tag, attrs: attrs || {}, data: {}, style: style || {}, children: children || [],
  });

  const SCRIPT_TAGS = { superscript: "sup", subscript: "sub" };
  const LIST_NUMBER_RE = /^(?:decimal|lowerLatin|upperLatin|lowerRoman|upperRoman|hangul):(?:dot|paren|rparen)$/;
  const PX_PER_TWIP = 1 / 15; // 1 twip = 1/20 pt, 1 pt = 4/3 px
  const EMU_PER_PX = 9525;
  const IMAGE_FORMATS = new Set(["png", "jpg"]);
  const IMAGE_ID_RE = /^[A-Za-z0-9+/=]+$/;
  const TABLE_BORDER_SIDES = [["top", "borderTop"], ["right", "borderRight"], ["bottom", "borderBottom"], ["left", "borderLeft"]];
  const noteIdOf = (raw) => {
    const check = host.__CONSORSOFFICE_DOC_NOTES__?.isNoteId;
    const valid = typeof check === "function"
      ? check(raw)
      : (typeof raw === "number" || (typeof raw === "string" && /^[0-9]+$/.test(raw)))
        && Number.isInteger(Number(raw)) && Number(raw) >= 1 && Number(raw) <= 0xffffffff;
    return valid ? Number(raw) : 0;
  };

  function twipsToPx(twips) {
    return String(Math.round(twips * PX_PER_TWIP * 1000) / 1000) + "px";
  }

  // Paragraph indents / line spacing of a decoded block as inline style (what the indent buttons
  // and ruler write) plus the exact twip values, so saving gives back the same numbers.
  function applyParagraphLayout(spec, block) {
    if (block.align === "distribute") spec.data.eoAlign = "distribute";
    const left = Number(block.leftIndentTwips);
    const right = Number(block.rightIndentTwips);
    const first = Number(block.firstLineIndentTwips);
    const spacing = Number(block.lineSpacingPercent);
    if (Number.isFinite(left) && left > 0) {
      spec.style.paddingLeft = twipsToPx(left);
      spec.data.eoLeftTwips = String(left);
    }
    if (Number.isFinite(right) && right > 0) {
      spec.style.paddingRight = twipsToPx(right);
      spec.data.eoRightTwips = String(right);
    }
    if (Number.isFinite(first) && first !== 0) {
      spec.style.textIndent = twipsToPx(first);
      spec.data.eoFirstLineTwips = String(first);
    }
    const lsApi = host.__CONSORSOFFICE_DOC_LINE_SPACING__;
    const lengthRule = lsApi?.fromJson(block);
    if (lengthRule) lsApi.applyToSpec(spec, lengthRule);
    else if (Number.isFinite(spacing) && spacing > 0) {
      spec.style.lineHeight = lsApi?.multipleCss ? lsApi.multipleCss(spacing / 100) : String(spacing / 100);
      spec.data.eoLineSpacing = String(spacing);
    }
    if (block.pageBreakBefore === true) {
      spec.data.eoBreak = "page";
      spec.style.breakBefore = "page";
    }
    if (block.keepNext === true) {
      spec.data.eoKeepNext = "1";
      spec.style.breakAfter = "avoid";
    }
    if (block.keepLines === true) {
      spec.data.eoKeepLines = "1";
      spec.style.breakInside = "avoid";
    }
    if (block.widowControl === true) {
      spec.data.eoWidow = "1";
      spec.style.orphans = "2";
      spec.style.widows = "2";
    }
    // A copy of the page frame's text shown after the body: it stays marked so a save does not write it as body text.
    if (block.frameCopy === true) spec.data.eoFrameCopy = "1";
    else if (typeof block.frameCopy === "string" && block.frameCopy) spec.data.eoFrameCopy = "s:" + block.frameCopy;
    const lvl = Number(block.listLevel);
    if (Number.isInteger(lvl) && lvl >= 1 && lvl <= 8) spec.data.eoListLevel = String(lvl);
    if (typeof block.listNumber === "string" && LIST_NUMBER_RE.test(block.listNumber)) spec.data.eoListNum = block.listNumber;
    host.__CONSORSOFFICE_DOC_TABLE_RUNS__?.applyParagraphSpacingSpec?.(spec, block, twipsToPx);
    const cols = block.columns;
    if (cols && Number.isInteger(cols.count) && cols.count >= 2 && cols.count <= 16) {
      const gap = Number.isInteger(cols.gapTwips) && cols.gapTwips >= 0 ? cols.gapTwips : 720;
      spec.data.eoCols = cols.count + "," + (cols.equal === false ? 0 : 1) + "," + gap;
      const widths = Array.isArray(cols.widthsTwips) && cols.widthsTwips.length === cols.count && cols.widthsTwips.every((v) => Number.isInteger(v) && v >= 1 && v <= 31680) ? cols.widthsTwips : null;
      const gaps = Array.isArray(cols.gapsTwips) && cols.gapsTwips.length === cols.count && cols.gapsTwips.every((v) => Number.isInteger(v) && v >= 0 && v <= 65535) ? cols.gapsTwips : null;
      if (widths && gaps) {
        spec.data.eoColWidths = widths.join(",");
        spec.data.eoColGaps = gaps.join(",");
      }
      spec.style.columnCount = String(cols.count);
      spec.style.columnGap = twipsToPx(gap);
      if (block.columnLook?.separator === true) spec.style.columnRule = "1px solid #000000";
    }
    return host.__CONSORSOFFICE_DOC_WORD_MODEL__.paragraph(spec, block, buildEditorNodes);
  }

  // A picture block: bytes live in the image store, the node carries only the id, size and alt.
  function cleanAlt(blockAlt) {
    const clean = host.__CONSORSOFFICE_A11Y_CORE__?.cleanAltText || host.__CONSORSOFFICE_SAVE_PAYLOAD_TABLE__?.cleanAltText;
    return clean ? clean(blockAlt) : String(blockAlt ?? "").replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim().slice(0, 1024);
  }

  function imageSpec(block) {
    const utils = host.__CONSORSOFFICE_SHEET_UTILS__;
    const format = String(block.format || "");
    const base64 = String(block.base64 || "");
    if (!utils || !IMAGE_FORMATS.has(format) || !IMAGE_ID_RE.test(base64)) {
      return elSpec("p", [textSpec(String(cleanAlt(block.alt) || "[그림]"))]);
    }
    const alt = cleanAlt(block.alt);
    const rawW = Number(block.widthEmu);
    const rawH = Number(block.heightEmu);
    const widthEmu = Number.isFinite(rawW) && rawW > 0 ? Math.trunc(rawW) : 0;
    const heightEmu = Number.isFinite(rawH) && rawH > 0 ? Math.trunc(rawH) : 0;
    const style = widthEmu > 0 && heightEmu > 0
      ? {
          width: Math.max(1, Math.round(widthEmu / EMU_PER_PX)) + "px",
          height: Math.max(1, Math.round(heightEmu / EMU_PER_PX)) + "px",
        }
      : {};
    const spec = elSpec("img", [], style, { class: "doc-inline-image", contenteditable: "false", title: alt });
    spec.data = {
      eoImageId: utils.registerDocImage(base64, format),
      eoImageFormat: format,
      eoImageWidthEmu: String(widthEmu),
      eoImageHeightEmu: String(heightEmu),
      eoImageAlt: alt,
      eoImageNaturalWidthPx: String(Number(block.widthPx) || 0),
      eoImageNaturalHeightPx: String(Number(block.heightPx) || 0),
    };
    return host.__CONSORSOFFICE_DOC_WORD_MODEL__.image(spec, block);
  }

  // Safe visible summary for a blocked external image: never fetches, renders as <img>, or leaks userinfo/query.
  function describeBlockedExternalTarget(target) {
    const raw = String(target || "").trim();
    const httpMatch = /^https?:\/\/([^/?#]+)/i.exec(raw);
    if (httpMatch && httpMatch[1]) {
      const authority = httpMatch[1];
      const at = authority.lastIndexOf("@");
      const hostPart = at >= 0 ? authority.slice(at + 1) : authority;
      if (hostPart) return hostPart;
    }
    return "외부 경로";
  }

  // Externally linked DOCX picture (`a:blip r:link` + `TargetMode="External"`, PD-541, PD-542):
  // renders an official desktop-office linked-image placeholder frame (top-left 24x24 source-path
  // prohibited-image icon + left-aligned error headline and redacted target summary) with zero
  // network fetching, while preserving target/size/wrap metadata for lossless DOCX save.
  const ALLOWED_EXT_IMG_WRAPS = new Set(["square", "topBottom", "behind", "front"]);
  function externalImageSpec(block) {
    const target = String(block.target || "").trim();
    const alt = cleanAlt(block.alt);
    const rawW = Number(block.widthEmu);
    const rawH = Number(block.heightEmu);
    const widthEmu = Number.isFinite(rawW) && rawW > 0 ? Math.trunc(rawW) : 0;
    const heightEmu = Number.isFinite(rawH) && rawH > 0 ? Math.trunc(rawH) : 0;
    const style = {
      width: (widthEmu > 0 ? Math.max(180, Math.min(602, Math.round(widthEmu / EMU_PER_PX))) : 320) + "px",
    };
    if (heightEmu > 0) {
      style.minHeight = Math.max(64, Math.min(480, Math.round(heightEmu / EMU_PER_PX))) + "px";
    }
    const hostSummary = describeBlockedExternalTarget(target);
    const detail = alt
      ? alt + " (" + hostSummary + ")"
      : hostSummary + " · 자동 다운로드 차단됨 (저장 시 관계 유지)";
    const icon = {
      ...elSpec("span", [], {}, { class: "eo-blocked-external-image-icon", "aria-hidden": "true" }),
      data: { icon: "image-prohibited" },
    };
    const headline = elSpec("span", [textSpec("연결된 그림을 표시할 수 없습니다.")], {}, { class: "eo-blocked-external-image-title" });
    const status = elSpec("span", [textSpec("외부 연결 그림 차단됨")], {}, { class: "eo-blocked-external-image-status" });
    const desc = elSpec("span", [textSpec(detail)], {}, { class: "eo-blocked-external-image-detail" });
    const body = elSpec("figcaption", [headline, status, desc], {}, { class: "eo-blocked-external-image-body" });
    const wrap = typeof block.wrap === "string" && ALLOWED_EXT_IMG_WRAPS.has(block.wrap) ? block.wrap : "";
    const cls = wrap ? "eo-blocked-external-image eo-wrap-" + wrap : "eo-blocked-external-image";
    const spec = elSpec("figure", [icon, body], style, {
      class: cls,
      contenteditable: "false",
      tabindex: "0",
      role: "img",
      title: "외부 연결 그림 차단됨 — " + detail,
      "aria-label": "연결된 그림을 표시할 수 없습니다. 외부 연결 그림 차단됨" + (alt ? ": " + alt : ""),
    });
    spec.data = {
      eoExtImgTarget: target,
      eoExtImgAlt: alt,
      eoExtImgWidthEmu: String(widthEmu),
      eoExtImgHeightEmu: String(heightEmu),
    };
    if (wrap) {
      spec.data.eoExtImgWrap = wrap;
    }
    return spec;
  }

  // The page-number field of a header or footer (`doc-page-frame.js`): drawn by the page, not text.
  const FIELD_MARKS = { page: "page", pages: "pages", filename: "filename" };
  const fieldSpec = (mark) => ({ ...elSpec("span", [], {}, { class: "eo-page-field", contenteditable: "false" }), data: { eoField: mark } });

  // `spec` inside the character formatting of a decoded run.
  function formatSpec(spec, run) {
    const runs = host.__CONSORSOFFICE_DOC_RUNS__;
    const fmt = runs ? runs.fromModelRun(run) : {};
    if (fmt.size || fmt.spacing || fmt.scale || fmt.position || fmt.kerning || fmt.opentype || fmt.nogrid || fmt.textfx || fmt.ucolor || fmt.tfill || fmt.tgrad || fmt.toutline || fmt.toutlinew || fmt.tglow || fmt.tshadow || fmt.treflect || fmt.font || fmt.eastfont || fmt.face || fmt.color || fmt.highlight) {
      spec = runs.buildRunSpec(fmt, [spec]);
    } else {
      [["strike", "s"], ["underline", "u"], ["italic", "em"], ["bold", "strong"]].forEach(([flag, tag]) => {
        if (run[flag] === true) spec = elSpec(tag, [spec]);
      });
    }
    const scriptTag = SCRIPT_TAGS[run.script];
    return scriptTag ? elSpec(scriptTag, [spec]) : spec;
  }

  function runSpecs(runs, noteSeq) {
    const out = [];
    const wire = host.__CONSORSOFFICE_DOC_NOTES_WIRE__;
    const pushPiece = wire ? wire.pushWrappedPiece : (target, piece) => target.push(piece);
    (runs || []).forEach((run) => {
      const cidNum = Number(run?.commentId);
      const cid = Number.isInteger(cidNum) && cidNum >= 1 ? String(cidNum) : "";
      const rev = wire ? wire.normalizeDecodedRev(run?.revision) : null;
      if (Object.hasOwn(FIELD_MARKS, run.field)) {
        pushPiece(out, formatSpec(fieldSpec(FIELD_MARKS[run.field]), run), cid, rev);
        return;
      }
      const nr = run?.noteRef;
      const noteId = nr ? noteIdOf(nr.id) : 0;
      if (nr && (nr.kind === "footnote" || nr.kind === "endnote") && noteId > 0) {
        const seq = noteSeq ? ((noteSeq[nr.kind] = (noteSeq[nr.kind] || 0) + 1)) : 1;
        const sup = {
          ...elSpec("sup", [textSpec(seq + ")")], {}, { class: "eo-note-ref", contenteditable: "false" }),
          data: { eoNoteKind: nr.kind, eoNoteId: String(noteId) },
        };
        pushPiece(out, sup, cid, rev);
        return;
      }
      if (run?.breakClearAll === true) {
        pushPiece(out, { ...elSpec("br"), data: { eoClear: "all" } }, cid, rev);
        return;
      }
      const rawText = String(run.text ?? "");
      if (rawText === "" && cid) {
        const pt = {
          ...elSpec("span", [], {}, { class: "eo-comment-range eo-comment-point", contenteditable: "false" }),
          data: { eoCommentId: cid },
        };
        pushPiece(out, pt, "", rev);
        return;
      }
      const lines = rawText.split("\n");
      lines.forEach((line, idx) => {
        if (idx > 0) pushPiece(out, elSpec("br"), cid, rev);
        if (!line) return;
        const styled = formatSpec(textSpec(line), run);
        const href = host.__CONSORSOFFICE_DOC_LINK__?.normalizeTarget(run.link);
        pushPiece(out, href ? { ...elSpec("a", [styled], {}, { href }), data: { eoLink: "1" } } : styled, cid, rev);
      });
    });
    return out;
  }

  // A safe integer: `(row << 16) | col` wraps at 32 bits, so rows 65536 apart shared a key.
  const cellKey = (row, col) => row * 2 ** 32 + col;

  // Anchors (with their spans) and covered cells of a decoded table's `merges` (PD-130). A region is
  // used only when it is inside the grid, every cell of it exists and no other region has it.
  function mergeLayout(rows, merges) {
    const anchors = new Map();
    const covered = new Set();
    (Array.isArray(merges) ? merges : []).forEach((m) => {
      const { row, col, rowSpan, colSpan } = m && typeof m === "object" ? m : {};
      const ints = [row, col, rowSpan, colSpan];
      if (!ints.every(Number.isInteger) || row < 0 || col < 0 || rowSpan < 1 || colSpan < 1) return;
      if (rowSpan * colSpan < 2 || row + rowSpan > rows.length) return;
      for (let r = row; r < row + rowSpan; r += 1) {
        for (let c = col; c < col + colSpan; c += 1) {
          if (c >= rows[r].length || anchors.has(cellKey(r, c)) || covered.has(cellKey(r, c))) return;
        }
      }
      for (let r = row; r < row + rowSpan; r += 1) {
        for (let c = col; c < col + colSpan; c += 1) covered.add(cellKey(r, c));
      }
      covered.delete(cellKey(row, col));
      anchors.set(cellKey(row, col), { rowSpan, colSpan });
    });
    return { anchors, covered };
  }

  const utf8Encoder = new TextEncoder();
  const utf8Decoder = new TextDecoder();

  function pushCellLines(out, raw, wrapFn) {
    const parts = String(raw ?? "").split("\n");
    parts.forEach((line, idx) => {
      if (idx > 0) out.push(elSpec("br"));
      if (line || parts.length === 1) out.push(wrapFn ? wrapFn(line) : textSpec(line));
    });
  }

  function cellInlineSpecs(text, cellLinks) {
    const out = [];
    if (!cellLinks || cellLinks.length === 0) {
      pushCellLines(out, text);
      return out;
    }
    const bytes = utf8Encoder.encode(text);
    let pos = 0;
    for (const link of cellLinks) {
      const s = Number(link.start);
      const e = Number(link.end);
      const href = host.__CONSORSOFFICE_DOC_LINK__?.normalizeTarget(link.url);
      if (!href || !Number.isInteger(s) || !Number.isInteger(e) || s < pos || e <= s || e > bytes.length) continue;
      if (pos < s) pushCellLines(out, utf8Decoder.decode(bytes.subarray(pos, s)));
      const piece = utf8Decoder.decode(bytes.subarray(s, e));
      pushCellLines(out, piece, (line) => ({ ...elSpec("a", [textSpec(line)], {}, { href }), data: { eoLink: "1" } }));
      pos = e;
    }
    if (pos < bytes.length || out.length === 0) pushCellLines(out, utf8Decoder.decode(bytes.subarray(pos)));
    return out;
  }

  function applyDecodedCellStyle(tdSpec, styleEntry) {
    const ts = host.__CONSORSOFFICE_DOC_TABLE_STYLE__;
    if (!ts || !styleEntry || typeof styleEntry !== "object") return;
    const rgb = ts.normalizeHex6(styleEntry.fill);
    if (rgb) {
      tdSpec.data.eoFill = rgb;
      tdSpec.style.backgroundColor = "#" + rgb;
    }
    const b = styleEntry.borders;
    if (b && typeof b === "object") {
      const slots = TABLE_BORDER_SIDES.map(([side]) => ts.normalizeEdgeSlot(b[side]));
      if (slots.some((s) => s !== "-")) {
        tdSpec.data.eoBorders = slots.join(",");
        slots.forEach((slot, idx) => {
          const css = ts.edgeToCss(slot);
          if (css) tdSpec.style[TABLE_BORDER_SIDES[idx][1]] = css;
        });
      }
    }
  }

  // A table block: merged regions as colspan/rowspan on their top-left cell, covered cells not drawn,
  // and each row's original index so a save can tell which rows of a region were deleted.
  function tableSpec(block) {
    const rows = Array.isArray(block.rows) ? block.rows.map((r) => (Array.isArray(r) ? r : [])) : [];
    const { anchors, covered } = mergeLayout(rows, block.merges);
    const linksByCell = new Map();
    (Array.isArray(block.links) ? block.links : []).forEach((l) => {
      if (!l || !Number.isInteger(l.row) || !Number.isInteger(l.col) || l.row < 0 || l.col < 0) return;
      const key = cellKey(l.row, l.col);
      let list = linksByCell.get(key);
      if (!list) {
        list = [];
        linksByCell.set(key, list);
      }
      list.push(l);
    });
    linksByCell.forEach((list) => list.sort((a, b) => Number(a.start) - Number(b.start)));
    const stylesByCell = new Map();
    (Array.isArray(block.cellStyles) ? block.cellStyles : []).forEach((s) => {
      if (s && Number.isInteger(s.row) && Number.isInteger(s.col) && s.row >= 0 && s.col >= 0) {
        stylesByCell.set(cellKey(s.row, s.col), s);
      }
    });
    const imagesByCell = new Map();
    (Array.isArray(block.cellImages) ? block.cellImages : []).forEach((im) => {
      if (!im || !Number.isInteger(im.row) || !Number.isInteger(im.col) || im.row < 0 || im.col < 0) return;
      const key = cellKey(im.row, im.col);
      let list = imagesByCell.get(key);
      if (!list) {
        list = [];
        imagesByCell.set(key, list);
      }
      list.push(im);
    });
    const parasByCell = new Map();
    (Array.isArray(block.cellParagraphs) ? block.cellParagraphs : []).forEach((cp) => {
      if (cp && Number.isInteger(cp.row) && Number.isInteger(cp.col) && cp.row >= 0 && cp.col >= 0 && Array.isArray(cp.paragraphs)) {
        parasByCell.set(cellKey(cp.row, cp.col), cp);
      }
    });
    const docTableRuns = host.__CONSORSOFFICE_DOC_TABLE_RUNS__;
    const trs = rows.map((row, r) => {
      const cells = [];
      row.forEach((cell, c) => {
        const key = cellKey(r, c);
        if (covered.has(key)) return;
        const span = anchors.get(key);
        const attrs = {};
        if (span?.colSpan > 1) attrs.colspan = String(span.colSpan);
        if (span?.rowSpan > 1) attrs.rowspan = String(span.rowSpan);
        const text = typeof cell === "string" ? cell : cell?.text ?? "";
        const cellLinks = linksByCell.get(key);
        const imgs = imagesByCell.get(key);
        const cellEntry = parasByCell.get(key);
        const built = docTableRuns?.buildCellChildrenSpecs
          ? docTableRuns.buildCellChildrenSpecs(text, cellLinks, cellEntry, imgs, { textSpec, elSpec, runSpecs, imageSpec, cellInlineSpecs })
          : (() => {
              const inlineKids = cellInlineSpecs(text, cellLinks);
              const children = imgs?.length
                ? [...(text === "" && (!cellLinks || cellLinks.length === 0) ? [] : inlineKids), ...imgs.map(imageSpec)]
                : inlineKids;
              return { children, cellStyle: {}, cellData: {} };
            })();
        const td = elSpec("td", built.children, built.cellStyle, attrs);
        if (built.cellData) Object.assign(td.data, built.cellData);
        applyDecodedCellStyle(td, stylesByCell.get(key));
        cells.push(td);
      });
      const tr = elSpec("tr", cells);
      tr.data = { eoRow: String(r) };
      return tr;
    });
    if (Array.isArray(block.colWidthsTwips) && block.colWidthsTwips.length > 0) {
      const colSpecs = [];
      let sumPx = 0;
      for (const rawW of block.colWidthsTwips) {
        const twips = Math.round(Number(rawW) || 0);
        if (twips <= 0) continue;
        const px = Math.max(1, Math.round(twips * PX_PER_TWIP));
        const col = elSpec("col", [], { width: px + "px" });
        col.data = { eoColTwips: String(twips) };
        colSpecs.push(col);
        sumPx += px;
      }
      if (colSpecs.length > 0) {
        return elSpec("table", [elSpec("colgroup", colSpecs), elSpec("tbody", trs)], { tableLayout: "fixed", width: sumPx + "px" }, { class: "doc-inline-table" });
      }
    }
    return elSpec("table", [elSpec("tbody", trs)], {}, { class: "doc-inline-table" });
  }

  // The blocks a field generates (the table of contents, a table of figures, an index) are `doc-gen-list.js`' container and
  // An envelope block (`doc-mailings-ui.js`): the sender and recipient address lines and the envelope size.
  function envelopeSpec(envelope) {
    const children = [];
    const from = String(envelope.from || "");
    if (!envelope.omitFrom && from) {
      children.push({ ...elSpec("p", [textSpec(from)], {}, { class: "eo-envelope-from" }) });
    }
    children.push({ ...elSpec("p", [textSpec(String(envelope.to || "{{성명}}"))], {}, { class: "eo-envelope-to" }) });
    const spec = elSpec("div", children, {}, { class: "eo-envelope-block" });
    spec.data.eoEnvelopeSize = String(envelope.size || "dl");
    return spec;
  }

  // paragraph specs; two blocks of different sources next to each other stay two containers.
  function buildEditorNodes(blocks) {
    const nodes = [];
    const noteSeq = { footnote: 0, endnote: 0 };
    const gen = host.__CONSORSOFFICE_DOC_GEN_LIST__;
    let openList = null;
    let openToc = null;
    let openKey = "";
    (blocks || []).forEach((block) => {
      if (block.type === "paragraph" && Number.isInteger(block.toc)) {
        if (!openToc || openKey !== gen.sourceKey(block)) {
          openToc = gen.navSpec(block, elSpec);
          openKey = gen.sourceKey(block);
          nodes.push(openToc);
        }
        openList = null;
        // The block's entry owns the link to its heading; a run's stored target (for example #_TocN) is not a second link.
        const entryRuns = (block.runs || []).map((run) => (run?.link ? { ...run, link: undefined } : run));
        openToc.children.push(gen.entrySpec(block, runSpecs(entryRuns), elSpec));
        return;
      }
      openToc = null;
      if (block.type === "paragraph" && block.envelope && typeof block.envelope === "object") {
        openList = null;
        nodes.push(envelopeSpec(block.envelope));
        return;
      }
      if (block.type === "table") {
        openList = null;
        nodes.push(host.__CONSORSOFFICE_DOC_WORD_MODEL__.table(tableSpec(block), block));
        return;
      }
      if (block.type === "image") {
        openList = null;
        nodes.push(imageSpec(block));
        return;
      }
      if (block.type === "externalImage") {
        openList = null;
        nodes.push(externalImageSpec(block));
        return;
      }
      if (block.type === "chart") {
        openList = null;
        nodes.push(host.__CONSORSOFFICE_DOC_WORD_MODEL__.chartSpec(block));
        return;
      }
      const style = block.align === "distribute" ? { textAlign: "justify", textAlignLast: "justify" } : block.align ? { textAlign: block.align } : {};
      const inline = host.__CONSORSOFFICE_DOC_WORD_MODEL__.runSpecs(block.runs, noteSeq, runSpecs);
      const withBookmark = (spec) => {
        if (Number.isInteger(block.bookmark) && block.bookmark > 0) spec.attrs.id = "eo-h-" + block.bookmark;
        return spec;
      };
      const heading = Number(block.heading) || 0;
      if (heading >= 1 && heading <= 6) {
        openList = null;
        nodes.push(withBookmark(applyParagraphLayout(elSpec("h" + heading, inline, style), block)));
      } else if (block.list === "bullet" || block.list === "ordered" || block.list === "task") {
        const tag = block.list === "ordered" ? "ol" : "ul";
        const isTask = block.list === "task";
        if (openList?.tag !== tag || (openList?.data?.eoList === "task") !== isTask) {
          openList = isTask
            ? { ...elSpec("ul", [], {}, { class: "eo-task-list" }), data: { eoList: "task" } }
            : elSpec(tag);
          nodes.push(openList);
        }
        const li = withBookmark(applyParagraphLayout(elSpec("li", inline, style), block));
        if (isTask) li.data.eoChecked = block.checked === true ? "true" : "false";
        openList.children.push(li);
      } else {
        openList = null;
        nodes.push(withBookmark(applyParagraphLayout(elSpec("p", inline, style), block)));
      }
    });
    return nodes;
  }

  // The header and footer sections (including first/even page variants and 3-zone strips) of a decoded document (`doc-page-frame.js`), after the body.
  const PAGE_FRAME_KINDS = ["header", "footer", "firstHeader", "firstFooter", "evenHeader", "evenFooter"];
  const ZONE_NAMES = ["left", "center", "right"];
  function splitDecodedZones(blocks) {
    if (!Array.isArray(blocks) || blocks.length < 2 || blocks.length > 3) return null;
    const zones = [null, null, null];
    let prev = -1;
    for (const b of blocks) {
      if (b?.type !== "paragraph" || b.heading || b.list || b.leftIndentTwips || b.rightIndentTwips || b.firstLineIndentTwips || b.lineSpacingPercent || b.lineSpacingKind || b.toc !== undefined || b.pageBreakBefore || b.keepNext || b.keepLines || b.widowControl) {
        return null;
      }
      const slot = b.align === "center" ? 1 : b.align === "right" ? 2 : (!b.align || b.align === "left") ? 0 : -1;
      if (slot <= prev) return null;
      zones[slot] = b;
      prev = slot;
    }
    return zones;
  }
  function pageFrameNodes(res) {
    return PAGE_FRAME_KINDS
      .filter((kind) => Array.isArray(res[kind]) && res[kind].length > 0)
      .map((kind) => {
        const zones = splitDecodedZones(res[kind]);
        if (!zones) {
          return { ...elSpec("section", buildEditorNodes(res[kind]), {}, { class: "eo-page-frame" }), data: { eoHf: kind } };
        }
        const children = ZONE_NAMES.map((zone, idx) => {
          const block = zones[idx];
          const p = block ? buildEditorNodes([block])[0] : elSpec("p", [elSpec("br")]);
          p.data = { ...(p.data || {}), eoZone: zone };
          p.style = { ...(p.style || {}), textAlign: zone };
          return p;
        });
        return { ...elSpec("section", children, {}, { class: "eo-page-frame" }), data: { eoHf: kind, eoHfZones: "true" } };
      });
  }

  host.__CONSORSOFFICE_FILE_OPEN_DOC__ = {
    textSpec,
    elSpec,
    buildEditorNodes,
    pageFrameNodes,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
