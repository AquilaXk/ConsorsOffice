import assert from "node:assert/strict";
import test from "node:test";
import { buildSteps, parseArgs } from "./check-prepush.mjs";

test("check-prepush runs the Quick Look locked metadata check and the WebKit guard steps by default", () => {
  const steps = buildSteps();
  const quicklook = steps.find((step) => step.name === "Quick Look locked metadata");
  assert.ok(quicklook, "Quick Look locked metadata step is present");
  assert.match(quicklook.args.join(" "), /--locked/);
  assert.match(quicklook.args.join(" "), /apps\/quicklook\/rust\/Cargo\.toml/);

  const webkit = steps.find((step) => step.name === "WebKit HWP sort");
  assert.ok(webkit, "WebKit HWP sort step is present");
  assert.deepEqual(webkit.args, ["scripts/webkit-dom/run.mjs"]);
  assert.equal(webkit.env.EO_ONLY, "hwp-sort");

  const regression = steps.find((step) => step.name === "WebKit CI regression");
  assert.ok(regression, "WebKit CI regression step is present");
  assert.deepEqual(regression.args, ["scripts/webkit-dom/run.mjs"]);
  assert.equal(regression.env.EO_ONLY, "prepush");
});

test("check-prepush runs the CI clippy workspace gate with -D warnings by default", () => {
  const clippy = buildSteps().find((step) => step.name === "Rust clippy");
  assert.ok(clippy, "Rust clippy step is present");
  assert.deepEqual(clippy.args, [
    "clippy",
    "--workspace",
    "--exclude",
    "consorsoffice-desktop",
    "--all-targets",
    "--",
    "-D",
    "warnings",
  ]);
});

test("check-prepush skip flags drop the matching steps and parseArgs rejects unknown options", () => {
  const names = buildSteps({ skipHygiene: true, skipNode: true, skipQuicklook: true, skipRust: true, skipSemgrep: true, skipWebkit: true }).map((step) => step.name);
  assert.deepEqual(names, []);
  const opts = parseArgs(["--skip-node", "--skip-quicklook", "--skip-webkit"]);
  assert.equal(opts.skipNode, true);
  assert.equal(opts.skipQuicklook, true);
  assert.equal(opts.skipWebkit, true);
  assert.throws(() => parseArgs(["--skip-unknown"]), /unknown option/);
});
