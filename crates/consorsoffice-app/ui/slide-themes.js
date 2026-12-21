// 디자인 ▸ 테마 ▸ 테마 갤러리 (PD-467): applies coordinated color scheme, font scheme,
// slide background style, and master title/body defaults across the deck in one undo step.
// Reuses `slide-colors.js` (`SCHEMES`, `slotMap`, `recolorSlide`) and `slide-parity-ui.js`
// (`normalizeFontScheme`, `normalizeMasterDefaults`).

(function (host) {
  "use strict";

  const DIALOG = "slide-theme-dialog";

  const THEMES = Object.freeze([
    {
      id: "office",
      name: "Office",
      colors: ["000000", "FFFFFF", "44546A", "E7E6E6", "4472C4", "ED7D31", "A5A5A5", "FFC000", "5B9BD5", "70AD47", "0563C1", "954F72"],
      fonts: { name: "Office", majorLatin: "Calibri Light", majorEa: "맑은 고딕", minorLatin: "Calibri", minorEa: "맑은 고딕" },
      background: { kind: "solid", color: "FFFFFF" },
      masterDefaults: { titleSizePt: 44, bodySizePt: 28, titleColor: "1F2937", bodyColor: "374151" },
    },
    {
      id: "consorsoffice",
      name: "ConsorsOffice",
      colors: ["000000", "FFFFFF", "1C1F2E", "EEF0F6", "4F5BD5", "7A5AF8", "2E9E6B", "D98E04", "C2410C", "0E7490", "2563EB", "7C3AED"],
      fonts: { name: "ConsorsOffice", majorLatin: "맑은 고딕", majorEa: "맑은 고딕", minorLatin: "맑은 고딕", minorEa: "맑은 고딕" },
      background: { kind: "solid", color: "FFFFFF" },
      masterDefaults: { titleSizePt: 44, bodySizePt: 28, titleColor: "1C1F2E", bodyColor: "334155" },
    },
    {
      id: "facet",
      name: "패싯",
      colors: ["000000", "FFFFFF", "2C3C43", "EBEBEB", "90C226", "54A021", "E6B91E", "E76618", "C42F1A", "918655", "99CA3C", "B9D181"],
      fonts: { name: "본고딕", majorLatin: "Trebuchet MS", majorEa: "Noto Sans KR", minorLatin: "Trebuchet MS", minorEa: "Noto Sans KR" },
      background: { kind: "gradient", from: "FFFFFF", to: "EDF5E1", angleDeg: 135 },
      masterDefaults: { titleSizePt: 42, bodySizePt: 26, titleColor: "2C3C43", bodyColor: "37474F" },
    },
    {
      id: "ion",
      name: "이온",
      colors: ["000000", "FFFFFF", "1B1F3B", "E5E7EB", "B01513", "EA6312", "E6B729", "6AAC90", "54849A", "9E5E9B", "58C1BA", "828282"],
      fonts: { name: "나눔고딕", majorLatin: "Century Gothic", majorEa: "나눔고딕", minorLatin: "Century Gothic", minorEa: "나눔고딕" },
      background: { kind: "gradient", from: "1B1F3B", to: "272C4D", angleDeg: 135 },
      masterDefaults: { titleSizePt: 44, bodySizePt: 26, titleColor: "FFFFFF", bodyColor: "E5E7EB" },
    },
    {
      id: "organic",
      name: "유기적",
      colors: ["000000", "FFFFFF", "212121", "DADADA", "83992A", "3C9770", "44709D", "A23C33", "D97828", "DEB340", "7097D3", "9B8F7C"],
      fonts: { name: "바탕", majorLatin: "Garamond", majorEa: "바탕", minorLatin: "Garamond", minorEa: "바탕" },
      background: { kind: "solid", color: "FAF8F5" },
      masterDefaults: { titleSizePt: 44, bodySizePt: 26, titleColor: "212121", bodyColor: "3D3D3D" },
    },
    {
      id: "retrospect",
      name: "회고",
      colors: ["000000", "FFFFFF", "637052", "CCD1B9", "E48312", "BD582C", "865640", "9B8357", "C2BC80", "94A088", "E48312", "BD582C"],
      fonts: { name: "돋움", majorLatin: "Calibri Light", majorEa: "돋움", minorLatin: "Calibri", minorEa: "돋움" },
      background: { kind: "solid", color: "F6F5EF" },
      masterDefaults: { titleSizePt: 42, bodySizePt: 26, titleColor: "4E5741", bodyColor: "404040" },
    },
    {
      id: "slice",
      name: "슬라이스",
      colors: ["000000", "FFFFFF", "17375E", "DCE6F1", "052F61", "A50E82", "14967C", "6A9E1F", "E87D37", "C62324", "0563C1", "954F72"],
      fonts: { name: "본고딕", majorLatin: "Century Gothic", majorEa: "Noto Sans KR", minorLatin: "Century Gothic", minorEa: "Noto Sans KR" },
      background: { kind: "gradient", from: "F0F6FC", to: "DCE6F1", angleDeg: 90 },
      masterDefaults: { titleSizePt: 42, bodySizePt: 26, titleColor: "052F61", bodyColor: "1F2937" },
    },
    {
      id: "grayscale",
      name: "회색조",
      colors: ["000000", "FFFFFF", "333333", "E6E6E6", "595959", "7F7F7F", "A6A6A6", "BFBFBF", "D9D9D9", "404040", "404040", "7F7F7F"],
      fonts: { name: "고정폭", majorLatin: "Helvetica", majorEa: "맑은 고딕", minorLatin: "Helvetica", minorEa: "맑은 고딕" },
      background: { kind: "solid", color: "F7F7F7" },
      masterDefaults: { titleSizePt: 44, bodySizePt: 28, titleColor: "1F1F1F", bodyColor: "404040" },
    },
  ]);

  function applyThemeToDeck(deck, theme, options = {}) {
    if (!Array.isArray(deck) || deck.length === 0 || !theme) return false;
    const colorMath = host.__CONSORSOFFICE_SLIDE_COLORS_MATH__;
    const parity = host.__CONSORSOFFICE_SLIDE_PARITY__;
    const defaultColors = colorMath?.SCHEMES?.[0]?.colors || THEMES[1].colors;
    const oldColors = deck[0]?.colorScheme?.colors || defaultColors;
    const map = colorMath ? colorMath.slotMap(oldColors, theme.colors) : new Map();
    const applyBg = options.applyBackground !== false;
    const fontScheme = parity?.normalizeFontScheme?.(theme.fonts) || undefined;
    const masterDefaults = parity?.normalizeMasterDefaults?.(theme.masterDefaults) || undefined;
    const storedScheme = { name: theme.name, colors: [...theme.colors] };

    for (const slide of deck) {
      if (colorMath && map.size > 0) colorMath.recolorSlide(slide, map);
      slide.colorScheme = { name: storedScheme.name, colors: [...storedScheme.colors] };
      if (fontScheme) slide.fontScheme = structuredClone(fontScheme);
      else delete slide.fontScheme;
      if (masterDefaults) slide.masterDefaults = { ...masterDefaults };
      else delete slide.masterDefaults;
      if (applyBg && slide.background?.kind !== "picture") {
        slide.background = { ...theme.background };
      }
    }
    return true;
  }

  const MAX_THMX_BYTES = 2 * 1024 * 1024;
  const THMX_HEX_RE = /^[0-9A-F]{6}$/;

  function bytesToBase64(u8) {
    const CHUNK = 8192;
    let bin = "";
    for (let i = 0; i < u8.length; i += CHUNK) {
      bin += String.fromCodePoint(...u8.subarray(i, i + CHUNK));
    }
    return host.btoa(bin);
  }

  function cleanHex6(val) {
    const up = String(val ?? "").trim().replace(/^#/, "").toUpperCase();
    return THMX_HEX_RE.test(up) ? up : null;
  }

  async function parseThmxBytes(bytes, invoke) {
    const u8 = bytes instanceof Uint8Array ? bytes : bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : null;
    if (!u8 || u8.byteLength === 0 || u8.byteLength > MAX_THMX_BYTES) {
      throw new Error("테마 파일 크기가 허용 범위를 벗어났습니다.");
    }
    const call = invoke || host.__CONSORSOFFICE_INVOKE_BACKEND__;
    if (typeof call !== "function") throw new Error("백엔드 변환기를 사용할 수 없습니다.");
    const res = await call("convert_document_format", JSON.stringify({ action: "parse_thmx", sourceBase64: bytesToBase64(u8) }));
    const t = res?.theme;
    if (res?.status !== "ok" || !t || !Array.isArray(t.colors) || t.colors.length !== 12) {
      throw new Error("올바른 .thmx 테마 파일이 아닙니다.");
    }
    const colors = [];
    for (const c of t.colors) {
      const hex = cleanHex6(c);
      if (!hex) throw new Error("테마 색상 형식이 잘못되었습니다.");
      colors.push(hex);
    }
    const name = String(t.name || "테마").trim().slice(0, 128) || "테마";
    const majorFont = String(t.majorFont || "Calibri").trim().slice(0, 128) || "Calibri";
    const minorFont = String(t.minorFont || "Calibri").trim().slice(0, 128) || "Calibri";
    return { name, colors, majorFont, minorFont };
  }

  function renderThemeTiles(document, container, tiles, selectedId, onPick) {
    if (!document || !container) return;
    container.replaceChildren(
      ...tiles.map((tile) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "dialog-btn eo-theme-card";
        btn.dataset.themeId = tile.id;
        btn.setAttribute("aria-pressed", tile.id === selectedId ? "true" : "false");
        const bar = document.createElement("span");
        bar.className = "eo-theme-colors";
        for (const rawHex of (tile.colors || []).slice(4, 8)) {
          const hex = cleanHex6(rawHex) || "4472C4";
          const dot = document.createElement("span");
          dot.className = "eo-theme-dot";
          dot.style.setProperty("--dialog-swatch", "#" + hex);
          bar.appendChild(dot);
        }
        const cap = document.createElement("span");
        cap.className = "eo-theme-caption";
        cap.textContent = tile.name;
        btn.appendChild(bar);
        btn.appendChild(cap);
        btn.addEventListener("click", () => onPick?.(tile));
        return btn;
      }),
    );
  }

  function bindBrowseInput(btnEl, inputEl, onBytes, onError) {
    btnEl?.addEventListener("click", () => inputEl?.click?.());
    inputEl?.addEventListener("change", async () => {
      const file = inputEl.files?.[0];
      inputEl.value = "";
      if (!file) return;
      if (file.size <= 0 || file.size > MAX_THMX_BYTES) {
        onError?.("테마 파일은 2MB 이하만 불러올 수 있습니다.");
        return;
      }
      try {
        await onBytes(new Uint8Array(await file.arrayBuffer()));
      } catch (err) {
        onError?.(err instanceof Error ? err.message : "올바른 .thmx 테마 파일이 아닙니다.");
      }
    });
  }

  host.__CONSORSOFFICE_THMX_UI__ = { MAX_THMX_BYTES, parseThmxBytes, renderThemeTiles, bindBrowseInput };

  function createSlideThemes(deps) {
    const { document, slideDeckState: deck, getActiveSlideIndex, getPanels, pushUndoSnapshot, noteActivity, invokeIpc } = deps;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
    const $ = (id) => document.getElementById(id);
    const say = (msg) => { const fb = $("status-command-feedback"); if (fb) fb.textContent = msg; };

    function themeById(id) {
      return THEMES.find((t) => t.id === id) || THEMES[0];
    }

    function renderTiles(selectedId) {
      renderThemeTiles(document, $("slide-theme-tiles"), THEMES, selectedId, (tile) => {
        kit.setSelect("slide-theme-preset", tile.id);
        renderPreview(tile);
        renderTiles(tile.id);
      });
    }

    function renderPreview(theme) {
      const box = $("slide-theme-preview");
      if (box) {
        const bgHex = theme.background.kind === "gradient" ? theme.background.from : theme.background.color;
        const swatches = [
          ["배경", bgHex],
          ["제목", theme.masterDefaults.titleColor],
          ["강조 1", theme.colors[4]],
          ["강조 2", theme.colors[5]],
          ["강조 3", theme.colors[6]],
          ["강조 4", theme.colors[7]],
        ];
        box.replaceChildren(...swatches.map(([label, hex]) => {
          const chip = document.createElement("span");
          chip.className = "dialog-swatch-chip";
          chip.style.setProperty("--dialog-swatch", "#" + hex);
          chip.title = label + " #" + hex;
          return chip;
        }));
      }
      const meta = $("slide-theme-meta");
      if (meta) {
        const bgLabel = theme.background.kind === "gradient" ? "그라데이션 배경" : "단색 배경";
        meta.textContent = theme.fonts.majorEa + " / " + theme.fonts.minorEa + " · " + bgLabel;
      }
    }

    function open() {
      kit.fillOptions("slide-theme-preset", THEMES.map((t) => [t.id, t.name]));
      const curName = deck[0]?.colorScheme?.name;
      const cur = THEMES.find((t) => t.name === curName) || THEMES.find((t) => t.id === "consorsoffice") || THEMES[0];
      kit.setSelect("slide-theme-preset", cur.id);
      kit.setChecked("slide-theme-apply-bg", true);
      kit.note("slide-theme-status", "");
      renderTiles(cur.id);
      renderPreview(cur);
      kit.openDialog(DIALOG);
      $("btn-slide-theme-ok")?.focus?.();
    }

    function applyThemeWithUndo(theme, options = {}) {
      kit.closeDialog(DIALOG);
      if (!Array.isArray(deck) || deck.length === 0) return false;
      pushUndoSnapshot(false);
      applyThemeToDeck(deck, theme, options);
      getPanels()?.renderSlideDeck?.(getActiveSlideIndex());
      noteActivity?.();
      say("테마 적용: " + theme.name);
      return true;
    }

    function apply() {
      const theme = themeById(kit.val("slide-theme-preset"));
      const applyBackground = kit.checked("slide-theme-apply-bg");
      applyThemeWithUndo(theme, { applyBackground });
    }

    async function importThmxBytes(bytes) {
      const parsed = await parseThmxBytes(bytes, invokeIpc);
      const customTheme = {
        id: "custom-thmx",
        name: parsed.name,
        colors: parsed.colors,
        fonts: {
          name: parsed.name,
          majorLatin: parsed.majorFont,
          majorEa: parsed.majorFont,
          minorLatin: parsed.minorFont,
          minorEa: parsed.minorFont,
        },
        background: { kind: "solid", color: parsed.colors[1] || "FFFFFF" },
        masterDefaults: {
          titleSizePt: 44,
          bodySizePt: 28,
          titleColor: parsed.colors[0] || "000000",
          bodyColor: parsed.colors[2] || "334155",
        },
      };
      return applyThemeWithUndo(customTheme, { applyBackground: kit.checked("slide-theme-apply-bg") });
    }

    function run(act) {
      if (act !== "theme-gallery") return false;
      open();
      return true;
    }

    function bind() {
      const bindDialog = () => {
        $("slide-theme-preset")?.addEventListener("change", () => {
          const theme = themeById(kit.val("slide-theme-preset"));
          renderPreview(theme);
          renderTiles(theme.id);
        });
        $("btn-slide-theme-ok")?.addEventListener("click", apply);
        bindBrowseInput($("btn-slide-theme-browse"), $("slide-theme-file"), importThmxBytes, (msg) => kit.note("slide-theme-status", msg));
        $(DIALOG)?.querySelectorAll?.("[data-dialog-close]").forEach((btn) => btn.addEventListener("click", () => kit.closeDialog(DIALOG)));
      };
      const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
      if (lazy?.onHydrate) lazy.onHydrate(DIALOG, bindDialog, document);
      else bindDialog();
    }

    const uiApi = { bind, run, open, applyThemeWithUndo, importThmxBytes, closeAll: () => kit.closeDialog(DIALOG) };
    host.__CONSORSOFFICE_SLIDE_THEMES_UI__ = uiApi;
    return uiApi;
  }

  host.__CONSORSOFFICE_SLIDE_THEMES__ = { THEMES, applyThemeToDeck };
  host.__CONSORSOFFICE_CREATE_SLIDE_THEMES__ = createSlideThemes;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
