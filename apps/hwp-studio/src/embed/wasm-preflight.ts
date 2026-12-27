// ConsorsOffice: WASM preflight memory/timeout/bomb guard for HWP 5.0 (OLE2) and HWPX (ZIP).
// Inspects untrusted binary structure inside a Web Worker with a hard timeout BEFORE the main
// thread hands bytes to `HwpDocument`, rejecting ZIP bombs (including forged-header deflate bombs),
// HWP 5.0 67M-empty-record OOM bombs, OLE2 FAT/MiniFAT/DIFAT cycles, oversized files/streams,
// and memory ceiling breaches fail-closed with a structured lightweight fallback signal.

export const PREFLIGHT_TIMEOUT_MS = 5000;
export const MAX_WASM_MEMORY_BYTES = 512 * 1024 * 1024;
export const MAX_PREFLIGHT_FILE_BYTES = 128 * 1024 * 1024;
export const MAX_PREFLIGHT_EVENT_HISTORY = 64;

export const MAX_ZIP_ENTRIES = 10_000;
export const MAX_ZIP_UNCOMPRESSED_BYTES = 256 * 1024 * 1024;
export const MAX_ZIP_COMPRESSION_RATIO = 100;
export const ZIP_RATIO_MIN_UNCOMPRESSED_BYTES = 1024 * 1024;

export const MAX_OLE2_SECTORS = 262_144;
export const MAX_OLE2_DIR_ENTRIES = 4_096;
export const MAX_HWP5_BODYTEXT_UNCOMPRESSED_BYTES = 64 * 1024 * 1024;
export const MAX_HWP5_EXPANSION_RATIO = 100;
export const MAX_HWP5_RECORDS = 500_000;
export const MAX_HWP5_STREAM_READ_BYTES = 16 * 1024 * 1024;

export type WasmPreflightFormat = 'hwpx' | 'hwp5' | 'hwp3' | 'hml' | 'unknown';

export type WasmPreflightReason =
  | 'FILE_TOO_LARGE'
  | 'ZIP_TOO_MANY_ENTRIES'
  | 'ZIP_UNCOMPRESSED_LIMIT'
  | 'ZIP_BOMB_RATIO'
  | 'ZIP_MALFORMED'
  | 'OLE2_TOO_MANY_SECTORS'
  | 'OLE2_TOO_MANY_ENTRIES'
  | 'OLE2_MALFORMED'
  | 'HWP5_EXPANSION_BOMB'
  | 'HWP5_TOO_MANY_RECORDS'
  | 'HWP5_UNCOMPRESSED_LIMIT'
  | 'UNSUPPORTED_RUNTIME'
  | 'MEMORY_LIMIT'
  | 'TIMEOUT'
  | 'WORKER_FAILED';

export interface WasmPreflightStats {
  readonly format: WasmPreflightFormat;
  readonly fileBytes: number;
  readonly estimatedMemoryBytes: number;
  readonly entryCount?: number;
  readonly uncompressedBytes?: number;
  readonly maxCompressionRatio?: number;
  readonly sectorCount?: number;
  readonly recordCount?: number;
}

export interface WasmPreflightResult {
  readonly ok: boolean;
  readonly reason?: WasmPreflightReason;
  readonly message?: string;
  readonly fallbackMode?: 'readonly-lightweight';
  readonly stats: WasmPreflightStats;
}

export interface WasmPreflightFallbackEvent {
  readonly at: string;
  readonly fileName: string;
  readonly reason: WasmPreflightReason;
  readonly message: string;
  readonly fallbackMode: 'readonly-lightweight';
  readonly stats: WasmPreflightStats;
}

export interface WasmPreflightOptions {
  readonly maxFileBytes?: number;
  readonly maxMemoryBytes?: number;
  readonly usedMemoryBytes?: number;
  readonly maxZipEntries?: number;
  readonly maxZipUncompressedBytes?: number;
  readonly maxZipCompressionRatio?: number;
  readonly maxOle2Sectors?: number;
  readonly maxOle2DirEntries?: number;
  readonly maxHwp5UncompressedBytes?: number;
  readonly maxHwp5ExpansionRatio?: number;
  readonly maxHwp5Records?: number;
  readonly maxHwp5StreamBytes?: number;
}

export interface PreflightWorkerLike {
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onmessageerror: ((event: unknown) => void) | null;
  postMessage(message: unknown): void;
  terminate(): void;
}

export interface RunWasmPreflightOptions extends WasmPreflightOptions {
  readonly timeoutMs?: number;
  readonly workerFactory?: () => PreflightWorkerLike;
  readonly onFallback?: (event: WasmPreflightFallbackEvent) => void;
}

export class WasmPreflightError extends Error {
  readonly reason: WasmPreflightReason;
  readonly fallbackMode: 'readonly-lightweight';
  readonly stats: WasmPreflightStats;
  readonly fileName: string;

  constructor(fileName: string, result: WasmPreflightResult) {
    const reason = result.reason ?? 'WORKER_FAILED';
    const message = result.message ?? `문서 사전 안전 검사에서 차단되었습니다 (${reason}).`;
    super(message);
    this.name = 'WasmPreflightError';
    this.reason = reason;
    this.fallbackMode = 'readonly-lightweight';
    this.stats = result.stats;
    this.fileName = fileName;
  }
}

export function isWasmPreflightError(error: unknown): error is WasmPreflightError {
  return error instanceof WasmPreflightError;
}

interface ResolvedLimits {
  readonly maxFileBytes: number;
  readonly maxMemoryBytes: number;
  readonly usedMemoryBytes: number;
  readonly maxZipEntries: number;
  readonly maxZipUncompressedBytes: number;
  readonly maxZipCompressionRatio: number;
  readonly maxOle2Sectors: number;
  readonly maxOle2DirEntries: number;
  readonly maxHwp5UncompressedBytes: number;
  readonly maxHwp5ExpansionRatio: number;
  readonly maxHwp5Records: number;
  readonly maxHwp5StreamBytes: number;
}

function readRuntimeHeapBytes(): number {
  const perf = typeof performance !== 'undefined' ? performance : null;
  if (!perf || typeof perf !== 'object') return 0;
  const mem: unknown = Reflect.get(perf, 'memory');
  if (!mem || typeof mem !== 'object') return 0;
  const used: unknown = Reflect.get(mem, 'usedJSHeapSize');
  return typeof used === 'number' && Number.isFinite(used) && used > 0 ? used : 0;
}

function resolveLimits(options?: WasmPreflightOptions): ResolvedLimits {
  return {
    maxFileBytes: options?.maxFileBytes ?? MAX_PREFLIGHT_FILE_BYTES,
    maxMemoryBytes: options?.maxMemoryBytes ?? MAX_WASM_MEMORY_BYTES,
    usedMemoryBytes: options?.usedMemoryBytes ?? readRuntimeHeapBytes(),
    maxZipEntries: options?.maxZipEntries ?? MAX_ZIP_ENTRIES,
    maxZipUncompressedBytes: options?.maxZipUncompressedBytes ?? MAX_ZIP_UNCOMPRESSED_BYTES,
    maxZipCompressionRatio: options?.maxZipCompressionRatio ?? MAX_ZIP_COMPRESSION_RATIO,
    maxOle2Sectors: options?.maxOle2Sectors ?? MAX_OLE2_SECTORS,
    maxOle2DirEntries: options?.maxOle2DirEntries ?? MAX_OLE2_DIR_ENTRIES,
    maxHwp5UncompressedBytes: options?.maxHwp5UncompressedBytes ?? MAX_HWP5_BODYTEXT_UNCOMPRESSED_BYTES,
    maxHwp5ExpansionRatio: options?.maxHwp5ExpansionRatio ?? MAX_HWP5_EXPANSION_RATIO,
    maxHwp5Records: options?.maxHwp5Records ?? MAX_HWP5_RECORDS,
    maxHwp5StreamBytes: options?.maxHwp5StreamBytes ?? MAX_HWP5_STREAM_READ_BYTES,
  };
}

function rejectPreflight(
  reason: WasmPreflightReason,
  message: string,
  stats: WasmPreflightStats,
): WasmPreflightResult {
  return {
    ok: false,
    reason,
    message,
    fallbackMode: 'readonly-lightweight',
    stats,
  };
}

function isZipMagic(data: Uint8Array): boolean {
  return data.byteLength >= 4
    && data[0] === 0x50
    && data[1] === 0x4b
    && ((data[2] === 0x03 && data[3] === 0x04) || (data[2] === 0x05 && data[3] === 0x06));
}

const OLE2_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1] as const;

function isOle2Magic(data: Uint8Array): boolean {
  if (data.byteLength < 8) return false;
  for (let i = 0; i < OLE2_MAGIC.length; i += 1) {
    if (data[i] !== OLE2_MAGIC[i]) return false;
  }
  return true;
}

function sniffFormat(data: Uint8Array): WasmPreflightFormat {
  if (isZipMagic(data)) return 'hwpx';
  if (isOle2Magic(data)) return 'hwp5';
  if (data.byteLength >= 20) {
    let prefix = '';
    const n = Math.min(32, data.byteLength);
    for (let i = 0; i < n; i += 1) prefix += String.fromCharCode(data[i]);
    if (prefix.startsWith('HWP Document File V3.')) return 'hwp3';
    if (prefix.trimStart().startsWith('<?xml') || prefix.includes('<HWPML')) return 'hml';
  }
  return 'unknown';
}

function readUint64Safe(view: DataView, offset: number): number {
  const lo = view.getUint32(offset, true);
  const hi = view.getUint32(offset + 4, true);
  return hi * 0x1_0000_0000 + lo;
}

function findZipEocd(view: DataView, byteLength: number): number {
  const minPos = Math.max(0, byteLength - 65_557);
  for (let pos = byteLength - 22; pos >= minPos; pos -= 1) {
    if (view.getUint32(pos, true) === 0x06054b50) {
      const commentLen = view.getUint16(pos + 20, true);
      if (pos + 22 + commentLen === byteLength) return pos;
    }
  }
  return -1;
}

interface ZipEntryMeta {
  readonly method: number;
  readonly compSize: number;
  readonly uncompSize: number;
  readonly localHeaderOffset: number;
}

interface DeflateRawPassResult {
  readonly reason: WasmPreflightReason | null;
  readonly emittedBytes: number;
  readonly trailingJunk: boolean;
  readonly errorCode: string | null;
}

function getTrailingJunkErrorCode(error: unknown): string | null {
  if (!error || typeof error !== 'object') return null;
  const code: unknown = Reflect.get(error, 'code');
  return typeof code === 'string' ? code : null;
}

function isTrailingJunkAfterStreamEnd(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  if (getTrailingJunkErrorCode(error) === 'ERR_TRAILING_JUNK_AFTER_STREAM_END') return true;
  const message: unknown = Reflect.get(error, 'message');
  return typeof message === 'string'
    && /trailing|junk|extra\s+bytes|past\s+the\s+end/i.test(message);
}

/**
 * Runs one pass of raw-deflate streaming through `DecompressionStream('deflate-raw')` in 32 KiB slices.
 * Fails closed (`UNSUPPORTED_RUNTIME` or `malformedReason`) if runtime support is missing or
 * the compressed stream is corrupt/truncated.
 */
async function runDeflateRawOnce(
  compressed: Uint8Array,
  onChunk: (chunk: Uint8Array) => WasmPreflightReason | null,
  malformedReason: WasmPreflightReason,
): Promise<DeflateRawPassResult> {
  if (typeof DecompressionStream !== 'function' || typeof ReadableStream !== 'function') {
    return { reason: 'UNSUPPORTED_RUNTIME', emittedBytes: 0, trailingJunk: false, errorCode: null };
  }
  const SLICE = 32 * 1024;
  let offset = 0;
  let emittedBytes = 0;
  const source = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= compressed.byteLength) {
        controller.close();
        return;
      }
      const end = Math.min(offset + SLICE, compressed.byteLength);
      controller.enqueue(compressed.subarray(offset, end));
      offset = end;
    },
  });
  const inflated = source.pipeThrough(new DecompressionStream('deflate-raw'));
  const reader = inflated.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      emittedBytes += value.byteLength;
      const failure = onChunk(value);
      if (failure) {
        await reader.cancel().catch(() => undefined);
        return { reason: failure, emittedBytes, trailingJunk: false, errorCode: null };
      }
    }
    return { reason: null, emittedBytes, trailingJunk: false, errorCode: null };
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    return {
      reason: malformedReason,
      emittedBytes,
      trailingJunk: isTrailingJunkAfterStreamEnd(error),
      errorCode: getTrailingJunkErrorCode(error),
    };
  }
}

async function streamDeflateRaw(
  compressed: Uint8Array,
  onChunk: (chunk: Uint8Array) => WasmPreflightReason | null,
  malformedReason: WasmPreflightReason,
): Promise<WasmPreflightReason | null> {
  const pass = await runDeflateRawOnce(compressed, onChunk, malformedReason);
  return pass.reason;
}

async function inspectZip(data: Uint8Array, limits: ResolvedLimits): Promise<WasmPreflightResult> {
  const len = data.byteLength;
  const view = new DataView(data.buffer, data.byteOffset, len);
  const eocdPos = findZipEocd(view, len);
  if (eocdPos < 0) {
    return rejectPreflight(
      'ZIP_MALFORMED',
      'HWPX 압축 구조가 손상되어 안전하게 열 수 없습니다.',
      { format: 'hwpx', fileBytes: len, estimatedMemoryBytes: len * 2 },
    );
  }

  let entryCount = view.getUint16(eocdPos + 10, true);
  let cdSize = view.getUint32(eocdPos + 12, true);
  let cdOffset = view.getUint32(eocdPos + 16, true);

  // ZIP64 End of Central Directory Locator (20 bytes immediately before EOCD): fail closed if sentinel lacks valid ZIP64 record.
  if (entryCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    if (eocdPos < 20 || view.getUint32(eocdPos - 20, true) !== 0x07064b50) {
      return rejectPreflight(
        'ZIP_MALFORMED',
        'HWPX ZIP64 확장 헤더가 누락되었거나 손상되었습니다.',
        { format: 'hwpx', fileBytes: len, estimatedMemoryBytes: len * 2 },
      );
    }
    const z64Offset = readUint64Safe(view, eocdPos - 12);
    if (z64Offset + 56 > len || view.getUint32(z64Offset, true) !== 0x06064b50) {
      return rejectPreflight(
        'ZIP_MALFORMED',
        'HWPX ZIP64 중앙 디렉터리 레코드가 손상되었습니다.',
        { format: 'hwpx', fileBytes: len, estimatedMemoryBytes: len * 2 },
      );
    }
    entryCount = readUint64Safe(view, z64Offset + 32);
    cdSize = readUint64Safe(view, z64Offset + 40);
    cdOffset = readUint64Safe(view, z64Offset + 48);
  }

  if (entryCount > limits.maxZipEntries) {
    return rejectPreflight(
      'ZIP_TOO_MANY_ENTRIES',
      `HWPX 내부 항목 수(${entryCount})가 안전 상한(${limits.maxZipEntries})을 초과했습니다.`,
      { format: 'hwpx', fileBytes: len, estimatedMemoryBytes: len * 2, entryCount },
    );
  }

  if (cdOffset + cdSize > len || cdOffset + cdSize > eocdPos) {
    return rejectPreflight(
      'ZIP_MALFORMED',
      'HWPX 중앙 디렉터리 범위가 파일 크기를 벗어납니다.',
      { format: 'hwpx', fileBytes: len, estimatedMemoryBytes: len * 2, entryCount },
    );
  }

  let cursor = cdOffset;
  const cdEnd = cdOffset + cdSize;
  let parsedEntries = 0;
  let declaredTotalUncompressed = 0;
  let declaredTotalCompressed = 0;
  let maxRatio = 1;
  const entries: ZipEntryMeta[] = [];

  while (cursor < cdEnd) {
    if (cursor + 46 > cdEnd || view.getUint32(cursor, true) !== 0x02014b50) {
      return rejectPreflight(
        'ZIP_MALFORMED',
        'HWPX 중앙 디렉터리 서명이 올바르지 않습니다.',
        { format: 'hwpx', fileBytes: len, estimatedMemoryBytes: len * 2, entryCount: parsedEntries },
      );
    }
    parsedEntries += 1;
    if (parsedEntries > limits.maxZipEntries) {
      return rejectPreflight(
        'ZIP_TOO_MANY_ENTRIES',
        `HWPX 내부 항목 수가 안전 상한(${limits.maxZipEntries})을 초과했습니다.`,
        { format: 'hwpx', fileBytes: len, estimatedMemoryBytes: len * 2 + declaredTotalUncompressed * 2, entryCount: parsedEntries, uncompressedBytes: declaredTotalUncompressed, maxCompressionRatio: maxRatio },
      );
    }

    const method = view.getUint16(cursor + 10, true);
    let compSize = view.getUint32(cursor + 20, true);
    let uncompSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    let localHeaderOffset = view.getUint32(cursor + 42, true);
    const nextCursor = cursor + 46 + nameLen + extraLen + commentLen;
    if (nextCursor > cdEnd) {
      return rejectPreflight(
        'ZIP_MALFORMED',
        'HWPX 항목 헤더가 손상되었습니다.',
        { format: 'hwpx', fileBytes: len, estimatedMemoryBytes: len * 2 + declaredTotalUncompressed * 2, entryCount: parsedEntries },
      );
    }

    // Parse ZIP64 extra field (header id 0x0001) when 32-bit fields hold sentinel values; fail closed if unresolved.
    if (uncompSize === 0xffffffff || compSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
      let ex = cursor + 46 + nameLen;
      const exEnd = ex + extraLen;
      let resolvedZ64 = false;
      while (ex + 4 <= exEnd) {
        const headerId = view.getUint16(ex, true);
        const fieldSize = view.getUint16(ex + 2, true);
        if (ex + 4 + fieldSize > exEnd) break;
        if (headerId === 0x0001) {
          let p = ex + 4;
          const fieldEnd = ex + 4 + fieldSize;
          if (uncompSize === 0xffffffff && p + 8 <= fieldEnd) {
            uncompSize = readUint64Safe(view, p);
            p += 8;
          }
          if (compSize === 0xffffffff && p + 8 <= fieldEnd) {
            compSize = readUint64Safe(view, p);
            p += 8;
          }
          if (localHeaderOffset === 0xffffffff && p + 8 <= fieldEnd) {
            localHeaderOffset = readUint64Safe(view, p);
          }
          resolvedZ64 = uncompSize !== 0xffffffff && compSize !== 0xffffffff && localHeaderOffset !== 0xffffffff;
          break;
        }
        ex += 4 + fieldSize;
      }
      if (!resolvedZ64) {
        return rejectPreflight(
          'ZIP_MALFORMED',
          'HWPX ZIP64 항목 크기 정보가 누락되었습니다.',
          { format: 'hwpx', fileBytes: len, estimatedMemoryBytes: len * 2, entryCount: parsedEntries },
        );
      }
    }

    declaredTotalUncompressed += uncompSize;
    declaredTotalCompressed += compSize;
    if (uncompSize >= ZIP_RATIO_MIN_UNCOMPRESSED_BYTES) {
      const ratio = uncompSize / Math.max(1, compSize);
      if (ratio > maxRatio) maxRatio = ratio;
      if (ratio > limits.maxZipCompressionRatio) {
        return rejectPreflight(
          'ZIP_BOMB_RATIO',
          `비정상 압축 비율(${Math.round(ratio)}:1)이 감지되어 문서를 읽기 전용 안전 모드로 전환합니다.`,
          {
            format: 'hwpx',
            fileBytes: len,
            estimatedMemoryBytes: len * 2 + declaredTotalUncompressed * 2,
            entryCount: parsedEntries,
            uncompressedBytes: declaredTotalUncompressed,
            maxCompressionRatio: ratio,
          },
        );
      }
    }

    if (declaredTotalUncompressed > limits.maxZipUncompressedBytes) {
      return rejectPreflight(
        'ZIP_UNCOMPRESSED_LIMIT',
        `HWPX 압축 해제 총 크기(${Math.round(declaredTotalUncompressed / (1024 * 1024))} MiB)가 안전 상한을 초과했습니다.`,
        {
          format: 'hwpx',
          fileBytes: len,
          estimatedMemoryBytes: len * 2 + declaredTotalUncompressed * 2,
          entryCount: parsedEntries,
          uncompressedBytes: declaredTotalUncompressed,
          maxCompressionRatio: maxRatio,
        },
      );
    }

    entries.push({ method, compSize, uncompSize, localHeaderOffset });
    cursor = nextCursor;
  }

  if (parsedEntries !== entryCount || cursor !== cdEnd) {
    return rejectPreflight(
      'ZIP_MALFORMED',
      'HWPX 중앙 디렉터리 항목 수가 헤더 선언과 일치하지 않습니다.',
      { format: 'hwpx', fileBytes: len, estimatedMemoryBytes: len * 2, entryCount: parsedEntries },
    );
  }

  if (declaredTotalUncompressed >= ZIP_RATIO_MIN_UNCOMPRESSED_BYTES) {
    const overallDeclaredRatio = declaredTotalUncompressed / Math.max(1, declaredTotalCompressed);
    if (overallDeclaredRatio > maxRatio) maxRatio = overallDeclaredRatio;
    if (overallDeclaredRatio > limits.maxZipCompressionRatio) {
      return rejectPreflight(
        'ZIP_BOMB_RATIO',
        `전체 압축 해제 비율(${Math.round(overallDeclaredRatio)}:1)이 안전 상한을 초과했습니다.`,
        {
          format: 'hwpx',
          fileBytes: len,
          estimatedMemoryBytes: len * 2 + declaredTotalUncompressed * 2,
          entryCount: parsedEntries,
          uncompressedBytes: declaredTotalUncompressed,
          maxCompressionRatio: overallDeclaredRatio,
        },
      );
    }
  }

  // Verify Local File Headers and actual payload sizes (streaming deflate verification catches forged CD headers).
  let actualTotalUncompressed = 0;
  let actualTotalCompressed = 0;
  for (const entry of entries) {
    if (entry.localHeaderOffset + 30 > cdOffset || view.getUint32(entry.localHeaderOffset, true) !== 0x04034b50) {
      return rejectPreflight(
        'ZIP_MALFORMED',
        'HWPX 로컬 파일 헤더 서명 또는 오프셋이 손상되었습니다.',
        { format: 'hwpx', fileBytes: len, estimatedMemoryBytes: len * 2 + actualTotalUncompressed * 2, entryCount: parsedEntries },
      );
    }
    const lfhNameLen = view.getUint16(entry.localHeaderOffset + 26, true);
    const lfhExtraLen = view.getUint16(entry.localHeaderOffset + 28, true);
    const dataStart = entry.localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
    const dataEnd = dataStart + entry.compSize;
    if (dataStart > cdOffset || dataEnd > cdOffset) {
      return rejectPreflight(
        'ZIP_MALFORMED',
        'HWPX 항목 데이터 범위가 중앙 디렉터리를 침범합니다.',
        { format: 'hwpx', fileBytes: len, estimatedMemoryBytes: len * 2 + actualTotalUncompressed * 2, entryCount: parsedEntries },
      );
    }

    actualTotalCompressed += entry.compSize;

    if (entry.method === 0) {
      if (entry.compSize !== entry.uncompSize) {
        return rejectPreflight(
          'ZIP_MALFORMED',
          'HWPX 비압축 항목의 크기가 일치하지 않습니다.',
          { format: 'hwpx', fileBytes: len, estimatedMemoryBytes: len * 2 + actualTotalUncompressed * 2, entryCount: parsedEntries },
        );
      }
      actualTotalUncompressed += entry.compSize;
      if (actualTotalUncompressed > limits.maxZipUncompressedBytes) {
        return rejectPreflight(
          'ZIP_UNCOMPRESSED_LIMIT',
          'HWPX 실제 압축 해제 크기가 안전 상한을 초과했습니다.',
          {
            format: 'hwpx',
            fileBytes: len,
            estimatedMemoryBytes: len * 2 + actualTotalUncompressed * 2,
            entryCount: parsedEntries,
            uncompressedBytes: actualTotalUncompressed,
            maxCompressionRatio: maxRatio,
          },
        );
      }
    } else if (entry.method === 8) {
      let entryActual = 0;
      const failure = await streamDeflateRaw(
        data.subarray(dataStart, dataEnd),
        (chunk) => {
          entryActual += chunk.byteLength;
          if (actualTotalUncompressed + entryActual > limits.maxZipUncompressedBytes) {
            return 'ZIP_UNCOMPRESSED_LIMIT';
          }
          if (entryActual >= ZIP_RATIO_MIN_UNCOMPRESSED_BYTES) {
            const ratio = entryActual / Math.max(1, entry.compSize);
            if (ratio > maxRatio) maxRatio = ratio;
            if (ratio > limits.maxZipCompressionRatio) return 'ZIP_BOMB_RATIO';
          }
          return null;
        },
        'ZIP_MALFORMED',
      );
      if (failure) {
        const msg = failure === 'ZIP_BOMB_RATIO'
          ? `실제 압축 해제 비율(${Math.round(maxRatio)}:1)이 안전 상한을 초과해 문서를 차단했습니다.`
          : failure === 'ZIP_UNCOMPRESSED_LIMIT'
            ? 'HWPX 실제 압축 해제 총 크기가 안전 상한을 초과했습니다.'
            : failure === 'UNSUPPORTED_RUNTIME'
              ? '현재 런타임이 압축 스트림 검증을 지원하지 않아 문서를 열지 않았습니다.'
              : 'HWPX 압축 스트림이 손상되어 안전하게 열 수 없습니다.';
        return rejectPreflight(failure, msg, {
          format: 'hwpx',
          fileBytes: len,
          estimatedMemoryBytes: len * 2 + (actualTotalUncompressed + entryActual) * 2,
          entryCount: parsedEntries,
          uncompressedBytes: actualTotalUncompressed + entryActual,
          maxCompressionRatio: maxRatio,
        });
      }
      if (entryActual !== entry.uncompSize) {
        return rejectPreflight(
          'ZIP_MALFORMED',
          'HWPX 항목의 실제 압축 해제 크기가 헤더 선언과 다릅니다.',
          {
            format: 'hwpx',
            fileBytes: len,
            estimatedMemoryBytes: len * 2 + (actualTotalUncompressed + entryActual) * 2,
            entryCount: parsedEntries,
            uncompressedBytes: actualTotalUncompressed + entryActual,
            maxCompressionRatio: maxRatio,
          },
        );
      }
      actualTotalUncompressed += entryActual;
    } else {
      return rejectPreflight(
        'ZIP_MALFORMED',
        `지원하지 않는 HWPX 압축 방식(${entry.method})입니다.`,
        { format: 'hwpx', fileBytes: len, estimatedMemoryBytes: len * 2 + actualTotalUncompressed * 2, entryCount: parsedEntries },
      );
    }
  }

  if (actualTotalUncompressed >= ZIP_RATIO_MIN_UNCOMPRESSED_BYTES) {
    const overallRatio = actualTotalUncompressed / Math.max(1, actualTotalCompressed);
    if (overallRatio > maxRatio) maxRatio = overallRatio;
    if (overallRatio > limits.maxZipCompressionRatio) {
      return rejectPreflight(
        'ZIP_BOMB_RATIO',
        `전체 실제 압축 해제 비율(${Math.round(overallRatio)}:1)이 안전 상한을 초과했습니다.`,
        {
          format: 'hwpx',
          fileBytes: len,
          estimatedMemoryBytes: len * 2 + actualTotalUncompressed * 2,
          entryCount: parsedEntries,
          uncompressedBytes: actualTotalUncompressed,
          maxCompressionRatio: overallRatio,
        },
      );
    }
  }

  const estimatedMemoryBytes = len * 2 + actualTotalUncompressed * 2;
  if (limits.usedMemoryBytes + estimatedMemoryBytes > limits.maxMemoryBytes) {
    return rejectPreflight(
      'MEMORY_LIMIT',
      '예상 메모리 사용량이 안전 상한(512 MiB)을 초과하여 문서를 열지 않았습니다.',
      {
        format: 'hwpx',
        fileBytes: len,
        estimatedMemoryBytes,
        entryCount: parsedEntries,
        uncompressedBytes: actualTotalUncompressed,
        maxCompressionRatio: maxRatio,
      },
    );
  }

  return {
    ok: true,
    stats: {
      format: 'hwpx',
      fileBytes: len,
      estimatedMemoryBytes,
      entryCount: parsedEntries,
      uncompressedBytes: actualTotalUncompressed,
      maxCompressionRatio: maxRatio,
    },
  };
}

// ─── HWP 5.0 (OLE2 CFB) Incremental Record & Expansion Scanner ───────────────

const OLE2_MAX_REG_SECT = 0xfffffffa;
const OLE2_ENDOFCHAIN = 0xfffffffe;
const OLE2_FREESECT = 0xffffffff;

interface Ole2DirEntry {
  readonly name: string;
  readonly type: number;
  readonly startSector: number;
  readonly size: number;
}

type ReadBytesResult =
  | { readonly ok: true; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly reason: WasmPreflightReason; readonly message: string };

interface Hwp5ScanState {
  recordCount: number;
  totalUncompressedBytes: number;
  streamUncompressedBytes: number;
  streamCompressedBytes: number;
  maxStreamRatio: number;
  // Incremental HWP5 record header state machine (4-byte header + optional 4-byte extended size)
  phase: 'header' | 'extSize' | 'payload';
  buf: Uint8Array;
  bufLen: number;
  payloadRemaining: number;
}

function createHwp5ScanState(): Hwp5ScanState {
  return {
    recordCount: 0,
    totalUncompressedBytes: 0,
    streamUncompressedBytes: 0,
    streamCompressedBytes: 0,
    maxStreamRatio: 1,
    phase: 'header',
    buf: new Uint8Array(4),
    bufLen: 0,
    payloadRemaining: 0,
  };
}

function resetStreamParser(state: Hwp5ScanState, streamCompressedBytes: number): void {
  state.phase = 'header';
  state.bufLen = 0;
  state.payloadRemaining = 0;
  state.streamUncompressedBytes = 0;
  state.streamCompressedBytes = streamCompressedBytes;
}

function feedHwp5Bytes(
  chunk: Uint8Array,
  state: Hwp5ScanState,
  limits: ResolvedLimits,
): WasmPreflightReason | null {
  state.totalUncompressedBytes += chunk.byteLength;
  state.streamUncompressedBytes += chunk.byteLength;

  if (state.totalUncompressedBytes > limits.maxHwp5UncompressedBytes) {
    return 'HWP5_UNCOMPRESSED_LIMIT';
  }
  // Enforce expansion ratio PER STREAM so an incompressible stream cannot mask a bomb in another stream.
  if (
    state.streamCompressedBytes > 0
    && state.streamUncompressedBytes >= ZIP_RATIO_MIN_UNCOMPRESSED_BYTES
  ) {
    const ratio = state.streamUncompressedBytes / state.streamCompressedBytes;
    if (ratio > state.maxStreamRatio) state.maxStreamRatio = ratio;
    if (ratio > limits.maxHwp5ExpansionRatio) {
      return 'HWP5_EXPANSION_BOMB';
    }
  }

  let offset = 0;
  const len = chunk.byteLength;
  while (offset < len) {
    if (state.phase === 'payload') {
      const skip = Math.min(state.payloadRemaining, len - offset);
      state.payloadRemaining -= skip;
      offset += skip;
      if (state.payloadRemaining === 0) {
        state.phase = 'header';
        state.bufLen = 0;
      }
      continue;
    }

    const need = 4 - state.bufLen;
    const take = Math.min(need, len - offset);
    for (let i = 0; i < take; i += 1) {
      state.buf[state.bufLen + i] = chunk[offset + i];
    }
    state.bufLen += take;
    offset += take;
    if (state.bufLen < 4) break;

    const word = (
      state.buf[0]
      | (state.buf[1] << 8)
      | (state.buf[2] << 16)
      | (state.buf[3] << 24)
    ) >>> 0;
    state.bufLen = 0;

    if (state.phase === 'header') {
      state.recordCount += 1;
      if (state.recordCount > limits.maxHwp5Records) {
        return 'HWP5_TOO_MANY_RECORDS';
      }
      const size = (word >>> 20) & 0xfff;
      if (size === 0xfff) {
        state.phase = 'extSize';
      } else if (size > 0) {
        state.phase = 'payload';
        state.payloadRemaining = size;
      }
    } else {
      // extSize
      if (word > 0) {
        state.phase = 'payload';
        state.payloadRemaining = word;
      } else {
        state.phase = 'header';
      }
    }
  }
  return null;
}

const MAX_HWP5_TRAILING_PADDING_BYTES = 512;
const MAX_HWP5_TRAILING_SCAN_LEN = 32;
const MAX_HWP5_TRAILING_RETRY_BYTES = 4 * 1024 * 1024;

function isCleanHwp5RecordBoundary(state: Hwp5ScanState, baseRecordCount: number): boolean {
  return state.phase === 'header'
    && state.bufLen === 0
    && state.payloadRemaining === 0
    && state.recordCount > baseRecordCount;
}

function buildHwp5TrailingTrimCandidates(compressed: Uint8Array): number[] {
  const len = compressed.byteLength;
  const seen = new Set<number>();
  const candidates: number[] = [];
  const push = (trim: number) => {
    if (trim <= 0 || trim >= len || seen.has(trim)) return;
    seen.add(trim);
    candidates.push(trim);
  };

  // Most real HWP 5.0 writers append an 8-byte trailer after raw-deflate BFINAL; try it first.
  push(8);
  let trailingZeros = 0;
  const zeroLimit = Math.min(len - 1, MAX_HWP5_TRAILING_PADDING_BYTES);
  while (trailingZeros < zeroLimit && compressed[len - 1 - trailingZeros] === 0) {
    trailingZeros += 1;
  }
  if (trailingZeros > 0) {
    push(trailingZeros);
    if (trailingZeros + 8 <= MAX_HWP5_TRAILING_PADDING_BYTES) push(trailingZeros + 8);
  }
  for (const common of [4, 2, 12, 16]) push(common);
  if (len <= 256 * 1024) {
    for (let trim = 1; trim <= MAX_HWP5_TRAILING_SCAN_LEN; trim += 1) push(trim);
  }
  return candidates;
}

async function scanDeflatedHwp5Stream(
  compressed: Uint8Array,
  state: Hwp5ScanState,
  limits: ResolvedLimits,
): Promise<WasmPreflightReason | null> {
  const baseRecordCount = state.recordCount;
  const baseUncompressedBytes = state.totalUncompressedBytes;
  const baseMaxRatio = state.maxStreamRatio;

  const firstPass = await runDeflateRawOnce(
    compressed,
    (chunk) => feedHwp5Bytes(chunk, state, limits),
    'OLE2_MALFORMED',
  );
  if (firstPass.reason === null) return null;
  if (firstPass.reason !== 'OLE2_MALFORMED' || !firstPass.trailingJunk) {
    return firstPass.reason;
  }

  const firstPassRecordCount = state.recordCount;
  const firstPassUncompressed = state.totalUncompressedBytes;
  const firstPassMaxRatio = state.maxStreamRatio;
  const firstPassCleanBoundary = isCleanHwp5RecordBoundary(state, baseRecordCount);

  // WebKit's DecompressionStream('deflate-raw') rejects the whole chunk containing trailing
  // trailer/padding bytes (emitting 0 bytes for <=32 KiB streams) with "Extra bytes past the end.".
  // Re-verify by trimming known HWP 5.0 trailing padding so 100% of decompressed bytes are scanned
  // while truncated/corrupt streams still fail closed.
  let retriedBytes = 0;
  for (const trim of buildHwp5TrailingTrimCandidates(compressed)) {
    const trimmedLen = compressed.byteLength - trim;
    if (retriedBytes > 0 && retriedBytes + trimmedLen > MAX_HWP5_TRAILING_RETRY_BYTES) break;
    retriedBytes += trimmedLen;

    state.recordCount = baseRecordCount;
    state.totalUncompressedBytes = baseUncompressedBytes;
    state.maxStreamRatio = baseMaxRatio;
    resetStreamParser(state, trimmedLen);

    const retry = await runDeflateRawOnce(
      compressed.subarray(0, trimmedLen),
      (chunk) => feedHwp5Bytes(chunk, state, limits),
      'OLE2_MALFORMED',
    );
    if (retry.reason === null) {
      if (isCleanHwp5RecordBoundary(state, baseRecordCount)) return null;
      continue;
    }
    if (retry.reason !== 'OLE2_MALFORMED') return retry.reason;
  }

  if (
    firstPass.errorCode === 'ERR_TRAILING_JUNK_AFTER_STREAM_END'
    && firstPass.emittedBytes > 0
    && firstPassCleanBoundary
  ) {
    state.recordCount = firstPassRecordCount;
    state.totalUncompressedBytes = firstPassUncompressed;
    state.maxStreamRatio = firstPassMaxRatio;
    return null;
  }

  state.recordCount = baseRecordCount;
  state.totalUncompressedBytes = baseUncompressedBytes;
  state.maxStreamRatio = baseMaxRatio;
  return 'OLE2_MALFORMED';
}

function readOle2Chain(
  data: Uint8Array,
  fat: Uint32Array,
  startSector: number,
  sectorSize: number,
  expectedBytes: number,
  maxAllowedBytes: number,
): ReadBytesResult {
  if (expectedBytes > maxAllowedBytes) {
    return {
      ok: false,
      reason: 'HWP5_UNCOMPRESSED_LIMIT',
      message: `HWP 5.0 스트림 크기(${Math.round(expectedBytes / (1024 * 1024))} MiB)가 안전 상한을 초과했습니다.`,
    };
  }
  if (expectedBytes === 0 || startSector === OLE2_ENDOFCHAIN) {
    return { ok: true, bytes: new Uint8Array(0) };
  }
  if (startSector > OLE2_MAX_REG_SECT) {
    return { ok: false, reason: 'OLE2_MALFORMED', message: 'HWP 5.0 스트림 시작 섹터가 올바르지 않습니다.' };
  }

  const chunks: Uint8Array[] = [];
  const visited = new Set<number>();
  let total = 0;
  let sect = startSector;

  while (sect <= OLE2_MAX_REG_SECT && total < expectedBytes) {
    if (visited.has(sect)) {
      return { ok: false, reason: 'OLE2_MALFORMED', message: 'HWP 5.0 FAT 체인에 순환 참조가 있습니다.' };
    }
    visited.add(sect);
    const pos = (sect + 1) * sectorSize;
    if (pos + sectorSize > data.byteLength) {
      return { ok: false, reason: 'OLE2_MALFORMED', message: 'HWP 5.0 FAT 섹터 오프셋이 파일 범위를 벗어납니다.' };
    }
    const take = Math.min(sectorSize, expectedBytes - total);
    chunks.push(data.subarray(pos, pos + take));
    total += take;
    if (sect >= fat.length) {
      if (total < expectedBytes) {
        return { ok: false, reason: 'OLE2_MALFORMED', message: 'HWP 5.0 FAT 테이블이 스트림 끝보다 먼저 종료되었습니다.' };
      }
      break;
    }
    const next = fat[sect];
    if (visited.has(next)) {
      return { ok: false, reason: 'OLE2_MALFORMED', message: 'HWP 5.0 FAT 체인에 순환 참조가 있습니다.' };
    }
    if (next === OLE2_ENDOFCHAIN || next === OLE2_FREESECT) break;
    sect = next;
  }

  const out = new Uint8Array(total);
  let cursor = 0;
  for (const chunk of chunks) {
    out.set(chunk, cursor);
    cursor += chunk.byteLength;
  }
  return { ok: true, bytes: out };
}

function readMiniStreamSlice(
  miniContainer: Uint8Array,
  miniFat: Uint32Array,
  startMiniSector: number,
  miniSectorSize: number,
  expectedBytes: number,
  maxAllowedBytes: number,
): ReadBytesResult {
  if (expectedBytes > maxAllowedBytes) {
    return {
      ok: false,
      reason: 'HWP5_UNCOMPRESSED_LIMIT',
      message: 'HWP 5.0 미니 스트림 크기가 안전 상한을 초과했습니다.',
    };
  }
  if (expectedBytes === 0 || startMiniSector === OLE2_ENDOFCHAIN) {
    return { ok: true, bytes: new Uint8Array(0) };
  }
  if (startMiniSector > OLE2_MAX_REG_SECT) {
    return { ok: false, reason: 'OLE2_MALFORMED', message: 'HWP 5.0 미니 스트림 시작 섹터가 올바르지 않습니다.' };
  }

  const chunks: Uint8Array[] = [];
  const visited = new Set<number>();
  let total = 0;
  let sect = startMiniSector;

  while (sect <= OLE2_MAX_REG_SECT && total < expectedBytes) {
    if (visited.has(sect)) {
      return { ok: false, reason: 'OLE2_MALFORMED', message: 'HWP 5.0 MiniFAT 체인에 순환 참조가 있습니다.' };
    }
    visited.add(sect);
    const pos = sect * miniSectorSize;
    if (pos + miniSectorSize > miniContainer.byteLength) {
      return { ok: false, reason: 'OLE2_MALFORMED', message: 'HWP 5.0 미니 섹터 오프셋이 범위를 벗어납니다.' };
    }
    const take = Math.min(miniSectorSize, expectedBytes - total);
    chunks.push(miniContainer.subarray(pos, pos + take));
    total += take;
    if (sect >= miniFat.length) {
      if (total < expectedBytes) {
        return { ok: false, reason: 'OLE2_MALFORMED', message: 'HWP 5.0 MiniFAT이 스트림 끝보다 먼저 종료되었습니다.' };
      }
      break;
    }
    const next = miniFat[sect];
    if (visited.has(next)) {
      return { ok: false, reason: 'OLE2_MALFORMED', message: 'HWP 5.0 MiniFAT 체인에 순환 참조가 있습니다.' };
    }
    if (next === OLE2_ENDOFCHAIN || next === OLE2_FREESECT) break;
    sect = next;
  }

  const out = new Uint8Array(total);
  let cursor = 0;
  for (const chunk of chunks) {
    out.set(chunk, cursor);
    cursor += chunk.byteLength;
  }
  return { ok: true, bytes: out };
}

function decodeUtf16LeName(data: Uint8Array, start: number, byteLen: number): string {
  const usable = Math.min(64, Math.max(0, byteLen - 2));
  let name = '';
  for (let i = 0; i + 1 < usable; i += 2) {
    const code = data[start + i] | (data[start + i + 1] << 8);
    if (code === 0) break;
    name += String.fromCharCode(code);
  }
  return name;
}

async function inspectOle2Hwp5(data: Uint8Array, limits: ResolvedLimits): Promise<WasmPreflightResult> {
  const len = data.byteLength;
  if (len < 512) {
    return rejectPreflight(
      'OLE2_MALFORMED',
      'HWP 5.0 컨테이너 헤더가 손상되었습니다.',
      { format: 'hwp5', fileBytes: len, estimatedMemoryBytes: len * 2 },
    );
  }

  const view = new DataView(data.buffer, data.byteOffset, len);
  const majorVersion = view.getUint16(26, true);
  const sectorShift = view.getUint16(30, true);
  const miniSectorShift = view.getUint16(32, true);
  if ((sectorShift !== 9 && sectorShift !== 12) || miniSectorShift < 4 || miniSectorShift > sectorShift) {
    return rejectPreflight(
      'OLE2_MALFORMED',
      'HWP 5.0 섹터 크기 정보가 올바르지 않습니다.',
      { format: 'hwp5', fileBytes: len, estimatedMemoryBytes: len * 2 },
    );
  }

  const sectorSize = 1 << sectorShift;
  const miniSectorSize = 1 << miniSectorShift;
  const totalFatSectors = view.getUint32(44, true);
  const firstDirSector = view.getUint32(48, true);
  const miniStreamCutoff = view.getUint32(56, true);
  const firstMiniFatSector = view.getUint32(60, true);
  const miniFatSectorCount = view.getUint32(64, true);
  const firstDifatSector = view.getUint32(68, true);
  const difatSectorCount = view.getUint32(72, true);

  const sectorCount = Math.floor(Math.max(0, len - sectorSize) / sectorSize);
  const entriesPerFatSector = sectorSize / 4;
  const maxFatSectors = Math.ceil(limits.maxOle2Sectors / entriesPerFatSector) + 16;

  if (sectorCount > limits.maxOle2Sectors || totalFatSectors > maxFatSectors) {
    return rejectPreflight(
      'OLE2_TOO_MANY_SECTORS',
      `HWP 5.0 섹터 수(${Math.max(sectorCount, totalFatSectors)})가 안전 상한을 초과했습니다.`,
      { format: 'hwp5', fileBytes: len, estimatedMemoryBytes: len * 2, sectorCount },
    );
  }

  // Collect FAT sector IDs from header DIFAT (109 entries) + DIFAT chain; fail closed on DIFAT cycle or out-of-bounds.
  const fatSectorIds: number[] = [];
  for (let i = 0; i < 109 && fatSectorIds.length < totalFatSectors; i += 1) {
    const id = view.getUint32(76 + i * 4, true);
    if (id <= OLE2_MAX_REG_SECT) fatSectorIds.push(id);
  }
  let difatSect = firstDifatSector;
  const visitedDifat = new Set<number>();
  for (let d = 0; d < difatSectorCount && difatSect <= OLE2_MAX_REG_SECT && fatSectorIds.length < totalFatSectors; d += 1) {
    if (visitedDifat.has(difatSect)) {
      return rejectPreflight(
        'OLE2_MALFORMED',
        'HWP 5.0 DIFAT 체인에 순환 참조가 있습니다.',
        { format: 'hwp5', fileBytes: len, estimatedMemoryBytes: len * 2, sectorCount },
      );
    }
    visitedDifat.add(difatSect);
    const pos = (difatSect + 1) * sectorSize;
    if (pos + sectorSize > len) {
      return rejectPreflight(
        'OLE2_MALFORMED',
        'HWP 5.0 DIFAT 섹터 오프셋이 파일 범위를 벗어납니다.',
        { format: 'hwp5', fileBytes: len, estimatedMemoryBytes: len * 2, sectorCount },
      );
    }
    for (let i = 0; i < entriesPerFatSector - 1 && fatSectorIds.length < totalFatSectors; i += 1) {
      const id = view.getUint32(pos + i * 4, true);
      if (id <= OLE2_MAX_REG_SECT) fatSectorIds.push(id);
    }
    difatSect = view.getUint32(pos + (entriesPerFatSector - 1) * 4, true);
  }

  // Build FAT table
  const fat = new Uint32Array(fatSectorIds.length * entriesPerFatSector);
  for (let i = 0; i < fatSectorIds.length; i += 1) {
    const pos = (fatSectorIds[i] + 1) * sectorSize;
    if (pos + sectorSize > len) {
      return rejectPreflight(
        'OLE2_MALFORMED',
        'HWP 5.0 FAT 섹터가 파일 범위를 벗어납니다.',
        { format: 'hwp5', fileBytes: len, estimatedMemoryBytes: len * 2, sectorCount },
      );
    }
    for (let j = 0; j < entriesPerFatSector; j += 1) {
      fat[i * entriesPerFatSector + j] = view.getUint32(pos + j * 4, true);
    }
  }

  // Read directory entries (fail closed on cycle or exceeding maxOle2DirEntries)
  const maxDirBytes = limits.maxOle2DirEntries * 128;
  const dirRead = readOle2Chain(data, fat, firstDirSector, sectorSize, maxDirBytes + 128, maxDirBytes + 128);
  if (!dirRead.ok) {
    return rejectPreflight(
      dirRead.reason,
      dirRead.message,
      { format: 'hwp5', fileBytes: len, estimatedMemoryBytes: len * 2, sectorCount },
    );
  }
  const dirBytes = dirRead.bytes;

  const dirCount = Math.floor(dirBytes.byteLength / 128);
  if (dirCount > limits.maxOle2DirEntries) {
    return rejectPreflight(
      'OLE2_TOO_MANY_ENTRIES',
      `HWP 5.0 디렉터리 항목 수가 안전 상한(${limits.maxOle2DirEntries})을 초과했습니다.`,
      { format: 'hwp5', fileBytes: len, estimatedMemoryBytes: len * 2, sectorCount, entryCount: dirCount },
    );
  }

  const dirView = new DataView(dirBytes.buffer, dirBytes.byteOffset, dirBytes.byteLength);
  const entries: Ole2DirEntry[] = [];
  for (let i = 0; i < dirCount; i += 1) {
    const base = i * 128;
    const type = dirBytes[base + 66];
    if (type === 0) continue;
    const nameLen = dirView.getUint16(base + 64, true);
    const name = decodeUtf16LeName(dirBytes, base, nameLen);
    const startSector = dirView.getUint32(base + 116, true);
    const size = majorVersion >= 4
      ? readUint64Safe(dirView, base + 120)
      : dirView.getUint32(base + 120, true);
    entries.push({ name, type, startSector, size });
  }

  // Prepare MiniStream + MiniFAT fail-closed when needed (never falls back to regular FAT on cycle/overflow).
  const rootEntry = entries.find((e) => e.type === 5);
  let miniContainer: Uint8Array | null = null;
  let miniFat: Uint32Array | null = null;
  let miniLoaded = false;

  const ensureMiniStream = (): { ok: true; container: Uint8Array; fat: Uint32Array } | { ok: false; reason: WasmPreflightReason; message: string } => {
    if (miniLoaded && miniContainer && miniFat) {
      return { ok: true, container: miniContainer, fat: miniFat };
    }
    if (!rootEntry || rootEntry.size <= 0 || firstMiniFatSector > OLE2_MAX_REG_SECT) {
      return { ok: false, reason: 'OLE2_MALFORMED', message: 'HWP 5.0 미니 스트림 구조가 누락되었습니다.' };
    }
    const miniFatBytes = miniFatSectorCount * sectorSize;
    const rawMiniFat = readOle2Chain(data, fat, firstMiniFatSector, sectorSize, miniFatBytes, limits.maxHwp5StreamBytes);
    if (!rawMiniFat.ok) return rawMiniFat;
    const mfView = new DataView(rawMiniFat.bytes.buffer, rawMiniFat.bytes.byteOffset, rawMiniFat.bytes.byteLength);
    miniFat = new Uint32Array(Math.floor(rawMiniFat.bytes.byteLength / 4));
    for (let i = 0; i < miniFat.length; i += 1) miniFat[i] = mfView.getUint32(i * 4, true);

    const rawContainer = readOle2Chain(data, fat, rootEntry.startSector, sectorSize, rootEntry.size, limits.maxHwp5StreamBytes);
    if (!rawContainer.ok) return rawContainer;
    miniContainer = rawContainer.bytes;
    miniLoaded = true;
    return { ok: true, container: miniContainer, fat: miniFat };
  };

  const readEntryBytes = (entry: Ole2DirEntry): ReadBytesResult => {
    if (entry.size > limits.maxHwp5StreamBytes) {
      return {
        ok: false,
        reason: 'HWP5_UNCOMPRESSED_LIMIT',
        message: `HWP 5.0 스트림 "${entry.name}" 크기(${Math.round(entry.size / (1024 * 1024))} MiB)가 안전 상한을 초과했습니다.`,
      };
    }
    if (entry.size === 0) return { ok: true, bytes: new Uint8Array(0) };
    if (miniStreamCutoff > 0 && entry.size < miniStreamCutoff) {
      const mini = ensureMiniStream();
      if (!mini.ok) return mini;
      return readMiniStreamSlice(mini.container, mini.fat, entry.startSector, miniSectorSize, entry.size, limits.maxHwp5StreamBytes);
    }
    return readOle2Chain(data, fat, entry.startSector, sectorSize, entry.size, limits.maxHwp5StreamBytes);
  };

  // Inspect FileHeader for compression/encryption flags (fail closed on cycle or overflow).
  let isCompressed = false;
  let isEncrypted = false;
  const fileHeaderEntry = entries.find((e) => e.type === 2 && e.name === 'FileHeader');
  if (fileHeaderEntry) {
    const fhRead = readEntryBytes(fileHeaderEntry);
    if (!fhRead.ok) {
      return rejectPreflight(
        fhRead.reason,
        fhRead.message,
        { format: 'hwp5', fileBytes: len, estimatedMemoryBytes: len * 2, sectorCount, entryCount: entries.length },
      );
    }
    const fhBytes = fhRead.bytes;
    if (fhBytes.byteLength >= 40) {
      const fhView = new DataView(fhBytes.buffer, fhBytes.byteOffset, fhBytes.byteLength);
      const flags = fhView.getUint32(36, true);
      isCompressed = (flags & 0x01) !== 0;
      isEncrypted = (flags & 0x02) !== 0;
    }
  }

  // Scan DocInfo and BodyText/Section* streams incrementally when not encrypted (fail closed on any error).
  const scanState = createHwp5ScanState();
  if (!isEncrypted) {
    const targetStreams = entries.filter(
      (e) => e.type === 2 && (e.name === 'DocInfo' || /^Section\d+$/i.test(e.name)),
    );
    for (const stream of targetStreams) {
      const streamRead = readEntryBytes(stream);
      if (!streamRead.ok) {
        return rejectPreflight(
          streamRead.reason,
          streamRead.message,
          {
            format: 'hwp5',
            fileBytes: len,
            estimatedMemoryBytes: len * 2 + scanState.totalUncompressedBytes * 4,
            sectorCount,
            entryCount: entries.length,
            uncompressedBytes: scanState.totalUncompressedBytes,
            recordCount: scanState.recordCount,
          },
        );
      }
      const rawStream = streamRead.bytes;
      if (rawStream.byteLength === 0) continue;
      resetStreamParser(scanState, rawStream.byteLength);
      const failure = isCompressed
        ? await scanDeflatedHwp5Stream(rawStream, scanState, limits)
        : feedHwp5Bytes(rawStream, scanState, limits);
      if (failure) {
        const msg = failure === 'HWP5_TOO_MANY_RECORDS'
          ? `HWP 문서 레코드 수(${scanState.recordCount.toLocaleString()})가 안전 상한(${limits.maxHwp5Records.toLocaleString()})을 초과해 읽기 전용 안전 모드로 전환합니다.`
          : failure === 'HWP5_EXPANSION_BOMB'
            ? `HWP 본문 스트림 압축 해제 비율(${Math.round(scanState.maxStreamRatio)}:1)이 안전 상한을 초과해 읽기 전용 안전 모드로 전환합니다.`
            : failure === 'HWP5_UNCOMPRESSED_LIMIT'
              ? 'HWP 본문 압축 해제 크기가 안전 상한을 초과해 읽기 전용 안전 모드로 전환합니다.'
              : failure === 'UNSUPPORTED_RUNTIME'
                ? '현재 런타임이 HWP 압축 스트림 검증을 지원하지 않아 문서를 열지 않았습니다.'
                : 'HWP 5.0 본문 압축 스트림이 손상되어 안전하게 열 수 없습니다.';
        return rejectPreflight(failure, msg, {
          format: 'hwp5',
          fileBytes: len,
          estimatedMemoryBytes: len * 2 + scanState.totalUncompressedBytes * 4,
          sectorCount,
          entryCount: entries.length,
          uncompressedBytes: scanState.totalUncompressedBytes,
          maxCompressionRatio: scanState.maxStreamRatio,
          recordCount: scanState.recordCount,
        });
      }
    }
  }

  const estimatedMemoryBytes = len * 2 + scanState.totalUncompressedBytes * 4;
  if (limits.usedMemoryBytes + estimatedMemoryBytes > limits.maxMemoryBytes) {
    return rejectPreflight(
      'MEMORY_LIMIT',
      '예상 메모리 사용량이 안전 상한(512 MiB)을 초과하여 문서를 열지 않았습니다.',
      {
        format: 'hwp5',
        fileBytes: len,
        estimatedMemoryBytes,
        sectorCount,
        entryCount: entries.length,
        uncompressedBytes: scanState.totalUncompressedBytes,
        maxCompressionRatio: scanState.maxStreamRatio,
        recordCount: scanState.recordCount,
      },
    );
  }

  return {
    ok: true,
    stats: {
      format: 'hwp5',
      fileBytes: len,
      estimatedMemoryBytes,
      sectorCount,
      entryCount: entries.length,
      uncompressedBytes: scanState.totalUncompressedBytes,
      maxCompressionRatio: scanState.maxStreamRatio,
      recordCount: scanState.recordCount,
    },
  };
}

/**
 * Pure, testable preflight structural analyzer. Never throws on hostile input; returns
 * `{ ok: false, reason, fallbackMode: 'readonly-lightweight', ... }` when any limit is breached.
 */
export async function analyzeDocumentPreflight(
  data: Uint8Array,
  options?: WasmPreflightOptions,
): Promise<WasmPreflightResult> {
  const limits = resolveLimits(options);
  const len = data.byteLength;
  const format = sniffFormat(data);

  if (len > limits.maxFileBytes) {
    return rejectPreflight(
      'FILE_TOO_LARGE',
      `문서 크기(${Math.round(len / (1024 * 1024))} MiB)가 안전 상한(${Math.round(limits.maxFileBytes / (1024 * 1024))} MiB)을 초과했습니다.`,
      { format, fileBytes: len, estimatedMemoryBytes: len * 2 },
    );
  }

  if (limits.usedMemoryBytes + len * 2 > limits.maxMemoryBytes) {
    return rejectPreflight(
      'MEMORY_LIMIT',
      '현재 메모리 사용량이 안전 상한(512 MiB)에 근접하여 문서를 열지 않았습니다.',
      { format, fileBytes: len, estimatedMemoryBytes: len * 2 },
    );
  }

  if (format === 'hwpx') return inspectZip(data, limits);
  if (format === 'hwp5') return inspectOle2Hwp5(data, limits);

  return {
    ok: true,
    stats: {
      format,
      fileBytes: len,
      estimatedMemoryBytes: len * 2,
    },
  };
}

function defaultWorkerFactory(): PreflightWorkerLike {
  return new Worker(new URL('./wasm-preflight-worker.ts', import.meta.url), { type: 'module' });
}

function isPreflightResult(value: unknown): value is WasmPreflightResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const ok: unknown = Reflect.get(value, 'ok');
  const stats: unknown = Reflect.get(value, 'stats');
  return typeof ok === 'boolean' && typeof stats === 'object' && stats !== null;
}

/**
 * Runs `analyzeDocumentPreflight` inside an isolated Web Worker with a hard timeout
 * (`PREFLIGHT_TIMEOUT_MS = 5000`). On timeout, `worker.terminate()` is invoked immediately
 * and a structured `readonly-lightweight` fallback result is returned.
 */
export async function runWasmPreflight(
  data: Uint8Array,
  _fileName: string,
  options?: RunWasmPreflightOptions,
): Promise<WasmPreflightResult> {
  const limits = resolveLimits(options);
  const timeoutMs = options?.timeoutMs ?? PREFLIGHT_TIMEOUT_MS;
  const format = sniffFormat(data);

  // Fast-reject oversized files or memory-ceiling breaches BEFORE cloning bytes to a Worker.
  if (data.byteLength > limits.maxFileBytes) {
    return rejectPreflight(
      'FILE_TOO_LARGE',
      `문서 크기(${Math.round(data.byteLength / (1024 * 1024))} MiB)가 안전 상한을 초과했습니다.`,
      { format, fileBytes: data.byteLength, estimatedMemoryBytes: data.byteLength * 2 },
    );
  }
  if (limits.usedMemoryBytes + data.byteLength * 2 > limits.maxMemoryBytes) {
    return rejectPreflight(
      'MEMORY_LIMIT',
      '현재 메모리 사용량이 안전 상한(512 MiB)을 초과하여 문서를 열지 않았습니다.',
      { format, fileBytes: data.byteLength, estimatedMemoryBytes: data.byteLength * 2 },
    );
  }

  const workerOptions: WasmPreflightOptions = {
    maxFileBytes: limits.maxFileBytes,
    maxMemoryBytes: limits.maxMemoryBytes,
    usedMemoryBytes: limits.usedMemoryBytes,
    maxZipEntries: limits.maxZipEntries,
    maxZipUncompressedBytes: limits.maxZipUncompressedBytes,
    maxZipCompressionRatio: limits.maxZipCompressionRatio,
    maxOle2Sectors: limits.maxOle2Sectors,
    maxOle2DirEntries: limits.maxOle2DirEntries,
    maxHwp5UncompressedBytes: limits.maxHwp5UncompressedBytes,
    maxHwp5ExpansionRatio: limits.maxHwp5ExpansionRatio,
    maxHwp5Records: limits.maxHwp5Records,
    maxHwp5StreamBytes: limits.maxHwp5StreamBytes,
  };

  // Fallback for non-Worker test environments and opaque-origin sandboxed iframes (where
  // `new Worker(sameAppUrl)` throws `SecurityError` because sandbox without `allow-same-origin`
  // has origin `'null'`). Runs the full Fail-Closed binary analyzer under the same timeout race.
  const isOpaqueSandbox = (typeof self !== 'undefined' && Reflect.get(self, 'origin') === 'null')
    || (typeof location !== 'undefined' && location.origin === 'null');
  if (!options?.workerFactory && (typeof Worker === 'undefined' || isOpaqueSandbox)) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        analyzeDocumentPreflight(data, workerOptions),
        new Promise<WasmPreflightResult>((resolve) => {
          timer = setTimeout(() => {
            resolve(rejectPreflight(
              'TIMEOUT',
              `문서 사전 안전 검사가 제한 시간(${timeoutMs}ms)을 초과했습니다.`,
              { format, fileBytes: data.byteLength, estimatedMemoryBytes: data.byteLength * 2 },
            ));
          }, timeoutMs);
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  const factory = options?.workerFactory ?? defaultWorkerFactory;
  return new Promise<WasmPreflightResult>((resolve) => {
    let worker: PreflightWorkerLike;
    try {
      worker = factory();
    } catch {
      resolve(rejectPreflight(
        'WORKER_FAILED',
        '문서 사전 안전 검사 워커를 시작하지 못했습니다.',
        { format, fileBytes: data.byteLength, estimatedMemoryBytes: data.byteLength * 2 },
      ));
      return;
    }

    let settled = false;
    const finish = (result: WasmPreflightResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        worker.terminate();
      } catch {
        /* ignore double-terminate */
      }
      resolve(result);
    };

    const timer = setTimeout(() => {
      finish(rejectPreflight(
        'TIMEOUT',
        `문서 사전 안전 검사가 제한 시간(${timeoutMs}ms)을 초과해 읽기 전용 안전 모드로 전환합니다.`,
        { format, fileBytes: data.byteLength, estimatedMemoryBytes: data.byteLength * 2 },
      ));
    }, timeoutMs);

    worker.onerror = () => {
      finish(rejectPreflight(
        'WORKER_FAILED',
        '문서 사전 안전 검사 워커 실행 중 오류가 발생했습니다.',
        { format, fileBytes: data.byteLength, estimatedMemoryBytes: data.byteLength * 2 },
      ));
    };
    worker.onmessageerror = worker.onerror;
    worker.onmessage = (event) => {
      const payload = event.data;
      if (payload && typeof payload === 'object') {
        const res: unknown = Reflect.get(payload, 'result');
        if (isPreflightResult(res)) {
          finish(res);
          return;
        }
      }
      finish(rejectPreflight(
        'WORKER_FAILED',
        '문서 사전 안전 검사 워커가 올바르지 않은 응답을 반환했습니다.',
        { format, fileBytes: data.byteLength, estimatedMemoryBytes: data.byteLength * 2 },
      ));
    };

    try {
      worker.postMessage({ data, options: workerOptions });
    } catch {
      finish(rejectPreflight(
        'WORKER_FAILED',
        '문서 사전 안전 검사 워커로 데이터를 전달하지 못했습니다.',
        { format, fileBytes: data.byteLength, estimatedMemoryBytes: data.byteLength * 2 },
      ));
    }
  });
}

/**
 * Runs preflight and throws `WasmPreflightError` (invoking `onFallback` and emitting a window
 * fallback event with a 64-entry ring buffer cap when in a browser) if rejected or timed out.
 */
export async function assertWasmPreflight(
  data: Uint8Array,
  fileName: string,
  options?: RunWasmPreflightOptions,
): Promise<WasmPreflightResult> {
  const result = await runWasmPreflight(data, fileName, options);
  if (result.ok) return result;
  const reason = result.reason ?? 'WORKER_FAILED';
  const message = result.message ?? `문서 사전 안전 검사에서 차단되었습니다 (${reason}).`;
  const event: WasmPreflightFallbackEvent = {
    at: new Date().toISOString(),
    fileName,
    reason,
    message,
    fallbackMode: 'readonly-lightweight',
    stats: result.stats,
  };
  options?.onFallback?.(event);
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
    const existing: unknown = Reflect.get(window, '__eoWasmPreflightEvents');
    const list = Array.isArray(existing) ? existing : [];
    if (!Array.isArray(existing)) Reflect.set(window, '__eoWasmPreflightEvents', list);
    if (list.length >= MAX_PREFLIGHT_EVENT_HISTORY) {
      list.splice(0, list.length - MAX_PREFLIGHT_EVENT_HISTORY + 1);
    }
    list.push(event);
    window.dispatchEvent(new CustomEvent('eo-wasm-preflight-fallback', { detail: event }));
  }
  throw new WasmPreflightError(fileName, result);
}
