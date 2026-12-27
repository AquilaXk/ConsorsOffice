(function (host) {
  "use strict";

  // The page setup of the sheet window (PD-213, PD-1003): the 페이지 설정 dialog and the print area commands. The four tabs
  // follow the reference spreadsheet dialog (페이지 / 여백 / 머리글/바닥글 / 시트) with a live margin preview, separate
  // 머리글/바닥글 edit modal with working token insertion buttons, and 1-box unit steppers. The setup is the engine's `page`
  // JSON (`sheet_page_json.rs`): margins in thousandths of an inch, rows and columns 1-based. Each change is one undo step
  // over the layout store (`sheet-view-ui.js`).

  const MM_PER_MIL = 0.0254;
  const MAX_PERCENT = 400;
  const MIN_PERCENT = 10;
  const MAX_FIT_PAGES = 1000;
  const MAX_PRINT_RANGES = 64;
  const MAX_TITLE_ROWS = 256;
  const MAX_TITLE_COLS = 64;
  const MAX_MARGIN_MILS = 22000;
  const MAX_ROW = 1048576;
  const MAX_COL = 16384;
  // The paper the list offers: `pageSetup@paperSize` code, name, width and height in mm (upright).
  const PAPERS = [[9, "A4", 210, 297], [8, "A3", 297, 420], [12, "B4", 257, 364], [13, "B5", 182, 257], [1, "Letter", 215.9, 279.4], [5, "Legal", 215.9, 355.6]];
  const CUSTOM = "0";
  const DEFAULT_PAPER = 9;
  const NORMAL_MARGINS = { left: 700, right: 700, top: 750, bottom: 750, header: 300, footer: 300 };
  const MARGIN_KEYS = ["top", "bottom", "left", "right", "header", "footer"];
  const MSG_AREA = "인쇄 영역이 올바르지 않습니다 (예: A1:D10, F15)";
  const MSG_ROWS = "반복할 행이 올바르지 않습니다 (예: 1:2)";
  const MSG_COLS = "반복할 열이 올바르지 않습니다 (예: A:B)";
  const MSG_SCALE = "배율은 " + MIN_PERCENT + "에서 " + MAX_PERCENT + " 사이여야 합니다";
  const MSG_FIT = "맞출 페이지 수는 " + MAX_FIT_PAGES + " 이하여야 합니다";
  const MSG_MARGIN = "여백은 558.8mm 이하여야 합니다";

  const round1 = (v) => Math.round(v * 10) / 10;
  const milsToMm = (mils) => round1(mils * MM_PER_MIL);
  const mmToMils = (mm) => Math.round(mm / MM_PER_MIL);

  const refs = () => host.__CONSORSOFFICE_SHEET_REFS__;

  // ---- ranges as text ---------------------------------------------------------------------------

  // `A1:D10, F15` as normalised range texts, or null when one is not a range or there are too many.
  function parseRanges(text) {
    if (text === undefined || text === null) return [];
    if (typeof text !== "string") return null;
    const out = [];
    for (const token of text.split(/[\s,;]+/).filter(Boolean)) {
      const [a, b = a, extra] = token.replaceAll("$", "").split(":");
      const p = refs().parseRef(a);
      const q = refs().parseRef(b);
      if (extra !== undefined || !p || !q) return null;
      const [r1, r2] = [Math.min(p.row, q.row), Math.max(p.row, q.row)];
      const [c1, c2] = [Math.min(p.col, q.col), Math.max(p.col, q.col)];
      out.push(r1 === r2 && c1 === c2 ? refs().refOf(r1, c1) : refs().refOf(r1, c1) + ":" + refs().refOf(r2, c2));
      if (out.length > MAX_PRINT_RANGES) return null;
    }
    return out;
  }

  // `1:2` or `3` as `[first, last]` (1-based) within `limit` lines and `max` of them, `[]` for empty text, null when wrong.
  function parseLines(text, kind) {
    if (text === undefined || text === null) return [];
    if (typeof text !== "string") return null;
    const value = text.trim().replaceAll("$", "");
    if (value === "") return [];
    const [a, b = a, extra] = value.split(":");
    const toIndex = (part) => {
      if (kind === "row") return /^\d{1,7}$/.test(part) ? Number(part) : 0;
      return /^[A-Za-z]{1,3}$/.test(part) ? refs().colIndex(part.toUpperCase()) : 0;
    };
    const [first, last] = [toIndex(a), toIndex(b)];
    const limit = kind === "row" ? MAX_ROW : MAX_COL;
    const most = kind === "row" ? MAX_TITLE_ROWS : MAX_TITLE_COLS;
    const ok = extra === undefined && first >= 1 && last >= first && last <= limit && last - first + 1 <= most;
    return ok ? [first, last] : null;
  }

  const linesText = (run, kind) => {
    if (!Array.isArray(run) || run.length !== 2) return "";
    const limit = kind === "row" ? MAX_ROW : MAX_COL;
    const valid = (n) => Number.isInteger(n) && n >= 1 && n <= limit;
    if (!valid(run[0]) || !valid(run[1]) || run[0] > run[1]) return "";
    const name = (n) => (kind === "row" ? String(n) : refs().colName(n));
    return run[0] === run[1] ? name(run[0]) : name(run[0]) + ":" + name(run[1]);
  };

  // ---- the setup as the dialog's fields -----------------------------------------------------------

  const marginsOf = (page) => ({
    ...NORMAL_MARGINS,
    ...(page?.margins && typeof page.margins === "object" ? page.margins : {}),
  });

  const HF_SIDES = ["left", "center", "right"];
  const HF_PRESETS = new Set(["none", "page", "pageTotal", "date", "time", "fileName", "sheetName", "custom"]);
  const HF_KEYS = ["header", "footer", "evenHeader", "evenFooter", "firstHeader", "firstFooter"];
  const HF_KEY_IDS = { header: "header", footer: "footer", evenHeader: "even-header", evenFooter: "even-footer", firstHeader: "first-header", firstFooter: "first-footer" };
  const HF_LABELS = { header: "머리글", footer: "바닥글", evenHeader: "짝수 페이지 머리글", evenFooter: "짝수 페이지 바닥글", firstHeader: "첫 페이지 머리글", firstFooter: "첫 페이지 바닥글" };
  const HF_DEFAULT_FONT = "맑은 고딕";
  const HF_FONTS = ["맑은 고딕", "바탕", "돋움", "굴림", "Arial", "Times New Roman", "Courier New", "Calibri"];
  const HF_SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 36, 48, 72];
  const HF_STYLE_LABELS = { normal: "보통", bold: "굵게", italic: "기울임꼴", boldItalic: "굵게 기울임꼴" };
  const MAX_HF_CHARS = 255;
  const MAX_FIRST_PAGE = 32767;
  const MAX_PRINT_QUALITY = 4800;
  const PRINT_QUALITY_CHOICES = [150, 300, 600, 1200];
  const MAX_HF_PICTURE_PX = 4096;
  const MAX_HF_PICTURE_BYTES = 32 * 1024 * 1024;
  const HF_CONTROL_RE = /[\u0000-\u001f\u007f]/g;
  const MSG_HF = "머리글/바닥글은 " + MAX_HF_CHARS + "자 이하여야 합니다.";
  const MSG_FIRST_PAGE = "첫 페이지 번호는 1에서 " + MAX_FIRST_PAGE + " 사이여야 합니다";
  const MSG_QUALITY = "인쇄 품질은 1에서 " + MAX_PRINT_QUALITY + " dpi 사이여야 합니다";
  const MSG_HF_PICTURE = "머리글/바닥글 그림이 올바르지 않습니다";
  const hfSide = (value) => ({
    left: String(value?.left ?? ""),
    center: String(value?.center ?? ""),
    right: String(value?.right ?? ""),
  });
  const hfHasText = (side) => HF_SIDES.some((key) => side[key] !== "");
  const hfObject = (value) => (value && typeof value === "object" && !Array.isArray(value) ? value : {});
  const hfPicObject = (value) => (value && typeof value === "object" && !Array.isArray(value) && typeof value.data === "string" ? value : null);
  const hfPicKey = (variant, side) => variant + "." + side;
  const hfHasPictureToken = (text) => String(text ?? "").includes("&[그림]") || String(text ?? "").includes("&G");
  const hfFromPage = (page) => {
    const raw = hfObject(page?.headerFooter);
    const legacyHeader = hfObject(page?.header);
    const legacyFooter = hfObject(page?.footer);
    const header = hfSide(raw.header && hfHasText(hfSide(raw.header)) ? raw.header : legacyHeader);
    const footer = hfSide(raw.footer && hfHasText(hfSide(raw.footer)) ? raw.footer : legacyFooter);
    const evenHeader = hfSide(raw.evenHeader);
    const evenFooter = hfSide(raw.evenFooter);
    const firstHeader = hfSide(raw.firstHeader);
    const firstFooter = hfSide(raw.firstFooter);
    const presetOf = (key, side) => {
      const saved = raw[key + "Preset"];
      if (typeof saved === "string" && HF_PRESETS.has(saved) && saved !== "none") return saved;
      return hfHasText(side) ? "custom" : "none";
    };
    const sidesByKey = { header, footer, evenHeader, evenFooter, firstHeader, firstFooter };
    const pictures = {};
    const rawPictures = hfObject(raw.pictures);
    for (const key of HF_KEYS) {
      const variant = hfObject(rawPictures[key]);
      for (const side of HF_SIDES) {
        const picture = hfPicObject(variant[side]);
        if (picture) pictures[hfPicKey(key, side)] = picture;
      }
    }
    const legacy = hfPicObject(raw.picture);
    if (legacy) {
      let placed = false;
      for (const key of HF_KEYS) {
        for (const side of HF_SIDES) {
          if (hfHasPictureToken(sidesByKey[key]?.[side])) {
            const slot = hfPicKey(key, side);
            if (!pictures[slot]) {
              pictures[slot] = legacy;
              placed = true;
            }
          }
        }
      }
      if (!placed && Object.keys(pictures).length === 0) pictures[hfPicKey("header", "left")] = legacy;
    }
    return {
      firstPageDifferent: raw.firstPageDifferent === true,
      oddEvenDifferent: raw.oddEvenDifferent === true,
      scaleWithDoc: raw.scaleWithDoc !== false,
      alignWithMargins: raw.alignWithMargins !== false,
      headerPreset: presetOf("header", header),
      footerPreset: presetOf("footer", footer),
      evenHeaderPreset: presetOf("evenHeader", evenHeader),
      evenFooterPreset: presetOf("evenFooter", evenFooter),
      firstHeaderPreset: presetOf("firstHeader", firstHeader),
      firstFooterPreset: presetOf("firstFooter", firstFooter),
      header,
      footer,
      evenHeader,
      evenFooter,
      firstHeader,
      firstFooter,
      pictures,
    };
  };
  const readHfSide = (value) => {
    const out = {};
    for (const key of HF_SIDES) {
      const text = String(value?.[key] ?? "").replace(HF_CONTROL_RE, "");
      if (text.length > MAX_HF_CHARS) return null;
      out[key] = text;
    }
    return out;
  };

  // The fields of a setup as the dialog shows them (millimetres, text).
  function toFields(page) {
    const m = marginsOf(page);
    const scale = page?.scale && typeof page.scale === "object" ? page.scale : { percent: 100 };
    const hf = hfFromPage(page);
    const areas = Array.isArray(page?.printArea) ? page.printArea.filter((text) => typeof text === "string") : [];
    return {
      paper: page?.paper === undefined ? DEFAULT_PAPER : page.paper,
      landscape: page?.landscape === true,
      margins: Object.fromEntries(MARGIN_KEYS.map((key) => [key, milsToMm(m[key])])),
      fit: "fitWidth" in scale,
      percent: scale.percent ?? 100,
      fitWidth: scale.fitWidth ?? 1,
      fitHeight: scale.fitHeight ?? 1,
      centerH: page?.centerH === true,
      centerV: page?.centerV === true,
      area: areas.join(", "),
      rows: linesText(page?.titleRows, "row"),
      cols: linesText(page?.titleCols, "col"),
      grid: page?.grid === true,
      headings: page?.headings === true,
      blackWhite: page?.blackWhite === true,
      simplePrint: page?.simplePrint === true,
      memo: page?.memo && page.memo !== "none" ? page.memo : "none",
      cellError: page?.cellError && page.cellError !== "none" ? page.cellError : "none",
      pageOrder: page?.pageOrder === "overThenDown" ? "overThenDown" : "downThenOver",
      hfFirst: hf.firstPageDifferent === true,
      hfOddEven: hf.oddEvenDifferent === true,
      hfScaleWithDoc: hf.scaleWithDoc,
      hfAlignWithMargins: hf.alignWithMargins,
      headerPreset: hf.headerPreset,
      footerPreset: hf.footerPreset,
      evenHeaderPreset: hf.evenHeaderPreset,
      evenFooterPreset: hf.evenFooterPreset,
      firstHeaderPreset: hf.firstHeaderPreset,
      firstFooterPreset: hf.firstFooterPreset,
      header: hf.header,
      footer: hf.footer,
      evenHeader: hf.evenHeader,
      evenFooter: hf.evenFooter,
      firstHeader: hf.firstHeader,
      firstFooter: hf.firstFooter,
      hfPictures: hf.pictures,
      firstPage: page?.firstPageNumber ?? "",
      printQuality: page?.printQuality ?? "",
    };
  }

  // The setup of the fields, or `{ error }` for the first one that is wrong. A margin left as shown keeps its exact
  // thousandths of an inch (`original`), so pressing 확인 does not round a file's margins to a tenth of a millimetre.
  function fromFields(fields, original) {
    const input = fields && typeof fields === "object" ? fields : {};
    const area = parseRanges(input.area);
    if (area === null) return { error: MSG_AREA };
    const rows = parseLines(input.rows, "row");
    if (rows === null) return { error: MSG_ROWS };
    const cols = parseLines(input.cols, "col");
    if (cols === null) return { error: MSG_COLS };
    const page = {};
    if (input.landscape) page.landscape = true;
    if (Number(input.paper) > 0) page.paper = Number(input.paper);
    const shown = toFields(original).margins;
    const exact = marginsOf(original);
    const marginsInput = input.margins && typeof input.margins === "object" ? input.margins : {};
    const margins = {};
    for (const key of MARGIN_KEYS) {
      const mm = Number(marginsInput[key]);
      if (!Number.isFinite(mm) || mm < 0 || mmToMils(mm) > MAX_MARGIN_MILS) return { error: MSG_MARGIN };
      margins[key] = mm === shown[key] ? exact[key] : mmToMils(mm);
    }
    if (original?.margins || MARGIN_KEYS.some((key) => margins[key] !== NORMAL_MARGINS[key])) page.margins = margins;
    if (input.fit) {
      const [width, height] = [Number(input.fitWidth), Number(input.fitHeight)];
      if (![width, height].every((n) => Number.isInteger(n) && n >= 0 && n <= MAX_FIT_PAGES)) return { error: MSG_FIT };
      page.scale = { fitWidth: width, fitHeight: height };
    } else {
      const percent = Number(input.percent);
      if (!Number.isInteger(percent) || percent < MIN_PERCENT || percent > MAX_PERCENT) return { error: MSG_SCALE };
      if (percent !== 100) page.scale = { percent };
    }
    for (const [key, on] of [["centerH", input.centerH], ["centerV", input.centerV], ["grid", input.grid], ["headings", input.headings]]) {
      if (on) page[key] = true;
    }
    if (input.firstPage !== undefined && input.firstPage !== null && String(input.firstPage).trim() !== "") {
      const n = Number(input.firstPage);
      if (!Number.isInteger(n) || n < 1 || n > MAX_FIRST_PAGE) return { error: MSG_FIRST_PAGE };
      page.firstPageNumber = n;
    }
    if (input.printQuality !== undefined && input.printQuality !== null && String(input.printQuality).trim() !== "") {
      const q = Number(input.printQuality);
      if (!Number.isInteger(q) || q < 1 || q > MAX_PRINT_QUALITY) return { error: MSG_QUALITY };
      page.printQuality = q;
    }
    if (area.length > 0) page.printArea = area;
    if (rows.length === 2) page.titleRows = rows;
    if (cols.length === 2) page.titleCols = cols;
    if (input.blackWhite) page.blackWhite = true;
    if (input.simplePrint) page.simplePrint = true;
    if (input.memo && input.memo !== "none") page.memo = input.memo;
    if (input.cellError && input.cellError !== "none") page.cellError = input.cellError;
    if (input.pageOrder === "overThenDown") page.pageOrder = "overThenDown";
    const sidesByKey = {};
    for (const key of HF_KEYS) {
      const sides = readHfSide(input[key]);
      if (!sides) return { error: MSG_HF };
      sidesByKey[key] = sides;
    }
    const hf = {};
    if (input.hfFirst === true) hf.firstPageDifferent = true;
    if (input.hfOddEven === true) hf.oddEvenDifferent = true;
    if (input.hfScaleWithDoc === false) hf.scaleWithDoc = false;
    if (input.hfAlignWithMargins === false) hf.alignWithMargins = false;
    for (const key of HF_KEYS) {
      const preset = HF_PRESETS.has(input[key + "Preset"]) ? input[key + "Preset"] : "none";
      if (preset !== "none") hf[key + "Preset"] = preset;
      if (preset === "custom" && hfHasText(sidesByKey[key])) hf[key] = sidesByKey[key];
    }
    const inputPictures = hfObject(input.hfPictures);
    const pictures = {};
    for (const key of HF_KEYS) {
      for (const side of HF_SIDES) {
        const picture = hfPicObject(inputPictures[hfPicKey(key, side)]);
        if (!picture) continue;
        if (!pictures[key]) pictures[key] = {};
        pictures[key][side] = picture;
      }
    }
    if (Object.keys(pictures).length > 0) {
      hf.pictures = pictures;
    } else {
      const legacy = hfPicObject(input.hfPicture);
      if (legacy) {
        const expanded = {};
        let placed = false;
        for (const key of HF_KEYS) {
          for (const side of HF_SIDES) {
            if (hfHasPictureToken(sidesByKey[key]?.[side])) {
              if (!expanded[key]) expanded[key] = {};
              expanded[key][side] = legacy;
              placed = true;
            }
          }
        }
        if (!placed) expanded.header = { left: legacy };
        hf.pictures = expanded;
      }
    }
    if (Object.keys(hf).length > 0) page.headerFooter = hf;
    if (hf.header) page.header = { ...hf.header };
    if (hf.footer) page.footer = { ...hf.footer };
    // The manual breaks are not in the dialog; its 확인 keeps them.
    for (const key of ["rowBreaks", "colBreaks"]) if (original?.[key]?.length > 0) page[key] = [...original[key]];
    return { page };
  }

  // The print area as 1-based rectangles `{ r1, c1, r2, c2 }`.
  function areaBoxes(page) {
    const out = [];
    if (!page || typeof page !== "object") return out;
    const list = Array.isArray(page.printArea) ? page.printArea : [];
    for (const text of list) {
      if (typeof text !== "string") continue;
      const [a, b = a, extra] = text.replaceAll("$", "").split(":");
      if (extra !== undefined) continue;
      const p = refs().parseRef(a);
      const q = refs().parseRef(b);
      if (p && q) out.push({ r1: Math.min(p.row, q.row), c1: Math.min(p.col, q.col), r2: Math.max(p.row, q.row), c2: Math.max(p.col, q.col) });
    }
    return out;
  }

  // The paper's size in mm as printed: the list's, turned for a landscape page; A4 for a paper the list does not have.
  function paperMm(page) {
    const found = PAPERS.find(([code]) => code === (page?.paper ?? DEFAULT_PAPER)) ?? PAPERS[0];
    return page?.landscape ? { width: found[3], height: found[2] } : { width: found[2], height: found[3] };
  }

  // ---- dialog and commands ------------------------------------------------------------------------

  function createSheetPage(deps) {
    const { document, getRange, getActiveSheetName, enqueueWorkspaceHistoryOp, drainInFlightSheetWork, commitIfEditing, grid, refreshChrome, sheetHistory } = deps;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
    const layoutApi = host.__CONSORSOFFICE_SHEET_LAYOUT__;
    const byId = (id) => document.getElementById(id);
    let original = null;
    let openedSheet = null;
    let hfEditTarget = null;
    let hfEditActiveSide = "left";
    let hfPictures = {};
    let hfEditPictures = {};
    let hfEditVariant = null;
    let hfEditVariants = [];
    let hfEditDrafts = {};
    let hfFormatSelection = null;
    let refedit = null;
    let switchingModal = false;
    const helpActive = new Map();
    const HELP_BUTTONS = {
      "sheet-page-dialog": "btn-sheet-page-help",
      "sheet-hf-edit-dialog": "btn-sheet-hf-edit-help",
      "sheet-hf-picture-dialog": "btn-sheet-hf-pic-help",
      "sheet-hf-text-format-dialog": "btn-sheet-hf-fmt-help",
    };

    function syncEscapeGuard(dialogId) {
      const dlg = byId(dialogId);
      if (!dlg) return;
      const guarded = Boolean(helpActive.get(dialogId) || (dialogId === "sheet-page-dialog" && refedit));
      if (guarded) dlg.setAttribute("data-dialog-escape-guard", "true");
      else dlg.removeAttribute("data-dialog-escape-guard");
    }

    function setHelpMode(dialogId, active) {
      const next = Boolean(active);
      if (!next && !helpActive.get(dialogId)) return;
      helpActive.set(dialogId, next);
      const dlg = byId(dialogId);
      if (!dlg) return;
      const btn = byId(HELP_BUTTONS[dialogId]);
      if (btn) btn.setAttribute("aria-pressed", next ? "true" : "false");
      if (next) dlg.dataset.dialogHelpActive = "true";
      else delete dlg.dataset.dialogHelpActive;
      syncEscapeGuard(dialogId);
    }

    function formatRefEditSelection(inputId, startCell, endCell) {
      const a = refs().parseRef(startCell);
      const b = refs().parseRef(endCell || startCell);
      if (!a || !b) return "";
      const [r1, r2] = [Math.min(a.row, b.row), Math.max(a.row, b.row)];
      const [c1, c2] = [Math.min(a.col, b.col), Math.max(a.col, b.col)];
      if (inputId === "sp-title-rows") return "$" + r1 + ":$" + r2;
      if (inputId === "sp-title-cols") return "$" + refs().colName(c1) + ":$" + refs().colName(c2);
      const from = "$" + refs().colName(c1) + "$" + r1;
      const to = "$" + refs().colName(c2) + "$" + r2;
      return r1 === r2 && c1 === c2 ? from : from + ":" + to;
    }

    function setPageDialogModalMode(modal) {
      const root = byId("sheet-page-dialog");
      if (!root) return;
      switchingModal = true;
      try {
        if (root.open) root.close();
        if (modal) {
          if (typeof root.showModal === "function") root.showModal();
          else if (typeof root.show === "function") root.show();
          else root.open = true;
        } else if (typeof root.show === "function") {
          root.show();
        } else {
          root.open = true;
        }
      } finally {
        switchingModal = false;
      }
    }

    function exitRefEdit(restorePrevious, opts = {}) {
      const active = refedit;
      if (!active) return;
      refedit = null;
      active.clickTarget?.removeEventListener?.("mousedown", active.onMouseDown, true);
      active.clickTarget?.removeEventListener?.("mouseover", active.onMouseOver, true);
      document.removeEventListener?.("mouseup", active.onMouseUp, true);
      active.clickTarget?.removeEventListener?.("click", active.onCellClick, true);
      const root = byId("sheet-page-dialog");
      if (root) delete root.dataset.spRefedit;
      syncEscapeGuard("sheet-page-dialog");
      const btn = root?.querySelector?.(`[data-sp-refedit="${active.inputId}"]`);
      if (btn) {
        btn.setAttribute("aria-pressed", "false");
        btn.setAttribute("aria-label", active.defaultLabel);
        btn.title = "범위 선택";
        host.__CONSORSOFFICE_ICONS__?.setIcon?.(document, btn, "sheet-refedit");
      }
      if (restorePrevious) kit.setVal(active.inputId, active.previousValue);
      if (opts.restoreModal !== false && root?.open) setPageDialogModalMode(true);
      if (opts.restoreModal !== false) byId(active.inputId)?.focus?.();
    }

    function enterRefEdit(inputId) {
      const root = byId("sheet-page-dialog");
      const input = byId(inputId);
      if (!root || !root.open || !input) return;
      if (refedit) exitRefEdit(false, { restoreModal: false });
      setHelpMode("sheet-page-dialog", false);
      showPane("sheet");
      const previousValue = String(input.value ?? "");
      const btn = root.querySelector?.(`[data-sp-refedit="${inputId}"]`);
      const defaultLabel = btn?.getAttribute?.("aria-label") || "범위 선택";
      const clickTarget = byId("sheet-viewport") || byId("sheet-grid") || document;
      let dragStart = null;
      let dragEnd = null;
      const cellRefOf = (target) => {
        const td = target?.closest?.("td[data-cell], [data-cell]");
        if (!td || root.contains?.(td)) return "";
        return String(td.dataset?.cell || td.getAttribute?.("data-cell") || "").trim();
      };
      const applyPicked = (value, done) => {
        if (!value) return;
        kit.setVal(inputId, value);
        if (done) exitRefEdit(false);
      };
      const onMouseDown = (ev) => {
        if (ev.button) return;
        const cell = cellRefOf(ev.target);
        if (!cell) return;
        ev.preventDefault?.();
        ev.stopPropagation?.();
        ev.stopImmediatePropagation?.();
        dragStart = cell;
        dragEnd = cell;
        applyPicked(formatRefEditSelection(inputId, cell, cell), false);
      };
      const onMouseOver = (ev) => {
        if (!dragStart) return;
        const cell = cellRefOf(ev.target);
        if (!cell || cell === dragEnd) return;
        dragEnd = cell;
        applyPicked(formatRefEditSelection(inputId, dragStart, dragEnd), false);
      };
      const onMouseUp = (ev) => {
        if (!dragStart) return;
        const cell = cellRefOf(ev.target) || dragEnd || dragStart;
        const ref = formatRefEditSelection(inputId, dragStart, cell);
        dragStart = null;
        dragEnd = null;
        ev.preventDefault?.();
        ev.stopPropagation?.();
        const swallowClick = (clickEv) => {
          clickEv.preventDefault?.();
          clickEv.stopPropagation?.();
          clickEv.stopImmediatePropagation?.();
        };
        clickTarget?.addEventListener?.("click", swallowClick, { capture: true, once: true });
        if (typeof host.setTimeout === "function") host.setTimeout(() => clickTarget?.removeEventListener?.("click", swallowClick, true), 0);
        applyPicked(ref, true);
      };
      const onCellClick = (ev) => {
        if (dragStart) return;
        const cell = cellRefOf(ev.target);
        if (!cell) return;
        const ref = formatRefEditSelection(inputId, cell, cell);
        if (!ref) return;
        ev.preventDefault?.();
        ev.stopPropagation?.();
        ev.stopImmediatePropagation?.();
        applyPicked(ref, true);
      };
      refedit = { inputId, previousValue, defaultLabel, clickTarget, onMouseDown, onMouseOver, onMouseUp, onCellClick };
      root.dataset.spRefedit = inputId;
      syncEscapeGuard("sheet-page-dialog");
      setPageDialogModalMode(false);
      if (btn) {
        btn.setAttribute("aria-pressed", "true");
        btn.setAttribute("aria-label", "대화상자 펼치기");
        btn.title = "대화상자 펼치기";
        host.__CONSORSOFFICE_ICONS__?.setIcon?.(document, btn, "sheet-refedit-expand");
      }
      clickTarget?.addEventListener?.("mousedown", onMouseDown, true);
      clickTarget?.addEventListener?.("mouseover", onMouseOver, true);
      document.addEventListener?.("mouseup", onMouseUp, true);
      clickTarget?.addEventListener?.("click", onCellClick, true);
      input.focus?.();
    }

    function toggleRefEdit(inputId) {
      if (refedit?.inputId === inputId) exitRefEdit(false);
      else enterRefEdit(inputId);
    }

    function bindHelpControl(dialogId) {
      const dlg = byId(dialogId);
      const helpBtn = byId(HELP_BUTTONS[dialogId]);
      if (!dlg) return;
      host.__CONSORSOFFICE_ICONS__?.applyIcons?.(document, dlg);
      helpBtn?.addEventListener("click", () => setHelpMode(dialogId, !helpActive.get(dialogId)));
      dlg.addEventListener("keydown", (ev) => {
        if (ev.key === "F1" && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
          ev.preventDefault?.();
          ev.stopPropagation?.();
          setHelpMode(dialogId, !helpActive.get(dialogId));
          return;
        }
        if (ev.key === "Escape" && !ev.defaultPrevented && !dlg.querySelector?.(".custom-select.open")) {
          if (dialogId === "sheet-page-dialog" && refedit) {
            ev.preventDefault?.();
            ev.stopPropagation?.();
            ev.stopImmediatePropagation?.();
            exitRefEdit(true);
            return;
          }
          if (helpActive.get(dialogId)) {
            ev.preventDefault?.();
            ev.stopPropagation?.();
            ev.stopImmediatePropagation?.();
            setHelpMode(dialogId, false);
          }
        }
      }, true);
      dlg.addEventListener("cancel", (ev) => {
        if (dlg.querySelector?.(".custom-select.open")) return;
        if (dialogId === "sheet-page-dialog" && refedit) {
          ev.preventDefault?.();
          exitRefEdit(true);
        } else if (helpActive.get(dialogId)) {
          ev.preventDefault?.();
          setHelpMode(dialogId, false);
        }
      });
      dlg.addEventListener("close", () => {
        if (dialogId === "sheet-page-dialog" && (switchingModal || dlg.open)) return;
        if (dialogId === "sheet-page-dialog" && refedit) exitRefEdit(false, { restoreModal: false });
        setHelpMode(dialogId, false);
      });
    }

    const pad2 = (n) => String(n).padStart(2, "0");
    function todayText() {
      const d = new Date();
      return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
    }
    function timeText() {
      const d = new Date();
      return pad2(d.getHours()) + ":" + pad2(d.getMinutes());
    }
    const hfKeyId = (key) => HF_KEY_IDS[key] || key;
    const hfTokenText = (token, ctx) => {
      if (token === "&&") return "&";
      if (token === "&[페이지]" || token === "&P") return "1";
      if (token === "&[전체 페이지 수]" || token === "&N") return "1";
      if (token === "&[날짜]" || token === "&D") return ctx.date;
      if (token === "&[시간]" || token === "&T") return ctx.time;
      if (token === "&[파일]" || token === "&F") return "통합 문서1";
      if (token === "&[경로]" || token === "&Z") return "통합 문서1";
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
        const m = /^&(\d{1,3})/.exec(rest.slice(next));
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
        state.font = fmt.font || HF_DEFAULT_FONT;
        state.bold = /bold|굵게/i.test(fmt.style || "");
        state.italic = /italic|기울임/i.test(fmt.style || "");
      }
      if (fmt.size !== undefined) state.size = fmt.size;
    };
    function hfFormatAt(text, pos) {
      const state = { font: HF_DEFAULT_FONT, bold: false, italic: false, size: 9 };
      const limit = Math.max(0, Math.min(pos, text.length));
      let at = 0;
      while (at < limit) {
        const rest = text.slice(at);
        if (rest.startsWith("&&")) {
          at += 2;
          continue;
        }
        if (rest.startsWith("&[")) {
          const close = rest.indexOf("]");
          if (close > 0) {
            at += close + 1;
            continue;
          }
        }
        if (/^&[PNTDZFG]/.test(rest)) {
          at += 2;
          continue;
        }
        const fmt = hfReadFormatCode(text, at);
        if (fmt) {
          hfApplyFormat(state, fmt);
          at += fmt.next;
          continue;
        }
        at += 1;
      }
      return state;
    }
    function hfFormatCode(fmt) {
      const style = fmt.bold && fmt.italic ? "Bold Italic" : fmt.bold ? "Bold" : fmt.italic ? "Italic" : "";
      const spec = (fmt.font || HF_DEFAULT_FONT) + (style ? "," + style : "");
      return '&"' + spec + '"&' + fmt.size;
    }
    function expandHfTokens(raw) {
      const sheetName = getActiveSheetName() || "Sheet1";
      const ctx = { date: todayText(), time: timeText(), sheet: sheetName };
      const text = String(raw ?? "");
      let out = "";
      let at = 0;
      while (at < text.length) {
        const rest = text.slice(at);
        if (rest.startsWith("&&")) {
          out += "&";
          at += 2;
          continue;
        }
        if (rest.startsWith("&[")) {
          const close = rest.indexOf("]");
          if (close > 0) {
            const token = rest.slice(0, close + 1);
            out += hfTokenText(token, ctx);
            at += token.length;
            continue;
          }
        }
        if (/^&[PNTDZFG]/.test(rest)) {
          out += hfTokenText(rest.slice(0, 2), ctx);
          at += 2;
          continue;
        }
        const fmt = hfReadFormatCode(text, at);
        if (fmt) {
          at += fmt.next;
          continue;
        }
        out += rest[0];
        at += 1;
      }
      return out;
    }
    function hfSideValues(key) {
      const prefix = "sp-" + hfKeyId(key) + "-";
      return Object.fromEntries(HF_SIDES.map((side) => [side, String(kit.val(prefix + side) ?? "")]));
    }
    function hfPresetSides(preset, customSides) {
      const empty = { left: "", center: "", right: "" };
      if (preset === "page") return { ...empty, center: "1" };
      if (preset === "pageTotal") return { ...empty, center: "1 / 1" };
      if (preset === "date") return { ...empty, right: todayText() };
      if (preset === "time") return { ...empty, right: timeText() };
      if (preset === "fileName") return { ...empty, right: "통합 문서1" };
      if (preset === "sheetName") return { ...empty, right: getActiveSheetName() || "Sheet1" };
      if (preset === "custom") return hfSide(customSides);
      return empty;
    }
    function hfPresetText(which, preset) {
      return hfPresetSides(preset, hfSideValues(which));
    }
    function hfPresetSelect(key) {
      return kit.val("sp-" + hfKeyId(key) + "-preset") || "none";
    }
    function syncHfVariantVisibility() {
      const even = byId("sp-hf-even-group");
      if (even) even.hidden = !kit.checked("sp-hf-odd-even");
      const first = byId("sp-hf-first-group");
      if (first) first.hidden = !kit.checked("sp-hf-first-page");
    }
    function syncHfPreview() {
      for (const key of HF_KEYS) {
        const preset = hfPresetSelect(key);
        const text = hfPresetSides(preset, hfSideValues(key));
        const root = byId("sp-" + hfKeyId(key) + "-preview-text");
        if (root) {
          for (const side of HF_SIDES) {
            const span = root.querySelector('[data-hf-side="' + side + '"]');
            if (span) span.textContent = preset === "custom" ? expandHfTokens(text[side]) : (text[side] || "");
          }
        }
      }
    }
    function renderHfEditTabs() {
      const root = byId("sp-hf-edit-tabs");
      if (!root) return;
      while (root.firstChild) root.removeChild(root.firstChild);
      for (const key of hfEditVariants) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "dialog-tab" + (key === hfEditVariant ? " active" : "");
        btn.setAttribute("role", "tab");
        btn.setAttribute("aria-selected", key === hfEditVariant ? "true" : "false");
        btn.dataset.hfVariant = key;
        btn.textContent = HF_LABELS[key];
        btn.addEventListener("click", () => selectHfEditVariant(key));
        root.appendChild(btn);
      }
    }
    function loadHfEditVariant(key) {
      const sides = hfEditDrafts[key] || { left: "", center: "", right: "" };
      for (const side of HF_SIDES) kit.setVal("sp-hf-edit-" + side, sides[side] || "");
      for (const btn of document.querySelectorAll("#sp-hf-edit-tabs [data-hf-variant]")) {
        const on = btn.dataset.hfVariant === key;
        btn.classList.toggle("active", on);
        btn.setAttribute("aria-selected", on ? "true" : "false");
      }
    }
    function stashHfEditVariant() {
      if (!hfEditVariant) return;
      hfEditDrafts[hfEditVariant] = Object.fromEntries(
        HF_SIDES.map((side) => [side, String(kit.val("sp-hf-edit-" + side) ?? "")])
      );
    }
    function selectHfEditVariant(key) {
      if (!hfEditVariants.includes(key)) return;
      stashHfEditVariant();
      hfEditVariant = key;
      hfEditActiveSide = "left";
      loadHfEditVariant(key);
      syncHfPicture();
      byId("sp-hf-edit-left")?.focus?.();
    }
    function openHfEditModal(which) {
      const dlg = byId("sheet-hf-edit-dialog");
      if (!dlg) return;
      const kind = which === "header" || which === "evenHeader" || which === "firstHeader" ? "header" : "footer";
      hfEditTarget = kind;
      hfEditActiveSide = "left";
      hfEditPictures = { ...hfPictures };
      hfEditVariants = [kind];
      if (kit.checked("sp-hf-odd-even")) hfEditVariants.push(kind === "header" ? "evenHeader" : "evenFooter");
      if (kit.checked("sp-hf-first-page")) hfEditVariants.push(kind === "header" ? "firstHeader" : "firstFooter");
      hfEditDrafts = {};
      for (const key of hfEditVariants) {
        const preset = hfPresetSelect(key);
        const custom = hfSideValues(key);
        hfEditDrafts[key] = preset === "custom" ? hfSide(custom) : hfPresetSides(preset, custom);
      }
      hfEditVariant = hfEditVariants.includes(which) ? which : kind;
      renderHfEditTabs();
      loadHfEditVariant(hfEditVariant);
      syncHfPicture();
      setHelpMode("sheet-hf-edit-dialog", false);
      kit.openDialog("sheet-hf-edit-dialog");
      host.__CONSORSOFFICE_ICONS__?.applyIcons?.(document, dlg);
      const titleEl = byId("sheet-hf-edit-title");
      if (titleEl) titleEl.textContent = kind === "header" ? "머리글" : "바닥글";
      kit.note("sp-hf-edit-status", "");
      byId("sp-hf-edit-left")?.focus?.();
    }
    function insertHfToken(token) {
      const area = byId("sp-hf-edit-" + hfEditActiveSide) || byId("sp-hf-edit-left");
      if (!area) return;
      const value = String(area.value ?? "");
      const start = Number.isInteger(area.selectionStart) ? area.selectionStart : value.length;
      const end = Number.isInteger(area.selectionEnd) ? area.selectionEnd : value.length;
      const next = value.slice(0, start) + token + value.slice(end);
      if (next.length > MAX_HF_CHARS) {
        kit.note("sp-hf-edit-status", MSG_HF);
        return;
      }
      kit.note("sp-hf-edit-status", "");
      area.value = next;
      const caret = start + token.length;
      area.setSelectionRange?.(caret, caret);
      area.focus?.();
    }
    function ensureSelectOption(select, value, label) {
      if (!select) return;
      if (!Array.from(select.querySelectorAll("option")).some((o) => o.value === value)) {
        const opt = document.createElement("option");
        opt.value = value;
        opt.textContent = label;
        select.appendChild(opt);
      }
    }
    function openHfFormatDialog() {
      const area = byId("sp-hf-edit-" + hfEditActiveSide) || byId("sp-hf-edit-left");
      if (!area) return;
      const value = String(area.value ?? "");
      const start = Number.isInteger(area.selectionStart) ? area.selectionStart : 0;
      const end = Number.isInteger(area.selectionEnd) ? area.selectionEnd : start;
      hfFormatSelection = { area, start, end };
      const fmt = hfFormatAt(value, start);
      const font = byId("sp-hf-fmt-font");
      ensureSelectOption(font, fmt.font, fmt.font);
      if (font) font.value = fmt.font;
      const style = byId("sp-hf-fmt-style");
      if (style) style.value = fmt.bold && fmt.italic ? "boldItalic" : fmt.bold ? "bold" : fmt.italic ? "italic" : "normal";
      const size = byId("sp-hf-fmt-size");
      ensureSelectOption(size, String(fmt.size), String(fmt.size));
      if (size) size.value = String(fmt.size);
      kit.note("sp-hf-fmt-status", start === end ? "서식을 적용할 텍스트를 선택하세요." : "");
      setHelpMode("sheet-hf-text-format-dialog", false);
      kit.openDialog("sheet-hf-text-format-dialog");
      host.__CONSORSOFFICE_ICONS__?.applyIcons?.(document, byId("sheet-hf-text-format-dialog"));
    }
    function applyHfFormatDialog() {
      const sel = hfFormatSelection;
      if (!sel || !sel.area) return;
      const area = sel.area;
      const value = String(area.value ?? "");
      const start = Math.min(Math.max(0, sel.start), value.length);
      const end = Math.min(Math.max(start, sel.end), value.length);
      if (start === end) {
        kit.note("sp-hf-fmt-status", "서식을 적용할 텍스트를 선택하세요.");
        return;
      }
      const font = kit.val("sp-hf-fmt-font") || HF_DEFAULT_FONT;
      const style = kit.val("sp-hf-fmt-style") || "normal";
      const size = Number(kit.val("sp-hf-fmt-size")) || 9;
      const nextFormat = {
        font,
        bold: style === "bold" || style === "boldItalic",
        italic: style === "italic" || style === "boldItalic",
        size,
      };
      const startCode = hfFormatCode(nextFormat);
      const restoreCode = hfFormatCode(hfFormatAt(value, start));
      let next = value.slice(0, start) + startCode + value.slice(start, end);
      const caretStart = start + startCode.length;
      const caretEnd = caretStart + (end - start);
      if (end < value.length) next += restoreCode + value.slice(end);
      if (next.length > MAX_HF_CHARS) {
        kit.note("sp-hf-fmt-status", MSG_HF);
        return;
      }
      area.value = next;
      area.setSelectionRange?.(caretStart, caretEnd);
      area.focus?.();
      kit.closeDialog("sheet-hf-text-format-dialog");
    }
    function currentHfEditPicture() {
      if (!hfEditVariant) return null;
      return hfPicObject(hfEditPictures[hfPicKey(hfEditVariant, hfEditActiveSide)]);
    }
    function setHfEditPicture(picture) {
      if (!hfEditVariant) return;
      const key = hfPicKey(hfEditVariant, hfEditActiveSide);
      if (picture) hfEditPictures[key] = picture;
      else delete hfEditPictures[key];
    }
    function syncHfPicture() {
      const picture = currentHfEditPicture();
      const status = byId("sp-hf-picture-status");
      if (status) {
        status.textContent = picture
          ? "그림: " + picture.widthPx + " × " + picture.heightPx + " px"
          : "삽입된 그림 없음";
      }
      const format = byId("sp-hf-picture-format");
      if (format) format.disabled = !picture;
      const preview = byId("sp-hf-picture-preview");
      if (preview) {
        if (picture) {
          preview.src = "data:" + (picture.mime || "image/png") + ";base64," + picture.data;
          preview.hidden = false;
        } else {
          preview.removeAttribute("src");
          preview.hidden = true;
        }
      }
    }
    function insertHfPicture(picture) {
      if (!picture || !hfEditVariant) return;
      stashHfEditVariant();
      const current = String(hfEditDrafts[hfEditVariant]?.[hfEditActiveSide] ?? "");
      if (!hfHasPictureToken(current)) {
        insertHfToken("&[그림]");
        stashHfEditVariant();
      }
      setHfEditPicture(picture);
      syncHfPicture();
    }
    function decodeHfPictureFile(file) {
      return new Promise((resolve, reject) => {
        if (!file) return reject(new Error("파일이 선택되지 않았습니다."));
        if (typeof file.size === "number" && file.size > MAX_HF_PICTURE_BYTES) {
          return reject(new Error("그림 크기가 32MB 한도를 초과했습니다."));
        }
        const reader = new host.FileReader();
        reader.onload = () => {
          try {
            const raw = String(reader.result || "");
            const comma = raw.indexOf(",");
            const base64 = (comma >= 0 ? raw.slice(comma + 1) : raw).replace(/\s+/g, "");
            if (!base64 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) return reject(new Error(MSG_HF_PICTURE));
            const utils = host.__CONSORSOFFICE_SHEET_UTILS__;
            const u8 = utils.base64ToBytes(base64);
            if (!u8.length || u8.length > MAX_HF_PICTURE_BYTES) return reject(new Error("그림 크기가 허용 범위를 벗어났습니다."));
            const hdr = layoutApi.parseImageHeader(u8);
            if (!hdr) return reject(new Error("PNG 또는 JPEG 그림만 삽입할 수 있습니다."));
            const areaErr = utils.imageAreaProblem?.(hdr);
            if (areaErr) return reject(new Error(areaErr));
            if (hdr.widthPx > MAX_HF_PICTURE_PX || hdr.heightPx > MAX_HF_PICTURE_PX) return reject(new Error("그림 크기는 4096px 이하여야 합니다."));
            const mime = hdr.format === "jpg" ? "image/jpeg" : "image/png";
            resolve({ mime, data: base64, widthPx: hdr.widthPx, heightPx: hdr.heightPx, crop: { left: 0, top: 0, right: 0, bottom: 0 }, brightness: 0 });
          } catch (err) {
            reject(err);
          }
        };
        reader.onerror = () => reject(new Error("그림 파일을 읽지 못했습니다."));
        reader.readAsDataURL(file);
      });
    }
    function openHfPictureDialog() {
      const picture = currentHfEditPicture();
      if (!picture) return;
      const crop = picture.crop || { left: 0, top: 0, right: 0, bottom: 0 };
      kit.setVal("sp-hf-pic-width", String(picture.widthPx));
      kit.setVal("sp-hf-pic-height", String(picture.heightPx));
      kit.setVal("sp-hf-pic-crop-left", String(Math.round((crop.left || 0) / 1000)));
      kit.setVal("sp-hf-pic-crop-top", String(Math.round((crop.top || 0) / 1000)));
      kit.setVal("sp-hf-pic-crop-right", String(Math.round((crop.right || 0) / 1000)));
      kit.setVal("sp-hf-pic-crop-bottom", String(Math.round((crop.bottom || 0) / 1000)));
      kit.setVal("sp-hf-pic-brightness", String(picture.brightness ?? 0));
      kit.note("sp-hf-pic-status", "");
      setHelpMode("sheet-hf-picture-dialog", false);
      kit.openDialog("sheet-hf-picture-dialog");
      host.__CONSORSOFFICE_ICONS__?.applyIcons?.(document, byId("sheet-hf-picture-dialog"));
    }
    function applyHfPictureDialog() {
      const picture = currentHfEditPicture();
      if (!picture) return;
      const num = (id, min, max) => {
        const v = Number(kit.val(id));
        return Number.isFinite(v) && Number.isInteger(v) && v >= min && v <= max ? v : null;
      };
      const width = num("sp-hf-pic-width", 1, MAX_HF_PICTURE_PX);
      const height = num("sp-hf-pic-height", 1, MAX_HF_PICTURE_PX);
      const [cl, ct, cr, cb] = ["left", "top", "right", "bottom"].map((side) => num("sp-hf-pic-crop-" + side, 0, 99));
      const brightness = num("sp-hf-pic-brightness", -100, 100);
      if (width === null || height === null) {
        kit.note("sp-hf-pic-status", "그림 크기는 1에서 " + MAX_HF_PICTURE_PX + "px 사이여야 합니다");
        return;
      }
      if ([cl, ct, cr, cb].some((v) => v === null) || cl + cr > 99 || ct + cb > 99) {
        kit.note("sp-hf-pic-status", "자르기는 0~99%이며 좌우·상하 합계가 99%를 넘을 수 없습니다");
        return;
      }
      if (brightness === null) {
        kit.note("sp-hf-pic-status", "밝기는 -100에서 100 사이여야 합니다");
        return;
      }
      const next = { ...picture, widthPx: width, heightPx: height, brightness };
      if (cl || ct || cr || cb) next.crop = { left: cl * 1000, top: ct * 1000, right: cr * 1000, bottom: cb * 1000 };
      else delete next.crop;
      if (!brightness) delete next.brightness;
      setHfEditPicture(next);
      syncHfPicture();
      kit.closeDialog("sheet-hf-picture-dialog");
    }
    function deleteHfPicture() {
      setHfEditPicture(null);
      syncHfPicture();
      kit.closeDialog("sheet-hf-picture-dialog");
    }
    function applyHfEditModal() {
      if (!hfEditTarget) return;
      stashHfEditVariant();
      const next = {};
      for (const key of hfEditVariants) {
        const sides = hfEditDrafts[key] || { left: "", center: "", right: "" };
        next[key] = {};
        for (const side of HF_SIDES) {
          const text = String(sides[side] ?? "").replace(HF_CONTROL_RE, "");
          if (text.length > MAX_HF_CHARS) {
            kit.note("sp-hf-edit-status", MSG_HF);
            return;
          }
          next[key][side] = text;
        }
      }
      for (const key of hfEditVariants) {
        const id = hfKeyId(key);
        for (const side of HF_SIDES) kit.setVal("sp-" + id + "-" + side, next[key][side]);
        kit.setSelect("sp-" + id + "-preset", hfHasText(next[key]) ? "custom" : "none");
      }
      hfPictures = { ...hfEditPictures };
      syncHfPreview();
      hfEditTarget = null;
      hfEditVariant = null;
      hfEditVariants = [];
      hfEditDrafts = {};
      kit.closeDialog("sheet-hf-edit-dialog");
    }
    function syncMarginPreview() {
      const paper = byId("sp-mp-paper");
      if (!paper) return;
      const land = kit.checked("sp-landscape");
      const pw = land ? 116 : 86;
      const ph = land ? 84 : 100;
      const px = Math.round((168 - pw) / 2);
      const py = Math.round((112 - ph) / 2);
      const setRect = (id, x, y, w, h) => {
        const el = byId(id);
        if (!el) return;
        el.setAttribute("x", String(x));
        el.setAttribute("y", String(y));
        el.setAttribute("width", String(w));
        el.setAttribute("height", String(h));
      };
      const setLine = (id, x1, y1, x2, y2) => {
        const el = byId(id);
        if (!el) return;
        el.setAttribute("x1", String(x1));
        el.setAttribute("y1", String(y1));
        el.setAttribute("x2", String(x2));
        el.setAttribute("y2", String(y2));
      };
      setRect("sp-mp-shadow", px + 2, py + 2, pw, ph);
      setRect("sp-mp-paper", px, py, pw, ph);
      const clampRatio = (mm, maxMm) => Math.max(0.05, Math.min(0.32, (Number.parseFloat(mm) || 0) / maxMm));
      const topOff = Math.round(ph * clampRatio(kit.val("sp-top"), 120));
      const botOff = Math.round(ph * clampRatio(kit.val("sp-bottom"), 120));
      const leftOff = Math.round(pw * clampRatio(kit.val("sp-left"), 100));
      const rightOff = Math.round(pw * clampRatio(kit.val("sp-right"), 100));
      const hdrOff = Math.round(Math.min(topOff - 2, ph * clampRatio(kit.val("sp-header"), 120)));
      const ftrOff = Math.round(Math.min(botOff - 2, ph * clampRatio(kit.val("sp-footer"), 120)));
      setLine("sp-mp-header", px, py + Math.max(3, hdrOff), px + pw, py + Math.max(3, hdrOff));
      setLine("sp-mp-footer", px, py + ph - Math.max(3, ftrOff), px + pw, py + ph - Math.max(3, ftrOff));
      setLine("sp-mp-top", px, py + topOff, px + pw, py + topOff);
      setLine("sp-mp-bottom", px, py + ph - botOff, px + pw, py + ph - botOff);
      setLine("sp-mp-left", px + leftOff, py, px + leftOff, py + ph);
      setLine("sp-mp-right", px + pw - rightOff, py, px + pw - rightOff, py + ph);
      const innerW = Math.max(12, pw - leftOff - rightOff);
      const innerH = Math.max(12, ph - topOff - botOff);
      const tableW = 38;
      const tableH = 36;
      const tx = kit.checked("sp-center-h")
        ? Math.round(px + leftOff + Math.max(0, (innerW - tableW) / 2))
        : px + leftOff + 2;
      const ty = kit.checked("sp-center-v")
        ? Math.round(py + topOff + Math.max(0, (innerH - tableH) / 2))
        : py + topOff + 2;
      byId("sp-mp-table")?.setAttribute("transform", `translate(${tx}, ${ty})`);
    }
    function syncOrderPreview() {
      const over = kit.checked("sp-order-over");
      const labels = over ? ["1", "3", "2", "4"] : ["1", "2", "3", "4"];
      for (let i = 1; i <= 4; i += 1) kit.note("sp-order-n" + i, labels[i - 1]);
      const downArrow = byId("sp-order-arrow-down");
      const overArrow = byId("sp-order-arrow-over");
      if (downArrow) downArrow.hidden = over;
      if (overArrow) overArrow.hidden = !over;
    }

    function say(text) {
      const fb = byId("status-command-feedback");
      if (fb) fb.textContent = text;
    }

    // One undo step over the layout store: `change(name)` returns a message, or null to leave the sheet as it is.
    function step(change) {
      return enqueueWorkspaceHistoryOp(async () => {
        await drainInFlightSheetWork();
        commitIfEditing();
        const name = getActiveSheetName();
        const record = sheetHistory.begin({ parts: ["sheetLayout"] });
        const message = change(name);
        if (message === null) return false;
        sheetHistory.commit(record);
        grid.layoutChanged();
        refreshChrome();
        say(message);
        return true;
      });
    }

    // ---- the dialog

    function showPane(name) {
      for (const tab of document.querySelectorAll("#sheet-page-dialog [data-sp-tab]")) {
        const on = tab.dataset.spTab === name;
        tab.classList.toggle("active", on);
        tab.setAttribute("aria-selected", on ? "true" : "false");
        tab.tabIndex = on ? 0 : -1;
      }
      for (const pane of document.querySelectorAll("#sheet-page-dialog [data-sp-pane]")) pane.hidden = pane.dataset.spPane !== name;
    }

    const markOrientation = () => {
      for (const id of ["sp-portrait", "sp-landscape"]) byId(id)?.closest(".icon-radio-card")?.classList.toggle("selected", kit.checked(id));
    };

    // The scale's fields that do not apply are disabled, the other kind's value stays.
    function syncScale() {
      const fit = kit.checked("sp-scale-fit");
      byId("sp-percent").disabled = fit;
      byId("sp-fit-width").disabled = !fit;
      byId("sp-fit-height").disabled = !fit;
    }

    function populate(page) {
      const f = toFields(page);
      const known = PAPERS.some(([code]) => code === f.paper);
      kit.setSelect("sp-paper", known ? String(f.paper) : CUSTOM);
      byId("sp-paper").dataset.exact = String(f.paper);
      kit.setChecked(f.landscape ? "sp-landscape" : "sp-portrait", true);
      markOrientation();
      for (const key of MARGIN_KEYS) kit.setVal("sp-" + key, f.margins[key].toFixed(1));
      kit.setChecked(f.fit ? "sp-scale-fit" : "sp-scale-percent", true);
      kit.setVal("sp-percent", String(f.percent));
      kit.setVal("sp-fit-width", String(f.fitWidth));
      kit.setVal("sp-fit-height", String(f.fitHeight));
      kit.setChecked("sp-center-h", f.centerH);
      kit.setChecked("sp-center-v", f.centerV);
      kit.setVal("sp-print-area", f.area);
      kit.setVal("sp-title-rows", f.rows);
      kit.setVal("sp-title-cols", f.cols);
      kit.setChecked("sp-grid", f.grid);
      kit.setChecked("sp-headings", f.headings);
      kit.setChecked("sp-black-white", f.blackWhite);
      kit.setChecked("sp-simple-print", f.simplePrint);
      kit.setSelect("sp-memo", f.memo);
      kit.setSelect("sp-cell-error", f.cellError);
      kit.setChecked(f.pageOrder === "overThenDown" ? "sp-order-over" : "sp-order-down", true);
      syncOrderPreview();
      kit.setVal("sp-first-page-number", f.firstPage === "" ? "" : String(f.firstPage));
      const quality = byId("sp-print-quality");
      if (quality) {
        const exact = f.printQuality === "" ? "" : String(f.printQuality);
        if (exact && !Array.from(quality.querySelectorAll("option")).some((o) => o.value === exact)) {
          const opt = document.createElement("option");
          opt.value = exact;
          opt.textContent = exact + " dpi";
          quality.appendChild(opt);
        }
        quality.value = exact;
      }
      kit.setChecked("sp-hf-first-page", f.hfFirst);
      kit.setChecked("sp-hf-odd-even", f.hfOddEven);
      kit.setChecked("sp-hf-scale-with-doc", f.hfScaleWithDoc);
      kit.setChecked("sp-hf-align-with-margins", f.hfAlignWithMargins);
      hfPictures = { ...f.hfPictures };
      for (const key of HF_KEYS) {
        const id = hfKeyId(key);
        kit.setSelect("sp-" + id + "-preset", f[key + "Preset"]);
        for (const side of HF_SIDES) kit.setVal("sp-" + id + "-" + side, f[key][side]);
      }
      syncHfVariantVisibility();
      syncHfPreview();
      syncMarginPreview();
      syncScale();
    }

    function readFields() {
      const paper = kit.val("sp-paper");
      return {
        // A paper the list does not have (a code from a file) stays as it was.
        paper: paper === CUSTOM ? Number(byId("sp-paper").dataset.exact) || 0 : Number(paper),
        landscape: kit.checked("sp-landscape"),
        margins: Object.fromEntries(MARGIN_KEYS.map((key) => [key, Number.parseFloat(kit.val("sp-" + key))])),
        fit: kit.checked("sp-scale-fit"),
        percent: kit.val("sp-percent"),
        fitWidth: kit.val("sp-fit-width"),
        fitHeight: kit.val("sp-fit-height"),
        centerH: kit.checked("sp-center-h"),
        centerV: kit.checked("sp-center-v"),
        area: kit.val("sp-print-area"),
        rows: kit.val("sp-title-rows"),
        cols: kit.val("sp-title-cols"),
        grid: kit.checked("sp-grid"),
        headings: kit.checked("sp-headings"),
        blackWhite: kit.checked("sp-black-white"),
        simplePrint: kit.checked("sp-simple-print"),
        memo: kit.val("sp-memo") || "none",
        cellError: kit.val("sp-cell-error") || "none",
        pageOrder: kit.checked("sp-order-over") ? "overThenDown" : "downThenOver",
        hfFirst: kit.checked("sp-hf-first-page"),
        hfOddEven: kit.checked("sp-hf-odd-even"),
        hfScaleWithDoc: kit.checked("sp-hf-scale-with-doc"),
        hfAlignWithMargins: kit.checked("sp-hf-align-with-margins"),
        hfPictures: { ...hfPictures },
        firstPage: kit.val("sp-first-page-number"),
        printQuality: kit.val("sp-print-quality"),
        ...Object.fromEntries(HF_KEYS.flatMap((key) => {
          const id = hfKeyId(key);
          return [
            [key + "Preset", kit.val("sp-" + id + "-preset") || "none"],
            [key, Object.fromEntries(HF_SIDES.map((side) => [side, kit.val("sp-" + id + "-" + side)]))],
          ];
        })),
      };
    }

    function open() {
      openedSheet = getActiveSheetName();
      original = layoutApi.pageOf(openedSheet);
      hfEditPictures = {};
      exitRefEdit(false, { restoreModal: false });
      setHelpMode("sheet-page-dialog", false);
      populate(original);
      kit.note("sp-status", "");
      showPane("paper");
      kit.openDialog("sheet-page-dialog");
      host.__CONSORSOFFICE_ICONS__?.applyIcons?.(document, byId("sheet-page-dialog"));
      byId("sp-paper")?.focus?.();
      return true;
    }

    // A sheet switch closes the dialog: what it shows belongs to the sheet it was opened on.
    function onSheetSwitch() {
      exitRefEdit(false, { restoreModal: false });
      for (const id of Object.keys(HELP_BUTTONS)) setHelpMode(id, false);
      if (byId("sheet-hf-text-format-dialog")?.open) kit.closeDialog("sheet-hf-text-format-dialog");
      if (byId("sheet-hf-picture-dialog")?.open) kit.closeDialog("sheet-hf-picture-dialog");
      if (byId("sheet-hf-edit-dialog")?.open) kit.closeDialog("sheet-hf-edit-dialog");
      if (byId("sheet-page-dialog")?.open) kit.closeDialog("sheet-page-dialog");
      hfEditTarget = null;
      openedSheet = null;
      original = null;
    }

    const onOpenedSheet = () => openedSheet !== null && getActiveSheetName() === openedSheet;
    function staleSheet() {
      if (onOpenedSheet()) return false;
      kit.closeDialog("sheet-page-dialog");
      openedSheet = null;
      original = null;
      return true;
    }

    // A field that is wrong keeps the dialog open with the reason; else the setup is the sheet's, as one undo step.
    function commitFields() {
      if (staleSheet()) return null;
      const result = fromFields(readFields(), original);
      if (result.error) {
        kit.note("sp-status", result.error);
        return null;
      }
      const commit = { sheet: openedSheet, page: result.page };
      kit.closeDialog("sheet-page-dialog");
      return commit;
    }

    function apply() {
      const commit = commitFields();
      if (!commit) return Promise.resolve(false);
      return step((name) => {
        if (name !== commit.sheet) return null;
        layoutApi.setPage(name, commit.page);
        return "페이지 설정 적용";
      });
    }

    function applyAndRun(after) {
      const commit = commitFields();
      if (!commit) return Promise.resolve(false);
      const applied = step((name) => {
        if (name !== commit.sheet) return null;
        layoutApi.setPage(name, commit.page);
        return "페이지 설정 적용";
      });
      return Promise.resolve(applied).then((ok) => (ok ? after() : false));
    }

    function printFromDialog() {
      return applyAndRun(() => {
        const officePrint = host.__CONSORSOFFICE_OFFICE_PRINT__;
        if (!officePrint?.print) {
          say("현재 창에서는 인쇄를 지원하지 않습니다.");
          return false;
        }
        return Promise.resolve(officePrint.print()).then(() => true).catch((err) => {
          say(err?.message || String(err));
          return false;
        });
      });
    }

    function printPreviewFromDialog() {
      return applyAndRun(() => {
        host.__CONSORSOFFICE_PRINT_PREVIEW__?.open?.();
        return true;
      });
    }

    // The printer options belong to the OS printer, not the sheet setup, so the dialog stays open.
    function printerOptionsFromDialog() {
      const bridge = host.__CONSORSOFFICE_DESKTOP_BRIDGE__;
      if (!bridge?.windowCommand) {
        kit.note("sp-status", "현재 창에서는 프린터 옵션을 열 수 없습니다.");
        return Promise.resolve(false);
      }
      kit.note("sp-status", "");
      return Promise.resolve(bridge.windowCommand("printerOptions")).then(() => true).catch((err) => {
        kit.note("sp-status", err?.message || String(err));
        return false;
      });
    }

    // 인쇄 영역 설정: the selection is the print area.
    function setPrintArea() {
      return step((name) => {
        const rg = getRange();
        const ref = rg.r1 === rg.r2 && rg.c1 === rg.c2 ? refs().refOf(rg.r1, rg.c1) : refs().refOf(rg.r1, rg.c1) + ":" + refs().refOf(rg.r2, rg.c2);
        layoutApi.setPage(name, { ...(layoutApi.pageOf(name) ?? {}), printArea: [ref] });
        return "인쇄 영역 설정 " + ref;
      });
    }

    function clearPrintArea() {
      return step((name) => {
        const { printArea, ...rest } = layoutApi.pageOf(name) ?? {};
        if (!printArea) return null;
        layoutApi.setPage(name, rest);
        return "인쇄 영역 해제";
      });
    }

    // ---- the manual page breaks (삽입 > 페이지 나누기, PD-391) ----------------------------------------------------------------
    // `rowBreaks` and `colBreaks` of a page setup hold the first row or column of each new page (1-based, at least 2).
    const MESSAGES = {
      first: "첫 행이나 첫 열 앞에는 페이지를 나눌 수 없음",
      none: "제거할 페이지 나누기가 없음",
    };

    // The lines the commands act on: a selected row or column header names its axis, a cell names both.
    function breakLines() {
      const { axis } = deps.getSelection();
      const rg = getRange();
      return { row: axis === "col" ? 0 : rg.r1, col: axis === "row" ? 0 : rg.c1 };
    }

    function withBreaks(name, key, list) {
      const { rowBreaks, colBreaks, ...rest } = layoutApi.pageOf(name) ?? {};
      const next = { ...rest, rowBreaks, colBreaks, [key]: list };
      for (const k of ["rowBreaks", "colBreaks"]) if (!next[k] || next[k].length === 0) delete next[k];
      layoutApi.setPage(name, next);
    }

    function insertPageBreak() {
      return step((name) => {
        const page = layoutApi.pageOf(name) ?? {};
        const at = breakLines();
        const rows = at.row >= 2 ? [...new Set([...(page.rowBreaks ?? []), at.row])].sort((a, b) => a - b) : null;
        const cols = at.col >= 2 ? [...new Set([...(page.colBreaks ?? []), at.col])].sort((a, b) => a - b) : null;
        if (!rows && !cols) {
          say(MESSAGES.first);
          return null;
        }
        if (rows) withBreaks(name, "rowBreaks", rows);
        if (cols) withBreaks(name, "colBreaks", cols);
        return "페이지 나누기 삽입";
      });
    }

    function removePageBreak() {
      return step((name) => {
        const page = layoutApi.pageOf(name) ?? {};
        const at = breakLines();
        const hasRow = (page.rowBreaks ?? []).includes(at.row);
        const hasCol = (page.colBreaks ?? []).includes(at.col);
        if (!hasRow && !hasCol) {
          say(MESSAGES.none);
          return null;
        }
        if (hasRow) withBreaks(name, "rowBreaks", page.rowBreaks.filter((r) => r !== at.row));
        if (hasCol) withBreaks(name, "colBreaks", (layoutApi.pageOf(name)?.colBreaks ?? []).filter((c) => c !== at.col));
        return "페이지 나누기 제거";
      });
    }

    function resetPageBreaks() {
      return step((name) => {
        const page = layoutApi.pageOf(name) ?? {};
        if (!(page.rowBreaks?.length > 0) && !(page.colBreaks?.length > 0)) {
          say(MESSAGES.none);
          return null;
        }
        const { rowBreaks, colBreaks, ...rest } = page;
        layoutApi.setPage(name, rest);
        return "모든 페이지 나누기 원래대로";
      });
    }

    function bind() {
      const bindDialog = () => {
        bindHelpControl("sheet-page-dialog");
        byId("btn-sheet-page-apply")?.addEventListener("click", () => void apply());
        byId("btn-sheet-page-print")?.addEventListener("click", () => void printFromDialog());
        byId("btn-sheet-page-print-preview")?.addEventListener("click", () => void printPreviewFromDialog());
        byId("btn-sheet-page-options")?.addEventListener("click", () => void printerOptionsFromDialog());
        for (const refBtn of document.querySelectorAll("#sheet-page-dialog [data-sp-refedit]")) {
          refBtn.addEventListener("click", () => {
            const targetId = refBtn.dataset?.spRefedit || refBtn.getAttribute?.("data-sp-refedit");
            if (targetId) toggleRefEdit(targetId);
          });
        }
        for (const id of ["sp-print-area", "sp-title-rows", "sp-title-cols"]) {
          byId(id)?.addEventListener("keydown", (ev) => {
            if (ev.key === "Enter" && refedit?.inputId === id) {
              ev.preventDefault?.();
              ev.stopPropagation?.();
              exitRefEdit(false);
            }
          });
        }
        document.addEventListener?.("keydown", (ev) => {
          if (ev.key !== "Escape" || ev.defaultPrevented || !refedit) return;
          const root = byId("sheet-page-dialog");
          if (!root?.open || root.querySelector?.(".custom-select.open")) return;
          ev.preventDefault?.();
          ev.stopPropagation?.();
          ev.stopImmediatePropagation?.();
          exitRefEdit(true);
        }, true);
        const tabList = document.querySelector("#sheet-page-dialog .dialog-tabs");
        const tabs = Array.from(document.querySelectorAll("#sheet-page-dialog [data-sp-tab]"));
        for (const tab of tabs) tab.addEventListener("click", () => showPane(tab.dataset.spTab));
        tabList?.addEventListener("keydown", (ev) => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(ev.key)) return;
          const at = tabs.indexOf(document.activeElement);
          if (at < 0) return;
          ev.preventDefault();
          const next = ev.key === "Home" ? 0 : ev.key === "End" ? tabs.length - 1 : (at + (ev.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
          tabs[next].focus();
          tabs[next].click();
        });
        for (const id of ["sp-portrait", "sp-landscape"]) {
          byId(id)?.addEventListener("change", () => {
            markOrientation();
            syncMarginPreview();
          });
        }
        for (const key of MARGIN_KEYS) {
          byId("sp-" + key)?.addEventListener("input", syncMarginPreview);
          byId("sp-" + key)?.addEventListener("change", syncMarginPreview);
        }
        for (const id of ["sp-center-h", "sp-center-v"]) byId(id)?.addEventListener("change", syncMarginPreview);
        for (const id of ["sp-scale-percent", "sp-scale-fit"]) byId(id)?.addEventListener("change", syncScale);
        for (const id of ["sp-order-down", "sp-order-over"]) byId(id)?.addEventListener("change", syncOrderPreview);
        for (const key of ["sp-hf-odd-even", "sp-hf-first-page"]) {
          byId(key)?.addEventListener("change", syncHfVariantVisibility);
        }
        for (const key of HF_KEYS) {
          const id = hfKeyId(key);
          byId("sp-" + id + "-preset")?.addEventListener("change", syncHfPreview);
          for (const side of HF_SIDES) byId("sp-" + id + "-" + side)?.addEventListener("input", syncHfPreview);
        }
        for (const key of HF_KEYS) {
          byId("sp-" + hfKeyId(key) + "-edit-btn")?.addEventListener("click", () => openHfEditModal(key));
        }
      };
      const bindHfModal = () => {
        bindHelpControl("sheet-hf-edit-dialog");
        byId("btn-sheet-hf-edit-ok")?.addEventListener("click", applyHfEditModal);
        const file = byId("sp-hf-picture-file");
        byId("sp-hf-insert-picture")?.addEventListener("click", () => file?.click?.());
        file?.addEventListener("change", () => {
          const picked = file.files && file.files[0];
          if (!picked) return;
          void decodeHfPictureFile(picked).then((picture) => {
            kit.note("sp-hf-edit-status", "");
            insertHfPicture(picture);
          }).catch((err) => {
            kit.note("sp-hf-edit-status", err?.message || String(err));
          }).finally(() => {
            file.value = "";
          });
        });
        byId("sp-hf-picture-format")?.addEventListener("click", openHfPictureDialog);
        byId("sp-hf-text-format")?.addEventListener("click", openHfFormatDialog);
        for (const side of HF_SIDES) {
          byId("sp-hf-edit-" + side)?.addEventListener("focus", () => {
            hfEditActiveSide = side;
            syncHfPicture();
          });
        }
        for (const btn of document.querySelectorAll("#sheet-hf-edit-dialog [data-hf-token]")) {
          btn.addEventListener("click", () => insertHfToken(btn.dataset.hfToken || ""));
        }
      };
      const bindHfPictureDialog = () => {
        bindHelpControl("sheet-hf-picture-dialog");
        byId("btn-sheet-hf-pic-ok")?.addEventListener("click", applyHfPictureDialog);
        byId("btn-sheet-hf-pic-delete")?.addEventListener("click", deleteHfPicture);
      };
      const bindHfFormatDialog = () => {
        bindHelpControl("sheet-hf-text-format-dialog");
        byId("btn-sheet-hf-fmt-ok")?.addEventListener("click", applyHfFormatDialog);
      };
      const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
      if (lazy?.onHydrate) {
        lazy.onHydrate("sheet-page-dialog", bindDialog, document);
        lazy.onHydrate("sheet-hf-edit-dialog", bindHfModal, document);
        lazy.onHydrate("sheet-hf-picture-dialog", bindHfPictureDialog, document);
        lazy.onHydrate("sheet-hf-text-format-dialog", bindHfFormatDialog, document);
      } else {
        bindDialog();
        bindHfModal();
        bindHfPictureDialog();
        bindHfFormatDialog();
      }
    }

    // The layout ribbon's fit-width / fit-height combos and scale box set the same page.scale field as the
    // page setup dialog, in one undo step.
    function setScale(scale) {
      return step((name) => {
        const page = { ...(layoutApi.pageOf(name) ?? {}) };
        if (scale?.fit) {
          const width = Math.max(0, Math.min(MAX_FIT_PAGES, Number.parseInt(scale.fitWidth ?? 0, 10) || 0));
          const height = Math.max(0, Math.min(MAX_FIT_PAGES, Number.parseInt(scale.fitHeight ?? 0, 10) || 0));
          if (width === 0 && height === 0) {
            delete page.scale;
            layoutApi.setPage(name, page);
            return "페이지 맞춤: 자동";
          }
          page.scale = { fitWidth: width, fitHeight: height };
          layoutApi.setPage(name, page);
          return "페이지 맞춤: " + (width > 0 ? width + "페이지 너비" : "자동 너비") + " · " + (height > 0 ? height + "페이지 높이" : "자동 높이");
        }
        const percent = Number.parseInt(scale?.percent ?? 100, 10);
        if (!Number.isInteger(percent) || percent < MIN_PERCENT || percent > MAX_PERCENT) {
          say(MSG_SCALE);
          return null;
        }
        if (percent === 100) delete page.scale;
        else page.scale = { percent };
        layoutApi.setPage(name, page);
        return "확대/축소 배율: " + percent + "%";
      });
    }

    const actions = {
      "page-setup": () => Promise.resolve(open()),
      "print-area-set": setPrintArea,
      "print-area-clear": clearPrintArea,
      "break-insert": insertPageBreak,
      "break-remove": removePageBreak,
      "break-reset": resetPageBreaks,
    };
    return { actions, open, apply, bind, onSheetSwitch, setPrintArea, clearPrintArea, setScale };
  }

  host.__CONSORSOFFICE_SHEET_PAGE_CORE__ = { PAPERS, NORMAL_MARGINS, MARGIN_KEYS, milsToMm, mmToMils, parseRanges, parseLines, linesText, toFields, fromFields, hfFromPage, areaBoxes, paperMm, PRINT_QUALITY_CHOICES, MAX_HF_CHARS, MAX_FIT_PAGES, MAX_PERCENT, MIN_PERCENT, MAX_FIRST_PAGE, MAX_PRINT_QUALITY };
  host.__CONSORSOFFICE_CREATE_SHEET_PAGE__ = createSheetPage;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
