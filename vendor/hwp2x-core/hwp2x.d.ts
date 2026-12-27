/* tslint:disable */
/* eslint-disable */

export class HwpDocument {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Applies character formatting (bold, italic, underline, strikeout, fontName, fontSizePt, colorHex)
     * to a validated range described by `spec_json`.
     */
    applyCharFormatJson(spec_json: string): string;
    /**
     * Applies paragraph formatting (alignment, lineSpacing, indent, margins, headingLevel)
     * to a validated paragraph or range described by `spec_json`.
     */
    applyParaFormatJson(spec_json: string): string;
    autoFixHwpx(): Uint8Array;
    autoFixJson(): string;
    beginTransaction(label: string): void;
    canRedo(): boolean;
    canUndo(): boolean;
    caretGeometry(section: number, para: number, offset: number): string | undefined;
    commitTransaction(): boolean;
    static compileDoclang(src: string): HwpDocument;
    convertParagraphChars(section_idx: number, para_idx: number, new_text: string): string;
    convertToEditable(): boolean;
    static createBlank(): HwpDocument;
    static createSample(): HwpDocument;
    diffWithBytesJson(other_bytes: Uint8Array | number[]): string;
    dirtyPages(): Uint32Array;
    executeCommandJson(cmd_json: string): void;
    explainQuery(query_json: string): string;
    exportDoclang(): string;
    exportEpub3(): Uint8Array;
    exportHtmlFixed(): string;
    exportHtmlSemantic(): string;
    exportHwpWithPassword(password: string): Uint8Array;
    exportHwp(): Uint8Array;
    exportHwpxWithPassword(password: string): Uint8Array;
    exportHwpx(): Uint8Array;
    exportMarkdown(): string;
    exportOtsl(): string;
    exportPdf(text_as_paths: boolean): Uint8Array;
    extractRagJsonl(max_tokens: number): string;
    fieldListJson(): string;
    fillTemplateHwpx(vars_json: string): Uint8Array;
    fillTemplateJson(vars_json: string): string;
    forensicsAuditJson(): string;
    getCaretRect(section_idx: number, para_idx: number, char_offset: number): string;
    getColumnDefAt(section_idx: number, para_idx: number): string;
    getFieldText(name: string): string | undefined;
    getPageLayerTree(page_index: number): string;
    /**
     * Returns paragraph alignment, line spacing, indents, margins, and heading/outline level as JSON.
     */
    getParaPropertiesJson(section_index: number, para_index: number): string;
    /**
     * Renders a bounded range of print-profile pages with physical millimetre dimensions as JSON.
     */
    getPrintPagesRange(from_page: number, count: number): string;
    getPrintPages(): string;
    /**
     * Returns the document's registered styles as a JSON array.
     */
    getStyleListJson(): string;
    /**
     * Queries metadata and text contents of a table cell (Fail-Closed on out-of-bounds indices).
     */
    getTableCellJson(section_index: number, para_index: number, table_index: number, row: number, col: number): string;
    /**
     * Extracts up to `len_chars` characters starting at `start_char` from `(section_index, para_index)`.
     */
    getTextRange(section_index: number, para_index: number, start_char: number, len_chars: number): string;
    hitTestPoint(page: number, x: number, y: number): string | undefined;
    static importPdf(bytes: Uint8Array | number[], editable: boolean): HwpDocument;
    infoJson(): string;
    insertCharOverlap(section_idx: number, para_idx: number, char_offset: number, chars: string, border_shape: number, inner_size_step: number, overlap_inside_shape: boolean): string;
    insertColumnDefBreak(section_idx: number, para_idx: number, char_offset: number): string;
    insertDateField(section_idx: number, para_idx: number, char_offset: number, command: string, text: string): string;
    insertFileNameField(section_idx: number, para_idx: number, char_offset: number, editable: boolean, text: string): string;
    isDistribution(): boolean;
    /**
     * Reports whether the loaded source container carried encryption / password protection.
     */
    isPasswordProtected(): boolean;
    koreanLintJson(): string;
    static newWithPassword(bytes: Uint8Array | number[], password: string): HwpDocument;
    constructor(bytes: Uint8Array | number[]);
    pageCount(): number;
    /**
     * Returns the number of paragraphs in `section_index` (Fail-Closed on out-of-bounds).
     */
    paragraphCount(section_index: number): number;
    /**
     * Returns the Unicode scalar character length of `(section_index, para_index)`.
     */
    paragraphLength(section_index: number, para_index: number): number;
    permuteCellParagraphs(section_idx: number, para_idx: number, cells_json: string, order: Uint32Array | number[]): string;
    permuteParagraphs(section_idx: number, start: number, order: Uint32Array | number[]): string;
    putFieldText(name: string, text: string): void;
    queryAdvanced(query_json: string): string;
    queryHqlJson(hql: string): string;
    /**
     * Reads document outline/heading items as JSON, bounded strictly by `max_items` and `max_bytes`.
     */
    readDocumentOutline(max_items: number, max_bytes: number): string;
    readParagraphRange(section_idx: number, start: number, count: number): string;
    redo(): boolean;
    registerHostFont(family: string, bold: boolean, italic: boolean, bytes: Uint8Array | number[]): void;
    renderPageGpuWire(page_index: number): Uint8Array;
    /**
     * Renders `page_index` to SVG using an explicit profile (`"screen"` or `"print"`).
     */
    renderPageSvgWithProfile(page_index: number, profile: string): string;
    renderPageSvg(page_index: number, debug_overlay: boolean): string;
    revision(): bigint;
    rollbackTransaction(): boolean;
    runHwpCtlAction(action: string, params_json?: string | null): boolean;
    scanThreats(): string;
    searchJson(query: string): string;
    /**
     * Returns the total number of sections in the document.
     */
    sectionCount(): number;
    selectionRects(s1: number, p1: number, o1: number, s2: number, p2: number, o2: number): string;
    setCodeFieldTexts(pairs_json: string): string;
    setColumnDefAt(section_idx: number, para_idx: number, column_count: number, column_type: number, same_width: boolean, spacing_hu: number): string;
    setOutlineNumberingStyle(numbering_id: number, start: number, formats_json: string): string;
    /**
     * Configures section-level page numbering placement, numeral format, and start number.
     */
    setPageNumberPosition(section_index: number, position: string, format: string, start_number: number): string;
    /**
     * Replaces the text contents of a table cell in an undo-tracked CQRS edit.
     */
    setTableCellText(section_index: number, para_index: number, table_index: number, row: number, col: number, text: string): string;
    sortParagraphsKorean(section_idx: number, start: number, end: number, order_kind: string, descending: boolean, reverse_chars: boolean): string;
    /**
     * Returns the detected source format (`"hwp"`, `"hwp3"`, `"hwpx"`, `"hml"`, `"pdf"`, or `"blank"`).
     */
    sourceFormat(): string;
    /**
     * Splits `section_index` at `para_index`, creating a new section immediately after it.
     */
    splitSection(section_index: number, para_index: number): string;
    toHtml(include_css: boolean): string;
    toMarkdown(): string;
    undoStackSummary(): string;
    undo(): boolean;
    validateJson(profile_name: string): string;
    validateWithProfile(profile: string): string;
}

/**
 * Auto-fix structural, geometric, security, accessibility, and style-bloat issues and serialize HWPX.
 */
export function auto_fix_hwpx(bytes: Uint8Array | number[]): Uint8Array;

/**
 * Convert mathematical equation expressions across Hancom EqEdit, LaTeX, Typst, AsciiMath,
 * SymPy, and W3C Presentation MathML 3.0 (plus OOXML OMML input).
 */
export function convert_equation_syntax(input: string, from: string, to: string): string;

/**
 * Compute a structural operational semantic diff (`DocPatch` / `H2MP`) between two documents as JSON.
 */
export function diff_documents_json(bytes_a: Uint8Array | number[], bytes_b: Uint8Array | number[]): string;

/**
 * Export a document directly into a W3C EPUB 3.3 OCF ZIP package.
 */
export function export_epub3_bytes(bytes: Uint8Array | number[]): Uint8Array;

/**
 * Extract layout-aware hierarchical RAG chunks as newline-delimited JSON (JSONL).
 */
export function extract_rag_jsonl(bytes: Uint8Array | number[], max_tokens: number): string;

/**
 * Fill a split-run-safe HWP / HWPX / HML template with a JSON object of variables and serialize HWPX.
 */
export function fill_template_hwpx(template_bytes: Uint8Array | number[], vars_json: string): Uint8Array;

/**
 * Run the deep binary format forensics, polyglot security, DRM, and privacy auditor on raw bytes.
 */
export function forensics_audit_json(bytes: Uint8Array | number[]): string;

/**
 * Run the real-time Korean orthography & spacing linter on document bytes, returning JSON diagnostics.
 */
export function korean_lint_json(bytes: Uint8Array | number[]): string;

/**
 * Parse raw HWP / HWPX / HML bytes and execute a declarative HQL query, returning JSON.
 */
export function query_hql_json(bytes: Uint8Array | number[], hql: string): string;

/**
 * Lay out a document page into Paint IR v2 and compile its scene tree into a zero-copy
 * `H2GPU1` binary wire buffer ready for WebGPU / WebGL2 / Canvas2D workers.
 */
export function render_page_gpu_wire(bytes: Uint8Array | number[], page_index: number): Uint8Array;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_hwpdocument_free: (a: number, b: number) => void;
    readonly auto_fix_hwpx: (a: number, b: number) => [number, number, number, number];
    readonly convert_equation_syntax: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly diff_documents_json: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly export_epub3_bytes: (a: number, b: number) => [number, number, number, number];
    readonly extract_rag_jsonl: (a: number, b: number, c: number) => [number, number, number, number];
    readonly fill_template_hwpx: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly forensics_audit_json: (a: number, b: number) => [number, number, number, number];
    readonly hwpdocument_applyCharFormatJson: (a: number, b: number, c: number) => [number, number, number, number];
    readonly hwpdocument_applyParaFormatJson: (a: number, b: number, c: number) => [number, number, number, number];
    readonly hwpdocument_autoFixHwpx: (a: number) => [number, number, number, number];
    readonly hwpdocument_autoFixJson: (a: number) => [number, number, number, number];
    readonly hwpdocument_beginTransaction: (a: number, b: number, c: number) => void;
    readonly hwpdocument_canRedo: (a: number) => number;
    readonly hwpdocument_canUndo: (a: number) => number;
    readonly hwpdocument_caretGeometry: (a: number, b: number, c: number, d: number) => [number, number];
    readonly hwpdocument_commitTransaction: (a: number) => [number, number, number];
    readonly hwpdocument_compileDoclang: (a: number, b: number) => [number, number, number];
    readonly hwpdocument_convertParagraphChars: (a: number, b: number, c: number, d: number, e: number) => [number, number, number, number];
    readonly hwpdocument_convertToEditable: (a: number) => [number, number, number];
    readonly hwpdocument_createBlank: () => number;
    readonly hwpdocument_createSample: () => number;
    readonly hwpdocument_diffWithBytesJson: (a: number, b: number, c: number) => [number, number, number, number];
    readonly hwpdocument_dirtyPages: (a: number) => [number, number];
    readonly hwpdocument_executeCommandJson: (a: number, b: number, c: number) => [number, number];
    readonly hwpdocument_explainQuery: (a: number, b: number, c: number) => [number, number, number, number];
    readonly hwpdocument_exportDoclang: (a: number) => [number, number];
    readonly hwpdocument_exportEpub3: (a: number) => [number, number, number, number];
    readonly hwpdocument_exportHtmlFixed: (a: number) => [number, number];
    readonly hwpdocument_exportHtmlSemantic: (a: number) => [number, number, number, number];
    readonly hwpdocument_exportHwp: (a: number) => [number, number, number, number];
    readonly hwpdocument_exportHwpWithPassword: (a: number, b: number, c: number) => [number, number, number, number];
    readonly hwpdocument_exportHwpx: (a: number) => [number, number, number, number];
    readonly hwpdocument_exportHwpxWithPassword: (a: number, b: number, c: number) => [number, number, number, number];
    readonly hwpdocument_exportMarkdown: (a: number) => [number, number, number, number];
    readonly hwpdocument_exportOtsl: (a: number) => [number, number, number, number];
    readonly hwpdocument_exportPdf: (a: number, b: number) => [number, number];
    readonly hwpdocument_extractRagJsonl: (a: number, b: number) => [number, number];
    readonly hwpdocument_fieldListJson: (a: number) => [number, number, number, number];
    readonly hwpdocument_fillTemplateHwpx: (a: number, b: number, c: number) => [number, number, number, number];
    readonly hwpdocument_fillTemplateJson: (a: number, b: number, c: number) => [number, number, number, number];
    readonly hwpdocument_forensicsAuditJson: (a: number) => [number, number, number, number];
    readonly hwpdocument_getCaretRect: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly hwpdocument_getColumnDefAt: (a: number, b: number, c: number) => [number, number, number, number];
    readonly hwpdocument_getFieldText: (a: number, b: number, c: number) => [number, number];
    readonly hwpdocument_getPageLayerTree: (a: number, b: number) => [number, number, number, number];
    readonly hwpdocument_getParaPropertiesJson: (a: number, b: number, c: number) => [number, number, number, number];
    readonly hwpdocument_getPrintPages: (a: number) => [number, number, number, number];
    readonly hwpdocument_getPrintPagesRange: (a: number, b: number, c: number) => [number, number, number, number];
    readonly hwpdocument_getStyleListJson: (a: number) => [number, number, number, number];
    readonly hwpdocument_getTableCellJson: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly hwpdocument_getTextRange: (a: number, b: number, c: number, d: number, e: number) => [number, number, number, number];
    readonly hwpdocument_hitTestPoint: (a: number, b: number, c: number, d: number) => [number, number];
    readonly hwpdocument_importPdf: (a: number, b: number, c: number) => [number, number, number];
    readonly hwpdocument_infoJson: (a: number) => [number, number, number, number];
    readonly hwpdocument_insertCharOverlap: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => [number, number, number, number];
    readonly hwpdocument_insertColumnDefBreak: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly hwpdocument_insertDateField: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number, number, number];
    readonly hwpdocument_insertFileNameField: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number, number];
    readonly hwpdocument_isDistribution: (a: number) => number;
    readonly hwpdocument_isPasswordProtected: (a: number) => number;
    readonly hwpdocument_koreanLintJson: (a: number) => [number, number, number, number];
    readonly hwpdocument_new: (a: number, b: number) => [number, number, number];
    readonly hwpdocument_newWithPassword: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly hwpdocument_pageCount: (a: number) => number;
    readonly hwpdocument_paragraphCount: (a: number, b: number) => [number, number, number];
    readonly hwpdocument_paragraphLength: (a: number, b: number, c: number) => [number, number, number];
    readonly hwpdocument_permuteCellParagraphs: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number, number];
    readonly hwpdocument_permuteParagraphs: (a: number, b: number, c: number, d: number, e: number) => [number, number, number, number];
    readonly hwpdocument_putFieldText: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly hwpdocument_queryAdvanced: (a: number, b: number, c: number) => [number, number, number, number];
    readonly hwpdocument_queryHqlJson: (a: number, b: number, c: number) => [number, number, number, number];
    readonly hwpdocument_readDocumentOutline: (a: number, b: number, c: number) => [number, number, number, number];
    readonly hwpdocument_readParagraphRange: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly hwpdocument_redo: (a: number) => number;
    readonly hwpdocument_registerHostFont: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number];
    readonly hwpdocument_renderPageGpuWire: (a: number, b: number) => [number, number, number, number];
    readonly hwpdocument_renderPageSvg: (a: number, b: number, c: number) => [number, number, number, number];
    readonly hwpdocument_renderPageSvgWithProfile: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly hwpdocument_revision: (a: number) => bigint;
    readonly hwpdocument_rollbackTransaction: (a: number) => [number, number, number];
    readonly hwpdocument_runHwpCtlAction: (a: number, b: number, c: number, d: number, e: number) => [number, number, number];
    readonly hwpdocument_scanThreats: (a: number) => [number, number, number, number];
    readonly hwpdocument_searchJson: (a: number, b: number, c: number) => [number, number, number, number];
    readonly hwpdocument_sectionCount: (a: number) => number;
    readonly hwpdocument_selectionRects: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number, number];
    readonly hwpdocument_setCodeFieldTexts: (a: number, b: number, c: number) => [number, number, number, number];
    readonly hwpdocument_setColumnDefAt: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number, number];
    readonly hwpdocument_setOutlineNumberingStyle: (a: number, b: number, c: number, d: number, e: number) => [number, number, number, number];
    readonly hwpdocument_setPageNumberPosition: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number, number];
    readonly hwpdocument_setTableCellText: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number, number, number];
    readonly hwpdocument_sortParagraphsKorean: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number, number, number];
    readonly hwpdocument_sourceFormat: (a: number) => [number, number];
    readonly hwpdocument_splitSection: (a: number, b: number, c: number) => [number, number, number, number];
    readonly hwpdocument_toHtml: (a: number, b: number) => [number, number];
    readonly hwpdocument_toMarkdown: (a: number) => [number, number];
    readonly hwpdocument_undo: (a: number) => number;
    readonly hwpdocument_undoStackSummary: (a: number) => [number, number, number, number];
    readonly hwpdocument_validateJson: (a: number, b: number, c: number) => [number, number, number, number];
    readonly hwpdocument_validateWithProfile: (a: number, b: number, c: number) => [number, number, number, number];
    readonly korean_lint_json: (a: number, b: number) => [number, number, number, number];
    readonly query_hql_json: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly render_page_gpu_wire: (a: number, b: number, c: number) => [number, number, number, number];
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
