// ConsorsOffice: 쪽 ▸ 다단 설정 나누기 (PD-453). The official command inserts an empty paragraph when the caret's paragraph
// already holds a break or a column definition (the section's first paragraph and any marked paragraph), then puts the new
// column definition at the start of that empty paragraph. The engine still refuses the occupied paragraph itself; the empty
// paragraph is made first and the engine call runs there.

import { isRecord, parseWasmJson } from '../core/wasm-boundary.ts';

export interface ColumnDefBreakEngine {
  insertColumnDefBreak(section: number, paragraph: number, charOffset: number): string;
  getParagraphLength(section: number, paragraph: number): number;
  splitParagraph(section: number, paragraph: number, charOffset: number): string;
}

export interface ColumnDefBreakResult {
  readonly ok: true;
  readonly para: number;
  readonly charOffset: number;
  readonly blank: boolean;
}

interface EngineResult {
  ok?: boolean;
  para?: number;
  paraIdx?: number;
  charOffset?: number;
}

const parse = (raw: string): EngineResult => {
  const value = parseWasmJson(raw, isRecord, 'columnDefBreak');
  return {
    ok: typeof value.ok === 'boolean' ? value.ok : undefined,
    para: typeof value.para === 'number' ? value.para : undefined,
    paraIdx: typeof value.paraIdx === 'number' ? value.paraIdx : undefined,
    charOffset: typeof value.charOffset === 'number' ? value.charOffset : undefined,
  };
};

/**
 * Puts the column definition break for the caret. When the paragraph already has a break or a definition the engine refuses
 * with `이미 나누기`; a blank paragraph is split after the paragraph and the break goes at its start. Any other refusal (a range
 * or a separate caret space) is thrown unchanged.
 */
export function insertColumnDefBreakAt(engine: ColumnDefBreakEngine, section: number, paragraph: number, charOffset: number): ColumnDefBreakResult {
  try {
    const result = parse(engine.insertColumnDefBreak(section, paragraph, charOffset));
    if (result.ok !== true) throw new Error('다단 설정 나누기를 넣지 못했습니다');
    return {
      ok: true,
      para: Number.isInteger(result.para) ? (result.para as number) : paragraph,
      charOffset: Number.isInteger(result.charOffset) ? (result.charOffset as number) : 0,
      blank: false,
    };
  } catch (err) {
    if (!/이미 나누기/.test(String(err))) throw err;
    const length = engine.getParagraphLength(section, paragraph);
    if (!Number.isInteger(length) || length < 0) throw err;
    const split = parse(engine.splitParagraph(section, paragraph, length));
    if (split.ok !== true) throw err;
    const blankPara = Number.isInteger(split.paraIdx) ? (split.paraIdx as number) : paragraph + 1;
    const result = parse(engine.insertColumnDefBreak(section, blankPara, 0));
    if (result.ok !== true) throw new Error('다단 설정 나누기를 넣지 못했습니다');
    return {
      ok: true,
      para: Number.isInteger(result.para) ? (result.para as number) : blankPara,
      charOffset: Number.isInteger(result.charOffset) ? (result.charOffset as number) : 0,
      blank: true,
    };
  }
}
