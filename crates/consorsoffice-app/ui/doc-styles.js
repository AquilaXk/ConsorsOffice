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
  const TEMPLATE_STYLE_KEY = "eoWordTemplateStyles";
  let templateMemory = [];
  let suppressAutoUpdate = false;
  const emptyExtra = () => ({
    tabs: [], border: null, shade: "", frame: null, numbering: null, language: "", shortcut: "",
    textFx: 0, underlineColor: "", textFill: "", textOutline: "", textOutlineWidth: 0,
    textShadow: false, textGlow: "", textReflection: false,
  });
  let styleExtra = emptyExtra();
  const extraOf = (def) => {
    const extra = emptyExtra();
    if (!def) return extra;
    if (Array.isArray(def.tabs)) extra.tabs = def.tabs.map((t) => ({ pos: t.pos, align: t.align, leader: t.leader }));
    if (def.border) extra.border = JSON.parse(JSON.stringify(def.border));
    if (def.shade) extra.shade = def.shade;
    if (def.frame) extra.frame = { ...def.frame };
    if (def.numbering) extra.numbering = { ...def.numbering };
    if (def.language) extra.language = def.language;
    if (def.shortcut) extra.shortcut = def.shortcut;
    for (const key of ["textFx", "underlineColor", "textFill", "textOutline", "textOutlineWidth", "textShadow", "textGlow", "textReflection"]) {
      if (def[key] !== undefined) extra[key] = def[key];
    }
    return extra;
  };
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

  function templateStorage() {
    try {
      return host.localStorage || null;
    } catch {
      return null;
    }
  }

  function readTemplateStyles() {
    const storage = templateStorage();
    if (!storage || typeof storage.getItem !== "function") return templateMemory.slice();
    try {
      const raw = storage.getItem(TEMPLATE_STYLE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return meta().readWordMeta(JSON.stringify({ styles: parsed })).styles ?? [];
    } catch {
      return templateMemory.slice();
    }
  }

  function writeTemplateStyles(styles) {
    const clean = meta().readWordMeta(JSON.stringify({ styles })).styles ?? [];
    templateMemory = clean;
    const storage = templateStorage();
    if (storage && typeof storage.setItem === "function") {
      try {
        if (clean.length > 0) storage.setItem(TEMPLATE_STYLE_KEY, JSON.stringify(clean));
        else storage.removeItem?.(TEMPLATE_STYLE_KEY);
      } catch {
        // Storage may be unavailable or full; the in-memory store still covers this window.
      }
    }
    return clean;
  }

  function syncTemplateStore(style, options = {}) {
    const current = readTemplateStyles();
    const rest = current.filter((s) => s.name !== style.name);
    const next = options.remove || style.scope !== "template" ? rest : [...rest, { ...style, scope: "template" }];
    writeTemplateStyles(next);
  }

  function applyTemplateStyles(doc) {
    const editor = doc?.getElementById?.("doc-editor");
    if (!editor) return false;
    const templateStyles = readTemplateStyles();
    if (templateStyles.length === 0) return false;
    const settings = meta().readWordMeta(editor.dataset.eoWordMeta);
    const own = Array.isArray(settings.styles) ? settings.styles : [];
    const ownNames = new Set(own.map((s) => s.name));
    const missing = templateStyles.filter((s) => !ownNames.has(s.name));
    if (missing.length === 0) return false;
    settings.styles = [...missing, ...own];
    const packed = meta().packWordMeta(settings);
    if (packed) editor.dataset.eoWordMeta = packed;
    else delete editor.dataset.eoWordMeta;
    return true;
  }

  // Puts the look of `def` on a paragraph and names the style on it.
  function look(env, block, def, options = {}) {
    const helper = host.__CONSORSOFFICE_DOC_TABLE_RUNS__;
    const R = host.__CONSORSOFFICE_DOC_RUNS__;
    const lines = host.__CONSORSOFFICE_DOC_LINE_SPACING__;
    const clear = options.clear === true;
    block.dataset.eoStyle = def.name;
    if (def.align === "distribute") {
      block.style.textAlign = "justify";
      block.style.textAlignLast = "justify";
      block.dataset.eoAlign = "distribute";
    } else if (def.align) {
      block.style.textAlign = def.align;
      block.style.textAlignLast = "";
      delete block.dataset.eoAlign;
    } else if (clear) {
      block.style.textAlign = "";
      block.style.textAlignLast = "";
      delete block.dataset.eoAlign;
    }
    const blocks = host.__CONSORSOFFICE_DOC_WORD_BLOCKS__;
    if (blocks) {
      const current = {
        tabs: blocks.decodeTabs(block.dataset.eoTabs),
        borders: blocks.decodeBorders(block.dataset.eoBorder),
        shade: /^[0-9A-F]{6}$/.test(block.dataset.eoShade ?? "") ? block.dataset.eoShade : "",
      };
      const next = { ...current };
      let lookChanged = false;
      if (Array.isArray(def.tabs)) { next.tabs = def.tabs; lookChanged = true; }
      else if (clear) { next.tabs = []; lookChanged = true; }
      if (def.border !== undefined) { next.borders = def.border || {}; lookChanged = true; }
      else if (clear) { next.borders = {}; lookChanged = true; }
      if (def.shade !== undefined) { next.shade = def.shade || ""; lookChanged = true; }
      else if (clear) { next.shade = ""; lookChanged = true; }
      const tabsChanged = JSON.stringify(next.tabs) !== JSON.stringify(current.tabs);
      if (lookChanged) {
        const pattern = next.shade ? (block.dataset.eoShadePattern || "none") : "none";
        blocks.showLook(block.style, block.dataset, {
          tabs: next.tabs, borders: next.borders, shade: next.shade,
          shadePattern: pattern, shadePatternColor: block.dataset.eoShadePatternColor || "000000",
        });
        if (tabsChanged) host.__CONSORSOFFICE_DOC_WORD_TABS__?.refresh?.(env.editor, [block]);
      }
    }
    if (def.leftIndentTwips !== undefined) {
      block.style.paddingLeft = Math.round(def.leftIndentTwips / TWIPS_PER_PX) + "px";
      block.dataset.eoLeftTwips = String(def.leftIndentTwips);
    } else if (clear) {
      block.style.paddingLeft = "";
      delete block.dataset.eoLeftTwips;
    }
    if (def.firstLineIndentTwips !== undefined) {
      block.style.textIndent = Math.round(def.firstLineIndentTwips / TWIPS_PER_PX) + "px";
      block.dataset.eoFirstLineTwips = String(def.firstLineIndentTwips);
    } else if (clear) {
      block.style.textIndent = "";
      delete block.dataset.eoFirstLineTwips;
    }
    const rule = def.lineSpacingKind ? lines?.fromJson?.(def) : null;
    if (rule) lines.applyToSpec({ style: block.style, data: block.dataset }, rule);
    else if (def.lineSpacingPercent !== undefined) {
      block.style.lineHeight = lines?.multipleCss ? lines.multipleCss(def.lineSpacingPercent / 100) : String(def.lineSpacingPercent / 100);
      block.dataset.eoLineSpacing = String(def.lineSpacingPercent);
    } else if (clear) {
      block.style.lineHeight = "";
      delete block.dataset.eoLineSpacing;
      lines?.clearSpecial?.(block);
    }
    if (def.spaceBeforeTwips !== undefined) helper?.writeSpacingPt?.(block, "before", def.spaceBeforeTwips / 20);
    else if (clear) helper?.writeSpacingPt?.(block, "before", 0);
    if (def.spaceAfterTwips !== undefined) helper?.writeSpacingPt?.(block, "after", def.spaceAfterTwips / 20);
    else if (clear) helper?.writeSpacingPt?.(block, "after", 0);
    const patch = {};
    if (def.font) patch.font = def.font;
    if (def.sizeHalfPt) patch.size = def.sizeHalfPt;
    if (def.bold) patch.bold = true;
    if (def.italic) patch.italic = true;
    if (def.underline) patch.underline = true;
    if (def.color) patch.color = "#" + def.color;
    if (clear) {
      if (!def.font) patch.font = null;
      if (!def.sizeHalfPt) patch.size = null;
      if (!def.bold) patch.bold = null;
      if (!def.italic) patch.italic = null;
      if (!def.underline) patch.underline = null;
      if (!def.color) patch.color = null;
    }
    const fxKeys = ["textFx", "underlineColor", "textFill", "textOutline", "textOutlineWidth", "textShadow", "textGlow", "textReflection"];
    if (fxKeys.some((k) => def[k] !== undefined) || clear) {
      patch.textfx = def.textFx || 0;
      patch.ucolor = def.underlineColor ? "#" + def.underlineColor : null;
      patch.tfill = def.textFill ? "#" + def.textFill : null;
      patch.toutline = def.textOutline ? "#" + def.textOutline : null;
      patch.toutlinew = def.textOutlineWidth || null;
      patch.tshadow = def.textShadow ? true : null;
      patch.tglow = def.textGlow ? "#" + def.textGlow : null;
      patch.treflect = def.textReflection ? true : null;
    }
    if (Object.keys(patch).length > 0 && block.textContent !== "") {
      const range = env.document.createRange();
      range.setStart(block, 0);
      range.setEnd(block, block.childNodes.length);
      R.applyFormat(env.editor, range, patch);
    }
  }

  function blockLook(env, block) {
    const R = host.__CONSORSOFFICE_DOC_RUNS__;
    const helper = host.__CONSORSOFFICE_DOC_TABLE_RUNS__;
    const lines = host.__CONSORSOFFICE_DOC_LINE_SPACING__;
    const range = env.document.createRange();
    range.setStart(block, 0);
    range.setEnd(block, block.childNodes.length);
    const baseHalfPt = R.cssSizeToHalfPt?.(env.editor.style.fontSize) || R.DEFAULT_HALF_PT;
    const state = R.queryFormat(env.editor, range, { baseHalfPt });
    const out = {};
    if (state && !state.empty) {
      const font = state.font !== R.MIXED && typeof state.font === "string" && state.font ? state.font : undefined;
      const explicitSize = Array.from(block.querySelectorAll?.("[data-eo-size]") || []).length > 0;
      const size = state.size !== R.MIXED && Number.isInteger(state.size) && (explicitSize || state.size !== baseHalfPt) ? state.size : undefined;
      const bool = (prop) => (typeof state[prop] === "boolean" ? state[prop] : undefined);
      const color = state.color !== R.MIXED && typeof state.color === "string" && state.color ? state.color : undefined;
      if (font !== undefined) out.font = font;
      if (size !== undefined) out.sizeHalfPt = size;
      const bold = bool("bold");
      const italic = bool("italic");
      const underline = bool("underline");
      if (bold !== undefined) out.bold = bold;
      if (italic !== undefined) out.italic = italic;
      if (underline !== undefined) out.underline = underline;
      if (color !== undefined) out.color = color;
    }
    if (block.dataset?.eoAlign === "distribute") out.align = "distribute";
    else if (["left", "center", "right", "justify"].includes(block.style.textAlign)) out.align = block.style.textAlign;
    const leftTwips = Number(block.dataset?.eoLeftTwips);
    if (Number.isFinite(leftTwips) && leftTwips >= 0) out.leftIndentTwips = Math.round(leftTwips);
    else {
      const px = Number.parseFloat(block.style.paddingLeft || "");
      if (Number.isFinite(px) && px !== 0) out.leftIndentTwips = Math.round(px * TWIPS_PER_PX);
    }
    const firstTwips = Number(block.dataset?.eoFirstLineTwips);
    if (Number.isFinite(firstTwips)) out.firstLineIndentTwips = Math.round(firstTwips);
    else {
      const px = Number.parseFloat(block.style.textIndent || "");
      if (Number.isFinite(px) && px !== 0) out.firstLineIndentTwips = Math.round(px * TWIPS_PER_PX);
    }
    const before = helper?.readSpacingTwips?.(block, "before") ?? 0;
    const after = helper?.readSpacingTwips?.(block, "after") ?? 0;
    if (before > 0) out.spaceBeforeTwips = before;
    if (after > 0) out.spaceAfterTwips = after;
    const special = lines?.specialOf?.(block) || null;
    if (special) {
      out.lineSpacingKind = special.kind;
      out.lineSpacingTwips = special.twips;
    } else {
      const rawCss = block.style.lineHeight || "";
      if (rawCss) {
        const parsed = lines?.parseMultipleCss ? lines.parseMultipleCss(rawCss) : Number.parseFloat(rawCss);
        if (Number.isFinite(parsed) && parsed > 0) out.lineSpacingPercent = Math.round(parsed * 100);
      }
    }
    const blocks = host.__CONSORSOFFICE_DOC_WORD_BLOCKS__;
    const tabs = blocks?.decodeTabs(block.dataset.eoTabs) ?? [];
    if (tabs.length > 0) out.tabs = tabs;
    const borders = blocks?.decodeBorders(block.dataset.eoBorder) ?? {};
    if (Object.keys(borders).length > 0) out.border = borders;
    if (/^[0-9A-F]{6}$/.test(block.dataset.eoShade ?? "")) out.shade = block.dataset.eoShade;
    if (state && !state.empty) {
      const fx = {};
      for (const [prop, key] of [["textfx", "textFx"], ["ucolor", "underlineColor"], ["tfill", "textFill"], ["toutline", "textOutline"], ["toutlinew", "textOutlineWidth"], ["tglow", "textGlow"]]) {
        const v = state[prop];
        if (v !== undefined && v !== R.MIXED && v !== null) fx[key] = v;
      }
      for (const [prop, key] of [["tshadow", "textShadow"], ["treflect", "textReflection"]]) {
        if (typeof state[prop] === "boolean") fx[key] = state[prop];
      }
      Object.assign(out, fx);
    }
    return out;
  }

  function deriveAutoUpdateDef(env, block, raw, eff) {
    const next = blockLook(env, block);
    const updated = { ...raw };
    const setOrRemove = (key, effValue, nextValue) => {
      if (nextValue === undefined) {
        if (effValue !== undefined) delete updated[key];
      } else if (effValue !== nextValue) {
        updated[key] = nextValue;
      }
    };
    setOrRemove("font", eff.font || undefined, next.font);
    setOrRemove("sizeHalfPt", eff.sizeHalfPt, next.sizeHalfPt);
    setOrRemove("color", eff.color || undefined, next.color);
    setOrRemove("align", eff.align || undefined, next.align);
    setOrRemove("leftIndentTwips", eff.leftIndentTwips, next.leftIndentTwips);
    setOrRemove("firstLineIndentTwips", eff.firstLineIndentTwips, next.firstLineIndentTwips);
    setOrRemove("spaceBeforeTwips", eff.spaceBeforeTwips, next.spaceBeforeTwips);
    setOrRemove("spaceAfterTwips", eff.spaceAfterTwips, next.spaceAfterTwips);
    for (const key of ["bold", "italic", "underline"]) {
      if (typeof next[key] !== "boolean") continue;
      if (Boolean(eff[key]) === next[key]) continue;
      if (next[key]) updated[key] = true;
      else delete updated[key];
    }
    const effSpecial = eff.lineSpacingKind ? { kind: eff.lineSpacingKind, twips: eff.lineSpacingTwips } : null;
    const nextSpecial = next.lineSpacingKind ? { kind: next.lineSpacingKind, twips: next.lineSpacingTwips } : null;
    if (nextSpecial) {
      if (!effSpecial || effSpecial.kind !== nextSpecial.kind || effSpecial.twips !== nextSpecial.twips) {
        updated.lineSpacingKind = nextSpecial.kind;
        updated.lineSpacingTwips = nextSpecial.twips;
        delete updated.lineSpacingPercent;
      }
    } else if (effSpecial) {
      delete updated.lineSpacingKind;
      delete updated.lineSpacingTwips;
    }
    if (!nextSpecial) {
      const effPercent = effSpecial ? undefined : eff.lineSpacingPercent;
      if (next.lineSpacingPercent === undefined) {
        if (effPercent !== undefined) delete updated.lineSpacingPercent;
      } else if (effPercent !== next.lineSpacingPercent) {
        updated.lineSpacingPercent = next.lineSpacingPercent;
      }
    }
    for (const key of ["tabs", "border", "shade"]) {
      const effValue = eff[key] === undefined || eff[key] === null || eff[key] === "" || (Array.isArray(eff[key]) && eff[key].length === 0) || (key === "border" && typeof eff[key] === "object" && Object.keys(eff[key]).length === 0) ? undefined : eff[key];
      const nextValue = next[key];
      if (nextValue === undefined) {
        if (effValue !== undefined) delete updated[key];
      } else if (JSON.stringify(effValue) !== JSON.stringify(nextValue)) {
        updated[key] = nextValue;
      }
    }
    for (const key of ["textFx", "underlineColor", "textFill", "textOutline", "textOutlineWidth", "textShadow", "textGlow", "textReflection"]) {
      const effValue = eff[key] || (typeof eff[key] === "boolean" ? eff[key] : undefined);
      setOrRemove(key, effValue, next[key]);
    }
    return meta().readWordMeta(JSON.stringify({ styles: [updated] })).styles?.[0] || raw;
  }

  function afterDirectFormat(env) {
    if (suppressAutoUpdate || !env?.editor) return;
    const root = env.editor;
    const all = stylesOf(root);
    if (!all.some((s) => s.autoUpdate === true)) return;
    const R = host.__CONSORSOFFICE_DOC_RUNS__;
    const range = env.runs?.currentRange?.() || null;
    if (!range || !R?.blocksInRange) return;
    const touched = R.blocksInRange(root, range).filter((b) => /^(P|LI)$/.test(b.tagName) && b.dataset?.eoStyle);
    if (touched.length === 0) return;
    const byName = new Map();
    for (const block of touched) {
      const name = block.dataset.eoStyle;
      const raw = all.find((s) => s.name === name);
      if (!raw || raw.autoUpdate !== true || byName.has(name)) continue;
      byName.set(name, raw);
    }
    if (byName.size === 0) return;
    let nextAll = all;
    let changed = false;
    for (const [name, raw] of byName) {
      const eff = resolveStyleDef(nextAll, raw);
      const updated = deriveAutoUpdateDef(env, touched.find((b) => b.dataset.eoStyle === name), raw, eff);
      const beforeClean = meta().readWordMeta(JSON.stringify({ styles: [raw] })).styles?.[0];
      if (JSON.stringify(beforeClean) === JSON.stringify(updated)) continue;
      nextAll = nextAll.map((s) => (s.name === name ? updated : s));
      changed = true;
      const nextEff = resolveStyleDef(nextAll, updated);
      for (const p of root.querySelectorAll("[data-eo-style]")) {
        if (p.dataset.eoStyle === name) look(env, p, nextEff, { clear: true });
      }
    }
    if (changed) storeStyles(env, nextAll);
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
      if (def.textFx !== undefined) patch.textfx = def.textFx || 0;
      if (def.underlineColor !== undefined) patch.ucolor = def.underlineColor ? "#" + def.underlineColor : null;
      if (def.textFill !== undefined) patch.tfill = def.textFill ? "#" + def.textFill : null;
      if (def.textOutline !== undefined) patch.toutline = def.textOutline ? "#" + def.textOutline : null;
      if (def.textOutlineWidth !== undefined) patch.toutlinew = def.textOutlineWidth || null;
      if (def.textShadow !== undefined) patch.tshadow = def.textShadow ? true : null;
      if (def.textGlow !== undefined) patch.tglow = def.textGlow ? "#" + def.textGlow : null;
      if (def.textReflection !== undefined) patch.treflect = def.textReflection ? true : null;
      if (Object.keys(patch).length === 0) return false;
      const res = env.runs.applyPatch?.(patch);
      return Boolean(res?.changed || res?.mode === "pending");
    }
    if (targets.length === 0) return false;
    suppressAutoUpdate = true;
    try {
      env.runs.withUndo(() => {
        for (const b of targets) look(env, b, def);
        return { changed: true };
      });
    } finally {
      suppressAutoUpdate = false;
    }
    return true;
  }

  const FIELDS = [
    ["name", "doc-st-name"], ["font", "doc-st-font"], ["size", "doc-st-size"], ["color", "doc-st-color"], ["align", "doc-st-align"],
    ["left", "doc-st-left"], ["first", "doc-st-first"], ["before", "doc-st-before"], ["after", "doc-st-after"], ["line", "doc-st-line"],
  ];

  // The form's values as a style, or the sentence that says what is wrong.
  function readForm(kit, allowedNames, siblings = [], doc = document, options = {}) {
    const num = (id) => (kit.val(id).trim() === "" ? undefined : Number(kit.val(id)));
    const style = { name: kit.val("doc-st-name").trim() };
    if (!style.name) return { problem: "스타일 이름을 입력하세요" };
    if (!options.allowReserved && host.__CONSORSOFFICE_DOC_WORD_BLOCKS__.isReservedStyleName(style.name)) return { problem: "기본 스타일과 같은 이름은 쓸 수 없습니다" };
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
    if (styleExtra.tabs.length > 0) style.tabs = styleExtra.tabs.map((t) => ({ pos: t.pos, align: t.align, leader: t.leader }));
    if (styleExtra.border) style.border = JSON.parse(JSON.stringify(styleExtra.border));
    if (styleExtra.shade) style.shade = styleExtra.shade;
    if (styleExtra.frame) style.frame = { ...styleExtra.frame };
    if (styleExtra.numbering) style.numbering = { ...styleExtra.numbering };
    if (styleExtra.language) style.language = styleExtra.language;
    if (styleExtra.shortcut) style.shortcut = styleExtra.shortcut;
    for (const key of ["textFx", "underlineColor", "textFill", "textOutline", "textOutlineWidth", "textShadow", "textGlow", "textReflection"]) {
      if (styleExtra[key]) style[key] = styleExtra[key];
    }
    if (doc?.getElementById?.("doc-st-qformat") && !kit.checked("doc-st-qformat")) style.qFormat = false;
    if (doc?.getElementById?.("doc-st-auto-update") && kit.checked("doc-st-auto-update")) style.autoUpdate = true;
    if (doc?.getElementById?.("doc-st-scope-template") && kit.checked("doc-st-scope-template")) style.scope = "template";
    const context = siblings.filter((s) => s && styleNameKey(s.name) !== styleNameKey(style.name)).map((s) => ({ name: s.name }));
    const clean = meta().readWordMeta(JSON.stringify({ styles: [...context, style] })).styles?.find((s) => s.name === style.name);
    const sameValue = (a, b) => {
      if (a === b) return true;
      if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
      if (Array.isArray(a) !== Array.isArray(b)) return false;
      const ak = Object.keys(a);
      const bk = Object.keys(b);
      if (ak.length !== bk.length) return false;
      return ak.every((k) => Object.hasOwn(b, k) && sameValue(a[k], b[k]));
    };
    // A value the check dropped (out of range, a color that is none) is a mistake of the form.
    if (!clean || !Object.keys(style).every((k) => sameValue(clean[k], style[k]))) return { problem: "스타일 값이 범위를 벗어났습니다" };
    return { style: clean };
  }

  function showForm(kit, def, document, allNames = BUILT_IN) {
    styleExtra = extraOf(def);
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
      const src = document?.getElementById?.("doc-font-select") || document?.getElementById?.("doc-font-family");
      const seen = new Set([""]);
      const opts = [Object.assign(document.createElement("option"), { value: "", textContent: "(기본 글꼴)" })];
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
    const setLabelForInput = (inputId, text) => {
      const input = document?.getElementById?.(inputId);
      const label = input?.closest?.("label") || input?.parentElement;
      if (!label || label.tagName !== "LABEL") return;
      const hiddenText = label.querySelector?.("[data-st-btn-label]");
      if (hiddenText) {
        hiddenText.textContent = text;
        label.setAttribute("title", text);
        return;
      }
      for (const n of Array.from(label.childNodes || [])) if (n !== input) n.remove?.();
      label.appendChild(document.createTextNode(text));
    };
    const fontLabel = document?.querySelector?.('#doc-style-edit-dialog label[for="doc-st-font"]');
    if (fontLabel) fontLabel.textContent = "글꼴(F)";
    const setLabelText = (forAttr, text) => {
      const label = document?.querySelector?.(`#doc-style-edit-dialog label[for="${forAttr}"]`);
      if (label) label.textContent = text;
    };
    setLabelText("doc-st-type", "스타일 형식:");
    setLabelText("doc-st-based-on", "스타일 기준:");
    setLabelText("doc-st-next", "다음 단락의 스타일(X):");
    setLabelText("doc-st-align", "맞춤(A)");
    setLabelText("doc-st-left", "왼쪽 들여쓰기");
    setLabelText("doc-st-first", "첫 줄");
    const alignJustify = document?.querySelector?.('#doc-style-edit-dialog #doc-st-align option[value="justify"]');
    if (alignJustify) alignJustify.textContent = "양쪽";
    setLabelForInput("doc-st-bold", "굵게(G)");
    setLabelForInput("doc-st-italic", "기울임꼴(I)");
    setLabelForInput("doc-st-underline", "밑줄");
    setLabelForInput("doc-st-color-on", "글꼴 색(C)");
    const colorWord = "글꼴 색";
    for (const el of [document?.getElementById?.("doc-st-color"), document?.querySelector?.("#doc-st-color-host [data-color-toggle]")]) {
      if (!el) continue;
      el.setAttribute("title", colorWord);
      el.setAttribute("aria-label", colorWord);
    }
    kit.setVal("doc-st-name", def?.name ?? "");
    const typeSel = document?.getElementById?.("doc-st-type");
    if (typeSel) {
      kit.setSelect("doc-st-type", def?.styleType ?? "paragraph");
      typeSel.disabled = Boolean(def);
    }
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
    if (document?.getElementById?.("doc-st-qformat")) kit.setChecked("doc-st-qformat", def?.qFormat !== false);
    if (document?.getElementById?.("doc-st-auto-update")) kit.setChecked("doc-st-auto-update", def?.autoUpdate === true);
    const isTemplateScope = def?.scope === "template";
    if (document?.getElementById?.("doc-st-scope-doc")) kit.setChecked("doc-st-scope-doc", !isTemplateScope);
    if (document?.getElementById?.("doc-st-scope-template")) kit.setChecked("doc-st-scope-template", isTemplateScope);
    const paraPanel = document?.getElementById?.("doc-st-para-panel");
    if (paraPanel) paraPanel.hidden = true;
    const fmtMenu = document?.getElementById?.("doc-st-format-menu");
    if (fmtMenu) fmtMenu.hidden = true;
    document?.getElementById?.("btn-doc-st-format")?.setAttribute?.("aria-expanded", "false");
    kit.note("doc-st-status", "");
  }

  function install(env0) {
    const document = env0.document;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
    const byId = (id) => document.getElementById(id);
    let env = env0;
    let editing = null;
    let draft = null;
    let formNames = null;
    let targets = [];

    const ALIGN_NAMES = { left: "왼쪽", center: "가운데", right: "오른쪽", justify: "양쪽" };
    const LANGUAGE_NAMES = { "ko-KR": "한국어", "en-US": "영어(미국)", "en-GB": "영어(영국)", "ja-JP": "일본어", "zh-CN": "중국어(간체)", "zh-TW": "중국어(번체)" };
    const formatSummary = () => {
      const parts = [];
      const font = kit.val("doc-st-font").trim();
      const sizeRaw = kit.val("doc-st-size").trim();
      const fontDesc = [font || "(기본 글꼴)", sizeRaw ? `${sizeRaw}pt` : ""].filter(Boolean).join(", ");
      const effects = [];
      if (kit.checked("doc-st-bold")) effects.push("굵게");
      if (kit.checked("doc-st-italic")) effects.push("기울임꼴");
      if (kit.checked("doc-st-underline")) effects.push("밑줄");
      if (kit.checked("doc-st-color-on")) effects.push(`글꼴 색: ${kit.val("doc-st-color").toUpperCase()}`);
      parts.push(`글꼴: ${[fontDesc, ...effects].join(", ")}`);
      const align = kit.val("doc-st-align");
      if (align && ALIGN_NAMES[align]) parts.push(`맞춤: ${ALIGN_NAMES[align]}`);
      const leftRaw = kit.val("doc-st-left").trim();
      const firstRaw = kit.val("doc-st-first").trim();
      if (leftRaw !== "") parts.push(`왼쪽 들여쓰기: ${leftRaw}mm`);
      if (firstRaw !== "") parts.push(`첫 줄: ${firstRaw}mm`);
      const beforeRaw = kit.val("doc-st-before").trim();
      const afterRaw = kit.val("doc-st-after").trim();
      if (beforeRaw !== "") parts.push(`단락 앞: ${beforeRaw}pt`);
      if (afterRaw !== "") parts.push(`단락 뒤: ${afterRaw}pt`);
      const lineRaw = kit.val("doc-st-line").trim();
      if (lineRaw !== "") parts.push(`줄 간격: ${lineRaw}%`);
      const basedOn = kit.val("doc-st-based-on").trim();
      const nextStyle = kit.val("doc-st-next").trim();
      const qFormatEl = byId("doc-st-qformat");
      if (qFormatEl) parts.push(qFormatEl.checked ? "스타일: 스타일 갤러리에 추가" : "스타일: 스타일 갤러리에서 숨김");
      const autoUpdateEl = byId("doc-st-auto-update");
      if (autoUpdateEl?.checked) parts.push("자동으로 업데이트");
      const scopeTplEl = byId("doc-st-scope-template");
      if (scopeTplEl) parts.push(scopeTplEl.checked ? "적용 범위: 이 서식 파일을 사용하는 새 문서" : "적용 범위: 이 문서만");
      if (styleExtra.tabs.length > 0) parts.push(`탭: ${styleExtra.tabs.length}개`);
      if (styleExtra.border) parts.push("테두리: " + Object.keys(styleExtra.border).length + "면");
      if (styleExtra.shade) parts.push(`음영: ${styleExtra.shade}`);
      if (styleExtra.frame) parts.push("프레임: " + styleExtra.frame.wrap);
      if (styleExtra.numbering) parts.push("번호 매기기: " + styleExtra.numbering.format);
      if (styleExtra.language) parts.push("언어: " + (LANGUAGE_NAMES[styleExtra.language] || styleExtra.language));
      if (styleExtra.shortcut) parts.push("바로 가기 키: " + styleExtra.shortcut);
      if (styleExtra.textFx || styleExtra.textFill || styleExtra.textOutline || styleExtra.textGlow || styleExtra.textShadow || styleExtra.textReflection) parts.push("텍스트 효과");
      const lines = [parts.join(", ")];
      if (basedOn) lines.push(`기준: ${basedOn}`);
      if (nextStyle) lines.push(`다음 단락: ${nextStyle}`);
      return lines.join("\n");
    };
    const syncToolbarState = () => {
      const dialog = byId("doc-style-edit-dialog");
      if (!dialog) return;
      for (const id of ["doc-st-bold", "doc-st-italic", "doc-st-underline"]) {
        const inp = byId(id);
        const lbl = inp?.closest?.(".doc-st-fmt-btn");
        if (lbl) lbl.classList.toggle("active", Boolean(inp?.checked));
      }
      const align = kit.val("doc-st-align");
      for (const btn of dialog.querySelectorAll("[data-st-align]")) {
        const active = btn.dataset.stAlign === align;
        btn.classList.toggle("active", active);
        btn.setAttribute("aria-pressed", active ? "true" : "false");
      }
      const lineNum = Number(kit.val("doc-st-line"));
      for (const btn of dialog.querySelectorAll("[data-st-line-preset]")) {
        const active = kit.val("doc-st-line").trim() !== "" && Number(btn.dataset.stLinePreset) === lineNum;
        btn.classList.toggle("active", active);
        btn.setAttribute("aria-pressed", active ? "true" : "false");
      }
    };
    const updatePreview = () => {
      const preview = byId("doc-st-preview");
      if (preview) {
        const font = kit.val("doc-st-font").trim();
        const size = Number(kit.val("doc-st-size"));
        const left = Number(kit.val("doc-st-left"));
        const first = Number(kit.val("doc-st-first"));
        const before = Number(kit.val("doc-st-before"));
        const after = Number(kit.val("doc-st-after"));
        const line = Number(kit.val("doc-st-line"));
        preview.style.fontFamily = font ? `"${font}", sans-serif` : "";
        preview.style.fontWeight = kit.checked("doc-st-bold") ? "700" : "";
        preview.style.fontStyle = kit.checked("doc-st-italic") ? "italic" : "";
        preview.style.textDecoration = kit.checked("doc-st-underline") ? "underline" : "";
        preview.style.color = kit.checked("doc-st-color-on") ? kit.val("doc-st-color") : "";
        preview.style.textAlign = kit.val("doc-st-align") || "";
        preview.style.fontSize = size >= 1 && size <= 72 ? Math.max(11, Math.min(22, size)) + "px" : "";
        preview.style.paddingLeft = kit.val("doc-st-left").trim() !== "" && Number.isFinite(left) ? Math.max(0, Math.min(48, Math.round(left * 2))) + "px" : "";
        preview.style.textIndent = kit.val("doc-st-first").trim() !== "" && Number.isFinite(first) ? Math.max(-24, Math.min(36, Math.round(first * 2))) + "px" : "";
        preview.style.marginTop = kit.val("doc-st-before").trim() !== "" && Number.isFinite(before) ? Math.max(0, Math.min(18, Math.round(before * 0.5))) + "px" : "";
        preview.style.marginBottom = kit.val("doc-st-after").trim() !== "" && Number.isFinite(after) ? Math.max(0, Math.min(18, Math.round(after * 0.5))) + "px" : "";
        preview.style.lineHeight = kit.val("doc-st-line").trim() !== "" && line >= 50 && line <= 400 ? String(line / 100) : "";
      }
      const summary = byId("doc-st-summary");
      if (summary) summary.textContent = formatSummary();
      syncToolbarState();
    };
    const bindPreview = () => {
      const dialog = byId("doc-style-edit-dialog");
      if (!dialog || dialog.dataset.eoPreviewBound === "1") return;
      dialog.dataset.eoPreviewBound = "1";
      dialog.addEventListener("input", updatePreview);
      dialog.addEventListener("change", updatePreview);
      const fireVal = (id, next) => {
        const el = byId(id);
        if (!el) return;
        el.value = String(next);
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      };
      for (const btn of dialog.querySelectorAll("[data-st-align]")) {
        btn.addEventListener("click", () => {
          const val = btn.dataset.stAlign;
          kit.setSelect("doc-st-align", kit.val("doc-st-align") === val ? "" : val);
          updatePreview();
        });
      }
      for (const btn of dialog.querySelectorAll("[data-st-line-preset]")) {
        btn.addEventListener("click", () => {
          const val = btn.dataset.stLinePreset;
          fireVal("doc-st-line", kit.val("doc-st-line").trim() === val ? "" : val);
          updatePreview();
        });
      }
      for (const btn of dialog.querySelectorAll("[data-st-para-step]")) {
        btn.addEventListener("click", () => {
          const delta = Number(btn.dataset.stParaStep) || 0;
          const cur = kit.val("doc-st-after").trim() === "" ? 0 : Number(kit.val("doc-st-after"));
          const next = Math.max(0, Math.min(400, (Number.isFinite(cur) ? cur : 0) + delta));
          fireVal("doc-st-after", next);
          updatePreview();
        });
      }
      for (const btn of dialog.querySelectorAll("[data-st-indent-step]")) {
        btn.addEventListener("click", () => {
          const delta = Number(btn.dataset.stIndentStep) || 0;
          const cur = kit.val("doc-st-left").trim() === "" ? 0 : Number(kit.val("doc-st-left"));
          const next = Math.max(0, Math.round(((Number.isFinite(cur) ? cur : 0) + delta) * 10) / 10);
          fireVal("doc-st-left", next.toFixed(1));
          updatePreview();
        });
      }
      const fmtBtn = byId("btn-doc-st-format");
      const fmtMenu = byId("doc-st-format-menu");
      const closeFmtMenu = () => {
        if (fmtMenu) fmtMenu.hidden = true;
        fmtBtn?.setAttribute?.("aria-expanded", "false");
      };
      fmtBtn?.addEventListener("click", (ev) => {
        ev.stopPropagation?.();
        if (!fmtMenu) return;
        const willOpen = fmtMenu.hidden;
        fmtMenu.hidden = !willOpen;
        fmtBtn.setAttribute("aria-expanded", willOpen ? "true" : "false");
      });
      const openStyleSubdialog = (action) => {
        if (action === "tabs") {
          host.__CONSORSOFFICE_DOC_WORD_TABS__?.openForStyle?.(env, styleExtra.tabs, (tabs) => {
            styleExtra.tabs = tabs;
            updatePreview();
          });
        } else if (action === "border") {
          host.__CONSORSOFFICE_DOC_PARA_BORDER__?.openForStyle?.(env, { border: styleExtra.border, shade: styleExtra.shade }, ({ border, shade }) => {
            styleExtra.border = border;
            styleExtra.shade = shade;
            updatePreview();
          });
        } else if (action === "language") {
          kit.setSelect("doc-st-lang-select", styleExtra.language || "");
          kit.note("doc-st-lang-status", "");
          kit.openDialog("doc-st-language-dialog");
        } else if (action === "frame") {
          const f = styleExtra.frame;
          kit.setSelect("doc-st-frame-wrap", f?.wrap ?? "around");
          kit.setSelect("doc-st-frame-hanchor", f?.hAnchor ?? "text");
          kit.setSelect("doc-st-frame-vanchor", f?.vAnchor ?? "text");
          kit.setSelect("doc-st-frame-halign", f?.hAlign ?? "left");
          kit.setSelect("doc-st-frame-valign", f?.vAlign ?? "top");
          const mm = (v) => (v === undefined || v === null ? "" : (v / TWIPS_PER_MM).toFixed(1));
          kit.setVal("doc-st-frame-top", mm(f?.top ?? 0));
          kit.setVal("doc-st-frame-bottom", mm(f?.bottom ?? 0));
          kit.setVal("doc-st-frame-left", mm(f?.left ?? 0));
          kit.setVal("doc-st-frame-right", mm(f?.right ?? 0));
          kit.setVal("doc-st-frame-width", mm(f?.width));
          kit.setVal("doc-st-frame-height", mm(f?.height));
          kit.note("doc-st-frame-status", "");
          kit.openDialog("doc-st-frame-dialog");
        } else if (action === "numbering") {
          const n = styleExtra.numbering;
          kit.setSelect("doc-st-num-kind", n?.kind ?? "ordered");
          kit.setSelect("doc-st-num-style", n?.numStyle ?? "decimal");
          kit.setVal("doc-st-num-format", n?.format ?? "%1.");
          kit.setVal("doc-st-num-start", String(n?.start ?? 1));
          kit.setVal("doc-st-num-indent", ((n?.indentTwips ?? 0) / TWIPS_PER_MM).toFixed(1));
          kit.note("doc-st-num-status", "");
          kit.openDialog("doc-st-numbering-dialog");
        } else if (action === "shortcut") {
          kit.setVal("doc-st-sc-current", styleExtra.shortcut || "(없음)");
          kit.setVal("doc-st-sc-new", styleExtra.shortcut || "");
          kit.note("doc-st-sc-status", "");
          kit.openDialog("doc-st-shortcut-dialog");
        } else if (action === "textfx") {
          host.__CONSORSOFFICE_DOC_FONT_DIALOG__?.openTextEffectsForStyle?.(env, styleExtra, (fx) => {
            Object.assign(styleExtra, fx);
            updatePreview();
          });
        }
      };
      for (const item of dialog.querySelectorAll("[data-st-format-action]")) {
        item.addEventListener("click", () => {
          const action = item.dataset.stFormatAction;
          closeFmtMenu();
          if (action === "font") {
            byId("doc-st-font")?.focus?.();
          } else if (action === "paragraph") {
            const panel = byId("doc-st-para-panel");
            if (panel) {
              panel.hidden = !panel.hidden;
              if (!panel.hidden) {
                host.__CONSORSOFFICE_CUSTOM_SELECT__?.enhanceCustomSelects?.(document, panel);
                byId("doc-st-align")?.focus?.();
              }
            }
          } else {
            openStyleSubdialog(action);
          }
        });
      }
      byId("btn-doc-st-lang-ok")?.addEventListener("click", () => {
        styleExtra.language = kit.val("doc-st-lang-select") || "";
        kit.closeDialog("doc-st-language-dialog");
        updatePreview();
      });
      byId("btn-doc-st-frame-ok")?.addEventListener("click", () => {
        const twips = (id) => {
          const raw = kit.val(id).trim();
          if (raw === "") return undefined;
          const n = Number(raw);
          return Number.isFinite(n) ? Math.round(n * TWIPS_PER_MM) : Number.NaN;
        };
        const top = twips("doc-st-frame-top");
        const bottom = twips("doc-st-frame-bottom");
        const left = twips("doc-st-frame-left");
        const right = twips("doc-st-frame-right");
        const width = twips("doc-st-frame-width");
        const height = twips("doc-st-frame-height");
        const bad = [top ?? 0, bottom ?? 0, left ?? 0, right ?? 0].some((v) => !(v >= 0 && v <= 31680))
          || (width !== undefined && !(width >= 1 && width <= 31680))
          || (height !== undefined && !(height >= 1 && height <= 31680));
        if (bad) return kit.note("doc-st-frame-status", "프레임 값은 0~558mm 사이여야 합니다");
        const frame = {
          wrap: kit.val("doc-st-frame-wrap"), top: top ?? 0, bottom: bottom ?? 0, left: left ?? 0, right: right ?? 0,
          hAnchor: kit.val("doc-st-frame-hanchor"), vAnchor: kit.val("doc-st-frame-vanchor"),
          hAlign: kit.val("doc-st-frame-halign"), vAlign: kit.val("doc-st-frame-valign"),
        };
        if (width !== undefined) frame.width = width;
        if (height !== undefined) frame.height = height;
        styleExtra.frame = frame;
        kit.closeDialog("doc-st-frame-dialog");
        updatePreview();
      });
      byId("btn-doc-st-num-ok")?.addEventListener("click", () => {
        const format = kit.val("doc-st-num-format").trim();
        const start = Number(kit.val("doc-st-num-start"));
        const indentMm = Number(kit.val("doc-st-num-indent"));
        const indentTwips = Number.isFinite(indentMm) ? Math.round(indentMm * TWIPS_PER_MM) : Number.NaN;
        if (!format || Array.from(format).length > 32 || /[\u0000-\u001f\u007f-\u009f]/.test(format)) {
          return kit.note("doc-st-num-status", "번호 서식은 1~32자로 입력하세요");
        }
        if (!Number.isInteger(start) || start < 1 || start > 9999) return kit.note("doc-st-num-status", "시작 번호는 1~9999 사이여야 합니다");
        if (!(indentTwips >= 0 && indentTwips <= 288000)) return kit.note("doc-st-num-status", "들여쓰기가 범위를 벗어났습니다");
        styleExtra.numbering = {
          kind: kit.val("doc-st-num-kind"), numStyle: kit.val("doc-st-num-style"), format, start, indentTwips,
        };
        kit.closeDialog("doc-st-numbering-dialog");
        updatePreview();
      });
      byId("btn-doc-st-sc-ok")?.addEventListener("click", () => {
        const shortcut = kit.val("doc-st-sc-new").trim();
        if (shortcut && (Array.from(shortcut).length > 32 || /[\u0000-\u001f\u007f-\u009f]/.test(shortcut))) {
          return kit.note("doc-st-sc-status", "바로 가기 키는 32자까지 입력할 수 있습니다");
        }
        styleExtra.shortcut = shortcut;
        kit.closeDialog("doc-st-shortcut-dialog");
        updatePreview();
      });
      dialog.addEventListener("click", (ev) => {
        if (fmtMenu && !fmtMenu.hidden && !ev.target.closest?.(".doc-st-format-wrap")) closeFmtMenu();
      });
      dialog.addEventListener("close", closeFmtMenu);
    };

    const names = () => [...BUILT_IN, ...stylesOf(env.editor).map((s) => s.name)];
    const renderGallery = (chosen) => {
      const grid = byId("doc-styles-gallery");
      if (!grid) return;
      const all = stylesOf(env.editor);
      const visibleNames = names().filter((n) => {
        const rawDef = all.find((s) => s.name === n);
        return !rawDef || rawDef.qFormat !== false;
      });
      const tiles = visibleNames.map((n) => {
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
    const openForm = (def, nameList = null, options = {}) => {
      editing = def ?? null;
      formNames = nameList || null;
      byId("doc-st-title").textContent = def ? "스타일 수정" : "서식에서 새 스타일 만들기";
      byId("doc-st-name").readOnly = Boolean(options.readOnlyName);
      showForm(kit, def, document, formNames || names());
      const dialog = byId("doc-style-edit-dialog");
      if (dialog && dialog.dataset.eoDraftClose !== "1") {
        dialog.dataset.eoDraftClose = "1";
        dialog.addEventListener("close", () => {
          if (draft) { draft = null; formNames = null; }
        });
      }
      host.__CONSORSOFFICE_ICONS__?.applyIcons?.(document, dialog);
      bindPreview();
      updatePreview();
      kit.openDialog("doc-style-edit-dialog");
    };
    const openStyleDraft = (e, def, nameList, onSave) => {
      env = e;
      draft = { name: def?.name || "", onSave };
      openForm(def, nameList, { readOnlyName: true });
    };
    draftApi = (e, def, nameList, onSave) => { env = e; draft = { name: def?.name || "", onSave }; openForm(def, nameList, { readOnlyName: true }); };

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
      suppressAutoUpdate = true;
      try {
        env.runs.withUndo(() => {
          storeStyles(env, stylesOf(env.editor).filter((s) => s.name !== name));
          syncTemplateStore({ name }, { remove: true });
          // The paragraphs keep the look they have and no longer name the style.
          for (const p of env.editor.querySelectorAll("[data-eo-style]")) if (p.dataset.eoStyle === name) delete p.dataset.eoStyle;
          return { changed: true };
        });
      } finally {
        suppressAutoUpdate = false;
      }
      showList();
      host.__CONSORSOFFICE_PAGES_TOC_SIDEBAR__?.syncPagesStyleAndMore?.(document);
      kit.note("doc-styles-status", "");
    });
    byId("btn-doc-st-ok")?.addEventListener("click", () => {
      const { style, problem } = readForm(kit, formNames || names(), stylesOf(env.editor), env.document, { allowReserved: Boolean(draft) });
      if (problem) return kit.note("doc-st-status", problem);
      if (draft) {
        const hook = draft.onSave;
        const name = draft.name;
        draft = null;
        formNames = null;
        if (name) style.name = name;
        kit.closeDialog("doc-style-edit-dialog");
        hook?.(style);
        feedback(env, "스타일 수정 완료: " + style.name);
        return;
      }
      const all = stylesOf(env.editor);
      const oldName = editing?.name ?? null;
      if (all.some((s) => styleNameKey(s.name) === styleNameKey(style.name) && s.name !== oldName)) return kit.note("doc-st-status", "같은 이름의 스타일이 있습니다");
      const migrateRef = (s) => {
        if (!oldName || s.name === oldName) return s;
        const next = { ...s };
        if (next.basedOn === oldName) next.basedOn = style.name;
        if (next.nextStyle === oldName) next.nextStyle = style.name;
        return next;
      };
      const nextAll = editing ? all.map((s) => (s.name === oldName ? style : migrateRef(s))) : [...all, style];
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
      suppressAutoUpdate = true;
      try {
        env.runs.withUndo(() => {
          storeStyles(env, nextAll);
          if (oldName && oldName !== style.name) syncTemplateStore({ name: oldName }, { remove: true });
          syncTemplateStore(style);
          // A changed style puts its new look on the paragraphs that name it.
          if (editing) {
            const eff = resolveStyleDef(nextAll, style);
            for (const p of env.editor.querySelectorAll("[data-eo-style]")) {
              if (p.dataset.eoStyle === oldName || p.dataset.eoStyle === style.name) look(env, p, eff, { clear: true });
            }
          }
          return { changed: true };
        });
      } finally {
        suppressAutoUpdate = false;
      }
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
  let draftApi = null;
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
  function openStyleDraft(env, def, nameList, onSave) {
    if (!installed) {
      installed = true;
      install(env);
    }
    draftApi?.(env, def, nameList, onSave);
  }
  host.__CONSORSOFFICE_DOC_STYLES__ = { BUILT_IN, stylesOf, resolveStyleDef, apply, FIELDS, afterDirectFormat, applyTemplateStyles, templateStyles: readTemplateStyles, storeStyles, openStyleDraft };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
