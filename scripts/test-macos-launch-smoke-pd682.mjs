import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  APP_EXECUTABLE,
  LAUNCH_TIMEOUTS,
  openArgs,
  parseCliArgs,
  parseProcessList,
  runLaunchSmoke,
} from "./verify-macos-launch.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "macos-launch-smoke-"));
}

function fakeApp(dir) {
  const app = path.join(dir, "ConsorsOffice.app");
  const executable = path.join(app, APP_EXECUTABLE);
  fs.mkdirSync(path.dirname(executable), { recursive: true });
  fs.writeFileSync(executable, "");
  return { app, executable };
}

function fakeClock() {
  const state = { clock: 0 };
  return {
    state,
    now: () => state.clock,
    sleep: async (ms) => {
      state.clock += ms;
    },
  };
}

test("the launch smoke opens a new bundle instance with redirected output and no smoke flag", () => {
  const args = openArgs("/tmp/ConsorsOffice.app", "/tmp/out.txt", "/tmp/err.txt");
  assert.deepEqual(args, ["-n", "--stdout", "/tmp/out.txt", "--stderr", "/tmp/err.txt", "/tmp/ConsorsOffice.app"]);
  assert.equal(args.includes("--args"), false);
  assert.equal(args.includes("--smoke"), false);
  assert.equal(args[0], "-n");
  for (const [name, value] of Object.entries(LAUNCH_TIMEOUTS)) {
    assert.ok(Number.isInteger(value) && value > 0, `${name} must be a positive integer timeout`);
  }
  assert.ok(LAUNCH_TIMEOUTS.startup <= 45_000, "startup timeout stays bounded");
  assert.ok(LAUNCH_TIMEOUTS.terminate <= 15_000, "terminate timeout stays bounded");
  assert.deepEqual(parseCliArgs(["App.app", "--log-dir", "logs"]), { app: "App.app", logDir: "logs" });
  assert.throws(() => parseCliArgs(["App.app"]), /--log-dir|usage/);
  assert.throws(() => parseCliArgs(["App.app", "--log-dir", "logs", "--extra"]), /unknown option/);
});

test("process matching accepts the exact app executable with arguments and ignores lookalikes", () => {
  const executable = "/tmp/ConsorsOffice.app/Contents/MacOS/ConsorsOffice";
  const text = [
    `  101 ${executable}`,
    `  102 ${executable} -psn_0_12345`,
    `  103 ${executable}Helper`,
    "  104 /tmp/Other.app/Contents/MacOS/ConsorsOffice",
    "bad line",
  ].join("\n");
  assert.deepEqual(parseProcessList(text, executable), [101, 102]);
});

test("the launch smoke passes after the process stays alive, ends on SIGTERM and keeps its logs", async () => {
  const dir = tempDir();
  const { app } = fakeApp(dir);
  const logDir = path.join(dir, "logs");
  const clock = fakeClock();
  const calls = { launch: 0, signals: [] };
  let launched = false;
  let alive = false;
  const result = await runLaunchSmoke({
    app,
    logDir,
    platform: "darwin",
    now: clock.now,
    sleep: clock.sleep,
    launch: ({ stdoutPath, stderrPath }) => {
      calls.launch += 1;
      launched = true;
      alive = true;
      fs.writeFileSync(stdoutPath, "app started\n");
      fs.writeFileSync(stderrPath, "");
      return { status: 0, signal: null, stdout: "open ok", stderr: "", timedOut: false, error: null };
    },
    listProcesses: () => (launched ? [4242] : []),
    isAlive: () => alive,
    signal: (pid, name) => {
      calls.signals.push([pid, name]);
      if (name === "SIGTERM") alive = false;
      return true;
    },
  });
  assert.equal(result.ok, true, result.problems.join("\n"));
  assert.equal(result.pid, 4242);
  assert.equal(calls.launch, 1);
  assert.deepEqual(calls.signals, [[4242, "SIGTERM"]]);
  assert.equal(clock.state.clock >= LAUNCH_TIMEOUTS.settle, true);
  const summary = fs.readFileSync(result.files.summary, "utf8");
  assert.match(summary, /^status=passed$/m);
  assert.match(summary, /^pid=4242$/m);
  assert.match(summary, /app started/);
  assert.equal(fs.readFileSync(result.files.openStdout, "utf8"), "open ok");
});

test("a failed open call fails immediately and keeps open and app logs for upload", async () => {
  const dir = tempDir();
  const { app } = fakeApp(dir);
  const logDir = path.join(dir, "logs");
  const clock = fakeClock();
  let signals = 0;
  const result = await runLaunchSmoke({
    app,
    logDir,
    platform: "darwin",
    now: clock.now,
    sleep: clock.sleep,
    launch: ({ stderrPath }) => {
      fs.writeFileSync(stderrPath, "app stderr before failure\n");
      return {
        status: 1,
        signal: null,
        stdout: "open out\n",
        stderr: "LSOpenURLsWithRole() failed with error -10810\n",
        timedOut: false,
        error: null,
      };
    },
    listProcesses: () => [],
    isAlive: () => true,
    signal: () => {
      signals += 1;
      return true;
    },
  });
  assert.equal(result.ok, false);
  assert.equal(result.phase, "launch");
  assert.match(result.problems.join("\n"), /open failed \(exit 1\):[\s\S]*LSOpenURLsWithRole\(\) failed/);
  assert.equal(signals, 0);
  assert.equal(clock.state.clock, 0, "a failed open does not wait for the startup timeout");
  assert.match(fs.readFileSync(result.files.openStderr, "utf8"), /error -10810/);
  assert.match(fs.readFileSync(result.files.appStderr, "utf8"), /before failure/);
  const summary = fs.readFileSync(result.files.summary, "utf8");
  assert.match(summary, /^status=failed$/m);
  assert.match(summary, /^phase=launch$/m);
});

test("a missing bundle or executable fails before launch", async () => {
  const dir = tempDir();
  const logDir = path.join(dir, "logs");
  let launches = 0;
  const missing = await runLaunchSmoke({
    app: path.join(dir, "Missing.app"),
    logDir,
    platform: "darwin",
    launch: () => {
      launches += 1;
      return { status: 0, stdout: "", stderr: "", timedOut: false, error: null };
    },
    listProcesses: () => [],
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.phase, "preflight");
  assert.match(missing.problems.join("\n"), /missing app bundle/);
  assert.equal(launches, 0);
  assert.ok(fs.existsSync(missing.files.summary));

  const { app, executable } = fakeApp(dir);
  fs.rmSync(executable);
  const noExecutable = await runLaunchSmoke({
    app,
    logDir: path.join(dir, "logs-2"),
    platform: "darwin",
    launch: () => {
      launches += 1;
      return { status: 0, stdout: "", stderr: "", timedOut: false, error: null };
    },
    listProcesses: () => [],
  });
  assert.equal(noExecutable.ok, false);
  assert.match(noExecutable.problems.join("\n"), /missing executable/);
  assert.equal(launches, 0);
});

test("a pre-existing app process is rejected instead of being mistaken for the launched instance", async () => {
  const dir = tempDir();
  const { app } = fakeApp(dir);
  let launches = 0;
  const result = await runLaunchSmoke({
    app,
    logDir: path.join(dir, "logs"),
    platform: "darwin",
    launch: () => {
      launches += 1;
      return { status: 0, stdout: "", stderr: "", timedOut: false, error: null };
    },
    listProcesses: () => [321],
  });
  assert.equal(result.ok, false);
  assert.match(result.problems.join("\n"), /already running \(pid 321\)/);
  assert.equal(launches, 0);
});

test("a launch that never produces a new process fails at the startup timeout without hanging", async () => {
  const dir = tempDir();
  const { app } = fakeApp(dir);
  const clock = fakeClock();
  let signals = 0;
  const result = await runLaunchSmoke({
    app,
    logDir: path.join(dir, "logs"),
    platform: "darwin",
    now: clock.now,
    sleep: clock.sleep,
    launch: () => ({ status: 0, signal: null, stdout: "", stderr: "", timedOut: false, error: null }),
    listProcesses: () => [],
    signal: () => {
      signals += 1;
      return true;
    },
  });
  assert.equal(result.ok, false);
  assert.equal(result.phase, "startup");
  assert.match(result.problems.join("\n"), /no new process appeared within 30000ms/);
  assert.equal(clock.state.clock >= LAUNCH_TIMEOUTS.startup, true);
  assert.equal(signals, 0);
});

test("a process that exits during the settle window fails without a termination signal", async () => {
  const dir = tempDir();
  const { app } = fakeApp(dir);
  const clock = fakeClock();
  let checks = 0;
  let signals = 0;
  let launched = false;
  const result = await runLaunchSmoke({
    app,
    logDir: path.join(dir, "logs"),
    platform: "darwin",
    now: clock.now,
    sleep: clock.sleep,
    launch: () => {
      launched = true;
      return { status: 0, signal: null, stdout: "", stderr: "", timedOut: false, error: null };
    },
    listProcesses: () => (launched ? [5151] : []),
    isAlive: () => {
      checks += 1;
      return checks === 1;
    },
    signal: () => {
      signals += 1;
      return true;
    },
  });
  assert.equal(result.ok, false);
  assert.equal(result.phase, "settle");
  assert.match(result.problems.join("\n"), /exited during the 3000ms settle window/);
  assert.equal(signals, 0);
});

test("a process that ignores SIGTERM is escalated to SIGKILL and fails the smoke", async () => {
  const dir = tempDir();
  const { app } = fakeApp(dir);
  const clock = fakeClock();
  let alive = true;
  let launched = false;
  const signals = [];
  const result = await runLaunchSmoke({
    app,
    logDir: path.join(dir, "logs"),
    platform: "darwin",
    now: clock.now,
    sleep: clock.sleep,
    launch: () => {
      launched = true;
      return { status: 0, signal: null, stdout: "", stderr: "", timedOut: false, error: null };
    },
    listProcesses: () => (launched ? [6262] : []),
    isAlive: () => alive,
    signal: (pid, name) => {
      signals.push([pid, name]);
      if (name === "SIGKILL") alive = false;
      return true;
    },
  });
  assert.equal(result.ok, false);
  assert.deepEqual(signals, [
    [6262, "SIGTERM"],
    [6262, "SIGKILL"],
  ]);
  assert.match(result.problems.join("\n"), /did not exit within 10000ms after SIGTERM/);
  assert.doesNotMatch(result.problems.join("\n"), /still alive after SIGKILL/);
  assert.equal(clock.state.clock >= LAUNCH_TIMEOUTS.settle + LAUNCH_TIMEOUTS.terminate, true);
});

test("a process still alive after SIGKILL reports both problems and still returns", async () => {
  const dir = tempDir();
  const { app } = fakeApp(dir);
  const clock = fakeClock();
  const signals = [];
  let launched = false;
  const result = await runLaunchSmoke({
    app,
    logDir: path.join(dir, "logs"),
    platform: "darwin",
    now: clock.now,
    sleep: clock.sleep,
    launch: () => {
      launched = true;
      return { status: 0, signal: null, stdout: "", stderr: "", timedOut: false, error: null };
    },
    listProcesses: () => (launched ? [7373] : []),
    isAlive: () => true,
    signal: (pid, name) => {
      signals.push([pid, name]);
      return true;
    },
  });
  assert.equal(result.ok, false);
  assert.deepEqual(signals, [
    [7373, "SIGTERM"],
    [7373, "SIGKILL"],
  ]);
  assert.match(result.problems.join("\n"), /did not exit within 10000ms after SIGTERM/);
  assert.match(result.problems.join("\n"), /still alive after SIGKILL/);
  assert.equal(clock.state.clock >= LAUNCH_TIMEOUTS.settle + LAUNCH_TIMEOUTS.terminate + LAUNCH_TIMEOUTS.kill, true);
});

test("non-macOS platforms skip before touching the app or logs", async () => {
  let launches = 0;
  const dir = tempDir();
  const result = await runLaunchSmoke({
    app: path.join(dir, "Missing.app"),
    logDir: path.join(dir, "logs"),
    platform: "linux",
    launch: () => {
      launches += 1;
      return { status: 0, stdout: "", stderr: "", timedOut: false, error: null };
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.skipped, true);
  assert.equal(launches, 0);
  assert.equal(fs.existsSync(path.join(dir, "logs")), false);
});

test("the launch smoke is wired to the nightly/manual/pre-release gates and not the push gate", () => {
  const ci = read(".github/workflows/ci.yml");
  const ciFull = read(".github/workflows/ci-full.yml");
  const release = read(".github/workflows/release.yml");
  assert.doesNotMatch(ci, /verify-macos-launch/, "the push gate stays free of the packaged app launch smoke");

  const verify = ciFull.slice(ciFull.indexOf("\n  verify:"), ciFull.indexOf("\n  verify-quicklook:"));
  assert.match(verify, /id:\s*macos-launch-smoke/);
  assert.match(verify, /if:\s*steps\.paths\.outputs\.run == 'true' && vars\.MACOS_SMOKE != 'off'/);
  assert.match(
    verify,
    /node scripts\/verify-macos-launch\.mjs target\/release\/bundle\/macos\/ConsorsOffice\.app --log-dir artifacts\/macos-launch-smoke/,
  );
  assert.match(
    verify,
    /if:\s*steps\.paths\.outputs\.run == 'true' && failure\(\) && steps\.macos-launch-smoke\.outcome == 'failure'/,
  );
  assert.match(verify, /name:\s*consorsoffice-macos-launch-smoke-logs-ci/);
  assert.match(verify, /path:\s*artifacts\/macos-launch-smoke\//);
  assert.match(ciFull, /^\s{2}schedule:/m);
  assert.match(ciFull, /^\s{2}workflow_dispatch:/m);
  assert.match(ciFull, /^\s{2}workflow_call:/m);

  const releaseMacos = release.slice(release.indexOf("  release-macos:"), release.indexOf("  build-windows-release:"));
  assert.match(releaseMacos, /id:\s*macos-launch-smoke/);
  assert.match(releaseMacos, /if:\s*vars\.MACOS_SMOKE != 'off'/);
  assert.match(
    releaseMacos,
    /node scripts\/verify-macos-launch\.mjs "target\/\$TARGET\/release\/bundle\/macos\/ConsorsOffice\.app" --log-dir artifacts\/macos-launch-smoke/,
  );
  assert.match(releaseMacos, /if:\s*failure\(\) && steps\.macos-launch-smoke\.outcome == 'failure'/);
  assert.match(releaseMacos, /name:\s*consorsoffice-macos-launch-smoke-logs-\$\{\{\s*matrix\.platform\s*\}\}/);
  assert.match(releaseMacos, /path:\s*artifacts\/macos-launch-smoke\//);
  assert.match(release, /uses:\s*\.\/\.github\/workflows\/ci-full\.yml/);
});

test("the launch smoke script stays bounded, ad-hoc safe and log collecting", () => {
  const script = read("scripts/verify-macos-launch.mjs");
  assert.match(script, /"\/usr\/bin\/open", openArgs\(app, stdoutPath, stderrPath\), timeoutMs/);
  assert.match(script, /spawnSync\(command, args,[\s\S]*timeout:\s*timeoutMs[\s\S]*killSignal:\s*"SIGKILL"/);
  assert.match(script, /sendSignal\("SIGTERM"\)/);
  assert.match(script, /sendSignal\("SIGKILL"\)/);
  assert.match(script, /launch-smoke-summary\.txt/);
  assert.match(script, /app-stdout\.txt/);
  assert.match(script, /app-stderr\.txt/);
  assert.doesNotMatch(script, /\b(?:spctl|stapler|security)\b/, "the ad-hoc launch path needs no Developer ID or Gatekeeper gate");
  assert.doesNotMatch(script, /--\s*args/);
});

test("the policy record, developer docs and node test weights pin the launch smoke decision", () => {
  const policy = read("docs/policy-decisions.md");
  const at = policy.indexOf("## PD-682:");
  assert.ok(at > 0, "PD-682 is recorded");
  assert.equal(policy.indexOf("## PD-682:"), policy.lastIndexOf("## PD-682:"), "PD-682 is unique");
  const section = policy.slice(at);
  for (const token of [
    "scripts/verify-macos-launch.mjs",
    "open -n",
    "--stdout",
    "--stderr",
    "ad-hoc",
    "SIGTERM",
    "SIGKILL",
    "artifacts/macos-launch-smoke",
    "consorsoffice-macos-launch-smoke-logs-ci",
    "test-macos-launch-smoke-pd682.mjs",
    "미확인",
  ]) {
    assert.ok(section.includes(token), `PD-682 names ${token}`);
  }
  const development = read("docs/DEVELOPMENT.md");
  assert.match(development, /verify-macos-launch\.mjs/);
  assert.match(development, /PD-682/);
  const weights = JSON.parse(read("scripts/node-test-weights.json"));
  assert.ok(Number.isInteger(weights["test-macos-launch-smoke-pd682.mjs"]) && weights["test-macos-launch-smoke-pd682.mjs"] >= 1);
  const scope = read("scripts/ci-select-scope.mjs");
  const guardBlock = /export const GUARD_TESTS = \[([\s\S]*?)\];/.exec(scope)?.[1] ?? "";
  assert.equal(guardBlock.includes("test-macos-launch-smoke-pd682.mjs"), false, "the contract test does not expand the push guard list");
});
