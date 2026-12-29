(function (host) {
  "use strict";

  // 서식 > 테두리 및 음영… (`ECMA-376-1` §17.3.1.24 `w:pBdr` / §17.3.1.31 `w:shd`, `PD-401` / `PD-415` / `PD-591`):
  // renders paragraph borders as CSS edge borders (`data-eo-border`) and fill shading (`data-eo-shade`),
  // preserving standard border widths in eighths of a point and side offsets in pt.

  const WIDTHS = [2, 4, 6, 8, 12, 18, 24, 36, 48];
  const SIDES = ["top", "bottom", "left", "right"];
  const blocks = () => host.__CONSORSOFFICE_DOC_WORD_BLOCKS__;
  const styles = () => host.__CONSORSOFFICE_BORDER_STYLES__;
  const feedback = (env, text) => {
    const el = env.document.getElementById("status-command-feedback");
    if (el) el.textContent = text;
  };

  function populatePatterns(document) {
    const bs = styles();
    const select = document.getElementById("doc-pb-pattern");
    if (!select || !bs || select.querySelectorAll("option").length > 1) return;
    select.replaceChildren();
    for (const [value, label] of bs.FILL_PATTERNS) {
      const opt = document.createElement("option");
      opt.value = value;
      opt.textContent = label;
      select.appendChild(opt);
    }
  }

  function install(env0) {
    const document = env0.document;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
    const byId = (id) => document.getElementById(id);
    let env = env0;
    let targets = [];
    let sides = new Set();
    let style = "single";
    let eighths = 4;
    let color = "000000";
    let shade = "";
    let pattern = "none";
    let patternColor = "000000";
    let spaces = { top: 1, bottom: 1, left: 1, right: 1 };
    let presetMode = "none";
    let activeTab = "border";
    let styleCommit = null;
    const pageTab = host.__CONSORSOFFICE_DOC_PAGE_LOOK__.createPageTab(document);
    populatePatterns(document);

    const shadeOf = () => (kit.checked("doc-pb-shade-on") ? kit.val("doc-pb-shade").replace("#", "").toUpperCase() : "");
    const paintShade = (preview) => {
      if (!preview) return;
      preview.style.backgroundColor = shade ? "#" + shade : "";
      const bs = styles();
      preview.style.backgroundImage = shade && pattern !== "none" && bs?.fillPatternCss ? bs.fillPatternCss(pattern, patternColor) : "";
    };
    function paint() {
      const preview = byId("doc-pb-preview");
      if (preview) {
        const line = { style, eighths, color: color === "000000" ? "" : color, space: spaces.top };
        for (const side of SIDES) preview.style["border" + side[0].toUpperCase() + side.slice(1)] = sides.has(side) ? blocks().borderCss(line) : "";
        paintShade(preview);
      }
      const state = presetMode || (sides.size === 0 ? "none" : sides.size === SIDES.length ? "box" : "custom");
      for (const btn of document.querySelectorAll("#doc-para-border-dialog [data-pb-preset]")) btn.setAttribute("aria-pressed", String(btn.dataset.pbPreset === state));
      for (const btn of document.querySelectorAll("#doc-para-border-dialog [data-pb-side]")) btn.setAttribute("aria-pressed", String(sides.has(btn.dataset.pbSide)));
      const styleSelect = byId("doc-pb-style");
      if (styleSelect && styleSelect.value !== style) styleSelect.value = style;
      const shadePreview = byId("doc-pb-shade-sample");
      if (shadePreview) paintShade(shadePreview);
    }
    const showPane = (name) => {
      activeTab = name;
      for (const tab of document.querySelectorAll("#doc-para-border-dialog [data-pb-tab]")) {
        const on = tab.dataset.pbTab === name;
        tab.classList.toggle("active", on);
        tab.setAttribute("aria-selected", String(on));
      }
      for (const pane of document.querySelectorAll("#doc-para-border-dialog [data-pb-pane]")) pane.hidden = pane.dataset.pbPane !== name;
    };
    const syncSpaceInput = () => { if (byId("doc-pb-space")) byId("doc-pb-space").value = String(spaces.top); };

    let activeSectionIdx = 0;
    function open(tab = "border") {
      styleCommit = null;
      const pageTabBtn = document.querySelector('#doc-para-border-dialog [data-pb-tab="page"]');
      if (pageTabBtn) pageTabBtn.hidden = false;
      const range = env.runs.currentRange();
      targets = range ? host.__CONSORSOFFICE_DOC_RUNS__.blocksInRange(env.editor, range).filter((b) => /^(P|H[1-6]|LI)$/.test(b.tagName)) : [];
      if (targets.length === 0 && tab !== "page") return feedback(env, "테두리를 넣을 문단 안에 커서를 놓으세요");
      const docMeta = host.__CONSORSOFFICE_SAVE_DOC_META__;
      activeSectionIdx = docMeta.sectionIndexOfCaret?.(env.editor) ?? 0;
      const wordMeta = docMeta.readWordMeta(env.editor.dataset.eoWordMeta);
      const secEntry = wordMeta.sectionSetups?.[activeSectionIdx];
      const hasSectionBorder = Boolean(secEntry && Object.hasOwn(secEntry, "pageBorder"));
      const activeBorder = hasSectionBorder ? secEntry.pageBorder : (wordMeta.pageBorder ?? null);
      pageTab.load(activeBorder, hasSectionBorder || activeSectionIdx > 0 ? "section" : "whole");
      const first = blocks().decodeBorders(targets[0]?.dataset.eoBorder);
      sides = new Set(SIDES.filter((s) => first[s]));
      const any = first[[...sides][0]];
      style = any?.style ?? "single";
      eighths = any?.eighths ?? 4;
      color = any?.color || "000000";
      spaces = Object.fromEntries(SIDES.map((s) => [s, first[s]?.space ?? any?.space ?? 1]));
      presetMode = sides.size === 0 ? "none" : sides.size === SIDES.length ? "box" : "custom";
      shade = /^[0-9A-F]{6}$/.test(targets[0]?.dataset.eoShade ?? "") ? targets[0].dataset.eoShade : "";
      pattern = targets[0]?.dataset.eoShadePattern || "none";
      patternColor = targets[0]?.dataset.eoShadePatternColor || "000000";
      kit.setVal("doc-pb-color", "#" + color.toLowerCase());
      kit.setVal("doc-pb-style", style);
      kit.setSelect("doc-pb-width", String(eighths));
      kit.setVal("doc-pb-space", String(spaces.top));
      kit.setChecked("doc-pb-shade-on", shade !== "");
      kit.setVal("doc-pb-shade", "#" + (shade || "FFFF00").toLowerCase());
      kit.setVal("doc-pb-pattern", pattern);
      kit.setVal("doc-pb-pattern-color", "#" + patternColor.toLowerCase());
      kit.note("doc-pb-status", "");
      showPane(tab);
      paint();
      kit.openDialog("doc-para-border-dialog");
    }

    function applyPage() {
      const made = pageTab.read();
      if (made.error) return kit.note("doc-pb-status", made.error);
      host.__CONSORSOFFICE_DOC_PAGE_LOOK__.applyBorder(env, made.border, made.scope, activeSectionIdx);
      kit.closeDialog("doc-para-border-dialog");
    }

    function apply() {
      if (activeTab === "page") return applyPage();
      if (targets.length === 0 && !styleCommit) return kit.note("doc-pb-status", "테두리를 넣을 문단 안에 커서를 놓으세요");
      const bad = SIDES.some((side) => !(spaces[side] >= 0 && spaces[side] <= 31));
      if (bad) return kit.note("doc-pb-status", "텍스트와의 간격은 0에서 31pt 사이여야 합니다");
      kit.note("doc-pb-status", "");
      const makeLine = (side) => ({ style, eighths, color: color === "000000" ? "" : color, space: spaces[side] });
      const borders = Object.fromEntries(SIDES.filter((s) => sides.has(s)).map((s) => [s, makeLine(s)]));
      const fill = shadeOf();
      const patternOn = fill && pattern !== "none" ? pattern : "none";
      if (styleCommit) {
        const commit = styleCommit;
        styleCommit = null;
        kit.closeDialog("doc-para-border-dialog");
        commit({ border: Object.keys(borders).length > 0 ? borders : null, shade: fill || "" });
        return;
      }
      env.runs.withUndo(() => {
        for (const p of targets) {
          blocks().showLook(p.style, p.dataset, { borders, shade: fill, shadePattern: patternOn, shadePatternColor: patternColor, tabs: blocks().decodeTabs(p.dataset.eoTabs) });
        }
        return { changed: true };
      });
      kit.closeDialog("doc-para-border-dialog");
      const name = "테두리 및 음영";
      feedback(env, Object.keys(borders).length > 0 || fill ? name + " 적용 완료" : name + "을 지웠습니다");
    }

    for (const tab of document.querySelectorAll("#doc-para-border-dialog [data-pb-tab]")) tab.addEventListener("click", () => showPane(tab.dataset.pbTab));
    for (const btn of document.querySelectorAll("#doc-para-border-dialog [data-pb-side]")) {
      btn.addEventListener("click", () => {
        sides[sides.has(btn.dataset.pbSide) ? "delete" : "add"](btn.dataset.pbSide);
        presetMode = sides.size === 0 ? "none" : "custom";
        paint();
      });
    }
    for (const btn of document.querySelectorAll("#doc-para-border-dialog [data-pb-preset]")) {
      btn.addEventListener("click", () => {
        const name = btn.dataset.pbPreset;
        if (name === "custom") { presetMode = "custom"; paint(); return; }
        sides = new Set(name === "none" ? [] : SIDES);
        presetMode = name;
        paint();
      });
    }
    byId("doc-pb-style")?.addEventListener("change", () => { style = kit.val("doc-pb-style") || "single"; paint(); });
    byId("doc-pb-width")?.addEventListener("change", () => { eighths = Number(kit.val("doc-pb-width")) || 4; paint(); });
    byId("doc-pb-color")?.addEventListener("input", () => { color = kit.val("doc-pb-color").replace("#", "").toUpperCase(); paint(); });
    byId("doc-pb-color")?.addEventListener("change", () => { color = kit.val("doc-pb-color").replace("#", "").toUpperCase(); paint(); });
    byId("doc-pb-shade")?.addEventListener("input", () => {
      shade = kit.val("doc-pb-shade").replace("#", "").toUpperCase();
      kit.setChecked("doc-pb-shade-on", true);
      paint();
    });
    byId("doc-pb-shade")?.addEventListener("change", () => {
      shade = kit.val("doc-pb-shade").replace("#", "").toUpperCase();
      kit.setChecked("doc-pb-shade-on", true);
      paint();
    });
    byId("doc-pb-shade-on")?.addEventListener("change", () => {
      shade = kit.checked("doc-pb-shade-on") ? kit.val("doc-pb-shade").replace("#", "").toUpperCase() : "";
      paint();
    });
    byId("doc-pb-pattern")?.addEventListener("change", () => { pattern = kit.val("doc-pb-pattern") || "none"; paint(); });
    byId("doc-pb-pattern-color")?.addEventListener("input", () => { patternColor = kit.val("doc-pb-pattern-color").replace("#", "").toUpperCase(); paint(); });
    byId("doc-pb-pattern-color")?.addEventListener("change", () => { patternColor = kit.val("doc-pb-pattern-color").replace("#", "").toUpperCase(); paint(); });

    const paintSwatch = (hostId, hex) => byId(hostId)?.querySelector?.(".dialog-swatch-chip")?.style?.setProperty("--dialog-swatch", hex ? "#" + hex : "");
    const picker = host.__CONSORSOFFICE_COLOR_PICKER__;
    picker?.setupColorPicker(byId("doc-pb-shade-host"), (picked) => {
      if (picked === "") {
        shade = "";
        kit.setChecked("doc-pb-shade-on", false);
        paintSwatch("doc-pb-shade-host", "");
      } else {
        shade = picked.replace("#", "").toUpperCase();
        kit.setVal("doc-pb-shade", "#" + shade.toLowerCase());
        kit.setChecked("doc-pb-shade-on", true);
        paintSwatch("doc-pb-shade-host", shade);
      }
      paint();
    }, { clear: true, clearLabel: "채우기 없음" });
    picker?.setupColorPicker(byId("doc-pb-pattern-color-host"), (picked) => {
      patternColor = picked ? picked.replace("#", "").toUpperCase() : "000000";
      paintSwatch("doc-pb-pattern-color-host", picked ? patternColor : "");
      paint();
    }, { clear: true, clearLabel: "자동" });

    // Paragraph border option dialog: four side distances in pt + live preview (PD-1102).
    const paintParaOptionPreview = () => {
      const preview = byId("doc-po-preview");
      if (!preview) return;
      const line = { style, eighths, color: color === "000000" ? "" : color, space: spaces.top };
      for (const side of SIDES) preview.style["border" + side[0].toUpperCase() + side.slice(1)] = sides.has(side) ? blocks().borderCss(line) : "";
      paintShade(preview);
      const padPx = (id) => Math.max(2, Math.min(18, Math.round((Number(byId(id)?.value) || 0) * 0.55))) + "px";
      preview.style.padding = `${padPx("doc-po-top")} ${padPx("doc-po-right")} ${padPx("doc-po-bottom")} ${padPx("doc-po-left")}`;
    };
    byId("doc-pb-preview")?.addEventListener("click", (ev) => {
      const rect = ev.currentTarget?.getBoundingClientRect?.();
      if (!rect || rect.width <= 0 || rect.height <= 0) return;
      const dx = (ev.clientX - rect.left) / rect.width;
      const dy = (ev.clientY - rect.top) / rect.height;
      const dists = [["top", dy], ["bottom", 1 - dy], ["left", dx], ["right", 1 - dx]].sort((a, b) => a[1] - b[1]);
      const side = dists[0][0];
      sides[sides.has(side) ? "delete" : "add"](side);
      presetMode = sides.size === 0 ? "none" : "custom";
      paint();
    });
    const openParaOptions = () => {
      const dlg = kit.openDialog("doc-para-option-dialog");
      if (!dlg) return;
      for (const side of SIDES) {
        const input = byId("doc-po-" + side);
        if (input) input.value = String(spaces[side]);
      }
      paintParaOptionPreview();
    };
    for (const side of SIDES) {
      byId("doc-po-" + side)?.addEventListener("input", paintParaOptionPreview);
      byId("doc-po-" + side)?.addEventListener("change", paintParaOptionPreview);
    }
    byId("doc-pb-options-toggle")?.addEventListener("click", openParaOptions);
    byId("btn-doc-po-ok")?.addEventListener("click", () => {
      let ok = true;
      const next = {};
      for (const side of SIDES) {
        const n = Number(byId("doc-po-" + side)?.value);
        if (!(Number.isInteger(n) && n >= 0 && n <= 31)) ok = false;
        next[side] = n;
      }
      if (!ok) return;
      spaces = next;
      syncSpaceInput();
      kit.closeDialog("doc-para-option-dialog");
      paint();
    });
    byId("doc-para-option-dialog")?.querySelectorAll?.("[data-dialog-close]").forEach((b) => b.addEventListener("click", () => kit.closeDialog("doc-para-option-dialog")));

    // Page border option dialog: margins (pt), 기준, all 4 reference options + live preview (PD-1102).
    const paintPageOptionPreview = () => {
      const preview = byId("doc-pgo-preview");
      if (!preview) return;
      const curSpaces = {};
      for (const side of ["top", "bottom", "left", "right"]) {
        const n = Number(byId("doc-pgo-" + side)?.value);
        curSpaces[side] = Number.isFinite(n) ? Math.max(0, Math.min(31, n)) : 24;
      }
      const curFrom = byId("doc-pgo-from")?.value === "text" ? "text" : "page";
      pageTab.paintOptionPreview?.(preview, curSpaces, curFrom);
    };
    const syncPageOptionChecks = () => {
      const isText = byId("doc-pgo-from")?.value === "text";
      for (const id of ["doc-pgo-align", "doc-pgo-header", "doc-pgo-footer"]) {
        const box = byId(id);
        if (box) box.disabled = !isText;
      }
      const front = byId("doc-pgo-front");
      if (front) front.disabled = false;
      paintPageOptionPreview();
    };
    const openPageOptions = () => {
      const dlg = kit.openDialog("doc-page-border-option-dialog");
      if (!dlg) return;
      const opts = pageTab.getOptions();
      for (const side of ["top", "bottom", "left", "right"]) {
        const input = byId("doc-pgo-" + side);
        if (input) input.value = String(opts.spaces[side]);
      }
      const from = byId("doc-pgo-from");
      if (from) from.value = opts.from;
      const align = byId("doc-pgo-align");
      if (align) align.checked = opts.alignBordersAndEdges === true;
      const front = byId("doc-pgo-front");
      if (front) front.checked = opts.alwaysInFront !== false;
      const hdr = byId("doc-pgo-header");
      if (hdr) hdr.checked = opts.surroundHeader !== false;
      const ftr = byId("doc-pgo-footer");
      if (ftr) ftr.checked = opts.surroundFooter !== false;
      syncPageOptionChecks();
    };
    byId("doc-pgo-from")?.addEventListener("change", syncPageOptionChecks);
    for (const side of ["top", "bottom", "left", "right"]) {
      byId("doc-pgo-" + side)?.addEventListener("input", paintPageOptionPreview);
      byId("doc-pgo-" + side)?.addEventListener("change", paintPageOptionPreview);
    }
    byId("doc-pg-options-toggle")?.addEventListener("click", openPageOptions);
    byId("doc-pgo-ok")?.addEventListener("click", () => {
      const nextSpaces = {};
      let ok = true;
      for (const side of ["top", "bottom", "left", "right"]) {
        const n = Number(byId("doc-pgo-" + side)?.value);
        if (!(Number.isInteger(n) && n >= 0 && n <= 31)) ok = false;
        nextSpaces[side] = n;
      }
      if (!ok) return;
      const from = byId("doc-pgo-from")?.value === "text" ? "text" : "page";
      const alignBordersAndEdges = byId("doc-pgo-align") ? Boolean(byId("doc-pgo-align").checked) : false;
      const alwaysInFront = byId("doc-pgo-front") ? Boolean(byId("doc-pgo-front").checked) : true;
      const surroundHeader = byId("doc-pgo-header") ? Boolean(byId("doc-pgo-header").checked) : true;
      const surroundFooter = byId("doc-pgo-footer") ? Boolean(byId("doc-pgo-footer").checked) : true;
      pageTab.setOptions({ from, spaces: nextSpaces, surroundHeader, surroundFooter, alwaysInFront, alignBordersAndEdges });
      kit.closeDialog("doc-page-border-option-dialog");
      pageTab.paint();
    });
    byId("doc-page-border-option-dialog")?.querySelectorAll?.("[data-dialog-close]").forEach((b) => b.addEventListener("click", () => kit.closeDialog("doc-page-border-option-dialog")));

    byId("btn-doc-pb-ok")?.addEventListener("click", apply);
    host.__CONSORSOFFICE_DOC_WORD_COMMANDS__.register("format-borders", (e) => ((env = e), open("border")));
    host.__CONSORSOFFICE_DOC_WORD_COMMANDS__.register("layout-page-border", (e) => ((env = e), open("page")));
    return {
      open,
      openForStyle(e, def, commit) {
        env = e;
        styleCommit = commit;
        targets = [];
        const pageTabBtn = document.querySelector('#doc-para-border-dialog [data-pb-tab="page"]');
        if (pageTabBtn) pageTabBtn.hidden = true;
        const first = blocks().cleanStyleBorders?.(def?.border) ?? def?.border ?? {};
        sides = new Set(SIDES.filter((s) => first[s]));
        const any = first[[...sides][0]];
        style = any?.style ?? "single";
        eighths = any?.eighths ?? 4;
        color = any?.color || "000000";
        spaces = Object.fromEntries(SIDES.map((s) => [s, first[s]?.space ?? any?.space ?? 1]));
        presetMode = sides.size === 0 ? "none" : sides.size === SIDES.length ? "box" : "custom";
        shade = /^[0-9A-F]{6}$/.test(def?.shade ?? "") ? def.shade : "";
        pattern = "none";
        patternColor = "000000";
        kit.setVal("doc-pb-color", "#" + color.toLowerCase());
        kit.setVal("doc-pb-style", style);
        kit.setSelect("doc-pb-width", String(eighths));
        kit.setVal("doc-pb-space", String(spaces.top));
        kit.setChecked("doc-pb-shade-on", shade !== "");
        kit.setVal("doc-pb-shade", "#" + (shade || "FFFF00").toLowerCase());
        kit.setVal("doc-pb-pattern", "none");
        kit.setVal("doc-pb-pattern-color", "#000000");
        kit.note("doc-pb-status", "");
        showPane("border");
        paint();
        kit.openDialog("doc-para-border-dialog");
      },
    };
  }

  const commands = host.__CONSORSOFFICE_DOC_WORD_COMMANDS__;
  let installed = null;
  const ensureInstalled = (env) => {
    if (!installed) installed = install(env);
    return installed;
  };
  // The dialog is built on first use by either command, which then runs again with its own handler.
  for (const cmd of ["format-borders", "layout-page-border"]) {
    commands?.register(cmd, (env) => {
      ensureInstalled(env);
      commands.run(cmd, env);
    });
  }
  function applyLook(env, look) {
    const range = env.runs?.currentRange?.();
    const targets = range
      ? host.__CONSORSOFFICE_DOC_RUNS__.blocksInRange(env.editor, range).filter((b) => /^(P|H[1-6]|LI)$/.test(b.tagName))
      : [];
    if (targets.length === 0) return feedback(env, "서식을 적용할 문단 안에 커서를 놓으세요"), false;
    env.runs.withUndo(() => {
      for (const p of targets) {
        const oldBorders = blocks().decodeBorders(p.dataset.eoBorder);
        const oldShade = /^[0-9A-F]{6}$/.test(p.dataset.eoShade ?? "") ? p.dataset.eoShade : "";
        blocks().showLook(p.style, p.dataset, {
          borders: look.borders !== undefined ? look.borders : oldBorders,
          shade: look.shade !== undefined ? look.shade : oldShade,
          shadePattern: look.shade === "" ? "none" : (p.dataset.eoShadePattern || "none"),
          shadePatternColor: p.dataset.eoShadePatternColor || "000000",
          tabs: blocks().decodeTabs(p.dataset.eoTabs),
        });
      }
      return { changed: true };
    });
    feedback(env, "단락 서식 적용 완료");
    return true;
  }

  host.__CONSORSOFFICE_DOC_PARA_BORDER__ = {
    WIDTHS, applyLook,
    openForStyle: (env, def, commit) => ensureInstalled(env).openForStyle(env, def, commit),
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
