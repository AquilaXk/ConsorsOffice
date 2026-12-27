import type { CommandServices } from '@/command/types';
import {
  clearHistory,
  deleteHistorySnapshot,
  listHistoryMeta,
  saveHistoryIrSnapshot,
} from '@/history/idb-store';
import type { DocHistoryEntryMeta } from '@/history/types';

export class HistoryDialog {
  private readonly services: CommandServices;
  private _open = false;
  private wrap!: HTMLDivElement;
  private labelInput!: HTMLInputElement;
  private listEl!: HTMLUListElement;
  private statusEl!: HTMLSpanElement;
  private entries: DocHistoryEntryMeta[] = [];

  constructor(services: CommandServices) {
    this.services = services;
  }

  isOpen(): boolean {
    return this._open;
  }

  show(): void {
    if (this._open) return;
    this._open = true;
    this.build();
    document.body.appendChild(this.wrap);
    void this.refreshList();
  }

  hide(): void {
    this._open = false;
    this.wrap?.remove();
  }

  private build(): void {
    this.wrap = document.createElement('div');
    this.wrap.className = 'compare-dialog history-dialog';

    const title = document.createElement('div');
    title.className = 'compare-dialog-title';
    const titleSpan = document.createElement('span');
    titleSpan.textContent = '문서 이력 관리';
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'dialog-close';
    close.textContent = '\u00D7';
    close.addEventListener('click', () => this.hide());
    title.append(titleSpan, close);
    this.wrap.appendChild(title);

    const body = document.createElement('div');
    body.className = 'compare-dialog-body';

    const row = document.createElement('div');
    row.className = 'dialog-row';
    this.labelInput = document.createElement('input');
    this.labelInput.type = 'text';
    this.labelInput.className = 'dialog-input';
    this.labelInput.placeholder = '스냅샷 이름';
    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'dialog-btn dialog-btn-primary';
    saveBtn.textContent = '저장';
    saveBtn.addEventListener('click', () => void this.handleSave());
    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'dialog-btn';
    clearBtn.textContent = '전체 삭제';
    clearBtn.addEventListener('click', () => void this.handleClear());
    row.append(this.labelInput, saveBtn, clearBtn);

    this.statusEl = document.createElement('span');
    this.statusEl.className = 'history-status';

    this.listEl = document.createElement('ul');
    this.listEl.className = 'history-list';

    body.append(row, this.statusEl, this.listEl);
    this.wrap.appendChild(body);
  }

  private async refreshList(): Promise<void> {
    this.entries = await listHistoryMeta();
    this.listEl.replaceChildren();
    this.statusEl.textContent = this.entries.length > 0 ? `저장된 이력 ${this.entries.length}건` : '저장된 이력이 없습니다.';
    for (const entry of this.entries) {
      const li = document.createElement('li');
      const label = document.createElement('span');
      label.textContent = `${entry.label} (${new Date(entry.createdAt).toLocaleString('ko-KR')})`;
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'dialog-btn';
      del.textContent = '삭제';
      del.addEventListener('click', async () => {
        await deleteHistorySnapshot(entry.id);
        await this.refreshList();
      });
      li.append(label, del);
      this.listEl.appendChild(li);
    }
  }

  private async handleSave(): Promise<void> {
    if (this.services.wasm.pageCount === 0) return;
    const info = this.services.wasm.getDocumentInfo();
    await saveHistoryIrSnapshot(
      this.labelInput.value,
      this.services.wasm.fileName,
      { fileName: this.services.wasm.fileName, pageCount: info.pageCount, savedAt: Date.now() },
    );
    this.labelInput.value = '';
    await this.refreshList();
  }

  private async handleClear(): Promise<void> {
    await clearHistory();
    await this.refreshList();
  }
}
