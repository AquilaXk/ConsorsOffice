// Minimal type-only surface for disabled CanvasKit backend (ConsorsOffice uses Canvas2D only).
import type { PageLayerTree } from '@/core/types';
import type { FontDecisionTraceRecordV1 } from '@/core/font-decision-trace';

export interface CanvasKitRenderDiagnostics {
  readonly schemaVersion: 1;
  readonly surfaceKind?: string;
  readonly [key: string]: unknown;
}

export interface CanvasKitFontDecisionEvidence {
  readonly [key: string]: unknown;
}

export interface CanvasKitLayerRenderer {
  readonly backend?: 'canvaskit';
  dispose(): void;
  clearPageSurface?(pageIdx: number): void;
  prepareDocument?(...args: unknown[]): Promise<void>;
  renderPage?(
    pageIdx: number,
    canvas: HTMLCanvasElement,
    tree: PageLayerTree,
    renderScale: number,
    displayScale: number,
  ): HTMLCanvasElement;
  getDiagnostics?(pageIdx: number): CanvasKitRenderDiagnostics | null;
  getFontDecisionEvidence?(
    pageIdx: number,
    record: FontDecisionTraceRecordV1,
  ): CanvasKitFontDecisionEvidence | null;
}
