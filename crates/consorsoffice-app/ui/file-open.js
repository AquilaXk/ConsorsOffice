(function (host) {
  "use strict";

  // Opens a user's own file (PD-075): file picker (Ctrl+O), drag and drop, and the single entry
  // point `openDocumentFromBytes(fileName, bytes)` that a desktop shell can call as well. The
  // backend decodes the real bytes into the structured save shape (`blocks` / `sheets` / `slides`);
  // this module loads that model into the matching workspace module as one undoable state.
  // Also lets the converter panel convert a chosen source file instead of the editor text.

  // Files that travel through IPC (decoded by the engine, or sent as a converter source). The same number as
  // `MAX_SOURCE_BYTES` in convert_open.rs (scripts/test-file-size-limits.mjs keeps them equal); base64 inflates
  // 4/3, so 64 MiB stays under the 96 MiB HTTP IPC body limit.
  const MAX_FILE_BYTES = 64 * 1024 * 1024;
  const MAX_FILE_LABEL = "64 MiB";
  const MAX_HWP_BYTES = 64 * 1024 * 1024; // HWP bytes go straight to the editor frame, not through the IPC body
  const MAX_HWP_LABEL = "64 MiB";
  const HWP_EXTENSIONS = new Set(["hwp", "hwpx", "hwt", "hwtx"]);
  const GRID_LIMITS = { maxRows: 1048576, maxCols: 16384 }; // the sheet editor addresses the full XLSX grid (A..XFD)
  const MODULE_LABELS = { DOC: "문서", HWP: "HWP 문서", SHEET: "스프레드시트", SLIDE: "프레젠테이션", BASE: "데이터베이스", BOARD: "보드", PDF: "PDF" };
  const SUPPORTED_EXTENSIONS = [
    "docx", "dotx", "doc", "odt", "rtf", "md", "markdown", "txt",
    "hwp", "hwpx", "hwt", "hwtx",
    "xlsx", "xls", "ods", "csv", "tsv",
    "pptx", "ppt", "ppsx", "odp",
    "pdf", "pages", "template",
  ];
  // What the workspace picker offers on top of the converter's: the edit packages of BASE and BOARD (PD-265).
  const PACKAGE_EXTENSIONS = ["eobase", "eoboard"];

  function baseName(raw) {
    return String(raw || "").split(/[\\/]/).pop().trim();
  }

  function extensionOf(name) {
    const s = String(name || "");
    const dot = s.lastIndexOf(".");
    return dot >= 0 && dot < s.length - 1 ? s.slice(dot + 1).toLowerCase() : "";
  }

  // The converter's format selector value for a file name, or "" when it has none.
  function converterFormatOption(name) {
    const ext = extensionOf(name);
    return ext === "markdown" ? "md" : ext;
  }

  const tooLarge = (size) => "파일이 너무 큽니다 (" + (size / 1048576).toFixed(1) + " MiB). ";

  // The converter takes its source through IPC whatever the file type: an HWP file is not routed to the editor.
  function converterSourceProblem(size) {
    return size > MAX_FILE_BYTES ? tooLarge(size) + "변환기 원본은 최대 " + MAX_FILE_LABEL + "까지 선택할 수 있습니다" : "";
  }

  // `hwpRoute`: the file goes to the embedded editor, which takes the larger HWP limit. `"converter"`: the
  // file is the converter's source. Otherwise an HWP file is read as text through IPC like any other, and the
  // message says why the limit is lower.
  function validateFile(name, size, hwpRoute) {
    if (!name) return "파일 이름을 확인할 수 없습니다";
    if (size === 0) return "빈 파일은 열 수 없습니다";
    if (hwpRoute === "converter") return converterSourceProblem(size);
    const hwpFamily = HWP_EXTENSIONS.has(extensionOf(name));
    const hwp = hwpRoute === true && hwpFamily;
    if (size > (hwp ? MAX_HWP_BYTES : MAX_FILE_BYTES)) {
      if (hwp) return tooLarge(size) + "최대 " + MAX_HWP_LABEL + "까지 열 수 있습니다";
      if (hwpFamily) return tooLarge(size) + "HWP 편집기를 쓰지 못하는 경우 텍스트로 불러올 수 있는 한도는 " + MAX_FILE_LABEL + "입니다";
      return tooLarge(size) + "최대 " + MAX_FILE_LABEL + "까지 열 수 있습니다";
    }
    return "";
  }

  // ---- model -> editor state -------------------------------------------------------------
  const textSpec = (v) => ({ t: "text", v: String(v) });
  const buildEditorNodes = (blocks) => host.__CONSORSOFFICE_FILE_OPEN_DOC__?.buildEditorNodes(blocks) ?? [];
  const pageFrameNodes = (res) => host.__CONSORSOFFICE_FILE_OPEN_DOC__?.pageFrameNodes(res) ?? [];
  const annotationSectionSpecs = (res) => host.__CONSORSOFFICE_DOC_NOTES_WIRE__?.annotationSectionSpecs(res) ?? [];

  // `{ [1-based column]: px }` from a decoded sheet's `columns` (PD-089); invalid entries are skipped.
  function columnWidthMap(columns) {
    const widths = {};
    (Array.isArray(columns) ? columns : []).forEach((col) => {
      const index = Number(col?.index);
      const px = Number(col?.widthPx);
      if (Number.isInteger(index) && index >= 1 && Number.isFinite(px) && px > 0) widths[index] = px;
    });
    return widths;
  }

  // Cell entries keep the decoded `style` (bold/italic/underline/strike/size) so a file's formatting
  // shows after opening and is written again by the next save; styled blank cells are kept too.
  // The position-bound parts of a sheet in an open answer: merges, hidden rows and columns, the filter
  // (PD-194, PD-198), the view (PD-208) and the tables (PD-224).
  const LAYOUT_KEYS = ["merges", "hiddenRows", "hiddenCols", "rowHeights", "defaultRowHeight", "defaultColWidth", "defaultColPx", "filter", "freeze", "tabColor", "hidden", "veryHidden", "outline", "page", "protect", "unlockedRows", "unlockedCols", "tables", "charts", "pivots", "images", "shapes", "notes", "sparklines", "whatIf", "ignoredErrors"];

  function buildSheetStore(sheets) {
    const codec = host.__CONSORSOFFICE_SHEET_STYLE_CODEC__;
    const gridUtils = host.__CONSORSOFFICE_SHEET_GRID_UTILS__;
    const store = {};
    const rowCounts = {};
    const columnWidths = {};
    const rulesBySheet = {};
    const layoutBySheet = {};
    const viewBySheet = {};
    (sheets || []).forEach((sheet) => {
      const map = {};
      let maxRow = 0;
      const cellTypeApi = host.__CONSORSOFFICE_SHEET_CELL_TYPE__;
      (sheet.cells || []).forEach((cell) => {
        const raw = String(cell.raw ?? "");
        const style = codec ? codec.styleFromPayload(cell.style, sheet.numFmts, sheet.fonts) : null;
        if (!raw && !style) return;
        const isFormula = cell.t !== "s" && raw.startsWith("=");
        const entry = isFormula ? { value: "", formula: raw } : { value: raw, formula: "" };
        const t = isFormula ? undefined : cellTypeApi?.explicitTag(raw, cell.t);
        if (t) entry.t = t;
        if (!isFormula && raw && cell.ph && typeof cell.ph.r === "string") entry.ph = Object.freeze({ ...cell.ph, b: raw });
        if (style) entry.style = style;
        map[cell.ref] = entry;
        const packed = gridUtils ? gridUtils.packRef(cell.ref) : 0;
        if (packed > 0) {
          const r = Math.floor(packed / 32768);
          if (r > maxRow) maxRow = r;
        } else {
          const m = /(?<!\d)(\d+)$/.exec(cell.ref);
          if (m) maxRow = Math.max(maxRow, Number(m[1]));
        }
      });
      host.__CONSORSOFFICE_SHEET_LINK__?.attach(map, sheet.links);
      (sheet.notes || []).forEach((note) => {
        const packed = gridUtils && note?.ref ? gridUtils.packRef(note.ref) : 0;
        if (packed > 0) maxRow = Math.max(maxRow, Math.floor(packed / 32768));
      });
      (sheet.images || []).forEach((img) => {
        const tr = Number(img?.anchor?.toRow);
        if (Number.isFinite(tr) && tr >= 0) maxRow = Math.max(maxRow, Math.trunc(tr) + 1);
      });
      (sheet.shapes || []).forEach((sh) => {
        const tr = Number(sh?.anchor?.toRow);
        if (Number.isFinite(tr) && tr >= 0) maxRow = Math.max(maxRow, Math.trunc(tr) + 1);
      });
      store[sheet.name] = map;
      rowCounts[sheet.name] = Math.max(12, maxRow);
      const widths = columnWidthMap(sheet.columns);
      if (Object.keys(widths).length > 0) columnWidths[sheet.name] = widths;
      const ruleObjects = (list) => (Array.isArray(list) ? list.filter((rule) => rule && typeof rule === "object" && !Array.isArray(rule)).slice(0, 256) : []);
      if (sheet.rules && typeof sheet.rules === "object" && !Array.isArray(sheet.rules)) {
        const cf = ruleObjects(sheet.rules.cf);
        const dv = ruleObjects(sheet.rules.dv);
        if (cf.length > 0 || dv.length > 0) rulesBySheet[sheet.name] = { ...sheet.rules, cf, dv };
      }
      if (LAYOUT_KEYS.some((key) => sheet[key]?.length || (sheet[key] && !Array.isArray(sheet[key])))) {
        layoutBySheet[sheet.name] = Object.fromEntries(LAYOUT_KEYS.map((key) => [key, sheet[key]]));
      }
      // The selection, zoom and scroll position (PD-208) are not part of the layout: they are no undo step.
      if (sheet.view) viewBySheet[sheet.name] = sheet.view;
    });
    return { store, rowCounts, columnWidths, rulesBySheet, layoutBySheet, viewBySheet };
  }

  function hasFiles(ev) {
    const dt = ev?.dataTransfer;
    if (!dt) return false;
    return (dt.files && dt.files.length > 0) || Array.from(dt.types || []).includes("Files");
  }

  function applyPdf(next, res, name) {
    const lines = [];
    (res.blocks || []).forEach((b) => {
      if (b.type === "table") (b.rows || []).forEach((r) => lines.push(r.map((c) => c.text).join(" | ")));
      else if (b.type === "image") lines.push(String(b.alt || "[그림]"));
      else lines.push((b.runs || []).map((r) => r.text).join(""));
    });
    const title = res.title || name;
    const formInfo = res.pdfForm || {};
    const applicant = String(formInfo.applicant || "");
    const dept = String(formInfo.department || "");
    const fieldCount = Number(formInfo.fieldCount) || 0;
    const rawFields = Array.isArray(formInfo.fields) ? formInfo.fields : [];
    const formFields = rawFields
      .filter((f) => f && typeof f.name === "string" && f.name.trim())
      .map((f) => ({ name: f.name.trim(), value: f.value == null ? "" : String(f.value) }));
    const hasNamedField = (aliases) => formFields.some((f) => aliases.includes(f.name.toLowerCase()));
    if (applicant && !hasNamedField(["applicant", "신청인", "신청인 성명", "성명", "이름", "신청자", "작성자"])) {
      formFields.push({ name: "신청인", value: applicant });
    }
    if (dept && !hasNamedField(["dept", "department", "부서", "부서명", "소속", "소속 부서명"])) {
      formFields.push({ name: "부서", value: dept });
    }
    const hasForm = Boolean(
      formInfo.hasAcroForm && (fieldCount > 0 || applicant || dept || formFields.length > 0)
    );
    next.pdfStudio = {
      ...next.pdfStudio,
      stampValue: "", stampBadge: "", watermarkInput: "", watermarkLayer: "",
      applicant, dept,
      formFields,
      formVisible: hasForm,
      formStatus: hasForm ? (fieldCount > 0 ? "양식 필드 " + fieldCount + "개 감지됨" : "양식 필드 감지됨") : "",
      highlightInput: "", highlightKind: "highlight", highlightColor: "#FFFF00", highlightText: "",
      splitMergeText: "",
      cardHeadingNodes: [textSpec(title)],
      cardBodyParagraphsNodes: lines.filter((l) => l.trim()).map((l) => [textSpec(l)]),
      outlines: Array.isArray(res.pdfOutlines) ? res.pdfOutlines : [],
      pages: Array.isArray(res.pdfPages)
        ? res.pdfPages.map((p, idx) => ({ pageNumber: Number(p?.pageNumber) || idx + 1, text: String(p?.text || "") }))
        : [],
      currentPage: 1,
    };
    next.pdfRotationDeg = 0;
  }

  function createFileOpen(deps) {
    const {
      document, invokeIpc, enqueueOp, runExclusive, captureWorkspaceSnapshot, pushRawUndoSnapshot,
      restoreWorkspaceSnapshot, commitPendingSheetCell, computeEvaluatedSheetStore,
      createEmptySlideStyleFields, getActiveModule, replaceColumnWidths, replaceSheetRules,
    } = deps;
    const hasHwpRoute = () => Boolean(deps.getHwpSession?.());
    // A named kind answered by the native dialog (`confirm_dialog` in the shell); without a way to ask, no.
    const confirmFn = deps.confirm || (async () => false);
    const btoaFn = (bin) => host.btoa(bin);
    const baselines = {};
    const lastOpenedSources = new Map();
    let converterSource = null;

    function recordLastOpenedSource(mod, format, fileName, sourceBase64) {
      if (!mod || typeof sourceBase64 !== "string" || !sourceBase64) return;
      const key = String(mod).toUpperCase();
      lastOpenedSources.set(key, Object.freeze({
        sourceBase64,
        format: String(format || "").toLowerCase(),
        fileName: String(fileName || ""),
      }));
    }

    function getLastOpenedSource(mod) {
      const key = String(mod || "").toUpperCase();
      return lastOpenedSources.get(key) || null;
    }

    const feedbackEl = () => document.getElementById("status-command-feedback");
    function setFeedback(text) {
      const el = feedbackEl();
      if (el) el.textContent = text;
    }
    function fingerprint(snap, mod) {
      return host.__CONSORSOFFICE_WORKSPACE_SESSION_UTILS__.moduleFingerprint(snap, mod);
    }

    // Per-module baselines: what each module held when last opened/saved/initialised.
    function captureBaselines() {
      return runExclusive(async () => {
        const snap = captureWorkspaceSnapshot(false);
        Object.keys(MODULE_LABELS).forEach((mod) => { baselines[mod] = fingerprint(snap, mod); });
      });
    }

    function markModuleSaved() {
      return runExclusive(async () => {
        const mod = getActiveModule();
        if (!MODULE_LABELS[mod]) return;
        baselines[mod] = fingerprint(captureWorkspaceSnapshot(false), mod);
      });
    }

    function isModuleEdited(snap, mod) {
      return Object.hasOwn(baselines, mod) && baselines[mod] !== fingerprint(snap, mod);
    }

    async function applyDecoded(next, res, name) {
      const mod = res.module;
      if (mod === "DOC" || mod === "HWP") {
        next.docTabs = next.docTabs || {};
        const docCols = host.__CONSORSOFFICE_SAVE_DOC_META__.docColumnsOfOpen?.(res);
        const uniformCols = docCols ? String(docCols.columns.count) : "";
        next.docTabs[mod] = {
          editorNodes: [...buildEditorNodes(res.blocks), ...annotationSectionSpecs(res), ...pageFrameNodes(res)],
          // The page setup is the file's own (`doc-page-setup.js`): a file without one does not take the last document's.
          layoutStyle: {
            ...(next.docTabs[mod]?.layoutStyle || { showParaMarks: "true" }),
            fontFamily: "",
            fontSize: "",
            lineHeight: "",
            eoDocFlavor: mod === "DOC" && String(res.format || "").toLowerCase() === "pages" ? "pages" : "",
            columnCount: uniformCols,
            eoFirstPage: res.firstPageDifferent ? "true" : "",
            eoEvenOdd: res.evenOddDifferent ? "true" : "",
            eoTrackChanges: res.trackChanges === true ? "true" : "",
            eoDefaults: host.__CONSORSOFFICE_SAVE_PAYLOAD__.packDocDefaults(res.docDefaults),
            eoWordMeta: host.__CONSORSOFFICE_SAVE_DOC_META__.wordMetaOfOpen(res, name),
            eoWatermarkText: String(res.watermark || "").slice(0, 64),
            ...host.__CONSORSOFFICE_DOC_PAGE_SETUP_CORE__.layoutFields(host.__CONSORSOFFICE_DOC_PAGE_SETUP_CORE__.fromDecoded(res.pageSetup, mod)),
          },
        };
      } else if (mod === "SHEET") {
        const sheets = Array.isArray(res.sheets) && res.sheets.length > 0 ? res.sheets : [{ name: "Sheet1", cells: [] }];
        host.__CONSORSOFFICE_SHEET_CELL_STYLE_LIST__?.hydrate(res);
        const { store, rowCounts, columnWidths, rulesBySheet, layoutBySheet, viewBySheet } = buildSheetStore(sheets);
        host.__CONSORSOFFICE_SHEET_VIEW_STATE__.replaceAll(viewBySheet);
        host.__CONSORSOFFICE_SHEET_LAYOUT__.replaceAll(layoutBySheet);
        host.__CONSORSOFFICE_SHEET_LAYOUT__.resetTableHeaders();
        next.sheetLayout = layoutBySheet;
        // The tabs follow the file's order; the book opens on its first sheet that is shown.
        const order = sheets.map((sheet) => sheet.name);
        host.__CONSORSOFFICE_SHEET_TAB_STRIP__.replaceOrder(order);
        next.sheetOrder = order;
        const first = order.find((name) => layoutBySheet[name]?.hidden !== true) ?? order[0];
        host.__CONSORSOFFICE_SHEET_TAB_STRIP__.clearGroup?.(first);
        // The rules and the defined names go in first, so the evaluation below learns them with the cells.
        if (typeof replaceSheetRules === "function") replaceSheetRules(rulesBySheet);
        next.sheetRules = rulesBySheet;
        host.__CONSORSOFFICE_SHEET_NAMES__.replaceAll(res.names, true);
        next.definedNames = host.__CONSORSOFFICE_SHEET_NAMES__.getAll();
        // The workbook's protection is the file's own; the ranges a password opened in this window are forgotten (PD-216).
        host.__CONSORSOFFICE_SHEET_PROTECT__.setWorkbook(res.workbookProtect ?? null);
        host.__CONSORSOFFICE_SHEET_PROTECT__.forgetUnlocked();
        next.workbookProtect = host.__CONSORSOFFICE_SHEET_PROTECT__.getWorkbook();
        host.__CONSORSOFFICE_SHEET_UTILS__.setDate1904(res.date1904);
        // The font of the Normal style, the unit of the widths in characters (PD-306); none for the standard font.
        host.__CONSORSOFFICE_SHEET_DEFAULT_FONT__?.set(res.defaultFont, res.defaultColPx, document);
        next.defaultFont = host.__CONSORSOFFICE_SHEET_DEFAULT_FONT__?.get() ?? null;
        host.__CONSORSOFFICE_SHEET_CALC_OPTIONS__?.set(res.calcOptions, document);
        next.calcOptions = host.__CONSORSOFFICE_SHEET_CALC_OPTIONS__?.get() ?? null; host.__CONSORSOFFICE_OFFICE_PROPS__?.setSheet(res.properties); next.workbookProps = host.__CONSORSOFFICE_OFFICE_PROPS__?.getSheet() ?? null;
        host.__CONSORSOFFICE_SHEET_WATCH_INSTANCE__?.hydrate?.(res.watchList, order);
        host.__CONSORSOFFICE_OFFICE_OPTIONS__?.hydrateWorkbookCustomLists?.(res.customLists);
        // The displays the page cached belong to the previous workbook's date system.
        host.__CONSORSOFFICE_SHEET_NUMFMT_DISPLAY__?.clear?.();
        host.__CONSORSOFFICE_SHEET_TABLE_STYLE__?.setTheme(res.workbookTheme ?? null);
        host.__CONSORSOFFICE_SHEET_TABLE_STYLE__?.setCustomStyles({});
        next.workbookTheme = host.__CONSORSOFFICE_SHEET_TABLE_STYLE__?.getTheme() ?? null;
        next.date1904 = host.__CONSORSOFFICE_SHEET_UTILS__.getDate1904();
        next.customTableStyles = {};
        const evaluated = await computeEvaluatedSheetStore(store, first, null);
        next.sheets = evaluated.sheets;
        next.sheetRowCounts = rowCounts;
        next.sheetColumnWidths = columnWidths;
        next.activeSheetName = first;
        const active = host.__CONSORSOFFICE_SHEET_VIEW_STATE__.get(first)?.active;
        next.activeSheetCellRef = active ? host.__CONSORSOFFICE_SHEET_GRID_UTILS__.refOf(active[0], active[1]) : "A1";
        if (typeof replaceColumnWidths === "function") replaceColumnWidths(columnWidths);
      } else if (mod === "SLIDE") {
        host.__CONSORSOFFICE_SLIDE_CLIPBOARD__?.clearClipboard?.();
        next.slides = host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__.hydrateDecodedDeck(res, createEmptySlideStyleFields);
        next.activeSlideIndex = 0;
      } else if (mod === "BASE" || mod === "BOARD") {
        // A package whose model is not valid is refused whole, before any state is replaced.
        await host.__CONSORSOFFICE_BASE_BOARD_HOST__?.ensureLoaded?.();
        const decoded = host.__CONSORSOFFICE_BASE_BOARD_HOST__.decodePackage(res);
        Object.assign(next, decoded.fields);
        res.itemCount = decoded.itemCount;
      } else if (mod === "PDF") {
        applyPdf(next, res, name);
      } else {
        throw new Error("지원하지 않는 모듈입니다: " + mod);
      }
      next.activeModule = mod;
      next.tabTitles = { ...next.tabTitles, [mod]: name };
    }

    // A file replaces the whole workbook: the sample formula result goes away.
    function clearSheetEvalResult() {
      const result = document.getElementById("sheet-eval-result");
      if (result) result.textContent = "";
    }

    const ITEM_UNIT_BY_KIND = new Map([
      ["workbook", "개 시트"],
      ["slides", "개 슬라이드"],
      ["base", "개 테이블"],
      ["board", "개 요소"],
    ]);
    const DEFAULT_ITEM_UNIT = "개 블록";

    function describe(res, name) {
      const label = MODULE_LABELS[res.module] || res.module;
      const notes = Array.isArray(res.warnings) && res.warnings.length > 0 ? " · 참고: " + res.warnings.join(" ") : "";
      return "열기 완료: " + name + " (" + String(res.format).toUpperCase() + ", " + label + " 모듈 · " + res.itemCount +
        (ITEM_UNIT_BY_KIND.get(res.kind) ?? DEFAULT_ITEM_UNIT) + ")" + notes;
    }

    function fail(message) {
      setFeedback("파일 열기 실패: " + message);
      return { ok: false, error: message };
    }

    // The one entry point: file picker, drag and drop, and the desktop shell all call this.
    // HWP family files go to the embedded editor (hwp-session.js) unless `textOnly` forces the decode path.
    async function openDocumentFromBytes(fileName, bytes, options) {
      host.__CONSORSOFFICE_DOC_READING_MODE__?.close?.(true);
      const name = baseName(fileName);
      const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
      const hwpSession = options?.textOnly ? null : deps.getHwpSession?.();
      if (hwpSession && HWP_EXTENSIONS.has(extensionOf(name))) {
        const opened = await hwpSession.openFromBytes(name, data, {
          path: typeof options?.path === "string" && options.path ? options.path : undefined,
          textFallback: () => openDocumentFromBytes(name, data, { textOnly: true }),
        });
        // The embedded editor now holds this document, which the converter offers as its source.
        if (opened?.ok && opened.module === "HWP") {
          if (data.length <= MAX_FILE_BYTES) {
            recordLastOpenedSource("HWP", extensionOf(name) || "hwpx", name, host.__CONSORSOFFICE_SHEET_UTILS__.bytesToBase64(data, btoaFn));
          }
          selectConverterFormat(name);
          deps.onOpenedClean?.();
        }
        return opened;
      }
      const invalid = validateFile(name, data.length);
      if (invalid) return fail(invalid + (name ? " (" + name + ")" : ""));
      const convBox = document.getElementById("conv-result-box");
      const convText = convBox ? convBox.textContent : "";
      let res, usedOpenPassword = "", openedSourceBase64 = "";
      try {
        const rawB64 = typeof options?.sourceBase64 === "string" ? options.sourceBase64 : "";
        const sourceBase64 = rawB64 && Math.abs(Math.floor((rawB64.length * 3) / 4) - data.length) <= 4 ? rawB64 : host.__CONSORSOFFICE_SHEET_UTILS__.bytesToBase64(data, btoaFn);
        openedSourceBase64 = sourceBase64;
        const baseReq = { action: "decode", fileName: name, sourceBase64, ...GRID_LIMITS };
        const pwdApi = host.__CONSORSOFFICE_OFFICE_PASSWORD__;
        const dec = pwdApi?.decodeWithPassword ? await pwdApi.decodeWithPassword(document, invokeIpc, baseReq, options) : { res: await invokeIpc("convert_document_format", JSON.stringify(baseReq)), usedPassword: "" };
        res = dec.res;
        usedOpenPassword = dec.usedPassword || "";
      } catch (err) {
        if (convBox) convBox.textContent = convText;
        return fail(name + " — " + (err?.message || String(err)));
      }
      if (res?.status === "CANCELLED") { setFeedback("파일 열기를 취소했습니다 (" + name + ")"); return { ok: false, cancelled: true }; }
      if (res?.status !== "OK" || !MODULE_LABELS[res.module]) return fail(name + " — 응답을 처리하지 못했습니다. 다시 시도해 주세요.");
      setFeedback("파일 여는 중: " + name);
      const outcome = await enqueueOp(async () => {
        await commitPendingSheetCell(true);
        const pre = captureWorkspaceSnapshot(false);
        if (isModuleEdited(pre, res.module) && (await confirmFn("replace-unsaved-module")) !== true) return { cancelled: true };
        const next = structuredClone(pre);
        await applyDecoded(next, res, name);
        pushRawUndoSnapshot(pre);
        await restoreWorkspaceSnapshot(next, null);
        if (res.module === "SHEET") { clearSheetEvalResult(); deps.restoreSheetView?.(); }
        else host.__CONSORSOFFICE_SHEET_TAB_STRIP__?.clearGroup?.();
        baselines[res.module] = fingerprint(captureWorkspaceSnapshot(false), res.module);
        return { ok: true };
      }).catch((err) => ({ error: err?.message || String(err) }));
      if (outcome.cancelled) { setFeedback("파일 열기를 취소했습니다 (" + name + ")"); return { ok: false, cancelled: true }; }
      if (outcome.error) return fail(name + " — " + outcome.error);
      if (res.module === "SHEET") {
        try {
          await host.__CONSORSOFFICE_SHEET_PIVOT__?.refreshOnOpenPivots?.();
        } catch {
          // A saved pivot whose source cannot refresh stays as stored; opening the workbook still succeeds.
        }
      }
      if (usedOpenPassword && res.encrypted) host.__CONSORSOFFICE_OFFICE_PASSWORD__?.setForModule?.(res.module, usedOpenPassword);
      else host.__CONSORSOFFICE_OFFICE_PASSWORD__?.clearForModule?.(res.module);
      if (openedSourceBase64) {
        const openedFmt = String(res.format || extensionOf(name) || "").toLowerCase();
        const sourceKey = openedFmt === "pages" ? "PAGES" : res.module;
        recordLastOpenedSource(sourceKey, openedFmt, name, openedSourceBase64);
      }
      await deps.onOpenedClean?.();
      // A PDF is also handed to the shell, so that the studio edits its objects (PD-170).
      const pdfEditOpts = res.decryptedPdfBase64 ? { ...(options || {}), decryptedPdfBase64: res.decryptedPdfBase64 } : options;
      const pdfNote = res.module === "PDF" && deps.pdfEdit ? await deps.pdfEdit.open(name, data, pdfEditOpts) : "";
      setFeedback(describe(res, name) + pdfNote);
      return { ok: true, module: res.module, format: res.format, isTemplate: res.isTemplate === true, warnings: res.warnings || [], title: name };
    }

    async function readFileBytes(file, hwpRoute) {
      const invalid = validateFile(baseName(file?.name), Number(file?.size ?? 0), hwpRoute);
      if (invalid) return { error: invalid };
      try {
        return { bytes: new Uint8Array(await file.arrayBuffer()) };
      } catch (err) {
        return { error: "파일을 읽지 못했습니다: " + (err?.message || String(err)) };
      }
    }

    async function openFile(file) {
      const name = baseName(file?.name);
      const read = await readFileBytes(file, hasHwpRoute());
      if (read.error) return fail(read.error + (name ? " (" + name + ")" : ""));
      return openDocumentFromBytes(name, read.bytes);
    }

    // ---- converter source file ----------------------------------------------------------

    function renderConverterSource() {
      const label = document.getElementById("conv-source-name");
      const clearBtn = document.getElementById("btn-conv-clear-source");
      if (label) label.textContent = converterSource ? converterSource.name + " (" + converterSource.bytes.length + "B)" : "선택된 파일 없음";
      if (clearBtn) clearBtn.hidden = !converterSource;
    }

    function selectConverterFormat(name) {
      const srcSel = document.getElementById("conv-src-fmt");
      const option = converterFormatOption(name);
      if (srcSel && option && srcSel.querySelector('option[value="' + option + '"]')) srcSel.value = option;
    }

    async function setConverterSource(file) {
      const box = document.getElementById("conv-result-box");
      const name = baseName(file?.name);
      const read = await readFileBytes(file, "converter");
      if (read.error) {
        if (box) box.textContent = "원본 파일을 사용할 수 없습니다: " + read.error + (name ? " (" + name + ")" : "");
        return false;
      }
      converterSource = { name, bytes: read.bytes };
      selectConverterFormat(name);
      renderConverterSource();
      if (box) box.textContent = "원본 파일 선택됨: " + name;
      return true;
    }

    function clearConverterSource() {
      converterSource = null;
      renderConverterSource();
    }

    // Fields merged into the convert request, or null when the editor content is converted.
    function getConverterSource() {
      if (!converterSource) return null;
      const stem = converterSource.name.replace(/\.[A-Za-z0-9]+$/, "") || "변환_문서";
      return {
        baseName: stem,
        size: converterSource.bytes.length,
        fields: { fileName: converterSource.name, sourceBase64: host.__CONSORSOFFICE_SHEET_UTILS__.bytesToBase64(converterSource.bytes, btoaFn) },
      };
    }

    // ---- DOM wiring ---------------------------------------------------------------------

    function closeMenus() {
      host.__CONSORSOFFICE_CLOSE_MENUS__(document);
    }

    // In a managed window (PD-088) opening a file means a new window: `onOpenRequest` handles the
    // menu/shortcut entry and `routeFile` the picker/drop entry; both fall through to in-place open.
    function openFilePicker() {
      if (deps.onOpenRequest?.()) return;
      const input = document.getElementById("file-open-input");
      if (!input) return setFeedback("파일 열기 입력을 찾을 수 없습니다");
      input.click();
    }

    function bindUi() {
      const input = document.getElementById("file-open-input");
      input?.addEventListener("change", () => {
        const file = input.files?.[0];
        input.value = "";
        if (file && !deps.routeFile?.(file)) void openFile(file);
      });
      document.querySelectorAll("[data-file-open]").forEach((el) => {
        el.addEventListener("click", (ev) => {
          ev.stopPropagation?.();
          closeMenus();
          openFilePicker();
        });
      });
      const convInput = document.getElementById("conv-source-file");
      document.getElementById("btn-conv-pick-source")?.addEventListener("click", () => {
        convInput?.click?.();
      });
      convInput?.addEventListener("change", () => {
        const file = convInput.files?.[0];
        convInput.value = "";
        if (file) void setConverterSource(file);
      });
      document.getElementById("btn-conv-clear-source")?.addEventListener("click", clearConverterSource);
      renderConverterSource();

      // The browser's own drop behaviour (opening or downloading the file) is off for the whole
      // document; only the editing area accepts a file and shows the drop outline. Reference implementation (MIT, Copyright (c) 2025-2026 Edward Kim; see THIRD_PARTY_NOTICES.md),
      // `apps/studio-host/src/main.ts`: the same document-wide guard and editing-area drop target.
      document.addEventListener("dragover", (ev) => ev.preventDefault());
      document.addEventListener("drop", (ev) => ev.preventDefault());
      const dropArea = document.querySelector(".canvas-stage");
      dropArea?.addEventListener("dragover", (ev) => {
        if (!hasFiles(ev)) return;
        ev.preventDefault();
        dropArea.classList.add("eo-drop-active");
      });
      dropArea?.addEventListener("dragleave", () => dropArea.classList.remove("eo-drop-active"));
      dropArea?.addEventListener("drop", (ev) => {
        if (!hasFiles(ev)) return;
        ev.preventDefault();
        dropArea.classList.remove("eo-drop-active");
        const files = Array.from(ev.dataTransfer.files || []);
        if (files.length === 0) return;
        if (getActiveModule() !== "CONV" && deps.routeFile?.(files[0])) return;
        const pending = getActiveModule() === "CONV" ? setConverterSource(files[0]) : openFile(files[0]);
        void pending.then((result) => {
          const accepted = typeof result === "boolean" ? result : result?.ok === true;
          if (files.length > 1 && accepted) {
            setFeedback(feedbackEl()?.textContent + " · 여러 파일 중 첫 번째 파일만 열었습니다 (" + files.length + "개 선택됨)");
          }
        });
      });
    }

    // Window namespace entry point for the desktop shell (OS file associations).
    host.__CONSORSOFFICE_WORKSPACE_API__ = Object.assign(host.__CONSORSOFFICE_WORKSPACE_API__ || {}, {
      openDocumentFromBytes,
    });

    return {
      openDocumentFromBytes, openFile, openFilePicker, bindUi, captureBaselines, markModuleSaved,
      getConverterSource, setConverterSource, clearConverterSource, converterSourceProblem,
      getLastOpenedSource,
    };
  }

  const EXT_TO_FORMAT = Object.freeze({
    docx: "docx", dotx: "docx", doc: "docx", odt: "odt", rtf: "rtf", md: "md", markdown: "md", txt: "txt",
    hwpx: "hwpx", hwp: "hwp", hwt: "hwp", hwtx: "hwpx",
    xlsx: "xlsx", xls: "xls", ods: "ods", csv: "csv", tsv: "tsv",
    pptx: "pptx", ppsx: "ppsx", ppt: "pptx", odp: "odp", pdf: "pdf", pages: "pages", template: "pages",
  });

  function inferFormatFromFileName(fileName) {
    const raw = String(fileName || "").trim();
    const dot = raw.lastIndexOf(".");
    return dot >= 0 && dot < raw.length - 1 ? EXT_TO_FORMAT[raw.slice(dot + 1).toLowerCase()] || "" : "";
  }
  host.__CONSORSOFFICE_INFER_FORMAT__ = inferFormatFromFileName;

  host.__CONSORSOFFICE_CREATE_FILE_OPEN__ = createFileOpen;
  host.__CONSORSOFFICE_FILE_OPEN_UTILS__ = {
    MAX_FILE_BYTES, MAX_FILE_LABEL, MAX_HWP_BYTES, MAX_HWP_LABEL, SUPPORTED_EXTENSIONS, PACKAGE_EXTENSIONS, GRID_LIMITS, buildEditorNodes, buildSheetStore,
    converterSourceProblem, converterFormatOption,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
