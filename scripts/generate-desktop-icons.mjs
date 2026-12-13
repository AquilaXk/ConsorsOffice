#!/usr/bin/env node
/**
 * Generates the desktop shell icons (PNG, multi-size ICO for Windows, ICNS for macOS), docs-site
 * logo/favicons, and WebUI SVG favicon from the ConsorsOffice master icon
 * (`assets/brand/consorsoffice-icon-source.png`, deep navy rounded square with a white
 * folded-corner document and a golden quill pen).
 *
 * The source PNG is decoded in pure Node.js (`node:zlib`), masked with an anti-aliased rounded
 * rectangle so the outer corners are transparent, and downsampled with premultiplied-alpha area
 * averaging so no external image toolchain is needed and `--check` is deterministic across hosts.
 *
 *   node scripts/generate-desktop-icons.mjs          # (re)write desktop, docs-site and WebUI icons
 *   node scripts/generate-desktop-icons.mjs --check  # fail if committed icons are out of date
 */

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE_ICON = path.join(ROOT, "assets/brand/consorsoffice-icon-source.png");
const DESKTOP_ICON_DIR = path.join(ROOT, "crates/easyoffice-desktop/icons");
const DOCS_LOGO = path.join(ROOT, "docs-site/src/assets/logo.png");
const DOCS_FAVICON_PNG = path.join(ROOT, "docs-site/public/favicon.png");
const DOCS_FAVICON_ICO = path.join(ROOT, "docs-site/public/favicon.ico");
const WEBUI_FAVICON_SVG = path.join(ROOT, "crates/easyoffice-app/ui/favicon.svg");
const MAX_SOURCE_DIMENSION = 4096;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
// Outer rounded-square mask in 1024x1024 source coordinates (trims the JPEG corner margin cleanly).
const MASK = Object.freeze({ inset: 4, radius: 104 });
const MASK_SUPERSAMPLE = 4;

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

/** Decodes an 8-bit RGB or RGBA non-interlaced PNG into `{ width, height, rgba }`. */
function decodeSourcePng(png) {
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
  return { width, height, rgba };
}

function insideRoundedRect(x, y, left, top, right, bottom, radius) {
  if (x < left || y < top || x > right || y > bottom) return false;
  const cx = Math.min(Math.max(x, left + radius), right - radius);
  const cy = Math.min(Math.max(y, top + radius), bottom - radius);
  return (x - cx) ** 2 + (y - cy) ** 2 <= radius * radius;
}

/** Applies an anti-aliased rounded-square alpha mask matching the ConsorsOffice icon silhouette. */
function applyRoundedMask({ width, height, rgba }) {
  const scale = width / 1024;
  const inset = MASK.inset * scale;
  const radius = MASK.radius * scale;
  const left = inset;
  const top = inset;
  const right = width - inset;
  const bottom = height - inset;
  const samples = MASK_SUPERSAMPLE * MASK_SUPERSAMPLE;

  for (let py = 0; py < height; py += 1) {
    const nearY = py < top + radius + 1 || py >= bottom - radius - 1;
    for (let px = 0; px < width; px += 1) {
      if (!nearY && px >= left + radius + 1 && px < right - radius - 1) continue;
      let covered = 0;
      for (let sy = 0; sy < MASK_SUPERSAMPLE; sy += 1) {
        const y = py + (sy + 0.5) / MASK_SUPERSAMPLE;
        for (let sx = 0; sx < MASK_SUPERSAMPLE; sx += 1) {
          const x = px + (sx + 0.5) / MASK_SUPERSAMPLE;
          if (insideRoundedRect(x, y, left, top, right, bottom, radius)) covered += 1;
        }
      }
      const off = (py * width + px) * 4;
      if (covered === 0) {
        rgba[off] = 0;
        rgba[off + 1] = 0;
        rgba[off + 2] = 0;
        rgba[off + 3] = 0;
      } else if (covered < samples) {
        rgba[off + 3] = Math.round((rgba[off + 3] * covered) / samples);
      }
    }
  }
  return { width, height, rgba };
}

const SOURCE = applyRoundedMask(decodeSourcePng(fs.readFileSync(SOURCE_ICON)));

/** Premultiplied-alpha exact area-box downsampler from the masked master RGBA buffer. */
function rasterize(size) {
  const { width: srcW, height: srcH, rgba: src } = SOURCE;
  if (size === srcW && size === srcH) return Buffer.from(src);
  const dst = Buffer.alloc(size * size * 4);
  const scaleX = srcW / size;
  const scaleY = srcH / size;

  for (let dy = 0; dy < size; dy += 1) {
    const sy0 = dy * scaleY;
    const sy1 = (dy + 1) * scaleY;
    const iy0 = Math.floor(sy0);
    const iy1 = Math.min(srcH - 1, Math.ceil(sy1) - 1);
    for (let dx = 0; dx < size; dx += 1) {
      const sx0 = dx * scaleX;
      const sx1 = (dx + 1) * scaleX;
      const ix0 = Math.floor(sx0);
      const ix1 = Math.min(srcW - 1, Math.ceil(sx1) - 1);

      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let sumA = 0;
      let sumW = 0;
      for (let sy = iy0; sy <= iy1; sy += 1) {
        const wy = Math.min(sy + 1, sy1) - Math.max(sy, sy0);
        const rowOff = sy * srcW;
        for (let sx = ix0; sx <= ix1; sx += 1) {
          const wx = Math.min(sx + 1, sx1) - Math.max(sx, sx0);
          const w = wx * wy;
          const off = (rowOff + sx) * 4;
          const a = src[off + 3] / 255;
          sumR += src[off] * a * w;
          sumG += src[off + 1] * a * w;
          sumB += src[off + 2] * a * w;
          sumA += a * w;
          sumW += w;
        }
      }

      const dstOff = (dy * size + dx) * 4;
      if (sumA > 1e-6 && sumW > 0) {
        dst[dstOff] = Math.min(255, Math.round(sumR / sumA));
        dst[dstOff + 1] = Math.min(255, Math.round(sumG / sumA));
        dst[dstOff + 2] = Math.min(255, Math.round(sumB / sumA));
        dst[dstOff + 3] = Math.min(255, Math.round((sumA / sumW) * 255));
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

function scanlines(size) {
  const rgba = rasterize(size);
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y += 1) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return raw;
}

// Decoded IHDR + scanlines of a PNG produced by this script. Comparing decoded pixels (not the
// compressed bytes) keeps `--check` stable across zlib builds of different Node.js versions.
function decodePngPixels(png) {
  let pos = 8;
  let ihdr = null;
  const idat = [];
  while (pos + 8 <= png.length) {
    const len = png.readUInt32BE(pos);
    const type = png.toString("ascii", pos + 4, pos + 8);
    const data = png.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") ihdr = Buffer.from(data);
    if (type === "IDAT") idat.push(data);
    pos += 12 + len;
  }
  return Buffer.concat([ihdr || Buffer.alloc(0), zlib.inflateSync(Buffer.concat(idat))]);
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

// ICNS elements: type code, then the pixel size of the PNG stored under it.
const ICNS_ELEMENTS = [
  ["ic07", 128],
  ["ic08", 256],
  ["ic09", 512],
  ["ic13", 256], // 128x128 @2x
  ["ic14", 512], // 256x256 @2x
];

const ICNS_HEADER_BYTES = 8; // 4-byte type + 4-byte big-endian length

function pngElement(type, data) {
  const head = Buffer.alloc(ICNS_HEADER_BYTES);
  head.write(type, 0, "ascii");
  head.writeUInt32BE(ICNS_HEADER_BYTES + data.length, 4);
  return Buffer.concat([head, data]);
}

// macOS icon container with PNG-compressed elements (macOS 10.7 and later).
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

function encodePng(size) {
  const raw = scanlines(size);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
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

const pngBySize = new Map();
function cachedPng(size) {
  let bytes = pngBySize.get(size);
  if (!bytes) {
    bytes = encodePng(size);
    pngBySize.set(size, bytes);
  }
  return bytes;
}

const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];
let cachedIco = null;
function sharedIco() {
  if (!cachedIco) cachedIco = encodeIco(ICO_SIZES, cachedPng);
  return cachedIco;
}

const OUTPUTS = [
  [path.join(DESKTOP_ICON_DIR, "32x32.png"), () => cachedPng(32)],
  [path.join(DESKTOP_ICON_DIR, "128x128.png"), () => cachedPng(128)],
  [path.join(DESKTOP_ICON_DIR, "128x128@2x.png"), () => cachedPng(256)],
  [path.join(DESKTOP_ICON_DIR, "icon.png"), () => cachedPng(512)],
  [path.join(DESKTOP_ICON_DIR, "icon.ico"), () => sharedIco()],
  [path.join(DESKTOP_ICON_DIR, "icon.icns"), () => encodeIcns(cachedPng)],
  [DOCS_LOGO, () => cachedPng(512)],
  [DOCS_FAVICON_PNG, () => cachedPng(192)],
  [DOCS_FAVICON_ICO, () => sharedIco()],
  [WEBUI_FAVICON_SVG, () => encodeSvgFavicon(128, cachedPng)],
];

/** Pixel decoder per output extension; PNG is the default. */
const PIXEL_DECODERS = Object.freeze({ ".ico": decodeIcoPixels, ".icns": decodeIcnsPixels, ".svg": decodeSvgPixels });
const checkOnly = process.argv.includes("--check");
const stale = [];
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
if (checkOnly) console.log(`Icons are up to date (${OUTPUTS.length} files).`);
