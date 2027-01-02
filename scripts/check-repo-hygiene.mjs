#!/usr/bin/env node
/**
 * ConsorsOffice Repository Hygiene & Specification Guard
 *
 * Verifies:
 * 1. Presence of required product, architecture, policy, and workflow files.
 * 2. Zero local-only configuration files tracked in Git.
 * 3. Zero prohibited external brand mentions or tool attribution traces in tracked files.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { prohibitedPatternsIn } from "./prohibited-terms.mjs";
import { ossNameHits } from "./oss-names.mjs";
import { execFileSync, spawn } from "node:child_process";
import { resolveGitExecutable } from "./git-utils.mjs";
import { checkSvg2pdfPatchRecord, loadLocalPatches } from "./rhwp-svg2pdf.mjs";
import { checkFonts } from "./verify-fonts.mjs";
import { checkUiVendor, VENDOR_DIR_REL } from "./verify-ui-vendor.mjs";
import { findBareSorts, isSortRuleScoped } from "./sort-comparator-rule.mjs";
import { findHtmlSinkViolations } from "./html-sink-rule.mjs";
import { findIntakeViolations } from "./intake-rules.mjs";
import { checkGithubMeta } from "./github-meta-contract.mjs";
import { findServeReleaseViolations } from "./release-serve-rule.mjs";
import { checkParitySummary } from "./parity-summary-rule.mjs";
import { checkDocsLinks } from "./docs-link-contract.mjs";
import { checkIgnoreContract, FORBIDDEN_GIT_PATHS } from "./ignore-contract.mjs";
import { checkDocsMeta } from "./docs-meta-contract.mjs";
import { checkDocsSiteContract } from "./docs-site-contract.mjs";
import { checkDocsDir } from "./docs-dir-contract.mjs";
import { checkPolicyDecisions } from "./policy-decisions-contract.mjs";
import { checkI18nLocaleContract } from "./i18n-locale-contract.mjs";
import { checkAllChunks } from "./build-ui-chunks.mjs";
import {
  checkDesktopBundleConfig,
  checkLinuxDesktopMetadata,
  LINUX_DESKTOP_TEMPLATE,
  LINUX_METAINFO_SOURCE,
} from "./desktop-file-associations.mjs";

const ROOT = process.cwd();

const REQUIRED_TRACKED_CONTRACTS = [
  ".gitignore",
  ".semgrepignore",
  "README.md",
  ".env.example",
  "CONTRIBUTING.md",
  "NOTICE",
  "docs/DEVELOPMENT.md",
  "docs/environment-variables.md",
  "SECURITY.md",
  "LICENSE",
  "Cargo.toml",
  "clippy.toml",
  "crates/consorsoffice-formats/src/lib.rs",
  "crates/consorsoffice-formats/src/sheet_engine/mod.rs",
  "crates/consorsoffice-app/src/shell_layout.rs",
  "crates/consorsoffice-app/src/lib.rs",
  "crates/consorsoffice-app/src/http_server.rs",
  "crates/consorsoffice-app/src/security_ipc.rs",
  "crates/consorsoffice-app/ui/core-registry.js",
  "crates/consorsoffice-app/ui/base-board-host.js",
  "crates/consorsoffice-app/ui/base-board-runtime.js",
  "crates/consorsoffice-app/ui/chunks/manifest.json",
  "crates/consorsoffice-app/ui/sheet-utils.js",
  "crates/consorsoffice-app/ui/pii-dom-scrubber.js",
  "crates/consorsoffice-app/ui/sheet-rules.js",
  "crates/consorsoffice-app/ui/sheet-store.js",
  "crates/consorsoffice-app/ui/ribbon-catalog.js",
  "crates/consorsoffice-app/ui/file-backstage.js",
  "crates/consorsoffice-app/ui/command-registry.js",
  "crates/consorsoffice-app/ui/save-payload-doc-meta.js",
  "crates/consorsoffice-app/ui/save-payload-table.js",
  "crates/consorsoffice-app/ui/save-payload.js",
  "crates/consorsoffice-app/ui/desktop-bridge.js",
  "crates/consorsoffice-app/ui/custom-select.js",
  "crates/consorsoffice-app/ui/number-stepper.js",
  "crates/consorsoffice-app/ui/color-picker.js",
  "crates/consorsoffice-app/ui/doc-symbol-dialog.js",
  "crates/consorsoffice-app/ui/doc-status-text.js",
  "crates/consorsoffice-app/ui/doc-word-count.js",
  "crates/consorsoffice-app/ui/doc-word-commands.js",
  "crates/consorsoffice-app/ui/doc-clipart.js",
  "crates/consorsoffice-app/ui/doc-pen.js",
  "crates/consorsoffice-app/ui/doc-ribbon-identical.js",
  "crates/consorsoffice-app/ui/sheet-ribbon-identical.js",
  "crates/consorsoffice-app/ui/sheet-pen.js",
  "crates/consorsoffice-app/ui/doc-format-tools.js",
  "crates/consorsoffice-app/ui/text-case-core.js",
  "crates/consorsoffice-app/ui/doc-text-case.js",
  "crates/consorsoffice-app/ui/doc-word-model.js",
  "crates/consorsoffice-app/ui/doc-word-fields.js",
  "crates/consorsoffice-app/ui/doc-word-layout.js",
  "crates/consorsoffice-app/ui/doc-page-look.js",
  "crates/consorsoffice-app/ui/doc-options.js",
  "crates/consorsoffice-app/ui/a11y-check-core.js",
  "crates/consorsoffice-app/ui/a11y-check-doc.js",
  "crates/consorsoffice-app/ui/a11y-check-slide.js",
  "crates/consorsoffice-app/ui/a11y-check-ui.js",
  "crates/consorsoffice-app/ui/sheet-a11y.js",
  "crates/consorsoffice-app/ui/doc-paste-special.js",
  "crates/consorsoffice-app/ui/doc-word-image.js",
  "crates/consorsoffice-app/ui/doc-word-blocks.js",
  "crates/consorsoffice-app/ui/doc-word-columns.js",
  "crates/consorsoffice-app/ui/doc-word-tabs.js",
  "crates/consorsoffice-app/ui/doc-para-border.js",
  "crates/consorsoffice-app/ui/doc-drop-cap.js",
  "crates/consorsoffice-app/ui/doc-text-box.js",
  "crates/consorsoffice-app/ui/doc-text-box-format.js",
  "crates/consorsoffice-app/ui/doc-word-math.js",
  "crates/consorsoffice-app/ui/doc-math-convert.js",
  "crates/consorsoffice-app/ui/doc-math-edit.js",
  "crates/consorsoffice-app/ui/math-editor.html",
  "crates/consorsoffice-app/ui/math-editor.js",
  "crates/consorsoffice-app/ui/math-editor.css",
  "crates/consorsoffice-app/ui/doc-styles.js",
  "crates/consorsoffice-app/ui/doc-view-pages.js",
  "crates/consorsoffice-app/ui/doc-dialogs-ext.js",
  "crates/consorsoffice-app/ui/split-compare.js",
  "crates/consorsoffice-app/ui/workspace-scrub.js",
  "crates/consorsoffice-app/ui/zoom-range.js",
  "crates/consorsoffice-app/ui/workspace-tools.js",
  "crates/consorsoffice-app/ui/workspace-panels.js",
  "crates/consorsoffice-app/ui/sheet-numfmt.js",
  "crates/consorsoffice-app/ui/sheet-numfmt-display.js",
  "crates/consorsoffice-app/ui/sheet-row-height.js",
  "crates/consorsoffice-app/ui/sheet-layout.js",
  "crates/consorsoffice-app/ui/sheet-table-presets.js",
  "crates/consorsoffice-app/ui/sheet-table-style.js",
  "crates/consorsoffice-app/ui/sheet-table-ops.js",
  "crates/consorsoffice-app/ui/sheet-table-gallery.js",
  "crates/consorsoffice-app/ui/sheet-hidden-rows.js",
  "crates/consorsoffice-app/ui/sheet-table-bake.js",
  "crates/consorsoffice-app/ui/sheet-table-totals.js",
  "crates/consorsoffice-app/ui/sheet-table-style-ui.js",
  "crates/consorsoffice-app/ui/sheet-table-dedupe.js",
  "crates/consorsoffice-app/ui/sheet-slicer.js",
  "crates/consorsoffice-app/ui/sheet-table-ui.js",
  "crates/consorsoffice-app/ui/sheet-view-state.js",
  "crates/consorsoffice-app/ui/sheet-outline.js",
  "crates/consorsoffice-app/ui/sheet-refs.js",
  "crates/consorsoffice-app/ui/sheet-ref-tokens.js",
  "crates/consorsoffice-app/ui/sheet-formula-point.js",
  "crates/consorsoffice-app/ui/sheet-point-ui.js",
  "crates/consorsoffice-app/ui/sheet-nav.js",
  "crates/consorsoffice-app/ui/sheet-edit-box.js",
  "crates/consorsoffice-app/ui/sheet-look.js",
  "crates/consorsoffice-app/ui/sheet-row-fit.js",
  "crates/consorsoffice-app/ui/sheet-freeze.js",
  "crates/consorsoffice-app/ui/sheet-grid-text.js",
  "crates/consorsoffice-app/ui/sheet-grid-selection.js",
  "crates/consorsoffice-app/ui/sheet-grid-layout-paint.js",
  "crates/consorsoffice-app/ui/sheet-grid.js",
  "crates/consorsoffice-app/ui/sheet-paste-core.js",
  "crates/consorsoffice-app/ui/sheet-fill-core.js",
  "crates/consorsoffice-app/ui/sheet-clip-html.js",
  "crates/consorsoffice-app/ui/sheet-clipboard.js",
  "crates/consorsoffice-app/ui/sheet-col-fit.js",
  "crates/consorsoffice-app/ui/sheet-fill-ui.js",
  "crates/consorsoffice-app/ui/sheet-fill-series.js",
  "crates/consorsoffice-app/ui/sheet-fill-menu.js",
  "crates/consorsoffice-app/ui/sheet-paste-ui.js",
  "crates/consorsoffice-app/ui/sheet-selection-chrome.js",
  "crates/consorsoffice-app/ui/sheet-mouse.js",
  "crates/consorsoffice-app/ui/sheet-input.js",
  "crates/consorsoffice-app/ui/sheet-sort.js",
  "crates/consorsoffice-app/ui/sheet-ops.js",
  "crates/consorsoffice-app/ui/sheet-dialog-kit.js",
  "crates/consorsoffice-app/ui/sheet-pivot-ops.js",
  "crates/consorsoffice-app/ui/sheet-pivot-ui.js",
  "crates/consorsoffice-app/ui/sheet-dv-widgets.js",
  "crates/consorsoffice-app/ui/sheet-cf-presets.js",
  "crates/consorsoffice-app/ui/sheet-cf-preview.js",
  "crates/consorsoffice-app/ui/sheet-cf-quick-ui.js",
  "crates/consorsoffice-app/ui/sheet-cf-bar-ui.js",
  "crates/consorsoffice-app/ui/sheet-rules-ui.js",
  "crates/consorsoffice-app/ui/sheet-format.js",
  "crates/consorsoffice-app/ui/sheet-numfmt-ui.js",
  "crates/consorsoffice-app/ui/sheet-look-ops.js",
  "crates/consorsoffice-app/ui/sheet-look-ui.js",
  "crates/consorsoffice-app/ui/sheet-filter.js",
  "crates/consorsoffice-app/ui/sheet-filter-ui.js",
  "crates/consorsoffice-app/ui/sheet-sort-ui.js",
  "crates/consorsoffice-app/ui/sheet-view-ui.js",
  "crates/consorsoffice-app/ui/sheet-outline-ui.js",
  "crates/consorsoffice-app/ui/sheet-tab-names.js",
  "crates/consorsoffice-app/ui/sheet-tab-strip.js",
  "crates/consorsoffice-app/ui/sheet-tabs.js",
  "crates/consorsoffice-app/ui/sheet-tab-ui.js",
  "crates/consorsoffice-app/ui/sheet-tab-menu.js",
  "crates/consorsoffice-app/ui/sheet-row-resize.js",
  "crates/consorsoffice-app/ui/sheet-structure.js",
  "crates/consorsoffice-app/ui/sheet-cell-write.js",
  "crates/consorsoffice-app/ui/sheet-view-live.js",
  "crates/consorsoffice-app/ui/sheet-cell-edit.js",
  "crates/consorsoffice-app/ui/sheet-formula-bar.js",
  "crates/consorsoffice-app/ui/sheet-controller.js",
  "crates/consorsoffice-app/ui/ribbon-history.js",
  "crates/consorsoffice-app/ui/workspace-session.js",
  "crates/consorsoffice-app/ui/export-dialog.js",
  "crates/consorsoffice-app/ui/file-open.js",
  "crates/consorsoffice-app/ui/pdf-edit.js",
  "crates/consorsoffice-app/ui/icons.js",
  "crates/consorsoffice-app/ui/window-bridge.js",
  "crates/consorsoffice-app/ui/ipc-transport.js",
  "crates/consorsoffice-app/ui/menu-keyboard.js",
  "crates/consorsoffice-app/ui/menu-kinds.js",
  "crates/consorsoffice-app/ui/native-menu-hwp.js",
  "crates/consorsoffice-app/ui/shell.css",
  "crates/consorsoffice-app/ui/tokens.css",
  "crates/consorsoffice-app/ui/content.css",
  "crates/consorsoffice-app/ui/theme.js",
  "crates/consorsoffice-app/ui/home.css",
  "crates/consorsoffice-app/ui/menu-bar.css",
  "crates/consorsoffice-app/ui/toolbar.css",
  "crates/consorsoffice-app/ui/home-screen.js",
  "crates/consorsoffice-app/ui/recent-documents-dialog.js",
  "crates/consorsoffice-app/ui/window-list-dialog.js",
  "crates/consorsoffice-app/ui/update-notice.js",
  "crates/consorsoffice-app/ui/slide-studio.js",
  "crates/consorsoffice-app/ui/slide-thumb-view.js",
  "crates/consorsoffice-app/ui/doc-open-type.js",
  "crates/consorsoffice-app/ui/doc-text-fx.js",
  "crates/consorsoffice-app/ui/doc-runs.js",
  "crates/consorsoffice-app/ui/doc-runs-para.js",
  "crates/consorsoffice-app/ui/doc-runs-ui.js",
  "crates/consorsoffice-app/ui/doc-line-spacing.js",
  "crates/consorsoffice-app/ui/doc-font-defaults.js",
  "crates/consorsoffice-app/ui/doc-font-dialog.js",
  "crates/consorsoffice-app/ui/doc-font-styles.js",
  "crates/consorsoffice-app/ui/doc-link.js",
  "crates/consorsoffice-app/ui/doc-toc.js",
  "crates/consorsoffice-app/ui/doc-table-grid.js",
  "crates/consorsoffice-app/ui/doc-table.js",
  "crates/consorsoffice-app/ui/doc-pages-core.js",
  "crates/consorsoffice-app/ui/doc-pages.js",
  "crates/consorsoffice-app/ui/hwp-host.js",
  "crates/consorsoffice-app/ui/hwp-print.js",
  "crates/consorsoffice-app/ui/office-print.js",
  "crates/consorsoffice-app/ui/find-core.js",
  "crates/consorsoffice-app/ui/find-doc.js",
  "crates/consorsoffice-app/ui/find-sheet.js",
  "crates/consorsoffice-app/ui/find-base.js",
  "crates/consorsoffice-app/ui/module-search.js",
  "crates/consorsoffice-app/ui/find-replace.js",
  "crates/consorsoffice-app/ui/hwp-session.js",
  "crates/consorsoffice-app/ui/shell-chrome.js",
  "crates/consorsoffice-app/ui/app.js",
  "crates/consorsoffice-app/src/hwp_bundle.rs",
  "crates/consorsoffice-app/build.rs",
  "crates/consorsoffice-desktop/Cargo.toml",
  "crates/consorsoffice-desktop/build.rs",
  "crates/consorsoffice-desktop/src/main.rs",
  "crates/consorsoffice-desktop/src/app_commands.rs",
  "crates/consorsoffice-desktop/src/windows.rs",
  "crates/consorsoffice-desktop/src/window_commands.rs",
  "crates/consorsoffice-desktop/src/recent.rs",
  "crates/consorsoffice-desktop/tauri.conf.json",
  "crates/consorsoffice-desktop/linux/consorsoffice.desktop",
  "crates/consorsoffice-desktop/linux/com.aquilaxk.consorsoffice.metainfo.xml",
  "crates/consorsoffice-desktop/linux/rpm-post-remove.sh",
  "crates/consorsoffice-desktop/capabilities/main-window.json",
  "crates/consorsoffice-desktop/icons/icon.ico",
  "crates/consorsoffice-desktop/icons/icon.icns",
  "assets/brand/consorsoffice-icon-source.png",
  "scripts/generate-desktop-icons.mjs",
  "fixtures/pii-scrub-vectors.json",
  "fixtures/sheet-coercion-parity.json",
  "fixtures/sheet-name-rules.json",
  "docs/policy-decisions.md",
  "scripts/policy-decisions-contract.mjs",
  "scripts/test-policy-decisions-contract.mjs",
  "docs/design-system.md",
  "docs/product-spec.md",
  "docs/architecture.md",
  "docs/logging.md",
  "docs/error-handling.md",
  "docs/spellcheck.md",
  ".github/release.yml",
  ".github/workflows/ci.yml",
  ".github/workflows/ci-full.yml",
  ".github/workflows/release.yml",
  ".github/workflows/dependency-audit.yml",
  ".github/workflows/latest-guard.yml",
  ".github/actions/assert-sha/action.yml",
  ".github/actions/setup-node-ci/action.yml",
  ".github/actions/install-linux-deps/action.yml",
  ".github/actions/prepare-desktop-build/action.yml",
  ".github/actions/cache-tauri-tools/action.yml",
  "docs/images/download-windows.svg",
  "docs/images/download-macos.svg",
  "docs/images/download-linux.svg",
  "scripts/retry-on-download-failure.mjs",
  "scripts/test-retry-on-download-failure.mjs",
  "scripts/desktop-file-associations.mjs",
  "scripts/test-desktop-file-associations.mjs",
  "scripts/test-mime-filetype-contract.mjs",
  "scripts/release-assets.mjs",
  "scripts/test-release-assets.mjs",
  "scripts/release-notes.mjs",
  "scripts/test-release-notes-file.mjs",
  "scripts/post-release-check.mjs",
  "scripts/test-post-release-check.mjs",
  "scripts/latest-guard.mjs",
  "scripts/test-latest-guard.mjs",
  "scripts/release-timing-report.mjs",
  "scripts/test-release-timing-report.mjs",
  "scripts/cargo-audit-report.mjs",
  "scripts/test-cargo-audit-report.mjs",
  "scripts/workflow-command.mjs",
  "scripts/test-workflow-command.mjs",
  "scripts/test-workflow-refs.mjs",
  "scripts/docs-link-contract.mjs",
  "scripts/docs-meta-contract.mjs",
  "scripts/test-docs-link-contract.mjs",
  "scripts/test-docs-meta-contract.mjs",
  "scripts/docs-site-contract.mjs",
  "scripts/test-docs-site-contract.mjs",
  "scripts/test-cli-help-contract.mjs",
  "scripts/ci-select-scope.mjs",
  "scripts/test-ci-select-scope.mjs",
  "scripts/test-scripts-contract.mjs",
  "scripts/ci-full-alert.mjs",
  "scripts/test-ci-full-alert.mjs",
  "scripts/check-linux-glibc.mjs",
  "scripts/test-check-linux-glibc.mjs",
  "scripts/verify-linux-bundles.mjs",
  "scripts/verify-linux-pkg-install.mjs",
  "scripts/test-verify-linux-bundles.mjs",
  "scripts/test-verify-linux-pkg-install.mjs",
  "scripts/build-ui-chunks.mjs",
  "scripts/test-support/pii-local-scan.js",
  "scripts/test-support/offline-formula-ast.js",
  "scripts/test-support/offline-formula-eval.js",
  "scripts/test-support/offline-rpc.js",
  "scripts/webui-dom-harness.mjs",
  "scripts/test-webui-behavior.mjs",
  "scripts/test-webui-ux-ergonomics.mjs",
  "scripts/test-webui-sheet-atomicity.mjs",
  "scripts/test-webui-round13-parity.mjs",
  "scripts/test-webui-security-ipc.mjs",
  "scripts/test-webui-session-context.mjs",
  "scripts/test-webui-save-fidelity.mjs",
  "scripts/test-webui-desktop-bridge.mjs",
  "scripts/test-webui-file-open.mjs",
  "scripts/test-webui-slide-show.mjs",
  "scripts/test-webui-hwp-host.mjs",
  "scripts/test-webui-hwp-print.mjs",
  "scripts/test-webui-home-preview.mjs",
  "scripts/test-webui-hwp-session.mjs",
  "scripts/test-webui-windows.mjs",
  "scripts/test-webui-shell-chrome.mjs",
  "scripts/test-webui-modals-real-chrome.mjs",
  "scripts/test-webui-hwp-shortcuts.mjs",
  "scripts/test-support/modules.mjs",
  "apps/hwp-studio/src/embed/shell-shortcuts.ts",
  ".gitattributes",
  ".gitignore",
  ".editorconfig",
  ".nvmrc",
  ".semgrepignore",
  ".githooks/pre-push",
  ".github/rust-toolchain-version",
  "rust-toolchain.toml",
  "package.json",
  "scripts/dev.mjs",
  "scripts/test-dev-bootstrap.mjs",
  ".cargo/config.toml",
  "clippy.toml",
  "sonar-project.properties",
  "config/svg2pdf-local-patches.json",
  "scripts/git-utils.mjs",
  "THIRD_PARTY_NOTICES.md",
  "docs/rhwp-integration-design.md",
  "scripts/docs-dir-contract.mjs",
  "scripts/test-docs-dir-contract.mjs",
  "scripts/test-webui-doc-runs.mjs",
  "scripts/test-webui-doc-link.mjs",
  "scripts/test-webui-doc-toc.mjs",
  "scripts/test-webui-doc-pages.mjs",
  "scripts/test-webui-sheet-editing.mjs",
  "apps/hwp-studio/package.json",
  "apps/hwp-studio/package-lock.json",
  "docs-site/package.json",
  "docs-site/package-lock.json",
  "scripts/tauri-cli/package.json",
  "scripts/tauri-cli/package-lock.json",
  "scripts/test-package-manifest-contract.mjs",
  "apps/hwp-studio/vite.config.ts",
  "apps/hwp-studio/src/main.ts",
  "assets/fonts/fonts.json",
  "assets/fonts/FONTS.md",
  "scripts/verify-fonts.mjs",
  "scripts/build-hwp-studio.mjs",
  "scripts/check-hwp-studio-bundle.mjs",
  "scripts/hwp-studio-harness.mjs",
  "scripts/hwp-roundtrip-cdp.mjs",
  "scripts/test-hwp-studio.mjs",
  "scripts/html-sink-rule.mjs",
  "scripts/test-html-sink-rule.mjs",
  "scripts/sort-comparator-rule.mjs",
  "scripts/test-sort-comparator-rule.mjs",
  "scripts/test-spellcheck-contract.mjs",
  "scripts/release-serve-rule.mjs",
  "scripts/test-release-serve-rule.mjs",
  "scripts/test-webui-sheet-format.mjs",
  "scripts/test-webui-sheet-styles.mjs",
  "scripts/verify-licenses.mjs",
  "scripts/test-verify-licenses.mjs",
  "scripts/i18n-locale-contract.mjs",
  "scripts/test-i18n-locale-contract.mjs",
  "scripts/test-benchmark-config-contract.mjs",
];

const IGNORED_DIRS = new Set([
  ".git",
  ".build",
  "target",
  "DerivedData",
  "dist",
  "release-build",
  "node_modules",
  ".agents",
  ".claude",
  ".codex",
  ".gemini",
  ".cursor",
  ".superpowers",
  ".worktrees",
]);

const IGNORED_ROOT_FILES = new Set(FORBIDDEN_GIT_PATHS);

// Root-relative paths excluded from the content and JS syntax scans (PD-076, PD-081, PD-1095). None of them is
// hand-written ConsorsOffice source, and each is pinned another way instead:
//  - crates/consorsoffice-app/ui/hwp-studio: generated editor bundle, never tracked (checked below) and
//    statically checked after every build (scripts/check-hwp-studio-bundle.mjs),
//  - crates/consorsoffice-app/ui/vendor: third-party browser builds as published, size and SHA-256 per file and an allowed
//    license (scripts/verify-ui-vendor.mjs, PD-405).
// Forbidden local-only files are still rejected anywhere by the tracked-file check.
const IGNORED_ROOT_PATHS = new Set(["crates/consorsoffice-app/ui/hwp-studio", VENDOR_DIR_REL]);

const TEXT_EXTENSIONS = new Set([
  ".md",
  ".mdx",
  ".astro",
  ".rs",
  ".toml",
  ".html",
  ".css",
  ".yml",
  ".yaml",
  ".json",
  ".mjs",
  ".js",
  ".sh",
  ".txt",
  ".ts",
  ".patch",
]);

/**
 * Candidate files are what Git would track: tracked files plus untracked files that are not ignored.
 * Ignored build output (target*, generated bundles, node_modules, Tauri gen/permissions) is therefore
 * never scanned, while a new file is checked before it is added. Returns null without a work tree.
 */
function listGitCandidateFiles() {
  try {
    const raw = execFileSync(resolveGitExecutable(), ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
      cwd: ROOT,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const collected = [];
    for (const rel of new Set(raw.split("\0").filter(Boolean))) {
      const segments = rel.split("/");
      if (segments.some((s) => IGNORED_DIRS.has(s))) continue;
      if (IGNORED_ROOT_FILES.has(rel)) continue;
      if ([...IGNORED_ROOT_PATHS].some((p) => rel === p || rel.startsWith(`${p}/`))) continue;
      const full = path.join(ROOT, rel);
      let stat;
      try {
        stat = fs.statSync(full);
      } catch {
        continue; // tracked but deleted in the work tree
      }
      if (!stat.isFile()) continue; // gitlinks (submodules) are directories
      const ext = path.extname(rel);
      if (TEXT_EXTENSIONS.has(ext) || path.basename(rel) === "LICENSE") collected.push(full);
    }
    return collected;
  } catch {
    return null;
  }
}

function walkTrackedCandidateFiles(dir, collected = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const fullPath = path.join(dir, entry.name);
    const relPath = path.relative(ROOT, fullPath).replaceAll("\\", "/");
    if (IGNORED_ROOT_FILES.has(relPath) || IGNORED_ROOT_PATHS.has(relPath)) continue;

    if (entry.isDirectory()) {
      walkTrackedCandidateFiles(fullPath, collected);
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name);
      if (TEXT_EXTENSIONS.has(ext) || entry.name === "LICENSE") {
        collected.push(fullPath);
      }
    }
  }
  return collected;
}

// Bounded concurrency for fallback `node --check` diagnostics (and kept explicit for small runners).
const SYNTAX_CHECK_CONCURRENCY = Math.max(1, Math.min(8, os.availableParallelism()));

function checkJavaScriptSyntax(file) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--check", file], {
      cwd: ROOT,
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    if (child.stderr) {
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk) => {
        stderr += chunk;
      });
    }
    child.on("error", (err) => resolve(String(err)));
    child.on("close", (code) => resolve(code === 0 ? null : stderr.trim()));
  });
}

function isModulePackageDir(dir, cache) {
  if (cache.has(dir)) return cache.get(dir);
  const pkgPath = path.join(dir, "package.json");
  if (fs.existsSync(pkgPath)) {
    let isModule = false;
    try {
      isModule = JSON.parse(fs.readFileSync(pkgPath, "utf8")).type === "module";
    } catch {
      isModule = false;
    }
    cache.set(dir, isModule);
    return isModule;
  }
  const parent = path.dirname(dir);
  if (parent === dir || (dir !== ROOT && !dir.startsWith(`${ROOT}${path.sep}`))) {
    cache.set(dir, false);
    return false;
  }
  const result = isModulePackageDir(parent, cache);
  cache.set(dir, result);
  return result;
}

const ESM_PRESCREEN_SCRIPT = [
  'import fs from "node:fs";',
  'import vm from "node:vm";',
  "const chunks = [];",
  "for await (const chunk of process.stdin) chunks.push(chunk);",
  "const files = JSON.parse(Buffer.concat(chunks).toString('utf8'));",
  "const suspect = [];",
  "for (const file of files) {",
  "  try {",
  "    new vm.SourceTextModule(fs.readFileSync(file, 'utf8'), { identifier: file });",
  "  } catch {",
  "    suspect.push(file);",
  "  }",
  "}",
  "process.stdout.write(JSON.stringify(suspect));",
].join("\n");

function prescreenModuleSyntax(moduleFiles) {
  if (moduleFiles.length === 0) return Promise.resolve([]);
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--experimental-vm-modules", "--no-warnings", "--input-type=module", "-e", ESM_PRESCREEN_SCRIPT], {
      cwd: ROOT,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    if (child.stdout) {
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        stdout += chunk;
      });
    }
    child.on("error", () => resolve(moduleFiles));
    child.on("close", (code) => {
      if (code !== 0) {
        resolve(moduleFiles);
        return;
      }
      try {
        const parsed = JSON.parse(stdout);
        resolve(Array.isArray(parsed) ? parsed : moduleFiles);
      } catch {
        resolve(moduleFiles);
      }
    });
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(moduleFiles));
  });
}

async function findJavaScriptSyntaxFailures(files) {
  const pkgTypeCache = new Map();
  const moduleFiles = [];
  const suspect = [];

  for (const file of files) {
    if (file.endsWith(".mjs") || isModulePackageDir(path.dirname(file), pkgTypeCache)) {
      moduleFiles.push(file);
      continue;
    }
    try {
      const raw = fs.readFileSync(file, "utf8");
      const source = raw.startsWith("#!") ? raw.replace(/^#![^\r\n]*/, "") : raw;
      vm.compileFunction(source, ["exports", "require", "module", "__filename", "__dirname"], { filename: file });
    } catch {
      suspect.push(file);
    }
  }

  const moduleSuspects = await prescreenModuleSyntax(moduleFiles);
  for (const file of moduleSuspects) suspect.push(file);

  const failures = new Map();
  if (suspect.length === 0) return failures;
  let next = 0;
  const workerCount = Math.min(SYNTAX_CHECK_CONCURRENCY, suspect.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (next < suspect.length) {
      const file = suspect[next++];
      const error = await checkJavaScriptSyntax(file);
      if (error !== null) failures.set(file, error);
    }
  });
  await Promise.all(workers);
  return failures;
}

const errors = [];

// PD-086: `--serve` is a developer/CI mode; the release workflow must not publish it.
{
  const releaseWorkflow = path.join(ROOT, ".github/workflows/release.yml");
  if (!fs.existsSync(releaseWorkflow)) {
    errors.push("Release workflow .github/workflows/release.yml is missing (cannot verify PD-086).");
  } else {
    for (const violation of findServeReleaseViolations(fs.readFileSync(releaseWorkflow, "utf8"))) {
      errors.push(`release.yml must not publish the --serve CLI (PD-086): ${violation}`);
    }
  }
}

for (const rel of REQUIRED_TRACKED_CONTRACTS) {
  const full = path.join(ROOT, rel);
  if (!fs.existsSync(full)) {
    errors.push(`Missing required repository file: ${rel}`);
  }
}

for (const parityProblem of checkParitySummary(ROOT)) {
  errors.push(`Parity table guard: ${parityProblem}`);
}

for (const metaProblem of checkGithubMeta(ROOT)) {
  errors.push(`GitHub metadata contract: ${metaProblem}`);
}

for (const linkProblem of checkDocsLinks(ROOT)) {
  errors.push(`Docs link guard: ${linkProblem}`);
}

for (const ignoreProblem of checkIgnoreContract(ROOT)) {
  errors.push(`Ignore contract: ${ignoreProblem}`);
}

for (const metaProblem of checkDocsMeta(ROOT)) {
  errors.push(`Root meta docs contract: ${metaProblem}`);
}

for (const siteProblem of checkDocsSiteContract(ROOT)) {
  errors.push(siteProblem);
}
for (const docsDirProblem of checkDocsDir(ROOT)) {
  errors.push(`Docs directory guard: ${docsDirProblem}`);
}
for (const policyProblem of checkPolicyDecisions(ROOT)) {
  errors.push(`Policy decisions guard: ${policyProblem}`);
}
for (const localeProblem of checkI18nLocaleContract(ROOT)) {
  errors.push(`i18n locale contract: ${localeProblem}`);
}

// Verify git tracked files never include local-only files
try {
  const trackedRaw = execFileSync(resolveGitExecutable(), ["ls-files"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  const trackedList = trackedRaw
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);

  // Windows refuses to check out a path segment named CON, PRN, AUX, NUL, COM1-9 or LPT1-9,
  // with or without an extension, so such a file breaks the Windows CI checkout.
  const WINDOWS_RESERVED_SEGMENT = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.[^.]*)*$/i;
  for (const violation of findIntakeViolations(trackedList)) errors.push(`External intake rule (PD-274): ${violation}`);
  for (const tracked of trackedList) {
    if (tracked.split("/").some((segment) => WINDOWS_RESERVED_SEGMENT.test(segment))) {
      errors.push(`Path uses a name Windows reserves and cannot check out: ${tracked}`);
    }
    for (const forbidden of FORBIDDEN_GIT_PATHS) {
      if (tracked === forbidden || tracked.startsWith(forbidden) || tracked.includes(`/${forbidden}`)) {
        errors.push(`Forbidden local-only file is tracked by Git: ${tracked}`);
      }
    }
  }
} catch {
  // Ignore if git is not initialized
}

if (fs.existsSync(path.join(ROOT, "vendor", "hwp2x-core"))) {
  errors.push("hwp2x-core WASM vendor directory must not exist after native Rust IPC migration (PD-1095)");
}
try {
  const svg2pdfPatches = loadLocalPatches(ROOT);
  for (const patchError of checkSvg2pdfPatchRecord(ROOT, svg2pdfPatches)) {
    errors.push(`svg2pdf local patches: ${patchError}`);
  }
} catch (err) {
  errors.push(`svg2pdf local patches: ${err.message}`);
}

for (const fontError of checkFonts(ROOT)) errors.push(`bundled fonts: ${fontError}`);
for (const vendorError of checkUiVendor(ROOT)) errors.push(`vendored page scripts: ${vendorError}`);
for (const chunkError of checkAllChunks(path.join(ROOT, "crates/consorsoffice-app/ui"))) {
  errors.push(`ui chunks: ${chunkError}`);
}
try {
  const generated = execFileSync(resolveGitExecutable(), ["ls-files", "--", "crates/consorsoffice-app/ui/hwp-studio"], {
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
  if (generated) errors.push("crates/consorsoffice-app/ui/hwp-studio is a build output and must not be tracked by Git");
} catch {
  // not a git work tree
}

// Sort candidates so multi-file diagnostics stay in deterministic code-unit order.
const files = (listGitCandidateFiles() ?? walkTrackedCandidateFiles(ROOT)).sort((a, b) =>
  a < b ? -1 : a > b ? 1 : 0
);
const jsFiles = files.filter((file) => {
  const rel = path.relative(ROOT, file).replaceAll("\\", "/");
  return rel !== "scripts/check-repo-hygiene.mjs" && (rel.endsWith(".js") || rel.endsWith(".mjs"));
});
const syntaxFailures = await findJavaScriptSyntaxFailures(jsFiles);
for (const file of files) {
  const rel = path.relative(ROOT, file).replaceAll("\\", "/");
  if (rel === "scripts/check-repo-hygiene.mjs") continue;

  const content = fs.readFileSync(file, "utf8");
  for (const regex of prohibitedPatternsIn(rel, content)) {
    errors.push(`Prohibited external brand or local-only reference detected in ${rel} (pattern: ${regex.source})`);
  }
  for (const { line, hash } of ossNameHits(rel, content)) {
    errors.push(`Open-source project name detected in ${rel}:${line} (digest ${hash}); describe the source by role and point to THIRD_PARTY_NOTICES.md`);
  }

  if (isSortRuleScoped(rel)) {
    for (const line of findBareSorts(content)) {
      errors.push(`.sort() without a comparator in ${rel}:${line} (pass an explicit compare function)`);
    }
  }

  if (syntaxFailures.has(file)) {
    errors.push(`JavaScript syntax check failed in ${rel}: ${syntaxFailures.get(file)}`);
  }

  if (rel.endsWith(".json")) {
    try {
      JSON.parse(content);
    } catch (err) {
      errors.push(`JSON syntax check failed in ${rel}: ${err.message}`);
    }
  }
}

const FORBIDDEN_UI_GATE_PHRASES = [
  "Fail-Closed",
  "CoreText CJK 서브셋",
  "Signature Lavender #5C6BC0",
  "Primary #5C6BC0",
  "시그니처 라벤더(#5C6BC0)",
  "내장 함수 카탈로그: 122종",
  "ISO 32000-1 무결성 검증",
  "doc-mod- DropCap",
  "ConsorsOffice for macOS",
  "시그니처 라벤더 디자인 시스템과 올인원 문서 워크스페이스",
  "122종 함수 마법사",
  "매직 바이트 보안 검증",
  "Rich Page Layout Engine",
  "Virtualized A1 Formula Grid",
  "Stage Canvas & Vector PDF Studio",
];

const webuiCssPath = path.join(ROOT, "crates/consorsoffice-app/ui/styles.css");
if (fs.existsSync(webuiCssPath)) {
  const cssContent = fs.readFileSync(webuiCssPath, "utf8");
  const cssBoxMatches = cssContent.match(/border:|border-radius:|box-shadow:/g) || [];
  if (cssBoxMatches.length > 24) {
    errors.push(
      `WebUI styles.css over-boxing guard failed: found ${cssBoxMatches.length} matches of border:/border-radius:/box-shadow: (max 24)`
    );
  }
}

const webuiDir = path.join(ROOT, "crates/consorsoffice-app/ui");
const webuiJsRels = fs.existsSync(webuiDir)
  ? fs
      .readdirSync(webuiDir)
      .filter((name) => name.endsWith(".js"))
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      .map((name) => `crates/consorsoffice-app/ui/${name}`)
  : [];

for (const uiRel of ["crates/consorsoffice-app/ui/index.html", "crates/consorsoffice-app/ui/math-editor.html", ...webuiJsRels]) {
  const uiFull = path.join(ROOT, uiRel);
  if (!fs.existsSync(uiFull)) continue;
  const uiText = fs.readFileSync(uiFull, "utf8");
  for (const phrase of FORBIDDEN_UI_GATE_PHRASES) {
    if (uiText.includes(phrase)) {
      errors.push(`Forbidden internal gate/spec copy "${phrase}" detected in ${uiRel}`);
    }
  }
  if (uiRel.endsWith(".html")) {
    if (/\sstyle\s*=/i.test(uiText)) {
      errors.push(`Inline HTML style= attribute detected in ${uiRel} (violates CSP default-src 'self')`);
    }
    if (/offline-(?:formula-ast|formula-eval|rpc)\.js|pii-local-scan\.js/i.test(uiText)) {
      errors.push(`Production HTML ${uiRel} must not load offline test-support scripts`);
    }
  }
  if (uiRel.endsWith(".js")) {
    for (const violation of findHtmlSinkViolations(uiText, uiRel)) {
      errors.push(`Prohibited HTML sink in ${uiRel} (${violation})`);
    }
    if (/\.setAttribute\(\s*["']style["']/i.test(uiText)) {
      errors.push(`Prohibited setAttribute("style", ...) detected in ${uiRel} (violates CSP default-src 'self')`);
    }
  }
}

// hwp-studio TypeScript HTML-sink checks (no source line-count cap or advisory: the guard checks defects only).
for (const file of files) {
  const rel = path.relative(ROOT, file).replaceAll("\\", "/");
  if (rel.startsWith("apps/hwp-studio/src/") && rel.endsWith(".ts")) {
    const sourceText = fs.readFileSync(file, "utf8");
    for (const violation of findHtmlSinkViolations(sourceText, rel)) {
      errors.push(`Prohibited HTML sink in ${rel} (${violation})`);
    }
  }
}

// PD-405: the equation page (a sandboxed frame) is the only document of the app with an inline style allowance, because the input
// field library puts a style sheet of its own into the page. The policy is fixed here to the character; the policies of the app
// (`MAIN_CSP` of `--serve` and the shell's, checked below) and of the editor bundle (`STUDIO_CSP`) have no `'unsafe-inline'`.
const MATH_EDITOR_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";
const readIfThere = (rel) => (fs.existsSync(path.join(ROOT, rel)) ? fs.readFileSync(path.join(ROOT, rel), "utf8") : null);
{
  const bundleText = readIfThere("crates/consorsoffice-app/src/hwp_bundle.rs");
  const serveText = readIfThere("crates/consorsoffice-app/src/http_server.rs");
  const page = readIfThere("crates/consorsoffice-app/ui/math-editor.html");
  // nosemgrep: detect-non-literal-regexp name은 바로 아래 호출의 "MATH_EDITOR_CSP"류 리터럴뿐이다
  const policyOf = (text, name) => new RegExp(`const ${name}: &str\\s*=\\s*"([^"]+)"`).exec(text)?.[1];
  if (bundleText !== null && policyOf(bundleText, "MATH_EDITOR_CSP") !== MATH_EDITOR_CSP) errors.push(`hwp_bundle.rs MATH_EDITOR_CSP must be exactly ${JSON.stringify(MATH_EDITOR_CSP)} (PD-405)`);
  for (const [name, text] of [["STUDIO_CSP", bundleText], ["MAIN_CSP", serveText]]) {
    const policy = text === null ? "" : policyOf(text, name);
    if (text !== null && (!policy || /unsafe-inline|style-src/.test(policy))) errors.push(`${name} must have no inline style allowance (only the equation page may, PD-405)`);
  }
  if (page !== null && (/<script(?![^>]*\ssrc=)/i.test(page) || /<style/i.test(page))) errors.push("math-editor.html must have no inline script or style element (PD-405)");
  if (page !== null && /(?:src|href)\s*=\s*"(?!\.\/)/i.test(page)) errors.push("math-editor.html may load only files next to it (PD-405)");
}

const DESKTOP_SHELL_MANIFEST = "crates/consorsoffice-desktop/Cargo.toml";
const DESKTOP_SHELL_CONFIG = "crates/consorsoffice-desktop/tauri.conf.json";
// PD-083 / PD-1095: native Rust IPC removes WebAssembly from the editor (`script-src 'self'`,
// never `unsafe-eval` or `wasm-unsafe-eval`), keeping `data:`/`blob:` images and a same-origin frame;
// there is still no inline script/style allowance.
const DESKTOP_SHELL_CSP = {
  "default-src": "'self'",
  "script-src": "'self'",
  "img-src": "'self' data: blob:",
  // PD-404: a slide's audio and video play from `blob:` URLs of the bytes the page holds.
  "media-src": "'self' blob:",
  "frame-src": "'self'",
  "connect-src": "'self' ipc: http://ipc.localhost",
  // `default-src` does not cover a base URL, form submission or embedding, and a plug-in object has no use here.
  "base-uri": "'none'",
  "object-src": "'none'",
  "form-action": "'none'",
  "frame-ancestors": "'self'",
};
// The app commands live in one Rust list (shared by build.rs and the crate); the capability file may
// grant exactly those (PD-088: engine IPC, save, and the narrow window commands; none takes a path).
const APP_COMMANDS_FILE = "crates/consorsoffice-desktop/src/app_commands.rs";
const appCommandsText = fs.existsSync(path.join(ROOT, APP_COMMANDS_FILE))
  ? fs.readFileSync(path.join(ROOT, APP_COMMANDS_FILE), "utf8")
  : "";
const DESKTOP_SHELL_PERMISSIONS = new Set(
  [...appCommandsText.matchAll(/^[ \t]*"([a-z_]+)",$/gm)].map((m) => `allow-${m[1].replaceAll("_", "-")}`)
);

// Desktop shell guard (PD-074): embedded assets only, the WebUI CSP plus the shell IPC origin,
// file associations limited to formats the window model opens, and capabilities limited to the
// app commands (no core/shell/fs/http/dialog permissions reach the WebView).
// Extensions `WindowKind::for_extension` opens (crates/consorsoffice-desktop/src/windows.rs).
const DESKTOP_OPENABLE_EXTENSIONS = [
  "docx", "dotx", "doc", "odt", "rtf", "md", "markdown", "txt", "pages", "template", "hwp", "hwpx", "hwt", "hwtx",
  "xlsx", "xls", "ods", "csv", "tsv", "pptx", "ppt", "ppsx", "odp", "eobase", "eoboard", "pdf",
];
const desktopConfigFull = path.join(ROOT, DESKTOP_SHELL_CONFIG);
if (fs.existsSync(desktopConfigFull)) {
  let conf = null;
  try {
    conf = JSON.parse(fs.readFileSync(desktopConfigFull, "utf8"));
  } catch (err) {
    errors.push(`${DESKTOP_SHELL_CONFIG} is not valid JSON: ${err.message}`);
  }
  if (conf) {
    const security = conf.app?.security || {};
    if (JSON.stringify(security.csp) !== JSON.stringify(DESKTOP_SHELL_CSP)) {
      errors.push(`${DESKTOP_SHELL_CONFIG} CSP must be exactly ${JSON.stringify(DESKTOP_SHELL_CSP)}`);
    }
    if (security.dangerousDisableAssetCspModification || conf.app?.withGlobalTauri) {
      errors.push(`${DESKTOP_SHELL_CONFIG} must not disable CSP injection or expose the global shell API`);
    }
    if (conf.build?.devUrl || conf.build?.frontendDist !== "../consorsoffice-app/ui") {
      errors.push(`${DESKTOP_SHELL_CONFIG} must load only the embedded ../consorsoffice-app/ui assets (no devUrl)`);
    }
    for (const problem of checkDesktopBundleConfig(conf)) {
      errors.push(`${DESKTOP_SHELL_CONFIG}: ${problem}`);
    }
    const linuxDir = path.join(ROOT, "crates/consorsoffice-desktop");
    const templatePath = path.join(linuxDir, LINUX_DESKTOP_TEMPLATE);
    const metainfoPath = path.join(linuxDir, LINUX_METAINFO_SOURCE);
    if (fs.existsSync(templatePath) && fs.existsSync(metainfoPath)) {
      const template = fs.readFileSync(templatePath, "utf8");
      const metainfo = fs.readFileSync(metainfoPath, "utf8");
      for (const problem of checkLinuxDesktopMetadata(conf, template, metainfo)) {
        errors.push(`${DESKTOP_SHELL_CONFIG}: ${problem}`);
      }
    }
    const openable = new Set(DESKTOP_OPENABLE_EXTENSIONS);
    for (const assoc of Array.isArray(conf.bundle?.fileAssociations) ? conf.bundle.fileAssociations : []) {
      for (const ext of Array.isArray(assoc?.ext) ? assoc.ext : []) {
        if (!openable.has(String(ext).toLowerCase())) {
          errors.push(`${DESKTOP_SHELL_CONFIG} registers a file association for '.${ext}', which the desktop window model cannot open`);
        }
      }
    }
  }
  const capDir = path.join(ROOT, "crates/consorsoffice-desktop/capabilities");
  for (const name of fs.existsSync(capDir) ? fs.readdirSync(capDir) : []) {
    const capRel = `crates/consorsoffice-desktop/capabilities/${name}`;
    let cap = null;
    try {
      cap = JSON.parse(fs.readFileSync(path.join(capDir, name), "utf8"));
    } catch (err) {
      errors.push(`${capRel} is not valid JSON: ${err.message}`);
      continue;
    }
    if (cap.remote) errors.push(`${capRel} must not grant IPC to remote URLs`);
    for (const perm of cap.permissions || []) {
      const id = typeof perm === "string" ? perm : perm?.identifier;
      if (!DESKTOP_SHELL_PERMISSIONS.has(id)) {
        errors.push(`${capRel} grants permission '${id}' beyond the ConsorsOffice app commands (${APP_COMMANDS_FILE})`);
      }
    }
    const granted = new Set((cap.permissions || []).map((perm) => (typeof perm === "string" ? perm : perm?.identifier)));
    for (const wanted of DESKTOP_SHELL_PERMISSIONS) {
      if (!granted.has(wanted)) errors.push(`${capRel} does not grant '${wanted}' although it is an app command`);
    }
    if (DESKTOP_SHELL_PERMISSIONS.size < 9) errors.push(`${APP_COMMANDS_FILE} must list the app commands (found ${DESKTOP_SHELL_PERMISSIONS.size})`);
  }
}
// The workspace MSRV is 1.93 (PD-1223, synced with Cargo.toml [workspace.package]).
const POST_MSRV_RUST_APIS = [];
for (const file of files) {
  const rel = path.relative(ROOT, file).replaceAll("\\", "/");
  if (rel.startsWith("crates/") && rel.endsWith("/Cargo.toml")) {
    const tomlText = fs.readFileSync(file, "utf8");
    if (rel === DESKTOP_SHELL_MANIFEST) {
      // The desktop shell's floor is set by its Tauri v2 + rhwp dependencies; it must declare that
      // floor explicitly and may never go below the workspace MSRV 1.93 (PD-074, PD-1223).
      const declared = tomlText.match(/^rust-version\s*=\s*"(\d+)\.(\d+)"/m);
      if (!declared || Number(declared[1]) !== 1 || Number(declared[2]) < 93) {
        errors.push(`Crate manifest ${rel} must declare an explicit rust-version >= 1.93 (Tauri/rhwp toolchain floor).`);
      }
    } else if (!tomlText.includes("rust-version.workspace = true")) {
      errors.push(`Crate manifest ${rel} is missing 'rust-version.workspace = true' for MSRV 1.93 enforcement.`);
    }
  }
  if (rel.startsWith("crates/") && rel.endsWith(".rs")) {
    const rsText = fs.readFileSync(file, "utf8");
    for (const api of POST_MSRV_RUST_APIS) {
      if (rsText.includes(api)) {
        errors.push(`Post-Rust-1.93 API '${api}' detected in ${rel} (breaks MSRV 1.93).`);
      }
    }
  }
}

const formatsLibPath = path.join(ROOT, "crates/consorsoffice-formats/src/lib.rs");
const rustSheetEnginePath = path.join(ROOT, "crates/consorsoffice-formats/src/sheet_engine/mod.rs");
const ribbonCatalogJsPath = path.join(ROOT, "crates/consorsoffice-app/ui/ribbon-catalog.js");
const rustIpcLibPath = path.join(ROOT, "crates/consorsoffice-app/src/lib.rs");

if (
  fs.existsSync(formatsLibPath) &&
  fs.existsSync(rustSheetEnginePath) &&
  fs.existsSync(ribbonCatalogJsPath) &&
  fs.existsSync(rustIpcLibPath)
) {
  // Sources are read with LF line endings so the line-anchored counts below match a CRLF checkout
  // (Windows release runners) the same way they match on Linux and macOS.
  const readSourceLf = (file) => fs.readFileSync(file, "utf8").replaceAll("\r\n", "\n");

  // Read/write formats: the DocumentFormat variants minus the experimental-write formats (Pages).
  const formatsLib = readSourceLf(formatsLibPath);
  const enumBody = (formatsLib.split("pub enum DocumentFormat {")[1] || "").split("\n}")[0];
  const variantCount = enumBody.split("\n").filter((line) => /^\s+[A-Z][A-Za-z0-9]*,$/.test(line)).length;
  const readOnlyCount = Number((formatsLib.match(/EXPERIMENTAL_WRITE:\s*\[DocumentFormat;\s*(\d+)\]/) || [])[1] || 0);
  const formatCount = variantCount - readOnlyCount;

  const sheetEngineSrc = readSourceLf(rustSheetEnginePath);
  const hasSheetFnCatalog =
    sheetEngineSrc.includes("fn_catalog::SHEET_FN_COUNT") &&
    sheetEngineSrc.includes("assert!(SUPPORTED_FUNCTION_COUNT == EXPECTED_SUPPORTED_FUNCTION_COUNT)");
  const expectedFnMatch = sheetEngineSrc.match(
    /pub const EXPECTED_SUPPORTED_FUNCTION_COUNT:\s*usize\s*=\s*(\d+);/
  );
  const functionCount = hasSheetFnCatalog && expectedFnMatch ? Number(expectedFnMatch[1]) : 0;
  const selfTestPath = path.join(ROOT, "crates/consorsoffice-app/src/self_test.rs");
  const selfTestSrc = fs.existsSync(selfTestPath) ? readSourceLf(selfTestPath) : "";
  const selfTestFnMatch = selfTestSrc.match(/functions=(\d+)/);
  const selfTestFnCount = selfTestFnMatch ? Number(selfTestFnMatch[1]) : 0;

  const ribbonCatalogJs = readSourceLf(ribbonCatalogJsPath);
  const commonSpecCount = (ribbonCatalogJs.match(/\{\s*suffix:\s*"/g) || []).length;
  const modSpecSection = ribbonCatalogJs.split("function buildRibbonCatalog")[0].split("MODULE_SPECIFIC_SPECS")[1] || "";
  const modSpecCount = (modSpecSection.match(/\{\s*id:\s*"/g) || []).length;
  const ribbonCommandCount = commonSpecCount * 5 + modSpecCount;

  const rustIpcLib = readSourceLf(rustIpcLibPath);
  const dispatchBlock = (rustIpcLib.split("pub fn dispatch(")[1] || "").split("fn handle_workspace_bootstrap")[0] || "";
  const ipcCommandCount = dispatchBlock
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith('"') && line.includes("=>")).length;

  if (formatCount !== 20) {
    errors.push(`Expected 20 read/write DocumentFormat variants in crates/consorsoffice-formats/src/lib.rs, found ${formatCount}`);
  }
  if (!hasSheetFnCatalog || functionCount <= 0) {
    errors.push("Expected compile-time verified SHEET_FN_COUNT in crates/consorsoffice-formats/src/sheet_engine/mod.rs");
  }
  if (selfTestFnCount !== functionCount) {
    errors.push(`self_test.rs reports functions=${selfTestFnCount}, expected ${functionCount} from sheet_engine/mod.rs`);
  }
  if (ribbonCommandCount !== 140) {
    errors.push(`Expected 140 ribbon commands in ribbon-catalog.js, found ${ribbonCommandCount}`);
  }
  if (ipcCommandCount !== 16) {
    errors.push(`Expected 16 IPC dispatch arms in crates/consorsoffice-app/src/lib.rs, found ${ipcCommandCount}`);
  }

  const STALE_DOC_TOKENS = [
    "77 functions",
    "77 sheet functions",
    "77 Functions",
    "77종",
    "13종 IPC",
    "13종 명령",
    ".msi",
    ".nsis",
  ];
  // Docs may name the shell configuration only while it actually exists (PD-074).
  if (!fs.existsSync(path.join(ROOT, DESKTOP_SHELL_CONFIG))) {
    STALE_DOC_TOKENS.push("tauri.conf.json");
  }
  const DOC_SYNC_TARGETS = [
    "README.md",
    "docs/DEVELOPMENT.md",
    "docs/architecture.md",
    "docs/product-spec.md",
    "docs/policy-decisions.md",
  ];

  for (const docRel of DOC_SYNC_TARGETS) {
    const docFull = path.join(ROOT, docRel);
    if (!fs.existsSync(docFull)) continue;
    const docText = fs.readFileSync(docFull, "utf8");
    for (const stale of STALE_DOC_TOKENS) {
      if (docText.includes(stale)) {
        errors.push(`Stale specification claim "${stale}" detected in ${docRel}`);
      }
    }
    if (docRel !== "docs/policy-decisions.md") {
      if (!docText.includes(String(formatCount))) {
        errors.push(`Doc ${docRel} does not reference verified format count ${formatCount}`);
      }
      if (!docText.includes(String(functionCount))) {
        errors.push(`Doc ${docRel} does not reference verified sheet function count ${functionCount}`);
      }
    }
  }

  const archText = fs.readFileSync(path.join(ROOT, "docs/architecture.md"), "utf8");
  if (!archText.includes(`${ribbonCommandCount}종`)) {
    errors.push(`docs/architecture.md does not reference verified ribbon command count ${ribbonCommandCount}종`);
  }
  if (!archText.includes(`${ipcCommandCount}종 명령`)) {
    errors.push(`docs/architecture.md does not reference verified IPC command count ${ipcCommandCount}종 명령`);
  }
}

if (errors.length > 0) {
  console.error(["Repository hygiene check failed:", ...errors.map((err) => `  - ${err}`)].join("\n"));
  process.exitCode = 1;
} else {
  console.log(`Repository hygiene check passed (${files.length} repository files inspected, ${REQUIRED_TRACKED_CONTRACTS.length} required contracts verified, 0 local-only files tracked, WebUI CSP/XSS, markdown docs link, docs-site & numeric doc-sync guards verified).`);
}
