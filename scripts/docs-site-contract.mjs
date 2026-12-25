import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { allAssetNames, SUMS_FILE } from "./release-assets.mjs";
import { SHOTS } from "./site-media/shots.mjs";
import { CLIPS } from "./site-media/clips.mjs";

const SITE = "docs-site";
const CONTENT = `${SITE}/src/content/docs`;
const IGNORED_DIRS = new Set(["node_modules", "dist", ".astro"]);
const BINARY_EXTENSIONS = new Set([".png", ".ico", ".webp", ".mp4", ".webm", ".gif"]);
const SUPPORT_IDS = new Set(["supported", "experimental", "partial", "none"]);
const REQUIRED_FILES = [
  `${SITE}/.gitignore`,
  `${SITE}/package.json`,
  `${SITE}/package-lock.json`,
  `${SITE}/tsconfig.json`,
  `${SITE}/astro.config.mjs`,
  `${SITE}/public/robots.txt`,
  `${SITE}/public/favicon.ico`,
  `${SITE}/public/favicon.png`,
  `${SITE}/public/og.png`,
  `${SITE}/src/assets/logo.png`,
  `${SITE}/src/content.config.ts`,
  `${SITE}/src/content/i18n/en.json`,
  `${SITE}/src/data/nav.ts`,
  `${SITE}/src/data/site.ts`,
  `${SITE}/src/integrations/internal-links.mjs`,
  `${SITE}/src/components/Landing.astro`,
  `${SITE}/src/components/SiteJsonLd.astro`,
  `${CONTENT}/index.mdx`,
  `${CONTENT}/en/index.mdx`,
];

const toPosix = (value) => value.split(path.sep).join("/");
const absolute = (root, rel) => path.join(root, ...rel.split("/"));
const readTextIfExists = (root, rel) => {
  const full = absolute(root, rel);
  return fs.existsSync(full) ? fs.readFileSync(full, "utf8").replaceAll("\r\n", "\n") : null;
};

function listDiskFiles(root) {
  const base = absolute(root, SITE);
  if (!fs.existsSync(base)) return [];
  const out = [];
  const visit = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory() && IGNORED_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile()) out.push(toPosix(path.relative(root, full)));
    }
  };
  visit(base);
  return out.sort(compareCodeUnits);
}

function compareCodeUnits(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function trackedFilesFromGit(root) {
  try {
    const raw = execFileSync("git", ["ls-files", "-z"], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return raw.split("\0").filter(Boolean);
  } catch {
    return null;
  }
}

function parseJson(root, rel, problems) {
  const text = readTextIfExists(root, rel);
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch (error) {
    problems.push(`${rel}: invalid JSON (${error.message})`);
    return null;
  }
}

function extractQuoted(text, pattern) {
  return [...text.matchAll(pattern)].map((match) => match[1]);
}

function resolveImport(fromRel, specifier, root) {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), specifier));
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.astro`,
    `${base}.mjs`,
    `${base}.js`,
    `${base}.css`,
    `${base}.json`,
    `${base}/index.ts`,
    `${base}/index.mjs`,
    `${base}/index.js`,
  ];
  return candidates.find((candidate) => fs.existsSync(absolute(root, candidate))) ?? null;
}

export function headingSlug(text) {
  return text
    .replace(/<[^>]*>/g, "")
    .replace(/`/g, "")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s+/g, "-");
}

function collectHeadings(content) {
  const slugs = new Map();
  let fence = null;
  for (const line of content.split("\n")) {
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!fence) fence = marker;
      else if (fence === marker) fence = null;
      continue;
    }
    if (fence) continue;
    const heading = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
    if (!heading) continue;
    const base = headingSlug(heading[2]);
    const count = slugs.get(base) ?? 0;
    slugs.set(base, count + 1);
    if (count > 0) slugs.set(`${base}-${count}`, 1);
  }
  return slugs;
}

function stripCodeForLinks(content) {
  const kept = [];
  let fence = null;
  for (const line of content.split("\n")) {
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!fence) fence = marker;
      else if (fence === marker) fence = null;
      kept.push("");
      continue;
    }
    if (fence) {
      kept.push("");
      continue;
    }
    kept.push(line.replace(/`[^`]*`/g, ""));
  }
  return kept.join("\n");
}

function frontmatterOf(content) {
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(content);
  if (!match) return null;
  const entries = [];
  for (const line of match[1].split("\n")) {
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    const field = /^([A-Za-z][A-Za-z0-9_-]*):\s*(.*)$/.exec(line);
    if (field) entries.push({ key: field[1], value: field[2].trim() });
  }
  return { entries, body: content.slice(match[0].length) };
}

function unquote(value) {
  if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
    return value.slice(1, -1);
  }
  return value;
}

function listMarkdownFiles(root, relDir) {
  const dir = absolute(root, relDir);
  if (!fs.existsSync(dir)) return [];
  return listFilesUnder(dir)
    .map((full) => toPosix(path.relative(root, full)))
    .filter((rel) => /\.mdx?$/.test(rel))
    .sort(compareCodeUnits);
}

function listFilesUnder(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFilesUnder(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function verifyBinary(root, rel, problems) {
  const full = absolute(root, rel);
  const data = fs.readFileSync(full);
  if (data.length === 0) {
    problems.push(`${rel}: empty binary file`);
    return;
  }
  const ext = path.extname(rel).toLowerCase();
  const ok =
    ext === ".png" ? data.length >= 24 && data.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" && data.readUInt32BE(16) > 0 && data.readUInt32BE(20) > 0
    : ext === ".ico" ? data.length >= 6 && data.readUInt16LE(0) === 0 && data.readUInt16LE(2) === 1 && data.readUInt16LE(4) > 0
    : ext === ".webp" ? data.length >= 12 && data.toString("ascii", 0, 4) === "RIFF" && data.toString("ascii", 8, 12) === "WEBP"
    : ext === ".mp4" ? data.length >= 8 && data.toString("ascii", 4, 8) === "ftyp"
    : ext === ".webm" ? data.length >= 4 && data.readUInt32BE(0) === 0x1a45dfa3
    : ext === ".gif" ? data.length >= 10 && /^GIF8[79]a$/.test(data.toString("ascii", 0, 6)) && data.readUInt16LE(6) > 0 && data.readUInt16LE(8) > 0
    : true;
  if (!ok) problems.push(`${rel}: malformed ${ext.slice(1)} header`);
}

/** Audit the tracked docs-site tree against its configuration, page graph and generated media contract. */
export function auditDocsSite(root, options = {}) {
  const problems = [];
  const shots = options.shots ?? SHOTS;
  const clips = options.clips ?? CLIPS;
  const releaseAssets = options.releaseAssets ?? allAssetNames();
  const tracked = options.trackedFiles === undefined ? trackedFilesFromGit(root) : options.trackedFiles;
  const diskFiles = listDiskFiles(root);
  const diskSet = new Set(diskFiles);

  for (const rel of REQUIRED_FILES) {
    if (!fs.existsSync(absolute(root, rel))) problems.push(`missing required docs-site file: ${rel}`);
  }

  if (tracked) {
    const trackedSite = tracked.filter((rel) => rel === SITE || rel.startsWith(`${SITE}/`)).sort(compareCodeUnits);
    const trackedSet = new Set(trackedSite);
    for (const rel of trackedSite) if (!diskSet.has(rel)) problems.push(`${rel}: tracked in Git but missing on disk`);
    for (const rel of diskFiles) if (!trackedSet.has(rel)) problems.push(`${rel}: on disk but not tracked by Git`);
  }

  for (const rel of diskFiles) {
    const full = absolute(root, rel);
    if (fs.statSync(full).size === 0) {
      problems.push(`${rel}: empty file`);
      continue;
    }
    if (BINARY_EXTENSIONS.has(path.extname(rel).toLowerCase())) {
      verifyBinary(root, rel, problems);
    } else if (fs.readFileSync(full, "utf8").trim() === "") {
      problems.push(`${rel}: whitespace-only text file`);
    }
  }

  const gitignore = readTextIfExists(root, `${SITE}/.gitignore`) ?? "";
  for (const ignored of ["dist/", ".astro/", "node_modules/", ".env"]) {
    if (!gitignore.split("\n").map((line) => line.trim()).includes(ignored)) problems.push(`${SITE}/.gitignore: missing ${ignored}`);
  }

  const pkg = parseJson(root, `${SITE}/package.json`, problems);
  const lock = parseJson(root, `${SITE}/package-lock.json`, problems);
  if (pkg && lock) {
    if (pkg.private !== true) problems.push(`${SITE}/package.json: private must be true`);
    if (pkg.type !== "module") problems.push(`${SITE}/package.json: type must be module`);
    if (lock.lockfileVersion !== 3) problems.push(`${SITE}/package-lock.json: lockfileVersion must be 3`);
    if (lock.name !== pkg.name || lock.packages?.[""]?.name !== pkg.name) problems.push(`${SITE}/package-lock.json: package name differs from package.json`);
    if (lock.version !== pkg.version || lock.packages?.[""]?.version !== pkg.version) problems.push(`${SITE}/package-lock.json: root version differs from package.json`);
    const declared = Object.entries(pkg.devDependencies ?? {});
    const locked = Object.entries(lock.packages?.[""]?.devDependencies ?? {});
    if (declared.length === 0) problems.push(`${SITE}/package.json: devDependencies is empty`);
    if (JSON.stringify(declared) !== JSON.stringify(locked)) problems.push(`${SITE}/package-lock.json: root devDependencies differ from package.json`);
    for (const [name, range] of declared) {
      if (typeof range !== "string" || !range.trim()) problems.push(`${SITE}/package.json: empty dependency range for ${name}`);
      const entry = lock.packages?.[`node_modules/${name}`];
      if (!entry) problems.push(`${SITE}/package-lock.json: missing lock entry for ${name}`);
      else {
        if (!entry.version) problems.push(`${SITE}/package-lock.json: ${name} has no version`);
        if (!entry.resolved) problems.push(`${SITE}/package-lock.json: ${name} has no resolved URL`);
        if (!entry.integrity) problems.push(`${SITE}/package-lock.json: ${name} has no integrity hash`);
      }
    }
  }

  const tsconfig = parseJson(root, `${SITE}/tsconfig.json`, problems);
  if (tsconfig) {
    if (tsconfig.extends !== "astro/tsconfigs/strict") problems.push(`${SITE}/tsconfig.json: extends must be astro/tsconfigs/strict`);
    if (!Array.isArray(tsconfig.include) || !tsconfig.include.includes("**/*")) problems.push(`${SITE}/tsconfig.json: include must cover **/*`);
    if (!Array.isArray(tsconfig.exclude) || !tsconfig.exclude.includes("dist")) problems.push(`${SITE}/tsconfig.json: exclude must contain dist`);
  }

  const astroConfig = readTextIfExists(root, `${SITE}/astro.config.mjs`) ?? "";
  const siteOrigin = /const SITE_ORIGIN = "([^"]+)";/.exec(astroConfig)?.[1];
  const basePath = /const BASE_PATH = "([^"]+)";/.exec(astroConfig)?.[1];
  if (!siteOrigin || !/^https:\/\/[a-z0-9.-]+$/i.test(siteOrigin)) problems.push(`${SITE}/astro.config.mjs: SITE_ORIGIN is missing or invalid`);
  if (!basePath || !/^\/[A-Za-z0-9._/-]+$/.test(basePath) || basePath.endsWith("/")) problems.push(`${SITE}/astro.config.mjs: BASE_PATH must start with / and have no trailing slash`);
  if (!/^\s*site:\s*SITE_ORIGIN,\s*$/m.test(astroConfig)) problems.push(`${SITE}/astro.config.mjs: site must use SITE_ORIGIN`);
  if (!/^\s*base:\s*BASE_PATH,\s*$/m.test(astroConfig)) problems.push(`${SITE}/astro.config.mjs: base must use BASE_PATH`);
  for (const rel of extractQuoted(astroConfig, /"(\.\/src\/[^"]+)"/g)) {
    if (!resolveImport(`${SITE}/astro.config.mjs`, rel, root)) problems.push(`${SITE}/astro.config.mjs: referenced file ${rel} is missing`);
  }
  if (siteOrigin && basePath) {
    for (const asset of extractQuoted(astroConfig, /\$\{BASE_PATH\}(?:\/)?([A-Za-z0-9._/-]+)/g)) {
      if (!fs.existsSync(absolute(root, `${SITE}/public/${asset}`))) problems.push(`${SITE}/astro.config.mjs: public asset ${asset} is missing`);
    }
    for (const asset of extractQuoted(astroConfig, /\$\{SITE_URL\}\/([A-Za-z0-9._/-]+)/g)) {
      if (!fs.existsSync(absolute(root, `${SITE}/public/${asset}`))) problems.push(`${SITE}/astro.config.mjs: public asset ${asset} is missing`);
    }
    const expectedRobots = `Sitemap: ${siteOrigin}${basePath}/sitemap-index.xml`;
    const robots = readTextIfExists(root, `${SITE}/public/robots.txt`) ?? "";
    if (!robots.includes("User-agent: *") || !robots.includes(expectedRobots)) problems.push(`${SITE}/public/robots.txt: sitemap URL must be ${expectedRobots}`);
    const internalLinks = readTextIfExists(root, `${SITE}/src/integrations/internal-links.mjs`) ?? "";
    const internalOrigin = /export const SITE_ORIGIN = "([^"]+)";/.exec(internalLinks)?.[1];
    const internalBase = /export const SITE_BASE = "([^"]+)";/.exec(internalLinks)?.[1];
    if (internalOrigin !== siteOrigin || internalBase !== basePath) problems.push(`${SITE}/src/integrations/internal-links.mjs: SITE_ORIGIN/SITE_BASE differ from astro.config.mjs`);
    const jsonLd = readTextIfExists(root, `${SITE}/src/components/SiteJsonLd.astro`) ?? "";
    const siteUrl = /const SITE_URL = '([^']+)';/.exec(jsonLd)?.[1];
    if (siteUrl !== `${siteOrigin}${basePath}`) problems.push(`${SITE}/src/components/SiteJsonLd.astro: SITE_URL differs from astro.config.mjs`);
  }

  const contentConfig = readTextIfExists(root, `${SITE}/src/content.config.ts`) ?? "";
  if (!/docsLoader\(\)/.test(contentConfig) || !/docsSchema\(\)/.test(contentConfig)) problems.push(`${SITE}/src/content.config.ts: docs collection must use docsLoader and docsSchema`);
  if (!/i18nLoader\(\)/.test(contentConfig) || !/i18nSchema\(\)/.test(contentConfig)) problems.push(`${SITE}/src/content.config.ts: i18n collection must use i18nLoader and i18nSchema`);
  const enI18n = parseJson(root, `${SITE}/src/content/i18n/en.json`, problems);
  if (enI18n) {
    const expected = {
      "expressiveCode.copyButtonCopied": "Copied!",
      "expressiveCode.copyButtonTooltip": "Copy to clipboard",
      "expressiveCode.terminalWindowFallbackTitle": "Terminal window",
    };
    for (const [key, value] of Object.entries(expected)) {
      if (enI18n[key] !== value) problems.push(`${SITE}/src/content/i18n/en.json: ${key} must be ${JSON.stringify(value)}`);
    }
  }

  const srcDir = absolute(root, `${SITE}/src`);
  const sourceFiles = (fs.existsSync(srcDir) ? listFilesUnder(srcDir) : []).map((full) => toPosix(path.relative(root, full))).filter((rel) => /\.(astro|ts|mjs|mdx?)$/.test(rel));
  for (const rel of sourceFiles) {
    const text = fs.readFileSync(absolute(root, rel), "utf8").replaceAll("\r\n", "\n");
    for (const match of text.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)) {
      const specifier = match[1];
      if (!specifier.startsWith(".")) continue;
      if (!resolveImport(rel, specifier, root)) problems.push(`${rel}: import target ${specifier} is missing`);
    }
  }

  const navText = readTextIfExists(root, `${SITE}/src/data/nav.ts`) ?? "";
  const navLinks = [...navText.matchAll(/\{\s*slug:\s*'([^']+)',\s*label:\s*\{\s*ko:\s*'([^']*)',\s*en:\s*'([^']*)'\s*\},\s*icon:\s*'([^']*)'\s*\}/g)].map((match) => ({
    slug: match[1],
    ko: match[2],
    en: match[3],
    icon: match[4],
  }));
  const slugCount = [...navText.matchAll(/\bslug:\s*'/g)].length;
  if (navLinks.length === 0 || navLinks.length !== slugCount) problems.push(`${SITE}/src/data/nav.ts: malformed or partially parsed nav links (${navLinks.length}/${slugCount})`);
  const navSlugs = new Set();
  for (const link of navLinks) {
    if (navSlugs.has(link.slug)) problems.push(`${SITE}/src/data/nav.ts: duplicate slug ${link.slug}`);
    navSlugs.add(link.slug);
    if (!link.ko.trim() || !link.en.trim()) problems.push(`${SITE}/src/data/nav.ts: empty label for ${link.slug}`);
    if (!/^M[0-9.\sA-Za-z,-]*Z?$/.test(link.icon) || link.icon.length < 8) problems.push(`${SITE}/src/data/nav.ts: invalid icon path for ${link.slug}`);
  }
  const navGroups = [...navText.matchAll(/label:\s*\{\s*ko:\s*'([^']+)',\s*en:\s*'([^']+)'\s*\},\s*links:/g)];
  if (navGroups.length === 0) problems.push(`${SITE}/src/data/nav.ts: no nav groups parsed`);
  for (const group of navGroups) if (!group[1].trim() || !group[2].trim()) problems.push(`${SITE}/src/data/nav.ts: empty group label`);

  const formatsText = readTextIfExists(root, `${SITE}/src/data/formats.ts`) ?? "";
  const formatRows = [...formatsText.matchAll(/\{\s*name:\s*'([^']+)',\s*read:\s*'([^']+)',\s*write:\s*'([^']+)',\s*roundTrip:\s*'([^']+)',\s*note:\s*\{\s*ko:\s*'([^']*)',\s*en:\s*'([^']*)'\s*\}\s*\}/g)];
  if (formatRows.length === 0) problems.push(`${SITE}/src/data/formats.ts: no format rows parsed`);
  const formatNameCount = [...formatsText.matchAll(/\bname:\s*'/g)].length;
  if (formatRows.length !== formatNameCount) problems.push(`${SITE}/src/data/formats.ts: malformed or partially parsed format rows (${formatRows.length}/${formatNameCount})`);
  for (const row of formatRows) {
    const [name, read, write, roundTrip, ko, en] = row.slice(1);
    for (const [field, value] of [["read", read], ["write", write], ["roundTrip", roundTrip]]) {
      if (!SUPPORT_IDS.has(value)) problems.push(`${SITE}/src/data/formats.ts: unknown ${field} status ${value} for ${name}`);
    }
    if (!ko.trim() || !en.trim()) problems.push(`${SITE}/src/data/formats.ts: missing notes for ${name}`);
  }

  const rootPages = listMarkdownFiles(root, CONTENT).filter((rel) => !rel.startsWith(`${CONTENT}/en/`)).map((rel) => rel.slice(CONTENT.length + 1));
  const enPages = listMarkdownFiles(root, `${CONTENT}/en`).map((rel) => rel.slice(`${CONTENT}/en/`.length));
  const rootSet = new Set(rootPages);
  const enSet = new Set(enPages);
  for (const rel of rootPages) if (!enSet.has(rel)) problems.push(`${CONTENT}/en/${rel}: missing English counterpart`);
  for (const rel of enPages) if (!rootSet.has(rel)) problems.push(`${CONTENT}/${rel}: missing Korean counterpart`);
  const pageSlugs = new Set(rootPages.filter((rel) => !/^index\.mdx?$/.test(rel)).map((rel) => rel.replace(/\.mdx?$/, "")));
  for (const slug of navSlugs) if (!pageSlugs.has(slug)) problems.push(`${SITE}/src/data/nav.ts: nav page ${slug} is missing`);
  for (const slug of pageSlugs) if (!navSlugs.has(slug)) problems.push(`${CONTENT}/${slug}: orphan page is not listed in nav.ts`);

  const pageInfo = new Map();
  for (const rel of [...rootPages.map((page) => `${CONTENT}/${page}`), ...enPages.map((page) => `${CONTENT}/en/${page}`)]) {
    const content = readTextIfExists(root, rel) ?? "";
    const frontmatter = frontmatterOf(content);
    if (!frontmatter) {
      problems.push(`${rel}: missing YAML frontmatter`);
      pageInfo.set(rel, { headings: new Map(), landing: false });
      continue;
    }
    const seen = new Set();
    const fields = new Map();
    for (const { key, value } of frontmatter.entries) {
      if (seen.has(key)) problems.push(`${rel}: duplicate frontmatter key ${key}`);
      seen.add(key);
      fields.set(key, unquote(value));
    }
    for (const key of ["title", "description"]) {
      if (!fields.get(key)?.trim()) problems.push(`${rel}: frontmatter ${key} is missing or empty`);
    }
    if (frontmatter.body.trim() === "") problems.push(`${rel}: body is empty`);
    pageInfo.set(rel, { headings: collectHeadings(frontmatter.body), landing: fields.get("template") === "splash" });
  }

  const landingText = readTextIfExists(root, `${SITE}/src/components/Landing.astro`) ?? "";
  const landingIds = new Set(extractQuoted(landingText, /\bid="([^"]+)"/g));
  const contentPrefix = `${CONTENT}/`;
  const resolvePage = (sitePath) => {
    const trimmed = sitePath.replace(/^\/+|\/+$/g, "");
    if (trimmed === "" || trimmed === "en") return `${CONTENT}/${trimmed ? "en/" : ""}index.mdx`;
    const candidates = [
      `${CONTENT}/${trimmed}.md`,
      `${CONTENT}/${trimmed}.mdx`,
      `${CONTENT}/${trimmed}/index.md`,
      `${CONTENT}/${trimmed}/index.mdx`,
    ];
    return candidates.find((candidate) => fs.existsSync(absolute(root, candidate))) ?? null;
  };

  const sourceLinkCount = { value: 0 };
  for (const rel of sourceFiles.filter((file) => /\.mdx?$/.test(file))) {
    const full = absolute(root, rel);
    const content = fs.readFileSync(full, "utf8").replaceAll("\r\n", "\n");
    const frontmatter = frontmatterOf(content);
    const body = frontmatter ? frontmatter.body : content;
    const stripped = stripCodeForLinks(body);
    for (const match of stripped.matchAll(/!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      const rawTarget = match[1];
      if (/^(?:https?:|mailto:|tel:|data:)/i.test(rawTarget)) continue;
      if (rawTarget.startsWith("shot:")) {
        const id = rawTarget.slice(5);
        if (!shots.some((shot) => shot.id === id)) problems.push(`${rel}: shot:${id} is not in the site-media shot manifest`);
        continue;
      }
      if (rawTarget.startsWith("{")) continue;
      const [pathPart, rawFragment = ""] = rawTarget.split("#");
      let fragment = rawFragment;
      try {
        fragment = decodeURIComponent(rawFragment);
      } catch {
        problems.push(`${rel}: invalid percent-encoding in link ${rawTarget}`);
        continue;
      }
      sourceLinkCount.value += 1;
      if (pathPart === "") {
        if (!pageInfo.get(rel)?.headings.has(fragment) && !(pageInfo.get(rel)?.landing && landingIds.has(fragment))) {
          problems.push(`${rel}: missing fragment #${fragment} on the same page`);
        }
        continue;
      }
      if (!pathPart.startsWith("/")) {
        const targetRel = path.posix.normalize(path.posix.join(path.posix.dirname(rel), pathPart));
        if (!fs.existsSync(absolute(root, targetRel))) problems.push(`${rel}: relative link target ${pathPart} is missing`);
        continue;
      }
      const target = resolvePage(pathPart);
      if (!target) {
        problems.push(`${rel}: internal link page ${pathPart} is missing`);
        continue;
      }
      if (fragment === "") continue;
      const info = pageInfo.get(target);
      if (!info?.headings.has(fragment) && !(info?.landing && landingIds.has(fragment))) {
        problems.push(`${rel}: fragment #${fragment} is missing in ${target.slice(contentPrefix.length)}`);
      }
    }
    for (const match of stripped.matchAll(/<Clip\b[^>]*\bid="([^"]+)"/g)) {
      const id = match[1];
      if (!clips.some((clip) => clip.id === id)) problems.push(`${rel}: Clip id ${id} is not in the site-media clip manifest`);
    }
  }

  const expectedPublic = new Set(["robots.txt", "favicon.ico", "favicon.png", "og.png"]);
  const expectedShotFiles = [];
  for (const shot of shots) {
    for (const theme of ["light", "dark"]) {
      for (const ext of ["webp", "png"]) expectedShotFiles.push(`${SITE}/public/media/shots/${shot.id}-${theme}.${ext}`);
      expectedShotFiles.push(`${SITE}/public/media/shots/${shot.id}-${theme}-800.webp`);
    }
  }
  const expectedClipFiles = [];
  for (const clip of clips) {
    for (const stem of [clip.id, `${clip.id}-dark`]) {
      for (const ext of ["mp4", "webm", "webp"]) expectedClipFiles.push(`${SITE}/public/media/clips/${stem}.${ext}`);
    }
    if (clip.gifName) expectedClipFiles.push(`${SITE}/public/media/clips/${clip.gifName}`);
  }
  for (const rel of expectedShotFiles) if (!diskSet.has(rel)) problems.push(`${rel}: expected shot media file is missing`);
  for (const rel of expectedClipFiles) if (!diskSet.has(rel)) problems.push(`${rel}: expected clip media file is missing`);
  const actualShots = diskFiles.filter((rel) => rel.startsWith(`${SITE}/public/media/shots/`));
  const actualClips = diskFiles.filter((rel) => rel.startsWith(`${SITE}/public/media/clips/`));
  const expectedShotSet = new Set(expectedShotFiles);
  const expectedClipSet = new Set(expectedClipFiles);
  for (const rel of actualShots) if (!expectedShotSet.has(rel)) problems.push(`${rel}: orphan shot media file is not in the manifest`);
  for (const rel of actualClips) if (!expectedClipSet.has(rel)) problems.push(`${rel}: orphan clip media file is not in the manifest`);
  const actualPublicRoot = diskFiles.filter((rel) => rel.startsWith(`${SITE}/public/`) && !rel.includes("/media/")).map((rel) => rel.slice(`${SITE}/public/`.length));
  for (const rel of actualPublicRoot) if (!expectedPublic.has(rel)) problems.push(`${SITE}/public/${rel}: orphan public file`);
  for (const rel of expectedPublic) if (!diskSet.has(`${SITE}/public/${rel}`)) problems.push(`${SITE}/public/${rel}: public file is missing`);
  const assetFiles = diskFiles.filter((rel) => rel.startsWith(`${SITE}/src/assets/`));
  if (!assetFiles.includes(`${SITE}/src/assets/logo.png`)) problems.push(`${SITE}/src/assets/logo.png: asset is missing`);
  for (const rel of assetFiles) if (rel !== `${SITE}/src/assets/logo.png`) problems.push(`${rel}: orphan source asset`);

  const siteData = readTextIfExists(root, `${SITE}/src/data/site.ts`) ?? "";
  const releasesUrl = /const RELEASES_URL = `\$\{GITHUB_URL\}\/releases`;/.test(siteData);
  const latestUrl = /const LATEST = `\$\{RELEASES_URL\}\/latest\/download`;/.test(siteData);
  if (!releasesUrl || !latestUrl) problems.push(`${SITE}/src/data/site.ts: download URLs must derive from RELEASES_URL/latest/download`);
  const downloadNames = new Set(extractQuoted(siteData, /\$\{LATEST\}\/([^`'"\s]+)/g));
  const expectedDownloads = new Set([...releaseAssets, SUMS_FILE]);
  for (const name of expectedDownloads) if (!downloadNames.has(name)) problems.push(`${SITE}/src/data/site.ts: download URL for ${name} is missing`);
  for (const name of downloadNames) if (!expectedDownloads.has(name)) problems.push(`${SITE}/src/data/site.ts: download URL names unknown asset ${name}`);
  for (const locale of ["", "en/"]) {
    const rel = `${CONTENT}/${locale}getting-started/installation.md`;
    const text = readTextIfExists(root, rel);
    if (text === null) continue;
    for (const name of expectedDownloads) if (!text.includes(name)) problems.push(`${rel}: install table does not name ${name}`);
  }

  if (tracked) {
    const textFiles = tracked.filter((rel) => {
      const ext = path.extname(rel).toLowerCase();
      return rel.startsWith(`${SITE}/`) || [".md", ".mdx", ".astro", ".mjs", ".js", ".ts", ".json", ".yml", ".yaml", ".txt", ".toml"].includes(ext);
    });
    for (const rel of textFiles) {
      // Test files build synthetic docs-site fixtures under temp directories, and the policy log
      // records historical notes that are not runtime path references.
      if (/^scripts\/test-/.test(rel) || rel === "docs/policy-decisions.md") continue;
      const full = absolute(root, rel);
      if (!fs.existsSync(full)) continue;
      const text = fs.readFileSync(full, "utf8");
      for (const match of text.matchAll(/docs-site\/[A-Za-z0-9_./-]+/g)) {
        let target = match[0].replace(/[.,;:)]+$/g, "");
        if (target.endsWith("/") || /[*?{}]/.test(target)) continue;
        if (target.endsWith("/probe")) continue;
        if (!fs.existsSync(absolute(root, target))) problems.push(`${rel}: referenced path ${target} is missing`);
      }
    }
  }

  return {
    problems: [...new Set(problems)].sort(compareCodeUnits),
    summary: {
      trackedFiles: tracked ? tracked.filter((rel) => rel.startsWith(`${SITE}/`)).length : null,
      diskFiles: diskFiles.length,
      pages: rootPages.length + enPages.length,
      navLinks: navLinks.length,
      sourceLinks: sourceLinkCount.value,
      shots: shots.length,
      clips: clips.length,
      mediaFiles: actualShots.length + actualClips.length,
    },
  };
}

export function checkDocsSiteContract(root, options = {}) {
  return auditDocsSite(root, options).problems.map((problem) => `docs-site contract: ${problem}`);
}
