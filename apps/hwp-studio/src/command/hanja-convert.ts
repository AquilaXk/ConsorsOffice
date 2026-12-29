// ConsorsOffice: 편집 > 글자 바꾸기 > 한자로 바꾸기 / 한글로 바꾸기 (PD-1117).
// Separated from char-convert.ts so char-convert.ts preserves strict 1-to-1 `convertParagraphChars`
// guarantees while length-expanding formats (漢字(한글), 한글(漢字), 漢字한글, 한글漢字) cleanly
// fall back to a single-snapshot `replaceText` / cell replacement when character counts change.
import { ModalDialog } from '@/ui/dialog';
import { showToast } from '@/ui/toast';
import { orderDialogFooterCancelFirst } from '../ui/dialog-footer.ts';
import type { CommandDef, CommandServices } from '@/command/types';
import {
  HANJA_CATEGORY_ITEMS,
  HANJA_INPUT_FORMATS,
  HANGUL_DISPLAY_FORMATS,
  convertHangulOptions,
  convertHanja,
  convertSlicesFlexible,
  formatHanjaOutput,
  hanjaCandidatesForText,
  hanjaReadingOf,
  type HangulDisplayFormat,
  type HanjaInputFormat,
} from './char-convert-model.ts';
import {
  applyConversion,
  readConvertBlock,
  type ConvertBlock,
} from './char-convert.ts';

export const CHANGE_HANJA_COMMAND_ID = 'edit:change-hanja';
export const CHANGE_HANGUL_COMMAND_ID = 'edit:change-hangul';

const SVG_NS = 'http://www.w3.org/2000/svg';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function makeToolSvg(paths: string, viewBox = '0 0 16 16'): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', viewBox);
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(SVG_NS, 'path');
  p.setAttribute('d', paths);
  p.setAttribute('fill', 'none');
  p.setAttribute('stroke', 'currentColor');
  p.setAttribute('stroke-width', '1.6');
  p.setAttribute('stroke-linecap', 'round');
  p.setAttribute('stroke-linejoin', 'round');
  svg.appendChild(p);
  return svg;
}

/**
 * Applies a conversion to `block`. Uses in-place `convertParagraphChars` when every slice keeps its
 * exact character length, and uses a single-snapshot replacement when output length expands (e.g. `漢字(한글)`).
 */
export function applyFlexibleConversion(
  services: CommandServices,
  block: ConvertBlock,
  convert: (text: string) => string,
): number {
  const changed = convertSlicesFlexible(block.slices, convert);
  if (changed.length === 0) return 0;
  const sameLength = changed.every(({ slice, text }) => [...text].length === [...slice.text].length);
  if (sameLength) {
    return applyConversion(services, block, convert);
  }
  const ih = services.getInputHandler();
  if (!ih) return 0;
  const before = ih.getCursorPosition();
  // Apply from last slice to first so earlier offsets stay valid.
  const ordered = [...changed].sort((a, b) => b.slice.paragraph - a.slice.paragraph || b.slice.start - a.slice.start);
  ih.executeOperation({
    kind: 'snapshot',
    operationType: 'convertChars',
    operation: (wasm) => {
      for (const { slice, text } of ordered) {
        const oldLen = [...slice.text].length;
        if (block.kind === 'body') {
          const res = wasm.replaceText(block.section, slice.paragraph, slice.start, oldLen, text);
          if (!res.ok) throw new Error('replaceText failed');
        } else {
          const res = wasm.replaceTextInCellDeferredPagination(
            block.section,
            block.parentPara,
            block.control,
            block.cell,
            slice.paragraph,
            slice.start,
            oldLen,
            text,
          );
          if (!res.ok) throw new Error('replaceTextInCell failed');
        }
      }
      return before;
    },
  });
  ih.focus();
  return changed.length;
}

/** 1:1 한자로 바꾸기 dialog matching the official reference screenshot. */
class HanjaConvertDialog extends ModalDialog {
  private readonly originalText: string;
  private candidates: string[];
  private selectedIndex: number;
  private inputFormat: HanjaInputFormat = 'hanja';
  private candListEl!: HTMLElement;
  private dictGlyphEl!: HTMLElement;
  private dictMetaEl!: HTMLElement;
  private dictPreviewEl!: HTMLElement;
  private moveLeftBtn!: HTMLButtonElement;
  private moveRightBtn!: HTMLButtonElement;

  constructor(private readonly services: CommandServices, private readonly block: ConvertBlock) {
    super('한자로 바꾸기', 480);
    this.originalText = block.slices.map((s) => s.text).join(' ');
    const found = hanjaCandidatesForText(this.originalText);
    // Reference dialog lists the original Hangul item alongside the Hanja candidates; default selects first Hanja.
    this.candidates = found.length > 0 ? [this.originalText, ...found] : [this.originalText];
    this.selectedIndex = found.length > 0 ? 1 : 0;
  }

  protected createBody(): HTMLElement {
    const root = el('div', 'hwp-hanja-dialog');
    const isSingleChar = [...this.originalText].length === 1;

    // Top 2-col: 한자 분류 목록 | 한자 목록
    const topGrid = el('div', 'hwp-hanja-top');

    const catCol = el('div', 'hwp-hanja-col');
    catCol.appendChild(el('div', 'hwp-hanja-col-title', '한자 분류 목록'));
    const catBox = el('div', 'hwp-hanja-cat-box');
    for (const [id, label] of HANJA_CATEGORY_ITEMS) {
      const item = el('label', 'dialog-checkbox hwp-hanja-cat-item');
      const chk = el('input');
      chk.type = 'checkbox';
      chk.value = id;
      chk.checked = id === 'all';
      chk.disabled = !isSingleChar || id !== 'all';
      item.append(chk, el('span', undefined, label));
      catBox.appendChild(item);
    }
    catCol.appendChild(catBox);

    const candCol = el('div', 'hwp-hanja-col');
    candCol.appendChild(el('div', 'hwp-hanja-col-title', '한자 목록'));
    this.candListEl = el('div', 'hwp-hanja-cand-box');
    this.candListEl.setAttribute('role', 'listbox');
    this.candListEl.setAttribute('aria-label', '한자 목록');
    this.candListEl.tabIndex = 0;
    this.candListEl.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        e.preventDefault();
        this.selectCandidate(Math.min(this.candidates.length - 1, this.selectedIndex + 1));
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        e.preventDefault();
        this.selectCandidate(Math.max(0, this.selectedIndex - 1));
      }
    });
    candCol.appendChild(this.candListEl);
    topGrid.append(catCol, candCol);
    root.appendChild(topGrid);

    // Middle box: 인명 한자 목록 | 서명 한자 목록
    const extraBox = el('div', 'hwp-hanja-extra-box');
    const extraHeader = el('div', 'hwp-hanja-extra-header');
    extraHeader.append(
      el('span', 'hwp-hanja-extra-tab active', '인명 한자 목록'),
      el('span', 'hwp-hanja-extra-tab', '서명 한자 목록'),
    );
    const extraBody = el('div', 'hwp-hanja-extra-body', '검색된 한자가 없습니다.');
    extraBox.append(extraHeader, extraBody);
    root.appendChild(extraBox);

    // Toolbar icon strip (+, x, <-, ->, dictionary, save)
    const toolbar = el('div', 'hwp-hanja-toolbar');
    const addBtn = this.toolButton('새 한자 등록', 'M8 3v10M3 8h10', true);
    const delBtn = this.toolButton('사용자 한자 지우기', 'M4 4l8 8M12 4l-8 8', true);
    this.moveLeftBtn = this.toolButton('앞으로 이동', 'M10 3L5 8l5 5', false, () => this.moveSelected(-1));
    this.moveRightBtn = this.toolButton('뒤로 이동', 'M6 3l5 5-5 5', false, () => this.moveSelected(1));
    const dictBtn = this.toolButton('한자 사전', 'M3 4.5h4.5l1.5 1.5h4v6.5h-10z', true);
    const saveBtn = this.toolButton('사용자 한자 저장', 'M3.5 3h7.5l2 2v8h-9.5zM5.5 3v3.5h5V3M6 13v-3.5h4V13', true);
    toolbar.append(addBtn, delBtn, this.moveLeftBtn, this.moveRightBtn, dictBtn, saveBtn);
    root.appendChild(toolbar);

    // 입력 형식 section
    const fmtSection = el('div', 'hwp-hanja-format-section');
    fmtSection.appendChild(el('div', 'hwp-section-rule-title', '입력 형식'));
    const fmtRow = el('div', 'hwp-hanja-formats');
    HANJA_INPUT_FORMATS.forEach(([fmt, label], index) => {
      const wrap = el('label', 'nd-radio-label hwp-hanja-format-item');
      const radio = el('input');
      radio.type = 'radio';
      radio.name = 'hanja-input-format';
      radio.value = fmt;
      radio.checked = index === 0;
      radio.addEventListener('change', () => {
        if (radio.checked) {
          this.inputFormat = fmt;
          this.updateDictionaryPreview();
        }
      });
      wrap.append(radio, el('span', undefined, label));
      fmtRow.appendChild(wrap);
    });
    fmtSection.appendChild(fmtRow);
    root.appendChild(fmtSection);

    // Bottom dictionary preview box + 복사하기
    const dictBox = el('div', 'hwp-hanja-dict-box');
    const dictMain = el('div', 'hwp-hanja-dict-main');
    this.dictGlyphEl = el('div', 'hwp-hanja-dict-glyph');
    const dictText = el('div', 'hwp-hanja-dict-info');
    this.dictMetaEl = el('div', 'hwp-hanja-dict-meta');
    this.dictPreviewEl = el('div', 'hwp-hanja-dict-preview');
    dictText.append(this.dictMetaEl, this.dictPreviewEl);
    dictMain.append(this.dictGlyphEl, dictText);
    const copyBtn = el('button', 'dialog-btn hwp-hanja-copy-btn', '복사하기');
    copyBtn.type = 'button';
    copyBtn.addEventListener('click', () => {
      const out = this.formattedChoice();
      if (navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(out).then(
          () => showToast({ message: '복사했습니다.' }),
          () => showToast({ message: '클립보드에 복사하지 못했습니다.' }),
        );
      }
    });
    dictBox.append(dictMain, copyBtn);
    root.appendChild(dictBox);

    this.renderCandidates();
    return root;
  }

  private toolButton(title: string, svgPath: string, disabled: boolean, onClick?: () => void): HTMLButtonElement {
    const btn = el('button', 'dialog-btn hwp-hanja-tool-btn');
    btn.type = 'button';
    btn.title = title;
    btn.setAttribute('aria-label', title);
    btn.disabled = disabled;
    btn.appendChild(makeToolSvg(svgPath));
    if (onClick) btn.addEventListener('click', onClick);
    return btn;
  }

  private selectCandidate(index: number): void {
    if (index < 0 || index >= this.candidates.length) return;
    this.selectedIndex = index;
    this.renderCandidates();
  }

  private moveSelected(delta: -1 | 1): void {
    const target = this.selectedIndex + delta;
    if (target < 0 || target >= this.candidates.length) return;
    const [item] = this.candidates.splice(this.selectedIndex, 1);
    this.candidates.splice(target, 0, item);
    this.selectedIndex = target;
    this.renderCandidates();
  }

  private renderCandidates(): void {
    this.candListEl.innerHTML = '';
    this.candidates.forEach((cand, idx) => {
      const btn = el('button', 'hwp-hanja-cand-item', cand);
      btn.type = 'button';
      btn.setAttribute('role', 'option');
      const active = idx === this.selectedIndex;
      btn.classList.toggle('selected', active);
      btn.setAttribute('aria-selected', String(active));
      btn.addEventListener('click', () => this.selectCandidate(idx));
      btn.addEventListener('dblclick', () => {
        this.selectCandidate(idx);
        if (this.onConfirm()) this.hide();
      });
      this.candListEl.appendChild(btn);
    });
    this.moveLeftBtn.disabled = this.selectedIndex <= 0;
    this.moveRightBtn.disabled = this.selectedIndex >= this.candidates.length - 1;
    this.updateDictionaryPreview();
  }

  private chosenCandidate(): string {
    return this.candidates[this.selectedIndex] ?? this.originalText;
  }

  private formattedChoice(): string {
    return formatHanjaOutput(this.originalText, this.chosenCandidate(), this.inputFormat);
  }

  private updateDictionaryPreview(): void {
    const chosen = this.chosenCandidate();
    const chars = [...chosen];
    this.dictGlyphEl.textContent = chars.length <= 2 ? chosen : `${chars.slice(0, 2).join('')}…`;
    if (chars.length === 1) {
      const cp = chars[0].codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0');
      const reading = hanjaReadingOf(chosen) || this.originalText;
      this.dictMetaEl.textContent = `음: ${reading}  ·  U+${cp}`;
    } else {
      this.dictMetaEl.textContent = `원문: ${this.originalText}`;
    }
    this.dictPreviewEl.textContent = `바꿀 결과: ${this.formattedChoice()}`;
  }

  override show(): void {
    super.show();
    orderDialogFooterCancelFirst(this.dialog);
    const cancel = this.dialog.querySelector('.dialog-footer .dialog-btn:not(.dialog-btn-primary)');
    if (cancel) cancel.textContent = '닫기';
    const confirm = this.dialog.querySelector('.dialog-btn-primary');
    if (confirm) confirm.textContent = '바꾸기';
  }

  protected onConfirm(): boolean {
    const chosen = this.chosenCandidate();
    const format = this.inputFormat;
    const singleSlice = this.block.slices.length === 1;
    try {
      applyFlexibleConversion(this.services, this.block, (text) => {
        if (singleSlice) return formatHanjaOutput(text, chosen, format);
        if (chosen === this.originalText) return text;
        return formatHanjaOutput(text, convertHanja(text, 'to-hanja'), format);
      });
      return true;
    } catch {
      showToast({ message: '글자를 바꾸지 못했습니다.' });
      return false;
    }
  }
}

/** Reference-matched 한글로 바꾸기 dialog: single 바꿀 방법 section with 한자를 한글로 checkbox +
 *  indented inline 표시 방식 (한글, 漢字(한글)) radios + 구결을 한글로 checkbox. */
class HangulConvertDialog extends ModalDialog {
  private convertHanja = true;
  private convertGugyeol = true;
  private display: HangulDisplayFormat = 'hangul';
  private displayRadios: HTMLInputElement[] = [];
  private displayRowEl: HTMLElement | null = null;
  private confirmBtn: HTMLButtonElement | null = null;

  constructor(private readonly services: CommandServices, private readonly block: ConvertBlock) {
    super('한글로 바꾸기', 360);
  }

  private syncControls(): void {
    for (const radio of this.displayRadios) {
      radio.disabled = !this.convertHanja;
    }
    this.displayRowEl?.classList.toggle('is-disabled', !this.convertHanja);
    if (this.confirmBtn) {
      this.confirmBtn.disabled = !this.convertHanja && !this.convertGugyeol;
    }
  }

  protected createBody(): HTMLElement {
    const body = el('div', 'hwp-hangul-dialog');
    const sec = el('div', 'dialog-section');
    sec.appendChild(el('div', 'hwp-section-rule-title', '바꿀 방법'));

    const options = el('div', 'hwp-hangul-options');

    // Checkbox 1: 한자를 한글로 (checked by default)
    const hanjaWrap = el('label', 'dialog-checkbox');
    const hanjaChk = el('input');
    hanjaChk.type = 'checkbox';
    hanjaChk.name = 'change-hangul-hanja';
    hanjaChk.checked = true;
    hanjaChk.addEventListener('change', () => {
      this.convertHanja = hanjaChk.checked;
      this.syncControls();
    });
    hanjaWrap.append(hanjaChk, el('span', undefined, '한자를 한글로'));
    options.appendChild(hanjaWrap);

    // Indented inline row: 표시 방식  (●) 한글  ( ) 漢字(한글)
    const displayRow = el('div', 'hwp-hangul-display-row');
    this.displayRowEl = displayRow;
    displayRow.appendChild(el('span', 'hwp-hangul-display-label', '표시 방식'));
    const displayGroup = el('div', 'hwp-hangul-display-radios');
    displayGroup.setAttribute('role', 'radiogroup');
    displayGroup.setAttribute('aria-label', '표시 방식');
    this.displayRadios = [];
    HANGUL_DISPLAY_FORMATS.forEach(([value, label], index) => {
      const wrap = el('label', 'nd-radio-label hwp-hangul-radio-inline');
      const radio = el('input');
      radio.type = 'radio';
      radio.name = 'change-hangul-display';
      radio.value = value;
      radio.checked = index === 0;
      radio.addEventListener('change', () => {
        if (radio.checked) this.display = value;
      });
      this.displayRadios.push(radio);
      wrap.append(radio, el('span', undefined, label));
      displayGroup.appendChild(wrap);
    });
    displayRow.appendChild(displayGroup);
    options.appendChild(displayRow);

    // Checkbox 2: 구결을 한글로 (checked by default)
    const gugyeolWrap = el('label', 'dialog-checkbox');
    const gugyeolChk = el('input');
    gugyeolChk.type = 'checkbox';
    gugyeolChk.name = 'change-hangul-gugyeol';
    gugyeolChk.checked = true;
    gugyeolChk.addEventListener('change', () => {
      this.convertGugyeol = gugyeolChk.checked;
      this.syncControls();
    });
    gugyeolWrap.append(gugyeolChk, el('span', undefined, '구결을 한글로'));
    options.appendChild(gugyeolWrap);

    sec.appendChild(options);
    body.appendChild(sec);
    return body;
  }

  override show(): void {
    super.show();
    orderDialogFooterCancelFirst(this.dialog);
    this.confirmBtn = this.dialog.querySelector<HTMLButtonElement>('.dialog-btn-primary');
    if (this.confirmBtn) this.confirmBtn.textContent = '바꾸기';
    this.syncControls();
  }

  protected onConfirm(): boolean {
    if (!this.convertHanja && !this.convertGugyeol) return false;
    try {
      applyFlexibleConversion(this.services, this.block, (text) =>
        convertHangulOptions(text, {
          convertHanja: this.convertHanja,
          convertGugyeol: this.convertGugyeol,
          display: this.display,
        }),
      );
      return true;
    } catch {
      showToast({ message: '글자를 바꾸지 못했습니다.' });
      return false;
    }
  }
}

function makeBlockCommand(
  id: string,
  label: string,
  open: (services: CommandServices, block: ConvertBlock) => void,
): CommandDef {
  return {
    id,
    label,
    opensDialog: true,
    canExecute: (ctx) => ctx.hasDocument && ctx.isEditable && !ctx.isFormMode && ctx.hasSelection,
    execute(services) {
      const ih = services.getInputHandler();
      if (!ih) return;
      const block = readConvertBlock(ih, services.wasm);
      if (typeof block === 'string') {
        showToast({ message: block });
        return;
      }
      open(services, block);
    },
  };
}

export const changeHanjaCommand = makeBlockCommand(
  CHANGE_HANJA_COMMAND_ID,
  '한자로 바꾸기',
  (services, block) => new HanjaConvertDialog(services, block).show(),
);

export const changeHangulCommand = makeBlockCommand(
  CHANGE_HANGUL_COMMAND_ID,
  '한글로 바꾸기',
  (services, block) => new HangulConvertDialog(services, block).show(),
);
