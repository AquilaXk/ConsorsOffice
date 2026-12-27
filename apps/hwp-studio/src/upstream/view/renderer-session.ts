// ConsorsOffice: Canvas2D-only RendererSession (CanvasKit pruned in PD-1095).
import type { CanvasKitDocumentPreflight, LayerRenderProfile } from '@/core/types';
import type {
  CanvasKitRenderModeRequest,
  CanvasKitSurfaceRequest,
  RenderBackend,
  RenderBackendFallbackReason,
  RenderBackendRequest,
} from './render-backend';

export type RendererSelectionReason = 'defaultCanvas2d' | 'explicitCanvas2d';

export interface RendererSessionDiagnostics {
  schemaVersion: 1;
  request: RenderBackendRequest;
  requestedBackend: RenderBackendRequest['backend'];
  effectiveBackend: RenderBackend;
  selectionReason: RendererSelectionReason;
  fallbackReason: RenderBackendFallbackReason | null;
  documentRevision: number;
  resourceGeneration: number;
  renderProfile: LayerRenderProfile;
  documentDigest: string | null;
  decisionKey: string;
  preflight: CanvasKitDocumentPreflight | null;
  initializationError: string | null;
  selectionError: string | null;
}

export interface RendererSessionSelection {
  backend: RenderBackend;
  canvaskitRenderer: null;
  diagnostics: RendererSessionDiagnostics;
}

export interface RendererPreflightSource {
  getCanvasKitDocumentPreflight(
    mode: CanvasKitRenderModeRequest['mode'],
    profile: LayerRenderProfile,
  ): CanvasKitDocumentPreflight;
}

export class RendererSession {
  private readonly request: RenderBackendRequest;
  private readonly renderProfile: LayerRenderProfile;
  private documentRevision = 0;
  private resourceGeneration = 0;
  private documentDigest: string | null = null;
  private current: RendererSessionSelection | null = null;

  constructor(
    request: RenderBackendRequest,
    _canvaskitMode: CanvasKitRenderModeRequest,
    _canvaskitSurface: CanvasKitSurfaceRequest,
    renderProfile: LayerRenderProfile,
    _createCanvasKitRenderer?: unknown,
  ) {
    this.request = request;
    this.renderProfile = renderProfile;
  }

  getRenderProfile(): LayerRenderProfile { return this.renderProfile; }
  getDiagnostics(): RendererSessionDiagnostics | null { return this.current?.diagnostics ?? null; }
  diagnostics(): RendererSessionDiagnostics | null { return this.current?.diagnostics ?? null; }
  getCurrentSelection(): RendererSessionSelection | null { return this.current; }
  getCanvasKitRenderer(): null { return null; }
  isAutoRequest(): boolean { return this.request.backend === 'auto'; }

  isCurrent(selection: RendererSessionSelection): boolean {
    return this.current !== null && this.current.diagnostics.decisionKey === selection.diagnostics.decisionKey;
  }

  private buildSelection(): RendererSessionSelection {
    const decisionKey = `canvas2d:${this.documentRevision}:${this.resourceGeneration}:${this.documentDigest ?? 'none'}`;
    const selection: RendererSessionSelection = {
      backend: 'canvas2d',
      canvaskitRenderer: null,
      diagnostics: {
        schemaVersion: 1,
        request: this.request,
        requestedBackend: this.request.backend,
        effectiveBackend: 'canvas2d',
        selectionReason: 'defaultCanvas2d',
        fallbackReason: null,
        documentRevision: this.documentRevision,
        resourceGeneration: this.resourceGeneration,
        renderProfile: this.renderProfile,
        documentDigest: this.documentDigest,
        decisionKey,
        preflight: null,
        initializationError: null,
        selectionError: null,
      },
    };
    this.current = selection;
    return selection;
  }

  beginDocument(digest: string | null): void {
    this.documentRevision += 1;
    this.documentDigest = digest;
    this.current = null;
  }

  invalidateDocument(options?: { resetResources?: boolean }): void {
    this.documentRevision += 1;
    if (options?.resetResources) this.resourceGeneration += 1;
    this.current = null;
  }

  invalidateDocumentRevision(digest?: string | null): void {
    this.documentRevision += 1;
    if (digest !== undefined) this.documentDigest = digest;
    this.current = null;
  }

  invalidateResources(): void {
    this.resourceGeneration += 1;
    this.current = null;
  }

  pinAutoMutationRevision(): RendererSessionSelection | null {
    this.documentRevision += 1;
    return this.buildSelection();
  }

  async resolve(_source: RendererPreflightSource): Promise<RendererSessionSelection> {
    return this.buildSelection();
  }

  fallbackFromPreparationFailure(_error: unknown): RendererSessionSelection {
    return this.buildSelection();
  }

  fallbackFromResourceFailure(_error: unknown, _expectedDecisionKey: string): RendererSessionSelection | null {
    return this.buildSelection();
  }

  fallbackFromRuntimeFailure(_error: unknown, _expectedDecisionKey: string): RendererSessionSelection | null {
    return this.buildSelection();
  }

  fallbackToCanvas2d(_reason: RenderBackendFallbackReason, _error: unknown, _decisionKey: string): RendererSessionSelection {
    return this.current ?? this.buildSelection();
  }

  dispose(): void {
    this.current = null;
  }
}
