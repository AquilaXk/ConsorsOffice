// ConsorsOffice: 도구 > 정렬 (PD-447, PD-1114). The model of the official 정렬 dialog (help pages 도구-정렬, 정렬 형식): up to three
// 정렬 기준 (위치: 문단 or 필드 n, 형식: 글자(가나다), 숫자, 날짜 or 코드), 필드 구분 (빈칸, 탭, 쉼표, 기호) and 정렬 설정
// (뒤에서 앞으로 비교, 종성/중성/초성 순으로 비교). The 숫자 and 날짜 formats follow the official 정렬 형식 page: numbers compare
// by value and dates recognize the eight patterns yy-MM-dd, yy-M-d, yyyy-M-d, yyyy-MM-dd, M/d/yy, M/d/yyyy, MM/dd/yy,
// MM/dd/yyyy with two-digit years in the official 1930-2029 window. The sorted unit is a paragraph of the block; a block of cells of one table column sorts the paragraph groups of its cells
// (the help page: the 위치 cannot be set there). Only the order is computed here; the engine moves the paragraphs
// (`permuteParagraphs`, `permuteCellParagraphs`, the local rhwp patch of PD-447).
//
// The official dialog has no ascending/descending choice on its help page, so there is none here (the 뒤에서 앞으로 비교 option and
// the 되돌리기 are the official ways to get another order).

import { parseOkResponse } from '../core/wasm-boundary.ts';

export type SortFormat = 'hangul' | 'number' | 'date' | 'code';
export type SortDelimiter = 'space' | 'tab' | 'comma' | 'symbol';

export interface SortKey {
  /** 0 = 문단 (the whole paragraph), n = 필드 n (1 based). */
  readonly position: number;
  readonly format: SortFormat;
}

export interface SortOptions {
  readonly keys: readonly SortKey[];
  readonly delimiter: SortDelimiter;
  /** The characters of the 기호 delimiter. */
  readonly symbols: string;
  readonly backToFront: boolean;
  readonly finalFirst: boolean;
}

export const SORT_MAX_KEYS = 3;
export const SORT_MAX_FIELDS = 10;
/** The engine moves at most this many paragraphs or cells at once. */
export const SORT_MAX_ITEMS = 20000;
/** The part of a paragraph the key reads, in characters. */
export const SORT_MAX_KEY_CHARS = 512;
export const SORT_MAX_SYMBOLS = 16;

export const DEFAULT_SORT_OPTIONS: SortOptions = {
  keys: [{ position: 0, format: 'hangul' }],
  delimiter: 'space',
  symbols: '',
  backToFront: false,
  finalFirst: false,
};

const HANGUL_BASE = 0xac00;
const HANGUL_END = 0xd7a3;
const JUNGSEONG_COUNT = 21;
const JONGSEONG_COUNT = 28;

/** The pieces the 종성/중성/초성 order compares: the final, then the vowel, then the initial of a syllable. */
function syllableParts(code: number): readonly number[] {
  const index = code - HANGUL_BASE;
  const jong = index % JONGSEONG_COUNT;
  const jung = Math.floor(index / JONGSEONG_COUNT) % JUNGSEONG_COUNT;
  const cho = Math.floor(index / (JONGSEONG_COUNT * JUNGSEONG_COUNT));
  return [jong, jung, cho];
}

/** Splits the text of a paragraph in fields; a missing field is empty. */
export function splitFields(text: string, options: Pick<SortOptions, 'delimiter' | 'symbols'>): string[] {
  switch (options.delimiter) {
    case 'tab': return text.split('\t');
    case 'comma': return text.split(',');
    case 'symbol': {
      const symbols = new Set([...options.symbols].slice(0, SORT_MAX_SYMBOLS));
      if (symbols.size === 0) return [text];
      const fields: string[] = [''];
      for (const char of text) {
        if (symbols.has(char)) fields.push('');
        else fields[fields.length - 1] += char;
      }
      return fields;
    }
    default: return text.trim().split(/\s+/u);
  }
}

/** The text a key compares, before the format turns it into a comparable list. */
export function keyText(text: string, key: SortKey, options: Pick<SortOptions, 'delimiter' | 'symbols'>): string {
  const bounded = text.slice(0, SORT_MAX_KEY_CHARS);
  if (key.position <= 0) return bounded;
  return splitFields(bounded, options)[key.position - 1] ?? '';
}

const SORT_DATE_PATTERNS: readonly RegExp[] = [
  /^(\d{2})-(\d{1,2})-(\d{1,2})$/u,
  /^(\d{4})-(\d{1,2})-(\d{1,2})$/u,
  /^(\d{1,2})\/(\d{1,2})\/(\d{2})$/u,
  /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/u,
];

function daysInMonth(year: number, month: number): number {
  if (month === 2) return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

function sortDateKey(text: string): number | null {
  const trimmed = text.trim();
  for (const pattern of SORT_DATE_PATTERNS) {
    const match = pattern.exec(trimmed);
    if (!match) continue;
    const dashed = trimmed.includes('-');
    const yearRaw = dashed ? match[1] : match[3];
    const month = Number(dashed ? match[2] : match[1]);
    const day = Number(dashed ? match[3] : match[2]);
    let year = Number(yearRaw);
    if (yearRaw.length === 2) year = year >= 30 ? 1900 + year : 2000 + year;
    if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
    return year * 10000 + month * 100 + day;
  }
  return null;
}

function sortNumber(text: string): number | null {
  const match = /[-+]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?/u.exec(text);
  if (!match) return null;
  const value = Number(match[0].replace(/,/gu, ''));
  return Number.isFinite(value) ? value : null;
}

/** One comparable list of numbers for a key text: the code points, the blanks dropped for 글자, the order of a syllable's parts if asked, or the numeric/date value of the official formats. */
export function comparable(text: string, format: SortFormat, options: Pick<SortOptions, 'backToFront' | 'finalFirst'>): number[] {
  if (format === 'number') return [sortNumber(text) ?? 0];
  if (format === 'date') return [sortDateKey(text) ?? 0];
  const chars = [...(format === 'hangul' ? text.replace(/\s+/gu, '') : text)];
  if (options.backToFront) chars.reverse();
  const numbers: number[] = [];
  for (const char of chars) {
    const code = char.codePointAt(0) ?? 0;
    if (options.finalFirst && code >= HANGUL_BASE && code <= HANGUL_END) numbers.push(...syllableParts(code));
    else numbers.push(code);
  }
  return numbers;
}

/** Hangul syllables are in 가나다 order by code, and the letters of the other scripts keep their own code order. */
export function compareLists(a: readonly number[], b: readonly number[]): number {
  const common = Math.min(a.length, b.length);
  for (let i = 0; i < common; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

/** Throws for options the dialog cannot produce; the engine and this model both refuse them. */
export function checkSortOptions(options: SortOptions): void {
  const { keys } = options;
  if (keys.length < 1 || keys.length > SORT_MAX_KEYS) throw new Error('정렬 기준은 1개에서 3개까지입니다');
  for (const key of keys) {
    if (!Number.isInteger(key.position) || key.position < 0 || key.position > SORT_MAX_FIELDS) throw new Error('정렬 위치가 올바르지 않습니다');
    if (key.format !== 'hangul' && key.format !== 'number' && key.format !== 'date' && key.format !== 'code') throw new Error('정렬 형식이 올바르지 않습니다');
  }
  if (options.delimiter === 'symbol' && [...options.symbols].length > SORT_MAX_SYMBOLS) throw new Error('필드 구분 기호가 너무 많습니다');
}

/**
 * The new order of `texts`: `order[i]` is the old place of the item that goes to place `i` (the engine's permutation).
 * Stable: items that compare equal keep their order. Throws for more than `SORT_MAX_ITEMS` items.
 */
export function sortOrder(texts: readonly string[], options: SortOptions): number[] {
  checkSortOptions(options);
  if (texts.length > SORT_MAX_ITEMS) throw new Error(`정렬은 한 번에 ${SORT_MAX_ITEMS}개까지입니다`);
  const keyLists = texts.map((text) => options.keys.map((key) => comparable(keyText(text, key, options), key.format, options)));
  const order = texts.map((_, index) => index);
  order.sort((left, right) => {
    for (let k = 0; k < options.keys.length; k++) {
      const result = compareLists(keyLists[left][k], keyLists[right][k]);
      if (result !== 0) return result;
    }
    return left - right;
  });
  return order;
}

/** True when `order` leaves every item where it was. */
export const isIdentityOrder = (order: readonly number[]): boolean => order.every((from, index) => from === index);

/** The engine calls that move a body or cell block; the editor's WasmBridge exposes the raw document here. */
export interface SortEngine {
  permuteParagraphs(section: number, start: number, order: Uint32Array): string;
  permuteCellParagraphs(section: number, parentPara: number, control: number, cells: Uint32Array, order: Uint32Array): string;
  splitParagraph(section: number, paragraph: number, charOffset: number): string;
  mergeParagraph(section: number, paragraph: number): string;
  getParaPropertiesAt(section: number, paragraph: number): string;
  applyParaFormat(section: number, paragraph: number, propsJson: string): string;
}

export function requireEngineOk(raw: string, label: string): void {
  let ok = false;
  try {
    ok = parseOkResponse(raw, label).ok === true;
  } catch {
    ok = false;
  }
  if (!ok) {
    console.error(`[sort-model] operation failed:`, label);
    throw new Error('정렬을 적용하지 못했습니다.');
  }
}

/** The first paragraph of a section always carries its SectionDef and ColumnDef controls at offset 0. */
export function startsAtStructuralParagraph(start: number, controlPositions: readonly number[]): boolean {
  return start === 0 && controlPositions.length === 2 && controlPositions[0] === 0 && controlPositions[1] === 0;
}

/**
 * Moves body paragraphs in `order`. When the block starts at the section's structural first paragraph, the engine
 * refuses to move it, so the text is split into a temporary paragraph, sorted there, and merged back with the incoming
 * paragraph format while the definitions stay in the first slot.
 */
export function permuteBodyParagraphs(
  engine: SortEngine,
  section: number,
  start: number,
  controlPositions: readonly number[],
  order: Uint32Array,
): void {
  if (!startsAtStructuralParagraph(start, controlPositions)) {
    requireEngineOk(engine.permuteParagraphs(section, start, order), 'sortBlock');
    return;
  }
  requireEngineOk(engine.splitParagraph(section, 0, 0), 'sortBlock split');
  requireEngineOk(engine.permuteParagraphs(section, 1, order), 'sortBlock');
  requireEngineOk(
    engine.applyParaFormat(section, 0, engine.getParaPropertiesAt(section, 1)),
    'sortBlock paragraph format',
  );
  requireEngineOk(engine.mergeParagraph(section, 1), 'sortBlock merge');
}
