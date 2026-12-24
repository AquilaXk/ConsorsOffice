// PD-832: Contract tests for the repository assets/ tree. Per-file font integrity (SHA-256, byte
// size, OFL text, unlisted files) stays in scripts/verify-fonts.mjs and is invoked here. This
// suite pins the directory boundary, format signatures, FONTS.md table and totals, references
// from production code, scripts and docs, and the absence of orphan or empty files.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { resolveGitExecutable } from "./verify-rhwp-upstream.mjs";
import { checkFonts } from "./verify-fonts.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GIT = resolveGitExecutable();
const ASSETS_DIR = path.join(REPO, "assets");
const compareCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const SAFE_NAME_RE = /^[A-Za-z0-9_.-]+$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const WOFF2_HEADER_BYTES = 48;

const ASSET_FILES = [
  "assets/brand/consorsoffice-icon-source.png",
  "assets/fonts/D2Coding-Bold.woff2",
  "assets/fonts/D2Coding-Regular.woff2",
  "assets/fonts/FONTS.md",
  "assets/fonts/GowunBatang-Bold.woff2",
  "assets/fonts/GowunBatang-Regular.woff2",
  "assets/fonts/GowunDodum-Regular.woff2",
  "assets/fonts/NanumGothic-Bold.woff2",
  "assets/fonts/NanumGothic-ExtraBold.woff2",
  "assets/fonts/NanumGothic-Regular.woff2",
  "assets/fonts/NanumGothicCoding-Bold.woff2",
  "assets/fonts/NanumGothicCoding-Regular.woff2",
  "assets/fonts/NanumMyeongjo-Bold.woff2",
  "assets/fonts/NanumMyeongjo-ExtraBold.woff2",
  "assets/fonts/NanumMyeongjo-Regular.woff2",
  "assets/fonts/NotoSansKR-Bold.woff2",
  "assets/fonts/NotoSansKR-ExtraLight.woff2",
  "assets/fonts/NotoSansKR-Regular.woff2",
  "assets/fonts/NotoSerifKR-Bold.woff2",
  "assets/fonts/NotoSerifKR-Regular.woff2",
  "assets/fonts/PretendardVariable.woff2",
  "assets/fonts/SpoqaHanSans-Regular.woff2",
  "assets/fonts/fonts.json",
  "assets/fonts/licenses/D2Coding-OFL.txt",
  "assets/fonts/licenses/GowunBatang-OFL.txt",
  "assets/fonts/licenses/GowunDodum-OFL.txt",
  "assets/fonts/licenses/NanumGothic-OFL.txt",
  "assets/fonts/licenses/NanumGothicCoding-OFL.txt",
  "assets/fonts/licenses/NanumMyeongjo-OFL.txt",
  "assets/fonts/licenses/NotoSansKR-OFL.txt",
  "assets/fonts/licenses/NotoSerifKR-OFL.txt",
  "assets/fonts/licenses/Pretendard-OFL.txt",
  "assets/fonts/licenses/SpoqaHanSans-OFL.txt",
].sort(compareCodeUnits);

// Synthetic bundle-relative paths inside hwp_bundle.rs unit tests, not repository asset paths.
const NON_ROOT_ASSET_PROBES = new Set([
  "assets/index-Dxr1V8VE.js",
  "assets/index.js",
  "assets/rhwp_bg-C2vGNh5n.wasm",
]);

const CONSUMER_EXTENSIONS = /\.(?:mjs|js|ts|tsx|rs|json|toml|ya?ml|md|sh|ps1)$/;
const CONSUMER_SKIP_PREFIXES = [
  "docs-site/",
  "fixtures/",
  "scripts/test-",
  "scripts/test-support/",
  "scripts/webkit-dom/",
  "third_party/",
  "vendor/",
];
const CONSUMER_SKIP_FILES = new Set(["THIRD_PARTY_NOTICES.md"]);
const ASSET_REF_RE = /(?<![\w/.-])((?:\.\.\/)*assets\/[A-Za-z0-9_./-]+)/g;

function git(args) {
  const result = spawnSync(GIT, args, { cwd: REPO, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0) assert.fail(`git ${args.join(" ")} failed (${result.status}): ${result.stderr}`);
  return result;
}

function posixRel(full) {
  return path.relative(REPO, full).split(path.sep).join("/");
}

function walkFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
}

function readJson(rel) {
  return JSON.parse(fs.readFileSync(path.join(REPO, rel), "utf8"));
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isConsumerFile(rel) {
  if (CONSUMER_SKIP_FILES.has(rel)) return false;
  if (CONSUMER_SKIP_PREFIXES.some((prefix) => rel.startsWith(prefix))) return false;
  if (rel.includes("/tests/") || rel.endsWith("_tests.rs")) return false;
  return CONSUMER_EXTENSIONS.test(rel);
}

function consumerSources() {
  const files = git(["ls-files"]).stdout.split("\n").filter(Boolean).filter(isConsumerFile).sort(compareCodeUnits);
  return files.map((rel) => [rel, fs.readFileSync(path.join(REPO, rel), "utf8")]);
}

function manifestProblems(manifest) {
  if (!isPlainObject(manifest)) return ["assets/fonts/fonts.json: top-level JSON value must be an object"];
  const errors = [];
  if (manifest.schemaVersion !== 1) errors.push("assets/fonts/fonts.json: schemaVersion must be 1");
  if (typeof manifest.origin !== "string" || manifest.origin.trim() === "") {
    errors.push("assets/fonts/fonts.json: origin must be a non-empty string");
  }
  if (!Array.isArray(manifest.fonts) || manifest.fonts.length === 0) {
    errors.push("assets/fonts/fonts.json: fonts must be a non-empty array");
    return errors;
  }
  const files = new Set();
  const familyStyles = new Set();
  for (const font of manifest.fonts) {
    const name = font?.file;
    if (!isPlainObject(font)) {
      errors.push("assets/fonts/fonts.json: every font entry must be an object");
      continue;
    }
    if (typeof name !== "string" || !SAFE_NAME_RE.test(name) || !name.endsWith(".woff2")) {
      errors.push(`assets/fonts/fonts.json: invalid font file name '${name}'`);
    } else if (files.has(name)) {
      errors.push(`assets/fonts/fonts.json: duplicate font file '${name}'`);
    } else {
      files.add(name);
    }
    for (const key of ["family", "style", "copyright", "sourceName"]) {
      if (typeof font[key] !== "string" || font[key].trim() === "") {
        errors.push(`${name}: ${key} must be a non-empty string`);
      }
    }
    const familyStyle = `${font.family}\u0000${font.style}`;
    if (familyStyles.has(familyStyle)) errors.push(`${name}: duplicate family/style '${font.family}' '${font.style}'`);
    familyStyles.add(familyStyle);
    if (font.license !== "OFL-1.1") errors.push(`${name}: license must be OFL-1.1`);
    const licenseRel = String(font.licenseFile ?? "");
    if (
      !licenseRel.startsWith("licenses/")
      || path.posix.basename(licenseRel) !== licenseRel.slice("licenses/".length)
      || !SAFE_NAME_RE.test(licenseRel.slice("licenses/".length))
      || !licenseRel.endsWith(".txt")
    ) {
      errors.push(`${name}: licenseFile must be a safe file under licenses/`);
    }
    if (!Number.isInteger(font.bytes) || font.bytes <= 0) errors.push(`${name}: bytes must be a positive integer`);
    if (!SHA256_RE.test(String(font.sha256))) errors.push(`${name}: sha256 must be lowercase hex`);
    if (typeof font.source !== "string" || !font.source.startsWith("https://")) {
      errors.push(`${name}: source must be an https URL`);
    }
    if (font.upstream !== undefined) {
      if (!isPlainObject(font.upstream)) {
        errors.push(`${name}: upstream must be an object when present`);
      } else {
        if (typeof font.upstream.url !== "string" || !font.upstream.url.startsWith("https://")) {
          errors.push(`${name}: upstream.url must be an https URL`);
        }
        if (!SHA256_RE.test(String(font.upstream.sha256))) errors.push(`${name}: upstream.sha256 must be lowercase hex`);
        if (!new Set(["none", "woff2-compression"]).has(font.upstream.conversion)) {
          errors.push(`${name}: upstream.conversion must be none or woff2-compression`);
        }
        if (font.upstream.archiveSha256 !== undefined && !SHA256_RE.test(String(font.upstream.archiveSha256))) {
          errors.push(`${name}: upstream.archiveSha256 must be lowercase hex`);
        }
      }
    }
  }
  return errors;
}

function fontsDocProblems(manifest, docText) {
  const errors = [];
  const lines = docText.split(/\r?\n/);
  const headerIndex = lines.findIndex((line) => line.startsWith("| File |"));
  if (headerIndex < 0) return ["assets/fonts/FONTS.md: font table header is missing"];
  const headerCells = lines[headerIndex].trim().slice(1, -1).split("|").map((cell) => cell.trim());
  if (headerCells.length !== 6) errors.push(`assets/fonts/FONTS.md:${headerIndex + 1}: font table must have 6 columns`);

  const rows = [];
  for (let index = headerIndex + 2; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line.startsWith("|")) break;
    const cells = line.trim().slice(1, -1).split("|").map((cell) => cell.trim());
    if (cells.length !== 6) {
      errors.push(`assets/fonts/FONTS.md:${index + 1}: font row must have 6 cells`);
      continue;
    }
    rows.push({ line: index + 1, cells });
  }

  const fonts = manifest.fonts;
  if (rows.length !== fonts.length) {
    errors.push(`assets/fonts/FONTS.md: table has ${rows.length} rows, fonts.json lists ${fonts.length} fonts`);
  }
  for (let index = 0; index < Math.min(rows.length, fonts.length); index += 1) {
    const { line, cells } = rows[index];
    const font = fonts[index];
    if (cells[0] !== font.file) errors.push(`assets/fonts/FONTS.md:${line}: expected ${font.file}, found ${cells[0]}`);
    if (cells[1] !== font.family) errors.push(`assets/fonts/FONTS.md:${line}: family differs for ${font.file}`);
    if (cells[2] !== font.style) errors.push(`assets/fonts/FONTS.md:${line}: style differs for ${font.file}`);
    if (!cells[3].includes("SIL OFL 1.1") || !cells[3].includes(`\`${font.licenseFile}\``)) {
      errors.push(`assets/fonts/FONTS.md:${line}: license cell must name ${font.licenseFile}`);
    }
    const expectedMiB = (font.bytes / (1024 * 1024)).toFixed(2);
    if (cells[4] !== expectedMiB) {
      errors.push(`assets/fonts/FONTS.md:${line}: ${font.file} size is ${cells[4]}, expected ${expectedMiB}`);
    }
    if (cells[5] === "") errors.push(`assets/fonts/FONTS.md:${line}: source cell is empty for ${font.file}`);
  }

  const totalBytes = fonts.reduce((sum, font) => sum + font.bytes, 0);
  const totalLine = lines.find((line) => line.startsWith("Total:"));
  const expectedTotal = `Total: ${fonts.length} files, ${(totalBytes / (1024 * 1024)).toFixed(2)} MiB (${totalBytes} bytes).`;
  if (totalLine !== expectedTotal) {
    errors.push(`assets/fonts/FONTS.md: total line must be '${expectedTotal}'`);
  }
  return errors;
}

function missingAssetReferences(sources, exists) {
  const missing = [];
  for (const [file, text] of sources) {
    for (const match of text.matchAll(ASSET_REF_RE)) {
      const raw = match[1];
      if (NON_ROOT_ASSET_PROBES.has(raw)) continue;
      const rel = raw.replace(/^(?:\.\.\/)+/, "").replace(/\/+$/, "");
      if (!exists(rel)) missing.push(`${file}: ${raw}`);
    }
  }
  return missing;
}

function orphanAssets(assetFiles, manifestReferences, sources) {
  return assetFiles.filter((rel) => {
    if (manifestReferences.has(rel)) return false;
    return !sources.some(([, text]) => text.includes(rel));
  });
}

test("assets/ inventory matches tracked files, disk files, and contains no empty or special file", () => {
  const tracked = git(["ls-files", "assets"]).stdout.split("\n").filter(Boolean).sort(compareCodeUnits);
  assert.deepEqual(tracked, ASSET_FILES, "assets/ inventory differs from the contract registry");

  const disk = walkFiles(ASSETS_DIR).map(posixRel).sort(compareCodeUnits);
  assert.deepEqual(disk, tracked, "assets/ disk files must match the tracked file list");

  const empty = [];
  const nonRegular = [];
  for (const rel of tracked) {
    const full = path.join(REPO, rel);
    const stat = fs.lstatSync(full);
    if (!stat.isFile()) nonRegular.push(rel);
    if (stat.size === 0) empty.push(rel);
  }
  assert.deepEqual(nonRegular, [], "asset paths must be regular files, not symlinks or directories");
  assert.deepEqual(empty, [], "asset files must not be empty");
});

test("every binary asset keeps a valid PNG or WOFF2 header and declared size", () => {
  for (const rel of ASSET_FILES.filter((file) => file.endsWith(".png"))) {
    const data = fs.readFileSync(path.join(REPO, rel));
    assert.ok(data.length >= 24, `${rel} must hold a PNG header`);
    assert.ok(data.subarray(0, 8).equals(PNG_SIGNATURE), `${rel} must keep its PNG signature`);
    assert.equal(data.readUInt32BE(8), 13, `${rel} must start with an IHDR chunk`);
    assert.equal(data.toString("ascii", 12, 16), "IHDR", `${rel} must start with an IHDR chunk`);
    assert.ok(data.readUInt32BE(16) > 0 && data.readUInt32BE(20) > 0, `${rel} PNG dimensions must be positive`);
    assert.equal(data.toString("ascii", data.length - 8, data.length - 4), "IEND", `${rel} must end with an IEND chunk`);
  }
  for (const rel of ASSET_FILES.filter((file) => file.endsWith(".woff2"))) {
    const data = fs.readFileSync(path.join(REPO, rel));
    assert.ok(data.length >= WOFF2_HEADER_BYTES, `${rel} must hold a WOFF2 header`);
    assert.equal(data.toString("ascii", 0, 4), "wOF2", `${rel} must keep its WOFF2 signature`);
    assert.equal(data.readUInt32BE(8), data.length, `${rel} WOFF2 header length must match the file size`);
    assert.ok(data.readUInt16BE(12) > 0, `${rel} WOFF2 must declare at least one table`);
    assert.ok(data.readUInt32BE(16) >= 12, `${rel} WOFF2 totalSfntSize must cover the sfnt header`);
  }
});

test("fonts.json schema, existing font guard, FONTS.md table and totals agree", () => {
  const manifest = readJson("assets/fonts/fonts.json");
  assert.deepEqual(manifestProblems(manifest), [], "fonts.json schema must be valid");

  const guardErrors = checkFonts(REPO);
  assert.deepEqual(guardErrors, [], "scripts/verify-fonts.mjs must accept the bundled fonts");

  const docText = fs.readFileSync(path.join(REPO, "assets/fonts/FONTS.md"), "utf8");
  assert.deepEqual(fontsDocProblems(manifest, docText), [], "FONTS.md table and totals must match fonts.json");

  const listedLicenses = new Set(manifest.fonts.map((font) => `assets/fonts/${font.licenseFile}`));
  const diskLicenses = new Set(
    ASSET_FILES.filter((file) => file.startsWith("assets/fonts/licenses/")),
  );
  assert.deepEqual([...listedLicenses].sort(compareCodeUnits), [...diskLicenses].sort(compareCodeUnits));
});

test("every literal assets/ path in production code, scripts and docs exists", () => {
  const sources = consumerSources();
  assert.ok(sources.length > 0, "consumer sources are discovered");
  const missing = missingAssetReferences(sources, (rel) => fs.existsSync(path.join(REPO, rel)));
  assert.deepEqual(missing, [], "asset paths referenced by production code, scripts or docs must exist");
});

test("every tracked asset belongs to the manifest or a production reference (no orphans)", () => {
  const manifest = readJson("assets/fonts/fonts.json");
  const manifestReferences = new Set();
  for (const font of manifest.fonts) {
    manifestReferences.add(`assets/fonts/${font.file}`);
    manifestReferences.add(`assets/fonts/${font.licenseFile}`);
  }
  const orphans = orphanAssets(ASSET_FILES, manifestReferences, consumerSources());
  assert.deepEqual(orphans, [], "asset files must be listed in fonts.json or referenced by consumers");
});

test("reference and orphan helpers reject missing or unreferenced assets", () => {
  const probes = [
    ["docs/example.md", "see `assets/fonts/Missing-Regular.woff2` and `assets/brand/missing.png`"],
    ["scripts/example.mjs", 'const p = "../../assets/fonts/licenses/Missing-OFL.txt";'],
  ];
  assert.deepEqual(missingAssetReferences(probes, () => false), [
    "docs/example.md: assets/fonts/Missing-Regular.woff2",
    "docs/example.md: assets/brand/missing.png",
    "scripts/example.mjs: ../../assets/fonts/licenses/Missing-OFL.txt",
  ]);
  assert.deepEqual(
    missingAssetReferences([["crates/example/src/lib.rs", 'let p = "assets/index.js";']], () => false),
    [],
    "bundle-relative unit-test probes are not root asset references",
  );
  assert.deepEqual(
    orphanAssets(["assets/fonts/A.woff2", "assets/brand/B.png"], new Set(["assets/fonts/A.woff2"]), [
      ["scripts/x.mjs", 'const icon = "assets/brand/B.png";'],
    ]),
    [],
  );
  assert.deepEqual(
    orphanAssets(["assets/fonts/A.woff2", "assets/brand/C.png"], new Set(["assets/fonts/A.woff2"]), [
      ["scripts/x.mjs", 'const icon = "assets/brand/B.png";'],
    ]),
    ["assets/brand/C.png"],
  );
  const manifest = {
    fonts: [{ file: "A.woff2", family: "A", style: "Regular", licenseFile: "licenses/A-OFL.txt", bytes: 1048576 }],
  };
  const goodDoc = [
    "| File | Family | Style | License | Size (MiB) | Source |",
    "|---|---|---|---|---|---|",
    "| A.woff2 | A | Regular | SIL OFL 1.1 (`licenses/A-OFL.txt`) | 1.00 | source |",
    "",
    "Total: 1 files, 1.00 MiB (1048576 bytes).",
  ].join("\n");
  assert.deepEqual(fontsDocProblems(manifest, goodDoc), []);
  const badDoc = goodDoc.replace("1.00 | source", "2.00 | source").replace("1 files, 1.00 MiB (1048576 bytes)", "2 files, 1.00 MiB (1048576 bytes)");
  const docProblems = fontsDocProblems(manifest, badDoc);
  assert.ok(docProblems.some((problem) => problem.includes("size is 2.00, expected 1.00")));
  assert.ok(docProblems.some((problem) => problem.includes("total line must be")));
});
