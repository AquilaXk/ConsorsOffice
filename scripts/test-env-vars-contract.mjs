import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { GUARD_TESTS } from "./ci-select-scope.mjs";
import { readText } from "./test-support/read-text.mjs";

// Environment variable contract: every variable read by source, scripts, tests, workflows or actions
// must be documented in docs/environment-variables.md with default/required status, and every
// documented row must still have a reader. Secret names are listed with empty values in .env.example;
// values never belong in the repository.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DOC_REL = "docs/environment-variables.md";
const EXAMPLE_REL = ".env.example";
const SELF_REL = "scripts/test-env-vars-contract.mjs";
const DOC_PATH = path.join(REPO, DOC_REL);
const EXAMPLE_PATH = path.join(REPO, EXAMPLE_REL);

const CATEGORIES = new Set(["런타임", "정책", "Linux", "빌드", "테스트", "CI", "내부", "표준", "비밀"]);
const REQUIRED_VALUES = new Set(["예", "아니오", "조건부"]);
const SECRET_ENV_NAMES = [
  "APPLE_API_ISSUER",
  "APPLE_API_KEY",
  "APPLE_API_KEY_ID",
  "APPLE_CERTIFICATE",
  "APPLE_CERTIFICATE_PASSWORD",
  "APPLE_SIGNING_IDENTITY",
  "APPLE_TEAM_ID",
  "CI_ALERT_WEBHOOK_URL",
  "COPILOT_EVAL_API_KEY",
  "GEMINI_API_KEY",
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "GOOGLE_AI_API_KEY",
  "GOOGLE_API_KEY",
  "SONAR_TOKEN",
  "TAURI_SIGNING_PRIVATE_KEY",
  "TAURI_SIGNING_PRIVATE_KEY_PASSWORD",
];
// Cargo and rustc inject these build metadata variables; they are not project configuration.
const TOOLCHAIN_ENV = new Set([
  "CARGO_BIN_EXE_ConsorsOffice",
  "CARGO_BIN_EXE_consorsoffice-app",
  "CARGO_FEATURE_EMBED_HWP_STUDIO",
  "CARGO_FEATURE_EMBED_WEBUI",
  "CARGO_MANIFEST_DIR",
  "CARGO_PKG_VERSION",
  "OUT_DIR",
]);
const DEFAULT_LITERALS = [
  { name: "RETRY_BASE_DELAY_MS", source: "scripts/retry-on-download-failure.mjs", sourceNeedle: "15_000", docNeedle: "15000" },
  { name: "BENCH_CDP_TIMEOUT_MS", source: "scripts/bench-webui-support.mjs", sourceNeedle: "120000", docNeedle: "120000" },
  { name: "EO_GEMINI_MODEL", source: "scripts/site-media/copilot-bridge.mjs", sourceNeedle: "gemini-3-flash-preview", docNeedle: "gemini-3-flash-preview" },
  { name: "MACOSX_DEPLOYMENT_TARGET", source: "scripts/quicklook-config.mjs", sourceNeedle: "12.0", docNeedle: "12.0" },
];

function walk(dir, predicate, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", "vendor", "third_party", "target", ".git"].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, predicate, out);
    else if (predicate(full)) out.push(full);
  }
  return out;
}

const sorted = (values) => [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

/** Maps every environment variable name found in the repository to evidence labels where it is read or declared. */
export function collectEnvUsage(root = REPO) {
  const usage = new Map();
  const add = (name, evidence) => {
    if (!name) return;
    if (!usage.has(name)) usage.set(name, new Set());
    usage.get(name).add(evidence);
  };

  const scriptFiles = walk(path.join(root, "scripts"), (file) => /\.(?:mjs|js)$/.test(file))
    .filter((file) => path.relative(root, file).split(path.sep).join("/") !== SELF_REL);
  const appConfigFiles = [
    path.join(root, "apps/hwp-studio/vite.config.ts"),
    path.join(root, "apps/hwp-studio/vite.candidate.config.ts"),
  ].filter((file) => fs.existsSync(file));
  const jsFiles = [...scriptFiles, ...appConfigFiles];
  for (const file of jsFiles) {
    const text = readText(file);
    const relative = path.relative(root, file).split(path.sep).join("/");
    const isTest = /^scripts\/test-/.test(relative);
    for (const match of text.matchAll(/process\.env\.([A-Za-z_][A-Za-z0-9_]*)/g)) add(match[1], `js:${relative}`);
    for (const match of text.matchAll(/process\.env\[\s*["']([A-Za-z_][A-Za-z0-9_]*)["']\s*\]/g)) add(match[1], `js:${relative}`);
    if (!isTest) {
      for (const match of text.matchAll(/\benv\.([A-Z][A-Za-z0-9_]*)/g)) add(match[1], `js:${relative}`);
      for (const match of text.matchAll(/\benv\[\s*["']([A-Za-z_][A-Za-z0-9_]*)["']\s*\]/g)) add(match[1], `js:${relative}`);
      for (const match of text.matchAll(/const\s+[A-Z0-9_]*_ENV\s*=\s*["']([A-Z][A-Za-z0-9_]+)["']/g)) add(match[1], `js:${relative}`);
      for (const match of text.matchAll(/const\s+KEY_ENV_NAMES\s*=\s*\[([^\]]*)\]/g)) {
        for (const name of match[1].matchAll(/["']([A-Z][A-Z0-9_]+)["']/g)) add(name[1], `js:${relative}`);
      }
      for (const match of text.matchAll(/const\s+WEBKIT_WASM_JSC_ENV\s*=\s*Object\.freeze\(\{([\s\S]*?)\}\)/g)) {
        for (const name of match[1].matchAll(/\b(JSC_[A-Za-z0-9_]+)\s*:/g)) add(name[1], `js:${relative}`);
      }
      for (const match of text.matchAll(/requireAbsolutePath\(\s*["']([A-Z][A-Z0-9_]+)["']\s*\)/g)) add(match[1], `js:${relative}`);
      for (const match of text.matchAll(/\btool\([^)]*["']([A-Z][A-Z0-9_]+)["']/g)) add(match[1], `js:${relative}`);
      for (const match of text.matchAll(/\b(CONSORSOFFICE_BENCH_[A-Z0-9_]+|EO_RHWP_CANDIDATE_[A-Z0-9_]+|TAURI_WEBVIEW_AUTOMATION|npm_config_(?:audit|fund)|LC_ALL|LANG)\b/g)) {
        add(match[1], `js:${relative}`);
      }
    }
  }

  const rustFiles = [
    ...walk(path.join(root, "crates"), (file) => file.endsWith(".rs")),
    ...walk(path.join(root, "apps"), (file) => file.endsWith(".rs")),
  ];
  for (const file of rustFiles) {
    const text = readText(file);
    const relative = path.relative(root, file).split(path.sep).join("/");
    const hasEnvAccess = /env::var|env::var_os|env::set_var/.test(text);
    for (const match of text.matchAll(/(?:std::)?env::var(?:_os)?\(\s*"([A-Za-z_][A-Za-z0-9_]*)"/g)) {
      if (!TOOLCHAIN_ENV.has(match[1])) add(match[1], `rs:${relative}`);
    }
    for (const match of text.matchAll(/\b(?:_?option_)?env!\(\s*"([A-Za-z_][A-Za-z0-9_]*)"/g)) {
      if (!TOOLCHAIN_ENV.has(match[1])) add(match[1], `rs:${relative}`);
    }
    if (!hasEnvAccess) continue;
    for (const match of text.matchAll(/\bget\(\s*"([A-Za-z_][A-Za-z0-9_]*)"\s*\)/g)) add(match[1], `rs:${relative}`);
    for (const match of text.matchAll(/\b(?:env_var_is_nonempty|env_im_module)\(\s*"([A-Za-z_][A-Za-z0-9_]*)"\s*\)/g)) add(match[1], `rs:${relative}`);
    for (const match of text.matchAll(/const\s+ENV_[A-Z0-9_]+:\s*&str\s*=\s*"([A-Za-z_][A-Za-z0-9_]*)"/g)) add(match[1], `rs:${relative}`);
    for (const match of text.matchAll(/(?:GTK_IM_MODULE_FALLBACK_ENV|WEBKIT_GRAPHICS_FALLBACK_ENV)[^=]*=\s*&\[([\s\S]*?)\];/g)) {
      for (const name of match[1].matchAll(/"([A-Z][A-Z0-9_]+)"/g)) add(name[1], `rs:${relative}`);
    }
  }

  const yamlFiles = [
    ...walk(path.join(root, ".github/workflows"), (file) => /\.ya?ml$/.test(file)),
    ...walk(path.join(root, ".github/actions"), (file) => /\.ya?ml$/.test(file)),
  ];
  for (const file of yamlFiles) {
    const text = readText(file);
    const relative = path.relative(root, file).split(path.sep).join("/");
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      const block = /^(\s*)env:\s*$/.exec(lines[i]);
      if (!block) continue;
      const baseIndent = block[1].length;
      for (let j = i + 1; j < lines.length; j += 1) {
        const line = lines[j];
        if (line.trim() === "" || line.trim().startsWith("#")) continue;
        const indent = line.search(/\S/);
        if (indent <= baseIndent) break;
        const key = /^\s*([A-Za-z_][A-Za-z0-9_]*):/.exec(line);
        if (key) add(key[1], `workflow-env:${relative}`);
      }
    }
    for (const match of text.matchAll(/\$\{\{\s*env\.([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g)) add(match[1], `workflow-expr:${relative}`);
    for (const match of text.matchAll(/secrets\.([A-Za-z_][A-Za-z0-9_]*)/g)) add(match[1], `secret:${relative}`);
    for (const match of text.matchAll(/\$env:([A-Za-z_][A-Za-z0-9_]*)/g)) add(match[1], `workflow-ps:${relative}`);
    for (const match of text.matchAll(/\$\{?(GITHUB_[A-Z_]+|RUNNER_[A-Z_]+|CI)\b/g)) add(match[1], `workflow-std:${relative}`);
    for (const match of text.matchAll(/(?:echo|printf)[^\n]*["']([A-Z][A-Z0-9_]+)=[^\n]*>>\s*"?\$GITHUB_ENV/g)) add(match[1], `workflow-env-write:${relative}`);
    for (const match of text.matchAll(/Add-Content[^\n]*GITHUB_ENV[^\n]*["']([A-Z][A-Z0-9_]+)=/g)) add(match[1], `workflow-env-write:${relative}`);
  }

  const ps1Files = walk(path.join(root, "scripts"), (file) => file.endsWith(".ps1"));
  for (const file of ps1Files) {
    const text = readText(file);
    const relative = path.relative(root, file).split(path.sep).join("/");
    for (const match of text.matchAll(/\$env:([A-Za-z_][A-Za-z0-9_]*)/g)) add(match[1], `ps1:${relative}`);
    for (const match of text.matchAll(/GITHUB_ENV[^\n]*["']([A-Z][A-Z0-9_]+)=/g)) add(match[1], `ps1-write:${relative}`);
  }

  return usage;
}

function parseDoc(text) {
  const rows = [];
  for (const line of text.split("\n")) {
    if (!line.startsWith("|")) continue;
    const cells = line.split("|").map((cell) => cell.trim());
    if (cells.length !== 8 || cells[0] !== "" || cells[7] !== "") continue;
    const [, nameCell, category, defaultValue, required, purpose, source] = cells;
    const nameMatch = /^`([A-Za-z_][A-Za-z0-9_]*)`$/.exec(nameCell);
    if (!nameMatch) continue;
    rows.push({ name: nameMatch[1], category, defaultValue, required, purpose, source });
  }
  return rows;
}

function parseExample(text) {
  const keys = [];
  const problems = [];
  for (const [index, rawLine] of text.split("\n").entries()) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=$/.exec(line);
    if (!match || /=\s*\S/.test(line)) {
      problems.push(`${index + 1}: secret example line must be NAME= with an empty value`);
      continue;
    }
    keys.push(match[1]);
  }
  return { keys, problems };
}

test("every environment variable read by source, scripts, tests or workflows is documented and still used", () => {
  const usage = collectEnvUsage();
  const docText = readText(DOC_PATH);
  const rows = parseDoc(docText);
  assert.ok(rows.length > 0, `${DOC_REL} has contract rows`);

  const docNames = new Set();
  for (const row of rows) {
    assert.ok(!docNames.has(row.name), `${DOC_REL} lists ${row.name} more than once`);
    docNames.add(row.name);
    assert.ok(CATEGORIES.has(row.category), `${row.name} has unsupported category ${row.category}`);
    assert.ok(row.defaultValue.length > 0, `${row.name} states its default or unset value`);
    assert.ok(REQUIRED_VALUES.has(row.required), `${row.name} required must be 예, 아니오 or 조건부`);
    assert.ok(row.purpose.length > 0, `${row.name} has a purpose`);
    const paths = [...row.source.matchAll(/`((?:scripts|crates|apps|docs|\.github)\/[^`]+)`/g)].map((match) => match[1]);
    assert.ok(paths.length > 0, `${row.name} names at least one source path`);
    for (const sourcePath of paths) {
      assert.ok(fs.existsSync(path.join(REPO, sourcePath)), `${row.name} source path is missing: ${sourcePath}`);
    }
  }

  const usedNames = sorted(usage.keys());
  const undocumented = usedNames.filter((name) => !docNames.has(name));
  const stale = sorted(docNames).filter((name) => !usage.has(name));
  assert.deepEqual(undocumented, [], `undocumented environment variables: ${undocumented.join(", ")}`);
  assert.deepEqual(stale, [], `documented environment variables with no reader: ${stale.join(", ")}`);
});

test("secret names stay name-only in .env.example and match the documented secret rows", () => {
  const rows = parseDoc(readText(DOC_PATH));
  const documentedSecrets = sorted(rows.filter((row) => row.category === "비밀").map((row) => row.name));
  assert.deepEqual(documentedSecrets, sorted(SECRET_ENV_NAMES), "secret rows and the secret baseline agree");

  const parsed = parseExample(readText(EXAMPLE_PATH));
  assert.deepEqual(parsed.problems, [], `.env.example must not carry secret values:\n${parsed.problems.join("\n")}`);
  assert.deepEqual(sorted(parsed.keys), sorted(SECRET_ENV_NAMES), ".env.example lists every secret name exactly once");
  assert.equal(new Set(parsed.keys).size, parsed.keys.length, ".env.example has no duplicate keys");
  for (const row of rows) {
    if (row.category === "비밀") assert.equal(row.defaultValue, "값 없음", `${row.name} default cell keeps secrets value-free`);
  }
});

test("documented literal defaults match their source constants", () => {
  const rows = new Map(parseDoc(readText(DOC_PATH)).map((row) => [row.name, row]));
  for (const { name, source, sourceNeedle, docNeedle } of DEFAULT_LITERALS) {
    const text = readText(path.join(REPO, source));
    assert.ok(text.includes(sourceNeedle), `${source} still carries ${sourceNeedle}`);
    const row = rows.get(name);
    assert.ok(row, `${name} is documented`);
    assert.ok(row.defaultValue.includes(docNeedle), `${name} default cell mentions ${docNeedle}`);
  }
});

test("the environment contract is linked, tracked and registered as a guard test", () => {
  assert.match(readText(path.join(REPO, "docs/DEVELOPMENT.md")), /environment-variables\.md/);
  const hygiene = readText(path.join(REPO, "scripts/check-repo-hygiene.mjs"));
  for (const file of [DOC_REL, EXAMPLE_REL]) {
    assert.ok(hygiene.includes(`"${file}"`), `hygiene requires ${file}`);
  }
  const weights = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));
  assert.ok(Number.isFinite(weights["test-env-vars-contract.mjs"]) && weights["test-env-vars-contract.mjs"] > 0);
  assert.ok(GUARD_TESTS.includes("test-env-vars-contract.mjs"));
});

test("documented EO_ONLY values match scripts/webkit-dom/support.mjs", () => {
  const rows = new Map(parseDoc(readText(DOC_PATH)).map((row) => [row.name, row]));
  const eoOnlyRow = rows.get("EO_ONLY");
  assert.ok(eoOnlyRow, "EO_ONLY row exists in docs/environment-variables.md");
  const documented = sorted([...eoOnlyRow.purpose.matchAll(/`([a-z0-9-]+)`/g)].map((m) => m[1]));
  const support = readText(path.join(REPO, "scripts/webkit-dom/support.mjs"));
  const fnMatch = /export function parseOnlyMode\(raw\)\s*\{([\s\S]*?)\n\}/.exec(support);
  assert.ok(fnMatch, "parseOnlyMode exists in scripts/webkit-dom/support.mjs");
  const allowedLine = fnMatch[1].split("\n").find((line) => line.includes('raw === "zoom"'));
  assert.ok(allowedLine, "parseOnlyMode allowlist line exists");
  const actual = sorted([...allowedLine.matchAll(/raw === "([a-z0-9-]+)"/g)].map((m) => m[1]));
  assert.ok(actual.length >= 20, `expected >= 20 EO_ONLY modes, found ${actual.length}`);
  assert.deepEqual(documented, actual, "docs/environment-variables.md EO_ONLY list must match scripts/webkit-dom/support.mjs");
});
