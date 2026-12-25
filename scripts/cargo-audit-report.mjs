#!/usr/bin/env node
/**
 * Parses `cargo audit --json` reports across Cargo lockfiles, enforces bounded payload parsing
 * and fail-closed report schema validation, applies a dated allowlist with mandatory rationale,
 * emits CI warning/error annotations, writes a summary table to GITHUB_STEP_SUMMARY, and always
 * fails when any unallowlisted vulnerability is present.
 *
 * Uses Node.js built-in modules only.
 */

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { escapeWorkflowCommand } from "./workflow-command.mjs";

const MAX_REPORT_BYTES = 16 * 1024 * 1024;
const MAX_ALLOWLIST_BYTES = 1024 * 1024;
const ADVISORY_ID_RE = /^RUSTSEC-\d{4}-\d{4}$/;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function escapeMarkdownCell(value) {
  return String(value ?? "").replace(/\r?\n/g, " ").replaceAll("|", "\\|");
}

function parseJsonObject(rawText, label, emptyMessage, sizeLimit) {
  if (typeof rawText !== "string" || rawText.trim().length === 0) {
    throw new Error(emptyMessage);
  }
  if (Buffer.byteLength(rawText, "utf8") > sizeLimit) {
    throw new Error(`${label} exceeds ${sizeLimit} bytes`);
  }
  let doc;
  try {
    doc = JSON.parse(rawText);
  } catch (err) {
    throw new Error(`${label} is invalid JSON: ${err.message}`);
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    throw new Error(`${label} must be a JSON object`);
  }
  return doc;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isIsoDate(value) {
  if (typeof value !== "string") return false;
  const match = ISO_DATE_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function utcToday() {
  return new Date().toISOString().slice(0, 10);
}

export function parseCargoAuditJson(rawText, label) {
  const doc = parseJsonObject(
    rawText,
    `cargo audit report '${label}'`,
    `cargo audit report '${label}' is empty`,
    MAX_REPORT_BYTES,
  );
  if (!isPlainObject(doc.vulnerabilities) || !Array.isArray(doc.vulnerabilities.list)) {
    throw new Error(`cargo audit report '${label}' is missing vulnerabilities.list (audit execution may have failed)`);
  }
  const rawVulns = doc.vulnerabilities.list;
  if (
    !Number.isInteger(doc.vulnerabilities.count) ||
    doc.vulnerabilities.count !== rawVulns.length ||
    typeof doc.vulnerabilities.found !== "boolean" ||
    doc.vulnerabilities.found !== (rawVulns.length > 0)
  ) {
    throw new Error(`cargo audit report '${label}' has inconsistent vulnerabilities summary`);
  }
  if (
    !isPlainObject(doc.database) ||
    !Number.isInteger(doc.database["advisory-count"]) ||
    doc.database["advisory-count"] <= 0
  ) {
    throw new Error(`cargo audit report '${label}' is missing a loaded advisory database`);
  }
  if (
    !isPlainObject(doc.lockfile) ||
    !Number.isInteger(doc.lockfile["dependency-count"]) ||
    doc.lockfile["dependency-count"] < 0
  ) {
    throw new Error(`cargo audit report '${label}' is missing lockfile metadata`);
  }
  if (!isPlainObject(doc.settings) || !Array.isArray(doc.settings.ignore)) {
    throw new Error(`cargo audit report '${label}' is missing audit settings`);
  }
  if (doc.settings.ignore.length > 0) {
    throw new Error(`cargo audit report '${label}' used settings.ignore; declare reviewed exceptions in the allowlist`);
  }

  const vulnerabilities = rawVulns.map((item) => ({
    label,
    id: item?.advisory?.id ?? "(unknown)",
    pkg: item?.package?.name ?? "(unknown)",
    version: item?.package?.version ?? "?",
    title: item?.advisory?.title ?? "",
    patched: Array.isArray(item?.versions?.patched) && item.versions.patched.length > 0
      ? item.versions.patched.join(", ")
      : "none",
  }));

  const warnings = [];
  if (doc.warnings && typeof doc.warnings === "object") {
    for (const [kind, entries] of Object.entries(doc.warnings)) {
      if (!Array.isArray(entries)) continue;
      for (const entry of entries) {
        warnings.push({
          label,
          kind,
          id: entry?.advisory?.id ?? "-",
          pkg: entry?.package?.name ?? "(unknown)",
          version: entry?.package?.version ?? "?",
          title: entry?.advisory?.title ?? "",
        });
      }
    }
  }

  return { label, vulnerabilities, warnings };
}

export function parseCargoAuditAllowlist(rawText, { today = utcToday() } = {}) {
  const doc = parseJsonObject(
    rawText,
    "cargo audit allowlist",
    "cargo audit allowlist is empty",
    MAX_ALLOWLIST_BYTES,
  );
  if (!Array.isArray(doc.entries)) {
    throw new Error("cargo audit allowlist must contain an entries array");
  }

  const seen = new Set();
  return doc.entries.map((item, index) => {
    const position = `cargo audit allowlist entry #${index + 1}`;
    if (!isPlainObject(item)) {
      throw new Error(`${position} must be a JSON object`);
    }
    const advisory = typeof item.advisory === "string" ? item.advisory.trim() : "";
    if (!ADVISORY_ID_RE.test(advisory)) {
      throw new Error(`${position} has a missing or invalid advisory id`);
    }
    const pkg = typeof item.package === "string" ? item.package.trim() : "";
    if (!pkg) {
      throw new Error(`${position} (${advisory}) is missing package`);
    }
    if (!isIsoDate(item.expires)) {
      throw new Error(`${position} (${advisory}) has a missing or invalid expiry date`);
    }
    if (item.expires < today) {
      throw new Error(`${position} (${advisory}) expired on ${item.expires}`);
    }
    const reason = typeof item.reason === "string" ? item.reason.trim() : "";
    if (!reason) {
      throw new Error(`${position} (${advisory}) is missing rationale`);
    }
    const key = `${advisory}\u0000${pkg}`;
    if (seen.has(key)) {
      throw new Error(`${position} (${advisory}) duplicates package ${pkg}`);
    }
    seen.add(key);
    return { advisory, package: pkg, expires: item.expires, reason };
  });
}

export function aggregateCargoAuditReports(parsedReports) {
  const vulnerabilities = parsedReports.flatMap((r) => r.vulnerabilities);
  const warnings = parsedReports.flatMap((r) => r.warnings);
  return {
    reports: parsedReports,
    vulnerabilityCount: vulnerabilities.length,
    warningCount: warnings.length,
    vulnerabilities,
    warnings,
    allowed: [],
    allowlistedCount: 0,
  };
}

export function applyCargoAuditAllowlist(summary, allowlist = []) {
  const byKey = new Map(allowlist.map((entry) => [`${entry.advisory}\u0000${entry.package}`, entry]));
  const vulnerabilities = [];
  const allowed = [];
  for (const vuln of summary.vulnerabilities) {
    const entry = byKey.get(`${vuln.id}\u0000${vuln.pkg}`);
    if (entry) {
      allowed.push({ ...vuln, expires: entry.expires, reason: entry.reason });
    } else {
      vulnerabilities.push(vuln);
    }
  }
  return {
    ...summary,
    vulnerabilities,
    vulnerabilityCount: vulnerabilities.length,
    allowed,
    allowlistedCount: allowed.length,
  };
}

export function formatCargoAuditMarkdown(summary) {
  const lines = ["## Cargo Dependency Audit", ""];
  lines.push(`- **Vulnerabilities**: ${summary.vulnerabilityCount}`);
  lines.push(`- **Allowlisted**: ${summary.allowlistedCount ?? 0}`);
  lines.push(`- **Informational warnings**: ${summary.warningCount}`, "");

  if (summary.vulnerabilities.length > 0) {
    lines.push("| Target | ID | Package | Version | Patched | Title |", "| --- | --- | --- | --- | --- | --- |");
    for (const v of summary.vulnerabilities) {
      lines.push(
        `| \`${escapeMarkdownCell(v.label)}\` | \`${escapeMarkdownCell(v.id)}\` | \`${escapeMarkdownCell(v.pkg)}\` | \`${escapeMarkdownCell(v.version)}\` | \`${escapeMarkdownCell(v.patched)}\` | ${escapeMarkdownCell(v.title)} |`,
      );
    }
    lines.push("");
  }

  if ((summary.allowed ?? []).length > 0) {
    lines.push("| Target | ID | Package | Version | Expires | Reason |", "| --- | --- | --- | --- | --- | --- |");
    for (const v of summary.allowed) {
      lines.push(
        `| \`${escapeMarkdownCell(v.label)}\` | \`${escapeMarkdownCell(v.id)}\` | \`${escapeMarkdownCell(v.pkg)}\` | \`${escapeMarkdownCell(v.version)}\` | \`${escapeMarkdownCell(v.expires)}\` | ${escapeMarkdownCell(v.reason)} |`,
      );
    }
    lines.push("");
  }

  if (summary.warnings.length > 0) {
    lines.push("| Target | Kind | Package | Version | ID |", "| --- | --- | --- | --- | --- |");
    for (const w of summary.warnings) {
      lines.push(
        `| \`${escapeMarkdownCell(w.label)}\` | ${escapeMarkdownCell(w.kind)} | \`${escapeMarkdownCell(w.pkg)}\` | \`${escapeMarkdownCell(w.version)}\` | \`${escapeMarkdownCell(w.id)}\` |`,
      );
    }
    lines.push("");
  }
  return lines.join("\n");
}

function parseArgs(argv) {
  const reports = [];
  let allowlist = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--report" && argv[i + 1]) {
      const spec = argv[++i];
      const eq = spec.indexOf("=");
      if (eq <= 0 || eq === spec.length - 1) {
        throw new Error(`invalid --report '${spec}' (expected <label>=<path>)`);
      }
      reports.push({ label: spec.slice(0, eq), file: spec.slice(eq + 1) });
    } else if (arg === "--allowlist" && argv[i + 1]) {
      if (allowlist !== null) throw new Error("--allowlist may only be specified once");
      allowlist = argv[++i];
    } else {
      throw new Error(`unknown or incomplete argument '${arg}'`);
    }
  }
  if (reports.length === 0) {
    throw new Error("usage: cargo-audit-report.mjs --report <label>=<json-path> [--allowlist <json-path>]");
  }
  return { reports, allowlist };
}

function readBoundedFile(file, maxBytes, kind) {
  if (!fs.existsSync(file)) {
    throw new Error(`${kind} '${file}' not found`);
  }
  const stat = fs.statSync(file);
  if (stat.size > maxBytes) {
    throw new Error(`${kind} '${file}' exceeds ${maxBytes} bytes`);
  }
  return fs.readFileSync(file, "utf8");
}

function runCli(argv) {
  const { reports, allowlist } = parseArgs(argv);
  const parsed = reports.map(({ label, file }) =>
    parseCargoAuditJson(readBoundedFile(file, MAX_REPORT_BYTES, "cargo audit report"), label),
  );
  const entries = allowlist === null
    ? []
    : parseCargoAuditAllowlist(readBoundedFile(allowlist, MAX_ALLOWLIST_BYTES, "cargo audit allowlist"));
  const summary = applyCargoAuditAllowlist(aggregateCargoAuditReports(parsed), entries);

  for (const v of summary.allowed) {
    console.warn(
      `::warning::[${escapeWorkflowCommand(v.label)}] ${escapeWorkflowCommand(v.id)} in ${escapeWorkflowCommand(v.pkg)} ${escapeWorkflowCommand(v.version)} is allowlisted until ${escapeWorkflowCommand(v.expires)} — ${escapeWorkflowCommand(v.reason)}`,
    );
  }
  for (const v of summary.vulnerabilities) {
    console.warn(
      `::error::[${escapeWorkflowCommand(v.label)}] ${escapeWorkflowCommand(v.id)} in ${escapeWorkflowCommand(v.pkg)} ${escapeWorkflowCommand(v.version)} (patched: ${escapeWorkflowCommand(v.patched)}) — ${escapeWorkflowCommand(v.title)}`,
    );
  }
  const summaryPath = process.env.GITHUB_STEP_SUMMARY || "";
  if (summaryPath) {
    fs.appendFileSync(summaryPath, `${formatCargoAuditMarkdown(summary)}\n`);
  }
  console.log(
    `Cargo audit processed ${parsed.length} lockfile(s): ${summary.vulnerabilityCount} vulnerabilities, ${summary.allowlistedCount} allowlisted, ${summary.warningCount} warnings.`,
  );
  if (summary.vulnerabilityCount > 0) {
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    runCli(process.argv.slice(2));
  } catch (err) {
    console.error(`::error::${escapeWorkflowCommand(err?.message ?? err)}`);
    process.exit(1);
  }
}
