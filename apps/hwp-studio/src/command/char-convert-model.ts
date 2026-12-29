// ConsorsOffice: 편집 > 글자 바꾸기 (PD-452, PD-1117). Pure text conversions and Hanja/Hangul
// candidate lookup models for the six official character-conversion dialogs:
//  - 대문자/소문자 바꾸기: 6 official modes (English letters A-Z only).
//  - 전각/반각 바꾸기: 모두 반각으로 / 모두 전각으로 for 숫자, 영문자, 기호, 가타카나, 한글 자모.
//  - 일어 바꾸기: 히라가나를 가타카나로 / 가타카나를 히라가나로 (full-width kana only).
//  - 한자로 바꾸기: all Unihan kHangul candidates per Hangul syllable + 5 official 입력 형식.
//  - 한글로 바꾸기: 한자를 한글로 / 구결을 한글로 + 한글 / 漢字(한글) 표시 방식.
//  - 간체/번체 바꾸기: 간체를 번체로 / 번체를 간체로 (official help wording).
// The tables are generated in hanja-data.ts (Unicode license, see THIRD_PARTY_NOTICES.md).
import {
  HANJA_TO_HANGUL_DATA,
  HANGUL_TO_HANJA_DATA,
  SIMPLIFIED_TO_TRADITIONAL_DATA,
  TRADITIONAL_TO_SIMPLIFIED_DATA,
} from './hanja-data.ts';

export type CaseMode = 'upper' | 'lower' | 'swap' | 'word-first' | 'sentence-first' | 'sentence-first-only';

export const CASE_MODES: readonly (readonly [CaseMode, string])[] = [
  ['upper', '모두 대문자로'],
  ['lower', '모두 소문자로'],
  ['swap', '대소문자 서로 바꿈'],
  ['word-first', '단어 첫 글자만 대문자로'],
  ['sentence-first', '문장 첫 글자를 대문자로'],
  ['sentence-first-only', '문장 첫 글자만 대문자로'],
];

/** The most paragraphs and characters a block may hold; a larger block is refused. */
export const CONVERT_MAX_PARAGRAPHS = 5000;
export const CONVERT_MAX_CHARS = 2_000_000;

const isUpper = (c: string): boolean => c >= 'A' && c <= 'Z';
const isLower = (c: string): boolean => c >= 'a' && c <= 'z';
const isLetter = (c: string): boolean => isUpper(c) || isLower(c);
const upper = (c: string): string => (isLower(c) ? String.fromCharCode(c.charCodeAt(0) - 32) : c);
const lower = (c: string): string => (isUpper(c) ? String.fromCharCode(c.charCodeAt(0) + 32) : c);

/** Characters after which the first letter of a sentence may still come: blanks and opening quotes and brackets. */
const OPENERS = new Set(['"', "'", '(', '[', '{', '“', '‘', '「', '『']);

export function convertCase(text: string, mode: CaseMode): string {
  const chars = [...text];
  switch (mode) {
    case 'upper': return chars.map(upper).join('');
    case 'lower': return chars.map(lower).join('');
    case 'swap': return chars.map((c) => (isUpper(c) ? lower(c) : upper(c))).join('');
    case 'word-first': {
      let inWord = false;
      return chars.map((c) => {
        if (!isLetter(c)) { inWord = false; return c; }
        const out = inWord ? lower(c) : upper(c);
        inWord = true;
        return out;
      }).join('');
    }
    default: {
      const only = mode === 'sentence-first-only';
      let atStart = true;
      let ended = false;
      return chars.map((c) => {
        if (/\s/u.test(c)) {
          if (ended) atStart = true;
          ended = false;
          return c;
        }
        ended = c === '.' || c === '!' || c === '?';
        if (atStart && isLetter(c)) { atStart = false; return upper(c); }
        if (atStart && OPENERS.has(c)) return c;
        atStart = false;
        return only ? lower(c) : c;
      }).join('');
    }
  }
}

export type WidthDirection = 'half' | 'full';
export interface WidthTargets {
  readonly digits: boolean;
  readonly letters: boolean;
  readonly symbols: boolean;
  readonly katakana: boolean;
  readonly jamo: boolean;
}

/** Exact labels matching the reference 전각/반각 바꾸기 dialog. */
export const WIDTH_TARGETS: readonly (readonly [keyof WidthTargets, string])[] = [
  ['digits', '숫자'],
  ['letters', '영문자'],
  ['symbols', '기호'],
  ['katakana', '가타카나'],
  ['jamo', '한글 자모'],
];

const FULLWIDTH_OFFSET = 0xfee0;
const SYMBOL_PAIRS: readonly (readonly [string, string])[] = [
  ['¢', '￠'], ['£', '￡'], ['¬', '￢'], ['¯', '￣'], ['¦', '￤'], ['¥', '￥'], ['₩', '￦'], [' ', '　'],
];

/** half-width -> full-width for the characters a target stands for; built once. */
const HALF_TO_FULL: ReadonlyMap<keyof WidthTargets, ReadonlyMap<string, string>> = (() => {
  const maps = new Map<keyof WidthTargets, Map<string, string>>();
  const add = (key: keyof WidthTargets, half: string, full: string) => {
    if (!maps.has(key)) maps.set(key, new Map());
    maps.get(key)!.set(half, full);
  };
  for (let code = 0x21; code <= 0x7e; code += 1) {
    const half = String.fromCharCode(code);
    const full = String.fromCharCode(code + FULLWIDTH_OFFSET);
    const key = half >= '0' && half <= '9' ? 'digits' : isLetter(half) ? 'letters' : 'symbols';
    add(key, half, full);
  }
  for (const [half, full] of SYMBOL_PAIRS) add('symbols', half, full);
  for (let code = 0xff61; code <= 0xff9f; code += 1) {
    const half = String.fromCharCode(code);
    const full = code === 0xff9e ? '゛' : code === 0xff9f ? '゜' : half.normalize('NFKC');
    if (full !== half && [...full].length === 1) add('katakana', half, full);
  }
  let jamo = 0x3131;
  for (const [from, to] of [[0xffa1, 0xffbe], [0xffc2, 0xffc7], [0xffca, 0xffcf], [0xffd2, 0xffd7], [0xffda, 0xffdc]] as const) {
    for (let code = from; code <= to; code += 1, jamo += 1) add('jamo', String.fromCharCode(code), String.fromCharCode(jamo));
  }
  return maps;
})();

const FULL_TO_HALF: ReadonlyMap<keyof WidthTargets, ReadonlyMap<string, string>> = new Map(
  [...HALF_TO_FULL].map(([key, map]) => [key, new Map([...map].map(([half, full]) => [full, half]))]),
);

/** 전각/반각 바꾸기 for the targets that are on. */
export function convertWidth(text: string, direction: WidthDirection, targets: WidthTargets): string {
  const tables = direction === 'full' ? HALF_TO_FULL : FULL_TO_HALF;
  const active = (Object.keys(targets) as (keyof WidthTargets)[]).filter((key) => targets[key]).map((key) => tables.get(key)!);
  if (active.length === 0) return text;
  return [...text].map((c) => {
    for (const table of active) {
      const out = table.get(c);
      if (out !== undefined) return out;
    }
    return c;
  }).join('');
}

export type KanaDirection = 'to-katakana' | 'to-hiragana';

export const KANA_DIRECTIONS: readonly (readonly [KanaDirection, string])[] = [
  ['to-katakana', '히라가나를 가타카나로'],
  ['to-hiragana', '가타카나를 히라가나로'],
];

const KANA_SHIFT = 0x60;

/** 일어 바꾸기: full-width hiragana <-> katakana (U+3041..3096, U+309D..309E <-> U+30A1..30F6, U+30FD..30FE). */
export function convertKana(text: string, direction: KanaDirection): string {
  return [...text].map((c) => {
    const code = c.codePointAt(0)!;
    if (direction === 'to-katakana') {
      return (code >= 0x3041 && code <= 0x3096) || code === 0x309d || code === 0x309e ? String.fromCodePoint(code + KANA_SHIFT) : c;
    }
    return (code >= 0x30a1 && code <= 0x30f6) || code === 0x30fd || code === 0x30fe ? String.fromCodePoint(code - KANA_SHIFT) : c;
  }).join('');
}

/** One paragraph's part of the block: where it starts and its text. */
export interface BlockSlice {
  readonly paragraph: number;
  readonly start: number;
  readonly text: string;
}

/** The slices whose text a conversion changed, with the new text; the block is refused above the bounds. */
export function convertSlices(slices: readonly BlockSlice[], convert: (text: string) => string): { slice: BlockSlice; text: string }[] {
  if (slices.length > CONVERT_MAX_PARAGRAPHS) throw new Error(`한 번에 ${CONVERT_MAX_PARAGRAPHS}문단까지 바꿀 수 있습니다`);
  let total = 0;
  const changed: { slice: BlockSlice; text: string }[] = [];
  for (const slice of slices) {
    total += slice.text.length;
    if (total > CONVERT_MAX_CHARS) throw new Error(`한 번에 ${CONVERT_MAX_CHARS}자까지 바꿀 수 있습니다`);
    const text = convert(slice.text);
    if (text !== slice.text) {
      if ([...text].length !== [...slice.text].length) throw new Error('글자 수가 달라지는 바꾸기는 할 수 없습니다');
      changed.push({ slice, text });
    }
  }
  return changed;
}

/** Bounded slice conversion allowing length-changing output formats (e.g. 漢字(한글), 한글(漢字)). */
export function convertSlicesFlexible(slices: readonly BlockSlice[], convert: (text: string) => string): { slice: BlockSlice; text: string }[] {
  if (slices.length > CONVERT_MAX_PARAGRAPHS) throw new Error(`한 번에 ${CONVERT_MAX_PARAGRAPHS}문단까지 바꿀 수 있습니다`);
  let total = 0;
  const changed: { slice: BlockSlice; text: string }[] = [];
  for (const slice of slices) {
    total += slice.text.length;
    if (total > CONVERT_MAX_CHARS) throw new Error(`한 번에 ${CONVERT_MAX_CHARS}자까지 바꿀 수 있습니다`);
    const text = convert(slice.text);
    if (text !== slice.text) {
      changed.push({ slice, text });
    }
  }
  return changed;
}

export type HanjaDirection = 'to-hanja' | 'to-hangul';
export type ScriptDirection = 'to-traditional' | 'to-simplified';

export type HanjaInputFormat = 'hanja' | 'hanja-paren-hangul' | 'hangul-paren-hanja' | 'hanja-hangul' | 'hangul-hanja';
export const HANJA_INPUT_FORMATS: readonly (readonly [HanjaInputFormat, string])[] = [
  ['hanja', '漢字'],
  ['hanja-paren-hangul', '漢字(한글)'],
  ['hangul-paren-hanja', '한글(漢字)'],
  ['hanja-hangul', '漢字한글'],
  ['hangul-hanja', '한글漢字'],
];

export const HANJA_CATEGORY_ITEMS: readonly (readonly [string, string])[] = [
  ['all', '모든 한자'],
  ['ks', 'KS 한자'],
  ['name', '인명용'],
  ['middle', '중등교육용'],
  ['high', '고등교육용'],
];

export type HangulConvertMethod = 'hanja' | 'gugyeol';
export type HangulDisplayFormat = 'hangul' | 'hanja-paren-hangul';

export const HANGUL_CONVERT_METHODS: readonly (readonly [HangulConvertMethod, string])[] = [
  ['hanja', '한자를 한글로'],
  ['gugyeol', '구결을 한글로'],
];

export const HANGUL_DISPLAY_FORMATS: readonly (readonly [HangulDisplayFormat, string])[] = [
  ['hangul', '한글'],
  ['hanja-paren-hangul', '漢字(한글)'],
];

let hanjaToHangul: ReadonlyMap<string, string> | null = null;
let hangulToHanja: ReadonlyMap<string, string> | null = null;
let hangulToHanjaList: ReadonlyMap<string, readonly string[]> | null = null;
let simplifiedToTraditional: ReadonlyMap<string, string> | null = null;
let traditionalToSimplified: ReadonlyMap<string, string> | null = null;

function fixedPairs(data: string, valueLength: number): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  const chars = [...data];
  const step = 1 + valueLength;
  for (let i = 0; i + step <= chars.length; i += step) {
    map.set(chars[i], chars.slice(i + 1, i + 1 + valueLength).join(''));
  }
  return map;
}

function hanjaToHangulMap(): ReadonlyMap<string, string> {
  hanjaToHangul ??= fixedPairs(HANJA_TO_HANGUL_DATA, 1);
  return hanjaToHangul;
}

function hangulToHanjaMap(): ReadonlyMap<string, string> {
  hangulToHanja ??= fixedPairs(HANGUL_TO_HANJA_DATA, 1);
  return hangulToHanja;
}

/** Lazily inverts HANJA_TO_HANGUL_DATA so each Hangul syllable gets all Unihan candidates, representative first. */
function hangulToHanjaListMap(): ReadonlyMap<string, readonly string[]> {
  if (hangulToHanjaList) return hangulToHanjaList;
  const rep = hangulToHanjaMap();
  const buckets = new Map<string, string[]>();
  for (const [hangul, hanja] of rep) {
    buckets.set(hangul, [hanja]);
  }
  const chars = [...HANJA_TO_HANGUL_DATA];
  for (let i = 0; i + 2 <= chars.length; i += 2) {
    const hanja = chars[i];
    const hangul = chars[i + 1];
    let list = buckets.get(hangul);
    if (!list) {
      list = [hanja];
      buckets.set(hangul, list);
    } else if (!list.includes(hanja)) {
      list.push(hanja);
    }
  }
  hangulToHanjaList = buckets;
  return buckets;
}

function simplifiedToTraditionalMap(): ReadonlyMap<string, string> {
  simplifiedToTraditional ??= fixedPairs(SIMPLIFIED_TO_TRADITIONAL_DATA, 1);
  return simplifiedToTraditional;
}

function traditionalToSimplifiedMap(): ReadonlyMap<string, string> {
  traditionalToSimplified ??= fixedPairs(TRADITIONAL_TO_SIMPLIFIED_DATA, 1);
  return traditionalToSimplified;
}

export function convertHanja(text: string, direction: HanjaDirection): string {
  const map = direction === 'to-hangul' ? hanjaToHangulMap() : hangulToHanjaMap();
  return [...text].map((c) => map.get(c) ?? c).join('');
}

/** Returns all Unihan Hanja candidates for a single Hangul syllable (representative first). */
export function hanjaCandidatesForSyllable(syllable: string): readonly string[] {
  const chars = [...syllable];
  if (chars.length !== 1) return [];
  return hangulToHanjaListMap().get(chars[0]) ?? [];
}

/** Returns candidate replacements for the selected text in 한자로 바꾸기. */
export function hanjaCandidatesForText(text: string): readonly string[] {
  const chars = [...text];
  if (chars.length === 1) {
    return hanjaCandidatesForSyllable(chars[0]);
  }
  const converted = convertHanja(text, 'to-hanja');
  return converted !== text ? [converted] : [];
}

/** Looks up the Hangul reading of a single Hanja character. */
export function hanjaReadingOf(hanja: string): string {
  const chars = [...hanja];
  if (chars.length === 1) return hanjaToHangulMap().get(chars[0]) ?? '';
  return convertHanja(hanja, 'to-hangul');
}

/** Formats the selected Hangul + chosen Hanja according to the official 입력 형식 option. */
export function formatHanjaOutput(original: string, chosen: string, format: HanjaInputFormat): string {
  if (chosen === original) return original;
  switch (format) {
    case 'hanja': return chosen;
    case 'hanja-paren-hangul': return `${chosen}(${original})`;
    case 'hangul-paren-hanja': return `${original}(${chosen})`;
    case 'hanja-hangul': return `${chosen}${original}`;
    case 'hangul-hanja': return `${original}${chosen}`;
  }
}

/** Converts Hanja runs in `text` to Hangul according to the official 한글로 바꾸기 options. */
export function convertHanjaToHangul(
  text: string,
  method: HangulConvertMethod,
  display: HangulDisplayFormat,
): string {
  return convertHangulOptions(text, {
    convertHanja: method === 'hanja',
    convertGugyeol: method === 'gugyeol',
    display,
  });
}

export interface HangulConvertOptions {
  readonly convertHanja: boolean;
  readonly convertGugyeol: boolean;
  readonly display: HangulDisplayFormat;
}

/** Converts text according to the reference 한글로 바꾸기 checkboxes (한자를 한글로, 구결을 한글로) and 표시 방식. */
export function convertHangulOptions(text: string, options: HangulConvertOptions): string {
  if (!options.convertHanja) return text;
  const map = hanjaToHangulMap();
  if (options.display === 'hangul') {
    return [...text].map((c) => map.get(c) ?? c).join('');
  }
  // 漢字(한글): wrap each contiguous run of convertible Hanja with its Hangul reading in parentheses.
  const chars = [...text];
  const out: string[] = [];
  let i = 0;
  while (i < chars.length) {
    if (!map.has(chars[i])) {
      out.push(chars[i]);
      i += 1;
      continue;
    }
    let hanjaRun = '';
    let hangulRun = '';
    while (i < chars.length && map.has(chars[i])) {
      hanjaRun += chars[i];
      hangulRun += map.get(chars[i])!;
      i += 1;
    }
    out.push(`${hanjaRun}(${hangulRun})`);
  }
  return out.join('');
}

export function convertScript(text: string, direction: ScriptDirection): string {
  const map = direction === 'to-simplified' ? traditionalToSimplifiedMap() : simplifiedToTraditionalMap();
  return [...text].map((c) => map.get(c) ?? c).join('');
}

export const HANJA_DIRECTIONS: readonly (readonly [HanjaDirection, string])[] = [
  ['to-hanja', '한글로 입력된 글자를 한자로 바꾸기'],
  ['to-hangul', '한자로 입력된 글자를 한글로 바꾸기'],
];

/** Official help page order and wording for 간체/번체 바꾸기. */
export const SCRIPT_DIRECTIONS: readonly (readonly [ScriptDirection, string])[] = [
  ['to-traditional', '간체를 번체로'],
  ['to-simplified', '번체를 간체로'],
];
