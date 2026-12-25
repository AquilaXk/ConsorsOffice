/**
 * Locale catalog key contract for the tracked JSON and TS locale sources.
 *
 * Checks key shape, string types, empty values, duplicate keys, placeholder templates, and
 * missing or extra keys across locale pairs. It also cross-checks the docs-site locale codes and
 * the pinned editor locale catalogs (when the sparse checkout is present) against their references.
 * Node built-in modules only.
 */

import fs from "node:fs";
import path from "node:path";

export const OVERRIDES_REL = "config/rhwp-studio-ko-overrides.json";
export const DOCS_NAV_REL = "docs-site/src/data/nav.ts";
export const DOCS_FORMATS_REL = "docs-site/src/data/formats.ts";
export const DOCS_ASTRO_CONFIG_REL = "docs-site/astro.config.mjs";
export const DOCS_CONTENT_CONFIG_REL = "docs-site/src/content.config.ts";
export const DOCS_I18N_DIR_REL = "docs-site/src/content/i18n";
export const UPSTREAM_LOCALES_REL = "third_party/rhwp/rhwp-studio/src/i18n/locales";
export const HWP_INDEX_REL = "apps/hwp-studio/index.html";
export const HWP_SRC_REL = "apps/hwp-studio/src";
export const UPSTREAM_CHECKOUT_SKIP_REASON = "third_party/rhwp is not checked out";

export const REQUIRED_LOCALE_FILES = [OVERRIDES_REL, DOCS_NAV_REL, DOCS_FORMATS_REL];

const KEY_RE = /^[A-Za-z0-9_]+(?:[.-][A-Za-z0-9_]+)*$/;
const LOCALE_RE = /^[a-z]{2}(?:-[A-Za-z]{2})?$/;
const PLACEHOLDER_RE = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g;
const QUOTED_LOCALE_KEY_RE = /^\s*"((?:[^"\\]|\\.)*)"\s*:\s*"((?:[^"\\]|\\.)*)"\s*,?\s*$/;

const compareCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readText(root, rel) {
  const full = path.join(root, ...rel.split("/"));
  if (!fs.existsSync(full) || !fs.statSync(full).isFile()) return null;
  return fs.readFileSync(full, "utf8").replaceAll("\r\n", "\n");
}

/** Placeholder names in a message template as a sorted multiset. */
export function extractPlaceholders(value) {
  return [...value.matchAll(PLACEHOLDER_RE)].map((match) => match[1]).sort(compareCodeUnits);
}

function validateTemplate(value, where, problems) {
  const stripped = value.replace(PLACEHOLDER_RE, "");
  if (stripped.includes("{") || stripped.includes("}")) {
    problems.push(`${where}: malformed placeholder in ${JSON.stringify(value)}`);
  }
}

export function samePlaceholders(left, right) {
  const a = extractPlaceholders(left);
  const b = extractPlaceholders(right);
  return a.length === b.length && a.every((name, index) => name === b[index]);
}

function validateCatalogEntries(entries, rel, problems) {
  if (entries.size === 0) {
    problems.push(`${rel}: catalog has no keys`);
    return;
  }
  for (const [key, value] of entries) {
    const where = `${rel}: key ${JSON.stringify(key)}`;
    if (!key.trim()) problems.push(`${rel}: empty key`);
    else if (!KEY_RE.test(key)) problems.push(`${where}: malformed key`);
    if (typeof value !== "string") {
      problems.push(`${where}: value must be a string`);
      continue;
    }
    if (!value.trim()) problems.push(`${where}: empty value`);
    validateTemplate(value, where, problems);
  }
}

/** Report duplicate keys that JSON.parse silently collapses. Assumes the text is valid JSON. */
function duplicateJsonKeys(text) {
  let index = 0;
  const duplicates = [];
  const skipWhitespace = () => {
    while (index < text.length && /\s/.test(text[index])) index += 1;
  };
  const readString = () => {
    const start = index;
    index += 1;
    while (index < text.length) {
      if (text[index] === "\\") index += 2;
      else if (text[index] === '"') {
        index += 1;
        return JSON.parse(text.slice(start, index));
      } else index += 1;
    }
    throw new Error("unterminated string");
  };
  const readValue = (keyPath) => {
    skipWhitespace();
    const ch = text[index];
    if (ch === '"') {
      readString();
    } else if (ch === "{") {
      index += 1;
      skipWhitespace();
      const seen = new Set();
      if (text[index] === "}") {
        index += 1;
        return;
      }
      for (;;) {
        skipWhitespace();
        if (text[index] !== '"') throw new Error("expected object key");
        const key = readString();
        const childPath = keyPath ? `${keyPath}.${key}` : key;
        if (seen.has(key)) duplicates.push(childPath);
        else seen.add(key);
        skipWhitespace();
        if (text[index] !== ":") throw new Error("expected colon");
        index += 1;
        readValue(childPath);
        skipWhitespace();
        if (text[index] === ",") {
          index += 1;
          continue;
        }
        if (text[index] === "}") {
          index += 1;
          return;
        }
        throw new Error("expected object separator");
      }
    } else if (ch === "[") {
      index += 1;
      skipWhitespace();
      if (text[index] === "]") {
        index += 1;
        return;
      }
      for (;;) {
        readValue(`${keyPath}[]`);
        skipWhitespace();
        if (text[index] === ",") {
          index += 1;
          continue;
        }
        if (text[index] === "]") {
          index += 1;
          return;
        }
        throw new Error("expected array separator");
      }
    } else {
      const literal = /^(?:true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(index));
      if (!literal) throw new Error("expected value");
      index += literal[0].length;
    }
  };
  readValue("");
  skipWhitespace();
  if (index !== text.length) throw new Error("trailing data");
  return duplicates;
}

export function parseJsonCatalog(text, rel, problems) {
  if (!text.trim()) {
    problems.push(`${rel}: empty file`);
    return null;
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    problems.push(`${rel}: invalid JSON (${error.message})`);
    return null;
  }
  if (!isPlainObject(parsed)) {
    problems.push(`${rel}: root must be a JSON object`);
    return null;
  }
  let duplicates = [];
  try {
    duplicates = duplicateJsonKeys(text);
  } catch (error) {
    problems.push(`${rel}: duplicate-key scan failed (${error.message})`);
  }
  for (const key of duplicates) problems.push(`${rel}: duplicate key ${JSON.stringify(key)}`);
  const entries = new Map(Object.entries(parsed));
  validateCatalogEntries(entries, rel, problems);
  return entries;
}

export function parseLocaleTsCatalog(text, rel, problems) {
  if (!text.trim()) {
    problems.push(`${rel}: empty file`);
    return new Map();
  }
  const entries = new Map();
  const seen = new Set();
  for (const line of text.split("\n")) {
    if (!/^\s*"/.test(line)) continue;
    const match = QUOTED_LOCALE_KEY_RE.exec(line);
    if (!match) {
      problems.push(`${rel}: malformed catalog line ${line.trim().slice(0, 80)}`);
      continue;
    }
    const key = JSON.parse(`"${match[1]}"`);
    const value = JSON.parse(`"${match[2]}"`);
    if (seen.has(key)) problems.push(`${rel}: duplicate key ${JSON.stringify(key)}`);
    seen.add(key);
    entries.set(key, value);
  }
  validateCatalogEntries(entries, rel, problems);
  return entries;
}

function skipQuoted(text, start, quote) {
  let index = start + 1;
  while (index < text.length) {
    if (text[index] === "\\") index += 2;
    else if (text[index] === quote) return index + 1;
    else index += 1;
  }
  return text.length;
}

function parseObjectEntries(body) {
  const entries = [];
  let index = 0;
  const skipWhitespace = () => {
    while (index < body.length && /\s/.test(body[index])) index += 1;
  };
  for (;;) {
    skipWhitespace();
    if (index >= body.length) return { entries, residual: "" };
    if (body[index] === "}") return { entries, residual: body.slice(index) };
    const keyMatch = /^([A-Za-z_$][A-Za-z0-9_$]*)/.exec(body.slice(index));
    if (!keyMatch) return { entries, residual: body.slice(index) };
    const key = keyMatch[1];
    index += key.length;
    skipWhitespace();
    if (body[index] !== ":") return { entries, residual: body.slice(index) };
    index += 1;
    skipWhitespace();
    const quote = body[index];
    if (quote !== "'" && quote !== '"') return { entries, residual: body.slice(index) };
    index += 1;
    let raw = "";
    while (index < body.length && body[index] !== quote) {
      if (body[index] === "\\") {
        raw += body[index] + (body[index + 1] ?? "");
        index += 2;
      } else raw += body[index++];
    }
    if (index >= body.length) return { entries, residual: body.slice(index) };
    index += 1;
    entries.push({ key, raw });
    skipWhitespace();
    if (index >= body.length) return { entries, residual: "" };
    if (body[index] === ",") {
      index += 1;
      continue;
    }
    return { entries, residual: body.slice(index) };
  }
}

function decodeJsString(raw) {
  const simple = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", v: "\v", "0": "\0" };
  let out = "";
  for (let index = 0; index < raw.length; index += 1) {
    const ch = raw[index];
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    const next = raw[index + 1];
    if (next === "u" && /^[0-9a-fA-F]{4}$/.test(raw.slice(index + 2, index + 6))) {
      out += String.fromCharCode(Number.parseInt(raw.slice(index + 2, index + 6), 16));
      index += 5;
    } else if (next === "x" && /^[0-9a-fA-F]{2}$/.test(raw.slice(index + 2, index + 4))) {
      out += String.fromCharCode(Number.parseInt(raw.slice(index + 2, index + 4), 16));
      index += 3;
    } else if (next && next in simple) {
      out += simple[next];
      index += 1;
    } else if (next !== undefined) {
      out += next;
      index += 1;
    }
  }
  return out;
}

/** Extract innermost object literals whose direct entries include locale keys. */
function bilingualObjects(text) {
  const found = [];
  const stack = [];
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index];
    if (ch === "/" && text[index + 1] === "/") {
      const end = text.indexOf("\n", index);
      index = end < 0 ? text.length : end;
      continue;
    }
    if (ch === "/" && text[index + 1] === "*") {
      const end = text.indexOf("*/", index + 2);
      index = end < 0 ? text.length : end + 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      index = skipQuoted(text, index, ch) - 1;
      continue;
    }
    if (ch === "{") stack.push(index);
    else if (ch === "}") {
      const start = stack.pop();
      if (start === undefined) continue;
      const body = text.slice(start + 1, index);
      if (!/\b(?:ko|en)\s*:/.test(body)) continue;
      found.push({ body, line: text.slice(0, start).split("\n").length });
    }
  }
  return found;
}

export function parseBilingualSource(text, rel, expectedLocales, problems, stats) {
  const parsed = bilingualObjects(text);
  for (const { body, line } of parsed) {
    const where = `${rel}:${line}`;
    const { entries, residual } = parseObjectEntries(body);
    if (!entries.some((entry) => entry.key === "ko" || entry.key === "en")) continue;
    if (residual.trim()) problems.push(`${where}: unparsed locale entry ${JSON.stringify(residual.trim().slice(0, 60))}`);
    const values = new Map();
    const seen = new Set();
    for (const entry of entries) {
      if (seen.has(entry.key)) problems.push(`${where}: duplicate key ${entry.key}`);
      seen.add(entry.key);
      values.set(entry.key, decodeJsString(entry.raw));
    }
    const keys = [...values.keys()].sort(compareCodeUnits);
    const expected = [...expectedLocales].sort(compareCodeUnits);
    const missing = expected.filter((locale) => !values.has(locale));
    const extra = keys.filter((key) => !expected.includes(key));
    if (missing.length) problems.push(`${where}: missing locale key(s) ${missing.join(", ")}`);
    if (extra.length) problems.push(`${where}: extra locale key(s) ${extra.join(", ")}`);
    for (const locale of expected) {
      if (!values.has(locale)) continue;
      const value = values.get(locale);
      if (!value.trim()) problems.push(`${where}: empty ${locale} value`);
      validateTemplate(value, `${where} ${locale}`, problems);
    }
    const present = expected.filter((locale) => values.has(locale));
    for (let index = 1; index < present.length; index += 1) {
      const left = present[0];
      const right = present[index];
      if (!samePlaceholders(values.get(left), values.get(right))) {
        problems.push(`${where}: placeholder mismatch between ${left} and ${right}`);
      }
    }
    if (stats) stats.bilingualObjects += 1;
  }
  return parsed.length;
}

function extractLangUnion(text, rel, problems) {
  const match = /export\s+type\s+Lang\s*=\s*([^;]+);/.exec(text);
  if (!match) {
    problems.push(`${rel}: missing exported Lang union`);
    return null;
  }
  const locales = [...match[1].matchAll(/['"]([^'"]+)['"]/g)].map((item) => item[1]);
  if (locales.length === 0) {
    problems.push(`${rel}: Lang union has no locale codes`);
    return null;
  }
  const unique = [...new Set(locales)];
  for (const locale of unique) if (!LOCALE_RE.test(locale)) problems.push(`${rel}: malformed Lang code ${locale}`);
  return unique;
}

function findLocaleBlock(text) {
  const match = /\blocales\s*:\s*\{/.exec(text);
  if (!match) return null;
  const start = match.index + match[0].length - 1;
  let depth = 0;
  for (let index = start; index < text.length; index += 1) {
    const ch = text[index];
    if (ch === "'" || ch === '"' || ch === "`") {
      index = skipQuoted(text, index, ch) - 1;
      continue;
    }
    if (ch === "/" && text[index + 1] === "/") {
      const end = text.indexOf("\n", index);
      index = end < 0 ? text.length : end;
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(start, index + 1);
    }
  }
  return null;
}

function configuredLocaleCodes(astroText, rel, problems) {
  const block = findLocaleBlock(astroText);
  if (!block) {
    problems.push(`${rel}: missing locales block`);
    return null;
  }
  const codes = [...block.matchAll(/\blang\s*:\s*["']([^"']+)["']/g)].map((match) => match[1]);
  if (codes.length === 0) {
    problems.push(`${rel}: locales block has no lang values`);
    return null;
  }
  const unique = [...new Set(codes)];
  for (const code of unique) if (!LOCALE_RE.test(code)) problems.push(`${rel}: malformed locale code ${code}`);
  return unique;
}

function compareLocalePair(left, right, leftRel, rightRel, problems) {
  const leftKeys = new Set(left.keys());
  const rightKeys = new Set(right.keys());
  for (const key of [...leftKeys].sort(compareCodeUnits)) {
    if (!rightKeys.has(key)) problems.push(`${rightRel}: missing key ${JSON.stringify(key)} present in ${leftRel}`);
  }
  for (const key of [...rightKeys].sort(compareCodeUnits)) {
    if (!leftKeys.has(key)) problems.push(`${rightRel}: extra key ${JSON.stringify(key)} absent from ${leftRel}`);
  }
  for (const key of [...leftKeys].sort(compareCodeUnits)) {
    if (!rightKeys.has(key)) continue;
    const leftValue = left.get(key);
    const rightValue = right.get(key);
    if (typeof leftValue !== "string" || typeof rightValue !== "string") continue;
    if (!samePlaceholders(leftValue, rightValue)) {
      problems.push(`${rightRel}: key ${JSON.stringify(key)} placeholder mismatch with ${leftRel}`);
    }
  }
}

function listFilesRecursive(dir, extension) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  const visit = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile() && entry.name.endsWith(extension)) out.push(full);
    }
  };
  visit(dir);
  return out.sort(compareCodeUnits);
}

function checkDocsSite(root, problems, summary) {
  const navRel = DOCS_NAV_REL;
  const formatsRel = DOCS_FORMATS_REL;
  const navText = readText(root, navRel);
  const formatsText = readText(root, formatsRel);
  let locales = null;
  if (navText === null) problems.push(`${navRel}: missing required locale file`);
  else if (!navText.trim()) problems.push(`${navRel}: empty file`);
  else {
    locales = extractLangUnion(navText, navRel, problems);
    if (locales) {
      summary.locales = locales;
      parseBilingualSource(navText, navRel, locales, problems, summary);
    }
  }
  if (formatsText === null) problems.push(`${formatsRel}: missing required locale file`);
  else if (!formatsText.trim()) problems.push(`${formatsRel}: empty file`);
  else {
    if (!/import\s+(?:type\s+)?\{\s*(?:type\s+)?Text\s*\}\s*from\s*['"]\.\/nav(?:\.ts)?['"]/.test(formatsText)) {
      problems.push(`${formatsRel}: must import Text from ./nav`);
    }
    if (locales) parseBilingualSource(formatsText, formatsRel, locales, problems, summary);
    else if (summary.bilingualObjects === 0) problems.push(`${formatsRel}: no bilingual Text entries parsed`);
  }

  const astroRel = DOCS_ASTRO_CONFIG_REL;
  const astroText = readText(root, astroRel);
  let configured = null;
  if (astroText === null) problems.push(`${astroRel}: missing locale configuration`);
  else if (!astroText.trim()) problems.push(`${astroRel}: empty file`);
  else configured = configuredLocaleCodes(astroText, astroRel, problems);
  summary.configuredLocales = configured ?? [];
  if (locales && configured) {
    for (const locale of locales) if (!configured.includes(locale)) problems.push(`${astroRel}: locale ${locale} from nav.ts Lang is not configured`);
    for (const locale of configured) if (!locales.includes(locale)) problems.push(`${navRel}: configured locale ${locale} is missing from Lang`);
  }

  const i18nDir = path.join(root, ...DOCS_I18N_DIR_REL.split("/"));
  if (fs.existsSync(i18nDir)) {
    const entries = fs.readdirSync(i18nDir, { withFileTypes: true }).sort((a, b) => compareCodeUnits(a.name, b.name));
    const catalogs = new Map();
    for (const entry of entries) {
      const rel = `${DOCS_I18N_DIR_REL}/${entry.name}`;
      if (!entry.isFile() || !entry.name.endsWith(".json")) {
        problems.push(`${rel}: unexpected non-locale entry in i18n directory`);
        continue;
      }
      const locale = entry.name.slice(0, -".json".length);
      if (!LOCALE_RE.test(locale)) problems.push(`${rel}: locale code is malformed`);
      else if (configured && !configured.includes(locale)) problems.push(`${rel}: orphan locale file for unconfigured locale ${locale}`);
      const text = readText(root, rel);
      const catalog = parseJsonCatalog(text ?? "", rel, problems);
      if (catalog) catalogs.set(locale, catalog);
      summary.i18nFiles.push(rel);
    }
    if (catalogs.size > 0) {
      const contentText = readText(root, DOCS_CONTENT_CONFIG_REL);
      if (contentText === null || !/i18nLoader\(\)/.test(contentText) || !/i18nSchema\(\)/.test(contentText)) {
        problems.push(`${DOCS_CONTENT_CONFIG_REL}: i18n catalogs exist but the i18n collection loader/schema is missing`);
      }
    }
    const localeList = [...catalogs.keys()].sort(compareCodeUnits);
    if (localeList.length > 1) {
      const first = localeList[0];
      for (const locale of localeList.slice(1)) {
        compareLocalePair(catalogs.get(first), catalogs.get(locale), `${DOCS_I18N_DIR_REL}/${first}.json`, `${DOCS_I18N_DIR_REL}/${locale}.json`, problems);
      }
    }
  }
}

function checkOverrides(root, problems, summary) {
  const text = readText(root, OVERRIDES_REL);
  if (text === null) {
    problems.push(`${OVERRIDES_REL}: missing required locale file`);
    return null;
  }
  if (!text.trim()) {
    problems.push(`${OVERRIDES_REL}: empty file`);
    return null;
  }
  const entries = parseJsonCatalog(text, OVERRIDES_REL, problems);
  if (entries) {
    summary.overrideKeys = entries.size;
    for (const key of entries.keys()) if (!KEY_RE.test(key)) problems.push(`${OVERRIDES_REL}: key ${JSON.stringify(key)} is malformed`);
  }
  return entries;
}

function checkUpstream(root, overrides, problems, summary) {
  const dir = path.join(root, ...UPSTREAM_LOCALES_REL.split("/"));
  const koPath = path.join(dir, "ko.ts");
  const enPath = path.join(dir, "en.ts");
  const hasKo = fs.existsSync(koPath);
  const hasEn = fs.existsSync(enPath);
  if (!hasKo && !hasEn) return false;
  summary.upstreamChecked = true;
  if (!hasKo) problems.push(`${UPSTREAM_LOCALES_REL}/ko.ts: missing upstream locale catalog`);
  if (!hasEn) problems.push(`${UPSTREAM_LOCALES_REL}/en.ts: missing upstream locale catalog`);
  if (!hasKo || !hasEn) return true;
  const koRel = `${UPSTREAM_LOCALES_REL}/ko.ts`;
  const enRel = `${UPSTREAM_LOCALES_REL}/en.ts`;
  const ko = parseLocaleTsCatalog(fs.readFileSync(koPath, "utf8").replaceAll("\r\n", "\n"), koRel, problems);
  const en = parseLocaleTsCatalog(fs.readFileSync(enPath, "utf8").replaceAll("\r\n", "\n"), enRel, problems);
  summary.upstreamKeys = ko.size;
  compareLocalePair(ko, en, koRel, enRel, problems);

  if (overrides) {
    for (const [key, value] of overrides) {
      const where = `${OVERRIDES_REL}: key ${JSON.stringify(key)}`;
      if (!ko.has(key)) problems.push(`${where}: missing from ${koRel}`);
      else if (typeof value === "string" && typeof ko.get(key) === "string" && !samePlaceholders(value, ko.get(key))) {
        problems.push(`${where}: placeholder mismatch with ${koRel}`);
      }
      if (!en.has(key)) problems.push(`${where}: missing from ${enRel}`);
      else if (typeof value === "string" && typeof en.get(key) === "string" && !samePlaceholders(value, en.get(key))) {
        problems.push(`${where}: placeholder mismatch with ${enRel}`);
      }
    }
  }

  const indexText = readText(root, HWP_INDEX_REL);
  if (indexText !== null) {
    const keys = new Set();
    for (const match of indexText.matchAll(/\bdata-i18n(?:-[a-z-]+)?\s*=\s*["']([^"']*)["']/g)) keys.add(match[1]);
    for (const key of [...keys].sort(compareCodeUnits)) {
      if (!key.trim()) problems.push(`${HWP_INDEX_REL}: empty data-i18n key`);
      else if (!ko.has(key)) problems.push(`${HWP_INDEX_REL}: data-i18n key ${JSON.stringify(key)} is missing from ${koRel}`);
    }
  }
  const srcDir = path.join(root, ...HWP_SRC_REL.split("/"));
  for (const file of listFilesRecursive(srcDir, ".ts")) {
    const rel = `${HWP_SRC_REL}/${path.relative(srcDir, file).split(path.sep).join("/")}`;
    const text = fs.readFileSync(file, "utf8").replaceAll("\r\n", "\n");
    if (!/from\s+['"](?:@\/i18n\/index|(?:\.\.?\/)+i18n\/index)(?:\.ts)?['"]/.test(text)) continue;
    for (const match of text.matchAll(/\bt\(\s*(['"])([^'"]+)\1/g)) {
      const key = match[2];
      if (!ko.has(key)) problems.push(`${rel}: t() key ${JSON.stringify(key)} is missing from ${koRel}`);
    }
  }
  return true;
}

export function auditI18nLocaleContract(root) {
  const problems = [];
  const summary = {
    requiredFiles: REQUIRED_LOCALE_FILES.length,
    bilingualObjects: 0,
    locales: [],
    configuredLocales: [],
    overrideKeys: 0,
    i18nFiles: [],
    upstreamChecked: false,
    upstreamKeys: 0,
  };
  checkDocsSite(root, problems, summary);
  const overrides = checkOverrides(root, problems, summary);
  checkUpstream(root, overrides, problems, summary);
  return { problems: [...new Set(problems)].sort(compareCodeUnits), summary };
}

export function checkI18nLocaleContract(root) {
  return auditI18nLocaleContract(root).problems;
}
