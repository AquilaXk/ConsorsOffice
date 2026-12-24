(function (host) {
  "use strict";

  // The 맞춤, 테두리 and 보호 panes of the 셀 서식 dialog (PD-207, PD-216; the 보호 pane has 잠금 and 숨기기, as in the Korean spreadsheet help). The dialog is the number format dialog of
  // sheet-numfmt-ui.js with tabs; this module fills the other two panes from the selection and writes them
  // back in one undoable step. The border pane follows the reference editor's cell border dialog
  // (`cell-border-bg-dialog.ts`): a grid of line kinds, a color, preset buttons and the positions around a
  // preview of the cell.

  const H_OPTIONS = [["", "일반"], ["left", "왼쪽"], ["center", "가운데"], ["right", "오른쪽"], ["justify", "양쪽 맞춤"]];
  const V_OPTIONS = [["top", "위쪽"], ["middle", "가운데"], ["bottom", "아래쪽"]];
  const FONT_FAMILIES = [
    ["", "기본 글꼴 (맑은 고딕)"], ["맑은 고딕", "맑은 고딕"], ["함초롬돋움", "함초롬돋움"],
    ["함초롬바탕", "함초롬바탕"], ["나눔고딕", "나눔고딕"], ["돋움", "돋움"], ["바탕", "바탕"],
    ["Arial", "Arial"], ["Calibri", "Calibri"], ["Times New Roman", "Times New Roman"], ["Courier New", "Courier New"],
  ];
  const FONT_SIZES = ["", ...host.__CONSORSOFFICE_SHEET_LOOK__.FONT_SIZE_STEPS.map(String)];
  const MIXED = [["mixed", "혼합"]];
  function cssPxToPtStr(pxStr) {
    const m = /^(\d+(?:\.\d+)?)px$/.exec(String(pxStr || "").trim());
    if (!m) return "";
    const pt = Number(m[1]) * 0.75;
    const half = Math.round(pt * 2) / 2;
    return String(Math.abs(pt - half) < 0.08 ? half : Math.round(pt * 10) / 10);
  }
  // Position -> [plan kind, preview line [x1, y1, x2, y2] in a 160 x 120 box].
  const POSITIONS = {
    t: ["top", [12, 12, 148, 12]],
    b: ["bottom", [12, 108, 148, 108]],
    l: ["left", [12, 12, 12, 108]],
    r: ["right", [148, 12, 148, 108]],
    h: ["innerH", [12, 60, 148, 60]],
    v: ["innerV", [80, 12, 80, 108]],
    du: ["diagonalUp", [12, 108, 148, 12]],
    dd: ["diagonalDown", [12, 12, 148, 108]],
  };
  const PRESETS = { none: [], outer: ["t", "b", "l", "r"], inner: ["h", "v"], all: ["t", "b", "l", "r", "h", "v"] };
  const DASH = { thin: "", hair: "3 2", dotted: "2 2", dashed: "5 3", dashDot: "6 2 2 2", dashDotDot: "2 2 2 2 6 2", mediumDashDotDot: "2 2 2 2 6 2", mediumDashDot: "7 2 3 2", mediumDashed: "6 3", medium: "", thick: "", slantDashDot: "6 2 3 2", double: "" };
  const STROKE = { thin: 1, hair: 1, dotted: 1, dashed: 1, dashDot: 1, dashDotDot: 1, mediumDashDotDot: 2, mediumDashDot: 2, mediumDashed: 2, medium: 2, thick: 3, slantDashDot: 2, double: 1 };
  const SVG_NS = "http://www.w3.org/2000/svg";

  function createSheetLookUi(deps) {
    const { document, kit, ops, getRange, getRanges } = deps;
    const look = host.__CONSORSOFFICE_SHEET_LOOK__;
    const layoutApi = host.__CONSORSOFFICE_SHEET_LAYOUT__;
    const { $, val, checked, setVal, setChecked, fillOptions, fireChange, note } = kit;
    let ready = false;
    let loaded = { h: "", v: "bottom", wrap: "", rot: "" };
    let rotTouched = false;
    let loadedMerge = "";
    let loadedFont = { family: "", size: "" };
    let initial = {};
    let want = {};
    let line = "thin";
    let color = look.DEFAULT_COLOR;
    let borderTouched = false;
    let loadedLocks = { locked: "1", hidden: "" };
    // The 글꼴 and 채우기 panes: the colors the selection has ("" none, "mixed", `rrggbb`) and the ones chosen.
    let loadedColors = { fill: "", fontColor: "" };
    let wantColors = {};
    let suppressSample = false;

    const tabs = () => [...document.querySelectorAll("#sheet-numfmt-dialog [data-fmt-tab]")];
    const panes = () => [...document.querySelectorAll("#sheet-numfmt-dialog [data-fmt-pane]")];

    function showPane(name, { sample = true } = {}) {
      const shown = name === "fill" ? "border" : name;
      for (const tab of tabs()) {
        const on = tab.dataset.fmtTab === shown;
        tab.setAttribute("aria-selected", String(on));
        tab.classList.toggle("active", on);
        tab.tabIndex = on ? 0 : -1;
      }
      for (const pane of panes()) {
        const paneName = pane.dataset.fmtPane;
        pane.hidden = shown === "border" ? paneName !== "border" && paneName !== "fill" : paneName !== shown;
      }
      if (sample && name === "font") updateFontSample();
    }

    function setOptions(id, pairs, value) {
      const el = $(id);
      if (!el) return;
      el.replaceChildren();
      for (const [v, label] of pairs) {
        const opt = document.createElement("option");
        opt.value = v;
        opt.textContent = label;
        el.appendChild(opt);
      }
      el.value = value;
      fireChange(el);
    }

    // ---- preview -------------------------------------------------------------------------------------
    function drawPreview() {
      const svg = $("sheet-border-preview");
      if (!svg) return;
      const fill = "fill" in wantColors ? wantColors.fill : loadedColors.fill === "mixed" ? "" : loadedColors.fill;
      if (fill && /^[0-9a-f]{6}$/i.test(fill)) svg.style.backgroundColor = "#" + fill;
      else svg.style.removeProperty("background-color");
      svg.replaceChildren();
      const grid = document.createElementNS(SVG_NS, "rect");
      grid.setAttribute("x", "12");
      grid.setAttribute("y", "12");
      grid.setAttribute("width", "136");
      grid.setAttribute("height", "96");
      grid.setAttribute("class", "sheet-border-guide");
      svg.appendChild(grid);
      for (const [pos, [, [x1, y1, x2, y2]]] of Object.entries(POSITIONS)) {
        if (want[pos] !== true) continue;
        const parts = line === "double" ? [-2, 2] : [0];
        for (const shift of parts) {
          const el = document.createElementNS(SVG_NS, "line");
          const horizontal = y1 === y2;
          el.setAttribute("x1", String(x1 + (horizontal ? 0 : shift)));
          el.setAttribute("x2", String(x2 + (horizontal ? 0 : shift)));
          el.setAttribute("y1", String(y1 + (horizontal ? shift : 0)));
          el.setAttribute("y2", String(y2 + (horizontal ? shift : 0)));
          el.setAttribute("stroke", "#" + color);
          el.setAttribute("stroke-width", String(STROKE[line] || 1));
          if (DASH[line]) el.setAttribute("stroke-dasharray", DASH[line]);
          svg.appendChild(el);
        }
      }
      for (const btn of document.querySelectorAll("#sheet-numfmt-dialog [data-border-pos]")) {
        btn.setAttribute("aria-pressed", String(want[btn.dataset.borderPos] === true));
      }
      const lineSelect = $("sheet-border-line");
      if (lineSelect && lineSelect.value !== line) lineSelect.value = line;
    }

    function touchBorder() {
      borderTouched = true;
      drawPreview();
    }

    function togglePosition(pos) {
      want[pos] = want[pos] !== true;
      touchBorder();
    }

    function applyPreset(name) {
      for (const pos of Object.keys(POSITIONS)) want[pos] = PRESETS[name].includes(pos);
      touchBorder();
    }

    function chooseLine(next) {
      if (!look.LINES.includes(next)) return;
      line = next;
      touchBorder();
    }

    // ---- load and apply ------------------------------------------------------------------------------
    function loadBorder(rg) {
      initial = ops.borderState(rg);
      want = {};
      let edge = null;
      for (const pos of Object.keys(POSITIONS)) {
        const e = initial[pos];
        want[pos] = e === "" || e === undefined ? false : e === "mixed" ? undefined : true;
        if (!edge && e && e !== "mixed") edge = look.parseEdge(e);
      }
      line = edge?.line || ops.pen.line;
      color = edge?.color || ops.pen.color;
      setVal("sheet-border-color", "#" + color);
      setVal("sheet-border-line", line);
      borderTouched = false;
      drawPreview();
    }

    function updateRotationPreview(degText) {
      const n = Number(degText);
      const valid = degText === "" || (/^-?\d+$/.test(degText) && ((n >= -90 && n <= 90) || n === 255));
      const deg = valid && degText !== "" && n !== 255 ? n : 0;
      $("sheet-align-rotation-preview")?.style?.setProperty("--rot-preview", -deg + "deg");
      for (const btn of document.querySelectorAll("#sheet-numfmt-dialog [data-rot-preset]")) {
        const on = valid && degText !== "" && Number(btn.dataset.rotPreset) === n;
        btn.setAttribute("aria-pressed", String(on));
      }
    }

    const MAX_SAMPLE_PT = 28;
    const MIN_SAMPLE_PT = 8;

    function measureSampleOverflow(sample) {
      const cw = sample.clientWidth;
      const ch = sample.clientHeight;
      if (!(cw > 0 && ch > 0)) return null;
      const cs = host.getComputedStyle?.(sample);
      const padX = cs ? (Number.parseFloat(cs.paddingLeft) || 0) + (Number.parseFloat(cs.paddingRight) || 0) : 0;
      const padY = cs ? (Number.parseFloat(cs.paddingTop) || 0) + (Number.parseFloat(cs.paddingBottom) || 0) : 0;
      const availW = Math.max(1, cw - padX - 2);
      const availH = Math.max(1, ch - padY - 2);
      const textEl = sample.querySelector?.(".sheet-font-sample-text");
      const tr = textEl?.getBoundingClientRect?.();
      const sw = sample.scrollWidth;
      const sh = sample.scrollHeight;
      const hasBox = Boolean(tr && tr.width > 0 && tr.height > 0);
      const needW = hasBox ? tr.width : (sw > cw ? sw : 0);
      const needH = hasBox ? tr.height : (sh > ch ? sh : 0);
      const overflowX = (hasBox && tr.width > availW) || sw > cw;
      const overflowY = (hasBox && tr.height > availH) || sh > ch;
      if (!overflowX && !overflowY) return null;
      const ratioW = overflowX && needW > 0 ? availW / needW : 1;
      const ratioH = overflowY && needH > 0 ? availH / needH : 1;
      return { ratio: Math.min(ratioW, ratioH), needW, needH };
    }

    function updateFontSample() {
      if (suppressSample) return;
      const sample = $("sheet-font-sample");
      if (!sample) return;
      const ff = val("sheet-font-family-select");
      const fs = val("sheet-font-size-select");
      const dfApi = host.__CONSORSOFFICE_SHEET_DEFAULT_FONT__;
      const cssFam = ff && ff !== "mixed" ? (dfApi?.quoteCssFont?.(ff) || ("'" + ff + "'")) : "";
      const rawPt = fs && fs !== "mixed" ? Number.parseFloat(fs) : NaN;
      const previewPt = Number.isFinite(rawPt) && rawPt > 0 ? Math.min(rawPt, MAX_SAMPLE_PT) : NaN;
      if (cssFam) sample.style.setProperty("--sample-font", cssFam);
      else sample.style.removeProperty("--sample-font");
      if (Number.isFinite(previewPt)) sample.style.setProperty("--sample-size", previewPt + "pt");
      else sample.style.removeProperty("--sample-size");
      let fitPt = Number.isFinite(previewPt) ? previewPt : 11;
      const minFloor = Math.min(MIN_SAMPLE_PT, fitPt);
      let over = measureSampleOverflow(sample);
      for (let step = 0; over && fitPt > minFloor && step < 6; step += 1) {
        const scaled = Math.floor(fitPt * over.ratio * 2) / 2;
        const nextPt = Math.max(minFloor, step === 0 ? scaled : Math.min(fitPt - 0.5, scaled));
        if (!(nextPt < fitPt)) break;
        const prevW = over.needW;
        const prevH = over.needH;
        fitPt = nextPt;
        sample.style.setProperty("--sample-size", fitPt + "pt");
        over = measureSampleOverflow(sample);
        if (over && !(over.needW < prevW || over.needH < prevH)) break;
      }
    }

    function mergeStateOf(ranges) {
      const sheet = deps.getActiveSheetName?.() ?? "";
      if (!layoutApi) return { state: "", canMerge: false };
      let anyMulti = false;
      let mergedCount = 0;
      let partial = false;
      for (const rg of ranges) {
        if (rg.r2 > rg.r1 || rg.c2 > rg.c1) anyMulti = true;
        const hits = layoutApi.mergesIn(sheet, rg.r1, rg.c1, rg.r2, rg.c2);
        if (hits.length === 1 && hits[0].r1 === rg.r1 && hits[0].c1 === rg.c1 && hits[0].r2 === rg.r2 && hits[0].c2 === rg.c2) {
          mergedCount += 1;
        } else if (hits.length > 0) {
          partial = true;
        }
      }
      const canMerge = anyMulti || mergedCount > 0 || partial;
      const state = partial ? "mixed" : mergedCount === ranges.length ? "1" : mergedCount > 0 ? "mixed" : "";
      return { state, canMerge };
    }

    function loadAlign(ranges, precomputed) {
      const states = precomputed || ops.states(ranges);
      const { textAlign: h, verticalAlign: v, wrap, textRotation } = states;
      const indent = states.indent || "";
      const shrink = states.shrinkToFit || "";
      loaded = { h, v: v === "" ? "bottom" : v, wrap, rot: textRotation || "", indent, shrink };
      rotTouched = false;
      setOptions("sheet-align-h-select", h === "mixed" ? [...MIXED, ...H_OPTIONS] : H_OPTIONS, h);
      setOptions("sheet-align-v-select", v === "mixed" ? [...MIXED, ...V_OPTIONS] : V_OPTIONS, loaded.v);
      const box = $("sheet-align-wrap");
      if (box) box.indeterminate = wrap === "mixed";
      setChecked("sheet-align-wrap", wrap === "1");
      const indentInput = $("sheet-align-indent");
      if (indentInput) {
        indentInput.value = indent === "mixed" ? "" : String(Number(indent) || 0);
        indentInput.placeholder = indent === "mixed" ? "혼합" : "0";
      }
      const fitBox = $("sheet-align-fit");
      if (fitBox) {
        fitBox.indeterminate = shrink === "mixed";
        fitBox.checked = shrink === "1";
      }
      const mInfo = mergeStateOf(ranges);
      loadedMerge = mInfo.state;
      const mBox = $("sheet-align-merge");
      if (mBox) {
        mBox.disabled = !mInfo.canMerge;
        mBox.indeterminate = mInfo.state === "mixed";
        mBox.checked = mInfo.state === "1";
      }
      const rotInput = $("sheet-align-rotation");
      if (rotInput) {
        rotInput.value = loaded.rot === "mixed" ? "" : loaded.rot;
        rotInput.placeholder = loaded.rot === "mixed" ? "혼합" : "0";
        updateRotationPreview(rotInput.value.trim());
      }
    }

    function loadFont(ranges, precomputed, { sample = true } = {}) {
      const { fontFamily, fontSize } = precomputed || ops.states(ranges);
      const sizePt = fontSize === "mixed" ? "mixed" : cssPxToPtStr(fontSize);
      loadedFont = { family: fontFamily || "", size: sizePt };
      const famPairs = [...FONT_FAMILIES];
      if (loadedFont.family && loadedFont.family !== "mixed" && !famPairs.some(([v]) => v === loadedFont.family)) {
        famPairs.push([loadedFont.family, loadedFont.family]);
      }
      suppressSample = true;
      setOptions("sheet-font-family-select", loadedFont.family === "mixed" ? [...MIXED, ...famPairs] : famPairs, loadedFont.family);
      const sizePairs = FONT_SIZES.map((s) => [s, s === "" ? "자동" : s]);
      if (sizePt && sizePt !== "mixed" && !FONT_SIZES.includes(sizePt)) sizePairs.push([sizePt, sizePt]);
      setOptions("sheet-font-size-select", sizePt === "mixed" ? [...MIXED, ...sizePairs] : sizePairs, sizePt);
      suppressSample = false;
      if (sample) updateFontSample();
    }

    // The 보호 pane: 잠금 and 숨기기 of the selection. A protected sheet shows them but does not change them.
    function loadProtect(rg) {
      loadedLocks = ops.protectStates(rg);
      const off = host.__CONSORSOFFICE_SHEET_PROTECT__?.isOn(deps.getActiveSheetName?.() ?? "") === true;
      for (const [id, state] of [["sheet-protect-cell-locked", loadedLocks.locked], ["sheet-protect-cell-hidden", loadedLocks.hidden]]) {
        const box = $(id);
        if (!box) continue;
        box.indeterminate = state === "mixed";
        box.checked = state === "1";
        box.disabled = off;
      }
    }

    // ---- colors ----------------------------------------------------------------------------------------
    // Shows `rgb` ("" for none or mixed) in the chip of the host `hostId` and in the sample.
    function showColor(key) {
      const rgb = key in wantColors ? wantColors[key] : loadedColors[key] === "mixed" ? "" : loadedColors[key];
      const [hostId, sampleId, prop] = key === "fill" ? ["sheet-bgcolor-host", "sheet-fill-sample", "--sample-fill"] : ["sheet-fcolor-host", "sheet-font-sample", "--sample-text"];
      $(hostId)?.querySelector?.(".dialog-swatch-chip")?.style?.setProperty("--dialog-swatch", rgb ? "#" + rgb : "");
      $(sampleId)?.style?.setProperty(prop, rgb ? "#" + rgb : "");
    }

    function loadColors(rg, precomputed) {
      const { fill, fontColor } = precomputed || ops.states(rg);
      loadedColors = { fill, fontColor };
      wantColors = {};
      showColor("fill");
      showColor("fontColor");
    }

    // The colors the panes changed: `{ fill, fontColor }`, each only when it was chosen ("" removes it).
    function colorValues() {
      const out = {};
      for (const key of ["fill", "fontColor"]) if (key in wantColors && wantColors[key] !== loadedColors[key]) out[key] = wantColors[key];
      return out;
    }

    function chooseColor(key, picked) {
      const rgb = picked === "" ? "" : look.normalizeColor(picked);
      if (rgb === null) return;
      wantColors[key] = rgb;
      showColor(key);
      if (key === "fill") drawPreview();
    }

    // `open(pane)`: loads the panes from the selection and shows `pane`. `{ sample: false }` skips the
    // font sample fit check so the caller can run it once after opening the dialog.
    function open(pane, { sample = true } = {}) {
      ensureControls();
      const ranges = typeof getRanges === "function" ? getRanges() : [getRange()];
      const state = ops.states(ranges);
      loadColors(ranges, state);
      loadAlign(ranges, state);
      loadFont(ranges, state, { sample: false });
      loadBorder(ranges);
      loadProtect(ranges);
      showPane(pane, { sample });
      if (sample && pane !== "font") updateFontSample();
    }

    // Loads all panes directly from a style object without reading or mutating any sheet cell (PD-476).
    function openForStyle(styleObj, pane = "numfmt", { sample = true } = {}) {
      ensureControls();
      const st = styleObj || {};
      loadedColors = { fill: st.fill || "", fontColor: st.fontColor || "" };
      wantColors = {};
      showColor("fill");
      showColor("fontColor");

      const h = st.textAlign || "";
      const v = st.verticalAlign || "bottom";
      const wrap = st.wrap ? "1" : "";
      const rot = st.textRotation ? String(st.textRotation) : "";
      const indent = st.indent ? String(st.indent) : "";
      const shrink = st.shrinkToFit ? "1" : "";
      loaded = { h, v, wrap, rot, indent, shrink };
      rotTouched = false;
      setOptions("sheet-align-h-select", H_OPTIONS, h);
      setOptions("sheet-align-v-select", V_OPTIONS, v);
      const wrapBox = $("sheet-align-wrap");
      if (wrapBox) wrapBox.indeterminate = false;
      setChecked("sheet-align-wrap", wrap === "1");
      const indentInput = $("sheet-align-indent");
      if (indentInput) {
        indentInput.value = String(Number(indent) || 0);
        indentInput.placeholder = "0";
      }
      const fitBox = $("sheet-align-fit");
      if (fitBox) {
        fitBox.disabled = false;
        fitBox.indeterminate = false;
        fitBox.checked = shrink === "1";
      }
      loadedMerge = "";
      const mBox = $("sheet-align-merge");
      if (mBox) {
        mBox.disabled = true;
        mBox.indeterminate = false;
        mBox.checked = false;
      }
      const rotInput = $("sheet-align-rotation");
      if (rotInput) {
        rotInput.value = rot;
        rotInput.placeholder = "0";
        updateRotationPreview(rot);
      }

      const sizePt = cssPxToPtStr(st.fontSize);
      loadedFont = { family: st.fontFamily || "", size: sizePt };
      const famPairs = [...FONT_FAMILIES];
      if (loadedFont.family && !famPairs.some(([vOpt]) => vOpt === loadedFont.family)) {
        famPairs.push([loadedFont.family, loadedFont.family]);
      }
      suppressSample = true;
      setOptions("sheet-font-family-select", famPairs, loadedFont.family);
      const sizePairs = FONT_SIZES.map((s) => [s, s === "" ? "자동" : s]);
      if (sizePt && !FONT_SIZES.includes(sizePt)) sizePairs.push([sizePt, sizePt]);
      setOptions("sheet-font-size-select", sizePairs, sizePt);
      suppressSample = false;

      const b = st.border || {};
      initial = { t: b.t || "", b: b.b || "", l: b.l || "", r: b.r || "", h: "", v: "" };
      want = {};
      let edge = null;
      for (const pos of Object.keys(POSITIONS)) {
        const e = initial[pos];
        want[pos] = Boolean(e && e !== "mixed");
        if (!edge && e && e !== "mixed") edge = look.parseEdge(e);
      }
      line = edge?.line || ops.pen.line;
      color = edge?.color || ops.pen.color;
      setVal("sheet-border-color", "#" + color);
      setVal("sheet-border-line", line);
      borderTouched = false;
      drawPreview();

      loadedLocks = { locked: st.unlocked ? "" : "1", hidden: st.hideFormula ? "1" : "" };
      for (const [id, state] of [["sheet-protect-cell-locked", loadedLocks.locked], ["sheet-protect-cell-hidden", loadedLocks.hidden]]) {
        const box = $(id);
        if (!box) continue;
        box.indeterminate = false;
        box.checked = state === "1";
        box.disabled = false;
      }
      showPane(pane, { sample });
      if (sample && pane !== "font") updateFontSample();
    }

    // Produces an updated style object from the dialog controls without touching sheet cells or undo (PD-476).
    function collectStyle(baseStyle) {
      const next = { ...(baseStyle || {}) };
      const patch = { ...alignValues(), ...fontValues(), ...colorValues() };
      for (const [k, v] of Object.entries(patch)) {
        if (v === "" || v === 0 || v === false || v === undefined || v === null) delete next[k];
        else next[k] = v;
      }
      if (borderTouched) {
        const prevB = next.border || {};
        const edgeVal = look.edgeText(line, color);
        const nb = { t: prevB.t || "", r: prevB.r || "", b: prevB.b || "", l: prevB.l || "" };
        for (const side of ["t", "r", "b", "l"]) {
          if (want[side] === true) nb[side] = edgeVal;
          else if (want[side] === false) nb[side] = "";
        }
        if (nb.t || nb.r || nb.b || nb.l) next.border = Object.freeze(nb);
        else delete next.border;
      }
      const locks = lockValues();
      if ("locked" in locks) {
        if (locks.locked === false) next.unlocked = true;
        else delete next.unlocked;
      }
      if ("hideFormula" in locks) {
        if (locks.hideFormula) next.hideFormula = true;
        else delete next.hideFormula;
      }
      return next;
    }

    // The lock values the 보호 pane changed: `{ locked, hideFormula }`, each only when its box moved.
    function lockValues() {
      const out = {};
      const moved = (id, state) => {
        const box = $(id);
        return box && !box.disabled && (box.checked !== (state === "1") || (state === "mixed" && !box.indeterminate));
      };
      if (moved("sheet-protect-cell-locked", loadedLocks.locked)) out.locked = checked("sheet-protect-cell-locked");
      if (moved("sheet-protect-cell-hidden", loadedLocks.hidden)) out.hideFormula = checked("sheet-protect-cell-hidden");
      return out;
    }

    function alignValues() {
      const values = {};
      const h = val("sheet-align-h-select");
      const v = val("sheet-align-v-select");
      if (h !== loaded.h && h !== "mixed") values.textAlign = h;
      if (v !== loaded.v && v !== "mixed") values.verticalAlign = v === "bottom" ? "" : v;
      const box = $("sheet-align-wrap");
      const wrap = checked("sheet-align-wrap");
      if (box && (wrap !== (loaded.wrap === "1") || (loaded.wrap === "mixed" && !box.indeterminate))) values.wrap = wrap ? true : "";
      const indentInput = $("sheet-align-indent");
      if (indentInput) {
        const rawIndent = indentInput.value.trim();
        if (rawIndent !== "") {
          const n = Number(rawIndent);
          const cur = loaded.indent === "mixed" ? NaN : Number(loaded.indent || 0);
          if (Number.isInteger(n) && n >= 0 && n <= 15 && n !== cur) values.indent = n;
        } else if (loaded.indent && loaded.indent !== "0") {
          values.indent = 0;
        }
      }
      const fitBox = $("sheet-align-fit");
      if (fitBox && !fitBox.disabled) {
        const shrink = fitBox.checked;
        if (shrink !== (loaded.shrink === "1") || (loaded.shrink === "mixed" && !fitBox.indeterminate)) values.shrinkToFit = shrink ? true : false;
      }
      const rotInput = $("sheet-align-rotation");
      if (rotInput) {
        const raw = rotInput.value.trim();
        if (loaded.rot === "mixed" && raw === "" && !rotTouched) {
          // Mixed rotation kept unchanged when left blank.
        } else if (raw === "") {
          if (loaded.rot !== "" && loaded.rot !== "0") values.textRotation = 0;
        } else if (/^-?\d+$/.test(raw)) {
          const deg = Number(raw);
          if (((deg >= -90 && deg <= 90) || deg === 255) && String(deg === 0 ? "" : deg) !== loaded.rot) {
            values.textRotation = deg;
          }
        }
      }
      return values;
    }

    function fontValues() {
      const values = {};
      const ff = val("sheet-font-family-select");
      const fs = val("sheet-font-size-select");
      if (ff !== loadedFont.family && ff !== "mixed") values.fontFamily = ff;
      if (fs !== loadedFont.size && fs !== "mixed") {
        values.fontSize = fs === "" ? "" : Math.round((Number(fs) / 0.75) * 100) / 100 + "px";
      }
      return values;
    }

    function mergeValue() {
      const box = $("sheet-align-merge");
      if (!box || box.disabled) return null;
      if (box.checked && loadedMerge !== "1") return "merge";
      if (!box.checked && !box.indeterminate && loadedMerge !== "") return "unmerge";
      return null;
    }

    function validate() {
      const rotInput = $("sheet-align-rotation");
      if (rotInput) {
        const raw = rotInput.value.trim();
        if (raw !== "") {
          const n = Number(raw);
          if (!/^-?\d+$/.test(raw) || !((n >= -90 && n <= 90) || n === 255)) {
            note("sheet-numfmt-status", "방향 각도는 -90~90 사이의 정수 또는 255(세로)");
            showPane("align");
            rotInput.focus?.();
            return false;
          }
        }
      }
      return true;
    }

    function borderSteps() {
      const steps = [];
      for (const [pos, [kind]] of Object.entries(POSITIONS)) {
        if (kind === "diagonalUp" || kind === "diagonalDown") continue;
        if (want[pos] === true) steps.push({ kind, edge: look.edgeText(line, color) });
        else if (want[pos] === false && initial[pos] !== "") steps.push({ kind, edge: null });
      }
      return steps;
    }

    // True when the panes have something to write; `apply()` writes it in one step.
    function dirty() {
      return Object.keys(alignValues()).length > 0 || Object.keys(fontValues()).length > 0 || Object.keys(colorValues()).length > 0 || borderTouched || Object.keys(lockValues()).length > 0 || mergeValue() !== null;
    }

    function apply() {
      ops.pen.line = line;
      ops.pen.color = color;
      return ops.setLook({ ...alignValues(), ...fontValues(), ...colorValues() }, borderTouched ? borderSteps() : null, lockValues(), mergeValue());
    }

    function ensureControls() {
      if (ready) return;
      ready = true;
      for (const tab of tabs()) tab.addEventListener("click", () => showPane(tab.dataset.fmtTab));
      $("sheet-border-line")?.addEventListener("change", () => chooseLine(val("sheet-border-line")));
      for (const btn of document.querySelectorAll("#sheet-numfmt-dialog [data-border-pos]")) {
        btn.addEventListener("click", () => togglePosition(btn.dataset.borderPos));
      }
      for (const btn of document.querySelectorAll("#sheet-numfmt-dialog [data-border-preset]")) {
        btn.addEventListener("click", () => applyPreset(btn.dataset.borderPreset));
      }
      fillOptions("sheet-align-h-select", H_OPTIONS);
      fillOptions("sheet-align-v-select", V_OPTIONS);
      fillOptions("sheet-font-family-select", FONT_FAMILIES);
      fillOptions("sheet-font-size-select", FONT_SIZES.map((s) => [s, s === "" ? "자동" : s]));
      $("sheet-font-family-select")?.addEventListener("change", updateFontSample);
      $("sheet-font-size-select")?.addEventListener("change", updateFontSample);
      $("sheet-align-rotation")?.addEventListener("input", () => {
        rotTouched = true;
        updateRotationPreview($("sheet-align-rotation")?.value?.trim() || "");
        note("sheet-numfmt-status", "");
      });
      for (const btn of document.querySelectorAll("#sheet-numfmt-dialog [data-rot-preset]")) {
        btn.addEventListener("click", () => {
          rotTouched = true;
          const deg = btn.dataset.rotPreset || "0";
          setVal("sheet-align-rotation", deg);
          updateRotationPreview(deg);
          note("sheet-numfmt-status", "");
        });
      }
      const picker = host.__CONSORSOFFICE_COLOR_PICKER__;
      picker?.setupColorPicker($("sheet-fcolor-host"), (picked) => chooseColor("fontColor", picked), { clear: true, clearLabel: "자동" });
      picker?.setupColorPicker($("sheet-bgcolor-host"), (picked) => chooseColor("fill", picked), { clear: true, clearLabel: "채우기 없음" });
      picker?.setupColorPicker($("sheet-border-color-host"), (picked) => {
        const rgb = look.normalizeColor(picked);
        if (!rgb) return;
        color = rgb;
        setVal("sheet-border-color", "#" + rgb);
        touchBorder();
      });
      const sampleEl = $("sheet-font-sample");
      if (sampleEl && typeof host.ResizeObserver === "function") {
        let lastW = 0;
        let lastH = 0;
        new host.ResizeObserver(() => {
          const w = sampleEl.clientWidth;
          const h = sampleEl.clientHeight;
          if (!(w > 0 && h > 0) || (w === lastW && h === lastH)) return;
          lastW = w;
          lastH = h;
          updateFontSample();
        }).observe(sampleEl);
      }
    }

    return { open, openForStyle, collectStyle, apply, dirty, validate, showPane, refreshFontSample: updateFontSample };
  }

  // The cell format commands of the sheet window: the number format dialog with the two panes, the
  // alignment and border commands, and the state sync for their buttons.
  function createSheetLook(deps) {
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(deps.document);
    let numfmtUi = null;
    const ops = host.__CONSORSOFFICE_CREATE_SHEET_LOOK_OPS__({ ...deps, openDialog: (pane) => numfmtUi?.openNumfmtDialog(pane) });
    const ui = createSheetLookUi({ document: deps.document, kit, ops, getRange: deps.getRange, getRanges: deps.getRanges, getActiveSheetName: deps.getActiveSheetName });
    numfmtUi = host.__CONSORSOFFICE_CREATE_SHEET_NUMFMT_UI__?.({ document: deps.document, format: deps.format, kit, look: ui });
    host.__CONSORSOFFICE_SHEET_NUMFMT_DIALOG__ = numfmtUi;
    host.__CONSORSOFFICE_CREATE_SHEET_COLOR_UI__?.({ document: deps.document, ops });
    return ops;
  }

  host.__CONSORSOFFICE_CREATE_SHEET_LOOK_UI__ = createSheetLookUi;
  host.__CONSORSOFFICE_CREATE_SHEET_LOOK__ = createSheetLook;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
