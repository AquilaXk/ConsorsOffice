// ConsorsOffice: 보안 ▸ 배포용 문서로 저장 대화상자 (PD-1117).
// Matches the reference dialog layout: 쓰기 암호 / 암호 확인 (5..44 chars), 선택 저장 (인쇄 제한, 복사 제한),
// minimum-length notice, and 취소 -> 저장 footer (저장 stays disabled until valid matching password is entered).
// The password is kept only in memory for the single export call and cleared immediately on dialog close.
import { ModalDialog } from '@/ui/dialog';
import { orderDialogFooterCancelFirst } from '../ui/dialog-footer.ts';
import type { CommandDef } from '@/command/types';

export const DISTRIBUTION_SAVE_DIALOG_COMMAND_ID = 'file:save-distribution-dialog';
export const DISTRIBUTION_PASSWORD_MIN_CHARS = 5;
export const DISTRIBUTION_PASSWORD_MAX_CHARS = 44;

export interface DistributionSaveChoice {
  readonly writePassword: string;
  readonly printProtect: boolean;
  readonly copyProtect: boolean;
}

/** Validates the write password pair; returns null when valid or a concise Korean error message. */
export function validateDistributionPasswordInput(password: string, confirm: string): string | null {
  const len = [...password].length;
  if (len < DISTRIBUTION_PASSWORD_MIN_CHARS) {
    return `암호는 ${DISTRIBUTION_PASSWORD_MIN_CHARS}자 이상 입력하세요.`;
  }
  if (len > DISTRIBUTION_PASSWORD_MAX_CHARS) {
    return `암호는 ${DISTRIBUTION_PASSWORD_MAX_CHARS}자 이하로 입력하세요.`;
  }
  if (/[\u0000-\u001f\u007f]/.test(password)) {
    return '암호에 제어 문자를 넣을 수 없습니다.';
  }
  if (password !== confirm) {
    return '암호와 암호 확인이 일치하지 않습니다.';
  }
  return null;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export class DistributionSaveDialog extends ModalDialog {
  private passwordInput!: HTMLInputElement;
  private confirmInput!: HTMLInputElement;
  private printProtectCheck!: HTMLInputElement;
  private copyProtectCheck!: HTMLInputElement;
  private errorEl!: HTMLParagraphElement;
  private resolve!: (choice: DistributionSaveChoice | null) => void;

  constructor() {
    super('배포용 문서로 저장', 400);
  }

  protected createBody(): HTMLElement {
    const body = el('div', 'hwp-dist-dialog');

    const fields = el('div', 'hwp-dist-fields');
    this.passwordInput = this.passwordRow(fields, 'hwp-dist-password', '쓰기 암호');
    this.confirmInput = this.passwordRow(fields, 'hwp-dist-confirm', '암호 확인');
    body.appendChild(fields);

    const optSection = el('div', 'hwp-dist-section');
    optSection.appendChild(el('div', 'hwp-section-rule-title', '선택 저장'));
    const checks = el('div', 'hwp-dist-checks');
    this.printProtectCheck = this.checkboxItem(checks, 'hwp-dist-print-protect', '인쇄 제한');
    this.copyProtectCheck = this.checkboxItem(checks, 'hwp-dist-copy-protect', '복사 제한');
    optSection.appendChild(checks);
    body.appendChild(optSection);

    body.appendChild(el('div', 'hwp-dist-divider'));
    body.appendChild(el('p', 'hwp-dist-notice', `암호는 ${DISTRIBUTION_PASSWORD_MIN_CHARS}자 이상 입력하세요.`));

    this.errorEl = el('p', 'hwp-dist-error');
    this.errorEl.setAttribute('role', 'alert');
    this.errorEl.hidden = true;
    body.appendChild(this.errorEl);

    const onEdit = () => this.syncPrimaryState();
    this.passwordInput.addEventListener('input', onEdit);
    this.confirmInput.addEventListener('input', onEdit);
    return body;
  }

  private passwordRow(parent: HTMLElement, id: string, label: string): HTMLInputElement {
    const row = el('div', 'dialog-row hwp-dist-row');
    const lbl = el('label', 'dialog-label', label);
    lbl.htmlFor = id;
    const input = el('input', 'dialog-input hwp-dist-input');
    input.id = id;
    input.type = 'password';
    input.autocomplete = 'off';
    input.maxLength = DISTRIBUTION_PASSWORD_MAX_CHARS + 1;
    input.setAttribute('aria-label', label);
    row.append(lbl, input);
    parent.appendChild(row);
    return input;
  }

  private checkboxItem(parent: HTMLElement, id: string, label: string): HTMLInputElement {
    const wrap = el('label', 'dialog-checkbox');
    const input = el('input');
    input.id = id;
    input.type = 'checkbox';
    wrap.append(input, el('span', undefined, label));
    parent.appendChild(wrap);
    return input;
  }

  private syncPrimaryState(): void {
    const primary = this.dialog?.querySelector<HTMLButtonElement>('.dialog-btn-primary');
    const pwd = this.passwordInput.value;
    const confirm = this.confirmInput.value;
    const err = validateDistributionPasswordInput(pwd, confirm);
    if (primary) primary.disabled = err !== null;
    if (pwd.length === 0 && confirm.length === 0) {
      this.errorEl.hidden = true;
      this.errorEl.textContent = '';
    } else if (err === null) {
      this.errorEl.hidden = true;
      this.errorEl.textContent = '';
    } else if (confirm.length > 0 || [...pwd].length > DISTRIBUTION_PASSWORD_MAX_CHARS || /[\u0000-\u001f\u007f]/.test(pwd)) {
      this.errorEl.textContent = err;
      this.errorEl.hidden = false;
    } else {
      this.errorEl.hidden = true;
      this.errorEl.textContent = '';
    }
  }

  protected onConfirm(): boolean {
    const err = validateDistributionPasswordInput(this.passwordInput.value, this.confirmInput.value);
    if (err !== null) {
      this.errorEl.textContent = err;
      this.errorEl.hidden = false;
      return false;
    }
    this.resolve({
      writePassword: this.passwordInput.value,
      printProtect: this.printProtectCheck.checked,
      copyProtect: this.copyProtectCheck.checked,
    });
    return true;
  }

  override hide(): void {
    if (this.passwordInput) this.passwordInput.value = '';
    if (this.confirmInput) this.confirmInput.value = '';
    this.resolve(null);
    super.hide();
  }

  showAsync(): Promise<DistributionSaveChoice | null> {
    return new Promise((resolve) => {
      let settled = false;
      this.resolve = (choice) => {
        if (!settled) {
          settled = true;
          resolve(choice);
        }
      };
      super.show();
      orderDialogFooterCancelFirst(this.dialog);
      const primary = this.dialog.querySelector<HTMLButtonElement>('.dialog-btn-primary');
      if (primary) {
        primary.textContent = '저장';
        primary.disabled = true;
      }
      this.dialog.setAttribute('role', 'dialog');
      this.dialog.setAttribute('aria-modal', 'true');
      requestAnimationFrame(() => this.passwordInput.focus());
    });
  }
}

export function showDistributionSaveDialog(): Promise<DistributionSaveChoice | null> {
  return new DistributionSaveDialog().showAsync();
}

export const distributionSaveDialogCommand: CommandDef = {
  id: DISTRIBUTION_SAVE_DIALOG_COMMAND_ID,
  label: '배포용 문서로 저장',
  opensDialog: true,
  canExecute: (ctx) => ctx.hasDocument,
  execute() {
    void showDistributionSaveDialog();
  },
};
