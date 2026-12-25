import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// Contract for the repository license metadata (PD-187): the root LICENSE and NOTICE texts, the
// Cargo workspace/member licenses and the project package manifests all name the same license, and
// THIRD_PARTY_NOTICES.md names every vendored directory without pointing at removed paths.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8").replaceAll("\r\n", "\n");
const exists = (rel) => fs.existsSync(path.join(ROOT, rel));

function cargoSection(text, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`^\\[${escaped}\\]\\n([\\s\\S]*?)(?=^\\[|(?![\\s\\S]))`, "m").exec(text);
  return match?.[1] ?? "";
}

function workspaceLicense(cargoText) {
  return /^license\s*=\s*"([^"]+)"$/m.exec(cargoSection(cargoText, "workspace.package"))?.[1] ?? null;
}

function packageManifestLicense(cargoText) {
  const section = cargoSection(cargoText, "package");
  const explicit = /^license\s*=\s*"([^"]+)"$/m.exec(section)?.[1] ?? null;
  const inherited = /^license\.workspace\s*=\s*true$/m.test(section);
  return { explicit, inherited };
}

function projectPackageFiles(dir = ROOT, rel = "", out = []) {
  const skip = new Set([".git", ".worktrees", "node_modules", "target", "dist", ".build", ".astro", "third_party", "vendor"]);
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!skip.has(entry.name)) projectPackageFiles(path.join(dir, entry.name), rel ? `${rel}/${entry.name}` : entry.name, out);
    } else if (entry.isFile() && entry.name === "package.json") {
      out.push(rel ? `${rel}/package.json` : "package.json");
    }
  }
  return out;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

test("the root LICENSE is the full Apache-2.0 text and NOTICE carries the same copyright line and references existing files", () => {
  const license = read("LICENSE");
  assert.ok(license.length > 10000, "LICENSE must hold the full Apache-2.0 text");
  for (const marker of [
    "Apache License",
    "Version 2.0, January 2004",
    "http://www.apache.org/licenses/",
    "TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION",
    "1. Definitions.",
    "9. Accepting Warranty or Additional Liability.",
    "END OF TERMS AND CONDITIONS",
    "APPENDIX: How to apply the Apache License to your work.",
    "http://www.apache.org/licenses/LICENSE-2.0",
  ]) {
    assert.ok(license.includes(marker), `LICENSE must contain '${marker}'`);
  }
  assert.doesNotMatch(license, /^MIT License$/m, "LICENSE must not still be the MIT text");

  const appendix = license.split("END OF TERMS AND CONDITIONS").at(-1);
  const holder = /^\s*Copyright (\d{4} .+)$/m.exec(appendix)?.[1]?.trim() ?? null;
  assert.ok(holder, "LICENSE appendix must fill in the copyright line");

  const notice = read("NOTICE").trimEnd();
  const lines = notice.split("\n").filter((line) => line.trim() !== "");
  assert.equal(lines[0], "ConsorsOffice");
  assert.equal(lines[1], `Copyright ${holder}`);
  assert.equal(lines[2], "This product is licensed under the Apache License, Version 2.0 (see LICENSE).");
  assert.equal(lines[3], "Sources and licenses of third-party code are listed in THIRD_PARTY_NOTICES.md.");
  assert.equal(lines.length, 4, "NOTICE holds only the product name, copyright line and the two reference lines");

  assert.ok(exists("LICENSE") && exists("THIRD_PARTY_NOTICES.md"));
});

test("Cargo workspace, member crates and project package manifests declare the same repository license", () => {
  const cargo = read("Cargo.toml");
  const license = workspaceLicense(cargo);
  assert.equal(license, "Apache-2.0");

  const membersBlock = /^members\s*=\s*\[([\s\S]*?)^\]/m.exec(cargoSection(cargo, "workspace"))?.[1] ?? "";
  const members = [...membersBlock.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
  assert.ok(members.length >= 5, "the workspace members list must be readable");
  for (const member of members) {
    const { explicit, inherited } = packageManifestLicense(read(`${member}/Cargo.toml`));
    assert.ok(inherited || explicit === license, `${member}/Cargo.toml must inherit or declare ${license}`);
    if (inherited) assert.equal(explicit, null, `${member}/Cargo.toml must not override license.workspace`);
  }

  for (const rel of ["apps/quicklook/rust/Cargo.toml", "fuzz/Cargo.toml"]) {
    const { explicit } = packageManifestLicense(read(rel));
    assert.equal(explicit, license, `${rel} must declare ${license}`);
  }

  const packages = projectPackageFiles().sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  assert.ok(packages.length >= 3, "project package manifests must be discoverable");
  for (const rel of packages) {
    const pkg = JSON.parse(read(rel));
    assert.equal(pkg.license, license, `${rel} must declare ${license}`);
    const lockRel = rel.replace(/package\.json$/, "package-lock.json");
    if (!exists(lockRel)) continue;
    const lock = JSON.parse(read(lockRel));
    assert.equal(lock.packages?.[""]?.name, pkg.name, `${lockRel} root package must name ${pkg.name}`);
    assert.equal(lock.packages?.[""]?.license, pkg.license, `${lockRel} root package must declare ${pkg.license}`);
  }
});

test("THIRD_PARTY_NOTICES names every vendored directory and every referenced vendor path exists", () => {
  const notices = read("THIRD_PARTY_NOTICES.md");
  assert.ok(notices.startsWith("# Third-Party Notices\n"));
  assert.ok(notices.length > 10000);

  const vendorDirs = fs
    .readdirSync(path.join(ROOT, "vendor"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  assert.ok(vendorDirs.length >= 3);
  for (const name of vendorDirs) {
    assert.match(
      notices,
      new RegExp(`(?:^|[\`\\s])vendor/${escapeRegExp(name)}(?=[/\`\\s.,;)]|$)`),
      `THIRD_PARTY_NOTICES.md must name the vendored directory vendor/${name}`,
    );
  }

  const referenced = new Set();
  for (const match of notices.matchAll(/(?:^|[`\s])vendor\/([A-Za-z0-9._-]+)(?=[/`\s.,;)]|$)/gm)) {
    referenced.add(match[1]);
  }
  for (const name of referenced) {
    assert.ok(exists(`vendor/${name}`), `THIRD_PARTY_NOTICES.md references missing vendor/${name}`);
  }
});
