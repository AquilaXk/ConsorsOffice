import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parseHarnessArgs } from "./hwp-studio-harness.mjs";
import { runCli as runMacosBundleCli } from "./verify-macos-bundle.mjs";
import { runCli as runQuicklookBundleCli } from "./verify-quicklook-bundle.mjs";
import { parseRuntimeArgs } from "./verify-quicklook-runtime.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPTS = path.join(REPO, "scripts");
const compareCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// Non-test modules under scripts/ that only export helpers and never run as a CLI.
const LIBRARY_MODULES = new Set([
  "bench-support.mjs",
  "bench-webui-actions.mjs",
  "bench-webui-common.mjs",
  "bench-webui-doc.mjs",
  "bench-webui-fixtures.mjs",
  "bench-webui-numfmt.mjs",
  "bench-webui-sheet.mjs",
  "bench-webui-support.mjs",
  "contributing-security-contract.mjs",
  "design-guard-known.mjs",
  "design-guard.mjs",
  "design-tokens.mjs",
  "docs-dir-contract.mjs",
  "docs-link-contract.mjs",
  "docs-meta-contract.mjs",
  "docs-site-contract.mjs",
  "desktop-file-associations.mjs",
  "github-meta-contract.mjs",
  "html-sink-rule.mjs",
  "hwp-studio-ko-overrides.mjs",
  "i18n-locale-contract.mjs",
  "hwp-studio-overrides.mjs",
  "ignore-contract.mjs",
  "intake-rules.mjs",
  "oss-names.mjs",
  "parity-summary-rule.mjs",
  "policy-decisions-contract.mjs",
  "prohibited-terms.mjs",
  "quicklook-config.mjs",
  "release-serve-rule.mjs",
  "rhwp-bump-report.mjs",
  "rhwp-local-patches.mjs",
  "rhwp-svg2pdf.mjs",
  "sort-comparator-rule.mjs",
  "tsconfig-contract.mjs",
  "updater-signatures.mjs",
  "verify-ui-vendor.mjs",
  "webui-css-selector.mjs",
  "webui-dom-harness.mjs",
  "workflow-command.mjs",
]);

const HELP_ENTRYPOINTS = new Set(["check-prepush.mjs", "check-security-local.mjs"]);

// Only these two scripts keep their usage line in an error message instead of the file header.
const ERROR_USAGE_ONLY = new Set(["cargo-audit-report.mjs", "post-release-check.mjs"]);

// CLI contract inventory: every direct entry point under scripts/, its documented options and subcommands.
const CLI_CONTRACT = {
  "audit-label-gap.mjs": {},
  "audit-windows-pe-imports.mjs": { options: ["--config"] },
  "bench-ab.mjs": {},
  "bench-profile.mjs": {
    options: ["--suite", "--case", "--input", "--repeat", "--seconds", "--top", "--incl", "--match", "--keep", "--from"],
  },
  "bench-run.mjs": {
    options: ["--runs", "--suite", "--work", "--json", "--only", "--docs", "--ref-bin", "--ref-skia-bin", "--app-bin"],
  },
  "bench-sheet-sparklines.mjs": {},
  "bench-sheet-undo.mjs": { options: ["--rows", "--cols", "--steps", "--json"] },
  "bench-shell-ui.mjs": { options: ["--runs", "--boot-runs", "--json", "--shots"] },
  "bench-ui-dom.mjs": { options: ["--base", "--runs", "--paras", "--nodes", "--json"] },
  "bench-ui-paths.mjs": { options: ["--rows", "--runs", "--region-rows", "--base", "--json"] },
  "bench-webui.mjs": {
    options: ["--app", "--chrome", "--ui", "--only", "--rows", "--cols", "--paras", "--slides", "--port", "--profile", "--json"],
  },
  "build-hwp-studio.mjs": { options: ["--skip-install", "--no-check"] },
  "build-quicklook-macos.mjs": { options: ["--arch", "--universal"] },
  "build-ui-chunks.mjs": { options: ["--check"] },
  "capture-site-media.mjs": { options: ["--only", "--ids", "--scheme", "--include-copilot", "--no-dotenv", "--out"] },
  "cargo-audit-report.mjs": { options: ["--report", "--allowlist"] },
  "cargo-cache-key.mjs": {},
  "check-commit-messages.mjs": {},
  "check-hwp-studio-bundle.mjs": {},
  "check-linux-glibc.mjs": { options: ["--ceiling"] },
  "check-prepush.mjs": {
    options: ["-h", "--help", "--skip-hygiene", "--skip-node", "--skip-quicklook", "--skip-rust", "--skip-semgrep", "--skip-webkit"],
  },
  "check-repo-hygiene.mjs": {},
  "check-security-local.mjs": {
    options: ["-h", "--help", "--npm-audit-only", "--semgrep-only", "--changed", "--base", "--sarif"],
  },
  "checkout-rhwp.mjs": { options: ["--dry-run", "--skip-vendor-check", "--source"] },
  "ci-full-alert.mjs": {},
  "ci-select-scope.mjs": { options: ["--json", "--files", "--github-output", "--event", "--base", "--head", "--shard"] },
  "drop-suppressed-sarif.mjs": {},
  "generate-desktop-icons.mjs": { options: ["--check", "--normalize-source"] },
  "generate-wasm-notices.mjs": {},
  "hwp-roundtrip-cdp.mjs": { options: ["--app", "--chrome", "--port", "--out"] },
  "hwp-studio-harness.mjs": { options: ["--keep-profile"] },
  "latest-guard.mjs": {},
  "macos-signing.mjs": {
    options: ["--app", "--dmg", "--dry-run"],
    commands: ["setup", "preflight", "notarize", "cleanup"],
  },
  "measure-rendering-fidelity.mjs": { options: ["--phase", "--shots-dir", "--out", "--strict"] },
  "merge-lcov.mjs": {},
  "post-release-check.mjs": { options: ["--repo", "--tag", "--expect-draft", "--expect-public", "--draft"] },
  "release-artifact-smoke.mjs": {
    options: ["--repo", "--event-tag", "--input-tag", "--github-output", "--dir", "--version", "--file", "--tag", "--platform"],
    commands: ["resolve", "verify", "verify-updater"],
  },
  "release-assets.mjs": {
    commands: ["bundles", "stage", "verify-platform", "manifest", "verify", "checksums"],
  },
  "release-notes.mjs": {},
  "release-timing-report.mjs": {},
  "retry-on-download-failure.mjs": {},
  "rhwp-bump-check.mjs": {
    options: [
      "--verify-workflow-local", "--report-only", "--stage-bundle", "--prepare-branch", "--worktree-dir", "--target",
      "--source", "--probe-dir", "--keep-checkout", "--allow-same-commit", "--fail-on-conflict",
      "--fail-on-candidate-failure", "--json-out", "--markdown-out", "--github-output", "--github-summary",
      "--result-json", "--wasm-built", "--bundle-checked", "--webkit-log", "--webkit-exit", "--candidate-checkout",
      "--candidate-wasm", "--stage-dir", "--candidate-version", "--skip-install",
    ],
  },
  "run-quicklook-tests.mjs": {},
  "shard-node-tests.mjs": {},
  "update-rhwp.mjs": { options: ["--dry-run", "--accept-overrides", "--sync-svg2pdf"] },
  "vendor-rhwp-core.mjs": { options: ["--wasm-pack", "--wasm-opt", "--rustflags", "--host"] },
  "verify-fonts.mjs": {},
  "verify-licenses.mjs": { options: ["--no-cargo"] },
  "verify-linux-appimage-smoke.mjs": { options: ["--log-dir"] },
  "verify-linux-bundles.mjs": { options: ["--signed", "--version"] },
  "verify-linux-pkg-install.mjs": { options: ["--root", "--log-dir"] },
  "verify-macos-bundle.mjs": { options: ["--arch", "--dmg", "--require-developer-id", "--team-id"] },
  "verify-macos-launch.mjs": { options: ["--log-dir"] },
  "verify-quicklook-bundle.mjs": { options: ["--archs", "--plug-ins", "--require-developer-id", "--team-id"] },
  "verify-quicklook-runtime.mjs": { options: ["--allow-runtime-unavailable", "--plug-ins-dir"] },
  "verify-rhwp-core.mjs": {},
  "verify-rhwp-upstream.mjs": {},
  "windows-gui-smoke.mjs": {
    options: ["--app", "--driver", "--webview2-version", "--fixture", "--capture-dir", "--require-lowered"],
  },
  "linux-gui-smoke/run.mjs": {},
  "webkit-dom/run.mjs": {},
};

function readScript(rel) {
  return fs.readFileSync(path.join(SCRIPTS, rel), "utf8");
}

function listTopLevelScripts() {
  return fs
    .readdirSync(SCRIPTS)
    .filter((name) => name.endsWith(".mjs") && !name.startsWith("test-"))
    .sort(compareCodeUnits);
}

function headerComments(source) {
  const lines = source.replace(/^#!.*\r?\n/, "").split(/\r?\n/);
  const out = [];
  let inBlock = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (inBlock) {
      out.push(line);
      if (trimmed.includes("*/")) inBlock = false;
      continue;
    }
    if (trimmed.startsWith("/*")) {
      out.push(line);
      inBlock = !trimmed.includes("*/");
      continue;
    }
    if (trimmed.startsWith("//")) {
      out.push(line);
      continue;
    }
    if (trimmed === "") continue;
    break;
  }
  return out.join("\n");
}

function usageSurface(source) {
  let surface = headerComments(source);
  for (const match of source.matchAll(/usage/gi)) {
    surface += `\n${source.slice(Math.max(0, match.index - 120), match.index + 800)}`;
  }
  return surface;
}

function runScript(rel, args) {
  return spawnSync(process.execPath, [path.join(SCRIPTS, rel), ...args], {
    cwd: REPO,
    encoding: "utf8",
    timeout: 15000,
  });
}

test("every non-test script is classified as a CLI entry point or a library module", () => {
  const topLevel = listTopLevelScripts();
  const contracted = new Set(Object.keys(CLI_CONTRACT));
  const topLevelCli = topLevel.filter((name) => contracted.has(name));
  const actualLibraries = topLevel.filter((name) => LIBRARY_MODULES.has(name));
  assert.deepEqual(
    topLevel.filter((name) => !contracted.has(name) && !LIBRARY_MODULES.has(name)),
    [],
    "a new script must be added to the CLI contract or the library list",
  );
  assert.deepEqual(
    [...LIBRARY_MODULES].filter((name) => !topLevel.includes(name)).sort(compareCodeUnits),
    [],
    "library list points at missing scripts",
  );
  assert.equal(topLevelCli.length + actualLibraries.length, topLevel.length);
  for (const rel of Object.keys(CLI_CONTRACT)) {
    const full = path.join(SCRIPTS, rel);
    assert.ok(fs.existsSync(full), `${rel} exists`);
    assert.ok(fs.readFileSync(full).length > 0, `${rel} is not empty`);
  }
  assert.ok(CLI_CONTRACT["linux-gui-smoke/run.mjs"]);
  assert.ok(CLI_CONTRACT["webkit-dom/run.mjs"]);
});

test("help support is pinned, and every other CLI entry point has no help handler", () => {
  const detected = new Set();
  for (const rel of Object.keys(CLI_CONTRACT)) {
    const source = readScript(rel);
    if (/["']--help["']/.test(source) || /["']-h["']/.test(source)) detected.add(rel);
  }
  assert.deepEqual([...detected].sort(compareCodeUnits), [...HELP_ENTRYPOINTS].sort(compareCodeUnits));
  for (const rel of HELP_ENTRYPOINTS) {
    const source = readScript(rel);
    assert.match(source, /arg === "-h" \|\| arg === "--help"/, `${rel} accepts both help flags`);
  }
  const noHelp = Object.keys(CLI_CONTRACT).filter((rel) => !HELP_ENTRYPOINTS.has(rel));
  assert.equal(noHelp.length, Object.keys(CLI_CONTRACT).length - HELP_ENTRYPOINTS.size);
});

test("CLI usage text matches the documented options and subcommands for every entry point", () => {
  for (const [rel, contract] of Object.entries(CLI_CONTRACT)) {
    const source = readScript(rel);
    const header = headerComments(source);
    const surface = usageSurface(source);
    const tokens = [...(contract.options ?? []), ...(contract.commands ?? [])];
    for (const token of tokens) {
      assert.ok(source.includes(token), `${rel} implements ${token}`);
      assert.ok(surface.includes(token), `${rel} usage text mentions ${token}`);
      if (!ERROR_USAGE_ONLY.has(rel)) {
        assert.ok(header.includes(token), `${rel} header documents ${token}`);
      }
    }
  }
});

test("help flags exit 0 and print full usage; unknown options exit 2", () => {
  for (const rel of HELP_ENTRYPOINTS) {
    const contract = CLI_CONTRACT[rel];
    for (const flag of ["-h", "--help"]) {
      const result = runScript(rel, [flag]);
      assert.equal(result.status, 0, `${rel} ${flag} exits 0`);
      assert.equal(result.stderr, "", `${rel} ${flag} writes no stderr`);
      assert.match(result.stdout, /^Usage: node scripts\//m, `${rel} ${flag} prints usage`);
      for (const token of contract.options) {
        assert.ok(result.stdout.includes(token), `${rel} ${flag} help lists ${token}`);
      }
    }
    const unknown = runScript(rel, ["--definitely-unknown-option"]);
    assert.equal(unknown.status, 2, `${rel} rejects unknown options with exit 2`);
    assert.match(unknown.stderr, /unknown/i);
  }
});

test("usage errors fail closed before side effects in argument parsers", () => {
  const badSuite = runScript("bench-run.mjs", ["--suite", "no-such-suite"]);
  assert.notEqual(badSuite.status, 0);
  assert.match(badSuite.stderr, /--suite must be one of/);
  assert.match(badSuite.stderr, /no-such-suite/);

  const badRuns = runScript("bench-run.mjs", ["--runs", "0"]);
  assert.notEqual(badRuns.status, 0);
  assert.match(badRuns.stderr, /--runs must be a positive integer/);

  const missingLogDir = runScript("verify-linux-pkg-install.mjs", ["--log-dir"]);
  assert.equal(missingLogDir.status, 1);
  assert.match(missingLogDir.stderr, /::error::--log-dir requires a directory/);

  const missingRoot = runScript("verify-linux-pkg-install.mjs", ["--root"]);
  assert.equal(missingRoot.status, 1);
  assert.match(missingRoot.stderr, /::error::--root requires a directory/);

  const missingHarnessValue = runScript("hwp-studio-harness.mjs", ["--unknown-option"]);
  assert.equal(missingHarnessValue.status, 2);
  assert.match(missingHarnessValue.stderr, /unknown option: --unknown-option/);
  assert.match(missingHarnessValue.stderr, /usage: node scripts\/hwp-studio-harness\.mjs \[--keep-profile\]/);
  assert.deepEqual(parseHarnessArgs([]), { keepProfile: false });
  assert.deepEqual(parseHarnessArgs(["--keep-profile"]), { keepProfile: true });
  assert.throws(() => parseHarnessArgs(["--bogus"]), /unknown option/);
  assert.match(readScript("hwp-studio-harness.mjs"), /if \(keepProfile\) log\(`temporary profile kept/);
});

test("macOS verifier argument parsers reject missing or flag-like values with exit 2", () => {
  const bundleErrors = [];
  const bundleOptions = { platform: "darwin", log() {}, error: (line) => bundleErrors.push(line) };
  assert.equal(runMacosBundleCli(["App.app", "--arch", "--dmg", "x.dmg"], bundleOptions), 2);
  assert.match(bundleErrors.join("\n"), /usage: verify-macos-bundle\.mjs/);

  const quicklookErrors = [];
  const quicklookOptions = { platform: "darwin", log() {}, error: (line) => quicklookErrors.push(line) };
  assert.equal(runQuicklookBundleCli(["App.app", "--archs"], quicklookOptions), 2);
  assert.equal(runQuicklookBundleCli(["--plug-ins", "--archs", "arm64"], quicklookOptions), 2);
  assert.equal(runQuicklookBundleCli(["App.app", "--archs", "--plug-ins", "PlugIns"], quicklookOptions), 2);
  assert.match(quicklookErrors.join("\n"), /usage: verify-quicklook-bundle\.mjs/);

  assert.throws(() => parseRuntimeArgs(["--unknown"]), /unknown option/);
});

test("vendor-rhwp-core guidance names every required flag wherever it appears", () => {
  const sources = ["scripts/update-rhwp.mjs", "scripts/rhwp-bump-report.mjs", "scripts/vendor-rhwp-core.mjs"].map((rel) =>
    fs.readFileSync(path.join(REPO, rel), "utf8"),
  );
  const lines = sources.flatMap((source) => [...source.matchAll(/vendor-rhwp-core\.mjs <outDir>[^\n"`]*/g)].map((match) => match[0]));
  assert.ok(lines.length >= 3, "expected guidance in update-rhwp, rhwp-bump-report and the vendor script header");
  for (const line of lines) {
    for (const flag of ["--wasm-pack", "--wasm-opt", "--rustflags"]) {
      assert.ok(line.includes(flag), `${flag} missing from: ${line}`);
    }
  }
});
