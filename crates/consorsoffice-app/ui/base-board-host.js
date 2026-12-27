// ConsorsOffice BASE·BOARD lazy shell facade (PD-259 BASE · PD-260 BOARD).
// Boot loads only this facade; `./chunks/base-board.bundle.js` loads on first BASE/BOARD entry or package open.
(function (host) {
  "use strict";

  const CHUNK_ID = "base-board";
  const CHUNK_SRC = "./chunks/base-board.bundle.js";
  const DIALOG_IDS = ["base-field-dialog", "board-analysis-dialog", "board-chart-dialog"];

  let deps = null;
  let impl = null;
  let loadPromise = null;
  let pendingSnap = null;
  let keydownBound = false;

  function mountIfReady() {
    if (impl || !deps) return impl;
    if (typeof host.__CONSORSOFFICE_CREATE_BASE_BOARD_RUNTIME__ === "function") {
      impl = host.__CONSORSOFFICE_CREATE_BASE_BOARD_RUNTIME__(deps);
      if (pendingSnap) {
        const snap = pendingSnap;
        pendingSnap = null;
        impl.restoreSnapshotFields?.(snap);
      }
    }
    return impl;
  }

  function ensureLoadedSync() {
    if (impl || mountIfReady()) return impl;
    if (typeof host.__CONSORSOFFICE_ENSURE_LAZY_CHUNK__ === "function") {
      host.__CONSORSOFFICE_ENSURE_LAZY_CHUNK__(CHUNK_ID);
      return mountIfReady();
    }
    return null;
  }

  function hasRuntimeFactory() {
    return typeof host.__CONSORSOFFICE_CREATE_BASE_BOARD_RUNTIME__ === "function";
  }

  function loadChunkScript() {
    const doc = deps?.document || host.document;
    if (!doc || typeof doc.createElement !== "function") {
      return Promise.reject(new Error("BASE/BOARD 청크를 적재할 문서 환경이 없습니다."));
    }
    return new Promise((resolve, reject) => {
      const fail = (el, err) => { el.remove?.(); loadPromise = null; reject(err); };
      const existing = doc.querySelector?.(`script[src="${CHUNK_SRC}"]`);
      if (existing?.dataset?.eoChunkLoaded === "1") {
        if (hasRuntimeFactory()) {
          try { if (!deps || mountIfReady()) { resolve(true); return; } } catch (err) { fail(existing, err); return; }
        }
        existing.remove?.();
      }
      const script = doc.createElement("script");
      script.src = CHUNK_SRC;
      script.async = false;
      script.addEventListener("load", () => {
        try {
          if (!hasRuntimeFactory() || (deps && !mountIfReady())) {
            fail(script, new Error("BASE/BOARD 런타임 팩토리가 등록되지 않았습니다: " + CHUNK_SRC));
            return;
          }
        } catch (err) { fail(script, err); return; }
        if (script.dataset) script.dataset.eoChunkLoaded = "1";
        resolve(true);
      });
      script.addEventListener("error", () => fail(script, new Error("BASE/BOARD 지연 청크를 불러오지 못했습니다: " + CHUNK_SRC)));
      (doc.head || doc.body || doc.documentElement).appendChild(script);
    });
  }

  function ensureLoaded() {
    try {
      if (impl || ensureLoadedSync()) return Promise.resolve(api);
    } catch (err) {
      return Promise.reject(err);
    }
    if (!loadPromise) {
      loadPromise = loadChunkScript().then(() => { mountIfReady(); return api; }).catch((err) => { loadPromise = null; throw err; });
    }
    return loadPromise;
  }

  function init(d) {
    deps = d;
    if (!keydownBound) {
      keydownBound = true;
      (d.env || host).addEventListener?.("keydown", (ev) => {
        if (d.getActiveModule?.() === "BOARD") impl?.getBoardStudio?.()?.handleKeydown?.(ev);
      });
    }
    for (const id of DIALOG_IDS) {
      const dlg = d.document?.getElementById?.(id);
      if (dlg && d.shellChrome) { d.shellChrome.enableDialogDrag?.(dlg); d.shellChrome.enableDialogKeys?.(dlg); }
    }
    if (d?.defer !== true) mountIfReady();
    return api;
  }

  const ready = () => impl || ensureLoadedSync();
  const api = {
    init, ensureLoaded, isLoaded: () => Boolean(impl), chunkSrc: CHUNK_SRC,
    getBaseStudio: () => ready()?.getBaseStudio?.() || host.__CONSORSOFFICE_BASE_STUDIO__,
    getBoardStudio: () => ready()?.getBoardStudio?.() || host.__CONSORSOFFICE_BOARD_STUDIO__,
    captureSnapshotFields: () => (impl ? impl.captureSnapshotFields() : { baseState: null, boardState: null }),
    restoreSnapshotFields: (snap) => {
      if (!snap?.baseState && !snap?.boardState) return;
      const t = ready();
      if (t) t.restoreSnapshotFields?.(snap);
      else {
        const ref = snap;
        pendingSnap = ref;
        void ensureLoaded().catch(() => { if (pendingSnap === ref) pendingSnap = null; });
      }
    },
    applyCellUndo: (rec) => ready()?.applyCellUndo?.(rec) || null,
    buildConversionContent: (mod, title) => ready().buildConversionContent(mod, title),
    savePackage: async (mod, deliver, fileBase) => {
      const t = ready();
      return t?.savePackage ? t.savePackage(mod, deliver, fileBase) : { ok: false, failure: mod === "BASE" ? "데이터베이스를 사용할 수 없습니다." : "보드를 사용할 수 없습니다." };
    },
    decodePackage: (reply) => { const t = ready(); if (!t?.decodePackage) throw new Error("파일의 모델을 읽을 수 없습니다."); return t.decodePackage(reply); },
    buildPrintPages: (mod, doc, rules) => { const t = ready(); if (!t?.buildPrintPages) throw new Error("인쇄할 내용이 없습니다."); return t.buildPrintPages(mod, doc, rules); },
    outlineItems: (mod) => impl?.outlineItems?.(mod) ?? null,
    extractPlainText: (mod) => impl?.extractPlainText?.(mod) || "",
    getCopilotSelectionLabel: (mod) => impl?.getCopilotSelectionLabel?.(mod) || "",
    extractCopilotContext: (mod) => ready()?.extractCopilotContext?.(mod) || null,
    readBaseRecordsTool: (args) => impl?.readBaseRecordsTool?.(args) || "베이스 데이터가 열려 있지 않습니다.",
    deliverExport: async (b64, name, ext) => (await ensureLoaded(), impl.deliverExport(b64, name, ext)),
  };

  if (host.__CONSORSOFFICE__?.registerModule) {
    host.__CONSORSOFFICE__.registerModule("baseBoard", "host", api, "__CONSORSOFFICE_BASE_BOARD_HOST__");
    host.__CONSORSOFFICE__.registerChunkLoader(CHUNK_ID, ensureLoaded);
  } else {
    host.__CONSORSOFFICE_BASE_BOARD_HOST__ = api;
  }
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
