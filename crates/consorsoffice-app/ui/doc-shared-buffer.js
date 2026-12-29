(function (host) {
  "use strict";

  // DOC·SHEET·SLIDE 새 창 실시간 공유 버퍼 컨트롤러 (PD-1130, PD-1135).
  // Coordinates live bidirectional editing, formatting, sheet/slide structural updates, undo/redo,
  // dirty/save/save-as state, `:1`/`:2` title numbering, and peer-aware close handling across
  // multiple windows sharing the same document, workbook, or presentation over BroadcastChannel
  // with a localStorage fallback.
  // Standalone `?recover=<id>` windows (without `shared`) stay independent (PD-561 recovery).

  const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
  const SHARED_MODULES = new Set(["DOC", "SHEET", "SLIDE"]);
  const CHANNEL_PREFIX = "consorsoffice-doc-shared-v1-";
  const STORAGE_MSG_PREFIX = "consorsoffice.doc-shared.msg.v1.";
  const STORAGE_PEERS_PREFIX = "consorsoffice.doc-shared.peers.v1.";
  const MAX_MSG_BYTES = 16 * 1024 * 1024;
  const MAX_PEERS = 32;
  const MAX_HISTORY_SYNC = 40;
  const MAX_SEEN_IDS = 256;
  const MAX_SHEETS = 256;
  const MAX_SHEET_NAME_LEN = 128;
  const MAX_SHEET_CELLS = 250000;
  const MAX_SLIDES = 2000;
  const MAX_SLIDE_ELEMENTS = 500;
  const PEER_STALE_MS = 30 * 60 * 1000;
  const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
  const SAFE_DATA_IMAGE_RE = /^data:image\/(png|jpeg|jpg|gif|webp|bmp);base64,[A-Za-z0-9+/=\s]+$/i;

  function randomToken(env, prefix) {
    const c = env?.crypto || host.crypto;
    if (c && typeof c.randomUUID === "function") {
      return prefix + c.randomUUID().replaceAll("-", "").slice(0, 16);
    }
    if (c && typeof c.getRandomValues === "function") {
      const bytes = c.getRandomValues(new Uint8Array(8));
      return prefix + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    }
    return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  }

  function validId(raw) {
    return typeof raw === "string" && ID_PATTERN.test(raw);
  }

  function sanitizeTitle(raw) {
    return String(raw || "")
      .split(/[\\/]/)
      .pop()
      .trim()
      .slice(0, 200);
  }

  function isPlainObject(val) {
    return Boolean(val) && typeof val === "object" && !Array.isArray(val);
  }

  function hasForbiddenOwnKey(obj) {
    if (!isPlainObject(obj)) return false;
    for (const key of Object.keys(obj)) {
      if (FORBIDDEN_KEYS.has(key)) return true;
    }
    return false;
  }

  function isSafeSharedUrl(raw, { allowDataImage = false, allowSlide = false } = {}) {
    if (typeof raw !== "string") return false;
    const str = raw.trim();
    if (!str) return true;
    if (/[\u0000-\u001f\u007f-\u009f]/.test(str)) return false;
    if (str.startsWith("//") || str.startsWith("\\\\")) return false;
    if (allowDataImage && SAFE_DATA_IMAGE_RE.test(str)) return true;
    const colonIdx = str.indexOf(":");
    const slashIdx = str.indexOf("/");
    const questionIdx = str.indexOf("?");
    const hashIdx = str.indexOf("#");
    if (colonIdx >= 0) {
      const firstDelim = Math.min(
        slashIdx >= 0 ? slashIdx : Infinity,
        questionIdx >= 0 ? questionIdx : Infinity,
        hashIdx >= 0 ? hashIdx : Infinity,
      );
      if (colonIdx < firstDelim) {
        const scheme = str.slice(0, colonIdx).toLowerCase();
        if (scheme === "http" || scheme === "https" || scheme === "mailto" || scheme === "file") return true;
        if (allowSlide && scheme === "slide") return true;
        return false;
      }
    }
    return true;
  }

  function isSafeDocTab(docTab) {
    if (!docTab || typeof docTab !== "object") return false;
    const utils = host.__CONSORSOFFICE_WORKSPACE_SESSION_UTILS__;
    if (typeof utils?.isRestorableSnapshot === "function") {
      return utils.isRestorableSnapshot({
        docTabs: { DOC: docTab },
        sheets: {},
        slides: [],
      });
    }
    return Array.isArray(docTab.editorNodes);
  }

  function isSafeSheetState(sheetState) {
    if (!isPlainObject(sheetState) || hasForbiddenOwnKey(sheetState)) return false;
    const sheets = sheetState.sheets;
    if (!isPlainObject(sheets) || hasForbiddenOwnKey(sheets)) return false;
    const sheetNames = Object.keys(sheets);
    if (sheetNames.length === 0 || sheetNames.length > MAX_SHEETS) return false;
    let cellCount = 0;
    for (const name of sheetNames) {
      if (typeof name !== "string" || name.length === 0 || name.length > MAX_SHEET_NAME_LEN || FORBIDDEN_KEYS.has(name)) {
        return false;
      }
      const map = sheets[name];
      if (!isPlainObject(map) || hasForbiddenOwnKey(map)) return false;
      for (const ref of Object.keys(map)) {
        if (FORBIDDEN_KEYS.has(ref)) return false;
        cellCount += 1;
        if (cellCount > MAX_SHEET_CELLS) return false;
        const entry = map[ref];
        if (entry === null || entry === undefined) continue;
        if (!isPlainObject(entry) || hasForbiddenOwnKey(entry)) return false;
        if (entry.link !== undefined && entry.link !== null) {
          const url = typeof entry.link === "string" ? entry.link : entry.link?.url || entry.link?.target || "";
          if (url && !isSafeSharedUrl(String(url))) return false;
        }
      }
    }
    if (sheetState.sheetOrder !== undefined) {
      if (!Array.isArray(sheetState.sheetOrder) || sheetState.sheetOrder.length > MAX_SHEETS) return false;
      for (const s of sheetState.sheetOrder) {
        if (typeof s !== "string" || s.length === 0 || s.length > MAX_SHEET_NAME_LEN || FORBIDDEN_KEYS.has(s)) return false;
      }
    }
    for (const key of ["sheetRowCounts", "sheetColumnWidths", "sheetRules", "sheetLayout", "customTableStyles"]) {
      const val = sheetState[key];
      if (val !== undefined && val !== null && (!isPlainObject(val) || hasForbiddenOwnKey(val))) return false;
    }
    if (sheetState.definedNames !== undefined && sheetState.definedNames !== null) {
      if (Array.isArray(sheetState.definedNames)) {
        if (sheetState.definedNames.length > 4096) return false;
        for (const item of sheetState.definedNames) {
          if (item !== null && (!isPlainObject(item) || hasForbiddenOwnKey(item))) return false;
        }
      } else if (!isPlainObject(sheetState.definedNames) || hasForbiddenOwnKey(sheetState.definedNames)) {
        return false;
      }
    }
    return true;
  }

  function isSafeSlideState(slideState) {
    if (!isPlainObject(slideState) || hasForbiddenOwnKey(slideState)) return false;
    const slides = slideState.slides;
    if (!Array.isArray(slides) || slides.length === 0 || slides.length > MAX_SLIDES) return false;
    const utils = host.__CONSORSOFFICE_WORKSPACE_SESSION_UTILS__;
    if (typeof utils?.isRestorableSnapshot === "function") {
      if (!utils.isRestorableSnapshot({ docTabs: {}, sheets: {}, slides })) return false;
    }
    for (const slide of slides) {
      if (!isPlainObject(slide) || hasForbiddenOwnKey(slide)) return false;
      if (slide.elements !== undefined) {
        if (!Array.isArray(slide.elements) || slide.elements.length > MAX_SLIDE_ELEMENTS) return false;
        for (const el of slide.elements) {
          if (!isPlainObject(el) || hasForbiddenOwnKey(el)) return false;
          for (const urlField of ["src", "href", "url", "link", "actionTarget"]) {
            if (typeof el[urlField] === "string" && el[urlField]) {
              if (!isSafeSharedUrl(el[urlField], { allowDataImage: true, allowSlide: true })) return false;
            }
          }
          if (el.action && typeof el.action === "object" && typeof el.action.target === "string" && el.action.target) {
            if (!isSafeSharedUrl(el.action.target, { allowSlide: true })) return false;
          }
        }
      }
    }
    return true;
  }

  function extractSheetStateFromRecord(record) {
    if (!record || record.kind !== undefined || !record.sheets) return null;
    return {
      sheets: structuredClone(record.sheets),
      sheetRowCounts: structuredClone(record.sheetRowCounts || {}),
      sheetColumnWidths: structuredClone(record.sheetColumnWidths || {}),
      sheetRules: structuredClone(record.sheetRules || {}),
      sheetLayout: structuredClone(record.sheetLayout || {}),
      workbookTheme: record.workbookTheme ?? null,
      date1904: record.date1904 === true,
      defaultFont: structuredClone(record.defaultFont ?? null),
      calcOptions: structuredClone(record.calcOptions ?? null),
      workbookProps: structuredClone(record.workbookProps ?? null),
      customTableStyles: structuredClone(record.customTableStyles || {}),
      cellStyles: structuredClone(record.cellStyles || []),
      definedNames: structuredClone(record.definedNames || {}),
      sheetOrder: Array.isArray(record.sheetOrder) ? record.sheetOrder.slice() : Object.keys(record.sheets),
    };
  }

  function reconstructPreSheetStateFromDelta(record, baseState) {
    const D = host.__CONSORSOFFICE_SHEET_DELTA__;
    if (!D || !record || record.kind !== "delta" || !baseState?.sheets) return null;
    const pre = structuredClone(baseState);
    for (const entry of record.sheets || []) {
      const now = entry.alias ?? entry.name;
      if (entry.absent) {
        delete pre.sheets[now];
        continue;
      }
      let map = pre.sheets[now] ? pre.sheets[now] : {};
      if (record.shift && record.shift.sheet === entry.name) {
        map = D.shiftMap(map, record.shift).map;
      }
      if (entry.alias) delete pre.sheets[entry.alias];
      D.apply(map, entry.delta);
      pre.sheets[entry.name] = map;
    }
    if (record.parts && typeof record.parts === "object") {
      for (const [k, v] of Object.entries(record.parts)) {
        pre[k] = structuredClone(v);
      }
    }
    return pre;
  }

  function createDocSharedBuffer(deps) {
    const doc = deps.document || host.document;
    const env = deps.env || host;
    const getActiveModule = deps.getActiveModule || (() => "DOC");
    const getWindowBridge = deps.getWindowBridge || (() => host.__CONSORSOFFICE_WINDOW_BRIDGE__?.instance || null);
    const getWorkspaceSession = deps.getWorkspaceSession || (() => null);
    const getWorkspacePanels = deps.getWorkspacePanels || (() => null);
    const getRibbonHistory = deps.getRibbonHistory || (() => null);
    const getDocRuns = deps.getDocRuns || (() => host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__ || null);
    const isComposing = deps.isComposing || (() => false);
    const docTabStore = deps.docTabStore || null;

    const instanceId = validId(deps.getWindowId?.()) ? deps.getWindowId() : randomToken(env, "v");
    let groupId = "";
    let groupModule = "";
    let viewIndex = 0;
    let rev = 0;
    let applyingRemote = false;
    let publishScheduled = false;
    let pendingUndoPreState = null;
    let lastPublishedFingerprint = "";
    let lastPublishedState = null;
    let channel = null;
    let editorObserver = null;
    let joined = false;
    const peers = new Map();
    const seenMsgIds = [];
    const seenMsgSet = new Set();

    const storage = () => {
      try {
        const s = env.localStorage;
        return s && typeof s.getItem === "function" ? s : null;
      } catch {
        return null;
      }
    };

    const editorEl = () => doc?.getElementById?.("doc-editor") || null;
    const topPaneEl = () => doc?.querySelector?.(".doc-scroll-container") || null;
    const bottomPaneEl = () => doc?.getElementById?.("doc-split-pane-bottom") || null;
    const bottomEditorEl = () => doc?.getElementById?.("doc-editor-split") || null;
    const domDiff = () => host.__CONSORSOFFICE_DOC_DOM_DIFF__ || null;

    const activeSharedModule = () => {
      const mod = getActiveModule();
      if (!SHARED_MODULES.has(mod)) return "";
      if (joined && groupModule && groupModule !== mod) return "";
      return mod;
    };

    function rememberMsgId(id) {
      if (!id || seenMsgSet.has(id)) return false;
      seenMsgSet.add(id);
      seenMsgIds.push(id);
      while (seenMsgIds.length > MAX_SEEN_IDS) {
        const dropped = seenMsgIds.shift();
        seenMsgSet.delete(dropped);
      }
      return true;
    }

    function peersStorageKey(gid) {
      return STORAGE_PEERS_PREFIX + gid;
    }

    function msgStorageKey(gid) {
      return STORAGE_MSG_PREFIX + gid;
    }

    function readStoredPeers(gid) {
      const out = new Map();
      if (!gid) return out;
      const store = storage();
      if (!store) return out;
      try {
        const raw = store.getItem(peersStorageKey(gid));
        if (!raw || raw.length > 65536) return out;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object") return out;
        const now = Date.now();
        for (const [id, entry] of Object.entries(parsed)) {
          if (out.size >= MAX_PEERS) break;
          if (!validId(id)) continue;
          const idx = Number(entry?.viewIndex);
          const at = Number(entry?.lastSeen);
          if (!Number.isInteger(idx) || idx < 1 || idx > MAX_PEERS) continue;
          if (Number.isFinite(at) && now - at > PEER_STALE_MS) continue;
          out.set(id, { viewIndex: idx, lastSeen: Number.isFinite(at) ? at : now });
        }
      } catch {
        // Ignore corrupt peer entry.
      }
      return out;
    }

    function writeStoredPeers(gid) {
      if (!gid) return;
      const store = storage();
      if (!store) return;
      try {
        if (peers.size === 0) {
          store.removeItem(peersStorageKey(gid));
          return;
        }
        const obj = {};
        for (const [id, entry] of peers.entries()) {
          obj[id] = { viewIndex: entry.viewIndex, lastSeen: entry.lastSeen };
        }
        store.setItem(peersStorageKey(gid), JSON.stringify(obj));
      } catch {
        // Storage unavailable.
      }
    }

    function allocateViewIndex(map) {
      const used = new Set();
      for (const entry of map.values()) used.add(entry.viewIndex);
      let candidate = 1;
      while (used.has(candidate) && candidate <= MAX_PEERS) candidate += 1;
      return candidate;
    }

    function syncPeerTitleState() {
      const peerCount = Math.max(0, peers.size - 1);
      const shownIndex = peerCount > 0 ? viewIndex : 0;
      getWindowBridge()?.setSharedViewState?.({
        groupId,
        viewIndex: shownIndex,
        peerCount,
      });
    }

    function stateFingerprint(mod, state) {
      const fn = host.__CONSORSOFFICE_WORKSPACE_SESSION_UTILS__?.moduleFingerprint;
      if (typeof fn === "function") {
        if (mod === "DOC") return fn({ docTabs: { DOC: state } }, "DOC");
        if (mod === "SHEET") return fn(state || {}, "SHEET");
        if (mod === "SLIDE") return fn({ slides: state?.slides || [] }, "SLIDE");
      }
      return JSON.stringify(state || null);
    }

    function currentModuleState(mod, { syncDom = true } = {}) {
      if (mod === "DOC") {
        if (syncDom) getWorkspacePanels()?.saveActiveDocTabState?.();
        return docTabStore?.DOC ? structuredClone(docTabStore.DOC) : null;
      }
      if (mod === "SHEET") {
        return getRibbonHistory()?.captureSheetSharedState?.({ syncDom }) || null;
      }
      if (mod === "SLIDE") {
        return getRibbonHistory()?.captureSlideSharedState?.({ syncDom }) || null;
      }
      return null;
    }

    function isSafeModuleState(mod, state) {
      if (mod === "DOC") return isSafeDocTab(state);
      if (mod === "SHEET") return isSafeSheetState(state);
      if (mod === "SLIDE") return isSafeSlideState(state);
      return false;
    }

    function sendPacket(payload) {
      if (!groupId) return false;
      const mod = payload.module || groupModule || getActiveModule();
      const msg = {
        v: 1,
        module: mod,
        groupId,
        msgId: randomToken(env, "m"),
        sender: instanceId,
        at: Date.now(),
        ...payload,
      };
      rememberMsgId(msg.msgId);
      let serialized = "";
      try {
        serialized = JSON.stringify(msg);
      } catch {
        return false;
      }
      if (serialized.length * 2 > MAX_MSG_BYTES) return false;
      let sent = false;
      if (channel) {
        try {
          channel.postMessage(msg);
          sent = true;
        } catch {
          // Fallback to storage below.
        }
      }
      const store = storage();
      if (store) {
        try {
          store.setItem(msgStorageKey(groupId), serialized);
          sent = true;
        } catch {
          // Storage full or blocked; BroadcastChannel above still delivered.
        }
      }
      return sent;
    }

    function captureLocalSelectionPath() {
      const diff = domDiff();
      const sel = typeof env.getSelection === "function" ? env.getSelection() : host.getSelection?.();
      if (!diff || !sel || sel.rangeCount === 0) return null;
      const live = sel.getRangeAt(0);
      const topEd = editorEl();
      const botEd = bottomEditorEl();
      if (topEd && topEd.contains?.(live.startContainer) && topEd.contains?.(live.endContainer)) {
        return {
          pane: "top",
          start: diff.pathOfPoint(topEd, live.startContainer, live.startOffset),
          end: diff.pathOfPoint(topEd, live.endContainer, live.endOffset),
        };
      }
      if (botEd && botEd.contains?.(live.startContainer) && botEd.contains?.(live.endContainer)) {
        return {
          pane: "bottom",
          start: diff.pathOfPoint(botEd, live.startContainer, live.startOffset),
          end: diff.pathOfPoint(botEd, live.endContainer, live.endOffset),
        };
      }
      return null;
    }

    function restoreLocalSelectionPath(savedSel) {
      if (!savedSel?.start || !savedSel?.end) return;
      const diff = domDiff();
      if (!diff) return;
      const targetRoot = savedSel.pane === "bottom" ? bottomEditorEl() : editorEl();
      if (!targetRoot) return;
      const s = diff.pointFromPath(targetRoot, savedSel.start);
      const e = diff.pointFromPath(targetRoot, savedSel.end);
      if (!s || !e) return;
      const range = {
        startContainer: s.node,
        startOffset: s.offset,
        endContainer: e.node,
        endOffset: e.offset,
        collapsed: s.node === e.node && s.offset === e.offset,
      };
      if (doc.activeElement === targetRoot) {
        diff.applyBrowserSelection(doc, range);
      }
      if (savedSel.pane === "top") {
        getDocRuns()?.setLastRange?.(range);
      }
    }

    function patchEditorNodes(editor, editorNodes) {
      const diff = domDiff();
      const restoreDom = host.__CONSORSOFFICE_SHEET_UTILS__?.restoreDomChildren;
      if (!editor || typeof restoreDom !== "function") return;
      if (!diff) {
        restoreDom(editor, editorNodes || [], doc);
        return;
      }
      const scratch = doc.createElement("div");
      restoreDom(scratch, editorNodes || [], doc);
      diff.diffCopyContent(scratch, editor, (node) => node.cloneNode(true));
    }

    function applyRemoteDocTab(docTab) {
      if (!isSafeDocTab(docTab)) return false;
      if (getActiveModule() !== "DOC") return false;
      const editor = editorEl();
      if (!editor) return false;
      const topPane = topPaneEl();
      const botPane = bottomPaneEl();
      const prevTopY = topPane ? Number(topPane.scrollTop || 0) : 0;
      const prevTopX = topPane ? Number(topPane.scrollLeft || 0) : 0;
      const prevBotY = botPane ? Number(botPane.scrollTop || 0) : 0;
      const prevBotX = botPane ? Number(botPane.scrollLeft || 0) : 0;
      const savedSel = captureLocalSelectionPath();

      applyingRemote = true;
      try {
        const panels = getWorkspacePanels();
        if (typeof panels?.applyRemoteDocTab === "function") {
          panels.applyRemoteDocTab(docTab, patchEditorNodes);
        } else {
          if (docTabStore) docTabStore.DOC = structuredClone(docTab);
          patchEditorNodes(editor, docTab.editorNodes || []);
        }
        lastPublishedFingerprint = stateFingerprint("DOC", docTab);
        lastPublishedState = structuredClone(docTab);
        host.__CONSORSOFFICE_DOC_SPLIT__?.syncFromTop?.();
      } finally {
        applyingRemote = false;
      }

      if (topPane) {
        topPane.scrollTop = prevTopY;
        topPane.scrollLeft = prevTopX;
      }
      if (botPane) {
        botPane.scrollTop = prevBotY;
        botPane.scrollLeft = prevBotX;
      }
      restoreLocalSelectionPath(savedSel);
      return true;
    }

    function applyRemoteModuleState(mod, state) {
      if (!isSafeModuleState(mod, state)) return false;
      if (getActiveModule() !== mod) return false;
      if (mod === "DOC") return applyRemoteDocTab(state);
      applyingRemote = true;
      try {
        const ok = mod === "SHEET"
          ? Boolean(getRibbonHistory()?.applyRemoteSheetState?.(state))
          : Boolean(getRibbonHistory()?.applyRemoteSlideState?.(state));
        if (ok) {
          lastPublishedFingerprint = stateFingerprint(mod, state);
          lastPublishedState = structuredClone(state);
        }
        return ok;
      } finally {
        applyingRemote = false;
      }
    }

    function applyRemoteDirtyAndTitle(msg, mod) {
      const bridge = getWindowBridge();
      const session = getWorkspaceSession();
      if (typeof msg.title === "string") {
        const clean = sanitizeTitle(msg.title);
        if (clean && clean !== "제목 없음" && clean !== bridge?.getDocumentName?.(mod)) {
          bridge?.setDocumentName?.(clean, mod);
        }
      }
      if (typeof msg.dirty === "boolean") {
        session?.applyRemoteDirtyState?.({
          dirty: msg.dirty,
          baseline: typeof msg.baseline === "string" ? msg.baseline : undefined,
        });
      }
    }

    function readMessageState(mod, msg) {
      if (mod === "DOC") return msg.docTab ?? null;
      if (mod === "SHEET") return msg.sheetState ?? null;
      if (mod === "SLIDE") return msg.slideState ?? null;
      return null;
    }

    function readMessageUndoPre(mod, msg) {
      if (mod === "DOC") return msg.undoPreDocTab ?? null;
      if (mod === "SHEET") return msg.undoPreSheetState ?? null;
      if (mod === "SLIDE") return msg.undoPreSlideState ?? null;
      return null;
    }

    function readMessageHistoryPre(mod, msg) {
      if (mod === "DOC") return msg.preDocTab ?? null;
      if (mod === "SHEET") return msg.preSheetState ?? null;
      if (mod === "SLIDE") return msg.preSlideState ?? null;
      return null;
    }

    function packStateFields(mod, state, { undoPre = null, preStep = null } = {}) {
      if (mod === "DOC") {
        const out = { docTab: state };
        if (undoPre !== undefined) out.undoPreDocTab = undoPre;
        if (preStep !== undefined) out.preDocTab = preStep;
        return out;
      }
      if (mod === "SHEET") {
        const out = { sheetState: state };
        if (undoPre !== undefined) out.undoPreSheetState = undoPre;
        if (preStep !== undefined) out.preSheetState = preStep;
        return out;
      }
      const out = { slideState: state };
      if (undoPre !== undefined) out.undoPreSlideState = undoPre;
      if (preStep !== undefined) out.preSlideState = preStep;
      return out;
    }

    function exportModuleHistory(mod) {
      const rh = getRibbonHistory();
      if (mod === "DOC") return { historyTabs: rh?.exportDocHistoryTabs?.(MAX_HISTORY_SYNC) || null };
      if (mod === "SHEET") return { sheetHistory: rh?.exportSheetHistory?.(MAX_HISTORY_SYNC) || null };
      if (mod === "SLIDE") return { slideHistory: rh?.exportSlideHistory?.(MAX_HISTORY_SYNC) || null };
      return {};
    }

    function hydrateModuleHistory(mod, msg) {
      const rh = getRibbonHistory();
      if (mod === "DOC" && msg.historyTabs && typeof msg.historyTabs === "object") {
        const safeUndo = Array.isArray(msg.historyTabs.undo) ? msg.historyTabs.undo.filter(isSafeDocTab).slice(-MAX_HISTORY_SYNC) : [];
        const safeRedo = Array.isArray(msg.historyTabs.redo) ? msg.historyTabs.redo.filter(isSafeDocTab).slice(-MAX_HISTORY_SYNC) : [];
        rh?.hydrateDocHistoryTabs?.({ undo: safeUndo, redo: safeRedo });
      } else if (mod === "SHEET" && msg.sheetHistory && typeof msg.sheetHistory === "object") {
        const safeUndo = Array.isArray(msg.sheetHistory.undo) ? msg.sheetHistory.undo.filter(isSafeSheetState).slice(-MAX_HISTORY_SYNC) : [];
        const safeRedo = Array.isArray(msg.sheetHistory.redo) ? msg.sheetHistory.redo.filter(isSafeSheetState).slice(-MAX_HISTORY_SYNC) : [];
        rh?.hydrateSheetHistory?.({ undo: safeUndo, redo: safeRedo });
      } else if (mod === "SLIDE" && msg.slideHistory && typeof msg.slideHistory === "object") {
        const safeUndo = Array.isArray(msg.slideHistory.undo) ? msg.slideHistory.undo.filter(isSafeSlideState).slice(-MAX_HISTORY_SYNC) : [];
        const safeRedo = Array.isArray(msg.slideHistory.redo) ? msg.slideHistory.redo.filter(isSafeSlideState).slice(-MAX_HISTORY_SYNC) : [];
        rh?.hydrateSlideHistory?.({ undo: safeUndo, redo: safeRedo });
      }
    }

    function pushRemoteUndo(mod, preState) {
      const rh = getRibbonHistory();
      if (!isSafeModuleState(mod, preState)) return;
      if (mod === "DOC") rh?.pushRemoteDocUndo?.(preState);
      else if (mod === "SHEET") rh?.pushRemoteSheetUndo?.(preState);
      else if (mod === "SLIDE") rh?.pushRemoteSlideUndo?.(preState);
    }

    function applyRemoteHistoryStep(mod, direction, preState) {
      const rh = getRibbonHistory();
      const safePre = isSafeModuleState(mod, preState) ? preState : null;
      if (mod === "DOC") rh?.applyRemoteDocHistoryStep?.(direction, safePre);
      else if (mod === "SHEET") rh?.applyRemoteSheetHistoryStep?.(direction, safePre);
      else if (mod === "SLIDE") rh?.applyRemoteSlideHistoryStep?.(direction, safePre);
    }

    function handleMessage(msg) {
      if (!msg || typeof msg !== "object" || msg.v !== 1) return;
      const mod = activeSharedModule();
      if (!mod || !groupId || msg.groupId !== groupId) return;
      const msgMod = typeof msg.module === "string" ? msg.module : "DOC";
      if (msgMod !== mod) return;
      if (msg.sender === instanceId || !validId(msg.sender)) return;
      if (!validId(msg.msgId) || !rememberMsgId(msg.msgId)) return;
      if (msg.target && msg.target !== instanceId) return;

      if (msg.type === "join") {
        const peerIdx = Number(msg.viewIndex);
        if (Number.isInteger(peerIdx) && peerIdx >= 1 && peerIdx <= MAX_PEERS) {
          peers.set(msg.sender, { viewIndex: peerIdx, lastSeen: Date.now() });
          writeStoredPeers(groupId);
          syncPeerTitleState();
        }
        // Reply with authoritative latest state + bounded undo/redo stack so late-booting peers catch up.
        const state = currentModuleState(mod);
        if (state) {
          const session = getWorkspaceSession();
          sendPacket({
            type: "welcome",
            module: mod,
            target: msg.sender,
            rev,
            viewIndex,
            peers: Array.from(peers.entries()).map(([id, entry]) => ({ id, viewIndex: entry.viewIndex })),
            ...packStateFields(mod, state),
            ...exportModuleHistory(mod),
            dirty: Boolean(session?.isDirty?.()),
            baseline: session?.getBaselineHash?.() ?? null,
            title: getWindowBridge()?.getDocumentName?.(mod) || "",
          });
        }
        return;
      }

      if (msg.type === "welcome") {
        if (Array.isArray(msg.peers)) {
          for (const item of msg.peers) {
            if (!validId(item?.id) || peers.size >= MAX_PEERS) continue;
            const idx = Number(item.viewIndex);
            if (Number.isInteger(idx) && idx >= 1 && idx <= MAX_PEERS && !peers.has(item.id)) {
              peers.set(item.id, { viewIndex: idx, lastSeen: Date.now() });
            }
          }
          writeStoredPeers(groupId);
          syncPeerTitleState();
        }
        const incomingRev = Number(msg.rev) || 0;
        if (incomingRev >= rev) rev = incomingRev;
        const incomingState = readMessageState(mod, msg);
        if (incomingState && isSafeModuleState(mod, incomingState)) {
          const incomingFp = stateFingerprint(mod, incomingState);
          if (incomingFp !== lastPublishedFingerprint) applyRemoteModuleState(mod, incomingState);
        }
        hydrateModuleHistory(mod, msg);
        applyRemoteDirtyAndTitle(msg, mod);
        return;
      }

      if (msg.type === "leave") {
        if (peers.delete(msg.sender)) {
          writeStoredPeers(groupId);
          syncPeerTitleState();
        }
        return;
      }

      if (msg.type === "mutation") {
        if (Number.isInteger(msg.viewIndex) && msg.viewIndex >= 1 && !peers.has(msg.sender)) {
          peers.set(msg.sender, { viewIndex: msg.viewIndex, lastSeen: Date.now() });
          writeStoredPeers(groupId);
          syncPeerTitleState();
        }
        const incomingRev = Number(msg.rev) || 0;
        if (incomingRev > rev) rev = incomingRev;
        const incomingState = readMessageState(mod, msg);
        if (!isSafeModuleState(mod, incomingState)) return;
        const undoPre = readMessageUndoPre(mod, msg);
        if (undoPre) pushRemoteUndo(mod, undoPre);
        applyRemoteModuleState(mod, incomingState);
        applyRemoteDirtyAndTitle(msg, mod);
        return;
      }

      if (msg.type === "history-step") {
        const direction = msg.direction === "redo" ? "redo" : msg.direction === "undo" ? "undo" : "";
        const incomingState = readMessageState(mod, msg);
        if (!direction || !isSafeModuleState(mod, incomingState)) return;
        const incomingRev = Number(msg.rev) || 0;
        if (incomingRev > rev) rev = incomingRev;
        applyRemoteHistoryStep(mod, direction, readMessageHistoryPre(mod, msg));
        applyRemoteModuleState(mod, incomingState);
        applyRemoteDirtyAndTitle(msg, mod);
        return;
      }

      if (msg.type === "saved") {
        const incomingRev = Number(msg.rev) || 0;
        if (incomingRev > rev) rev = incomingRev;
        const title = sanitizeTitle(msg.title);
        if (title) getWindowBridge()?.setDocumentName?.(title, mod);
        getWorkspaceSession()?.applyRemoteSavedState?.({
          baseline: typeof msg.baseline === "string" ? msg.baseline : undefined,
          savedAt: Number(msg.savedAt) || Date.now(),
        });
      }
    }

    const onStorageEvent = (ev) => {
      if (!groupId || ev?.key !== msgStorageKey(groupId) || typeof ev.newValue !== "string") return;
      if (ev.newValue.length * 2 > MAX_MSG_BYTES) return;
      try {
        handleMessage(JSON.parse(ev.newValue));
      } catch {
        // Ignore damaged cross-window JSON.
      }
    };

    function stopObserver() {
      editorObserver?.disconnect?.();
      editorObserver = null;
    }

    function isHistoryStepping() {
      return getRibbonHistory()?.isHistoryStepping?.() === true;
    }

    function startObserver() {
      stopObserver();
      if (getActiveModule() !== "DOC") return;
      const editor = editorEl();
      if (!editor || typeof env.MutationObserver !== "function") return;
      editorObserver = new env.MutationObserver((records) => {
        if (!groupId || applyingRemote || isHistoryStepping() || isComposing() || getActiveModule() !== "DOC") return;
        const onlyOverlay = records.every((rec) => {
          const t = rec.target;
          return (
            t?.nodeType === 1 &&
            (t.classList?.contains?.("doc-page-layer") ||
              t.closest?.(".doc-page-layer") ||
              t.id === "hwp-manuscript-preview" ||
              t.closest?.("#hwp-manuscript-preview"))
          );
        });
        if (!onlyOverlay) schedulePublish();
      });
      editorObserver.observe(editor, { childList: true, subtree: true, characterData: true, attributes: true });
    }

    function publishMutationNow(explicitUndoPre) {
      publishScheduled = false;
      const mod = activeSharedModule();
      if (!mod || !groupId || applyingRemote || isHistoryStepping() || isComposing()) return false;
      const state = currentModuleState(mod);
      if (!state) return false;
      const fp = stateFingerprint(mod, state);
      const undoPre = explicitUndoPre || pendingUndoPreState;
      pendingUndoPreState = null;
      if (fp === lastPublishedFingerprint && !undoPre) return false;
      lastPublishedFingerprint = fp;
      lastPublishedState = structuredClone(state);
      rev += 1;
      const session = getWorkspaceSession();
      return sendPacket({
        type: "mutation",
        module: mod,
        rev,
        viewIndex,
        ...packStateFields(mod, state, { undoPre: undoPre || null }),
        dirty: Boolean(session?.isDirty?.()),
        baseline: session?.getBaselineHash?.() ?? null,
        title: getWindowBridge()?.getDocumentName?.(mod) || "",
      });
    }

    function schedulePublish() {
      const mod = activeSharedModule();
      if (!mod || !groupId || applyingRemote || isHistoryStepping() || publishScheduled || isComposing()) return;
      publishScheduled = true;
      const run = () => {
        if (!publishScheduled) return;
        publishMutationNow(null);
      };
      Promise.resolve().then(run);
    }

    function notifyLocalMutation() {
      if (!groupId || applyingRemote || isHistoryStepping() || isComposing()) return;
      if (!activeSharedModule()) return;
      schedulePublish();
    }

    function onLocalUndoRecord(record) {
      const mod = activeSharedModule();
      if (!mod || !groupId || applyingRemote || isHistoryStepping()) return;
      let preState = null;
      if (mod === "DOC") {
        preState = record?.docTabs?.DOC ? structuredClone(record.docTabs.DOC) : null;
      } else if (mod === "SHEET") {
        if (record?.kind === "delta") {
          // `sheetHistory.commit` runs before `refreshWindowFromModel()`, so read the in-memory model without overwriting it from stale DOM.
          const cur = currentModuleState("SHEET", { syncDom: false }) || lastPublishedState;
          preState = reconstructPreSheetStateFromDelta(record, cur) || (lastPublishedState ? structuredClone(lastPublishedState) : null);
        } else {
          preState = extractSheetStateFromRecord(record) || (lastPublishedState ? structuredClone(lastPublishedState) : null);
        }
      } else if (mod === "SLIDE") {
        preState = Array.isArray(record?.slides) && record.slides.length > 0
          ? { slides: structuredClone(record.slides) }
          : (lastPublishedState ? structuredClone(lastPublishedState) : null);
      }
      if (preState && !pendingUndoPreState) pendingUndoPreState = preState;
      schedulePublish();
    }

    function capturePreStepState() {
      const mod = activeSharedModule();
      if (!mod || !joined || !groupId || applyingRemote) return null;
      return currentModuleState(mod);
    }

    function notifyHistoryStep(direction, preState) {
      const mod = activeSharedModule();
      if (!mod || !groupId || applyingRemote) return false;
      publishScheduled = false;
      pendingUndoPreState = null;
      const state = currentModuleState(mod);
      if (!state) return false;
      lastPublishedFingerprint = stateFingerprint(mod, state);
      lastPublishedState = structuredClone(state);
      rev += 1;
      const session = getWorkspaceSession();
      const safePre = isSafeModuleState(mod, preState) ? preState : null;
      return sendPacket({
        type: "history-step",
        module: mod,
        direction: direction === "redo" ? "redo" : "undo",
        rev,
        viewIndex,
        ...packStateFields(mod, state, { preStep: safePre }),
        dirty: Boolean(session?.isDirty?.()),
        baseline: session?.getBaselineHash?.() ?? null,
        title: getWindowBridge()?.getDocumentName?.(mod) || "",
      });
    }

    function notifySaved(info = {}) {
      const mod = activeSharedModule();
      if (!mod || !groupId || applyingRemote) return false;
      publishMutationNow(null);
      rev += 1;
      const session = getWorkspaceSession();
      const title = sanitizeTitle(info.title || getWindowBridge()?.getDocumentName?.(mod) || "");
      return sendPacket({
        type: "saved",
        module: mod,
        rev,
        viewIndex,
        title,
        baseline: typeof info.baseline === "string" ? info.baseline : (session?.getBaselineHash?.() ?? null),
        savedAt: Number(info.savedAt) || Date.now(),
        saveAs: Boolean(info.saveAs),
      });
    }

    function openTransport(gid) {
      closeTransport();
      const BC = env.BroadcastChannel || host.BroadcastChannel;
      if (typeof BC === "function") {
        try {
          channel = new BC(CHANNEL_PREFIX + gid);
          channel.onmessage = (ev) => handleMessage(ev?.data);
        } catch {
          channel = null;
        }
      }
      env.addEventListener?.("storage", onStorageEvent);
    }

    function closeTransport() {
      if (channel) {
        try {
          channel.onmessage = null;
          channel.close?.();
        } catch {
          // Ignore already closed channel.
        }
        channel = null;
      }
      env.removeEventListener?.("storage", onStorageEvent);
    }

    function join(targetGroupId, options = {}) {
      const mod = getActiveModule();
      if (!SHARED_MODULES.has(mod) || !validId(targetGroupId)) return false;
      if (joined && groupId === targetGroupId && groupModule === mod) return true;
      if (joined) leave();
      groupId = targetGroupId;
      groupModule = mod;
      joined = true;
      peers.clear();
      const stored = readStoredPeers(groupId);
      for (const [id, entry] of stored.entries()) peers.set(id, entry);
      if (peers.has(instanceId)) {
        viewIndex = peers.get(instanceId).viewIndex;
        peers.get(instanceId).lastSeen = Date.now();
      } else {
        viewIndex = allocateViewIndex(peers);
        peers.set(instanceId, { viewIndex, lastSeen: Date.now() });
      }
      writeStoredPeers(groupId);
      openTransport(groupId);
      const initialState = currentModuleState(mod);
      if (initialState) {
        lastPublishedFingerprint = stateFingerprint(mod, initialState);
        lastPublishedState = structuredClone(initialState);
      }
      startObserver();
      syncPeerTitleState();
      if (options.announce !== false) {
        sendPacket({ type: "join", module: mod, viewIndex });
      }
      return true;
    }

    function ensureGroup() {
      const mod = getActiveModule();
      if (!SHARED_MODULES.has(mod)) return "";
      if (joined && groupId && groupModule === mod) {
        publishMutationNow(null);
        return groupId;
      }
      const nextGroup = randomToken(env, "s");
      join(nextGroup, { announce: false });
      return groupId;
    }

    function leave() {
      if (!joined || !groupId) return false;
      publishMutationNow(null);
      const gid = groupId;
      const mod = groupModule || getActiveModule();
      peers.delete(instanceId);
      writeStoredPeers(gid);
      sendPacket({ type: "leave", module: mod, viewIndex });
      closeTransport();
      stopObserver();
      joined = false;
      groupId = "";
      groupModule = "";
      viewIndex = 0;
      peers.clear();
      pendingUndoPreState = null;
      lastPublishedState = null;
      lastPublishedFingerprint = "";
      publishScheduled = false;
      syncPeerTitleState();
      return true;
    }

    function listPeerWindows() {
      const mod = activeSharedModule();
      if (!mod || !joined || !groupId || peers.size <= 1) return [];
      const baseName = getWindowBridge()?.getDocumentName?.(mod) || "제목 없음";
      return Array.from(peers.entries())
        .sort((a, b) => a[1].viewIndex - b[1].viewIndex)
        .map(([id, entry]) => ({
          id,
          title: `${baseName}:${entry.viewIndex}`,
          active: id === instanceId,
        }));
    }

    function installEditorListeners() {
      const editor = editorEl();
      if (editor) {
        for (const type of ["input", "eo-doc-mutated", "compositionend"]) {
          editor.addEventListener?.(type, () => {
            if (groupId && !applyingRemote && !isComposing() && getActiveModule() === "DOC") {
              schedulePublish();
            }
          });
        }
      }
      const sheetPane = doc?.getElementById?.("pane-sheet");
      if (sheetPane) {
        for (const type of ["focusout", "change", "compositionend"]) {
          sheetPane.addEventListener?.(type, () => {
            if (groupId && !applyingRemote && !isComposing() && getActiveModule() === "SHEET") {
              schedulePublish();
            }
          });
        }
      }
      const slidePane = doc?.getElementById?.("pane-slide");
      if (slidePane) {
        for (const type of ["input", "change", "compositionend"]) {
          slidePane.addEventListener?.(type, () => {
            if (groupId && !applyingRemote && !isComposing() && getActiveModule() === "SLIDE") {
              schedulePublish();
            }
          });
        }
      }
      env.addEventListener?.("pagehide", () => leave());
    }

    installEditorListeners();

    return {
      instanceId: () => instanceId,
      groupId: () => groupId,
      module: () => groupModule || "",
      viewIndex: () => (peers.size > 1 ? viewIndex : 0),
      peerCount: () => Math.max(0, peers.size - 1),
      hasOtherPeers: () => Boolean(joined && groupId && peers.size > 1),
      isApplyingRemote: () => applyingRemote,
      ensureGroup,
      join,
      leave,
      flushPendingSync: () => publishMutationNow(null),
      notifyLocalMutation,
      capturePreStepState,
      onLocalUndoRecord,
      notifyHistoryStep,
      notifySaved,
      listPeerWindows,
    };
  }

  host.__CONSORSOFFICE_CREATE_DOC_SHARED_BUFFER__ = createDocSharedBuffer;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
