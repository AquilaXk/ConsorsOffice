// Shared reader of the design tokens in crates/consorsoffice-app/ui/tokens.css: token values, `var(--x)` chains and the
// px values a token prefix declares. The style guard, the dialog layout guard and the design document lint all read the same
// table, so a token value has one definition here.

import fs from "node:fs";
import { fileURLToPath } from "node:url";

const TOKENS_CSS_PATH = fileURLToPath(new URL("../crates/consorsoffice-app/ui/tokens.css", import.meta.url));
const TOKEN_DECLARATION = /(--[a-z0-9-]+)\s*:\s*([^;{}]+);/g;
const VAR_REFERENCE = /^var\(\s*(--[a-z0-9-]+)\s*\)$/;

/** First declaration of every custom property in `css` (the light theme of tokens.css), as `name -> raw value`. */
export function readTokenMap(css) {
  const clean = css.replaceAll(/\/\*[\s\S]*?\*\//g, "");
  const tokens = new Map();
  for (const match of clean.matchAll(TOKEN_DECLARATION)) {
    const [, name, raw] = match;
    if (!tokens.has(name)) tokens.set(name, raw.trim());
  }
  return tokens;
}

/** Resolves a token through `var(--x)` chains; returns undefined when the token or a reference is missing. */
export function resolveToken(tokens, name, seen = new Set()) {
  if (!tokens.has(name) || seen.has(name)) return undefined;
  seen.add(name);
  const value = tokens.get(name);
  const ref = VAR_REFERENCE.exec(value);
  if (ref) return resolveToken(tokens, ref[1], seen);
  if (value.includes("var(")) {
    let unresolved = false;
    const expanded = value.replaceAll(/var\(\s*(--[a-z0-9-]+)\s*\)/g, (_, token) => {
      const resolved = resolveToken(tokens, token, new Set(seen));
      if (resolved === undefined) unresolved = true;
      return resolved === undefined ? `var(${token})` : resolved;
    });
    return unresolved ? undefined : expanded;
  }
  return value;
}

/** The px number of a token, or undefined when it is not a plain px length. */
export function tokenPx(tokens, name) {
  const value = resolveToken(tokens, name);
  const match = /^(-?[\d.]+)px$/.exec(value ?? "");
  return match ? Number(match[1]) : undefined;
}

/** The px values of `--<prefix>*` tokens in `css`, ascending and unique. */
export function tokenSizes(prefix, css = fs.readFileSync(TOKENS_CSS_PATH, "utf8")) {
  const tokens = readTokenMap(css);
  const pattern = new RegExp(`^--${prefix}[a-z0-9-]*$`);
  const sizes = new Set();
  for (const name of tokens.keys()) {
    if (!pattern.test(name)) continue;
    const px = tokenPx(tokens, name);
    if (px !== undefined) sizes.add(px);
  }
  return [...sizes].sort((a, b) => a - b);
}

/** The markdown section starting at `heading` (`## ...`) up to the next heading of the same or higher level. */
export function markdownSection(markdown, headingPattern) {
  const lines = markdown.split("\n");
  const start = lines.findIndex((line) => headingPattern.test(line));
  if (start < 0) return "";
  const level = /^#+/.exec(lines[start])?.[0].length ?? 2;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    const match = /^(#+)\s/.exec(lines[i]);
    if (match && match[1].length <= level) {
      end = i;
      break;
    }
  }
  return lines.slice(start + 1, end).join("\n");
}

/** Rows of the first markdown table in `section`, each as trimmed cell strings. */
export function markdownTableRows(section) {
  const rows = [];
  for (const line of section.split("\n")) {
    if (!line.trim().startsWith("|")) continue;
    const cells = line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
    if (cells.every((cell) => /^:?-+:?$/.test(cell))) continue;
    rows.push(cells);
  }
  return rows;
}

const hexToRgb = (hex) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));

/**
 * The rules of docs/design-system.md that state token numbers: (1) every token in the 4-2 kit table and the 4-3
 * size table exists in tokens.css, (2) the px values of the 4-3 기준값/측정 columns and the 4-2 콤팩트 규격 column are
 * values of the tokens named on that row (the base control height 24px and font size 12px also count in 4-2), and
 * (3) the literal colours and rgb() readings on a 4-3 row match its colour tokens. Markdown rules and token CSS are
 * passed in, so the lint is a pure function.
 */
export function designDocViolations(markdown, tokensCss) {
  const tokens = readTokenMap(tokensCss);
  const out = [];
  const tokenNames = (text) => [...new Set([...text.matchAll(/`(--[a-z0-9-]+)`/g)].map((m) => m[1]))];
  const resolvedHexes = (names) => new Set(names.map((name) => resolveToken(tokens, name)).filter((value) => /^#[0-9a-f]{6}$/i.test(value ?? "")).map((value) => value.toLowerCase()));
  const baseHeight = tokenPx(tokens, "--control-height-sm");
  const baseFont = tokenPx(tokens, "--control-font-size");
  const sheetRow = tokenPx(tokens, "--sheet-row-height");
  const defaultPx = new Set([baseHeight, baseFont].filter((value) => value !== undefined));

  const section42 = markdownSection(markdown, /^## 4-2\./);
  for (const cells of markdownTableRows(section42)) {
    if (cells.length < 6 || !cells[0].startsWith("`.")) continue;
    const rowTokens = tokenNames(cells.join(" | "));
    for (const name of rowTokens) {
      if (!tokens.has(name)) out.push(`4-2 row ${cells[0]}: ${name} is missing from tokens.css`);
    }
    const values = new Set(rowTokens.map((name) => tokenPx(tokens, name)).filter((value) => value !== undefined));
    for (const match of cells[4].matchAll(/(\d+(?:\.\d+)?)px/g)) {
      const value = Number(match[1]);
      const isSheetRow = /(?:^|[,\s])행\s*\d+(?:\.\d+)?px/.test(cells[4]) && value === sheetRow;
      if (!values.has(value) && !defaultPx.has(value) && !isSheetRow) {
        out.push(`4-2 row ${cells[0]}: 콤팩트 규격 ${match[0]} is not a value of ${rowTokens.join(" ") || "a token"}`);
      }
    }
  }

  const section43 = markdownSection(markdown, /^## 4-3\./);
  for (const cells of markdownTableRows(section43)) {
    if (cells.length < 5 || cells[0] === "요소") continue;
    const rowTokens = tokenNames(cells.join(" | "));
    for (const name of rowTokens) {
      if (!tokens.has(name)) out.push(`4-3 row ${cells[0]}: ${name} is missing from tokens.css`);
    }
    if (rowTokens.length === 0) continue;
    const values = new Set(rowTokens.map((name) => tokenPx(tokens, name)).filter((value) => value !== undefined));
    for (const column of [2, 4]) {
      for (const match of cells[column].matchAll(/(\d+(?:\.\d+)?)px/g)) {
        const value = Number(match[1]);
        if (!values.has(value) && column === 2) {
          out.push(`4-3 row ${cells[0]}: 기준값 ${match[0]} is not a value of ${rowTokens.join(" ")}`);
        }
        if (!values.has(value) && column === 4 && ![...cells[2].matchAll(/(\d+(?:\.\d+)?)px/g)].some((m) => Number(m[1]) === value)) {
          out.push(`4-3 row ${cells[0]}: 측정 ${match[0]} does not match the token values`);
        }
      }
    }
    const hexes = resolvedHexes(rowTokens);
    if (hexes.size > 0) {
      for (const match of cells.slice(2).join(" | ").matchAll(/#[0-9a-f]{6}\b/gi)) {
        if (!hexes.has(match[0].toLowerCase())) out.push(`4-3 row ${cells[0]}: colour ${match[0]} is not a value of ${rowTokens.join(" ")}`);
      }
      const rgbs = new Set([...hexes].map((hex) => hexToRgb(hex).join(",")));
      for (const match of cells[4].matchAll(/rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/g)) {
        const key = [match[1], match[2], match[3]].map(Number).join(",");
        if (![...rgbs].some((rgb) => rgb.split(",").every((channel, index) => Math.abs(Number(channel) - Number(key.split(",")[index])) <= 1))) {
          out.push(`4-3 row ${cells[0]}: ${match[0]} is not a value of ${rowTokens.join(" ")}`);
        }
      }
    }
  }

  for (const match of markdown.matchAll(/`(--[a-z0-9-]+)`\((\d+(?:\.\d+)?)px\)/g)) {
    const px = tokenPx(tokens, match[1]);
    if (px !== undefined && px !== Number(match[2])) {
      out.push(`design-system.md: ${match[1]} is written ${match[2]}px but tokens.css has ${px}px`);
    }
  }
  return out;
}
