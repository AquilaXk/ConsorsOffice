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
  // Not carried: art borders and options that surround the header and footer. Per-section page borders (`이 구역`)
  // ride in `eoWordMeta.sectionSetups` (`PD-474`). PD-1038 adds the `색 선택 대화 상자` opened by `다른 색…` (self-constructed
  // RGB/HEX; the reference capture of the dialog is missing) and keeps the fill-effects tabs absent because the page frame
  // (`rich_page_frame.rs`) stores only a solid color and a picture fill.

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

  // The box of the page border on `page`; `geo` is the page layout's (`pad*` are the margins in px), needed for the border
  // measured from the text. A page with no layout shows no border measured from the text.
  function showOn(document, page, border, geo) {
    if (!border || (border.fromText && !geo)) return;
    const box = document.createElement("div");
    box.className = BORDER_CLASS;
    box.setAttribute("aria-hidden", "true");
    box.dataset.eoEffect = border.effect;
    const pad = geo && { top: geo.padTop, right: geo.padRight, bottom: geo.padBottom, left: geo.padLeft };
    for (const side of SIDES) {
      const line = border[side];
      if (line) box.style["border" + cap(side)] = blocks().borderCss(line);
      const space = (line?.space ?? 0) * PX_PER_PT;
      const offset = border.fromText ? Math.max(0, pad[side] - space - (line ? widthPx(line) : 0)) : space;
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
    const paintChip = (hex) => byId("doc-pc-color-host")?.querySelector(".dialog-swatch-chip")?.style.setProperty("--dialog-swatch", hex ? "#" + hex : "");
    const syncNoneButton = () => byId("btn-doc-pc-none")?.setAttribute("aria-pressed", String(!chosen));
    const choose = (pickedColor) => {
      chosen = /^#[0-9a-f]{6}$/i.test(pickedColor) ? pickedColor.slice(1).toUpperCase() : "";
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
    let colorDialogBound = false;
    let colorDialogReturn = null;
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
        choose("#" + hex);
        const input = colorDialogReturn;
        if (input) input.value = "#" + hex.toLowerCase();
        kit.closeDialog("doc-color-select-dialog");
      });
    };
    const openColorDialog = (input) => {
      colorDialogReturn = input || null;
      kit.openDialog("doc-color-select-dialog");
      bindColorDialog();
      const start = chosen || parseHex(input?.value) || "FFFFFF";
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
    const syncDialog = () => {
      const isPicture = mode === "picture";
      const colorRow = byId("doc-pc-color-row");
      const pictureRow = byId("doc-pc-picture-row");
      const nameRow = byId("doc-pc-picture-name-row");
      const previewRow = byId("doc-pc-preview-row");
      if (colorRow) colorRow.hidden = isPicture;
      if (pictureRow) pictureRow.hidden = !isPicture;
      if (nameRow) nameRow.hidden = !isPicture;
      if (previewRow) previewRow.hidden = !isPicture;
      const name = byId("doc-pc-file-name");
      if (name) name.textContent = picked ? picked.name || "선택된 그림" : "선택된 그림 없음";
      const preview = byId("doc-pc-preview");
      if (preview) {
        const url = isPicture && picked?.id ? imageUrl(picked.id) : "";
        preview.style.backgroundImage = url ? 'url("' + url + '")' : "";
        preview.hidden = !url;
      }
    };
    const setMode = (next) => {
      mode = next === "picture" ? "picture" : "solid";
      const select = byId("doc-pc-mode");
      if (select && select.value !== mode) select.value = mode;
      for (const tab of modeTabs()) {
        const on = tab.dataset.pcTab === mode;
        tab.classList.toggle("active", on);
        tab.setAttribute("aria-selected", String(on));
        tab.tabIndex = on ? 0 : -1;
      }
      const solidPane = byId("doc-pc-pane-solid");
      const picturePane = byId("doc-pc-pane-picture");
      if (solidPane) solidPane.hidden = mode === "picture";
      if (picturePane) picturePane.hidden = mode !== "picture";
      syncDialog();
    };
    const pickFile = async (file) => {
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
        picked = { id, alt: "", name: file.name || "선택한 그림" };
        setMode("picture");
        setStatus("");
      } catch (err) {
        setStatus(err?.message || "그림 파일을 읽지 못했습니다");
      }
    };
    host.__CONSORSOFFICE_COLOR_PICKER__?.setupColorPicker(byId("doc-pc-color-host"), choose, {
      clear: true,
      clearLabel: "색 없음",
      themeColors: () => themeColors(env?.editor),
      onMoreColors: openColorDialog,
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
    byId("doc-pc-file-input")?.addEventListener("change", (ev) => {
      const input = ev.target || byId("doc-pc-file-input");
      const file = input?.files?.[0];
      void pickFile(file).finally(() => {
        if (input) input.value = "";
      });
    });
    byId("btn-doc-pc-ok")?.addEventListener("click", () => {
      const isPicture = mode === "picture";
      const changed = host.__CONSORSOFFICE_DOC_WORD_LAYOUT__.updateMeta(env, (settings) => {
        if (isPicture) {
          if (picked?.id) settings.pageImage = { id: picked.id, alt: picked.alt || "" };
          else delete settings.pageImage;
          return;
        }
        delete settings.pageImage;
        if (chosen) settings.pageColor = chosen;
        else delete settings.pageColor;
      });
      kit.closeDialog("doc-page-color-dialog");
      if (isPicture) feedback(env, picked?.id ? "페이지 그림 적용 완료" : "페이지 그림을 지웠습니다");
      else feedback(env, chosen ? "페이지 색 적용 완료" : changed ? "페이지 색을 지웠습니다" : "페이지 색이 그대로입니다");
    });
    return (e) => {
      env = e;
      const settings = meta().readWordMeta(e.editor.dataset.eoWordMeta);
      chosen = settings.pageColor ?? "";
      picked = settings.pageImage?.id ? { id: settings.pageImage.id, alt: settings.pageImage.alt || "", name: "선택된 그림" } : null;
      const nextMode = picked ? "picture" : "solid";
      const select = byId("doc-pc-mode");
      if (select) select.value = nextMode;
      setMode(nextMode);
      kit.setVal("doc-pc-color", chosen ? "#" + chosen.toLowerCase() : "#ffffff");
      paintChip(chosen);
      syncNoneButton();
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
    let fromText = false;
    let spaces = { top: DEFAULT_SPACE_PT, bottom: DEFAULT_SPACE_PT, left: DEFAULT_SPACE_PT, right: DEFAULT_SPACE_PT };
    let lastHiddenSpace = String(DEFAULT_SPACE_PT);

    const lineOf = (side) => ({ style, eighths, color, space: spaces[side] ?? DEFAULT_SPACE_PT });
    const spaceOk = () => {
      const space = Math.round(Number(kit.val("doc-pg-space")));
      return Number.isFinite(space) && space >= 0 && space <= 31;
    };

    function paint() {
      const preview = byId("doc-pg-preview");
      if (preview) {
        const line = { ...lineOf("top"), space: 0, color };
        for (const side of SIDES) preview.style["border" + cap(side)] = sides.has(side) ? blocks().borderCss(line) : "";
        preview.dataset.eoEffect = effect;
      }
      const preset = sides.size === 0 ? "none" : sides.size === SIDES.length && effect === "none" ? "box" : sides.size === SIDES.length ? effect : "custom";
      for (const btn of all("[data-pg-preset]")) btn.setAttribute("aria-pressed", String(btn.dataset.pgPreset === preset));
      for (const btn of all("[data-pg-side]")) btn.setAttribute("aria-pressed", String(sides.has(btn.dataset.pgSide)));
      const styleSelect = byId("doc-pg-style");
      if (styleSelect && styleSelect.value !== style) styleSelect.value = style;
    }

    function load(border, scope = "whole") {
      const first = border && SIDES.map((s) => border[s]).find(Boolean);
      sides = new Set(border ? SIDES.filter((s) => border[s]) : []);
      effect = border?.effect ?? "none";
      style = first?.style ?? "single";
      eighths = first?.eighths ?? 4;
      color = first?.color ?? "";
      fromText = Boolean(border?.fromText);
      const fallback = first?.space ?? DEFAULT_SPACE_PT;
      spaces = Object.fromEntries(SIDES.map((s) => [s, border?.[s]?.space ?? fallback]));
      kit.setVal("doc-pg-color", "#" + (color || "000000").toLowerCase());
      kit.setVal("doc-pg-style", style);
      kit.setSelect("doc-pg-width", String(eighths));
      kit.setSelect("doc-pg-from", fromText ? "text" : "page");
      kit.setVal("doc-pg-space", String(spaces.top));
      lastHiddenSpace = String(spaces.top);
      kit.setSelect("doc-pg-apply-to", scope === "section" ? "section" : "whole");
      paint();
    }

    // The border the controls make: `{ border, scope }` (null for none), or `{ error }`.
    function read() {
      const scope = kit.val("doc-pg-apply-to") === "section" ? "section" : "whole";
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
      eighths = Number(kit.val("doc-pg-width")) || 4;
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
    const syncSpace = () => {
      const value = Math.max(0, Math.min(31, Math.round(Number(kit.val("doc-pg-space")) || 0)));
      spaces = { top: value, bottom: value, left: value, right: value };
    };
    byId("doc-pg-space")?.addEventListener("input", syncSpace);
    byId("doc-pg-space")?.addEventListener("change", syncSpace);
    const getOptions = () => ({ from: fromText ? "text" : "page", spaces: { ...spaces } });
    const setOptions = (next) => {
      if (!next) return;
      if (next.from === "text" || next.from === "page") fromText = next.from === "text";
      for (const side of SIDES) {
        const value = Math.round(Number(next.spaces?.[side]));
        if (Number.isFinite(value) && value >= 0 && value <= 31) spaces[side] = value;
      }
      kit.setSelect("doc-pg-from", fromText ? "text" : "page");
      kit.setVal("doc-pg-space", String(spaces.top));
      lastHiddenSpace = String(spaces.top);
    };
    return { load, read, paint, getOptions, setOptions };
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
