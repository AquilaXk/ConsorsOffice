// PD-855: cross-file CSP, security-header and capability contract.
// Smaller runtime checks already live in test-webui-security-ipc.mjs and the Rust tests; this file
// pins the graph and documentation references those checks do not cover.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function directiveMap(policy) {
  const map = new Map();
  for (const part of policy.split("; ")) {
    const space = part.indexOf(" ");
    assert.ok(space > 0, `malformed CSP directive: ${part}`);
    const name = part.slice(0, space);
    assert.equal(map.has(name), false, `duplicate CSP directive: ${name}`);
    map.set(name, part.slice(space + 1));
  }
  return map;
}

function extractRustPolicy(source, name) {
  const marker = `const ${name}: &str`;
  const start = source.indexOf(marker);
  assert.ok(start >= 0, `${name} is declared in Rust`);
  const equals = source.indexOf("=", start);
  const open = source.indexOf('"', equals);
  const close = source.indexOf('"', open + 1);
  assert.ok(equals > start && open > equals && close > open, `${name} has a string literal`);
  return source.slice(open + 1, close);
}

test("capability files and desktop config reference each other with no missing or orphan file", () => {
  const desktopDir = path.join(ROOT, "crates/consorsoffice-desktop");
  const conf = JSON.parse(read("crates/consorsoffice-desktop/tauri.conf.json"));
  const refs = conf.app.security.capabilities;
  assert.ok(Array.isArray(refs) && refs.length > 0, "configured capabilities are a non-empty list");
  assert.equal(new Set(refs).size, refs.length, "configured capability ids are unique");
  const capDir = path.join(desktopDir, "capabilities");
  const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const files = fs.readdirSync(capDir).sort(compare);
  assert.deepEqual(files, refs.map((id) => `${id}.json`).sort(compare), "every capability file is attached and every attached id has a file");

  for (const id of refs) {
    const rel = `crates/consorsoffice-desktop/capabilities/${id}.json`;
    const capability = JSON.parse(read(rel));
    assert.equal(capability.identifier, id, `${rel} identifier matches its file name`);
    assert.equal(typeof capability.description, "string");
    assert.ok(capability.description.length > 0, `${rel} describes its window boundary`);
    assert.equal(capability.$schema, "../gen/schemas/desktop-schema.json", `${rel} uses the generated Tauri schema`);
    const schemaTarget = path.resolve(capDir, capability.$schema);
    assert.equal(
      path.relative(desktopDir, schemaTarget),
      "gen/schemas/desktop-schema.json",
      "the capability schema resolves inside the desktop crate's generated directory"
    );
    const gitignore = read(".gitignore");
    assert.match(gitignore, /^crates\/consorsoffice-desktop\/gen\/$/m, "the generated schema directory stays untracked");
  }
});

test("all CSP policies keep the same strict boundary and shared copies stay equal", () => {
  const desktopSource = read("crates/consorsoffice-desktop/tauri.conf.json");
  const conf = JSON.parse(desktopSource);
  const desktopCsp = Object.entries(conf.app.security.csp)
    .map(([name, value]) => `${String(name)} ${String(value)}`)
    .join("; ");
  const mainCsp = extractRustPolicy(read("crates/consorsoffice-app/src/http_server.rs"), "MAIN_CSP");
  const bundleSource = read("crates/consorsoffice-app/src/hwp_bundle.rs");
  const studioCsp = extractRustPolicy(bundleSource, "STUDIO_CSP");
  const mathCsp = extractRustPolicy(bundleSource, "MATH_EDITOR_CSP");
  const harnessMatch = /export const STUDIO_CSP =\s*"([^"]+)";/.exec(read("scripts/hwp-studio-harness.mjs"));
  assert.ok(harnessMatch, "the browser harness declares STUDIO_CSP");
  assert.equal(harnessMatch[1], studioCsp, "the harness serves the same editor policy as the server and desktop hook");

  const policies = { desktop: desktopCsp, main: mainCsp, studio: studioCsp, math: mathCsp };
  for (const [label, policy] of Object.entries(policies)) {
    const directives = directiveMap(policy);
    assert.equal(directives.get("default-src"), "'self'", `${label} defaults to self`);
    assert.equal(directives.get("base-uri"), "'none'", `${label} forbids base URLs`);
    assert.equal(directives.get("object-src"), "'none'", `${label} forbids plug-in objects`);
    assert.equal(directives.get("form-action"), "'none'", `${label} forbids form submission`);
    assert.equal(directives.has("script-src") && directives.get("script-src").includes("'unsafe-inline'"), false, `${label} forbids inline script`);
    if (label !== "math") {
      assert.equal(policy.includes("unsafe-inline"), false, `${label} has no inline style allowance`);
    } else {
      const inlineTokens = policy.split(/[\s;]+/).filter((token) => token.includes("unsafe-inline"));
      assert.deepEqual(inlineTokens, ["'unsafe-inline'"], "the equation page has one inline style allowance");
    }
    const tokens = policy.split(/[\s;]+/).filter(Boolean);
    assert.equal(tokens.includes("'unsafe-eval'") || tokens.includes("unsafe-eval"), false, `${label} never allows JS eval`);
  }

  const desktop = directiveMap(desktopCsp);
  assert.equal(desktop.get("script-src"), "'self'");
  assert.equal(desktopCsp.includes("wasm-unsafe-eval"), false, "desktop CSP must not allow wasm-unsafe-eval (PD-1095)");
  assert.equal(desktop.get("connect-src"), "'self' ipc: http://ipc.localhost");
  assert.equal(desktop.get("frame-src"), "'self'");
  assert.equal(desktop.get("media-src"), "'self' blob:");
  assert.equal(desktop.get("frame-ancestors"), "'self'");
  assert.equal(desktop.get("style-src"), undefined);

  const main = directiveMap(mainCsp);
  assert.equal(main.get("frame-ancestors"), "'none'");
  assert.equal(main.has("connect-src"), false, "the main page inherits self for connections");

  const studio = directiveMap(studioCsp);
  assert.equal(studio.get("script-src"), "'self'");
  assert.equal(studioCsp.includes("wasm-unsafe-eval"), false, "studio CSP must not allow wasm-unsafe-eval (PD-1095)");
  assert.equal(studio.get("frame-ancestors"), "'self'");
  assert.equal(studio.has("connect-src"), false);
  assert.equal(studioCsp.includes("ipc"), false);

  const math = directiveMap(mathCsp);
  assert.equal(math.get("script-src"), "'self'");
  assert.equal(math.get("style-src"), "'self' 'unsafe-inline'");
  assert.equal(math.get("frame-ancestors"), "'self'");
  assert.equal(math.has("connect-src"), false);
  assert.equal(mathCsp.includes("ipc"), false);
});

test("architecture and integration docs state the exact active CSP values", () => {
  const conf = JSON.parse(read("crates/consorsoffice-desktop/tauri.conf.json"));
  const desktopCsp = Object.entries(conf.app.security.csp)
    .map(([name, value]) => `${String(name)} ${String(value)}`)
    .join("; ");
  const mainCsp = extractRustPolicy(read("crates/consorsoffice-app/src/http_server.rs"), "MAIN_CSP");
  const bundleSource = read("crates/consorsoffice-app/src/hwp_bundle.rs");
  const studioCsp = extractRustPolicy(bundleSource, "STUDIO_CSP");
  const mathCsp = extractRustPolicy(bundleSource, "MATH_EDITOR_CSP");

  const architecture = read("docs/architecture.md");
  for (const [label, policy] of [
    ["desktop", desktopCsp],
    ["main", mainCsp],
    ["studio", studioCsp],
    ["math", mathCsp],
  ]) {
    assert.ok(architecture.includes(policy), `architecture.md carries the active ${label} CSP`);
  }
  assert.equal(architecture.includes("connect-src 'self' ipc: http://ipc.localhost`만 더합니다"), false);
  assert.equal(architecture.includes("`frame-src 'self'`만 추가합니다"), false);

  const design = read("docs/rhwp-integration-design.md");
  assert.ok(design.includes(mainCsp), "the integration design names the active main CSP");
  assert.ok(design.includes(studioCsp), "the integration design names the active editor CSP");
  assert.ok(design.includes(`"media-src": "'self' blob:"`), "the Tauri CSP sample includes media-src");
  assert.ok(design.includes(`"form-action": "'none'"`), "the Tauri CSP sample includes form-action");
  assert.ok(design.includes(`"frame-ancestors": "'self'"`), "the Tauri CSP sample includes frame-ancestors");
});

test("served HTML pages avoid inline code and duplicate meta CSP", () => {
  const pages = [
    "crates/consorsoffice-app/ui/index.html",
    "crates/consorsoffice-app/ui/math-editor.html",
    "crates/consorsoffice-app/ui/frame-probe.html",
    "apps/hwp-studio/index.html",
    "apps/hwp-studio/static/print.html",
  ];
  for (const rel of pages) {
    const page = read(rel);
    assert.equal(/<meta\b[^>]*http-equiv\s*=\s*["']?content-security-policy/i.test(page), false, `${rel} has no meta CSP that can drift from the headers`);
    assert.equal(/<style\b/i.test(page), false, `${rel} has no style element`);
    assert.equal(/\sstyle\s*=/i.test(page), false, `${rel} has no inline style attribute`);
    assert.equal(/\son[a-z]+\s*=/i.test(page), false, `${rel} has no inline event handler`);
    assert.equal(/<base\b/i.test(page), false, `${rel} has no base element`);
    assert.equal(/\b(?:src|href)\s*=\s*["'](?:https?:)?\/\//i.test(page), false, `${rel} loads no remote asset`);
    assert.equal(/\b(?:src|href)\s*=\s*["']javascript:/i.test(page), false, `${rel} loads no javascript URL`);
    for (const match of page.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
      assert.match(match[1], /\ssrc\s*=/, `${rel} scripts use an external file`);
      assert.equal(match[2].trim(), "", `${rel} scripts have no inline body`);
    }
  }
});

test("every HTTP response path writes CSP, nosniff and X-Frame-Options", () => {
  const server = read("crates/consorsoffice-app/src/http_server.rs");
  assert.ok(server.includes("Content-Security-Policy: {csp}\\r\\n{x_frame_options}X-Content-Type-Options: nosniff\\r\\n"));
  assert.ok(server.includes("HTTP/1.1 304 Not Modified\\r\\nContent-Security-Policy: {}\\r\\n{x_frame_options}X-Content-Type-Options: nosniff\\r\\n"));
  assert.ok(server.includes("Content-Security-Policy: {MAIN_CSP}\\r\\nX-Frame-Options: DENY\\r\\nX-Content-Type-Options: nosniff\\r\\n"));
  assert.ok(server.includes(`if csp.contains("frame-ancestors 'none'")`), "X-Frame-Options follows frame-ancestors");
  assert.ok(server.includes('"X-Frame-Options: DENY\\r\\n"'));
  assert.ok(server.includes('"X-Frame-Options: SAMEORIGIN\\r\\n"'));

  const hook = read("crates/consorsoffice-desktop/src/studio_frame.rs");
  assert.match(hook, /CONTENT_SECURITY_POLICY,\s+math_editor_csp_value\(app_origin\(cfg!\(windows\)\)\)/);
  assert.match(hook, /CONTENT_SECURITY_POLICY,\s+studio_csp_value\(app_origin\(cfg!\(windows\)\)\)/);
});
