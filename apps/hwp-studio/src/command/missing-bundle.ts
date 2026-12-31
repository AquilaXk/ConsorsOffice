// ConsorsOffice (PD-1116): HWP 없음 항목 번들 — 새 탭/문서 탭, 문서마당, 쪽 윤곽, 차트,
// 상호 참조, 변경 내용 추적, 보기 > 문서 창(문서 탭·상황 선·이동 막대·문서 창 모양 설정), 도움말.
import { ModalDialog } from '@/ui/dialog';
import { showToast } from '@/ui/toast';
import { userSettings } from '@/core/user-settings';
import { CENTER_ZOOM_ANCHOR } from '@/view/zoom-anchor';
import type { CommandDef, CommandServices } from '@/command/types';
import type { PageArrangement } from '@/view/page-arrangement.ts';
import type { PageMovementSettings } from '@/view/page-movement.ts';
import { chartTargetFromSelection, matchChartRef } from '@/core/chart-data-target';

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

function row(labelText: string, control: HTMLElement): HTMLDivElement {
  const line = el('div', 'dialog-row');
  line.appendChild(el('span', 'dialog-label', labelText));
  line.appendChild(control);
  return line;
}

function orderDialogFooter(dialog: HTMLElement): void {
  dialog.classList.add('mb-dialog');
  const footer = dialog.querySelector('.dialog-footer');
  const confirm = footer?.querySelector('.dialog-btn-primary');
  const cancel = footer?.querySelector('.dialog-btn:not(.dialog-btn-primary)');
  if (footer && confirm && cancel && confirm.compareDocumentPosition(cancel) & Node.DOCUMENT_POSITION_FOLLOWING) {
    footer.insertBefore(cancel, confirm);
  }
}

// ── 보기 > 문서 창 표시 설정 ────────────────────────────────────────────────

function applyDocumentWindowPreferences(): void {
  const view = userSettings.getViewSettings();
  const root = document.documentElement;
  root.dataset.docTabs = view.docTabs ? 'shown' : 'hidden';
  root.dataset.statusLine = view.statusLine ? 'shown' : 'hidden';
  root.dataset.scrollBars = view.scrollBars ? 'shown' : 'hidden';
  root.dataset.pageOutline = view.pageOutline ? 'shown' : 'hidden';
  for (const [cmd, on] of [
    ['view:doc-tabs', view.docTabs],
    ['view:status-line', view.statusLine],
    ['view:scroll-bars', view.scrollBars],
    ['view:page-outline', view.pageOutline],
    ['edit:track-changes-toggle', view.trackChanges],
  ] as const) {
    document.querySelectorAll<HTMLElement>(`[data-cmd="${cmd}"]`).forEach((item) => {
      item.classList.toggle('active', on);
      item.setAttribute('aria-checked', String(on));
    });
  }
}

export function initMissingBundlePreferences(): void {
  applyDocumentWindowPreferences();
}

export function initMissingBundleTabs(services: CommandServices): void {
  renderTabBar(services);
  services.eventBus.on('document-swapped', () => {
    if (tabState.switching) return;
    const active = tabState.tabs.find((tab) => tab.id === tabState.activeId);
    if (active) {
      active.title = services.wasm.fileName || active.title;
      active.bytes = null;
    }
    renderTabBar(services);
  });
}

function preferenceCommand(
  id: string,
  label: string,
  read: () => boolean,
  write: (value: boolean) => void,
  after?: () => void,
): CommandDef {
  return {
    id,
    label,
    execute() {
      write(!read());
      applyDocumentWindowPreferences();
      after?.();
    },
  };
}

export const docTabsCommand = preferenceCommand(
  'view:doc-tabs', '문서 탭',
  () => userSettings.getViewSettings().docTabs,
  (v) => userSettings.setDocTabs(v),
);
export const statusLineCommand = preferenceCommand(
  'view:status-line', '상황 선',
  () => userSettings.getViewSettings().statusLine,
  (v) => userSettings.setStatusLine(v),
);
export const scrollBarsCommand = preferenceCommand(
  'view:scroll-bars', '이동 막대',
  () => userSettings.getViewSettings().scrollBars,
  (v) => userSettings.setScrollBars(v),
);
export const pageOutlineCommand = preferenceCommand(
  'view:page-outline', '쪽 윤곽',
  () => userSettings.getViewSettings().pageOutline,
  (v) => userSettings.setPageOutline(v),
);

export class DocWindowSettingsDialog extends ModalDialog {
  private arrangement!: HTMLSelectElement;
  private columns!: HTMLInputElement;
  private rows!: HTMLInputElement;
  private direction!: HTMLSelectElement;
  private wheel!: HTMLInputElement;
  private multipleRow!: HTMLDivElement;

  constructor(private readonly services: CommandServices) {
    super('문서 창 모양 설정', 320);
  }

  override show(): void {
    super.show();
    orderDialogFooter(this.dialog);
  }

  protected createBody(): HTMLElement {
    const view = userSettings.getViewSettings();
    const body = el('div', 'mb-dialog-body');

    this.arrangement = el('select', 'dialog-select');
    for (const [value, label] of [
      ['auto', '자동'], ['single', '한 쪽'], ['double', '두 쪽'], ['facing', '맞쪽'], ['multiple', '여러 쪽'],
    ] as const) {
      const option = el('option', undefined, label);
      option.value = value;
      this.arrangement.appendChild(option);
    }
    this.arrangement.value = view.pageArrangement.kind;
    body.appendChild(row('쪽 배치', this.arrangement));

    this.multipleRow = el('div', 'dialog-row');
    this.multipleRow.appendChild(el('span', 'dialog-label', '쪽 수'));
    this.columns = el('input', 'dialog-input');
    this.columns.type = 'number'; this.columns.min = '1'; this.columns.max = '8'; this.columns.step = '1';
    this.rows = el('input', 'dialog-input');
    this.rows.type = 'number'; this.rows.min = '1'; this.rows.max = '8'; this.rows.step = '1';
    this.columns.value = String(view.pageArrangement.kind === 'multiple' ? view.pageArrangement.columns : 2);
    this.rows.value = String(view.pageArrangement.kind === 'multiple' ? view.pageArrangement.rows : 2);
    const factor = el('div', 'mb-page-factor');
    factor.append(this.columns, el('span', 'mb-times', '×'), this.rows);
    this.multipleRow.append(factor);
    body.appendChild(this.multipleRow);

    this.direction = el('select', 'dialog-select');
    for (const [value, label] of [['vertical', '세로 방향'], ['horizontal', '가로 방향']] as const) {
      const option = el('option', undefined, label);
      option.value = value;
      this.direction.appendChild(option);
    }
    this.direction.value = view.pageMovement.direction;
    body.appendChild(row('쪽 이동', this.direction));

    this.wheel = el('input');
    this.wheel.type = 'checkbox';
    this.wheel.checked = view.pageMovement.wheelHorizontal;
    const wheelRow = el('label', 'dialog-row mb-check-row');
    wheelRow.append(this.wheel, el('span', undefined, '세로 휠을 가로 이동으로 바꾸기'));
    body.appendChild(wheelRow);

    const syncMultiple = () => {
      const disabled = this.arrangement.value !== 'multiple';
      this.columns.disabled = disabled;
      this.rows.disabled = disabled;
      this.multipleRow.classList.toggle('mb-disabled', disabled);
    };
    this.arrangement.addEventListener('change', syncMultiple);
    syncMultiple();
    return body;
  }

  protected onConfirm(): boolean {
    const kind = this.arrangement.value;
    const clamp = (input: HTMLInputElement): number => {
      const n = Number(input.value);
      return Number.isFinite(n) ? Math.max(1, Math.min(8, Math.round(n))) : 1;
    };
    const arrangement: PageArrangement = kind === 'multiple'
      ? { kind: 'multiple', columns: clamp(this.columns), rows: clamp(this.rows) }
      : kind === 'auto' || kind === 'single' || kind === 'double' || kind === 'facing'
        ? { kind }
        : { kind: 'single' };
    const movement: PageMovementSettings = {
      direction: this.direction.value === 'horizontal' ? 'horizontal' : 'vertical',
      wheelHorizontal: this.wheel.checked,
    };
    userSettings.setPageViewSettings(arrangement, movement);
    const view = userSettings.getViewSettings();
    const vm = this.services.getViewportManager();
    this.services.eventBus.emit('page-view-settings-changed', {
      arrangement: view.pageArrangement,
      pageMovement: view.pageMovement,
      zoom: { value: vm?.getZoom() ?? 1, fitMode: view.zoomFitMode, anchor: CENTER_ZOOM_ANCHOR },
    });
    this.services.eventBus.emit('command-state-changed');
    return true;
  }
}

export const docWindowSettingsCommand: CommandDef = {
  id: 'view:doc-window-settings',
  label: '문서 창 모양 설정…',
  opensDialog: true,
  canExecute: (ctx) => ctx.hasDocument,
  execute(services) {
    new DocWindowSettingsDialog(services).show();
  },
};

// ── 문서 탭 ─────────────────────────────────────────────────────────────────

interface DocTab {
  id: number;
  title: string;
  bytes: Uint8Array | null;
}

const tabState = { tabs: [] as DocTab[], activeId: 0, nextId: 1, requestCounter: 0, switching: false };

function ensureTabs(services: CommandServices): void {
  if (tabState.tabs.length === 0) {
    const first: DocTab = { id: tabState.nextId++, title: services.wasm.fileName || '문서 1', bytes: null };
    tabState.tabs.push(first);
    tabState.activeId = first.id;
  }
}

function renderTabBar(services: CommandServices): void {
  ensureTabs(services);
  const host = document.getElementById('document-tab-list');
  if (!host) return;
  host.replaceChildren();
  for (const tab of tabState.tabs) {
    const item = el('div', 'doc-tab' + (tab.id === tabState.activeId ? ' active' : ''));
    item.setAttribute('role', 'presentation');
    const button = el('button', 'doc-tab-button');
    button.type = 'button';
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-selected', String(tab.id === tabState.activeId));
    button.textContent = tab.title;
    button.title = tab.title;
    button.addEventListener('click', () => { void switchTab(services, tab.id); });
    item.appendChild(button);
    if (tabState.tabs.length > 1) {
      const close = el('button', 'doc-tab-close', '×');
      close.type = 'button';
      close.setAttribute('aria-label', `${tab.title} 탭 닫기`);
      close.addEventListener('click', (ev) => { ev.stopPropagation(); void closeTab(services, tab.id); });
      item.appendChild(close);
    }
    host.appendChild(item);
  }
}

function nextRequestId(): string {
  tabState.requestCounter += 1;
  return `doc-tab-${Date.now()}-${tabState.requestCounter}`;
}

function waitForEvent(services: CommandServices, doneEvent: string, requestId: string): Promise<void> {
  return new Promise((resolve, reject) => {
    let timer = 0;
    const off = services.eventBus.on(doneEvent, (payload: unknown) => {
      const data = payload as { requestId?: string; ok?: boolean; error?: string };
      if (data?.requestId !== requestId) return;
      window.clearTimeout(timer);
      off();
      if (data.ok === false) reject(new Error(data.error || '문서 작업이 취소되었습니다.'));
      else resolve();
    });
    timer = window.setTimeout(() => {
      off();
      reject(new Error('문서 준비 시간 초과'));
    }, 15000);
  });
}

async function storeActiveTab(services: CommandServices): Promise<void> {
  const current = tabState.tabs.find((t) => t.id === tabState.activeId);
  if (!current) return;
  current.title = services.wasm.fileName || current.title;
  if (services.wasm.pageCount > 0) {
    try { current.bytes = await services.wasm.exportHwp(); } catch { /* keep previous copy */ }
  }
}

async function switchTab(services: CommandServices, id: number): Promise<void> {
  if (tabState.switching || id === tabState.activeId) return;
  const target = tabState.tabs.find((t) => t.id === id);
  if (!target) return;
  tabState.switching = true;
  try {
    await storeActiveTab(services);
    const requestId = nextRequestId();
    if (target.bytes) {
      const done = waitForEvent(services, 'open-document-bytes:done', requestId);
      services.eventBus.emit('open-document-bytes', {
        bytes: target.bytes.slice(),
        fileName: target.title,
        fileHandle: null,
        skipUnsavedGuard: true,
        requestId,
      });
      await done;
    } else {
      const createDone = waitForEvent(services, 'create-new-document:done', requestId);
      services.eventBus.emit('create-new-document', { skipUnsavedGuard: true, requestId });
      await createDone;
    }
    tabState.activeId = id;
    renderTabBar(services);
  } catch (err) {
    showToast({ message: `문서 탭을 바꾸지 못했습니다: ${err instanceof Error ? err.message : String(err)}` });
  } finally {
    tabState.switching = false;
  }
}

async function newTab(services: CommandServices): Promise<void> {
  if (tabState.switching) return;
  tabState.switching = true;
  try {
    await storeActiveTab(services);
    const requestId = nextRequestId();
    const done = waitForEvent(services, 'create-new-document:done', requestId);
    services.eventBus.emit('create-new-document', { skipUnsavedGuard: true, requestId });
    await done;
    const tab: DocTab = { id: tabState.nextId++, title: services.wasm.fileName || '새 문서', bytes: null };
    tabState.tabs.push(tab);
    tabState.activeId = tab.id;
    renderTabBar(services);
  } catch (err) {
    showToast({ message: `새 탭을 열지 못했습니다: ${err instanceof Error ? err.message : String(err)}` });
  } finally {
    tabState.switching = false;
  }
}

async function closeTab(services: CommandServices, id: number): Promise<void> {
  if (tabState.switching || tabState.tabs.length <= 1) return;
  const index = tabState.tabs.findIndex((t) => t.id === id);
  if (index < 0) return;
  if (id === tabState.activeId) {
    const neighbor = tabState.tabs[index - 1] ?? tabState.tabs[index + 1];
    await switchTab(services, neighbor.id);
  }
  tabState.tabs = tabState.tabs.filter((t) => t.id !== id);
  renderTabBar(services);
}

export const newTabCommand: CommandDef = {
  id: 'file:new-tab',
  label: '새 탭',
  shortcutLabel: 'Ctrl+T',
  execute(services) {
    void newTab(services);
  },
};

// ── 문서마당 ────────────────────────────────────────────────────────────────

export interface HwpTemplate {
  id: string;
  name: string;
  category: string;
  lines: string[];
}

export const HWP_TEMPLATES: readonly HwpTemplate[] = Object.freeze([
  { id: 'blank', name: '빈 문서', category: '기본', lines: [''] },
  {
    id: 'report', name: '업무 보고서', category: '보고', lines: [
      '업무 추진 보고서',
      '작성일: 2026-12-29  |  작성자: 홍길동  |  부서: 기획팀',
      '',
      '1. 추진 배경',
      '핵심 배경과 목표를 간략히 정리합니다.',
      '',
      '2. 주요 현황',
      '1단계: 계획 100%, 실적 100% (완료)',
      '2단계: 계획 100%, 실적 85% (진행 중)',
      '',
      '3. 향후 계획',
      '세부 일정 및 담당자 배정 내용을 기록합니다.',
    ],
  },
  {
    id: 'minutes', name: '회의록', category: '회의', lines: [
      '회의록',
      '일시: 2026-12-29 10:00  |  장소: 대회의실',
      '참석자: 김철수, 이영희, 박민수  |  작성자: 홍길동',
      '',
      '안건 및 논의 내용',
      '1) 주요 안건 요약',
      '',
      '결정 사항 및 후속 조치',
      '- 담당자 / 기한 / 실행 항목',
    ],
  },
  {
    id: 'resume', name: '이력서', category: '인사', lines: [
      '이 력 서',
      '성명: 홍길동  |  연락처: 010-0000-0000',
      '이메일: name@example.com  |  지원 분야: 소프트웨어 개발',
      '',
      '경력 사항',
      '2023.03 ~ 현재 | OO기업 | 주요 프로젝트 수행',
      '',
      '학력 및 자격',
      'OO대학교 컴퓨터공학과 졸업',
    ],
  },
  {
    id: 'proposal', name: '기안문', category: '공문', lines: [
      '기 안 문',
      '문서번호: 기획-2026-001  |  시행일자: 2026-12-29',
      '수신: 내부 결재  |  제목: 업무 시스템 도입 검토(안)',
      '',
      '1. 목적',
      '기안 목적 및 필요성을 기재합니다.',
      '',
      '2. 세부 내용',
      '추진 내용, 예산 및 기대 효과를 정리합니다.',
    ],
  },
]);

export async function applyHwpTemplate(services: CommandServices, template: HwpTemplate): Promise<void> {
  await storeActiveTab(services);
  const requestId = nextRequestId();
  const done = waitForEvent(services, 'create-new-document:done', requestId);
  services.eventBus.emit('create-new-document', { skipUnsavedGuard: true, requestId });
  await done;
  const lines = template.lines.length > 0 ? template.lines : [''];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line !== '') services.wasm.insertText(0, i, 0, line);
    if (i < lines.length - 1) services.wasm.splitParagraph(0, i, [...line].length);
  }
  await services.wasm.flushPendingOps();
  const tab: DocTab = { id: tabState.nextId++, title: template.name, bytes: null };
  tabState.tabs.push(tab);
  tabState.activeId = tab.id;
  renderTabBar(services);
  services.refreshDocumentStatus();
  services.eventBus.emit('document-changed', 'document-madang');
  showToast({ message: `문서마당 서식 '${template.name}'을(를) 새 문서로 열었습니다.` });
}

export class TemplateGalleryDialog extends ModalDialog {
  private selected: HwpTemplate = HWP_TEMPLATES[1];

  constructor(private readonly services: CommandServices) {
    super('문서마당', 460);
  }

  override show(): void {
    super.show();
    orderDialogFooter(this.dialog);
  }

  protected createBody(): HTMLElement {
    const body = el('div', 'mb-dialog-body');
    const list = el('div', 'mb-template-cards');
    for (const template of HWP_TEMPLATES) {
      const card = el('button', 'doc-template-card' + (template.id === this.selected.id ? ' selected' : ''));
      card.type = 'button';
      card.append(el('span', 'doc-template-name', template.name), el('span', 'doc-template-cat', template.category));
      card.addEventListener('click', () => {
        this.selected = template;
        list.querySelectorAll('.doc-template-card').forEach((node) => node.classList.remove('selected'));
        card.classList.add('selected');
      });
      list.appendChild(card);
    }
    body.appendChild(list);
    return body;
  }

  protected onConfirm(): boolean {
    void applyHwpTemplate(this.services, this.selected).catch((err) => {
      showToast({ message: `문서마당 서식을 열지 못했습니다: ${err instanceof Error ? err.message : String(err)}` });
    });
    return true;
  }
}

export const templateGalleryCommand: CommandDef = {
  id: 'file:document-madang',
  label: '문서마당…',
  opensDialog: true,
  canExecute: (ctx) => ctx.hasDocument,
  execute(services) {
    new TemplateGalleryDialog(services).show();
  },
};

// ── 입력 > 차트 ─────────────────────────────────────────────────────────────

export class ChartInsertDialog extends ModalDialog {
  private titleInput!: HTMLInputElement;
  private kindSelect!: HTMLSelectElement;
  private categoriesInput!: HTMLInputElement;
  private seriesNameInput!: HTMLInputElement;
  private valuesInput!: HTMLInputElement;
  private widthInput!: HTMLInputElement;
  private heightInput!: HTMLInputElement;
  private errorEl!: HTMLParagraphElement;

  constructor(private readonly services: CommandServices) {
    super('차트', 420);
  }

  override show(): void {
    super.show();
    orderDialogFooter(this.dialog);
  }

  protected createBody(): HTMLElement {
    const body = el('div', 'mb-dialog-body');
    this.titleInput = el('input', 'dialog-text-input'); this.titleInput.value = '차트';
    this.titleInput.dataset.widthToken = 'xl';
    body.appendChild(row('제목', this.titleInput));
    this.kindSelect = el('select', 'dialog-select');
    for (const [value, label] of [['column', '세로 막대'], ['bar', '가로 막대'], ['line', '꺾은선'], ['pie', '원형']] as const) {
      const option = el('option', undefined, label); option.value = value; this.kindSelect.appendChild(option);
    }
    body.appendChild(row('종류', this.kindSelect));
    this.categoriesInput = el('input', 'dialog-text-input'); this.categoriesInput.value = 'A,B,C';
    this.categoriesInput.setAttribute('aria-label', '차트 항목');
    body.appendChild(row('항목', this.categoriesInput));
    this.seriesNameInput = el('input', 'dialog-text-input'); this.seriesNameInput.value = '계열 1';
    this.seriesNameInput.dataset.widthToken = 'xl';
    body.appendChild(row('계열 이름', this.seriesNameInput));
    this.valuesInput = el('input', 'dialog-text-input'); this.valuesInput.value = '10,20,30';
    this.valuesInput.setAttribute('aria-label', '차트 계열 값');
    body.appendChild(row('값', this.valuesInput));
    this.widthInput = el('input', 'dialog-input'); this.widthInput.type = 'number'; this.widthInput.value = '110';
    body.appendChild(row('너비(mm)', this.widthInput));
    this.heightInput = el('input', 'dialog-input'); this.heightInput.type = 'number'; this.heightInput.value = '65';
    body.appendChild(row('높이(mm)', this.heightInput));
    this.errorEl = el('p', 'dialog-error mb-error'); this.errorEl.hidden = true;
    body.appendChild(this.errorEl);
    return body;
  }

  protected onConfirm(): boolean {
    const ih = this.services.getInputHandler();
    if (!ih) return false;
    if (ih.isInSeparateCaretSpace()) {
      showToast({ message: '머리말·꼬리말·각주 안에는 차트를 넣을 수 없습니다.' });
      return false;
    }
    const categories = this.categoriesInput.value.split(',').map((v) => v.trim()).filter(Boolean);
    const values = this.valuesInput.value.split(',').map((v) => v.trim()).filter(Boolean);
    if (categories.length === 0 || values.length === 0) {
      this.errorEl.textContent = '항목과 값에는 쉼표로 구분한 하나 이상의 값이 필요합니다.';
      this.errorEl.hidden = false;
      return false;
    }
    if (values.some((v) => !Number.isFinite(Number(v)))) {
      this.errorEl.textContent = '값은 숫자여야 합니다.';
      this.errorEl.hidden = false;
      return false;
    }
    const pos = ih.getCursorPosition();
    const widthMm = Number(this.widthInput.value);
    const heightMm = Number(this.heightInput.value);
    const spec = {
      section: pos.sectionIndex,
      paragraph: pos.paragraphIndex,
      title: this.titleInput.value.trim() || '차트',
      kind: this.kindSelect.value,
      categories,
      series: [{ name: this.seriesNameInput.value.trim() || '계열 1', values: values.map(Number) }],
      widthMm: Number.isFinite(widthMm) && widthMm > 0 ? widthMm : 110,
      heightMm: Number.isFinite(heightMm) && heightMm > 0 ? heightMm : 65,
    };
    void this.services.wasm.insertChartAsync(spec).then(() => {
      this.services.refreshDocumentStatus();
      this.services.eventBus.emit('document-changed', 'insert-chart');
      ih.focus();
      showToast({ message: '차트를 넣었습니다.' });
    }).catch((err) => {
      showToast({ message: `차트를 넣지 못했습니다: ${err instanceof Error ? err.message : String(err)}` });
    });
    return true;
  }
}

export const chartInsertCommand: CommandDef = {
  id: 'insert:chart',
  label: '차트',
  opensDialog: true,
  canExecute: (ctx) => ctx.hasDocument && ctx.isEditable && !ctx.isFormMode,
  execute(services) {
    new ChartInsertDialog(services).show();
  },
};


// ── 입력 > 차트 데이터 편집 (기존 차트 진입) ────────────────────────────────

interface EditableChartData {
  labels: string[];
  series: Array<{ name: string; values: string[] }>;
}

export class ChartDataEditDialog extends ModalDialog {
  private categoriesInput!: HTMLInputElement;
  private rows!: HTMLDivElement;
  private inputs: Array<{ name: HTMLInputElement; values: HTMLInputElement }> = [];

  constructor(
    private readonly services: CommandServices,
    private readonly chartIndex: number,
    private readonly data: EditableChartData,
  ) {
    super('차트 데이터 편집', 480);
  }

  override show(): void {
    super.show();
    orderDialogFooter(this.dialog);
  }

  protected createBody(): HTMLElement {
    const body = el('div', 'mb-dialog-body');
    this.categoriesInput = el('input', 'dialog-text-input');
    this.categoriesInput.value = this.data.labels.join(',');
    this.categoriesInput.setAttribute('aria-label', '차트 항목');
    body.appendChild(row('항목', this.categoriesInput));
    this.rows = el('div', 'mb-chart-series');
    for (const series of this.data.series) {
      const name = el('input', 'dialog-text-input');
      name.value = series.name;
      name.dataset.widthToken = 'xl';
      const values = el('input', 'dialog-text-input');
      values.value = series.values.join(',');
      values.setAttribute('aria-label', '차트 계열 값');
      this.inputs.push({ name, values });
      body.appendChild(row('계열 이름', name));
      body.appendChild(row('값', values));
    }
    body.appendChild(this.rows);
    return body;
  }

  protected onConfirm(): boolean {
    const labels = this.categoriesInput.value.split(',').map((v) => v.trim()).filter(Boolean);
    const series = this.inputs.map((input) => {
      const values = input.values.value.split(',').map((v) => v.trim()).filter(Boolean);
      return { name: input.name.value.trim() || '계열 1', values: values.map(Number) };
    });
    if (labels.length === 0 || series.length === 0 || series.some((s) => s.values.length === 0 || s.values.some((v) => !Number.isFinite(v)))) {
      showToast({ message: '항목과 계열 값에는 쉼표로 구분한 숫자가 필요합니다.' });
      return false;
    }
    void this.services.wasm.setChartDataAsync(this.chartIndex, { labels, series }).then(() => {
      this.services.refreshDocumentStatus();
      this.services.eventBus.emit('document-changed', 'edit-chart-data');
      showToast({ message: '차트 데이터를 고쳤습니다.' });
    }).catch((err) => {
      showToast({ message: `차트 데이터를 고치지 못했습니다: ${err instanceof Error ? err.message : String(err)}` });
    });
    return true;
  }
}

export const chartDataEditCommand: CommandDef = {
  id: 'insert:chart-data-edit',
  label: '차트 데이터 편집…',
  opensDialog: true,
  canExecute: (ctx) => ctx.inPictureObjectSelection,
  execute(services) {
    void (async () => {
      const ih = services.getInputHandler();
      if (!ih) return;
      const ref = ih.getSelectedPictureRef();
      if (!ref) return;
      const target = chartTargetFromSelection(ref);
      if (!target) return;
      try {
        const charts = await services.wasm.listChartsAsync();
        const matched = matchChartRef(charts, target);
        if (!matched) {
          showToast({ message: '선택한 개체에 해당하는 차트를 찾지 못했습니다.' });
          return;
        }
        const info = await services.wasm.getChartDataAsync(matched.index);
        if (info.ok !== true || !Array.isArray(info.series)) {
          showToast({ message: '차트 데이터를 읽지 못했습니다.' });
          return;
        }
        const labels = Array.isArray(info.labels) ? info.labels.map((v) => String(v)) : [];
        const series = info.series.map((raw) => {
          const rec = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
          return {
            name: typeof rec.name === 'string' ? rec.name : '',
            values: Array.isArray(rec.values) ? rec.values.map((v) => String(v)) : [],
          };
        });
        new ChartDataEditDialog(services, matched.index, { labels, series }).show();
      } catch (err) {
        showToast({ message: `차트 데이터를 읽지 못했습니다: ${err instanceof Error ? err.message : String(err)}` });
      }
    })();
  },
};

// ── 입력 > 상호 참조 ────────────────────────────────────────────────────────

export const CROSS_REF_KINDS: readonly (readonly [string, string])[] = Object.freeze([
  ['bookmark', '책갈피'],
  ['outline', '개요 번호'],
  ['page', '쪽 번호'],
  ['table', '표'],
  ['picture', '그림'],
  ['equation', '수식'],
  ['toc', '목차'],
]);

export class CrossReferenceDialog extends ModalDialog {
  private kindSelect!: HTMLSelectElement;
  private targetInput!: HTMLInputElement;
  private textInput!: HTMLInputElement;
  private errorEl!: HTMLParagraphElement;

  constructor(private readonly services: CommandServices) {
    super('상호 참조', 380);
  }

  override show(): void {
    super.show();
    orderDialogFooter(this.dialog);
  }

  protected createBody(): HTMLElement {
    const body = el('div', 'mb-dialog-body');
    this.kindSelect = el('select', 'dialog-select');
    for (const [value, label] of CROSS_REF_KINDS) {
      const option = el('option', undefined, label); option.value = value; this.kindSelect.appendChild(option);
    }
    body.appendChild(row('참조 대상', this.kindSelect));
    this.targetInput = el('input', 'dialog-text-input'); this.targetInput.placeholder = '책갈피 이름 또는 개체 이름';
    this.targetInput.dataset.widthToken = 'lg';
    this.targetInput.setAttribute('aria-label', '이름');
    body.appendChild(row('이름', this.targetInput));
    this.textInput = el('input', 'dialog-text-input'); this.textInput.placeholder = '문서에 표시할 문구';
    this.textInput.dataset.widthToken = 'lg';
    this.textInput.setAttribute('aria-label', '표시 문구');
    body.appendChild(row('표시 문구', this.textInput));
    this.errorEl = el('p', 'dialog-error mb-error'); this.errorEl.hidden = true;
    body.appendChild(this.errorEl);
    return body;
  }

  protected onConfirm(): boolean {
    const ih = this.services.getInputHandler();
    if (!ih) return false;
    if (ih.isInSeparateCaretSpace()) {
      showToast({ message: '머리말·꼬리말·각주 안에는 상호 참조를 넣을 수 없습니다.' });
      return false;
    }
    const target = this.targetInput.value.trim();
    if (target === '') {
      this.errorEl.textContent = '참조할 대상 이름을 입력해 주세요.';
      this.errorEl.hidden = false;
      return false;
    }
    const text = this.textInput.value.trim() || target;
    const pos = ih.getCursorPosition();
    void this.services.wasm.insertCrossReferenceAsync(
      pos.sectionIndex, pos.paragraphIndex, pos.charOffset, target, this.kindSelect.value, text,
    ).then(() => {
      this.services.refreshDocumentStatus();
      this.services.eventBus.emit('document-changed', 'insert-cross-reference');
      ih.focus();
      showToast({ message: '상호 참조를 넣었습니다.' });
    }).catch((err) => {
      showToast({ message: `상호 참조를 넣지 못했습니다: ${err instanceof Error ? err.message : String(err)}` });
    });
    return true;
  }
}

export const crossReferenceCommand: CommandDef = {
  id: 'insert:cross-reference',
  label: '상호 참조…',
  shortcutLabel: 'Ctrl+K,R',
  opensDialog: true,
  canExecute: (ctx) => ctx.hasDocument && ctx.isEditable && !ctx.isFormMode,
  execute(services) {
    new CrossReferenceDialog(services).show();
  },
};

// ── 검토 > 변경 내용 추적 ───────────────────────────────────────────────────

export class TrackChangesDialog extends ModalDialog {
  private recordToggle!: HTMLInputElement;
  private opSelect!: HTMLSelectElement;
  private authorInput!: HTMLInputElement;
  private textInput!: HTMLInputElement;
  private listEl!: HTMLDivElement;

  constructor(private readonly services: CommandServices) {
    super('변경 내용 추적', 480);
  }

  protected createBody(): HTMLElement {
    const view = userSettings.getViewSettings();
    const body = el('div', 'mb-dialog-body');
    const recordRow = el('label', 'dialog-row mb-check-row');
    this.recordToggle = el('input');
    this.recordToggle.type = 'checkbox';
    this.recordToggle.checked = view.trackChanges;
    this.recordToggle.addEventListener('change', () => {
      userSettings.setTrackChanges(this.recordToggle.checked);
      applyDocumentWindowPreferences();
    });
    recordRow.append(this.recordToggle, el('span', undefined, '변경 내용 추적'));
    body.appendChild(recordRow);

    this.opSelect = el('select', 'dialog-select');
    for (const [value, label] of [['insert', '삽입'], ['delete', '삭제']] as const) {
      const option = el('option', undefined, label); option.value = value; this.opSelect.appendChild(option);
    }
    body.appendChild(row('종류', this.opSelect));
    this.authorInput = el('input', 'dialog-text-input'); this.authorInput.value = '작성자';
    this.authorInput.dataset.widthToken = 'lg';
    this.authorInput.setAttribute('aria-label', '작성자');
    body.appendChild(row('작성자', this.authorInput));
    this.textInput = el('input', 'dialog-text-input'); this.textInput.placeholder = '기록할 내용';
    this.textInput.dataset.widthToken = 'xl';
    this.textInput.setAttribute('aria-label', '내용');
    body.appendChild(row('내용', this.textInput));

    const actions = el('div', 'dialog-row');
    const add = el('button', 'dialog-btn', '기록 추가');
    add.type = 'button';
    add.dataset.buttonWidth = 'md';
    add.addEventListener('click', () => void this.addChange());
    const acceptAll = el('button', 'dialog-btn', '모두 수락');
    acceptAll.type = 'button';
    acceptAll.dataset.buttonWidth = 'md';
    acceptAll.addEventListener('click', () => void this.resolveAll(true));
    const rejectAll = el('button', 'dialog-btn', '모두 거부');
    rejectAll.type = 'button';
    rejectAll.dataset.buttonWidth = 'md';
    rejectAll.addEventListener('click', () => void this.resolveAll(false));
    actions.append(add, acceptAll, rejectAll);
    body.appendChild(actions);

    body.appendChild(el('div', 'dialog-section-title', '추적된 변경'));
    this.listEl = el('div', 'mb-track-items');
    body.appendChild(this.listEl);
    return body;
  }

  override show(): void {
    super.show();
    orderDialogFooter(this.dialog);
    void this.reload();
  }

  private async addChange(): Promise<void> {
    const text = this.textInput.value;
    if (text.trim() === '') {
      showToast({ message: '기록할 내용을 입력해 주세요.' });
      return;
    }
    const ih = this.services.getInputHandler();
    if (!ih) return;
    const pos = ih.getCursorPosition();
    let id = 1;
    try {
      const changes = await this.services.wasm.listTrackChangesAsync();
      id = changes.reduce((max, c) => Math.max(max, Number(c.id) || 0), 0) + 1;
    } catch { /* start from 1 */ }
    try {
      await this.services.wasm.insertTrackChangeAsync(
        pos.sectionIndex,
        pos.paragraphIndex,
        id,
        this.opSelect.value === 'delete' ? 'delete' : 'insert',
        this.authorInput.value.trim() || '작성자',
        text,
      );
      this.textInput.value = '';
      this.services.eventBus.emit('document-changed', 'insert-track-change');
      await this.reload();
    } catch (err) {
      showToast({ message: `변경 내용을 기록하지 못했습니다: ${err instanceof Error ? err.message : String(err)}` });
    }
  }

  private async resolveAll(accept: boolean): Promise<void> {
    try {
      await this.services.wasm.resolveTrackChangeAsync(null, accept);
      this.services.eventBus.emit('document-changed', 'resolve-track-change');
      await this.reload();
    } catch (err) {
      showToast({ message: `변경 내용을 처리하지 못했습니다: ${err instanceof Error ? err.message : String(err)}` });
    }
  }

  private async resolveOne(id: number, accept: boolean): Promise<void> {
    try {
      await this.services.wasm.resolveTrackChangeAsync(id, accept);
      this.services.eventBus.emit('document-changed', 'resolve-track-change');
      await this.reload();
    } catch (err) {
      showToast({ message: `변경 내용을 처리하지 못했습니다: ${err instanceof Error ? err.message : String(err)}` });
    }
  }

  private async reload(): Promise<void> {
    if (!this.listEl) return;
    let changes: Array<Record<string, unknown>> = [];
    try { changes = await this.services.wasm.listTrackChangesAsync(); } catch { changes = []; }
    this.listEl.replaceChildren();
    if (changes.length === 0) {
      this.listEl.appendChild(el('p', 'mb-empty', '추적된 변경이 없습니다.'));
      return;
    }
    for (const change of changes) {
      const line = el('div', 'mb-track-item');
      const id = Number(change.id) || 0;
      const op = change.op === 'delete' ? '삭제' : '삽입';
      line.appendChild(el('span', 'mb-track-text', `[${op}] ${String(change.author ?? '')} — ${String(change.text ?? '')}`));
      const accept = el('button', 'dialog-btn', '수락'); accept.type = 'button';
      accept.addEventListener('click', () => void this.resolveOne(id, true));
      const reject = el('button', 'dialog-btn', '거부'); reject.type = 'button';
      reject.addEventListener('click', () => void this.resolveOne(id, false));
      line.append(accept, reject);
      this.listEl.appendChild(line);
    }
  }
}

export const trackChangesToggleCommand: CommandDef = {
  id: 'edit:track-changes-toggle',
  label: '변경 내용 추적',
  execute() {
    const next = !userSettings.getViewSettings().trackChanges;
    userSettings.setTrackChanges(next);
    applyDocumentWindowPreferences();
    showToast({ message: next ? '변경 내용 추적을 켰습니다.' : '변경 내용 추적을 껐습니다.' });
  },
};

export const trackChangesDialogCommand: CommandDef = {
  id: 'edit:track-changes',
  label: '변경 내용 추적 목록…',
  opensDialog: true,
  canExecute: (ctx) => ctx.hasDocument,
  execute(services) {
    new TrackChangesDialog(services).show();
  },
};

const resolveAllCommand = (id: string, label: string, accept: boolean): CommandDef => ({
  id,
  label,
  canExecute: (ctx) => ctx.hasDocument,
  async execute(services) {
    try {
      await services.wasm.resolveTrackChangeAsync(null, accept);
      services.refreshDocumentStatus();
      services.eventBus.emit('document-changed', 'resolve-track-change');
      showToast({ message: accept ? '모든 변경 내용을 수락했습니다.' : '모든 변경 내용을 거부했습니다.' });
    } catch (err) {
      showToast({ message: `변경 내용을 처리하지 못했습니다: ${err instanceof Error ? err.message : String(err)}` });
    }
  },
});

export const trackAcceptAllCommand = resolveAllCommand('edit:track-accept-all', '변경 내용 모두 수락', true);
export const trackRejectAllCommand = resolveAllCommand('edit:track-reject-all', '변경 내용 모두 거부', false);

// ── 도움말 > 도움말 ─────────────────────────────────────────────────────────

export class HelpDialog extends ModalDialog {
  constructor() {
    super('도움말', 440);
  }

  override show(): void {
    super.show();
    orderDialogFooter(this.dialog);
  }

  protected createBody(): HTMLElement {
    const body = el('div', 'mb-dialog-body mb-help-body');
    body.appendChild(el('div', 'dialog-section-title', 'ConsorsOffice 한글 편집기 도움말'));
    const list = el('ul', 'mb-help-items');
    for (const line of [
      '파일 ▸ 새 탭(Ctrl+T)으로 여러 문서를 탭으로 열고 전환할 수 있습니다.',
      '파일 ▸ 문서마당에서 기본 서식을 새 문서로 열 수 있습니다.',
      '보기 ▸ 쪽 윤곽으로 쪽 테두리를 표시하거나 숨길 수 있습니다.',
      '보기 ▸ 문서 창에서 문서 탭, 상황 선, 이동 막대, 문서 창 모양을 설정합니다.',
      '입력 ▸ 차트에서 종류·항목·값을 정해 차트를 넣을 수 있습니다.',
      '입력 ▸ 상호 참조(Ctrl+K,R)로 대상 이름과 표시 문구를 가진 %xrf 필드를 넣습니다.',
      '검토 ▸ 변경 내용 추적에서 삽입·삭제 기록을 남기고 수락·거부합니다.',
    ]) {
      list.appendChild(el('li', undefined, line));
    }
    body.appendChild(list);
    return body;
  }
}

export const helpCommand: CommandDef = {
  id: 'help:help',
  label: '도움말',
  shortcutLabel: 'F1',
  opensDialog: true,
  execute() {
    new HelpDialog().show();
  },
};
