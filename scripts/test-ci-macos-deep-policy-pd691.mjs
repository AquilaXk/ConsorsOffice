// PD-691 contract: macOS deep-test P2 decisions. The current cache surface stays within the 10 GiB
// budget by source inspection, no macOS runner job is added for native UI automation or menu/file
// association GUI runs, app universal builds stay absent, and the static/Rust/smoke substitutes remain.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { byCodeUnits } from "./quicklook-config.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

function listYamlFiles(dirRel) {
  const full = path.join(REPO, dirRel);
  const results = [];
  for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
    const rel = path.posix.join(dirRel, entry.name);
    if (entry.isDirectory()) {
      const actionFile = path.posix.join(rel, "action.yml");
      if (fs.existsSync(path.join(REPO, actionFile))) results.push(actionFile);
    } else if (entry.isFile() && (entry.name.endsWith(".yml") || entry.name.endsWith(".yaml"))) {
      results.push(rel);
    }
  }
  return results.sort(byCodeUnits);
}

function splitJobs(workflow) {
  const jobsSection = workflow.slice(workflow.indexOf("\njobs:\n") + 1);
  return jobsSection
    .split(/\n(?= {2}[a-z][\w-]*:\s*(?:#.*)?\n)/)
    .slice(1)
    .map((block) => ({ name: block.match(/^ {2}([\w-]+):/)[1], block }));
}

function extractStepBlock(lines, lineIndex) {
  let start = lineIndex;
  while (start > 0 && !/^\s*-\s+/.test(lines[start])) start -= 1;
  const baseIndent = lines[start].search(/\S/);
  let end = start + 1;
  while (end < lines.length) {
    const line = lines[end];
    if (line.trim() !== "") {
      const indent = line.search(/\S/);
      if (indent < baseIndent || (/^\s*-\s+/.test(line) && indent <= baseIndent)) break;
    }
    end += 1;
  }
  return lines.slice(start, end).join("\n");
}

const workflowFiles = listYamlFiles(".github/workflows");
const actionFiles = listYamlFiles(".github/actions");
const allCiYaml = [...workflowFiles, ...actionFiles];
const workflowEntries = workflowFiles.map((rel) => [rel, read(rel)]);

const EXPECTED_CACHE_KEYS = [
  "cargo-audit-${{ env.CARGO_AUDIT_VERSION }}-${{ runner.os }}-${{ runner.arch }}",
  "fuzz-nightly-${{ matrix.target }}",
  "macos-rust-fallback-${{ steps.rust.outputs.version }}-${{ steps.cargo-key.outputs.key }}",
  "npm-${{ runner.os }}-${{ runner.arch }}-${{ hashFiles('apps/hwp-studio/package-lock.json', 'scripts/tauri-cli/package-lock.json') }}",
  "rhwp-bump-${{ steps.rust.outputs.version }}",
  "rust-${{ steps.rust.outputs.version }}",
  "rust-${{ steps.rust.outputs.version }}-${{ inputs.cache-key }}",
  "rust-${{ steps.rust.outputs.version }}-quicklook",
  "tauri-tools-${{ runner.os }}-${{ runner.arch }}-cli-${{ inputs.tauri-cli-version }}",
  "wasm-pack-${{ steps.probe.outputs.wasm_pack_version }}-${{ runner.os }}-${{ runner.arch }}",
  "webkit-${{ runner.os }}-ubuntu-22.04-${{ runner.arch }}-pw-${{ env.PLAYWRIGHT_VERSION }}",
  "win-rust-fallback-${{ steps.rust.outputs.version }}-${{ steps.cargo-key.outputs.key }}",
];

test("the cache surface stays within the pinned key families and macOS keeps only existing bounded caches", () => {
  let rustCacheCount = 0;
  let combinedCacheCount = 0;
  let cacheSaveCount = 0;
  let cacheRestoreCount = 0;
  const keys = new Set();
  for (const rel of allCiYaml) {
    const lines = read(rel).split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (line.includes("Swatinem/rust-cache@")) rustCacheCount += 1;
      if (/uses:\s*actions\/cache@/.test(line)) combinedCacheCount += 1;
      if (/uses:\s*actions\/cache\/save@/.test(line)) cacheSaveCount += 1;
      if (/uses:\s*actions\/cache\/restore@/.test(line)) cacheRestoreCount += 1;
      const key = line.match(/^\s+key:\s*(.+?)\s*$/);
      if (key) keys.add(key[1]);
    }
  }
  assert.deepEqual([...keys].sort(byCodeUnits), EXPECTED_CACHE_KEYS, "no new cache key family is added to the repository cache budget");
  assert.equal(rustCacheCount, 13, "Rust cache declarations stay at the pinned count after folding the duplicate Linux job (PD-729)");
  assert.equal(combinedCacheCount, 2, "combined cache actions stay at the pinned count");
  assert.equal(cacheSaveCount, 7, "explicit cache save steps stay at the pinned count");
  assert.equal(cacheRestoreCount, 11, "explicit cache restore steps stay at the pinned count");

  const jobs = Object.fromEntries(splitJobs(read(".github/workflows/ci-full.yml")).map((job) => [job.name, job.block]));
  const verify = jobs.verify;
  const verifyQuicklook = jobs["verify-quicklook"];
  assert.equal((verify.match(/Swatinem\/rust-cache@/g) ?? []).length, 1, "verify keeps one Rust cache");
  assert.equal((verify.match(/actions\/cache\/restore@/g) ?? []).length, 1, "verify keeps one fallback restore");
  assert.equal((verify.match(/actions\/cache\/save@/g) ?? []).length, 1, "verify keeps one failure-only fallback save");
  assert.equal(/actions\/cache@/.test(verify), false, "verify adds no combined cache action");
  assert.equal((verifyQuicklook.match(/Swatinem\/rust-cache@/g) ?? []).length, 1, "verify-quicklook keeps one Quick Look Rust cache");
  assert.equal(/actions\/cache/.test(verifyQuicklook), false, "verify-quicklook adds no extra cache step");

  const expectedFallbackPaths = [
    "~/.cargo/registry/index",
    "~/.cargo/registry/cache",
    "~/.cargo/git/db",
    "target/debug/deps",
    "target/debug/build",
    "target/release/deps",
    "target/release/build",
  ];
  const verifyLines = verify.split("\n");
  const fallbackBlocks = verifyLines
    .map((line, index) => (/uses:\s*actions\/cache\/(?:restore|save)@/.test(line) ? extractStepBlock(verifyLines, index) : null))
    .filter(Boolean);
  assert.equal(fallbackBlocks.length, 2, "verify declares one fallback restore and one fallback save step");
  for (const block of fallbackBlocks) {
    const blockLines = block.split("\n");
    const pathLine = blockLines.findIndex((line) => /^\s+path:\s*\|/.test(line));
    assert.ok(pathLine >= 0, "fallback cache step lists its paths");
    const pathIndent = blockLines[pathLine].search(/\S/);
    const cachedPaths = [];
    for (let i = pathLine + 1; i < blockLines.length; i += 1) {
      if (!blockLines[i].trim()) continue;
      if (blockLines[i].search(/\S/) <= pathIndent) break;
      cachedPaths.push(blockLines[i].trim());
    }
    assert.deepEqual(
      cachedPaths,
      expectedFallbackPaths,
      "the macOS fallback cache stays limited to Cargo and dependency/build directories",
    );
    assert.doesNotMatch(block, /DerivedData|xcuserdata|Simulator/i, "no native UI test derived-data or simulator cache is added");
  }

  const releaseMacos = read(".github/workflows/release.yml").slice(
    read(".github/workflows/release.yml").indexOf("  release-macos:"),
    read(".github/workflows/release.yml").indexOf("  build-windows-release:"),
  );
  assert.equal(/uses:\s*actions\/cache/.test(releaseMacos), false, "release-macos uses only the shared prepare action's caches");
  assert.match(releaseMacos, /uses: \.\/\.github\/actions\/prepare-desktop-build/, "release-macos still uses the shared bounded Rust/npm cache action");
});

test("no new macOS runner job is added for native UI automation or menu/file association GUI suites", () => {
  const macJobs = [];
  for (const [rel, text] of workflowEntries) {
    for (const job of splitJobs(text)) {
      const runsOnMac = /^\s{4}runs-on:\s*macos-/m.test(job.block);
      const matrixMac = /^\s{4}runs-on:\s*\$\{\{\s*matrix\.runner\s*\}\}/m.test(job.block) && /^\s+runner:\s*macos-/m.test(job.block);
      if (runsOnMac || matrixMac) macJobs.push(`${path.posix.basename(rel)}:${job.name}`);
    }
  }
  assert.deepEqual(macJobs.sort(byCodeUnits), ["ci-full.yml:verify", "ci-full.yml:verify-quicklook", "release-artifact-smoke.yml:macos-updater-verify", "release.yml:release-macos", "release.yml:smoke-macos-intel"]);

  const jobs = Object.fromEntries(splitJobs(read(".github/workflows/ci-full.yml")).map((job) => [job.name, job.block]));
  assert.match(jobs.verify, /cargo nextest run -p consorsoffice-desktop/, "verify keeps the Rust menu and open-path tests");
  assert.match(jobs.verify, /--smoke &/, "verify keeps the smoke run");
  assert.match(jobs.verify, /node scripts\/verify-macos-bundle\.mjs/, "verify keeps the Info.plist association check");
  const releaseMacos = read(".github/workflows/release.yml").slice(
    read(".github/workflows/release.yml").indexOf("  release-macos:"),
    read(".github/workflows/release.yml").indexOf("  build-windows-release:"),
  );
  assert.match(releaseMacos, /node scripts\/verify-macos-bundle\.mjs/, "release-macos keeps the Info.plist association check");
  assert.match(releaseMacos, /--smoke &/, "release-macos keeps the smoke run");
});

test("menu and file association substitutes stay wired without GUI runtime tests", () => {
  const associations = read("scripts/desktop-file-associations.mjs");
  assert.match(associations, /export function checkMacInfoPlist\(info, conf\)/);
  assert.match(associations, /CFBundleDocumentTypes/);
  assert.match(associations, /UTExportedTypeDeclarations|LSItemContentTypes/);

  const bundleVerifier = read("scripts/verify-macos-bundle.mjs");
  assert.match(bundleVerifier, /import \{ checkMacInfoPlist \} from "\.\/desktop-file-associations\.mjs"/);
  assert.match(bundleVerifier, /checkMacInfoPlist\(info, conf\)/);

  const smokeSteps = read("crates/consorsoffice-desktop/src/smoke_steps.rs");
  assert.match(smokeSteps, /pub const MENU: &str = "menu"/);
  assert.match(smokeSteps, /pub fn menu_step\(app: &tauri::AppHandle\)/);
  assert.match(smokeSteps, /check_menu\(&installed\)\?/);

  const nativeMenuTests = read("crates/consorsoffice-desktop/src/native_menu/tests.rs");
  assert.match(nativeMenuTests, /fn menus_of\(kind: MenuKind\)/);
  const launchSourceTests = read("crates/consorsoffice-desktop/src/window_commands/tests/v030.rs");
  assert.match(launchSourceTests, /tauri::RunEvent::Opened \{ urls \}/);
  assert.match(launchSourceTests, /window_commands::open_urls\(app, urls\)/);
  const launchTests = read("crates/consorsoffice-desktop/src/window_commands/tests.rs");
  assert.match(launchTests, /fn finder_open_urls_keep_only_existing_local_files\(\)/);
});

test("app universal builds stay skipped while the existing Quick Look universal check stays separate", () => {
  const ci = read(".github/workflows/ci.yml");
  const ciFull = read(".github/workflows/ci-full.yml");
  assert.doesNotMatch(ci, /universal-apple-darwin|macos-universal|build-quicklook-macos\.mjs --universal/);
  assert.doesNotMatch(ciFull, /universal-apple-darwin|macos-universal/);
  const jobs = Object.fromEntries(splitJobs(ciFull).map((job) => [job.name, job.block]));
  assert.match(jobs.verify, /build-quicklook-macos\.mjs --arch arm64/, "verify builds only the host-architecture Quick Look slice");
  assert.match(jobs["verify-quicklook"], /build-quicklook-macos\.mjs --universal/, "verify-quicklook keeps its Quick Look universal slice check");
  const releaseMacos = read(".github/workflows/release.yml").slice(
    read(".github/workflows/release.yml").indexOf("  release-macos:"),
    read(".github/workflows/release.yml").indexOf("  build-windows-release:"),
  );
  assert.doesNotMatch(releaseMacos, /universal-apple-darwin|--universal|macos-universal/, "release-macos builds no universal app");
});

test("PD-691 records the cache pass, candidate skips, substitutes and unverified limits", () => {
  const policy = read("docs/policy-decisions.md");
  const sections = policy.split(/\r?\n(?=## PD-)/).filter((block) => block.startsWith("## PD-691:"));
  assert.equal(sections.length, 1, "PD-691 exists once");
  const section = sections[0];
  for (const token of [
    "10 GiB(10 GB)",
    "캐시 예산 패스",
    "네이티브 UI 자동화 스킵",
    "메뉴·파일 연결 GUI 실행 시험 스킵",
    "universal 앱 빌드 스킵",
    "유료 러너 스킵 유지",
    "PD-679",
    "PD-681",
    "PD-682",
    "scripts/test-ci-macos-deep-policy-pd691.mjs",
    "미확인",
    "Revisit when",
  ]) {
    assert.ok(section.includes(token), `PD-691 records ${token}`);
  }
  const development = read("docs/DEVELOPMENT.md");
  assert.match(development, /PD-691/);
  assert.match(development, /캐시 예산\(10 GiB\)/);
  const weights = JSON.parse(read("scripts/node-test-weights.json"));
  assert.ok(Number.isInteger(weights["test-ci-macos-deep-policy-pd691.mjs"]) && weights["test-ci-macos-deep-policy-pd691.mjs"] >= 1);
});
