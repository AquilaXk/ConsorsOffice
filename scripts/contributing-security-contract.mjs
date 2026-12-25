// Contribution and security guide references (PD-843): CONTRIBUTING.md, SECURITY.md and README.md
// must point at files, scripts, cargo packages, pinned tool versions and private reporting links that
// exist and agree with each other. Existing guards own release assets, media files, install notes and
// issue/discussion form syntax, so this checker covers the guidance references those guards leave out.

import fs from "node:fs";
import path from "node:path";

export const GUIDE_DOCS = ["README.md", "CONTRIBUTING.md", "SECURITY.md"];

const EXTERNAL_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const FENCE_OPEN = /^\s{0,3}(`{3,}|~{3,})/;
const HEADING = /^\s{0,3}(#{1,6})[ \t]+(.*?)[ \t]*$/;
const PATH_TOKEN =
  /(?<![A-Za-z0-9_./-])((?:scripts|docs|docs-site|crates|apps|config|assets|vendor|patches|\.github)\/[A-Za-z0-9_.*/~-]+)/g;
const BARE_SCRIPT = /^[A-Za-z0-9_-]+\.mjs$/;

function compareCodeUnits(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function readIfFile(root, rel) {
  const full = path.join(root, rel);
  try {
    return fs.statSync(full).isFile() ? fs.readFileSync(full, "utf8") : null;
  } catch {
    return null;
  }
}

function isInside(root, full) {
  const rootWithSep = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
  return full === root || full.startsWith(rootWithSep);
}

function headingSlug(rawHeading) {
  const text = String(rawHeading)
    .replace(/`+/g, "")
    .replace(/<[^>]+>/g, "")
    .replace(/[*~]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}_\- ]/gu, "");
  return text.replace(/ /g, "-");
}

function isClosingFence(line, fence) {
  const lead = line.length - line.trimStart().length;
  if (lead > 3) return false;
  const rest = line.slice(lead);
  let count = 0;
  while (rest[count] === fence.marker) count += 1;
  return count >= fence.length && /^\s*$/.test(rest.slice(count));
}

function markdownBodyLines(markdown) {
  const lines = [];
  let fence = null;
  for (const line of markdown.split(/\r?\n/)) {
    if (fence) {
      if (isClosingFence(line, fence)) fence = null;
      continue;
    }
    const open = line.match(FENCE_OPEN);
    if (open) {
      fence = { marker: open[1][0], length: open[1].length };
      continue;
    }
    lines.push(line);
  }
  return lines;
}

function headingSlugs(markdown) {
  const slugs = new Set();
  const counts = new Map();
  for (const line of markdownBodyLines(markdown)) {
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

function stripInlineCode(line) {
  return line.replace(/`[^`\n]*`/g, (match) => " ".repeat(match.length));
}

function localReferenceTargets(markdown) {
  const targets = [];
  for (const rawLine of markdownBodyLines(markdown)) {
    const line = stripInlineCode(rawLine);
    for (const match of line.matchAll(/!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      targets.push(match[1]);
    }
    for (const match of line.matchAll(/\b(?:href|src)\s*=\s*"([^"]+)"/g)) {
      targets.push(match[1]);
    }
    for (const match of line.matchAll(/\bsrcset\s*=\s*"([^"]+)"/g)) {
      for (const candidate of match[1].split(",")) {
        const target = candidate.trim().split(/\s+/, 1)[0];
        if (target) targets.push(target);
      }
    }
  }
  return targets;
}

function checkLocalReference(root, fromRel, rawTarget, problems, slugCache) {
  const target = String(rawTarget).trim();
  if (!target) return;
  if (!target.startsWith("#") && (EXTERNAL_SCHEME.test(target) || target.startsWith("//"))) return;
  const hashAt = target.indexOf("#");
  const pathPart = hashAt < 0 ? target : target.slice(0, hashAt);
  const anchorPart = hashAt < 0 ? "" : target.slice(hashAt + 1);
  let targetRel = fromRel;
  if (pathPart !== "") {
    let decoded;
    try {
      decoded = decodeURIComponent(pathPart);
    } catch {
      problems.push(`${fromRel}: invalid percent-encoding in "${target}"`);
      return;
    }
    const resolved = path.resolve(root, path.dirname(fromRel), decoded);
    if (!isInside(root, resolved)) {
      problems.push(`${fromRel}: local link "${target}" escapes the repository`);
      return;
    }
    targetRel = path.relative(root, resolved).replaceAll("\\", "/");
    if (!fs.existsSync(resolved)) {
      problems.push(`${fromRel}: missing local link target "${target}"`);
      return;
    }
  }
  if (!anchorPart) return;
  if (!targetRel.endsWith(".md")) return;
  if (!slugCache.has(targetRel)) {
    const text = readIfFile(root, targetRel);
    slugCache.set(targetRel, text === null ? null : headingSlugs(text));
  }
  const slugs = slugCache.get(targetRel);
  if (slugs === null) return;
  let decodedAnchor;
  try {
    decodedAnchor = decodeURIComponent(anchorPart);
  } catch {
    decodedAnchor = anchorPart;
  }
  if (!slugs.has(decodedAnchor.toLowerCase())) {
    problems.push(`${fromRel}: missing anchor "#${anchorPart}" in ${targetRel}`);
  }
}

function wildcardMatches(root, token) {
  const slash = token.lastIndexOf("/");
  const dirRel = slash < 0 ? "." : token.slice(0, slash);
  const pattern = token.slice(slash + 1);
  const dirFull = path.join(root, dirRel);
  if (!fs.existsSync(dirFull)) return false;
  return fs.readdirSync(dirFull).some((name) => globMatches(pattern, name));
}

function globMatches(pattern, name) {
  const parts = pattern.split("*");
  if (parts.length === 1) return name === pattern;
  if (!name.startsWith(parts[0])) return false;
  let position = parts[0].length;
  for (let index = 1; index < parts.length; index += 1) {
    const part = parts[index];
    if (index === parts.length - 1) {
      return name.length >= position + part.length && name.endsWith(part);
    }
    const found = name.indexOf(part, position);
    if (found < 0) return false;
    position = found + part.length;
  }
  return true;
}

function checkPathToken(root, rel, rawToken, problems) {
  const token = rawToken.replace(/[.,;:)]+$/, "");
  if (token.includes("*")) {
    if (!wildcardMatches(root, token)) {
      problems.push(`${rel}: path pattern "${token}" matches no file`);
    }
    return;
  }
  if (!fs.existsSync(path.join(root, token))) {
    problems.push(`${rel}: missing referenced path "${token}"`);
  }
}

function codeFragments(markdown) {
  const fragments = [];
  const lines = markdown.split(/\r?\n/);
  let fence = null;
  let block = [];
  for (const line of lines) {
    if (fence) {
      if (isClosingFence(line, fence)) {
        fragments.push(block.join("\n"));
        block = [];
        fence = null;
      } else {
        block.push(line);
      }
      continue;
    }
    const open = line.match(FENCE_OPEN);
    if (open) {
      fence = { marker: open[1][0], length: open[1].length };
      continue;
    }
    for (const match of line.matchAll(/`([^`\n]+)`/g)) fragments.push(match[1].trim());
  }
  return fragments;
}

function workspacePackageNames(root) {
  const manifest = readIfFile(root, "Cargo.toml");
  if (manifest === null) return null;
  const memberBlock = manifest.match(/^members\s*=\s*\[([\s\S]*?)\]/m)?.[1] ?? "";
  const names = new Set();
  for (const match of memberBlock.matchAll(/"([^"]+)"/g)) {
    const memberManifest = readIfFile(root, `${match[1]}/Cargo.toml`);
    const name = memberManifest?.match(/^name\s*=\s*"([^"]+)"/m)?.[1];
    if (name) names.add(name);
  }
  return names;
}

function workspaceVersion(root) {
  const manifest = readIfFile(root, "Cargo.toml");
  if (manifest === null) return null;
  const section = manifest.split(/^\[workspace\.package\]\s*$/m)[1] ?? "";
  return section.match(/^version\s*=\s*"([^"]+)"/m)?.[1] ?? null;
}

function stringListFromSource(source, declaration) {
  const start = source.indexOf(declaration);
  if (start < 0) return null;
  const equals = source.indexOf("=", start + declaration.length);
  if (equals < 0) return null;
  let index = equals + 1;
  while (/\s/.test(source[index])) index += 1;
  if (source.startsWith("new Set(", index)) index += "new Set(".length;
  while (/\s/.test(source[index])) index += 1;
  if (source[index] !== "[") return null;
  const end = source.indexOf("]", index + 1);
  if (end < 0) return null;
  return [...source.slice(index + 1, end).matchAll(/"([^"]+)"/g)].map((item) => item[1]);
}

function prefixListFromSource(source) {
  const listed = stringListFromSource(source, "const LEGACY_TYPES");
  if (listed) return listed.map((part) => `[${part}]`);
  const match = source.match(/const LEGACY = \/\^\\\[\(\?:([^)]+)\)\\\] \\S\/;/);
  return match ? match[1].split("|").map((part) => `[${part}]`) : null;
}

function sameList(a, b) {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function documentUrls(text) {
  return new Set([...text.matchAll(/https?:\/\/[^\s)\]"'<>`]+/g)].map((match) => match[0].replace(/[.,;:]+$/, "")));
}

export function checkContributingSecurity(root) {
  const problems = [];
  const docs = new Map();
  for (const rel of GUIDE_DOCS) {
    const text = readIfFile(root, rel);
    if (text === null) {
      problems.push(`${rel}: guide document is missing`);
      continue;
    }
    if (text.trim() === "") {
      problems.push(`${rel}: guide document is empty`);
      continue;
    }
    docs.set(rel, text);
  }
  if (docs.size !== GUIDE_DOCS.length) return problems;

  const slugCache = new Map();
  for (const [rel, text] of docs) {
    for (const target of localReferenceTargets(text)) {
      checkLocalReference(root, rel, target, problems, slugCache);
    }
    for (const match of text.matchAll(PATH_TOKEN)) {
      checkPathToken(root, rel, match[1], problems);
    }
    for (const fragment of codeFragments(text)) {
      if (BARE_SCRIPT.test(fragment) && !fs.existsSync(path.join(root, "scripts", fragment))) {
        problems.push(`${rel}: missing referenced script "scripts/${fragment}"`);
      }
    }
  }

  const packages = workspacePackageNames(root);
  if (packages === null || packages.size === 0) {
    problems.push("Cargo.toml: workspace members are unavailable");
  } else {
    for (const [rel, text] of docs) {
      for (const fragment of codeFragments(text)) {
        for (const match of fragment.matchAll(/\bcargo\s+[^\n]*?(?:-p|--package)\s+([A-Za-z0-9_-]+)/g)) {
          if (!packages.has(match[1])) problems.push(`${rel}: cargo command names missing package "${match[1]}"`);
        }
        for (const match of fragment.matchAll(/\bcargo\s+[^\n]*?--exclude\s+([A-Za-z0-9_-]+)/g)) {
          if (!packages.has(match[1])) problems.push(`${rel}: cargo command excludes missing package "${match[1]}"`);
        }
      }
    }
  }

  const readme = docs.get("README.md");
  const contributing = docs.get("CONTRIBUTING.md");
  const security = docs.get("SECURITY.md");

  const rustVersion = readIfFile(root, ".github/rust-toolchain-version")?.trim();
  const nodeVersion = readIfFile(root, ".nvmrc")?.trim();
  const pinLine = readme.match(/Rust는 `\.github\/rust-toolchain-version`의 `([^`]+)`, Node\.js는 `\.nvmrc`의 `([^`]+)`를 씁니다\./);
  if (!pinLine) {
    problems.push("README.md: missing pinned Rust/Node.js version guidance");
  } else {
    if (rustVersion === undefined || pinLine[1] !== rustVersion) {
      problems.push(`README.md: Rust version ${pinLine[1]} does not match .github/rust-toolchain-version ${rustVersion ?? "(missing)"}`);
    }
    if (nodeVersion === undefined || pinLine[2] !== nodeVersion) {
      problems.push(`README.md: Node.js version ${pinLine[2]} does not match .nvmrc ${nodeVersion ?? "(missing)"}`);
    }
  }

  const version = workspaceVersion(root);
  if (!version) {
    problems.push("Cargo.toml: workspace package version is missing");
  } else {
    const parts = version.split(".");
    const expected = parts.length >= 2 ? `${parts[0]}.${parts[1]}.x` : null;
    const supported = [...security.matchAll(/\|\s*`([^`]+)`[^|]*\|\s*Yes\s*\|/g)].map((match) => match[1]);
    if (!expected) {
      problems.push(`Cargo.toml: workspace version "${version}" is not major.minor.patch`);
    } else if (supported.length !== 1) {
      problems.push(`SECURITY.md: expected one supported version row, found ${supported.length}`);
    } else if (supported[0] !== expected) {
      problems.push(`SECURITY.md: supported version "${supported[0]}" must match workspace ${expected}`);
    }
  }

  const errorSource = readIfFile(root, "crates/consorsoffice-formats/src/error.rs") ?? "";
  if (!security.includes("`ConsorsOfficeError`")) {
    problems.push("SECURITY.md: typed error name ConsorsOfficeError is missing");
  }
  if (!/\bpub\s+enum\s+ConsorsOfficeError\b/.test(errorSource)) {
    problems.push("crates/consorsoffice-formats/src/error.rs: ConsorsOfficeError is missing");
  }

  const commitGuard = readIfFile(root, "scripts/check-commit-messages.mjs") ?? "";
  const guardTypes = stringListFromSource(commitGuard, "const TYPES");
  const guardLegacy = prefixListFromSource(commitGuard);
  const documentedTypes = contributing.match(/^- type: (.+)$/m)?.[1].match(/`([^`]+)`/g)?.map((token) => token.slice(1, -1));
  const documentedLegacy = contributing.match(/^- 전환 기간에는 (.+?) 접두사의/m)?.[1].match(/`(\[[^\]]+\])`/g)?.map((token) => token.slice(1, -1));
  if (!guardTypes || !guardLegacy) {
    problems.push("scripts/check-commit-messages.mjs: commit type or legacy prefix rule is missing");
  } else if (!documentedTypes || !sameList(documentedTypes, guardTypes)) {
    problems.push(`CONTRIBUTING.md: commit types must match the commit guard (${guardTypes.join(", ")})`);
  }
  if (guardLegacy && (!documentedLegacy || !sameList(documentedLegacy, guardLegacy))) {
    problems.push(`CONTRIBUTING.md: legacy prefixes must match the commit guard (${guardLegacy.join(", ")})`);
  }

  const config = readIfFile(root, ".github/ISSUE_TEMPLATE/config.yml") ?? "";
  const configUrls = [...config.matchAll(/^\s*url:\s*(\S+)\s*$/gm)].map((match) => match[1]);
  const advisoriesUrl = configUrls.find((url) => url.endsWith("/security/advisories/new"));
  const discussionsConfigUrl = configUrls.find(
    (url) => url.endsWith("/discussions") || /\/discussions\/categories\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(url),
  );
  const securityUrls = documentUrls(security);
  const contributingUrls = documentUrls(contributing);
  const readmeUrls = documentUrls(readme);
  if (!advisoriesUrl) {
    problems.push(".github/ISSUE_TEMPLATE/config.yml: private security advisory link is missing");
  } else if (!securityUrls.has(advisoriesUrl)) {
    problems.push("SECURITY.md: private reporting link must match the issue config");
  }
  if (!discussionsConfigUrl) {
    problems.push(".github/ISSUE_TEMPLATE/config.yml: discussions link is missing");
  } else {
    const discussionsUrl = discussionsConfigUrl.replace(/\/categories\/[a-z0-9]+(?:-[a-z0-9]+)*$/, "");
    const issueChooserUrl = discussionsUrl.replace(/\/discussions$/, "/issues/new/choose");
    if (!contributingUrls.has(discussionsUrl) || !readmeUrls.has(discussionsUrl)) {
      problems.push("CONTRIBUTING.md and README.md: discussions link must match the issue config");
    }
    if (!contributingUrls.has(issueChooserUrl) || !readmeUrls.has(issueChooserUrl)) {
      problems.push("CONTRIBUTING.md and README.md: issue form link must match the repository");
    }
  }

  if (!contributing.includes("[SECURITY.md](SECURITY.md)") || !readme.includes("[SECURITY.md](SECURITY.md)")) {
    problems.push("CONTRIBUTING.md and README.md: must link SECURITY.md");
  }
  for (const required of ["버그 신고와 기능 요청", "PR은 받지 않습니다."]) {
    if (!contributing.includes(required)) problems.push(`CONTRIBUTING.md: missing issue guidance "${required}"`);
    if (!readme.includes(required)) problems.push(`README.md: missing issue guidance "${required}"`);
  }
  for (const required of ["bug report and feature request", "Pull requests are not accepted."]) {
    if (!contributing.includes(required)) problems.push(`CONTRIBUTING.md: missing English issue guidance "${required}"`);
  }
  if (!security.includes("rather than opening a public issue")) {
    problems.push("SECURITY.md: reporting section must steer away from a public issue");
  }

  return [...new Set(problems)].sort(compareCodeUnits);
}
