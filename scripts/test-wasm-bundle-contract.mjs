// Contract tests for the hwp-studio WASM bundle: vendored artifact paths, loader wiring, budget,
// CI build order, and documentation cross-references. File contents and hashes remain owned by
// verify-rhwp-core.mjs, check-repo-hygiene.mjs and the existing bundle/schema suites.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { ASSET_MANIFEST, BUDGET_BYTES, DEFAULT_BUNDLE_DIR } from "./check-hwp-studio-bundle.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BUNDLE_DIR_REL = "crates/consorsoffice-app/ui/hwp-studio";
const VENDOR_DIR_REL = "vendor/rhwp-core";
const WASM_REL = `${VENDOR_DIR_REL}/rhwp_bg.wasm`;
const LOADER_REL = `${VENDOR_DIR_REL}/rhwp.js`;
const PROVENANCE_REL = `${VENDOR_DIR_REL}/PROVENANCE.json`;
const BUDGET_BYTES_EXPECTED = 20 * 1024 * 1024;
const CONTRACT_FILES = [
  ".github/actions/prepare-desktop-build/action.yml",
  ".github/workflows/ci.yml",
  ".github/workflows/ci-full.yml",
  ".github/workflows/release.yml",
  ".github/workflows/rhwp-upstream-check.yml",
  "README.md",
  "apps/hwp-studio/index.html",
  "apps/hwp-studio/package-lock.json",
  "apps/hwp-studio/package.json",
  "apps/hwp-studio/src/main.ts",
  "apps/hwp-studio/vite.candidate.config.ts",
  "apps/hwp-studio/vite.config.ts",
  "config/rhwp-upstream.json",
  "crates/consorsoffice-app/Cargo.toml",
  "crates/consorsoffice-app/build.rs",
  "crates/consorsoffice-app/src/hwp_bundle.rs",
  "crates/consorsoffice-app/src/http_server.rs",
  "crates/consorsoffice-desktop/build.rs",
  "crates/consorsoffice-desktop/src/studio_frame.rs",
  "crates/consorsoffice-desktop/tauri.conf.json",
  "docs/DEVELOPMENT.md",
  "docs/architecture.md",
  "docs/rhwp-integration-design.md",
  "scripts/build-hwp-studio.mjs",
  "scripts/check-hwp-studio-bundle.mjs",
  "scripts/checkout-rhwp.mjs",
  "scripts/hwp-studio-harness.mjs",
  "scripts/rhwp-bump-check.mjs",
  "scripts/vendor-rhwp-core.mjs",
  "scripts/verify-rhwp-core.mjs",
  "scripts/verify-rhwp-upstream.mjs",
  LOADER_REL,
  PROVENANCE_REL,
  WASM_REL,
];
const DOC_SCAN_FILES = ["README.md", "docs/DEVELOPMENT.md", "docs/architecture.md", "docs/rhwp-integration-design.md"];
const EXTERNAL_DOC_PREFIXES = ["apps/studio-host/", "apps/desktop/", "docs/operations/"];
const EXTERNAL_DOC_PATHS = new Set([".github/workflows/npm-publish.yml"]);
const DOC_PATH_RE =
  /(?<![A-Za-z0-9_./-])((?:\.github\/workflows\/|scripts\/|config\/|crates\/|apps\/|vendor\/|assets\/)[A-Za-z0-9_./@-]+?\.(?:d\.ts|json|toml|yaml|mjs|yml|wasm|md|ts|rs|html|css|js|svg|png|woff2|txt))(?![A-Za-z0-9_./-])/g;

function read(rel) {
  return readText(path.join(REPO, rel));
}

function docPathProblems(sources) {
  const errors = [];
  for (const [rel, text] of sources) {
    for (const line of text.split("\n")) {
      for (const match of line.matchAll(DOC_PATH_RE)) {
        const target = match[1];
        if (EXTERNAL_DOC_PATHS.has(target) || EXTERNAL_DOC_PREFIXES.some((prefix) => target.startsWith(prefix))) continue;
        if (!fs.existsSync(path.join(REPO, target))) errors.push(`${rel}: missing referenced path ${target}`);
      }
    }
  }
  return errors;
}

function jobsOf(text) {
  return text
    .slice(text.indexOf("\njobs:\n") + 1)
    .split(/\n(?= {2}[a-z][\w-]*:\s*(?:#.*)?\n)/)
    .slice(1);
}

function jobBlocksOf(rel) {
  const text = read(rel);
  if (!text.includes("\njobs:\n")) return [["action", text]];
  return jobsOf(text).map((block) => [block.match(/^ {2}([\w-]+):/)[1], block]);
}

test("every WASM bundle contract file exists, is readable, and is not empty", () => {
  for (const rel of CONTRACT_FILES) {
    const full = path.join(REPO, rel);
    assert.ok(fs.existsSync(full), `${rel} is missing`);
    assert.ok(fs.statSync(full).isFile(), `${rel} must be a regular file`);
    assert.ok(fs.readFileSync(full, "utf8").length > 0, `${rel} must not be empty`);
  }
});

test("the vendored WASM loader, Vite alias, build output, harness, and Rust serving paths agree", () => {
  assert.equal(DEFAULT_BUNDLE_DIR, path.join(REPO, BUNDLE_DIR_REL));
  assert.equal(ASSET_MANIFEST, "asset-manifest.json");
  assert.equal(BUDGET_BYTES, BUDGET_BYTES_EXPECTED);

  const loader = read(LOADER_REL);
  const loaderWasm = /module_or_path = new URL\('([^']+\.wasm)', import\.meta\.url\);/.exec(loader)?.[1];
  assert.equal(loaderWasm, "rhwp_bg.wasm", "the vendored loader must resolve the vendored WASM by relative URL");
  assert.ok(fs.existsSync(path.join(REPO, VENDOR_DIR_REL, loaderWasm)));

  const vite = read("apps/hwp-studio/vite.config.ts");
  assert.match(vite, /vendorWasm: resolve\(repoRoot, 'vendor\/rhwp-core\/rhwp\.js'\)/);
  assert.match(vite, /outDir: resolve\(repoRoot, 'crates\/consorsoffice-app\/ui\/hwp-studio'\)/);
  assert.match(vite, /\{\s*find:\s*'@wasm\/rhwp\.js',\s*replacement:\s*vendorWasm\s*\}/);
  assert.match(vite, /fs:\s*\{\s*allow:\s*\[[^\]]*resolve\(vendorWasm, '\.\.'\)/);

  const wasmImports = new Set();
  for (const entry of fs.readdirSync(path.join(REPO, "apps/hwp-studio/src"), { recursive: true })) {
    if (typeof entry !== "string" || !/\.(?:ts|tsx)$/.test(entry)) continue;
    const source = read(path.join("apps/hwp-studio/src", entry));
    for (const match of source.matchAll(/from\s+['"](@wasm\/[^'"]+)['"]/g)) wasmImports.add(match[1]);
  }
  assert.deepEqual([...wasmImports].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)), ["@wasm/rhwp.js"], "every @wasm import must use the aliased entry");

  const candidate = read("apps/hwp-studio/vite.candidate.config.ts");
  assert.match(candidate, /buildStudioViteConfig/);
  assert.match(candidate, /const vendorWasm = resolve\(candidateWasmDir, 'rhwp\.js'\);/);
  assert.match(candidate, /EO_RHWP_CANDIDATE_WASM_DIR/);
  assert.match(candidate, /verifyBaseline: false/);
  const bumpCheck = read("scripts/rhwp-bump-check.mjs");
  for (const key of ["EO_RHWP_CANDIDATE_UPSTREAM_DIR", "EO_RHWP_CANDIDATE_WASM_DIR", "EO_RHWP_CANDIDATE_OUT_DIR", "EO_RHWP_CANDIDATE_VERSION"]) {
    assert.ok(bumpCheck.includes(`${key}:`), `candidate staging must pass ${key}`);
  }

  const checker = read("scripts/check-hwp-studio-bundle.mjs");
  assert.ok(checker.includes('path.join(REPO, "vendor/rhwp-core/rhwp_bg.wasm")'));
  assert.match(checker, /checkWasm\(dir, files, vendorWasm, errors\)/);
  assert.match(checker, /rel\.startsWith\("fonts\/"\)/);

  const build = read("scripts/build-hwp-studio.mjs");
  assert.match(build, /if \(!args\.has\("--no-check"\)\)/);
  assert.match(build, /checkBundle\(DEFAULT_BUNDLE_DIR\)/);

  const harness = read("scripts/hwp-studio-harness.mjs");
  assert.ok(harness.includes('path.join(REPO, "crates/consorsoffice-app/ui/hwp-studio")'));
  assert.ok(harness.includes('path.join(REPO, "vendor/rhwp-core/rhwp_bg.wasm")'));
  assert.match(harness, /\.wasm": "application\/wasm"/);
  assert.match(harness, /url\.pathname\.startsWith\("\/hwp-studio\/"\)/);

  const appCargo = read("crates/consorsoffice-app/Cargo.toml");
  assert.match(appCargo, /^embed-hwp-studio = \["embed-webui"\]$/m);
  assert.match(appCargo, /^default = \["embed-webui", "bench"\]$/m, "the editor bundle embedding stays off by default");

  const appBuild = read("crates/consorsoffice-app/build.rs");
  assert.ok(appBuild.includes('let bundle = manifest.join("ui/hwp-studio");'));
  assert.ok(appBuild.includes('bundle.join("index.html").is_file() || !bundle.join("asset-manifest.json").is_file()'));
  assert.match(appBuild, /include_bytes!/);

  const desktopBuild = read("crates/consorsoffice-desktop/build.rs");
  assert.ok(desktopBuild.includes('join("../consorsoffice-app/ui/hwp-studio")'));
  assert.match(desktopBuild, /for required in \["index\.html", "asset-manifest\.json"\]/);

  const conf = JSON.parse(read("crates/consorsoffice-desktop/tauri.conf.json"));
  assert.equal(conf.build.frontendDist, "../consorsoffice-app/ui");
  assert.equal(path.resolve(REPO, "crates/consorsoffice-desktop", conf.build.frontendDist, "hwp-studio"), DEFAULT_BUNDLE_DIR);

  const bundleRs = read("crates/consorsoffice-app/src/hwp_bundle.rs");
  assert.ok(bundleRs.includes('pub const BUNDLE_URL_PREFIX: &str = "/hwp-studio/";'));
  assert.match(bundleRs, /STUDIO_CSP: &str = "[^"]*'wasm-unsafe-eval'/);
  assert.match(bundleRs, /eq_ignore_ascii_case\("wasm"\)[\s\S]{0,120}"application\/wasm"/);
  assert.match(bundleRs, /if !has\("index\.html"\) \|\| !has\("\.wasm"\) \|\| !has\("asset-manifest\.json"\)/);
  assert.match(bundleRs, /roots\.push\(Path::new\(env!\("CARGO_MANIFEST_DIR"\)\)\.join\("ui\/hwp-studio"\)\);/);

  const serve = read("crates/consorsoffice-app/src/http_server.rs");
  assert.match(serve, /path\.starts_with\(hwp_bundle::BUNDLE_URL_PREFIX\)/);
  assert.match(serve, /hwp_bundle::sanitize_relative_path\(path_only\)\.and_then\(\|rel\| hwp_bundle::lookup\(&rel\)\)/);
  const studioFrame = read("crates/consorsoffice-desktop/src/studio_frame.rs");
  assert.match(studioFrame, /is_bundle_request_path/);
  assert.match(studioFrame, /studio_csp_for_origin/);

  const host = read("crates/consorsoffice-app/ui/hwp-host.js");
  assert.ok(host.includes('const STUDIO_SRC = "./hwp-studio/index.html";'));
});

test("the bundle budget is exactly 20 MiB excluding fonts and bounds the vendored WASM", () => {
  assert.equal(BUDGET_BYTES, BUDGET_BYTES_EXPECTED);
  const provenance = JSON.parse(read(PROVENANCE_REL));
  const wasmEntry = provenance.artifacts?.["rhwp_bg.wasm"];
  assert.ok(wasmEntry, "PROVENANCE.json must list the WASM artifact");
  assert.equal(wasmEntry.bytes, fs.statSync(path.join(REPO, WASM_REL)).size);
  assert.ok(wasmEntry.bytes < BUDGET_BYTES, `vendored WASM ${wasmEntry.bytes} must stay under the ${BUDGET_BYTES} budget`);

  const design = read("docs/rhwp-integration-design.md");
  const groupDigits = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  assert.ok(design.includes("20 MiB"), "the design document must state the font-excluded 20 MiB budget");
  assert.ok(design.includes(groupDigits(BUDGET_BYTES)), "the design document must record the exact budget in bytes");
  assert.ok(design.includes(groupDigits(wasmEntry.bytes)), "the design document must record the current vendored WASM byte count");
});

test("every CI bundle build follows checkout, fails closed, and runs the static bundle check", () => {
  const files = [
    ".github/actions/prepare-desktop-build/action.yml",
    ".github/workflows/ci.yml",
    ".github/workflows/ci-full.yml",
    ".github/workflows/release.yml",
  ];
  let buildSteps = 0;
  for (const rel of files) {
    for (const [name, block] of jobBlocksOf(rel)) {
      let cursor = 0;
      while (true) {
        const buildIndex = block.indexOf("node scripts/build-hwp-studio.mjs", cursor);
        if (buildIndex < 0) break;
        buildSteps += 1;
        const checkoutIndex = block.lastIndexOf("node scripts/checkout-rhwp.mjs", buildIndex);
        assert.ok(checkoutIndex >= 0, `${rel} ${name}: build-hwp-studio must be preceded by checkout-rhwp`);
        const buildLine = block.slice(block.lastIndexOf("\n", buildIndex) + 1, block.indexOf("\n", buildIndex));
        assert.doesNotMatch(buildLine, /--no-check\b/, `${rel} ${name}: CI must not skip the static bundle check`);
        cursor = buildIndex + 1;
      }
    }
  }
  assert.ok(buildSteps >= 6, `expected bundle builds in CI/release, found ${buildSteps}`);

  for (const rel of [".github/workflows/ci.yml", ".github/workflows/ci-full.yml"]) {
    const jobs = new Map(jobBlocksOf(rel));
    const checks = jobs.get("checks");
    assert.ok(checks, `${rel} defines checks`);
    assert.match(checks, /node scripts\/verify-rhwp-core\.mjs/, `${rel} checks must verify the vendored WASM`);
    assert.match(checks, /node scripts\/verify-fonts\.mjs/, `${rel} checks must verify the bundled fonts`);

    const hwpBundle = jobs.get("hwp-bundle");
    assert.ok(hwpBundle, `${rel} defines hwp-bundle`);
    const buildIndex = hwpBundle.indexOf("node scripts/build-hwp-studio.mjs");
    const checkIndex = hwpBundle.indexOf("node scripts/check-hwp-studio-bundle.mjs");
    assert.ok(buildIndex >= 0 && checkIndex > buildIndex, `${rel} hwp-bundle checks the built bundle after building it`);
    assert.match(
      hwpBundle,
      /name:\s*hwp-studio-bundle[\s\S]{0,200}path:\s*crates\/consorsoffice-app\/ui\/hwp-studio/,
      `${rel} hwp-bundle uploads the generated bundle directory`,
    );
    assert.match(hwpBundle, /if-no-files-found:\s*error/, `${rel} hwp-bundle fails when the generated bundle is missing`);
  }

  const prepare = read(".github/actions/prepare-desktop-build/action.yml");
  const prepareBuild = prepare.indexOf("node scripts/build-hwp-studio.mjs");
  const prepareTest = prepare.indexOf("cargo test --workspace --locked");
  const prepareSelfTest = prepare.indexOf("cargo run --locked -p consorsoffice-app -- --self-test");
  assert.ok(prepareBuild >= 0 && prepareBuild < prepareTest, "the release gate builds the editor bundle before Rust tests");
  assert.ok(prepareBuild < prepareSelfTest, "the release gate builds the editor bundle before the engine self-test");

  const releaseJobs = new Map(jobBlocksOf(".github/workflows/release.yml"));
  for (const jobName of ["release-macos", "build-windows-release", "build-linux-release"]) {
    const job = releaseJobs.get(jobName);
    assert.ok(job, `release.yml defines ${jobName}`);
    const actionIndex = job.indexOf("./.github/actions/prepare-desktop-build");
    const tauriIndex = job.search(/tauri\.js"\s+build/);
    assert.ok(actionIndex >= 0, `${jobName} runs prepare-desktop-build`);
    assert.ok(tauriIndex > actionIndex, `${jobName} prepares the editor bundle before the Tauri build`);
  }

  const upstreamCheck = read(".github/workflows/rhwp-upstream-check.yml");
  assert.match(upstreamCheck, /--stage-bundle/, "the upstream bump check stages a candidate bundle");
  assert.match(upstreamCheck, /--candidate-wasm/, "the upstream bump check uses the candidate WASM");
  assert.doesNotMatch(upstreamCheck, /node scripts\/build-hwp-studio\.mjs/, "the upstream bump check must not build into the pinned bundle");
});

test("bundle paths referenced in active documentation exist and stale bundle references stay removed", () => {
  const sources = DOC_SCAN_FILES.map((rel) => [rel, read(rel)]);
  assert.deepEqual(docPathProblems(sources), []);

  const design = read("docs/rhwp-integration-design.md");
  for (const stale of [
    "rhwp-wasm-rebuild.yml",
    "--features hwp-studio",
    "`hwp-studio`(기본 off)",
    "vite ^8.3.2",
    "typescript ^7.0.2",
    "11,803,733",
    "11.8 MB",
  ]) {
    assert.equal(design.includes(stale), false, `stale bundle reference remains in docs/rhwp-integration-design.md: ${stale}`);
  }
  assert.ok(design.includes(".github/workflows/rhwp-upstream-check.yml"), "the design document names the actual candidate check workflow");
  assert.ok(design.includes("embed-hwp-studio"), "the design document names the actual embedding feature");

  const problems = docPathProblems(
    new Map([
      ["docs/synthetic.md", "run node scripts/missing-bundle.mjs and see `.github/workflows/missing.yml` plus `apps/studio-host/upstream.ts`.\n"],
    ]),
  );
  assert.deepEqual(problems, [
    "docs/synthetic.md: missing referenced path scripts/missing-bundle.mjs",
    "docs/synthetic.md: missing referenced path .github/workflows/missing.yml",
  ]);
});
