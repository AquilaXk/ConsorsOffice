(function (host) {
  "use strict";

  // 붙여넣기 옵션 > 그림 (`PD-557`): text or rich HTML of the clipboard turned into a picture when the clipboard carries no
  // picture file or picture. The blocks are the inert model of `doc-paste-model.js` (text and tables only); the drawing is
  // one SVG of text lines, which `doc-clipboard-images.js` rasterizes to PNG through the canvas the browser already draws
  // clipboard pictures with. No page markup or script is put in the SVG.

  const WIDTH = 720;
  const PADDING = 24;
  const DEFAULT_HALF_PT = 22;
  const LINE_RATIO = 1.45;
  const MAX_LINES = 600;
  const MAX_SVG_BYTES = 2 * 1024 * 1024;

  const XML_ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&apos;" };
  const xml = (text) => String(text ?? "").replace(/[&<>"']/g, (ch) => XML_ESCAPES[ch]);
  const hex = (value) => (/^[0-9a-f]{6}$/i.test(String(value ?? "")) ? "#" + String(value).toLowerCase() : "");
  const SAFE_FONT_RE = /^[^\u0000-\u001f"'\\;{}<>`]{1,64}$/u;
  const safeFontFamily = (fmt) => {
    const families = [];
    for (const raw of [fmt?.font, fmt?.eastfont]) {
      const name = typeof raw === "string" ? raw.trim() : "";
      if (name && SAFE_FONT_RE.test(name) && !families.includes(name)) families.push(name);
    }
    return families.length > 0 ? families.map((f) => `'${xml(f)}'`).join(", ") + ", sans-serif" : "sans-serif";
  };
  const px = (halfPt) => {
    const n = Number.isInteger(halfPt) && halfPt >= 8 && halfPt <= 400 ? halfPt : DEFAULT_HALF_PT;
    return Math.round(((n / 2) * 96) / 72 * 100) / 100;
  };
  const isWide = (ch) => /[\u1100-\u11ff\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\uff00-\uff60\uffe0-\uffe6]/u.test(ch);
  const charWidth = (ch, fontSize) => (ch === "\t" ? fontSize * 2 : fontSize * (isWide(ch) ? 1 : /[ilI1.,:;'|!]/.test(ch) ? 0.3 : /[MW@#%]/.test(ch) ? 0.86 : 0.56));

  function linePieces(blocks) {
    const out = [];
    for (const block of blocks) {
      if (!block) continue;
      if (block.type === "table") {
        for (const row of block.rows || []) {
          const cells = row.map((cell) => (cell.blocks || []).filter((b) => b.type === "text").map((b) => (b.runs || []).map((r) => r.text || (r.br ? " " : "")).join("")).join(" ").trim()).filter(Boolean);
          if (cells.length > 0) out.push({ runs: [{ text: cells.join("    "), fmt: {} }], list: null, align: null, heading: 0 });
        }
        continue;
      }
      if (block.type !== "text") continue;
      const runs = (block.runs || []).map((run) => (run.br ? { br: true } : { text: String(run.text ?? ""), fmt: run.fmt || {} }));
      out.push({ runs, list: block.list || null, align: block.align || null, heading: /^H([1-6])$/.exec(String(block.tag || "").toUpperCase())?.[1] || 0 });
    }
    return out;
  }

  function measureRun(text, fmt, heading) {
    const size = heading ? Math.max(px(fmt.size), Math.round(28 - Number(heading) * 3)) : px(fmt.size);
    let width = 0;
    for (const ch of String(text)) width += charWidth(ch, size);
    return { size, width };
  }

  function buildSvg(blocks) {
    const contentWidth = WIDTH - PADDING * 2;
    const lines = [];
    let y = PADDING;
    let overflow = false;
    for (const block of linePieces(blocks)) {
      let line = { pieces: [], width: 0, height: 0, align: block.align, marker: null };
      const flush = () => {
        if (line.pieces.length === 0) return;
        if (lines.length >= MAX_LINES) {
          overflow = true;
          return;
        }
        lines.push(line);
        line = { pieces: [], width: 0, height: 0, align: block.align, marker: null };
      };
      const prefix = block.list ? (block.list === "ol" ? "1. " : block.list === "task" ? "☐ " : "• ") : "";
      if (prefix) {
        const metric = measureRun(prefix, {}, block.heading);
        line.pieces.push({ text: prefix, fmt: {}, size: metric.size, width: metric.width });
        line.width += metric.width;
        line.height = Math.max(line.height, metric.size * LINE_RATIO);
      }
      let atLineStart = true;
      for (const run of block.runs) {
        if (run.br) {
          flush();
          atLineStart = true;
          continue;
        }
        const fmt = run.fmt || {};
        const base = block.heading ? { ...fmt, bold: true } : fmt;
        const metric = measureRun("가", base, block.heading);
        const fontSize = block.heading ? Math.max(px(base.size), Math.round(28 - Number(block.heading) * 3)) : px(base.size);
        let chunk = "";
        for (const ch of String(run.text)) {
          const w = charWidth(ch, fontSize);
          if (line.width + w > contentWidth && !atLineStart) {
            if (chunk) line.pieces.push({ text: chunk, fmt: base, size: fontSize, width: measureRun(chunk, base, block.heading).width });
            chunk = "";
            flush();
            atLineStart = true;
            if (overflow) break;
          }
          chunk += ch;
          line.width += w;
          line.height = Math.max(line.height, fontSize * LINE_RATIO, metric.size);
          atLineStart = false;
        }
        if (overflow) break;
        if (chunk) line.pieces.push({ text: chunk, fmt: base, size: fontSize, width: measureRun(chunk, base, block.heading).width });
      }
      if (overflow) break;
      flush();
      y += line.height || DEFAULT_HALF_PT * 0.7 * 1.4;
    }
    const height = Math.max(48, Math.ceil(y + PADDING));
    const parts = [`<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${height}" viewBox="0 0 ${WIDTH} ${height}">`, `<rect width="${WIDTH}" height="${height}" fill="#ffffff"/>`];
    let baseline = PADDING;
    for (const line of lines) {
      const lineHeight = line.height || 21.7;
      baseline += lineHeight;
      let x = PADDING;
      if (line.align === "center") x = Math.max(PADDING, (WIDTH - line.width) / 2);
      else if (line.align === "right" || line.align === "end") x = Math.max(PADDING, WIDTH - PADDING - line.width);
      for (const piece of line.pieces) {
        const fmt = piece.fmt || {};
        const scriptShift = fmt.superscript ? -piece.size * 0.35 : fmt.subscript ? piece.size * 0.2 : 0;
        const drawSize = fmt.superscript || fmt.subscript ? Math.round(piece.size * 0.72 * 100) / 100 : piece.size;
        const attrs = [];
        attrs.push(`x="${Math.round(x * 100) / 100}"`, `y="${Math.round((baseline - piece.size * 0.3 + scriptShift) * 100) / 100}"`, `font-family="${safeFontFamily(fmt)}"`, `font-size="${drawSize}"`, `fill="${hex(fmt.color) || "#000000"}"`);
        if (fmt.bold) attrs.push(`font-weight="bold"`);
        if (fmt.italic) attrs.push(`font-style="italic"`);
        const deco = [fmt.underline ? "underline" : "", fmt.strike ? "line-through" : ""].filter(Boolean).join(" ");
        if (deco) attrs.push(`text-decoration="${deco}"`);
        const hl = hex(fmt.highlight);
        if (hl) parts.push(`<rect x="${Math.round(x * 100) / 100}" y="${Math.round((baseline - piece.size) * 100) / 100}" width="${Math.ceil(piece.width)}" height="${Math.ceil(piece.size * 1.2)}" fill="${hl}"/>`);
        parts.push(`<text ${attrs.join(" ")} xml:space="preserve">${xml(piece.text)}</text>`);
        x += piece.width;
      }
    }
    parts.push("</svg>");
    const svg = parts.join("");
    if (overflow || svg.length > MAX_SVG_BYTES) return null;
    return { svg, width: WIDTH, height };
  }

  function hasDrawableBlock(blocks) {
    return Array.isArray(blocks) && blocks.some((b) => b?.type === "text" || b?.type === "table");
  }

  function blocksFromHtml(html, env) {
    const model = host.__CONSORSOFFICE_DOC_PASTE_MODEL__;
    const sanitize = host.__CONSORSOFFICE_DOC_PASTE_SANITIZE__;
    if (!model || !html || !sanitize?.sanitizeOfficeHtml || html.length > model.LIMITS.MAX_HTML_CHARS) return null;
    const parsed = model.parseHtml(sanitize.sanitizeOfficeHtml(html), env);
    return hasDrawableBlock(parsed.blocks) ? parsed.blocks : null;
  }

  function blocksFromClipboard(found, env) {
    const model = host.__CONSORSOFFICE_DOC_PASTE_MODEL__;
    if (!model) return null;
    const htmlBlocks = blocksFromHtml(String(found?.html ?? ""), env);
    if (htmlBlocks) return htmlBlocks;
    const rtf = String(found?.rtf ?? "");
    if (rtf) {
      const rtfHtml = typeof found._rtfHtml === "string" ? found._rtfHtml : host.__CONSORSOFFICE_DOC_RTF__?.rtfToHtml(rtf) || "";
      const rtfBlocks = blocksFromHtml(rtfHtml, env);
      if (rtfBlocks) return rtfBlocks;
    }
    const text = String(found?.text ?? "");
    if (!text) return null;
    const parsed = model.parseText(text);
    return hasDrawableBlock(parsed.blocks) ? parsed.blocks : null;
  }

  // Serializes a non-collapsed editor selection into the same inert paste model (PD-1103).
  function blocksFromRange(root, range, env) {
    const model = host.__CONSORSOFFICE_DOC_PASTE_MODEL__;
    if (!root || !range || range.collapsed || !model) return null;
    if (typeof range.cloneContents === "function") {
      const doc = root.ownerDocument || env?.document || host.document;
      const frag = range.cloneContents();
      if (frag && doc?.createElement) {
        const holder = doc.createElement("div");
        holder.appendChild(frag);
        if (typeof holder.innerHTML === "string" && holder.innerHTML.trim()) {
          const parsed = blocksFromHtml(holder.innerHTML, env);
          if (parsed) return parsed;
        }
      }
    }
    const text = String(range.toString?.() ?? "");
    if (!text) return null;
    const parsed = model.parseText(text);
    return hasDrawableBlock(parsed.blocks) ? parsed.blocks : null;
  }

  async function rasterizeBlocks(blocks, env) {
    if (!hasDrawableBlock(blocks)) return null;
    const built = buildSvg(blocks);
    if (!built) return null;
    const raster = host.__CONSORSOFFICE_DOC_CLIPBOARD_IMAGES__?.rasterizeToPngBytes;
    if (typeof raster !== "function") return null;
    try {
      return await raster({ kind: "svg", svg: built.svg }, built.width, built.height, env);
    } catch {
      return null;
    }
  }

  async function rasterize(found, env) {
    return rasterizeBlocks(blocksFromClipboard(found, env), env);
  }

  async function rasterizeSelection(root, range, env) {
    return rasterizeBlocks(blocksFromRange(root, range, env), env);
  }

  host.__CONSORSOFFICE_DOC_TEXT_PICTURE__ = { buildSvg, rasterize, rasterizeBlocks, rasterizeSelection, blocksFromClipboard, blocksFromRange };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
