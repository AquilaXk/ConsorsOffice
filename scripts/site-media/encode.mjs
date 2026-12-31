// Encoders of scripts/capture-site-media.mjs: ffmpeg for the clips (H.264 mp4, VP9 webm, the README GIF in two passes), cwebp and ImageMagick for
// the screenshots. The tools are looked up on PATH (Homebrew puts them in /opt/homebrew/bin); EO_FFMPEG, EO_FFPROBE, EO_CWEBP and EO_MAGICK name other binaries.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const BIN_DIRS = ["/opt/homebrew/bin", "/usr/local/bin"];
const tool = (name, env) => process.env[env] || BIN_DIRS.map((dir) => path.join(dir, name)).find((file) => fs.existsSync(file)) || name;
const FFMPEG = tool("ffmpeg", "EO_FFMPEG");
const FFPROBE = tool("ffprobe", "EO_FFPROBE");
const CWEBP = tool("cwebp", "EO_CWEBP");
const MAGICK = tool("magick", "EO_MAGICK");

export const CROP_DETECT_FILTER = "format=rgb24,cropdetect=limit=4:round=2:skip=0";

// Some WebKit builds leave pure-black or neutral-gray RGB(128,128,128) padding on the right/bottom of a 1280x800 recording while
// other builds fill all 1280x800 pixels. Convert to RGB24 before `cropdetect` so limited-range YUV420p black (Y=16) maps to RGB(0,0,0):
// limit=4 trims black padding without cutting off right-docked UI panels or dark-theme surfaces (dark Copilot panel is #09090b = RGB 9,9,11).
// When `cropdetect` sees a full frame, also inspect a decoded RGB24 frame for WebKit's neutral-gray L-shaped right+bottom padding.
function detectGrayPaddingCrop(source, probeAt, width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1100 || height < 700) return null;
  const raw = spawnSync(
    FFMPEG,
    ["-hide_banner", "-loglevel", "error", "-ss", probeAt.toFixed(2), "-i", source, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
    { stdio: ["ignore", "pipe", "pipe"], maxBuffer: width * height * 3 + 65536 },
  );
  if (raw.status !== 0 || !raw.stdout || raw.stdout.length !== width * height * 3) return null;
  const buf = raw.stdout;
  const isPadGray = (idx) =>
    Math.abs(buf[idx] - 128) <= 6 &&
    Math.abs(buf[idx + 1] - 128) <= 6 &&
    Math.abs(buf[idx + 2] - 128) <= 6;

  let padR = 0;
  const maxPadR = width - 1100;
  for (let x = width - 1; x >= width - maxPadR; x -= 1) {
    let matches = 0;
    for (let y = 0; y < height; y += 1) {
      if (isPadGray((y * width + x) * 3)) matches += 1;
    }
    if (matches < height * 0.99) break;
    padR += 1;
  }

  let padB = 0;
  const maxPadB = height - 700;
  for (let y = height - 1; y >= height - maxPadB; y -= 1) {
    let matches = 0;
    const rowStart = y * width * 3;
    for (let x = 0; x < width; x += 1) {
      if (isPadGray(rowStart + x * 3)) matches += 1;
    }
    if (matches < width * 0.99) break;
    padB += 1;
  }

  // Require both right and bottom uniform gray strips (WebKit's L-shaped aspect-preserving padding) to avoid false positives.
  if (padR < 4 || padB < 4) return null;
  const cropW = (width - padR) & ~1;
  const cropH = (height - padB) & ~1;
  if (cropW >= 1100 && cropH >= 700 && (cropW < width || cropH < height)) {
    return `crop=${cropW}:${cropH}:0:0`;
  }
  return null;
}

export function detectRecordingCrop(source, atSeconds = 1) {
  const probeAt = Math.max(0, Number(atSeconds) || 0);
  const res = spawnSync(
    FFMPEG,
    ["-hide_banner", "-loglevel", "info", "-ss", probeAt.toFixed(2), "-i", source, "-frames:v", "3", "-vf", CROP_DETECT_FILTER, "-f", "null", "-"],
    { stdio: ["ignore", "pipe", "pipe"], maxBuffer: 8 * 1024 * 1024, encoding: "utf8" },
  );
  const out = `${res.stdout || ""}\n${res.stderr || ""}`;
  const blackCrop = parseDetectedCrop(out);
  const dimMatch = blackCrop?.match(/^crop=(\d+):(\d+):0:0$/);
  if (dimMatch) {
    const w = Number(dimMatch[1]);
    const h = Number(dimMatch[2]);
    // Only trims when `blackCrop` matched the full uncropped frame (`raw.stdout.length === w * h * 3`).
    const grayCrop = detectGrayPaddingCrop(source, probeAt, w, h);
    if (grayCrop) return grayCrop;
  }
  return blackCrop;
}

export function parseDetectedCrop(ffmpegOutput) {
  const matches = [...String(ffmpegOutput || "").matchAll(/crop=(\d+):(\d+):(\d+):(\d+)/g)];
  const last = matches.at(-1);
  if (!last) return null;
  const w = Number(last[1]);
  const h = Number(last[2]);
  const x = Number(last[3]);
  const y = Number(last[4]);
  if (x === 0 && y === 0 && w >= 1100 && h >= 700) return `crop=${w}:${h}:0:0`;
  return null;
}

const run = (bin, args) => execFileSync(bin, args, { stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
const ffmpeg = (args) => run(FFMPEG, ["-hide_banner", "-loglevel", "error", "-y", ...args]);

/** Length of a video in seconds. */
export function durationOf(file) {
  return Number(run(FFPROBE, ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file]).toString());
}

/** ImageMagick arguments that cut `crop` (`x`, `y`, `w` in CSS px, 16:10) out of a capture taken at `scale`x. */
const cropArgs = ({ x, y, w }, scale) => {
  const h = Math.round(w * 0.625);
  return ["-crop", `${w * scale}x${h * scale}+${x * scale}+${y * scale}`, "+repage"];
};

/** The cut of a capture, scaled to `width` px: a lossy WebP and a PNG alternative of 256 colors at most (the window chrome is flat color). */
export function encodeShot(rawPng, outBase, { crop, scale, width = 1280, webpQuality = 82 }) {
  const scaled = `${outBase}.scaled.png`;
  run(MAGICK, [rawPng, ...cropArgs(crop, scale), "-filter", "Lanczos", "-resize", `${width}x`, "-strip", scaled]);
  run(CWEBP, ["-quiet", "-q", String(webpQuality), "-m", "6", "-sharp_yuv", scaled, "-o", `${outBase}.webp`]);
  run(MAGICK, [scaled, "-dither", "None", "-colors", "256", "-define", "png:compression-level=9", "-strip", `PNG8:${outBase}.png`]);
  fs.rmSync(scaled);
  return [`${outBase}.webp`, `${outBase}.png`];
}

/** The 1600x1000 social preview (`docs-site/public/og.png`) from a full-window raw capture, as a palette PNG to match the site's other screenshots. */
export function encodeOg(rawPng, outFile, { width = 1600, height = 1000 }) {
  run(MAGICK, [rawPng, "-filter", "Lanczos", "-resize", `${width}x${height}`, "-strip", "-dither", "None", "-colors", "256", "-define", "png:compression-level=9", `PNG8:${outFile}`]);
  return outFile;
}

/** A smaller WebP of the same cut (tiles and the srcset candidate for narrow screens). */
export function encodeShotSmall(rawPng, outFile, { crop, scale, width = 800, webpQuality = 80 }) {
  const scaled = `${outFile}.scaled.png`;
  run(MAGICK, [rawPng, ...cropArgs(crop, scale), "-filter", "Lanczos", "-resize", `${width}x`, "-strip", scaled]);
  run(CWEBP, ["-quiet", "-q", String(webpQuality), "-m", "6", "-sharp_yuv", scaled, "-o", outFile]);
  fs.rmSync(scaled);
  return outFile;
}

/**
 * Cuts `source` (the browser's recording) from `start` for `length` seconds and writes outBase.mp4, outBase.webm and the poster outBase.webp.
 * The poster is a frame near the end, where the work is on screen.
 */
export function encodeClip(source, outBase, { start, length, width = 1280, crfMp4 = 30, crfWebm = 44, crop } = {}) {
  const resolvedCrop = crop === undefined ? detectRecordingCrop(source, start + Math.min(length * 0.5, 1)) : crop;
  const vfPrefix = resolvedCrop ? `${resolvedCrop},` : "";
  const cut = ["-ss", start.toFixed(2), "-i", source, "-t", length.toFixed(2), "-an", "-vf", `${vfPrefix}fps=25,scale=${width}:-2:flags=lanczos`];
  ffmpeg([...cut, "-c:v", "libx264", "-preset", "slow", "-crf", String(crfMp4), "-pix_fmt", "yuv420p", "-movflags", "+faststart", `${outBase}.mp4`]);
  ffmpeg([...cut, "-c:v", "libvpx-vp9", "-crf", String(crfWebm), "-b:v", "0", "-row-mt", "1", "-pix_fmt", "yuv420p", `${outBase}.webm`]);
  const frame = `${outBase}.poster.png`;
  ffmpeg(["-ss", (start + length - 0.4).toFixed(2), "-i", source, "-frames:v", "1", "-vf", `${vfPrefix}scale=${width}:-2:flags=lanczos`, frame]);
  run(CWEBP, ["-quiet", "-q", "80", "-m", "6", frame, "-o", `${outBase}.webp`]);
  fs.rmSync(frame);
  return [`${outBase}.mp4`, `${outBase}.webm`, `${outBase}.webp`];
}

/** The README's animated image: palettegen and paletteuse in two passes over the cut. */
export function encodeGif(source, outFile, { start, length, width = 800, fps = 10, colors = 128, crop } = {}) {
  const resolvedCrop = crop === undefined ? detectRecordingCrop(source, start + Math.min(length * 0.5, 1)) : crop;
  const vfPrefix = resolvedCrop ? `${resolvedCrop},` : "";
  const palette = `${outFile}.palette.png`;
  const chain = `${vfPrefix}fps=${fps},scale=${width}:-1:flags=lanczos`;
  const cut = ["-ss", start.toFixed(2), "-t", length.toFixed(2), "-i", source];
  // The screen is flat color and thin light lines: no dithering keeps the lines clean, and the palette is built over the whole cut.
  ffmpeg([...cut, "-vf", `${chain},palettegen=max_colors=${colors}:stats_mode=full`, palette]);
  ffmpeg([...cut, "-i", palette, "-lavfi", `${chain} [x]; [x][1:v] paletteuse=dither=none`, "-loop", "0", outFile]);
  fs.rmSync(palette);
  return outFile;
}
