// PD-682: the x64 macOS release bundle cross-compiles on the arm64 runner (`macos-15`), and the native
// Intel runner (`macos-15-intel`) only downloads and smoke-executes the uploaded x64 artifact. This test
// pins the matrix, the smoke job's minimal steps and the unchanged signing/bundle/updater artifact paths.
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PLATFORMS } from "./release-assets.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));
const release = read(".github/workflows/release.yml");

function jobNamed(workflow, name) {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  assert.ok(start >= 0, `job ${name} exists`);
  const rest = workflow.slice(start + 1);
  const next = rest.slice(1).search(/\n  [a-z][\w-]*:\n/);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

function jobNames(workflow) {
  const jobs = workflow.slice(workflow.indexOf("\njobs:\n") + 1);
  return jobs
    .split(/\n(?= {2}[a-z][\w-]*:\s*(?:#.*)?\n)/)
    .slice(1)
    .map((text) => text.match(/^ {2}([\w-]+):/)[1]);
}

test("release-macos cross-compiles both macOS targets on macos-15 and keeps signing, bundle and updater paths", () => {
  const job = jobNamed(release, "release-macos");
  const entries = [
    ...job.matchAll(
      /- platform: (\S+)\n\s+runner: (\S+)\n\s+target: (\S+)\n\s+archs: (\S+)\n(?:.*\n)*?\s+rust-tests: "(\w+)"\n\s+smoke: "(\w+)"/g,
    ),
  ].map(([, platform, runner, target, archs, rustTests, smoke]) => ({
    platform,
    runner,
    target,
    archs,
    rustTests,
    smoke,
  }));
  assert.deepEqual(entries, [
    {
      platform: "macos-arm64",
      runner: "macos-15",
      target: "aarch64-apple-darwin",
      archs: "arm64",
      rustTests: "true",
      smoke: "true",
    },
    {
      platform: "macos-x64",
      runner: "macos-15",
      target: "x86_64-apple-darwin",
      archs: "x86_64",
      rustTests: "false",
      smoke: "false",
    },
  ]);
  assert.doesNotMatch(job, /macos-15-intel/, "the build matrix no longer selects the native Intel runner");
  assert.match(job, /runs-on: \$\{\{ matrix\.runner \}\}/);
  assert.match(job, /PLATFORM: \$\{\{ matrix\.platform \}\}/);
  assert.match(job, /TARGET: \$\{\{ matrix\.target \}\}/);
  assert.match(job, /ARCHS: \$\{\{ matrix\.archs \}\}/);
  assert.match(job, /rust-targets: \$\{\{ matrix\.target \}\}/, "the x64 target is installed on the arm64 runner");
  assert.match(job, /build-quicklook-macos\.mjs --arch "\$ARCHS"/);
  assert.match(job, /tauri\.js" build --ci --target "\$TARGET" --bundles/);
  assert.match(job, /verify-macos-bundle\.mjs "\$APP" --arch "\$ARCHS" --dmg "\$\{DMGS\[0\]\}"/);
  assert.match(job, /verify-quicklook-bundle\.mjs [^\n]*--archs "\$ARCHS"/);
  assert.match(job, /release-assets\.mjs stage "\$PLATFORM" dist/);
  assert.match(job, /name: release-\$\{\{ matrix\.platform \}\}/);
  assert.match(job, /TAURI_SIGNING_PRIVATE_KEY: \$\{\{ secrets\.TAURI_SIGNING_PRIVATE_KEY \}\}/);
  assert.match(job, /createUpdaterArtifacts/);
  assert.match(job, /if: vars\.MACOS_SMOKE != 'off' && matrix\.smoke == 'true'/, "only the natively run arm64 job smokes in release-macos");

  const x64 = PLATFORMS["macos-x64"];
  assert.equal(x64.bundleRoot, "target/x86_64-apple-darwin/release/bundle");
  assert.deepEqual(
    x64.assets.map((asset) => asset.name),
    ["ConsorsOffice-macos-x64.dmg", "ConsorsOffice-macos-x64.app.tar.gz"],
  );
  assert.deepEqual(x64.assets[1].updater, ["darwin-x86_64", "darwin-x86_64-app"], "the updater keys and their archive name stay unchanged");
});

test("the only macos-15-intel job is smoke-macos-intel and it only executes the uploaded x64 artifact", () => {
  assert.deepEqual(
    jobNames(release).filter((name) => /runs-on:\s*macos-15-intel\s*$/m.test(jobNamed(release, name))),
    ["smoke-macos-intel"],
    "no build job selects the native Intel runner",
  );

  const smoke = jobNamed(release, "smoke-macos-intel");
  assert.match(smoke, /^\s{4}needs:\s*\[prepare,\s*release-macos\]\s*$/m);
  assert.match(smoke, /^\s{4}if:\s*needs\.prepare\.outputs\.skip != 'true'\s*$/m);
  assert.match(smoke, /^\s{4}runs-on:\s*macos-15-intel\s*$/m);
  assert.match(smoke, /^\s{4}timeout-minutes:\s*\d+\s*$/m);
  assert.match(smoke, /actions\/checkout@/);
  assert.match(smoke, /\.\/\.github\/actions\/assert-sha/);
  assert.match(smoke, /uses:\s*actions\/download-artifact@[\w]+\s.*\n\s+with:\n\s+name:\s*release-macos-x64\n\s+path:\s*dist\n/);
  for (const line of [
    "test -f dist/ConsorsOffice-macos-x64.dmg",
    "test -f dist/ConsorsOffice-macos-x64.app.tar.gz",
    "test -s dist/ConsorsOffice-macos-x64.app.tar.gz.sig",
    "tar -xzf dist/ConsorsOffice-macos-x64.app.tar.gz -C \"$SMOKE_DIR\"",
    "lipo -verify_arch x86_64 \"$APP/Contents/MacOS/ConsorsOffice\"",
    "if lipo -verify_arch arm64 \"$APP/Contents/MacOS/ConsorsOffice\"; then",
    "echo \"SMOKE_APP=$APP\" >> \"$GITHUB_ENV\"",
  ]) {
    assert.ok(smoke.includes(line), `smoke job keeps the artifact check: ${line}`);
  }
  assert.match(smoke, /if: vars\.MACOS_SMOKE != 'off'/);
  assert.match(smoke, /"\$SMOKE_APP\/Contents\/MacOS\/ConsorsOffice" --smoke &/);
  assert.match(smoke, /seq 1 90/);
  assert.doesNotMatch(
    smoke,
    /TAURI_SIGNING_PRIVATE_KEY|APPLE_SIGNING_IDENTITY|@tauri-apps\/cli|build-quicklook-macos|release-assets\.mjs|prepare-desktop-build|cargo |npm |codesign/,
    "the Intel runner receives no signing key and runs no build, signing or staging step",
  );

  const publish = jobNamed(release, "publish-release");
  assert.match(publish, /^\s{4}needs:\s*\[prepare,\s*release-macos,\s*smoke-macos-intel,\s*build-windows-release,\s*build-linux-release\]\s*$/m);
  const timings = jobNamed(release, "release-timings");
  assert.match(timings, /^\s{4}needs:\s*\[release-macos,\s*smoke-macos-intel,\s*build-windows-release,\s*build-linux-release,\s*publish-release\]\s*$/m);
});

test("PD-682, the architecture doc and the performance table record the cross-compile switch and revisit conditions", () => {
  const policy = read("docs/policy-decisions.md");
  const section = policy.split(/\r?\n(?=## PD-)/).find((block) => block.startsWith("## PD-682:")) ?? "";
  assert.ok(section.length > 0, "PD-682 exists");
  assert.equal(policy.split("## PD-682:").length - 1, 1, "PD-682 is unique");
  for (const token of [
    "PD-297",
    "PD-301",
    "PD-655",
    "PD-665",
    "macos-15",
    "macos-15-intel",
    "smoke-macos-intel",
    "release-macos-x64",
    "x86_64-apple-darwin",
    "--smoke",
    "lipo",
    "tar",
    "ConsorsOffice-macos-x64.app.tar.gz",
    "latest.json",
    "release-macos-arm64",
    "release-macos-x64",
    "미확인",
    "**Revisit when**",
  ]) {
    assert.ok(section.includes(token), `PD-682 records ${token}`);
  }
  const architecture = read("docs/architecture.md");
  assert.match(architecture, /macos-15[^\n]*크로스컴파일[^\n]*PD-682/);
  assert.match(architecture, /smoke-macos-intel/);
  const performance = read("docs/performance.md");
  assert.match(performance, /Intel 크로스컴파일 전환\(PD-682\)/);
  assert.match(performance, /smoke-macos-intel/);
  assert.match(performance, /미확인/);
});

test("the contract test has a shard weight and is not added to the push guard list", () => {
  const weights = JSON.parse(read("scripts/node-test-weights.json"));
  const name = "test-ci-macos-intel-cross-pd682.mjs";
  assert.ok(Number.isInteger(weights[name]) && weights[name] >= 1);
  const scope = read("scripts/ci-select-scope.mjs");
  const guardBlock = /export const GUARD_TESTS = \[([\s\S]*?)\];/.exec(scope)?.[1] ?? "";
  assert.equal(guardBlock.includes(name), false, "the contract test does not expand the push guard list");
});
