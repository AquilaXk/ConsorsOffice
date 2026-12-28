// Support for scripts/bench-webui.mjs: the WebUI measured in a real headless browser against the real
// engine. A small Node server serves `crates/consorsoffice-app/ui` from disk (so a working-tree edit needs
// no rebuild) and forwards `POST /api/ipc` to `consorsoffice-app --serve`; the browser is driven over CDP.
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI_DIR = path.join(REPO, "crates/consorsoffice-app/ui");
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".wasm": "application/wasm", ".json": "application/json", ".png": "image/png", ".woff2": "font/woff2", ".ttf": "font/ttf" };

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Polls `check()` until it returns a truthy value or throws after `timeoutMs`. */
export async function waitForCondition(check, description, { timeoutMs = 8000, intervalMs = 40 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      last = await check();
      lastError = null;
      if (last) return last;
    } catch (err) {
      lastError = err;
    }
    await sleep(intervalMs);
  }
  const detail = lastError ? `error: ${lastError.message}` : JSON.stringify(last);
  const label = typeof description === "function" ? description() : description;
  throw new Error(`timed out: ${label} (${detail})`);
}

/** Waits two animation frames in the page so layout/paint settle deterministically without fixed sleeps. */
export async function flushFrames(cdp) {
  await cdp.evalJs(`new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
}

/** Closes any open `<dialog>` elements or open menus left behind by an earlier test step. */
export async function closeOpenDialogs(cdp) {
  if (!cdp) return;
  await cdp.evalJs(`(() => {
    for (const dlg of document.querySelectorAll("dialog[open]")) {
      try { dlg.close?.(); } catch {}
      if (dlg.open) { dlg.open = false; dlg.removeAttribute("open"); }
    }
    for (const item of document.querySelectorAll(".menu-item.open")) {
      item.classList.remove("open");
      item.querySelector(":scope > .menu-title")?.setAttribute("aria-expanded", "false");
    }
    window.__CONSORSOFFICE_CLOSE_MENUS__?.(document);
  })()`);
}

/** Allocates an OS-assigned free TCP port on 127.0.0.1. */
export function allocateFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const addr = probe.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      probe.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function isProcessExited(proc) {
  return !proc || proc.exitCode !== null || proc.signalCode !== null;
}

function signalProcess(proc, signal, processGroup = false) {
  if (!proc) return;
  if (processGroup && process.platform !== "win32" && typeof proc.pid === "number" && proc.pid > 0) {
    try {
      process.kill(-proc.pid, signal);
      return;
    } catch {
      // Fall back to signaling the child directly (for example when it is not a group leader).
    }
  }
  try {
    proc.kill(signal);
  } catch {
    // Already exited or inaccessible.
  }
}

/**
 * Terminates a child process (and its POSIX process group when `processGroup` is true), escalating
 * from SIGTERM to SIGKILL, and never hangs if the process has already exited.
 */
export async function stopChildProcess(proc, { timeoutMs = 2500, processGroup = false } = {}) {
  if (!proc) return;
  if (isProcessExited(proc)) {
    if (processGroup && process.platform !== "win32") signalProcess(proc, "SIGKILL", true);
    try { proc.unref?.(); } catch { /* noop */ }
    return;
  }
  let killTimer = null;
  let hardTimer = null;
  try {
    await new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        clearTimeout(hardTimer);
        proc.off?.("exit", done);
        proc.off?.("close", done);
        resolve();
      };
      proc.once("exit", done);
      proc.once("close", done);
      signalProcess(proc, "SIGTERM", processGroup);
      if (isProcessExited(proc)) {
        done();
        return;
      }
      killTimer = setTimeout(() => signalProcess(proc, "SIGKILL", processGroup), timeoutMs);
      killTimer.unref?.();
      hardTimer = setTimeout(() => {
        signalProcess(proc, "SIGKILL", processGroup);
        done();
      }, timeoutMs + 2000);
      hardTimer.unref?.();
    });
  } finally {
    clearTimeout(killTimer);
    clearTimeout(hardTimer);
    if (!isProcessExited(proc)) signalProcess(proc, "SIGKILL", processGroup);
    else if (processGroup && process.platform !== "win32") signalProcess(proc, "SIGKILL", true);
    try { proc.unref?.(); } catch { /* noop */ }
  }
}

/** Closes an HTTP server immediately (including keep-alive sockets) without hanging teardown. */
export function closeUiServer(server) {
  if (!server) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    let timer = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { server.unref?.(); } catch { /* noop */ }
      resolve();
    };
    timer = setTimeout(finish, 1500);
    timer.unref?.();
    try {
      if (!server.listening) {
        finish();
        return;
      }
      server.close(() => finish());
      server.closeIdleConnections?.();
      server.closeAllConnections?.();
    } catch {
      finish();
    }
  });
}

function removeProfileDir(profileDir) {
  if (!profileDir) return;
  try {
    fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    // Best-effort cleanup: a profile briefly locked by an exiting helper must never abort teardown.
  }
}

function readActiveDebugPort(profileDir) {
  try {
    const firstLine = fs.readFileSync(path.join(profileDir, "DevToolsActivePort"), "utf8").split(/\r?\n/, 1)[0];
    if (/^\d+$/.test(firstLine)) return Number(firstLine);
  } catch {
    // DevToolsActivePort not written yet.
  }
  return 0;
}

/**
 * Reads `--name value` pairs. Flags named in `booleanFlags` may appear without a value: they become
 * `true` when the next token is missing or another `--` flag.
 */
export function parseArgs(argv, { booleanFlags = [] } = {}) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (booleanFlags.includes(key) && (next === undefined || next.startsWith("--"))) {
      out[key] = true;
      continue;
    }
    out[key] = next;
    i += 1;
  }
  return out;
}

/** Serves the UI directory and proxies the engine endpoint. `ui` overrides the directory (before/after runs). */
export function startUiServer({ enginePort, port = 0, ui = UI_DIR, inputs }) {
  const activeUpstreams = new Set();
  const server = http.createServer((req, res) => {
    if (req.method === "POST" && req.url === "/api/ipc") {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const body = Buffer.concat(chunks);
        const up = http.request(
          { host: "127.0.0.1", port: enginePort, path: "/api/ipc", method: "POST", headers: { "Content-Type": "application/json", "X-ConsorsOffice-Ipc": "1", "Content-Length": body.length, Origin: `http://127.0.0.1:${enginePort}` } },
          (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); },
        );
        activeUpstreams.add(up);
        const release = () => activeUpstreams.delete(up);
        up.once("close", release);
        up.on("error", () => { release(); if (res.headersSent) res.destroy(); else { res.writeHead(502); res.end(); } });
        res.once("close", () => { if (!res.writableEnded) up.destroy(); });
        up.end(body);
      });
      return;
    }
    if (inputs && req.url.startsWith("/__bench/")) {
      const file = path.join(inputs, path.basename(decodeURIComponent(req.url.slice(9))));
      if (!fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { "Content-Type": "application/octet-stream" });
      fs.createReadStream(file).pipe(res);
      return;
    }
    const pathname = decodeURIComponent(req.url.split("?")[0]);
    const name = pathname === "/" ? "index.html" : pathname.slice(1);
    const file = path.resolve(ui, name);
    if (!file.startsWith(ui + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
    // The editor bundle runs in a sandboxed frame without a same-origin grant, so its scripts and wasm need CORS.
    res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" });
    fs.createReadStream(file).pipe(res);
  });
  server.once("close", () => {
    for (const up of activeUpstreams) {
      try { up.destroy(); } catch { /* noop */ }
    }
    activeUpstreams.clear();
  });
  return new Promise((resolve, reject) => {
    const onError = (err) => reject(err);
    server.once("error", onError);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", onError);
      resolve(server);
    });
  });
}

async function connect(wsUrl) {
  const sock = new WebSocket(wsUrl);
  let id = 0;
  let closed = false;
  const pending = new Map();
  const events = [];
  const failAllPending = (message) => {
    for (const [reqId, entry] of pending) {
      clearTimeout(entry.timer);
      pending.delete(reqId);
      entry.reject(new Error(message));
    }
  };
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try { sock.close(); } catch { /* noop */ }
      reject(new Error("CDP WebSocket open timed out"));
    }, 15000);
    timer.unref?.();
    sock.onopen = () => { clearTimeout(timer); resolve(); };
    sock.onerror = (err) => { clearTimeout(timer); reject(err instanceof Error ? err : new Error("CDP WebSocket connection error")); };
  });
  sock.onerror = () => {
    closed = true;
    failAllPending("CDP connection error");
  };
  sock.onclose = () => {
    closed = true;
    failAllPending("CDP connection closed");
  };
  sock.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const entry = pending.get(m.id);
      clearTimeout(entry.timer);
      pending.delete(m.id);
      entry.resolve(m);
      return;
    }
    if (m.method === "Runtime.exceptionThrown") events.push("[exception] " + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
    if (m.method === "Page.javascriptDialogOpening" && !closed) sock.send(JSON.stringify({ id: ++id, method: "Page.handleJavaScriptDialog", params: { accept: true } }));
  };
  const send = (method, params = {}, timeoutMs = Number(process.env.BENCH_CDP_TIMEOUT_MS || 120000)) => new Promise((resolve, reject) => {
    if (closed || sock.readyState !== WebSocket.OPEN) {
      reject(new Error(`CDP ${method} failed: socket not open`));
      return;
    }
    const i = ++id;
    const timer = setTimeout(() => { pending.delete(i); reject(new Error(`CDP ${method} timed out: ${JSON.stringify(params).slice(0, 160)}`)); }, timeoutMs);
    timer.unref?.();
    pending.set(i, { resolve, reject, timer });
    try {
      sock.send(JSON.stringify({ id: i, method, params }));
    } catch (err) {
      clearTimeout(timer);
      pending.delete(i);
      reject(err);
    }
  });
  const evalJs = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error("page exception: " + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text));
    return r.result?.result?.value;
  };
  const close = () => {
    closed = true;
    failAllPending("CDP connection closed");
    sock.onmessage = null;
    sock.onclose = null;
    sock.onerror = () => {};
    try { sock.close(); } catch { /* noop */ }
  };
  return { send, evalJs, events, close };
}

/** Starts the headless browser with its own profile; returns `{ cdp, kill, stop }` (only this process group is ended). */
export async function startBrowser({ chrome, debugPort = 0, url, preload, width = 1440, height = 900 }) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "eo-bench-profile-"));
  // --password-store=basic and --use-mock-keychain keep headless Chrome off the login keychain (no keychain dialog).
  // `detached` on POSIX gives Chrome and its helper processes their own process group so teardown kills the whole tree.
  // Launch in app mode (`--app=data:text/html,`) so Chromium creates a TYPE_APP window without a browser tab strip;
  // on Linux/Windows TYPE_NORMAL windows reserve Ctrl+PageUp/PageDown (IDC_SELECT_PREVIOUS/NEXT_TAB) before Blink sees them.
  const proc = spawn(
    chrome,
    ["--headless=new", "--password-store=basic", "--use-mock-keychain", `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`, "--no-first-run", "--disable-extensions", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows", "--disable-background-timer-throttling", "--enable-precise-memory-info", "--js-flags=--expose-gc", `--window-size=${width},${height}`, "--app=data:text/html,<!doctype html><title>blank</title>"],
    { stdio: "ignore", detached: process.platform !== "win32" },
  );
  let cdp = null;
  let stopped = false;
  const kill = () => signalProcess(proc, "SIGKILL", true);
  process.once("exit", kill);
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    process.off("exit", kill);
    const activeCdp = cdp;
    cdp = null;
    if (activeCdp) {
      try {
        // Ask Chrome to shut down cleanly before SIGTERM so profile files flush instead of hitting SIGKILL races.
        await Promise.race([
          activeCdp.send("Browser.close", {}, 1500).catch(() => {}),
          new Promise((resolve) => {
            const t = setTimeout(resolve, 1500);
            t.unref?.();
          }),
        ]);
      } catch { /* best-effort */ }
      try { activeCdp.close(); } catch { /* best-effort */ }
    }
    await stopChildProcess(proc, { timeoutMs: 2500, processGroup: true });
    removeProfileDir(profile);
  };
  try {
    let target = null;
    for (let i = 0; i < 100 && !target; i += 1) {
      if (isProcessExited(proc)) {
        throw new Error(`the browser exited early (code=${proc.exitCode}, signal=${proc.signalCode})`);
      }
      const activePort = debugPort > 0 ? debugPort : readActiveDebugPort(profile);
      if (activePort > 0) {
        try {
          const list = await (await fetch(`http://127.0.0.1:${activePort}/json/list`)).json();
          target = list.find((t) => t.type === "page");
        } catch { /* still starting */ }
      }
      if (!target) await sleep(200);
    }
    if (!target) throw new Error("the browser did not start");
    cdp = await connect(target.webSocketDebuggerUrl);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Performance.enable");
    await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    await cdp.send("Page.bringToFront");
    await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    if (preload) await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: preload });
    await cdp.send("Page.navigate", { url });
    await sleep(1500);
    return { cdp, kill, stop };
  } catch (err) {
    await stop();
    throw err;
  }
}

export function startEngine(app, port) {
  return spawn(app, ["--serve", String(port)], { stdio: "ignore" });
}

/** Polls the engine HTTP listener until it answers or exits early. */
export async function waitForEngineReady(proc, port, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (isProcessExited(proc)) {
      throw new Error(`consorsoffice-app exited early (code=${proc.exitCode}, signal=${proc.signalCode})`);
    }
    try {
      const res = await fetch(`http://127.0.0.1:${port}/`);
      if (res.ok) return;
    } catch { /* still starting */ }
    await sleep(60);
  }
  throw new Error(`consorsoffice-app --serve ${port} did not become ready within ${timeoutMs}ms`);
}

/**
 * Starts engine + UI server + headless Chrome with OS-assigned free ports and atomic teardown.
 * Any failure during startup or `stop()` still releases browser, server, and engine independently
 * so test worker processes cannot hang after passing or failing.
 */
export async function startRealChromeSession({
  app,
  chrome,
  module = "SHEET",
  win = "real-chrome",
  urlPath,
  ui,
  preload,
  width = 1280,
  height = 860,
  readyExpr,
  readyTimeoutMs = 8000,
  settleMs = 0,
}) {
  const enginePort = await allocateFreePort();
  let engine = null;
  let server = null;
  let browser = null;
  let stopped = false;

  const syncEmergencyKill = () => {
    try { browser?.kill?.(); } catch { /* noop */ }
    try { signalProcess(engine, "SIGTERM", false); } catch { /* noop */ }
  };
  process.once("exit", syncEmergencyKill);

  const stop = async () => {
    if (stopped) return;
    stopped = true;
    process.off("exit", syncEmergencyKill);
    const activeBrowser = browser;
    const activeServer = server;
    const activeEngine = engine;
    browser = null;
    server = null;
    engine = null;
    try { await activeBrowser?.stop?.(); } catch { /* continue tearing down server and engine */ }
    try { await closeUiServer(activeServer); } catch { /* continue tearing down engine */ }
    try { await stopChildProcess(activeEngine, { timeoutMs: 2500 }); } catch { /* best-effort */ }
  };

  try {
    engine = startEngine(app, enginePort);
    await waitForEngineReady(engine, enginePort);
    server = await startUiServer({ enginePort, port: 0, ui });
    const uiPort = server.address().port;
    const baseUrl = `http://127.0.0.1:${uiPort}`;
    const targetUrl = urlPath ? `${baseUrl}${urlPath}` : `${baseUrl}/?module=${module}&win=${win}`;
    browser = await startBrowser({ chrome, debugPort: 0, url: targetUrl, preload, width, height });
    if (readyExpr) {
      const deadline = Date.now() + readyTimeoutMs;
      let ready = false;
      while (Date.now() < deadline) {
        try {
          if (await browser.cdp.evalJs(readyExpr)) {
            ready = true;
            break;
          }
        } catch { /* still loading */ }
        await sleep(50);
      }
      if (!ready) throw new Error(`Timed out waiting for: ${readyExpr}`);
    }
    if (settleMs > 0) await sleep(settleMs);
    return { engine, server, browser, cdp: browser.cdp, enginePort, uiPort, baseUrl, stop };
  } catch (err) {
    await stop();
    throw err;
  }
}

const METRIC_KEYS = ["ScriptDuration", "LayoutDuration", "RecalcStyleDuration", "TaskDuration", "LayoutCount", "RecalcStyleCount", "Nodes", "JSHeapUsedSize", "LayoutObjects"];

export async function metrics(cdp) {
  const { result } = await cdp.send("Performance.getMetrics");
  const out = {};
  for (const m of result.metrics) if (METRIC_KEYS.includes(m.name)) out[m.name] = m.value;
  return out;
}

/** Runs `step` and returns wall time plus the browser's own counters for it (seconds -> ms). */
export async function measure(cdp, step) {
  const before = await metrics(cdp);
  const started = performance.now();
  const value = await step();
  const wall = performance.now() - started;
  const after = await metrics(cdp);
  const d = (k) => (after[k] ?? 0) - (before[k] ?? 0);
  return {
    wallMs: wall,
    scriptMs: d("ScriptDuration") * 1000,
    taskMs: d("TaskDuration") * 1000,
    layoutMs: d("LayoutDuration") * 1000,
    styleMs: d("RecalcStyleDuration") * 1000,
    layouts: d("LayoutCount"),
    recalcs: d("RecalcStyleCount"),
    nodes: after.Nodes,
    heapMB: after.JSHeapUsedSize / 1048576,
    value,
  };
}
