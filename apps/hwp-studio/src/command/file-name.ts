// ConsorsOffice: 입력 > 날짜/시간/파일 이름 > 파일 이름 넣기 (PD-452). The official dialog (help page 파일 이름 넣기) has 형식 (파일 이름만,
// 경로 포함), the check item 양식 모드에서 편집 가능 and 넣기; the result is a code (`%pat` field, command `$F`) whose text follows the
// file name when the document is opened. The engine call is the local rhwp patch `insertFileNameField` / `insertFileNameFieldInCell`
// (the engine only knew the code from header and footer markers). This editor does not know the folder of the file (the shell owns
// the file in PD-563, but PD-1117 has the shell hand the open document's own path to the page as well), so 경로 포함
// is offered while the path is known and disabled for a document that was never saved. The help page does not say
// what a document that was never saved shows; here the code shows the name the window shows for it.
import { ModalDialog } from '@/ui/dialog';
import { showToast } from '@/ui/toast';
import { orderDialogFooterCancelFirst } from '../ui/dialog-footer.ts';
import type { CommandDef, CommandServices } from '@/command/types';
import type { DocumentPosition } from '@/core/types';
import { parseOkResponse, requireWasmDoc } from '../core/wasm-boundary.ts';
import { FILE_NAME_TEXT_MAX_CHARS, fileNameCodeText } from './date-time-model.ts';

export const FILE_NAME_COMMAND_ID = 'insert:file-name';

const engineOf = (services: CommandServices) =>
  requireWasmDoc(services.wasm, ['insertFileNameField', 'insertFileNameFieldInCell'], 'insert:file-name');

const SEPARATE_SPACE_MESSAGE = '머리말·꼬리말·각주 안에는 파일 이름을 넣을 수 없습니다.';

/** The caret of a table cell or text box of the first level (deeper nested tables are not handled). */
const isFirstLevelCell = (pos: DocumentPosition): boolean =>
  pos.parentParaIndex !== undefined && pos.controlIndex !== undefined && pos.cellIndex !== undefined
  && pos.cellParaIndex !== undefined && (pos.cellPath?.length ?? 1) <= 1;

/** Puts a file name code (the name of the open file) at the caret, one undo step. Returns false when nothing was put. */
export function insertFileName(services: CommandServices, editableInFormMode: boolean, includePath = false): boolean {
  const ih = services.getInputHandler();
  if (!ih) return false;
  if (ih.isInSeparateCaretSpace()) {
    showToast({ message: SEPARATE_SPACE_MESSAGE });
    return false;
  }
  const pos = ih.getCursorPosition();
  if ((pos.cellPath?.length ?? 0) > 1 || (pos.isTextBox === true && !isFirstLevelCell(pos))) {
    showToast({ message: '이 자리에는 파일 이름을 넣을 수 없습니다.' });
    return false;
  }
  const name = services.wasm.fileName;
  if (name === '' || [...name].length > FILE_NAME_TEXT_MAX_CHARS || /\p{Cc}/u.test(name)) {
    showToast({ message: '파일 이름이 너무 길거나 올바르지 않아 넣을 수 없습니다.' });
    return false;
  }
  const filePath = services.wasm.filePath ?? '';
  const includePathUsable = includePath && filePath !== '' && !/\p{Cc}/u.test(filePath);
  const text = fileNameCodeText(name, filePath, includePathUsable, includePathUsable ? filePath : '');
  if ([...text].length > FILE_NAME_TEXT_MAX_CHARS) {
    showToast({ message: '파일 이름이 너무 길거나 올바르지 않아 넣을 수 없습니다.' });
    return false;
  }
  const engine = engineOf(services);
  try {
    ih.executeOperation({
      kind: 'snapshot',
      operationType: 'insertFileName',
      operation: () => {
        const raw = isFirstLevelCell(pos)
          ? engine.insertFileNameFieldInCell(pos.sectionIndex, pos.parentParaIndex!, pos.controlIndex!, pos.cellIndex!, pos.cellParaIndex!, pos.charOffset, pos.isTextBox === true, editableInFormMode, text)
          : engine.insertFileNameField(pos.sectionIndex, pos.paragraphIndex, pos.charOffset, editableInFormMode, text);
        const result = parseOkResponse(raw, 'insertFileNameField');
        if (result.ok !== true) throw new Error('insertFileNameField not ok');
        const nextOffset = typeof result.charOffset === 'number' ? result.charOffset : pos.charOffset;
        return { ...pos, charOffset: nextOffset };
      },
    });
  } catch (err) {
    // The engine refuses a place inside another field or where one starts.
    console.warn('[insert:file-name] 파일 이름을 넣지 못했습니다:', err);
    showToast({ message: '이 자리에는 파일 이름을 넣을 수 없습니다.' });
    return false;
  }
  ih.focus();
  return true;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Reference-matched 파일 이름 넣기 dialog: 형식 (파일 이름만 + preview box, 경로 포함 + preview box),
 *  선택 사항 (양식 모드에서 편집 가능), and footer 취소 -> 넣기. */
export class FileNameDialog extends ModalDialog {
  private editable!: HTMLInputElement;
  private path: HTMLInputElement | null = null;
  private lastFormat: 'name' | 'path' = 'name';

  constructor(private readonly services: CommandServices) {
    super('파일 이름 넣기', 380);
  }

  protected createBody(): HTMLElement {
    const outer = el('div', 'hwp-convert-body');
    const body = el('div', 'dialog-section hwp-filename-dialog');
    const fileName = this.services.wasm.fileName || '새 문서.hwp';
    const filePath = this.pathUsable() ? (this.services.wasm.filePath ?? '') : fileName;

    const format = el('div', 'hwp-filename-group');
    format.appendChild(el('div', 'hwp-section-rule-title', '형식'));
    const group = el('div', 'hwp-filename-options');
    for (const [value, label] of [['name', '파일 이름만'], ['path', '경로 포함']] as const) {
      const optionBlock = el('div', 'hwp-filename-option');
      const item = el('label', 'nd-radio-label');
      const radio = el('input');
      radio.type = 'radio';
      radio.name = 'file-name-format';
      radio.value = value;
      radio.checked = value === 'name';
      if (value === 'path') {
        this.path = radio;
        radio.disabled = !this.pathUsable();
        if (radio.disabled) item.title = '이 창은 파일이 있는 폴더를 알지 못해 파일 이름만 넣을 수 있습니다.';
      }
      radio.addEventListener('change', () => {
        if (radio.checked) this.lastFormat = value;
      });
      item.append(radio, el('span', undefined, label));

      const previewWrap = el('div', 'hwp-filename-preview-wrap');
      const preview = el('input', 'dialog-input hwp-filename-preview');
      preview.type = 'text';
      preview.readOnly = true;
      preview.dataset.widthToken = value === 'name' ? 'lg' : 'full';
      preview.value = value === 'name' ? fileName : filePath;
      preview.setAttribute('aria-label', `${label} 미리 보기`);
      previewWrap.appendChild(preview);

      optionBlock.append(item, previewWrap);
      group.appendChild(optionBlock);
    }
    format.appendChild(group);
    body.appendChild(format);

    const optionsSec = el('div', 'hwp-filename-group');
    optionsSec.appendChild(el('div', 'hwp-section-rule-title', '선택 사항'));
    const wrap = el('label', 'dialog-checkbox');
    this.editable = el('input');
    this.editable.type = 'checkbox';
    wrap.append(this.editable, el('span', undefined, '양식 모드에서 편집 가능'));
    optionsSec.appendChild(wrap);
    body.appendChild(optionsSec);
    outer.appendChild(body);
    return outer;
  }

  private pathUsable(): boolean {
    const filePath = this.services.wasm.filePath ?? '';
    return filePath !== '' && !/\p{Cc}/u.test(filePath) && [...filePath].length <= FILE_NAME_TEXT_MAX_CHARS;
  }

  override show(): void {
    super.show();
    orderDialogFooterCancelFirst(this.dialog);
    // The official button of this dialog is 넣기.
    const confirm = this.dialog.querySelector('.dialog-btn-primary');
    if (confirm) confirm.textContent = '넣기';
  }

  protected onConfirm(): boolean {
    return insertFileName(this.services, this.editable.checked, this.lastFormat === 'path');
  }
}

export const fileNameCommand: CommandDef = {
  id: FILE_NAME_COMMAND_ID,
  label: '파일 이름 넣기',
  opensDialog: true,
  canExecute: (ctx) => ctx.hasDocument && ctx.isEditable && !ctx.isFormMode,
  execute(services) {
    new FileNameDialog(services).show();
  },
};
