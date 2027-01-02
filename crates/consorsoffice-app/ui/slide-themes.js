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
      name: "표준",
      colors: ["000000", "FFFFFF", "44546A", "E7E6E6", "4472C4", "ED7D31", "A5A5A5", "FFC000", "5B9BD5", "70AD47", "0563C1", "954F72"],
      fonts: { name: "표준", majorLatin: "Calibri Light", majorEa: "맑은 고딕", minorLatin: "Calibri", minorEa: "맑은 고딕" },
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
    {
      id: "classic",
      name: "클래식",
      colors: ["000000", "FFFFFF", "1F497D", "EEECE1", "4F81BD", "C0504D", "9BBB59", "8064A2", "4BACC6", "F79646", "0000FF", "800080"],
      fonts: { name: "클래식", majorLatin: "Calibri Light", majorEa: "맑은 고딕", minorLatin: "Calibri", minorEa: "맑은 고딕" },
      background: { kind: "solid", color: "F7F9FC" },
      masterDefaults: { titleSizePt: 44, bodySizePt: 28, titleColor: "1F497D", bodyColor: "334155" },
    },
    {
      id: "blue",
      name: "청람",
      colors: ["000000", "FFFFFF", "17375E", "DCE6F1", "1F5C99", "2E86C1", "5DADE2", "85C1E9", "1B4F72", "2874A6", "0563C1", "6C3483"],
      fonts: { name: "청람", majorLatin: "Trebuchet MS", majorEa: "Noto Sans KR", minorLatin: "Trebuchet MS", minorEa: "Noto Sans KR" },
      background: { kind: "gradient", from: "FFFFFF", to: "DCE6F1", angleDeg: 135 },
      masterDefaults: { titleSizePt: 42, bodySizePt: 26, titleColor: "17375E", bodyColor: "334155" },
    },
    {
      id: "green",
      name: "숲",
      colors: ["000000", "FFFFFF", "1E4D2B", "E8F1E4", "2E7D32", "66A04B", "9CCC65", "C5E1A5", "1B5E20", "558B2F", "0563C1", "6C3483"],
      fonts: { name: "숲", majorLatin: "Garamond", majorEa: "바탕", minorLatin: "Garamond", minorEa: "바탕" },
      background: { kind: "solid", color: "F4F9F2" },
      masterDefaults: { titleSizePt: 44, bodySizePt: 26, titleColor: "1E4D2B", bodyColor: "374151" },
    },
    {
      id: "orange",
      name: "노을",
      colors: ["000000", "FFFFFF", "5D3A1A", "F8EBDD", "E65100", "F57C00", "FFA726", "FFCC80", "BF360C", "EF6C00", "0563C1", "6C3483"],
      fonts: { name: "노을", majorLatin: "맑은 고딕", majorEa: "맑은 고딕", minorLatin: "맑은 고딕", minorEa: "맑은 고딕" },
      background: { kind: "gradient", from: "FFFAF5", to: "F8EBDD", angleDeg: 135 },
      masterDefaults: { titleSizePt: 44, bodySizePt: 26, titleColor: "5D3A1A", bodyColor: "5B4636" },
    },
  ]);

  const MAX_THMX_BYTES = 2 * 1024 * 1024;
  const THMX_HEX_RE = /^[0-9A-F]{6}$/;
  const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/g;

  function cleanThemeLabel(raw, max) {
    return typeof raw === "string" ? raw.replace(CONTROL_RE, "").trim().slice(0, max) : "";
  }

  function normalizeThemeForApply(theme, applyBg) {
    if (!theme || typeof theme !== "object" || Array.isArray(theme)) return null;
    if (!Array.isArray(theme.colors) || theme.colors.length !== 12) return null;
    const colors = [];
    for (const c of theme.colors) {
      if (typeof c !== "string") return null;
      const hex = cleanHex6(c);
      if (!hex) return null;
      colors.push(hex);
    }
    let background = null;
    if (applyBg && theme.background !== undefined) {
      const bg = theme.background;
      if (!bg || typeof bg !== "object" || Array.isArray(bg)) return null;
      if (bg.kind === "solid") {
        const color = cleanHex6(bg.color);
        if (!color) return null;
        background = { kind: "solid", color };
      } else if (bg.kind === "gradient") {
        const from = cleanHex6(bg.from);
        const to = cleanHex6(bg.to);
        const angle = bg.angleDeg === undefined ? 0 : bg.angleDeg;
        if (!from || !to || typeof angle !== "number" || !Number.isFinite(angle)) return null;
        background = { kind: "gradient", from, to, angleDeg: ((Math.round(angle) % 360) + 360) % 360 };
      } else {
        return null;
      }
    }
    return { name: cleanThemeLabel(theme.name, 64) || "사용자 지정", colors, background, fonts: theme.fonts, masterDefaults: theme.masterDefaults };
  }

  function applyThemeToDeck(deck, theme, options = {}) {
    if (!Array.isArray(deck) || deck.length === 0) return false;
    const opts = options && typeof options === "object" ? options : {};
    const applyBg = opts.applyBackground !== false;
    const normalized = normalizeThemeForApply(theme, applyBg);
    if (!normalized) return false;
    const colorMath = host.__CONSORSOFFICE_SLIDE_COLORS_MATH__;
    const parity = host.__CONSORSOFFICE_SLIDE_PARITY__;
    const defaultColors = colorMath?.SCHEMES?.[0]?.colors || THEMES[1].colors;
    const rawOld = deck[0]?.colorScheme?.colors;
    const oldColors = Array.isArray(rawOld) && rawOld.length === 12 && rawOld.every((c) => typeof c === "string" && cleanHex6(c))
      ? rawOld.map((c) => cleanHex6(c))
      : defaultColors;
    const map = colorMath ? colorMath.slotMap(oldColors, normalized.colors) : new Map();
    const fontScheme = parity?.normalizeFontScheme?.(normalized.fonts) || undefined;
    const masterDefaults = parity?.normalizeMasterDefaults?.(normalized.masterDefaults) || undefined;
    const storedScheme = { name: normalized.name, colors: [...normalized.colors] };

    for (const slide of deck) {
      if (!slide || typeof slide !== "object" || Array.isArray(slide)) continue;
      if (colorMath && map.size > 0) colorMath.recolorSlide(slide, map);
      slide.colorScheme = { name: storedScheme.name, colors: [...storedScheme.colors] };
      if (fontScheme) slide.fontScheme = structuredClone(fontScheme);
      else delete slide.fontScheme;
      if (masterDefaults) slide.masterDefaults = { ...masterDefaults };
      else delete slide.masterDefaults;
      if (applyBg && normalized.background && slide.background?.kind !== "picture") {
        slide.background = { ...normalized.background };
      }
    }
    return true;
  }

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
    if (typeof call !== "function") throw new Error("테마 변환 기능을 사용할 수 없습니다.");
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
    const name = cleanThemeLabel(t.name, 128) || "테마";
    const majorFont = cleanThemeLabel(t.majorFont, 128) || "Calibri";
    const minorFont = cleanThemeLabel(t.minorFont, 128) || "Calibri";
    return { name, colors, majorFont, minorFont };
  }

  // Reference theme gallery measurements (see the .scratch measurement report): 6 columns × 2 rows, 66px cells,
  // 50px preview frame with a 38px card and 6 accent squares, 396×152 popup (20px header), 398×67 ribbon strip.
  const THEME_LAYOUT = Object.freeze({
    columns: 6, rows: 2, cell: 66, preview: 50, card: 38,
    gridWidth: 396, gridHeight: 132, popupWidth: 396, popupHeight: 152,
    popupHeader: 20, titleHeight: 17, stripWidth: 398, stripHeight: 67, stripControlWidth: 23,
    swatch: 3, swatchWidth: 4, swatchGap: 1,
  });

  function previewBackground(tile) {
    if (tile.previewBg) return tile.previewBg;
    const bg = tile.background;
    if (bg?.kind === "gradient") {
      return "linear-gradient(135deg, #" + (cleanHex6(bg.from) || "FFFFFF") + ", #" + (cleanHex6(bg.to) || "FFFFFF") + ")";
    }
    if (bg?.color) return "#" + (cleanHex6(bg.color) || "FFFFFF");
    const colors = Array.isArray(tile.colors) ? tile.colors : [];
    if (colors.length >= 4 && cleanHex6(colors[1])) return "#" + cleanHex6(colors[1]);
    return "var(--ui-surface)";
  }

  function previewInk(tile) {
    if (tile.previewInk) return tile.previewInk;
    const titleColor = tile.masterDefaults?.titleColor || tile.titleColor;
    if (titleColor && cleanHex6(titleColor)) return "#" + cleanHex6(titleColor);
    const colors = Array.isArray(tile.colors) ? tile.colors : [];
    if (cleanHex6(colors[2])) return "#" + cleanHex6(colors[2]);
    if (cleanHex6(colors[0])) return "#" + cleanHex6(colors[0]);
    return "var(--ui-text)";
  }

  function renderThemeTiles(document, container, tiles, selectedId, onPick, options = {}) {
    if (!document || !container) return [];
    const buttons = tiles.map((tile) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "eo-theme-tile" + (options.tileClass ? " " + options.tileClass : "");
      btn.dataset.themeId = tile.id;
      btn.dataset.themeName = tile.name || "";
      btn.title = tile.name || "";
      btn.setAttribute("aria-label", tile.name || tile.id || "테마");
      btn.setAttribute("aria-pressed", tile.id === selectedId ? "true" : "false");
      const preview = document.createElement("span");
      preview.className = "eo-theme-preview";
      preview.setAttribute("aria-hidden", "true");
      const card = document.createElement("span");
      card.className = "eo-theme-card";
      card.style.setProperty("--theme-preview-bg", previewBackground(tile));
      card.style.setProperty("--theme-preview-ink", previewInk(tile));
      const sample = document.createElement("span");
      sample.className = "eo-theme-sample";
      sample.textContent = "가가";
      const bar = document.createElement("span");
      bar.className = "eo-theme-colors";
      const accents = (tile.colors || []).slice(4, 10);
      for (const rawHex of accents.length ? accents : ["4472C4", "ED7D31", "A5A5A5", "FFC000", "5B9BD5", "70AD47"]) {
        const hex = cleanHex6(rawHex) || "4472C4";
        const dot = document.createElement("span");
        dot.className = "eo-theme-dot";
        dot.style.setProperty("--dialog-swatch", "#" + hex);
        bar.appendChild(dot);
      }
      card.appendChild(sample);
      card.appendChild(bar);
      preview.appendChild(card);
      btn.appendChild(preview);
      btn.addEventListener("click", () => onPick?.(tile));
      if (typeof options.onPreview === "function") {
        btn.addEventListener("mouseenter", () => options.onPreview(tile));
        btn.addEventListener("focusin", () => options.onPreview(tile));
        btn.addEventListener("mouseleave", () => options.onPreview(null, tile));
        btn.addEventListener("focusout", () => options.onPreview(null, tile));
      }
      return btn;
    });
    container.replaceChildren(...buttons);
    return buttons;
  }

  let activePopup = null;
  const trackedDocuments = new WeakSet();
  const documentAnchors = new WeakMap();

  function trackClickAnchors(document) {
    if (!document || trackedDocuments.has(document)) return;
    trackedDocuments.add(document);
    documentAnchors.set(document, null);
    document.addEventListener("click", (ev) => {
      const target = ev.target?.closest?.(".md-item, button, [role='menuitem']") || ev.target;
      if (target && typeof target.getBoundingClientRect === "function" && !document.getElementById("eo-theme-popup")?.contains(target)) {
        const rect = target.getBoundingClientRect();
        if (rect.width > 0 || rect.height > 0) {
          documentAnchors.set(document, { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height });
          return;
        }
      }
      if (Number.isFinite(ev.clientX) && Number.isFinite(ev.clientY) && (ev.clientX || ev.clientY)) {
        documentAnchors.set(document, { left: ev.clientX, right: ev.clientX + 1, top: ev.clientY, bottom: ev.clientY + 1, width: 1, height: 1 });
      }
    }, true);
  }

  function defaultPopupAnchor(document) {
    const remembered = documentAnchors.get(document);
    if (remembered) return remembered;
    const body = document.getElementById("eo-ribbon-tab-body");
    const rect = body?.getBoundingClientRect?.();
    if (rect && rect.width > 0) return { left: Math.max(0, rect.left + rect.width / 2 - THEME_LAYOUT.popupWidth / 2), bottom: rect.bottom };
    const width = host.innerWidth || 1280;
    return { left: Math.max(0, (width - THEME_LAYOUT.popupWidth) / 2), bottom: 150 };
  }

  function ensureThemePopup(document) {
    let popup = document.getElementById("eo-theme-popup");
    if (!popup) {
      popup = document.createElement("div");
      popup.id = "eo-theme-popup";
      popup.className = "eo-theme-popup";
      popup.hidden = true;
      popup.setAttribute("role", "dialog");
      popup.setAttribute("aria-modal", "false");
      popup.setAttribute("aria-labelledby", "eo-theme-popup-title");
      const header = document.createElement("div");
      header.className = "eo-theme-popup-header";
      const title = document.createElement("span");
      title.id = "eo-theme-popup-title";
      title.className = "eo-theme-popup-title";
      const optionsBtn = document.createElement("button");
      optionsBtn.type = "button";
      optionsBtn.id = "btn-eo-theme-popup-options";
      optionsBtn.className = "eo-theme-popup-options";
      optionsBtn.setAttribute("aria-label", "테마 세부 설정");
      optionsBtn.title = "테마 세부 설정";
      optionsBtn.dataset.icon = "settings";
      header.appendChild(title);
      header.appendChild(optionsBtn);
      const grid = document.createElement("div");
      grid.id = "eo-theme-popup-grid";
      grid.className = "eo-theme-popup-grid";
      grid.setAttribute("role", "group");
      grid.setAttribute("aria-label", "테마");
      popup.appendChild(header);
      popup.appendChild(grid);
      document.body.appendChild(popup);
      host.__CONSORSOFFICE_ICONS__?.applyIcons?.(document, popup);
    }
    if (!popup.dataset.eoBound) {
      popup.dataset.eoBound = "true";
      popup.tabIndex = -1;
      popup.querySelector(".eo-theme-popup-options")?.addEventListener("click", (ev) => {
        ev.stopPropagation?.();
        const onOptions = activePopup?.onOptions;
        closeThemePopup(false);
        onOptions?.();
      });
    }
    trackClickAnchors(document);
    return popup;
  }

  function positionThemePopup(popup, anchor) {
    const vw = host.innerWidth || 1440;
    const vh = host.innerHeight || 900;
    const edge = 8;
    const width = THEME_LAYOUT.popupWidth;
    const height = THEME_LAYOUT.popupHeight;
    let left = Number.isFinite(anchor?.left) ? anchor.left : (vw - width) / 2;
    let top = Number.isFinite(anchor?.bottom) ? anchor.bottom + 2 : 150;
    if (Number.isFinite(anchor?.top) && top + height > vh - edge && anchor.top - 2 - height >= edge) top = anchor.top - 2 - height;
    left = Math.max(edge, Math.min(left, vw - width - edge));
    top = Math.max(edge, Math.min(top, vh - height - edge));
    popup.style.left = Math.round(left) + "px";
    popup.style.top = Math.round(top) + "px";
  }

  function closeThemePopup(refocus = false) {
    if (!activePopup) return;
    const state = activePopup;
    activePopup = null;
    state.restorePreview?.();
    state.document.removeEventListener("click", state.outside, true);
    state.document.removeEventListener("keydown", state.key, true);
    state.popup.hidden = true;
    if (state.anchorEl?.hasAttribute?.("aria-expanded")) state.anchorEl.setAttribute("aria-expanded", "false");
    if (refocus && state.anchorEl?.isConnected) state.anchorEl.focus?.();
  }

  function openThemePopup(options = {}) {
    const document = options.document || host.document;
    if (!document) return null;
    closeThemePopup(false);
    const popup = ensureThemePopup(document);
    const title = popup.querySelector(".eo-theme-popup-title");
    const grid = popup.querySelector(".eo-theme-popup-grid");
    if (title) title.textContent = options.title || "";
    const state = {
      popup,
      document,
      onPick: options.onPick,
      onOptions: options.onOptions,
      onPreview: options.onPreview || null,
      previewed: null,
      ignore: options.ignore || null,
      anchorEl: options.anchorEl || null,
      outside: null,
      key: null,
    };
    const setPreview = (tile) => {
      if (!state.onPreview) return;
      if (tile && state.previewed?.id === tile.id) return;
      if (!tile && !state.previewed) return;
      const previous = state.previewed;
      state.previewed = tile || null;
      state.onPreview(tile, previous);
    };
    state.restorePreview = () => {
      if (!state.previewed) return;
      const previous = state.previewed;
      state.previewed = null;
      state.onPreview?.(null, previous);
    };
    renderThemeTiles(document, grid, options.tiles || [], options.selectedId || "", (tile) => {
      state.restorePreview();
      const pick = state.onPick;
      closeThemePopup(false);
      pick?.(tile);
    }, { tileClass: options.tileClass || "", onPreview: state.onPreview ? (tile) => setPreview(tile) : null });
    popup.hidden = false;
    popup.dataset.module = options.module || "";
    positionThemePopup(popup, options.anchorRect || defaultPopupAnchor(document));
    state.outside = (ev) => {
      if (!activePopup) return;
      if (popup.contains(ev.target)) return;
      if (state.ignore?.contains?.(ev.target)) return;
      closeThemePopup(false);
    };
    state.key = (ev) => {
      if (ev.key === "Escape") {
        ev.preventDefault?.();
        closeThemePopup(true);
      }
    };
    activePopup = state;
    if (state.anchorEl?.hasAttribute?.("aria-expanded")) state.anchorEl.setAttribute("aria-expanded", "true");
    document.addEventListener("click", state.outside, true);
    document.addEventListener("keydown", state.key, true);
    popup.focus?.({ preventScroll: true });
    return popup;
  }

  function themePopupOpen() {
    return Boolean(activePopup && !activePopup.popup.hidden);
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

  host.__CONSORSOFFICE_THMX_UI__ = {
    MAX_THMX_BYTES,
    THEME_LAYOUT,
    parseThmxBytes,
    renderThemeTiles,
    bindBrowseInput,
    openThemePopup,
    closeThemePopup,
    themePopupOpen,
  };

  function createSlideThemes(deps) {
    const { document, slideDeckState: deck, getActiveSlideIndex, getPanels, pushUndoSnapshot, noteActivity, invokeIpc } = deps;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
    const $ = (id) => document.getElementById(id);
    let boundFirst = deck[0] || null;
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

    function currentSlideTheme() {
      const currentName = deck[0]?.colorScheme?.name || "";
      const cur = THEMES.find((t) => t.name === currentName) || THEMES.find((t) => t.id === "consorsoffice") || THEMES[0];
      return { cur, title: currentName || cur.name };
    }

    let livePreviewSnapshot = null;

    function repaintDeck() {
      getPanels()?.renderSlideDeck?.(getActiveSlideIndex());
      host.__CONSORSOFFICE_SLIDE_THEME_GALLERY_REFRESH__?.();
    }

    function previewTheme(tile) {
      if (livePreviewSnapshot) {
        const saved = livePreviewSnapshot;
        livePreviewSnapshot = null;
        deck.splice(0, deck.length, ...saved);
        repaintDeck();
      }
      if (!tile) return;
      if (host.__CONSORSOFFICE_OFFICE_OPTIONS__?.slideLivePreview?.() === false) return;
      if (!Array.isArray(deck) || deck.length === 0) return;
      livePreviewSnapshot = structuredClone(deck);
      applyThemeToDeck(deck, themeById(tile.id), { applyBackground: true });
      repaintDeck();
    }

    function open() {
      const { cur, title } = currentSlideTheme();
      const strip = $("eo-theme-strip-viewport")?.getBoundingClientRect?.();
      const anchorRect = strip && strip.width > 0 ? { left: strip.left, right: strip.right, top: strip.top, bottom: strip.bottom } : null;
      return openThemePopup({
        document,
        module: "SLIDE",
        title,
        tiles: THEMES,
        selectedId: cur.id,
        anchorRect,
        onPick: (tile) => {
          livePreviewSnapshot = null;
          applyThemeWithUndo(themeById(tile.id), { applyBackground: true });
        },
        onPreview: previewTheme,
        onOptions: () => {
          livePreviewSnapshot = null;
          openOptions();
        },
      });
    }

    function openOptions() {
      kit.fillOptions("slide-theme-preset", THEMES.map((t) => [t.id, t.name]));
      const { cur } = currentSlideTheme();
      kit.setSelect("slide-theme-preset", cur.id);
      kit.setChecked("slide-theme-apply-bg", true);
      kit.note("slide-theme-status", "");
      renderTiles(cur.id);
      renderPreview(cur);
      kit.openDialog(DIALOG);
      $("btn-slide-theme-ok")?.focus?.();
    }

    function applyThemeWithUndo(theme, options = {}) {
      closeThemePopup(false);
      kit.closeDialog(DIALOG);
      if (!Array.isArray(deck) || deck.length === 0) return false;
      pushUndoSnapshot(false);
      applyThemeToDeck(deck, theme, options);
      getPanels()?.renderSlideDeck?.(getActiveSlideIndex());
      noteActivity?.();
      host.__CONSORSOFFICE_SLIDE_THEME_GALLERY_REFRESH__?.();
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
      const applyBackground = $("slide-theme-apply-bg")?.checked ?? true;
      return applyThemeWithUndo(customTheme, { applyBackground });
    }

    function run(act) {
      if (act === "theme-gallery") {
        open();
        return true;
      }
      if (act === "theme-gallery-options") {
        openOptions();
        return true;
      }
      return false;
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

    const uiApi = {
      bind, run, open, openOptions, applyThemeWithUndo, importThmxBytes,
      onRender: () => {
        const first = deck[0] || null;
        if (first !== boundFirst) {
          boundFirst = first;
          closeThemePopup(false);
          kit.closeDialog(DIALOG);
        }
      },
      closeAll: () => { closeThemePopup(false); kit.closeDialog(DIALOG); },
    };
    host.__CONSORSOFFICE_SLIDE_THEMES_UI__ = uiApi;
    return uiApi;
  }

  host.__CONSORSOFFICE_SLIDE_THEMES__ = { THEMES, applyThemeToDeck };
  host.__CONSORSOFFICE_CREATE_SLIDE_THEMES__ = createSlideThemes;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
