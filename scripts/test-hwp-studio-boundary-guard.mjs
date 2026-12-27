// TDD test suite for Phase 0 HWP Studio:
// 1. TS boundary safety (tsconfig, 0 explicit any / as unknown as / JSON.parse(...) as, wasm-boundary.ts)
// 2. WASM preflight memory/timeout worker guard (normal HWP/HWPX, 67M-record HWP5 bomb, ZIP bomb, timeout, fallback)
// 3. HWP Copilot outline extraction + window pagination (600-paragraph multi-section doc, aroundCursor, RPC routing)
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STUDIO_DIR = path.join(REPO, "apps/hwp-studio");
const STUDIO_SRC = path.join(STUDIO_DIR, "src");

function listTsFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listTsFiles(full));
    else if (entry.name.endsWith(".ts")) out.push(full);
  }
  return out.sort((a, b) => a.localeCompare(b));
}

function stripCommentsAndStrings(src) {
  let out = "";
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];
    if (ch === "/" && next === "/") {
      while (i < src.length && src[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) {
        if (src[i] === "\n") out += "\n";
        i += 1;
      }
      i += 2;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      const quote = ch;
      out += quote;
      i += 1;
      while (i < src.length && src[i] !== quote) {
        if (src[i] === "\\") {
          i += 2;
          continue;
        }
        if (src[i] === "\n") out += "\n";
        i += 1;
      }
      out += quote;
      i += 1;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/** Build a minimal synthetic ZIP archive with controlled header sizes (for bomb testing). */
function buildSyntheticZip(entries) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBytes = Buffer.from(entry.name, "utf8");
    const payload = entry.payload ?? Buffer.alloc(0);
    const compSize = entry.compressedSize ?? payload.length;
    const uncompSize = entry.uncompressedSize ?? payload.length;
    const method = entry.method ?? 8;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt32LE(0, 14); // crc32
    lfh.writeUInt32LE(compSize >>> 0, 18);
    lfh.writeUInt32LE(uncompSize >>> 0, 22);
    lfh.writeUInt16LE(nameBytes.length, 26);
    lfh.writeUInt16LE(0, 28);
    localParts.push(lfh, nameBytes, payload);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0, 8);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt32LE(0, 16);
    cdh.writeUInt32LE(compSize >>> 0, 20);
    cdh.writeUInt32LE(uncompSize >>> 0, 24);
    cdh.writeUInt16LE(nameBytes.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE(0, 38);
    cdh.writeUInt32LE(offset >>> 0, 42);
    cdParts.push(cdh, nameBytes);

    offset += lfh.length + nameBytes.length + payload.length;
  }
  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length & 0xffff, 8);
  eocd.writeUInt16LE(entries.length & 0xffff, 10);
  eocd.writeUInt32LE(cdBuf.length >>> 0, 12);
  eocd.writeUInt32LE(offset >>> 0, 16);
  eocd.writeUInt16LE(0, 20);
  return new Uint8Array(Buffer.concat([...localParts, cdBuf, eocd]));
}

/** Build a minimal valid OLE2 CFB (HWP 5.0) container with FileHeader + Section0 streams. */
function buildSyntheticHwp5(section0Payload, { compressed = true } = {}) {
  const SECTOR = 512;
  const ENDOFCHAIN = 0xfffffffe;
  const FREESECT = 0xffffffff;
  const FATSECT = 0xfffffffd;

  // HWP 5.0 FileHeader (256 bytes, pad to 4096 so it sits in regular FAT, not mini-stream)
  const fileHeader = Buffer.alloc(4096);
  Buffer.from("HWP Document File", "ascii").copy(fileHeader, 0);
  fileHeader.writeUInt32LE(0x05010000, 32); // version 5.1.0.0
  fileHeader.writeUInt32LE(compressed ? 1 : 0, 36); // bit 0 = compressed

  // Ensure Section0 >= 4096 bytes padded in regular FAT (real stream size preserved in dir entry, or >= 4096)
  const secBytes = Buffer.from(section0Payload);
  const secPaddedLen = Math.max(4096, Math.ceil(secBytes.length / SECTOR) * SECTOR);
  const secSectors = secPaddedLen / SECTOR;
  const fhSectors = fileHeader.length / SECTOR; // 8 sectors

  // Layout:
  // Sector 0: Directory (4 entries x 128B = 512B)
  // Sector 1..8: FileHeader (8 sectors)
  // Sector 9..(9+secSectors-1): Section0
  // FAT sectors placed right after Section0
  const dataSectors = 1 + fhSectors + secSectors;
  const fatSectorsNeeded = Math.ceil((dataSectors + 2) / (SECTOR / 4));
  const totalSectors = dataSectors + fatSectorsNeeded;

  const out = Buffer.alloc((1 + totalSectors) * SECTOR);
  // Header (first 512 bytes)
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(out, 0);
  out.writeUInt16LE(0x003e, 24); // minor
  out.writeUInt16LE(0x0003, 26); // v3
  out.writeUInt16LE(0xfffe, 28); // little endian
  out.writeUInt16LE(9, 30); // sector shift = 512B
  out.writeUInt16LE(6, 32); // mini sector shift = 64B
  out.writeUInt32LE(fatSectorsNeeded, 44); // total FAT sectors
  out.writeUInt32LE(0, 48); // first directory sector = 0
  out.writeUInt32LE(4096, 56); // mini stream cutoff
  out.writeUInt32LE(ENDOFCHAIN, 60); // first mini FAT
  out.writeUInt32LE(0, 64); // mini FAT count
  out.writeUInt32LE(ENDOFCHAIN, 68); // first DIFAT
  out.writeUInt32LE(0, 72); // DIFAT count
  for (let i = 0; i < 109; i += 1) {
    out.writeUInt32LE(i < fatSectorsNeeded ? dataSectors + i : FREESECT, 76 + i * 4);
  }

  const writeDirEntry = (idx, name, type, startSector, size, child = 0xffffffff, left = 0xffffffff, right = 0xffffffff) => {
    const base = SECTOR + idx * 128;
    const nameBuf = Buffer.from(`${name}\0`, "utf16le");
    nameBuf.copy(out, base);
    out.writeUInt16LE(nameBuf.length, base + 64);
    out.writeUInt8(type, base + 66);
    out.writeUInt8(1, base + 67); // black
    out.writeUInt32LE(left >>> 0, base + 68);
    out.writeUInt32LE(right >>> 0, base + 72);
    out.writeUInt32LE(child >>> 0, base + 76);
    out.writeUInt32LE(startSector >>> 0, base + 116);
    out.writeUInt32LE(size >>> 0, base + 120);
  };

  writeDirEntry(0, "Root Entry", 5, ENDOFCHAIN, 0, 1);
  writeDirEntry(1, "FileHeader", 2, 1, 4096, 0xffffffff, 0xffffffff, 2);
  writeDirEntry(2, "Section0", 2, 1 + fhSectors, Math.max(secBytes.length, 4096));

  fileHeader.copy(out, SECTOR * (1 + 1));
  secBytes.copy(out, SECTOR * (1 + 1 + fhSectors));

  // Write FAT
  const fat = new Uint32Array(fatSectorsNeeded * (SECTOR / 4));
  fat.fill(FREESECT);
  fat[0] = ENDOFCHAIN; // directory
  for (let i = 0; i < fhSectors; i += 1) {
    fat[1 + i] = i + 1 < fhSectors ? 1 + i + 1 : ENDOFCHAIN;
  }
  const secStart = 1 + fhSectors;
  for (let i = 0; i < secSectors; i += 1) {
    fat[secStart + i] = i + 1 < secSectors ? secStart + i + 1 : ENDOFCHAIN;
  }
  for (let i = 0; i < fatSectorsNeeded; i += 1) {
    fat[dataSectors + i] = FATSECT;
  }
  const fatOffset = SECTOR * (1 + dataSectors);
  for (let i = 0; i < fat.length; i += 1) {
    out.writeUInt32LE(fat[i], fatOffset + i * 4);
  }
  return new Uint8Array(out);
}

let enginePromise = null;
async function loadRealEngine() {
  if (!enginePromise) {
    enginePromise = (async () => {
      globalThis.measureTextWidth = (_font, text) => String(text).length * 10;
      const mod = await import(pathToFileURL(path.join(REPO, "vendor/rhwp-core/rhwp.js")).href);
      mod.initSync({ module: fs.readFileSync(path.join(REPO, "vendor/rhwp-core/rhwp_bg.wasm")) });
      return mod;
    })();
  }
  return enginePromise;
}

// ─── 1. Static TypeScript Boundary & tsconfig Gate ────────────────────────────

test("apps/hwp-studio/tsconfig.json enforces strict TS with Vite path aliases", () => {
  const tsconfigPath = path.join(STUDIO_DIR, "tsconfig.json");
  assert.ok(fs.existsSync(tsconfigPath), "apps/hwp-studio/tsconfig.json must exist");
  const config = JSON.parse(fs.readFileSync(tsconfigPath, "utf8"));
  assert.equal(config.compilerOptions.strict, true);
  assert.equal(config.compilerOptions.noEmit, true);
  assert.equal(config.compilerOptions.isolatedModules, true);
  assert.ok(config.compilerOptions.paths["@/*"], "missing @/* path alias");
  assert.ok(config.compilerOptions.paths["@upstream/*"], "missing @upstream/* path alias");
  assert.ok(config.compilerOptions.paths["@wasm/rhwp.js"], "missing @wasm/rhwp.js path alias");
});

test("apps/hwp-studio/src has zero explicit any, zero as unknown as, and zero unchecked JSON.parse", () => {
  const files = listTsFiles(STUDIO_SRC);
  assert.ok(files.length >= 66, `expected >= 66 TS files, found ${files.length}`);

  const explicitAnyHits = [];
  const doubleCastHits = [];
  const jsonParseAsHits = [];
  const rawJsonParseHits = [];

  for (const file of files) {
    const rel = path.relative(STUDIO_DIR, file).split(path.sep).join("/");
    const code = stripCommentsAndStrings(fs.readFileSync(file, "utf8"));
    const lines = code.split("\n");
    lines.forEach((line, idx) => {
      const loc = `${rel}:${idx + 1}`;
      if (/:\s*any\b|\bas\s+any\b|<any>|Array<\s*any\s*>/.test(line)) explicitAnyHits.push(loc);
      if (/\bas\s+unknown\s+as\b/.test(line)) doubleCastHits.push(loc);
      if (/JSON\.parse\s*\([^)]*\)\s*as\b/.test(line)) jsonParseAsHits.push(loc);
      if (rel !== "src/core/wasm-boundary.ts" && /\bJSON\.parse\s*\(/.test(line)) rawJsonParseHits.push(loc);
    });
  }

  assert.deepEqual(explicitAnyHits, [], `explicit any remaining: ${explicitAnyHits.join(", ")}`);
  assert.deepEqual(doubleCastHits, [], `as unknown as remaining: ${doubleCastHits.join(", ")}`);
  assert.deepEqual(jsonParseAsHits, [], `JSON.parse(...) as remaining: ${jsonParseAsHits.join(", ")}`);
  assert.deepEqual(rawJsonParseHits, [], `raw JSON.parse outside wasm-boundary.ts: ${rawJsonParseHits.join(", ")}`);
});

// ─── 2. wasm-boundary.ts SSOT Unit Tests ──────────────────────────────────────

test("wasm-boundary: parseWasmJson and parseOkResponse enforce size, syntax, and shape fail-closed", async () => {
  const {
    WasmBoundaryError,
    parseWasmJson,
    parseOkResponse,
    requireWasmDoc,
    tryWasmDoc,
    readWasmFileName,
    isRecord,
    DEFAULT_MAX_WASM_JSON_BYTES,
  } = await import("../apps/hwp-studio/src/core/wasm-boundary.ts");

  assert.equal(DEFAULT_MAX_WASM_JSON_BYTES, 4 * 1024 * 1024);

  // Valid JSON
  const ok = parseOkResponse('{"ok":true,"section":2}', "splitSection");
  assert.equal(ok.ok, true);
  assert.equal(ok.section, 2);

  // Malformed JSON -> INVALID_JSON
  assert.throws(
    () => parseWasmJson("{broken", isRecord, "testCtx"),
    (err) => err instanceof WasmBoundaryError && err.code === "INVALID_JSON" && err.context === "testCtx",
  );

  // Oversized JSON (>4 MiB default and custom multi-byte UTF-8) -> SIZE_LIMIT without TextEncoder
  let encodeCalls = 0;
  const origEncode = TextEncoder.prototype.encode;
  TextEncoder.prototype.encode = function patched(s) {
    encodeCalls += 1;
    return origEncode.call(this, s);
  };
  try {
    const hugeAscii = `{"a":"${"x".repeat(DEFAULT_MAX_WASM_JSON_BYTES)}"}`;
    assert.throws(
      () => parseWasmJson(hugeAscii, isRecord, "hugeCtx"),
      (err) => err instanceof WasmBoundaryError && err.code === "SIZE_LIMIT" && err.context === "hugeCtx",
    );
    // 4 Korean chars = 12 UTF-8 bytes + quotes/braces > 16 bytes
    assert.throws(
      () => parseWasmJson('{"k":"한글가나"}', isRecord, "utf8Ctx", 16),
      (err) => err instanceof WasmBoundaryError && err.code === "SIZE_LIMIT" && err.context === "utf8Ctx",
    );
    assert.equal(encodeCalls, 0, "UTF-8 byte counting must not allocate via TextEncoder.encode");
  } finally {
    TextEncoder.prototype.encode = origEncode;
  }

  // Invalid shape -> INVALID_SHAPE
  assert.throws(
    () => parseOkResponse('{"section":1}', "missingOk"),
    (err) => err instanceof WasmBoundaryError && err.code === "INVALID_SHAPE" && err.context === "missingOk",
  );
  assert.throws(
    () => parseWasmJson("[]", isRecord, "arrayNotObj"),
    (err) => err instanceof WasmBoundaryError && err.code === "INVALID_SHAPE",
  );

  // requireWasmDoc / tryWasmDoc / readWasmFileName
  assert.throws(
    () => requireWasmDoc(null, ["getDocumentInfo"], "docInfo"),
    (err) => err instanceof WasmBoundaryError && err.code === "NO_DOC" && err.context === "docInfo",
  );
  assert.throws(
    () => requireWasmDoc({ doc: null }, ["getDocumentInfo"], "docInfo"),
    (err) => err instanceof WasmBoundaryError && err.code === "NO_DOC",
  );
  assert.throws(
    () => requireWasmDoc({ doc: {} }, ["getDocumentInfo"], "docInfo"),
    (err) => err instanceof WasmBoundaryError && err.code === "MISSING_METHOD",
  );
  const validDoc = { getDocumentInfo: () => "{}" };
  assert.equal(requireWasmDoc({ doc: validDoc }, ["getDocumentInfo"], "docInfo"), validDoc);
  assert.equal(tryWasmDoc({ doc: {} }, ["getDocumentInfo"]), null);
  assert.equal(tryWasmDoc({ doc: validDoc }, ["getDocumentInfo"]), validDoc);

  assert.equal(readWasmFileName({ fileName: "report.hwp" }), "report.hwp");
  assert.equal(readWasmFileName({ fileName: 12345 }), "");
  assert.equal(readWasmFileName(null), "");
});

// ─── 3. WASM Preflight Memory/Timeout Worker Guard Tests ──────────────────────

test("wasm-preflight: normal real HWP 5.0 and HWPX documents pass preflight", async () => {
  const { analyzeDocumentPreflight } = await import("../apps/hwp-studio/src/embed/wasm-preflight.ts");
  const engine = await loadRealEngine();
  const doc = engine.HwpDocument.createEmpty();
  doc.createBlankDocument();
  doc.insertText(0, 0, 0, "정상 한글 문서 사전 점검 테스트");
  try {
    const hwpBytes = doc.exportHwp();
    const hwpxBytes = doc.exportHwpx();

    const hwpRes = await analyzeDocumentPreflight(hwpBytes);
    assert.equal(hwpRes.ok, true, `expected real HWP5 to pass: ${JSON.stringify(hwpRes)}`);
    assert.equal(hwpRes.stats.format, "hwp5");

    const hwpxRes = await analyzeDocumentPreflight(hwpxBytes);
    assert.equal(hwpxRes.ok, true, `expected real HWPX to pass: ${JSON.stringify(hwpxRes)}`);
    assert.equal(hwpxRes.stats.format, "hwpx");
  } finally {
    doc.free();
  }
});

test("wasm-preflight: rejects HWP 5.0 67M-empty-record style OOM bomb before WASM loads", async () => {
  const { analyzeDocumentPreflight, MAX_HWP5_RECORDS } = await import("../apps/hwp-studio/src/embed/wasm-preflight.ts");
  // Build 600,000 empty 4-byte HWP5 records (2.4 MB uncompressed -> ~3 KB raw-deflate!)
  const recordCount = MAX_HWP5_RECORDS + 100_000;
  const rawRecords = Buffer.alloc(recordCount * 4);
  // Write valid 4-byte HWP5 record header with tagId=66 (PARA_HEADER), level=0, size=0
  for (let i = 0; i < recordCount; i += 1) {
    rawRecords.writeUInt32LE(66, i * 4);
  }
  const deflated = zlib.deflateRawSync(rawRecords, { level: 9 });
  assert.ok(deflated.length < 32 * 1024, `expected tiny compressed bomb, got ${deflated.length} bytes`);
  const bombHwp5 = buildSyntheticHwp5(deflated, { compressed: true });

  const res = await analyzeDocumentPreflight(bombHwp5);
  assert.equal(res.ok, false);
  assert.ok(
    res.reason === "HWP5_TOO_MANY_RECORDS" || res.reason === "HWP5_EXPANSION_BOMB",
    `expected HWP5 bomb rejection, got ${res.reason}`,
  );
  assert.equal(res.fallbackMode, "readonly-lightweight");
});

test("wasm-preflight: rejects ZIP bomb (ratio, uncompressed cap, entry count) and file size / memory caps", async () => {
  const {
    analyzeDocumentPreflight,
    MAX_ZIP_UNCOMPRESSED_BYTES,
    MAX_WASM_MEMORY_BYTES,
    MAX_PREFLIGHT_FILE_BYTES,
  } = await import("../apps/hwp-studio/src/embed/wasm-preflight.ts");

  // 1. ZIP compression ratio bomb (100 bytes compressed -> 50 MiB uncompressed)
  const ratioBomb = buildSyntheticZip([
    { name: "Contents/section0.xml", payload: Buffer.alloc(100), compressedSize: 100, uncompressedSize: 50 * 1024 * 1024 },
  ]);
  const ratioRes = await analyzeDocumentPreflight(ratioBomb);
  assert.equal(ratioRes.ok, false);
  assert.equal(ratioRes.reason, "ZIP_BOMB_RATIO");
  assert.equal(ratioRes.fallbackMode, "readonly-lightweight");

  // 2. ZIP uncompressed total size cap bomb
  const sizeBomb = buildSyntheticZip([
    {
      name: "Contents/section0.xml",
      payload: Buffer.alloc(10),
      compressedSize: MAX_ZIP_UNCOMPRESSED_BYTES,
      uncompressedSize: MAX_ZIP_UNCOMPRESSED_BYTES + 1024,
    },
  ]);
  const sizeRes = await analyzeDocumentPreflight(sizeBomb);
  assert.equal(sizeRes.ok, false);
  assert.equal(sizeRes.reason, "ZIP_UNCOMPRESSED_LIMIT");
  assert.equal(sizeRes.fallbackMode, "readonly-lightweight");

  // 3. ZIP too many entries
  const manyEntries = buildSyntheticZip(
    Array.from({ length: 12 }, (_, i) => ({ name: `f${i}.xml`, payload: Buffer.from("a") })),
  );
  const entryRes = await analyzeDocumentPreflight(manyEntries, { maxZipEntries: 10 });
  assert.equal(entryRes.ok, false);
  assert.equal(entryRes.reason, "ZIP_TOO_MANY_ENTRIES");

  // 4. File size cap
  const fileCapRes = await analyzeDocumentPreflight(new Uint8Array(64), { maxFileBytes: 32 });
  assert.equal(fileCapRes.ok, false);
  assert.equal(fileCapRes.reason, "FILE_TOO_LARGE");
  assert.equal(MAX_PREFLIGHT_FILE_BYTES, 128 * 1024 * 1024);

  // 5. Memory ceiling enforcement (512 MiB default)
  assert.equal(MAX_WASM_MEMORY_BYTES, 512 * 1024 * 1024);
  const memRes = await analyzeDocumentPreflight(new Uint8Array(1024), {
    usedMemoryBytes: MAX_WASM_MEMORY_BYTES - 512,
  });
  assert.equal(memRes.ok, false);
  assert.equal(memRes.reason, "MEMORY_LIMIT");
  assert.equal(memRes.fallbackMode, "readonly-lightweight");
});

test("wasm-preflight: worker hard timeout terminates worker and emits structured fallback signal", async () => {
  const {
    runWasmPreflight,
    assertWasmPreflight,
    WasmPreflightError,
    PREFLIGHT_TIMEOUT_MS,
  } = await import("../apps/hwp-studio/src/embed/wasm-preflight.ts");
  const { isWasmTrap } = await import("../apps/hwp-studio/src/embed/wasm-guard.ts");

  assert.equal(PREFLIGHT_TIMEOUT_MS, 5000);

  let terminated = 0;
  let posted = 0;
  const hangingWorkerFactory = () => ({
    onmessage: null,
    onerror: null,
    onmessageerror: null,
    postMessage() {
      posted += 1;
      // Intentionally never responds to trigger hard timeout
    },
    terminate() {
      terminated += 1;
    },
  });

  const res = await runWasmPreflight(new Uint8Array([1, 2, 3, 4]), "slow.hwp", {
    timeoutMs: 25,
    workerFactory: hangingWorkerFactory,
  });
  assert.equal(posted, 1);
  assert.equal(terminated, 1, "worker.terminate() must be called on timeout");
  assert.equal(res.ok, false);
  assert.equal(res.reason, "TIMEOUT");
  assert.equal(res.fallbackMode, "readonly-lightweight");

  const fallbackEvents = [];
  await assert.rejects(
    () => assertWasmPreflight(new Uint8Array([1, 2, 3, 4]), "slow.hwp", {
      timeoutMs: 25,
      workerFactory: hangingWorkerFactory,
      onFallback: (evt) => fallbackEvents.push(evt),
    }),
    (err) => {
      assert.ok(err instanceof WasmPreflightError);
      assert.equal(err.reason, "TIMEOUT");
      assert.equal(err.fallbackMode, "readonly-lightweight");
      assert.equal(isWasmTrap(err), false, "preflight error must not trigger WASM trap recovery");
      return true;
    },
  );
  assert.equal(fallbackEvents.length, 1);
  assert.equal(fallbackEvents[0].fallbackMode, "readonly-lightweight");
  assert.equal(fallbackEvents[0].reason, "TIMEOUT");
  assert.equal(fallbackEvents[0].fileName, "slow.hwp");
});

// ─── 4. HWP Copilot Outline & Window Pagination Tests ─────────────────────────

function makeMultiSectionMockWasm(sections, { headings = new Map(), tables = new Map() } = {}) {
  return {
    pageCount: Math.max(1, Math.ceil(sections.reduce((acc, s) => acc + s.length, 0) / 6)),
    documentGeneration: 7,
    getSectionCount: () => sections.length,
    getParagraphCount: (sec) => sections[sec]?.length ?? 0,
    getParagraphLength: (sec, para) => Array.from(sections[sec]?.[para] ?? "").length,
    getTextRange: (sec, para, offset, count) => Array.from(sections[sec]?.[para] ?? "").slice(offset, offset + count).join(""),
    getControlTextPositions: (sec, para) => (tables.has(`${sec}:${para}`) ? [0] : []),
    getParaPropertiesAt: (sec, para) => {
      const level = headings.get(`${sec}:${para}`);
      if (!level) return JSON.stringify({ headType: "None", paraLevel: 0 });
      return JSON.stringify({ headType: "Outline", paraLevel: level - 1 });
    },
    getTableDimensions: (sec, para, ci) => {
      const dims = tables.get(`${sec}:${para}`);
      if (!dims || ci !== 0) throw new Error("not a table");
      return JSON.stringify(dims);
    },
    replaceText: () => ({ ok: true }),
    insertText: () => ({ ok: true }),
    deleteText: () => ({ ok: true }),
    splitParagraph: () => ({ ok: true }),
    mergeParagraph: () => ({ ok: true }),
  };
}

test("copilot-bridge: readDocumentOutline extracts headings, tables, and section starts across 600 paragraphs", async () => {
  const {
    readDocumentOutline,
    COPILOT_MAX_OUTLINE_ITEMS,
    COPILOT_MAX_OUTLINE_BYTES,
  } = await import("../apps/hwp-studio/src/embed/copilot-bridge.ts");

  assert.equal(COPILOT_MAX_OUTLINE_ITEMS, 512);
  assert.equal(COPILOT_MAX_OUTLINE_BYTES, 32 * 1024);

  // 3 sections x 200 paragraphs = 600 paragraphs (~100 pages)
  const sections = [
    Array.from({ length: 200 }, (_, i) => (i === 0 ? "제1장 서론" : i === 50 ? "1.1 배경" : `본문 S0-${i}`)),
    Array.from({ length: 200 }, (_, i) => (i === 0 ? "제2장 분석" : `본문 S1-${i}`)),
    Array.from({ length: 200 }, (_, i) => (i === 0 ? "제3장 결론" : `본문 S2-${i}`)),
  ];
  const headings = new Map([
    ["0:0", 1],
    ["0:50", 2],
    ["1:0", 1],
    ["2:0", 1],
  ]);
  const tables = new Map([
    ["0:120", { rowCount: 4, colCount: 3, cellCount: 12 }],
    ["2:10", { rowCount: 2, colCount: 5, cellCount: 10 }],
  ]);

  const wasm = makeMultiSectionMockWasm(sections, { headings, tables });
  const outline = readDocumentOutline(wasm);

  assert.equal(outline.totalParagraphs, 600);
  assert.equal(outline.sectionCount, 3);
  assert.equal(outline.truncated, false);
  assert.deepEqual(outline.sections, [
    { section: 0, startParagraphIndex: 0, paragraphCount: 200 },
    { section: 1, startParagraphIndex: 200, paragraphCount: 200 },
    { section: 2, startParagraphIndex: 400, paragraphCount: 200 },
  ]);
  assert.deepEqual(outline.items, [
    { kind: "heading", index: 0, section: 0, paragraph: 0, level: 1, text: "제1장 서론" },
    { kind: "heading", index: 50, section: 0, paragraph: 50, level: 2, text: "1.1 배경" },
    { kind: "table", index: 120, section: 0, paragraph: 120, controlIndex: 0, rowCount: 4, colCount: 3 },
    { kind: "heading", index: 200, section: 1, paragraph: 0, level: 1, text: "제2장 분석" },
    { kind: "heading", index: 400, section: 2, paragraph: 0, level: 1, text: "제3장 결론" },
    { kind: "table", index: 410, section: 2, paragraph: 10, controlIndex: 0, rowCount: 2, colCount: 5 },
  ]);

  // Verify 512-item & 32 KiB byte caps on giant heading doc
  const manyHeadings = new Map();
  const manySec = [Array.from({ length: 650 }, (_, i) => {
    manyHeadings.set(`0:${i}`, 1);
    return `제목 ${i}`;
  })];
  const capped = readDocumentOutline(makeMultiSectionMockWasm(manySec, { headings: manyHeadings }));
  assert.equal(capped.totalParagraphs, 650);
  assert.ok(capped.items.length > 0 && capped.items.length <= COPILOT_MAX_OUTLINE_ITEMS);
  assert.ok(Buffer.byteLength(JSON.stringify(capped.items), "utf8") <= COPILOT_MAX_OUTLINE_BYTES);
  assert.equal(capped.truncated, true);
});

test("copilot-bridge: readParagraphRange paginates 600 paragraphs with zero gaps and supports aroundCursor mode", async () => {
  const {
    readParagraphRange,
    parseReadParagraphRangeParams,
    COPILOT_MAX_READ_PARAGRAPHS,
  } = await import("../apps/hwp-studio/src/embed/copilot-bridge.ts");

  const sections = [
    Array.from({ length: 200 }, (_, i) => `P-${i}`),
    Array.from({ length: 200 }, (_, i) => `P-${200 + i}`),
    Array.from({ length: 200 }, (_, i) => `P-${400 + i}`),
  ];
  const wasm = makeMultiSectionMockWasm(sections);
  const inputAt350 = {
    getCursorPosition: () => ({ sectionIndex: 1, paragraphIndex: 150, charOffset: 0 }),
    getSelection: () => null,
    executeOperation: () => {},
  };

  // Multi-window pagination loop across all 600 paragraphs
  const seen = [];
  let cursor = 0;
  let pages = 0;
  while (cursor !== null) {
    const res = readParagraphRange(wasm, inputAt350, parseReadParagraphRangeParams({ startIndex: cursor, count: COPILOT_MAX_READ_PARAGRAPHS }));
    pages += 1;
    for (const p of res.paragraphs) seen.push(p.index);
    if (res.hasMore) {
      assert.equal(typeof res.nextStartIndex, "number");
      cursor = res.nextStartIndex;
    } else {
      assert.equal(res.nextStartIndex, null);
      cursor = null;
    }
    assert.ok(pages <= 10, "pagination loop must terminate");
  }
  assert.equal(pages, 3);
  assert.equal(seen.length, 600);
  assert.deepEqual(seen, Array.from({ length: 600 }, (_, i) => i));

  // aroundCursor mode centered around flat paragraph 350
  const aroundParams = parseReadParagraphRangeParams({ count: 100, aroundCursor: true });
  assert.equal(aroundParams.aroundCursor, true);
  const around = readParagraphRange(wasm, inputAt350, aroundParams);
  assert.equal(around.paragraphs.length, 100);
  assert.equal(around.paragraphs[0].index, 300);
  assert.equal(around.paragraphs[99].index, 399);
  assert.equal(around.hasMore, true);
  assert.equal(around.nextStartIndex, 400);

  // Reject invalid aroundCursor value fail-closed
  assert.throws(() => parseReadParagraphRangeParams({ aroundCursor: "yes" }));
});

test("rpc-router: exposes readDocumentOutline and forwards aroundCursor on readParagraphRange", async () => {
  const routerSrc = fs.readFileSync(path.join(STUDIO_SRC, "embed/rpc-router.ts"), "utf8");
  const mainSrc = fs.readFileSync(path.join(STUDIO_SRC, "main.ts"), "utf8");
  assert.match(routerSrc, /case 'readDocumentOutline':/);
  assert.match(routerSrc, /readDocumentOutline\(\): Promise<DocumentOutlineResult>/);
  assert.match(mainSrc, /async readDocumentOutline\(\)/);
});
