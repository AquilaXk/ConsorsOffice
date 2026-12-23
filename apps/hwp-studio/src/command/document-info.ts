// ConsorsOffice: 파일 > 문서 정보 (PD-564). Read-only summary of the open document from the engine's
// `getDocumentInfo()` (the reference editor has no dialog for it). The model and the field limits are
// in document-info-model.ts; the dialog uses the editor's own kit (`ModalDialog`, `.dialog-section`,
// `.dialog-row`, `.dialog-label`).
import { ModalDialog } from '@/ui/dialog';
import { showToast } from '@/ui/toast';
import type { CommandDef, CommandServices } from '@/command/types';
import {
  documentInfoRows,
  readDocumentInfo,
  type DocumentInfoSummary,
} from './document-info-model.ts';

export const DOCUMENT_INFO_COMMAND_ID = 'file:document-info';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export class DocumentInfoDialog extends ModalDialog {
  constructor(private readonly summary: DocumentInfoSummary) {
    super('문서 정보', 420);
  }

  protected createBody(): HTMLElement {
    const body = el('div');
    const section = el('div', 'dialog-section doc-info-section');
    for (const [label, value] of documentInfoRows(this.summary)) {
      const row = el('div', 'dialog-row');
      row.appendChild(el('span', 'dialog-label', label));
      row.appendChild(el('span', 'doc-info-value', value));
      section.appendChild(row);
    }
    body.appendChild(section);
    return body;
  }

  protected onConfirm(): boolean {
    return true;
  }
}

export const documentInfoCommand: CommandDef = {
  id: DOCUMENT_INFO_COMMAND_ID,
  label: '문서 정보',
  opensDialog: true,
  canExecute: (ctx) => ctx.hasDocument,
  execute(services) {
    if (!services.wasm) return;
    try {
      new DocumentInfoDialog(readDocumentInfo(services.wasm)).show();
    } catch (err) {
      console.warn('[file:document-info] 문서 정보를 읽지 못했습니다:', err);
      showToast({ message: '문서 정보를 읽을 수 없습니다.' });
    }
  },
};
