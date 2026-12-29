// ConsorsOffice: 도구 > 개인 정보 보호·문서 보안 설정 (PD-1114). The official 보안 menu has 개인 정보 보호 (찾아서 보호,
// 보호 문자) and 문서 보안 설정 (높음/낮음); our tool menu carries them in the HWP editor. The engine scans threats and
// PII through scanThreats and applies RedactPii / SanitizeDocument through runHwpctlAction. The document security level is
// persisted in user settings; 높음 sanitizes the current document (hidden text, scripts, OLE, metadata) on 설정.
import { ModalDialog } from '@/ui/dialog';
import { orderDialogFooterCancelFirst } from '../ui/dialog-footer';
import { showToast } from '@/ui/toast';
import { userSettings, type SecurityLevel } from '@/core/user-settings';
import type { CommandDef, CommandServices } from '@/command/types';
import { isRecord } from '@/core/wasm-boundary';

export const PRIVACY_PROTECTION_COMMAND_ID = 'tool:privacy-protection';
export const DOCUMENT_SECURITY_COMMAND_ID = 'tool:document-security';

const REPLACEMENT_MAX = 16;

function cleanReplacement(value: string): string | null {
  const text = value.trim();
  if (!text || text.length > REPLACEMENT_MAX || /[\u0000-\u001f\u007f]/.test(text)) return null;
  return text;
}

function describePii(item: unknown): string {
  if (!isRecord(item)) return '개인 정보';
  const kind = typeof item.kind === 'string' ? item.kind : '개인 정보';
  const preview = typeof item.maskedPreview === 'string' ? item.maskedPreview : '';
  const location = typeof item.location === 'string' ? item.location : '';
  return [kind, preview, location].filter(Boolean).join(' · ');
}

function describeFinding(item: unknown): string {
  if (!isRecord(item)) return '위험 요소';
  const severity = typeof item.severity === 'string' ? item.severity : '';
  const description = typeof item.description === 'string' ? item.description : '';
  const location = typeof item.location === 'string' ? item.location : '';
  return [severity, description, location].filter(Boolean).join(' · ');
}

function section(title: string): { root: HTMLElement; body: HTMLElement } {
  const root = document.createElement('div');
  root.className = 'dialog-section';
  const heading = document.createElement('div');
  heading.className = 'dialog-section-title';
  heading.textContent = title;
  root.appendChild(heading);
  const body = document.createElement('div');
  root.appendChild(body);
  return { root, body };
}

export class PrivacyProtectionDialog extends ModalDialog {
  private replacementInput!: HTMLInputElement;
  private status!: HTMLElement;
  private list!: HTMLElement;
  private scanned = false;

  constructor(private readonly services: CommandServices) {
    super('개인 정보 보호', 380);
  }

  override show(): void {
    super.show();
    orderDialogFooterCancelFirst(this.dialog);
  }

  protected createBody(): HTMLElement {
    const body = document.createElement('div');
    body.className = 'hwp-security-dialog';

    const replacement = section('보호 문자');
    const row = document.createElement('div');
    row.className = 'dialog-row';
    const label = document.createElement('label');
    label.className = 'dialog-label';
    label.textContent = '보호 문자';
    this.replacementInput = document.createElement('input');
    this.replacementInput.className = 'dialog-input';
    this.replacementInput.type = 'text';
    this.replacementInput.value = '*';
    this.replacementInput.maxLength = REPLACEMENT_MAX;
    label.htmlFor = 'hwp-privacy-replacement';
    this.replacementInput.id = 'hwp-privacy-replacement';
    row.append(label, this.replacementInput);
    replacement.body.appendChild(row);
    body.appendChild(replacement.root);

    const found = section('개인 정보 찾기');
    this.status = document.createElement('div');
    this.status.textContent = '검사 중…';
    this.list = document.createElement('div');
    found.body.append(this.status, this.list);
    body.appendChild(found.root);

    queueMicrotask(() => void this.loadReport());
    return body;
  }

  private async loadReport(): Promise<void> {
    if (this.scanned) return;
    this.scanned = true;
    try {
      const report = await this.services.wasm.scanThreats();
      const matches = report.piiMatches;
      this.status.textContent = matches.length > 0 ? `개인 정보 ${matches.length}건` : '감지된 개인 정보 없음';
      this.list.replaceChildren();
      for (const item of matches.slice(0, 20)) {
        const line = document.createElement('div');
        line.textContent = describePii(item);
        this.list.appendChild(line);
      }
    } catch {
      this.status.textContent = '문서를 검사할 수 없습니다.';
    }
  }

  protected onConfirm(): void | boolean {
    const replacement = cleanReplacement(this.replacementInput.value);
    if (replacement === null) {
      showToast('보호 문자를 확인해 주세요.');
      return false;
    }
    void this.redact(replacement);
  }

  private async redact(replacement: string): Promise<void> {
    try {
      const params = JSON.stringify({ set_id: 'RedactPii', items: { Replacement: replacement } });
      const changed = await this.services.wasm.runHwpctlAction('RedactPii', params);
      showToast(changed ? '개인 정보를 보호했습니다.' : '바꿀 개인 정보가 없습니다.');
      this.services.eventBus.emit('document-view-changed');
    } catch {
      showToast('개인 정보를 보호하지 못했습니다.');
    }
  }
}

export class DocumentSecurityDialog extends ModalDialog {
  private level: SecurityLevel;
  private status!: HTMLElement;
  private details!: HTMLElement;
  private scanned = false;

  constructor(private readonly services: CommandServices) {
    super('문서 보안 설정', 380);
    this.level = userSettings.getSecuritySettings().level;
  }

  override show(): void {
    super.show();
    orderDialogFooterCancelFirst(this.dialog);
  }

  protected createBody(): HTMLElement {
    const body = document.createElement('div');
    body.className = 'hwp-security-dialog';

    const levelSection = section('보안 수준');
    const row = document.createElement('div');
    row.className = 'dialog-row';
    const label = document.createElement('span');
    label.className = 'dialog-label';
    label.textContent = '보안 수준';
    const group = document.createElement('div');
    group.className = 'dialog-radio-group';
    const choices: readonly (readonly [SecurityLevel, string])[] = [
      ['high', '높음'],
      ['low', '낮음(권장하지 않음)'],
    ];
    for (const [value, text] of choices) {
      const choice = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = 'hwp-security-level';
      input.value = value;
      input.checked = value === this.level;
      input.addEventListener('change', () => {
        if (input.checked) this.level = value;
      });
      choice.append(input, document.createTextNode(text));
      group.appendChild(choice);
    }
    row.append(label, group);
    levelSection.body.appendChild(row);
    body.appendChild(levelSection.root);

    const scanSection = section('문서 검사');
    this.status = document.createElement('div');
    this.status.textContent = '검사 중…';
    this.details = document.createElement('div');
    scanSection.body.append(this.status, this.details);
    body.appendChild(scanSection.root);

    queueMicrotask(() => void this.loadReport());
    return body;
  }

  private async loadReport(): Promise<void> {
    if (this.scanned) return;
    this.scanned = true;
    try {
      const report = await this.services.wasm.scanThreats();
      this.status.textContent = `위험 ${report.threatCount}건 · 개인 정보 ${report.piiMatches.length}건 · 위험 점수 ${report.riskScore}`;
      this.details.replaceChildren();
      for (const item of report.findings.slice(0, 10)) {
        const line = document.createElement('div');
        line.textContent = describeFinding(item);
        this.details.appendChild(line);
      }
    } catch {
      this.status.textContent = '문서를 검사할 수 없습니다.';
    }
  }

  protected onConfirm(): void {
    userSettings.setSecurityLevel(this.level);
    void this.applyLevel();
  }

  private async applyLevel(): Promise<void> {
    if (this.level !== 'high') {
      showToast('문서 보안 수준을 저장했습니다.');
      return;
    }
    try {
      const params = JSON.stringify({
        set_id: 'SanitizeDocument',
        items: { Deep: true, StripMetadata: true, ClearFields: false, StripHeadersFooters: false },
      });
      const changed = await this.services.wasm.runHwpctlAction('SanitizeDocument', params);
      showToast(changed ? '문서에서 숨은 설명과 위험 요소를 정리했습니다.' : '정리할 위험 요소가 없습니다.');
      this.services.eventBus.emit('document-view-changed');
    } catch {
      showToast('문서 보안 설정을 적용하지 못했습니다.');
    }
  }
}

export const privacyProtectionCommand: CommandDef = {
  id: PRIVACY_PROTECTION_COMMAND_ID,
  opensDialog: true,
  label: '개인 정보 보호',
  canExecute: (ctx) => ctx.hasDocument,
  execute(services) {
    new PrivacyProtectionDialog(services).show();
  },
};

export const documentSecurityCommand: CommandDef = {
  id: DOCUMENT_SECURITY_COMMAND_ID,
  opensDialog: true,
  label: '문서 보안 설정',
  canExecute: (ctx) => ctx.hasDocument,
  execute(services) {
    new DocumentSecurityDialog(services).show();
  },
};
