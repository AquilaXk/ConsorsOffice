(function (host) {
  "use strict";

  // Safe explicit export & format selector dialog (PD-355).
  // Preserves PD-162 / PD-336 overwrite protection: exports always request a new target
  // (`inPlace: false, exportOnly: true`) and never replace the opened `.pages` package or editable source.

  const EXPORT_SPECS = Object.freeze({
    DOC: [
      { ext: "docx", label: "DOCX 문서 (.docx)" },
      { ext: "odt", label: "ODF 텍스트 (.odt)" },
      { ext: "rtf", label: "RTF 문서 (.rtf)" },
      { ext: "pages", label: "Pages 문서 (.pages)" },
      { ext: "md", label: "Markdown (.md)" },
      { ext: "txt", label: "TXT 텍스트 (.txt)" },
      { ext: "pdf", label: "PDF 문서 (.pdf)" },
    ],
    SHEET: [
      { ext: "xlsx", label: "XLSX 통합 문서 (.xlsx)" },
      { ext: "ods", label: "ODF 스프레드시트 (.ods)" },
      { ext: "csv", label: "CSV (쉼표로 구분) (.csv)" },
      { ext: "tsv", label: "TSV (탭으로 구분) (.tsv)" },
      { ext: "pdf", label: "PDF 문서 (.pdf)" },
    ],
    SLIDE: [
      { ext: "pptx", label: "PPTX 프레젠테이션 (.pptx)" },
      { ext: "odp", label: "ODF 프레젠테이션 (.odp)" },
      { ext: "pdf", label: "PDF 문서 (.pdf)" },
    ],
    BASE: [
      { ext: "eobase", label: "데이터베이스 패키지 (.eobase)" },
      { ext: "xlsx", label: "XLSX 통합 문서 (.xlsx)" },
      { ext: "csv", label: "CSV (쉼표로 구분) (.csv)" },
      { ext: "tsv", label: "TSV (탭으로 구분) (.tsv)" },
    ],
    BOARD: [
      { ext: "eoboard", label: "보드 패키지 (.eoboard)" },
      { ext: "pdf", label: "PDF 문서 (.pdf)" },
    ],
    PDF: [
      { ext: "pdf", label: "PDF 문서 (.pdf)" },
      { ext: "docx", label: "DOCX 문서 (.docx)" },
      { ext: "txt", label: "TXT 텍스트 (.txt)" },
    ],
    HWP: [
      { ext: "hwpx", label: "HWPX 표준 문서 (.hwpx)" },
      { ext: "hwp", label: "HWP 문서 (.hwp)" },
      { ext: "pdf", label: "PDF 문서 (.pdf)" },
    ],
  });

  const KNOWN_EXT_RE = /\.(?:docx|dotx|doc|odt|rtf|pages|template|md|markdown|txt|xlsx|xls|ods|csv|tsv|pptx|ppsx|ppt|odp|pdf|eobase|eoboard|hwpx|hwtx|hwt|hwp)$/i;
  const WINDOWS_RESERVED_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;

  const TEMPLATE_EXTS = new Set(["dotx", "template"]);

  function formatsForModule(mod) {
    return EXPORT_SPECS[mod] || EXPORT_SPECS.DOC;
  }

  function sanitizeBaseName(raw, fallback) {
    const safeFallback =
      String(fallback || "ConsorsOffice_문서")
        .replaceAll(/[\u0000-\u001f\u007f-\u009f]/g, "")
        .trim() || "ConsorsOffice_문서";
    let base = String(raw || "")
      .replaceAll(/[\u0000-\u001f\u007f-\u009f]/g, "")
      .split(/[/\\]/)
      .pop()
      .trim();
    base = base.replace(KNOWN_EXT_RE, "").trim();
    const shared = host.__CONSORSOFFICE_SAVE_PAYLOAD__?.sanitizeFileBaseName;
    if (typeof shared === "function") {
      if (!base || base === "." || base === "..") return safeFallback;
      return shared(base, safeFallback);
    }
    base = base
      .replaceAll(/[<>:"/\\|?*]/g, "_")
      .replaceAll(/\s+/g, " ")
      .replace(/^[\s.]+/, "")
      .replace(/(?<![\s.])[\s.]+$/, "");
    if (Array.from(base).length > 120) {
      base = Array.from(base).slice(0, 120).join("").replace(/(?<![\s.])[\s.]+$/, "");
    }
    if (!base || base === "." || base === "..") return safeFallback;
    if (WINDOWS_RESERVED_RE.test(base.split(".")[0] || "")) base = "_" + base;
    return base || safeFallback;
  }

  function createExportDialogController(runtime) {
    const {
      document,
      getActiveModule,
      getPdfEdit,
      getHwpHost,
      getHwpSession,
      enqueueWorkspaceHistoryOp,
      resolveSaveFileBase,
      buildConversionContent,
      convertForSave,
      deliverSavedFile,
      describeConversionSpec,
      describeApproximatedAlign,
      setStatusFeedback,
      commitPendingSheetCell,
      closeMenus,
    } = runtime;

    function sourceFormatFor(mod) {
      if (mod === "SHEET" || mod === "BASE") return "xlsx";
      if (mod === "SLIDE" || mod === "BOARD") return "pptx";
      if (mod === "PDF") return "pdf";
      return "docx";
    }

    function hasLoadedPdfContent() {
      const pane = document.getElementById("pane-pdf");
      if (pane?.dataset?.empty === "true") return false;
      const card = document.getElementById("pdf-page-card");
      if (!card || card.hidden) return false;
      return Array.from(card.querySelectorAll("h3, p:not(#pdf-form-status)")).some(
        (el) => Boolean((el.textContent || "").trim())
      );
    }

    async function runExportFormat(targetExt, customBaseName) {
      await commitPendingSheetCell?.();
      const curMod = getActiveModule();
      if (curMod === "START" || curMod === "CONV") {
        const msg = "현재 창에서는 내보내기를 지원하지 않습니다.";
        setStatusFeedback(msg);
        return { ok: false, error: msg };
      }
      const ext = String(targetExt || "").trim().toLowerCase();
      // 템플릿으로 별도 저장 (`pages-templates.js`) saves `.template` (and `.dotx`); the list of the export dialog does not have them.
      const isTemplateSave = curMod === "DOC" && TEMPLATE_EXTS.has(ext);
      if (!isTemplateSave && !formatsForModule(curMod).some((item) => item.ext === ext)) {
        const msg = "현재 창(" + curMod + ")에서는 ." + ext + " 내보내기를 지원하지 않습니다.";
        setStatusFeedback(msg);
        return { ok: false, error: msg };
      }

      if (curMod === "PDF" && !hasLoadedPdfContent()) {
        const msg = "내보낼 PDF 문서가 없습니다.";
        setStatusFeedback(msg);
        return { ok: false, error: msg };
      }

      if (curMod === "BOARD" && ext === "pdf") {
        const nodes = host.__CONSORSOFFICE_BASE_BOARD_HOST__?.getBoardStudio?.()?.getState?.()?.nodes;
        if (Array.isArray(nodes) && nodes.length === 0) {
          const msg = "PDF로 내보낼 보드 요소가 없습니다.";
          setStatusFeedback(msg);
          return { ok: false, error: msg };
        }
      }

      if (curMod === "HWP" && getHwpHost?.()?.isEmbedActive() && getHwpSession?.()) {
        if (ext === "pdf") {
          const res = await getHwpSession().exportPdf();
          if (res?.status === "saved") return { ok: true, name: res.name };
          if (res?.status === "cancelled") return { ok: false, cancelled: true };
          return { ok: false, error: "PDF 내보내기에 실패했습니다." };
        }
        const res = await getHwpSession().saveAs(ext);
        if (res?.ok) return { ok: true, name: res.name };
        if (res?.cancelled) return { ok: false, cancelled: true };
        return { ok: false, error: res?.message || "HWP 문서 내보내기에 실패했습니다." };
      }

      const safeBase = sanitizeBaseName(customBaseName, resolveSaveFileBase(curMod));

      if (curMod === "PDF" && ext === "pdf" && getPdfEdit?.()?.isActive()) {
        try {
          const suggested =
            typeof customBaseName === "string" && customBaseName.trim() ? safeBase + ".pdf" : undefined;
          const res = await getPdfEdit().save(suggested);
          if (res.cancelled) {
            setStatusFeedback("내보내기 취소 (PDF): 저장 위치를 선택하지 않았습니다");
            return { ok: false, cancelled: true };
          }
          setStatusFeedback(
            "내보내기 완료 (" + res.name + " · " + res.bytes + "B · " + res.pages + "페이지)" + res.notes
          );
          return { ok: true, name: res.name };
        } catch (err) {
          const msg = err?.message || String(err);
          setStatusFeedback("내보내기 실패 (PDF): " + msg);
          return { ok: false, error: msg };
        }
      }

      if ((curMod === "BASE" && ext === "eobase") || (curMod === "BOARD" && ext === "eoboard")) {
        const deliverAsCopy = (b64, base, outExt) => deliverSavedFile(b64, base, outExt, { inPlace: false, exportOnly: true });
        const saved = await host.__CONSORSOFFICE_BASE_BOARD_HOST__.savePackage(curMod, deliverAsCopy, safeBase);
        if (saved.cancelled) {
          setStatusFeedback("내보내기 취소 (" + ext.toUpperCase() + "): 저장 위치를 선택하지 않았습니다");
          return { ok: false, cancelled: true };
        }
        if (!saved.ok) {
          const msg = saved.failure || saved.error || "파일 다운로드를 시작하지 못했습니다";
          setStatusFeedback("내보내기 실패 (" + ext.toUpperCase() + "): " + msg);
          return { ok: false, error: msg };
        }
        setStatusFeedback("내보내기 완료 (" + saved.name + " · " + saved.bytes + "B)");
        return { ok: true, name: saved.name };
      }

      let content;
      if (curMod === "BASE" || curMod === "BOARD") {
        content = host.__CONSORSOFFICE_BASE_BOARD_HOST__.buildConversionContent(curMod, safeBase);
      } else {
        content = buildConversionContent(curMod);
      }
      if (curMod === "SLIDE" && ext === "pdf" && content && typeof content === "object") {
        const colorView = document.getElementById("pane-slide")?.dataset?.colorView;
        const hasComments = Array.isArray(content.slides) && content.slides.some((s) => Array.isArray(s?.comments) && s.comments.length > 0);
        content = {
          ...content,
          ...(colorView === "grayscale" || colorView === "bw" ? { colorMode: colorView } : {}),
          ...(hasComments ? { includeComments: true } : {}),
        };
      }

      const converted = await convertForSave(sourceFormatFor(curMod), ext, safeBase, content);
      if (converted.cancelled) {
        setStatusFeedback("내보내기 취소 (" + ext.toUpperCase() + "): 암호 없이 저장하지 않았습니다");
        return { ok: false, cancelled: true };
      }
      if (converted.failure) {
        setStatusFeedback("내보내기 실패 (" + ext.toUpperCase() + "): " + converted.failure);
        return { ok: false, error: converted.failure };
      }

      const delivery = await deliverSavedFile(converted.b64, safeBase, ext, { inPlace: false, exportOnly: true });
      if (delivery?.cancelled) {
        setStatusFeedback("내보내기 취소 (" + ext.toUpperCase() + "): 저장 위치를 선택하지 않았습니다");
        return { ok: false, cancelled: true };
      }
      if (!delivery?.ok) {
        const msg = delivery?.error || "파일 다운로드를 시작하지 못했습니다";
        setStatusFeedback("내보내기 실패 (" + ext.toUpperCase() + "): " + msg);
        return { ok: false, error: msg };
      }
      const res = converted.res || {};
      const detail = describeConversionSpec(res);
      setStatusFeedback(
        "내보내기 완료 (" +
          delivery.name +
          " · " +
          (res.outputBytes || 0) +
          "B" +
          (detail ? " · " + detail : "") +
          ")" +
          describeApproximatedAlign(document, curMod)
      );
      return { ok: true, name: delivery.name };
    }

    function exportAsFormat(targetExt, customBaseName) {
      return enqueueWorkspaceHistoryOp(() => runExportFormat(targetExt, customBaseName));
    }

    const FORMAT_KIND = Object.freeze({
      eobase: "패키지", eoboard: "패키지", pdf: "PDF",
      xlsx: "스프레드시트", ods: "스프레드시트", csv: "스프레드시트", tsv: "스프레드시트",
      pptx: "프레젠테이션", odp: "프레젠테이션",
      docx: "문서", odt: "문서", rtf: "문서", pages: "문서", md: "문서", txt: "문서", hwp: "문서", hwpx: "문서",
    });
    const formatKind = (ext) => FORMAT_KIND[ext] || "문서";

    function renderFormatBrowser() {
      const dialog = document.getElementById("export-dialog");
      const catsEl = document.getElementById("export-category-list");
      const listEl = document.getElementById("export-format-list");
      const select = document.getElementById("export-format-select");
      if (!dialog || !catsEl || !listEl || !select) return;
      const specs = formatsForModule(getActiveModule());
      const selectedExt = select.value || specs[0]?.ext || "";
      const kinds = [];
      for (const item of specs) {
        const kind = formatKind(item.ext);
        if (!kinds.includes(kind)) kinds.push(kind);
      }
      let activeKind = dialog.dataset.exportKind || "all";
      if (activeKind !== "all" && !kinds.includes(activeKind)) activeKind = "all";
      dialog.dataset.exportKind = activeKind;
      catsEl.replaceChildren();
      for (const [value, label] of [["all", "모든 형식"], ...kinds.map((kind) => [kind, kind])]) {
        const cat = document.createElement("div");
        cat.className = "export-cat";
        cat.setAttribute("role", "option");
        cat.dataset.kind = value;
        cat.setAttribute("aria-selected", String(value === activeKind));
        cat.textContent = label;
        catsEl.appendChild(cat);
      }
      listEl.replaceChildren();
      for (const item of specs) {
        const kind = formatKind(item.ext);
        if (activeKind !== "all" && kind !== activeKind) continue;
        const row = document.createElement("tr");
        row.className = "export-pick";
        row.setAttribute("role", "row");
        row.dataset.ext = item.ext;
        row.setAttribute("aria-selected", String(item.ext === selectedExt));
        for (const text of [item.label, "." + item.ext, kind]) {
          const cell = document.createElement("td");
          cell.textContent = text;
          row.appendChild(cell);
        }
        listEl.appendChild(row);
      }
    }

    function syncDialogFields() {
      const mod = getActiveModule();
      const specs = formatsForModule(mod);
      const select = document.getElementById("export-format-select");
      const nameInput = document.getElementById("export-file-name");
      const status = document.getElementById("export-dialog-status");
      const dialog = document.getElementById("export-dialog");
      if (dialog) dialog.dataset.exportKind = "all";
      if (select) {
        select.replaceChildren();
        for (const item of specs) {
          const opt = document.createElement("option");
          opt.value = item.ext;
          opt.textContent = item.label;
          select.appendChild(opt);
        }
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
        select.value = (prefExt && specs.some((s) => s.ext === prefExt)) ? prefExt : (specs[0]?.ext || "docx");
        host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(select);
      }
      if (nameInput) nameInput.value = resolveSaveFileBase(mod);
      if (status) status.textContent = "";
      renderFormatBrowser();
    }

    function openDialog() {
      const dialog = document.getElementById("export-dialog");
      if (!dialog) return false;
      syncDialogFields();
      if (typeof dialog.showModal === "function" && !dialog.open) dialog.showModal();
      const target = dialog.querySelector(".custom-select-trigger") || document.getElementById("export-format-select");
      target?.focus?.();
      return true;
    }

    async function encodeDocumentAsTemplate(targetExt, customBaseName) {
      const ext = String(targetExt || "").trim().toLowerCase();
      if (!TEMPLATE_EXTS.has(ext)) return { ok: false, error: "지원하지 않는 템플릿 형식입니다." };
      const safeBase = sanitizeBaseName(customBaseName, resolveSaveFileBase("DOC"));
      const content = buildConversionContent("DOC");
      const converted = await convertForSave("docx", ext, safeBase, content);
      if (converted.cancelled) return { ok: false, cancelled: true, error: "암호 없이 저장하지 않았습니다." };
      if (converted.failure || !converted.b64) {
        return { ok: false, error: converted.failure || "템플릿 데이터를 만들지 못했습니다." };
      }
      return { ok: true, base64: converted.b64, name: safeBase, format: ext, res: converted.res || {} };
    }

    function bind() {
      // The export by name for the commands that save one fixed format (`pages-templates.js`).
      host.__CONSORSOFFICE_EXPORT_AS__ = exportAsFormat;
      host.__CONSORSOFFICE_ENCODE_TEMPLATE__ = encodeDocumentAsTemplate;
      const dialog = document.getElementById("export-dialog");
      const bindDialog = () => {
        const select = document.getElementById("export-format-select");
        const status = document.getElementById("export-dialog-status");
        const nameInput = document.getElementById("export-file-name");
        const runBtn = document.getElementById("btn-export-run");

        select?.addEventListener("change", () => {
          if (status) status.textContent = "";
          renderFormatBrowser();
        });
        document.getElementById("export-category-list")?.addEventListener("click", (ev) => {
          const cat = ev.target?.closest?.(".export-cat");
          if (!cat || !dialog) return;
          dialog.dataset.exportKind = cat.dataset.kind || "all";
          renderFormatBrowser();
        });
        document.getElementById("export-format-list")?.addEventListener("click", (ev) => {
          const row = ev.target?.closest?.(".export-pick");
          if (!row || !select) return;
          select.value = row.dataset.ext || "";
          select.dispatchEvent(new Event("change", { bubbles: true }));
          if (status) status.textContent = "";
        });

        runBtn?.addEventListener("click", () => {
          const ext = select?.value || "";
          const baseName = nameInput?.value || "";
          runBtn.disabled = true;
          void exportAsFormat(ext, baseName)
            .then((outcome) => {
              if (outcome?.ok) dialog?.close?.();
              else if (status && outcome?.error) status.textContent = outcome.error;
            })
            .finally(() => {
              runBtn.disabled = false;
            });
        });
      };
      const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
      if (lazy?.onHydrate) lazy.onHydrate("export-dialog", bindDialog, document);
      else bindDialog();

      for (const item of document.querySelectorAll(".md-item[data-export-format]")) {
        item.addEventListener("click", (ev) => {
          ev.stopPropagation?.();
          closeMenus?.();
          if (item.getAttribute("aria-disabled") === "true") return;
          void exportAsFormat(item.dataset.exportFormat).catch(() => {});
        });
      }

      for (const item of document.querySelectorAll(".md-item[data-export-dialog]")) {
        item.addEventListener("click", (ev) => {
          ev.stopPropagation?.();
          closeMenus?.();
          if (item.getAttribute("aria-disabled") === "true") return;
          openDialog();
        });
      }
    }

    return { bind, openDialog, exportAsFormat };
  }

  host.__CONSORSOFFICE_EXPORT_UI__ = {
    EXPORT_SPECS,
    formatsForModule,
    sanitizeBaseName,
    createController: createExportDialogController,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
