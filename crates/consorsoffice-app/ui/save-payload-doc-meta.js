(function (host) {
  "use strict";

  // What a document carries beside its blocks in the structured save payload (moved out of `save-payload.js`): the
  // defaults of an opened file (PD-363), the footnotes, endnotes and comments (PD-252), and the Word-style document
  // settings of PD-395 (properties, line numbers, watermark). They ride on the editor root as data: `eoDefaults` and
  // `eoTrackChanges` since PD-363, `eoWordMeta` (one JSON string) since PD-395.

  const MAX_ANNOTATION_ITEMS = 2048;
  const MAX_NOTE_ITEMS = host.__CONSORSOFFICE_DOC_NOTES__?.MAX_NOTES_TOTAL ?? 4096;
  const TWIPS_PER_MM = 1440 / 25.4;
  const isNoteIdValue = (raw) => {
    const check = host.__CONSORSOFFICE_DOC_NOTES__?.isNoteId;
    if (typeof check === "function") return check(raw);
    return typeof raw === "string" && /^[0-9]+$/.test(raw) && Number(raw) >= 1 && Number(raw) <= 0xffffffff;
  };
  const sliceNoteText = (raw) => {
    const api = host.__CONSORSOFFICE_DOC_NOTES__;
    const text = raw === undefined || raw === null ? "" : String(raw);
    return typeof api?.sliceUtf8Bytes === "function" ? api.sliceUtf8Bytes(text, api.MAX_TEXT_BYTES ?? 65536) : text.slice(0, 65536);
  };

  // The document defaults of an opened DOCX, ODT or RTF (PD-363) ride on the editor root as one JSON string (`eoDefaults`)
  // from open to save. Both ends keep only the known keys inside the engine's bounds: integers, and names of at most 256
  // characters without control characters. A value out of bounds is not a default the engine accepts.
  const DEFAULT_INTEGER_RANGES = {
    sizeHalfPoints: [1, 3276], spaceBeforeTwips: [0, 8000], spaceAfterTwips: [0, 8000], line240ths: [1, 2400], tabStopTwips: [1, 31680],
  };
  const DEFAULT_INTEGERS = Object.keys(DEFAULT_INTEGER_RANGES);
  const DEFAULT_ALIGNMENTS = new Set(["left", "start", "center", "centre", "right", "end", "justify", "both", "distribute"]);
  const cleanDefaultName = (value) => {
    if (typeof value !== "string") return null;
    const name = value.trim();
    return [...name].length > 0 && [...name].length <= 256 && !/[\u0000-\u001f\u007f-\u009f]/.test(name) ? name : null;
  };
  function packDocDefaults(raw) {
    if (!raw || typeof raw !== "object") return "";
    if (!DEFAULT_INTEGERS.every((k) => Number.isSafeInteger(raw[k]) && raw[k] >= DEFAULT_INTEGER_RANGES[k][0] && raw[k] <= DEFAULT_INTEGER_RANGES[k][1])) return "";
    const out = Object.fromEntries(DEFAULT_INTEGERS.map((k) => [k, raw[k]]));
    for (const k of ["font", "eastAsianFont"]) {
      const name = cleanDefaultName(raw[k]);
      if (name) out[k] = name;
    }
    const alignment = typeof raw.alignment === "string" ? raw.alignment.trim().toLowerCase() : "";
    if (DEFAULT_ALIGNMENTS.has(alignment)) out.alignment = alignment;
    return JSON.stringify(out);
  }
  function unpackDocDefaults(text) {
    try {
      const packed = packDocDefaults(JSON.parse(text));
      return packed ? JSON.parse(packed) : null;
    } catch {
      return null;
    }
  }

  // ---- the Word-style document settings (PD-395)

  const PROPERTY_KEYS = ["title", "author", "subject", "keywords", "comments"];
  const MAX_PROPERTY_CHARS = 1024;
  const MAX_WATERMARK_CHARS = 64;
  const MAX_LINE_NUMBER_VALUE = 31680;
  const MAX_HYPHEN_ZONE_TWIPS = 14400;
  const MAX_HYPHEN_LIMIT = 32767;
  const LINE_RESTARTS = ["newPage", "newSection", "continuous"];
  const DOC_LANGUAGES = ["ko-KR", "en-US", "en-GB", "ja-JP", "zh-CN", "zh-TW"];
  // PD-446: the page color and the page border. A side is `{ style, eighths, color, space }` as a paragraph border's (width
  // 2 to 96 eighths of a point, distance 0 to 31 pt, `color` "" for the automatic one); the engine checks them again.
  const BORDER_SIDES = ["top", "right", "bottom", "left"];
  const PAGE_BORDER_EFFECTS = ["none", "shadow", "threeD"];
  // All 164 standard ECMA-376 ST_Border art values (PD-1101, PD-1131), O(1) Set lookup.
  const PAGE_BORDER_ART_SET = new Set(
    "apples mapleMuffins cakeSlice candyCorn iceCreamCones champagneBottle partyGlass christmasTree trees palmsColor balloons3Colors balloonsHotAir partyFavor confettiStreamers hearts heartBalloon stars3d starsShadowed stars sun earth2 earth1 peopleHats sombrero pencils packages clocks firecrackers rings mapPins confetti creaturesButterfly creaturesLadyBug creaturesFish birdsFlight scaredCat bats flowersRoses flowersRedRose poinsettias holly flowersTiny flowersPansy flowersModern2 flowersModern1 whiteFlowers vine flowersDaisies flowersBlockPrint decoArchColor fans film lightning1 compass doubleD classicalWave shadowedSquares twistedLines1 waveline quadrants checkedBarColor swirligig pushPinNote1 pushPinNote2 pumpkin1 eggsBlack cup heartGray gingerbreadMan babyPacifier babyRattle cabins houseFunky starsBlack snowflakes snowflakeFancy skyrocket seattle musicNotes palmsBlack mapleLeaf paperClips shorebirdTracks people peopleWaving eclipsingSquares2 hypnotic diamondsGray decoArch decoBlocks circlesLines papyrus woodwork weavingBraid weavingRibbon weavingAngles archedScallops safari celticKnotwork crazyMaze eclipsingSquares1 birds flowersTeacup northwest southwest tribal6 tribal4 tribal3 tribal2 tribal5 xIllusions zanyTriangles pyramids pyramidsAbove confettiGrays confettiOutline confettiWhite mosaic lightning2 heebieJeebies lightBulb gradient triangleParty twistedLines2 moons ovals doubleDiamonds chainLink triangles tribal1 marqueeToothed sharksTeeth sawtooth sawtoothGray postageStamp weavingStrips zigZag crossStitch gems circlesRectangles cornerTriangles creaturesInsects zigZagStitch checkered checkedBarBlack marquee basicWhiteDots basicWideMidline basicWideOutline basicWideInline basicThinLines basicWhiteDashes basicWhiteSquares basicBlackSquares basicBlackDashes basicBlackDots starsTop certificateBanner handmade1 handmade2 tornPaper tornPaperBlack couponCutoutDashes couponCutoutDots".split(" ")
  );
  const isPageBorderArt = (raw) => typeof raw === "string" && (host.__CONSORSOFFICE_BORDER_STYLES__?.isValidPageBorderArt?.(raw) ?? PAGE_BORDER_ART_SET.has(raw));
  const HEX_COLOR = /^[0-9A-Fa-f]{6}$/;
  const STYLE_SETS = ["default", "simple", "modern", "formal", "shaded"];
  const PARA_SPACINGS = ["none", "compact", "tight", "open", "relaxed", "double"];
  const THEME_EFFECTS = ["office", "subtle", "moderate", "intense"];
  const EDIT_RESTRICTIONS = ["readOnly", "comments", "trackedChanges", "forms"];
  const SAFE_TOKEN_RE = /^[A-Za-z0-9+/=_-]+$/;
  const PAGES_NOTE_KINDS = ["footnote", "endnote", "section-endnote"];
  const PAGES_NOTE_FORMATS = ["decimal", "roman", "symbol"];
  const PAGES_NOTE_NUMBERINGS = ["continuous", "section", "page"];
  const MAX_PAGE_START = 9999;
  const MAX_SECTION_SETUPS = 1001;
  const MAX_TWIPS = 31680;
  const BINDING_KINDS = ["single", "duplex", "top", "bookfold"];
  const cleanPageColor = (value) => (typeof value === "string" && HEX_COLOR.test(value) ? value.toUpperCase() : "");
  const DOC_GRID_TYPES = ["default", "lines", "linesAndChars", "snapToChars"];
  const MAX_GRID_CHARS = 45;
  const MAX_GRID_LINES = 50;
  const MAX_GRID_LINE_PITCH = 65535;
  const MAX_GRID_CHAR_SPACE = 32767;
  const DEFAULT_DRAWING_GRID_SPACING = 180;
  const MAX_DRAWING_GRID_EVERY = 30;
  const MAX_TRAY = 65535;
  function cleanDrawingGrid(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const hSpacing = Number.isInteger(raw.horizontalSpacing) && raw.horizontalSpacing >= 1 && raw.horizontalSpacing <= MAX_TWIPS ? raw.horizontalSpacing : DEFAULT_DRAWING_GRID_SPACING;
    const vSpacing = Number.isInteger(raw.verticalSpacing) && raw.verticalSpacing >= 1 && raw.verticalSpacing <= MAX_TWIPS ? raw.verticalSpacing : DEFAULT_DRAWING_GRID_SPACING;
    const useMargins = raw.useMargins !== false;
    const hOrigin = Number.isInteger(raw.horizontalOrigin) && raw.horizontalOrigin >= 0 && raw.horizontalOrigin <= MAX_TWIPS ? raw.horizontalOrigin : 0;
    const vOrigin = Number.isInteger(raw.verticalOrigin) && raw.verticalOrigin >= 0 && raw.verticalOrigin <= MAX_TWIPS ? raw.verticalOrigin : 0;
    const display = raw.display === true;
    const hEvery = Number.isInteger(raw.horizontalEvery) && raw.horizontalEvery >= 0 && raw.horizontalEvery <= MAX_DRAWING_GRID_EVERY ? raw.horizontalEvery : 2;
    const vEvery = Number.isInteger(raw.verticalEvery) && raw.verticalEvery >= 0 && raw.verticalEvery <= MAX_DRAWING_GRID_EVERY ? raw.verticalEvery : 1;
    if (hSpacing === DEFAULT_DRAWING_GRID_SPACING && vSpacing === DEFAULT_DRAWING_GRID_SPACING && useMargins && hOrigin === 0 && vOrigin === 0 && !display && hEvery === 2 && vEvery === 1) return null;
    return {
      horizontalSpacing: hSpacing,
      verticalSpacing: vSpacing,
      useMargins,
      horizontalOrigin: hOrigin,
      verticalOrigin: vOrigin,
      display,
      horizontalEvery: hEvery,
      verticalEvery: vEvery,
    };
  }
  function cleanPaperSource(raw) {
    if (!raw || typeof raw !== "object") return null;
    const first = Number.isInteger(raw.first) && raw.first >= 0 && raw.first <= MAX_TRAY ? raw.first : null;
    const other = Number.isInteger(raw.other) && raw.other >= 0 && raw.other <= MAX_TRAY ? raw.other : null;
    if (first === null || other === null) return null;
    return { first, other };
  }
  function cleanDocGrid(raw) {
    if (!raw || typeof raw !== "object") return null;
    const type = DOC_GRID_TYPES.includes(raw.type) ? raw.type : "default";
    const charsPerLine = Number.isInteger(raw.charsPerLine) && raw.charsPerLine >= 0 && raw.charsPerLine <= MAX_GRID_CHARS ? raw.charsPerLine : 0;
    const linesPerPage = Number.isInteger(raw.linesPerPage) && raw.linesPerPage >= 0 && raw.linesPerPage <= MAX_GRID_LINES ? raw.linesPerPage : 0;
    const linePitch = Number.isInteger(raw.linePitch) && raw.linePitch > 0 && raw.linePitch <= MAX_GRID_LINE_PITCH ? raw.linePitch : 0;
    const charSpace = Number.isInteger(raw.charSpace) && raw.charSpace > 0 && raw.charSpace <= MAX_GRID_CHAR_SPACE ? raw.charSpace : 0;
    if (type === "default" && charsPerLine === 0 && linesPerPage === 0 && linePitch === 0 && charSpace === 0) return null;
    const out = { type, charsPerLine, linesPerPage };
    if (linePitch > 0) out.linePitch = linePitch;
    if (charSpace > 0) out.charSpace = charSpace;
    return out;
  }
  // PD-565: a page picture is kept by its image-store id (`registerDocImage`), the bytes living in the store.
  const PAGE_IMAGE_ID = /^img[0-9]{1,12}$/;
  const MAX_PAGE_IMAGE_ALT = 4096;
  // PD-1049: the page fill effects (그라데이션 / 패턴 tabs) and the tiled texture picture.
  const PAGE_GRADIENT_STYLES = ["corner", "diagonalDown", "horizontal", "fromCenter", "diagonalUp", "vertical"];
  const MAX_PAGE_PATTERN = 48;
  function cleanPageFill(raw) {
    if (!raw || typeof raw !== "object") return null;
    if (raw.kind === "gradient") {
      const color1 = cleanPageColor(raw.color1);
      const color2 = cleanPageColor(raw.color2);
      if (!color1 || !color2) return null;
      const style = PAGE_GRADIENT_STYLES.includes(raw.style) ? raw.style : "fromCenter";
      return { kind: "gradient", color1, color2, style };
    }
    if (raw.kind === "pattern") {
      const foreground = cleanPageColor(raw.foreground);
      const background = cleanPageColor(raw.background);
      if (!foreground || !background) return null;
      if (!Number.isInteger(raw.pattern) || raw.pattern < 1 || raw.pattern > MAX_PAGE_PATTERN) return null;
      return { kind: "pattern", pattern: raw.pattern, foreground, background };
    }
    return null;
  }
  function cleanPageImage(raw) {
    if (!raw || typeof raw !== "object") return null;
    const id = typeof raw.id === "string" && PAGE_IMAGE_ID.test(raw.id) ? raw.id : "";
    if (!id) return null;
    const alt = noControls(raw.alt, false).trim().slice(0, MAX_PAGE_IMAGE_ALT);
    const out = alt ? { id, alt } : { id };
    if (raw.tile === true) out.tile = true;
    return out;
  }
  function cleanSectionSetups(raw) {
    if (!Array.isArray(raw) || raw.length === 0) return null;
    const out = [];
    const twip = (v, min) => Number.isInteger(v) && v >= min && v <= MAX_TWIPS;
    for (const item of raw.slice(0, MAX_SECTION_SETUPS)) {
      const sec = {};
      if (item && typeof item === "object") {
        if (item.paper && twip(item.paper.width, 1) && twip(item.paper.height, 1)) {
          sec.paper = { width: item.paper.width, height: item.paper.height };
        }
        const m = item.margins;
        if (m && twip(m.top, 0) && twip(m.bottom, 0) && twip(m.header, 0) && twip(m.footer, 0) && twip(m.left, 0) && twip(m.right, 0) && m.header <= m.top && m.footer <= m.bottom) {
          sec.margins = { top: m.top, bottom: m.bottom, header: m.header, footer: m.footer, left: m.left, right: m.right };
        }
        if (item.binding && BINDING_KINDS.includes(item.binding.kind) && twip(item.binding.gutter ?? 0, 0)) {
          sec.binding = { kind: item.binding.kind, gutter: item.binding.gutter ?? 0 };
        }
        if (Object.hasOwn(item, "pageBorder")) {
          if (item.pageBorder === null) sec.pageBorder = null;
          else {
            const b = cleanPageBorder(item.pageBorder);
            if (b) sec.pageBorder = b;
          }
        }
        if (Object.hasOwn(item, "backgroundColor")) {
          if (item.backgroundColor === null) sec.backgroundColor = null;
          else {
            const bg = cleanPageColor(String(item.backgroundColor ?? "").replace(/^#/, ""));
            if (bg) sec.backgroundColor = bg;
          }
        }
        const paperSource = cleanPaperSource(item.paperSource);
        if (paperSource) sec.paperSource = paperSource;
        if (item.direction === "ltr" || item.direction === "rtl") sec.direction = item.direction;
        const docGrid = cleanDocGrid(item.docGrid);
        if (docGrid) sec.docGrid = docGrid;
        if (item.textDirection === "horizontal" || item.textDirection === "vertical") sec.textDirection = item.textDirection;
      }
      out.push(sec);
    }
    return out.some((s) => Object.keys(s).length > 0) ? out : null;
  }
  function sectionSetupsPayload(setups) {
    return setups.map((s) => {
      const entry = {};
      if (s.paper) entry.paper = s.paper;
      if (s.margins) entry.margins = s.margins;
      if (s.binding) entry.binding = s.binding;
      if (Object.hasOwn(s, "pageBorder")) entry.pageBorder = s.pageBorder ? pageBorderPayload(s.pageBorder) : null;
      if (Object.hasOwn(s, "backgroundColor")) entry.backgroundColor = s.backgroundColor || null;
      if (s.paperSource) entry.paperSource = s.paperSource;
      if (s.direction) entry.direction = s.direction;
      if (s.docGrid) entry.docGrid = s.docGrid;
      if (s.textDirection) entry.textDirection = s.textDirection;
      return entry;
    });
  }
  const flowChildren = (editor) => host.__CONSORSOFFICE_DOC_WORD_COLUMNS__?.flowBlocks?.(editor) ?? Array.from(editor?.children || []);
  function sectionCountOf(editor) {
    if (!editor) return 1;
    let count = 1;
    for (const child of flowChildren(editor)) {
      if (child.dataset?.eoSectionBreak) count += 1;
    }
    return count;
  }
  function sectionIndexOfCaret(editor) {
    if (!editor) return 0;
    const sel = editor.ownerDocument?.defaultView?.getSelection?.() ?? host.getSelection?.();
    let node = sel?.rangeCount > 0 ? sel.getRangeAt(0).startContainer : null;
    if (!node || !editor.contains(node)) return 0;
    let direct = node;
    while (direct && direct.parentNode !== editor) direct = direct.parentNode;
    if (!direct) return 0;
    let idx = 0;
    for (const child of flowChildren(editor)) {
      if (child === direct || direct.contains(child)) break;
      if (child.dataset?.eoSectionBreak) idx += 1;
    }
    return idx;
  }
  function cleanDocTheme(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const label = (value, max) => {
      if (typeof value !== "string") return "";
      const text = value.trim();
      if (!text || Array.from(text).length > max || /[\u0000-\u001f\u007f-\u009f]/.test(text)) return "";
      return text;
    };
    const name = label(raw.name, 128);
    const majorFont = label(raw.majorFont, 128);
    const minorFont = label(raw.minorFont, 128);
    if (!name || !majorFont || !minorFont || !Array.isArray(raw.colors) || raw.colors.length !== 12) return null;
    const colors = [];
    for (const c of raw.colors) {
      if (typeof c !== "string") return null;
      const hex = cleanPageColor(c.replace(/^#/, ""));
      if (!hex) return null;
      colors.push(hex);
    }
    const out = { name, colors, majorFont, minorFont };
    for (const [key, allowed] of [["styleSet", STYLE_SETS], ["paraSpacing", PARA_SPACINGS], ["effect", THEME_EFFECTS]]) {
      if (!Object.hasOwn(raw, key) || raw[key] === undefined || raw[key] === null || raw[key] === "") continue;
      if (typeof raw[key] !== "string" || !allowed.includes(raw[key])) return null;
      out[key] = raw[key];
    }
    return out;
  }
  function cleanDocProtection(raw) {
    if (!raw || typeof raw !== "object" || !EDIT_RESTRICTIONS.includes(raw.edit)) return null;
    const out = { edit: raw.edit, enforcement: raw.enforcement === true };
    if (raw.formatting === true) out.formatting = true;
    if (typeof raw.passwordHash === "string" && raw.passwordHash.length > 0 && raw.passwordHash.length <= 128 && SAFE_TOKEN_RE.test(raw.passwordHash)) {
      out.passwordHash = raw.passwordHash;
      if (typeof raw.salt === "string" && raw.salt.length > 0 && raw.salt.length <= 64 && SAFE_TOKEN_RE.test(raw.salt)) out.salt = raw.salt;
    }
    if (Array.isArray(raw.exceptions)) {
      const exceptions = raw.exceptions
        .filter((ex) => ex && Number.isInteger(ex.from) && Number.isInteger(ex.to) && ex.from >= 0 && ex.to > ex.from && ex.to <= 10_000_000)
        .slice(0, 50)
        .map((ex) => ({
          from: ex.from,
          to: ex.to,
          principal: typeof ex.principal === "string" ? ex.principal.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 64) : "",
        }));
      if (exceptions.length > 0) out.exceptions = exceptions;
    }
    return out;
  }
  const PAGE_BORDER_DISPLAYS = ["allPages", "firstPage", "notFirstPage"];
  function cleanPageBorder(raw) {
    if (!raw || typeof raw !== "object") return null;
    const styles = host.__CONSORSOFFICE_DOC_WORD_BLOCKS__?.BORDER_STYLES ?? ["single", "double", "dotted", "dashed"];
    const out = {};
    let any = false;
    for (const side of BORDER_SIDES) {
      const line = raw[side];
      if (!line || typeof line !== "object") continue;
      const color = line.color ? cleanPageColor(line.color) : "";
      const ok = styles.includes(line.style) && Number.isInteger(line.eighths) && line.eighths >= 2 && line.eighths <= 96
        && Number.isInteger(line.space) && line.space >= 0 && line.space <= 31 && (!line.color || color);
      if (!ok) continue;
      out[side] = { style: line.style, eighths: line.eighths, color, space: line.space };
      any = true;
    }
    if (!any) return null;
    out.fromText = raw.fromText === true;
    out.effect = PAGE_BORDER_EFFECTS.includes(raw.effect) ? raw.effect : "none";
    if (isPageBorderArt(raw.art)) {
      out.art = raw.art;
      const sz = Number(raw.artSizePt);
      out.artSizePt = Number.isInteger(sz) && sz >= 1 && sz <= 31 ? sz : 12;
    }
    out.surroundHeader = raw.surroundHeader !== false;
    out.surroundFooter = raw.surroundFooter !== false;
    out.display = PAGE_BORDER_DISPLAYS.includes(raw.display) ? raw.display : "allPages";
    out.alwaysInFront = raw.alwaysInFront !== false;
    out.alignBordersAndEdges = raw.alignBordersAndEdges === true;
    return out;
  }
  // The payload form of a clean border: the engine reads a missing `color` as the automatic one.
  function pageBorderPayload(border) {
    const out = { fromText: border.fromText, effect: border.effect };
    if (isPageBorderArt(border.art)) {
      out.art = border.art;
      out.artSizePt = Number.isInteger(border.artSizePt) && border.artSizePt >= 1 && border.artSizePt <= 31 ? border.artSizePt : 12;
    }
    if (border.surroundHeader === false) out.surroundHeader = false;
    if (border.surroundFooter === false) out.surroundFooter = false;
    if (border.display && border.display !== "allPages" && PAGE_BORDER_DISPLAYS.includes(border.display)) {
      out.display = border.display;
    }
    if (border.alwaysInFront === false) out.alwaysInFront = false;
    if (border.alignBordersAndEdges === true) out.alignBordersAndEdges = true;
    for (const side of BORDER_SIDES) {
      if (!border[side]) continue;
      const { style, eighths, color, space } = border[side];
      out[side] = color ? { style, eighths, color, space } : { style, eighths, space };
    }
    return out;
  }
  const noControls = (text, newline) => Array.from(String(text ?? "")).filter((c) => (c >= " " && c !== "\u007f") || (newline && c === "\n")).join("");

  // The settings of the editor root (`{ props, lineNumbers, watermark }`) as the editor keeps them, cleaned and bounded; the
  // engine checks them again.
  function readWordMeta(text) {
    let raw;
    try {
      raw = text ? JSON.parse(text) : null;
    } catch {
      raw = null;
    }
    const meta = {};
    if (!raw || typeof raw !== "object") return meta;
    const props = {};
    for (const key of PROPERTY_KEYS) {
      const value = noControls(raw.props?.[key], key === "comments").slice(0, MAX_PROPERTY_CHARS);
      if (value) props[key] = value;
    }
    if (Object.keys(props).length > 0) meta.props = props;
    const ln = raw.lineNumbers;
    const inRange = (v, min) => Number.isInteger(v) && v >= min && v <= MAX_LINE_NUMBER_VALUE;
    if (ln && inRange(ln.start, 0) && inRange(ln.countBy, 1) && inRange(ln.distance, 0) && LINE_RESTARTS.includes(ln.restart)) {
      meta.lineNumbers = { start: ln.start, countBy: ln.countBy, distance: ln.distance, restart: ln.restart };
    }
    const watermark = noControls(raw.watermark, false).trim().slice(0, MAX_WATERMARK_CHARS);
    if (watermark) meta.watermark = watermark;
    if (DOC_LANGUAGES.includes(raw.language)) meta.language = raw.language;
    const rawStyle = raw.watermarkStyle;
    if (rawStyle && typeof rawStyle === "object") {
      const style = { kind: rawStyle.kind === "picture" ? "picture" : "text" };
      style.language = rawStyle.language === "en" ? "en" : "ko";
      const font = noControls(rawStyle.font, false).trim().slice(0, 64);
      style.font = ["맑은 고딕", "바탕", "돋움", "Arial"].includes(font) ? font : "맑은 고딕";
      style.size = ["36", "48", "60", "72", "96"].includes(String(rawStyle.size ?? "")) ? String(rawStyle.size) : "60";
      style.color = /^#[0-9a-f]{6}$/i.test(String(rawStyle.color || "")) ? String(rawStyle.color).toLowerCase() : "#808080";
      style.layout = rawStyle.layout === "diagonal" ? "diagonal" : "horizontal";
      style.translucent = rawStyle.translucent === true;
      style.scale = ["50", "100", "150", "200"].includes(String(rawStyle.scale ?? "")) ? String(rawStyle.scale) : "100";
      style.washout = rawStyle.washout !== false;
      meta.watermarkStyle = style;
    }
    const rawPicture = raw.watermarkPicture;
    if (rawPicture && typeof rawPicture === "object" && /^img\d+$/.test(String(rawPicture.id ?? ""))) {
      meta.watermarkPicture = { id: String(rawPicture.id) };
    }
    const hy = raw.hyphenation;
    if (hy && hy.auto === true) {
      const cleanHy = { auto: true, caps: hy.caps !== false };
      if (Number.isInteger(hy.zoneTwips) && hy.zoneTwips >= 1 && hy.zoneTwips <= MAX_HYPHEN_ZONE_TWIPS) {
        cleanHy.zoneTwips = hy.zoneTwips;
      }
      if (Number.isInteger(hy.limit) && hy.limit >= 1 && hy.limit <= MAX_HYPHEN_LIMIT) {
        cleanHy.limit = hy.limit;
      }
      meta.hyphenation = cleanHy;
    }
    const pageColor = cleanPageColor(raw.pageColor);
    if (pageColor) meta.pageColor = pageColor;
    const pageImage = cleanPageImage(raw.pageImage);
    if (pageImage) meta.pageImage = pageImage;
    const pageFill = cleanPageFill(raw.pageFill);
    if (pageFill) meta.pageFill = pageFill;
    const pageBorder = cleanPageBorder(raw.pageBorder);
    if (pageBorder) meta.pageBorder = pageBorder;
    const paperSource = cleanPaperSource(raw.paperSource);
    if (paperSource) meta.paperSource = paperSource;
    if (raw.direction === "rtl") meta.direction = "rtl";
    const docGrid = cleanDocGrid(raw.docGrid);
    if (docGrid) meta.docGrid = docGrid;
    if (raw.textDirection === "vertical") meta.textDirection = "vertical";
    const drawingGrid = cleanDrawingGrid(raw.drawingGrid);
    if (drawingGrid) meta.drawingGrid = drawingGrid;
    // PD-401: the styles of the user and the look of the document's columns (`doc-word-blocks.js` checks them).
    const blocks = host.__CONSORSOFFICE_DOC_WORD_BLOCKS__;
    const styles = blocks?.cleanStyles(raw.styles) ?? [];
    if (styles.length > 0) meta.styles = styles;
    const cols = blocks?.cleanColumns(raw.columns);
    if (cols) meta.columns = cols;
    // PD-457: the sources of the citations and the style of the bibliography (`doc-cite-model.js` checks them).
    const bibliography = host.__CONSORSOFFICE_DOC_CITE_MODEL__?.clean(raw.bibliography);
    if (bibliography) meta.bibliography = bibliography;
    // PD-471: document theme (`word/theme/theme1.xml`) and edit restriction (`w:documentProtection`).
    const docTheme = cleanDocTheme(raw.docTheme);
    if (docTheme) meta.docTheme = docTheme;
    const docProtection = cleanDocProtection(raw.docProtection);
    if (docProtection) meta.docProtection = docProtection;
    const sectionSetups = cleanSectionSetups(raw.sectionSetups);
    if (sectionSetups) meta.sectionSetups = sectionSetups;
    const multilevelList = host.__CONSORSOFFICE_DOC_MULTILEVEL__?.cleanMultilevelDef?.(raw.multilevelList);
    if (multilevelList) meta.multilevelList = multilevelList;
    const pn = raw.pagesNotes;
    if (pn && typeof pn === "object") {
      const cleanPn = {};
      if (PAGES_NOTE_KINDS.includes(pn.kind)) cleanPn.kind = pn.kind;
      if (PAGES_NOTE_FORMATS.includes(pn.format)) cleanPn.format = pn.format;
      if (PAGES_NOTE_NUMBERINGS.includes(pn.numbering)) cleanPn.numbering = pn.numbering;
      if (Object.keys(cleanPn).length > 0) meta.pagesNotes = cleanPn;
    }
    if (Number.isInteger(raw.pageStart) && raw.pageStart >= 1 && raw.pageStart <= MAX_PAGE_START) {
      meta.pageStart = raw.pageStart;
    }
    return meta;
  }

  // The displayed number of the document's first page (`eoWordMeta.pageStart`, 1 when unset or dirty).
  function pageStartOf(root) {
    const n = readWordMeta(root?.dataset?.eoWordMeta).pageStart;
    return Number.isInteger(n) && n >= 1 && n <= MAX_PAGE_START ? n : 1;
  }

  // The payload keys of the settings: `properties`, `lineNumbers`, `watermark`, `styles` and the look of the columns.
  let cachedWordMetaRaw;
  let cachedWordMetaVal = null;

  function freezeWordMeta(val) {
    if (!val || typeof val !== "object" || Object.isFrozen(val)) return val;
    if (Array.isArray(val)) {
      for (let i = 0; i < val.length; i += 1) freezeWordMeta(val[i]);
    } else {
      for (const k of Object.keys(val)) freezeWordMeta(val[k]);
    }
    return Object.freeze(val);
  }

  // Read-only cached view of `readWordMeta(text)` keyed by exact string reference to avoid repeated JSON.parse.
  function peekWordMeta(text) {
    const key = text == null ? "" : String(text);
    if (key === cachedWordMetaRaw && cachedWordMetaVal !== null) return cachedWordMetaVal;
    const parsed = freezeWordMeta(readWordMeta(key));
    cachedWordMetaRaw = key;
    cachedWordMetaVal = parsed;
    return parsed;
  }

  function wordMetaPayload(text) {
    const meta = readWordMeta(text);
    const out = {};
    if (meta.props) out.properties = meta.props;
    if (meta.lineNumbers) out.lineNumbers = meta.lineNumbers;
    if (meta.watermark) out.watermark = meta.watermark;
    if (meta.language) out.language = meta.language;
    if (meta.hyphenation) out.hyphenation = meta.hyphenation;
    if (meta.pageColor) out.pageColor = meta.pageColor;
    if (meta.pageImage) {
      const stored = host.__CONSORSOFFICE_SHEET_UTILS__?.getDocImage?.(meta.pageImage.id);
      if (stored) {
        const image = { format: stored.format, base64: stored.base64 };
        if (meta.pageImage.alt) image.alt = meta.pageImage.alt;
        if (meta.pageImage.tile) image.tile = true;
        out.pageImage = image;
      }
    }
    if (meta.pageFill) out.pageFill = meta.pageFill;
    if (meta.pageBorder) out.pageBorder = pageBorderPayload(meta.pageBorder);
    if (meta.sectionSetups) out.sectionSetups = sectionSetupsPayload(meta.sectionSetups);
    if (meta.styles) out.styles = meta.styles;
    if (meta.bibliography) out.bibliography = meta.bibliography;
    if (meta.docTheme) out.docTheme = meta.docTheme;
    if (meta.docProtection) out.docProtection = meta.docProtection;
    if (meta.multilevelList) out.multilevelList = meta.multilevelList;
    if (meta.pagesNotes) out.pagesNotes = meta.pagesNotes;
    if (meta.pageStart) out.pageStart = meta.pageStart;
    if (meta.columns) {
      out.docColumnGap = meta.columns.gap;
      if (meta.columns.sep) out.docColumnSeparator = true;
      if (meta.columns.narrow !== "none") out.docColumnNarrow = meta.columns.narrow;
      if (meta.columns.widthsMm && meta.columns.gapsMm) {
        out.docColumnWidths = meta.columns.widthsMm.map((v) => Math.round(v * TWIPS_PER_MM));
        out.docColumnGaps = meta.columns.gapsMm.map((v) => Math.round(v * TWIPS_PER_MM));
      } else if (meta.columns.w1Mm > 0 && meta.columns.w2Mm > 0) {
        out.docColumnWidths = [meta.columns.w1Mm, meta.columns.w2Mm].map((v) => Math.round(v * TWIPS_PER_MM));
        out.docColumnGaps = [meta.columns.gap, 0];
      }
    }
    return out;
  }

  // The settings the editor root keeps, as the one string `eoWordMeta` holds (empty when there is none).
  function packWordMeta(meta) {
    const packed = readWordMeta(JSON.stringify(meta ?? {}));
    return Object.keys(packed).length > 0 ? JSON.stringify(packed) : "";
  }

  const openColumnsKey = (columns, look) => {
    const widths = Array.isArray(columns.widthsTwips) ? columns.widthsTwips.join(",") : "";
    const gaps = Array.isArray(columns.gapsTwips) ? columns.gapsTwips.join(",") : "";
    const gap = Number.isInteger(columns.gapTwips) ? columns.gapTwips : 720;
    return [columns.count, columns.equal === false ? 0 : 1, gap, look?.separator === true ? 1 : 0, look?.narrow ?? "none", widths, gaps].join("|");
  };

  // The document-wide columns of an opened file: every paragraph shares one column layout and no paragraph ends a section.
  // A file whose columns live in sections (a continuous break at `이 지점부터` or differing sections) keeps them on the blocks.
  function docColumnsOfOpen(res) {
    const paragraphs = (res?.blocks ?? []).filter((b) => b?.type === "paragraph");
    if (paragraphs.length === 0 || paragraphs.some((b) => b.sectionBreak)) return null;
    const first = paragraphs[0];
    if (!first.columns || !Number.isInteger(first.columns.count) || first.columns.count < 2 || first.columns.count > 16) return null;
    const key = openColumnsKey(first.columns, first.columnLook);
    if (!paragraphs.every((b) => b.columns && openColumnsKey(b.columns, b.columnLook) === key)) return null;
    return { columns: first.columns, look: first.columnLook };
  }

  function openColumnsMeta(opened) {
    if (!opened) return undefined;
    const { columns } = opened;
    const look = opened.look;
    let dims = {};
    if (columns.count >= 3 && Array.isArray(columns.widthsTwips) && Array.isArray(columns.gapsTwips)
      && columns.widthsTwips.length === columns.count && columns.gapsTwips.length === columns.count) {
      dims = {
        widthsMm: columns.widthsTwips.map((v) => Math.round((v / TWIPS_PER_MM) * 10) / 10),
        gapsMm: columns.gapsTwips.map((v) => Math.round((v / TWIPS_PER_MM) * 10) / 10),
      };
    }
    let narrow = look?.narrow === "first" || look?.narrow === "last" ? look.narrow : "none";
    if (columns.count === 2 && Array.isArray(columns.widthsTwips) && columns.widthsTwips.length === 2
      && columns.widthsTwips.every((v) => Number.isInteger(v) && v >= 1 && v <= 31680)) {
      const [w1, w2] = columns.widthsTwips;
      if (w1 !== w2) {
        if (narrow === "none") narrow = w1 < w2 ? "first" : "last";
        dims = {
          w1Mm: Math.round((w1 / TWIPS_PER_MM) * 10) / 10,
          w2Mm: Math.round((w2 / TWIPS_PER_MM) * 10) / 10,
        };
      }
    }
    return { gap: columns.gapTwips, sep: look?.separator === true, narrow, ...dims };
  }

  // The settings of an opened file: the open answer's `properties`, `lineNumbers` and `watermark`. The title is a property of its own
  // only when it is not the file's name (a file is titled by its name unless its title says otherwise).
  function wordMetaOfOpen(res, fileName) {
    const stem = String(fileName ?? "").replace(/\.[^.\\/]+$/, "").trim();
    const title = String(res?.title ?? "").trim();
    const own = title && title !== stem && title !== "문서" ? { title } : {};
    const columns = openColumnsMeta(docColumnsOfOpen(res));
    let pageImage;
    const openedImage = res?.pageImage;
    if (openedImage && typeof openedImage === "object") {
      const utils = host.__CONSORSOFFICE_SHEET_UTILS__;
      const format = String(openedImage.format || "");
      const base64 = String(openedImage.base64 || "");
      if (utils && (format === "png" || format === "jpg") && /^[A-Za-z0-9+/=]+$/.test(base64)) {
        const alt = noControls(openedImage.alt, false).trim().slice(0, MAX_PAGE_IMAGE_ALT);
        pageImage = { id: utils.registerDocImage(base64, format), ...(alt ? { alt } : {}), ...(openedImage.tile === true ? { tile: true } : {}) };
      }
    }
    const pageSetup = res?.pageSetup || {};
    return packWordMeta({ props: { ...res?.properties, ...own }, lineNumbers: res?.lineNumbers, watermark: res?.watermark, language: res?.language, hyphenation: res?.hyphenation, pageColor: res?.pageColor, pageImage, pageFill: res?.pageFill, pageBorder: res?.pageBorder, paperSource: pageSetup.paperSource, direction: pageSetup.direction, docGrid: pageSetup.docGrid, textDirection: pageSetup.textDirection, drawingGrid: pageSetup.drawingGrid, sectionSetups: res?.sectionSetups, styles: res?.styles, columns, bibliography: res?.bibliography, docTheme: res?.docTheme, docProtection: res?.docProtection, multilevelList: res?.multilevelList, pagesNotes: res?.pagesNotes, pageStart: res?.pageStart });
  }

  function collectDocAnnotations(root) {
    const out = {};
    if (!root) return out;
    if (root.dataset?.eoTrackChanges === "true") out.trackChanges = true;
    const defaults = unpackDocDefaults(root.dataset?.eoDefaults);
    if (defaults) out.docDefaults = defaults;
    Object.assign(out, wordMetaPayload(root.dataset?.eoWordMeta));
    // 보안 센터 ▸ 저장할 때 문서 속성의 개인 정보 제거 (PD-1119): the saved copy drops the document properties.
    if (host.__CONSORSOFFICE_DOC_OPTIONS__?.privacyRemoveOnSave?.()) delete out.properties;
    const refKeys = new Set();
    const commentIds = new Set();
    const scanBody = (node) => {
      for (const child of node.childNodes || []) {
        if (child.nodeType !== 1) continue;
        const tag = (child.tagName || "").toUpperCase();
        const ds = child.dataset;
        if (tag === "FOOTER" || child.id === "hwp-manuscript-preview" || (ds && (ds.eoNotes !== undefined || ds.eoComments !== undefined || ds.eoHf !== undefined))) continue;
        if (tag === "SUP" && (ds?.eoNoteKind === "footnote" || ds?.eoNoteKind === "endnote")) {
          if (isNoteIdValue(ds.eoNoteId)) refKeys.add(ds.eoNoteKind + ":" + Number(ds.eoNoteId));
          continue;
        }
        if (ds?.eoCommentId !== undefined) {
          const cid = Number(ds.eoCommentId);
          if (Number.isInteger(cid) && cid >= 1) commentIds.add(cid);
        }
        scanBody(child);
      }
    };
    scanBody(root);
    const notes = [];
    for (const kind of ["footnote", "endnote"]) {
      for (const sec of Array.from(root.children || [])) {
        if (sec.dataset?.eoNotes !== kind) continue;
        for (const item of Array.from(sec.children || [])) {
          if (notes.length >= MAX_NOTE_ITEMS) break;
          if (!item.classList?.contains("eo-doc-note-item")) continue;
          if (!isNoteIdValue(item.dataset?.eoNoteId)) continue;
          const id = Number(item.dataset.eoNoteId);
          if (!refKeys.has(kind + ":" + id)) continue;
          const bodies = item.querySelectorAll ? Array.from(item.querySelectorAll(".eo-doc-note-body")) : [];
          const rawText = bodies.length > 0 ? bodies.map((b) => String(b.textContent || "")).join("\n") : String(item.textContent || "");
          notes.push({ id, kind, text: sliceNoteText(rawText) });
        }
      }
    }
    if (notes.length > 0) out.notes = notes;
    const comments = [];
    for (const sec of Array.from(root.children || [])) {
      if (sec.dataset?.eoComments === undefined) continue;
      for (const art of Array.from(sec.children || [])) {
        if (comments.length >= MAX_ANNOTATION_ITEMS) break;
        const id = Number(art.dataset?.eoCommentId);
        if (!Number.isInteger(id) || id < 1 || !commentIds.has(id)) continue;
        comments.push({
          id,
          author: String(art.dataset?.eoAuthor || "작성자").slice(0, 128),
          date: String(art.dataset?.eoDate || "").slice(0, 64),
          text: String(art.textContent || "").slice(0, 65536),
        });
      }
    }
    if (comments.length > 0) out.comments = comments;
    return out;
  }

  host.__CONSORSOFFICE_SAVE_DOC_META__ = {
    PROPERTY_KEYS, LINE_RESTARTS, DOC_LANGUAGES, packDocDefaults, unpackDocDefaults, collectDocAnnotations, readWordMeta, peekWordMeta, packWordMeta, wordMetaPayload, wordMetaOfOpen, docColumnsOfOpen, pageStartOf, sectionCountOf, sectionIndexOfCaret,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
