// Shared lifecycle for DOM-harness tests that call the native engine over `/api/ipc` without a browser.
// The child owns a free port and is always released through `stopChildProcess`, including startup failure.
import {
  allocateFreePort,
  startEngine,
  stopChildProcess,
  waitForEngineReady,
} from "../bench-webui-support.mjs";
import { findNativeHwpApp } from "./native-hwp-client.mjs";

const STOP_TIMEOUT_MS = 2500;
const START_TIMEOUT_MS = 20_000;

export async function startNativeEngineSession({ app = findNativeHwpApp(), timeoutMs = START_TIMEOUT_MS } = {}) {
  const port = await allocateFreePort();
  let proc = null;
  let stopped = false;

  const stop = async () => {
    if (stopped) return;
    stopped = true;
    process.off("exit", killOnExit);
    const active = proc;
    proc = null;
    await stopChildProcess(active, { timeoutMs: STOP_TIMEOUT_MS });
  };
  const killOnExit = () => {
    try {
      proc?.kill?.("SIGTERM");
    } catch {
      // Already exited.
    }
  };
  process.once("exit", killOnExit);

  try {
    proc = startEngine(app, port);
    await waitForEngineReady(proc, port, timeoutMs);
    return { app, port, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}
