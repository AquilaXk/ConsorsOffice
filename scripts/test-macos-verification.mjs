import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { byCodeUnits, entitlements } from "./quicklook-config.mjs";
import { lipoVerifyArchArgs, trueEntitlementKeys } from "./verify-macos-bundle.mjs";
import { lipoArchsArgs } from "./verify-quicklook-bundle.mjs";
import { COMMAND_TIMEOUTS, capture, failureOf } from "./verify-quicklook-runtime.mjs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const sorted = (values) => [...values].sort(byCodeUnits);

test("entitlement parsing reads the plist file and the codesign text form", () => {
  const expected = ["com.apple.security.app-sandbox", "com.apple.security.files.user-selected.read-only"];
  assert.deepEqual(sorted(trueEntitlementKeys(readFileSync(entitlements, "utf8"))), sorted(expected));
  const text = [
    "Executable=/tmp/Example.app/Contents/MacOS/Example",
    "[Dict]",
    "\t[Key] com.apple.security.app-sandbox",
    "\t[Value]",
    "\t\t[Bool] true",
    "\t[Key] com.apple.security.files.user-selected.read-only",
    "\t[Value]",
    "\t\t[Bool] true",
    "\t[Key] com.apple.security.network.client",
    "\t[Value]",
    "\t\t[Bool] false",
  ].join("\n");
  assert.deepEqual(sorted(trueEntitlementKeys(text)), sorted(expected));
});

test("lipo checks take the input file first and verify one architecture per invocation", () => {
  const executable = "/Applications/ConsorsOffice.app/Contents/MacOS/ConsorsOffice";
  assert.deepEqual(lipoVerifyArchArgs(executable, "arm64"), [executable, "-verify_arch", "arm64"]);
  assert.deepEqual(lipoVerifyArchArgs(executable, "x86_64"), [executable, "-verify_arch", "x86_64"]);
  assert.deepEqual(lipoArchsArgs(executable), [executable, "-archs"]);
});

test("the Quick Look runtime check uses qlmanage thumbnails, never the hanging preview mode", () => {
  const script = read("scripts/verify-quicklook-runtime.mjs");
  assert.match(script, /qlArgs = \["-t", "-s", "256", "-o", outdir/);
  assert.doesNotMatch(script, /"qlmanage"[^\n]*"-p"|qlArgs[^\n]*-p/);
  assert.doesNotMatch(script, /commandExists|timeoutCommand|\["timeout", "gtimeout"\]/, "command bounds live inside Node, not external timeout tools");
  assert.match(script, /timeout: timeoutMs/);
  assert.match(script, /killSignal: "SIGKILL"/);
  assert.match(script, /timed out after \$\{result\.timeoutMs\}ms/);
  assert.match(script, /"pluginkit", \["-a", appex\], COMMAND_TIMEOUTS\.pluginkit/);
  assert.match(script, /"pluginkit", \["-m", "-v"\], COMMAND_TIMEOUTS\.pluginkit/);
  assert.match(script, /capture\("codesign", \["--verify", "--strict", appex\], COMMAND_TIMEOUTS\.codesign\)/);
  assert.match(script, /capture\("qlmanage", qlArgs, COMMAND_TIMEOUTS\.qlmanage\)/);
  assert.match(script, /--allow-runtime-unavailable/);
  for (const [name, ms] of Object.entries(COMMAND_TIMEOUTS)) {
    assert.ok(Number.isInteger(ms) && ms > 0, `${name} timeout is a positive integer`);
  }
});

test("bounded command capture kills a hanging child and reports a clear timeout", () => {
  const timedOut = capture(process.execPath, ["-e", "setTimeout(() => {}, 10000)"], 100);
  assert.equal(timedOut.timedOut, true);
  assert.equal(timedOut.status, null);
  assert.equal(failureOf("sample command", timedOut), "sample command timed out after 100ms");

  const ok = capture(process.execPath, ["-e", "process.stdout.write('ok')"], COMMAND_TIMEOUTS.codesign);
  assert.equal(ok.timedOut, false);
  assert.equal(ok.status, 0);
  assert.equal(ok.stdout, "ok");
  assert.equal(ok.error, null);
});
