import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { EDIT_MARKER, FIXTURE_SOURCE, SMOKE_FILE_NAME, fixturePath, prepareFixture, workDir } from "./linux-gui-smoke/fixture.mjs";
import {
  APP_PROCESS_NAME,
  ERROR_TITLE,
  EXIT_POLL_MS,
  EXIT_WAIT_MS,
  escapeAnnotation,
  parseRunArgs,
  runSmoke,
} from "./linux-gui-smoke/run.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linux-gui-smoke-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  return child;
}

function collector() {
  let text = "";
  return {
    write(chunk) {
      text += Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
    },
    get text() {
      return text;
    },
  };
}

function smokeEnv(dir, extra = {}) {
  return {
    EO_APP: "/app/target/release/ConsorsOffice",
    EO_TAURI_DRIVER: "/tools/tauri-driver",
    EO_SMOKE_WORKDIR: dir,
    EO_SMOKE_LOG_DIR: path.join(dir, "logs"),
    GITHUB_STEP_SUMMARY: path.join(dir, "step-summary.md"),
    ...extra,
  };
}

test("the Linux GUI smoke stays on the scheduled/manual layer and out of the push and release gates", () => {
  const workflow = read(".github/workflows/linux-gui-smoke.yml");
  const trigger = workflow.slice(workflow.indexOf("\non:\n"), workflow.indexOf("\nconcurrency:\n"));
  assert.match(trigger, /^\s{2}schedule:\s*$/m, "the workflow runs on a schedule");
  assert.match(trigger, /^\s{4}- cron:\s*"[^"]+"\s*$/m, "the schedule carries a cron expression");
  assert.match(trigger, /^\s{2}workflow_dispatch:\s*$/m, "the workflow can be run by hand");
  assert.doesNotMatch(trigger, /^\s{2}(?:push|pull_request|workflow_call):/m, "no push, pull_request or release-call trigger");

  const pushGate = read(".github/workflows/ci.yml");
  assert.doesNotMatch(pushGate, /linux-gui-smoke|tauri-driver|webdriverio|wdio/i, "the push gate does not run the heavy GUI smoke");
  const fullGate = read(".github/workflows/ci-full.yml");
  assert.doesNotMatch(fullGate, /linux-gui-smoke|tauri-driver|webdriverio|wdio/i, "the full/release gate does not run the heavy GUI smoke");
  const release = read(".github/workflows/release.yml");
  assert.doesNotMatch(release, /linux-gui-smoke|tauri-driver|webdriverio|wdio/i, "the release workflow does not run the heavy GUI smoke");
});

test("the existing --smoke probe and the blackbox Linux GUI smoke stay separate", () => {
  const fullGate = read(".github/workflows/ci-full.yml");
  assert.match(fullGate, /xvfb-run -a -s "-screen 0 1280x1024x24" target\/release\/ConsorsOffice --smoke/);
  const workflow = read(".github/workflows/linux-gui-smoke.yml");
  assert.doesNotMatch(workflow, /--smoke\b/, "the blackbox smoke must not pass the internal smoke flag");
  const spec = read("scripts/linux-gui-smoke/smoke.e2e.mjs");
  assert.doesNotMatch(spec, /__CONSORSOFFICE|--smoke/, "the spec drives the UI as a black box");
  assert.doesNotMatch(spec, /\.evaluate\(/, "the spec does not inject page scripts");
});

test("the scheduled workflow builds the release shell and runs WebdriverIO through tauri-driver under Xvfb with pinned tools", () => {
  const workflow = read(".github/workflows/linux-gui-smoke.yml");
  assert.match(workflow, /^\s{4}runs-on:\s*ubuntu-22\.04\s*$/m);
  assert.match(workflow, /^\s{4}timeout-minutes:\s+\d+\s*$/m);
  assert.match(workflow, /uses:\s*\.\/\.github\/actions\/install-linux-deps/);
  assert.match(workflow, /uses:\s*\.\/\.github\/actions\/setup-node-ci/);
  assert.match(workflow, /node scripts\/build-hwp-studio\.mjs/);
  assert.match(workflow, /CARGO_PROFILE_RELEASE_LTO:\s*"off"/, "the release build keeps the same codegen settings as verify-linux");
  assert.match(workflow, /CARGO_PROFILE_RELEASE_CODEGEN_UNITS:\s*"16"/);
  assert.match(workflow, /cargo build --release -p consorsoffice-desktop --locked/);
  assert.doesNotMatch(workflow, /target\/debug\/ConsorsOffice/, "the blackbox smoke drives the release binary that ships in packages");
  assert.match(workflow, /WDIO_VERSION:\s*"\d+\.\d+\.\d+"/, "WebdriverIO packages are pinned by exact version");
  assert.match(workflow, /TAURI_DRIVER_VERSION:\s*"\d+\.\d+\.\d+"/, "tauri-driver is pinned by exact version");
  assert.match(workflow, /cargo install tauri-driver --locked --version "\$TAURI_DRIVER_VERSION"/);
  for (const pkg of ["@wdio/cli", "@wdio/local-runner", "@wdio/mocha-framework", "@wdio/spec-reporter"]) {
    assert.ok(workflow.includes(`"${pkg}@$WDIO_VERSION"`), `the workflow installs ${pkg} at the pinned version`);
  }
  assert.match(workflow, /--no-save --no-audit --no-fund --ignore-scripts/, "the driver packages stay out of the repository lockfiles");
  assert.match(workflow, /EO_APP:\s*\$\{\{\s*github\.workspace\s*\}\}\/target\/release\/ConsorsOffice/);
  assert.match(workflow, /EO_TAURI_DRIVER:\s*\$\{\{\s*runner\.temp\s*\}\}\/tauri-driver\/bin\/tauri-driver/);
  assert.match(workflow, /EO_SMOKE_LOG_DIR:\s*\$\{\{\s*runner\.temp\s*\}\}\/linux-gui-smoke-logs/);
  assert.match(workflow, /node scripts\/linux-gui-smoke\/run\.mjs -- /, "the smoke runs through the logging and exit-check wrapper");
  assert.match(workflow, /timeout -k 5 \d+ xvfb-run -a -s "-screen 0 1280x1024x24"/, "the GUI suite is bounded and runs under Xvfb");
  assert.match(workflow, /"\$RUNNER_TEMP\/wdio\/node_modules\/@wdio\/cli\/bin\/wdio\.js" run scripts\/linux-gui-smoke\/wdio\.conf\.mjs/);
  assert.match(workflow, /name:\s*linux-gui-smoke-logs/);
  assert.match(workflow, /name:\s*linux-gui-smoke-captures/);
});

test("the workflow uploads smoke logs and captures on failure without silently ignoring missing files", () => {
  const workflow = read(".github/workflows/linux-gui-smoke.yml");
  assert.doesNotMatch(workflow, /if-no-files-found:\s*ignore/, "a missing artifact is reported instead of ignored");
  const logsStep = workflow.slice(
    workflow.indexOf("Upload the Linux GUI smoke logs on failure"),
    workflow.indexOf("Upload the Linux GUI smoke captures on failure"),
  );
  assert.match(logsStep, /if: failure\(\)/);
  assert.match(logsStep, /path:\s*\$\{\{\s*runner\.temp\s*\}\}\/linux-gui-smoke-logs/);
  assert.match(logsStep, /if-no-files-found:\s*warn/);
  const capturesStep = workflow.slice(workflow.indexOf("Upload the Linux GUI smoke captures on failure"));
  assert.match(capturesStep, /if: failure\(\)/);
  assert.match(capturesStep, /path:\s*\$\{\{\s*runner\.temp\s*\}\}\/linux-gui-smoke/);
  assert.match(capturesStep, /if-no-files-found:\s*warn/);

  const summaryStart = workflow.indexOf("Publish the Linux GUI smoke failure summary");
  assert.ok(summaryStart > 0, "the workflow publishes a failure summary for failures before the smoke step too");
  const summaryStep = workflow.slice(summaryStart);
  assert.match(summaryStep, /if: failure\(\)/);
  assert.match(summaryStep, /JOB_STATUS:\s*\$\{\{\s*job\.status\s*\}\}/);
  assert.match(summaryStep, /::error title=Linux GUI smoke failed::/);
  assert.match(summaryStep, /GITHUB_STEP_SUMMARY/);
  assert.match(summaryStep, /linux-gui-smoke-logs/);
  assert.match(summaryStep, /linux-gui-smoke-captures/);
});

test("the workflow removes the portal D-Bus service files that block headless startup", () => {
  const workflow = read(".github/workflows/linux-gui-smoke.yml");
  const step = workflow.slice(workflow.indexOf("Remove the portal D-Bus service files"));
  assert.match(step, /\/usr\/share\/dbus-1\/services\/org\.freedesktop\.portal\.\$\{unit\}\.service/);
  assert.match(step, /for unit in Desktop Documents; do/);
  assert.match(step, /sudo rm -f/, "the service file removal is idempotent when the package is absent");
  const runnerIndex = workflow.indexOf("Run the Linux GUI smoke under Xvfb");
  const portalIndex = workflow.indexOf("Remove the portal D-Bus service files");
  assert.ok(portalIndex >= 0 && portalIndex < runnerIndex, "portal handling precedes the GUI run");
});

test("the install-linux-deps action provides WebKitWebDriver and Xvfb", () => {
  const action = read(".github/actions/install-linux-deps/action.yml");
  assert.match(action, /^\s{10}webkit2gtk-driver\s*$/m);
  assert.match(action, /^\s{10}xvfb\s*$/m);
});

test("the WebdriverIO config binds tauri-driver, enables WebView automation and fails closed without retries", () => {
  const config = read("scripts/linux-gui-smoke/wdio.conf.mjs");
  assert.match(config, /spawn\(driverPath\(\), \[\],/);
  assert.match(config, /TAURI_WEBVIEW_AUTOMATION:\s*"true"/, "the desktop shell must allow WebView automation");
  assert.match(config, /"tauri:options":\s*\{/);
  assert.match(config, /application:\s*appPath\(\)/);
  assert.match(config, /args:\s*\[fixturePath\(\)\]/);
  assert.match(config, /connectionRetryCount:\s*0/, "connection retries do not hide a failed session");
  assert.match(config, /prepareFixture\(\)/);
  assert.match(config, /specs:\s*\[path\.join\(__dirname,\s*"smoke\.e2e\.mjs"\)\]/);
  assert.match(config, /afterTest:/);
});

test("the blackbox spec covers open, base editor screen, edit, in-place save and reopen of the fixture", () => {
  const spec = read("scripts/linux-gui-smoke/smoke.e2e.mjs");
  assert.match(spec, /#doc-editor/);
  assert.match(spec, /Hello Open XML/, "the base editor screen must show the fixture text");
  assert.match(spec, /#eo-titlebar-filename/);
  assert.match(spec, /#eo-titlebar-save-state/);
  assert.match(spec, /#eo-quick-save/);
  assert.match(spec, /#status-command-feedback/);
  assert.match(spec, /browser\.keys\(Array\.from\(EDIT_MARKER\)\)/);
  assert.match(spec, /browser\.reloadSession\(\)/, "reopen is a fresh WebDriver session on the saved fixture");
  assert.match(spec, /문서 저장 완료/);
});

test("the fixture helper copies the tracked DOCX fixture into a writable work directory", () => {
  assert.ok(fs.existsSync(FIXTURE_SOURCE), "the tracked DOCX fixture exists");
  assert.equal(path.basename(FIXTURE_SOURCE), "docx-001.docx");
  assert.equal(SMOKE_FILE_NAME, "smoke.docx");
  assert.match(EDIT_MARKER, /^[A-Z0-9]+$/);
  assert.ok(fixturePath().endsWith(path.join("linux-gui-smoke", "smoke.docx")) || fixturePath().endsWith(SMOKE_FILE_NAME));
  assert.ok(workDir().length > 0);
  const helper = read("scripts/linux-gui-smoke/fixture.mjs");
  assert.match(helper, /fs\.copyFileSync\(FIXTURE_SOURCE, target\)/);
  assert.match(helper, /fs\.mkdirSync\(workDir\(\), \{ recursive: true \}\)/);
  assert.doesNotMatch(helper, /writeFileSync\(FIXTURE_SOURCE/);
});

test("runSmoke parses the bounded command after -- and escapes workflow annotations", () => {
  assert.deepEqual(parseRunArgs(["--", "timeout", "-k", "5", "900"]), { command: "timeout", args: ["-k", "5", "900"] });
  assert.throws(() => parseRunArgs([]), /usage/);
  assert.throws(() => parseRunArgs(["node"]), /usage/);
  assert.throws(() => parseRunArgs(["--"]), /missing command/);
  assert.equal(escapeAnnotation("a%\nb\rc"), "a%25%0Ab%0Dc");
  assert.equal(APP_PROCESS_NAME, "ConsorsOffice");
  assert.ok(Number.isInteger(EXIT_WAIT_MS) && EXIT_WAIT_MS > 0);
  assert.ok(Number.isInteger(EXIT_POLL_MS) && EXIT_POLL_MS > 0 && EXIT_POLL_MS <= EXIT_WAIT_MS);
});

test("runSmoke keeps stdout/stderr logs and passes after the app process exits", async (t) => {
  const dir = tempDir(t);
  const out = collector();
  const err = collector();
  let processChecks = 0;
  const result = await runSmoke({
    argv: ["--", "timeout", "-k", "5", "900", "xvfb-run", "smoke"],
    env: smokeEnv(dir),
    spawnImpl: () => {
      const child = fakeChild();
      queueMicrotask(() => {
        child.stdout.write("smoke: all steps passed\n");
        child.stderr.write("driver warning\n");
        child.emit("close", 0, null);
      });
      return child;
    },
    listProcesses: () => {
      processChecks += 1;
      return [];
    },
    now: () => 0,
    stdout: out,
    stderr: err,
  });
  assert.equal(result.ok, true);
  assert.equal(result.phase, "exit-check");
  assert.equal(result.exitCode, 0);
  assert.equal(result.timedOut, false);
  assert.equal(result.durationMs, 0);
  assert.equal(processChecks, 1);
  assert.equal(fs.readFileSync(result.files.stdout, "utf8"), "smoke: all steps passed\n");
  assert.equal(fs.readFileSync(result.files.stderr, "utf8"), "driver warning\n");
  assert.match(result.summary, /^status=passed$/m);
  assert.match(result.summary, /^exit_code=0$/m);
  assert.match(result.summary, /^timed_out=false$/m);
  assert.match(result.summary, /^app=\/app\/target\/release\/ConsorsOffice$/m);
  assert.match(result.summary, /^driver=\/tools\/tauri-driver$/m);
  assert.match(out.text, /smoke: all steps passed/);
  assert.match(err.text, /driver warning/);
  assert.doesNotMatch(err.text, new RegExp(`::error title=${ERROR_TITLE}`));
  assert.match(fs.readFileSync(smokeEnv(dir).GITHUB_STEP_SUMMARY, "utf8"), /Linux GUI smoke passed/);
});

test("runSmoke fails on a non-zero exit and publishes an error annotation and failure summary", async (t) => {
  const dir = tempDir(t);
  const out = collector();
  const err = collector();
  let processChecks = 0;
  const result = await runSmoke({
    argv: ["--", "xvfb-run", "smoke"],
    env: smokeEnv(dir),
    spawnImpl: () => {
      const child = fakeChild();
      queueMicrotask(() => {
        child.stderr.write("editor did not load\n");
        child.emit("close", 7, null);
      });
      return child;
    },
    listProcesses: () => {
      processChecks += 1;
      return [];
    },
    stdout: out,
    stderr: err,
  });
  assert.equal(result.ok, false);
  assert.equal(result.phase, "run");
  assert.equal(result.exitCode, 7);
  assert.equal(processChecks, 0, "the process check only runs after a successful session");
  assert.deepEqual(result.leftover, []);
  assert.match(result.problems.join("\n"), /smoke command failed \(exit 7\)/);
  assert.match(result.summary, /^status=failed$/m);
  assert.match(result.summary, /^exit_code=7$/m);
  assert.match(result.summary, /^problem=smoke command failed \(exit 7\)$/m);
  assert.match(err.text, /editor did not load/);
  assert.match(err.text, new RegExp(`::error title=${ERROR_TITLE}::smoke command failed \\(exit 7\\)`));
  const summary = fs.readFileSync(smokeEnv(dir).GITHUB_STEP_SUMMARY, "utf8");
  assert.match(summary, /### Linux GUI smoke failed/);
  assert.match(summary, /smoke command failed \(exit 7\)/);
});

test("runSmoke reports a timeout distinctly instead of treating it as a generic failure", async (t) => {
  const dir = tempDir(t);
  const err = collector();
  const result = await runSmoke({
    argv: ["--", "timeout", "-k", "5", "900", "xvfb-run", "smoke"],
    env: smokeEnv(dir),
    spawnImpl: () => {
      const child = fakeChild();
      queueMicrotask(() => child.emit("close", 124, null));
      return child;
    },
    listProcesses: () => [],
    stdout: collector(),
    stderr: err,
  });
  assert.equal(result.ok, false);
  assert.equal(result.timedOut, true);
  assert.equal(result.exitCode, 124);
  assert.match(result.problems.join("\n"), /timed out \(exit 124\)/);
  assert.match(result.summary, /^timed_out=true$/m);
  assert.match(err.text, /::error title=Linux GUI smoke failed::smoke command timed out \(exit 124\)/);
});

test("runSmoke fails when the spawned command cannot start and still writes the summary", async (t) => {
  const dir = tempDir(t);
  const err = collector();
  let processChecks = 0;
  const result = await runSmoke({
    argv: ["--", "missing-command"],
    env: smokeEnv(dir),
    spawnImpl: () => {
      const child = fakeChild();
      queueMicrotask(() => child.emit("error", new Error("spawn missing-command ENOENT")));
      return child;
    },
    listProcesses: () => {
      processChecks += 1;
      return [];
    },
    stdout: collector(),
    stderr: err,
  });
  assert.equal(result.ok, false);
  assert.equal(result.exitCode, null);
  assert.equal(processChecks, 0);
  assert.match(result.problems.join("\n"), /could not run: spawn missing-command ENOENT/);
  assert.match(result.summary, /^status=failed$/m);
  assert.match(result.summary, /^problem=smoke command could not run: spawn missing-command ENOENT$/m);
  assert.match(err.text, /::error title=Linux GUI smoke failed::/);
});

test("runSmoke waits for a lingering app process to exit and fails if it remains", async (t) => {
  const dir = tempDir(t);
  const successClock = { clock: 0 };
  let cleanupPolls = 0;
  const clean = await runSmoke({
    argv: ["--", "smoke"],
    env: smokeEnv(dir),
    spawnImpl: () => {
      const child = fakeChild();
      queueMicrotask(() => child.emit("close", 0, null));
      return child;
    },
    listProcesses: () => {
      cleanupPolls += 1;
      return cleanupPolls <= 2 ? [4321] : [];
    },
    now: () => successClock.clock,
    sleep: async (ms) => {
      successClock.clock += ms;
    },
    stdout: collector(),
    stderr: collector(),
  });
  assert.equal(clean.ok, true);
  assert.equal(cleanupPolls, 3);
  assert.ok(successClock.clock >= EXIT_POLL_MS * 2);
  assert.equal(clean.durationMs, successClock.clock);

  const leftoverClock = { clock: 0 };
  const err = collector();
  const stuck = await runSmoke({
    argv: ["--", "smoke"],
    env: smokeEnv(dir),
    spawnImpl: () => {
      const child = fakeChild();
      queueMicrotask(() => child.emit("close", 0, null));
      return child;
    },
    listProcesses: () => [4321],
    now: () => leftoverClock.clock,
    sleep: async (ms) => {
      leftoverClock.clock += ms;
    },
    stdout: collector(),
    stderr: err,
  });
  assert.equal(stuck.ok, false);
  assert.equal(stuck.exitCode, 0, "the session exited cleanly but the process check failed");
  assert.equal(stuck.phase, "exit-check");
  assert.deepEqual(stuck.leftover, [4321]);
  assert.ok(leftoverClock.clock >= EXIT_WAIT_MS);
  assert.match(stuck.problems.join("\n"), /app process remained after session close \(pid 4321\)/);
  assert.match(stuck.summary, /^phase=exit-check$/m);
  assert.match(stuck.summary, /^leftover_pids=4321$/m);
  assert.match(err.text, /::error title=Linux GUI smoke failed::app process remained/);
});

test("the Linux GUI smoke decision is recorded as PD-677 and supplemented by PD-699", () => {
  const policy = read("docs/policy-decisions.md");
  assert.match(policy, /## PD-677: /);
  assert.match(policy, /scripts\/linux-gui-smoke\/\{fixture\.mjs,wdio\.conf\.mjs,smoke\.e2e\.mjs\}/);
  assert.match(policy, /\.github\/workflows\/linux-gui-smoke\.yml/);
  assert.equal([...policy.matchAll(/^## PD-699:/gm)].length, 1, "PD-699 exists once");
  const start = policy.indexOf("## PD-699:");
  const rest = policy.slice(start + 1);
  const next = rest.search(/\n## /);
  const section = next < 0 ? policy.slice(start) : policy.slice(start, start + 1 + next);
  for (const token of [
    "classic",
    "embedded",
    "PD-687",
    "비차단",
    "스케줄",
    "릴리스",
    "포털",
    "종료",
    "scripts/linux-gui-smoke/run.mjs",
    "scripts/test-linux-gui-smoke.mjs",
    "미확인",
  ]) {
    assert.ok(section.includes(token), `PD-699 records ${token}`);
  }
  const development = read("docs/DEVELOPMENT.md");
  assert.match(development, /PD-699/);
});

test("run.mjs CLI entrypoint forwards process.argv after -- and rejects missing separator", (t) => {
  const dir = tempDir(t);
  const logDir = path.join(dir, "cli-logs");
  const scriptPath = path.join(REPO, "scripts/linux-gui-smoke/run.mjs");
  const okRun = spawnSync(
    process.execPath,
    [scriptPath, "--", process.execPath, "-e", 'console.log("cli-out"); process.exit(7);'],
    {
      encoding: "utf8",
      env: { ...process.env, EO_SMOKE_LOG_DIR: logDir, GITHUB_STEP_SUMMARY: "" },
      timeout: 15_000,
    },
  );
  assert.equal(okRun.status, 7, `expected wrapped command exit 7, got ${okRun.status}: ${okRun.stderr}`);
  assert.match(okRun.stdout, /cli-out/);
  assert.equal(fs.readFileSync(path.join(logDir, "smoke-stdout.txt"), "utf8"), "cli-out\n");
  assert.match(fs.readFileSync(path.join(logDir, "smoke-summary.txt"), "utf8"), /^exit_code=7$/m);

  const badUsage = spawnSync(process.execPath, [scriptPath], {
    encoding: "utf8",
    env: { ...process.env, EO_SMOKE_LOG_DIR: logDir, GITHUB_STEP_SUMMARY: "" },
    timeout: 15_000,
  });
  assert.equal(badUsage.status, 2);
  assert.match(badUsage.stderr, /usage: run\.mjs -- <command>/);
});
