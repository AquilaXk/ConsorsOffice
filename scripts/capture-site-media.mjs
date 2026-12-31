#!/usr/bin/env node
// Rebuilds the screenshots and clips of the site and the README from the real app (QA 2026-12-04):
// `node scripts/capture-site-media.mjs [--only shots|clips] [--ids doc,sheet,copilot] [--scheme light|dark] [--include-copilot] [--no-dotenv] [--out dir]` (--ids redoes only the named shots or clips).
// The app is the debug build of `consorsoffice-app --serve` driven in a real WebKit (the harness of scripts/webkit-dom), so what needs preparing is the
// same: EO_APP or a build in target-193 / target, EO_PW_DIR with playwright-core, PLAYWRIGHT_BROWSERS_PATH, and the editor bundle
// (node scripts/build-hwp-studio.mjs). The encoders are ffmpeg, cwebp and ImageMagick (see site-media/encode.mjs).
// The `copilot` clip uses a real model: set GEMINI_API_KEY (or GOOGLE_API_KEY / GOOGLE_AI_API_KEY) in environment or repo-root `.env` (optional EO_GEMINI_MODEL),
// or set EO_COPILOT_BASE_URL + EO_COPILOT_MODEL for a local loopback OpenAI-compatible server. Missing credentials fail closed when `copilot` is requested.
// Output (default docs-site/public/media): shots/<module>-<light|dark>.webp and .png (the content part of the window cut to 16:10, 1280 px wide),
// shots/<module>-<scheme>-800.webp (tiles and narrow screens), clips/<id>.mp4 .webm .webp (poster) and clips/<id>-dark.* (the dark scheme),
// clips/hero.gif (sheet) and clips/copilot.gif (copilot, when recorded), plus the 1600x1000 social preview `docs-site/public/og.png` from the sheet capture.
// Every file's path and size is printed at the end.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CLIPS, recordClip } from "./site-media/clips.mjs";
import { hasCopilotCredentials, startCopilotModelSession } from "./site-media/copilot-bridge.mjs";
import { detectRecordingCrop, durationOf, encodeClip, encodeGif, encodeOg, encodeShot, encodeShotSmall } from "./site-media/encode.mjs";
import { ensureDir, kb, sizeOf, startSession } from "./site-media/lib.mjs";
import { SCALE, SHOTS, exportSamplePdf, takeShot } from "./site-media/shots.mjs";
import { REPO } from "./webkit-dom/support.mjs";

const SCHEMES = ["light", "dark"];
const GIF_MAX_SECONDS = 14;

function parseArgs(argv) {
  const options = { only: null, ids: null, schemes: SCHEMES, includeCopilot: false, allowDotEnv: true, out: path.join(REPO, "docs-site/public/media") };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--only" && argv[i + 1]) options.only = argv[++i];
    else if (argv[i] === "--ids" && argv[i + 1]) options.ids = new Set(argv[++i].split(",").filter(Boolean));
    else if (argv[i] === "--scheme" && argv[i + 1]) {
      const s = argv[++i];
      if (!SCHEMES.includes(s)) throw new Error("--scheme takes light or dark");
      options.schemes = [s];
    }
    else if (argv[i] === "--include-copilot") options.includeCopilot = true;
    else if (argv[i] === "--no-dotenv") options.allowDotEnv = false;
    else if (argv[i] === "--out" && argv[i + 1]) options.out = path.resolve(argv[++i]);
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  if (options.only && !["shots", "clips"].includes(options.only)) throw new Error("--only takes shots or clips");
  return options;
}

function validateRequestedIds(options) {
  if (!options.ids) return;
  const known = new Set([
    ...(options.only !== "clips" ? SHOTS.map((s) => s.id) : []),
    ...(options.only !== "shots" ? CLIPS.map((c) => c.id) : []),
  ]);
  const unknown = [...options.ids].filter((id) => !known.has(id));
  if (unknown.length > 0) {
    throw new Error(`unknown --ids value(s): ${unknown.join(", ")} (known: ${[...known].join(", ")})`);
  }
}

function selectClips(options) {
  if (options.only === "shots") return [];
  if (options.ids) {
    return CLIPS.filter((c) => options.ids.has(c.id));
  }
  const hasCreds = options.includeCopilot || hasCopilotCredentials({ repoRoot: REPO, allowDotEnv: options.allowDotEnv });
  return CLIPS.filter((c) => {
    if (!c.requiresModel || hasCreds) return true;
    console.log(`skip ${c.id} clip (set GEMINI_API_KEY or EO_COPILOT_BASE_URL to record with a real model)`);
    return false;
  });
}

async function captureShots(session, options, work, written, pdfPath) {
  const shotDir = ensureDir(path.join(options.out, "shots"));
  for (const shot of SHOTS.filter((s) => !options.ids || options.ids.has(s.id))) {
    for (const scheme of options.schemes) {
      const raw = path.join(work, `${shot.id}-${scheme}.raw.png`);
      await takeShot(session, shot, scheme, raw, { pdfPath });
      const cut = { crop: shot.crop, scale: SCALE };
      written.push(...encodeShot(raw, path.join(shotDir, `${shot.id}-${scheme}`), cut));
      written.push(encodeShotSmall(raw, path.join(shotDir, `${shot.id}-${scheme}-800.webp`), cut));
      if (shot.id === "sheet" && scheme === "light" && path.resolve(options.out) === path.join(REPO, "docs-site/public/media")) {
        written.push(encodeOg(raw, path.join(REPO, "docs-site/public/og.png"), {}));
      }
      fs.rmSync(raw);
      console.log(`shot ${shot.id} ${scheme}`);
    }
  }
}

async function captureClips(session, clips, options, work, written, context) {
  const clipDir = ensureDir(path.join(options.out, "clips"));
  let modelTurns = 0;
  for (const clip of clips) {
    for (const scheme of options.schemes) {
      if (clip.requiresModel && modelTurns > 0) {
        await new Promise((r) => setTimeout(r, 12_000));
      }
      const { source, start, length } = await recordClip(session, clip, scheme, work, context);
      if (clip.requiresModel) modelTurns += 1;
      // The dark file carries the suffix; the light one keeps the plain name.
      const name = scheme === "dark" ? `${clip.id}-dark` : clip.id;
      const crop = detectRecordingCrop(source, start + Math.min(length * 0.5, 1));
      written.push(...encodeClip(source, path.join(clipDir, name), { start, length, crop }));
      if (clip.gifName && scheme === "light") {
        const maxSec = clip.gifMaxSeconds || GIF_MAX_SECONDS;
        const gifLength = Math.min(length, maxSec);
        const gifStart = clip.gifAlign === "end" && length > maxSec ? start + (length - maxSec) : start;
        written.push(encodeGif(source, path.join(clipDir, clip.gifName), { start: gifStart, length: gifLength, crop }));
      }
      fs.rmSync(source);
      console.log(`clip ${name} ${length.toFixed(1)} s`);
    }
  }
}

const options = parseArgs(process.argv.slice(2));
validateRequestedIds(options);
const selectedClips = selectClips(options);
const copilot = selectedClips.some((c) => c.requiresModel) ? await startCopilotModelSession({ repoRoot: REPO, allowDotEnv: options.allowDotEnv }) : null;
const work = fs.mkdtempSync(path.join(os.tmpdir(), "eo-site-media-"));
let session = null;
const written = [];
try {
  session = await startSession();
  const needPdf = options.only !== "clips" || selectedClips.some((c) => c.needsPdf);
  const pdfPath = needPdf ? await exportSamplePdf(session, work) : null;
  if (options.only !== "clips") await captureShots(session, options, work, written, pdfPath);
  if (selectedClips.length > 0) await captureClips(session, selectedClips, options, work, written, { copilot, pdfPath });
} finally {
  await session?.stop?.();
  await copilot?.stop?.();
  fs.rmSync(work, { recursive: true, force: true });
}

let total = 0;
for (const file of written.sort((a, b) => a.localeCompare(b))) {
  const size = sizeOf(file);
  total += size;
  const length = /\.(mp4|webm|gif)$/.test(file) ? `  ${durationOf(file).toFixed(1)} s` : "";
  console.log(`${path.relative(REPO, file)}  ${kb(size)}${length}`);
}
console.log(`${written.length} files, ${kb(total)} in total`);
