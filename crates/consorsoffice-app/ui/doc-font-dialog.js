(function (host) {
  "use strict";

  // 글꼴 dialog of the word processor (서식 > 글꼴): the 글꼴 tab (글꼴, 글꼴 스타일, 크기, 효과) and the 고급 tab
  // (문자 간격: 배율 in percent, 간격 표준/넓게/좁게, 위치 표준/올림/내림 and 값 in points, 글꼴 커닝 with its 포인트 이상 size).
  // Only what the user changed is applied, so a mixed selection keeps the properties the dialog did not touch. The spacing is
  // the run's `spacing` in twips (PD-367); `scale` (percent), `position` and `kerning` (half-points) are PD-372's.

  const TWIPS_PER_PT = 20;
  const HALF_PT_PER_PT = 2;
  // A run spacing is kept in twips, so 0.05 pt (one twip) is the smallest value an opened file can hold; the box step stays 0.1 pt.
  const MIN_SPACING_PT = 0.05;
  const MAX_SPACING_PT = 1584;
  const MAX_RUN_SIZE_PT = 819; // the run schema keeps 2..1638 half-points (PD-077)
  const DEFAULT_SPACING_PT = 1;
  const MIN_SCALE = 1;
  const MAX_SCALE = 600;
  const NORMAL_SCALE = 100;
  const MIN_POSITION_PT = 0.5;
  const MAX_POSITION_PT = 1584;
  const DEFAULT_POSITION_PT = 3;
  const MIN_KERNING_PT = 1;
  const MAX_KERNING_PT = 1638;
  const DEFAULT_KERNING_PT = 1;
  const MIXED = "mixed";
  const MSG_RANGE = "값이 범위를 벗어났습니다";
  const MSG_NO_DEFAULT = "기본값으로 정할 글꼴이나 크기가 없습니다";
  const SAMPLE_MAX_PX = 28;
  const SAMPLE_MAX_SHIFT_PX = 10;

  const STYLE_OF = {
    regular: { bold: false, italic: false },
    italic: { bold: false, italic: true },
    bold: { bold: true, italic: false },
    bolditalic: { bold: true, italic: true },
  };

  const STYLE_LABEL = { regular: "보통", italic: "기울임꼴", bold: "굵게", bolditalic: "굵게 기울임꼴" };

  const styleKey = (bold, italic) => Object.keys(STYLE_OF).find((k) => STYLE_OF[k].bold === bold && STYLE_OF[k].italic === italic);
  // The style a 글꼴 스타일 text names; `undefined` for a text that is not in the list.
  const styleOfText = (text) => Object.keys(STYLE_LABEL).find((k) => STYLE_LABEL[k] === String(text).trim());

  const OT = host.__CONSORSOFFICE_DOC_OPEN_TYPE__;
  const FX = host.__CONSORSOFFICE_DOC_TEXT_FX__;
  // The color boxes by the run value they set, and the controls that set a part of the packed text effects.
  const COLOR_HOST = { color: "#doc-font-color-host", ucolor: "#doc-font-underline-color-host" };
  // What the sample takes from the effects besides the decoration line (the sample box holds the caps, dimming and marks).
  const FX_SAMPLE_KEYS = [
    "textDecorationStyle", "textDecorationColor", "textDecorationThickness", "fontVariantCaps",
    "textTransform", "opacity", "textEmphasisStyle", "textEmphasisPosition",
    "webkitTextFillColor", "webkitTextStroke", "textShadow", "backgroundImage", "backgroundClip", "webkitBackgroundClip",
  ];

  // The packed text effects of the controls on top of `base` (the selection's value; `null` when it is mixed): only a control
  // the user touched replaces its part.
  function composeFx(els, base, touched) {
    const was = FX.parts(base || 0);
    const t = (key) => touched.has(key);
    return FX.pack({
      doubleStrike: t("dstrike") ? els.dstrike.checked : was.doubleStrike,
      smallCaps: t("smallcaps") ? els.smallcaps.checked : was.smallCaps,
      allCaps: t("allcaps") ? els.allcaps.checked : was.allCaps,
      hidden: t("hidden") ? els.hidden.checked : was.hidden,
      emphasis: t("emphasis") ? Number(els.emphasis.value) : was.emphasis,
      underline: t("ulstyle") ? (els.ulStyle.value === "none" ? 0 : Number(els.ulStyle.value)) : was.underline,
    });
  }
  const PLAIN_NUMBER_RE =/^-?(\d+\.?\d*|\.\d+)$/;
  const UNIT_SUFFIX_RE = /\s*(pt|%)$/i;
  const SAMPLE_NOTE = "화면과 프린터 모두에 같은 글꼴이 사용됩니다.";

  // A number typed in a box, with or without its unit (`3`, `3pt`, `150 %`): a decimal comma is allowed, an empty or
  // non-numeric text is NaN.
  const numberOf = (text) => {
    const t = String(text).trim().replace(",", ".").replace(UNIT_SUFFIX_RE, "");
    return PLAIN_NUMBER_RE.test(t) ? Number(t) : Number.NaN;
  };

  // A value as the number field shows it (the unit is the label beside it), and a blank stays blank.
  const shownNumber = (value) => (value === "" || value === null || value === undefined ? "" : String(value));

  // The 간격 and 값 the dialog shows for a run spacing in twips.
  function spacingShown(twips) {
    if (!Number.isInteger(twips) || twips === 0) return { kind: "normal", value: "" };
    return { kind: twips > 0 ? "expanded" : "condensed", value: String(Math.abs(twips) / TWIPS_PER_PT) };
  }

  // The twips of a 간격 and 값 the user chose; null when the value is out of range or not a number.
  function spacingTwips(kind, text) {
    if (kind === "normal") return 0;
    const pt = numberOf(text);
    if (!Number.isFinite(pt) || pt < MIN_SPACING_PT || pt > MAX_SPACING_PT) return null;
    return Math.round(pt * TWIPS_PER_PT) * (kind === "condensed" ? -1 : 1);
  }

  // The 위치 and 값 the dialog shows for a run position in half-points (positive raises).
  function positionShown(halfPt) {
    if (!Number.isInteger(halfPt) || halfPt === 0) return { kind: "normal", value: "" };
    return { kind: halfPt > 0 ? "raised" : "lowered", value: String(Math.abs(halfPt) / HALF_PT_PER_PT) };
  }

  // The half-points of a 위치 and 값 the user chose (a half-point is the smallest step); null when out of range.
  function positionHalfPt(kind, text) {
    if (kind === "normal") return 0;
    const pt = numberOf(text);
    if (!Number.isFinite(pt) || pt < MIN_POSITION_PT || pt > MAX_POSITION_PT) return null;
    return Math.round(pt * HALF_PT_PER_PT) * (kind === "lowered" ? -1 : 1);
  }

  // The 배율 in percent the user typed (a whole number, an optional trailing %); null when out of range.
  function scalePercent(text) {
    const n = numberOf(String(text).replace(/%\s*$/, ""));
    return Number.isInteger(n) && n >= MIN_SCALE && n <= MAX_SCALE ? n : null;
  }

  // The kerning threshold in half-points of a 글꼴 커닝 box and its 포인트 이상 value: 0 when unchecked, null when out of range.
  function kerningHalfPt(checked, text) {
    if (!checked) return 0;
    const pt = numberOf(text);
    if (!Number.isFinite(pt) || pt < MIN_KERNING_PT || pt > MAX_KERNING_PT) return null;
    return Math.round(pt * HALF_PT_PER_PT);
  }

  // A number field (`type="number"`, the unit is a label beside it) takes only digits when typed, so the unit letters of what
  // is pasted (`2pt`, `150 %`, `1,5`) go: the pasted text becomes its number when it is one.
  function bindNumberFields(dialog) {
    for (const input of dialog.querySelectorAll('input[type="number"]')) {
      input.addEventListener("paste", (event) => {
        const n = numberOf(event.clipboardData?.getData?.("text") ?? "");
        if (!Number.isFinite(n)) return;
        event.preventDefault?.();
        input.value = String(n);
        for (const type of ["input", "change"]) {
          input.dispatchEvent(typeof host.Event === "function" ? new host.Event(type, { bubbles: true }) : { type, bubbles: true, target: input });
        }
      });
    }
  }

  // 글꼴 스타일 is a combo box; a mixed selection shows it blank, by an empty choice that exists only while it is shown.
  function showStyle(select, key) {
    const blank = Array.from(select.querySelectorAll("option")).find((option) => option.value === "");
    if (key === "" && !blank) {
      const option = select.ownerDocument.createElement("option");
      option.value = "";
      select.insertBefore(option, select.firstChild);
    } else if (key !== "" && blank) blank.remove();
    select.value = STYLE_LABEL[key] ?? "";
  }

  const PENDING_TITLE = "아직 지원하지 않는 항목입니다";
  let bound = false;
  let current = null;

  // The controls a slide text box has no property for (PD-398, updated PD-479: strike and spacing are wired to slide `strike`/`spc`).
  const LIMITED_OFF = "#doc-font-pane-advanced input:not(#doc-font-spacing-value), #doc-font-pane-advanced select:not(#doc-font-spacing-kind), .dialog-effects input:not(#doc-font-strike), #doc-font-emphasis, #doc-font-underline-color-host button, #btn-doc-font-effects";
  const LIMITED_ULINE = new Set(["none", "0"]);

  function limitControls(document, limited) {
    const dialog = document.getElementById("doc-font-dialog");
    for (const el of dialog.querySelectorAll(LIMITED_OFF)) el.disabled = limited || el.hasAttribute("data-pending");
    for (const o of dialog.querySelectorAll("#doc-font-underline-style option")) o.hidden = limited && !LIMITED_ULINE.has(o.value);
    const defBtn = document.getElementById("btn-doc-font-default");
    if (defBtn) defBtn.hidden = limited;
    // The underline color has no slide property: its label and color box leave the dialog (the color picker redraws its button, so
    // disabling it is not enough).
    for (const el of [dialog.querySelector('label[for="doc-font-underline-color"]'), dialog.querySelector("#doc-font-underline-color-host")]) {
      if (el) el.style.display = limited ? "none" : "";
    }
  }

  function open(runs, document, options = {}) {
    const byId = (id) => document.getElementById(id);
    limitControls(document, options.limited === true);
    const els = {
      dialog: byId("doc-font-dialog"), family: byId("doc-font-family"), latin: byId("doc-font-latin"), style: byId("doc-font-style"), size: byId("doc-font-size"),
      strike: byId("doc-font-strike"), sup: byId("doc-font-sup"), sub: byId("doc-font-sub"),
      scale: byId("doc-font-scale"),
      kind: byId("doc-font-spacing-kind"), value: byId("doc-font-spacing-value"),
      posKind: byId("doc-font-position-kind"), posValue: byId("doc-font-position-value"),
      kern: byId("doc-font-kerning"), kernValue: byId("doc-font-kerning-value"),
      grid: byId("doc-font-grid"), ot: OT.controls(document),
      color: byId("doc-font-color"), ulStyle: byId("doc-font-underline-style"),
      dstrike: byId("doc-font-dstrike"), smallcaps: byId("doc-font-smallcaps"), allcaps: byId("doc-font-allcaps"),
      hidden: byId("doc-font-hidden"), emphasis: byId("doc-font-emphasis"),
      sample: byId("doc-font-sample"), sampleText: byId("doc-font-sample-text"), note: byId("doc-font-sample-note"), status: byId("doc-font-status"),
    };
    const R = host.__CONSORSOFFICE_DOC_RUNS__;
    const state = runs.getState?.() || {};
    // The OpenType controls (and the line-grid box) the user touched: only those replace what the selection had.
    const touched = new Set();
    // The 글꼴 색 and 밑줄 색 the dialog holds (6 hex digits; "" is 자동, the text color of the page).
    const colors = { color: "", ucolor: "" };
    const cleanStateHex = (v) => (typeof v === "string" && v !== MIXED ? v.replace(/^#/, "").toUpperCase() : "");
    // Office 2010 w14 text effects (PD-429): fill, outline (+ quarter-pt width), shadow, glow, reflection.
    const fxExt = {
      tfill: cleanStateHex(state.tfill),
      tgrad: typeof state.tgrad === "string" && state.tgrad !== MIXED ? state.tgrad : "",
      toutline: cleanStateHex(state.toutline),
      toutlinew: Number.isInteger(state.toutlinew) ? state.toutlinew : 4,
      tshadow: state.tshadow === true,
      tglow: cleanStateHex(state.tglow),
      treflect: state.treflect === true,
    };
    const fxMixed = {
      tfill: state.tfill === MIXED,
      tgrad: state.tgrad === MIXED,
      toutline: state.toutline === MIXED,
      toutlinew: state.toutlinew === MIXED,
      tshadow: state.tshadow === MIXED,
      tglow: state.tglow === MIXED,
      treflect: state.treflect === MIXED,
    };
    const fxDirty = new Set();
    const colorNow = () => colors.color;
    const paintColor = (key) => {
      const host_ = els.dialog.querySelector(COLOR_HOST[key]);
      const chip = host_?.querySelector(".dialog-swatch-chip");
      const label = host_?.querySelector(".dialog-swatch-text");
      if (chip) chip.style.background = colors[key] ? `#${colors[key]}` : "";
      if (label) label.textContent = colors[key] ? `#${colors[key]}` : "자동";
    };
    const setColor = (key, picked) => {
      colors[key] = String(picked || "").replace(/^#/, "").toUpperCase();
      touched.add(key);
      paintColor(key);
      drawSample();
    };
    // The packed text effects of the controls on top of what the selection had (`null`: mixed, nothing known).
    const fxNow = () => composeFx(els, initial.textfx, touched);

    // The two grids of the 고급 tab share the widest first-column label, measured in the real font, so both groups start their boxes on one line.
    const fitAdvancedGrid = () => {
      const pane = document.getElementById("doc-font-pane-advanced");
      const computed = host.getComputedStyle;
      if (!pane || pane.hidden || typeof computed !== "function") return;
      let widest = 0;
      for (const grid of pane.querySelectorAll(".dialog-grid")) {
        for (const cell of grid.children) {
          if (!cell.matches?.(".dialog-label, .dialog-checkbox")) continue;
          let width = 0;
          if (cell.matches(".dialog-checkbox")) {
            const input = cell.querySelector("input");
            const text = cell.querySelector("span");
            const gap = Number.parseFloat(computed(cell).columnGap) || 0;
            width = (input?.getBoundingClientRect?.().width || 0) + gap + (text?.getBoundingClientRect?.().width || 0);
          } else {
            const range = document.createRange?.();
            if (typeof range?.selectNodeContents !== "function" || typeof range?.getBoundingClientRect !== "function") return;
            range.selectNodeContents(cell);
            width = range.getBoundingClientRect().width;
          }
          widest = Math.max(widest, width);
        }
      }
      const base = (Number.parseFloat(computed(pane).fontSize) || 0) * 7.3;
      const width = Math.max(base, widest);
      if (width > 0) els.dialog.style.setProperty("--doc-font-label-width", `${width}px`);
    };

    // The visible style buttons and the four effect switches mirror the compatible hidden controls.
    const syncStyleButtons = () => {
      const chosen = STYLE_OF[styleOfText(els.style.value)];
      const bold = chosen ? chosen.bold : false;
      const italic = chosen ? chosen.italic : false;
      const boldBtn = byId("btn-doc-font-bold");
      const italicBtn = byId("btn-doc-font-italic");
      boldBtn?.setAttribute("aria-pressed", String(bold));
      italicBtn?.setAttribute("aria-pressed", String(italic));
    };
    const syncEffectButtons = () => {
      for (const [btnId, boxId] of [
        ["btn-doc-font-strike-toggle", "doc-font-strike"],
        ["btn-doc-font-dstrike-toggle", "doc-font-dstrike"],
        ["btn-doc-font-sup-toggle", "doc-font-sup"],
        ["btn-doc-font-sub-toggle", "doc-font-sub"],
      ]) {
        const btn = byId(btnId);
        const box = byId(boxId);
        if (!btn || !box) continue;
        btn.setAttribute("aria-pressed", String(box.checked));
        btn.disabled = Boolean(box.disabled);
      }
    };

    // Tabs: one pane shows at a time.
    const showPane = (name) => {
      for (const tab of document.querySelectorAll("#doc-font-dialog [data-font-tab]")) {
        const on = tab.dataset.fontTab === name;
        tab.setAttribute("aria-selected", String(on));
        tab.classList.toggle("active", on);
        tab.tabIndex = on ? 0 : -1;
      }
      for (const pane of document.querySelectorAll("#doc-font-dialog [data-font-pane]")) pane.hidden = pane.dataset.fontPane !== name;
      els.dialog.querySelector(".doc-font-wrap")?.setAttribute("data-font-active", name);
      if (name === "advanced") fitAdvancedGrid();
    };

    // A 값 box takes a number only while its kind (or the 글꼴 커닝 box) is on, and starts at the kind's default.
    const syncValue = () => {
      for (const [on, box, fallback] of [
        [els.kind.value !== "normal", els.value, DEFAULT_SPACING_PT],
        [els.posKind.value !== "normal", els.posValue, DEFAULT_POSITION_PT],
        [els.kern.checked, els.kernValue, DEFAULT_KERNING_PT],
      ]) {
        box.disabled = !on;
        if (!on) box.value = "";
        else if (!box.value) box.value = shownNumber(fallback);
      }
    };

    // The sample shows the chosen look at a size the box holds. The width scale is drawn for real here (a transform on the
    // sample's own box); the document's runs approximate it (PD-372).
    const drawSample = () => {
      const style = STYLE_OF[styleOfText(els.style.value)] || STYLE_OF.regular;
      const pt = Number.parseFloat(els.size.value);
      const css = els.sample.style;
      css.fontFamily = [els.latin.value, els.family.value].filter(Boolean).map((f) => `"${f}"`).concat("sans-serif").join(", ");
      css.fontWeight = style.bold ? "700" : "400";
      css.fontStyle = style.italic ? "italic" : "normal";
      css.fontSize = Number.isFinite(pt) ? `${Math.min(SAMPLE_MAX_PX, Math.max(8, pt * (4 / 3)))}px` : "";
      const underlined = els.ulStyle.value !== "none";
      css.textDecoration = [underlined ? "underline" : "", els.strike.checked ? "line-through" : ""].filter(Boolean).join(" ") || "none";
      css.color = colorNow() ? `#${colorNow()}` : "";
      const fx = FX.css({
        underline: underlined,
        strike: els.strike.checked,
        textfx: fxNow(),
        ucolor: colors.ucolor,
        tfill: fxExt.tfill,
        tgrad: fxExt.tgrad,
        toutline: fxExt.toutline,
        toutlinew: fxExt.toutlinew,
        tshadow: fxExt.tshadow,
        tglow: fxExt.tglow,
        treflect: fxExt.treflect,
      });
      if (fx.textDecoration) css.textDecoration = fx.textDecoration;
      for (const key of FX_SAMPLE_KEYS) css[key] = fx[key];
      const twips = spacingTwips(els.kind.value, els.value.value);
      css.letterSpacing = twips ? `${(twips / TWIPS_PER_PT) * (4 / 3)}px` : "normal";
      const text = els.sampleText.style;
      const scale = scalePercent(els.scale.value);
      text.transform = scale && scale !== NORMAL_SCALE ? `scaleX(${scale / 100})` : "";
      const half = positionHalfPt(els.posKind.value, els.posValue.value);
      const shift = half ? Math.max(-SAMPLE_MAX_SHIFT_PX, Math.min(SAMPLE_MAX_SHIFT_PX, (half / HALF_PT_PER_PT) * (4 / 3))) : 0;
      text.verticalAlign = shift ? `${shift}px` : "";
      css.fontKerning = els.kern.checked ? "normal" : "";
      Object.assign(text, OT.css(OT.compose(els.ot, initial.opentype, touched)));
    };

    // The font list is the style bar's, so the dialog offers what the bar does.
    // 한글 글꼴 is the East Asian face (the Latin one when the run names no other) and 영어 글꼴 the Latin one (PD-376).
    const named = (v) => (typeof v === "string" && v !== MIXED ? v : "");
    const latin = named(state.font);
    const family = state.eastfont === MIXED ? "" : named(state.eastfont) || latin;
    for (const [select, value] of [[els.family, family], [els.latin, latin]]) {
      select.replaceChildren();
      for (const o of Array.from(byId("doc-font-select")?.options || [])) {
        const opt = document.createElement("option");
        opt.value = o.value;
        opt.textContent = o.textContent;
        select.appendChild(opt);
      }
      if (value && !Array.from(select.querySelectorAll("option")).some((o) => o.value === value)) {
        const opt = document.createElement("option");
        opt.value = value;
        opt.textContent = value;
        select.appendChild(opt);
      }
      select.value = value;
    }
    const integer = (v) => (Number.isInteger(v) ? v : null);
    const initial = {
      family: els.family.value,
      latin: els.latin.value,
      fontsMixed: state.font === MIXED || state.eastfont === MIXED,
      style: state.bold === MIXED || state.italic === MIXED ? "" : styleKey(state.bold === true, state.italic === true),
      size: Number.isInteger(state.size) ? String(state.size / 2) : "",
      strike: state.strike === true, sup: state.superscript === true, sub: state.subscript === true,
      spacing: integer(state.spacing),
      // A mixed selection leaves 배율 blank; text without a scale shows 100.
      scale: state.scale === MIXED ? null : (integer(state.scale) ?? NORMAL_SCALE),
      position: integer(state.position),
      kerning: integer(state.kerning),
      // A mixed selection (null) shows the defaults and keeps each part it did not touch.
      opentype: state.opentype === MIXED ? null : (integer(state.opentype) ?? 0),
      nogrid: state.nogrid === MIXED ? null : state.nogrid === 1,
      color: state.color === MIXED ? null : (typeof state.color === "string" ? state.color : ""),
      underline: state.underline === true,
      // The packed text effects and the underline colour; a mixed selection (null) shows none and keeps each part it did not touch.
      textfx: state.textfx === MIXED ? null : (integer(state.textfx) ?? 0),
      ucolor: state.ucolor === MIXED ? null : (typeof state.ucolor === "string" ? state.ucolor : ""),
    };
    colors.color = initial.color || "";
    colors.ucolor = initial.ucolor || "";
    paintColor("color");
    paintColor("ucolor");
    const fxParts = FX.parts(initial.textfx || 0);
    els.ulStyle.value = initial.underline ? String(fxParts.underline) : "none";
    els.dstrike.checked = fxParts.doubleStrike;
    els.smallcaps.checked = fxParts.smallCaps;
    els.allcaps.checked = fxParts.allCaps;
    els.hidden.checked = fxParts.hidden;
    els.emphasis.value = String(fxParts.emphasis);
    showStyle(els.style, initial.style);
    els.size.value = initial.size;
    els.strike.checked = initial.strike;
    els.sup.checked = initial.sup;
    els.sub.checked = initial.sub;
    const shown = spacingShown(initial.spacing ?? 0);
    els.kind.value = shown.kind;
    els.value.value = shownNumber(shown.value);
    els.scale.value = shownNumber(initial.scale);
    const shownPosition = positionShown(initial.position ?? 0);
    els.posKind.value = shownPosition.kind;
    els.posValue.value = shownNumber(shownPosition.value);
    els.kern.checked = (initial.kerning ?? 0) > 0;
    els.kernValue.value = els.kern.checked ? shownNumber(initial.kerning / HALF_PT_PER_PT) : "";
    OT.show(els.ot, initial.opentype);
    els.grid.checked = initial.nogrid !== true;
    els.grid.indeterminate = initial.nogrid === null;
    syncValue();
    els.status.textContent = "";
    els.note.textContent = SAMPLE_NOTE;
    showPane("font");
    syncStyleButtons();
    syncEffectButtons();
    drawSample();

    // A modal dialog takes the selection from the editor (WebKit collapses it), so 확인 applies to the range the dialog opened on.
    current = {
      els, R, initial, runs, document, drawSample, syncValue, showPane, touched, setColor, colors, fxExt, fxMixed, fxDirty, fxNow,
      range: runs.rememberRange?.() ?? runs.currentRange?.() ?? runs.getLastRange?.() ?? null,
    };
    if (!bound) {
      bound = true;
      ensureTextFxBound(document);
      byId("btn-doc-font-effects")?.addEventListener("click", () => openTextFxDialog(document));
      for (const tab of document.querySelectorAll("#doc-font-dialog [data-font-tab]")) tab.addEventListener("click", () => current.showPane(tab.dataset.fontTab));
      for (const el of [els.kind, els.posKind, els.kern]) {
        el.addEventListener("change", () => {
          current.syncValue();
          current.drawSample();
        });
      }
      for (const el of [els.family, els.latin, els.style, els.size, els.value, els.scale, els.posValue, els.kernValue, els.strike, els.sup, els.sub]) {
        el.addEventListener("input", () => current.drawSample());
        el.addEventListener("change", () => current.drawSample());
      }
      els.style.addEventListener("change", syncStyleButtons);
      els.style.addEventListener("input", syncStyleButtons);
      for (const [btnId, boxId] of [
        ["btn-doc-font-strike-toggle", "doc-font-strike"],
        ["btn-doc-font-dstrike-toggle", "doc-font-dstrike"],
        ["btn-doc-font-sup-toggle", "doc-font-sup"],
        ["btn-doc-font-sub-toggle", "doc-font-sub"],
      ]) {
        byId(btnId)?.addEventListener("click", () => {
          const box = byId(boxId);
          if (!box || box.disabled) return;
          box.checked = !box.checked;
          box.dispatchEvent(typeof host.Event === "function" ? new host.Event("change", { bubbles: true }) : { type: "change", bubbles: true, target: box });
          syncEffectButtons();
        });
      }
      for (const [bit, btnId] of [["bold", "btn-doc-font-bold"], ["italic", "btn-doc-font-italic"]]) {
        byId(btnId)?.addEventListener("click", () => {
          const cur = STYLE_OF[styleOfText(els.style.value)] || STYLE_OF.regular;
          const next = { ...cur, [bit]: !cur[bit] };
          els.style.value = STYLE_LABEL[styleKey(next.bold, next.italic)];
          syncStyleButtons();
          current.drawSample();
        });
      }
      for (const [key, el] of [...Object.entries(els.ot), ["grid", els.grid]]) {
        el.addEventListener("change", () => {
          current.touched.add(key);
          if (key === "grid") current.els.grid.indeterminate = false;
          current.drawSample();
        });
      }
      bindNumberFields(els.dialog);
      for (const key of Object.keys(COLOR_HOST)) {
        host.__CONSORSOFFICE_COLOR_PICKER__?.setupColorPicker(els.dialog.querySelector(COLOR_HOST[key]), (picked) => current.setColor(key, picked), { clear: true, clearLabel: "자동" });
      }
      // The text effects: a check box, the underline style or the emphasis mark marks its part as the user's. A line through
      // the text is single or double, the capitals are small or all, and the script is raised or lowered, never both.
      const EXCLUSIVE = { strike: "dstrike", dstrike: "strike", smallcaps: "allcaps", allcaps: "smallcaps", sup: "sub", sub: "sup" };
      for (const [key, el] of [["ulstyle", els.ulStyle], ["emphasis", els.emphasis], ["dstrike", els.dstrike], ["smallcaps", els.smallcaps], ["allcaps", els.allcaps], ["hidden", els.hidden], ["strike", els.strike], ["sup", els.sup], ["sub", els.sub]]) {
        el.addEventListener("change", () => {
          if (key !== "strike") current.touched.add(key);
          const other = EXCLUSIVE[key] && current.els[EXCLUSIVE[key]];
          if (el.checked && other) {
            other.checked = false;
            current.touched.add(EXCLUSIVE[key]);
          }
          current.drawSample();
          syncEffectButtons();
        });
      }
      // Items whose run property the engine does not keep yet stay visible and off.
      for (const el of els.dialog.querySelectorAll("[data-pending]")) {
        el.disabled = true;
        el.title = PENDING_TITLE;
      }
      byId("btn-doc-font-apply").addEventListener("click", () => apply());
      byId("btn-doc-font-default").addEventListener("click", () => setAsDefault());
      els.dialog.addEventListener("keydown", (ev) => {
        if (ev.defaultPrevented) return;
        if (ev.key !== "Enter" || ev.target?.tagName === "BUTTON") return;
        ev.preventDefault?.();
        apply();
      });
    }
    els.dialog.showModal();
    els.family.focus();
  }

  // The 고급 tab's values the user changed as a patch, or the box whose value is out of range. A 배율 left blank on a mixed
  // selection, and a 글꼴 커닝 size the selection already had, are not read again.
  function advancedPatch(els, initial, touched) {
    const patch = {};
    const bad = (box) => ({ box });
    const twips = spacingTwips(els.kind.value, els.value.value);
    if (twips === null) return bad(els.value);
    if (twips !== (initial.spacing ?? 0)) patch.spacing = twips;
    if (!(initial.scale === null && els.scale.value.trim() === "")) {
      const scale = scalePercent(els.scale.value);
      if (scale === null) return bad(els.scale);
      if (scale !== initial.scale) patch.scale = scale;
    }
    const position = positionHalfPt(els.posKind.value, els.posValue.value);
    if (position === null) return bad(els.posValue);
    if (position !== (initial.position ?? 0)) patch.position = position;
    const sameKerning = els.kern.checked && initial.kerning && numberOf(els.kernValue.value) === initial.kerning / HALF_PT_PER_PT;
    const kerning = sameKerning ? initial.kerning : kerningHalfPt(els.kern.checked, els.kernValue.value);
    if (kerning === null) return bad(els.kernValue);
    if (kerning !== (initial.kerning ?? 0)) patch.kerning = kerning;
    // The OpenType choices the user touched are a `{ mask, value }` patch: every run takes those bits and keeps the rest.
    const otMask = OT.maskOf(touched);
    if (otMask) patch.opentype = { mask: otMask, value: OT.compose(els.ot, 0, touched) };
    if (touched.has("grid")) patch.nogrid = els.grid.checked ? null : 1;
    return { patch };
  }

  // 기본값으로 설정(D): the font and size of the dialog become the document's defaults after the prompt (only this document:
  // the app has no template for "all documents"). The selection itself is left as it is.
  function setAsDefault() {
    const { els, document, R } = current;
    const defaults = host.__CONSORSOFFICE_DOC_FONT_DEFAULTS__;
    const font = els.latin.value || els.family.value || "";
    const eastFont = els.family.value || font;
    const pt = Number.parseFloat(els.size.value);
    const sizeHalfPt = Number.isFinite(pt) ? R.ptToHalfPt(Math.max(1, Math.min(1638, pt))) : undefined;
    if (!font && sizeHalfPt === undefined) {
      els.status.textContent = MSG_NO_DEFAULT;
      return;
    }
    const faces = font === eastFont ? [font] : [font, eastFont];
    const summary = `기본 글꼴을 ${[...faces, sizeHalfPt === undefined ? "" : `${sizeHalfPt / 2}pt`].filter(Boolean).join(" ")}로 설정합니다.`;
    defaults?.ask(document, summary, () => {
      const root = document.getElementById("doc-editor");
      if (root && defaults.setDefaults(root, { font, eastFont, sizeHalfPt })) els.dialog.close();
    });
  }

  // The font part of the patch. Another font drops the variant, as the style bar's font list does (`setFont`, PD-368). When the
  // selection is uniform the patch names both faces (the East Asian one kept apart only when it differs); when the faces are mixed
  // it names only the one the user changed, so each run keeps the other (`keepEast` keeps the East Asian face of a run with one font).
  function fontPatch(els, initial) {
    const latinChanged = Boolean(els.latin.value) && els.latin.value !== initial.latin;
    const eastChanged = Boolean(els.family.value) && els.family.value !== initial.family;
    if (!latinChanged && !eastChanged) return {};
    if (!initial.fontsMixed) {
      const latinFont = els.latin.value || els.family.value;
      const eastFont = els.family.value || latinFont;
      // The variant (PostScript name) belongs to the Latin font: only a new Latin font drops it.
      return { font: latinFont, eastfont: eastFont === latinFont ? null : eastFont, ...(latinChanged ? { face: null } : {}) };
    }
    const patch = {};
    if (latinChanged) Object.assign(patch, { font: els.latin.value, face: null });
    if (eastChanged) patch.eastfont = els.family.value;
    else patch.keepEast = true;
    return patch;
  }

  // 확인: the patch has only what differs from what the selection had; a value out of range keeps the dialog open.
  function apply() {
    const { els, initial, runs } = current;
    const patch = {};
    Object.assign(patch, fontPatch(els, initial));
    const chosen = styleOfText(els.style.value);
    if (chosen && chosen !== initial.style) {
      const style = STYLE_OF[chosen];
      patch.bold = style.bold ? true : null;
      patch.italic = style.italic ? true : null;
    }
    const pt = numberOf(els.size.value);
    if (Number.isFinite(pt) && String(pt) !== initial.size) patch.size = current.R.ptToHalfPt(Math.max(1, Math.min(MAX_RUN_SIZE_PT, pt)));
    if (els.strike.checked !== initial.strike) patch.strike = els.strike.checked ? true : null;
    if (els.sup.checked !== initial.sup) patch.superscript = els.sup.checked ? true : null;
    if (els.sub.checked !== initial.sub) patch.subscript = els.sub.checked ? true : null;
    const underlined = els.ulStyle.value !== "none";
    if (underlined !== initial.underline) patch.underline = underlined ? true : null;
    if (current.touched.has("color")) patch.color = current.colors.color || null;
    if (current.touched.has("ucolor")) patch.ucolor = current.colors.ucolor || null;
    if (current.touched.has("fxExt")) {
      const ext = current.fxExt;
      const dirty = current.fxDirty;
      if (!dirty || dirty.has("tfill")) patch.tfill = ext.tfill || null;
      if (!dirty || dirty.has("tgrad")) patch.tgrad = ext.tgrad || null;
      if (!dirty || dirty.has("toutline")) {
        patch.toutline = ext.toutline || null;
        if (!ext.toutline) patch.toutlinew = null;
        else if (!dirty || dirty.has("toutlinew")) patch.toutlinew = ext.toutlinew;
      } else if (dirty.has("toutlinew")) {
        patch.toutlinew = ext.toutlinew;
      }
      if (!dirty || dirty.has("tshadow")) patch.tshadow = ext.tshadow ? true : null;
      if (!dirty || dirty.has("tglow")) patch.tglow = ext.tglow || null;
      if (!dirty || dirty.has("treflect")) patch.treflect = ext.treflect ? true : null;
    }
    const fxMask = FX.maskOf(current.touched);
    if (fxMask) patch.textfx = { mask: fxMask, value: composeFx(els, 0, current.touched) };
    const advanced = advancedPatch(els, initial, current.touched);
    if (advanced.box) {
      els.status.textContent = MSG_RANGE;
      current.showPane("advanced");
      advanced.box.focus();
      return;
    }
    Object.assign(patch, advanced.patch);
    els.dialog.close();
    if (Object.keys(patch).length > 0) runs.applyPatch?.(patch, current.range ? { range: current.range } : {});
  }

  let textFxBound = false;
  let styleFxCommit = null;

  const ALL_FX_EXT_KEYS = ["tfill", "tgrad", "toutline", "toutlinew", "tshadow", "tglow", "treflect"];
  const LINEAR_GRAD_DIRS = [
    ["45", "오른쪽 아래 대각선"],
    ["90", "아래쪽"],
    ["135", "왼쪽 아래 대각선"],
    ["0", "오른쪽"],
    ["180", "왼쪽"],
    ["315", "오른쪽 위 대각선"],
    ["270", "위쪽"],
    ["225", "왼쪽 위 대각선"],
  ];
  const FOCUS_GRAD_DIRS = [
    ["center", "가운데에서"],
    ["tl", "왼쪽 위 모서리에서"],
    ["tr", "오른쪽 위 모서리에서"],
    ["bl", "왼쪽 아래 모서리에서"],
    ["br", "오른쪽 아래 모서리에서"],
  ];
  const PATH_GRAD_DIRS = [["center", "가운데에서"]];

  function defaultGradSpec() {
    return {
      kind: "linear",
      direction: "center",
      angleDeg: 90,
      stops: [
        { pos: 0, color: "1E5EFF", alpha: 100 },
        { pos: 100, color: "0EA5E9", alpha: 100 },
      ],
      selectedStop: 0,
    };
  }

  function cloneGradSpec(parsed) {
    const base = parsed || defaultGradSpec();
    return {
      kind: base.kind || "linear",
      direction: base.direction || "center",
      angleDeg: Number.isInteger(base.angleDeg) ? base.angleDeg : 90,
      stops: (base.stops || defaultGradSpec().stops).map((s) => ({
        pos: Math.max(0, Math.min(100, Math.round(Number(s.pos) || 0))),
        color: String(s.color || "1E5EFF").replace(/^#/, "").toUpperCase(),
        alpha: s.alpha == null ? 100 : Math.max(0, Math.min(100, Math.round(Number(s.alpha)))),
      })),
      selectedStop: 0,
    };
  }

  function setColorInputAndChip(document, inputId, hex6) {
    const clean = String(hex6 || "").replace(/^#/, "").toUpperCase();
    if (!/^[0-9A-F]{6}$/.test(clean)) return;
    const input = document.getElementById(inputId);
    if (input) input.value = "#" + clean.toLowerCase();
    const chip = document.getElementById(inputId + "-host")?.querySelector?.(".dialog-swatch-chip");
    if (chip) chip.style.background = "#" + clean;
  }

  function syncGradDirOptions(document, kind, value) {
    const select = document.getElementById("doc-textfx-grad-dir");
    if (!select) return;
    const mode = kind === "linear" ? "linear" : kind === "path" ? "path" : "focus";
    const list = mode === "linear" ? LINEAR_GRAD_DIRS : mode === "path" ? PATH_GRAD_DIRS : FOCUS_GRAD_DIRS;
    if (select.dataset.gradDirMode !== mode) {
      select.dataset.gradDirMode = mode;
      select.replaceChildren();
      for (const [val, label] of list) {
        const opt = document.createElement("option");
        opt.value = val;
        opt.textContent = label;
        select.appendChild(opt);
      }
    }
    select.disabled = mode === "path";
    const match = list.some(([val]) => val === String(value));
    if (match) select.value = String(value);
    else if (list.length > 0) select.value = list[0][0];
    host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(select, { rebuild: true });
  }

  function syncGradUi(document) {
    if (!current?.fxGrad) return;
    const byId = (id) => document.getElementById(id);
    const spec = current.fxGrad;
    if (!Array.isArray(spec.stops) || spec.stops.length < 2) spec.stops = defaultGradSpec().stops;
    spec.selectedStop = Math.max(0, Math.min(spec.stops.length - 1, spec.selectedStop || 0));
    const kindEl = byId("doc-textfx-grad-kind");
    if (kindEl) {
      kindEl.value = spec.kind;
      host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(kindEl);
    }
    syncGradDirOptions(document, spec.kind, spec.kind === "linear" ? String(spec.angleDeg) : spec.direction);
    const angleEl = byId("doc-textfx-grad-angle");
    if (angleEl) {
      angleEl.disabled = spec.kind !== "linear";
      angleEl.value = String(spec.angleDeg);
    }
    setColorInputAndChip(document, "doc-textfx-grad-from", spec.stops[0].color);
    setColorInputAndChip(document, "doc-textfx-grad-to", spec.stops[spec.stops.length - 1].color);
    const preview = byId("doc-textfx-grad-preview");
    if (preview) preview.style.backgroundImage = FX.gradientCss(spec);
    const stopsHost = byId("doc-textfx-grad-stops");
    if (stopsHost) {
      stopsHost.replaceChildren();
      spec.stops.forEach((s, idx) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "dialog-btn";
        btn.dataset.stopIdx = String(idx);
        btn.setAttribute("aria-pressed", idx === spec.selectedStop ? "true" : "false");
        btn.setAttribute("aria-label", `중지점 ${idx + 1} (${s.pos}%)`);
        const chip = document.createElement("span");
        chip.className = "dialog-swatch-chip";
        chip.setAttribute("aria-hidden", "true");
        chip.style.background = "#" + s.color;
        btn.appendChild(chip);
        btn.appendChild(document.createTextNode(`${s.pos}%`));
        btn.addEventListener("click", () => {
          spec.selectedStop = idx;
          syncGradUi(document);
        });
        stopsHost.appendChild(btn);
      });
    }
    const addBtn = byId("btn-doc-textfx-grad-add");
    const remBtn = byId("btn-doc-textfx-grad-remove");
    if (addBtn) addBtn.disabled = spec.stops.length >= (FX.MAX_GRADIENT_STOPS || 10);
    if (remBtn) remBtn.disabled = spec.stops.length <= 2;
    const sel = spec.stops[spec.selectedStop];
    setColorInputAndChip(document, "doc-textfx-grad-stop-color", sel.color);
    const posEl = byId("doc-textfx-grad-stop-pos");
    if (posEl) posEl.value = String(sel.pos);
    const transEl = byId("doc-textfx-grad-stop-trans");
    if (transEl) transEl.value = String(100 - sel.alpha);
  }

  function markFxTouched(keys) {
    if (!current?.fxTouched) return;
    for (const k of keys) current.fxTouched.add(k);
  }

  function paintTextFxGallery(document) {
    const byId = (id) => document.getElementById(id);
    const grid = byId("doc-textfx-gallery");
    const WA = host.__CONSORSOFFICE_SLIDE_WORDART__;
    const icons = host.__CONSORSOFFICE_ICONS__;
    if (!grid || !WA?.STYLES || grid.children.length > 0) return;
    const stage = { w: 960 * 6 };
    WA.STYLES.forEach((style, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "slide-wa-style";
      btn.dataset.textfxPreset = String(idx);
      btn.title = style.name;
      btn.setAttribute("aria-label", style.name);
      const sample = document.createElement("span");
      sample.className = "slide-wa-sample";
      sample.style.color = "#" + style.fill;
      const css = WA.cssOf(style, stage);
      if (css.stroke) sample.style.webkitTextStroke = css.stroke;
      if (css.shadow) sample.style.textShadow = css.shadow;
      const iconName = `wordart-style-${idx}`;
      if (icons?.hasIcon?.(iconName)) {
        const iconSpan = document.createElement("span");
        iconSpan.className = "eo-icon";
        iconSpan.setAttribute("aria-hidden", "true");
        icons.setIcon(document, iconSpan, iconName);
        sample.appendChild(iconSpan);
        const sr = document.createElement("span");
        sr.className = "visually-hidden";
        sr.textContent = "A";
        sample.appendChild(sr);
      } else {
        sample.textContent = "A";
      }
      btn.appendChild(sample);
      btn.addEventListener("click", () => {
        const set = (id, fn) => { const el = byId(id); if (el) fn(el); };
        const hasGrad = Boolean(style.gradient);
        set("doc-textfx-fill-on", (e) => { e.checked = !hasGrad; e.indeterminate = false; });
        setColorInputAndChip(document, "doc-textfx-fill", style.fill);
        set("doc-textfx-grad-on", (e) => { e.checked = hasGrad; e.indeterminate = false; });
        if (hasGrad && current) {
          current.fxGrad = cloneGradSpec(FX.parseGradient(style.gradient));
          syncGradUi(document);
        }
        set("doc-textfx-outline-on", (e) => { e.checked = Boolean(style.outline); e.indeterminate = false; });
        setColorInputAndChip(document, "doc-textfx-outline", style.outline?.color || "1F2937");
        set("doc-textfx-outline-w", (e) => (e.value = String(style.outline?.widthPt || 1)));
        set("doc-textfx-shadow", (e) => { e.checked = Boolean(style.shadow); e.indeterminate = false; });
        set("doc-textfx-reflect", (e) => { e.checked = Boolean(style.reflection); e.indeterminate = false; });
        set("doc-textfx-glow-on", (e) => { e.checked = Boolean(style.glow); e.indeterminate = false; });
        setColorInputAndChip(document, "doc-textfx-glow", style.glow?.color || "FFC107");
        markFxTouched(ALL_FX_EXT_KEYS);
        for (const tile of grid.querySelectorAll("[data-textfx-preset]")) {
          tile.setAttribute("aria-pressed", tile.dataset.textfxPreset === String(idx) ? "true" : "false");
        }
      });
      grid.appendChild(btn);
    });
  }

  function clearTextFxControls(document) {
    const byId = (id) => document.getElementById(id);
    const set = (id, fn) => { const el = byId(id); if (el) fn(el); };
    set("doc-textfx-fill-on", (e) => { e.checked = false; e.indeterminate = false; });
    set("doc-textfx-grad-on", (e) => { e.checked = false; e.indeterminate = false; });
    set("doc-textfx-outline-on", (e) => { e.checked = false; e.indeterminate = false; });
    set("doc-textfx-shadow", (e) => { e.checked = false; e.indeterminate = false; });
    set("doc-textfx-reflect", (e) => { e.checked = false; e.indeterminate = false; });
    set("doc-textfx-glow-on", (e) => { e.checked = false; e.indeterminate = false; });
    markFxTouched(ALL_FX_EXT_KEYS);
    for (const tile of byId("doc-textfx-gallery")?.querySelectorAll?.("[data-textfx-preset]") || []) {
      tile.setAttribute("aria-pressed", "false");
    }
  }

  function commitTextFxDialog(document) {
    if (!current) return;
    const byId = (id) => document.getElementById(id);
    const dlg = byId("doc-textfx-dialog");
    const ext = current.fxExt;
    const touched = current.fxTouched || new Set();
    const init = current.fxInitial || {};
    const spec = current.fxGrad || defaultGradSpec();
    const cleanHex = (id) => String(byId(id)?.value || "").replace(/^#/, "").toUpperCase();
    const fillOn = Boolean(byId("doc-textfx-fill-on")?.checked);
    const gradOn = Boolean(byId("doc-textfx-grad-on")?.checked);
    const outlineOn = Boolean(byId("doc-textfx-outline-on")?.checked);
    const glowOn = Boolean(byId("doc-textfx-glow-on")?.checked);
    const shadowOn = Boolean(byId("doc-textfx-shadow")?.checked);
    const reflectOn = Boolean(byId("doc-textfx-reflect")?.checked);
    const fillHex = cleanHex("doc-textfx-fill");
    const gradFromHex = cleanHex("doc-textfx-grad-from");
    const gradToHex = cleanHex("doc-textfx-grad-to");
    const gradKindVal = byId("doc-textfx-grad-kind")?.value || spec.kind || "linear";
    const gradAngleStr = String(byId("doc-textfx-grad-angle")?.value ?? "");
    const gradAngle = Number(gradAngleStr);
    const outlineHex = cleanHex("doc-textfx-outline");
    const glowHex = cleanHex("doc-textfx-glow");
    const outlineWStr = String(byId("doc-textfx-outline-w")?.value ?? "");
    const rawPt = Number(outlineWStr);

    // Sync direct programmatic value edits (without input/change events) into spec before formatting.
    if (/^[0-9A-F]{6}$/.test(gradFromHex) && spec.stops[0] && gradFromHex !== spec.stops[0].color) {
      spec.stops[0].color = gradFromHex;
    }
    if (/^[0-9A-F]{6}$/.test(gradToHex) && spec.stops.length >= 2 && gradToHex !== spec.stops[spec.stops.length - 1].color) {
      spec.stops[spec.stops.length - 1].color = gradToHex;
    }
    if (gradKindVal && gradKindVal !== spec.kind) spec.kind = gradKindVal;
    const dirVal = byId("doc-textfx-grad-dir")?.value;
    if (spec.kind === "path") spec.direction = "center";
    else if (spec.kind !== "linear" && dirVal && ["center", "tl", "tr", "bl", "br"].includes(dirVal)) spec.direction = dirVal;

    const wasMixedOutline = Boolean(current.fxMixed?.toutline);
    const fillDirty = touched.has("tfill") || fillOn !== init.fillOn || (fillOn && fillHex !== init.fill);
    if (gradOn && spec.kind === "linear" && (!Number.isInteger(gradAngle) || gradAngle < 0 || gradAngle > 359)) {
      const st = byId("doc-textfx-status");
      if (st) st.textContent = "그라데이션 각도는 0~359 정수여야 합니다";
      return;
    }
    if (spec.kind === "linear" && Number.isInteger(gradAngle) && gradAngle >= 0 && gradAngle <= 359) {
      spec.angleDeg = gradAngle;
    }
    const nextGradWire = gradOn ? (FX.formatGradient(spec) || "") : "";
    const gradDirty = touched.has("tgrad") || gradOn !== init.gradOn || (gradOn && nextGradWire !== init.gradWire);
    const outlineColorDirty = touched.has("toutline") || outlineOn !== init.outlineOn || (outlineOn && outlineHex !== init.outline);
    const outlineWidthDirty = touched.has("toutlinew") || ((outlineOn || wasMixedOutline) && outlineWStr !== init.outlineW);
    const applyOutlineWidth = outlineWidthDirty && (outlineOn || (!outlineColorDirty && wasMixedOutline));
    const shadowDirty = touched.has("tshadow") || shadowOn !== init.shadow;
    const glowDirty = touched.has("tglow") || glowOn !== init.glowOn || (glowOn && glowHex !== init.glow);
    const reflectDirty = touched.has("treflect") || reflectOn !== init.reflect;

    if (applyOutlineWidth && (!Number.isFinite(rawPt) || rawPt < 0.25 || rawPt > 100)) {
      const st = byId("doc-textfx-status");
      if (st) st.textContent = "윤곽선 두께는 0.25~100pt 사이여야 합니다";
      return;
    }
    const dirtyKeys = [];
    if (fillDirty) {
      ext.tfill = fillOn ? fillHex : "";
      if (current.fxMixed) current.fxMixed.tfill = false;
      dirtyKeys.push("tfill");
    }
    if (gradDirty) {
      ext.tgrad = nextGradWire;
      if (current.fxMixed) current.fxMixed.tgrad = false;
      dirtyKeys.push("tgrad");
    }
    if (outlineColorDirty) {
      ext.toutline = outlineOn ? outlineHex : "";
      if (current.fxMixed) current.fxMixed.toutline = false;
      dirtyKeys.push("toutline");
      if (!outlineOn) {
        ext.toutlinew = 4;
        if (current.fxMixed) current.fxMixed.toutlinew = false;
        dirtyKeys.push("toutlinew");
      }
    }
    if (applyOutlineWidth) {
      ext.toutlinew = Math.max(1, Math.min(400, Math.round(rawPt * 4)));
      if (current.fxMixed) current.fxMixed.toutlinew = false;
      if (!dirtyKeys.includes("toutlinew")) dirtyKeys.push("toutlinew");
    }
    if (shadowDirty) {
      ext.tshadow = shadowOn;
      if (current.fxMixed) current.fxMixed.tshadow = false;
      dirtyKeys.push("tshadow");
    }
    if (glowDirty) {
      ext.tglow = glowOn ? glowHex : "";
      if (current.fxMixed) current.fxMixed.tglow = false;
      dirtyKeys.push("tglow");
    }
    if (reflectDirty) {
      ext.treflect = reflectOn;
      if (current.fxMixed) current.fxMixed.treflect = false;
      dirtyKeys.push("treflect");
    }
    dlg?.close?.();
    if (current.standalone) {
      if (styleFxCommit) {
        const commit = styleFxCommit;
        styleFxCommit = null;
        commit({
          textFill: ext.tfill || "",
          textOutline: ext.toutline || "",
          textOutlineWidth: ext.toutlinew || 0,
          textShadow: Boolean(ext.tshadow),
          textGlow: ext.tglow || "",
          textReflection: Boolean(ext.treflect),
        });
        return;
      }
      const patch = {};
      if (fillDirty) {
        patch.tfill = ext.tfill || null;
        if (ext.tfill) patch.color = "#" + ext.tfill;
      }
      if (gradDirty) patch.tgrad = ext.tgrad || null;
      if (outlineColorDirty) {
        patch.toutline = ext.toutline || null;
        if (!ext.toutline) patch.toutlinew = null;
      }
      if (applyOutlineWidth) patch.toutlinew = ext.toutlinew;
      if (shadowDirty) patch.tshadow = ext.tshadow ? true : null;
      if (glowDirty) patch.tglow = ext.tglow || null;
      if (reflectDirty) patch.treflect = ext.treflect ? true : null;
      if (Object.keys(patch).length > 0) {
        current.runs?.applyPatch?.(patch, current.range ? { range: current.range } : {});
        const fb = byId("status-command-feedback");
        if (fb) fb.textContent = "텍스트 효과 적용 완료";
      }
      return;
    }
    if (dirtyKeys.length > 0) {
      if (current.fxDirty) for (const k of dirtyKeys) current.fxDirty.add(k);
      current.touched.add("fxExt");
      current.drawSample();
    }
  }

  function ensureTextFxBound(document) {
    if (textFxBound) return;
    textFxBound = true;
    const byId = (id) => document.getElementById(id);
    byId("btn-doc-textfx-ok")?.addEventListener("click", () => commitTextFxDialog(document));
    byId("btn-doc-textfx-clear")?.addEventListener("click", () => clearTextFxControls(document));
    const enableToggle = (toggleId) => {
      const toggle = byId(toggleId);
      if (!toggle) return;
      toggle.checked = true;
      toggle.indeterminate = false;
    };
    const touchGrad = () => {
      const on = byId("doc-textfx-grad-on");
      if (on && !on.checked && !on.indeterminate) on.checked = true;
      if (on) on.indeterminate = false;
      markFxTouched(["tgrad"]);
    };
    const bindTouch = (id, handler) => {
      const el = byId(id);
      if (!el) return;
      el.addEventListener("change", () => handler(el));
      el.addEventListener("input", () => handler(el));
    };
    bindTouch("doc-textfx-fill-on", (el) => {
      el.indeterminate = false;
      markFxTouched(["tfill"]);
    });
    bindTouch("doc-textfx-fill", () => {
      enableToggle("doc-textfx-fill-on");
      markFxTouched(["tfill"]);
    });
    bindTouch("doc-textfx-grad-on", (el) => {
      el.indeterminate = false;
      markFxTouched(["tgrad"]);
    });
    bindTouch("doc-textfx-grad-kind", (el) => {
      if (!current?.fxGrad) return;
      current.fxGrad.kind = el.value || "linear";
      if (current.fxGrad.kind === "path") current.fxGrad.direction = "center";
      touchGrad();
      syncGradUi(document);
    });
    bindTouch("doc-textfx-grad-dir", (el) => {
      if (!current?.fxGrad) return;
      if (current.fxGrad.kind === "linear") {
        const n = Number(el.value);
        if (Number.isInteger(n) && n >= 0 && n <= 359) current.fxGrad.angleDeg = n;
      } else if (["center", "tl", "tr", "bl", "br"].includes(el.value)) {
        current.fxGrad.direction = el.value;
      }
      touchGrad();
      syncGradUi(document);
    });
    bindTouch("doc-textfx-grad-from", (el) => {
      if (current?.fxGrad?.stops?.[0]) {
        const hex = String(el.value || "").replace(/^#/, "").toUpperCase();
        if (/^[0-9A-F]{6}$/.test(hex)) current.fxGrad.stops[0].color = hex;
      }
      touchGrad();
      syncGradUi(document);
    });
    bindTouch("doc-textfx-grad-to", (el) => {
      const stops = current?.fxGrad?.stops;
      if (stops && stops.length >= 2) {
        const hex = String(el.value || "").replace(/^#/, "").toUpperCase();
        if (/^[0-9A-F]{6}$/.test(hex)) stops[stops.length - 1].color = hex;
      }
      touchGrad();
      syncGradUi(document);
    });
    bindTouch("doc-textfx-grad-angle", (el) => {
      const n = Number(el.value);
      if (current?.fxGrad && Number.isInteger(n) && n >= 0 && n <= 359) {
        current.fxGrad.angleDeg = n;
        syncGradDirOptions(document, current.fxGrad.kind, String(n));
        const preview = byId("doc-textfx-grad-preview");
        if (preview) preview.style.backgroundImage = FX.gradientCss(current.fxGrad);
      }
      touchGrad();
    });
    byId("btn-doc-textfx-grad-add")?.addEventListener("click", () => {
      const spec = current?.fxGrad;
      if (!spec || spec.stops.length >= (FX.MAX_GRADIENT_STOPS || 10)) return;
      const idx = Math.max(0, Math.min(spec.stops.length - 1, spec.selectedStop || 0));
      const a = spec.stops[idx];
      const b = spec.stops[Math.min(spec.stops.length - 1, idx + 1)];
      const nextPos = idx < spec.stops.length - 1 ? Math.round((a.pos + b.pos) / 2) : Math.max(0, Math.min(100, a.pos - 10));
      const created = { pos: nextPos, color: a.color, alpha: a.alpha };
      spec.stops.splice(idx + 1, 0, created);
      spec.stops.sort((x, y) => x.pos - y.pos);
      spec.selectedStop = Math.max(0, spec.stops.indexOf(created));
      touchGrad();
      syncGradUi(document);
    });
    byId("btn-doc-textfx-grad-remove")?.addEventListener("click", () => {
      const spec = current?.fxGrad;
      if (!spec || spec.stops.length <= 2) return;
      const idx = Math.max(0, Math.min(spec.stops.length - 1, spec.selectedStop || 0));
      spec.stops.splice(idx, 1);
      spec.selectedStop = Math.max(0, Math.min(spec.stops.length - 1, idx - 1));
      touchGrad();
      syncGradUi(document);
    });
    bindTouch("doc-textfx-grad-stop-color", (el) => {
      const spec = current?.fxGrad;
      const sel = spec?.stops?.[spec.selectedStop || 0];
      if (!sel) return;
      const hex = String(el.value || "").replace(/^#/, "").toUpperCase();
      if (/^[0-9A-F]{6}$/.test(hex)) sel.color = hex;
      touchGrad();
      syncGradUi(document);
    });
    bindTouch("doc-textfx-grad-stop-pos", (el) => {
      const spec = current?.fxGrad;
      const sel = spec?.stops?.[spec.selectedStop || 0];
      if (!sel) return;
      const n = Number(el.value);
      if (Number.isFinite(n)) sel.pos = Math.max(0, Math.min(100, Math.round(n)));
      touchGrad();
      const preview = byId("doc-textfx-grad-preview");
      if (preview) preview.style.backgroundImage = FX.gradientCss(spec);
      const btn = byId("doc-textfx-grad-stops")?.querySelector?.(`[data-stop-idx="${spec.selectedStop}"]`);
      if (btn && btn.lastChild?.nodeType === 3) btn.lastChild.nodeValue = `${sel.pos}%`;
    });
    bindTouch("doc-textfx-grad-stop-trans", (el) => {
      const spec = current?.fxGrad;
      const sel = spec?.stops?.[spec.selectedStop || 0];
      if (!sel) return;
      const n = Number(el.value);
      if (Number.isFinite(n)) sel.alpha = 100 - Math.max(0, Math.min(100, Math.round(n)));
      touchGrad();
      const preview = byId("doc-textfx-grad-preview");
      if (preview) preview.style.backgroundImage = FX.gradientCss(spec);
    });
    bindTouch("doc-textfx-outline-on", (el) => {
      el.indeterminate = false;
      if (!el.checked || !current?.fxMixed?.toutlinew) markFxTouched(["toutline", "toutlinew"]);
      else markFxTouched(["toutline"]);
    });
    bindTouch("doc-textfx-outline", () => {
      enableToggle("doc-textfx-outline-on");
      if (!current?.fxInitial?.outlineOn && !current?.fxMixed?.toutline && !current?.fxMixed?.toutlinew) {
        markFxTouched(["toutline", "toutlinew"]);
      } else {
        markFxTouched(["toutline"]);
      }
    });
    bindTouch("doc-textfx-outline-w", () => {
      const on = byId("doc-textfx-outline-on");
      if (on && !on.checked && !on.indeterminate) {
        on.checked = true;
        markFxTouched(["toutline", "toutlinew"]);
      } else {
        markFxTouched(["toutlinew"]);
      }
    });
    bindTouch("doc-textfx-shadow", (el) => {
      el.indeterminate = false;
      markFxTouched(["tshadow"]);
    });
    bindTouch("doc-textfx-reflect", (el) => {
      el.indeterminate = false;
      markFxTouched(["treflect"]);
    });
    bindTouch("doc-textfx-glow-on", (el) => {
      el.indeterminate = false;
      markFxTouched(["tglow"]);
    });
    bindTouch("doc-textfx-glow", () => {
      enableToggle("doc-textfx-glow-on");
      markFxTouched(["tglow"]);
    });
  }

  function openTextFxDialog(document) {
    const byId = (id) => document.getElementById(id);
    const dlg = byId("doc-textfx-dialog");
    if (!dlg || !current?.fxExt) return false;
    ensureTextFxBound(document);
    paintTextFxGallery(document);
    const ext = current.fxExt;
    const mixed = current.fxMixed || {};
    const fillHex = (ext.tfill || "1E88E5").toUpperCase();
    const parsedGrad = FX.parseGradient(ext.tgrad || "");
    current.fxGrad = cloneGradSpec(parsedGrad);
    const outlineHex = (ext.toutline || "1F2937").toUpperCase();
    const glowHex = (ext.tglow || "FFC107").toUpperCase();
    const outlineWStr = String((ext.toutlinew || 4) / 4);
    const set = (id, fn) => { const el = byId(id); if (el) fn(el); };
    set("doc-textfx-fill-on", (e) => { e.checked = Boolean(ext.tfill); e.indeterminate = Boolean(mixed.tfill); });
    setColorInputAndChip(document, "doc-textfx-fill", fillHex);
    set("doc-textfx-grad-on", (e) => { e.checked = Boolean(ext.tgrad); e.indeterminate = Boolean(mixed.tgrad); });
    syncGradUi(document);
    set("doc-textfx-outline-on", (e) => { e.checked = Boolean(ext.toutline); e.indeterminate = Boolean(mixed.toutline); });
    setColorInputAndChip(document, "doc-textfx-outline", outlineHex);
    set("doc-textfx-outline-w", (e) => (e.value = outlineWStr));
    set("doc-textfx-shadow", (e) => { e.checked = Boolean(ext.tshadow); e.indeterminate = Boolean(mixed.tshadow); });
    set("doc-textfx-glow-on", (e) => { e.checked = Boolean(ext.tglow); e.indeterminate = Boolean(mixed.tglow); });
    setColorInputAndChip(document, "doc-textfx-glow", glowHex);
    set("doc-textfx-reflect", (e) => { e.checked = Boolean(ext.treflect); e.indeterminate = Boolean(mixed.treflect); });
    set("doc-textfx-status", (e) => (e.textContent = ""));
    current.fxTouched = new Set();
    current.fxInitial = {
      fillOn: Boolean(ext.tfill),
      fill: fillHex,
      gradOn: Boolean(ext.tgrad),
      gradWire: parsedGrad ? (FX.formatGradient(parsedGrad) || "") : "",
      outlineOn: Boolean(ext.toutline),
      outline: outlineHex,
      outlineW: outlineWStr,
      shadow: Boolean(ext.tshadow),
      glowOn: Boolean(ext.tglow),
      glow: glowHex,
      reflect: Boolean(ext.treflect),
    };
    if (typeof dlg.showModal === "function") dlg.showModal();
    else dlg.open = true;
    return true;
  }

  function openTextEffectsStandalone(env) {
    const document = env?.document;
    const runs = env?.runs;
    if (!document || !runs) return false;
    const state = runs.getState?.() || {};
    const cleanStateHex = (v) => (typeof v === "string" && v !== MIXED ? v.replace(/^#/, "").toUpperCase() : "");
    const fxExt = {
      tfill: cleanStateHex(state.tfill),
      tgrad: typeof state.tgrad === "string" && state.tgrad !== MIXED ? state.tgrad : "",
      toutline: cleanStateHex(state.toutline),
      toutlinew: Number.isInteger(state.toutlinew) ? state.toutlinew : 4,
      tshadow: state.tshadow === true,
      tglow: cleanStateHex(state.tglow),
      treflect: state.treflect === true,
    };
    const fxMixed = {
      tfill: state.tfill === MIXED,
      tgrad: state.tgrad === MIXED,
      toutline: state.toutline === MIXED,
      toutlinew: state.toutlinew === MIXED,
      tshadow: state.tshadow === MIXED,
      tglow: state.tglow === MIXED,
      treflect: state.treflect === MIXED,
    };
    styleFxCommit = null;
    current = { fxExt, fxMixed, runs, document, range: runs.rememberRange?.() ?? runs.currentRange?.() ?? runs.getLastRange?.() ?? null, standalone: true };
    return openTextFxDialog(document);
  }

  function openTextEffectsForStyle(env, def, commit) {
    const document = env?.document;
    if (!document) return false;
    const clean = (v) => (typeof v === "string" && /^[0-9A-Fa-f]{6}$/.test(v) ? v.toUpperCase() : "");
    const fxExt = {
      tfill: clean(def?.textFill),
      toutline: clean(def?.textOutline),
      toutlinew: Number.isInteger(def?.textOutlineWidth) ? def.textOutlineWidth : 4,
      tshadow: def?.textShadow === true,
      tglow: clean(def?.textGlow),
      treflect: def?.textReflection === true,
    };
    const fxMixed = { tfill: false, toutline: false, toutlinew: false, tshadow: false, tglow: false, treflect: false };
    styleFxCommit = commit;
    current = { fxExt, fxMixed, runs: env?.runs ?? null, document, range: null, standalone: true };
    return openTextFxDialog(document);
  }

  host.__CONSORSOFFICE_DOC_FONT_DIALOG__ = {
    open, openTextEffectsStandalone, openTextEffectsForStyle, spacingShown, spacingTwips, positionShown, positionHalfPt, scalePercent, kerningHalfPt,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
