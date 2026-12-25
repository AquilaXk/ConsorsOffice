(function (host) {
  "use strict";

  // 서식 > 스타일…: the style pane of the word processor window (PD-401): the built-in 표준 and 제목 1~6, and the styles the user
  // makes with 새 스타일… and changes with 수정…. A style of the user is a name with a look (font, size, bold, italic, underline,
  // color, alignment, indents, spacing). Applying it puts the look on the paragraphs as direct formatting and names the style
  // in `data-eo-style`; changing it puts the new look on every paragraph that names it. The definitions are the document's
  // `eoWordMeta.styles` (`save-payload-doc-meta.js`), saved as OOXML `w:style` elements with `w:customStyle="1"`
  // and read back from them. Uses the shared dialog kit, undo wrapper, run formatter (`doc-runs.js` `applyFormat`),
  // and paragraph writers (`doc-table-runs.js`).

  const TWIPS_PER_MM = 1440 / 25.4;
  const TWIPS_PER_PX = 15;
  const BUILT_IN = host.__CONSORSOFFICE_DOC_WORD_BLOCKS__.BUILT_IN_STYLES;
  const BUILT_IN_PREVIEW = Object.freeze({
    표준: { sizeHalfPt: 22 },
    "제목 1": { sizeHalfPt: 36, bold: true, color: "2F5496" },
    "제목 2": { sizeHalfPt: 28, bold: true, color: "2F5496" },
    "제목 3": { sizeHalfPt: 24, bold: true, color: "1F3763" },
    "제목 4": { sizeHalfPt: 22, italic: true, color: "2F5496" },
    "제목 5": { sizeHalfPt: 22, color: "2F5496" },
    "제목 6": { sizeHalfPt: 22, color: "1F3763" },
  });
  const MAX_STYLES = 64;
  const MAX_STYLE_CHAIN = 16;
  const styleNameKey = (value) => String(value).replace(/[A-Z]/g, (c) => c.toLowerCase());
  const meta = () => host.__CONSORSOFFICE_SAVE_DOC_META__;
  const feedback = (env, text) => {
    const el = env.document.getElementById("status-command-feedback");
    if (el) el.textContent = text;
  };

  const stylesOf = (editor) => (meta().peekWordMeta || meta().readWordMeta)(editor.dataset.eoWordMeta).styles ?? [];

  function resolveStyleDef(allStyles, def) {
    if (!def) return null;
    const byName = new Map(allStyles.map((s) => [s.name, s]));
    const chain = [];
    const seen = new Set();
    let cur = def;
    while (cur && chain.length < MAX_STYLE_CHAIN && !seen.has(cur.name)) {
      seen.add(cur.name);
      chain.push(cur);
      const parentName = cur.basedOn;
      if (!parentName) break;
      if (BUILT_IN_PREVIEW[parentName]) {
        chain.push({ name: parentName, ...BUILT_IN_PREVIEW[parentName] });
        break;
      }
      cur = byName.get(parentName) || null;
    }
    const merged = {};
    for (let i = chain.length - 1; i >= 0; i -= 1) {
      Object.assign(merged, chain[i]);
    }
    merged.name = def.name;
    merged.styleType = def.styleType || "paragraph";
    return merged;
  }

  function storeStyles(env, styles) {
    const root = env.editor;
    const settings = meta().readWordMeta(root.dataset.eoWordMeta);
    if (styles.length > 0) settings.styles = styles;
    else delete settings.styles;
    const packed = meta().packWordMeta(settings);
    if (packed) root.dataset.eoWordMeta = packed;
    else delete root.dataset.eoWordMeta;
  }

  // Puts the look of `def` on a paragraph and names the style on it.
  function look(env, block, def) {
    const helper = host.__CONSORSOFFICE_DOC_TABLE_RUNS__;
    const R = host.__CONSORSOFFICE_DOC_RUNS__;
    block.dataset.eoStyle = def.name;
    if (def.align === "distribute") {
      block.style.textAlign = "justify";
      block.style.textAlignLast = "justify";
      block.dataset.eoAlign = "distribute";
    } else if (def.align) {
      block.style.textAlign = def.align;
      block.style.textAlignLast = "";
      delete block.dataset.eoAlign;
    }
    if (def.leftIndentTwips !== undefined) {
      block.style.paddingLeft = Math.round(def.leftIndentTwips / TWIPS_PER_PX) + "px";
      block.dataset.eoLeftTwips = String(def.leftIndentTwips);
    }
    if (def.firstLineIndentTwips !== undefined) {
      block.style.textIndent = Math.round(def.firstLineIndentTwips / TWIPS_PER_PX) + "px";
      block.dataset.eoFirstLineTwips = String(def.firstLineIndentTwips);
    }
    const lines = host.__CONSORSOFFICE_DOC_LINE_SPACING__;
    const rule = def.lineSpacingKind ? lines?.fromJson?.(def) : null;
    if (rule) lines.applyToSpec({ style: block.style, data: block.dataset }, rule);
    else if (def.lineSpacingPercent !== undefined) {
      block.style.lineHeight = lines?.multipleCss ? lines.multipleCss(def.lineSpacingPercent / 100) : String(def.lineSpacingPercent / 100);
      block.dataset.eoLineSpacing = String(def.lineSpacingPercent);
    }
    if (def.spaceBeforeTwips !== undefined) helper?.writeSpacingPt?.(block, "before", def.spaceBeforeTwips / 20);
    if (def.spaceAfterTwips !== undefined) helper?.writeSpacingPt?.(block, "after", def.spaceAfterTwips / 20);
    const patch = {};
    if (def.font) patch.font = def.font;
    if (def.sizeHalfPt) patch.size = def.sizeHalfPt;
    if (def.bold) patch.bold = true;
    if (def.italic) patch.italic = true;
    if (def.underline) patch.underline = true;
    if (def.color) patch.color = "#" + def.color;
    if (Object.keys(patch).length > 0 && block.textContent !== "") {
      const range = env.document.createRange();
      range.setStart(block, 0);
      range.setEnd(block, block.childNodes.length);
      R.applyFormat(env.editor, range, patch);
    }
  }

  function apply(env, name, targets) {
    const all = stylesOf(env.editor);
    const rawDef = all.find((s) => s.name === name);
    if (BUILT_IN.includes(name)) return env.runs.setStyle(name).changed;
    if (!rawDef) return false;
    const def = resolveStyleDef(all, rawDef);
    if (!def) return false;
    if (def.styleType === "character") {
      const patch = {};
      if (def.font) patch.font = def.font;
      if (def.sizeHalfPt) patch.size = def.sizeHalfPt;
      if (def.bold) patch.bold = true;
      if (def.italic) patch.italic = true;
      if (def.underline) patch.underline = true;
      if (def.color) patch.color = "#" + def.color;
      if (Object.keys(patch).length === 0) return false;
      const res = env.runs.applyPatch?.(patch);
      return Boolean(res?.changed || res?.mode === "pending");
    }
    if (targets.length === 0) return false;
    env.runs.withUndo(() => {
      for (const b of targets) look(env, b, def);
      return { changed: true };
    });
    return true;
  }

  const FIELDS = [
    ["name", "doc-st-name"], ["font", "doc-st-font"], ["size", "doc-st-size"], ["color", "doc-st-color"], ["align", "doc-st-align"],
    ["left", "doc-st-left"], ["first", "doc-st-first"], ["before", "doc-st-before"], ["after", "doc-st-after"], ["line", "doc-st-line"],
  ];

  // The form's values as a style, or the sentence that says what is wrong.
  function readForm(kit, allowedNames, siblings = []) {
    const num = (id) => (kit.val(id).trim() === "" ? undefined : Number(kit.val(id)));
    const style = { name: kit.val("doc-st-name").trim() };
    if (!style.name) return { problem: "스타일 이름을 입력하세요" };
    if (host.__CONSORSOFFICE_DOC_WORD_BLOCKS__.isReservedStyleName(style.name)) return { problem: "기본 스타일과 같은 이름은 쓸 수 없습니다" };
    const styleType = kit.val("doc-st-type");
    if (styleType && !["paragraph", "character", "linked"].includes(styleType)) return { problem: "스타일 값이 범위를 벗어났습니다" };
    if (styleType === "character" || styleType === "linked") style.styleType = styleType;
    const basedOn = kit.val("doc-st-based-on").trim();
    if (basedOn) {
      if (basedOn === style.name) return { problem: "자기 자신을 기준 스타일로 지정할 수 없습니다" };
      if (allowedNames && !allowedNames.includes(basedOn)) return { problem: "기준 스타일을 찾을 수 없습니다" };
      style.basedOn = basedOn;
    }
    const nextStyle = kit.val("doc-st-next").trim();
    if (nextStyle) {
      if (allowedNames && !allowedNames.includes(nextStyle)) return { problem: "다음 단락 스타일을 찾을 수 없습니다" };
      style.nextStyle = nextStyle;
    }
    const font = kit.val("doc-st-font").trim();
    if (font) style.font = font;
    const size = num("doc-st-size");
    if (size !== undefined) {
      if (!(size >= 1 && size <= 819)) return { problem: "글자 크기는 1pt에서 819pt 사이여야 합니다" };
      style.sizeHalfPt = Math.round(size * 2);
    }
    for (const [key, id] of [["bold", "doc-st-bold"], ["italic", "doc-st-italic"], ["underline", "doc-st-underline"]]) if (kit.checked(id)) style[key] = true;
    if (kit.checked("doc-st-color-on")) style.color = kit.val("doc-st-color").replace("#", "").toUpperCase();
    if (kit.val("doc-st-align")) style.align = kit.val("doc-st-align");
    const left = num("doc-st-left");
    const first = num("doc-st-first");
    const before = num("doc-st-before");
    const after = num("doc-st-after");
    const line = num("doc-st-line");
    if (left !== undefined) style.leftIndentTwips = Math.round(left * TWIPS_PER_MM);
    if (first !== undefined) style.firstLineIndentTwips = Math.round(first * TWIPS_PER_MM);
    if (before !== undefined) style.spaceBeforeTwips = Math.round(before * 20);
    if (after !== undefined) style.spaceAfterTwips = Math.round(after * 20);
    if (line !== undefined) style.lineSpacingPercent = Math.round(line);
    const context = siblings.filter((s) => s && styleNameKey(s.name) !== styleNameKey(style.name)).map((s) => ({ name: s.name }));
    const clean = meta().readWordMeta(JSON.stringify({ styles: [...context, style] })).styles?.find((s) => s.name === style.name);
    // A value the check dropped (out of range, a color that is none) is a mistake of the form.
    if (!clean || !Object.keys(style).every((k) => clean[k] === style[k])) return { problem: "스타일 값이 범위를 벗어났습니다" };
    return { style: clean };
  }

  function showForm(kit, def, document, allNames = BUILT_IN) {
    const fillRefSelect = (id, emptyLabel, excluded) => {
      const sel = document?.getElementById?.(id);
      if (!sel) return;
      const opts = [Object.assign(document.createElement("option"), { value: "", textContent: emptyLabel })];
      for (const n of allNames) {
        if (n === excluded) continue;
        opts.push(Object.assign(document.createElement("option"), { value: n, textContent: n }));
      }
      sel.replaceChildren(...opts);
    };
    fillRefSelect("doc-st-based-on", "(스타일 없음)", def?.name ?? "");
    fillRefSelect("doc-st-next", "(같은 스타일)", "");
    const fontSel = document?.getElementById?.("doc-st-font");
    if (fontSel && fontSel.tagName === "SELECT") {
      const isPages = document?.getElementById?.("doc-editor")?.dataset?.eoDocFlavor === "pages";
      const src = document?.getElementById?.("doc-font-select") || document?.getElementById?.("doc-font-family");
      const seen = new Set([""]);
      const opts = [Object.assign(document.createElement("option"), { value: "", textContent: isPages ? "(기본 서체)" : "(기본 글꼴)" })];
      if (src) {
        for (const opt of Array.from(src.options || [])) {
          const val = String(opt.value || "").trim();
          if (!val || seen.has(val)) continue;
          seen.add(val);
          opts.push(Object.assign(document.createElement("option"), { value: val, textContent: opt.textContent || val }));
        }
      }
      const wantedFont = String(def?.font ?? "").trim();
      if (wantedFont && !seen.has(wantedFont)) {
        opts.push(Object.assign(document.createElement("option"), { value: wantedFont, textContent: wantedFont }));
      }
      fontSel.replaceChildren(...opts);
    }
    const isPages = document?.getElementById?.("doc-editor")?.dataset?.eoDocFlavor === "pages";
    const setLabelForInput = (inputId, text) => {
      const input = document?.getElementById?.(inputId);
      const label = input?.closest?.("label") || input?.parentElement;
      if (!label || label.tagName !== "LABEL") return;
      for (const n of Array.from(label.childNodes || [])) if (n !== input) n.remove?.();
      label.appendChild(document.createTextNode(text));
    };
    const fontLabel = document?.querySelector?.('#doc-style-edit-dialog label[for="doc-st-font"]');
    if (fontLabel) fontLabel.textContent = isPages ? "서체(F)" : "글꼴(F)";
    const setLabelText = (forAttr, text) => {
      const label = document?.querySelector?.(`#doc-style-edit-dialog label[for="${forAttr}"]`);
      if (label) label.textContent = text;
    };
    setLabelText("doc-st-next", isPages ? "다음 단락 스타일(X)" : "다음 단락의 스타일(X)");
    setLabelText("doc-st-align", isPages ? "정렬(A)" : "맞춤(A)");
    setLabelText("doc-st-left", isPages ? "왼쪽" : "왼쪽 들여쓰기");
    setLabelText("doc-st-first", isPages ? "첫 번째" : "첫 줄");
    const alignJustify = document?.querySelector?.('#doc-style-edit-dialog #doc-st-align option[value="justify"]');
    if (alignJustify) alignJustify.textContent = isPages ? "좌우 정렬" : "양쪽";
    setLabelForInput("doc-st-bold", isPages ? "볼드체(G)" : "굵게(G)");
    setLabelForInput("doc-st-italic", isPages ? "이탤릭체(I)" : "기울임꼴(I)");
    setLabelForInput("doc-st-underline", isPages ? "밑줄체(U)" : "밑줄(U)");
    setLabelForInput("doc-st-color-on", isPages ? "텍스트 색상(C)" : "글꼴 색(C)");
    const colorWord = isPages ? "텍스트 색상" : "글꼴 색";
    for (const el of [document?.getElementById?.("doc-st-color"), document?.querySelector?.("#doc-st-color-host [data-color-toggle]")]) {
      if (!el) continue;
      el.setAttribute("title", colorWord);
      el.setAttribute("aria-label", colorWord);
    }
    kit.setVal("doc-st-name", def?.name ?? "");
    if (document?.getElementById?.("doc-st-type")) kit.setSelect("doc-st-type", def?.styleType ?? "paragraph");
    if (document?.getElementById?.("doc-st-based-on")) kit.setSelect("doc-st-based-on", def?.basedOn ?? "");
    if (document?.getElementById?.("doc-st-next")) kit.setSelect("doc-st-next", def?.nextStyle ?? "");
    if (fontSel && fontSel.tagName === "SELECT") kit.setSelect("doc-st-font", def?.font ?? "");
    else kit.setVal("doc-st-font", def?.font ?? "");
    kit.setVal("doc-st-size", def?.sizeHalfPt ? String(def.sizeHalfPt / 2) : "");
    kit.setChecked("doc-st-bold", def?.bold === true);
    kit.setChecked("doc-st-italic", def?.italic === true);
    kit.setChecked("doc-st-underline", def?.underline === true);
    kit.setChecked("doc-st-color-on", Boolean(def?.color));
    kit.setVal("doc-st-color", "#" + (def?.color ?? "000000").toLowerCase());
    kit.setSelect("doc-st-align", def?.align ?? "");
    kit.setVal("doc-st-left", def?.leftIndentTwips !== undefined ? (def.leftIndentTwips / TWIPS_PER_MM).toFixed(1) : "");
    kit.setVal("doc-st-first", def?.firstLineIndentTwips !== undefined ? (def.firstLineIndentTwips / TWIPS_PER_MM).toFixed(1) : "");
    kit.setVal("doc-st-before", def?.spaceBeforeTwips !== undefined ? String(def.spaceBeforeTwips / 20) : "");
    kit.setVal("doc-st-after", def?.spaceAfterTwips !== undefined ? String(def.spaceAfterTwips / 20) : "");
    kit.setVal("doc-st-line", def?.lineSpacingPercent !== undefined ? String(def.lineSpacingPercent) : "");
    kit.note("doc-st-status", "");
  }

  function install(env0) {
    const document = env0.document;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
    const byId = (id) => document.getElementById(id);
    let env = env0;
    let editing = null;
    let targets = [];

    const updatePreview = () => {
      const preview = byId("doc-st-preview");
      if (!preview) return;
      const font = kit.val("doc-st-font").trim();
      const size = Number(kit.val("doc-st-size"));
      preview.style.fontFamily = font ? `"${font}", sans-serif` : "";
      preview.style.fontWeight = kit.checked("doc-st-bold") ? "700" : "";
      preview.style.fontStyle = kit.checked("doc-st-italic") ? "italic" : "";
      preview.style.textDecoration = kit.checked("doc-st-underline") ? "underline" : "";
      preview.style.color = kit.checked("doc-st-color-on") ? kit.val("doc-st-color") : "";
      preview.style.textAlign = kit.val("doc-st-align") || "";
      preview.style.fontSize = size >= 1 && size <= 72 ? Math.max(12, Math.min(24, size)) + "px" : "";
    };
    const bindPreview = () => {
      const dialog = byId("doc-style-edit-dialog");
      if (!dialog || dialog.dataset.eoPreviewBound === "1") return;
      dialog.dataset.eoPreviewBound = "1";
      dialog.addEventListener("input", updatePreview);
      dialog.addEventListener("change", updatePreview);
    };

    const names = () => [...BUILT_IN, ...stylesOf(env.editor).map((s) => s.name)];
    const renderGallery = (chosen) => {
      const grid = byId("doc-styles-gallery");
      if (!grid) return;
      const all = stylesOf(env.editor);
      const tiles = names().map((n) => {
        const rawDef = all.find((s) => s.name === n);
        const eff = rawDef ? resolveStyleDef(all, rawDef) : BUILT_IN_PREVIEW[n] || {};
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "slide-wa-style";
        btn.dataset.styleName = n;
        btn.setAttribute("aria-pressed", n === chosen ? "true" : "false");
        btn.title = n;
        const sample = document.createElement("span");
        sample.className = "slide-wa-sample";
        sample.textContent = n;
        if (eff.bold) sample.style.fontWeight = "700";
        if (eff.italic) sample.style.fontStyle = "italic";
        if (eff.underline) sample.style.textDecoration = "underline";
        if (eff.color) sample.style.color = "#" + eff.color;
        if (eff.font) sample.style.fontFamily = eff.font;
        btn.appendChild(sample);
        btn.addEventListener("click", () => {
          kit.setSelect("doc-styles-list", n);
          for (const el of grid.querySelectorAll("[data-style-name]")) {
            el.setAttribute("aria-pressed", el.dataset.styleName === n ? "true" : "false");
          }
        });
        btn.addEventListener("dblclick", () => {
          kit.setSelect("doc-styles-list", n);
          byId("btn-doc-styles-apply")?.click?.();
        });
        return btn;
      });
      grid.replaceChildren(...tiles);
    };
    const showList = (chosen) => {
      const listNames = names();
      byId("doc-styles-list")?.replaceChildren(
        ...listNames.map((n) => {
          const option = document.createElement("option");
          option.value = n;
          option.textContent = n;
          return option;
        }),
      );
      const picked = listNames.includes(chosen) ? chosen : (listNames[0] || "표준");
      kit.setSelect("doc-styles-list", picked);
      renderGallery(picked);
    };
    const selected = () => kit.val("doc-styles-list");
    const paragraphs = () => {
      const range = env.runs.currentRange();
      return range ? host.__CONSORSOFFICE_DOC_RUNS__.blocksInRange(env.editor, range).filter((b) => /^(P|LI)$/.test(b.tagName)) : [];
    };
    const openForm = (def) => {
      editing = def ?? null;
      const isPages = env.editor?.dataset?.eoDocFlavor === "pages";
      byId("doc-st-title").textContent = isPages
        ? (def ? "단락 스타일 편집" : "새 단락 스타일")
        : (def ? "스타일 수정" : "새 스타일");
      byId("doc-st-name").readOnly = Boolean(def);
      showForm(kit, def, document, names());
      bindPreview();
      updatePreview();
      kit.openDialog("doc-style-edit-dialog");
    };

    byId("btn-doc-styles-apply")?.addEventListener("click", () => {
      const name = selected();
      const liveTargets = paragraphs();
      const activeTargets = liveTargets.length > 0 ? liveTargets : targets;
      if (apply(env, name, activeTargets)) {
        targets = activeTargets;
        host.__CONSORSOFFICE_PAGES_TOC_SIDEBAR__?.syncPagesStyleAndMore?.(document);
        feedback(env, "스타일 적용 완료: " + name);
      } else {
        kit.note("doc-styles-status", activeTargets.length === 0 ? "스타일을 적용할 문단 안에 커서를 놓으세요" : "적용할 수 없는 스타일입니다");
      }
    });
    byId("btn-doc-styles-new")?.addEventListener("click", () => {
      if (stylesOf(env.editor).length >= MAX_STYLES) return kit.note("doc-styles-status", "스타일은 문서에 " + MAX_STYLES + "개까지 만들 수 있습니다");
      openForm(null);
    });
    byId("btn-doc-styles-edit")?.addEventListener("click", () => {
      const def = stylesOf(env.editor).find((s) => s.name === selected());
      if (!def) return kit.note("doc-styles-status", "만든 스타일만 수정할 수 있습니다");
      openForm(def);
    });
    byId("btn-doc-styles-delete")?.addEventListener("click", () => {
      const name = selected();
      if (!stylesOf(env.editor).some((s) => s.name === name)) return kit.note("doc-styles-status", "만든 스타일만 삭제할 수 있습니다");
      env.runs.withUndo(() => {
        storeStyles(env, stylesOf(env.editor).filter((s) => s.name !== name));
        // The paragraphs keep the look they have and no longer name the style.
        for (const p of env.editor.querySelectorAll("[data-eo-style]")) if (p.dataset.eoStyle === name) delete p.dataset.eoStyle;
        return { changed: true };
      });
      showList();
      host.__CONSORSOFFICE_PAGES_TOC_SIDEBAR__?.syncPagesStyleAndMore?.(document);
      kit.note("doc-styles-status", "");
    });
    byId("btn-doc-st-ok")?.addEventListener("click", () => {
      const { style, problem } = readForm(kit, names(), stylesOf(env.editor));
      if (problem) return kit.note("doc-st-status", problem);
      if (editing && style.name !== editing.name) return kit.note("doc-st-status", "스타일 이름은 바꿀 수 없습니다");
      const all = stylesOf(env.editor);
      if (!editing && all.some((s) => styleNameKey(s.name) === styleNameKey(style.name))) return kit.note("doc-st-status", "같은 이름의 스타일이 있습니다");
      const nextAll = editing ? all.map((s) => (s.name === style.name ? style : s)) : [...all, style];
      // Cycle check on basedOn chain across the full style map.
      if (style.basedOn) {
        const byName = new Map(nextAll.map((s) => [s.name, s]));
        const seen = new Set([style.name]);
        let cur = byName.get(style.basedOn);
        while (cur) {
          if (seen.has(cur.name)) return kit.note("doc-st-status", "기준 스타일이 순환 참조됩니다");
          seen.add(cur.name);
          cur = cur.basedOn ? byName.get(cur.basedOn) : null;
        }
      }
      env.runs.withUndo(() => {
        storeStyles(env, nextAll);
        // A changed style puts its new look on the paragraphs that name it.
        if (editing) {
          const eff = resolveStyleDef(nextAll, style);
          for (const p of env.editor.querySelectorAll("[data-eo-style]")) if (p.dataset.eoStyle === style.name) look(env, p, eff);
        }
        return { changed: true };
      });
      kit.closeDialog("doc-style-edit-dialog");
      showList(style.name);
      host.__CONSORSOFFICE_PAGES_TOC_SIDEBAR__?.syncPagesStyleAndMore?.(document);
      feedback(env, editing ? "스타일 수정 완료: " + style.name : "새 스타일 만들기 완료: " + style.name);
    });

    host.__CONSORSOFFICE_DOC_WORD_COMMANDS__.register("format-styles", (e) => {
      env = e;
      targets = paragraphs();
      showList(targets[0]?.dataset?.eoStyle ?? e.runs.styleNameOf?.(targets[0]) ?? "표준");
      kit.note("doc-styles-status", "");
      kit.openDockedDialog("doc-styles-dialog");
    });
  }

  const commands = host.__CONSORSOFFICE_DOC_WORD_COMMANDS__;
  let installed = false;
  commands?.register("format-styles", (env) => {
    if (!installed) {
      installed = true;
      install(env);
    }
    commands.run("format-styles", env);
  });
  // 참조 ▸ 목차 ▸ 텍스트 추가 (PD-446): 수준 1 to 3 make the paragraphs `제목 1` to `제목 3`, the headings the table of contents
  // lists (`doc-toc.js` reads `h1`..`h6`); 수준 적용 안 함 makes them `표준` again. One undo step, by the style box's own command.
  for (const level of [0, 1, 2, 3]) {
    commands?.register("toc-add-level-" + level, (env) => {
      const res = env.runs.setStyle(level === 0 ? "표준" : "제목 " + level);
      if (res.blocks === 0) return;
      feedback(env, res.changed ? (level === 0 ? "목차에서 뺐습니다" : "목차 수준 " + level + " 적용 완료") : "이미 " + (level === 0 ? "목차 수준을 적용하지 않은 문단입니다" : "목차 수준 " + level + "입니다"));
    });
  }
  host.__CONSORSOFFICE_DOC_STYLES__ = { BUILT_IN, stylesOf, resolveStyleDef, apply, FIELDS };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
