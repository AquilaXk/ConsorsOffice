import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { PARITY_APPS } from "./parity-summary-rule.mjs";

const DOCS = "docs";
const ALLOWED_SUBDIRS = new Set(["images", "media-src", "parity", "releases"]);
const REQUIRED_DOCS = [
  "docs/DEVELOPMENT.md",
  "docs/architecture.md",
  "docs/design-system.md",
  "docs/forecast-ets-cleanroom.md",
  "docs/format-support.md",
  "docs/keyboard-shortcuts.md",
  "docs/office-parity.md",
  "docs/performance.md",
  "docs/policy-decisions.md",
  "docs/product-spec.md",
  "docs/rhwp-integration-design.md",
  "docs/sheet-function-parity.md",
  "docs/media-src/README.md",
];
const RELEASE_NOTE_RE = /^docs\/releases\/v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?\.md$/;
const PARITY_FILES = new Set(PARITY_APPS.map(({ file }) => `docs/parity/${file}.md`));
// The design document quotes paths from the reference app and upstream checkout; they are not local files.
const EXTERNAL_DOC_PATHS = new Set(["docs/operations/RHWP_UPDATE.md"]);
// These pseudo-paths are fixtures used by tests that exercise path guards.
const TEST_FIXTURE_DOC_PATHS = new Set([
  "docs/a.md",
  "docs/other.md",
  "docs/old-hwp-host.md",
  "docs/pull_request_template.md",
]);
// The contract test file contains deliberately missing docs paths as temporary fixture strings.
const SELF_TEST_FILES = new Set(["scripts/test-docs-dir-contract.mjs"]);
const BINARY_EXTENSIONS = new Set([
  ".png", ".jpg", ".jpeg", ".webp", ".gif", ".ico", ".woff", ".woff2", ".ttf", ".otf",
  ".wasm", ".pdf", ".zip", ".docx", ".xlsx", ".pptx", ".hwp", ".hwpx", ".pages", ".bin",
  ".exe", ".dmg", ".deb", ".rpm", ".appimage", ".rlib", ".mp4", ".webm",
]);

const toPosix = (value) => value.split(path.sep).join("/");
const compareCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const absolute = (root, rel) => path.join(root, ...rel.split("/"));
const readTextIfExists = (root, rel) => {
  const full = absolute(root, rel);
  return fs.existsSync(full) ? fs.readFileSync(full, "utf8").replaceAll("\r\n", "\n") : null;
};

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

function listFilesUnder(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFilesUnder(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function listDiskFiles(root) {
  return listFilesUnder(absolute(root, DOCS))
    .map((full) => toPosix(path.relative(root, full)))
    .sort(compareCodeUnits);
}

function decodeUtf8(buffer) {
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(buffer) };
  } catch {
    return { text: null };
  }
}

function parseCsvRows(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  let sawQuote = false;
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index];
    if (quoted) {
      if (ch === '"') {
        if (text[index + 1] === '"') {
          cell += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"' && cell === "") {
      quoted = true;
      sawQuote = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
      sawQuote = false;
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      sawQuote = false;
    } else if (ch === "\r") {
      // CRLF is normalised when reading; skip the carriage return.
    } else {
      if (sawQuote && ch.trim() !== "") return { rows, problem: "unexpected characters after quoted CSV field" };
      cell += ch;
    }
  }
  if (quoted) return { rows, problem: "unterminated quoted CSV field" };
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return { rows };
}

function markdownFenceProblem(text) {
  let fence = null;
  let openLine = 0;
  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const match = /^\s*(`{3,}|~{3,})/.exec(lines[index]);
    if (!match) continue;
    const marker = match[1][0];
    if (!fence) {
      fence = marker;
      openLine = index + 1;
    } else if (fence === marker) {
      fence = null;
    }
  }
  return fence ? `unclosed fenced code block opened at line ${openLine}` : null;
}

function verifyTextFile(root, rel, ext, problems) {
  const full = absolute(root, rel);
  const buffer = fs.readFileSync(full);
  if (buffer.length === 0) {
    problems.push(`${rel}: empty file`);
    return null;
  }
  if (buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    problems.push(`${rel}: UTF-8 BOM is not allowed`);
  }
  if (buffer.includes(0)) {
    problems.push(`${rel}: contains NUL bytes`);
    return null;
  }
  const { text } = decodeUtf8(buffer);
  if (text === null) {
    problems.push(`${rel}: invalid UTF-8 text`);
    return null;
  }
  if (text.trim() === "") {
    problems.push(`${rel}: whitespace-only text file`);
    return null;
  }
  if (ext === ".md") {
    if (!rel.startsWith("docs/releases/") && !text.replaceAll("\r\n", "\n").startsWith("# ")) {
      problems.push(`${rel}: markdown document must start with an H1 heading`);
    }
    const fenceProblem = markdownFenceProblem(text);
    if (fenceProblem) problems.push(`${rel}: ${fenceProblem}`);
  } else if (ext === ".csv") {
    const { rows, problem } = parseCsvRows(text);
    if (problem) {
      problems.push(`${rel}: ${problem}`);
    } else if (rows.length < 2) {
      problems.push(`${rel}: CSV needs a header and at least one data row`);
    } else {
      const width = rows[0].length;
      if (width < 2) problems.push(`${rel}: CSV header needs at least two columns`);
      if (rows[0].some((cell) => cell.trim() === "")) problems.push(`${rel}: CSV header has an empty column name`);
      if (new Set(rows[0].map((cell) => cell.trim())).size !== width) problems.push(`${rel}: CSV header has duplicate column names`);
      for (let index = 1; index < rows.length; index += 1) {
        if (rows[index].length !== width) {
          problems.push(`${rel}:${index + 1}: CSV row has ${rows[index].length} columns, expected ${width}`);
        }
      }
    }
  } else if (ext === ".svg") {
    const trimmed = text.trim();
    if (!trimmed.startsWith("<svg") || !trimmed.endsWith("</svg>")) {
      problems.push(`${rel}: malformed SVG document`);
    }
  }
  return text;
}

function verifyReleaseNotes(root, diskFiles, problems) {
  const releases = diskFiles.filter((rel) => rel.startsWith("docs/releases/"));
  for (const rel of releases) {
    if (!RELEASE_NOTE_RE.test(rel)) {
      problems.push(`${rel}: release note name must match v<MAJOR>.<MINOR>.<PATCH>.md`);
      continue;
    }
    const text = readTextIfExists(root, rel);
    if (text === null) continue;
    const lines = text.split("\n");
    if ((lines.find((line) => line.trim() !== "") ?? "").trim() !== "## 변경 사항") {
      problems.push(`${rel}: release note must start with the "## 변경 사항" heading`);
    }
    for (const heading of ["## 변경 사항", "## Changes"]) {
      const start = lines.findIndex((line) => line.trim() === heading);
      if (start < 0) {
        problems.push(`${rel}: missing "${heading}" section`);
        continue;
      }
      let end = lines.length;
      for (let index = start + 1; index < lines.length; index += 1) {
        if (/^##\s/.test(lines[index])) {
          end = index;
          break;
        }
      }
      const section = lines.slice(start + 1, end);
      if (!section.some((line) => /^-\s+\S/.test(line.trim()))) {
        problems.push(`${rel}: "${heading}" section has no list item`);
      }
    }
  }
  return releases;
}

function verifyMediaManifest(root, diskFiles, problems) {
  const rel = "docs/media-src/README.md";
  const text = readTextIfExists(root, rel);
  if (text === null) return { listed: [], rel };
  const lines = text.split("\n");
  const header = lines.findIndex((line) => /^\|\s*파일\s*\|\s*쓰임\s*\|$/.test(line.trim()));
  if (header < 0) {
    problems.push(`${rel}: missing "| 파일 | 쓰임 |" manifest table`);
    return { listed: [], rel };
  }
  const listed = [];
  let inTable = false;
  for (let index = header; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (index === header) {
      inTable = true;
      continue;
    }
    if (!inTable) continue;
    if (!line.startsWith("|")) {
      if (line !== "") break;
      continue;
    }
    if (/^\|\s*:?-+/.test(line)) continue;
    const match = /^\|\s*`([^`]+)`\s*\|/.exec(line);
    if (!match) {
      problems.push(`${rel}:${index + 1}: manifest row must start with a backticked file name`);
      continue;
    }
    const name = match[1];
    if (name.includes("/") || name.includes("\\") || name === ".." || name === ".") {
      problems.push(`${rel}:${index + 1}: manifest entry must be a direct file name: ${name}`);
      continue;
    }
    if (listed.includes(name)) problems.push(`${rel}:${index + 1}: duplicate manifest entry: ${name}`);
    listed.push(name);
  }
  if (listed.length === 0) problems.push(`${rel}: manifest table lists no files`);

  const actual = diskFiles
    .filter((file) => file.startsWith("docs/media-src/") && file !== rel)
    .map((file) => file.slice("docs/media-src/".length));
  for (const name of listed) {
    if (!actual.includes(name)) problems.push(`${rel}: manifest entry ${name} is missing on disk`);
    else if (!fs.existsSync(absolute(root, `docs/media-src/${name}`))) problems.push(`${rel}: manifest entry ${name} is missing`);
  }
  for (const name of actual) {
    if (!listed.includes(name)) problems.push(`${rel}: media file ${name} is not listed in the manifest`);
  }
  return { listed, rel };
}

function verifyDocsTree(root, diskFiles, problems) {
  const rel = "docs/architecture.md";
  const text = readTextIfExists(root, rel);
  if (text === null) return;
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line.startsWith("├── docs/") || line.startsWith("└── docs/"));
  if (start < 0) {
    problems.push(`${rel}: missing docs/ directory tree block`);
    return;
  }
  const entries = [];
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (/^[├└]──\s/.test(line)) break;
    const match = /^│\s+[├└]──\s+([^\s#]+)/.exec(line);
    if (match) entries.push(match[1]);
  }
  if (entries.length === 0) {
    problems.push(`${rel}: docs/ directory tree block has no entries`);
    return;
  }
  const topFiles = diskFiles
    .filter((file) => file.startsWith("docs/") && !file.slice(DOCS.length + 1).includes("/"))
    .map((file) => file.slice(DOCS.length + 1));
  const topDirs = new Set(
    diskFiles
      .filter((file) => file.startsWith("docs/") && file.slice(DOCS.length + 1).includes("/"))
      .map((file) => file.slice(DOCS.length + 1).split("/")[0]),
  );
  for (const name of topFiles) {
    if (!entries.includes(name)) problems.push(`${rel}: docs/ directory tree omits ${name}`);
  }
  for (const name of topDirs) {
    if (!entries.includes(`${name}/`)) problems.push(`${rel}: docs/ directory tree omits ${name}/`);
  }
  for (const entry of entries) {
    if (entry.includes("..")) {
      problems.push(`${rel}: docs/ directory tree has an escaping entry ${entry}`);
    } else if (entry.endsWith("/")) {
      if (!topDirs.has(entry.slice(0, -1))) problems.push(`${rel}: docs/ directory tree lists missing directory ${entry}`);
    } else if (!topFiles.includes(entry)) {
      problems.push(`${rel}: docs/ directory tree lists missing file ${entry}`);
    }
  }
}

function markdownRelativeTargets(text) {
  const targets = [];
  let fence = null;
  for (const line of text.split("\n")) {
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!fence) fence = marker;
      else if (fence === marker) fence = null;
      continue;
    }
    if (fence) continue;
    const withoutInlineCode = line.replace(/`[^`]*`/g, "");
    for (const match of withoutInlineCode.matchAll(/\[[^\]]*\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)/g)) {
      targets.push(match[1]);
    }
    for (const match of withoutInlineCode.matchAll(/<img\b[^>]*\bsrc=["']([^"']+)["']/g)) {
      targets.push(match[1]);
    }
  }
  return targets;
}

function collectReferences(root, tracked, problems, manifest) {
  const referenced = new Map();
  const addReference = (target, from) => {
    if (!referenced.has(target)) referenced.set(target, new Set());
    referenced.get(target).add(from);
  };
  if (manifest) {
    for (const name of manifest.listed) {
      const target = `docs/media-src/${name}`;
      if (fs.existsSync(absolute(root, target))) addReference(target, manifest.rel);
    }
  }
  for (const rel of tracked) {
    if (rel === "docs/policy-decisions.md" || /^scripts\/test-/.test(rel)) continue;
    if (BINARY_EXTENSIONS.has(path.extname(rel).toLowerCase())) continue;
    const full = absolute(root, rel);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) continue;
    const buffer = fs.readFileSync(full);
    if (buffer.length === 0 || buffer.includes(0)) continue;
    const { text } = decodeUtf8(buffer);
    if (text === null) continue;

    const tokenRe = /(?<![A-Za-z0-9_./:-])docs\/[A-Za-z0-9._/-]+/g;
    let match;
    while ((match = tokenRe.exec(text)) !== null) {
      const raw = match[0];
      const after = text[match.index + raw.length] ?? "";
      if (/[$<{*]/.test(after)) continue;
      const target = raw.replace(/[.,;:)\]}"']+$/g, "");
      if (!/\.(?:md|svg|csv)$/i.test(target)) continue;
      if (fs.existsSync(absolute(root, target)) && fs.statSync(absolute(root, target)).isFile()) {
        if (rel !== target) addReference(target, rel);
      } else if (EXTERNAL_DOC_PATHS.has(target) || TEST_FIXTURE_DOC_PATHS.has(target)) {
        continue;
      } else {
        problems.push(`${rel}: referenced docs path ${target} is missing`);
      }
    }

    if (rel.endsWith(".md")) {
      for (const rawTarget of markdownRelativeTargets(text)) {
        if (/^(?:https?:|mailto:|#)/i.test(rawTarget)) continue;
        const withoutFragment = rawTarget.split("#")[0];
        if (!withoutFragment) continue;
        const resolved = withoutFragment.startsWith("/")
          ? path.posix.normalize(withoutFragment.slice(1))
          : path.posix.normalize(path.posix.join(path.posix.dirname(rel), withoutFragment));
        if (!resolved.startsWith("docs/")) continue;
        if (fs.existsSync(absolute(root, resolved)) && fs.statSync(absolute(root, resolved)).isFile()) {
          if (rel !== resolved) addReference(resolved, rel);
        }
      }
    }
  }
  return referenced;
}

/** Audit the tracked docs directory against its layout, manifest, index and reference contract. */
export function auditDocsDir(root, options = {}) {
  const problems = [];
  const tracked = Array.isArray(options.trackedFiles) ? [...options.trackedFiles] : trackedFilesFromGit(root);
  const diskFiles = listDiskFiles(root);
  const diskSet = new Set(diskFiles);

  for (const rel of REQUIRED_DOCS) {
    if (!diskSet.has(rel)) problems.push(`missing required docs file: ${rel}`);
  }

  if (tracked) {
    const trackedDocs = tracked.filter((rel) => rel.startsWith("docs/")).sort(compareCodeUnits);
    const trackedSet = new Set(trackedDocs);
    for (const rel of trackedDocs) {
      if (!diskSet.has(rel)) problems.push(`${rel}: tracked in Git but missing on disk`);
    }
    for (const rel of diskFiles) {
      if (!trackedSet.has(rel)) problems.push(`${rel}: on disk but not tracked by Git`);
    }
  }

  const docsDir = absolute(root, DOCS);
  if (fs.existsSync(docsDir)) {
    for (const entry of fs.readdirSync(docsDir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!ALLOWED_SUBDIRS.has(entry.name)) problems.push(`docs/${entry.name}: unexpected docs subdirectory`);
      } else if (!entry.name.endsWith(".md")) {
        problems.push(`docs/${entry.name}: top-level docs file must be markdown`);
      }
    }
  }

  const markdownFiles = [];
  for (const rel of diskFiles) {
    const full = absolute(root, rel);
    if (!fs.statSync(full).isFile()) continue;
    const ext = path.extname(rel).toLowerCase();
    if (fs.statSync(full).size === 0) {
      problems.push(`${rel}: empty file`);
      continue;
    }
    if (ext === ".md") markdownFiles.push(rel);
    if (rel.startsWith("docs/images/") && ext !== ".svg") problems.push(`${rel}: docs images must be SVG`);
    if (rel.startsWith("docs/parity/") && ext !== ".md") problems.push(`${rel}: parity documents must be markdown`);
    if (rel.startsWith("docs/releases/") && ext !== ".md") problems.push(`${rel}: release notes must be markdown`);
    if (rel.startsWith("docs/media-src/") && rel !== "docs/media-src/README.md" && ext !== ".md" && ext !== ".csv") {
      problems.push(`${rel}: media source samples must be markdown or CSV`);
    }
    verifyTextFile(root, rel, ext, problems);
  }

  for (const rel of diskFiles.filter((file) => file.startsWith("docs/parity/"))) {
    if (!PARITY_FILES.has(rel)) problems.push(`${rel}: orphan parity document is not in PARITY_APPS`);
  }

  const releases = verifyReleaseNotes(root, diskFiles, problems);
  const manifest = verifyMediaManifest(root, diskFiles, problems);
  verifyDocsTree(root, diskFiles, problems);
  const referenced = collectReferences(root, tracked ?? diskFiles, problems, manifest);

  let orphanDocuments = 0;
  for (const rel of diskFiles) {
    if (path.basename(rel) === "README.md") continue;
    if (RELEASE_NOTE_RE.test(rel)) continue;
    const referrers = [...(referenced.get(rel) ?? [])].filter((from) => from !== rel);
    if (referrers.length === 0) {
      orphanDocuments += 1;
      problems.push(`${rel}: orphan document is not referenced by any tracked file`);
    }
  }

  return {
    summary: {
      trackedFiles: tracked ? tracked.filter((rel) => rel.startsWith("docs/")).length : 0,
      diskFiles: diskFiles.length,
      markdownFiles: markdownFiles.length,
      releaseNotes: releases.length,
      mediaFiles: manifest.listed.length,
      imageFiles: diskFiles.filter((rel) => rel.startsWith("docs/images/")).length,
      parityFiles: diskFiles.filter((rel) => rel.startsWith("docs/parity/")).length,
      referenceCount: referenced.size,
      orphanDocuments,
    },
    problems,
  };
}

export function checkDocsDir(root) {
  return auditDocsDir(root).problems;
}
