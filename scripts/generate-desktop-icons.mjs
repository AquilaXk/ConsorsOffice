#!/usr/bin/env node
/**
 * Generates the desktop shell icons (PNG, multi-size ICO for Windows, ICNS for macOS), docs-site
 * logo/favicons, and WebUI SVG favicon from the ConsorsOffice master icon
 * (`assets/brand/consorsoffice-icon-source.png`, deep navy squircle with a white folded-corner
 * document and a golden quill pen).
 *
 * The source PNG is decoded in pure Node.js (`node:zlib`), masked with an anti-aliased continuous
 * squircle (Apple HIG continuous corner, r = 22.5% of tile side) so outer corners are transparent
 * with zero baked white edge bleed, and placed onto each platform's icon grid via premultiplied-alpha
 * exact area-box resampling:
 *   - macOS (`icon.icns`, `icon.png`): Apple HIG grid (100/1024 ≈ 9.77% transparent margin, 824×824 squircle)
 *   - Linux (`32x32.png`, `128x128.png`, `128x128@2x.png`): freedesktop hicolor grid (64/1024 = 6.25% margin)
 *   - Windows (`icon.ico`) & Web/Docs (`logo.png`, `favicon.*`): Fluent/favicon optical grid (32/1024 = 3.125% margin)
 *
 *   node scripts/generate-desktop-icons.mjs                    # (re)write all derived icons
 *   node scripts/generate-desktop-icons.mjs --normalize-source # also normalize source PNG to RGBA squircle
 *   node scripts/generate-desktop-icons.mjs --check            # fail if source lacks alpha or icons are stale
 */

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE_ICON = path.join(ROOT, "assets/brand/consorsoffice-icon-source.png");
const DESKTOP_ICON_DIR = path.join(ROOT, "crates/consorsoffice-desktop/icons");
const DOCS_LOGO = path.join(ROOT, "docs-site/src/assets/logo.png");
const DOCS_FAVICON_PNG = path.join(ROOT, "docs-site/public/favicon.png");
const DOCS_FAVICON_ICO = path.join(ROOT, "docs-site/public/favicon.ico");
const WEBUI_FAVICON_SVG = path.join(ROOT, "crates/consorsoffice-app/ui/favicon.svg");
const MAX_SOURCE_DIMENSION = 4096;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
// Exact Apple HIG continuous-curvature squircle (r = 22.5% of tile side, 185.4px on an 824x824
// macOS tile; flat 257.2px straight sides transitioning smoothly through 3 cubic Bezier segments).
const SQUIRCLE_RADIUS_RATIO = 0.225;
const SQUIRCLE_SPAN = 1.52866483; // distance from corner along straight edge in units of corner radius R
const SQUIRCLE_LUT_STEPS = 4096;
const SOURCE_EDGE_INSET = 2; // 2px trim in 1024 source coordinates removes outer compression edge
const MASK_SUPERSAMPLE = 8;

const SQUIRCLE_SEGMENTS = Object.freeze([
  [
    [SQUIRCLE_SPAN, 0.0],
    [1.08849323, 0.0],
    [0.86840689, 0.0],
    [0.63149399, 0.07491176],
  ],
  [
    [0.63149399, 0.07491176],
    [0.37282392, 0.16906013],
    [0.16906013, 0.37282392],
    [0.07491176, 0.63149399],
  ],
  [
    [0.07491176, 0.63149399],
    [0.0, 0.86840689],
    [0.0, 1.08849323],
    [0.0, SQUIRCLE_SPAN],
  ],
]);

function evalCubic(p0, p1, p2, p3, t) {
  const m = 1 - t;
  return m * m * m * p0 + 3 * m * m * t * p1 + 3 * m * t * t * p2 + t * t * t * p3;
}

// Precomputed monotonic y(x) boundary table in corner-radius units for x in [0, SQUIRCLE_SPAN].
const SQUIRCLE_LUT = (() => {
  const pts = [];
  for (const [p0, p1, p2, p3] of SQUIRCLE_SEGMENTS) {
    for (let i = 0; i <= 1024; i += 1) {
      const t = i / 1024;
      pts.push([evalCubic(p0[0], p1[0], p2[0], p3[0], t), evalCubic(p0[1], p1[1], p2[1], p3[1], t)]);
    }
  }
  const lut = new Float64Array(SQUIRCLE_LUT_STEPS + 1);
  let j = pts.length - 1;
  for (let i = 0; i <= SQUIRCLE_LUT_STEPS; i += 1) {
    const x = (i / SQUIRCLE_LUT_STEPS) * SQUIRCLE_SPAN;
    while (j > 0 && pts[j - 1][0] < x) j -= 1;
    if (j === 0) {
      lut[i] = pts[0][1];
      continue;
    }
    const [x1, y1] = pts[j];
    const [x2, y2] = pts[j - 1];
    const frac = x2 === x1 ? 0 : (x - x1) / (x2 - x1);
    lut[i] = y1 + (y2 - y1) * frac;
  }
  return lut;
})();

// Platform outer transparent margin fractions relative to canvas size.
const GRID_INSET = Object.freeze({
  macos: 100 / 1024, // 824x824 squircle in 1024x1024 canvas (~9.77% margin per side)
  linux: 64 / 1024, // 896x896 squircle in 1024x1024 canvas (6.25% margin; 8px on 128px hicolor)
  windows: 32 / 1024, // 960x960 squircle in 1024x1024 canvas (3.125% Fluent optical margin)
  web: 32 / 1024, // 960x960 squircle for browser favicons and docs logo
});

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

function unfilterScanline(filter, raw, rawOff, recon, reconOff, stride, bpp) {
  for (let i = 0; i < stride; i += 1) {
    const x = raw[rawOff + i];
    const a = i >= bpp ? recon[reconOff + i - bpp] : 0;
    const b = reconOff >= stride ? recon[reconOff - stride + i] : 0;
    const c = reconOff >= stride && i >= bpp ? recon[reconOff - stride + i - bpp] : 0;
    let pred = 0;
    if (filter === 1) pred = a;
    else if (filter === 2) pred = b;
    else if (filter === 3) pred = (a + b) >> 1;
    else if (filter === 4) pred = paethPredictor(a, b, c);
    else if (filter !== 0) throw new Error(`Unsupported PNG filter type ${filter}`);
    recon[reconOff + i] = (x + pred) & 0xff;
  }
}

/** Decodes an 8-bit RGB or RGBA non-interlaced PNG into `{ width, height, colorType, rgba }`. */
export function decodeSourcePng(png) {
  if (!png.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error("Source icon is not a PNG");
  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idat = [];
  while (pos + 8 <= png.length) {
    const len = png.readUInt32BE(pos);
    if (pos + 12 + len > png.length) throw new Error("Truncated PNG chunk");
    const type = png.toString("ascii", pos + 4, pos + 8);
    const data = png.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") {
      if (len < 13) throw new Error("Truncated PNG IHDR chunk");
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      if (
        width === 0 ||
        height === 0 ||
        width > MAX_SOURCE_DIMENSION ||
        height > MAX_SOURCE_DIMENSION ||
        bitDepth !== 8 ||
        (colorType !== 2 && colorType !== 6) ||
        data[12] !== 0
      ) {
        throw new Error(
          `Unsupported source PNG format (${width}x${height}, depth=${bitDepth}, colorType=${colorType}, interlace=${data[12]})`,
        );
      }
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      break;
    }
    pos += 12 + len;
  }
  if (width === 0 || height === 0 || idat.length === 0) {
    throw new Error("Source PNG is missing IHDR or IDAT chunks");
  }
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const expectedRawBytes = height * (stride + 1);
  const raw = zlib.inflateSync(Buffer.concat(idat), { maxOutputLength: expectedRawBytes });
  if (raw.length !== expectedRawBytes) {
    throw new Error(`Unexpected inflated PNG size (${raw.length} != ${expectedRawBytes})`);
  }
  const recon = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    unfilterScanline(raw[rowStart], raw, rowStart + 1, recon, y * stride, stride, bpp);
  }
  const rgba = Buffer.alloc(width * height * 4);
  for (let p = 0; p < width * height; p += 1) {
    const srcOff = p * bpp;
    const dstOff = p * 4;
    rgba[dstOff] = recon[srcOff];
    rgba[dstOff + 1] = recon[srcOff + 1];
    rgba[dstOff + 2] = recon[srcOff + 2];
    rgba[dstOff + 3] = bpp === 4 ? recon[srcOff + 3] : 255;
  }
  return { width, height, colorType, rgba };
}

function insideSquircle(x, y, left, top, right, bottom, radius) {
  if (x < left || x > right || y < top || y > bottom) return false;
  const dx = Math.min(x - left, right - x) / radius;
  const dy = Math.min(y - top, bottom - y) / radius;
  if (dx >= SQUIRCLE_SPAN || dy >= SQUIRCLE_SPAN) return true;
  const pos = (dx / SQUIRCLE_SPAN) * SQUIRCLE_LUT_STEPS;
  const idx = Math.floor(pos);
  const frac = pos - idx;
  const next = idx < SQUIRCLE_LUT_STEPS ? SQUIRCLE_LUT[idx + 1] : SQUIRCLE_LUT[idx];
  return dy >= SQUIRCLE_LUT[idx] + (next - SQUIRCLE_LUT[idx]) * frac;
}

/**
 * Applies an anti-aliased Apple continuous squircle alpha mask idempotently via `min(alpha, maskAlpha)`.
 * Preserves inner artwork pixels 1:1 while removing outer corners cleanly with zero white halo.
 */
export function applySquircleMask({ width, height, colorType, rgba }) {
  const out = Buffer.from(rgba);
  const insetX = SOURCE_EDGE_INSET * (width / 1024);
  const insetY = SOURCE_EDGE_INSET * (height / 1024);
  const left = insetX;
  const top = insetY;
  const right = width - insetX;
  const bottom = height - insetY;
  const radius = Math.min(right - left, bottom - top) * SQUIRCLE_RADIUS_RATIO;
  const cornerExtent = radius * SQUIRCLE_SPAN + 1;
  const samples = MASK_SUPERSAMPLE * MASK_SUPERSAMPLE;

  for (let py = 0; py < height; py += 1) {
    const nearY = py < top + cornerExtent || py >= bottom - cornerExtent;
    const onStraightBorderY = py < top + 1 || py >= bottom - 1;
    for (let px = 0; px < width; px += 1) {
      if (!onStraightBorderY && (!nearY || (px >= left + cornerExtent && px < right - cornerExtent))) {
        if (px >= left + 1 && px < right - 1) continue;
      }
      let covered = 0;
      for (let sy = 0; sy < MASK_SUPERSAMPLE; sy += 1) {
        const y = py + (sy + 0.5) / MASK_SUPERSAMPLE;
        for (let sx = 0; sx < MASK_SUPERSAMPLE; sx += 1) {
          const x = px + (sx + 0.5) / MASK_SUPERSAMPLE;
          if (insideSquircle(x, y, left, top, right, bottom, radius)) covered += 1;
        }
      }
      const off = (py * width + px) * 4;
      const maskAlpha = Math.round((covered * 255) / samples);
      const nextAlpha = Math.min(out[off + 3], maskAlpha);
      if (nextAlpha === 0) {
        out[off] = 0;
        out[off + 1] = 0;
        out[off + 2] = 0;
        out[off + 3] = 0;
      } else {
        out[off + 3] = nextAlpha;
      }
    }
  }
  return { width, height, colorType: colorType ?? 6, rgba: out };
}

/**
 * Premultiplied-alpha exact area-box resampler from the masked master RGBA buffer onto a target
 * `size × size` square canvas with a transparent outer margin of `size * insetFraction` per side.
 */
export function rasterize(source, size, insetFraction) {
  const { width: srcW, height: srcH, rgba: src } = source;
  if (insetFraction === 0 && size === srcW && size === srcH) return Buffer.from(src);

  const dst = Buffer.alloc(size * size * 4);
  const pad = size * insetFraction;
  const inner = size - 2 * pad;
  const scaleX = srcW / inner;
  const scaleY = srcH / inner;

  for (let dy = 0; dy < size; dy += 1) {
    const sy0 = (dy - pad) * scaleY;
    const sy1 = (dy + 1 - pad) * scaleY;
    const cy0 = Math.max(0, sy0);
    const cy1 = Math.min(srcH, sy1);
    if (cy1 <= cy0) continue;
    const iy0 = Math.floor(cy0);
    const iy1 = Math.min(srcH - 1, Math.ceil(cy1) - 1);

    for (let dx = 0; dx < size; dx += 1) {
      const sx0 = (dx - pad) * scaleX;
      const sx1 = (dx + 1 - pad) * scaleX;
      const cx0 = Math.max(0, sx0);
      const cx1 = Math.min(srcW, sx1);
      if (cx1 <= cx0) continue;
      const ix0 = Math.floor(cx0);
      const ix1 = Math.min(srcW - 1, Math.ceil(cx1) - 1);

      const fullW = (sx1 - sx0) * (sy1 - sy0);
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let sumA = 0;
      for (let sy = iy0; sy <= iy1; sy += 1) {
        const wy = Math.min(sy + 1, cy1) - Math.max(sy, cy0);
        const rowOff = sy * srcW;
        for (let sx = ix0; sx <= ix1; sx += 1) {
          const wx = Math.min(sx + 1, cx1) - Math.max(sx, cx0);
          const w = wx * wy;
          const off = (rowOff + sx) * 4;
          const a = src[off + 3] / 255;
          sumR += src[off] * a * w;
          sumG += src[off + 1] * a * w;
          sumB += src[off + 2] * a * w;
          sumA += a * w;
        }
      }

      const dstOff = (dy * size + dx) * 4;
      if (sumA > 1e-6 && fullW > 0) {
        const outA = Math.min(255, Math.round((sumA / fullW) * 255));
        if (outA > 0) {
          dst[dstOff] = Math.min(255, Math.round(sumR / sumA));
          dst[dstOff + 1] = Math.min(255, Math.round(sumG / sumA));
          dst[dstOff + 2] = Math.min(255, Math.round(sumB / sumA));
          dst[dstOff + 3] = outA;
        }
      }
    }
  }
  return dst;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const typed = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed));
  return Buffer.concat([len, typed, crc]);
}

function encodeScanlinesSub(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y += 1) {
    const dstRow = y * (stride + 1);
    const srcRow = y * stride;
    raw[dstRow] = 1; // PNG Sub filter reduces size cleanly while staying deterministic
    for (let i = 0; i < stride; i += 1) {
      const left = i >= 4 ? rgba[srcRow + i - 4] : 0;
      raw[dstRow + 1 + i] = (rgba[srcRow + i] - left) & 0xff;
    }
  }
  return raw;
}

export function encodeRgbaPng(width, height, rgba) {
  const raw = encodeScanlinesSub(width, height, rgba);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

// Decoded dimensions + RGBA pixels of a PNG produced by this script. Comparing reconstructed pixels
// (not compressed bytes or filter choice) keeps `--check` stable across zlib versions.
function decodePngPixels(png) {
  const { width, height, colorType, rgba } = decodeSourcePng(png);
  const meta = Buffer.alloc(9);
  meta.writeUInt32BE(width, 0);
  meta.writeUInt32BE(height, 4);
  meta[8] = colorType;
  return Buffer.concat([meta, rgba]);
}

function decodeIcoPixels(ico) {
  const count = ico.readUInt16LE(4);
  // Directory entries without their byte-size/offset fields (those depend on compression).
  const parts = [ico.subarray(0, 6 + 16 * count).map((b, i) => (i >= 6 && (i - 6) % 16 >= 8 ? 0 : b))];
  for (let i = 0; i < count; i += 1) {
    const len = ico.readUInt32LE(6 + 16 * i + 8);
    const off = ico.readUInt32LE(6 + 16 * i + 12);
    parts.push(decodePngPixels(ico.subarray(off, off + len)));
  }
  return Buffer.concat(parts);
}

// Complete 10-slot macOS PNG ICNS table matching Apple's iconutil standard (16px..512px@2x).
const ICNS_ELEMENTS = [
  ["icp4", 16], // 16x16 @1x
  ["ic11", 32], // 16x16 @2x
  ["icp5", 32], // 32x32 @1x
  ["ic12", 64], // 32x32 @2x
  ["ic07", 128], // 128x128 @1x
  ["ic13", 256], // 128x128 @2x
  ["ic08", 256], // 256x256 @1x
  ["ic14", 512], // 256x256 @2x
  ["ic09", 512], // 512x512 @1x
  ["ic10", 1024], // 512x512 @2x (Retina)
];

const ICNS_HEADER_BYTES = 8; // 4-byte type + 4-byte big-endian length

function pngElement(type, data) {
  const head = Buffer.alloc(ICNS_HEADER_BYTES);
  head.write(type, 0, "ascii");
  head.writeUInt32BE(ICNS_HEADER_BYTES + data.length, 4);
  return Buffer.concat([head, data]);
}

// macOS icon container with PNG-compressed elements (macOS 10.8 and later).
function encodeIcns(pngCache) {
  const body = Buffer.concat(ICNS_ELEMENTS.map(([type, size]) => pngElement(type, pngCache(size))));
  const head = Buffer.alloc(ICNS_HEADER_BYTES);
  head.write("icns", 0, "ascii");
  head.writeUInt32BE(ICNS_HEADER_BYTES + body.length, 4);
  return Buffer.concat([head, body]);
}

function decodeIcnsPixels(icns) {
  const parts = [];
  for (let off = ICNS_HEADER_BYTES; off < icns.length; ) {
    const len = icns.readUInt32BE(off + 4);
    parts.push(icns.subarray(off, off + 4), decodePngPixels(icns.subarray(off + ICNS_HEADER_BYTES, off + len)));
    off += len;
  }
  return Buffer.concat(parts);
}

// SVG wrapper embedding the masked, downsampled PNG so WebUI tabs render the exact master artwork.
function encodeSvgFavicon(size, pngCache) {
  const b64 = pngCache(size).toString("base64");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}"><image width="${size}" height="${size}" href="data:image/png;base64,${b64}"/></svg>\n`;
  return Buffer.from(svg, "utf8");
}

function decodeSvgPixels(svgBuf) {
  const text = svgBuf.toString("utf8");
  const match = text.match(/href="data:image\/png;base64,([A-Za-z0-9+/=]+)"/);
  if (!match) return Buffer.alloc(0);
  return decodePngPixels(Buffer.from(match[1], "base64"));
}

// ICO container with PNG-compressed entries (supported by Windows Vista and later).
function encodeIco(sizes, pngCache) {
  const images = sizes.map((s) => ({ size: s, data: pngCache(s) }));
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = 6 + 16 * images.length;
  const entries = images.map(({ size, data }) => {
    const e = Buffer.alloc(16);
    e[0] = size >= 256 ? 0 : size;
    e[1] = size >= 256 ? 0 : size;
    e.writeUInt16LE(1, 4); // planes
    e.writeUInt16LE(32, 6); // bits per pixel
    e.writeUInt32LE(data.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += data.length;
    return e;
  });
  return Buffer.concat([header, ...entries, ...images.map((i) => i.data)]);
}

function sourceHasTransparentCorners(raw) {
  if (raw.colorType !== 6) return false;
  const { width, height, rgba } = raw;
  const corners = [
    0,
    (width - 1) * 4,
    (height - 1) * width * 4,
    ((height - 1) * width + (width - 1)) * 4,
  ];
  return corners.every((off) => rgba[off + 3] === 0);
}

function runCli(argv) {
  const checkOnly = argv.includes("--check");
  const normalizeSource = argv.includes("--normalize-source");

  const rawSource = decodeSourcePng(fs.readFileSync(SOURCE_ICON));
  const maskedSource = applySquircleMask(rawSource);

  if (normalizeSource && !checkOnly) {
    const normalizedBytes = encodeRgbaPng(maskedSource.width, maskedSource.height, maskedSource.rgba);
    fs.writeFileSync(SOURCE_ICON, normalizedBytes);
    console.log(`wrote ${path.relative(ROOT, SOURCE_ICON).replaceAll("\\", "/")} (${normalizedBytes.length} bytes)`);
  }

  const pngCacheByGrid = new Map();
  function cachedPng(gridName, size) {
    const key = `${gridName}:${size}`;
    let bytes = pngCacheByGrid.get(key);
    if (!bytes) {
      const rgba = rasterize(maskedSource, size, GRID_INSET[gridName]);
      bytes = encodeRgbaPng(size, size, rgba);
      pngCacheByGrid.set(key, bytes);
    }
    return bytes;
  }

  const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];
  const icoByGrid = new Map();
  function cachedIco(gridName) {
    let bytes = icoByGrid.get(gridName);
    if (!bytes) {
      bytes = encodeIco(ICO_SIZES, (s) => cachedPng(gridName, s));
      icoByGrid.set(gridName, bytes);
    }
    return bytes;
  }

  const OUTPUTS = [
    [path.join(DESKTOP_ICON_DIR, "32x32.png"), () => cachedPng("linux", 32)],
    [path.join(DESKTOP_ICON_DIR, "128x128.png"), () => cachedPng("linux", 128)],
    [path.join(DESKTOP_ICON_DIR, "128x128@2x.png"), () => cachedPng("linux", 256)],
    [path.join(DESKTOP_ICON_DIR, "icon.png"), () => cachedPng("macos", 512)],
    [path.join(DESKTOP_ICON_DIR, "icon.ico"), () => cachedIco("windows")],
    [path.join(DESKTOP_ICON_DIR, "icon.icns"), () => encodeIcns((s) => cachedPng("macos", s))],
    [DOCS_LOGO, () => cachedPng("web", 512)],
    [DOCS_FAVICON_PNG, () => cachedPng("web", 192)],
    [DOCS_FAVICON_ICO, () => cachedIco("web")],
    [WEBUI_FAVICON_SVG, () => encodeSvgFavicon(128, (s) => cachedPng("web", s))],
  ];

  const PIXEL_DECODERS = Object.freeze({ ".ico": decodeIcoPixels, ".icns": decodeIcnsPixels, ".svg": decodeSvgPixels });
  const stale = [];
  if (checkOnly && !sourceHasTransparentCorners(rawSource)) {
    stale.push(`${path.relative(ROOT, SOURCE_ICON).replaceAll("\\", "/")} (missing RGBA alpha or opaque corners)`);
  }
  for (const [target, build] of OUTPUTS) {
    const rel = path.relative(ROOT, target).replaceAll("\\", "/");
    const bytes = build();
    if (checkOnly) {
      const decode = PIXEL_DECODERS[path.extname(target)] ?? decodePngPixels;
      if (!fs.existsSync(target) || !decode(fs.readFileSync(target)).equals(decode(bytes))) stale.push(rel);
    } else {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, bytes);
      console.log(`wrote ${rel} (${bytes.length} bytes)`);
    }
  }
  if (stale.length > 0) {
    console.error(`Icons are out of date: ${stale.join(", ")}. Run node scripts/generate-desktop-icons.mjs`);
    process.exit(1);
  }
  if (checkOnly) console.log(`Icons are up to date (${OUTPUTS.length} files + RGBA source).`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli(process.argv.slice(2));
}
