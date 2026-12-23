#!/usr/bin/env node
// Bounded FUSE-less AppImage smoke gate for Linux CI (PD-522, PD-695):
//   node scripts/verify-linux-appimage-smoke.mjs <AppImage> --log-dir <dir>
// Runs the packaged AppImage in extract-and-run mode under a virtual display with the existing
// --smoke probe. Every wait is bounded. stdout, stderr and a summary are written to the log
// directory so a failed hosted run can upload them. A missing tool, nonzero exit, timeout
// (including the kill escalation) or a zero exit without the completion marker fails closed.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const APPIMAGE_EXTRACT_ENV = "APPIMAGE_EXTRACT_AND_RUN";
export const APPIMAGE_EXTRACT_VALUE = "1";
export const SMOKE_COMPLETION_MARKER = "smoke: all steps passed";
export const SMOKE_TIMEOUT_MS = 150_000;
export const SMOKE_KILL_GRACE_SECONDS = 5;
export const SMOKE_SAFETY_MARGIN_MS = 15_000;
export const XVFB_SCREEN = "-screen 0 1280x1024x24";

const MAX_LOG_BYTES = 16 * 1024 * 1024;
const MAX_SUMMARY_TAIL = 6000;
const COMPLETION_LINE = /^smoke: all steps passed(?:\s|$)/m;

/** Command that bounds the extraction run and the existing headless smoke probe under Xvfb. */
export function smokeCommand(appimage, timeoutMs = SMOKE_TIMEOUT_MS) {
  const seconds = Math.ceil(timeoutMs / 1000);
  return {
    command: "timeout",
    args: [
      "-k",
      String(SMOKE_KILL_GRACE_SECONDS),
      String(seconds),
      "xvfb-run",
      "-a",
      "-s",
      XVFB_SCREEN,
      appimage,
      "--smoke",
    ],
  };
}

/** Environment for the AppImage runtime without FUSE. */
export function smokeEnv(baseEnv = process.env) {
  return { ...baseEnv, [APPIMAGE_EXTRACT_ENV]: APPIMAGE_EXTRACT_VALUE };
}

function boundedRun({ command, args, env, timeoutMs }) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    env,
    timeout: timeoutMs + SMOKE_SAFETY_MARGIN_MS,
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

function evaluate(result) {
  if (result.timedOut) {
    return { ok: false, phase: "timeout", problems: ["AppImage smoke timed out after the outer watchdog"] };
  }
  if (result.error) {
    return { ok: false, phase: "run", problems: [`AppImage smoke could not run: ${result.error}`] };
  }
  if (result.signal) {
    return { ok: false, phase: "signal", problems: [`AppImage smoke was terminated by ${result.signal}`] };
  }
  if (result.status === 124 || result.status === 137) {
    return { ok: false, phase: "timeout", problems: [`AppImage smoke timed out (exit ${result.status})`] };
  }
  if (!Number.isInteger(result.status)) {
    return { ok: false, phase: "exit", problems: ["AppImage smoke did not return an exit code"] };
  }
  if (result.status !== 0) {
    return { ok: false, phase: "exit", problems: [`AppImage smoke failed with exit code ${result.status}`] };
  }
  if (!COMPLETION_LINE.test(result.stdout)) {
    return {
      ok: false,
      phase: "completion",
      problems: [`AppImage smoke exited 0 without "${SMOKE_COMPLETION_MARKER}" (early exit)`],
    };
  }
  return { ok: true, phase: "passed", problems: [] };
}

function logFilePaths(logDir) {
  return {
    stdout: join(logDir, "appimage-stdout.txt"),
    stderr: join(logDir, "appimage-stderr.txt"),
    summary: join(logDir, "appimage-smoke-summary.txt"),
  };
}

function clip(text, max) {
  const value = String(text ?? "").trim();
  return value.length > max ? `${value.slice(0, max)}...` : value;
}

function readTail(path) {
  try {
    return clip(readFileSync(path, "utf8"), MAX_SUMMARY_TAIL);
  } catch {
    return "";
  }
}

function writeSummary(path, data) {
  const lines = [
    `status=${data.ok ? "passed" : "failed"}`,
    `phase=${data.phase}`,
    `appimage=${data.appimage}`,
    `command=${[data.command.command, ...data.command.args].join(" ")}`,
    `exit=${data.exit ?? ""}`,
    `signal=${data.signal ?? ""}`,
    `problems=${data.problems.length}`,
    ...data.problems.map((problem) => `problem=${problem}`),
    "",
    "--- stdout ---",
    readTail(data.files.stdout),
    "--- stderr ---",
    readTail(data.files.stderr),
    "",
  ];
  writeFileSync(path, lines.join("\n"));
}

/**
 * Runs the AppImage smoke with an injectable process adapter so success and failure paths stay
 * unit testable. Returns `{ ok, phase, problems, logDir, files, command }`.
 */
export function runLinuxAppImageSmoke({
  appimage,
  logDir,
  timeoutMs = SMOKE_TIMEOUT_MS,
  env = smokeEnv(),
  run = boundedRun,
} = {}) {
  if (!logDir) throw new Error("logDir is required");
  const appImagePath = appimage ? resolve(appimage) : "";
  mkdirSync(logDir, { recursive: true });
  const files = logFilePaths(logDir);
  writeFileSync(files.stdout, "");
  writeFileSync(files.stderr, "");

  let phase = "preflight";
  const problems = [];
  let result = { status: null, signal: null, stdout: "", stderr: "" };
  const command = smokeCommand(appImagePath, timeoutMs);
  const finish = () => {
    writeSummary(files.summary, {
      ok: problems.length === 0,
      phase,
      appimage: appImagePath,
      command,
      exit: result.status,
      signal: result.signal,
      problems,
      files,
    });
    return { ok: problems.length === 0, phase, problems, logDir, files, command };
  };

  if (!appImagePath || !existsSync(appImagePath) || !statSync(appImagePath).isFile()) {
    problems.push(`missing AppImage ${appImagePath || "(none)"}`);
    return finish();
  }
  try {
    chmodSync(appImagePath, statSync(appImagePath).mode | 0o111);
  } catch (error) {
    problems.push(`could not make AppImage executable: ${error?.message ?? String(error)}`);
    return finish();
  }

  let proc;
  phase = "run";
  try {
    proc = run({ ...command, env, timeoutMs });
  } catch (error) {
    problems.push(`AppImage smoke could not run: ${error?.message ?? String(error)}`);
    return finish();
  }
  result = {
    status: proc?.status ?? null,
    signal: proc?.signal ?? null,
    stdout: String(proc?.stdout ?? ""),
    stderr: String(proc?.stderr ?? ""),
    timedOut: proc?.timedOut === true,
    error: proc?.error ?? null,
  };
  writeFileSync(files.stdout, result.stdout);
  writeFileSync(files.stderr, result.stderr);

  const verdict = evaluate(result);
  phase = verdict.phase;
  problems.push(...verdict.problems);
  return finish();
}

/** Parses `<AppImage> --log-dir <dir>` with fail-closed argument validation. */
export function parseCliArgs(argv) {
  let appimage = "";
  let logDir = "";
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--log-dir") {
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) throw new Error("--log-dir requires a directory");
      logDir = value;
      index += 1;
      continue;
    }
    if (arg.startsWith("--")) throw new Error(`unknown option ${arg}`);
    if (appimage) throw new Error("only one AppImage path is accepted");
    appimage = arg;
  }
  if (!appimage || !logDir) {
    throw new Error("usage: verify-linux-appimage-smoke.mjs <AppImage> --log-dir <dir>");
  }
  return { appimage, logDir };
}

function printResult(result) {
  if (result.ok) {
    console.log(`AppImage smoke passed: ${result.logDir}`);
    return;
  }
  console.error(`AppImage smoke failed (${result.phase}): ${result.problems.join("; ")}`);
  const stdout = readTail(result.files.stdout);
  const stderr = readTail(result.files.stderr);
  if (stdout) console.error(`--- stdout ---\n${stdout}`);
  if (stderr) console.error(`--- stderr ---\n${stderr}`);
}

function main() {
  let args;
  try {
    args = parseCliArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
    return;
  }
  const result = runLinuxAppImageSmoke(args);
  printResult(result);
  process.exitCode = result.ok ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
