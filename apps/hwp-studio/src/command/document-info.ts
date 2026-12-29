// ConsorsOffice: 파일 > 문서 정보 (PD-564, PD-1117). Shows the document summary (제목·작성자·주제·키워드)
// as editable fields and the engine's read-only counts and fonts. Saving writes the summary through the
// session (`setDocumentSummary`) so HWP5 SummaryInformation and HWPX metadata carry it back on save.
import { ModalDialog } from '@/ui/dialog';
import { showToast } from '@/ui/toast';
import { orderDialogFooterCancelFirst } from '../ui/dialog-footer.ts';
import type { CommandDef, CommandServices } from '@/command/types';
import {
  documentInfoRows,
  readDocumentInfo,
  readDocumentSummary,
  validateDocumentSummary,
  DOCUMENT_INFO_MAX_FIELD,
  type DocumentInfoSummary,
  type DocumentSummaryFields,
} from './document-info-model.ts';

export const DOCUMENT_INFO_COMMAND_ID = 'file:document-info';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export class DocumentInfoDialog extends ModalDialog {
  private inputs: Partial<Record<keyof DocumentSummaryFields, HTMLInputElement>> = {};
  private saving = false;

  constructor(private readonly summary: DocumentInfoSummary, private readonly services: CommandServices) {
    super('문서 정보', 420);
  }

  protected createBody(): HTMLElement {
    const body = el('div');
    const meta = el('div', 'dialog-section doc-info-section doc-info-meta');
    const fields: Array<[keyof DocumentSummaryFields, string]> = [
      ['title', '제목'], ['author', '작성자'], ['subject', '주제'], ['keywords', '키워드'],
    ];
    for (const [key, label] of fields) {
      const row = el('div', 'dialog-row');
      const id = `doc-info-${key}`;
      const labelEl = el('label', 'dialog-label', label);
      labelEl.htmlFor = id;
      row.appendChild(labelEl);
      const input = el('input', 'dialog-input doc-info-input');
      input.id = id;
      input.type = 'text';
      input.maxLength = DOCUMENT_INFO_MAX_FIELD;
      input.value = this.summary[key];
      input.setAttribute('aria-label', label);
      this.inputs[key] = input;
      row.appendChild(input);
      meta.appendChild(row);
    }
    body.appendChild(meta);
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

  override show(): void {
    super.show();
    orderDialogFooterCancelFirst(this.dialog);
  }

  protected onConfirm(): boolean {
    if (this.saving) return false;
    const raw: DocumentSummaryFields = {
      title: this.inputs.title?.value ?? '',
      author: this.inputs.author?.value ?? '',
      subject: this.inputs.subject?.value ?? '',
      keywords: this.inputs.keywords?.value ?? '',
    };
    const valid = validateDocumentSummary(raw);
    if (typeof valid === 'string') {
      showToast({ message: valid });
      return false;
    }
    const engine = this.services.wasm;
    if (!engine || typeof engine.setDocumentSummary !== 'function') {
      showToast({ message: '문서 정보를 저장할 수 없습니다.' });
      return false;
    }
    this.saving = true;
    void engine.setDocumentSummary(valid).then(() => {
      this.services.eventBus.emit('document-mutated');
      showToast({ message: '문서 정보를 저장했습니다.' });
      this.hide();
    }).catch((err) => {
      console.warn('[file:document-info] 문서 정보를 저장하지 못했습니다:', err);
      showToast({ message: '문서 정보를 저장하지 못했습니다.' });
    }).finally(() => {
      this.saving = false;
    });
    return false;
  }
}

export const documentInfoCommand: CommandDef = {
  id: DOCUMENT_INFO_COMMAND_ID,
  label: '문서 정보',
  opensDialog: true,
  canExecute: (ctx) => ctx.hasDocument,
  execute(services) {
    if (!services.wasm) return;
    void (async () => {
      try {
        const summary = readDocumentInfo(services.wasm);
        const fields = await readDocumentSummary(services.wasm);
        new DocumentInfoDialog({ ...summary, ...fields }, services).show();
      } catch (err) {
        console.warn('[file:document-info] 문서 정보를 읽지 못했습니다:', err);
        showToast({ message: '문서 정보를 읽을 수 없습니다.' });
      }
    })();
  },
};
