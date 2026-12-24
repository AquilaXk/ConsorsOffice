// Adapted from the reference app (rhwp-studio) `src/ui/custom-select.ts` (MIT; see THIRD_PARTY_NOTICES.md).

import { createToolbarPopup } from './toolbar-popup';

const ENHANCED = Symbol('rhwp-custom-select');

type EnhancedSelect = HTMLSelectElement & {
  [ENHANCED]?: {
    root: HTMLElement;
    sync: () => void;
  };
};

const SELECT_SELECTOR = [
  'select.sb-combo',
  'select.sb-ls-select',
  'select.dialog-select',
  'select.formula-select',
  'select.fse-select',
].join(',');

const OBSERVED_BODIES = new WeakSet<Node>();

const preventDefault = (event: Event): void => {
  event.preventDefault();
};

function notifyChange(select: HTMLSelectElement, sync: () => void): void {
  select.dispatchEvent(new Event('change', { bubbles: true }));
  sync();
}

function setRowSelected(row: HTMLElement, selected: boolean): void {
  row.classList.toggle('selected', selected);
  row.setAttribute('aria-selected', String(selected));
}

function observeDynamicSelects(doc: Document): void {
  const body = doc.body;
  if (!body || OBSERVED_BODIES.has(body) || typeof MutationObserver !== 'function') return;
  OBSERVED_BODIES.add(body);
  const bodyObserver = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node instanceof HTMLSelectElement && node.matches(SELECT_SELECTOR)) {
          enhanceCustomSelect(node);
        } else if (node instanceof Element || node instanceof DocumentFragment) {
          node.querySelectorAll<HTMLSelectElement>(SELECT_SELECTOR).forEach(enhanceCustomSelect);
        }
      }
    }
  });
  bodyObserver.observe(body, { childList: true });
}

export function enhanceCustomSelects(root: ParentNode = document): void {
  root.querySelectorAll<HTMLSelectElement>(SELECT_SELECTOR).forEach(enhanceCustomSelect);
  const doc = root instanceof Document ? root : root.ownerDocument;
  if (doc) observeDynamicSelects(doc);
}

export function syncCustomSelect(select: HTMLSelectElement): void {
  (select as EnhancedSelect)[ENHANCED]?.sync();
}

export function getCustomSelectRoot(select: HTMLSelectElement): HTMLElement | null {
  return (select as EnhancedSelect)[ENHANCED]?.root ?? null;
}

function enhanceCustomSelect(select: HTMLSelectElement): void {
  const enhanced = select as EnhancedSelect;
  if (enhanced[ENHANCED] || select.multiple || select.size > 1 || select.dataset.nativeSelect === 'true') {
    return;
  }

  const root = document.createElement('div');
  root.className = `custom-select ${select.className}`.trim();
  root.dataset.selectId = select.id || '';
  root.tabIndex = -1;

  const cleanLabel = (raw: string | null | undefined): string => String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const resolveLabel = (): string => cleanLabel(select.getAttribute('aria-label'))
    || cleanLabel(select.labels?.[0]?.textContent)
    || cleanLabel(select.title);
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'custom-select-trigger';
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');
  const label = resolveLabel();
  if (label) trigger.setAttribute('aria-label', label);
  else trigger.removeAttribute('aria-label');

  const value = document.createElement('span');
  value.className = 'custom-select-value';

  const sizer = document.createElement('span');
  sizer.className = 'custom-select-sizer';
  sizer.setAttribute('aria-hidden', 'true');

  const arrow = document.createElement('span');
  arrow.className = 'custom-select-arrow';
  arrow.setAttribute('aria-hidden', 'true');

  const menu = document.createElement('div');
  menu.className = 'custom-select-menu';
  menu.setAttribute('role', 'listbox');
  if (label) menu.setAttribute('aria-label', label);
  else menu.removeAttribute('aria-label');

  trigger.append(value, sizer, arrow);
  select.before(root);
  root.append(trigger, menu, select);
  select.classList.add('native-select-hidden');
  select.tabIndex = -1;
  select.setAttribute('aria-hidden', 'true');

  const popup = createToolbarPopup(root, trigger, menu);

  const commit = (option: HTMLOptionElement) => {
    if (option.disabled) return;
    select.value = option.value;
    popup.close();
    trigger.focus();
    notifyChange(select, sync);
  };

  const optionRows = new Map<string, HTMLElement>();
  let selectedRow: HTMLElement | null = null;

  const appendRow = (option: HTMLOptionElement) => {
    const row = createOptionRow(option, commit);
    if (!optionRows.has(option.value)) {
      optionRows.set(option.value, row);
    }
    menu.appendChild(row);
  };

  const rebuildMenu = () => {
    menu.innerHTML = '';
    sizer.replaceChildren();
    optionRows.clear();
    selectedRow = null;
    for (const child of select.children) {
      if (child instanceof HTMLOptGroupElement) {
        const groupLabel = document.createElement('div');
        groupLabel.className = 'custom-select-group';
        groupLabel.textContent = child.label;
        menu.appendChild(groupLabel);
        for (const item of child.children) {
          if (item instanceof HTMLOptionElement) appendRow(item);
        }
      } else if (child instanceof HTMLOptionElement) {
        appendRow(child);
      }
    }
    for (const option of select.options) {
      const span = document.createElement('span');
      span.textContent = option.textContent?.trim() ?? '';
      sizer.appendChild(span);
    }
  };

  const sync = () => {
    root.classList.toggle('disabled', select.disabled);
    trigger.disabled = select.disabled;
    if (select.disabled) popup.close();

    const selected = select.selectedOptions[0] ?? select.options[select.selectedIndex];
    value.textContent = selected?.textContent?.trim() || '';
    value.title = value.textContent;
    const currentLabel = resolveLabel();
    const nextLabel = currentLabel ? `${currentLabel}: ${value.textContent}` : '';
    if (nextLabel) trigger.setAttribute('aria-label', nextLabel);
    else trigger.removeAttribute('aria-label');
    if (currentLabel) menu.setAttribute('aria-label', currentLabel);
    else menu.removeAttribute('aria-label');

    const nextRow = optionRows.get(select.value) ?? null;
    if (selectedRow && selectedRow !== nextRow) setRowSelected(selectedRow, false);
    if (nextRow) setRowSelected(nextRow, true);
    selectedRow = nextRow;
  };

  trigger.addEventListener('mousedown', preventDefault);
  trigger.addEventListener('click', () => {
    sync();
    popup.toggle();
  });

  trigger.addEventListener('dblclick', (event) => {
    select.dispatchEvent(new MouseEvent('dblclick', {
      bubbles: true,
      cancelable: true,
      view: window,
    }));
    event.preventDefault();
    event.stopPropagation();
  });

  root.addEventListener('keydown', (event) => {
    if (select.disabled) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      if (menu.contains(event.target as Node)) {
        const rows: HTMLButtonElement[] = [];
        for (const row of menu.querySelectorAll<HTMLButtonElement>('button')) {
          if (!row.disabled) rows.push(row);
        }
        const index = rows.indexOf(event.target as HTMLButtonElement);
        rows[(index + delta + rows.length) % rows.length]?.focus();
      } else {
        stepSelection(select, delta);
        notifyChange(select, sync);
      }
      event.preventDefault();
    }
  });

  const observer = new MutationObserver(() => {
    rebuildMenu();
    sync();
  });
  observer.observe(select, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'label', 'aria-label', 'title'] });

  select.addEventListener('change', sync);
  rebuildMenu();
  sync();
  enhanced[ENHANCED] = { root, sync };
}

function createOptionRow(option: HTMLOptionElement, commit: (option: HTMLOptionElement) => void): HTMLElement {
  const row = document.createElement('button');
  row.type = 'button';
  row.className = 'custom-select-option';
  row.dataset.value = option.value;
  row.textContent = option.textContent ?? '';
  row.disabled = option.disabled;
  row.setAttribute('role', 'option');
  row.addEventListener('mousedown', preventDefault);
  row.addEventListener('click', () => commit(option));
  return row;
}

function stepSelection(select: HTMLSelectElement, delta: number): void {
  const count = select.options.length;
  if (count === 0) return;

  let index = select.selectedIndex;
  for (let i = 0; i < count; i++) {
    index = (index + delta + count) % count;
    if (!select.options[index].disabled) {
      select.selectedIndex = index;
      return;
    }
  }
}
