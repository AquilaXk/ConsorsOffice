// Contract for the glib 0.18.5 dependency advisory tracked from PD-436 (PD-435 kept it, PD-652 rechecks
// it). Cargo.lock resolves one glib 0.18.5 under the GTK3 gtk 0.18.2 stack pulled by Tauri and the
// Linux-only gtk dependency of the desktop shell. No workspace crate declares or calls glib directly,
// and the root lockfile stays in the dependency security scan. Any move to gtk4/glib 0.20 or a glib
// 0.18 patch changes this lock and fails the test so the policy decision is revisited.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));
const WORKSPACE_PACKAGES = [
  "consorsoffice-desktop",
  "consorsoffice-formats",
  "consorsoffice-sheet",
  "consorsoffice-layout",
  "consorsoffice-app",
];

export function parseLockPackages(text) {
  const packages = [];
  for (const block of text.split(/\n\[\[package\]\]\n/).slice(1)) {
    const name = /^name = "([^"]+)"$/m.exec(block)?.[1];
    const version = /^version = "([^"]+)"$/m.exec(block)?.[1];
    assert.ok(name && version, "every Cargo.lock package has a name and a version");
    const depsBlock = /\ndependencies = \[\n([\s\S]*?)\n\]/.exec(block)?.[1] ?? "";
    const dependencies = [...depsBlock.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
    packages.push({ name, version, dependencies });
  }
  return packages;
}

function compareCodeUnits(a, b) {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

function versionsOf(packages, name) {
  return packages.filter((pkg) => pkg.name === name).map((pkg) => pkg.version).sort(compareCodeUnits);
}

function singlePackage(packages, name) {
  const matches = packages.filter((pkg) => pkg.name === name);
  assert.equal(matches.length, 1, `Cargo.lock must have exactly one ${name} package, found ${matches.length}`);
  return matches[0];
}

function hasDependency(packages, from, to) {
  return singlePackage(packages, from).dependencies.some((dep) => dep === to || dep.startsWith(`${to} `));
}

function collectRustFiles(dir, collected = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectRustFiles(full, collected);
    else if (entry.isFile() && entry.name.endsWith(".rs")) collected.push(full);
  }
  return collected;
}

test("Cargo.lock keeps one glib 0.18.5 on the GTK3 stack below Tauri and the desktop shell", () => {
  const packages = parseLockPackages(read("Cargo.lock"));
  assert.deepEqual(versionsOf(packages, "glib"), ["0.18.5"]);
  for (const pkg of packages.filter((entry) => entry.name.startsWith("glib"))) {
    assert.match(pkg.version, /^0\.18\./, `${pkg.name} ${pkg.version} must stay in the 0.18 line until gtk moves`);
  }
  const gtk = singlePackage(packages, "gtk");
  assert.match(gtk.version, /^0\.18\./, "gtk must stay in the 0.18 line; moving to gtk4/glib 0.20 needs PD-652 revisited");
  const tauri = singlePackage(packages, "tauri");
  assert.match(tauri.version, /^2\./);

  assert.ok(hasDependency(packages, "consorsoffice-desktop", "tauri"));
  assert.ok(hasDependency(packages, "consorsoffice-desktop", "gtk"));
  assert.ok(hasDependency(packages, "tauri", "gtk"));
  assert.ok(hasDependency(packages, "tauri", "webkit2gtk"));
  for (const crateName of ["tao", "wry", "tauri-runtime-wry"]) {
    assert.ok(hasDependency(packages, crateName, "gtk"), `${crateName} resolves gtk 0.18`);
  }
  for (const crateName of ["gtk", "webkit2gtk", "gdk", "gio", "pango", "atk"]) {
    assert.ok(hasDependency(packages, crateName, "glib"), `${crateName} resolves glib 0.18`);
  }
  assert.ok(hasDependency(packages, "tauri-plugin-dialog", "rfd"));
  assert.ok(hasDependency(packages, "rfd", "gtk-sys"));
  assert.ok(hasDependency(packages, "rfd", "glib-sys"));
});

test("no workspace crate declares or calls glib directly and only the Linux shell declares gtk 0.18", () => {
  const manifests = ["Cargo.toml", ...fs.readdirSync(path.join(REPO, "crates"))
    .map((name) => `crates/${name}/Cargo.toml`)
    .filter((rel) => fs.existsSync(path.join(REPO, rel)))];
  assert.equal(manifests.length, 1 + WORKSPACE_PACKAGES.length);
  for (const rel of manifests) {
    assert.doesNotMatch(
      read(rel),
      /^\s*glib(?:-sys|-macros)?\s*=/m,
      `${rel} must not declare glib directly (glib stays an indirect GTK3 dependency)`,
    );
  }

  const desktopManifest = read("crates/consorsoffice-desktop/Cargo.toml");
  const linuxSection = /\[target\.'cfg\(target_os = "linux"\)'\.dependencies\]\n([\s\S]*?)(?=\n\[|$)/.exec(desktopManifest)?.[1] ?? "";
  assert.match(linuxSection, /^\s*gtk\s*=\s*"0\.18"\s*$/m, "the desktop shell's gtk 0.18 dependency is Linux-only");
  assert.doesNotMatch(linuxSection, /\bglib\b/);

  for (const file of collectRustFiles(path.join(REPO, "crates"))) {
    const rel = path.relative(REPO, file).replaceAll("\\", "/");
    const source = read(rel);
    assert.doesNotMatch(
      source,
      /\bglib\s*::|\buse\s+glib\b|\bextern\s+crate\s+glib\b/,
      `${rel} must not call glib directly`,
    );
  }

  const focus = read("crates/consorsoffice-desktop/src/window_commands/focus.rs");
  assert.match(focus, /use gtk::prelude::GtkWindowExt;/);
  assert.match(focus, /win\.gtk_window\(\)/);
});

test("workspace lockfile entries have no direct glib edge and separate lockfiles stay free of the GTK stack", () => {
  const packages = parseLockPackages(read("Cargo.lock"));
  for (const name of WORKSPACE_PACKAGES) {
    const pkg = singlePackage(packages, name);
    assert.equal(
      pkg.dependencies.some((dep) => dep === "glib" || dep.startsWith("glib ")),
      false,
      `${name} must not depend on glib in Cargo.lock`,
    );
  }
  for (const rel of ["apps/quicklook/rust/Cargo.lock", "fuzz/Cargo.lock"]) {
    const other = parseLockPackages(read(rel));
    for (const forbidden of ["glib", "gtk", "tauri"]) {
      assert.deepEqual(versionsOf(other, forbidden), [], `${rel} has no ${forbidden} package`);
    }
  }
});

test("the dependency security workflow keeps the root Cargo.lock in scope", () => {
  const workflow = read(".github/workflows/security.yml");
  const trivyJob = workflow.slice(workflow.indexOf("  trivy:"), workflow.indexOf("  semgrep:"));
  const skipFiles = /skip-files:\s*"([^"]*)"/.exec(trivyJob)?.[1] ?? "";
  assert.ok(skipFiles, "the Trivy job names the skipped files");
  assert.deepEqual(skipFiles.split(","), [
    "third_party/rhwp/Cargo.lock",
    "third_party/rhwp/vendor/rhwp-pdf-import-backend/Cargo.lock",
  ]);
  assert.equal(skipFiles.split(",").includes("Cargo.lock"), false, "the root Cargo.lock is scanned");
  assert.match(trivyJob, /severity:\s*CRITICAL,HIGH/);
  assert.match(trivyJob, /ignore-unfixed:\s*true/);
});

test("PD-652 records the glib 0.18.5 decision and its revisit condition", () => {
  const policy = read("docs/policy-decisions.md");
  const start = policy.indexOf("## PD-652:");
  assert.ok(start >= 0, "docs/policy-decisions.md has the PD-652 entry");
  const next = policy.indexOf("\n## PD-", start + 1);
  const section = policy.slice(start, next < 0 ? undefined : next);
  for (const token of [
    "glib",
    "0.18.5",
    "gtk",
    "0.18.2",
    "tauri",
    "Cargo.lock",
    "crates/consorsoffice-desktop/Cargo.toml",
    "window_commands/focus.rs",
    "PD-435",
    "PD-436",
    "scripts/test-glib-version-pd652.mjs",
    "Revisit when",
    "gtk4",
    "미확인",
  ]) {
    assert.ok(section.includes(token), `PD-652 names ${token}`);
  }
});
