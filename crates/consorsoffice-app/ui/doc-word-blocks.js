(function (host) {
  "use strict";

  // Clean-room WordprocessingML block codec (`ECMA-376-1` §17.3.1, §22.1, Part 4 §14.1.2, `PD-401` / `PD-405` / `PD-415`):
  //  - tab stops (`data-eo-tabs`: `"8000:right:dot;2000:center:none"`), rendered by `doc-word-tabs.js`;
  //  - paragraph borders (`data-eo-border`) & shading (`data-eo-shade`), mapped cleanly to CSS borders and fills;
  //  - drop cap paragraphs (`data-eo-dropcap`: `"3,drop"` or `"3,drop,283"`), floated beside the following body paragraph;
  //  - column breaks (`data-eo-col-break`) & user style names (`data-eo-style`);
  //  - anchored text boxes (`div.eo-textbox`) holding nested block paragraphs;
  //  - inline/block equations (`span.eo-math[data-eo-omml]`), rendered as MathML by `doc-word-math.js`.
  // Open side: `paragraph`, `mathSpec`. Save side: `paragraphKeys`, `mathRun`, `cleanStyles`, `cleanColumns`.

  const MAX_TABS = 64;
  const MAX_TAB_POSITION = 31680;
  const TAB_ALIGNS = ["left", "center", "right", "decimal", "bar"];
  const TAB_LEADERS = ["none", "dot", "hyphen", "underscore"];
  const BORDER_STYLES = ["single", "dot", "dashSmall", "dashed", "dashDot", "dashDotDot", "double", "triple", "thickThin", "thinThick", "thinThickThin", "thickMedium", "mediumThick", "tripleThick", "mediumThin", "thinMedium", "thinMediumThin", "wave", "thickWave", "diagonal", "heavy", "heavyAlt", "doubleThin", "doubleThinAlt", "dotDash"];
  const BORDER_SIDES = ["top", "right", "bottom", "left"];
  const WRAPS = ["square", "topBottom", "behind", "front"];
  const MAX_STYLES = 64;
  const MAX_STYLE_NAME = 64;
  const MAX_TEXT_BOX_PARAGRAPHS = 64;
  const BUILT_IN_STYLES = Object.freeze(["표준", "제목 1", "제목 2", "제목 3", "제목 4", "제목 5", "제목 6"]);
  const MAX_TEXT_BOX_EMU = 20116800;
  const MIN_TEXT_BOX_EMU = 36000;
  const HEX6 = /^[0-9A-F]{6}$/;
  const MAX_CAP_DISTANCE = 2880;
  const TWIPS_PER_PX = 15;
  const TWIPS_PER_MM = 1440 / 25.4;
  const PX_PER_PT = 96 / 72;
  const PX_PER_EMU = 1 / 9525;
  const CSS_BORDER = {
    single: "solid", dot: "dotted", dashSmall: "dashed", dashed: "dashed", dashDot: "dashed", dashDotDot: "dashed",
    double: "double", triple: "double", thickThin: "double", thinThick: "double", thinThickThin: "double",
    thickMedium: "double", mediumThick: "double", tripleThick: "double", mediumThin: "double", thinMedium: "double",
    thinMediumThin: "double", wave: "dotted", thickWave: "dotted", diagonal: "dashed", heavy: "solid",
    heavyAlt: "solid", doubleThin: "double", doubleThinAlt: "double", dotDash: "dashed",
  };

  const int = (v) => Number.isInteger(v);
  const hex = (v) => (typeof v === "string" && HEX6.test(v.toUpperCase()) ? v.toUpperCase() : "");
  const STYLE_CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/;
  const asciiLower = (s) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());
  const exactStyleName = (raw) => {
    if (typeof raw !== "string") return "";
    return raw && Array.from(raw).length <= MAX_STYLE_NAME && !STYLE_CONTROL_RE.test(raw) ? raw : "";
  };

  // ---- tab stops: "pos:align:leader;..."

  function decodeTabs(text) {
    const out = [];
    const seenPos = new Set();
    for (const part of String(text ?? "").split(";")) {
      const [pos, align, leader] = part.split(":");
      const p = Number(pos);
      if (!/^\d+$/.test(pos ?? "") || p > MAX_TAB_POSITION || !TAB_ALIGNS.includes(align) || !TAB_LEADERS.includes(leader)) continue;
      if (seenPos.has(p)) continue;
      seenPos.add(p);
      out.push({ pos: p, align, leader });
      if (out.length >= MAX_TABS) break;
    }
    return out.sort((a, b) => a.pos - b.pos);
  }

  const encodeTabs = (stops) => stops.map((t) => t.pos + ":" + t.align + ":" + t.leader).join(";");

  // ---- borders: "side=style,eighths,color|-,space;..."

  function decodeBorders(text) {
    const out = {};
    for (const part of String(text ?? "").split(";")) {
      const [side, rest] = part.split("=");
      const [style, eighths, color, space] = String(rest ?? "").split(",");
      const e = Number(eighths);
      const s = Number(space);
      if (!BORDER_SIDES.includes(side) || !BORDER_STYLES.includes(style) || !int(e) || e < 2 || e > 96 || !int(s) || s < 0 || s > 31) continue;
      if (color !== "-" && !hex(color)) continue;
      out[side] = { style, eighths: e, color: color === "-" ? "" : color, space: s };
    }
    return out;
  }

  const encodeBorders = (b) =>
    BORDER_SIDES.filter((side) => b[side])
      .map((side) => side + "=" + [b[side].style, b[side].eighths, b[side].color || "-", b[side].space].join(","))
      .join(";");

  // CSS shorthand border string (pixel width clamped >=1 or >=3 for double, line style, hex color).
  function borderCss(line) {
    const width = Math.max(line.style === "double" ? 3 : 1, Math.round((line.eighths / 8) * PX_PER_PT));
    return width + "px " + CSS_BORDER[line.style] + " #" + (line.color || "000000");
  }

  // Puts the border, the shading, the tab stops and the other data of a paragraph on `el` (an element or a spec's style and
  // data holders: `target.style` and `target.data`/`dataset` are assigned through the two small adapters below).
  function showLook(style, data, look) {
    for (const side of BORDER_SIDES) style["border" + side[0].toUpperCase() + side.slice(1)] = look.borders?.[side] ? borderCss(look.borders[side]) : "";
    const space = BORDER_SIDES.map((s) => look.borders?.[s]?.space ?? 0).reduce((a, b) => Math.max(a, b), 0);
    style.padding = look.borders && Object.keys(look.borders).length > 0 ? Math.round(space * PX_PER_PT) + "px" : "";
    style.backgroundColor = look.shade ? "#" + look.shade : "";
    const patternCss = look.shade && look.shadePattern && look.shadePattern !== "none"
      ? host.__CONSORSOFFICE_BORDER_STYLES__?.fillPatternCss?.(look.shadePattern, look.shadePatternColor || "000000") || ""
      : "";
    style.backgroundImage = patternCss;
    const set = (key, value) => {
      if (value) data[key] = value;
      else delete data[key];
    };
    set("eoBorder", look.borders && Object.keys(look.borders).length > 0 ? encodeBorders(look.borders) : "");
    set("eoShade", look.shade);
    set("eoShadePattern", look.shade && look.shadePattern && look.shadePattern !== "none" ? look.shadePattern : "");
    set("eoShadePatternColor", look.shade && look.shadePattern && look.shadePattern !== "none" ? (look.shadePatternColor || "000000") : "");
    set("eoTabs", look.tabs?.length > 0 ? encodeTabs(look.tabs) : "");
  }

  // ---- open: the decoded paragraph to a spec

  const el = (tag, attrs, data, children, style) => ({ t: "el", tag, attrs: attrs || {}, data: data || {}, style: style || {}, children: children || [] });

  // Text box outline (`data-eo-tb-line`, `data-eo-tb-line-w`, `data-eo-tb-dash`) & CSS writing mode (`data-eo-tb-dir`).
  const TB_DASHES = ["dashed", "dotted"];
  const TB_DIRECTIONS = ["rotate90", "rotate270"];
  const TB_DASH_CSS = { dashed: "dashed", dotted: "dotted" };
  const TB_WRITING = { rotate90: ["vertical-rl", "sideways"], rotate270: ["sideways-lr", "mixed"] };
  const TB_WARPS = ["textPlain", "textStop", "textTriangle", "textTriangleInverted", "textChevron", "textChevronInverted", "textRingInside", "textRingOutside", "textArchUp", "textArchDown", "textCircle", "textButton", "textArchUpPour", "textArchDownPour", "textCirclePour", "textButtonPour", "textCurveUp", "textCurveDown", "textCanUp", "textCanDown", "textWave1", "textWave2", "textDoubleWave1", "textWave4", "textInflate", "textDeflate", "textInflateBottom", "textDeflateBottom", "textInflateTop", "textDeflateTop", "textDeflateInflate", "textDeflateInflateDeflate", "textFadeRight", "textFadeLeft", "textFadeUp", "textFadeDown", "textSlantUp", "textSlantDown", "textCascadeUp", "textCascadeDown"];
  const TB_WARP_SET = new Set(TB_WARPS);
  const TB_WARP_ADJ = new Set(["adj", "adj1", "adj2"]);
  const MAX_WARP_ADJ = 21600000;
  const parseWarpAdj = (raw) => {
    const out = [];
    if (typeof raw === "string") {
      for (const part of raw.split(",")) {
        const [name, value] = part.split(":");
        const n = Number(value);
        if (!TB_WARP_ADJ.has(name) || !int(n) || Math.abs(n) > MAX_WARP_ADJ) continue;
        if (out.some(([k]) => k === name) || out.length >= 2) continue;
        out.push([name, n]);
      }
    } else if (raw && typeof raw === "object") {
      for (const [name, value] of Object.entries(raw)) {
        if (!TB_WARP_ADJ.has(name) || !int(value) || Math.abs(value) > MAX_WARP_ADJ) continue;
        if (out.some(([k]) => k === name) || out.length >= 2) continue;
        out.push([name, value]);
      }
    }
    return out;
  };
  const warpOf = (value) => {
    if (!value) return null;
    if (typeof value === "string") return TB_WARP_SET.has(value) ? { preset: value, adj: [] } : null;
    if (typeof value !== "object" || !TB_WARP_SET.has(value.preset)) return null;
    return { preset: value.preset, adj: parseWarpAdj(value.adj) };
  };

  // The checked look of a box from its payload entry (`outlineColor`, `outlineEighths`, `outlineDash`, `direction`).
  function boxLook(entry) {
    const look = {};
    if (hex(entry.outlineColor)) look.color = hex(entry.outlineColor);
    if (int(entry.outlineEighths) && entry.outlineEighths >= 2 && entry.outlineEighths <= 96) look.eighths = entry.outlineEighths;
    if (TB_DASHES.includes(entry.outlineDash)) look.dash = entry.outlineDash;
    if (TB_DIRECTIONS.includes(entry.direction)) look.direction = entry.direction;
    const warp = warpOf(entry.warp);
    if (warp) look.warp = { preset: warp.preset, adj: typeof entry.warp === "string" ? parseWarpAdj(entry.warpAdj) : warp.adj };
    return look;
  }

  // The data a look is kept as on the box element; an absent value is an empty string (the caller deletes it).
  const boxData = (look) => ({
    eoTbLine: look.color ?? "",
    eoTbLineW: look.eighths ? String(look.eighths) : "",
    eoTbDash: look.dash ?? "",
    eoTbDir: look.direction ?? "",
    eoTbWarp: look.warp?.preset ?? "",
    eoTbWarpAdj: (look.warp?.adj || []).map(([name, value]) => `${name}:${value}`).join(","),
  });

  // The inline style of a box for its look and whether it has an outline (without a color the stylesheet's outline stays).
  function boxStyle(look, border) {
    const [mode, orientation] = TB_WRITING[look.direction] ?? ["", ""];
    return {
      borderColor: border && look.color ? "#" + look.color : "",
      borderWidth: border && look.eighths ? Math.max(1, Math.round((look.eighths / 8) * PX_PER_PT)) + "px" : "",
      borderStyle: border && look.dash ? TB_DASH_CSS[look.dash] : "",
      writingMode: mode,
      textOrientation: orientation,
    };
  }

  function textBoxSpec(box, buildNodes) {
    const w = box.widthEmu;
    const h = box.heightEmu;
    const wrap = WRAPS.includes(box.wrap) ? box.wrap : "square";
    if (!int(w) || !int(h) || w < MIN_TEXT_BOX_EMU || h < MIN_TEXT_BOX_EMU || w > MAX_TEXT_BOX_EMU || h > MAX_TEXT_BOX_EMU) return null;
    const children = buildNodes(Array.isArray(box.paragraphs) ? box.paragraphs.slice(0, MAX_TEXT_BOX_PARAGRAPHS) : []);
    if (children.length === 0) children.push(el("p", {}, {}, [el("br")]));
    const look = boxLook(box);
    const style = { width: Math.round(w * PX_PER_EMU) + "px", minHeight: "", height: Math.round(h * PX_PER_EMU) + "px", ...boxStyle(look, box.border === true) };
    const fill = hex(box.fill);
    if (fill) style.backgroundColor = "#" + fill;
    const data = { eoTextbox: "1", eoTbWrap: wrap, eoTbW: String(w), eoTbH: String(h) };
    for (const [key, value] of Object.entries(boxData(look))) if (value) data[key] = value;
    if (fill) data.eoTbFill = fill;
    if (box.border === true) data.eoTbBorder = "1";
    const cleanAlt = host.__CONSORSOFFICE_A11Y_CORE__?.cleanAltText || host.__CONSORSOFFICE_SAVE_PAYLOAD_TABLE__?.cleanAltText;
    const altVal = typeof box.alt === "string" ? (cleanAlt ? cleanAlt(box.alt) : box.alt.trim().slice(0, 1024)) : "";
    if (altVal) data.eoAlt = altVal;
    return el("div", { class: "eo-textbox", contenteditable: "true" }, data, children, style);
  }

  // The look of a decoded paragraph on its spec; `buildNodes` makes the specs of the paragraphs of a text box.
  function paragraph(spec, block, buildNodes) {
    spec.style ??= {};
    spec.data ??= {};
    spec.children ??= [];
    const tabs = Array.isArray(block.tabs) ? decodeTabs(block.tabs.map((t) => t?.pos + ":" + t?.align + ":" + t?.leader).join(";")) : [];
    const borders = {};
    for (const side of BORDER_SIDES) {
      const line = block.border?.[side];
      if (line) Object.assign(borders, decodeBorders(side + "=" + [line.style, line.eighths, line.color || "-", line.space ?? 0].join(",")));
    }
    showLook(spec.style, spec.data, { tabs, borders, shade: hex(block.shade) });
    const cap = block.dropCap;
    if (cap && int(cap.lines) && cap.lines >= 2 && cap.lines <= 10) {
      const distance = int(cap.distance) && cap.distance > 0 && cap.distance <= MAX_CAP_DISTANCE ? cap.distance : 0;
      spec.data.eoDropcap = cap.lines + "," + (cap.margin === true ? "margin" : "drop") + (distance > 0 ? "," + distance : "");
      if (distance > 0) spec.style.marginRight = Math.round(distance / TWIPS_PER_PX) + "px";
    }
    if (block.columnBreak === true) spec.data.eoColBreak = "1";
    if (block.suppressLineNumbers === true) spec.data.eoSuppressLn = "1";
    const styleName = exactStyleName(block.styleName);
    if (styleName) spec.data.eoStyle = styleName;
    if (typeof block.sourceXml === "string" && block.sourceXml && typeof block.sourceFp === "string" && /^[0-9a-f]{16}$/i.test(block.sourceFp)) {
      spec.data.eoSrcXml = block.sourceXml;
      spec.data.eoSrcFp = block.sourceFp.toLowerCase();
    }
    const look = block.columnLook;
    if (look && (look.separator === true || look.narrow === "first" || look.narrow === "last")) spec.data.eoColLook = (look.separator === true ? 1 : 0) + "," + (look.narrow ?? "none");
    if (typeof block.outline === "number" && Number.isInteger(block.outline) && block.outline >= 1 && block.outline <= 9) {
      spec.data.eoOutline = String(block.outline);
    }
    for (const box of Array.isArray(block.textBoxes) ? block.textBoxes.slice(0, 256) : []) {
      const boxSpec = buildNodes ? textBoxSpec(box, buildNodes) : null;
      if (boxSpec) spec.children.push(boxSpec);
    }
    return spec;
  }

  // The inline span of an equation: it holds the OMML and its linear text; `doc-word-math.js` adds the MathML.
  const mathSpec = (run) => el("span", { class: "eo-math", contenteditable: "false" }, { eoOmml: run.math, eoMathText: String(run.text ?? "") });

  // ---- save: the editor to the payload

  // The run an equation stands for.
  function mathRun(node) {
    const omml = node.dataset?.eoOmml;
    if (typeof omml !== "string" || !omml.startsWith("<m:oMath")) return null;
    const conv = host.__CONSORSOFFICE_DOC_MATH_CONVERT__;
    if (conv?.withinBounds && !conv.withinBounds(omml)) return null;
    return { text: String(node.dataset.eoMathText ?? ""), math: omml, _keepEmpty: true };
  }

  // A text box element as the payload's `textBoxes` entry; `collect` reads the paragraphs inside (`collectDocBlocks`).
  function textBoxEntry(box, collect) {
    const d = box.dataset;
    const w = Number(d.eoTbW);
    const h = Number(d.eoTbH);
    if (!int(w) || !int(h) || w < MIN_TEXT_BOX_EMU || h < MIN_TEXT_BOX_EMU || w > MAX_TEXT_BOX_EMU || h > MAX_TEXT_BOX_EMU) return null;
    const entry = { widthEmu: w, heightEmu: h, wrap: WRAPS.includes(d.eoTbWrap) ? d.eoTbWrap : "square", border: d.eoTbBorder === "1" };
    if (hex(d.eoTbFill)) entry.fill = hex(d.eoTbFill);
    const look = boxLook({ outlineColor: d.eoTbLine, outlineEighths: Number(d.eoTbLineW), outlineDash: d.eoTbDash, direction: d.eoTbDir, warp: d.eoTbWarp, warpAdj: d.eoTbWarpAdj });
    if (look.color) entry.outlineColor = look.color;
    if (look.eighths) entry.outlineEighths = look.eighths;
    if (look.dash) entry.outlineDash = look.dash;
    if (look.direction) entry.direction = look.direction;
    if (look.warp) {
      entry.warp = { preset: look.warp.preset };
      if (look.warp.adj.length > 0) entry.warp.adj = Object.fromEntries(look.warp.adj);
    }
    const cleanAlt = host.__CONSORSOFFICE_A11Y_CORE__?.cleanAltText || host.__CONSORSOFFICE_SAVE_PAYLOAD_TABLE__?.cleanAltText;
    const altOut = typeof d.eoAlt === "string" ? (cleanAlt ? cleanAlt(d.eoAlt) : d.eoAlt.trim().slice(0, 1024)) : "";
    if (altOut) entry.alt = altOut;
    entry.paragraphs = collect(box)
      .filter((b) => b.type === "paragraph")
      .slice(0, MAX_TEXT_BOX_PARAGRAPHS)
      .map(({ textBoxes: _boxes, columns: _columns, ...rest }) => rest);
    return entry;
  }

  // The payload keys of PD-401 that a paragraph element carries.
  function paragraphKeys(node, collect) {
    const d = node.dataset || {};
    const out = {};
    const tabs = decodeTabs(d.eoTabs);
    if (tabs.length > 0) out.tabs = tabs;
    const borders = decodeBorders(d.eoBorder);
    if (Object.keys(borders).length > 0) {
      out.border = Object.fromEntries(Object.entries(borders).map(([side, l]) => [side, { style: l.style, eighths: l.eighths, space: l.space, ...(l.color ? { color: l.color } : {}) }]));
    }
    if (hex(d.eoShade)) out.shade = hex(d.eoShade);
    const cap = /^(\d+),(drop|margin)(?:,(\d+))?$/.exec(d.eoDropcap ?? "");
    if (cap && Number(cap[1]) >= 2 && Number(cap[1]) <= 10) {
      out.dropCap = { lines: Number(cap[1]), margin: cap[2] === "margin" };
      if (Number(cap[3]) > 0 && Number(cap[3]) <= MAX_CAP_DISTANCE) out.dropCap.distance = Number(cap[3]);
    }
    if (d.eoColBreak === "1") out.columnBreak = true;
    if (d.eoSuppressLn === "1") out.suppressLineNumbers = true;
    if (typeof d.eoOutline === "string" && /^[1-9]$/.test(d.eoOutline)) out.outline = Number(d.eoOutline);
    const styleName = exactStyleName(d.eoStyle);
    if (styleName) out.styleName = styleName;
    if (typeof d.eoSrcXml === "string" && d.eoSrcXml && typeof d.eoSrcFp === "string" && /^[0-9a-f]{16}$/i.test(d.eoSrcFp)) {
      out.sourceXml = d.eoSrcXml;
      out.sourceFp = d.eoSrcFp.toLowerCase();
    }
    const look = /^([01]),(none|first|last)$/.exec(d.eoColLook ?? "");
    if (look && (look[1] === "1" || look[2] !== "none")) out.columnLook = { separator: look[1] === "1", narrow: look[2] };
    if (collect) {
      const boxes = Array.from(node.children || []).filter((c) => c.dataset?.eoTextbox === "1").map((b) => textBoxEntry(b, collect)).filter(Boolean);
      if (boxes.length > 0) out.textBoxes = boxes.slice(0, 256);
    }
    return out;
  }

  // ---- the document settings in `eoWordMeta`

  // The names the word processor gives its own styles; the engine refuses them for a style of the user.
  // The same rule as `is_reserved_style_name` and `heading_level_from_name` of the engine (`rich_word_blocks.rs`, `rich_xml.rs`):
  // the names compare without regard to ASCII case, a heading is `Title` or `heading`, `outline`, `제목`, `개요` and a number up
  // to 255 with white space, `_` or `-` between and around them, and `TOC` starts the table-of-contents styles.
  const RESERVED = new Set(["표준", "본문", "normal", "caption", "hyperlink", "list bullet", "list number", "table normal", "header", "footer", "default paragraph font"]);
  const SEPARATORS = /^[\s_-]+|[\s_-]+$/g;
  function isHeadingName(name) {
    const s = String(name).replace(SEPARATORS, "");
    if (asciiLower(s) === "title") return true;
    const m = /^(?:heading|outline|제목|개요)[\s_-]*\+?(\d+)$/i.exec(s);
    return Boolean(m) && Number(m[1]) <= 255;
  }
  const isReservedStyleName = (name) => RESERVED.has(asciiLower(String(name))) || isHeadingName(name) || asciiLower(String(name)).startsWith("toc");

  const LINE_KINDS = ["atLeast", "exact", "between"];
  const STYLE_TYPES = ["paragraph", "character", "linked"];
  const STYLE_LANGUAGES = ["ko-KR", "en-US", "en-GB", "ja-JP", "zh-CN", "zh-TW"];
  const FRAME_WRAPS = ["around", "none", "topBottom", "through", "behind", "inFront"];
  const FRAME_H_ANCHORS = ["margin", "page", "text", "column"];
  const FRAME_V_ANCHORS = ["margin", "page", "text", "paragraph", "line"];
  const FRAME_H_ALIGNS = ["left", "center", "right", "inside", "outside"];
  const FRAME_V_ALIGNS = ["top", "center", "bottom", "inside", "outside"];
  const NUMBERING_KINDS = ["bullet", "ordered", "multilevel"];
  const NUMBERING_STYLES = ["decimal", "lower-alpha", "upper-alpha", "lower-roman", "upper-roman", "hangul", "disc", "circle", "square"];
  const MAX_STYLE_FRAME_TWIPS = 31680;
  const MAX_STYLE_NUMBERING_INDENT = 288000;
  const MAX_STYLE_FORMAT_CHARS = 32;
  const MAX_SHORTCUT_CHARS = 32;
  const FX_MAX = 4095;
  function cleanStyleTabs(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    const seen = new Set();
    for (const t of raw) {
      const pos = t?.pos;
      if (!int(pos) || pos < 0 || pos > MAX_TAB_POSITION || seen.has(pos)) continue;
      if (!TAB_ALIGNS.includes(t.align) || !TAB_LEADERS.includes(t.leader)) continue;
      seen.add(pos);
      out.push({ pos, align: t.align, leader: t.leader });
      if (out.length >= MAX_TABS) break;
    }
    return out.sort((a, b) => a.pos - b.pos);
  }
  function cleanStyleBorders(raw) {
    if (!raw || typeof raw !== "object") return null;
    const out = {};
    for (const side of BORDER_SIDES) {
      const line = raw[side];
      if (!line || typeof line !== "object") continue;
      const e = line.eighths;
      const sp = line.space;
      if (!BORDER_STYLES.includes(line.style) || !int(e) || e < 2 || e > 96 || !int(sp) || sp < 0 || sp > 31) continue;
      if (line.color && !hex(line.color)) continue;
      out[side] = { style: line.style, eighths: e, color: line.color ? hex(line.color) : "", space: sp };
    }
    return Object.keys(out).length > 0 ? out : null;
  }
  function cleanStyleFrame(raw) {
    if (!raw || typeof raw !== "object") return null;
    const token = (key, allowed, fallback) => (allowed.includes(raw[key]) ? raw[key] : raw[key] === undefined ? fallback : null);
    const wrap = token("wrap", FRAME_WRAPS, "around");
    const hAnchor = token("hAnchor", FRAME_H_ANCHORS, "text");
    const vAnchor = token("vAnchor", FRAME_V_ANCHORS, "text");
    const hAlign = token("hAlign", FRAME_H_ALIGNS, "left");
    const vAlign = token("vAlign", FRAME_V_ALIGNS, "top");
    if (wrap === null || hAnchor === null || vAnchor === null || hAlign === null || vAlign === null) return null;
    const dist = (v, fallback) => (v === undefined ? fallback : int(v) && v >= 0 && v <= MAX_STYLE_FRAME_TWIPS ? v : null);
    const top = dist(raw.top, 0);
    const bottom = dist(raw.bottom, 0);
    const left = dist(raw.left, 0);
    const right = dist(raw.right, 0);
    const size = (v) => (v === undefined || v === null ? undefined : int(v) && v >= 1 && v <= MAX_STYLE_FRAME_TWIPS ? v : null);
    const width = size(raw.width);
    const height = size(raw.height);
    if ([top, bottom, left, right, width, height].includes(null)) return null;
    const out = { wrap, top, bottom, left, right, hAnchor, vAnchor, hAlign, vAlign };
    if (width !== undefined) out.width = width;
    if (height !== undefined) out.height = height;
    return out;
  }
  function cleanStyleNumbering(raw) {
    if (!raw || typeof raw !== "object") return null;
    if (!NUMBERING_KINDS.includes(raw.kind) || !NUMBERING_STYLES.includes(raw.numStyle)) return null;
    const format = typeof raw.format === "string" ? raw.format.trim() : "";
    if (!format || Array.from(format).length > MAX_STYLE_FORMAT_CHARS || /[\u0000-\u001f\u007f-\u009f]/.test(format)) return null;
    const start = raw.start === undefined ? 1 : raw.start;
    const indentTwips = raw.indentTwips === undefined ? 0 : raw.indentTwips;
    if (!int(start) || start < 1 || start > 9999) return null;
    if (!int(indentTwips) || indentTwips < 0 || indentTwips > MAX_STYLE_NUMBERING_INDENT) return null;
    return { kind: raw.kind, numStyle: raw.numStyle, format, start, indentTwips };
  }
  function cleanStyleAdvanced(s) {
    const out = {};
    if (s.textFx !== undefined) {
      const valid = host.__CONSORSOFFICE_DOC_TEXT_FX__?.valid?.(s.textFx);
      if (int(s.textFx) && s.textFx >= 0 && s.textFx <= FX_MAX && valid !== false) out.textFx = s.textFx;
    }
    for (const key of ["underlineColor", "textFill", "textOutline", "textGlow"]) {
      if (hex(s[key])) out[key] = hex(s[key]);
    }
    if (int(s.textOutlineWidth) && s.textOutlineWidth >= 1 && s.textOutlineWidth <= 400) out.textOutlineWidth = s.textOutlineWidth;
    if (s.textShadow === true) out.textShadow = true;
    if (s.textReflection === true) out.textReflection = true;
    return out;
  }
  function cleanStyleRef(raw) {
    if (typeof raw !== "string") return "";
    const v = raw.trim();
    if (!v || Array.from(v).length > MAX_STYLE_NAME || STYLE_CONTROL_RE.test(v)) return "";
    return v;
  }
  function cleanStyles(raw) {
    const candidates = [];
    const seenNames = new Set();
    for (const s of Array.isArray(raw) ? raw : []) {
      if (!s || typeof s !== "object" || typeof s.name !== "string") continue;
      const name = s.name.trim();
      if (!name || Array.from(name).length > MAX_STYLE_NAME || STYLE_CONTROL_RE.test(name) || isReservedStyleName(name)) continue;
      const nameKey = asciiLower(name);
      if (seenNames.has(nameKey)) continue;
      seenNames.add(nameKey);
      candidates.push({ raw: s, style: { name } });
      if (candidates.length >= MAX_STYLES) break;
    }
    const names = new Set(candidates.map((c) => c.style.name));
    const knownRef = (ref, own) => Boolean(ref) && ref !== own && (names.has(ref) || BUILT_IN_STYLES.includes(ref));
    for (const { raw: s, style } of candidates) {
      if (STYLE_TYPES.includes(s.styleType) && s.styleType !== "paragraph") style.styleType = s.styleType;
      const basedOn = cleanStyleRef(s.basedOn);
      if (knownRef(basedOn, style.name)) style.basedOn = basedOn;
      const nextStyle = cleanStyleRef(s.nextStyle);
      if (nextStyle && (names.has(nextStyle) || BUILT_IN_STYLES.includes(nextStyle))) style.nextStyle = nextStyle;
      if (typeof s.font === "string") {
        const font = s.font.trim();
        if (font && Array.from(font).length <= MAX_STYLE_NAME && !STYLE_CONTROL_RE.test(font)) style.font = font;
      }
      if (typeof s.color === "string" && s.color) {
        const color = hex(s.color);
        if (color) style.color = color;
      }
      if (["left", "center", "right", "justify", "distribute"].includes(s.align)) style.align = s.align;
      for (const [key, lo, hi] of [["sizeHalfPt", 2, 1638], ["leftIndentTwips", 0, 288000], ["firstLineIndentTwips", -288000, 288000], ["spaceBeforeTwips", 0, 8000], ["spaceAfterTwips", 0, 8000]]) {
        if (int(s[key]) && s[key] >= lo && s[key] <= hi) style[key] = s[key];
      }
      // The other line spacing rules (at least, exactly, between lines) name their kind and give twips; a multiple has no kind.
      // A broken kind/twips pair drops both forms instead of falling back to a stale multiple.
      const hasKindForm = Object.hasOwn(s, "lineSpacingKind") || Object.hasOwn(s, "lineSpacingTwips");
      if (hasKindForm) {
        if (LINE_KINDS.includes(s.lineSpacingKind) && int(s.lineSpacingTwips) && s.lineSpacingTwips >= 1 && s.lineSpacingTwips <= 31680) {
          style.lineSpacingKind = s.lineSpacingKind;
          style.lineSpacingTwips = s.lineSpacingTwips;
        }
      } else if (int(s.lineSpacingPercent) && s.lineSpacingPercent >= 1 && s.lineSpacingPercent <= 1000) {
        style.lineSpacingPercent = s.lineSpacingPercent;
      }
      for (const key of ["bold", "italic", "underline"]) if (s[key] === true) style[key] = true;
      const tabs = cleanStyleTabs(s.tabs);
      if (tabs.length > 0) style.tabs = tabs;
      const border = cleanStyleBorders(s.border);
      if (border) style.border = border;
      if (hex(s.shade)) style.shade = hex(s.shade);
      const frame = cleanStyleFrame(s.frame);
      if (frame) style.frame = frame;
      const numbering = cleanStyleNumbering(s.numbering);
      if (numbering) style.numbering = numbering;
      if (STYLE_LANGUAGES.includes(s.language)) style.language = s.language;
      if (typeof s.shortcut === "string" && s.shortcut.trim() && Array.from(s.shortcut).length <= MAX_SHORTCUT_CHARS && !/[\u0000-\u001f\u007f-\u009f]/.test(s.shortcut)) {
        style.shortcut = s.shortcut.trim();
      }
      Object.assign(style, cleanStyleAdvanced(s));
      if (s.qFormat === false) style.qFormat = false;
      if (s.autoUpdate === true) style.autoUpdate = true;
      if (s.scope === "template") style.scope = "template";
    }
    // A cycle in a stored `basedOn` chain breaks the chain instead of looping or silently resolving part of it.
    const byName = new Map(candidates.map((c) => [c.style.name, c.style]));
    for (const candidate of candidates) {
      if (!candidate.style.basedOn) continue;
      const path = [];
      const visited = new Set();
      let cur = candidate.style;
      while (cur?.basedOn) {
        if (visited.has(cur.name)) {
          for (const item of path) delete item.basedOn;
          break;
        }
        visited.add(cur.name);
        path.push(cur);
        cur = byName.get(cur.basedOn);
      }
    }
    return candidates.map((c) => c.style);
  }

  function cleanColumns(raw) {
    if (!raw || typeof raw !== "object") return null;
    const gap = int(raw.gap) && raw.gap >= 0 && raw.gap <= 5000 ? raw.gap : 720;
    const narrow = raw.narrow === "first" || raw.narrow === "last" ? raw.narrow : "none";
    const sep = raw.sep === true;
    const w1Mm = Number.isFinite(raw.w1Mm) && raw.w1Mm >= 10 && raw.w1Mm <= 400 ? Math.round(raw.w1Mm * 10) / 10 : undefined;
    const w2Mm = Number.isFinite(raw.w2Mm) && raw.w2Mm >= 10 && raw.w2Mm <= 400 ? Math.round(raw.w2Mm * 10) / 10 : undefined;
    const gapMm = (v) => Number.isFinite(v) && v >= 0 && Math.round(v * TWIPS_PER_MM) <= 65535;
    const widthMm = (v) => Number.isFinite(v) && v >= 10 && v <= 400;
    const widthsMm = Array.isArray(raw.widthsMm) && raw.widthsMm.length >= 3 && raw.widthsMm.length <= 16 && raw.widthsMm.every(widthMm)
      ? raw.widthsMm.map((v) => Math.round(v * 10) / 10) : undefined;
    const gapsMm = Array.isArray(raw.gapsMm) && raw.gapsMm.length >= 3 && raw.gapsMm.length <= 16 && raw.gapsMm.every(gapMm)
      ? raw.gapsMm.map((v) => Math.round(v * 10) / 10) : undefined;
    const dims = widthsMm && gapsMm && widthsMm.length === gapsMm.length ? { widthsMm, gapsMm } : {};
    if (gap === 720 && !sep && narrow === "none" && Object.keys(dims).length === 0) return null;
    return { gap, sep, narrow, ...(narrow !== "none" && w1Mm && w2Mm ? { w1Mm, w2Mm } : {}), ...dims };
  }

  host.__CONSORSOFFICE_DOC_WORD_BLOCKS__ = {
    TAB_ALIGNS, TAB_LEADERS, BORDER_STYLES, BORDER_SIDES, BUILT_IN_STYLES, decodeTabs, encodeTabs, decodeBorders, encodeBorders, borderCss, showLook,
    paragraph, mathSpec, mathRun, textBoxEntry, boxLook, boxData, boxStyle, paragraphKeys, cleanStyles, cleanColumns, isReservedStyleName,
    STYLE_LANGUAGES, FRAME_WRAPS, FRAME_H_ANCHORS, FRAME_V_ANCHORS, FRAME_H_ALIGNS, FRAME_V_ALIGNS, NUMBERING_KINDS, NUMBERING_STYLES,
    cleanStyleTabs, cleanStyleBorders, cleanStyleFrame, cleanStyleNumbering,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
