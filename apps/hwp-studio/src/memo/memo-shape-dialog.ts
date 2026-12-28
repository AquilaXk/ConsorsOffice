// HWP 메모 모양 dialog. Shows the native memo shape fields (width, line, fill and active colors).
import { ModalDialog } from '@/ui/dialog';
import type { CommandServices } from '@/command/types';
import {
  MEMO_LINE_TYPES,
  HWPUNIT_PER_MM,
  normalizeMemoShape,
  type MemoShapeInfo,
} from '@/core/memo-shape';
import { isRecord, parseWasmJson } from '../core/wasm-boundary.ts';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function numberField(
  id: string,
  labelText: string,
  unitText: string,
  value: number,
  min: number,
  max: number,
  step: number,
): { row: HTMLElement; input: HTMLInputElement } {
  const row = el('div', 'dialog-row hwp-memo-shape-row');
  const label = el('label', 'dialog-label', labelText);
  label.htmlFor = id;
  const field = el('div', 'hwp-unit-field');
  const box = el('div', 'hwp-unit-box');
  const input = el('input', 'dialog-input');
  input.id = id;
  input.type = 'number';
  input.min = String(min);
  input.max = String(max);
  input.step = String(step);
  input.value = String(value);
  box.append(input, el('span', 'dialog-unit', unitText));
  const stepper = el('span', 'hwp-stepper');
  const up = el('button', 'hwp-step hwp-step-up');
  up.type = 'button';
  up.setAttribute('aria-label', '값 올리기');
  const down = el('button', 'hwp-step hwp-step-down');
  down.type = 'button';
  down.setAttribute('aria-label', '값 내리기');
  const bump = (sign: 1 | -1) => {
    const current = Number(input.value);
    const base = Number.isFinite(current) ? current : min;
    const precision = Math.max(2, String(step).split('.')[1]?.length ?? 0);
    const next = Math.min(max, Math.max(min, Number((base + sign * step).toFixed(precision))));
    input.value = String(next);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };
  up.addEventListener('click', () => bump(1));
  down.addEventListener('click', () => bump(-1));
  stepper.append(up, down);
  field.append(box, stepper);
  row.append(label, field);
  return { row, input };
}

export class HwpMemoShapeDialog extends ModalDialog {
  private widthInput!: HTMLInputElement;
  private lineTypeSelect!: HTMLSelectElement;
  private lineWidthInput!: HTMLInputElement;
  private lineColorInput!: HTMLInputElement;
  private fillColorInput!: HTMLInputElement;
  private activeColorInput!: HTMLInputElement;
  private error!: HTMLParagraphElement;
  private confirmButton: HTMLButtonElement | null = null;

  constructor(private readonly services: CommandServices) {
    super('메모 모양', 380);
  }

  override show(): void {
    super.show();
    this.dialog.classList.add('hwp-memo-shape-dialog');
    this.dialog.setAttribute('role', 'dialog');
    this.dialog.setAttribute('aria-modal', 'true');
    this.dialog.setAttribute('aria-label', '메모 모양');
    const footer = this.dialog.querySelector('.dialog-footer');
    const confirm = footer?.querySelector<HTMLButtonElement>('.dialog-btn-primary');
    const cancel = footer?.querySelector<HTMLButtonElement>('.dialog-btn:not(.dialog-btn-primary)');
    if (footer && confirm && cancel) {
      confirm.textContent = '확인';
      cancel.textContent = '취소';
      if (confirm.compareDocumentPosition(cancel) & Node.DOCUMENT_POSITION_FOLLOWING) {
        footer.insertBefore(cancel, confirm);
      }
    }
    this.confirmButton = confirm ?? null;
    this.dialog.querySelector('.dialog-close')?.setAttribute('aria-label', '닫기');
    this.populate();
  }

  private currentShape(): MemoShapeInfo {
    const shapes = this.services.wasm.getMemoShapes?.() ?? [];
    return shapes.length > 0 ? normalizeMemoShape(shapes[0]) : normalizeMemoShape({});
  }

  private populate(): void {
    const shape = this.currentShape();
    this.widthInput.value = String(Math.round((shape.width / HWPUNIT_PER_MM) * 10) / 10);
    this.lineTypeSelect.value = shape.lineType;
    this.lineWidthInput.value = String(shape.lineWidthMm);
    this.lineColorInput.value = shape.lineColor;
    this.fillColorInput.value = shape.fillColor;
    this.activeColorInput.value = shape.activeColor;
    for (const select of this.dialog.querySelectorAll<HTMLSelectElement>('select.dialog-select')) {
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  protected createBody(): HTMLElement {
    const body = el('div', 'hwp-memo-shape-body');
    const widthField = numberField('memo-shape-width', '너비', 'mm', 0, 0, 300, 1);
    this.widthInput = widthField.input;
    body.appendChild(widthField.row);

    const lineRow = el('div', 'dialog-row hwp-memo-shape-row');
    const lineLabel = el('label', 'dialog-label', '선 종류');
    lineLabel.htmlFor = 'memo-shape-line-type';
    this.lineTypeSelect = el('select', 'dialog-select');
    this.lineTypeSelect.id = 'memo-shape-line-type';
    for (const [value, label] of MEMO_LINE_TYPES) {
      const option = el('option', undefined, label);
      option.value = value;
      this.lineTypeSelect.appendChild(option);
    }
    lineRow.append(lineLabel, this.lineTypeSelect);
    body.appendChild(lineRow);

    const lineWidthField = numberField('memo-shape-line-width', '선 굵기', 'mm', 0.12, 0, 5, 0.01);
    this.lineWidthInput = lineWidthField.input;
    body.appendChild(lineWidthField.row);

    const colorRow = (id: string, labelText: string): { row: HTMLElement; input: HTMLInputElement } => {
      const row = el('div', 'dialog-row hwp-memo-shape-row');
      const label = el('label', 'dialog-label', labelText);
      label.htmlFor = id;
      const input = el('input', 'hwp-memo-color-input');
      input.id = id;
      input.type = 'color';
      input.value = '#000000';
      row.append(label, input);
      return { row, input };
    };
    const lineColor = colorRow('memo-shape-line-color', '선 색');
    this.lineColorInput = lineColor.input;
    const fillColor = colorRow('memo-shape-fill-color', '채우기 색');
    this.fillColorInput = fillColor.input;
    const activeColor = colorRow('memo-shape-active-color', '활성 색');
    this.activeColorInput = activeColor.input;
    body.append(lineColor.row, fillColor.row, activeColor.row);

    this.error = el('p', 'hwp-memo-error');
    this.error.setAttribute('role', 'alert');
    body.appendChild(this.error);
    return body;
  }

  protected onConfirm(): boolean {
    const widthMm = Number(this.widthInput.value);
    const lineWidthMm = Number(this.lineWidthInput.value);
    if (!Number.isFinite(widthMm) || widthMm < 0 || widthMm > 300) {
      this.error.textContent = '너비는 0~300mm 범위여야 합니다.';
      return false;
    }
    if (!Number.isFinite(lineWidthMm) || lineWidthMm < 0 || lineWidthMm > 5) {
      this.error.textContent = '선 굵기는 0~5mm 범위여야 합니다.';
      return false;
    }
    const shape = normalizeMemoShape({
      ...this.currentShape(),
      width: Math.round(widthMm * HWPUNIT_PER_MM),
      lineType: this.lineTypeSelect.value,
      lineWidthMm,
      lineColor: this.lineColorInput.value,
      fillColor: this.fillColorInput.value,
      activeColor: this.activeColorInput.value,
    });
    try {
      const parsed = parseWasmJson(this.services.wasm.updateMemoShape(shape), isRecord, 'updateMemoShape', 4096);
      if (parsed.ok !== true) throw new Error(parsed.message || '메모 모양을 저장하지 못했습니다.');
      this.services.eventBus.emit('memo-shape-changed');
      this.services.eventBus.emit('document-changed', 'memo-shape');
      return true;
    } catch (error) {
      this.error.textContent = error instanceof Error ? error.message : '메모 모양을 저장하지 못했습니다.';
      return false;
    }
  }
}
