#!/usr/bin/env node
/**
 * Windows GUI blackbox smoke through msedgedriver and the real WebView2 runtime:
 * launch the desktop executable with a fixture, wait for the editor, click into the page, type a
 * marker, save in place, close, reopen the same file and confirm the app loads it again.
 *
 * The saved bytes are read back with the native HWP engine to prove the edit reached disk.
 * The desktop binary is launched directly with the fixture path and an isolated WebView2 remote
 * debugging port (`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=<port>`), and
 * msedgedriver attaches via `browserName: "webview2"` and `ms:edgeOptions.debuggerAddress`. The
 * driver must match the WebView2 Runtime version (first three parts).
 *
 * Usage: node scripts/windows-gui-smoke.mjs --app <ConsorsOffice.exe> --driver <msedgedriver.exe>
 *   --webview2-version <x.y.z.w> [--debug-port <port>] [--fixture <file>] [--capture-dir <dir>] [--require-lowered]
 */
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { closeNativeHwpEngine, loadNativeHwpEngine } from "./test-support/native-hwp-client.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_FIXTURE = path.join(REPO, "fixtures/real-corpus/hwp/hwp-005.hwp");
export const EDIT_MARKER = "winsmoke2026";
export const FAILURE_JSON_NAME = "windows-gui-smoke-failure.json";
export const FAILURE_PNG_NAME = "windows-gui-smoke-failure.png";
const ELEMENT_KEY = "element-6066-11e4-a52e-4f735466cecf";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let currentRun = null;

function withTimeout(promise, timeoutMs) {
  let timer = null;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

export function parseDriverVersion(text) {
  const match = /\b(\d+\.\d+\.\d+\.\d+)\b/.exec(String(text ?? ""));
  return match ? match[1] : null;
}

export function versionPrefix(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:\.\d+)?$/.exec(String(version ?? "").trim());
  return match ? `${match[1]}.${match[2]}.${match[3]}` : null;
}

export function versionsCompatible(driverVersion, webview2Version) {
  const driver = versionPrefix(driverVersion);
  const runtime = versionPrefix(webview2Version);
  return Boolean(driver && runtime && driver === runtime);
}

export function parseArgs(argv) {
  const out = {
    app: "",
    driver: "",
    webview2Version: "",
    debugPort: 0,
    fixture: DEFAULT_FIXTURE,
    captureDir: "",
    requireLowered: false,
  };
  const take = (index, name) => {
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`missing value for ${name}`);
    return value;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--app") out.app = take(i++, arg);
    else if (arg === "--driver") out.driver = take(i++, arg);
    else if (arg === "--webview2-version") out.webview2Version = take(i++, arg);
    else if (arg === "--debug-port") {
      const parsed = Number.parseInt(take(i++, arg), 10);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
        throw new Error(`invalid --debug-port: ${argv[i]}`);
      }
      out.debugPort = parsed;
    } else if (arg === "--fixture") out.fixture = path.resolve(take(i++, arg));
    else if (arg === "--capture-dir") out.captureDir = path.resolve(take(i++, arg));
    else if (arg === "--require-lowered") out.requireLowered = true;
    else throw new Error(`unknown option: ${arg}`);
  }
  return out;
}

async function loadVendoredWasm() {
  return loadNativeHwpEngine();
}

/** All top-level paragraph text of a saved HWP file, read with the vendored engine WASM. */
export async function readDocumentText(bytes) {
  const wasm = await loadVendoredWasm();
  const doc = new wasm.HwpDocument(new Uint8Array(bytes));
  try {
    const parts = [];
    const sections = doc.sectionCount();
    for (let section = 0; section < sections; section += 1) {
      const paragraphs = doc.paragraphCount(section);
      for (let paragraph = 0; paragraph < paragraphs; paragraph += 1) {
        const length = doc.paragraphLength(section, paragraph);
        if (length > 0) parts.push(doc.getTextRange(section, paragraph, 0, length));
      }
    }
    return parts.join("\n");
  } finally {
    doc.free();
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

async function waitFor(check, label, timeoutMs = 60000, intervalMs = 250) {
  const started = Date.now();
  let lastError = null;
  for (;;) {
    try {
      const value = await check();
      if (value) return value;
      lastError = null;
    } catch (err) {
      lastError = err;
      if (err?.fatal) throw err;
    }
    if (Date.now() - started > timeoutMs) {
      throw new Error(`timed out after ${timeoutMs}ms waiting for ${label}${lastError ? ` (${lastError.message})` : ""}`);
    }
    await sleep(intervalMs);
  }
}

async function wdRequest(baseUrl, method, endpoint, body) {
  const response = await fetch(`${baseUrl}${endpoint}`, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json; charset=utf-8" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = null;
  }
  if (!response.ok) {
    const error = parsed?.value ?? {};
    const failure = new Error(`${method} ${endpoint} failed (${response.status}): ${error.error || "unknown error"} ${error.message || text}`);
    failure.status = response.status;
    throw failure;
  }
  return parsed?.value;
}

class Session {
  constructor(baseUrl, sessionId, getDriverOutput) {
    this.baseUrl = baseUrl;
    this.id = sessionId;
    this.getDriverOutput = getDriverOutput;
  }

  command(method, endpoint, body) {
    return wdRequest(this.baseUrl, method, `/session/${this.id}${endpoint}`, body);
  }

  execute(script, args = []) {
    return this.command("POST", "/execute/sync", { script, args });
  }

  async find(using, value) {
    const element = await this.command("POST", "/element", { using, value });
    const id = element?.[ELEMENT_KEY] ?? element?.ELEMENT;
    if (!id) throw new Error(`element not found: ${value}`);
    return id;
  }

  async findOptional(using, value) {
    try {
      return await this.find(using, value);
    } catch (err) {
      if (err.status === 404 || /no such element/i.test(err.message)) return null;
      throw err;
    }
  }

  click(elementId) {
    return this.command("POST", `/element/${elementId}/click`, {});
  }

  sendKeys(elementId, text) {
    return this.command("POST", `/element/${elementId}/value`, { text, value: Array.from(text) });
  }

  switchFrame(elementId) {
    return this.command("POST", "/frame", { id: elementId ? { [ELEMENT_KEY]: elementId } : null });
  }

  actions(actions) {
    return this.command("POST", "/actions", { actions });
  }

  async screenshot() {
    return this.command("GET", "/screenshot");
  }

  quit() {
    return this.command("DELETE", "");
  }
}

function isProcessRunning(imageName) {
  if (process.platform !== "win32") return false;
  const result = spawnSync("tasklist.exe", ["/FI", `IMAGENAME eq ${imageName}`, "/NH"], { encoding: "utf8" });
  return String(result.stdout ?? "").toLowerCase().split(/\r?\n/).some((line) => line.trim().startsWith(imageName.toLowerCase()));
}

async function ensureAppStopped(appPath) {
  if (process.platform !== "win32") return;
  const imageName = path.basename(appPath);
  for (let i = 0; i < 20; i += 1) {
    if (!isProcessRunning(imageName)) return;
    await sleep(250);
  }
  spawnSync("taskkill.exe", ["/IM", imageName, "/T", "/F"], { stdio: "ignore" });
  await sleep(500);
}

async function startSession({ driverPath, appPath, fixturePath, debugPort: requestedDebugPort = 0, log }) {
  const port = await freePort();
  const debugPort = requestedDebugPort > 0 ? requestedDebugPort : await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const debugBaseUrl = `http://127.0.0.1:${debugPort}`;
  const extraBrowserArgs = [
    process.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS,
    `--remote-debugging-port=${debugPort}`,
  ]
    .filter(Boolean)
    .join(" ");
  const appProc = spawn(appPath, [fixturePath], {
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: extraBrowserArgs,
    },
  });
  let appOutput = "";
  let appExited = false;
  let appExitCode = null;
  appProc.stdout.on("data", (chunk) => { appOutput += chunk.toString(); });
  appProc.stderr.on("data", (chunk) => { appOutput += chunk.toString(); });
  appProc.on("exit", (code) => {
    appExited = true;
    appExitCode = code;
  });

  const driver = spawn(driverPath, [`--port=${port}`, "--verbose"], { stdio: ["ignore", "pipe", "pipe"] });
  let driverOutput = "";
  let exited = false;
  let exitCode = null;
  driver.stdout.on("data", (chunk) => { driverOutput += chunk.toString(); });
  driver.stderr.on("data", (chunk) => { driverOutput += chunk.toString(); });
  driver.on("exit", (code) => {
    exited = true;
    exitCode = code;
  });

  try {
    await waitFor(async () => {
      if (appExited) {
        const failure = new Error(`app exited early with code ${appExitCode}: ${appOutput.slice(-2000)}`);
        failure.fatal = true;
        throw failure;
      }
      try {
        const response = await fetch(`${debugBaseUrl}/json/version`);
        if (!response.ok) return null;
        return await response.json();
      } catch {
        return null;
      }
    }, "WebView2 remote debugging endpoint to become ready", 60000);

    await waitFor(async () => {
      if (exited) {
        const failure = new Error(`msedgedriver exited with code ${exitCode}: ${driverOutput.slice(-2000)}`);
        failure.fatal = true;
        throw failure;
      }
      try {
        const response = await fetch(`${baseUrl}/status`);
        if (!response.ok) return null;
        const body = await response.json();
        return body?.value?.ready === true ? true : null;
      } catch {
        return null;
      }
    }, "msedgedriver to accept WebDriver sessions", 30000);

    const created = await wdRequest(baseUrl, "POST", "/session", {
      capabilities: {
        alwaysMatch: {
          browserName: "webview2",
          "ms:edgeOptions": {
            debuggerAddress: `127.0.0.1:${debugPort}`,
          },
        },
      },
    });
    const sessionId = created?.sessionId;
    if (!sessionId) throw new Error("msedgedriver did not return a session id");
    const session = new Session(baseUrl, sessionId, () => driverOutput);
    await wdRequest(baseUrl, "POST", `/session/${sessionId}/timeouts`, { script: 30000, pageLoad: 120000, implicit: 0 });
    log(`session ${sessionId.slice(0, 8)} opened for ${path.basename(fixturePath)} (driver ${created.capabilities?.msedge?.msedgedriverVersion || "unknown"})`);
    return {
      session,
      driverOutput: () => driverOutput,
      async close() {
        try { await session.quit(); } catch { /* the driver may already be gone */ }
        try { driver.kill(); } catch { /* already exited */ }
        try { appProc.kill(); } catch { /* already exited */ }
        await sleep(500);
        await ensureAppStopped(appPath);
      },
    };
  } catch (err) {
    try { driver.kill(); } catch { /* already exited */ }
    try { appProc.kill(); } catch { /* already exited */ }
    await ensureAppStopped(appPath);
    err.driverOutput = [driverOutput, appOutput ? `--- app output ---\n${appOutput}` : ""]
      .filter(Boolean)
      .join("\n")
      .slice(-4000);
    throw err;
  }
}

async function snapshot(session) {
  return session.execute(`
    const overlay = document.querySelector(".hwp-host-status");
    return {
      title: document.title || "",
      feedback: document.getElementById("status-command-feedback")?.textContent || "",
      frame: Boolean(document.getElementById("hwp-frame")),
      overlayHidden: overlay ? overlay.hidden === true : null,
      overlayText: document.querySelector(".hwp-host-status-text")?.textContent || "",
    };
  `);
}

async function waitForDocumentOpened(session, fixtureName) {
  return waitFor(async () => {
    const state = await snapshot(session);
    if (/파일 열기 실패|연결 실패/.test(state.feedback)) {
      const failure = new Error(`the app failed to open ${fixtureName}: ${state.feedback}`);
      failure.fatal = true;
      throw failure;
    }
    if (state.frame && state.overlayHidden === true && state.feedback.includes("열기 완료") && state.feedback.includes(fixtureName)) {
      return state;
    }
    return null;
  }, `the document window to open ${fixtureName}`, 120000);
}

async function editDocument(session, marker) {
  const frame = await waitFor(() => session.findOptional("css selector", "#hwp-frame"), "the embedded HWP editor frame");
  await session.switchFrame(frame);
  try {
    const canvas = await waitFor(() => session.findOptional("css selector", "#scroll-container canvas"), "the HWP page canvas");
    await session.click(canvas);
    await session.actions([
      {
        type: "key",
        id: "keyboard",
        actions: [
          { type: "keyDown", value: "\uE009" },
          { type: "keyDown", value: "\uE010" },
          { type: "keyUp", value: "\uE010" },
          { type: "keyUp", value: "\uE009" },
        ],
      },
    ]);
    const input = await waitFor(
      () => session.findOptional("css selector", 'textarea[aria-label="문서 편집 입력"]'),
      "the editor typing target",
    );
    await session.sendKeys(input, marker);
  } finally {
    await session.switchFrame(null);
  }
}

async function saveDocument(session) {
  const quickSaveVisible = await session.execute(`
    const button = document.getElementById("eo-quick-save");
    if (!button) return false;
    const rect = button.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && getComputedStyle(button).visibility !== "hidden";
  `);
  if (quickSaveVisible) {
    const saveButton = await waitFor(() => session.findOptional("css selector", "#eo-quick-save"), "the save toolbar button");
    await session.click(saveButton);
  } else {
    const frame = await waitFor(() => session.findOptional("css selector", "#hwp-frame"), "the embedded HWP editor frame");
    await session.switchFrame(frame);
    try {
      const fileMenu = await waitFor(
        () => session.findOptional("css selector", '#menu-bar .menu-item[data-menu="file"] .menu-title'),
        "the HWP editor File menu",
      );
      await session.click(fileMenu);
      const saveItem = await waitFor(async () => {
        const visible = await session.execute(`
          const item = document.querySelector('#menu-bar .md-item[data-shell-cmd="save"]');
          if (!item) return false;
          const rect = item.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0 && getComputedStyle(item).visibility !== "hidden";
        `);
        if (!visible) return null;
        return session.findOptional("css selector", '#menu-bar .md-item[data-shell-cmd="save"]');
      }, "the HWP editor Save menu item");
      await session.click(saveItem);
    } finally {
      await session.switchFrame(null);
    }
  }
  return waitFor(async () => {
    const feedback = await session.execute('return document.getElementById("status-command-feedback")?.textContent || "";');
    if (feedback.includes("문서 저장 실패")) {
      const failure = new Error(`the app failed to save the document: ${feedback}`);
      failure.fatal = true;
      throw failure;
    }
    return feedback.includes("문서 저장 완료") ? feedback : null;
  }, "the document save to finish", 90000);
}

async function captureFailure(session, options, error) {
  if (!options.captureDir) return;
  fs.mkdirSync(options.captureDir, { recursive: true });
  const state = session ? await withTimeout(snapshot(session), 5000).catch(() => null) : null;
  const shot = session ? await withTimeout(session.screenshot(), 5000).catch(() => null) : null;
  if (shot) fs.writeFileSync(path.join(options.captureDir, FAILURE_PNG_NAME), Buffer.from(shot, "base64"));
  const details = {
    error: error.message,
    state,
    driverOutput: session?.getDriverOutput?.().slice(-8000) || "",
    app: options.app ?? "",
    driver: options.driver ?? "",
    webview2Version: options.webview2Version ?? "",
    fixture: options.fixture ?? "",
  };
  fs.writeFileSync(path.join(options.captureDir, FAILURE_JSON_NAME), JSON.stringify(details, null, 2));
}

export async function run(options, log = console.log) {
  let active = null;
  let workDir = null;
  currentRun = { options, getSession: () => active?.session ?? null };
  try {
    if (options.requireLowered && process.env.EO_WINDOWS_GUI_SMOKE_LOWERED !== "1") {
      throw new Error("this smoke must run under the restricted-token launcher (run-windows-gui-smoke.ps1)");
    }
    if (!options.app || !fs.existsSync(options.app)) throw new Error(`app binary not found: ${options.app}`);
    if (!options.driver || !fs.existsSync(options.driver)) throw new Error(`msedgedriver not found: ${options.driver}`);
    if (!fs.existsSync(options.fixture)) throw new Error(`fixture not found: ${options.fixture}`);
    if (!versionPrefix(options.webview2Version)) throw new Error(`invalid --webview2-version: ${options.webview2Version}`);

    const versionResult = spawnSync(options.driver, ["--version"], { encoding: "utf8" });
    if (versionResult.status !== 0) {
      throw new Error(`msedgedriver --version failed: ${versionResult.stderr || versionResult.stdout || versionResult.error}`);
    }
    const driverVersion = parseDriverVersion(versionResult.stdout);
    if (!driverVersion) throw new Error(`could not parse msedgedriver version from: ${versionResult.stdout}`);
    if (!versionsCompatible(driverVersion, options.webview2Version)) {
      throw new Error(`msedgedriver ${driverVersion} does not match WebView2 Runtime ${options.webview2Version} (first three parts must match)`);
    }
    log(`WebView2 Runtime ${options.webview2Version}; msedgedriver ${driverVersion}`);

    workDir = fs.mkdtempSync(path.join(os.tmpdir(), "eo-windows-gui-smoke-"));
    const fixtureCopy = path.join(workDir, path.basename(options.fixture));
    fs.copyFileSync(options.fixture, fixtureCopy);
    const beforeBytes = fs.readFileSync(fixtureCopy);
    const beforeText = await readDocumentText(beforeBytes);
    if (beforeText.includes(EDIT_MARKER)) throw new Error("the fixture already contains the edit marker");
    const fixtureName = path.basename(fixtureCopy);

    log("opening the fixture through WebView2 (first session)");
    const first = await startSession({ driverPath: options.driver, appPath: options.app, fixturePath: fixtureCopy, debugPort: options.debugPort, log });
    active = first;
    await waitForDocumentOpened(first.session, fixtureName);
    await editDocument(first.session, EDIT_MARKER);
    const saved = await saveDocument(first.session);
    log(`save reported: ${saved}`);
    await first.close();
    active = null;

    const savedBytes = fs.readFileSync(fixtureCopy);
    if (Buffer.compare(beforeBytes, savedBytes) === 0) throw new Error("save did not change the fixture file on disk");
    const savedText = await readDocumentText(savedBytes);
    if (!savedText.includes(EDIT_MARKER)) throw new Error(`the saved document does not contain the typed marker (${EDIT_MARKER})`);
    log(`saved document contains the marker (${savedBytes.length} bytes, was ${beforeBytes.length})`);

    log("reopening the saved fixture through WebView2 (second session)");
    const second = await startSession({ driverPath: options.driver, appPath: options.app, fixturePath: fixtureCopy, debugPort: options.debugPort, log });
    active = second;
    const reopened = await waitForDocumentOpened(second.session, fixtureName);
    await second.close();
    active = null;

    const reopenedBytes = fs.readFileSync(fixtureCopy);
    if (Buffer.compare(savedBytes, reopenedBytes) !== 0) throw new Error("reopening changed the saved fixture bytes");
    const reopenedText = await readDocumentText(reopenedBytes);
    if (!reopenedText.includes(EDIT_MARKER)) throw new Error("the reopened document lost the typed marker");
    log(`reopened title="${reopened.title}" feedback="${reopened.feedback}"`);
    log("Windows GUI smoke passed (open, edit, save, reopen).");
  } catch (err) {
    await captureFailure(active?.session ?? null, options, err);
    throw err;
  } finally {
    currentRun = null;
    if (active) {
      try { await active.close(); } catch { /* best effort */ }
    }
    try { await closeNativeHwpEngine(); } catch { /* best effort */ }
    if (workDir) fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const watchdog = setTimeout(async () => {
    const error = new Error("windows-gui-smoke: timed out");
    const state = currentRun;
    try {
      if (state) await captureFailure(state.getSession(), state.options, error);
    } catch { /* best effort before failing the run */ }
    try { await closeNativeHwpEngine(); } catch { /* best effort before exiting */ }
    console.error(error.message);
    process.exit(1);
  }, 240000);
  try {
    const options = parseArgs(process.argv.slice(2));
    await run(options);
    clearTimeout(watchdog);
    process.exit(0);
  } catch (err) {
    clearTimeout(watchdog);
    console.error(err instanceof Error ? err.stack || err.message : String(err));
    if (err?.driverOutput) console.error(err.driverOutput);
    process.exit(1);
  }
}
