#!/usr/bin/env node
/**
 * Windows PE import audit: prints every DLL each executable or DLL imports, including bound and
 * delay-loaded DLLs, and fails when a Visual C++ redistributable or UCRT runtime DLL is imported
 * unless the installer configuration bundles that DLL (a matching file in `bundle.resources`).
 * The audit is read-only and does not change the linkage; it records the dependencies the built
 * artifacts actually have. Explicit files and directories (top-level `.exe` and `.dll` files) are
 * accepted together. Missing paths, directories with no PE files, parse failures and unbundled
 * runtime imports are hard failures. It uses only Node.js built-ins and does not call external
 * inspection tools.
 *
 * Usage: node scripts/audit-windows-pe-imports.mjs <exe-or-dir>... [--config <tauri.conf.json>]
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const DEFAULT_CONFIG_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../crates/consorsoffice-desktop/tauri.conf.json",
);
const VC_RUNTIME_DLL =
  /^(?:api-ms-win-crt-[a-z0-9-]+|ucrtbase[a-z0-9_]*|vcruntime\d+[a-z0-9_]*|(?:msvcp|msvcr|concrt|vccorlib|mfc|vcomp)\d+[a-z0-9_]*)\.dll$/i;
const DATA_DIRECTORY_SIZE = 8;
const IMPORT_DESCRIPTOR_SIZE = 20;
const DELAY_DESCRIPTOR_SIZE = 32;
const BOUND_DESCRIPTOR_SIZE = 8;
const MAX_DESCRIPTORS = 4096;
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

function descriptorEntries(directory, entrySize, label) {
  if (directory.rva === 0) return 0;
  if (directory.size === 0) throw new Error(`${label} directory has an RVA but zero size`);
  if (directory.size % entrySize !== 0) {
    throw new Error(`${label} directory size ${directory.size} is not a multiple of ${entrySize}`);
  }
  const entries = directory.size / entrySize;
  if (entries > MAX_DESCRIPTORS) throw new Error(`${label} directory has too many descriptors (${entries})`);
  return entries;
}

function parseImportDescriptors(buffer, directory, rvaToOffset) {
  const entries = descriptorEntries(directory, IMPORT_DESCRIPTOR_SIZE, "import");
  if (entries === 0) return [];
  const start = rvaToOffset(directory.rva, directory.size, "import directory");
  const names = [];
  for (let index = 0; index < entries; index += 1) {
    const entry = start + index * IMPORT_DESCRIPTOR_SIZE;
    const originalFirstThunk = u32(buffer, entry, "import descriptor");
    const timestamp = u32(buffer, entry + 4, "import descriptor timestamp");
    const forwarder = u32(buffer, entry + 8, "import descriptor forwarder chain");
    const nameRva = u32(buffer, entry + 12, "import descriptor name");
    const firstThunk = u32(buffer, entry + 16, "import descriptor first thunk");
    if (originalFirstThunk === 0 && timestamp === 0 && forwarder === 0 && nameRva === 0 && firstThunk === 0) break;
    if (nameRva === 0) throw new Error(`import descriptor ${index} has no DLL name`);
    names.push(asciiZ(buffer, rvaToOffset(nameRva, 1, "import DLL name"), "import DLL name"));
  }
  return names;
}

function parseDelayImportDescriptors(buffer, directory, rvaToOffset, imageBase) {
  const entries = descriptorEntries(directory, DELAY_DESCRIPTOR_SIZE, "delay import");
  if (entries === 0) return [];
  const start = rvaToOffset(directory.rva, directory.size, "delay import directory");
  const names = [];
  for (let index = 0; index < entries; index += 1) {
    const entry = start + index * DELAY_DESCRIPTOR_SIZE;
    const fields = [];
    for (let field = 0; field < 8; field += 1) fields.push(u32(buffer, entry + field * 4, "delay import descriptor"));
    if (fields.every((value) => value === 0)) break;
    const attributes = fields[0];
    const nameValue = fields[1];
    if (nameValue === 0) throw new Error(`delay import descriptor ${index} has no DLL name`);
    const nameRva = (attributes & 1) === 1 ? nameValue : nameValue - imageBase;
    if (!Number.isSafeInteger(nameRva) || nameRva <= 0 || nameRva > 0xffffffff) {
      throw new Error(`delay import descriptor ${index} has an invalid DLL name address 0x${nameValue.toString(16)}`);
    }
    names.push(asciiZ(buffer, rvaToOffset(nameRva, 1, "delay import DLL name"), "delay import DLL name"));
  }
  return names;
}

function parseBoundImportDescriptors(buffer, directory, rvaToOffset) {
  if (directory.rva === 0) return [];
  if (directory.size === 0) throw new Error("bound import directory has an RVA but zero size");
  const start = rvaToOffset(directory.rva, directory.size, "bound import directory");
  const entries = Math.min(MAX_DESCRIPTORS, Math.floor(directory.size / BOUND_DESCRIPTOR_SIZE));
  const names = [];
  for (let index = 0; index < entries; index += 1) {
    const entry = start + index * BOUND_DESCRIPTOR_SIZE;
    const timestamp = u32(buffer, entry, "bound import descriptor timestamp");
    const nameOffset = u16(buffer, entry + 4, "bound import descriptor name offset");
    const forwarders = u16(buffer, entry + 6, "bound import descriptor forwarder count");
    if (timestamp === 0 && nameOffset === 0 && forwarders === 0) break;
    if (nameOffset === 0) throw new Error(`bound import descriptor ${index} has no DLL name`);
    if (nameOffset >= directory.size) throw new Error(`bound import descriptor ${index} name offset is outside the directory`);
    names.push(asciiZ(buffer, start + nameOffset, "bound import DLL name"));
    index += forwarders;
  }
  return names;
}

/** Parses the import, bound import and delay import directories of a PE32/PE32+ buffer. */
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
  let fixedOptionalSize;
  if (magic === 0x10b) {
    dataDirectoryOffset = optionalOffset + 96;
    sizeOfHeadersOffset = optionalOffset + 60;
    imageBase = u32(buffer, optionalOffset + 28, "ImageBase");
    fixedOptionalSize = 96;
  } else if (magic === 0x20b) {
    dataDirectoryOffset = optionalOffset + 112;
    sizeOfHeadersOffset = optionalOffset + 60;
    imageBase = u64(buffer, optionalOffset + 24, "ImageBase");
    fixedOptionalSize = 112;
  } else {
    throw new Error(`unsupported PE optional header magic 0x${magic.toString(16)}`);
  }
  if (optionalSize < fixedOptionalSize) {
    throw new Error(`optional header is too small for its data directories (${optionalSize} < ${fixedOptionalSize})`);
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
    if (rva < sizeOfHeaders && rva + size <= sizeOfHeaders && rva + size <= buffer.length) return rva;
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

  const directoryCapacity = Math.min(16, Math.floor((optionalSize - fixedOptionalSize) / DATA_DIRECTORY_SIZE));
  const directory = (index) => {
    if (index >= directoryCount || index >= directoryCapacity) return { rva: 0, size: 0 };
    const entry = dataDirectoryOffset + index * DATA_DIRECTORY_SIZE;
    return { rva: u32(buffer, entry, "data directory RVA"), size: u32(buffer, entry + 4, "data directory size") };
  };

  const imports = parseImportDescriptors(buffer, directory(1), rvaToOffset);
  const boundImports = parseBoundImportDescriptors(buffer, directory(11), rvaToOffset);
  const delayImports = parseDelayImportDescriptors(buffer, directory(13), rvaToOffset, imageBase);

  const normalize = (names) => [...new Set(names.map((name) => name.trim()).filter(Boolean))].sort((a, b) =>
    a.toLowerCase() < b.toLowerCase() ? -1 : a.toLowerCase() > b.toLowerCase() ? 1 : a < b ? -1 : a > b ? 1 : 0,
  );
  return {
    machine: MACHINES.get(machine) ?? `0x${machine.toString(16)}`,
    imports: normalize(imports),
    boundImports: normalize(boundImports),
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

function sortNames(names) {
  return [...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function loadBundledRuntimeDlls(configPath) {
  if (!fs.existsSync(configPath) || !fs.statSync(configPath).isFile()) {
    throw new Error(`desktop configuration not found: ${configPath}`);
  }
  return bundledRuntimeDlls(JSON.parse(fs.readFileSync(configPath, "utf8")));
}

function auditPeFile(filePath, bundled) {
  if (!fs.existsSync(filePath)) throw new Error(`PE file not found: ${filePath}`);
  if (!fs.statSync(filePath).isFile()) throw new Error(`PE file is not a regular file: ${filePath}`);
  const parsed = parsePeImports(fs.readFileSync(filePath));
  const combined = [...new Set([...parsed.imports, ...parsed.boundImports, ...parsed.delayImports])];
  const offending = combined.filter((name) => VC_RUNTIME_DLL.test(name));
  const unhandled = offending.filter((name) => !bundled.has(name.toLowerCase()));
  return {
    file: filePath,
    ...parsed,
    bundled: sortNames(bundled),
    offending,
    unhandled,
  };
}

/** Runs the import audit against an executable and the desktop configuration. */
export function auditWindowsPeImports(exePath, configPath = DEFAULT_CONFIG_PATH) {
  return auditPeFile(exePath, loadBundledRuntimeDlls(configPath));
}

/** Expands explicit PE files and top-level `.exe`/`.dll` directory entries into an ordered file list. */
export function resolvePeArtifacts(inputs) {
  if (!Array.isArray(inputs) || inputs.length === 0) {
    throw new Error("at least one PE file or directory is required");
  }
  const files = [];
  const seen = new Set();
  for (const input of inputs) {
    if (!fs.existsSync(input)) throw new Error(`PE audit input not found: ${input}`);
    const stat = fs.statSync(input);
    if (stat.isDirectory()) {
      const entries = fs
        .readdirSync(input, { withFileTypes: true })
        .filter((entry) => entry.isFile() && /\.(?:exe|dll)$/i.test(entry.name))
        .map((entry) => path.join(input, entry.name))
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      if (entries.length === 0) {
        throw new Error(`no .exe or .dll files found in directory: ${input}`);
      }
      for (const entry of entries) {
        const key = path.resolve(entry);
        if (seen.has(key)) continue;
        seen.add(key);
        files.push(entry);
      }
    } else if (stat.isFile()) {
      const key = path.resolve(input);
      if (!seen.has(key)) {
        seen.add(key);
        files.push(input);
      }
    } else {
      throw new Error(`unsupported PE audit input: ${input}`);
    }
  }
  if (files.length === 0) throw new Error("no PE artifacts were resolved for the audit");
  return files;
}

/** Audits every resolved executable or DLL against the desktop configuration. */
export function auditWindowsPeArtifacts(inputs, configPath = DEFAULT_CONFIG_PATH) {
  const bundled = loadBundledRuntimeDlls(configPath);
  return resolvePeArtifacts(inputs).map((file) => auditPeFile(file, bundled));
}

function main(argv) {
  const inputs = [];
  let configPath = DEFAULT_CONFIG_PATH;
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--config") {
      index += 1;
      if (!argv[index]) throw new Error("--config needs a path");
      configPath = argv[index];
    } else if (argv[index].startsWith("--")) {
      throw new Error(`unknown option '${argv[index]}'`);
    } else {
      inputs.push(argv[index]);
    }
  }
  if (inputs.length === 0) {
    throw new Error("usage: audit-windows-pe-imports.mjs <exe-or-dir>... [--config <tauri.conf.json>]");
  }

  const results = auditWindowsPeArtifacts(inputs, configPath);
  const failures = [];
  for (const result of results) {
    console.log(`PE audit: ${result.file}`);
    console.log(`  machine: ${result.machine}`);
    console.log(`  Imported DLLs (${result.imports.length}):`);
    for (const name of result.imports) console.log(`    ${name}`);
    if (result.boundImports.length > 0) {
      console.log(`  Bound DLLs (${result.boundImports.length}):`);
      for (const name of result.boundImports) console.log(`    ${name}`);
    }
    if (result.delayImports.length > 0) {
      console.log(`  Delay-loaded DLLs (${result.delayImports.length}):`);
      for (const name of result.delayImports) console.log(`    ${name}`);
    }
    if (result.offending.length === 0) {
      console.log("  No Visual C++ redistributable runtime DLL imports found.");
    } else if (result.unhandled.length === 0) {
      console.log(`  Visual C++ runtime DLLs are bundled by the installer configuration: ${result.offending.join(", ")}`);
    } else {
      failures.push(`${result.file}: ${result.unhandled.join(", ")}`);
    }
  }
  if (failures.length > 0) {
    throw new Error(
      `PE artifacts import Visual C++ runtime DLLs that need a redistributable on a clean machine and are not bundled by the installer configuration: ${failures.join("; ")}`,
    );
  }
  const bundledHits = results.filter((result) => result.offending.length > 0).length;
  console.log(
    `PE import audit passed for ${results.length} file(s)${
      bundledHits > 0 ? ` (${bundledHits} rely on configured bundled runtime DLLs)` : ""
    }.`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    console.error(`::error::${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
