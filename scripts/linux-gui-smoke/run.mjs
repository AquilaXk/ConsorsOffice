#!/usr/bin/env node
// Runs the scheduled Linux GUI smoke command with bounded logs, a clean-exit check and failure
// annotations (PD-691):
//   node scripts/linux-gui-smoke/run.mjs -- <command> [args...]
// stdout/stderr and a summary are written under EO_SMOKE_LOG_DIR for artifact upload. After a
// successful command, the app process must also disappear within EXIT_WAIT_MS so a lingering window
// fails the run instead of passing silently.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const APP_PROCESS_NAME = "ConsorsOffice";
export const EXIT_WAIT_MS = 10_000;
export const EXIT_POLL_MS = 250;
export const LOG_NAMES = Object.freeze({
  stdout: "smoke-stdout.txt",
  stderr: "smoke-stderr.txt",
  summary: "smoke-summary.txt",
});
export const ERROR_TITLE = "Linux GUI smoke failed";

/** Parses `run.mjs -- <command> [args...]`; anything else is a usage error. */
export function parseRunArgs(argv) {
  if (!Array.isArray(argv) || argv[0] !== "--") {
    throw new Error("usage: run.mjs -- <command> [args...]");
  }
  const command = argv[1];
  if (!command) throw new Error("missing command after --");
  return { command, args: argv.slice(2) };
}

/** PIDs of running app processes by exact process name; an absent process returns an empty list. */
export function defaultListAppProcesses(appName = APP_PROCESS_NAME) {
  const result = spawnSync("pgrep", ["-x", appName], { encoding: "utf8", timeout: 5000 });
  if (result.error) throw new Error(`pgrep could not run: ${result.error.message}`);
  if (result.status === 1) return [];
  if (result.status !== 0) {
    const detail = `${result.stderr ?? ""}`.trim();
    const signal = result.signal ? `, signal ${result.signal}` : "";
    throw new Error(`pgrep failed (exit ${result.status}${signal})${detail ? `: ${detail}` : ""}`);
  }
  return result.stdout
    .split(/\s+/)
    .filter(Boolean)
    .map(Number)
    .filter((pid) => Number.isInteger(pid) && pid > 0);
}

/** Escapes workflow-command data so a log line cannot start a new annotation or command. */
export function escapeAnnotation(text) {
  return String(text).replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
}

function logPaths(logDir) {
  return {
    stdout: path.join(logDir, LOG_NAMES.stdout),
    stderr: path.join(logDir, LOG_NAMES.stderr),
    summary: path.join(logDir, LOG_NAMES.summary),
  };
}

function writeSummary(pathName, data, writeFile) {
  const lines = [
    `status=${data.ok ? "passed" : "failed"}`,
    `phase=${data.phase}`,
    `command=${data.command}`,
    `exit_code=${data.exitCode ?? ""}`,
    `signal=${data.signal ?? ""}`,
    `timed_out=${data.timedOut}`,
    `duration_ms=${data.durationMs}`,
    `app=${data.app}`,
    `driver=${data.driver}`,
    `workdir=${data.workdir}`,
    `log_dir=${data.logDir}`,
    `leftover_pids=${data.leftover.join(",")}`,
    `problems=${data.problems.length}`,
    ...data.problems.map((problem) => `problem=${problem}`),
    "",
  ];
  const text = lines.join("\n");
  writeFile(pathName, text);
  return text;
}

/**
 * Runs the smoke command with injectable process/clock/filesystem adapters so success, failure,
 * timeout and lingering-process paths stay deterministic in unit tests.
 */
export async function runSmoke({
  argv = process.argv.slice(2),
  env = process.env,
  spawnImpl = spawn,
  listProcesses = () => defaultListAppProcesses(env.EO_APP_PROCESS_NAME || APP_PROCESS_NAME),
  now = () => Date.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  mkdir = mkdirSync,
  writeFile = writeFileSync,
  appendFile = appendFileSync,
  stdout = process.stdout,
  stderr = process.stderr,
} = {}) {
  const { command, args } = parseRunArgs(argv);
  const logDir = env.EO_SMOKE_LOG_DIR
    ? path.resolve(env.EO_SMOKE_LOG_DIR)
    : path.join(os.tmpdir(), "consorsoffice-linux-gui-smoke-logs");
  mkdir(logDir, { recursive: true });
  const files = logPaths(logDir);
  writeFile(files.stdout, "");
  writeFile(files.stderr, "");

  const startedAt = now();
  let phase = "run";
  const problems = [];
  let exitCode = null;
  let signal = null;
  let spawnError = null;
  const writeStream = (stream, file) => (chunk) => {
    const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    appendFile(file, bytes);
    stream.write(bytes);
  };

  await new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    let child;
    try {
      child = spawnImpl(command, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      spawnError = error instanceof Error ? error.message : String(error);
      finish();
      return;
    }
    child.stdout?.on("data", writeStream(stdout, files.stdout));
    child.stderr?.on("data", writeStream(stderr, files.stderr));
    child.once("error", (error) => {
      spawnError = error instanceof Error ? error.message : String(error);
      finish();
    });
    child.once("close", (code, closeSignal) => {
      exitCode = code;
      signal = closeSignal ?? null;
      finish();
    });
  });

  const timedOut = !spawnError && exitCode === 124;
  if (spawnError) {
    problems.push(`smoke command could not run: ${spawnError}`);
  } else if (timedOut) {
    problems.push("smoke command timed out (exit 124)");
  } else if (exitCode === null) {
    problems.push(`smoke command ended without an exit code${signal ? ` (signal ${signal})` : ""}`);
  } else if (exitCode !== 0) {
    problems.push(`smoke command failed (exit ${exitCode})`);
  }

  let leftover = [];
  if (problems.length === 0) {
    phase = "exit-check";
    try {
      leftover = listProcesses();
      const deadline = now() + EXIT_WAIT_MS;
      while (leftover.length > 0 && now() < deadline) {
        await sleep(Math.max(1, Math.min(EXIT_POLL_MS, deadline - now())));
        leftover = listProcesses();
      }
      if (leftover.length > 0) {
        problems.push(`app process remained after session close (pid ${leftover.join(", ")})`);
      }
    } catch (error) {
      problems.push(`app process check failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const durationMs = Math.max(0, now() - startedAt);
  const ok = problems.length === 0;
  const summaryData = {
    ok,
    phase,
    command,
    exitCode,
    signal,
    timedOut,
    durationMs,
    app: env.EO_APP ?? "",
    driver: env.EO_TAURI_DRIVER ?? "",
    workdir: env.EO_SMOKE_WORKDIR ?? "",
    logDir,
    leftover,
    problems,
  };
  const summary = writeSummary(files.summary, summaryData, writeFile);

  const markdown = [
    `### ${ok ? "Linux GUI smoke passed" : ERROR_TITLE}`,
    "",
    `- Exit code: \`${exitCode ?? "none"}\``,
    `- Timed out: \`${timedOut}\``,
    `- Duration: ${durationMs}ms`,
    ...(problems.length > 0 ? ["- Problems:", ...problems.map((problem) => `  - ${problem}`)] : []),
    "- Logs artifact: `linux-gui-smoke-logs`",
    "",
  ].join("\n");
  if (!ok) {
    stderr.write(`::error title=${escapeAnnotation(ERROR_TITLE)}::${escapeAnnotation(problems.join("; "))}\n`);
  }
  if (env.GITHUB_STEP_SUMMARY) appendFile(env.GITHUB_STEP_SUMMARY, markdown);
  return { ...summaryData, files, summary, markdown };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = await runSmoke({ argv: process.argv.slice(2) });
    if (!result.ok) process.exitCode = result.exitCode && result.exitCode !== 0 ? result.exitCode : 1;
  } catch (error) {
    process.stderr.write(`linux-gui-smoke: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
  }
}
