// Key-level overrides of the upstream ko locale catalog. The vite build rewrites the value of each
// listed key in locales/ko.ts, so the locale file itself is never forked. A key that is missing or
// appears twice fails the build.
import fs from "node:fs";
import path from "node:path";

export const KO_OVERRIDES_PATH = "config/rhwp-studio-ko-overrides.json";

export function readKoOverrides(repo) {
  return JSON.parse(fs.readFileSync(path.join(repo, KO_OVERRIDES_PATH), "utf8"));
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function placeholderNames(value) {
  return [...String(value).matchAll(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g)]
    .map((match) => match[1])
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function samePlaceholderNames(left, right) {
  const a = placeholderNames(left);
  const b = placeholderNames(right);
  return a.length === b.length && a.every((name, index) => name === b[index]);
}

export function applyKoOverrides(code, overrides) {
  let out = code;
  for (const [key, value] of Object.entries(overrides)) {
    const line = new RegExp(`^(\\s*${escapeRegExp(JSON.stringify(key))}:\\s*)("(?:[^"\\\\]|\\\\.)*")`, "gm");
    const matches = [...out.matchAll(line)];
    if (matches.length !== 1) throw new Error(`ko override key ${key} matched ${matches.length} times in the upstream catalog`);
    const previous = JSON.parse(matches[0][2]);
    if (!samePlaceholderNames(previous, value)) {
      throw new Error(`ko override key ${key} changes placeholders in the upstream catalog`);
    }
    out = out.replace(line, (_all, head) => `${head}${JSON.stringify(value)}`);
  }
  return out;
}
