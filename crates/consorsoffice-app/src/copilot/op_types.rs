//! 코파일럿 응답 연산·읽기 도구 호출·인용 위치 구조체 정의.
//!
//! 코파일럿 응답 연산·읽기 도구·위치 데이터 구조와 단일 패스 JSON 직렬화기.

use std::fmt::Write as _;

use super::types::{push_json_str, ChartLegend, ChartType, CopilotMode};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SheetWriteCell {
    pub coord: String,
    pub raw: String,
    pub num_fmt: Option<String>,
    pub bold: Option<bool>,
    pub fill: Option<String>,
    pub color: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DocBlock {
    Heading {
        level: u8,
        text: String,
    },
    Paragraph {
        text: String,
    },
    List {
        kind: String,
        items: Vec<String>,
    },
    Table {
        rows: Vec<Vec<String>>,
        header_row: bool,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DocReplacement {
    pub index: usize,
    pub text: String,
}

/// Character formatting patch for the HWP rich formatting copilot operation.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DocCharFormat {
    pub bold: Option<bool>,
    pub italic: Option<bool>,
    pub underline: Option<bool>,
    pub strikethrough: Option<bool>,
    pub font_size: Option<i32>,
    pub font_name: Option<String>,
    pub text_color: Option<String>,
    pub shade_color: Option<String>,
    pub underline_type: Option<String>,
    pub underline_color: Option<String>,
    pub strike_color: Option<String>,
    pub superscript: Option<bool>,
    pub subscript: Option<bool>,
    pub kerning: Option<bool>,
    pub emboss: Option<bool>,
    pub engrave: Option<bool>,
    pub outline_type: Option<u8>,
    pub shadow_type: Option<u8>,
    pub shadow_color: Option<String>,
    pub shadow_offset_x: Option<i8>,
    pub shadow_offset_y: Option<i8>,
    pub emphasis_dot: Option<u8>,
    pub underline_shape: Option<u8>,
    pub strike_shape: Option<u8>,
}

impl DocCharFormat {
    pub fn is_empty(&self) -> bool {
        *self == Self::default()
    }
}

/// Paragraph formatting patch for the HWP rich formatting copilot operation.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DocParaFormat {
    pub alignment: Option<String>,
    pub line_spacing: Option<i32>,
    pub line_spacing_type: Option<String>,
    pub indent: Option<i32>,
    pub margin_left: Option<i32>,
    pub margin_right: Option<i32>,
    pub spacing_before: Option<i32>,
    pub spacing_after: Option<i32>,
    pub head_type: Option<String>,
    pub para_level: Option<u8>,
    pub numbering_id: Option<u16>,
    pub widow_orphan: Option<bool>,
    pub keep_with_next: Option<bool>,
    pub keep_lines: Option<bool>,
    pub page_break_before: Option<bool>,
    pub vertical_align: Option<u8>,
}

impl DocParaFormat {
    pub fn is_empty(&self) -> bool {
        *self == Self::default()
    }
}

/// HWP table editing operation (`doc.table`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DocTableOperation {
    pub action: String,
    pub index: usize,
    pub control_index: Option<usize>,
    pub row: Option<usize>,
    pub col: Option<usize>,
    pub cell_index: Option<usize>,
    pub rows: Option<usize>,
    pub cols: Option<usize>,
    pub cells: Option<Vec<Vec<String>>>,
    pub text: Option<String>,
    pub paragraphs: Option<Vec<String>>,
    pub header_row: Option<bool>,
    pub inline: Option<bool>,
    pub below: Option<bool>,
    pub right: Option<bool>,
    pub start_row: Option<usize>,
    pub start_col: Option<usize>,
    pub end_row: Option<usize>,
    pub end_col: Option<usize>,
    pub format: Option<DocCharFormat>,
    pub paragraph_format: Option<DocParaFormat>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SlideChartSeries {
    pub name: String,
    pub values: Vec<String>,
    pub color: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SlideElementSpec {
    pub id: Option<String>,
    pub kind: String,
    pub x: Option<i32>,
    pub y: Option<i32>,
    pub w: Option<u32>,
    pub h: Option<u32>,
    pub text: Option<String>,
    pub role: Option<String>,
    pub font_size_pt: Option<u32>,
    pub bold: Option<bool>,
    pub italic: Option<bool>,
    pub color: Option<String>,
    pub fill: Option<String>,
    pub align: Option<String>,
    pub shape_type: Option<String>,
    pub stroke: Option<String>,
    pub rows: Option<Vec<Vec<String>>>,
    pub header_row: Option<bool>,
    pub chart_type: Option<String>,
    pub title: Option<String>,
    pub categories: Option<Vec<String>>,
    pub series: Option<Vec<SlideChartSeries>>,
    pub mime: Option<String>,
    pub data: Option<String>,
    pub alt: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BoardGraphNode {
    pub id: String,
    pub kind: String,
    pub shape: Option<String>,
    pub text: String,
    pub fill: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BoardGraphEdge {
    pub from_id: String,
    pub to_id: String,
    pub label: Option<String>,
    pub style: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CopilotOperation {
    SheetWrite {
        sheet: String,
        range: String,
        cells: Vec<SheetWriteCell>,
    },
    SheetFormat {
        sheet: String,
        range: String,
        fill: Option<String>,
        color: Option<String>,
        bold: Option<bool>,
        num_fmt: Option<String>,
    },
    SheetChart {
        sheet: String,
        chart_type: ChartType,
        data_range: String,
        title: String,
        legend: ChartLegend,
        switch_row_col: bool,
        width: Option<u32>,
        height: Option<u32>,
    },
    SheetTable {
        sheet: String,
        action: String,
        range: Option<String>,
        table_name: Option<String>,
        style: Option<String>,
        total_row: Option<bool>,
    },
    SheetPivot {
        sheet: String,
        source_range: String,
        dest_sheet: Option<String>,
        dest_cell: String,
        row_field: String,
        col_field: Option<String>,
        value_field: String,
        agg: String,
    },
    SheetCondFormat {
        sheet: String,
        range: String,
        preset: String,
        value1: Option<String>,
        value2: Option<String>,
        fill: Option<String>,
        color: Option<String>,
    },
    SheetSortFilter {
        sheet: String,
        action: String,
        range: String,
        col_offset: Option<usize>,
        ascending: Option<bool>,
        query: Option<String>,
    },
    SheetStructure {
        sheet: String,
        action: String,
        index: usize,
        count: usize,
        /// 틀 고정의 열 수(`freezeCols`). 행 수는 `index`(`freezeRows`)다.
        freeze_cols: Option<usize>,
    },
    SheetNote {
        sheet: String,
        coord: String,
        text: String,
    },
    SheetApplyRangeFormula {
        sheet: String,
        range: String,
        formula: String,
        visible_rows_only: Option<bool>,
        compare_column: Option<String>,
    },
    SheetNormalizeColumn {
        sheet: String,
        range: String,
        normalizer: String,
        locale: Option<String>,
        target_unit: Option<String>,
        visible_rows_only: Option<bool>,
        compare_column: Option<String>,
    },
    SheetUnmergeFill {
        sheet: String,
        range: String,
    },
    SheetMergeBySchema {
        source_sheets: Vec<String>,
        target_sheet: String,
        header_aliases: Vec<(String, Vec<String>)>,
        deduplicate_by: Option<String>,
        include_source_col: bool,
    },
    SheetAddSheet {
        name: String,
    },
    SheetDeleteSheet {
        sheet: String,
    },
    SheetRenameSheet {
        sheet: String,
        new_name: String,
    },
    SheetDefineNamedRange {
        name: String,
        sheet: String,
        range: String,
    },
    SheetSetValidation {
        sheet: String,
        range: String,
        validation_type: String,
        values: Vec<String>,
        min: Option<String>,
        max: Option<String>,
    },
    DocAppend {
        blocks: Vec<DocBlock>,
    },
    DocReplaceParagraphs {
        replacements: Vec<DocReplacement>,
    },
    DocReplaceSpan {
        index: usize,
        search: String,
        replace: String,
    },
    DocSuggestRedline {
        paragraph_index: usize,
        target_span: String,
        replacement: String,
        rationale_comment: Option<String>,
        author: Option<String>,
    },
    DocAddComment {
        paragraph_index: usize,
        target_span: String,
        text: String,
        author: Option<String>,
    },
    DocReplaceRange {
        start_index: Option<usize>,
        end_index: Option<usize>,
        blocks: Vec<DocBlock>,
    },
    DocFormatSpan {
        index: usize,
        search: Option<String>,
        occurrence: Option<usize>,
        start: Option<usize>,
        end: Option<usize>,
        format: DocCharFormat,
    },
    DocFormatParagraph {
        index: usize,
        format: DocParaFormat,
    },
    DocTable(Box<DocTableOperation>),
    DocTablePatchRows {
        index: usize,
        control_index: Option<usize>,
        start_row: usize,
        rows: Vec<Vec<String>>,
        preserve_layout: bool,
    },
    HwpFillTemplateFields {
        fields: Vec<(String, String)>,
    },
    DocUpdateHeaderFooter {
        part: String,
        text: String,
    },
    DocAddFootnote {
        paragraph_index: usize,
        text: String,
    },
    DocScrubPii,
    SlideAdd {
        title: String,
        bullets: Vec<String>,
        notes: String,
        layout: Option<String>,
        transition: Option<String>,
        elements: Option<Vec<SlideElementSpec>>,
    },
    SlideUpdate {
        index: Option<usize>,
        title: Option<String>,
        bullets: Option<Vec<String>>,
        notes: Option<String>,
        layout: Option<String>,
        transition: Option<String>,
        elements: Option<Vec<SlideElementSpec>>,
    },
    SlideAddElement {
        slide_index: Option<usize>,
        element: Box<SlideElementSpec>,
    },
    SlideDelete {
        index: usize,
    },
    SlideReorder {
        from_index: usize,
        to_index: usize,
    },
    SlideUpdateElement {
        index: usize,
        element_id: String,
        text: Option<String>,
        x: Option<i32>,
        y: Option<i32>,
        w: Option<u32>,
        h: Option<u32>,
    },
    SlideDeleteElement {
        index: usize,
        element_id: String,
    },
    SlideUpdateTableCell {
        index: usize,
        element_id: String,
        row: usize,
        col: usize,
        text: String,
    },
    SlideSetThemeBackground {
        index: Option<usize>,
        background_color: String,
    },
    BaseAddField {
        name: String,
        field_type: String,
        options: Vec<String>,
    },
    BaseAddRecords {
        records: Vec<Vec<(String, String)>>,
    },
    BaseUpdateRecords {
        updates: Vec<(usize, Vec<(String, String)>)>,
    },
    BaseDeleteRecords {
        table: Option<String>,
        row_indices: Vec<usize>,
    },
    BaseSetView {
        view: Option<String>,
        filter_field: Option<String>,
        filter_op: Option<String>,
        filter_value: Option<String>,
        sort_field: Option<String>,
        sort_dir: Option<String>,
        group_field: Option<String>,
    },
    BoardAddGraph {
        direction: String,
        nodes: Vec<BoardGraphNode>,
        edges: Vec<BoardGraphEdge>,
    },
    BoardUpdateNode {
        node_id: String,
        text: Option<String>,
        x: Option<i32>,
        y: Option<i32>,
        w: Option<u32>,
        h: Option<u32>,
    },
    BoardDeleteNode {
        node_id: String,
    },
    PdfMarkup {
        text: String,
        style: Option<String>,
        color: Option<String>,
    },
    PdfStamp {
        text: String,
    },
    PdfWatermark {
        text: String,
    },
    PdfRotate {
        degrees: i32,
    },
    PdfRedactRegion {
        page: usize,
        x: i32,
        y: i32,
        width: u32,
        height: u32,
        verify_zero_residual: bool,
    },
    PdfFillFormField {
        field_name: String,
        value: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CopilotToolCall {
    ReadDocBlocks {
        tool_call_id: Option<String>,
        start_index: usize,
        end_index: usize,
    },
    ReadHwpOutline {
        tool_call_id: Option<String>,
        max_items: Option<usize>,
        max_bytes: Option<usize>,
    },
    ReadHwpTableRows {
        tool_call_id: Option<String>,
        index: usize,
        control_index: Option<usize>,
        start_row: Option<usize>,
        row_count: Option<usize>,
        cursor: Option<String>,
        max_bytes: Option<usize>,
    },
    ReadHwpFields {
        tool_call_id: Option<String>,
        max_fields: Option<usize>,
    },
    VerifyDocNumbers {
        tool_call_id: Option<String>,
        start_index: Option<usize>,
        end_index: Option<usize>,
        table_index: Option<usize>,
    },
    TraceSheetPrecedents {
        tool_call_id: Option<String>,
        sheet: Option<String>,
        cell: String,
        max_depth: Option<usize>,
    },
    DetectSheetAnomalies {
        tool_call_id: Option<String>,
        sheet: Option<String>,
        range: String,
        key_column: Option<String>,
        method: Option<String>,
    },
    ReadSheetRange {
        tool_call_id: Option<String>,
        sheet: Option<String>,
        range: String,
    },
    FindSheetCells {
        tool_call_id: Option<String>,
        sheet: Option<String>,
        query: String,
    },
    TraceSheetDependencies {
        tool_call_id: Option<String>,
        sheet: Option<String>,
        cell: String,
    },
    SearchPdfPages {
        tool_call_id: Option<String>,
        query: String,
    },
    ReadBaseRecords {
        tool_call_id: Option<String>,
        offset: usize,
        limit: usize,
        query: Option<String>,
    },
    ReadSlides {
        tool_call_id: Option<String>,
        start: usize,
        count: usize,
    },
    McpCall {
        tool_call_id: Option<String>,
        name: String,
        arguments_json: String,
    },
}

impl CopilotToolCall {
    pub fn tool_call_id(&self) -> Option<&str> {
        match self {
            Self::ReadDocBlocks { tool_call_id, .. }
            | Self::ReadHwpOutline { tool_call_id, .. }
            | Self::ReadHwpTableRows { tool_call_id, .. }
            | Self::ReadHwpFields { tool_call_id, .. }
            | Self::VerifyDocNumbers { tool_call_id, .. }
            | Self::TraceSheetPrecedents { tool_call_id, .. }
            | Self::DetectSheetAnomalies { tool_call_id, .. }
            | Self::ReadSheetRange { tool_call_id, .. }
            | Self::FindSheetCells { tool_call_id, .. }
            | Self::TraceSheetDependencies { tool_call_id, .. }
            | Self::SearchPdfPages { tool_call_id, .. }
            | Self::ReadBaseRecords { tool_call_id, .. }
            | Self::ReadSlides { tool_call_id, .. }
            | Self::McpCall { tool_call_id, .. } => tool_call_id.as_deref(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CopilotLocation {
    pub module: String,
    pub label: String,
    pub sheet: Option<String>,
    pub range: Option<String>,
    pub paragraph_index: Option<usize>,
    pub slide_index: Option<usize>,
    pub page: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CopilotRunResponse {
    pub mode: CopilotMode,
    pub reply: String,
    pub reasoning: String,
    pub updated_in_place: bool,
    pub operations: Vec<CopilotOperation>,
    /// 모델이 보냈지만 형식·범위·개수 검사에서 버린 작업 수.
    pub dropped_operations: usize,
    /// 검증에서 버린 연산의 사유 목록(최대 8건).
    pub dropped_reasons: Vec<String>,
    pub locations: Vec<CopilotLocation>,
    pub tool_calls: Vec<CopilotToolCall>,
    pub usage: Option<super::usage::TokenUsage>,
    /// 첫 응답 청크 또는 비스트림 응답 수신까지 걸린 시간(ms, 메타데이터 텔레메트리 전용).
    pub ttft_ms: Option<u64>,
    /// 출력 토큰 상한(`length`/`max_tokens`/`MAX_TOKENS`)으로 응답이 절단되었는지 여부.
    pub truncated: bool,
    /// 원격 비루프백 요청에서 PII 자리표시자 보호가 활성화되었는지 여부.
    pub pii_protected: bool,
    /// 이 요청 동안 자리표시자로 치환된 총 개인정보 건수.
    pub pii_redacted_count: usize,
    /// 이 요청 동안 유형별 치환된 개인정보 건수 요약.
    pub pii_categories: super::pii::PiiSummary,
    /// 비전 미지원 모델이라 이미지 입력을 텍스트 경로로 폴백했는지 여부.
    pub images_dropped: bool,
    /// 편집 모드에서 모델이 손상된 JSON/도구 호출을 출력해 구조화 복구 재시도가 필요한지 여부.
    pub needs_structured_repair: bool,
    /// 구조화 복구 재시도 시 모델에 전달할 구체적 구문 오류 힌트.
    pub repair_hint: Option<String>,
}

pub fn write_str_array(out: &mut String, items: &[String]) {
    out.push('[');
    for (idx, s) in items.iter().enumerate() {
        if idx > 0 {
            out.push(',');
        }
        push_json_str(out, s);
    }
    out.push(']');
}

pub fn write_str_matrix(out: &mut String, rows: &[Vec<String>]) {
    out.push('[');
    for (idx, row) in rows.iter().enumerate() {
        if idx > 0 {
            out.push(',');
        }
        write_str_array(out, row);
    }
    out.push(']');
}

pub fn write_doc_blocks(out: &mut String, blocks: &[DocBlock]) {
    out.push('[');
    for (idx, b) in blocks.iter().enumerate() {
        if idx > 0 {
            out.push(',');
        }
        match b {
            DocBlock::Heading { level, text } => {
                let _ = write!(out, "{{\"heading\":{level},\"text\":");
                push_json_str(out, text);
                out.push('}');
            }
            DocBlock::Paragraph { text } => {
                out.push_str("{\"text\":");
                push_json_str(out, text);
                out.push('}');
            }
            DocBlock::List { kind, items } => {
                out.push_str("{\"list\":");
                push_json_str(out, kind);
                out.push_str(",\"items\":");
                write_str_array(out, items);
                out.push('}');
            }
            DocBlock::Table { rows, header_row } => {
                let _ = write!(out, "{{\"table\":{{\"headerRow\":{header_row},\"rows\":");
                write_str_matrix(out, rows);
                out.push_str("}}");
            }
        }
    }
    out.push(']');
}

pub fn write_slide_element(out: &mut String, el: &SlideElementSpec) {
    out.push_str("{\"kind\":");
    push_json_str(out, &el.kind);
    if let Some(id) = &el.id {
        out.push_str(",\"id\":");
        push_json_str(out, id);
    }
    if let Some(x) = el.x {
        let _ = write!(out, ",\"x\":{x}");
    }
    if let Some(y) = el.y {
        let _ = write!(out, ",\"y\":{y}");
    }
    if let Some(w) = el.w {
        let _ = write!(out, ",\"w\":{w}");
    }
    if let Some(h) = el.h {
        let _ = write!(out, ",\"h\":{h}");
    }
    if let Some(t) = &el.text {
        out.push_str(",\"text\":");
        push_json_str(out, t);
    }
    if let Some(r) = &el.role {
        out.push_str(",\"role\":");
        push_json_str(out, r);
    }
    if let Some(fs) = el.font_size_pt {
        let _ = write!(out, ",\"fontSizePt\":{fs}");
    }
    if let Some(b) = el.bold {
        let _ = write!(out, ",\"bold\":{b}");
    }
    if let Some(it) = el.italic {
        let _ = write!(out, ",\"italic\":{it}");
    }
    if let Some(c) = &el.color {
        out.push_str(",\"color\":");
        push_json_str(out, c);
    }
    if let Some(f) = &el.fill {
        out.push_str(",\"fill\":");
        push_json_str(out, f);
    }
    if let Some(a) = &el.align {
        out.push_str(",\"align\":");
        push_json_str(out, a);
    }
    if let Some(st) = &el.shape_type {
        out.push_str(",\"shapeType\":");
        push_json_str(out, st);
    }
    if let Some(sk) = &el.stroke {
        out.push_str(",\"stroke\":");
        push_json_str(out, sk);
    }
    if let Some(rows) = &el.rows {
        out.push_str(",\"rows\":");
        write_str_matrix(out, rows);
    }
    if let Some(hr) = el.header_row {
        let _ = write!(out, ",\"headerRow\":{hr}");
    }
    if let Some(ct) = &el.chart_type {
        out.push_str(",\"chartType\":");
        push_json_str(out, ct);
    }
    if let Some(title) = &el.title {
        out.push_str(",\"title\":");
        push_json_str(out, title);
    }
    if let Some(cats) = &el.categories {
        out.push_str(",\"categories\":");
        write_str_array(out, cats);
    }
    if let Some(series) = &el.series {
        out.push_str(",\"series\":[");
        for (i, s) in series.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            out.push_str("{\"name\":");
            push_json_str(out, &s.name);
            out.push_str(",\"values\":[");
            for (vi, val) in s.values.iter().enumerate() {
                if vi > 0 {
                    out.push(',');
                }
                out.push_str(val);
            }
            out.push(']');
            if let Some(c) = &s.color {
                out.push_str(",\"color\":");
                push_json_str(out, c);
            }
            out.push('}');
        }
        out.push(']');
    }
    if let Some(mime) = &el.mime {
        out.push_str(",\"mime\":");
        push_json_str(out, mime);
    }
    if let Some(data) = &el.data {
        out.push_str(",\"data\":");
        push_json_str(out, data);
    }
    if let Some(alt) = &el.alt {
        out.push_str(",\"alt\":");
        push_json_str(out, alt);
    }
    out.push('}');
}

fn push_opt_tool_call_id(out: &mut String, id: Option<&str>) {
    if let Some(val) = id.filter(|s| !s.is_empty()) {
        out.push_str(",\"id\":");
        push_json_str(out, val);
    }
}

pub fn write_tool_call_json(out: &mut String, tc: &CopilotToolCall) {
    match tc {
        CopilotToolCall::ReadDocBlocks {
            tool_call_id,
            start_index,
            end_index,
        } => {
            let _ = write!(
                out,
                "{{\"name\":\"read_doc_blocks\",\"startIndex\":{start_index},\"endIndex\":{end_index}"
            );
            push_opt_tool_call_id(out, tool_call_id.as_deref());
            out.push('}');
        }
        CopilotToolCall::ReadHwpOutline {
            tool_call_id,
            max_items,
            max_bytes,
        } => {
            out.push_str("{\"name\":\"read_hwp_outline\"");
            push_opt_tool_call_id(out, tool_call_id.as_deref());
            if let Some(v) = max_items {
                let _ = write!(out, ",\"maxItems\":{v}");
            }
            if let Some(v) = max_bytes {
                let _ = write!(out, ",\"maxBytes\":{v}");
            }
            out.push('}');
        }
        CopilotToolCall::ReadHwpTableRows {
            tool_call_id,
            index,
            control_index,
            start_row,
            row_count,
            cursor,
            max_bytes,
        } => {
            let _ = write!(out, "{{\"name\":\"read_hwp_table_rows\",\"index\":{index}");
            push_opt_tool_call_id(out, tool_call_id.as_deref());
            if let Some(v) = control_index {
                let _ = write!(out, ",\"controlIndex\":{v}");
            }
            if let Some(v) = start_row {
                let _ = write!(out, ",\"startRow\":{v}");
            }
            if let Some(v) = row_count {
                let _ = write!(out, ",\"rowCount\":{v}");
            }
            if let Some(c) = cursor {
                out.push_str(",\"cursor\":");
                push_json_str(out, c);
            }
            if let Some(v) = max_bytes {
                let _ = write!(out, ",\"maxBytes\":{v}");
            }
            out.push('}');
        }
        CopilotToolCall::ReadHwpFields {
            tool_call_id,
            max_fields,
        } => {
            out.push_str("{\"name\":\"read_hwp_fields\"");
            push_opt_tool_call_id(out, tool_call_id.as_deref());
            if let Some(v) = max_fields {
                let _ = write!(out, ",\"maxFields\":{v}");
            }
            out.push('}');
        }
        CopilotToolCall::VerifyDocNumbers {
            tool_call_id,
            start_index,
            end_index,
            table_index,
        } => {
            out.push_str("{\"name\":\"verify_doc_numbers\"");
            push_opt_tool_call_id(out, tool_call_id.as_deref());
            if let Some(v) = start_index {
                let _ = write!(out, ",\"startIndex\":{v}");
            }
            if let Some(v) = end_index {
                let _ = write!(out, ",\"endIndex\":{v}");
            }
            if let Some(v) = table_index {
                let _ = write!(out, ",\"tableIndex\":{v}");
            }
            out.push('}');
        }
        CopilotToolCall::TraceSheetPrecedents {
            tool_call_id,
            sheet,
            cell,
            max_depth,
        } => {
            out.push_str("{\"name\":\"trace_sheet_precedents\",\"cell\":");
            push_json_str(out, cell);
            push_opt_tool_call_id(out, tool_call_id.as_deref());
            if let Some(s) = sheet {
                out.push_str(",\"sheet\":");
                push_json_str(out, s);
            }
            if let Some(d) = max_depth {
                let _ = write!(out, ",\"maxDepth\":{d}");
            }
            out.push('}');
        }
        CopilotToolCall::DetectSheetAnomalies {
            tool_call_id,
            sheet,
            range,
            key_column,
            method,
        } => {
            out.push_str("{\"name\":\"detect_sheet_anomalies\",\"range\":");
            push_json_str(out, range);
            push_opt_tool_call_id(out, tool_call_id.as_deref());
            if let Some(s) = sheet {
                out.push_str(",\"sheet\":");
                push_json_str(out, s);
            }
            if let Some(k) = key_column {
                out.push_str(",\"keyColumn\":");
                push_json_str(out, k);
            }
            if let Some(m) = method {
                out.push_str(",\"method\":");
                push_json_str(out, m);
            }
            out.push('}');
        }
        CopilotToolCall::ReadSheetRange {
            tool_call_id,
            sheet,
            range,
        } => {
            out.push_str("{\"name\":\"read_sheet_range\",\"range\":");
            push_json_str(out, range);
            push_opt_tool_call_id(out, tool_call_id.as_deref());
            if let Some(s) = sheet {
                out.push_str(",\"sheet\":");
                push_json_str(out, s);
            }
            out.push('}');
        }
        CopilotToolCall::FindSheetCells {
            tool_call_id,
            sheet,
            query,
        } => {
            out.push_str("{\"name\":\"find_sheet_cells\",\"query\":");
            push_json_str(out, query);
            push_opt_tool_call_id(out, tool_call_id.as_deref());
            if let Some(s) = sheet {
                out.push_str(",\"sheet\":");
                push_json_str(out, s);
            }
            out.push('}');
        }
        CopilotToolCall::TraceSheetDependencies {
            tool_call_id,
            sheet,
            cell,
        } => {
            out.push_str("{\"name\":\"trace_sheet_dependencies\",\"cell\":");
            push_json_str(out, cell);
            push_opt_tool_call_id(out, tool_call_id.as_deref());
            if let Some(s) = sheet {
                out.push_str(",\"sheet\":");
                push_json_str(out, s);
            }
            out.push('}');
        }
        CopilotToolCall::SearchPdfPages {
            tool_call_id,
            query,
        } => {
            out.push_str("{\"name\":\"search_pdf_pages\",\"query\":");
            push_json_str(out, query);
            push_opt_tool_call_id(out, tool_call_id.as_deref());
            out.push('}');
        }
        CopilotToolCall::ReadBaseRecords {
            tool_call_id,
            offset,
            limit,
            query,
        } => {
            let _ = write!(
                out,
                "{{\"name\":\"read_base_records\",\"offset\":{offset},\"limit\":{limit}"
            );
            push_opt_tool_call_id(out, tool_call_id.as_deref());
            if let Some(q) = query {
                out.push_str(",\"query\":");
                push_json_str(out, q);
            }
            out.push('}');
        }
        CopilotToolCall::ReadSlides {
            tool_call_id,
            start,
            count,
        } => {
            let _ = write!(
                out,
                "{{\"name\":\"read_slides\",\"start\":{start},\"count\":{count}"
            );
            push_opt_tool_call_id(out, tool_call_id.as_deref());
            out.push('}');
        }
        CopilotToolCall::McpCall {
            tool_call_id,
            name,
            arguments_json,
        } => {
            out.push_str("{\"name\":");
            push_json_str(out, name);
            push_opt_tool_call_id(out, tool_call_id.as_deref());
            out.push_str(",\"arguments\":");
            out.push_str(arguments_json);
            out.push('}');
        }
    }
}
