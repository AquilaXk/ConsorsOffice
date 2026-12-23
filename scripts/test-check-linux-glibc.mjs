import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  MAX_GLIBC,
  binaryGlibcProblems,
  compareGlibcVersions,
  glibcCeilingProblems,
  parseGlibcVersions,
  runCli,
} from "./check-linux-glibc.mjs";

const fakeSpawn = (handlers) => (command, args) => {
  const handler = handlers[command];
  if (typeof handler === "function") return handler(args);
  return handler;
};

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

test("binaryGlibcProblems passes at the ceiling and fails above it using injected tool output", () => {
  const ok = binaryGlibcProblems("ConsorsOffice", {
    spawn: fakeSpawn({
      readelf: { status: 0, stdout: "Name: GLIBC_2.2.5\nName: GLIBC_2.34\nName: GLIBC_2.35\n", stderr: "" },
    }),
  });
  assert.deepEqual(ok, []);
  const above = binaryGlibcProblems("ConsorsOffice", {
    spawn: fakeSpawn({
      readelf: { status: 0, stdout: "Name: GLIBC_2.34\nName: GLIBC_2.36\n", stderr: "" },
    }),
  }).join("\n");
  assert.match(above, /ConsorsOffice requires GLIBC_2\.36, above the 2\.35 ceiling/);
  assert.doesNotMatch(above, /GLIBC_2\.34/);
});

test("binaryGlibcProblems falls back to objdump when readelf is missing and fails when both tools are missing", () => {
  const fallback = binaryGlibcProblems("ConsorsOffice", {
    spawn: fakeSpawn({
      readelf: { error: new Error("spawnSync readelf ENOENT") },
      objdump: { status: 0, stdout: "GLIBC_2.34 (GLIBC_2.34) 0x0\n", stderr: "" },
    }),
  });
  assert.deepEqual(fallback, []);
  const missing = binaryGlibcProblems("ConsorsOffice", {
    spawn: fakeSpawn({
      readelf: { error: new Error("spawnSync readelf ENOENT") },
      objdump: { error: new Error("spawnSync objdump ENOENT") },
    }),
  }).join("\n");
  assert.match(missing, /readelf and objdump could not inspect ConsorsOffice/);
  assert.match(missing, /readelf: spawnSync readelf ENOENT/);
  assert.match(missing, /objdump: spawnSync objdump ENOENT/);
});

test("binaryGlibcProblems fails on empty tool output and on tool failures", () => {
  const empty = binaryGlibcProblems("ConsorsOffice", {
    spawn: fakeSpawn({
      readelf: { status: 0, stdout: "", stderr: "" },
      objdump: { status: 0, stdout: "", stderr: "" },
    }),
  }).join("\n");
  assert.match(empty, /no GLIBC symbol versions found in ConsorsOffice/);
  const failed = binaryGlibcProblems("ConsorsOffice", {
    spawn: fakeSpawn({
      readelf: { status: 1, stdout: "", stderr: "readelf: Error: not an ELF file\n" },
      objdump: { status: 1, stdout: "", stderr: "objdump: not an ELF file\n" },
    }),
  }).join("\n");
  assert.match(failed, /readelf and objdump failed on ConsorsOffice/);
  const noVersionsWithMissingObjdump = binaryGlibcProblems("ConsorsOffice", {
    spawn: fakeSpawn({
      readelf: { status: 0, stdout: "", stderr: "" },
      objdump: { error: new Error("spawnSync objdump ENOENT") },
    }),
  }).join("\n");
  assert.match(noVersionsWithMissingObjdump, /objdump could not inspect ConsorsOffice/);
});

test("the CLI returns exit code 0 on success and 1 on violations or usage errors", () => {
  const calls = [];
  const successLogs = [];
  const errors = [];
  const code = runCli(["--ceiling", "2.35", "ConsorsOffice"], {
    checkBinary: (binary, options) => {
      calls.push({ binary, options });
      return [];
    },
    log: (line) => successLogs.push(line),
    error: (line) => errors.push(line),
  });
  assert.equal(code, 0);
  assert.deepEqual(calls, [{ binary: "ConsorsOffice", options: { ceiling: "2.35" } }]);
  assert.match(successLogs.join("\n"), /ConsorsOffice: GLIBC <= 2\.35 ok/);
  assert.deepEqual(errors, []);

  const violationErrors = [];
  const violation = runCli(["ConsorsOffice"], {
    checkBinary: () => ["ConsorsOffice requires GLIBC_2.36, above the 2.35 ceiling"],
    log: () => assert.fail("a failing check must not log success"),
    error: (line) => violationErrors.push(line),
  });
  assert.equal(violation, 1);
  assert.match(violationErrors.join("\n"), /::error::ConsorsOffice requires GLIBC_2\.36/);

  for (const args of [[], ["--ceiling", "2.35"], ["--unknown", "x"], ["--ceiling", "bad", "ConsorsOffice"]]) {
    const usageErrors = [];
    assert.equal(runCli(args, { error: (line) => usageErrors.push(line) }), 1, `args ${JSON.stringify(args)} fail closed`);
    assert.match(usageErrors.join("\n"), /::error::/);
  }
});

test(
  "the CLI process exits 0 at the ceiling and non-zero above it or when inspection tools are missing",
  { skip: process.platform === "win32" },
  () => {
    const script = fileURLToPath(new URL("./check-linux-glibc.mjs", import.meta.url));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "glibc-cli-"));
    try {
      const bin = path.join(dir, "bin");
      const emptyBin = path.join(dir, "empty-bin");
      fs.mkdirSync(bin);
      fs.mkdirSync(emptyBin);
      fs.writeFileSync(path.join(bin, "readelf"), "#!/bin/sh\nprintf 'Name: GLIBC_%s\\n' \"$FAKE_GLIBC\"\n", { mode: 0o755 });
      fs.writeFileSync(path.join(bin, "objdump"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
      const binary = path.join(dir, "ConsorsOffice");
      fs.writeFileSync(binary, "not a real ELF, the fake readelf answers");

      const run = (glibc, pathValue) =>
        spawnSync(process.execPath, [script, binary], {
          encoding: "utf8",
          env: { ...process.env, PATH: pathValue, FAKE_GLIBC: glibc },
        });

      const ok = run("2.35", `${bin}${path.delimiter}${process.env.PATH}`);
      assert.equal(ok.status, 0, ok.stderr);
      assert.match(ok.stdout, /ConsorsOffice: GLIBC <= 2\.35 ok/);

      const above = run("2.36", `${bin}${path.delimiter}${process.env.PATH}`);
      assert.equal(above.status, 1);
      assert.match(above.stderr, /::error::ConsorsOffice requires GLIBC_2\.36, above the 2\.35 ceiling/);

      const empty = run("", `${bin}${path.delimiter}${process.env.PATH}`);
      assert.equal(empty.status, 1);
      assert.match(empty.stderr, /::error::readelf and objdump failed on \S*ConsorsOffice/);

      const missing = run("2.35", emptyBin);
      assert.equal(missing.status, 1);
      assert.match(missing.stderr, /::error::readelf and objdump could not inspect \S*ConsorsOffice/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
);
