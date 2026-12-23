// ConsorsOffice: 파일 > 문서 정보 (PD-564). The engine's `getDocumentInfo()` is the source: the
// reference editor has no dialog for it, and the engine returns a JSON string with the version,
// page and section counts, fonts and protection flags. The title/author summary of the official
// dialog is not exposed by the engine (PD-403), so this model takes only the fields it has and
// fails closed on anything else.
import type { WasmBridge } from '@/core/wasm-bridge';

export interface DocumentInfoEngine {
  getDocumentInfo(): string;
}

export interface DocumentInfoSummary {
  readonly fileName: string;
  readonly version: string;
  readonly sectionCount: number;
  readonly pageCount: number;
  readonly encrypted: boolean;
  readonly hwp3Variant: boolean;
  readonly fontsUsed: readonly string[];
  readonly fontSubstitutions: number;
}

export const DOCUMENT_INFO_MAX_NAME = 200;
export const DOCUMENT_INFO_MAX_VERSION = 32;
export const DOCUMENT_INFO_MAX_FONTS = 64;
export const DOCUMENT_INFO_MAX_FONT_NAME = 64;

const engineOf = (wasm: WasmBridge): DocumentInfoEngine | null =>
  (wasm as unknown as { doc: DocumentInfoEngine | null }).doc;

function textOf(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
}

function baseNameOf(value: unknown): string {
  const raw = textOf(value, DOCUMENT_INFO_MAX_NAME);
  const base = raw.split(/[\\/]/).pop() ?? '';
  return base.trim().slice(0, DOCUMENT_INFO_MAX_NAME) || '문서';
}

function countOf(value: unknown): number {
  const number = typeof value === 'number' ? value : Number.NaN;
  if (!Number.isFinite(number) || number < 0) return 0;
  return Math.min(Math.trunc(number), 1_000_000_000);
}

function fontsOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    const name = textOf(item, DOCUMENT_INFO_MAX_FONT_NAME);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
    if (out.length >= DOCUMENT_INFO_MAX_FONTS) break;
  }
  return out;
}

/** The summary of the loaded document; throws when the engine's JSON is not an object. */
export function parseDocumentInfo(raw: string, fileName: string): DocumentInfoSummary {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('문서 정보를 읽을 수 없습니다.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('문서 정보를 읽을 수 없습니다.');
  }
  const info = parsed as Record<string, unknown>;
  return {
    fileName: baseNameOf(fileName),
    version: textOf(info.version, DOCUMENT_INFO_MAX_VERSION),
    sectionCount: countOf(info.sectionCount),
    pageCount: countOf(info.pageCount),
    encrypted: info.encrypted === true,
    hwp3Variant: info.hwp3Variant === true,
    fontsUsed: fontsOf(info.fontsUsed),
    fontSubstitutions: Array.isArray(info.fontSubstitutions) ? info.fontSubstitutions.length : 0,
  };
}

/** Reads the engine's document info for the loaded document. */
export function readDocumentInfo(wasm: WasmBridge): DocumentInfoSummary {
  const engine = engineOf(wasm);
  if (!engine || typeof engine.getDocumentInfo !== 'function') throw new Error('문서 정보를 읽을 수 없습니다.');
  return parseDocumentInfo(engine.getDocumentInfo(), (wasm as unknown as { fileName?: unknown }).fileName);
}

/** The label/value rows of the dialog; the order is the order the dialog shows them. */
export function documentInfoRows(summary: DocumentInfoSummary): ReadonlyArray<readonly [string, string]> {
  const format = summary.hwp3Variant ? 'HWP 3.0' : 'HWP 5.0';
  return [
    ['파일 이름', summary.fileName],
    ['문서 버전', summary.version || '알 수 없음'],
    ['문서 형식', format],
    ['쪽 수', `${summary.pageCount}쪽`],
    ['구역 수', `${summary.sectionCount}개`],
    ['암호', summary.encrypted ? '설정됨' : '없음'],
    ['사용한 글꼴', summary.fontsUsed.length ? summary.fontsUsed.join(', ') : '없음'],
    ['글꼴 대체', summary.fontSubstitutions ? `${summary.fontSubstitutions}개` : '없음'],
  ];
}
