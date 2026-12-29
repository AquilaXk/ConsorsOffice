// HWP memo shape model shared by the native bridge and the 메모 모양 dialog.
// The fields mirror the HWPX `<hh:memoPr>` attributes parsed by the native session.

export interface MemoShapeInfo {
  id: number;
  width: number;
  lineType: string;
  lineWidthMm: number;
  lineColor: string;
  fillColor: string;
  activeColor: string;
  memoType: string;
}

export const MEMO_LINE_TYPES: readonly (readonly [string, string])[] = [
  ['SOLID', '실선'],
  ['DASH', '파선'],
  ['DOT', '점선'],
  ['DASH_DOT', '일점 쇄선'],
  ['DASH_DOT_DOT', '이점 쇄선'],
];

export const DEFAULT_MEMO_SHAPE: MemoShapeInfo = {
  id: 1,
  width: 0,
  lineType: 'SOLID',
  lineWidthMm: 0.12,
  lineColor: '#000000',
  fillColor: '#FFFF99',
  activeColor: '#FFFF00',
  memoType: 'NORMAL',
};

export const HWPUNIT_PER_MM = 7200 / 25.4;

export function normalizeHexColor(value: unknown, fallback: string): string {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  const hex = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed;
  return /^[0-9a-fA-F]{6}$/.test(hex) ? `#${hex.toUpperCase()}` : fallback;
}

export function normalizeMemoShape(raw: unknown): MemoShapeInfo {
  const record = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : {};
  const id = typeof record.id === 'number' && Number.isFinite(record.id) && record.id >= 1
    ? Math.trunc(record.id)
    : DEFAULT_MEMO_SHAPE.id;
  const width = typeof record.width === 'number' && Number.isFinite(record.width)
    ? Math.max(0, Math.min(300 * HWPUNIT_PER_MM, Math.round(record.width)))
    : DEFAULT_MEMO_SHAPE.width;
  const lineTypeRaw = typeof record.lineType === 'string' ? record.lineType.trim().toUpperCase() : '';
  const lineType = MEMO_LINE_TYPES.some(([value]) => value === lineTypeRaw)
    ? lineTypeRaw
    : DEFAULT_MEMO_SHAPE.lineType;
  const lineWidthMm = typeof record.lineWidthMm === 'number' && Number.isFinite(record.lineWidthMm)
    ? Math.max(0, Math.min(5, Math.round(record.lineWidthMm * 100) / 100))
    : DEFAULT_MEMO_SHAPE.lineWidthMm;
  return {
    id,
    width,
    lineType,
    lineWidthMm,
    lineColor: normalizeHexColor(record.lineColor, DEFAULT_MEMO_SHAPE.lineColor),
    fillColor: normalizeHexColor(record.fillColor, DEFAULT_MEMO_SHAPE.fillColor),
    activeColor: normalizeHexColor(record.activeColor, DEFAULT_MEMO_SHAPE.activeColor),
    memoType: typeof record.memoType === 'string' && record.memoType.trim()
      ? record.memoType.trim().toUpperCase()
      : DEFAULT_MEMO_SHAPE.memoType,
  };
}

function readableInk(hex: string): string {
  const value = Number.parseInt(hex.slice(1), 16);
  const r = ((value >> 16) & 0xff) / 255;
  const g = ((value >> 8) & 0xff) / 255;
  const b = (value & 0xff) / 255;
  const linear = (channel: number) => (channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
  const luminance = 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
  return luminance > 0.38 ? '#222222' : '#FFFFFF';
}

export function memoShapeCss(shape: MemoShapeInfo): Record<string, string> {
  const lineStyle = shape.lineType === 'SOLID' ? 'solid'
    : shape.lineType === 'DASH' || shape.lineType === 'LONG_DASH' ? 'dashed'
      : shape.lineType === 'DOT' ? 'dotted'
        : shape.lineType === 'DOUBLE_SLINE' ? 'double' : 'dashed';
  const widthMm = shape.width > 0 ? shape.width / HWPUNIT_PER_MM : 0;
  return {
    '--memo-fill': shape.fillColor,
    '--memo-active': shape.activeColor,
    '--memo-fill-ink': readableInk(shape.fillColor),
    '--memo-active-ink': readableInk(shape.activeColor),
    '--memo-line': shape.lineColor,
    '--memo-line-style': lineStyle,
    '--memo-line-width': `${Math.max(1, Math.round(shape.lineWidthMm * 96 / 25.4 * 10) / 10)}px`,
    ...(widthMm > 0 ? { '--memo-width': `${Math.round(widthMm * 96 / 25.4)}px` } : {}),
  };
}
