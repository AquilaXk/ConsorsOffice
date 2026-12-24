// Contract for the R2-P1-11 lockfile deduplication (PD-762). Both PDF writers use the vendored
// `subsetter` copy with its optional variable-fonts feature off by default, so the skrifa 0.42 /
// read-fonts 0.39 / write-fonts 0.48 / font-types 0.11 chain stays out of the root and Quick Look
// lock files while the PDF bytes stay unchanged. The remaining renderer duplicates stay tied to the
// pinned engine checkout and its vendored PDF writer; a move there fails this test so the decision
// is revisited.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");

export function parseLockPackages(text) {
  const packages = [];
  for (const block of text.split(/\n\[\[package\]\]\n/).slice(1)) {
    const name = /^name = "([^"]+)"$/m.exec(block)?.[1];
    const version = /^version = "([^"]+)"$/m.exec(block)?.[1];
    assert.ok(name && version, "every Cargo.lock package has a name and a version");
    const source = /^source = "([^"]+)"$/m.exec(block)?.[1] ?? null;
    const depsBlock = /\ndependencies = \[\n([\s\S]*?)\n\]/.exec(block)?.[1] ?? "";
    const dependencies = [...depsBlock.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
    packages.push({ name, version, source, dependencies });
  }
  return packages;
}

function compareCodeUnits(a, b) {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

function versionsOf(packages, name) {
  return packages
    .filter((pkg) => pkg.name === name)
    .map((pkg) => pkg.version)
    .sort(compareCodeUnits);
}

function packagesOf(packages, name) {
  return packages.filter((pkg) => pkg.name === name);
}

function singlePackage(packages, name) {
  const matches = packagesOf(packages, name);
  assert.equal(matches.length, 1, `Cargo.lock must have exactly one ${name} package, found ${matches.length}`);
  return matches[0];
}

function hasDependency(packages, from, to) {
  return singlePackage(packages, from).dependencies.some((dep) => dep === to || dep.startsWith(`${to} `));
}

function patchEntries(manifest) {
  const section = /^\[patch\.crates-io\][^\n]*\n([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(manifest);
  const entries = new Map();
  for (const line of (section?.[1] ?? "").split("\n")) {
    const m = /^([A-Za-z0-9_-]+)\s*=\s*(.+)$/.exec(line.trim());
    if (m) entries.set(m[1], m[2].trim().replace(/\s+/g, " "));
  }
  return entries;
}

const ROOT_LOCK = "Cargo.lock";
const QUICKLOOK_LOCK = "apps/quicklook/rust/Cargo.lock";
const rootLock = parseLockPackages(read(ROOT_LOCK));
const quicklookLock = parseLockPackages(read(QUICKLOOK_LOCK));
const vendorManifest = read("vendor/subsetter/Cargo.toml");

const REMOVED_CHAIN = [
  ["skrifa", "0.42.1"],
  ["read-fonts", "0.39.2"],
  ["write-fonts", "0.48.1"],
  ["font-types", "0.11.3"],
];

test("both lock files resolve the vendored subsetter without the variable-fonts chain", () => {
  for (const [lockRel, packages] of [[ROOT_LOCK, rootLock], [QUICKLOOK_LOCK, quicklookLock]]) {
    const subsetter = singlePackage(packages, "subsetter");
    assert.equal(subsetter.version, "0.2.6", `${lockRel}: subsetter stays at 0.2.6`);
    assert.equal(subsetter.source, null, `${lockRel}: subsetter comes from the vendored path package`);
    assert.deepEqual(subsetter.dependencies, ["rustc-hash"], `${lockRel}: subsetter has no skrifa/write-fonts/kurbo edges`);
    for (const [name, version] of REMOVED_CHAIN) {
      assert.equal(
        packagesOf(packages, name).some((pkg) => pkg.version === version),
        false,
        `${lockRel}: subsetter's variable-fonts chain must not pull ${name} ${version}`,
      );
    }
  }
});

test("root and Quick Look manifests wire the vendored subsetter patch and default feature off", () => {
  const rootPatch = patchEntries(read("Cargo.toml"));
  assert.equal(rootPatch.get("svg2pdf"), '{ path = "vendor/svg2pdf" }');
  assert.equal(rootPatch.get("subsetter"), '{ path = "vendor/subsetter" }');
  assert.equal(rootPatch.get("rhwp"), '{ path = "third_party/rhwp" }');

  const quicklookPatch = patchEntries(read("apps/quicklook/rust/Cargo.toml"));
  assert.equal(quicklookPatch.get("svg2pdf"), '{ path = "../../../vendor/svg2pdf" }');
  assert.equal(quicklookPatch.get("subsetter"), '{ path = "../../../vendor/subsetter" }');

  assert.match(vendorManifest, /^license = "MIT OR Apache-2\.0"$/m);
  assert.match(vendorManifest, /^default = \[\]$/m);
  assert.match(vendorManifest, /^variable-fonts = \["dep:skrifa", "dep:write-fonts", "dep:kurbo"\]$/m);
  for (const rel of [
    "vendor/subsetter/src/lib.rs",
    "vendor/subsetter/src/cff/mod.rs",
    "vendor/subsetter/LICENSE-MIT",
    "vendor/subsetter/LICENSE-APACHE",
    "vendor/subsetter/NOTICE",
  ]) {
    assert.equal(fs.existsSync(path.join(REPO, rel)), true, `${rel} must exist`);
  }
});

test("remaining renderer and font-stack duplicates match the pinned engine boundary", () => {
  assert.deepEqual(versionsOf(rootLock, "usvg"), ["0.45.1", "0.47.0"]);
  assert.deepEqual(versionsOf(rootLock, "resvg"), ["0.45.1", "0.47.0"]);
  assert.deepEqual(versionsOf(rootLock, "tiny-skia"), ["0.11.4", "0.12.0"]);
  assert.deepEqual(versionsOf(rootLock, "read-fonts"), ["0.41.0", "0.46.0", "0.47.0"]);
  assert.deepEqual(versionsOf(rootLock, "skrifa"), ["0.44.0", "0.49.0", "0.50.0"]);
  assert.deepEqual(versionsOf(rootLock, "write-fonts"), ["0.56.0"]);
  assert.deepEqual(versionsOf(rootLock, "font-types"), ["0.12.7"]);

  assert.deepEqual(versionsOf(quicklookLock, "usvg"), ["0.45.1", "0.47.0"]);
  assert.deepEqual(versionsOf(quicklookLock, "resvg"), ["0.45.1", "0.47.0"]);
  assert.deepEqual(versionsOf(quicklookLock, "read-fonts"), ["0.47.0"]);
  assert.deepEqual(versionsOf(quicklookLock, "skrifa"), ["0.50.0"]);
  assert.deepEqual(versionsOf(quicklookLock, "write-fonts"), ["0.56.0"]);
  assert.deepEqual(versionsOf(quicklookLock, "font-types"), ["0.12.7"]);

  for (const [lockRel, packages] of [[ROOT_LOCK, rootLock], [QUICKLOOK_LOCK, quicklookLock]]) {
    assert.equal(hasDependency(packages, "rhwp", "usvg 0.45.1"), true, `${lockRel}: pinned engine still parses PDF pages with usvg 0.45.1`);
    assert.equal(hasDependency(packages, "rhwp", "resvg 0.47.0"), true, `${lockRel}: pinned engine draws metafiles with resvg 0.47.0`);
    assert.equal(hasDependency(packages, "rhwp-svg2pdf", "usvg 0.45.1"), true, `${lockRel}: pinned engine's vendored PDF writer stays on usvg 0.45.1`);
    assert.equal(hasDependency(packages, "rhwp-svg2pdf", "resvg 0.45.1"), true, `${lockRel}: pinned engine's vendored PDF writer stays on resvg 0.45.1`);
    assert.equal(hasDependency(packages, "rhwp-svg2pdf", "subsetter"), true, `${lockRel}: pinned engine's vendored PDF writer uses the patched subsetter`);
    assert.equal(hasDependency(packages, "svg2pdf", "subsetter"), true, `${lockRel}: workspace PDF writer uses the patched subsetter`);
  }
});
