import fs from "node:fs";
import path from "node:path";

export const ROOT_META_DOCS = ["README.md", "CONTRIBUTING.md", "SECURITY.md", "LICENSE", "NOTICE"];

const EXTERNAL_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const PATH_PREFIX = /(?:^|[\s`'"(])(((?:scripts|docs|docs-site|crates|apps|config|assets|vendor|patches|\.github)\/)[A-Za-z0-9_.*/~-]+)/g;
const BARE_SCRIPT = /^[A-Za-z0-9_-]+\.mjs$/;
const HEADING = /^\s{0,3}(#{1,6})[ \t]+(.*?)[ \t]*$/;
const FENCE_OPEN = /^\s{0,3}(`{3,}|~{3,})/;
const TYPES_LINE = /^(?:export )?const TYPES = new Set\(\[([^\]]*)\]\);/m;

function compareCodeUnits(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function trimToken(token) {
  return token.replace(/[.,;:]+$/, "");
}

function stripInlineCode(line) {
  return line.replace(/`([^`\n]+)`/g, (_, code) => " ".repeat(code.length + 2));
}

function inlineCodeTokens(text) {
  const tokens = [];
  for (const { text: line } of markdownLines(text)) {
    for (const match of line.matchAll(/`([^`\n]+)`/g)) tokens.push(match[1].trim());
  }
  return tokens;
}

function headingSlug(rawHeading) {
  let text = String(rawHeading).replace(/`+/g, "").replace(/<[^>]+>/g, "").replace(/[*~]/g, "");
  text = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}_\- ]/gu, "")
    .replace(/ /g, "-");
  return text;
}

function closesFence(line, fence) {
  const indentMatch = /^\s{0,3}/.exec(line);
  const indent = indentMatch ? indentMatch[0].length : 0;
  if (indent > 3) return false;
  const rest = line.slice(indent);
  let count = 0;
  while (rest[count] === fence.marker) count += 1;
  if (count < fence.length) return false;
  return /^\s*$/.test(rest.slice(count));
}

function markdownHeadingSlugs(markdown) {
  const slugs = new Set();
  const counts = new Map();
  let fence = null;
  for (const line of markdown.split(/\r?\n/)) {
    if (fence) {
      if (closesFence(line, fence)) fence = null;
      continue;
    }
    const open = line.match(FENCE_OPEN);
    if (open) {
      fence = { marker: open[1][0], length: open[1].length };
      continue;
    }
    const heading = line.match(HEADING);
    if (!heading) continue;
    const text = heading[2].replace(/[ \t]+#+[ \t]*$/, "");
    const base = headingSlug(text);
    const seen = counts.get(base) ?? 0;
    counts.set(base, seen + 1);
    slugs.add(seen === 0 ? base : `${base}-${seen}`);
  }
  return slugs;
}

function markdownLines(text) {
  const lines = [];
  let fence = null;
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    if (fence) {
      if (closesFence(line, fence)) fence = null;
      continue;
    }
    const open = line.match(FENCE_OPEN);
    if (open) {
      fence = { marker: open[1][0], length: open[1].length };
      continue;
    }
    lines.push({ line: index + 1, text: line });
  }
  return lines;
}

function readIfFile(root, rel) {
  const full = path.join(root, rel);
  try {
    return fs.statSync(full).isFile() ? fs.readFileSync(full, "utf8") : null;
  } catch {
    return null;
  }
}

function collectHeadings(root, rel, cache) {
  if (cache.has(rel)) return cache.get(rel);
  const text = readIfFile(root, rel);
  const slugs = text === null ? null : markdownHeadingSlugs(text);
  cache.set(rel, slugs);
  return slugs;
}

function checkLocalReference(root, fromRel, rawTarget, problems, headingCache, localTargets) {
  const target = String(rawTarget).trim();
  if (target === "" || EXTERNAL_SCHEME.test(target) || target.startsWith("//")) return;
  const hashAt = target.indexOf("#");
  const pathPart = hashAt < 0 ? target : target.slice(0, hashAt);
  const anchorPart = hashAt < 0 ? "" : target.slice(hashAt + 1);
  let targetRel = fromRel;
  if (pathPart !== "") {
    let decodedPath;
    try {
      decodedPath = decodeURIComponent(pathPart);
    } catch {
      problems.push(`${fromRel}: invalid percent-encoding in link target "${target}"`);
      return;
    }
    const resolved = path.resolve(root, path.dirname(fromRel), decodedPath);
    const rootWithSep = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
    if (resolved !== root && !resolved.startsWith(rootWithSep)) {
      problems.push(`${fromRel}: link target "${target}" escapes repository root`);
      return;
    }
    targetRel = path.relative(root, resolved).split(path.sep).join("/");
    localTargets.add(targetRel);
    if (!fs.existsSync(resolved)) {
      problems.push(`${fromRel}: missing link target "${target}"`);
      return;
    }
  }
  if (anchorPart !== "") {
    let anchor;
    try {
      anchor = decodeURIComponent(anchorPart).toLowerCase();
    } catch {
      problems.push(`${fromRel}: invalid percent-encoding in anchor "#${anchorPart}"`);
      return;
    }
    if (targetRel.endsWith(".md")) {
      const slugs = collectHeadings(root, targetRel, headingCache);
      if (slugs && !slugs.has(anchor)) {
        problems.push(`${fromRel}: missing anchor "#${anchorPart}" in ${targetRel}`);
      }
    }
  }
}

function scanLinks(root, rel, text, problems, headingCache, localTargets) {
  for (const { line, text: rawLine } of markdownLines(text)) {
    const lineText = stripInlineCode(rawLine);
    for (const match of lineText.matchAll(/!?\[[^\]]*\]\(([^)]+)\)/g)) {
      const destination = match[1].trim().match(/^(\S+)/)?.[1] ?? "";
      if (!destination) {
        problems.push(`${rel}:${line}: empty link destination`);
        continue;
      }
      checkLocalReference(root, rel, destination, problems, headingCache, localTargets);
    }
    for (const tag of lineText.matchAll(/<(?:a|img|source)\b[^>]*>/gi)) {
      for (const attr of tag[0].matchAll(/\b(?:href|src|srcset)\s*=\s*"([^"]*)"/gi)) {
        const raw = attr[1].trim();
        if (raw === "") {
          problems.push(`${rel}:${line}: empty ${attr[0].split("=")[0].trim()} attribute`);
          continue;
        }
        const values = attr[0].toLowerCase().startsWith("srcset=")
          ? raw.split(",").map((item) => item.trim().split(/\s+/)[0]).filter(Boolean)
          : [raw];
        for (const value of values) checkLocalReference(root, rel, value, problems, headingCache, localTargets);
      }
    }
  }
}

function checkPathTokens(root, rel, text, problems) {
  for (const match of text.matchAll(PATH_PREFIX)) {
    const token = trimToken(match[1]);
    if (!token) continue;
    if (token.includes("*")) {
      const parts = token.split("/");
      let dir = root;
      const rest = [];
      let wildcard = false;
      for (const part of parts) {
        if (part.includes("*")) {
          wildcard = true;
          rest.push(part);
          break;
        }
        dir = path.join(dir, part);
      }
      if (!wildcard) continue;
      let matches = 0;
      const walk = (current, depth) => {
        if (matches > 0 || depth >= rest.length) return;
        let entries;
        try {
          entries = fs.readdirSync(current, { withFileTypes: true });
        } catch {
          return;
        }
        for (const entry of entries) {
          if (!wildcardNameMatches(rest[depth], entry.name)) continue;
          if (depth === rest.length - 1) matches += 1;
          else if (entry.isDirectory()) walk(path.join(current, entry.name), depth + 1);
        }
      };
      walk(dir, 0);
      if (matches === 0) problems.push(`${rel}: path pattern "${token}" matches no file`);
      continue;
    }
    if (!fs.existsSync(path.join(root, token))) problems.push(`${rel}: missing referenced path "${token}"`);
  }
  for (const code of inlineCodeTokens(text)) {
    if (!BARE_SCRIPT.test(code)) continue;
    if (!fs.existsSync(path.join(root, "scripts", code))) problems.push(`${rel}: missing referenced script "scripts/${code}"`);
  }
}

function packageNames(root) {
  const names = new Set();
  for (const rel of ["crates", "apps", "apps/quicklook/rust"]) {
    const full = path.join(root, rel);
    let entries;
    try {
      entries = fs.readdirSync(full, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        const manifest = readIfFile(root, `${rel}/${entry.name}/Cargo.toml`);
        const name = manifest?.match(/^\[package\][\s\S]*?^name\s*=\s*"([^"]+)"/m)?.[1];
        if (name) names.add(name);
      }
    }
  }
  const rootManifest = readIfFile(root, "Cargo.toml");
  const rootName = rootManifest?.match(/^\[package\][\s\S]*?^name\s*=\s*"([^"]+)"/m)?.[1];
  if (rootName) names.add(rootName);
  return names;
}

function checkCommands(root, rel, text, problems, packages) {
  for (const match of text.matchAll(/\bcargo\b[^\n`]*/g)) {
    const command = match[0];
    for (const ref of command.matchAll(/\s(?:-p|--exclude)\s+([a-z][a-z0-9-]*)/g)) {
      const pkg = ref[1];
      if (!packages.has(pkg)) problems.push(`${rel}: cargo command references missing package "${pkg}"`);
    }
  }
}

function wildcardNameMatches(pattern, name) {
  if (!pattern.includes("*")) return pattern === name;
  const parts = pattern.split("*");
  if (!name.startsWith(parts[0])) return false;
  const last = parts[parts.length - 1];
  if (last && !name.endsWith(last)) return false;
  const limit = name.length - last.length;
  let index = parts[0].length;
  for (let i = 1; i < parts.length - 1; i += 1) {
    const part = parts[i];
    const found = name.indexOf(part, index);
    if (found < 0 || found + part.length > limit) return false;
    index = found + part.length;
  }
  return index <= limit;
}

function readSectionValue(toml, section, key) {
  const lines = toml.split(/\r?\n/);
  const header = `[${section}]`;
  const start = lines.findIndex((line) => line.trim() === header);
  if (start < 0) return null;
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (/^\s*\[/.test(line)) break;
    const trimmed = line.trimStart();
    if (!trimmed.startsWith(key)) continue;
    const rest = trimmed.slice(key.length).trimStart();
    if (!rest.startsWith("=")) continue;
    const value = rest.slice(1).trimStart();
    const match = /^"([^"]+)"/.exec(value);
    if (match) return match[1];
  }
  return null;
}

function checkVersionsAndLicense(root, docs, problems) {
  const cargo = readIfFile(root, "Cargo.toml");
  if (cargo === null) {
    problems.push("Cargo.toml: missing workspace manifest for version/license contract");
    return;
  }
  const version = readSectionValue(cargo, "workspace.package", "version");
  const license = readSectionValue(cargo, "workspace.package", "license");
  if (!version) {
    problems.push("Cargo.toml: missing [workspace.package] version");
    return;
  }
  if (!license) {
    problems.push("Cargo.toml: missing [workspace.package] license");
    return;
  }
  const semver = version.match(/^(\d+)\.(\d+)\.\d+/);
  if (!semver) {
    problems.push(`Cargo.toml: workspace version "${version}" is not semver`);
    return;
  }
  const expectedSupported = `${semver[1]}.${semver[2]}.x`;
  const security = docs.get("SECURITY.md");
  if (security !== undefined) {
    const row = security.match(/^\|\s*`([^`]+)`\s*\(latest `main`\)\s*\|\s*Yes\s*\|$/m);
    if (!row) problems.push("SECURITY.md: missing supported-version table row for latest main");
    else if (row[1] !== expectedSupported) {
      problems.push(`SECURITY.md: supported version "${row[1]}" must match workspace ${expectedSupported}`);
    }
  }

  const readme = docs.get("README.md");
  if (readme !== undefined) {
    const pinnedRust = readme.match(/\.github\/rust-toolchain-version`의 `([^`]+)`/)?.[1];
    const pinnedNode = readme.match(/\.nvmrc`의 `([^`]+)`/)?.[1];
    const toolchain = readIfFile(root, ".github/rust-toolchain-version")?.trim();
    const nvmrc = readIfFile(root, ".nvmrc")?.trim();
    if (!pinnedRust) problems.push("README.md: missing pinned Rust version reference");
    else if (toolchain !== pinnedRust) problems.push(`README.md: Rust version "${pinnedRust}" must match .github/rust-toolchain-version "${toolchain ?? ""}"`);
    if (!pinnedNode) problems.push("README.md: missing pinned Node.js version reference");
    else if (nvmrc !== pinnedNode) problems.push(`README.md: Node.js version "${pinnedNode}" must match .nvmrc "${nvmrc ?? ""}"`);
  }

  const quicklook = readIfFile(root, "apps/quicklook/rust/Cargo.toml");
  if (quicklook !== null) {
    const quicklookLicense = readSectionValue(quicklook, "package", "license");
    if (quicklookLicense !== license) {
      problems.push(`apps/quicklook/rust/Cargo.toml: license "${quicklookLicense ?? ""}" must match workspace license "${license}"`);
    }
  }

  const licenseText = docs.get("LICENSE");
  const notice = docs.get("NOTICE");
  if (licenseText !== undefined && license === "Apache-2.0") {
    for (const marker of [
      "Apache License",
      "Version 2.0, January 2004",
      "TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION",
      "END OF TERMS AND CONDITIONS",
      "APPENDIX: How to apply the Apache License to your work.",
    ]) {
      if (!licenseText.includes(marker)) problems.push(`LICENSE: missing Apache-2.0 text marker "${marker}"`);
    }
    if (notice !== undefined && !notice.includes("Apache License, Version 2.0")) {
      problems.push("NOTICE: license statement must name Apache License, Version 2.0");
    }
    if (readme !== undefined) {
      if (!readme.includes("[Apache-2.0](LICENSE)")) problems.push("README.md: missing [Apache-2.0](LICENSE) license statement");
      if (!readme.includes("License-Apache--2.0") || !readme.includes("License Apache-2.0")) {
        problems.push("README.md: license badge must name Apache-2.0");
      }
    }
  }
  if (notice !== undefined) {
    const copyright = notice.match(/^Copyright\s+(\d{4})\s+(.+)$/m);
    if (!copyright) problems.push("NOTICE: missing Copyright line");
    else if (licenseText !== undefined && !licenseText.includes(`Copyright ${copyright[1]} ${copyright[2].trim()}`)) {
      problems.push(`LICENSE: copyright line must match NOTICE "Copyright ${copyright[1]} ${copyright[2].trim()}"`);
    }
    for (const ref of ["LICENSE", "THIRD_PARTY_NOTICES.md"]) {
      if (!notice.includes(ref)) problems.push(`NOTICE: missing reference to ${ref}`);
      if (!fs.existsSync(path.join(root, ref))) problems.push(`NOTICE: referenced file "${ref}" is missing`);
    }
  }
}

function checkCommitConvention(root, docs, problems) {
  const contributing = docs.get("CONTRIBUTING.md");
  if (contributing === undefined) return;
  const guard = readIfFile(root, "scripts/check-commit-messages.mjs");
  if (guard === null) {
    problems.push("scripts/check-commit-messages.mjs: missing commit message guard");
    return;
  }
  const typesMatch = guard.match(TYPES_LINE);
  if (!typesMatch) {
    problems.push("scripts/check-commit-messages.mjs: missing TYPES declaration");
  } else {
    const guardTypes = [...typesMatch[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]).sort(compareCodeUnits);
    const line = contributing.match(/^- type: (.+)$/m)?.[1] ?? "";
    const docTypes = [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1]).sort(compareCodeUnits);
    if (docTypes.length === 0) problems.push("CONTRIBUTING.md: missing commit type list");
    else if (docTypes.join(",") !== guardTypes.join(",")) {
      problems.push(`CONTRIBUTING.md: commit types (${docTypes.join(", ")}) must match guard types (${guardTypes.join(", ")})`);
    }
  }
  let legacyPrefixes = [];
  const exportedLegacy = guard.match(/^export const LEGACY_TYPES = \[([^\]]*)\];/m);
  if (exportedLegacy) {
    legacyPrefixes = [...exportedLegacy[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]);
  } else {
    const legacyLine = guard.split(/\r?\n/).find((line) => line.startsWith("const LEGACY ="));
    const legacyMatch = legacyLine?.match(/\(\?:([^)]+)\)/);
    if (legacyMatch) legacyPrefixes = legacyMatch[1].split("|");
  }
  for (const prefix of legacyPrefixes) {
    if (!contributing.includes(`[${prefix}]`)) problems.push(`CONTRIBUTING.md: missing legacy commit prefix [${prefix}] allowed by guard`);
  }
}

/**
 * Audits the root meta documents (README, CONTRIBUTING, SECURITY, LICENSE, NOTICE):
 * presence, cross-links, local paths/anchors, script and cargo package references, pinned tool
 * versions, supported-version statement, license/copyright consistency and commit convention sync.
 * @param {string} root repository root
 * @returns {string[]} problems found; empty when the contract holds
 */
export function checkDocsMeta(root) {
  const problems = [];
  const docs = new Map();
  for (const rel of ROOT_META_DOCS) {
    const text = readIfFile(root, rel);
    if (text === null) {
      problems.push(`${rel}: required root meta document is missing`);
      continue;
    }
    if (text.trim() === "") {
      problems.push(`${rel}: required root meta document is empty`);
      continue;
    }
    docs.set(rel, text);
  }
  const headingCache = new Map();
  const localTargets = new Map(ROOT_META_DOCS.map((rel) => [rel, new Set()]));
  const packages = packageNames(root);
  for (const [rel, text] of docs) {
    scanLinks(root, rel, text, problems, headingCache, localTargets.get(rel));
    checkPathTokens(root, rel, text, problems);
    checkCommands(root, rel, text, problems, packages);
  }
  const readmeTargets = localTargets.get("README.md") ?? new Set();
  for (const required of ["CONTRIBUTING.md", "SECURITY.md", "LICENSE", "THIRD_PARTY_NOTICES.md"]) {
    if (!readmeTargets.has(required)) problems.push(`README.md: missing link to ${required}`);
  }
  const contributingTargets = localTargets.get("CONTRIBUTING.md") ?? new Set();
  if (!contributingTargets.has("SECURITY.md")) problems.push("CONTRIBUTING.md: missing link to SECURITY.md");
  checkVersionsAndLicense(root, docs, problems);
  checkCommitConvention(root, docs, problems);
  return problems;
}
