// ConsorsOffice: 표 만들기 dialog (layout reference PD-613). The reference window is 242×178
// (content 242×146) with 열 개수(C): and 행 개수(R): boxes, stacked steppers beside each box,
// and 취소→확인 50×24 at the bottom. Width/height and treat-as-char options from the upstream
// detailed dialog are not in the reference window; treat-as-char stays hidden for in-cell tables.
import { ModalDialog } from '@/ui/dialog';
import { t } from '@/i18n/index.ts';

const MIN_COLS = 1;
const MAX_COLS = 255;
const MIN_ROWS = 1;
const MAX_ROWS = 100;

export interface TableCreateOptions {
  treatAsChar?: boolean;
  colWidths?: number[];
  rowHeights?: number[];
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function clampInt(value: string, min: number, max: number, fallback: number): number {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export class TableCreateDialog extends ModalDialog {
  onApply: ((rows: number, cols: number, options?: TableCreateOptions) => void) | null = null;

  /** 칸 안에서 만들 때 — 칸 안 표는 글자처럼 취급만 만들 수 있으므로 상세 대화의
   * 「글자처럼 취급」을 켠 채 잠근다. */
  inlineOnly = false;

  private colInput!: HTMLInputElement;
  private rowInput!: HTMLInputElement;
  private treatChk!: HTMLInputElement;

  constructor() {
    super(t('dialog.tableCreate.title.text'), 242);
  }

  /** 칸 안이면 「글자처럼 취급」을 켠 채 잠근다(본문 기본값 해제는 그대로). */
  private applyInlineOnly(treatChk: HTMLInputElement): void {
    if (!this.inlineOnly) return;
    treatChk.checked = true;
    treatChk.disabled = true;
    treatChk.title = t('dialog.tableCreate.treatInCell.title');
  }

  override show(): void {
    super.show();
    this.dialog.classList.add('hwp-tc-dialog');
    const footer = this.dialog.querySelector('.dialog-footer');
    const confirm = footer?.querySelector('.dialog-btn-primary');
    const cancel = footer?.querySelector('.dialog-btn:not(.dialog-btn-primary)');
    if (footer && confirm && cancel && confirm.compareDocumentPosition(cancel) & Node.DOCUMENT_POSITION_FOLLOWING) {
      footer.insertBefore(cancel, confirm);
    }
    this.colInput.focus();
    this.colInput.select();
  }

  protected shouldConfirmOnEnter(target: HTMLElement): boolean {
    return target === this.colInput || target === this.rowInput;
  }

  protected createBody(): HTMLElement {
    const body = el('div', 'hwp-tc-body');

    body.appendChild(el('label', 'hwp-tc-label hwp-tc-label-cols', '열 개수(C):'));
    const cols = body.querySelector('.hwp-tc-label-cols') as HTMLLabelElement;
    cols.htmlFor = 'hwp-tc-cols';
    this.colInput = this.numberInput('hwp-tc-col', 'hwp-tc-cols', 5, MIN_COLS, MAX_COLS);
    body.appendChild(this.colInput);
    body.appendChild(this.stepper('hwp-tc-col-stepper', '열 개수 올리기', '열 개수 내리기', () => this.bump(this.colInput, 1, MIN_COLS, MAX_COLS), () => this.bump(this.colInput, -1, MIN_COLS, MAX_COLS)));

    body.appendChild(el('label', 'hwp-tc-label hwp-tc-label-rows', '행 개수(R):'));
    const rows = body.querySelector('.hwp-tc-label-rows') as HTMLLabelElement;
    rows.htmlFor = 'hwp-tc-rows';
    this.rowInput = this.numberInput('hwp-tc-row', 'hwp-tc-rows', 4, MIN_ROWS, MAX_ROWS);
    body.appendChild(this.rowInput);
    body.appendChild(this.stepper('hwp-tc-row-stepper', '행 개수 올리기', '행 개수 내리기', () => this.bump(this.rowInput, 1, MIN_ROWS, MAX_ROWS), () => this.bump(this.rowInput, -1, MIN_ROWS, MAX_ROWS)));

    const hidden = el('div', 'hwp-tc-hidden');
    hidden.hidden = true;
    const treatChk = el('input', undefined);
    treatChk.type = 'checkbox';
    treatChk.id = 'tc-treat-as-char';
    this.treatChk = treatChk;
    this.applyInlineOnly(treatChk);
    hidden.appendChild(treatChk);
    body.appendChild(hidden);
    return body;
  }

  private numberInput(className: string, id: string, value: number, min: number, max: number): HTMLInputElement {
    const input = el('input', `dialog-input hwp-tc-input ${className}`);
    input.id = id;
    input.type = 'number';
    input.min = String(min);
    input.max = String(max);
    input.step = '1';
    input.value = String(value);
    return input;
  }

  private stepper(className: string, upLabel: string, downLabel: string, onUp: () => void, onDown: () => void): HTMLElement {
    const stepper = el('span', `hwp-stepper ${className}`);
    const up = el('button', 'hwp-step hwp-step-up');
    up.type = 'button';
    up.setAttribute('aria-label', upLabel);
    const down = el('button', 'hwp-step hwp-step-down');
    down.type = 'button';
    down.setAttribute('aria-label', downLabel);
    up.addEventListener('click', onUp);
    down.addEventListener('click', onDown);
    stepper.append(up, down);
    return stepper;
  }

  private bump(input: HTMLInputElement, delta: number, min: number, max: number): void {
    const base = clampInt(input.value, min, max, min);
    input.value = String(Math.max(min, Math.min(max, base + delta)));
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  protected onConfirm(): boolean {
    const cols = clampInt(this.colInput.value, MIN_COLS, MAX_COLS, 5);
    const rows = clampInt(this.rowInput.value, MIN_ROWS, MAX_ROWS, 4);
    this.onApply?.(rows, cols, { treatAsChar: this.treatChk.checked });
    return true;
  }
}
