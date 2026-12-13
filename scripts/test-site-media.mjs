// The site's media (QA 2026-12-04): the `shot:<id>` images of the docs pages and the README's media point at files that exist, no media file is
// bigger than 5 MiB, and the rehype plugin turns a shot image into one picture with a light and a dark source.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import rehypeShot from "../docs-site/src/integrations/rehype-shot.mjs";
import { SHOT_THEME_SCRIPT } from "../docs-site/src/data/shot-theme.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MEDIA = path.join(ROOT, "docs-site/public/media");
const MAX_BYTES = 5 * 1024 * 1024;

const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]));

test("a shot image alone in its paragraph becomes a figure with a dark and a light source", () => {
  const image = { type: "element", tagName: "img", properties: { src: "shot:sheet", alt: "표" }, children: [] };
  const tree = { type: "root", children: [{ type: "element", tagName: "p", properties: {}, children: [image] }] };
  rehypeShot()(tree);
  const [figure] = tree.children;
  assert.equal(figure.tagName, "figure");
  const [picture] = figure.children;
  const [dark, light, img] = picture.children;
  assert.equal(dark.properties.srcSet, "/media/shots/sheet-dark.webp");
  assert.equal(dark.properties.media, "(prefers-color-scheme: dark)");
  assert.equal(light.properties.srcSet, "/media/shots/sheet-light.webp");
  assert.equal(img.properties.src, "/media/shots/sheet-light.png");
  assert.equal(img.properties.alt, "표");
  assert.equal(img.properties.loading, "lazy");
});

test("other images and shot images inside a sentence are left alone", () => {
  const plain = { type: "element", tagName: "p", properties: {}, children: [{ type: "element", tagName: "img", properties: { src: "/a.png" }, children: [] }] };
  const inline = { type: "element", tagName: "p", properties: {}, children: [{ type: "text", value: "x " }, { type: "element", tagName: "img", properties: { src: "shot:doc" }, children: [] }] };
  const tree = { type: "root", children: [plain, inline] };
  rehypeShot()(tree);
  assert.deepEqual(tree.children, [plain, inline]);
});

test("the theme script moves the dark source and the lazy tiles with the site's theme", () => {
  assert.match(SHOT_THEME_SCRIPT, /source\[data-eo-dark\]/);
  assert.match(SHOT_THEME_SCRIPT, /img\[data-eo-light\]/);
  assert.match(SHOT_THEME_SCRIPT, /attributeFilter: \['data-theme'\]/);
  assert.doesNotThrow(() => new Function(SHOT_THEME_SCRIPT));
});

test("every shot used by a docs page has its light and dark files", () => {
  const pages = walk(path.join(ROOT, "docs-site/src/content/docs")).filter((file) => /\.mdx?$/.test(file));
  const ids = new Set(pages.flatMap((file) => [...fs.readFileSync(file, "utf8").matchAll(/\]\(shot:([a-z0-9-]+)\)/g)].map((match) => match[1])));
  assert.ok(ids.size >= 8, `the feature pages use ${ids.size} shots`);
  for (const id of ids) {
    for (const theme of ["light", "dark"]) {
      for (const ext of ["webp", "png"]) assert.ok(fs.existsSync(path.join(MEDIA, "shots", `${id}-${theme}.${ext}`)), `${id}-${theme}.${ext}`);
    }
  }
});

test("every media file the README, landing page, or docs clips name exists", () => {
  const readme = fs.readFileSync(path.join(ROOT, "README.md"), "utf8");
  const landing = fs.readFileSync(path.join(ROOT, "docs-site/src/components/Landing.astro"), "utf8");
  const paths = new Set([...readme.matchAll(/docs-site\/public\/media\/[\w./-]+/g)].map((match) => match[0]));
  assert.ok(paths.has("docs-site/public/media/clips/hero.gif"), "the README opens with the GIF");
  for (const gif of ["copilot.gif", "copilot-doc.gif", "copilot-hwp.gif", "copilot-slide.gif"]) {
    assert.ok(paths.has(`docs-site/public/media/clips/${gif}`), `the README shows ${gif}`);
  }
  for (const rel of paths) assert.ok(fs.existsSync(path.join(ROOT, rel)), rel);
  const demosBlock = landing.match(/const demos = \[([\s\S]*?)\];/)?.[1] || "";
  const galleryBlock = landing.match(/const gallery = \[([\s\S]*?)\];/)?.[1] || "";
  const demoIds = new Set([...demosBlock.matchAll(/id:\s*'([a-z0-9-]+)'/g)].map((match) => match[1]));
  const galleryIds = new Set([...galleryBlock.matchAll(/id:\s*'([a-z0-9-]+)'/g)].map((match) => match[1]));
  const allCopilotClipIds = ["copilot", "copilot-doc", "copilot-hwp", "copilot-slide", "copilot-base", "copilot-board", "copilot-pdf"];
  for (const id of allCopilotClipIds) {
    assert.ok(demoIds.has(id), `the landing page demos include ${id}`);
  }
  const nonFeaturedDemoCount = [...demosBlock.matchAll(/id:\s*'([a-z0-9-]+)'/g)].length - [...demosBlock.matchAll(/featured:\s*true/g)].length;
  assert.equal(nonFeaturedDemoCount % 2, 0, "the 2-column landing demos grid has an even number of non-featured tiles");
  for (const id of demoIds) {
    for (const stem of [id, `${id}-dark`]) {
      for (const ext of ["mp4", "webm", "webp"]) {
        assert.ok(fs.existsSync(path.join(MEDIA, "clips", `${stem}.${ext}`)), `landing demo ${stem}.${ext}`);
      }
    }
  }
  assert.ok(galleryIds.size >= 8, `the landing gallery lists ${galleryIds.size} modules`);
  for (const id of galleryIds) {
    for (const theme of ["light", "dark"]) {
      assert.ok(fs.existsSync(path.join(MEDIA, "shots", `${id}-${theme}-800.webp`)), `landing gallery ${id}-${theme}-800.webp`);
    }
  }
  const mdxPages = walk(path.join(ROOT, "docs-site/src/content/docs")).filter((file) => file.endsWith(".mdx"));
  const clipIds = new Set(mdxPages.flatMap((file) => [...fs.readFileSync(file, "utf8").matchAll(/<Clip\b[^>]*\bid="([a-z0-9-]+)"/g)].map((match) => match[1])));
  for (const id of allCopilotClipIds) {
    assert.ok(clipIds.has(id), `the copilot docs pages embed ${id}`);
  }
  for (const relDoc of ["docs-site/src/content/docs/features/copilot.mdx", "docs-site/src/content/docs/en/features/copilot.mdx"]) {
    const body = fs.readFileSync(path.join(ROOT, relDoc), "utf8");
    for (const id of allCopilotClipIds) {
      assert.match(body, new RegExp(`<Clip\\b[^>]*\\bid="${id}"`), `${relDoc} embeds ${id}`);
    }
  }
  for (const id of clipIds) {
    for (const stem of [id, `${id}-dark`]) {
      for (const ext of ["mp4", "webm", "webp"]) {
        assert.ok(fs.existsSync(path.join(MEDIA, "clips", `${stem}.${ext}`)), `${stem}.${ext}`);
      }
    }
  }
});

test("a clip comes in mp4, webm and a poster for both themes, each video under 600 kB, and no media file is over 5 MiB", () => {
  const clips = fs.readdirSync(path.join(MEDIA, "clips")).filter((name) => name.endsWith(".mp4")).map((name) => name.slice(0, -4));
  assert.ok(clips.length >= 6, "three clips in two themes at least");
  for (const id of clips.filter((name) => !name.endsWith("-dark"))) assert.ok(clips.includes(`${id}-dark`), `${id} has a dark clip`);
  for (const id of clips) {
    for (const ext of ["mp4", "webm", "webp"]) assert.ok(fs.existsSync(path.join(MEDIA, "clips", `${id}.${ext}`)), `${id}.${ext}`);
    for (const ext of ["mp4", "webm"]) assert.ok(fs.statSync(path.join(MEDIA, "clips", `${id}.${ext}`)).size <= 600 * 1000, `${id}.${ext} is over 600 kB`);
  }
  for (const file of walk(MEDIA)) assert.ok(fs.statSync(file).size <= MAX_BYTES, `${path.relative(ROOT, file)} is over 5 MiB`);
});

/** Reads duration in seconds from an MP4 `mvhd` box without external binaries. */
function mp4DurationSeconds(buf) {
  function findBox(start, end, target) {
    let pos = start;
    while (pos + 8 <= end) {
      let size = buf.readUInt32BE(pos);
      const type = buf.toString("ascii", pos + 4, pos + 8);
      let header = 8;
      if (size === 1 && pos + 16 <= end) {
        size = Number(buf.readBigUInt64BE(pos + 8));
        header = 16;
      } else if (size === 0) {
        size = end - pos;
      }
      if (size < header || pos + size > end) break;
      if (type === target) return { start: pos + header, end: pos + size };
      if (type === "moov") {
        const inner = findBox(pos + header, pos + size, target);
        if (inner) return inner;
      }
      pos += size;
    }
    return null;
  }
  const mvhd = findBox(0, buf.length, "mvhd");
  if (!mvhd) return NaN;
  const version = buf[mvhd.start];
  if (version === 1 && mvhd.start + 32 <= mvhd.end) {
    const timescale = buf.readUInt32BE(mvhd.start + 20);
    const duration = Number(buf.readBigUInt64BE(mvhd.start + 24));
    return timescale > 0 ? duration / timescale : NaN;
  }
  if (version === 0 && mvhd.start + 20 <= mvhd.end) {
    const timescale = buf.readUInt32BE(mvhd.start + 12);
    const duration = buf.readUInt32BE(mvhd.start + 16);
    return timescale > 0 ? duration / timescale : NaN;
  }
  return NaN;
}

/** Decodes GIF89a LZW pixel indices for a single frame with bounded output. */
function decodeGifLzw(data, minCodeSize, pixelCount) {
  const out = new Uint8Array(pixelCount);
  const clearCode = 1 << minCodeSize;
  const eoi = clearCode + 1;
  let codeSize = minCodeSize + 1;
  let nextCode = eoi + 1;
  const prefix = new Int32Array(4096);
  const suffix = new Uint8Array(4096);
  const stack = new Uint8Array(4096);
  for (let k = 0; k < clearCode; k += 1) {
    prefix[k] = -1;
    suffix[k] = k;
  }
  let bitPos = 0;
  let outPos = 0;
  let prevCode = -1;
  const readCode = () => {
    let code = 0;
    for (let b = 0; b < codeSize; b += 1) {
      const idx = bitPos >> 3;
      if (idx >= data.length) return eoi;
      code |= ((data[idx] >> (bitPos & 7)) & 1) << b;
      bitPos += 1;
    }
    return code;
  };
  while (outPos < pixelCount) {
    const code = readCode();
    if (code === eoi) break;
    if (code === clearCode) {
      codeSize = minCodeSize + 1;
      nextCode = eoi + 1;
      prevCode = -1;
      continue;
    }
    let cur = code;
    let top = 0;
    if (cur >= nextCode) {
      if (prevCode < 0) break;
      let t = prevCode;
      while (prefix[t] >= 0) t = prefix[t];
      stack[top++] = suffix[t];
      cur = prevCode;
    }
    while (cur >= 0 && top < 4096) {
      stack[top++] = suffix[cur];
      cur = prefix[cur];
    }
    const firstChar = stack[top - 1];
    for (let s = top - 1; s >= 0 && outPos < pixelCount; s -= 1) out[outPos++] = stack[s];
    if (prevCode >= 0 && nextCode < 4096) {
      prefix[nextCode] = prevCode;
      suffix[nextCode] = firstChar;
      nextCode += 1;
      if (nextCode === (1 << codeSize) && codeSize < 12) codeSize += 1;
    }
    prevCode = code;
  }
  return out;
}

/** Measures real pixel motion across decoded GIF frames so frozen recordings fail regression checks. */
function inspectGifMotion(buf) {
  const width = buf.readUInt16LE(6);
  const height = buf.readUInt16LE(8);
  const packed = buf[10];
  let pos = 13;
  const gct = (packed & 0x80) ? buf.subarray(pos, pos + 3 * (1 << ((packed & 7) + 1))) : null;
  if (gct) pos += gct.length;
  const canvas = new Uint8Array(width * height * 3);
  const samples = [];
  let frameCount = 0;
  let totalCs = 0;
  let curDelay = 0;
  let transparent = -1;
  while (pos < buf.length) {
    const introducer = buf[pos++];
    if (introducer === 0x3b) break;
    if (introducer === 0x21) {
      const label = buf[pos++];
      if (label === 0xf9 && buf[pos] === 4) {
        curDelay = buf.readUInt16LE(pos + 2);
        transparent = (buf[pos + 1] & 1) ? buf[pos + 4] : -1;
      }
      while (pos < buf.length) {
        const sz = buf[pos++];
        if (!sz) break;
        pos += sz;
      }
    } else if (introducer === 0x2c) {
      const x = buf.readUInt16LE(pos);
      const y = buf.readUInt16LE(pos + 2);
      const w = buf.readUInt16LE(pos + 4);
      const h = buf.readUInt16LE(pos + 6);
      const lp = buf[pos + 8];
      pos += 9;
      let ct = gct;
      if (lp & 0x80) {
        const len = 3 * (1 << ((lp & 7) + 1));
        ct = buf.subarray(pos, pos + len);
        pos += len;
      }
      const minCode = buf[pos++];
      const chunks = [];
      while (pos < buf.length) {
        const sz = buf[pos++];
        if (!sz) break;
        chunks.push(buf.subarray(pos, pos + sz));
        pos += sz;
      }
      const indices = decodeGifLzw(Buffer.concat(chunks), minCode, w * h);
      if (ct) {
        for (let py = 0; py < h && y + py < height; py += 1) {
          for (let px = 0; px < w && x + px < width; px += 1) {
            const idx = indices[py * w + px];
            if (idx === transparent || idx * 3 + 2 >= ct.length) continue;
            const dst = ((y + py) * width + (x + px)) * 3;
            canvas[dst] = ct[idx * 3];
            canvas[dst + 1] = ct[idx * 3 + 1];
            canvas[dst + 2] = ct[idx * 3 + 2];
          }
        }
      }
      frameCount += 1;
      totalCs += curDelay;
      if (frameCount === 1 || frameCount % 8 === 0) samples.push(Uint8Array.from(canvas));
      transparent = -1;
      curDelay = 0;
    } else {
      break;
    }
  }
  if (frameCount > 0) samples.push(Uint8Array.from(canvas));
  const diffPct = (a, b) => {
    let changed = 0;
    for (let i = 0; i < a.length; i += 3) {
      if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 24) changed += 1;
    }
    return (changed / (a.length / 3)) * 100;
  };
  let maxChangePct = 0;
  for (let i = 1; i < samples.length; i += 1) {
    maxChangePct = Math.max(maxChangePct, diffPct(samples[0], samples[i]));
  }
  const firstToLastPct = samples.length >= 2 ? diffPct(samples[0], samples[samples.length - 1]) : 0;
  return { frameCount, durationSec: totalCs / 100, maxChangePct, firstToLastPct };
}

test("recorded clips stay within normal duration bounds and every README GIF contains real animation", () => {
  const clipDir = path.join(MEDIA, "clips");
  const mp4s = fs.readdirSync(clipDir).filter((name) => name.endsWith(".mp4")).sort((a, b) => a.localeCompare(b));
  assert.ok(mp4s.length >= 6);
  for (const name of mp4s) {
    const dur = mp4DurationSeconds(fs.readFileSync(path.join(clipDir, name)));
    assert.ok(Number.isFinite(dur) && dur >= 3 && dur <= 30, `${name} duration ${dur.toFixed(2)}s out of [3, 30]s (selector timeout or stalled cut?)`);
  }
  const gifs = fs.readdirSync(clipDir).filter((name) => name.endsWith(".gif")).sort((a, b) => a.localeCompare(b));
  assert.ok(gifs.length >= 5);
  for (const name of gifs) {
    const motion = inspectGifMotion(fs.readFileSync(path.join(clipDir, name)));
    assert.ok(motion.frameCount >= 10, `${name} has too few frames (${motion.frameCount})`);
    assert.ok(
      motion.maxChangePct >= 1.0 && motion.firstToLastPct >= 1.0,
      `${name} appears frozen (maxChange=${motion.maxChangePct.toFixed(3)}%, firstToLast=${motion.firstToLastPct.toFixed(3)}%)`,
    );
  }
});
