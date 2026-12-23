// ConsorsOffice: 줄/칸 추가하기 and 줄/칸 지우기 dialogs (layout reference PD-613).
// 추가하기 is 289×399 with a 줄/칸 수: box and stepper above four directional icon tiles
// (위쪽·아래쪽·왼쪽·오른쪽) and 취소→확인 50×24. 지우기 is 186×214 with 칸 지우기 and
// 줄 지우기 icon rows and 취소→확인 50×24. Both keep the 12px/24px control tokens.
import { ModalDialog } from '@/ui/dialog';

import { t } from '@/i18n/index.ts';

export type TableInsertRowColumnMode = 'row-above' | 'row-below' | 'col-left' | 'col-right';
export type TableDeleteRowColumnMode = 'row' | 'col';

export interface TableInsertRowColumnResult {
  mode: TableInsertRowColumnMode;
  count: number;
}

export interface TableDeleteRowColumnResult {
  mode: TableDeleteRowColumnMode;
}

const MAX_INSERT_COUNT = 63;
const MIN_INSERT_COUNT = 1;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function clampInsertCount(value: string): number {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return 1;
  return Math.max(MIN_INSERT_COUNT, Math.min(MAX_INSERT_COUNT, n));
}

function tableGlyph(kind: 'top' | 'bottom' | 'left' | 'right' | 'delete-col' | 'delete-row'): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 32 32');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const add = (tag: string, attrs: Record<string, string>) => {
    const node = document.createElementNS(ns, tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    svg.appendChild(node);
  };
  const grid = (x: number, y: number, w: number, h: number) => {
    add('rect', { x: String(x), y: String(y), width: String(w), height: String(h), rx: '1', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.4' });
    add('path', { d: `M${x + w / 2} ${y}V${y + h}M${x} ${y + h / 2}H${x + w}`, fill: 'none', stroke: 'currentColor', 'stroke-width': '1.4' });
  };
  const arrow = (d: string) => add('path', { d, fill: 'currentColor' });
  if (kind === 'top') {
    grid(8, 14, 16, 13);
    arrow('M16 3l5 6h-3v4h-4v-4h-3z');
  } else if (kind === 'bottom') {
    grid(8, 5, 16, 13);
    arrow('M16 29l-5-6h3v-4h4v4h3z');
  } else if (kind === 'left') {
    grid(14, 8, 13, 16);
    arrow('M3 16l6-5v3h4v4H9v3z');
  } else if (kind === 'right') {
    grid(5, 8, 13, 16);
    arrow('M29 16l-6 5v-3h-4v-4h4v-3z');
  } else if (kind === 'delete-col') {
    grid(4, 4, 17, 18);
    add('path', { d: 'M12.5 4V22', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.4', 'stroke-dasharray': '2.5 2' });
    add('circle', { cx: '23', cy: '23', r: '5', class: 'hwp-glyph-badge', stroke: 'currentColor', 'stroke-width': '1.3', fill: 'none' });
    add('path', { d: 'M20.5 23h5', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round' });
  } else {
    grid(4, 4, 18, 17);
    add('path', { d: 'M4 12.5H22', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.4', 'stroke-dasharray': '2.5 2' });
    add('circle', { cx: '23', cy: '23', r: '5', class: 'hwp-glyph-badge', stroke: 'currentColor', 'stroke-width': '1.3', fill: 'none' });
    add('path', { d: 'M20.5 23h5', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round' });
  }
  return svg;
}

export class TableInsertRowColumnDialog extends ModalDialog {
  onApply: ((result: TableInsertRowColumnResult) => void) | null = null;

  private mode: TableInsertRowColumnMode;
  private countInput!: HTMLInputElement;
  private choiceButtons: HTMLButtonElement[] = [];

  constructor(defaultMode: TableInsertRowColumnMode = 'row-above') {
    super(t('dialog.tableRowColumn.clampInsertCount.title'), 289);
    this.mode = defaultMode;
  }

  override show(): void {
    super.show();
    this.dialog.classList.add('hwp-rc-dialog');
    const footer = this.dialog.querySelector('.dialog-footer');
    const confirm = footer?.querySelector('.dialog-btn-primary');
    const cancel = footer?.querySelector('.dialog-btn:not(.dialog-btn-primary)');
    if (footer && confirm && cancel && confirm.compareDocumentPosition(cancel) & Node.DOCUMENT_POSITION_FOLLOWING) {
      footer.insertBefore(cancel, confirm);
    }
    this.countInput.focus();
    this.countInput.select();
  }

  protected shouldConfirmOnEnter(target: HTMLElement): boolean {
    return target === this.countInput;
  }

  protected createBody(): HTMLElement {
    const body = el('div', 'hwp-rc-body');

    const countLabel = el('label', 'hwp-rc-count-label', t('dialog.tableRowColumn.countLabel.text'));
    countLabel.htmlFor = 'hwp-rc-count';
    body.appendChild(countLabel);

    const field = el('div', 'hwp-rc-count-field');
    this.countInput = el('input', 'dialog-input hwp-rc-count');
    this.countInput.id = 'hwp-rc-count';
    this.countInput.type = 'number';
    this.countInput.min = String(MIN_INSERT_COUNT);
    this.countInput.max = String(MAX_INSERT_COUNT);
    this.countInput.step = '1';
    this.countInput.value = '1';
    this.countInput.addEventListener('input', () => {
      this.countInput.value = String(clampInsertCount(this.countInput.value));
    });
    field.appendChild(this.countInput);
    field.appendChild(this.stepper());
    body.appendChild(field);

    const choices: { mode: TableInsertRowColumnMode; kind: 'top' | 'bottom' | 'left' | 'right'; label: string; className: string }[] = [
      { mode: 'row-above', kind: 'top', label: '위쪽', className: 'hwp-rc-top' },
      { mode: 'row-below', kind: 'bottom', label: '아래쪽', className: 'hwp-rc-bottom' },
      { mode: 'col-left', kind: 'left', label: '왼쪽', className: 'hwp-rc-left' },
      { mode: 'col-right', kind: 'right', label: '오른쪽', className: 'hwp-rc-right' },
    ];
    for (const choice of choices) {
      const button = el('button', `hwp-rc-choice ${choice.className}`);
      button.type = 'button';
      button.dataset.mode = choice.mode;
      button.setAttribute('aria-label', choice.label);
      button.appendChild(tableGlyph(choice.kind));
      button.addEventListener('click', () => this.selectMode(choice.mode));
      this.choiceButtons.push(button);
      body.appendChild(button);
      const caption = el('span', `hwp-rc-caption hwp-rc-caption-${choice.className.replace('hwp-rc-', '')}`, choice.label);
      caption.dataset.mode = choice.mode;
      body.appendChild(caption);
    }
    this.syncMode();
    return body;
  }

  private stepper(): HTMLElement {
    const stepper = el('span', 'hwp-stepper hwp-rc-stepper');
    const up = el('button', 'hwp-step hwp-step-up');
    up.type = 'button';
    up.setAttribute('aria-label', '줄/칸 수 올리기');
    const down = el('button', 'hwp-step hwp-step-down');
    down.type = 'button';
    down.setAttribute('aria-label', '줄/칸 수 내리기');
    up.addEventListener('click', () => this.bump(1));
    down.addEventListener('click', () => this.bump(-1));
    stepper.append(up, down);
    return stepper;
  }

  private bump(delta: number): void {
    const next = clampInsertCount(String(clampInsertCount(this.countInput.value) + delta));
    this.countInput.value = String(next);
    this.countInput.dispatchEvent(new Event('input', { bubbles: true }));
    this.countInput.dispatchEvent(new Event('change', { bubbles: true }));
  }

  private selectMode(mode: TableInsertRowColumnMode): void {
    this.mode = mode;
    this.syncMode();
  }

  private syncMode(): void {
    for (const button of this.choiceButtons) {
      const selected = button.dataset.mode === this.mode;
      button.classList.toggle('is-selected', selected);
      button.setAttribute('aria-pressed', String(selected));
    }
  }

  protected onConfirm(): void {
    this.onApply?.({
      mode: this.mode,
      count: clampInsertCount(this.countInput.value),
    });
  }
}

export class TableDeleteRowColumnDialog extends ModalDialog {
  onApply: ((result: TableDeleteRowColumnResult) => void) | null = null;

  private mode: TableDeleteRowColumnMode;
  private choiceButtons: HTMLButtonElement[] = [];

  constructor(defaultMode: TableDeleteRowColumnMode = 'row') {
    super(t('dialog.tableRowColumn.onConfirm.title'), 186);
    this.mode = defaultMode;
  }

  override show(): void {
    super.show();
    this.dialog.classList.add('hwp-rd-dialog');
    const footer = this.dialog.querySelector('.dialog-footer');
    const confirm = footer?.querySelector('.dialog-btn-primary');
    const cancel = footer?.querySelector('.dialog-btn:not(.dialog-btn-primary)');
    if (footer && confirm && cancel && confirm.compareDocumentPosition(cancel) & Node.DOCUMENT_POSITION_FOLLOWING) {
      footer.insertBefore(cancel, confirm);
    }
  }

  protected createBody(): HTMLElement {
    const body = el('div', 'hwp-rd-body');
    const choices: { mode: TableDeleteRowColumnMode; kind: 'delete-col' | 'delete-row'; label: string; className: string }[] = [
      { mode: 'col', kind: 'delete-col', label: '칸 지우기', className: 'hwp-rd-col' },
      { mode: 'row', kind: 'delete-row', label: '줄 지우기', className: 'hwp-rd-row' },
    ];
    for (const choice of choices) {
      const button = el('button', `hwp-rd-choice ${choice.className}`);
      button.type = 'button';
      button.dataset.mode = choice.mode;
      button.setAttribute('aria-label', choice.label);
      button.appendChild(tableGlyph(choice.kind));
      button.addEventListener('click', () => this.selectMode(choice.mode));
      this.choiceButtons.push(button);
      body.appendChild(button);
      body.appendChild(el('span', `hwp-rd-caption hwp-rd-caption-${choice.className.replace('hwp-rd-', '')}`, choice.label));
    }
    this.syncMode();
    return body;
  }

  private selectMode(mode: TableDeleteRowColumnMode): void {
    this.mode = mode;
    this.syncMode();
  }

  private syncMode(): void {
    for (const button of this.choiceButtons) {
      const selected = button.dataset.mode === this.mode;
      button.classList.toggle('is-selected', selected);
      button.setAttribute('aria-pressed', String(selected));
    }
  }

  protected onConfirm(): void {
    this.onApply?.({ mode: this.mode });
  }
}
