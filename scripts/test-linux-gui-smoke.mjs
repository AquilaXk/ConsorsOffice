import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { EDIT_MARKER, FIXTURE_SOURCE, SMOKE_FILE_NAME, fixturePath, prepareFixture, workDir } from "./linux-gui-smoke/fixture.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

test("the Linux GUI smoke stays on the scheduled/manual layer and out of the push and release gates", () => {
  const workflow = read(".github/workflows/linux-gui-smoke.yml");
  const trigger = workflow.slice(workflow.indexOf("\non:\n"), workflow.indexOf("\nconcurrency:\n"));
  assert.match(trigger, /^\s{2}schedule:\s*$/m, "the workflow runs on a schedule");
  assert.match(trigger, /^\s{4}- cron:\s*"[^"]+"\s*$/m, "the schedule carries a cron expression");
  assert.match(trigger, /^\s{2}workflow_dispatch:\s*$/m, "the workflow can be run by hand");
  assert.doesNotMatch(trigger, /^\s{2}(?:push|pull_request|workflow_call):/m, "no push, pull_request or release-call trigger");

  const pushGate = read(".github/workflows/ci.yml");
  assert.doesNotMatch(pushGate, /linux-gui-smoke|tauri-driver|webdriverio|wdio/i, "the push gate does not run the heavy GUI smoke");
  const fullGate = read(".github/workflows/ci-full.yml");
  assert.doesNotMatch(fullGate, /linux-gui-smoke|tauri-driver|webdriverio|wdio/i, "the full/release gate does not run the heavy GUI smoke");
  const release = read(".github/workflows/release.yml");
  assert.doesNotMatch(release, /linux-gui-smoke|tauri-driver|webdriverio|wdio/i, "the release workflow does not run the heavy GUI smoke");
});

test("the existing --smoke probe and the blackbox Linux GUI smoke stay separate", () => {
  const fullGate = read(".github/workflows/ci-full.yml");
  assert.match(fullGate, /xvfb-run -a -s "-screen 0 1280x1024x24" target\/release\/ConsorsOffice --smoke/);
  const workflow = read(".github/workflows/linux-gui-smoke.yml");
  assert.doesNotMatch(workflow, /--smoke\b/, "the blackbox smoke must not pass the internal smoke flag");
  const spec = read("scripts/linux-gui-smoke/smoke.e2e.mjs");
  assert.doesNotMatch(spec, /__CONSORSOFFICE|--smoke/, "the spec drives the UI as a black box");
  assert.doesNotMatch(spec, /\.evaluate\(/, "the spec does not inject page scripts");
});

test("the scheduled workflow builds the shell and runs WebdriverIO through tauri-driver under Xvfb with pinned tools", () => {
  const workflow = read(".github/workflows/linux-gui-smoke.yml");
  assert.match(workflow, /^\s{4}runs-on:\s*ubuntu-22\.04\s*$/m);
  assert.match(workflow, /^\s{4}timeout-minutes:\s+\d+\s*$/m);
  assert.match(workflow, /uses:\s*\.\/\.github\/actions\/install-linux-deps/);
  assert.match(workflow, /uses:\s*\.\/\.github\/actions\/setup-node-ci/);
  assert.match(workflow, /node scripts\/checkout-rhwp\.mjs/);
  assert.match(workflow, /node scripts\/build-hwp-studio\.mjs/);
  assert.match(workflow, /cargo build -p consorsoffice-desktop --locked/);
  assert.match(workflow, /WDIO_VERSION:\s*"\d+\.\d+\.\d+"/, "WebdriverIO packages are pinned by exact version");
  assert.match(workflow, /TAURI_DRIVER_VERSION:\s*"\d+\.\d+\.\d+"/, "tauri-driver is pinned by exact version");
  assert.match(workflow, /cargo install tauri-driver --locked --version "\$TAURI_DRIVER_VERSION"/);
  for (const pkg of ["@wdio/cli", "@wdio/local-runner", "@wdio/mocha-framework", "@wdio/spec-reporter"]) {
    assert.ok(workflow.includes(`"${pkg}@$WDIO_VERSION"`), `the workflow installs ${pkg} at the pinned version`);
  }
  assert.match(workflow, /--no-save --no-audit --no-fund --ignore-scripts/, "the driver packages stay out of the repository lockfiles");
  assert.match(workflow, /timeout -k 5 \d+ xvfb-run -a -s "-screen 0 1280x1024x24"/, "the GUI suite is bounded and runs under Xvfb");
  assert.match(workflow, /EO_APP:\s*\$\{\{\s*github\.workspace\s*\}\}\/target\/debug\/ConsorsOffice/);
  assert.match(workflow, /EO_TAURI_DRIVER:\s*\$\{\{\s*runner\.temp\s*\}\}\/tauri-driver\/bin\/tauri-driver/);
  assert.match(workflow, /"\$RUNNER_TEMP\/wdio\/node_modules\/@wdio\/cli\/bin\/wdio\.js" run scripts\/linux-gui-smoke\/wdio\.conf\.mjs/);
  assert.match(workflow, /name:\s*linux-gui-smoke-captures/);
});

test("the workflow removes the portal D-Bus service files that block headless startup", () => {
  const workflow = read(".github/workflows/linux-gui-smoke.yml");
  const step = workflow.slice(workflow.indexOf("Remove the portal D-Bus service files"));
  assert.match(step, /\/usr\/share\/dbus-1\/services\/org\.freedesktop\.portal\.\$\{unit\}\.service/);
  assert.match(step, /for unit in Desktop Documents; do/);
  assert.match(step, /sudo rm -f/, "the service file removal is idempotent when the package is absent");
  const runnerIndex = workflow.indexOf("Run the Linux GUI smoke under Xvfb");
  const portalIndex = workflow.indexOf("Remove the portal D-Bus service files");
  assert.ok(portalIndex >= 0 && portalIndex < runnerIndex, "portal handling precedes the GUI run");
});

test("the install-linux-deps action provides WebKitWebDriver and Xvfb", () => {
  const action = read(".github/actions/install-linux-deps/action.yml");
  assert.match(action, /^\s{10}webkit2gtk-driver\s*$/m);
  assert.match(action, /^\s{10}xvfb\s*$/m);
});

test("the WebdriverIO config binds tauri-driver, enables WebView automation and fails closed without retries", () => {
  const config = read("scripts/linux-gui-smoke/wdio.conf.mjs");
  assert.match(config, /spawn\(driverPath\(\), \[\],/);
  assert.match(config, /TAURI_WEBVIEW_AUTOMATION:\s*"true"/, "the desktop shell must allow WebView automation");
  assert.match(config, /"tauri:options":\s*\{/);
  assert.match(config, /application:\s*appPath\(\)/);
  assert.match(config, /args:\s*\[fixturePath\(\)\]/);
  assert.match(config, /connectionRetryCount:\s*0/, "connection retries do not hide a failed session");
  assert.match(config, /prepareFixture\(\)/);
  assert.match(config, /specs:\s*\[path\.join\(__dirname,\s*"smoke\.e2e\.mjs"\)\]/);
  assert.match(config, /afterTest:/);
});

test("the blackbox spec covers open, edit, in-place save and reopen of the fixture", () => {
  const spec = read("scripts/linux-gui-smoke/smoke.e2e.mjs");
  assert.match(spec, /#doc-editor/);
  assert.match(spec, /#eo-titlebar-filename/);
  assert.match(spec, /#eo-titlebar-save-state/);
  assert.match(spec, /#eo-quick-save/);
  assert.match(spec, /#status-command-feedback/);
  assert.match(spec, /browser\.keys\(Array\.from\(EDIT_MARKER\)\)/);
  assert.match(spec, /browser\.reloadSession\(\)/, "reopen is a fresh WebDriver session on the saved fixture");
  assert.match(spec, /문서 저장 완료/);
});

test("the fixture helper copies the tracked DOCX fixture into a writable work directory", () => {
  assert.ok(fs.existsSync(FIXTURE_SOURCE), "the tracked DOCX fixture exists");
  assert.equal(path.basename(FIXTURE_SOURCE), "docx-001.docx");
  assert.equal(SMOKE_FILE_NAME, "smoke.docx");
  assert.match(EDIT_MARKER, /^[A-Z0-9]+$/);
  assert.ok(fixturePath().endsWith(path.join("linux-gui-smoke", "smoke.docx")) || fixturePath().endsWith(SMOKE_FILE_NAME));
  assert.ok(workDir().length > 0);
  const helper = read("scripts/linux-gui-smoke/fixture.mjs");
  assert.match(helper, /fs\.copyFileSync\(FIXTURE_SOURCE, target\)/);
  assert.match(helper, /fs\.mkdirSync\(workDir\(\), \{ recursive: true \}\)/);
  assert.doesNotMatch(helper, /writeFileSync\(FIXTURE_SOURCE/);
});

test("the Linux GUI smoke decision is recorded as PD-677", () => {
  const policy = read("docs/policy-decisions.md");
  assert.match(policy, /## PD-677: /);
  assert.match(policy, /scripts\/linux-gui-smoke\/\{fixture\.mjs,wdio\.conf\.mjs,smoke\.e2e\.mjs\}/);
  assert.match(policy, /\.github\/workflows\/linux-gui-smoke\.yml/);
});
