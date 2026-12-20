import assert from "node:assert/strict";
import test from "node:test";
import {
  NIGHTLY_ISSUE_TITLE,
  buildAlertReport,
  deliverAlerts,
  extractFailedJobs,
  validateWebhookUrl,
} from "./ci-full-alert.mjs";

test("extractFailedJobs returns sorted failed and cancelled jobs only", () => {
  const failed = extractFailedJobs({
    "verify-windows": { result: "failure" },
    checks: { result: "success" },
    "webkit-dom": { result: "cancelled" },
    sonar: { result: "skipped" },
    "checks-rust": { result: "failure" },
  });
  assert.deepEqual(failed, [
    { job: "checks-rust", result: "failure" },
    { job: "verify-windows", result: "failure" },
    { job: "webkit-dom", result: "cancelled" },
  ]);
  assert.throws(() => extractFailedJobs(null), /JSON object/);
  assert.throws(() => extractFailedJobs([]), /JSON object/);
});

test("validateWebhookUrl accepts HTTPS URLs and fails closed on insecure, private/local, credentialed, or malformed input", () => {
  assert.equal(validateWebhookUrl(""), null);
  assert.equal(validateWebhookUrl(undefined), null);
  assert.equal(validateWebhookUrl("https://hooks.example.test/notify"), "https://hooks.example.test/notify");
  for (const bad of [
    "http://hooks.example.test/notify",
    "file:///etc/passwd",
    "not a url",
    "https://bad host/x",
    "https://user:pass@hooks.example.test/notify",
    "https://localhost/notify",
    "https://localhost./notify",
    "https://sub.localhost./notify",
    "https://localhost.localdomain/notify",
    "https://ip6-localhost/notify",
    "https://0.1.2.3/notify",
    "https://100.64.0.1/notify",
    "https://127.0.0.1/notify",
    "https://169.254.169.254/latest/meta-data",
    "https://[::1]/notify",
    "https://10.0.0.1/notify",
  ]) {
    assert.throws(() => validateWebhookUrl(bad), /CI_ALERT_WEBHOOK_URL/, `expected rejection for ${bad}`);
  }
});

test("deliverAlerts writes summary, posts HTTPS webhook, and creates or updates nightly issue on schedule", async () => {
  const summaries = [];
  const logs = [];
  const posted = [];
  const ghCalls = [];

  const env = {
    NEEDS_JSON: JSON.stringify({
      checks: { result: "success" },
      "webkit-dom": { result: "failure" },
      "verify-windows": { result: "cancelled" },
    }),
    GITHUB_WORKFLOW: "CI Full",
    GITHUB_EVENT_NAME: "schedule",
    GITHUB_REPOSITORY: "owner/repo",
    GITHUB_SHA: "0123456789abcdef0123456789abcdef01234567",
    GITHUB_RUN_ID: "4242",
    GITHUB_SERVER_URL: "https://github.com",
    GITHUB_STEP_SUMMARY: "/tmp/summary.md",
    CI_ALERT_WEBHOOK_URL: "https://hooks.example.test/ci",
    GH_TOKEN: "fake-token",
  };

  const ghEnvs = [];
  // Case 1: no existing nightly issue -> creates a new one, quotes search query, and strips webhook URL from gh env.
  const res1 = await deliverAlerts({
    env,
    fetchImpl: async (url, init) => {
      posted.push({ url, redirect: init.redirect, body: JSON.parse(init.body) });
      return { ok: true, status: 200 };
    },
    execFile: (cmd, args, opts) => {
      ghCalls.push([cmd, ...args]);
      ghEnvs.push(opts?.env ?? {});
      if (args[1] === "list") return "[]";
      return "https://github.com/owner/repo/issues/99\n";
    },
    appendFile: (_path, text) => summaries.push(text),
    log: (line) => logs.push(line),
    warn: () => {
      throw new Error("unexpected warning");
    },
  });

  assert.equal(res1.webhookSent, true);
  assert.equal(res1.issueAction, "created");
  assert.equal(posted.length, 1);
  assert.equal(posted[0].redirect, "error", "webhook POST must reject redirects fail-closed");
  assert.equal(posted[0].body.failedJobs.length, 2);
  assert.match(summaries[0], /webkit-dom/);
  assert.match(logs[0], /^::error::/);
  assert.ok(ghCalls[0].includes(`"${NIGHTLY_ISSUE_TITLE}" in:title`), "gh issue list must quote the title phrase");
  assert.equal(ghCalls[1][2], "create");
  assert.ok(ghCalls[1].includes(NIGHTLY_ISSUE_TITLE));
  assert.equal(ghEnvs[0].CI_ALERT_WEBHOOK_URL, undefined, "webhook secret must not be forwarded to gh env");

  // Case 2: existing open nightly issue -> comments instead of creating a duplicate.
  const ghCalls2 = [];
  const res2 = await deliverAlerts({
    env,
    fetchImpl: async () => ({ ok: true, status: 200 }),
    execFile: (cmd, args) => {
      ghCalls2.push([cmd, ...args]);
      if (args[1] === "list") return JSON.stringify([{ number: 77, title: NIGHTLY_ISSUE_TITLE }]);
      return "";
    },
    appendFile: () => {},
    log: () => {},
    warn: () => {},
  });
  assert.equal(res2.issueAction, "commented:#77");
  assert.equal(ghCalls2[1][2], "comment");
  assert.equal(ghCalls2[1][3], "77");

  // Case 3: non-schedule caller events (release tag push / manual workflow_dispatch) do NOT open a nightly issue.
  for (const callerEvent of ["push", "workflow_dispatch", "workflow_call"]) {
    const ghCalls3 = [];
    const res3 = await deliverAlerts({
      env: { ...env, GITHUB_EVENT_NAME: callerEvent, CI_ALERT_WEBHOOK_URL: "" },
      execFile: (cmd, args) => {
        ghCalls3.push([cmd, ...args]);
        return "[]";
      },
      appendFile: () => {},
      log: () => {},
      warn: () => {},
    });
    assert.equal(res3.issueAction, "none", `${callerEvent} must not open a nightly issue`);
    assert.equal(ghCalls3.length, 0);
  }

  // Case 4: malformed CI_ALERT_WEBHOOK_URL warns without echoing the secret and STILL opens the nightly issue.
  const warnings4 = [];
  const res4 = await deliverAlerts({
    env: { ...env, CI_ALERT_WEBHOOK_URL: "http://secret-token-value.invalid/hook" },
    fetchImpl: async () => {
      throw new Error("fetch must not be called for invalid webhook URL");
    },
    execFile: (_cmd, args) => (args[1] === "list" ? "[]" : "https://github.com/owner/repo/issues/100\n"),
    appendFile: () => {},
    log: () => {},
    warn: (msg) => warnings4.push(msg),
  });
  assert.equal(res4.webhookSent, false);
  assert.equal(res4.issueAction, "created");
  assert.equal(warnings4.length, 1);
  assert.equal(warnings4[0].includes("secret-token-value"), false, "warning must never echo the invalid webhook URL");
});

test("buildAlertReport formats run URL and failed jobs cleanly", () => {
  const report = buildAlertReport({
    workflow: "CI Full",
    eventName: "schedule",
    repository: "owner/repo",
    sha: "abcdef1234567890",
    runId: "123",
    failedJobs: [{ job: "verify", result: "failure" }],
  });
  assert.match(report.markdown, /https:\/\/github\.com\/owner\/repo\/actions\/runs\/123/);
  assert.match(report.summaryHeading, /verify=failure/);
});
