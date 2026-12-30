// ConsorsOffice: HWP 편집 화면 나누기 (나누지 않음 / 가로로 나누기 / 세로로 나누기 / 가로 세로 나누기).
// Renders live, independently scrollable secondary page views alongside `#scroll-container` using
// SVG page renders wrapped in Blob URLs (zero inline-SVG script/ID collision) and preserves each
// split pane's scroll offset across local edits and remote shared-buffer updates.

import type { CommandDefinition } from '@/command/types';

export type HwpSplitMode = 'none' | 'horizontal' | 'vertical' | 'quad';

export interface HwpSplitPageSource {
  readonly pageCount: number;
  renderPageSvg(page: number): string | Promise<string>;
}

export interface HwpSplitViewController {
  getMode(): HwpSplitMode;
  setMode(mode: HwpSplitMode): Promise<void>;
  refresh(options?: { preserveScroll?: boolean }): Promise<void>;
  getPrimarySplitScrollTop(): number;
  setPrimarySplitScrollTop(y: number): void;
  getScrollStates(): Array<{ top: number; left: number }>;
  restoreScrollStates(states: Array<{ top: number; left: number }>): void;
  dispose(): void;
}

const MAX_SPLIT_PAGES = 32;
const DEFAULT_SPLIT_RATIO = 50;
const MIN_SPLIT_RATIO = 20;
const MAX_SPLIT_RATIO = 80;

export function createHwpSplitView(deps: {
  getSource: () => HwpSplitPageSource;
  onLayoutChanged?: () => void;
}): HwpSplitViewController {
  let mode: HwpSplitMode = 'none';
  let ratio = DEFAULT_SPLIT_RATIO;
  let refreshSeq = 0;
  let activeUrls: string[] = [];
  let refreshTimer: number | null = null;

  const root = (): HTMLElement | null => document.getElementById('editor-panes');

  function revokeUrls(): void {
    for (const url of activeUrls) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore already-revoked object URLs.
      }
    }
    activeUrls = [];
  }

  function syncMenuAndToolbarState(): void {
    const map: Record<HwpSplitMode, string> = {
      none: 'view:split-none',
      horizontal: 'view:split-horizontal',
      vertical: 'view:split-vertical',
      quad: 'view:split-quad',
    };
    for (const [m, cmd] of Object.entries(map)) {
      const checked = m === mode ? 'true' : 'false';
      document.querySelectorAll(`[data-cmd="${cmd}"]`).forEach((el) => {
        el.setAttribute('aria-checked', checked);
      });
    }
    const splitBtn = document.getElementById('tb-hwp-split-main');
    if (splitBtn) {
      splitBtn.classList.toggle('active', mode !== 'none');
      splitBtn.setAttribute('aria-pressed', mode !== 'none' ? 'true' : 'false');
    }
  }

  function applyRatioCss(): void {
    const host = root();
    if (!host) return;
    host.style.setProperty('--hwp-split-ratio', `${ratio}%`);
  }

  function bindDividerDrag(divider: HTMLElement): void {
    divider.addEventListener('pointerdown', (ev) => {
      if (mode !== 'horizontal' && mode !== 'vertical') return;
      const host = root();
      if (!host) return;
      ev.preventDefault();
      const rect = host.getBoundingClientRect();
      const isHoriz = mode === 'horizontal';
      const move = (e: PointerEvent) => {
        const span = isHoriz ? rect.height : rect.width;
        if (span <= 0) return;
        const pos = isHoriz ? e.clientY - rect.top : e.clientX - rect.left;
        ratio = Math.max(MIN_SPLIT_RATIO, Math.min(MAX_SPLIT_RATIO, Math.round((pos / span) * 100)));
        applyRatioCss();
        deps.onLayoutChanged?.();
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    });
    divider.addEventListener('dblclick', () => {
      void setMode('none');
    });
  }

  function ensureSplitDom(): HTMLElement[] {
    const host = root();
    if (!host) return [];
    host.dataset.splitMode = mode;
    applyRatioCss();

    host.querySelectorAll('.hwp-split-divider, .hwp-split-pane').forEach((el) => el.remove());
    if (mode === 'none') return [];

    const paneCount = mode === 'quad' ? 3 : 1;
    if (paneCount === 1) {
      const divider = document.createElement('div');
      divider.id = 'hwp-split-divider';
      divider.className = 'hwp-split-divider';
      divider.setAttribute('role', 'separator');
      divider.setAttribute('aria-orientation', mode === 'horizontal' ? 'horizontal' : 'vertical');
      divider.setAttribute('aria-label', '편집 화면 분할 경계선');
      divider.title = '끌어서 크기 조절 · 더블 클릭으로 나누기 해제';
      bindDividerDrag(divider);
      host.appendChild(divider);
    }

    const panes: HTMLElement[] = [];
    for (let i = 1; i <= paneCount; i += 1) {
      const pane = document.createElement('section');
      pane.id = `hwp-split-pane-${i}`;
      pane.className = 'hwp-split-pane';
      pane.setAttribute('aria-label', `분할 편집 화면 ${i + 1}`);
      pane.tabIndex = 0;
      const track = document.createElement('div');
      track.className = 'hwp-split-track';
      pane.appendChild(track);
      host.appendChild(pane);
      panes.push(pane);
    }
    return panes;
  }

  function existingPanes(): HTMLElement[] {
    const host = root();
    if (!host) return [];
    return Array.from(host.querySelectorAll<HTMLElement>('.hwp-split-pane'));
  }

  async function renderPagesIntoPanes(panes: HTMLElement[], preserveScroll: boolean): Promise<void> {
    if (panes.length === 0) return;
    const seq = ++refreshSeq;
    const savedScrolls = panes.map((pane) => ({ top: pane.scrollTop, left: pane.scrollLeft }));
    const source = deps.getSource();
    const total = Math.max(0, Math.min(source.pageCount, MAX_SPLIT_PAGES));
    const svgs: string[] = [];
    for (let i = 0; i < total; i += 1) {
      try {
        const svg = await Promise.resolve(source.renderPageSvg(i));
        if (seq !== refreshSeq) return;
        if (typeof svg === 'string' && svg.length > 0) svgs.push(svg);
      } catch {
        // Skip an individual page render failure without breaking remaining pages.
      }
    }
    if (seq !== refreshSeq || mode === 'none') return;

    const nextUrls = svgs.map((svg) => URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' })));
    const prevUrls = activeUrls;
    activeUrls = nextUrls;

    panes.forEach((pane, paneIdx) => {
      const track = pane.querySelector<HTMLElement>('.hwp-split-track') ?? pane;
      const frag = document.createDocumentFragment();
      nextUrls.forEach((url, pageIdx) => {
        const card = document.createElement('figure');
        card.className = 'hwp-split-page';
        card.dataset.pageIndex = String(pageIdx);
        const img = document.createElement('img');
        img.className = 'hwp-split-page-img';
        img.alt = `${pageIdx + 1}쪽`;
        img.src = url;
        img.draggable = false;
        const caption = document.createElement('figcaption');
        caption.className = 'hwp-split-page-num';
        caption.textContent = `${pageIdx + 1} / ${Math.max(1, source.pageCount)} 쪽`;
        card.append(img, caption);
        frag.appendChild(card);
      });
      track.replaceChildren(frag);
      if (preserveScroll && savedScrolls[paneIdx]) {
        pane.scrollTop = savedScrolls[paneIdx].top;
        pane.scrollLeft = savedScrolls[paneIdx].left;
      }
    });

    for (const url of prevUrls) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore already-revoked object URLs.
      }
    }
  }

  async function setMode(nextMode: HwpSplitMode): Promise<void> {
    if (nextMode === mode && (mode === 'none' || existingPanes().length > 0)) {
      syncMenuAndToolbarState();
      return;
    }
    mode = nextMode;
    if (mode === 'none') {
      refreshSeq += 1;
      revokeUrls();
    } else {
      ratio = DEFAULT_SPLIT_RATIO;
    }
    const panes = ensureSplitDom();
    syncMenuAndToolbarState();
    deps.onLayoutChanged?.();
    if (panes.length > 0) {
      await renderPagesIntoPanes(panes, false);
    }
  }

  async function refresh(options?: { preserveScroll?: boolean }): Promise<void> {
    if (refreshTimer !== null) {
      window.clearTimeout(refreshTimer);
      refreshTimer = null;
    }
    if (mode === 'none') return;
    const panes = existingPanes();
    if (panes.length === 0) return;
    await renderPagesIntoPanes(panes, options?.preserveScroll !== false);
  }

  function scheduleRefresh(): void {
    if (mode === 'none') return;
    if (refreshTimer !== null) window.clearTimeout(refreshTimer);
    refreshTimer = window.setTimeout(() => {
      refreshTimer = null;
      void refresh({ preserveScroll: true });
    }, 80);
  }

  function getPrimarySplitScrollTop(): number {
    const first = existingPanes()[0];
    return first ? first.scrollTop : 0;
  }

  function setPrimarySplitScrollTop(y: number): void {
    const first = existingPanes()[0];
    if (first && Number.isFinite(y) && y >= 0) {
      first.scrollTop = y;
    }
  }

  function getScrollStates(): Array<{ top: number; left: number }> {
    return existingPanes().map((pane) => ({ top: pane.scrollTop, left: pane.scrollLeft }));
  }

  function restoreScrollStates(states: Array<{ top: number; left: number }>): void {
    const panes = existingPanes();
    panes.forEach((pane, idx) => {
      const s = states[idx];
      if (!s) return;
      if (Number.isFinite(s.top) && s.top >= 0) pane.scrollTop = s.top;
      if (Number.isFinite(s.left) && s.left >= 0) pane.scrollLeft = s.left;
    });
  }

  function dispose(): void {
    if (refreshTimer !== null) window.clearTimeout(refreshTimer);
    refreshTimer = null;
    refreshSeq += 1;
    revokeUrls();
  }

  syncMenuAndToolbarState();

  return {
    getMode: () => mode,
    setMode,
    refresh: async (options) => {
      if (options?.preserveScroll === false) {
        await refresh(options);
      } else {
        scheduleRefresh();
      }
    },
    getPrimarySplitScrollTop,
    setPrimarySplitScrollTop,
    getScrollStates,
    restoreScrollStates,
    dispose,
  };
}

export function createHwpSplitCommands(controller: HwpSplitViewController): CommandDefinition[] {
  return [
    {
      id: 'view:split-none',
      label: '나누지 않음',
      category: 'view',
      execute() {
        void controller.setMode('none');
      },
    },
    {
      id: 'view:split-horizontal',
      label: '가로로 나누기',
      category: 'view',
      execute() {
        void controller.setMode('horizontal');
      },
    },
    {
      id: 'view:split-vertical',
      label: '세로로 나누기',
      category: 'view',
      execute() {
        void controller.setMode('vertical');
      },
    },
    {
      id: 'view:split-quad',
      label: '가로 세로 나누기',
      category: 'view',
      execute() {
        void controller.setMode('quad');
      },
    },
  ];
}
