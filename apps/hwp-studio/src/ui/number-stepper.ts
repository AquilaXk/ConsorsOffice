// ConsorsOffice: PD-992 unified unit/stepper and width-token enhancement for HWP CharShapeDialog (.cs-dialog).
// Wraps `.cs-dialog input[type="number"]` (+ adjacent `.dialog-unit`) into the shared `.hwp-unit-field` /
// `.hwp-stepper` form (PD-946/PD-952/PD-960) and tags short/full combo wrappers (`언어(L)` / `위치(L)` -> sm,
// `글꼴(T)` -> full) so upstream CharShapeDialog aligns with the shared token contract without modifying upstream sources.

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

function stepField(input: HTMLInputElement, direction: 1 | -1): boolean {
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
    if (prev.classList.contains('dialog-label')) {
      return (prev.textContent || '').replace(/\s+/g, ' ').trim();
    }
    prev = prev.previousElementSibling;
  }
  return '';
}

function wrapNumberInput(input: HTMLInputElement): void {
  if (ENHANCED_INPUTS.has(input) || input.closest('.hwp-unit-field, .eo-stepper')) return;
  const parent = input.parentNode;
  if (!parent) return;
  ENHANCED_INPUTS.add(input);

  const label = (input.getAttribute('aria-label') || labelBefore(input) || input.title || '').replace(/:$/, '').trim();
  const next = input.nextElementSibling;
  const unit = next && next.classList.contains('dialog-unit') ? next : null;

  const frame = document.createElement('div');
  frame.className = 'hwp-unit-field';
  const box = document.createElement('span');
  box.className = 'hwp-unit-box';
  parent.insertBefore(frame, input);
  box.appendChild(input);
  if (unit) box.appendChild(unit);
  frame.appendChild(box);

  const stepper = document.createElement('span');
  stepper.className = 'hwp-stepper';
  const buttons: HTMLButtonElement[] = [];
  for (const { direction, cls, verb } of STEP_BUTTONS) {
    const btn = document.createElement('button');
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
  new MutationObserver(syncDisabled).observe(input, { attributes: true, attributeFilter: ['disabled'] });
  syncDisabled();
}

function classifyCharShapeCombos(dialog: Element): void {
  // Tag short-choice combos (언어(L), 위치(L)) onto --control-width-sm and font name combo (글꼴(T)) onto --control-width-full.
  const targets = dialog.querySelectorAll<HTMLElement>('.custom-select.dialog-select, select.dialog-select');
  for (const el of targets) {
    const wrapper = el.classList.contains('custom-select') ? el : el.closest<HTMLElement>('.custom-select');
    if (!wrapper) continue;
    const prev = wrapper.previousElementSibling;
    const labelText = prev?.classList.contains('dialog-label') ? (prev.textContent || '').trim() : '';
    if (/^언어\(|^위치\(/.test(labelText)) {
      wrapper.dataset.csWidth = 'sm';
    } else if (/^글꼴\(/.test(labelText)) {
      wrapper.dataset.csWidth = 'full';
    }
  }
}

export function enhanceCharShapeDialog(dialog: Element): void {
  dialog.querySelectorAll<HTMLInputElement>('input[type="number"]').forEach(wrapNumberInput);
  classifyCharShapeCombos(dialog);
  if (ENHANCED_DIALOGS.has(dialog)) return;
  ENHANCED_DIALOGS.add(dialog);
  // Custom-select MutationObserver may wrap selects right after the dialog mounts; re-classify once children settle.
  const obs = new MutationObserver(() => classifyCharShapeCombos(dialog));
  obs.observe(dialog, { childList: true, subtree: true });
}

export function enhanceCharShapeDialogs(root: ParentNode = document): void {
  root.querySelectorAll('.cs-dialog').forEach(enhanceCharShapeDialog);
  const doc = root instanceof Document ? root : root.ownerDocument;
  const body = doc?.body;
  if (!body || OBSERVED_BODIES.has(body) || typeof MutationObserver !== 'function') return;
  OBSERVED_BODIES.add(body);
  const bodyObserver = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (!(node instanceof Element || node instanceof DocumentFragment)) continue;
        if (node instanceof Element && node.classList.contains('cs-dialog')) {
          enhanceCharShapeDialog(node);
        } else {
          node.querySelectorAll('.cs-dialog').forEach(enhanceCharShapeDialog);
        }
      }
    }
  });
  bodyObserver.observe(body, { childList: true, subtree: true });
}
