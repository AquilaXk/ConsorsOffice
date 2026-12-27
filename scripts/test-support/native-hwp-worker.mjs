// Persistent background worker that hosts ONE `consorsoffice-app --serve <port>` process
// and bridges synchronous `POST /api/ipc` (`command: "hwp_session"`) calls from Node tests
// via `SharedArrayBuffer` + `Atomics.notify` + `MessagePort`.
import { spawn } from "node:child_process";
import net from "node:net";
import { workerData } from "node:worker_threads";

const { appPath, signalBuf, port } = workerData;
const signal = new Int32Array(signalBuf);

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port: bound } = probe.address();
      probe.close(() => resolve(bound));
    });
  });
}

let serverPort = 0;
let child = null;

async function ensureServer() {
  if (serverPort > 0 && child && child.exitCode === null) return serverPort;
  const bound = await freePort();
  child = spawn(appPath, ["--serve", String(bound)], { stdio: "ignore" });
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`consorsoffice-app exited early with code ${child.exitCode}`);
    }
    try {
      const res = await fetch(`http://127.0.0.1:${bound}/`);
      if (res.ok) {
        serverPort = bound;
        return bound;
      }
    } catch {
      /* waiting for listen */
    }
    await new Promise((r) => setTimeout(r, 30));
  }
  try { child.kill(); } catch { /* noop */ }
  throw new Error("consorsoffice-app --serve did not start in time");
}

function reply(msg) {
  port.postMessage(msg);
  Atomics.store(signal, 0, 1);
  Atomics.notify(signal, 0, 1);
}

port.on("message", async (req) => {
  if (req && req.shutdown) {
    try {
      if (child && child.exitCode === null && child.signalCode === null) child.kill();
    } catch { /* noop */ }
    reply({ ok: true });
    process.exit(0);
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
    });
    if (!res.ok) {
      reply({ ok: false, error: `HTTP ${res.status}` });
      return;
    }
    const envelope = await res.json();
    const parsed = typeof envelope.result === "string" ? JSON.parse(envelope.result) : envelope;
    if (parsed && parsed.ok === true) {
      reply({ ok: true, response: parsed });
    } else {
      let msg = parsed?.error || envelope?.error || `hwp_session ${req.payload?.op} failed`;
      if (parsed?.passwordRequired && !/PasswordRequired/i.test(msg)) msg = `PasswordRequired: ${msg}`;
      if (parsed?.wrongPassword && !/WrongPassword/i.test(msg)) msg = `WrongPassword: ${msg}`;
      reply({
        ok: false,
        error: msg,
        response: parsed,
      });
    }
  } catch (err) {
    reply({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});

// Signal worker ready
ensureServer().then(
  () => reply({ ok: true, ready: true, pid: child?.pid ?? 0 }),
  (err) => reply({ ok: false, error: err instanceof Error ? err.message : String(err) }),
);
