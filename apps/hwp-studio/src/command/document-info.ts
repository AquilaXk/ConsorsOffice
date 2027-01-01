// ConsorsOffice: 파일 > 문서 정보 (PD-564, PD-1117, PD-1127).
// 5-tab dialog matching reference captures: 일반 | 문서 요약 (default) | 문서 통계 | 글꼴 정보 | 그림 정보.
// Saving writes summary fields through `setDocumentSummary` so HWP5 SummaryInformation and HWPX metadata persist them.
// PD-1127: every input/textarea/combo carries an explicit content-type width token (`sm`/`md`/`lg`/`xl`/`full`)
// verified at runtime against --control-width-*.
import { ModalDialog } from '@/ui/dialog';
import { showToast } from '@/ui/toast';
import { orderDialogFooterCancelFirst } from '../ui/dialog-footer.ts';
import type { CommandDef, CommandServices } from '@/command/types';
import { readConvertBlock } from './char-convert.ts';
import {
  DOCUMENT_INFO_MAX_FIELD,
  DOCUMENT_INFO_TABS,
  FONT_LANGUAGE_OPTIONS,
  computeSelectionStatistics,
  documentGeneralRows,
  documentStatisticsRows,
  fileStemOf,
  formatKoreanDate,
  readDocumentInfo,
  readDocumentSummary,
  validateDocumentSummary,
  type DocumentInfoSummary,
  type DocumentInfoTabId,
  type DocumentStatistics,
  type DocumentSummaryFields,
} from './document-info-model.ts';

export const DOCUMENT_INFO_COMMAND_ID = 'file:document-info';

type ControlWidthToken = 'sm' | 'md' | 'lg' | 'xl' | 'full';

/** PD-1127: content-type width token per 일반 tab row (종류·위치·크기 / 문서·프로그램 버전 / 만든·수정한·사용한 날짜). */
const GENERAL_ROW_WIDTH_TOKENS: readonly ControlWidthToken[] = [
  'md',   // 0: 종류 (HWP 5.0 문서 등)
  'full', // 1: 위치 (폴더 경로)
  'lg',   // 2: 크기 (16.00 KB (16,384 Byte))
  'sm',   // 3: 문서 버전 (5.1.0.1)
  'sm',   // 4: 프로그램 버전 (0.4.0)
  'xl',   // 5: 만든 날짜
  'xl',   // 6: 수정한 날짜
  'xl',   // 7: 사용한 날짜
];

const SVG_NS = 'http://www.w3.org/2000/svg';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string>): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

/** 1:1 TrueType "TT" list icon matching the reference 글꼴 정보 font list. */
function makeTrueTypeIcon(): SVGSVGElement {
  const svg = svgEl('svg', { viewBox: '0 0 16 14', width: '16', height: '14', 'aria-hidden': 'true', class: 'doc-info-tt-icon' });
  const t1 = svgEl('text', { x: '1', y: '10.5', 'font-family': 'serif', 'font-size': '10.5', 'font-weight': '700', fill: 'currentColor', opacity: '0.72' });
  t1.textContent = 'T';
  const t2 = svgEl('text', { x: '6.5', y: '12.5', 'font-family': 'serif', 'font-size': '10.5', 'font-weight': '700', fill: 'var(--accent-strong, #0e7490)' });
  t2.textContent = 'T';
  svg.append(t1, t2);
  return svg;
}

/** Neutral document page icon for the 일반 tab header matching the reference layout. */
function makeDocumentPageIcon(): SVGSVGElement {
  const svg = svgEl('svg', { viewBox: '0 0 24 28', width: '24', height: '28', 'aria-hidden': 'true', class: 'doc-info-doc-icon' });
  svg.append(
    svgEl('path', {
      d: 'M3 2h12l6 6v18H3z',
      fill: 'var(--color-surface, #fff)',
      stroke: 'var(--color-border-input, #8c959f)',
      'stroke-width': '1.25',
      'stroke-linejoin': 'round',
    }),
    svgEl('path', {
      d: 'M15 2v6h6',
      fill: 'none',
      stroke: 'var(--color-border-input, #8c959f)',
      'stroke-width': '1.25',
      'stroke-linejoin': 'round',
    }),
    svgEl('path', {
      d: 'M6.5 13h11M6.5 17h11M6.5 21h7',
      fill: 'none',
      stroke: 'var(--ui-text-muted, #6e7781)',
      'stroke-width': '1.25',
      'stroke-linecap': 'round',
    }),
  );
  return svg;
}

/** Single chevron-down icon (10x10) for toolbar menu buttons. */
function makeChevronDownIcon(): SVGSVGElement {
  const svg = svgEl('svg', { viewBox: '0 0 16 16', width: '10', height: '10', 'aria-hidden': 'true', class: 'doc-info-btn-chevron' });
  svg.appendChild(svgEl('path', {
    d: 'M4 6l4 4 4-4',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': '1.6',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
  }));
  return svg;
}

/** Picture icon for 그림 삽입 button on 그림 정보 tab. */
function makeImageInsertIcon(): SVGSVGElement {
  const svg = svgEl('svg', { viewBox: '0 0 16 16', width: '13', height: '13', 'aria-hidden': 'true', class: 'doc-info-btn-icon' });
  svg.append(
    svgEl('rect', { x: '2', y: '3', width: '12', height: '10', rx: '1.2', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.3' }),
    svgEl('circle', { cx: '5.5', cy: '6.2', r: '1.1', fill: 'currentColor' }),
    svgEl('path', { d: 'M3 11.5l3-3 2.2 2.2 1.8-1.8 3 2.6', fill: 'none', stroke: 'var(--accent-strong, #0e7490)', 'stroke-width': '1.3', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
  );
  return svg;
}

/** Floppy-save icon for 저장 button on 그림 정보 tab. */
function makeImageSaveIcon(): SVGSVGElement {
  const svg = svgEl('svg', { viewBox: '0 0 16 16', width: '13', height: '13', 'aria-hidden': 'true', class: 'doc-info-btn-icon' });
  svg.appendChild(svgEl('path', {
    d: 'M3 2.5h8.2l2.3 2.3v8.7H3zM5.5 2.5v3.5h5V2.5M5.5 13.5v-4h5v4',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': '1.25',
    'stroke-linejoin': 'round',
  }));
  return svg;
}

/** 1:1 font-replace icon matching the official help icon (TT with curved swap arrow). */
function makeFontReplaceIcon(): SVGSVGElement {
  const svg = svgEl('svg', { viewBox: '0 0 20 16', width: '18', height: '14', 'aria-hidden': 'true' });
  const t1 = svgEl('text', { x: '1', y: '10.5', 'font-family': 'serif', 'font-size': '9.5', 'font-weight': '700', fill: 'currentColor' });
  t1.textContent = 'T';
  const t2 = svgEl('text', { x: '12', y: '14.8', 'font-family': 'serif', 'font-size': '9.5', 'font-weight': '700', fill: 'var(--accent-strong, #0e7490)' });
  t2.textContent = 'T';
  const arrow = svgEl('path', {
    d: 'M7 3.2 C10.5 1.8 13.8 2.8 14.8 5.2 M12.4 4.4 L15.0 5.4 L15.6 2.8',
    fill: 'none',
    stroke: 'var(--accent-strong, #0e7490)',
    'stroke-width': '1.35',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
  });
  svg.append(t1, t2, arrow);
  return svg;
}

export class DocumentInfoDialog extends ModalDialog {
  private inputs: Partial<Record<'title' | 'author' | 'subject' | 'date', HTMLInputElement>> = {};
  private textareas: Partial<Record<'keywords' | 'description', HTMLTextAreaElement>> = {};
  private tabButtons = new Map<DocumentInfoTabId, HTMLButtonElement>();
  private tabPanels = new Map<DocumentInfoTabId, HTMLElement>();
  private activeTab: DocumentInfoTabId = 'summary';
  private saving = false;

  constructor(
    private readonly summary: DocumentInfoSummary,
    private readonly selectionStats: DocumentStatistics,
    private readonly services: CommandServices,
  ) {
    super('문서 정보', 500);
  }

  protected createBody(): HTMLElement {
    const root = el('div', 'doc-info-dialog');
    const tabBar = el('div', 'dialog-tabs doc-info-tabs');
    tabBar.setAttribute('role', 'tablist');
    const panelsWrap = el('div', 'doc-info-panels');

    const builders: Record<DocumentInfoTabId, () => HTMLElement> = {
      general: () => this.buildGeneralTab(),
      summary: () => this.buildSummaryTab(),
      statistics: () => this.buildStatisticsTab(),
      fonts: () => this.buildFontsTab(),
      images: () => this.buildImagesTab(),
    };

    for (const [id, label] of DOCUMENT_INFO_TABS) {
      const btn = el('button', 'dialog-tab', label);
      btn.type = 'button';
      btn.dataset.tab = id;
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', String(id === this.activeTab));
      if (id === this.activeTab) btn.classList.add('active');
      btn.addEventListener('click', () => this.selectTab(id));
      tabBar.appendChild(btn);
      this.tabButtons.set(id, btn);

      const panel = el('div', 'dialog-tab-panel doc-info-tab-panel');
      panel.dataset.tab = id;
      panel.setAttribute('role', 'tabpanel');
      if (id === this.activeTab) panel.classList.add('active');
      panel.appendChild(builders[id]());
      panelsWrap.appendChild(panel);
      this.tabPanels.set(id, panel);
    }

    root.append(tabBar, panelsWrap);
    return root;
  }

  private selectTab(id: DocumentInfoTabId): void {
    this.activeTab = id;
    for (const [tabId, btn] of this.tabButtons) {
      const active = tabId === id;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    }
    for (const [tabId, panel] of this.tabPanels) {
      panel.classList.toggle('active', tabId === id);
    }
  }

  private buildGeneralTab(): HTMLElement {
    const wrap = el('div', 'doc-info-general-wrap');

    // Top row: neutral document icon + read-only file stem box (matches reference 일반 tab capture).
    const head = el('div', 'doc-info-general-head');
    head.appendChild(makeDocumentPageIcon());
    const nameInput = el('input', 'dialog-input doc-info-input');
    nameInput.type = 'text';
    nameInput.readOnly = true;
    nameInput.dataset.widthToken = 'full';
    nameInput.value = fileStemOf(this.summary.fileName);
    nameInput.setAttribute('aria-label', '파일 이름');
    head.appendChild(nameInput);
    wrap.appendChild(head);

    const rows = documentGeneralRows(this.summary);
    const groups: readonly (readonly [number, number])[] = [
      [0, 3], // 종류, 위치, 크기
      [3, 5], // 문서 버전, 프로그램 버전
      [5, 8], // 만든 날짜, 수정한 날짜, 사용한 날짜
    ];
    for (const [start, end] of groups) {
      wrap.appendChild(el('div', 'doc-info-divider'));
      const section = el('div', 'dialog-section doc-info-section doc-info-general-group');
      for (let i = start; i < end; i += 1) {
        const [label, value] = rows[i];
        const row = el('div', 'dialog-row');
        const id = `doc-info-gen-${i}`;
        const lbl = el('label', 'dialog-label', label);
        lbl.htmlFor = id;
        const inp = el('input', 'dialog-input doc-info-input');
        inp.id = id;
        inp.type = 'text';
        inp.readOnly = true;
        inp.dataset.widthToken = GENERAL_ROW_WIDTH_TOKENS[i] ?? 'full';
        inp.value = value;
        inp.setAttribute('aria-label', label);
        row.append(lbl, inp);
        section.appendChild(row);
      }
      wrap.appendChild(section);
    }

    // 속성 (2x2 read-only checkboxes: 읽기 전용, 숨김, 기록, 시스템)
    wrap.appendChild(el('div', 'doc-info-divider'));
    const attrSection = el('div', 'dialog-section doc-info-section doc-info-general-group');
    const attrRow = el('div', 'dialog-row doc-info-attr-row');
    attrRow.appendChild(el('span', 'dialog-label', '속성'));
    const attrGrid = el('div', 'doc-info-attr-grid');
    const attrs: readonly (readonly [string, boolean])[] = [
      ['읽기 전용', this.summary.attributes.readOnly],
      ['숨김', this.summary.attributes.hidden],
      ['기록', this.summary.attributes.archive],
      ['시스템', this.summary.attributes.system],
    ];
    for (const [label, checked] of attrs) {
      const item = el('label', 'dialog-checkbox doc-info-attr-item');
      const chk = el('input');
      chk.type = 'checkbox';
      chk.checked = checked;
      chk.disabled = true;
      item.append(chk, el('span', undefined, label));
      attrGrid.appendChild(item);
    }
    attrRow.appendChild(attrGrid);
    attrSection.appendChild(attrRow);
    wrap.appendChild(attrSection);

    // Bottom action button: 문서 연결...
    wrap.appendChild(el('div', 'doc-info-divider'));
    const actions = el('div', 'doc-info-general-actions');
    const linkBtn = el('button', 'dialog-btn doc-info-link-btn', '문서 연결...');
    linkBtn.type = 'button';
    linkBtn.addEventListener('click', () => {
      showToast({ message: '문서 연결은 현재 지원하지 않습니다.' });
    });
    actions.appendChild(linkBtn);
    wrap.appendChild(actions);

    return wrap;
  }

  private buildSummaryTab(): HTMLElement {
    const meta = el('div', 'dialog-section doc-info-section doc-info-meta');

    this.appendTextRow(meta, 'title', '제목', this.summary.title, 'full');
    this.appendTextRow(meta, 'subject', '주제', this.summary.subject, 'full');
    this.appendTextRow(meta, 'author', '지은이', this.summary.author, 'xl', {
      buttonLabel: '지은이',
      onClick: () => {
        const input = this.inputs.author;
        if (!input) return;
        const fallback = this.summary.lastSavedBy || this.summary.author;
        if (fallback && input.value.trim() === '') {
          input.value = fallback;
        }
        input.focus();
        input.select();
      },
    });
    this.appendTextRow(meta, 'date', '날짜', this.summary.date, 'xl', {
      buttonLabel: '오늘 날짜',
      onClick: () => {
        const input = this.inputs.date;
        if (!input) return;
        input.value = formatKoreanDate();
        input.focus();
      },
    });
    this.appendTextareaRow(meta, 'keywords', '키워드', this.summary.keywords, 3);
    this.appendTextareaRow(meta, 'description', '설명', this.summary.description, 4);
    return meta;
  }

  private appendTextRow(
    parent: HTMLElement,
    key: 'title' | 'author' | 'subject' | 'date',
    label: string,
    value: string,
    widthToken: ControlWidthToken,
    action?: { readonly buttonLabel: string; readonly onClick: () => void },
  ): void {
    const row = el('div', 'dialog-row');
    const id = `doc-info-${key}`;
    const labelEl = el('label', 'dialog-label', label);
    labelEl.htmlFor = id;
    const input = el('input', 'dialog-input doc-info-input');
    input.id = id;
    input.type = 'text';
    input.maxLength = DOCUMENT_INFO_MAX_FIELD;
    input.dataset.widthToken = widthToken;
    input.value = value;
    input.setAttribute('aria-label', label);
    this.inputs[key] = input;
    if (action) {
      const wrap = el('div', 'doc-info-field-with-btn');
      const btn = el('button', 'dialog-btn doc-info-inline-btn', action.buttonLabel);
      btn.type = 'button';
      btn.addEventListener('click', action.onClick);
      wrap.append(input, btn);
      row.append(labelEl, wrap);
    } else {
      row.append(labelEl, input);
    }
    parent.appendChild(row);
  }

  private appendTextareaRow(
    parent: HTMLElement,
    key: 'keywords' | 'description',
    label: string,
    value: string,
    rows: number,
  ): void {
    const row = el('div', 'dialog-row doc-info-textarea-row');
    const id = `doc-info-${key}`;
    const labelEl = el('label', 'dialog-label', label);
    labelEl.htmlFor = id;
    const textarea = el('textarea', 'dialog-input doc-info-textarea');
    textarea.id = id;
    textarea.rows = rows;
    textarea.maxLength = DOCUMENT_INFO_MAX_FIELD;
    textarea.dataset.widthToken = 'full';
    textarea.value = value;
    textarea.setAttribute('aria-label', label);
    this.textareas[key] = textarea;
    row.append(labelEl, textarea);
    parent.appendChild(row);
  }

  private buildStatisticsTab(): HTMLElement {
    const wrap = el('div', 'doc-info-stats-wrap');

    const topFields = el('div', 'doc-info-section doc-info-stats-dates');
    const metaRows: readonly (readonly [string, string, string, ControlWidthToken])[] = [
      ['doc-info-stat-created', '내용 작성 날짜', this.summary.stats.createdDate || this.summary.date, 'xl'],
      ['doc-info-stat-modified', '마지막 저장한 날짜', this.summary.stats.modifiedDate, 'xl'],
      ['doc-info-stat-savedby', '마지막 저장한 사람', this.summary.lastSavedBy || this.summary.author, 'lg'],
    ];
    for (const [id, label, value, widthToken] of metaRows) {
      const row = el('div', 'dialog-row');
      const lbl = el('label', 'dialog-label', label);
      lbl.htmlFor = id;
      const inp = el('input', 'dialog-input doc-info-input');
      inp.id = id;
      inp.type = 'text';
      inp.readOnly = true;
      inp.dataset.widthToken = widthToken;
      inp.value = value;
      inp.setAttribute('aria-label', label);
      row.append(lbl, inp);
      topFields.appendChild(row);
    }
    wrap.appendChild(topFields);

    wrap.appendChild(el('div', 'hwp-section-rule-title', '통계'));

    const tableWrap = el('div', 'doc-info-table-wrap');
    const table = el('table', 'doc-info-table doc-info-stats-table');
    const thead = el('thead');
    const hr = el('tr');
    hr.append(
      el('th', undefined, '통계 이름'),
      el('th', 'doc-info-stat-num', '문서 전체'),
      el('th', 'doc-info-stat-num', '현재 선택 영역'),
    );
    thead.appendChild(hr);
    const tbody = el('tbody');
    for (const [name, total, selected] of documentStatisticsRows(this.summary.stats, this.selectionStats)) {
      const tr = el('tr');
      tr.append(
        el('td', 'doc-info-stat-name', name),
        el('td', 'doc-info-stat-num', total),
        el('td', 'doc-info-stat-num', selected),
      );
      tbody.appendChild(tr);
    }
    table.append(thead, tbody);
    tableWrap.appendChild(table);
    wrap.appendChild(tableWrap);
    return wrap;
  }

  private buildFontsTab(): HTMLElement {
    const wrap = el('div', 'doc-info-fonts-wrap');

    const langRow = el('div', 'dialog-row doc-info-font-lang-row');
    const langLabel = el('label', 'dialog-label', '언어');
    langLabel.htmlFor = 'doc-info-font-lang';
    const langSelect = el('select', 'dialog-select');
    langSelect.id = 'doc-info-font-lang';
    langSelect.dataset.widthToken = 'md';
    langSelect.setAttribute('aria-label', '언어');
    for (const [val, text] of FONT_LANGUAGE_OPTIONS) {
      const opt = el('option', undefined, text);
      opt.value = val;
      langSelect.appendChild(opt);
    }
    langRow.append(langLabel, langSelect);
    wrap.appendChild(langRow);

    const cols = el('div', 'doc-info-font-columns');

    // Left column: 사용된 글꼴
    const usedCol = el('div', 'doc-info-font-col');
    usedCol.appendChild(el('div', 'doc-info-font-col-title', '사용된 글꼴'));
    const usedList = el('div', 'doc-info-font-listbox');
    usedList.setAttribute('role', 'listbox');
    usedList.setAttribute('aria-label', '사용된 글꼴');
    let selectedUsedIndex = this.summary.fontsUsed.length > 0 ? 0 : -1;
    const usedItems: HTMLButtonElement[] = [];
    const syncUsedSelection = () => {
      usedItems.forEach((item, idx) => {
        const active = idx === selectedUsedIndex;
        item.classList.toggle('selected', active);
        item.setAttribute('aria-selected', String(active));
      });
    };
    this.summary.fontsUsed.forEach((fontName, idx) => {
      const item = el('button', 'doc-info-font-item');
      item.type = 'button';
      item.setAttribute('role', 'option');
      item.append(makeTrueTypeIcon(), el('span', 'doc-info-font-name', fontName));
      item.addEventListener('click', () => {
        selectedUsedIndex = idx;
        syncUsedSelection();
      });
      usedItems.push(item);
      usedList.appendChild(item);
    });
    syncUsedSelection();
    const usedToolbar = el('div', 'doc-info-font-toolbar');
    const usedReplaceBtn = el('button', 'dialog-btn doc-info-font-replace-btn');
    usedReplaceBtn.type = 'button';
    usedReplaceBtn.setAttribute('aria-label', '사용된 글꼴 바꾸기');
    usedReplaceBtn.title = '선택한 글꼴을 다른 글꼴로 바꾸기';
    usedReplaceBtn.disabled = this.summary.fontsUsed.length === 0;
    usedReplaceBtn.appendChild(makeFontReplaceIcon());
    usedReplaceBtn.addEventListener('click', () => {
      showToast({ message: '글꼴 일괄 바꾸기는 현재 읽기 전용 정보만 제공합니다.' });
    });
    usedToolbar.appendChild(usedReplaceBtn);
    usedCol.append(usedList, usedToolbar);

    // Right column: 대체된 글꼴
    const subCol = el('div', 'doc-info-font-col');
    subCol.appendChild(el('div', 'doc-info-font-col-title', '대체된 글꼴'));
    const subList = el('div', 'doc-info-font-listbox');
    subList.setAttribute('role', 'listbox');
    subList.setAttribute('aria-label', '대체된 글꼴');
    for (const entry of this.summary.fontSubstitutionEntries) {
      const item = el('button', 'doc-info-font-item');
      item.type = 'button';
      item.setAttribute('role', 'option');
      item.append(makeTrueTypeIcon(), el('span', 'doc-info-font-name', `${entry.from} → ${entry.to}`));
      subList.appendChild(item);
    }
    const subToolbar = el('div', 'doc-info-font-toolbar');
    const subReplaceBtn = el('button', 'dialog-btn doc-info-font-replace-btn');
    subReplaceBtn.type = 'button';
    subReplaceBtn.setAttribute('aria-label', '대체된 글꼴 바꾸기');
    subReplaceBtn.title = '대체된 글꼴 바꾸기';
    subReplaceBtn.disabled = this.summary.fontSubstitutionEntries.length === 0;
    subReplaceBtn.appendChild(makeFontReplaceIcon());
    subReplaceBtn.addEventListener('click', () => {
      showToast({ message: '글꼴 일괄 바꾸기는 현재 읽기 전용 정보만 제공합니다.' });
    });
    subToolbar.appendChild(subReplaceBtn);
    subCol.append(subList, subToolbar);

    cols.append(usedCol, subCol);
    wrap.appendChild(cols);
    return wrap;
  }

  private buildImagesTab(): HTMLElement {
    const wrap = el('div', 'doc-info-images-wrap');
    wrap.appendChild(el('div', 'doc-info-font-col-title', '그림 목록'));
    const tableWrap = el('div', 'doc-info-table-wrap doc-info-images-table-wrap');
    const table = el('table', 'doc-info-table doc-info-images-table');
    const thead = el('thead');
    const hr = el('tr');
    hr.append(
      el('th', 'doc-info-img-col-name', '이름'),
      el('th', 'doc-info-img-col-kind', '종류'),
      el('th', 'doc-info-img-col-page', '쪽 수'),
      el('th', 'doc-info-img-col-path', '경로'),
    );
    thead.appendChild(hr);
    const tbody = el('tbody');
    let selectedRowIndex = this.summary.images.length > 0 ? 0 : -1;
    const rowNodes: HTMLTableRowElement[] = [];
    const syncRowSelection = () => {
      rowNodes.forEach((tr, idx) => {
        const active = idx === selectedRowIndex;
        tr.classList.toggle('selected', active);
        tr.setAttribute('aria-selected', String(active));
      });
    };
    this.summary.images.forEach((img, idx) => {
      const tr = el('tr', 'doc-info-img-row');
      tr.tabIndex = 0;
      tr.append(
        el('td', undefined, img.name),
        el('td', undefined, img.kind),
        el('td', 'doc-info-stat-num', `${img.page}`),
        el('td', undefined, img.path),
      );
      tr.addEventListener('click', () => {
        selectedRowIndex = idx;
        syncRowSelection();
      });
      rowNodes.push(tr);
      tbody.appendChild(tr);
    });
    syncRowSelection();
    table.append(thead, tbody);
    tableWrap.appendChild(table);
    wrap.appendChild(tableWrap);

    // Bottom 3-button toolbar matching reference 그림 정보 capture: 그림 삽입 ⌄ | 저장 ⌄ | 더 보기 ⌄
    const toolbar = el('div', 'doc-info-images-toolbar');
    const noImages = this.summary.images.length === 0;
    const makeMenuBtn = (label: string, icon?: SVGSVGElement): HTMLButtonElement => {
      const btn = el('button', 'dialog-btn doc-info-img-action-btn');
      btn.type = 'button';
      btn.disabled = noImages;
      if (icon) btn.appendChild(icon);
      btn.append(el('span', undefined, label), makeChevronDownIcon());
      btn.addEventListener('click', () => {
        showToast({ message: '그림 일괄 저장·연결 변경은 현재 읽기 전용 정보만 제공합니다.' });
      });
      return btn;
    };
    toolbar.append(
      makeMenuBtn('그림 삽입', makeImageInsertIcon()),
      makeMenuBtn('저장', makeImageSaveIcon()),
      makeMenuBtn('더 보기'),
    );
    wrap.appendChild(toolbar);

    return wrap;
  }

  override show(): void {
    super.show();
    orderDialogFooterCancelFirst(this.dialog);
  }

  protected onConfirm(): boolean {
    if (this.saving) return false;
    const raw: DocumentSummaryFields = {
      title: this.inputs.title?.value ?? '',
      author: this.inputs.author?.value ?? '',
      subject: this.inputs.subject?.value ?? '',
      date: this.inputs.date?.value ?? '',
      keywords: this.textareas.keywords?.value ?? '',
      description: this.textareas.description?.value ?? '',
    };
    const valid = validateDocumentSummary(raw);
    if (typeof valid === 'string') {
      showToast({ message: valid });
      return false;
    }
    const engine = this.services.wasm;
    if (!engine || typeof engine.setDocumentSummary !== 'function') {
      showToast({ message: '문서 정보를 저장할 수 없습니다.' });
      return false;
    }
    this.saving = true;
    void engine.setDocumentSummary(valid).then(() => {
      this.services.eventBus.emit('document-mutated');
      showToast({ message: '문서 정보를 저장했습니다.' });
      this.hide();
    }).catch((err) => {
      console.warn('[file:document-info] 문서 정보를 저장하지 못했습니다:', err);
      showToast({ message: '문서 정보를 저장하지 못했습니다.' });
    }).finally(() => {
      this.saving = false;
    });
    return false;
  }
}

export const documentInfoCommand: CommandDef = {
  id: DOCUMENT_INFO_COMMAND_ID,
  label: '문서 정보',
  opensDialog: true,
  canExecute: (ctx) => ctx.hasDocument,
  execute(services) {
    if (!services.wasm) return;
    void (async () => {
      try {
        const summary = readDocumentInfo(services.wasm);
        const fields = await readDocumentSummary(services.wasm);
        const ih = services.getInputHandler();
        const block = ih ? readConvertBlock(ih, services.wasm) : null;
        const selectionStats = computeSelectionStatistics(
          block && typeof block !== 'string' ? block.slices : [],
        );
        const mergedStats = {
          ...fields.stats,
          pageCount: fields.stats.pageCount || summary.pageCount,
          createdDate: fields.stats.createdDate || fields.date || summary.date,
        };
        new DocumentInfoDialog(
          {
            ...summary,
            title: fields.title,
            author: fields.author,
            subject: fields.subject,
            keywords: fields.keywords,
            date: fields.date,
            description: fields.description,
            lastSavedBy: fields.lastSavedBy || fields.author || summary.lastSavedBy,
            fileSize: fields.fileSize || summary.fileSize,
            sourceFormat: fields.sourceFormat || summary.sourceFormat,
            programVersion: fields.programVersion || summary.programVersion,
            accessedDate: fields.accessedDate || summary.accessedDate,
            stats: mergedStats,
            images: fields.images,
          },
          selectionStats,
          services,
        ).show();
      } catch (err) {
        console.warn('[file:document-info] 문서 정보를 읽지 못했습니다:', err);
        showToast({ message: '문서 정보를 읽을 수 없습니다.' });
      }
    })();
  },
};
