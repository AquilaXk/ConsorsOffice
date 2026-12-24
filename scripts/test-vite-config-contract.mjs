// Contract for the hwp-studio Vite build: config syntax, pinned defaults, plugins, aliases,
// client environment exposure, candidate probe isolation, build output links, and the docs/CI
// commands that invoke the build. Bundle checks, override-manifest structure and font rules stay
// in test-hwp-studio.mjs; desktop font wiring stays in test-desktop-file-associations.mjs.
import assert from "node:assert/strict";
import fs from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { ASSET_MANIFEST, DEFAULT_BUNDLE_DIR } from "./check-hwp-studio-bundle.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const APP = "apps/hwp-studio";
const VITE_CONFIG = `${APP}/vite.config.ts`;
const CANDIDATE_CONFIG = `${APP}/vite.candidate.config.ts`;
const VITE_ENV = `${APP}/src/vite-env.d.ts`;
const DOC_AND_CI_FILES = [
  "README.md",
  "docs/DEVELOPMENT.md",
  "docs/architecture.md",
  "docs/rhwp-integration-design.md",
  ...fs
    .readdirSync(path.join(REPO, ".github/workflows"))
    .filter((name) => name.endsWith(".yml") || name.endsWith(".yaml"))
    .map((name) => `.github/workflows/${name}`),
  ...fs
    .readdirSync(path.join(REPO, ".github/actions"))
    .map((name) => `.github/actions/${name}/action.yml`)
    .filter((rel) => fs.existsSync(path.join(REPO, rel))),
];

function read(rel) {
  return readText(path.join(REPO, rel));
}

function exists(rel) {
  return fs.existsSync(path.join(REPO, rel));
}

function walkFiles(relDir, extension) {
  const found = [];
  const walk = (rel) => {
    for (const entry of fs.readdirSync(path.join(REPO, rel), { withFileTypes: true })) {
      const child = `${rel}/${entry.name}`;
      if (entry.isDirectory()) walk(child);
      else if (entry.name.endsWith(extension)) found.push(child);
    }
  };
  walk(relDir);
  return found;
}

test("Vite config files parse and keep the pinned build defaults", () => {
  for (const rel of [VITE_CONFIG, CANDIDATE_CONFIG, VITE_ENV]) {
    assert.doesNotThrow(() => stripTypeScriptTypes(read(rel)), `${rel} must be valid TypeScript`);
  }
  const vite = read(VITE_CONFIG);
  assert.match(vite, /import\s*\{[^}]*\bdefineConfig\b[^}]*\bnormalizePath\b/);
  assert.match(vite, /export function buildStudioViteConfig\(opts: StudioViteOptions\): UserConfig/);
  const defaultConfig = vite.slice(vite.indexOf("export default defineConfig"));
  assert.match(defaultConfig, /config\/rhwp-upstream\.json/);
  assert.match(defaultConfig, /third_party\/rhwp\/rhwp-studio/);
  assert.match(defaultConfig, /vendor\/rhwp-core\/rhwp\.js/);
  assert.match(defaultConfig, /crates\/consorsoffice-app\/ui\/hwp-studio/);
  assert.match(defaultConfig, /version: pinnedConfig\.version/);
  assert.match(defaultConfig, /verifyBaseline: true/);

  for (const pattern of [
    /base: '\.\//,
    /root: here/,
    /publicDir: false/,
    /cacheDir: resolve\(here, 'node_modules\/\.vite'\)/,
    /outDir,/,
    /emptyOutDir: true/,
    /sourcemap: false/,
    /target: 'es2022'/,
  ]) {
    assert.match(vite, pattern);
  }
  for (const rel of [
    "config/rhwp-upstream.json",
    "config/rhwp-studio-overrides.json",
    "config/rhwp-studio-ko-overrides.json",
    "scripts/hwp-studio-overrides.mjs",
    "scripts/hwp-studio-ko-overrides.mjs",
    "vendor/rhwp-core/rhwp.js",
    `${APP}/static`,
    `${APP}/src/vite-env.d.ts`,
  ]) {
    assert.ok(exists(rel), `${rel} must exist`);
  }
});

test("Vite config disables ambient env injection and defines only declared constants", () => {
  const vite = read(VITE_CONFIG);
  assert.match(vite, /envPrefix:\s*\[\s*\]/, "client bundles must not receive ambient VITE_* variables");
  assert.doesNotMatch(vite, /\bloadEnv\b|process\.env/, "the build config must not read ambient env switches");

  const defineBlock = /define:\s*\{([\s\S]*?)\n    \},/.exec(vite)?.[1];
  assert.ok(defineBlock, "define block");
  const defineKeys = [...defineBlock.matchAll(/^\s{6}(__[A-Z0-9_]+):/gm)].map((m) => m[1]);
  assert.deepEqual(defineKeys, ["__APP_VERSION__", "__EO_BUNDLED_FONT_FILES__"]);
  assert.match(defineBlock, /__APP_VERSION__: JSON\.stringify\(opts\.version\)/);
  assert.match(defineBlock, /__EO_BUNDLED_FONT_FILES__: JSON\.stringify\(bundledFontFiles\)/);

  const envTypes = read(VITE_ENV);
  assert.match(envTypes, /^\/\/\/ <reference types="vite\/client" \/>/);
  const declared = [...envTypes.matchAll(/^declare const (__[A-Z0-9_]+):/gm)].map((m) => m[1]);
  assert.deepEqual(declared, defineKeys);

  assert.match(read(`${APP}/src/core/font-loader.ts`), /typeof __EO_BUNDLED_FONT_FILES__ === 'undefined' \? \[\] : __EO_BUNDLED_FONT_FILES__/);

  for (const rel of walkFiles(`${APP}/src`, ".ts")) {
    const source = read(rel);
    for (const match of source.matchAll(/\bimport\.meta\.env(?:\s*\.\s*([A-Za-z_$][\w$]*))?/g)) {
      assert.equal(match[1], "DEV", `${rel}: only import.meta.env.DEV may be read with envPrefix []`);
    }
  }
});

test("Vite aliases stay ordered, complete, and backed by real targets", () => {
  const vite = read(VITE_CONFIG);
  const aliasBlock = /alias:\s*\[([\s\S]*?)\n      \],/.exec(vite)?.[1];
  assert.ok(aliasBlock, "alias array");
  const entries = [
    "{ find: '@wasm/rhwp.js', replacement: vendorWasm }",
    "{ find: /^@noble\\/hashes\\/(.*)$/, replacement: `${resolve(here, 'node_modules/@noble/hashes')}/$1` }",
    "{ find: '@upstream', replacement: upstreamSrc }",
    "{ find: '@', replacement: upstreamSrc }",
  ];
  const positions = entries.map((entry) => aliasBlock.indexOf(entry));
  assert.ok(positions.every((pos) => pos >= 0), "every expected alias must be present");
  assert.deepEqual([...positions].sort((a, b) => a - b), positions, "aliases must stay in the documented order");
  assert.equal([...aliasBlock.matchAll(/\{\s*find:/g)].length, entries.length, "no undocumented orphan alias");

  const manifest = JSON.parse(read(`${APP}/package.json`));
  const lock = JSON.parse(read(`${APP}/package-lock.json`));
  assert.match(manifest.dependencies["@noble/hashes"], /^\^2\.4\.0$/);
  assert.equal(lock.packages[""].dependencies["@noble/hashes"], manifest.dependencies["@noble/hashes"]);
  assert.equal(lock.packages[""].devDependencies.vite, manifest.devDependencies.vite);
  assert.ok(lock.packages["node_modules/vite"], "vite is locked");
  assert.ok(exists("vendor/rhwp-core/rhwp.js"), "pinned WASM entry exists");
  assert.match(read(`${APP}/src/main.ts`), /from '@wasm\/rhwp\.js'/);
  assert.match(read(`${APP}/src/command/shortcut-map.ts`), /from '@upstream\/command\/shortcut-map'/);
  assert.match(read(`${APP}/src/style.css`), /@import "@upstream\/style\.css"/);
  assert.match(read(`${APP}/src/ui/toolbar-labels.ts`), /from '@\//);
});

test("Vite plugins cover overrides, external font URLs, locale and static assets in order", () => {
  const vite = read(VITE_CONFIG);
  const pluginsBlock = /plugins:\s*\[([\s\S]*?)\],\s*\n\s*define:/.exec(vite)?.[1];
  assert.ok(pluginsBlock, "plugins array");
  const pluginCalls = pluginsBlock
    .split("\n")
    .map((line) => line.trim().replace(/,$/, ""))
    .filter(Boolean);
  assert.deepEqual(pluginCalls, [
    "consorsOfficeOverrides(upstreamSrc, manifest)",
    "neutralizeExternalFontUrls()",
    "koLocaleOverrides()",
    "consorsOfficeStaticAssets(upstreamStudio, manifest)",
  ]);
  for (const name of ["consorsoffice-overrides", "consorsoffice-neutralize-external-font-urls", "consorsoffice-ko-locale-overrides", "consorsoffice-static-assets"]) {
    assert.ok(vite.includes(`name: '${name}'`), `${name} plugin name`);
  }
  assert.match(vite, /replacements\.set\(normalizePath\(resolve\(upstreamSrc, `\$\{id\}\.ts`\)\), normalizePath\(resolve\(overlaySrc, `\$\{id\}\.ts`\)\)\)/);
  const neutralizer = /function neutralizeExternalFontUrls\(\): Plugin \{([\s\S]*?)\n\}/.exec(vite)?.[1];
  assert.ok(neutralizer, "external font URL plugin");
  assert.ok(neutralizer.includes("includes('/core/generated/font-rule-projections/')"));
  assert.ok(neutralizer.includes("'blocked-external-font:'"));
  assert.ok(neutralizer.includes("'blocked-external-font://'"));
  assert.match(vite, /endsWith\('\/i18n\/locales\/ko\.ts'\)/);
  assert.match(vite, /applyKoOverrides\(code, overrides\)/);
  assert.match(vite, /file\.source = file\.source\.replaceAll\('url\(\/images\/', 'url\(\.\.\/images\/'\)/);
  assert.match(vite, /rel\.replace\(\/\^public\\\/\/, ''\)/);
  assert.match(vite, /\['\.html', '\.css', '\.js'\]\.flatMap\(\(extension\) => listFiles\(staticDir, extension\)\)/);
  assert.match(vite, /listFiles\(fontsDir, '\.woff2'\)/);
  assert.match(vite, /listFiles\(resolve\(fontsDir, 'licenses'\), '\.txt'\)/);

  const staticDir = path.join(REPO, APP, "static");
  const staticFiles = fs.readdirSync(staticDir).filter((name) => fs.statSync(path.join(staticDir, name)).isFile());
  assert.ok(staticFiles.length > 0);
  for (const name of staticFiles) {
    assert.match(name, /\.(?:html|css|js)$/, `${name} is emitted by the static asset list`);
  }
  assert.match(read(`${APP}/static/print.html`), /<link rel="stylesheet" href="print-loading\.css">/);
  assert.ok(fs.existsSync(path.join(staticDir, "print-loading.css")));
  assert.ok(fs.readdirSync(path.join(REPO, "assets/fonts")).some((name) => name.endsWith(".woff2")));
  assert.ok(fs.readdirSync(path.join(REPO, "assets/fonts/licenses")).some((name) => name.endsWith(".txt")));
});

test("dev server stays loopback-only and allows the whole upstream checkout", () => {
  const vite = read(VITE_CONFIG);
  assert.match(vite, /const upstreamRoot = resolve\(upstreamStudio, '\.\.'\);/);
  assert.doesNotMatch(vite, /\bupstreamPublic\b/, "unused upstreamPublic variable stays removed");
  const serverBlock = /server:\s*\{([\s\S]*?)\n    \},/.exec(vite)?.[1];
  assert.ok(serverBlock, "server block");
  assert.match(serverBlock, /host: '127\.0\.0\.1'/);
  assert.match(serverBlock, /port: 7711/);
  assert.match(serverBlock, /fs: \{ allow: \[here, upstreamRoot, resolve\(vendorWasm, '\.\.'\), fontsDir\] \}/);
  assert.doesNotMatch(serverBlock, /allow:\s*\[[^\]]*['"]\/['"]/, "no filesystem root allow entry");
});

test("candidate Vite config stays isolated and matches the bump probe invocation", () => {
  const candidate = read(CANDIDATE_CONFIG);
  const probe = read("scripts/rhwp-bump-check.mjs");
  assert.match(candidate, /import \{ buildStudioViteConfig \} from '\.\/vite\.config\.ts';/);
  assert.match(candidate, /import \{ existsSync \} from 'node:fs';/);
  assert.match(candidate, /import \{ isAbsolute, resolve \} from 'node:path';/);
  const envNames = [...new Set(candidate.match(/EO_RHWP_CANDIDATE_[A-Z_]+/g) ?? [])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  assert.deepEqual(envNames, [
    "EO_RHWP_CANDIDATE_OUT_DIR",
    "EO_RHWP_CANDIDATE_UPSTREAM_DIR",
    "EO_RHWP_CANDIDATE_VERSION",
    "EO_RHWP_CANDIDATE_WASM_DIR",
  ]);
  for (const name of envNames) assert.ok(probe.includes(`${name}:`), `bump probe sets ${name}`);
  assert.match(candidate, /requireAbsolutePath\('EO_RHWP_CANDIDATE_UPSTREAM_DIR'\)/);
  assert.match(candidate, /requireAbsolutePath\('EO_RHWP_CANDIDATE_WASM_DIR'\)/);
  assert.match(candidate, /requireAbsolutePath\('EO_RHWP_CANDIDATE_OUT_DIR'\)/);
  assert.match(candidate, /\/\^\\d\{1,4\}\\\.\\d\{1,4\}\\\.\\d\{1,4\}\$\//);
  assert.match(candidate, /existsSync\(vendorWasm\)/);
  assert.match(candidate, /existsSync\(resolve\(upstreamStudio, 'src'\)\)/);
  assert.match(candidate, /verifyBaseline: false/);
  assert.match(probe, /path\.join\(appDir, "node_modules\/vite\/bin\/vite\.js"\), "build", "--config", "vite\.candidate\.config\.ts"/);
  assert.doesNotMatch(read("scripts/build-hwp-studio.mjs"), /vite\.candidate\.config/);
  assert.doesNotMatch(read(`${APP}/package.json`), /vite\.candidate\.config/);
});

test("build output paths, manifest schema and build commands agree", () => {
  const vite = read(VITE_CONFIG);
  const buildScript = read("scripts/build-hwp-studio.mjs");
  const packageJson = JSON.parse(read(`${APP}/package.json`));
  const tauri = JSON.parse(read("crates/consorsoffice-desktop/tauri.conf.json"));

  assert.equal(DEFAULT_BUNDLE_DIR, path.join(REPO, "crates/consorsoffice-app/ui/hwp-studio"));
  assert.equal(ASSET_MANIFEST, "asset-manifest.json");
  assert.match(vite, /outDir: resolve\(repoRoot, 'crates\/consorsoffice-app\/ui\/hwp-studio'\)/);
  const frontendDist = path.resolve(REPO, "crates/consorsoffice-desktop", tauri.build.frontendDist);
  assert.equal(path.join(frontendDist, "hwp-studio"), DEFAULT_BUNDLE_DIR);
  assert.equal(packageJson.scripts.build, "vite build");
  assert.match(buildScript, /writeFileSync\(path\.join\(dir, ASSET_MANIFEST\), `\$\{JSON\.stringify\(\{ schemaVersion: 1, files \}, null, 2\)\}\\n`\)/);
  assert.match(buildScript, /checkBundle\(DEFAULT_BUNDLE_DIR\)/);
  assert.match(buildScript, /run\("vite build", \[path\.join\(APP_DIR, "node_modules\/vite\/bin\/vite\.js"\), "build"\]\)/);
  assert.match(buildScript, /cwd: APP_DIR/);
});

test("docs and CI build commands reference existing scripts and known flags", () => {
  const buildFlags = new Set(["--skip-install", "--no-check"]);
  const invocations = [];
  for (const rel of DOC_AND_CI_FILES) {
    const text = read(rel);
    for (const match of text.matchAll(/node\s+(scripts\/[A-Za-z0-9_./-]+\.mjs)/g)) {
      const target = path.join(REPO, match[1]);
      assert.ok(fs.existsSync(target) && fs.statSync(target).isFile(), `${rel}: missing ${match[1]}`);
    }
    for (const match of text.matchAll(/node\s+scripts\/build-hwp-studio\.mjs([^\n]*)/g)) {
      const args = (match[1].split("#")[0].split("&&")[0].match(/--[a-z-]+/g) ?? []);
      for (const flag of args) assert.ok(buildFlags.has(flag), `${rel}: unknown build-hwp-studio flag ${flag}`);
      invocations.push(rel);
    }
  }
  assert.ok(invocations.includes("README.md"));
  assert.ok(invocations.includes("docs/DEVELOPMENT.md"));
  assert.ok(invocations.some((rel) => rel.startsWith(".github/workflows/")));
  assert.ok(invocations.some((rel) => rel.startsWith(".github/actions/")));
  const design = read("docs/rhwp-integration-design.md");
  assert.match(design, /vite \^8\.4\.4/);
  assert.match(design, /envPrefix: \[\]/);
  assert.doesNotMatch(design, /RHWP_DISABLE_EXTERNAL_WEBFONTS|RHWP_WITHOUT_HWPCTRL/);
});

test("Vite config files stay registered as required and non-override files", () => {
  const hygiene = read("scripts/check-repo-hygiene.mjs");
  assert.ok(hygiene.includes(`"${VITE_CONFIG}"`));
  assert.ok(hygiene.includes(`"${CANDIDATE_CONFIG}"`));
  const overrides = read("scripts/hwp-studio-overrides.mjs");
  assert.ok(overrides.includes(`"${VITE_ENV.slice(APP.length + 1)}"`), "vite-env.d.ts is declared non-override");
  const manifest = JSON.parse(read("config/rhwp-studio-overrides.json"));
  assert.equal(manifest.overrides.some((entry) => `${APP}/src/${entry.id}.ts` === VITE_ENV), false);
  assert.ok(exists(VITE_ENV), "vite-env.d.ts exists");
});
