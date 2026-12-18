import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { byCodeUnits, entitlements } from "./quicklook-config.mjs";
import { lipoVerifyArchArgs, trueEntitlementKeys } from "./verify-macos-bundle.mjs";
import { lipoArchsArgs } from "./verify-quicklook-bundle.mjs";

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
  assert.match(script, /\["timeout", "gtimeout"\]/);
  assert.match(script, /"pluginkit", \["-a", appex\]/);
  assert.match(script, /"pluginkit", \["-m", "-v"\]/);
});
