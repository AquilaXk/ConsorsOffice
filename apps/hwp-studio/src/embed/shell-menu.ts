// ConsorsOffice extension: the editor's 파일 menu is made of shell commands. The shell owns
// documents and windows (new, open, recent, save, save as, print, close), so the editor only forwards the
// command name over the embed port; the shell re-checks it against its own whitelist. The shell also
// pushes its theme and a recent-documents list (opaque id + display name, never a path) into the
// editor (`setShellContext`), so the window has one menu row and one theme.

export const SHELL_COMMAND_REASON = 'shell_command' as const;
export const SHELL_TOOLBAR_LABELS_REASON = 'shell_toolbar_labels' as const;
export const SHELL_CHROME_INSETS_REASON = 'shell_chrome_insets' as const;
const MAX_COPILOT_INSET_RIGHT = 600;
export const SHELL_COMMANDS = [
  'new',
  'open',
  'recent',
  'recent-dialog',
  'save',
  'save-as',
  'save-distribution',
  'import-pdf',
  'export-pdf',
  'print-preview',
  'print',
  'close',
  'about',
  'theme-system',
  'theme-light',
  'theme-dark',
  'theme-toggle',
  'new-window',
  'arrange-horizontal',
  'arrange-vertical',
  'arrange-cascade',
  'minimize-all',
  'switch-windows',
  'window-list',
  'focus-window',
  'refresh-open-windows',
  'hwp-undo',
  'hwp-redo',
] as const;
export type ShellCommand = (typeof SHELL_COMMANDS)[number];
export const SHELL_THEMES = ['light', 'dark', 'system'] as const;
export type ShellTheme = (typeof SHELL_THEMES)[number];
export const SHELL_SAVE_FORMATS = ['hwp', 'hwpx'] as const;
const SHELL_COMMAND_SET: ReadonlySet<string> = new Set<string>(SHELL_COMMANDS);
const SHELL_THEME_SET: ReadonlySet<string> = new Set<string>(SHELL_THEMES);
const SHELL_SAVE_FORMAT_SET: ReadonlySet<string> = new Set<string>(SHELL_SAVE_FORMATS);
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_RECENTS = 10;
const MAX_OPEN_WINDOWS = 9;
const MAX_NAME_LENGTH = 200;

export interface ShellRecent {
  id: string;
  name: string;
}

export interface ShellOpenWindow {
  id: string;
  title: string;
  active: boolean;
}

export interface ShellContext {
  theme: ShellTheme | null;
  recents: ShellRecent[] | null;
  /** Whether the shell can export a searchable PDF (desktop app only); null = not stated. */
  pdfExport: boolean | null;
  /** Whether toolbar button text labels are shown in the outer shell; null = not stated. */
  toolbarLabels: boolean | null;
  /** Whether the outer shell Copilot panel is open; null = not stated. */
  copilotOpen: boolean | null;
  /** Right inset in CSS px reserved inside `#editor-area` for the docked Copilot panel; null = not stated. */
  copilotInsetRight: number | null;
  /** Whether this HWP window is currently joined to a live shared buffer group (PD-1137); null = not stated. */
  sharedActive: boolean | null;
  /** Whether shared HWP undo is available; null = not stated. */
  sharedCanUndo: boolean | null;
  /** Whether shared HWP redo is available; null = not stated. */
  sharedCanRedo: boolean | null;
  /** Display file name with optional `:N` shared window suffix; null = not stated. */
  displayFileName: string | null;
  /** Currently open document windows shown at the bottom of the 보기 dropdown (max 9, PD-1138); null = not stated. */
  openWindows: ShellOpenWindow[] | null;
}

export interface ShellCommandPayload {
  schemaVersion: 1;
  reason: typeof SHELL_COMMAND_REASON;
  command: ShellCommand;
  id?: string;
  format?: (typeof SHELL_SAVE_FORMATS)[number];
  anchorX?: number;
  anchorY?: number;
}

export function isShellTheme(value: unknown): value is ShellTheme {
  return typeof value === 'string' && SHELL_THEME_SET.has(value);
}

/** Theme named in the frame URL (first paint), if valid. */
export function parseShellTheme(search: string): ShellTheme | null {
  const value = new URLSearchParams(search).get('theme');
  return isShellTheme(value) ? value : null;
}

/** Toolbar-label preference named in the frame URL (first paint), if stated. */
export function parseShellToolbarLabels(search: string): boolean | null {
  const value = new URLSearchParams(search).get('toolbarLabels');
  if (value === 'hidden') return false;
  if (value === 'shown') return true;
  return null;
}

/**
 * Whether the shell draws the menu bar natively (macOS desktop app) and the frame URL says `nativeMenu=1`.
 * The official menu is one bar, so the editor hides its own then; everywhere else it is the window's menu.
 */
export function parseShellNativeMenu(search: string): boolean {
  return new URLSearchParams(search).get('nativeMenu') === '1';
}

/** Validates what the shell pushed; anything malformed is dropped rather than applied. */
export function sanitizeShellContext(raw: unknown): ShellContext {
  const params = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  let recents: ShellRecent[] | null = null;
  if (Array.isArray(params.recents)) {
    recents = [];
    for (const item of params.recents.slice(0, MAX_RECENTS)) {
      const entry = item as Record<string, unknown> | null;
      if (!entry || typeof entry.id !== 'string' || !ID_PATTERN.test(entry.id)) continue;
      if (typeof entry.name !== 'string' || entry.name.trim() === '') continue;
      recents.push({ id: entry.id, name: entry.name.slice(0, MAX_NAME_LENGTH) });
    }
  }
  const pdfExport = typeof params.pdfExport === 'boolean' ? params.pdfExport : null;
  const toolbarLabels = typeof params.toolbarLabels === 'boolean' ? params.toolbarLabels : null;
  const copilotOpen = typeof params.copilotOpen === 'boolean' ? params.copilotOpen : null;
  const rawInset = params.copilotInsetRight;
  const copilotInsetRight =
    typeof rawInset === 'number' && Number.isFinite(rawInset) && rawInset >= 0 && rawInset <= MAX_COPILOT_INSET_RIGHT
      ? Math.round(rawInset)
      : null;
  const sharedActive = typeof params.sharedActive === 'boolean' ? params.sharedActive : null;
  const sharedCanUndo = typeof params.sharedCanUndo === 'boolean' ? params.sharedCanUndo : null;
  const sharedCanRedo = typeof params.sharedCanRedo === 'boolean' ? params.sharedCanRedo : null;
  const rawDisplay = typeof params.displayFileName === 'string' ? params.displayFileName.trim() : '';
  const displayFileName = rawDisplay && !/[\\/\u0000-\u001f\u007f-\u009f]/.test(rawDisplay)
    ? rawDisplay.slice(0, MAX_NAME_LENGTH)
    : null;
  let openWindows: ShellOpenWindow[] | null = null;
  if (Array.isArray(params.openWindows)) {
    openWindows = [];
    for (const item of params.openWindows.slice(0, MAX_OPEN_WINDOWS)) {
      const entry = item as Record<string, unknown> | null;
      if (!entry || typeof entry.id !== 'string' || !ID_PATTERN.test(entry.id)) continue;
      const rawTitle = typeof entry.title === 'string' ? entry.title.trim() : '';
      if (!rawTitle || /[\u0000-\u001f\u007f-\u009f]/.test(rawTitle)) continue;
      openWindows.push({
        id: entry.id,
        title: rawTitle.slice(0, MAX_NAME_LENGTH),
        active: entry.active === true,
      });
    }
  }
  return {
    theme: isShellTheme(params.theme) ? params.theme : null,
    recents,
    pdfExport,
    toolbarLabels,
    copilotOpen,
    copilotInsetRight,
    sharedActive,
    sharedCanUndo,
    sharedCanRedo,
    displayFileName,
    openWindows,
  };
}

export type ShellCommandSink = (payload: ShellCommandPayload) => void;

/** Holds the embed port's event listeners and delivers menu commands to them. */
export function createShellCommandRelay() {
  const sinks = new Set<ShellCommandSink>();
  return {
    add(sink: ShellCommandSink): () => void {
      sinks.add(sink);
      return () => {
        sinks.delete(sink);
      };
    },
    hasListener: () => sinks.size > 0,
    forward(payload: ShellCommandPayload): void {
      for (const sink of sinks) sink(payload);
    },
  };
}

/** The command a menu item stands for, or null when it names none of the whitelisted commands. */
export function payloadForItem(item: { dataset: DOMStringMap; getBoundingClientRect?: () => DOMRect }): ShellCommandPayload | null {
  const command = item.dataset.shellCmd;
  if (!command || !SHELL_COMMAND_SET.has(command)) return null;
  const payload: ShellCommandPayload = {
    schemaVersion: 1,
    reason: SHELL_COMMAND_REASON,
    command: command as ShellCommand,
  };
  if (command === 'recent' || command === 'focus-window') {
    const id = item.dataset.shellId ?? '';
    if (!ID_PATTERN.test(id)) return null;
    payload.id = id;
  }
  if (command === 'save-as') {
    const format = item.dataset.shellFormat ?? 'hwp';
    if (!SHELL_SAVE_FORMAT_SET.has(format)) return null;
    payload.format = format as (typeof SHELL_SAVE_FORMATS)[number];
  }
  if (command === 'switch-windows' && typeof item.getBoundingClientRect === 'function') {
    const rect = item.getBoundingClientRect();
    if (Number.isFinite(rect.left) && Number.isFinite(rect.bottom)) {
      payload.anchorX = Math.max(0, Math.min(8192, Math.round(rect.left)));
      payload.anchorY = Math.max(0, Math.min(8192, Math.round(rect.bottom)));
    }
  }
  return payload;
}

/** Fills the recent-documents submenu with the shell's list (text only, never markup). */
export function renderShellRecents(panel: HTMLElement, recents: readonly ShellRecent[]): void {
  panel.replaceChildren();
  const make = (label: string, disabled: boolean): HTMLElement => {
    const item = document.createElement('div');
    item.className = disabled ? 'md-item disabled' : 'md-item';
    const icon = document.createElement('span');
    icon.className = 'md-icon';
    const text = document.createElement('span');
    text.className = 'md-label';
    text.textContent = label;
    item.append(icon, text);
    return item;
  };
  if (recents.length === 0) {
    panel.append(make('최근 작업 문서가 없습니다', true));
  } else {
    for (const entry of recents) {
      const item = make(entry.name, false);
      item.dataset.shellCmd = 'recent';
      item.dataset.shellId = entry.id;
      item.title = entry.name;
      panel.append(item);
    }
  }
  const sep = document.createElement('div');
  sep.className = 'md-sep';
  sep.setAttribute?.('role', 'separator');
  const more = document.createElement('button');
  more.type = 'button';
  more.className = 'md-item';
  more.dataset.shellCmd = 'recent-dialog';
  more.setAttribute?.('role', 'menuitem');
  const moreIcon = document.createElement('span');
  moreIcon.className = 'md-icon';
  const moreLabel = document.createElement('span');
  moreLabel.className = 'md-label';
  moreLabel.textContent = '최근 문서 목록…';
  const moreShortcut = document.createElement('span');
  moreShortcut.className = 'md-shortcut';
  moreShortcut.textContent = 'Ctrl+Alt+O';
  more.append(moreIcon, moreLabel, moreShortcut);
  panel.append(sep, more);
}

/** Renders up to 9 numbered open document windows at the bottom of the 보기 dropdown (PD-1138). */
export function renderShellOpenWindows(
  panel: HTMLElement,
  sep: HTMLElement | null,
  windows: readonly ShellOpenWindow[],
): void {
  panel.replaceChildren();
  const entries = windows.slice(0, MAX_OPEN_WINDOWS);
  if (entries.length === 0) {
    panel.hidden = true;
    if (sep) sep.hidden = true;
    return;
  }
  panel.hidden = false;
  if (sep) sep.hidden = false;
  entries.forEach((entry, index) => {
    const item = document.createElement('div');
    item.className = entry.active ? 'md-item active' : 'md-item';
    item.setAttribute('role', 'menuitemradio');
    item.setAttribute('aria-checked', entry.active ? 'true' : 'false');
    item.dataset.shellCmd = 'focus-window';
    item.dataset.shellId = entry.id;
    item.title = entry.title;
    const icon = document.createElement('span');
    icon.className = 'md-icon';
    const label = document.createElement('span');
    label.className = 'md-label';
    label.textContent = `${index + 1} ${entry.title}`;
    item.append(icon, label);
    panel.append(item);
  });
}

/** Wires the 파일/보기 menu items (`data-shell-cmd`) to the relay and closes the menu after a click. */
export function installShellMenu(
  menuBar: HTMLElement,
  relay: ReturnType<typeof createShellCommandRelay>,
  onCopilotToggle?: () => void,
): void {
  menuBar.addEventListener('click', (event) => {
    const target = event.target as HTMLElement | null;
    if (onCopilotToggle && target?.closest('#shell-copilot-toggle')) {
      onCopilotToggle();
      document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      return;
    }
    if (target?.closest('.menu-item[data-menu="view"] > .menu-title')) {
      if (relay.hasListener()) {
        relay.forward({
          schemaVersion: 1,
          reason: SHELL_COMMAND_REASON,
          command: 'refresh-open-windows',
        });
      }
      return;
    }
    const item = target?.closest<HTMLElement>('[data-shell-cmd]');
    if (!item || item.classList.contains('disabled')) return;
    const payload = payloadForItem(item);
    if (payload && relay.hasListener()) relay.forward(payload);
    // The editor's menu bar closes on a mousedown outside itself.
    document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  });
}

/** Observes header and status-bar heights so the outer shell docks the Copilot panel strictly over `#editor-area`. */
export function observeChromeInsets(
  sink: (payload: { schemaVersion: 1; reason: typeof SHELL_CHROME_INSETS_REASON; top: number; bottom: number }) => void,
): () => void {
  const header = document.getElementById('studio-header');
  const footer = document.getElementById('status-bar');
  let lastTop = -1;
  let lastBottom = -1;
  const emit = (): void => {
    const top = Math.max(0, Math.round(header?.getBoundingClientRect().height ?? 0));
    const bottom = Math.max(0, Math.round(footer?.getBoundingClientRect().height ?? 0));
    if (top === lastTop && bottom === lastBottom) return;
    lastTop = top;
    lastBottom = bottom;
    sink({ schemaVersion: 1, reason: SHELL_CHROME_INSETS_REASON, top, bottom });
  };
  emit();
  if (typeof ResizeObserver !== 'function') return () => {};
  const observer = new ResizeObserver(emit);
  if (header) observer.observe(header);
  if (footer) observer.observe(footer);
  return () => observer.disconnect();
}

/** Applies the Copilot button state and docked right inset inside the HWP frame. */
export function applyCopilotChromeContext(context: Pick<ShellContext, 'copilotOpen' | 'copilotInsetRight'>): void {
  if (context.copilotOpen !== null) {
    const btn = document.getElementById('shell-copilot-toggle');
    if (btn) btn.setAttribute('aria-pressed', context.copilotOpen ? 'true' : 'false');
  }
  if (context.copilotInsetRight !== null) {
    document.documentElement.style.setProperty('--eo-copilot-inset-right', `${context.copilotInsetRight}px`);
  }
}
