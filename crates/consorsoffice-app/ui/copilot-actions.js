// ConsorsOffice 코파일럿 문서·HWP·시트·슬라이드·BASE·보드·PDF 편집 연산 실행기 및 되돌리기 그룹 관리기 (PD-268, PD-407).

(function (host) {
  "use strict";

  const MAX_CONTEXT_CELLS = 512;
  const MAX_LARGE_SHEET_SELECTION_CELLS = 64;
  // Unicode Tag block U+E0000..=U+E007F (surrogate pairs) and BiDi override/isolate controls.
  const SMUGGLING_CHARS_RE = /(?:\uDB40[\uDC00-\uDC7F]|[\u202A-\u202E\u2066-\u2069])/g;

  function stripSmugglingChars(text) {
    const str = String(text ?? "");
    return SMUGGLING_CHARS_RE.test(str) ? str.replace(SMUGGLING_CHARS_RE, "") : str;
  }

  function normalizeCssColorToken(raw) {
    const s = String(raw || "").trim().toLowerCase().replace(/\s+/g, "");
    if (!s) return "";
    if (s === "white" || s === "#fff" || s === "#ffffff" || s === "rgb(255,255,255)") return "#ffffff";
    if (s === "transparent" || s === "rgba(0,0,0,0)") return "transparent";
    return s;
  }

  function isHiddenInlineElement(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.hidden === true) return true;
    const st = el.style || {};
    const disp = String(st.display || "").trim().toLowerCase();
    if (disp === "none") return true;
    const vis = String(st.visibility || "").trim().toLowerCase();
    if (vis === "hidden" || vis === "collapse") return true;
    if (st.opacity !== undefined && st.opacity !== "") {
      const opNum = Number.parseFloat(String(st.opacity));
      if (Number.isFinite(opNum) && opNum <= 0) return true;
    }
    const fsRaw = String(st.fontSize || "").trim().toLowerCase();
    if (fsRaw) {
      const fsMatch = /^(-?\d+(?:\.\d+)?|\.\d+)\s*([a-z%]*)$/.exec(fsRaw);
      if (fsMatch) {
        const fsNum = Number.parseFloat(fsMatch[1]);
        const unit = fsMatch[2];
        if (Number.isFinite(fsNum) && (fsNum <= 0 || ((unit === "px" || unit === "pt") && fsNum < 1))) return true;
      }
    }
    const fg = normalizeCssColorToken(st.color);
    const bg = normalizeCssColorToken(st.backgroundColor);
    if (fg && bg && fg === bg && fg !== "transparent") return true;
    if (fg === "#ffffff" && (!bg || bg === "#ffffff" || bg === "transparent")) return true;
    return false;
  }

  function hasSuspiciousDocDescendants(root) {
    const stack = [...(root?.childNodes || [])];
    while (stack.length > 0) {
      const node = stack.pop();
      if (!node) continue;
      if (node.nodeType === 8) return true;
      if (node.nodeType === 1) {
        if (isHiddenInlineElement(node)) return true;
        const kids = node.childNodes;
        if (kids && kids.length > 0) {
          for (let i = 0; i < kids.length; i += 1) stack.push(kids[i]);
        }
      }
    }
    return false;
  }

  function stripHiddenDocNodes(root) {
    const kids = Array.from(root?.childNodes || []);
    for (const node of kids) {
      if (!node) continue;
      if (node.nodeType === 8 || (node.nodeType === 1 && isHiddenInlineElement(node))) {
        if (typeof node.remove === "function") node.remove();
        else if (root.removeChild) root.removeChild(node);
        continue;
      }
      if (node.nodeType === 1 && node.childNodes?.length) {
        stripHiddenDocNodes(node);
      }
    }
    return root;
  }

  function sanitizeBlockForContext(block, docHtml) {
    if (!block) return "";
    let target = block;
    if (typeof block.cloneNode === "function" && hasSuspiciousDocDescendants(block)) {
      target = stripHiddenDocNodes(block.cloneNode(true));
    }
    const raw = docHtml ? docHtml.serializeBlockForContext(target) : String(target.textContent || "").trim();
    return stripSmugglingChars(raw);
  }
  // The engine puts this many paragraphs in the prompt (`MAX_PROMPT_DOC_PARAGRAPHS`) and answers for the same limit.
  const MAX_CONTEXT_PARAGRAPHS = 200;
  // A selection command on a later block is sent with empty entries up to it (the engine reads 2,048 at most).
  const MAX_COMMAND_BLOCK_INDEX = 2047;
  const SURROUNDING_PARAGRAPH_WINDOW = 16;
  const MAX_SLIDES = 256;
  const MAX_CONTEXT_TEXT_CHARS = 24000;
  // A paragraph a selection command works on is sent whole up to one code point past the engine's 24 KiB context
  // (`MAX_PROMPT_CONTEXT_BYTES`): a longer one is cut here, stays over the limit, and the engine refuses the command.
  const MAX_COMMAND_SPAN_CHARS = 24 * 1024 + 1;
  const MAX_OPERATIONS = 64;
  const MAX_WRITE_CELLS = 1024;
  const MAX_RANGE_CELLS = 4096;

  const compareCoordEntries = (a, b) => a.row - b.row || a.col - b.col;
  const formatSelectionA1 = (rg, colName) => (
    !rg || !Number.isInteger(rg.r1) || !Number.isInteger(rg.c1)
      ? "A1"
      : colName(rg.c1) + rg.r1 + (rg.r1 === rg.r2 && rg.c1 === rg.c2 ? "" : ":" + colName(rg.c2) + rg.r2)
  );
  const docBlocksOf = (editor) => host.__CONSORSOFFICE_COPILOT_DOC_HTML__?.docBlocksOf
    ? host.__CONSORSOFFICE_COPILOT_DOC_HTML__.docBlocksOf(editor)
    : Array.from(editor?.querySelectorAll("p, h1, h2, h3, h4, ul, ol, blockquote, table") || [])
      .filter((el) => el.parentElement === editor && !el.hidden && !el.classList.contains("manuscript-notice"));
  const buildDocBlockElement = (document, item) => {
    if (host.__CONSORSOFFICE_COPILOT_DOC_HTML__?.buildDocBlockElement) return host.__CONSORSOFFICE_COPILOT_DOC_HTML__.buildDocBlockElement(document, item);
    const p = document.createElement("p");
    p.textContent = String(item?.text ?? item ?? "");
    return p;
  };
  const createFallbackExtOps = () => ({
    getEmbedHwpHost: () => null, getHwpSnapshot: () => null, refreshHwpSnapshot: async () => null,
    canUndoHwpSync: () => false, getHwpSelectionLabel: () => "", getHwpCommandTarget: () => null,
    extractHwpContextAsync: async () => ({ selection: {}, context: {} }), extractPdfContext: () => ({ pageCount: 0, text: "" }),
  });

  function createCopilotActions(deps) {
    const {
      document, invokeIpc, sheetDataStore, sheetRowCounts, slideDeckState, getActiveModule,
      getActiveSheetName, getActiveSlideIndex, getSheetController, getWorkspacePanels, getPdfEdit,
      activatePane, captureWorkspaceSnapshot, restoreWorkspaceSnapshot, commitDeferredUndoSnapshot, performWorkspaceUndo,
      getHistoryMutationEpoch, beginHistoryGroup, endHistoryGroup, noteActivity,
      extractEditableDocumentText, localScrubPii, onAiEditCommitted, onAiTurnUndone,
      sheetHistory: injectedSheetHistory, sheetStoreHelpers: injectedSheetStoreHelpers, canAutoScroll,
    } = deps;
    const getSheetHistory = () => injectedSheetHistory || getSheetController?.()?.sheetHistory || null;
    const getSheetStoreHelpers = () => getSheetController?.()?.store || injectedSheetStoreHelpers || null;

    const { colName, parseRef, refOf } = host.__CONSORSOFFICE_SHEET_REFS__;
    const { clipCodePoints } = host.__CONSORSOFFICE_COPILOT_TEXT__;
    const docHtml = host.__CONSORSOFFICE_COPILOT_DOC_HTML__ || null;
    const sheetOps = host.__CONSORSOFFICE_COPILOT_SHEET_OPS__ || null;
    const editMode = host.__CONSORSOFFICE_COPILOT_EDIT_MODE__;
    const extOps = typeof host.__CONSORSOFFICE_CREATE_COPILOT_EXT_OPS__ === "function"
      ? host.__CONSORSOFFICE_CREATE_COPILOT_EXT_OPS__(deps)
      : createFallbackExtOps();
    const slideRead = host.__CONSORSOFFICE_COPILOT_SLIDE_READ__.createSlideReader({ slideDeckState, getWorkspacePanels, getActiveSlideIndex });
    const pdfOps = host.__CONSORSOFFICE_COPILOT_PDF_OPS__?.createPdfOps?.({
      document, getWorkspacePanels, getPdfRotationDeg: deps.getPdfRotationDeg, applyPdfRotationDom: deps.applyPdfRotationDom,
    }) || null;
    let lastUndoEntry = null;
    let activeRun = null;
    const idleWaiters = [];
    // 연출이 끝날 때까지 기다리는 약속(자동 저장과 창 닫기가 임시로 쓴 글을 읽지 않게 한다).
    const whenIdle = () => (activeRun === null ? Promise.resolve() : new Promise((resolve) => idleWaiters.push(resolve)));
    function endRun() {
      activeRun = null;
      for (const resolve of idleWaiters.splice(0)) resolve();
    }

    // 접근성: 움직임 줄이기를 켠 사용자에게는 포인터·타이핑 연출 없이 바로 적용한다.
    const isReducedMotion = () => host.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches === true;
    const preview = host.__CONSORSOFFICE_CREATE_COPILOT_PREVIEW__({
      document, win: host, docBlocksOf, slideDeckState, getActiveSlideIndex, sheetDataStore, getActiveSheetName, getSheetController, extOps, pdfOps,
    });
    const cursorApi = host.__CONSORSOFFICE_COPILOT_CURSOR__;
    let presenceCursorHook = null;
    const onPresenceCursor = (cursor) => { presenceCursorHook?.(cursor); };
    const performer = host.__CONSORSOFFICE_CREATE_COPILOT_PERFORMER__({
      document, win: host, docBlocksOf, getWorkspacePanels, slideDeckState,
      getActiveSlideIndex, getActiveSheetName, getSheetController,
      blockText: preview.blockText, isReducedMotion, onPresenceCursor,
      createCursor: () => cursorApi.createCopilotCursor({ document, win: host }),
      createTypist: host.__CONSORSOFFICE_COPILOT_TYPING__.createTypist,
      hwpApi: { isEmbed: () => Boolean(extOps.getEmbedHwpHost()), frame: extOps.getHwpFrame, paragraphRect: extOps.hwpParagraphRect },
      boardApi: { existing: extOps.boardExistingFrames, frames: extOps.boardNewFrames },
      goToPdfPage: (page) => extOps.locatePdfTarget({ page }),
    });
    function serializeDocBlockNode(el) {
      if (!el) return null;
      const utils = host.__CONSORSOFFICE_SHEET_UTILS__;
      if (typeof utils?.serializeDomChildren === "function" && typeof document?.createElement === "function") {
        const holder = document.createElement("div");
        if (typeof el.cloneNode === "function") {
          holder.appendChild(el.cloneNode(true));
          const list = utils.serializeDomChildren(holder);
          if (list.length > 0) return list[0];
        }
      }
      return {
        t: "el",
        tag: String(el.tagName || "p").toLowerCase(),
        children: [{ t: "text", v: String(el.textContent || "") }],
      };
    }

    function collectDocDeltaIndices(mod, operations, existingBlocks, tracking = false) {
      if (mod !== "DOC" || !Array.isArray(operations) || operations.length === 0) return null;
      const existingLen = Array.isArray(existingBlocks) ? existingBlocks.length : 0;
      const singleEmptyBlock = !tracking && existingLen === 1 && String(existingBlocks[0]?.textContent || "").trim() === "";
      const indexSet = new Set();
      let appendCount = 0;
      let sawPrecedingOp = false;
      let sawNonAppendOp = false;
      for (const op of operations) {
        const kind = String(op?.op || op?.type || op?.kind || "").trim();
        if (kind === "doc.scrub_pii") return null;
        if (tracking && (kind === "doc.replace_paragraphs" || kind === "doc.append")) return null;
        if (kind === "doc.replace_span" || kind === "doc.table_patch_rows") {
          const idx = Number(op?.index);
          if (!Number.isInteger(idx) || idx < 0 || idx >= existingLen) return null;
          indexSet.add(idx);
          sawNonAppendOp = true;
        } else if (kind === "doc.suggest_redline" || kind === "doc.add_comment") {
          const idx = Number(op?.paragraphIndex ?? op?.index);
          if (!Number.isInteger(idx) || idx < 0 || idx >= existingLen) return null;
          indexSet.add(idx);
          sawNonAppendOp = true;
        } else if (kind === "doc.replace_paragraphs" && Array.isArray(op.replacements)) {
          for (const rep of op.replacements) {
            const idx = Number(rep?.index);
            if (!Number.isInteger(idx) || idx < 0 || idx >= existingLen) return null;
            indexSet.add(idx);
          }
          sawNonAppendOp = true;
        } else if (kind === "doc.replace_paragraphs") {
          const start = Number.isInteger(op.startIndex) ? Math.max(0, op.startIndex) : 0;
          const end = Number.isInteger(op.endIndex) ? Math.min(Math.max(0, existingLen - 1), op.endIndex) : Math.max(0, existingLen - 1);
          const items = Array.isArray(op.blocks) ? op.blocks : Array.isArray(op.paragraphs) ? op.paragraphs : op.text !== undefined ? [op.text] : [];
          if (existingLen === 0 || items.length !== (end - start + 1)) return null;
          for (let i = start; i <= end; i += 1) indexSet.add(i);
          sawNonAppendOp = true;
        } else if (kind === "doc.append") {
          if ((singleEmptyBlock && sawPrecedingOp) || sawNonAppendOp) return null;
          const items = Array.isArray(op.blocks) ? op.blocks : Array.isArray(op.paragraphs) ? op.paragraphs : op.text !== undefined ? [op.text] : [];
          const base = singleEmptyBlock ? 0 : existingLen;
          for (let i = 0; i < items.length; i += 1) indexSet.add(base + appendCount + i);
          appendCount += items.length;
        } else {
          return null;
        }
        sawPrecedingOp = true;
      }
      if (indexSet.size === 0 || indexSet.size > 64) return null;
      return Array.from(indexSet).sort((a, b) => a - b);
    }

    function captureDocBlocksAt(indices) {
      const editor = document.getElementById("doc-editor");
      const blocks = docBlocksOf(editor);
      return indices.map((index) => ({
        index,
        node: index < blocks.length ? serializeDocBlockNode(blocks[index]) : null,
      }));
    }

    const ALLOWED_DELTA_BLOCK_TAGS = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "table", "blockquote", "pre", "div"]);

    function buildRestoredDocBlock(spec) {
      if (!spec) return null;
      const utils = host.__CONSORSOFFICE_SHEET_UTILS__;
      if (typeof utils?.restoreDomChildren === "function") {
        const tmp = document.createElement("div");
        utils.restoreDomChildren(tmp, [spec], document);
        if (tmp.firstChild) return tmp.firstChild;
      }
      const rawTag = String(spec.tag || "p").toLowerCase();
      const safeTag = ALLOWED_DELTA_BLOCK_TAGS.has(rawTag) ? rawTag : "p";
      const el = document.createElement(safeTag);
      const txt = Array.isArray(spec.children) ? spec.children.map((c) => String(c?.v ?? "")).join("") : String(spec.v ?? "");
      el.textContent = txt;
      return el;
    }

    function applyDocBlockDeltaNodes(targetBlocks, { truncateFrom = null } = {}) {
      const editor = document.getElementById("doc-editor");
      if (!editor || !Array.isArray(targetBlocks)) return { ok: false, reason: "문서 편집 영역을 찾을 수 없습니다.", beforeBlocks: [] };
      const originalBlocks = docBlocksOf(editor);
      const dedup = new Map();
      for (const item of targetBlocks) {
        if (!item || !Number.isInteger(item.index) || item.index < 0) continue;
        dedup.set(item.index, item.node ?? null);
      }
      if (Number.isInteger(truncateFrom) && truncateFrom >= 0) {
        for (let idx = truncateFrom; idx < originalBlocks.length; idx += 1) {
          if (!dedup.has(idx)) dedup.set(idx, null);
        }
      }
      const sorted = Array.from(dedup.entries())
        .map(([index, node]) => ({ index, node }))
        .sort((a, b) => a.index - b.index);
      const beforeBlocks = sorted.map((item) => ({
        index: item.index,
        node: item.index < originalBlocks.length ? serializeDocBlockNode(originalBlocks[item.index]) : null,
      }));
      // Apply in-place replacements at original indices BEFORE descending removals so removals never shift targets.
      const toReplace = sorted.filter((it) => it.node !== null && it.index < originalBlocks.length);
      const toRemove = sorted.filter((it) => it.node === null && it.index < originalBlocks.length).sort((a, b) => b.index - a.index);
      const toAppend = sorted.filter((it) => it.node !== null && it.index >= originalBlocks.length);
      for (const item of toReplace) {
        const origEl = originalBlocks[item.index];
        const built = buildRestoredDocBlock(item.node);
        if (!built || !origEl || origEl.parentElement !== editor) continue;
        editor.insertBefore(built, origEl);
        origEl.remove?.();
      }
      for (const item of toRemove) {
        const origEl = originalBlocks[item.index];
        if (origEl && origEl.parentElement === editor) origEl.remove?.();
      }
      if (Number.isInteger(truncateFrom) && truncateFrom >= 0) {
        const anchor = truncateFrom > 0 ? originalBlocks[truncateFrom - 1] : null;
        const children = Array.from(editor.children || editor.childNodes || []);
        const startPos = anchor ? children.indexOf(anchor) + 1 : 0;
        if (startPos >= 0 && (!anchor || startPos > 0)) {
          for (let i = children.length - 1; i >= startPos; i -= 1) {
            const extra = children[i];
            if (extra && extra.parentElement === editor) extra.remove?.();
          }
        }
      }
      for (const item of toAppend) {
        const built = buildRestoredDocBlock(item.node);
        if (built) editor.appendChild(built);
      }
      return { ok: true, beforeBlocks };
    }
    host.__CONSORSOFFICE_DOC_BLOCK_DELTA_APPLY__ = (record) => {
      if (!record || record.kind !== "doc-blocks" || !Array.isArray(record.blocks)) return null;
      const editor = document.getElementById("doc-editor");
      if (!editor || editor.getAttribute?.("contenteditable") === "false") return null;
      const res = applyDocBlockDeltaNodes(record.blocks, { truncateFrom: record.truncateFrom ?? null });
      if (!res.ok) return null;
      host.__CONSORSOFFICE_DOC_NOTES_API__?.syncAll?.();
      host.__CONSORSOFFICE_COPILOT_INLINE__?.markPagesLossDirty?.(document);
      const panels = getWorkspacePanels();
      panels?.saveActiveDocTabState?.();
      panels?.computeSmartStats?.();
      panels?.renderModuleOutline?.(record.module || "DOC");
      noteActivity?.();
      return { kind: "doc-blocks", module: record.module || "DOC", blocks: res.beforeBlocks };
    };

    function recordCommittedAiTurn(beforeSnap, turnId, mod, locations, { sheetDeltaRecord = null, docBlockDelta = null } = {}) {
      if (sheetDeltaRecord) {
        const epochAfter = getHistoryMutationEpoch?.();
        lastUndoEntry = { turnId, sheetDeltaRecord, epoch: epochAfter };
        onAiEditCommitted?.({ module: mod, turnId, locations: locations || [], sheetDeltaRecord, epochAfter });
        return;
      }
      if (docBlockDelta) {
        if (beforeSnap) {
          commitDeferredUndoSnapshot(beforeSnap, { actor: "ai", turnId });
        } else {
          commitDeferredUndoSnapshot({
            kind: "doc-blocks",
            module: docBlockDelta.module || "DOC",
            blocks: docBlockDelta.beforeBlocks,
            ...(Number.isInteger(docBlockDelta.truncateFrom) ? { truncateFrom: docBlockDelta.truncateFrom } : {}),
          }, { actor: "ai", turnId });
        }
        const epochAfter = getHistoryMutationEpoch?.();
        lastUndoEntry = { turnId, snapshot: beforeSnap || null, docBlockDelta, epoch: epochAfter };
        onAiEditCommitted?.({ module: mod, turnId, locations: locations || [], docBlockDelta, epochAfter });
        return;
      }
      commitDeferredUndoSnapshot(beforeSnap, { actor: "ai", turnId });
      const epochAfter = getHistoryMutationEpoch?.();
      lastUndoEntry = { turnId, snapshot: beforeSnap, epoch: epochAfter };
      onAiEditCommitted?.({ module: mod, turnId, locations: locations || [], beforeSnapshot: beforeSnap, afterSnapshot: captureWorkspaceSnapshot(false), epochAfter });
    }
    const realTurn = host.__CONSORSOFFICE_COPILOT_REAL_TURN__.createRealPerformance({
      ...deps, document, performer, docBlocksOf, blockText: preview.blockText, buildDocBlockElement, onPresenceCursor,
      isInstantApply: deps.isInstantApply,
      canAutoScroll,
      isEmbedHwp: () => Boolean(extOps.getEmbedHwpHost()),
      hwpApi: { frame: extOps.getHwpFrame, paragraphRect: extOps.hwpParagraphRect, paragraphInfo: extOps.hwpParagraphInfo, previewText: extOps.previewHwpText },
      applyHwpOperations: (ops) => extOps.applyHwpOperations(ops),
      boardApi: { existing: extOps.boardExistingFrames, frames: extOps.boardNewFrames },
      createCursor: () => cursorApi.createCopilotCursor({ document, win: host }),
      applyOperations: (...args) => applyOperations(...args),
      commit: (beforeSnap, turnId, mod, locations, commitOpts) => {
        if (mod === "HWP" && extOps.getEmbedHwpHost()) {
          const undoSteps = Number.isInteger(commitOpts?.hwpUndoSteps) && commitOpts.hwpUndoSteps > 0 ? commitOpts.hwpUndoSteps : 1;
          const afterGeneration = extOps.getHwpSnapshot?.()?.documentGeneration;
          lastUndoEntry = {
            turnId,
            hwpEmbed: true,
            afterGeneration,
            undoSteps,
          };
          onAiEditCommitted?.({
            module: "HWP",
            turnId,
            locations: locations || [],
            hwpEmbed: true,
            afterGeneration,
            undoSteps,
          });
        } else if (commitOpts?.pendingSheetStep && getSheetHistory()) {
          const sc = getSheetController();
          const activeSh = getActiveSheetName();
          if (sc && activeSh) sheetDataStore[activeSh] = sc.snapshotDomSheetCells();
          const sheetDeltaRecord = getSheetHistory().commit(commitOpts.pendingSheetStep, {
            meta: { actor: "ai", turnId },
          });
          if (sheetDeltaRecord) {
            recordCommittedAiTurn(beforeSnap, turnId, mod, locations, { sheetDeltaRecord });
          } else {
            const fallbackSnap = beforeSnap || captureWorkspaceSnapshot(false);
            recordCommittedAiTurn(fallbackSnap, turnId, mod, locations);
          }
        } else {
          recordCommittedAiTurn(beforeSnap, turnId, mod, locations);
        }
        noteActivity?.();
      },
      rollbackSheetStep: async (pendingStep, turnId) => {
        const sh = getSheetHistory();
        if (!pendingStep || !sh) return;
        const sc = getSheetController();
        const activeSh = getActiveSheetName();
        if (sc && activeSh) sheetDataStore[activeSh] = sc.snapshotDomSheetCells();
        const committed = sh.commit(pendingStep, { compact: false, meta: { actor: "revert", turnId } });
        if (committed && typeof performWorkspaceUndo === "function") {
          await performWorkspaceUndo();
        }
      },
      setActiveRun: (run) => { activeRun = run; },
      endRun,
    });

    function getSelectionLabel(mod = getActiveModule()) {
      if (mod === "SHEET") {
        const sc = getSheetController();
        return sc ? formatSelectionA1(sc.getSelectionRange?.(), colName) : "A1";
      }
      if (mod === "SLIDE") {
        return "슬라이드 " + (getActiveSlideIndex() + 1);
      }
      if (mod === "BASE" || mod === "BOARD") {
        const bbHost = host.__CONSORSOFFICE_BASE_BOARD_HOST__;
        if (bbHost?.getCopilotSelectionLabel) return bbHost.getCopilotSelectionLabel(mod) || "";
        return bbHost?.extractCopilotContext?.(mod)?.selection?.range || "";
      }
      if (mod === "HWP" && extOps.getEmbedHwpHost()) {
        return extOps.getHwpSelectionLabel();
      }
      if (mod === "DOC" || mod === "HWP") {
        const sel = host.getSelection?.();
        const editor = document.getElementById("doc-editor");
        if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
          const range = sel.getRangeAt(0);
          if (editor && editor.contains(range.commonAncestorContainer)) {
            const txt = String(range.toString?.() || "").trim();
            if (txt) return "선택 텍스트 " + Math.min(Array.from(txt).length, 999) + "자";
          }
        }
      }
      return "";
    }

    function freezeSheetSelection() {
      if (sheetOps?.freezeSelection) {
        return sheetOps.freezeSelection(getActiveSheetName(), getSheetController());
      }
      return { sheet: getActiveSheetName(), range: getSelectionLabel("SHEET") || "A1" };
    }

    function parseSelectionBounds(rangeStr) {
      const clean = String(rangeStr || "").trim();
      if (!clean) return null;
      const parts = clean.split(":");
      if (parts.length > 2) return null;
      const p1 = parseRef(parts[0]);
      const p2 = parts.length === 2 ? parseRef(parts[1]) : p1;
      if (!p1 || !p2) return null;
      return {
        r1: Math.min(p1.row, p2.row),
        r2: Math.max(p1.row, p2.row),
        c1: Math.min(p1.col, p2.col),
        c2: Math.max(p1.col, p2.col),
      };
    }

    function extractSheetContext(selectionRange) {
      const sc = getSheetController();
      const sheetName = getActiveSheetName();
      if (sc) sheetDataStore[sheetName] = sc.snapshotDomSheetCells();
      const map = sheetDataStore[sheetName] || {};
      const layout = host.__CONSORSOFFICE_SHEET_LAYOUT__;
      const selBounds = parseSelectionBounds(selectionRange);
      const parsed = [];
      let minR = Infinity, maxR = 0, minC = Infinity, maxC = 0;
      for (const coord of Object.keys(map)) {
        const rec = map[coord];
        if (!rec) continue;
        const raw = stripSmugglingChars(rec.formula ? String(rec.formula) : String(rec.value ?? ""));
        const value = stripSmugglingChars(String(rec.value ?? ""));
        if (!raw && !value) continue;
        const parts = parseRef(coord);
        if (!parts) continue;
        // Skip hidden rows & hidden columns so non-visible injected payloads never reach the prompt context (P0-1).
        if (layout?.rowHidden?.(sheetName, parts.row) || layout?.colHidden?.(sheetName, parts.col)) continue;
        if (parts.row < minR) minR = parts.row;
        if (parts.row > maxR) maxR = parts.row;
        if (parts.col < minC) minC = parts.col;
        if (parts.col > maxC) maxC = parts.col;
        const inSel = Boolean(
          selBounds
          && parts.row >= selBounds.r1 && parts.row <= selBounds.r2
          && parts.col >= selBounds.c1 && parts.col <= selBounds.c2,
        );
        parsed.push({ coord: refOf(parts.row, parts.col), row: parts.row, col: parts.col, inSel, raw, value });
      }
      parsed.sort((a, b) => {
        if (a.inSel !== b.inSel) return a.inSel ? -1 : 1;
        return compareCoordEntries(a, b);
      });
      const cells = parsed.slice(0, MAX_CONTEXT_CELLS).map(({ coord, raw, value }) => ({ coord, raw, value }));
      const tabs = Object.keys(sheetDataStore).slice(0, 64);
      const usedRange = maxR >= minR && maxC >= minC ? refOf(minR, minC) + ":" + refOf(maxR, maxC) : "";
      const out = { name: sheetName, cells };
      if (tabs.length > 0) out.tabs = tabs;
      if (usedRange) out.usedRange = usedRange;
      if (parsed.length > cells.length) out.totalCells = parsed.length;
      return out;
    }

    // One entry per block, empty ones included, so that an index in the context is the block index an operation
    // names. Out-of-window sparse slots emit `null` so the engine distinguishes unloaded blocks from genuine blanks.
    function extractDocContext(span) {
      const editor = document.getElementById("doc-editor");
      const blocks = docBlocksOf(editor);
      const winStart = span ? Math.max(0, span.start - SURROUNDING_PARAGRAPH_WINDOW) : 0;
      const winEnd = span
        ? Math.min(blocks.length - 1, MAX_COMMAND_BLOCK_INDEX, span.end + SURROUNDING_PARAGRAPH_WINDOW)
        : -1;
      const lastSent = span ? Math.max(MAX_CONTEXT_PARAGRAPHS - 1, winEnd) : MAX_CONTEXT_PARAGRAPHS - 1;
      const count = Math.min(blocks.length, lastSent + 1);
      const paragraphs = [];
      for (let i = 0; i < count; i += 1) {
        const inSpan = Boolean(span) && i >= span.start && i <= span.end;
        const inWindow = Boolean(span) && i >= winStart && i <= winEnd;
        const limit = inSpan ? MAX_COMMAND_SPAN_CHARS : MAX_CONTEXT_TEXT_CHARS;
        if (inSpan || inWindow || i < MAX_CONTEXT_PARAGRAPHS) {
          const serialized = sanitizeBlockForContext(blocks[i], docHtml);
          paragraphs.push(clipCodePoints(serialized, limit));
        } else {
          paragraphs.push(null);
        }
      }
      let selectedText = "";
      const sel = host.getSelection?.();
      if (sel && sel.rangeCount > 0 && !sel.isCollapsed && editor?.contains(sel.getRangeAt(0).commonAncestorContainer)) {
        selectedText = clipCodePoints(stripSmugglingChars(sel.getRangeAt(0).toString?.() || ""), MAX_CONTEXT_TEXT_CHARS);
      }
      const headingLines = [];
      for (let i = 0; i < blocks.length && headingLines.length < 64; i += 1) {
        const tag = String(blocks[i]?.tagName || "").toUpperCase();
        if (tag === "H1" || tag === "H2" || tag === "H3" || tag === "H4") {
          const title = String(blocks[i].textContent || "").replace(/\s+/g, " ").trim().slice(0, 80);
          if (title) headingLines.push(`[${i}] ${tag} ${title}`);
        }
      }
      const clipBytes = host.__CONSORSOFFICE_COPILOT_TEXT__?.clipUtf8Bytes
        || ((t, maxB) => String(t || "").slice(0, Math.floor(maxB / 3)));
      const outlineSummary = headingLines.length > 0 ? clipBytes(headingLines.join("\n"), 2048) : "";
      return {
        paragraphs,
        selectedText,
        omittedParagraphs: Math.max(0, blocks.length - count),
        ...(outlineSummary ? { outlineSummary } : {}),
        ...(host.__CONSORSOFFICE_COPILOT_INLINE__?.docFlavorMeta?.(document) || {}),
      };
    }

    function blockIndexOf(node, editor) {
      let cur = node && node.nodeType === 1 ? node : node?.parentElement;
      while (cur && cur.parentElement !== editor) cur = cur.parentElement;
      return cur ? docBlocksOf(editor).indexOf(cur) : -1;
    }

    // Where a selection command works: the blocks a text selection in the document touches, or the slide title or
    // body a selection sits in. `null` when there is nothing selected there.
    function getCommandTarget(mod = getActiveModule()) {
      if (mod === "HWP" && extOps.getEmbedHwpHost()) {
        return extOps.getHwpCommandTarget();
      }
      const sel = host.getSelection?.();
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
      const range = sel.getRangeAt(0);
      if (mod === "DOC" || mod === "HWP") {
        const editor = document.getElementById("doc-editor");
        if (!editor || !editor.contains(range.commonAncestorContainer)) return null;
        const first = blockIndexOf(range.startContainer, editor);
        const last = blockIndexOf(range.endContainer, editor);
        if (first < 0 || last < first || last > MAX_COMMAND_BLOCK_INDEX) return null;
        const chars = Array.from(String(range.toString?.() || "").trim()).length;
        return { selection: { range: "선택 텍스트 " + Math.min(chars, 999) + "자", paragraphIndex: first, paragraphEnd: last } };
      }
      if (mod === "SLIDE") {
        for (const [id, slideField] of [["slide-title-zone", "title"], ["slide-lower-zone", "body"]]) {
          if (document.getElementById(id)?.contains(range.commonAncestorContainer)) {
            return { selection: { range: "슬라이드 " + (getActiveSlideIndex() + 1), slideIndex: getActiveSlideIndex(), slideField } };
          }
        }
      }
      return null;
    }

    // 선택 영역 명령 대상의 길이 프레이밍 기반 무손실 지문(재생성 전 변경/삭제 탐지용)을 조립한다.
    function frameTargetSegments(scopeTag, descriptor, segments) {
      let out = `${scopeTag}:${descriptor}|${segments.length}|`;
      for (const seg of segments) { const s = String(seg); out += `${s.length}:${s}|`; }
      return out;
    }

    function collectDocTargetSegments(sel) {
      const [start, end] = [sel?.paragraphIndex, sel?.paragraphEnd];
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || end - start > MAX_COMMAND_BLOCK_INDEX) return null;
      const blocks = docBlocksOf(document.getElementById("doc-editor"));
      if (end >= blocks.length) return null;
      const parts = [];
      for (let idx = start; idx <= end; idx += 1) {
        if (!blocks[idx]) return null;
        parts.push(docHtml ? docHtml.serializeBlockForContext(blocks[idx]) : String(blocks[idx].textContent || "").trim());
      }
      return frameTargetSegments("DOC", `${start}..${end}`, parts);
    }

    function collectHwpTargetSegments(sel) {
      if (!extOps.getEmbedHwpHost()) return collectDocTargetSegments(sel);
      const [start, end] = [sel?.paragraphIndex, sel?.paragraphEnd];
      if (Number.isInteger(start) && Number.isInteger(end)) {
        if (start < 0 || end < start || end - start > MAX_COMMAND_BLOCK_INDEX) return null;
        const snap = extOps.getHwpSnapshot?.();
        if (snap) {
          if (end >= Number(snap.totalParagraphs || 0)) return null;
          const liveParts = [];
          for (let idx = start; idx <= end; idx += 1) {
            const entry = snap.byIndex?.get(idx);
            if (!entry) return typeof sel?.selectedText === "string" ? frameTargetSegments("HWP-TEXT", "sel", [sel.selectedText]) : null;
            liveParts.push(String(entry.text ?? ""));
          }
          return frameTargetSegments("HWP-EMBED", `${start}..${end}`, liveParts);
        }
      }
      return typeof sel?.selectedText === "string" ? frameTargetSegments("HWP-TEXT", "sel", [sel.selectedText]) : null;
    }

    function collectSlideTargetSegments(sel) {
      const [idx, field] = [sel?.slideIndex, sel?.slideField];
      if (!Number.isInteger(idx) || idx < 0 || idx >= slideDeckState.length || (field !== "title" && field !== "body")) return null;
      getWorkspacePanels()?.syncActiveSlideDomStylesToDeck?.();
      const slide = slideDeckState[idx];
      return slide ? frameTargetSegments("SLIDE", `${idx}:${field}`, [(field === "title" ? slide.title : slide.lower) ?? ""]) : null;
    }

    const TARGET_FINGERPRINT_READERS = Object.freeze({ DOC: collectDocTargetSegments, HWP: collectHwpTargetSegments, SLIDE: collectSlideTargetSegments });
    const snapshotTarget = (mod, target) => (target?.selection && TARGET_FINGERPRINT_READERS[mod] ? TARGET_FINGERPRINT_READERS[mod](target.selection) : null);

    function extractContext(mod = getActiveModule(), { target, frozenSelection } = {}) {
      const label = getSelectionLabel(mod);
      if (mod === "SHEET") {
        const sheet = frozenSelection?.sheet || getActiveSheetName();
        const range = frozenSelection?.range || label || "A1";
        return { selection: { sheet, range }, context: { sheet: extractSheetContext(range) } };
      }
      if (mod === "DOC" || (mod === "HWP" && !extOps.getEmbedHwpHost())) {
        const sel = target?.selection;
        const span = sel ? { start: sel.paragraphIndex, end: sel.paragraphEnd } : null;
        return { selection: sel ? { ...sel } : label ? { range: label } : {}, context: { doc: extractDocContext(span) } };
      }
      if (mod === "SLIDE") {
        return { selection: target?.selection ? { ...target.selection } : { slideIndex: getActiveSlideIndex() }, context: { slide: slideRead.extractSlideContext() } };
      }
      if (mod === "BASE" || mod === "BOARD") return host.__CONSORSOFFICE_BASE_BOARD_HOST__?.extractCopilotContext?.(mod) || { selection: {}, context: {} };
      if (mod === "PDF") return { selection: {}, context: { pdf: extOps.extractPdfContext() } };
      return { selection: {}, context: {} };
    }

    function buildCompactSheetSummaryFallback(sheetName, map, maxBytes = 1536) {
      const clipBytes = host.__CONSORSOFFICE_COPILOT_TEXT__?.clipUtf8Bytes
        || ((t, b) => String(t || "").slice(0, Math.floor(b / 3)));
      const colHeaders = new Map();
      const colStats = new Map();
      let maxRow = 0;
      let maxCol = 0;
      let totalCells = 0;
      for (const coord of Object.keys(map || {})) {
        const rec = map[coord];
        if (!rec || (!rec.formula && String(rec.value ?? "") === "")) continue;
        const p = parseRef(coord);
        if (!p) continue;
        totalCells += 1;
        if (p.row > maxRow) maxRow = p.row;
        if (p.col > maxCol) maxCol = p.col;
        if (p.row === 1) {
          colHeaders.set(p.col, String(rec.value ?? rec.formula ?? "").trim().slice(0, 32));
        } else {
          let st = colStats.get(p.col);
          if (!st) {
            st = { num: 0, text: 0, formula: 0, samples: [] };
            colStats.set(p.col, st);
          }
          if (rec.formula) st.formula += 1;
          else if (rec.t !== "s" && String(rec.value ?? "").trim() !== "" && Number.isFinite(Number(rec.value))) st.num += 1;
          else st.text += 1;
          if (st.samples.length < 2) st.samples.push(String(rec.value ?? rec.formula ?? "").slice(0, 24));
        }
      }
      const cols = [];
      for (let c = 1; c <= Math.min(maxCol, 24); c += 1) {
        const st = colStats.get(c);
        const type = !st ? "empty" : st.formula > 0 ? "formula" : st.num >= st.text ? "number" : "text";
        cols.push({
          col: colName(c),
          header: colHeaders.get(c) || "",
          type,
          ...(st?.samples?.length ? { samples: st.samples } : {}),
        });
      }
      const summaryObj = { sheet: sheetName, rows: maxRow, cols: maxCol, nonEmpty: totalCells, schema: cols };
      const rawJson = JSON.stringify(summaryObj);
      return clipBytes(rawJson, maxBytes);
    }

    function extractSheetSelectionMeta(frozenSelection) {
      const sheet = frozenSelection?.sheet || getActiveSheetName();
      const range = frozenSelection?.range || getSelectionLabel("SHEET") || "A1";
      const tabs = Object.keys(sheetDataStore || {}).slice(0, 64);
      return {
        selection: { sheet, range },
        context: { sheet: { name: sheet, ...(tabs.length > 0 ? { tabs } : {}), cells: [], deferred: true } },
      };
    }

    function probeSheetCellCount(map, limit) {
      let count = 0;
      if (!map || typeof map !== "object") return 0;
      for (const coord in map) {
        if (!Object.hasOwn(map, coord)) continue;
        const rec = map[coord];
        if (!rec || (!rec.formula && String(rec.value ?? "") === "")) continue;
        count += 1;
        if (count > limit) return count;
      }
      return count;
    }

    async function extractContextAsync(mod = getActiveModule(), options = {}) {
      if (mod === "HWP" && extOps.getEmbedHwpHost()) {
        return extOps.extractHwpContextAsync(options.target || null);
      }
      if (mod === "SHEET") {
        const sheetName = options.frozenSelection?.sheet || getActiveSheetName();
        const range = options.frozenSelection?.range || getSelectionLabel("SHEET") || "A1";
        const sc = getSheetController();
        const hasSessionBacked = (sheetOps?.getSessionBackedRanges?.(sheetDataStore, sheetName)?.length || 0) > 0;
        const probedCount = hasSessionBacked
          ? MAX_CONTEXT_CELLS + 1
          : probeSheetCellCount(sheetDataStore[sheetName], MAX_CONTEXT_CELLS);
        const estimatedRows = Number(sheetRowCounts?.[sheetName]) || 0;
        const isLargeSheet = hasSessionBacked || probedCount > MAX_CONTEXT_CELLS || estimatedRows > MAX_CONTEXT_CELLS;

        if (isLargeSheet) {
          const store = getSheetStoreHelpers();
          let schemaSummary = "";
          if (typeof store?.summarizeSheet === "function") {
            try {
              const res = await store.summarizeSheet(sheetName, { sheetsMap: sheetDataStore, maxBytes: 1536 });
              if (res?.ok && res.answer) {
                schemaSummary = typeof res.answer === "string" ? res.answer : JSON.stringify(res.answer);
              }
            } catch {
              schemaSummary = "";
            }
          }
          if (!schemaSummary) {
            if (sc) sheetDataStore[sheetName] = sc.snapshotDomSheetCells();
            schemaSummary = buildCompactSheetSummaryFallback(sheetName, sheetDataStore[sheetName], 1536);
          }
          const tabs = Object.keys(sheetDataStore || {}).slice(0, 64);
          const totalCells = Math.max(probedCount, estimatedRows, MAX_CONTEXT_CELLS + 1);
          const explicitRange = options.frozenSelection?.range
            || (typeof sc?.getSelectionRange === "function" ? formatSelectionA1(sc.getSelectionRange(), colName) : "");
          const selBounds = explicitRange ? parseSelectionBounds(explicitRange) : null;
          const pinnedSel = [];
          if (selBounds && sheetDataStore?.[sheetName]) {
            const map = sheetDataStore[sheetName];
            const layout = host.__CONSORSOFFICE_SHEET_LAYOUT__;
            const maxR = Math.min(selBounds.r2, selBounds.r1 + MAX_LARGE_SHEET_SELECTION_CELLS - 1);
            const maxC = Math.min(selBounds.c2, selBounds.c1 + MAX_LARGE_SHEET_SELECTION_CELLS - 1);
            outerSel:
            for (let r = selBounds.r1; r <= maxR; r += 1) {
              if (layout?.rowHidden?.(sheetName, r)) continue;
              for (let c = selBounds.c1; c <= maxC; c += 1) {
                if (layout?.colHidden?.(sheetName, c)) continue;
                const coord = refOf(r, c);
                const rec = map[coord];
                if (!rec) continue;
                const raw = stripSmugglingChars(rec.formula ? String(rec.formula) : String(rec.value ?? ""));
                const value = stripSmugglingChars(String(rec.value ?? ""));
                if (!raw && !value) continue;
                pinnedSel.push({ coord, raw, value });
                if (pinnedSel.length >= MAX_LARGE_SHEET_SELECTION_CELLS) break outerSel;
              }
            }
          }
          return {
            selection: { sheet: sheetName, range },
            context: {
              sheet: {
                name: sheetName,
                ...(tabs.length > 0 ? { tabs } : {}),
                cells: pinnedSel,
                totalCells,
                ...(schemaSummary ? { schemaSummary } : {}),
              },
            },
          };
        }
        return extractContext(mod, options);
      }
      return extractContext(mod, options);
    }

    let viewportSyncSeq = 0;

    async function syncVisibleSheetViewport(viewportRange, opts = {}) {
      if (!sheetOps?.syncVisibleViewportFromSession || !sheetOps?.getSessionBackedRanges) return null;
      const targetSheet = String(opts.sheet || getActiveSheetName() || "");
      if (!targetSheet) return null;
      const ranges = sheetOps.getSessionBackedRanges(sheetDataStore, targetSheet);
      if (!Array.isArray(ranges) || ranges.length === 0) return null;
      const sc = getSheetController();
      const store = getSheetStoreHelpers();
      if (!store) return null;
      const seq = ++viewportSyncSeq;
      const startGen = sheetOps.getSessionMirrorGeneration?.(sheetDataStore) ?? 0;
      const isCurrentStale = () => seq !== viewportSyncSeq
        || (sheetOps.getSessionMirrorGeneration?.(sheetDataStore) ?? 0) !== startGen
        || (sheetOps.getSessionBackedRanges?.(sheetDataStore, targetSheet)?.length || 0) === 0;
      const res = await sheetOps.syncVisibleViewportFromSession({
        sheet: targetSheet,
        sheetDataStore,
        sheetRowCounts,
        store,
        sheetController: sc,
        viewportRange,
        isStale: isCurrentStale,
      });
      if (isCurrentStale() || res?.stale) {
        return { ok: false, stale: true, seq, syncedCount: 0, syncedRefs: [] };
      }
      if (res?.ok && res.syncedCount > 0 && targetSheet === getActiveSheetName()) {
        if (typeof sc?.refreshCells === "function") sc.refreshCells(res.syncedRefs);
        else sc?.restoreDomSheetCells?.(targetSheet);
      }
      return { ...res, seq, stale: false };
    }

    function applyCellStyleFields(map, ref, spec) {
      const styleCodec = host.__CONSORSOFFICE_SHEET_STYLE_CODEC__;
      const look = host.__CONSORSOFFICE_SHEET_LOOK__;
      if (!styleCodec?.patchCell) return;
      const hasBold = typeof spec.bold === "boolean";
      const fillHex = spec.fill !== undefined ? look?.normalizeColor(spec.fill) : undefined;
      const textHex = spec.color !== undefined ? look?.normalizeColor(spec.color) : undefined;
      const hasNumFmt = typeof spec.numFmt === "string";
      const numFmt = hasNumFmt ? spec.numFmt.trim() : "";
      const numfmt = host.__CONSORSOFFICE_SHEET_NUMFMT__;
      if (hasNumFmt && numFmt && numfmt && !numfmt.codeWithinBounds(numFmt)) {
        throw new Error("표시 형식 코드가 올바르지 않습니다.");
      }
      if (!hasBold && fillHex === undefined && textHex === undefined && !hasNumFmt) return;
      styleCodec.patchCell(map, ref, (st) => {
        if (hasBold) st.fontWeight = spec.bold ? "600" : "";
        if (fillHex !== undefined) st.fill = fillHex || "";
        if (textHex !== undefined) st.fontColor = textHex || "";
        if (hasNumFmt) st.numFmt = numFmt;
      });
    }

    // `formulaRefs` collects the cells that got a formula: in manual calculation mode the formulas that are new are
    // calculated at once, as for a formula typed, pasted or filled.
    function executeSheetWrite(op, map, sheetName, locations, formulaRefs) {
      const cells = Array.isArray(op.cells) ? op.cells : [];
      if (cells.length === 0 || cells.length > MAX_WRITE_CELLS) {
        throw new Error("시트 쓰기 셀 개수가 허용 범위를 벗어났습니다.");
      }
      const guard = host.__CONSORSOFFICE_SHEET_PROTECT__;
      let minR = Infinity, maxR = 0, minC = Infinity, maxC = 0;
      for (const item of cells) {
        const parts = parseRef(String(item?.coord || "").trim().toUpperCase());
        if (!parts || parts.row < 1 || parts.col < 1) {
          throw new Error("유효하지 않은 셀 좌표입니다: " + String(item?.coord || ""));
        }
        const ref = refOf(parts.row, parts.col);
        if (guard?.isOn(sheetName) && !guard.cellEditable(sheetName, parts.row, parts.col, map[ref]?.style)) {
          guard.alertBlocked?.();
          throw new Error("보호된 시트 셀은 편집할 수 없습니다: " + ref);
        }
        const rawStr = String(item.raw ?? item.formula ?? item.value ?? "");
        const isFormula = rawStr.startsWith("=");
        const prev = map[ref];
        const nextEntry = {
          value: isFormula ? "" : rawStr,
          formula: isFormula ? rawStr : "",
        };
        if (prev?.style) nextEntry.style = prev.style;
        if (prev?.link) nextEntry.link = prev.link;
        if (!isFormula) {
          const t = host.__CONSORSOFFICE_SHEET_CELL_TYPE__?.explicitTag(rawStr, item.t);
          if (t) nextEntry.t = t;
        }
        map[ref] = nextEntry;
        if (isFormula) formulaRefs?.add(ref);
        applyCellStyleFields(map, ref, item);
        if (parts.row > (sheetRowCounts[sheetName] || 12)) sheetRowCounts[sheetName] = parts.row;
        minR = Math.min(minR, parts.row);
        maxR = Math.max(maxR, parts.row);
        minC = Math.min(minC, parts.col);
        maxC = Math.max(maxC, parts.col);
      }
      if (maxR >= minR && maxC >= minC) {
        const range = formatSelectionA1({ r1: minR, r2: maxR, c1: minC, c2: maxC }, colName);
        locations.push({ module: "SHEET", label: range, sheet: sheetName, range });
      }
    }

    function executeSheetFormat(op, map, sheetName, locations) {
      const names = host.__CONSORSOFFICE_SHEET_NAMES__;
      const rawRange = String(op.range || "").trim().toUpperCase();
      const rg = names?.parseAddress(rawRange);
      if (!rg) throw new Error("유효하지 않은 셀 범위입니다: " + rawRange);
      const area = (rg.r2 - rg.r1 + 1) * (rg.c2 - rg.c1 + 1);
      if (area <= 0 || area > MAX_RANGE_CELLS) {
        throw new Error("서식 적용 범위가 허용 한도를 초과했습니다.");
      }
      const guard = host.__CONSORSOFFICE_SHEET_PROTECT__;
      if (guard?.isOn(sheetName) && !guard.guardAction(sheetName, "formatCells")) {
        throw new Error("보호된 시트에서는 셀 서식을 변경할 수 없습니다.");
      }
      for (let r = rg.r1; r <= rg.r2; r += 1) {
        for (let c = rg.c1; c <= rg.c2; c += 1) {
          const ref = refOf(r, c);
          if (!map[ref]) map[ref] = { value: "", formula: "" };
          applyCellStyleFields(map, ref, op);
        }
      }
      const label = formatSelectionA1(rg, colName);
      locations.push({ module: "SHEET", label, sheet: sheetName, range: label });
    }

    function executeSheetChart(op, sheetName, locations) {
      const guard = host.__CONSORSOFFICE_SHEET_PROTECT__;
      if (guard?.isOn(sheetName)) {
        throw new Error("보호된 시트에서는 차트를 추가할 수 없습니다.");
      }
      const layoutApi = host.__CONSORSOFFICE_SHEET_LAYOUT__;
      const svgApi = host.__CONSORSOFFICE_SHEET_CHART_SVG__;
      if (!layoutApi || !svgApi) {
        throw new Error("차트 모듈을 사용할 수 없습니다.");
      }
      const existing = layoutApi.chartsOf(sheetName);
      const created = svgApi.createChartModel({
        sheetName,
        sheetDataStore,
        existingCharts: existing,
        spec: op,
      });
      const map = sheetDataStore[sheetName] || {}, anchor = created?.anchor;
      if (anchor && Number.isInteger(anchor.fromCol) && Number.isInteger(anchor.fromRow)) {
        const topR = Math.max(1, anchor.fromRow + 1), botR = Math.max(topR, (anchor.toRow || anchor.fromRow) + 1);
        let maxCol = 0;
        for (const coord of Object.keys(map)) {
          const rec = map[coord], p = rec && (rec.formula || String(rec.value ?? "") !== "") ? parseRef(coord) : null;
          if (p && p.row >= topR && p.row <= botR && p.col > maxCol) maxCol = p.col;
        }
        if (maxCol > anchor.fromCol && maxCol <= 12) {
          const shift = maxCol - anchor.fromCol, colPx = layoutApi.defaultColPxOf?.(sheetName) ?? 72;
          anchor.fromCol = maxCol;
          if (Number.isInteger(anchor.toCol)) anchor.toCol = Math.min(16383, anchor.toCol + shift);
          if (Number.isFinite(anchor.left)) anchor.left += shift * colPx;
        }
      }
      layoutApi.setCharts(sheetName, [...existing, created]);
      const label = created.title || created.dataRange;
      locations.push({ module: "SHEET", label, sheet: sheetName, range: created.dataRange });
    }

    async function flushSheetEvaluationAndFormats(sheetName, formulaRefs = []) {
      const sc = getSheetController();
      if (!sc) return;
      if (sheetName && sheetName !== getActiveSheetName() && sheetDataStore[sheetName]) {
        await sc.switchSheetTab?.(sheetName);
      }
      sc.restoreDomSheetCells(sheetName);
      await sc.recalculateActiveSheetFormulas({ updateFocusedDisplay: true, editedRefs: formulaRefs });
      const map = sheetDataStore[sheetName] || {};
      const byCode = new Map();
      for (const ref of Object.keys(map)) {
        const entry = map[ref];
        const code = entry?.style?.numFmt;
        const val = String(entry?.value ?? "");
        if (!code || val === "") continue;
        if (!byCode.has(code)) byCode.set(code, new Set());
        byCode.get(code).add(val);
      }
      const numFmtDisplay = host.__CONSORSOFFICE_SHEET_NUMFMT_DISPLAY__;
      if (numFmtDisplay?.preview && byCode.size > 0) {
        for (const [code, set] of byCode.entries()) {
          await numFmtDisplay.preview(code, Array.from(set));
        }
        sc.restoreDomSheetCells(sheetName);
      }
      sc.syncChartLayer?.();
      sc.syncSheetFormatToolbar?.();
    }

    function executeDocTablePatchRows(editor, existing, op, locations) {
      const idx = Number(op?.index);
      if (!Number.isInteger(idx) || idx < 0 || idx >= existing.length) {
        throw new Error("표 행 패치 대상 문단 번호가 범위를 벗어났습니다.");
      }
      const targetEl = existing[idx];
      const tableEl = String(targetEl?.tagName || "").toUpperCase() === "TABLE" ? targetEl : targetEl?.querySelector?.("table");
      if (!tableEl) throw new Error("지정한 문단에 편집할 표가 없습니다.");
      const rows = Array.isArray(op?.rows) ? op.rows : [];
      if (rows.length === 0 || rows.length > 256) throw new Error("표 행 패치 행 수가 허용 범위(1~256행)를 벗어났습니다.");
      const startRow = Math.max(0, Number(op?.startRow) || 0);
      const tbody = tableEl.querySelector?.("tbody") || tableEl;
      let trList = Array.from(tableEl.querySelectorAll?.("tr") || []);
      for (let rOff = 0; rOff < rows.length; rOff += 1) {
        const rowData = Array.isArray(rows[rOff]) ? rows[rOff] : [];
        const rIdx = startRow + rOff;
        let tr = trList[rIdx];
        if (!tr) {
          tr = document.createElement("tr");
          tbody.appendChild(tr);
          trList = Array.from(tableEl.querySelectorAll?.("tr") || []);
        }
        const cells = Array.from(tr.querySelectorAll?.("td, th") || []);
        for (let c = 0; c < rowData.length; c += 1) {
          let td = cells[c];
          if (!td) {
            td = document.createElement("td");
            tr.appendChild(td);
          }
          td.textContent = String(rowData[c] ?? "");
        }
      }
      locations.push({ module: "DOC", label: `표 행 패치 (문단 ${idx + 1}, ${rows.length}행)`, paragraphIndex: idx });
      return true;
    }

    function executeDocOperation(kind, op, locations) {
      const editor = document.getElementById("doc-editor");
      if (!editor) throw new Error("문서 편집 영역을 찾을 수 없습니다.");
      if (kind === "doc.scrub_pii") {
        if (docHtml?.scrubDocPiiInEditor) {
          return docHtml.scrubDocPiiInEditor(editor, localScrubPii, locations, { invokeIpc });
        }
        return false;
      }

      const existing = docBlocksOf(editor);
      const tracking = Boolean(docHtml?.isTrackChangesActive?.(editor));
      if (kind === "doc.table_patch_rows") {
        return executeDocTablePatchRows(editor, existing, op, locations);
      }
      if (kind === editMode.INSERT_BELOW_KIND) {
        editMode.applyInserts({ document, docHtml, editor, existing, inserts: op.inserts, tracking, buildBlock: (item) => buildDocBlockElement(document, item), locations });
        return true;
      }
      if (kind === "doc.replace_span") {
        const idx = Number(op?.index);
        if (!Number.isInteger(idx) || idx < 0 || idx >= existing.length) {
          throw new Error("문서 부분 교체 대상 문단 번호가 범위를 벗어났습니다.");
        }
        const rawSearch = String(op?.search ?? "");
        const replace = String(op?.replace ?? "");
        const curPlain = docHtml?.plainActiveTextOfBlock ? docHtml.plainActiveTextOfBlock(existing[idx]) : String(existing[idx].textContent || "");
        let resolvedSearch = rawSearch;
        const fuzzyMatcher = host.__CONSORSOFFICE_COPILOT_VERIFY_OPS__?.findSpanWithFallback;
        if (rawSearch && curPlain.indexOf(rawSearch) < 0 && typeof fuzzyMatcher === "function") {
          const hit = fuzzyMatcher(curPlain, rawSearch);
          if (hit?.matched && hit.matchedText) resolvedSearch = hit.matchedText;
        }
        if (docHtml?.replaceSpanWithTrackChanges) {
          docHtml.replaceSpanWithTrackChanges(document, editor, existing[idx], resolvedSearch, replace);
        } else {
          if (!resolvedSearch.trim()) throw new Error("검색 대상 문자열은 비어 있을 수 없습니다.");
          const cur = String(existing[idx].textContent || "");
          const at = cur.indexOf(resolvedSearch);
          if (at < 0 || cur.indexOf(resolvedSearch, at + 1) >= 0) {
            throw new Error("변경할 대상 구간을 문단에서 유일하게 찾을 수 없습니다.");
          }
          existing[idx].textContent = cur.slice(0, at) + replace + cur.slice(at + resolvedSearch.length);
        }
        locations.push({ module: "DOC", label: "문단 " + (idx + 1), paragraphIndex: idx });
        return true;
      }
      if (kind === "doc.format_span") {
        const idx = Number(op?.index);
        if (!Number.isInteger(idx) || idx < 0 || idx >= existing.length) {
          throw new Error("글자 서식 대상 문단 번호가 범위를 벗어났습니다.");
        }
        const fmt = op?.format && typeof op.format === "object" && !Array.isArray(op.format) ? op.format : null;
        if (!fmt || Object.keys(fmt).length === 0) {
          throw new Error("글자 서식 속성이 비어 있습니다.");
        }
        const blockEl = existing[idx];
        const hasControls = docHtml?.blockHasControls
          || ((blk) => {
            const tag = String(blk?.tagName || "").toLowerCase();
            if (tag === "table") return false;
            return Boolean(blk?.querySelector?.('img.doc-inline-image, figure.eo-doc-shape, figure.eo-doc-chart, figure[data-eo-ext-img-target], .eo-textbox, .eo-form-ctrl, .eo-math, [contenteditable="false"]'));
          });
        if (hasControls(blockEl)) {
          throw new Error("개체가 포함된 문단은 글자 서식을 제자리에서 바꿀 수 없습니다.");
        }
        const plain = String(blockEl.textContent || "");
        let start = Number.isInteger(op.start) ? op.start : -1;
        let end = Number.isInteger(op.end) ? op.end : -1;
        if (typeof op.search === "string" && op.search) {
          const hitAt = plain.indexOf(op.search);
          if (hitAt < 0) throw new Error("글자 서식을 적용할 구간을 찾지 못했습니다.");
          start = hitAt;
          end = hitAt + op.search.length;
        }
        if (start < 0 || end <= start || end > plain.length) {
          throw new Error("글자 서식 적용 범위가 올바르지 않습니다.");
        }
        const buildStyledRunSpan = (text) => {
          const span = document.createElement("span");
          span.className = "eo-run";
          if (fmt.bold === true) { span.dataset.eoBold = "true"; span.style.fontWeight = "bold"; }
          if (fmt.italic === true) { span.dataset.eoItalic = "true"; span.style.fontStyle = "italic"; }
          const deco = [];
          if (fmt.underline === true) { span.dataset.eoUnderline = "true"; deco.push("underline"); }
          if (fmt.strike === true || fmt.strikethrough === true) { span.dataset.eoStrike = "true"; deco.push("line-through"); }
          if (deco.length > 0) span.style.textDecoration = deco.join(" ");
          const color = fmt.textColor || fmt.color;
          if (typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color.trim())) {
            span.dataset.eoColor = color.trim();
            span.style.color = color.trim();
          }
          const bg = fmt.shadeColor || fmt.highlight || fmt.backgroundColor;
          if (typeof bg === "string" && /^#[0-9a-f]{6}$/i.test(bg.trim())) {
            span.dataset.eoHighlight = bg.trim();
            span.style.backgroundColor = bg.trim();
          }
          const fontName = fmt.fontName || fmt.fontFamily;
          if (typeof fontName === "string" && fontName.trim()) {
            span.dataset.eoFont = fontName.trim();
            span.style.fontFamily = fontName.trim();
          }
          span.textContent = text;
          return span;
        };
        const textSegments = [];
        let cursor = 0;
        const collectTextNodes = (parent) => {
          const kids = Array.from(parent?.childNodes || []);
          for (const child of kids) {
            if (!child) continue;
            if (child.nodeType === 3) {
              const t = String(child.nodeValue ?? child.data ?? child.textContent ?? "");
              textSegments.push({ node: child, start: cursor, end: cursor + t.length, text: t });
              cursor += t.length;
            } else if (child.nodeType === 1) {
              collectTextNodes(child);
            }
          }
        };
        collectTextNodes(blockEl);
        if (textSegments.length === 0 && Array.from(blockEl?.childNodes || []).length === 0) {
          const before = plain.slice(0, start);
          const mid = plain.slice(start, end);
          const after = plain.slice(end);
          if (typeof blockEl.replaceChildren === "function") blockEl.replaceChildren();
          else blockEl.textContent = "";
          if (before) blockEl.appendChild(document.createTextNode(before));
          blockEl.appendChild(buildStyledRunSpan(mid));
          if (after) blockEl.appendChild(document.createTextNode(after));
        } else {
          for (const seg of textSegments) {
            if (seg.end <= start || seg.start >= end) continue;
            const parent = seg.node.parentNode || seg.node.parentElement;
            if (!parent) continue;
            const localStart = Math.max(0, start - seg.start);
            const localEnd = Math.min(seg.text.length, end - seg.start);
            const before = seg.text.slice(0, localStart);
            const mid = seg.text.slice(localStart, localEnd);
            const after = seg.text.slice(localEnd);
            if (!mid) continue;
            if (before) parent.insertBefore(document.createTextNode(before), seg.node);
            parent.insertBefore(buildStyledRunSpan(mid), seg.node);
            if (after) parent.insertBefore(document.createTextNode(after), seg.node);
            parent.removeChild(seg.node);
          }
        }
        locations.push({ module: "DOC", label: "문단 " + (idx + 1) + " 글자 서식", paragraphIndex: idx });
        return true;
      }
      if (kind === "doc.format_paragraph") {
        const idx = Number(op?.index);
        if (!Number.isInteger(idx) || idx < 0 || idx >= existing.length) {
          throw new Error("문단 서식 대상 문단 번호가 범위를 벗어났습니다.");
        }
        const fmt = op?.format && typeof op.format === "object" && !Array.isArray(op.format) ? op.format : null;
        if (!fmt || Object.keys(fmt).length === 0) {
          throw new Error("문단 서식 속성이 비어 있습니다.");
        }
        const blockEl = existing[idx];
        const alignMap = { left: "left", center: "center", right: "right", justify: "justify" };
        if (fmt.alignment !== undefined) {
          const mapped = alignMap[String(fmt.alignment).toLowerCase()];
          if (!mapped) throw new Error("지원하지 않는 문단 정렬입니다: " + String(fmt.alignment));
          blockEl.style.textAlign = mapped;
          if (blockEl.dataset) blockEl.dataset.eoAlign = mapped;
        }
        if (fmt.lineSpacing !== undefined) {
          const rawLs = Number(fmt.lineSpacing);
          let cssLs = NaN;
          if (Number.isFinite(rawLs)) {
            if (rawLs >= 50 && rawLs <= 1000) cssLs = rawLs / 100;
            else if (rawLs >= 0.5 && rawLs <= 5) cssLs = rawLs;
          }
          if (!Number.isFinite(cssLs)) throw new Error("줄 간격이 허용 범위를 벗어났습니다.");
          blockEl.style.lineHeight = String(Math.round(cssLs * 1000) / 1000);
        }
        if (fmt.indent !== undefined) {
          const ind = Number(fmt.indent);
          if (Number.isFinite(ind) && ind >= -200 && ind <= 200) {
            blockEl.style.textIndent = `${ind}pt`;
          }
        }
        if (fmt.spacingBefore !== undefined) {
          const sb = Number(fmt.spacingBefore);
          if (Number.isFinite(sb) && sb >= 0 && sb <= 200) blockEl.style.marginTop = `${sb}pt`;
        }
        if (fmt.spacingAfter !== undefined) {
          const sa = Number(fmt.spacingAfter);
          if (Number.isFinite(sa) && sa >= 0 && sa <= 200) blockEl.style.marginBottom = `${sa}pt`;
        }
        locations.push({ module: "DOC", label: "문단 " + (idx + 1) + " 문단 서식", paragraphIndex: idx });
        return true;
      }
      if (kind === "doc.suggest_redline") {
        const idx = Number(op?.paragraphIndex ?? op?.index);
        if (!Number.isInteger(idx) || idx < 0 || idx >= existing.length) {
          throw new Error("변경 제안 대상 문단 번호가 범위를 벗어났습니다.");
        }
        const targetSpan = String(op?.targetSpan ?? op?.target_span ?? "");
        const replacement = String(op?.replacement ?? "");
        const prevTrack = editor.dataset?.eoTrackChanges;
        if (editor.dataset) editor.dataset.eoTrackChanges = "true";
        try {
          if (docHtml?.replaceSpanWithTrackChanges) {
            docHtml.replaceSpanWithTrackChanges(document, editor, existing[idx], targetSpan, replacement);
          } else {
            if (!targetSpan.trim()) throw new Error("검색 대상 문자열은 비어 있을 수 없습니다.");
            const cur = String(existing[idx].textContent || "");
            const at = cur.indexOf(targetSpan);
            if (at < 0 || cur.indexOf(targetSpan, at + 1) >= 0) {
              throw new Error("변경할 대상 구간을 문단에서 유일하게 찾을 수 없습니다.");
            }
            existing[idx].textContent = cur.slice(0, at) + replacement + cur.slice(at + targetSpan.length);
          }
        } finally {
          if (editor.dataset) {
            if (prevTrack === undefined) delete editor.dataset.eoTrackChanges;
            else editor.dataset.eoTrackChanges = prevTrack;
          }
        }
        locations.push({ module: "DOC", label: "문단 " + (idx + 1), paragraphIndex: idx });
        return true;
      }
      if (kind === "doc.add_comment") {
        const idx = Number(op?.paragraphIndex ?? op?.index);
        if (!Number.isInteger(idx) || idx < 0 || idx >= existing.length) {
          throw new Error("메모 대상 문단 번호가 범위를 벗어났습니다.");
        }
        const targetSpan = String(op?.targetSpan ?? op?.target_span ?? "");
        const commentText = String(op?.text ?? "");
        const author = op?.author != null ? String(op.author) : undefined;
        if (!docHtml?.addCommentOnSpan) {
          throw new Error("문서 메모 편집기를 사용할 수 없어 doc.add_comment를 적용할 수 없습니다.");
        }
        docHtml.addCommentOnSpan(document, editor, existing[idx], targetSpan, commentText, author);
        locations.push({ module: "DOC", label: "문단 " + (idx + 1), paragraphIndex: idx });
        return true;
      }
      if (kind === "doc.update_header_footer") {
        const targetSlot = String(op?.part || op?.target || "header").trim().toLowerCase() === "footer" ? "footer" : "header";
        if (!docHtml?.updateHeaderFooter) throw new Error("머리글·바닥글 편집기를 사용할 수 없습니다.");
        docHtml.updateHeaderFooter(document, editor, { target: targetSlot, text: String(op?.text ?? "") });
        locations.push({ module: "DOC", label: targetSlot === "footer" ? "바닥글" : "머리글" });
        return true;
      }
      if (kind === "doc.add_footnote") {
        const idx = Number(op?.paragraphIndex ?? op?.index ?? 0);
        if (!Number.isInteger(idx) || idx < 0 || idx >= existing.length) {
          throw new Error("각주 대상 문단 번호가 범위를 벗어났습니다.");
        }
        if (!docHtml?.addFootnoteToParagraph) throw new Error("각주 편집기를 사용할 수 없습니다.");
        docHtml.addFootnoteToParagraph(document, editor, existing[idx], String(op?.text ?? ""));
        locations.push({ module: "DOC", label: "문단 " + (idx + 1) + " 각주", paragraphIndex: idx });
        return true;
      }
      if (kind === "doc.replace_paragraphs" && Array.isArray(op.replacements)) {
        if (op.replacements.length === 0 || op.replacements.length > MAX_CONTEXT_PARAGRAPHS) {
          throw new Error("문서 편집 문단 개수가 허용 범위를 벗어났습니다.");
        }
        for (const rep of op.replacements) {
          const idx = Number(rep?.index);
          if (!Number.isInteger(idx) || idx < 0) continue;
          const nextText = String(rep?.text ?? "");
          if (idx < existing.length) {
            if (docHtml?.replaceParagraphContentWithTrackChanges) {
              docHtml.replaceParagraphContentWithTrackChanges(document, editor, existing[idx], nextText);
            } else {
              existing[idx].textContent = nextText;
            }
          } else {
            const added = buildDocBlockElement(document, nextText);
            if (added) {
              if (tracking) docHtml.wrapBlockInserted(document, added, docHtml.nextRevisionId(editor), new Date().toISOString());
              editor.appendChild(added);
            }
          }
          locations.push({ module: "DOC", label: "문단 " + (idx + 1), paragraphIndex: idx });
        }
        return true;
      }

      const items = Array.isArray(op.blocks)
        ? op.blocks
        : Array.isArray(op.paragraphs)
          ? op.paragraphs
          : op.text !== undefined
            ? [String(op.text)]
            : [];
      if (items.length === 0 || items.length > MAX_CONTEXT_PARAGRAPHS) {
        throw new Error("문서 편집 문단 개수가 허용 범위를 벗어났습니다.");
      }

      if (kind === "doc.replace_paragraphs") {
        const start = Number.isInteger(op.startIndex) ? Math.max(0, op.startIndex) : 0;
        const end = Number.isInteger(op.endIndex) ? Math.min(existing.length, op.endIndex + 1) : existing.length;
        const anchor = existing[end] || null;
        if (tracking) {
          const revId = docHtml.nextRevisionId(editor);
          const dateIso = new Date().toISOString();
          for (let i = start; i < end; i += 1) {
            if (existing[i]) docHtml.markBlockDeletedInPlace(document, existing[i], revId, dateIso);
          }
          items.forEach((item, offset) => {
            const el = buildDocBlockElement(document, item);
            if (el) {
              docHtml.wrapBlockInserted(document, el, revId + 1, dateIso);
              editor.insertBefore(el, anchor);
            }
            const idx = start + offset;
            locations.push({ module: "DOC", label: "문단 " + (idx + 1), paragraphIndex: idx });
          });
        } else {
          for (let i = start; i < end; i += 1) existing[i]?.remove();
          items.forEach((item, offset) => {
            const el = buildDocBlockElement(document, item);
            if (el) editor.insertBefore(el, anchor);
            const idx = start + offset;
            locations.push({ module: "DOC", label: "문단 " + (idx + 1), paragraphIndex: idx });
          });
        }
        return true;
      }

      if (!tracking && existing.length === 1 && String(existing[0].textContent || "").trim() === "") {
        existing[0].remove();
      }
      const baseIdx = docBlocksOf(editor).length;
      const appendRevId = tracking ? docHtml.nextRevisionId(editor) : 0;
      const appendDate = tracking ? new Date().toISOString() : "";
      items.forEach((item, offset) => {
        const el = buildDocBlockElement(document, item);
        if (el) {
          if (tracking) docHtml.wrapBlockInserted(document, el, appendRevId, appendDate);
          editor.appendChild(el);
        }
        const idx = baseIdx + offset;
        locations.push({ module: "DOC", label: "문단 " + (idx + 1), paragraphIndex: idx });
      });
      return true;
    }

    function executeSlideOperation(kind, op, locations) {
      const codec = host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__;
      const slideHelper = host.__CONSORSOFFICE_COPILOT_SLIDE_READ__;
      const aspect = String(slideDeckState[0]?.aspect || "16:9");
      const placeChart = (el, hasBody) => (slideHelper?.placeSlideChartBesideBody ? slideHelper.placeSlideChartBesideBody(el, aspect, hasBody, codec?.stageSizeOf) : el);
      const normEls = (list, hasBody) =>
        Array.isArray(list) && codec
          ? list.slice(0, 64).map((e, i) => codec.normalizeSlideElement(placeChart(e, hasBody), aspect, "el-" + (i + 1))).filter(Boolean)
          : undefined;
      const bulletBody = Array.isArray(op.bullets) ? op.bullets.map((b) => String(b ?? "")).join("\n") : undefined;
      if (kind === "slide.add") {
        if (slideDeckState.length >= MAX_SLIDES) {
          throw new Error("슬라이드 최대 개수를 초과했습니다.");
        }
        const empty = host.__CONSORSOFFICE_RIBBON_CATALOG__.createEmptySlideStyleFields();
        const base = slideDeckState[getActiveSlideIndex()] || slideDeckState[0];
        const nextLayout = op.layout
          ? (codec ? codec.normalizeLayout(op.layout) : String(op.layout))
          : (base?.layout && base.layout !== "titleSlide" ? base.layout : "titleAndContent");
        const lower = bulletBody !== undefined ? bulletBody : String(op.body ?? op.lower ?? "");
        slideDeckState.push({
          title: String(op.title || "새 슬라이드"),
          lower,
          notes: String(op.notes || ""),
          transition: op.transition ? (codec ? codec.normalizeTransition(op.transition) : String(op.transition)) : "none",
          ...empty,
          aspect,
          layout: nextLayout,
          elements: normEls(op.elements, lower.trim() !== "") || [],
        });
        const idx = slideDeckState.length - 1;
        locations.push({ module: "SLIDE", label: "슬라이드 " + (idx + 1), slideIndex: idx });
        return idx;
      }
      if (kind === "slide.delete") {
        if (slideDeckState.length <= 1) {
          throw new Error("마지막 슬라이드는 삭제할 수 없습니다.");
        }
        const delIdx = Number.isInteger(op.index)
          ? op.index
          : Number.isInteger(op.slideIndex)
            ? op.slideIndex
            : getActiveSlideIndex();
        if (delIdx < 0 || delIdx >= slideDeckState.length) {
          throw new Error("삭제할 슬라이드 번호가 범위를 벗어났습니다.");
        }
        slideDeckState.splice(delIdx, 1);
        const focusIdx = Math.min(delIdx, slideDeckState.length - 1);
        locations.push({ module: "SLIDE", label: "슬라이드 " + (delIdx + 1) + " 삭제", slideIndex: focusIdx });
        return focusIdx;
      }
      if (kind === "slide.reorder") {
        const fromIdx = Number(op.fromIndex);
        const toIdx = Number(op.toIndex);
        if (
          !Number.isInteger(fromIdx) || !Number.isInteger(toIdx)
          || fromIdx < 0 || fromIdx >= slideDeckState.length
          || toIdx < 0 || toIdx >= slideDeckState.length
        ) {
          throw new Error("슬라이드 이동 인덱스가 범위를 벗어났습니다.");
        }
        if (fromIdx !== toIdx) {
          const [moved] = slideDeckState.splice(fromIdx, 1);
          slideDeckState.splice(toIdx, 0, moved);
        }
        locations.push({ module: "SLIDE", label: `슬라이드 ${fromIdx + 1} -> ${toIdx + 1}`, slideIndex: toIdx });
        return toIdx;
      }
      const rawIdx = Number.isInteger(op.index)
        ? op.index
        : Number.isInteger(op.slideIndex)
          ? op.slideIndex
          : getActiveSlideIndex();
      if (rawIdx < 0 || rawIdx >= slideDeckState.length) {
        throw new Error("유효하지 않은 슬라이드 번호입니다.");
      }
      const target = slideDeckState[rawIdx];
      if (!Array.isArray(target.elements)) target.elements = [];
      if (kind === "slide.update_element") {
        const elId = String(op.elementId || "").trim();
        const found = target.elements.find((e) => e && String(e.id || "") === elId);
        if (!found) throw new Error("수정할 슬라이드 개체를 찾을 수 없습니다: " + elId);
        if (op.text !== undefined) found.text = String(op.text);
        if (op.x !== undefined && Number.isFinite(Number(op.x))) found.x = Number(op.x);
        if (op.y !== undefined && Number.isFinite(Number(op.y))) found.y = Number(op.y);
        if (op.w !== undefined && Number.isFinite(Number(op.w)) && Number(op.w) > 0) found.w = Number(op.w);
        if (op.h !== undefined && Number.isFinite(Number(op.h)) && Number(op.h) > 0) found.h = Number(op.h);
        locations.push({ module: "SLIDE", label: `슬라이드 ${rawIdx + 1} 개체 수정`, slideIndex: rawIdx });
        return rawIdx;
      }
      if (kind === "slide.delete_element") {
        const elId = String(op.elementId || "").trim();
        const at = target.elements.findIndex((e) => e && String(e.id || "") === elId);
        if (at < 0) throw new Error("삭제할 슬라이드 개체를 찾을 수 없습니다: " + elId);
        target.elements.splice(at, 1);
        locations.push({ module: "SLIDE", label: `슬라이드 ${rawIdx + 1} 개체 삭제`, slideIndex: rawIdx });
        return rawIdx;
      }
      if (kind === "slide.update_table_cell") {
        const elId = String(op.elementId || "").trim();
        const found = target.elements.find((e) => e && String(e.id || "") === elId);
        if (!found || !Array.isArray(found.rows)) throw new Error("수정할 슬라이드 표 개체를 찾을 수 없습니다: " + elId);
        const r = Number(op.row);
        const c = Number(op.col);
        if (!Number.isInteger(r) || r < 0 || r >= found.rows.length || !Array.isArray(found.rows[r]) || !Number.isInteger(c) || c < 0 || c >= found.rows[r].length) {
          throw new Error("슬라이드 표 셀 좌표가 범위를 벗어났습니다.");
        }
        found.rows[r][c] = String(op.text ?? "");
        locations.push({ module: "SLIDE", label: `슬라이드 ${rawIdx + 1} 표 셀 수정`, slideIndex: rawIdx });
        return rawIdx;
      }
      if (kind === "slide.set_theme_background") {
        if (typeof op.theme === "string" && op.theme.trim()) target.theme = op.theme.trim();
        if (typeof op.backgroundColor === "string" && /^#[0-9A-Fa-f]{6}$/.test(op.backgroundColor.trim())) {
          target.backgroundColor = op.backgroundColor.trim();
        }
        locations.push({ module: "SLIDE", label: `슬라이드 ${rawIdx + 1} 배경 설정`, slideIndex: rawIdx });
        return rawIdx;
      }
      if (kind === "slide.add_element") {
        const elSpec = op.element && typeof op.element === "object" ? op.element : op;
        const created = codec?.normalizeSlideElement?.(placeChart(elSpec, String(target.lower || "").trim() !== ""), aspect, "el-" + (target.elements.length + 1));
        if (!created) throw new Error("유효하지 않은 슬라이드 개체 항목입니다.");
        if (target.elements.length >= 256) throw new Error("슬라이드당 개체 수 한도를 초과했습니다.");
        target.elements.push(created);
        locations.push({ module: "SLIDE", label: "슬라이드 " + (rawIdx + 1), slideIndex: rawIdx });
        return rawIdx;
      }
      if (op.title !== undefined) target.title = String(op.title);
      if (bulletBody !== undefined) target.lower = bulletBody;
      else if (op.body !== undefined || op.lower !== undefined) target.lower = String(op.body ?? op.lower ?? "");
      if (op.notes !== undefined) target.notes = String(op.notes);
      if (op.layout !== undefined && codec) target.layout = codec.normalizeLayout(op.layout);
      if (op.transition !== undefined && codec) target.transition = codec.normalizeTransition(op.transition);
      const replacedEls = normEls(op.elements, String(target.lower || "").trim() !== "");
      if (replacedEls !== undefined) target.elements = replacedEls;
      locations.push({ module: "SLIDE", label: "슬라이드 " + (rawIdx + 1), slideIndex: rawIdx });
      return rawIdx;
    }

    function normalizeOperations(mod, operations, frozenSelection) {
      if (!Array.isArray(operations)) return operations;
      if (mod === "SHEET" && frozenSelection?.sheet) {
        return operations.map((op) => {
          if (!op || typeof op !== "object") return op;
          const kind = String(op.op || op.type || op.kind || "").trim();
          const next = op.sheet ? op : { ...op, sheet: frozenSelection.sheet };
          const needsRange = kind === "sheet.format" || kind === "sheet.cond_format" || kind === "sheet.sort_filter"
            || kind === "sheet.unmerge_fill"
            || (kind === "sheet.table" && (!next.action || next.action === "create") && !next.tableName);
          if (needsRange && !next.range && frozenSelection.range) {
            return { ...next, range: frozenSelection.range };
          }
          return next;
        });
      }
      if (mod !== "SLIDE") return operations;
      const slideHelper = host.__CONSORSOFFICE_COPILOT_SLIDE_READ__?.normalizeSlideOperations;
      if (typeof slideHelper === "function") {
        return slideHelper(operations, slideDeckState, getActiveSlideIndex(), host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__?.stageSizeOf);
      }
      return operations;
    }

    const canApply = (mod, mode, operations) =>
      mode === "edit" && Array.isArray(operations) && operations.length > 0;

    function computeSheetScope(operations) {
      const bySheet = Object.create(null);
      let needsAll = false;
      let addsSheets = false;
      const parts = new Set(["sheetRowCounts"]);
      const addRef = (sh, ref) => {
        if (!bySheet[sh]) bySheet[sh] = [];
        bySheet[sh].push(ref);
      };
      for (const op of Array.isArray(operations) ? operations : []) {
        const kind = String(op?.op || op?.type || op?.kind || "").trim();
        const sh = String(op?.sheet || getActiveSheetName());
        if (kind === "sheet.write" && Array.isArray(op.cells)) {
          for (const c of op.cells) {
            const coord = String(c?.coord || "").trim().toUpperCase();
            if (coord) addRef(sh, coord);
          }
        } else if ((kind === "sheet.apply_range_formula" || kind === "sheet.normalize_column" || kind === "sheet.unmerge_fill" || kind === "sheet.format") && op.range) {
          if (op.merge !== undefined || kind === "sheet.unmerge_fill") parts.add("sheetLayout");
          const box = sheetOps?.parseRangeBox1?.(op.range);
          if (box && (box.r2 - box.r1 + 1) * (box.c2 - box.c1 + 1) <= 50000) {
            for (let r = box.r1; r <= box.r2; r += 1) {
              for (let c = box.c1; c <= box.c2; c += 1) addRef(sh, refOf(r, c));
            }
          } else {
            needsAll = true;
          }
        } else if (kind === "sheet.merge_by_schema" || kind === "sheet.add_sheet" || kind === "sheet.delete_sheet" || kind === "sheet.rename_sheet") {
          addsSheets = true;
          needsAll = true;
          parts.add("sheetOrder");
        } else {
          needsAll = true;
          parts.add("sheetLayout");
          parts.add("sheetRules");
        }
      }
      if (needsAll) return { sheets: "all", addsSheets, parts: [...parts] };
      return { bySheet, addsSheets, parts: [...parts] };
    }

    // `options.beforeSnap`: 연출이 시작되기 전에 뜬 스냅숏. 연출이 임시로 쓴 것은 이미 되돌린 뒤라 그 스냅숏이 되돌리기 한 단계의 앞 상태다.
    async function applyOperations(mod, mode, operations, turnId, options = {}) {
      if (!canApply(mod, mode, operations)) {
        return { applied: false, locations: [] };
      }
      if (operations.length > MAX_OPERATIONS) {
        throw new Error("코파일럿 작업 개수가 허용 상한(64개)을 초과했습니다.");
      }

      if (mod === "HWP" && extOps.getEmbedHwpHost()) {
        const hwpRes = await extOps.applyHwpOperations(operations);
        const undoSteps = Number.isInteger(hwpRes.undoSteps) && hwpRes.undoSteps > 0 ? hwpRes.undoSteps : 1;
        noteActivity?.();
        lastUndoEntry = { turnId, hwpEmbed: true, afterGeneration: hwpRes.afterDocumentGeneration, undoSteps };
        if (!options.dryRun && !options.noCommit) {
          onAiEditCommitted?.({
            module: "HWP",
            turnId,
            locations: hwpRes.locations || [],
            hwpEmbed: true,
            afterGeneration: hwpRes.afterDocumentGeneration,
            undoSteps,
          });
        }
        return { applied: hwpRes.applied, locations: hwpRes.locations, undoSteps };
      }

      if (mod === "SLIDE") getWorkspacePanels()?.syncActiveSlideDomStylesToDeck?.();
      const sheetHistory = mod === "SHEET" && !options.beforeSnap && !options.dryRun ? getSheetHistory() : null;
      const pendingSheetStep = sheetHistory ? sheetHistory.begin(computeSheetScope(operations)) : null;
      const docEditorPre = mod === "DOC" ? document.getElementById("doc-editor") : null;
      const docTracking = Boolean(docEditorPre && (docHtml?.isTrackChangesActive?.(docEditorPre) || docEditorPre.dataset?.eoTrackChanges === "true"));
      const docDeltaIndices = !options.dryRun && docEditorPre
        ? collectDocDeltaIndices(mod, operations, docBlocksOf(docEditorPre), docTracking)
        : null;
      const beforeDocBlocks = docDeltaIndices ? captureDocBlocksAt(docDeltaIndices) : null;
      const docAppendOnly = Boolean(docDeltaIndices && operations.every((op) => String(op?.op || op?.type || op?.kind || "").trim() === "doc.append"));
      const docTruncateFrom = docAppendOnly && beforeDocBlocks && beforeDocBlocks.length > 0 && beforeDocBlocks.every((b) => b.node === null)
        ? beforeDocBlocks[0].index
        : null;
      const beforeSnap = (pendingSheetStep || docDeltaIndices) ? null : (options.beforeSnap || captureWorkspaceSnapshot(false));
      const startEpoch = getHistoryMutationEpoch?.();
      const derivedLocations = [];
      let touchedSheet = null;
      const writtenFormulas = new Map();
      const dirtyRefsBySheet = new Map();
      const recordDirtyRef = (sh, ref) => {
        let list = dirtyRefsBySheet.get(sh);
        if (!list) {
          list = [];
          dirtyRefsBySheet.set(sh, list);
        }
        list.push(ref);
      };
      let touchedDoc = false;
      let focusSlideIdx = null;
      let touchedBaseOrBoard = false;

      // The operations apply as a whole: one that fails (an unknown kind, a protected cell, a range over the limit) puts back what
      // the ones before it changed, so a reply never leaves the document half edited.
      try {
        if (mod === "BASE") {
          touchedBaseOrBoard = extOps.applyBaseOperationsBatch(operations, derivedLocations);
        } else if (mod === "BOARD") {
          touchedBaseOrBoard = extOps.applyBoardOperationsBatch(operations, derivedLocations);
        } else if (mod === "PDF") {
          for (const op of operations) {
            if (!op || typeof op !== "object") throw new Error("유효하지 않은 코파일럿 작업 항목입니다.");
            const kind = String(op.op || op.type || op.kind || "").trim();
            if (kind === "pdf.redact_region") {
              const page = Math.max(1, Number(op.page) || 1);
              const pdfEdit = typeof getPdfEdit === "function" ? getPdfEdit() : null;
              if (typeof pdfEdit?.addRedactionRegion !== "function") {
                throw new Error("PDF 영구 가리기 기능은 현재 지원하지 않습니다.");
              }
              const width = Number(op.width ?? op.w) || 0;
              const height = Number(op.height ?? op.h) || 0;
              pdfEdit.addRedactionRegion({
                page,
                x: Number(op.x) || 0,
                y: Number(op.y) || 0,
                w: width,
                h: height,
                width,
                height,
                verifyZeroResidual: op.verifyZeroResidual !== false,
                text: String(op.text || ""),
              });
              derivedLocations.push({ module: "PDF", page, label: `${page}쪽 영구 가리기` });
              continue;
            }
            if (kind === "pdf.fill_form_field") {
              const fieldName = String(op.fieldName || "").trim();
              if (!fieldName) throw new Error("PDF 양식 필드 이름이 비어 있습니다.");
              const pdfEdit = typeof getPdfEdit === "function" ? getPdfEdit() : null;
              if (typeof pdfEdit?.setFormFieldValue !== "function") {
                throw new Error("PDF 양식 필드 채우기 기능은 현재 지원하지 않습니다.");
              }
              pdfEdit.setFormFieldValue(fieldName, String(op.value ?? ""));
              derivedLocations.push({ module: "PDF", label: `양식 필드: ${fieldName}` });
              continue;
            }
            if (!pdfOps?.applyOperation?.(kind, op, derivedLocations)) {
              throw new Error("지원하지 않는 코파일럿 작업입니다: " + kind);
            }
          }
        } else {
          const runMainLoop = async () => {
            for (const op of operations) {
              if (!op || typeof op !== "object") throw new Error("유효하지 않은 코파일럿 작업 항목입니다.");
              const kind = String(op.op || op.type || op.kind || "").trim();
              if (kind === "sheet.write" || kind === "sheet.format" || kind === "sheet.chart" || sheetOps?.EXTENDED_SHEET_KINDS?.has(kind)) {
                const isTabOp = kind === "sheet.add_sheet" || kind === "sheet.delete_sheet" || kind === "sheet.rename_sheet";
                const sheetName = kind === "sheet.merge_by_schema"
                  ? String(op.targetSheet || getActiveSheetName())
                  : kind === "sheet.add_sheet"
                    ? String(op.name || getActiveSheetName())
                    : String(op.sheet || getActiveSheetName());
                if (!isTabOp && !Object.hasOwn(sheetDataStore, sheetName)) {
                  if (kind !== "sheet.merge_by_schema" && sheetName !== getActiveSheetName()) throw new Error("없는 시트입니다: " + sheetName);
                  sheetDataStore[sheetName] = Object.create(null);
                }
                touchedSheet = kind === "sheet.rename_sheet"
                  ? String(op.newName || sheetName)
                  : kind === "sheet.delete_sheet"
                    ? (Object.keys(sheetDataStore).find((k) => k !== sheetName) || getActiveSheetName())
                    : (op.destSheet ? String(op.destSheet) : sheetName);
                if (kind === "sheet.write") {
                  if (!writtenFormulas.has(sheetName)) writtenFormulas.set(sheetName, new Set());
                  executeSheetWrite(op, sheetDataStore[sheetName], sheetName, derivedLocations, writtenFormulas.get(sheetName));
                  for (const c of Array.isArray(op.cells) ? op.cells : []) {
                    const coord = String(c?.coord || "").trim().toUpperCase();
                    if (coord) recordDirtyRef(sheetName, coord);
                  }
                } else if (kind === "sheet.format") {
                  executeSheetFormat(op, sheetDataStore[sheetName], sheetName, derivedLocations);
                } else if (kind === "sheet.chart") {
                  executeSheetChart(op, sheetName, derivedLocations);
                } else if (sheetOps?.VECTOR_SHEET_KINDS?.has(kind)) {
                  const vecRes = await sheetOps.executeVectorSheetOp(kind, op, {
                    sheetName,
                    sheetDataStore,
                    sheetRowCounts,
                    locations: derivedLocations,
                    getSheetController,
                    sheetStoreHelpers: getSheetStoreHelpers(),
                  });
                  for (const ref of vecRes?.dirtyRefs || []) recordDirtyRef(sheetName, ref);
                } else {
                  sheetOps.executeExtendedSheetOp(kind, op, { sheetName, sheetDataStore, sheetRowCounts, locations: derivedLocations });
                }
              } else if (kind === "doc.append" || kind === "doc.replace_paragraphs" || kind === "doc.replace_span" || kind === "doc.suggest_redline" || kind === "doc.add_comment" || kind === "doc.table_patch_rows" || kind === "doc.scrub_pii" || kind === "doc.format_span" || kind === "doc.format_paragraph" || kind === "doc.update_header_footer" || kind === "doc.add_footnote" || kind === editMode.INSERT_BELOW_KIND) {
                touchedDoc = (await executeDocOperation(kind, op, derivedLocations)) || touchedDoc;
              } else if (kind === "slide.add" || kind === "slide.update" || kind === "slide.add_element" || kind === "slide.delete" || kind === "slide.reorder" || kind === "slide.update_element" || kind === "slide.delete_element" || kind === "slide.update_table_cell" || kind === "slide.set_theme_background") {
                focusSlideIdx = executeSlideOperation(kind, op, derivedLocations);
              } else {
                throw new Error("지원하지 않는 코파일럿 작업입니다: " + kind);
              }
            }
          };
          const editorEl = (mod === "DOC" || mod === "HWP") ? document.getElementById("doc-editor") : null;
          const docBatch = host.__CONSORSOFFICE_DOC_BATCH__;
          if (editorEl && typeof docBatch?.withDocBatch === "function") {
            await docBatch.withDocBatch(editorEl, runMainLoop);
          } else {
            await runMainLoop();
          }
        }

        if (touchedSheet) {
          const sc = getSheetController();
          for (const [sh, refs] of dirtyRefsBySheet.entries()) {
            if (refs.length > 0) sc?.markCellsDirty?.(sh, refs);
          }
          await flushSheetEvaluationAndFormats(touchedSheet, [...(writtenFormulas.get(touchedSheet) || [])]);
        }
        if (touchedDoc) {
          host.__CONSORSOFFICE_DOC_NOTES_API__?.syncAll?.();
          host.__CONSORSOFFICE_COPILOT_INLINE__?.markPagesLossDirty?.(document);
          const panels = getWorkspacePanels();
          panels?.saveActiveDocTabState?.();
          panels?.computeSmartStats?.();
          panels?.renderModuleOutline?.(mod);
        }
        if (focusSlideIdx !== null) {
          const panels = getWorkspacePanels();
          panels?.renderSlideDeck?.(focusSlideIdx);
          panels?.renderModuleOutline?.("SLIDE");
        }
        if (touchedBaseOrBoard) {
          getWorkspacePanels()?.renderModuleOutline?.(mod);
        }
      } catch (err) {
        const reason = String(err?.message || err);
        if (getHistoryMutationEpoch?.() !== startEpoch) {
          throw new Error(reason + " (그 사이 다른 편집이 있어 앞서 적용한 변경을 되돌리지 않았습니다)");
        }
        try {
          if (pendingSheetStep && sheetHistory) {
            const committed = sheetHistory.commit(pendingSheetStep, { compact: false, meta: { actor: "revert", turnId } });
            if (committed && typeof performWorkspaceUndo === "function") {
              await performWorkspaceUndo();
            }
          } else if (docDeltaIndices && beforeDocBlocks && !beforeSnap) {
            applyDocBlockDeltaNodes(beforeDocBlocks, { truncateFrom: docTruncateFrom });
          } else if (beforeSnap) {
            await restoreWorkspaceSnapshot(beforeSnap, undefined, { keepProtections: true, source: "internal-rollback" });
          }
        } catch (restoreErr) {
          throw new Error(reason + " (앞서 적용한 변경을 되돌리지 못했습니다: " + String(restoreErr?.message || restoreErr) + ")");
        }
        throw err;
      }

      // `noCommit`: 한 턴의 되돌리기 한 단계는 부르는 쪽이 마지막에 한 번 남긴다(실제 조작과 섞어 적용할 때).
      if (!options.dryRun && !options.noCommit) {
        const aiMeta = { actor: "ai", turnId };
        const sheetDeltaRecord = pendingSheetStep && sheetHistory
          ? sheetHistory.commit(pendingSheetStep, { meta: aiMeta })
          : null;
        if (pendingSheetStep && !sheetDeltaRecord) {
          const fallbackSnap = beforeSnap || captureWorkspaceSnapshot(false);
          recordCommittedAiTurn(fallbackSnap, turnId, mod, derivedLocations);
        } else if (docDeltaIndices && beforeDocBlocks) {
          const afterDocBlocks = captureDocBlocksAt(docDeltaIndices);
          recordCommittedAiTurn(beforeSnap, turnId, mod, derivedLocations, {
            docBlockDelta: {
              module: "DOC",
              beforeBlocks: beforeDocBlocks,
              afterBlocks: afterDocBlocks,
              ...(docTruncateFrom !== null ? { truncateFrom: docTruncateFrom } : {}),
            },
          });
        } else {
          recordCommittedAiTurn(beforeSnap, turnId, mod, derivedLocations, { sheetDeltaRecord });
        }
        noteActivity?.();
      }
      return { applied: true, locations: derivedLocations };
    }

    async function dryRunVerifyOperations(mod, operations, invokeIpc, options = {}) {
      if (typeof host.__CONSORSOFFICE_COPILOT_VERIFY_OPS__ !== "function") return { ok: true, issues: [] };
      return host.__CONSORSOFFICE_COPILOT_VERIFY_OPS__(mod, operations, {
        document, invokeIpc, slideDeckState, getActiveSlideIndex, sheetDataStore, sheetRowCounts, sheetOps,
        sheetStoreHelpers: getSheetStoreHelpers(),
        getActiveSheetName, getSheetController, docBlocksOf, buildDocBlockElement, executeSlideOperation,
        getHwpSnapshot: extOps.getHwpSnapshot,
        forInsertBelow: options.forInsertBelow === true,
      });
    }

    // 적용 직전 검사: 제자리 교체는 개체가 든 DOC·HWP 문단을 막고, 아래에 삽입(`doc.insert_below`)은 통과시킨다.
    async function verifyApplyOperations(mod, operations) {
      if (mod === "HWP") {
        if (!extOps.getEmbedHwpHost()) return { ok: true, issues: [] };
        return dryRunVerifyOperations(mod, operations, undefined, { forInsertBelow: false });
      }
      if (mod === "DOC") return dryRunVerifyOperations(mod, operations, undefined, { forInsertBelow: false });
      return { ok: true, issues: [] };
    }

    // 적용 전 자기 검토(Review): 공유 도구 레지스트리의 스키마·모듈·도메인 검증과 적용 직전
    // 레이아웃/개체 검사를 함께 통과해야 실제 적용 경로로 넘어간다.
    async function reviewApplyOperations(mod, operations) {
      const list = Array.isArray(operations) ? operations : [];
      const verifyDomain = async (targetMod, listOps) => {
        const verdict = await verifyApplyOperations(targetMod, listOps);
        return verdict && typeof verdict === "object" ? verdict : { ok: true, issues: [] };
      };
      if (toolRegistry?.reviewOperations) {
        const gate = await toolRegistry.reviewOperations(mod, list, { verifyDomain });
        const ok = gate?.ok === true;
        const issues = Array.isArray(gate?.issues) ? gate.issues : [];
        return {
          ok,
          issues: ok ? [] : (issues.length > 0 ? issues : ["적용할 수 없는 편집입니다."]),
          stage: "review",
          checkedCount: list.length,
          ...(gate?.summary ? { summary: gate.summary } : {}),
        };
      }
      const fallback = await verifyDomain(mod, list);
      return {
        ok: fallback.ok !== false,
        issues: Array.isArray(fallback.issues) ? fallback.issues : [],
        stage: "review",
        checkedCount: list.length,
      };
    }

    const readExecutors = {
      read_doc_blocks: (args, ctx) => extOps.readDocBlocksTool(ctx?.mod || getActiveModule(), args, docBlocksOf),
      read_hwp_outline: (args) => extOps.readHwpOutlineTool?.(args) || Promise.resolve({ outlineSummary: "", items: [] }),
      read_hwp_table_rows: (args) => extOps.readHwpTableRowsTool?.(args) || Promise.resolve({ rows: [], lines: [] }),
      read_hwp_fields: (args) => extOps.readHwpFieldsTool?.(args) || Promise.resolve({ fields: [], fieldMap: Object.create(null), count: 0, lines: [] }),
      verify_doc_numbers: async (args, ctx) => {
        const mod = ctx?.mod || getActiveModule();
        const result = await (extOps.verifyDocNumbersTool?.(mod, args, docBlocksOf) || Promise.resolve({ ok: true, matched: [], mismatched: [], lines: [] }));
        if (mod === "DOC" || mod === "SHEET") {
          host.__CONSORSOFFICE_COPILOT_OVERVIEW_RULER__?.syncFromCopilot?.({
            module: mod,
            mismatches: Array.isArray(result?.mismatched) ? result.mismatched : [],
          });
        }
        return result;
      },
      read_base_records: (args) => extOps.readBaseRecordsTool(args),
      read_slides: (args) => slideRead.readSlidesTool(args),
      read_sheet_range: (args) => sheetOps.readSheetRangeTool(args, { sheetDataStore, getActiveSheetName, getSheetController }),
      find_sheet_cells: (args) => sheetOps.findSheetCellsTool(args, { sheetDataStore, getActiveSheetName, getSheetController }),
      trace_sheet_dependencies: (args) => sheetOps.traceSheetDependenciesTool(args, { sheetDataStore, getActiveSheetName, getSheetController }),
      trace_sheet_precedents: (args) => sheetOps.traceSheetPrecedentsTool(args, { sheetDataStore, getActiveSheetName, getSheetController, sheetStoreHelpers: getSheetStoreHelpers() }),
      detect_sheet_anomalies: (args) => sheetOps.detectSheetAnomaliesTool(args, { sheetDataStore, getActiveSheetName, getSheetController, sheetStoreHelpers: getSheetStoreHelpers() }),
      search_pdf_pages: (args) => extOps.searchPdfPagesTool(args),
    };
    const toolRegistryApi = host.__CONSORSOFFICE_COPILOT_TOOL_REGISTRY__;
    const toolRegistry = toolRegistryApi?.createDefaultToolRegistry?.(readExecutors, {
      verifyDomain: (m, list) => {
        const normalized = normalizeOperations(m, list);
        return dryRunVerifyOperations(m, normalized, undefined, {
          forInsertBelow: (m === "DOC" || m === "HWP") && editMode?.canInsertBelow?.(m, normalized) === true,
        });
      },
    }) || null;
    toolRegistry?.bindEditExecutor?.((op, args, ctx) => applyOperations(ctx?.mod || getActiveModule(), "edit", [{ ...args, op }], ctx?.turnId));
    toolRegistryApi?.registerActiveRegistry?.(toolRegistry);

    function syncSharedReadTools(specs) {
      return toolRegistry?.syncSharedReadTools?.(specs) || 0;
    }

    async function executeReadTool(mod, toolName, args) {
      const entry = toolRegistry?.getTool(toolName);
      if ((entry?.category === "read" || entry?.category === "read_ext") && typeof entry.execute === "function") return entry.execute(args || {}, { mod });
      const fn = readExecutors[toolName];
      if (fn) return fn(args || {}, { mod });
      throw new Error("알 수 없는 조회 도구입니다: " + toolName);
    }

    /**
     * 포인터가 편집할 곳으로 가서 선택하고 글을 한 자씩 쳐 넣는 연출을 한 뒤 연산을 적용한다. 적용은 연출이 끝난 다음 한 번이고 되돌리기도 한 단계다.
     * 연출을 멈추면(중지, 손을 댐) 쓰던 부분까지만 적용한다. 움직임 줄이기가 켜져 있으면 연출 없이 바로 적용한다.
     */
    async function applyOperationsAnimated(mod, mode, operations, turnId, options = {}) {
      if (!canApply(mod, mode, operations)) return { applied: false, locations: [] };
      if (!options.preReviewed) {
        const verdict = await reviewApplyOperations(mod, operations);
        if (typeof options.isCancelled === "function" && options.isCancelled()) {
          return { applied: false, locations: [] };
        }
        if (!verdict.ok) {
          throw new Error((verdict.issues || []).join("; ") || "적용할 수 없는 편집입니다.");
        }
      }
      const instant = options.instantApply !== undefined
        ? Boolean(options.instantApply)
        : Boolean(deps.isInstantApply?.());
      // 내장 HWP 편집기와 delta 기반 SHEET/즉시 적용 DOC 세션은 전체 작업공간 스냅숏(`captureWorkspaceSnapshot`)을 뜨지 않는다 (P2-12).
      const useSheetDelta = mod === "SHEET" && Boolean(getSheetHistory());
      const docEditorPre = mod === "DOC" ? document.getElementById("doc-editor") : null;
      const docTracking = Boolean(docEditorPre && (docHtml?.isTrackChangesActive?.(docEditorPre) || docEditorPre.dataset?.eoTrackChanges === "true"));
      const useDocDelta = instant && Boolean(docEditorPre && collectDocDeltaIndices(mod, operations, docBlocksOf(docEditorPre), docTracking));
      const beforeSnap = (mod === "HWP" && extOps.getEmbedHwpHost()) || useSheetDelta || useDocDelta ? undefined : captureWorkspaceSnapshot(false);
      // instantApply 기본값(true) 또는 움직임 줄이기 상태에서는 가짜 포인터·타이핑 연출을 건너뛰고 즉시 반영한다.
      if (instant) {
        const applied = await applyOperations(mod, mode, operations, turnId, { beforeSnap });
        return { ...applied, interrupted: false, instant: true };
      }
      // 포인터가 실제 화면 요소를 조작하는 구간이 있으면 그 흐름이 맡는다. 움직임 줄이기가 켜져 있으면 조작도 연출도 없이 바로 적용한다.
      const segments = isReducedMotion() ? [] : realTurn.segment(mod, operations);
      if (segments.some((segment) => segment.real)) {
        const pendingSheetStep = useSheetDelta ? getSheetHistory().begin(computeSheetScope(operations)) : null;
        return realTurn.apply(mod, mode, operations, turnId, segments, beforeSnap, {
          instantApply: false,
          canAutoScroll: typeof options.canAutoScroll === "function" ? options.canAutoScroll : canAutoScroll,
          ...(pendingSheetStep ? { pendingSheetStep } : {}),
        });
      }
      const run = performer.perform(mod, operations, {
        canAutoScroll: typeof options.canAutoScroll === "function" ? options.canAutoScroll : canAutoScroll,
      });
      activeRun = run;
      let result;
      try {
        result = await run.done;
      } finally {
        endRun();
      }
      if (result.discarded) return { applied: false, locations: [], interrupted: true, discarded: true };
      if (result.operations.length === 0) return { applied: false, locations: [], interrupted: result.interrupted };
      const applied = await applyOperations(mod, mode, result.operations, turnId, { beforeSnap });
      return { ...applied, interrupted: result.interrupted };
    }

    /**
     * PDF 답변이 인용한 쪽(위치 칩의 `page`)으로 포인터가 가서 쪽을 강조한다(PD-387). 편집이 없는 연출이라 문서는 바뀌지 않는다.
     * 인용이 없거나, 다른 연출이 돌고 있거나, 움직임 줄이기가 켜져 있으면 아무것도 하지 않는다.
     */
    async function pointAtPdfPages(locations) {
      if (Boolean(deps.isInstantApply?.())) return;
      const steps = (Array.isArray(locations) ? locations : [])
        .filter((loc) => loc?.module === "PDF" && Number.isInteger(loc.page))
        .map((loc) => ({ op: "pdf.point", page: loc.page }));
      if (steps.length === 0 || activeRun !== null) return;
      const run = performer.perform("PDF", steps);
      if (!run.active) return;
      activeRun = run;
      try {
        await run.done;
      } finally {
        endRun();
      }
    }

    // A restore would drop whatever the user did after the turn, so the undo is gone once the history moved.
    function canUndoTurn(turnId) {
      if (!lastUndoEntry || lastUndoEntry.turnId !== turnId) return false;
      if (lastUndoEntry.hwpEmbed) {
        return extOps.canUndoHwpSync
          ? extOps.canUndoHwpSync(lastUndoEntry.afterGeneration)
          : Boolean(extOps.getEmbedHwpHost());
      }
      return getHistoryMutationEpoch?.() === lastUndoEntry.epoch;
    }

    // Whether this turn still has an undo entry, usable or not (it stops being usable once the user edited).
    function hasUndoEntry(turnId) {
      return Boolean(lastUndoEntry && lastUndoEntry.turnId === turnId);
    }

    async function undoLastTurn(turnId) {
      if (!lastUndoEntry || (turnId !== undefined && lastUndoEntry.turnId !== turnId)) return false;
      if (lastUndoEntry.hwpEmbed) {
        const gen = lastUndoEntry.afterGeneration;
        const steps = Number.isInteger(lastUndoEntry.undoSteps) && lastUndoEntry.undoSteps > 0 ? lastUndoEntry.undoSteps : 1;
        const ok = await extOps.undoHwpTurn(gen, steps);
        if (ok) {
          lastUndoEntry = null;
          noteActivity?.();
        }
        return ok;
      }
      if (getHistoryMutationEpoch?.() !== lastUndoEntry.epoch) return false;
      const entryTurnId = lastUndoEntry.turnId;
      const snap = lastUndoEntry.snapshot;
      const sheetDeltaRecord = lastUndoEntry.sheetDeltaRecord || null;
      const docBlockDelta = lastUndoEntry.docBlockDelta || null;
      const currentSnap = (sheetDeltaRecord || (docBlockDelta && !snap)) ? null : captureWorkspaceSnapshot(false);
      lastUndoEntry = null;
      if (typeof performWorkspaceUndo === "function" && (snap || sheetDeltaRecord || docBlockDelta)) {
        // The accepted turn is one workspace step: step it through the history so the undo stack moves it to redo and a
        // redo brings the same state back instead of leaving a stale step that repeats the already-restored state.
        if (!(await performWorkspaceUndo())) return false;
      } else if (docBlockDelta && !snap) {
        if (!applyDocBlockDeltaNodes(docBlockDelta.beforeBlocks, { truncateFrom: docBlockDelta.truncateFrom ?? null }).ok) return false;
        const panels = getWorkspacePanels();
        panels?.saveActiveDocTabState?.();
        panels?.computeSmartStats?.();
        panels?.renderModuleOutline?.(docBlockDelta.module || "DOC");
      } else if (snap) {
        await restoreWorkspaceSnapshot(snap, undefined, { keepProtections: true, source: "undo" });
      } else {
        return false;
      }
      onAiTurnUndone?.({
        turnId: entryTurnId,
        ...(sheetDeltaRecord ? { sheetDeltaRecord } : docBlockDelta && !snap ? { docBlockDelta } : { beforeSnapshot: currentSnap, afterSnapshot: snap }),
        epochAfter: getHistoryMutationEpoch?.(),
      });
      host.__CONSORSOFFICE_DOC_NOTES_API__?.syncAll?.();
      host.__CONSORSOFFICE_COPILOT_INLINE__?.markPagesLossDirty?.(document);
      noteActivity?.();
      return true;
    }

    async function verifyFingerprintAsync(mod, operations, expectedFp) {
      if (mod === "HWP" && extOps.getEmbedHwpHost()) {
        return extOps.verifyHwpFingerprintAsync(expectedFp);
      }
      return preview.fingerprint(mod, operations) === expectedFp;
    }

    // 편집 방식 판정이 쓰는 문서 상태: 시트 쓰기 대상 셀이 차 있는지.
    const editProbe = {
      isCellFilled(op, coord) {
        const entry = sheetDataStore[String(op?.sheet || getActiveSheetName())]?.[coord.trim().toUpperCase()];
        return Boolean(entry && (entry.formula || String(entry.value ?? "") !== ""));
      },
    };

    // 아래에 삽입: 교체 연산을 원문 아래에 새 문단을 넣는 연산으로 바꾼다(문단 글은 지금 문서에서 읽는다).
    function insertBelowOperations(mod, operations) {
      const embedHwp = mod === "HWP" && Boolean(extOps.getEmbedHwpHost());
      const snapshot = embedHwp ? extOps.getHwpSnapshot() : null;
      if (embedHwp && !snapshot) throw new Error("HWP 문서를 아직 읽지 못했습니다.");
      const blocks = snapshot ? null : docBlocksOf(document.getElementById("doc-editor"));
      const plainOf = (el) => (docHtml?.plainActiveTextOfBlock ? docHtml.plainActiveTextOfBlock(el) : String(el.textContent || ""));
      const reader = snapshot
        ? { count: snapshot.totalParagraphs || 0, text: (index) => snapshot.byIndex?.get(index)?.text ?? null }
        : {
            count: blocks.length,
            text: (index) => plainOf(blocks[index]),
            shape: (index) => {
              const tag = String(blocks[index].tagName || "").toLowerCase();
              return { tag, items: tag === "ul" || tag === "ol" ? Array.from(blocks[index].querySelectorAll("li")).map(plainOf) : [] };
            },
          };
      return editMode.toInsertBelowOperations(operations, reader);
    }

    function detectStagedCollision(change, liveCtx = {}) {
      const editor = document.getElementById("doc-editor");
      const liveBlockTexts = (change?.mod === "DOC" || change?.mod === "HWP") && editor
        ? docBlocksOf(editor).map((el) => (docHtml ? docHtml.serializeBlockForContext(el) : String(el.textContent || "")))
        : undefined;
      return editMode.detectStagedCollision(change, {
        activeSheet: getActiveSheetName(),
        sheetDataStore,
        liveEpoch: getHistoryMutationEpoch?.(),
        liveBlockTexts,
        ...liveCtx,
      });
    }

    function toSideBySideCompareOps(operations) {
      return sheetOps?.toSideBySideCompareOps
        ? sheetOps.toSideBySideCompareOps(operations, sheetDataStore, getActiveSheetName(), {
          hasSession: Boolean(getSheetStoreHelpers()?.runVectorOp),
        })
        : operations;
    }

    const locateTarget = (loc) => extOps.locateTarget?.(loc, { docBlocksOf }) ?? Promise.resolve(false);

    return {
      getSelectionLabel, freezeSheetSelection, extractSheetSelectionMeta, extractContext, extractContextAsync,
      syncVisibleSheetViewport, applyDocBlockDeltaNodes,
      refreshHwpSnapshot: extOps.refreshHwpSnapshot, getCommandTarget, snapshotTarget,
      highlightHwpTarget: extOps.highlightHwpTarget,
      clearHwpHighlight: extOps.clearHwpHighlight,
      undoHwpTurn: extOps.undoHwpTurn,
      applyOperations, applyOperationsAnimated, pointAtPdfPages, dryRunVerifyOperations,
      executeReadTool, verifyFingerprintAsync, reviewApplyOperations, syncSharedReadTools, getToolRegistry: () => toolRegistry,
      setPresenceCursorHook: (fn) => { presenceCursorHook = typeof fn === "function" ? fn : null; },
      // 쓰던 부분도 적용하지 않고 버린다(새 대화).
      stopPerformance: () => activeRun?.stop(), abortPerformance: () => activeRun?.discard(),
      pausePerformance: () => activeRun?.pause?.(),
      resumePerformance: () => activeRun?.resume?.(),
      isPerformancePaused: () => Boolean(activeRun?.isPaused?.()),
      skipPerformance: () => activeRun?.skip?.(),
      whenIdle,
      // 제안 때 활성 슬라이드를 연산에 고정한다(수락 전에 다른 슬라이드로 옮겨도 제안한 슬라이드에 적용한다).
      normalizeOperations, editProbe, insertBelowOperations, verifyApplyOperations, isPerforming: () => activeRun !== null,
      buildChanges(mod, operations) {
        const list = Array.isArray(operations) ? operations : [];
        const specialKinds = mod === "DOC"
          ? new Set(["doc.format_span", "doc.format_paragraph", "slide.delete", "slide.reorder", "slide.update_element"])
          : new Set(["slide.delete", "slide.reorder", "slide.update_element"]);
        if (!list.some((op) => specialKinds.has(String(op?.op || op?.type || op?.kind || "").trim()))) {
          return preview.buildChanges(mod, list);
        }
        const entries = [];
        for (const op of list) {
          const kind = String(op?.op || op?.type || op?.kind || "").trim();
          if (mod === "DOC" && (kind === "doc.format_span" || kind === "doc.format_paragraph")) {
            const idx = Number(op.index) || 0;
            entries.push({
              id: "item-" + entries.length,
              kind: "format",
              label: kind === "doc.format_span" ? `문단 ${idx + 1} 글자 서식` : `문단 ${idx + 1} 문단 서식`,
              segments: [],
              location: { module: mod, paragraphIndex: idx },
              status: "pending",
              op,
            });
          } else if (kind === "slide.delete") {
            const idx = Number(op.index) || 0;
            entries.push({
              id: "item-" + entries.length,
              kind: "replace",
              label: `슬라이드 ${idx + 1} 삭제`,
              segments: [],
              location: { module: "SLIDE", slideIndex: idx },
              status: "pending",
              op,
            });
          } else if (kind === "slide.reorder") {
            entries.push({
              id: "item-" + entries.length,
              kind: "format",
              label: `슬라이드 ${Number(op.fromIndex) + 1} -> ${Number(op.toIndex) + 1}`,
              segments: [],
              location: { module: "SLIDE", slideIndex: Number(op.toIndex) || 0 },
              status: "pending",
              op,
            });
          } else if (kind === "slide.update_element") {
            const idx = Number(op.index) || 0;
            entries.push({
              id: "item-" + entries.length,
              kind: "replace",
              label: `슬라이드 ${idx + 1} 개체 수정 (${op.elementId || ""})`,
              segments: [],
              location: { module: "SLIDE", slideIndex: idx },
              status: "pending",
              op,
            });
          } else {
            const sub = preview.buildChanges(mod, [op]);
            for (const e of sub.entries || []) entries.push({ ...e, id: "item-" + entries.length });
          }
        }
        return { entries: entries.slice(0, 40), omitted: Math.max(0, entries.length - 40), omittedOps: entries.slice(40).map((e) => e.op).filter(Boolean) };
      },
      fingerprint: preview.fingerprint, renderChangeList: preview.renderList,
      showDocPreview: preview.showDocOverlays, showPreview: preview.showOverlays, setPreviewBusy: preview.setBusy, clearPreview: preview.clear,
      stageShadowPatch: preview.stageShadowPatch,
      getShadowPatch: preview.getShadowPatch,
      showSheetShadowOverlay: preview.showSheetShadowOverlay,
      discardShadow: preview.discardShadow,
      getSweepController: preview.getSweepController,
      detectStagedCollision,
      toSideBySideCompareOps,
      canUndoTurn, hasUndoEntry, undoLastTurn, locateTarget,
      clearUndo: () => { lastUndoEntry = null; },
    };
  }

  host.__CONSORSOFFICE_CREATE_COPILOT_ACTIONS__ = createCopilotActions;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
