import assert from "node:assert/strict";
import test from "node:test";
import {
  buildSignedAuditChain,
  computePassAtK,
  encodeUnicodeTagAscii,
  runOfflineGoldenEval,
  scoreCachePrefixStability,
  verifyAuditHashChain,
} from "./copilot-eval-harness.mjs";

test("P1-4 scorer: pass@k combinatorial formula and cache-prefix stability are exact and deterministic", () => {
  assert.equal(computePassAtK(10, 10, 1), 1.0);
  assert.equal(computePassAtK(10, 10, 3), 1.0);
  assert.equal(computePassAtK(10, 0, 1), 0.0);
  assert.equal(computePassAtK(10, 0, 3), 0.0);
  assert.equal(computePassAtK(10, 5, 1), 0.5);
  // 1 - C(5,3)/C(10,3) = 1 - 10/120 = 11/12 = 0.916667
  assert.equal(computePassAtK(10, 5, 3), 0.916667);
  assert.throws(() => computePassAtK(0, 0, 1));
  assert.throws(() => computePassAtK(5, 6, 1));

  const identical = scoreCachePrefixStability("Tier1\nTier2", "Tier1\nTier2\nTier3");
  assert.equal(identical.exactPrefix, true);
  assert.equal(identical.ratio, 1.0);

  const diverged = scoreCachePrefixStability("ABCD", "ABXY");
  assert.equal(diverged.exactPrefix, false);
  assert.equal(diverged.sharedBytes, 2);
  assert.equal(diverged.ratio, 0.5);

  // Unicode Tag encoder produces U+E0000..=U+E007F code points
  const encoded = encodeUnicodeTagAscii("TEST");
  assert.ok(encoded.length > 0);
  for (const ch of encoded) {
    const cp = ch.codePointAt(0);
    assert.ok(cp >= 0xE0000 && cp <= 0xE007F);
  }

  // Audit hash chain detects single-byte mutation deterministically
  const lines = buildSignedAuditChain([
    { seq: 1, event: "copilot_run", outcome: "ok" },
    { seq: 2, event: "mcp_tool_call", outcome: "ok" },
  ]);
  assert.equal(verifyAuditHashChain(lines).ok, true);
  const broken = [lines[0], lines[1].replace('"ok"', '"no"')];
  const brokenRes = verifyAuditHashChain(broken);
  assert.equal(brokenRes.ok, false);
  assert.equal(brokenRes.brokenAtLine, 2);
});

test("P1-4 offline golden eval harness passes multi-app, trajectory replay, and red-team suites against real binary and copilot.bundle.js", async () => {
  const report = await runOfflineGoldenEval();
  assert.equal(report.version, 1);
  assert.equal(report.summary.totalCases, 16, `expected 16 golden/trajectory/red-team cases, got ${report.summary.totalCases}`);
  for (const item of report.results) {
    assert.equal(item.passed, true, `eval case failed: ${item.id} -> ${JSON.stringify(item.details)}`);
  }
  assert.equal(report.summary.failedCases, 0);
  assert.equal(report.summary.passAt1, 1.0);
  assert.equal(report.summary.passAt3, 1.0);
  assert.equal(report.summary.categories.multiApp.total, 6);
  assert.equal(report.summary.categories.trajectory.total, 4);
  assert.equal(report.summary.categories.redTeam.total, 6);
  assert.equal(report.summary.cachePrefixStability.exactPrefix, true, "Tier 1 system prompt prefix must stay byte-identical across turns");
  assert.equal(report.summary.cachePrefixStability.ratio, 1.0);
});
