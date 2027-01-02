// Tier-2 headless engine oracle runner (PD-1216).
// Runs `soffice --headless` under an isolated user profile and fixed FONTCONFIG_FILE to produce:
//   - PDF + `pdfinfo` page count + `pdftotext -bbox-layout` word bboxes + `pdftoppm` 144 DPI PNG
//   - Per-format structural dump: Writer `xml:writer_layout_dump`, Impress `svg`, Calc `fods`
//   - Pure-Node PNG ink density check so missing CJK fonts (blank/tofu pages) fail closed.
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inflateSync } from "node:zlib";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const DEFAULT_MANIFEST_REL = "fixtures/engine-oracle/manifest.json";
export const DEFAULT_FONTS_CONF_REL = "fixtures/engine-oracle/fonts.conf";
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_PNG_BYTES = 32 * 1024 * 1024;
const MAX_PNG_PIXELS = 16_000_000;
const MIN_CJK_NON_WHITE_RATIO = 0.0005;
const COMMAND_TIMEOUT_MS = 90_000;

export function sha256File(filePath) {
  return createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

export function loadManifest(manifestPath = path.join(REPO, DEFAULT_MANIFEST_REL)) {
  const raw = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.documents)) {
    throw new Error(`Invalid oracle manifest at ${manifestPath}: missing documents array`);
  }
  return raw;
}

export function selectDocuments(documents, { sample = null, ids = null, format = null } = {}) {
  let filtered = [...documents];
  if (format) {
    filtered = filtered.filter((doc) => doc.format === format);
  }
  if (ids && ids.length > 0) {
    const idSet = new Set(ids);
    filtered = filtered.filter((doc) => idSet.has(doc.id));
  }
  if (sample !== null && sample !== undefined) {
    const count = Number(sample);
    if (!Number.isInteger(count) || count <= 0) {
      throw new Error(`--sample must be a positive integer (got ${sample})`);
    }
    const buckets = ["docx", "pptx", "xlsx"].map((fmt) =>
      filtered.filter((doc) => doc.format === fmt),
    );
    const picked = [];
    let round = 0;
    while (picked.length < count) {
      let added = false;
      for (const bucket of buckets) {
        if (round < bucket.length && picked.length < count) {
          picked.push(bucket[round]);
          added = true;
        }
      }
      if (!added) break;
      round += 1;
    }
    return picked;
  }
  return filtered;
}

function escapeXmlText(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

/** Discovers bundled truetype font directories near the resolved `soffice` binary and user home. */
export function detectSofficeBundledFontDirs(sofficeBin) {
  const dirs = [];
  const pushIfDir = (candidate) => {
    if (candidate && fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
      if (!dirs.includes(candidate)) dirs.push(candidate);
    }
  };
  if (sofficeBin) {
    try {
      const real = fs.realpathSync(sofficeBin);
      const binDir = path.dirname(real);
      pushIfDir(path.resolve(binDir, "../Resources/fonts/truetype"));
      pushIfDir(path.resolve(binDir, "../share/fonts/truetype"));
      pushIfDir(path.resolve(binDir, "../../share/fonts/truetype"));
    } catch {
      // Ignore unresolvable binary symlinks.
    }
  }
  const home = os.homedir();
  if (home) {
    pushIfDir(path.join(home, "Library/Fonts"));
    pushIfDir(path.join(home, ".local/share/fonts"));
  }
  return dirs;
}

export function renderEffectiveFontsConf(templateXml, { extraFontDirs = [], cacheDir }) {
  const dirTags = extraFontDirs
    .map((dir) => `  <dir>${escapeXmlText(dir)}</dir>`)
    .join("\n");
  const cacheTag = cacheDir ? `  <cachedir>${escapeXmlText(cacheDir)}</cachedir>` : "";
  return templateXml
    .replace("  <!-- @EXTRA_FONT_DIRS@ -->", dirTags)
    .replace("  <!-- @CACHE_DIR@ -->", cacheTag);
}

export function parseBboxWordCount(bboxHtml) {
  if (!bboxHtml) return { wordCount: 0, cjkWordCount: 0 };
  const wordMatches = [...bboxHtml.matchAll(/<word\b[^>]*>([\s\S]*?)<\/word>/g)];
  let cjkWordCount = 0;
  for (const match of wordMatches) {
    if (/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(match[1])) {
      cjkWordCount += 1;
    }
  }
  return { wordCount: wordMatches.length, cjkWordCount };
}

export function parsePdfPageCount(pdfInfoText) {
  const match = /^Pages:\s*(\d+)\s*$/m.exec(pdfInfoText || "");
  return match ? Number.parseInt(match[1], 10) : 0;
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Decodes an 8-bit PNG buffer (color types 0, 2, 3, 4, 6; non-interlaced) under strict byte/pixel
 * bounds and computes non-white ink pixel counts to catch silent blank/tofu CJK renders.
 */
export function inspectPngInkMetrics(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 33 || buffer.length > MAX_PNG_BYTES) {
    throw new Error(`PNG size out of bounds (${buffer?.length ?? 0} bytes)`);
  }
  if (!buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error("Invalid PNG signature");
  }
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette = null;
  const idatChunks = [];
  let offset = 8;
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString("ascii");
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buffer.length) throw new Error(`Truncated PNG chunk ${type}`);
    const chunk = buffer.subarray(dataStart, dataEnd);
    if (type === "IHDR") {
      if (length !== 13) throw new Error("Invalid IHDR chunk length");
      width = chunk.readUInt32BE(0);
      height = chunk.readUInt32BE(4);
      bitDepth = chunk[8];
      colorType = chunk[9];
      interlace = chunk[12];
    } else if (type === "PLTE") {
      palette = chunk;
    } else if (type === "IDAT") {
      idatChunks.push(chunk);
    } else if (type === "IEND") {
      break;
    }
    offset = dataEnd + 4;
  }
  if (width <= 0 || height <= 0 || width * height > MAX_PNG_PIXELS) {
    throw new Error(`PNG dimensions out of bounds (${width}x${height})`);
  }
  if (bitDepth !== 8 || interlace !== 0) {
    throw new Error(`Unsupported PNG bitDepth=${bitDepth} interlace=${interlace}`);
  }
  const bppByType = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
  const bpp = bppByType[colorType];
  if (!bpp) throw new Error(`Unsupported PNG colorType=${colorType}`);

  const inflated = inflateSync(Buffer.concat(idatChunks));
  const stride = width * bpp;
  if (inflated.length < (stride + 1) * height) {
    throw new Error("Truncated PNG scanline data");
  }

  let prevRow = new Uint8Array(stride);
  let nonWhitePixels = 0;
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    const filter = inflated[rowStart];
    const row = new Uint8Array(stride);
    for (let i = 0; i < stride; i += 1) {
      const raw = inflated[rowStart + 1 + i];
      const left = i >= bpp ? row[i - bpp] : 0;
      const up = prevRow[i];
      const upLeft = i >= bpp ? prevRow[i - bpp] : 0;
      let val;
      if (filter === 0) val = raw;
      else if (filter === 1) val = (raw + left) & 0xff;
      else if (filter === 2) val = (raw + up) & 0xff;
      else if (filter === 3) val = (raw + ((left + up) >> 1)) & 0xff;
      else if (filter === 4) val = (raw + paethPredictor(left, up, upLeft)) & 0xff;
      else throw new Error(`Unknown PNG scanline filter ${filter}`);
      row[i] = val;
    }
    for (let x = 0; x < width; x += 1) {
      const base = x * bpp;
      let r = 255;
      let g = 255;
      let b = 255;
      let a = 255;
      if (colorType === 0) {
        r = g = b = row[base];
      } else if (colorType === 2) {
        r = row[base];
        g = row[base + 1];
        b = row[base + 2];
      } else if (colorType === 3) {
        const idx = row[base] * 3;
        if (palette && idx + 2 < palette.length) {
          r = palette[idx];
          g = palette[idx + 1];
          b = palette[idx + 2];
        }
      } else if (colorType === 4) {
        r = g = b = row[base];
        a = row[base + 1];
      } else if (colorType === 6) {
        r = row[base];
        g = row[base + 1];
        b = row[base + 2];
        a = row[base + 3];
      }
      if (a > 16 && (r < 245 || g < 245 || b < 245)) {
        nonWhitePixels += 1;
      }
    }
    prevRow = row;
  }
  const totalPixels = width * height;
  return {
    width,
    height,
    totalPixels,
    nonWhitePixels,
    nonWhiteRatio: totalPixels > 0 ? nonWhitePixels / totalPixels : 0,
  };
}

export function dumpSpecForFormat(format) {
  if (format === "docx") {
    return { kind: "writer_layout_dump", convertTo: "xml:writer_layout_dump", ext: ".xml" };
  }
  if (format === "pptx") {
    return { kind: "svg", convertTo: "svg", ext: ".svg" };
  }
  if (format === "xlsx") {
    return { kind: "fods", convertTo: "fods", ext: ".fods" };
  }
  throw new Error(`Unsupported oracle format: ${format}`);
}

export function inspectDumpContent(kind, text) {
  if (!text || text.trim().length === 0) {
    return { ok: false, count: 0, detail: "empty dump" };
  }
  if (kind === "writer_layout_dump") {
    const frames = (text.match(/<(?:page|body|txt|tab|row|cell|fly)\b/g) || []).length;
    return { ok: frames > 0, count: frames, detail: `${frames} layout frame nodes` };
  }
  if (kind === "svg") {
    const slides = (text.match(/class="Slide"/g) || []).length;
    const hasSvg = /<svg\b/.test(text);
    return { ok: hasSvg && slides > 0, count: slides, detail: `${slides} SVG slide nodes` };
  }
  if (kind === "fods") {
    const tables = (text.match(/<table:table\b/g) || []).length;
    const formulas = (text.match(/table:formula="/g) || []).length;
    return {
      ok: tables > 0,
      count: formulas,
      detail: `${tables} tables, ${formulas} formula cells`,
    };
  }
  return { ok: false, count: 0, detail: `unknown dump kind ${kind}` };
}

/** Evaluates a single document's extracted oracle evidence against its manifest expectations. */
export function evaluateOracleDocument(doc, evidence) {
  const errors = [];
  const expectFailClosed = doc.expectOracleStatus === "fail-closed";
  if (expectFailClosed) {
    if (evidence.pdfOk) {
      errors.push(`${doc.id}: expected fail-closed rejection, but PDF conversion succeeded`);
    }
    return {
      id: doc.id,
      format: doc.format,
      passed: errors.length === 0,
      status: errors.length === 0 ? "expected-fail-closed" : "failed",
      errors,
      ...evidence,
    };
  }

  if (!evidence.pdfOk) errors.push(`${doc.id}: PDF conversion failed`);
  if (!evidence.pageCount || evidence.pageCount < 1) errors.push(`${doc.id}: PDF pageCount < 1`);
  if (!evidence.dumpOk) errors.push(`${doc.id}: ${doc.dumpKind} dump failed (${evidence.dumpDetail || "missing"})`);
  if (!evidence.pngMetrics) {
    errors.push(`${doc.id}: first-page PNG render missing`);
  } else if (doc.expectCjkPixels) {
    if (evidence.pngMetrics.nonWhitePixels === 0 || evidence.pngMetrics.nonWhiteRatio < MIN_CJK_NON_WHITE_RATIO) {
      errors.push(
        `${doc.id}: CJK first-page pixel check failed (nonWhitePixels=${evidence.pngMetrics.nonWhitePixels}, ratio=${evidence.pngMetrics.nonWhiteRatio.toFixed(6)})`,
      );
    }
    if ((evidence.cjkWordCount ?? 0) < 1) {
      errors.push(`${doc.id}: CJK bbox extraction found 0 CJK words`);
    }
  }

  return {
    id: doc.id,
    format: doc.format,
    passed: errors.length === 0,
    status: errors.length === 0 ? "ok" : "failed",
    errors,
    ...evidence,
  };
}

export function buildSummaryReport(results, metadata = {}) {
  const passed = results.filter((r) => r.passed).length;
  const failed = results.length - passed;
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    ...metadata,
    totals: {
      documents: results.length,
      passed,
      failed,
      cjkChecked: results.filter((r) => r.expectCjkPixels).length,
    },
    results,
  };
}

function resolveExecutable(name) {
  const finder = process.platform === "win32" ? "where" : "which";
  const res = spawnSync(finder, [name], { encoding: "utf8" });
  if (res.status !== 0) return null;
  const first = (res.stdout || "").split(/\r?\n/).find((line) => line.trim().length > 0);
  return first ? first.trim() : null;
}

function runCommandChecked(cmd, args, env) {
  return spawnSync(cmd, args, {
    env,
    encoding: "utf8",
    timeout: COMMAND_TIMEOUT_MS,
    maxBuffer: 64 * 1024 * 1024,
  });
}

function runDocumentOracle(doc, { repoRoot, outDir, sofficeBin, tools, env }) {
  const inputPath = path.join(repoRoot, doc.path);
  if (!fs.existsSync(inputPath)) {
    throw new Error(`Corpus document missing on disk: ${doc.path}`);
  }
  const actualSha = sha256File(inputPath);
  if (doc.sha256 && actualSha !== doc.sha256) {
    throw new Error(`SHA-256 mismatch for ${doc.id}: expected ${doc.sha256}, got ${actualSha}`);
  }

  const docOutDir = path.join(outDir, doc.id);
  const profileDir = path.join(docOutDir, "profile");
  fs.mkdirSync(profileDir, { recursive: true });
  const profileUrl = pathToFileURL(profileDir).href;
  const stem = path.basename(inputPath, path.extname(inputPath));

  const pdfRun = runCommandChecked(
    sofficeBin,
    [
      "--headless",
      "--nologo",
      "--nodefault",
      "--norestore",
      "--nolockcheck",
      `-env:UserInstallation=${profileUrl}`,
      "--convert-to",
      "pdf",
      "--outdir",
      docOutDir,
      inputPath,
    ],
    env,
  );
  const pdfPath = path.join(docOutDir, `${stem}.pdf`);
  const pdfOk = pdfRun.status === 0 && fs.existsSync(pdfPath) && fs.statSync(pdfPath).size > 0;

  let pageCount = 0;
  let wordCount = 0;
  let cjkWordCount = 0;
  let pngMetrics = null;
  if (pdfOk) {
    const infoRun = runCommandChecked(tools.pdfinfo, [pdfPath], env);
    pageCount = parsePdfPageCount(infoRun.stdout);

    const bboxPath = path.join(docOutDir, `${doc.id}.bbox.html`);
    const bboxRun = runCommandChecked(tools.pdftotext, ["-bbox-layout", pdfPath, bboxPath], env);
    if (bboxRun.status === 0 && fs.existsSync(bboxPath)) {
      const counts = parseBboxWordCount(fs.readFileSync(bboxPath, "utf8"));
      wordCount = counts.wordCount;
      cjkWordCount = counts.cjkWordCount;
    }

    const pngPrefix = path.join(docOutDir, `${doc.id}-p1`);
    const ppmRun = runCommandChecked(
      tools.pdftoppm,
      ["-png", "-r", "144", "-f", "1", "-l", "1", pdfPath, pngPrefix],
      env,
    );
    if (ppmRun.status === 0) {
      const pngFile = fs
        .readdirSync(docOutDir)
        .filter((name) => name.startsWith(`${doc.id}-p1`) && name.endsWith(".png"))
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))[0];
      if (pngFile) {
        pngMetrics = inspectPngInkMetrics(fs.readFileSync(path.join(docOutDir, pngFile)));
      }
    }
  }

  const spec = dumpSpecForFormat(doc.format);
  const dumpRun = runCommandChecked(
    sofficeBin,
    [
      "--headless",
      "--nologo",
      "--nodefault",
      "--norestore",
      "--nolockcheck",
      `-env:UserInstallation=${profileUrl}`,
      "--convert-to",
      spec.convertTo,
      "--outdir",
      docOutDir,
      inputPath,
    ],
    env,
  );
  const dumpPath = path.join(docOutDir, `${stem}${spec.ext}`);
  let dumpInspection = { ok: false, count: 0, detail: `exit=${dumpRun.status}` };
  if (dumpRun.status === 0 && fs.existsSync(dumpPath)) {
    dumpInspection = inspectDumpContent(spec.kind, fs.readFileSync(dumpPath, "utf8"));
  }

  fs.rmSync(profileDir, { recursive: true, force: true });

  return evaluateOracleDocument(doc, {
    expectCjkPixels: Boolean(doc.expectCjkPixels),
    pdfOk,
    pageCount,
    wordCount,
    cjkWordCount,
    pngMetrics,
    dumpKind: spec.kind,
    dumpOk: dumpInspection.ok,
    dumpNodeCount: dumpInspection.count,
    dumpDetail: dumpInspection.detail,
  });
}

export function parseCliArgs(argv) {
  const opts = {
    manifest: path.join(REPO, DEFAULT_MANIFEST_REL),
    fontsConf: path.join(REPO, DEFAULT_FONTS_CONF_REL),
    outDir: null,
    sample: null,
    ids: null,
    format: null,
    keepOutput: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--manifest") opts.manifest = path.resolve(argv[++i]);
    else if (arg === "--fonts-conf") opts.fontsConf = path.resolve(argv[++i]);
    else if (arg === "--out") {
      opts.outDir = path.resolve(argv[++i]);
      opts.keepOutput = true;
    } else if (arg === "--sample") opts.sample = Number.parseInt(argv[++i], 10);
    else if (arg === "--ids") opts.ids = argv[++i].split(",").map((s) => s.trim()).filter(Boolean);
    else if (arg === "--format") opts.format = argv[++i];
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

export function runOracleCli(argv = process.argv.slice(2)) {
  const opts = parseCliArgs(argv);
  const sofficeBin = process.env.ORACLE_SOFFICE_BIN || resolveExecutable("soffice");
  const tools = {
    pdfinfo: resolveExecutable("pdfinfo"),
    pdftotext: resolveExecutable("pdftotext"),
    pdftoppm: resolveExecutable("pdftoppm"),
  };
  if (!sofficeBin) throw new Error("Required headless office converter binary 'soffice' not found in PATH");
  for (const [name, resolved] of Object.entries(tools)) {
    if (!resolved) throw new Error(`Required PDF oracle utility '${name}' not found in PATH`);
  }

  const manifest = loadManifest(opts.manifest);
  const selected = selectDocuments(manifest.documents, {
    sample: opts.sample,
    ids: opts.ids,
    format: opts.format,
  });
  if (selected.length === 0) {
    throw new Error("No corpus documents matched the requested filter");
  }

  const workDir = opts.outDir || fs.mkdtempSync(path.join(os.tmpdir(), "eo-tier2-oracle-"));
  fs.mkdirSync(workDir, { recursive: true });
  const cacheDir = path.join(workDir, "fc-cache");
  fs.mkdirSync(cacheDir, { recursive: true });
  const effectiveFontsPath = path.join(workDir, "effective-fonts.conf");
  const templateXml = fs.readFileSync(opts.fontsConf, "utf8");
  const extraFontDirs = detectSofficeBundledFontDirs(sofficeBin);
  fs.writeFileSync(
    effectiveFontsPath,
    renderEffectiveFontsConf(templateXml, { extraFontDirs, cacheDir }),
    "utf8",
  );

  const env = {
    ...process.env,
    FONTCONFIG_FILE: effectiveFontsPath,
    SAL_USE_VCLPLUGIN: "svp",
    HOME: workDir,
  };

  try {
    const results = selected.map((doc) =>
      runDocumentOracle(doc, { repoRoot: REPO, outDir: workDir, sofficeBin, tools, env }),
    );
    const summary = buildSummaryReport(results, {
      platform: process.platform,
      arch: process.arch,
      fontDirsInjected: extraFontDirs.length,
    });
    const summaryPath = path.join(workDir, "oracle-summary.json");
    fs.writeFileSync(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, "utf8");

    console.log(
      `Tier-2 oracle finished: ${summary.totals.passed}/${summary.totals.documents} passed (cjkChecked=${summary.totals.cjkChecked}, failed=${summary.totals.failed})`,
    );
    for (const r of results) {
      const ink = r.pngMetrics
        ? `${r.pngMetrics.width}x${r.pngMetrics.height} ink=${r.pngMetrics.nonWhitePixels} (${(r.pngMetrics.nonWhiteRatio * 100).toFixed(2)}%)`
        : "no-png";
      console.log(
        `  - ${r.id} [${r.format}] ${r.status}: pages=${r.pageCount} words=${r.wordCount} cjkWords=${r.cjkWordCount} dump=${r.dumpKind}(${r.dumpDetail}) ${ink}`,
      );
      if (r.errors.length > 0) {
        for (const err of r.errors) console.error(`      ERROR: ${err}`);
      }
    }
    if (opts.keepOutput) {
      console.log(`Oracle summary written to ${summaryPath}`);
    }
    if (summary.totals.failed > 0) {
      process.exitCode = 1;
    }
    return summary;
  } finally {
    if (!opts.keepOutput) {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runOracleCli();
}
