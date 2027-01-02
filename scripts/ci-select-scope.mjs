#!/usr/bin/env node
/**
 * Computes the impacted push CI scope from a git diff (PD-536).
 *
 * Uses native `git diff --name-only` with zero external action dependencies and fails open to the
 * full test set whenever the base commit is absent, unknown, not an ancestor, or when shared core
 * files change.
 *
 * Usage:
 *   node scripts/ci-select-scope.mjs --json [--event <name>] [--base <sha>] [--head <sha>]
 *   node scripts/ci-select-scope.mjs --github-output <file> [--event <name>] [--base <sha>] [--head <sha>]
 *   node scripts/ci-select-scope.mjs --files --shard <i/N> [--event <name>] [--base <sha>] [--head <sha>]
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_WEIGHT,
  listTestFiles,
  loadWeights,
  parseShardSpec,
  planShards,
} from "./shard-node-tests.mjs";

export const MAX_PUSH_SHARDS = 6;
export const TARGET_WEIGHT_PER_SHARD = 450;
const HEX_SHA_RE = /^[0-9a-f]{40}$/i;
const ZERO_SHA = "0000000000000000000000000000000000000000";
const MAX_DIFF_BYTES = 8 * 1024 * 1024;

function compareCodeUnits(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** Fast structural guards that always run on every push, even for documentation-only changes. */
export const GUARD_TESTS = [
  "test-about-notice.mjs",
  "test-agent-docs-contract.mjs",
  "test-apps-contract.mjs",
  "test-assets-contract.mjs",
  "test-audit-windows-pe-imports.mjs",
  "test-benchmark-config-contract.mjs",
  "test-cargo-audit-report.mjs",
  "test-cargo-cache-key.mjs",
  "test-cargo-lock-contract.mjs",
  "test-check-linux-glibc.mjs",
  "test-check-prepush.mjs",
  "test-check-security-local.mjs",
  "test-chrome-session-cleanup-guard.mjs",
  "test-cli-help-contract.mjs",
  "test-ci-full-alert.mjs",
  "test-ci-select-scope.mjs",
  "test-collaboration-sharing-contract-pd886.mjs",
  "test-commit-messages.mjs",
  "test-config-dir-contract.mjs",
  "test-contributing-security-contract.mjs",
  "test-coverage-config-contract.mjs",
  "test-crates-contract.mjs",
  "test-csp-security-contract-pd855.mjs",
  "test-design-guard.mjs",
  "test-desktop-file-associations.mjs",
  "test-dev-bootstrap.mjs",
  "test-docs-dir-contract.mjs",
  "test-docs-link-contract.mjs",
  "test-docs-meta-contract.mjs",
  "test-docs-site-contract.mjs",
  "test-error-handling-contract.mjs",
  "test-drop-suppressed-sarif.mjs",
  "test-env-vars-contract.mjs",
  "test-file-size-limits.mjs",
  "test-fixtures-contract.mjs",
  "test-gitignore-contract.mjs",
  "test-html-sink-rule.mjs",
  "test-i18n-locale-contract.mjs",
  "test-intake-rules.mjs",
  "test-latest-guard.mjs",
  "test-license-notice-contract.mjs",
  "test-lint-format-contract.mjs",
  "test-logging-contract.mjs",
  "test-macos-verification.mjs",
  "test-macro-script-contract.mjs",
  "test-mime-filetype-contract.mjs",
  "test-merge-lcov.mjs",
  "test-npm-lock-contract.mjs",
  "test-oss-names.mjs",
  "test-package-manifest-contract.mjs",
  "test-policy-decisions-contract.mjs",
  "test-post-release-check.mjs",
  "test-quicklook-config.mjs",
  "test-release-assets.mjs",
  "test-release-notes-file.mjs",
  "test-release-public-guard.mjs",
  "test-release-serve-rule.mjs",
  "test-release-timing-report.mjs",
  "test-repo-hygiene-syntax-pd716.mjs",
  "test-repo-json-guard.mjs",
  "test-retry-on-download-failure.mjs",
  "test-root-config-contract.mjs",
  "test-root-files-contract.mjs",
  "test-rust-toolchain-pin.mjs",
  "test-scripts-contract.mjs",
  "test-shard-node-tests.mjs",
  "test-sort-comparator-rule.mjs",
  "test-spellcheck-contract.mjs",
  "test-static-analysis-config-contract.mjs",
  "test-third-party-contract.mjs",
  "test-tsconfig-contract.mjs",
  "test-vendor-contract.mjs",
  "test-verify-licenses.mjs",
  "test-verify-linux-bundles.mjs",
  "test-verify-linux-pkg-install.mjs",
  "test-vite-config-contract.mjs",
  "test-wasm-bundle-contract.mjs",
  "test-webkit-dom-shard.mjs",
  "test-windows-ci.mjs",
  "test-workflow-command.mjs",
  "test-workflow-refs.mjs",
];

export const WORKFLOW_EXTRA_TESTS = [
  "test-webui-security-ipc.mjs",
  "test-webui-review-regressions.mjs",
];

/** UI-wide security, wording, storage migration, and design guards that inspect every file under crates/consorsoffice-app/ui/. */
export const UI_WIDE_TESTS = [
  "test-webui-design-consistency-pd531.mjs",
  "test-webui-design-rules-pd265.mjs",
  "test-webui-no-explanations.mjs",
  "test-slop-wording-guard.mjs",
  "test-webui-security-ipc.mjs",
  "test-webui-wording-pd440.mjs",
];

/** Suites that assert specific entries inside THIRD_PARTY_NOTICES.md in addition to verify-licenses.mjs. */
export const NOTICE_TESTS = [
  "test-hwp-studio.mjs",
  "test-webui-color-picker.mjs",
  "test-webui-menu-bar.mjs",
  "test-webui-slide-chrome.mjs",
  "test-webui-update-notice.mjs",
  "test-webui-windows.mjs",
];

/** Cross-cutting suites outside test-hwp-* that directly import apps/hwp-studio/src/** modules. */
export const HWP_STUDIO_EXTRA_TESTS = [
  "test-copilot-bridge-controls.mjs",
  "test-copilot-bridge-p0-11.mjs",
  "test-copilot-edit-mode-pd386.mjs",
  "test-pretendard-variable-pd298.mjs",
  "test-webui-copilot-overhaul.mjs",
  "test-webui-copilot-pointer-pd387.mjs",
  "test-webui-copilot-token-opt.mjs",
  "test-webui-dialog-combos.mjs",
  "test-webui-ime-shortcuts-pd326.mjs",
  "test-webui-native-menu.mjs",
  "test-webui-review-regressions.mjs",
];

/** Suites with cases gated on the built hwp-studio bundle; hwp-bundle runs them after building it. */
export const HWP_STUDIO_UPSTREAM_TESTS = [
  "test-hwp-studio.mjs",
  "test-hwp-studio-ko-overrides.mjs",
  "test-hwp-stylebar-combo-height.mjs",
  "test-webui-ime-shortcuts-pd326.mjs",
  "test-webui-modal-slide-pdf-4-pd609.mjs",
  "test-webui-modal-slide-pdf-5-pd613.mjs",
];

export const DESKTOP_TESTS = [
  "test-desktop-file-associations.mjs",
  "test-generate-desktop-icons.mjs",
  "test-macos-verification.mjs",
  "test-quicklook-config.mjs",
  "test-verify-linux-bundles.mjs",
  "test-verify-linux-pkg-install.mjs",
  "test-webui-desktop-bridge.mjs",
  "test-webui-native-menu.mjs",
  "test-webui-security-ipc.mjs",
  "test-windows-ci.mjs",
  "test-copilot-mcp-contract-pd709.mjs",
];

export const QUICKLOOK_TESTS = [
  "test-quicklook-config.mjs",
  "test-macos-verification.mjs",
];

const WORKFLOW_SCRIPT_RE =
  /^scripts\/(?:verify-|release-|post-release-|latest-guard|updater-signatures|audit-windows-|smoke-windows-|check-windows-|check-linux-glibc|check-bundle-size|check-security-local|desktop-file-associations|quicklook-config|retry-on-download-failure|cargo-audit-report|cargo-cache-key|workflow-command|drop-suppressed-sarif|merge-lcov|ci-|shard-node-tests|node-test-weights)/;

const DOC_ONLY_FILES = new Set([
  "CHANGELOG.md",
  "CONTRIBUTING.md",
  "LICENSE",
  "NOTICE",
  "README.md",
  "SECURITY.md",
  ".gitignore",
  ".gitattributes",
  ".semgrepignore",
  "sonar-project.properties",
]);

function normalizePath(raw) {
  return String(raw ?? "").trim().replaceAll("\\", "/").replace(/^\.\//, "");
}

function isDocPath(p) {
  if (p === "THIRD_PARTY_NOTICES.md") return false;
  return p.startsWith("docs/") || p.startsWith("docs-site/") || p.endsWith(".md") || DOC_ONLY_FILES.has(p);
}

function addUiFileExtraTests(baseName, extraTests) {
  if (baseName.startsWith("native-menu-")) {
    extraTests.add("test-webui-native-menu.mjs");
    extraTests.add("test-webui-menu-state.mjs");
  }
  if (baseName === "find-sheet.js" || baseName === "find-base.js") {
    extraTests.add("test-webui-find-replace.mjs");
    extraTests.add("test-webui-find-core.mjs");
  }
  if (baseName === "ribbon-home-sheet.js" || baseName === "ribbon-doc-effects.js") {
    extraTests.add("test-webui-ribbon-home-phase2.mjs");
    extraTests.add("test-webui-ribbon-chrome-phase2.mjs");
    extraTests.add("test-webui-ribbon-tabs-phase4.mjs");
  }
  if (baseName === "sheet-input.js" || baseName === "sheet-point-ui.js") {
    extraTests.add("test-webui-ime-shortcuts-pd326.mjs");
  }
}

function classifyUiFile(baseName) {
  if (
    baseName.startsWith("sheet-") ||
    baseName.startsWith("chart-kind-") ||
    baseName === "find-sheet.js" ||
    baseName === "native-menu-sheet.js" ||
    baseName === "ribbon-home-sheet.js"
  ) {
    return "sheet";
  }
  if (
    baseName.startsWith("doc-") ||
    baseName.startsWith("pages-") ||
    baseName === "find-doc.js" ||
    baseName === "native-menu-doc.js" ||
    baseName === "ribbon-doc-effects.js"
  ) {
    return "doc";
  }
  if (baseName.startsWith("slide-") || baseName === "native-menu-slide.js") {
    return "slide";
  }
  if (baseName.startsWith("copilot-") || baseName === "copilot.css") {
    return "copilot";
  }
  if (
    baseName.startsWith("base-") ||
    baseName.startsWith("board-") ||
    baseName === "base.css" ||
    baseName === "board.css" ||
    baseName === "find-base.js"
  ) {
    return "base-board";
  }
  if (baseName.startsWith("pdf-")) {
    return "pdf";
  }
  if (baseName.startsWith("hwp-") || baseName === "native-menu-hwp.js") {
    return "hwp";
  }
  return "all";
}

/**
 * Classifies a list of changed repo-relative paths into impacted CI targets.
 * Empty or missing input fails open so ambiguous commits run the full push gate.
 */
export function classifyChangedPaths(changedPaths) {
  const cleaned = Array.isArray(changedPaths)
    ? [...new Set(changedPaths.map(normalizePath).filter(Boolean))]
    : [];

  if (cleaned.length === 0) {
    return {
      domains: new Set(["all"]),
      extraTests: new Set(),
      rustChanged: true,
      webkitChanged: true,
      hwpChanged: true,
      docsOnly: false,
      failOpen: true,
      reason: "fail-open-no-diff",
    };
  }

  const domains = new Set();
  const extraTests = new Set();
  let rustChanged = false;
  let webkitChanged = false;
  let hwpChanged = false;
  let allDocs = true;

  for (const p of cleaned) {
    // docs-site dependency manifests feed the repository license verifier; they are not docs-only.
    if (p === "docs-site/package.json" || p === "docs-site/package-lock.json") {
      allDocs = false;
      rustChanged = true;
      domains.add("guards");
      continue;
    }
    if (isDocPath(p)) {
      if (p.startsWith("docs-site/") || p.startsWith("docs/media-src/")) {
        extraTests.add("test-site-media.mjs");
        extraTests.add("test-site-media-copilot.mjs");
      }
      continue;
    }
    allDocs = false;

    if (p === "THIRD_PARTY_NOTICES.md") {
      rustChanged = true;
      hwpChanged = true;
      domains.add("guards");
      for (const noticeTest of NOTICE_TESTS) extraTests.add(noticeTest);
      continue;
    }

    if (p.startsWith(".github/")) {
      domains.add("workflow");
      if (
        p === ".github/rust-toolchain-version" ||
        p.startsWith(".github/actions/setup-rust/") ||
        p.startsWith(".github/actions/prepare-desktop-build/")
      ) {
        rustChanged = true;
      }
      if (
        p === ".github/workflows/ci.yml" ||
        p === ".github/workflows/ci-full.yml" ||
        p.startsWith(".github/actions/setup-node-ci/")
      ) {
        rustChanged = true;
        webkitChanged = true;
        hwpChanged = true;
      }
      continue;
    }

    if (
      p === "scripts/rhwp-svg2pdf.mjs" ||
      p === "config/svg2pdf-local-patches.json"
    ) {
      rustChanged = true;
      domains.add("pdf");
      extraTests.add("test-vendor-contract.mjs");
      continue;
    }

    if (
      p.startsWith("apps/hwp-studio/") ||
      p === "scripts/build-hwp-studio.mjs" ||
      p === "scripts/check-hwp-studio-bundle.mjs" ||
      p.startsWith("scripts/hwp-")
    ) {
      hwpChanged = true;
      webkitChanged = true;
      domains.add("hwp");
      if (p.startsWith("apps/hwp-studio/")) {
        for (const hwpExtra of HWP_STUDIO_EXTRA_TESTS) extraTests.add(hwpExtra);
      }
      if (
        p === "apps/hwp-studio/package.json" ||
        p === "apps/hwp-studio/package-lock.json"
      ) {
        rustChanged = true;
      }
      continue;
    }

    if (p.startsWith("crates/consorsoffice-app/ui/")) {
      const relUi = p.slice("crates/consorsoffice-app/ui/".length);
      webkitChanged = true;
      for (const uiGuard of UI_WIDE_TESTS) extraTests.add(uiGuard);
      if (relUi.includes("/")) {
        domains.add("all");
        hwpChanged = true;
      } else {
        const domain = classifyUiFile(relUi);
        domains.add(domain);
        addUiFileExtraTests(relUi, extraTests);
        if (domain === "hwp" || domain === "all" || relUi === "copilot-perform-hwp.js") {
          hwpChanged = true;
        }
      }
      continue;
    }

    if (
      p === "Cargo.toml" ||
      p === "Cargo.lock" ||
      p === "clippy.toml" ||
      p === "rust-toolchain.toml" ||
      p.startsWith("crates/consorsoffice-app/src/") ||
      p === "crates/consorsoffice-app/Cargo.toml" ||
      p.startsWith("crates/consorsoffice-formats/") ||
      p.startsWith("vendor/") ||
      p.startsWith("patches/")
    ) {
      rustChanged = true;
      webkitChanged = true;
      if (p !== "clippy.toml" && p !== "rust-toolchain.toml") hwpChanged = true;
      domains.add("all");
      continue;
    }

    if (p.startsWith("crates/consorsoffice-desktop/")) {
      rustChanged = true;
      domains.add("desktop");
      continue;
    }

    if (p.startsWith("apps/quicklook/")) {
      rustChanged = true;
      domains.add("quicklook");
      continue;
    }

    if (p.startsWith("scripts/webkit-dom/")) {
      webkitChanged = true;
      extraTests.add("test-webkit-dom-shard.mjs");
      const baseName = path.posix.basename(p);
      if (baseName.startsWith("hwp") || baseName === "run.mjs" || baseName === "support.mjs") {
        hwpChanged = true;
      }
      continue;
    }

    if (/^scripts\/test-[^/]+\.mjs$/.test(p)) {
      const baseName = path.posix.basename(p);
      extraTests.add(baseName);
      if (
        HWP_STUDIO_UPSTREAM_TESTS.includes(baseName) ||
        baseName.startsWith("test-hwp-") ||
        baseName === "test-page-number-contract.mjs" ||
        baseName === "test-copilot-bridge-p0-11.mjs" ||
        baseName === "test-copilot-hwp-rich-table.mjs"
      ) {
        hwpChanged = true;
      }
      if (baseName === "test-webui-sheet-pivot-alt-xlsx-roundtrip-pd1177.mjs") {
        // Drives the built consorsoffice-app engine through /api/ipc; hwp-bundle must build the binary.
        webkitChanged = true;
      }
      continue;
    }

    if (p === "scripts/test-support/control-gallery.mjs") {
      domains.add("all");
      webkitChanged = true;
      hwpChanged = true;
      extraTests.add("test-webkit-dom-shard.mjs");
      continue;
    }

    if (
      p === "scripts/webui-dom-harness.mjs" ||
      p === "scripts/webui-css-selector.mjs" ||
      p.startsWith("scripts/test-support/")
    ) {
      domains.add("all");
      hwpChanged = true;
      continue;
    }

    if (
      p === "scripts/check-repo-hygiene.mjs" ||
      p === "scripts/ignore-contract.mjs" ||
      p === "scripts/prohibited-terms.mjs" ||
      p === "scripts/check-commit-messages.mjs" ||
      p === "scripts/html-sink-rule.mjs" ||
      p === "scripts/design-tokens.mjs" ||
      p.startsWith("scripts/design-guard")
    ) {
      domains.add("guards");
      continue;
    }

    if (p === "scripts/windows-gui-smoke.mjs") {
      domains.add("workflow");
      hwpChanged = true;
      extraTests.add("test-windows-ci.mjs");
      extraTests.add("test-windows-dpi-ime-pd705.mjs");
      extraTests.add("test-hwp-windows-gui-smoke-fixture.mjs");
      continue;
    }

    if (WORKFLOW_SCRIPT_RE.test(p)) {
      domains.add("workflow");
      if (p === "scripts/verify-licenses.mjs") rustChanged = true;
      if (p === "scripts/verify-ui-vendor.mjs") extraTests.add("test-webui-doc-parity-pd405.mjs");
      continue;
    }

    if (p.startsWith("scripts/bench-")) {
      extraTests.add("test-webui-perf-equivalence.mjs");
      continue;
    }

    // Unrecognized root/fixture/script change: fail open.
    domains.add("all");
    rustChanged = true;
    webkitChanged = true;
    hwpChanged = true;
  }

  if (allDocs) {
    domains.add("guards");
  }

  const reason = allDocs
    ? "docs-only"
    : domains.has("all")
      ? "shared-or-core"
      : [...domains].sort(compareCodeUnits).join("+") || "targeted-tests";

  return {
    domains,
    extraTests,
    rustChanged,
    webkitChanged,
    hwpChanged,
    docsOnly: allDocs,
    failOpen: false,
    reason,
  };
}

function matchesDomain(testName, domain) {
  switch (domain) {
    case "sheet":
      return (
        testName.startsWith("test-sheet-") ||
        testName.startsWith("test-webui-sheet-") ||
        testName.startsWith("test-webui-chart-") ||
        testName === "test-webui-table-merges.mjs" ||
        testName === "test-webui-rendering-fidelity-pd528.mjs" ||
        testName === "test-webui-behavior.mjs"
      );
    case "doc":
      return (
        testName.startsWith("test-doc-") ||
        testName.startsWith("test-webui-doc-") ||
        testName.startsWith("test-webui-pages-") ||
        testName.startsWith("test-webui-font-") ||
        testName.startsWith("test-webui-find-") ||
        testName === "test-webui-rendering-fidelity-pd528.mjs" ||
        testName === "test-webui-behavior.mjs"
      );
    case "slide":
      return (
        testName.startsWith("test-webui-slide-") ||
        testName === "test-webui-context-base-alignment.mjs" ||
        testName === "test-webui-rendering-fidelity-pd528.mjs" ||
        testName === "test-webui-behavior.mjs"
      );
    case "copilot":
      return testName.startsWith("test-copilot-") || testName.startsWith("test-webui-copilot-");
    case "base-board":
      return (
        testName.startsWith("test-base-") ||
        testName.startsWith("test-board-") ||
        testName.startsWith("test-webui-base-") ||
        testName === "test-webui-context-base-alignment.mjs"
      );
    case "hwp":
      return (
        testName.startsWith("test-hwp-") ||
        testName.startsWith("test-webui-hwp-")
      );
    case "pdf":
      return testName.startsWith("test-webui-pdf-") || testName === "test-webui-ga-p0-pd494.mjs";
    case "workflow":
      return WORKFLOW_EXTRA_TESTS.includes(testName);
    case "desktop":
      return DESKTOP_TESTS.includes(testName);
    case "quicklook":
      return QUICKLOOK_TESTS.includes(testName);
    case "guards":
      return false;
    default:
      return false;
  }
}

/** Selects the sorted list of Node test basenames to execute for `classification`. */
export function selectNodeTests(classification, allTestNames) {
  const available = new Set(allTestNames);
  if (classification.domains.has("all")) {
    return [...available].sort(compareCodeUnits);
  }
  const selected = new Set();
  for (const guard of GUARD_TESTS) {
    if (available.has(guard)) selected.add(guard);
  }
  for (const extra of classification.extraTests) {
    if (available.has(extra)) selected.add(extra);
  }
  for (const name of available) {
    for (const domain of classification.domains) {
      if (matchesDomain(name, domain)) {
        selected.add(name);
        break;
      }
    }
  }
  return [...selected].sort(compareCodeUnits);
}

/** Computes a bounded shard count [1..MAX_PUSH_SHARDS] proportional to total measured weight. */
export function computeShardCount(selectedTests, weights, maxShards = MAX_PUSH_SHARDS) {
  if (!Array.isArray(selectedTests) || selectedTests.length === 0) {
    throw new Error("cannot compute shard count for an empty test selection");
  }
  let totalWeight = 0;
  for (const name of selectedTests) {
    totalWeight += weights.get(name) ?? DEFAULT_WEIGHT;
  }
  const ideal = Math.max(1, Math.ceil(totalWeight / TARGET_WEIGHT_PER_SHARD));
  return Math.min(maxShards, selectedTests.length, ideal);
}

/** Resolves changed files via git diff; returns null (Fail-Open) when history cannot be trusted. */
export function resolveChangedPaths({ eventName, baseSha, headSha, runGit = execFileSync }) {
  if (eventName !== "push" && eventName !== "pull_request") return null;
  if (!HEX_SHA_RE.test(baseSha || "") || !HEX_SHA_RE.test(headSha || "")) return null;
  if (baseSha === ZERO_SHA) return null;

  const git = (args) =>
    runGit("git", args, {
      encoding: "utf8",
      maxBuffer: MAX_DIFF_BYTES,
      stdio: ["ignore", "pipe", "pipe"],
    });

  try {
    git(["cat-file", "-e", `${baseSha}^{commit}`]);
    git(["cat-file", "-e", `${headSha}^{commit}`]);
    const range = eventName === "pull_request" ? `${baseSha}...${headSha}` : `${baseSha}..${headSha}`;
    if (eventName === "push") {
      git(["merge-base", "--is-ancestor", baseSha, headSha]);
    }
    const output = git(["-c", "core.quotepath=false", "diff", "--no-renames", "--name-only", "-z", range]);
    const rawEntries = output.includes("\0") ? output.split("\0") : output.split(/\r?\n/);
    const paths = rawEntries.map(normalizePath).filter(Boolean);
    return paths.length > 0 ? paths : null;
  } catch {
    return null;
  }
}

export function buildPushPlan({ eventName, baseSha, headSha, changedPaths, allTestNames, weights, runGit }) {
  const paths = changedPaths !== undefined
    ? changedPaths
    : resolveChangedPaths({ eventName, baseSha, headSha, runGit });
  const classification = classifyChangedPaths(paths);
  const selectedTests = selectNodeTests(classification, allTestNames);
  const shardTotal = computeShardCount(selectedTests, weights);
  const shardMatrix = Array.from({ length: shardTotal }, (_, i) => i + 1);
  let totalWeight = 0;
  for (const name of selectedTests) totalWeight += weights.get(name) ?? DEFAULT_WEIGHT;

  return {
    rustChanged: classification.rustChanged,
    webkitChanged: classification.webkitChanged,
    hwpChanged: classification.hwpChanged,
    docsOnly: classification.docsOnly,
    failOpen: classification.failOpen,
    scopeSummary: classification.reason,
    selectedTests,
    nodeTestCount: selectedTests.length,
    totalWeight,
    shardTotal,
    shardMatrix,
  };
}

function parseArgs(argv) {
  const opts = {
    mode: "json",
    eventName: process.env.EVENT_NAME ?? process.env.GITHUB_EVENT_NAME ?? "",
    baseSha: process.env.BASE_SHA ?? "",
    headSha: process.env.HEAD_SHA ?? process.env.GITHUB_SHA ?? "",
    githubOutput: "",
    shard: process.env.SHARD_SPEC ?? "",
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") opts.mode = "json";
    else if (arg === "--files") opts.mode = "files";
    else if (arg === "--github-output") {
      opts.mode = "github-output";
      opts.githubOutput = argv[++i] ?? "";
    } else if (arg === "--event") opts.eventName = argv[++i] ?? "";
    else if (arg === "--base") opts.baseSha = argv[++i] ?? "";
    else if (arg === "--head") opts.headSha = argv[++i] ?? "";
    else if (arg === "--shard") opts.shard = argv[++i] ?? "";
    else throw new Error(`unknown argument: ${arg}`);
  }
  return opts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const allTestNames = listTestFiles();
  const weights = loadWeights();
  const plan = buildPushPlan({
    eventName: opts.eventName,
    baseSha: opts.baseSha,
    headSha: opts.headSha,
    allTestNames,
    weights,
  });

  if (opts.mode === "files") {
    const spec = parseShardSpec(opts.shard);
    const shards = planShards(plan.selectedTests, weights, spec.total);
    const files = shards[spec.index - 1];
    if (!files || files.length === 0) {
      throw new Error(`shard ${opts.shard} has no test files (${plan.selectedTests.length} selected)`);
    }
    process.stdout.write(`${files.map((name) => `scripts/${name}`).join("\n")}\n`);
    return;
  }

  if (opts.mode === "github-output") {
    if (!opts.githubOutput) throw new Error("--github-output requires a file path");
    const lines = [
      `rust_changed=${plan.rustChanged}`,
      `webkit_changed=${plan.webkitChanged}`,
      `hwp_changed=${plan.hwpChanged}`,
      `docs_only=${plan.docsOnly}`,
      `node_shards=${JSON.stringify(plan.shardMatrix)}`,
      `node_shard_total=${plan.shardTotal}`,
      `node_test_count=${plan.nodeTestCount}`,
      `scope_summary=${plan.scopeSummary}`,
    ];
    fs.appendFileSync(opts.githubOutput, `${lines.join("\n")}\n`);
    console.log(
      `push CI scope: ${plan.scopeSummary} (failOpen=${plan.failOpen}, rust=${plan.rustChanged}, webkit=${plan.webkitChanged}, hwp=${plan.hwpChanged}, node=${plan.nodeTestCount}/${allTestNames.length} tests across ${plan.shardTotal} shard(s), weight=${plan.totalWeight}s)`,
    );
    const summaryPath = process.env.GITHUB_STEP_SUMMARY;
    if (summaryPath) {
      const md = [
        "### Push CI Impact Scope",
        "",
        `- **Scope**: \`${plan.scopeSummary}\`${plan.failOpen ? " (fail-open)" : ""}`,
        `- **Node tests**: ${plan.nodeTestCount} / ${allTestNames.length} suites (${plan.shardTotal} shard(s), weight ${plan.totalWeight}s)`,
        `- **Rust Clippy**: ${plan.rustChanged}`,
        `- **WebKit DOM representative shard (1/4)**: ${plan.webkitChanged}`,
        `- **WebKit DOM HWP full suite**: ${plan.hwpChanged}`,
        "",
      ].join("\n");
      fs.appendFileSync(summaryPath, md);
    }
    return;
  }

  process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`ci-select-scope: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
