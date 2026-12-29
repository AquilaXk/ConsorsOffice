// ConsorsOffice: 쪽 ▸ 다단 설정 나누기 (PD-453). The official command inserts an empty paragraph when the caret's paragraph
// already holds a break or a column definition (the section's first paragraph and any marked paragraph), then puts the new
// column definition at the start of that empty paragraph. The engine still refuses the occupied paragraph itself; the empty
// paragraph is made first and the engine call runs there.

import { isRecord, parseWasmJson } from '../core/wasm-boundary.ts';

export interface ColumnDefBreakEngine {
  insertColumnDefBreak(section: number, paragraph: number, charOffset: number): string;
  getParagraphLength(section: number, paragraph: number): number;
  splitParagraph(section: number, paragraph: number, charOffset: number): string;
  getParagraphCount?(section: number): number;
  paragraphCount?(section: number): number;
  getParaPropertiesJson?(section: number, paragraph: number): string;
  getParaPropertiesAt?(section: number, paragraph: number): string;
  getColumnDefAt?(section: number, paragraph: number): string;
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
  defPara?: number;
  columnBreak?: boolean;
  pageBreak?: boolean;
}

const parse = (raw: string, context = 'columnDefBreak'): EngineResult => {
  const value = parseWasmJson(raw, isRecord, context);
  return {
    ok: typeof value.ok === 'boolean' ? value.ok : undefined,
    para: typeof value.para === 'number' ? value.para : undefined,
    paraIdx: typeof value.paraIdx === 'number' ? value.paraIdx : undefined,
    charOffset: typeof value.charOffset === 'number' ? value.charOffset : undefined,
    defPara: typeof value.defPara === 'number' ? value.defPara : undefined,
    columnBreak: typeof value.columnBreak === 'boolean' ? value.columnBreak : undefined,
    pageBreak: typeof value.pageBreak === 'boolean' ? value.pageBreak : undefined,
  };
};

function paragraphCount(engine: ColumnDefBreakEngine, section: number): number | null {
  if (typeof engine.getParagraphCount === 'function') return engine.getParagraphCount(section);
  if (typeof engine.paragraphCount === 'function') return engine.paragraphCount(section);
  return null;
}

function paragraphOccupied(engine: ColumnDefBreakEngine, section: number, paragraph: number): boolean {
  if (paragraph === 0) return true;
  const raw = typeof engine.getParaPropertiesJson === 'function'
    ? engine.getParaPropertiesJson(section, paragraph)
    : typeof engine.getParaPropertiesAt === 'function'
      ? engine.getParaPropertiesAt(section, paragraph)
      : null;
  if (raw !== null) {
    const props = parse(raw, 'columnDefBreakProps');
    if (props.columnBreak === true || props.pageBreak === true) return true;
  }
  if (typeof engine.getColumnDefAt === 'function') {
    const definition = parse(engine.getColumnDefAt(section, paragraph), 'columnDefBreakState');
    if (definition.defPara === paragraph) return true;
  }
  return false;
}

function insertAtBlank(engine: ColumnDefBreakEngine, section: number, paragraph: number): ColumnDefBreakResult {
  const length = engine.getParagraphLength(section, paragraph);
  if (!Number.isInteger(length) || length < 0) throw new Error('다단 설정 나누기를 넣지 못했습니다');
  const split = parse(engine.splitParagraph(section, paragraph, length), 'splitParagraph');
  if (split.ok !== true) throw new Error('다단 설정 나누기를 넣지 못했습니다');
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

/**
 * Puts the column definition break for the caret. When the target paragraph already has a break or a definition the official
 * command inserts an empty paragraph after it and puts the break at the start of that empty paragraph. A split in the
 * middle of a paragraph (or at the end of the last paragraph) already produces a fresh paragraph and is left to the engine.
 */
export function insertColumnDefBreakAt(engine: ColumnDefBreakEngine, section: number, paragraph: number, charOffset: number): ColumnDefBreakResult {
  const length = engine.getParagraphLength(section, paragraph);
  if (!Number.isInteger(length) || length < 0) throw new Error('다단 설정 나누기를 넣지 못했습니다');
  const offset = Math.max(0, Math.min(charOffset, length));
  const count = paragraphCount(engine, section);
  const isLast = count === null || paragraph + 1 >= count;
  const splits = offset !== 0 && (isLast || offset !== length);
  if (!splits) {
    const target = offset === 0 ? paragraph : paragraph + 1;
    if (paragraphOccupied(engine, section, target)) return insertAtBlank(engine, section, target);
  }
  const result = parse(engine.insertColumnDefBreak(section, paragraph, charOffset));
  if (result.ok !== true) throw new Error('다단 설정 나누기를 넣지 못했습니다');
  return {
    ok: true,
    para: Number.isInteger(result.para) ? (result.para as number) : paragraph,
    charOffset: Number.isInteger(result.charOffset) ? (result.charOffset as number) : 0,
    blank: false,
  };
}
