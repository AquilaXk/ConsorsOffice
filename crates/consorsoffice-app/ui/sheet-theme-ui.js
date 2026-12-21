(function (host) {
  "use strict";

  // 페이지 레이아웃 ▸ 테마 ▸ 테마 / 색 / 글꼴 / 효과 (PD-470).
  // Reuses `sheet-table-style.js` (`setTheme`/`getTheme`/`themeColors`, SpreadsheetML 12-slot order
  // `[lt1, dk1, lt2, dk2, accent1..6, hlink, folHlink]`) and `sheet-default-font.js` (`set`/`get`).
  // Color schemes mirror `slide-themes.js` re-ordered from DrawingML `[dk1, lt1, dk2, lt2, ...]` to SpreadsheetML.
  const DIALOG = "sheet-theme-dialog";

  const COLOR_SCHEMES = Object.freeze([
    {
      id: "office",
      name: "Office",
      colors: ["ffffff", "000000", "e7e6e6", "44546a", "4472c4", "ed7d31", "a5a5a5", "ffc000", "5b9bd5", "70ad47", "0563c1", "954f72"],
    },
    {
      id: "consorsoffice",
      name: "ConsorsOffice",
      colors: ["ffffff", "000000", "eef0f6", "1c1f2e", "4f5bd5", "7a5af8", "2e9e6b", "d98e04", "c2410c", "0e7490", "2563eb", "7c3aed"],
    },
    {
      id: "facet",
      name: "패싯",
      colors: ["ffffff", "000000", "ebebeb", "2c3c43", "90c226", "54a021", "e6b91e", "e76618", "c42f1a", "918655", "99ca3c", "b9d181"],
    },
    {
      id: "ion",
      name: "이온",
      colors: ["ffffff", "000000", "e5e7eb", "1b1f3b", "b01513", "ea6312", "e6b729", "6aac90", "54849a", "9e5e9b", "58c1ba", "828282"],
    },
    {
      id: "organic",
      name: "유기적",
      colors: ["ffffff", "000000", "dadada", "212121", "83992a", "3c9770", "44709d", "a23c33", "d97828", "deb340", "7097d3", "9b8f7c"],
    },
    {
      id: "retrospect",
      name: "회고",
      colors: ["ffffff", "000000", "ccd1b9", "637052", "e48312", "bd582c", "865640", "9b8357", "c2bc80", "94a088", "e48312", "bd582c"],
    },
    {
      id: "slice",
      name: "슬라이스",
      colors: ["ffffff", "000000", "dce6f1", "17375e", "052f61", "a50e82", "14967c", "6a9e1f", "e87d37", "c62324", "0563c1", "954f72"],
    },
    {
      id: "grayscale",
      name: "회색조",
      colors: ["ffffff", "000000", "e6e6e6", "333333", "595959", "7f7f7f", "a6a6a6", "bfbfbf", "d9d9d9", "404040", "404040", "7f7f7f"],
    },
  ]);

  const FONT_SCHEMES = Object.freeze([
    { id: "malgun", name: "맑은 고딕 (기본)", fontName: "맑은 고딕", sizePt: 11 },
    { id: "nanum", name: "나눔고딕", fontName: "나눔고딕", sizePt: 11 },
    { id: "noto", name: "본고딕 (Noto Sans KR)", fontName: "Noto Sans KR", sizePt: 11 },
    { id: "batang", name: "바탕", fontName: "바탕", sizePt: 11 },
    { id: "dotum", name: "돋움", fontName: "돋움", sizePt: 10 },
    { id: "calibri", name: "Calibri", fontName: "Calibri", sizePt: 11 },
  ]);

  const EFFECT_PRESETS = Object.freeze([
    { id: "office", name: "Office", strokeWidthPt: 1.25 },
    { id: "subtle", name: "미세한 효과", strokeWidthPt: 0.75 },
    { id: "moderate", name: "보통 효과", strokeWidthPt: 1.5 },
    { id: "intense", name: "강한 효과", strokeWidthPt: 2.25 },
  ]);

  const THEMES = Object.freeze([
    { id: "office", name: "Office", colorId: "office", fontId: "malgun", effectId: "office" },
    { id: "consorsoffice", name: "ConsorsOffice", colorId: "consorsoffice", fontId: "malgun", effectId: "office" },
    { id: "facet", name: "패싯", colorId: "facet", fontId: "noto", effectId: "moderate" },
    { id: "ion", name: "이온", colorId: "ion", fontId: "nanum", effectId: "intense" },
    { id: "organic", name: "유기적", colorId: "organic", fontId: "batang", effectId: "subtle" },
    { id: "retrospect", name: "회고", colorId: "retrospect", fontId: "dotum", effectId: "moderate" },
    { id: "slice", name: "슬라이스", colorId: "slice", fontId: "noto", effectId: "intense" },
    { id: "grayscale", name: "회색조", colorId: "grayscale", fontId: "calibri", effectId: "subtle" },
  ]);

  function createSheetThemeUi(deps) {
    const {
      document,
      grid,
      commitIfEditing,
      focusAnchor,
      refreshWindowFromModel,
      enqueueWorkspaceHistoryOp,
      drainInFlightSheetWork,
      sheetHistory,
      kit,
      say,
    } = deps;

    const tableStyle = () => host.__CONSORSOFFICE_SHEET_TABLE_STYLE__;
    const defaultFont = () => host.__CONSORSOFFICE_SHEET_DEFAULT_FONT__;
    const $ = (id) => document.getElementById(id);

    let bound = false;
    let activeEffectId = EFFECT_PRESETS[0].id;
    let customThemeName = null;

    const findScheme = (list, id) => list.find((item) => item.id === id) || list[0];
    const getEffect = () => findScheme(EFFECT_PRESETS, activeEffectId);

    function currentCustomColors() {
      const cur = tableStyle()?.getTheme?.();
      if (!Array.isArray(cur) || cur.length !== 12) return null;
      const hit = COLOR_SCHEMES.find((s) => s.colors.every((hex, i) => hex === String(cur[i] || "").toLowerCase()));
      return hit ? null : cur.map((hex) => String(hex).toLowerCase());
    }

    function detectColorId() {
      const cur = tableStyle()?.themeColors?.() || COLOR_SCHEMES[0].colors;
      const hit = COLOR_SCHEMES.find((s) => s.colors.every((hex, i) => hex === String(cur[i] || "").toLowerCase()));
      if (hit) return hit.id;
      return currentCustomColors() ? "custom" : COLOR_SCHEMES[0].id;
    }

    function currentCustomFont() {
      const cur = defaultFont()?.get?.();
      if (!cur || !cur.name) return null;
      const hit = FONT_SCHEMES.find((f) => f.fontName === cur.name && f.sizePt === cur.size);
      return hit
        ? null
        : {
            id: "custom",
            name: `현재 통합 문서 글꼴 (${cur.name} ${cur.size}pt)`,
            fontName: cur.name,
            sizePt: cur.size,
            colPx: cur.colPx,
          };
    }

    function detectFontId() {
      const cur = defaultFont()?.get?.();
      if (!cur) return FONT_SCHEMES[0].id;
      const hit = FONT_SCHEMES.find((f) => f.fontName === cur.name && f.sizePt === cur.size);
      return hit ? hit.id : "custom";
    }

    function resolveColorScheme(colorId) {
      if (colorId === "custom") {
        const custom = currentCustomColors();
        if (custom) return { id: "custom", name: "현재 통합 문서 색", colors: custom };
      }
      return findScheme(COLOR_SCHEMES, colorId);
    }

    function resolveFontScheme(fontId) {
      if (fontId === "custom") {
        const custom = currentCustomFont();
        if (custom) return custom;
      }
      return findScheme(FONT_SCHEMES, fontId);
    }

    function renderPreview(colorId, fontId, effectId) {
      const cs = resolveColorScheme(colorId);
      const fs = resolveFontScheme(fontId);
      const ef = findScheme(EFFECT_PRESETS, effectId);
      const box = $("sheet-theme-preview");
      if (box) {
        const labels = ["강조 1", "강조 2", "강조 3", "강조 4", "강조 5", "강조 6"];
        box.replaceChildren(
          ...labels.map((label, i) => {
            const hex = cs.colors[4 + i];
            const chip = document.createElement("span");
            chip.className = "dialog-swatch-chip";
            chip.style.setProperty("--dialog-swatch", "#" + hex);
            chip.title = label + " #" + hex.toUpperCase();
            return chip;
          })
        );
      }
      const meta = $("sheet-theme-meta");
      if (meta) {
        meta.textContent = `${cs.name} · ${fs.fontName} ${fs.sizePt}pt · ${ef.name}`;
      }
    }

    function renderTiles(selectedId) {
      const custom = currentCustomColors();
      const tiles = THEMES.map((t) => ({ id: t.id, name: t.name, colors: findScheme(COLOR_SCHEMES, t.colorId).colors }));
      if (custom || currentCustomFont()) {
        tiles.unshift({ id: "custom", name: customThemeName || "사용자 지정 테마", colors: custom || COLOR_SCHEMES[0].colors });
      }
      host.__CONSORSOFFICE_THMX_UI__?.renderThemeTiles(document, $("sheet-theme-tiles"), tiles, selectedId, (tile) => {
        if (tile.id === "custom") {
          const cid = detectColorId();
          const fid = detectFontId();
          kit.setSelect("sheet-theme-preset", "custom");
          kit.setSelect("sheet-theme-colors", cid);
          kit.setSelect("sheet-theme-fonts", fid);
          kit.setSelect("sheet-theme-effects", activeEffectId);
          renderPreview(cid, fid, activeEffectId);
          renderTiles("custom");
          return;
        }
        const preset = findScheme(THEMES, tile.id);
        kit.setSelect("sheet-theme-preset", preset.id);
        kit.setSelect("sheet-theme-colors", preset.colorId);
        kit.setSelect("sheet-theme-fonts", preset.fontId);
        kit.setSelect("sheet-theme-effects", preset.effectId);
        renderPreview(preset.colorId, preset.fontId, preset.effectId);
        renderTiles(preset.id);
      });
    }

    async function commitThemeValues(name, nextColors, nextFontObj) {
      const curFont = defaultFont()?.get?.();
      const nextFont = nextFontObj && !(nextFontObj.name === "맑은 고딕" && nextFontObj.size === 11) ? nextFontObj : null;
      const keepsWorkbookColPx = curFont && nextFontObj && curFont.name === nextFontObj.name && curFont.size === nextFontObj.size && Number.isInteger(curFont.colPx);
      const nextColPx = keepsWorkbookColPx ? curFont.colPx : defaultFont()?.STANDARD_COL_PX;
      await enqueueWorkspaceHistoryOp(async () => {
        await drainInFlightSheetWork();
        commitIfEditing?.();
        const step = sheetHistory.begin({ parts: ["workbookTheme", "defaultFont"] });
        tableStyle()?.setTheme?.(nextColors);
        defaultFont()?.set?.(nextFont, nextColPx, document);
        sheetHistory.commit(step);
      });
      refreshWindowFromModel?.();
      grid.layoutChanged?.();
      host.__CONSORSOFFICE_SHEET_CHART_UI__?.syncLayer?.();
      say(`테마 적용: ${name}`);
      return true;
    }

    async function applyThemeSelection({ presetId, colorId, fontId, effectId }) {
      const cs = resolveColorScheme(colorId);
      const fs = resolveFontScheme(fontId);
      const ef = findScheme(EFFECT_PRESETS, effectId);
      const nextColors = cs.id === "office" ? null : [...cs.colors];
      activeEffectId = ef.id;
      const label = presetId === "custom" && customThemeName ? customThemeName : `${cs.name} (${fs.fontName}, ${ef.name})`;
      return commitThemeValues(label, nextColors, { name: fs.fontName, size: fs.sizePt });
    }

    async function importThmxBytes(bytes) {
      const thmx = host.__CONSORSOFFICE_THMX_UI__;
      if (!thmx) throw new Error("테마 불러오기 모듈이 준비되지 않았습니다.");
      const parsed = await thmx.parseThmxBytes(bytes, deps.invokeIpc);
      const c = parsed.colors;
      // Convert DrawingML [dk1, lt1, dk2, lt2, ...] to SpreadsheetML [lt1, dk1, lt2, dk2, ...]
      const ssml = [c[1], c[0], c[3], c[2], c[4], c[5], c[6], c[7], c[8], c[9], c[10], c[11]].map((h) => h.toLowerCase());
      const curFont = defaultFont()?.get?.();
      customThemeName = parsed.name;
      const ok = await commitThemeValues(parsed.name, ssml, { name: parsed.minorFont, size: curFont?.size || 11 });
      kit.closeDialog(DIALOG);
      return ok;
    }

    function open() {
      ensureBound();
      const custom = currentCustomColors();
      const colorOpts = COLOR_SCHEMES.map((c) => [c.id, c.name]);
      if (custom) colorOpts.unshift(["custom", customThemeName ? customThemeName + " 색" : "현재 통합 문서 색"]);
      const customFont = currentCustomFont();
      const fontOpts = FONT_SCHEMES.map((f) => [f.id, f.name]);
      if (customFont) fontOpts.unshift(["custom", customFont.name]);
      const colorId = detectColorId();
      const fontId = detectFontId();
      const matchedPreset = THEMES.find((t) => t.colorId === colorId && t.fontId === fontId) || THEMES.find((t) => t.colorId === colorId);
      const isCustomPreset = Boolean(custom || customFont || (!matchedPreset && colorId !== COLOR_SCHEMES[0].id));
      const presetOpts = THEMES.map((t) => [t.id, t.name]);
      if (isCustomPreset) presetOpts.unshift(["custom", customThemeName || "사용자 지정 테마"]);
      kit.fillOptions("sheet-theme-preset", presetOpts);
      kit.fillOptions("sheet-theme-colors", colorOpts);
      kit.fillOptions("sheet-theme-fonts", fontOpts);
      kit.fillOptions("sheet-theme-effects", EFFECT_PRESETS.map((e) => [e.id, e.name]));
      const presetId = isCustomPreset ? "custom" : (matchedPreset || THEMES[0]).id;
      kit.setSelect("sheet-theme-preset", presetId);
      kit.setSelect("sheet-theme-colors", colorId);
      kit.setSelect("sheet-theme-fonts", fontId);
      kit.setSelect("sheet-theme-effects", activeEffectId);
      kit.note("sheet-theme-status", "");
      renderTiles(presetId);
      renderPreview(colorId, fontId, activeEffectId);
      if (!kit.openDialog(DIALOG)) return false;
      $("btn-sheet-theme-ok")?.focus?.();
      return true;
    }

    function ensureBound() {
      if (bound) return;
      bound = true;
      const bindDialog = () => {
        $("sheet-theme-preset")?.addEventListener("change", () => {
          const chosen = kit.val("sheet-theme-preset");
          if (chosen === "custom") {
            const cid = detectColorId();
            const fid = detectFontId();
            kit.setSelect("sheet-theme-colors", cid);
            kit.setSelect("sheet-theme-fonts", fid);
            kit.setSelect("sheet-theme-effects", activeEffectId);
            renderPreview(cid, fid, activeEffectId);
            renderTiles("custom");
            return;
          }
          const preset = findScheme(THEMES, chosen);
          kit.setSelect("sheet-theme-colors", preset.colorId);
          kit.setSelect("sheet-theme-fonts", preset.fontId);
          kit.setSelect("sheet-theme-effects", preset.effectId);
          renderPreview(preset.colorId, preset.fontId, preset.effectId);
          renderTiles(preset.id);
        });
        for (const id of ["sheet-theme-colors", "sheet-theme-fonts", "sheet-theme-effects"]) {
          $(id)?.addEventListener("change", () => {
            renderPreview(kit.val("sheet-theme-colors"), kit.val("sheet-theme-fonts"), kit.val("sheet-theme-effects"));
          });
        }
        host.__CONSORSOFFICE_THMX_UI__?.bindBrowseInput(
          $("btn-sheet-theme-browse"),
          $("sheet-theme-file"),
          importThmxBytes,
          (msg) => kit.note("sheet-theme-status", msg),
        );
        $("btn-sheet-theme-ok")?.addEventListener("click", () => {
          const spec = {
            presetId: kit.val("sheet-theme-preset"),
            colorId: kit.val("sheet-theme-colors"),
            fontId: kit.val("sheet-theme-fonts"),
            effectId: kit.val("sheet-theme-effects"),
          };
          kit.closeDialog(DIALOG);
          void applyThemeSelection(spec).then(() => focusAnchor?.());
        });
      };
      const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
      if (lazy?.onHydrate) lazy.onHydrate(DIALOG, bindDialog, document);
      else bindDialog();
    }

    const actions = {
      "sheet-theme": () => Promise.resolve(open()),
    };

    const api = { bind: ensureBound, actions, open, applyThemeSelection, importThmxBytes, getEffect, THEMES, COLOR_SCHEMES, FONT_SCHEMES, EFFECT_PRESETS };
    host.__CONSORSOFFICE_SHEET_THEME__ = api;
    return api;
  }

  host.__CONSORSOFFICE_CREATE_SHEET_THEME_UI__ = createSheetThemeUi;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
