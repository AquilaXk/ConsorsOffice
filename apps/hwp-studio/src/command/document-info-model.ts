// ConsorsOffice: 파일 > 문서 정보 (PD-564, PD-1117). Five-tab document info model:
// 일반, 문서 요약(default), 문서 통계(9-row official table + selection stats), 글꼴 정보, 그림 정보.
// Every field read from the engine is bounded and fails closed on bad shapes.
import type { WasmBridge } from '@/core/wasm-bridge';
import { isRecord, parseWasmJson, readWasmFileName, tryWasmDoc } from '../core/wasm-boundary.ts';

export type DocumentInfoTabId = 'general' | 'summary' | 'statistics' | 'fonts' | 'images';

export const DOCUMENT_INFO_TABS: readonly (readonly [DocumentInfoTabId, string])[] = [
  ['general', '일반'],
  ['summary', '문서 요약'],
  ['statistics', '문서 통계'],
  ['fonts', '글꼴 정보'],
  ['images', '그림 정보'],
];

export const FONT_LANGUAGE_OPTIONS: readonly (readonly [string, string])[] = [
  ['representative', '대표'],
  ['hangul', '한글'],
  ['latin', '영문'],
  ['hanja', '한자'],
  ['japanese', '일어'],
  ['other', '외국어'],
  ['symbol', '기호'],
  ['user', '사용자'],
];

export interface DocumentStatistics {
  readonly charsWithSpaces: number;
  readonly charsWithoutSpaces: number;
  readonly hanjaCount: number;
  readonly wordCount: number;
  readonly lineCount: number;
  readonly paragraphCount: number;
  readonly pageCount: number;
  readonly objectCount: number;
  readonly createdDate: string;
  readonly modifiedDate: string;
}

export interface DocumentImageInfo {
  readonly name: string;
  readonly kind: string;
  readonly page: number;
  readonly path: string;
}

export interface FontSubstitutionEntry {
  readonly from: string;
  readonly to: string;
}

export interface DocumentSummaryFields {
  readonly title: string;
  readonly author: string;
  readonly subject: string;
  readonly keywords: string;
  readonly date?: string;
  readonly description?: string;
}

export interface DocumentFileAttributes {
  readonly readOnly: boolean;
  readonly hidden: boolean;
  readonly archive: boolean;
  readonly system: boolean;
}

export interface DocumentSummaryPayload extends DocumentSummaryFields {
  readonly date: string;
  readonly description: string;
  readonly lastSavedBy: string;
  readonly fileSize: number;
  readonly sourceFormat: string;
  readonly programVersion: string;
  readonly accessedDate: string;
  readonly stats: DocumentStatistics;
  readonly images: readonly DocumentImageInfo[];
}

export interface DocumentInfoEngine {
  getDocumentInfo?: () => string;
  infoJson?: () => string;
  pageCount?: () => number;
  isPasswordProtected?: () => boolean;
  filePath?: string;
  getDocumentSummary?: () => Promise<DocumentSummaryPayload>;
  setDocumentSummary?: (summary: DocumentSummaryFields) => Promise<void>;
}

export interface DocumentInfoSummary {
  readonly fileName: string;
  readonly filePath: string;
  readonly title: string;
  readonly author: string;
  readonly subject: string;
  readonly keywords: string;
  readonly date: string;
  readonly description: string;
  readonly lastSavedBy: string;
  readonly fileSize: number;
  readonly sourceFormat: string;
  readonly version: string;
  readonly programVersion: string;
  readonly accessedDate: string;
  readonly attributes: DocumentFileAttributes;
  readonly sectionCount: number;
  readonly pageCount: number;
  readonly encrypted: boolean;
  readonly hwp3Variant: boolean;
  readonly fontsUsed: readonly string[];
  readonly fontSubstitutions: number;
  readonly fontSubstitutionEntries: readonly FontSubstitutionEntry[];
  readonly stats: DocumentStatistics;
  readonly images: readonly DocumentImageInfo[];
}

export const DOCUMENT_INFO_MAX_NAME = 200;
export const DOCUMENT_INFO_MAX_PATH = 4096;
export const DOCUMENT_INFO_MAX_VERSION = 32;
export const DOCUMENT_INFO_MAX_FONTS = 64;
export const DOCUMENT_INFO_MAX_FONT_NAME = 64;
export const DOCUMENT_INFO_MAX_FIELD = 2000;
export const DOCUMENT_INFO_MAX_IMAGES = 512;

const ZERO_STATS: DocumentStatistics = {
  charsWithSpaces: 0,
  charsWithoutSpaces: 0,
  hanjaCount: 0,
  wordCount: 0,
  lineCount: 0,
  paragraphCount: 0,
  pageCount: 0,
  objectCount: 0,
  createdDate: '',
  modifiedDate: '',
};

const DEFAULT_ATTRIBUTES: DocumentFileAttributes = {
  readOnly: false,
  hidden: false,
  archive: false,
  system: false,
};

const engineOf = (wasm: WasmBridge): DocumentInfoEngine | null =>
  tryWasmDoc(wasm, ['getDocumentInfo']) ?? tryWasmDoc(wasm, ['infoJson']);

function textOf(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
}

function multilineTextOf(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max);
}

function baseNameOf(value: unknown): string {
  const raw = textOf(value, DOCUMENT_INFO_MAX_NAME);
  const base = raw.split(/[\\/]/).pop() ?? '';
  return base.trim().slice(0, DOCUMENT_INFO_MAX_NAME) || '문서';
}

/** Strips known HWP extensions for the top document title box on the 일반 tab. */
export function fileStemOf(fileName: string): string {
  const base = baseNameOf(fileName);
  const stripped = base.replace(/\.(?:hwp|hwpx|hwt|hwtx|xml)$/i, '');
  return stripped || base;
}

/** Formats byte size in the reference 일반 tab convention (e.g. "16.00 KB (16,384 Byte)"). */
export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  const n = Math.trunc(bytes);
  const formattedBytes = n.toLocaleString('ko-KR');
  if (n < 1024) return `${formattedBytes} Byte`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(2)} KB (${formattedBytes} Byte)`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB (${formattedBytes} Byte)`;
}

/** Extracts the date-only portion (YYYY년 M월 D일 요일) for 사용한 날짜 when a timestamp string is given. */
export function dateOnlyOf(timestamp: string): string {
  const trimmed = textOf(timestamp, 128);
  if (!trimmed) return '';
  const ko = /^(\d{4}년\s+\d{1,2}월\s+\d{1,2}일(?:\s+[가-힣]+요일)?)/.exec(trimmed);
  if (ko) return ko[1];
  const iso = /^(\d{4}-\d{2}-\d{2})/.exec(trimmed);
  return iso ? iso[1] : trimmed;
}

/** Standard neutral document type label for the 일반 tab 종류 field. */
export function documentKindLabel(summary: Pick<DocumentInfoSummary, 'hwp3Variant' | 'sourceFormat' | 'fileName'>): string {
  if (summary.hwp3Variant || summary.sourceFormat === 'hwp3') return 'HWP 3.0 문서';
  if (summary.sourceFormat === 'hwpx' || /\.hwpx$/i.test(summary.fileName)) return 'HWPX 문서';
  if (summary.sourceFormat === 'hml' || /\.xml$/i.test(summary.fileName)) return 'XML 문서';
  return 'HWP 5.0 문서';
}

export function folderOf(filePath: string): string {
  const clean = textOf(filePath, DOCUMENT_INFO_MAX_PATH);
  if (!clean) return '';
  const idx = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'));
  return idx > 0 ? clean.slice(0, idx) : '';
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

function substitutionsOf(value: unknown): FontSubstitutionEntry[] {
  if (!Array.isArray(value)) return [];
  const out: FontSubstitutionEntry[] = [];
  for (const item of value) {
    if (typeof item === 'string') {
      const name = textOf(item, DOCUMENT_INFO_MAX_FONT_NAME);
      if (name) out.push({ from: name, to: name });
    } else if (isRecord(item)) {
      const from = textOf(item.from ?? item.original ?? item.source, DOCUMENT_INFO_MAX_FONT_NAME);
      const to = textOf(item.to ?? item.replacement ?? item.fallback, DOCUMENT_INFO_MAX_FONT_NAME);
      if (from || to) out.push({ from: from || to, to: to || from });
    }
    if (out.length >= DOCUMENT_INFO_MAX_FONTS) break;
  }
  return out;
}

function statsOf(value: unknown, fallbackPageCount: number, fallbackDate: string): DocumentStatistics {
  if (!isRecord(value)) {
    return { ...ZERO_STATS, pageCount: fallbackPageCount, createdDate: fallbackDate };
  }
  return {
    charsWithSpaces: countOf(value.charsWithSpaces),
    charsWithoutSpaces: countOf(value.charsWithoutSpaces),
    hanjaCount: countOf(value.hanjaCount),
    wordCount: countOf(value.wordCount),
    lineCount: countOf(value.lineCount),
    paragraphCount: countOf(value.paragraphCount),
    pageCount: countOf(value.pageCount) || fallbackPageCount,
    objectCount: countOf(value.objectCount),
    createdDate: textOf(value.createdDate, 128) || fallbackDate,
    modifiedDate: textOf(value.modifiedDate, 128),
  };
}

function imagesOf(value: unknown): DocumentImageInfo[] {
  if (!Array.isArray(value)) return [];
  const out: DocumentImageInfo[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    out.push({
      name: textOf(item.name, DOCUMENT_INFO_MAX_NAME) || `그림 ${out.length + 1}`,
      kind: textOf(item.kind, 32) || '삽입',
      page: Math.max(1, countOf(item.page)),
      path: textOf(item.path, DOCUMENT_INFO_MAX_PATH),
    });
    if (out.length >= DOCUMENT_INFO_MAX_IMAGES) break;
  }
  return out;
}

/** Formats a Date in the Korean document-summary convention (YYYY년 M월 D일 요일 오전/오후 H:MM:SS). */
export function formatKoreanDate(now: Date = new Date()): string {
  const days = ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'];
  const year = now.getFullYear();
  const month = now.getMonth() + 1;
  const day = now.getDate();
  const weekday = days[now.getDay()];
  const hours24 = now.getHours();
  const meridiem = hours24 < 12 ? '오전' : '오후';
  const hours12 = hours24 % 12 || 12;
  const min = String(now.getMinutes()).padStart(2, '0');
  const sec = String(now.getSeconds()).padStart(2, '0');
  return `${year}년 ${month}월 ${day}일 ${weekday} ${meridiem} ${hours12}:${min}:${sec}`;
}

/** Formats 200-character manuscript page count (원고지 200자 기준). */
export function formatManuscriptPages(charsWithSpaces: number): string {
  if (!Number.isFinite(charsWithSpaces) || charsWithSpaces <= 0) return '0';
  const pages = charsWithSpaces / 200;
  const fixed = pages.toFixed(1);
  return fixed.endsWith('.0') ? fixed.slice(0, -2) : fixed;
}

function isCjkIdeograph(cp: number): boolean {
  return (cp >= 0x4e00 && cp <= 0x9fff)
    || (cp >= 0x3400 && cp <= 0x4dbf)
    || (cp >= 0xf900 && cp <= 0xfaff)
    || (cp >= 0x20000 && cp <= 0x2a6df)
    || (cp >= 0x2a700 && cp <= 0x2b73f)
    || (cp >= 0x2b740 && cp <= 0x2b81f)
    || (cp >= 0x2b820 && cp <= 0x2ceaf);
}

/** Computes live selection statistics for the 현재 선택 영역 column of 문서 통계. */
export function computeSelectionStatistics(slices: readonly { readonly text: string }[]): DocumentStatistics {
  if (!slices || slices.length === 0) return { ...ZERO_STATS };
  let charsWithSpaces = 0;
  let charsWithoutSpaces = 0;
  let hanjaCount = 0;
  let wordCount = 0;
  for (const slice of slices) {
    let inWord = false;
    for (const ch of slice.text) {
      const cp = ch.codePointAt(0)!;
      if (cp < 0x20 && ch !== '\t' && ch !== '\n') continue;
      charsWithSpaces += 1;
      const ws = /\s/u.test(ch);
      if (ws) {
        inWord = false;
      } else {
        charsWithoutSpaces += 1;
        if (isCjkIdeograph(cp)) hanjaCount += 1;
        if (!inWord) {
          wordCount += 1;
          inWord = true;
        }
      }
    }
  }
  const paraCount = slices.length;
  return {
    charsWithSpaces,
    charsWithoutSpaces,
    hanjaCount,
    wordCount,
    lineCount: paraCount,
    paragraphCount: paraCount,
    pageCount: charsWithSpaces > 0 ? 1 : 0,
    objectCount: 0,
    createdDate: '',
    modifiedDate: '',
  };
}

/** The summary of the loaded document; throws when the engine's JSON is not an object. */
export function parseDocumentInfo(raw: string, fileName: string, filePath = ''): DocumentInfoSummary {
  let info: Record<string, unknown>;
  try {
    info = parseWasmJson(raw, isRecord, 'getDocumentInfo');
  } catch {
    throw new Error('문서 정보를 읽을 수 없습니다.');
  }
  const formatText = textOf(info.format, 16).toLowerCase();
  const pageCount = countOf(info.pageCount ?? info.page_count);
  const date = textOf(info.date ?? info.created, 128);
  const subs = substitutionsOf(info.fontSubstitutions);
  const stats = statsOf(info.stats, pageCount, date);
  const cleanName = baseNameOf(fileName);
  return {
    fileName: cleanName,
    filePath: textOf(filePath, DOCUMENT_INFO_MAX_PATH),
    title: textOf(info.title, DOCUMENT_INFO_MAX_FIELD),
    author: textOf(info.author, DOCUMENT_INFO_MAX_FIELD),
    subject: textOf(info.subject, DOCUMENT_INFO_MAX_FIELD),
    keywords: multilineTextOf(info.keywords, DOCUMENT_INFO_MAX_FIELD),
    date,
    description: multilineTextOf(info.description, DOCUMENT_INFO_MAX_FIELD),
    lastSavedBy: textOf(info.lastSavedBy ?? info.author, DOCUMENT_INFO_MAX_FIELD),
    fileSize: countOf(info.fileSize),
    sourceFormat: formatText || (/\.hwpx$/i.test(cleanName) ? 'hwpx' : 'hwp'),
    version: textOf(info.version, DOCUMENT_INFO_MAX_VERSION),
    programVersion: textOf(info.programVersion, DOCUMENT_INFO_MAX_VERSION),
    accessedDate: dateOnlyOf(textOf(info.accessedDate, 128) || stats.modifiedDate || stats.createdDate || date),
    attributes: { ...DEFAULT_ATTRIBUTES, hidden: cleanName.startsWith('.') },
    sectionCount: countOf(info.sectionCount ?? info.section_count),
    pageCount,
    encrypted: info.encrypted === true,
    hwp3Variant: info.hwp3Variant === true || formatText === 'hwp3',
    fontsUsed: fontsOf(info.fontsUsed ?? info.font_names),
    fontSubstitutions: subs.length,
    fontSubstitutionEntries: subs,
    stats,
    images: imagesOf(info.images),
  };
}

/** Reads the engine's document summary fields, bounded and trimmed. */
export function parseDocumentSummary(raw: unknown): DocumentSummaryPayload {
  if (!isRecord(raw)) throw new Error('문서 정보를 읽을 수 없습니다.');
  const date = textOf(raw.date, 128);
  const stats = statsOf(raw.stats, 0, date);
  const modified = textOf(raw.modified, 128) || stats.modifiedDate;
  const created = textOf(raw.created, 128) || stats.createdDate || date;
  return {
    title: textOf(raw.title, DOCUMENT_INFO_MAX_FIELD),
    author: textOf(raw.author, DOCUMENT_INFO_MAX_FIELD),
    subject: textOf(raw.subject, DOCUMENT_INFO_MAX_FIELD),
    keywords: multilineTextOf(raw.keywords, DOCUMENT_INFO_MAX_FIELD),
    date,
    description: multilineTextOf(raw.description, DOCUMENT_INFO_MAX_FIELD),
    lastSavedBy: textOf(raw.lastSavedBy ?? raw.author, DOCUMENT_INFO_MAX_FIELD),
    fileSize: countOf(raw.fileSize),
    sourceFormat: textOf(raw.sourceFormat, 16).toLowerCase(),
    programVersion: textOf(raw.programVersion, DOCUMENT_INFO_MAX_VERSION),
    accessedDate: dateOnlyOf(textOf(raw.accessedDate, 128) || modified || created),
    stats: { ...stats, createdDate: created, modifiedDate: modified },
    images: imagesOf(raw.images),
  };
}

/** Validates the summary fields the dialog is about to save, returning the trimmed values or a reason. */
export function validateDocumentSummary(input: DocumentSummaryFields): DocumentSummaryFields | string {
  const checkSingle = (raw: string | undefined, label: string, optional: boolean): { ok: true; value: string | undefined } | { ok: false; error: string } => {
    if (optional && raw === undefined) return { ok: true, value: undefined };
    if (typeof raw !== 'string') return { ok: false, error: `${label} 값을 읽을 수 없습니다.` };
    const trimmed = raw.trim();
    if ([...trimmed].length > DOCUMENT_INFO_MAX_FIELD) return { ok: false, error: `${label}은(는) ${DOCUMENT_INFO_MAX_FIELD}자까지 입력할 수 있습니다.` };
    if (/[\u0000-\u001f\u007f]/.test(trimmed)) return { ok: false, error: `${label}에 제어 문자를 넣을 수 없습니다.` };
    return { ok: true, value: trimmed };
  };
  const checkMulti = (raw: string | undefined, label: string, optional: boolean): { ok: true; value: string | undefined } | { ok: false; error: string } => {
    if (optional && raw === undefined) return { ok: true, value: undefined };
    if (typeof raw !== 'string') return { ok: false, error: `${label} 값을 읽을 수 없습니다.` };
    const trimmed = raw.trim();
    if ([...trimmed].length > DOCUMENT_INFO_MAX_FIELD) return { ok: false, error: `${label}은(는) ${DOCUMENT_INFO_MAX_FIELD}자까지 입력할 수 있습니다.` };
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(trimmed)) return { ok: false, error: `${label}에 제어 문자를 넣을 수 없습니다.` };
    return { ok: true, value: trimmed };
  };
  const title = checkSingle(input.title, '제목', false);
  if (!title.ok) return title.error;
  const author = checkSingle(input.author, '지은이', false);
  if (!author.ok) return author.error;
  const subject = checkSingle(input.subject, '주제', false);
  if (!subject.ok) return subject.error;
  const date = checkSingle(input.date, '날짜', true);
  if (!date.ok) return date.error;
  const keywords = checkMulti(input.keywords, '키워드', false);
  if (!keywords.ok) return keywords.error;
  const description = checkMulti(input.description, '설명', true);
  if (!description.ok) return description.error;
  const out: {
    title: string;
    author: string;
    subject: string;
    keywords: string;
    date?: string;
    description?: string;
  } = {
    title: title.value ?? '',
    author: author.value ?? '',
    subject: subject.value ?? '',
    keywords: keywords.value ?? '',
  };
  if (date.value !== undefined) out.date = date.value;
  if (description.value !== undefined) out.description = description.value;
  return out;
}

function readWasmFilePath(wasm: WasmBridge): string {
  const value: unknown = Reflect.get(wasm, 'filePath');
  return typeof value === 'string' ? value : '';
}

function readBridgeSummaryFn(wasm: WasmBridge): (() => Promise<unknown>) | null {
  const fn: unknown = Reflect.get(wasm, 'getDocumentSummary');
  return typeof fn === 'function' ? () => Promise.resolve(Reflect.apply(fn, wasm, [])) : null;
}

/** Reads the engine's document info for the loaded document. */
export function readDocumentInfo(wasm: WasmBridge): DocumentInfoSummary {
  const engine = engineOf(wasm);
  if (!engine) throw new Error('문서 정보를 읽을 수 없습니다.');
  const filePath = readWasmFilePath(wasm);
  if (typeof engine.getDocumentInfo === 'function') {
    return parseDocumentInfo(engine.getDocumentInfo(), readWasmFileName(wasm), filePath);
  }
  if (typeof engine.infoJson !== 'function') {
    throw new Error('문서 정보를 읽을 수 없습니다.');
  }
  const base = parseDocumentInfo(engine.infoJson(), readWasmFileName(wasm), filePath);
  const pageCount = base.pageCount || (typeof engine.pageCount === 'function' ? countOf(engine.pageCount()) : 0);
  const encrypted = base.encrypted || (typeof engine.isPasswordProtected === 'function' && engine.isPasswordProtected() === true);
  return { ...base, pageCount, encrypted, stats: { ...base.stats, pageCount } };
}

/** Reads the bounded summary fields, preferring the summary operation when the engine has it. */
export async function readDocumentSummary(wasm: WasmBridge): Promise<DocumentSummaryPayload> {
  const bridgeFn = readBridgeSummaryFn(wasm);
  if (bridgeFn) {
    try {
      return parseDocumentSummary(await bridgeFn());
    } catch {
      // Fall back to the info summary below.
    }
  }
  const engine = engineOf(wasm);
  if (engine && typeof engine.getDocumentSummary === 'function') {
    try {
      return parseDocumentSummary(await engine.getDocumentSummary());
    } catch {
      // Fall back to the info summary below.
    }
  }
  const base = readDocumentInfo(wasm);
  return {
    title: base.title,
    author: base.author,
    subject: base.subject,
    keywords: base.keywords,
    date: base.date,
    description: base.description,
    lastSavedBy: base.lastSavedBy,
    fileSize: base.fileSize,
    sourceFormat: base.sourceFormat,
    programVersion: base.programVersion,
    accessedDate: base.accessedDate,
    stats: base.stats,
    images: base.images,
  };
}

/** Rows for the 일반 tab of 문서 정보 matching reference captures (종류·위치·크기 / 문서 버전·프로그램 버전 / 만든·수정한·사용한 날짜). */
export function documentGeneralRows(summary: DocumentInfoSummary): ReadonlyArray<readonly [string, string]> {
  return [
    ['종류', documentKindLabel(summary)],
    ['위치', folderOf(summary.filePath)],
    ['크기', formatFileSize(summary.fileSize)],
    ['문서 버전', summary.version],
    ['프로그램 버전', summary.programVersion],
    ['만든 날짜', summary.stats.createdDate || summary.date],
    ['수정한 날짜', summary.stats.modifiedDate],
    ['사용한 날짜', summary.accessedDate],
  ];
}

/** 9-row official table for the 문서 통계 tab (통계 이름, 문서 전체, 현재 선택 영역). */
export function documentStatisticsRows(
  doc: DocumentStatistics,
  sel: DocumentStatistics,
): ReadonlyArray<readonly [string, string, string]> {
  const fmt = (n: number) => n.toLocaleString('ko-KR');
  return [
    ['글자(공백 포함)', `${fmt(doc.charsWithSpaces)}자`, `${fmt(sel.charsWithSpaces)}자`],
    ['글자(공백 제외)', `${fmt(doc.charsWithoutSpaces)}자`, `${fmt(sel.charsWithoutSpaces)}자`],
    ['글자에 포함된 한자 수', `${fmt(doc.hanjaCount)}자`, `${fmt(sel.hanjaCount)}자`],
    ['낱말', `${fmt(doc.wordCount)}개`, `${fmt(sel.wordCount)}개`],
    ['줄', `${fmt(doc.lineCount)}줄`, `${fmt(sel.lineCount)}줄`],
    ['문단', `${fmt(doc.paragraphCount)}개`, `${fmt(sel.paragraphCount)}개`],
    ['쪽', `${fmt(doc.pageCount)}쪽`, `${fmt(sel.pageCount)}쪽`],
    ['원고지(200자 기준)', `${formatManuscriptPages(doc.charsWithSpaces)}장`, `${formatManuscriptPages(sel.charsWithSpaces)}장`],
    ['표,그림,글상자', `${fmt(doc.objectCount)}개`, `${fmt(sel.objectCount)}개`],
  ];
}

/** Legacy summary rows helper kept for backwards-compatible unit assertions. */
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
