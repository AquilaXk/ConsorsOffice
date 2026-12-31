(function (host) {
  "use strict";

  // Document Design tab (`디자인 ▸ 테마·문서 서식…`, `#doc-design-dialog`, `PD-471`):
  // 테마 (8 built-in themes sharing DrawingML palettes with `slide-themes.js` / `sheet-theme-ui.js`),
  // 스타일 집합, 색, 글꼴, 단락 간격, 효과, and `기본값으로 설정`.

  const STORAGE_KEY = "consorsoffice.doc-default-theme";
  const COLOR_SCHEMES = Object.freeze([
    { id: "office", name: "표준", colors: ["000000", "FFFFFF", "44546A", "E7E6E6", "4472C4", "ED7D31", "A5A5A5", "FFC000", "5B9BD5", "70AD47", "0563C1", "954F72"] },
    { id: "consorsoffice", name: "ConsorsOffice", colors: ["000000", "FFFFFF", "1C1F2E", "EEF0F6", "4F5BD5", "7A5AF8", "2E9E6B", "D98E04", "C2410C", "0E7490", "2563EB", "7C3AED"] },
    { id: "facet", name: "패싯", colors: ["000000", "FFFFFF", "2C3C43", "EBEBEB", "90C226", "54A021", "E6B91E", "E76618", "C42F1A", "918655", "99CA3C", "B9D181"] },
    { id: "ion", name: "이온", colors: ["000000", "FFFFFF", "1B1F3B", "E5E7EB", "B01513", "EA6312", "E6B729", "6AAC90", "54849A", "9E5E9B", "58C1BA", "828282"] },
    { id: "organic", name: "유기적", colors: ["000000", "FFFFFF", "212121", "DADADA", "83992A", "3C9770", "44709D", "A23C33", "D97828", "DEB340", "7097D3", "9B8F7C"] },
    { id: "retrospect", name: "회고", colors: ["000000", "FFFFFF", "637052", "CCD1B9", "E48312", "BD582C", "865640", "9B8357", "C2BC80", "94A088", "E48312", "BD582C"] },
    { id: "slice", name: "슬라이스", colors: ["000000", "FFFFFF", "17375E", "DCE6F1", "052F61", "A50E82", "14967C", "6A9E1F", "E87D37", "C62324", "0563C1", "954F72"] },
    { id: "grayscale", name: "회색조", colors: ["000000", "FFFFFF", "333333", "E6E6E6", "595959", "7F7F7F", "A6A6A6", "BFBFBF", "D9D9D9", "404040", "404040", "7F7F7F"] },
    { id: "classic", name: "클래식", colors: ["000000", "FFFFFF", "1F497D", "EEECE1", "4F81BD", "C0504D", "9BBB59", "8064A2", "4BACC6", "F79646", "0000FF", "800080"] },
    { id: "blue", name: "청람", colors: ["000000", "FFFFFF", "17375E", "DCE6F1", "1F5C99", "2E86C1", "5DADE2", "85C1E9", "1B4F72", "2874A6", "0563C1", "6C3483"] },
    { id: "green", name: "숲", colors: ["000000", "FFFFFF", "1E4D2B", "E8F1E4", "2E7D32", "66A04B", "9CCC65", "C5E1A5", "1B5E20", "558B2F", "0563C1", "6C3483"] },
    { id: "orange", name: "노을", colors: ["000000", "FFFFFF", "5D3A1A", "F8EBDD", "E65100", "F57C00", "FFA726", "FFCC80", "BF360C", "EF6C00", "0563C1", "6C3483"] },
  ]);

  const FONT_SCHEMES = Object.freeze([
    { id: "malgun", name: "맑은 고딕", majorFont: "맑은 고딕", minorFont: "맑은 고딕" },
    { id: "nanum", name: "나눔고딕", majorFont: "나눔고딕", minorFont: "나눔고딕" },
    { id: "noto", name: "본고딕 (Noto Sans KR)", majorFont: "Noto Sans KR", minorFont: "Noto Sans KR" },
    { id: "batang", name: "바탕", majorFont: "바탕", minorFont: "바탕" },
    { id: "dotum", name: "돋움", majorFont: "돋움", minorFont: "돋움" },
    { id: "calibri", name: "Calibri", majorFont: "Calibri", minorFont: "Calibri" },
  ]);

  const STYLE_SETS = Object.freeze([
    { id: "default", name: "기본", h1Pt: 20, h2Pt: 15, h1Bold: true },
    { id: "simple", name: "단순", h1Pt: 18, h2Pt: 14, h1Bold: false },
    { id: "modern", name: "현대적", h1Pt: 22, h2Pt: 16, h1Bold: true },
    { id: "formal", name: "공식", h1Pt: 17, h2Pt: 13, h1Bold: true },
    { id: "shaded", name: "음영", h1Pt: 19, h2Pt: 14, h1Bold: true },
  ]);

  const PARA_SPACINGS = Object.freeze([
    { id: "none", name: "공백 없음", line: "1.0", afterPt: 0 },
    { id: "compact", name: "좁게", line: "1.0", afterPt: 4 },
    { id: "tight", name: "보통(좁음)", line: "1.15", afterPt: 6 },
    { id: "open", name: "열림", line: "1.15", afterPt: 10 },
    { id: "relaxed", name: "넓게", line: "1.5", afterPt: 12 },
    { id: "double", name: "이중", line: "2.0", afterPt: 8 },
  ]);

  const EFFECTS = Object.freeze([
    { id: "office", name: "표준 효과" },
    { id: "subtle", name: "미세한 효과" },
    { id: "moderate", name: "보통 효과" },
    { id: "intense", name: "강한 효과" },
  ]);

  const THEMES = Object.freeze([
    { id: "office", name: "표준", colorId: "office", fontId: "malgun", styleSet: "default", paraSpacing: "open", effect: "office" },
    { id: "consorsoffice", name: "ConsorsOffice", colorId: "consorsoffice", fontId: "malgun", styleSet: "modern", paraSpacing: "open", effect: "office" },
    { id: "facet", name: "패싯", colorId: "facet", fontId: "noto", styleSet: "modern", paraSpacing: "tight", effect: "moderate" },
    { id: "ion", name: "이온", colorId: "ion", fontId: "nanum", styleSet: "shaded", paraSpacing: "compact", effect: "intense" },
    { id: "organic", name: "유기적", colorId: "organic", fontId: "batang", styleSet: "formal", paraSpacing: "relaxed", effect: "subtle" },
    { id: "retrospect", name: "회고", colorId: "retrospect", fontId: "dotum", styleSet: "simple", paraSpacing: "tight", effect: "moderate" },
    { id: "slice", name: "슬라이스", colorId: "slice", fontId: "noto", styleSet: "shaded", paraSpacing: "open", effect: "intense" },
    { id: "grayscale", name: "회색조", colorId: "grayscale", fontId: "calibri", styleSet: "simple", paraSpacing: "none", effect: "subtle" },
    { id: "classic", name: "클래식", colorId: "classic", fontId: "malgun", styleSet: "default", paraSpacing: "open", effect: "office" },
    { id: "blue", name: "청람", colorId: "blue", fontId: "noto", styleSet: "modern", paraSpacing: "tight", effect: "subtle" },
    { id: "green", name: "숲", colorId: "green", fontId: "batang", styleSet: "formal", paraSpacing: "relaxed", effect: "subtle" },
    { id: "orange", name: "노을", colorId: "orange", fontId: "dotum", styleSet: "shaded", paraSpacing: "open", effect: "moderate" },
  ]);

  const metaApi = () => host.__CONSORSOFFICE_SAVE_DOC_META__;
  const byIdIn = (list, id) => list.find((item) => item.id === id) || list[0];
  const checkedTheme = (raw) => {
    const read = metaApi()?.readWordMeta;
    if (typeof read !== "function" || !raw || typeof raw !== "object") return null;
    try {
      return read(JSON.stringify({ docTheme: raw })).docTheme || null;
    } catch {
      return null;
    }
  };

  const feedback = (document, text) => {
    const el = document?.getElementById?.("status-command-feedback");
    if (el) el.textContent = text;
  };

  function applyThemeVisualToEditor(editor, docTheme) {
    const theme = checkedTheme(docTheme);
    if (!editor || !theme) return false;
    const spacing = byIdIn(PARA_SPACINGS, theme.paraSpacing || "open");
    const styleSet = byIdIn(STYLE_SETS, theme.styleSet || "default");
    const accent1 = "#" + (theme.colors?.[4] || "4472C4");
    const accent2 = "#" + (theme.colors?.[5] || "ED7D31");
    editor.dataset.eoThemeName = theme.name;
    editor.dataset.eoThemeEffect = theme.effect || "office";
    editor.style.fontFamily = theme.minorFont;
    for (const h of editor.querySelectorAll("h1, h2, h3, h4, h5, h6")) {
      h.style.fontFamily = theme.majorFont;
      h.style.color = h.tagName === "H1" ? accent1 : accent2;
      if (h.tagName === "H1") h.style.fontSize = styleSet.h1Pt + "pt";
      if (h.tagName === "H2") h.style.fontSize = styleSet.h2Pt + "pt";
      h.style.fontWeight = styleSet.h1Bold ? "700" : "400";
    }
    const helper = host.__CONSORSOFFICE_DOC_TABLE_RUNS__;
    const lsApi = host.__CONSORSOFFICE_DOC_LINE_SPACING__;
    lsApi?.syncMetricVar?.(editor);
    for (const p of editor.querySelectorAll(":scope > p")) {
      p.style.lineHeight = lsApi?.multipleCss ? lsApi.multipleCss(spacing.line) : spacing.line;
      if (helper?.writeSpacingPt) helper.writeSpacingPt(p, "after", spacing.afterPt);
      else p.style.marginBottom = spacing.afterPt + "pt";
    }
    return true;
  }

  function applyTheme(env, docTheme, statusMsg) {
    const editor = env.editor;
    const theme = checkedTheme(docTheme);
    if (!editor || !theme) return false;
    const M = metaApi();
    env.runs.withUndo(() => {
      const cur = M.readWordMeta(editor.dataset.eoWordMeta);
      cur.docTheme = theme;
      const packed = M.packWordMeta(cur);
      if (packed) editor.dataset.eoWordMeta = packed;
      applyThemeVisualToEditor(editor, theme);
      return { changed: true };
    });
    feedback(env.document, statusMsg || "테마 적용: " + theme.name);
    return true;
  }

  let sessionDefaultTheme = null;

  function loadDefaultTheme() {
    try {
      const storage = host.localStorage;
      const stored = storage?.getItem(STORAGE_KEY);
      const raw = JSON.parse(stored ?? "null");
      const theme = checkedTheme(raw);
      if (theme) return theme;
    } catch {
      // Blocked storage falls back to session memory.
    }
    return sessionDefaultTheme && checkedTheme(sessionDefaultTheme) ? sessionDefaultTheme : null;
  }

  function saveDefaultTheme(docTheme) {
    const theme = checkedTheme(docTheme);
    if (!theme) return false;
    sessionDefaultTheme = theme;
    try {
      host.localStorage?.setItem(STORAGE_KEY, JSON.stringify(theme));
      return true;
    } catch {
      return false;
    }
  }

  const toOptionPairs = (items) => items.map((item) => [item.id, item.name]);

  let latestEnv = null;
  let latestKit = null;

  function renderDocPreview(document, colors) {
    const box = document?.getElementById?.("doc-design-preview");
    if (!box) return;
    box.replaceChildren(
      ...[4, 5, 6, 7, 8, 9].map((idx, n) => {
        const hex = String(colors?.[idx] || "4472C4").replace(/^#/, "");
        const chip = document.createElement("span");
        chip.className = "dialog-swatch-chip";
        chip.style.setProperty("--dialog-swatch", "#" + hex);
        chip.title = "강조 " + (n + 1) + " #" + hex.toUpperCase();
        return chip;
      }),
    );
  }

  function install(env0) {
    const document = env0.document;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
    latestEnv = env0;
    latestKit = kit;
    let env = env0;
    let activeCustomTheme = null;

    kit.fillOptions("doc-design-style-set", toOptionPairs(STYLE_SETS));
    kit.fillOptions("doc-design-spacing", toOptionPairs(PARA_SPACINGS));
    kit.fillOptions("doc-design-effect", toOptionPairs(EFFECTS));

    const activeColorList = () =>
      activeCustomTheme && Array.isArray(activeCustomTheme.colors)
        ? [{ id: "custom", name: (activeCustomTheme.name || "현재 문서") + " 색", colors: activeCustomTheme.colors }, ...COLOR_SCHEMES]
        : COLOR_SCHEMES;
    const activeFontList = () =>
      activeCustomTheme && (activeCustomTheme.majorFont || activeCustomTheme.minorFont)
        ? [{ id: "custom", name: `${activeCustomTheme.minorFont || activeCustomTheme.majorFont} / ${activeCustomTheme.majorFont || activeCustomTheme.minorFont}`, majorFont: activeCustomTheme.majorFont, minorFont: activeCustomTheme.minorFont }, ...FONT_SCHEMES]
        : FONT_SCHEMES;
    const activeThemeList = () =>
      activeCustomTheme ? [activeCustomTheme, ...THEMES] : THEMES;

    const refreshSelectOptions = () => {
      kit.fillOptions("doc-design-theme", toOptionPairs(activeThemeList()));
      kit.fillOptions("doc-design-colors", toOptionPairs(activeColorList()));
      kit.fillOptions("doc-design-fonts", toOptionPairs(activeFontList()));
    };
    refreshSelectOptions();

    const buildFromForm = () => {
      const themes = activeThemeList();
      const colors = activeColorList();
      const fonts = activeFontList();
      const theme = byIdIn(themes, kit.val("doc-design-theme"));
      const color = byIdIn(colors, kit.val("doc-design-colors"));
      const font = byIdIn(fonts, kit.val("doc-design-fonts"));
      return {
        name: theme.name,
        colors: color.colors.slice(),
        majorFont: font.majorFont,
        minorFont: font.minorFont,
        styleSet: kit.val("doc-design-style-set") || "default",
        paraSpacing: kit.val("doc-design-spacing") || "open",
        effect: kit.val("doc-design-effect") || "office",
      };
    };

    const previewPaint = (colors) => ({ previewBg: "#" + (colors?.[1] || "FFFFFF"), previewInk: "#" + (colors?.[0] || "000000") });

    const tileList = () => {
      const colors = activeColorList();
      return activeThemeList().map((t) => {
        const list = byIdIn(colors, t.colorId).colors;
        return { id: t.id, name: t.name, colors: list, ...previewPaint(list) };
      });
    };

    const renderTiles = (selectedId) => {
      host.__CONSORSOFFICE_THMX_UI__?.renderThemeTiles(document, document.getElementById("doc-design-tiles"), tileList(), selectedId, (tile) => {
        kit.setSelect("doc-design-theme", tile.id);
        const preset = byIdIn(activeThemeList(), tile.id);
        kit.setSelect("doc-design-colors", preset.colorId);
        kit.setSelect("doc-design-fonts", preset.fontId);
        kit.setSelect("doc-design-style-set", preset.styleSet);
        kit.setSelect("doc-design-spacing", preset.paraSpacing);
        kit.setSelect("doc-design-effect", preset.effect);
        renderDocPreview(document, byIdIn(activeColorList(), preset.colorId).colors);
        renderTiles(preset.id);
      });
    };

    document.getElementById("doc-design-theme")?.addEventListener("change", () => {
      const preset = byIdIn(activeThemeList(), kit.val("doc-design-theme"));
      kit.setSelect("doc-design-colors", preset.colorId);
      kit.setSelect("doc-design-fonts", preset.fontId);
      kit.setSelect("doc-design-style-set", preset.styleSet);
      kit.setSelect("doc-design-spacing", preset.paraSpacing);
      kit.setSelect("doc-design-effect", preset.effect);
      renderDocPreview(document, byIdIn(activeColorList(), preset.colorId).colors);
      renderTiles(preset.id);
    });

    document.getElementById("doc-design-colors")?.addEventListener("change", () => {
      renderDocPreview(document, byIdIn(activeColorList(), kit.val("doc-design-colors")).colors);
    });

    host.__CONSORSOFFICE_THMX_UI__?.bindBrowseInput(
      document.getElementById("btn-doc-design-browse"),
      document.getElementById("doc-design-file"),
      importThmxBytes,
      (msg) => kit.note("doc-design-status", msg),
    );

    document.getElementById("btn-doc-design-default")?.addEventListener("click", () => {
      const built = buildFromForm();
      if (!saveDefaultTheme(built)) return;
      kit.note("doc-design-status", "기본값으로 설정 완료: " + built.name);
    });

    document.getElementById("btn-doc-design-ok")?.addEventListener("click", () => {
      const built = buildFromForm();
      if (!applyTheme(env, built, "디자인 적용: " + built.name)) return;
      kit.closeDialog("doc-design-dialog");
    });

    const prepareCurrent = (editor) => {
      const stored = metaApi()?.readWordMeta?.(editor?.dataset?.eoWordMeta)?.docTheme || loadDefaultTheme();
      const builtinTheme = stored ? THEMES.find((t) => t.name === stored.name) : null;
      const builtinColor = stored ? COLOR_SCHEMES.find((c) => c.colors.every((h, idx) => h === stored.colors?.[idx]?.toUpperCase())) : null;
      const builtinFont = stored ? FONT_SCHEMES.find((f) => f.minorFont === stored.minorFont && f.majorFont === stored.majorFont) : null;
      const isCustom = Boolean(stored && Array.isArray(stored.colors) && stored.colors.length === 12 && (!builtinTheme || !builtinColor || !builtinFont));
      activeCustomTheme = isCustom
        ? {
            id: "custom",
            name: stored.name || "사용자 지정 테마",
            colors: stored.colors.map((h) => String(h).toUpperCase()),
            majorFont: stored.majorFont || "맑은 고딕",
            minorFont: stored.minorFont || stored.majorFont || "맑은 고딕",
            colorId: builtinColor ? builtinColor.id : "custom",
            fontId: builtinFont ? builtinFont.id : "custom",
            styleSet: stored.styleSet || "default",
            paraSpacing: stored.paraSpacing || "open",
            effect: stored.effect || "office",
          }
        : null;
      refreshSelectOptions();
      const matchedTheme = activeCustomTheme || builtinTheme || THEMES[0];
      const matchedColor = builtinColor || (activeCustomTheme ? { id: "custom", colors: activeCustomTheme.colors } : byIdIn(COLOR_SCHEMES, matchedTheme.colorId));
      const matchedFont = builtinFont || (activeCustomTheme ? { id: "custom" } : byIdIn(FONT_SCHEMES, matchedTheme.fontId));
      return { stored, matchedTheme, matchedColor, matchedFont };
    };

    function openDesignDialog(e) {
      env = e;
      latestEnv = e;
      host.__CONSORSOFFICE_THMX_UI__?.closeThemePopup?.(false);
      const { stored, matchedTheme, matchedColor, matchedFont } = prepareCurrent(e.editor);
      kit.setSelect("doc-design-theme", matchedTheme.id);
      kit.setSelect("doc-design-colors", matchedColor.id);
      kit.setSelect("doc-design-fonts", matchedFont.id);
      kit.setSelect("doc-design-style-set", stored?.styleSet || matchedTheme.styleSet);
      kit.setSelect("doc-design-spacing", stored?.paraSpacing || matchedTheme.paraSpacing);
      kit.setSelect("doc-design-effect", stored?.effect || matchedTheme.effect);
      kit.note("doc-design-status", "");
      renderTiles(matchedTheme.id);
      renderDocPreview(document, stored?.colors || matchedColor.colors);
      kit.openDialog("doc-design-dialog");
    }

    function openTheme(e) {
      env = e;
      latestEnv = e;
      const { matchedTheme } = prepareCurrent(e.editor);
      host.__CONSORSOFFICE_THMX_UI__?.openThemePopup?.({
        document,
        module: "DOC",
        title: matchedTheme.name || "문서 테마",
        tiles: tileList(),
        selectedId: matchedTheme.id,
        onPick: (tile) => {
          const preset = byIdIn(activeThemeList(), tile.id);
          const color = byIdIn(activeColorList(), preset.colorId);
          const font = byIdIn(activeFontList(), preset.fontId);
          const docTheme = {
            name: preset.name,
            colors: color.colors.slice(),
            majorFont: font.majorFont,
            minorFont: font.minorFont,
            styleSet: preset.styleSet || "default",
            paraSpacing: preset.paraSpacing || "open",
            effect: preset.effect || "office",
          };
          applyTheme(env, docTheme, "테마 적용: " + docTheme.name);
        },
        onOptions: () => openDesignDialog(env),
      });
    }

    return { openDesignDialog, openTheme };
  }

  async function importThmxBytes(bytes) {
    const thmx = host.__CONSORSOFFICE_THMX_UI__;
    if (!thmx) throw new Error("테마 불러오기 모듈이 준비되지 않았습니다.");
    const parsed = await thmx.parseThmxBytes(bytes, latestEnv?.invokeIpc);
    const doc = latestEnv?.document || host.document;
    const editor = latestEnv?.editor || doc?.getElementById?.("doc-editor");
    const env = latestEnv || { document: doc, editor, runs: host.__CONSORSOFFICE_DOC_RUNS__ };
    const choiceOr = (list, value, fallback) => (list.some((item) => item.id === value) ? value : fallback);
    const docTheme = {
      name: parsed.name,
      colors: parsed.colors.map((h) => h.toUpperCase()),
      majorFont: parsed.majorFont,
      minorFont: parsed.minorFont,
      styleSet: choiceOr(STYLE_SETS, latestKit?.val?.("doc-design-style-set"), "default"),
      paraSpacing: choiceOr(PARA_SPACINGS, latestKit?.val?.("doc-design-spacing"), "open"),
      effect: choiceOr(EFFECTS, latestKit?.val?.("doc-design-effect"), "office"),
    };
    const ok = applyTheme(env, docTheme, "테마 적용: " + docTheme.name);
    latestKit?.closeDialog?.("doc-design-dialog");
    thmx.closeThemePopup?.(false);
    return ok;
  }

  let controller = null;
  function ensureController(env) {
    controller ??= install(env || latestEnv);
    return controller;
  }
  host.__CONSORSOFFICE_DOC_WORD_COMMANDS__?.register("doc-design", (env) => {
    ensureController(env).openTheme(env);
  });

  function themeFromPreset(preset) {
    const color = byIdIn(COLOR_SCHEMES, preset.colorId);
    const font = byIdIn(FONT_SCHEMES, preset.fontId);
    return {
      name: preset.name,
      colors: color.colors.slice(),
      majorFont: font.majorFont,
      minorFont: font.minorFont,
      styleSet: preset.styleSet || "default",
      paraSpacing: preset.paraSpacing || "open",
      effect: preset.effect || "office",
    };
  }

  // Hovering a 문서 서식 tile previews its look without touching undo or document metadata.
  // The first hover snapshots the editor styles it may change; leaving restores that snapshot exactly.
  let previewSnapshot = null;

  function captureThemeVisual(editor) {
    const nodes = [editor, ...editor.querySelectorAll("h1, h2, h3, h4, h5, h6, :scope > p")];
    return {
      editor,
      nodes: nodes.map((node) => [node, node.style.cssText]),
      themeName: editor.dataset.eoThemeName,
      themeEffect: editor.dataset.eoThemeEffect,
    };
  }

  function previewPreset(id) {
    const preset = THEMES.find((theme) => theme.id === id);
    const doc = host.document;
    const editor = latestEnv?.editor || doc?.getElementById?.("doc-editor");
    if (!preset || !editor) return false;
    if (!previewSnapshot) previewSnapshot = captureThemeVisual(editor);
    applyThemeVisualToEditor(editor, themeFromPreset(preset));
    return true;
  }

  function endPreview() {
    const snapshot = previewSnapshot;
    previewSnapshot = null;
    if (!snapshot) return false;
    for (const [node, cssText] of snapshot.nodes) node.style.cssText = cssText;
    const { editor } = snapshot;
    if (snapshot.themeName === undefined) delete editor.dataset.eoThemeName;
    else editor.dataset.eoThemeName = snapshot.themeName;
    if (snapshot.themeEffect === undefined) delete editor.dataset.eoThemeEffect;
    else editor.dataset.eoThemeEffect = snapshot.themeEffect;
    return true;
  }

  // Applies one of the 12 document-format presets (the 리본 문서 서식 gallery): colors, fonts, style set, paragraph spacing and
  // effect in one undo step, through the same applyTheme the dialog uses.
  function applyPreset(id, env0) {
    const preset = THEMES.find((theme) => theme.id === id);
    if (!preset) return false;
    const doc = host.document;
    const editor = env0?.editor || latestEnv?.editor || doc?.getElementById?.("doc-editor");
    const env = env0 || latestEnv || { document: doc, editor, runs: host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__ };
    if (!env?.editor) return false;
    endPreview();
    return applyTheme(env, themeFromPreset(preset), "문서 서식 적용: " + preset.name);
  }

  function currentThemeOf(editor) {
    const stored = metaApi()?.readWordMeta?.(editor?.dataset?.eoWordMeta)?.docTheme || loadDefaultTheme();
    if (stored) return { ...stored, colors: stored.colors.slice() };
    const first = THEMES[0];
    return {
      name: first.name,
      colors: byIdIn(COLOR_SCHEMES, first.colorId).colors.slice(),
      majorFont: byIdIn(FONT_SCHEMES, first.fontId).majorFont,
      minorFont: byIdIn(FONT_SCHEMES, first.fontId).minorFont,
      styleSet: first.styleSet,
      paraSpacing: first.paraSpacing,
      effect: first.effect,
    };
  }

  function applyPartial(kind, id, env0) {
    endPreview();
    const doc = host.document;
    const editor = env0?.editor || latestEnv?.editor || doc?.getElementById?.("doc-editor");
    const env = env0 || latestEnv || { document: doc, editor, runs: host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__ };
    if (!env?.editor) return false;
    const next = currentThemeOf(env.editor);
    let label = "";
    if (kind === "colors") {
      const c = COLOR_SCHEMES.find((item) => item.id === id);
      if (!c) return false;
      next.colors = c.colors.slice();
      label = "색 적용: " + c.name;
    } else if (kind === "fonts") {
      const f = FONT_SCHEMES.find((item) => item.id === id);
      if (!f) return false;
      next.majorFont = f.majorFont;
      next.minorFont = f.minorFont;
      label = "글꼴 적용: " + f.name;
    } else if (kind === "spacing") {
      const sp = PARA_SPACINGS.find((item) => item.id === id);
      if (!sp) return false;
      next.paraSpacing = sp.id;
      label = "단락 간격 적용: " + sp.name;
    } else if (kind === "effect") {
      const ef = EFFECTS.find((item) => item.id === id);
      if (!ef) return false;
      next.effect = ef.id;
      label = "효과 적용: " + ef.name;
    } else {
      return false;
    }
    return applyTheme(env, next, label);
  }

  function saveCurrentAsDefault(env0) {
    const doc = host.document;
    const editor = env0?.editor || latestEnv?.editor || doc?.getElementById?.("doc-editor");
    const theme = currentThemeOf(editor);
    if (!saveDefaultTheme(theme)) return false;
    feedback(doc, "기본값으로 설정 완료: " + theme.name);
    return true;
  }

  function openDesignDialogFor(env0) {
    endPreview();
    const doc = host.document;
    const env = env0 || latestEnv || { document: doc, editor: doc?.getElementById?.("doc-editor"), runs: host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__ };
    if (!env?.editor) return false;
    ensureController(env).openDesignDialog(env);
    return true;
  }

  host.__CONSORSOFFICE_DOC_DESIGN__ = {
    THEMES,
    COLOR_SCHEMES,
    FONT_SCHEMES,
    STYLE_SETS,
    PARA_SPACINGS,
    EFFECTS,
    applyThemeVisualToEditor,
    previewPreset,
    endPreview,
    applyPreset,
    applyPartial,
    saveCurrentAsDefault,
    loadDefaultTheme,
    importThmxBytes,
    openDesignDialog: openDesignDialogFor,
    openOptions: () => openDesignDialogFor(latestEnv),
    openTheme: (env) => { endPreview(); return ensureController(env).openTheme(env || latestEnv); },
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
