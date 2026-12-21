import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  LINE_COUNT_WARNING_THRESHOLD,
  collectLineCountWarnings,
  countSourceLines,
  formatLineCountWarnings,
  isLineAdvisoryScoped,
  reportHygieneOutcome,
} from "./line-count-advisory.mjs";
import { resolveGitExecutable } from "./verify-rhwp-upstream.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HYGIENE_SCRIPT = path.join(REPO, "scripts/check-repo-hygiene.mjs");

function makeTempGitRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eo-line-advisory-"));
  execFileSync(resolveGitExecutable(), ["init", "-q"], { cwd: dir });
  return dir;
}

function writeRel(root, rel, content) {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

test("countSourceLines handles empty, LF, CRLF, and missing trailing newline", () => {
  assert.equal(countSourceLines(""), 0);
  assert.equal(countSourceLines("const a = 1;"), 1);
  assert.equal(countSourceLines("const a = 1;\n"), 1);
  assert.equal(countSourceLines("const a = 1;\r\n"), 1);
  assert.equal(countSourceLines("const a = 1;\r\nconst b = 2;"), 2);
  assert.equal(countSourceLines("// line\n".repeat(1000)), 1000);
  assert.equal(countSourceLines("// line\n".repeat(1001)), 1001);
});

test("isLineAdvisoryScoped covers WebUI JS, crate Rust, and hwp-studio TS only", () => {
  assert.equal(isLineAdvisoryScoped("crates/consorsoffice-app/ui/app.js"), true);
  assert.equal(isLineAdvisoryScoped("crates/consorsoffice-app/ui/vendor/solid-js/solid.js"), false);
  assert.equal(isLineAdvisoryScoped("crates/consorsoffice-app/ui/styles.css"), false);
  assert.equal(isLineAdvisoryScoped("crates/consorsoffice-formats/src/ooxml_presentation.rs"), true);
  assert.equal(isLineAdvisoryScoped("crates/consorsoffice-desktop/src/single_instance/windows.rs"), true);
  assert.equal(isLineAdvisoryScoped("apps/hwp-studio/src/main.ts"), true);
  assert.equal(isLineAdvisoryScoped("apps/quicklook/rust/src/lib.rs"), true);
  assert.equal(isLineAdvisoryScoped("scripts/check-repo-hygiene.mjs"), false);
  assert.equal(isLineAdvisoryScoped("docs/policy-decisions.md"), false);
});

test("collectLineCountWarnings flags only files strictly over 1,000 lines and sorts deterministically", () => {
  assert.equal(LINE_COUNT_WARNING_THRESHOLD, 1000);
  const warnings = collectLineCountWarnings([
    { rel: "crates/consorsoffice-app/ui/at-threshold.js", text: "// ok\n".repeat(1000) },
    { rel: "crates/consorsoffice-app/ui/under.js", text: "// ok\n".repeat(999) },
    { rel: "crates/consorsoffice-app/ui/zeta.js", text: "// over\n".repeat(1001) },
    { rel: "crates/consorsoffice-app/ui/alpha.js", text: "// over\n".repeat(1001) },
    { rel: "crates/consorsoffice-app/src/big.rs", text: "// over\n".repeat(1450) },
    { rel: "apps/hwp-studio/src/main.ts", lineCount: 1200 },
    { rel: "scripts/ignored.mjs", lineCount: 5000 },
  ]);
  assert.deepEqual(warnings, [
    { rel: "crates/consorsoffice-app/src/big.rs", lineCount: 1450 },
    { rel: "apps/hwp-studio/src/main.ts", lineCount: 1200 },
    { rel: "crates/consorsoffice-app/ui/alpha.js", lineCount: 1001 },
    { rel: "crates/consorsoffice-app/ui/zeta.js", lineCount: 1001 },
  ]);

  assert.equal(formatLineCountWarnings([]), "");
  const formatted = formatLineCountWarnings(warnings);
  assert.match(formatted, /Repository hygiene advisory \(non-blocking\): 4 source file\(s\) exceed 1,000 lines:/);
  assert.match(formatted, /- crates\/consorsoffice-app\/src\/big\.rs \(1450 lines\)/);
  assert.match(formatted, /- crates\/consorsoffice-app\/ui\/alpha\.js \(1001 lines\)/);
});

test("reportHygieneOutcome exits 0 when files exceed 1,000 lines without hard errors", () => {
  const logs = [];
  const warns = [];
  const errs = [];
  const warnings = collectLineCountWarnings([
    { rel: "crates/consorsoffice-app/ui/large-module.js", lineCount: 1850 },
  ]);
  const code = reportHygieneOutcome({
    errors: [],
    warnings,
    passMessage: "Repository hygiene check passed.",
    log: (m) => logs.push(m),
    warn: (m) => warns.push(m),
    error: (m) => errs.push(m),
  });
  assert.equal(code, 0);
  assert.equal(errs.length, 0);
  assert.equal(logs.length, 1);
  assert.equal(warns.length, 1);
  assert.match(warns[0], /large-module\.js \(1850 lines\)/);

  const failLogs = [];
  const failWarns = [];
  const failErrs = [];
  const failCode = reportHygieneOutcome({
    errors: ["Prohibited HTML sink in crates/consorsoffice-app/ui/large-module.js"],
    warnings,
    passMessage: "Repository hygiene check passed.",
    log: (m) => failLogs.push(m),
    warn: (m) => failWarns.push(m),
    error: (m) => failErrs.push(m),
  });
  assert.equal(failCode, 1);
  assert.equal(failLogs.length, 0);
  assert.equal(failWarns.length, 1);
  assert.equal(failErrs.length, 1);
});

test("check-repo-hygiene emits non-blocking warnings for >1,000-line files without hard failure", () => {
  const dir = makeTempGitRepo();
  try {
    writeRel(dir, "crates/consorsoffice-app/ui/oversized-ui.js", `${"// ok\n".repeat(1200)}`);
    writeRel(dir, "crates/consorsoffice-app/ui/at-limit-ui.js", `${"// ok\n".repeat(1000)}`);
    writeRel(dir, "crates/consorsoffice-app/src/oversized_rs.rs", `${"// ok\n".repeat(1150)}`);
    writeRel(dir, "apps/hwp-studio/src/oversized-ts.ts", `${"// ok\n".repeat(1050)}`);

    const res = spawnSync(process.execPath, [HYGIENE_SCRIPT], { cwd: dir, encoding: "utf8" });
    const [advisorySection, failureSection = ""] = res.stderr.split("Repository hygiene check failed:");

    assert.match(advisorySection, /Repository hygiene advisory \(non-blocking\): 3 source file\(s\) exceed 1,000 lines:/);
    assert.match(advisorySection, /crates\/consorsoffice-app\/ui\/oversized-ui\.js \(1200 lines\)/);
    assert.match(advisorySection, /crates\/consorsoffice-app\/src\/oversized_rs\.rs \(1150 lines\)/);
    assert.match(advisorySection, /apps\/hwp-studio\/src\/oversized-ts\.ts \(1050 lines\)/);
    assert.doesNotMatch(advisorySection, /at-limit-ui\.js/);

    assert.doesNotMatch(failureSection, /exceeds 1,000-line ceiling/i);
    assert.doesNotMatch(failureSection, /oversized-ui\.js/);
    assert.doesNotMatch(failureSection, /oversized_rs\.rs/);
    assert.doesNotMatch(failureSection, /oversized-ts\.ts/);

    // Security guards still fail closed on oversized UI files.
    writeRel(
      dir,
      "crates/consorsoffice-app/ui/oversized-ui.js",
      `${"// ok\n".repeat(1200)}document.body.innerHTML = "x";\n`,
    );
    const resSink = spawnSync(process.execPath, [HYGIENE_SCRIPT], { cwd: dir, encoding: "utf8" });
    const [, sinkFailureSection = ""] = resSink.stderr.split("Repository hygiene check failed:");
    assert.match(sinkFailureSection, /Prohibited HTML sink in crates\/consorsoffice-app\/ui\/oversized-ui\.js/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("check-repo-hygiene source has no hard line-ceiling error pushes", () => {
  const src = fs.readFileSync(HYGIENE_SCRIPT, "utf8");
  assert.doesNotMatch(src, /exceeds 1,000-line ceiling/);
  assert.doesNotMatch(src, /LINE_CEILING_ROOTS/);
});
