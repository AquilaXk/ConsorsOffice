import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  auditWindowsPeArtifacts,
  auditWindowsPeImports,
  bundledRuntimeDlls,
  parsePeImports,
  resolvePeArtifacts,
} from "./audit-windows-pe-imports.mjs";

const SCRIPT = fileURLToPath(new URL("./audit-windows-pe-imports.mjs", import.meta.url));

const PE_OFFSET = 0x40;
const OPTIONAL_OFFSET = PE_OFFSET + 24;
const SECTION_RVA = 0x1000;
const RAW_OFFSET = 0x400;
const RAW_SIZE = 0x1000;

function align8(value) {
  return (value + 7) & ~7;
}

function buildPe({
  machine = 0x8664,
  pe32 = false,
  imports = [],
  boundImports = [],
  delayImports = [],
  garbageAfterImportTerminator = false,
} = {}) {
  const optionalSize = pe32 ? 224 : 240;
  const sectionTable = OPTIONAL_OFFSET + optionalSize;
  const buffer = Buffer.alloc(RAW_OFFSET + RAW_SIZE);
  const imageBase = pe32 ? 0x400000 : 0x140000000;
  const toRva = (offset) => SECTION_RVA + (offset - RAW_OFFSET);

  buffer.write("MZ", 0, "latin1");
  buffer.writeUInt32LE(PE_OFFSET, 0x3c);
  buffer.write("PE\0\0", PE_OFFSET, "latin1");
  buffer.writeUInt16LE(machine, PE_OFFSET + 4);
  buffer.writeUInt16LE(1, PE_OFFSET + 6);
  buffer.writeUInt16LE(optionalSize, PE_OFFSET + 20);
  buffer.writeUInt16LE(pe32 ? 0x10b : 0x20b, OPTIONAL_OFFSET);
  if (pe32) buffer.writeUInt32LE(imageBase, OPTIONAL_OFFSET + 28);
  else buffer.writeBigUInt64LE(BigInt(imageBase), OPTIONAL_OFFSET + 24);
  buffer.writeUInt32LE(0x200, OPTIONAL_OFFSET + 60);
  buffer.writeUInt32LE(16, OPTIONAL_OFFSET + (pe32 ? 92 : 108));

  buffer.write(".rdata\0\0", sectionTable, "latin1");
  buffer.writeUInt32LE(RAW_SIZE, sectionTable + 8);
  buffer.writeUInt32LE(SECTION_RVA, sectionTable + 12);
  buffer.writeUInt32LE(RAW_SIZE, sectionTable + 16);
  buffer.writeUInt32LE(RAW_OFFSET, sectionTable + 20);

  let cursor = RAW_OFFSET;
  const writeString = (value) => {
    const offset = cursor;
    buffer.write(`${value}\0`, offset, "latin1");
    cursor += Buffer.byteLength(value) + 1;
    return { offset, rva: toRva(offset) };
  };
  const directoryOffset = OPTIONAL_OFFSET + (pe32 ? 96 : 112);
  const writeDirectory = (index, offset, size) => {
    buffer.writeUInt32LE(toRva(offset), directoryOffset + index * 8);
    buffer.writeUInt32LE(size, directoryOffset + index * 8 + 4);
  };

  const importTableOffset = cursor;
  const importSlots = imports.length + (imports.length > 0 ? 1 : 0) + (garbageAfterImportTerminator ? 1 : 0);
  cursor += importSlots * 20;
  const importNames = imports.map((name) => writeString(name));
  for (let index = 0; index < imports.length; index += 1) {
    const entry = importTableOffset + index * 20;
    buffer.writeUInt32LE(importNames[index].rva, entry);
    buffer.writeUInt32LE(importNames[index].rva, entry + 12);
    buffer.writeUInt32LE(1, entry + 16);
  }
  if (garbageAfterImportTerminator) {
    const entry = importTableOffset + (imports.length + 1) * 20;
    buffer.writeUInt32LE(1, entry + 4);
  }
  if (imports.length > 0) writeDirectory(1, importTableOffset, importSlots * 20);

  if (boundImports.length > 0) {
    cursor = align8(cursor);
    const boundOffset = cursor;
    const descriptorsSize = (boundImports.length + 1) * 8;
    const boundNameOffsets = [];
    let nameCursor = boundOffset + descriptorsSize;
    for (const name of boundImports) {
      const nameOffset = nameCursor;
      buffer.write(`${name}\0`, nameCursor, "latin1");
      nameCursor += Buffer.byteLength(name) + 1;
      boundNameOffsets.push(nameOffset - boundOffset);
      assert.ok(nameOffset - boundOffset <= 0xffff, "bound import name offset fits uint16");
    }
    for (let index = 0; index < boundImports.length; index += 1) {
      const entry = boundOffset + index * 8;
      buffer.writeUInt32LE(1, entry);
      buffer.writeUInt16LE(boundNameOffsets[index], entry + 4);
    }
    const boundSize = nameCursor - boundOffset;
    writeDirectory(11, boundOffset, boundSize);
    cursor = nameCursor;
  }

  const delaySpecs = delayImports.map((item) => (typeof item === "string" ? { name: item, useRva: true } : { useRva: true, ...item }));
  if (delaySpecs.length > 0) {
    cursor = align8(cursor);
    const delayOffset = cursor;
    cursor += (delaySpecs.length + 1) * 32;
    const delayNames = delaySpecs.map((spec) => writeString(spec.name));
    for (let index = 0; index < delaySpecs.length; index += 1) {
      const entry = delayOffset + index * 32;
      const { rva } = delayNames[index];
      buffer.writeUInt32LE(delaySpecs[index].useRva ? 1 : 0, entry);
      buffer.writeUInt32LE(delaySpecs[index].useRva ? rva : rva + imageBase, entry + 4);
    }
    writeDirectory(13, delayOffset, (delaySpecs.length + 1) * 32);
  }

  assert.ok(cursor <= RAW_OFFSET + RAW_SIZE, "synthetic PE fits in its section");
  return buffer;
}

function replaceImportDirectorySize(pe, size) {
  const copy = Buffer.from(pe);
  const directoryOffset = OPTIONAL_OFFSET + 112;
  copy.writeUInt32LE(size, directoryOffset + 8 + 4);
  return copy;
}

test("the PE parser lists normal imports for PE32 and PE32+ executables", () => {
  const pe32Plus = parsePeImports(buildPe({ imports: ["KERNEL32.dll", "ADVAPI32.dll"] }));
  assert.equal(pe32Plus.machine, "AMD64");
  assert.deepEqual(pe32Plus.imports, ["ADVAPI32.dll", "KERNEL32.dll"]);
  assert.deepEqual(pe32Plus.boundImports, []);
  assert.deepEqual(pe32Plus.delayImports, []);

  const pe32 = parsePeImports(buildPe({ pe32: true, machine: 0x14c, imports: ["USER32.dll"] }));
  assert.equal(pe32.machine, "I386");
  assert.deepEqual(pe32.imports, ["USER32.dll"]);
});

test("an all-zero import descriptor terminates the table before any following bytes", () => {
  const parsed = parsePeImports(
    buildPe({ imports: ["KERNEL32.dll", "WS2_32.dll"], garbageAfterImportTerminator: true }),
  );
  assert.deepEqual(parsed.imports, ["KERNEL32.dll", "WS2_32.dll"]);
});

test("the PE parser lists bound and delay-loaded DLLs in both RVA and VA name forms", () => {
  const parsed = parsePeImports(
    buildPe({
      imports: ["KERNEL32.dll"],
      boundImports: ["KERNEL32.dll", "WS2_32.dll"],
      delayImports: ["VCRUNTIME140.dll", "API-MS-WIN-CRT-RUNTIME-L1-1-0.dll"],
    }),
  );
  assert.deepEqual(parsed.boundImports, ["KERNEL32.dll", "WS2_32.dll"]);
  assert.deepEqual(parsed.delayImports, ["API-MS-WIN-CRT-RUNTIME-L1-1-0.dll", "VCRUNTIME140.dll"]);

  const pe32 = parsePeImports(
    buildPe({ pe32: true, machine: 0x14c, delayImports: [{ name: "MSVCP140.dll", useRva: false }] }),
  );
  assert.deepEqual(pe32.delayImports, ["MSVCP140.dll"]);
});

test("the PE parser rejects malformed headers, descriptors and directory tables", () => {
  assert.throws(() => parsePeImports(Buffer.from("not a PE")), /not a PE file/);
  const missingSignature = buildPe({ imports: ["KERNEL32.dll"] });
  missingSignature.write("XX\0\0", PE_OFFSET, "latin1");
  assert.throws(() => parsePeImports(missingSignature), /missing PE signature/);

  const noName = buildPe({ imports: ["KERNEL32.dll"] });
  noName.writeUInt32LE(0, RAW_OFFSET + 12);
  assert.throws(() => parsePeImports(noName), /import descriptor 0 has no DLL name/);

  const zeroSize = replaceImportDirectorySize(buildPe({ imports: ["KERNEL32.dll"] }), 0);
  assert.throws(() => parsePeImports(zeroSize), /zero size/);

  const misaligned = replaceImportDirectorySize(buildPe({ imports: ["KERNEL32.dll"] }), 21);
  assert.throws(() => parsePeImports(misaligned), /not a multiple of 20/);

  const truncated = buildPe({ imports: ["KERNEL32.dll"] }).subarray(0, RAW_OFFSET + 8);
  assert.throws(() => parsePeImports(truncated), /truncated/);
});

test("the PE import audit flags VC runtime imports unless the installer configuration bundles them", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pe-audit-"));
  try {
    const exe = path.join(dir, "app.exe");
    fs.writeFileSync(
      exe,
      buildPe({
        imports: ["KERNEL32.dll", "MSVCP140.dll"],
        boundImports: ["KERNEL32.dll"],
        delayImports: ["VCRUNTIME140.dll"],
      }),
    );
    const configPath = path.join(dir, "tauri.conf.json");
    fs.writeFileSync(configPath, JSON.stringify({ bundle: { resources: {} } }));

    const unbundled = auditWindowsPeImports(exe, configPath);
    assert.deepEqual(unbundled.offending, ["MSVCP140.dll", "VCRUNTIME140.dll"]);
    assert.deepEqual(unbundled.unhandled, ["MSVCP140.dll", "VCRUNTIME140.dll"]);
    assert.deepEqual(unbundled.bundled, []);

    fs.writeFileSync(
      configPath,
      JSON.stringify({
        bundle: {
          resources: {
            "runtime/vcruntime140.dll": "VCRUNTIME140.dll",
            "MSVCP140.dll": "redist/MSVCP140.dll",
          },
        },
      }),
    );
    const bundled = auditWindowsPeImports(exe, configPath);
    assert.deepEqual(bundled.unhandled, []);
    assert.deepEqual(bundled.bundled, ["msvcp140.dll", "vcruntime140.dll"]);
    assert.deepEqual([...bundledRuntimeDlls({ bundle: { resources: { "other.dll": "other/OTHER.dll" } } })], []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the PE import audit flags UCRT API sets, ucrtbase, MSVCR and suffixed VC runtime DLLs", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pe-runtime-"));
  try {
    const exe = path.join(dir, "app.exe");
    fs.writeFileSync(
      exe,
      buildPe({
        imports: [
          "API-MS-WIN-CRT-RUNTIME-L1-1-0.dll",
          "KERNEL32.dll",
          "MSVCP140_1.dll",
          "MSVCR120.dll",
          "ucrtbase.dll",
          "VCRUNTIME140_1.dll",
        ],
      }),
    );
    const configPath = path.join(dir, "tauri.conf.json");
    fs.writeFileSync(configPath, JSON.stringify({ bundle: { resources: {} } }));

    const result = auditWindowsPeImports(exe, configPath);
    assert.deepEqual(result.offending, [
      "API-MS-WIN-CRT-RUNTIME-L1-1-0.dll",
      "MSVCP140_1.dll",
      "MSVCR120.dll",
      "ucrtbase.dll",
      "VCRUNTIME140_1.dll",
    ]);
    assert.deepEqual(result.unhandled, result.offending);
    assert.equal(result.imports.includes("KERNEL32.dll"), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the PE artifact audit scans explicit files and top-level directory executables and DLLs", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pe-artifacts-"));
  try {
    const exe = path.join(dir, "app.exe");
    const dll = path.join(dir, "helper.dll");
    const nestedDir = path.join(dir, "nested");
    fs.mkdirSync(nestedDir);
    fs.writeFileSync(exe, buildPe({ imports: ["KERNEL32.dll"] }));
    fs.writeFileSync(dll, buildPe({ imports: ["KERNEL32.dll", "MSVCP140.dll"] }));
    fs.writeFileSync(path.join(dir, "notes.txt"), "not a PE");
    fs.writeFileSync(path.join(nestedDir, "ignored.dll"), buildPe({ imports: ["VCRUNTIME140.dll"] }));
    const configPath = path.join(dir, "tauri.conf.json");
    fs.writeFileSync(configPath, JSON.stringify({ bundle: { resources: {} } }));

    assert.deepEqual(resolvePeArtifacts([dir]), [exe, dll]);
    assert.deepEqual(resolvePeArtifacts([exe, dir]), [exe, dll], "explicit files and directory entries are de-duplicated");

    const results = auditWindowsPeArtifacts([exe, dir], configPath);
    assert.equal(results.length, 2);
    assert.equal(results[0].file, exe);
    assert.deepEqual(results[0].unhandled, []);
    assert.equal(results[1].file, dll);
    assert.deepEqual(results[1].unhandled, ["MSVCP140.dll"]);

    const emptyDir = path.join(dir, "empty");
    fs.mkdirSync(emptyDir);
    fs.writeFileSync(path.join(emptyDir, "readme.txt"), "no PE files");
    assert.throws(() => resolvePeArtifacts([emptyDir]), /no \.exe or \.dll files found/);
    assert.throws(() => resolvePeArtifacts([path.join(dir, "missing.exe")]), /PE audit input not found/);
    assert.throws(() => resolvePeArtifacts([]), /at least one PE file or directory is required/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the PE audit CLI fails closed on missing paths, empty directories, bad PE files and unbundled runtime imports", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pe-cli-"));
  const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });
  try {
    const configPath = path.join(dir, "tauri.conf.json");
    fs.writeFileSync(configPath, JSON.stringify({ bundle: { resources: {} } }));
    const cleanExe = path.join(dir, "clean.exe");
    fs.writeFileSync(cleanExe, buildPe({ imports: ["KERNEL32.dll", "USER32.dll"] }));
    const runtimeExe = path.join(dir, "runtime.exe");
    fs.writeFileSync(runtimeExe, buildPe({ imports: ["KERNEL32.dll", "VCRUNTIME140.dll"] }));
    const malformed = path.join(dir, "malformed.exe");
    fs.writeFileSync(malformed, Buffer.from("not a PE file"));
    const emptyDir = path.join(dir, "empty");
    fs.mkdirSync(emptyDir);

    const ok = run([cleanExe, "--config", configPath]);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /PE audit: .*clean\.exe/);
    assert.match(ok.stdout, /machine: AMD64/);
    assert.match(ok.stdout, /No Visual C\+\+ redistributable runtime DLL imports found/);
    assert.match(ok.stdout, /PE import audit passed for 1 file\(s\)/);

    const missing = run([path.join(dir, "missing.exe"), "--config", configPath]);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /::error::PE audit input not found/);

    const missingConfig = run([cleanExe, "--config", path.join(dir, "missing.json")]);
    assert.equal(missingConfig.status, 1);
    assert.match(missingConfig.stderr, /::error::desktop configuration not found/);

    const empty = run([emptyDir, "--config", configPath]);
    assert.equal(empty.status, 1);
    assert.match(empty.stderr, /::error::no \.exe or \.dll files found in directory/);

    const badPe = run([malformed, "--config", configPath]);
    assert.equal(badPe.status, 1);
    assert.match(badPe.stderr, /::error::not a PE file/);

    const runtime = run([runtimeExe, "--config", configPath]);
    assert.equal(runtime.status, 1);
    assert.match(runtime.stderr, /::error::PE artifacts import Visual C\+\+ runtime DLLs/);
    assert.match(runtime.stderr, /VCRUNTIME140\.dll/);

    const noArgs = run([]);
    assert.equal(noArgs.status, 1);
    assert.match(noArgs.stderr, /usage: audit-windows-pe-imports\.mjs/);

    const source = fs.readFileSync(SCRIPT, "utf8");
    assert.doesNotMatch(source, /node:child_process/, "the audit relies only on Node.js built-ins, not external inspection tools");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("desktop build.rs disables tauri-build static_vcruntime override so +crt-static links libucrt statically (PD-703)", () => {
  const repoRoot = path.resolve(path.dirname(SCRIPT), "..");
  const buildRs = fs.readFileSync(path.join(repoRoot, "crates/consorsoffice-desktop/build.rs"), "utf8");
  const cargoConfig = fs.readFileSync(path.join(repoRoot, ".cargo/config.toml"), "utf8");
  assert.match(cargoConfig, /target-feature=\+crt-static/);
  assert.match(buildRs, /\.windows_attributes\s*\(\s*tauri_build::WindowsAttributes::new\(\)\.static_vc_runtime\(false\)\s*\)/);
});
