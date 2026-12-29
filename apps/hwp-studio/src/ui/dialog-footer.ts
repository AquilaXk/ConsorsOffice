// ConsorsOffice: 전 포맷 대화상자 푸터 순서 표준(취소 왼쪽, 확인/실행/바꾸기/넣기 오른쪽).
export function orderDialogFooterCancelFirst(dialog: ParentNode): void {
  const footer = dialog.querySelector('.dialog-footer');
  const confirm = footer?.querySelector('.dialog-btn-primary');
  const cancel = footer?.querySelector('.dialog-btn:not(.dialog-btn-primary)');
  if (footer && confirm && cancel && (confirm.compareDocumentPosition(cancel) & Node.DOCUMENT_POSITION_FOLLOWING)) {
    footer.insertBefore(cancel, confirm);
  }
}
