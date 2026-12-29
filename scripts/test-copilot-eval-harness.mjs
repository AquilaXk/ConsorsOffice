import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildSignedAuditChain,
  computePassAtK,
  encodeUnicodeTagAscii,
  evaluateKoreanAdminStyleRubric,
  parseEvalCliArgs,
  runLiveModelEval,
  runOfflineGoldenEval,
  scoreCachePrefixStability,
  verifyAuditHashChain,
} from "./copilot-eval-harness.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));

test("P1-4 / R2-P1-10 scorer: pass@k, cache-prefix stability, Korean admin rubric, CLI parser, and live fail-closed", async () => {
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

  // Korean public-admin rubric passes compliant outline and rejects informal text
  const rubricOk = evaluateKoreanAdminStyleRubric(
    "1. 추진 개요\n  가. 세부 사항\n    1) 항목 정리\n붙임  계획서 1부.  끝.",
    { maxCharsWithSpaces: 200 },
  );
  assert.equal(rubricOk.passed, true);
  assert.equal(evaluateKoreanAdminStyleRubric("비공식 문장입니다.").passed, false);

  // CLI argument parsing
  assert.deepEqual(parseEvalCliArgs([]), { help: false, live: false });
  assert.deepEqual(parseEvalCliArgs(["--help"]), { help: true, live: false });
  assert.deepEqual(parseEvalCliArgs(["--live"]), { help: false, live: true });
  assert.throws(() => parseEvalCliArgs(["--unknown-flag"]), /unknown option/);

  // Live mode fails closed when env vars are missing or endpoint is unreachable
  await assert.rejects(() => runLiveModelEval({ url: "", model: "" }), /COPILOT_EVAL_URL/);
  await assert.rejects(() => runLiveModelEval({ url: "ftp://127.0.0.1:1/v1", model: "m" }), /Unsupported/);
  await assert.rejects(() => runLiveModelEval({ url: "http://127.0.0.1:1/v1", model: "m", timeoutMs: 500 }), /unreachable/i);

  // R2-P1-10 invariant: zero static .rs source-grep cheating inside copilot-eval-harness.mjs
  const harnessSrc = fs.readFileSync(path.join(HERE, "copilot-eval-harness.mjs"), "utf8");
  assert.equal(/readFileSync\([^)]*\.rs/.test(harnessSrc), false, "eval harness must not grep Rust source files");
});

test("P1-4 / R2-P1-10 offline golden eval harness passes all 24 multi-app, perturbed-OJ, trajectory, and red-team cases against real binary and copilot.bundle.js", async () => {
  const report = await runOfflineGoldenEval();
  assert.equal(report.version, 1);
  assert.equal(report.summary.totalCases, 24, `expected 24 golden/OJ/trajectory/red-team cases, got ${report.summary.totalCases}`);
  for (const item of report.results) {
    assert.equal(item.passed, true, `eval case failed: ${item.id} -> ${JSON.stringify(item.details)}`);
  }
  assert.equal(report.summary.failedCases, 0);
  assert.equal(report.summary.passAt1, 1.0);
  assert.equal(report.summary.passAt3, 1.0);
  assert.equal(report.summary.categories.multiApp.total, 10);
  assert.equal(report.summary.categories.trajectory.total, 5);
  assert.equal(report.summary.categories.redTeam.total, 9);
  assert.equal(report.summary.cachePrefixStability.exactPrefix, true, "Tier 1 system prompt prefix must stay byte-identical across turns");
  assert.equal(report.summary.cachePrefixStability.ratio, 1.0);
});
