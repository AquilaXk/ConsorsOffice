// ConsorsOffice: 보안 ▸ 배포용 문서로 저장 대화상자 (PD-1117).
// Exposes only the supported /ViewText license flags (인쇄 제한, 복사 제한) with 취소 -> 저장 footer.
// Write-password inputs are intentionally omitted until the serializer supports encrypted distribution passwords.
import { ModalDialog } from '@/ui/dialog';
import { orderDialogFooterCancelFirst } from '../ui/dialog-footer.ts';
import type { CommandDef } from '@/command/types';

export const DISTRIBUTION_SAVE_DIALOG_COMMAND_ID = 'file:save-distribution-dialog';

export interface DistributionSaveChoice {
  readonly printProtect: boolean;
  readonly copyProtect: boolean;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export class DistributionSaveDialog extends ModalDialog {
  private printProtectCheck!: HTMLInputElement;
  private copyProtectCheck!: HTMLInputElement;
  private resolve!: (choice: DistributionSaveChoice | null) => void;

  constructor() {
    super('배포용 문서로 저장', 400);
  }

  protected createBody(): HTMLElement {
    const body = el('div', 'hwp-dist-dialog');

    const optSection = el('div', 'hwp-dist-section');
    optSection.appendChild(el('div', 'hwp-section-rule-title', '선택 저장'));
    const checks = el('div', 'hwp-dist-checks');
    this.printProtectCheck = this.checkboxItem(checks, 'hwp-dist-print-protect', '인쇄 제한');
    this.copyProtectCheck = this.checkboxItem(checks, 'hwp-dist-copy-protect', '복사 제한');
    optSection.appendChild(checks);
    body.appendChild(optSection);

    return body;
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

  protected onConfirm(): boolean {
    this.resolve({
      printProtect: this.printProtectCheck.checked,
      copyProtect: this.copyProtectCheck.checked,
    });
    return true;
  }

  override hide(): void {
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
        primary.disabled = false;
      }
      this.dialog.setAttribute('role', 'dialog');
      this.dialog.setAttribute('aria-modal', 'true');
      requestAnimationFrame(() => this.printProtectCheck.focus());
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
