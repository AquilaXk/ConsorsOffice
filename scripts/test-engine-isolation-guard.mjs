// Step 2/4A/5B/6B/7B Engine Isolation & Cargo Metadata Boundary Guard (PD-1216).
// Enforces:
//   1. `pgx2*` is imported ONLY inside `crates/consorsoffice-formats/src/pages_engine/` (and format_pages tests).
//   2. `docx4*`, `pptx5*`, `xlsx6*` are COMPLETELY REMOVED (Step 5B/6B/7B): ZERO imports anywhere in Rust
//      sources, ZERO Cargo.toml dependencies or `[patch.crates-io]` entries, and ZERO packages in
//      `cargo metadata` across workspace, Quick Look, and fuzz.
//   3. `hwp2x*` has ZERO direct imports or Cargo.toml dependencies outside
//      `crates/consorsoffice-formats/src/hwp_engine/` (and matching format_hwp tests).
//   4. `HWP2X_TEMP_ALLOWLIST` is locked empty (0 files) after Step 4A (`rhwp 0.9.3` migration in
//      `consorsoffice-desktop` and `apps/quicklook/rust`).
//   5. `cargo metadata` confirms workspace dependency boundaries cleanly.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const compareCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const STRICT_ENGINE_RULES = [
  {
    engine: "pgx2",
    pattern: /\bpgx2(?:_[a-z0-9_]+)?::|\buse\s+pgx2(?:_[a-z0-9_]+)?\b|\bextern\s+crate\s+pgx2(?:_[a-z0-9_]+)?\b/g,
    depPrefix: "pgx2",
    allowedPrefixes: [
      "crates/consorsoffice-formats/src/pages_engine/",
      "crates/consorsoffice-formats/tests/format_pages/",
    ],
  },
  {
    engine: "docx4",
    pattern: /\bdocx4(?:_[a-z0-9_]+)?::|\buse\s+docx4(?:_[a-z0-9_]+)?\b|\bextern\s+crate\s+docx4(?:_[a-z0-9_]+)?\b/g,
    depPrefix: "docx4",
    allowedPrefixes: [],
  },
  {
    engine: "pptx5",
    pattern: /\bpptx5(?:_[a-z0-9_]+)?::|\buse\s+pptx5(?:_[a-z0-9_]+)?\b|\bextern\s+crate\s+pptx5(?:_[a-z0-9_]+)?\b/g,
    depPrefix: "pptx5",
    allowedPrefixes: [],
  },
  {
    engine: "xlsx6",
    pattern: /\bxlsx6(?:_[a-z0-9_]+)?::|\buse\s+xlsx6(?:_[a-z0-9_]+)?\b|\bextern\s+crate\s+xlsx6(?:_[a-z0-9_]+)?\b/g,
    depPrefix: "xlsx6",
    allowedPrefixes: [],
  },
];

const HWP2X_PATTERN = /\bhwp2x::|\buse\s+hwp2x\b|\bextern\s+crate\s+hwp2x\b/g;

// Locked empty after Step 4A: zero `hwp2x` callers are permitted outside
// `crates/consorsoffice-formats/src/hwp_engine/` and `crates/consorsoffice-formats/tests/format_hwp/`.
export const HWP2X_TEMP_ALLOWLIST = new Set();

const SCAN_ROOTS = [
  "crates/consorsoffice-formats",
  "crates/consorsoffice-app",
  "crates/consorsoffice-desktop",
  "apps/quicklook/rust",
];

function stripRustCommentsAndStrings(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\n]*/g, "")
    .replace(/"(?:\\.|[^"\\])*"/g, '""');
}

function walkRustFiles(roots) {
  const out = [];
  const visit = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "target" || entry.name === "target-193" || entry.name === "node_modules") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.name.endsWith(".rs")) {
        out.push(path.relative(REPO, full).split(path.sep).join("/"));
      }
    }
  };
  for (const root of roots) visit(path.join(REPO, root));
  return out.sort(compareCodeUnits);
}

/** Pure scanner returning boundary violation messages across `(relPath, source)` Rust file pairs. */
export function findEngineImportViolations(entries) {
  const violations = [];
  for (const [rel, source] of entries) {
    const code = stripRustCommentsAndStrings(source);
    for (const rule of STRICT_ENGINE_RULES) {
      rule.pattern.lastIndex = 0;
      if (!rule.pattern.test(code)) continue;
      const allowed = rule.allowedPrefixes.some((prefix) => rel.startsWith(prefix));
      if (!allowed) {
        const suffix = rule.allowedPrefixes.length > 0
          ? `outside ${rule.allowedPrefixes.join(" or ")}`
          : "(completely removed; zero occurrences permitted)";
        violations.push(`${rel}: forbidden direct '${rule.engine}' import ${suffix}`);
      }
    }
    HWP2X_PATTERN.lastIndex = 0;
    if (HWP2X_PATTERN.test(code)) {
      const inHwpEngine =
        rel.startsWith("crates/consorsoffice-formats/src/hwp_engine/") ||
        rel.startsWith("crates/consorsoffice-formats/tests/format_hwp/");
      if (!inHwpEngine && !HWP2X_TEMP_ALLOWLIST.has(rel)) {
        violations.push(`${rel}: unauthorized new 'hwp2x' caller outside temporary Step 4 allowlist`);
      }
    }
  }
  return violations.sort(compareCodeUnits);
}

/** Pure validator checking parsed `cargo metadata` packages for engine crate boundaries. */
export function findCargoMetadataViolations(metadata) {
  const violations = [];
  const bannedPrefixes = ["docx4", "pptx5", "xlsx6"];
  const strictPrefixes = ["pgx2", "hwp2x"];
  const workspaceMembers = Array.isArray(metadata.workspace_members)
    ? new Set(metadata.workspace_members)
    : null;
  for (const pkg of metadata.packages ?? []) {
    const matchedRemovedPkg = bannedPrefixes.find((p) => pkg.name === p || pkg.name.startsWith(`${p}-`));
    if (matchedRemovedPkg) {
      violations.push(`${pkg.name}: removed legacy engine crate must not appear in cargo metadata`);
    }
    const isWorkspaceMember = workspaceMembers
      ? workspaceMembers.has(pkg.id)
      : pkg.source === undefined || pkg.source === null;
    for (const dep of pkg.dependencies ?? []) {
      const name = dep.name;
      const matchedBanned = bannedPrefixes.find((p) => name === p || name.startsWith(`${p}-`));
      if (matchedBanned) {
        violations.push(`${pkg.name}: forbidden dependency '${name}' (${dep.kind ?? "normal"}) on removed engine '${matchedBanned}'`);
        continue;
      }
      if (!isWorkspaceMember) continue;
      const matchedStrict = strictPrefixes.find((p) => name === p || name.startsWith(`${p}-`));
      if (matchedStrict && pkg.name !== "consorsoffice-formats") {
        violations.push(`${pkg.name}: forbidden dependency '${name}' (${dep.kind ?? "normal"}) outside consorsoffice-formats`);
      }
    }
  }
  return violations.sort(compareCodeUnits);
}

test("strict engine imports (pgx2, docx4, pptx5, xlsx6, hwp2x) and empty hwp2x allowlist hold across all Rust sources", () => {
  assert.equal(HWP2X_TEMP_ALLOWLIST.size, 0, "Step 4A locks HWP2X_TEMP_ALLOWLIST empty");
  const files = walkRustFiles(SCAN_ROOTS);
  assert.ok(files.length > 500, `scanned ${files.length} Rust files`);
  const entries = files.map((rel) => [rel, fs.readFileSync(path.join(REPO, rel), "utf8")]);
  assert.deepEqual(findEngineImportViolations(entries), []);
});

test("Cargo.toml manifests and cargo metadata enforce workspace engine dependency boundaries", () => {
  const rootToml = fs.readFileSync(path.join(REPO, "Cargo.toml"), "utf8");
  const formatsToml = fs.readFileSync(path.join(REPO, "crates/consorsoffice-formats/Cargo.toml"), "utf8");
  const appToml = fs.readFileSync(path.join(REPO, "crates/consorsoffice-app/Cargo.toml"), "utf8");
  const desktopToml = fs.readFileSync(path.join(REPO, "crates/consorsoffice-desktop/Cargo.toml"), "utf8");
  const quicklookToml = fs.readFileSync(path.join(REPO, "apps/quicklook/rust/Cargo.toml"), "utf8");

  // Removed legacy xlsx6 crates must have ZERO manifest references anywhere.
  for (const [name, toml] of [
    ["root Cargo.toml", rootToml],
    ["consorsoffice-formats", formatsToml],
    ["consorsoffice-app", appToml],
    ["consorsoffice-desktop", desktopToml],
    ["apps/quicklook/rust", quicklookToml],
  ]) {
    assert.doesNotMatch(
      toml,
      /^\s*xlsx6(?:-[a-z0-9_-]+)?\s*=/m,
      `${name} Cargo.toml must not depend on removed xlsx6*`,
    );
  }

  for (const [name, toml] of [
    ["root", rootToml],
    ["consorsoffice-formats", formatsToml],
    ["consorsoffice-app", appToml],
    ["consorsoffice-desktop", desktopToml],
    ["apps/quicklook/rust", quicklookToml],
  ]) {
    assert.doesNotMatch(
      toml,
      /^\s*(?:docx4|pptx5)(?:-[a-z0-9_-]+)?\s*=/m,
      `${name} Cargo.toml must not declare any docx4* or pptx5* dependency or patch (Step 6B/7B)`,
    );
  }

  for (const [name, toml] of [
    ["consorsoffice-app", appToml],
    ["consorsoffice-desktop", desktopToml],
    ["apps/quicklook/rust", quicklookToml],
  ]) {
    for (const forbidden of ["pgx2", "docx4", "xlsx6", "hwp2x"]) {
      assert.doesNotMatch(
        toml,
        new RegExp(`^\\s*${forbidden}(?:-[a-z0-9_-]+)?\\s*=`, "m"),
        `${name} Cargo.toml must not depend on ${forbidden}*`,
      );
    }
  }

  for (const manifest of ["Cargo.toml", "apps/quicklook/rust/Cargo.toml", "fuzz/Cargo.toml"]) {
    const res = spawnSync(
      "cargo",
      ["metadata", "--manifest-path", manifest, "--format-version", "1", "--locked"],
      {
        cwd: REPO,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      },
    );
    assert.equal(res.status, 0, `cargo metadata (${manifest}) failed: ${res.stderr}`);
    const metadata = JSON.parse(res.stdout);
    assert.deepEqual(
      findCargoMetadataViolations(metadata),
      [],
      `engine isolation metadata violations in ${manifest}`,
    );
  }
});

test("engine isolation guard rejects injected xlsx6, pgx2, docx4, pptx5, and new hwp2x leaks", () => {
  const injected = findEngineImportViolations([
    ["crates/consorsoffice-formats/src/sheet_engine/leak.rs", "fn f() { let _ = xlsx6::formula::parse_formula(\"=1\"); }"],
    ["crates/consorsoffice-app/src/sheet_session_json.rs", "fn f() { let _ = xlsx6::formula::parse_formula(\"=1\"); }"],
    ["crates/consorsoffice-formats/src/doc_engine/leak.rs", "use pgx2::Document;"],
    ["crates/consorsoffice-formats/src/doc_engine/docx4_leak.rs", "use docx4::Docx;"],
    ["crates/consorsoffice-desktop/src/new_hwp_caller.rs", "use hwp2x::RenderProfile;"],
    ["crates/consorsoffice-formats/src/slide_engine/leak.rs", "use pptx5::engine::Slide;"],
  ]);
  assert.equal(injected.length, 6);
  assert.match(injected[0], /consorsoffice-app\/src\/sheet_session_json\.rs.*xlsx6/);
  assert.match(injected[1], /consorsoffice-desktop\/src\/new_hwp_caller\.rs.*hwp2x/);
  assert.match(injected[2], /consorsoffice-formats\/src\/doc_engine\/docx4_leak\.rs.*docx4/);
  assert.match(injected[3], /consorsoffice-formats\/src\/doc_engine\/leak\.rs.*pgx2/);
  assert.match(injected[4], /consorsoffice-formats\/src\/sheet_engine\/leak\.rs.*xlsx6/);
  assert.match(injected[5], /consorsoffice-formats\/src\/slide_engine\/leak\.rs.*pptx5/);

  const metaViolations = findCargoMetadataViolations({
    packages: [
      {
        name: "consorsoffice-formats",
        dependencies: [
          { name: "docx4", kind: null },
          { name: "pptx5", kind: null },
          { name: "xlsx6", kind: null },
        ],
      },
      {
        name: "consorsoffice-app",
        dependencies: [
          { name: "xlsx6", kind: null },
          { name: "hwp2x", kind: "dev" },
        ],
      },
      {
        name: "consorsoffice-desktop",
        dependencies: [
          { name: "pgx2-model", kind: null },
          { name: "hwp2x", kind: null },
        ],
      },
    ],
  });
  assert.equal(metaViolations.length, 7);
});
