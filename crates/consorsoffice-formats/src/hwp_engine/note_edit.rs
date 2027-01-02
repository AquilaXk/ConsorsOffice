//! PD-1198: note-scoped object editing addressed by `noteRef`.
//!
//! `hwp2x` 0.5.8 `EditCommand` only addresses top-level section paragraphs, so note-scoped
//! commands are applied directly to the live `FootnoteObject` paragraph model in
//! `HwpEditorSession`, validated fail-closed against the exact note address before mutating.
//! None of these operations fall back to the root paragraph address: a mismatched or malformed
//! `noteRef` is rejected before the document is touched.

use crate::hwp_engine::rhwp_compat::model::{
    EquationObject, InlineControl, Paragraph, Run, ShapeKind, ShapeObject, Table, TablePageBreak,
    TextBoxObject, TextWrapMode,
};
use crate::hwp_engine::rhwp_compat::{ColorRef, HwpUnit};
use serde_json::{json, Value};

use super::note_props::{
    allowed_extended_keys, collect_extended_patch, merge_stored_props, note_props_for,
    note_props_key,
};
use super::session::{
    parse_table_page_break_value, HwpEditorSession, HwpEquationProperties,
    HwpTablePropertiesReport, MAX_EQUATION_SCRIPT_LEN, MAX_TABLE_CELL_SPACING_HU,
};
use crate::ConsorsOfficeError;

/// Deserialized `noteRef` address sent by the editor bridge.
pub use super::session::HwpNoteRef;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ObjectKind {
    Table,
    Picture,
    Shape { line: bool },
    TextBox,
    Equation,
    Chart,
}

impl ObjectKind {
    fn parse(raw: &str) -> Result<Self, ConsorsOfficeError> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "table" => Ok(Self::Table),
            "picture" | "image" => Ok(Self::Picture),
            "shape" => Ok(Self::Shape { line: false }),
            "line" => Ok(Self::Shape { line: true }),
            "textbox" | "text_box" | "text-box" => Ok(Self::TextBox),
            "equation" => Ok(Self::Equation),
            "ole" | "chart" => Ok(Self::Chart),
            other => Err(ConsorsOfficeError::InvalidArgument(format!(
                "지원하지 않는 각주·미주 개체 종류입니다: {other}"
            ))),
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Table => "table",
            Self::Picture => "picture",
            Self::Shape { line: false } => "shape",
            Self::Shape { line: true } => "line",
            Self::TextBox => "textbox",
            Self::Equation => "equation",
            Self::Chart => "chart",
        }
    }

    fn matches(self, control: &InlineControl) -> bool {
        match (self, control) {
            (Self::Table, InlineControl::Table(_)) => true,
            (Self::Picture, InlineControl::Picture(_)) => true,
            (Self::Shape { line }, InlineControl::Shape(shape)) => {
                matches!(shape.kind, ShapeKind::Line) == line
            }
            (Self::TextBox, InlineControl::TextBox(_)) => true,
            (Self::Equation, InlineControl::Equation(_)) => true,
            (Self::Chart, InlineControl::Chart(_)) => true,
            _ => false,
        }
    }
}

/// One resolved control inside a note paragraph.
#[derive(Debug, Clone, Copy)]
struct ResolvedLocation {
    section_idx: usize,
    para_idx: usize,
    control_idx: usize,
    note_para_idx: usize,
    run_idx: usize,
    actual_kind: ObjectKind,
}

/// Resolves a control ordinal inside a note paragraph for the requested object kind. A note text
/// box is exposed by the page layout as a `shape` item, so a shape request without a matching
/// shape falls back to the text-box ordinal.
fn resolve_note_control(
    paragraph: &Paragraph,
    requested: ObjectKind,
    inner_control_idx: usize,
) -> Option<(usize, ObjectKind)> {
    let mut ordinal = 0usize;
    for (run_idx, run) in paragraph.runs.iter().enumerate() {
        let Some(control) = &run.control else {
            continue;
        };
        if requested.matches(control) {
            if ordinal == inner_control_idx {
                return Some((run_idx, requested));
            }
            ordinal += 1;
        }
    }
    if matches!(requested, ObjectKind::Shape { line: false }) {
        let mut ordinal = 0usize;
        for (run_idx, run) in paragraph.runs.iter().enumerate() {
            let Some(control) = &run.control else {
                continue;
            };
            if matches!(control, InlineControl::TextBox(_)) {
                if ordinal == inner_control_idx {
                    return Some((run_idx, ObjectKind::TextBox));
                }
                ordinal += 1;
            }
        }
    }
    None
}

fn invalid(message: impl Into<String>) -> ConsorsOfficeError {
    ConsorsOfficeError::InvalidArgument(message.into())
}

fn resolve_location(
    doc: &crate::hwp_engine::rhwp_compat::Document,
    note_ref: &HwpNoteRef,
    kind: ObjectKind,
) -> Result<ResolvedLocation, ConsorsOfficeError> {
    let expected_endnote = match note_ref.kind.as_str() {
        "footnote" => false,
        "endnote" => true,
        other => {
            return Err(invalid(format!(
                "각주·미주 주소 종류가 올바르지 않습니다: {other}"
            )))
        }
    };
    let section = doc
        .sections
        .get(note_ref.section_idx)
        .ok_or_else(|| invalid("각주·미주 구역 주소가 문서 범위를 벗어났습니다."))?;
    let root = section
        .paragraphs
        .get(note_ref.para_idx)
        .ok_or_else(|| invalid("각주·미주 기준 문단 주소가 문서 범위를 벗어났습니다."))?;
    let mut ordinal = 0usize;
    let mut note = None;
    for run in &root.runs {
        let Some(InlineControl::Footnote(found)) = &run.control else {
            continue;
        };
        if ordinal == note_ref.control_idx {
            if found.is_endnote != expected_endnote {
                return Err(invalid(
                    "각주·미주 주소 종류가 기준 문단의 노트와 다릅니다.",
                ));
            }
            note = Some(found.as_ref());
            break;
        }
        ordinal += 1;
    }
    let note = note.ok_or_else(|| invalid("기준 문단에서 해당 각주·미주를 찾지 못했습니다."))?;
    let paragraph = note
        .paragraphs
        .get(note_ref.note_para_idx)
        .ok_or_else(|| invalid("각주·미주 안 문단 주소가 범위를 벗어났습니다."))?;
    let Some((run_idx, actual_kind)) =
        resolve_note_control(paragraph, kind, note_ref.inner_control_idx)
    else {
        return Err(invalid("각주·미주 안에서 해당 개체를 찾지 못했습니다."));
    };
    Ok(ResolvedLocation {
        section_idx: note_ref.section_idx,
        para_idx: note_ref.para_idx,
        control_idx: note_ref.control_idx,
        note_para_idx: note_ref.note_para_idx,
        run_idx,
        actual_kind,
    })
}

fn wrap_name(mode: TextWrapMode) -> &'static str {
    match mode {
        TextWrapMode::Square => "Square",
        TextWrapMode::Tight => "Tight",
        TextWrapMode::Through => "Through",
        TextWrapMode::TopAndBottom => "TopAndBottom",
        TextWrapMode::BehindText => "BehindText",
        TextWrapMode::InFrontOfText => "InFrontOfText",
    }
}

fn parse_wrap(value: &Value) -> Result<TextWrapMode, ConsorsOfficeError> {
    let Some(raw) = value.as_str() else {
        return Err(invalid("textWrap은 문자열이어야 합니다."));
    };
    match raw
        .trim()
        .to_ascii_lowercase()
        .replace(['_', '-'], "")
        .as_str()
    {
        "square" => Ok(TextWrapMode::Square),
        "tight" => Ok(TextWrapMode::Tight),
        "through" => Ok(TextWrapMode::Through),
        "topandbottom" => Ok(TextWrapMode::TopAndBottom),
        "behindtext" => Ok(TextWrapMode::BehindText),
        "infrontoftext" => Ok(TextWrapMode::InFrontOfText),
        other => Err(invalid(format!("지원하지 않는 textWrap 값입니다: {other}"))),
    }
}

fn unit_value(
    value: &Value,
    key: &str,
    allow_negative: bool,
) -> Result<HwpUnit, ConsorsOfficeError> {
    let Some(raw) = value.as_i64() else {
        return Err(invalid(format!("{key}는 정수(HWPUNIT)여야 합니다.")));
    };
    if !allow_negative && raw < 0 {
        return Err(invalid(format!("{key}는 0 이상이어야 합니다.")));
    }
    if raw > 1_000_000_000 {
        return Err(invalid(format!("{key} 값이 허용 범위를 초과했습니다.")));
    }
    Ok(HwpUnit::new(raw as i32))
}

fn optional_bool(
    obj: &serde_json::Map<String, Value>,
    key: &str,
) -> Result<Option<bool>, ConsorsOfficeError> {
    match obj.get(key) {
        None => Ok(None),
        Some(Value::Bool(value)) => Ok(Some(*value)),
        Some(_) => Err(invalid(format!("{key}는 불리언이어야 합니다."))),
    }
}

fn unit_from_patch(
    obj: &serde_json::Map<String, Value>,
    key: &str,
) -> Result<Option<HwpUnit>, ConsorsOfficeError> {
    obj.get(key)
        .map(|value| unit_value(value, key, false))
        .transpose()
}

fn require_known_keys(
    obj: &serde_json::Map<String, Value>,
    allowed: &[&str],
    kind: &str,
) -> Result<(), ConsorsOfficeError> {
    for key in obj.keys() {
        if !allowed.contains(&key.as_str()) {
            return Err(invalid(format!(
                "각주·미주 {kind}에서 지원하지 않는 속성입니다: {key}"
            )));
        }
    }
    Ok(())
}

impl HwpEditorSession {
    fn resolve_note_location(
        &self,
        note_ref: &HwpNoteRef,
        kind: ObjectKind,
    ) -> Result<ResolvedLocation, ConsorsOfficeError> {
        resolve_location(self.inner.document(), note_ref, kind)
    }

    fn commit_note_mutation(&mut self) {
        self.invalidate_layout_extras();
        let _ = self.refresh_estimated_bytes();
    }

    /// Returns the properties of a note-scoped table, picture, shape, text box, equation or chart.
    pub fn get_note_object_properties(
        &self,
        note_ref: &HwpNoteRef,
        object_type: &str,
    ) -> Result<Value, ConsorsOfficeError> {
        let kind = ObjectKind::parse(object_type)?;
        let location = self.resolve_note_location(note_ref, kind)?;
        let actual_kind = location.actual_kind;
        let doc = self.inner.document();
        let note = note_at(doc, &location)?;
        let paragraph = &note.paragraphs[location.note_para_idx];
        let control = paragraph.runs[location.run_idx]
            .control
            .as_ref()
            .ok_or_else(|| invalid("각주·미주 안 개체를 찾지 못했습니다."))?;
        let mut props = match (actual_kind, control) {
            (ObjectKind::Table, InlineControl::Table(table)) => {
                table_props_json(self.inner.revision(), note_ref, location, table)
            }
            (ObjectKind::Picture, InlineControl::Picture(picture)) => json!({
                "objectType": "picture",
                "width": picture.width.raw(),
                "height": picture.height.raw(),
                "treatAsChar": picture.treat_as_char,
                "textWrap": wrap_name(picture.wrap_mode),
                "description": picture.alt_text,
                "binItemId": picture.bin_item_id,
            }),
            (ObjectKind::Shape { .. }, InlineControl::Shape(shape)) => {
                json!({
                    "objectType": actual_kind.as_str(),
                    "kind": shape_kind_name(shape.kind),
                    "width": shape.width.raw(),
                    "height": shape.height.raw(),
                    "treatAsChar": shape.treat_as_char,
                    "textWrap": wrap_name(shape.wrap_mode),
                    "horzOffset": shape.x_offset.raw(),
                    "vertOffset": shape.y_offset.raw(),
                    "strokeColor": shape.stroke_color.to_hwp_bgr(),
                    "strokeWidth": shape.stroke_width.raw(),
                    "fillColor": shape.fill_color.map(ColorRef::to_hwp_bgr),
                })
            }
            (ObjectKind::TextBox, InlineControl::TextBox(text_box)) => json!({
                "objectType": "textbox",
                "width": text_box.width.raw(),
                "height": text_box.height.raw(),
                "treatAsChar": text_box.treat_as_char,
                "textWrap": wrap_name(text_box.wrap_mode),
                "borderFillId": text_box.border_fill_id,
            }),
            (ObjectKind::Equation, InlineControl::Equation(equation)) => {
                serde_json::to_value(equation_props(equation)).map_err(|err| {
                    ConsorsOfficeError::CorruptedContainer(format!("수식 속성 직렬화 오류: {err}"))
                })?
            }
            (ObjectKind::Chart, InlineControl::Chart(chart)) => json!({
                "objectType": "chart",
                "title": chart.title,
                "width": chart.width.raw(),
                "height": chart.height.raw(),
                "kind": chart_kind_name(chart.kind),
            }),
            _ => return Err(invalid("각주·미주 안 개체 종류가 주소와 맞지 않습니다.")),
        };
        if let Some(map) = props.as_object_mut() {
            if let Some(stored) = note_props_for(
                &self.note_object_props,
                &note_ref.kind,
                note_ref.section_idx,
                note_ref.para_idx,
                note_ref.control_idx,
                location.note_para_idx,
                actual_kind.as_str(),
                note_ref.inner_control_idx,
            ) {
                merge_stored_props(map, stored);
            }
        }
        Ok(json!({ "ok": true, "properties": props }))
    }

    /// Applies a partial property patch to a note-scoped object and returns the updated values.
    pub fn set_note_object_properties(
        &mut self,
        note_ref: &HwpNoteRef,
        object_type: &str,
        patch: &Value,
    ) -> Result<Value, ConsorsOfficeError> {
        let kind = ObjectKind::parse(object_type)?;
        let location = self.resolve_note_location(note_ref, kind)?;
        let actual_kind = location.actual_kind;
        validate_note_patch(self.inner.document(), &location, patch)?;
        let patch_obj = patch
            .as_object()
            .ok_or_else(|| invalid("개체 속성 요청은 JSON 객체여야 합니다."))?;
        let extended = collect_extended_patch(actual_kind.as_str(), patch_obj)?;
        {
            let doc = self.inner.core_mut().document_mut();
            let note = note_at_mut(doc, &location)?;
            let paragraph = &mut note.paragraphs[location.note_para_idx];
            let run = paragraph
                .runs
                .get_mut(location.run_idx)
                .ok_or_else(|| invalid("각주·미주 안 개체를 찾지 못했습니다."))?;
            let control = run
                .control
                .as_mut()
                .ok_or_else(|| invalid("각주·미주 안 개체를 찾지 못했습니다."))?;
            let obj = patch_obj;
            match (actual_kind, control) {
                (ObjectKind::Table, InlineControl::Table(table)) => {
                    apply_table_patch(table, obj)?;
                }
                (ObjectKind::Picture, InlineControl::Picture(picture)) => {
                    apply_picture_patch(picture, obj)?;
                }
                (ObjectKind::Shape { .. }, InlineControl::Shape(shape)) => {
                    apply_shape_patch(shape, obj)?;
                }
                (ObjectKind::TextBox, InlineControl::TextBox(text_box)) => {
                    apply_textbox_patch(text_box, obj)?;
                }
                (ObjectKind::Equation, InlineControl::Equation(equation)) => {
                    apply_equation_patch(equation, obj)?;
                }
                (ObjectKind::Chart, InlineControl::Chart(chart)) => {
                    require_known_keys(obj, &["width", "height"], "차트")?;
                    if let Some(width) = unit_from_patch(obj, "width")? {
                        chart.width = width;
                    }
                    if let Some(height) = unit_from_patch(obj, "height")? {
                        chart.height = height;
                    }
                }
                _ => return Err(invalid("각주·미주 안 개체 종류가 주소와 맞지 않습니다.")),
            }
            paragraph.line_segs.clear();
        }
        if !extended.is_empty() {
            let key = note_props_key(
                &note_ref.kind,
                note_ref.section_idx,
                note_ref.para_idx,
                note_ref.control_idx,
                location.note_para_idx,
                actual_kind.as_str(),
                note_ref.inner_control_idx,
            );
            let entry = self
                .note_object_props
                .entry(key)
                .or_insert_with(|| Value::Object(serde_json::Map::new()));
            if let Some(map) = entry.as_object_mut() {
                for (key, value) in extended {
                    map.insert(key, value);
                }
            }
        }
        self.commit_note_mutation();
        self.get_note_object_properties(note_ref, object_type)
    }

    /// Resizes a note-scoped object by updating its model width/height.
    pub fn resize_note_object(
        &mut self,
        note_ref: &HwpNoteRef,
        object_type: &str,
        width: Option<i32>,
        height: Option<i32>,
    ) -> Result<Value, ConsorsOfficeError> {
        if width.is_none() && height.is_none() {
            return Err(invalid("크기 조절에는 width 또는 height가 필요합니다."));
        }
        let mut patch = serde_json::Map::new();
        if let Some(width) = width {
            patch.insert("width".to_string(), json!(width));
        }
        if let Some(height) = height {
            patch.insert("height".to_string(), json!(height));
        }
        self.set_note_object_properties(note_ref, object_type, &Value::Object(patch))
    }

    /// Moves a note-scoped control to another paragraph inside the same note.
    pub fn move_note_object(
        &mut self,
        note_ref: &HwpNoteRef,
        object_type: &str,
        target_note_para_idx: usize,
        target_run_index: Option<usize>,
    ) -> Result<Value, ConsorsOfficeError> {
        let kind = ObjectKind::parse(object_type)?;
        let location = self.resolve_note_location(note_ref, kind)?;
        let actual_kind = location.actual_kind;
        let old_key = note_props_key(
            &note_ref.kind,
            note_ref.section_idx,
            note_ref.para_idx,
            note_ref.control_idx,
            location.note_para_idx,
            actual_kind.as_str(),
            note_ref.inner_control_idx,
        );
        let insert_at = {
            let doc = self.inner.core_mut().document_mut();
            let note = note_at_mut(doc, &location)?;
            if target_note_para_idx >= note.paragraphs.len() {
                return Err(invalid("옮길 각주·미주 문단 주소가 범위를 벗어났습니다."));
            }
            if target_note_para_idx == location.note_para_idx {
                return Err(invalid("이동 대상 문단이 원래 문단과 같습니다."));
            }
            let source = &mut note.paragraphs[location.note_para_idx];
            let Some(source_run) = source.runs.get_mut(location.run_idx) else {
                return Err(invalid("각주·미주 안 개체를 찾지 못했습니다."));
            };
            let Some(control) = source_run.control.take() else {
                return Err(invalid("각주·미주 안 개체를 찾지 못했습니다."));
            };
            if source_run.text.is_empty() {
                source.runs.remove(location.run_idx);
            }
            source.line_segs.clear();
            let target = &mut note.paragraphs[target_note_para_idx];
            let insert_at = target_run_index
                .map(|idx| idx.min(target.runs.len()))
                .unwrap_or(target.runs.len());
            target.runs.insert(insert_at, Run::control(0, control));
            target.line_segs.clear();
            insert_at
        };
        self.commit_note_mutation();
        let inner_control_idx = {
            let doc = self.inner.document();
            let note = note_at(doc, &location)?;
            let paragraph = &note.paragraphs[target_note_para_idx];
            paragraph
                .runs
                .iter()
                .take(insert_at)
                .filter(|run| {
                    run.control
                        .as_ref()
                        .is_some_and(|ctrl| actual_kind.matches(ctrl))
                })
                .count()
        };
        let new_key = note_props_key(
            &note_ref.kind,
            note_ref.section_idx,
            note_ref.para_idx,
            note_ref.control_idx,
            target_note_para_idx,
            actual_kind.as_str(),
            inner_control_idx,
        );
        if old_key != new_key {
            if let Some(value) = self.note_object_props.remove(&old_key) {
                self.note_object_props.insert(new_key, value);
            }
        }
        let moved_ref = HwpNoteRef {
            kind: note_ref.kind.clone(),
            section_idx: note_ref.section_idx,
            para_idx: note_ref.para_idx,
            control_idx: note_ref.control_idx,
            note_para_idx: target_note_para_idx,
            inner_control_idx,
        };
        let properties = self.get_note_object_properties(&moved_ref, object_type)?;
        Ok(json!({
            "ok": true,
            "noteRef": moved_ref,
            "properties": properties.get("properties").cloned().unwrap_or(Value::Null),
        }))
    }

    /// Deletes a note-scoped object from its note paragraph without touching the root paragraph.
    pub fn delete_note_object(
        &mut self,
        note_ref: &HwpNoteRef,
        object_type: &str,
    ) -> Result<Value, ConsorsOfficeError> {
        let kind = ObjectKind::parse(object_type)?;
        let location = self.resolve_note_location(note_ref, kind)?;
        let actual_kind = location.actual_kind;
        let key = note_props_key(
            &note_ref.kind,
            note_ref.section_idx,
            note_ref.para_idx,
            note_ref.control_idx,
            location.note_para_idx,
            actual_kind.as_str(),
            note_ref.inner_control_idx,
        );
        {
            let doc = self.inner.core_mut().document_mut();
            let note = note_at_mut(doc, &location)?;
            let paragraph = &mut note.paragraphs[location.note_para_idx];
            let run = paragraph
                .runs
                .get_mut(location.run_idx)
                .ok_or_else(|| invalid("각주·미주 안 개체를 찾지 못했습니다."))?;
            if run.control.is_none() {
                return Err(invalid("각주·미주 안 개체를 찾지 못했습니다."));
            }
            if run.text.is_empty() {
                paragraph.runs.remove(location.run_idx);
            } else {
                run.control = None;
            }
            paragraph.line_segs.clear();
        }
        self.note_object_props.remove(&key);
        self.commit_note_mutation();
        Ok(json!({
            "ok": true,
            "deleted": true,
            "objectType": actual_kind.as_str(),
        }))
    }

    /// Copies a note-scoped object into a clipboard payload without mutating the document.
    pub fn copy_note_object(
        &self,
        note_ref: &HwpNoteRef,
        object_type: &str,
    ) -> Result<Value, ConsorsOfficeError> {
        let kind = ObjectKind::parse(object_type)?;
        let location = self.resolve_note_location(note_ref, kind)?;
        let doc = self.inner.document();
        let note = note_at(doc, &location)?;
        let paragraph = &note.paragraphs[location.note_para_idx];
        let control = paragraph.runs[location.run_idx]
            .control
            .as_ref()
            .ok_or_else(|| invalid("각주·미주 안 개체를 찾지 못했습니다."))?;
        let (text, serialized) = clipboard_payload(control)?;
        let stored = note_props_for(
            &self.note_object_props,
            &note_ref.kind,
            note_ref.section_idx,
            note_ref.para_idx,
            note_ref.control_idx,
            location.note_para_idx,
            location.actual_kind.as_str(),
            note_ref.inner_control_idx,
        )
        .map(|props| Value::Object(props.clone()));
        let mut payload = json!({
            "ok": true,
            "objectType": location.actual_kind.as_str(),
            "text": text,
            "object": serialized,
        });
        if let Some(stored) = stored {
            if let Some(map) = payload.as_object_mut() {
                map.insert("extendedProperties".to_string(), stored);
            }
        }
        Ok(payload)
    }

    /// Copies and removes a note-scoped object.
    pub fn cut_note_object(
        &mut self,
        note_ref: &HwpNoteRef,
        object_type: &str,
    ) -> Result<Value, ConsorsOfficeError> {
        let copied = self.copy_note_object(note_ref, object_type)?;
        let deleted = self.delete_note_object(note_ref, object_type)?;
        let mut payload = copied;
        if let Some(map) = payload.as_object_mut() {
            map.insert("cut".to_string(), json!(true));
            map.insert("deleted".to_string(), json!(deleted["deleted"]));
        }
        Ok(payload)
    }

    /// Reads the note-scoped equation properties (`getNoteEquationProperties` contract).
    pub fn get_note_equation_properties(
        &self,
        note_ref: &HwpNoteRef,
    ) -> Result<HwpEquationProperties, ConsorsOfficeError> {
        let location = self.resolve_note_location(note_ref, ObjectKind::Equation)?;
        let doc = self.inner.document();
        let note = note_at(doc, &location)?;
        let paragraph = &note.paragraphs[location.note_para_idx];
        let Some(InlineControl::Equation(equation)) =
            paragraph.runs[location.run_idx].control.as_ref()
        else {
            return Err(invalid("각주·미주 안 수식을 찾지 못했습니다."));
        };
        Ok(equation_props(equation))
    }

    /// Applies an equation property patch (`script`, `fontSize`, `color`, `width`, `height`,
    /// `treatAsChar`) addressed by `noteRef`.
    pub fn set_note_equation_properties(
        &mut self,
        note_ref: &HwpNoteRef,
        patch: &Value,
    ) -> Result<HwpEquationProperties, ConsorsOfficeError> {
        self.set_note_object_properties(note_ref, "equation", patch)?;
        self.get_note_equation_properties(note_ref)
    }
}

fn note_at<'a>(
    doc: &'a crate::hwp_engine::rhwp_compat::Document,
    location: &ResolvedLocation,
) -> Result<&'a crate::hwp_engine::rhwp_compat::model::FootnoteObject, ConsorsOfficeError> {
    let section = doc
        .sections
        .get(location.section_idx)
        .ok_or_else(|| invalid("각주·미주 구역 주소가 문서 범위를 벗어났습니다."))?;
    let root = section
        .paragraphs
        .get(location.para_idx)
        .ok_or_else(|| invalid("각주·미주 기준 문단 주소가 문서 범위를 벗어났습니다."))?;
    let mut ordinal = 0usize;
    for run in &root.runs {
        let Some(InlineControl::Footnote(note)) = &run.control else {
            continue;
        };
        if ordinal == location.control_idx {
            return Ok(note.as_ref());
        }
        ordinal += 1;
    }
    Err(invalid("기준 문단에서 해당 각주·미주를 찾지 못했습니다."))
}

fn note_at_mut<'a>(
    doc: &'a mut crate::hwp_engine::rhwp_compat::Document,
    location: &ResolvedLocation,
) -> Result<&'a mut crate::hwp_engine::rhwp_compat::model::FootnoteObject, ConsorsOfficeError> {
    let section = doc
        .sections
        .get_mut(location.section_idx)
        .ok_or_else(|| invalid("각주·미주 구역 주소가 문서 범위를 벗어났습니다."))?;
    let root = section
        .paragraphs
        .get_mut(location.para_idx)
        .ok_or_else(|| invalid("각주·미주 기준 문단 주소가 문서 범위를 벗어났습니다."))?;
    let mut ordinal = 0usize;
    for run in &mut root.runs {
        let Some(InlineControl::Footnote(note)) = &mut run.control else {
            continue;
        };
        if ordinal == location.control_idx {
            return Ok(note.as_mut());
        }
        ordinal += 1;
    }
    Err(invalid("기준 문단에서 해당 각주·미주를 찾지 못했습니다."))
}

fn shape_kind_name(kind: ShapeKind) -> &'static str {
    match kind {
        ShapeKind::Rectangle => "rectangle",
        ShapeKind::Ellipse => "ellipse",
        ShapeKind::Line => "line",
        ShapeKind::Polygon => "polygon",
        ShapeKind::Arc => "arc",
        ShapeKind::Curve => "curve",
    }
}

fn chart_kind_name(kind: crate::hwp_engine::rhwp_compat::model::ChartKind) -> &'static str {
    match kind {
        crate::hwp_engine::rhwp_compat::model::ChartKind::Column => "column",
        crate::hwp_engine::rhwp_compat::model::ChartKind::Bar => "bar",
        crate::hwp_engine::rhwp_compat::model::ChartKind::Line => "line",
        crate::hwp_engine::rhwp_compat::model::ChartKind::Pie => "pie",
    }
}

fn equation_props(equation: &EquationObject) -> HwpEquationProperties {
    HwpEquationProperties {
        script: equation.script.clone(),
        font_size: equation.base_size.raw(),
        color: equation.color.to_hwp_bgr(),
        width: equation.width.raw(),
        height: equation.height.raw(),
        treat_as_char: equation.treat_as_char,
        baseline: 0,
        font_name: String::new(),
    }
}

fn table_props_json(
    document_generation: u64,
    note_ref: &HwpNoteRef,
    location: ResolvedLocation,
    table: &Table,
) -> Value {
    let report = HwpTablePropertiesReport {
        document_generation,
        section: note_ref.section_idx,
        para: note_ref.para_idx,
        table_index: note_ref.inner_control_idx,
        row_count: table.rows.len(),
        col_count: usize::from(table.col_count),
        treat_as_char: table.treat_as_char,
        repeat_header: table.repeat_header,
        page_break: table_page_break_name(table.page_break),
        page_break_code: table_page_break_code(table.page_break),
        cell_spacing: table.cell_spacing.raw(),
        table_width: table.width.raw(),
        table_height: table.height.raw(),
        outer_left: table.outer_margin.left.raw(),
        outer_right: table.outer_margin.right.raw(),
        outer_top: table.outer_margin.top.raw(),
        outer_bottom: table.outer_margin.bottom.raw(),
        border_fill_id: table.border_fill_id,
        text_wrap: wrap_name(table.wrap_mode),
    };
    let mut value = serde_json::to_value(&report).unwrap_or_else(|_| json!({}));
    if let Some(map) = value.as_object_mut() {
        map.insert("objectType".to_string(), json!("table"));
        map.insert(
            "noteRef".to_string(),
            serde_json::to_value(note_ref).unwrap_or(Value::Null),
        );
        map.insert("noteParaIdx".to_string(), json!(location.note_para_idx));
    }
    value
}

fn table_page_break_name(page_break: TablePageBreak) -> &'static str {
    match page_break {
        TablePageBreak::None => "None",
        TablePageBreak::Cell => "Cell",
        TablePageBreak::Table => "Table",
    }
}

fn table_page_break_code(page_break: TablePageBreak) -> u8 {
    match page_break {
        TablePageBreak::None => 0,
        TablePageBreak::Cell => 1,
        TablePageBreak::Table => 2,
    }
}

fn require_note_keys(
    obj: &serde_json::Map<String, Value>,
    legacy: &[&str],
    kind: ObjectKind,
    label: &str,
) -> Result<(), ConsorsOfficeError> {
    let mut allowed: Vec<&str> = legacy.to_vec();
    allowed.extend_from_slice(allowed_extended_keys(kind.as_str()));
    require_known_keys(obj, &allowed, label)?;
    collect_extended_patch(kind.as_str(), obj)?;
    Ok(())
}

fn validate_note_patch(
    doc: &crate::hwp_engine::rhwp_compat::Document,
    location: &ResolvedLocation,
    patch: &Value,
) -> Result<(), ConsorsOfficeError> {
    let Some(obj) = patch.as_object() else {
        return Err(invalid("개체 속성 요청은 JSON 객체여야 합니다."));
    };
    let kind = location.actual_kind;
    let note = note_at(doc, location)?;
    let paragraph = &note.paragraphs[location.note_para_idx];
    let control = paragraph.runs[location.run_idx]
        .control
        .as_ref()
        .ok_or_else(|| invalid("각주·미주 안 개체를 찾지 못했습니다."))?;
    match (kind, control) {
        (ObjectKind::Table, InlineControl::Table(_)) => {
            require_note_keys(
                obj,
                &[
                    "width",
                    "height",
                    "treatAsChar",
                    "repeatHeader",
                    "pageBreak",
                    "cellSpacing",
                    "outerMarginLeft",
                    "outerMarginRight",
                    "outerMarginTop",
                    "outerMarginBottom",
                    "textWrap",
                ],
                kind,
                "표",
            )?;
            validate_common_units(obj)?;
            if let Some(value) = obj.get("pageBreak") {
                let _ = parse_table_page_break_value(value)?;
            }
            if let Some(value) = obj.get("cellSpacing") {
                let Some(raw) = value.as_i64() else {
                    return Err(invalid("cellSpacing은 정수(HWPUNIT)여야 합니다."));
                };
                if !(0..=i64::from(MAX_TABLE_CELL_SPACING_HU)).contains(&raw) {
                    return Err(invalid(format!(
                        "cellSpacing({raw})은 0..={MAX_TABLE_CELL_SPACING_HU} 범위여야 합니다."
                    )));
                }
            }
            if let Some(value) = obj.get("textWrap") {
                parse_wrap(value)?;
            }
            let _ = optional_bool(obj, "treatAsChar")?;
            let _ = optional_bool(obj, "repeatHeader")?;
        }
        (ObjectKind::Picture, InlineControl::Picture(_)) => {
            require_note_keys(
                obj,
                &["width", "height", "treatAsChar", "textWrap", "description"],
                kind,
                "그림",
            )?;
            validate_common_units(obj)?;
            if let Some(value) = obj.get("textWrap") {
                parse_wrap(value)?;
            }
            if let Some(value) = obj.get("description") {
                if value.as_str().is_none() {
                    return Err(invalid("description은 문자열이어야 합니다."));
                }
            }
            let _ = optional_bool(obj, "treatAsChar")?;
        }
        (ObjectKind::Shape { .. }, InlineControl::Shape(_)) => {
            require_note_keys(
                obj,
                &[
                    "width",
                    "height",
                    "treatAsChar",
                    "textWrap",
                    "horzOffset",
                    "vertOffset",
                    "strokeColor",
                    "strokeWidth",
                    "fillColor",
                ],
                kind,
                "도형",
            )?;
            validate_common_units(obj)?;
            if obj.contains_key("horzOffset") {
                unit_value(&obj["horzOffset"], "horzOffset", true)?;
            }
            if obj.contains_key("vertOffset") {
                unit_value(&obj["vertOffset"], "vertOffset", true)?;
            }
            if let Some(value) = obj.get("strokeWidth") {
                if value.as_i64().is_none() {
                    return Err(invalid("strokeWidth는 정수(HWPUNIT)여야 합니다."));
                }
            }
            if let Some(value) = obj.get("strokeColor") {
                if value.as_u64().is_none() {
                    return Err(invalid("strokeColor는 0x00BBGGRR 정수여야 합니다."));
                }
            }
            if let Some(value) = obj.get("fillColor") {
                if !value.is_null() && value.as_u64().is_none() {
                    return Err(invalid(
                        "fillColor는 0x00BBGGRR 정수 또는 null이어야 합니다.",
                    ));
                }
            }
            if let Some(value) = obj.get("textWrap") {
                parse_wrap(value)?;
            }
            let _ = optional_bool(obj, "treatAsChar")?;
        }
        (ObjectKind::TextBox, InlineControl::TextBox(_)) => {
            require_note_keys(
                obj,
                &["width", "height", "treatAsChar", "textWrap"],
                kind,
                "글상자",
            )?;
            validate_common_units(obj)?;
            if let Some(value) = obj.get("textWrap") {
                parse_wrap(value)?;
            }
            let _ = optional_bool(obj, "treatAsChar")?;
        }
        (ObjectKind::Equation, InlineControl::Equation(_)) => {
            require_note_keys(
                obj,
                &[
                    "script",
                    "fontSize",
                    "color",
                    "width",
                    "height",
                    "treatAsChar",
                ],
                kind,
                "수식",
            )?;
            validate_common_units(obj)?;
            if let Some(value) = obj.get("script") {
                let Some(script) = value.as_str() else {
                    return Err(invalid("script는 문자열이어야 합니다."));
                };
                if script.chars().count() > MAX_EQUATION_SCRIPT_LEN {
                    return Err(invalid("수식 스크립트가 허용 길이를 초과했습니다."));
                }
                if script
                    .chars()
                    .any(|c| c != '\n' && c != '\t' && c.is_control())
                {
                    return Err(invalid("수식 스크립트에 제어 문자를 넣을 수 없습니다."));
                }
            }
            if let Some(value) = obj.get("fontSize") {
                let Some(size) = value.as_i64() else {
                    return Err(invalid("fontSize는 정수(HWPUNIT)여야 합니다."));
                };
                if !(100..=12_700).contains(&size) {
                    return Err(invalid("fontSize는 1pt 이상 127pt 이하여야 합니다."));
                }
            }
            if let Some(value) = obj.get("color") {
                if value.as_u64().map(|v| v > 0x00FF_FFFF).unwrap_or(true) {
                    return Err(invalid("color는 24비트 HWP COLORREF 정수여야 합니다."));
                }
            }
            let _ = optional_bool(obj, "treatAsChar")?;
        }
        (ObjectKind::Chart, InlineControl::Chart(_)) => {
            require_note_keys(obj, &["width", "height"], kind, "차트")?;
            validate_common_units(obj)?;
        }
        _ => return Err(invalid("각주·미주 안 개체 종류가 주소와 맞지 않습니다.")),
    }
    Ok(())
}

fn validate_common_units(obj: &serde_json::Map<String, Value>) -> Result<(), ConsorsOfficeError> {
    if let Some(value) = obj.get("width") {
        unit_value(value, "width", false)?;
    }
    if let Some(value) = obj.get("height") {
        unit_value(value, "height", false)?;
    }
    Ok(())
}

fn apply_picture_patch(
    picture: &mut crate::hwp_engine::rhwp_compat::model::PictureObject,
    obj: &serde_json::Map<String, Value>,
) -> Result<(), ConsorsOfficeError> {
    if let Some(width) = unit_from_patch(obj, "width")? {
        picture.width = width;
    }
    if let Some(height) = unit_from_patch(obj, "height")? {
        picture.height = height;
    }
    if let Some(value) = optional_bool(obj, "treatAsChar")? {
        picture.treat_as_char = value;
    }
    if let Some(value) = obj.get("textWrap") {
        picture.wrap_mode = parse_wrap(value)?;
    }
    if let Some(value) = obj.get("description") {
        if let Some(text) = value.as_str() {
            if text.chars().count() > 4000 {
                return Err(invalid("개체 설명문이 허용 길이를 초과했습니다."));
            }
            picture.alt_text = text.to_string();
        }
    }
    Ok(())
}

fn apply_shape_patch(
    shape: &mut ShapeObject,
    obj: &serde_json::Map<String, Value>,
) -> Result<(), ConsorsOfficeError> {
    if let Some(width) = unit_from_patch(obj, "width")? {
        shape.width = width;
    }
    if let Some(height) = unit_from_patch(obj, "height")? {
        shape.height = height;
    }
    if let Some(value) = optional_bool(obj, "treatAsChar")? {
        shape.treat_as_char = value;
    }
    if let Some(value) = obj.get("textWrap") {
        shape.wrap_mode = parse_wrap(value)?;
    }
    if let Some(value) = obj.get("horzOffset") {
        shape.x_offset = unit_value(value, "horzOffset", true)?;
    }
    if let Some(value) = obj.get("vertOffset") {
        shape.y_offset = unit_value(value, "vertOffset", true)?;
    }
    if let Some(value) = obj.get("strokeColor") {
        if let Some(raw) = value.as_u64() {
            shape.stroke_color = ColorRef::from_hwp_bgr(raw as u32);
        }
    }
    if let Some(value) = obj.get("strokeWidth") {
        if let Some(raw) = value.as_i64() {
            shape.stroke_width = HwpUnit::new(raw as i32);
        }
    }
    if let Some(value) = obj.get("fillColor") {
        shape.fill_color = value.as_u64().map(|raw| ColorRef::from_hwp_bgr(raw as u32));
    }
    Ok(())
}

fn apply_textbox_patch(
    text_box: &mut TextBoxObject,
    obj: &serde_json::Map<String, Value>,
) -> Result<(), ConsorsOfficeError> {
    if let Some(width) = unit_from_patch(obj, "width")? {
        text_box.width = width;
    }
    if let Some(height) = unit_from_patch(obj, "height")? {
        text_box.height = height;
    }
    if let Some(value) = optional_bool(obj, "treatAsChar")? {
        text_box.treat_as_char = value;
    }
    if let Some(value) = obj.get("textWrap") {
        text_box.wrap_mode = parse_wrap(value)?;
    }
    Ok(())
}

fn apply_table_patch(
    table: &mut Table,
    obj: &serde_json::Map<String, Value>,
) -> Result<(), ConsorsOfficeError> {
    if let Some(width) = unit_from_patch(obj, "width")? {
        table.width = width;
    }
    if let Some(height) = unit_from_patch(obj, "height")? {
        table.height = height;
    }
    if let Some(value) = optional_bool(obj, "treatAsChar")? {
        table.treat_as_char = value;
    }
    if let Some(value) = optional_bool(obj, "repeatHeader")? {
        table.repeat_header = value;
    }
    if let Some(value) = obj.get("pageBreak") {
        table.page_break = parse_table_page_break_value(value)?;
    }
    if let Some(value) = obj.get("cellSpacing") {
        if let Some(raw) = value.as_i64() {
            table.cell_spacing = HwpUnit::new(raw as i32);
        }
    }
    if let Some(value) = obj.get("outerMarginLeft") {
        table.outer_margin.left = unit_value(value, "outerMarginLeft", false)?;
    }
    if let Some(value) = obj.get("outerMarginRight") {
        table.outer_margin.right = unit_value(value, "outerMarginRight", false)?;
    }
    if let Some(value) = obj.get("outerMarginTop") {
        table.outer_margin.top = unit_value(value, "outerMarginTop", false)?;
    }
    if let Some(value) = obj.get("outerMarginBottom") {
        table.outer_margin.bottom = unit_value(value, "outerMarginBottom", false)?;
    }
    if let Some(value) = obj.get("textWrap") {
        table.wrap_mode = parse_wrap(value)?;
    }
    Ok(())
}

fn apply_equation_patch(
    equation: &mut EquationObject,
    obj: &serde_json::Map<String, Value>,
) -> Result<(), ConsorsOfficeError> {
    if let Some(value) = obj.get("script") {
        if let Some(script) = value.as_str() {
            equation.script = script.to_string();
        }
    }
    if let Some(value) = obj.get("fontSize") {
        if let Some(size) = value.as_i64() {
            equation.base_size = HwpUnit::new(size as i32);
        }
    }
    if let Some(value) = obj.get("color") {
        if let Some(raw) = value.as_u64() {
            equation.color = ColorRef::from_hwp_bgr(raw as u32);
        }
    }
    if let Some(width) = unit_from_patch(obj, "width")? {
        equation.width = width;
    }
    if let Some(height) = unit_from_patch(obj, "height")? {
        equation.height = height;
    }
    if let Some(value) = optional_bool(obj, "treatAsChar")? {
        equation.treat_as_char = value;
    }
    Ok(())
}

fn clipboard_payload(control: &InlineControl) -> Result<(String, Value), ConsorsOfficeError> {
    let text = match control {
        InlineControl::Equation(equation) => equation.script.clone(),
        InlineControl::Table(table) => format!("[표 {}x{}]", table.rows.len(), table.col_count),
        InlineControl::Picture(_) => "[그림]".to_string(),
        InlineControl::Shape(shape) => {
            let text = shape
                .paragraphs
                .iter()
                .map(Paragraph::plain_text)
                .collect::<Vec<_>>()
                .join("\n");
            if text.is_empty() {
                "[도형]".to_string()
            } else {
                text
            }
        }
        InlineControl::TextBox(text_box) => text_box
            .paragraphs
            .iter()
            .map(Paragraph::plain_text)
            .collect::<Vec<_>>()
            .join("\n"),
        InlineControl::Chart(chart) => {
            if chart.title.is_empty() {
                "[차트]".to_string()
            } else {
                chart.title.clone()
            }
        }
        InlineControl::Emf(_) => "[개체]".to_string(),
        _ => "[개체]".to_string(),
    };
    let serialized = serde_json::to_value(control).map_err(|err| {
        ConsorsOfficeError::CorruptedContainer(format!("개체 직렬화 오류: {err}"))
    })?;
    Ok((text, serialized))
}
