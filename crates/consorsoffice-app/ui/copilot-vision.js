// ConsorsOffice 코파일럿 멀티모달 비전 입력 (PD-575): 첨부 이미지·현재 슬라이드·스캔 PDF 쪽을
// 비전 지원 모델 요청의 이미지 파트로 만들고, 비전 미지원 모델·실패 시 기존 텍스트 경로로 폴백한다.

(function (host) {
  "use strict";

  const MAX_TURN_IMAGES = 4;
  const MAX_IMAGE_BYTES = 640 * 1024;
  const MAX_TOTAL_IMAGE_BYTES = 2 * 1024 * 1024;
  const MAX_IMAGE_FILE_BYTES = 16 * 1024 * 1024;
  const MAX_IMAGE_EDGE = 960;
  const SLIDE_IMAGE_WIDTH = 1280;
  const SLIDE_IMAGE_EDGE_MAX = 1280;
  const SLIDE_IMAGE_EDGE_MIN = 240;
  const MAX_SCANNED_TEXT_CHARS = 4;
  const IMAGE_EXTS = Object.freeze({ ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" });
  const IMAGE_TYPES = new Set(Object.values(IMAGE_EXTS));
  const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const round2 = (v) => Math.round(v * 100) / 100;

  function sanitizeLabel(raw) {
    return String(raw ?? "").replace(/[\r\n\t\u0000-\u001F\u007F]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 128);
  }

  function extOf(name) {
    const clean = sanitizeLabel(name).toLowerCase();
    const dot = clean.lastIndexOf(".");
    return dot > 0 ? clean.slice(dot) : "";
  }

  function bytesToBase64(bytes) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
    const utils = host.__CONSORSOFFICE_SHEET_UTILS__;
    if (typeof utils?.bytesToBase64 === "function") return utils.bytesToBase64(u8, (bin) => host.btoa(bin));
    const enc = host.btoa;
    if (typeof enc !== "function") return "";
    let bin = "";
    for (let i = 0; i < u8.length; i += 1) bin += String.fromCharCode(u8[i]);
    return enc(bin);
  }

  function base64ToBytes(data) {
    const utils = host.__CONSORSOFFICE_SHEET_UTILS__;
    if (typeof utils?.base64ToBytes === "function") return utils.base64ToBytes(data, (bin) => host.atob(bin));
    const dec = host.atob;
    if (typeof dec !== "function") return null;
    try {
      const bin = dec(data);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
      return out;
    } catch {
      return null;
    }
  }

  function decodedBase64Bytes(data) {
    const s = String(data ?? "");
    if (!s || s.length % 4 !== 0 || !BASE64_RE.test(s)) return -1;
    const padding = s.endsWith("==") ? 2 : s.endsWith("=") ? 1 : 0;
    return (s.length / 4) * 3 - padding;
  }

  function sniffMediaType(bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.length < 4) return "";
    if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47 && bytes[4] === 0x0D && bytes[5] === 0x0A && bytes[6] === 0x1A && bytes[7] === 0x0A) return "image/png";
    if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) return "image/jpeg";
    if (bytes.length >= 6) {
      const head = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5]);
      if (head === "GIF87a" || head === "GIF89a") return "image/gif";
    }
    if (bytes.length >= 12) {
      const riff = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
      const webp = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
      if (riff === "RIFF" && webp === "WEBP") return "image/webp";
    }
    return "";
  }

  function imagePayload(mediaType, label, data) {
    const bytes = decodedBase64Bytes(data);
    if (!IMAGE_TYPES.has(mediaType) || bytes <= 0 || bytes > MAX_IMAGE_BYTES) return null;
    const clean = sanitizeLabel(label) || "이미지";
    return { mediaType, label: clean, data: String(data), bytes };
  }

  // SVG를 캔버스에 그려 PNG(또는 크기가 크면 JPEG) Base64로 만든다.
  function rasterizeSvg(svgXml, width, height, label) {
    return new Promise((resolve) => {
      const ImageCtor = host.Image || host.document?.defaultView?.Image;
      if (typeof ImageCtor !== "function" || typeof host.document?.createElement !== "function") {
        resolve({ ok: false, error: "이미지 변환 환경을 사용할 수 없습니다." });
        return;
      }
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      try {
        const img = new ImageCtor();
        img.onload = () => {
          try {
            const canvas = host.document.createElement("canvas");
            canvas.width = width;
            canvas.height = height;
            const ctx = typeof canvas.getContext === "function" ? canvas.getContext("2d") : null;
            if (!ctx) return finish({ ok: false, error: "이미지 변환 환경을 사용할 수 없습니다." });
            ctx.fillStyle = "#FFFFFF";
            ctx.fillRect(0, 0, width, height);
            ctx.drawImage(img, 0, 0, width, height);
            const png = String(canvas.toDataURL("image/png") || "");
            const pngData = png.startsWith("data:image/png;base64,") ? png.slice("data:image/png;base64,".length) : "";
            const pngPayload = imagePayload("image/png", label, pngData);
            if (pngPayload) return finish({ ok: true, image: pngPayload });
            const jpeg = String(canvas.toDataURL("image/jpeg", 0.82) || "");
            const jpegData = jpeg.startsWith("data:image/jpeg;base64,") ? jpeg.slice("data:image/jpeg;base64,".length) : "";
            const jpegPayload = imagePayload("image/jpeg", label, jpegData);
            if (jpegPayload) return finish({ ok: true, image: jpegPayload });
            finish({ ok: false, error: "이미지 크기가 상한을 초과했습니다." });
          } catch (err) {
            finish({ ok: false, error: String(err?.message || "이미지를 변환하지 못했습니다.") });
          }
        };
        img.onerror = () => finish({ ok: false, error: "이미지를 불러오지 못했습니다." });
        img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svgXml);
      } catch (err) {
        finish({ ok: false, error: String(err?.message || "이미지를 변환하지 못했습니다.") });
      }
    });
  }

  // 큰 이미지를 캔버스에서 축소·재인코딩해 상한 안에 맞춘다(브라우저 환경 전용).
  function shrinkImageBytes(bytes, mediaType, label) {
    return new Promise((resolve) => {
      const ImageCtor = host.Image || host.document?.defaultView?.Image;
      if (typeof ImageCtor !== "function" || typeof host.document?.createElement !== "function") {
        resolve({ ok: false, error: "이미지 크기가 상한(640KB)을 초과했습니다." });
        return;
      }
      const base64 = bytesToBase64(bytes);
      if (!base64) {
        resolve({ ok: false, error: "이미지 데이터를 읽지 못했습니다." });
        return;
      }
      const img = new ImageCtor();
      img.onload = () => {
        try {
          const w0 = Number(img.naturalWidth || img.width) || 0;
          const h0 = Number(img.naturalHeight || img.height) || 0;
          if (w0 <= 0 || h0 <= 0) return resolve({ ok: false, error: "이미지 크기를 확인하지 못했습니다." });
          for (const edge of [MAX_IMAGE_EDGE, 720, 540]) {
            const scale = Math.min(1, edge / Math.max(w0, h0));
            const w = Math.max(1, Math.round(w0 * scale));
            const h = Math.max(1, Math.round(h0 * scale));
            const canvas = host.document.createElement("canvas");
            canvas.width = w;
            canvas.height = h;
            const ctx = typeof canvas.getContext === "function" ? canvas.getContext("2d") : null;
            if (!ctx) continue;
            ctx.fillStyle = "#FFFFFF";
            ctx.fillRect(0, 0, w, h);
            ctx.drawImage(img, 0, 0, w, h);
            for (const [mime, quality] of [["image/png", undefined], ["image/jpeg", 0.82], ["image/jpeg", 0.68]]) {
              const url = String(quality === undefined ? canvas.toDataURL(mime) : canvas.toDataURL(mime, quality));
              const prefix = `data:${mime};base64,`;
              if (!url.startsWith(prefix)) continue;
              const payload = imagePayload(mime, label, url.slice(prefix.length));
              if (payload) return resolve({ ok: true, image: payload });
            }
          }
          resolve({ ok: false, error: "이미지를 상한 크기 안으로 줄이지 못했습니다." });
        } catch (err) {
          resolve({ ok: false, error: String(err?.message || "이미지를 변환하지 못했습니다.") });
        }
      };
      img.onerror = () => resolve({ ok: false, error: "이미지를 불러오지 못했습니다." });
      img.src = `data:${mediaType};base64,${base64}`;
    });
  }

  async function readImageFileBounded(file) {
    if (!file) return { ok: false, error: "첨부할 이미지가 없습니다." };
    const rawName = sanitizeLabel(file.name) || "이미지";
    const ext = extOf(rawName);
    if (!Object.hasOwn(IMAGE_EXTS, ext)) {
      return { ok: false, error: "지원하지 않는 이미지 파일 형식입니다." };
    }
    const size = Number(file.size);
    if (Number.isFinite(size) && size > MAX_IMAGE_FILE_BYTES) {
      return { ok: false, error: "이미지 파일 크기 상한(16MB)을 초과했습니다." };
    }
    let bytes = null;
    try {
      if (file.bytes instanceof Uint8Array) bytes = file.bytes;
      else if (typeof file.arrayBuffer === "function") bytes = new Uint8Array(await file.arrayBuffer());
      else if (typeof file.base64 === "string") bytes = base64ToBytes(file.base64.trim());
      else return { ok: false, error: "이미지 데이터를 읽을 수 없습니다." };
    } catch {
      return { ok: false, error: "이미지 데이터를 읽을 수 없습니다." };
    }
    if (!bytes || bytes.length === 0) return { ok: false, error: "이미지 데이터가 비어 있습니다." };
    if (bytes.length > MAX_IMAGE_FILE_BYTES) return { ok: false, error: "이미지 파일 크기 상한(16MB)을 초과했습니다." };
    const mediaType = sniffMediaType(bytes);
    if (!mediaType) return { ok: false, error: "PNG·JPEG·WebP·GIF 이미지만 첨부할 수 있습니다." };
    const label = sanitizeLabel(rawName) || "이미지";
    if (bytes.length <= MAX_IMAGE_BYTES) {
      const data = bytesToBase64(bytes);
      const payload = imagePayload(mediaType, label, data);
      if (payload) return { ok: true, image: payload };
    }
    const shrunk = await shrinkImageBytes(bytes, mediaType, label);
    if (!shrunk.ok) return { ok: false, error: shrunk.error };
    return { ok: true, image: shrunk.image };
  }

  function escapeXml(text) {
    return String(text ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;");
  }

  function safeHex(raw, fallback = "FFFFFF") {
    const clean = String(raw ?? "").trim().replace(/^#/, "");
    if (/^[0-9a-fA-F]{6}$/.test(clean)) return clean.toUpperCase();
    if (/^[0-9a-fA-F]{3}$/.test(clean)) return (clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2]).toUpperCase();
    return fallback;
  }

  function wrapLines(text, maxChars) {
    const limit = Math.max(4, Math.floor(maxChars));
    const lines = [];
    for (const rawLine of String(text ?? "").split(/\r?\n/)) {
      if (rawLine === "") {
        lines.push("");
        continue;
      }
      let line = "";
      for (const ch of rawLine) {
        if (codePointLength(line) >= limit) {
          lines.push(line);
          line = "";
        }
        line += ch;
      }
      if (line !== "" || rawLine === "") lines.push(line);
    }
    return lines.length > 0 ? lines : [""];
  }

  function codePointLength(text) {
    return Array.from(String(text ?? "")).length;
  }

  function svgTextBlock(text, x, y, width, options = {}) {
    const size = Math.max(8, Number(options.size) || 20);
    const lineHeight = size * (Number(options.lineHeight) || 1.35);
    const align = options.align === "center" ? "middle" : options.align === "right" ? "end" : "start";
    const anchorX = align === "middle" ? x + width / 2 : align === "end" ? x + width : x;
    const charWidth = size * (options.cjkWidth || 0.92);
    const lines = wrapLines(text, width / charWidth);
    const maxLines = Number.isFinite(options.maxLines) ? Math.max(1, options.maxLines) : lines.length;
    const kept = lines.slice(0, maxLines);
    const fill = "#" + safeHex(options.color, "1F2937");
    const attrs = [
      `x="${round2(anchorX)}"`, `y="${round2(y + size)}"`,
      `font-family="'Malgun Gothic','Apple SD Gothic Neo','Noto Sans KR',sans-serif"`,
      `font-size="${round2(size)}"`, `fill="${fill}"`, `text-anchor="${align}"`,
      options.bold ? `font-weight="700"` : "",
      options.italic ? `font-style="italic"` : "",
      options.underline ? `text-decoration="underline"` : "",
    ].filter(Boolean).join(" ");
    const spans = kept.map((line, idx) => `<tspan x="${round2(anchorX)}" dy="${idx === 0 ? 0 : round2(lineHeight)}">${escapeXml(line)}</tspan>`).join("");
    return `<text ${attrs}>${spans}</text>`;
  }

  function pictureHref(imageId, mime) {
    const utils = host.__CONSORSOFFICE_SHEET_UTILS__;
    const entry = imageId ? utils?.getDocImage?.(imageId) : null;
    if (!entry?.base64) return "";
    return `data:${mime || "image/png"};base64,${entry.base64}`;
  }

  function backgroundSvg(bg) {
    if (!bg || typeof bg !== "object") return "";
    if (bg.kind === "solid") return `fill="#${safeHex(bg.color, "FFFFFF")}"`;
    if (bg.kind === "gradient") {
      const angle = (Number(bg.angleDeg) || 0) * Math.PI / 180;
      const dx = Math.sin(angle) / 2;
      const dy = -Math.cos(angle) / 2;
      const x1 = round2(Math.max(0, Math.min(1, 0.5 - dx)));
      const y1 = round2(Math.max(0, Math.min(1, 0.5 - dy)));
      const x2 = round2(Math.max(0, Math.min(1, 0.5 + dx)));
      const y2 = round2(Math.max(0, Math.min(1, 0.5 + dy)));
      return `fill="url(#eo-vision-bg)" data-x1="${x1}" data-y1="${y1}" data-x2="${x2}" data-y2="${y2}" data-from="${safeHex(bg.from, "FFFFFF")}" data-to="${safeHex(bg.to, "CCCCCC")}"`;
    }
    return "";
  }

  function buildSlideSvg(slide, index = 0, options = {}) {
    const stageApi = host.__CONSORSOFFICE_SLIDE_STAGE_SIZE__;
    const aspect = String(options.aspect || slide?.aspect || "16:9");
    const orientation = options.orientation === "portrait" || slide?.orientation === "portrait" ? "portrait" : "landscape";
    const stage = stageApi?.stageSizeOf?.(aspect, orientation) || { w: 960, h: 540 };
    const W = stage.w, H = stage.h;
    const defs = [];
    const parts = [];
    const bg = slide?.background;
    let bgRect = `fill="#FFFFFF"`;
    if (bg?.kind === "solid") bgRect = `fill="#${safeHex(bg.color, "FFFFFF")}"`;
    else if (bg?.kind === "gradient") {
      const angle = (Number(bg.angleDeg) || 0) * Math.PI / 180;
      const dx = Math.sin(angle) / 2, dy = -Math.cos(angle) / 2;
      const x1 = round2(clamp(0.5 - dx, 0, 1)), y1 = round2(clamp(0.5 - dy, 0, 1));
      const x2 = round2(clamp(0.5 + dx, 0, 1)), y2 = round2(clamp(0.5 + dy, 0, 1));
      defs.push(`<linearGradient id="eo-vision-bg" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"><stop offset="0%" stop-color="#${safeHex(bg.from, "FFFFFF")}"/><stop offset="100%" stop-color="#${safeHex(bg.to, "CCCCCC")}"/></linearGradient>`);
      bgRect = `fill="url(#eo-vision-bg)"`;
    }
    parts.push(`<rect x="0" y="0" width="${W}" height="${H}" ${bgRect}/>`);
    if (bg?.kind === "picture") {
      const href = pictureHref(bg.imageId, bg.mime);
      if (href) parts.push(`<image x="0" y="0" width="${W}" height="${H}" preserveAspectRatio="none" href="${href}"/>`);
    }

    const padX = W * 0.07, padY = H * 0.06;
    const contentW = W - padX * 2;
    const layout = String(slide?.layout || "titleAndContent");
    const centered = layout === "titleSlide" || layout === "sectionHeader";
    const titleSize = W * 0.052;
    const bodySize = W * 0.03;
    const title = String(slide?.title ?? "");
    let cursorY = padY;
    if (centered) {
      const titleLines = wrapLines(title, contentW / (titleSize * 0.92)).length;
      cursorY = firstValueTextTop(H, titleLines, titleSize, layout);
    }
    if (title) {
      parts.push(svgTextBlock(title, padX, cursorY, contentW, {
        size: titleSize, lineHeight: 1.2, color: "111827", bold: Boolean(slide?.titleStyle?.fontWeight >= 600 || layout !== "blank"),
        align: centered || layout === "titleSlide" ? "center" : "start",
      }));
      cursorY += wrapLines(title, contentW / (titleSize * 0.92)).length * titleSize * 1.2 + W * 0.03;
    }
    const lower = String(slide?.lower ?? "");
    if (lower) {
      const maxLines = layout === "titleSlide" || layout === "sectionHeader" ? 6 : Math.max(1, Math.floor((H - padY - cursorY) / (bodySize * 1.5)));
      parts.push(svgTextBlock(lower, padX, cursorY, contentW, {
        size: bodySize, lineHeight: 1.5, color: "1F2937",
        align: centered ? "center" : "start", maxLines,
      }));
    }

    const elements = Array.isArray(slide?.elements) ? slide.elements : [];
    for (const el of elements) {
      if (!el || el.hidden || !["textbox", "shape", "image", "table", "chart"].includes(el.kind)) continue;
      const x = clamp(Number(el.x) || 0, 0, W);
      const y = clamp(Number(el.y) || 0, 0, H);
      const w = clamp(Number(el.w) || 100, 1, W);
      const h = clamp(Number(el.h) || 40, 1, H);
      const rot = Number(el.rot) || 0;
      const transform = rot ? ` transform="rotate(${round2(rot)} ${round2(x + w / 2)} ${round2(y + h / 2)})"` : "";
      const open = `<g${transform}>`;
      if (el.kind === "textbox") {
        const fill = el.fill ? `fill="#${safeHex(el.fill, "F3F4F6")}"` : `fill="none"`;
        parts.push(open + `<rect x="${x}" y="${y}" width="${w}" height="${h}" ${fill}/>` + svgTextBlock(el.text, x + w * 0.04, y + h * 0.06, w * 0.92, {
          size: Math.max(8, (Number(el.fontSizePt) || 18) * (W / 960)), lineHeight: 1.2, color: el.color || "1F2937", bold: Boolean(el.bold), italic: Boolean(el.italic), align: el.align || "left",
        }) + `</g>`);
      } else if (el.kind === "shape") {
        const fill = el.fill ? `#${safeHex(el.fill, "2563EB")}` : "none";
        const stroke = el.stroke ? `#${safeHex(el.stroke, "1D4ED8")}` : "none";
        const sw = Math.max(0, Number(el.strokeWidthPt) || 2) * (W / 960);
        const type = el.shapeType || "rect";
        let shape = "";
        if (type === "ellipse") shape = `<ellipse cx="${x + w / 2}" cy="${y + h / 2}" rx="${w / 2}" ry="${h / 2}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`;
        else if (type === "diamond" || type === "triangle") {
          const pts = type === "diamond"
            ? `${x + w / 2},${y} ${x + w},${y + h / 2} ${x + w / 2},${y + h} ${x},${y + h / 2}`
            : `${x + w / 2},${y} ${x + w},${y + h} ${x},${y + h}`;
          shape = `<polygon points="${pts}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`;
        } else {
          const r = type === "roundRect" ? Math.min(w, h) * 0.15 : 0;
          shape = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" ry="${r}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`;
        }
        const label = String(el.text ?? "");
        parts.push(open + shape + (label ? svgTextBlock(label, x + w * 0.06, y + Math.max(0, (h - label.length * 0.1) / 2), w * 0.88, {
          size: Math.max(8, (Number(el.fontSizePt) || 16) * (W / 960)), lineHeight: 1.2, color: el.color || "FFFFFF", bold: el.bold !== false, italic: Boolean(el.italic), align: el.align || "center", maxLines: Math.max(1, Math.floor(h / (Math.max(8, (Number(el.fontSizePt) || 16) * (W / 960)) * 1.25))),
        }) : "") + `</g>`);
      } else if (el.kind === "image") {
        const href = pictureHref(el.imageId, el.mime);
        if (href) parts.push(open + `<image x="${x}" y="${y}" width="${w}" height="${h}" preserveAspectRatio="none" href="${href}"/>` + `</g>`);
      } else if (el.kind === "table") {
        const rows = Array.isArray(el.rows) ? el.rows.slice(0, 32) : [];
        const cols = rows.reduce((n, r) => Math.max(n, Array.isArray(r) ? r.length : 0), 0);
        if (rows.length > 0 && cols > 0) {
          const rh = h / rows.length, cw = w / cols;
          const fs = clamp(Math.min(rh * 0.45, cw * 0.3), 7, 16);
          const headFill = el.fill ? `#${safeHex(el.fill, "DBEAFE")}` : "#E5E7EB";
          const cells = [];
          for (let r = 0; r < rows.length; r += 1) {
            for (let c = 0; c < cols; c += 1) {
              const cx = x + c * cw, cy = y + r * rh;
              const fill = r === 0 && el.headerRow !== false ? headFill : "#FFFFFF";
              cells.push(`<rect x="${round2(cx)}" y="${round2(cy)}" width="${round2(cw)}" height="${round2(rh)}" fill="${fill}" stroke="#9CA3AF" stroke-width="${round2(Math.max(0.6, W / 960))}"/>`);
              const cellText = String(Array.isArray(rows[r]) ? rows[r][c] ?? "" : "");
              if (cellText) cells.push(svgTextBlock(cellText, cx + 3, cy + Math.max(0, rh * 0.12), Math.max(8, cw - 6), { size: fs, lineHeight: 1.15, color: "111827", maxLines: Math.max(1, Math.floor((rh - 4) / (fs * 1.2))), align: "center", bold: r === 0 && el.headerRow !== false }));
            }
          }
          parts.push(open + cells.join("") + `</g>`);
        }
      } else if (el.kind === "chart") {
        const svgApi = host.__CONSORSOFFICE_SHEET_CHART_SVG__;
        const utils = host.__CONSORSOFFICE_SHEET_UTILS__;
        let embedded = "";
        if (svgApi?.renderChartSvg && utils?.colIndexToLetters && host.document) {
          try {
            const categories = Array.isArray(el.categories) ? el.categories.slice(0, 128) : [];
            const series = Array.isArray(el.series) ? el.series.slice(0, 16) : [];
            const map = Object.create(null);
            for (let r = 0; r < categories.length; r += 1) map["A" + (r + 2)] = { value: String(categories[r] ?? "") };
            for (let s = 0; s < series.length; s += 1) {
              const col = utils.colIndexToLetters(s + 1);
              map[col + "1"] = { value: String(series[s].name || "계열 " + (s + 1)) };
              for (let r = 0; r < categories.length; r += 1) {
                const v = series[s].values?.[r];
                map[col + (r + 2)] = { value: Number.isFinite(Number(v)) ? String(v) : "0" };
              }
            }
            const dataRange = "A1:" + utils.colIndexToLetters(Math.max(1, series.length)) + (categories.length + 1);
            const svgEl = svgApi.renderChartSvg({
              document: host.document,
              chart: { chartType: el.chartType || "column", title: el.title || "", legend: el.legend || "right", dataRange },
              sheetName: "SlideChart", sheetDataStore: { SlideChart: map },
              width: Math.max(160, Math.round(w)), height: Math.max(110, Math.round(h)),
            });
            const outer = svgEl?.outerHTML ? String(svgEl.outerHTML) : "";
            if (outer) {
              const inner = outer.replace(/^<svg[^>]*>/i, "").replace(/<\/svg>\s*$/i, "");
              embedded = `<svg x="${x}" y="${y}" width="${w}" height="${h}" viewBox="0 0 ${Math.max(160, Math.round(w))} ${Math.max(110, Math.round(h))}">${inner}</svg>`;
            }
          } catch { embedded = ""; }
        }
        if (embedded) parts.push(open + embedded + `</g>`);
        else if (el.title) parts.push(open + `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#F9FAFB" stroke="#D1D5DB"/>` + svgTextBlock(el.title, x + 6, y + 6, w - 12, { size: 14 * (W / 960), color: "374151", align: "center" }) + `</g>`);
      }
    }

    const footer = slide?.footer;
    if (footer) {
      const bits = [];
      if (footer.date) bits.push(footer.date.kind === "fixed" ? String(footer.date.text || "") : new Date().toISOString().slice(0, 10));
      if (footer.text) bits.push(String(footer.text));
      if (footer.number) bits.push(String(index + 1));
      if (bits.length > 0) parts.push(svgTextBlock(bits.join("  "), padX, H - padY * 0.7, contentW, { size: W * 0.017, color: "6B7280", align: "right" }));
    }

    const widthPx = SLIDE_IMAGE_WIDTH;
    const heightPx = Math.max(SLIDE_IMAGE_EDGE_MIN, Math.min(SLIDE_IMAGE_EDGE_MAX, Math.round(widthPx * H / W)));
    const xml = `<svg xmlns="http://www.w3.org/2000/svg" width="${widthPx}" height="${heightPx}" viewBox="0 0 ${round2(W)} ${round2(H)}">${defs.length ? `<defs>${defs.join("")}</defs>` : ""}${parts.join("")}</svg>`;
    return { xml, width: widthPx, height: heightPx, stage };
  }

  function firstValueTextTop(H, titleLines, titleSize, layout) {
    if (layout === "titleSlide") return H * 0.32;
    if (layout === "sectionHeader") return H * 0.36;
    return Math.max(H * 0.08, (H - titleLines * titleSize * 1.2) * 0.35);
  }

  async function captureSlideImage({ slide, index = 0, aspect, orientation, label } = {}) {
    if (!slide || typeof slide !== "object") return { ok: false, error: "현재 슬라이드가 없습니다." };
    try {
      const built = buildSlideSvg(slide, index, { aspect, orientation });
      const out = await rasterizeSvg(built.xml, built.width, built.height, label || `슬라이드 ${index + 1}`);
      return out;
    } catch (err) {
      return { ok: false, error: String(err?.message || "슬라이드 이미지를 만들지 못했습니다.") };
    }
  }

  function isScannedPdfText(text) {
    const compact = String(text ?? "").replace(/[\s\u0000-\u001F\u007F]+/g, "");
    return compact.length < MAX_SCANNED_TEXT_CHARS;
  }

  function extractPdfPageText(contextText, pageNo) {
    const text = String(contextText ?? "");
    if (!text) return "";
    const marker = `[${pageNo}쪽]`;
    const start = text.indexOf(marker);
    if (start < 0) return text.replace(/^\[\d+쪽\]\s*/, "");
    const rest = text.slice(start + marker.length);
    const next = rest.search(/\[\d+쪽\]/);
    return (next >= 0 ? rest.slice(0, next) : rest).trim();
  }

  function activePdfPageInfo(document, contextPdfText) {
    const hooks = host.__CONSORSOFFICE_MODULE_FIND_HOOKS__;
    const cardPage = Number(document?.getElementById?.("pdf-page-card")?.dataset?.activePage);
    const hookPage = Number(hooks?.getPdfCurrentPage?.());
    const page = Number.isFinite(cardPage) && cardPage >= 1 ? Math.trunc(cardPage) : Number.isFinite(hookPage) && hookPage >= 1 ? Math.trunc(hookPage) : 1;
    const pages = hooks?.getPdfPages?.() || [];
    let text = "";
    let known = false;
    if (Array.isArray(pages) && pages.length > 0) {
      const entry = pages.find((p, idx) => Math.max(1, Math.trunc(Number(p?.page ?? p?.pageNumber) || idx + 1)) === page) || pages[page - 1];
      text = typeof entry === "string" ? entry : String(entry?.text ?? "");
      known = true;
    } else if (contextPdfText) {
      text = extractPdfPageText(contextPdfText, page);
      known = true;
    }
    return { page, scanned: known && isScannedPdfText(text) };
  }

  async function capturePdfPageImage({ bridge, page = 1 } = {}) {
    const pdfEdit = bridge?.pdfEdit;
    if (!pdfEdit || typeof pdfEdit.renderPage !== "function") {
      return { ok: false, error: "PDF 쪽 이미지를 만들 수 없어 텍스트로만 전달했습니다." };
    }
    try {
      const res = await pdfEdit.renderPage(page);
      const mediaType = String(res?.mime || "").toLowerCase();
      const data = String(res?.base64 || "");
      if (!IMAGE_TYPES.has(mediaType)) return { ok: false, error: "PDF 쪽 이미지 형식을 확인하지 못했습니다." };
      const bytes = decodedBase64Bytes(data);
      if (bytes <= 0) return { ok: false, error: "PDF 쪽 이미지를 읽지 못했습니다." };
      if (bytes > MAX_IMAGE_BYTES) {
        const raw = base64ToBytes(data);
        const shrunk = raw ? await shrinkImageBytes(raw, mediaType, `PDF ${page}쪽`) : { ok: false };
        if (shrunk.ok) return { ok: true, image: { ...shrunk.image, label: `PDF ${page}쪽` } };
        return { ok: false, error: "PDF 쪽 이미지가 상한 크기를 넘어 텍스트로만 전달했습니다." };
      }
      if (bytes > MAX_TOTAL_IMAGE_BYTES) return { ok: false, error: "PDF 쪽 이미지가 상한 크기를 넘어 텍스트로만 전달했습니다." };
      return { ok: true, image: { mediaType, label: `PDF ${page}쪽`, data, bytes } };
    } catch (err) {
      return { ok: false, error: String(err?.message || "PDF 쪽 이미지를 만들지 못해 텍스트로만 전달했습니다.") };
    }
  }

  function normalizeAttached(list) {
    const out = [];
    for (const item of Array.isArray(list) ? list : []) {
      if (!item || typeof item !== "object") continue;
      const payload = imagePayload(String(item.mediaType || item.mime || "").toLowerCase(), item.label, item.data);
      if (payload) out.push(payload);
    }
    return out;
  }

  /**
   * 한 턴에 실을 이미지 목록을 만든다: 첨부 이미지 + (SLIDE) 현재 슬라이드 + (스캔 PDF) 현재 쪽.
   * 이미지 총 수·크기 상한을 넘는 항목은 잘라내고 안내 문장을 돌려준다. 캡처 함수는 시험용 주입이다.
   */
  async function collectTurnImages(deps = {}) {
    const {
      mod = "DOC",
      attached = [],
      slide = null,
      slideIndex = 0,
      aspect,
      orientation,
      pdfScanned = false,
      pdfPage = 1,
      bridge = host.__CONSORSOFFICE_DESKTOP_BRIDGE__,
      captureSlide = captureSlideImage,
      capturePdfPage = capturePdfPageImage,
    } = deps;
    const images = [];
    let totalBytes = 0;
    let notice = "";
    let dropped = 0;
    const add = (image) => {
      if (!image) return false;
      if (images.length >= MAX_TURN_IMAGES) {
        dropped += 1;
        return false;
      }
      if (totalBytes + image.bytes > MAX_TOTAL_IMAGE_BYTES) {
        dropped += 1;
        return false;
      }
      images.push({ mediaType: image.mediaType, label: image.label, data: image.data });
      totalBytes += image.bytes;
      return true;
    };
    for (const item of normalizeAttached(attached)) add(item);
    if (mod === "SLIDE" && slide) {
      const out = await captureSlide({ slide, index: slideIndex, aspect, orientation });
      if (out?.ok && out.image) add(out.image);
      else notice = String(out?.error || "현재 슬라이드 이미지를 만들지 못해 텍스트로만 전달했습니다.");
    }
    if (mod === "PDF" && pdfScanned) {
      const out = await capturePdfPage({ bridge, page: pdfPage });
      if (out?.ok && out.image) add(out.image);
      else notice = String(out?.error || "PDF 쪽 이미지를 만들지 못해 텍스트로만 전달했습니다.");
    }
    if (!notice && dropped > 0) notice = `이미지는 최대 ${MAX_TURN_IMAGES}장·2MB까지 전달합니다.`;
    return { images, notice, dropped };
  }

  /** 코파일럿 입력칸 위 안내 줄에 비전 폴백·캡처 실패 문구를 보여 주거나 숨긴다. */
  function showNotice(document, notice) {
    const el = document?.getElementById?.("copilot-vision-notice");
    if (!el) return;
    el.textContent = String(notice || "");
    el.hidden = !String(notice || "").trim();
  }

  /** 한 턴의 이미지 입력과 폴백 안내를 결정한다. 비전 미지원 모델이면 이미지 없이 안내만 돌려준다. */
  async function planTurnImages(deps = {}) {
    const {
      mod = "DOC",
      attached = [],
      slideDeckState = [],
      slideIndex = 0,
      document,
      contextPdfText = "",
      modelSupportsVision,
      provider = null,
      bridge = host.__CONSORSOFFICE_DESKTOP_BRIDGE__,
      captureSlide,
      capturePdfPage,
    } = deps;
    const seesImages = typeof modelSupportsVision === "boolean"
      ? modelSupportsVision
      : Boolean(host.__CONSORSOFFICE_COPILOT_CATALOG__?.supportsVision?.(provider?.kind, provider?.model));
    const deck = Array.isArray(slideDeckState) ? slideDeckState : [];
    const idx = Math.max(0, Math.min(deck.length - 1, Number(slideIndex) || 0));
    const slide = mod === "SLIDE" && deck.length > 0 ? deck[idx] : null;
    const pdfInfo = mod === "PDF" ? activePdfPageInfo(document, contextPdfText) : { page: 1, scanned: false };
    const wantsImage = (Array.isArray(attached) && attached.length > 0) || Boolean(slide) || Boolean(pdfInfo.scanned);
    if (!wantsImage) return { images: [], notice: "", dropped: 0 };
    if (!seesImages) {
      return { images: [], notice: "선택한 모델은 이미지 입력을 지원하지 않아 텍스트로만 전달했습니다.", dropped: 0 };
    }
    return collectTurnImages({
      mod,
      attached,
      slide,
      slideIndex: idx,
      aspect: slide?.aspect || deck[0]?.aspect || "16:9",
      orientation: slide?.orientation || deck[0]?.orientation || "landscape",
      pdfScanned: Boolean(pdfInfo.scanned),
      pdfPage: pdfInfo.page,
      bridge,
      captureSlide,
      capturePdfPage,
    });
  }

  host.__CONSORSOFFICE_COPILOT_VISION__ = Object.freeze({
    MAX_TURN_IMAGES,
    MAX_IMAGE_BYTES,
    MAX_TOTAL_IMAGE_BYTES,
    MAX_IMAGE_FILE_BYTES,
    IMAGE_EXTS,
    sniffMediaType,
    decodedBase64Bytes,
    imagePayload,
    readImageFileBounded,
    shrinkImageBytes,
    buildSlideSvg,
    captureSlideImage,
    capturePdfPageImage,
    isScannedPdfText,
    extractPdfPageText,
    activePdfPageInfo,
    collectTurnImages,
    planTurnImages,
    showNotice,
  });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
