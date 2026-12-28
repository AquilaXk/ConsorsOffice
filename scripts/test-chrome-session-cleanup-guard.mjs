import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  allocateFreePort,
  closeUiServer,
  startRealChromeSession,
  startUiServer,
  stopChildProcess,
} from "./bench-webui-support.mjs";
import { GUARD_TESTS } from "./ci-select-scope.mjs";
import { closeNativeHwpEngine, loadNativeHwpEngine } from "./test-support/native-hwp-client.mjs";
import { readText } from "./test-support/read-text.mjs";

// Regression guard for CI node-tests shard hangs:
// 1. Every real-Chrome Node test must use the shared atomic session lifecycle (`startRealChromeSession`
//    + `after(() => session?.stop())`) instead of ad-hoc sequential teardown that leaves `consorsoffice-app`
//    or the local UI HTTP server running when browser startup or shutdown fails.
// 2. Shared helpers (`stopChildProcess`, `closeUiServer`, `startRealChromeSession`) must release processes
//    and sockets deterministically on already-exited children, SIGTERM-ignoring children, active keep-alive
//    HTTP sockets, and mid-startup failures.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPTS_DIR = path.join(REPO, "scripts");

function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

test("every real-Chrome test suite uses startRealChromeSession with guaranteed after() teardown", () => {
  const testFiles = fs
    .readdirSync(SCRIPTS_DIR)
    .filter((name) => /^test-.*\.mjs$/.test(name) && name !== "test-chrome-session-cleanup-guard.mjs")
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const realChromeSuites = [];
  const violations = [];

  for (const name of testFiles) {
    const source = readText(path.join(SCRIPTS_DIR, name));
    const importsSupport = /from\s+["']\.\/bench-webui-support\.mjs["']/.test(source);
    const usesBrowserPrimitives = /\b(?:startBrowser|startEngine|startUiServer|startRealChromeSession)\s*\(/.test(source);
    if (!importsSupport && !usesBrowserPrimitives) continue;
    // Benchmark CLI config tests import `parseArgs` only, never browser/server/engine primitives.
    if (!usesBrowserPrimitives) continue;

    realChromeSuites.push(name);
    if (!/\bstartRealChromeSession\s*\(/.test(source)) {
      violations.push(`${name}: must use startRealChromeSession instead of raw startEngine/startUiServer/startBrowser`);
    }
    if (/\b(?:startBrowser|startEngine|startUiServer)\s*\(/.test(source)) {
      violations.push(`${name}: must not call raw startBrowser/startEngine/startUiServer directly`);
    }
    if (!/\bafter\s*\(\s*async\s*\(\s*\)\s*=>\s*\{[\s\S]*?\.stop\s*\(\s*\)/.test(source)) {
      violations.push(`${name}: must register an async after() hook that awaits session.stop()`);
    }
    if (/await\s+ctx\.browser\.stop\s*\(\s*\)\s*;\s*ctx\.server\.close\s*\(\s*\)\s*;\s*ctx\.engine\.kill\s*\(\s*\)/.test(source)) {
      violations.push(`${name}: unguarded sequential after() teardown leaks server/engine if browser.stop() throws`);
    }
    if (/\bsleep\s*\(/.test(source) || /\bsetTimeout\s*\(/.test(source)) {
      violations.push(`${name}: must use condition-based waitForCondition/flushFrames instead of fixed sleep()/setTimeout()`);
    }
    if (!/\bafterEach\s*\(\s*async\s*\(\s*\)\s*=>\s*\{[\s\S]*?closeOpenDialogs\s*\(/.test(source)) {
      violations.push(`${name}: must register afterEach(() => closeOpenDialogs(...)) so failed tests cannot leak open modals into later tests`);
    }
  }

  assert.ok(realChromeSuites.length >= 6, `expected at least 6 real-Chrome suites, found ${realChromeSuites.length}`);
  assert.deepEqual(violations, []);

  // Virtualized sheet grid disables CSS scroll anchoring so Chromium does not shift scrollTop on spacer resize.
  const stylesCss = readText(path.join(REPO, "crates/consorsoffice-app/ui/styles.css"));
  assert.match(stylesCss, /\.sheet-viewport\s*\{[^}]*overflow-anchor:\s*none\b/, ".sheet-viewport must disable CSS scroll anchoring");

  // Headless Chrome runs in app mode so Linux/Windows browser tab-switch accelerators do not steal Ctrl+PageUp/PageDown.
  const benchSupport = readText(path.join(REPO, "scripts/bench-webui-support.mjs"));
  assert.match(benchSupport, /--app=data:text\/html,/, "startBrowser must launch Chrome in --app= mode so reserved browser tab shortcuts stay unintercepted");

  // Keyboard sheet switches restore focus synchronously inside switchTo so activeElement never sits on BODY after tab DOM updates.
  const viewLive = readText(path.join(REPO, "crates/consorsoffice-app/ui/sheet-view-live.js"));
  const sheetController = readText(path.join(REPO, "crates/consorsoffice-app/ui/sheet-controller.js"));
  assert.match(viewLive, /if\s*\(\s*options\?\.restoreFocus\s*\)\s*input\.focusAnchor\(\)/, "sheet-view-live.js must restore focus synchronously when restoreFocus is set");
  assert.equal((sheetController.match(/performSwitchSheetTabAsync\([^)]*\{\s*restoreFocus:\s*true\s*\}\s*\)/g) || []).length, 2, "stepSheet and stepSheetGroup must pass { restoreFocus: true }");

  // PD-346 tab-state waits must assert grid focus on keyboard transitions and emit actual state instead of bare null on timeout.
  const sheetChromeTest = readText(path.join(REPO, "scripts/test-webui-sheet-real-chrome.mjs"));
  assert.match(sheetChromeTest, /expectGridFocus/, "waitTabsMatch must support grid focus synchronization");
  assert.match(sheetChromeTest, /lastState/, "waitTabsMatch must emit actual tab and focus state on timeout");
});

test("shared benchmark, harness, and WebKit audit scripts isolate teardown steps", () => {
  const targets = [
    "scripts/bench-webui.mjs",
    "scripts/hwp-studio-harness.mjs",
    "scripts/webkit-dom/audit-truncation.mjs",
    "scripts/webkit-dom/audit-unit-stepper.mjs",
    "scripts/webkit-dom/audit-box-inset.mjs",
    "scripts/webkit-dom/audit-box-width.mjs",
  ];
  for (const rel of targets) {
    const source = readText(path.join(REPO, rel));
    assert.match(source, /\bcloseUiServer\b/, `${rel} must close its HTTP server with closeUiServer`);
    assert.match(source, /\bstopChildProcess\b/, `${rel} must terminate child processes with stopChildProcess`);
  }
  assert.ok(GUARD_TESTS.includes("test-chrome-session-cleanup-guard.mjs"));
});

test("stopChildProcess resolves cleanly on an already-exited process and SIGKILL-escalates a SIGTERM-ignoring process", async () => {
  const quick = spawn(process.execPath, ["-e", "process.exit(0)"], { stdio: "ignore" });
  await new Promise((resolve) => quick.once("exit", resolve));
  await stopChildProcess(quick, { timeoutMs: 200 });
  assert.equal(quick.exitCode, 0);

  const stubborn = spawn(
    process.execPath,
    ["-e", 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);'],
    { stdio: "ignore", detached: process.platform !== "win32" },
  );
  const pid = stubborn.pid;
  assert.ok(typeof pid === "number" && pid > 0);
  await stopChildProcess(stubborn, { timeoutMs: 150, processGroup: true });
  assert.equal(isPidAlive(pid), false, "SIGTERM-ignoring child must be terminated via SIGKILL escalation");
});

test("closeUiServer tears down an active keep-alive HTTP connection without hanging", async () => {
  const enginePort = await allocateFreePort();
  const server = await startUiServer({ enginePort, port: 0 });
  const uiPort = server.address().port;
  assert.equal(server.listening, true);

  const socket = net.connect(uiPort, "127.0.0.1");
  await new Promise((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });
  socket.write("GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: keep-alive\r\n\r\n");
  await new Promise((resolve) => socket.once("data", resolve));

  const socketClosed = new Promise((resolve) => socket.once("close", resolve));
  await closeUiServer(server);
  await socketClosed;
  assert.equal(server.listening, false, "UI server must stop listening immediately even with keep-alive sockets");
});

test("startRealChromeSession cleans up the engine process and UI server when browser startup fails", { skip: process.platform === "win32" }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eo-chrome-guard-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const pidFile = path.join(dir, "engine.pid");
  const fakeEngine = path.join(dir, "fake-engine.mjs");
  const fakeChrome = path.join(dir, "fake-chrome.mjs");

  fs.writeFileSync(
    fakeEngine,
    [
      `#!${process.execPath}`,
      'import fs from "node:fs";',
      'import http from "node:http";',
      `fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));`,
      'const port = Number(process.argv[process.argv.indexOf("--serve") + 1]);',
      'const srv = http.createServer((_req, res) => { res.writeHead(200); res.end("ok"); });',
      'srv.listen(port, "127.0.0.1");',
    ].join("\n"),
    { mode: 0o755 },
  );
  fs.writeFileSync(
    fakeChrome,
    [`#!${process.execPath}`, "process.exit(1);"].join("\n"),
    { mode: 0o755 },
  );

  await assert.rejects(
    () =>
      startRealChromeSession({
        app: fakeEngine,
        chrome: fakeChrome,
        module: "SHEET",
        win: "cleanup-guard",
      }),
    /the browser exited early/,
  );

  const enginePid = Number(fs.readFileSync(pidFile, "utf8").trim());
  assert.ok(Number.isInteger(enginePid) && enginePid > 0);
  assert.equal(isPidAlive(enginePid), false, "failed session startup must terminate the spawned engine process");
});

test("native-hwp-client, native-hwp-worker, and hwp-bundle CI suites enforce atomic teardown and bounded waits", () => {
  const clientSrc = readText(path.join(SCRIPTS_DIR, "test-support/native-hwp-client.mjs"));
  assert.match(clientSrc, /execArgv:\s*\[\s*\]/, "native-hwp-client must clear execArgv so worker loading never inherits --input-type/-e");
  assert.match(clientSrc, /const PID_SLOT\s*=\s*\d+/, "native-hwp-client must share child PID via SharedArrayBuffer before boot completes");
  assert.match(clientSrc, /export async function closeNativeHwpEngine\s*\(/, "native-hwp-client must expose async closeNativeHwpEngine");
  assert.match(clientSrc, /process\.kill\(-pid,\s*sig\)/, "native-hwp-client must signal the POSIX process group");
  assert.match(clientSrc, /"SIGKILL"/, "native-hwp-client must escalate to SIGKILL");
  assert.match(clientSrc, /process\.off\("exit",\s*onExit\)/, "native-hwp-client must remove exit listener on close/shutdown");
  assert.match(clientSrc, /process\.off\("SIGINT",\s*onSignal\)/, "native-hwp-client must remove SIGINT listener on close/shutdown");
  assert.match(clientSrc, /process\.off\("SIGTERM",\s*onSignal\)/, "native-hwp-client must remove SIGTERM listener on close/shutdown");

  const workerSrc = readText(path.join(SCRIPTS_DIR, "test-support/native-hwp-worker.mjs"));
  assert.match(workerSrc, /detached:\s*process\.platform\s*!==\s*"win32"/, "native-hwp-worker must run consorsoffice-app in its own POSIX process group");
  assert.match(workerSrc, /\bstopChildProcess\s*\(/, "native-hwp-worker must reuse stopChildProcess for SIGTERM->SIGKILL teardown");
  assert.match(workerSrc, /child\.signalCode\s*===\s*null|spawned\.signalCode\s*===\s*null|proc\.signalCode\s*===\s*null/, "native-hwp-worker must detect signal-terminated children");
  assert.match(workerSrc, /AbortSignal\.timeout\(/, "native-hwp-worker must bound every fetch() with AbortSignal.timeout");
  assert.match(workerSrc, /res\.body\?\.cancel\(/, "native-hwp-worker must cancel unread readiness/error response bodies");
  assert.match(workerSrc, /process\.on\("uncaughtException"/, "native-hwp-worker must wake the main thread and clean up on uncaughtException");
  assert.match(workerSrc, /process\.on\("unhandledRejection"/, "native-hwp-worker must wake the main thread and clean up on unhandledRejection");
  assert.match(workerSrc, /port\.on\("close"/, "native-hwp-worker must clean up child process when the message port closes");

  const ciYml = readText(path.join(REPO, ".github/workflows/ci.yml"));
  const hwpBundleBlock = ciYml.slice(ciYml.indexOf("  hwp-bundle:"));
  const match = hwpBundleBlock.match(/node --test\s+([^\n]+)/);
  assert.ok(match, "ci.yml hwp-bundle must define its node --test command");
  const suitePaths = match[1].trim().split(/\s+/);
  assert.ok(suitePaths.length > 0, "hwp-bundle must list test suites");
  for (const rel of suitePaths) {
    const src = readText(path.join(REPO, rel));
    if (!/native-hwp-client\.mjs/.test(src)) continue;
    assert.match(src, /\b(?:t\.)?after\s*\(\s*async\s*\(\s*\)\s*=>\s*\{[\s\S]*?(?:closeNativeHwpEngine|shutdownNativeHwpEngine)\s*\(\s*\)/, `${rel} must tear down native HWP engine in after()/t.after()`);
  }

  const hwpStudioTest = readText(path.join(SCRIPTS_DIR, "test-hwp-studio.mjs"));
  assert.match(hwpStudioTest, /if\s*\(\s*messages\.length\s*>\s*2\s*\)\s*return\s+null/, "PD-100 password retry mock must bound loop iterations");
  for (const m of hwpStudioTest.matchAll(/\b(?:spawnSync|execFileSync)\s*\([^;]*?\);/gs)) {
    assert.match(m[0], /\btimeout\s*:/, `test-hwp-studio.mjs subprocess call must set timeout: ${m[0]}`);
  }
});

test("native-hwp-client escalates to SIGKILL on a SIGTERM-ignoring engine and leaves zero orphans", { skip: process.platform === "win32" }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eo-native-hwp-guard-"));
  const prevEoApp = process.env.EO_APP;
  t.after(async () => {
    try {
      await closeNativeHwpEngine();
    } finally {
      if (prevEoApp === undefined) delete process.env.EO_APP;
      else process.env.EO_APP = prevEoApp;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  const pidFile = path.join(dir, "engine.pid");
  const fakeEngine = path.join(dir, "fake-hwp-engine.mjs");
  fs.writeFileSync(
    fakeEngine,
    [
      `#!${process.execPath}`,
      'import fs from "node:fs";',
      'import http from "node:http";',
      'process.on("SIGTERM", () => {});',
      `fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));`,
      'const port = Number(process.argv[process.argv.indexOf("--serve") + 1]);',
      'const srv = http.createServer((req, res) => {',
      '  if (req.method === "POST" && req.url === "/api/ipc") {',
      '    let body = "";',
      '    req.on("data", (c) => { body += c; });',
      '    req.on("end", () => {',
      '      res.writeHead(200, { "Content-Type": "application/json" });',
      '      res.end(JSON.stringify({ result: JSON.stringify({ ok: true, sessionId: "s1", snapshot: { pageCount: 1 } }) }));',
      '    });',
      '    return;',
      '  }',
      '  res.writeHead(200, { "Content-Type": "text/plain" });',
      '  res.end("ok");',
      '});',
      'srv.listen(port, "127.0.0.1");',
    ].join("\n"),
    { mode: 0o755 },
  );

  process.env.EO_APP = fakeEngine;
  const engine = loadNativeHwpEngine();
  const doc = engine.HwpDocument.createBlank();
  assert.equal(doc.pageCount(), 1);
  doc.free();

  const enginePid = Number(fs.readFileSync(pidFile, "utf8").trim());
  assert.ok(Number.isInteger(enginePid) && enginePid > 0);
  await closeNativeHwpEngine();
  assert.equal(isPidAlive(enginePid), false, "SIGTERM-ignoring fake engine must be terminated via SIGKILL escalation");

  // Calling loadNativeHwpEngine under --input-type=module -e must not hang on worker execArgv inheritance.
  const exitEarlyEngine = path.join(dir, "exit-early-engine.mjs");
  fs.writeFileSync(exitEarlyEngine, [`#!${process.execPath}`, "process.exit(42);"].join("\n"), { mode: 0o755 });
  const moduleUrl = path.join(SCRIPTS_DIR, "test-support/native-hwp-client.mjs");
  const probe = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { loadNativeHwpEngine } from ${JSON.stringify(`file://${moduleUrl}`)}; loadNativeHwpEngine();`,
    ],
    {
      env: { ...process.env, EO_APP: exitEarlyEngine },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let stderr = "";
  probe.stderr.on("data", (c) => { stderr += String(c); });
  const probeTimer = setTimeout(() => probe.kill("SIGKILL"), 5_000);
  probeTimer.unref?.();
  const exitCode = await new Promise((resolve) => probe.once("exit", (code) => resolve(code)));
  clearTimeout(probeTimer);
  assert.notEqual(exitCode, 0, "early-exiting fake engine must fail startup");
  assert.match(stderr, /exited early with code 42/, "execArgv: [] must surface the worker boot failure instead of hanging until timeout");
});
