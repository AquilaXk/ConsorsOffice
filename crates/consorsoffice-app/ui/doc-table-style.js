(function (host) {
  "use strict";

  // Table cell borders, shading, column widths (`표/셀 속성`, `셀 너비를 같게`) and column-border drag
  // for `table.doc-inline-table` in `#doc-editor`, mirroring `#sheet-numfmt-dialog` (`sheet-look-ui.js`).

  // The pointer is in screen px, the table in the px of the zoomed page (PD-456).
  const layoutPx = (px) => host.__CONSORSOFFICE_ZOOM__?.toLayout(px) ?? px;
  const screenRect = (el) => host.__CONSORSOFFICE_ZOOM__?.screenRect(el) ?? el.getBoundingClientRect();

  const TWIPS_PER_PX = 15;
  const TWIPS_PER_MM = 1440 / 25.4;
  const MIN_DRAG_PX = 24;
  const DEFAULT_COL_TWIPS = 2160;
  const MIN_PROPS_MM = 2.5;
  const MAX_PROPS_MM = 500;
  const BORDER_HIT_PX = 5;
  const HEX6_RE = /^#?([0-9a-fA-F]{6})$/;
  const LINE_SET = new Set(["thin", "thick", "dashed", "dotted", "double"]);
  const CSS_BORDER_PREFIX = { thin: "1px solid", thick: "2.5px solid", dashed: "1.5px dashed", dotted: "1.5px dotted", double: "3px double" };
  const DASH = { thin: "", thick: "", dashed: "6 3", dotted: "1.5 2.5", double: "" };
  const STROKE = { thin: 1, thick: 2.5, dashed: 1.5, dotted: 1.5, double: 3 };
  const POSITIONS = { t: [8, 8, 112, 8], b: [8, 64, 112, 64], l: [8, 8, 8, 64], r: [112, 8, 112, 64], h: [8, 36, 112, 36], v: [60, 8, 60, 64] };
  const PRESETS = { none: [], outer: ["t", "b", "l", "r"], inner: ["h", "v"], all: ["t", "b", "l", "r", "h", "v"] };
  const SIDE_INDEX = { top: 0, right: 1, bottom: 2, left: 3 };
  const SIDE_PROPS = ["borderTop", "borderRight", "borderBottom", "borderLeft"];
  const SVG_NS = "http://www.w3.org/2000/svg";
  const HWP_COMMAND_LABELS = { "table-border-bg": "셀 테두리/배경", "table-cell-props": "표/셀 속성", "table-col-equal": "셀 너비를 같게" };
  const DOC_COMMAND_LABELS = { "table-border-bg": "테두리 및 음영", "table-cell-props": "표 속성", "table-col-equal": "열 너비를 같게" };
  const PAGES_COMMAND_LABELS = { "table-border-bg": "테두리 및 채우기", "table-cell-props": "표 옵션", "table-col-equal": "같은 너비로 열 조절" };
  const commandLabel = (doc, cmd) => {
    const mod = doc?.getElementById("app")?.dataset?.module;
    if (mod === "HWP") return HWP_COMMAND_LABELS[cmd];
    if (doc?.getElementById("doc-editor")?.dataset?.eoDocFlavor === "pages") return PAGES_COMMAND_LABELS[cmd];
    return DOC_COMMAND_LABELS[cmd];
  };
  const round1 = (v) => Math.round(v * 10) / 10;
  const normalizeHex6 = (raw) => HEX6_RE.exec(String(raw || "").trim())?.[1]?.toUpperCase() ?? "";

  function normalizeEdgeSlot(raw) {
    if (raw && typeof raw === "object") {
      const k = String(raw.kind || raw.line || "").trim().toLowerCase();
      if (!k || k === "-" || k === "unspecified") return "-";
      if (k === "none") return "none";
      const kind = k === "solid" ? "thin" : k;
      const rgb = normalizeHex6(raw.color || "000000");
      return LINE_SET.has(kind) && rgb ? kind + ":" + rgb : "-";
    }
    const s = String(raw || "").trim();
    if (!s || s === "-" || s === "none") return s === "none" ? "none" : "-";
    const [kindRaw, colorRaw] = s.split(":");
    const kind = kindRaw === "solid" ? "thin" : String(kindRaw || "").toLowerCase();
    const rgb = normalizeHex6(colorRaw);
    return LINE_SET.has(kind) && rgb ? kind + ":" + rgb : "-";
  }

  function edgeToCss(slot) {
    const norm = normalizeEdgeSlot(slot);
    if (norm === "-" || norm === "none") return norm === "none" ? "none" : "";
    const [kind, rgb] = norm.split(":");
    return CSS_BORDER_PREFIX[kind] + " #" + rgb;
  }

  const parseBordersAttr = (raw) => {
    const parts = String(raw || "").split(",");
    return [0, 1, 2, 3].map((i) => normalizeEdgeSlot(parts[i]));
  };

  function writeCellBorders(cell, slots) {
    const clean = [0, 1, 2, 3].map((i) => normalizeEdgeSlot(slots[i]));
    if (clean.every((s) => s === "-")) {
      delete cell.dataset.eoBorders;
      SIDE_PROPS.forEach((p) => { cell.style[p] = ""; });
      return;
    }
    cell.dataset.eoBorders = clean.join(",");
    clean.forEach((s, i) => { cell.style[SIDE_PROPS[i]] = edgeToCss(s); });
  }

  function setCellEdge(cell, side, value) {
    const slots = parseBordersAttr(cell.dataset?.eoBorders);
    slots[SIDE_INDEX[side]] = normalizeEdgeSlot(value);
    writeCellBorders(cell, slots);
  }

  function writeCellFill(cell, hexOrEmpty) {
    const rgb = normalizeHex6(hexOrEmpty);
    if (!rgb) { delete cell.dataset.eoFill; cell.style.backgroundColor = ""; return; }
    cell.dataset.eoFill = rgb;
    cell.style.backgroundColor = "#" + rgb;
  }

  function svgEl(doc, tag, attrs) {
    const el = doc.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) if (v !== "") el.setAttribute(k, String(v));
    return el;
  }

  function createDocTableStyle(deps) {
    const { document, grid, selectionAt, rectOf, placeCaret, withUndo, setFeedback, captureWorkspaceSnapshot, commitDeferredUndoSnapshot, saveDocState } = deps;
    let controlsReady = false;
    let activeSel = null;
    let initialEdges = {};
    let wantEdges = {};
    let borderLine = "thin";
    let borderColor = "000000";
    let borderTouched = false;
    let wantFillMode = "unchanged";
    let bgColor = "FFFFFF";

    const $ = (id) => document.getElementById(id);
    const editor = () => $("doc-editor");
    const pxToMm = (px) => Math.round(((Number(px) || 0) * TWIPS_PER_PX / TWIPS_PER_MM) * 10) / 10;
    const mmToPx = (mm) => (Math.max(0, Number(mm) || 0) * TWIPS_PER_MM / TWIPS_PER_PX).toFixed(2);
    const readJsonObject = (raw) => {
      try {
        const value = JSON.parse(raw || "{}");
        return value && typeof value === "object" && !Array.isArray(value) ? value : {};
      } catch {
        return {};
      }
    };
    const numOf = (id) => {
      const raw = $(id)?.value;
      if (raw === undefined || raw === null || String(raw).trim() === "") return Number.NaN;
      return Number(raw);
    };
    const setNum = (id, value) => {
      const el = $(id);
      if (el) el.value = value === "" || value === null || !Number.isFinite(Number(value)) ? "" : String(Math.round(Number(value) * 10) / 10);
    };

    function showPropsTab(name) {
      const tabName = ["table", "rows", "cell", "alt"].includes(name) ? name : "table";
      for (const tab of document.querySelectorAll("#doc-table-props-dialog [data-doc-tp-tab]")) {
        const on = tab.dataset.docTpTab === tabName;
        tab.classList.toggle("active", on);
        tab.setAttribute("aria-selected", String(on));
        tab.tabIndex = on ? 0 : -1;
      }
      for (const pane of document.querySelectorAll("#doc-table-props-dialog [data-doc-tp-pane]")) pane.hidden = pane.dataset.docTpPane !== tabName;
    }

    function syncPropsRadio(name) {
      for (const input of document.querySelectorAll(`#doc-table-props-dialog input[name="${name}"]`)) {
        input.closest(".icon-radio-card")?.classList.toggle("selected", input.checked);
      }
    }

    function setPropsRadio(name, value) {
      let found = false;
      for (const input of document.querySelectorAll(`#doc-table-props-dialog input[name="${name}"]`)) {
        const on = input.value === value;
        input.checked = on;
        if (on) found = true;
      }
      if (!found) {
        const first = document.querySelector(`#doc-table-props-dialog input[name="${name}"]`);
        if (first) first.checked = true;
      }
      syncPropsRadio(name);
    }

    function syncPropsCheck(toggleId, inputId) {
      const on = Boolean($(toggleId)?.checked);
      const input = $(inputId);
      if (input) input.disabled = !on;
    }

    function notifyMutated() {
      saveDocState?.();
      const root = editor();
      if (root && typeof host.Event === "function") root.dispatchEvent(new host.Event("eo-doc-mutated", { bubbles: true }));
    }

    function paintSwatch(hostId, rgb, sampleId) {
      $(hostId)?.querySelector?.(".dialog-swatch-chip")?.style?.setProperty("--dialog-swatch", rgb ? "#" + rgb : "");
      if (sampleId) $(sampleId)?.style?.setProperty("--sample-fill", rgb ? "#" + rgb : "");
    }

    function lineSvg(name) {
      const svg = svgEl(document, "svg", { viewBox: "0 0 48 10", "aria-hidden": "true" });
      const sw = name === "double" ? 1 : name === "thick" ? 2.5 : 1.5;
      for (const y of name === "double" ? [3, 7] : [5]) {
        svg.appendChild(svgEl(document, "line", { x1: 0, x2: 48, y1: y, y2: y, stroke: "currentColor", "stroke-width": sw, "stroke-dasharray": DASH[name] }));
      }
      return svg;
    }

    function drawBorderPreview() {
      const svg = $("doc-cell-border-preview");
      if (!svg) return;
      svg.replaceChildren(svgEl(document, "rect", { x: 8, y: 8, width: 104, height: 56, class: "sheet-border-guide" }));
      const sw = borderLine === "double" ? 1 : STROKE[borderLine];
      for (const [pos, [x1, y1, x2, y2]] of Object.entries(POSITIONS)) {
        if (wantEdges[pos] !== true) continue;
        const horiz = y1 === y2;
        for (const s of borderLine === "double" ? [-1.5, 1.5] : [0]) {
          svg.appendChild(svgEl(document, "line", {
            x1: x1 + (horiz ? 0 : s), x2: x2 + (horiz ? 0 : s), y1: y1 + (horiz ? s : 0), y2: y2 + (horiz ? s : 0),
            stroke: "#" + borderColor, "stroke-width": sw, "stroke-dasharray": DASH[borderLine],
          }));
        }
      }
      for (const btn of document.querySelectorAll("#doc-cell-border-dialog [data-border-pos]")) {
        btn.setAttribute("aria-pressed", String(wantEdges[btn.dataset.borderPos] === true));
      }
      for (const item of document.querySelectorAll("#doc-cell-border-dialog [data-border-line]")) {
        const on = item.dataset.borderLine === borderLine;
        item.classList.toggle("active", on);
        item.setAttribute("aria-checked", String(on));
      }
    }

    function showBorderPane(name) {
      for (const tab of document.querySelectorAll("#doc-cell-border-dialog [data-doc-cb-tab]")) {
        const on = tab.dataset.docCbTab === name;
        tab.classList.toggle("active", on);
        tab.setAttribute("aria-selected", String(on));
        tab.tabIndex = on ? 0 : -1;
      }
      for (const pane of document.querySelectorAll("#doc-cell-border-dialog [data-doc-cb-pane]")) {
        pane.hidden = pane.dataset.docCbPane !== name;
      }
    }

    function readSelectionCells(layout, rect) {
      const cells = new Set();
      for (let r = rect.top; r <= rect.bottom; r += 1) {
        for (let c = rect.left; c <= rect.right; c += 1) if (layout.slots[r]?.[c]) cells.add(layout.slots[r][c]);
      }
      return Array.from(cells);
    }

    function inspectEdge(cells, layout, predicate, sideIdx) {
      let seen = null;
      for (const cell of cells) {
        const pos = layout.at.get(cell);
        if (!pos || !predicate(pos)) continue;
        const slot = parseBordersAttr(cell.dataset?.eoBorders)[sideIdx];
        if (seen === null) seen = slot;
        else if (seen !== slot) return "mixed";
      }
      return seen ?? "-";
    }

    function loadBorderBgDialog(sel) {
      const layout = grid.layoutOf(sel.table);
      const rect = rectOf(sel);
      const cells = readSelectionCells(layout, rect);
      initialEdges = {
        t: inspectEdge(cells, layout, (p) => p.row === rect.top, 0),
        r: inspectEdge(cells, layout, (p) => p.col + p.colSpan - 1 === rect.right, 1),
        b: inspectEdge(cells, layout, (p) => p.row + p.rowSpan - 1 === rect.bottom, 2),
        l: inspectEdge(cells, layout, (p) => p.col === rect.left, 3),
        h: rect.bottom > rect.top ? inspectEdge(cells, layout, (p) => p.row + p.rowSpan - 1 < rect.bottom, 2) : "-",
        v: rect.right > rect.left ? inspectEdge(cells, layout, (p) => p.col + p.colSpan - 1 < rect.right, 1) : "-",
      };
      wantEdges = {};
      let firstCustom = null;
      for (const pos of Object.keys(POSITIONS)) {
        const st = initialEdges[pos];
        if (st === "none") wantEdges[pos] = false;
        else if (st !== "-" && st !== "mixed") { wantEdges[pos] = true; firstCustom ??= st; }
      }
      [borderLine, borderColor] = firstCustom ? firstCustom.split(":") : ["thin", "000000"];
      borderTouched = false;
      const bInput = $("doc-cell-border-color");
      if (bInput) bInput.value = "#" + borderColor.toLowerCase();
      paintSwatch("doc-cell-border-color-host", borderColor);
      drawBorderPreview();

      const fills = new Set(cells.map((c) => normalizeHex6(c.dataset?.eoFill)));
      const loadedFill = fills.size === 1 ? [...fills][0] : "mixed";
      const hasSolid = Boolean(loadedFill && loadedFill !== "mixed");
      wantFillMode = "unchanged";
      bgColor = hasSolid ? loadedFill : "FFFFFF";
      if ($("doc-cell-bg-none")) $("doc-cell-bg-none").checked = loadedFill === "";
      if ($("doc-cell-bg-solid")) $("doc-cell-bg-solid").checked = hasSolid;
      if ($("doc-cell-bg-color")) $("doc-cell-bg-color").value = "#" + bgColor.toLowerCase();
      paintSwatch("doc-cell-bg-color-host", hasSolid ? bgColor : "", "doc-cell-bg-sample");
      showBorderPane("border");
    }

    function applyBordersToTable(layout, rect, edgeSpec) {
      const val = (flag) => (flag === true ? edgeSpec : "none");
      for (const [cell, pos] of layout.at) {
        const cBot = pos.row + pos.rowSpan - 1;
        const cRight = pos.col + pos.colSpan - 1;
        if (pos.row >= rect.top && cBot <= rect.bottom && pos.col >= rect.left && cRight <= rect.right) {
          for (const [side, flag] of [
            ["top", pos.row === rect.top ? wantEdges.t : wantEdges.h],
            ["bottom", cBot === rect.bottom ? wantEdges.b : wantEdges.h],
            ["left", pos.col === rect.left ? wantEdges.l : wantEdges.v],
            ["right", cRight === rect.right ? wantEdges.r : wantEdges.v],
          ]) if (flag !== undefined) setCellEdge(cell, side, val(flag));
          continue;
        }
        if (wantEdges.t !== undefined && cBot === rect.top - 1 && pos.col >= rect.left && cRight <= rect.right) setCellEdge(cell, "bottom", val(wantEdges.t));
        if (wantEdges.b !== undefined && pos.row === rect.bottom + 1 && pos.col >= rect.left && cRight <= rect.right) setCellEdge(cell, "top", val(wantEdges.b));
        if (wantEdges.l !== undefined && cRight === rect.left - 1 && pos.row >= rect.top && cBot <= rect.bottom) setCellEdge(cell, "right", val(wantEdges.l));
        if (wantEdges.r !== undefined && pos.col === rect.right + 1 && pos.row >= rect.top && cBot <= rect.bottom) setCellEdge(cell, "left", val(wantEdges.r));
      }
    }

    function confirmBorderBgDialog() {
      const dlg = $("doc-cell-border-dialog");
      const sel = activeSel;
      const shouldWriteFill = wantFillMode !== "unchanged";
      if (!sel || !editor()?.contains(sel.table) || (!borderTouched && !shouldWriteFill)) {
        dlg?.close?.();
        return;
      }
      withUndo(() => {
        const layout = grid.layoutOf(sel.table);
        const rect = rectOf(sel);
        if (borderTouched) applyBordersToTable(layout, rect, borderLine + ":" + borderColor);
        if (shouldWriteFill) {
          const nextFill = wantFillMode === "solid" ? bgColor : "";
          for (const cell of readSelectionCells(layout, rect)) writeCellFill(cell, nextFill);
        }
        return { changed: true, cell: sel.from };
      });
      dlg?.close?.();
      placeCaret(sel.from);
      setFeedback?.(commandLabel(document, "table-border-bg") + " 완료");
    }

    function openTablePropsDialog(sel) {
      const dlg = $("doc-table-props-dialog");
      if (!dlg) return;
      activeSel = sel;
      const layout = grid.layoutOf(sel.table);
      const rect = rectOf(sel);
      const existingCols = grid.colsOf(grid.findColgroup(sel.table));
      const defaults = grid.measureDefaultColTwips(sel.table, layout);
      const selectedTwips = Number(existingCols[rect.left]?.dataset?.eoColTwips) || defaults[rect.left] || DEFAULT_COL_TWIPS;
      const colMm = round1(selectedTwips / TWIPS_PER_MM);
      setNum("doc-table-col-width", colMm);
      setNum("doc-tp-cell-width", colMm);
      const totalTwips = existingCols.length > 0
        ? existingCols.reduce((sum, col) => sum + (Number(col.dataset.eoColTwips) || DEFAULT_COL_TWIPS), 0)
        : defaults.reduce((sum, twips) => sum + twips, 0);
      setNum("doc-tp-table-width", totalTwips / TWIPS_PER_MM);
      $("doc-tp-table-width-on").checked = Boolean(sel.table.dataset.eoTableWidthMm);
      $("doc-tp-col-width-on").checked = true;
      $("doc-tp-cell-width-on").checked = true;
      const firstRow = layout.trs[rect.top];
      const storedRowMm = Number(firstRow?.dataset?.eoRowHeightMm);
      const rowMm = Number.isFinite(storedRowMm) && storedRowMm > 0
        ? storedRowMm
        : firstRow?.style?.height ? pxToMm(Number.parseFloat(firstRow.style.height)) : 0;
      $("doc-tp-row-height-on").checked = rowMm > 0;
      setNum("doc-tp-row-height", rowMm > 0 ? rowMm : "");
      $("doc-tp-row-repeat").checked = Boolean(sel.table.dataset.eoHeaderRows);
      setPropsRadio("doc-tp-align", ["left", "center", "right"].includes(sel.table.dataset.eoTableAlign) ? sel.table.dataset.eoTableAlign : "left");
      setPropsRadio("doc-tp-wrap", sel.table.dataset.eoTableWrap === "around" ? "around" : "none");
      const valign = ["top", "middle", "bottom"].includes(sel.from.dataset?.eoVAlign)
        ? sel.from.dataset.eoVAlign
        : sel.from.style?.verticalAlign === "middle" ? "middle" : sel.from.style?.verticalAlign === "bottom" ? "bottom" : "top";
      setPropsRadio("doc-tp-valign", valign);
      const storedIndent = Number(sel.table.dataset.eoTableIndentMm);
      const indentMm = Number.isFinite(storedIndent) && storedIndent > 0
        ? storedIndent
        : sel.table.style?.marginLeft && /px$/i.test(sel.table.style.marginLeft) ? pxToMm(Number.parseFloat(sel.table.style.marginLeft)) : 0;
      setNum("doc-tp-indent", indentMm > 0 ? indentMm : "");
      const tableMargins = readJsonObject(sel.table.dataset.eoCellMargins);
      const cellMargins = readJsonObject(sel.from.dataset?.eoCellMargins);
      for (const side of ["top", "left", "bottom", "right"]) {
        const tableValue = Number(tableMargins[side]) || 0;
        const cellValue = Number(cellMargins[side] ?? tableMargins[side]) || 0;
        setNum(`doc-tp-margin-${side}`, tableValue > 0 ? tableValue : "");
        setNum(`doc-tp-cell-margin-${side}`, cellValue > 0 ? cellValue : "");
      }
      $("doc-tp-alt-title").value = sel.table.dataset.eoAltTitle || "";
      $("doc-tp-alt-desc").value = sel.table.dataset.eoAltDesc || "";
      for (const [toggleId, inputId] of [
        ["doc-tp-table-width-on", "doc-tp-table-width"],
        ["doc-tp-row-height-on", "doc-tp-row-height"],
        ["doc-tp-col-width-on", "doc-table-col-width"],
        ["doc-tp-cell-width-on", "doc-tp-cell-width"],
      ]) syncPropsCheck(toggleId, inputId);
      showPropsTab("table");
      if (!dlg.open) dlg.showModal?.();
    }

    function confirmTablePropsDialog() {
      const dlg = $("doc-table-props-dialog");
      const sel = activeSel;
      if (!sel || !editor()?.contains(sel.table)) return;
      const colOn = Boolean($("doc-tp-col-width-on")?.checked || $("doc-tp-cell-width-on")?.checked);
      const colMm = numOf("doc-table-col-width");
      if (colOn && (!Number.isFinite(colMm) || colMm < MIN_PROPS_MM || colMm > MAX_PROPS_MM)) {
        setFeedback?.("셀 너비는 2.5mm 이상 500mm 이하여야 합니다");
        return;
      }
      const tableWidthOn = Boolean($("doc-tp-table-width-on")?.checked);
      const tableWidthMm = numOf("doc-tp-table-width");
      if (tableWidthOn && (!Number.isFinite(tableWidthMm) || tableWidthMm < MIN_PROPS_MM || tableWidthMm > MAX_PROPS_MM)) {
        setFeedback?.("표 너비는 2.5mm 이상 500mm 이하여야 합니다");
        return;
      }
      const rowHeightOn = Boolean($("doc-tp-row-height-on")?.checked);
      const rowHeightMm = numOf("doc-tp-row-height");
      if (rowHeightOn && (!Number.isFinite(rowHeightMm) || rowHeightMm < 0 || rowHeightMm > MAX_PROPS_MM)) {
        setFeedback?.("행 높이는 0mm 이상 500mm 이하여야 합니다");
        return;
      }
      const indentMm = Math.max(0, Number(numOf("doc-tp-indent")) || 0);
      const tableMargins = {};
      const cellMargins = {};
      for (const side of ["top", "left", "bottom", "right"]) {
        tableMargins[side] = Math.max(0, Number(numOf(`doc-tp-margin-${side}`)) || 0);
        cellMargins[side] = Math.max(0, Number(numOf(`doc-tp-cell-margin-${side}`)) || 0);
      }
      const checkedRadio = (name) => Array.from(document.querySelectorAll(`#doc-table-props-dialog input[name="${name}"]`)).find((input) => input.checked)?.value;
      const align = checkedRadio("doc-tp-align") || "left";
      const wrap = checkedRadio("doc-tp-wrap") === "around" ? "around" : "none";
      const valign = checkedRadio("doc-tp-valign") || "top";
      const altTitle = String($("doc-tp-alt-title")?.value || "").trim().slice(0, 256);
      const altDesc = String($("doc-tp-alt-desc")?.value || "").trim().slice(0, 4096);
      withUndo(() => {
        const layout = grid.layoutOf(sel.table);
        const rect = rectOf(sel);
        const cols = grid.ensureColgroup(sel.table, layout);
        if (colOn && Number.isFinite(colMm)) {
          const twips = Math.round(colMm * TWIPS_PER_MM);
          for (let c = rect.left; c <= Math.min(rect.right, cols.length - 1); c += 1) cols[c].dataset.eoColTwips = String(twips);
        }
        if (tableWidthOn && Number.isFinite(tableWidthMm)) {
          const total = Math.round(tableWidthMm * TWIPS_PER_MM);
          const current = cols.map((col) => Math.max(TWIPS_PER_PX, Number(col.dataset.eoColTwips) || DEFAULT_COL_TWIPS));
          const sum = current.reduce((a, b) => a + b, 0) || 1;
          const scaled = current.map((value) => Math.max(TWIPS_PER_PX, Math.round(value * total / sum)));
          if (scaled.length > 0) {
            const diff = total - scaled.reduce((a, b) => a + b, 0);
            scaled[scaled.length - 1] = Math.max(TWIPS_PER_PX, scaled[scaled.length - 1] + diff);
          }
          scaled.forEach((value, index) => { if (cols[index]) cols[index].dataset.eoColTwips = String(value); });
          sel.table.dataset.eoTableWidthMm = String(round1(tableWidthMm));
        } else {
          delete sel.table.dataset.eoTableWidthMm;
        }
        if (cols.length > 0) grid.syncTableWidthFromCols(sel.table);
        sel.table.dataset.eoTableAlign = align;
        sel.table.dataset.eoTableWrap = wrap;
        if (indentMm > 0) sel.table.dataset.eoTableIndentMm = String(round1(indentMm));
        else delete sel.table.dataset.eoTableIndentMm;
        if (align === "center") {
          sel.table.style.marginLeft = "auto";
          sel.table.style.marginRight = "auto";
        } else if (align === "right") {
          sel.table.style.marginLeft = "auto";
          sel.table.style.marginRight = "0";
        } else {
          sel.table.style.marginLeft = indentMm > 0 ? mmToPx(indentMm) + "px" : "";
          sel.table.style.marginRight = "";
        }
        sel.table.dataset.eoCellMargins = JSON.stringify(tableMargins);
        for (const cell of layout.at.keys()) {
          cell.style.paddingTop = mmToPx(tableMargins.top) + "px";
          cell.style.paddingRight = mmToPx(tableMargins.right) + "px";
          cell.style.paddingBottom = mmToPx(tableMargins.bottom) + "px";
          cell.style.paddingLeft = mmToPx(tableMargins.left) + "px";
        }
        const rows = layout.trs.slice(rect.top, rect.bottom + 1);
        for (const tr of rows) {
          if (rowHeightOn && Number.isFinite(rowHeightMm) && rowHeightMm > 0) {
            tr.style.height = mmToPx(rowHeightMm) + "px";
            tr.dataset.eoRowHeightMm = String(round1(rowHeightMm));
          } else {
            tr.style.height = "";
            delete tr.dataset.eoRowHeightMm;
          }
        }
        if ($("doc-tp-row-repeat")?.checked) sel.table.dataset.eoHeaderRows = String(Math.max(1, rect.bottom + 1));
        else delete sel.table.dataset.eoHeaderRows;
        for (const cell of readSelectionCells(layout, rect)) {
          cell.style.paddingTop = mmToPx(cellMargins.top) + "px";
          cell.style.paddingRight = mmToPx(cellMargins.right) + "px";
          cell.style.paddingBottom = mmToPx(cellMargins.bottom) + "px";
          cell.style.paddingLeft = mmToPx(cellMargins.left) + "px";
          cell.dataset.eoCellMargins = JSON.stringify(cellMargins);
          cell.style.verticalAlign = valign === "middle" ? "middle" : valign;
          cell.dataset.eoVAlign = valign;
        }
        if (altTitle) sel.table.dataset.eoAltTitle = altTitle;
        else delete sel.table.dataset.eoAltTitle;
        if (altDesc) sel.table.dataset.eoAltDesc = altDesc;
        else delete sel.table.dataset.eoAltDesc;
        return { changed: true, cell: sel.from };
      });
      dlg?.close?.();
      placeCaret(sel.from);
      setFeedback?.(commandLabel(document, "table-cell-props") + " 완료");
    }

    function cellBorderProximity(ev, root) {
      const cell = ev.target?.closest?.("td, th");
      if (!cell || !cell.getBoundingClientRect) return null;
      const x = Number(ev.clientX);
      if (!Number.isFinite(x)) return null;
      const rect = screenRect(cell);
      if (!rect || !(rect.width > 0)) return null;
      const rightEdge = rect.right !== undefined ? rect.right : rect.left + rect.width;
      const nearRight = Math.abs(x - rightEdge) <= BORDER_HIT_PX;
      const nearLeft = !nearRight && Math.abs(x - rect.left) <= BORDER_HIT_PX;
      if (!nearRight && !nearLeft) return null;
      const table = cell.closest?.("table.doc-inline-table");
      if (!table || !root.contains(table) || cell.closest?.("table") !== table) return null;
      return { cell, table, nearRight, nearLeft };
    }

    function hasPrevCellSibling(cell) {
      let prev = cell.previousElementSibling || cell.previousSibling;
      while (prev) {
        if (prev.nodeType === 1) {
          const tag = String(prev.tagName || "").toUpperCase();
          if (tag === "TD" || tag === "TH") return true;
        }
        prev = prev.previousElementSibling || prev.previousSibling;
      }
      return false;
    }

    function isOverColumnBorder(ev, root) {
      const prox = cellBorderProximity(ev, root);
      if (!prox) return false;
      if (prox.nearRight) return true;
      if (hasPrevCellSibling(prox.cell)) return true;
      const pos = grid.layoutOf(prox.table).at.get(prox.cell);
      return Boolean(pos && pos.col > 0);
    }

    function hitColumnBorder(ev, root) {
      const prox = cellBorderProximity(ev, root);
      if (!prox) return null;
      const layout = grid.layoutOf(prox.table);
      const pos = layout.at.get(prox.cell);
      if (!pos) return null;
      if (prox.nearRight) return { table: prox.table, layout, col: pos.col + pos.colSpan - 1 };
      return pos.col > 0 ? { table: prox.table, layout, col: pos.col - 1 } : null;
    }

    function onEditorPointerDown(ev) {
      if (ev.button !== undefined && ev.button !== 0) return;
      const root = editor();
      const hit = root ? hitColumnBorder(ev, root) : null;
      if (!hit) return;
      if (host.__CONSORSOFFICE_DOC_REVIEW_PANE__?.guardEditing?.(document, root)) {
        ev.preventDefault?.();
        return;
      }
      ev.preventDefault?.();
      ev.stopPropagation?.();
      const preSnap = captureWorkspaceSnapshot?.(false) ?? null;
      const existedBefore = Boolean(grid.findColgroup(hit.table));
      const targetCol = grid.ensureColgroup(hit.table, hit.layout)[hit.col];
      if (!targetCol) return;
      const startTwips = Number(targetCol.dataset.eoColTwips) || DEFAULT_COL_TWIPS;
      const startPx = Math.max(MIN_DRAG_PX, Math.round(startTwips / TWIPS_PER_PX));
      const startX = Number(ev.clientX) || 0;
      let nextTwips = startTwips;

      const onMove = (moveEv) => {
        nextTwips = Math.max(MIN_DRAG_PX, Math.round(startPx + layoutPx((Number(moveEv.clientX) || 0) - startX))) * TWIPS_PER_PX;
        targetCol.dataset.eoColTwips = String(nextTwips);
        grid.syncTableWidthFromCols(hit.table);
      };
      const onUp = () => {
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", onUp);
        if (nextTwips !== startTwips) {
          notifyMutated();
          if (preSnap) commitDeferredUndoSnapshot?.(preSnap);
          setFeedback?.(commandLabel(document, "table-cell-props") + " 완료");
        } else if (!existedBefore) {
          grid.findColgroup(hit.table)?.remove();
          hit.table.style.tableLayout = "";
          hit.table.style.width = "";
        }
      };
      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", onUp);
    }

    function setBgChoice(mode, rgb) {
      wantFillMode = mode;
      if ($("doc-cell-bg-none")) $("doc-cell-bg-none").checked = mode === "none";
      if ($("doc-cell-bg-solid")) $("doc-cell-bg-solid").checked = mode === "solid";
      paintSwatch("doc-cell-bg-color-host", mode === "solid" ? rgb : "", "doc-cell-bg-sample");
    }

    let borderControlsReady = false;
    let propsControlsReady = false;

    function ensureBorderControls() {
      if (borderControlsReady) return;
      borderControlsReady = true;
      document.querySelectorAll("#doc-cell-border-dialog [data-doc-cb-tab]").forEach((tab) => {
        tab.addEventListener("click", () => showBorderPane(tab.dataset.docCbTab));
      });
      document.querySelectorAll("#doc-cell-border-dialog [data-border-line]").forEach((item) => {
        item.replaceChildren(lineSvg(item.dataset.borderLine));
        item.addEventListener("click", () => {
          if (!LINE_SET.has(item.dataset.borderLine)) return;
          borderLine = item.dataset.borderLine;
          borderTouched = true;
          drawBorderPreview();
        });
      });
      document.querySelectorAll("#doc-cell-border-dialog [data-border-preset]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const name = btn.dataset.borderPreset;
          const active = PRESETS[name] || [];
          for (const pos of Object.keys(POSITIONS)) {
            wantEdges[pos] = name === "none" ? false : active.includes(pos) ? true : (initialEdges[pos] === "none" ? false : undefined);
          }
          borderTouched = true;
          drawBorderPreview();
        });
      });
      document.querySelectorAll("#doc-cell-border-dialog [data-border-pos]").forEach((btn) => {
        btn.addEventListener("click", () => {
          wantEdges[btn.dataset.borderPos] = wantEdges[btn.dataset.borderPos] !== true;
          borderTouched = true;
          drawBorderPreview();
        });
      });
      const picker = host.__CONSORSOFFICE_COLOR_PICKER__;
      const applyBorderColor = (picked) => {
        const rgb = normalizeHex6(picked);
        if (rgb) { borderColor = rgb; borderTouched = true; paintSwatch("doc-cell-border-color-host", rgb); drawBorderPreview(); }
      };
      const applyBgColor = (picked) => {
        if (picked === "") { setBgChoice("none", ""); return; }
        const rgb = normalizeHex6(picked);
        if (rgb) { bgColor = rgb; setBgChoice("solid", rgb); }
      };
      if (picker && $("doc-cell-border-color-host")) picker.setupColorPicker($("doc-cell-border-color-host"), applyBorderColor);
      else $("doc-cell-border-color")?.addEventListener("change", (ev) => applyBorderColor(ev.target.value));
      if (picker && $("doc-cell-bg-color-host")) picker.setupColorPicker($("doc-cell-bg-color-host"), applyBgColor, { clear: true, clearLabel: "채우기 없음" });
      else $("doc-cell-bg-color")?.addEventListener("change", (ev) => applyBgColor(ev.target.value));
      $("doc-cell-bg-none")?.addEventListener("change", () => { if ($("doc-cell-bg-none").checked) setBgChoice("none", ""); });
      $("doc-cell-bg-solid")?.addEventListener("change", () => { if ($("doc-cell-bg-solid").checked) setBgChoice("solid", bgColor); });
      $("btn-doc-cell-border-ok")?.addEventListener("click", confirmBorderBgDialog);
      $("doc-cell-border-dialog")?.querySelectorAll?.("[data-dialog-close]").forEach((b) => b.addEventListener("click", () => $("doc-cell-border-dialog").close?.()));
    }

    function ensurePropsControls() {
      if (propsControlsReady) return;
      propsControlsReady = true;
      const dlg = $("doc-table-props-dialog");
      if (!dlg) return;
      $("btn-doc-table-props-ok")?.addEventListener("click", confirmTablePropsDialog);
      dlg.querySelectorAll?.("[data-dialog-close]").forEach((b) => b.addEventListener("click", () => dlg.close?.()));
      for (const tab of dlg.querySelectorAll("[data-doc-tp-tab]")) tab.addEventListener("click", () => showPropsTab(tab.dataset.docTpTab));
      for (const name of ["doc-tp-align", "doc-tp-wrap", "doc-tp-valign"]) {
        const radios = Array.from(dlg.querySelectorAll(`input[name="${name}"]`));
        for (const input of radios) {
          input.addEventListener("change", () => {
            if (input.checked) for (const other of radios) if (other !== input) other.checked = false;
            syncPropsRadio(name);
          });
        }
        syncPropsRadio(name);
      }
      for (const [toggleId, inputId] of [
        ["doc-tp-table-width-on", "doc-tp-table-width"],
        ["doc-tp-row-height-on", "doc-tp-row-height"],
        ["doc-tp-col-width-on", "doc-table-col-width"],
        ["doc-tp-cell-width-on", "doc-tp-cell-width"],
      ]) {
        $(toggleId)?.addEventListener("change", () => syncPropsCheck(toggleId, inputId));
        syncPropsCheck(toggleId, inputId);
      }
      const mirrorColWidth = (source) => {
        const other = source.id === "doc-table-col-width" ? $("doc-tp-cell-width") : $("doc-table-col-width");
        if (other) other.value = source.value;
      };
      $("doc-table-col-width")?.addEventListener("input", (ev) => mirrorColWidth(ev.target));
      $("doc-tp-cell-width")?.addEventListener("input", (ev) => mirrorColWidth(ev.target));
      $("btn-doc-table-props-border")?.addEventListener("click", () => {
        dlg.close?.();
        ensureBorderControls();
        run("table-border-bg");
      });
    }

    function bind() {
      const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
      if (lazy?.onHydrate) {
        lazy.onHydrate("doc-cell-border-dialog", ensureBorderControls, document);
        lazy.onHydrate("doc-table-props-dialog", ensurePropsControls, document);
      } else {
        ensureBorderControls();
        ensurePropsControls();
      }
      const root = editor();
      root?.addEventListener("pointerdown", onEditorPointerDown);
      let lastCursor = "";
      root?.addEventListener("pointermove", (ev) => {
        if (!root.style) return;
        const nextCursor = !host.__CONSORSOFFICE_DOC_REVIEW_PANE__?.isEditingBlocked?.(root) && isOverColumnBorder(ev, root) ? "col-resize" : "";
        if (nextCursor !== lastCursor || (nextCursor && root.style.cursor !== nextCursor)) {
          lastCursor = nextCursor;
          root.style.cursor = nextCursor;
        }
      });
    }

    const handles = (cmd) => Object.hasOwn(HWP_COMMAND_LABELS, cmd);

    function run(cmd) {
      const sel = selectionAt();
      if (!sel) { setFeedback?.("표 안에서 사용"); return { changed: false }; }
      if (cmd === "table-border-bg") {
        ensureBorderControls();
        activeSel = sel;
        loadBorderBgDialog(sel);
        const dlg = $("doc-cell-border-dialog");
        if (dlg && !dlg.open) dlg.showModal?.();
        return { changed: false, openedDialog: true };
      }
      if (cmd === "table-cell-props") { ensurePropsControls(); openTablePropsDialog(sel); return { changed: false, openedDialog: true }; }
      if (cmd === "table-col-equal") {
        const res = withUndo(() => grid.equalizeColumns(sel.table, sel.from, sel.to));
        if (res.changed) { placeCaret(res.cell ?? sel.from); setFeedback?.(commandLabel(document, cmd) + " 완료"); }
        return res;
      }
      return { changed: false };
    }

    return { bind, handles, run };
  }

  host.__CONSORSOFFICE_DOC_TABLE_STYLE__ = { normalizeHex6, normalizeEdgeSlot, edgeToCss, parseBordersAttr, writeCellBorders, writeCellFill };
  host.__CONSORSOFFICE_CREATE_DOC_TABLE_STYLE__ = createDocTableStyle;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
