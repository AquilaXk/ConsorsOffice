(function (host) {
  "use strict";

  // DOC 새 창 실시간 공유 버퍼 컨트롤러 (PD-1130).
  // Coordinates live bidirectional editing, formatting, undo/redo, dirty/save/save-as state,
  // `:1`/`:2` title numbering, and peer-aware close handling across multiple DOC windows
  // sharing the same document, over BroadcastChannel + localStorage fallback.
  // Standalone `?recover=<id>` windows (without `shared`) stay independent (PD-561 recovery).

  const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
  const CHANNEL_PREFIX = "consorsoffice-doc-shared-v1-";
  const STORAGE_MSG_PREFIX = "consorsoffice.doc-shared.msg.v1.";
  const STORAGE_PEERS_PREFIX = "consorsoffice.doc-shared.peers.v1.";
  const MAX_MSG_BYTES = 16 * 1024 * 1024;
  const MAX_PEERS = 32;
  const MAX_HISTORY_SYNC = 40;
  const MAX_SEEN_IDS = 256;
  const PEER_STALE_MS = 30 * 60 * 1000;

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
    let viewIndex = 0;
    let rev = 0;
    let applyingRemote = false;
    let publishScheduled = false;
    let pendingUndoPreDocTab = null;
    let lastPublishedFingerprint = "";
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

    function docFingerprint(docTab) {
      const fn = host.__CONSORSOFFICE_WORKSPACE_SESSION_UTILS__?.moduleFingerprint;
      if (typeof fn === "function") return fn({ docTabs: { DOC: docTab } }, "DOC");
      return JSON.stringify(docTab || null);
    }

    function currentDocTab() {
      if (getActiveModule() !== "DOC") return null;
      getWorkspacePanels()?.saveActiveDocTabState?.();
      return docTabStore?.DOC ? structuredClone(docTabStore.DOC) : null;
    }

    function sendPacket(payload) {
      if (!groupId) return false;
      const msg = {
        v: 1,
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
        lastPublishedFingerprint = docFingerprint(docTab);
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

    function applyRemoteDirtyAndTitle(msg) {
      const bridge = getWindowBridge();
      const session = getWorkspaceSession();
      if (typeof msg.title === "string") {
        const clean = sanitizeTitle(msg.title);
        if (clean && clean !== "제목 없음" && clean !== bridge?.getDocumentName?.("DOC")) {
          bridge?.setDocumentName?.(clean, "DOC");
        }
      }
      if (typeof msg.dirty === "boolean") {
        session?.applyRemoteDirtyState?.({
          dirty: msg.dirty,
          baseline: typeof msg.baseline === "string" ? msg.baseline : undefined,
        });
      }
    }

    function handleMessage(msg) {
      if (!msg || typeof msg !== "object" || msg.v !== 1) return;
      if (!groupId || msg.groupId !== groupId) return;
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
        // Reply with authoritative latest state + bounded undo/redo tabs so late-booting peers catch up.
        const docTab = currentDocTab();
        if (docTab) {
          const session = getWorkspaceSession();
          const historyTabs = getRibbonHistory()?.exportDocHistoryTabs?.(MAX_HISTORY_SYNC) || null;
          sendPacket({
            type: "welcome",
            target: msg.sender,
            rev,
            viewIndex,
            peers: Array.from(peers.entries()).map(([id, entry]) => ({ id, viewIndex: entry.viewIndex })),
            docTab,
            historyTabs,
            dirty: Boolean(session?.isDirty?.()),
            baseline: session?.getBaselineHash?.() ?? null,
            title: getWindowBridge()?.getDocumentName?.("DOC") || "",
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
        if (msg.docTab && isSafeDocTab(msg.docTab)) {
          const incomingFp = docFingerprint(msg.docTab);
          if (incomingFp !== lastPublishedFingerprint) applyRemoteDocTab(msg.docTab);
        }
        if (msg.historyTabs && typeof msg.historyTabs === "object") {
          const safeUndo = Array.isArray(msg.historyTabs.undo) ? msg.historyTabs.undo.filter(isSafeDocTab).slice(-MAX_HISTORY_SYNC) : [];
          const safeRedo = Array.isArray(msg.historyTabs.redo) ? msg.historyTabs.redo.filter(isSafeDocTab).slice(-MAX_HISTORY_SYNC) : [];
          getRibbonHistory()?.hydrateDocHistoryTabs?.({ undo: safeUndo, redo: safeRedo });
        }
        applyRemoteDirtyAndTitle(msg);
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
        if (!isSafeDocTab(msg.docTab)) return;
        if (msg.undoPreDocTab && isSafeDocTab(msg.undoPreDocTab)) {
          getRibbonHistory()?.pushRemoteDocUndo?.(msg.undoPreDocTab);
        }
        applyRemoteDocTab(msg.docTab);
        applyRemoteDirtyAndTitle(msg);
        return;
      }

      if (msg.type === "history-step") {
        const direction = msg.direction === "redo" ? "redo" : msg.direction === "undo" ? "undo" : "";
        if (!direction || !isSafeDocTab(msg.docTab)) return;
        const incomingRev = Number(msg.rev) || 0;
        if (incomingRev > rev) rev = incomingRev;
        const safePre = msg.preDocTab && isSafeDocTab(msg.preDocTab) ? msg.preDocTab : null;
        getRibbonHistory()?.applyRemoteDocHistoryStep?.(direction, safePre);
        applyRemoteDocTab(msg.docTab);
        applyRemoteDirtyAndTitle(msg);
        return;
      }

      if (msg.type === "saved") {
        const incomingRev = Number(msg.rev) || 0;
        if (incomingRev > rev) rev = incomingRev;
        const title = sanitizeTitle(msg.title);
        if (title) getWindowBridge()?.setDocumentName?.(title, "DOC");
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
      if (!groupId || applyingRemote || isHistoryStepping() || getActiveModule() !== "DOC" || isComposing()) return false;
      const docTab = currentDocTab();
      if (!docTab) return false;
      const fp = docFingerprint(docTab);
      const undoPre = explicitUndoPre || pendingUndoPreDocTab;
      pendingUndoPreDocTab = null;
      if (fp === lastPublishedFingerprint && !undoPre) return false;
      lastPublishedFingerprint = fp;
      rev += 1;
      const session = getWorkspaceSession();
      return sendPacket({
        type: "mutation",
        rev,
        viewIndex,
        docTab,
        undoPreDocTab: undoPre || null,
        dirty: Boolean(session?.isDirty?.()),
        baseline: session?.getBaselineHash?.() ?? null,
        title: getWindowBridge()?.getDocumentName?.("DOC") || "",
      });
    }

    function schedulePublish() {
      if (!groupId || applyingRemote || isHistoryStepping() || publishScheduled || getActiveModule() !== "DOC" || isComposing()) return;
      publishScheduled = true;
      const run = () => {
        if (!publishScheduled) return;
        publishMutationNow(null);
      };
      Promise.resolve().then(run);
    }

    function onLocalUndoRecord(record) {
      if (!groupId || applyingRemote || isHistoryStepping() || getActiveModule() !== "DOC") return;
      const preTab = record?.docTabs?.DOC;
      if (!preTab) return;
      pendingUndoPreDocTab = structuredClone(preTab);
      schedulePublish();
    }

    function notifyHistoryStep(direction, preDocTab) {
      if (!groupId || applyingRemote || getActiveModule() !== "DOC") return false;
      publishScheduled = false;
      pendingUndoPreDocTab = null;
      const docTab = currentDocTab();
      if (!docTab) return false;
      lastPublishedFingerprint = docFingerprint(docTab);
      rev += 1;
      const session = getWorkspaceSession();
      return sendPacket({
        type: "history-step",
        direction: direction === "redo" ? "redo" : "undo",
        rev,
        viewIndex,
        preDocTab: preDocTab && isSafeDocTab(preDocTab) ? preDocTab : null,
        docTab,
        dirty: Boolean(session?.isDirty?.()),
        baseline: session?.getBaselineHash?.() ?? null,
        title: getWindowBridge()?.getDocumentName?.("DOC") || "",
      });
    }

    function notifySaved(info = {}) {
      if (!groupId || applyingRemote || getActiveModule() !== "DOC") return false;
      publishMutationNow(null);
      rev += 1;
      const session = getWorkspaceSession();
      const title = sanitizeTitle(info.title || getWindowBridge()?.getDocumentName?.("DOC") || "");
      return sendPacket({
        type: "saved",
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
      if (!validId(targetGroupId)) return false;
      if (joined && groupId === targetGroupId) return true;
      if (joined) leave();
      groupId = targetGroupId;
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
      const initialTab = currentDocTab();
      if (initialTab) lastPublishedFingerprint = docFingerprint(initialTab);
      startObserver();
      syncPeerTitleState();
      if (options.announce !== false) {
        sendPacket({ type: "join", viewIndex });
      }
      return true;
    }

    function ensureGroup() {
      if (getActiveModule() !== "DOC") return "";
      if (joined && groupId) {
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
      peers.delete(instanceId);
      writeStoredPeers(gid);
      sendPacket({ type: "leave", viewIndex });
      closeTransport();
      stopObserver();
      joined = false;
      groupId = "";
      viewIndex = 0;
      peers.clear();
      pendingUndoPreDocTab = null;
      publishScheduled = false;
      syncPeerTitleState();
      return true;
    }

    function listPeerWindows() {
      if (!joined || !groupId || peers.size <= 1) return [];
      const baseName = getWindowBridge()?.getDocumentName?.("DOC") || "제목 없음";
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
      if (!editor) return;
      for (const type of ["input", "eo-doc-mutated", "compositionend"]) {
        editor.addEventListener?.(type, () => {
          if (groupId && !applyingRemote && !isComposing() && getActiveModule() === "DOC") {
            schedulePublish();
          }
        });
      }
      env.addEventListener?.("pagehide", () => leave());
    }

    installEditorListeners();

    return {
      instanceId: () => instanceId,
      groupId: () => groupId,
      viewIndex: () => (peers.size > 1 ? viewIndex : 0),
      peerCount: () => Math.max(0, peers.size - 1),
      hasOtherPeers: () => Boolean(joined && groupId && peers.size > 1),
      isApplyingRemote: () => applyingRemote,
      ensureGroup,
      join,
      leave,
      flushPendingSync: () => publishMutationNow(null),
      onLocalUndoRecord,
      notifyHistoryStep,
      notifySaved,
      listPeerWindows,
    };
  }

  host.__CONSORSOFFICE_CREATE_DOC_SHARED_BUFFER__ = createDocSharedBuffer;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
