import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { resolveGitExecutable } from "./verify-rhwp-upstream.mjs";
import { readText } from "./test-support/read-text.mjs";

// Contract for the lint and format configuration: no JavaScript/TypeScript/CSS formatter or linter
// config exists without a wired tool, and Rust formatting uses the default rustfmt style gated by
// CI, the Quick Look crate script and the documented verification commands.
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SELF = "scripts/test-lint-format-contract.mjs";
const GIT = resolveGitExecutable();

const LINT_CONFIG_BASENAME_RE = /^(?:\.eslintrc(?:\.(?:js|cjs|mjs|json|ya?ml))?|eslint\.config\.(?:js|cjs|mjs|ts)|\.prettierrc(?:\.(?:js|cjs|mjs|json|ya?ml|toml))?|prettier\.config\.(?:js|cjs|mjs|ts)|\.stylelintrc(?:\.(?:js|cjs|mjs|json|ya?ml))?|stylelint\.config\.(?:js|cjs|mjs|ts)|biome\.jsonc?|\.dprint\.jsonc?|dprint\.jsonc?|\.markdownlint(?:\.(?:jsonc?|ya?ml))?|\.markdownlintignore|\.markdownlint-cli2\.jsonc?|\.oxlintrc(?:\.json)?|oxlint\.json|\.(?:eslint|prettier|stylelint|dprint)ignore)$/i;
const LINT_TOOL_RE = /\b(?:eslint|prettier|stylelint|biome|dprint|markdownlint|oxlint)\b/i;
const LINT_PACKAGE_RE = /^(?:@biomejs\/biome|@eslint\/|eslint|prettier|stylelint|biome|dprint|markdownlint|oxlint)(?:$|[/-])/i;
const SUPPRESSION_RE = /(?:eslint-(?:disable|enable)|prettier-ignore|stylelint-(?:disable|enable)|biome-ignore|dprint-ignore|oxlint-disable)/;
const VENDOR_PREFIXES = ["vendor/", "third_party/", "crates/consorsoffice-app/ui/vendor/"];

function trackedFiles() {
  return execFileSync(GIT, ["ls-files", "-z"], { cwd: REPO, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
    .split("\0")
    .filter(Boolean);
}

function splitJobs(workflow) {
  const jobsAt = workflow.indexOf("\njobs:\n");
  assert.ok(jobsAt >= 0, "workflow has a jobs section");
  return new Map(
    workflow
      .slice(jobsAt + 1)
      .split(/\n(?= {2}[a-z][\w-]*:\s*(?:#.*)?\n)/)
      .slice(1)
      .map((block) => [block.match(/^ {2}([\w-]+):/)[1], block]),
  );
}

function assertWorkspaceFormatStep(job, label) {
  const fmt = job.indexOf("cargo fmt --all -- --check");
  const clippy = job.indexOf("cargo clippy --workspace --exclude consorsoffice-desktop --all-targets -- -D warnings");
  assert.ok(fmt >= 0, `${label} checks formatting with cargo fmt --all -- --check`);
  assert.ok(clippy >= 0, `${label} runs the workspace clippy gate`);
  assert.ok(fmt < clippy, `${label} checks formatting before clippy`);
}

test("no JavaScript, TypeScript, CSS or Markdown lint/formatter configuration exists without a wired tool", () => {
  const tracked = trackedFiles();
  const configs = tracked.filter((rel) => LINT_CONFIG_BASENAME_RE.test(path.posix.basename(rel)));
  assert.deepEqual(configs, [], "lint/formatter configuration files must not be tracked without a wired tool and contract");

  const manifests = tracked.filter((rel) => /(?:^|\/)package\.json$/.test(rel));
  assert.ok(manifests.length >= 4, "expected the workspace package manifests");
  for (const rel of manifests) {
    const manifest = JSON.parse(readText(path.join(REPO, rel)));
    for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
      for (const name of Object.keys(manifest[field] ?? {})) {
        assert.equal(LINT_PACKAGE_RE.test(name), false, `${rel} ${field} declares ${name} without a lint/formatter contract`);
      }
    }
    for (const [name, command] of Object.entries(manifest.scripts ?? {})) {
      assert.equal(LINT_TOOL_RE.test(String(command)), false, `${rel} script "${name}" calls an unwired lint/formatter tool`);
    }
  }

  const sourceFiles = tracked.filter(
    (rel) =>
      rel !== SELF &&
      /\.(?:js|mjs|cjs|ts|tsx|jsx|css|scss|less|html)$/.test(rel) &&
      !VENDOR_PREFIXES.some((prefix) => rel.startsWith(prefix)),
  );
  const suppressions = sourceFiles.filter((rel) => SUPPRESSION_RE.test(readText(path.join(REPO, rel))));
  assert.deepEqual(suppressions, [], "source files must not carry lint/formatter suppression directives without a wired tool");

  const commandFiles = tracked.filter(
    (rel) => /^(?:\.github\/|\.githooks\/|scripts\/)/.test(rel) && /\.(?:mjs|ya?ml)$/.test(rel) && rel !== SELF,
  );
  for (const rel of commandFiles) {
    assert.equal(LINT_TOOL_RE.test(readText(path.join(REPO, rel))), false, `${rel} references an unwired lint/formatter tool`);
  }
});

test("Rust formatting uses default rustfmt and stays wired into CI, Quick Look and documented commands", () => {
  const overrides = trackedFiles().filter((rel) => /^(?:rustfmt\.toml|\.rustfmt\.toml)$/.test(path.posix.basename(rel)));
  assert.deepEqual(overrides, [], "Rust formatting must use the default rustfmt style unless an override and contract are added");

  const pushJobs = splitJobs(readText(path.join(REPO, ".github/workflows/ci.yml")));
  const pushRust = pushJobs.get("rust-clippy");
  assert.ok(pushRust, "ci.yml defines the push Rust lint job");
  assertWorkspaceFormatStep(pushRust, "ci.yml rust-clippy");

  const fullJobs = splitJobs(readText(path.join(REPO, ".github/workflows/ci-full.yml")));
  const checksRust = fullJobs.get("checks-rust");
  assert.ok(checksRust, "ci-full.yml defines checks-rust");
  assertWorkspaceFormatStep(checksRust, "ci-full.yml checks-rust");

  const quicklook = readText(path.join(REPO, "scripts/run-quicklook-tests.mjs"));
  const fmtIndex = quicklook.indexOf('run("cargo", ["fmt", "--manifest-path", manifest, "--", "--check"]);');
  const clippyIndex = quicklook.indexOf('run("cargo", ["clippy", "--manifest-path", manifest, "--locked", "--all-targets", "--", "-D", "warnings"]);');
  const testIndex = quicklook.indexOf('run("cargo", ["test", "--manifest-path", manifest, "--locked", "--release"');
  assert.match(quicklook, /const manifest = join\(rustRoot, "Cargo\.toml"\);/);
  assert.ok(fmtIndex >= 0, "run-quicklook-tests.mjs checks Quick Look formatting");
  assert.ok(clippyIndex > fmtIndex, "Quick Look formatting runs before clippy");
  assert.ok(testIndex > clippyIndex, "Quick Look clippy runs before the release test build");
  assert.ok(fs.existsSync(path.join(REPO, "apps/quicklook/rust/Cargo.toml")), "the Quick Look manifest exists");

  for (const rel of ["README.md", "docs/DEVELOPMENT.md"]) {
    assert.ok(readText(path.join(REPO, rel)).includes("cargo fmt --all -- --check"), `${rel} documents the workspace format gate`);
  }
  assert.match(readText(path.join(REPO, "docs/DEVELOPMENT.md")), /rustup toolchain install .*--component clippy,rustfmt/);
});
