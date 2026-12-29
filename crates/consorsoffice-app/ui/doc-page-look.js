(function (host) {
  "use strict";

  // 디자인 ▸ 페이지 배경 ▸ 페이지 색, and the 페이지 테두리 tab of 테두리 및 음영 (PD-446, PD-565). The color, the page picture
  // and the border are settings of the document (`eoWordMeta.pageColor`, `.pageImage` and `.pageBorder`,
  // `save-payload-doc-meta.js`), so one undo step takes one dialog back and the workspace snapshots carry them. DOCX
  // `w:background` (color or VML picture fill) and `w:pgBorders`, ODT page layout (color, bitmap fill, border).
  // Reuse (구현 원칙 3단계): (1) the paragraph border's styles, widths, validation and CSS (`doc-word-blocks.js`), its dialog and
  // tabs (`doc-para-border.js`), the shared palette (`color-picker.js`) and the settings edit with undo (`doc-word-layout.js`);
  // (2) no library holds a page border; (3) the rest is plain DOM work. The border's room is a box on each page
  // (`doc-page-overlays.js` calls `showOn`), the color the editor's `--doc-page-color` that the page sheets inherit.
  // PD-1101 adds art (picture) borders, header/footer surround options
  // (`w:bordersDoNotSurroundHeader` / `w:bordersDoNotSurroundFooter`), and ODT 3-D border round-tripping.
  // PD-1102 adds display scope (`firstPage` / `notFirstPage`), always-in-front z-order (`w:zOrder`),
  // and `alignBordersAndEdges` (`w:alignBordersAndEdges`) aligned 1:1 with reference real captures.
  // PD-1131 expands decorative page border art motifs to the full 164 ECMA-376 `ST_Border` catalog in
  // exact reference dropdown order with seamless horizontal/vertical band tiling and full-color/recolorable SVG.
  // Per-section page borders (`이 구역`) ride in `eoWordMeta.sectionSetups` (`PD-474`).

  const SIDES = ["top", "right", "bottom", "left"];
  const PRESET_EFFECT = { box: "none", shadow: "shadow", threeD: "threeD" };
  const DEFAULT_SPACE_PT = 24;
  const PX_PER_PT = 96 / 72;
  const BORDER_CLASS = "eo-page-border";
  const meta = () => host.__CONSORSOFFICE_SAVE_DOC_META__;
  const blocks = () => host.__CONSORSOFFICE_DOC_WORD_BLOCKS__;
  const cap = (side) => side[0].toUpperCase() + side.slice(1);
  const px = (value) => Math.round(value * 100) / 100 + "px";
  const feedback = (env, text) => {
    const el = env.document.getElementById("status-command-feedback");
    if (el) el.textContent = text;
  };

  // The page color is printed and put in an exported PDF only when `파일 ▸ 옵션 ▸ 표시 ▸ 인쇄 옵션 ▸ 배경색 및 이미지 인쇄`
  // is on (`doc-options.js`, off by default; PD-462). The page border is always printed.

  // ---- on the page

  // The pixel width the paragraph border's CSS gives a line (`doc-word-blocks.js` `borderCss`).
  const widthPx = (line) => Math.max(line.style === "double" ? 3 : 1, Math.round((line.eighths / 8) * PX_PER_PT));

  // The color of the document's pages as the editor shows it: the pages and the flow inherit the variable.
  function syncColor(editor) {
    const color = meta().readWordMeta(editor?.dataset?.eoWordMeta).pageColor;
    if (!editor?.style) return;
    if (color) editor.style.setProperty("--doc-page-color", "#" + color);
    else editor.style.removeProperty("--doc-page-color");
  }

  const DEFAULT_ART_PT = 12;
  const LINE_WIDTH_OPTIONS = [
    ["2", "1/4pt"], ["4", "1/2pt"], ["6", "3/4pt"], ["8", "1pt"],
    ["12", "1 1/2pt"], ["18", "2 1/4pt"], ["24", "3pt"], ["36", "4 1/2pt"], ["48", "6pt"],
  ];

  // Reads header/footer margin offsets (px) from `#doc-editor[data-eo-page]` when present so text-referenced
  // borders with `surroundHeader`/`surroundFooter` wrap around header/footer regions (PD-1101).
  function headerFooterOffsets(page, geo) {
    const editor = page?.closest?.("#doc-editor") || page?.ownerDocument?.getElementById?.("doc-editor");
    const raw = editor?.dataset?.eoPage;
    if (raw) {
      const parts = String(raw).split(",").map((v) => Number(v));
      if ((parts.length === 8 || parts.length === 10) && parts.every((v) => Number.isInteger(v) && v >= 0)) {
        return { headerTop: parts[6] / 15, footerBottom: parts[7] / 15 };
      }
    }
    return { headerTop: geo.padTop, footerBottom: geo.padBottom };
  }

  function applyArtBorderStyle(styleObj, border, activeSides, sizePt) {
    const color = border[activeSides[0]]?.color || "";
    const bs = host.__CONSORSOFFICE_BORDER_STYLES__;
    const uri = bs?.artBorderImageUrl?.(border.art, color);
    if (!uri) return false;
    const width = Math.max(4, Math.round(sizePt * PX_PER_PT));
    styleObj.borderStyle = "solid";
    styleObj.borderColor = "transparent";
    styleObj.borderImageSource = 'url("' + uri + '")';
    styleObj.borderImageSlice = "30";
    styleObj.borderImageRepeat = bs?.isArtBand?.(border.art) ? "round" : "space";
    styleObj.borderWidth = SIDES.map((s) => (activeSides.includes(s) ? width + "px" : "0px")).join(" ");
    styleObj.borderImageWidth = SIDES.map((s) => (activeSides.includes(s) ? width + "px" : "0px")).join(" ");
    return true;
  }

  function clearArtBorderStyle(styleObj) {
    styleObj.borderImageSource = "";
    styleObj.borderImageSlice = "";
    styleObj.borderImageRepeat = "";
    styleObj.borderImageWidth = "";
    styleObj.borderWidth = "";
    styleObj.borderStyle = "";
    styleObj.borderColor = "";
  }

  // The box of the page border on `page`; `geo` is the page layout's (`pad*` are the margins in px), needed for the border
  // measured from the text. A page with no layout shows no border measured from the text.
  function showOn(document, page, border, geo) {
    if (!border || (border.fromText && !geo)) return;
    const box = document.createElement("div");
    box.className = BORDER_CLASS;
    box.setAttribute("aria-hidden", "true");
    box.dataset.eoEffect = border.effect;
    box.dataset.eoZOrder = border.alwaysInFront === false ? "back" : "front";
    if (border.fromText && border.alignBordersAndEdges === true) box.dataset.eoAlignEdges = "1";
    const activeSides = SIDES.filter((s) => Boolean(border[s]));
    const isArt = Boolean(border.art && activeSides.length > 0 && applyArtBorderStyle(box.style, border, activeSides, border.artSizePt ?? DEFAULT_ART_PT));
    if (isArt) box.dataset.eoArt = border.art;
    const pad = geo && { top: geo.padTop, right: geo.padRight, bottom: geo.padBottom, left: geo.padLeft };
    if (geo && border.fromText) {
      const hf = headerFooterOffsets(page, geo);
      if (border.surroundHeader !== false) pad.top = Math.min(pad.top, hf.headerTop);
      if (border.surroundFooter !== false) pad.bottom = Math.min(pad.bottom, hf.footerBottom);
    }
    for (const side of SIDES) {
      const line = border[side];
      if (line && !isArt) box.style["border" + cap(side)] = blocks().borderCss(line);
      const thick = !line ? 0 : isArt ? Math.max(4, Math.round((border.artSizePt ?? DEFAULT_ART_PT) * PX_PER_PT)) : widthPx(line);
      const space = (line?.space ?? 0) * PX_PER_PT;
      const offset = border.fromText ? Math.max(0, pad[side] - space - thick) : space;
      box.style[side] = px(offset);
    }
    page.appendChild(box);
  }

  // ---- 페이지 색

  const MAX_PAGE_IMAGE_BYTES = 32 * 1024 * 1024;

  // The theme colours of the document (its `docTheme`, else the default theme) for the colour picker.
  function themeColors(editor) {
    const design = host.__CONSORSOFFICE_DOC_DESIGN__;
    const stored = meta()?.readWordMeta?.(editor?.dataset?.eoWordMeta)?.docTheme;
    const raw = stored?.colors || design?.loadDefaultTheme?.()?.colors || design?.COLOR_SCHEMES?.[0]?.colors || [];
    const seen = new Set();
    const out = [];
    for (const c of raw) {
      const hex = String(c ?? "").replace(/^#/, "").toUpperCase();
      if (!/^[0-9A-F]{6}$/.test(hex) || seen.has(hex)) continue;
      seen.add(hex);
      out.push("#" + hex.toLowerCase());
    }
    return out;
  }

  function install(env0) {
    const document = env0.document;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
    const byId = (id) => document.getElementById(id);
    let env = env0;
    let chosen = "";
    let mode = "solid";
    let picked = null;
    let grad = { color1: "FFFFFF", color2: "1F4E79", style: "fromCenter" };
    let pat = { pattern: 1, foreground: "000000", background: "FFFFFF" };
    const paintHost = (hostId, hex) => byId(hostId)?.querySelector(".dialog-swatch-chip")?.style.setProperty("--dialog-swatch", hex ? "#" + hex : "");
    const paintChip = (hex) => paintHost("doc-pc-color-host", hex);
    const syncNoneButton = () => byId("btn-doc-pc-none")?.setAttribute("aria-pressed", String(!chosen));
    const hexOf = (pickedColor) => (/^#[0-9a-f]{6}$/i.test(pickedColor) ? pickedColor.slice(1).toUpperCase() : "");
    const choose = (pickedColor) => {
      chosen = hexOf(pickedColor);
      paintChip(chosen);
      syncNoneButton();
    };
    const parseHex = (raw) => {
      const text = String(raw ?? "").trim().replace(/^#/, "");
      return /^[0-9a-f]{6}$/i.test(text) ? text.toUpperCase() : "";
    };
    const rgbToHex = (r, g, b) => {
      const values = [r, g, b].map((v) => Number(String(v ?? "").trim()));
      if (values.some((v) => !Number.isInteger(v) || v < 0 || v > 255)) return "";
      return values.map((v) => v.toString(16).padStart(2, "0")).join("").toUpperCase();
    };
    const gradientCss = (style, c1, c2) => {
      switch (style) {
        case "vertical": return "linear-gradient(to bottom, " + c1 + ", " + c2 + ")";
        case "horizontal": return "linear-gradient(to right, " + c1 + ", " + c2 + ")";
        case "diagonalDown": return "linear-gradient(to bottom right, " + c1 + ", " + c2 + ")";
        case "diagonalUp": return "linear-gradient(to top right, " + c1 + ", " + c2 + ")";
        case "corner": return "radial-gradient(circle at 0% 0%, " + c1 + ", " + c2 + ")";
        default: return "radial-gradient(circle at center, " + c1 + ", " + c2 + ")";
      }
    };
    const patternCss = (kind, color) => host.__CONSORSOFFICE_BORDER_STYLES__?.fillPatternCss?.(kind, color) || "";
    let colorDialogBound = false;
    let colorDialogReturn = null;
    let colorDialogApply = null;
    const setColorDialogValues = (hex6) => {
      const hex = parseHex(hex6);
      if (!hex) return;
      const hexEl = byId("doc-cs-hex");
      const rEl = byId("doc-cs-r");
      const gEl = byId("doc-cs-g");
      const bEl = byId("doc-cs-b");
      const preview = byId("doc-cs-preview");
      if (hexEl) hexEl.value = "#" + hex.toLowerCase();
      if (rEl) rEl.value = String(parseInt(hex.slice(0, 2), 16));
      if (gEl) gEl.value = String(parseInt(hex.slice(2, 4), 16));
      if (bEl) bEl.value = String(parseInt(hex.slice(4, 6), 16));
      if (preview?.style) preview.style.background = "#" + hex.toLowerCase();
    };
    const syncColorDialogFromRgb = () => {
      const hex = rgbToHex(byId("doc-cs-r")?.value, byId("doc-cs-g")?.value, byId("doc-cs-b")?.value);
      if (!hex) return;
      const hexEl = byId("doc-cs-hex");
      if (hexEl) hexEl.value = "#" + hex.toLowerCase();
      const preview = byId("doc-cs-preview");
      if (preview?.style) preview.style.background = "#" + hex.toLowerCase();
    };
    const bindColorDialog = () => {
      if (colorDialogBound) return;
      colorDialogBound = true;
      const hexEl = byId("doc-cs-hex");
      hexEl?.addEventListener("input", () => {
        const hex = parseHex(hexEl.value);
        if (hex) setColorDialogValues(hex);
      });
      for (const id of ["doc-cs-r", "doc-cs-g", "doc-cs-b"]) {
        byId(id)?.addEventListener("input", syncColorDialogFromRgb);
        byId(id)?.addEventListener("change", syncColorDialogFromRgb);
      }
      byId("btn-doc-cs-ok")?.addEventListener("click", () => {
        const hex = parseHex(byId("doc-cs-hex")?.value) || rgbToHex(byId("doc-cs-r")?.value, byId("doc-cs-g")?.value, byId("doc-cs-b")?.value);
        if (!hex) return;
        if (colorDialogApply) colorDialogApply("#" + hex);
        else choose("#" + hex);
        const input = colorDialogReturn;
        if (input) input.value = "#" + hex.toLowerCase();
        kit.closeDialog("doc-color-select-dialog");
      });
    };
    const openColorDialog = (input, apply) => {
      colorDialogReturn = input || null;
      colorDialogApply = typeof apply === "function" ? apply : null;
      kit.openDialog("doc-color-select-dialog");
      bindColorDialog();
      const start = (colorDialogApply ? parseHex(input?.value) : "") || chosen || parseHex(input?.value) || "FFFFFF";
      setColorDialogValues(start);
      byId("doc-cs-hex")?.focus?.();
    };
    const setStatus = (text) => {
      const el = byId("doc-pc-status");
      if (el) el.textContent = text;
    };
    const imageUrl = (id) => {
      const utils = host.__CONSORSOFFICE_SHEET_UTILS__;
      if (!utils || !id) return "";
      const url = utils.docImageUrl?.(id) || "";
      if (url) return url;
      const stored = utils.getDocImage?.(id);
      return stored?.base64 ? "data:image/" + (stored.format === "jpg" ? "jpeg" : "png") + ";base64," + stored.base64 : "";
    };
    const modeTabs = () => Array.from(document.querySelectorAll("#doc-page-color-dialog [data-pc-tab]"));
    const paintGrad = () => {
      const preview = byId("doc-pc-grad-preview");
      if (preview) preview.style.background = gradientCss(grad.style, "#" + grad.color1.toLowerCase(), "#" + grad.color2.toLowerCase());
    };
    const paintPattern = () => {
      const preview = byId("doc-pc-pattern-preview");
      if (!preview) return;
      preview.style.backgroundColor = "#" + pat.background.toLowerCase();
      preview.style.backgroundImage = patternCss("f" + pat.pattern, pat.foreground);
      preview.style.backgroundRepeat = "repeat";
      preview.style.backgroundSize = "12px 12px";
      preview.style.backgroundPosition = "left top";
    };
    const paintTexture = () => {
      const name = byId("doc-pc-texture-name");
      if (name) name.textContent = picked?.tile && picked.name ? picked.name : "선택된 질감 없음";
      const preview = byId("doc-pc-texture-preview");
      if (preview) {
        const url = picked?.tile && picked?.id ? imageUrl(picked.id) : "";
        preview.style.backgroundImage = url ? 'url("' + url + '")' : "";
        preview.style.backgroundRepeat = url ? "repeat" : "";
        preview.style.backgroundSize = url ? "auto" : "";
        preview.hidden = !url;
      }
    };
    const setGrad = (which, hex6) => {
      const hex = parseHex(hex6);
      if (!hex) return;
      if (which === 1) grad.color1 = hex; else grad.color2 = hex;
      const input = byId("doc-pc-grad" + which);
      if (input) input.value = "#" + hex.toLowerCase();
      paintHost("doc-pc-grad" + which + "-host", hex);
      paintGrad();
    };
    const setPatternColor = (which, hex6) => {
      const hex = parseHex(hex6);
      if (!hex) return;
      if (which === "fg") pat.foreground = hex; else pat.background = hex;
      const input = byId("doc-pc-pat-" + which);
      if (input) input.value = "#" + hex.toLowerCase();
      paintHost("doc-pc-pat-" + which + "-host", hex);
      paintPattern();
    };
    const syncDialog = () => {
      const isPicture = mode === "picture";
      const isTexture = mode === "texture";
      const colorRow = byId("doc-pc-color-row");
      const pictureRow = byId("doc-pc-picture-row");
      const nameRow = byId("doc-pc-picture-name-row");
      const previewRow = byId("doc-pc-preview-row");
      if (colorRow) colorRow.hidden = mode !== "solid";
      if (pictureRow) pictureRow.hidden = !isPicture;
      if (nameRow) nameRow.hidden = !isPicture;
      if (previewRow) previewRow.hidden = !isPicture;
      const name = byId("doc-pc-file-name");
      if (name) name.textContent = picked && !picked.tile ? picked.name || "선택된 그림" : "선택된 그림 없음";
      const preview = byId("doc-pc-preview");
      if (preview) {
        const url = isPicture && picked && !picked.tile && picked.id ? imageUrl(picked.id) : "";
        preview.style.backgroundImage = url ? 'url("' + url + '")' : "";
        preview.hidden = !url;
      }
      if (isTexture) paintTexture();
      if (mode === "gradient") paintGrad();
      if (mode === "pattern") paintPattern();
    };
    const setMode = (next) => {
      mode = ["solid", "picture", "gradient", "texture", "pattern"].includes(next) ? next : "solid";
      const select = byId("doc-pc-mode");
      if (select && select.value !== mode) select.value = mode;
      for (const tab of modeTabs()) {
        const on = tab.dataset.pcTab === mode;
        tab.classList.toggle("active", on);
        tab.setAttribute("aria-selected", String(on));
        tab.tabIndex = on ? 0 : -1;
      }
      for (const name of ["solid", "picture", "gradient", "texture", "pattern"]) {
        const pane = byId("doc-pc-pane-" + name);
        if (pane) pane.hidden = mode !== name;
      }
      syncDialog();
    };
    const pickFile = async (file, tile) => {
      if (!file) return;
      const utils = host.__CONSORSOFFICE_SHEET_UTILS__;
      try {
        if (typeof file.size === "number" && file.size > MAX_PAGE_IMAGE_BYTES) throw new Error("그림 크기가 한도(32MB)를 넘습니다");
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (!bytes.length || bytes.length > MAX_PAGE_IMAGE_BYTES) throw new Error("그림 크기가 한도(32MB)를 넘거나 빈 파일입니다");
        const header = host.__CONSORSOFFICE_DOC_IMAGE_API__?.parseImageHeader?.(bytes);
        if (!header) throw new Error("PNG 또는 JPEG 그림만 페이지 그림으로 설정할 수 있습니다");
        const area = utils?.imageAreaProblem?.(header) || "";
        if (area) throw new Error(area);
        const id = utils.registerDocImage(utils.bytesToBase64(bytes), header.format);
        picked = { id, alt: "", name: file.name || (tile ? "선택한 질감" : "선택한 그림"), tile: Boolean(tile) };
        setMode(tile ? "texture" : "picture");
        setStatus("");
      } catch (err) {
        setStatus(err?.message || "그림 파일을 읽지 못했습니다");
      }
    };
    const fillPatternSelect = () => {
      const select = byId("doc-pc-pattern");
      if (!select || select.querySelectorAll("option").length > 0) return;
      const list = host.__CONSORSOFFICE_BORDER_STYLES__?.FILL_PATTERNS || [];
      for (const [id, label] of list) {
        if (id === "none") continue;
        const option = document.createElement("option");
        option.value = id;
        option.textContent = label;
        select.appendChild(option);
      }
    };
    host.__CONSORSOFFICE_COLOR_PICKER__?.setupColorPicker(byId("doc-pc-color-host"), choose, {
      clear: true,
      clearLabel: "색 없음",
      themeColors: () => themeColors(env?.editor),
      onMoreColors: openColorDialog,
    });
    host.__CONSORSOFFICE_COLOR_PICKER__?.setupColorPicker(byId("doc-pc-grad1-host"), (c) => setGrad(1, hexOf(c)), {
      clear: true,
      clearLabel: "색 없음",
      themeColors: () => themeColors(env?.editor),
      onMoreColors: (input) => openColorDialog(input, (c) => setGrad(1, hexOf(c))),
    });
    host.__CONSORSOFFICE_COLOR_PICKER__?.setupColorPicker(byId("doc-pc-grad2-host"), (c) => setGrad(2, hexOf(c)), {
      clear: true,
      clearLabel: "색 없음",
      themeColors: () => themeColors(env?.editor),
      onMoreColors: (input) => openColorDialog(input, (c) => setGrad(2, hexOf(c))),
    });
    host.__CONSORSOFFICE_COLOR_PICKER__?.setupColorPicker(byId("doc-pc-pat-fg-host"), (c) => setPatternColor("fg", hexOf(c)), {
      clear: true,
      clearLabel: "색 없음",
      themeColors: () => themeColors(env?.editor),
      onMoreColors: (input) => openColorDialog(input, (c) => setPatternColor("fg", hexOf(c))),
    });
    host.__CONSORSOFFICE_COLOR_PICKER__?.setupColorPicker(byId("doc-pc-pat-bg-host"), (c) => setPatternColor("bg", hexOf(c)), {
      clear: true,
      clearLabel: "색 없음",
      themeColors: () => themeColors(env?.editor),
      onMoreColors: (input) => openColorDialog(input, (c) => setPatternColor("bg", hexOf(c))),
    });
    byId("doc-pc-mode")?.addEventListener("change", () => {
      setMode(kit.val("doc-pc-mode"));
      setStatus("");
    });
    for (const tab of modeTabs()) {
      tab.addEventListener("click", () => {
        setMode(tab.dataset.pcTab);
        setStatus("");
      });
    }
    document.querySelector("#doc-page-color-dialog .dialog-tabs")?.addEventListener("keydown", (ev) => {
      const tabs = modeTabs();
      const at = tabs.indexOf(ev.target);
      if (at < 0) return;
      let next = null;
      if (ev.key === "ArrowRight" || ev.key === "ArrowDown") next = tabs[(at + 1) % tabs.length];
      else if (ev.key === "ArrowLeft" || ev.key === "ArrowUp") next = tabs[(at - 1 + tabs.length) % tabs.length];
      else if (ev.key === "Home") next = tabs[0];
      else if (ev.key === "End") next = tabs[tabs.length - 1];
      if (!next) return;
      ev.preventDefault();
      setMode(next.dataset.pcTab);
      next.focus();
    });
    byId("btn-doc-pc-none")?.addEventListener("click", () => {
      choose("");
      kit.setVal("doc-pc-color", "#ffffff");
      setStatus("");
    });
    byId("btn-doc-pc-file")?.addEventListener("click", () => byId("doc-pc-file-input")?.click());
    byId("btn-doc-pc-clear")?.addEventListener("click", () => {
      picked = null;
      setStatus("");
      syncDialog();
    });
    byId("btn-doc-pc-texture")?.addEventListener("click", () => byId("doc-pc-texture-input")?.click());
    byId("btn-doc-pc-texture-clear")?.addEventListener("click", () => {
      picked = null;
      setStatus("");
      syncDialog();
    });
    byId("doc-pc-file-input")?.addEventListener("change", (ev) => {
      const input = ev.target || byId("doc-pc-file-input");
      const file = input?.files?.[0];
      void pickFile(file, false).finally(() => {
        if (input) input.value = "";
      });
    });
    byId("doc-pc-texture-input")?.addEventListener("change", (ev) => {
      const input = ev.target || byId("doc-pc-texture-input");
      const file = input?.files?.[0];
      void pickFile(file, true).finally(() => {
        if (input) input.value = "";
      });
    });
    byId("doc-pc-grad-style")?.addEventListener("change", () => {
      const style = kit.val("doc-pc-grad-style");
      if (style) grad.style = style;
      paintGrad();
    });
    byId("doc-pc-pattern")?.addEventListener("change", () => {
      const raw = kit.val("doc-pc-pattern");
      const n = Number(String(raw || "").replace(/^f/, ""));
      if (Number.isInteger(n) && n >= 1 && n <= 48) pat.pattern = n;
      paintPattern();
    });
    byId("btn-doc-pc-ok")?.addEventListener("click", () => {
      const currentMode = mode;
      const changed = host.__CONSORSOFFICE_DOC_WORD_LAYOUT__.updateMeta(env, (settings) => {
        if (currentMode === "picture" || currentMode === "texture") {
          delete settings.pageFill;
          if (picked?.id) {
            const image = { id: picked.id, alt: picked.alt || "" };
            if (currentMode === "texture") image.tile = true;
            settings.pageImage = image;
          } else delete settings.pageImage;
          if (currentMode === "texture") {
            if (picked?.id) delete settings.pageColor;
          }
          return;
        }
        if (currentMode === "gradient") {
          delete settings.pageImage;
          settings.pageFill = { kind: "gradient", color1: grad.color1, color2: grad.color2, style: grad.style };
          settings.pageColor = grad.color1;
          return;
        }
        if (currentMode === "pattern") {
          delete settings.pageImage;
          settings.pageFill = { kind: "pattern", pattern: pat.pattern, foreground: pat.foreground, background: pat.background };
          settings.pageColor = pat.background;
          return;
        }
        delete settings.pageImage;
        delete settings.pageFill;
        if (chosen) settings.pageColor = chosen;
        else delete settings.pageColor;
      });
      kit.closeDialog("doc-page-color-dialog");
      if (currentMode === "picture") feedback(env, picked?.id ? "페이지 그림 적용 완료" : "페이지 그림을 지웠습니다");
      else if (currentMode === "texture") feedback(env, picked?.id ? "페이지 질감 적용 완료" : "페이지 질감을 지웠습니다");
      else if (currentMode === "gradient") feedback(env, "페이지 그라데이션 적용 완료");
      else if (currentMode === "pattern") feedback(env, "페이지 패턴 적용 완료");
      else feedback(env, chosen ? "페이지 색 적용 완료" : changed ? "페이지 색을 지웠습니다" : "페이지 색이 그대로입니다");
    });
    return (e) => {
      env = e;
      fillPatternSelect();
      const settings = meta().readWordMeta(e.editor.dataset.eoWordMeta);
      chosen = settings.pageColor ?? "";
      grad = { color1: "FFFFFF", color2: "1F4E79", style: "fromCenter" };
      pat = { pattern: 1, foreground: "000000", background: "FFFFFF" };
      picked = settings.pageImage?.id ? { id: settings.pageImage.id, alt: settings.pageImage.alt || "", name: settings.pageImage.tile ? "선택된 질감" : "선택된 그림", tile: Boolean(settings.pageImage.tile) } : null;
      const fill = settings.pageFill;
      if (fill?.kind === "gradient") {
        grad = { color1: parseHex(fill.color1) || "FFFFFF", color2: parseHex(fill.color2) || "1F4E79", style: fill.style || "fromCenter" };
        mode = "gradient";
      } else if (fill?.kind === "pattern") {
        pat = { pattern: Number(fill.pattern) || 1, foreground: parseHex(fill.foreground) || "000000", background: parseHex(fill.background) || "FFFFFF" };
        mode = "pattern";
      } else if (picked) {
        mode = picked.tile ? "texture" : "picture";
      } else {
        mode = "solid";
      }
      const select = byId("doc-pc-mode");
      if (select) select.value = mode;
      setMode(mode);
      kit.setVal("doc-pc-color", chosen ? "#" + chosen.toLowerCase() : "#ffffff");
      paintChip(chosen);
      syncNoneButton();
      const g1 = byId("doc-pc-grad1");
      if (g1) g1.value = "#" + grad.color1.toLowerCase();
      const g2 = byId("doc-pc-grad2");
      if (g2) g2.value = "#" + grad.color2.toLowerCase();
      paintHost("doc-pc-grad1-host", grad.color1);
      paintHost("doc-pc-grad2-host", grad.color2);
      kit.setVal("doc-pc-grad-style", grad.style);
      const patSelect = byId("doc-pc-pattern");
      if (patSelect) patSelect.value = "f" + pat.pattern;
      const pfg = byId("doc-pc-pat-fg");
      if (pfg) pfg.value = "#" + pat.foreground.toLowerCase();
      const pbg = byId("doc-pc-pat-bg");
      if (pbg) pbg.value = "#" + pat.background.toLowerCase();
      paintHost("doc-pc-pat-fg-host", pat.foreground);
      paintHost("doc-pc-pat-bg-host", pat.background);
      paintGrad();
      paintPattern();
      paintTexture();
      setStatus("");
      kit.openDialog("doc-page-color-dialog");
    };
  }

  // ---- the 페이지 테두리 tab: `data-pg-*` controls in `#doc-para-border-dialog`; `doc-para-border.js` calls these.

  // The tab's state. `load(border)` shows a border; `read()` is the border the controls make, or null for 없음.
  function createPageTab(document) {
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
    const byId = (id) => document.getElementById(id);
    const all = (selector) => document.querySelectorAll("#doc-para-border-dialog " + selector);
    let sides = new Set();
    let effect = "none";
    let style = "single";
    let eighths = 4;
    let color = "";
    let art = "none";
    let artSizePt = DEFAULT_ART_PT;
    let fromText = false;
    let surroundHeader = true;
    let surroundFooter = true;
    let alwaysInFront = true;
    let alignBordersAndEdges = false;
    let spaces = { top: DEFAULT_SPACE_PT, bottom: DEFAULT_SPACE_PT, left: DEFAULT_SPACE_PT, right: DEFAULT_SPACE_PT };
    let lastHiddenSpace = String(DEFAULT_SPACE_PT);

    // Populate all 164 ECMA-376 ST_Border art motifs + (없음) from border-styles.js (PD-1131).
    const artSelInit = byId("doc-pg-art");
    const artList = host.__CONSORSOFFICE_BORDER_STYLES__?.PAGE_BORDER_ARTS;
    if (artSelInit && Array.isArray(artList) && artSelInit.querySelectorAll("option").length !== artList.length) {
      artSelInit.replaceChildren();
      for (const [value, label] of artList) {
        const opt = document.createElement("option");
        opt.value = value;
        opt.textContent = label;
        artSelInit.appendChild(opt);
      }
      if (typeof host.Event === "function") artSelInit.dispatchEvent(new host.Event("change", { bubbles: false }));
      else artSelInit.dispatchEvent({ type: "change", target: artSelInit, bubbles: false });
    }

    const lineOf = (side) => ({ style, eighths, color, space: spaces[side] ?? DEFAULT_SPACE_PT });
    const spaceOk = () => {
      const space = Math.round(Number(kit.val("doc-pg-space")));
      return Number.isFinite(space) && space >= 0 && space <= 31;
    };

    let updatingWidthOptions = false;
    const syncWidthOptions = (isArt) => {
      const widthSel = byId("doc-pg-width");
      if (!widthSel) return;
      const wantMode = isArt ? "art" : "line";
      if (widthSel.dataset.eoWidthMode === wantMode) return;
      widthSel.dataset.eoWidthMode = wantMode;
      widthSel.replaceChildren();
      if (isArt) {
        for (let pt = 1; pt <= 31; pt += 1) {
          const opt = document.createElement("option");
          opt.value = String(pt);
          opt.textContent = pt + "pt";
          widthSel.appendChild(opt);
        }
        widthSel.dataset.iconSet = "";
      } else {
        for (const [val, label] of LINE_WIDTH_OPTIONS) {
          const opt = document.createElement("option");
          opt.value = val;
          opt.textContent = label;
          widthSel.appendChild(opt);
        }
        widthSel.dataset.iconSet = "docWidth";
      }
      updatingWidthOptions = true;
      try {
        if (typeof host.Event === "function") widthSel.dispatchEvent(new host.Event("change", { bubbles: false }));
        else widthSel.dispatchEvent({ type: "change", target: widthSel, bubbles: false });
      } finally {
        updatingWidthOptions = false;
      }
    };

    function paintPreviewEl(preview, opts = {}) {
      if (!preview) return;
      const isArt = art !== "none";
      clearArtBorderStyle(preview.style);
      const activeSides = SIDES.filter((s) => sides.has(s));
      if (isArt && activeSides.length > 0) {
        const fakeBorder = { art, artSizePt };
        for (const s of activeSides) fakeBorder[s] = { color };
        applyArtBorderStyle(preview.style, fakeBorder, activeSides, Math.min(opts.maxArtPx ?? 20, artSizePt));
        preview.dataset.eoArt = art;
      } else {
        delete preview.dataset.eoArt;
        const line = { ...lineOf("top"), space: 0, color };
        for (const side of SIDES) preview.style["border" + cap(side)] = sides.has(side) ? blocks().borderCss(line) : "";
      }
      preview.dataset.eoEffect = effect;
      if (opts.marginSpaces) {
        const scale = opts.fromText ? 0.35 : 0.55;
        const padPx = (pt) => Math.max(2, Math.min(18, Math.round(pt * scale))) + "px";
        preview.style.padding = `${padPx(opts.marginSpaces.top)} ${padPx(opts.marginSpaces.right)} ${padPx(opts.marginSpaces.bottom)} ${padPx(opts.marginSpaces.left)}`;
      }
    }

    function paint() {
      const preview = byId("doc-pg-preview");
      const isArt = art !== "none";
      const styleSelect = byId("doc-pg-style");
      if (styleSelect) {
        if (styleSelect.value !== style) styleSelect.value = style;
        styleSelect.disabled = isArt;
      }
      const artSelect = byId("doc-pg-art");
      if (artSelect && artSelect.value !== art) artSelect.value = art;
      paintPreviewEl(preview);
      const preset = sides.size === 0 ? "none" : sides.size === SIDES.length && effect === "none" ? "box" : sides.size === SIDES.length ? effect : "custom";
      for (const btn of all("[data-pg-preset]")) btn.setAttribute("aria-pressed", String(btn.dataset.pgPreset === preset));
      for (const btn of all("[data-pg-side]")) btn.setAttribute("aria-pressed", String(sides.has(btn.dataset.pgSide)));
    }

    function load(border, scope = "whole") {
      const first = border && SIDES.map((s) => border[s]).find(Boolean);
      sides = new Set(border ? SIDES.filter((s) => border[s]) : []);
      effect = border?.effect ?? "none";
      style = first?.style ?? "single";
      eighths = first?.eighths ?? 4;
      color = first?.color ?? "";
      art = border?.art || "none";
      artSizePt = Number.isInteger(border?.artSizePt) ? border.artSizePt : DEFAULT_ART_PT;
      fromText = Boolean(border?.fromText);
      surroundHeader = border?.surroundHeader !== false;
      surroundFooter = border?.surroundFooter !== false;
      alwaysInFront = border?.alwaysInFront !== false;
      alignBordersAndEdges = border?.alignBordersAndEdges === true;
      const fallback = first?.space ?? DEFAULT_SPACE_PT;
      spaces = Object.fromEntries(SIDES.map((s) => [s, border?.[s]?.space ?? fallback]));
      kit.setVal("doc-pg-color", "#" + (color || "000000").toLowerCase());
      kit.setVal("doc-pg-style", style);
      kit.setSelect("doc-pg-art", art);
      const isArt = art !== "none";
      syncWidthOptions(isArt);
      kit.setSelect("doc-pg-width", String(isArt ? artSizePt : eighths));
      kit.setSelect("doc-pg-from", fromText ? "text" : "page");
      kit.setVal("doc-pg-space", String(spaces.top));
      lastHiddenSpace = String(spaces.top);
      const targetVal = border?.display === "firstPage" ? "firstPage"
        : border?.display === "notFirstPage" ? "notFirstPage"
        : scope === "section" ? "section" : "whole";
      kit.setSelect("doc-pg-apply-to", targetVal);
      paint();
    }

    // The border the controls make: `{ border, scope }` (null for none), or `{ error }`.
    function read() {
      const targetVal = kit.val("doc-pg-apply-to") || "whole";
      const scope = targetVal === "whole" ? "whole" : "section";
      const display = targetVal === "firstPage" ? "firstPage" : targetVal === "notFirstPage" ? "notFirstPage" : "allPages";
      const hiddenSpace = String(kit.val("doc-pg-space") ?? "");
      if (hiddenSpace !== lastHiddenSpace) {
        const value = Math.round(Number(hiddenSpace));
        if (Number.isFinite(value)) spaces = { top: value, bottom: value, left: value, right: value };
        lastHiddenSpace = hiddenSpace;
      }
      if (sides.size === 0) return { border: null, scope };
      const bad = SIDES.some((side) => !(spaces[side] >= 0 && spaces[side] <= 31));
      if (bad) return { error: "간격은 0에서 31pt 사이여야 합니다" };
      const border = { fromText, effect };
      if (art !== "none") {
        border.art = art;
        border.artSizePt = Math.max(1, Math.min(31, Math.round(artSizePt)));
      }
      if (!surroundHeader) border.surroundHeader = false;
      if (!surroundFooter) border.surroundFooter = false;
      if (display !== "allPages") border.display = display;
      if (!alwaysInFront) border.alwaysInFront = false;
      if (alignBordersAndEdges) border.alignBordersAndEdges = true;
      for (const side of SIDES) if (sides.has(side)) border[side] = { ...lineOf(side) };
      return { border, scope };
    }

    for (const btn of all("[data-pg-preset]")) {
      btn.addEventListener("click", () => {
        // 사용자 지정 names the state of the four side buttons; it changes nothing by itself.
        if (btn.dataset.pgPreset === "custom") return;
        const preset = btn.dataset.pgPreset;
        sides = new Set(preset === "none" ? [] : SIDES);
        effect = PRESET_EFFECT[preset] ?? "none";
        paint();
      });
    }
    for (const btn of all("[data-pg-side]")) {
      btn.addEventListener("click", () => {
        sides[sides.has(btn.dataset.pgSide) ? "delete" : "add"](btn.dataset.pgSide);
        // A shadow or a 3-D look belongs to the whole box.
        if (sides.size < SIDES.length) effect = "none";
        paint();
      });
    }
    byId("doc-pg-style")?.addEventListener("change", () => {
      style = kit.val("doc-pg-style") || "single";
      paint();
    });
    byId("doc-pg-width")?.addEventListener("change", () => {
      if (updatingWidthOptions) return;
      const val = Number(kit.val("doc-pg-width"));
      if (art !== "none") artSizePt = Number.isFinite(val) ? Math.max(1, Math.min(31, Math.round(val))) : DEFAULT_ART_PT;
      else eighths = val || 4;
      paint();
    });
    byId("doc-pg-art")?.addEventListener("change", () => {
      art = kit.val("doc-pg-art") || "none";
      const isArt = art !== "none";
      syncWidthOptions(isArt);
      kit.setSelect("doc-pg-width", String(isArt ? artSizePt : eighths));
      if (isArt && sides.size === 0) {
        sides = new Set(SIDES);
      }
      paint();
    });
    byId("doc-pg-color")?.addEventListener("input", () => {
      const picked = kit.val("doc-pg-color").replace("#", "").toUpperCase();
      color = picked === "000000" ? "" : picked;
      paint();
    });
    byId("doc-pg-from")?.addEventListener("change", () => {
      fromText = kit.val("doc-pg-from") === "text";
    });
    byId("doc-pg-preview")?.addEventListener("click", (ev) => {
      const rect = ev.currentTarget?.getBoundingClientRect?.();
      if (!rect || rect.width <= 0 || rect.height <= 0) return;
      const dx = (ev.clientX - rect.left) / rect.width;
      const dy = (ev.clientY - rect.top) / rect.height;
      const dists = [["top", dy], ["bottom", 1 - dy], ["left", dx], ["right", 1 - dx]].sort((a, b) => a[1] - b[1]);
      const side = dists[0][0];
      sides[sides.has(side) ? "delete" : "add"](side);
      if (sides.size < SIDES.length) effect = "none";
      paint();
    });
    const syncSpace = () => {
      const value = Math.max(0, Math.min(31, Math.round(Number(kit.val("doc-pg-space")) || 0)));
      spaces = { top: value, bottom: value, left: value, right: value };
    };
    byId("doc-pg-space")?.addEventListener("input", syncSpace);
    byId("doc-pg-space")?.addEventListener("change", syncSpace);
    const getOptions = () => ({
      from: fromText ? "text" : "page",
      spaces: { ...spaces },
      surroundHeader,
      surroundFooter,
      alwaysInFront,
      alignBordersAndEdges,
    });
    const setOptions = (next) => {
      if (!next) return;
      if (next.from === "text" || next.from === "page") fromText = next.from === "text";
      if (typeof next.surroundHeader === "boolean") surroundHeader = next.surroundHeader;
      if (typeof next.surroundFooter === "boolean") surroundFooter = next.surroundFooter;
      if (typeof next.alwaysInFront === "boolean") alwaysInFront = next.alwaysInFront;
      if (typeof next.alignBordersAndEdges === "boolean") alignBordersAndEdges = next.alignBordersAndEdges;
      for (const side of SIDES) {
        const value = Math.round(Number(next.spaces?.[side]));
        if (Number.isFinite(value) && value >= 0 && value <= 31) spaces[side] = value;
      }
      kit.setSelect("doc-pg-from", fromText ? "text" : "page");
      kit.setVal("doc-pg-space", String(spaces.top));
      lastHiddenSpace = String(spaces.top);
    };
    const paintOptionPreview = (el, nextSpaces, nextFrom) => {
      paintPreviewEl(el, { maxArtPx: 10, marginSpaces: nextSpaces, fromText: nextFrom === "text" });
    };
    return { load, read, paint, getOptions, setOptions, paintOptionPreview };
  }

  // Sets the page border from the tab; one undo step. `border` null removes it.
  // `scope === "section"` updates only `sectionSetups[sectionIdx]` (PD-474).
  function applyBorder(env, border, scope = "whole", sectionIdx = 0) {
    host.__CONSORSOFFICE_DOC_WORD_LAYOUT__.updateMeta(env, (settings) => {
      if (scope === "section") {
        const count = Math.max(meta().sectionCountOf?.(env.editor) ?? 1, sectionIdx + 1);
        const setups = Array.isArray(settings.sectionSetups) ? settings.sectionSetups.map((s) => ({ ...s })) : [];
        while (setups.length < count) setups.push({});
        const prevBorder = settings.pageBorder ?? null;
        for (let k = 0; k < setups.length; k += 1) {
          if (k !== sectionIdx && !Object.hasOwn(setups[k], "pageBorder")) {
            setups[k].pageBorder = prevBorder;
          }
        }
        setups[sectionIdx] = { ...setups[sectionIdx], pageBorder: border ?? null };
        settings.sectionSetups = setups;
        if (sectionIdx === 0) {
          if (border) settings.pageBorder = border;
          else delete settings.pageBorder;
        }
      } else {
        if (border) settings.pageBorder = border;
        else delete settings.pageBorder;
        if (Array.isArray(settings.sectionSetups)) {
          settings.sectionSetups = settings.sectionSetups.map((s) => {
            const next = { ...s };
            delete next.pageBorder;
            return next;
          });
          if (!settings.sectionSetups.some((s) => Object.keys(s).length > 0)) delete settings.sectionSetups;
        }
      }
    });
    feedback(env, border ? (scope === "section" ? "구역 페이지 테두리 적용 완료" : "페이지 테두리 적용 완료") : "페이지 테두리를 지웠습니다");
  }

  const commands = host.__CONSORSOFFICE_DOC_WORD_COMMANDS__;
  let openColor = null;
  commands?.register("layout-page-color", (env) => {
    openColor ??= install(env);
    openColor(env);
  });

  host.__CONSORSOFFICE_DOC_PAGE_LOOK__ = { BORDER_CLASS, syncColor, showOn, createPageTab, applyBorder };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
