// Deterministic WebUI domain chunk bundler (zero external npm dependencies, CSP-safe classic IIFE output).
// Generates `crates/consorsoffice-app/ui/chunks/<id>.bundle.js` and `crates/consorsoffice-app/ui/chunks/manifest.json`.
// Usage:
//   node scripts/build-ui-chunks.mjs          # write chunks + manifest
//   node scripts/build-ui-chunks.mjs --check  # fail closed on drift or unexpected files

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI_DIR = path.join(REPO, "crates/consorsoffice-app/ui");
const CHUNKS_DIR = path.join(UI_DIR, "chunks");
const MANIFEST_NAME = "manifest.json";

const compareCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export const UI_CHUNKS = Object.freeze([
  Object.freeze({
    id: "base-board",
    domain: "baseBoard",
    lazy: true,
    output: "chunks/base-board.bundle.js",
    files: Object.freeze([
      "base-model.js",
      "base-query-cache.js",
      "base-virtual.js",
      "base-grid-window.js",
      "base-cell-nav.js",
      "base-clipboard.js",
      "base-cell-select.js",
      "base-grid-size.js",
      "base-import.js",
      "base-studio.js",
      "board-router.js",
      "board-chart-editor.js",
      "board-style-bar.js",
      "board-studio.js",
      "base-board-runtime.js",
    ]),
  }),
  Object.freeze({
    id: "doc-core",
    domain: "doc",
    lazy: false,
    output: "chunks/doc-core.bundle.js",
    files: Object.freeze([
      "doc-batch.js",
      "doc-open-type.js",
      "doc-text-fx.js",
      "doc-runs.js",
      "doc-ime.js",
      "doc-paste-sanitize.js",
      "doc-clipboard-images.js",
      "doc-rtf.js",
      "doc-paste-model.js",
      "doc-text-picture.js",
      "doc-paste-dom.js",
      "doc-paste.js",
      "doc-paste-special.js",
      "doc-line-spacing.js",
      "doc-paragraph-dialog.js",
      "doc-font-defaults.js",
      "doc-font-dialog.js",
      "doc-font-styles.js",
      "doc-runs-para.js",
      "doc-runs-ui.js",
      "doc-link.js",
      "doc-toc.js",
      "doc-table-grid.js",
      "doc-image.js",
      "doc-notes.js",
      "doc-review-nav.js",
      "doc-nav-pane.js",
      "doc-notes-ui.js",
      "doc-note-dialog.js",
      "doc-table-style.js",
      "doc-table-runs.js",
      "doc-table-tab.js",
      "doc-table.js",
      "doc-pages-core.js",
      "doc-pages.js",
      "doc-page-frame.js",
      "doc-page-setup.js",
      "doc-page-overlays.js",
      "doc-page-print.js",
      "doc-ribbon-custom.js",
      "pdf-window-split.js",
      "pdf-studio.js",
      "help-dialog.js",
      "engine-print-raster.js",
    ]),
  }),
  Object.freeze({
    id: "slide",
    domain: "slide",
    lazy: false,
    output: "chunks/slide.bundle.js",
    files: Object.freeze([
      "slide-svg.js",
      "slide-snap.js",
      "slide-fx.js",
      "slide-ext.js",
      "slide-group.js",
      "slide-stage-size.js",
      "slide-table-span.js",
      "slide-canvas.js",
      "slide-canvas-controller.js",
      "slide-clipboard.js",
      "slide-context-menu.js",
      "slide-dialogs.js",
      "slide-format.js",
      "slide-page.js",
      "slide-master-views.js",
      "slide-anim.js",
      "slide-painter.js",
      "slide-font-steps.js",
      "slide-font.js",
      "slide-overview.js",
      "slide-show-setup.js",
      "slide-show-timing.js",
      "slide-colors.js",
      "slide-quick-styles.js",
      "slide-themes.js",
      "slide-compare-merge.js",
      "slide-compare.js",
      "slide-size.js",
      "slide-crop.js",
      "slide-guides.js",
      "slide-media.js",
      "slide-parity-ui.js",
      "slide-textwarp-data.js",
      "slide-textwarp.js",
      "slide-wordart.js",
      "slide-math.js",
      "slide-anim-path.js",
      "slide-outline.js",
      "slide-rehearse.js",
      "slide-handout.js",
      "slide-table.js",
      "slide-show-anim.js",
      "slide-preview.js",
      "slide-text-case.js",
      "slide-reset.js",
      "slide-reading-view.js",
      "slide-select-objects.js",
      "slide-select-pane.js",
      "slide-anim-copy.js",
      "slide-deck-lists.js",
      "slide-shows.js",
      "slide-section.js",
      "slide-comments.js",
      "slide-actions.js",
      "slide-show-effects.js",
      "slide-text-body.js",
      "slide-text-cols.js",
      "slide-view-color.js",
      "ribbon-customizer.js",
    ]),
  }),
  Object.freeze({
    id: "sheet-workbench",
    domain: "sheet",
    lazy: false,
    output: "chunks/sheet-workbench.bundle.js",
    files: Object.freeze([
      "sheet-pivot-model.js",
      "sheet-row-height.js",
      "sheet-default-font.js",
      "sheet-calc-options.js",
      "sheet-layout-objects.js",
      "sheet-layout.js",
      "sheet-table-presets.js",
      "sheet-table-style.js",
      "sheet-table-ops.js",
      "sheet-table-gallery.js",
      "sheet-hidden-rows.js",
      "sheet-table-bake.js",
      "sheet-table-totals.js",
      "sheet-table-style-ui.js",
      "sheet-table-dedupe.js",
      "sheet-slicer.js",
      "sheet-table-grow.js",
      "sheet-table-ui.js",
      "sheet-view-state.js",
      "sheet-protect.js",
      "sheet-tab-names.js",
      "sheet-tab-strip.js",
      "sheet-outline.js",
      "sheet-ref-tokens.js",
      "sheet-look.js",
      "sheet-row-fit.js",
      "sheet-freeze.js",
      "sheet-grid-text.js",
      "sheet-grid-selection.js",
      "sheet-grid-layout-paint.js",
      "sheet-grid.js",
      "sheet-paste-core.js",
      "sheet-fill-core.js",
      "sheet-clip-html.js",
      "sheet-col-fit.js",
      "sheet-clipboard.js",
      "sheet-fill-ui.js",
      "sheet-fill-series.js",
      "sheet-fill-menu.js",
      "sheet-paste-ui.js",
      "sheet-formula-point.js",
      "sheet-point-ui.js",
      "sheet-nav.js",
      "sheet-multi-range.js",
      "sheet-shortcuts.js",
      "sheet-edit-box.js",
      "sheet-selection-chrome.js",
      "sheet-mouse.js",
      "sheet-input.js",
      "sheet-sort.js",
      "sheet-ops.js",
      "sheet-dialog-kit.js",
      "sheet-pivot-ops.js",
      "sheet-pivot-ui.js",
      "sheet-dv-widgets.js",
      "sheet-cf-presets.js",
      "sheet-cf-preview.js",
      "sheet-cf-quick-ui.js",
      "sheet-cf-bar-ui.js",
      "sheet-rules-ui.js",
      "sheet-format.js",
      "sheet-numfmt-ui.js",
      "sheet-look-ops.js",
      "sheet-color-ui.js",
      "sheet-look-ui.js",
      "sheet-filter.js",
      "sheet-filter-ui.js",
      "chart-kind-doughnut.js",
      "chart-kind-radar.js",
      "chart-kind-bubble.js",
      "chart-kind-stock.js",
      "chart-kind-combo.js",
      "sheet-chart-format.js",
      "sheet-chart-data.js",
      "sheet-chart-svg.js",
      "sheet-chart-ui.js",
      "sheet-sort-ui.js",
      "sheet-view-ui.js",
      "sheet-view-options.js",
      "sheet-window-split.js",
      "sheet-zoom-selection.js",
      "sheet-trace.js",
      "sheet-trace-ui.js",
      "sheet-formula-steps.js",
      "sheet-formula-eval-ui.js",
      "sheet-error-check.js",
      "sheet-a11y.js",
      "sheet-watch.js",
      "sheet-page.js",
      "sheet-page-print.js",
      "sheet-names-ui.js",
      "sheet-link-ui.js",
      "sheet-protect-ui.js",
      "sheet-protect-ranges.js",
      "sheet-outline-ui.js",
      "sheet-tabs.js",
      "sheet-tab-ui.js",
      "sheet-tab-menu.js",
      "sheet-media-ui.js",
      "sheet-shape-ui.js",
      "sheet-select-pane.js",
      "sheet-object-arrange.js",
      "sheet-note-ui.js",
      "sheet-row-resize.js",
      "sheet-size-dialogs.js",
      "sheet-context-menu.js",
      "sheet-text-columns.js",
      "sheet-special-cells.js",
      "sheet-goto.js",
      "sheet-pick-list.js",
      "sheet-subtotal.js",
      "sheet-subtotal-ui.js",
      "sheet-consolidate.js",
      "sheet-consolidate-ui.js",
      "sheet-spark-svg.js",
      "sheet-spark-store.js",
      "sheet-spark-paint.js",
      "sheet-spark-ui.js",
      "sheet-clear-ui.js",
      "sheet-format-painter.js",
      "sheet-adv-filter.js",
      "sheet-goal-seek.js",
      "sheet-whatif-engine.js",
      "sheet-data-table-ui.js",
      "sheet-scenario-ui.js",
      "sheet-solver-ui.js",
      "sheet-flash-fill.js",
      "sheet-bg-ui.js",
      "sheet-equation-ui.js",
      "sheet-theme-ui.js",
      "sheet-pivot-chart-ui.js",
      "sheet-forecast-ui.js",
      "sheet-analysis-ui.js",
      "sheet-remaining-ui.js",
      "sheet-cell-style-list.js",
      "sheet-cell-styles.js",
      "sheet-structure.js",
      "sheet-cell-write.js",
      "sheet-view-live.js",
      "sheet-cell-edit.js",
      "sheet-formula-bar.js",
      "sheet-controller.js",
      "sheet-delta.js",
      "sheet-history.js",
    ]),
  }),
  Object.freeze({
    id: "copilot",
    domain: "copilot",
    lazy: false,
    output: "chunks/copilot.bundle.js",
    files: Object.freeze([
      "copilot-catalog.js",
      "copilot-text.js",
      "copilot-diff.js",
      "copilot-markdown.js",
      "copilot-doc-html.js",
      "copilot-edit-mode.js",
      "copilot-sheet-ops.js",
      "copilot-slide-read.js",
      "copilot-ext-ops.js",
      "copilot-camera-fsm.js",
      "copilot-sweep.js",
      "copilot-audit-bar.js",
      "copilot-presence.js",
      "copilot-tool-registry.js",
      "copilot-spatial.js",
      "copilot-typing.js",
      "copilot-cursor.js",
      "copilot-timeline.js",
      "copilot-stream.js",
      "copilot-pdf-ops.js",
      "copilot-preview.js",
      "copilot-perform-slide.js",
      "copilot-perform-sheet.js",
      "copilot-perform-ext.js",
      "copilot-perform-hwp.js",
      "copilot-perform-cite.js",
      "copilot-perform.js",
      "copilot-actuator.js",
      "copilot-real.js",
      "copilot-real-doc.js",
      "copilot-real-ext.js",
      "copilot-real-sheet.js",
      "copilot-real-slide.js",
      "copilot-real-turn.js",
      "copilot-actions.js",
      "copilot-context-compact.js",
      "copilot-session-anchor.js",
      "copilot-stuck-detector.js",
      "copilot-taint-guard.js",
      "copilot-plan-mode.js",
      "copilot-slide-critic.js",
      "copilot-agent-loop.js",
      "copilot-ghost.js",
      "copilot-prefs.js",
      "copilot-keychain-ui.js",
      "copilot-instructions.js",
      "copilot-skills.js",
      "copilot-model-ui.js",
      "copilot-composer-input.js",
      "copilot-feedback.js",
      "copilot-popup-menu.js",
      "copilot-step-labels.js",
      "copilot-thread-view.js",
      "copilot-threads.js",
      "copilot-queue.js",
      "copilot-turn-rail.js",
      "copilot-suggestions.js",
      "copilot-vision.js",
      "copilot-mentions.js",
      "copilot-inline.js",
      "copilot-revisions.js",
      "copilot-mcp-ui.js",
      "copilot-plus-menu.js",
      "copilot-ui.js",
      "copilot-overview-ruler.js",
    ]),
  }),
]);

function sha256Hex(text) {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

function resolveUiFile(uiDir, name) {
  if (typeof name !== "string" || !/^[a-z0-9._-]+\.js$/i.test(name)) {
    throw new Error(`Invalid UI source filename: ${String(name)}`);
  }
  const full = path.resolve(uiDir, name);
  if (path.dirname(full) !== path.resolve(uiDir)) {
    throw new Error(`UI source escapes ui/: ${name}`);
  }
  return full;
}

const ATTRIBUTION_MARKER_RE = /참조 구현|구조 참조|reference implementation|adapted from/i;
const LEADING_COMMENT_LINE_RE = /^\s*(?:\/\/|\/\*|\*|$)/;

function stripLeadingAttributionHeader(source, name) {
  const lines = source.split("\n");
  let end = 0;
  let inBlock = false;
  while (end < lines.length) {
    const line = lines[end];
    const trimmed = line.trim();
    if (inBlock) {
      end += 1;
      if (trimmed.includes("*/")) inBlock = false;
      continue;
    }
    if (trimmed === "" || trimmed.startsWith("//")) {
      end += 1;
      continue;
    }
    if (trimmed.startsWith("/*")) {
      end += 1;
      if (!trimmed.includes("*/")) inBlock = true;
      continue;
    }
    break;
  }
  const header = lines.slice(0, end).join("\n");
  if (!ATTRIBUTION_MARKER_RE.test(header)) return source;
  return [
    `/* source header preserved in ui/${name} and THIRD_PARTY_NOTICES.md */`,
    ...lines.slice(end),
  ].join("\n");
}

export function renderChunkBundle(chunk, uiDir = UI_DIR) {
  const parts = [
    "// Generated by scripts/build-ui-chunks.mjs — do not edit by hand.",
    `// Chunk: ${chunk.id} | Domain: ${chunk.domain} | Mode: ${chunk.lazy ? "lazy" : "eager"} | Modules: ${chunk.files.length}`,
    "(function (host) {",
    '  "use strict";',
    "  host.__CONSORSOFFICE_CHUNK_CAPTURE__ = new Set(Object.keys(host));",
    "})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);",
    "",
  ];
  let sourceBytes = 0;
  for (const name of chunk.files) {
    const full = resolveUiFile(uiDir, name);
    const raw = fs.readFileSync(full, "utf8").replaceAll("\r\n", "\n");
    sourceBytes += Buffer.byteLength(raw, "utf8");
    const body = stripLeadingAttributionHeader(raw, name);
    parts.push(`/* === module: ${name} === */`);
    parts.push(body.trimEnd());
    parts.push(";");
    parts.push("");
  }
  parts.push(
    "(function (host) {",
    '  "use strict";',
    "  const before = host.__CONSORSOFFICE_CHUNK_CAPTURE__;",
    "  delete host.__CONSORSOFFICE_CHUNK_CAPTURE__;",
    "  const reg = host.__CONSORSOFFICE__;",
    "  const bridged = [];",
    '  if (reg && typeof reg.bridgeLegacyGlobal === "function" && before) {',
    "    const keys = Object.keys(host).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));",
    "    for (const key of keys) {",
    '      if (!before.has(key) && key.startsWith("__CONSORSOFFICE_") && key.endsWith("__")) {',
    `        reg.bridgeLegacyGlobal(${JSON.stringify(chunk.domain)}, key);`,
    "        bridged.push(key);",
    "      }",
    "    }",
    "  }",
    `  reg?.markChunkLoaded?.(${JSON.stringify(chunk.id)}, {`,
    `    domain: ${JSON.stringify(chunk.domain)},`,
    `    files: ${JSON.stringify(chunk.files)},`,
    "    bridgedGlobals: bridged,",
    "  });",
    "})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);",
    ""
  );
  const content = parts.join("\n");
  // Syntax check without executing code.
  new vm.Script(content, { filename: chunk.output });
  return {
    content,
    sourceBytes,
    bundleBytes: Buffer.byteLength(content, "utf8"),
    sha256: sha256Hex(content),
  };
}

export function computeChunkArtifacts(uiDir = UI_DIR) {
  const seenFiles = new Set();
  const bundles = new Map();
  const manifestChunks = [];
  let totalSourceBytes = 0;
  let totalBundleBytes = 0;
  let lazySourceBytes = 0;

  for (const chunk of UI_CHUNKS) {
    for (const name of chunk.files) {
      if (seenFiles.has(name)) {
        throw new Error(`Duplicate module across chunks: ${name}`);
      }
      seenFiles.add(name);
    }
    const built = renderChunkBundle(chunk, uiDir);
    const outFile = path.basename(chunk.output);
    bundles.set(outFile, built.content);
    totalSourceBytes += built.sourceBytes;
    totalBundleBytes += built.bundleBytes;
    if (chunk.lazy) lazySourceBytes += built.sourceBytes;
    manifestChunks.push({
      id: chunk.id,
      domain: chunk.domain,
      lazy: chunk.lazy,
      output: chunk.output,
      fileCount: chunk.files.length,
      sourceBytes: built.sourceBytes,
      bundleBytes: built.bundleBytes,
      sha256: built.sha256,
      files: [...chunk.files],
    });
  }

  const manifest = {
    version: 1,
    generator: "scripts/build-ui-chunks.mjs",
    totals: {
      chunkCount: manifestChunks.length,
      bundledFileCount: seenFiles.size,
      totalSourceBytes,
      totalBundleBytes,
      lazySourceBytes,
    },
    chunks: manifestChunks,
  };
  const manifestText = JSON.stringify(manifest, null, 2) + "\n";
  return { bundles, manifest, manifestText };
}

export function buildAllChunks(uiDir = UI_DIR) {
  const chunksDir = path.join(uiDir, "chunks");
  const { bundles, manifest, manifestText } = computeChunkArtifacts(uiDir);
  fs.mkdirSync(chunksDir, { recursive: true });
  const expectedNames = new Set([...bundles.keys(), MANIFEST_NAME]);
  for (const entry of fs.readdirSync(chunksDir)) {
    if (!expectedNames.has(entry)) {
      fs.unlinkSync(path.join(chunksDir, entry));
    }
  }
  for (const [name, content] of bundles.entries()) {
    fs.writeFileSync(path.join(chunksDir, name), content, "utf8");
  }
  fs.writeFileSync(path.join(chunksDir, MANIFEST_NAME), manifestText, "utf8");
  return manifest;
}

export function checkAllChunks(uiDir = UI_DIR) {
  const chunksDir = path.join(uiDir, "chunks");
  const problems = [];
  if (!fs.existsSync(chunksDir)) {
    return [`Missing chunks directory: ${chunksDir}`];
  }
  const { bundles, manifestText } = computeChunkArtifacts(uiDir);
  const expected = new Map([...bundles.entries(), [MANIFEST_NAME, manifestText]]);
  const actualNames = fs.readdirSync(chunksDir).sort(compareCodeUnits);
  const expectedNames = Array.from(expected.keys()).sort(compareCodeUnits);
  for (const name of actualNames) {
    if (!expected.has(name)) problems.push(`Unexpected chunk file: crates/consorsoffice-app/ui/chunks/${name}`);
  }
  for (const name of expectedNames) {
    const full = path.join(chunksDir, name);
    if (!fs.existsSync(full)) {
      problems.push(`Missing chunk file: crates/consorsoffice-app/ui/chunks/${name}`);
      continue;
    }
    const disk = fs.readFileSync(full, "utf8");
    if (disk !== expected.get(name)) {
      problems.push(`Stale chunk artifact (run node scripts/build-ui-chunks.mjs): crates/consorsoffice-app/ui/chunks/${name}`);
    }
  }
  return problems;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const checkOnly = process.argv.includes("--check");
  if (checkOnly) {
    const problems = checkAllChunks();
    if (problems.length > 0) {
      console.error(["UI chunk check failed:", ...problems.map((p) => `  - ${p}`)].join("\n"));
      process.exitCode = 1;
    } else {
      console.log(`UI chunk check passed (${UI_CHUNKS.length} chunks verified deterministically).`);
    }
  } else {
    const manifest = buildAllChunks();
    console.log(
      `Built ${manifest.totals.chunkCount} UI chunks (${manifest.totals.bundledFileCount} modules, ${(manifest.totals.totalBundleBytes / 1024).toFixed(1)} KiB total, ${(manifest.totals.lazySourceBytes / 1024).toFixed(1)} KiB lazy).`
    );
  }
}
