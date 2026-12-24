(function (host) {
  "use strict";

  // 디자인 > 색 구성표 of the slide editor (PD-398): the twelve colors of the theme (`a:clrScheme`: dark 1, light 1, dark 2,
  // light 2, accent 1 to 6, hyperlink, followed hyperlink) the deck is saved with. Choosing a scheme sets it on the deck and
  // moves every object, background and gradient stop that uses a color of the old scheme to the same slot of the new one, so the
  // slides follow the scheme as theme-colored objects do in the Korean presentation program. Colors that are in no slot stay.
  // The schemes below are palettes of this editor (the first is the one every saved theme starts with); the file part is written by
  // `pptx_deck_settings.rs`.
  const SLOT_LABELS = ["어두운 색 1", "밝은 색 1", "어두운 색 2", "밝은 색 2", "강조 1", "강조 2", "강조 3", "강조 4", "강조 5", "강조 6", "하이퍼링크", "열어 본 하이퍼링크"];
  const SCHEMES = Object.freeze([
    { name: "ConsorsOffice", colors: ["000000", "FFFFFF", "1C1F2E", "EEF0F6", "4F5BD5", "7A5AF8", "2E9E6B", "D98E04", "C2410C", "0E7490", "2563EB", "7C3AED"] },
    { name: "Office", colors: ["000000", "FFFFFF", "44546A", "E7E6E6", "4472C4", "ED7D31", "A5A5A5", "FFC000", "5B9BD5", "70AD47", "0563C1", "954F72"] },
    { name: "Office 2007–2010", colors: ["000000", "FFFFFF", "1F497D", "EEECE1", "4F81BD", "C0504D", "9BBB59", "8064A2", "4BACC6", "F79646", "0000FF", "800080"] },
    { name: "회색조", colors: ["000000", "FFFFFF", "333333", "E6E6E6", "595959", "7F7F7F", "A6A6A6", "BFBFBF", "D9D9D9", "404040", "404040", "7F7F7F"] },
    { name: "파랑", colors: ["000000", "FFFFFF", "17375E", "DCE6F1", "1F5C99", "2E86C1", "5DADE2", "85C1E9", "1B4F72", "2874A6", "0563C1", "6C3483"] },
    { name: "녹색", colors: ["000000", "FFFFFF", "1E4D2B", "E8F1E4", "2E7D32", "66A04B", "9CCC65", "C5E1A5", "1B5E20", "558B2F", "0563C1", "6C3483"] },
    { name: "주황", colors: ["000000", "FFFFFF", "5D3A1A", "F8EBDD", "E65100", "F57C00", "FFA726", "FFCC80", "BF360C", "EF6C00", "0563C1", "6C3483"] },
  ]);
  const DIALOG = "slide-colors-dialog";
  const DEFAULT_SCHEME = SCHEMES[0];

  const EFFECT_PRESETS = Object.freeze([
    { id: "keep", label: "현재 유지" },
    { id: "office", label: "Office", outlineWidthPt: 1, shadow: { color: "000000", alphaPct: 28, blurPt: 4, distPt: 2, angleDeg: 45 } },
    { id: "subtle", label: "미세한 효과", outlineWidthPt: 0.75, shadow: null },
    { id: "moderate", label: "보통 효과", outlineWidthPt: 1.5, shadow: { color: "000000", alphaPct: 38, blurPt: 6, distPt: 3, angleDeg: 45 } },
    { id: "intense", label: "강한 효과", outlineWidthPt: 2.25, shadow: { color: "000000", alphaPct: 50, blurPt: 10, distPt: 5, angleDeg: 45 } },
  ]);

  const BG_STYLE_PRESETS = Object.freeze([
    { id: "keep", label: "현재 유지", build: null },
    { id: "style-1", label: "스타일 1 (밝은 배경)", build: (c) => ({ kind: "solid", color: c[1] }) },
    { id: "style-2", label: "스타일 2 (연한 배경)", build: (c) => ({ kind: "solid", color: c[3] }) },
    { id: "style-3", label: "스타일 3 (어두운 배경)", build: (c) => ({ kind: "solid", color: c[2] }) },
    { id: "style-4", label: "스타일 4 (진한 배경)", build: (c) => ({ kind: "solid", color: c[0] }) },
    { id: "style-5", label: "스타일 5 (밝은 그라데이션)", build: (c) => ({ kind: "gradient", from: c[1], to: c[3], angleDeg: 135 }) },
    { id: "style-6", label: "스타일 6 (강조 그라데이션)", build: (c) => ({ kind: "gradient", from: c[3], to: c[4], angleDeg: 135 }) },
    { id: "style-7", label: "스타일 7 (어두운 그라데이션)", build: (c) => ({ kind: "gradient", from: c[2], to: c[0], angleDeg: 135 }) },
    { id: "style-8", label: "스타일 8 (강조 어두운 그라데이션)", build: (c) => ({ kind: "gradient", from: c[4], to: c[2], angleDeg: 135 }) },
  ]);

  function applyEffectPresetToSlide(slide, preset) {
    if (!preset || preset.id === "keep") return;
    for (const el of slide.elements || []) {
      if (el.kind !== "shape") continue;
      if (preset.shadow) el.shadow = { ...preset.shadow };
      else delete el.shadow;
      if (el.outline) el.outline = { ...el.outline, widthPt: preset.outlineWidthPt };
    }
  }

  const sameColors = (a, b) => a.length === b.length && a.every((c, i) => c === b[i]);

  // `from` slot colors mapped to the same slot of `to`; a color the old scheme has twice goes to its first slot.
  function slotMap(from, to) {
    const map = new Map();
    from.forEach((c, i) => { if (!map.has(c) && c !== to[i]) map.set(c, to[i]); });
    return map;
  }

  // Moves the colors of one slide through `map`.
  function recolorSlide(slide, map) {
    if (!slide || typeof slide !== "object") return;
    const swap = (c) => (typeof c === "string" && map.has(c.toUpperCase().replace(/^#/, "")) ? map.get(c.toUpperCase().replace(/^#/, "")) : c);
    for (const list of [slide.elements, slide.masterElements]) {
      for (const el of Array.isArray(list) ? list : []) {
        if (!el || typeof el !== "object") continue;
        for (const key of ["fill", "stroke", "color"]) if (el[key]) el[key] = swap(el[key]);
        if (el.outline?.color) el.outline = { ...el.outline, color: swap(el.outline.color) };
        if (el.shadow?.color) el.shadow = { ...el.shadow, color: swap(el.shadow.color) };
        if (el.fillExt?.kind === "gradient") el.fillExt = { ...el.fillExt, from: swap(el.fillExt.from), to: swap(el.fillExt.to) };
      }
    }
    const bg = slide.background;
    if (bg?.kind === "solid") slide.background = { ...bg, color: swap(bg.color) };
    else if (bg?.kind === "gradient") slide.background = { ...bg, from: swap(bg.from), to: swap(bg.to) };
  }

  function createSlideColors(deps) {
    const { document, slideDeckState: deck, getActiveSlideIndex, getPanels, pushUndoSnapshot, noteActivity } = deps;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
    const $ = (id) => document.getElementById(id);
    const current = () => deck[0]?.colorScheme || DEFAULT_SCHEME;

    function preview(scheme) {
      const box = $("slide-colors-preview");
      if (!box) return;
      box.replaceChildren(...scheme.colors.map((c, i) => {
        const chip = document.createElement("span");
        chip.className = "dialog-swatch-chip";
        chip.style.setProperty("--dialog-swatch", "#" + c);
        chip.title = SLOT_LABELS[i] + " #" + c;
        return chip;
      }));
    }

    function open() {
      const select = $("slide-colors-scheme");
      const now = current();
      // The last entry is the deck's own scheme when it is none of the built-in ones (a theme from a file).
      const list = [...SCHEMES, { name: "사용자 지정", colors: now.colors }];
      kit.fillOptions("slide-colors-scheme", list.map((s, i) => [String(i), s.name]));
      select.__schemes = list;
      const at = SCHEMES.findIndex((s) => sameColors(s.colors, now.colors));
      kit.setSelect("slide-colors-scheme", String(at < 0 ? SCHEMES.length : at));
      const fontPresets = host.__CONSORSOFFICE_SLIDE_PARITY__?.FONT_PRESETS || [];
      const curFont = deck[0]?.fontScheme;
      if ($("slide-colors-fonts") && fontPresets.length > 0) {
        kit.fillOptions("slide-colors-fonts", fontPresets.map((f, i) => [String(i), f.name + " (" + f.majorEa + " / " + f.minorEa + ")"]));
        const fIdx = curFont ? fontPresets.findIndex((f) => f.majorEa === curFont.majorEa && f.minorEa === curFont.minorEa) : 0;
        kit.setSelect("slide-colors-fonts", String(fIdx >= 0 ? fIdx : 0));
      }
      if ($("slide-colors-effects")) {
        kit.fillOptions("slide-colors-effects", EFFECT_PRESETS.map((p) => [p.id, p.label]));
        kit.setSelect("slide-colors-effects", "keep");
      }
      if ($("slide-colors-bg")) {
        kit.fillOptions("slide-colors-bg", BG_STYLE_PRESETS.map((p) => [p.id, p.label]));
        kit.setSelect("slide-colors-bg", "keep");
      }
      kit.note("slide-colors-status", "");
      preview(list[at < 0 ? SCHEMES.length : at]);
      kit.openDialog(DIALOG);
      $("btn-slide-colors-ok")?.focus?.();
    }

    const chosen = () => $("slide-colors-scheme")?.__schemes?.[Number(kit.val("slide-colors-scheme"))] || DEFAULT_SCHEME;

    function apply() {
      const next = chosen();
      const old = current();
      const fontPresets = host.__CONSORSOFFICE_SLIDE_PARITY__?.FONT_PRESETS || [];
      const chosenFont = fontPresets[Number(kit.val("slide-colors-fonts"))] || fontPresets[0];
      const nextFont = host.__CONSORSOFFICE_SLIDE_PARITY__?.normalizeFontScheme?.(chosenFont) || undefined;
      const oldFont = deck[0]?.fontScheme;
      const fontChanged = JSON.stringify(nextFont || null) !== JSON.stringify(oldFont || null);
      const effectId = $("slide-colors-effects") ? kit.val("slide-colors-effects") : "keep";
      const effectPreset = EFFECT_PRESETS.find((p) => p.id === effectId) || EFFECT_PRESETS[0];
      const bgId = $("slide-colors-bg") ? kit.val("slide-colors-bg") : "keep";
      const bgPreset = BG_STYLE_PRESETS.find((p) => p.id === bgId) || BG_STYLE_PRESETS[0];
      const effectChanged = effectPreset.id !== "keep";
      const bgChanged = typeof bgPreset.build === "function";
      kit.closeDialog(DIALOG);
      if (sameColors(next.colors, old.colors) && !fontChanged && !effectChanged && !bgChanged) return;
      pushUndoSnapshot(false);
      const map = slotMap(old.colors, next.colors);
      const stored = sameColors(next.colors, DEFAULT_SCHEME.colors) ? undefined : { name: next.name === "사용자 지정" ? old.name || "" : next.name, colors: [...next.colors] };
      for (const s of deck) {
        if (!sameColors(next.colors, old.colors)) recolorSlide(s, map);
        s.colorScheme = stored;
        if (nextFont) s.fontScheme = structuredClone(nextFont);
        else delete s.fontScheme;
        if (effectChanged) applyEffectPresetToSlide(s, effectPreset);
        if (bgChanged) s.background = bgPreset.build(next.colors);
      }
      getPanels().renderSlideDeck(getActiveSlideIndex());
      noteActivity();
    }

    function run(act) {
      if (act !== "color-scheme") return false;
      open();
      return true;
    }

    function bind() {
      const bindDialog = () => {
        $("btn-slide-colors-ok")?.addEventListener("click", apply);
        $("slide-colors-scheme")?.addEventListener("change", () => preview(chosen()));
        $(DIALOG)?.querySelectorAll?.("[data-dialog-close]").forEach((btn) => btn.addEventListener("click", () => kit.closeDialog(DIALOG)));
      };
      const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
      if (lazy?.onHydrate) lazy.onHydrate(DIALOG, bindDialog, document);
      else bindDialog();
    }

    return { bind, run, closeAll: () => kit.closeDialog(DIALOG) };
  }

  host.__CONSORSOFFICE_SLIDE_COLORS_MATH__ = { SCHEMES, EFFECT_PRESETS, BG_STYLE_PRESETS, slotMap, recolorSlide, applyEffectPresetToSlide };
  host.__CONSORSOFFICE_CREATE_SLIDE_COLORS__ = createSlideColors;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
