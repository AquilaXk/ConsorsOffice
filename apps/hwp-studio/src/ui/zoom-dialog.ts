// ConsorsOffice: 화면 확대/축소 dialog (layout reference PD-609). The reference window is 230×152
// (content 230×120) with the 배율(S): label, a single percent box with % inside and a stacked
// stepper beside it, and 취소→확인 50×24 at the bottom. Page arrangement and movement stay at
// the values the dialog opened with; the menu keeps the fit and preset commands.
import { ModalDialog } from '@/ui/dialog';
import type { PageArrangement } from '@/view/page-arrangement.ts';
import type { PageMovementSettings } from '@/view/page-movement.ts';
import type { ZoomChoice, ZoomDialogValue } from '@/view/zoom-dialog-state.ts';

import { t } from '@/i18n/index.ts';

const MIN_PERCENT = 10;
const MAX_PERCENT = 400;

export interface ZoomDialogOptions {
  currentZoom: number;
  fitZooms: { fitWidth: number; fitPage: number };
  arrangement: PageArrangement;
  pageMovement: PageMovementSettings;
  onConfirm: (value: ZoomDialogValue) => void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 100;
  return Math.max(MIN_PERCENT, Math.min(MAX_PERCENT, Math.round(value)));
}

export class ZoomDialog extends ModalDialog {
  private readonly callback: (value: ZoomDialogValue) => void;
  private readonly arrangement: PageArrangement;
  private readonly pageMovement: PageMovementSettings;
  private readonly initialPercent: number;
  private percentInput!: HTMLInputElement;
  private errorText!: HTMLParagraphElement;
  private stepButtons: HTMLButtonElement[] = [];

  constructor(options: ZoomDialogOptions) {
    super(t('dialog.zoom.title'), 230);
    this.callback = options.onConfirm;
    this.arrangement = options.arrangement;
    this.pageMovement = options.pageMovement;
    this.initialPercent = clampPercent(options.currentZoom * 100);
  }

  override show(): void {
    super.show();
    this.dialog.classList.add('hwp-zoom-dialog');
    const footer = this.dialog.querySelector('.dialog-footer');
    const confirm = footer?.querySelector('.dialog-btn-primary');
    const cancel = footer?.querySelector('.dialog-btn:not(.dialog-btn-primary)');
    if (footer && confirm && cancel && confirm.compareDocumentPosition(cancel) & Node.DOCUMENT_POSITION_FOLLOWING) {
      footer.insertBefore(cancel, confirm);
    }
    this.percentInput.focus();
    this.percentInput.select();
  }

  protected createBody(): HTMLElement {
    const body = el('div', 'hwp-zoom-body');

    const label = el('label', 'hwp-zoom-label', '배율(S):');
    label.htmlFor = 'hwp-zoom-percent';
    body.appendChild(label);

    const field = el('div', 'hwp-zoom-field');
    const box = el('div', 'hwp-zoom-box');
    this.percentInput = el('input', 'dialog-input hwp-zoom-input');
    this.percentInput.id = 'hwp-zoom-percent';
    this.percentInput.type = 'number';
    this.percentInput.min = String(MIN_PERCENT);
    this.percentInput.max = String(MAX_PERCENT);
    this.percentInput.step = '1';
    this.percentInput.value = String(this.initialPercent);
    box.append(this.percentInput, el('span', 'hwp-zoom-unit', '%'));
    field.appendChild(box);
    const stepper = el('span', 'hwp-stepper hwp-zoom-stepper');
    const up = el('button', 'hwp-step hwp-step-up');
    up.type = 'button';
    up.setAttribute('aria-label', '배율 올리기');
    const down = el('button', 'hwp-step hwp-step-down');
    down.type = 'button';
    down.setAttribute('aria-label', '배율 내리기');
    up.addEventListener('click', () => this.bump(1));
    down.addEventListener('click', () => this.bump(-1));
    this.stepButtons = [up, down];
    stepper.append(up, down);
    field.appendChild(stepper);
    body.appendChild(field);

    this.errorText = el('p', 'hwp-zoom-error');
    this.errorText.setAttribute('role', 'alert');
    this.errorText.hidden = true;
    body.appendChild(this.errorText);

    this.percentInput.addEventListener('input', () => {
      if (this.readPercent() !== null) this.clearError();
    });
    return body;
  }

  private readPercent(): number | null {
    const raw = this.percentInput.value.trim();
    if (raw === '' || !/^\d+$/.test(raw)) return null;
    const percent = Number(raw);
    if (!Number.isInteger(percent) || percent < MIN_PERCENT || percent > MAX_PERCENT) return null;
    return percent;
  }

  private bump(sign: number): void {
    const current = this.readPercent() ?? this.initialPercent;
    const next = clampPercent(current + sign);
    this.percentInput.value = String(next);
    this.clearError();
    this.percentInput.dispatchEvent(new Event('input', { bubbles: true }));
    this.percentInput.dispatchEvent(new Event('change', { bubbles: true }));
  }

  private showError(message: string): void {
    this.errorText.textContent = message;
    this.errorText.hidden = false;
    this.percentInput.setAttribute('aria-invalid', 'true');
    this.percentInput.focus();
    this.percentInput.select();
  }

  private clearError(): void {
    this.errorText.textContent = '';
    this.errorText.hidden = true;
    this.percentInput.setAttribute('aria-invalid', 'false');
  }

  protected onConfirm(): boolean {
    const percent = this.readPercent();
    if (percent === null) {
      this.showError(`${MIN_PERCENT}~${MAX_PERCENT}% 사이의 정수를 입력하세요.`);
      return false;
    }
    const zoomChoice: ZoomChoice = { kind: 'custom', percent };
    this.callback({
      zoomChoice,
      arrangement: this.arrangement,
      pageMovement: this.pageMovement,
    });
    return true;
  }
}
