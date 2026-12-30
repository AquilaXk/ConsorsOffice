(function (host) {
  "use strict";

  // SHEET 창 나누기(분할) 컨트롤러 (PD-1142):
  // - 2분할(가로/세로)·4분할(사분면) 독립 스크롤·선택·활성 창·셀 편집·드래그/더블클릭/단축키(F6) 제어
  // - 틀 고정(sheet-freeze)과 시트별 상호 배타 적용
  // - 문서·시트별 분할 상태 localStorage 영속화 (64문서 LRU, 엄격 검증)
  // - 기존 view-split 비교 분할 및 PD-1135 새 창 공유 버퍼와 공존

  const STORAGE_KEY = "consorsoffice.sheet-split-view.v1";
  const MAX_PERSISTED_DOCS = 64;
  const MAX_PERSISTED_SHEETS = 64;
  const MAX_STORAGE_BYTES = 65536;
  const DEFAULT_RATIO = 50;
  const MIN_RATIO = 12;
  const MAX_RATIO = 88;
  const DISMISS_LOW = 6;
  const DISMISS_HIGH = 94;
  const KEY_STEP = 5;
  const OVERSCAN_ROWS = 4;
  const OVERSCAN_COLS = 2;
  const FALLBACK_ROWS = 20;
  const FALLBACK_COLS = 10;
  const VALID_MODES = new Set(["horizontal", "vertical", "quad"]);
  const VALID_PANES = new Set(["topLeft", "topRight", "bottomLeft", "bottomRight"]);
  const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

  const PANE_META = Object.freeze({
    topRight: Object.freeze({ id: "sheet-split-pane-tr", showColHead: true, showRowHead: false, label: "오른쪽 위 분할 창" }),
    bottomLeft: Object.freeze({ id: "sheet-split-pane-bl", showColHead: false, showRowHead: true, label: "왼쪽 아래 분할 창" }),
    bottomRight: Object.freeze({ id: "sheet-split-pane-br", showColHead: false, showRowHead: false, label: "오른쪽 아래 분할 창" }),
  });

  const clamp = (value, lo, hi) => Math.max(lo, Math.min(hi, value));
  const round2 = (value) => Math.round(value * 100) / 100;

  function isSafeKey(key) {
    return typeof key === "string" && key.length > 0 && key.length <= 512 && !FORBIDDEN_KEYS.has(key);
  }

  function validCoord(pair, maxRows, maxCols) {
    if (!Array.isArray(pair) || pair.length !== 2) return null;
    const r = Number(pair[0]);
    const c = Number(pair[1]);
    if (!Number.isInteger(r) || !Number.isInteger(c)) return null;
    if (r < 1 || r > maxRows || c < 1 || c > maxCols) return null;
    return [r, c];
  }

  function nonNegFinite(value) {
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? Math.min(1e8, Math.round(n)) : 0;
  }

  function visiblePanesForMode(mode) {
    if (mode === "horizontal") return ["topLeft", "bottomLeft"];
    if (mode === "vertical") return ["topLeft", "topRight"];
    if (mode === "quad") return ["topLeft", "topRight", "bottomRight", "bottomLeft"];
    return ["topLeft"];
  }

  function defaultPaneForMode(mode) {
    if (mode === "horizontal") return "bottomLeft";
    if (mode === "vertical") return "topRight";
    if (mode === "quad") return "bottomRight";
    return "topLeft";
  }

  function sanitizeSheetSplit(raw, maxRows, maxCols) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const mode = VALID_MODES.has(raw.mode) ? raw.mode : null;
    if (!mode) return null;
    const xRaw = Number(raw.xRatio);
    const yRaw = Number(raw.yRatio);
    const xRatio = Number.isFinite(xRaw) ? clamp(round2(xRaw), MIN_RATIO, MAX_RATIO) : DEFAULT_RATIO;
    const yRatio = Number.isFinite(yRaw) ? clamp(round2(yRaw), MIN_RATIO, MAX_RATIO) : DEFAULT_RATIO;
    const allowedPanes = visiblePanesForMode(mode);
    const activePane = VALID_PANES.has(raw.activePane) && allowedPanes.includes(raw.activePane)
      ? raw.activePane
      : defaultPaneForMode(mode);
    const scrollSrc = raw.scroll && typeof raw.scroll === "object" ? raw.scroll : {};
    const scroll = {
      topY: nonNegFinite(scrollSrc.topY),
      bottomY: nonNegFinite(scrollSrc.bottomY),
      leftX: nonNegFinite(scrollSrc.leftX),
      rightX: nonNegFinite(scrollSrc.rightX),
    };
    const panes = Object.create(null);
    const panesSrc = raw.panes && typeof raw.panes === "object" ? raw.panes : {};
    for (const pid of allowedPanes) {
      const pair = validCoord(panesSrc[pid], maxRows, maxCols);
      if (pair) panes[pid] = { ar: pair[0], ac: pair[1], cr: pair[0], cc: pair[1] };
    }
    return { mode, xRatio, yRatio, activePane, scroll, panes };
  }

  function createSheetWindowSplit(deps) {
    const doc = deps.document || host.document;
    const getActiveModule = deps.getActiveModule || (() => "SHEET");
    const getActiveSheetName = deps.getActiveSheetName || (() => "Sheet1");
    const getSheetController = deps.getSheetController || (() => null);
    const getWindowBridge = deps.getWindowBridge || (() => null);
    const setStatusFeedback = deps.setStatusFeedback || (() => {});

    const bySheet = Object.create(null);
    let currentState = null; // active sheet's live split object or null
    let syncingScroll = false;
    let drag = null;
    let cellDrag = null;
    let inlineEdit = null;
    let persistTimer = null;
    let installed = false;
    let restoredDocKey = "";
    const paneViews = Object.create(null);
    const paneDom = Object.create(null);

    const storage = () => {
      try {
        return host.localStorage || null;
      } catch {
        return null;
      }
    };

    const ctrl = () => getSheetController();
    const grid = () => ctrl()?.getGrid?.() || null;
    const input = () => ctrl()?.getInput?.() || null;
    const layoutApi = () => host.__CONSORSOFFICE_SHEET_LAYOUT__ || null;
    const lookApi = () => host.__CONSORSOFFICE_SHEET_LOOK__ || null;
    const rulesApi = () => host.__CONSORSOFFICE_SHEET_RULES__ || null;
    const tableStyleApi = () => host.__CONSORSOFFICE_SHEET_TABLE_STYLE__ || null;
    const sparkApi = () => host.__CONSORSOFFICE_SHEET_SPARK__ || null;
    const linkApi = () => host.__CONSORSOFFICE_SHEET_LINK__ || null;
    const protectApi = () => host.__CONSORSOFFICE_SHEET_PROTECT__ || null;
    const cellTypeApi = () => host.__CONSORSOFFICE_SHEET_CELL_TYPE__ || null;

    const frameEl = () => doc.getElementById("sheet-frame");
    const topLeftEl = () => doc.getElementById("sheet-viewport");
    const paneEl = (pid) => (pid === "topLeft" ? topLeftEl() : doc.getElementById(PANE_META[pid]?.id || ""));
    const barHEl = () => doc.getElementById("sheet-split-bar-h");
    const barVEl = () => doc.getElementById("sheet-split-bar-v");
    const barCenterEl = () => doc.getElementById("sheet-split-bar-center");

    function limits() {
      const g = grid();
      return [g?.MAX_ROWS || 1048576, g?.MAX_COLS || 16384];
    }

    function currentDocKey() {
      const wb = getWindowBridge();
      const rawPath = typeof wb?.getDocumentPath === "function" ? wb.getDocumentPath("SHEET") : "";
      const rawName = typeof wb?.getDocumentName === "function" ? wb.getDocumentName("SHEET") : "";
      const key = String(rawPath || rawName || "untitled:sheet").trim().slice(0, 512);
      return isSafeKey(key) ? key : "untitled:sheet";
    }

    function readStore() {
      const st = storage();
      if (!st) return { version: 1, docs: Object.create(null) };
      let raw = "";
      try {
        raw = st.getItem(STORAGE_KEY) || "";
      } catch {
        return { version: 1, docs: Object.create(null) };
      }
      if (!raw || raw.length > MAX_STORAGE_BYTES) return { version: 1, docs: Object.create(null) };
      let parsed = null;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return { version: 1, docs: Object.create(null) };
      }
      if (!parsed || typeof parsed !== "object" || parsed.version !== 1 || !parsed.docs || typeof parsed.docs !== "object" || Array.isArray(parsed.docs)) {
        return { version: 1, docs: Object.create(null) };
      }
      const [maxRows, maxCols] = limits();
      const docs = Object.create(null);
      const entries = Object.keys(parsed.docs)
        .filter(isSafeKey)
        .map((k) => ({ key: k, entry: parsed.docs[k] }))
        .filter(({ entry }) => entry && typeof entry === "object" && !Array.isArray(entry));
      entries.sort((a, b) => (Number(b.entry.updatedAt) || 0) - (Number(a.entry.updatedAt) || 0));
      for (const { key, entry } of entries.slice(0, MAX_PERSISTED_DOCS)) {
        const sheetsOut = Object.create(null);
        const srcSheets = entry.sheets && typeof entry.sheets === "object" && !Array.isArray(entry.sheets) ? entry.sheets : {};
        let count = 0;
        for (const sName of Object.keys(srcSheets)) {
          if (!isSafeKey(sName) || count >= MAX_PERSISTED_SHEETS) continue;
          const clean = sanitizeSheetSplit(srcSheets[sName], maxRows, maxCols);
          if (clean) {
            sheetsOut[sName] = clean;
            count += 1;
          }
        }
        if (count > 0) {
          docs[key] = {
            updatedAt: Number.isFinite(Number(entry.updatedAt)) ? Number(entry.updatedAt) : 0,
            sheets: sheetsOut,
          };
        }
      }
      return { version: 1, docs };
    }

    function serializeState(state) {
      if (!state || !VALID_MODES.has(state.mode)) return null;
      const panes = {};
      for (const pid of visiblePanesForMode(state.mode)) {
        const s = state.panes?.[pid];
        if (s && Number.isInteger(s.ar) && Number.isInteger(s.ac)) {
          panes[pid] = [s.ar, s.ac];
        }
      }
      return {
        mode: state.mode,
        xRatio: round2(clamp(state.xRatio, MIN_RATIO, MAX_RATIO)),
        yRatio: round2(clamp(state.yRatio, MIN_RATIO, MAX_RATIO)),
        activePane: state.activePane,
        scroll: {
          topY: nonNegFinite(state.scroll?.topY),
          bottomY: nonNegFinite(state.scroll?.bottomY),
          leftX: nonNegFinite(state.scroll?.leftX),
          rightX: nonNegFinite(state.scroll?.rightX),
        },
        panes,
      };
    }

    function persistNow() {
      if (persistTimer !== null && typeof host.clearTimeout === "function") {
        host.clearTimeout(persistTimer);
        persistTimer = null;
      }
      const st = storage();
      if (!st) return;
      const docKey = currentDocKey();
      const store = readStore();
      const sheetsOut = Object.create(null);
      let count = 0;
      for (const sName of Object.keys(bySheet)) {
        if (!isSafeKey(sName) || count >= MAX_PERSISTED_SHEETS) continue;
        const ser = serializeState(bySheet[sName]);
        if (ser) {
          sheetsOut[sName] = ser;
          count += 1;
        }
      }
      if (count > 0) {
        store.docs[docKey] = { updatedAt: Date.now(), sheets: sheetsOut };
      } else {
        delete store.docs[docKey];
      }
      const keys = Object.keys(store.docs);
      if (keys.length > MAX_PERSISTED_DOCS) {
        keys.sort((a, b) => (Number(store.docs[b]?.updatedAt) || 0) - (Number(store.docs[a]?.updatedAt) || 0));
        for (const drop of keys.slice(MAX_PERSISTED_DOCS)) delete store.docs[drop];
      }
      let json = JSON.stringify(store);
      if (json.length > MAX_STORAGE_BYTES) {
        const shrinkKeys = Object.keys(store.docs).filter((k) => k !== docKey);
        shrinkKeys.sort((a, b) => (Number(store.docs[a]?.updatedAt) || 0) - (Number(store.docs[b]?.updatedAt) || 0));
        for (const drop of shrinkKeys) {
          delete store.docs[drop];
          json = JSON.stringify(store);
          if (json.length <= MAX_STORAGE_BYTES) break;
        }
      }
      if (json.length > MAX_STORAGE_BYTES) return;
      try {
        st.setItem(STORAGE_KEY, json);
      } catch {
        // Storage unavailable or quota exceeded: keep in-memory state.
      }
    }

    function schedulePersist() {
      if (typeof host.setTimeout !== "function") {
        persistNow();
        return;
      }
      if (persistTimer !== null) host.clearTimeout(persistTimer);
      persistTimer = host.setTimeout(() => {
        persistTimer = null;
        persistNow();
      }, 150);
    }

    function syncControls() {
      const open = Boolean(currentState && getActiveModule() === "SHEET");
      const checked = open ? "true" : "false";
      for (const item of doc.querySelectorAll?.('.md-item[data-studio-menu-cmd="view-sheet-split"]') || []) {
        item.setAttribute("aria-checked", checked);
      }
      for (const btn of doc.querySelectorAll?.('#eo-ribbon-tab-body .eo-ribbon-btn[data-eo-ribbon-target*="view-sheet-split"]') || []) {
        btn.setAttribute("aria-pressed", checked);
      }
    }

    function applyFrameLayout() {
      const frame = frameEl();
      if (!frame) return;
      const open = Boolean(currentState && getActiveModule() === "SHEET");
      const barH = barHEl();
      const barV = barVEl();
      const barC = barCenterEl();
      const tr = paneEl("topRight");
      const bl = paneEl("bottomLeft");
      const br = paneEl("bottomRight");
      if (!open) {
        delete frame.dataset.sheetSplit;
        delete frame.dataset.sheetSplitMode;
        delete frame.dataset.sheetSplitActive;
        frame.style.removeProperty("--sheet-split-x");
        frame.style.removeProperty("--sheet-split-x-rest");
        frame.style.removeProperty("--sheet-split-y");
        frame.style.removeProperty("--sheet-split-y-rest");
        if (tr) tr.hidden = true;
        if (bl) bl.hidden = true;
        if (br) br.hidden = true;
        if (barH) barH.hidden = true;
        if (barV) barV.hidden = true;
        if (barC) barC.hidden = true;
        syncControls();
        return;
      }
      const mode = currentState.mode;
      const hasH = mode === "horizontal" || mode === "quad";
      const hasV = mode === "vertical" || mode === "quad";
      const x = round2(clamp(currentState.xRatio, MIN_RATIO, MAX_RATIO));
      const y = round2(clamp(currentState.yRatio, MIN_RATIO, MAX_RATIO));
      frame.dataset.sheetSplit = "true";
      frame.dataset.sheetSplitMode = mode;
      frame.dataset.sheetSplitActive = currentState.activePane;
      frame.style.setProperty("--sheet-split-x", x + "fr");
      frame.style.setProperty("--sheet-split-x-rest", round2(100 - x) + "fr");
      frame.style.setProperty("--sheet-split-y", y + "fr");
      frame.style.setProperty("--sheet-split-y-rest", round2(100 - y) + "fr");
      if (tr) tr.hidden = !hasV;
      if (bl) bl.hidden = !hasH;
      if (br) br.hidden = mode !== "quad";
      if (barH) {
        barH.hidden = !hasH;
        barH.setAttribute("aria-valuenow", String(Math.round(y)));
        barH.setAttribute("aria-valuemin", String(MIN_RATIO));
        barH.setAttribute("aria-valuemax", String(MAX_RATIO));
      }
      if (barV) {
        barV.hidden = !hasV;
        barV.setAttribute("aria-valuenow", String(Math.round(x)));
        barV.setAttribute("aria-valuemin", String(MIN_RATIO));
        barV.setAttribute("aria-valuemax", String(MAX_RATIO));
      }
      if (barC) barC.hidden = mode !== "quad";
      syncControls();
    }

    function ensurePaneTable(pid) {
      const container = paneEl(pid);
      if (!container) return null;
      if (paneDom[pid] && paneDom[pid].container === container && paneDom[pid].table.isConnected !== false) {
        return paneDom[pid];
      }
      const meta = PANE_META[pid];
      const table = doc.createElement("table");
      table.className = "sheet-table sheet-grid sheet-split-table";
      table.dataset.splitPaneTable = pid;
      table.setAttribute("aria-label", meta.label);
      let thead = null;
      let headRow = null;
      if (meta.showColHead) {
        thead = doc.createElement("thead");
        headRow = doc.createElement("tr");
        thead.appendChild(headRow);
        table.appendChild(thead);
      }
      const tbody = doc.createElement("tbody");
      table.appendChild(tbody);
      container.replaceChildren(table);
      const entry = { container, table, thead, headRow, tbody, meta };
      paneDom[pid] = entry;
      return entry;
    }

    function hasLayout(el) {
      return Boolean(el) && Number(el.clientHeight) > 0 && Number(el.clientWidth) > 0;
    }

    function computePaneView(pid, container, g) {
      const meta = PANE_META[pid];
      const [maxRows, maxCols] = limits();
      if (hasLayout(container)) {
        const headH = meta.showColHead ? g.HEAD_H : 0;
        const rowHeadW = meta.showRowHead ? g.ROW_HEAD_W : 0;
        const topY = Math.max(0, Number(container.scrollTop) || 0);
        const leftX = Math.max(0, Number(container.scrollLeft) || 0);
        const firstRow = Math.max(1, g.rowAtY(topY));
        const lastRow = Math.min(maxRows, g.rowAtY(topY + Math.max(0, container.clientHeight - headH)) + OVERSCAN_ROWS);
        const r0 = Math.max(1, firstRow - OVERSCAN_ROWS);
        const r1 = Math.max(r0, lastRow);
        const c0 = Math.max(1, g.colAtX(leftX) - OVERSCAN_COLS);
        const c1 = Math.min(maxCols, Math.max(c0, g.colAtX(leftX + Math.max(0, container.clientWidth - rowHeadW)) + OVERSCAN_COLS));
        return { layout: true, r0, r1, c0, c1 };
      }
      const scrollY = pid === "topRight" ? currentState.scroll.topY : currentState.scroll.bottomY;
      const scrollX = pid === "bottomLeft" ? currentState.scroll.leftX : currentState.scroll.rightX;
      const startRow = Math.max(1, g.rowAtY(scrollY));
      const startCol = Math.max(1, g.colAtX(scrollX));
      const paneSel = currentState.panes?.[pid];
      const r0 = Math.max(1, Math.min(startRow, paneSel ? paneSel.ar : startRow));
      const c0 = Math.max(1, Math.min(startCol, paneSel ? paneSel.ac : startCol));
      return {
        layout: false,
        r0,
        r1: Math.min(maxRows, r0 + FALLBACK_ROWS - 1),
        c0,
        c1: Math.min(maxCols, c0 + FALLBACK_COLS - 1),
      };
    }

    function paintSecondaryCell(td, r, c, g, sheetName, activeSelRange, isActivePane, editingRef) {
      const ref = g.refOf(r, c);
      const entry = ctrl()?.getEntry?.(ref);
      const value = entry?.value ?? "";
      const formula = entry?.formula || "";
      td.dataset.splitCell = ref;
      td._row = r;
      td._col = c;
      td._nf = entry?.style?.numFmt || "";
      if (formula) td.dataset.formula = formula;
      else delete td.dataset.formula;

      const isEditingThis = Boolean(editingRef && editingRef === ref);
      if (!isEditingThis) {
        td._ct = formula ? "" : (entry?.t || "");
        g.setDisplayValue(td, value);
      }
      if (entry?.spillOf) td.dataset.spillOf = entry.spillOf;
      else delete td.dataset.spillOf;
      linkApi()?.paint?.(td, entry?.link, entry);
      if (layoutApi()?.noteAtRef?.(sheetName, ref)) td.dataset.note = "true";
      else if (td.dataset.note !== undefined) delete td.dataset.note;

      const st = entry?.style;
      td.style.fontWeight = st?.fontWeight || "";
      td.style.fontStyle = st?.fontStyle || "";
      td.style.textDecoration = st?.textDecoration || "";
      td.style.fontSize = st?.fontSize || "";
      td.style.fontFamily = st?.fontFamily || "";
      if (st?.baseline) td.dataset.baseline = st.baseline;
      else if (td.dataset.baseline !== undefined) delete td.dataset.baseline;
      td.classList.toggle("eo-cell-shrink", Boolean(st?.shrinkToFit));
      td.classList.toggle("eo-cell-sub", st?.baseline === "sub");
      td.classList.toggle("eo-cell-sup", st?.baseline === "sup");
      td._st = st;

      const look = lookApi();
      const rules = rulesApi();
      const borderAt = (rr, cc) => (rr < 1 || cc < 1 ? undefined : rules?.withEdges?.(sheetName, rr, cc, ctrl()?.getEntry?.(g.refOf(rr, cc))?.style?.border));
      const m = layoutApi()?.mergeAt?.(sheetName, r, c) || null;
      look?.paintTd?.(td, st, r, c, borderAt, m && m.r1 === r && m.c1 === c ? m : null);
      tableStyleApi()?.paintTd?.(td, sheetName);
      rules?.paintTd?.(td, sheetName);
      sparkApi()?.paintTd?.(td, sheetName);

      const anchor = Boolean(m) && m.r1 === r && m.c1 === c;
      td.classList.toggle("merge-anchor", anchor);
      td.classList.toggle("merge-cover", Boolean(m) && !anchor);
      if (anchor) {
        td.style.setProperty("--mw", g.colLeft(m.c2 + 1) - g.colLeft(m.c1) + "px");
        td.style.setProperty("--mh", g.rowTop(m.r2 + 1) - g.rowTop(m.r1) + "px");
      } else if (td.style.getPropertyValue("--mw")) {
        td.style.removeProperty("--mw");
        td.style.removeProperty("--mh");
      }

      const inRange = Boolean(
        isActivePane &&
        activeSelRange &&
        r >= activeSelRange.r1 &&
        r <= activeSelRange.r2 &&
        c >= activeSelRange.c1 &&
        c <= activeSelRange.c2
      );
      const isAnchor = Boolean(
        isActivePane &&
        activeSelRange &&
        r === activeSelRange.ar &&
        c === activeSelRange.ac
      );
      td.classList.toggle("split-in-range", inRange);
      td.classList.toggle("split-selected-cell", isAnchor);
      if (isAnchor) td.setAttribute("tabindex", "0");
      else td.setAttribute("tabindex", "-1");
    }

    function activeSelectionRange() {
      const s = input()?.getSelection?.();
      if (!s) return null;
      return {
        ar: s.ar,
        ac: s.ac,
        r1: Math.min(s.ar, s.cr),
        r2: Math.max(s.ar, s.cr),
        c1: Math.min(s.ac, s.cc),
        c2: Math.max(s.ac, s.cc),
      };
    }

    function renderPane(pid, force = false) {
      if (!currentState || getActiveModule() !== "SHEET") return;
      const visible = visiblePanesForMode(currentState.mode);
      if (!visible.includes(pid) || pid === "topLeft") return;
      const g = grid();
      if (!g) return;
      const dom = ensurePaneTable(pid);
      if (!dom) return;

      const sheetName = getActiveSheetName();
      const next = computePaneView(pid, dom.container, g);
      const prev = paneViews[pid];
      if (!force && prev && prev.layout === next.layout && prev.r0 === next.r0 && prev.r1 === next.r1 && prev.c0 === next.c0 && prev.c1 === next.c1) {
        syncPaneSelectionVisuals(pid);
        return;
      }
      paneViews[pid] = next;

      const mainTable = doc.getElementById("sheet-grid");
      dom.table.dataset.headings = mainTable?.dataset?.headings || (g.headersAreShown?.() === false ? "off" : "on");
      dom.table.dataset.gridlines = mainTable?.dataset?.gridlines || "on";

      const isActivePane = currentState.activePane === pid;
      const selRange = activeSelectionRange();
      const colActive = (c) => Boolean(selRange && c >= selRange.c1 && c <= selRange.c2 && (currentState.activePane === "topRight" || currentState.activePane === "bottomRight"));
      const rowActive = (r) => Boolean(selRange && r >= selRange.r1 && r <= selRange.r2 && (currentState.activePane === "bottomLeft" || currentState.activePane === "bottomRight"));
      const r1c1 = host.__CONSORSOFFICE_OFFICE_OPTIONS__?.sheetR1C1?.() === true;
      const rowHeadW = dom.meta.showRowHead ? g.ROW_HEAD_W : 0;
      const [maxRows, maxCols] = limits();

      // Column headers (topRight only)
      if (dom.headRow) {
        const heads = [];
        const leftW = next.layout ? g.colLeft(next.c0) : 0;
        if (leftW > 0) {
          const sp = doc.createElement("th");
          sp.className = "sheet-spacer-head";
          sp.style.width = leftW + "px";
          heads.push(sp);
        }
        for (let c = next.c0; c <= next.c1; c += 1) {
          const th = doc.createElement("th");
          th.dataset.splitCol = g.colName(c);
          th.textContent = r1c1 ? String(c) : g.colName(c);
          th.style.width = g.colWidth(c) + "px";
          if (g.colHidden?.(c)) th.classList.add("sheet-hidden");
          if (colActive(c)) th.classList.add("split-active-axis");
          heads.push(th);
        }
        const rightW = next.layout ? Math.max(0, g.colLeft(maxCols + 1) - g.colLeft(next.c1 + 1)) : 0;
        if (rightW > 0) {
          const sp = doc.createElement("th");
          sp.className = "sheet-spacer-head";
          sp.style.width = rightW + "px";
          heads.push(sp);
        }
        dom.headRow.replaceChildren(...heads);
      }

      // Colgroup for panes without thead (bottomLeft, bottomRight) so column widths match pixel-for-pixel
      let colgroup = dom.table.querySelector("colgroup");
      if (!dom.meta.showColHead) {
        if (!colgroup) {
          colgroup = doc.createElement("colgroup");
          dom.table.insertBefore(colgroup, dom.tbody);
        }
        const cols = [];
        if (dom.meta.showRowHead) {
          const rhCol = doc.createElement("col");
          rhCol.style.width = rowHeadW + "px";
          cols.push(rhCol);
        }
        const leftW = next.layout ? g.colLeft(next.c0) : 0;
        if (leftW > 0) {
          const spCol = doc.createElement("col");
          spCol.style.width = leftW + "px";
          cols.push(spCol);
        }
        for (let c = next.c0; c <= next.c1; c += 1) {
          const colEl = doc.createElement("col");
          colEl.style.width = g.colWidth(c) + "px";
          cols.push(colEl);
        }
        const rightW = next.layout ? Math.max(0, g.colLeft(maxCols + 1) - g.colLeft(next.c1 + 1)) : 0;
        if (rightW > 0) {
          const spCol = doc.createElement("col");
          spCol.style.width = rightW + "px";
          cols.push(spCol);
        }
        colgroup.replaceChildren(...cols);
      } else if (colgroup) {
        colgroup.remove();
      }

      const editingRef = inlineEdit && inlineEdit.pane === pid ? inlineEdit.ref : null;
      const rowsFrag = doc.createDocumentFragment();
      if (next.layout && next.r0 > 1) {
        const topSp = doc.createElement("tr");
        topSp.className = "sheet-spacer sheet-spacer-top";
        const spTd = doc.createElement("td");
        spTd.className = "sheet-spacer-y";
        spTd.style.height = g.rowTop(next.r0) + "px";
        topSp.appendChild(spTd);
        rowsFrag.appendChild(topSp);
      }

      const hasLeftSpacer = next.layout && g.colLeft(next.c0) > 0;
      const hasRightSpacer = next.layout && next.c1 < maxCols;
      for (let r = next.r0; r <= next.r1; r += 1) {
        if (g.rowHidden?.(r)) continue;
        const tr = doc.createElement("tr");
        tr.dataset.splitRow = String(r);
        const h = g.rowHeight ? g.rowHeight(r) : g.ROW_H;
        if (h !== g.ROW_H) tr.style.height = h + "px";
        if (dom.meta.showRowHead) {
          const th = doc.createElement("th");
          th.dataset.splitRow = String(r);
          th.textContent = String(r);
          if (rowActive(r)) th.classList.add("split-active-axis");
          tr.appendChild(th);
        }
        if (hasLeftSpacer) {
          const sp = doc.createElement("td");
          sp.className = "sheet-spacer-x";
          tr.appendChild(sp);
        }
        for (let c = next.c0; c <= next.c1; c += 1) {
          const td = doc.createElement("td");
          if (g.colHidden?.(c)) td.classList.add("sheet-hidden");
          paintSecondaryCell(td, r, c, g, sheetName, selRange, isActivePane, editingRef);
          if (editingRef && td.dataset.splitCell === editingRef) {
            td.setAttribute("contenteditable", "true");
            td.classList.add("editing");
            td.textContent = inlineEdit.text;
            inlineEdit.td = td;
          }
          tr.appendChild(td);
        }
        if (hasRightSpacer) {
          const sp = doc.createElement("td");
          sp.className = "sheet-spacer-x";
          tr.appendChild(sp);
        }
        rowsFrag.appendChild(tr);
      }

      if (next.layout && next.r1 < maxRows) {
        const botSp = doc.createElement("tr");
        botSp.className = "sheet-spacer sheet-spacer-bottom";
        const spTd = doc.createElement("td");
        spTd.className = "sheet-spacer-y";
        const remaining = Math.max(0, g.rowTop(maxRows) + g.ROW_H - g.rowTop(next.r1 + 1));
        spTd.style.height = remaining + "px";
        botSp.appendChild(spTd);
        rowsFrag.appendChild(botSp);
      }

      dom.tbody.replaceChildren(rowsFrag);
      const innerW = next.layout ? g.colLeft(maxCols + 1) : (g.colLeft(next.c1 + 1) - g.colLeft(next.c0));
      dom.table.style.width = rowHeadW + innerW + "px";
    }

    function syncPaneSelectionVisuals(pid) {
      const dom = paneDom[pid];
      if (!dom || !currentState) return;
      const selRange = activeSelectionRange();
      const isActivePane = currentState.activePane === pid;
      const g = grid();
      if (!g) return;
      for (const td of dom.tbody.querySelectorAll("td[data-split-cell]")) {
        const r = td._row;
        const c = td._col;
        const inRange = Boolean(isActivePane && selRange && r >= selRange.r1 && r <= selRange.r2 && c >= selRange.c1 && c <= selRange.c2);
        const isAnchor = Boolean(isActivePane && selRange && r === selRange.ar && c === selRange.ac);
        td.classList.toggle("split-in-range", inRange);
        td.classList.toggle("split-selected-cell", isAnchor);
        td.setAttribute("tabindex", isAnchor ? "0" : "-1");
      }
      if (dom.headRow) {
        const highlightCol = currentState.activePane === "topRight" || currentState.activePane === "bottomRight";
        for (const th of dom.headRow.querySelectorAll("th[data-split-col]")) {
          const c = g.colIndex(th.dataset.splitCol);
          th.classList.toggle("split-active-axis", Boolean(highlightCol && selRange && c >= selRange.c1 && c <= selRange.c2));
        }
      }
      if (dom.meta.showRowHead) {
        const highlightRow = currentState.activePane === "bottomLeft" || currentState.activePane === "bottomRight";
        for (const th of dom.tbody.querySelectorAll("th[data-split-row]")) {
          const r = Number(th.dataset.splitRow) || 0;
          th.classList.toggle("split-active-axis", Boolean(highlightRow && selRange && r >= selRange.r1 && r <= selRange.r2));
        }
      }
    }

    function syncAllSecondaryPanes(force = false) {
      if (!currentState || getActiveModule() !== "SHEET") return;
      for (const pid of visiblePanesForMode(currentState.mode)) {
        if (pid !== "topLeft") renderPane(pid, force);
      }
    }

    function applyScrollOffsets() {
      if (!currentState) return;
      syncingScroll = true;
      try {
        const s = currentState.scroll;
        const tl = topLeftEl();
        const tr = paneEl("topRight");
        const bl = paneEl("bottomLeft");
        const br = paneEl("bottomRight");
        if (tl) {
          tl.scrollTop = s.topY;
          tl.scrollLeft = s.leftX;
        }
        if (tr && !tr.hidden) {
          tr.scrollTop = s.topY;
          tr.scrollLeft = s.rightX;
        }
        if (bl && !bl.hidden) {
          bl.scrollTop = s.bottomY;
          bl.scrollLeft = s.leftX;
        }
        if (br && !br.hidden) {
          br.scrollTop = s.bottomY;
          br.scrollLeft = s.rightX;
        }
      } finally {
        syncingScroll = false;
      }
    }

    function onPaneScroll(sourcePid) {
      if (syncingScroll || !currentState || getActiveModule() !== "SHEET") return;
      const el = paneEl(sourcePid);
      if (!el) return;
      const top = Math.max(0, Number(el.scrollTop) || 0);
      const left = Math.max(0, Number(el.scrollLeft) || 0);
      syncingScroll = true;
      try {
        const tl = topLeftEl();
        const tr = paneEl("topRight");
        const bl = paneEl("bottomLeft");
        const br = paneEl("bottomRight");
        if (sourcePid === "topLeft") {
          currentState.scroll.topY = top;
          currentState.scroll.leftX = left;
          if (tr && !tr.hidden && tr.scrollTop !== top) tr.scrollTop = top;
          if (bl && !bl.hidden && bl.scrollLeft !== left) bl.scrollLeft = left;
        } else if (sourcePid === "topRight") {
          currentState.scroll.topY = top;
          currentState.scroll.rightX = left;
          if (tl && tl.scrollTop !== top) {
            tl.scrollTop = top;
            grid()?.renderWindow?.(false);
          }
          if (br && !br.hidden && br.scrollLeft !== left) br.scrollLeft = left;
        } else if (sourcePid === "bottomLeft") {
          currentState.scroll.bottomY = top;
          currentState.scroll.leftX = left;
          if (br && !br.hidden && br.scrollTop !== top) br.scrollTop = top;
          if (tl && tl.scrollLeft !== left) {
            tl.scrollLeft = left;
            grid()?.renderWindow?.(false);
          }
        } else if (sourcePid === "bottomRight") {
          currentState.scroll.bottomY = top;
          currentState.scroll.rightX = left;
          if (bl && !bl.hidden && bl.scrollTop !== top) bl.scrollTop = top;
          if (tr && !tr.hidden && tr.scrollLeft !== left) tr.scrollLeft = left;
        }
      } finally {
        syncingScroll = false;
      }
      syncAllSecondaryPanes(false);
      schedulePersist();
    }

    function ensureSecondaryPaneVisible(pid, row, col) {
      const container = paneEl(pid);
      const g = grid();
      if (!container || !g) return;
      const meta = PANE_META[pid];
      if (!hasLayout(container)) {
        const y = g.rowTop(row);
        const x = g.colLeft(col);
        const prevTop = currentState.scroll.topY;
        const prevBot = currentState.scroll.bottomY;
        const prevLeft = currentState.scroll.leftX;
        const prevRight = currentState.scroll.rightX;
        if (pid === "topRight") {
          if (y < currentState.scroll.topY) currentState.scroll.topY = y;
          if (x < currentState.scroll.rightX) currentState.scroll.rightX = x;
        } else if (pid === "bottomLeft") {
          if (y < currentState.scroll.bottomY) currentState.scroll.bottomY = y;
          if (x < currentState.scroll.leftX) currentState.scroll.leftX = x;
        } else if (pid === "bottomRight") {
          if (y < currentState.scroll.bottomY) currentState.scroll.bottomY = y;
          if (x < currentState.scroll.rightX) currentState.scroll.rightX = x;
        }
        if (
          prevTop !== currentState.scroll.topY ||
          prevBot !== currentState.scroll.bottomY ||
          prevLeft !== currentState.scroll.leftX ||
          prevRight !== currentState.scroll.rightX
        ) {
          renderPane(pid, true);
        }
        return;
      }
      const headH = meta.showColHead ? g.HEAD_H : 0;
      const rowHeadW = meta.showRowHead ? g.ROW_HEAD_W : 0;
      const viewH = Math.max(22, container.clientHeight - headH);
      const viewW = Math.max(40, container.clientWidth - rowHeadW);
      const top = g.rowTop(row);
      const bottom = top + (g.rowHeight ? g.rowHeight(row) : g.ROW_H);
      let nextTop = container.scrollTop;
      if (top < nextTop) nextTop = top;
      else if (bottom > nextTop + viewH) nextTop = bottom - viewH;
      const left = g.colLeft(col);
      const right = left + g.colWidth(col);
      let nextLeft = container.scrollLeft;
      if (left < nextLeft) nextLeft = left;
      else if (right > nextLeft + viewW) nextLeft = right - viewW;
      if (nextTop !== container.scrollTop || nextLeft !== container.scrollLeft) {
        container.scrollTop = Math.max(0, nextTop);
        container.scrollLeft = Math.max(0, nextLeft);
        onPaneScroll(pid);
      }
    }

    function commitInlineEdit(options = {}) {
      if (!inlineEdit) return Promise.resolve(false);
      const ed = inlineEdit;
      inlineEdit = null;
      const rawText = String(ed.td?.textContent ?? ed.text ?? "");
      if (ed.td) {
        ed.td.removeAttribute("contenteditable");
        ed.td.classList.remove("editing");
      }
      if (options.cancel) {
        renderPane(ed.pane, true);
        input()?.restoreFormulaBar?.();
        return Promise.resolve(false);
      }
      if (rawText === ed.initialRaw) {
        renderPane(ed.pane, true);
        return Promise.resolve(false);
      }
      const g = grid();
      const parsedRef = g?.parseRef?.(ed.ref);
      const sheetName = getActiveSheetName();
      const entry = ctrl()?.getEntry?.(ed.ref);
      if (entry?.spillOf) {
        setStatusFeedback("배열 수식 결과 셀은 바꿀 수 없습니다.");
        renderPane(ed.pane, true);
        return Promise.resolve(false);
      }
      if (parsedRef && protectApi()?.isOn?.(sheetName) && !protectApi().cellEditable(sheetName, parsedRef.row, parsedRef.col, entry?.style)) {
        protectApi().alertBlocked?.();
        renderPane(ed.pane, true);
        return Promise.resolve(false);
      }
      const ct = cellTypeApi();
      const parsed = ct ? ct.parseTypedInput(rawText, entry?.style?.numFmt || "") : { value: rawText, formula: "" };
      const editItem = { ref: ed.ref, value: parsed.value ?? "", formula: parsed.formula ?? "" };
      if (parsed.t) editItem.t = parsed.t;
      const p = ctrl()?.applyCellEdits?.([editItem], "셀 편집");
      return Promise.resolve(p).then((ok) => {
        syncAllSecondaryPanes(true);
        return Boolean(ok);
      });
    }

    function startInlineEdit(pid, td, seedText = null) {
      if (!td || !td.dataset?.splitCell) return false;
      const ref = td.dataset.splitCell;
      const sheetName = getActiveSheetName();
      const entry = ctrl()?.getEntry?.(ref);
      if (entry?.spillOf) {
        setStatusFeedback("배열 수식 결과 셀은 바꿀 수 없습니다.");
        return false;
      }
      if (protectApi()?.isOn?.(sheetName) && !protectApi().cellEditable(sheetName, td._row, td._col, entry?.style)) {
        protectApi().alertBlocked?.();
        return false;
      }
      const initialRaw = entry?.formula || String(entry?.value ?? "");
      const text = seedText !== null ? seedText : initialRaw;
      inlineEdit = { pane: pid, ref, td, initialRaw, text };
      td.setAttribute("contenteditable", "true");
      td.classList.add("editing");
      td.textContent = text;
      td.focus?.({ preventScroll: true });
      const selObj = doc.defaultView?.getSelection?.() || host.getSelection?.();
      if (selObj && td.firstChild && typeof doc.createRange === "function") {
        const range = doc.createRange();
        range.selectNodeContents(td);
        range.collapse(false);
        selObj.removeAllRanges();
        selObj.addRange(range);
      }
      const bar = doc.getElementById("formula-input");
      if (bar) bar.value = text;
      return true;
    }

    function selectInSecondaryPane(pid, row, col, extend = false, options = {}) {
      if (!currentState || pid === "topLeft") return;
      const g = grid();
      if (!g) return;
      const r = clamp(row, 1, g.MAX_ROWS);
      const c = clamp(col, 1, g.MAX_COLS);
      if (inlineEdit && (inlineEdit.pane !== pid || inlineEdit.ref !== g.refOf(r, c))) {
        void commitInlineEdit();
      }
      currentState.activePane = pid;
      const prev = currentState.panes[pid] || { ar: r, ac: c, cr: r, cc: c };
      const nextSel = extend
        ? { ar: prev.ar, ac: prev.ac, cr: r, cc: c }
        : { ar: r, ac: c, cr: r, cc: c };
      currentState.panes[pid] = nextSel;
      const frame = frameEl();
      if (frame) frame.dataset.sheetSplitActive = pid;
      input()?.restoreSelection?.(nextSel);
      ensureSecondaryPaneVisible(pid, r, c);
      for (const p of visiblePanesForMode(currentState.mode)) {
        if (p !== "topLeft") syncPaneSelectionVisuals(p);
      }
      if (options.focus !== false) {
        const target = paneDom[pid]?.tbody?.querySelector?.(`td[data-split-cell="${g.refOf(nextSel.ar, nextSel.ac)}"]`);
        target?.focus?.({ preventScroll: true });
      }
      schedulePersist();
    }

    function setActivePane(pid, options = {}) {
      if (!currentState || !visiblePanesForMode(currentState.mode).includes(pid)) return false;
      if (inlineEdit && inlineEdit.pane !== pid) void commitInlineEdit();
      currentState.activePane = pid;
      const frame = frameEl();
      if (frame) frame.dataset.sheetSplitActive = pid;
      if (pid === "topLeft") {
        const saved = currentState.panes.topLeft;
        if (saved && options.restoreSaved !== false) {
          input()?.restoreSelection?.(saved);
        }
        if (options.focus !== false) input()?.focusAnchor?.();
        for (const p of visiblePanesForMode(currentState.mode)) {
          if (p !== "topLeft") syncPaneSelectionVisuals(p);
        }
      } else {
        const saved = currentState.panes[pid] || input()?.getSelection?.() || { ar: 1, ac: 1, cr: 1, cc: 1 };
        selectInSecondaryPane(pid, saved.ar, saved.ac, false, { focus: options.focus !== false });
      }
      schedulePersist();
      return true;
    }

    function cyclePane(dir = 1) {
      if (!currentState || getActiveModule() !== "SHEET") return false;
      const order = visiblePanesForMode(currentState.mode);
      if (order.length < 2) return false;
      const curIdx = Math.max(0, order.indexOf(currentState.activePane));
      const nextIdx = (curIdx + (dir < 0 ? -1 : 1) + order.length) % order.length;
      return setActivePane(order[nextIdx], { focus: true, restoreSaved: true });
    }

    function dismissAxis(axis) {
      if (!currentState) return false;
      const mode = currentState.mode;
      if (axis === "both" || (axis === "h" && mode === "horizontal") || (axis === "v" && mode === "vertical")) {
        return close();
      }
      if (mode === "quad") {
        currentState.mode = axis === "h" ? "vertical" : "horizontal";
        const allowed = visiblePanesForMode(currentState.mode);
        if (!allowed.includes(currentState.activePane)) {
          currentState.activePane = defaultPaneForMode(currentState.mode);
        }
        applyFrameLayout();
        applyScrollOffsets();
        syncAllSecondaryPanes(true);
        persistNow();
        setStatusFeedback(axis === "h" ? "가로 분할 해제됨" : "세로 분할 해제됨");
        return true;
      }
      return false;
    }

    function computeInitialSplit() {
      const g = grid();
      const s = input()?.getSelection?.() || { ar: 1, ac: 1, cr: 1, cc: 1 };
      const tl = topLeftEl();
      const frame = frameEl();
      const r = Math.max(1, s.ar || 1);
      const c = Math.max(1, s.ac || 1);
      const topY = Math.max(0, Number(tl?.scrollTop) || 0);
      const leftX = Math.max(0, Number(tl?.scrollLeft) || 0);
      const frameW = Math.max(0, Number(frame?.clientWidth || tl?.clientWidth) || 0);
      const frameH = Math.max(0, Number(frame?.clientHeight || tl?.clientHeight) || 0);

      let mode = "quad";
      if (r > 1 && c === 1) mode = "horizontal";
      else if (r === 1 && c > 1) mode = "vertical";
      else mode = "quad";

      let xRatio = DEFAULT_RATIO;
      let yRatio = DEFAULT_RATIO;
      let bottomY = topY;
      let rightX = leftX;

      const DIVIDER_PX = 6;
      const availH = Math.max(120, frameH - DIVIDER_PX);
      const availW = Math.max(160, frameW - DIVIDER_PX);
      if (g) {
        if (r === 1 && c === 1) {
          // Selecting A1 splits at the midpoint of the visible grid (matching the reference app).
          const midY = frameH > 0 ? topY + Math.floor((availH - g.HEAD_H) / 2) : g.rowTop(6);
          const midX = frameW > 0 ? leftX + Math.floor((availW - g.ROW_HEAD_W) / 2) : g.colLeft(4);
          const midRow = Math.max(2, g.rowAtY(midY));
          const midCol = Math.max(2, g.colAtX(midX));
          bottomY = Math.max(0, g.rowTop(midRow));
          rightX = Math.max(0, g.colLeft(midCol));
          if (frameH > 0) yRatio = clamp(round2(((g.HEAD_H + bottomY - topY + 2) / availH) * 100), MIN_RATIO, MAX_RATIO);
          if (frameW > 0) xRatio = clamp(round2(((g.ROW_HEAD_W + rightX - leftX + 2) / availW) * 100), MIN_RATIO, MAX_RATIO);
        } else {
          if (mode === "horizontal" || mode === "quad") {
            const splitRowY = g.rowTop(r);
            bottomY = Math.max(0, splitRowY);
            if (frameH > 0) {
              const px = g.HEAD_H + Math.max(0, splitRowY - topY) + 2;
              yRatio = clamp(round2((px / availH) * 100), MIN_RATIO, MAX_RATIO);
            }
          }
          if (mode === "vertical" || mode === "quad") {
            const splitColX = g.colLeft(c);
            rightX = Math.max(0, splitColX);
            if (frameW > 0) {
              const px = g.ROW_HEAD_W + Math.max(0, splitColX - leftX) + 2;
              xRatio = clamp(round2((px / availW) * 100), MIN_RATIO, MAX_RATIO);
            }
          }
        }
      }

      const activePane = r === 1 && c === 1 ? "topLeft" : defaultPaneForMode(mode);
      const panes = Object.create(null);
      panes.topLeft = { ar: 1, ac: 1, cr: 1, cc: 1 };
      if (mode === "horizontal" || mode === "quad") panes.bottomLeft = { ar: Math.max(1, r), ac: 1, cr: Math.max(1, r), cc: 1 };
      if (mode === "vertical" || mode === "quad") panes.topRight = { ar: 1, ac: Math.max(1, c), cr: 1, cc: Math.max(1, c) };
      if (mode === "quad") panes.bottomRight = { ar: Math.max(1, r), ac: Math.max(1, c), cr: Math.max(1, r), cc: Math.max(1, c) };
      panes[activePane] = { ar: r, ac: c, cr: r, cc: c };

      return {
        mode,
        xRatio,
        yRatio,
        activePane,
        scroll: { topY, bottomY, leftX, rightX },
        panes,
      };
    }

    function open(customState = null, options = {}) {
      if (getActiveModule() !== "SHEET") return false;
      const sheetName = getActiveSheetName();
      if (!sheetName) return false;
      // Split Panes and Freeze Panes are mutually exclusive on the same sheet.
      const freeze = layoutApi()?.freezeOf?.(sheetName);
      if (freeze && (freeze.rows > 0 || freeze.cols > 0)) {
        layoutApi().setFreeze(sheetName, null);
        grid()?.layoutChanged?.();
      }
      const next = customState || computeInitialSplit();
      bySheet[sheetName] = next;
      currentState = next;
      for (const pid of Object.keys(paneViews)) delete paneViews[pid];
      applyFrameLayout();
      grid()?.renderWindow?.(true);
      syncAllSecondaryPanes(true);
      applyScrollOffsets();
      syncAllSecondaryPanes(false);
      if (!options.skipPersist) persistNow();
      if (!options.silent) setStatusFeedback("창 나누기 켜짐");
      return true;
    }

    function close(options = {}) {
      const sheetName = getActiveSheetName();
      if (inlineEdit) void commitInlineEdit({ cancel: Boolean(options.silent) });
      const wasOpen = Boolean(currentState);
      if (sheetName && !options.keepPersisted) delete bySheet[sheetName];
      currentState = null;
      for (const pid of Object.keys(paneViews)) delete paneViews[pid];
      applyFrameLayout();
      grid()?.renderWindow?.(true);
      if (!options.keepPersisted && !options.skipPersist) persistNow();
      if (wasOpen && !options.silent) {
        input()?.focusAnchor?.();
        setStatusFeedback("창 나누기 해제됨");
      }
      return wasOpen;
    }

    function closeForSheet(sheetName, options = {}) {
      if (!sheetName) return false;
      delete bySheet[sheetName];
      if (sheetName === getActiveSheetName() && currentState) {
        return close({ silent: options.silent !== false, skipPersist: false });
      }
      persistNow();
      return true;
    }

    function toggle() {
      if (getActiveModule() !== "SHEET") return false;
      if (currentState) {
        close();
        return false;
      }
      return open();
    }

    function restoreForCurrentDocument() {
      const docKey = currentDocKey();
      restoredDocKey = docKey;
      for (const k of Object.keys(bySheet)) delete bySheet[k];
      const store = readStore();
      const docEntry = store.docs[docKey];
      if (docEntry?.sheets) {
        for (const sName of Object.keys(docEntry.sheets)) {
          bySheet[sName] = structuredClone(docEntry.sheets[sName]);
        }
      }
      const activeSheet = getActiveSheetName();
      const saved = bySheet[activeSheet] || null;
      if (saved && getActiveModule() === "SHEET") {
        open(saved, { silent: true, skipPersist: true });
      } else {
        currentState = null;
        applyFrameLayout();
      }
    }

    function onBeforeSheetSwitch(sheetName) {
      if (inlineEdit) void commitInlineEdit();
      if (currentState && sheetName) {
        bySheet[sheetName] = currentState;
        persistNow();
      }
    }

    function onSheetSwitched(targetSheet) {
      if (getActiveModule() !== "SHEET") return;
      const saved = bySheet[targetSheet] || null;
      if (saved) {
        open(saved, { silent: true, skipPersist: true });
      } else {
        currentState = null;
        for (const pid of Object.keys(paneViews)) delete paneViews[pid];
        applyFrameLayout();
      }
    }

    function onSheetRenamed(oldName, newName) {
      if (!oldName || !newName || oldName === newName) return;
      if (bySheet[oldName]) {
        bySheet[newName] = bySheet[oldName];
        delete bySheet[oldName];
        persistNow();
      }
    }

    function onSheetDeleted(sheetName) {
      if (!sheetName || !bySheet[sheetName]) return;
      delete bySheet[sheetName];
      if (sheetName === getActiveSheetName()) {
        currentState = null;
        applyFrameLayout();
      }
      persistNow();
    }

    function onLeaveSheetModule() {
      if (inlineEdit) void commitInlineEdit();
      if (currentState) {
        const s = getActiveSheetName();
        if (s) bySheet[s] = currentState;
        persistNow();
      }
      const frame = frameEl();
      if (frame) {
        delete frame.dataset.sheetSplit;
        delete frame.dataset.sheetSplitMode;
        delete frame.dataset.sheetSplitActive;
      }
      syncControls();
    }

    function onEnterSheetModule() {
      if (getActiveModule() !== "SHEET") return;
      const docKey = currentDocKey();
      if (restoredDocKey !== docKey) {
        restoreForCurrentDocument();
        return;
      }
      const saved = bySheet[getActiveSheetName()] || null;
      if (saved) open(saved, { silent: true, skipPersist: true });
      else {
        currentState = null;
        applyFrameLayout();
      }
    }

    function onDocumentOpened() {
      if (getActiveModule() === "SHEET") restoreForCurrentDocument();
    }

    function startBarDrag(axis, ev) {
      if (!currentState) return;
      if (ev.button && ev.button !== 0) return;
      ev.preventDefault?.();
      drag = { axis };
      const bar = axis === "h" ? barHEl() : axis === "v" ? barVEl() : barCenterEl();
      bar?.classList?.add?.("dragging");
      doc.body?.classList?.add?.("sheet-split-resizing");
    }

    function handleBarMove(ev) {
      if (!drag || !currentState) return;
      const frame = frameEl();
      if (!frame || typeof frame.getBoundingClientRect !== "function") return;
      const rect = host.__CONSORSOFFICE_ZOOM__?.screenRect?.(frame) ?? frame.getBoundingClientRect();
      if (!rect || rect.width <= 0 || rect.height <= 0) return;
      let changed = false;
      if (drag.axis === "h" || drag.axis === "both") {
        const rawY = ((ev.clientY - rect.top) / rect.height) * 100;
        drag.lastRawY = rawY;
        currentState.yRatio = clamp(round2(rawY), MIN_RATIO, MAX_RATIO);
        changed = true;
      }
      if (drag.axis === "v" || drag.axis === "both") {
        const rawX = ((ev.clientX - rect.left) / rect.width) * 100;
        drag.lastRawX = rawX;
        currentState.xRatio = clamp(round2(rawX), MIN_RATIO, MAX_RATIO);
        changed = true;
      }
      if (changed) {
        applyFrameLayout();
        grid()?.renderWindow?.(false);
        syncAllSecondaryPanes(false);
      }
    }

    function endBarDrag() {
      if (!drag) return;
      const activeDrag = drag;
      drag = null;
      barHEl()?.classList?.remove?.("dragging");
      barVEl()?.classList?.remove?.("dragging");
      barCenterEl()?.classList?.remove?.("dragging");
      doc.body?.classList?.remove?.("sheet-split-resizing");
      const dismissH = (activeDrag.axis === "h" || activeDrag.axis === "both") &&
        Number.isFinite(activeDrag.lastRawY) &&
        (activeDrag.lastRawY < DISMISS_LOW || activeDrag.lastRawY > DISMISS_HIGH);
      const dismissV = (activeDrag.axis === "v" || activeDrag.axis === "both") &&
        Number.isFinite(activeDrag.lastRawX) &&
        (activeDrag.lastRawX < DISMISS_LOW || activeDrag.lastRawX > DISMISS_HIGH);
      if (dismissH && dismissV) {
        dismissAxis("both");
        return;
      }
      if (dismissH) {
        dismissAxis("h");
        return;
      }
      if (dismissV) {
        dismissAxis("v");
        return;
      }
      persistNow();
    }

    function onBarKeydown(axis, ev) {
      if (!currentState) return;
      if (ev.key === "Enter" || ev.key === "Delete" || ev.key === "Backspace" || ev.key === "Escape") {
        ev.preventDefault();
        dismissAxis(axis);
        return;
      }
      if (axis === "h" || axis === "both") {
        if (ev.key === "ArrowUp") {
          ev.preventDefault();
          currentState.yRatio = clamp(round2(currentState.yRatio - KEY_STEP), MIN_RATIO, MAX_RATIO);
        } else if (ev.key === "ArrowDown") {
          ev.preventDefault();
          currentState.yRatio = clamp(round2(currentState.yRatio + KEY_STEP), MIN_RATIO, MAX_RATIO);
        } else if (ev.key === "Home") {
          ev.preventDefault();
          currentState.yRatio = MIN_RATIO;
        } else if (ev.key === "End") {
          ev.preventDefault();
          currentState.yRatio = MAX_RATIO;
        }
      }
      if (axis === "v" || axis === "both") {
        if (ev.key === "ArrowLeft") {
          ev.preventDefault();
          currentState.xRatio = clamp(round2(currentState.xRatio - KEY_STEP), MIN_RATIO, MAX_RATIO);
        } else if (ev.key === "ArrowRight") {
          ev.preventDefault();
          currentState.xRatio = clamp(round2(currentState.xRatio + KEY_STEP), MIN_RATIO, MAX_RATIO);
        } else if (ev.key === "Home" && axis === "v") {
          ev.preventDefault();
          currentState.xRatio = MIN_RATIO;
        } else if (ev.key === "End" && axis === "v") {
          ev.preventDefault();
          currentState.xRatio = MAX_RATIO;
        }
      }
      applyFrameLayout();
      syncAllSecondaryPanes(false);
      persistNow();
    }

    function bindSecondaryPaneEvents(pid) {
      const container = paneEl(pid);
      if (!container) return;

      container.addEventListener("scroll", () => onPaneScroll(pid));

      container.addEventListener("mousedown", (ev) => {
        if (ev.button && ev.button !== 0) return;
        const g = grid();
        if (!g || !currentState) return;
        const thCol = ev.target?.closest?.("th[data-split-col]");
        if (thCol) {
          ev.preventDefault();
          const c = g.colIndex(thCol.dataset.splitCol);
          currentState.activePane = pid;
          const frame = frameEl();
          if (frame) frame.dataset.sheetSplitActive = pid;
          input()?.selectAxis?.("col", c, Boolean(ev.shiftKey));
          for (const p of visiblePanesForMode(currentState.mode)) {
            if (p !== "topLeft") syncPaneSelectionVisuals(p);
          }
          return;
        }
        const thRow = ev.target?.closest?.("th[data-split-row]");
        if (thRow) {
          ev.preventDefault();
          const r = Number(thRow.dataset.splitRow) || 1;
          currentState.activePane = pid;
          const frame = frameEl();
          if (frame) frame.dataset.sheetSplitActive = pid;
          input()?.selectAxis?.("row", r, Boolean(ev.shiftKey));
          for (const p of visiblePanesForMode(currentState.mode)) {
            if (p !== "topLeft") syncPaneSelectionVisuals(p);
          }
          return;
        }
        const td = ev.target?.closest?.("td[data-split-cell]");
        if (!td) return;
        if (inlineEdit && inlineEdit.pane === pid && inlineEdit.ref === td.dataset.splitCell) return;
        ev.preventDefault();
        selectInSecondaryPane(pid, td._row, td._col, Boolean(ev.shiftKey), { focus: true });
        cellDrag = { pane: pid };
      });

      container.addEventListener("mouseover", (ev) => {
        if (!cellDrag || cellDrag.pane !== pid) return;
        const td = ev.target?.closest?.("td[data-split-cell]");
        if (td) selectInSecondaryPane(pid, td._row, td._col, true, { focus: false });
      });

      container.addEventListener("dblclick", (ev) => {
        const td = ev.target?.closest?.("td[data-split-cell]");
        if (!td) return;
        const ref = td.dataset.splitCell;
        selectInSecondaryPane(pid, td._row, td._col, false, { focus: true });
        const liveTd = paneDom[pid]?.tbody?.querySelector?.(`td[data-split-cell="${ref}"]`) || td;
        startInlineEdit(pid, liveTd);
      });

      container.addEventListener("input", (ev) => {
        if (!inlineEdit || inlineEdit.pane !== pid) return;
        const td = ev.target?.closest?.("td[data-split-cell]");
        if (!td || td.dataset.splitCell !== inlineEdit.ref) return;
        inlineEdit.text = td.textContent || "";
        const bar = doc.getElementById("formula-input");
        if (bar) bar.value = inlineEdit.text;
      });

      container.addEventListener("focusout", (ev) => {
        if (!inlineEdit || inlineEdit.pane !== pid) return;
        if (ev.relatedTarget === doc.getElementById("formula-input")) return;
        void commitInlineEdit();
      });

      container.addEventListener("keydown", (ev) => {
        if (!currentState) return;
        const g = grid();
        if (!g) return;
        if (ev.key === "F6" && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
          ev.preventDefault();
          cyclePane(ev.shiftKey ? -1 : 1);
          return;
        }
        const cur = currentState.panes[pid] || input()?.getSelection?.() || { ar: 1, ac: 1, cr: 1, cc: 1 };
        if (inlineEdit && inlineEdit.pane === pid) {
          if (ev.key === "Escape") {
            ev.preventDefault();
            void commitInlineEdit({ cancel: true });
            return;
          }
          if (ev.key === "Enter" || ev.key === "Tab") {
            ev.preventDefault();
            const dr = ev.key === "Enter" ? (ev.shiftKey ? -1 : 1) : 0;
            const dc = ev.key === "Tab" ? (ev.shiftKey ? -1 : 1) : 0;
            void commitInlineEdit().then(() => {
              selectInSecondaryPane(pid, cur.ar + dr, cur.ac + dc, false, { focus: true });
            });
          }
          return;
        }
        const mod = ev.ctrlKey || ev.metaKey;
        if (mod && !ev.altKey) {
          const k = String(ev.key || "").toLowerCase();
          if (k === "c" || k === "x" || k === "v") {
            ev.preventDefault();
            void ctrl()?.runSheetClipboardCommand?.(k === "c" ? "copy" : k === "x" ? "cut" : "paste");
            return;
          }
        }
        if (ev.key === "F2") {
          ev.preventDefault();
          const td = paneDom[pid]?.tbody?.querySelector?.(`td[data-split-cell="${g.refOf(cur.ar, cur.ac)}"]`);
          if (td) startInlineEdit(pid, td);
          return;
        }
        if (ev.key === "Delete" || ev.key === "Backspace") {
          ev.preventDefault();
          const r1 = Math.min(cur.ar, cur.cr);
          const r2 = Math.max(cur.ar, cur.cr);
          const c1 = Math.min(cur.ac, cur.cc);
          const c2 = Math.max(cur.ac, cur.cc);
          const edits = [];
          const cap = Math.min(4096, (r2 - r1 + 1) * (c2 - c1 + 1));
          for (let r = r1; r <= r2 && edits.length < cap; r += 1) {
            for (let c = c1; c <= c2 && edits.length < cap; c += 1) {
              edits.push({ ref: g.refOf(r, c), value: "", formula: "" });
            }
          }
          if (edits.length > 0) void ctrl()?.applyCellEdits?.(edits, "내용 지우기");
          return;
        }
        const arrowDelta = {
          ArrowUp: [-1, 0],
          ArrowDown: [1, 0],
          ArrowLeft: [0, -1],
          ArrowRight: [0, 1],
        }[ev.key];
        if (arrowDelta) {
          ev.preventDefault();
          const baseR = ev.shiftKey ? cur.cr : cur.ar;
          const baseC = ev.shiftKey ? cur.cc : cur.ac;
          selectInSecondaryPane(pid, baseR + arrowDelta[0], baseC + arrowDelta[1], Boolean(ev.shiftKey), { focus: true });
          return;
        }
        if (ev.key === "Enter" || ev.key === "Tab") {
          ev.preventDefault();
          const dr = ev.key === "Enter" ? (ev.shiftKey ? -1 : 1) : 0;
          const dc = ev.key === "Tab" ? (ev.shiftKey ? -1 : 1) : 0;
          selectInSecondaryPane(pid, cur.ar + dr, cur.ac + dc, false, { focus: true });
          return;
        }
        if (ev.key === "PageDown" || ev.key === "PageUp") {
          ev.preventDefault();
          const span = g.visibleRowSpan?.() || 15;
          const dir = ev.key === "PageDown" ? 1 : -1;
          selectInSecondaryPane(pid, cur.ar + dir * span, cur.ac, Boolean(ev.shiftKey), { focus: true });
          return;
        }
        if (ev.key === "Home") {
          ev.preventDefault();
          selectInSecondaryPane(pid, mod ? 1 : cur.ar, 1, Boolean(ev.shiftKey), { focus: true });
          return;
        }
        if (ev.key?.length === 1 && !ev.ctrlKey && !ev.metaKey && !ev.altKey && !ev.isComposing) {
          const td = paneDom[pid]?.tbody?.querySelector?.(`td[data-split-cell="${g.refOf(cur.ar, cur.ac)}"]`);
          if (td) {
            ev.preventDefault();
            startInlineEdit(pid, td, ev.key);
          }
        }
      });
    }

    function install() {
      if (installed) return;
      installed = true;
      const tl = topLeftEl();
      tl?.addEventListener?.("scroll", () => onPaneScroll("topLeft"));
      tl?.addEventListener?.("mousedown", () => {
        if (!currentState) return;
        const s = input()?.getSelection?.();
        if (s) currentState.panes.topLeft = { ar: s.ar, ac: s.ac, cr: s.cr, cc: s.cc };
        if (currentState.activePane !== "topLeft") {
          setActivePane("topLeft", { focus: false, restoreSaved: false });
        }
      }, true);

      for (const pid of ["topRight", "bottomLeft", "bottomRight"]) {
        bindSecondaryPaneEvents(pid);
      }

      const barH = barHEl();
      const barV = barVEl();
      const barC = barCenterEl();
      barH?.addEventListener?.("mousedown", (ev) => startBarDrag("h", ev));
      barH?.addEventListener?.("dblclick", (ev) => { ev.preventDefault(); dismissAxis("h"); });
      barH?.addEventListener?.("keydown", (ev) => onBarKeydown("h", ev));

      barV?.addEventListener?.("mousedown", (ev) => startBarDrag("v", ev));
      barV?.addEventListener?.("dblclick", (ev) => { ev.preventDefault(); dismissAxis("v"); });
      barV?.addEventListener?.("keydown", (ev) => onBarKeydown("v", ev));

      barC?.addEventListener?.("mousedown", (ev) => startBarDrag("both", ev));
      barC?.addEventListener?.("dblclick", (ev) => { ev.preventDefault(); dismissAxis("both"); });
      barC?.addEventListener?.("keydown", (ev) => onBarKeydown("both", ev));

      doc.addEventListener?.("mousemove", handleBarMove);
      doc.addEventListener?.("mouseup", () => {
        endBarDrag();
        cellDrag = null;
      });
      host.addEventListener?.("mouseup", () => {
        endBarDrag();
        cellDrag = null;
      });

      const RO = host.ResizeObserver;
      if (typeof RO === "function") {
        const ro = new RO(() => {
          if (currentState && getActiveModule() === "SHEET") syncAllSecondaryPanes(false);
        });
        for (const pid of ["topRight", "bottomLeft", "bottomRight"]) {
          const el = paneEl(pid);
          if (el) ro.observe(el);
        }
      }
      syncControls();
    }

    function refresh(force = true) {
      if (!currentState || getActiveModule() !== "SHEET") return;
      if (currentState.activePane === "topLeft") {
        const s = input()?.getSelection?.();
        if (s) currentState.panes.topLeft = { ar: s.ar, ac: s.ac, cr: s.cr, cc: s.cc };
      }
      syncAllSecondaryPanes(force);
    }

    function getState() {
      if (!currentState) return { open: false, mode: "off", activePane: "topLeft", xRatio: DEFAULT_RATIO, yRatio: DEFAULT_RATIO };
      return {
        open: true,
        mode: currentState.mode,
        activePane: currentState.activePane,
        xRatio: currentState.xRatio,
        yRatio: currentState.yRatio,
        scroll: { ...currentState.scroll },
        panes: structuredClone(currentState.panes),
      };
    }

    function setSplitRatios(xRatio, yRatio) {
      if (!currentState) return false;
      if (Number.isFinite(Number(xRatio))) currentState.xRatio = clamp(round2(Number(xRatio)), MIN_RATIO, MAX_RATIO);
      if (Number.isFinite(Number(yRatio))) currentState.yRatio = clamp(round2(Number(yRatio)), MIN_RATIO, MAX_RATIO);
      applyFrameLayout();
      syncAllSecondaryPanes(false);
      persistNow();
      return true;
    }

    install();

    return {
      STORAGE_KEY,
      toggle,
      open,
      close,
      closeForSheet,
      dismissAxis,
      isOpen: () => Boolean(currentState && getActiveModule() === "SHEET"),
      isSecondaryPaneActive: () => Boolean(currentState && getActiveModule() === "SHEET" && currentState.activePane !== "topLeft"),
      getState,
      setActivePane,
      cyclePane,
      setSplitRatios,
      selectInSecondaryPane,
      refresh,
      syncControls,
      onBeforeSheetSwitch,
      onSheetSwitched,
      onSheetRenamed,
      onSheetDeleted,
      onLeaveSheetModule,
      onEnterSheetModule,
      onDocumentOpened,
      restoreForCurrentDocument,
      persistNow,
    };
  }

  host.__CONSORSOFFICE_CREATE_SHEET_WINDOW_SPLIT__ = createSheetWindowSplit;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
