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

test("validateWebhookUrl accepts HTTPS URLs and fails closed on insecure or malformed input", () => {
  assert.equal(validateWebhookUrl(""), null);
  assert.equal(validateWebhookUrl(undefined), null);
  assert.equal(validateWebhookUrl("https://hooks.example.test/notify"), "https://hooks.example.test/notify");
  for (const bad of ["http://hooks.example.test/notify", "file:///etc/passwd", "not a url", "https://bad host/x"]) {
    assert.throws(() => validateWebhookUrl(bad), /CI_ALERT_WEBHOOK_URL/);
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

  // Case 1: no existing nightly issue -> creates a new one.
  const res1 = await deliverAlerts({
    env,
    fetchImpl: async (url, init) => {
      posted.push({ url, body: JSON.parse(init.body) });
      return { ok: true, status: 200 };
    },
    execFile: (cmd, args) => {
      ghCalls.push([cmd, ...args]);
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
  assert.equal(posted[0].body.failedJobs.length, 2);
  assert.match(summaries[0], /webkit-dom/);
  assert.match(logs[0], /^::error::/);
  assert.equal(ghCalls[1][2], "create");
  assert.ok(ghCalls[1].includes(NIGHTLY_ISSUE_TITLE));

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

  // Case 3: workflow_call does NOT open a nightly issue.
  const ghCalls3 = [];
  const res3 = await deliverAlerts({
    env: { ...env, GITHUB_EVENT_NAME: "workflow_call", CI_ALERT_WEBHOOK_URL: "" },
    execFile: (cmd, args) => {
      ghCalls3.push([cmd, ...args]);
      return "[]";
    },
    appendFile: () => {},
    log: () => {},
    warn: () => {},
  });
  assert.equal(res3.issueAction, "none");
  assert.equal(ghCalls3.length, 0);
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
