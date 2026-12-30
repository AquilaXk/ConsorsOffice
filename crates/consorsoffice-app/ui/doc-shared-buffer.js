(function (host) {
  "use strict";

  // DOC·PAGES·SHEET·SLIDE·HWP·BASE·BOARD·PDF 새 창 실시간 공유 버퍼 컨트롤러 (PD-1130, PD-1135, PD-1137, PD-1139, PD-1140).
  // Coordinates live bidirectional editing, formatting, sheet/slide/hwp/base/board/pdf structural updates, undo/redo,
  // dirty/save/save-as state, `:1`/`:2` title numbering, and peer-aware close handling across
  // multiple windows sharing the same document, Pages document, workbook, presentation, HWP, database, board, or PDF
  // over BroadcastChannel with a localStorage fallback.
  // Standalone `?recover=<id>` windows (without `shared`) stay independent (PD-561 recovery).

  const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
  const SHARED_MODULES = new Set(["DOC", "PAGES", "SHEET", "SLIDE", "HWP", "BASE", "BOARD", "PDF"]);
  const CHANNEL_PREFIX = "consorsoffice-doc-shared-v1-";
  const STORAGE_MSG_PREFIX = "consorsoffice.doc-shared.msg.v1.";
  const STORAGE_PEERS_PREFIX = "consorsoffice.doc-shared.peers.v1.";
  const MAX_MSG_BYTES = 20 * 1024 * 1024;
  const MAX_HWP_SHARED_BYTES = 6 * 1024 * 1024;
  const MAX_HWP_SHARED_BASE64_LEN = 8 * 1024 * 1024 + 4;
  const MAX_HWP_HISTORY_BYTES = 24 * 1024 * 1024;
  const MAX_WELCOME_HWP_HISTORY_BYTES = 8 * 1024 * 1024;
  const HWP_PUBLISH_DEBOUNCE_MS = 120;
  const MAX_PEERS = 32;
  const MAX_HISTORY_SYNC = 40;
  const MAX_SEEN_IDS = 256;
  const MAX_SHEETS = 256;
  const MAX_SHEET_NAME_LEN = 128;
  const MAX_SHEET_CELLS = 250000;
  const MAX_SLIDES = 2000;
  const MAX_SLIDE_ELEMENTS = 500;
  const MAX_BASE_TABLES = 32;
  const MAX_BASE_FIELDS = 64;
  const MAX_BASE_RECORDS = 10000;
  const MAX_BOARD_NODES = 512;
  const MAX_BOARD_CONNECTORS = 1024;
  const MAX_BOARD_SHARED_IMAGES = 128;
  const MAX_BOARD_SHARED_IMAGE_BYTES = 16 * 1024 * 1024;
  const MAX_PDF_PAGES = 5000;
  const MAX_PDF_OUTLINES = 2000;
  const MAX_PDF_FORM_FIELDS = 512;
  const MAX_PDF_FIELD_LEN = 512;
  const MAX_PDF_PAGE_TEXT_LEN = 200000;
  const PDF_HIGHLIGHT_HEX_RE = /^#[0-9a-fA-F]{6}$/;
  const PDF_VALID_ROTATIONS = new Set([0, 90, 180, 270]);
  const PDF_CONTROL_CHARS_RE = /[\u0000-\u001f\u007f-\u009f]/;
  const PEER_STALE_MS = 30 * 60 * 1000;
  const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
  const SAFE_DATA_IMAGE_RE = /^data:image\/(png|jpeg|jpg|gif|webp|bmp);base64,[A-Za-z0-9+/=\s]+$/i;
  const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
  const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04];
  const OLE2_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
  const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const JPEG_MAGIC = [0xff, 0xd8, 0xff];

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

  function utf8ByteLength(str) {
    if (typeof TextEncoder === "function") return new TextEncoder().encode(str).byteLength;
    let bytes = 0;
    for (let i = 0; i < str.length; i += 1) {
      const c = str.charCodeAt(i);
      if (c < 0x80) bytes += 1;
      else if (c < 0x800) bytes += 2;
      else if (c >= 0xd800 && c <= 0xdbff) { bytes += 4; i += 1; }
      else bytes += 3;
    }
    return bytes;
  }

  function sanitizeTitle(raw) {
    const clean = String(raw || "")
      .replace(/[\u0000-\u001f\u007f-\u009f]/g, "")
      .split(/[\\/]/)
      .pop()
      .trim()
      .slice(0, 200);
    return clean === "." || clean === ".." ? "" : clean;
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

  function hasForbiddenKeyDeep(val, depth = 0) {
    if (depth > 32) return true;
    if (!val || typeof val !== "object") return false;
    if (Array.isArray(val)) {
      for (let i = 0; i < val.length; i += 1) {
        if (hasForbiddenKeyDeep(val[i], depth + 1)) return true;
      }
      return false;
    }
    for (const key of Object.getOwnPropertyNames(val)) {
      if (FORBIDDEN_KEYS.has(key)) return true;
      if (hasForbiddenKeyDeep(val[key], depth + 1)) return true;
    }
    return false;
  }

  function isSafeSharedUrl(raw, { allowDataImage = false, allowSlide = false, allowFile = true } = {}) {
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
        if (scheme === "http" || scheme === "https" || scheme === "mailto") return true;
        if (allowFile && scheme === "file") return true;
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

  function decodeBase64Prefix(b64, maxBytes = 8) {
    const chars = Math.min(b64.length, Math.ceil(maxBytes / 3) * 4);
    const slice = b64.slice(0, chars);
    try {
      const bin = typeof host.atob === "function" ? host.atob(slice) : Buffer.from(slice, "base64").toString("binary");
      const out = new Uint8Array(Math.min(bin.length, maxBytes));
      for (let i = 0; i < out.length; i += 1) out[i] = bin.charCodeAt(i);
      return out;
    } catch {
      return null;
    }
  }

  function hasMagicBytes(prefix, magic) {
    if (!prefix || prefix.length < magic.length) return false;
    for (let i = 0; i < magic.length; i += 1) {
      if (prefix[i] !== magic[i]) return false;
    }
    return true;
  }

  function isSafeHwpState(hwpState) {
    if (!isPlainObject(hwpState) || hasForbiddenOwnKey(hwpState)) return false;
    const fmt = hwpState.format;
    if (fmt !== "hwpx" && fmt !== "hwp") return false;
    const b64 = hwpState.bytesBase64;
    if (typeof b64 !== "string" || b64.length < 16 || b64.length > MAX_HWP_SHARED_BASE64_LEN || (b64.length % 4) !== 0) {
      return false;
    }
    if (!BASE64_RE.test(b64)) return false;
    const pad = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
    const expectedBytes = (b64.length / 4) * 3 - pad;
    if (!Number.isSafeInteger(hwpState.byteLength) || hwpState.byteLength < 8 || hwpState.byteLength > MAX_HWP_SHARED_BYTES) {
      return false;
    }
    if (hwpState.byteLength !== expectedBytes) return false;
    const prefix = decodeBase64Prefix(b64, 8);
    if (fmt === "hwpx" && !hasMagicBytes(prefix, ZIP_MAGIC)) return false;
    if (fmt === "hwp" && !hasMagicBytes(prefix, OLE2_MAGIC)) return false;
    if (typeof hwpState.fileName !== "string" || hwpState.fileName.length === 0 || hwpState.fileName.length > 200) {
      return false;
    }
    if (hwpState.fileName === "." || hwpState.fileName === ".." || /[\\/\u0000-\u001f\u007f-\u009f]/.test(hwpState.fileName)) return false;
    if (hwpState.linkUrls !== undefined) {
      if (!Array.isArray(hwpState.linkUrls) || hwpState.linkUrls.length > 2048) return false;
      for (const u of hwpState.linkUrls) {
        if (typeof u !== "string" || !isSafeSharedUrl(u, { allowFile: false })) return false;
      }
    }
    return true;
  }

  function isSafeBaseState(baseState) {
    if (!isPlainObject(baseState) || hasForbiddenKeyDeep(baseState, 0)) return false;
    const tables = baseState.tables;
    if (!Array.isArray(tables) || tables.length === 0 || tables.length > MAX_BASE_TABLES) return false;
    for (const tbl of tables) {
      if (!isPlainObject(tbl)) return false;
      if (!Array.isArray(tbl.fields) || tbl.fields.length === 0 || tbl.fields.length > MAX_BASE_FIELDS) return false;
      if (!Array.isArray(tbl.records) || tbl.records.length > MAX_BASE_RECORDS) return false;
      for (const fld of tbl.fields) {
        if (!isPlainObject(fld)) return false;
        if (fld.type === "url") {
          for (const rec of tbl.records) {
            const val = rec?.values?.[fld.id];
            if (typeof val === "string" && val && !isSafeSharedUrl(val, { allowFile: false })) return false;
          }
        }
      }
    }
    const model = host.__CONSORSOFFICE_BASE_MODEL__;
    if (typeof model?.hydrateBaseState === "function") {
      return Boolean(model.hydrateBaseState(baseState)?.ok);
    }
    return true;
  }

  function isSafeBoardState(boardState) {
    if (!isPlainObject(boardState) || hasForbiddenKeyDeep(boardState, 0)) return false;
    const nodes = boardState.nodes;
    const connectors = boardState.connectors;
    if (!Array.isArray(nodes) || nodes.length > MAX_BOARD_NODES) return false;
    if (!Array.isArray(connectors) || connectors.length > MAX_BOARD_CONNECTORS) return false;
    if (boardState.images !== undefined) {
      if (!isPlainObject(boardState.images)) return false;
      const keys = Object.keys(boardState.images);
      if (keys.length > MAX_BOARD_SHARED_IMAGES) return false;
      let totalBytes = 0;
      for (const key of keys) {
        if (!validId(key)) return false;
        const img = boardState.images[key];
        if (!isPlainObject(img)) return false;
        if (img.format !== "png" && img.format !== "jpg") return false;
        const b64 = img.base64;
        if (typeof b64 !== "string" || b64.length < 8 || (b64.length % 4) !== 0 || !BASE64_RE.test(b64)) return false;
        const pad = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
        totalBytes += (b64.length / 4) * 3 - pad;
        if (totalBytes > MAX_BOARD_SHARED_IMAGE_BYTES) return false;
        const prefix = decodeBase64Prefix(b64, 8);
        if (img.format === "png" && !hasMagicBytes(prefix, PNG_MAGIC)) return false;
        if (img.format === "jpg" && !hasMagicBytes(prefix, JPEG_MAGIC)) return false;
      }
    }
    const codec = host.__CONSORSOFFICE_BOARD_CODEC__;
    if (typeof codec?.normalizeBoardState === "function") {
      try {
        codec.normalizeBoardState({ nodes, connectors }, true);
      } catch {
        return false;
      }
    }
    return true;
  }

  function reconstructPreBaseStateFromCellDelta(record, baseState) {
    if (!record || record.kind !== "base-cells" || !baseState || !Array.isArray(baseState.tables)) return null;
    const pre = structuredClone(baseState);
    const tbl = pre.tables.find((t) => t.id === record.tableId);
    if (!tbl || !Array.isArray(tbl.records)) return pre;
    const byId = new Map(tbl.records.map((r) => [r.id, r]));
    for (const e of record.edits || []) {
      const rec = byId.get(e?.recordId);
      if (!rec || !rec.values || typeof e?.fieldId !== "string") continue;
      if (e.value === undefined) delete rec.values[e.fieldId];
      else rec.values[e.fieldId] = Array.isArray(e.value) ? [...e.value] : e.value;
    }
    return pre;
  }

  function isSafePagesDocTab(docTab) {
    if (!isSafeDocTab(docTab)) return false;
    const flavor = docTab?.layoutStyle?.eoDocFlavor;
    if (flavor !== undefined && flavor !== "" && flavor !== "pages") return false;
    return true;
  }

  function isSafePdfState(pdfState) {
    if (!isPlainObject(pdfState) || hasForbiddenOwnKey(pdfState)) return false;
    if (!Number.isSafeInteger(pdfState.pdfRotationDeg) || !PDF_VALID_ROTATIONS.has(pdfState.pdfRotationDeg)) {
      return false;
    }
    const studio = pdfState.pdfStudio;
    if (!isPlainObject(studio) || hasForbiddenOwnKey(studio)) return false;
    for (const key of [
      "stampValue",
      "stampBadge",
      "watermarkInput",
      "watermarkLayer",
      "applicant",
      "dept",
      "highlightText",
      "splitMergeText",
      "formStatus",
    ]) {
      const val = studio[key];
      if (val !== undefined && (typeof val !== "string" || val.length > MAX_PDF_FIELD_LEN)) return false;
    }
    if (studio.highlightInput !== undefined) {
      if (
        typeof studio.highlightInput !== "string" ||
        Array.from(studio.highlightInput).length > 200 ||
        PDF_CONTROL_CHARS_RE.test(studio.highlightInput)
      ) {
        return false;
      }
    }
    if (studio.highlightKind !== undefined && studio.highlightKind !== "" && studio.highlightKind !== "highlight" && studio.highlightKind !== "underline") {
      return false;
    }
    if (studio.highlightColor !== undefined && studio.highlightColor !== "" && (typeof studio.highlightColor !== "string" || !PDF_HIGHLIGHT_HEX_RE.test(studio.highlightColor))) {
      return false;
    }
    if (studio.formFields !== undefined) {
      if (!Array.isArray(studio.formFields) || studio.formFields.length > MAX_PDF_FORM_FIELDS) return false;
      for (const item of studio.formFields) {
        if (!isPlainObject(item) || hasForbiddenOwnKey(item)) return false;
        if (typeof item.name !== "string" || item.name.length === 0 || item.name.length > 200 || PDF_CONTROL_CHARS_RE.test(item.name)) {
          return false;
        }
        if (item.value !== undefined && item.value !== null && (typeof item.value !== "string" || item.value.length > 2000)) {
          return false;
        }
      }
    }
    const checkNodes = host.__CONSORSOFFICE_WORKSPACE_SESSION_UTILS__?.isSafeNodeSpecList;
    if (studio.cardHeadingNodes !== undefined) {
      if (!Array.isArray(studio.cardHeadingNodes)) return false;
      if (typeof checkNodes === "function" && !checkNodes(studio.cardHeadingNodes, 0)) return false;
    }
    if (studio.cardBodyParagraphsNodes !== undefined) {
      if (!Array.isArray(studio.cardBodyParagraphsNodes) || studio.cardBodyParagraphsNodes.length > MAX_PDF_PAGES) {
        return false;
      }
      for (const nodes of studio.cardBodyParagraphsNodes) {
        if (!Array.isArray(nodes)) return false;
        if (typeof checkNodes === "function" && !checkNodes(nodes, 0)) return false;
      }
    }
    if (studio.pages !== undefined) {
      if (!Array.isArray(studio.pages) || studio.pages.length > MAX_PDF_PAGES) return false;
      for (const p of studio.pages) {
        if (!isPlainObject(p) || hasForbiddenOwnKey(p)) return false;
        if (!Number.isSafeInteger(p.pageNumber) || p.pageNumber < 1 || p.pageNumber > MAX_PDF_PAGES) return false;
        if (typeof p.text !== "string" || p.text.length > MAX_PDF_PAGE_TEXT_LEN) return false;
      }
    }
    if (studio.outlines !== undefined) {
      if (!Array.isArray(studio.outlines) || studio.outlines.length > MAX_PDF_OUTLINES) return false;
      for (const node of studio.outlines) {
        if (!isPlainObject(node) || hasForbiddenOwnKey(node)) return false;
        if (node.title !== undefined && (typeof node.title !== "string" || node.title.length > MAX_PDF_FIELD_LEN)) {
          return false;
        }
        for (const urlField of ["url", "href", "link"]) {
          if (typeof node[urlField] === "string" && node[urlField]) {
            if (!isSafeSharedUrl(node[urlField], { allowFile: false })) return false;
          }
        }
      }
    }
    if (studio.currentPage !== undefined && (!Number.isSafeInteger(studio.currentPage) || studio.currentPage < 1 || studio.currentPage > MAX_PDF_PAGES)) {
      return false;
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
    const getHwpHost = deps.getHwpHost || (() => null);
    const getHwpSession = deps.getHwpSession || (() => null);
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
    let hwpPublishTimer = null;
    let hwpPublishChain = Promise.resolve();
    let hwpApplyChain = Promise.resolve();
    let hwpHistoryChain = Promise.resolve();
    let hwpHostChangeOff = null;
    let groupGeneration = 0;
    const hwpHistory = { undo: [], redo: [] };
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

    const isDocLike = (mod) => mod === "DOC" || mod === "PAGES";
    const bridgeModuleOf = (mod) => (mod === "PAGES" ? "DOC" : mod);
    const resolveLogicalModule = () => {
      const raw = getActiveModule();
      if (raw === "DOC" && editorEl()?.dataset?.eoDocFlavor === "pages") return "PAGES";
      return raw;
    };

    const activeSharedModule = () => {
      const mod = resolveLogicalModule();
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

    function peersStorageKey(gid, mod) {
      const m = mod || groupModule || getActiveModule() || "DOC";
      return STORAGE_PEERS_PREFIX + m + ":" + gid;
    }

    function msgStorageKey(gid, mod) {
      const m = mod || groupModule || getActiveModule() || "DOC";
      return STORAGE_MSG_PREFIX + m + ":" + gid;
    }

    function readStoredPeers(gid, mod) {
      const out = new Map();
      if (!gid) return out;
      const store = storage();
      if (!store) return out;
      try {
        const raw = store.getItem(peersStorageKey(gid, mod));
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

    function writeStoredPeers(gid, mod) {
      if (!gid) return;
      const store = storage();
      if (!store) return;
      try {
        if (peers.size === 0) {
          store.removeItem(peersStorageKey(gid, mod));
          return;
        }
        const obj = {};
        for (const [id, entry] of peers.entries()) {
          obj[id] = { viewIndex: entry.viewIndex, lastSeen: entry.lastSeen };
        }
        store.setItem(peersStorageKey(gid, mod), JSON.stringify(obj));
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

    function syncHwpShellContext() {
      const hwpHost = getHwpHost();
      if (!hwpHost || typeof hwpHost.setShellContext !== "function") return;
      const active = joined && groupModule === "HWP" && peers.size > 1;
      const bridge = getWindowBridge();
      const displayFileName = bridge?.getDisplayDocumentName?.("HWP") || "";
      const baseCtx = {
        sharedActive: active,
        sharedCanUndo: active && hwpHistory.undo.length > 0,
        sharedCanRedo: active && hwpHistory.redo.length > 0,
        ...(displayFileName ? { displayFileName } : {}),
      };
      void hwpHost.setShellContext(baseCtx);
      if (typeof bridge?.listDocumentWindows === "function") {
        void Promise.resolve(bridge.listDocumentWindows())
          .then((rows) => {
            if (Array.isArray(rows)) {
              return hwpHost.setShellContext({ openWindows: rows.slice(0, 9) });
            }
            return false;
          })
          .catch(() => false);
      }
    }

    function syncPeerTitleState() {
      const peerCount = Math.max(0, peers.size - 1);
      const shownIndex = peerCount > 0 ? viewIndex : 0;
      getWindowBridge()?.setSharedViewState?.({
        groupId,
        viewIndex: shownIndex,
        peerCount,
      });
      if (groupModule === "HWP" || getActiveModule() === "HWP") {
        syncHwpShellContext();
      }
    }

    function fnv1aString(str) {
      let h = 2166136261;
      for (let i = 0; i < str.length; i += 1) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 16777619) >>> 0;
      }
      return h.toString(16);
    }

    function stateFingerprint(mod, state) {
      if (mod === "HWP") {
        if (!state || typeof state.bytesBase64 !== "string") return "";
        return `${state.format}:${state.byteLength}:${fnv1aString(state.bytesBase64)}`;
      }
      const fn = host.__CONSORSOFFICE_WORKSPACE_SESSION_UTILS__?.moduleFingerprint;
      if (typeof fn === "function") {
        if (isDocLike(mod)) return fn({ docTabs: { DOC: state } }, "DOC");
        if (mod === "SHEET") return fn(state || {}, "SHEET");
        if (mod === "SLIDE") return fn({ slides: state?.slides || [] }, "SLIDE");
        if (mod === "BASE") return fn({ baseState: state || null }, "BASE");
        if (mod === "BOARD") return fn({ boardState: state || null }, "BOARD");
        if (mod === "PDF") return fn({ pdfStudio: state?.pdfStudio, pdfRotationDeg: state?.pdfRotationDeg }, "PDF");
      }
      return JSON.stringify(state || null);
    }

    function currentModuleState(mod, { syncDom = true } = {}) {
      if (isDocLike(mod)) {
        if (syncDom) getWorkspacePanels()?.saveActiveDocTabState?.();
        return docTabStore?.DOC ? structuredClone(docTabStore.DOC) : null;
      }
      if (mod === "SHEET") {
        return getRibbonHistory()?.captureSheetSharedState?.({ syncDom }) || null;
      }
      if (mod === "SLIDE") {
        return getRibbonHistory()?.captureSlideSharedState?.({ syncDom }) || null;
      }
      if (mod === "BASE") {
        return getRibbonHistory()?.captureBaseSharedState?.() || null;
      }
      if (mod === "BOARD") {
        return getRibbonHistory()?.captureBoardSharedState?.() || null;
      }
      if (mod === "PDF") {
        return getRibbonHistory()?.capturePdfSharedState?.() || null;
      }
      if (mod === "HWP") {
        return lastPublishedState ? structuredClone(lastPublishedState) : null;
      }
      return null;
    }

    function isSafeModuleState(mod, state) {
      if (mod === "DOC") return isSafeDocTab(state);
      if (mod === "PAGES") return isSafePagesDocTab(state);
      if (mod === "SHEET") return isSafeSheetState(state);
      if (mod === "SLIDE") return isSafeSlideState(state);
      if (mod === "HWP") return isSafeHwpState(state);
      if (mod === "BASE") return isSafeBaseState(state);
      if (mod === "BOARD") return isSafeBoardState(state);
      if (mod === "PDF") return isSafePdfState(state);
      return false;
    }

    function sendPacket(payload) {
      if (!groupId) return false;
      const mod = payload.module || groupModule || resolveLogicalModule();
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
      if (utf8ByteLength(serialized) > MAX_MSG_BYTES) return false;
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
          store.setItem(msgStorageKey(groupId, mod), serialized);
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

    function applyRemoteDocTab(docTab, mod = "DOC") {
      if (!(mod === "PAGES" ? isSafePagesDocTab(docTab) : isSafeDocTab(docTab))) return false;
      if (resolveLogicalModule() !== mod) return false;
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
        if (mod === "PAGES" && editor.dataset) editor.dataset.eoDocFlavor = "pages";
        lastPublishedFingerprint = stateFingerprint(mod, docTab);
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

    function hwpHistoryBytes() {
      let sum = 0;
      for (const s of hwpHistory.undo) sum += Number(s?.bytesBase64?.length || 0);
      for (const s of hwpHistory.redo) sum += Number(s?.bytesBase64?.length || 0);
      return sum;
    }

    function trimHwpHistoryBudget() {
      while (hwpHistory.undo.length > MAX_HISTORY_SYNC) hwpHistory.undo.shift();
      while (hwpHistory.redo.length > MAX_HISTORY_SYNC) hwpHistory.redo.shift();
      while (hwpHistoryBytes() > MAX_HWP_HISTORY_BYTES) {
        if (hwpHistory.redo.length > 0) hwpHistory.redo.shift();
        else if (hwpHistory.undo.length > 0) hwpHistory.undo.shift();
        else break;
      }
    }

    function applyRemoteHwpState(hwpState, meta = {}) {
      if (!isSafeHwpState(hwpState)) return Promise.resolve(false);
      if (!joined || !groupId || groupModule !== "HWP" || getActiveModule() !== "HWP") return Promise.resolve(false);
      const nextState = structuredClone(hwpState);
      const nextFp = stateFingerprint("HWP", nextState);
      const gen = groupGeneration;
      const run = hwpApplyChain.then(async () => {
        if (gen !== groupGeneration || !joined || !groupId || groupModule !== "HWP" || getActiveModule() !== "HWP") return false;
        const hwpSession = getHwpSession();
        if (!hwpSession || typeof hwpSession.applyRemoteSharedState !== "function") return false;
        applyingRemote = true;
        try {
          const ok = await hwpSession.applyRemoteSharedState(nextState, {
            dirty: typeof meta.dirty === "boolean" ? meta.dirty : undefined,
            title: typeof meta.title === "string" ? sanitizeTitle(meta.title) : undefined,
          });
          if (ok && gen === groupGeneration && joined && groupModule === "HWP") {
            lastPublishedFingerprint = nextFp;
            lastPublishedState = nextState;
            if (meta.syncDirtyTitle) applyRemoteDirtyAndTitle(meta.syncDirtyTitle, "HWP");
            syncHwpShellContext();
            return true;
          }
          return false;
        } finally {
          applyingRemote = false;
        }
      });
      hwpApplyChain = run.then(() => undefined, () => undefined);
      return run;
    }

    function applyRemoteModuleState(mod, state, meta = {}) {
      if (!isSafeModuleState(mod, state)) return false;
      if (resolveLogicalModule() !== mod) return false;
      if (isDocLike(mod)) return applyRemoteDocTab(state, mod);
      if (mod === "HWP") {
        void applyRemoteHwpState(state, meta);
        return true;
      }
      applyingRemote = true;
      try {
        const ok = mod === "SHEET"
          ? Boolean(getRibbonHistory()?.applyRemoteSheetState?.(state))
          : mod === "SLIDE"
            ? Boolean(getRibbonHistory()?.applyRemoteSlideState?.(state))
            : mod === "BASE"
              ? Boolean(getRibbonHistory()?.applyRemoteBaseState?.(state))
              : mod === "BOARD"
                ? Boolean(getRibbonHistory()?.applyRemoteBoardState?.(state))
                : Boolean(getRibbonHistory()?.applyRemotePdfState?.(state));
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
      const titleMod = bridgeModuleOf(mod);
      if (typeof msg.title === "string") {
        const clean = sanitizeTitle(msg.title);
        if (clean && clean !== "제목 없음" && clean !== bridge?.getDocumentName?.(titleMod)) {
          bridge?.setDocumentName?.(clean, titleMod);
        }
      }
      if (typeof msg.dirty === "boolean") {
        if (mod === "HWP") {
          session?.setExternalDirty?.(msg.dirty);
        } else {
          session?.applyRemoteDirtyState?.({
            dirty: msg.dirty,
            baseline: typeof msg.baseline === "string" ? msg.baseline : undefined,
          });
        }
      }
    }

    function readMessageState(mod, msg) {
      if (isDocLike(mod)) return msg.docTab ?? null;
      if (mod === "SHEET") return msg.sheetState ?? null;
      if (mod === "SLIDE") return msg.slideState ?? null;
      if (mod === "HWP") return msg.hwpState ?? null;
      if (mod === "BASE") return msg.baseState ?? null;
      if (mod === "BOARD") return msg.boardState ?? null;
      if (mod === "PDF") return msg.pdfState ?? null;
      return null;
    }

    function readMessageUndoPre(mod, msg) {
      if (isDocLike(mod)) return msg.undoPreDocTab ?? null;
      if (mod === "SHEET") return msg.undoPreSheetState ?? null;
      if (mod === "SLIDE") return msg.undoPreSlideState ?? null;
      if (mod === "HWP") return msg.undoPreHwpState ?? null;
      if (mod === "BASE") return msg.undoPreBaseState ?? null;
      if (mod === "BOARD") return msg.undoPreBoardState ?? null;
      if (mod === "PDF") return msg.undoPrePdfState ?? null;
      return null;
    }

    function readMessageHistoryPre(mod, msg) {
      if (isDocLike(mod)) return msg.preDocTab ?? null;
      if (mod === "SHEET") return msg.preSheetState ?? null;
      if (mod === "SLIDE") return msg.preSlideState ?? null;
      if (mod === "HWP") return msg.preHwpState ?? null;
      if (mod === "BASE") return msg.preBaseState ?? null;
      if (mod === "BOARD") return msg.preBoardState ?? null;
      if (mod === "PDF") return msg.prePdfState ?? null;
      return null;
    }

    function packStateFields(mod, state, { undoPre = null, preStep = null } = {}) {
      if (isDocLike(mod)) {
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
      if (mod === "HWP") {
        const out = { hwpState: state };
        if (undoPre !== undefined) out.undoPreHwpState = undoPre;
        if (preStep !== undefined) out.preHwpState = preStep;
        return out;
      }
      if (mod === "BASE") {
        const out = { baseState: state };
        if (undoPre !== undefined) out.undoPreBaseState = undoPre;
        if (preStep !== undefined) out.preBaseState = preStep;
        return out;
      }
      if (mod === "BOARD") {
        const out = { boardState: state };
        if (undoPre !== undefined) out.undoPreBoardState = undoPre;
        if (preStep !== undefined) out.preBoardState = preStep;
        return out;
      }
      if (mod === "PDF") {
        const out = { pdfState: state };
        if (undoPre !== undefined) out.undoPrePdfState = undoPre;
        if (preStep !== undefined) out.prePdfState = preStep;
        return out;
      }
      const out = { slideState: state };
      if (undoPre !== undefined) out.undoPreSlideState = undoPre;
      if (preStep !== undefined) out.preSlideState = preStep;
      return out;
    }

    function exportModuleHistory(mod) {
      const rh = getRibbonHistory();
      if (isDocLike(mod)) return { historyTabs: rh?.exportDocHistoryTabs?.(MAX_HISTORY_SYNC) || null };
      if (mod === "SHEET") return { sheetHistory: rh?.exportSheetHistory?.(MAX_HISTORY_SYNC) || null };
      if (mod === "SLIDE") return { slideHistory: rh?.exportSlideHistory?.(MAX_HISTORY_SYNC) || null };
      if (mod === "BASE") return { baseHistory: rh?.exportBaseHistory?.(MAX_HISTORY_SYNC) || null };
      if (mod === "BOARD") return { boardHistory: rh?.exportBoardHistory?.(MAX_HISTORY_SYNC) || null };
      if (mod === "PDF") return { pdfHistory: rh?.exportPdfHistory?.(MAX_HISTORY_SYNC) || null };
      if (mod === "HWP") {
        let budget = MAX_WELCOME_HWP_HISTORY_BYTES;
        const takeRecent = (list) => {
          const kept = [];
          for (let i = list.length - 1; i >= 0 && kept.length < MAX_HISTORY_SYNC; i -= 1) {
            const entry = list[i];
            const cost = Number(entry?.bytesBase64?.length || 0);
            if (cost <= 0 || cost > budget) break;
            budget -= cost;
            kept.push(entry);
          }
          kept.reverse();
          return kept;
        };
        return {
          hwpHistory: {
            undo: takeRecent(hwpHistory.undo),
            redo: takeRecent(hwpHistory.redo),
          },
        };
      }
      return {};
    }

    function hydrateModuleHistory(mod, msg) {
      const rh = getRibbonHistory();
      if (isDocLike(mod) && msg.historyTabs && typeof msg.historyTabs === "object") {
        const validator = mod === "PAGES" ? isSafePagesDocTab : isSafeDocTab;
        const safeUndo = Array.isArray(msg.historyTabs.undo) ? msg.historyTabs.undo.filter(validator).slice(-MAX_HISTORY_SYNC) : [];
        const safeRedo = Array.isArray(msg.historyTabs.redo) ? msg.historyTabs.redo.filter(validator).slice(-MAX_HISTORY_SYNC) : [];
        rh?.hydrateDocHistoryTabs?.({ undo: safeUndo, redo: safeRedo });
      } else if (mod === "SHEET" && msg.sheetHistory && typeof msg.sheetHistory === "object") {
        const safeUndo = Array.isArray(msg.sheetHistory.undo) ? msg.sheetHistory.undo.filter(isSafeSheetState).slice(-MAX_HISTORY_SYNC) : [];
        const safeRedo = Array.isArray(msg.sheetHistory.redo) ? msg.sheetHistory.redo.filter(isSafeSheetState).slice(-MAX_HISTORY_SYNC) : [];
        rh?.hydrateSheetHistory?.({ undo: safeUndo, redo: safeRedo });
      } else if (mod === "SLIDE" && msg.slideHistory && typeof msg.slideHistory === "object") {
        const safeUndo = Array.isArray(msg.slideHistory.undo) ? msg.slideHistory.undo.filter(isSafeSlideState).slice(-MAX_HISTORY_SYNC) : [];
        const safeRedo = Array.isArray(msg.slideHistory.redo) ? msg.slideHistory.redo.filter(isSafeSlideState).slice(-MAX_HISTORY_SYNC) : [];
        rh?.hydrateSlideHistory?.({ undo: safeUndo, redo: safeRedo });
      } else if (mod === "BASE" && msg.baseHistory && typeof msg.baseHistory === "object") {
        const safeUndo = Array.isArray(msg.baseHistory.undo) ? msg.baseHistory.undo.filter(isSafeBaseState).slice(-MAX_HISTORY_SYNC) : [];
        const safeRedo = Array.isArray(msg.baseHistory.redo) ? msg.baseHistory.redo.filter(isSafeBaseState).slice(-MAX_HISTORY_SYNC) : [];
        rh?.hydrateBaseHistory?.({ undo: safeUndo, redo: safeRedo });
      } else if (mod === "BOARD" && msg.boardHistory && typeof msg.boardHistory === "object") {
        const safeUndo = Array.isArray(msg.boardHistory.undo) ? msg.boardHistory.undo.filter(isSafeBoardState).slice(-MAX_HISTORY_SYNC) : [];
        const safeRedo = Array.isArray(msg.boardHistory.redo) ? msg.boardHistory.redo.filter(isSafeBoardState).slice(-MAX_HISTORY_SYNC) : [];
        rh?.hydrateBoardHistory?.({ undo: safeUndo, redo: safeRedo });
      } else if (mod === "PDF" && msg.pdfHistory && typeof msg.pdfHistory === "object") {
        const safeUndo = Array.isArray(msg.pdfHistory.undo) ? msg.pdfHistory.undo.filter(isSafePdfState).slice(-MAX_HISTORY_SYNC) : [];
        const safeRedo = Array.isArray(msg.pdfHistory.redo) ? msg.pdfHistory.redo.filter(isSafePdfState).slice(-MAX_HISTORY_SYNC) : [];
        rh?.hydratePdfHistory?.({ undo: safeUndo, redo: safeRedo });
      } else if (mod === "HWP" && msg.hwpHistory && typeof msg.hwpHistory === "object") {
        hwpHistory.undo = Array.isArray(msg.hwpHistory.undo) ? msg.hwpHistory.undo.filter(isSafeHwpState).slice(-MAX_HISTORY_SYNC) : [];
        hwpHistory.redo = Array.isArray(msg.hwpHistory.redo) ? msg.hwpHistory.redo.filter(isSafeHwpState).slice(-MAX_HISTORY_SYNC) : [];
        trimHwpHistoryBudget();
        syncHwpShellContext();
      }
    }

    function pushRemoteUndo(mod, preState) {
      const rh = getRibbonHistory();
      if (!isSafeModuleState(mod, preState)) return;
      if (isDocLike(mod)) rh?.pushRemoteDocUndo?.(preState);
      else if (mod === "SHEET") rh?.pushRemoteSheetUndo?.(preState);
      else if (mod === "SLIDE") rh?.pushRemoteSlideUndo?.(preState);
      else if (mod === "BASE") rh?.pushRemoteBaseUndo?.(preState);
      else if (mod === "BOARD") rh?.pushRemoteBoardUndo?.(preState);
      else if (mod === "PDF") rh?.pushRemotePdfUndo?.(preState);
      else if (mod === "HWP") {
        hwpHistory.undo.push(structuredClone(preState));
        hwpHistory.redo.length = 0;
        trimHwpHistoryBudget();
        syncHwpShellContext();
      }
    }

    function applyRemoteHistoryStep(mod, direction, preState) {
      const rh = getRibbonHistory();
      const safePre = isSafeModuleState(mod, preState) ? preState : null;
      if (isDocLike(mod)) rh?.applyRemoteDocHistoryStep?.(direction, safePre);
      else if (mod === "SHEET") rh?.applyRemoteSheetHistoryStep?.(direction, safePre);
      else if (mod === "SLIDE") rh?.applyRemoteSlideHistoryStep?.(direction, safePre);
      else if (mod === "BASE") rh?.applyRemoteBaseHistoryStep?.(direction, safePre);
      else if (mod === "BOARD") rh?.applyRemoteBoardHistoryStep?.(direction, safePre);
      else if (mod === "PDF") rh?.applyRemotePdfHistoryStep?.(direction, safePre);
      else if (mod === "HWP") {
        if (direction === "undo") {
          hwpHistory.undo.pop();
          if (safePre) hwpHistory.redo.push(structuredClone(safePre));
        } else if (direction === "redo") {
          hwpHistory.redo.pop();
          if (safePre) hwpHistory.undo.push(structuredClone(safePre));
        }
        trimHwpHistoryBudget();
        syncHwpShellContext();
      }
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
        const sendWelcome = (state) => {
          if (!state || !joined || !groupId) return;
          const session = getWorkspaceSession();
          const dirty = mod === "HWP" ? Boolean(getHwpSession()?.isDirty?.()) : Boolean(session?.isDirty?.());
          sendPacket({
            type: "welcome",
            module: mod,
            target: msg.sender,
            rev,
            viewIndex,
            peers: Array.from(peers.entries()).map(([id, entry]) => ({ id, viewIndex: entry.viewIndex })),
            ...packStateFields(mod, state),
            ...exportModuleHistory(mod),
            dirty,
            baseline: session?.getBaselineHash?.() ?? null,
            title: getWindowBridge()?.getDocumentName?.(bridgeModuleOf(mod)) || "",
          });
        };
        const state = currentModuleState(mod);
        if (state) {
          sendWelcome(state);
        } else if (mod === "HWP") {
          const gen = groupGeneration;
          void Promise.resolve(getHwpSession()?.exportSharedState?.()).then((exported) => {
            if (gen !== groupGeneration || !joined || !groupId || groupModule !== "HWP") return;
            if (exported && isSafeHwpState(exported)) {
              lastPublishedState = structuredClone(exported);
              lastPublishedFingerprint = stateFingerprint("HWP", exported);
              sendWelcome(exported);
            }
          }).catch(() => {});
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
          if (incomingFp !== lastPublishedFingerprint) {
            applyRemoteModuleState(mod, incomingState, { dirty: msg.dirty, title: msg.title, syncDirtyTitle: msg });
          } else if (mod === "HWP") {
            applyRemoteDirtyAndTitle(msg, mod);
          }
        }
        hydrateModuleHistory(mod, msg);
        if (mod !== "HWP") applyRemoteDirtyAndTitle(msg, mod);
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
        applyRemoteModuleState(mod, incomingState, { dirty: msg.dirty, title: msg.title, syncDirtyTitle: msg });
        if (mod !== "HWP") applyRemoteDirtyAndTitle(msg, mod);
        return;
      }

      if (msg.type === "history-step") {
        const direction = msg.direction === "redo" ? "redo" : msg.direction === "undo" ? "undo" : "";
        const incomingState = readMessageState(mod, msg);
        if (!direction || !isSafeModuleState(mod, incomingState)) return;
        const incomingRev = Number(msg.rev) || 0;
        if (incomingRev > rev) rev = incomingRev;
        applyRemoteHistoryStep(mod, direction, readMessageHistoryPre(mod, msg));
        applyRemoteModuleState(mod, incomingState, { dirty: msg.dirty, title: msg.title, syncDirtyTitle: msg });
        if (mod !== "HWP") applyRemoteDirtyAndTitle(msg, mod);
        return;
      }

      if (msg.type === "saved") {
        const incomingRev = Number(msg.rev) || 0;
        if (incomingRev > rev) rev = incomingRev;
        const title = sanitizeTitle(msg.title);
        if (title) getWindowBridge()?.setDocumentName?.(title, bridgeModuleOf(mod));
        if (mod === "HWP") {
          void getHwpSession()?.applyRemoteSavedState?.({ name: title });
          syncHwpShellContext();
        } else {
          getWorkspaceSession()?.applyRemoteSavedState?.({
            baseline: mod === "BASE" ? undefined : (typeof msg.baseline === "string" ? msg.baseline : undefined),
            savedAt: Number(msg.savedAt) || Date.now(),
          });
        }
      }
    }

    const onStorageEvent = (ev) => {
      if (!groupId || ev?.key !== msgStorageKey(groupId, groupModule) || typeof ev.newValue !== "string") return;
      if (utf8ByteLength(ev.newValue) > MAX_MSG_BYTES) return;
      try {
        handleMessage(JSON.parse(ev.newValue));
      } catch {
        // Ignore damaged cross-window JSON.
      }
    };

    function clearHwpPublishTimer() {
      if (hwpPublishTimer !== null) env.clearTimeout?.(hwpPublishTimer);
      hwpPublishTimer = null;
    }

    function publishHwpMutationNow() {
      clearHwpPublishTimer();
      const gen = groupGeneration;
      const run = hwpPublishChain.then(async () => {
        if (gen !== groupGeneration || !joined || !groupId || groupModule !== "HWP" || applyingRemote || getActiveModule() !== "HWP") return false;
        const hwpSession = getHwpSession();
        if (!hwpSession || typeof hwpSession.exportSharedState !== "function") return false;
        const nextState = await hwpSession.exportSharedState();
        if (!nextState || !isSafeHwpState(nextState)) return false;
        if (gen !== groupGeneration || !joined || !groupId || groupModule !== "HWP" || applyingRemote) return false;
        const fp = stateFingerprint("HWP", nextState);
        if (fp === lastPublishedFingerprint) return false;
        const preState = lastPublishedState && isSafeHwpState(lastPublishedState) ? structuredClone(lastPublishedState) : null;
        const nextRev = rev + 1;
        const sent = sendPacket({
          type: "mutation",
          module: "HWP",
          rev: nextRev,
          viewIndex,
          ...packStateFields("HWP", nextState, { undoPre: preState }),
          dirty: Boolean(hwpSession.isDirty?.()),
          title: getWindowBridge()?.getDocumentName?.("HWP") || nextState.fileName || "",
        });
        if (!sent) {
          deps.setStatusFeedback?.("문서가 공유 한도를 넘어 다른 창과 실시간 동기화할 수 없습니다");
          return false;
        }
        rev = nextRev;
        if (preState) {
          hwpHistory.undo.push(preState);
          hwpHistory.redo.length = 0;
          trimHwpHistoryBudget();
        }
        lastPublishedFingerprint = fp;
        lastPublishedState = structuredClone(nextState);
        syncHwpShellContext();
        return true;
      });
      hwpPublishChain = run.then(() => undefined, () => undefined);
      return run;
    }

    function scheduleHwpPublish() {
      if (!joined || !groupId || groupModule !== "HWP" || applyingRemote || getActiveModule() !== "HWP") return;
      clearHwpPublishTimer();
      hwpPublishTimer = env.setTimeout?.(() => {
        hwpPublishTimer = null;
        void publishHwpMutationNow();
      }, HWP_PUBLISH_DEBOUNCE_MS) ?? null;
    }

    function performSharedHwpHistoryStep(direction) {
      const gen = groupGeneration;
      const run = hwpHistoryChain.then(async () => {
        if (gen !== groupGeneration || !joined || !groupId || groupModule !== "HWP" || getActiveModule() !== "HWP") return false;
        const dir = direction === "redo" ? "redo" : "undo";
        await publishHwpMutationNow();
        if (gen !== groupGeneration || !joined || !groupId || groupModule !== "HWP") return false;
        const sourceStack = dir === "undo" ? hwpHistory.undo : hwpHistory.redo;
        const destStack = dir === "undo" ? hwpHistory.redo : hwpHistory.undo;
        if (sourceStack.length === 0) return false;
        const targetState = sourceStack[sourceStack.length - 1];
        if (!isSafeHwpState(targetState)) return false;
        const preState = lastPublishedState && isSafeHwpState(lastPublishedState) ? structuredClone(lastPublishedState) : null;
        const hwpSession = getHwpSession();
        const dirty = Boolean(hwpSession?.isDirty?.());
        const title = getWindowBridge()?.getDocumentName?.("HWP") || targetState.fileName || "";
        const applied = await applyRemoteHwpState(targetState, { dirty, title });
        if (!applied || gen !== groupGeneration || !joined || !groupId) return false;
        const nextRev = rev + 1;
        const sent = sendPacket({
          type: "history-step",
          module: "HWP",
          direction: dir,
          rev: nextRev,
          viewIndex,
          ...packStateFields("HWP", targetState, { preStep: preState }),
          dirty: Boolean(hwpSession?.isDirty?.()),
          title,
        });
        if (!sent) {
          deps.setStatusFeedback?.("실행 취소 동기화 패킷이 한도를 초과했습니다");
          return false;
        }
        rev = nextRev;
        sourceStack.pop();
        if (preState) {
          destStack.push(preState);
          trimHwpHistoryBudget();
        }
        syncHwpShellContext();
        return true;
      });
      hwpHistoryChain = run.then(() => undefined, () => undefined);
      return run;
    }

    function seedHwpState(hwpState) {
      if (!isSafeHwpState(hwpState)) return false;
      lastPublishedState = structuredClone(hwpState);
      lastPublishedFingerprint = stateFingerprint("HWP", hwpState);
      return true;
    }

    function stopObserver() {
      editorObserver?.disconnect?.();
      editorObserver = null;
      if (typeof hwpHostChangeOff === "function") hwpHostChangeOff();
      hwpHostChangeOff = null;
    }

    function isHistoryStepping() {
      return getRibbonHistory()?.isHistoryStepping?.() === true;
    }

    function startObserver() {
      stopObserver();
      const logical = resolveLogicalModule();
      if (logical === "HWP") {
        const hwpHost = getHwpHost();
        if (hwpHost && typeof hwpHost.onChange === "function") {
          hwpHostChangeOff = hwpHost.onChange((ev) => {
            const reason = ev?.payload?.reason;
            if (!joined || !groupId || groupModule !== "HWP") return;
            if (reason === "password_set") {
              leave();
              return;
            }
            if (applyingRemote) return;
            if (reason === "edited") scheduleHwpPublish();
          });
        }
        return;
      }
      if (!isDocLike(logical)) return;
      const editor = editorEl();
      if (!editor || typeof env.MutationObserver !== "function") return;
      editorObserver = new env.MutationObserver((records) => {
        if (!groupId || applyingRemote || isHistoryStepping() || isComposing() || !isDocLike(resolveLogicalModule())) return;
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
      if (mod === "HWP") {
        void publishHwpMutationNow();
        return true;
      }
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
        title: getWindowBridge()?.getDocumentName?.(bridgeModuleOf(mod)) || "",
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
      if (isDocLike(mod)) {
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
      } else if (mod === "BASE") {
        if (record?.kind === "base-cells") {
          const cur = currentModuleState("BASE") || lastPublishedState;
          preState = reconstructPreBaseStateFromCellDelta(record, cur) || (lastPublishedState ? structuredClone(lastPublishedState) : null);
        } else {
          preState = record?.baseState?.tables
            ? structuredClone(record.baseState)
            : (lastPublishedState ? structuredClone(lastPublishedState) : null);
        }
      } else if (mod === "BOARD") {
        const pack = getRibbonHistory()?.packBoardSharedPayload;
        preState = record?.boardState && Array.isArray(record.boardState.nodes)
          ? (typeof pack === "function" ? pack(record.boardState) : { nodes: structuredClone(record.boardState.nodes), connectors: structuredClone(record.boardState.connectors || []) })
          : (lastPublishedState ? structuredClone(lastPublishedState) : null);
      } else if (mod === "PDF") {
        preState = record?.pdfStudio
          ? { pdfRotationDeg: Number(record.pdfRotationDeg) || 0, pdfStudio: structuredClone(record.pdfStudio) }
          : (lastPublishedState ? structuredClone(lastPublishedState) : null);
      }
      if (preState && pendingUndoPreState && record?.kind === undefined) {
        // Two snapshot-before-mutation edits happened in the same turn: flush the first
        // boundary now while the current state still equals the post-state of edit 1.
        publishMutationNow(pendingUndoPreState);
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
        title: getWindowBridge()?.getDocumentName?.(bridgeModuleOf(mod)) || "",
      });
    }

    function notifySaved(info = {}) {
      const mod = activeSharedModule();
      if (!mod || !groupId || applyingRemote) return false;
      const sendSavedPacket = () => {
        if (!joined || !groupId || groupModule !== mod) return false;
        rev += 1;
        const session = getWorkspaceSession();
        const title = sanitizeTitle(info.title || getWindowBridge()?.getDocumentName?.(bridgeModuleOf(mod)) || "");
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
      };
      if (mod === "HWP") {
        const gen = groupGeneration;
        return publishHwpMutationNow().then(() => (gen === groupGeneration ? sendSavedPacket() : false));
      }
      publishMutationNow(null);
      return sendSavedPacket();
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
      const mod = resolveLogicalModule();
      if (!SHARED_MODULES.has(mod) || !validId(targetGroupId)) return false;
      if (joined && groupId === targetGroupId && groupModule === mod) return true;
      if (joined) leave();
      groupGeneration += 1;
      groupId = targetGroupId;
      groupModule = mod;
      joined = true;
      peers.clear();
      const stored = readStoredPeers(groupId, mod);
      for (const [id, entry] of stored.entries()) peers.set(id, entry);
      if (peers.has(instanceId)) {
        viewIndex = peers.get(instanceId).viewIndex;
        peers.get(instanceId).lastSeen = Date.now();
      } else {
        viewIndex = allocateViewIndex(peers);
        peers.set(instanceId, { viewIndex, lastSeen: Date.now() });
      }
      writeStoredPeers(groupId, mod);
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
      const mod = resolveLogicalModule();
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
      groupGeneration += 1;
      clearHwpPublishTimer();
      if (groupModule !== "HWP") publishMutationNow(null);
      const gid = groupId;
      const mod = groupModule || resolveLogicalModule();
      peers.delete(instanceId);
      writeStoredPeers(gid, mod);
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
      hwpHistory.undo.length = 0;
      hwpHistory.redo.length = 0;
      publishScheduled = false;
      syncPeerTitleState();
      return true;
    }

    function listPeerWindows() {
      const mod = activeSharedModule();
      if (!mod || !joined || !groupId || peers.size <= 1) return [];
      const baseName = getWindowBridge()?.getDocumentName?.(bridgeModuleOf(mod)) || "제목 없음";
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
            if (groupId && !applyingRemote && !isComposing() && isDocLike(resolveLogicalModule())) {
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
      const basePane = doc?.getElementById?.("pane-base");
      if (basePane) {
        for (const type of ["input", "change", "compositionend"]) {
          basePane.addEventListener?.(type, () => {
            if (groupId && !applyingRemote && !isComposing() && getActiveModule() === "BASE") {
              schedulePublish();
            }
          });
        }
      }
      const boardPane = doc?.getElementById?.("pane-board");
      if (boardPane) {
        for (const type of ["input", "change", "compositionend"]) {
          boardPane.addEventListener?.(type, () => {
            if (groupId && !applyingRemote && !isComposing() && getActiveModule() === "BOARD") {
              schedulePublish();
            }
          });
        }
      }
      const pdfPane = doc?.getElementById?.("pane-pdf");
      if (pdfPane) {
        for (const type of ["input", "change", "compositionend"]) {
          pdfPane.addEventListener?.(type, () => {
            if (groupId && !applyingRemote && !isComposing() && getActiveModule() === "PDF") {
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
      isShared: (mod) => Boolean(joined && groupId && (!mod || groupModule === mod || (mod === "DOC" && groupModule === "PAGES")) && peers.size > 1),
      isApplyingRemote: () => applyingRemote,
      ensureGroup,
      join,
      leave,
      flushPendingSync: () => (groupModule === "HWP" ? publishHwpMutationNow() : publishMutationNow(null)),
      notifyLocalMutation,
      capturePreStepState,
      onLocalUndoRecord,
      notifyHistoryStep,
      notifySaved,
      seedHwpState,
      publishHwpMutationNow,
      performSharedHwpHistoryStep,
      syncHwpShellContext,
      listPeerWindows,
    };
  }

  host.__CONSORSOFFICE_CREATE_DOC_SHARED_BUFFER__ = createDocSharedBuffer;
  host.__CONSORSOFFICE_DOC_SHARED_BUFFER_UTILS__ = Object.freeze({
    ID_PATTERN,
    SHARED_MODULES,
    MAX_MSG_BYTES,
    MAX_HWP_SHARED_BYTES,
    MAX_PEERS,
    MAX_SHEETS,
    MAX_SHEET_CELLS,
    MAX_SLIDES,
    MAX_SLIDE_ELEMENTS,
    MAX_BASE_TABLES,
    MAX_BASE_FIELDS,
    MAX_BASE_RECORDS,
    MAX_BOARD_NODES,
    MAX_BOARD_CONNECTORS,
    MAX_PDF_PAGES,
    MAX_PDF_OUTLINES,
    MAX_PDF_FORM_FIELDS,
    isSafeSharedUrl,
    isSafeDocTab,
    isSafePagesDocTab,
    isSafeSheetState,
    isSafeSlideState,
    isSafeHwpState,
    isSafeBaseState,
    isSafeBoardState,
    isSafePdfState,
    hasForbiddenOwnKey,
    hasForbiddenKeyDeep,
  });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
