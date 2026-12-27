import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// PD-715: Rust integration tests are grouped into one main.rs harness per domain. The contract fixes
// the target list, the binary cap, and that every test module file stays registered in its harness.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const HARNESSES = {
  formats: {
    format_core: { modules: 37, tests: 259 },
    format_doc: { modules: 58, tests: 458 },
    format_hwp: { modules: 11, tests: 100 },
    format_pages: { modules: 23, tests: 179 },
    format_sheet: { modules: 72, tests: 509 },
    format_slide: { modules: 23, tests: 175 },
    format_zip: { modules: 2, tests: 3 },
  },
  sheet: {
    sheet_analysis: { modules: 13, tests: 81 },
    sheet_core: { modules: 6, tests: 38 },
    sheet_dynamic: { modules: 20, tests: 132 },
    sheet_formula: { modules: 29, tests: 220 },
    sheet_openformula_conformance: { modules: 16, tests: 873 },
  },
  app: {
    app_copilot: { modules: 26, tests: 133 },
    app_doc: { modules: 39, tests: 163 },
    app_sheet: { modules: 46, tests: 229 },
  },
  desktop: {
    desktop: { modules: 3, tests: 34 },
  },
};

const MAX_TARGETS = 16;
const BASELINE_TESTS = 3576;
const BASELINE_MODULES = 424;
const compareCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function crateTestsDir(crate) {
  return path.join(REPO, "crates", `consorsoffice-${crate}`, "tests");
}

function integrationTargets(crate) {
  const dir = crateTestsDir(crate);
  const targets = [];
  const topLevel = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith(".rs")) topLevel.push(entry.name);
    if (entry.isDirectory() && fs.existsSync(path.join(dir, entry.name, "main.rs"))) {
      targets.push(entry.name);
    }
  }
  return { targets: targets.sort(compareCodeUnits), topLevel: topLevel.sort(compareCodeUnits) };
}

function moduleFiles(dir) {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".rs") && entry.name !== "main.rs")
    .map((entry) => entry.name.slice(0, -3))
    .sort(compareCodeUnits);
}

test("integration test binaries stay grouped into the fixed domain harnesses", () => {
  let targetTotal = 0;
  for (const [crate, expected] of Object.entries(HARNESSES)) {
    const { targets, topLevel } = integrationTargets(crate);
    assert.deepEqual(topLevel, [], `consorsoffice-${crate} must not keep top-level tests/*.rs binaries`);
    assert.deepEqual(
      targets,
      Object.keys(expected).sort(compareCodeUnits),
      `consorsoffice-${crate} integration test target names changed`
    );
    targetTotal += targets.length;
  }
  assert.equal(targetTotal, MAX_TARGETS, `workspace integration test binary count changed (${targetTotal})`);
  assert.ok(targetTotal <= MAX_TARGETS, `integration test binary count ${targetTotal} exceeds cap ${MAX_TARGETS}`);
});

test("every harness registers all of its test modules and preserves test counts", () => {
  let moduleTotal = 0;
  let testTotal = 0;
  for (const [crate, harnesses] of Object.entries(HARNESSES)) {
    for (const [target, expected] of Object.entries(harnesses)) {
      const dir = path.join(crateTestsDir(crate), target);
      const main = fs.readFileSync(path.join(dir, "main.rs"), "utf8");
      const lines = main.split(/\r?\n/);
      const files = moduleFiles(dir);
      moduleTotal += files.length;
      assert.equal(files.length, expected.modules, `${crate}/${target} module count changed`);
      assert.ok(files.length <= expected.modules, `${crate}/${target} gained an unregistered module?`);

      const declared = new Map();
      let testCount = 0;
      for (const stem of files) {
        const declaration = new RegExp(`^mod ${stem};$`, "gm");
        const matches = main.match(declaration) ?? [];
        assert.equal(matches.length, 1, `${crate}/${target} must declare mod ${stem}; exactly once`);
        declared.set(stem, true);
        const source = fs.readFileSync(path.join(dir, `${stem}.rs`), "utf8");
        const count = (source.match(/#\[test\]/g) ?? []).length;
        testCount += count;
        assert.ok(
          count >= 1,
          `${crate}/${target}/${stem} has no #[test] (renamed/deleted test?)`
        );
      }
      assert.equal(declared.size, files.length);
      assert.ok(
        testCount >= expected.tests,
        `${crate}/${target} test count dropped: ${testCount} < baseline ${expected.tests}`
      );
      testTotal += testCount;

      for (let index = 0; index < lines.length; index += 1) {
        const plain = /^mod ([A-Za-z0-9_]+);$/.exec(lines[index]);
        if (plain) {
          const hasPathAttr = /^#\[path = "[^"]+"\]$/.test(lines[index - 1] ?? "");
          assert.ok(
            hasPathAttr || files.includes(plain[1]),
            `${crate}/${target}/main.rs declares mod ${plain[1]}; with no matching test file`
          );
          continue;
        }
        const attr = /^#\[path = "([^"]+)"\]$/.exec(lines[index]);
        if (attr) {
          assert.match(lines[index + 1] ?? "", /^mod [A-Za-z0-9_]+;$/, `${crate}/${target} path mod must follow #[path]`);
          const helper = path.resolve(dir, attr[1]);
          assert.ok(fs.existsSync(helper), `${crate}/${target} path module missing: ${attr[1]}`);
        }
      }
    }
  }
  assert.equal(moduleTotal, BASELINE_MODULES, `test module file count changed (${moduleTotal})`);
  assert.ok(testTotal >= BASELINE_TESTS, `workspace Rust test count dropped: ${testTotal} < ${BASELINE_TESTS}`);
});

test("scripts that inspect moved integration test sources read the harness paths", () => {
  const pageBorder = fs.readFileSync(path.join(REPO, "scripts/test-doc-odt-page-border-pd668.mjs"), "utf8");
  assert.match(
    pageBorder,
    /crates\/consorsoffice-formats\/tests\/format_doc\/doc_page_look_pd446\.rs/
  );
  const rtf = fs.readFileSync(path.join(REPO, "scripts/test-doc-rtf-font-parity.mjs"), "utf8");
  assert.match(
    rtf,
    /crates\/consorsoffice-formats\/tests\/format_doc\/rtf_af_context_pd380\.rs/
  );
});
