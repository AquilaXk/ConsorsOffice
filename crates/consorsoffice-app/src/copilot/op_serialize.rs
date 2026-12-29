//! 코파일럿 응답 연산·위치·읽기 도구의 단일 패스 JSON 직렬화기.

use std::fmt::Write as _;

use super::op_types::{
    write_doc_blocks, write_slide_element, write_str_array, write_tool_call_json, CopilotLocation,
    CopilotOperation, CopilotRunResponse,
};
use super::types::push_json_str;

pub fn serialize_run_response(resp: &CopilotRunResponse) -> String {
    let mut out = String::with_capacity(512 + resp.reply.len());
    out.push_str("{\"status\":\"ok\",\"mode\":");
    push_json_str(&mut out, resp.mode.as_str());
    out.push_str(",\"reply\":");
    push_json_str(&mut out, &resp.reply);
    out.push_str(",\"reasoning\":");
    push_json_str(&mut out, &resp.reasoning);
    let _ = write!(
        out,
        ",\"updatedInPlace\":{},\"droppedOperations\":{}",
        resp.updated_in_place, resp.dropped_operations
    );
    if !resp.dropped_reasons.is_empty() {
        out.push_str(",\"droppedReasons\":");
        write_str_array(&mut out, &resp.dropped_reasons);
    }
    out.push_str(",\"operations\":[");
    for (idx, op) in resp.operations.iter().enumerate() {
        if idx > 0 {
            out.push(',');
        }
        write_operation_json(&mut out, op);
    }
    out.push_str("],\"locations\":[");
    for (idx, loc) in resp.locations.iter().enumerate() {
        if idx > 0 {
            out.push(',');
        }
        write_location_json(&mut out, loc);
    }
    if !resp.tool_calls.is_empty() {
        out.push_str("],\"toolCalls\":[");
        for (idx, tc) in resp.tool_calls.iter().enumerate() {
            if idx > 0 {
                out.push(',');
            }
            write_tool_call_json(&mut out, tc);
        }
    }
    out.push(']');
    if let Some(usage) = resp.usage {
        super::usage::write_usage_json_field(&mut out, usage);
    }
    if let Some(ttft_ms) = resp.ttft_ms {
        let _ = write!(out, ",\"ttftMs\":{ttft_ms}");
    }
    if resp.truncated {
        out.push_str(",\"truncated\":true");
    }
    let _ = write!(
        out,
        ",\"piiProtected\":{},\"piiRedactedCount\":{},\"piiCategories\":",
        resp.pii_protected, resp.pii_redacted_count
    );
    resp.pii_categories.write_json_object(&mut out);
    if resp.images_dropped {
        out.push_str(",\"imagesDropped\":true");
    }
    if resp.needs_structured_repair {
        out.push_str(",\"needsStructuredRepair\":true");
    }
    if let Some(hint) = &resp.repair_hint {
        out.push_str(",\"repairHint\":");
        push_json_str(&mut out, hint);
    }
    out.push('}');
    out
}

fn write_kv_pairs(out: &mut String, pairs: &[(String, String)]) {
    out.push('{');
    for (idx, (k, v)) in pairs.iter().enumerate() {
        if idx > 0 {
            out.push(',');
        }
        push_json_str(out, k);
        out.push(':');
        push_json_str(out, v);
    }
    out.push('}');
}

fn write_doc_char_format_json(out: &mut String, format: &super::op_types::DocCharFormat) {
    out.push('{');
    let mut first = true;
    macro_rules! field {
        ($key:literal, $val:expr) => {{
            if $val {
                if !first {
                    out.push(',');
                }
                first = false;
                out.push_str(concat!("\"", $key, "\":"));
            }
        }};
    }
    macro_rules! bool_field {
        ($key:literal, $field:expr) => {
            if let Some(v) = $field {
                field!($key, true);
                let _ = write!(out, "{v}");
            }
        };
    }
    macro_rules! num_field {
        ($key:literal, $field:expr) => {
            if let Some(v) = $field {
                field!($key, true);
                let _ = write!(out, "{v}");
            }
        };
    }
    macro_rules! str_field {
        ($key:literal, $field:expr) => {
            if let Some(v) = &$field {
                field!($key, true);
                push_json_str(out, v);
            }
        };
    }
    bool_field!("bold", format.bold);
    bool_field!("italic", format.italic);
    bool_field!("underline", format.underline);
    bool_field!("strikethrough", format.strikethrough);
    num_field!("fontSize", format.font_size);
    str_field!("fontName", format.font_name);
    str_field!("textColor", format.text_color);
    str_field!("shadeColor", format.shade_color);
    str_field!("underlineType", format.underline_type);
    str_field!("underlineColor", format.underline_color);
    str_field!("strikeColor", format.strike_color);
    bool_field!("superscript", format.superscript);
    bool_field!("subscript", format.subscript);
    bool_field!("kerning", format.kerning);
    bool_field!("emboss", format.emboss);
    bool_field!("engrave", format.engrave);
    num_field!("outlineType", format.outline_type);
    num_field!("shadowType", format.shadow_type);
    str_field!("shadowColor", format.shadow_color);
    num_field!("shadowOffsetX", format.shadow_offset_x);
    num_field!("shadowOffsetY", format.shadow_offset_y);
    num_field!("emphasisDot", format.emphasis_dot);
    num_field!("underlineShape", format.underline_shape);
    num_field!("strikeShape", format.strike_shape);
    let _ = first;
    out.push('}');
}

fn write_doc_para_format_json(out: &mut String, format: &super::op_types::DocParaFormat) {
    out.push('{');
    let mut first = true;
    macro_rules! sep {
        () => {
            if !first {
                out.push(',');
            }
            first = false;
        };
    }
    macro_rules! str_field {
        ($key:literal, $field:expr) => {
            if let Some(v) = &$field {
                sep!();
                out.push_str(concat!("\"", $key, "\":"));
                push_json_str(out, v);
            }
        };
    }
    macro_rules! num_field {
        ($key:literal, $field:expr) => {
            if let Some(v) = $field {
                sep!();
                out.push_str(concat!("\"", $key, "\":"));
                let _ = write!(out, "{v}");
            }
        };
    }
    macro_rules! bool_field {
        ($key:literal, $field:expr) => {
            if let Some(v) = $field {
                sep!();
                out.push_str(concat!("\"", $key, "\":"));
                let _ = write!(out, "{v}");
            }
        };
    }
    str_field!("alignment", format.alignment);
    num_field!("lineSpacing", format.line_spacing);
    str_field!("lineSpacingType", format.line_spacing_type);
    num_field!("indent", format.indent);
    num_field!("marginLeft", format.margin_left);
    num_field!("marginRight", format.margin_right);
    num_field!("spacingBefore", format.spacing_before);
    num_field!("spacingAfter", format.spacing_after);
    str_field!("headType", format.head_type);
    num_field!("paraLevel", format.para_level);
    num_field!("numberingId", format.numbering_id);
    bool_field!("widowOrphan", format.widow_orphan);
    bool_field!("keepWithNext", format.keep_with_next);
    bool_field!("keepLines", format.keep_lines);
    bool_field!("pageBreakBefore", format.page_break_before);
    num_field!("verticalAlign", format.vertical_align);
    let _ = first;
    out.push('}');
}

fn write_doc_table_json(out: &mut String, op: &super::op_types::DocTableOperation) {
    out.push_str("{\"kind\":\"doc.table\",\"action\":");
    push_json_str(out, &op.action);
    let _ = write!(out, ",\"index\":{}", op.index);
    if let Some(v) = op.control_index {
        let _ = write!(out, ",\"controlIndex\":{v}");
    }
    if let Some(v) = op.row {
        let _ = write!(out, ",\"row\":{v}");
    }
    if let Some(v) = op.col {
        let _ = write!(out, ",\"col\":{v}");
    }
    if let Some(v) = op.cell_index {
        let _ = write!(out, ",\"cellIndex\":{v}");
    }
    if let Some(v) = op.rows {
        let _ = write!(out, ",\"rows\":{v}");
    }
    if let Some(v) = op.cols {
        let _ = write!(out, ",\"cols\":{v}");
    }
    if let Some(cells) = &op.cells {
        out.push_str(",\"cells\":[");
        for (r_idx, row) in cells.iter().enumerate() {
            if r_idx > 0 {
                out.push(',');
            }
            out.push('[');
            for (c_idx, cell) in row.iter().enumerate() {
                if c_idx > 0 {
                    out.push(',');
                }
                push_json_str(out, cell);
            }
            out.push(']');
        }
        out.push(']');
    }
    if let Some(text) = &op.text {
        out.push_str(",\"text\":");
        push_json_str(out, text);
    }
    if let Some(paragraphs) = &op.paragraphs {
        out.push_str(",\"paragraphs\":");
        write_str_array(out, paragraphs);
    }
    if let Some(v) = op.header_row {
        let _ = write!(out, ",\"headerRow\":{v}");
    }
    if let Some(v) = op.inline {
        let _ = write!(out, ",\"inline\":{v}");
    }
    if let Some(v) = op.below {
        let _ = write!(out, ",\"below\":{v}");
    }
    if let Some(v) = op.right {
        let _ = write!(out, ",\"right\":{v}");
    }
    if let Some(v) = op.start_row {
        let _ = write!(out, ",\"startRow\":{v}");
    }
    if let Some(v) = op.start_col {
        let _ = write!(out, ",\"startCol\":{v}");
    }
    if let Some(v) = op.end_row {
        let _ = write!(out, ",\"endRow\":{v}");
    }
    if let Some(v) = op.end_col {
        let _ = write!(out, ",\"endCol\":{v}");
    }
    if let Some(format) = &op.format {
        out.push_str(",\"format\":");
        write_doc_char_format_json(out, format);
    }
    if let Some(format) = &op.paragraph_format {
        out.push_str(",\"paragraphFormat\":");
        write_doc_para_format_json(out, format);
    }
    out.push('}');
}

pub fn write_operation_json(out: &mut String, op: &CopilotOperation) {
    match op {
        CopilotOperation::SheetWrite { .. }
        | CopilotOperation::SheetFormat { .. }
        | CopilotOperation::SheetSortFilter { .. } => write_sheet_cells_operation_json(out, op),
        CopilotOperation::SheetChart { .. }
        | CopilotOperation::SheetTable { .. }
        | CopilotOperation::SheetPivot { .. }
        | CopilotOperation::SheetCondFormat { .. }
        | CopilotOperation::SheetStructure { .. }
        | CopilotOperation::SheetNote { .. }
        | CopilotOperation::SheetApplyRangeFormula { .. }
        | CopilotOperation::SheetNormalizeColumn { .. }
        | CopilotOperation::SheetUnmergeFill { .. }
        | CopilotOperation::SheetMergeBySchema { .. }
        | CopilotOperation::SheetAddSheet { .. }
        | CopilotOperation::SheetDeleteSheet { .. }
        | CopilotOperation::SheetRenameSheet { .. }
        | CopilotOperation::SheetDefineNamedRange { .. }
        | CopilotOperation::SheetSetValidation { .. } => write_sheet_layout_operation_json(out, op),
        CopilotOperation::DocAppend { .. }
        | CopilotOperation::DocReplaceParagraphs { .. }
        | CopilotOperation::DocReplaceSpan { .. }
        | CopilotOperation::DocSuggestRedline { .. }
        | CopilotOperation::DocAddComment { .. }
        | CopilotOperation::DocReplaceRange { .. }
        | CopilotOperation::DocFormatSpan { .. }
        | CopilotOperation::DocFormatParagraph { .. }
        | CopilotOperation::DocTable(_)
        | CopilotOperation::DocTablePatchRows { .. }
        | CopilotOperation::HwpFillTemplateFields { .. }
        | CopilotOperation::DocUpdateHeaderFooter { .. }
        | CopilotOperation::DocAddFootnote { .. }
        | CopilotOperation::DocScrubPii => write_doc_operation_json(out, op),
        CopilotOperation::SlideAdd { .. }
        | CopilotOperation::SlideUpdate { .. }
        | CopilotOperation::SlideAddElement { .. }
        | CopilotOperation::SlideDelete { .. }
        | CopilotOperation::SlideReorder { .. }
        | CopilotOperation::SlideUpdateElement { .. }
        | CopilotOperation::SlideDeleteElement { .. }
        | CopilotOperation::SlideUpdateTableCell { .. }
        | CopilotOperation::SlideSetThemeBackground { .. } => write_slide_operation_json(out, op),
        CopilotOperation::BaseAddField { .. }
        | CopilotOperation::BaseAddRecords { .. }
        | CopilotOperation::BaseUpdateRecords { .. }
        | CopilotOperation::BaseDeleteRecords { .. }
        | CopilotOperation::BaseSetView { .. } => write_base_operation_json(out, op),
        CopilotOperation::BoardAddGraph { .. }
        | CopilotOperation::BoardUpdateNode { .. }
        | CopilotOperation::BoardDeleteNode { .. } => write_board_operation_json(out, op),
        CopilotOperation::PdfMarkup { .. }
        | CopilotOperation::PdfStamp { .. }
        | CopilotOperation::PdfWatermark { .. }
        | CopilotOperation::PdfRotate { .. }
        | CopilotOperation::PdfRedactRegion { .. }
        | CopilotOperation::PdfFillFormField { .. } => write_pdf_operation_json(out, op),
    }
}

fn write_sheet_cells_operation_json(out: &mut String, op: &CopilotOperation) {
    match op {
        CopilotOperation::SheetWrite {
            sheet,
            range,
            cells,
        } => {
            out.push_str("{\"kind\":\"sheet.write\",\"sheet\":");
            push_json_str(out, sheet);
            out.push_str(",\"range\":");
            push_json_str(out, range);
            out.push_str(",\"cells\":[");
            for (idx, c) in cells.iter().enumerate() {
                if idx > 0 {
                    out.push(',');
                }
                out.push_str("{\"coord\":");
                push_json_str(out, &c.coord);
                out.push_str(",\"raw\":");
                push_json_str(out, &c.raw);
                if let Some(fmt) = &c.num_fmt {
                    out.push_str(",\"numFmt\":");
                    push_json_str(out, fmt);
                }
                if let Some(bold) = c.bold {
                    let _ = write!(out, ",\"bold\":{bold}");
                }
                if let Some(fill) = &c.fill {
                    out.push_str(",\"fill\":");
                    push_json_str(out, fill);
                }
                if let Some(color) = &c.color {
                    out.push_str(",\"color\":");
                    push_json_str(out, color);
                }
                out.push('}');
            }
            out.push_str("]}");
        }
        CopilotOperation::SheetFormat {
            sheet,
            range,
            fill,
            color,
            bold,
            num_fmt,
        } => {
            out.push_str("{\"kind\":\"sheet.format\",\"sheet\":");
            push_json_str(out, sheet);
            out.push_str(",\"range\":");
            push_json_str(out, range);
            if let Some(f) = fill {
                out.push_str(",\"fill\":");
                push_json_str(out, f);
            }
            if let Some(c) = color {
                out.push_str(",\"color\":");
                push_json_str(out, c);
            }
            if let Some(b) = bold {
                let _ = write!(out, ",\"bold\":{b}");
            }
            if let Some(fmt) = num_fmt {
                out.push_str(",\"numFmt\":");
                push_json_str(out, fmt);
            }
            out.push('}');
        }
        CopilotOperation::SheetSortFilter {
            sheet,
            action,
            range,
            col_offset,
            ascending,
            query,
        } => {
            out.push_str("{\"kind\":\"sheet.sort_filter\",\"sheet\":");
            push_json_str(out, sheet);
            out.push_str(",\"action\":");
            push_json_str(out, action);
            out.push_str(",\"range\":");
            push_json_str(out, range);
            if let Some(co) = col_offset {
                let _ = write!(out, ",\"colOffset\":{co}");
            }
            if let Some(asc) = ascending {
                let _ = write!(out, ",\"ascending\":{asc}");
            }
            if let Some(q) = query {
                out.push_str(",\"query\":");
                push_json_str(out, q);
            }
            out.push('}');
        }
        _ => {}
    }
}

fn write_sheet_layout_operation_json(out: &mut String, op: &CopilotOperation) {
    match op {
        CopilotOperation::SheetChart {
            sheet,
            chart_type,
            data_range,
            title,
            legend,
            switch_row_col,
            width,
            height,
        } => {
            out.push_str("{\"kind\":\"sheet.chart\",\"sheet\":");
            push_json_str(out, sheet);
            let _ = write!(
                out,
                ",\"chartType\":\"{}\",\"dataRange\":",
                chart_type.as_str()
            );
            push_json_str(out, data_range);
            out.push_str(",\"title\":");
            push_json_str(out, title);
            let _ = write!(
                out,
                ",\"legend\":\"{}\",\"switchRowCol\":{switch_row_col}",
                legend.as_str()
            );
            if let Some(w) = width {
                let _ = write!(out, ",\"width\":{w}");
            }
            if let Some(h) = height {
                let _ = write!(out, ",\"height\":{h}");
            }
            out.push('}');
        }
        CopilotOperation::SheetTable {
            sheet,
            action,
            range,
            table_name,
            style,
            total_row,
        } => {
            out.push_str("{\"kind\":\"sheet.table\",\"sheet\":");
            push_json_str(out, sheet);
            out.push_str(",\"action\":");
            push_json_str(out, action);
            if let Some(r) = range {
                out.push_str(",\"range\":");
                push_json_str(out, r);
            }
            if let Some(tn) = table_name {
                out.push_str(",\"tableName\":");
                push_json_str(out, tn);
            }
            if let Some(st) = style {
                out.push_str(",\"style\":");
                push_json_str(out, st);
            }
            if let Some(tr) = total_row {
                let _ = write!(out, ",\"totalRow\":{tr}");
            }
            out.push('}');
        }
        CopilotOperation::SheetPivot {
            sheet,
            source_range,
            dest_sheet,
            dest_cell,
            row_field,
            col_field,
            value_field,
            agg,
        } => {
            out.push_str("{\"kind\":\"sheet.pivot\",\"sheet\":");
            push_json_str(out, sheet);
            out.push_str(",\"sourceRange\":");
            push_json_str(out, source_range);
            if let Some(ds) = dest_sheet {
                out.push_str(",\"destSheet\":");
                push_json_str(out, ds);
            }
            out.push_str(",\"destCell\":");
            push_json_str(out, dest_cell);
            out.push_str(",\"rowField\":");
            push_json_str(out, row_field);
            if let Some(cf) = col_field {
                out.push_str(",\"colField\":");
                push_json_str(out, cf);
            }
            out.push_str(",\"valueField\":");
            push_json_str(out, value_field);
            out.push_str(",\"agg\":");
            push_json_str(out, agg);
            out.push('}');
        }
        CopilotOperation::SheetCondFormat {
            sheet,
            range,
            preset,
            value1,
            value2,
            fill,
            color,
        } => {
            out.push_str("{\"kind\":\"sheet.cond_format\",\"sheet\":");
            push_json_str(out, sheet);
            out.push_str(",\"range\":");
            push_json_str(out, range);
            out.push_str(",\"preset\":");
            push_json_str(out, preset);
            if let Some(v1) = value1 {
                out.push_str(",\"value1\":");
                push_json_str(out, v1);
            }
            if let Some(v2) = value2 {
                out.push_str(",\"value2\":");
                push_json_str(out, v2);
            }
            if let Some(f) = fill {
                out.push_str(",\"fill\":");
                push_json_str(out, f);
            }
            if let Some(c) = color {
                out.push_str(",\"color\":");
                push_json_str(out, c);
            }
            out.push('}');
        }
        CopilotOperation::SheetStructure {
            sheet,
            action,
            index,
            count,
            freeze_cols,
        } => {
            out.push_str("{\"kind\":\"sheet.structure\",\"sheet\":");
            push_json_str(out, sheet);
            out.push_str(",\"action\":");
            push_json_str(out, action);
            let _ = write!(out, ",\"index\":{index},\"count\":{count}");
            if let Some(cols) = freeze_cols {
                let _ = write!(out, ",\"freezeCols\":{cols}");
            }
            out.push('}');
        }
        CopilotOperation::SheetNote { sheet, coord, text } => {
            out.push_str("{\"kind\":\"sheet.note\",\"sheet\":");
            push_json_str(out, sheet);
            out.push_str(",\"coord\":");
            push_json_str(out, coord);
            out.push_str(",\"text\":");
            push_json_str(out, text);
            out.push('}');
        }
        CopilotOperation::SheetApplyRangeFormula {
            sheet,
            range,
            formula,
            visible_rows_only,
            compare_column,
        } => {
            out.push_str("{\"kind\":\"sheet.apply_range_formula\",\"sheet\":");
            push_json_str(out, sheet);
            out.push_str(",\"range\":");
            push_json_str(out, range);
            out.push_str(",\"formula\":");
            push_json_str(out, formula);
            if let Some(vis) = visible_rows_only {
                let _ = write!(out, ",\"visibleRowsOnly\":{vis}");
            }
            if let Some(col) = compare_column {
                out.push_str(",\"compareColumn\":");
                push_json_str(out, col);
            }
            out.push('}');
        }
        CopilotOperation::SheetNormalizeColumn {
            sheet,
            range,
            normalizer,
            locale,
            target_unit,
            visible_rows_only,
            compare_column,
        } => {
            out.push_str("{\"kind\":\"sheet.normalize_column\",\"sheet\":");
            push_json_str(out, sheet);
            out.push_str(",\"range\":");
            push_json_str(out, range);
            out.push_str(",\"normalizer\":");
            push_json_str(out, normalizer);
            if let Some(loc) = locale {
                out.push_str(",\"locale\":");
                push_json_str(out, loc);
            }
            if let Some(unit) = target_unit {
                out.push_str(",\"targetUnit\":");
                push_json_str(out, unit);
            }
            if let Some(vis) = visible_rows_only {
                let _ = write!(out, ",\"visibleRowsOnly\":{vis}");
            }
            if let Some(col) = compare_column {
                out.push_str(",\"compareColumn\":");
                push_json_str(out, col);
            }
            out.push('}');
        }
        CopilotOperation::SheetUnmergeFill { sheet, range } => {
            out.push_str("{\"kind\":\"sheet.unmerge_fill\",\"sheet\":");
            push_json_str(out, sheet);
            out.push_str(",\"range\":");
            push_json_str(out, range);
            out.push('}');
        }
        CopilotOperation::SheetMergeBySchema {
            source_sheets,
            target_sheet,
            header_aliases,
            deduplicate_by,
            include_source_col,
        } => {
            out.push_str("{\"kind\":\"sheet.merge_by_schema\",\"sourceSheets\":");
            write_str_array(out, source_sheets);
            out.push_str(",\"targetSheet\":");
            push_json_str(out, target_sheet);
            if !header_aliases.is_empty() {
                out.push_str(",\"headerAliases\":{");
                for (idx, (canon, aliases)) in header_aliases.iter().enumerate() {
                    if idx > 0 {
                        out.push(',');
                    }
                    push_json_str(out, canon);
                    out.push(':');
                    write_str_array(out, aliases);
                }
                out.push('}');
            }
            if let Some(dedup) = deduplicate_by {
                out.push_str(",\"deduplicateBy\":");
                push_json_str(out, dedup);
            }
            if *include_source_col {
                out.push_str(",\"includeSourceCol\":true");
            }
            out.push('}');
        }
        CopilotOperation::SheetAddSheet { name } => {
            out.push_str("{\"kind\":\"sheet.add_sheet\",\"name\":");
            push_json_str(out, name);
            out.push('}');
        }
        CopilotOperation::SheetDeleteSheet { sheet } => {
            out.push_str("{\"kind\":\"sheet.delete_sheet\",\"sheet\":");
            push_json_str(out, sheet);
            out.push('}');
        }
        CopilotOperation::SheetRenameSheet { sheet, new_name } => {
            out.push_str("{\"kind\":\"sheet.rename_sheet\",\"sheet\":");
            push_json_str(out, sheet);
            out.push_str(",\"newName\":");
            push_json_str(out, new_name);
            out.push('}');
        }
        CopilotOperation::SheetDefineNamedRange { name, sheet, range } => {
            out.push_str("{\"kind\":\"sheet.define_named_range\",\"name\":");
            push_json_str(out, name);
            out.push_str(",\"sheet\":");
            push_json_str(out, sheet);
            out.push_str(",\"range\":");
            push_json_str(out, range);
            out.push('}');
        }
        CopilotOperation::SheetSetValidation {
            sheet,
            range,
            validation_type,
            values,
            min,
            max,
        } => {
            out.push_str("{\"kind\":\"sheet.set_validation\",\"sheet\":");
            push_json_str(out, sheet);
            out.push_str(",\"range\":");
            push_json_str(out, range);
            out.push_str(",\"validationType\":");
            push_json_str(out, validation_type);
            if !values.is_empty() {
                out.push_str(",\"values\":");
                write_str_array(out, values);
            }
            if let Some(mn) = min {
                out.push_str(",\"min\":");
                push_json_str(out, mn);
            }
            if let Some(mx) = max {
                out.push_str(",\"max\":");
                push_json_str(out, mx);
            }
            out.push('}');
        }
        _ => {}
    }
}

fn write_doc_operation_json(out: &mut String, op: &CopilotOperation) {
    match op {
        CopilotOperation::DocAppend { blocks } => {
            out.push_str("{\"kind\":\"doc.append\",\"blocks\":");
            write_doc_blocks(out, blocks);
            out.push('}');
        }
        CopilotOperation::DocReplaceParagraphs { replacements } => {
            out.push_str("{\"kind\":\"doc.replace_paragraphs\",\"replacements\":[");
            for (idx, r) in replacements.iter().enumerate() {
                if idx > 0 {
                    out.push(',');
                }
                let _ = write!(out, "{{\"index\":{},\"text\":", r.index);
                push_json_str(out, &r.text);
                out.push('}');
            }
            out.push_str("]}");
        }
        CopilotOperation::DocReplaceSpan {
            index,
            search,
            replace,
        } => {
            let _ = write!(
                out,
                "{{\"kind\":\"doc.replace_span\",\"index\":{index},\"search\":"
            );
            push_json_str(out, search);
            out.push_str(",\"replace\":");
            push_json_str(out, replace);
            out.push('}');
        }
        CopilotOperation::DocSuggestRedline {
            paragraph_index,
            target_span,
            replacement,
            rationale_comment,
            author,
        } => {
            let _ = write!(
                out,
                "{{\"kind\":\"doc.suggest_redline\",\"paragraphIndex\":{paragraph_index},\"targetSpan\":"
            );
            push_json_str(out, target_span);
            out.push_str(",\"replacement\":");
            push_json_str(out, replacement);
            if let Some(comment) = rationale_comment {
                out.push_str(",\"rationaleComment\":");
                push_json_str(out, comment);
            }
            if let Some(who) = author {
                out.push_str(",\"author\":");
                push_json_str(out, who);
            }
            out.push('}');
        }
        CopilotOperation::DocAddComment {
            paragraph_index,
            target_span,
            text,
            author,
        } => {
            let _ = write!(
                out,
                "{{\"kind\":\"doc.add_comment\",\"paragraphIndex\":{paragraph_index},\"targetSpan\":"
            );
            push_json_str(out, target_span);
            out.push_str(",\"text\":");
            push_json_str(out, text);
            if let Some(who) = author {
                out.push_str(",\"author\":");
                push_json_str(out, who);
            }
            out.push('}');
        }
        CopilotOperation::DocReplaceRange {
            start_index,
            end_index,
            blocks,
        } => {
            out.push_str("{\"kind\":\"doc.replace_paragraphs\"");
            if let Some(s) = start_index {
                let _ = write!(out, ",\"startIndex\":{s}");
            }
            if let Some(e) = end_index {
                let _ = write!(out, ",\"endIndex\":{e}");
            }
            out.push_str(",\"blocks\":");
            write_doc_blocks(out, blocks);
            out.push('}');
        }
        CopilotOperation::DocFormatSpan {
            index,
            search,
            occurrence,
            start,
            end,
            format,
        } => {
            let _ = write!(out, "{{\"kind\":\"doc.format_span\",\"index\":{index}");
            if let Some(search) = search {
                out.push_str(",\"search\":");
                push_json_str(out, search);
                if let Some(occurrence) = occurrence {
                    let _ = write!(out, ",\"occurrence\":{occurrence}");
                }
            }
            if let Some(start) = start {
                let _ = write!(out, ",\"start\":{start}");
            }
            if let Some(end) = end {
                let _ = write!(out, ",\"end\":{end}");
            }
            out.push_str(",\"format\":");
            write_doc_char_format_json(out, format);
            out.push('}');
        }
        CopilotOperation::DocFormatParagraph { index, format } => {
            let _ = write!(
                out,
                "{{\"kind\":\"doc.format_paragraph\",\"index\":{index},\"format\":"
            );
            write_doc_para_format_json(out, format);
            out.push('}');
        }
        CopilotOperation::DocTable(op) => write_doc_table_json(out, op),
        CopilotOperation::DocTablePatchRows {
            index,
            control_index,
            start_row,
            rows,
            preserve_layout,
        } => {
            let _ = write!(out, "{{\"kind\":\"doc.table_patch_rows\",\"index\":{index}");
            if let Some(ci) = control_index {
                let _ = write!(out, ",\"controlIndex\":{ci}");
            }
            let _ = write!(out, ",\"startRow\":{start_row},\"rows\":");
            super::op_types::write_str_matrix(out, rows);
            let _ = write!(out, ",\"preserveLayout\":{preserve_layout}}}");
        }
        CopilotOperation::HwpFillTemplateFields { fields } => {
            out.push_str("{\"kind\":\"hwp.fill_template_fields\",\"fields\":");
            write_kv_pairs(out, fields);
            out.push('}');
        }
        CopilotOperation::DocUpdateHeaderFooter { part, text } => {
            out.push_str("{\"kind\":\"doc.update_header_footer\",\"part\":");
            push_json_str(out, part);
            out.push_str(",\"text\":");
            push_json_str(out, text);
            out.push('}');
        }
        CopilotOperation::DocAddFootnote {
            paragraph_index,
            text,
        } => {
            let _ = write!(
                out,
                "{{\"kind\":\"doc.add_footnote\",\"paragraphIndex\":{paragraph_index},\"text\":"
            );
            push_json_str(out, text);
            out.push('}');
        }
        CopilotOperation::DocScrubPii => {
            out.push_str("{\"kind\":\"doc.scrub_pii\"}");
        }
        _ => {}
    }
}

fn write_slide_operation_json(out: &mut String, op: &CopilotOperation) {
    match op {
        CopilotOperation::SlideAdd {
            title,
            bullets,
            notes,
            layout,
            transition,
            elements,
        } => {
            out.push_str("{\"kind\":\"slide.add\",\"title\":");
            push_json_str(out, title);
            out.push_str(",\"bullets\":");
            write_str_array(out, bullets);
            out.push_str(",\"notes\":");
            push_json_str(out, notes);
            if let Some(l) = layout {
                out.push_str(",\"layout\":");
                push_json_str(out, l);
            }
            if let Some(tr) = transition {
                out.push_str(",\"transition\":");
                push_json_str(out, tr);
            }
            if let Some(els) = elements {
                out.push_str(",\"elements\":[");
                for (i, el) in els.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    write_slide_element(out, el);
                }
                out.push(']');
            }
            out.push('}');
        }
        CopilotOperation::SlideUpdate {
            index,
            title,
            bullets,
            notes,
            layout,
            transition,
            elements,
        } => {
            out.push_str("{\"kind\":\"slide.update\"");
            if let Some(idx) = index {
                let _ = write!(out, ",\"index\":{idx}");
            }
            if let Some(t) = title {
                out.push_str(",\"title\":");
                push_json_str(out, t);
            }
            if let Some(bs) = bullets {
                out.push_str(",\"bullets\":");
                write_str_array(out, bs);
            }
            if let Some(n) = notes {
                out.push_str(",\"notes\":");
                push_json_str(out, n);
            }
            if let Some(l) = layout {
                out.push_str(",\"layout\":");
                push_json_str(out, l);
            }
            if let Some(tr) = transition {
                out.push_str(",\"transition\":");
                push_json_str(out, tr);
            }
            if let Some(els) = elements {
                out.push_str(",\"elements\":[");
                for (i, el) in els.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    write_slide_element(out, el);
                }
                out.push(']');
            }
            out.push('}');
        }
        CopilotOperation::SlideAddElement {
            slide_index,
            element,
        } => {
            out.push_str("{\"kind\":\"slide.add_element\"");
            if let Some(idx) = slide_index {
                let _ = write!(out, ",\"slideIndex\":{idx}");
            }
            out.push_str(",\"element\":");
            write_slide_element(out, element);
            out.push('}');
        }
        CopilotOperation::SlideDelete { index } => {
            let _ = write!(out, "{{\"kind\":\"slide.delete\",\"index\":{index}}}");
        }
        CopilotOperation::SlideReorder {
            from_index,
            to_index,
        } => {
            let _ = write!(
                out,
                "{{\"kind\":\"slide.reorder\",\"fromIndex\":{from_index},\"toIndex\":{to_index}}}"
            );
        }
        CopilotOperation::SlideUpdateElement {
            index,
            element_id,
            text,
            x,
            y,
            w,
            h,
        } => {
            let _ = write!(
                out,
                "{{\"kind\":\"slide.update_element\",\"index\":{index},\"elementId\":"
            );
            push_json_str(out, element_id);
            if let Some(t) = text {
                out.push_str(",\"text\":");
                push_json_str(out, t);
            }
            if let Some(v) = x {
                let _ = write!(out, ",\"x\":{v}");
            }
            if let Some(v) = y {
                let _ = write!(out, ",\"y\":{v}");
            }
            if let Some(v) = w {
                let _ = write!(out, ",\"w\":{v}");
            }
            if let Some(v) = h {
                let _ = write!(out, ",\"h\":{v}");
            }
            out.push('}');
        }
        CopilotOperation::SlideDeleteElement { index, element_id } => {
            let _ = write!(
                out,
                "{{\"kind\":\"slide.delete_element\",\"index\":{index},\"elementId\":"
            );
            push_json_str(out, element_id);
            out.push('}');
        }
        CopilotOperation::SlideUpdateTableCell {
            index,
            element_id,
            row,
            col,
            text,
        } => {
            let _ = write!(
                out,
                "{{\"kind\":\"slide.update_table_cell\",\"index\":{index},\"elementId\":"
            );
            push_json_str(out, element_id);
            let _ = write!(out, ",\"row\":{row},\"col\":{col},\"text\":");
            push_json_str(out, text);
            out.push('}');
        }
        CopilotOperation::SlideSetThemeBackground {
            index,
            background_color,
        } => {
            out.push_str("{\"kind\":\"slide.set_theme_background\"");
            if let Some(idx) = index {
                let _ = write!(out, ",\"index\":{idx}");
            }
            out.push_str(",\"backgroundColor\":");
            push_json_str(out, background_color);
            out.push('}');
        }
        _ => {}
    }
}

fn write_base_operation_json(out: &mut String, op: &CopilotOperation) {
    match op {
        CopilotOperation::BaseAddField {
            name,
            field_type,
            options,
        } => {
            out.push_str("{\"kind\":\"base.add_field\",\"name\":");
            push_json_str(out, name);
            out.push_str(",\"fieldType\":");
            push_json_str(out, field_type);
            if !options.is_empty() {
                out.push_str(",\"options\":");
                write_str_array(out, options);
            }
            out.push('}');
        }
        CopilotOperation::BaseAddRecords { records } => {
            out.push_str("{\"kind\":\"base.add_records\",\"records\":[");
            for (idx, row) in records.iter().enumerate() {
                if idx > 0 {
                    out.push(',');
                }
                write_kv_pairs(out, row);
            }
            out.push_str("]}");
        }
        CopilotOperation::BaseUpdateRecords { updates } => {
            out.push_str("{\"kind\":\"base.update_records\",\"updates\":[");
            for (idx, (row_idx, pairs)) in updates.iter().enumerate() {
                if idx > 0 {
                    out.push(',');
                }
                let _ = write!(out, "{{\"rowIndex\":{row_idx},\"values\":");
                write_kv_pairs(out, pairs);
                out.push('}');
            }
            out.push_str("]}");
        }
        CopilotOperation::BaseDeleteRecords { table, row_indices } => {
            out.push_str("{\"kind\":\"base.delete_records\"");
            if let Some(t) = table {
                out.push_str(",\"table\":");
                push_json_str(out, t);
            }
            out.push_str(",\"rowIndices\":[");
            for (idx, row_idx) in row_indices.iter().enumerate() {
                if idx > 0 {
                    out.push(',');
                }
                let _ = write!(out, "{row_idx}");
            }
            out.push_str("]}");
        }
        CopilotOperation::BaseSetView {
            view,
            filter_field,
            filter_op,
            filter_value,
            sort_field,
            sort_dir,
            group_field,
        } => {
            out.push_str("{\"kind\":\"base.set_view\"");
            if let Some(vw) = view {
                out.push_str(",\"view\":");
                push_json_str(out, vw);
            }
            if let Some(ff) = filter_field {
                out.push_str(",\"filterField\":");
                push_json_str(out, ff);
            }
            if let Some(fo) = filter_op {
                out.push_str(",\"filterOp\":");
                push_json_str(out, fo);
            }
            if let Some(fv) = filter_value {
                out.push_str(",\"filterValue\":");
                push_json_str(out, fv);
            }
            if let Some(sf) = sort_field {
                out.push_str(",\"sortField\":");
                push_json_str(out, sf);
            }
            if let Some(sd) = sort_dir {
                out.push_str(",\"sortDir\":");
                push_json_str(out, sd);
            }
            if let Some(gf) = group_field {
                out.push_str(",\"groupField\":");
                push_json_str(out, gf);
            }
            out.push('}');
        }
        _ => {}
    }
}

fn write_board_operation_json(out: &mut String, op: &CopilotOperation) {
    match op {
        CopilotOperation::BoardAddGraph {
            direction,
            nodes,
            edges,
        } => {
            out.push_str("{\"kind\":\"board.add_graph\",\"direction\":");
            push_json_str(out, direction);
            out.push_str(",\"nodes\":[");
            for (idx, n) in nodes.iter().enumerate() {
                if idx > 0 {
                    out.push(',');
                }
                out.push_str("{\"id\":");
                push_json_str(out, &n.id);
                out.push_str(",\"kind\":");
                push_json_str(out, &n.kind);
                if let Some(sh) = &n.shape {
                    out.push_str(",\"shape\":");
                    push_json_str(out, sh);
                }
                out.push_str(",\"text\":");
                push_json_str(out, &n.text);
                if let Some(f) = &n.fill {
                    out.push_str(",\"fill\":");
                    push_json_str(out, f);
                }
                out.push('}');
            }
            out.push_str("],\"edges\":[");
            for (idx, e) in edges.iter().enumerate() {
                if idx > 0 {
                    out.push(',');
                }
                out.push_str("{\"from\":");
                push_json_str(out, &e.from_id);
                out.push_str(",\"to\":");
                push_json_str(out, &e.to_id);
                if let Some(lbl) = &e.label {
                    out.push_str(",\"label\":");
                    push_json_str(out, lbl);
                }
                out.push_str(",\"style\":");
                push_json_str(out, &e.style);
                out.push('}');
            }
            out.push_str("]}");
        }
        CopilotOperation::BoardUpdateNode {
            node_id,
            text,
            x,
            y,
            w,
            h,
        } => {
            out.push_str("{\"kind\":\"board.update_node\",\"nodeId\":");
            push_json_str(out, node_id);
            if let Some(t) = text {
                out.push_str(",\"text\":");
                push_json_str(out, t);
            }
            if let Some(v) = x {
                let _ = write!(out, ",\"x\":{v}");
            }
            if let Some(v) = y {
                let _ = write!(out, ",\"y\":{v}");
            }
            if let Some(v) = w {
                let _ = write!(out, ",\"w\":{v}");
            }
            if let Some(v) = h {
                let _ = write!(out, ",\"h\":{v}");
            }
            out.push('}');
        }
        CopilotOperation::BoardDeleteNode { node_id } => {
            out.push_str("{\"kind\":\"board.delete_node\",\"nodeId\":");
            push_json_str(out, node_id);
            out.push('}');
        }
        _ => {}
    }
}

fn write_pdf_operation_json(out: &mut String, op: &CopilotOperation) {
    match op {
        CopilotOperation::PdfMarkup { text, style, color } => {
            out.push_str("{\"kind\":\"pdf.markup\",\"text\":");
            push_json_str(out, text);
            if let Some(style) = style {
                out.push_str(",\"style\":");
                push_json_str(out, style);
            }
            if let Some(color) = color {
                out.push_str(",\"color\":");
                push_json_str(out, color);
            }
            out.push('}');
        }
        CopilotOperation::PdfStamp { text } => {
            out.push_str("{\"kind\":\"pdf.stamp\",\"text\":");
            push_json_str(out, text);
            out.push('}');
        }
        CopilotOperation::PdfWatermark { text } => {
            out.push_str("{\"kind\":\"pdf.watermark\",\"text\":");
            push_json_str(out, text);
            out.push('}');
        }
        CopilotOperation::PdfRotate { degrees } => {
            let _ = write!(out, "{{\"kind\":\"pdf.rotate\",\"degrees\":{degrees}}}");
        }
        CopilotOperation::PdfRedactRegion {
            page,
            x,
            y,
            width,
            height,
            verify_zero_residual,
        } => {
            let _ = write!(
                out,
                "{{\"kind\":\"pdf.redact_region\",\"page\":{page},\"x\":{x},\"y\":{y},\"width\":{width},\"height\":{height},\"verifyZeroResidual\":{verify_zero_residual}}}"
            );
        }
        CopilotOperation::PdfFillFormField { field_name, value } => {
            out.push_str("{\"kind\":\"pdf.fill_form_field\",\"fieldName\":");
            push_json_str(out, field_name);
            out.push_str(",\"value\":");
            push_json_str(out, value);
            out.push('}');
        }
        _ => {}
    }
}

fn write_location_json(out: &mut String, loc: &CopilotLocation) {
    out.push_str("{\"module\":");
    push_json_str(out, &loc.module);
    out.push_str(",\"label\":");
    push_json_str(out, &loc.label);
    if let Some(sheet) = &loc.sheet {
        out.push_str(",\"sheet\":");
        push_json_str(out, sheet);
    }
    if let Some(range) = &loc.range {
        out.push_str(",\"range\":");
        push_json_str(out, range);
    }
    if let Some(p_idx) = loc.paragraph_index {
        let _ = write!(out, ",\"paragraphIndex\":{p_idx}");
    }
    if let Some(s_idx) = loc.slide_index {
        let _ = write!(out, ",\"slideIndex\":{s_idx}");
    }
    if let Some(page) = loc.page {
        let _ = write!(out, ",\"page\":{page}");
    }
    out.push('}');
}
