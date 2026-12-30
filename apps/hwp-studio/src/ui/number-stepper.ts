// ConsorsOffice: PD-992/PD-1162 unified unit/stepper and width-token enhancement for HWP dialogs.
// Wraps `.cs-dialog` / `.ps-dialog` `input[type="number"]` (+ adjacent `.dialog-unit`) into the shared
// `.hwp-unit-field` / `.hwp-stepper` form (PD-946/PD-952/PD-1093). Char-shape combos additionally get
// short/full width tags (`langSelect` / `ulPosSelect` -> sm, `fontSelect` -> full) via locale-independent DOM/option structure.

const ENHANCED_INPUTS = new WeakSet<HTMLInputElement>();
const ENHANCED_DIALOGS = new WeakSet<Element>();
const OBSERVED_BODIES = new WeakSet<Node>();

const STEP_BUTTONS = [
  { direction: 1, cls: 'hwp-step hwp-step-up', verb: '크게' },
  { direction: -1, cls: 'hwp-step hwp-step-down', verb: '작게' },
] as const;

function readNumericAttr(input: HTMLInputElement, attr: string, fallback: number): number {
  const raw = input.getAttribute(attr);
  if (raw === null || raw === '') return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function decimalPlaces(raw: string): number {
  const dot = raw.indexOf('.');
  return dot < 0 ? 0 : raw.length - dot - 1;
}

export function stepField(input: HTMLInputElement, direction: 1 | -1): boolean {
  if (input.disabled || input.readOnly) return false;
  const rawStep = readNumericAttr(input, 'step', 1);
  const step = rawStep > 0 ? rawStep : 1;
  const min = readNumericAttr(input, 'min', Number.NEGATIVE_INFINITY);
  const max = readNumericAttr(input, 'max', Number.POSITIVE_INFINITY);
  const current = input.value === '' ? Number.NaN : Number(input.value);
  const origin = Number.isFinite(current)
    ? current
    : (Number.isFinite(min) ? min - direction * step : -direction * step);
  const precision = Math.min(20, Math.max(decimalPlaces(input.getAttribute('step') || '1'), decimalPlaces(input.value)));
  const clamped = Math.min(max, Math.max(min, origin + direction * step));
  const next = Number(clamped.toFixed(precision));
  if (!Number.isFinite(next) || (Number.isFinite(current) && next === current)) return false;
  input.value = String(next);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
}

function labelBefore(node: Element): string {
  let prev = node.previousElementSibling;
  while (prev) {
    if (prev.classList.contains('dialog-label') || prev.classList.contains('ps-inline-label')) {
      return (prev.textContent || '').replace(/\s+/g, ' ').trim();
    }
    prev = prev.previousElementSibling;
  }
  return '';
}

function bindDisabledMirror(input: HTMLInputElement, sync: () => void): void {
  const protoDesc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'disabled');
  if (protoDesc?.get && protoDesc?.set) {
    try {
      Object.defineProperty(input, 'disabled', {
        configurable: true,
        get() {
          return protoDesc.get!.call(input);
        },
        set(value: boolean) {
          protoDesc.set!.call(input, value);
          sync();
        },
      });
    } catch {
      /* MutationObserver below still tracks disabled attribute updates. */
    }
  }
  if (typeof MutationObserver === 'function') {
    new MutationObserver(sync).observe(input, { attributes: true, attributeFilter: ['disabled'] });
  }
}

function makeWidthSync(doc: Document): ((input: HTMLInputElement) => void) | null {
  const view = doc.defaultView;
  if (view?.CSS?.supports?.('field-sizing', 'content')) return null;
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = doc.createElement('canvas').getContext?.('2d') ?? null;
  } catch {
    ctx = null;
  }
  if (!ctx) return null;
  return (input: HTMLInputElement) => {
    const style = view?.getComputedStyle?.(input);
    if (!style) return;
    ctx!.font = style.font || `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const measured = ctx!.measureText(input.value || input.placeholder || '0').width;
    if (!Number.isFinite(measured)) return;
    input.style.width = `${Math.ceil(measured * 2) / 2 + 1}px`;
  };
}

function bindValueSync(input: HTMLInputElement, sync: () => void): void {
  let proto: object | null = Object.getPrototypeOf(input);
  let desc: PropertyDescriptor | undefined;
  while (proto && !desc) {
    desc = Object.getOwnPropertyDescriptor(proto, 'value');
    proto = Object.getPrototypeOf(proto);
  }
  if (!desc?.get || !desc?.set) return;
  try {
    Object.defineProperty(input, 'value', {
      configurable: true,
      get() {
        return desc!.get!.call(this);
      },
      set(next: string) {
        desc!.set!.call(this, next);
        sync();
      },
    });
  } catch {
    /* input/change listeners below still update width. */
  }
}

function wrapNumberInput(input: HTMLInputElement): void {
  if (ENHANCED_INPUTS.has(input) || input.closest('.hwp-unit-field, .eo-stepper')) return;
  const parent = input.parentNode;
  if (!parent) return;
  ENHANCED_INPUTS.add(input);

  const doc = input.ownerDocument || document;
  const label = (input.getAttribute('aria-label') || labelBefore(input) || input.title || '').replace(/:$/, '').trim();
  const next = input.nextElementSibling;
  const unit = next && next.classList.contains('dialog-unit') ? next : null;

  const frame = doc.createElement('div');
  frame.className = 'hwp-unit-field';
  const box = doc.createElement('span');
  box.className = 'hwp-unit-box';
  parent.insertBefore(frame, input);
  box.appendChild(input);
  if (unit) box.appendChild(unit);
  frame.appendChild(box);

  const stepper = doc.createElement('span');
  stepper.className = 'hwp-stepper';
  const buttons: HTMLButtonElement[] = [];
  for (const { direction, cls, verb } of STEP_BUTTONS) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = cls;
    btn.tabIndex = -1;
    btn.setAttribute('aria-label', `${label} ${verb}`.trim());
    btn.addEventListener('mousedown', (ev) => {
      ev.preventDefault();
      input.focus();
    });
    btn.addEventListener('click', () => stepField(input, direction));
    stepper.appendChild(btn);
    buttons.push(btn);
  }
  frame.appendChild(stepper);

  const syncWidth = makeWidthSync(doc);
  if (syncWidth) {
    bindValueSync(input, () => syncWidth(input));
    input.addEventListener('input', () => syncWidth(input));
    input.addEventListener('change', () => syncWidth(input));
    syncWidth(input);
    doc.fonts?.ready?.then?.(() => syncWidth(input)).catch?.(() => {});
  }

  frame.addEventListener('mousedown', (ev) => {
    const target = ev.target as Element | null;
    if (target === frame || target === box || target?.classList?.contains('dialog-unit')) {
      ev.preventDefault();
      input.focus();
    }
  });

  const syncDisabled = () => {
    const off = Boolean(input.disabled);
    frame.classList.toggle('disabled', off);
    for (const btn of buttons) btn.disabled = off;
  };
  bindDisabledMirror(input, syncDisabled);
  syncDisabled();
}

function classifySelectWidth(select: HTMLSelectElement): 'sm' | 'full' | null {
  const panel = select.closest<HTMLElement>('.dialog-tab-panel');
  const panelTab = panel?.dataset?.tab;
  if (panelTab === 'basic') {
    if (select.querySelector('optgroup')) return 'full';
    const opts = Array.from(select.options || [], (o) => o.value);
    if (opts.length === 8 && opts[0] === '0' && opts[7] === '7') return 'sm';
    const selects = panel?.querySelectorAll('select.dialog-select');
    if (selects && selects[0] === select) return 'sm';
    if (selects && selects[1] === select) return 'full';
    return null;
  }
  if (panelTab === 'extended') {
    if (select.querySelector('option[value="Bottom"]') && select.querySelector('option[value="Top"]')) {
      return 'sm';
    }
  }
  return null;
}

export function classifyCharShapeCombos(dialog: Element): void {
  // Tag short-choice combos (langSelect, ulPosSelect) onto --control-width-sm and fontSelect onto
  // --control-width-full using tab/option structure so non-Korean locales behave identically.
  const selects = dialog.querySelectorAll<HTMLSelectElement>('select.dialog-select');
  for (const select of selects) {
    const wrapper = select.closest<HTMLElement>('.custom-select');
    if (!wrapper) continue;
    const widthKind = classifySelectWidth(select);
    if (widthKind && wrapper.dataset.csWidth !== widthKind) {
      wrapper.dataset.csWidth = widthKind;
    }
  }
}

function enhanceUnitDialog(dialog: Element, classifyCombos: boolean): void {
  dialog.querySelectorAll<HTMLInputElement>('input[type="number"]').forEach(wrapNumberInput);
  if (classifyCombos) classifyCharShapeCombos(dialog);
  if (ENHANCED_DIALOGS.has(dialog)) return;
  ENHANCED_DIALOGS.add(dialog);
  // Custom-select MutationObserver may wrap selects right after the dialog mounts; re-run once children settle.
  const obs = new MutationObserver(() => {
    dialog.querySelectorAll<HTMLInputElement>('input[type="number"]').forEach(wrapNumberInput);
    if (classifyCombos) classifyCharShapeCombos(dialog);
  });
  obs.observe(dialog, { childList: true, subtree: true });
}

export function enhanceCharShapeDialog(dialog: Element): void {
  enhanceUnitDialog(dialog, true);
}

export function enhanceParaShapeDialog(dialog: Element): void {
  enhanceUnitDialog(dialog, false);
}

export function enhanceCharShapeDialogs(root: ParentNode = document): void {
  root.querySelectorAll('.cs-dialog').forEach(enhanceCharShapeDialog);
  root.querySelectorAll('.ps-dialog').forEach(enhanceParaShapeDialog);
  const doc = root instanceof Document ? root : root.ownerDocument;
  const body = doc?.body;
  if (!body || OBSERVED_BODIES.has(body) || typeof MutationObserver !== 'function') return;
  OBSERVED_BODIES.add(body);
  const bodyObserver = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (!(node instanceof Element || node instanceof DocumentFragment)) continue;
        if (node instanceof Element) {
          if (node.classList.contains('cs-dialog')) enhanceCharShapeDialog(node);
          if (node.classList.contains('ps-dialog')) enhanceParaShapeDialog(node);
        }
        node.querySelectorAll('.cs-dialog').forEach(enhanceCharShapeDialog);
        node.querySelectorAll('.ps-dialog').forEach(enhanceParaShapeDialog);
      }
    }
  });
  bodyObserver.observe(body, { childList: true, subtree: true });
}
