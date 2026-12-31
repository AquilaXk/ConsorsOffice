import type { CommandServices } from '@/command/types';
import {
  clearHistory,
  deleteHistorySnapshot,
  listHistoryMeta,
  saveHistoryIrSnapshot,
} from '@/history/idb-store';
import type { DocHistoryEntryMeta } from '@/history/types';
import { ModalDialog } from './dialog';

/** 문서 이력 관리 모달 — 저장한 스냅샷 이름을 입력하고 목록을 관리한다. */
export class HistoryDialog extends ModalDialog {
  private readonly services: CommandServices;
  private _open = false;
  private labelInput!: HTMLInputElement;
  private listEl!: HTMLUListElement;
  private statusEl!: HTMLParagraphElement;
  private entries: DocHistoryEntryMeta[] = [];

  constructor(services: CommandServices) {
    super('문서 이력 관리', 480);
    this.services = services;
  }

  isOpen(): boolean {
    return this._open;
  }

  protected createBody(): HTMLElement {
    const body = document.createElement('div');
    body.className = 'dialog-body history-body';

    const row = document.createElement('div');
    row.className = 'dialog-row history-save-row';
    const label = document.createElement('label');
    label.className = 'dialog-label';
    label.htmlFor = 'history-snapshot-label';
    label.textContent = '스냅샷 이름';
    this.labelInput = document.createElement('input');
    this.labelInput.type = 'text';
    this.labelInput.id = 'history-snapshot-label';
    this.labelInput.className = 'dialog-input';
    this.labelInput.placeholder = '스냅샷 이름';
    this.labelInput.style.width = 'var(--control-width-xl)';
    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'dialog-btn';
    clearBtn.textContent = '전체 삭제';
    clearBtn.dataset.buttonWidth = 'md';
    clearBtn.addEventListener('click', () => void this.handleClear());
    row.append(label, this.labelInput, clearBtn);

    this.statusEl = document.createElement('p');
    this.statusEl.className = 'history-status';

    this.listEl = document.createElement('ul');
    this.listEl.className = 'history-list';

    body.append(row, this.statusEl, this.listEl);
    return body;
  }

  protected onConfirm(): void | boolean {
    void this.handleSave();
    return false;
  }

  override show(): void {
    if (this._open) {
      this.labelInput?.focus();
      return;
    }
    this._open = true;
    super.show();
    this.dialog.classList.add('history-dialog');
    const footerButtons = this.dialog.querySelectorAll<HTMLButtonElement>('.dialog-footer .dialog-btn');
    for (const button of footerButtons) button.dataset.buttonWidth = 'md';
    const confirm = this.dialog.querySelector<HTMLButtonElement>('.dialog-btn-primary');
    if (confirm) confirm.textContent = '저장';
    void this.refreshList();
    this.labelInput.focus();
  }

  override hide(): void {
    this._open = false;
    super.hide();
  }

  private async refreshList(): Promise<void> {
    try {
      this.entries = await listHistoryMeta();
    } catch {
      this.entries = [];
    }
    this.listEl.replaceChildren();
    this.statusEl.textContent = this.entries.length > 0 ? `저장된 이력 ${this.entries.length}건` : '저장된 이력이 없습니다.';
    for (const entry of this.entries) {
      const li = document.createElement('li');
      li.className = 'history-item';
      const label = document.createElement('span');
      label.className = 'history-item-label';
      label.textContent = `${entry.label} (${new Date(entry.createdAt).toLocaleString('ko-KR')})`;
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'dialog-btn';
      del.textContent = '삭제';
      del.dataset.buttonWidth = 'sm';
      del.addEventListener('click', async () => {
        await deleteHistorySnapshot(entry.id);
        await this.refreshList();
      });
      li.append(label, del);
      this.listEl.appendChild(li);
    }
  }

  private async handleSave(): Promise<void> {
    if (!this.services?.wasm || this.services.wasm.pageCount === 0) return;
    try {
      const info = this.services.wasm.getDocumentInfo();
      await saveHistoryIrSnapshot(
        this.labelInput.value,
        this.services.wasm.fileName,
        { fileName: this.services.wasm.fileName, pageCount: info.pageCount, savedAt: Date.now() },
      );
      this.labelInput.value = '';
      await this.refreshList();
    } catch {
      this.statusEl.textContent = '이력을 저장하지 못했습니다.';
    }
  }

  private async handleClear(): Promise<void> {
    try {
      await clearHistory();
    } catch {
      /* 저장소를 쓸 수 없으면 빈 목록으로 둔다. */
    }
    await this.refreshList();
  }
}
