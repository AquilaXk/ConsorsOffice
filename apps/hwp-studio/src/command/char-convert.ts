// ConsorsOffice: 편집 > 글자 바꾸기 (PD-452, PD-1117): 대문자/소문자 바꾸기, 전각/반각 바꾸기, 일어 바꾸기,
// 간체/번체 바꾸기 (and re-exports 한자로 바꾸기 / 한글로 바꾸기 from hanja-convert.ts).
// Every conversion in this module keeps the exact character length and writes in place via `convertParagraphChars`
// so controls, fields, tabs and character shapes stay where they are in a single undo step.
import { ModalDialog } from '@/ui/dialog';
import { showToast } from '@/ui/toast';
import { orderDialogFooterCancelFirst } from '../ui/dialog-footer.ts';
import type { CommandDef, CommandServices } from '@/command/types';
import type { InputHandler } from '@/engine/input-handler';
import type { WasmBridge } from '@/core/wasm-bridge';
import { parseOkResponse, requireWasmDoc } from '../core/wasm-boundary.ts';
import {
  CASE_MODES,
  CONVERT_MAX_PARAGRAPHS,
  KANA_DIRECTIONS,
  SCRIPT_DIRECTIONS,
  WIDTH_TARGETS,
  convertCase,
  convertKana,
  convertScript,
  convertSlices,
  convertWidth,
  type BlockSlice,
  type CaseMode,
  type KanaDirection,
  type ScriptDirection,
  type WidthDirection,
  type WidthTargets,
} from './char-convert-model.ts';

export const CHANGE_CASE_COMMAND_ID = 'edit:change-case';
export const CHANGE_WIDTH_COMMAND_ID = 'edit:change-width';
export const CHANGE_KANA_COMMAND_ID = 'edit:change-japanese';
export const CHANGE_SCRIPT_COMMAND_ID = 'edit:change-simplified-traditional';

const NEED_BLOCK = '바꿀 대상을 블록으로 지정하세요.';

/** The block: paragraphs of the body, or of one table cell or text box (the cell is named by its control and index). */
export type ConvertBlock =
  | { readonly kind: 'body'; readonly section: number; readonly slices: readonly BlockSlice[] }
  | { readonly kind: 'cell'; readonly section: number; readonly parentPara: number; readonly control: number; readonly cell: number; readonly textbox: boolean; readonly slices: readonly BlockSlice[] };

/** The block of the editor's selection with the text of each paragraph's part, or the reason there is none. */
export function readConvertBlock(ih: InputHandler, wasm: WasmBridge): ConvertBlock | string {
  if (ih.isInSeparateCaretSpace() || ih.isInCellSelectionMode() || !ih.hasSelection()) return NEED_BLOCK;
  const selection = ih.getSelection();
  if (!selection) return NEED_BLOCK;
  const { start, end } = selection;
  const bodyBlock = start.parentParaIndex === undefined && end.parentParaIndex === undefined;
  const cellBlock = !bodyBlock && start.parentParaIndex !== undefined && start.parentParaIndex === end.parentParaIndex
    && start.controlIndex === end.controlIndex && start.cellIndex === end.cellIndex
    && (start.cellPath?.length ?? 1) <= 1 && (end.cellPath?.length ?? 1) <= 1;
  if (start.sectionIndex !== end.sectionIndex || !(bodyBlock || cellBlock)) return NEED_BLOCK;
  const first = bodyBlock ? start.paragraphIndex : start.cellParaIndex!;
  const last = bodyBlock ? end.paragraphIndex : end.cellParaIndex!;
  if (last < first) return NEED_BLOCK;
  if (last - first + 1 > CONVERT_MAX_PARAGRAPHS) return `한 번에 ${CONVERT_MAX_PARAGRAPHS}문단까지 바꿀 수 있습니다.`;
  const slices: BlockSlice[] = [];
  for (let paragraph = first; paragraph <= last; paragraph += 1) {
    const length = bodyBlock
      ? wasm.getParagraphLength(start.sectionIndex, paragraph)
      : wasm.getCellParagraphLength(start.sectionIndex, start.parentParaIndex!, start.controlIndex!, start.cellIndex!, paragraph);
    const from = paragraph === first ? start.charOffset : 0;
    const to = paragraph === last ? Math.min(end.charOffset, length) : length;
    if (to <= from) continue;
    const text = bodyBlock
      ? wasm.getTextRange(start.sectionIndex, paragraph, from, to - from)
      : wasm.getTextInCell(start.sectionIndex, start.parentParaIndex!, start.controlIndex!, start.cellIndex!, paragraph, from, to - from);
    slices.push({ paragraph, start: from, text });
  }
  if (slices.length === 0) return NEED_BLOCK;
  return bodyBlock
    ? { kind: 'body', section: start.sectionIndex, slices }
    : { kind: 'cell', section: start.sectionIndex, parentPara: start.parentParaIndex!, control: start.controlIndex!, cell: start.cellIndex!, textbox: start.isTextBox === true, slices };
}

/** One request of the engine's `convertParagraphChars`: the whole new text of one paragraph. */
interface ConvertRequest {
  readonly section: number;
  readonly para: number;
  readonly cell: readonly [number, number, number] | null;
  readonly textbox: boolean;
  readonly text: string;
}

/** The whole text of a paragraph of the block (the slices hold only the selected part of it). */
function paragraphText(wasm: WasmBridge, block: ConvertBlock, paragraph: number): string {
  if (block.kind === 'body') return wasm.getTextRange(block.section, paragraph, 0, wasm.getParagraphLength(block.section, paragraph));
  const length = wasm.getCellParagraphLength(block.section, block.parentPara, block.control, block.cell, paragraph);
  return wasm.getTextInCell(block.section, block.parentPara, block.control, block.cell, paragraph, 0, length);
}

/** The engine request of each changed slice: the paragraph's text with the converted part put back in its place. */
export function buildConvertRequests(wasm: WasmBridge, block: ConvertBlock, changed: readonly { slice: BlockSlice; text: string }[]): ConvertRequest[] {
  return changed.map(({ slice, text }) => {
    const chars = [...paragraphText(wasm, block, slice.paragraph)];
    chars.splice(slice.start, [...slice.text].length, ...text);
    return {
      section: block.section,
      para: block.kind === 'body' ? slice.paragraph : block.parentPara,
      cell: block.kind === 'body' ? null : [block.control, block.cell, slice.paragraph],
      textbox: block.kind === 'cell' && block.textbox,
      text: chars.join(''),
    };
  });
}

/** Writes the converted text over the block in place (`convertParagraphChars`), one undo step. */
export function applyConversion(services: CommandServices, block: ConvertBlock, convert: (text: string) => string): number {
  const ih = services.getInputHandler();
  if (!ih) return 0;
  const changed = convertSlices(block.slices, convert);
  if (changed.length === 0) return 0;
  const requests = JSON.stringify(buildConvertRequests(services.wasm, block, changed));
  const before = ih.getCursorPosition();
  ih.executeOperation({
    kind: 'snapshot',
    operationType: 'convertChars',
    operation: (wasm) => {
      const doc = requireWasmDoc(wasm, ['convertParagraphChars'], 'convertParagraphChars');
      const result = parseOkResponse(doc.convertParagraphChars(requests), 'convertParagraphChars');
      if (result.ok !== true) throw new Error('convertParagraphChars not ok');
      return before;
    },
  });
  ih.focus();
  return changed.length;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** What a dialog builds: its body and a reader of the conversion it holds. */
interface DialogParts {
  readonly body: HTMLElement;
  readonly read: () => (text: string) => string;
}

/** The shared shell of the character-conversion dialogs: cancel -> primary(바꾸기). */
class ConvertDialog extends ModalDialog {
  private read!: () => (text: string) => string;

  constructor(title: string, private readonly services: CommandServices, private readonly block: ConvertBlock, private readonly makeParts: () => DialogParts, width = 360) {
    super(title, width);
  }

  protected createBody(): HTMLElement {
    const parts = this.makeParts();
    this.read = parts.read;
    return parts.body;
  }

  override show(): void {
    super.show();
    orderDialogFooterCancelFirst(this.dialog);
    const confirm = this.dialog.querySelector('.dialog-btn-primary');
    if (confirm) confirm.textContent = '바꾸기';
  }

  protected onConfirm(): boolean {
    try {
      applyConversion(this.services, this.block, this.read());
      return true;
    } catch (err) {
      console.warn('[글자 바꾸기] 실패:', err);
      showToast({ message: '글자를 바꾸지 못했습니다.' });
      return false;
    }
  }
}

function radioGroup<T extends string>(title: string | null, name: string, items: readonly (readonly [T, string])[]): { section: HTMLElement; value: () => T } {
  const section = el('div', 'dialog-section');
  if (title) section.appendChild(el('div', 'hwp-section-rule-title', title));
  const group = el('div', 'nd-radio-group');
  const radios: HTMLInputElement[] = [];
  items.forEach(([value, label], index) => {
    const wrap = el('label', 'nd-radio-label');
    const radio = el('input');
    radio.type = 'radio';
    radio.name = name;
    radio.value = value;
    radio.checked = index === 0;
    radios.push(radio);
    wrap.append(radio, el('span', undefined, label));
    group.appendChild(wrap);
  });
  section.appendChild(group);
  return { section, value: () => (radios.find((radio) => radio.checked)?.value ?? items[0][0]) as T };
}

const caseParts = (): DialogParts => {
  const modes = radioGroup<CaseMode>('바꿀 방법', 'change-case-mode', CASE_MODES);
  return { body: modes.section, read: () => { const mode = modes.value(); return (text) => convertCase(text, mode); } };
};

/** 1:1 전각/반각 바꾸기 body matching the reference capture: 2 side-by-side icon tiles + 2-column target checkboxes. */
const widthParts = (): DialogParts => {
  const body = el('div', 'hwp-width-dialog');

  const methodSec = el('div', 'dialog-section');
  methodSec.appendChild(el('div', 'hwp-section-rule-title', '바꿀 방법'));
  const tileGroup = el('div', 'hwp-width-tile-group');
  tileGroup.setAttribute('role', 'radiogroup');
  tileGroup.setAttribute('aria-label', '바꿀 방법');
  const radios: HTMLInputElement[] = [];
  const tiles: HTMLLabelElement[] = [];

  const syncSelected = () => {
    tiles.forEach((tile, i) => tile.classList.toggle('selected', radios[i].checked));
  };

  ([['half', '모두 반각으로'], ['full', '모두 전각으로']] as const).forEach(([val, label], idx) => {
    const tile = el('label', 'hwp-width-tile');
    const radio = el('input', 'hwp-width-tile-input');
    radio.type = 'radio';
    radio.name = 'change-width-direction';
    radio.value = val;
    radio.checked = idx === 0;
    radio.addEventListener('change', syncSelected);
    const box = el('span', `hwp-width-tile-box hwp-width-tile-box--${val}`);
    box.setAttribute('aria-hidden', 'true');
    const caption = el('span', 'hwp-width-tile-caption', label);
    tile.append(radio, box, caption);
    radios.push(radio);
    tiles.push(tile);
    tileGroup.appendChild(tile);
  });
  syncSelected();
  methodSec.appendChild(tileGroup);
  body.appendChild(methodSec);

  const targetsSec = el('div', 'dialog-section');
  targetsSec.appendChild(el('div', 'hwp-section-rule-title', '바꿀 대상'));
  const grid = el('div', 'hwp-width-targets-grid');
  const checks = new Map<keyof WidthTargets, HTMLInputElement>();
  for (const [key, label] of WIDTH_TARGETS) {
    const wrap = el('label', 'dialog-checkbox');
    const check = el('input');
    check.type = 'checkbox';
    check.value = key;
    // Reference capture default: 숫자, 영문자, 기호 checked; 가타카나, 한글 자모 unchecked.
    check.checked = key === 'digits' || key === 'letters' || key === 'symbols';
    checks.set(key, check);
    wrap.append(check, el('span', undefined, label));
    grid.appendChild(wrap);
  }
  targetsSec.appendChild(grid);
  body.appendChild(targetsSec);

  return {
    body,
    read: () => {
      const way = (radios.find((r) => r.checked)?.value ?? 'half') as WidthDirection;
      const on: WidthTargets = {
        digits: checks.get('digits')?.checked ?? false,
        letters: checks.get('letters')?.checked ?? false,
        symbols: checks.get('symbols')?.checked ?? false,
        katakana: checks.get('katakana')?.checked ?? false,
        jamo: checks.get('jamo')?.checked ?? false,
      };
      return (text) => convertWidth(text, way, on);
    },
  };
};

const kanaParts = (): DialogParts => {
  const wrap = el('div', 'hwp-convert-body');
  const directions = radioGroup<KanaDirection>(null, 'change-kana-direction', KANA_DIRECTIONS);
  wrap.appendChild(directions.section);
  return { body: wrap, read: () => { const way = directions.value(); return (text) => convertKana(text, way); } };
};

const scriptParts = (): DialogParts => {
  const wrap = el('div', 'hwp-convert-body');
  const directions = radioGroup<ScriptDirection>('바꿀 방법', 'change-script-direction', SCRIPT_DIRECTIONS);
  wrap.appendChild(directions.section);
  return { body: wrap, read: () => { const way = directions.value(); return (text) => convertScript(text, way); } };
};

/** The command of one dialog: needs a block, says so otherwise. */
function convertCommand(id: string, label: string, parts: () => DialogParts, width = 360): CommandDef {
  return {
    id,
    label,
    opensDialog: true,
    canExecute: (ctx) => ctx.hasDocument && ctx.isEditable && !ctx.isFormMode && ctx.hasSelection,
    execute(services) {
      const ih = services.getInputHandler();
      if (!ih) return;
      const block = readConvertBlock(ih, services.wasm);
      if (typeof block === 'string') {
        showToast({ message: block });
        return;
      }
      new ConvertDialog(label, services, block, parts, width).show();
    },
  };
}

export const changeCaseCommand = convertCommand(CHANGE_CASE_COMMAND_ID, '대문자/소문자 바꾸기', caseParts);
export const changeWidthCommand = convertCommand(CHANGE_WIDTH_COMMAND_ID, '전각/반각 바꾸기', widthParts);
export const changeKanaCommand = convertCommand(CHANGE_KANA_COMMAND_ID, '일어 바꾸기', kanaParts);
export const changeScriptCommand = convertCommand(CHANGE_SCRIPT_COMMAND_ID, '간체/번체 바꾸기', scriptParts);
