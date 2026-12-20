import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE_ICON = path.join(ROOT, "assets/brand/consorsoffice-icon-source.png");
const DESKTOP_DIR = path.join(ROOT, "crates/consorsoffice-desktop/icons");
const DOCS_LOGO = path.join(ROOT, "docs-site/src/assets/logo.png");
const DOCS_FAVICON_PNG = path.join(ROOT, "docs-site/public/favicon.png");
const DOCS_FAVICON_ICO = path.join(ROOT, "docs-site/public/favicon.ico");
const WEBUI_FAVICON_SVG = path.join(ROOT, "crates/consorsoffice-app/ui/favicon.svg");

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const EXPECTED_ICNS_SLOTS = [
  ["icp4", 16],
  ["ic11", 32],
  ["icp5", 32],
  ["ic12", 64],
  ["ic07", 128],
  ["ic13", 256],
  ["ic08", 256],
  ["ic14", 512],
  ["ic09", 512],
  ["ic10", 1024],
];
const EXPECTED_ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

function decodePng(png) {
  assert.ok(png.subarray(0, 8).equals(PNG_SIGNATURE), "valid PNG signature");
  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idat = [];
  while (pos + 8 <= png.length) {
    const len = png.readUInt32BE(pos);
    const type = png.toString("ascii", pos + 4, pos + 8);
    const data = png.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      break;
    }
    pos += 12 + len;
  }
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const recon = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    for (let i = 0; i < stride; i += 1) {
      const x = raw[y * (stride + 1) + 1 + i];
      const a = i >= bpp ? recon[y * stride + i - bpp] : 0;
      const b = y > 0 ? recon[(y - 1) * stride + i] : 0;
      const c = y > 0 && i >= bpp ? recon[(y - 1) * stride + i - bpp] : 0;
      let pred = 0;
      if (filter === 1) pred = a;
      else if (filter === 2) pred = b;
      else if (filter === 3) pred = (a + b) >> 1;
      else if (filter === 4) pred = paeth(a, b, c);
      recon[y * stride + i] = (x + pred) & 0xff;
    }
  }
  const pixel = (x, y) => {
    const off = (y * width + x) * bpp;
    return bpp === 4
      ? [recon[off], recon[off + 1], recon[off + 2], recon[off + 3]]
      : [recon[off], recon[off + 1], recon[off + 2], 255];
  };
  return { width, height, bitDepth, colorType, pixel };
}

function assertRgbaTransparentCorners(img, label) {
  assert.equal(img.bitDepth, 8, `${label}: 8-bit depth`);
  assert.equal(img.colorType, 6, `${label}: RGBA color type (alpha channel present)`);
  const corners = [
    [0, 0],
    [img.width - 1, 0],
    [0, img.height - 1],
    [img.width - 1, img.height - 1],
  ];
  for (const [x, y] of corners) {
    const [r, g, b, a] = img.pixel(x, y);
    assert.equal(a, 0, `${label}: corner (${x},${y}) must be transparent, got rgba(${r},${g},${b},${a})`);
  }
}

function assertNoWhiteEdgeBleed(img, label) {
  // Outside the inner artwork bounding box (doc+quill sits inside [18%..88%, 12%..90%] of the tile),
  // no visible pixel in the outer 12% corner squares may be bright white.
  const band = Math.max(2, Math.floor(img.width * 0.12));
  let whiteCornerPixels = 0;
  for (let y = 0; y < img.height; y += 1) {
    const inCornerY = y < band || y >= img.height - band;
    if (!inCornerY) continue;
    for (let x = 0; x < img.width; x += 1) {
      if (x >= band && x < img.width - band) continue;
      const [r, g, b, a] = img.pixel(x, y);
      if (a > 0 && (r > 80 || g > 100 || b > 140)) whiteCornerPixels += 1;
    }
  }
  assert.equal(whiteCornerPixels, 0, `${label}: found ${whiteCornerPixels} bright/white corner bleed pixels`);
}

function assertMacOsGrid(img, label) {
  // macOS HIG grid: ~10% transparent outer margin (100/1024 = 9.77%), squircle tile centered.
  const margin = Math.floor((img.width * 96) / 1024);
  if (margin >= 1) {
    const mid = Math.floor(img.width / 2);
    const probes = [
      [mid, margin - 1],
      [mid, img.height - margin],
      [margin - 1, mid],
      [img.width - margin, mid],
    ];
    for (const [x, y] of probes) {
      const [, , , a] = img.pixel(x, y);
      assert.equal(a, 0, `${label}: macOS margin probe (${x},${y}) must be transparent (alpha=0), got ${a}`);
    }
  }
  // Inside the tile (e.g. 20% from top/bottom at center), the navy background must be opaque.
  const inner = Math.floor(img.width * 0.16);
  const mid = Math.floor(img.width / 2);
  const [r, g, b, a] = img.pixel(mid, inner);
  assert.equal(a, 255, `${label}: navy tile probe (${mid},${inner}) must be opaque, got alpha=${a}`);
  assert.ok(r < 40 && g < 70 && b > 50, `${label}: expected deep navy at (${mid},${inner}), got rgb(${r},${g},${b})`);
  // Squircle corner of the 824x824 tile (at 100/1024 + 25/1024 diagonal) must be transparent.
  if (img.width >= 128) {
    const diag = Math.floor((img.width * 124) / 1024);
    const [, , , cornerAlpha] = img.pixel(diag, diag);
    assert.equal(cornerAlpha, 0, `${label}: macOS squircle outer corner (${diag},${diag}) must be transparent`);
  }
}

test("master source PNG carries RGBA alpha, transparent corners, and zero white corner bleed", () => {
  const img = decodePng(fs.readFileSync(SOURCE_ICON));
  assert.equal(img.width, 1024);
  assert.equal(img.height, 1024);
  assertRgbaTransparentCorners(img, "source");
  assertNoWhiteEdgeBleed(img, "source");
});

test("macOS ICNS contains all 10 Retina/standard PNG slots on the macOS squircle grid", () => {
  const icns = fs.readFileSync(path.join(DESKTOP_DIR, "icon.icns"));
  assert.equal(icns.toString("ascii", 0, 4), "icns");
  const found = [];
  for (let off = 8; off < icns.length; ) {
    const type = icns.toString("ascii", off, off + 4);
    const len = icns.readUInt32BE(off + 4);
    const img = decodePng(icns.subarray(off + 8, off + len));
    found.push([type, img.width]);
    assert.equal(img.width, img.height, `icns:${type} must be square`);
    assertRgbaTransparentCorners(img, `icns:${type}`);
    assertNoWhiteEdgeBleed(img, `icns:${type}`);
    assertMacOsGrid(img, `icns:${type}`);
    off += len;
  }
  assert.deepEqual(found, EXPECTED_ICNS_SLOTS);
});

test("desktop icon.png follows the macOS squircle grid and Linux PNGs follow freedesktop hicolor padding", () => {
  const mainPng = decodePng(fs.readFileSync(path.join(DESKTOP_DIR, "icon.png")));
  assert.equal(mainPng.width, 512);
  assertRgbaTransparentCorners(mainPng, "icon.png");
  assertNoWhiteEdgeBleed(mainPng, "icon.png");
  assertMacOsGrid(mainPng, "icon.png");

  for (const [name, size] of [
    ["32x32.png", 32],
    ["128x128.png", 128],
    ["128x128@2x.png", 256],
  ]) {
    const img = decodePng(fs.readFileSync(path.join(DESKTOP_DIR, name)));
    assert.equal(img.width, size);
    assert.equal(img.height, size);
    assertRgbaTransparentCorners(img, name);
    assertNoWhiteEdgeBleed(img, name);
    // Linux hicolor ~6.25% margin: (size * 64 / 1024) - 1 is transparent, tile inside is opaque.
    const margin = Math.floor((size * 60) / 1024);
    const mid = Math.floor(size / 2);
    if (margin >= 1) {
      assert.equal(img.pixel(mid, margin - 1)[3], 0, `${name}: Linux outer margin must be transparent`);
    }
    assert.equal(img.pixel(mid, Math.floor(size * 0.12))[3], 255, `${name}: Linux tile interior must be opaque`);
  }
});

test("Windows ICO and docs/WebUI favicons carry RGBA transparent squircle corners", () => {
  for (const icoPath of [path.join(DESKTOP_DIR, "icon.ico"), DOCS_FAVICON_ICO]) {
    const ico = fs.readFileSync(icoPath);
    const count = ico.readUInt16LE(4);
    const sizes = [];
    for (let i = 0; i < count; i += 1) {
      const len = ico.readUInt32LE(6 + 16 * i + 8);
      const off = ico.readUInt32LE(6 + 16 * i + 12);
      const img = decodePng(ico.subarray(off, off + len));
      sizes.push(img.width);
      assertRgbaTransparentCorners(img, `${path.basename(icoPath)}:${img.width}`);
      assertNoWhiteEdgeBleed(img, `${path.basename(icoPath)}:${img.width}`);
    }
    assert.deepEqual(sizes, EXPECTED_ICO_SIZES);
  }

  for (const [pngPath, size] of [
    [DOCS_LOGO, 512],
    [DOCS_FAVICON_PNG, 192],
  ]) {
    const img = decodePng(fs.readFileSync(pngPath));
    assert.equal(img.width, size);
    assertRgbaTransparentCorners(img, path.basename(pngPath));
    assertNoWhiteEdgeBleed(img, path.basename(pngPath));
  }

  const svgText = fs.readFileSync(WEBUI_FAVICON_SVG, "utf8");
  const match = svgText.match(/href="data:image\/png;base64,([A-Za-z0-9+/=]+)"/);
  assert.ok(match, "favicon.svg embeds base64 PNG");
  const svgPng = decodePng(Buffer.from(match[1], "base64"));
  assert.equal(svgPng.width, 128);
  assertRgbaTransparentCorners(svgPng, "favicon.svg");
  assertNoWhiteEdgeBleed(svgPng, "favicon.svg");
});

test("generate-desktop-icons.mjs --check passes deterministically", () => {
  const out = execFileSync(process.execPath, [path.join(ROOT, "scripts/generate-desktop-icons.mjs"), "--check"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.match(out, /Icons are up to date/);
});
