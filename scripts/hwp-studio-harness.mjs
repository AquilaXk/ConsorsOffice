#!/usr/bin/env node
/**
 * Standalone browser harness for the built hwp-studio bundle (PD-081).
 *
 * Serves crates/consorsoffice-app/ui/hwp-studio under /hwp-studio/ with the CSP and the cross-origin
 * read grant planned for the embedded editor, hosts it in an <iframe> with the shell's sandbox
 * (`allow-scripts allow-modals`, opaque origin) of a tiny parent page that speaks the rhwp
 * embed protocol over a MessagePort, checks that the frame cannot reach the parent, and drives a
 * headless Chrome over the DevTools protocol with real input events (the frame's DOM is read through
 * an isolated world of the frame, never through `contentDocument`):
 *   blank document -> type Korean text -> change the font size of a partial selection only ->
 *   exportHwp -> reload the bytes (native Rust engine in Node and the editor itself) -> same character shapes.
 *
 * Usage: node scripts/hwp-studio-harness.mjs [--keep-profile]
 * Chrome is located via CHROME_PATH or the usual install locations (absolute paths only).
 */

import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { allocateFreePort, closeUiServer, stopChildProcess, waitForEngineReady } from "./bench-webui-support.mjs";
import { closeNativeHwpEngine, findNativeHwpApp, loadNativeHwpEngine } from "./test-support/native-hwp-client.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const BUNDLE = path.join(REPO, "crates/consorsoffice-app/ui/hwp-studio");

export const STUDIO_CSP =
  "default-src 'self'; script-src 'self'; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";
const PARENT_CSP = "default-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'none'";
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".json": "application/json",
};

/** A real font the fake shell serves as the installed face when present. */
const HOST_FONT_FILE = path.join(REPO, "assets/fonts/NotoSansKR-Regular.woff2");
const MAX_HWP_RPC_BODY_BYTES = 64 * 1024 * 1024;
const TYPED_TEXT = "안녕하세요 한글 편집기";
const SELECTED_CHARS = 3;
const BIG_PT = 20;

const PARENT_HTML = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>harness</title>
<link rel="stylesheet" href="/harness.css"></head><body>
<iframe id="studio" title="studio" sandbox="allow-scripts allow-modals"></iframe>
<script src="/harness.js"></script></body></html>`;
const PARENT_CSS = "html,body{margin:0;height:100%}#studio{border:0;width:1280px;height:800px}";
const PARENT_JS = `
const frame = document.getElementById('studio');
// The query of the harness page is passed on, like the shell does for ?theme= and ?shellKeys=.
frame.src = '/hwp-studio/index.html' + location.search;
const channel = new MessageChannel();
const sessionId = crypto.randomUUID();
let nextId = 1;
const pending = new Map();
let onConnected;
const connected = new Promise((resolve) => { onConnected = resolve; });
const events = [];
channel.port1.onmessage = ({ data }) => {
  if (data.type === 'rhwp-connected') onConnected(data);
  else if (data.type === 'rhwp-event') {
    events.push(data);
    if (data.payload?.reason === 'shell_fonts') answerFonts(data.payload);
    else if (data.payload?.reason === 'shell_hwp_rpc') answerHwpRpc(data.payload);
  }
  else if (data.type === 'rhwp-response') {
    const waiter = pending.get(data.id);
    pending.delete(data.id);
    if (data.error) waiter.reject(new Error(data.error.message));
    else waiter.resolve(data.result);
  }
};
frame.addEventListener('load', () => {
  frame.contentWindow.postMessage({
    type: 'rhwp-connect', version: 1, sessionId,
    capabilities: ['transferable-array-buffer', 'document-state-v1', 'selection-context-v1', 'document-change-events-v1'],
  }, '*', [channel.port2]);
});
function call(method, params, transfer = []) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    channel.port1.postMessage({ type: 'rhwp-request', version: 1, sessionId, id, method, params }, transfer);
  });
}
// Stands in for the shell's font bridge (host-fonts-v1): one face that claims the blank document's
// default family, backed by a real font file the harness serves.
const fontLog = [];
async function answerFonts(payload) {
  fontLog.push(payload.op === 'list' ? 'list' : 'read ' + payload.face);
  const params = { requestId: payload.requestId };
  let transfer = [];
  if (payload.op === 'list') {
    params.list = { revision: 'harness', faces: [{ id: '1:0', family: '함초롬바탕', fullName: '함초롬바탕', postscriptName: 'HarnessFace', style: 'Regular', weight: 400, slant: 'normal', aliases: [] }] };
  } else if (payload.face === '1:0' && payload.revision === 'harness') {
    const bytes = await (await fetch('/host-font.ttf')).arrayBuffer();
    params.data = { bytes, faceIndex: 0 };
    transfer = [bytes];
  } else {
    params.error = 'unknown face';
  }
  await call('hostFontsReply', params, transfer);
}
// Stands in for the shell's native Rust HWP session bridge (PD-1095): forwards shell_hwp_rpc
// requests over same-origin POST /api/hwp-rpc and returns hwpSessionReply with transferable bytes.
async function answerHwpRpc(payload) {
  const requestId = payload?.requestId;
  if (!Number.isSafeInteger(requestId) || requestId < 1) return;
  const reqObj = payload.payload && typeof payload.payload === 'object' && !Array.isArray(payload.payload)
    ? { ...payload.payload }
    : null;
  if (!reqObj || typeof reqObj.op !== 'string') {
    await call('hwpSessionReply', { requestId, error: 'invalid HWP session request' }).catch(() => {});
    return;
  }
  try {
    if (payload.bytes instanceof ArrayBuffer) {
      reqObj.bytesBase64 = toBase64(new Uint8Array(payload.bytes));
    } else if (ArrayBuffer.isView(payload.bytes)) {
      reqObj.bytesBase64 = toBase64(new Uint8Array(payload.bytes.buffer, payload.bytes.byteOffset, payload.bytes.byteLength));
    }
    const res = await fetch('/api/hwp-rpc', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(reqObj),
    });
    const parsed = await res.json().catch(() => null);
    if (!res.ok || !parsed || typeof parsed !== 'object') {
      const msg = parsed?.error || parsed?.message || ('HWP RPC HTTP ' + res.status);
      await call('hwpSessionReply', { requestId, error: String(msg) }).catch(() => {});
      return;
    }
    const inner = typeof parsed.result === 'string' ? JSON.parse(parsed.result) : parsed;
    if (typeof inner.bytesBase64 === 'string') {
      const decoded = fromBase64(inner.bytesBase64);
      const rest = { ...inner };
      delete rest.bytesBase64;
      const buf = decoded.buffer;
      await call('hwpSessionReply', { requestId, response: rest, bytes: buf }, [buf]).catch(() => {});
      return;
    }
    await call('hwpSessionReply', { requestId, response: inner }).catch(() => {});
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await call('hwpSessionReply', { requestId, error: msg }).catch(() => {});
  }
}
function toBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
function fromBase64(text) {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
window.hwp = {
  connected, events, call, fontLog,
  async exportBase64() { return toBase64(await call('exportHwp')); },
  async loadBase64(text, fileName) { const data = fromBase64(text); return call('loadFile', { data, fileName, skipUnsavedGuard: true }); },
};
`;

/** Absolute path of a bundle file for a URL-encoded relative path, or null when it escapes BUNDLE. */
function resolveBundleFile(encodedRel) {
  let rel;
  try {
    rel = decodeURIComponent(encodedRel);
  } catch {
    return null;
  }
  if (rel.includes("\0")) return null;
  const file = path.resolve(BUNDLE, rel);
  const within = path.relative(BUNDLE, file);
  if (!within || within.startsWith("..") || path.isAbsolute(within)) return null;
  return file;
}

export function startServer({ enginePort = 0 } = {}) {
  const activeUpstreams = new Set();
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const send = (status, type, body, csp) => {
      const headers = { "Content-Type": type, "Content-Security-Policy": csp, "X-Content-Type-Options": "nosniff" };
      // Same grant as hwp_bundle::STUDIO_CORS_HEADER: the sandboxed frame reads its own files cross-origin.
      if (csp === STUDIO_CSP) headers["Access-Control-Allow-Origin"] = "*";
      res.writeHead(status, headers);
      res.end(body);
    };
    if (req.method === "POST" && url.pathname === "/api/hwp-rpc") {
      if (!enginePort) {
        return send(503, MIME[".json"], JSON.stringify({ error: "native HWP backend not running" }), PARENT_CSP);
      }
      const chunks = [];
      let totalBytes = 0;
      let aborted = false;
      req.on("data", (chunk) => {
        if (aborted) return;
        totalBytes += chunk.length;
        if (totalBytes > MAX_HWP_RPC_BODY_BYTES) {
          aborted = true;
          send(413, MIME[".json"], JSON.stringify({ error: "HWP RPC body too large" }), PARENT_CSP);
          req.resume();
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => {
        if (aborted) return;
        const rawPayload = Buffer.concat(chunks).toString("utf8");
        const upstreamBody = Buffer.from(JSON.stringify({ command: "hwp_session", payload: rawPayload }), "utf8");
        const up = http.request(
          {
            host: "127.0.0.1",
            port: enginePort,
            path: "/api/ipc",
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-ConsorsOffice-Ipc": "1",
              Origin: `http://127.0.0.1:${enginePort}`,
              "Content-Length": upstreamBody.length,
            },
          },
          (upstreamRes) => {
            const outChunks = [];
            upstreamRes.on("data", (c) => outChunks.push(c));
            upstreamRes.on("end", () => {
              if (!res.writableEnded) {
                send(
                  upstreamRes.statusCode ?? 502,
                  "application/json; charset=utf-8",
                  Buffer.concat(outChunks),
                  PARENT_CSP,
                );
              }
            });
          },
        );
        activeUpstreams.add(up);
        const release = () => activeUpstreams.delete(up);
        up.once("close", release);
        up.on("error", (err) => {
          release();
          if (res.headersSent) res.destroy();
          else send(502, MIME[".json"], JSON.stringify({ error: err.message }), PARENT_CSP);
        });
        res.once("close", () => {
          if (!res.writableEnded) up.destroy();
        });
        up.end(upstreamBody);
      });
      return;
    }
    if (url.pathname === "/harness.html") return send(200, MIME[".html"], PARENT_HTML, PARENT_CSP);
    if (url.pathname === "/harness.js") return send(200, MIME[".js"], PARENT_JS, PARENT_CSP);
    if (url.pathname === "/host-font.ttf" && fs.existsSync(HOST_FONT_FILE)) return send(200, "font/ttf", fs.readFileSync(HOST_FONT_FILE), PARENT_CSP);
    if (url.pathname === "/harness.css") return send(200, MIME[".css"], PARENT_CSS, PARENT_CSP);
    if (url.pathname.startsWith("/hwp-studio/")) {
      const file = resolveBundleFile(url.pathname.slice("/hwp-studio/".length));
      if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
        return send(404, "text/plain", "not found", STUDIO_CSP);
      }
      return send(200, MIME[path.extname(file)] ?? "application/octet-stream", fs.readFileSync(file), STUDIO_CSP);
    }
    return send(404, "text/plain", "not found", PARENT_CSP);
  });
  server.once("close", () => {
    for (const up of activeUpstreams) {
      try { up.destroy(); } catch { /* noop */ }
    }
    activeUpstreams.clear();
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

export function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    String.raw`C:\Program Files\Google\Chrome\Application\chrome.exe`,
    String.raw`C:\Program Files (x86)\Google\Chrome\Application\chrome.exe`,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
  ].filter((candidate) => candidate && path.isAbsolute(candidate));
  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (!found) throw new Error("Chrome not found; set CHROME_PATH to an absolute path");
  return found;
}

const CHROME_ENDPOINT_TIMEOUT_MS = 60000;
const CHROME_LAUNCH_ATTEMPTS = 3;

/** Chrome writes "<port>\n<browser path>" to DevToolsActivePort once the endpoint is live. */
function readActivePortFile(profileDir) {
  try {
    const [port, wsPath] = fs.readFileSync(path.join(profileDir, "DevToolsActivePort"), "utf8").split(/\r?\n/);
    if (/^\d+$/.test(port) && wsPath?.startsWith("/devtools/browser/")) return `ws://127.0.0.1:${port}${wsPath}`;
  } catch {
    // Not written yet.
  }
  return null;
}

function launchChrome(profileDir) {
  const child = spawn(
    findChrome(),
    // --password-store=basic and --use-mock-keychain keep headless Chrome off the login keychain (no keychain dialog).
    ["--headless=new", "--password-store=basic", "--use-mock-keychain", "--remote-debugging-port=0", `--user-data-dir=${profileDir}`, "--no-first-run", "--disable-gpu", "--window-size=1280,800", "about:blank"],
    { stdio: ["ignore", "ignore", "pipe"], detached: process.platform !== "win32" },
  );
  // The endpoint is taken from stderr or from the DevToolsActivePort file, whichever appears
  // first: on loaded CI runners the stderr line can arrive late or not at all.
  const endpoint = new Promise((resolve, reject) => {
    let buffer = "";
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(poll);
      fn(value);
    };
    const timer = setTimeout(() => finish(reject, new Error("Chrome did not report a DevTools endpoint")), CHROME_ENDPOINT_TIMEOUT_MS);
    timer.unref?.();
    const poll = setInterval(() => {
      const fromFile = readActivePortFile(profileDir);
      if (fromFile) finish(resolve, fromFile);
    }, 250);
    poll.unref?.();
    child.stderr.on("data", (chunk) => {
      buffer += chunk.toString();
      const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(buffer);
      if (m) finish(resolve, m[1]);
    });
    child.on("exit", (code) => finish(reject, new Error(`Chrome exited early (${code})`)));
  });
  return { child, endpoint };
}

/** Best-effort removal of a temporary Chrome profile; a profile still locked by an exiting Chrome
 * must not turn a passing harness run into a failure. */
function removeProfile(profileDir, log) {
  try {
    fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  } catch (err) {
    log(`note: temporary profile not removed (${err.code || err.message}): ${profileDir}`);
  }
}

/** Launches Chrome with a fresh profile, retrying when the DevTools endpoint never appears. */
async function startChrome(log) {
  let lastError = null;
  for (let attempt = 1; attempt <= CHROME_LAUNCH_ATTEMPTS; attempt += 1) {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "eo-hwp-harness-"));
    const chrome = launchChrome(profile);
    try {
      const browserWs = await chrome.endpoint;
      return { chrome, profile, browserWs };
    } catch (err) {
      lastError = err;
      log(`Chrome start attempt ${attempt}/${CHROME_LAUNCH_ATTEMPTS} failed: ${err.message}`);
      await stopChildProcess(chrome.child, { timeoutMs: 2000, processGroup: true });
      removeProfile(profile, log);
    }
  }
  throw lastError;
}

class Cdp {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = [];
    this.opened = new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve);
      this.ws.addEventListener("error", () => reject(new Error("DevTools connection failed")));
    });
    this.ws.addEventListener("message", ({ data }) => {
      const msg = JSON.parse(data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.message}`));
        else resolve(msg.result);
      } else if (msg.method) {
        for (const listener of this.listeners) listener(msg);
      }
    });
  }

  send(method, params, sessionId) {
    const id = this.nextId++;
    this.ws.send(JSON.stringify({ id, method, params: params ?? {}, ...(sessionId ? { sessionId } : {}) }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }

  onEvent(listener) {
    this.listeners.push(listener);
  }

  close() {
    for (const [id, entry] of this.pending) {
      this.pending.delete(id);
      entry.reject(new Error("DevTools connection closed"));
    }
    try { this.ws.close(); } catch { /* noop */ }
  }
}

async function evaluate(cdp, session, expression, contextId) {
  const res = await cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, ...(contextId ? { contextId } : {}) }, session);
  if (res.exceptionDetails) throw new Error(`page error: ${res.exceptionDetails.exception?.description ?? res.exceptionDetails.text}`);
  return res.result.value;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check, label, timeoutMs = 30000) {
  const start = Date.now();
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${label}`);
    await sleep(100);
  }
}

async function loadVendoredWasm() {
  return loadNativeHwpEngine();
}

/** Character shapes (font size per UTF-16 offset in 1/100 pt) and text of the first paragraph. */
export function readParagraphShapes(wasm, bytes) {
  const doc = new wasm.HwpDocument(new Uint8Array(bytes));
  try {
    const length = doc.getParagraphLength(0, 0);
    const text = doc.getTextRange(0, 0, 0, length);
    if (typeof doc.getCharPropertiesAt === "function") {
      const sizes = [];
      for (let i = 0; i < length; i++) sizes.push(JSON.parse(doc.getCharPropertiesAt(0, 0, i)).fontSize);
      return { text, sizes };
    }
    const layerTree = JSON.parse(doc.getPageLayerTree(0));
    const bodyLayer = (layerTree.layers ?? []).find((layer) => layer.plane === "body");
    const sizes = [];
    for (const op of bodyLayer?.ops ?? []) {
      if (op?.op !== "textRun" || typeof op.text !== "string" || typeof op.font_size_px !== "number") continue;
      const sizePt100 = Math.round(op.font_size_px * 75);
      for (let i = 0; i < op.text.length; i += 1) sizes.push(sizePt100);
    }
    return { text, sizes };
  } finally {
    doc.free();
  }
}

async function click(cdp, session, x, y, clickCount = 1) {
  const base = { x, y, button: "left", clickCount };
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y }, session);
  await cdp.send("Input.dispatchMouseEvent", { ...base, type: "mousePressed" }, session);
  await cdp.send("Input.dispatchMouseEvent", { ...base, type: "mouseReleased" }, session);
}

async function key(cdp, session, name, code, vk, modifiers = 0) {
  const base = { key: name, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers };
  await cdp.send("Input.dispatchKeyEvent", { ...base, type: "rawKeyDown" }, session);
  await cdp.send("Input.dispatchKeyEvent", { ...base, type: "keyUp" }, session);
}

/** Expression run inside the editor frame: the element's rectangle in the frame's own viewport. */
const frameRectExpr = (selector) =>
  `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`;

/** Isolation probes run in the editor frame's main world (what a compromised editor could try). */
const ISOLATION_PROBE = `(() => {
  const out = {};
  const attempt = (name, fn) => { try { out[name] = fn(); } catch (e) { out[name] = e.name; } };
  attempt("parentDocument", () => { void window.parent.document.title; return "reachable"; });
  attempt("parentTauri", () => { void window.parent.__TAURI_INTERNALS__; return "reachable"; });
  attempt("topLocation", () => { void window.top.location.href; return "reachable"; });
  attempt("origin", () => self.origin);
  return out;
})()`;

/** Storage behaviour inside the sandboxed editor frame (what the shim has to guarantee). */
const STORAGE_PROBE = `(() => {
  const out = {};
  try { localStorage.setItem('eo-probe', '1'); out.roundTrip = localStorage.getItem('eo-probe') === '1' ? 'ok' : 'lost'; } catch (e) { out.roundTrip = e.name; }
  out.indexedDB = typeof indexedDB;
  out.themeFromUrl = document.documentElement.dataset.themeMode;
  return out;
})()`;

export function parseHarnessArgs(argv) {
  const opts = { keepProfile: false };
  for (const arg of argv) {
    if (arg === "--keep-profile") opts.keepProfile = true;
    else throw new Error(`unknown option: ${arg}`);
  }
  return opts;
}

export async function runHarness({ log = console.log, keepProfile = false } = {}) {
  if (!fs.existsSync(path.join(BUNDLE, "index.html"))) {
    throw new Error("hwp-studio bundle is missing; run node scripts/build-hwp-studio.mjs first");
  }
  const problems = [];
  let engineProc = null;
  let server = null;
  let cdp = null;
  let started = null;
  try {
    const wasm = await loadVendoredWasm();
    const enginePort = await allocateFreePort();
    const appPath = findNativeHwpApp();
    engineProc = spawn(appPath, ["--serve", String(enginePort)], {
      stdio: "ignore",
      detached: process.platform !== "win32",
    });
    await waitForEngineReady(engineProc, enginePort);
    server = await startServer({ enginePort });
    started = await startChrome(log);
    cdp = new Cdp(started.browserWs);
    await cdp.opened;
    const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    const s = sessionId;
    const requests = [];
    const mainWorlds = new Map();
    const frameSessions = [];
    cdp.onEvent((msg) => {
      if (msg.method === "Target.attachedToTarget" && msg.sessionId === s && msg.params.targetInfo.type === "iframe") {
        frameSessions.push(msg.params.sessionId);
      }
      if (frameSessions.includes(msg.sessionId) && msg.method === "Runtime.exceptionThrown") {
        problems.push(`editor frame exception: ${msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text}`);
      }
      if (msg.sessionId !== s) return;
      if (msg.method === "Runtime.executionContextCreated" && msg.params.context.auxData?.isDefault) {
        mainWorlds.set(msg.params.context.auxData.frameId, msg.params.context.id);
      }
      if (msg.method === "Runtime.exceptionThrown") problems.push(`exception: ${msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text}`);
      if (msg.method === "Log.entryAdded" && /Content Security Policy|Refused to/.test(msg.params.entry.text)) problems.push(`csp: ${msg.params.entry.text}`);
      if (msg.method === "Network.requestWillBeSent") requests.push(msg.params.request.url);
    });
    for (const domain of ["Page", "Runtime", "Log", "Network"]) await cdp.send(`${domain}.enable`, {}, s);
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }, s);
    // An opaque-origin frame may live in its own process (out-of-process iframe): attach to it.
    await cdp.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, s);

    const origin = `http://127.0.0.1:${server.address().port}`;
    // The shell opens the editor with ?theme=dark|light when its theme is not "system". With a
    // blocked storage that used to abort the bundle at top level (connection time-out).
    await cdp.send("Page.navigate", { url: `${origin}/harness.html?theme=dark` }, s);
    const connected = await waitFor(() => evaluate(cdp, s, "window.hwp ? Promise.race([hwp.connected.then((m) => m.capabilities), new Promise((resolve) => setTimeout(() => resolve(null), 2000))]) : null"), "embed connection");
    log(`connected, capabilities: ${connected.join(", ")}`);
    for (const forbidden of ["plugin-loader-v1", "hwpctrl-v1"]) {
      if (connected.includes(forbidden)) problems.push(`capability ${forbidden} must not be advertised`);
    }
    if (!connected.includes("blank-document-v1")) problems.push("capability blank-document-v1 missing");
    await waitFor(() => evaluate(cdp, s, "hwp.call('ready')"), "studio ready", 60000);

    // The editor frame has an opaque origin: its DOM is only reachable through the frame's own
    // execution context (never `contentDocument`), and from inside it the parent is out of reach.
    const { frameTree } = await cdp.send("Page.getFrameTree", {}, s);
    const frameId = frameTree.childFrames?.[0]?.frame.id;
    const inFrame = async (expression) => {
      if (frameSessions.length > 0) return evaluate(cdp, frameSessions[0], expression);
      return evaluate(cdp, s, expression, mainWorlds.get(frameId));
    };
    await waitFor(() => frameSessions.length > 0 || mainWorlds.has(frameId), "editor frame context");
    if (frameSessions.length > 0) await cdp.send("Runtime.enable", {}, frameSessions[0]);
    const probe = await inFrame(ISOLATION_PROBE);
    log(`isolation probe: ${JSON.stringify(probe)}`);
    if (probe.origin !== "null") problems.push(`the editor frame must have an opaque origin, got ${probe.origin}`);
    for (const name of ["parentDocument", "parentTauri", "topLocation"]) {
      if (probe[name] !== "SecurityError") problems.push(`${name} must be blocked for the editor frame, got ${probe[name]}`);
    }

    // Storage is unreachable in an opaque origin; the editor's settings must still work (memory) and
    // the theme must apply from the URL and from the shell context without an uncaught error.
    const storageProbe = await inFrame(STORAGE_PROBE);
    log(`storage probe: ${JSON.stringify(storageProbe)}`);
    if (storageProbe.roundTrip !== "ok") problems.push(`localStorage must work in memory, got ${storageProbe.roundTrip}`);
    if (storageProbe.indexedDB !== "undefined") problems.push(`indexedDB must be undefined, got ${storageProbe.indexedDB}`);
    if (storageProbe.themeFromUrl !== "dark") problems.push(`?theme=dark must apply at boot, got ${storageProbe.themeFromUrl}`);
    const applied = await evaluate(cdp, s, "hwp.call('setShellContext', { theme: 'light', recents: [], pdfExport: false })");
    if (applied?.applied !== true) problems.push(`setShellContext must apply the theme, got ${JSON.stringify(applied)}`);
    const themeAfter = await inFrame("document.documentElement.dataset.themeMode");
    if (themeAfter !== "light") problems.push(`setShellContext({theme:'light'}) must switch the theme, got ${themeAfter}`);
    const saved = await inFrame(`JSON.parse(localStorage.getItem('rhwp-settings') || '{}').theme?.mode ?? null`);
    if (saved !== "light") problems.push(`the theme choice must be saved to the settings store, got ${saved}`);

    const frameBox = () => evaluate(cdp, s, "(() => { const r = document.getElementById('studio').getBoundingClientRect(); return { x: r.left, y: r.top }; })()");
    const rectOf = async (selector) => {
      const [box, r] = [await frameBox(), await inFrame(frameRectExpr(selector))];
      return { x: box.x + r.x, y: box.y + r.y, w: r.w, h: r.h };
    };

    // Installed fonts: the editor lists them through the shell, reads the face the document names
    // (once) and draws with it. The editor never sees a path, only the opaque id above.
    const hostFonts = connected.includes("host-fonts-v1") && fs.existsSync(HOST_FONT_FILE);
    if (!connected.includes("host-fonts-v1")) problems.push("capability host-fonts-v1 missing");
    if (hostFonts) {
      const enabled = await evaluate(cdp, s, "hwp.call('enableHostFonts')");
      if (enabled?.enabled !== true) problems.push(`enableHostFonts must answer enabled, got ${JSON.stringify(enabled)}`);
    }
    const created = await evaluate(cdp, s, "hwp.call('createBlankDocument')");
    log(`blank document created, pages: ${created.pageCount}`);
    await waitFor(() => inFrame("document.querySelectorAll('canvas').length > 0"), "page canvas");
    await sleep(800);

    if (hostFonts) {
      // Canvas2D-only hwp2x studio (PD-1095) fetches the host font catalog once via shell_fonts
      // list and draws with the bundled OFL fonts verified below.
      await waitFor(() => evaluate(cdp, s, "hwp.fontLog.includes('list')"), "the editor to request the host font list", 15000)
        .catch(() => problems.push("the editor never requested the host font list"));
      const fontLog = await evaluate(cdp, s, "hwp.fontLog");
      log(`host font requests: ${fontLog.join(", ")}`);
      if (fontLog.filter((entry) => entry === "list").length !== 1) problems.push(`the font list must be asked once, got ${fontLog.join(", ")}`);
    }

    // Real input: click into the first page, type Korean text.
    const page = await rectOf("#scroll-container canvas");
    await click(cdp, s, page.x + page.w / 2, page.y + 160);
    await sleep(300);
    await cdp.send("Input.insertText", { text: TYPED_TEXT }, s);
    await sleep(500);

    // Select the first SELECTED_CHARS characters: Home, Shift+Right x N.
    await key(cdp, s, "Home", "Home", 36);
    for (let i = 0; i < SELECTED_CHARS; i++) await key(cdp, s, "ArrowRight", "ArrowRight", 39, 8);
    await sleep(300);

    // Font size 20 through the toolbar input (select the field, type, Enter).
    const input = await rectOf("#font-size");
    await click(cdp, s, input.x + input.w / 2, input.y + input.h / 2, 3);
    await cdp.send("Input.insertText", { text: String(BIG_PT) }, s);
    await key(cdp, s, "Enter", "Enter", 13);
    await sleep(600);

    const exported = await evaluate(cdp, s, "hwp.exportBase64()");
    const bytes = Buffer.from(exported, "base64");
    log(`exportHwp: ${bytes.length} bytes`);

    const first = readParagraphShapes(wasm, bytes);
    log(`reloaded text: ${JSON.stringify(first.text)}`);
    if (first.text !== TYPED_TEXT) problems.push(`text mismatch: ${JSON.stringify(first.text)}`);
    const big = BIG_PT * 100;
    const head = first.sizes.slice(0, SELECTED_CHARS);
    const tail = first.sizes.slice(SELECTED_CHARS);
    if (!head.every((v) => v === big)) problems.push(`selected characters are not ${BIG_PT}pt: ${head.join(",")}`);
    if (tail.length === 0 || new Set(tail).size !== 1 || tail[0] === big) problems.push(`unselected characters changed: ${tail.join(",")}`);
    log(`font sizes (1/100 pt): selected ${head.join(",")} | rest ${[...new Set(tail)].join(",")}`);

    // Reload the exported bytes in the editor itself and export again: shapes must be identical.
    await evaluate(cdp, s, `hwp.loadBase64(${JSON.stringify(exported)}, 'harness.hwp')`);
    await sleep(500);
    const again = readParagraphShapes(wasm, Buffer.from(await evaluate(cdp, s, "hwp.exportBase64()"), "base64"));
    if (JSON.stringify(again.sizes) !== JSON.stringify(first.sizes) || again.text !== first.text) {
      problems.push("character shapes differ after reloading the exported bytes in the editor");
    }

    const loadedFonts = await inFrame(
      "[...new Set([...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family.replaceAll(String.fromCharCode(34), '')))]",
    );
    log(`bundled fonts loaded: ${loadedFonts.join(", ") || "(none)"}`);
    if (loadedFonts.length === 0) problems.push("no bundled font was loaded through the FontFace API");

    const foreign = requests.filter((url) => !url.startsWith(origin) && !url.startsWith("data:") && !url.startsWith("blob:") && url !== "about:blank");
    if (foreign.length > 0) problems.push(`non-local requests: ${foreign.slice(0, 5).join(", ")}`);
    log(`requests: ${requests.length}, all local: ${foreign.length === 0}`);
  } finally {
    try { cdp?.close(); } catch { /* noop */ }
    try { await stopChildProcess(started?.chrome?.child, { timeoutMs: 2500, processGroup: true }); } catch { /* noop */ }
    try { await closeUiServer(server); } catch { /* noop */ }
    try { await stopChildProcess(engineProc, { timeoutMs: 2500, processGroup: true }); } catch { /* noop */ }
    try { await closeNativeHwpEngine(); } catch { /* noop */ }
    if (started) {
      if (keepProfile) log(`temporary profile kept: ${started.profile}`);
      else removeProfile(started.profile, log);
    }
  }
  return problems;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let options;
  try {
    options = parseHarnessArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`${err instanceof Error ? err.message : String(err)}\nusage: node scripts/hwp-studio-harness.mjs [--keep-profile]`);
    process.exit(2);
  }
  const watchdog = setTimeout(() => {
    console.error('hwp-studio harness timed out');
    process.exit(1);
  }, 180000);
  watchdog.unref();
  try {
    const problems = await runHarness({ keepProfile: options.keepProfile });
    if (problems.length > 0) {
      console.error("hwp-studio harness failed:");
      for (const p of problems) console.error(`  - ${p}`);
      process.exit(1);
    }
    console.log("hwp-studio harness passed.");
    process.exit(0);
  } catch (err) {
    console.error(err instanceof Error ? err.stack : String(err));
    process.exit(1);
  }
}
