(function (host) {
  "use strict";

  // How the DOC-style features of PD-395 are kept in the editor, and the two directions between that and the engine's
  // document JSON (`convert_structured_word.rs`):
  //  - a field (date, time, cross reference, caption number) is an inline `span.eo-field-code[data-eo-field-code]` that the
  //    caret cannot enter; its text is the result the file shows;
  //  - a bookmark is a pair of empty inline markers `span[data-eo-bookmark-start]` and `span[data-eo-bookmark-end]`
  //    (the editor shows them as brackets when the format marks are on), so a bookmark may cross blocks and overlap another;
  //  - a caption paragraph has `data-eo-caption`, a paragraph that ends a section has `data-eo-section-break`;
  //  - a table's `data-eo-header-rows` is the number of rows from the top that repeat on every page.
  // Open side: `runSpecs` (wraps the runs that are fields or bookmarks), `paragraph`, `table`. Save side: `carry`,
  // `sameMarks`, `applyMarks`, `bookmarkRun`, `paragraphFlags`, `tableFlags`.

  const FIELD_CLASS = "eo-field-code";
  const SECTION_BREAKS = ["nextPage", "continuous", "evenPage", "oddPage"];
  // The same names as `safe_bookmark_name` in the engine (Rust `char::is_alphabetic` and `is_alphanumeric`: the Alphabetic
  // property, which holds the combining marks that are part of a letter, and the numbers), so a name the page accepts is saved.
  const NAME_RE = /^[\p{Alphabetic}_][\p{Alphabetic}\p{N}_]{0,39}$/u;
  // The engine keeps an instruction of at most 256 bytes (`MAX_FIELD_CODE_BYTES`), so the page counts bytes too.
  const MAX_FIELD_CODE = 256;
  const UTF8_ENCODER = typeof TextEncoder === "function" ? new TextEncoder() : null;
  const utf8Bytes = (text) => (UTF8_ENCODER ? UTF8_ENCODER.encode(text).length : String(text).length * 3);

  const el = (tag, attrs, data, children) => ({ t: "el", tag, attrs: attrs || {}, data: data || {}, style: {}, children: children || [] });

  const isBookmarkName = (name) => NAME_RE.test(String(name ?? "")) && !String(name).startsWith("_Toc") && name !== "_GoBack";
  // A citation (`CITATION tag \l 1042`, PD-457) names a source by its tag: a word of 1 to 40 letters, digits, underscores and hyphens.
  const CITATION_TAG_RE = /^[\p{L}\p{N}_-]{1,40}$/u;
  const FIELD_VERBS = new Set(["DATE", "TIME", "REF", "SEQ", "PAGEREF", "XE", "TA", "TC", "CITATION"]);
  const isFieldCode = (code) => {
    if (typeof code !== "string" || code.length === 0 || code.length > MAX_FIELD_CODE || utf8Bytes(code) > MAX_FIELD_CODE) return false;
    if (/\p{Cc}/u.test(code)) return false;
    const words = code.trim().split(/\s+/);
    const verb = String(words[0] ?? "").toUpperCase();
    if (!FIELD_VERBS.has(verb)) return false;
    if ((verb === "PAGEREF" || verb === "REF") && !isBookmarkName(words[1])) return false;
    if (verb === "CITATION" && !CITATION_TAG_RE.test(words[1] ?? "")) return false;
    return true;
  };

  // ---- open: the decoded document to editor specs

  const fieldSpec = (code, children) => el("span", { class: FIELD_CLASS, contenteditable: "false" }, { eoFieldCode: code }, children);
  const markerSpec = (kind, name) => el("span", { class: "eo-bookmark-" + kind, contenteditable: "false" }, kind === "start" ? { eoBookmarkStart: name } : { eoBookmarkEnd: name });

  // The specs of `runs`: the runs that are fields or open or close a bookmark are made one at a time and wrapped; the others go
  // to `base` together, as before (revision and comment wrappers span runs).
  function runSpecs(runs, noteSeq, base) {
    const isMath = (run) => {
      if (typeof run?.math !== "string" || !run.math.startsWith("<m:oMath")) return false;
      const conv = host.__CONSORSOFFICE_DOC_MATH_CONVERT__;
      return conv?.withinBounds ? conv.withinBounds(run.math) : true;
    };
    const isForm = (run) => Boolean(run?.formControl && typeof run.formControl === "object");
    const special = (run) => isFieldCode(run?.fieldCode) || isBookmarkName(run?.bookmarkStart) || isBookmarkName(run?.bookmarkEnd) || isMath(run) || isForm(run);
    if (!Array.isArray(runs) || !runs.some(special)) return base(runs, noteSeq);
    const out = [];
    let plain = [];
    const flush = () => {
      if (plain.length > 0) out.push(...base(plain, noteSeq));
      plain = [];
    };
    for (const run of runs) {
      if (!special(run)) {
        plain.push(run);
        continue;
      }
      flush();
      if (isMath(run)) {
        out.push(host.__CONSORSOFFICE_DOC_WORD_BLOCKS__.mathSpec(run));
        continue;
      }
      if (isForm(run)) {
        const fcSpec = host.__CONSORSOFFICE_DOC_FORM_CONTROLS__?.formControlSpec(run);
        if (fcSpec) { out.push(fcSpec); continue; }
      }
      if (isBookmarkName(run.bookmarkStart)) out.push(markerSpec("start", run.bookmarkStart));
      const pieces = base([{ ...run, fieldCode: undefined, bookmarkStart: undefined, bookmarkEnd: undefined }], noteSeq);
      out.push(...(isFieldCode(run.fieldCode) ? [fieldSpec(run.fieldCode.trim(), pieces)] : pieces));
      if (isBookmarkName(run.bookmarkEnd)) out.push(markerSpec("end", run.bookmarkEnd));
    }
    flush();
    return out;
  }

  // The caption and the section break of a decoded paragraph.
  function paragraph(spec, block, buildNodes) {
    if (block.caption === true) {
      spec.attrs.class = [spec.attrs.class, "eo-caption"].filter(Boolean).join(" ");
      spec.data.eoCaption = "1";
      // The link target a table of figures points at (`doc-figures.js`).
      if (Number.isInteger(block.bookmark) && block.bookmark > 0) spec.attrs.id = "eo-h-" + block.bookmark;
    }
    if (SECTION_BREAKS.includes(block.sectionBreak)) spec.data.eoSectionBreak = block.sectionBreak;
    return host.__CONSORSOFFICE_DOC_WORD_BLOCKS__.paragraph(spec, block, buildNodes);
  }

  const table = (spec, block) => {
    if (Number.isInteger(block.headerRows) && block.headerRows > 0) spec.data.eoHeaderRows = String(block.headerRows);
    const label = block.labelSheet && typeof block.labelSheet === "object" ? block.labelSheet : null;
    if (label) {
      spec.attrs.class = [spec.attrs.class, "eo-label-sheet"].filter(Boolean).join(" ");
      spec.data.eoLabelPreset = String(label.preset || "2x5");
      if (label.preset === "custom") {
        const rows = Math.max(1, Math.trunc(Number(label.rows) || 5));
        const cols = Math.max(1, Math.trunc(Number(label.cols) || 2));
        const widthMm = Number(label.widthMm) || 90;
        const heightMm = Number(label.heightMm) || 40;
        const marginMm = Number.isFinite(Number(label.marginMm)) ? Number(label.marginMm) : 10;
        spec.data.eoLabelRows = String(rows);
        spec.data.eoLabelCols = String(cols);
        spec.data.eoLabelWidthMm = String(widthMm);
        spec.data.eoLabelHeightMm = String(heightMm);
        spec.data.eoLabelMarginMm = String(marginMm);
        spec.style = { ...(spec.style || {}), width: cols * widthMm + "mm" };
        const colgroup = { t: "el", tag: "colgroup", attrs: {}, data: {}, style: {}, children: [] };
        for (let c = 0; c < cols; c += 1) {
          colgroup.children.push({ t: "el", tag: "col", attrs: {}, data: {}, style: { width: widthMm + "mm" }, children: [] });
        }
        spec.children = [colgroup, ...(spec.children || [])];
        const body = (spec.children || []).find((c) => c.tag === "tbody");
        for (const tr of body?.children || []) {
          if (tr.tag !== "tr") continue;
          for (const td of tr.children || []) {
            if (td.tag === "td") td.style = { ...(td.style || {}), height: heightMm + "mm" };
          }
        }
      }
    }
    return spec;
  };

  // ---- save: the editor to the payload

  // The field and the bookmark an element sets on the runs inside it (the innermost wins).
  function carry(node, outer, next) {
    const code = node.dataset?.eoFieldCode;
    next.fieldCode = typeof code === "string" && isFieldCode(code) ? code.trim() : outer.fieldCode;
  }

  const sameMarks = (a, b) => a.fieldCode === b.fieldCode;

  function applyMarks(run, fmt) {
    if (fmt.fieldCode) run.fieldCode = fmt.fieldCode;
  }

  // The empty run a bookmark marker stands for: `{ text: "", bookmarkStart }` or `{ text: "", bookmarkEnd }`.
  function bookmarkRun(node) {
    const start = node.dataset?.eoBookmarkStart;
    const end = node.dataset?.eoBookmarkEnd;
    if (isBookmarkName(start)) return { text: "", bookmarkStart: start, _keepEmpty: true };
    if (isBookmarkName(end)) return { text: "", bookmarkEnd: end, _keepEmpty: true };
    return null;
  }

  // `caption` and `sectionBreak` of a paragraph element.
  function paragraphFlags(node, collect) {
    const kind = node.dataset?.eoSectionBreak;
    return {
      caption: node.dataset?.eoCaption === "1",
      sectionBreak: SECTION_BREAKS.includes(kind) ? kind : undefined,
      blocks: host.__CONSORSOFFICE_DOC_WORD_BLOCKS__.paragraphKeys(node, collect),
    };
  }

  const tableFlags = (node) => {
    const rows = Number(node.dataset?.eoHeaderRows);
    return Number.isInteger(rows) && rows > 0 ? { headerRows: rows } : {};
  };

  // ---- pictures: wrap, crop and rotation (the data of `img.doc-inline-image`; the engine keeps the same three)

  const IMAGE_WRAPS = ["inline", "square", "topBottom", "behind", "front"];
  const MASK_SHAPES = ["ellipse", "roundRect", "triangle", "diamond", "star5", "hexagon", "rtTriangle", "freeform", "customPolygon"];
  const CUSTOM_MASK_SHAPES = new Set(["freeform", "customPolygon"]);
  const DEFAULT_CUSTOM_MASK_POINTS = Object.freeze({
    freeform: "14,12 42,4 76,10 94,34 88,72 64,94 26,90 6,62",
    customPolygon: "50,0 100,38 82,100 18,100 0,38",
  });
  const MAX_MASK_POINTS = 64;
  const MIN_MASK_POINTS = 3;
  const MASK_POINT_RE = /^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/;

  function sanitizeCustomMaskPoints(raw) {
    if (typeof raw !== "string") return "";
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > 1024 || /[;()'"<>\\]/.test(trimmed)) return "";
    const tokens = trimmed.split(/\s+/);
    if (tokens.length < MIN_MASK_POINTS || tokens.length > MAX_MASK_POINTS) return "";
    const out = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const m = MASK_POINT_RE.exec(tokens[i]);
      if (!m) return "";
      const x = Number(m[1]);
      const y = Number(m[2]);
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 100 || y < 0 || y > 100) return "";
      out.push(`${Math.round(x * 10) / 10},${Math.round(y * 10) / 10}`);
    }
    return out.join(" ");
  }

  function maskPointsToClipPath(pointsStr) {
    const clean = sanitizeCustomMaskPoints(pointsStr);
    if (!clean) return "";
    const pairs = clean.split(" ").map((pair) => {
      const [x, y] = pair.split(",");
      return `${x}% ${y}%`;
    });
    return `polygon(${pairs.join(", ")})`;
  }

  const MASK_CLIP_PATHS = Object.freeze({
    ellipse: "ellipse(50% 50% at 50% 50%)",
    roundRect: "inset(0% round 14%)",
    triangle: "polygon(50% 0%, 100% 100%, 0% 100%)",
    diamond: "polygon(50% 0%, 100% 50%, 50% 100%, 0% 50%)",
    star5: "polygon(50% 0%, 61% 35%, 98% 35%, 68% 57%, 79% 91%, 50% 70%, 21% 91%, 32% 57%, 2% 35%, 39% 35%)",
    hexagon: "polygon(25% 0%, 75% 0%, 100% 50%, 75% 100%, 25% 100%, 0% 50%)",
    rtTriangle: "polygon(0% 0%, 100% 100%, 0% 100%)",
    freeform: maskPointsToClipPath(DEFAULT_CUSTOM_MASK_POINTS.freeform),
    customPolygon: maskPointsToClipPath(DEFAULT_CUSTOM_MASK_POINTS.customPolygon),
  });
  const MAX_CROP_SIDE = 99000;
  const MAX_POS_EMU = 20000000;
  const MAX_Z_INDEX = 10000;
  const MAX_GROUP_ID = 256;
  const EMU_PER_PX = 9525;
  const isCropSide = (v) => Number.isInteger(v) && v >= 0 && v <= MAX_CROP_SIDE;
  const parsePosEmu = (raw) => {
    if (raw === undefined || raw === null || raw === "") return undefined;
    const n = Number(raw);
    return Number.isInteger(n) && n >= -MAX_POS_EMU && n <= MAX_POS_EMU ? n : undefined;
  };
  const parseZIndex = (raw) => {
    if (raw === undefined || raw === null || raw === "") return undefined;
    const n = Number(raw);
    return Number.isInteger(n) && n !== 0 && n >= -MAX_Z_INDEX && n <= MAX_Z_INDEX ? n : undefined;
  };
  const parseGroupId = (raw) => {
    if (raw === undefined || raw === null || raw === "") return undefined;
    const n = Number(raw);
    return Number.isInteger(n) && n >= 1 && n <= MAX_GROUP_ID ? n : undefined;
  };

  // The layout a picture element holds, each part checked; a part that is not valid reads as its default.
  function imageLayoutOf(node) {
    const data = node.dataset || {};
    const wrap = IMAGE_WRAPS.includes(data.eoImageWrap) ? data.eoImageWrap : "inline";
    const sides = String(data.eoImageCrop ?? "").split(",").map(Number);
    const [left, top, right, bottom] = sides;
    const valid = sides.length === 4 && sides.every(isCropSide) && left + right <= MAX_CROP_SIDE && top + bottom <= MAX_CROP_SIDE;
    const rotation = Number(data.eoImageRotation);
    const flipH = data.eoImageFlipH === "1";
    const flipV = data.eoImageFlipV === "1";
    const posXEmu = wrap === "inline" ? undefined : parsePosEmu(data.eoImagePosX);
    const posYEmu = wrap === "inline" ? undefined : parsePosEmu(data.eoImagePosY);
    const maskShape = MASK_SHAPES.includes(data.eoImageMask) ? data.eoImageMask : undefined;
    const maskPoints = maskShape && CUSTOM_MASK_SHAPES.has(maskShape)
      ? (sanitizeCustomMaskPoints(data.eoImageMaskPoints) || undefined)
      : undefined;
    const zIndex = parseZIndex(data.eoObjZ);
    const locked = data.eoObjLocked === "1";
    const hidden = data.eoObjHidden === "1";
    const groupId = parseGroupId(data.eoObjGroup);
    return {
      wrap,
      crop: valid ? { left, top, right, bottom } : { left: 0, top: 0, right: 0, bottom: 0 },
      rotation: Number.isInteger(rotation) && rotation > 0 && rotation < 360 ? rotation : 0,
      ...(flipH ? { flipH: true } : {}),
      ...(flipV ? { flipV: true } : {}),
      ...(posXEmu !== undefined ? { posXEmu } : {}),
      ...(posYEmu !== undefined ? { posYEmu } : {}),
      ...(maskShape ? { maskShape } : {}),
      ...(maskPoints ? { maskPoints } : {}),
      ...(zIndex !== undefined ? { zIndex } : {}),
      ...(locked ? { locked: true } : {}),
      ...(hidden ? { hidden: true } : {}),
      ...(groupId !== undefined ? { groupId } : {}),
    };
  }

  // The payload keys of a picture (`wrap`, `crop`, `rotation`, `posXEmu`, `posYEmu`, arrange): only what differs from default.
  function imageFlags(node) {
    const { wrap, crop, rotation, flipH, flipV, posXEmu, posYEmu, maskShape, maskPoints, zIndex, locked, hidden, groupId } = imageLayoutOf(node);
    const out = {};
    if (wrap !== "inline") out.wrap = wrap;
    if (crop.left || crop.top || crop.right || crop.bottom) out.crop = crop;
    if (rotation) out.rotation = rotation;
    if (flipH) out.flipH = true;
    if (flipV) out.flipV = true;
    if (posXEmu !== undefined) out.posXEmu = posXEmu;
    if (posYEmu !== undefined) out.posYEmu = posYEmu;
    if (maskShape) out.maskShape = maskShape;
    if (maskPoints) out.maskPoints = maskPoints;
    if (zIndex !== undefined) out.zIndex = zIndex;
    if (locked) out.locked = true;
    if (hidden) out.hidden = true;
    if (groupId !== undefined) out.groupId = groupId;
    return out;
  }

  const permille = (v) => String(Math.round(v) / 1000) + "%";

  // How a layout looks in the editor: wrap class, crop/mask clipPath, rotation transform, zIndex, visibility, lock, and floating offset.
  function imageVisual(layout) {
    const { wrap, crop, rotation, flipH, flipV, posXEmu, posYEmu, maskShape, maskPoints, zIndex, locked, hidden } = layout;
    const cut = crop.left || crop.top || crop.right || crop.bottom;
    const customClip = maskShape && CUSTOM_MASK_SHAPES.has(maskShape) && maskPoints
      ? maskPointsToClipPath(maskPoints)
      : "";
    const clipPath = maskShape
      ? (customClip || MASK_CLIP_PATHS[maskShape] || "")
      : cut
        ? "inset(" + [crop.top, crop.right, crop.bottom, crop.left].map(permille).join(" ") + ")"
        : "";
    const parts = [];
    if (rotation) parts.push("rotate(" + rotation + "deg)");
    if (flipH) parts.push("scaleX(-1)");
    if (flipV) parts.push("scaleY(-1)");
    return {
      className:
        "doc-inline-image"
        + (wrap === "inline" ? "" : " eo-wrap-" + wrap)
        + (hidden ? " eo-doc-obj-hidden" : "")
        + (locked ? " eo-doc-obj-locked" : ""),
      transform: parts.join(" "),
      clipPath,
      marginLeft: wrap !== "inline" && posXEmu !== undefined ? Math.round(posXEmu / EMU_PER_PX) + "px" : "",
      marginTop: wrap !== "inline" && posYEmu !== undefined ? Math.round(posYEmu / EMU_PER_PX) + "px" : "",
      zIndex: zIndex !== undefined ? String(zIndex) : "",
    };
  }

  // The data of a layout on a picture element or a spec (`target.dataset` / `spec.data`); the defaults leave no data.
  function imageData(layout) {
    const data = {};
    const { wrap, crop, rotation, flipH, flipV, posXEmu, posYEmu, maskShape, maskPoints, zIndex, locked, hidden, groupId } = layout;
    if (wrap !== "inline") data.eoImageWrap = wrap;
    if (crop.left || crop.top || crop.right || crop.bottom) data.eoImageCrop = [crop.left, crop.top, crop.right, crop.bottom].join(",");
    if (rotation) data.eoImageRotation = String(rotation);
    if (flipH) data.eoImageFlipH = "1";
    if (flipV) data.eoImageFlipV = "1";
    if (wrap !== "inline" && posXEmu !== undefined) data.eoImagePosX = String(posXEmu);
    if (wrap !== "inline" && posYEmu !== undefined) data.eoImagePosY = String(posYEmu);
    if (maskShape) data.eoImageMask = maskShape;
    if (maskShape && CUSTOM_MASK_SHAPES.has(maskShape) && maskPoints) {
      const cleanPts = sanitizeCustomMaskPoints(maskPoints);
      if (cleanPts) data.eoImageMaskPoints = cleanPts;
    }
    if (zIndex !== undefined) data.eoObjZ = String(zIndex);
    if (locked) data.eoObjLocked = "1";
    if (hidden) data.eoObjHidden = "1";
    if (groupId !== undefined) data.eoObjGroup = String(groupId);
    return data;
  }

  // The layout of a decoded picture block on its spec.
  function image(spec, block) {
    const crop = block.crop && typeof block.crop === "object" ? block.crop : {};
    const holder = {
      dataset: {
        eoImageWrap: block.wrap,
        eoImageCrop: [crop.left ?? 0, crop.top ?? 0, crop.right ?? 0, crop.bottom ?? 0].join(","),
        eoImageRotation: String(block.rotation ?? 0),
        ...(block.flipH ? { eoImageFlipH: "1" } : {}),
        ...(block.flipV ? { eoImageFlipV: "1" } : {}),
        ...(block.posXEmu !== undefined ? { eoImagePosX: String(block.posXEmu) } : {}),
        ...(block.posYEmu !== undefined ? { eoImagePosY: String(block.posYEmu) } : {}),
        ...(block.maskShape ? { eoImageMask: String(block.maskShape) } : {}),
        ...(block.maskPoints ? { eoImageMaskPoints: String(block.maskPoints) } : {}),
        ...(block.zIndex !== undefined ? { eoObjZ: String(block.zIndex) } : {}),
        ...(block.locked ? { eoObjLocked: "1" } : {}),
        ...(block.hidden ? { eoObjHidden: "1" } : {}),
        ...(block.groupId !== undefined ? { eoObjGroup: String(block.groupId) } : {}),
      },
    };
    const layout = imageLayoutOf(holder);
    Object.assign(spec.data, imageData(layout));
    const visual = imageVisual(layout);
    spec.attrs.class = visual.className;
    if (visual.transform) spec.style.transform = visual.transform;
    if (visual.clipPath) spec.style.clipPath = visual.clipPath;
    if (visual.marginLeft) spec.style.marginLeft = visual.marginLeft;
    if (visual.marginTop) spec.style.marginTop = visual.marginTop;
    if (visual.zIndex) spec.style.zIndex = visual.zIndex;
    return spec;
  }

  function chartSpec(block) {
    const chartType = String(block.chartType || "column");
    const title = String(block.title || "차트");
    const legend = String(block.legend || "right");
    const categories = Array.isArray(block.categories) ? block.categories.map((c) => String(c ?? "")) : [];
    const series = Array.isArray(block.series)
      ? block.series.map((s) => ({
          name: String(s?.name ?? "계열"),
          values: Array.isArray(s?.values) ? s.values.map((v) => (Number.isFinite(Number(v)) ? Number(v) : 0)) : [],
        }))
      : [];
    const rawCats = categories.join(", ");
    const rawSeries = series.map((s) => s.name + ": " + categories.map((_, i) => String(s.values[i] ?? 0)).join(", ")).join("\n");
    const data = {
      eoChart: chartType,
      eoChartTitle: title,
      eoChartLegend: legend,
      eoChartCats: rawCats,
      eoChartSeries: rawSeries,
      eoChartJson: JSON.stringify({ categories, series }),
    };
    const attrs = { class: "eo-doc-chart" };
    const cleanAlt = host.__CONSORSOFFICE_A11Y_CORE__?.cleanAltText || host.__CONSORSOFFICE_SAVE_PAYLOAD_TABLE__?.cleanAltText;
    const alt = cleanAlt ? cleanAlt(block.alt) : String(block.alt ?? "").replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim().slice(0, 1024);
    if (alt) {
      data.eoAlt = alt;
      attrs["aria-label"] = alt;
    }
    if (Number.isInteger(block.widthEmu) && block.widthEmu > 0) data.eoChartWEmu = String(block.widthEmu);
    if (Number.isInteger(block.heightEmu) && block.heightEmu > 0) data.eoChartHEmu = String(block.heightEmu);
    const textCell = (txt) => ({ t: "el", tag: "td", attrs: {}, style: {}, data: {}, children: [{ t: "text", text: String(txt) }] });
    const hdrRow = { t: "el", tag: "tr", attrs: {}, style: {}, data: {}, children: [textCell("항목"), ...series.map((s) => textCell(s.name))] };
    const dataRows = categories.map((cat, rIdx) => ({
      t: "el", tag: "tr", attrs: {}, style: {}, data: {},
      children: [textCell(cat), ...series.map((s) => textCell(s.values[rIdx] ?? 0))],
    }));
    return {
      t: "el",
      tag: "figure",
      attrs,
      style: {},
      data,
      children: [
        {
          t: "el", tag: "figcaption", attrs: {}, style: {}, data: {},
          children: [{ t: "el", tag: "p", attrs: { class: "eo-doc-chart-title" }, style: {}, data: {}, children: [{ t: "text", text: title }] }],
        },
        {
          t: "el", tag: "table", attrs: { class: "doc-inline-table eo-doc-chart-data" }, style: {}, data: {},
          children: [{ t: "el", tag: "tbody", attrs: {}, style: {}, data: {}, children: [hdrRow, ...dataRows] }],
        },
      ],
    };
  }

  // ---- paragraph outline level (`개요 수준`, PD-920): 0 is body text, 1-9 an outline level.
  const OUTLINE_LEVEL_RE = /^[1-9]$/;
  const HEADING_TAG_RE = /^H([1-6])$/;
  const OUTLINE_CHROME_CLASSES = [
    "doc-table-toolbar", "eo-note-ref", "eo-doc-note-num", "eo-doc-toc", "eo-doc-notes",
    "eo-doc-footnote", "eo-process-flow", "eo-criteria-panel",
  ];

  function outlineLevelOf(node) {
    if (!node || node.nodeType !== 1) return 0;
    const raw = node.dataset?.eoOutline;
    if (typeof raw === "string" && OUTLINE_LEVEL_RE.test(raw)) return Number(raw);
    const match = HEADING_TAG_RE.exec(String(node.tagName || "").toUpperCase());
    return match ? Number(match[1]) : 0;
  }

  function isOutlineExcludedNode(node, root, isExcluded) {
    for (let cur = node; cur && cur !== root; cur = cur.parentElement) {
      if (cur.nodeType !== 1) continue;
      if (typeof isExcluded === "function" && isExcluded(cur)) return true;
      const tag = String(cur.tagName || "").toUpperCase();
      if (tag === "FOOTER" || cur.id === "hwp-manuscript-preview") return true;
      if (OUTLINE_CHROME_CLASSES.some((name) => cur.classList?.contains?.(name))) return true;
      const data = cur.dataset;
      if (data && (data.eoComments !== undefined || data.eoNotes !== undefined || data.eoHf !== undefined)) return true;
    }
    return false;
  }

  host.__CONSORSOFFICE_DOC_WORD_MODEL__ = {
    FIELD_CLASS, SECTION_BREAKS, IMAGE_WRAPS, MASK_SHAPES, MASK_CLIP_PATHS, DEFAULT_CUSTOM_MASK_POINTS, MAX_CROP_SIDE, MAX_POS_EMU, MAX_Z_INDEX, MAX_GROUP_ID,
    sanitizeCustomMaskPoints, maskPointsToClipPath,
    isBookmarkName, isFieldCode, runSpecs, paragraph, table, carry, sameMarks, applyMarks, bookmarkRun, paragraphFlags, tableFlags,
    imageLayoutOf, imageFlags, imageVisual, imageData, image, chartSpec, outlineLevelOf, isOutlineExcludedNode,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
