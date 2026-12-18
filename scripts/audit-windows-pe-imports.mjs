#!/usr/bin/env node
/**
 * Windows PE import audit: prints every DLL the executable imports, including delay-loaded DLLs, and
 * fails when a Visual C++ redistributable runtime DLL is imported unless the installer configuration
 * bundles that DLL (a matching file in `bundle.resources`). The audit is read-only and does not change
 * the linkage; it records the dependencies the built executable actually has.
 *
 * Usage: node scripts/audit-windows-pe-imports.mjs <exe> [--config <tauri.conf.json>]
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const DEFAULT_CONFIG_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../crates/easyoffice-desktop/tauri.conf.json",
);
const VC_RUNTIME_DLL = /^(?:vcruntime140|msvcp140|concrt140|vccorlib140|mfc140|vcomp140).*\.dll$/i;
const MACHINES = new Map([
  [0x014c, "I386"],
  [0x8664, "AMD64"],
  [0xaa64, "ARM64"],
  [0x01c4, "ARMNT"],
]);

function need(buffer, offset, size, label) {
  if (!Number.isInteger(offset) || offset < 0 || offset + size > buffer.length) {
    throw new Error(`PE file is truncated while reading ${label} at offset ${offset}`);
  }
}

function u16(buffer, offset, label = "uint16") {
  need(buffer, offset, 2, label);
  return buffer.readUInt16LE(offset);
}

function u32(buffer, offset, label = "uint32") {
  need(buffer, offset, 4, label);
  return buffer.readUInt32LE(offset);
}

function u64(buffer, offset, label = "uint64") {
  need(buffer, offset, 8, label);
  return Number(buffer.readBigUInt64LE(offset));
}

function asciiZ(buffer, offset, label) {
  need(buffer, offset, 1, label);
  let end = offset;
  while (end < buffer.length && buffer[end] !== 0) end += 1;
  if (end >= buffer.length) throw new Error(`unterminated string for ${label}`);
  return buffer.subarray(offset, end).toString("latin1");
}

/** Parses the import directory (and delay import directory, when present) of a PE32/PE32+ buffer. */
export function parsePeImports(buffer) {
  if (buffer.length < 64 || buffer.toString("latin1", 0, 2) !== "MZ") {
    throw new Error("not a PE file (missing MZ header)");
  }
  const peOffset = u32(buffer, 0x3c, "e_lfanew");
  need(buffer, peOffset, 24, "PE header");
  if (buffer.toString("latin1", peOffset, peOffset + 4) !== "PE\0\0") {
    throw new Error("not a PE file (missing PE signature)");
  }
  const machine = u16(buffer, peOffset + 4, "machine");
  const sectionCount = u16(buffer, peOffset + 6, "NumberOfSections");
  const optionalSize = u16(buffer, peOffset + 20, "SizeOfOptionalHeader");
  const optionalOffset = peOffset + 24;
  need(buffer, optionalOffset, optionalSize, "optional header");
  const magic = u16(buffer, optionalOffset, "optional header magic");
  let dataDirectoryOffset;
  let sizeOfHeadersOffset;
  let imageBase;
  if (magic === 0x10b) {
    dataDirectoryOffset = optionalOffset + 96;
    sizeOfHeadersOffset = optionalOffset + 60;
    imageBase = u32(buffer, optionalOffset + 28, "ImageBase");
  } else if (magic === 0x20b) {
    dataDirectoryOffset = optionalOffset + 112;
    sizeOfHeadersOffset = optionalOffset + 60;
    imageBase = u64(buffer, optionalOffset + 24, "ImageBase");
  } else {
    throw new Error(`unsupported PE optional header magic 0x${magic.toString(16)}`);
  }
  const sizeOfHeaders = u32(buffer, sizeOfHeadersOffset, "SizeOfHeaders");
  const directoryCount = u32(buffer, optionalOffset + (magic === 0x20b ? 108 : 92), "NumberOfRvaAndSizes");

  const sectionTable = optionalOffset + optionalSize;
  need(buffer, sectionTable, sectionCount * 40, "section table");
  const sections = [];
  for (let i = 0; i < sectionCount; i += 1) {
    const entry = sectionTable + i * 40;
    sections.push({
      name: buffer.toString("latin1", entry, entry + 8).replace(/\0.*$/, ""),
      virtualSize: u32(buffer, entry + 8, "section VirtualSize"),
      virtualAddress: u32(buffer, entry + 12, "section VirtualAddress"),
      rawSize: u32(buffer, entry + 16, "section SizeOfRawData"),
      rawOffset: u32(buffer, entry + 20, "section PointerToRawData"),
    });
  }

  const rvaToOffset = (rva, size, label) => {
    if (rva === 0) throw new Error(`null RVA for ${label}`);
    if (rva < sizeOfHeaders && rva + size <= buffer.length) return rva;
    for (const section of sections) {
      const span = Math.max(section.virtualSize, section.rawSize);
      if (rva >= section.virtualAddress && rva < section.virtualAddress + span) {
        const delta = rva - section.virtualAddress;
        if (delta + size > section.rawSize) {
          throw new Error(`${label} RVA 0x${rva.toString(16)} is outside the section's raw data`);
        }
        return section.rawOffset + delta;
      }
    }
    throw new Error(`${label} RVA 0x${rva.toString(16)} does not belong to any section`);
  };

  const directory = (index) => {
    if (index >= directoryCount) return { rva: 0, size: 0 };
    const entry = dataDirectoryOffset + index * 16;
    return { rva: u32(buffer, entry, "data directory RVA"), size: u32(buffer, entry + 4, "data directory size") };
  };

  const imports = [];
  const descriptors = directory(1);
  if (descriptors.rva !== 0) {
    const start = rvaToOffset(descriptors.rva, 20, "import directory");
    for (let index = 0; index < 4096; index += 1) {
      const entry = start + index * 20;
      const originalFirstThunk = u32(buffer, entry, "import descriptor");
      const timestamp = u32(buffer, entry + 4, "import descriptor timestamp");
      const forwarder = u32(buffer, entry + 8, "import descriptor forwarder chain");
      const nameRva = u32(buffer, entry + 12, "import descriptor name");
      const firstThunk = u32(buffer, entry + 16, "import descriptor first thunk");
      if (originalFirstThunk === 0 && timestamp === 0 && forwarder === 0 && nameRva === 0 && firstThunk === 0) break;
      if (nameRva === 0) throw new Error(`import descriptor ${index} has no DLL name`);
      imports.push(asciiZ(buffer, rvaToOffset(nameRva, 1, "import DLL name"), "import DLL name"));
    }
  }

  const delayImports = [];
  const delayDescriptors = directory(13);
  if (delayDescriptors.rva !== 0) {
    const start = rvaToOffset(delayDescriptors.rva, 32, "delay import directory");
    for (let index = 0; index < 4096; index += 1) {
      const entry = start + index * 32;
      const attributes = u32(buffer, entry, "delay import attributes");
      const nameValue = u32(buffer, entry + 4, "delay import name");
      if (attributes === 0 && u32(buffer, entry + 8, "delay import module") === 0 && nameValue === 0) break;
      if (nameValue === 0) throw new Error(`delay import descriptor ${index} has no DLL name`);
      const nameRva = (attributes & 1) === 1 ? nameValue : nameValue - imageBase;
      delayImports.push(asciiZ(buffer, rvaToOffset(nameRva, 1, "delay import DLL name"), "delay import DLL name"));
    }
  }

  const normalize = (names) => [...new Set(names.map((name) => name.trim()).filter(Boolean))].sort((a, b) =>
    a.toLowerCase() < b.toLowerCase() ? -1 : a.toLowerCase() > b.toLowerCase() ? 1 : a < b ? -1 : a > b ? 1 : 0,
  );
  return {
    machine: MACHINES.get(machine) ?? `0x${machine.toString(16)}`,
    imports: normalize(imports),
    delayImports: normalize(delayImports),
  };
}

/** Runtime DLLs the installer configuration copies as resources, so they do not need a redistributable. */
export function bundledRuntimeDlls(config) {
  const bundled = new Set();
  const resources = config?.bundle?.resources;

  const collect = (value) => {
    if (typeof value === "string") {
      const base = path.basename(value.replaceAll("\\", "/")).toLowerCase();
      if (VC_RUNTIME_DLL.test(base)) bundled.add(base);
    } else if (Array.isArray(value)) {
      for (const item of value) collect(item);
    } else if (value && typeof value === "object") {
      for (const [key, target] of Object.entries(value)) {
        collect(key);
        collect(target);
      }
    }
  };

  collect(resources);
  return bundled;
}

/** Runs the import audit against an executable and the desktop configuration. */
export function auditWindowsPeImports(exePath, configPath = DEFAULT_CONFIG_PATH) {
  const parsed = parsePeImports(fs.readFileSync(exePath));
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  const bundled = bundledRuntimeDlls(config);
  const combined = [...new Set([...parsed.imports, ...parsed.delayImports])];
  const offending = combined.filter((name) => VC_RUNTIME_DLL.test(name));
  const unhandled = offending.filter((name) => !bundled.has(name.toLowerCase()));
  return { ...parsed, bundled: [...bundled].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)), offending, unhandled };
}

function main(argv) {
  let exePath;
  let configPath = DEFAULT_CONFIG_PATH;
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--config") {
      index += 1;
      if (!argv[index]) throw new Error("--config needs a path");
      configPath = argv[index];
    } else if (!exePath) {
      exePath = argv[index];
    } else {
      throw new Error(`unexpected argument '${argv[index]}'`);
    }
  }
  if (!exePath) throw new Error("usage: audit-windows-pe-imports.mjs <exe> [--config <tauri.conf.json>]");

  const result = auditWindowsPeImports(exePath, configPath);
  console.log(`PE machine: ${result.machine}`);
  console.log(`Imported DLLs (${result.imports.length}):`);
  for (const name of result.imports) console.log(`  ${name}`);
  if (result.delayImports.length > 0) {
    console.log(`Delay-loaded DLLs (${result.delayImports.length}):`);
    for (const name of result.delayImports) console.log(`  ${name}`);
  }
  if (result.offending.length === 0) {
    console.log("No Visual C++ redistributable runtime DLL imports found.");
    return;
  }
  if (result.unhandled.length === 0) {
    console.log(`Visual C++ runtime DLLs are bundled by the installer configuration: ${result.offending.join(", ")}`);
    return;
  }
  throw new Error(
    `Executable imports Visual C++ runtime DLLs that need a redistributable on a clean machine and are not bundled by the installer configuration: ${result.unhandled.join(", ")}`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    console.error(`::error::${err.message}`);
    process.exit(1);
  }
}
