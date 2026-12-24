import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { NOTICES_FILE, PDF_FONT_FILES, REQUIRED_MIME_TYPES } from "./desktop-file-associations.mjs";
import { DESKTOP_FILE, MAIN_BINARY } from "./verify-linux-bundles.mjs";
import {
  CONTAINER_IMAGES,
  CONTAINER_TIMEOUT_MS,
  LOG_DIR,
  containerScript,
  dockerArgs,
  locatePackages,
  verifyLinuxPackageInstall,
} from "./verify-linux-pkg-install.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

function tempRoot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "linux-pkg-install-"));
  for (const [format, name] of [
    ["deb", "ConsorsOffice_0.1.0_amd64.deb"],
    ["rpm", "ConsorsOffice-0.1.0-1.x86_64.rpm"],
  ]) {
    const packageDir = path.join(dir, "target/release/bundle", format);
    fs.mkdirSync(packageDir, { recursive: true });
    fs.writeFileSync(path.join(packageDir, name), format);
  }
  return dir;
}

function jobNamed(workflow, name) {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  assert.ok(start >= 0, `job ${name} exists`);
  const rest = workflow.slice(start + 1);
  const next = rest.slice(1).search(/\n  [a-z][\w-]*:\n/);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

test("container scripts install with dependency resolution, assert the installed app, uninstall and reject residue", () => {
  for (const format of ["deb", "rpm"]) {
    const script = containerScript(format);
    assert.match(script, /^set -euo pipefail/m);
    assert.doesNotMatch(script, /\|\|\s*true/);
    assert.doesNotMatch(script, /continue-on-error/);
    assert.ok(script.includes(`main_path='/${MAIN_BINARY}'`));
    assert.ok(script.includes(`desktop_path='/${DESKTOP_FILE}'`));
    assert.match(script, /test -x|\[ ! -x "\$main_path" \]/);
    assert.match(script, /installed path is missing/);
    assert.match(script, /desktop-file-validate "\$desktop_path"/);
    assert.match(script, /update-desktop-database \/usr\/share\/applications/);
    for (const mime of REQUIRED_MIME_TYPES.values()) assert.ok(script.includes(`'${mime}'`), `${format} checks ${mime}`);
    assert.ok(script.includes(`'${NOTICES_FILE}'`));
    for (const font of PDF_FONT_FILES) assert.ok(script.includes(`'${font}'`));
    assert.match(script, /package file left behind after uninstall/);
    assert.match(script, /resource directory left behind after uninstall/);
    assert.match(script, /desktop database still references \$desktop_name after uninstall/);
  }
  const deb = containerScript("deb");
  assert.match(deb, /apt-get update/);
  assert.match(deb, /apt-get install -y --no-install-recommends[^\n]*"\$PKG_FILE" desktop-file-utils/);
  assert.match(deb, /dpkg-query -L "\$pkg"/);
  assert.match(deb, /apt-get purge -y[^\n]*"\$pkg"/);
  assert.match(deb, /dpkg-query -s "\$pkg"/);
  const rpm = containerScript("rpm");
  assert.match(rpm, /dnf install -y --setopt=install_weak_deps=False "\$PKG_FILE" desktop-file-utils/);
  assert.match(rpm, /rpm -ql "\$pkg"/);
  assert.match(rpm, /dnf remove -y "\$pkg"/);
  assert.match(rpm, /rpm -q "\$pkg"/);
});

test("containers are pinned to the package GLIBC baseline and mount only the package directory read-only", () => {
  assert.equal(CONTAINER_IMAGES.deb, "ubuntu:22.04");
  assert.equal(CONTAINER_IMAGES.rpm, "fedora:44");
  assert.equal(CONTAINER_TIMEOUT_MS > 0, true);
  const pkg = path.join(path.sep, "tmp", "bundle", "ConsorsOffice_0.1.0_amd64.deb");
  const args = dockerArgs("deb", pkg);
  assert.equal(args[0], "run");
  assert.ok(args.includes("--rm"));
  assert.ok(args.includes("--pull=missing"));
  assert.ok(args.includes(`${path.dirname(pkg)}:/packages:ro`));
  assert.ok(args.includes("PKG_FILE=/packages/ConsorsOffice_0.1.0_amd64.deb"));
  assert.ok(args.includes("DEBIAN_FRONTEND=noninteractive"));
  assert.equal(args.includes("--privileged"), false);
  assert.ok(args.includes("ubuntu:22.04"));
  const rpmArgs = dockerArgs("rpm", path.join(path.sep, "tmp", "bundle", "ConsorsOffice-0.1.0-1.x86_64.rpm"));
  assert.ok(rpmArgs.includes("fedora:44"));
  assert.throws(() => dockerArgs("appimage", pkg), /unknown Linux package format/);
});

test("the gate succeeds only when both clean-container runs exit zero and writes both logs", () => {
  const root = tempRoot();
  try {
    const logDir = path.join(root, LOG_DIR);
    const calls = [];
    const problems = verifyLinuxPackageInstall({
      root,
      logDir,
      run: (command, args, options) => {
        calls.push({ command, args, options });
        return { status: 0, signal: null, stdout: `ok ${args.at(-2)}`, stderr: "" };
      },
    });
    assert.deepEqual(problems, []);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls.map((call) => call.command), ["docker", "docker"]);
    assert.ok(calls[0].args.includes("ubuntu:22.04"));
    assert.ok(calls[1].args.includes("fedora:44"));
    assert.equal(calls[0].options.timeout, CONTAINER_TIMEOUT_MS);
    for (const format of ["deb", "rpm"]) {
      const log = fs.readFileSync(path.join(logDir, `${format}.log`), "utf8");
      assert.match(log, new RegExp(`^format: ${format}$`, "m"));
      assert.match(log, /^status: 0 signal: none$/m);
      assert.match(log, /--- stdout ---/);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("failed dependency resolution, install scripts, uninstall residue and runner failures are hard failures with logs", () => {
  const root = tempRoot();
  try {
    const logDir = path.join(root, LOG_DIR);
    let index = 0;
    const failing = verifyLinuxPackageInstall({
      root,
      logDir,
      run: () => {
        index += 1;
        if (index === 1) return { status: 100, signal: null, stdout: "", stderr: "dependency resolution failed" };
        return { status: 0, signal: null, stdout: "", stderr: "" };
      },
    });
    assert.equal(failing.length, 1);
    assert.match(failing[0], /^ConsorsOffice_0\.1\.0_amd64\.deb: docker exited with status 100/);
    assert.match(failing[0], /dependency resolution failed/);
    assert.match(fs.readFileSync(path.join(logDir, "deb.log"), "utf8"), /dependency resolution failed/);

    const residue = verifyLinuxPackageInstall({
      root,
      logDir,
      run: (command, args) => {
        const image = args.find((arg) => arg === "ubuntu:22.04" || arg === "fedora:44");
        if (image === "fedora:44") {
          return { status: 1, signal: null, stdout: "", stderr: "package file left behind after uninstall: /usr/bin/ConsorsOffice" };
        }
        return { status: 0, signal: null, stdout: "", stderr: "" };
      },
    });
    assert.match(residue.join("\n"), /ConsorsOffice-0\.1\.0-1\.x86_64\.rpm: docker exited with status 1/);
    assert.match(residue.join("\n"), /left behind/);

    const missingTool = verifyLinuxPackageInstall({
      root,
      logDir,
      run: () => ({ status: null, signal: null, stdout: "", stderr: "", error: Object.assign(new Error("spawnSync docker ENOENT"), { code: "ENOENT" }) }),
    });
    assert.equal(missingTool.length, 2);
    assert.match(missingTool.join("\n"), /could not run docker: spawnSync docker ENOENT/);

    const timedOut = verifyLinuxPackageInstall({
      root,
      logDir,
      run: () => ({
        status: null,
        signal: "SIGKILL",
        stdout: "",
        stderr: "",
        error: Object.assign(new Error("spawnSync docker ETIMEDOUT"), { code: "ETIMEDOUT" }),
      }),
    });
    assert.equal(timedOut.length, 2);
    assert.match(timedOut.join("\n"), /ETIMEDOUT/);
    assert.match(fs.readFileSync(path.join(logDir, "rpm.log"), "utf8"), /runner error:/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("missing or duplicated packages fail before running a container and the CLI exits non-zero", () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "linux-pkg-empty-"));
  try {
    let calls = 0;
    const problems = verifyLinuxPackageInstall({
      root: empty,
      logDir: path.join(empty, LOG_DIR),
      run: () => {
        calls += 1;
        return { status: 0, signal: null, stdout: "", stderr: "" };
      },
    });
    assert.equal(calls, 0);
    assert.match(problems.join("\n"), /expected exactly one \.deb/);
    assert.match(problems.join("\n"), /expected exactly one \.rpm/);

    const cli = spawnSync(process.execPath, [path.join(REPO, "scripts/verify-linux-pkg-install.mjs"), "--root", empty], {
      encoding: "utf8",
    });
    assert.equal(cli.status, 1);
    assert.match(cli.stderr, /::error::expected exactly one \.deb/);
    assert.match(cli.stderr, /::error::expected exactly one \.rpm/);
  } finally {
    fs.rmSync(empty, { recursive: true, force: true });
  }

  const root = tempRoot();
  try {
    const debDir = path.join(root, "target/release/bundle/deb");
    fs.writeFileSync(path.join(debDir, "ConsorsOffice_0.1.0_amd64-2.deb"), "deb2");
    const packages = locatePackages(root);
    assert.equal(packages.deb.length, 2);
    assert.equal(packages.rpm.length, 1);
    const problems = verifyLinuxPackageInstall({
      root,
      logDir: path.join(root, LOG_DIR),
      run: () => ({ status: 0, signal: null, stdout: "", stderr: "" }),
    });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /expected exactly one \.deb under target\/release\/bundle\/deb, found 2/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("ci-full verify-linux hard-gates the clean-container install and keeps failure logs", () => {
  const workflow = read(".github/workflows/ci-full.yml");
  const job = jobNamed(workflow, "verify-linux");
  assert.match(job, /^\s{4}runs-on:\s*ubuntu-22\.04\s*$/m);
  const installIndex = job.indexOf("node scripts/verify-linux-pkg-install.mjs");
  assert.ok(installIndex >= 0, "verify-linux runs the clean-container package install gate");
  const bundleIndex = job.indexOf("node scripts/verify-linux-bundles.mjs linux-x64");
  assert.ok(bundleIndex >= 0 && bundleIndex < installIndex, "the package structure gate runs before the install gate");
  const stepStart = job.lastIndexOf("\n      - name:", installIndex);
  const nextStep = job.indexOf("\n      - name:", installIndex);
  const installStep = job.slice(stepStart, nextStep < 0 ? undefined : nextStep);
  assert.match(installStep, /^\s+id:\s*linux-pkg-install\s*$/m);
  assert.match(installStep, /^\s+timeout-minutes:\s+\d+\s*$/m);
  assert.doesNotMatch(installStep, /continue-on-error/);
  assert.doesNotMatch(installStep, /\|\|\s*true/);
  assert.doesNotMatch(job, /continue-on-error/);

  const uploadIndex = job.indexOf("name: consorsoffice-linux-pkg-install-logs");
  assert.ok(uploadIndex > installIndex, "failure logs upload after the install step");
  const uploadStart = job.lastIndexOf("\n      - name:", uploadIndex);
  const uploadEnd = job.indexOf("\n      - name:", uploadIndex);
  const uploadStep = job.slice(uploadStart, uploadEnd < 0 ? undefined : uploadEnd);
  assert.match(
    uploadStep,
    /^\s+if:\s*failure\(\)\s*&&\s*steps\.linux-pkg-install\.outcome\s*==\s*'failure'\s*$/m,
  );
  assert.match(uploadStep, /path:\s*linux-pkg-install-logs\s*$/m);
  assert.match(uploadStep, /retention-days:\s*7\s*$/m);
  assert.match(uploadStep, /actions\/upload-artifact@[0-9a-f]{40}\s+#\s+v\S+/);
  assert.match(job, /name:\s*consorsoffice-linux-appimage-smoke-logs/, "the existing AppImage failure logs stay");
});

test("the push gate stays unchanged and PD-691 records the decision and unverified hosted run", () => {
  const ci = read(".github/workflows/ci.yml");
  assert.doesNotMatch(ci, /verify-linux-pkg-install|linux-pkg-install/, "the heavy container gate is not added to the push gate");
  const policy = read("docs/policy-decisions.md");
  assert.equal([...policy.matchAll(/^## PD-691:/gm)].length, 1, "PD-691 exists once");
  const start = policy.indexOf("## PD-691:");
  const rest = policy.slice(start + 1);
  const next = rest.search(/\n## /);
  const section = next < 0 ? policy.slice(start) : policy.slice(start, start + 1 + next);
  assert.match(section, /\*\*Status\*\* Implemented/);
  for (const token of [
    "PD-691",
    "ubuntu:22.04",
    "fedora:44",
    "verify-linux-pkg-install.mjs",
    "verify-linux-bundles.mjs",
    "continue-on-error",
    "linux-pkg-install-logs",
    "미확인",
    "**Revisit when**",
  ]) {
    assert.ok(section.includes(token), `PD-691 records ${token}`);
  }
  const weights = JSON.parse(read("scripts/node-test-weights.json"));
  assert.ok(Number.isInteger(weights["test-verify-linux-pkg-install.mjs"]) && weights["test-verify-linux-pkg-install.mjs"] >= 1);
});
