/** Enforce the repository-wide 취소→확인 footer button order (PD-999, PD-1000, PD-1114). */
export function orderFooterCancelFirst(dialog: HTMLElement): void {
  const footer = dialog.querySelector('.dialog-footer');
  const confirm = footer?.querySelector('.dialog-btn-primary');
  const cancel = footer?.querySelector('.dialog-btn:not(.dialog-btn-primary)');
  if (footer && confirm && cancel && (confirm.compareDocumentPosition(cancel) & Node.DOCUMENT_POSITION_FOLLOWING)) {
    footer.insertBefore(cancel, confirm);
  }
}
