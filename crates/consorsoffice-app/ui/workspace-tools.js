(function (host) {
  "use strict";

  const { restoreDomChildren } = host.__CONSORSOFFICE_SHEET_UTILS__;
  const savePayload = host.__CONSORSOFFICE_SAVE_PAYLOAD__;
  const desktopBridge = host.__CONSORSOFFICE_DESKTOP_BRIDGE__;

  function describeConversionSpec(res) {
    const limited = res?.compatibility === "limited" ? " · 호환성 제한: " + (res.compatibilityWarning || "") : "";
    const notes = Array.isArray(res?.warnings) && res.warnings.length > 0 ? " · 참고: " + res.warnings.join(" ") : "";
    return (res?.specification || "") + limited + notes;
  }

  // Distributed / divided paragraphs have no counterpart in the document model and are written as justified.
  function describeApproximatedAlign(doc, mod) {
    if (mod !== "DOC" && mod !== "HWP") return "";
    const count = doc.querySelectorAll("#doc-editor [data-eo-align]").length;
    if (count <= 0) return "";
    return mod === "HWP"
      ? " · 배분·나눔 정렬 " + count + "개 문단은 양쪽 정렬로 저장"
      : " · 균등 분할·나눔 정렬 " + count + "개 문단은 양쪽 맞춤으로 저장";
  }

  // The PDF Studio's highlight annotation as the card badge shows it: "형광펜: '문구'".
  function describePdfHighlight(text, kind) {
    return (kind === "underline" ? "밑줄" : "형광펜") + ": '" + text + "'";
  }

  function describeDeliveryFailure(delivery, prefix) {
    if (delivery?.ok) return "";
    if (delivery?.cancelled) return prefix + "저장 취소: 저장 위치를 선택하지 않았습니다";
    if (delivery?.error) return prefix + "파일 저장 실패: " + delivery.error;
    return prefix + "다운로드 실패: 변환 결과 파일을 받지 못했습니다";
  }

  function buildSmartSummaryText(res) {
    const lines = Array.isArray(res.summaryLines) ? res.summaryLines : [];
    const actions = Array.isArray(res.actionItems) ? res.actionItems : [];
    const suggestions = Array.isArray(res.styleSuggestions) ? res.styleSuggestions : [];
    const summaryText = lines.length > 0 ? lines.join(" / ") : "핵심 문장 요약 완료";
    const actionSuffix = actions.length > 0 ? " · 조치: " + actions.join(", ") : "";
    const styleSuffix = suggestions.length > 0 ? " · 교정: " + suggestions.join(" / ") : "";
    return "요약: " + summaryText + actionSuffix + styleSuffix;
  }

  function createWorkspaceTools(deps, panelHooks) {
    const {
      document,
      URL,
      invokeIpc,
      docTabStore,
      sheetDataStore,
      slideDeckState,
      extractEditableDocumentText,
      sheetController,
      getActiveModule,
      getHwpHost,
      getHwpSession,
      getActiveSheetName,
      enqueueWorkspaceHistoryOp,
      captureWorkspaceSnapshot,
      commitDeferredUndoSnapshot,
      runStudioClipboardCommand,
      insertTextAtSelection,
      getDocRuns,
      getDocTable,
      getWindowBridge,
      getFileOpen,
      getPdfRotationDeg,
    } = deps;

    const {
      saveActiveDocTabState,
      ensureDefaultDocTabStore,
      getFocusedDocBlock,
      syncActiveSlideDomStylesToDeck,
    } = panelHooks;

    const SCOPE_BY_FORMAT = Object.freeze({
      xlsx: "SHEET", xls: "SHEET", ods: "SHEET", csv: "SHEET", tsv: "SHEET", sheet: "SHEET",
      pptx: "SLIDE", ppsx: "SLIDE", ppt: "SLIDE", odp: "SLIDE", slide: "SLIDE",
      base: "BASE", board: "BOARD",
      pdf: "PDF",
      hwp: "HWP", hwt: "HWP", hwpx: "HWP", hwtx: "HWP",
    });

    function resolveSourceScopeKind(sourceFormatOrModule) {
      const token = String(sourceFormatOrModule || getActiveModule() || "DOC").trim().toLowerCase();
      return SCOPE_BY_FORMAT[token] || "DOC";
    }

    // The `workbookProtect`, `workbookTheme`, `date1904` and `defaultFont` fields of a sheet save (PD-216, PD-242, PD-306).
    function workbookProtectField() {
      const protect = host.__CONSORSOFFICE_SHEET_PROTECT__.getWorkbook();
      const theme = host.__CONSORSOFFICE_SHEET_TABLE_STYLE__?.getTheme();
      return {
        ...(protect ? { workbookProtect: protect } : {}),
        ...(theme ? { workbookTheme: theme } : {}),
        ...(host.__CONSORSOFFICE_SHEET_UTILS__.getDate1904() ? { date1904: true } : {}),
        ...host.__CONSORSOFFICE_SHEET_DEFAULT_FONT__?.field(),
        ...host.__CONSORSOFFICE_SHEET_CALC_OPTIONS__?.saveField(),
        ...host.__CONSORSOFFICE_OFFICE_PROPS__?.sheetSaveField(),
        ...host.__CONSORSOFFICE_SHEET_WATCH_INSTANCE__?.saveField(),
        ...host.__CONSORSOFFICE_OFFICE_OPTIONS__?.workbookCustomListsField?.(),
      };
    }

    // Structured save content (PD-073): `blocks` for DOC/HWP/PDF, every sheet for SHEET, `slides`
    // for SLIDE. Merged into the convert_document_format JSON payload; no line markup.
    function buildConversionContent(sourceFormatOrModule) {
      saveActiveDocTabState();
      ensureDefaultDocTabStore();
      const scope = resolveSourceScopeKind(sourceFormatOrModule);
      if (scope === "DOC" || scope === "HWP") {
        const saved = docTabStore[scope];
        const ls = saved?.layoutStyle || {};
        const tempDiv = document.createElement("div");
        restoreDomChildren(tempDiv, saved?.editorNodes || [], document);
        for (const key of ["eoTrackChanges", "eoDefaults", "eoWordMeta"]) if (ls[key]) tempDiv.dataset[key] = ls[key];
        const options = {
          baseAlign: ls.textAlign,
          baseLineHeight: ls.lineHeight,
          firstPageDifferent: ls.eoFirstPage === "true",
          evenOddDifferent: ls.eoEvenOdd === "true",
        };
        const docCols = Number.parseInt(ls.columnCount || "0", 10) || 0;
        return {
          blocks: savePayload.collectDocBlocks(tempDiv, options),
          ...(docCols >= 2 ? { docColumns: docCols } : {}),
          ...savePayload.collectPageFrame(tempDiv, options),
          ...savePayload.collectDocAnnotations(tempDiv),
          ...host.__CONSORSOFFICE_DOC_OPTIONS__?.savePdfField(),
          ...host.__CONSORSOFFICE_DOC_PAGE_SETUP_CORE__.payloadOf(ls.eoPage, ls.eoWordMeta),
        };
      }
      if (scope === "SHEET") {
        sheetDataStore[getActiveSheetName()] = sheetController.snapshotDomSheetCells();
        sheetController.captureView();
        const keys = host.__CONSORSOFFICE_SHEET_TAB_STRIP__.reconcile(Object.keys(sheetDataStore));
        return { sheets: savePayload.buildSheetsPayload(keys, sheetDataStore, sheetController.getColumnWidths(), sheetController.getSheetRules(), host.__CONSORSOFFICE_SHEET_LAYOUT__.getAll()), names: host.__CONSORSOFFICE_SHEET_NAMES__.getAll(), ...host.__CONSORSOFFICE_SHEET_CELL_STYLE_LIST__?.payloadField(), ...workbookProtectField() };
      }
      if (scope === "SLIDE") {
        if (getActiveModule() === "SLIDE" && typeof syncActiveSlideDomStylesToDeck === "function") {
          syncActiveSlideDomStylesToDeck();
        }
        return host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__.serializeDeckPayload(slideDeckState, document, extractEditableDocumentText);
      }
      if (scope === "BASE" || scope === "BOARD") {
        return host.__CONSORSOFFICE_BASE_BOARD_HOST__.buildConversionContent(scope, resolveSaveFileBase(scope));
      }
      const lines = [];
      document.querySelectorAll("#pdf-page-card h3, #pdf-page-card p:not(#pdf-form-status)").forEach((el) => {
        lines.push(el.textContent || "");
      });
      const valOf = (id) => (document.getElementById(id)?.value || "").trim();
      const wmLayerVal = (document.getElementById("pdf-watermark-layer")?.textContent || "").trim();
      const stampVal = (document.getElementById("pdf-stamp-badge")?.textContent || "").trim();
      if (valOf("pdf-form-applicant")) lines.push("신청인: " + valOf("pdf-form-applicant"));
      if (valOf("pdf-form-dept")) lines.push("부서: " + valOf("pdf-form-dept"));
      document.querySelectorAll("#pdf-form-extracted input[data-pdf-form-field]").forEach((input) => {
        const value = (input.value || "").trim();
        if (value) lines.push((input.dataset.pdfFormField || "") + ": " + value);
      });
      // Page settings travel as fields (a PDF target writes them as page rotation, watermark and stamp).
      const pdf = { rotationDegrees: getPdfRotationDeg?.() ?? 0 };
      const watermark = valOf("pdf-watermark-input") || wmLayerVal;
      if (watermark) pdf.watermark = watermark;
      if (stampVal) pdf.stamp = stampVal;
      const highlightText = valOf("pdf-highlight-input");
      if (highlightText) {
        pdf.highlight = {
          text: highlightText,
          kind: valOf("pdf-highlight-kind") || "highlight",
          color: valOf("pdf-highlight-color") || "#FFFF00",
        };
      }
      return { blocks: savePayload.plainParagraphBlocks(lines), pdf };
    }

    // The one place the converter decides its input (conversion, Ctrl+S in the converter, security audit):
    // the chosen source file, else the open HWP document (exported by the editor), else the editor content.
    // `srcFormat` is the converter's source selection; `domFormat` the format the editor content is read as.
    // Resolves { srcFormat, title, content } (`title` is null for editor content) or { problem }.
    async function resolveConverterInput(srcFormat, domFormat = srcFormat) {
      const fileOpen = getFileOpen?.();
      const source = fileOpen?.getConverterSource() || (await getHwpSession?.()?.getConverterSource(srcFormat));
      if (!source) return { srcFormat: domFormat, title: null, content: buildConversionContent(domFormat) };
      const problem = fileOpen?.converterSourceProblem(source.size) || "";
      if (problem) return { problem };
      return { srcFormat: source.format || srcFormat, title: source.baseName, content: source.fields };
    }

    // Download file name from the module's document tab title (PD-073).
    function resolveSaveFileBase(mod) {
      const name = getWindowBridge?.()?.getDocumentName(mod);
      return savePayload.sanitizeFileBaseName(name, "ConsorsOffice_" + mod + "_문서");
    }

    // A saved document takes the name of the file it was saved as (converter output does not).
    function noteSavedName(name) {
      if (getActiveModule() !== "CONV" && name) getWindowBridge?.()?.setDocumentName(name);
    }

    const DOWNLOAD_URL_LIFETIME_MS = 60000;

    function triggerBase64Download(base64Data, baseFilename, ext) {
      if (!base64Data) return false;
      try {
        const bytes = host.__CONSORSOFFICE_SHEET_UTILS__.base64ToBytes(base64Data);
        const blob = new Blob([bytes], { type: "application/octet-stream" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = baseFilename + "." + ext.toLowerCase();
        document.body.appendChild(a);
        a.click();
        host.setTimeout(() => {
          a.remove();
          URL.revokeObjectURL(url);
        }, DOWNLOAD_URL_LIFETIME_MS);
        return true;
      } catch {
        return false;
      }
    }

    // "Save" (not "save as" or an export) writes back to the opened file when the shell knows it.
    const deliverInPlace = (base64Data, baseFilename, ext, extra) =>
      deliverSavedFile(base64Data, baseFilename, ext, { ...extra, inPlace: true });

    // Hands saved bytes to the user: the native save dialog inside the desktop shell (WebView2
    // downloads can be silent), the Blob download in the `--serve` browser preview. Never throws;
    // resolves { ok, cancelled, path, error }.
    async function deliverSavedFile(base64Data, baseFilename, ext, options) {
      const fileName = baseFilename + "." + String(ext).toLowerCase();
      if (!base64Data) return { ok: false, cancelled: false, name: "", error: "" };
      if (desktopBridge?.isAvailable()) {
        try {
          const res = await desktopBridge.saveFile(base64Data, fileName, options);
          if (res.status === "cancelled") return { ok: false, cancelled: true, name: "", error: "" };
          const path = typeof res.path === "string" && res.path ? res.path : undefined;
          if (res.status === "conflict_saved") {
            return { ok: true, cancelled: false, conflictSaved: true, name: String(res.name || fileName), path, error: "" };
          }
          return { ok: true, cancelled: false, name: String(res.name || fileName), path, error: "" };
        } catch (err) {
          return { ok: false, cancelled: false, name: "", error: err?.message || String(err) };
        }
      }
      const ok = triggerBase64Download(base64Data, baseFilename, ext);
      return { ok, cancelled: false, name: ok ? fileName : "", error: "" };
    }

    // Embedded HWP editor: HWP 5.0 bytes exported by the editor itself, same delivery as every save.
    // `closing`: the save runs for a window close or quit, where a password document goes to a save-as.
    async function saveEmbeddedHwp(session, closing, saveAs) {
      const fb = document.getElementById("status-command-feedback");
      const inPlace = !saveAs;
      const result = await session.save({
        deliver: inPlace ? deliverInPlace : deliverSavedFile,
        inPlace,
        closing,
        baseName: resolveSaveFileBase("HWP"),
      });
      if (fb) fb.textContent = result.message;
      if (result.ok && !result.conflictSaved) noteSavedName(result.name);
      return result.ok;
    }

    // The PDF studio on the opened file (PD-170): the shell asks where, and writes the edited file.
    async function savePdfEdit(pdfEdit) {
      try {
        const res = await pdfEdit.save();
        if (res.cancelled) {
          setStatusFeedback("문서 저장 취소 (PDF): 저장 위치를 선택하지 않았습니다");
          return false;
        }
        setStatusFeedback("문서 저장 완료 (" + res.name + " · " + res.bytes + "B · " + res.pages + "페이지 · 원본 PDF의 그림·글꼴·배치 보존)" + res.notes);
        noteSavedName(res.name);
        return true;
      } catch (err) {
        setStatusFeedback("문서 저장 실패 (PDF): " + (err?.message || String(err)));
        return false;
      }
    }

    function setStatusFeedback(text) {
      const fb = document.getElementById("status-command-feedback");
      if (fb) fb.textContent = text;
    }

    // The engine judges a conversion or save that drops a password (PD-216): it answers `refused: "passwordLoss"`
    // and writes nothing. The page asks once with the confirmation window and sends the same request again with
    // the yes; `{ cancelled: true }` is the answer to a no.
    async function convertAskingPasswordLoss(request) {
      const res = await invokeIpc("convert_document_format", JSON.stringify(request));
      if (res?.refused !== "passwordLoss") return res;
      if (!(await host.__CONSORSOFFICE_DESKTOP_BRIDGE__.confirm("password-free-save-sheet"))) return { cancelled: true };
      return invokeIpc("convert_document_format", JSON.stringify({ ...request, acceptPasswordLoss: true }));
    }

    async function convertForSave(srcExt, dstExt, title, content) {
      try {
        const openPwd = host.__CONSORSOFFICE_OFFICE_PASSWORD__?.getForModule?.(getActiveModule?.());
        const payload = { sourceFormat: srcExt, targetFormat: dstExt, title, ...content };
        if (openPwd && !payload.openPassword) payload.openPassword = openPwd;
        if (!content?.sourceBase64) payload.forSave = true;
        const res = await convertAskingPasswordLoss(payload);
        if (res?.cancelled) return { res: null, b64: "", failure: "", cancelled: true };
        const b64 = String(res?.convertedBase64 || "");
        return { res, b64, failure: b64 ? "" : "변환 결과가 비어 있습니다" };
      } catch (err) {
        return { res: null, b64: "", failure: err?.message || String(err) };
      }
    }

    const SAVE_EXT_BY_MODULE = { DOC: "docx", HWP: "hwpx", SHEET: "xlsx", SLIDE: "pptx", BASE: "eobase", BOARD: "eoboard", PDF: "pdf" };
    const BIDIRECTIONAL_SAVE_EXTS = {
      DOC: new Set(["docx", "odt", "rtf", "md", "txt", "hwpx"]),
      HWP: new Set(["hwpx"]),
      SHEET: new Set(["xlsx", "xls", "ods", "csv", "tsv"]),
      SLIDE: new Set(["pptx", "ppsx", "odp"]),
      BASE: new Set(["eobase"]),
      BOARD: new Set(["eoboard"]),
    };

    function openedExtensionOf(mod) {
      const name = String(getWindowBridge?.()?.getDocumentName(mod) || "").trim();
      const dot = name.lastIndexOf(".");
      if (dot < 0 || dot === name.length - 1) return "";
      const ext = name.slice(dot + 1).toLowerCase();
      return ext === "markdown" ? "md" : ext;
    }

    function defaultSaveSpecForModule(mod, saveAs) {
      const isPages = mod === "DOC" && document.getElementById("doc-editor")?.dataset?.eoDocFlavor === "pages";
      const officeOpts = host.__CONSORSOFFICE_OFFICE_OPTIONS__;
      const prefExt =
        mod === "DOC" && !isPages
          ? host.__CONSORSOFFICE_DOC_OPTIONS__?.defaultSaveFormat?.()
          : mod === "SHEET"
            ? officeOpts?.sheetDefaultSaveFormat?.()
            : mod === "SLIDE"
              ? officeOpts?.slideDefaultSaveFormat?.()
              : null;
      const fallbackExt = (prefExt && BIDIRECTIONAL_SAVE_EXTS[mod]?.has(prefExt) ? prefExt : null) || SAVE_EXT_BY_MODULE[mod] || "docx";
      if (saveAs || mod === "PDF") return { ext: fallbackExt, inPlace: false };
      const openedExt = openedExtensionOf(mod);
      // No file name: the document came from no file (or its open failed). Save asks where to write;
      // a window that saved once carries the file's name, so its next Save goes back to that file.
      if (!openedExt) return { ext: fallbackExt, inPlace: false };
      if (BIDIRECTIONAL_SAVE_EXTS[mod]?.has(openedExt)) return { ext: openedExt, inPlace: true };
      return { ext: fallbackExt, inPlace: false };
    }

    // BASE and BOARD save their own edit package (.eobase / .eoboard); XLSX, CSV and PDF are exports and leave the saved state alone.
    async function saveEditPackage(mod, spec) {
      const deliver = spec.inPlace ? deliverInPlace : deliverSavedFile;
      const label = spec.ext.toUpperCase();
      const saved = await host.__CONSORSOFFICE_BASE_BOARD_HOST__.savePackage(mod, deliver, resolveSaveFileBase(mod));
      if (saved.cancelled) {
        setStatusFeedback("문서 저장 취소 (" + label + "): 저장 위치를 선택하지 않았습니다");
        return false;
      }
      if (!saved.ok) {
        setStatusFeedback("문서 저장 실패 (" + label + "): " + (saved.failure || saved.error || "파일 다운로드를 시작하지 못했습니다"));
        return false;
      }
      if (saved.conflictSaved) {
        setStatusFeedback("외부 변경 충돌 감지 · 미동기화 입력을 별도 복구 문서(" + saved.name + " · " + saved.bytes + "B)로 보관했습니다");
        return true;
      }
      setStatusFeedback("문서 저장 완료 (" + saved.name + " · " + saved.bytes + "B)");
      noteSavedName(saved.name);
      return true;
    }

    // `saveAs` and lossy decode formats always ask where to save (the shell's save dialog), never overwriting the opened file.
    async function runSaveActiveModuleDocument(closing, saveAs) {
      await sheetController.commitPendingFocusedSheetCell(true);
      const curMod = getActiveModule();
      const hwpHost = getHwpHost?.();
      const hwpSession = getHwpSession?.();
      if (curMod === "HWP" && hwpHost?.isEmbedActive() && hwpSession) return saveEmbeddedHwp(hwpSession, closing === true, saveAs);
      if (curMod === "PDF" && deps.getPdfEdit?.()?.isActive()) return savePdfEdit(deps.getPdfEdit());
      const isConv = curMod === "CONV";
      const spec = isConv
        ? { ext: document.getElementById("conv-dst-fmt")?.value || "hwpx", inPlace: false, exportOnly: true }
        : defaultSaveSpecForModule(curMod, saveAs);
      const dstExt = spec.ext || "docx";
      if (curMod === "BASE" || curMod === "BOARD") return saveEditPackage(curMod, spec);
      let srcExt = dstExt;
      let title = resolveSaveFileBase(curMod);
      let content;
      if (isConv) {
        const convSrc = document.getElementById("conv-src-fmt")?.value;
        let input;
        try {
          input = await resolveConverterInput(convSrc, convSrc && convSrc !== "pages" ? convSrc : dstExt);
        } catch (err) {
          input = { problem: err?.message || String(err) };
        }
        if (input.problem) {
          setStatusFeedback("문서 저장 실패 (" + dstExt.toUpperCase() + "): 원본 파일을 사용할 수 없습니다: " + input.problem);
          return false;
        }
        ({ srcFormat: srcExt, content } = input);
        title = input.title ?? title;
      } else {
        content = buildConversionContent(curMod);
      }
      const converted = await convertForSave(srcExt, dstExt, title, content);
      if (converted.cancelled) {
        setStatusFeedback("문서 저장 취소 (" + dstExt.toUpperCase() + "): 암호 없이 저장하지 않았습니다");
        return false;
      }
      let failure = converted.failure;
      const deliver = spec.inPlace
        ? deliverInPlace
        : (b64, base, ext, extra) => deliverSavedFile(b64, base, ext, spec.exportOnly ? { ...extra, inPlace: false, exportOnly: true } : extra);
      const delivery = failure ? null : await deliver(converted.b64, title, dstExt);
      if (delivery?.cancelled) {
        setStatusFeedback("문서 저장 취소 (" + dstExt.toUpperCase() + "): 저장 위치를 선택하지 않았습니다");
        return false;
      }
      if (!failure && !delivery.ok) failure = delivery.error || "파일 다운로드를 시작하지 못했습니다";
      if (failure) {
        setStatusFeedback("문서 저장 실패 (" + dstExt.toUpperCase() + "): " + failure);
        return false;
      }
      const res = converted.res;
      if (delivery.conflictSaved) {
        setStatusFeedback(
          "외부 변경 충돌 감지 · 미동기화 입력을 별도 복구 문서(" + delivery.name + " · " + (res.outputBytes || 0) + "B)로 보관했습니다"
        );
        return true;
      }
      setStatusFeedback(
        "문서 저장 완료 (" + delivery.name + " · " + (res.outputBytes || 0) + "B · " + describeConversionSpec(res) + ")" + describeApproximatedAlign(document, curMod)
      );
      noteSavedName(delivery.name);
      return true;
    }

    function saveActiveModuleDocument(options) {
      // A save (or a cancelled save dialog) is not an edit: a clean document stays clean.
      return enqueueWorkspaceHistoryOp(() => runSaveActiveModuleDocument(options?.closing, options?.saveAs === true), { markEdit: false });
    }

    let chrome = null;

    function isWhitespaceCode(c) {
      if (c <= 0x20) return c === 0x20 || ((c - 9) >>> 0) <= 4;
      return (
        c === 0x00a0 ||
        c === 0x1680 ||
        (c >= 0x2000 && c <= 0x200a) ||
        c === 0x2028 ||
        c === 0x2029 ||
        c === 0x202f ||
        c === 0x205f ||
        c === 0x3000 ||
        c === 0xfeff
      );
    }

    function countTextMetrics(text) {
      const s = String(text || "");
      if (s.length === 0) return { chars: 0, words: 0, lineCount: 1 };
      let chars = 0, words = 0, lineCount = 1, inSpace = true, inNewline = false;
      for (let i = 0; i < s.length; ) {
        const cp = s.codePointAt(i);
        chars += 1;
        i += cp > 0xffff ? 2 : 1;
        const space = isWhitespaceCode(cp);
        if (!space && inSpace) words += 1;
        inSpace = space;
        const nl = cp === 10;
        if (nl && !inNewline) lineCount += 1;
        inNewline = nl;
      }
      return { chars, words, lineCount };
    }

    function renderPageStatus() {
      const pages = deps.getDocPages?.();
      const total = pages ? pages.pageCount() : 1;
      const current = Math.min(total, pages ? pages.currentPage() : 1);
      host.__CONSORSOFFICE_DOC_STATUS_TEXT__.render({ document, module: getActiveModule(), current, total, caretLineCol: chrome?.getCaretLineCol?.(), insertMode: chrome?.getInsertModeLabel?.() || "삽입" });
      const fileEl = document.getElementById("status-doc-filename");
      if (fileEl) {
        const wb = getWindowBridge?.();
        const activeTabTitle = wb?.getDisplayDocumentName?.(getActiveModule()) || wb?.getDocumentName(getActiveModule());
        const unit = getActiveModule() === "HWP" ? "쪽" : "페이지";
        fileEl.textContent = (activeTabTitle || "제목 없음") + " — " + total + unit;
      }
    }

    let smartStatsHooked = false;
    let statsScheduled = false;

    // Typing calls this instead of computing the two document scans on every key: one scheduled pass runs the
    // latest statistics and status update after the burst.
    function scheduleSmartStats() {
      if (statsScheduled) return;
      statsScheduled = true;
      const run = () => {
        statsScheduled = false;
        computeSmartStats();
      };
      if (typeof host.requestAnimationFrame === "function") host.requestAnimationFrame(run);
      else host.setTimeout(run, 0);
    }

    function computeSmartStats() {
      const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
      if (lazy?.isPending?.("smart-dialog", document)) {
        if (!smartStatsHooked) {
          smartStatsHooked = true;
          lazy.onHydrate("smart-dialog", () => computeSmartStats(), document);
        }
        renderPageStatus();
        return;
      }
      const statsEl = document.getElementById("smart-stats");
      if (!statsEl) return;
      const text = extractEditableDocumentText();
      const { chars, words } = countTextMetrics(text);
      const secs = Math.max(1, Math.ceil((words / 220) * 60));
      statsEl.textContent = "문자: " + chars + " · 단어: " + words + " · 읽기 시간: " + secs + "초";
      renderPageStatus();
    }

    function applySmartDiagnoseDom(res, updateFeedback) {
      if (!res) return;
      const statsEl = document.getElementById("smart-stats");
      const summaryEl = document.getElementById("smart-summary-output");
      const fb = document.getElementById("status-command-feedback");
      if (statsEl) {
        statsEl.textContent = `문자: ${res.charCount} · 단어: ${res.wordCount} · 문장: ${res.sentenceCount} · 읽기: ${res.readingTimeSeconds}초 · 요약: ${res.summaryCount}건`;
      }
      if (summaryEl) summaryEl.textContent = buildSmartSummaryText(res);
      if (fb && updateFeedback) {
        fb.textContent = `문장 진단 완료 · 요약 ${res.summaryCount}건 · 실행 항목 ${res.actionItemCount}건 · 교정 제안 ${res.suggestionCount}건`;
      }
    }

    async function runSmartDiagnoseAction() {
      const res = await invokeIpc("run_smart_assistant", extractEditableDocumentText());
      applySmartDiagnoseDom(res, true);
    }

    function resolveModuleContainerExt(targetMod) {
      const effectiveMod = targetMod || getActiveModule();
      const convSrc = document.getElementById("conv-src-fmt")?.value;
      const convExt = convSrc && convSrc !== "pages" ? convSrc : document.getElementById("conv-dst-fmt")?.value || "docx";
      const extMap = { DOC: "docx", HWP: "hwpx", SHEET: "xlsx", SLIDE: "pptx", PDF: "pdf", CONV: convExt };
      return extMap[effectiveMod] || "docx";
    }

    async function runModuleSecurityAudit(targetMod) {
      const effectiveMod = targetMod || getActiveModule();
      const ext = resolveModuleContainerExt(effectiveMod);
      let srcExt = ext;
      let content;
      if (effectiveMod === "CONV") {
        const input = await resolveConverterInput(document.getElementById("conv-src-fmt")?.value, ext);
        if (input.problem) throw new Error("원본 파일을 사용할 수 없습니다: " + input.problem);
        ({ srcFormat: srcExt, content } = input);
      } else {
        content = buildConversionContent(effectiveMod);
      }
      const title = "SecurityAudit_" + effectiveMod;
      // The audit reads the container and keeps nothing: a password it cannot hold is no reason to stop.
      const convRes = await invokeIpc(
        "convert_document_format",
        JSON.stringify({ sourceFormat: srcExt, targetFormat: ext, title, acceptPasswordLoss: true, ...content })
      );
      const containerBase64 = String(convRes?.convertedBase64 || "");
      return await invokeIpc("audit_security", JSON.stringify({ fileName: title + "." + ext, containerBase64 }));
    }

    async function fetchSecurityAuditOutcome(targetMod) {
      try {
        await runModuleSecurityAudit(targetMod);
        return { ok: true, errorMessage: "" };
      } catch (err) {
        return { ok: false, errorMessage: err?.message || String(err), connection: Boolean(err?.connection) };
      }
    }

    function applySecurityAuditDom(outcome) {
      if (!outcome) return;
      const txt = document.getElementById("security-status-text");
      if (!txt) return;
      const curMod = getActiveModule();
      if (outcome.ok) {
        txt.textContent = "문서 보안 검사 완료 (" + curMod + "): SAFE";
      } else if (outcome.connection) {
        txt.textContent = "[요청 거부] " + outcome.errorMessage;
      } else {
        txt.textContent = "문서 보안 검사 완료 (" + curMod + "): REJECTED (" + outcome.errorMessage + ")";
      }
      const fb = document.getElementById("status-command-feedback");
      if (fb) fb.textContent = txt.textContent;
    }

    function runSecurityAuditAction() {
      return enqueueWorkspaceHistoryOp(async () => {
        await sheetController.commitPendingFocusedSheetCell(true);
        const outcome = await fetchSecurityAuditOutcome(getActiveModule());
        applySecurityAuditDom(outcome);
      });
    }

    async function runBenchmarkAction() {
      const res = await invokeIpc("run_engine_benchmark", "5");
      const box =
        document.getElementById("bench-result-box") || document.getElementById("bench-Summary");
      const fb = document.getElementById("status-command-feedback");
      if (res && Array.isArray(res.suites)) {
        const summary = res.suites
          .map(
            (s) =>
              s.suiteId +
              " " +
              s.baselineP50Us +
              "µs, 최적화 " +
              s.optimizedP50Us +
              "µs (" +
              s.speedupFactor +
              "x)"
          )
          .join(" · ");
        const real = (Array.isArray(res.realPaths) ? res.realPaths : [])
          .map((r) => r.caseId + " " + r.elapsedUs + "µs/" + r.outputBytes + "B")
          .join(" · ");
        if (box) {
          const eqLabel = res.allEquivalent ? "결과 일치" : "불일치";
          box.textContent =
            "성능 진단 완료 (" + eqLabel + ") · " + summary + (real ? " · 실제 경로: " + real : "");
        }
        if (fb) {
          fb.textContent = "성능 진단 완료 · " + summary;
        }
      }
    }

    chrome = host.__CONSORSOFFICE_CREATE_WORKSPACE_TOOLS_CHROME__(deps, panelHooks, {
      computeSmartStats,
      renderPageStatus,
      resolveSaveFileBase,
      buildConversionContent,
      convertForSave,
      deliverSavedFile,
      describeConversionSpec,
      describeApproximatedAlign,
      setStatusFeedback,
    });

    const { runPiiScrubAction } = host.__CONSORSOFFICE_CREATE_WORKSPACE_SCRUB__(deps, panelHooks, { resolveSourceScopeKind, computeSmartStats, describePdfHighlight });

    return {
      runPiiScrubAction, resolveSourceScopeKind, buildConversionContent, resolveConverterInput, convertAskingPasswordLoss, resolveSaveFileBase, triggerBase64Download, deliverSavedFile,
      describeDeliveryFailure, describeConversionSpec, describePdfHighlight,
      openToolDialog: chrome.openToolDialog,
      saveActiveModuleDocument,
      computeSmartStats, scheduleSmartStats, renderPageStatus, applySmartDiagnoseDom, runSmartDiagnoseAction, runModuleSecurityAudit,
      fetchSecurityAuditOutcome, applySecurityAuditDom, runSecurityAuditAction, runBenchmarkAction,
      setupStudioChromeControls: chrome.setupStudioChromeControls,
      bindDocOverwriteListener: chrome.bindDocOverwriteListener,
      runStudioCommand: chrome.runStudioCommand,
      openStatsDialog: chrome.openStatsDialog,
      openDocMailMergeDialog: chrome.openDocMailMergeDialog,
      mergeTokensInDom: chrome.mergeTokensInDom,
      openDocShapeDialog: chrome.openDocShapeDialog,
      openDocChartDialog: chrome.openDocChartDialog,
      openDocFnDialog: chrome.openDocFnDialog,
    };
  }

  host.__CONSORSOFFICE_CREATE_WORKSPACE_TOOLS__ = createWorkspaceTools;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
