// Contract tests for the logging and diagnostics surface (PD-859): Rust log call sites and
// channels, HWP editor console levels, Quick Look OSLog calls, environment/file logging absence,
// sensitive-data expressions, panic/error reporting paths, and documentation cross-references.
// Per-feature behaviour stays in the existing Rust tests; this suite pins the whole logging surface
// and the documentation that describes it.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const compareCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const RUST_STDOUT_ALLOWLIST = {
  "crates/consorsoffice-app/src/http_server.rs": 2,
  "crates/consorsoffice-app/src/main.rs": 4,
  "crates/consorsoffice-desktop/src/main.rs": 1,
  "crates/consorsoffice-desktop/src/page_screenshot.rs": 1,
  "crates/consorsoffice-desktop/src/smoke.rs": 2,
};

const PATH_LOG_FILES = [
  "crates/consorsoffice-desktop/src/pdf_edit_job.rs",
  "crates/consorsoffice-desktop/src/save_error.rs",
];

const HWP_CONSOLE_COUNTS = { files: 17, calls: 30, warn: 19, error: 11 };

const SENSITIVE_EXPRESSION_RE =
  /\b(?:api_?key|apikey|authorization|bearer|password|passwd|secret|token|payload|content|document_content|base64|raw_?bytes|bytes|body|document)\b/i;

const EXTRA_SKIP_DIRS = new Set([
  "node_modules",
  "target",
  "dist",
  "vendor",
  "third_party",
  "artifacts",
]);

function read(rel) {
  return fs.readFileSync(path.join(REPO, rel), "utf8");
}

function exists(rel) {
  return fs.existsSync(path.join(REPO, rel));
}

function walk(relDir, acceptFile, out = []) {
  const abs = path.join(REPO, relDir);
  if (!fs.existsSync(abs)) return out;
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    const rel = path.posix.join(relDir.replaceAll("\\", "/"), entry.name);
    if (entry.isDirectory()) {
      if (EXTRA_SKIP_DIRS.has(entry.name)) continue;
      if (entry.name === "tests" || entry.name.endsWith("_tests")) continue;
      walk(rel, acceptFile, out);
    } else if (entry.isFile() && acceptFile(rel, entry.name)) {
      out.push(rel);
    }
  }
  return out;
}

function isRustTestOrHarness(rel, name) {
  if (!rel.includes("/src/")) return true;
  if (name === "build.rs" || name === "tests.rs" || name.endsWith("_tests.rs")) return true;
  if (/^(?:tests_|perf_bench|benchmark|bench_)/.test(name)) return true;
  if (rel.includes("/tests/") || rel.includes("_tests/")) return true;
  return false;
}

/** Blanks Rust comments in both views and string/char contents in `masked`, preserving offsets. */
function stripRust(source) {
  const n = source.length;
  const masked = source.split("");
  const code = source.split("");
  const blankBoth = (from, to) => {
    for (let k = from; k < to; k += 1) {
      if (source[k] !== "\n") {
        masked[k] = " ";
        code[k] = " ";
      }
    }
  };
  const maskOnly = (from, to) => {
    for (let k = from; k < to; k += 1) {
      if (masked[k] !== "\n") masked[k] = " ";
    }
  };
  const rawStringAt = (pos) => {
    let p = pos;
    if ((source[p] === "b" || source[p] === "c") && source[p + 1] === "r") p += 1;
    if (source[p] !== "r") return null;
    let q = p + 1;
    let hashes = 0;
    while (source[q] === "#") {
      hashes += 1;
      q += 1;
    }
    if (source[q] !== '"') return null;
    const close = `"${"#".repeat(hashes)}`;
    const end = source.indexOf(close, q + 1);
    return { contentStart: q + 1, end: end < 0 ? n : end + close.length };
  };
  let i = 0;
  while (i < n) {
    const c = source[i];
    const d = source[i + 1];
    if (c === "/" && d === "/") {
      let j = i;
      while (j < n && source[j] !== "\n") j += 1;
      blankBoth(i, j);
      i = j;
      continue;
    }
    if (c === "/" && d === "*") {
      let j = i + 2;
      let depth = 1;
      while (j < n && depth > 0) {
        if (source[j] === "/" && source[j + 1] === "*") {
          depth += 1;
          j += 2;
        } else if (source[j] === "*" && source[j + 1] === "/") {
          depth -= 1;
          j += 2;
        } else {
          j += 1;
        }
      }
      blankBoth(i, j);
      i = j;
      continue;
    }
    const prev = i > 0 ? source[i - 1] : "";
    if (!/[A-Za-z0-9_]/.test(prev) && (c === "r" || ((c === "b" || c === "c") && d === "r"))) {
      const raw = rawStringAt(i);
      if (raw) {
        maskOnly(raw.contentStart, raw.end);
        i = raw.end;
        continue;
      }
    }
    if (c === '"' || ((c === "b" || c === "c") && d === '"')) {
      const quote = c === '"' ? i : i + 1;
      maskOnly(i, quote + 1);
      let j = quote + 1;
      while (j < n) {
        if (source[j] === "\\") {
          j += 2;
          continue;
        }
        if (source[j] === '"') {
          j += 1;
          break;
        }
        j += 1;
      }
      maskOnly(quote + 1, j);
      i = j;
      continue;
    }
    if (c === "'") {
      if (source[i + 1] === "\\") {
        let j = i + 2;
        while (j < n && source[j] !== "\n") {
          if (source[j] === "'") {
            j += 1;
            break;
          }
          j += 1;
        }
        maskOnly(i + 1, j - 1);
        i = j;
        continue;
      }
      if (source[i + 2] === "'" && source[i + 1] !== "\n") {
        maskOnly(i + 1, i + 2);
        i += 3;
        continue;
      }
    }
    i += 1;
  }
  return { masked: masked.join(""), code: code.join("") };
}

/** Removes items guarded by #[cfg(test)] or #[cfg(all(..., test, ...))], preserving offsets. */
function removeCfgTest(maskedInput, codeInput) {
  const masked = maskedInput.split("");
  const code = codeInput.split("");
  const blank = (from, to) => {
    for (let k = from; k < to; k += 1) {
      if (masked[k] !== "\n") masked[k] = " ";
      if (code[k] !== "\n") code[k] = " ";
    }
  };
  const cfgRe = /#\s*\[\s*cfg\s*\(\s*(?:test|all\s*\([^)]*\btest\b[^)]*\))\s*\)\s*\]/g;
  for (let guard = 0; guard < 2000; guard += 1) {
    const text = masked.join("");
    const match = cfgRe.exec(text);
    if (!match) break;
    const start = match.index;
    let end = start + match[0].length;
    for (;;) {
      const rest = text.slice(end);
      const ws = rest.match(/^\s*/)[0].length;
      if (rest[ws] === "#" && rest[ws + 1] === "[") {
        let j = end + ws + 2;
        let depth = 1;
        while (j < text.length && depth > 0) {
          if (text[j] === "[") depth += 1;
          else if (text[j] === "]") depth -= 1;
          j += 1;
        }
        end = j;
        continue;
      }
      break;
    }
    let itemEnd = end;
    while (itemEnd < text.length && text[itemEnd] !== "{" && text[itemEnd] !== ";") itemEnd += 1;
    if (itemEnd >= text.length) {
      blank(start, text.length);
      break;
    }
    if (text[itemEnd] === ";") {
      blank(start, itemEnd + 1);
      continue;
    }
    let depth = 0;
    let close = itemEnd;
    for (; close < text.length; close += 1) {
      if (text[close] === "{") depth += 1;
      else if (text[close] === "}") {
        depth -= 1;
        if (depth === 0) {
          close += 1;
          break;
        }
      }
    }
    blank(start, close);
  }
  return { masked: masked.join(""), code: code.join("") };
}

function productionRust(rel) {
  const source = read(rel);
  const stripped = stripRust(source);
  const prod = removeCfgTest(stripped.masked, stripped.code);
  return { source, ...prod };
}

function findRustLogSites() {
  const files = walk(
    "crates",
    (rel, name) => name.endsWith(".rs") && !isRustTestOrHarness(rel, name),
  );
  files.push(
    ...walk(
      "apps/quicklook/rust/src",
      (rel, name) => name.endsWith(".rs") && !isRustTestOrHarness(rel, name),
    ),
  );
  const sites = [];
  const macroRe = /\b(eprintln|println|eprint|print|dbg)!\s*\(/g;
  for (const rel of files.sort(compareCodeUnits)) {
    const { source, masked, code } = productionRust(rel);
    macroRe.lastIndex = 0;
    let match;
    while ((match = macroRe.exec(masked))) {
      const open = masked.indexOf("(", match.index + match[0].length - 1);
      let depth = 0;
      let close = -1;
      for (let k = open; k < masked.length; k += 1) {
        const ch = masked[k];
        if (ch === "(" || ch === "[" || ch === "{") depth += 1;
        else if (ch === ")" || ch === "]" || ch === "}") {
          depth -= 1;
          if (depth === 0 && ch === ")") {
            close = k;
            break;
          }
        }
      }
      assert.ok(close > open, `${rel}:${match.index} has an unterminated ${match[1]}! call`);
      const args = code.slice(open + 1, close);
      const line = source.slice(0, match.index).split("\n").length;
      sites.push({ file: rel, line, macro: match[1], args });
    }
  }
  return sites;
}

/** Format expressions and non-string argument identifiers of a logging macro call. */
function logExpressions(args) {
  const strings = [];
  const withoutStrings = args.replace(/"(?:\\.|[^"\\])*"/gs, (literal) => {
    strings.push(literal.slice(1, -1));
    return " ";
  });
  const expressions = [];
  for (const literal of strings) {
    for (const match of literal.matchAll(/\{([^{}]+)\}/g)) {
      const inner = match[1].split(":")[0].trim();
      if (inner && inner !== "0") expressions.push(inner);
    }
  }
  for (const identifier of withoutStrings.matchAll(/[A-Za-z_][A-Za-z0-9_]*/g)) {
    expressions.push(identifier[0]);
  }
  return expressions;
}

function sensitiveProblems(sites) {
  const problems = [];
  for (const site of sites) {
    const expressions = logExpressions(site.args);
    for (const expr of expressions) {
      if (SENSITIVE_EXPRESSION_RE.test(expr)) {
        problems.push(`${site.file}:${site.line} ${site.macro}! uses sensitive expression "${expr}"`);
      }
    }
  }
  return problems;
}

function swiftInterpolations(literal) {
  const content = literal.slice(1, -1);
  const fields = [];
  for (let i = 0; i < content.length - 1; i += 1) {
    if (content[i] !== "\\" || content[i + 1] !== "(") continue;
    let depth = 1;
    let j = i + 2;
    for (; j < content.length; j += 1) {
      if (content[j] === "(") depth += 1;
      else if (content[j] === ")") {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    fields.push(content.slice(i + 2, j));
    i = j;
  }
  return fields;
}

function docBetween(doc, startHeading, endHeadings) {
  const start = doc.indexOf(startHeading);
  assert.ok(start >= 0, `missing heading "${startHeading}"`);
  const from = start + startHeading.length;
  let end = doc.length;
  for (const heading of endHeadings) {
    const at = doc.indexOf(heading, from);
    if (at >= 0 && at < end) end = at;
  }
  return doc.slice(from, end);
}

function tablePaths(section) {
  const paths = [];
  for (const line of section.split("\n")) {
    const match = /^\|\s*`([^`]+)`\s*\|/.exec(line.trim());
    if (match) paths.push(match[1]);
  }
  return [...new Set(paths)].sort(compareCodeUnits);
}

function testSensitivityScanner() {
  const leaky = 'eprintln!("token: {api_key}");';
  const problems = sensitiveProblems([{ file: "x.rs", line: 1, macro: "eprintln", args: leaky.slice(10, -2) }]);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /api_key/);
  const safe = 'eprintln!("PDF export: page {} has {} text(s)", index + 1, styled.unsupported);';
  assert.deepEqual(sensitiveProblems([{ file: "x.rs", line: 1, macro: "eprintln", args: safe.slice(10, -2) }]), []);
}

test("logging contract: Rust production call sites stay stderr-only except CLI output", () => {
  const sites = findRustLogSites();
  assert.ok(sites.length > 0, "expected Rust logging call sites");
  assert.deepEqual(
    sites.filter((site) => !["eprintln", "println"].includes(site.macro)).map((site) => `${site.file}:${site.line} ${site.macro}!`),
    [],
    "unsupported Rust logging macro found",
  );

  const stdoutCounts = {};
  for (const site of sites.filter((item) => item.macro === "println")) {
    stdoutCounts[site.file] = (stdoutCounts[site.file] ?? 0) + 1;
  }
  assert.deepEqual(
    Object.fromEntries(Object.entries(stdoutCounts).sort(([a], [b]) => compareCodeUnits(a, b))),
    Object.fromEntries(Object.entries(RUST_STDOUT_ALLOWLIST).sort(([a], [b]) => compareCodeUnits(a, b))),
    "stdout output is limited to CLI results and the smoke summary",
  );

  const emittingFiles = [...new Set(sites.map((site) => site.file))].sort(compareCodeUnits);
  assert.equal(emittingFiles.length, 35, `unexpected Rust emitting file count: ${emittingFiles.join(", ")}`);
  const doc = read("docs/logging.md");
  const rustSection = docBetween(doc, "### Rust 실행 파일", ["### 한글 편집기", "### macOS Quick Look", "## "]);
  assert.deepEqual(tablePaths(rustSection), emittingFiles, "docs/logging.md Rust inventory drifted from source");
  assert.match(rustSection, new RegExp(`${emittingFiles.length}개 파일`));

  assert.deepEqual(sensitiveProblems(sites), [], "log call site formats a sensitive value");
  const pathSites = sites
    .filter((site) => site.args.replace(/"(?:\\.|[^"\\])*"/gs, " ").includes(".display()"))
    .map((site) => site.file)
    .sort(compareCodeUnits);
  assert.deepEqual(pathSites, PATH_LOG_FILES, "full paths belong to the two documented local stderr sites only");

  for (const rel of emittingFiles) {
    const { masked } = productionRust(rel);
    assert.doesNotMatch(masked, /\blog_file\b|\blogfile\b|\bLOG_FILE\b/i, `${rel} names a log file writer`);
  }
});

test("logging contract: JS, HWP editor, and Quick Look log inventories stay bounded", () => {
  // The generated HWP editor bundle is ignored build output from the upstream overlay; its source
  // console inventory is checked below through apps/hwp-studio/src.
  const uiFiles = walk("crates/consorsoffice-app/ui", (_rel, name) => /\.(?:js|html)$/.test(name)).filter(
    (rel) => !rel.includes("/vendor/") && !rel.startsWith("crates/consorsoffice-app/ui/hwp-studio/"),
  );
  const uiConsole = [];
  for (const rel of uiFiles) {
    const matches = [...read(rel).matchAll(/\bconsole\.(log|warn|error|info|debug|trace)\s*\(/g)];
    if (matches.length) uiConsole.push(`${rel}: ${matches.length}`);
  }
  assert.deepEqual(uiConsole, [], "app WebUI must report through toasts, status lines and dialogs, not console");

  const hwpFiles = walk("apps/hwp-studio/src", (_rel, name) => /\.(?:ts|js)$/.test(name)).filter(
    (rel) => !rel.startsWith("apps/hwp-studio/src/upstream/"),
  );
  const hwpCalls = [];
  for (const rel of hwpFiles) {
    const source = read(rel);
    for (const match of source.matchAll(/\bconsole\.(log|warn|error|info|debug|trace)\s*\(/g)) {
      hwpCalls.push({ file: rel, level: match[1] });
    }
  }
  const counts = {
    files: new Set(hwpCalls.map((call) => call.file)).size,
    calls: hwpCalls.length,
    warn: hwpCalls.filter((call) => call.level === "warn").length,
    error: hwpCalls.filter((call) => call.level === "error").length,
  };
  assert.deepEqual(counts, HWP_CONSOLE_COUNTS, "HWP editor console inventory changed");
  assert.deepEqual(
    hwpCalls.filter((call) => call.level !== "warn" && call.level !== "error"),
    [],
    "HWP editor logs only recoverable warnings and errors",
  );
  const doc = read("docs/logging.md");
  const hwpSection = docBetween(doc, "### 한글 편집기 프레임", ["### macOS Quick Look", "## "]);
  assert.deepEqual(
    tablePaths(hwpSection),
    [...new Set(hwpCalls.map((call) => call.file))].sort(compareCodeUnits),
    "docs/logging.md HWP console inventory drifted from source",
  );
  assert.match(hwpSection, /17개 파일/);
  assert.match(hwpSection, /30회/);

  const guardSource = read("apps/hwp-studio/src/embed/wasm-guard.ts");
  const eventBody = /export interface WasmRecoveryEvent \{([\s\S]*?)\n\}/.exec(guardSource)?.[1];
  assert.ok(eventBody, "WasmRecoveryEvent interface must exist");
  assert.deepEqual(
    [...eventBody.matchAll(/^\s*([A-Za-z_][A-Za-z0-9_]*)\??:/gm)].map((match) => match[1]),
    ["at", "method", "message", "stack", "restored"],
    "WASM recovery diagnostics must not carry document bytes or file names",
  );
  assert.match(guardSource, /TRAP_PATTERNS = \[[\s\S]*'panicked at'/);

  const swiftFiles = walk("apps/quicklook/Sources", (_rel, name) => name.endsWith(".swift"));
  const swiftCalls = [];
  for (const rel of swiftFiles) {
    const source = read(rel);
    assert.doesNotMatch(source, /\b(?:print|NSLog|os_log)\s*\(/, `${rel} bypasses OSLog Logger`);
    for (const match of source.matchAll(/Self\.logger\.(info|warning|error|debug|notice|fault|critical)\(("(?:[^"\\]|\\.)*")\)/g)) {
      swiftCalls.push({ file: rel, level: match[1], message: match[2] });
    }
  }
  assert.equal(swiftCalls.length, 3, "Quick Look logs only the preview ready and two skipped reasons");
  for (const call of swiftCalls) {
    const interpolations = swiftInterpolations(call.message);
    assert.ok(interpolations.length > 0, `${call.file} log call has no fields`);
    for (const field of interpolations) {
      assert.match(field, /, privacy: \.public$/, `${call.file} interpolation must mark a public scalar: ${field}`);
      assert.doesNotMatch(field, /fileURL|lastPathComponent|\.path|fileData|request\./, `${call.file} logs a path or document field`);
    }
  }
  assert.doesNotMatch(
    read("apps/quicklook/Sources/Preview/HwpPreviewProvider.swift"),
    /file names are logged as private/,
    "Quick Look preview does not log file names",
  );
  const swiftSection = docBetween(doc, "### macOS Quick Look", ["## "]);
  assert.deepEqual(tablePaths(swiftSection), [...new Set(swiftCalls.map((call) => call.file))].sort(compareCodeUnits));
});

test("logging contract: no logging env var, framework dependency, or application log file", () => {
  const manifests = walk("crates", (_rel, name) => name === "Cargo.toml");
  manifests.push("Cargo.toml", "apps/quicklook/rust/Cargo.toml");
  const bannedDeps = /^(?:log|tracing|tracing-subscriber|env_logger|simplelog|fern|log4rs|slog)\s*=/;
  for (const rel of manifests.sort(compareCodeUnits)) {
    for (const line of read(rel).split("\n")) {
      assert.doesNotMatch(line.trim(), bannedDeps, `${rel} adds a logging framework dependency`);
    }
  }

  const productionFiles = [
    ...walk("crates", (rel, name) => /\.rs$/.test(name) && !isRustTestOrHarness(rel, name)),
    ...walk("crates/consorsoffice-app/ui", (_rel, name) => /\.js$/.test(name)).filter((rel) => !rel.includes("/vendor/")),
    ...walk("apps/hwp-studio/src", (_rel, name) => /\.(?:ts|js)$/.test(name)),
    ...walk("apps/quicklook/Sources", (_rel, name) => name.endsWith(".swift")),
  ];
  const envRe = /\b(?:RUST_LOG|LOG_LEVEL|LOG_FILE|LOG_DIR|[A-Z][A-Z0-9_]*_LOG)\b/;
  for (const rel of productionFiles.sort(compareCodeUnits)) {
    const source = read(rel);
    assert.doesNotMatch(source, envRe, `${rel} reads or names a logging environment variable`);
    assert.doesNotMatch(source, /\blog_file\b|\blogfile\b/i, `${rel} writes a log file`);
  }

  const doc = read("docs/logging.md");
  assert.match(doc, /로그 파일을 만들지 않는다/);
  assert.match(doc, /순환할 파일이 없다/);
  assert.match(doc, /환경 변수/);
  assert.match(doc, /windows_subsystem/);
});

test("logging contract: panic and error reporting paths keep fixed messages and redaction", () => {
  const ffi = read("crates/consorsoffice-app/src/ffi.rs");
  assert.match(ffi, /const PANIC_JSON: &str =\s*"\{\\"ok\\":false,\\"error\\":\\"internal panic caught at FFI boundary \(Fail-Closed\)\\"\}"/);
  assert.match(ffi, /std::panic::catch_unwind/);

  const http = read("crates/consorsoffice-app/src/http_server.rs");
  assert.match(http, /let outcome = std::panic::catch_unwind/);
  assert.match(http, /500 Internal Server Error/);
  assert.match(http, /internal_error/);

  const desktopMain = read("crates/consorsoffice-desktop/src/main.rs");
  assert.match(desktopMain, /windows_subsystem = "windows"/);
  assert.match(desktopMain, /pdf_edit_worker::run\(\)/);
  const pdfJob = read("crates/consorsoffice-desktop/src/pdf_job.rs");
  assert.match(pdfJob, /std::panic::catch_unwind/);
  assert.match(pdfJob, /eprintln!\("pdf export: the conversion panicked"\)/);
  assert.match(pdfJob, /MSG_CONVERT_PANICKED/);
  assert.match(read("crates/consorsoffice-desktop/src/doc_pdf.rs"), /catch_unwind\(AssertUnwindSafe/);
  const saveFile = read("crates/consorsoffice-desktop/src/save_file.rs");
  assert.match(saveFile, /std::panic::catch_unwind/);
  assert.match(saveFile, /the step panicked/);

  assert.match(read("crates/consorsoffice-desktop/src/pdf_edit_worker.rs"), /catch_unwind\(AssertUnwindSafe/);
  assert.match(read("crates/consorsoffice-desktop/src/pdf_edit_worker.rs"), /MSG_PANIC/);
  assert.match(read("crates/consorsoffice-desktop/src/pdf_edit_supervisor.rs"), /catch_unwind\(AssertUnwindSafe/);
  assert.match(read("crates/consorsoffice-desktop/src/pdf_edit_supervisor.rs"), /\.stderr\(Stdio::null\(\)\)/);
  assert.match(read("crates/consorsoffice-desktop/src/preview/bounded.rs"), /RenderError::Panicked/);
  assert.match(read("apps/quicklook/rust/src/lib.rs"), /STATUS_RENDER_FAILED/);
  assert.match(read("apps/quicklook/rust/src/bounded.rs"), /catch_unwind\(AssertUnwindSafe/);

  const hwpMain = read("apps/hwp-studio/src/main.ts");
  assert.match(hwpMain, /guardEmbedRpcHandlers/);
  assert.match(hwpMain, /if \(import\.meta\.env\.DEV\) \{/);
  assert.match(read("apps/hwp-studio/src/embed/wasm-guard.ts"), /export function isWasmTrap/);

  const wireError = read("crates/consorsoffice-app/src/copilot/wire_error.rs");
  assert.match(wireError, /pub fn mask_secrets/);
  assert.match(wireError, /mask_secrets\(&raw\)/);
  assert.match(read("crates/consorsoffice-app/src/copilot/providers.rs"), /wire_error::mask_secrets\(msg\)/);
  assert.match(read("crates/consorsoffice-app/src/copilot/stream.rs"), /StreamAtom::Error\(mask_secrets\(msg\)\)/);
  assert.match(read("apps/hwp-studio/src/embed/password-open.ts"), /원본 오류는 사용자 화면이나 콘솔에 전달하지 않는다/);
  assert.match(read("apps/hwp-studio/src/embed/save-password.ts"), /never returned, stored, logged/);

  const doc = read("docs/logging.md");
  for (const needle of [
    "panic",
    "PANIC_JSON",
    "mask_secrets",
    "windows_subsystem",
    "pdf_edit_worker",
    "RenderError::Panicked",
    "STATUS_RENDER_FAILED",
  ]) {
    assert.ok(doc.includes(needle), `docs/logging.md is missing panic/error path note: ${needle}`);
  }
});

test("logging contract: documentation links and cited paths/decisions exist", () => {
  const doc = read("docs/logging.md");
  assert.ok(doc.startsWith("# 로깅·진단 계약"), "docs/logging.md heading");
  assert.match(read("docs/DEVELOPMENT.md"), /\[logging\.md\]\(logging\.md\)/);
  assert.ok(
    read("scripts/check-repo-hygiene.mjs").includes('"docs/logging.md"'),
    "docs/logging.md must be a required tracked contract",
  );

  const policy = read("docs/policy-decisions.md");
  const headings = new Set([...policy.matchAll(/^## PD-(\d+)(?:[.\s—:-]|$)/gm)].map((match) => Number(match[1])));
  const refs = [...new Set([...doc.matchAll(/\bPD-(\d{3})\b/g)].map((match) => Number(match[1])))];
  assert.ok(refs.length > 0, "docs/logging.md must cite policy decisions");
  for (const ref of refs) {
    assert.ok(headings.has(ref), `docs/logging.md cites missing PD-${String(ref).padStart(3, "0")}`);
  }

  const citedPaths = new Set();
  for (const match of doc.matchAll(/`((?:crates|apps|scripts|config|patches|vendor)\/[^`\s]+)`/g)) {
    let token = match[1].split("#")[0];
    if (token.includes("*") || token.startsWith("artifacts/")) continue;
    token = token.replace(/::[A-Za-z0-9_:]+$/, "");
    citedPaths.add(token);
  }
  assert.ok(citedPaths.size >= 25, "docs/logging.md should cite the logging and panic source files");
  for (const rel of [...citedPaths].sort(compareCodeUnits)) {
    assert.ok(exists(rel), `docs/logging.md cites missing path ${rel}`);
  }

  const docPaths = [
    "artifacts/macos-launch-smoke/",
    "artifacts/linux-appimage-smoke/",
    "artifacts/windows-installer-lifecycle/",
  ];
  for (const needle of docPaths) {
    assert.ok(doc.includes(needle), `docs/logging.md is missing CI log location ${needle}`);
    assert.ok(read("docs/DEVELOPMENT.md").includes(needle), `docs/DEVELOPMENT.md is missing CI log location ${needle}`);
  }
  assert.ok(doc.includes("$RUNNER_TEMP/linux-gui-smoke-logs"));
  assert.ok(read("docs/DEVELOPMENT.md").includes("$RUNNER_TEMP/linux-gui-smoke-logs"));

  testSensitivityScanner();
});
