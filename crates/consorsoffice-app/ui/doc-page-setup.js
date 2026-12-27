(function (host) {
  "use strict";

  // Page setup of the document window (PD-213): paper size, orientation and margins. The dialog is the reference
  // editor's edit-paper dialog (`rhwp-studio/src/ui/page-setup-dialog.ts`, MIT, Copyright (c) 2025-2026 Edward Kim,
  // see THIRD_PARTY_NOTICES.md): the paper list, the width and length in mm, the orientation cards, and the margins
  // top, bottom, left, right, header and footer, with the same refusal of a setup that leaves no body
  // (`core/page-body-limits.ts`: 10 mm). Differences: no scope (the engine's page model has none), the binding is
  // shown the way each product words it (see `syncDialogLabels`), the refusal goes to the status line, and the dialog
  // is a `<dialog>` of this shell.
  //
  // The setup lives on the editor as `data-eo-page` ("width,height,left,right,top,bottom,header,footer" in twips, the
  // engine's `RichPaper` and `RichPageMargins`: top and bottom are the distances from the page edge to the body,
  // header and footer those to the header and footer areas) and as the editor's padding. The page layout
  // (`doc-pages.js`) and the header and footer (`doc-page-frame.js`) follow it, the workspace snapshot keeps it (one
  // undo step) and the save payload carries it as `pageSetup`.

  const TWIPS_PER_MM = 1440 / 25.4;
  const PX_PER_TWIP = 1 / 15;
  const HWPUNIT_PER_TWIP = 5;
  // Largest paper side or margin the engine keeps (`MAX_PAGE_MARGIN_TWIPS`, 22 inches) and the least body it leaves
  // (`MIN_PAGE_BODY_TWIPS`, 10 mm).
  const MAX_TWIPS = 31680;
  const MIN_BODY_TWIPS = 567;
  const MIN_BODY_MM = 10;
  // The reference editor's paper list in HWPUNIT (`page-setup-dialog.ts` 38-45) and its match tolerance (line 12).
  const PRESETS = [["A4", 59528, 84188], ["A3", 84188, 119055], ["B4", 72850, 103040], ["B5", 51502, 72850], ["Letter", 62208, 80496], ["Legal", 62208, 102816]];
  const PRESET_TOLERANCE_HU = 3;
  const CUSTOM = "custom";
  // The two papers the page layout knew before a setup existed (`doc-pages-core.js` `PAPER_PX`), in twips.
  const PAPER_TWIPS = { A4: [11906, 16838], Letter: [12240, 15840] };
  const KEYS = ["width", "height", "left", "right", "top", "bottom", "header", "footer"];
  // The binding (제본) follows the eight values when it is not the default: its gutter in twips and its kind (0 한쪽, 1 맞쪽,
  // 2 위로, the engine's `RichBindingKind`). A page bound at the top takes its gutter from the height, the others from the width.
  const BINDING_KEYS = ["gutter", "binding"];
  const BINDING_KINDS = ["single", "duplex", "top", "bookfold"];
  const DUPLEX_BINDING = 1;
  const TOP_BINDING = 2;
  // 책 접기 (DOCX `w:bookFoldPrinting`): the pages are a folded booklet; Word turns the page to landscape for it.
  const BOOKFOLD_BINDING = 3;
  // The new-document margins of a page without a setup (`RichPageMargins::DOC_DEFAULT` / `HWP_DEFAULT` / `PAGES_DEFAULT`).
  const DEFAULT_SIDE = { top: 1701, bottom: 1440, left: 1440, right: 1440, header: 851, footer: 992 };
  const HWP_DEFAULT_SIDE = { top: 1984, bottom: 1701, left: 1701, right: 1701, header: 1134, footer: 850 };
  const PAGES_DEFAULT_SIDE = { top: 1134, bottom: 1134, left: 1134, right: 1134, header: 709, footer: 850 };
  // The margin sets 여백 전환 goes through, in order: the new-document margins (`RichPageMargins::DOC_DEFAULT`),
  // then narrow and wide ones (twips, the engine's form).
  const MARGIN_KEYS = ["top", "bottom", "header", "footer", "left", "right"];
  const MARGIN_PRESETS = [
    { top: 1701, bottom: 1440, header: 851, footer: 992, left: 1440, right: 1440 },
    { top: 1134, bottom: 1134, header: 567, footer: 567, left: 851, right: 851 },
    { top: 2551, bottom: 2268, header: 1417, footer: 1134, left: 2268, right: 2268 },
  ];
  const DEFAULT_STORAGE_KEY = "consorsoffice.doc-page-setup-default";
  const VERTICAL_ALIGNS = ["top", "center", "both", "bottom"];
  const GRID_TYPES = ["default", "lines", "linesAndChars", "snapToChars"];
  const DIRECTIONS = ["ltr", "rtl"];
  const TEXT_DIRECTIONS = ["horizontal", "vertical"];
  const DEFAULT_GRID = { type: "default", charsPerLine: 35, linesPerPage: 25 };
  const DEFAULT_DRAWING_GRID = {
    horizontalSpacing: 180,
    verticalSpacing: 180,
    useMargins: true,
    horizontalOrigin: 0,
    verticalOrigin: 0,
    display: false,
    horizontalEvery: 2,
    verticalEvery: 1,
  };
  const MAX_DRAWING_GRID_EVERY = 30;
  const MAX_GRID_COLUMNS = 12;
  const GRID_MAX_CHARS = host.__CONSORSOFFICE_DOC_PAGES_CORE__?.MAX_GRID_CHARS_PER_LINE ?? 45;
  const GRID_MAX_LINES = host.__CONSORSOFFICE_DOC_PAGES_CORE__?.MAX_GRID_LINES_PER_PAGE ?? 50;
  const GRID_MAX_LINE_PITCH = host.__CONSORSOFFICE_DOC_PAGES_CORE__?.MAX_GRID_LINE_PITCH ?? 65535;
  const GRID_MAX_CHAR_SPACE = host.__CONSORSOFFICE_DOC_PAGES_CORE__?.MAX_GRID_CHAR_SPACE ?? 32767;
  const TWIPS_PER_PT = 20;
  const MSG_NO_EDITOR = "열린 문서가 없습니다";
  const MSG_TOO_BIG = "용지 크기와 여백은 " + Math.floor((MAX_TWIPS / TWIPS_PER_MM) * 10) / 10 + "mm 이하여야 합니다.";
  const MSG_BINDING = "제본 설정이 올바르지 않습니다.";
  const MSG_PAGED_ONLY = "쪽 보기에서만 설정";
  const MSG_DEFAULT_SAVED = "기본 페이지 설정 적용";

  function loadStoredDocDefault(env) {
    try {
      const raw = JSON.parse(env?.localStorage?.getItem?.(DEFAULT_STORAGE_KEY) ?? "null");
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
      const setup = {};
      for (const k of KEYS) {
        if (!Number.isInteger(raw[k]) || raw[k] < 0 || raw[k] > MAX_TWIPS) return null;
        setup[k] = raw[k];
      }
      setup.gutter = Number.isInteger(raw.gutter) && raw.gutter >= 0 && raw.gutter <= MAX_TWIPS ? raw.gutter : 0;
      setup.binding = Number.isInteger(raw.binding) && raw.binding >= 0 && raw.binding < BINDING_KINDS.length ? raw.binding : 0;
      if (violation(setup, "DOC", false) !== null) return null;
      const verticalAlign = VERTICAL_ALIGNS.includes(raw.verticalAlign) ? raw.verticalAlign : "top";
      const direction = DIRECTIONS.includes(raw.direction) ? raw.direction : "ltr";
      const textDirection = TEXT_DIRECTIONS.includes(raw.textDirection) ? raw.textDirection : "horizontal";
      const docGrid = raw.docGrid ? cleanGrid(raw.docGrid) : null;
      const drawingGrid = raw.drawingGrid ? cleanDrawingGrid(raw.drawingGrid) : null;
      return {
        setup,
        evenOdd: raw.evenOdd === true,
        firstPage: raw.firstPage === true,
        suppressEndnotes: raw.suppressEndnotes === true,
        verticalAlign,
        direction,
        textDirection,
        ...(docGrid && docGrid.type !== "default" ? { docGrid } : {}),
        ...(drawingGrid && !isDefaultDrawingGrid(drawingGrid) ? { drawingGrid } : {}),
      };
    } catch {
      return null;
    }
  }

  function saveStoredDocDefault(env, entry) {
    try {
      const payload = {
        ...Object.fromEntries([...KEYS, ...BINDING_KEYS].map((k) => [k, entry.setup[k] ?? 0])),
        evenOdd: Boolean(entry.evenOdd),
        firstPage: Boolean(entry.firstPage),
        suppressEndnotes: Boolean(entry.suppressEndnotes),
        verticalAlign: VERTICAL_ALIGNS.includes(entry.verticalAlign) ? entry.verticalAlign : "top",
      };
      if (entry.direction === "rtl") payload.direction = "rtl";
      if (entry.textDirection === "vertical") payload.textDirection = "vertical";
      if (entry.docGrid && entry.docGrid.type !== "default") payload.docGrid = payloadDocGrid(entry.docGrid);
      if (entry.drawingGrid && !isDefaultDrawingGrid(entry.drawingGrid)) payload.drawingGrid = cleanDrawingGrid(entry.drawingGrid);
      env?.localStorage?.setItem?.(DEFAULT_STORAGE_KEY, JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  const round1 = (v) => Math.round(v * 10) / 10;
  const twipsToMm = (twips) => round1(twips / TWIPS_PER_MM);
  const mmToTwips = (mm) => Math.round(mm * TWIPS_PER_MM);
  const presetTwips = ([, w, h]) => [Math.round(w / HWPUNIT_PER_TWIP), Math.round(h / HWPUNIT_PER_TWIP)];

  // The preset a paper of `width` by `height` twips is, in either orientation, or null.
  function matchPreset(width, height) {
    const same = (a, b) => Math.abs(a * HWPUNIT_PER_TWIP - b) <= PRESET_TOLERANCE_HU;
    return PRESETS.find(([, w, h]) => (same(width, w) && same(height, h)) || (same(width, h) && same(height, w))) ?? null;
  }

  // `data-eo-page` as a setup, or null when it is absent or malformed.
  function parse(text) {
    const parts = String(text ?? "").split(",").map(Number);
    if (parts.length !== KEYS.length && parts.length !== KEYS.length + BINDING_KEYS.length) return null;
    if (!parts.every((v, i) => Number.isInteger(v) && v >= 0 && v <= (i === KEYS.length + 1 ? BOOKFOLD_BINDING : MAX_TWIPS))) return null;
    return Object.fromEntries([...KEYS, ...BINDING_KEYS].map((key, i) => [key, parts[i] ?? 0]));
  }

  const encode = (setup) => {
    const bound = (setup.gutter ?? 0) > 0 || (setup.binding ?? 0) > 0;
    return [...KEYS, ...(bound ? BINDING_KEYS : [])].map((key) => setup[key] ?? 0).join(",");
  };

  // The setup is usable: every value within the engine's bounds, the header and footer distances inside their
  // margins, and a body of at least 10 mm in both directions. Returns the reason or null.
  function violation(setup, mod = "DOC", pages = false) {
    if (![...KEYS, "gutter"].every((key) => Number.isInteger(setup[key] ?? 0) && (setup[key] ?? 0) >= 0 && (setup[key] ?? 0) <= MAX_TWIPS)) return MSG_TOO_BIG;
    const binding = setup.binding ?? 0;
    if (!Number.isInteger(binding) || binding < 0 || binding >= BINDING_KINDS.length) return MSG_BINDING;
    const hfPair = mod === "HWP" || pages ? "머리말·꼬리말" : "머리글·바닥글";
    const tbPair = pages ? "상단·하단" : "위쪽·아래쪽";
    if ((setup.header ?? 0) > (setup.top ?? 0) || (setup.footer ?? 0) > (setup.bottom ?? 0)) {
      return hfPair + " 여백은 " + tbPair + " 여백보다 클 수 없습니다.";
    }
    const mm = (twips) => (twips / TWIPS_PER_MM).toFixed(1);
    const atTop = setup.binding === TOP_BINDING;
    const gutter = setup.gutter ?? 0;
    const width = setup.width - setup.left - setup.right - (atTop ? 0 : gutter);
    const height = setup.height - setup.top - setup.bottom - (atTop ? gutter : 0);
    if (width < MIN_BODY_TWIPS) {
      return "좌우 여백이 너무 커서 본문이 남지 않습니다 (본문 너비 " + mm(width) + "mm, 최소 " + MIN_BODY_MM + "mm). 왼쪽·오른쪽 여백을 줄여주세요.";
    }
    if (height < MIN_BODY_TWIPS) {
      return "위아래 여백이 너무 커서 본문이 남지 않습니다 (본문 높이 " + mm(height) + "mm, 최소 " + MIN_BODY_MM + "mm). " + tbPair + "·" + hfPair + " 여백을 줄여주세요.";
    }
    return null;
  }

  // The dialog's fields (mm). HWP displays top/bottom as distances to the header/footer bands and header/footer as
  // band heights; DOC displays independent distances from each paper edge. The engine stores body, header, and footer
  // distances from paper edges.
  function toFields(setup, mod = "DOC") {
    const hwp = mod === "HWP";
    return {
      width: twipsToMm(setup.width),
      height: twipsToMm(setup.height),
      left: twipsToMm(setup.left),
      right: twipsToMm(setup.right),
      top: twipsToMm(hwp ? setup.header : setup.top),
      header: twipsToMm(hwp ? Math.max(0, setup.top - setup.header) : setup.header),
      bottom: twipsToMm(hwp ? setup.footer : setup.bottom),
      footer: twipsToMm(hwp ? Math.max(0, setup.bottom - setup.footer) : setup.footer),
      gutter: twipsToMm(setup.gutter ?? 0),
    };
  }

  // The setup of the dialog's fields (numbers in mm). A field the user left as it was shown keeps its exact twips, so
  // pressing 확인 does not round a file's values to a tenth of a millimetre.
  function fromFields(fields, original, mod = "DOC") {
    const shown = original ? toFields(original, mod) : null;
    const kept = (key) => shown !== null && fields[key] === shown[key];
    const twips = (key, exact) => (kept(key) ? exact : mmToTwips(Number(fields[key]) || 0));
    let top;
    let bottom;
    let header;
    let footer;
    if (mod === "HWP") {
      header = twips("top", original?.header);
      footer = twips("bottom", original?.footer);
      const headerArea = kept("header") ? Math.max(0, original.top - original.header) : mmToTwips(Number(fields.header) || 0);
      const footerArea = kept("footer") ? Math.max(0, original.bottom - original.footer) : mmToTwips(Number(fields.footer) || 0);
      top = header + headerArea;
      bottom = footer + footerArea;
    } else {
      top = twips("top", original?.top);
      bottom = twips("bottom", original?.bottom);
      header = twips("header", original?.header);
      footer = twips("footer", original?.footer);
    }
    return {
      width: twips("width", original?.width),
      height: twips("height", original?.height),
      left: twips("left", original?.left),
      right: twips("right", original?.right),
      top,
      bottom,
      header,
      footer,
      gutter: twips("gutter", original?.gutter ?? 0),
      binding: Number(fields.binding) || 0,
    };
  }

  // The setup of an open answer's `pageSetup` (`{ paper, margins }`, either may be missing), or null without one.
  function fromDecoded(pageSetup, mod) {
    const paper = pageSetup?.paper;
    const margins = pageSetup?.margins;
    if (!paper && !margins) return null;
    const kind = BINDING_KINDS.indexOf(pageSetup?.binding?.kind);
    const binding = { gutter: Number(pageSetup?.binding?.gutter) || 0, binding: Math.max(0, kind) };
    const side = mod === "HWP" ? HWP_DEFAULT_SIDE : DEFAULT_SIDE;
    const setup = { width: 11906, height: 16838, ...side, ...(paper ?? {}), ...(margins ?? {}), ...binding };
    return violation(setup) === null && setup.header <= setup.top && setup.footer <= setup.bottom ? setup : null;
  }

  const px = (twips) => Math.round(twips * PX_PER_TWIP * 100) / 100;

  // The layout style fields that carry a setup in a workspace snapshot (`captureDocLayoutStyle`).
  function layoutFields(setup) {
    if (!setup) return { eoPage: "", padding: "", maxWidth: "", paperSize: "" };
    return {
      eoPage: encode(setup),
      // The gutter is margin on the bound side (a facing-pages binding is drawn as the odd page's).
      padding: (setup.binding === TOP_BINDING ? [setup.top + (setup.gutter ?? 0), setup.right, setup.bottom, setup.left] : [setup.top, setup.right, setup.bottom, setup.left + (setup.gutter ?? 0)]).map((v) => px(v) + "px").join(" "),
      maxWidth: "",
      paperSize: "",
    };
  }

  // A character grid in the form `eoWordMeta` and the engine share (PD-1041 · PD-1045): `linePitch` and
  // `charSpace` in twips are kept only when the grid has them (a custom spacing).
  function cleanGrid(grid) {
    if (!grid || typeof grid !== "object") return { ...DEFAULT_GRID };
    const out = {
      type: GRID_TYPES.includes(grid.type) ? grid.type : "default",
      charsPerLine: Number.isInteger(grid.charsPerLine) ? Math.max(1, Math.min(GRID_MAX_CHARS, grid.charsPerLine)) : Number(grid.charsPerLine) > 0 ? Math.max(1, Math.min(GRID_MAX_CHARS, Math.round(Number(grid.charsPerLine)))) : DEFAULT_GRID.charsPerLine,
      linesPerPage: Number.isInteger(grid.linesPerPage) ? Math.max(1, Math.min(GRID_MAX_LINES, grid.linesPerPage)) : Number(grid.linesPerPage) > 0 ? Math.max(1, Math.min(GRID_MAX_LINES, Math.round(Number(grid.linesPerPage)))) : DEFAULT_GRID.linesPerPage,
    };
    const linePitch = Math.trunc(Number(grid.linePitch) || 0);
    if (linePitch > 0) out.linePitch = Math.min(GRID_MAX_LINE_PITCH, linePitch);
    const charSpace = Math.trunc(Number(grid.charSpace) || 0);
    if (charSpace > 0) out.charSpace = Math.min(GRID_MAX_CHAR_SPACE, charSpace);
    return out;
  }

  // The `docGrid` of the save payload: the four flow keys, plus the spacing twips when present.
  function payloadDocGrid(grid) {
    const clean = cleanGrid(grid);
    const out = { type: clean.type, charsPerLine: clean.charsPerLine, linesPerPage: clean.linesPerPage };
    if (clean.linePitch) out.linePitch = clean.linePitch;
    if (clean.charSpace) out.charSpace = clean.charSpace;
    return out;
  }

  function cleanDrawingGrid(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...DEFAULT_DRAWING_GRID };
    const hSpacing = Number.isInteger(raw.horizontalSpacing) && raw.horizontalSpacing >= 1 && raw.horizontalSpacing <= MAX_TWIPS
      ? raw.horizontalSpacing
      : DEFAULT_DRAWING_GRID.horizontalSpacing;
    const vSpacing = Number.isInteger(raw.verticalSpacing) && raw.verticalSpacing >= 1 && raw.verticalSpacing <= MAX_TWIPS
      ? raw.verticalSpacing
      : DEFAULT_DRAWING_GRID.verticalSpacing;
    const useMargins = raw.useMargins !== false;
    const hOrigin = Number.isInteger(raw.horizontalOrigin) && raw.horizontalOrigin >= 0 && raw.horizontalOrigin <= MAX_TWIPS ? raw.horizontalOrigin : 0;
    const vOrigin = Number.isInteger(raw.verticalOrigin) && raw.verticalOrigin >= 0 && raw.verticalOrigin <= MAX_TWIPS ? raw.verticalOrigin : 0;
    const display = raw.display === true;
    const hEvery = Number.isInteger(raw.horizontalEvery) && raw.horizontalEvery >= 0 && raw.horizontalEvery <= MAX_DRAWING_GRID_EVERY ? raw.horizontalEvery : DEFAULT_DRAWING_GRID.horizontalEvery;
    const vEvery = Number.isInteger(raw.verticalEvery) && raw.verticalEvery >= 0 && raw.verticalEvery <= MAX_DRAWING_GRID_EVERY ? raw.verticalEvery : DEFAULT_DRAWING_GRID.verticalEvery;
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

  function isDefaultDrawingGrid(grid) {
    const g = cleanDrawingGrid(grid);
    return g.horizontalSpacing === DEFAULT_DRAWING_GRID.horizontalSpacing
      && g.verticalSpacing === DEFAULT_DRAWING_GRID.verticalSpacing
      && g.useMargins === DEFAULT_DRAWING_GRID.useMargins
      && g.horizontalOrigin === DEFAULT_DRAWING_GRID.horizontalOrigin
      && g.verticalOrigin === DEFAULT_DRAWING_GRID.verticalOrigin
      && g.display === DEFAULT_DRAWING_GRID.display
      && g.horizontalEvery === DEFAULT_DRAWING_GRID.horizontalEvery
      && g.verticalEvery === DEFAULT_DRAWING_GRID.verticalEvery;
  }

  // The frame-level flow fields of `eoWordMeta` that travel in `pageSetup` (PD-1041 · PD-1045 · PD-1091).
  function payloadExtrasOf(meta) {
    const out = {};
    if (meta?.paperSource) out.paperSource = { first: meta.paperSource.first, other: meta.paperSource.other };
    if (meta?.direction === "rtl") out.direction = "rtl";
    if (meta?.docGrid) out.docGrid = payloadDocGrid(meta.docGrid);
    if (meta?.textDirection === "vertical") out.textDirection = "vertical";
    if (meta?.drawingGrid) {
      const dg = cleanDrawingGrid(meta.drawingGrid);
      if (!isDefaultDrawingGrid(dg)) out.drawingGrid = dg;
    }
    return out;
  }

  // The save payload's `pageSetup` for a `data-eo-page` value and its `eoWordMeta` flow fields, or nothing.
  function payloadOf(text, wordMetaText) {
    const setup = parse(text);
    const meta = wordMetaText ? host.__CONSORSOFFICE_SAVE_DOC_META__?.readWordMeta?.(wordMetaText) : null;
    const extras = meta ? payloadExtrasOf(meta) : {};
    const hasExtras = Object.keys(extras).length > 0;
    if (!setup || violation(setup) !== null || setup.header > setup.top || setup.footer > setup.bottom) {
      return hasExtras ? { pageSetup: extras } : {};
    }
    const out = {
      pageSetup: {
        paper: { width: setup.width, height: setup.height },
        margins: { top: setup.top, bottom: setup.bottom, header: setup.header, footer: setup.footer, left: setup.left, right: setup.right },
        ...extras,
      },
    };
    if (setup.gutter > 0 || setup.binding > 0) out.pageSetup.binding = { kind: BINDING_KINDS[setup.binding], gutter: setup.gutter };
    return out;
  }

  function applyToEditor(editor, setup) {
    const fields = layoutFields(setup);
    editor.dataset.eoPage = fields.eoPage;
    editor.style.padding = fields.padding;
    editor.style.maxWidth = fields.maxWidth;
    delete editor.dataset.paperSize;
  }

  // ---- dialog ---------------------------------------------------------------------------------

  function createDocPageSetup(deps) {
    const { document, withUndo, setFeedback } = deps;
    const env = deps.env || host;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
    const byId = (id) => document.getElementById(id);
    const FIELD_IDS = { gutter: "doc-ps-gutter", width: "doc-ps-width", height: "doc-ps-height", left: "doc-ps-left", right: "doc-ps-right", top: "doc-ps-top", bottom: "doc-ps-bottom", header: "doc-ps-header", footer: "doc-ps-footer" };
    let original = null;

    const isHwp = () => (deps.getActiveModule?.() ?? byId("app")?.dataset?.module) === "HWP";
    const activeMod = () => (isHwp() ? "HWP" : "DOC");
    const isPages = () => !isHwp() && byId("doc-editor")?.dataset?.eoDocFlavor === "pages";
    const defaultSide = () => (isHwp() ? HWP_DEFAULT_SIDE : isPages() ? PAGES_DEFAULT_SIDE : DEFAULT_SIDE);

    // The setup the document has now: its own, else what the page layout shows (the paper, the padding and the
    // header and footer distances the page frame uses).
    function current(editor) {
      const own = parse(editor.dataset.eoPage);
      if (own) return own;
      const storedDoc = !isHwp() && !isPages() ? loadStoredDocDefault(env) : null;
      const side = defaultSide();
      const core = host.__CONSORSOFFICE_DOC_PAGES_CORE__;
      const cs = env.getComputedStyle?.(editor);
      const pad = (name, fallback) => {
        const value = Number.parseFloat(cs?.[name]);
        return Number.isFinite(value) ? Math.round(value / PX_PER_TWIP) : fallback;
      };
      const { paper: name, landscape: turned } = core.paperOf(editor);
      const [short, long] = PAPER_TWIPS[name] ?? PAPER_TWIPS.A4;
      const topPx = Number.parseFloat(cs?.paddingTop);
      const defTopPx = isHwp() ? 132.27 : isPages() ? 75.6 : 113.4;
      const isDefaultPad = !Number.isFinite(topPx) || Math.abs(topPx - defTopPx) <= 0.2;
      if (storedDoc && isDefaultPad && !editor.dataset.paperSize && !editor.style.maxWidth) {
        return { ...storedDoc.setup };
      }
      const setup = {
        width: turned ? long : short, height: turned ? short : long,
        left: isDefaultPad ? side.left : pad("paddingLeft", side.left),
        right: isDefaultPad ? side.right : pad("paddingRight", side.right),
        top: isDefaultPad ? side.top : pad("paddingTop", side.top),
        bottom: isDefaultPad ? side.bottom : pad("paddingBottom", side.bottom),
        header: side.header, footer: side.footer,
      };
      const frame = deps.getFrameMargins?.() ?? null;
      Object.assign(setup, frame ? { top: frame.top, bottom: frame.bottom, header: frame.header, footer: frame.footer } : isDefaultPad ? {} : { header: setup.top, footer: setup.bottom });
      return setup;
    }

    // The binding kind the dialog shows. Each product has its own controls over the engine's one `RichBindingKind`: the
    // reference editor's 한쪽·맞쪽·위로 cards (HWP), 여러 페이지 (기본 · 여백 미러) with 제본용 여백 위치 (왼쪽 · 위쪽) (Word) and
    // the 페이지 마주보기 check box (Pages, which has no gutter and no top binding).
    function bindingNow() {
      if (isHwp()) return BINDING_IDS.findIndex((id) => kit.checked(id));
      if (isPages()) return kit.checked("doc-ps-facing") ? DUPLEX_BINDING : 0;
      const multi = Number(kit.val("doc-ps-multi"));
      return multi === DUPLEX_BINDING || multi === BOOKFOLD_BINDING ? multi : Number(kit.val("doc-ps-gutter-pos")) || 0;
    }

    function readFields() {
      const fields = Object.fromEntries(Object.entries(FIELD_IDS).map(([key, id]) => [key, Number.parseFloat(kit.val(id)) || 0]));
      fields.binding = bindingNow();
      return fields;
    }

    function writeFields(fields) {
      for (const [key, id] of Object.entries(FIELD_IDS)) kit.setVal(id, Number(fields[key]).toFixed(1));
    }

    const landscape = () => kit.checked("doc-ps-landscape");
    const BINDING_IDS = ["doc-ps-single", "doc-ps-duplex", "doc-ps-top-binding"];

    const setTxt = (id, text) => {
      const el = byId(id);
      if (el) el.textContent = text;
    };

    // Facing pages (맞쪽, 여백 미러, 페이지 마주보기) name the side margins 안쪽 and 바깥쪽; Word keeps its position box off then.
    function markBinding() {
      for (const id of BINDING_IDS) byId(id)?.closest(".icon-radio-card")?.classList.toggle("selected", kit.checked(id));
      const facing = !isHwp() && [DUPLEX_BINDING, BOOKFOLD_BINDING].includes(bindingNow());
      const word = !isHwp() && !isPages();
      setTxt("doc-ps-left-label", (facing ? "안쪽" : "왼쪽") + (word ? (facing ? ":" : "(L):") : ""));
      setTxt("doc-ps-right-label", (facing ? "바깥쪽" : "오른쪽") + (word ? (facing ? ":" : "(R):") : ""));
      const position = byId("doc-ps-gutter-pos");
      if (position) position.disabled = facing;
    }

    function updatePreview() {
      const sheet = byId("doc-ps-preview-sheet");
      const linesGroup = byId("doc-ps-preview-lines");
      if (!sheet || !linesGroup) return;
      const wide = landscape();
      if (wide) {
        sheet.setAttribute("x", "4");
        sheet.setAttribute("y", "16");
        sheet.setAttribute("width", "92");
        sheet.setAttribute("height", "68");
      } else {
        sheet.setAttribute("x", "16");
        sheet.setAttribute("y", "2");
        sheet.setAttribute("width", "68");
        sheet.setAttribute("height", "96");
      }
      const x1 = wide ? 16 : 28;
      const x2 = wide ? 84 : 72;
      const xLast = wide ? 62 : 55;
      const topY = wide ? 26 : 16;
      const botY = wide ? 74 : 84;
      const lines = Array.from(linesGroup.querySelectorAll("line"));
      const count = lines.length;
      const isVertical = !isHwp() && !isPages() && radioValue("doc-ps-text-direction", TEXT_DIRECTIONS, "horizontal") === "vertical";
      if (isVertical) {
        const stepX = count > 1 ? (x2 - x1) / (count - 1) : 0;
        const midY = Math.round((topY + (botY - topY) * 0.62) * 10) / 10;
        lines.forEach((line, idx) => {
          const x = Math.round((x2 - idx * stepX) * 10) / 10;
          line.setAttribute("x1", String(x));
          line.setAttribute("x2", String(x));
          line.setAttribute("y1", String(topY));
          line.setAttribute("y2", String(idx === count - 1 ? midY : botY));
        });
        return;
      }
      const valign = kit.val("doc-ps-valign") || "top";
      const baseGap = wide ? 6 : 8.5;
      const blockH = (count - 1) * baseGap;
      let startY = topY;
      let stepY = baseGap;
      if (valign === "center") startY = topY + Math.max(0, (botY - topY - blockH) / 2);
      else if (valign === "bottom") startY = Math.max(topY, botY - blockH);
      else if (valign === "both" && count > 1) stepY = (botY - topY) / (count - 1);
      lines.forEach((line, idx) => {
        const y = Math.round((startY + idx * stepY) * 10) / 10;
        line.setAttribute("x1", String(x1));
        line.setAttribute("x2", String(idx === count - 1 ? xLast : x2));
        line.setAttribute("y1", String(y));
        line.setAttribute("y2", String(y));
      });
    }

    function markOrientation() {
      for (const id of ["doc-ps-portrait", "doc-ps-landscape"]) byId(id)?.closest(".icon-radio-card")?.classList.toggle("selected", kit.checked(id));
      updatePreview();
    }

    // The paper list's value for the width and length shown, or the custom entry.
    function syncPaper() {
      const width = mmToTwips(kit.val(FIELD_IDS.width));
      const height = mmToTwips(kit.val(FIELD_IDS.height));
      const found = matchPreset(width, height);
      kit.setSelect("doc-ps-paper", found ? found[0] : CUSTOM);
      const fixed = Boolean(found);
      byId(FIELD_IDS.width).disabled = fixed;
      byId(FIELD_IDS.height).disabled = fixed;
    }

    function onPaperChange() {
      const preset = PRESETS.find(([name]) => name === kit.val("doc-ps-paper"));
      const fixed = Boolean(preset);
      if (preset) {
        const [w, h] = presetTwips(preset);
        const [width, height] = landscape() ? [h, w] : [w, h];
        kit.setVal(FIELD_IDS.width, twipsToMm(width).toFixed(1));
        kit.setVal(FIELD_IDS.height, twipsToMm(height).toFixed(1));
      }
      byId(FIELD_IDS.width).disabled = fixed;
      byId(FIELD_IDS.height).disabled = fixed;
    }

    // Turning the page swaps its width and length.
    function onOrientChange() {
      const width = kit.val(FIELD_IDS.width);
      kit.setVal(FIELD_IDS.width, kit.val(FIELD_IDS.height));
      kit.setVal(FIELD_IDS.height, width);
      markOrientation();
    }

    function populate(setup) {
      writeFields(toFields(setup, activeMod()));
      kit.setChecked(setup.width > setup.height ? "doc-ps-landscape" : "doc-ps-portrait", true);
      markOrientation();
      // Pages has no top binding: what the dialog cannot show reads as 한쪽.
      const kind = isPages() && [TOP_BINDING, BOOKFOLD_BINDING].includes(setup.binding) ? 0 : (setup.binding ?? 0);
      kit.setChecked(BINDING_IDS[kind] ?? BINDING_IDS[DUPLEX_BINDING], true);
      kit.setSelect("doc-ps-multi", [DUPLEX_BINDING, BOOKFOLD_BINDING].includes(kind) ? String(kind) : "0");
      kit.setSelect("doc-ps-gutter-pos", kind === TOP_BINDING ? "2" : "0");
      kit.setChecked("doc-ps-facing", kind === DUPLEX_BINDING);
      markBinding();
      syncPaper();
    }

    function dlg() {
      return byId("doc-page-setup-dialog");
    }

    function radioValue(name, allowed, fallback) {
      const inputs = Array.from(dlg()?.querySelectorAll?.(`input[name="${name}"]`) ?? []);
      const input = inputs.find((el) => el.checked);
      return input && allowed.includes(input.value) ? input.value : fallback;
    }

    function extraOf(meta, sec) {
      const grid = sec?.docGrid || meta?.docGrid;
      return {
        paperSource: sec?.paperSource || meta?.paperSource || { first: 0, other: 0 },
        direction: DIRECTIONS.includes(sec?.direction) ? sec.direction : meta?.direction === "rtl" ? "rtl" : "ltr",
        docGrid: cleanGrid(grid),
        textDirection: TEXT_DIRECTIONS.includes(sec?.textDirection) ? sec.textDirection : meta?.textDirection === "vertical" ? "vertical" : "horizontal",
      };
    }

    function readExtraFields() {
      const first = Math.max(0, Math.min(65535, Number.parseInt(byId("doc-ps-source-first")?.value, 10) || 0));
      const other = Math.max(0, Math.min(65535, Number.parseInt(byId("doc-ps-source-other")?.value, 10) || 0));
      const rawDir = kit.val("doc-ps-direction");
      const chars = Math.max(1, Math.min(GRID_MAX_CHARS, Number.parseInt(byId("doc-ps-grid-chars")?.value, 10) || DEFAULT_GRID.charsPerLine));
      const lines = Math.max(1, Math.min(GRID_MAX_LINES, Number.parseInt(byId("doc-ps-grid-lines")?.value, 10) || DEFAULT_GRID.linesPerPage));
      const kind = radioValue("doc-ps-grid-kind", GRID_TYPES, "default");
      const spacing = byId("doc-ps-grid-default-spacing");
      const custom = kind !== "default" && spacing && !spacing.checked;
      const grid = { type: kind, charsPerLine: chars, linesPerPage: lines };
      if (custom) {
        const charPt = Number.parseFloat(byId("doc-ps-grid-char-interval")?.value);
        const linePt = Number.parseFloat(byId("doc-ps-grid-line-interval")?.value);
        if (Number.isFinite(charPt) && charPt > 0) {
          const twips = Math.min(GRID_MAX_CHAR_SPACE, Math.round(charPt * TWIPS_PER_PT));
          if (twips > 0) grid.charSpace = twips;
        }
        if (Number.isFinite(linePt) && linePt > 0) {
          const twips = Math.min(GRID_MAX_LINE_PITCH, Math.round(linePt * TWIPS_PER_PT));
          if (twips > 0) grid.linePitch = twips;
        }
      }
      return {
        paperSource: { first, other },
        direction: DIRECTIONS.includes(rawDir) ? rawDir : "ltr",
        docGrid: grid,
        textDirection: radioValue("doc-ps-text-direction", TEXT_DIRECTIONS, "horizontal"),
      };
    }

    function ensureBinOption(id, value, label) {
      const select = byId(id);
      if (!select) return;
      const options = Array.from(select.querySelectorAll?.("option") ?? select.options ?? []);
      if (value > 0 && !options.some((o) => Number(o.value) === value)) {
        const option = document.createElement("option");
        option.value = String(value);
        option.textContent = label || `용지함 ${value}`;
        select.appendChild(option);
      }
      select.value = String(value);
    }

    function writeExtraFields(extra) {
      ensureBinOption("doc-ps-source-first", Number(extra?.paperSource?.first) || 0);
      ensureBinOption("doc-ps-source-other", Number(extra?.paperSource?.other) || 0);
      kit.setSelect("doc-ps-direction", DIRECTIONS.includes(extra?.direction) ? extra.direction : "ltr");
      const grid = cleanGrid(extra?.docGrid);
      for (const input of dlg()?.querySelectorAll?.('input[name="doc-ps-grid-kind"]') ?? []) input.checked = input.value === grid.type;
      for (const input of dlg()?.querySelectorAll?.('input[name="doc-ps-text-direction"]') ?? []) input.checked = input.value === (TEXT_DIRECTIONS.includes(extra?.textDirection) ? extra.textDirection : "horizontal");
      kit.setVal("doc-ps-grid-chars", String(grid.charsPerLine));
      kit.setVal("doc-ps-grid-lines", String(grid.linesPerPage));
      const spacing = byId("doc-ps-grid-default-spacing");
      const custom = Number(grid.linePitch) > 0 || Number(grid.charSpace) > 0;
      if (spacing) spacing.checked = !custom;
      if (Number(grid.charSpace) > 0) kit.setVal("doc-ps-grid-char-interval", (Number(grid.charSpace) / TWIPS_PER_PT).toFixed(1));
      if (Number(grid.linePitch) > 0) kit.setVal("doc-ps-grid-line-interval", (Number(grid.linePitch) / TWIPS_PER_PT).toFixed(2));
      syncGridFields({ preserveSpacing: true });
    }

    // The default printer's trays (`list_paper_sources`, PD-1045): replaces the select choices while keeping the
    // document's stored bins (a bin the printer does not list stays as an option). A browser or a shell without
    // the command leaves the generic 기본 용지함 choice.
    async function refreshPaperSources() {
      const bridge = host.__CONSORSOFFICE_DESKTOP_BRIDGE__;
      if (!bridge?.isAvailable?.() || !bridge.WINDOW_COMMANDS?.listPaperSources) return null;
      let info = null;
      try {
        info = await bridge.windowCommand("listPaperSources");
      } catch {
        return null;
      }
      if (!info || !Array.isArray(info.trays)) return info;
      for (const id of ["doc-ps-source-first", "doc-ps-source-other"]) {
        const select = byId(id);
        if (!select) continue;
        const keep = select.value || "0";
        while (select.firstChild) select.removeChild(select.firstChild);
        const base = document.createElement("option");
        base.value = "0";
        base.textContent = "기본 용지함";
        select.appendChild(base);
        const seen = new Set(["0"]);
        for (const tray of info.trays) {
          const value = Number(tray?.id);
          if (!Number.isInteger(value) || value <= 0 || seen.has(String(value))) continue;
          const option = document.createElement("option");
          option.value = String(value);
          option.textContent = String(tray.name || `용지함 ${value}`);
          if (tray.default) option.dataset.eoDefault = "true";
          select.appendChild(option);
          seen.add(String(value));
        }
        if (seen.has(keep)) select.value = keep;
        else if (keep !== "0") ensureBinOption(id, Number(keep));
        else select.value = "0";
        if (info.reason) select.title = String(info.reason);
        else select.removeAttribute("title");
      }
      return info;
    }

    function gridIntervals() {
      const width = mmToTwips(Number.parseFloat(kit.val(FIELD_IDS.width)) || 0);
      const height = mmToTwips(Number.parseFloat(kit.val(FIELD_IDS.height)) || 0);
      const left = mmToTwips(Number.parseFloat(kit.val(FIELD_IDS.left)) || 0);
      const right = mmToTwips(Number.parseFloat(kit.val(FIELD_IDS.right)) || 0);
      const top = mmToTwips(Number.parseFloat(kit.val(FIELD_IDS.top)) || 0);
      const bottom = mmToTwips(Number.parseFloat(kit.val(FIELD_IDS.bottom)) || 0);
      const chars = Math.max(1, Math.min(GRID_MAX_CHARS, Number.parseInt(byId("doc-ps-grid-chars")?.value, 10) || DEFAULT_GRID.charsPerLine));
      const lines = Math.max(1, Math.min(GRID_MAX_LINES, Number.parseInt(byId("doc-ps-grid-lines")?.value, 10) || DEFAULT_GRID.linesPerPage));
      const bodyW = Math.max(0, width - left - right);
      const bodyH = Math.max(0, height - top - bottom);
      return { bodyW, bodyH, chars, lines, charPt: bodyW / chars / TWIPS_PER_PT, linePt: bodyH / lines / TWIPS_PER_PT };
    }

    function syncGridFields(options = {}) {
      const preserveSpacing = options.preserveSpacing === true;
      const kind = radioValue("doc-ps-grid-kind", GRID_TYPES, "default");
      const active = kind !== "default";
      const usesChars = kind === "linesAndChars" || kind === "snapToChars";
      const usesLines = kind === "lines" || kind === "linesAndChars" || kind === "snapToChars";
      const charsInput = byId("doc-ps-grid-chars");
      const linesInput = byId("doc-ps-grid-lines");
      if (charsInput) charsInput.disabled = !usesChars;
      if (linesInput) linesInput.disabled = !usesLines;
      const spacing = byId("doc-ps-grid-default-spacing");
      if (spacing) {
        spacing.disabled = !active;
        if (!active) spacing.checked = true;
      }
      const custom = active && spacing && !spacing.checked;
      const charInterval = byId("doc-ps-grid-char-interval");
      const lineInterval = byId("doc-ps-grid-line-interval");
      if (charInterval) charInterval.disabled = !(custom && usesChars);
      if (lineInterval) lineInterval.disabled = !(custom && usesLines);
      const { charPt, linePt } = gridIntervals();
      if (charInterval && (!preserveSpacing || !custom || !usesChars)) charInterval.value = Number.isFinite(charPt) && charPt > 0 ? charPt.toFixed(1) : "";
      if (lineInterval && (!preserveSpacing || !custom || !usesLines)) lineInterval.value = Number.isFinite(linePt) && linePt > 0 ? linePt.toFixed(2) : "";
    }

    // 간격 typing: the interval in points sets the matching count so the stored spacing equals what was typed.
    function onCharIntervalInput() {
      const value = Number.parseFloat(byId("doc-ps-grid-char-interval")?.value);
      const { bodyW } = gridIntervals();
      const core = host.__CONSORSOFFICE_DOC_PAGES_CORE__;
      const chars = core?.charsForCharInterval?.(bodyW, value);
      if (Number.isInteger(chars)) kit.setVal("doc-ps-grid-chars", String(chars));
      syncGridFields({ preserveSpacing: true });
    }

    function onLineIntervalInput() {
      const value = Number.parseFloat(byId("doc-ps-grid-line-interval")?.value);
      const { bodyH } = gridIntervals();
      const core = host.__CONSORSOFFICE_DOC_PAGES_CORE__;
      const lines = core?.linesForLineInterval?.(bodyH, value);
      if (Number.isInteger(lines)) kit.setVal("doc-ps-grid-lines", String(lines));
      syncGridFields({ preserveSpacing: true });
    }

    // The dialog of each flavor: DOC uses the reference 3-tab page setup (PD-1002: 여백/용지/레이아웃),
    // while HWP (편집 용지) and Pages (페이지 설정) show every section at once.
    function syncDialogLabels() {
      const hwp = isHwp();
      const pages = isPages();
      const show = (id, on) => {
        const el = byId(id);
        if (el) el.hidden = !on;
      };
      const doc = !hwp && !pages;
      const dialog = byId("doc-page-setup-dialog");
      if (dialog) dialog.dataset.psFlavor = hwp ? "hwp" : pages ? "pages" : "doc";
      setTxt("doc-page-setup-title", hwp ? "편집 용지" : "페이지 설정");
      setTxt("doc-ps-orient-title", "용지 방향");
      setTxt("doc-ps-portrait-text", doc ? "세로(P)" : "세로");
      setTxt("doc-ps-landscape-text", doc ? "가로(S)" : "가로");
      setTxt("doc-ps-paper-title", hwp ? "용지 종류" : doc ? "용지 크기(R):" : "용지 크기");
      setTxt("doc-ps-width-label", hwp ? "폭" : doc ? "너비(W):" : "너비");
      setTxt("doc-ps-height-label", hwp ? "길이" : doc ? "높이(E):" : "높이");
      setTxt("doc-ps-margin-title", hwp ? "용지 여백" : pages ? "문서 여백" : "여백");
      setTxt("doc-ps-margin-top-label", pages ? "상단" : doc ? "위쪽(T):" : "위쪽");
      setTxt("doc-ps-margin-bottom-label", pages ? "하단" : doc ? "아래쪽(B):" : "아래쪽");
      setTxt("doc-ps-header-label", hwp || pages ? "머리말" : "머리글(H):");
      setTxt("doc-ps-footer-label", hwp || pages ? "꼬리말" : "바닥글(F):");
      setTxt("doc-ps-gutter-label", hwp ? "제본" : doc ? "제본용 여백(G):" : "제본용 여백");
      setTxt("doc-ps-gutter-pos-label", "제본용 여백 위치(U):");
      setTxt("doc-ps-apply-label", doc ? "적용 대상(Y):" : "적용 대상");
      setTxt("doc-ps-multi-label", doc ? "여러 페이지(M):" : "여러 페이지");
      setTxt("doc-ps-section-title", "구역");
      setTxt("doc-ps-section-start-label", "구역 시작(R):");
      setTxt("doc-ps-edge-label", "가장자리에서:");
      setTxt("doc-ps-page-layout-title", "페이지");
      setTxt("doc-ps-valign-label", "세로 맞춤(V):");
      setTxt("doc-ps-preview-title", "미리 보기");
      setTxt("doc-ps-grid-title", "텍스트 방향");
      setTxt("doc-ps-grid-direction-label", "방향:");
      setTxt("doc-ps-grid-columns-label", "단 개수(C):");
      setTxt("doc-ps-grid-rule-label", "눈금");
      setTxt("doc-ps-grid-chars-title", "문자 수");
      setTxt("doc-ps-grid-lines-title", "줄 수");
      setTxt("doc-ps-grid-chars-label", "한 줄당(E):");
      setTxt("doc-ps-grid-lines-label", "한 페이지당(R):");
      setTxt("doc-ps-grid-char-interval-label", "간격(I):");
      setTxt("doc-ps-grid-line-interval-label", "간격(T):");
      setTxt("doc-ps-supply-title", "용지 공급");
      setTxt("doc-ps-source-first-label", "첫 페이지(F):");
      setTxt("doc-ps-source-other-label", "다른 페이지(O):");
      setTxt("doc-ps-direction-label", "구역 방향(C):");
      setTxt("doc-ps-grid-chars-range", "(1-45)");
      setTxt("doc-ps-grid-lines-range", "(1-50)");
      show("doc-ps-binding-section", hwp);
      show("doc-ps-binding-title", hwp);
      show("doc-ps-binding-cards", hwp);
      show("doc-ps-binding-word", doc);
      show("doc-ps-gutter-pos-row", doc);
      for (const id of ["doc-ps-gutter-label", "doc-ps-gutter", "doc-ps-gutter-unit"]) show(id, !pages);
      show("doc-ps-facing-row", pages);
      for (const el of dialog?.querySelectorAll(".doc-ps-doc-only") ?? []) el.hidden = !doc;
      setTxt("doc-ps-layout-title", hwp || pages ? "머리말·꼬리말" : "머리글/바닥글");
      const gridPane = dialog?.querySelector?.('[data-ps-pane="grid"]');
      if (gridPane) gridPane.hidden = !doc;
      // DOC page setup uses the three reference tabs 여백, 용지, 레이아웃; other flavors show every section at once.
      show("doc-ps-tabs", doc);
      show("doc-ps-apply-row", doc);
      show("doc-ps-preview-section", doc);
      showPane(doc ? "margins" : null);
    }

    // One pane at a time under the tabs (`name` null: no tabs, every pane shows).
    function showPane(name) {
      const dialog = byId("doc-page-setup-dialog");
      if (dialog) dialog.dataset.psActivePane = name || "";
      for (const tab of dialog?.querySelectorAll("[data-ps-tab]") ?? []) {
        const on = tab.dataset.psTab === name;
        tab.classList.toggle("active", on);
        tab.setAttribute("aria-selected", on ? "true" : "false");
        tab.tabIndex = on ? 0 : -1;
      }
      for (const pane of dialog?.querySelectorAll("[data-ps-pane]") ?? []) {
        pane.hidden = name === null
          ? pane.dataset.psPane === "grid" && dialog?.dataset.psFlavor !== "doc"
          : pane.dataset.psPane !== name;
      }
      const viewOptions = byId("btn-doc-ps-view-options");
      if (viewOptions) viewOptions.hidden = name !== "paper";
      const lineNum = byId("btn-doc-ps-linenum");
      if (lineNum) lineNum.hidden = name !== "layout";
      const border = byId("btn-doc-ps-border");
      if (border) border.hidden = name !== "layout";
      const gridlines = byId("btn-doc-ps-gridlines");
      if (gridlines) gridlines.hidden = name !== "grid";
      const gridfont = byId("btn-doc-ps-gridfont");
      if (gridfont) gridfont.hidden = name !== "grid";
      if (name === "grid") syncGridFields();
    }

    // 여러 페이지 > 책 접기 turns the page to landscape, as the Word program does (two pages of the booklet on one sheet).
    function onMultiChange() {
      if (kit.val("doc-ps-multi") === String(BOOKFOLD_BINDING) && !landscape()) {
        kit.setChecked("doc-ps-landscape", true);
        onOrientChange();
      }
      markBinding();
    }

    let activeSectionIndex = 0;

    function sectionStartKind(editor, secIdx) {
      if (!editor || secIdx <= 0) return "nextPage";
      let seen = 0;
      for (const child of Array.from(editor.children || [])) {
        if (!child.dataset?.eoSectionBreak) continue;
        seen += 1;
        if (seen === secIdx) return child.dataset.eoSectionBreak;
      }
      return "nextPage";
    }

    function sectionSetupOf(editor, secIdx) {
      const base = current(editor);
      const docMeta = host.__CONSORSOFFICE_SAVE_DOC_META__;
      const meta = docMeta?.readWordMeta?.(editor.dataset.eoWordMeta);
      const sec = meta?.sectionSetups?.[secIdx];
      if (!sec) return base;
      const merged = { ...base };
      if (sec.paper) Object.assign(merged, { width: sec.paper.width, height: sec.paper.height });
      if (sec.margins) Object.assign(merged, sec.margins);
      if (sec.binding) {
        const kind = BINDING_KINDS.indexOf(sec.binding.kind);
        merged.binding = Math.max(0, kind);
        merged.gutter = Number(sec.binding.gutter) || 0;
      }
      return merged;
    }

    const HELP_BY_PANE = {
      margins: "도움말: 위·아래·좌·우 여백, 제본용 여백 및 용지 방향(세로/가로)과 여러 페이지 배치를 설정합니다.",
      paper: "도움말: 용지 크기(너비/높이)와 첫 페이지·다른 페이지의 용지 공급 용지함을 설정합니다.",
      layout: "도움말: 구역 시작·방향, 머리글/바닥글 위치, 페이지 세로 맞춤, 줄 번호와 테두리를 설정합니다.",
      grid: "도움말: 텍스트 방향(가로/세로), 단 개수, 문자 수/줄 수 눈금 및 그리드 설정을 지정합니다.",
    };
    const DG_HELP_TEXT = "도움말: 화면 눈금선의 가로·세로 간격, 여백 기준 원점 및 눈금선 표시 빈도를 설정합니다.";

    function setHelpState(btnId, statusId, on, message) {
      const btn = byId(btnId);
      if (btn) btn.setAttribute("aria-pressed", on ? "true" : "false");
      kit.note(statusId, on ? message : "");
    }

    function clearPageSetupHelp() {
      const btn = byId("btn-doc-ps-help");
      if (btn?.getAttribute("aria-pressed") === "true") {
        btn.setAttribute("aria-pressed", "false");
        kit.note("doc-page-setup-status", "");
      }
    }

    function togglePageSetupHelp() {
      const btn = byId("btn-doc-ps-help");
      if (!btn || btn.hidden) return false;
      const next = btn.getAttribute("aria-pressed") !== "true";
      const pane = dlg()?.dataset?.psActivePane || "margins";
      setHelpState("btn-doc-ps-help", "doc-page-setup-status", next, HELP_BY_PANE[pane] || HELP_BY_PANE.margins);
      return true;
    }

    function currentColumnCount(editor) {
      if (!editor) return 1;
      const styleCount = Number.parseInt(editor.style?.columnCount, 10);
      if (Number.isInteger(styleCount) && styleCount >= 1 && styleCount <= MAX_GRID_COLUMNS) return styleCount;
      return 1;
    }

    function syncDrawingGridControls() {
      const useMargins = kit.checked("doc-dg-use-margins");
      const display = kit.checked("doc-dg-display");
      for (const id of ["doc-dg-h-origin", "doc-dg-v-origin"]) {
        const el = byId(id);
        if (el) el.disabled = useMargins;
      }
      for (const id of ["doc-dg-v-every", "doc-dg-h-every"]) {
        const el = byId(id);
        if (el) el.disabled = !display;
      }
    }

    function openDrawingGrid() {
      const editor = byId("doc-editor");
      if (!editor) return false;
      const docMeta = host.__CONSORSOFFICE_SAVE_DOC_META__;
      const meta = docMeta?.readWordMeta?.(editor.dataset.eoWordMeta);
      const dg = cleanDrawingGrid(meta?.drawingGrid);
      const dgDlg = byId("doc-drawing-grid-dialog");
      if (!dgDlg) return false;
      kit.openDialog("doc-drawing-grid-dialog");
      kit.setVal("doc-dg-h-spacing", twipsToMm(dg.horizontalSpacing).toFixed(1));
      kit.setVal("doc-dg-v-spacing", twipsToMm(dg.verticalSpacing).toFixed(1));
      kit.setChecked("doc-dg-use-margins", dg.useMargins);
      kit.setVal("doc-dg-h-origin", twipsToMm(dg.horizontalOrigin).toFixed(1));
      kit.setVal("doc-dg-v-origin", twipsToMm(dg.verticalOrigin).toFixed(1));
      kit.setChecked("doc-dg-display", dg.display || editor.dataset.eoDocGridLines === "true");
      kit.setVal("doc-dg-v-every", String(dg.verticalEvery));
      kit.setVal("doc-dg-h-every", String(dg.horizontalEvery));
      syncDrawingGridControls();
      setHelpState("btn-doc-dg-help", "doc-dg-status", false, "");
      byId("doc-dg-h-spacing")?.focus?.();
      return true;
    }

    function applyDrawingGrid() {
      const editor = byId("doc-editor");
      if (!editor) return false;
      const maxMm = round1(MAX_TWIPS / TWIPS_PER_MM);
      const hMm = Number.parseFloat(kit.val("doc-dg-h-spacing"));
      const vMm = Number.parseFloat(kit.val("doc-dg-v-spacing"));
      const hOrigMm = Number.parseFloat(kit.val("doc-dg-h-origin"));
      const vOrigMm = Number.parseFloat(kit.val("doc-dg-v-origin"));
      const vEvery = Number.parseInt(kit.val("doc-dg-v-every"), 10);
      const hEvery = Number.parseInt(kit.val("doc-dg-h-every"), 10);
      if (!Number.isFinite(hMm) || hMm <= 0 || hMm > maxMm || !Number.isFinite(vMm) || vMm <= 0 || vMm > maxMm) {
        kit.note("doc-dg-status", "눈금 간격은 0.1mm 이상 " + maxMm + "mm 이하여야 합니다.");
        return false;
      }
      if (!Number.isFinite(hOrigMm) || hOrigMm < 0 || hOrigMm > maxMm || !Number.isFinite(vOrigMm) || vOrigMm < 0 || vOrigMm > maxMm) {
        kit.note("doc-dg-status", "눈금 원점은 0mm 이상 " + maxMm + "mm 이하여야 합니다.");
        return false;
      }
      if (!Number.isInteger(vEvery) || vEvery < 0 || vEvery > MAX_DRAWING_GRID_EVERY || !Number.isInteger(hEvery) || hEvery < 0 || hEvery > MAX_DRAWING_GRID_EVERY) {
        kit.note("doc-dg-status", "간격 빈도는 0~" + MAX_DRAWING_GRID_EVERY + " 사이 정수여야 합니다.");
        return false;
      }
      const next = {
        horizontalSpacing: Math.max(1, Math.min(MAX_TWIPS, mmToTwips(hMm))),
        verticalSpacing: Math.max(1, Math.min(MAX_TWIPS, mmToTwips(vMm))),
        useMargins: kit.checked("doc-dg-use-margins"),
        horizontalOrigin: Math.max(0, Math.min(MAX_TWIPS, mmToTwips(hOrigMm))),
        verticalOrigin: Math.max(0, Math.min(MAX_TWIPS, mmToTwips(vOrigMm))),
        display: kit.checked("doc-dg-display"),
        horizontalEvery: hEvery,
        verticalEvery: vEvery,
      };
      const docMeta = host.__CONSORSOFFICE_SAVE_DOC_META__;
      const run = () => {
        const before = editor.dataset.eoWordMeta ?? "";
        const meta = docMeta?.readWordMeta?.(before) ?? {};
        if (isDefaultDrawingGrid(next)) delete meta.drawingGrid;
        else meta.drawingGrid = next;
        const packed = docMeta?.packWordMeta?.(meta) ?? "";
        if (packed) editor.dataset.eoWordMeta = packed;
        else delete editor.dataset.eoWordMeta;
        if (next.display) editor.dataset.eoDocGridLines = "true";
        else delete editor.dataset.eoDocGridLines;
        host.__CONSORSOFFICE_DOC_WORD_LAYOUT__?.syncPageExtras?.(editor, meta);
        host.__CONSORSOFFICE_DOC_PAGES__?.schedule?.();
        return { changed: true };
      };
      if (withUndo) withUndo(run);
      else run();
      kit.closeDialog("doc-drawing-grid-dialog");
      kit.note("doc-page-setup-status", next.display ? "눈금 표시" : "눈금 숨김");
      return true;
    }

    function open() {
      const editor = byId("doc-editor");
      if (!editor) {
        setFeedback?.(MSG_NO_EDITOR);
        return false;
      }
      if (editor.classList.contains("manuscript-grid")) {
        setFeedback?.(MSG_PAGED_ONLY);
        return false;
      }
      syncDialogLabels();
      const docMeta = host.__CONSORSOFFICE_SAVE_DOC_META__;
      activeSectionIndex = docMeta?.sectionIndexOfCaret?.(editor) ?? 0;
      const meta = docMeta?.readWordMeta?.(editor.dataset.eoWordMeta);
      const secEntry = meta?.sectionSetups?.[activeSectionIndex];
      const hasSectionOverride = Boolean(
        secEntry?.paper
        || secEntry?.margins
        || secEntry?.binding
        || secEntry?.paperSource
        || secEntry?.direction
        || secEntry?.docGrid
        || secEntry?.textDirection,
      );
      kit.setSelect("doc-ps-apply-to", !isHwp() && !isPages() && (activeSectionIndex > 0 || hasSectionOverride) ? "section" : "whole");
      original = sectionSetupOf(editor, activeSectionIndex);
      populate(original);
      if (!isHwp() && !isPages()) {
        const stored = !editor.dataset.eoPage ? loadStoredDocDefault(env) : null;
        const extraInit = extraOf(meta, secEntry);
        if (stored && !meta?.direction && !secEntry?.direction && stored.direction === "rtl") extraInit.direction = "rtl";
        if (stored && !meta?.textDirection && !secEntry?.textDirection && stored.textDirection === "vertical") extraInit.textDirection = "vertical";
        if (stored && !meta?.docGrid && !secEntry?.docGrid && stored.docGrid) extraInit.docGrid = cleanGrid(stored.docGrid);
        writeExtraFields(extraInit);
        kit.setVal("doc-ps-grid-columns", String(currentColumnCount(editor)));
        refreshPaperSources();
        byId("doc-ps-even-odd").checked = editor.dataset.eoEvenOdd !== undefined
          ? editor.dataset.eoEvenOdd === "true"
          : Boolean(stored?.evenOdd);
        byId("doc-ps-first-diff").checked = editor.dataset.eoFirstPage !== undefined
          ? editor.dataset.eoFirstPage === "true"
          : Boolean(stored?.firstPage);
        byId("doc-ps-suppress-endnotes").checked = editor.dataset.eoSuppressEndnotes !== undefined
          ? editor.dataset.eoSuppressEndnotes === "true"
          : Boolean(stored?.suppressEndnotes);
        const vAlign = VERTICAL_ALIGNS.includes(editor.dataset.eoVerticalAlign)
          ? editor.dataset.eoVerticalAlign
          : (stored?.verticalAlign || "top");
        kit.setSelect("doc-ps-valign", vAlign);
        kit.setSelect("doc-ps-section-start", sectionStartKind(editor, activeSectionIndex));
        updatePreview();
      }
      setHelpState("btn-doc-ps-help", "doc-page-setup-status", false, "");
      kit.openDialog("doc-page-setup-dialog");
      const firstSelect = !isHwp() && !isPages() ? byId("doc-ps-gutter-pos") : byId("doc-ps-paper");
      (firstSelect?.closest?.(".custom-select")?.querySelector?.(".custom-select-trigger") || firstSelect)?.focus?.();
      return true;
    }

    function validatedSetup(mod, pages) {
      const setup = fromFields(readFields(), original, mod);
      // Pages keeps no gutter (`TP.SettingsArchive` holds only the facing-pages flag), so the hidden field cannot carry one.
      if (pages) setup.gutter = 0;
      // A listed paper keeps its exact size, not the one its rounded millimetres give.
      const preset = PRESETS.find(([name]) => name === kit.val("doc-ps-paper"));
      if (preset) {
        const [w, h] = presetTwips(preset);
        const [width, height] = setup.width > setup.height ? [h, w] : [w, h];
        if (twipsToMm(width) === twipsToMm(setup.width) && twipsToMm(height) === twipsToMm(setup.height)) Object.assign(setup, { width, height });
      }
      const refused = violation(setup, mod, pages);
      return { setup, refused };
    }

    // 확인: a setup that leaves no body keeps the dialog open with the reason; else it is applied as one undo step.
    function apply(feedbackOverride) {
      const editor = byId("doc-editor");
      if (!editor) return false;
      const mod = activeMod();
      const pages = mod !== "HWP" && editor.dataset?.eoDocFlavor === "pages";
      const { setup, refused } = validatedSetup(mod, pages);
      if (refused) {
        kit.note("doc-page-setup-status", refused);
        return false;
      }
      const scope = !isHwp() && !pages && kit.val("doc-ps-apply-to") === "section" ? "section" : "whole";
      const extra = !isHwp() && !pages ? readExtraFields() : null;
      kit.closeDialog("doc-page-setup-dialog");
      const run = () => {
        let extraChanged = false;
        if (!isHwp() && !pages) {
          const evenOdd = kit.checked("doc-ps-even-odd");
          const firstDiff = kit.checked("doc-ps-first-diff");
          const suppressEndnotes = kit.checked("doc-ps-suppress-endnotes");
          const rawVAlign = kit.val("doc-ps-valign");
          const vAlign = VERTICAL_ALIGNS.includes(rawVAlign) ? rawVAlign : "top";
          if ((editor.dataset.eoEvenOdd === "true") !== evenOdd) {
            if (evenOdd) editor.dataset.eoEvenOdd = "true";
            else delete editor.dataset.eoEvenOdd;
            extraChanged = true;
          }
          if ((editor.dataset.eoFirstPage === "true") !== firstDiff) {
            if (firstDiff) editor.dataset.eoFirstPage = "true";
            else delete editor.dataset.eoFirstPage;
            extraChanged = true;
          }
          if ((editor.dataset.eoSuppressEndnotes === "true") !== suppressEndnotes) {
            if (suppressEndnotes) editor.dataset.eoSuppressEndnotes = "true";
            else delete editor.dataset.eoSuppressEndnotes;
            extraChanged = true;
          }
          const prevVAlign = VERTICAL_ALIGNS.includes(editor.dataset.eoVerticalAlign) ? editor.dataset.eoVerticalAlign : "top";
          if (prevVAlign !== vAlign) {
            if (vAlign === "top") delete editor.dataset.eoVerticalAlign;
            else editor.dataset.eoVerticalAlign = vAlign;
            extraChanged = true;
          }
          const rawCols = Number.parseInt(byId("doc-ps-grid-columns")?.value, 10);
          const wantedCols = Number.isInteger(rawCols) ? Math.max(1, Math.min(MAX_GRID_COLUMNS, rawCols)) : 1;
          if (wantedCols !== currentColumnCount(editor)) {
            editor.style.columnCount = wantedCols > 1 ? String(wantedCols) : "";
            host.__CONSORSOFFICE_DOC_WORD_COLUMNS__?.sync?.(editor);
            extraChanged = true;
          }
          if (activeSectionIndex > 0) {
            const wantedKind = kit.val("doc-ps-section-start");
            if (["nextPage", "continuous", "evenPage", "oddPage"].includes(wantedKind)) {
              let seen = 0;
              for (const child of Array.from(editor.children || [])) {
                if (!child.dataset?.eoSectionBreak) continue;
                seen += 1;
                if (seen !== activeSectionIndex) continue;
                if (child.dataset.eoSectionBreak !== wantedKind) {
                  child.dataset.eoSectionBreak = wantedKind;
                  extraChanged = true;
                }
                break;
              }
            }
          }
        }
        const docMeta = host.__CONSORSOFFICE_SAVE_DOC_META__;
        const beforeMeta = editor.dataset.eoWordMeta ?? "";
        const meta = docMeta?.readWordMeta?.(beforeMeta) ?? {};
        if (scope === "section" && docMeta) {
          const base = current(editor);
          const count = Math.max(docMeta.sectionCountOf(editor), activeSectionIndex + 1);
          const setups = Array.isArray(meta.sectionSetups) ? meta.sectionSetups.map((s) => ({ ...s })) : [];
          while (setups.length < count) setups.push({});
          const basePaper = { width: base.width, height: base.height };
          const baseMargins = { top: base.top, bottom: base.bottom, header: base.header, footer: base.footer, left: base.left, right: base.right };
          const baseBound = (base.gutter ?? 0) > 0 || (base.binding ?? 0) > 0
            ? { kind: BINDING_KINDS[base.binding] || "single", gutter: base.gutter ?? 0 }
            : null;
          for (let k = 0; k < setups.length; k += 1) {
            if (k === activeSectionIndex) continue;
            if (!setups[k].paper) setups[k].paper = { ...basePaper };
            if (!setups[k].margins) setups[k].margins = { ...baseMargins };
            if (!setups[k].binding && baseBound) setups[k].binding = { ...baseBound };
          }
          const entry = {
            ...setups[activeSectionIndex],
            paper: { width: setup.width, height: setup.height },
            margins: { top: setup.top, bottom: setup.bottom, header: setup.header, footer: setup.footer, left: setup.left, right: setup.right },
            direction: extra.direction,
            docGrid: { ...extra.docGrid },
            textDirection: extra.textDirection,
          };
          if (extra.paperSource.first > 0 || extra.paperSource.other > 0) entry.paperSource = { ...extra.paperSource };
          else delete entry.paperSource;
          if ((setup.gutter ?? 0) > 0 || (setup.binding ?? 0) > 0) {
            entry.binding = { kind: BINDING_KINDS[setup.binding] || "single", gutter: setup.gutter ?? 0 };
          } else if (baseBound || setups.some((s, k) => k !== activeSectionIndex && s.binding && (s.binding.kind !== "single" || s.binding.gutter > 0))) {
            entry.binding = { kind: "single", gutter: 0 };
          } else {
            delete entry.binding;
          }
          setups[activeSectionIndex] = entry;
          meta.sectionSetups = setups;
          const packed = docMeta.packWordMeta(meta);
          if (packed) editor.dataset.eoWordMeta = packed;
          else delete editor.dataset.eoWordMeta;
          host.__CONSORSOFFICE_DOC_WORD_LAYOUT__?.syncPageExtras?.(editor, meta);
          if (activeSectionIndex === 0) applyToEditor(editor, setup);
          return { changed: true };
        }
        if (extra) {
          if (extra.paperSource.first > 0 || extra.paperSource.other > 0) meta.paperSource = { ...extra.paperSource };
          else delete meta.paperSource;
          if (extra.direction === "rtl") meta.direction = "rtl";
          else delete meta.direction;
          if (extra.docGrid.type !== "default") meta.docGrid = { ...extra.docGrid };
          else delete meta.docGrid;
          if (extra.textDirection === "vertical") meta.textDirection = "vertical";
          else delete meta.textDirection;
        }
        let metaChanged = false;
        if (docMeta && Array.isArray(meta.sectionSetups)) {
          meta.sectionSetups = meta.sectionSetups.map((s) => {
            const next = { ...s };
            delete next.paper;
            delete next.margins;
            delete next.binding;
            delete next.paperSource;
            delete next.direction;
            delete next.docGrid;
            delete next.textDirection;
            return next;
          });
          if (!meta.sectionSetups.some((s) => Object.keys(s).length > 0)) delete meta.sectionSetups;
        }
        if (docMeta && (extra || Array.isArray(meta.sectionSetups) || editor.dataset.eoWordMeta)) {
          const packed = docMeta.packWordMeta(meta);
          if (packed !== beforeMeta) {
            if (packed) editor.dataset.eoWordMeta = packed;
            else delete editor.dataset.eoWordMeta;
            metaChanged = true;
          }
        }
        host.__CONSORSOFFICE_DOC_WORD_LAYOUT__?.syncPageExtras?.(editor, meta);
        if (encode(setup) === editor.dataset.eoPage && !metaChanged && !extraChanged) return { changed: false };
        applyToEditor(editor, setup);
        return { changed: true };
      };
      if (withUndo) withUndo(run);
      else run();
      setFeedback?.(typeof feedbackOverride === "string" && feedbackOverride ? feedbackOverride : mod === "HWP" ? "편집 용지 적용" : scope === "section" ? "구역 페이지 설정 적용" : "페이지 설정 적용");
      editor.focus?.();
      return true;
    }

    function saveAsDefault() {
      const editor = byId("doc-editor");
      if (!editor || isHwp() || isPages()) return false;
      const { setup, refused } = validatedSetup("DOC", false);
      if (refused) {
        kit.note("doc-page-setup-status", refused);
        return false;
      }
      const extra = readExtraFields();
      const docMeta = host.__CONSORSOFFICE_SAVE_DOC_META__;
      const meta = docMeta?.readWordMeta?.(editor.dataset.eoWordMeta);
      saveStoredDocDefault(env, {
        setup,
        evenOdd: kit.checked("doc-ps-even-odd"),
        firstPage: kit.checked("doc-ps-first-diff"),
        suppressEndnotes: kit.checked("doc-ps-suppress-endnotes"),
        verticalAlign: kit.val("doc-ps-valign") || "top",
        direction: extra.direction,
        textDirection: extra.textDirection,
        docGrid: extra.docGrid,
        drawingGrid: meta?.drawingGrid,
      });
      return apply(MSG_DEFAULT_SAVED);
    }

    function activeToolbarSection(editor) {
      if (isHwp() || isPages()) return { secIdx: 0, perSection: false };
      const docMeta = host.__CONSORSOFFICE_SAVE_DOC_META__;
      const meta = docMeta?.readWordMeta?.(editor.dataset.eoWordMeta);
      if (!Array.isArray(meta?.sectionSetups) || !meta.sectionSetups.some((s) => s?.paper || s?.margins)) {
        return { secIdx: 0, perSection: false };
      }
      return { secIdx: docMeta?.sectionIndexOfCaret?.(editor) ?? 0, perSection: true };
    }

    // Applies `next` (a setup) as the page's, unless it leaves no body, in which case the reason is on the status line.
    function change(next, label, secIdx = null) {
      const mod = activeMod();
      const ed = byId("doc-editor");
      const pages = mod !== "HWP" && ed?.dataset?.eoDocFlavor === "pages";
      const refused = violation(next, mod, pages);
      if (refused) {
        setFeedback?.(refused);
        return false;
      }
      const docMeta = host.__CONSORSOFFICE_SAVE_DOC_META__;
      const meta = !isHwp() && !pages && docMeta ? docMeta.readWordMeta(ed?.dataset?.eoWordMeta) : null;
      if (meta && Array.isArray(meta.sectionSetups) && meta.sectionSetups.some((s) => s?.paper || s?.margins)) {
        const targetIdx = Number.isInteger(secIdx) && secIdx >= 0 ? secIdx : (docMeta.sectionIndexOfCaret?.(ed) ?? 0);
        const base = current(ed);
        const count = Math.max(meta.sectionSetups.length, docMeta.sectionCountOf(ed), targetIdx + 1);
        const setups = meta.sectionSetups.map((s) => ({ ...s }));
        while (setups.length < count) setups.push({});
        const basePaper = { width: base.width, height: base.height };
        const baseMargins = { top: base.top, bottom: base.bottom, header: base.header, footer: base.footer, left: base.left, right: base.right };
        for (let k = 0; k < setups.length; k += 1) {
          if (k === targetIdx) continue;
          if (!setups[k].paper) setups[k].paper = { ...basePaper };
          if (!setups[k].margins) setups[k].margins = { ...baseMargins };
        }
        setups[targetIdx] = {
          ...setups[targetIdx],
          paper: { width: next.width, height: next.height },
          margins: { top: next.top, bottom: next.bottom, header: next.header, footer: next.footer, left: next.left, right: next.right },
        };
        meta.sectionSetups = setups;
        const packed = docMeta.packWordMeta(meta);
        if (packed) ed.dataset.eoWordMeta = packed;
        if (targetIdx === 0) applyToEditor(ed, next);
      } else {
        applyToEditor(ed, next);
      }
      setFeedback?.(label);
      return true;
    }

    // 용지 방향: the page's width and length swap (the margins stay).
    function turn() {
      const editor = byId("doc-editor");
      if (!editor || editor.classList.contains("manuscript-grid")) return false;
      const { secIdx, perSection } = activeToolbarSection(editor);
      const now = perSection ? sectionSetupOf(editor, secIdx) : current(editor);
      return change({ ...now, width: now.height, height: now.width }, "용지 방향", perSection ? secIdx : null);
    }

    // 여백: the next margin set after the one the page has (the second when it has none of them).
    function nextMargins() {
      const editor = byId("doc-editor");
      if (!editor || editor.classList.contains("manuscript-grid")) return false;
      const { secIdx, perSection } = activeToolbarSection(editor);
      const now = perSection ? sectionSetupOf(editor, secIdx) : current(editor);
      const presets = [defaultSide(), MARGIN_PRESETS[1], MARGIN_PRESETS[2]];
      const at = presets.findIndex((set) => MARGIN_KEYS.every((key) => set[key] === now[key]));
      return change({ ...now, ...presets[at >= 0 ? (at + 1) % presets.length : 1] }, "여백", perSection ? secIdx : null);
    }

    function bind() {
      const bindDialog = () => {
        byId("btn-doc-ps-apply")?.addEventListener("click", () => apply());
        byId("btn-doc-ps-default")?.addEventListener("click", saveAsDefault);
        byId("doc-ps-paper")?.addEventListener("change", onPaperChange);
        byId("doc-ps-valign")?.addEventListener("change", updatePreview);
        for (const id of ["doc-ps-portrait", "doc-ps-landscape"]) byId(id)?.addEventListener("change", onOrientChange);
        for (const id of [...BINDING_IDS, "doc-ps-gutter-pos", "doc-ps-facing"]) byId(id)?.addEventListener("change", markBinding);
        byId("doc-ps-multi")?.addEventListener("change", onMultiChange);
        for (const tab of byId("doc-page-setup-dialog")?.querySelectorAll("[data-ps-tab]") ?? []) {
          tab.addEventListener("click", () => {
            clearPageSetupHelp();
            showPane(tab.dataset.psTab);
          });
        }
        byId("btn-doc-ps-help")?.addEventListener("click", () => togglePageSetupHelp());
        byId("btn-doc-ps-view-options")?.addEventListener("click", () => {
          kit.closeDialog("doc-page-setup-dialog");
          document.querySelector('.studio-menubar .md-item[data-studio-menu-cmd="doc-options"]')?.click();
        });
        byId("btn-doc-ps-border")?.addEventListener("click", () => {
          kit.closeDialog("doc-page-setup-dialog");
          document.querySelector('.studio-menubar .md-item[data-studio-menu-cmd="layout-page-border"]')?.click();
        });
        byId("btn-doc-ps-linenum")?.addEventListener("click", () => {
          kit.closeDialog("doc-page-setup-dialog");
          document.querySelector('.studio-menubar .md-item[data-studio-menu-cmd="layout-linenumbers"]')?.click();
        });
        for (const input of dlg()?.querySelectorAll?.('input[name="doc-ps-grid-kind"]') ?? []) input.addEventListener("change", () => syncGridFields());
        for (const input of dlg()?.querySelectorAll?.('input[name="doc-ps-text-direction"]') ?? []) {
          input.addEventListener("change", () => {
            syncGridFields();
            updatePreview();
          });
        }
        const colsInput = byId("doc-ps-grid-columns");
        if (colsInput) {
          colsInput.addEventListener("change", () => {
            const v = Number.parseInt(colsInput.value, 10);
            colsInput.value = String(Number.isInteger(v) ? Math.max(1, Math.min(MAX_GRID_COLUMNS, v)) : 1);
            updatePreview();
          });
        }
        for (const id of ["doc-ps-grid-chars", "doc-ps-grid-lines"]) {
          const input = byId(id);
          input?.addEventListener("input", () => syncGridFields());
          input?.addEventListener("change", () => syncGridFields());
        }
        byId("doc-ps-grid-default-spacing")?.addEventListener("change", () => syncGridFields());
        for (const id of ["doc-ps-grid-char-interval", "doc-ps-grid-line-interval"]) {
          const input = byId(id);
          input?.addEventListener("input", () => id === "doc-ps-grid-char-interval" ? onCharIntervalInput() : onLineIntervalInput());
          input?.addEventListener("change", () => id === "doc-ps-grid-char-interval" ? onCharIntervalInput() : onLineIntervalInput());
        }
        byId("btn-doc-ps-gridlines")?.addEventListener("click", () => openDrawingGrid());
        byId("btn-doc-ps-gridfont")?.addEventListener("click", () => {
          kit.closeDialog("doc-page-setup-dialog");
          document.querySelector('.studio-menubar .md-item[data-studio-menu-cmd="font-dialog"]')?.click();
        });
        const dialogEl = dlg();
        dialogEl?.addEventListener("keydown", (ev) => {
          if (ev.key === "F1" && !isHwp() && !isPages()) {
            ev.preventDefault?.();
            togglePageSetupHelp();
            return;
          }
          if (ev.key === "Escape") {
            if (dialogEl.querySelector(".custom-select.open")) return;
            if (byId("btn-doc-ps-help")?.getAttribute("aria-pressed") === "true") {
              ev.preventDefault?.();
              ev.stopImmediatePropagation?.();
              ev.stopPropagation?.();
              clearPageSetupHelp();
            }
            return;
          }
          if (!ev.altKey || ev.ctrlKey || ev.metaKey || isHwp() || isPages()) return;
          const k = String(ev.key || "").toLowerCase();
          if (!/^[a-z]$/.test(k)) return;
          const pane = dialogEl.dataset.psActivePane || "margins";
          const byPane = {
            margins: { t: "doc-ps-top", b: "doc-ps-bottom", l: "doc-ps-left", r: "doc-ps-right", g: "doc-ps-gutter", u: "doc-ps-gutter-pos", p: "doc-ps-portrait", s: "doc-ps-landscape", m: "doc-ps-multi" },
            paper: { r: "doc-ps-paper", w: "doc-ps-width", e: "doc-ps-height", f: "doc-ps-source-first", o: "doc-ps-source-other", t: "btn-doc-ps-view-options" },
            layout: { r: "doc-ps-section-start", c: "doc-ps-direction", u: "doc-ps-suppress-endnotes", o: "doc-ps-even-odd", p: "doc-ps-first-diff", h: "doc-ps-header", f: "doc-ps-footer", v: "doc-ps-valign", n: "btn-doc-ps-linenum", b: "btn-doc-ps-border" },
            grid: { z: 'input[name="doc-ps-text-direction"][value="horizontal"]', v: 'input[name="doc-ps-text-direction"][value="vertical"]', c: "doc-ps-grid-columns", n: 'input[name="doc-ps-grid-kind"][value="default"]', o: 'input[name="doc-ps-grid-kind"][value="lines"]', h: 'input[name="doc-ps-grid-kind"][value="linesAndChars"]', x: 'input[name="doc-ps-grid-kind"][value="snapToChars"]', e: "doc-ps-grid-chars", i: "doc-ps-grid-char-interval", a: "doc-ps-grid-default-spacing", r: "doc-ps-grid-lines", t: "doc-ps-grid-line-interval", w: "btn-doc-ps-gridlines", f: "btn-doc-ps-gridfont" },
          };
          const common = { y: "doc-ps-apply-to", d: "btn-doc-ps-default" };
          const targetSpec = byPane[pane]?.[k] || common[k];
          if (!targetSpec) return;
          const el = targetSpec.startsWith("input[") ? dialogEl.querySelector(targetSpec) : byId(targetSpec);
          if (!el || el.disabled || el.hidden) return;
          ev.preventDefault?.();
          if (el.tagName === "BUTTON") {
            el.click();
          } else if (el.type === "radio" || el.type === "checkbox") {
            if (el.type === "radio") el.checked = true;
            else el.checked = !el.checked;
            el.dispatchEvent?.({ type: "change", target: el, bubbles: true });
            el.focus?.();
          } else {
            (el.closest?.(".custom-select")?.querySelector?.(".custom-select-trigger") || el).focus?.();
          }
        }, true);
        dialogEl?.addEventListener("cancel", (ev) => {
          if (dialogEl.querySelector(".custom-select.open")) return;
          if (byId("btn-doc-ps-help")?.getAttribute("aria-pressed") === "true") {
            ev.preventDefault?.();
            clearPageSetupHelp();
          }
        });
        dialogEl?.addEventListener("close", () => clearPageSetupHelp());
        // A field cannot go below zero or past the engine's bound (the reference clamps the minimum on `change`).
        const max = round1(MAX_TWIPS / TWIPS_PER_MM);
        for (const id of Object.values(FIELD_IDS)) {
          const input = byId(id);
          input?.setAttribute("max", String(max));
          input?.addEventListener("change", () => {
            const value = Number.parseFloat(input.value);
            if (Number.isFinite(value)) input.value = String(Math.min(max, Math.max(0, value)));
            syncGridFields();
          });
        }
      };
      const bindDrawingGridDialog = () => {
        byId("doc-dg-use-margins")?.addEventListener("change", syncDrawingGridControls);
        byId("doc-dg-display")?.addEventListener("change", syncDrawingGridControls);
        byId("btn-doc-dg-apply")?.addEventListener("click", () => applyDrawingGrid());
        byId("btn-doc-dg-help")?.addEventListener("click", () => {
          const btn = byId("btn-doc-dg-help");
          const next = btn?.getAttribute("aria-pressed") !== "true";
          setHelpState("btn-doc-dg-help", "doc-dg-status", next, DG_HELP_TEXT);
        });
        const dgEl = byId("doc-drawing-grid-dialog");
        dgEl?.addEventListener("keydown", (ev) => {
          if (ev.key === "F1") {
            ev.preventDefault?.();
            const btn = byId("btn-doc-dg-help");
            const next = btn?.getAttribute("aria-pressed") !== "true";
            setHelpState("btn-doc-dg-help", "doc-dg-status", next, DG_HELP_TEXT);
          } else if (ev.key === "Escape" && byId("btn-doc-dg-help")?.getAttribute("aria-pressed") === "true") {
            ev.preventDefault?.();
            ev.stopImmediatePropagation?.();
            ev.stopPropagation?.();
            setHelpState("btn-doc-dg-help", "doc-dg-status", false, "");
          }
        }, true);
        dgEl?.addEventListener("cancel", (ev) => {
          if (byId("btn-doc-dg-help")?.getAttribute("aria-pressed") === "true") {
            ev.preventDefault?.();
            setHelpState("btn-doc-dg-help", "doc-dg-status", false, "");
          }
        });
        dgEl?.addEventListener("close", () => setHelpState("btn-doc-dg-help", "doc-dg-status", false, ""));
      };
      document.addEventListener("keydown", (ev) => {
        if (ev.key !== "Escape" || ev.defaultPrevented) return;
        const dgEl = byId("doc-drawing-grid-dialog");
        if (dgEl?.open && byId("btn-doc-dg-help")?.getAttribute("aria-pressed") === "true") {
          ev.preventDefault?.();
          ev.stopImmediatePropagation?.();
          ev.stopPropagation?.();
          setHelpState("btn-doc-dg-help", "doc-dg-status", false, "");
          return;
        }
        const psEl = dlg();
        if (psEl?.open && !psEl.querySelector(".custom-select.open") && byId("btn-doc-ps-help")?.getAttribute("aria-pressed") === "true") {
          ev.preventDefault?.();
          ev.stopImmediatePropagation?.();
          ev.stopPropagation?.();
          clearPageSetupHelp();
        }
      }, true);
      const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
      if (lazy?.onHydrate) {
        lazy.onHydrate("doc-page-setup-dialog", bindDialog, document);
        lazy.onHydrate("doc-drawing-grid-dialog", bindDrawingGridDialog, document);
      } else {
        bindDialog();
        bindDrawingGridDialog();
      }
    }

    return { open, apply, bind, current, turn, nextMargins, openDrawingGrid, applyDrawingGrid };
  }

  host.__CONSORSOFFICE_DOC_PAGE_SETUP_CORE__ = { PRESETS, KEYS, MAX_TWIPS, MIN_BODY_TWIPS, HWP_DEFAULT_SIDE, DEFAULT_STORAGE_KEY, VERTICAL_ALIGNS, GRID_TYPES, DIRECTIONS, TEXT_DIRECTIONS, DEFAULT_GRID, DEFAULT_DRAWING_GRID, MAX_DRAWING_GRID_EVERY, loadStoredDocDefault, saveStoredDocDefault, twipsToMm, mmToTwips, matchPreset, parse, encode, violation, toFields, fromFields, fromDecoded, layoutFields, payloadOf, payloadExtrasOf, cleanGrid, cleanDrawingGrid, isDefaultDrawingGrid, payloadDocGrid, applyToEditor };
  host.__CONSORSOFFICE_CREATE_DOC_PAGE_SETUP__ = createDocPageSetup;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
