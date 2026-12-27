// ConsorsOffice: 새 번호로 시작 dialog (layout reference PD-609). The reference window is 230×202
// (content 230×170) with the 번호 종류 heading and rule, the 쪽 번호 radio, 시작 번호: label with
// an 89×24 number box and a stacked stepper beside it, and 취소→확인 50×24 at the bottom.
import { ModalDialog } from '@/ui/dialog';
import type { EventBus } from '@/core/event-bus';
import type { CommandServices } from '@/command/types';
import type { WasmBridge } from '@/core/wasm-bridge';
import { parsePageNumberStart } from '../command/page-number-model.ts';
import { applyThroughRouter } from '@/ui/dialog-apply';

import { t } from '@/i18n/index.ts';

const MIN_NUMBER = 1;
const MAX_NUMBER = 65535;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export class NewNumberDialog extends ModalDialog {
  private wasm: WasmBridge;
  private eventBus: EventBus;
  private cursorPos: { sec: number; para: number; offset: number };
  private numInput!: HTMLInputElement;
  private stepButtons: HTMLButtonElement[] = [];

  constructor(wasm: WasmBridge, eventBus: EventBus, pos: { sec: number; para: number; offset: number }, private services?: CommandServices) {
    super(t('dialog.newNumber.title'), 230);
    this.wasm = wasm;
    this.eventBus = eventBus;
    this.cursorPos = pos;
  }

  override show(): void {
    super.show();
    this.dialog.classList.add('hwp-new-number-dialog');
    const footer = this.dialog.querySelector('.dialog-footer');
    const confirm = footer?.querySelector('.dialog-btn-primary');
    const cancel = footer?.querySelector('.dialog-btn:not(.dialog-btn-primary)');
    if (footer && confirm && cancel && confirm.compareDocumentPosition(cancel) & Node.DOCUMENT_POSITION_FOLLOWING) {
      footer.insertBefore(cancel, confirm);
    }
    setTimeout(() => {
      this.numInput.focus();
      this.numInput.select();
    }, 50);
  }

  protected createBody(): HTMLElement {
    const body = el('div', 'hwp-nn-body');

    body.appendChild(el('span', 'hwp-nn-heading', '번호 종류'));
    body.appendChild(el('span', 'hwp-nn-rule'));

    const kind = el('label', 'hwp-nn-kind');
    const radio = el('input');
    radio.type = 'radio';
    radio.name = 'new-number-kind';
    radio.value = 'page';
    radio.checked = true;
    kind.append(radio, el('span', undefined, '쪽 번호'));
    body.appendChild(kind);

    const label = el('label', 'hwp-nn-label', '시작 번호:');
    label.htmlFor = 'hwp-new-number-value';
    body.appendChild(label);

    const field = el('div', 'hwp-nn-field');
    this.numInput = el('input', 'dialog-input hwp-nn-input');
    this.numInput.id = 'hwp-new-number-value';
    this.numInput.type = 'number';
    this.numInput.min = String(MIN_NUMBER);
    this.numInput.max = String(MAX_NUMBER);
    this.numInput.step = '1';
    this.numInput.value = '1';
    field.appendChild(this.numInput);

    const stepper = el('span', 'hwp-stepper hwp-nn-stepper');
    const up = el('button', 'hwp-step hwp-step-up');
    up.type = 'button';
    up.setAttribute('aria-label', '값 올리기');
    const down = el('button', 'hwp-step hwp-step-down');
    down.type = 'button';
    down.setAttribute('aria-label', '값 내리기');
    up.addEventListener('click', () => this.bump(1));
    down.addEventListener('click', () => this.bump(-1));
    this.stepButtons = [up, down];
    stepper.append(up, down);
    field.appendChild(stepper);
    body.appendChild(field);

    this.numInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        const confirm = this.dialog.querySelector('.dialog-btn-primary') as HTMLButtonElement | null;
        confirm?.click();
      }
    });
    return body;
  }

  private bump(sign: number): void {
    const base = parsePageNumberStart(this.numInput.value) ?? MIN_NUMBER;
    const next = Math.max(MIN_NUMBER, Math.min(MAX_NUMBER, base + sign));
    this.numInput.value = String(next);
    this.numInput.dispatchEvent(new Event('input', { bubbles: true }));
    this.numInput.dispatchEvent(new Event('change', { bubbles: true }));
  }

  protected onConfirm(): boolean {
    const num = parsePageNumberStart(this.numInput.value);
    if (num === null) return false;
    // [새 번호 이관] snapshot 으로 라우팅(#2077 동형). services 미주입 시 직접 적용 fallback.
    const apply = () => this.wasm.insertNewNumber(
      this.cursorPos.sec, this.cursorPos.para, this.cursorPos.offset, num,
    );
    return applyThroughRouter({
      services: this.services,
      label: 'NewNumberDialog',
      operationType: 'insertNewNumber',
      operation: (ih) => { apply(); return ih.getCursorPosition(); },
      fallback: () => { apply(); this.eventBus.emit('document-changed'); },
    });
  }
}
