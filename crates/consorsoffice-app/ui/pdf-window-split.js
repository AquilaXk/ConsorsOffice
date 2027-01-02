(function (host) {
  "use strict";

  // PDF 창 내부 분할 보기 컨트롤러 (`분할` 2분할 · `스프레드시트 분할` 4분할 · `분할하지 않음`, PD-1141).
  // Matches the reference PDF viewer's in-window split architecture:
  // - 2-pane `split`: top/bottom horizontal split with centered pill handle, independent page/zoom/scroll per pane.
  // - 4-pane `spreadsheet`: 2x2 grid with horizontal, vertical, and center `+` cross handles,
  //   synchronized zoom & page across all 4 panes, row-paired vertical scroll (`0<->1`, `2<->3`),
  //   and column-paired horizontal scroll (`0<->2`, `1<->3`).
  // - Per-document state persistence in localStorage (`consorsoffice.pdf-split-view.v1`) with strict schema validation.
  // - Coexists cleanly with PD-1140 multi-window live shared buffer (`preserveView` remote updates keep local split & pane views intact).

  const STORAGE_KEY = "consorsoffice.pdf-split-view.v1";
  const STORAGE_SCHEMA_VERSION = 1;
  const MAX_PERSISTED_DOCS = 64;
  const MAX_STORAGE_BYTES = 64 * 1024;
  const MAX_DOC_KEY_LEN = 160;
  const MAX_RENDERED_SHEETS = 200;
  const DEFAULT_RATIO = 50;
  const MIN_RATIO = 15;
  const MAX_RATIO = 85;
  const DISMISS_LOW = 6;
  const DISMISS_HIGH = 94;
  const KEY_STEP = 5;
  const MIN_ZOOM = 50;
  const MAX_ZOOM = 200;
  const MAX_PAGE_CAP = 5000;
  const MAX_SCROLL_CAP = 1000000;
  const SCROLL_SAVE_DEBOUNCE_MS = 150;
  const VALID_MODES = new Set(["none", "split", "spreadsheet"]);
  const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
  const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f-\u009f]/g;

  function clamp(value, lo, hi) {
    const n = Number(value);
    if (!Number.isFinite(n)) return lo;
    return Math.max(lo, Math.min(hi, n));
  }

  function clampInt(value, lo, hi, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(lo, Math.min(hi, Math.round(n)));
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

  function utf8ByteLength(str) {
    if (typeof TextEncoder === "function") return new TextEncoder().encode(str).byteLength;
    return str.length * 2;
  }

  function sanitizeDocKey(raw) {
    if (typeof raw !== "string") return "";
    const cleaned = raw
      .replace(CONTROL_CHARS_RE, "")
      .replace(/:\d+$/, "")
      .trim()
      .slice(0, MAX_DOC_KEY_LEN);
    if (!cleaned || cleaned === "." || cleaned === ".." || FORBIDDEN_KEYS.has(cleaned)) return "";
    return cleaned;
  }

  function defaultPaneState(page = 1, zoom = 100) {
    return {
      page: clampInt(page, 1, MAX_PAGE_CAP, 1),
      zoom: clampInt(zoom, MIN_ZOOM, MAX_ZOOM, 100),
      scrollTop: 0,
      scrollLeft: 0,
    };
  }

  function sanitizePaneEntry(raw) {
    if (!isPlainObject(raw) || hasForbiddenOwnKey(raw)) return null;
    const page = clampInt(raw.page, 1, MAX_PAGE_CAP, 1);
    const zoom = clampInt(raw.zoom, MIN_ZOOM, MAX_ZOOM, 100);
    const scrollTop = clampInt(raw.scrollTop, 0, MAX_SCROLL_CAP, 0);
    const scrollLeft = clampInt(raw.scrollLeft, 0, MAX_SCROLL_CAP, 0);
    return { page, zoom, scrollTop, scrollLeft };
  }

  function sanitizeDocRecord(raw) {
    if (!isPlainObject(raw) || hasForbiddenOwnKey(raw)) return null;
    if (typeof raw.mode !== "string" || !VALID_MODES.has(raw.mode)) return null;
    const ratioY = Number(raw.ratioY);
    const ratioX = Number(raw.ratioX);
    if (!Number.isFinite(ratioY) || !Number.isFinite(ratioX)) return null;
    if (!Array.isArray(raw.panes) || raw.panes.length !== 4) return null;
    const panes = [];
    for (let i = 0; i < 4; i += 1) {
      const p = sanitizePaneEntry(raw.panes[i]);
      if (!p) return null;
      panes.push(p);
    }
    const maxPane = raw.mode === "spreadsheet" ? 3 : raw.mode === "split" ? 1 : 0;
    const activePane = clampInt(raw.activePane, 0, maxPane, 0);
    const updatedAt = Number.isFinite(Number(raw.updatedAt)) ? Math.max(0, Math.trunc(Number(raw.updatedAt))) : 0;
    return {
      mode: raw.mode,
      ratioY: Math.round(clamp(ratioY, MIN_RATIO, MAX_RATIO) * 10) / 10,
      ratioX: Math.round(clamp(ratioX, MIN_RATIO, MAX_RATIO) * 10) / 10,
      activePane,
      panes,
      updatedAt,
    };
  }

  function sanitizeStore(raw) {
    if (!isPlainObject(raw) || hasForbiddenOwnKey(raw)) return null;
    if (raw.version !== STORAGE_SCHEMA_VERSION) return null;
    if (!isPlainObject(raw.docs) || hasForbiddenOwnKey(raw.docs)) return null;
    const cleanDocs = Object.create(null);
    const entries = Object.entries(raw.docs);
    if (entries.length > MAX_PERSISTED_DOCS * 2) return null;
    for (const [k, v] of entries) {
      const key = sanitizeDocKey(k);
      if (!key) return null;
      const rec = sanitizeDocRecord(v);
      if (!rec) return null;
      cleanDocs[key] = rec;
    }
    return { version: STORAGE_SCHEMA_VERSION, docs: cleanDocs };
  }

  function createPdfWindowSplit(deps = {}) {
    const doc = deps.document || host.document;
    const env = deps.env || host;
    const getActiveModule = typeof deps.getActiveModule === "function" ? deps.getActiveModule : () => "PDF";
    const getWindowBridge = typeof deps.getWindowBridge === "function" ? deps.getWindowBridge : () => null;
    const getPdfPages = typeof deps.getPdfPages === "function" ? deps.getPdfPages : () => [];
    const getPdfCurrentPage = typeof deps.getPdfCurrentPage === "function" ? deps.getPdfCurrentPage : () => 1;
    const getPdfRotationDeg = typeof deps.getPdfRotationDeg === "function" ? deps.getPdfRotationDeg : () => 0;
    const setCanonicalPage = typeof deps.setCanonicalPage === "function" ? deps.setCanonicalPage : null;
    const getHostZoom = typeof deps.getHostZoom === "function" ? deps.getHostZoom : () => 100;
    const syncHostZoomDisplay = typeof deps.syncHostZoomDisplay === "function" ? deps.syncHostZoomDisplay : null;
    const applyHostSingleZoom = typeof deps.applyHostSingleZoom === "function" ? deps.applyHostSingleZoom : null;
    const setStatusFeedback = typeof deps.setStatusFeedback === "function" ? deps.setStatusFeedback : null;

    let mode = "none";
    let ratioY = DEFAULT_RATIO;
    let ratioX = DEFAULT_RATIO;
    let activePane = 0;
    let panes = [
      defaultPaneState(1, 100),
      defaultPaneState(1, 100),
      defaultPaneState(1, 100),
      defaultPaneState(1, 100),
    ];
    let lastDocKey = "";
    let syncingScroll = false;
    let scrollSaveTimer = null;

    const storage = () => {
      try {
        return env.localStorage || null;
      } catch {
        return null;
      }
    };

    const paneRootEl = () => doc?.getElementById?.("pane-pdf") || null;
    const hostEl = () => doc?.getElementById?.("pdf-split-host") || null;
    const canonicalCardEl = () => doc?.getElementById?.("pdf-page-card") || null;
    const topHandleEl = () => doc?.getElementById?.("pdf-split-top-handle") || null;
    const dividerHEl = () => doc?.getElementById?.("pdf-split-divider-h") || null;
    const dividerVEl = () => doc?.getElementById?.("pdf-split-divider-v") || null;
    const dividerCrossEl = () => doc?.getElementById?.("pdf-split-divider-cross") || null;
    const paneEl = (idx) => doc?.getElementById?.(`pdf-split-pane-${idx}`) || null;
    const scaleWrapEl = (idx) => paneEl(idx)?.querySelector?.(`[data-pdf-pane-scale="${idx}"]`) || null;
    const mirrorCardEl = (idx) => paneEl(idx)?.querySelector?.(`[data-pdf-mirror-card="${idx}"]`) || null;
    const pagesStreamEl = (idx) => doc?.getElementById?.(`pdf-pages-stream-${idx}`) || null;

    const visiblePaneCount = (m = mode) => (m === "spreadsheet" ? 4 : m === "split" ? 2 : 1);
    const isPdfActive = () => getActiveModule() === "PDF";
    const isPdfEmpty = () => paneRootEl()?.dataset?.empty === "true";

    function feedback(text) {
      if (setStatusFeedback && text) setStatusFeedback(text);
    }

    function currentDocKey(hint) {
      const explicit = sanitizeDocKey(hint);
      if (explicit) return explicit;
      const fromBridge = sanitizeDocKey(getWindowBridge()?.getDocumentName?.("PDF") || "");
      if (fromBridge && fromBridge !== "제목 없음") return fromBridge;
      const heading = sanitizeDocKey(doc?.querySelector?.("#pdf-page-card h3")?.textContent || "");
      return heading;
    }

    function readPersistedStore() {
      const st = storage();
      if (!st) return null;
      let raw;
      try {
        raw = st.getItem(STORAGE_KEY);
      } catch {
        return null;
      }
      if (typeof raw !== "string" || !raw.trim()) return null;
      if (utf8ByteLength(raw) > MAX_STORAGE_BYTES) return null;
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return null;
      }
      return sanitizeStore(parsed);
    }

    function writePersistedStore(store) {
      const st = storage();
      if (!st) return false;
      const entries = Object.entries(store.docs);
      if (entries.length > MAX_PERSISTED_DOCS) {
        entries.sort((a, b) => (a[1].updatedAt - b[1].updatedAt) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
        while (entries.length > MAX_PERSISTED_DOCS) entries.shift();
      }
      const trimmedDocs = Object.create(null);
      for (const [k, v] of entries) trimmedDocs[k] = v;
      const payload = JSON.stringify({ version: STORAGE_SCHEMA_VERSION, docs: trimmedDocs });
      if (utf8ByteLength(payload) > MAX_STORAGE_BYTES) return false;
      try {
        st.setItem(STORAGE_KEY, payload);
        return true;
      } catch {
        return false;
      }
    }

    function captureCurrentScrolls() {
      const count = visiblePaneCount();
      for (let i = 0; i < count; i += 1) {
        const el = paneEl(i);
        if (!el) continue;
        panes[i].scrollTop = clampInt(el.scrollTop, 0, MAX_SCROLL_CAP, panes[i].scrollTop);
        panes[i].scrollLeft = clampInt(el.scrollLeft, 0, MAX_SCROLL_CAP, panes[i].scrollLeft);
      }
    }

    function saveForCurrentDocument(docKeyHint) {
      if (scrollSaveTimer !== null) {
        env.clearTimeout?.(scrollSaveTimer);
        scrollSaveTimer = null;
      }
      const key = currentDocKey(docKeyHint);
      if (!key) return false;
      lastDocKey = key;
      captureCurrentScrolls();
      const store = readPersistedStore() || { version: STORAGE_SCHEMA_VERSION, docs: Object.create(null) };
      if (mode === "none") {
        delete store.docs[key];
      } else {
        store.docs[key] = {
          mode,
          ratioY: Math.round(clamp(ratioY, MIN_RATIO, MAX_RATIO) * 10) / 10,
          ratioX: Math.round(clamp(ratioX, MIN_RATIO, MAX_RATIO) * 10) / 10,
          activePane: clampInt(activePane, 0, visiblePaneCount() - 1, 0),
          panes: panes.map((p) => ({
            page: clampInt(p.page, 1, MAX_PAGE_CAP, 1),
            zoom: clampInt(p.zoom, MIN_ZOOM, MAX_ZOOM, 100),
            scrollTop: clampInt(p.scrollTop, 0, MAX_SCROLL_CAP, 0),
            scrollLeft: clampInt(p.scrollLeft, 0, MAX_SCROLL_CAP, 0),
          })),
          updatedAt: Date.now(),
        };
      }
      return writePersistedStore(store);
    }

    function scheduleScrollSave() {
      if (mode === "none") return;
      if (scrollSaveTimer !== null) env.clearTimeout?.(scrollSaveTimer);
      scrollSaveTimer = env.setTimeout?.(() => {
        scrollSaveTimer = null;
        saveForCurrentDocument();
      }, SCROLL_SAVE_DEBOUNCE_MS) ?? null;
    }

    function applyRatiosToDom() {
      const h = hostEl();
      if (!h) return;
      const top = Math.round(clamp(ratioY, MIN_RATIO, MAX_RATIO) * 10) / 10;
      const bottom = Math.round((100 - top) * 10) / 10;
      const left = Math.round(clamp(ratioX, MIN_RATIO, MAX_RATIO) * 10) / 10;
      const right = Math.round((100 - left) * 10) / 10;
      ratioY = top;
      ratioX = left;
      h.style.setProperty("--pdf-split-top", `${top}fr`);
      h.style.setProperty("--pdf-split-bottom", `${bottom}fr`);
      h.style.setProperty("--pdf-split-left", `${left}fr`);
      h.style.setProperty("--pdf-split-right", `${right}fr`);
      dividerHEl()?.setAttribute?.("aria-valuenow", String(Math.round(top)));
      dividerVEl()?.setAttribute?.("aria-valuenow", String(Math.round(left)));
    }

    function totalPages() {
      const list = getPdfPages();
      return Array.isArray(list) && list.length > 0 ? list.length : 1;
    }

    function syncPageIndicatorAndNavButtons() {
      const list = getPdfPages();
      const count = Array.isArray(list) ? list.length : 0;
      const total = Math.max(1, count);
      const curPage = mode === "none"
        ? clampInt(getPdfCurrentPage(), 1, total, 1)
        : clampInt(panes[activePane]?.page, 1, total, 1);
      const badge = doc?.getElementById?.("pdf-page-indicator");
      if (badge) {
        badge.textContent = `페이지 ${curPage} / ${total}`;
        badge.hidden = count === 0;
      }
      const card = canonicalCardEl();
      if (card) card.dataset.activePage = String(curPage);
      const prevBtn = doc?.getElementById?.("btn-pdf-prev-page");
      const nextBtn = doc?.getElementById?.("btn-pdf-next-page");
      const navDisabled = isPdfEmpty() || count <= 1;
      if (prevBtn) prevBtn.disabled = navDisabled || curPage <= 1;
      if (nextBtn) nextBtn.disabled = navDisabled || curPage >= total;
    }

    function syncPaneZoomDom() {
      const count = visiblePaneCount();
      for (let i = 0; i < 4; i += 1) {
        const wrap = scaleWrapEl(i);
        if (!wrap) continue;
        if (mode === "none" || i >= count) {
          wrap.style.zoom = "";
          delete wrap.dataset.pdfPaneZoom;
        } else {
          const z = clampInt(panes[i].zoom, MIN_ZOOM, MAX_ZOOM, 100);
          panes[i].zoom = z;
          wrap.style.zoom = `${z}%`;
          wrap.dataset.pdfPaneZoom = String(z);
        }
      }
    }

    function applyPaneScrollsToDom() {
      const count = visiblePaneCount();
      syncingScroll = true;
      try {
        for (let i = 0; i < count; i += 1) {
          const el = paneEl(i);
          if (!el) continue;
          el.scrollTop = clampInt(panes[i].scrollTop, 0, MAX_SCROLL_CAP, 0);
          el.scrollLeft = clampInt(panes[i].scrollLeft, 0, MAX_SCROLL_CAP, 0);
        }
      } finally {
        syncingScroll = false;
      }
    }

    function updateActivePaneMarker() {
      const count = visiblePaneCount();
      activePane = clampInt(activePane, 0, count - 1, 0);
      for (let i = 0; i < 4; i += 1) {
        const el = paneEl(i);
        if (!el) continue;
        const isAct = i === activePane && i < count;
        el.classList.toggle("is-active", isAct);
        if (isAct) el.setAttribute("aria-current", "true");
        else el.removeAttribute("aria-current");
      }
      if (mode !== "none" && isPdfActive()) {
        const activeZoom = clampInt(panes[activePane].zoom, MIN_ZOOM, MAX_ZOOM, 100);
        syncHostZoomDisplay?.(activeZoom);
      }
      syncPageIndicatorAndNavButtons();
    }

    function syncControls() {
      const splitOn = mode === "split";
      const sheetOn = mode === "spreadsheet";
      const anySplit = mode !== "none";
      const paneRoot = paneRootEl();
      if (paneRoot) paneRoot.dataset.pdfSplitMode = mode;
      const h = hostEl();
      if (h) h.dataset.pdfSplitMode = mode;

      for (const item of doc?.querySelectorAll?.('.md-item[data-studio-menu-cmd="view-pdf-split"]') || []) {
        item.setAttribute("aria-checked", splitOn ? "true" : "false");
      }
      for (const item of doc?.querySelectorAll?.('.md-item[data-studio-menu-cmd="view-pdf-spreadsheet-split"]') || []) {
        item.setAttribute("aria-checked", sheetOn ? "true" : "false");
      }
      for (const item of doc?.querySelectorAll?.('.md-item[data-studio-menu-cmd="view-pdf-remove-split"]') || []) {
        item.dataset.splitActive = anySplit ? "true" : "false";
      }

      const empty = isPdfEmpty();
      const btnSplit = doc?.getElementById?.("btn-pdf-split");
      if (btnSplit) {
        btnSplit.disabled = empty;
        btnSplit.classList.toggle("active", splitOn);
        btnSplit.setAttribute("aria-pressed", splitOn ? "true" : "false");
      }
      const btnSheet = doc?.getElementById?.("btn-pdf-spreadsheet-split");
      if (btnSheet) {
        btnSheet.disabled = empty;
        btnSheet.classList.toggle("active", sheetOn);
        btnSheet.setAttribute("aria-pressed", sheetOn ? "true" : "false");
      }
      const btnRemove = doc?.getElementById?.("btn-pdf-remove-split");
      if (btnRemove) {
        btnRemove.disabled = !anySplit;
      }

      const handle = topHandleEl();
      if (handle) handle.hidden = anySplit || isPdfEmpty();

      const dH = dividerHEl();
      const dV = dividerVEl();
      const dC = dividerCrossEl();
      if (dH) dH.hidden = !anySplit;
      if (dV) dV.hidden = !sheetOn;
      if (dC) dC.hidden = !sheetOn;

      const count = visiblePaneCount();
      for (let i = 1; i < 4; i += 1) {
        const p = paneEl(i);
        if (p) p.hidden = i >= count;
      }
      syncPageIndicatorAndNavButtons();
    }

    function renderPagesStreamForPane(paneIdx) {
      const stream = pagesStreamEl(paneIdx);
      if (!stream) return;
      const list = getPdfPages();
      const empty = isPdfEmpty();
      const count = visiblePaneCount();
      if (empty || paneIdx >= count || !Array.isArray(list) || list.length <= 1) {
        stream.replaceChildren();
        stream.hidden = true;
        return;
      }
      const activePageNum = clampInt(panes[paneIdx]?.page, 1, list.length, 1);
      const rot = ((Math.round(Number(getPdfRotationDeg()) || 0) % 360) + 360) % 360;
      const quarter = rot === 90 || rot === 270;
      const stampText = (doc?.getElementById?.("pdf-stamp-badge")?.textContent || "").trim();
      const wmText = (doc?.getElementById?.("pdf-watermark-layer")?.textContent || "").trim();
      const total = list.length;
      const startIdx = total > MAX_RENDERED_SHEETS ? Math.max(0, activePageNum - 1 - Math.floor(MAX_RENDERED_SHEETS / 2)) : 0;
      const endIdx = Math.min(total, startIdx + MAX_RENDERED_SHEETS);

      const frag = doc.createDocumentFragment();
      for (let i = startIdx; i < endIdx; i += 1) {
        const pg = list[i];
        const pgNum = clampInt(pg?.pageNumber, 1, MAX_PAGE_CAP, i + 1);
        const sheet = doc.createElement("div");
        sheet.className = "pdf-page-card pdf-page-sheet";
        sheet.dataset.pdfPageSheet = String(pgNum);
        sheet.dataset.pdfActiveSheet = pgNum === activePageNum ? "true" : "false";
        sheet.dataset.rotatedQuarter = String(quarter);
        sheet.style.transform = rot ? `rotate(${rot}deg)` : "";

        if (stampText) {
          const st = doc.createElement("div");
          st.className = "pdf-stamp";
          st.textContent = stampText;
          sheet.appendChild(st);
        }
        if (wmText) {
          const wm = doc.createElement("div");
          wm.className = "pdf-watermark";
          wm.textContent = wmText;
          sheet.appendChild(wm);
        }
        const body = doc.createElement("p");
        body.className = "pdf-page-sheet-body";
        body.textContent = typeof pg?.text === "string" ? pg.text : "";
        sheet.appendChild(body);

        const num = doc.createElement("span");
        num.className = "pdf-page-sheet-num";
        num.textContent = `${pgNum} / ${total}`;
        sheet.appendChild(num);

        frag.appendChild(sheet);
      }
      stream.replaceChildren(frag);
      stream.hidden = false;
    }

    function renderMirrorCard(paneIdx) {
      const mirror = mirrorCardEl(paneIdx);
      const card = canonicalCardEl();
      if (!mirror || !card) return;
      const count = visiblePaneCount();
      if (paneIdx >= count || isPdfEmpty() || card.hidden) {
        mirror.replaceChildren();
        mirror.hidden = true;
        return;
      }

      mirror.hidden = false;
      mirror.dataset.activePage = String(clampInt(panes[paneIdx]?.page, 1, totalPages(), 1));
      mirror.dataset.rotatedQuarter = card.dataset.rotatedQuarter || "false";
      mirror.style.transform = card.style.transform || "";

      const frag = doc.createDocumentFragment();
      const stampText = (doc?.getElementById?.("pdf-stamp-badge")?.textContent || "").trim();
      if (stampText) {
        const stamp = doc.createElement("div");
        stamp.className = "pdf-stamp";
        stamp.textContent = stampText;
        frag.appendChild(stamp);
      }
      const wmText = (doc?.getElementById?.("pdf-watermark-layer")?.textContent || "").trim();
      if (wmText) {
        const wm = doc.createElement("div");
        wm.className = "pdf-watermark";
        wm.textContent = wmText;
        frag.appendChild(wm);
      }
      const h3Src = card.querySelector("h3");
      if (h3Src && h3Src.textContent) {
        const h3 = doc.createElement("h3");
        h3.textContent = h3Src.textContent;
        frag.appendChild(h3);
      }
      for (const pSrc of card.querySelectorAll("p:not(#pdf-form-status)")) {
        const p = doc.createElement("p");
        p.textContent = pSrc.textContent || "";
        frag.appendChild(p);
      }

      const applicant = String(doc?.getElementById?.("pdf-form-applicant")?.value || "").trim();
      const dept = String(doc?.getElementById?.("pdf-form-dept")?.value || "").trim();
      const extracted = Array.from(doc?.querySelectorAll?.("#pdf-form-extracted input[data-pdf-form-field]") || [])
        .map((inp) => `${inp.dataset.pdfFormField}: ${inp.value || ""}`)
        .filter(Boolean);
      const formGridVisible = !doc?.getElementById?.("pdf-acroform-grid")?.hidden;
      if (formGridVisible || applicant || dept || extracted.length > 0) {
        const parts = [];
        if (applicant) parts.push(`신청인: ${applicant}`);
        if (dept) parts.push(`부서: ${dept}`);
        for (const item of extracted) parts.push(item);
        if (parts.length > 0) {
          const summary = doc.createElement("p");
          summary.className = "pdf-form-mirror-summary";
          summary.textContent = parts.join(" · ");
          frag.appendChild(summary);
        }
      }

      const hlBadge = card.querySelector(".pdf-highlight-badge");
      if (hlBadge && hlBadge.textContent) {
        const badge = doc.createElement("span");
        badge.className = "pdf-highlight-badge";
        badge.textContent = hlBadge.textContent;
        frag.appendChild(badge);
      }
      const smBadge = card.querySelector(".pdf-splitmerge-badge");
      if (smBadge && smBadge.textContent) {
        const badge = doc.createElement("span");
        badge.className = "pdf-splitmerge-badge";
        badge.textContent = smBadge.textContent;
        frag.appendChild(badge);
      }
      const statusSrc = doc?.getElementById?.("pdf-form-status");
      if (statusSrc && statusSrc.textContent) {
        const st = doc.createElement("p");
        st.className = "formula-result";
        st.textContent = statusSrc.textContent;
        frag.appendChild(st);
      }

      mirror.replaceChildren(frag);
    }

    function syncMirrors() {
      const count = visiblePaneCount();
      renderPagesStreamForPane(0);
      for (let i = 1; i < count; i += 1) {
        renderMirrorCard(i);
        renderPagesStreamForPane(i);
      }
      for (let i = count; i < 4; i += 1) {
        const m = mirrorCardEl(i);
        if (m) { m.replaceChildren(); m.hidden = true; }
        const s = pagesStreamEl(i);
        if (s) { s.replaceChildren(); s.hidden = true; }
      }
      syncControls();
    }

    function scrollPaneToPage(paneIdx, pageNum) {
      const p = paneEl(paneIdx);
      const stream = pagesStreamEl(paneIdx);
      if (!p || !stream || stream.hidden) return;
      const target = stream.querySelector(`[data-pdf-page-sheet="${pageNum}"]`);
      if (!target) return;
      let nextTop = 0;
      const pRect = p.getBoundingClientRect?.();
      const tRect = target.getBoundingClientRect?.();
      if (pRect && tRect && Number(pRect.height) > 0 && Number(tRect.height) > 0) {
        nextTop = Math.max(0, Math.round(Number(p.scrollTop || 0) + (tRect.top - pRect.top) - 16));
      } else if (typeof target.offsetTop === "number") {
        nextTop = Math.max(0, target.offsetTop - 16);
      }
      syncingScroll = true;
      try {
        p.scrollTop = nextTop;
        panes[paneIdx].scrollTop = nextTop;
      } finally {
        syncingScroll = false;
      }
    }

    function setActivePane(idx, { focus = false, persist = false } = {}) {
      const count = visiblePaneCount();
      const next = clampInt(idx, 0, count - 1, 0);
      if (activePane !== next) {
        activePane = next;
        updateActivePaneMarker();
        if (persist && mode !== "none") saveForCurrentDocument();
      } else {
        updateActivePaneMarker();
      }
      if (focus) paneEl(activePane)?.focus?.();
      return activePane;
    }

    function setActivePanePage(pageNum, { scroll = true, persist = true } = {}) {
      const total = totalPages();
      const next = clampInt(pageNum, 1, total, 1);
      if (mode === "spreadsheet") {
        for (let i = 0; i < 4; i += 1) panes[i].page = next;
        setCanonicalPage?.(next, { skipSplitSync: true });
        for (let i = 0; i < 4; i += 1) {
          renderPagesStreamForPane(i);
          if (i > 0) {
            const m = mirrorCardEl(i);
            if (m) m.dataset.activePage = String(next);
          }
          if (scroll) scrollPaneToPage(i, next);
        }
      } else if (mode === "split") {
        panes[activePane].page = next;
        if (activePane === 0) setCanonicalPage?.(next, { skipSplitSync: true });
        renderPagesStreamForPane(activePane);
        if (activePane > 0) {
          const m = mirrorCardEl(activePane);
          if (m) m.dataset.activePage = String(next);
        }
        if (scroll) scrollPaneToPage(activePane, next);
      } else {
        panes[0].page = next;
        setCanonicalPage?.(next, { skipSplitSync: true });
        renderPagesStreamForPane(0);
        if (scroll) scrollPaneToPage(0, next);
      }
      syncPageIndicatorAndNavButtons();
      if (persist && mode !== "none") saveForCurrentDocument();
      return next;
    }

    function stepPage(delta) {
      const cur = mode === "none" ? getPdfCurrentPage() : panes[activePane].page;
      return setActivePanePage(cur + (Number(delta) || 0));
    }

    function applyZoom(pct, fitMode) {
      const nextZoom = clampInt(pct, MIN_ZOOM, MAX_ZOOM, 100);
      if (mode === "none") return false;
      const canvas = doc?.querySelector?.(".canvas-stage");
      if (canvas) {
        canvas.style.zoom = "";
        delete canvas.dataset.zoomFit;
      }
      const targets = mode === "spreadsheet" ? [0, 1, 2, 3] : [activePane];
      const prevZooms = targets.map((idx) => clampInt(panes[idx].zoom, MIN_ZOOM, MAX_ZOOM, 100));
      for (const idx of targets) panes[idx].zoom = nextZoom;
      syncPaneZoomDom();
      syncingScroll = true;
      try {
        targets.forEach((idx, pos) => {
          const prevZ = prevZooms[pos];
          const el = paneEl(idx);
          if (!el || prevZ === nextZoom || prevZ <= 0) return;
          const ratio = nextZoom / prevZ;
          const nextTop = clampInt(Number(el.scrollTop || 0) * ratio, 0, MAX_SCROLL_CAP, 0);
          const nextLeft = clampInt(Number(el.scrollLeft || 0) * ratio, 0, MAX_SCROLL_CAP, 0);
          el.scrollTop = nextTop;
          el.scrollLeft = nextLeft;
          panes[idx].scrollTop = nextTop;
          panes[idx].scrollLeft = nextLeft;
        });
      } finally {
        syncingScroll = false;
      }
      const activeWrap = scaleWrapEl(activePane);
      if (activeWrap) {
        if (fitMode) activeWrap.dataset.zoomFit = fitMode;
        else delete activeWrap.dataset.zoomFit;
      }
      syncHostZoomDisplay?.(nextZoom);
      saveForCurrentDocument();
      return true;
    }

    function setRatioY(nextPct, { persist = false } = {}) {
      ratioY = Math.round(clamp(nextPct, MIN_RATIO, MAX_RATIO) * 10) / 10;
      applyRatiosToDom();
      if (persist && mode !== "none") saveForCurrentDocument();
      return ratioY;
    }

    function setRatioX(nextPct, { persist = false } = {}) {
      ratioX = Math.round(clamp(nextPct, MIN_RATIO, MAX_RATIO) * 10) / 10;
      applyRatiosToDom();
      if (persist && mode !== "none") saveForCurrentDocument();
      return ratioX;
    }

    function setMode(nextMode, options = {}) {
      if (!VALID_MODES.has(nextMode)) return false;
      if (nextMode !== "none" && !isPdfActive() && options.force !== true) return false;
      const prevMode = mode;
      const persist = options.persist !== false;
      const announce = options.feedback !== false;

      if (prevMode === nextMode) {
        syncMirrors();
        updateActivePaneMarker();
        return true;
      }

      if (prevMode === "none") {
        const curZoom = clampInt(getHostZoom(), MIN_ZOOM, MAX_ZOOM, 100);
        const curPage = clampInt(getPdfCurrentPage(), 1, totalPages(), 1);
        const p0 = paneEl(0);
        const sTop = clampInt(p0?.scrollTop, 0, MAX_SCROLL_CAP, 0);
        const sLeft = clampInt(p0?.scrollLeft, 0, MAX_SCROLL_CAP, 0);
        for (let i = 0; i < 4; i += 1) {
          panes[i] = { page: curPage, zoom: curZoom, scrollTop: sTop, scrollLeft: sLeft };
        }
        activePane = 0;
        const canvas = doc?.querySelector?.(".canvas-stage");
        if (canvas) {
          canvas.style.zoom = "";
          delete canvas.dataset.zoomFit;
        }
      } else {
        captureCurrentScrolls();
      }

      mode = nextMode;

      if (mode === "none") {
        const adopted = panes[clampInt(activePane, 0, 3, 0)] || defaultPaneState(1, 100);
        activePane = 0;
        panes[0] = { ...adopted };
        syncPaneZoomDom();
        setCanonicalPage?.(adopted.page, { skipSplitSync: true });
        syncMirrors();
        updateActivePaneMarker();
        applyHostSingleZoom?.(adopted.zoom);
        const p0 = paneEl(0);
        if (p0) {
          syncingScroll = true;
          try {
            p0.scrollTop = adopted.scrollTop;
            p0.scrollLeft = adopted.scrollLeft;
          } finally {
            syncingScroll = false;
          }
        }
        if (persist) saveForCurrentDocument();
        if (announce) feedback("PDF 분할 해제");
        return true;
      }

      if (mode === "spreadsheet") {
        const base = panes[clampInt(activePane, 0, visiblePaneCount(prevMode) - 1, 0)] || panes[0];
        const unifiedZoom = clampInt(base.zoom, MIN_ZOOM, MAX_ZOOM, 100);
        const unifiedPage = clampInt(base.page, 1, totalPages(), 1);
        for (let i = 0; i < 4; i += 1) {
          panes[i].zoom = unifiedZoom;
          panes[i].page = unifiedPage;
        }
        if (prevMode === "split") {
          panes[2] = { ...panes[1] };
          panes[3] = { ...panes[1] };
          panes[1] = { ...panes[0] };
        }
      } else if (mode === "split" && prevMode === "spreadsheet") {
        const topPane = panes[0];
        const botPane = panes[2];
        panes[0] = { ...topPane };
        panes[1] = { ...botPane };
        activePane = activePane >= 2 ? 1 : 0;
      }

      applyRatiosToDom();
      syncPaneZoomDom();
      syncMirrors();
      updateActivePaneMarker();
      applyPaneScrollsToDom();
      if (persist) saveForCurrentDocument();
      if (announce) {
        feedback(mode === "spreadsheet" ? "PDF 스프레드시트 분할" : "PDF 분할");
      }
      return true;
    }

    function toggleSplit() {
      return setMode(mode === "split" ? "none" : "split");
    }

    function toggleSpreadsheetSplit() {
      return setMode(mode === "spreadsheet" ? "none" : "spreadsheet");
    }

    function removeSplit() {
      if (mode === "none") return false;
      return setMode("none");
    }

    function restoreForCurrentDocument(docKeyHint) {
      const key = currentDocKey(docKeyHint);
      if (!key) return false;
      lastDocKey = key;
      const store = readPersistedStore();
      const rec = store?.docs?.[key];
      if (!rec || rec.mode === "none") {
        if (mode !== "none") setMode("none", { persist: false, feedback: false });
        else syncMirrors();
        return false;
      }
      const total = totalPages();
      ratioY = rec.ratioY;
      ratioX = rec.ratioX;
      panes = rec.panes.map((p) => ({
        page: clampInt(p.page, 1, total, 1),
        zoom: clampInt(p.zoom, MIN_ZOOM, MAX_ZOOM, 100),
        scrollTop: p.scrollTop,
        scrollLeft: p.scrollLeft,
      }));
      mode = rec.mode;
      activePane = clampInt(rec.activePane, 0, visiblePaneCount() - 1, 0);
      const canvas = doc?.querySelector?.(".canvas-stage");
      if (canvas) {
        canvas.style.zoom = "";
        delete canvas.dataset.zoomFit;
      }
      setCanonicalPage?.(panes[0].page, { skipSplitSync: true });
      applyRatiosToDom();
      syncPaneZoomDom();
      syncMirrors();
      updateActivePaneMarker();
      applyPaneScrollsToDom();
      return true;
    }

    function onDocumentLoaded(options = {}) {
      if (options.preserveView === true) {
        syncMirrors();
        updateActivePaneMarker();
        return false;
      }
      const key = currentDocKey(options.docKey);
      if (!key) {
        syncMirrors();
        return false;
      }
      if (key === lastDocKey && options.forceRestore !== true) {
        syncMirrors();
        updateActivePaneMarker();
        return false;
      }
      return restoreForCurrentDocument(key);
    }

    function captureSplitViewSnapshot() {
      captureCurrentScrolls();
      return {
        mode,
        ratioY,
        ratioX,
        activePane,
        panes: panes.map((p) => ({ ...p })),
      };
    }

    function getActivePaneElement() {
      return paneEl(mode === "none" ? 0 : activePane);
    }

    function bindPaneEvents() {
      const rowPartner = { 0: 1, 1: 0, 2: 3, 3: 2 };
      const colPartner = { 0: 2, 2: 0, 1: 3, 3: 1 };

      for (let i = 0; i < 4; i += 1) {
        const el = paneEl(i);
        if (!el) continue;
        el.addEventListener("pointerdown", () => {
          if (mode !== "none") setActivePane(i, { persist: true });
        });
        el.addEventListener("mousedown", () => {
          if (mode !== "none") setActivePane(i, { persist: true });
        });
        el.addEventListener("focusin", () => {
          if (mode !== "none") setActivePane(i, { persist: false });
        });
        el.addEventListener("scroll", () => {
          const sTop = clampInt(el.scrollTop, 0, MAX_SCROLL_CAP, 0);
          const sLeft = clampInt(el.scrollLeft, 0, MAX_SCROLL_CAP, 0);
          panes[i].scrollTop = sTop;
          panes[i].scrollLeft = sLeft;
          if (syncingScroll || mode !== "spreadsheet") {
            if (mode !== "none") scheduleScrollSave();
            return;
          }
          syncingScroll = true;
          try {
            const rp = rowPartner[i];
            const rpEl = paneEl(rp);
            if (rpEl && rpEl.scrollTop !== sTop) {
              rpEl.scrollTop = sTop;
              panes[rp].scrollTop = sTop;
            }
            const cp = colPartner[i];
            const cpEl = paneEl(cp);
            if (cpEl && cpEl.scrollLeft !== sLeft) {
              cpEl.scrollLeft = sLeft;
              panes[cp].scrollLeft = sLeft;
            }
          } finally {
            syncingScroll = false;
          }
          scheduleScrollSave();
        });
      }
    }

    function bindDividerDrag(el, axis) {
      if (!el) return;
      let dragging = false;
      let hostRect = null;
      let lastRawY = DEFAULT_RATIO;
      let lastRawX = DEFAULT_RATIO;

      const screenBox = (node) => host.__CONSORSOFFICE_ZOOM__?.screenRect?.(node) ?? node?.getBoundingClientRect?.();

      const onMove = (ev) => {
        if (!dragging || !hostRect) return;
        if ((axis === "y" || axis === "xy") && hostRect.height > 0) {
          const pctY = ((Number(ev.clientY) - hostRect.top) / hostRect.height) * 100;
          if (Number.isFinite(pctY)) {
            lastRawY = pctY;
            setRatioY(pctY);
          }
        }
        if ((axis === "x" || axis === "xy") && hostRect.width > 0) {
          const pctX = ((Number(ev.clientX) - hostRect.left) / hostRect.width) * 100;
          if (Number.isFinite(pctX)) {
            lastRawX = pctX;
            setRatioX(pctX);
          }
        }
      };

      const endDrag = () => {
        if (!dragging) return;
        dragging = false;
        delete el.dataset.dragging;
        doc.removeEventListener?.("pointermove", onMove, true);
        doc.removeEventListener?.("pointerup", endDrag, true);
        doc.removeEventListener?.("pointercancel", endDrag, true);
        doc.removeEventListener?.("mousemove", onMove, true);
        doc.removeEventListener?.("mouseup", endDrag, true);
        env.removeEventListener?.("pointerup", endDrag, true);
        env.removeEventListener?.("mouseup", endDrag, true);

        const dismissY = (axis === "y" || axis === "xy") && (lastRawY <= DISMISS_LOW || lastRawY >= DISMISS_HIGH);
        const dismissX = (axis === "x" || axis === "xy") && (lastRawX <= DISMISS_LOW || lastRawX >= DISMISS_HIGH);
        if (dismissY) {
          removeSplit();
          return;
        }
        if (dismissX && mode === "spreadsheet") {
          setMode("split");
          return;
        }
        saveForCurrentDocument();
      };

      const startDrag = (ev) => {
        if (mode === "none" || dragging) return;
        if (typeof ev.button === "number" && ev.button !== 0) return;
        const box = screenBox(hostEl());
        if (!box || box.height <= 0 || box.width <= 0) return;
        hostRect = { left: Number(box.left), top: Number(box.top), width: Number(box.width), height: Number(box.height) };
        lastRawY = ratioY;
        lastRawX = ratioX;
        dragging = true;
        el.dataset.dragging = "true";
        ev.preventDefault?.();
        try {
          if (typeof ev.pointerId === "number") el.setPointerCapture?.(ev.pointerId);
        } catch {
          // Synthetic event without active pointer.
        }
        doc.addEventListener?.("pointermove", onMove, true);
        doc.addEventListener?.("pointerup", endDrag, true);
        doc.addEventListener?.("pointercancel", endDrag, true);
        doc.addEventListener?.("mousemove", onMove, true);
        doc.addEventListener?.("mouseup", endDrag, true);
        env.addEventListener?.("pointerup", endDrag, true);
        env.addEventListener?.("mouseup", endDrag, true);
      };

      el.addEventListener("pointerdown", startDrag);
      el.addEventListener("mousedown", startDrag);
      el.addEventListener("dblclick", (ev) => {
        if (mode === "none") return;
        ev.preventDefault?.();
        if (axis === "x" && mode === "spreadsheet") setMode("split");
        else removeSplit();
      });
      el.addEventListener("keydown", (ev) => {
        if (mode === "none") return;
        const k = ev.key;
        if ((axis === "y" || axis === "xy") && k === "ArrowUp") { ev.preventDefault?.(); setRatioY(ratioY - KEY_STEP, { persist: true }); }
        else if ((axis === "y" || axis === "xy") && k === "ArrowDown") { ev.preventDefault?.(); setRatioY(ratioY + KEY_STEP, { persist: true }); }
        else if ((axis === "x" || axis === "xy") && k === "ArrowLeft") { ev.preventDefault?.(); setRatioX(ratioX - KEY_STEP, { persist: true }); }
        else if ((axis === "x" || axis === "xy") && k === "ArrowRight") { ev.preventDefault?.(); setRatioX(ratioX + KEY_STEP, { persist: true }); }
        else if (k === "Home" || k === "End") {
          ev.preventDefault?.();
          if (axis === "y" || axis === "xy") setRatioY(DEFAULT_RATIO);
          if (axis === "x" || axis === "xy") setRatioX(DEFAULT_RATIO);
          saveForCurrentDocument();
        } else if (k === "Enter" || k === "Delete" || k === "Backspace" || k === "Escape") {
          ev.preventDefault?.();
          removeSplit();
        }
      });
    }

    function bindTopSplitHandle() {
      const handle = topHandleEl();
      if (!handle) return;
      handle.addEventListener("click", () => {
        if (mode === "none" && isPdfActive()) setMode("split");
      });
      handle.addEventListener("pointerdown", (ev) => {
        if (mode !== "none" || !isPdfActive()) return;
        if (typeof ev.button === "number" && ev.button !== 0) return;
        const startY = Number(ev.clientY);
        const onMove = (moveEv) => {
          if (Number(moveEv.clientY) - startY >= 12) {
            cleanup();
            setMode("split");
          }
        };
        const cleanup = () => {
          doc.removeEventListener?.("pointermove", onMove, true);
          doc.removeEventListener?.("pointerup", cleanup, true);
          doc.removeEventListener?.("pointercancel", cleanup, true);
        };
        doc.addEventListener?.("pointermove", onMove, true);
        doc.addEventListener?.("pointerup", cleanup, true);
        doc.addEventListener?.("pointercancel", cleanup, true);
      });
    }

    function bindShortcutsAndLifecycle() {
      doc?.addEventListener?.("keydown", (ev) => {
        if (ev.isComposing || !isPdfActive()) return;
        const key = String(ev.key || "").toLowerCase();
        if (ev.ctrlKey && ev.altKey && !ev.metaKey && !ev.shiftKey && key === "s") {
          ev.preventDefault?.();
          toggleSplit();
          return;
        }
        if (mode === "none") return;
        if (ev.altKey && ev.shiftKey && !ev.ctrlKey && !ev.metaKey && key === "c") {
          ev.preventDefault?.();
          removeSplit();
          return;
        }
        if (!ev.ctrlKey && !ev.altKey && !ev.metaKey && !ev.shiftKey && ev.key === "F6") {
          ev.preventDefault?.();
          const order = mode === "spreadsheet" ? [0, 1, 3, 2] : [0, 1];
          const pos = order.indexOf(activePane);
          const next = order[(pos + 1) % order.length];
          setActivePane(next, { focus: true, persist: true });
        }
      });
      const flush = () => {
        if (mode !== "none") saveForCurrentDocument();
      };
      env.addEventListener?.("pagehide", flush);
      doc?.addEventListener?.("visibilitychange", () => {
        if (doc.visibilityState === "hidden") flush();
      });
    }

    bindPaneEvents();
    bindDividerDrag(dividerHEl(), "y");
    bindDividerDrag(dividerVEl(), "x");
    bindDividerDrag(dividerCrossEl(), "xy");
    bindTopSplitHandle();
    bindShortcutsAndLifecycle();
    syncControls();

    return {
      mode: () => mode,
      isActive: () => mode !== "none",
      setMode,
      toggleSplit,
      toggleSpreadsheetSplit,
      removeSplit,
      ratioY: () => ratioY,
      ratioX: () => ratioX,
      setRatioY,
      setRatioX,
      activePane: () => activePane,
      setActivePane,
      getActivePaneElement,
      getActivePaneZoom: () => panes[mode === "none" ? 0 : activePane].zoom,
      getActivePanePage: () => panes[mode === "none" ? 0 : activePane].page,
      getPaneState: (idx) => ({ ...(panes[clampInt(idx, 0, 3, 0)] || defaultPaneState()) }),
      setActivePanePage,
      stepPage,
      applyZoom,
      syncMirrors,
      syncControls,
      syncPageIndicatorAndNavButtons,
      onDocumentLoaded,
      saveForCurrentDocument,
      restoreForCurrentDocument,
      readPersistedStore,
      captureSplitViewSnapshot,
    };
  }

  host.__CONSORSOFFICE_CREATE_PDF_WINDOW_SPLIT__ = createPdfWindowSplit;
  host.__CONSORSOFFICE_PDF_SPLIT_STORAGE_KEY__ = STORAGE_KEY;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
