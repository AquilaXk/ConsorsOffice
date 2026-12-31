import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  MAX_COMPONENTS,
  MAX_FILE_BYTES,
  generateSbom,
  parseCargoLock,
  parseSriIntegrity,
} from "./generate-sbom.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(REPO, "scripts/generate-sbom.mjs");

function withTempDir(callback) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "generate-sbom-test-"));
  try {
    return callback(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function writeFile(root, rel, content) {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

function validFixtureRepo(root) {
  const sha = "a".repeat(64);
  const sha512B64 = Buffer.from("b".repeat(64), "utf8").toString("base64");
  writeFile(
    root,
    "Cargo.toml",
    [
      "[workspace]",
      'members = ["crates/consorsoffice-app"]',
      "",
      "[workspace.package]",
      'version = "1.2.3"',
      'license = "Apache-2.0"',
      "",
    ].join("\n"),
  );
  writeFile(
    root,
    "Cargo.lock",
    [
      "version = 4",
      "",
      "[[package]]",
      'name = "consorsoffice-app"',
      'version = "1.2.3"',
      "",
      "[[package]]",
      'name = "demo-crate"',
      'version = "0.5.0"',
      'source = "registry+https://github.com/rust-lang/crates.io-index"',
      `checksum = "${sha}"`,
      "",
    ].join("\n"),
  );
  writeFile(
    root,
    "apps/hwp-studio/package-lock.json",
    JSON.stringify({
      name: "demo-studio",
      version: "0.1.0",
      lockfileVersion: 3,
      packages: {
        "": { name: "demo-studio", version: "0.1.0", license: "Apache-2.0" },
        "node_modules/@demo/pkg": {
          version: "2.0.1",
          integrity: `sha512-${sha512B64}`,
          license: "MIT",
        },
      },
    }),
  );
  writeFile(
    root,
    "assets/fonts/fonts.json",
    JSON.stringify({
      schemaVersion: 1,
      fonts: [
        {
          file: "DemoFont-Regular.woff2",
          family: "Demo Font",
          style: "Regular",
          license: "OFL-1.1",
          sha256: sha,
          bytes: 1234,
        },
      ],
    }),
  );
  writeFile(
    root,
    "crates/consorsoffice-app/ui/vendor/demo-ui-lib/PROVENANCE.json",
    JSON.stringify({
      name: "demo-ui-lib",
      version: "3.1.4",
      license: "MIT",
      npmIntegrity: `sha512-${sha512B64}`,
      files: {
        "demo.js": { bytes: 100, sha256: sha },
      },
      unmodified: true,
    }),
  );
}

test("generates a deterministic CycloneDX 1.5 SBOM for the real repository with all four sources and zero GPL/AGPL", () => {
  const first = generateSbom(REPO);
  const second = generateSbom(REPO);
  assert.deepEqual(first, second, "SBOM output must be strictly deterministic");
  assert.equal(JSON.stringify(first), JSON.stringify(second));

  assert.equal(first.bomFormat, "CycloneDX");
  assert.equal(first.specVersion, "1.5");
  assert.equal(first.version, 1);
  assert.match(first.serialNumber, /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

  assert.equal(first.metadata.component.name, "ConsorsOffice");
  assert.match(first.metadata.component.version, /^\d+\.\d+\.\d+/);
  assert.deepEqual(first.metadata.component.licenses, [{ license: { id: "Apache-2.0" } }]);

  assert.ok(Array.isArray(first.components) && first.components.length >= 100, `expected >= 100 components, got ${first.components.length}`);

  const sources = new Map();
  for (const component of first.components) {
    assert.ok(component.name && component.version && component.purl, `component missing fields: ${JSON.stringify(component)}`);
    const src = component.properties?.find((p) => p.name === "consorsoffice:source")?.value ?? "unknown";
    sources.set(src, (sources.get(src) ?? 0) + 1);
    for (const lic of component.licenses ?? []) {
      const value = lic.license?.id ?? lic.expression ?? "";
      assert.doesNotMatch(value, /(?:^|[^A-Za-z])A?GPL(?:-[0-9.]+)?(?![A-Za-z0-9])/i, `prohibited copyleft license in ${component.purl}: ${value}`);
    }
  }
  assert.ok((sources.get("cargo-lock") ?? 0) >= 50, "includes Rust crates from Cargo.lock");
  assert.ok((sources.get("npm-lock") ?? 0) >= 10, "includes npm dependencies from apps/hwp-studio/package-lock.json");
  assert.equal(sources.get("bundled-font"), 20, "includes all 20 bundled OFL-1.1 fonts from assets/fonts/fonts.json");
  assert.ok((sources.get("ui-vendor") ?? 0) >= 2, "includes vendored UI libraries");

  const purls = first.components.map((c) => c.purl);
  const sortedPurls = [...purls].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  assert.deepEqual(purls, sortedPurls, "components are sorted deterministically by purl");
  assert.equal(new Set(purls).size, purls.length, "component purls are unique");
});

test("parseSriIntegrity decodes sha256 and sha512 SRI hashes and rejects malformed values", () => {
  const bytes = Buffer.from("hello-cyclonedx", "utf8");
  const sha512Hex = crypto.createHash("sha512").update(bytes).digest("hex");
  const sha512B64 = Buffer.from(sha512Hex, "hex").toString("base64");
  assert.deepEqual(parseSriIntegrity(`sha512-${sha512B64}`), { alg: "SHA-512", content: sha512Hex });

  const sha256Hex = crypto.createHash("sha256").update(bytes).digest("hex");
  const sha256B64 = Buffer.from(sha256Hex, "hex").toString("base64");
  assert.deepEqual(parseSriIntegrity(`sha256-${sha256B64}`), { alg: "SHA-256", content: sha256Hex });

  assert.throws(() => parseSriIntegrity("md5-AAAA"), /unsupported SRI algorithm/);
  assert.throws(() => parseSriIntegrity("notsri"), /malformed SRI integrity/);
  assert.throws(() => parseSriIntegrity("sha256-!bad!"), /malformed SRI integrity base64/);
});

test("parseCargoLock extracts packages and rejects malformed lockfiles", () => {
  const pkgs = parseCargoLock('version = 4\n\n[[package]]\nname = "a"\nversion = "1.0.0"\nchecksum = "' + "0".repeat(64) + '"\n');
  assert.equal(pkgs.length, 1);
  assert.equal(pkgs[0].name, "a");
  assert.throws(() => parseCargoLock("version = 4\n"), /contains no \[\[package\]\] entries/);
  assert.throws(
    () => parseCargoLock('[[package]]\nname = "a"\nversion = "1.0.0"\nchecksum = "not-hex"\n'),
    /invalid Cargo\.lock checksum/,
  );
});

test("fails closed on missing, corrupt, oversized inputs and component cap", () => {
  withTempDir((dir) => {
    validFixtureRepo(dir);
    const bom = generateSbom(dir);
    assert.equal(bom.metadata.component.version, "1.2.3");
    assert.equal(bom.components.length, 4);
  });

  withTempDir((dir) => {
    validFixtureRepo(dir);
    fs.rmSync(path.join(dir, "Cargo.lock"));
    assert.throws(() => generateSbom(dir), /required SBOM input missing: Cargo\.lock/);
  });

  withTempDir((dir) => {
    validFixtureRepo(dir);
    writeFile(dir, "apps/hwp-studio/package-lock.json", "{broken json");
    assert.throws(() => generateSbom(dir), /invalid JSON/);
  });

  withTempDir((dir) => {
    validFixtureRepo(dir);
    assert.throws(() => generateSbom(dir, { maxFileBytes: 10 }), /exceeds max size/);
    assert.throws(() => generateSbom(dir, { maxComponents: 2 }), /exceeds component cap/);
  });

  assert.equal(MAX_FILE_BYTES, 16 * 1024 * 1024);
  assert.equal(MAX_COMPONENTS, 10_000);
});

test("CLI writes deterministic SBOM to --output and prints to stdout when omitted, failing closed on bad args", () => {
  withTempDir((dir) => {
    const outPath = path.join(dir, "nested", "sbom.cdx.json");
    const runFile = spawnSync(process.execPath, [SCRIPT, "--output", outPath], { cwd: REPO, encoding: "utf8" });
    assert.equal(runFile.status, 0, runFile.stderr);
    const fromFile = fs.readFileSync(outPath, "utf8");

    const runStdout = spawnSync(process.execPath, [SCRIPT], { cwd: REPO, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
    assert.equal(runStdout.status, 0, runStdout.stderr);
    assert.equal(fromFile, runStdout.stdout, "file output and stdout output are byte-identical");

    const badArg = spawnSync(process.execPath, [SCRIPT, "--unknown"], { cwd: REPO, encoding: "utf8" });
    assert.equal(badArg.status, 1);
    assert.match(badArg.stderr, /unknown argument/);
  });
});
