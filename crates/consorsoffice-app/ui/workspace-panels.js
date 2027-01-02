(function (host) {
  "use strict";

  function syncDatasetFlag(el, key, val) {
    if (!el || typeof val !== "string") return;
    if (val) el.dataset[key] = val;
    else delete el.dataset[key];
  }

  function captureDocLayoutStyle(editor) {
    if (!editor) {
      return {
        columnCount: "",
        maxWidth: "",
        padding: "",
        minHeight: "",
        fontFamily: "",
        fontSize: "",
        lineHeight: "",
        textAlign: "",
        paperSize: "",
        eoPage: "",
        eoFirstPage: "",
        eoEvenOdd: "",
        eoVerticalAlign: "",
        eoSuppressEndnotes: "",
        eoTrackChanges: "",
        eoDefaults: "",
        eoWordMeta: "",
        eoWatermarkText: "",
        eoDocFlavor: "",
        eoSectionDirection: "",
        eoTextDirection: "",
        eoDocGridKind: "",
        eoDocGridChars: "",
        eoDocGridLinesPerPage: "",
        eoDocGridLines: "",
        styleRole: "",
        showCtrlMarks: "",
        showParaMarks: "true",
        manuscriptGrid: false,
      };
    }
    return {
      columnCount: editor.style.columnCount || "",
      maxWidth: editor.style.maxWidth || "",
      padding: editor.style.padding || "",
      minHeight: editor.style.minHeight || "",
      fontFamily: editor.style.fontFamily || "",
      fontSize: editor.style.fontSize || "",
      lineHeight: editor.style.lineHeight || "",
      textAlign: editor.style.textAlign || "",
      paperSize: editor.dataset.paperSize || "",
      eoPage: editor.dataset.eoPage || "",
      eoFirstPage: editor.dataset.eoFirstPage || "",
      eoEvenOdd: editor.dataset.eoEvenOdd || "",
      eoVerticalAlign: editor.dataset.eoVerticalAlign || "",
      eoSuppressEndnotes: editor.dataset.eoSuppressEndnotes || "",
      eoTrackChanges: editor.dataset.eoTrackChanges || "",
      eoDefaults: editor.dataset.eoDefaults || "",
      eoWordMeta: editor.dataset.eoWordMeta || "",
      eoWatermarkText: editor.dataset.eoWatermarkText || "",
      eoDocFlavor: editor.dataset.eoDocFlavor || "",
      eoSectionDirection: editor.dataset.eoSectionDirection || "",
      eoTextDirection: editor.dataset.eoTextDirection || "",
      eoDocGridKind: editor.dataset.eoDocGridKind || "",
      eoDocGridChars: editor.dataset.eoDocGridChars || "",
      eoDocGridLinesPerPage: editor.dataset.eoDocGridLinesPerPage || "",
      eoDocGridLines: editor.dataset.eoDocGridLines || "",
      styleRole: editor.dataset.styleRole || "",
      showCtrlMarks: editor.dataset.showCtrlMarks || "",
      showParaMarks: editor.dataset.showParaMarks || "",
      manuscriptGrid: editor.classList.contains("manuscript-grid"),
    };
  }

  function applyDocLayoutStyle(editor, layoutStyle) {
    if (!editor) return;
    const ls = layoutStyle || {};
    editor.style.columnCount = ls.columnCount || "";
    editor.style.maxWidth = ls.maxWidth || "";
    editor.style.padding = ls.padding || "";
    editor.style.minHeight = ls.minHeight || "";
    editor.style.fontFamily = ls.fontFamily || "";
    editor.style.fontSize = ls.fontSize || "";
    editor.style.lineHeight = ls.lineHeight || "";
    editor.style.textAlign = ls.textAlign || "";
    ["paperSize", "eoPage", "eoFirstPage", "eoEvenOdd", "eoVerticalAlign", "eoSuppressEndnotes", "eoTrackChanges", "eoDefaults", "eoWordMeta", "eoWatermarkText", "eoDocFlavor", "eoSectionDirection", "eoTextDirection", "eoDocGridKind", "eoDocGridChars", "eoDocGridLinesPerPage", "eoDocGridLines", "eoDrawingGridDisplay", "eoDrawingGridUseMargins", "eoDrawingGridH", "eoDrawingGridV", "eoDrawingGridOriginX", "eoDrawingGridOriginY", "eoDrawingGridEveryH", "eoDrawingGridEveryV", "styleRole", "showCtrlMarks", "showParaMarks"].forEach((k) => {
      if (ls[k]) {
        editor.dataset[k] = ls[k];
      } else {
        delete editor.dataset[k];
      }
    });
    editor.classList.toggle("manuscript-grid", Boolean(ls.manuscriptGrid));
    host.__CONSORSOFFICE_DOC_WORD_COLUMNS__?.sync(editor);
    host.__CONSORSOFFICE_DOC_HYPHENATION__?.sync(editor);
    host.__CONSORSOFFICE_DOC_PAGE_LOOK__?.syncColor(editor);
    host.__CONSORSOFFICE_DOC_LINE_SPACING__?.syncMetricVar?.(editor);
    const wm = host.__CONSORSOFFICE_SAVE_DOC_META__?.readWordMeta?.(editor.dataset.eoWordMeta);
    host.__CONSORSOFFICE_DOC_WORD_LAYOUT__?.syncPageExtras?.(editor, wm);
    if (wm?.docTheme) host.__CONSORSOFFICE_DOC_DESIGN__?.applyThemeVisualToEditor?.(editor, wm.docTheme);
    host.__CONSORSOFFICE_DOC_REVIEW_PANE__?.applyProtectionToEditor?.(editor.ownerDocument || host.document, editor, wm?.docProtection || null);
    host.__CONSORSOFFICE_DOC_PAGE_FRAME__?.sync?.();
  }

  const { serializeDomChildren, restoreDomChildren, releaseDocImageUrls } = host.__CONSORSOFFICE_SHEET_UTILS__;

  function insertBeforePageLayer(docEditor, el) {
    const layer = docEditor.querySelector(":scope > footer.doc-page-layer");
    if (layer) {
      layer.before(el);
    } else {
      docEditor.appendChild(el);
    }
  }

  function createWorkspacePanels(deps) {
    const {
      document,
      docTabStore,
      sheetDataStore,
      slideDeckState,
      defaultHwpEditorNodes,
      isExcludedDocChromeElement,
      sheetController,
      getActiveModule,
      getActiveSheetName,
      getActiveSlideIndex,
      setActiveSlideIndex,
      getPdfRotationDeg,
      getWindowBridge,
      parseCellRefParts,
      extractEditableDocumentText,
      onSlideRendered,
    } = deps;

    let activeDocBlockEl = null;

    function syncDocStyleBarFromTarget(targetEl) {
      // With a live selection the character state (run model) wins over the block fallback below.
      if (deps.getDocRuns?.()?.syncToolbar()) return;
      const docEditor = document.getElementById("doc-editor");
      const boldBtn = document.getElementById("btn-stylebar-bold");
      const italicBtn = document.getElementById("btn-stylebar-italic");
      const underBtn = document.getElementById("btn-stylebar-underline");
      const sizeBadge = document.getElementById("doc-style-size-badge");
      const sizeInput = document.getElementById("doc-font-size-input");
      const fw = targetEl?.style?.fontWeight || "";
      const isBold = fw === "600" || fw === "700" || fw === "bold" || Number(fw) >= 600;
      if (boldBtn) boldBtn.setAttribute("aria-pressed", isBold ? "true" : "false");
      if (italicBtn) italicBtn.setAttribute("aria-pressed", targetEl?.style?.fontStyle === "italic" ? "true" : "false");
      if (underBtn) underBtn.setAttribute("aria-pressed", targetEl?.style?.textDecoration === "underline" ? "true" : "false");
      const fallbackSize = (getActiveModule() === "DOC" && docEditor?.dataset?.eoDocFlavor === "pages") ? "11.0pt" : "10.0pt";
      const rawSize = targetEl?.style?.fontSize || docEditor?.style?.fontSize || fallbackSize;
      const parsedNum = Number.parseFloat(rawSize);
      const formattedNum = Number.isFinite(parsedNum) ? parsedNum.toFixed(1) : "10.0";
      if (sizeInput) sizeInput.value = formattedNum;
      if (sizeBadge) {
        sizeBadge.textContent = rawSize.endsWith("px") ? rawSize : formattedNum + " pt";
      }
    }

    function setActiveDocBlock(el) {
      activeDocBlockEl = el;
      syncDocStyleBarFromTarget(el);
    }

    const captureEditorTab = (editor) => ({ editorNodes: serializeDomChildren(editor), layoutStyle: captureDocLayoutStyle(editor) });

    // Typing only marks the copy stale; the next read of `docTabStore[mod]` serializes the editor once, not per keystroke.
    const staleDocTabs = new Set();
    for (const mod of ["DOC", "HWP"]) {
      let stored = docTabStore[mod];
      Object.defineProperty(docTabStore, mod, {
        enumerable: true, configurable: true,
        get() {
          const editor = staleDocTabs.delete(mod) && document.getElementById("doc-editor");
          if (editor) stored = captureEditorTab(editor);
          return stored;
        },
        set(next) { staleDocTabs.delete(mod); stored = next; },
      });
    }

    function saveDocTabStateForModule(mod) {
      const editor = (mod === "DOC" || mod === "HWP") && document.getElementById("doc-editor");
      if (editor) docTabStore[mod] = captureEditorTab(editor);
      const stage = document.querySelector(".canvas-stage");
      if (stage?.dataset?.splitView === "true") syncSplitComparePane(stage);
    }
    const saveActiveDocTabState = () => saveDocTabStateForModule(getActiveModule());
    const markActiveDocTabStale = () => { if (["DOC", "HWP"].includes(getActiveModule())) staleDocTabs.add(getActiveModule()); };

    function ensureDefaultDocTabStore() {
      const editor = document.getElementById("doc-editor");
      if (!docTabStore.DOC && editor) docTabStore.DOC = captureEditorTab(editor);
      if (!docTabStore.HWP) {
        docTabStore.HWP = { editorNodes: structuredClone(defaultHwpEditorNodes || []), layoutStyle: captureDocLayoutStyle(null) };
      }
    }

    function computeDocTableSummary() {
      const numCells = document.querySelectorAll(
        "#doc-table-body tr:not(#doc-table-sum-row) [data-doc-num]"
      );
      const sumCell = document.getElementById("doc-table-sum-cell");
      const tableSummaryEl = document.getElementById("doc-table-summary");
      if (!numCells.length && !sumCell && !tableSummaryEl) return;
      let total = 0;
      let count = 0;
      numCells.forEach((cell) => {
        const textCandidate = (cell.textContent || "").trim();
        const raw = (textCandidate || cell.dataset.docNum || "0").replaceAll(",", "");
        const val = Number.parseFloat(raw);
        if (!Number.isNaN(val)) {
          cell.dataset.docNum = String(val);
          total += val;
          count += 1;
        } else if (textCandidate !== "") {
          cell.dataset.docNum = "0";
        }
      });
      const avg = count > 0 ? Math.round((total / count) * 100) / 100 : 0;
      if (sumCell) {
        sumCell.textContent = String(total);
        sumCell.dataset.docNum = String(total);
        sumCell.dataset.docAvg = String(avg);
        sumCell.dataset.docCount = String(count);
      }
      const statusEl =
        tableSummaryEl ||
        document.getElementById("status-message") ||
        document.getElementById("status-command-feedback");
      if (statusEl) {
        statusEl.textContent =
          "표 =SUM(ABOVE) 합계: " +
          total +
          "백만원 · 평균(AVERAGE): " +
          avg +
          "백만원 · 개수(COUNT): " +
          count +
          "건";
      }
    }

    function syncActiveSlideDomStylesToDeck() {
      const idx = getActiveSlideIndex();
      const slide = slideDeckState[idx];
      if (!slide) return;
      const titleZone = document.getElementById("slide-title-zone");
      const lowerZone = document.getElementById("slide-lower-zone");
      const stageBox = document.getElementById("slide-stage-box");
      if (titleZone) {
        slide.titleStyle = {
          fontWeight: titleZone.style.fontWeight || "",
          fontStyle: titleZone.style.fontStyle || "",
          textDecoration: titleZone.style.textDecoration || "",
          color: titleZone.style.color || "",
          fontSize: titleZone.style.fontSize || "",
        };
      }
      if (lowerZone) {
        slide.lowerColumnCount = lowerZone.style.columnCount || "";
        const extraHolder = document.createElement("div");
        const bodyParts = [];
        Array.from(lowerZone.childNodes || []).forEach((node) => {
          if (node.nodeType === 1 && node.dataset?.slideObject) {
            extraHolder.appendChild(node.cloneNode(true));
          } else {
            const txt = node.textContent || "";
            if (node.nodeType === 3 ? txt.trim() : txt) bodyParts.push(txt);
          }
        });
        slide.lower = bodyParts.join("\n");
        slide.insertedNodes = serializeDomChildren(extraHolder);
      }
      if (stageBox) {
        slide.stagePadding = stageBox.style.padding || "";
        slide.presenterMode = stageBox.dataset.presenterMode || "";
        slide.layout = stageBox.dataset.layout || slide.layout || "titleAndContent";
        slide.orientation = stageBox.dataset.orientation === "portrait" ? "portrait" : (slide.orientation === "portrait" ? "portrait" : "landscape");
      }
    }

    function applySlideDomStyles(slide) {
      const titleZone = document.getElementById("slide-title-zone");
      const lowerZone = document.getElementById("slide-lower-zone");
      const stageBox = document.getElementById("slide-stage-box");
      const ts = slide?.titleStyle || {};
      if (titleZone) {
        titleZone.style.fontWeight = ts.fontWeight || "";
        titleZone.style.fontStyle = ts.fontStyle || "";
        titleZone.style.textDecoration = ts.textDecoration || "";
        titleZone.style.color = ts.color || "";
        titleZone.style.fontSize = ts.fontSize || "";
      }
      if (lowerZone) {
        lowerZone.style.columnCount = slide?.lowerColumnCount || "";
      }
      if (stageBox) {
        stageBox.style.padding = slide?.stagePadding || "";
        stageBox.dataset.layout = slide?.layout || "titleAndContent";
        stageBox.dataset.orientation = slide?.orientation === "portrait" ? "portrait" : "landscape";
        if (slide?.presenterMode) {
          stageBox.dataset.presenterMode = slide.presenterMode;
        } else {
          delete stageBox.dataset.presenterMode;
        }
      }
    }

    function switchToSlideIndex(idx) {
      syncActiveSlideDomStylesToDeck();
      renderSlideDeck(idx);
    }

    function renderSlideDeck(requestedIdx) {
      const idx = Math.max(0, Math.min(Number(requestedIdx) || 0, slideDeckState.length - 1));
      host.__CONSORSOFFICE_SLIDE_LISTS__?.ensureUids?.(slideDeckState);
      setActiveSlideIndex(idx);
      const slide = slideDeckState[idx] || slideDeckState[0];
      const titleZone = document.getElementById("slide-title-zone");
      const lowerZone = document.getElementById("slide-lower-zone");
      const notesInput = document.getElementById("slide-presenter-notes");
      const transSelect = document.getElementById("slide-transition-select");
      const metaStatus = document.getElementById("slide-meta-status");

      if (titleZone) {
        const h2 = document.createElement("h2");
        h2.textContent = slide.title || "";
        titleZone.replaceChildren(h2);
      }
      if (lowerZone) {
        const p = document.createElement("p");
        p.textContent = slide.lower || "";
        lowerZone.replaceChildren(p);
        if (Array.isArray(slide.insertedNodes) && slide.insertedNodes.length > 0) {
          const extraHolder = document.createElement("div");
          restoreDomChildren(extraHolder, slide.insertedNodes, document);
          Array.from(extraHolder.childNodes).forEach((node) => {
            lowerZone.appendChild(node);
          });
        }
      }
      applySlideDomStyles(slide);
      if (notesInput) notesInput.value = slide.notes;
      const codec = host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__;
      const transition = codec.normalizeTransition(slide.transition);
      if (transSelect) transSelect.value = transition;
      if (metaStatus) {
        const transitionLabel = codec.TRANSITION_LABELS[transition] || transition;
        metaStatus.textContent =
          "슬라이드 " + (idx + 1) + " / " + slideDeckState.length + " · 전환: " + transitionLabel;
      }
      const statusSlidePos = document.getElementById("status-slide-pos");
      if (statusSlidePos) statusSlidePos.textContent = "슬라이드 " + (idx + 1) + "/" + slideDeckState.length;

      onSlideRendered?.(idx);
      host.__CONSORSOFFICE_SLIDE_HANDOUT__?.setHandoutHeaderFooter?.(slideDeckState[0]?.handoutFooter ?? null);
      if (getActiveModule() === "SLIDE") {
        renderModuleOutline("SLIDE");
      }
      const stage = document.querySelector(".canvas-stage");
      if (stage?.dataset?.splitView === "true") syncSplitComparePane(stage);
    }

    let pdfOutlines = [];
    let pdfExtractedFields = [];
    let pdfPages = [];
    let pdfCurrentPage = 1;

    function goToPdfPage(pageNum, options = {}) {
      const total = Math.max(1, pdfPages.length);
      const next = Math.max(1, Math.min(total, Math.trunc(Number(pageNum) || 1)));
      const pdfSplit = host.__CONSORSOFFICE_PDF_WINDOW_SPLIT__;
      if (options?.skipSplitSync !== true && pdfSplit?.isActive?.()) {
        return pdfSplit.setActivePanePage(next);
      }
      pdfCurrentPage = next;
      const badge = document.getElementById("pdf-page-indicator");
      if (badge) { badge.textContent = "페이지 " + next + " / " + total; badge.hidden = pdfPages.length === 0; }
      const card = document.getElementById("pdf-page-card"); if (card) card.dataset.activePage = String(next);
      host.__CONSORSOFFICE_PDF_STUDIO__?.renderAnnotations?.();
      if (options?.skipSplitSync !== true) {
        pdfSplit?.syncMirrors?.();
      } else {
        pdfSplit?.syncPageIndicatorAndNavButtons?.();
      }
      return next;
    }

    // PDF page texts and outline titles are kept for search/outline views and snapshots beside the card.
    // Replacing them with new entries keeps the pre-scrub undo snapshot's objects untouched.
    function pdfIndexScrubFields() {
      const fields = [];
      pdfPages.forEach((page, idx) => {
        if (typeof page?.text !== "string" || !page.text.trim()) return;
        fields.push({
          read: () => String(pdfPages[idx]?.text ?? ""),
          write: (v) => { pdfPages = pdfPages.map((item, i) => (i === idx ? { ...item, text: v } : item)); },
        });
      });
      pdfOutlines.forEach((node, idx) => {
        if (typeof node?.title !== "string" || !node.title.trim()) return;
        fields.push({
          read: () => String(pdfOutlines[idx]?.title ?? ""),
          write: (v) => { pdfOutlines = pdfOutlines.map((item, i) => (i === idx ? { ...item, title: v } : item)); },
        });
      });
      return fields;
    }

    function normalizePdfExtractedFields(fields) {
      if (!Array.isArray(fields)) return [];
      return fields
        .filter((f) => f && typeof f.name === "string" && f.name.trim())
        .map((f) => ({ name: f.name.trim(), value: f.value == null ? "" : String(f.value) }));
    }

    function renderPdfExtractedFields(fields) {
      const box = document.getElementById("pdf-form-extracted");
      if (!box) return;
      box.replaceChildren();
      if (!fields || fields.length === 0) {
        box.hidden = true;
        return;
      }
      for (const field of fields) {
        const label = document.createElement("label");
        label.className = "pdf-form-extracted-field";
        const name = document.createElement("span");
        name.className = "pdf-form-extracted-name";
        name.textContent = field.name;
        const input = document.createElement("input");
        input.type = "text";
        input.className = "sb-select pdf-form-extracted-input";
        input.maxLength = 200;
        input.value = field.value || "";
        input.dataset.pdfFormField = field.name;
        input.setAttribute("aria-label", field.name);
        label.appendChild(name);
        label.appendChild(input);
        box.appendChild(label);
      }
      box.hidden = false;
    }

    function capturePdfStudioState() {
      const bodyParagraphs = Array.from(
        document.querySelectorAll("#pdf-page-card p:not(#pdf-form-status)")
      );
      const headingEl = document.querySelector("#pdf-page-card h3");
      const card = document.getElementById("pdf-page-card");
      const studioAnns = host.__CONSORSOFFICE_PDF_STUDIO__?.captureAnnotations?.();
      const hasAnns = Boolean(studioAnns && (studioAnns.strokes.length > 0 || studioAnns.whiteouts.length > 0));
      return {
        stampValue: document.getElementById("pdf-stamp-select")?.value ?? "승인필",
        stampBadge: document.getElementById("pdf-stamp-badge")?.textContent ?? "승인필",
        watermarkInput: document.getElementById("pdf-watermark-input")?.value ?? "",
        watermarkLayer: document.getElementById("pdf-watermark-layer")?.textContent ?? "",
        applicant: document.getElementById("pdf-form-applicant")?.value ?? "",
        dept: document.getElementById("pdf-form-dept")?.value ?? "",
        formFields: Array.from(document.querySelectorAll("#pdf-form-extracted input[data-pdf-form-field]")).map((input) => ({
          name: input.dataset.pdfFormField,
          value: input.value,
        })),
        formVisible: !document.getElementById("pdf-acroform-grid")?.hidden,
        highlightInput: document.getElementById("pdf-highlight-input")?.value ?? "",
        highlightKind: document.getElementById("pdf-highlight-kind")?.value,
        highlightColor: document.getElementById("pdf-highlight-color")?.value,
        cardHeadingNodes: headingEl ? serializeDomChildren(headingEl) : [],
        cardBodyParagraphsNodes: bodyParagraphs.map((p) => serializeDomChildren(p)),
        formStatus: document.getElementById("pdf-form-status")?.textContent ?? "",
        highlightText: card?.querySelector(".pdf-highlight-badge")?.textContent ?? "",
        splitMergeText: card?.querySelector(".pdf-splitmerge-badge")?.textContent ?? "",
        outlines: pdfOutlines.slice(),
        pages: pdfPages.slice(),
        currentPage: pdfCurrentPage,
        ...(hasAnns ? { annotations: studioAnns } : {}),
      };
    }

    // [element id, property on that element, key in the saved pdfStudio state]
    const PDF_STUDIO_FIELD_RESTORES = [
      ["pdf-stamp-select", "value", "stampValue"],
      ["pdf-stamp-badge", "textContent", "stampBadge"],
      ["pdf-watermark-input", "value", "watermarkInput"],
      ["pdf-watermark-layer", "textContent", "watermarkLayer"],
      ["pdf-form-applicant", "value", "applicant"],
      ["pdf-form-dept", "value", "dept"],
    ];

    const PDF_HIGHLIGHT_KINDS = new Set(["highlight", "underline"]);
    const PDF_HIGHLIGHT_HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
    const PDF_HIGHLIGHT_CONTROL = /[\u0000-\u001F\u007F-\u009F]/;
    const PDF_HIGHLIGHT_MAX_CHARS = 200;
    const PDF_HIGHLIGHT_TEXT_ERROR = "형광펜·밑줄 주석 문구는 줄바꿈 없이 200자 이내여야 합니다.";
    const PDF_HIGHLIGHT_STYLE_ERROR = "지원하지 않는 주석 종류 또는 색상입니다.";

    function normalizePdfHighlight(highlight) {
      if (!highlight || typeof highlight !== "object" || Array.isArray(highlight)) {
        throw new Error(PDF_HIGHLIGHT_STYLE_ERROR);
      }
      if (typeof highlight.text !== "string") throw new Error(PDF_HIGHLIGHT_TEXT_ERROR);
      const text = highlight.text.trim();
      if (Array.from(text).length > PDF_HIGHLIGHT_MAX_CHARS || PDF_HIGHLIGHT_CONTROL.test(text)) {
        throw new Error(PDF_HIGHLIGHT_TEXT_ERROR);
      }
      const rawKind = highlight.kind;
      if (rawKind !== undefined && rawKind !== null && rawKind !== "" &&
          (typeof rawKind !== "string" || !PDF_HIGHLIGHT_KINDS.has(rawKind))) {
        throw new Error(PDF_HIGHLIGHT_STYLE_ERROR);
      }
      const rawColor = highlight.color;
      if (rawColor !== undefined && rawColor !== null && rawColor !== "" &&
          (typeof rawColor !== "string" || !PDF_HIGHLIGHT_HEX_COLOR.test(rawColor))) {
        throw new Error(PDF_HIGHLIGHT_STYLE_ERROR);
      }
      return {
        text,
        kind: rawKind === "underline" ? "underline" : "highlight",
        color: rawColor || "#FFFF00",
      };
    }

    function restorePdfHighlightFields(pdfStudio) {
      const set = (id, value) => {
        const el = document.getElementById(id);
        if (el) el.value = value;
      };
      let clean;
      try {
        clean = normalizePdfHighlight({
          text: typeof pdfStudio.highlightInput === "string" ? pdfStudio.highlightInput : "",
          kind: pdfStudio.highlightKind,
          color: pdfStudio.highlightColor,
        });
      } catch {
        clean = { text: "", kind: "highlight", color: "#FFFF00" };
      }
      set("pdf-highlight-input", clean.text);
      set("pdf-highlight-kind", clean.kind);
      set("pdf-highlight-color", clean.color);
      return clean.text;
    }

    function restorePdfCardHeading(pdfStudio) {
      const cardHeading = document.querySelector("#pdf-page-card h3");
      if (!cardHeading) return;
      if (Array.isArray(pdfStudio.cardHeadingNodes)) {
        restoreDomChildren(cardHeading, pdfStudio.cardHeadingNodes, document);
      } else if (pdfStudio.cardHeading !== undefined) {
        cardHeading.textContent = pdfStudio.cardHeading;
      }
    }

    function restorePdfCardParagraphs(card, nodesPerParagraph) {
      const formStatus = document.getElementById("pdf-form-status");
      const existingPs = Array.from(card.querySelectorAll("p:not(#pdf-form-status)"));
      while (existingPs.length > nodesPerParagraph.length) {
        existingPs.pop().remove();
      }
      while (existingPs.length < nodesPerParagraph.length) {
        const newP = document.createElement("p");
        if (formStatus && formStatus.parentElement === card) formStatus.before(newP);
        else card.appendChild(newP);
        existingPs.push(newP);
      }
      nodesPerParagraph.forEach((nodes, idx) => restoreDomChildren(existingPs[idx], nodes, document));
    }

    function restorePdfCardBody(pdfStudio, card) {
      if (Array.isArray(pdfStudio.cardBodyParagraphsNodes) && card) {
        restorePdfCardParagraphs(card, pdfStudio.cardBodyParagraphsNodes);
      } else if (pdfStudio.cardBody !== undefined) {
        const firstBody = document.querySelector("#pdf-page-card p:not(#pdf-form-status)");
        if (firstBody) firstBody.textContent = pdfStudio.cardBody;
      }
    }

    // Adds, updates or removes an annotation badge so the card matches the saved text.
    function syncPdfCardBadge(card, spec, text) {
      const existing = card.querySelector("." + spec.cls);
      if (!text) {
        existing?.remove();
        return;
      }
      const badge = existing || document.createElement("span");
      badge.className = spec.cls;
      badge.dataset[spec.dataKey] = "true";
      badge.textContent = text;
      if (!existing) card.appendChild(badge);
    }

    function setPdfFormVisibility(visible) {
      const grid = document.getElementById("pdf-acroform-grid");
      if (grid) grid.hidden = !visible;
      const btn = document.getElementById("btn-pdf-form-toggle");
      if (btn) btn.setAttribute("aria-pressed", visible ? "true" : "false");
    }

    function togglePdfFormPanel() {
      const grid = document.getElementById("pdf-acroform-grid");
      if (!grid) return;
      const nextVisible = Boolean(grid.hidden);
      setPdfFormVisibility(nextVisible);
      if (nextVisible) {
        const firstField = document.querySelector("#pdf-form-extracted input[data-pdf-form-field]");
        firstField?.focus?.();
      }
    }

    function restorePdfStudioState(pdfStudio, options = {}) {
      if (!pdfStudio) return;
      const preserveView = options?.preserveView === true;
      const prevPage = pdfCurrentPage;
      const prevFormVisible = !document.getElementById("pdf-acroform-grid")?.hidden;
      pdfOutlines = Array.isArray(pdfStudio.outlines) ? pdfStudio.outlines.slice() : [];
      pdfPages = Array.isArray(pdfStudio.pages) ? pdfStudio.pages.slice() : [];
      goToPdfPage(preserveView ? prevPage : (pdfStudio.currentPage || 1), { skipSplitSync: true });
      pdfExtractedFields = normalizePdfExtractedFields(pdfStudio.formFields);
      const prevFocusField = preserveView ? document.activeElement?.dataset?.pdfFormField : "";
      const prevFocusStart = preserveView && prevFocusField ? document.activeElement.selectionStart : null;
      const prevFocusEnd = preserveView && prevFocusField ? document.activeElement.selectionEnd : null;
      renderPdfExtractedFields(pdfExtractedFields);
      if (prevFocusField) {
        const nextField = Array.from(document.querySelectorAll("#pdf-form-extracted input[data-pdf-form-field]")).find(
          (el) => el.dataset.pdfFormField === prevFocusField
        );
        if (nextField) {
          nextField.focus?.();
          if (typeof prevFocusStart === "number" && typeof prevFocusEnd === "number" && typeof nextField.setSelectionRange === "function") {
            const len = String(nextField.value || "").length;
            nextField.setSelectionRange(Math.min(prevFocusStart, len), Math.min(prevFocusEnd, len));
          }
        }
      }
      for (const [id, prop, key] of PDF_STUDIO_FIELD_RESTORES) {
        const el = document.getElementById(id);
        if (!el || pdfStudio[key] === undefined) continue;
        if (el[prop] !== pdfStudio[key]) el[prop] = pdfStudio[key];
      }
      host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(document.getElementById("pdf-stamp-select"));
      const restoredHighlight = restorePdfHighlightFields(pdfStudio);
      const hasFormValues =
        String(pdfStudio.applicant || "").trim() !== "" ||
        String(pdfStudio.dept || "").trim() !== "" ||
        pdfExtractedFields.length > 0;
      setPdfFormVisibility(
        preserveView ? prevFormVisible : (pdfStudio.formVisible !== undefined ? Boolean(pdfStudio.formVisible) : hasFormValues)
      );
      restorePdfCardHeading(pdfStudio);
      const card = document.getElementById("pdf-page-card");
      restorePdfCardBody(pdfStudio, card);
      if (card) {
        const highlightBadge = restoredHighlight
          ? (typeof pdfStudio.highlightText === "string" && pdfStudio.highlightText
              ? pdfStudio.highlightText
              : tools.describePdfHighlight(restoredHighlight, document.getElementById("pdf-highlight-kind")?.value))
          : "";
        syncPdfCardBadge(card, { cls: "pdf-highlight-badge", dataKey: "pdfHighlight" }, highlightBadge);
        syncPdfCardBadge(card, { cls: "pdf-splitmerge-badge", dataKey: "pdfSplitmerge" }, pdfStudio.splitMergeText);
      }
      const formStatus = document.getElementById("pdf-form-status");
      if (formStatus && pdfStudio.formStatus !== undefined) formStatus.textContent = pdfStudio.formStatus;
      host.__CONSORSOFFICE_PDF_STUDIO__?.restoreAnnotations?.(pdfStudio.annotations || null);
      host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(document.getElementById("pdf-ink-color"));
      host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(document.getElementById("pdf-ink-width"));
      syncPdfEmptyState();
      host.__CONSORSOFFICE_PDF_WINDOW_SPLIT__?.onDocumentLoaded?.({ preserveView });
    }

    // The toolbar controls that act on an opened file (rhwp-studio disables its tools without a document).
    const PDF_FILE_CONTROL_IDS = [
      "btn-pdf-rotate",
      "pdf-stamp-select",
      "pdf-watermark-input",
      "btn-pdf-form-toggle",
      "btn-pdf-apply",
      "btn-pdf-eraser",
      "btn-pdf-ink",
      "pdf-ink-color",
      "pdf-ink-width",
      "btn-pdf-split",
      "btn-pdf-spreadsheet-split",
    ];

    // Without an opened file the pane shows only an empty work area, no paper card.
    function syncPdfEmptyState() {
      const pane = document.getElementById("pane-pdf");
      const text = document.querySelectorAll("#pdf-page-card h3, #pdf-page-card p:not(#pdf-form-status)");
      if (!pane) return;
      const empty = Array.from(text).every((el) => !el.textContent.trim());
      pane.dataset.empty = String(empty);
      const card = document.getElementById("pdf-page-card");
      if (card) card.hidden = empty;
      for (const id of PDF_FILE_CONTROL_IDS) {
        const control = document.getElementById(id);
        if (control) control.disabled = empty;
      }
      host.__CONSORSOFFICE_PDF_WINDOW_SPLIT__?.syncControls?.();
    }

    // The highlight annotation lives in three hidden state fields (so snapshots, the PII scrub and the
    // save payload read one place); the dialog edits a copy and the command applies it.
    function openPdfHighlightDialog() {
      const field = (id) => document.getElementById(id);
      const sync = host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect;
      field("pdf-highlight-text").value = field("pdf-highlight-input")?.value ?? "";
      for (const [pick, state] of [["pdf-highlight-kind-select", "pdf-highlight-kind"], ["pdf-highlight-color-select", "pdf-highlight-color"]]) {
        const select = field(pick);
        if (!select) continue;
        select.value = field(state)?.value || select.querySelector("option")?.value || "";
        sync?.(select);
      }
      tools.openToolDialog("pdf-highlight-dialog");
      field("pdf-highlight-text").focus?.();
    }

    // Stores the confirmed phrase, kind and color (an empty phrase clears them) and shows the card badge.
    function applyPdfHighlight(highlight) {
      const clean = normalizePdfHighlight(highlight);
      const set = (id, value) => {
        const el = document.getElementById(id);
        if (el) el.value = value;
      };
      set("pdf-highlight-input", clean.text);
      if (clean.text) {
        set("pdf-highlight-kind", clean.kind);
        set("pdf-highlight-color", clean.color);
      }
      const card = document.getElementById("pdf-page-card");
      const kind = document.getElementById("pdf-highlight-kind")?.value;
      if (card) syncPdfCardBadge(card, { cls: "pdf-highlight-badge", dataKey: "pdfHighlight" }, clean.text ? tools.describePdfHighlight(clean.text, kind) : "");
      host.__CONSORSOFFICE_PDF_WINDOW_SPLIT__?.syncMirrors?.();
    }

    function applyPdfStudioFormState() {
      const stampSel = document.getElementById("pdf-stamp-select");
      const wmInput = document.getElementById("pdf-watermark-input");
      const appInput = document.getElementById("pdf-form-applicant");
      const deptInput = document.getElementById("pdf-form-dept");
      const stampBadge = document.getElementById("pdf-stamp-badge");
      const wmLayer = document.getElementById("pdf-watermark-layer");
      const formStatus = document.getElementById("pdf-form-status");

      if (stampBadge && stampSel) stampBadge.textContent = stampSel.value;
      if (wmLayer && wmInput) wmLayer.textContent = wmInput.value;
      const appVal = (appInput?.value || "").trim();
      const deptVal = (deptInput?.value || "").trim();
      const extractedInputs = Array.from(document.querySelectorAll("#pdf-form-extracted input[data-pdf-form-field]"));
      const hasExtracted = extractedInputs.length > 0;
      const hasNamedValues = appVal !== "" || deptVal !== "";
      const hasFormValues = hasNamedValues || extractedInputs.some((input) => (input.value || "").trim() !== "");
      const gridVisible = !document.getElementById("pdf-acroform-grid")?.hidden;
      if (hasFormValues && !gridVisible) setPdfFormVisibility(true);
      if (formStatus) {
        if (hasFormValues || gridVisible) {
          if (hasNamedValues) {
            const extraSuffix = hasExtracted ? " / 추가 필드 " + extractedInputs.length + "개" : "";
            formStatus.textContent =
              "양식 반영 완료 · 신청인: " + appVal + " / 부서: " + deptVal + extraSuffix + " / 회전: " + getPdfRotationDeg() + "°";
          } else if (hasExtracted) {
            formStatus.textContent =
              "양식 반영 완료 · 양식 필드 " + extractedInputs.length + "개 / 회전: " + getPdfRotationDeg() + "°";
          } else {
            formStatus.textContent = "적용 완료 · 회전: " + getPdfRotationDeg() + "°";
          }
        } else {
          formStatus.textContent = "적용 완료 · 회전: " + getPdfRotationDeg() + "°";
        }
      }
      host.__CONSORSOFFICE_PDF_WINDOW_SPLIT__?.syncMirrors?.();
    }

    function syncSplitComparePane(stage) {
      host.__CONSORSOFFICE_SPLIT_COMPARE__?.syncSplitComparePane?.(document, stage, {
        getActiveModule, getActiveSheetName, getWindowBridge,
        sheetDataStore, parseCellRefParts, slideDeckState,
        extractEditableDocumentText, isNonParagraphStudioContainer,
      });
    }

    function captureWorkspaceViewState() {
      const stage = document.querySelector(".canvas-stage");
      const slideStage = document.getElementById("slide-stage-box");
      const slideScale = Number.parseFloat(slideStage?.style?.getPropertyValue?.("--slide-scale") || "");
      const canvasZoom = getActiveModule() === "SLIDE"
        ? (slideScale > 0 ? Math.round(slideScale * 100) + "%" : "")
        : (stage?.style?.zoom || "");
      return {
        canvasZoom,
        canvasSplit: stage?.dataset?.splitView || "",
      };
    }

    function restoreWorkspaceViewState(viewState, mod = getActiveModule()) {
      if (!viewState) return;
      const stage = document.querySelector(".canvas-stage");
      const slideStage = document.getElementById("slide-stage-box");
      if (stage) {
        stage.style.zoom = "";
        syncDatasetFlag(stage, "splitView", viewState.canvasSplit || "");
        syncSplitComparePane(stage);
      }
      if (slideStage) {
        slideStage.style.zoom = "";
        slideStage.style.removeProperty("--slide-scale");
        slideStage.style.transform = "";
      }
      const zoomText = viewState.canvasZoom || "100%";
      if (mod === "SLIDE") {
        const factor = Number.parseInt(zoomText, 10) / 100;
        if (slideStage && factor > 0 && factor !== 1) {
          slideStage.style.setProperty("--slide-scale", String(factor));
          slideStage.style.transform = `scale(${factor})`;
        }
      } else if (stage) {
        stage.style.zoom = viewState.canvasZoom || "";
      }
      const zoomLabel = document.getElementById("status-zoom-label");
      if (zoomLabel) zoomLabel.textContent = zoomText;
      const zoomSlider = document.getElementById("status-zoom-slider");
      host.__CONSORSOFFICE_ZOOM_RANGE__.syncSlider(zoomSlider, getActiveModule());
      if (zoomSlider) zoomSlider.value = String(Number.parseInt(zoomText, 10) || 100);
    }

    const navPane = host.__CONSORSOFFICE_DOC_NAV_PANE__.createDocNavPane({
      document,
      sheetDataStore,
      slideDeckState,
      sheetController,
      getActiveSheetName,
      getActiveSlideIndex,
      switchToSlideIndex,
      getPdfOutlines: () => pdfOutlines,
      isExcludedDocNode: (node) => isExcludedNavSearchNode(node),
    });

    function renderModuleOutline(mod) {
      navPane.renderModuleOutline(mod);
    }

    function resetOutlineState() {
      navPane.resetOutlineState?.();
    }

    const tools = host.__CONSORSOFFICE_CREATE_WORKSPACE_TOOLS__(deps, {
      saveActiveDocTabState,
      ensureDefaultDocTabStore,
      getFocusedDocBlock,
      computeDocTableSummary,
      syncActiveSlideDomStylesToDeck,
      renderSlideDeck,
      applyPdfStudioFormState,
      pdfIndexScrubFields,
      renderModuleOutline,
    });
    host.__CONSORSOFFICE_MODULE_FIND_HOOKS__ = {
      getSlideDeck: () => slideDeckState,
      getSlideIndex: deps.getActiveSlideIndex,
      switchSlide: switchToSlideIndex,
      renderSlideDeck,
      getPdfPages: () => pdfPages,
      getPdfCurrentPage: () => pdfCurrentPage,
      goToPdfPage,
    };

    function syncBtnPressed(id, on) {
      const btn = document.getElementById(id);
      if (!btn) return;
      btn.classList.toggle("active", on);
      btn.setAttribute("aria-pressed", on ? "true" : "false");
    }

    function setElField(id, prop, val) {
      const el = document.getElementById(id);
      if (el) el[prop] = val;
    }

    function syncDocChromeAfterRestore(mod, editor) {
      const flavor = mod === "DOC" && editor?.dataset?.eoDocFlavor === "pages" ? "pages" : "";
      deps.getDocRuns?.()?.syncStyleOptions?.(mod, flavor);
      const defaultRole = mod === "HWP" ? "바탕글" : flavor === "pages" ? "본문" : "표준";
      const roleVal = editor?.dataset?.styleRole && (mod === "HWP" ? editor.dataset.styleRole === "바탕글" : flavor === "pages" ? editor.dataset.styleRole === "본문" : editor.dataset.styleRole === "표준") ? editor.dataset.styleRole : defaultRole;
      setElField("doc-style-role-badge", "textContent", roleVal);
      setElField("doc-style-select", "value", roleVal);
      host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(document.getElementById("doc-style-select"));
      const fontVal = editor?.style?.fontFamily || (mod === "HWP" ? "함초롬바탕" : "맑은 고딕");
      setElField("doc-font-select", "value", fontVal);
      setElField("doc-style-font-badge", "textContent", fontVal);
      // Without a selection the controls show the document-level values; a selection shows its paragraph (doc-runs-ui).
      const alignMode = editor?.style?.textAlign || (mod === "HWP" ? "justify" : "left");
      ["left", "center", "right", "justify", "distribute", "divide"].forEach((m) =>
        syncBtnPressed("btn-align-" + m, m === alignMode)
      );
      const parsedRoot = host.__CONSORSOFFICE_DOC_LINE_SPACING__?.parseMultipleCss?.(editor?.style?.lineHeight || "");
      const rootLine = parsedRoot !== null && parsedRoot !== undefined ? Math.round(parsedRoot * 100) : Math.round(Number.parseFloat(editor?.style?.lineHeight || "") * 100);
      deps.getDocRuns?.()?.showLineSpacing(rootLine > 0 ? rootLine : (mod === "HWP" ? 160 : 108));
      [
        ["btn-toggle-ctrl-marks", "showCtrlMarks"],
        ["btn-toggle-para-marks", "showParaMarks"],
      ].forEach(([id, key]) => syncBtnPressed(id, editor?.dataset?.[key] === "true"));
      const isGrid = Boolean(editor?.classList?.contains("manuscript-grid"));
      syncBtnPressed("btn-toggle-doc-grid", isGrid);
      document.getElementById("hwp-manuscript-preview")?.classList.toggle("manuscript-grid", isGrid);
      activeDocBlockEl = null;
      syncDocStyleBarFromTarget(editor ? getFocusedDocBlock(editor) : null);
      computeDocTableSummary();
      tools.computeSmartStats();
      host.__CONSORSOFFICE_DOC_NOTES_API__?.syncAll?.();
    }

    function restoreDocTabState(mod) {
      if (mod !== "DOC" && mod !== "HWP") return;
      ensureDefaultDocTabStore();
      const saved = docTabStore[mod];
      if (!saved) return;
      const editor = document.getElementById("doc-editor");
      if (editor) {
        if (editor.dataset?.eoHfEdit) host.__CONSORSOFFICE_DOC_PAGE_FRAME__?.endEdit?.();
        restoreDomChildren(editor, saved.editorNodes || [], document);
        releaseDocImageUrls(editor);
        applyDocLayoutStyle(editor, saved.layoutStyle);
      }
      syncDocChromeAfterRestore(mod, editor);
    }

    function applyRemoteDocTab(docTab, patchNodes) {
      if (!docTab || typeof docTab !== "object") return false;
      docTabStore.DOC = structuredClone(docTab);
      const editor = document.getElementById("doc-editor");
      if (editor) {
        if (typeof patchNodes === "function") patchNodes(editor, docTab.editorNodes || []);
        else restoreDomChildren(editor, docTab.editorNodes || [], document);
        releaseDocImageUrls(editor);
        applyDocLayoutStyle(editor, docTab.layoutStyle);
      }
      syncDocChromeAfterRestore("DOC", editor);
      const stage = document.querySelector(".canvas-stage");
      if (stage?.dataset?.splitView === "true") syncSplitComparePane(stage);
      renderModuleOutline("DOC");
      return true;
    }

    const STUDIO_CONTAINER_CLASSES = [
      "eo-hwp-header",
      "eo-doc-toc",
      "eo-doc-notes",
      "eo-doc-footnote",
      "eo-process-flow",
      "eo-criteria-panel",
    ];

    // Non-body chrome excluded from Navigation Pane `결과` search without skipping `<table>` cells.
    function isExcludedNavSearchNode(el) {
      if (el?.nodeType !== 1) return false;
      const tag = (el.tagName || "").toUpperCase();
      if (tag === "FOOTER" || tag === "SVG" || el.id === "hwp-manuscript-preview") return true;
      if (el.classList?.contains("doc-table-toolbar") || el.classList?.contains("doc-warp-layer") || el.classList?.contains("eo-note-ref") || el.classList?.contains("eo-doc-note-num")) return true;
      return el.dataset?.eoComments !== undefined || el.dataset?.eoNotes !== undefined || el.dataset?.eoHf !== undefined;
    }

    function isNonParagraphStudioContainer(el) {
      if (el?.nodeType !== 1) return false;
      if (isExcludedDocChromeElement(el)) return true;
      if (el.dataset?.eoNotes !== undefined || el.dataset?.eoComments !== undefined) return true;
      const tag = (el.tagName || "").toUpperCase();
      if (tag === "HEADER" || tag === "NAV" || tag === "ASIDE") return true;
      return STUDIO_CONTAINER_CLASSES.some((cls) => el.classList?.contains(cls));
    }

    function findEditableDocBlock(node, docEditor) {
      if (!node || !docEditor) return null;
      let cur = node.nodeType === 1 ? node : node.parentElement;
      let candidateLi = null;
      while (cur && cur !== docEditor) {
        if (!candidateLi && (cur.tagName || "").toUpperCase() === "LI") {
          candidateLi = cur;
        }
        if (cur.parentElement === docEditor) {
          if (cur.classList?.contains("eo-criteria-panel")) return candidateLi;
          return isNonParagraphStudioContainer(cur) ? null : candidateLi || cur;
        }
        cur = cur.parentElement;
      }
      return null;
    }

    function getFocusedDocBlock(docEditor) {
      if (!docEditor) return null;
      const sel = host.getSelection ? host.getSelection() : null;
      if (sel?.anchorNode) {
        const block = findEditableDocBlock(sel.anchorNode, docEditor);
        if (block) {
          activeDocBlockEl = block;
          return block;
        }
      }
      if (
        activeDocBlockEl &&
        docEditor.contains(activeDocBlockEl) &&
        !isNonParagraphStudioContainer(activeDocBlockEl)
      ) {
        return activeDocBlockEl;
      }
      const children = Array.from(docEditor.children || []);
      const firstBlock = children.find((el) => !isNonParagraphStudioContainer(el));
      return firstBlock || docEditor;
    }

    function appendDocTableRow() {
      const tbody = document.getElementById("doc-table-body");
      if (!tbody) return;
      const tr = document.createElement("tr");
      const tdDept = document.createElement("td");
      tdDept.textContent = "신규 사업부";
      const tdOwner = document.createElement("td");
      tdOwner.textContent = "담당 연구원";
      const tdAmount = document.createElement("td");
      tdAmount.dataset.docNum = "150";
      tdAmount.textContent = "150";
      tr.appendChild(tdDept);
      tr.appendChild(tdOwner);
      tr.appendChild(tdAmount);
      const sumRow = document.getElementById("doc-table-sum-row");
      if (sumRow) {
        sumRow.before(tr);
      } else {
        tbody.appendChild(tr);
      }
      computeDocTableSummary();
      tools.computeSmartStats();
    }

    function docEffectMailMerge(docEditor, _summary, options) {
      const values = options?.mailMergeValues;
      if (values && typeof values === "object") tools.mergeTokensInDom(docEditor, values, options?.mailMergeRunOptions);
    }

    function docEffectHwpHeader(docEditor, summary) {
      const hdr = docEditor.querySelector(".eo-hwp-header") || document.createElement("header");
      hdr.className = "eo-hwp-header";
      hdr.dataset.hwpHeader = "true";
      const titleP = document.createElement("p");
      titleP.textContent = "행정기관 공문서 표제부 및 결재선 (" + summary + ")";
      const lineP = document.createElement("p");
      lineP.textContent = "[결재: 담당 / 팀장 / 과장 / 실장]";
      hdr.replaceChildren(titleP, lineP);
      if (hdr.parentElement) return;
      const firstChild = docEditor.childNodes?.[0];
      if (firstChild && typeof firstChild.before === "function") firstChild.before(hdr);
      else docEditor.appendChild(hdr);
    }

    function docEffectHwpField(docEditor, summary) {
      const rowP = document.createElement("p");
      rowP.className = "eo-hwp-field-row";
      const span = document.createElement("span");
      span.className = "eo-hwp-field";
      span.dataset.hwpField = "true";
      span.textContent = "[누름틀 입력: {{성명}} / {{기관명}}]";
      rowP.appendChild(span);
      rowP.appendChild(document.createTextNode(" (" + summary + ")"));
      insertBeforePageLayer(docEditor, rowP);
    }

    const DOC_MODULE_EFFECTS = {
      "doc-mod-mailmerge": docEffectMailMerge,
      "hwp-mod-header": docEffectHwpHeader,
      "hwp-mod-field": docEffectHwpField,
    };

    function applyDocModuleSpecificDomEffect(cmdId, docEditor, execRes, options) {
      if (!docEditor) return false;
      if (!Object.hasOwn(DOC_MODULE_EFFECTS, cmdId)) return false;
      DOC_MODULE_EFFECTS[cmdId](docEditor, execRes?.summary || cmdId, options);
      return true;
    }

    return {
      setActiveDocBlock,
      syncDocStyleBarFromTarget,
      saveDocTabStateForModule,
      saveActiveDocTabState,
      markActiveDocTabStale,
      ensureDefaultDocTabStore,
      restoreDocTabState,
      applyRemoteDocTab,
      findEditableDocBlock,
      getFocusedDocBlock,
      computeDocTableSummary,
      appendDocTableRow,
      applyDocModuleSpecificDomEffect,
      syncActiveSlideDomStylesToDeck,
      applySlideDomStyles,
      renderSlideDeck,
      switchToSlideIndex,
      capturePdfStudioState,
      restorePdfStudioState,
      applyPdfStudioFormState,
      getPdfPages: () => pdfPages,
      getPdfCurrentPage: () => pdfCurrentPage,
      goToPdfPage,
      togglePdfFormPanel,
      openPdfHighlightDialog,
      applyPdfHighlight,
      syncSplitComparePane,
      captureWorkspaceViewState,
      restoreWorkspaceViewState,
      renderModuleOutline,
      resetOutlineState,
      ...tools,
    };
  }

  host.__CONSORSOFFICE_CREATE_WORKSPACE_PANELS__ = createWorkspacePanels;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);

