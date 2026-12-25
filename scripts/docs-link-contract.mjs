import fs from "node:fs";
import path from "node:path";

const EXTERNAL_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const FENCE_OPEN = /^\s{0,3}(`{3,}|~{3,})/;
const FENCE_CLOSE = /^\s{0,3}(`+|~+)\s*$/;

function isClosingFence(line, fence) {
  const match = FENCE_CLOSE.exec(line);
  return Boolean(match && match[1][0] === fence.marker && match[1].length >= fence.length);
}
const REFERENCE_DEFINITION = /^\s{0,3}\[([^\]]+)\]:\s*(.*)$/;
const HEADING = /^\s{0,3}(#{1,6})[ \t]+(.*?)[ \t]*$/;
const HTML_LINK = /<(a|img)\b[^>]*>/gi;
const HTML_ATTRIBUTE = /\b(href|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;

function compareCodeUnits(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function normalizeLabel(raw) {
  return raw.trim().replace(/\s+/g, " ").toLowerCase();
}

function stripInlineCode(line) {
  let result = "";
  let index = 0;
  while (index < line.length) {
    if (line[index] !== "`") {
      result += line[index];
      index += 1;
      continue;
    }
    let runLength = 1;
    while (line[index + runLength] === "`") runLength += 1;
    let close = -1;
    for (let cursor = index + runLength; cursor < line.length; ) {
      if (line[cursor] !== "`") {
        cursor += 1;
        continue;
      }
      let candidateLength = 1;
      while (line[cursor + candidateLength] === "`") candidateLength += 1;
      if (candidateLength === runLength) {
        close = cursor;
        break;
      }
      cursor += candidateLength;
    }
    if (close < 0) {
      result += line.slice(index, index + runLength);
      index += runLength;
      continue;
    }
    result += " ".repeat(close + runLength - index);
    index = close + runLength;
  }
  return result;
}

function findClosingBracket(line, openIndex) {
  let depth = 0;
  for (let index = openIndex; index < line.length; index += 1) {
    if (line[index] === "\\") {
      index += 1;
      continue;
    }
    if (line[index] === "[") depth += 1;
    else if (line[index] === "]") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function parseDestination(content) {
  const trimmed = content.trim();
  if (trimmed === "") return { problem: "empty link destination" };
  let destination = "";
  let rest = "";
  if (trimmed.startsWith("<")) {
    const closeAngle = trimmed.indexOf(">");
    if (closeAngle < 0) return { problem: "unclosed angle-bracket link destination" };
    destination = trimmed.slice(1, closeAngle);
    if (destination.trim() === "") return { problem: "empty link destination" };
    rest = trimmed.slice(closeAngle + 1).trim();
  } else {
    const match = trimmed.match(/^(\S+)(?:\s+([\s\S]+))?$/);
    destination = match[1];
    rest = (match[2] ?? "").trim();
  }
  if (rest !== "") {
    const validTitle = /^"(?:[^"\\]|\\.)*"$/.test(rest) || /^'(?:[^'\\]|\\.)*'$/.test(rest) || /^\((?:[^)\\]|\\.)*\)$/.test(rest);
    if (!validTitle) return { problem: "malformed link title" };
  }
  return { destination, rest };
}

function parseInlineLink(line, openParenIndex) {
  let depth = 1;
  let index = openParenIndex + 1;
  for (; index < line.length; index += 1) {
    if (line[index] === "\\") {
      index += 1;
      continue;
    }
    if (line[index] === "(") depth += 1;
    else if (line[index] === ")") {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  if (index >= line.length) return { problem: "unclosed link destination", end: line.length };
  const parsed = parseDestination(line.slice(openParenIndex + 1, index));
  if (parsed.problem) return { problem: parsed.problem, end: index + 1 };
  return { destination: parsed.destination, end: index + 1 };
}

/**
 * Converts a Markdown heading to the anchor rendered for it.
 * @param {string} rawHeading heading text without leading hashes
 */
export function githubHeadingSlug(rawHeading) {
  let text = String(rawHeading);
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
  text = text.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
  text = text.replace(/`+/g, "");
  text = text.replace(/<[^>]+>/g, "");
  text = text.replace(/[*~]/g, "");
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}_\- ]/gu, "")
    .replace(/ /g, "-");
}

/**
 * Heading anchors in one Markdown file, including the duplicate suffix a renderer adds.
 * @param {string} markdown
 */
export function markdownHeadingSlugs(markdown) {
  const slugs = new Set();
  const counts = new Map();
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
    const heading = line.match(HEADING);
    if (!heading) continue;
    const text = heading[2].replace(/[ \t]+#+[ \t]*$/, "");
    const base = githubHeadingSlug(text);
    const seen = counts.get(base) ?? 0;
    counts.set(base, seen + 1);
    slugs.add(seen === 0 ? base : `${base}-${seen}`);
  }
  return slugs;
}

function scanMarkdownFile(relPath, text) {
  const problems = [];
  const links = [];
  const references = [];
  const definitions = new Map();
  let fence = null;
  const lines = text.split(/\r?\n/);

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const rawLine = lines[lineIndex];
    const lineNumber = lineIndex + 1;
    if (fence) {
      if (isClosingFence(rawLine, fence)) fence = null;
      continue;
    }
    const open = rawLine.match(FENCE_OPEN);
    if (open) {
      fence = { marker: open[1][0], length: open[1].length };
      continue;
    }

    const line = stripInlineCode(rawLine);
    const definition = line.match(REFERENCE_DEFINITION);
    if (definition) {
      const label = normalizeLabel(definition[1]);
      const parsed = parseDestination(definition[2]);
      if (parsed.problem) {
        problems.push(`${relPath}:${lineNumber}: ${parsed.problem}`);
      } else if (definitions.has(label)) {
        problems.push(`${relPath}:${lineNumber}: duplicate reference label "${label}"`);
      } else {
        definitions.set(label, { line: lineNumber, target: parsed.destination });
        links.push({
          file: relPath,
          line: lineNumber,
          kind: "link",
          syntax: "reference-definition",
          raw: rawLine.trim(),
          target: parsed.destination,
          validate: true,
        });
      }
      continue;
    }

    const consumed = new Array(line.length).fill(false);
    const markConsumed = (start, end) => {
      for (let index = start; index < end && index < consumed.length; index += 1) consumed[index] = true;
    };

    let cursor = 0;
    while (cursor < line.length) {
      if (line[cursor] === "\\") {
        cursor += 2;
        continue;
      }
      const isImage = line[cursor] === "!" && line[cursor + 1] === "[";
      if (line[cursor] !== "[" && !isImage) {
        cursor += 1;
        continue;
      }
      const openBracket = isImage ? cursor + 1 : cursor;
      const closeBracket = findClosingBracket(line, openBracket);
      if (closeBracket < 0) {
        cursor += isImage ? 2 : 1;
        continue;
      }
      const next = line[closeBracket + 1];
      if (next === "(") {
        const parsed = parseInlineLink(line, closeBracket + 1);
        if (parsed.problem) {
          problems.push(`${relPath}:${lineNumber}: ${parsed.problem}`);
          markConsumed(cursor, parsed.end);
        } else {
          links.push({
            file: relPath,
            line: lineNumber,
            kind: isImage ? "image" : "link",
            syntax: "inline",
            raw: line.slice(cursor, parsed.end),
            target: parsed.destination,
            validate: true,
          });
          markConsumed(cursor, parsed.end);
        }
        cursor = parsed.end;
        continue;
      }
      if (next === "[") {
        const secondClose = findClosingBracket(line, closeBracket + 1);
        if (secondClose < 0) {
          problems.push(`${relPath}:${lineNumber}: unclosed reference link label`);
          markConsumed(cursor, line.length);
          cursor = line.length;
          continue;
        }
        const firstText = line.slice(openBracket + 1, closeBracket);
        const rawLabel = line.slice(closeBracket + 2, secondClose);
        const label = normalizeLabel(rawLabel === "" ? firstText : rawLabel);
        references.push({
          file: relPath,
          line: lineNumber,
          kind: isImage ? "image" : "link",
          raw: line.slice(cursor, secondClose + 1),
          label,
        });
        markConsumed(cursor, secondClose + 1);
        cursor = secondClose + 1;
        continue;
      }
      cursor = closeBracket + 1;
    }

    for (let index = 0; index < line.length - 1; index += 1) {
      if (consumed[index] || line[index] === "\\") continue;
      if ((line[index] === "]" && line[index + 1] === "(") || (line[index] === "]" && line[index + 1] === "[")) {
        problems.push(`${relPath}:${lineNumber}: malformed markdown link syntax`);
        break;
      }
    }

    for (const tag of line.matchAll(HTML_LINK)) {
      const name = tag[1].toLowerCase();
      const attribute = name === "img" ? "src" : "href";
      let found = false;
      for (const attr of tag[0].matchAll(HTML_ATTRIBUTE)) {
        if (attr[1].toLowerCase() !== attribute) continue;
        found = true;
        const value = attr[2] ?? attr[3] ?? attr[4] ?? "";
        links.push({
          file: relPath,
          line: lineNumber,
          kind: name === "img" ? "image" : "link",
          syntax: "html",
          raw: tag[0],
          target: value,
          validate: true,
        });
      }
      if (!found && name === "img") problems.push(`${relPath}:${lineNumber}: img tag is missing src`);
    }
  }

  for (const reference of references) {
    const definition = definitions.get(reference.label);
    if (!definition) {
      problems.push(`${relPath}:${reference.line}: undefined reference label "${reference.label}"`);
      continue;
    }
    links.push({
      file: relPath,
      line: reference.line,
      kind: reference.kind,
      syntax: "reference",
      raw: reference.raw,
      target: definition.target,
      validate: false,
    });
  }

  return { problems, links };
}

function listDocsMarkdown(root) {
  const docsRoot = path.join(root, "docs");
  if (!fs.existsSync(docsRoot)) return [];
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.endsWith(".md")) files.push(path.relative(root, full).replaceAll(path.sep, "/"));
    }
  };
  walk(docsRoot);
  return files.sort(compareCodeUnits);
}

function safeDecode(value) {
  try {
    return { value: decodeURIComponent(value) };
  } catch {
    return { problem: true };
  }
}

/**
 * Audits Markdown links, anchors and image paths under docs/.
 * @param {string} root repository root
 */
export function auditDocsLinks(root) {
  const rootAbs = path.resolve(root);
  const files = listDocsMarkdown(rootAbs);
  const problems = [];
  const links = [];
  const headingCache = new Map();

  if (files.length === 0) problems.push("docs/**/*.md: no markdown documents found");

  const slugsFor = (filePath) => {
    if (!headingCache.has(filePath)) {
      const text = fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8") : "";
      headingCache.set(filePath, markdownHeadingSlugs(text));
    }
    return headingCache.get(filePath);
  };

  for (const relPath of files) {
    const fullPath = path.join(rootAbs, relPath);
    const scanned = scanMarkdownFile(relPath, fs.readFileSync(fullPath, "utf8"));
    problems.push(...scanned.problems);

    for (const link of scanned.links) {
      links.push(link);
      if (!link.validate) continue;
      const rawTarget = link.target.trim();
      if (rawTarget === "") {
        problems.push(`${relPath}:${link.line}: empty link destination`);
        continue;
      }
      if (EXTERNAL_SCHEME.test(rawTarget) || rawTarget.startsWith("//")) continue;

      const hashIndex = rawTarget.indexOf("#");
      const rawPath = hashIndex >= 0 ? rawTarget.slice(0, hashIndex) : rawTarget;
      const rawFragment = hashIndex >= 0 ? rawTarget.slice(hashIndex + 1) : "";
      const decodedPath = safeDecode(rawPath);
      if (decodedPath.problem) {
        problems.push(`${relPath}:${link.line}: invalid percent-encoding in link target "${rawTarget}"`);
        continue;
      }
      const decodedFragment = rawFragment === "" ? { value: "" } : safeDecode(rawFragment);
      if (decodedFragment.problem) {
        problems.push(`${relPath}:${link.line}: invalid percent-encoding in link anchor "${rawTarget}"`);
        continue;
      }

      let targetAbs;
      if (decodedPath.value === "") targetAbs = fullPath;
      else if (decodedPath.value.startsWith("/")) targetAbs = path.resolve(rootAbs, decodedPath.value.slice(1));
      else targetAbs = path.resolve(path.dirname(fullPath), decodedPath.value);
      const relativeToRoot = path.relative(rootAbs, targetAbs);
      if (relativeToRoot === ".." || relativeToRoot.startsWith(`..${path.sep}`) || path.isAbsolute(relativeToRoot)) {
        problems.push(`${relPath}:${link.line}: link target escapes repository root "${rawTarget}"`);
        continue;
      }
      if (!fs.existsSync(targetAbs)) {
        problems.push(`${relPath}:${link.line}: missing ${link.kind} target "${rawTarget}"`);
        continue;
      }
      if (decodedFragment.value === "") continue;
      if (targetAbs.toLowerCase().endsWith(".md") && fs.statSync(targetAbs).isFile()) {
        const targetRel = relativeToRoot.replaceAll(path.sep, "/");
        if (!slugsFor(targetAbs).has(decodedFragment.value)) {
          problems.push(`${relPath}:${link.line}: missing anchor "#${decodedFragment.value}" in ${targetRel}`);
        }
      }
    }
  }

  return { files, links, problems };
}

export function checkDocsLinks(root) {
  return auditDocsLinks(root).problems;
}
