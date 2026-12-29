(function (host) {
  "use strict";

  // 삽입 > WordArt of the word processor window (PD-457): a gallery of styles that puts a text box (`doc-text-box.js`) with no outline
  // and no fill into the text, holding a line of text with the style's text effects. The effects are the text effects of a run that the
  // word window already has and the DOCX writer already writes (`doc-text-fx.js`, PD-430: the text fill `w14:textFill`, the outline
  // `w14:textOutline`, the shadow, the reflection and the glow), so the file keeps the object as a text box whose runs carry them.
  // The styles are the gallery of the slide window (`slide-wordart.js` `STYLES`, the values of the reference gallery's items: fill, outline,
  // shadow, reflection, glow), and its preview is the same effects drawn by the same function (`cssOf`); no style is made here.
  // Reuse (구현 원칙): (1) no library does this on the editor's DOM; (2) the slide gallery's styles and drawing, the text box, the run
  // formatter and the dialog kit; (3) the rest is plain DOM work. PD-1038: selected text is turned into WordArt and the gallery
  // has the standard 취소→확인 footer. PD-1079: the run carries the gradient fill (`w14:textFill/w14:gradFill`, `textGradient`)
  // and the text box carries the warp (`wps:bodyPr/a:prstTxWarp`, `warp`); the WordArt gallery itself still creates solid styles.

  const GALLERY = "doc-wa-gallery";
  const SAMPLE_TEXT = "여기에 텍스트 입력";
  const GALLERY_COLS = 5;
  const SIZE_HALF_PT = 80;
  const WIDTH_EMU = 520 * 9525;
  const HEIGHT_EMU = 100 * 9525;
  // Width of the preview stage used with `container-type: inline-size` on the 56px gallery tile.
  const PREVIEW_STAGE = { w: 72 };
  const QUARTER_POINTS = 4;
  const WA = () => host.__CONSORSOFFICE_SLIDE_WORDART__;

  // The run format of a style: the text color and fill (or gradient), the outline, the shadow, the reflection and the glow.
  function runFormat(style) {
    const patch = { size: SIZE_HALF_PT, bold: true, color: style.fill, tfill: style.fill };
    if (style.gradient) patch.tgrad = style.gradient;
    if (style.outline) Object.assign(patch, { toutline: style.outline.color, toutlinew: Math.max(1, Math.round(style.outline.widthPt * QUARTER_POINTS)) });
    if (style.shadow) patch.tshadow = true;
    if (style.reflection) patch.treflect = true;
    if (style.glow) patch.tglow = style.glow.color;
    return patch;
  }

  function paintGallery(document) {
    const grid = document.getElementById("doc-wa-grid");
    if (!grid || grid.children.length > 0) return;
    const icons = host.__CONSORSOFFICE_ICONS__;
    WA().STYLES.forEach((style, i) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "slide-wa-style";
      button.dataset.style = String(i);
      button.title = style.name;
      button.setAttribute("aria-label", style.name);
      button.setAttribute("aria-pressed", "false");
      const sample = document.createElement("span");
      sample.className = "slide-wa-sample";
      const iconName = `wordart-style-${i}`;
      sample.dataset.icon = iconName;
      const css = WA().cssOf(style, PREVIEW_STAGE);
      if (css.stroke) sample.style.webkitTextStroke = css.stroke;
      if (css.shadow) sample.style.textShadow = css.shadow;
      if (icons?.createIcon) sample.appendChild(icons.createIcon(document, iconName));
      const a11yText = document.createElement("span");
      a11yText.className = "visually-hidden";
      a11yText.textContent = "A";
      sample.appendChild(a11yText);
      button.appendChild(sample);
      grid.appendChild(button);
    });
  }

  function selectedRangeOf(range) {
    return {
      startContainer: range.startContainer,
      startOffset: range.startOffset,
      endContainer: range.startContainer,
      endOffset: range.startOffset,
      collapsed: true,
    };
  }

  // Selected text turned into WordArt: the selection text and a deferred delete of that text so the
  // text box insertion and the removal stay in one undo step.
  function captureSelection(env, range) {
    if (!range || range.collapsed) return null;
    const editor = env.editor;
    if (!editor || !range.startContainer || !range.endContainer || !editor.contains?.(range.startContainer) || !editor.contains?.(range.endContainer)) return null;
    const startEl = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
    if (startEl?.closest?.(".eo-textbox")) return null;
    const native = env.document.createRange?.();
    if (native && typeof native.cloneRange === "function" && typeof native.deleteContents === "function") {
      try {
        native.setStart(range.startContainer, range.startOffset);
        native.setEnd(range.endContainer, range.endOffset);
        const text = native.toString();
        if (!text) return null;
        const del = native.cloneRange();
        return { text, insertRange: selectedRangeOf(range), delete: () => del.deleteContents() };
      } catch {
        return null;
      }
    }
    const R = host.__CONSORSOFFICE_DOC_RUNS__;
    const isolated = R?.isolateRangeText?.(editor, range);
    if (!isolated || !isolated.texts?.length) return null;
    const text = isolated.texts.map((t) => String(t.data ?? t.nodeValue ?? "")).join("");
    if (!text) return null;
    const first = isolated.texts[0];
    return {
      text,
      insertRange: { startContainer: first, startOffset: 0, endContainer: first, endOffset: 0, collapsed: true },
      delete: () => {
        for (const t of isolated.texts) t.parentNode?.removeChild?.(t);
      },
    };
  }

  // The text box of the style `index` at `range` (the caret when the gallery was opened). `selection`
  // replaces the selected text with the WordArt text.
  function insertStyled(env, index, range, selection = null) {
    const style = WA().STYLES[index];
    if (!style) return false;
    const R = host.__CONSORSOFFICE_DOC_RUNS__;
    const text = selection?.text || SAMPLE_TEXT;
    return Boolean(
      host.__CONSORSOFFICE_DOC_TEXT_BOX__.insertBox(env, {
        range,
        widthEmu: WIDTH_EMU,
        heightEmu: HEIGHT_EMU,
        border: false,
        fill(paragraph) {
          if (typeof selection?.delete === "function") {
            try {
              selection.delete();
            } catch {
              // The saved selection may already be detached by an edit; the box still goes in.
            }
          }
          paragraph.replaceChildren(env.document.createTextNode(text));
          paragraph.style.textAlign = "center";
          const range = env.document.createRange();
          range.setStart(paragraph, 0);
          range.setEnd(paragraph, paragraph.childNodes.length);
          R.applyFormat(env.editor, range, runFormat(style));
        },
      })
    );
  }

  function moveGridFocus(grid, ev) {
    const tiles = Array.from(grid.querySelectorAll(".slide-wa-style"));
    const at = tiles.indexOf(ev.target);
    if (at < 0) return;
    let next = -1;
    if (ev.key === "ArrowRight") next = Math.min(tiles.length - 1, at + 1);
    else if (ev.key === "ArrowLeft") next = Math.max(0, at - 1);
    else if (ev.key === "ArrowDown") next = Math.min(tiles.length - 1, at + GALLERY_COLS);
    else if (ev.key === "ArrowUp") next = Math.max(0, at - GALLERY_COLS);
    else if (ev.key === "Home") next = 0;
    else if (ev.key === "End") next = tiles.length - 1;
    else return;
    ev.preventDefault?.();
    tiles[next]?.focus?.();
  }

  function install(env0) {
    let env = env0;
    let range = null;
    let selection = null;
    let selectedStyle = 0;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(env0.document);
    const dialog = env0.document.getElementById(GALLERY);
    const syncSelected = () => {
      const grid = env0.document.getElementById("doc-wa-grid");
      if (!grid) return;
      for (const tile of grid.querySelectorAll(".slide-wa-style")) {
        const on = Number(tile.dataset.style) === selectedStyle;
        tile.classList.toggle("active", on);
        tile.setAttribute("aria-pressed", on ? "true" : "false");
      }
    };
    const closeGallery = () => {
      selection = null;
      kit.closeDialog(GALLERY);
    };
    env0.document.getElementById("doc-wa-grid")?.addEventListener("click", (ev) => {
      const button = ev.target?.closest?.(".slide-wa-style");
      if (!button) return;
      const index = Number(button.dataset.style);
      if (!Number.isInteger(index)) return;
      selectedStyle = index;
      syncSelected();
    });
    env0.document.getElementById("doc-wa-grid")?.addEventListener("dblclick", (ev) => {
      const button = ev.target?.closest?.(".slide-wa-style");
      if (!button) return;
      const index = Number(button.dataset.style);
      if (!Number.isInteger(index)) return;
      selectedStyle = index;
      syncSelected();
      env0.document.getElementById("btn-doc-wa-ok")?.click?.();
    });
    env0.document.getElementById("doc-wa-grid")?.addEventListener("keydown", (ev) => {
      moveGridFocus(ev.currentTarget, ev);
    });
    env0.document.getElementById("btn-doc-wa-ok")?.addEventListener("click", () => {
      const index = selectedStyle;
      const at = range;
      const picked = selection;
      closeGallery();
      if (insertStyled(env, index, at, picked)) {
        const feedback = env.document.getElementById("status-command-feedback");
        if (feedback) feedback.textContent = "WordArt 삽입 완료";
      }
    });
    dialog?.querySelectorAll?.("[data-dialog-close]")?.forEach((btn) => {
      btn.addEventListener("click", closeGallery);
    });
    dialog?.addEventListener("click", (ev) => {
      if (ev.target === dialog) closeGallery();
    });
    host.__CONSORSOFFICE_DOC_WORD_COMMANDS__.register("insert-wordart", (e) => {
      env = e;
      const current = e.runs.currentRange();
      selection = current ? captureSelection(e, current) : null;
      range = selection?.insertRange ?? (current ? {
        startContainer: current.startContainer,
        startOffset: current.startOffset,
        endContainer: current.endContainer,
        endOffset: current.endOffset,
        collapsed: Boolean(current.collapsed),
      } : null);
      selectedStyle = 0;
      paintGallery(e.document);
      syncSelected();
      kit.openDialog(GALLERY);
      e.document.getElementById("doc-wa-grid")?.firstElementChild?.focus?.();
    });
    env0.document.addEventListener("keydown", (ev) => {
      if (ev.key !== "Escape" || ev.defaultPrevented) return;
      if (!env0.document.getElementById(GALLERY)?.open) return;
      ev.preventDefault?.();
      closeGallery();
    });
  }

  let installed = false;
  host.__CONSORSOFFICE_DOC_WORD_COMMANDS__?.register("insert-wordart", (env) => {
    if (!installed) {
      installed = true;
      install(env);
    }
    host.__CONSORSOFFICE_DOC_WORD_COMMANDS__.run("insert-wordart", env);
  });

  host.__CONSORSOFFICE_DOC_WORDART__ = { runFormat, insertStyled, SAMPLE_TEXT };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
