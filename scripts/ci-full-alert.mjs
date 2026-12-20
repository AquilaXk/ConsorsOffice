#!/usr/bin/env node
/**
 * Emits failure summaries and alerts when the full CI gate (ci-full.yml) fails (PD-533).
 *
 * Reads job statuses from `NEEDS_JSON` (`toJson(needs)` passed via env to avoid template injection):
 * 1. Writes a structured Markdown report to `GITHUB_STEP_SUMMARY` and `::error::` annotations.
 * 2. When `CI_ALERT_WEBHOOK_URL` is configured (HTTPS only), posts a generic JSON alert payload.
 * 3. On unattended `schedule` runs with `GH_TOKEN`, creates or updates a single deduplicated
 *    `[CI Nightly] Full gate failure` issue so the maintainer receives an immediate notification.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { escapeWorkflowCommand } from "./workflow-command.mjs";

export const NIGHTLY_ISSUE_TITLE = "[CI Nightly] Full gate failure";
const MAX_NEEDS_BYTES = 1 << 20;
const WEBHOOK_TIMEOUT_MS = 15000;

function compareCodeUnits(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** Extracts sorted failed/cancelled jobs from the parsed `needs` context object. */
export function extractFailedJobs(needsObj) {
  if (!needsObj || typeof needsObj !== "object" || Array.isArray(needsObj)) {
    throw new Error("NEEDS_JSON must be a JSON object mapping job ids to status objects");
  }
  const failed = [];
  for (const job of Object.keys(needsObj).sort(compareCodeUnits)) {
    const result = needsObj[job]?.result;
    if (result === "failure" || result === "cancelled") {
      failed.push({ job, result });
    }
  }
  return failed;
}

function isPrivateOrLocalHost(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (
    host === "localhost" ||
    host === "localhost.localdomain" ||
    host === "ip6-localhost" ||
    host.endsWith(".localhost") ||
    host === "::" ||
    host === "::1" ||
    host.startsWith("0.") ||
    host.startsWith("127.") ||
    host.startsWith("169.254.") ||
    host.startsWith("10.") ||
    host.startsWith("192.168.") ||
    /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    /^::ffff:(?:0\.|127\.|169\.254\.|10\.|192\.168\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host) ||
    /^::ffff:[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(host) ||
    /^f[cd][0-9a-f]{2}:/.test(host) ||
    /^fe[89ab][0-9a-f]:/.test(host)
  ) {
    return true;
  }
  return false;
}

/** Validates an optional HTTPS webhook URL without echoing secret credentials in error messages. */
export function validateWebhookUrl(raw) {
  if (raw === undefined || raw === null || raw === "") return null;
  if (typeof raw !== "string" || /\s/.test(raw)) {
    throw new Error("CI_ALERT_WEBHOOK_URL must be a valid HTTPS URL without whitespace");
  }
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("CI_ALERT_WEBHOOK_URL is not a valid URL");
  }
  if (parsed.protocol !== "https:" || !parsed.hostname) {
    throw new Error("CI_ALERT_WEBHOOK_URL must use the https:// scheme with a non-empty host");
  }
  if (parsed.username || parsed.password) {
    throw new Error("CI_ALERT_WEBHOOK_URL must not embed userinfo credentials");
  }
  if (isPrivateOrLocalHost(parsed.hostname)) {
    throw new Error("CI_ALERT_WEBHOOK_URL must not target loopback, link-local, or private network hosts");
  }
  return parsed.toString();
}

/** Builds structured payload, Markdown body and workflow annotations for a full-gate failure. */
export function buildAlertReport({
  workflow = "CI Full",
  eventName = "unknown",
  repository = "",
  sha = "",
  runId = "",
  serverUrl = "https://github.com",
  failedJobs = [],
}) {
  const shortSha = sha ? sha.slice(0, 8) : "unknown";
  const runUrl = repository && runId ? `${serverUrl}/${repository}/actions/runs/${runId}` : "";
  const jobLines = failedJobs.map(({ job, result }) => `- \`${job}\`: **${result}**`);
  const summaryHeading = `${workflow} (${eventName}) failed on ${shortSha}: ${failedJobs.map((j) => `${j.job}=${j.result}`).join(", ")}`;
  const markdown = [
    `### ${workflow} Failure Alert`,
    "",
    `- **Event**: \`${eventName}\``,
    `- **Commit**: \`${sha || "unknown"}\``,
    ...(runUrl ? [`- **Run**: ${runUrl}`] : []),
    "",
    "#### Failed / Cancelled Jobs",
    "",
    ...(jobLines.length > 0 ? jobLines : ["- (no job status entries reported)"]),
    "",
  ].join("\n");

  const payload = {
    event: eventName,
    workflow,
    repository,
    sha,
    runId,
    runUrl,
    failedJobs,
    text: runUrl ? `${summaryHeading} (${runUrl})` : summaryHeading,
  };

  return { summaryHeading, markdown, payload };
}

/** Delivers summary, annotations, optional webhook, and (for scheduled runs) deduplicated GitHub issue alert. */
export async function deliverAlerts({
  env = process.env,
  fetchImpl = globalThis.fetch,
  execFile = execFileSync,
  appendFile = fs.appendFileSync,
  log = console.log,
  warn = console.warn,
} = {}) {
  const rawNeeds = env.NEEDS_JSON ?? "";
  if (Buffer.byteLength(rawNeeds, "utf8") > MAX_NEEDS_BYTES) {
    throw new Error(`NEEDS_JSON exceeds ${MAX_NEEDS_BYTES} bytes`);
  }
  const needsObj = JSON.parse(rawNeeds || "{}");
  const failedJobs = extractFailedJobs(needsObj);
  if (failedJobs.length === 0) {
    log("ci-full-alert: no failed or cancelled jobs reported.");
    return { failedJobs, webhookSent: false, issueAction: "none" };
  }

  const report = buildAlertReport({
    workflow: env.GITHUB_WORKFLOW || "CI Full",
    eventName: env.GITHUB_EVENT_NAME || "unknown",
    repository: env.GITHUB_REPOSITORY || "",
    sha: env.GITHUB_SHA || "",
    runId: env.GITHUB_RUN_ID || "",
    serverUrl: env.GITHUB_SERVER_URL || "https://github.com",
    failedJobs,
  });

  log(`::error::${escapeWorkflowCommand(report.summaryHeading)}`);
  if (env.GITHUB_STEP_SUMMARY) {
    appendFile(env.GITHUB_STEP_SUMMARY, report.markdown);
  }

  let webhookSent = false;
  let webhookUrl = null;
  try {
    webhookUrl = validateWebhookUrl(env.CI_ALERT_WEBHOOK_URL);
  } catch (err) {
    warn(`ci-full-alert: skipping invalid CI_ALERT_WEBHOOK_URL (${err instanceof Error ? err.message : String(err)})`);
  }
  if (webhookUrl && typeof fetchImpl === "function") {
    try {
      const response = await fetchImpl(webhookUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(report.payload),
        redirect: "error",
        signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
      });
      if (!response.ok) {
        warn(`ci-full-alert: webhook returned HTTP ${response.status}`);
      } else {
        webhookSent = true;
      }
    } catch (err) {
      warn(`ci-full-alert: webhook delivery failed (${err instanceof Error ? err.message : String(err)})`);
    }
  }

  let issueAction = "none";
  if (env.GITHUB_EVENT_NAME === "schedule" && env.GH_TOKEN && env.GITHUB_REPOSITORY) {
    const ghEnv = { ...env };
    delete ghEnv.CI_ALERT_WEBHOOK_URL;
    try {
      const listRaw = execFile(
        "gh",
        [
          "issue",
          "list",
          "--repo",
          env.GITHUB_REPOSITORY,
          "--state",
          "open",
          "--search",
          `"${NIGHTLY_ISSUE_TITLE}" in:title`,
          "--json",
          "number,title",
          "--limit",
          "50",
        ],
        { encoding: "utf8", env: ghEnv, stdio: ["ignore", "pipe", "pipe"] },
      );
      const existing = JSON.parse(listRaw || "[]").find((item) => item?.title === NIGHTLY_ISSUE_TITLE);
      if (existing && Number.isInteger(existing.number)) {
        execFile(
          "gh",
          ["issue", "comment", String(existing.number), "--repo", env.GITHUB_REPOSITORY, "--body", report.markdown],
          { encoding: "utf8", env: ghEnv, stdio: ["ignore", "pipe", "pipe"] },
        );
        issueAction = `commented:#${existing.number}`;
      } else {
        execFile(
          "gh",
          ["issue", "create", "--repo", env.GITHUB_REPOSITORY, "--title", NIGHTLY_ISSUE_TITLE, "--body", report.markdown],
          { encoding: "utf8", env: ghEnv, stdio: ["ignore", "pipe", "pipe"] },
        );
        issueAction = "created";
      }
    } catch (err) {
      warn(`ci-full-alert: nightly alert issue update failed (${err instanceof Error ? err.message : String(err)})`);
      issueAction = "failed";
    }
  }

  return { failedJobs, webhookSent, issueAction, report };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  deliverAlerts().catch((err) => {
    process.stderr.write(`ci-full-alert: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  });
}
