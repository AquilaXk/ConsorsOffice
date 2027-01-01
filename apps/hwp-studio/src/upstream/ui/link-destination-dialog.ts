import { ModalDialog } from './dialog';
import type { LinkDestination } from '../core/link-navigation';

class LinkDestinationDialog extends ModalDialog {
  constructor(private readonly target: LinkDestination) { super('연결된 문서 또는 앱 열기', 500); }
  protected createBody(): HTMLElement {
    const body = document.createElement('div');
    body.className = 'dialog-link-destination-body';
    const uri = document.createElement('textarea');
    uri.readOnly = true;
    uri.value = this.target.uri;
    uri.rows = 3;
    uri.className = 'dialog-input dialog-link-destination-uri';
    uri.id = 'link-destination-uri';
    uri.setAttribute('aria-label', '연결 주소');
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.textContent = '주소 복사';
    copy.className = 'dialog-btn';
    copy.dataset.buttonWidth = 'md';
    copy.onclick = () => { void navigator.clipboard.writeText(this.target.uri).catch(() => { uri.focus(); uri.select(); }); };
    body.append(uri, copy);
    return body;
  }
  protected onConfirm(): boolean {
    if (this.target.kind === 'registeredApplication') window.location.assign(this.target.uri);
    else document.getElementById('file-input')?.click();
    return true;
  }
  override show(): void {
    super.show();
    this.dialog.classList.add('dialog-link-destination');
    const confirm = this.dialog.querySelector<HTMLButtonElement>('.dialog-btn-primary')!;
    confirm.textContent = this.target.kind === 'registeredApplication' ? '앱에서 열기' : '파일 선택';
    confirm.dataset.buttonWidth = this.target.kind === 'registeredApplication' ? 'lg' : 'md';
    const cancel = this.dialog.querySelector<HTMLButtonElement>('.dialog-footer .dialog-btn:not(.dialog-btn-primary)');
    if (cancel) cancel.dataset.buttonWidth = 'md';
  }
}
export function showLinkDestinationDialog(target: LinkDestination): void { new LinkDestinationDialog(target).show(); }
