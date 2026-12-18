import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_GLIBC,
  binaryGlibcProblems,
  compareGlibcVersions,
  glibcCeilingProblems,
  parseGlibcVersions,
} from "./check-linux-glibc.mjs";

test("GLIBC symbol versions are parsed from tool output, deduplicated and sorted", () => {
  const output = [
    "Version needs section '.gnu.version_r' contains 2 entries:",
    "  0x0010:   Name: GLIBC_2.34  Flags: none  Version: 4",
    "  0x0010:   Name: GLIBC_2.2.5  Flags: none  Version: 2",
    "  0x0010:   Name: GLIBC_2.34  Flags: none  Version: 5",
  ].join("\n");
  assert.deepEqual(parseGlibcVersions(output), ["2.2.5", "2.34"]);
  assert.deepEqual(parseGlibcVersions("no versions here"), []);
});

test("GLIBC versions compare numerically, including three-part versions", () => {
  assert.equal(compareGlibcVersions("2.35", "2.35"), 0);
  assert.equal(compareGlibcVersions("2.34", "2.35"), -1);
  assert.equal(compareGlibcVersions("2.36", "2.35"), 1);
  assert.equal(compareGlibcVersions("2.2.5", "2.34"), -1);
  assert.equal(compareGlibcVersions("2.38.1", "2.35"), 1);
  assert.equal(compareGlibcVersions("2.9", "2.35"), -1);
});

test("the ceiling accepts versions up to 2.35 and rejects anything above it", () => {
  assert.equal(MAX_GLIBC, "2.35");
  assert.deepEqual(glibcCeilingProblems(["2.2.5", "2.34", "2.35"]), []);
  const problems = glibcCeilingProblems(["2.34", "2.36", "2.38"], MAX_GLIBC, { label: "ConsorsOffice" }).join("\n");
  assert.match(problems, /ConsorsOffice requires GLIBC_2\.36, above the 2\.35 ceiling/);
  assert.match(problems, /ConsorsOffice requires GLIBC_2\.38, above the 2\.35 ceiling/);
  assert.doesNotMatch(problems, /GLIBC_2\.34/);
});

test("an artifact with no GLIBC symbol versions fails closed unless the caller allows an empty set", () => {
  assert.match(glibcCeilingProblems([]).join("\n"), /no GLIBC symbol versions found/);
  assert.deepEqual(glibcCeilingProblems([], MAX_GLIBC, { allowEmpty: true }), []);
});

test("a binary check reports missing tools instead of passing silently", () => {
  const problems = binaryGlibcProblems("/definitely/missing/binary").join("\n");
  assert.match(problems, /could not inspect|failed on|no GLIBC symbol versions found/);
});
