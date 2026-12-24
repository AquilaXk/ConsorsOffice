import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  aggregateCargoAuditReports,
  applyCargoAuditAllowlist,
  formatCargoAuditMarkdown,
  parseCargoAuditAllowlist,
  parseCargoAuditJson,
} from "./cargo-audit-report.mjs";

const SCRIPT_PATH = fileURLToPath(new URL("./cargo-audit-report.mjs", import.meta.url));
const REPO = path.resolve(path.dirname(SCRIPT_PATH), "..");

function reportFixture({ vulnerabilities = [], warnings = {}, ignore = [] } = {}) {
  return JSON.stringify({
    database: { "advisory-count": 42, "last-commit": "abc123", "last-updated": "2026-12-24T00:00:00Z" },
    lockfile: { "dependency-count": 10 },
    settings: { ignore },
    vulnerabilities: {
      found: vulnerabilities.length > 0,
      count: vulnerabilities.length,
      list: vulnerabilities,
    },
    warnings,
  });
}

function vulnerabilityFixture(id = "RUSTSEC-2026-0002", pkg = "bad-crate") {
  return {
    advisory: { id, title: "100% vuln\r\n::notice::forged" },
    versions: { patched: [">=1.0.1"] },
    package: { name: pkg, version: "1.0.0" },
  };
}

function runCli(args) {
  return spawnSync(process.execPath, [SCRIPT_PATH, ...args], {
    encoding: "utf8",
    env: { ...process.env, GITHUB_STEP_SUMMARY: "" },
  });
}

function withTmpDir(fn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cargo-audit-test-"));
  try {
    return fn(tmpDir);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

test("parseCargoAuditJson extracts vulnerabilities and warnings and formats summary table", () => {
  const sample = reportFixture({
    vulnerabilities: [
      {
        advisory: { id: "RUSTSEC-2026-0001", title: "Example | pipe\nnewline issue" },
        versions: { patched: [">=1.2.3"] },
        package: { name: "example-crate", version: "1.0.0" },
      },
    ],
    warnings: {
      unmaintained: [
        {
          kind: "unmaintained",
          advisory: { id: "RUSTSEC-2025-0099", title: "Unmaintained" },
          package: { name: "old-crate", version: "0.4.0" },
        },
      ],
    },
  });

  const parsed = parseCargoAuditJson(sample, "workspace");
  const agg = aggregateCargoAuditReports([parsed]);
  assert.equal(agg.vulnerabilityCount, 1);
  assert.equal(agg.warningCount, 1);
  const md = formatCargoAuditMarkdown(agg);
  assert.match(md, /RUSTSEC-2026-0001/);
  assert.match(md, /`example-crate`/);
  assert.match(md, /`old-crate`/);
  assert.match(md, /Example \\\| pipe newline issue/);
});

test("parseCargoAuditJson rejects empty, malformed, incomplete, ignored or network-failure reports fail-closed", () => {
  assert.throws(() => parseCargoAuditJson("", "empty"), /empty/);
  assert.throws(() => parseCargoAuditJson("{broken", "bad"), /invalid JSON/);
  assert.throws(() => parseCargoAuditJson("[]", "arr"), /JSON object/);
  assert.throws(() => parseCargoAuditJson('{"error":"db fetch failed"}', "err"), /missing vulnerabilities\.list/);
  assert.throws(
    () => parseCargoAuditJson(JSON.stringify({ vulnerabilities: { list: [] }, database: {}, lockfile: {} }), "partial"),
    /inconsistent vulnerabilities summary|vulnerabilities\.list|loaded advisory database/,
  );
  assert.throws(
    () =>
      parseCargoAuditJson(
        reportFixture({ vulnerabilities: [vulnerabilityFixture()] }).replace(
          '"found":true,"count":1',
          '"found":true,"count":2',
        ),
        "mismatch",
      ),
    /inconsistent vulnerabilities summary/,
  );
  assert.throws(
    () =>
      parseCargoAuditJson(
        reportFixture({ ignore: ["RUSTSEC-2026-0002"] }),
        "ignored",
      ),
    /settings\.ignore/,
  );
  const noDatabase = JSON.parse(reportFixture());
  noDatabase.database = { "advisory-count": 0 };
  assert.throws(() => parseCargoAuditJson(JSON.stringify(noDatabase), "nodb"), /loaded advisory database/);
  const noLockfile = JSON.parse(reportFixture());
  delete noLockfile.lockfile;
  assert.throws(() => parseCargoAuditJson(JSON.stringify(noLockfile), "nolock"), /lockfile metadata/);
});

test("parseCargoAuditAllowlist requires scoped entries, future expiry and non-empty rationale", () => {
  const today = "2026-12-24";
  const entries = parseCargoAuditAllowlist(
    JSON.stringify({
      entries: [
        {
          advisory: "RUSTSEC-2026-0001",
          package: "example-crate",
          expires: "2026-12-24",
          reason: "transitive crate upgrade tracked upstream",
        },
      ],
    }),
    { today },
  );
  assert.deepEqual(entries, [
    {
      advisory: "RUSTSEC-2026-0001",
      package: "example-crate",
      expires: "2026-12-24",
      reason: "transitive crate upgrade tracked upstream",
    },
  ]);

  const base = { advisory: "RUSTSEC-2026-0001", package: "example-crate", expires: "2027-01-31", reason: "reviewed" };
  const parse = (entry, overrides = {}) =>
    parseCargoAuditAllowlist(JSON.stringify({ entries: [entry] }), { today, ...overrides });
  assert.throws(() => parse({ ...base, expires: "2026-12-23" }), /expired/);
  assert.throws(() => parse({ ...base, expires: "2026-02-30" }), /invalid expiry date/);
  assert.throws(() => parse({ ...base, expires: "" }), /invalid expiry date/);
  assert.throws(() => parse({ ...base, reason: "" }), /missing rationale/);
  assert.throws(() => parse({ ...base, reason: "   " }), /missing rationale/);
  assert.throws(() => parse({ ...base, reason: undefined }), /missing rationale/);
  assert.throws(() => parse({ ...base, advisory: "ADV-1" }), /invalid advisory id/);
  assert.throws(() => parse({ ...base, package: "" }), /missing package/);
  assert.throws(() => parseCargoAuditAllowlist(JSON.stringify({ entries: [base, base] }), { today }), /duplicates package/);
  assert.throws(() => parseCargoAuditAllowlist("", { today }), /empty/);
  assert.throws(() => parseCargoAuditAllowlist("{}", { today }), /entries array/);
});

test("applyCargoAuditAllowlist suppresses only exact advisory and package matches", () => {
  const parsed = parseCargoAuditJson(
    reportFixture({
      vulnerabilities: [vulnerabilityFixture("RUSTSEC-2026-0002", "bad-crate")],
    }),
    "workspace",
  );
  const summary = aggregateCargoAuditReports([parsed]);
  const unchanged = applyCargoAuditAllowlist(summary, [
    { advisory: "RUSTSEC-2026-0002", package: "other-crate", expires: "2027-01-31", reason: "reviewed" },
  ]);
  assert.equal(unchanged.vulnerabilityCount, 1);
  assert.equal(unchanged.allowlistedCount, 0);

  const allowed = applyCargoAuditAllowlist(summary, [
    { advisory: "RUSTSEC-2026-0002", package: "bad-crate", expires: "2027-01-31", reason: "reviewed" },
  ]);
  assert.equal(allowed.vulnerabilityCount, 0);
  assert.equal(allowed.allowlistedCount, 1);
  const md = formatCargoAuditMarkdown(allowed);
  assert.match(md, /\*\*Vulnerabilities\*\*: 0/);
  assert.match(md, /\*\*Allowlisted\*\*: 1/);
  assert.match(md, /reviewed/);
});

test("cargo-audit-report CLI escapes %, CR, and LF and fails hard by default on vulnerabilities", () => {
  const badArgRes = runCli(["--bad%flag\r\n::warning::injected"]);
  assert.equal(badArgRes.status, 1);
  assert.match(
    badArgRes.stderr,
    /^::error::unknown or incomplete argument '--bad%25flag%0D%0A::warning::injected'\r?\n$/,
  );

  withTmpDir((tmpDir) => {
    const reportFile = path.join(tmpDir, "audit.json");
    fs.writeFileSync(reportFile, reportFixture({ vulnerabilities: [vulnerabilityFixture()] }));
    const res = runCli(["--report", `ws%2=${reportFile}`]);
    assert.equal(res.status, 1);
    assert.match(
      res.stderr,
      /^::error::\[ws%252\] RUSTSEC-2026-0002 in bad-crate 1\.0\.0 \(patched: >=1\.0\.1\) — 100%25 vuln%0D%0A::notice::forged\r?\n$/,
    );
  });
});

test("cargo-audit-report CLI accepts only valid, unexpired allowlist entries and fails closed on network errors", () => {
  withTmpDir((tmpDir) => {
    const reportFile = path.join(tmpDir, "audit.json");
    const allowlistFile = path.join(tmpDir, "allowlist.json");
    fs.writeFileSync(reportFile, reportFixture({ vulnerabilities: [vulnerabilityFixture()] }));
    fs.writeFileSync(
      allowlistFile,
      JSON.stringify({
        entries: [
          {
            advisory: "RUSTSEC-2026-0002",
            package: "bad-crate",
            expires: "2999-01-01",
            reason: "upstream patch pending",
          },
        ],
      }),
    );
    const allowedRes = runCli(["--report", `ws=${reportFile}`, "--allowlist", allowlistFile]);
    assert.equal(allowedRes.status, 0);
    assert.match(allowedRes.stdout, /0 vulnerabilities, 1 allowlisted/);
    assert.match(allowedRes.stderr, /^::warning::\[ws\] RUSTSEC-2026-0002 in bad-crate 1\.0\.0 is allowlisted until 2999-01-01 — upstream patch pending$/m);

    const cleanReport = path.join(tmpDir, "clean.json");
    fs.writeFileSync(cleanReport, reportFixture());
    for (const [name, text, expected] of [
      ["expired", JSON.stringify({ entries: [{ ...JSON.parse(fs.readFileSync(allowlistFile, "utf8")).entries[0], expires: "2000-01-01" }] }), /expired/],
      ["no-reason", JSON.stringify({ entries: [{ ...JSON.parse(fs.readFileSync(allowlistFile, "utf8")).entries[0], reason: "" }] }), /missing rationale/],
      ["no-expiry", JSON.stringify({ entries: [{ advisory: "RUSTSEC-2026-0002", package: "bad-crate", reason: "ok" }] }), /invalid expiry date/],
    ]) {
      const pathFor = path.join(tmpDir, `${name}.json`);
      fs.writeFileSync(pathFor, text);
      const res = runCli(["--report", `ws=${cleanReport}`, "--allowlist", pathFor]);
      assert.equal(res.status, 1, `${name} allowlist must fail even without vulnerabilities`);
      assert.match(res.stderr, expected);
    }

    const emptyReport = path.join(tmpDir, "empty.json");
    fs.writeFileSync(emptyReport, "");
    const networkRes = runCli(["--report", `ws=${emptyReport}`]);
    assert.equal(networkRes.status, 1);
    assert.match(networkRes.stderr, /is empty/);
  });
});

test("dependency audit workflow wires the hard gate, allowlist validation and fail-closed report collection", () => {
  const workflow = fs.readFileSync(path.join(REPO, ".github/workflows/dependency-audit.yml"), "utf8");
  const allowlist = JSON.parse(fs.readFileSync(path.join(REPO, ".cargo/audit-allowlist.json"), "utf8"));
  assert.deepEqual(allowlist, { entries: [] });
  assert.match(workflow, /^\s+- \.cargo\/audit-allowlist\.json\s*$/m);
  assert.doesNotMatch(workflow, /strict_cargo|STRICT_CARGO|--strict/);
  assert.doesNotMatch(workflow, /\|\|\s*true/);
  assert.match(workflow, /--allowlist \.cargo\/audit-allowlist\.json/);
  assert.match(workflow, /if \[ "\$code" -ne 0 \] && \[ "\$code" -ne 1 \]; then/);
  assert.match(workflow, /if \[ ! -s "\$output" \]; then/);
  assert.match(workflow, /run_audit apps\/quicklook\/rust\/Cargo\.lock "\$RUNNER_TEMP\/audit-quicklook\.json" --no-fetch/);
});
