// Persistent background worker that hosts ONE `consorsoffice-app --serve <port>` process
// and bridges synchronous `POST /api/ipc` (`command: "hwp_session"`) calls from Node tests
// via `SharedArrayBuffer` + `Atomics.notify` + `MessagePort`.
import { spawn } from "node:child_process";
import net from "node:net";
import { workerData } from "node:worker_threads";
import { stopChildProcess } from "../bench-webui-support.mjs";

// Shared Int32Array layout (kept in sync with scripts/test-support/native-hwp-client.mjs).
const SEQ_SLOT = 0;
const STATE_SLOT = 1;
const PID_SLOT = 2;
const SHUTDOWN_SLOT = 3;

const STATE_REPLY_READY = 1;
const STATE_WORKER_ERROR = 2;
const STATE_SHUTDOWN_DONE = 3;

const STARTUP_DEADLINE_MS = 20_000;
const READINESS_FETCH_TIMEOUT_MS = 2_000;
const IPC_FETCH_TIMEOUT_MS = 45_000;
const STOP_TIMEOUT_MS = 1_500;
const POLL_INTERVAL_MS = 30;

const { appPath, signalBuf, port } = workerData;
const ctrl = new Int32Array(signalBuf);

let serverPort = 0;
let child = null;
let shuttingDown = false;
let cleanupPromise = null;
let opQueue = Promise.resolve();

function isShuttingDown() {
  return shuttingDown || Atomics.load(ctrl, SHUTDOWN_SLOT) !== 0;
}

function isChildAlive(proc) {
  return Boolean(proc && proc.exitCode === null && proc.signalCode === null);
}

function signalProcessGroupSync(pid, sig) {
  if (!Number.isInteger(pid) || pid <= 0) return;
  if (process.platform !== "win32") {
    try {
      process.kill(-pid, sig);
      return;
    } catch {
      // Fall back to direct PID if child is not a process group leader.
    }
  }
  try {
    process.kill(pid, sig);
  } catch {
    // Already exited or inaccessible.
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const addr = probe.address();
      const bound = typeof addr === "object" && addr ? addr.port : 0;
      probe.close((err) => (err ? reject(err) : resolve(bound)));
    });
  });
}

function publish(msg, state = STATE_REPLY_READY) {
  try {
    port.postMessage(msg);
  } catch {
    // Main port may already be closed during teardown.
  }
  Atomics.store(ctrl, STATE_SLOT, state);
  Atomics.add(ctrl, SEQ_SLOT, 1);
  Atomics.notify(ctrl, SEQ_SLOT, 1);
}

async function stopCurrentChild() {
  const proc = child;
  child = null;
  serverPort = 0;
  if (proc) {
    await stopChildProcess(proc, { timeoutMs: STOP_TIMEOUT_MS, processGroup: true });
  }
  Atomics.store(ctrl, PID_SLOT, 0);
}

function cleanupAndExit(exitCode = 0, ackMsg = null) {
  if (cleanupPromise) return cleanupPromise;
  shuttingDown = true;
  Atomics.store(ctrl, SHUTDOWN_SLOT, 1);
  cleanupPromise = (async () => {
    try {
      await stopCurrentChild();
    } catch {
      // Best-effort teardown; fall back to direct sync signal in exit handler if needed.
    }
    if (ackMsg) {
      publish(ackMsg, STATE_SHUTDOWN_DONE);
    } else {
      Atomics.store(ctrl, STATE_SLOT, STATE_SHUTDOWN_DONE);
      Atomics.add(ctrl, SEQ_SLOT, 1);
      Atomics.notify(ctrl, SEQ_SLOT, 1);
    }
    try {
      port.close();
    } catch {
      /* noop */
    }
    process.exit(exitCode);
  })();
  return cleanupPromise;
}

async function ensureServer() {
  if (isShuttingDown()) {
    throw new Error("native-hwp-worker is shutting down");
  }
  if (serverPort > 0 && isChildAlive(child)) return serverPort;
  if (child) {
    await stopCurrentChild();
  }
  const bound = await freePort();
  if (isShuttingDown()) {
    throw new Error("native-hwp-worker is shutting down");
  }

  let spawnError = null;
  const spawned = spawn(appPath, ["--serve", String(bound)], {
    stdio: "ignore",
    detached: process.platform !== "win32",
  });
  spawned.once("error", (err) => {
    spawnError = err;
  });
  spawned.once("exit", () => {
    if (child === spawned) {
      Atomics.store(ctrl, PID_SLOT, 0);
    }
  });
  child = spawned;
  Atomics.store(ctrl, PID_SLOT, spawned.pid ?? 0);

  const deadline = Date.now() + STARTUP_DEADLINE_MS;
  while (Date.now() < deadline) {
    if (isShuttingDown()) {
      await stopCurrentChild();
      throw new Error("native-hwp-worker shut down during startup");
    }
    if (spawnError) {
      await stopCurrentChild();
      throw new Error(`consorsoffice-app failed to spawn: ${spawnError.message}`);
    }
    if (!isChildAlive(spawned)) {
      const code = spawned.exitCode ?? spawned.signalCode;
      await stopCurrentChild();
      throw new Error(`consorsoffice-app exited early with code ${code}`);
    }
    try {
      const remaining = Math.max(100, deadline - Date.now());
      const res = await fetch(`http://127.0.0.1:${bound}/`, {
        signal: AbortSignal.timeout(Math.min(READINESS_FETCH_TIMEOUT_MS, remaining)),
      });
      await res.body?.cancel().catch(() => {});
      if (res.ok) {
        if (isShuttingDown()) {
          await stopCurrentChild();
          throw new Error("native-hwp-worker shut down during startup");
        }
        serverPort = bound;
        return bound;
      }
    } catch {
      /* waiting for listen */
    }
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
  }
  await stopCurrentChild();
  throw new Error("consorsoffice-app --serve did not start in time");
}

async function handleIpcRequest(req) {
  const reqId = req?.id;
  if (isShuttingDown()) {
    publish({ ok: false, id: reqId, error: "native-hwp-worker is shutting down" }, STATE_WORKER_ERROR);
    return;
  }
  try {
    const p = await ensureServer();
    const res = await fetch(`http://127.0.0.1:${p}/api/ipc`, {
      method: "POST",
      headers: {
        "X-ConsorsOffice-Ipc": "1",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        command: "hwp_session",
        payload: JSON.stringify(req.payload),
      }),
      signal: AbortSignal.timeout(IPC_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      publish({ ok: false, id: reqId, error: `HTTP ${res.status}` });
      return;
    }
    const envelope = await res.json();
    const parsed = typeof envelope.result === "string" ? JSON.parse(envelope.result) : envelope;
    if (parsed && parsed.ok === true) {
      publish({ ok: true, id: reqId, response: parsed });
    } else {
      let msg = parsed?.error || envelope?.error || `hwp_session ${req.payload?.op} failed`;
      if (parsed?.passwordRequired && !/PasswordRequired/i.test(msg)) msg = `PasswordRequired: ${msg}`;
      if (parsed?.wrongPassword && !/WrongPassword/i.test(msg)) msg = `WrongPassword: ${msg}`;
      publish({
        ok: false,
        id: reqId,
        error: msg,
        response: parsed,
      });
    }
  } catch (err) {
    if (isShuttingDown()) return;
    publish({ ok: false, id: reqId, error: err instanceof Error ? err.message : String(err) });
  }
}

port.on("message", (req) => {
  if (req && req.shutdown) {
    void cleanupAndExit(0, { ok: true, id: req.id, shutdown: true });
    return;
  }
  opQueue = opQueue.then(() => handleIpcRequest(req));
});

port.on("close", () => {
  if (!cleanupPromise) {
    void cleanupAndExit(0);
  }
});

process.on("uncaughtException", (err) => {
  const msg = err instanceof Error ? err.message : String(err);
  publish({ ok: false, error: `native-hwp-worker uncaughtException: ${msg}` }, STATE_WORKER_ERROR);
  void cleanupAndExit(1);
});

process.on("unhandledRejection", (err) => {
  const msg = err instanceof Error ? err.message : String(err);
  publish({ ok: false, error: `native-hwp-worker unhandledRejection: ${msg}` }, STATE_WORKER_ERROR);
  void cleanupAndExit(1);
});

process.on("exit", () => {
  const pid = Atomics.load(ctrl, PID_SLOT) || child?.pid || 0;
  if (pid > 0 && isChildAlive(child)) {
    signalProcessGroupSync(pid, "SIGKILL");
  }
});

// Signal worker ready through the serialized operation queue so shutdown cannot race boot.
opQueue = opQueue.then(async () => {
  try {
    await ensureServer();
    if (!isShuttingDown()) {
      publish({ ok: true, boot: true, ready: true, pid: child?.pid ?? 0 });
    }
  } catch (err) {
    if (!isShuttingDown()) {
      publish(
        { ok: false, boot: true, error: err instanceof Error ? err.message : String(err) },
        STATE_WORKER_ERROR,
      );
    }
  }
});
