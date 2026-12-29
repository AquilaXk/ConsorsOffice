// ConsorsOffice: 서식 > 개요 번호 모양 (PD-447). The model of the official 개요 번호 모양 dialog (help page 서식-개요 번호 모양): the list of
// shapes (up to seven levels), 시작 번호 방식 (앞 구역의 개요 번호에 이어 / 새 번호로 시작 with the 1수준 시작 번호) and 적용 범위
// (새 구역으로 / 문서 전체 / 현재 구역). The engine calls are the reference editor's own WASM API (rhwp 0.9, MIT): `createNumbering`
// writes the shape as a numbering definition of the document and `setSectionDef({ outlineNumberingId })` points a section at it
// (the SectionDef field of the HWP and HWPX formats); 새 구역으로 first splits the body at the caret with `splitSection`.
// As on the official page, 설정 only changes the shape: the numbers appear on the paragraphs that 서식 > 개요 적용/해제 made outline paragraphs.
// PD-1114: the 사용자 정의 dialog (개요 번호 사용자 정의 모양) builds a 10-level shape with per-level 번호 서식 and 번호 모양
// and sends it through `createNumbering` (the engine's setOutlineNumberingStyle). The engine has no API for the per-level
// 글자 모양, 번호 위치/너비/정렬 or 본문과의 배치 values, so the custom dialog leaves them out and the parity row records it.

import { parseOkResponse } from '../core/wasm-boundary.ts';

/** The number shape codes of the numbering definition (HWP table 43), the ones the shapes below use. */
const FORMAT = { digit: 0, circled: 1, romanUpper: 2, alphaLower: 5, hangul: 8, hanja: 7, alphaUpper: 4 } as const;

export const OUTLINE_MAX_LEVELS = 10;

/** The 17 number shapes of the official 사용자 정의 dialog (HWP NumberFormat codes 0..16). */
export const OUTLINE_NUMBER_FORMATS: readonly { readonly code: number; readonly key: string; readonly label: string }[] = [
  { code: 0, key: 'digit', label: '1, 2, 3' },
  { code: 1, key: 'circled_digit', label: '①, ②, ③' },
  { code: 2, key: 'upper_roman', label: 'I, II, III' },
  { code: 3, key: 'lower_roman', label: 'i, ii, iii' },
  { code: 4, key: 'upper_alpha', label: 'A, B, C' },
  { code: 5, key: 'lower_alpha', label: 'a, b, c' },
  { code: 6, key: 'circled_upper_alpha', label: 'Ⓐ, Ⓑ, Ⓒ' },
  { code: 7, key: 'circled_lower_alpha', label: 'ⓐ, ⓑ, ⓒ' },
  { code: 8, key: 'hangul_syllable', label: '가, 나, 다' },
  { code: 9, key: 'circled_hangul_syllable', label: '㉮, ㉯, ㉰' },
  { code: 10, key: 'hangul_jamo', label: 'ㄱ, ㄴ, ㄷ' },
  { code: 11, key: 'circled_hangul_jamo', label: '㉠, ㉡, ㉢' },
  { code: 12, key: 'hangul_digit', label: '일, 이, 삼' },
  { code: 13, key: 'hanja_digit', label: '一, 二, 三' },
  { code: 14, key: 'circled_hanja_digit', label: '원 一, 二, 三' },
  { code: 15, key: 'hanja_gap_eul', label: '갑, 을, 병' },
  { code: 16, key: 'hanja_gap_eul_hanja', label: '甲, 乙, 丙' },
];

export interface OutlineShape {
  readonly id: string;
  readonly label: string;
  /** The level formats (`^1`..`^7` stand for the numbers of the levels), one per level. */
  readonly levelFormats: readonly string[];
  readonly numberFormats: readonly number[];
}

const same = (format: number): number[] => Array(7).fill(format);

export const OUTLINE_SHAPES: readonly OutlineShape[] = [
  {
    id: 'digit-hangul',
    label: '1. 가. 1) 가) (1) (가) ①',
    levelFormats: ['^1.', '^2.', '^3)', '^4)', '(^5)', '(^6)', '^7'],
    numberFormats: [FORMAT.digit, FORMAT.hangul, FORMAT.digit, FORMAT.hangul, FORMAT.digit, FORMAT.hangul, FORMAT.circled],
  },
  {
    id: 'decimal-path',
    label: '1. 1.1 1.1.1 1.1.1.1',
    levelFormats: ['^1.', '^1.^2', '^1.^2.^3', '^1.^2.^3.^4', '^1.^2.^3.^4.^5', '^1.^2.^3.^4.^5.^6', '^1.^2.^3.^4.^5.^6.^7'],
    numberFormats: same(FORMAT.digit),
  },
  {
    id: 'roman-alpha',
    label: 'I. A. 1. a. (1) (a) ①',
    levelFormats: ['^1.', '^2.', '^3.', '^4.', '(^5)', '(^6)', '^7'],
    numberFormats: [FORMAT.romanUpper, FORMAT.alphaUpper, FORMAT.digit, FORMAT.alphaLower, FORMAT.digit, FORMAT.alphaLower, FORMAT.circled],
  },
  {
    id: 'chapter-section',
    label: '제1장 제1절 1. 가. 1) 가)',
    levelFormats: ['제^1장', '제^2절', '^3.', '^4.', '^5)', '^6)', '(^7)'],
    numberFormats: [FORMAT.digit, FORMAT.digit, FORMAT.digit, FORMAT.hangul, FORMAT.digit, FORMAT.hangul, FORMAT.digit],
  },
  {
    id: 'hanja',
    label: '一, 二, 三, …',
    levelFormats: ['^1.', '^2.', '^3.', '^4.', '^5.', '^6.', '^7.'],
    numberFormats: same(FORMAT.hanja),
  },
  {
    id: 'circled',
    label: '①, ②, ③, …',
    levelFormats: ['^1', '^2', '^3', '^4', '^5', '^6', '^7'],
    numberFormats: same(FORMAT.circled),
  },
];

/** A user-defined shape saved in the user settings (up to 10 levels). */
export interface OutlineCustomShape {
  readonly id: string;
  readonly name: string;
  readonly levelFormats: readonly string[];
  readonly numberFormats: readonly number[];
}

export type OutlineScope = 'new-section' | 'whole-document' | 'current-section';

export interface OutlineChoice {
  readonly shape: string;
  readonly scope: OutlineScope;
  /** True for 새 번호로 시작 (the start number below); false for 앞 구역의 개요 번호에 이어. */
  readonly restart: boolean;
  readonly startNumber: number;
}

export const OUTLINE_START_MAX = 999;

/** The engine calls the apply uses (the vendored rhwp WebAssembly document). */
export interface OutlineEngine {
  createNumbering(json: string): number;
  setSectionDef(section: number, json: string): string;
  splitSection(section: number, paragraph: number, charOffset: number): string;
  getSectionCount(): number;
}

export interface OutlineCaret {
  readonly sectionIndex: number;
  readonly paragraphIndex: number;
  readonly charOffset: number;
}

export const findOutlineShape = (id: string, customShapes: readonly OutlineCustomShape[] = []): OutlineShape | undefined => {
  const preset = OUTLINE_SHAPES.find((shape) => shape.id === id);
  if (preset) return preset;
  const custom = customShapes.find((shape) => shape.id === id);
  if (!custom) return undefined;
  return { id: custom.id, label: custom.name, levelFormats: custom.levelFormats, numberFormats: custom.numberFormats };
};

/** The format the engine takes: the official 10th-level code `^:` is `^10` in the engine template. */
export function engineLevelFormat(format: string): string {
  return format.replace(/\^:/gu, '^10');
}

/** The label of a level (1수준 .. 10수준). */
export const outlineLevelLabel = (level: number): string => `${level}수준`;

/** The placeholder code of a level in 번호 서식 (10수준 is `^:`). */
export const outlineLevelCode = (level: number): string => (level === 10 ? '^:' : `^${level}`);

/** A fresh 10-level custom shape with the official default (digit, with its level number and a dot). */
export function defaultCustomShape(): OutlineCustomShape {
  return {
    id: '',
    name: '',
    levelFormats: Array.from({ length: OUTLINE_MAX_LEVELS }, (_, index) => `${outlineLevelCode(index + 1)}.`),
    numberFormats: Array(OUTLINE_MAX_LEVELS).fill(FORMAT.digit),
  };
}

/** Checks a custom shape before it is saved or sent to the engine. */
export function checkCustomShape(shape: OutlineCustomShape): void {
  if (shape.levelFormats.length < 1 || shape.levelFormats.length > OUTLINE_MAX_LEVELS) throw new Error('수준은 1개에서 10개까지입니다');
  if (shape.numberFormats.length !== shape.levelFormats.length) throw new Error('번호 모양의 수가 수준 수와 다릅니다');
  for (const format of shape.levelFormats) {
    if (format.length > 64 || /[\u0000-\u001f\u007f]/u.test(format)) throw new Error('번호 서식이 올바르지 않습니다');
  }
  for (const code of shape.numberFormats) {
    if (!Number.isInteger(code) || code < 0 || code > 18) throw new Error('번호 모양이 올바르지 않습니다');
  }
}

/** The JSON `createNumbering` takes, for a shape and the 1수준 시작 번호. */
export function numberingJson(shape: OutlineShape, startNumber: number): string {
  return JSON.stringify({
    levelFormats: shape.levelFormats.map(engineLevelFormat),
    numberFormats: shape.numberFormats,
    startNumber,
  });
}

/**
 * Makes the shape the outline shape of the sections the scope names. Returns the sections that got it.
 * Throws for an unknown shape, a start number out of 1..999 or an engine refusal; nothing is written before the checks.
 */
export function applyOutlineShape(engine: OutlineEngine, caret: OutlineCaret, choice: OutlineChoice, customShapes: readonly OutlineCustomShape[] = []): number[] {
  const shape = findOutlineShape(choice.shape, customShapes);
  if (!shape) throw new Error('개요 번호 모양을 고르세요');
  const custom = customShapes.find((entry) => entry.id === shape.id);
  if (custom) checkCustomShape(custom);
  const start = choice.restart ? choice.startNumber : 1;
  if (!Number.isInteger(start) || start < 1 || start > OUTLINE_START_MAX) throw new Error('1수준 시작 번호는 1에서 999까지입니다');
  const id = engine.createNumbering(numberingJson(shape, start));
  if (!(id > 0)) throw new Error('개요 번호 정의를 만들지 못했습니다');
  let sections: number[];
  if (choice.scope === 'new-section') {
    const split = parseOkResponse(
      engine.splitSection(caret.sectionIndex, caret.paragraphIndex, caret.charOffset),
      'splitSection',
    );
    if (split.ok !== true || typeof split.section !== 'number') throw new Error('새 구역을 만들지 못했습니다');
    sections = [split.section];
  } else if (choice.scope === 'whole-document') {
    sections = Array.from({ length: engine.getSectionCount() }, (_, index) => index);
  } else {
    sections = [caret.sectionIndex];
  }
  for (const section of sections) {
    const result = parseOkResponse(
      engine.setSectionDef(section, JSON.stringify({ outlineNumberingId: id })),
      'setSectionDef',
    );
    if (result.ok !== true) throw new Error('개요 번호 모양을 구역에 적용하지 못했습니다');
  }
  return sections;
}
