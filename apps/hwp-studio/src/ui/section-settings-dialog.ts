// ConsorsOffice: 구역 설정 dialog (layout reference PD-947). Window 414×413 (content 414×381):
// 시작 쪽 번호, 기타(체크 4종·단 사이 간격·기본 탭 간격, value+pt at the left of one input box
// with the up/down chevrons inside its right edge), 적용 범위, and 취소→확인 50×24.
// The object start numbers stay in a hidden compatibility holder.
import { ModalDialog } from '@/ui/dialog';
import type { WasmBridge } from '@/core/wasm-bridge';
import type { SectionDef } from '@/core/types';
import type { EventBus } from '@/core/event-bus';
import type { CommandServices } from '@/command/types';
import { applyCommandThroughRouter } from '@/ui/dialog-apply';
import { SetSectionPropsAllCommand, SetSectionPropsCommand } from '@/engine/command';
import { ptToTabUnits, tabUnitsToPt } from '@/core/tab-units';

import { t as i18nText } from '@/i18n/index.ts';
const HWPUNIT_PER_PT = 100; // 1pt = 100 HWPUNIT (HWP 내부 단위)

const valueSizers = new WeakMap<HTMLInputElement, HTMLElement>();
function fitValueWidth(input: HTMLInputElement): void {
  let sizer = valueSizers.get(input);
  if (!sizer) {
    sizer = document.createElement('span');
    sizer.className = 'hwp-value-sizer';
    sizer.setAttribute('aria-hidden', 'true');
    input.parentElement?.appendChild(sizer);
    valueSizers.set(input, sizer);
  }
  sizer.textContent = input.value || '0';
  const width = Math.ceil(sizer.getBoundingClientRect().width) + 2;
  input.style.setProperty('--hwp-value-width', `${width}px`);
}

function hwpunitToPt(hu: number): number {
  return Math.round(hu / HWPUNIT_PER_PT * 10) / 10;
}

function ptToHwpunit(pt: number): number {
  return Math.round(pt * HWPUNIT_PER_PT);
}

/** 콤보+숫자입력 컨트롤 쌍 */
interface NumCombo {
  select: HTMLSelectElement;
  input: HTMLInputElement;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export class SectionSettingsDialog extends ModalDialog {
  private wasm: WasmBridge;
  private eventBus: EventBus;
  private sectionIdx: number;
  private sectionDef!: SectionDef;

  // 입력 필드
  private pageNumCombo!: NumCombo;
  private pictureNumCombo!: NumCombo;
  private tableNumCombo!: NumCombo;
  private equationNumCombo!: NumCombo;
  private hideHeaderCheck!: HTMLInputElement;
  private hideMasterPageCheck!: HTMLInputElement;
  private hideBorderCheck!: HTMLInputElement;
  private hideEmptyLineCheck!: HTMLInputElement;
  private columnSpacingInput!: HTMLInputElement;
  private defaultTabSpacingInput!: HTMLInputElement;
  private applyScopeSelect!: HTMLSelectElement;
  private readonly steppers = new Map<HTMLInputElement, HTMLButtonElement[]>();

  constructor(wasm: WasmBridge, eventBus: EventBus, sectionIdx: number, private services?: CommandServices) {
    super(i18nText('dialog.sectionSettings.ptToHwpunit.title'), 414);
    this.wasm = wasm;
    this.eventBus = eventBus;
    this.sectionIdx = sectionIdx;
  }

  override show(): void {
    super.show();
    this.dialog.classList.add('hwp-section-dialog');
    const footer = this.dialog.querySelector('.dialog-footer');
    const confirm = footer?.querySelector('.dialog-btn-primary');
    const cancel = footer?.querySelector('.dialog-btn:not(.dialog-btn-primary)');
    if (footer && confirm && cancel && confirm.compareDocumentPosition(cancel) & Node.DOCUMENT_POSITION_FOLLOWING) {
      footer.insertBefore(cancel, confirm);
    }
    this.sectionDef = this.wasm.getSectionDef(this.sectionIdx);
    this.populateFields();
  }

  protected createBody(): HTMLElement {
    const body = el('div', 'hwp-sec-body');

    body.append(
      el('span', 'hwp-sec-heading hwp-sec-heading-start', '시작 쪽 번호'),
      el('span', 'hwp-sec-rule hwp-sec-rule-start'),
    );
    body.appendChild(el('span', 'hwp-sec-label hwp-sec-kind-label', '종류 :'));
    this.pageNumCombo = this.createPageNumCombo();
    this.pageNumCombo.select.classList.add('hwp-sec-kind-select');
    body.appendChild(this.pageNumCombo.select);
    body.appendChild((this.pageNumCombo.input.closest('.hwp-num-field') as HTMLElement | null) ?? this.pageNumCombo.input);

    body.append(
      el('span', 'hwp-sec-heading hwp-sec-heading-etc', '기타'),
      el('span', 'hwp-sec-rule hwp-sec-rule-etc'),
    );

    const checks: [HTMLInputElement, string, string][] = [];
    this.hideHeaderCheck = el('input');
    this.hideHeaderCheck.type = 'checkbox';
    checks.push([this.hideHeaderCheck, '첫 쪽에만 머리글 / 바닥글 감추기', 'hwp-sec-check-header']);
    this.hideMasterPageCheck = el('input');
    this.hideMasterPageCheck.type = 'checkbox';
    checks.push([this.hideMasterPageCheck, '첫 쪽에만 바탕쪽 감추기', 'hwp-sec-check-master']);
    this.hideBorderCheck = el('input');
    this.hideBorderCheck.type = 'checkbox';
    checks.push([this.hideBorderCheck, '첫 쪽에만 테두리 / 배경 감추기', 'hwp-sec-check-border']);
    this.hideEmptyLineCheck = el('input');
    this.hideEmptyLineCheck.type = 'checkbox';
    checks.push([this.hideEmptyLineCheck, '빈 줄 감추기', 'hwp-sec-check-empty']);
    for (const [input, text, cls] of checks) {
      const label = el('label', `hwp-sec-check ${cls}`);
      label.append(input, el('span', undefined, text));
      body.appendChild(label);
    }

    body.appendChild(el('span', 'hwp-sec-label hwp-sec-column-label', '단 사이의 간격 :'));
    this.columnSpacingInput = this.numberInput();
    body.appendChild(this.unitField(this.columnSpacingInput, 'pt', 'hwp-sec-column-field'));

    body.appendChild(el('span', 'hwp-sec-label hwp-sec-tab-label', '기본 탭 간격 :'));
    this.defaultTabSpacingInput = this.numberInput();
    body.appendChild(this.unitField(this.defaultTabSpacingInput, 'pt', 'hwp-sec-tab-field'));

    body.appendChild(el('span', 'hwp-sec-label hwp-sec-scope-label', '적용 범위 :'));
    this.applyScopeSelect = el('select', 'dialog-select hwp-sec-scope-select');
    for (const [label, value, disabled] of [
      ['이 구역', 'current', false],
      ['문서 전체', 'all', false],
      ['새 구역', 'new', true],
    ] as const) {
      const opt = el('option', undefined, label);
      opt.value = value;
      opt.disabled = disabled;
      this.applyScopeSelect.appendChild(opt);
    }
    this.applyScopeSelect.value = 'current';
    body.appendChild(this.applyScopeSelect);

    // Hidden compatibility holder for the object start numbers the reference dialog does not show.
    const legacy = el('div', 'hwp-sec-legacy');
    legacy.hidden = true;
    this.pictureNumCombo = this.createObjNumCombo();
    this.tableNumCombo = this.createObjNumCombo();
    this.equationNumCombo = this.createObjNumCombo();
    legacy.append(this.pictureNumCombo.select, this.pictureNumCombo.input, this.tableNumCombo.select, this.tableNumCombo.input, this.equationNumCombo.select, this.equationNumCombo.input);
    body.appendChild(legacy);
    return body;
  }

  private numberInput(): HTMLInputElement {
    const inp = el('input', 'dialog-input hwp-sec-input');
    inp.type = 'number';
    inp.step = '1';
    inp.min = '0';
    inp.textContent = '';
    inp.addEventListener('input', () => fitValueWidth(inp));
    inp.addEventListener('change', () => fitValueWidth(inp));
    return inp;
  }

  private unitField(input: HTMLInputElement, unit: string, extraClass: string): HTMLElement {
    const field = el('div', `hwp-num-field ${extraClass}`);
    const box = el('div', 'hwp-unit-box');
    box.appendChild(input);
    box.appendChild(el('span', 'hwp-unit-inside', unit));
    box.appendChild(this.createStepper(input));
    field.appendChild(box);
    return field;
  }

  private createStepper(input: HTMLInputElement): HTMLElement {
    const wrap = el('span', 'hwp-inline-steps');
    const up = el('button', 'hwp-step hwp-step-up');
    up.type = 'button';
    up.setAttribute('aria-label', '값 올리기');
    const down = el('button', 'hwp-step hwp-step-down');
    down.type = 'button';
    down.setAttribute('aria-label', '값 내리기');
    const bump = (sign: number) => {
      if (input.disabled) return;
      const step = Number(input.step) || 1;
      const min = input.min !== '' ? Number(input.min) : -Infinity;
      const max = input.max !== '' ? Number(input.max) : Infinity;
      const current = Number.parseFloat(input.value) || 0;
      const next = Math.min(max, Math.max(min, Math.round((current + sign * step) * 100) / 100));
      input.value = String(next);
      fitValueWidth(input);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    };
    up.addEventListener('click', () => bump(1));
    down.addEventListener('click', () => bump(-1));
    wrap.append(up, down);
    this.steppers.set(input, [up, down]);
    return wrap;
  }

  private setStepperDisabled(input: HTMLInputElement, disabled: boolean): void {
    for (const button of this.steppers.get(input) ?? []) button.disabled = disabled;
  }

  protected onConfirm(): boolean {
    const pageComboVal = this.pageNumCombo.select.value;
    // pageNumType: 0=이어서, 1=홀수, 2=짝수
    // pageNum: 사용자 선택 시 입력값, 그 외 0
    let pageNum = 0;
    let pageNumType = 0;
    if (pageComboVal === 'odd') {
      pageNumType = 1;
    } else if (pageComboVal === 'even') {
      pageNumType = 2;
    } else if (pageComboVal === 'custom') {
      pageNum = Math.max(1, parseInt(this.pageNumCombo.input.value) || 1);
    }

    const newDef: SectionDef = {
      pageNum,
      pageNumType,
      pictureNum: this.getNumComboValue(this.pictureNumCombo),
      tableNum: this.getNumComboValue(this.tableNumCombo),
      equationNum: this.getNumComboValue(this.equationNumCombo),
      // HTML min='0' does not clamp .value; force the lower bound before the engine call.
      columnSpacing: Math.max(0, ptToHwpunit(parseFloat(this.columnSpacingInput.value) || 0)),
      defaultTabSpacing: Math.max(0, ptToTabUnits(parseFloat(this.defaultTabSpacingInput.value) || 0)),
      hideHeader: this.hideHeaderCheck.checked,
      hideFooter: this.hideHeaderCheck.checked,
      hideMasterPage: this.hideMasterPageCheck.checked,
      hideBorder: this.hideBorderCheck.checked,
      hideFill: this.hideBorderCheck.checked,
      hideEmptyLine: this.hideEmptyLineCheck.checked,
    };

    const scope = this.applyScopeSelect.value;
    // 'current'/'selection' 은 현재 구역과 동일 처리. all=전 구역(전문서 효과).
    const apply = () => scope === 'all'
      ? this.wasm.setSectionDefAll(newDef)
      : this.wasm.setSectionDef(this.sectionIdx, newDef);
    if (scope !== 'all') {
      const before = this.wasm.getSectionDef(this.sectionIdx);
      return applyCommandThroughRouter({
        services: this.services,
        label: 'SectionSettingsDialog',
        command: (ih) => ({
          kind: 'command',
          command: new SetSectionPropsCommand(this.sectionIdx, before, newDef, ih.getCursorPosition()),
        }),
        fallback: () => { if (apply().ok) this.eventBus.emit('document-changed'); },
      });
    }
    const sections = Array.from({ length: this.wasm.getSectionCount() }, (_, idx) => ({
      idx,
      before: this.wasm.getSectionDef(idx),
    }));
    return applyCommandThroughRouter({
      services: this.services,
      label: 'SectionSettingsDialog',
      command: (ih) => ({
        kind: 'command',
        command: new SetSectionPropsAllCommand(sections, newDef, ih.getCursorPosition()),
      }),
      fallback: () => { if (apply().ok) this.eventBus.emit('document-changed'); },
    });
  }

  private populateFields(): void {
    const sd = this.sectionDef;
    // 시작 쪽 번호: pageNum > 0 → 사용자, pageNumType 1=홀수, 2=짝수, 0=이어서
    if (sd.pageNum > 0) {
      this.pageNumCombo.select.value = 'custom';
      this.pageNumCombo.input.value = String(sd.pageNum);
    } else if (sd.pageNumType === 1) {
      this.pageNumCombo.select.value = 'odd';
    } else if (sd.pageNumType === 2) {
      this.pageNumCombo.select.value = 'even';
    } else {
      this.pageNumCombo.select.value = 'continue';
    }
    this.syncPageNumInput();
    this.setNumComboValue(this.pictureNumCombo, sd.pictureNum);
    this.setNumComboValue(this.tableNumCombo, sd.tableNum);
    this.setNumComboValue(this.equationNumCombo, sd.equationNum);
    this.hideHeaderCheck.checked = sd.hideHeader || sd.hideFooter;
    this.hideMasterPageCheck.checked = sd.hideMasterPage;
    this.hideBorderCheck.checked = sd.hideBorder || sd.hideFill;
    this.hideEmptyLineCheck.checked = sd.hideEmptyLine;
    this.columnSpacingInput.value = hwpunitToPt(sd.columnSpacing).toFixed(1);
    this.defaultTabSpacingInput.value = tabUnitsToPt(sd.defaultTabSpacing).toFixed(1);
    this.refreshValueWidths();
  }

  private refreshValueWidths(): void {
    this.dialog.querySelectorAll<HTMLInputElement>('.hwp-unit-box input').forEach(fitValueWidth);
  }

  private syncPageNumInput(): void {
    const custom = this.pageNumCombo.select.value === 'custom';
    this.pageNumCombo.input.disabled = !custom;
    this.setStepperDisabled(this.pageNumCombo.input, !custom);
    fitValueWidth(this.pageNumCombo.input);
  }

  /** NumCombo에서 값 읽기: 이어서→0, 사용자→입력값 */
  private getNumComboValue(combo: NumCombo): number {
    if (combo.select.value === 'custom') {
      return Math.max(1, parseInt(combo.input.value) || 1);
    }
    return 0;
  }

  /** NumCombo에 값 설정: 0→이어서, >0→사용자+숫자 */
  private setNumComboValue(combo: NumCombo, value: number): void {
    if (value === 0) {
      combo.select.value = 'continue';
      combo.input.value = '1';
    } else {
      combo.select.value = 'custom';
      combo.input.value = String(value);
    }
  }

  /** 시작 쪽 번호용 콤보: 이어서 / 홀수 / 짝수 / 사용자 + 숫자 입력 */
  private createPageNumCombo(): NumCombo {
    const sel = el('select', 'dialog-select');
    for (const [label, value] of [
      [i18nText('dialog.sectionSettings.createPageNumCombo.label'), 'continue'],
      [i18nText('dialog.sectionSettings.createPageNumCombo.label.xb4edee'), 'odd'],
      [i18nText('dialog.sectionSettings.createPageNumCombo.label.x86e8dd'), 'even'],
      [i18nText('dialog.sectionSettings.createPageNumCombo.label.x2f0255'), 'custom'],
    ] as const) {
      const opt = el('option', undefined, label);
      opt.value = value;
      sel.appendChild(opt);
    }

    const inp = el('input', 'dialog-input hwp-sec-input');
    inp.type = 'number';
    inp.min = '1';
    inp.step = '1';
    inp.value = '1';
    inp.disabled = true;
    inp.addEventListener('input', () => fitValueWidth(inp));
    inp.addEventListener('change', () => fitValueWidth(inp));

    const wrap = this.createStepper(inp);
    const box = el('div', 'hwp-unit-box');
    box.append(inp, wrap);
    const field = el('div', 'hwp-num-field hwp-sec-start-field');
    field.append(box);
    this.steppers.set(inp, [...(this.steppers.get(inp) ?? [])]);
    this.setStepperDisabled(inp, true);

    sel.addEventListener('change', () => this.syncPageNumInput());
    return { select: sel, input: inp };
  }

  /** Hidden object start combo: 이어서 / 사용자 + 숫자 입력 */
  private createObjNumCombo(): NumCombo {
    const sel = el('select', 'dialog-select');
    for (const [label, value] of [[i18nText('dialog.sectionSettings.createObjNumCombo.label'), 'continue'], [i18nText('dialog.sectionSettings.createObjNumCombo.label.x2f0255'), 'custom']] as const) {
      const opt = el('option', undefined, label);
      opt.value = value;
      sel.appendChild(opt);
    }

    const inp = el('input', 'dialog-input');
    inp.type = 'number';
    inp.style.width = '60px';
    inp.min = '1';
    inp.step = '1';
    inp.value = '1';
    inp.style.display = 'none';

    sel.addEventListener('change', () => {
      inp.style.display = sel.value === 'custom' ? '' : 'none';
    });

    return { select: sel, input: inp };
  }
}
