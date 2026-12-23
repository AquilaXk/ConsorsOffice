#!/usr/bin/env node
// Launch smoke for a packaged macOS .app (PD-682):
//   node scripts/verify-macos-launch.mjs <ConsorsOffice.app> --log-dir <dir>
// Starts the bundle through LaunchServices without --smoke, confirms the new process stays alive for
// a short settle window and terminates it with a bounded signal sequence. Every wait and command is
// bounded in Node. stdout/stderr and a summary are written to the log directory so a failed hosted
// run can upload them. The bundle is a locally built, ad-hoc signed app with no quarantine attribute,
// so the run needs no notarization ticket, Developer ID authority or Gatekeeper acceptance check.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const APP_EXECUTABLE = "Contents/MacOS/ConsorsOffice";

export const LAUNCH_TIMEOUTS = Object.freeze({
  open: 15_000,
  startup: 30_000,
  settle: 3_000,
  terminate: 10_000,
  kill: 5_000,
  poll: 250,
  command: 5_000,
});

const MAX_LOG_BYTES = 4 * 1024 * 1024;
const MAX_SUMMARY_TAIL = 6000;

/** Arguments for LaunchServices: a new instance, normal launch, app stdout/stderr redirected to files. */
export function openArgs(app, stdoutPath, stderrPath) {
  return ["-n", "--stdout", stdoutPath, "--stderr", stderrPath, app];
}

/** PIDs whose command line starts with exactly `executable` (optionally followed by arguments). */
export function parseProcessList(text, executable) {
  const pids = [];
  for (const line of String(text).split("\n")) {
    const match = /^\s*(\d+)\s+(.+?)\s*$/.exec(line);
    if (!match) continue;
    const args = match[2];
    if (args === executable || args.startsWith(`${executable} `)) pids.push(Number(match[1]));
  }
  return pids;
}

function boundedCommand(command, args, timeoutMs) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    timeout: timeoutMs,
    killSignal: "SIGKILL",
    maxBuffer: MAX_LOG_BYTES,
  });
  return {
    status: result.status,
    signal: result.signal ?? null,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    timedOut: result.error?.code === "ETIMEDOUT",
    error: result.error ? result.error.message : null,
  };
}

function commandFailure(label, result) {
  if (result.timedOut) return `${label} timed out after command timeout`;
  if (result.error) return `${label} could not run: ${result.error}`;
  const signal = result.signal ? `, signal ${result.signal}` : "";
  const output = `${result.stdout}${result.stderr}`.trim();
  return `${label} failed (exit ${result.status}${signal})${output ? `: ${clip(output, 4000)}` : ""}`;
}

function clip(text, max) {
  const value = String(text).trim();
  return value.length > max ? `${value.slice(0, max)}...` : value;
}

function defaultLaunch({ app, stdoutPath, stderrPath, timeoutMs }) {
  return boundedCommand("/usr/bin/open", openArgs(app, stdoutPath, stderrPath), timeoutMs);
}

function defaultListProcesses(executable, timeoutMs) {
  const result = boundedCommand("/bin/ps", ["-axww", "-o", "pid=,args="], timeoutMs);
  if (result.timedOut || result.error || result.status !== 0) {
    throw new Error(commandFailure("ps -axww -o pid=,args=", result));
  }
  return parseProcessList(result.stdout, executable);
}

function defaultIsAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error?.code === "ESRCH") return false;
    return true;
  }
}

function defaultSignal(pid, signal) {
  try {
    process.kill(pid, signal);
    return true;
  } catch (error) {
    if (error?.code === "ESRCH") return false;
    throw error;
  }
}

function readTail(path) {
  try {
    return clip(readFileSync(path, "utf8"), MAX_SUMMARY_TAIL);
  } catch {
    return "";
  }
}

function logFilePaths(logDir) {
  return {
    appStdout: join(logDir, "app-stdout.txt"),
    appStderr: join(logDir, "app-stderr.txt"),
    openStdout: join(logDir, "open-stdout.txt"),
    openStderr: join(logDir, "open-stderr.txt"),
    summary: join(logDir, "launch-smoke-summary.txt"),
  };
}

function writeSummary(path, data) {
  const lines = [
    `status=${data.ok ? "passed" : "failed"}`,
    `phase=${data.phase}`,
    `app=${data.app}`,
    `executable=${data.executable}`,
    `pid=${data.pid ?? ""}`,
    `problems=${data.problems.length}`,
    ...data.problems.map((problem) => `problem=${problem}`),
    "",
    "--- app stdout ---",
    readTail(data.files.appStdout),
    "--- app stderr ---",
    readTail(data.files.appStderr),
    "--- open stdout ---",
    readTail(data.files.openStdout),
    "--- open stderr ---",
    readTail(data.files.openStderr),
    "",
  ];
  writeFileSync(path, lines.join("\n"));
}

/**
 * Runs the bounded launch smoke with injectable process/clock adapters so failure paths stay unit
 * testable. Returns `{ ok, problems, phase, pid, logDir, files }`.
 */
export async function runLaunchSmoke({
  app,
  logDir,
  platform = process.platform,
  timeouts = LAUNCH_TIMEOUTS,
  launch = defaultLaunch,
  listProcesses = defaultListProcesses,
  isAlive = defaultIsAlive,
  signal = defaultSignal,
  sleep = (ms) => new Promise((done) => setTimeout(done, ms)),
  now = () => Date.now(),
} = {}) {
  const appPath = app ? resolve(app) : "";
  const executable = appPath ? join(appPath, APP_EXECUTABLE) : "";
  if (!logDir) throw new Error("logDir is required");
  if (platform !== "darwin") {
    return { ok: true, skipped: true, problems: [], phase: "skipped", pid: null, logDir, files: null };
  }

  mkdirSync(logDir, { recursive: true });
  const files = logFilePaths(logDir);
  for (const path of [files.appStdout, files.appStderr, files.openStdout, files.openStderr]) {
    writeFileSync(path, "");
  }

  let phase = "preflight";
  let pid = null;
  const problems = [];
  const finish = () => {
    writeSummary(files.summary, { ok: problems.length === 0, phase, app: appPath, executable, pid, problems, files });
    return { ok: problems.length === 0, skipped: false, problems, phase, pid, logDir, files };
  };

  if (!existsSync(appPath) || !statSync(appPath).isDirectory()) {
    problems.push(`missing app bundle ${appPath}`);
    return finish();
  }
  if (!existsSync(executable) || !statSync(executable).isFile()) {
    problems.push(`missing executable ${executable}`);
    return finish();
  }

  const wait = (ms) => sleep(Math.max(1, Math.min(timeouts.poll, ms)));
  const remaining = (start, limit) => Math.max(0, start + limit - now());

  let baseline;
  try {
    phase = "preflight";
    baseline = new Set(listProcesses(executable, timeouts.command));
  } catch (error) {
    problems.push(`process list failed before launch: ${error?.message ?? String(error)}`);
    return finish();
  }
  if (baseline.size > 0) {
    problems.push(`another app process is already running (pid ${[...baseline].join(", ")}); a clean instance is required`);
    return finish();
  }

  phase = "launch";
  let launchResult;
  try {
    launchResult = launch({
      app: appPath,
      stdoutPath: files.appStdout,
      stderrPath: files.appStderr,
      timeoutMs: timeouts.open,
    });
  } catch (error) {
    problems.push(`open could not run: ${error?.message ?? String(error)}`);
    return finish();
  }
  writeFileSync(files.openStdout, launchResult.stdout ?? "");
  writeFileSync(files.openStderr, launchResult.stderr ?? "");
  if (launchResult.timedOut || launchResult.error || launchResult.status !== 0) {
    problems.push(commandFailure("open", launchResult));
    return finish();
  }

  phase = "startup";
  const startupStart = now();
  while (true) {
    let candidates;
    try {
      candidates = listProcesses(executable, timeouts.command).filter((candidate) => !baseline.has(candidate));
    } catch (error) {
      problems.push(`process list failed after launch: ${error?.message ?? String(error)}`);
      return finish();
    }
    if (candidates.length > 0) {
      pid = candidates[0];
      break;
    }
    const left = remaining(startupStart, timeouts.startup);
    if (left <= 0) {
      problems.push(`packaged app did not stay running: no new process appeared within ${timeouts.startup}ms`);
      return finish();
    }
    await wait(left);
  }

  phase = "settle";
  const settleStart = now();
  while (remaining(settleStart, timeouts.settle) > 0) {
    if (!isAlive(pid)) {
      problems.push(`app process ${pid} exited during the ${timeouts.settle}ms settle window`);
      return finish();
    }
    await wait(remaining(settleStart, timeouts.settle));
  }
  if (!isAlive(pid)) {
    problems.push(`app process ${pid} exited during the ${timeouts.settle}ms settle window`);
    return finish();
  }

  phase = "terminate";
  const sendSignal = (name) => {
    try {
      signal(pid, name);
    } catch (error) {
      problems.push(`could not send ${name} to app process ${pid}: ${error?.message ?? String(error)}`);
    }
  };
  sendSignal("SIGTERM");
  const terminateStart = now();
  while (isAlive(pid) && remaining(terminateStart, timeouts.terminate) > 0) {
    await wait(remaining(terminateStart, timeouts.terminate));
  }
  if (isAlive(pid)) {
    problems.push(`app process ${pid} did not exit within ${timeouts.terminate}ms after SIGTERM`);
    sendSignal("SIGKILL");
    const killStart = now();
    while (isAlive(pid) && remaining(killStart, timeouts.kill) > 0) {
      await wait(remaining(killStart, timeouts.kill));
    }
    if (isAlive(pid)) {
      problems.push(`app process ${pid} is still alive after SIGKILL`);
    }
  }
  phase = problems.length === 0 ? "done" : "terminate";
  return finish();
}

export function parseCliArgs(argv) {
  const options = { logDir: "" };
  const positional = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--log-dir") {
      if (!argv[index + 1]) throw new Error("--log-dir requires a value");
      options.logDir = argv[(index += 1)];
    } else if (arg.startsWith("--")) {
      throw new Error(`unknown option '${arg}'`);
    } else {
      positional.push(arg);
    }
  }
  options.app = positional[0];
  if (!options.app || positional.length > 1 || !options.logDir) {
    throw new Error("usage: verify-macos-launch.mjs <ConsorsOffice.app> --log-dir <dir>");
  }
  return options;
}

async function main(argv) {
  const options = parseCliArgs(argv);
  if (process.platform !== "darwin") {
    console.log("[macos-launch] non-macOS platform; skipping the packaged app launch smoke");
    return;
  }
  const result = await runLaunchSmoke({ app: options.app, logDir: resolve(options.logDir) });
  if (!result.ok) {
    for (const problem of result.problems) console.error(`[macos-launch] ${problem}`);
    console.error(`[macos-launch] logs: ${result.logDir}`);
    for (const [label, path] of [
      ["app stdout", result.files.appStdout],
      ["app stderr", result.files.appStderr],
      ["open stdout", result.files.openStdout],
      ["open stderr", result.files.openStderr],
    ]) {
      const tail = readTail(path);
      if (tail) console.error(`[macos-launch] ${label}: ${tail}`);
    }
    process.exit(1);
  }
  console.log(`[macos-launch] ${options.app} launched (pid ${result.pid}), stayed alive and terminated; logs: ${result.logDir}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`[macos-launch] ${error?.message ?? String(error)}`);
    process.exit(2);
  });
}
