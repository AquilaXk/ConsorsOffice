/**
 * HWP 대화상자 아이콘 SVG 모음 (PD-1211).
 *
 * 글자 모양·개체 속성·셀 테두리/배경 대화상자의 글리프 문자 아이콘을 같은 크기의 SVG로
 * 바꾼다. 모든 아이콘은 24×24 viewBox 하나를 쓰고, 표시 크기는 대화상자 CSS가 정한다.
 * 선은 currentColor(테마 토큰 상속)로 그리고 강조 부분만 --color-primary를 쓴다.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

type Attrs = Record<string, string | number>;

const ICON_BOX = 24;
const WRAP_LINE_X1 = 4;
const WRAP_LINE_X2 = 20;

const BUTTERFLY_UPPER =
  'M12 10.2 C10.6 6.6 5.4 6 5.2 9.4 C5.1 11.2 7.5 12.1 10.3 11.7 L12 11.9 L13.7 11.7 C16.5 12.1 18.9 11.2 18.8 9.4 C18.6 6 13.4 6.6 12 10.2 Z';
const BUTTERFLY_LOWER =
  'M12 11.9 C10.4 11.9 8.2 12.7 8.4 14.4 C8.6 15.8 10.6 15.6 11.5 14.4 L12 13.5 L12.5 14.4 C13.4 15.6 15.4 15.8 15.6 14.4 C15.8 12.7 13.6 11.9 12 11.9 Z';

function node(tag: string, attrs: Attrs): SVGElement {
  const element = document.createElementNS(SVG_NS, tag) as SVGElement;
  for (const [name, value] of Object.entries(attrs)) element.setAttribute(name, String(value));
  return element;
}

function iconRoot(): SVGSVGElement {
  const root = node('svg', {
    viewBox: `0 0 ${ICON_BOX} ${ICON_BOX}`,
    'aria-hidden': 'true',
    focusable: 'false',
  });
  return root as SVGSVGElement;
}

function strokePath(d: string, attrs: Attrs = {}): SVGElement {
  return node('path', {
    d,
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': 1.5,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    ...attrs,
  });
}

function line(x1: number, y1: number, x2: number, y2: number, attrs: Attrs = {}): SVGElement {
  return node('line', {
    x1,
    y1,
    x2,
    y2,
    stroke: 'currentColor',
    'stroke-width': 1.5,
    'stroke-linecap': 'round',
    ...attrs,
  });
}

function rect(x: number, y: number, width: number, height: number, attrs: Attrs = {}): SVGElement {
  return node('rect', { x, y, width, height, ...attrs });
}

function butterfly(attrs: Attrs = {}): SVGElement[] {
  return [
    node('path', {
      d: BUTTERFLY_UPPER,
      fill: 'var(--color-primary)',
      stroke: 'none',
      'data-accent': 'true',
      ...attrs,
    }),
    node('path', {
      d: BUTTERFLY_LOWER,
      fill: 'var(--color-primary)',
      stroke: 'none',
      'data-accent': 'true',
      ...attrs,
    }),
  ];
}

function wrapLines(rows: number[], x1 = WRAP_LINE_X1, x2 = WRAP_LINE_X2): SVGElement[] {
  return rows.map((y) => line(x1, y, x2, y, { 'stroke-width': 1.4 }));
}

function wrapIcon(mode: 'topBottom' | 'square' | 'through' | 'behind' | 'front'): SVGSVGElement {
  const root = iconRoot();
  const rows = [6, 9, 12, 15, 18];
  if (mode === 'topBottom') {
    root.append(...wrapLines([6, 9, 15, 18]), ...butterfly());
    return root;
  }
  if (mode === 'square') {
    root.append(...wrapLines([6, 18]));
    for (const y of [9, 12, 15]) {
      root.append(
        line(WRAP_LINE_X1, y, 8, y, { 'stroke-width': 1.4 }),
        line(16, y, WRAP_LINE_X2, y, { 'stroke-width': 1.4 }),
      );
    }
    root.append(...butterfly());
    return root;
  }
  if (mode === 'through') {
    root.append(...wrapLines(rows));
    for (const path of butterfly({
      fill: 'none',
      stroke: 'var(--color-primary)',
      'stroke-width': 1.2,
      'stroke-linejoin': 'round',
    })) {
      root.append(path);
    }
    return root;
  }
  if (mode === 'behind') {
    root.append(...butterfly({ opacity: 0.42 }));
    root.append(...wrapLines(rows));
    return root;
  }
  root.append(...wrapLines(rows), ...butterfly());
  return root;
}

const CAPTION_POSITIONS: Record<string, [number, number]> = {
  tl: [2.4, 5.4],
  tc: [8.2, 4.6],
  tr: [15.6, 5.4],
  ml: [1.6, 13.2],
  mr: [15.8, 13.2],
  bl: [2.4, 20.7],
  bc: [8.2, 21.7],
  br: [15.6, 20.7],
};

function captionIcon(position: string): SVGSVGElement {
  const root = iconRoot();
  root.append(
    rect(6.2, 7.2, 11.6, 9.6, {
      rx: 1.2,
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': 1.25,
    }),
  );
  const point = CAPTION_POSITIONS[position];
  if (point) {
    const text = node('text', {
      x: point[0],
      y: point[1],
      fill: 'currentColor',
      'font-size': 6,
      'font-weight': 600,
      'font-family': 'inherit',
    });
    text.textContent = '가1';
    root.append(text);
  }
  return root;
}

function cornerIcon(kind: 'sharp' | 'round' | 'semicircle'): SVGSVGElement {
  const root = iconRoot();
  if (kind === 'sharp') {
    root.append(
      strokePath('M5 19 V5 H19', { stroke: 'currentColor', 'stroke-width': 1.6 }),
      strokePath('M5 10 V5 H10', {
        stroke: 'var(--color-primary)',
        'data-accent': 'true',
        'stroke-width': 1.8,
      }),
    );
  } else if (kind === 'round') {
    root.append(
      strokePath('M19 5 V19 H5 V11', { stroke: 'currentColor', 'stroke-width': 1.6 }),
      strokePath('M5 11 Q5 5 11 5', {
        stroke: 'var(--color-primary)',
        'data-accent': 'true',
        'stroke-width': 1.8,
      }),
    );
  } else {
    root.append(
      strokePath('M5 19 V12 H19 V19', { stroke: 'currentColor', 'stroke-width': 1.6 }),
      strokePath('M5 12 A7 7 0 0 1 19 12', {
        stroke: 'var(--color-primary)',
        'data-accent': 'true',
        'stroke-width': 1.8,
      }),
    );
  }
  return root;
}

function arcIcon(kind: 'curve' | 'sector' | 'bow'): SVGSVGElement {
  const root = iconRoot();
  if (kind === 'curve') {
    root.append(strokePath('M4 17 Q12 5 20 17', { 'stroke-width': 1.8 }));
  } else if (kind === 'sector') {
    root.append(
      node('path', {
        d: 'M12 19 L12 8 A9.5 9.5 0 0 1 19.5 16 Z',
        fill: 'var(--color-primary)',
        'fill-opacity': 0.25,
        stroke: 'currentColor',
        'stroke-width': 1.5,
        'stroke-linejoin': 'round',
      }),
    );
  } else {
    root.append(
      strokePath('M4 18 Q12 4 20 18', { 'stroke-width': 1.8 }),
      line(4, 18, 20, 18, { 'stroke-width': 1.2, stroke: 'var(--ui-border-strong)' }),
    );
  }
  return root;
}

const DIRECTION_PATHS: Record<string, string> = {
  n: 'M12 19 V5 M7 10 L12 5 L17 10',
  ne: 'M7 17 L17 7 M11 7 H17 V13',
  e: 'M5 12 H19 M14 7 L19 12 L14 17',
  se: 'M7 7 L17 17 M17 11 V17 H11',
  s: 'M12 5 V19 M7 14 L12 19 L17 14',
  sw: 'M17 7 L7 17 M7 11 V17 H13',
  w: 'M19 12 H5 M10 7 L5 12 L10 17',
  nw: 'M17 17 L7 7 M7 13 V7 H13',
};

function directionIcon(direction: string): SVGSVGElement {
  const root = iconRoot();
  if (direction === 'center-x') {
    root.append(
      strokePath('M8 8 L16 16 M16 8 L8 16', {
        stroke: 'currentColor',
        'stroke-width': 1.4,
        opacity: 0.55,
      }),
    );
    return root;
  }
  root.append(strokePath(DIRECTION_PATHS[direction] ?? DIRECTION_PATHS.e, { 'stroke-width': 1.7 }));
  return root;
}

function valignIcon(kind: 'top' | 'center' | 'bottom'): SVGSVGElement {
  const root = iconRoot();
  root.append(
    rect(4, 5, 16, 14, {
      rx: 1.5,
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': 1.2,
      opacity: 0.45,
    }),
  );
  const rows = kind === 'top' ? [8.2, 10.8, 13.4] : kind === 'center' ? [9.5, 12, 14.5] : [10.6, 13.2, 15.8];
  for (const y of rows) root.append(line(7, y, 17, y, { 'stroke-width': 1.4 }));
  const edgeY = kind === 'top' ? 5 : kind === 'center' ? 12 : 19;
  root.append(
    line(17.5, edgeY, 20, edgeY, {
      stroke: 'var(--color-primary)',
      'data-accent': 'true',
      'stroke-width': 1.6,
    }),
  );
  return root;
}

function shadowTypeIcon(kind: string): SVGSVGElement {
  const root = iconRoot();
  const offsets: Record<string, [number, number][]> = {
    none: [],
    tl: [[-3, -3]],
    t: [[0, -3]],
    tr: [[3, -3]],
    r: [[3, 0]],
    l: [[-3, 0]],
    bl: [[-3, 3]],
    b: [[0, 3]],
    br: [[3, 3]],
    both: [[-3, 0], [3, 0]],
  };
  const base = { x: 8, y: 7, w: 9, h: 9 };
  for (const [dx, dy] of offsets[kind] ?? []) {
    root.append(
      rect(base.x + dx, base.y + dy, base.w, base.h, {
        rx: 1,
        fill: 'currentColor',
        opacity: 0.38,
      }),
    );
  }
  root.append(
    rect(base.x, base.y, base.w, base.h, {
      rx: 1,
      fill: 'var(--color-surface)',
      stroke: 'currentColor',
      'stroke-width': 1.4,
    }),
  );
  return root;
}

function syncArrowIcon(direction: 'up' | 'down'): SVGSVGElement {
  const root = iconRoot();
  root.append(
    strokePath(direction === 'up' ? 'M6 15 L12 9 L18 15' : 'M6 9 L12 15 L18 9', {
      'stroke-width': 2,
    }),
  );
  return root;
}

function borderLineIcon(lineName: 'all' | 'top' | 'bottom' | 'left' | 'right'): SVGSVGElement {
  const root = iconRoot();
  const grid = { stroke: 'currentColor', 'stroke-width': 1.1, opacity: 0.4 };
  root.append(
    rect(4, 4, 16, 16, { fill: 'none', ...grid }),
    line(9.33, 4, 9.33, 20, grid),
    line(14.67, 4, 14.67, 20, grid),
    line(4, 9.33, 20, 9.33, grid),
    line(4, 14.67, 20, 14.67, grid),
  );
  const highlight = { stroke: 'var(--color-primary)', 'data-accent': 'true', 'stroke-width': 1.9 };
  if (lineName === 'all') {
    root.append(
      rect(4, 4, 16, 16, { fill: 'none', ...highlight }),
      line(9.33, 4, 9.33, 20, highlight),
      line(14.67, 4, 14.67, 20, highlight),
      line(4, 9.33, 20, 9.33, highlight),
      line(4, 14.67, 20, 14.67, highlight),
    );
  } else if (lineName === 'top') {
    root.append(line(4, 4, 20, 4, highlight));
  } else if (lineName === 'bottom') {
    root.append(line(4, 20, 20, 20, highlight));
  } else if (lineName === 'left') {
    root.append(line(4, 4, 4, 20, highlight));
  } else {
    root.append(line(20, 4, 20, 20, highlight));
  }
  return root;
}

function borderPresetIcon(kind: 'all' | 'outer' | 'inner'): SVGSVGElement {
  const root = iconRoot();
  const faint = { stroke: 'currentColor', 'stroke-width': 1.1, opacity: 0.35 };
  const strong = { stroke: 'currentColor', 'stroke-width': 1.7 };
  if (kind === 'outer') {
    root.append(
      line(12, 5, 12, 19, faint),
      line(5, 12, 19, 12, faint),
      rect(5, 5, 14, 14, { fill: 'none', ...strong }),
    );
  } else if (kind === 'inner') {
    root.append(
      rect(5, 5, 14, 14, { fill: 'none', ...faint }),
      line(12, 5, 12, 19, strong),
      line(5, 12, 19, 12, strong),
    );
  } else {
    root.append(
      rect(5, 5, 14, 14, { fill: 'none', ...strong }),
      line(12, 5, 12, 19, strong),
      line(5, 12, 19, 12, strong),
    );
  }
  return root;
}

function shapePickerIcon(kind: string): SVGSVGElement {
  const root = iconRoot();
  const base: Attrs = { stroke: 'currentColor', 'stroke-width': 1.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };
  switch (kind) {
    case 'line':
      root.append(strokePath('M5 19 L19 5', base));
      break;
    case 'rectangle':
      root.append(rect(4.5, 7, 15, 10, { fill: 'none', ...base }));
      break;
    case 'ellipse':
      root.append(node('ellipse', { cx: 12, cy: 12, rx: 8, ry: 6, fill: 'none', ...base }));
      break;
    case 'polygon':
      root.append(strokePath('M12 5 L19 19 H5 Z', base));
      break;
    case 'arc':
      root.append(strokePath('M4 17 Q12 5 20 17', base));
      break;
    case 'connector-straight':
      root.append(strokePath('M5 12 H19', base));
      break;
    case 'connector-straight-arrow':
      root.append(strokePath('M5 12 H19 M14 7 L19 12 L14 17', base));
      break;
    case 'connector-stroke':
      root.append(strokePath('M5 8 H12 V17 H19', base));
      break;
    case 'connector-stroke-arrow':
      root.append(strokePath('M5 8 H12 V17 H19 M14 12.5 L19 17 L14 21.5', base));
      break;
    case 'connector-arc':
      root.append(strokePath('M4 17 Q12 7 20 17', base));
      break;
    default:
      root.append(strokePath('M4 17 Q12 7 20 17 M15 13 L20 17 L14 19', base));
      break;
  }
  return root;
}

function presetEffectIcon(kind: 'reflection' | 'glow' | 'softedge'): SVGSVGElement {
  const root = iconRoot();
  const frame = { fill: 'var(--color-surface)', stroke: 'currentColor', 'stroke-width': 1.4 };
  if (kind === 'reflection') {
    root.append(
      rect(5, 3.5, 14, 8.5, { rx: 1, ...frame }),
      node('circle', { cx: 9.5, cy: 7.5, r: 1.4, fill: 'var(--color-primary)', 'data-accent': 'true' }),
      strokePath('M6.5 11 L9.5 8.5 L12.5 11', { 'stroke-width': 1.2 }),
      rect(5, 13.6, 14, 6.9, {
        rx: 1,
        fill: 'var(--color-primary)',
        'fill-opacity': 0.22,
        stroke: 'currentColor',
        'stroke-width': 1.1,
        opacity: 0.55,
      }),
    );
    return root;
  }
  if (kind === 'glow') {
    root.append(
      rect(3, 3, 18, 18, {
        rx: 4,
        fill: 'var(--color-primary)',
        'fill-opacity': 0.22,
        stroke: 'var(--color-primary)',
        'stroke-width': 1.6,
        opacity: 0.55,
        'data-accent': 'true',
      }),
      rect(6.5, 6.5, 11, 11, { rx: 1.2, ...frame }),
      node('circle', { cx: 10, cy: 10, r: 1.3, fill: 'var(--color-primary)', 'data-accent': 'true' }),
    );
    return root;
  }
  root.append(
    rect(4, 4, 16, 16, {
      rx: 3,
      fill: 'none',
      stroke: 'var(--color-primary)',
      'stroke-width': 2.6,
      opacity: 0.3,
      'data-accent': 'true',
    }),
    rect(6.5, 6.5, 11, 11, { rx: 1.5, ...frame }),
  );
  return root;
}

function caretDownIcon(): SVGSVGElement {
  const root = iconRoot();
  root.append(strokePath('M7 10 L12 15 L17 10', { 'stroke-width': 2 }));
  return root;
}

function actionIcon(kind: 'add' | 'edit' | 'delete' | 'delete-all' | 'close'): SVGSVGElement {
  const root = iconRoot();
  if (kind === 'add') root.append(strokePath('M12 5 V19 M5 12 H19', { 'stroke-width': 1.8 }));
  else if (kind === 'delete') root.append(strokePath('M5 12 H19', { 'stroke-width': 1.8 }));
  else if (kind === 'close') root.append(strokePath('M7 7 L17 17 M17 7 L7 17', { 'stroke-width': 1.7 }));
  else if (kind === 'delete-all') root.append(strokePath('M4 8 L10 16 M10 8 L4 16 M14 8 L20 16 M20 8 L14 16', { 'stroke-width': 1.5 }));
  else root.append(
    strokePath('M5 19 L6.2 14.8 L15.8 5.2 L18.8 8.2 L9.2 17.8 Z', { 'stroke-width': 1.4 }),
    strokePath('M13.8 7.2 L16.8 10.2', { 'stroke-width': 1.4 }),
  );
  return root;
}

export type DialogIconName =
  | 'wrap-top-bottom'
  | 'wrap-square'
  | 'wrap-through'
  | 'wrap-behind'
  | 'wrap-front'
  | 'caption-tl' | 'caption-tc' | 'caption-tr'
  | 'caption-ml' | 'caption-mc' | 'caption-mr'
  | 'caption-bl' | 'caption-bc' | 'caption-br'
  | 'corner-sharp' | 'corner-round' | 'corner-semicircle'
  | 'arc-curve' | 'arc-sector' | 'arc-bow'
  | 'grad-nw' | 'grad-n' | 'grad-ne' | 'grad-e' | 'grad-se' | 'grad-s' | 'grad-sw' | 'grad-w'
  | 'valign-top' | 'valign-center' | 'valign-bottom'
  | 'shadow-none' | 'shadow-tl' | 'shadow-t' | 'shadow-tr' | 'shadow-r'
  | 'shadow-l' | 'shadow-bl' | 'shadow-b' | 'shadow-br' | 'shadow-both'
  | 'dir-nw' | 'dir-n' | 'dir-ne' | 'dir-w' | 'dir-center' | 'dir-e' | 'dir-sw' | 'dir-s' | 'dir-se'
  | 'sync-up' | 'sync-down'
  | 'border-line-all' | 'border-line-top' | 'border-line-bottom' | 'border-line-left' | 'border-line-right'
  | 'border-preset-all' | 'border-preset-outer' | 'border-preset-inner'
  | 'border-preset-none' | 'border-preset-custom'
  | 'action-add' | 'action-edit' | 'action-delete' | 'action-delete-all' | 'action-close'
  | 'shape-line' | 'shape-rectangle' | 'shape-ellipse' | 'shape-polygon' | 'shape-arc'
  | 'connector-straight' | 'connector-straight-arrow' | 'connector-stroke'
  | 'connector-stroke-arrow' | 'connector-arc' | 'connector-arc-arrow'
  | 'preset-reflection' | 'preset-glow' | 'preset-softedge'
  | 'caret-down';

/** Builds one dialog icon SVG (24×24 viewBox, currentColor strokes, primary accent). */
export function createDialogIcon(name: DialogIconName): SVGSVGElement {
  switch (name) {
    case 'wrap-top-bottom': return wrapIcon('topBottom');
    case 'wrap-square': return wrapIcon('square');
    case 'wrap-through': return wrapIcon('through');
    case 'wrap-behind': return wrapIcon('behind');
    case 'wrap-front': return wrapIcon('front');
    case 'caption-tl':
    case 'caption-tc':
    case 'caption-tr':
    case 'caption-ml':
    case 'caption-mc':
    case 'caption-mr':
    case 'caption-bl':
    case 'caption-bc':
    case 'caption-br':
      return captionIcon(name.slice('caption-'.length));
    case 'corner-sharp': return cornerIcon('sharp');
    case 'corner-round': return cornerIcon('round');
    case 'corner-semicircle': return cornerIcon('semicircle');
    case 'arc-curve': return arcIcon('curve');
    case 'arc-sector': return arcIcon('sector');
    case 'arc-bow': return arcIcon('bow');
    case 'grad-nw': return directionIcon('nw');
    case 'grad-n': return directionIcon('n');
    case 'grad-ne': return directionIcon('ne');
    case 'grad-e': return directionIcon('e');
    case 'grad-se': return directionIcon('se');
    case 'grad-s': return directionIcon('s');
    case 'grad-sw': return directionIcon('sw');
    case 'grad-w': return directionIcon('w');
    case 'valign-top': return valignIcon('top');
    case 'valign-center': return valignIcon('center');
    case 'valign-bottom': return valignIcon('bottom');
    case 'shadow-none': return shadowTypeIcon('none');
    case 'shadow-tl': return shadowTypeIcon('tl');
    case 'shadow-t': return shadowTypeIcon('t');
    case 'shadow-tr': return shadowTypeIcon('tr');
    case 'shadow-r': return shadowTypeIcon('r');
    case 'shadow-l': return shadowTypeIcon('l');
    case 'shadow-bl': return shadowTypeIcon('bl');
    case 'shadow-b': return shadowTypeIcon('b');
    case 'shadow-br': return shadowTypeIcon('br');
    case 'shadow-both': return shadowTypeIcon('both');
    case 'dir-nw': return directionIcon('nw');
    case 'dir-n': return directionIcon('n');
    case 'dir-ne': return directionIcon('ne');
    case 'dir-w': return directionIcon('w');
    case 'dir-center': return directionIcon('center-x');
    case 'dir-e': return directionIcon('e');
    case 'dir-sw': return directionIcon('sw');
    case 'dir-s': return directionIcon('s');
    case 'dir-se': return directionIcon('se');
    case 'sync-up': return syncArrowIcon('up');
    case 'sync-down': return syncArrowIcon('down');
    case 'border-line-all': return borderLineIcon('all');
    case 'border-line-top': return borderLineIcon('top');
    case 'border-line-bottom': return borderLineIcon('bottom');
    case 'border-line-left': return borderLineIcon('left');
    case 'border-line-right': return borderLineIcon('right');
    case 'border-preset-all': return borderPresetIcon('all');
    case 'border-preset-outer': return borderPresetIcon('outer');
    case 'border-preset-inner': return borderPresetIcon('inner');
    case 'border-preset-none': {
      const root = iconRoot();
      root.append(strokePath('M4 12 H8 M10.5 12 H13.5 M16 12 H20', { 'stroke-width': 1.5, 'stroke-dasharray': '2 1.4' }));
      return root;
    }
    case 'border-preset-custom': {
      const root = iconRoot();
      root.append(
        rect(5, 5, 14, 14, { fill: 'none', stroke: 'currentColor', 'stroke-width': 1.6 }),
        rect(8.5, 8.5, 7, 7, { fill: 'currentColor', stroke: 'none', opacity: 0.35 }),
      );
      return root;
    }
    case 'action-add': return actionIcon('add');
    case 'action-edit': return actionIcon('edit');
    case 'action-delete': return actionIcon('delete');
    case 'action-delete-all': return actionIcon('delete-all');
    case 'action-close': return actionIcon('close');
    case 'shape-line': return shapePickerIcon('line');
    case 'shape-rectangle': return shapePickerIcon('rectangle');
    case 'shape-ellipse': return shapePickerIcon('ellipse');
    case 'shape-polygon': return shapePickerIcon('polygon');
    case 'shape-arc': return shapePickerIcon('arc');
    case 'connector-straight': return shapePickerIcon('connector-straight');
    case 'connector-straight-arrow': return shapePickerIcon('connector-straight-arrow');
    case 'connector-stroke': return shapePickerIcon('connector-stroke');
    case 'connector-stroke-arrow': return shapePickerIcon('connector-stroke-arrow');
    case 'connector-arc': return shapePickerIcon('connector-arc');
    case 'connector-arc-arrow': return shapePickerIcon('connector-arc-arrow');
    case 'preset-reflection': return presetEffectIcon('reflection');
    case 'preset-glow': return presetEffectIcon('glow');
    case 'preset-softedge': return presetEffectIcon('softedge');
    case 'caret-down': return caretDownIcon();
  }
}
