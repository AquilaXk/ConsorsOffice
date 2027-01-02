#!/usr/bin/env node
/**
 * Self-contained SVG / HTML visual debug overlay generator for ConsorsOffice `PageLayerTree`.
 *
 * Highlights:
 *   - Every node with `bbox_pt` mismatch > 1.5 pt (red box + dashed blue expected box + delta badge)
 *   - Substituted fonts recorded on each page (amber banner + highlighted text runs)
 *   - `source_node_id` labels on inspected and mismatched nodes
 *
 * CLI usage:
 *   node scripts/oracle/debug-overlay.mjs --tree <page-layer-tree.json> [--report <compare.json>] --out <overlay.svg|overlay.html>
 */

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { EXTERNAL_MAX_BOX_ERROR_PT } from "./fidelity-compare.mjs";

function escapeXml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function fmtPt(num) {
  const n = Number(num);
  return Number.isFinite(n) ? Number(n.toFixed(2)) : 0;
}

function extractMismatches(comparisonReport) {
  if (!comparisonReport) return [];
  if (Array.isArray(comparisonReport)) return comparisonReport;
  if (Array.isArray(comparisonReport.mismatches)) return comparisonReport.mismatches;
  if (Array.isArray(comparisonReport.gates?.layoutLedger?.mismatches)) {
    return comparisonReport.gates.layoutLedger.mismatches;
  }
  return [];
}

function collectPageOps(page) {
  const items = [];
  const layers = Array.isArray(page.layers) ? page.layers : [];
  for (const layer of layers) {
    const ops = Array.isArray(layer.ops) ? layer.ops : [];
    for (const op of ops) {
      if (!op || !op.anchor || !op.bbox_pt) continue;
      if (op.op === "clip_pop" || op.op === "group_pop") continue;
      items.push({ layerKind: layer.kind ?? "body", op });
    }
  }
  return items;
}

function buildMismatchLookup(mismatches, pageIndex, maxBoxErrorPt) {
  const byNodeId = new Map();
  for (const item of mismatches) {
    if (Number(item.page_index ?? 0) !== Number(pageIndex)) continue;
    const errorPt = Number(item.error_pt ?? 0);
    if (!Number.isFinite(errorPt) || errorPt <= maxBoxErrorPt) continue;
    const id = String(item.source_node_id ?? "");
    const existing = byNodeId.get(id);
    if (!existing || errorPt > existing.error_pt) {
      byNodeId.set(id, item);
    }
  }
  return byNodeId;
}

/**
 * Renders one `PageNode` from a `PageLayerTree` into a self-contained SVG string highlighting
 * mismatched boxes (`> maxBoxErrorPt`), substituted fonts, and `source_node_id` labels.
 */
export function renderPageDebugSvg(page, mismatches = [], options = {}) {
  const maxBoxErrorPt = options.maxBoxErrorPt ?? EXTERNAL_MAX_BOX_ERROR_PT;
  const pageIndex = Number(page?.page_index ?? 0);
  const width = Math.max(1, fmtPt(page?.width_pt ?? 595.28));
  const height = Math.max(1, fmtPt(page?.height_pt ?? 841.89));

  const subs = Array.isArray(page?.font_substitutions) ? page.font_substitutions : [];
  const substitutedFamilies = new Set();
  for (const sub of subs) {
    if (sub?.requested) substitutedFamilies.add(String(sub.requested).toLowerCase());
    if (sub?.resolved) substitutedFamilies.add(String(sub.resolved).toLowerCase());
  }

  const mismatchMap = buildMismatchLookup(mismatches, pageIndex, maxBoxErrorPt);
  const ops = collectPageOps(page);

  const legendHeight = subs.length > 0 ? 28 + subs.length * 16 : 0;
  const totalHeight = fmtPt(height + legendHeight);

  const lines = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${totalHeight}" viewBox="0 0 ${width} ${totalHeight}" data-page-index="${pageIndex}">`,
    "  <style>",
    "    .page-bg { fill: #ffffff; stroke: #cbd5e1; stroke-width: 1; }",
    "    .op-box { fill: none; stroke: #94a3b8; stroke-width: 0.5; stroke-opacity: 0.6; }",
    "    .sub-font-box { fill: #fef3c7; fill-opacity: 0.45; stroke: #d97706; stroke-width: 1; }",
    "    .mismatch-actual { fill: #fee2e2; fill-opacity: 0.45; stroke: #dc2626; stroke-width: 1.5; }",
    "    .mismatch-expected { fill: none; stroke: #2563eb; stroke-width: 1.2; stroke-dasharray: 4 2; }",
    "    .node-label { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 8px; fill: #334155; }",
    "    .mismatch-label { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 8.5px; font-weight: 700; fill: #b91c1c; }",
    "    .sub-banner { fill: #fffbeb; stroke: #f59e0b; stroke-width: 1; }",
    "    .sub-text { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 9px; fill: #92400e; }",
    "  </style>",
    `  <rect class="page-bg" x="0" y="0" width="${width}" height="${height}" />`,
  ];

  // Base layer boxes + font substitution highlights + source_node_id labels
  lines.push('  <g class="layer-nodes">');
  for (const { layerKind, op } of ops) {
    const id = String(op.anchor.source_node_id ?? "");
    const b = op.bbox_pt;
    const x = fmtPt(b.x);
    const y = fmtPt(b.y);
    const w = fmtPt(b.width);
    const h = fmtPt(b.height);
    const isSubFont =
      op.op === "text_run" &&
      typeof op.font_family === "string" &&
      substitutedFamilies.has(op.font_family.toLowerCase());
    const mismatch = mismatchMap.get(id);

    const cls = mismatch ? "mismatch-actual" : isSubFont ? "sub-font-box" : "op-box";
    lines.push(
      `    <g data-source-node-id="${escapeXml(id)}" data-layer="${escapeXml(layerKind)}" data-op="${escapeXml(op.op)}"${mismatch ? ` data-mismatch-pt="${fmtPt(mismatch.error_pt)}"` : ""}${isSubFont ? ' data-font-substituted="true"' : ""}>`,
    );
    lines.push(`      <rect class="${cls}" x="${x}" y="${y}" width="${w}" height="${h}" />`);

    if (mismatch && mismatch.expected_bbox_pt) {
      const eb = mismatch.expected_bbox_pt;
      lines.push(
        `      <rect class="mismatch-expected" x="${fmtPt(eb.x)}" y="${fmtPt(eb.y)}" width="${fmtPt(eb.width)}" height="${fmtPt(eb.height)}" />`,
      );
    }

    const labelY = Math.max(9, fmtPt(y - 2));
    if (mismatch) {
      lines.push(
        `      <text class="mismatch-label" x="${x}" y="${labelY}">${escapeXml(id)} (Δ${fmtPt(mismatch.error_pt)}pt)</text>`,
      );
    } else {
      lines.push(`      <text class="node-label" x="${x}" y="${labelY}">${escapeXml(id)}</text>`);
    }
    lines.push("    </g>");
  }
  lines.push("  </g>");

  // Substituted font summary banner at the bottom of the page SVG
  if (subs.length > 0) {
    lines.push('  <g class="font-substitutions">');
    lines.push(
      `    <rect class="sub-banner" x="4" y="${fmtPt(height + 4)}" width="${fmtPt(Math.max(10, width - 8))}" height="${fmtPt(legendHeight - 8)}" rx="4" />`,
    );
    lines.push(
      `    <text class="sub-text" x="12" y="${fmtPt(height + 18)}" font-weight="700">Font Substitutions (${subs.length})</text>`,
    );
    subs.forEach((sub, idx) => {
      const warnTag = sub.warn_user ? " [WARN]" : "";
      const scale = Number.isFinite(Number(sub.width_scale)) ? Number(sub.width_scale).toFixed(3) : "1.000";
      const line = `${sub.requested} -> ${sub.resolved} (${sub.tier ?? "substituted"}, scale=${scale})${warnTag}`;
      lines.push(
        `    <text class="sub-text" x="12" y="${fmtPt(height + 34 + idx * 16)}">${escapeXml(line)}</text>`,
      );
    });
    lines.push("  </g>");
  }

  lines.push("</svg>");
  return `${lines.join("\n")}\n`;
}

/**
 * Renders an entire `PageLayerTree` and fidelity comparison report into a self-contained HTML
 * visual inspection document containing one annotated SVG per page.
 */
export function renderDebugOverlayHtml(tree, comparisonReport = null, options = {}) {
  if (!tree || typeof tree !== "object" || !Array.isArray(tree.pages)) {
    throw new Error("Expected PageLayerTree object with a pages array");
  }
  const maxBoxErrorPt = options.maxBoxErrorPt ?? EXTERNAL_MAX_BOX_ERROR_PT;
  const mismatches = extractMismatches(comparisonReport);
  const pages = [...tree.pages].sort((a, b) => (a.page_index ?? 0) - (b.page_index ?? 0));

  let totalSubs = 0;
  for (const p of pages) {
    totalSubs += Array.isArray(p.font_substitutions) ? p.font_substitutions.length : 0;
  }

  const pageSections = pages.map((page) => {
    const pageMismatches = mismatches.filter(
      (m) => Number(m.page_index ?? 0) === Number(page.page_index ?? 0) && Number(m.error_pt ?? 0) > maxBoxErrorPt,
    );
    const svg = renderPageDebugSvg(page, mismatches, { maxBoxErrorPt });
    return [
      `<section class="page-card" data-page-index="${Number(page.page_index ?? 0)}">`,
      `  <h2>Page ${Number(page.page_index ?? 0) + 1} (${fmtPt(page.width_pt)} &times; ${fmtPt(page.height_pt)} pt) &mdash; ${pageMismatches.length} box mismatch(es), ${(page.font_substitutions ?? []).length} font substitution(s)</h2>`,
      `  <div class="svg-wrap">${svg}</div>`,
      "</section>",
    ].join("\n");
  });

  const title = tree.document_id ? `Debug Overlay — ${tree.document_id}` : "ConsorsOffice Debug Overlay";
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '  <meta charset="utf-8" />',
    `  <title>${escapeXml(title)}</title>`,
    "  <style>",
    "    body { font-family: system-ui, -apple-system, sans-serif; margin: 20px; background: #f8fafc; color: #0f172a; }",
    "    header { margin-bottom: 16px; padding: 12px 16px; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 8px; }",
    "    .meta { font-size: 13px; color: #475569; margin-top: 4px; }",
    "    .page-card { margin-bottom: 20px; padding: 12px 16px; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 8px; }",
    "    .page-card h2 { font-size: 14px; margin: 0 0 10px 0; }",
    "    .svg-wrap { overflow-x: auto; }",
    "  </style>",
    "</head>",
    "<body>",
    "  <header>",
    `    <h1>${escapeXml(title)}</h1>`,
    `    <div class="meta">Pages: ${pages.length} | Box mismatches (&gt; ${maxBoxErrorPt} pt): ${mismatches.filter((m) => Number(m.error_pt ?? 0) > maxBoxErrorPt).length} | Substituted fonts: ${totalSubs}</div>`,
    "  </header>",
    ...pageSections,
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--tree" || arg === "--report" || arg === "--out") {
      const val = argv[i + 1];
      if (!val || val.startsWith("--")) {
        throw new Error(`Missing value for ${arg}`);
      }
      opts[arg.slice(2)] = val;
      i += 1;
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }
  if (!opts.tree || !opts.out) {
    throw new Error("Usage: debug-overlay.mjs --tree <page-layer-tree.json> [--report <compare.json>] --out <file.svg|file.html>");
  }
  return opts;
}

function main() {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const tree = JSON.parse(fs.readFileSync(path.resolve(opts.tree), "utf8"));
    const report = opts.report ? JSON.parse(fs.readFileSync(path.resolve(opts.report), "utf8")) : null;
    const outPath = path.resolve(opts.out);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });

    const output = outPath.toLowerCase().endsWith(".svg")
      ? renderPageDebugSvg(tree.pages?.[0] ?? {}, extractMismatches(report))
      : renderDebugOverlayHtml(tree, report);
    fs.writeFileSync(outPath, output, "utf8");
  } catch (err) {
    console.error(`debug-overlay failed: ${err.message}`);
    process.exit(1);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main();
}
