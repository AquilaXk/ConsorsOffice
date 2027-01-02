// ConsorsOffice: 편집 용지 dialog (layout reference PD-947). The reference window is 540×640
// (content 540×608) with 페이지/레이아웃 tabs, the HWP margin view (477×489) in the 페이지 tab,
// value+mm at the left of one input box with the up/down chevrons inside its right edge, and
// 취소→확인 50×24 at the bottom. Print options opens the 278×222 서식 기호 window (단락 기호·조판 부호·투명선).
import { ModalDialog } from '@/ui/dialog';
import { appendSvgMarkup } from '@/ui/dom-utils';
import type { WasmBridge } from '@/core/wasm-bridge';
import type { PageDef } from '@/core/types';
import type { EventBus } from '@/core/event-bus';
import type { CommandServices } from '@/command/types';
import { applyThroughRouter } from '@/ui/dialog-apply';
import { pageBodyViolation } from '@/core/page-body-limits';
import { showToast } from '@/ui/toast';

import { t as i18nText } from '@/i18n/index.ts';
const HWPUNIT_PER_MM = 7200 / 25.4; // ≈283.46
const PAPER_PRESET_TOLERANCE_HU = 3;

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

function hwpunitToMm(hu: number): number {
  return Math.round(hu * 25.4 / 7200 * 10) / 10; // 소수 1자리
}

function mmToHwpunit(mm: number): number {
  return Math.round(mm * HWPUNIT_PER_MM);
}

function samePaperSize(a: number, b: number): boolean {
  return Math.abs(a - b) <= PAPER_PRESET_TOLERANCE_HU;
}

function matchesPaperPreset(
  width: number, height: number,
  presetWidth: number, presetHeight: number,
): boolean {
  return (
    samePaperSize(width, presetWidth) && samePaperSize(height, presetHeight)
  ) || (
    samePaperSize(width, presetHeight) && samePaperSize(height, presetWidth)
  );
}

/** 용지 프리셋 (이름 → [폭, 길이] HWPUNIT) */
const PAPER_PRESETS: [string, number, number][] = [
  ['A4',        59528,  84188],
  ['A3',        84188, 119055],
  ['A5',        41952,  59527],
  ['A6',        29763,  41952],
  ['B4',        72850, 103040],
  ['B5',        51502,  72850],
  ['Letter',    62208,  80496],
  ['Legal',     62208, 102816],
  ['Executive', 52186,  75600],
];

const ORIENT_ICONS: Record<string, string> = {
  portrait: `<svg xmlns="http://www.w3.org/2000/svg" class="orient-icon orient-icon-portrait" width="28" height="36" viewBox="0 0 28 36" aria-hidden="true" focusable="false"><rect x="1" y="1" width="26" height="34" rx="2" fill="#fff" stroke="#748bc9" stroke-width="1.5"/><line x1="6" y1="8" x2="22" y2="8" stroke="#aab" stroke-width="1.2"/><line x1="6" y1="12" x2="22" y2="12" stroke="#aab" stroke-width="1.2"/><line x1="6" y1="16" x2="18" y2="16" stroke="#aab" stroke-width="1.2"/></svg>`,
  landscape: `<svg xmlns="http://www.w3.org/2000/svg" class="orient-icon orient-icon-landscape" width="40" height="28" viewBox="0 0 40 28" aria-hidden="true" focusable="false"><rect x="1" y="1" width="38" height="26" rx="2" fill="#fff" stroke="#748bc9" stroke-width="1.5"/><line x1="7" y1="7" x2="33" y2="7" stroke="#aab" stroke-width="1.2"/><line x1="7" y1="11" x2="33" y2="11" stroke="#aab" stroke-width="1.2"/><line x1="7" y1="15" x2="29" y2="15" stroke="#aab" stroke-width="1.2"/><line x1="7" y1="19" x2="23" y2="19" stroke="#c5cce0" stroke-width="1.1"/></svg>`,
};

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function renderPreview(container: HTMLElement, widthMm: number, heightMm: number, margins: number[]): void {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'hwp-pg-preview-svg');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.setAttribute('width', '100');
  svg.setAttribute('height', '100');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const w = Math.max(1, widthMm);
  const h = Math.max(1, heightMm);
  const scale = Math.min(86 / w, 86 / h);
  const pw = w * scale;
  const ph = h * scale;
  const px = (100 - pw) / 2;
  const py = (100 - ph) / 2;
  const page = document.createElementNS(ns, 'rect');
  page.setAttribute('class', 'hwp-pg-preview-page');
  page.setAttribute('x', px.toFixed(2));
  page.setAttribute('y', py.toFixed(2));
  page.setAttribute('width', pw.toFixed(2));
  page.setAttribute('height', ph.toFixed(2));
  svg.appendChild(page);
  const [left, right, top, bottom] = margins;
  const bx = px + Math.min(pw / 2, Math.max(0, left * scale));
  const by = py + Math.min(ph / 2, Math.max(0, top * scale));
  const bw = Math.max(0, pw - Math.min(pw, left * scale) - Math.min(pw, right * scale));
  const bh = Math.max(0, ph - Math.min(ph, top * scale) - Math.min(ph, bottom * scale));
  const body = document.createElementNS(ns, 'rect');
  body.setAttribute('class', 'hwp-pg-preview-body');
  body.setAttribute('x', bx.toFixed(2));
  body.setAttribute('y', by.toFixed(2));
  body.setAttribute('width', bw.toFixed(2));
  body.setAttribute('height', bh.toFixed(2));
  svg.appendChild(body);
  container.replaceChildren(svg);
}

class PageOptionDialog extends ModalDialog {
  private paraCheck!: HTMLInputElement;
  private ctrlCheck!: HTMLInputElement;
  private transparentCheck!: HTMLInputElement;

  constructor(private readonly services?: CommandServices) {
    super('옵션', 278);
  }

  override show(): void {
    super.show();
    this.dialog.classList.add('hwp-page-option-dialog');
    const footer = this.dialog.querySelector('.dialog-footer');
    const confirm = footer?.querySelector('.dialog-btn-primary');
    const cancel = footer?.querySelector('.dialog-btn:not(.dialog-btn-primary)');
    if (footer && confirm && cancel && confirm.compareDocumentPosition(cancel) & Node.DOCUMENT_POSITION_FOLLOWING) {
      footer.insertBefore(cancel, confirm);
    }
  }

  protected createBody(): HTMLElement {
    const body = el('div', 'hwp-po-body');
    const ctx = this.services?.getContext();
    body.appendChild(el('span', 'hwp-po-heading', '화면에 항상 표시할 서식 기호'));
    body.appendChild(el('span', 'hwp-po-rule'));
    const make = (labelText: string, cls: string, checked: boolean): HTMLInputElement => {
      const label = el('label', `hwp-po-check ${cls}`);
      const input = el('input');
      input.type = 'checkbox';
      input.checked = checked;
      label.append(input, el('span', undefined, labelText));
      body.appendChild(label);
      return input;
    };
    this.paraCheck = make('단락 기호', 'hwp-po-para', Boolean(ctx?.showParagraphMarks));
    this.ctrlCheck = make('조판 부호', 'hwp-po-ctrl', Boolean(ctx?.showControlCodes));
    const transparent = this.services?.wasm?.getShowTransparentBorders?.() ?? false;
    this.transparentCheck = make('투명선', 'hwp-po-transparent', Boolean(transparent));
    return body;
  }

  protected onConfirm(): boolean {
    const services = this.services;
    if (!services?.wasm) return true;
    const wasm = services.wasm;
    if (this.paraCheck.checked !== Boolean(services.getContext().showParagraphMarks)) {
      wasm.setShowParagraphMarks(this.paraCheck.checked);
      document.querySelectorAll('[data-cmd="view:para-mark"]').forEach((node) => node.classList.toggle('active', this.paraCheck.checked));
    }
    if (this.ctrlCheck.checked !== Boolean(services.getContext().showControlCodes)) {
      wasm.setShowControlCodes(this.ctrlCheck.checked);
      document.querySelectorAll('[data-cmd="view:ctrl-mark"]').forEach((node) => node.classList.toggle('active', this.ctrlCheck.checked));
    }
    if (this.transparentCheck.checked !== Boolean(wasm.getShowTransparentBorders())) {
      wasm.setShowTransparentBorders(this.transparentCheck.checked);
      document.querySelectorAll('[data-cmd="view:border-transparent"]').forEach((node) => node.classList.toggle('active', this.transparentCheck.checked));
    }
    services.eventBus.emit('document-view-changed');
    return true;
  }
}

export class PageSetupDialog extends ModalDialog {
  private wasm: WasmBridge;
  private eventBus: EventBus;
  private sectionIdx: number;
  private pageDef!: PageDef;

  // 페이지 tab controls
  private paperSelect!: HTMLSelectElement;
  private widthInput!: HTMLInputElement;
  private heightInput!: HTMLInputElement;
  private landscapeRadios!: HTMLInputElement[];
  private bindingSelect!: HTMLSelectElement;
  private initialBinding = 0;
  private bindingTouched = false;
  private marginInputs!: Record<string, HTMLInputElement>;
  private scopeSelect!: HTMLSelectElement;
  private layoutScopeSelect!: HTMLSelectElement;
  private layoutHeaderInput!: HTMLInputElement;
  private layoutFooterInput!: HTMLInputElement;
  private pagePreview!: HTMLElement;
  private layoutPreview!: HTMLElement;
  private tabButtons: HTMLButtonElement[] = [];
  private panes: HTMLElement[] = [];
  private activeTab: 'page' | 'layout' = 'page';
  private readonly steppers = new Map<HTMLInputElement, HTMLButtonElement[]>();

  constructor(wasm: WasmBridge, eventBus: EventBus, sectionIdx: number, private services?: CommandServices) {
    super(i18nText('dialog.pageSetup.matchesPaperPreset.title'), 540);
    this.wasm = wasm;
    this.eventBus = eventBus;
    this.sectionIdx = sectionIdx;
  }

  override show(): void {
    super.show();
    this.dialog.classList.add('hwp-page-dialog');
    const footer = this.dialog.querySelector('.dialog-footer');
    const confirm = footer?.querySelector('.dialog-btn-primary');
    const cancel = footer?.querySelector('.dialog-btn:not(.dialog-btn-primary)');
    if (footer && confirm && cancel && confirm.compareDocumentPosition(cancel) & Node.DOCUMENT_POSITION_FOLLOWING) {
      footer.insertBefore(cancel, confirm);
    }
    this.pageDef = this.wasm.getPageDef(this.sectionIdx);
    this.populateFields();
    this.showTab('page');
  }

  protected createBody(): HTMLElement {
    const body = el('div', 'hwp-pg-body');

    const tabs = el('div', 'hwp-pg-tabs');
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', '편집 용지');
    for (const [key, label] of [['page', '페이지'], ['layout', '레이아웃']] as const) {
      const tab = el('button', 'hwp-pg-tab', label);
      tab.type = 'button';
      tab.setAttribute('role', 'tab');
      tab.id = `hwp-pg-tab-${key}`;
      tab.setAttribute('aria-controls', `hwp-pg-pane-${key}`);
      tab.addEventListener('click', () => this.showTab(key));
      this.tabButtons.push(tab);
      tabs.appendChild(tab);
    }
    body.appendChild(tabs);

    const pagePane = el('div', 'hwp-pg-pane hwp-pg-page-pane');
    pagePane.id = 'hwp-pg-pane-page';
    pagePane.setAttribute('role', 'tabpanel');
    pagePane.setAttribute('aria-labelledby', 'hwp-pg-tab-page');
    const page = el('div', 'hwp-pg-page');
    pagePane.appendChild(page);
    this.buildPagePane(page);
    body.appendChild(pagePane);
    this.panes.push(pagePane);

    const layoutPane = el('div', 'hwp-pg-pane hwp-pg-layout-pane');
    layoutPane.id = 'hwp-pg-pane-layout';
    layoutPane.setAttribute('role', 'tabpanel');
    layoutPane.setAttribute('aria-labelledby', 'hwp-pg-tab-layout');
    const layout = el('div', 'hwp-pg-layout');
    layoutPane.appendChild(layout);
    this.buildLayoutPane(layout);
    body.appendChild(layoutPane);
    this.panes.push(layoutPane);

    return body;
  }

  private buildPagePane(page: HTMLElement): void {
    page.append(
      el('span', 'hwp-pg-heading hwp-pg-heading-page', '페이지'),
      el('span', 'hwp-pg-rule hwp-pg-rule-page'),
      el('span', 'hwp-pg-label hwp-pg-orient-label', '용지 방향:'),
      el('span', 'hwp-pg-label hwp-pg-paper-label', '용지 크기(P):'),
      el('span', 'hwp-pg-label hwp-pg-width-label', '너비(W):'),
      el('span', 'hwp-pg-label hwp-pg-height-label', '높이(E):'),
      el('span', 'hwp-pg-heading hwp-pg-heading-margin', '여백'),
      el('span', 'hwp-pg-rule hwp-pg-rule-margin'),
      el('span', 'hwp-pg-label hwp-pg-left-label', '왼쪽(L):'),
      el('span', 'hwp-pg-label hwp-pg-right-label', '오른쪽(R):'),
      el('span', 'hwp-pg-label hwp-pg-top-label', '위쪽(T):'),
      el('span', 'hwp-pg-label hwp-pg-bottom-label', '아래쪽(B):'),
      el('span', 'hwp-pg-label hwp-pg-header-label', '머리글:'),
      el('span', 'hwp-pg-label hwp-pg-footer-label', '바닥글:'),
      el('span', 'hwp-pg-label hwp-pg-gutter-label', '제본용 여백(G):'),
      el('span', 'hwp-pg-label hwp-pg-gutter-pos-label', '제본용 여백 위치(U):'),
      el('span', 'hwp-pg-heading hwp-pg-heading-preview', '미리보기'),
      el('span', 'hwp-pg-rule hwp-pg-rule-preview'),
      el('span', 'hwp-pg-label hwp-pg-scope-label', '적용 대상(Y):'),
    );

    // Orientation icon buttons + labels 아래
    this.landscapeRadios = [];
    for (const [i, key, text, cls] of [[0, 'portrait', '세로(V)', 'hwp-pg-orient-portrait'], [1, 'landscape', '가로(S)', 'hwp-pg-orient-landscape']] as const) {
      const card = el('label', `hwp-pg-orient-btn ${cls}`);
      const inp = el('input', 'hwp-pg-orient-radio');
      inp.type = 'radio';
      inp.name = 'orient';
      inp.value = key === 'landscape' ? 'true' : 'false';
      inp.addEventListener('change', () => this.onOrientChange());
      const icon = el('span', 'hwp-pg-orient-icon');
      appendSvgMarkup(icon, ORIENT_ICONS[key]);
      card.append(inp, icon);
      page.appendChild(card);
      this.landscapeRadios[i] = inp;
      page.appendChild(el('span', `hwp-pg-orient-text ${cls}-text`, text));
    }

    this.paperSelect = el('select', 'dialog-select hwp-pg-paper-select');
    for (const [name] of PAPER_PRESETS) {
      const opt = el('option', undefined, name);
      opt.value = name;
      this.paperSelect.appendChild(opt);
    }
    const customOpt = el('option', undefined, '사용자 지정 크기');
    customOpt.value = 'custom';
    this.paperSelect.appendChild(customOpt);
    this.paperSelect.addEventListener('change', () => this.onPaperChange());
    page.appendChild(this.paperSelect);

    this.widthInput = this.numberInput();
    page.appendChild(this.unitField(this.widthInput, 'hwp-pg-width-field'));
    this.heightInput = this.numberInput();
    page.appendChild(this.unitField(this.heightInput, 'hwp-pg-height-field'));

    const marginFields: [string, string][] = [
      ['marginLeft', 'hwp-pg-left-field'],
      ['marginRight', 'hwp-pg-right-field'],
      ['marginTop', 'hwp-pg-top-field'],
      ['marginBottom', 'hwp-pg-bottom-field'],
      ['marginHeader', 'hwp-pg-header-field'],
      ['marginFooter', 'hwp-pg-footer-field'],
      ['marginGutter', 'hwp-pg-gutter-field'],
    ];
    this.marginInputs = {} as Record<string, HTMLInputElement>;
    for (const [key, cls] of marginFields) {
      const input = this.numberInput();
      this.marginInputs[key] = input;
      const field = this.unitField(input, cls);
      page.appendChild(field);
      if (key === 'marginHeader' || key === 'marginFooter') {
        input.addEventListener('input', () => this.syncLayoutFromPage());
      }
    }

    this.bindingSelect = el('select', 'sb-combo dialog-select hwp-pg-binding-select');
    this.bindingSelect.setAttribute('aria-label', '제본용 여백 위치');
    for (const [value, label] of [['0', '왼쪽'], ['2', '위쪽']] as const) {
      const opt = el('option', undefined, label);
      opt.value = value;
      this.bindingSelect.appendChild(opt);
    }
    this.bindingSelect.addEventListener('change', () => { this.bindingTouched = true; });
    page.appendChild(this.bindingSelect);

    this.pagePreview = el('div', 'hwp-pg-preview hwp-pg-preview-page');
    page.appendChild(this.pagePreview);

    this.scopeSelect = el('select', 'sb-combo dialog-select hwp-pg-scope-select');
    for (const [val, text] of [['all', '문서 전체'], ['new-section', '새 구역으로']] as const) {
      const opt = el('option', undefined, text);
      opt.value = val;
      this.scopeSelect.appendChild(opt);
    }
    this.scopeSelect.addEventListener('change', () => { if (this.layoutScopeSelect) this.layoutScopeSelect.value = this.scopeSelect.value; });
    page.appendChild(this.scopeSelect);

    const printOptions = el('button', 'dialog-btn hwp-pg-print-options', '인쇄 옵션(O)...');
    printOptions.type = 'button';
    printOptions.addEventListener('click', () => new PageOptionDialog(this.services).show());
    page.appendChild(printOptions);
  }

  private buildLayoutPane(layout: HTMLElement): void {
    layout.append(
      el('span', 'hwp-pg-heading hwp-pg-layout-heading-section', '\u00a0구역'),
      el('span', 'hwp-pg-rule hwp-pg-layout-rule-section'),
      el('span', 'hwp-pg-label hwp-pg-layout-section-label', '구역 시작(R):'),
      el('span', 'hwp-pg-heading hwp-pg-layout-heading-hf', '머리글 및 바닥글'),
      el('span', 'hwp-pg-rule hwp-pg-layout-rule-hf'),
      el('span', 'hwp-pg-label hwp-pg-layout-edge-label', '가장자리에서'),
      el('span', 'hwp-pg-label hwp-pg-layout-header-label', '머리글(H):'),
      el('span', 'hwp-pg-label hwp-pg-layout-footer-label', '바닥글(F):'),
      el('span', 'hwp-pg-heading hwp-pg-layout-heading-text', '텍스트 방향'),
      el('span', 'hwp-pg-rule hwp-pg-layout-rule-text'),
      el('span', 'hwp-pg-label hwp-pg-layout-direction-label', '방향:'),
      el('span', 'hwp-pg-label hwp-pg-layout-column-label', '단 개수(C):'),
      el('span', 'hwp-pg-heading hwp-pg-layout-heading-preview', '미리보기'),
      el('span', 'hwp-pg-rule hwp-pg-layout-rule-preview'),
      el('span', 'hwp-pg-label hwp-pg-layout-scope-label', '적용 대상(Y):'),
    );

    const sectionSelect = el('select', 'sb-combo dialog-select hwp-pg-layout-section-select');
    sectionSelect.setAttribute('aria-label', '구역 시작');
    const cont = el('option', undefined, '이어서');
    cont.value = 'continue';
    sectionSelect.appendChild(cont);
    sectionSelect.disabled = true;
    layout.appendChild(sectionSelect);

    for (const [text, cls, disabled] of [
      ['짝수와 홀수 페이지를 다르게 지정(O)', 'hwp-pg-layout-odd-even', true],
      ['첫 페이지를 다르게 지정(P)', 'hwp-pg-layout-first-page', true],
    ] as const) {
      const label = el('label', `hwp-pg-check ${cls}`);
      const input = el('input');
      input.type = 'checkbox';
      input.disabled = disabled;
      label.append(input, el('span', undefined, text));
      layout.appendChild(label);
    }

    this.layoutHeaderInput = this.numberInput();
    layout.appendChild(this.unitField(this.layoutHeaderInput, 'hwp-pg-layout-header-field'));
    this.layoutFooterInput = this.numberInput();
    layout.appendChild(this.unitField(this.layoutFooterInput, 'hwp-pg-layout-footer-field'));
    for (const input of [this.layoutHeaderInput, this.layoutFooterInput]) {
      input.addEventListener('input', () => this.syncPageFromLayout(input));
    }

    for (const [text, cls] of [['가로(Z)', 'hwp-pg-layout-horizontal'], ['세로(V)', 'hwp-pg-layout-vertical']] as const) {
      const label = el('label', `hwp-pg-dir-option ${cls}`);
      const input = el('input');
      input.type = 'radio';
      input.name = 'hwp-pg-layout-direction';
      input.disabled = true;
      label.append(input, el('span', undefined, text));
      layout.appendChild(label);
    }

    const columnsInput = this.numberInput();
    columnsInput.value = '1';
    columnsInput.disabled = true;
    layout.appendChild(this.unitField(columnsInput, 'hwp-pg-layout-column-field', true, ''));

    this.layoutPreview = el('div', 'hwp-pg-preview hwp-pg-preview-layout');
    layout.appendChild(this.layoutPreview);

    this.layoutScopeSelect = el('select', 'sb-combo dialog-select hwp-pg-layout-scope-select');
    for (const [val, text] of [['all', '문서 전체'], ['new-section', '새 구역으로']] as const) {
      const opt = el('option', undefined, text);
      opt.value = val;
      this.layoutScopeSelect.appendChild(opt);
    }
    this.layoutScopeSelect.addEventListener('change', () => { this.scopeSelect.value = this.layoutScopeSelect.value; });
    layout.appendChild(this.layoutScopeSelect);

    for (const [text, cls] of [['테두리...', 'hwp-pg-layout-border'], ['줄 번호...', 'hwp-pg-layout-line-number']] as const) {
      const button = el('button', `dialog-btn ${cls}`, text);
      button.type = 'button';
      button.disabled = true;
      layout.appendChild(button);
    }
  }

  private numberInput(): HTMLInputElement {
    const inp = el('input', 'dialog-input hwp-pg-input');
    inp.type = 'number';
    inp.step = '0.1';
    inp.min = '0';
    inp.dataset.step = '1';
    inp.addEventListener('change', () => {
      if (inp.value === '') return;
      const min = inp.min !== '' ? parseFloat(inp.min) : -Infinity;
      const max = inp.max !== '' ? parseFloat(inp.max) : Infinity;
      const v = parseFloat(inp.value);
      if (!Number.isFinite(v)) return;
      const clamped = Math.min(max, Math.max(min, v));
      if (clamped !== v) inp.value = String(clamped);
      fitValueWidth(inp);
      this.updatePreview();
    });
    inp.addEventListener('input', () => { fitValueWidth(inp); this.updatePreview(); });
    return inp;
  }

  private unitField(input: HTMLInputElement, cls: string, disabled = false, unit = 'mm'): HTMLElement {
    const field = el('div', `hwp-unit-field ${cls}`);
    const box = el('div', 'hwp-unit-box');
    box.appendChild(input);
    if (unit) box.appendChild(el('span', 'dialog-unit', unit));
    field.appendChild(box);
    field.appendChild(this.createStepper(input));
    if (disabled) {
      for (const button of this.steppers.get(input) ?? []) button.disabled = true;
    }
    return field;
  }

  private createStepper(input: HTMLInputElement): HTMLElement {
    const wrap = el('span', 'hwp-stepper');
    const up = el('button', 'hwp-step hwp-step-up');
    up.type = 'button';
    up.setAttribute('aria-label', '값 올리기');
    const down = el('button', 'hwp-step hwp-step-down');
    down.type = 'button';
    down.setAttribute('aria-label', '값 내리기');
    const bump = (sign: number) => {
      if (input.disabled) return;
      const step = Number(input.dataset.step || input.step) || 1;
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

  private showTab(tab: 'page' | 'layout'): void {
    this.activeTab = tab;
    for (const button of this.tabButtons) {
      const on = button.id === `hwp-pg-tab-${tab}`;
      button.classList.toggle('active', on);
      button.setAttribute('aria-selected', on ? 'true' : 'false');
      button.tabIndex = on ? 0 : -1;
    }
    this.panes.forEach((pane, index) => {
      const on = (index === 0 && tab === 'page') || (index === 1 && tab === 'layout');
      pane.hidden = !on;
    });
    this.updatePreview();
  }

  private syncLayoutFromPage(): void {
    if (!this.layoutHeaderInput) return;
    const header = this.marginInputs['marginHeader']?.value ?? '';
    const footer = this.marginInputs['marginFooter']?.value ?? '';
    if (this.layoutHeaderInput.value !== header) this.layoutHeaderInput.value = header;
    if (this.layoutFooterInput.value !== footer) this.layoutFooterInput.value = footer;
  }

  private syncPageFromLayout(source: HTMLInputElement): void {
    const target = source === this.layoutHeaderInput ? this.marginInputs['marginHeader'] : this.marginInputs['marginFooter'];
    if (target && target.value !== source.value) target.value = source.value;
    this.updatePreview();
  }

  private updatePreview(): void {
    if (!this.pagePreview || !this.widthInput) return;
    const landscape = this.landscapeRadios?.[1]?.checked ?? false;
    let width = parseFloat(this.widthInput.value) || 210;
    let height = parseFloat(this.heightInput.value) || 297;
    if (landscape) [width, height] = [Math.max(width, height), Math.min(width, height)];
    const margins = [
      parseFloat(this.marginInputs?.['marginLeft']?.value ?? '0') || 0,
      parseFloat(this.marginInputs?.['marginRight']?.value ?? '0') || 0,
      parseFloat(this.marginInputs?.['marginTop']?.value ?? '0') || 0,
      parseFloat(this.marginInputs?.['marginBottom']?.value ?? '0') || 0,
    ];
    renderPreview(this.pagePreview, width, height, margins);
    if (this.layoutPreview) renderPreview(this.layoutPreview, width, height, margins);
  }

  private populateFields(): void {
    const pd = this.pageDef;
    // 용지 종류 매칭
    let w = pd.width;
    let h = pd.height;
    if (pd.landscape) { [w, h] = [h, w]; }

    const matched = PAPER_PRESETS.find(([, pw, ph]) =>
      matchesPaperPreset(pd.width, pd.height, pw, ph)
    );
    this.paperSelect.value = matched ? matched[0] : 'custom';
    this.widthInput.value = hwpunitToMm(w).toFixed(1);
    this.heightInput.value = hwpunitToMm(h).toFixed(1);
    this.widthInput.disabled = !!matched;
    this.heightInput.disabled = !!matched;
    this.setStepperDisabled(this.widthInput, !!matched);
    this.setStepperDisabled(this.heightInput, !!matched);

    // 방향
    this.landscapeRadios[pd.landscape ? 1 : 0].checked = true;
    this.updateIconRadioState('orient');

    // 제본용 여백 위치: 참조 팝업 문구는 왼쪽·위쪽 두 가지다. 맞쪽(1) 문서는 그대로 열어 두고
    // 사용자가 팝업을 바꾸지 않으면 저장할 때 원래 값을 유지한다.
    this.initialBinding = Math.min(pd.binding, 2);
    this.bindingTouched = false;
    this.bindingSelect.value = this.initialBinding === 2 ? '2' : '0';

    // 여백
    this.marginInputs['marginTop'].value = hwpunitToMm(pd.marginTop).toFixed(1);
    this.marginInputs['marginBottom'].value = hwpunitToMm(pd.marginBottom).toFixed(1);
    this.marginInputs['marginLeft'].value = hwpunitToMm(pd.marginLeft).toFixed(1);
    this.marginInputs['marginRight'].value = hwpunitToMm(pd.marginRight).toFixed(1);
    this.marginInputs['marginHeader'].value = hwpunitToMm(pd.marginHeader).toFixed(1);
    this.marginInputs['marginFooter'].value = hwpunitToMm(pd.marginFooter).toFixed(1);
    this.marginInputs['marginGutter'].value = hwpunitToMm(pd.marginGutter).toFixed(1);
    this.syncLayoutFromPage();
    this.refreshValueWidths();
    this.updatePreview();
  }

  private refreshValueWidths(): void {
    this.dialog.querySelectorAll<HTMLInputElement>('.hwp-unit-box input').forEach(fitValueWidth);
  }

  private onPaperChange(): void {
    const val = this.paperSelect.value;
    const preset = PAPER_PRESETS.find(([name]) => name === val);
    if (preset) {
      const landscape = this.landscapeRadios[1].checked;
      const [w, h] = landscape ? [preset[2], preset[1]] : [preset[1], preset[2]];
      this.widthInput.value = hwpunitToMm(w).toFixed(1);
      this.heightInput.value = hwpunitToMm(h).toFixed(1);
      this.widthInput.disabled = true;
      this.heightInput.disabled = true;
    } else {
      this.widthInput.disabled = false;
      this.heightInput.disabled = false;
    }
    this.setStepperDisabled(this.widthInput, this.widthInput.disabled);
    this.setStepperDisabled(this.heightInput, this.heightInput.disabled);
    fitValueWidth(this.widthInput);
    fitValueWidth(this.heightInput);
    this.updatePreview();
  }

  private onOrientChange(): void {
    const w = this.widthInput.value;
    this.widthInput.value = this.heightInput.value;
    this.heightInput.value = w;
    fitValueWidth(this.widthInput);
    fitValueWidth(this.heightInput);
    this.updateIconRadioState('orient');
    this.updatePreview();
  }

  private updateIconRadioState(groupName: string): void {
    if (groupName !== 'orient') return;
    for (const r of this.landscapeRadios) {
      r.closest('.hwp-pg-orient-btn')?.classList.toggle('selected', r.checked);
    }
  }

  protected onConfirm(): boolean {
    const landscape = this.landscapeRadios[1].checked;
    let w = mmToHwpunit(parseFloat(this.widthInput.value) || 0);
    let h = mmToHwpunit(parseFloat(this.heightInput.value) || 0);
    if (landscape) { [w, h] = [h, w]; }

    const newDef: PageDef = {
      width: w,
      height: h,
      marginLeft: mmToHwpunit(parseFloat(this.marginInputs['marginLeft'].value) || 0),
      marginRight: mmToHwpunit(parseFloat(this.marginInputs['marginRight'].value) || 0),
      marginTop: mmToHwpunit(parseFloat(this.marginInputs['marginTop'].value) || 0),
      marginBottom: mmToHwpunit(parseFloat(this.marginInputs['marginBottom'].value) || 0),
      marginHeader: mmToHwpunit(parseFloat(this.marginInputs['marginHeader'].value) || 0),
      marginFooter: mmToHwpunit(parseFloat(this.marginInputs['marginFooter'].value) || 0),
      marginGutter: mmToHwpunit(parseFloat(this.marginInputs['marginGutter'].value) || 0),
      landscape,
      binding: !this.bindingTouched && this.initialBinding === 1
        ? 1
        : (parseInt(this.bindingSelect.value, 10) || 0),
    };

    const violation = pageBodyViolation(newDef);
    if (violation) {
      showToast({ message: violation });
      return false;
    }

    const apply = () => this.wasm.setPageDef(this.sectionIdx, newDef);
    return applyThroughRouter({
      services: this.services,
      label: 'PageSetupDialog',
      operationType: 'pageSetup',
      operation: (ih) => { apply(); return ih.getCursorPosition(); },
      fallback: () => { if (apply().ok) this.eventBus.emit('document-changed'); },
    });
  }
}
