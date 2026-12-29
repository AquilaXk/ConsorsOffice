// ConsorsOffice: 서식 > 개요 번호 모양 (PD-447), Ctrl+K,O, and 개요 번호 사용자 정의 모양 (PD-1114). The dialog follows the official
// help pages: 시작 번호 방식 (앞 구역의 개요 번호에 이어, 새 번호로 시작 and the 1수준 시작 번호), 적용 범위 (새 구역으로, 문서 전체,
// 현재 구역), the list of shapes, 사용자 정의 and 지우기, and 설정. The 사용자 정의 dialog edits 10 levels with 번호 서식, 번호 넣기,
// 번호 모양 (17 kinds) and 새 번호 모양 추가; custom shapes are saved in the user settings. The model and the engine calls are
// outline-model.ts. The engine has no per-level 글자 모양 or 번호 위치/본문과의 배치 API, so those official controls are left out.
import { ModalDialog } from '@/ui/dialog';
import { orderDialogFooterCancelFirst } from '../ui/dialog-footer';
import { applyThroughRouter } from '@/ui/dialog-apply';
import { showToast } from '@/ui/toast';
import { userSettings } from '@/core/user-settings';
import type { CommandDef, CommandServices } from '@/command/types';
import type { WasmBridge } from '@/core/wasm-bridge';
import { requireWasmDoc } from '../core/wasm-boundary.ts';
import {
  OUTLINE_MAX_LEVELS,
  OUTLINE_NUMBER_FORMATS,
  OUTLINE_SHAPES,
  OUTLINE_START_MAX,
  applyOutlineShape,
  checkCustomShape,
  defaultCustomShape,
  outlineLevelCode,
  outlineLevelLabel,
  type OutlineChoice,
  type OutlineCustomShape,
  type OutlineEngine,
  type OutlineScope,
} from './outline-model.ts';

export const OUTLINE_SHAPE_COMMAND_ID = 'format:outline-shape';

const engineOf = (wasm: WasmBridge): OutlineEngine =>
  requireWasmDoc(wasm, ['createNumbering', 'setSectionDef', 'splitSection', 'getSectionCount'], 'format:outline-shape');

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const SCOPES: readonly (readonly [OutlineScope, string])[] = [
  ['new-section', '새 구역으로'],
  ['whole-document', '문서 전체'],
  ['current-section', '현재 구역'],
];

function customShapes(): OutlineCustomShape[] {
  return userSettings.getOutlineSettings().customShapes.map((shape) => ({
    id: shape.id,
    name: shape.name,
    levelFormats: [...shape.levelFormats],
    numberFormats: [...shape.numberFormats],
  }));
}

/** The official [개요 번호 사용자 정의 모양] dialog: 10 levels, 번호 서식, 번호 넣기, 번호 모양 and 새 번호 모양 추가. */
export class OutlineCustomShapeDialog extends ModalDialog {
  private readonly levels: { format: string; numberFormat: number }[];
  private readonly existing: OutlineCustomShape | null;
  private readonly levelSelect: HTMLSelectElement;
  private readonly formatInput: HTMLInputElement;
  private readonly insertSelect: HTMLSelectElement;
  private readonly numberSelect: HTMLSelectElement;
  private readonly addCheckbox: HTMLInputElement;
  private readonly nameInput: HTMLInputElement;
  private selected = 0;

  constructor(
    initial: OutlineCustomShape | null,
    private readonly onApply: (shape: OutlineCustomShape) => void,
  ) {
    super('개요 번호 사용자 정의 모양', 460);
    this.existing = initial;
    const base = initial ?? defaultCustomShape();
    this.levels = Array.from({ length: OUTLINE_MAX_LEVELS }, (_, index) => ({
      format: base.levelFormats[index] ?? `${outlineLevelCode(index + 1)}.`,
      numberFormat: base.numberFormats[index] ?? 0,
    }));
    this.levelSelect = el('select', 'dialog-select hwp-oc-levels');
    this.formatInput = el('input', 'dialog-input hwp-oc-format');
    this.insertSelect = el('select', 'dialog-select hwp-oc-insert');
    this.numberSelect = el('select', 'dialog-select hwp-oc-number');
    this.addCheckbox = el('input');
    this.nameInput = el('input', 'dialog-input hwp-oc-name');
  }

  protected createBody(): HTMLElement {
    const body = el('div');

    const levels = el('div', 'dialog-section');
    const levelRow = el('div', 'dialog-row');
    levelRow.appendChild(el('span', 'dialog-label', '수준'));
    this.levelSelect.size = OUTLINE_MAX_LEVELS;
    this.levelSelect.setAttribute('aria-label', '수준');
    for (let level = 1; level <= OUTLINE_MAX_LEVELS; level++) {
      const option = el('option', undefined, outlineLevelLabel(level));
      option.value = String(level - 1);
      this.levelSelect.appendChild(option);
    }
    this.levelSelect.value = '0';
    this.levelSelect.addEventListener('change', () => {
      this.storeLevel();
      this.selected = Math.max(0, Math.min(OUTLINE_MAX_LEVELS - 1, Number(this.levelSelect.value) || 0));
      this.loadLevel();
    });
    levelRow.appendChild(this.levelSelect);
    levels.appendChild(levelRow);
    body.appendChild(levels);

    const format = el('div', 'dialog-section');
    const formatRow = el('div', 'dialog-row');
    formatRow.appendChild(el('span', 'dialog-label', '번호 서식'));
    this.formatInput.type = 'text';
    this.formatInput.maxLength = 64;
    this.formatInput.setAttribute('aria-label', '번호 서식');
    formatRow.appendChild(this.formatInput);
    format.appendChild(formatRow);
    const insertRow = el('div', 'dialog-row');
    insertRow.appendChild(el('span', 'dialog-label', '번호 넣기'));
    this.insertSelect.setAttribute('aria-label', '번호 넣기');
    const placeholder = el('option', undefined, '번호 넣기');
    placeholder.value = '';
    this.insertSelect.appendChild(placeholder);
    for (let level = 1; level <= OUTLINE_MAX_LEVELS; level++) {
      const option = el('option', undefined, outlineLevelLabel(level));
      option.value = String(level);
      this.insertSelect.appendChild(option);
    }
    this.insertSelect.addEventListener('change', () => {
      const level = Number(this.insertSelect.value);
      this.insertSelect.value = '';
      if (!level) return;
      this.insertCode(level);
    });
    insertRow.appendChild(this.insertSelect);
    format.appendChild(insertRow);
    const numberRow = el('div', 'dialog-row');
    numberRow.appendChild(el('span', 'dialog-label', '번호 모양'));
    this.numberSelect.setAttribute('aria-label', '번호 모양');
    for (const item of OUTLINE_NUMBER_FORMATS) {
      const option = el('option', undefined, item.label);
      option.value = String(item.code);
      this.numberSelect.appendChild(option);
    }
    numberRow.appendChild(this.numberSelect);
    format.appendChild(numberRow);
    body.appendChild(format);

    const add = el('div', 'dialog-section');
    const addRow = el('div', 'dialog-row');
    const addLabel = el('label', 'dialog-checkbox');
    this.addCheckbox.type = 'checkbox';
    addLabel.append(this.addCheckbox, el('span', undefined, '새 번호 모양 추가'));
    addRow.appendChild(addLabel);
    add.appendChild(addRow);
    const nameRow = el('div', 'dialog-row');
    nameRow.appendChild(el('span', 'dialog-label', '이름'));
    this.nameInput.type = 'text';
    this.nameInput.maxLength = 60;
    this.nameInput.setAttribute('aria-label', '이름');
    this.nameInput.disabled = true;
    this.addCheckbox.addEventListener('change', () => {
      this.nameInput.disabled = !this.addCheckbox.checked;
      if (this.addCheckbox.checked) this.nameInput.focus();
    });
    nameRow.appendChild(this.nameInput);
    add.appendChild(nameRow);
    body.appendChild(add);
    this.loadLevel();
    return body;
  }

  override show(): void {
    super.show();
    this.dialog.classList.add('hwp-oc-dialog');
    const confirm = this.dialog.querySelector('.dialog-btn-primary');
    if (confirm) confirm.textContent = '설정';
    orderDialogFooterCancelFirst(this.dialog);
  }

  private storeLevel(): void {
    const entry = this.levels[this.selected];
    entry.format = this.formatInput.value.slice(0, 64);
    entry.numberFormat = Number(this.numberSelect.value) || 0;
  }

  private loadLevel(): void {
    const entry = this.levels[this.selected];
    this.formatInput.value = entry.format;
    this.numberSelect.value = String(entry.numberFormat);
    // 번호 넣기 shows the current level and the upper levels only (official page).
    for (const option of [...this.insertSelect.options]) {
      if (!option.value) continue;
      const level = Number(option.value);
      option.hidden = level > this.selected + 1;
      option.disabled = level > this.selected + 1;
    }
  }

  private insertCode(level: number): void {
    if (level < 1 || level > this.selected + 1) return;
    const code = outlineLevelCode(level);
    const start = this.formatInput.selectionStart ?? this.formatInput.value.length;
    const end = this.formatInput.selectionEnd ?? start;
    const next = (this.formatInput.value.slice(0, start) + code + this.formatInput.value.slice(end)).slice(0, 64);
    this.formatInput.value = next;
    this.formatInput.focus();
    this.formatInput.setSelectionRange(Math.min(start + code.length, next.length), Math.min(start + code.length, next.length));
  }

  /** The shape the dialog holds; the current level is stored first. */
  readShape(): OutlineCustomShape {
    this.storeLevel();
    const addNew = this.addCheckbox.checked;
    const name = addNew ? this.nameInput.value.trim() : (this.existing?.name ?? '');
    if (addNew && !name) throw new Error('새 번호 모양의 이름을 입력하세요');
    if (!addNew && !this.existing) throw new Error('새 번호 모양 추가를 선택하고 이름을 입력하세요');
    const id = this.existing && !addNew
      ? this.existing.id
      : `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const shape: OutlineCustomShape = {
      id,
      name: name || this.existing?.name || '사용자 정의',
      levelFormats: this.levels.map((entry) => entry.format),
      numberFormats: this.levels.map((entry) => entry.numberFormat),
    };
    checkCustomShape(shape);
    return shape;
  }

  protected onConfirm(): boolean {
    try {
      const shape = this.readShape();
      this.onApply(shape);
      return true;
    } catch (err) {
      showToast({ message: '번호 서식과 이름을 확인하세요.' });
      return false;
    }
  }
}

export class OutlineShapeDialog extends ModalDialog {
  private readonly shapes: HTMLInputElement[] = [];
  private readonly scopes = new Map<OutlineScope, HTMLInputElement>();
  private continueRadio!: HTMLInputElement;
  private restartRadio!: HTMLInputElement;
  private startInput!: HTMLInputElement;
  private list!: HTMLElement;
  private eraseButton!: HTMLButtonElement;
  private custom: OutlineCustomShape[];

  constructor(private readonly services: CommandServices) {
    super('개요 번호 모양', 420);
    this.custom = customShapes();
  }

  protected createBody(): HTMLElement {
    const body = el('div');

    const start = el('div', 'dialog-section');
    start.appendChild(el('div', 'dialog-section-title', '시작 번호 방식'));
    this.continueRadio = this.radio(start, 'outline-start', '앞 구역의 개요 번호에 이어', true);
    const restartRow = el('div', 'dialog-row');
    this.restartRadio = this.radio(restartRow, 'outline-start', '새 번호로 시작', false);
    restartRow.appendChild(el('span', 'dialog-label', '1수준 시작 번호'));
    this.startInput = el('input', 'dialog-input');
    this.startInput.type = 'number';
    this.startInput.min = '1';
    this.startInput.max = String(OUTLINE_START_MAX);
    this.startInput.step = '1';
    this.startInput.value = '1';
    this.startInput.disabled = true;
    restartRow.appendChild(this.startInput);
    start.appendChild(restartRow);
    for (const radio of [this.continueRadio, this.restartRadio]) {
      radio.addEventListener('change', () => { this.startInput.disabled = !this.restartRadio.checked; });
    }
    body.appendChild(start);

    const scope = el('div', 'dialog-section');
    scope.appendChild(el('div', 'dialog-section-title', '적용 범위'));
    const scopeGroup = el('div', 'dialog-radio-group');
    for (const [value, label] of SCOPES) {
      const wrap = el('label');
      const radio = el('input');
      radio.type = 'radio';
      radio.name = 'outline-scope';
      radio.value = value;
      radio.checked = value === 'current-section';
      this.scopes.set(value, radio);
      wrap.append(radio, el('span', undefined, label));
      scopeGroup.appendChild(wrap);
    }
    scope.appendChild(scopeGroup);
    body.appendChild(scope);

    const shapes = el('div', 'dialog-section');
    shapes.appendChild(el('div', 'dialog-section-title', '개요 번호 모양'));
    this.list = el('div', 'nd-radio-group');
    shapes.appendChild(this.list);
    const actions = el('div', 'dialog-row hwp-outline-actions');
    const customButton = el('button', 'dialog-btn', '사용자 정의');
    customButton.type = 'button';
    customButton.addEventListener('click', () => this.openCustom());
    this.eraseButton = el('button', 'dialog-btn', '지우기');
    this.eraseButton.type = 'button';
    this.eraseButton.addEventListener('click', () => this.eraseSelected());
    actions.append(customButton, this.eraseButton);
    shapes.appendChild(actions);
    body.appendChild(shapes);
    this.renderShapes();
    return body;
  }

  override show(): void {
    super.show();
    this.dialog.classList.add('hwp-outline-dialog');
    // The official button of this dialog is 설정.
    const confirm = this.dialog.querySelector('.dialog-btn-primary');
    if (confirm) confirm.textContent = '설정';
    orderDialogFooterCancelFirst(this.dialog);
  }

  private renderShapes(selectedId?: string): void {
    const previous = selectedId ?? this.shapes.find((radio) => radio.checked)?.value ?? OUTLINE_SHAPES[0].id;
    this.list.replaceChildren();
    this.shapes.length = 0;
    const entries = [
      ...OUTLINE_SHAPES.map((shape) => ({ id: shape.id, label: shape.label })),
      ...this.custom.map((shape) => ({ id: shape.id, label: shape.name })),
    ];
    for (const entry of entries) {
      const label = el('label', 'nd-radio-label');
      const radio = el('input');
      radio.type = 'radio';
      radio.name = 'outline-shape';
      radio.value = entry.id;
      radio.checked = entry.id === previous;
      radio.addEventListener('change', () => this.syncErase());
      this.shapes.push(radio);
      label.append(radio, el('span', undefined, entry.label));
      this.list.appendChild(label);
    }
    if (!this.shapes.some((radio) => radio.checked) && this.shapes.length > 0) this.shapes[0].checked = true;
    this.syncErase();
  }

  private syncErase(): void {
    const selected = this.shapes.find((radio) => radio.checked)?.value ?? '';
    this.eraseButton.disabled = !this.custom.some((shape) => shape.id === selected);
  }

  private openCustom(): void {
    const selected = this.shapes.find((radio) => radio.checked)?.value ?? '';
    const existing = this.custom.find((shape) => shape.id === selected) ?? null;
    new OutlineCustomShapeDialog(existing, (shape) => {
      const isNew = !this.custom.some((entry) => entry.id === shape.id);
      this.custom = [...this.custom.filter((entry) => entry.id !== shape.id), shape];
      if (isNew) userSettings.saveOutlineCustomShape(shape);
      else userSettings.saveOutlineCustomShape(shape);
      this.renderShapes(shape.id);
    }).show();
  }

  private eraseSelected(): void {
    const selected = this.shapes.find((radio) => radio.checked)?.value ?? '';
    if (!this.custom.some((shape) => shape.id === selected)) return;
    userSettings.deleteOutlineCustomShape(selected);
    this.custom = this.custom.filter((shape) => shape.id !== selected);
    this.renderShapes();
  }

  private radio(parent: HTMLElement, name: string, label: string, checked: boolean): HTMLInputElement {
    const wrap = el('label', 'dialog-checkbox');
    const input = el('input');
    input.type = 'radio';
    input.name = name;
    input.checked = checked;
    wrap.append(input, el('span', undefined, label));
    parent.appendChild(wrap);
    return input;
  }

  /** The choice the dialog holds. */
  readChoice(): OutlineChoice {
    return {
      shape: this.shapes.find((radio) => radio.checked)?.value ?? OUTLINE_SHAPES[0].id,
      scope: [...this.scopes].find(([, radio]) => radio.checked)?.[0] ?? 'current-section',
      restart: this.restartRadio.checked,
      startNumber: Math.trunc(Number(this.startInput.value)),
    };
  }

  protected onConfirm(): boolean {
    const choice = this.readChoice();
    const ih = this.services.getInputHandler();
    // The caret of a header, footer or footnote is not a place of the body: the section it names could be another one.
    if (!ih) return false;
    if (ih.isInSeparateCaretSpace()) {
      showToast({ message: '머리말·꼬리말·각주 안에서는 개요 번호 모양을 바꿀 수 없습니다. 본문으로 나온 뒤 고르세요.' });
      return false;
    }
    const caret = ih.getCursorPosition();
    const custom = this.custom;
    const apply = () => { applyOutlineShape(engineOf(this.services.wasm), caret, choice, custom); };
    return applyThroughRouter({
      services: this.services,
      label: 'OutlineShapeDialog',
      operationType: 'setOutlineShape',
      operation: (handler) => { apply(); return choice.scope === 'new-section' ? handler.getCursorPosition() : caret; },
      fallback: apply,
    });
  }
}

export const outlineShapeCommand: CommandDef = {
  id: OUTLINE_SHAPE_COMMAND_ID,
  label: '개요 번호 모양',
  shortcutLabel: 'Ctrl+K,O',
  opensDialog: true,
  canExecute: (ctx) => ctx.hasDocument && ctx.isEditable && !ctx.isFormMode,
  execute(services) {
    new OutlineShapeDialog(services).show();
  },
};
