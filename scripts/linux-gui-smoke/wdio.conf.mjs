import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { fixturePath, prepareFixture, workDir } from "./fixture.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, "../..");
const DRIVER_HOST = "127.0.0.1";
const DRIVER_PORT = 4444;

let driver = null;
let stopping = false;

function driverPath() {
  return process.env.EO_TAURI_DRIVER || path.join(os.homedir(), ".cargo", "bin", "tauri-driver");
}

function appPath() {
  const app = process.env.EO_APP || path.join(REPO, "target/debug/ConsorsOffice");
  if (!fs.existsSync(app)) throw new Error(`desktop shell binary is missing: ${app}`);
  return app;
}

function stopDriver() {
  stopping = true;
  if (driver && driver.exitCode === null && driver.signalCode === null) driver.kill();
}

for (const signal of ["exit", "SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    stopDriver();
    if (signal !== "exit") process.exit();
  });
}

function waitForDriver(port, timeoutMs = 15000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = () => {
      if (driver && (driver.exitCode !== null || driver.signalCode !== null)) {
        reject(new Error(`tauri-driver exited before listening on ${port}`));
        return;
      }
      const socket = net.createConnection({ host: DRIVER_HOST, port });
      socket.once("connect", () => {
        socket.end();
        resolve();
      });
      socket.once("error", () => {
        socket.destroy();
        if (Date.now() - started >= timeoutMs) {
          reject(new Error(`tauri-driver did not listen on ${port} within ${timeoutMs}ms`));
        } else {
          setTimeout(attempt, 100);
        }
      });
    };
    attempt();
  });
}

export const config = {
  hostname: DRIVER_HOST,
  port: DRIVER_PORT,
  specs: [path.join(__dirname, "smoke.e2e.mjs")],
  maxInstances: 1,
  capabilities: [
    {
      maxInstances: 1,
      "tauri:options": {
        application: appPath(),
        args: [fixturePath()],
      },
    },
  ],
  reporters: ["spec"],
  framework: "mocha",
  mochaOpts: {
    ui: "bdd",
    timeout: 120000,
  },
  waitforTimeout: 20000,
  connectionRetryTimeout: 120000,
  connectionRetryCount: 0,
  logLevel: "info",
  onPrepare: async () => {
    prepareFixture();
    driver = spawn(driverPath(), [], {
      stdio: ["ignore", "inherit", "inherit"],
      env: { ...process.env, TAURI_WEBVIEW_AUTOMATION: "true" },
    });
    driver.once("error", (error) => {
      console.error("tauri-driver spawn failed:", error.message);
      process.exit(1);
    });
    driver.once("exit", (code) => {
      if (!stopping) {
        console.error("tauri-driver exited unexpectedly with code:", code);
        process.exit(1);
      }
    });
    await waitForDriver(DRIVER_PORT);
  },
  afterTest: async (test, context, { error }) => {
    if (!error) return;
    try {
      fs.mkdirSync(workDir(), { recursive: true });
      const shot = await browser.takeScreenshot();
      fs.writeFileSync(path.join(workDir(), "failure.png"), shot, "base64");
      const body = await browser.$("body").getText().catch(() => "");
      fs.writeFileSync(path.join(workDir(), "failure-body.txt"), body);
    } catch (captureError) {
      console.error("failed to capture the smoke failure:", captureError?.message || String(captureError));
    }
  },
  onComplete: () => {
    stopDriver();
  },
};
