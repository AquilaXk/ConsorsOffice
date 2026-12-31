// HWP memo window dialog (list, location move, editing, deletion).
// Uses the editor's modal kit; footer order is 취소 → 확인.
import { ModalDialog } from '@/ui/dialog';
import type { CommandServices } from '@/command/types';
import type { HyperlinkTarget } from '@/core/hyperlink';
import type { MemoInfo } from '@/core/memo-editor';
import { formatMemoDate } from '@/core/memo-editor';
import type { MemoController } from './memo-controller.ts';
import { isRecord, parseWasmJson } from '../core/wasm-boundary.ts';

export interface MemoInsertion {
  target: HyperlinkTarget;
  start: number;
  end: number;
}

export interface MemoDialogOptions {
  initialId?: number | null;
  insertion?: MemoInsertion | null;
  viewList?: boolean;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function parseMemoResult(raw: string): { ok: boolean; id?: number; message?: string } {
  try {
    const parsed = parseWasmJson(raw, isRecord, 'memoResult', 4096);
    return {
      ok: parsed.ok === true,
      id: typeof parsed.id === 'number' ? parsed.id : undefined,
      message: typeof parsed.message === 'string' ? parsed.message : undefined,
    };
  } catch {
    return { ok: false, message: '메모를 변경하지 못했습니다.' };
  }
}

export class HwpMemoDialog extends ModalDialog {
  private list!: HTMLDivElement;
  private authorInput!: HTMLInputElement;
  private textInput!: HTMLTextAreaElement;
  private location!: HTMLDivElement;
  private error!: HTMLParagraphElement;
  private deleteButton!: HTMLButtonElement;
  private goToButton!: HTMLButtonElement;
  private confirmButton: HTMLButtonElement | null = null;
  private options = new Map<number | null, HTMLButtonElement>();
  private selected: number | null = null;
  private memos: MemoInfo[] = [];
  private readonly insertion: MemoInsertion | null;

  constructor(
    private readonly services: CommandServices,
    private readonly controller: MemoController,
    private readonly options_: MemoDialogOptions = {},
  ) {
    super('메모', 560);
    this.insertion = options_.insertion ?? null;
  }

  override show(): void {
    super.show();
    this.dialog.classList.add('hwp-memo-dialog');
    this.dialog.setAttribute('role', 'dialog');
    this.dialog.setAttribute('aria-modal', 'true');
    this.dialog.setAttribute('aria-label', '메모');
    const footer = this.dialog.querySelector('.dialog-footer');
    const confirm = footer?.querySelector<HTMLButtonElement>('.dialog-btn-primary');
    const cancel = footer?.querySelector<HTMLButtonElement>('.dialog-btn:not(.dialog-btn-primary)');
    if (footer && confirm && cancel) {
      confirm.textContent = '확인';
      cancel.textContent = '취소';
      if (confirm.compareDocumentPosition(cancel) & Node.DOCUMENT_POSITION_FOLLOWING) {
        footer.insertBefore(cancel, confirm);
      }
    }
    this.confirmButton = confirm ?? null;
    this.dialog.querySelector('.dialog-close')?.setAttribute('aria-label', '닫기');
    this.refresh(this.options_.initialId ?? null);
    setTimeout(() => {
      if (this.selected === null && this.insertion) {
        this.authorInput.focus();
      } else {
        this.textInput.focus();
      }
    }, 30);
  }

  protected createBody(): HTMLElement {
    const body = el('div', 'hwp-memo-body');
    const layout = el('div', 'hwp-memo-layout');
    this.list = el('div', 'memo-dialog-list');
    this.list.setAttribute('role', 'listbox');
    this.list.setAttribute('aria-label', '문서의 메모');
    const form = el('div', 'hwp-memo-form');

    this.location = el('div', 'memo-dialog-location hwp-memo-location');
    const authorLabel = el('label', 'dialog-label hwp-memo-label', '작성자');
    authorLabel.htmlFor = 'hwp-memo-author';
    this.authorInput = el('input', 'dialog-input hwp-memo-input');
    this.authorInput.id = 'hwp-memo-author';
    this.authorInput.maxLength = 256;
    this.authorInput.autocomplete = 'off';
    const textLabel = el('label', 'dialog-label hwp-memo-label', '메모 내용');
    textLabel.htmlFor = 'hwp-memo-text';
    this.textInput = el('textarea', 'dialog-textarea hwp-memo-textarea');
    this.textInput.id = 'hwp-memo-text';
    this.textInput.maxLength = 100000;
    this.textInput.rows = 7;

    const actions = el('div', 'hwp-memo-actions');
    this.goToButton = el('button', 'dialog-btn hwp-memo-action', '메모 위치로 이동');
    this.goToButton.type = 'button';
    this.goToButton.dataset.buttonWidth = 'lg';
    this.goToButton.addEventListener('click', () => this.goToSelected());
    this.deleteButton = el('button', 'dialog-btn hwp-memo-action', '메모 지우기');
    this.deleteButton.type = 'button';
    this.deleteButton.dataset.buttonWidth = 'md';
    this.deleteButton.addEventListener('click', () => this.deleteSelected());
    actions.append(this.goToButton, this.deleteButton);

    this.error = el('p', 'hwp-memo-error');
    this.error.setAttribute('role', 'alert');

    const authorField = el('div', 'hwp-memo-field');
    authorField.append(authorLabel, this.authorInput);
    const textField = el('div', 'hwp-memo-field');
    textField.append(textLabel, this.textInput);
    form.append(
      authorField,
      textField,
      this.location,
      actions,
      this.error,
    );
    layout.append(this.list, form);
    body.appendChild(layout);
    this.refresh(this.options_.initialId ?? null);
    return body;
  }

  private refresh(preferred: number | null = null): void {
    this.memos = this.services.wasm.getMemos();
    this.list.replaceChildren();
    this.options.clear();
    const fresh = this.appendOption(null, '새 메모');
    fresh.disabled = !this.insertion;
    for (const memo of this.memos) {
      const option = this.appendOption(memo.id, memo.text.trim() || '내용 없음');
      const meta = el('span', 'memo-list-meta');
      const parts = [
        memo.author.trim() || '작성자 없음',
        formatMemoDate(memo.date),
        `${memo.page + 1}쪽`,
        memo.path && memo.path.length > 0 ? '표 셀' : '본문',
      ].filter(Boolean);
      meta.textContent = parts.join(' · ');
      option.appendChild(meta);
    }
    const fallback = preferred !== null && this.memos.some((m) => m.id === preferred)
      ? preferred
      : (this.options_.viewList && this.memos.length > 0
        ? this.memos[0].id
        : (this.insertion ? null : (this.memos[0]?.id ?? null)));
    this.select(fallback);
  }

  private appendOption(id: number | null, text: string): HTMLButtonElement {
    const option = el('button', 'hwp-memo-option');
    option.type = 'button';
    option.setAttribute('role', 'option');
    option.dataset.memoChoice = id === null ? '' : String(id);
    option.appendChild(el('span', 'memo-list-preview', text));
    option.addEventListener('click', () => this.select(id));
    this.options.set(id, option);
    this.list.appendChild(option);
    return option;
  }

  private select(id: number | null): void {
    this.selected = id;
    const memo = this.memos.find((item) => item.id === id) ?? null;
    for (const [choice, option] of this.options) {
      const active = choice === id && !option.disabled;
      option.setAttribute('aria-selected', String(active));
      option.classList.toggle('is-active', active);
    }
    this.authorInput.value = memo?.author ?? '';
    this.authorInput.disabled = Boolean(memo) || !this.insertion;
    this.textInput.value = memo?.text ?? '';
    this.textInput.disabled = Boolean(memo) && !memo.editable;
    this.textInput.readOnly = Boolean(memo) && !memo.editable;
    this.deleteButton.disabled = !memo?.editable;
    this.goToButton.disabled = !memo;
    this.location.textContent = memo
      ? `${memo.author.trim() || '작성자 없음'}${formatMemoDate(memo.date) ? ` · ${formatMemoDate(memo.date)}` : ''} · ${memo.page + 1}쪽 · ${memo.path && memo.path.length > 0 ? '표 셀' : '본문'}`
      : (this.insertion ? `본문 문단 ${this.insertion.target.para + 1}` : '');
    this.error.textContent = memo && !memo.editable ? '이 메모는 현재 편집할 수 없습니다.' : '';
    if (this.confirmButton) {
      this.confirmButton.disabled = !memo && !this.insertion;
    }
  }

  private runOperation(operationType: string, work: () => number | undefined): boolean {
    const ih = this.services.getInputHandler();
    const execute = () => {
      try {
        const result = work();
        this.error.textContent = '';
        if (result !== undefined) this.controller.select(result);
        return true;
      } catch (error) {
        this.error.textContent = error instanceof Error ? error.message : '메모를 변경하지 못했습니다.';
        return false;
      }
    };
    if (!ih) return execute();
    let ok = false;
    const cursor = ih.getCursorPosition();
    ih.executeOperation({
      kind: 'snapshot',
      operationType,
      selectionBefore: null,
      operation: () => {
        ok = execute();
        return cursor;
      },
    });
    return ok;
  }

  private goToSelected(): void {
    const memo = this.memos.find((item) => item.id === this.selected);
    if (!memo) return;
    if (this.controller.focusMemo(memo)) this.hide();
    else this.error.textContent = '이 메모의 위치를 확인할 수 없습니다.';
  }

  private deleteSelected(): void {
    const memo = this.memos.find((item) => item.id === this.selected);
    if (!memo) return;
    const ok = this.runOperation('deleteMemo', () => {
      const result = parseMemoResult(this.services.wasm.removeMemo(memo.id));
      if (!result.ok) throw new Error(result.message || '메모를 지우지 못했습니다.');
      return undefined;
    });
    if (ok) this.refresh(this.memos[0]?.id ?? null);
  }

  protected onConfirm(): boolean {
    const author = this.authorInput.value.trim();
    const text = this.textInput.value.replace(/[\r\n]+$/, '');
    if (!text.trim()) {
      this.error.textContent = '메모 내용을 입력해 주세요.';
      return false;
    }
    if (this.selected === null) {
      if (!this.insertion) {
        this.error.textContent = '메모를 달 위치를 확인할 수 없습니다.';
        return false;
      }
      const { target, start, end } = this.insertion;
      let newId: number | undefined;
      const ok = this.runOperation('insertMemo', () => {
        const result = parseMemoResult(this.services.wasm.insertMemo(target, start, end, author, text));
        if (!result.ok) throw new Error(result.message || '메모를 넣지 못했습니다.');
        newId = result.id;
        return newId;
      });
      if (ok) this.hide();
      return false;
    }
    const existing = this.memos.find((item) => item.id === this.selected);
    if (!existing) {
      this.error.textContent = '메모가 변경되거나 삭제되었습니다. 다시 열어 주세요.';
      return false;
    }
    if (existing.text === text) {
      this.hide();
      return false;
    }
    const ok = this.runOperation('updateMemo', () => {
      const result = parseMemoResult(this.services.wasm.updateMemo(existing.id, text));
      if (!result.ok) throw new Error(result.message || '메모를 변경하지 못했습니다.');
      return existing.id;
    });
    if (ok) {
      this.hide();
      return false;
    }
    return false;
  }
}
