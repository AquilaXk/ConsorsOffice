import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  GUARD_TESTS,
  MAX_PUSH_SHARDS,
  buildPushPlan,
  classifyChangedPaths,
  computeShardCount,
  resolveChangedPaths,
  selectNodeTests,
} from "./ci-select-scope.mjs";
import { listTestFiles, loadWeights } from "./shard-node-tests.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(REPO, "scripts/ci-select-scope.mjs");

test("classifyChangedPaths fails open on empty, null, or unknown paths", () => {
  for (const input of [null, undefined, [], [""]]) {
    const res = classifyChangedPaths(input);
    assert.equal(res.failOpen, true);
    assert.equal(res.domains.has("all"), true);
    assert.equal(res.rustChanged, true);
    assert.equal(res.webkitChanged, true);
    assert.equal(res.hwpChanged, true);
  }

  const unknown = classifyChangedPaths(["fixtures/sheet-coercion-parity.json"]);
  assert.equal(unknown.domains.has("all"), true);
  assert.equal(unknown.rustChanged, true);
  assert.equal(unknown.webkitChanged, true);
});

test("docs-only changes skip rust and webkit and run only lightweight guards", () => {
  const allTests = listTestFiles();
  const weights = loadWeights();
  const plan = buildPushPlan({
    changedPaths: ["docs/policy-decisions.md", "README.md", "docs/DEVELOPMENT.md"],
    allTestNames: allTests,
    weights,
  });
  assert.equal(plan.docsOnly, true);
  assert.equal(plan.rustChanged, false);
  assert.equal(plan.webkitChanged, false);
  assert.equal(plan.hwpChanged, false);
  assert.equal(plan.shardTotal, 1);
  assert.deepEqual(plan.shardMatrix, [1]);
  assert.ok(plan.selectedTests.includes("test-design-guard.mjs"));
  assert.ok(plan.selectedTests.includes("test-workflow-refs.mjs"));
  assert.ok(plan.nodeTestCount < allTests.length / 5, "docs-only should run far fewer suites than full Node");
});

test("single-module WebUI changes narrow node-tests and enable webkit representative shard without rust clippy", () => {
  const allTests = listTestFiles();
  const weights = loadWeights();

  const slidePlan = buildPushPlan({
    changedPaths: ["crates/consorsoffice-app/ui/slide-canvas.js"],
    allTestNames: allTests,
    weights,
  });
  assert.equal(slidePlan.rustChanged, false);
  assert.equal(slidePlan.webkitChanged, true);
  assert.equal(slidePlan.hwpChanged, false);
  assert.ok(slidePlan.selectedTests.includes("test-webui-slide-canvas-pd257.mjs"));
  assert.ok(slidePlan.selectedTests.includes("test-webui-rendering-fidelity-pd528.mjs"));
  assert.ok(slidePlan.selectedTests.includes("test-webui-storage-migration-pd533.mjs"));
  assert.ok(slidePlan.selectedTests.includes("test-design-guard.mjs"));
  assert.equal(slidePlan.selectedTests.includes("test-webui-sheet-filter.mjs"), false);
  assert.ok(slidePlan.shardTotal >= 1 && slidePlan.shardTotal <= MAX_PUSH_SHARDS);

  const docPlan = buildPushPlan({
    changedPaths: ["crates/consorsoffice-app/ui/doc-font-dialog.js"],
    allTestNames: allTests,
    weights,
  });
  assert.equal(docPlan.rustChanged, false);
  assert.equal(docPlan.webkitChanged, true);
  assert.ok(docPlan.selectedTests.includes("test-webui-doc-font-dialog.mjs"));
  assert.ok(docPlan.selectedTests.includes("test-webui-pages-ms-svg-pd533.mjs"));
  assert.ok(docPlan.selectedTests.includes("test-webui-rendering-fidelity-pd528.mjs"));
  assert.ok(docPlan.selectedTests.includes("test-webui-storage-migration-pd533.mjs"));
  assert.ok(docPlan.selectedTests.includes("test-webui-security-ipc.mjs"), "single-domain UI change still runs UI-wide security guard");
  assert.equal(docPlan.selectedTests.includes("test-webui-slide-show.mjs"), false);

  const pdfPlan = buildPushPlan({
    changedPaths: ["crates/consorsoffice-app/ui/pdf-edit.js"],
    allTestNames: allTests,
    weights,
  });
  assert.ok(pdfPlan.selectedTests.includes("test-webui-pdf-edit.mjs"));
  assert.ok(pdfPlan.selectedTests.includes("test-webui-ga-p0-pd494.mjs"), "PDF UI change runs PDF GA P0 test");
  assert.ok(pdfPlan.selectedTests.includes("test-webui-security-ipc.mjs"));

  const sheetPlan = buildPushPlan({
    changedPaths: ["crates/consorsoffice-app/ui/sheet-filter.js"],
    allTestNames: allTests,
    weights,
  });
  assert.equal(sheetPlan.rustChanged, false);
  assert.equal(sheetPlan.webkitChanged, true);
  assert.ok(sheetPlan.selectedTests.includes("test-webui-sheet-filter.mjs"));
  assert.ok(sheetPlan.selectedTests.includes("test-webui-rendering-fidelity-pd528.mjs"));
  assert.equal(sheetPlan.selectedTests.includes("test-webui-slide-show.mjs"), false);
});

test("HWP changes trigger hwp_changed, webkit_changed, and HWP node tests", () => {
  const allTests = listTestFiles();
  const weights = loadWeights();
  const plan = buildPushPlan({
    changedPaths: ["apps/hwp-studio/src/main.ts"],
    allTestNames: allTests,
    weights,
  });
  assert.equal(plan.hwpChanged, true);
  assert.equal(plan.webkitChanged, true);
  assert.equal(plan.rustChanged, false);
  assert.ok(plan.selectedTests.includes("test-hwp-studio.mjs"));
  assert.ok(plan.selectedTests.includes("test-webui-hwp-host.mjs"));
  assert.equal(plan.selectedTests.includes("test-webui-sheet-filter.mjs"), false);

  for (const hwpTrigger of [
    "crates/consorsoffice-app/ui/copilot-perform-hwp.js",
    "scripts/webkit-dom/run.mjs",
    "scripts/webkit-dom/support.mjs",
    "crates/consorsoffice-app/src/http_server.rs",
    "patches/rhwp/block-sort-permute.patch",
    "vendor/svg2pdf/src/lib.rs",
    "vendor/rhwp-core/rhwp_bg.wasm",
    "Cargo.toml",
    "Cargo.lock",
    "crates/consorsoffice-app/Cargo.toml",
    "crates/consorsoffice-formats/src/hwp5_codec.rs",
    "crates/consorsoffice-formats/src/hwpx_codec.rs",
    "crates/consorsoffice-formats/src/odf_hwpx_codecs.rs",
    "crates/consorsoffice-formats/src/rich_read_hwpx.rs",
    "crates/consorsoffice-formats/src/rich_read_hwpx/frame.rs",
    "crates/consorsoffice-formats/src/rich_char_fx_hwpx.rs",
    "crates/consorsoffice-formats/src/converter.rs",
    "crates/consorsoffice-layout/src/domain.rs",
  ]) {
    const triggerPlan = buildPushPlan({
      changedPaths: [hwpTrigger],
      allTestNames: allTests,
      weights,
    });
    assert.equal(triggerPlan.hwpChanged, true, `${hwpTrigger} must enable webkit-dom-hwp`);
    assert.equal(triggerPlan.webkitChanged, true, `${hwpTrigger} must enable webkit-dom`);
  }

  const clippyOnly = buildPushPlan({
    changedPaths: ["clippy.toml"],
    allTestNames: allTests,
    weights,
  });
  assert.equal(clippyOnly.rustChanged, true);
  assert.equal(clippyOnly.hwpChanged, false);
});

test("shared WebUI core files fail open to all Node tests and webkit", () => {
  const allTests = listTestFiles();
  const weights = loadWeights();
  for (const shared of [
    "crates/consorsoffice-app/ui/app.js",
    "crates/consorsoffice-app/ui/tokens.css",
    "crates/consorsoffice-app/ui/index.html",
    "crates/consorsoffice-app/ui/storage-migration.js",
    "scripts/webui-dom-harness.mjs",
  ]) {
    const plan = buildPushPlan({
      changedPaths: [shared],
      allTestNames: allTests,
      weights,
    });
    assert.equal(plan.nodeTestCount, allTests.length, `${shared} must select all Node tests`);
    assert.equal(plan.shardTotal, MAX_PUSH_SHARDS);
  }
});

test("Rust engine changes enable rust_changed and impacted scopes", () => {
  const allTests = listTestFiles();
  const weights = loadWeights();

  const sheetRust = buildPushPlan({
    changedPaths: ["crates/consorsoffice-sheet/src/functions.rs"],
    allTestNames: allTests,
    weights,
  });
  assert.equal(sheetRust.rustChanged, true);
  assert.equal(sheetRust.webkitChanged, true);
  assert.ok(sheetRust.selectedTests.includes("test-webui-sheet-filter.mjs"));

  const appRust = buildPushPlan({
    changedPaths: ["crates/consorsoffice-app/src/lib.rs"],
    allTestNames: allTests,
    weights,
  });
  assert.equal(appRust.rustChanged, true);
  assert.equal(appRust.webkitChanged, true);
  assert.equal(appRust.nodeTestCount, allTests.length);
});

test("workflow changes always run workflow contract tests and exercise CI gates", () => {
  const allTests = listTestFiles();
  const weights = loadWeights();
  const plan = buildPushPlan({
    changedPaths: [".github/workflows/ci.yml"],
    allTestNames: allTests,
    weights,
  });
  assert.equal(plan.rustChanged, true);
  assert.equal(plan.webkitChanged, true);
  assert.equal(plan.hwpChanged, true, "ci.yml edits must also exercise webkit-dom-hwp");
  assert.ok(plan.selectedTests.includes("test-workflow-refs.mjs"));
  assert.ok(plan.selectedTests.includes("test-windows-ci.mjs"));
  assert.ok(plan.selectedTests.includes("test-audit-windows-pe-imports.mjs"));
  assert.ok(plan.selectedTests.includes("test-webui-security-ipc.mjs"));
  assert.ok(plan.selectedTests.includes("test-webui-review-regressions.mjs"));

  const peAuditPlan = buildPushPlan({
    changedPaths: ["scripts/audit-windows-pe-imports.mjs"],
    allTestNames: allTests,
    weights,
  });
  assert.ok(peAuditPlan.selectedTests.includes("test-audit-windows-pe-imports.mjs"));

  const nodeActionPlan = buildPushPlan({
    changedPaths: [".github/actions/setup-node-ci/action.yml"],
    allTestNames: allTests,
    weights,
  });
  assert.equal(nodeActionPlan.rustChanged, true);
  assert.equal(nodeActionPlan.webkitChanged, true);
  assert.equal(nodeActionPlan.hwpChanged, true);

  const licenseScriptPlan = buildPushPlan({
    changedPaths: ["scripts/verify-licenses.mjs"],
    allTestNames: allTests,
    weights,
  });
  assert.equal(licenseScriptPlan.rustChanged, true, "verify-licenses.mjs executes inside rust-clippy");

  for (const [changed, expectedGuard] of [
    ["THIRD_PARTY_NOTICES.md", "test-about-notice.mjs"],
    ["scripts/prohibited-terms.mjs", "test-about-notice.mjs"],
    [".github/ISSUE_TEMPLATE/bug_report.yml", "test-intake-rules.mjs"],
    ["crates/consorsoffice-app/ui/hwp-session.js", "test-file-size-limits.mjs"],
    ["crates/consorsoffice-desktop/src/windows.rs", "test-file-size-limits.mjs"],
  ]) {
    const guardPlan = buildPushPlan({
      changedPaths: [changed],
      allTestNames: allTests,
      weights,
    });
    assert.ok(guardPlan.selectedTests.includes(expectedGuard), `${changed} must run ${expectedGuard}`);
  }
});

test("resolveChangedPaths fails open on workflow_dispatch, zero SHA, invalid SHA, or git error", () => {
  const sha = "a".repeat(40);
  const sha2 = "b".repeat(40);
  const zero = "0".repeat(40);
  const neverRun = () => {
    throw new Error("should not run git");
  };

  assert.equal(resolveChangedPaths({ eventName: "workflow_dispatch", baseSha: sha, headSha: sha2, runGit: neverRun }), null);
  assert.equal(resolveChangedPaths({ eventName: "push", baseSha: zero, headSha: sha2, runGit: neverRun }), null);
  assert.equal(resolveChangedPaths({ eventName: "push", baseSha: "not-a-sha", headSha: sha2, runGit: neverRun }), null);
  assert.equal(
    resolveChangedPaths({
      eventName: "push",
      baseSha: sha,
      headSha: sha2,
      runGit: () => {
        throw new Error("missing object");
      },
    }),
    null,
  );
  const capturedGitArgs = [];
  assert.deepEqual(
    resolveChangedPaths({
      eventName: "push",
      baseSha: sha,
      headSha: sha2,
      runGit: (_cmd, args) => {
        capturedGitArgs.push(args);
        return args.includes("diff") ? "docs/policy-decisions.md\0docs/한글 가이드.md\0" : "";
      },
    }),
    ["docs/policy-decisions.md", "docs/한글 가이드.md"],
  );
  const diffArgs = capturedGitArgs.find((args) => args.includes("diff"));
  assert.ok(diffArgs.includes("core.quotepath=false"), "git diff must disable octal path quoting");
  assert.ok(diffArgs.includes("--no-renames"), "git diff must disable rename collapsing so deleted source paths are classified");
  assert.ok(diffArgs.includes("-z"), "git diff must use NUL-delimited output");
  const koDocs = classifyChangedPaths(["docs/한글 가이드.md"]);
  assert.equal(koDocs.docsOnly, true);

  // Real git repo rename check: renaming a source file into docs/ must still classify the old source path.
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "ci-scope-rename-"));
  try {
    const runInRepo = (cmd, args, opts) => execFileSync(cmd, args, { ...opts, cwd: repoDir });
    const git = (args) => execFileSync("git", args, { cwd: repoDir, encoding: "utf8" }).trim();
    git(["init", "-q"]);
    git(["config", "user.email", "ci-test@example.invalid"]);
    git(["config", "user.name", "CI Test"]);
    fs.mkdirSync(path.join(repoDir, "crates/consorsoffice-app/ui"), { recursive: true });
    fs.writeFileSync(path.join(repoDir, "crates/consorsoffice-app/ui/hwp-host.js"), "export const host = 1;\n");
    git(["add", "crates/consorsoffice-app/ui/hwp-host.js"]);
    git(["commit", "-q", "-m", "initial"]);
    const base = git(["rev-parse", "HEAD"]);
    fs.mkdirSync(path.join(repoDir, "docs"), { recursive: true });
    git(["mv", "crates/consorsoffice-app/ui/hwp-host.js", "docs/old-hwp-host.md"]);
    git(["commit", "-q", "-m", "rename to docs"]);
    const head = git(["rev-parse", "HEAD"]);

    const renamedPaths = resolveChangedPaths({ eventName: "push", baseSha: base, headSha: head, runGit: runInRepo });
    assert.ok(renamedPaths.includes("crates/consorsoffice-app/ui/hwp-host.js"), "rename must preserve deleted source path");
    assert.ok(renamedPaths.includes("docs/old-hwp-host.md"), "rename must include destination path");
    const cls = classifyChangedPaths(renamedPaths);
    assert.equal(cls.docsOnly, false);
    assert.equal(cls.hwpChanged, true);
    assert.equal(cls.webkitChanged, true);
  } finally {
    fs.rmSync(repoDir, { recursive: true, force: true });
  }
});

test("every GUARD_TESTS entry exists in scripts/ and computeShardCount rejects empty selection", () => {
  const allTests = new Set(listTestFiles());
  for (const name of GUARD_TESTS) {
    assert.ok(allTests.has(name), `GUARD_TESTS references missing test file ${name}`);
  }
  assert.throws(() => computeShardCount([], new Map()), /empty test selection/);
  assert.equal(computeShardCount(["test-a.mjs"], new Map([["test-a.mjs", 9999]])), 1);
  assert.deepEqual(selectNodeTests(classifyChangedPaths(["scripts/test-design-guard.mjs"]), [...allTests]).includes("test-design-guard.mjs"), true);
});

test("CLI writes safe GitHub outputs and prints shard files without error", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ci-select-scope-"));
  const outFile = path.join(dir, "github-output.txt");
  try {
    const out = spawnSync(
      process.execPath,
      [SCRIPT, "--github-output", outFile, "--event", "workflow_dispatch"],
      { encoding: "utf8" },
    );
    assert.equal(out.status, 0, out.stderr);
    const content = fs.readFileSync(outFile, "utf8");
    assert.match(content, /^rust_changed=true$/m);
    assert.match(content, /^webkit_changed=true$/m);
    assert.match(content, /^hwp_changed=true$/m);
    assert.match(content, /^node_shards=\[1,2,3,4,5,6\]$/m);
    assert.match(content, /^node_shard_total=6$/m);

    const files = spawnSync(
      process.execPath,
      [SCRIPT, "--files", "--shard", "1/6", "--event", "workflow_dispatch"],
      { encoding: "utf8" },
    );
    assert.equal(files.status, 0, files.stderr);
    const lines = files.stdout.trim().split("\n");
    assert.ok(lines.length > 0);
    for (const line of lines) assert.match(line, /^scripts\/test-.+\.mjs$/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
