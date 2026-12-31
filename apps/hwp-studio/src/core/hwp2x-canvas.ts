// ConsorsOffice: Canvas2D renderer for hwp2x Paint IR v2 (`getPageLayerTree` JSON).
// Renders background, behindText, body, and inFrontOfText planes directly to Canvas2D
// with bounded LRU image decoding and zero external URLs or eval.

import { sha256Hex } from './sha256.ts';

export interface Hwp2xColor {
  r: number;
  g: number;
  b: number;
  a?: number;
}

export interface Hwp2xPathCmd {
  c: 'moveTo' | 'lineTo' | 'quadTo' | 'cubicTo' | 'close';
  x?: number;
  y?: number;
  cx?: number;
  cy?: number;
  cx1?: number;
  cy1?: number;
  cx2?: number;
  cy2?: number;
}

export interface Hwp2xPaintOp {
  op: string;
  x?: number;
  y?: number;
  x1?: number;
  y1?: number;
  x2?: number;
  y2?: number;
  width?: number;
  height?: number;
  color?: Hwp2xColor;
  fill?: Hwp2xColor | null;
  stroke?: Hwp2xColor | null;
  fg?: Hwp2xColor;
  bg?: Hwp2xColor | null;
  style?: string;
  cap?: string;
  stroke_width?: number;
  angle_deg?: number;
  stops?: Array<[number, Hwp2xColor]>;
  flip_h?: boolean;
  flip_v?: boolean;
  a?: number;
  b?: number;
  c?: number;
  d?: number;
  e?: number;
  f?: number;
  cmds?: Hwp2xPathCmd[];
  text?: string;
  font_family?: string;
  font_size_px?: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikeout?: boolean;
  width_px?: number;
  mime?: string;
  data_base64?: string;
  label?: string;
  angleDeg?: number;
}

export interface Hwp2xLayerPlane {
  plane: string;
  ops: Hwp2xPaintOp[];
}

export interface Hwp2xLayerTree {
  schemaVersion: number;
  revision: number;
  pageIndex: number;
  widthPx: number;
  heightPx: number;
  layers: Hwp2xLayerPlane[];
  debugOps?: Hwp2xPaintOp[];
}

const MAX_IMAGE_CACHE = 128;
const MAX_IMAGE_BASE64_CHARS = 24 * 1024 * 1024;
const MAX_IMAGE_SIDE_PX = 8192;
const MAX_IMAGE_PIXELS = 32_000_000;
const MAX_CANVAS_SIDE_PX = 8192;
const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/bmp']);

export class Hwp2xImageCache {
  private readonly cache = new Map<string, HTMLImageElement>();

  get(mime: string, base64: string, onLoad?: () => void): HTMLImageElement | null {
    const normalizedMime = String(mime || '').toLowerCase();
    if (!ALLOWED_IMAGE_MIMES.has(normalizedMime) || !base64 || base64.length > MAX_IMAGE_BASE64_CHARS) {
      return null;
    }
    const digest = sha256Hex(base64);
    const key = `${normalizedMime}:${digest}`;
    const existing = this.cache.get(key);
    if (existing) {
      this.cache.delete(key);
      this.cache.set(key, existing);
      if (!existing.complete || existing.naturalWidth <= 0 || existing.naturalHeight <= 0) return null;
      if (
        existing.naturalWidth > MAX_IMAGE_SIDE_PX
        || existing.naturalHeight > MAX_IMAGE_SIDE_PX
        || existing.naturalWidth * existing.naturalHeight > MAX_IMAGE_PIXELS
      ) {
        return null;
      }
      return existing;
    }
    if (typeof Image === 'undefined') return null;
    if (this.cache.size >= MAX_IMAGE_CACHE) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    const img = new Image();
    if (onLoad) {
      img.addEventListener('load', () => {
        if (
          img.naturalWidth > 0
          && img.naturalHeight > 0
          && img.naturalWidth <= MAX_IMAGE_SIDE_PX
          && img.naturalHeight <= MAX_IMAGE_SIDE_PX
          && img.naturalWidth * img.naturalHeight <= MAX_IMAGE_PIXELS
        ) {
          onLoad();
        }
      }, { once: true });
    }
    img.src = `data:${normalizedMime};base64,${base64}`;
    this.cache.set(key, img);
    if (!img.complete || img.naturalWidth <= 0 || img.naturalHeight <= 0) return null;
    if (
      img.naturalWidth > MAX_IMAGE_SIDE_PX
      || img.naturalHeight > MAX_IMAGE_SIDE_PX
      || img.naturalWidth * img.naturalHeight > MAX_IMAGE_PIXELS
    ) {
      return null;
    }
    return img;
  }

  clear(): void {
    this.cache.clear();
  }
}

function cssColor(color: Hwp2xColor | undefined, fallback = '#000000'): string {
  if (!color) return fallback;
  const r = Math.max(0, Math.min(255, Math.round(color.r ?? 0)));
  const g = Math.max(0, Math.min(255, Math.round(color.g ?? 0)));
  const b = Math.max(0, Math.min(255, Math.round(color.b ?? 0)));
  if (typeof color.a === 'number' && color.a < 255) {
    const alpha = color.a > 1 ? color.a / 255 : Math.max(0, Math.min(1, color.a));
    return `rgba(${r},${g},${b},${alpha.toFixed(3)})`;
  }
  return `rgb(${r},${g},${b})`;
}

function dashForStyle(style: string | undefined, lineWidth: number): number[] {
  const w = Math.max(1, lineWidth);
  switch (style) {
    case 'Dashed':
    case 'Dash':
      return [w * 4, w * 2];
    case 'Dotted':
    case 'Dot':
      return [w, w * 2];
    case 'DashDot':
      return [w * 4, w * 2, w, w * 2];
    case 'DashDotDot':
      return [w * 4, w * 2, w, w * 2, w, w * 2];
    default:
      return [];
  }
}

function tracePath(ctx: CanvasRenderingContext2D, cmds: readonly Hwp2xPathCmd[]): void {
  ctx.beginPath();
  for (const cmd of cmds) {
    switch (cmd.c) {
      case 'moveTo':
        ctx.moveTo(cmd.x ?? 0, cmd.y ?? 0);
        break;
      case 'lineTo':
        ctx.lineTo(cmd.x ?? 0, cmd.y ?? 0);
        break;
      case 'quadTo':
        ctx.quadraticCurveTo(cmd.cx ?? cmd.x1 ?? 0, cmd.cy ?? cmd.y1 ?? 0, cmd.x ?? 0, cmd.y ?? 0);
        break;
      case 'cubicTo':
      case 'curveTo':
        ctx.bezierCurveTo(
          cmd.cx1 ?? cmd.x1 ?? 0,
          cmd.cy1 ?? cmd.y1 ?? 0,
          cmd.cx2 ?? cmd.x2 ?? 0,
          cmd.cy2 ?? cmd.y2 ?? 0,
          cmd.x ?? 0,
          cmd.y ?? 0,
        );
        break;
      case 'close':
        ctx.closePath();
        break;
      default:
        break;
    }
  }
}

function matchesPlaneFilter(plane: string, filter?: string): boolean {
  if (!filter || filter === 'all') return true;
  if (filter === 'background') return plane === 'background';
  if (filter === 'behind') return plane === 'behindText';
  if (filter === 'front') return plane === 'inFrontOfText';
  if (filter === 'flow' || filter === 'flow-text' || filter === 'flow-static') {
    return plane === 'background' || plane === 'body';
  }
  return true;
}

export function paintHwp2xLayerTree(
  tree: Hwp2xLayerTree,
  canvas: HTMLCanvasElement,
  renderScale: number,
  filter: string | undefined,
  images: Hwp2xImageCache,
  onImageDecoded?: () => void,
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const safeScale = Number.isFinite(renderScale) && renderScale > 0 ? renderScale : 1;
  const rawW = Math.max(1, Math.round(tree.widthPx * safeScale));
  const rawH = Math.max(1, Math.round(tree.heightPx * safeScale));
  const clampFactor = Math.min(1, MAX_CANVAS_SIDE_PX / Math.max(rawW, rawH));
  const targetW = Math.max(1, Math.min(MAX_CANVAS_SIDE_PX, Math.round(rawW * clampFactor)));
  const targetH = Math.max(1, Math.min(MAX_CANVAS_SIDE_PX, Math.round(rawH * clampFactor)));
  const effectiveScale = safeScale * clampFactor;
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.scale(effectiveScale, effectiveScale);

  for (const layer of tree.layers ?? []) {
    if (!matchesPlaneFilter(layer.plane, filter)) continue;
    let clipDepth = 0;
    let transformDepth = 0;
    for (const op of layer.ops ?? []) {
      switch (op.op) {
        case 'fillRect': {
          ctx.fillStyle = cssColor(op.color, '#ffffff');
          ctx.fillRect(op.x ?? 0, op.y ?? 0, op.width ?? 0, op.height ?? 0);
          break;
        }
        case 'fillGradient': {
          const x = op.x ?? 0;
          const y = op.y ?? 0;
          const w = op.width ?? 0;
          const h = op.height ?? 0;
          const rad = ((op.angle_deg ?? 0) * Math.PI) / 180;
          const sinA = Math.sin(rad);
          const cosA = Math.cos(rad);
          const grad = ctx.createLinearGradient(
            x + w * (0.5 - 0.5 * cosA),
            y + h * (0.5 - 0.5 * sinA),
            x + w * (0.5 + 0.5 * cosA),
            y + h * (0.5 + 0.5 * sinA),
          );
          for (const stop of op.stops ?? []) {
            const offset = Math.max(0, Math.min(1, Array.isArray(stop) ? Number(stop[0]) || 0 : 0));
            const color = Array.isArray(stop) ? stop[1] : undefined;
            grad.addColorStop(offset, cssColor(color as Hwp2xColor | undefined));
          }
          ctx.fillStyle = grad;
          ctx.fillRect(x, y, w, h);
          break;
        }
        case 'fillRadialGradient': {
          const x = op.x ?? 0;
          const y = op.y ?? 0;
          const w = op.width ?? 0;
          const h = op.height ?? 0;
          const cx = op.cx ?? x + w * 0.5;
          const cy = op.cy ?? y + h * 0.5;
          const r = Math.max(1, op.r ?? Math.max(w, h) * 0.5);
          const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
          for (const stop of op.stops ?? []) {
            const offset = Math.max(0, Math.min(1, Array.isArray(stop) ? Number(stop[0]) || 0 : 0));
            const color = Array.isArray(stop) ? stop[1] : undefined;
            grad.addColorStop(offset, cssColor(color as Hwp2xColor | undefined));
          }
          ctx.fillStyle = grad;
          ctx.fillRect(x, y, w, h);
          break;
        }
        case 'fillHatch': {
          const x = op.x ?? 0;
          const y = op.y ?? 0;
          const w = op.width ?? 0;
          const h = op.height ?? 0;
          if (op.bg) {
            ctx.fillStyle = cssColor(op.bg);
            ctx.fillRect(x, y, w, h);
          }
          const style = String(op.style ?? 'Horizontal');
          const spacing = 6;
          ctx.save();
          ctx.beginPath();
          ctx.rect(x, y, w, h);
          ctx.clip();
          ctx.strokeStyle = cssColor(op.fg, '#000000');
          ctx.lineWidth = 0.8;
          ctx.beginPath();
          for (let offset = spacing; offset < w + h; offset += spacing) {
            if (style === 'Vertical' || style === 'vertical') {
              ctx.moveTo(x + offset, y);
              ctx.lineTo(x + offset, y + h);
            } else if (style === 'Horizontal' || style === 'horizontal') {
              ctx.moveTo(x, y + offset);
              ctx.lineTo(x + w, y + offset);
            } else if (style === 'Slash' || style === 'slash') {
              ctx.moveTo(x + offset, y);
              ctx.lineTo(x + offset - h, y + h);
            } else if (style === 'BackSlash' || style === 'backSlash') {
              ctx.moveTo(x + offset - h, y);
              ctx.lineTo(x + offset, y + h);
            } else {
              ctx.moveTo(x + offset, y);
              ctx.lineTo(x + offset - h, y + h);
              ctx.moveTo(x + offset - h, y);
              ctx.lineTo(x + offset, y + h);
            }
          }
          ctx.stroke();
          ctx.restore();
          break;
        }
        case 'transformPush': {
          ctx.save();
          transformDepth += 1;
          ctx.transform(
            op.a ?? 1,
            op.b ?? 0,
            op.c ?? 0,
            op.d ?? 1,
            op.e ?? 0,
            op.f ?? 0,
          );
          break;
        }
        case 'transformPop': {
          if (transformDepth > 0) {
            ctx.restore();
            transformDepth -= 1;
          }
          break;
        }
        case 'strokeRect': {
          const lw = Math.max(0.25, op.stroke_width ?? 1);
          ctx.strokeStyle = cssColor(op.color);
          ctx.lineWidth = lw;
          ctx.lineCap = op.cap === 'round' ? 'round' : op.cap === 'square' ? 'square' : 'butt';
          ctx.setLineDash(dashForStyle(op.style, lw));
          ctx.strokeRect(op.x ?? 0, op.y ?? 0, op.width ?? 0, op.height ?? 0);
          ctx.setLineDash([]);
          break;
        }
        case 'strokeLine': {
          const lw = Math.max(0.25, op.width ?? 1);
          ctx.strokeStyle = cssColor(op.color);
          ctx.lineWidth = lw;
          ctx.lineCap = op.cap === 'round' ? 'round' : op.cap === 'square' ? 'square' : 'butt';
          ctx.setLineDash(dashForStyle(op.style, lw));
          ctx.beginPath();
          ctx.moveTo(op.x1 ?? 0, op.y1 ?? 0);
          ctx.lineTo(op.x2 ?? 0, op.y2 ?? 0);
          ctx.stroke();
          ctx.setLineDash([]);
          break;
        }
        case 'strokePath': {
          if (!op.cmds?.length) break;
          const lw = Math.max(0.25, op.width ?? 1);
          ctx.strokeStyle = cssColor(op.color);
          ctx.lineWidth = lw;
          ctx.lineCap = op.cap === 'round' ? 'round' : op.cap === 'square' ? 'square' : 'butt';
          ctx.setLineDash(dashForStyle(op.style, lw));
          tracePath(ctx, op.cmds);
          ctx.stroke();
          ctx.setLineDash([]);
          break;
        }
        case 'fillPath': {
          if (!op.cmds?.length) break;
          ctx.fillStyle = cssColor(op.color);
          tracePath(ctx, op.cmds);
          ctx.fill();
          break;
        }
        case 'drawEllipse': {
          ctx.beginPath();
          ctx.ellipse(
            op.cx ?? 0,
            op.cy ?? 0,
            Math.max(0, op.rx ?? 0),
            Math.max(0, op.ry ?? 0),
            0,
            0,
            Math.PI * 2,
          );
          if (op.fill) {
            ctx.fillStyle = cssColor(op.fill as Hwp2xColor);
            ctx.fill();
          }
          if (op.stroke) {
            const lw = Math.max(0.25, op.stroke_width ?? 1);
            ctx.strokeStyle = cssColor(op.stroke as Hwp2xColor);
            ctx.lineWidth = lw;
            ctx.setLineDash(dashForStyle(op.style, lw));
            ctx.stroke();
            ctx.setLineDash([]);
          }
          break;
        }
        case 'textRun':
        case 'rotatedTextRun': {
          const text = op.text ?? '';
          if (!text) break;
          const sizePx = op.font_size_px && op.font_size_px > 0 ? op.font_size_px : 13.33;
          const weight = op.bold ? 'bold ' : '';
          const slant = op.italic ? 'italic ' : '';
          const family = op.font_family || 'sans-serif';
          ctx.font = `${slant}${weight}${sizePx}px ${family}`;
          ctx.fillStyle = cssColor(op.color);
          ctx.textBaseline = 'alphabetic';
          const x = op.x ?? 0;
          const y = op.y ?? 0;
          const angleDeg = op.op === 'rotatedTextRun'
            ? (typeof op.angle_deg === 'number' ? op.angle_deg : (typeof op.angleDeg === 'number' ? op.angleDeg : 0))
            : 0;
          const flipH = op.flip_h === true;
          const flipV = op.flip_v === true;
          const transformed = Math.abs(angleDeg) > 1e-6 || flipH || flipV;
          if (transformed) {
            ctx.save();
            ctx.translate(x, y);
            if (Math.abs(angleDeg) > 1e-6) ctx.rotate(angleDeg * Math.PI / 180);
            if (flipH || flipV) ctx.scale(flipH ? -1 : 1, flipV ? -1 : 1);
            ctx.fillText(text, 0, 0);
          } else {
            ctx.fillText(text, x, y);
          }
          const runWidth = op.width_px && op.width_px > 0 ? op.width_px : ctx.measureText(text).width;
          const baseY = transformed ? 0 : y;
          const baseX = transformed ? 0 : x;
          if (op.underline) {
            ctx.strokeStyle = cssColor(op.color);
            ctx.lineWidth = Math.max(0.75, sizePx * 0.06);
            ctx.beginPath();
            ctx.moveTo(baseX, baseY + sizePx * 0.14);
            ctx.lineTo(baseX + runWidth, baseY + sizePx * 0.14);
            ctx.stroke();
          }
          if (op.strikeout) {
            ctx.strokeStyle = cssColor(op.color);
            ctx.lineWidth = Math.max(0.75, sizePx * 0.06);
            ctx.beginPath();
            ctx.moveTo(baseX, baseY - sizePx * 0.3);
            ctx.lineTo(baseX + runWidth, baseY - sizePx * 0.3);
            ctx.stroke();
          }
          if (transformed) ctx.restore();
          break;
        }
        case 'drawImage': {
          if (!op.mime || !op.data_base64) break;
          const img = images.get(op.mime, op.data_base64, onImageDecoded);
          if (img) {
            ctx.drawImage(img, op.x ?? 0, op.y ?? 0, op.width ?? img.naturalWidth, op.height ?? img.naturalHeight);
          }
          break;
        }
        case 'clipPathPush': {
          if (!op.cmds?.length) break;
          ctx.save();
          clipDepth += 1;
          tracePath(ctx, op.cmds);
          ctx.clip();
          break;
        }
        case 'clipRectPush': {
          ctx.save();
          clipDepth += 1;
          ctx.beginPath();
          ctx.rect(op.x ?? 0, op.y ?? 0, op.width ?? 0, op.height ?? 0);
          ctx.clip();
          break;
        }
        case 'clipPop':
        case 'clipPathPop': {
          if (clipDepth > 0) {
            ctx.restore();
            clipDepth -= 1;
          }
          break;
        }
        default:
          break;
      }
    }
    while (clipDepth > 0) {
      ctx.restore();
      clipDepth -= 1;
    }
    while (transformDepth > 0) {
      ctx.restore();
      transformDepth -= 1;
    }
  }
  ctx.restore();
}
