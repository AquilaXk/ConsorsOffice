// ConsorsOffice: 파일 > 문서 정보 (PD-564, PD-1117). The engine's `getDocumentInfo()` is the source
// for the counts, fonts and protection flags, and `getDocumentSummary`/`setDocumentSummary` read and
// write the title/author/subject/keywords of the document summary that HWP5 SummaryInformation and
// HWPX metadata carry. Every field read from the engine is bounded and fails closed on bad shapes.
import type { WasmBridge } from '@/core/wasm-bridge';
import { isRecord, parseWasmJson, readWasmFileName, tryWasmDoc } from '../core/wasm-boundary.ts';

export interface DocumentInfoEngine {
  getDocumentInfo?: () => string;
  infoJson?: () => string;
  pageCount?: () => number;
  isPasswordProtected?: () => boolean;
  getDocumentSummary?: () => Promise<DocumentSummaryFields>;
  setDocumentSummary?: (summary: DocumentSummaryFields) => Promise<void>;
}

export interface DocumentSummaryFields {
  readonly title: string;
  readonly author: string;
  readonly subject: string;
  readonly keywords: string;
}

export interface DocumentInfoSummary {
  readonly fileName: string;
  readonly title: string;
  readonly author: string;
  readonly subject: string;
  readonly keywords: string;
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
export const DOCUMENT_INFO_MAX_FIELD = 2000;

const engineOf = (wasm: WasmBridge): DocumentInfoEngine | null =>
  tryWasmDoc(wasm, ['getDocumentInfo']) ?? tryWasmDoc(wasm, ['infoJson']);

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
  let info: Record<string, unknown>;
  try {
    info = parseWasmJson(raw, isRecord, 'getDocumentInfo');
  } catch {
    throw new Error('문서 정보를 읽을 수 없습니다.');
  }
  const formatText = textOf(info.format, 16).toLowerCase();
  return {
    fileName: baseNameOf(fileName),
    title: textOf(info.title, DOCUMENT_INFO_MAX_FIELD),
    author: textOf(info.author, DOCUMENT_INFO_MAX_FIELD),
    subject: textOf(info.subject, DOCUMENT_INFO_MAX_FIELD),
    keywords: textOf(info.keywords, DOCUMENT_INFO_MAX_FIELD),
    version: textOf(info.version, DOCUMENT_INFO_MAX_VERSION),
    sectionCount: countOf(info.sectionCount ?? info.section_count),
    pageCount: countOf(info.pageCount ?? info.page_count),
    encrypted: info.encrypted === true,
    hwp3Variant: info.hwp3Variant === true || formatText === 'hwp3',
    fontsUsed: fontsOf(info.fontsUsed ?? info.font_names),
    fontSubstitutions: Array.isArray(info.fontSubstitutions) ? info.fontSubstitutions.length : 0,
  };
}

/** Reads the engine's document summary fields, bounded and trimmed. */
export function parseDocumentSummary(raw: unknown): DocumentSummaryFields {
  if (!isRecord(raw)) throw new Error('문서 정보를 읽을 수 없습니다.');
  return {
    title: textOf(raw.title, DOCUMENT_INFO_MAX_FIELD),
    author: textOf(raw.author, DOCUMENT_INFO_MAX_FIELD),
    subject: textOf(raw.subject, DOCUMENT_INFO_MAX_FIELD),
    keywords: textOf(raw.keywords, DOCUMENT_INFO_MAX_FIELD),
  };
}

/** Validates the summary fields the dialog is about to save, returning the trimmed values or a reason. */
export function validateDocumentSummary(input: DocumentSummaryFields): DocumentSummaryFields | string {
  const fields: Array<[keyof DocumentSummaryFields, string]> = [['title', '제목'], ['author', '작성자'], ['subject', '주제'], ['keywords', '키워드']];
  const out: Record<string, string> = {};
  for (const [key, label] of fields) {
    const raw = input[key];
    if (typeof raw !== 'string') return `${label} 값을 읽을 수 없습니다.`;
    const trimmed = raw.trim();
    if ([...trimmed].length > DOCUMENT_INFO_MAX_FIELD) return `${label}은(는) ${DOCUMENT_INFO_MAX_FIELD}자까지 입력할 수 있습니다.`;
    if (/[\u0000-\u001f\u007f]/.test(trimmed)) return `${label}에 제어 문자를 넣을 수 없습니다.`;
    out[key] = trimmed;
  }
  return out;
}

/** Reads the engine's document info for the loaded document. */
export function readDocumentInfo(wasm: WasmBridge): DocumentInfoSummary {
  const engine = engineOf(wasm);
  if (!engine) throw new Error('문서 정보를 읽을 수 없습니다.');
  if (typeof engine.getDocumentInfo === 'function') {
    return parseDocumentInfo(engine.getDocumentInfo(), readWasmFileName(wasm));
  }
  if (typeof engine.infoJson !== 'function') {
    throw new Error('문서 정보를 읽을 수 없습니다.');
  }
  const base = parseDocumentInfo(engine.infoJson(), readWasmFileName(wasm));
  const pageCount = base.pageCount || (typeof engine.pageCount === 'function' ? countOf(engine.pageCount()) : 0);
  const encrypted = base.encrypted || (typeof engine.isPasswordProtected === 'function' && engine.isPasswordProtected() === true);
  return { ...base, pageCount, encrypted };
}

/** Reads the bounded summary fields, preferring the summary operation when the engine has it. */
export async function readDocumentSummary(wasm: WasmBridge): Promise<DocumentSummaryFields> {
  const engine = engineOf(wasm);
  if (engine && typeof engine.getDocumentSummary === 'function') {
    try {
      return parseDocumentSummary(await engine.getDocumentSummary());
    } catch {
      // Fall back to the info summary below.
    }
  }
  const base = readDocumentInfo(wasm);
  return { title: base.title, author: base.author, subject: base.subject, keywords: base.keywords };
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
