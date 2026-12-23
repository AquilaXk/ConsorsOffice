import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  APPIMAGE_EXTRACT_ENV,
  APPIMAGE_EXTRACT_VALUE,
  SMOKE_COMPLETION_MARKER,
  SMOKE_KILL_GRACE_SECONDS,
  SMOKE_TIMEOUT_MS,
  XVFB_SCREEN,
  parseCliArgs,
  runLinuxAppImageSmoke,
  smokeCommand,
  smokeEnv,
} from "./verify-linux-appimage-smoke.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linux-appimage-smoke-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fakeAppImage(dir, mode = 0o644) {
  const pathName = path.join(dir, "ConsorsOffice-linux-x64.AppImage");
  fs.writeFileSync(pathName, "#!/bin/sh\nexit 0\n");
  fs.chmodSync(pathName, mode);
  return pathName;
}

function runResult(overrides = {}) {
  return {
    status: 0,
    signal: null,
    stdout: `${SMOKE_COMPLETION_MARKER} (ipc, hwp, pdf, window, update)\n`,
    stderr: "",
    timedOut: false,
    error: null,
    ...overrides,
  };
}

test("the smoke command runs the AppImage under Xvfb with extraction mode and the internal probe", () => {
  const { command, args } = smokeCommand("/tmp/ConsorsOffice-linux-x64.AppImage");
  assert.equal(command, "timeout");
  assert.deepEqual(args, [
    "-k",
    String(SMOKE_KILL_GRACE_SECONDS),
    String(SMOKE_TIMEOUT_MS / 1000),
    "xvfb-run",
    "-a",
    "-s",
    XVFB_SCREEN,
    "/tmp/ConsorsOffice-linux-x64.AppImage",
    "--smoke",
  ]);
  assert.equal(XVFB_SCREEN, "-screen 0 1280x1024x24");
  assert.ok(SMOKE_TIMEOUT_MS > 0 && SMOKE_KILL_GRACE_SECONDS > 0);

  const env = smokeEnv({ PATH: "/usr/bin" });
  assert.equal(env[APPIMAGE_EXTRACT_ENV], APPIMAGE_EXTRACT_VALUE);
  assert.equal(APPIMAGE_EXTRACT_ENV, "APPIMAGE_EXTRACT_AND_RUN");
  assert.equal(APPIMAGE_EXTRACT_VALUE, "1");
  assert.equal(env.PATH, "/usr/bin");
});

test("the CLI requires one AppImage path and a log directory and rejects unknown options", () => {
  assert.deepEqual(parseCliArgs(["image.AppImage", "--log-dir", "logs"]), {
    appimage: "image.AppImage",
    logDir: "logs",
  });
  assert.deepEqual(parseCliArgs(["--log-dir", "logs", "image.AppImage"]), {
    appimage: "image.AppImage",
    logDir: "logs",
  });
  for (const argv of [
    [],
    ["image.AppImage"],
    ["--log-dir", "logs"],
    ["image.AppImage", "--log-dir"],
    ["image.AppImage", "--log-dir", "--other"],
    ["image.AppImage", "--unknown"],
    ["a.AppImage", "b.AppImage", "--log-dir", "logs"],
  ]) {
    assert.throws(() => parseCliArgs(argv), /usage|requires|unknown|one AppImage/, JSON.stringify(argv));
  }
});

test("a successful extraction run passes, makes the AppImage executable and keeps all logs", (t) => {
  const dir = tempDir(t);
  const appimage = fakeAppImage(dir);
  const logDir = path.join(dir, "logs");
  let seen = null;
  const result = runLinuxAppImageSmoke({
    appimage,
    logDir,
    run: (options) => {
      seen = options;
      return runResult({ stdout: "step ok\nsmoke: all steps passed (ipc, hwp, pdf, window, update)\n" });
    },
  });
  assert.equal(result.ok, true, result.problems.join("\n"));
  assert.equal(result.phase, "passed");
  assert.equal(seen.command, "timeout");
  assert.ok(Array.isArray(seen.args));
  assert.ok(seen.args.includes(path.resolve(appimage)), "the resolved AppImage path is passed");
  assert.equal(seen.args.at(-1), "--smoke");
  assert.equal(seen.env[APPIMAGE_EXTRACT_ENV], "1");
  assert.equal(seen.timeoutMs, SMOKE_TIMEOUT_MS);
  assert.ok((fs.statSync(appimage).mode & 0o111) !== 0, "the AppImage has an execute bit");
  assert.match(fs.readFileSync(result.files.stdout, "utf8"), /smoke: all steps passed/);
  assert.equal(fs.readFileSync(result.files.stderr, "utf8"), "");
  const summary = fs.readFileSync(result.files.summary, "utf8");
  assert.match(summary, /^status=passed$/m);
  assert.match(summary, /^phase=passed$/m);
  assert.match(summary, /^exit=0$/m);
});

test("a nonzero exit is a hard failure and keeps stdout, stderr and the summary", (t) => {
  const dir = tempDir(t);
  const appimage = fakeAppImage(dir);
  const logDir = path.join(dir, "logs");
  const result = runLinuxAppImageSmoke({
    appimage,
    logDir,
    run: () =>
      runResult({
        status: 1,
        stdout: "CONSORSOFFICE_SMOKE_STEP_OK ipc\n",
        stderr: "smoke: failed: hwp: connection timeout\n",
      }),
  });
  assert.equal(result.ok, false);
  assert.equal(result.phase, "exit");
  assert.match(result.problems.join("\n"), /failed with exit code 1/);
  assert.match(fs.readFileSync(result.files.stdout, "utf8"), /CONSORSOFFICE_SMOKE_STEP_OK ipc/);
  assert.match(fs.readFileSync(result.files.stderr, "utf8"), /smoke: failed: hwp/);
  const summary = fs.readFileSync(result.files.summary, "utf8");
  assert.match(summary, /^status=failed$/m);
  assert.match(summary, /^phase=exit$/m);
  assert.match(summary, /problem=AppImage smoke failed with exit code 1/);
});

test("timeouts, kill escalation, signals and the outer watchdog all fail", (t) => {
  const dir = tempDir(t);
  const appimage = fakeAppImage(dir);
  const cases = [
    { name: "timeout-124", overrides: { status: 124 }, phase: "timeout", pattern: /timed out \(exit 124\)/ },
    { name: "timeout-137", overrides: { status: 137 }, phase: "timeout", pattern: /timed out \(exit 137\)/ },
    { name: "outer-timeout", overrides: { status: null, timedOut: true, error: "spawnSync timeout ETIMEDOUT" }, phase: "timeout", pattern: /outer watchdog/ },
    { name: "signal", overrides: { status: null, signal: "SIGKILL" }, phase: "signal", pattern: /terminated by SIGKILL/ },
  ];
  for (const item of cases) {
    const logDir = path.join(dir, item.name);
    const result = runLinuxAppImageSmoke({
      appimage,
      logDir,
      run: () => runResult(item.overrides),
    });
    assert.equal(result.ok, false, item.name);
    assert.equal(result.phase, item.phase, item.name);
    assert.match(result.problems.join("\n"), item.pattern, item.name);
    assert.match(fs.readFileSync(result.files.summary, "utf8"), /^status=failed$/m, item.name);
  }
});

test("a zero exit without the completion line is an early exit failure", (t) => {
  const dir = tempDir(t);
  const appimage = fakeAppImage(dir);
  for (const [index, stdout] of [
    "AppImage started\n",
    "smoke: failed: hwp\n",
    "note: smoke: all steps passed (fake)\n",
  ].entries()) {
    const result = runLinuxAppImageSmoke({
      appimage,
      logDir: path.join(dir, `early-${index}`),
      run: () => runResult({ status: 0, stdout }),
    });
    assert.equal(result.ok, false, `case ${index}`);
    assert.equal(result.phase, "completion");
    assert.match(result.problems.join("\n"), /exited 0 without "smoke: all steps passed"/);
    assert.match(result.problems.join("\n"), /early exit/);
  }
});

test("a missing AppImage fails in preflight without running anything and still writes logs", (t) => {
  const dir = tempDir(t);
  for (const [index, appimage] of [path.join(dir, "missing.AppImage"), dir].entries()) {
    const logDir = path.join(dir, `logs-${index}`);
    let runs = 0;
    const result = runLinuxAppImageSmoke({
      appimage,
      logDir,
      run: () => {
        runs += 1;
        return runResult();
      },
    });
    assert.equal(result.ok, false);
    assert.equal(result.phase, "preflight");
    assert.match(result.problems.join("\n"), /missing AppImage/);
    assert.equal(runs, 0);
    assert.ok(fs.existsSync(result.files.stdout));
    assert.ok(fs.existsSync(result.files.stderr));
    assert.match(fs.readFileSync(result.files.summary, "utf8"), /^status=failed$/m);
  }
});

test("missing tools or a failed spawn fail closed instead of passing silently", (t) => {
  const dir = tempDir(t);
  const appimage = fakeAppImage(dir);
  const cases = [
    {
      name: "spawn-error",
      run: () =>
        runResult({
          status: null,
          stdout: "",
          stderr: "",
          error: "spawnSync timeout ENOENT",
        }),
      phase: "run",
      pattern: /could not run: spawnSync timeout ENOENT/,
    },
    {
      name: "thrown",
      run: () => {
        throw new Error("spawn failed");
      },
      phase: "run",
      pattern: /could not run: spawn failed/,
    },
    {
      name: "missing-xvfb-run",
      run: () => runResult({ status: 127, stdout: "", stderr: "timeout: failed to run command 'xvfb-run'" }),
      phase: "exit",
      pattern: /failed with exit code 127/,
    },
  ];
  for (const item of cases) {
    const result = runLinuxAppImageSmoke({
      appimage,
      logDir: path.join(dir, item.name),
      run: item.run,
    });
    assert.equal(result.ok, false, item.name);
    assert.equal(result.phase, item.phase, item.name);
    assert.match(result.problems.join("\n"), item.pattern, item.name);
  }
});

test("the AppImage smoke stays in the full Linux CI job and is absent from the push gate", () => {
  const ci = read(".github/workflows/ci.yml");
  const ciFull = read(".github/workflows/ci-full.yml");
  const release = read(".github/workflows/release.yml");
  assert.doesNotMatch(ci, /verify-linux-appimage-smoke|APPIMAGE_EXTRACT_AND_RUN|appimage-smoke/);

  assert.match(ciFull, /^\s{2}schedule:/m);
  assert.match(ciFull, /^\s{2}workflow_dispatch:/m);
  assert.match(ciFull, /^\s{2}workflow_call:/m);
  assert.match(release, /uses:\s*\.\/\.github\/workflows\/ci-full\.yml/);

  const jobStart = ciFull.indexOf("\n  verify-linux:\n");
  const jobEnd = ciFull.indexOf("\n  verify-windows:\n");
  assert.ok(jobStart >= 0 && jobEnd > jobStart, "verify-linux job is present");
  const verifyLinux = ciFull.slice(jobStart, jobEnd);
  assert.match(verifyLinux, /^\s{4}runs-on:\s*ubuntu-22\.04\s*$/m);
  const uniqueCheck = verifyLinux.indexOf("expected exactly one AppImage");
  const smokeStep = verifyLinux.indexOf("node scripts/verify-linux-appimage-smoke.mjs");
  assert.ok(uniqueCheck >= 0 && smokeStep > uniqueCheck, "the single-AppImage check precedes the smoke script");
  assert.match(
    verifyLinux,
    /node scripts\/verify-linux-appimage-smoke\.mjs "\$\{IMAGES\[0\]\}" --log-dir artifacts\/linux-appimage-smoke/,
  );
  assert.match(verifyLinux, /id:\s*appimage-smoke\s*\n/);
  assert.doesNotMatch(verifyLinux, /continue-on-error\s*:/, "the smoke gate must not be allowed to fail softly");
  const smokeStart = verifyLinux.lastIndexOf("- name:", smokeStep);
  const smokeEnd = verifyLinux.indexOf("\n      - name:", smokeStep);
  const smokeStepBlock = verifyLinux.slice(smokeStart, smokeEnd > 0 ? smokeEnd : undefined);
  assert.match(smokeStepBlock, /verify-linux-appimage-smoke\.mjs/);
  assert.doesNotMatch(smokeStepBlock, /continue-on-error|\|\|\s*true/, "the smoke gate must not swallow failures");
  assert.match(
    verifyLinux,
    /if:\s*failure\(\)\s*&&\s*steps\.appimage-smoke\.outcome\s*==\s*'failure'/,
  );
  const uploadIndex = verifyLinux.indexOf("name: consorsoffice-linux-appimage-smoke-logs");
  assert.ok(uploadIndex > smokeStep, "the failure log upload follows the smoke step");
  const uploadBlock = verifyLinux.slice(verifyLinux.lastIndexOf("- name:", uploadIndex));
  assert.match(uploadBlock, /path:\s*artifacts\/linux-appimage-smoke\//);
  assert.match(uploadBlock, /retention-days:\s*7/);
  assert.match(uploadBlock, /if-no-files-found:\s*error/);
});

test("the smoke script keeps the extract-and-run environment, Xvfb, timeout and completion check", () => {
  const script = read("scripts/verify-linux-appimage-smoke.mjs");
  assert.match(script, /APPIMAGE_EXTRACT_AND_RUN/);
  assert.match(script, /xvfb-run/);
  assert.match(script, /--smoke/);
  assert.match(script, /timeout -k 5 150|SMOKE_TIMEOUT_MS\s*=\s*150_000/);
  assert.match(script, /smoke: all steps passed/);
  assert.match(script, /status === 124 \|\| result\.status === 137/);
  assert.doesNotMatch(script, /continue-on-error|\|\|\s*true/);
});

test("the policy record, developer docs and test weights pin the AppImage smoke decision", () => {
  const policy = read("docs/policy-decisions.md");
  const at = policy.indexOf("## PD-695:");
  assert.ok(at > 0, "PD-695 is recorded");
  assert.equal(policy.indexOf("## PD-695:"), policy.lastIndexOf("## PD-695:"), "PD-695 is unique");
  const section = policy.slice(at);
  for (const token of [
    "scripts/verify-linux-appimage-smoke.mjs",
    "APPIMAGE_EXTRACT_AND_RUN=1",
    "xvfb-run",
    "--smoke",
    "smoke: all steps passed",
    "artifacts/linux-appimage-smoke",
    "consorsoffice-linux-appimage-smoke-logs",
    "test-linux-appimage-smoke-pd695.mjs",
    "continue-on-error",
    "미확인",
  ]) {
    assert.ok(section.includes(token), `PD-695 names ${token}`);
  }
  const development = read("docs/DEVELOPMENT.md");
  assert.match(development, /verify-linux-appimage-smoke\.mjs/);
  assert.match(development, /PD-695/);
  const weights = JSON.parse(read("scripts/node-test-weights.json"));
  const weight = weights["test-linux-appimage-smoke-pd695.mjs"];
  assert.ok(Number.isInteger(weight) && weight >= 1, "the contract test has a numeric weight");
});
