(function (host) {
  "use strict";

  // Pages Format sidebar object-specific tabs (`이미지` · `도형` · `표` · `차트`, PD-488).
  // Reuse (구현 원칙 3단계): (1) no external library; (2) reuses `doc-word-commands.js`,
  // `doc-word-image.js`, `doc-dialogs-ext.js`, `doc-object-layer.js`, `doc-text-box-format.js`,
  // and `sheet-chart-svg.js`; (3) adds sidebar synchronization and direct object property edits.

  const SAFE_HEX_RE = /^#?([0-9a-fA-F]{6})$/;
  const ALLOWED_CHART_TYPES = new Set([
    "column", "bar", "line", "pie", "area", "scatter", "doughnut", "radar",
  ]);
  const ALLOWED_LEGENDS = new Set(["none", "top", "bottom", "left", "right"]);
  const ALLOWED_WRAPS = new Set(["inline", "square", "top-bottom", "behind", "front"]);
  const MAX_ALT_CHARS = 2000;
  const MAX_TITLE_CHARS = 200;
  const EMU_PER_MM = 36000;
  const EMU_PER_CM = 360000;
  const PX_PER_EMU = 1 / 9525;
  const MIN_TB_EMU = 36000;
  const MAX_TB_EMU = 20116800;
  const OBJ_SELECTOR = "img.doc-inline-image, figure.eo-doc-shape, .eo-textbox, figure.eo-doc-chart";
  const CONTEXT_TABS = Object.freeze({
    image: ["image", "style"],
    chart: ["chart", "style"],
    shape: ["shape", "style", "layout"],
    table: ["table", "style", "layout"],
    toc: ["style", "layout", "more", "toc"],
    text: ["style", "layout", "more"],
  });

  function createPagesObjectTabs(ctx) {
    const { doc, deps, byId, triggerCmd, switchTab, syncContextTabs, syncInspectorValues } = ctx;
    let lastAutoKind = null;

    const editorOf = () => byId("doc-editor");
    const runsOf = () => deps.getDocRuns?.() || host.__EASYOFFICE_DOC_RUNS_CONTROLLER__ || null;

    function isTocContext(clickTarget = null) {
      const editor = editorOf();
      if (!editor) return false;
      if (host.__EASYOFFICE_PAGES_TOC_SIDEBAR__?.isTocEditing?.()) return true;
      const clickEl = clickTarget?.nodeType === 3 ? clickTarget.parentNode : clickTarget;
      if (clickEl && editor.contains(clickEl)) {
        const clickToc = clickEl.closest?.("nav.eo-doc-toc:not([data-eo-toc-source])");
        return Boolean(clickToc && editor.contains(clickToc));
      }
      const sel = doc.defaultView?.getSelection?.() ?? host.getSelection?.();
      const liveAnchor = sel?.rangeCount > 0 ? sel.getRangeAt(0).startContainer : null;
      const anchor = liveAnchor || runsOf()?.currentRange?.()?.startContainer || null;
      const el = anchor?.nodeType === 3 ? anchor.parentNode : anchor;
      const toc = el?.closest?.("nav.eo-doc-toc:not([data-eo-toc-source])");
      return Boolean(toc && editor.contains(toc));
    }

    function runDocCmd(cmd) {
      const editor = editorOf();
      const runs = runsOf();
      if (editor && runs && host.__EASYOFFICE_DOC_WORD_COMMANDS__?.has?.(cmd)) {
        host.__EASYOFFICE_DOC_WORD_COMMANDS__.run(cmd, { module: "DOC", document: doc, editor, runs });
        syncInspectorValues();
        return;
      }
      triggerCmd(cmd);
      syncInspectorValues();
    }

    function guardEdit() {
      const editor = editorOf();
      return Boolean(host.__EASYOFFICE_DOC_REVIEW_PANE__?.guardEditing?.(doc, editor));
    }

    function activeSelectionTargets(clickTarget = null) {
      const editor = editorOf();
      if (!editor) return { kind: null, img: null, shape: null, table: null, chart: null };
      const clickEl = clickTarget?.nodeType === 3 ? clickTarget.parentNode : clickTarget;
      const clickInEditor = Boolean(clickEl && editor.contains(clickEl));
      const clickObj = clickInEditor ? clickEl.closest?.(OBJ_SELECTOR) || null : null;
      const nonObjClick = clickInEditor && !clickObj;

      // Non-object clicks (plain paragraph, table cell, TOC) take precedence over stale object selection.
      const selected = nonObjClick ? null : (clickObj || editor.querySelector?.(".eo-doc-obj-selected") || null);
      const sel = doc.defaultView?.getSelection?.() ?? host.getSelection?.();
      const anchor = sel?.rangeCount > 0 ? sel.getRangeAt(0).startContainer : null;
      const anchorEl = anchor?.nodeType === 3 ? anchor.parentNode : anchor;
      const probeEl = nonObjClick ? clickEl : (clickObj || anchorEl || clickEl);

      const img = (selected?.tagName === "IMG" ? selected : null)
        || (nonObjClick ? null : probeEl?.closest?.("img.doc-inline-image"))
        || editor.querySelector?.("img.doc-inline-image")
        || null;
      const shape = (selected?.classList?.contains?.("eo-doc-shape") || selected?.classList?.contains?.("eo-textbox") ? selected : null)
        || (nonObjClick ? null : probeEl?.closest?.("figure.eo-doc-shape, .eo-textbox"))
        || editor.querySelector?.("figure.eo-doc-shape, .eo-textbox")
        || null;
      const chart = (selected?.classList?.contains?.("eo-doc-chart") ? selected : null)
        || (nonObjClick ? null : probeEl?.closest?.("figure.eo-doc-chart"))
        || editor.querySelector?.("figure.eo-doc-chart")
        || null;
      const rawTable = probeEl?.closest?.("table") || null;
      const table = (rawTable && !rawTable.classList?.contains?.("eo-doc-chart-data") && editor.contains(rawTable))
        ? rawTable
        : (editor.querySelector?.("table:not(.eo-doc-chart-data)") || null);

      let kind = null;
      if (selected?.tagName === "IMG") kind = "image";
      else if (selected?.classList?.contains?.("eo-doc-shape") || selected?.classList?.contains?.("eo-textbox")) kind = "shape";
      else if (selected?.classList?.contains?.("eo-doc-chart")) kind = "chart";
      else if (rawTable && !rawTable.classList?.contains?.("eo-doc-chart-data") && editor.contains(rawTable)) kind = "table";
      else if (!nonObjClick && probeEl?.closest?.(".eo-textbox")) kind = "shape";

      return { kind, img, shape, table, chart };
    }

    function syncObjectTabs(autoSwitch = false, clickTarget = null) {
      const { kind, img, shape, chart } = activeSelectionTargets(clickTarget);
      const ctxKey = kind || (isTocContext(clickTarget) ? "toc" : "text");
      syncContextTabs?.(CONTEXT_TABS[ctxKey] || CONTEXT_TABS.text);
      if (autoSwitch && kind && kind !== lastAutoKind) {
        switchTab(kind);
      }
      lastAutoKind = kind;

      const wrapSel = byId("pages-obj-img-wrap");
      if (wrapSel && doc.activeElement !== wrapSel) {
        const w = String(img?.dataset?.eoImageWrap || "inline");
        wrapSel.value = ALLOWED_WRAPS.has(w) ? w : "inline";
        host.__EASYOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(wrapSel);
      }
      const imgAlt = byId("pages-obj-img-alt");
      if (imgAlt && doc.activeElement !== imgAlt) {
        imgAlt.value = String(img?.dataset?.eoImageAlt || img?.getAttribute?.("alt") || "");
      }

      const shFill = byId("pages-obj-shape-fill");
      const shStroke = byId("pages-obj-shape-stroke");
      const shStrokeW = byId("pages-obj-shape-strokew");
      const shW = byId("pages-obj-shape-w");
      const shH = byId("pages-obj-shape-h");
      if (shape) {
        const ds = shape.dataset || {};
        const isTb = Boolean(shape.classList?.contains?.("eo-textbox"));
        const fillHex = isTb ? (ds.eoTbFill || "") : (ds.eoShapeFill || "");
        if (shFill && doc.activeElement !== shFill) {
          if (SAFE_HEX_RE.test(fillHex)) {
            shFill.value = fillHex.startsWith("#") ? fillHex : `#${fillHex}`;
          } else {
            shFill.value = shFill.defaultValue || "#2563eb";
          }
        }
        const strokeHex = isTb ? (ds.eoTbLine || "") : (ds.eoShapeStroke || "");
        if (shStroke && doc.activeElement !== shStroke) {
          if (SAFE_HEX_RE.test(strokeHex)) {
            shStroke.value = strokeHex.startsWith("#") ? strokeHex : `#${strokeHex}`;
          } else {
            shStroke.value = shStroke.defaultValue || "#1e40af";
          }
        }
        if (shStrokeW && doc.activeElement !== shStrokeW) {
          if (isTb) {
            const tbSw = ds.eoTbBorder === "1" ? ((Number(ds.eoTbLineW) || 6) / 8) : 0;
            shStrokeW.value = String(Math.round(tbSw * 100) / 100);
          } else {
            const rawShapeSw = ds.eoShapeStrokeW !== undefined && ds.eoShapeStrokeW !== ""
              ? Number(ds.eoShapeStrokeW)
              : NaN;
            shStrokeW.value = String(Number.isFinite(rawShapeSw) ? rawShapeSw : 1.5);
          }
        }
        if (shW && doc.activeElement !== shW) {
          const wMm = isTb ? (Number(ds.eoTbW) > 0 ? Math.round(Number(ds.eoTbW) / EMU_PER_MM) : 70) : (Number(ds.eoShapeW) || 70);
          shW.value = String(Math.round(wMm) / 10);
        }
        if (shH && doc.activeElement !== shH) {
          const hMm = isTb ? (Number(ds.eoTbH) > 0 ? Math.round(Number(ds.eoTbH) / EMU_PER_MM) : 40) : (Number(ds.eoShapeH) || 40);
          shH.value = String(Math.round(hMm) / 10);
        }
      }

      const chType = byId("pages-obj-chart-type");
      const chTitle = byId("pages-obj-chart-title");
      const chLegend = byId("pages-obj-chart-legend");
      if (chart) {
        const ds = chart.dataset || {};
        if (chType && doc.activeElement !== chType) {
          const t = String(ds.eoChart || "column");
          chType.value = ALLOWED_CHART_TYPES.has(t) ? t : "column";
          host.__EASYOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(chType);
        }
        if (chTitle && doc.activeElement !== chTitle) {
          chTitle.value = String(ds.eoChartTitle || chart.querySelector?.(".eo-doc-chart-title")?.textContent || "");
        }
        if (chLegend && doc.activeElement !== chLegend) {
          const leg = String(ds.eoChartLegend || "bottom");
          chLegend.value = ALLOWED_LEGENDS.has(leg) ? leg : "bottom";
          host.__EASYOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(chLegend);
        }
      }
    }

    function applyShapeStyle(changedId = "") {
      if (guardEdit()) return;
      const { shape } = activeSelectionTargets();
      const runs = runsOf();
      if (!shape) return;
      const fillM = SAFE_HEX_RE.exec(byId("pages-obj-shape-fill")?.value || "");
      const strokeM = SAFE_HEX_RE.exec(byId("pages-obj-shape-stroke")?.value || "");
      const swStr = String(byId("pages-obj-shape-strokew")?.value ?? "").trim();
      const rawSw = swStr === "" ? NaN : Number(swStr);
      const hasValidSw = Number.isFinite(rawSw);
      const sw = hasValidSw ? Math.max(0, Math.min(24, rawSw)) : 1.5;
      const wStr = String(byId("pages-obj-shape-w")?.value ?? "").trim();
      const hStr = String(byId("pages-obj-shape-h")?.value ?? "").trim();
      const rawW = wStr === "" ? NaN : Number(wStr);
      const rawH = hStr === "" ? NaN : Number(hStr);
      const wMm = Number.isFinite(rawW) ? Math.max(10, Math.min(300, Math.round(rawW * 10))) : null;
      const hMm = Number.isFinite(rawH) ? Math.max(10, Math.min(300, Math.round(rawH * 10))) : null;
      const fillChanged = changedId === "pages-obj-shape-fill";
      const strokeChanged = changedId === "pages-obj-shape-stroke";
      const strokeWChanged = changedId === "pages-obj-shape-strokew" && hasValidSw;
      const wChanged = changedId === "pages-obj-shape-w";
      const hChanged = changedId === "pages-obj-shape-h";
      const mutate = () => {
        if (shape.classList?.contains?.("eo-textbox")) {
          const tbFmt = host.__EASYOFFICE_DOC_TEXT_BOX_FORMAT__;
          if (fillChanged || strokeChanged || strokeWChanged) {
            const prevLook = tbFmt?.lookOf?.(shape) || {};
            const prevBorder = shape.dataset.eoTbBorder === "1";
            const nextBorder = strokeWChanged ? sw > 0 : (strokeChanged ? true : prevBorder);
            const nextLook = {};
            if (nextBorder) {
              nextLook.color = (strokeChanged && strokeM)
                ? strokeM[1].toUpperCase()
                : (prevLook.color || "000000");
              const effSw = strokeWChanged
                ? sw
                : (prevBorder ? ((prevLook.eighths || 6) / 8) : (hasValidSw && sw > 0 ? sw : 0.75));
              nextLook.eighths = Math.max(2, Math.min(96, Math.round(effSw * 8)));
              if (prevLook.dash) nextLook.dash = prevLook.dash;
            }
            if (prevLook.direction) nextLook.direction = prevLook.direction;
            const nextFill = fillChanged && fillM
              ? fillM[1].toUpperCase()
              : (shape.dataset.eoTbFill || "");
            if (tbFmt?.paint) {
              tbFmt.paint(shape, { look: nextLook, fill: nextFill, border: nextBorder });
            } else {
              if (nextFill) shape.dataset.eoTbFill = nextFill;
              else delete shape.dataset.eoTbFill;
              shape.dataset.eoTbBorder = nextBorder ? "1" : "0";
            }
          }
          const curWMm = Number(shape.dataset.eoTbW) > 0 ? Math.round(Number(shape.dataset.eoTbW) / EMU_PER_MM) : null;
          const curHMm = Number(shape.dataset.eoTbH) > 0 ? Math.round(Number(shape.dataset.eoTbH) / EMU_PER_MM) : null;
          const expectedWMm = curWMm ?? 70;
          const expectedHMm = curHMm ?? 40;
          if (wMm && (wChanged || wMm !== expectedWMm)) {
            const wEmu = Math.min(MAX_TB_EMU, Math.max(MIN_TB_EMU, Math.round(wMm * EMU_PER_MM)));
            shape.dataset.eoTbW = String(wEmu);
            shape.style.width = `${Math.round(wEmu * PX_PER_EMU)}px`;
          }
          if (hMm && (hChanged || hMm !== expectedHMm)) {
            const hEmu = Math.min(MAX_TB_EMU, Math.max(MIN_TB_EMU, Math.round(hMm * EMU_PER_MM)));
            shape.dataset.eoTbH = String(hEmu);
            shape.style.height = `${Math.round(hEmu * PX_PER_EMU)}px`;
          }
        } else {
          const svg = shape.querySelector?.("svg.eo-doc-shape-svg");
          const prim = svg?.querySelector?.("rect, ellipse, polygon, path");
          if (fillChanged && fillM) {
            const hex = `#${fillM[1].toUpperCase()}`;
            shape.dataset.eoShapeFill = hex;
            prim?.setAttribute("fill", hex);
          }
          if (strokeChanged && strokeM) {
            const hex = `#${strokeM[1].toUpperCase()}`;
            shape.dataset.eoShapeStroke = hex;
            prim?.setAttribute("stroke", hex);
          }
          if (strokeWChanged) {
            shape.dataset.eoShapeStrokeW = String(sw);
            prim?.setAttribute("stroke-width", String(sw));
          }
          const curWMm = Number(shape.dataset.eoShapeW) || null;
          const curHMm = Number(shape.dataset.eoShapeH) || null;
          const expectedWMm = curWMm ?? 70;
          const expectedHMm = curHMm ?? 40;
          if (wMm && (wChanged || wMm !== expectedWMm)) {
            shape.dataset.eoShapeW = String(wMm);
            if (svg) {
              svg.setAttribute("width", `${wMm}mm`);
              svg.style.width = `${wMm}mm`;
            }
          }
          if (hMm && (hChanged || hMm !== expectedHMm)) {
            shape.dataset.eoShapeH = String(hMm);
            if (svg) {
              svg.setAttribute("height", `${hMm}mm`);
              svg.style.height = `${hMm}mm`;
            }
          }
        }
        return { changed: true };
      };
      if (runs?.withUndo) runs.withUndo(mutate);
      else mutate();
      syncObjectTabs(false);
    }

    function applyChartProps() {
      if (guardEdit()) return;
      const { chart } = activeSelectionTargets();
      const runs = runsOf();
      if (!chart) return;
      const rawType = String(byId("pages-obj-chart-type")?.value || "column");
      const chartType = ALLOWED_CHART_TYPES.has(rawType) ? rawType : "column";
      const rawLeg = String(byId("pages-obj-chart-legend")?.value || "bottom");
      const legend = ALLOWED_LEGENDS.has(rawLeg) ? rawLeg : "bottom";
      const title = String(byId("pages-obj-chart-title")?.value || "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, MAX_TITLE_CHARS);
      const mutate = () => {
        chart.dataset.eoChart = chartType;
        chart.dataset.eoChartLegend = legend;
        chart.dataset.eoChartTitle = title;
        const heading = chart.querySelector?.(".eo-doc-chart-title");
        if (heading) heading.textContent = title;
        let parsed = null;
        try {
          parsed = JSON.parse(chart.dataset.eoChartJson || "null");
        } catch {
          parsed = null;
        }
        const svgApi = host.__EASYOFFICE_SHEET_CHART_SVG__;
        const utils = host.__EASYOFFICE_SHEET_UTILS__;
        const oldSvg = chart.querySelector?.("svg");
        if (
          svgApi?.renderChartSvg
          && utils?.colIndexToLetters
          && Array.isArray(parsed?.categories)
          && parsed.categories.length > 0
          && Array.isArray(parsed?.series)
          && parsed.series.length > 0
          && oldSvg
        ) {
          const map = { A1: { value: "항목", t: "s" } };
          parsed.categories.forEach((cat, r) => {
            map["A" + (r + 2)] = { value: String(cat ?? ""), t: "s" };
          });
          parsed.series.forEach((ser, sIdx) => {
            const col = utils.colIndexToLetters(sIdx + 1);
            map[col + "1"] = { value: String(ser?.name ?? ""), t: "s" };
            const vals = Array.isArray(ser?.values) ? ser.values : [];
            parsed.categories.forEach((_, r) => {
              const num = Number.isFinite(vals[r]) ? vals[r] : 0;
              map[col + (r + 2)] = { value: String(num) };
            });
          });
          const nextSvg = svgApi.renderChartSvg({
            document: doc,
            sheetName: "DocChart",
            sheetDataStore: { DocChart: map },
            chart: {
              chartType,
              title,
              legend,
              dataRange: "A1:" + utils.colIndexToLetters(parsed.series.length) + (parsed.categories.length + 1),
            },
            width: 460,
            height: 240,
          });
          if (nextSvg) oldSvg.replaceWith(nextSvg);
        }
        return { changed: true };
      };
      if (runs?.withUndo) runs.withUndo(mutate);
      else mutate();
      syncObjectTabs(false);
    }

    function bindObjectTabs() {
      byId("pages-obj-img-wrap")?.addEventListener("change", (ev) => {
        const w = String(ev.target.value || "inline");
        if (!ALLOWED_WRAPS.has(w)) return;
        runDocCmd(`image-wrap-${w}`);
      });
      byId("pages-obj-img-alt")?.addEventListener("change", (ev) => {
        if (guardEdit()) return;
        const { img } = activeSelectionTargets();
        const runs = runsOf();
        if (!img) return;
        const clean = String(ev.target.value || "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, MAX_ALT_CHARS);
        ev.target.value = clean;
        const mutate = () => {
          img.dataset.eoImageAlt = clean;
          img.setAttribute("alt", clean);
          return { changed: true };
        };
        if (runs?.withUndo) runs.withUndo(mutate);
        else mutate();
      });
      for (const id of [
        "pages-obj-shape-fill",
        "pages-obj-shape-stroke",
        "pages-obj-shape-strokew",
        "pages-obj-shape-w",
        "pages-obj-shape-h",
      ]) {
        byId(id)?.addEventListener("change", () => applyShapeStyle(id));
      }
      for (const id of ["pages-obj-chart-type", "pages-obj-chart-title", "pages-obj-chart-legend"]) {
        byId(id)?.addEventListener("change", applyChartProps);
      }
      byId("btn-pages-obj-chart-edit")?.addEventListener("click", () => {
        const { chart } = activeSelectionTargets();
        if (chart) chart.dispatchEvent(new host.Event("dblclick", { bubbles: true }));
        else triggerCmd("insert-chart");
      });
      for (const btn of doc.querySelectorAll("[data-pages-obj-cmd]")) {
        btn.addEventListener("click", () => runDocCmd(btn.dataset.pagesObjCmd));
      }
      editorOf()?.addEventListener("click", (ev) => {
        if (byId("app")?.dataset?.docFlavor === "pages") syncObjectTabs(true, ev?.target || null);
      });
    }

    return {
      bindObjectTabs,
      syncObjectTabs,
      activeSelectionTargets,
    };
  }

  host.__EASYOFFICE_CREATE_PAGES_OBJECT_TABS__ = createPagesObjectTabs;
})(globalThis.__EASYOFFICE_HOST_ENV__ || globalThis);
