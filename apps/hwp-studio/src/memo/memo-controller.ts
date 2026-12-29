// Right-side HWP memo window, margin cards, anchor highlights and leader guides.
// Memos come from the native session (HWPX `<hp:fieldBegin type="MEMO">`); the panel uses
// the existing `.memo-margin` / `.memo-card` / `.memo-highlight-layer` / `.memo-margin-guides`
// styles and the bundle's Korean labels.
import type { CommandServices } from '@/command/types';
import type { MemoInfo } from '@/core/memo-editor';
import { formatMemoDate } from '@/core/memo-editor';
import { memoShapeCss, DEFAULT_MEMO_SHAPE, normalizeMemoShape, type MemoShapeInfo } from '@/core/memo-shape';
import { userSettings } from '@/core/user-settings';
import { isRecord, parseWasmJson } from '../core/wasm-boundary.ts';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

interface AnchorBox {
  memo: MemoInfo;
  left: number;
  top: number;
  width: number;
  height: number;
  pageIndex: number;
}

export class MemoController {
  private readonly scrollContainer: HTMLElement;
  private readonly scrollContent: HTMLElement;
  private readonly editorArea: HTMLElement;
  private readonly panel: HTMLElement;
  private readonly cards: HTMLElement;
  private readonly closeButton: HTMLButtonElement;
  private readonly highlightLayer: HTMLElement;
  private readonly guideSvg: SVGSVGElement;
  private readonly unsubscribers: (() => void)[] = [];
  private activeId: number | null = null;
  private refreshFrame: number | null = null;
  private cardsById = new Map<number, HTMLElement>();
  editHandler: ((id: number) => void) | null = null;

  constructor(private readonly services: CommandServices) {
    this.scrollContainer = document.getElementById('scroll-container')!;
    this.scrollContent = document.getElementById('scroll-content')!;
    this.editorArea = document.getElementById('editor-area')!;
    this.panel = document.getElementById('memo-margin')!;
    this.cards = document.getElementById('memo-margin-cards')!;
    this.closeButton = document.getElementById('memo-margin-close') as HTMLButtonElement;
    this.highlightLayer = el('div', 'memo-highlight-layer');
    this.highlightLayer.id = 'memo-highlight-layer';
    this.highlightLayer.setAttribute('aria-hidden', 'true');
    this.scrollContainer.appendChild(this.highlightLayer);
    this.guideSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.guideSvg.setAttribute('class', 'memo-margin-guides');
    this.guideSvg.setAttribute('aria-hidden', 'true');
    this.editorArea.appendChild(this.guideSvg);

    this.closeButton?.addEventListener('click', () => this.setVisible(false));
    this.scrollContainer.addEventListener('scroll', () => this.scheduleRefresh(false));
    window.addEventListener('resize', () => this.scheduleRefresh(false));
    const onMemos = () => this.scheduleRefresh(true);
    this.unsubscribers.push(this.services.eventBus.on('memos-changed', onMemos));
    this.unsubscribers.push(this.services.eventBus.on('memo-shape-changed', onMemos));
    this.unsubscribers.push(this.services.eventBus.on('document-view-changed', () => this.scheduleRefresh(false)));
    this.unsubscribers.push(this.services.eventBus.on('zoom-changed', () => this.scheduleRefresh(false)));
    this.unsubscribers.push(this.services.eventBus.on('document-changed', () => this.scheduleRefresh(false)));
    this.unsubscribers.push(this.services.eventBus.on('document-layout-refreshed', () => this.scheduleRefresh(false)));
    this.unsubscribers.push(this.services.eventBus.on('document-view-loaded', () => this.scheduleRefresh(true)));
    this.unsubscribers.push(this.services.eventBus.on('document-swapped', () => this.scheduleRefresh(true)));
    this.unsubscribers.push(this.services.eventBus.on('memo-view-toggle', (kind: unknown) => {
      if (kind === 'visibility') this.setVisible(!this.isVisible());
      else if (kind === 'guides') this.toggleGuides();
    }));
    this.services.wasm.onMemosChanged = () => {
      this.services.eventBus.emit('memos-changed');
    };
    this.syncMenu();
    this.refresh(true);
  }

  dispose(): void {
    for (const off of this.unsubscribers) off();
    this.unsubscribers.length = 0;
    if (this.refreshFrame !== null) cancelAnimationFrame(this.refreshFrame);
    this.highlightLayer.remove();
    this.guideSvg.remove();
  }

  isVisible(): boolean {
    return Boolean(userSettings.getViewSettings().memoVisible);
  }

  guidesVisible(): boolean {
    return Boolean(userSettings.getViewSettings().showMemoGuides);
  }

  setVisible(visible: boolean): void {
    userSettings.setMemoVisible(visible);
    this.syncMenu();
    this.refresh(true);
  }

  toggleGuides(): void {
    userSettings.setShowMemoGuides(!this.guidesVisible());
    this.syncMenu();
    this.refresh(true);
  }

  select(id: number | null, focus = false): void {
    this.activeId = id;
    for (const [memoId, card] of this.cardsById) {
      card.classList.toggle('is-active', memoId === id);
      card.setAttribute('aria-current', memoId === id ? 'true' : 'false');
    }
    for (const span of this.highlightLayer.querySelectorAll<HTMLElement>('span[data-memo-id]')) {
      span.classList.toggle('is-active', Number(span.dataset.memoId) === id);
    }
    if (focus && id !== null) {
      const memo = this.services.wasm.getMemos().find((item) => item.id === id);
      if (memo) this.focusMemo(memo);
    }
    this.drawGuides();
  }

  focusMemo(memo: MemoInfo): boolean {
    const ih = this.services.getInputHandler();
    if (!ih) return false;
    const target = this.services.wasm.getMemoTarget(memo);
    if (!target) return false;
    return ih.focusMemoRange(target.start, target.end, target.rect);
  }

  deleteMemo(id: number): void {
    const ih = this.services.getInputHandler();
    const remove = () => {
      const result = parseWasmJson(this.services.wasm.removeMemo(id), isRecord, 'removeMemo', 4096);
      if (result.ok !== true) throw new Error(result.message || '메모를 지우지 못했습니다.');
      if (this.activeId === id) this.activeId = null;
    };
    try {
      if (ih) {
        const cursor = ih.getCursorPosition();
        ih.executeOperation({
          kind: 'snapshot',
          operationType: 'deleteMemo',
          selectionBefore: null,
          operation: () => { remove(); return cursor; },
        });
      } else {
        remove();
      }
    } catch {
      /* the bridge records the failure; the panel refreshes from the authoritative state */
    }
    this.scheduleRefresh(true);
  }

  private syncMenu(): void {
    const visible = this.isVisible();
    const guides = this.guidesVisible();
    document.querySelectorAll<HTMLElement>('[data-cmd="view:memo-visibility"]').forEach((item) => {
      item.classList.toggle('active', visible);
      item.setAttribute('aria-checked', String(visible));
    });
    document.querySelectorAll<HTMLElement>('[data-cmd="view:memo-guides"]').forEach((item) => {
      item.classList.toggle('active', guides);
      item.setAttribute('aria-checked', String(guides));
    });
  }

  private scheduleRefresh(rebuildCards: boolean): void {
    if (rebuildCards) this.pendingRebuild = true;
    if (this.refreshFrame !== null) return;
    this.refreshFrame = requestAnimationFrame(() => {
      this.refreshFrame = null;
      const rebuild = this.pendingRebuild;
      this.pendingRebuild = false;
      this.refresh(rebuild);
    });
  }

  private pendingRebuild = false;

  private currentShape(): MemoShapeInfo {
    const shapes = this.services.wasm.getMemoShapes?.() ?? [];
    return shapes.length > 0 ? normalizeMemoShape(shapes[0]) : DEFAULT_MEMO_SHAPE;
  }

  private applyShapeToPanel(): void {
    const css = memoShapeCss(this.currentShape());
    for (const target of [this.panel, this.highlightLayer, this.guideSvg]) {
      for (const [key, value] of Object.entries(css)) target.style.setProperty(key, value);
    }
  }

  private anchorBox(memo: MemoInfo): AnchorBox | null {
    const target = this.services.wasm.getMemoTarget(memo);
    if (!target) return null;
    const pageIndex = target.rect.pageIndex;
    const canvas = this.scrollContent.querySelector<HTMLCanvasElement>(
      `canvas.document-page-canvas[data-rhwp-page="${pageIndex}"]`,
    );
    const pageInfo = this.services.wasm.getPageInfo(pageIndex);
    const zoom = this.services.getViewportManager()?.getZoom() ?? 1;
    const containerRect = this.scrollContainer.getBoundingClientRect();
    let pageLeft: number;
    let pageTop: number;
    let scale: number;
    if (canvas) {
      const rect = canvas.getBoundingClientRect();
      pageLeft = rect.left - containerRect.left + this.scrollContainer.scrollLeft;
      pageTop = rect.top - containerRect.top + this.scrollContainer.scrollTop;
      scale = rect.width / Math.max(1, pageInfo.width);
    } else {
      pageLeft = Math.max(0, (this.scrollContent.clientWidth - pageInfo.width * zoom) / 2);
      pageTop = pageIndex * (pageInfo.height * zoom + 10);
      scale = zoom;
    }
    const h = target.highlight.find((r) => r.pageIndex === pageIndex);
    const raw = h ?? {
      pageIndex,
      x: target.rect.x,
      y: target.rect.y,
      width: memo.startCharIdx !== null && memo.endCharIdx !== null
        ? Math.max(4, Math.abs(memo.endCharIdx - memo.startCharIdx) * 7)
        : 4,
      height: target.rect.height,
    };
    return {
      memo,
      left: pageLeft + raw.x * scale,
      top: pageTop + raw.y * scale,
      width: Math.max(4, raw.width * scale),
      height: Math.max(8, raw.height * scale),
      pageIndex,
    };
  }

  private memoAreaLabel(memo: MemoInfo): string {
    if (memo.paraIndex === null) return '';
    if (memo.path && memo.path.length > 0) {
      const last = memo.path[memo.path.length - 1];
      return last.type === 'cell' ? '표 셀' : '글상자';
    }
    return '본문';
  }

  private buildCard(memo: MemoInfo): HTMLElement {
    const card = el('div', 'memo-card');
    card.setAttribute('role', 'button');
    card.tabIndex = 0;
    card.dataset.memoId = String(memo.id);
    card.setAttribute('aria-label', memo.text.trim() || '메모');
    const header = el('header');
    header.append(el('strong', 'memo-card-author', memo.author.trim() || '작성자 없음'));
    const dateText = formatMemoDate(memo.date);
    if (dateText) {
      const time = el('time', undefined, dateText);
      if (memo.date) time.dateTime = memo.date;
      header.appendChild(time);
    }
    const body = el('div', 'memo-card-open', memo.text.trim() || '내용 없음');
    const metaParts: string[] = [];
    if (memo.page >= 0) metaParts.push(`${memo.page + 1}쪽`);
    const area = this.memoAreaLabel(memo);
    if (area) metaParts.push(area);
    const actions = el('div', 'memo-card-actions');
    const editButton = el('button', undefined, '편집');
    editButton.type = 'button';
    editButton.addEventListener('click', (event) => {
      event.stopPropagation();
      this.select(memo.id);
      this.editHandler?.(memo.id);
    });
    const deleteButton = el('button', undefined, '메모 지우기');
    deleteButton.type = 'button';
    deleteButton.addEventListener('click', (event) => {
      event.stopPropagation();
      this.deleteMemo(memo.id);
    });
    actions.append(editButton, deleteButton);
    card.append(header, body);
    if (metaParts.length > 0) card.append(el('div', 'memo-list-meta', metaParts.join(' · ')));
    card.append(actions);
    if (this.activeId === memo.id) card.classList.add('is-active');
    card.addEventListener('click', () => {
      this.select(memo.id, true);
    });
    card.addEventListener('keydown', (event) => {
      if (event.target !== card) return;
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        this.select(memo.id, true);
      }
    });
    return card;
  }

  refresh(rebuildCards: boolean): void {
    const wasm = this.services.wasm;
    const memos = wasm.getMemos?.() ?? [];
    const visible = this.isVisible();
    this.applyShapeToPanel();
    const showPanel = visible && memos.length > 0;
    this.panel.hidden = !showPanel;
    if (!visible) {
      this.highlightLayer.replaceChildren();
      this.guideSvg.replaceChildren();
      this.cards.replaceChildren();
      this.cardsById.clear();
      return;
    }
    let boxes: AnchorBox[] = [];
    for (const memo of memos) {
      const box = this.anchorBox(memo);
      if (box) boxes.push(box);
    }
    if (rebuildCards) {
      this.cards.replaceChildren();
      this.cardsById.clear();
      const empty = el('p', 'memo-margin-empty', '이 화면에 표시할 메모가 없습니다.');
      if (memos.length === 0) this.cards.appendChild(empty);
      const track = el('div', 'memo-margin-track');
      const ordered = [...memos].sort((a, b) => {
        const ao = [a.sectionIndex, a.paraIndex ?? 0, a.startCharIdx ?? 0, a.id];
        const bo = [b.sectionIndex, b.paraIndex ?? 0, b.startCharIdx ?? 0, b.id];
        for (let i = 0; i < ao.length; i += 1) if (ao[i] !== bo[i]) return ao[i] - bo[i];
        return 0;
      });
      for (const memo of ordered) {
        const card = this.buildCard(memo);
        this.cardsById.set(memo.id, card);
        track.appendChild(card);
      }
      this.cards.appendChild(track);
    }
    // highlights
    this.highlightLayer.replaceChildren();
    for (const box of boxes) {
      const span = el('span');
      span.dataset.memoId = String(box.memo.id);
      span.style.left = `${box.left}px`;
      span.style.top = `${box.top}px`;
      span.style.width = `${box.width}px`;
      span.style.height = `${box.height}px`;
      if (box.memo.id === this.activeId) span.classList.add('is-active');
      this.highlightLayer.appendChild(span);
    }
    this.drawGuides(boxes);
  }

  private drawGuides(boxes?: AnchorBox[]): void {
    const editorRect = this.editorArea.getBoundingClientRect();
    this.guideSvg.setAttribute('viewBox', `0 0 ${Math.max(1, editorRect.width)} ${Math.max(1, editorRect.height)}`);
    this.guideSvg.setAttribute('width', String(Math.max(1, editorRect.width)));
    this.guideSvg.setAttribute('height', String(Math.max(1, editorRect.height)));
    this.guideSvg.replaceChildren();
    if (!this.isVisible() || !this.guidesVisible()) return;
    const memos = boxes ? boxes.map((b) => b.memo) : (this.services.wasm.getMemos?.() ?? []);
    for (const memo of memos) {
      const card = this.cardsById.get(memo.id);
      const box = boxes?.find((b) => b.memo.id === memo.id) ?? this.anchorBox(memo);
      if (!card || !box) continue;
      const canvas = this.scrollContent.querySelector<HTMLCanvasElement>(
        `canvas.document-page-canvas[data-rhwp-page="${box.pageIndex}"]`,
      );
      if (!canvas) continue;
      const canvasRect = canvas.getBoundingClientRect();
      const cardRect = card.getBoundingClientRect();
      const pageInfo = this.services.wasm.getPageInfo(box.pageIndex);
      const scale = canvasRect.width / Math.max(1, pageInfo.width);
      const target = this.services.wasm.getMemoTarget(memo);
      if (!target) continue;
      const h = target.highlight.find((r) => r.pageIndex === box.pageIndex);
      const anchorX = canvasRect.left + (h ? h.x + h.width : target.rect.x) * scale - editorRect.left;
      const anchorY = canvasRect.top + (h ? h.y + h.height * 0.5 : target.rect.y) * scale - editorRect.top;
      const cardX = cardRect.left - editorRect.left;
      const cardY = cardRect.top - editorRect.top + Math.min(cardRect.height * 0.5, 18);
      if (cardRect.bottom < editorRect.top || cardRect.top > editorRect.bottom) continue;
      const line = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
      line.setAttribute('points', `${anchorX.toFixed(1)},${anchorY.toFixed(1)} ${cardX.toFixed(1)},${cardY.toFixed(1)}`);
      if (memo.id === this.activeId) line.classList.add('is-active');
      this.guideSvg.appendChild(line);
    }
  }
}
