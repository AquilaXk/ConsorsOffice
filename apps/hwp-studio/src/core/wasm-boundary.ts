// ConsorsOffice: SSOT boundary for WASM document access and JSON parsing across apps/hwp-studio.
// Eliminates ad-hoc `as unknown as` bridge casts and unchecked `JSON.parse(...) as` assertions,
// enforcing bounded payload sizes and fail-closed structural validation.

export type WasmBoundaryErrorCode =
  | 'NO_DOC'
  | 'MISSING_METHOD'
  | 'SIZE_LIMIT'
  | 'INVALID_JSON'
  | 'INVALID_SHAPE';

/** Maximum JSON payload size accepted across the WASM boundary (4 MiB). */
export const DEFAULT_MAX_WASM_JSON_BYTES = 4 * 1024 * 1024;

export class WasmBoundaryError extends Error {
  readonly code: WasmBoundaryErrorCode;
  readonly context: string;

  constructor(code: WasmBoundaryErrorCode, context: string, detail?: string) {
    super(detail ? `[${code}] ${context}: ${detail}` : `[${code}] ${context}`);
    this.name = 'WasmBoundaryError';
    this.code = code;
    this.context = context;
  }
}

/**
 * Typed surface of the vendored rhwp `HwpDocument` handle accessed directly by ConsorsOffice
 * overlay modules and commands.
 */
export interface TypedWasmDoc {
  free(): void;
  getDocumentInfo(): string;
  getDocumentSummary?(): string;
  setDocumentSummary?(summaryJson: string): string;
  splitSection(section: number, paragraph: number, charOffset: number): string;
  insertColumnDefBreak(section: number, paragraph: number, charOffset: number): string;
  getParagraphLength(section: number, paragraph: number): number;
  getParagraphCount(section: number): number;
  splitParagraph(section: number, paragraph: number, charOffset: number): string;
  mergeParagraph(section: number, paragraph: number): string;
  getParaPropertiesAt(section: number, paragraph: number): string;
  applyParaFormat(section: number, paragraph: number, propsJson: string): string;
  insertCharOverlap(section: number, paragraph: number, charOffset: number, json: string): string;
  insertCharOverlapByPath(
    section: number,
    parentParagraph: number,
    pathJson: string,
    charOffset: number,
    json: string,
  ): string;
  insertDateField(section: number, paragraph: number, charOffset: number, command: string, text: string): string;
  insertDateFieldInCell(
    section: number,
    parentParagraph: number,
    control: number,
    cell: number,
    cellParagraph: number,
    charOffset: number,
    isTextbox: boolean,
    command: string,
    text: string,
  ): string;
  insertFileNameField(
    section: number,
    paragraph: number,
    charOffset: number,
    editable: boolean,
    text: string,
  ): string;
  insertFileNameFieldInCell(
    section: number,
    parentParagraph: number,
    control: number,
    cell: number,
    cellParagraph: number,
    charOffset: number,
    isTextbox: boolean,
    editable: boolean,
    text: string,
  ): string;
  getFieldList(): string;
  setCodeFieldTexts(pairsJson: string): string;
  createNumbering(json: string): number;
  setSectionDef(section: number, json: string): string;
  getSectionCount(): number;
  convertParagraphChars(requestsJson: string): string;
  convertToEditable(): string | void;
  permuteParagraphs(section: number, start: number, order: Uint32Array): string;
  permuteCellParagraphs(
    section: number,
    parentPara: number,
    control: number,
    cells: Uint32Array,
    order: Uint32Array,
  ): string;
  getPageNumberPosition(section: number): string;
  setPageNumberPosition(section: number, position: number, format: number, dash: boolean): string;
  getColumnDefAt(sectionIdx: number, paraIdx: number): string;
  setColumnDefAt(
    sectionIdx: number,
    paraIdx: number,
    columnCount: number,
    columnType: number,
    sameWidth: number,
    spacingHu: number,
  ): string;
  getOutlineNavigation(): string;
}

export interface OkResponse {
  ok: boolean;
  [key: string]: unknown;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

export function isOkResponse(value: unknown): value is OkResponse {
  return isRecord(value) && typeof value.ok === 'boolean';
}

/**
 * Counts UTF-8 byte length of a JS string without allocating a `TextEncoder` buffer.
 * Matches `TextEncoder.encode(text).byteLength` including surrogate pairs and lone surrogates.
 */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/**
 * Resolves the underlying WASM document from a `WasmBridge` (or test double) and verifies
 * that every required method exists at runtime. Throws `WasmBoundaryError` fail-closed.
 */
export function requireWasmDoc<K extends keyof TypedWasmDoc>(
  wasm: object | null | undefined,
  methods: readonly K[],
  context: string,
): Pick<TypedWasmDoc, K> {
  if (!wasm || typeof wasm !== 'object') {
    throw new WasmBoundaryError('NO_DOC', context, 'WASM bridge is unavailable');
  }
  const rawDoc: unknown = Reflect.get(wasm, 'doc');
  if (!rawDoc || typeof rawDoc !== 'object') {
    throw new WasmBoundaryError('NO_DOC', context, 'No active WASM document');
  }
  for (const method of methods) {
    if (typeof Reflect.get(rawDoc, method) !== 'function') {
      throw new WasmBoundaryError('MISSING_METHOD', context, `Missing WASM method "${String(method)}"`);
    }
  }
  return rawDoc as Pick<TypedWasmDoc, K>;
}

/**
 * Non-throwing variant of `requireWasmDoc` for optional or graceful-fallback paths.
 */
export function tryWasmDoc<K extends keyof TypedWasmDoc>(
  wasm: object | null | undefined,
  methods: readonly K[],
): Pick<TypedWasmDoc, K> | null {
  if (!wasm || typeof wasm !== 'object') return null;
  const rawDoc: unknown = Reflect.get(wasm, 'doc');
  if (!rawDoc || typeof rawDoc !== 'object') return null;
  for (const method of methods) {
    if (typeof Reflect.get(rawDoc, method) !== 'function') return null;
  }
  return rawDoc as Pick<TypedWasmDoc, K>;
}

/**
 * Detaches and returns the active WASM document handle from a `WasmBridge` for trap recovery,
 * setting `wasm.doc = null` before releasing resources.
 */
export function detachWasmDoc(wasm: object | null | undefined): { free?: () => void } | null {
  if (!wasm || typeof wasm !== 'object') return null;
  const rawDoc: unknown = Reflect.get(wasm, 'doc');
  Reflect.set(wasm, 'doc', null);
  if (!rawDoc || typeof rawDoc !== 'object') return null;
  const freeFn: unknown = Reflect.get(rawDoc, 'free');
  return typeof freeFn === 'function'
    ? { free: () => { (freeFn as () => void).call(rawDoc); } }
    : {};
}

/** Safely reads `fileName` from a `WasmBridge` (or test double), returning `''` when absent/non-string. */
export function readWasmFileName(wasm: object | null | undefined): string {
  if (!wasm || typeof wasm !== 'object') return '';
  const value: unknown = Reflect.get(wasm, 'fileName');
  return typeof value === 'string' ? value : '';
}

/**
 * Parses a JSON string with a strict UTF-8 byte cap and runtime type guard.
 * Fails closed with `WasmBoundaryError` on oversized, malformed, or shape-mismatched payloads.
 */
export function parseWasmJson<T>(
  raw: string,
  guard: (value: unknown) => value is T,
  context: string,
  maxBytes = DEFAULT_MAX_WASM_JSON_BYTES,
): T {
  if (typeof raw !== 'string') {
    throw new WasmBoundaryError('INVALID_JSON', context, 'Expected JSON string');
  }
  if (raw.length > maxBytes || (raw.length * 3 > maxBytes && utf8ByteLength(raw) > maxBytes)) {
    throw new WasmBoundaryError('SIZE_LIMIT', context, `JSON payload exceeds ${maxBytes} bytes`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'Malformed JSON';
    throw new WasmBoundaryError('INVALID_JSON', context, detail);
  }
  if (!guard(parsed)) {
    throw new WasmBoundaryError('INVALID_SHAPE', context, 'Parsed JSON failed shape validation');
  }
  return parsed;
}

/**
 * Parses a standard `{ ok: boolean, ... }` WASM engine JSON response fail-closed.
 */
export function parseOkResponse(
  raw: string,
  context: string,
  maxBytes = DEFAULT_MAX_WASM_JSON_BYTES,
): OkResponse {
  return parseWasmJson(raw, isOkResponse, context, maxBytes);
}
