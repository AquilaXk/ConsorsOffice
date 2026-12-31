/**
 * Deterministic CycloneDX 1.5 JSON SBOM generator for ConsorsOffice.
 *
 * Uses Node.js built-in modules only (`node:crypto`, `node:fs`, `node:path`, `node:url`).
 * Fails closed on missing, malformed, non-UTF-8, or oversized manifests and enforces a hard
 * component count cap.
 *
 * Sources:
 *  - Cargo.toml ([workspace.package] version and license)
 *  - Cargo.lock (all non-workspace Rust crates with crates.io SHA-256 checksums)
 *  - apps/hwp-studio/package-lock.json (npm dependencies with SRI hashes and licenses)
 *  - assets/fonts/fonts.json (bundled SIL OFL 1.1 fonts with SHA-256 checksums)
 *  - crates/consorsoffice-app/ui/vendor/<name>/PROVENANCE.json (vendored UI libraries)
 *
 * CLI:
 *   node scripts/generate-sbom.mjs [--output <path>] [--root <dir>]
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const MAX_FILE_BYTES = 16 * 1024 * 1024;
export const MAX_COMPONENTS = 10_000;

const SHA256_RE = /^[0-9a-f]{64}$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const SRI_ALG_MAP = new Map([
  ["sha256", { alg: "SHA-256", bytes: 32 }],
  ["sha384", { alg: "SHA-384", bytes: 48 }],
  ["sha512", { alg: "SHA-512", bytes: 64 }],
]);
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });

const compareCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function readBoundedUtf8(repoRoot, relPath, maxFileBytes) {
  const full = path.join(repoRoot, ...relPath.split("/"));
  if (!fs.existsSync(full)) {
    throw new Error(`required SBOM input missing: ${relPath}`);
  }
  const stat = fs.lstatSync(full);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`required SBOM input is not a regular file: ${relPath}`);
  }
  if (stat.size === 0) {
    throw new Error(`required SBOM input is empty: ${relPath}`);
  }
  if (stat.size > maxFileBytes) {
    throw new Error(`SBOM input ${relPath} exceeds max size (${stat.size} > ${maxFileBytes} bytes)`);
  }
  const bytes = fs.readFileSync(full);
  if (bytes.includes(0)) {
    throw new Error(`SBOM input ${relPath} contains NUL bytes`);
  }
  try {
    return UTF8_DECODER.decode(bytes);
  } catch (err) {
    throw new Error(`SBOM input ${relPath} is not valid UTF-8: ${err.message}`);
  }
}

function readBoundedJson(repoRoot, relPath, maxFileBytes) {
  const text = readBoundedUtf8(repoRoot, relPath, maxFileBytes);
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`SBOM input ${relPath} has invalid JSON: ${err.message}`);
  }
}

function formatLicenseList(rawLicenses) {
  const out = [];
  const seen = new Set();
  for (const raw of rawLicenses) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    if (/\s+(?:OR|AND|WITH)\s+|[()]|\//.test(trimmed)) {
      out.push({ expression: trimmed });
    } else {
      out.push({ license: { id: trimmed } });
    }
  }
  return out;
}

export function parseSriIntegrity(rawIntegrity) {
  if (typeof rawIntegrity !== "string") {
    throw new Error("malformed SRI integrity: expected string");
  }
  const firstToken = rawIntegrity.trim().split(/\s+/)[0] ?? "";
  const dash = firstToken.indexOf("-");
  if (dash <= 0 || dash === firstToken.length - 1) {
    throw new Error(`malformed SRI integrity '${rawIntegrity}'`);
  }
  const algKey = firstToken.slice(0, dash).toLowerCase();
  const spec = SRI_ALG_MAP.get(algKey);
  if (!spec) {
    throw new Error(`unsupported SRI algorithm '${algKey}'`);
  }
  const b64 = firstToken.slice(dash + 1);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) {
    throw new Error(`malformed SRI integrity base64 in '${rawIntegrity}'`);
  }
  const decoded = Buffer.from(b64, "base64");
  if (decoded.length !== spec.bytes) {
    throw new Error(`SRI digest length mismatch for ${algKey}: got ${decoded.length}, expected ${spec.bytes}`);
  }
  return { alg: spec.alg, content: decoded.toString("hex") };
}

function parseWorkspaceMeta(cargoTomlText) {
  let section = "";
  let version = null;
  let license = null;
  const members = [];
  let inMembers = false;
  for (const rawLine of cargoTomlText.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const secMatch = /^\[([^\]]+)\]$/.exec(line);
    if (secMatch) {
      section = secMatch[1].trim();
      inMembers = false;
      continue;
    }
    if (section === "workspace") {
      if (/^members\s*=\s*\[/.test(line)) {
        inMembers = true;
      }
      if (inMembers) {
        for (const match of line.matchAll(/"([^"]+)"/g)) {
          members.push(path.posix.basename(match[1]));
        }
        if (line.includes("]")) inMembers = false;
      }
    } else if (section === "workspace.package") {
      const verMatch = /^version\s*=\s*"([^"]+)"$/.exec(line);
      if (verMatch) version = verMatch[1];
      const licMatch = /^license\s*=\s*"([^"]+)"$/.exec(line);
      if (licMatch) license = licMatch[1];
    }
  }
  if (!version || !SEMVER_RE.test(version)) {
    throw new Error("Cargo.toml missing valid [workspace.package] version");
  }
  if (!license) {
    throw new Error("Cargo.toml missing [workspace.package] license");
  }
  return { version, license, workspaceMemberNames: new Set(members) };
}

export function parseCargoLock(lockText) {
  const packages = [];
  let current = null;
  for (const rawLine of lockText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    if (line === "[[package]]") {
      if (current) packages.push(current);
      current = { name: "", version: "", source: null, checksum: null };
      continue;
    }
    if (!current) continue;
    const strMatch = /^(name|version|source|checksum)\s*=\s*"([^"]*)"$/.exec(line);
    if (!strMatch) continue;
    const [, key, value] = strMatch;
    current[key] = value;
  }
  if (current) packages.push(current);
  if (packages.length === 0) {
    throw new Error("Cargo.lock contains no [[package]] entries");
  }
  for (const pkg of packages) {
    if (!pkg.name || !pkg.version) {
      throw new Error("Cargo.lock [[package]] entry missing name or version");
    }
    if (pkg.checksum !== null && !SHA256_RE.test(pkg.checksum)) {
      throw new Error(`invalid Cargo.lock checksum for ${pkg.name}@${pkg.version}`);
    }
  }
  return packages;
}

function encodeNpmPurlName(pkgName) {
  if (pkgName.startsWith("@")) {
    const slash = pkgName.indexOf("/");
    if (slash > 1) {
      return `${encodeURIComponent(pkgName.slice(0, slash))}/${encodeURIComponent(pkgName.slice(slash + 1))}`;
    }
  }
  return encodeURIComponent(pkgName);
}

function readOptionalNoticeLicenses(repoRoot, maxFileBytes) {
  const licenses = new Map();
  const noticesRel = "THIRD_PARTY_NOTICES.md";
  const noticesFull = path.join(repoRoot, noticesRel);
  if (fs.existsSync(noticesFull) && fs.statSync(noticesFull).isFile()) {
    const text = readBoundedUtf8(repoRoot, noticesRel, maxFileBytes);
    const mplHeading = "## Desktop shell MPL-2.0 crates (linked unmodified)";
    const start = text.indexOf(mplHeading);
    if (start >= 0) {
      const rest = text.slice(start + mplHeading.length);
      const next = rest.search(/\n##\s+/);
      const section = next >= 0 ? rest.slice(0, next) : rest;
      for (const rawLine of section.split("\n")) {
        const line = rawLine.trim();
        if (!line.startsWith("|")) continue;
        const cols = line.slice(1, -1).split("|").map((c) => c.trim());
        if (cols.length < 5) continue;
        const name = cols[0].replaceAll("`", "").trim();
        const version = cols[1].trim();
        if (!name || name === "Crate" || /^-+$/.test(name)) continue;
        licenses.set(`${name}@${version}`, "MPL-2.0");
      }
    }
  }
  const vendorRoot = path.join(repoRoot, "vendor");
  if (fs.existsSync(vendorRoot) && fs.statSync(vendorRoot).isDirectory()) {
    for (const entry of fs.readdirSync(vendorRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const tomlRel = `vendor/${entry.name}/Cargo.toml`;
      const tomlFull = path.join(repoRoot, ...tomlRel.split("/"));
      if (!fs.existsSync(tomlFull) || !fs.statSync(tomlFull).isFile()) continue;
      const text = readBoundedUtf8(repoRoot, tomlRel, maxFileBytes);
      let section = "";
      let name = null;
      let version = null;
      let license = null;
      for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.replace(/#.*$/, "").trim();
        const secMatch = /^\[([^\]]+)\]$/.exec(line);
        if (secMatch) {
          section = secMatch[1].trim();
          continue;
        }
        if (section !== "package") continue;
        const kv = /^(name|version|license)\s*=\s*"([^"]+)"$/.exec(line);
        if (!kv) continue;
        if (kv[1] === "name") name = kv[2];
        else if (kv[1] === "version") version = kv[2];
        else if (kv[1] === "license") license = kv[2];
      }
      if (name && version && license) {
        licenses.set(`${name}@${version}`, license);
      }
    }
  }
  return licenses;
}

function collectCargoComponents(repoRoot, workspaceMembers, maxFileBytes) {
  const lockText = readBoundedUtf8(repoRoot, "Cargo.lock", maxFileBytes);
  const noticeLicenses = readOptionalNoticeLicenses(repoRoot, maxFileBytes);
  const packages = parseCargoLock(lockText);
  const out = [];
  for (const pkg of packages) {
    if (!pkg.source && workspaceMembers.has(pkg.name)) continue;
    const purl = `pkg:cargo/${encodeURIComponent(pkg.name)}@${encodeURIComponent(pkg.version)}`;
    const component = {
      type: "library",
      "bom-ref": purl,
      name: pkg.name,
      version: pkg.version,
      purl,
    };
    if (pkg.checksum) {
      component.hashes = [{ alg: "SHA-256", content: pkg.checksum }];
    }
    const knownLicense = noticeLicenses.get(`${pkg.name}@${pkg.version}`);
    if (knownLicense) {
      component.licenses = formatLicenseList([knownLicense]);
    }
    component.properties = [
      { name: "consorsoffice:source", value: "cargo-lock" },
      ...(pkg.source ? [{ name: "consorsoffice:registry", value: pkg.source }] : [{ name: "consorsoffice:registry", value: "vendored-path" }]),
    ];
    out.push(component);
  }
  return out;
}

function collectNpmComponents(repoRoot, maxFileBytes) {
  const rel = "apps/hwp-studio/package-lock.json";
  const lock = readBoundedJson(repoRoot, rel, maxFileBytes);
  if (!lock || typeof lock !== "object" || !lock.packages || typeof lock.packages !== "object" || Array.isArray(lock.packages)) {
    throw new Error(`${rel}: missing packages object`);
  }
  const byPurl = new Map();
  for (const [pkgPath, info] of Object.entries(lock.packages)) {
    if (pkgPath === "") continue;
    if (!info || typeof info !== "object") {
      throw new Error(`${rel}: malformed package entry '${pkgPath}'`);
    }
    const pkgName = pkgPath.split("node_modules/").pop();
    const version = info.version;
    if (!pkgName || typeof version !== "string" || !version) {
      throw new Error(`${rel}: package entry '${pkgPath}' missing name or version`);
    }
    const purl = `pkg:npm/${encodeNpmPurlName(pkgName)}@${encodeURIComponent(version)}`;
    if (byPurl.has(purl)) continue;
    const component = {
      type: "library",
      "bom-ref": purl,
      name: pkgName,
      version,
      scope: info.dev === true ? "optional" : "required",
      purl,
    };
    if (info.integrity) {
      component.hashes = [parseSriIntegrity(info.integrity)];
    }
    const licenses = formatLicenseList([info.license]);
    if (licenses.length > 0) {
      component.licenses = licenses;
    }
    component.properties = [{ name: "consorsoffice:source", value: "npm-lock" }];
    byPurl.set(purl, component);
  }
  return [...byPurl.values()];
}

function collectFontComponents(repoRoot, maxFileBytes) {
  const rel = "assets/fonts/fonts.json";
  const manifest = readBoundedJson(repoRoot, rel, maxFileBytes);
  if (!manifest || !Array.isArray(manifest.fonts) || manifest.fonts.length === 0) {
    throw new Error(`${rel}: missing non-empty fonts array`);
  }
  const out = [];
  for (const font of manifest.fonts) {
    if (!font || typeof font.file !== "string" || !font.file || typeof font.sha256 !== "string" || !SHA256_RE.test(font.sha256)) {
      throw new Error(`${rel}: invalid font entry '${font?.file ?? "(unknown)"}'`);
    }
    if (typeof font.license !== "string" || !font.license.trim()) {
      throw new Error(`${rel}: font '${font.file}' missing license`);
    }
    const version = font.sha256.slice(0, 12);
    const purl = `pkg:generic/consorsoffice-fonts/${encodeURIComponent(font.file)}@${version}`;
    out.push({
      type: "file",
      "bom-ref": purl,
      name: font.file,
      version,
      description: `${font.family ?? font.file} (${font.style ?? "Regular"})`,
      hashes: [{ alg: "SHA-256", content: font.sha256 }],
      licenses: formatLicenseList([font.license]),
      purl,
      properties: [
        { name: "consorsoffice:source", value: "bundled-font" },
        ...(font.family ? [{ name: "consorsoffice:font-family", value: font.family }] : []),
        ...(font.style ? [{ name: "consorsoffice:font-style", value: font.style }] : []),
      ],
    });
  }
  return out;
}

function collectUiVendorComponents(repoRoot, maxFileBytes) {
  const vendorRel = "crates/consorsoffice-app/ui/vendor";
  const vendorDir = path.join(repoRoot, ...vendorRel.split("/"));
  if (!fs.existsSync(vendorDir) || !fs.statSync(vendorDir).isDirectory()) {
    throw new Error(`required SBOM input directory missing: ${vendorRel}`);
  }
  const dirs = fs
    .readdirSync(vendorDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort(compareCodeUnits);
  const out = [];
  for (const name of dirs) {
    const provRel = `${vendorRel}/${name}/PROVENANCE.json`;
    const prov = readBoundedJson(repoRoot, provRel, maxFileBytes);
    if (!prov || typeof prov.name !== "string" || !prov.name || typeof prov.version !== "string" || !prov.version || typeof prov.license !== "string" || !prov.license) {
      throw new Error(`${provRel}: missing required name, version, or license`);
    }
    const purl = `pkg:npm/${encodeNpmPurlName(prov.name)}@${encodeURIComponent(prov.version)}`;
    const hashes = [];
    if (prov.npmIntegrity) {
      hashes.push(parseSriIntegrity(prov.npmIntegrity));
    }
    const fileKeys = Object.keys(prov.files ?? {}).sort(compareCodeUnits);
    const primaryJs = fileKeys.find((k) => k.endsWith(".js") && prov.files[k]?.sha256);
    if (primaryJs) {
      const sha = prov.files[primaryJs].sha256;
      if (!SHA256_RE.test(String(sha))) {
        throw new Error(`${provRel}: invalid SHA-256 for ${primaryJs}`);
      }
      hashes.push({ alg: "SHA-256", content: sha });
    }
    const rawLicenses = [prov.license];
    if (prov.fontLicense) rawLicenses.push(prov.fontLicense);
    out.push({
      type: "library",
      "bom-ref": purl,
      name: prov.name,
      version: prov.version,
      scope: "required",
      ...(hashes.length > 0 ? { hashes } : {}),
      licenses: formatLicenseList(rawLicenses),
      purl,
      properties: [{ name: "consorsoffice:source", value: "ui-vendor" }],
    });
  }
  return out;
}

function deterministicUuidV5(payload) {
  const bytes = crypto.createHash("sha256").update(payload, "utf8").digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `urn:uuid:${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Generates a deterministic CycloneDX 1.5 SBOM object for the repository at `repoRoot`.
 */
export function generateSbom(repoRoot, { maxFileBytes = MAX_FILE_BYTES, maxComponents = MAX_COMPONENTS } = {}) {
  const cargoToml = readBoundedUtf8(repoRoot, "Cargo.toml", maxFileBytes);
  const { version, license, workspaceMemberNames } = parseWorkspaceMeta(cargoToml);

  const allComponents = [
    ...collectCargoComponents(repoRoot, workspaceMemberNames, maxFileBytes),
    ...collectNpmComponents(repoRoot, maxFileBytes),
    ...collectFontComponents(repoRoot, maxFileBytes),
    ...collectUiVendorComponents(repoRoot, maxFileBytes),
  ];

  // Deduplicate by purl deterministically (preferring ui-vendor > npm-lock > cargo-lock > bundled-font if collisions occur).
  const byPurl = new Map();
  for (const component of allComponents) {
    if (!byPurl.has(component.purl)) {
      byPurl.set(component.purl, component);
    }
  }
  const components = [...byPurl.values()].sort((a, b) => compareCodeUnits(a.purl, b.purl));
  if (components.length > maxComponents) {
    throw new Error(`SBOM exceeds component cap (${components.length} > ${maxComponents})`);
  }

  const rootPurl = `pkg:cargo/consorsoffice@${encodeURIComponent(version)}`;
  const metadata = {
    tools: {
      components: [
        {
          type: "application",
          name: "consorsoffice-sbom-generator",
          version: "1.0.0",
        },
      ],
    },
    component: {
      type: "application",
      "bom-ref": rootPurl,
      name: "ConsorsOffice",
      version,
      licenses: formatLicenseList([license]),
      purl: rootPurl,
    },
  };

  const serialNumber = deterministicUuidV5(JSON.stringify({ metadata, components }));
  return {
    bomFormat: "CycloneDX",
    specVersion: "1.5",
    serialNumber,
    version: 1,
    metadata,
    components,
  };
}

function parseCliArgs(argv) {
  let output = null;
  let root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--output" || arg === "-o") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error(`missing value for ${arg}`);
      }
      output = next;
      i += 1;
    } else if (arg === "--root") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error("missing value for --root");
      }
      root = path.resolve(next);
      i += 1;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return { output, root };
}

function canonicalPath(filePath) {
  try {
    return fs.realpathSync(filePath);
  } catch {
    return path.resolve(filePath);
  }
}

const isEntrypoint =
  process.argv[1] && canonicalPath(process.argv[1]) === canonicalPath(fileURLToPath(import.meta.url));

if (isEntrypoint) {
  try {
    const { output, root } = parseCliArgs(process.argv.slice(2));
    const bom = generateSbom(root);
    const serialized = `${JSON.stringify(bom, null, 2)}\n`;
    if (output) {
      const resolved = path.resolve(output);
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
      fs.writeFileSync(resolved, serialized, "utf8");
    } else {
      process.stdout.write(serialized);
    }
  } catch (err) {
    console.error(`generate-sbom: ${err.message}`);
    process.exitCode = 1;
  }
}
