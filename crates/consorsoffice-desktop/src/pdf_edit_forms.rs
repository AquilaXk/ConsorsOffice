//! Interactive `/AcroForm` preservation and `applicant` / `department` field updates in the PDF
//! studio (PD-245).
//!
//! Existing `/Subtype /Widget` fields (`/Tx`, `/Btn`, `/Ch`) on kept pages are carried over into
//! the output page's `/Annots` and `/Catalog /AcroForm /Fields`. When `WireForm` sets `applicant`
//! or `department`, matching `/Tx` fields have their `/V` value and `/AP /N` appearance XObject
//! updated (drawn by the shell with bundled Noto Sans KR so Korean glyphs render in every viewer);
//! if no field matches a non-empty value, an interactive `/Tx` widget is added on the first page.

use crate::pdf_edit_budget::{Deadline, MAX_FORM_FIELDS, MAX_TOTAL_ANNOTS, MAX_WIDGET_OVERLAYS};
use crate::pdf_edit_inspect::open_pdf;
use crate::pdf_edit_overlay::upright_matrix;
use crate::pdf_edit_preserve::{decode_pdf_text, read_shifted_rect};
use crate::pdf_edit_wire::{OverlayKind, OverlayMaker, PagePlan, WireForm, WireFormField};
use crate::pdf_extract::{extract, ExtractionQuery};
use hayro_syntax::object::{Array, Dict, Name, ObjectIdentifier};
use hayro_syntax::Pdf as ReadPdf;
use pdf_writer::types::{AnnotationFlags, AnnotationType, FieldFlags, FieldType};
use pdf_writer::{Chunk, Content, Finish, Name as WName, Pdf, Rect, Ref, Str, TextStr};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;

const MAX_FIELD_DEPTH: usize = 16;
const MAX_FIELD_VALUE_CHARS: usize = 2_048;
const MAX_NAME_CHARS: usize = 256;
pub(crate) const DEFAULT_DA: &[u8] = b"/Helv 10 Tf 0 g";
pub(crate) const EO_LABELED_TAG: &str = "eo_labeled";
/// PDF Field Flags bits (ISO 32000-1 Table 226 & 228).
pub(crate) const FF_RADIO: u32 = 1 << 15;
const FF_PUSHBUTTON: u32 = 1 << 16;
const FF_EDIT: u32 = 1 << 18;

/// Widget normal appearance written into `/AP /N`.
pub(crate) enum WidgetAp {
    Stream(Ref),
    ButtonStates {
        on_name: Vec<u8>,
        on_ref: Ref,
        off_ref: Ref,
    },
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum FormRole {
    Applicant,
    Department,
}

#[derive(Clone)]
pub(crate) enum SavedValue {
    None,
    Text(String),
    Name(Vec<u8>),
}

pub(crate) struct InheritedField {
    pub(crate) field_type: FieldType,
    pub(crate) leaf_name: String,
    pub(crate) full_name: String,
    pub(crate) alt_name: String,
    pub(crate) mapping_name: String,
    pub(crate) flags: u32,
    pub(crate) value: SavedValue,
    pub(crate) default_value: SavedValue,
    pub(crate) da: Option<Vec<u8>>,
    pub(crate) quadding: Option<i32>,
    pub(crate) max_len: Option<i32>,
    pub(crate) options: Vec<String>,
    pub(crate) opt_pairs: Vec<(String, String)>,
    pub(crate) selected_index: Option<i32>,
    pub(crate) ap_normal_states: Vec<Vec<u8>>,
}

/// Geometry of an output page needed to place or rotate widget appearances.
#[derive(Clone, Copy)]
pub struct PageGeom {
    pub width: f32,
    pub height: f32,
    pub rotate: u16,
    pub page_ref: Ref,
}

impl PageGeom {
    fn shown_size(self) -> (f32, f32) {
        if self.rotate % 180 == 90 {
            (self.height, self.width)
        } else {
            (self.width, self.height)
        }
    }
}

/// Result of preserving and updating interactive form fields across all output pages.
pub struct FormBuildOutput {
    pub field_refs: Vec<Ref>,
    pub helv_font_ref: Option<Ref>,
    pub need_appearances: bool,
    /// Widgets of a kind that is not written (a signature field), for a warning.
    pub skipped_fields: usize,
}

pub(crate) type WidgetCacheKey = (u32, u32, OverlayKind);

pub(crate) fn widget_cache_key(w: f32, h: f32, kind: OverlayKind) -> WidgetCacheKey {
    #[allow(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "non-negative scaled dimensions fit in u32"
    )]
    let q = |v: f32| (v * 100.0).round() as u32;
    (q(w), q(h), kind)
}

/// Preserves existing `/AcroForm` widgets on each output page, applies `form` updates, adds missing
/// studio fields on page 1, and appends widget references to `page_annots`.
#[expect(
    clippy::too_many_arguments,
    reason = "PDF form builder takes geometry and object tables explicitly"
)]
pub fn process_forms(
    out: &mut Pdf,
    next: &mut Ref,
    parsed: &BTreeMap<usize, ReadPdf>,
    pages: &[PagePlan],
    geoms: &[PageGeom],
    page_annots: &mut [Vec<Ref>],
    form: &WireForm,
    fields: &[WireFormField],
    redactions_by_page: &HashMap<usize, Vec<[f32; 4]>>,
    make_overlay: &mut OverlayMaker<'_>,
    total_annots: &mut usize,
    deadline: &Deadline,
) -> Result<FormBuildOutput, String> {
    let mut field_refs = Vec::new();
    let mut used_names: HashSet<String> = HashSet::new();
    let mut widget_cache: HashMap<WidgetCacheKey, Ref> = HashMap::new();
    let (mut matched_applicant, mut matched_dept) = (false, false);
    let (mut wrote_custom_ap, mut needs_viewer_ap) = (false, false);
    let mut helv_ref: Option<Ref> = None;
    let mut skipped_fields = 0usize;
    let mut radio_targets: HashMap<String, (String, bool)> = HashMap::new();

    for (out_idx, (plan, geom)) in pages.iter().zip(geoms).enumerate() {
        deadline.check()?;
        let Some(pdf) = parsed.get(&plan.source) else {
            continue;
        };
        let Some(src_page) = pdf.pages().get(plan.index) else {
            continue;
        };
        let Some(annots) = src_page.raw().get::<Array<'_>>(b"Annots") else {
            continue;
        };
        let crop = src_page.intersected_crop_box();
        #[allow(
            clippy::cast_possible_truncation,
            reason = "PDF crop-box coordinates are stored in f32"
        )]
        let (dx, dy) = (-(crop.x0 as f32), -(crop.y0 as f32));

        let page_redacts = redactions_by_page
            .get(&out_idx)
            .map_or(&[][..], Vec::as_slice);

        for annot in annots.iter::<Dict<'_>>() {
            if annot.get::<Name<'_>>(b"Subtype").as_ref().map(Name::as_str) != Some("Widget") {
                continue;
            }
            let Some(rect) = read_shifted_rect(&annot, dx, dy) else {
                continue;
            };
            if page_redacts
                .iter()
                .any(|&r| crate::pdf_edit_redact::rects_intersect(rect, r))
            {
                continue;
            }
            let Some(mut field) = read_inherited_field(&annot)? else {
                skipped_fields += 1;
                continue;
            };
            if field_refs.len() >= MAX_FORM_FIELDS {
                return Err(format!(
                    "PDF 양식 필드 수가 한도({MAX_FORM_FIELDS})를 초과합니다."
                ));
            }
            let role = match_field_role(&field);
            let mut ap_stream: Option<WidgetAp> = None;

            if field.field_type == FieldType::Text {
                let mut update: Option<(&str, OverlayKind)> = None;
                if role == Some(FormRole::Applicant) {
                    matched_applicant = true;
                    update = form.applicant.as_deref().map(|val| {
                        let kind = if field.mapping_name == EO_LABELED_TAG {
                            OverlayKind::ApplicantLabeled
                        } else {
                            OverlayKind::ApplicantField
                        };
                        (val, kind)
                    });
                } else if role == Some(FormRole::Department) {
                    matched_dept = true;
                    update = form.department.as_deref().map(|val| {
                        let kind = if field.mapping_name == EO_LABELED_TAG {
                            OverlayKind::DepartmentLabeled
                        } else {
                            OverlayKind::DepartmentField
                        };
                        (val, kind)
                    });
                }
                if update.is_none() {
                    update = match_generic_field(fields, &field).map(|(index, request)| {
                        (request.value.as_str(), OverlayKind::GenericField(index))
                    });
                }
                if let Some((val, kind)) = update {
                    validate_text_max_len(&field, val)?;
                    field.value = SavedValue::Text(val.to_string());
                    ap_stream = Some(WidgetAp::Stream(build_widget_ap(
                        out,
                        next,
                        rect,
                        geom.rotate,
                        val,
                        kind,
                        &mut widget_cache,
                        make_overlay,
                    )?));
                    wrote_custom_ap = true;
                }
            } else if field.field_type == FieldType::Button {
                if let Some((_, request)) = match_generic_field(fields, &field) {
                    let resolved = resolve_button_value(&field, request.value.as_str())?;
                    let is_radio = (field.flags & FF_RADIO) != 0;
                    if is_radio {
                        let entry = radio_targets
                            .entry(field.full_name.clone())
                            .or_insert_with(|| (request.value.clone(), false));
                        if resolved.as_slice() != b"Off" {
                            entry.1 = true;
                        }
                    }
                    let on_name = if resolved.as_slice() != b"Off" {
                        resolved.clone()
                    } else {
                        first_button_on_state(&field)
                    };
                    field.value = SavedValue::Name(resolved);
                    let (on_ref, off_ref) = build_button_ap_streams(out, next, rect, is_radio);
                    ap_stream = Some(WidgetAp::ButtonStates {
                        on_name,
                        on_ref,
                        off_ref,
                    });
                    wrote_custom_ap = true;
                }
            } else if field.field_type == FieldType::Choice {
                if let Some((index, request)) = match_generic_field(fields, &field) {
                    let (chosen, sel_idx) = resolve_choice_value(&field, request.value.as_str())?;
                    field.value = SavedValue::Text(chosen.clone());
                    field.selected_index = sel_idx;
                    ap_stream = Some(WidgetAp::Stream(build_widget_ap(
                        out,
                        next,
                        rect,
                        geom.rotate,
                        &chosen,
                        OverlayKind::GenericField(index),
                        &mut widget_cache,
                        make_overlay,
                    )?));
                    wrote_custom_ap = true;
                }
            }

            if ap_stream.is_none() {
                ap_stream =
                    fallback_ascii_ap(out, next, &mut helv_ref, &field, rect).map(WidgetAp::Stream);
                if ap_stream.is_none()
                    && matches!(&field.value, SavedValue::Text(s) if !s.is_empty())
                {
                    needs_viewer_ap = true;
                }
            }

            let unique_name = allocate_field_name(&field, &mut used_names);
            let annot_flags = annot
                .get::<u32>(b"F")
                .map(AnnotationFlags::from_bits_truncate)
                .unwrap_or(AnnotationFlags::PRINT);
            let widget_ref = write_merged_widget(
                out,
                next,
                &field,
                &unique_name,
                rect,
                annot_flags,
                geom.page_ref,
                ap_stream,
            );
            *total_annots += 1;
            if *total_annots > MAX_TOTAL_ANNOTS {
                return Err(format!(
                    "문서 전체의 주석 수가 한도({MAX_TOTAL_ANNOTS})를 초과합니다."
                ));
            }
            page_annots[out_idx].push(widget_ref);
            field_refs.push(widget_ref);
        }
    }

    for (name, (requested, matched)) in radio_targets {
        if !is_button_off_alias(&requested) && !matched {
            return Err(format!(
                "PDF 라디오 버튼 필드 '{name}'에 허용되지 않은 상태('{requested}')입니다."
            ));
        }
    }

    if let Some(&first_geom) = geoms.first() {
        let add_app =
            !matched_applicant && form.applicant.as_deref().is_some_and(|v| !v.is_empty());
        let add_dept = !matched_dept && form.department.as_deref().is_some_and(|v| !v.is_empty());
        let mut slot = 0usize;
        for (should_add, name, alt, value_opt, kind) in [
            (
                add_dept,
                "department",
                "부서",
                form.department.as_deref(),
                OverlayKind::DepartmentLabeled,
            ),
            (
                add_app,
                "applicant",
                "신청인",
                form.applicant.as_deref(),
                OverlayKind::ApplicantLabeled,
            ),
        ] {
            if !should_add {
                continue;
            }
            let value = value_opt.unwrap_or_default();
            if field_refs.len() >= MAX_FORM_FIELDS {
                return Err(format!(
                    "PDF 양식 필드 수가 한도({MAX_FORM_FIELDS})를 초과합니다."
                ));
            }
            let rect = new_widget_rect(first_geom, slot);
            slot += 1;
            let ap_ref = build_widget_ap(
                out,
                next,
                rect,
                first_geom.rotate,
                value,
                kind,
                &mut widget_cache,
                make_overlay,
            )?;
            wrote_custom_ap = true;
            let spec = InheritedField {
                field_type: FieldType::Text,
                leaf_name: name.to_string(),
                full_name: name.to_string(),
                alt_name: alt.to_string(),
                mapping_name: EO_LABELED_TAG.to_string(),
                flags: 0,
                value: SavedValue::Text(value.to_string()),
                default_value: SavedValue::None,
                da: None,
                quadding: None,
                max_len: None,
                options: Vec::new(),
                opt_pairs: Vec::new(),
                selected_index: None,
                ap_normal_states: Vec::new(),
            };
            let unique_name = allocate_field_name(&spec, &mut used_names);
            let widget_ref = write_merged_widget(
                out,
                next,
                &spec,
                &unique_name,
                rect,
                AnnotationFlags::PRINT,
                first_geom.page_ref,
                Some(WidgetAp::Stream(ap_ref)),
            );
            *total_annots += 1;
            if *total_annots > MAX_TOTAL_ANNOTS {
                return Err(format!(
                    "문서 전체의 주석 수가 한도({MAX_TOTAL_ANNOTS})를 초과합니다."
                ));
            }
            page_annots[0].push(widget_ref);
            field_refs.push(widget_ref);
        }
    }

    if !field_refs.is_empty() && helv_ref.is_none() {
        let f = next.bump();
        out.type1_font(f).base_font(WName(b"Helvetica"));
        helv_ref = Some(f);
    }

    Ok(FormBuildOutput {
        field_refs,
        helv_font_ref: helv_ref,
        need_appearances: needs_viewer_ap && !wrote_custom_ap,
        skipped_fields,
    })
}

/// Writes `/Catalog /AcroForm` when `forms.field_refs` is non-empty.
pub fn write_catalog_acroform(
    catalog: &mut pdf_writer::writers::Catalog<'_>,
    forms: &FormBuildOutput,
) {
    if forms.field_refs.is_empty() {
        return;
    }
    let mut acro = catalog.form();
    acro.fields(forms.field_refs.iter().copied())
        .default_appearance(Str(DEFAULT_DA));
    if forms.need_appearances {
        acro.pair(WName(b"NeedAppearances"), true);
    }
    if let Some(helv) = forms.helv_font_ref {
        acro.default_resources().fonts().pair(WName(b"Helv"), helv);
    }
    acro.finish();
}

pub(crate) fn read_inherited_field(widget: &Dict<'_>) -> Result<Option<InheritedField>, String> {
    let mut chain: Vec<Dict<'_>> = Vec::with_capacity(4);
    let mut seen = HashSet::new();
    let mut cur = Some(widget.clone());
    while let Some(d) = cur {
        if chain.len() >= MAX_FIELD_DEPTH {
            return Err(format!(
                "PDF 양식 필드 계층이 허용 깊이({MAX_FIELD_DEPTH}단계)를 초과합니다."
            ));
        }
        if d.obj_id().is_some_and(|id| !seen.insert(id)) {
            return Err("PDF 양식 필드 계층에 순환 참조가 있습니다.".to_string());
        }
        if let Some(parent_ref) = d.get_ref(b"Parent") {
            if seen.contains(&ObjectIdentifier::from(parent_ref)) {
                return Err("PDF 양식 필드 계층에 순환 참조가 있습니다.".to_string());
            }
        }
        let next_parent = d.get::<Dict<'_>>(b"Parent");
        chain.push(d);
        cur = next_parent;
    }
    let pick_name_key = |key: &[u8]| -> Option<String> {
        chain
            .iter()
            .find_map(|d| d.get::<Name<'_>>(key).map(|n| n.as_str().to_string()))
    };
    let field_type = match pick_name_key(b"FT").as_deref() {
        Some("Tx") => FieldType::Text,
        Some("Btn") => FieldType::Button,
        Some("Ch") => FieldType::Choice,
        // Cryptographic `/Sig` byte-range signatures cannot survive object renumbering.
        _ => return Ok(None),
    };
    let mut parts: Vec<String> = chain
        .iter()
        .rev()
        .filter_map(|d| {
            d.get::<hayro_syntax::object::String<'_>>(b"T")
                .map(|s| decode_pdf_text(s.as_bytes(), false, MAX_NAME_CHARS))
                .filter(|s| !s.is_empty())
        })
        .collect();
    let leaf_name = parts.last().cloned().unwrap_or_default();
    if parts.is_empty() {
        parts.push("field".to_string());
    }
    let full_name = parts.join("_");
    let alt_name = chain
        .iter()
        .find_map(|d| {
            d.get::<hayro_syntax::object::String<'_>>(b"TU")
                .map(|s| decode_pdf_text(s.as_bytes(), false, MAX_NAME_CHARS))
        })
        .unwrap_or_default();
    let mapping_name = chain
        .iter()
        .find_map(|d| {
            d.get::<hayro_syntax::object::String<'_>>(b"TM")
                .map(|s| decode_pdf_text(s.as_bytes(), false, MAX_NAME_CHARS))
        })
        .unwrap_or_default();
    let flags = chain.iter().find_map(|d| d.get::<u32>(b"Ff")).unwrap_or(0);
    let value = chain
        .iter()
        .find_map(|d| read_saved_value(d, b"V"))
        .unwrap_or(SavedValue::None);
    let default_value = chain
        .iter()
        .find_map(|d| read_saved_value(d, b"DV"))
        .unwrap_or(SavedValue::None);
    let da = chain.iter().find_map(|d| {
        d.get::<hayro_syntax::object::String<'_>>(b"DA")
            .map(|s| s.as_bytes().to_vec())
    });
    let quadding = chain.iter().find_map(|d| d.get::<i32>(b"Q"));
    let max_len = chain.iter().find_map(|d| d.get::<i32>(b"MaxLen"));
    let mut options = Vec::new();
    let mut opt_pairs = Vec::new();
    if let Some(arr) = chain.iter().find_map(|d| d.get::<Array<'_>>(b"Opt")) {
        for item in arr.iter::<hayro_syntax::object::Object<'_>>().take(256) {
            match item {
                hayro_syntax::object::Object::String(s) => {
                    let text = decode_pdf_text(s.as_bytes(), false, MAX_NAME_CHARS);
                    options.push(text.clone());
                    opt_pairs.push((text.clone(), text));
                }
                hayro_syntax::object::Object::Array(pair) => {
                    let parts: Vec<String> = pair
                        .iter::<hayro_syntax::object::String<'_>>()
                        .take(2)
                        .map(|s| decode_pdf_text(s.as_bytes(), false, MAX_NAME_CHARS))
                        .collect();
                    if let Some(export) = parts.first() {
                        let display = parts.get(1).unwrap_or(export).clone();
                        options.push(display.clone());
                        opt_pairs.push((export.clone(), display));
                    }
                }
                _ => {}
            }
        }
    }
    let selected_index = chain
        .iter()
        .find_map(|d| d.get::<Array<'_>>(b"I"))
        .and_then(|arr| arr.iter::<i32>().next());
    let ap_normal_states = widget
        .get::<Dict<'_>>(b"AP")
        .and_then(|ap| ap.get::<Dict<'_>>(b"N"))
        .map(|n_dict| {
            n_dict
                .keys()
                .take(64)
                .map(|k| k.as_ref().to_vec())
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();

    Ok(Some(InheritedField {
        field_type,
        leaf_name,
        full_name,
        alt_name,
        mapping_name,
        flags,
        value,
        default_value,
        da,
        quadding,
        max_len,
        options,
        opt_pairs,
        selected_index,
        ap_normal_states,
    }))
}

pub(crate) fn validate_text_max_len(field: &InheritedField, val: &str) -> Result<(), String> {
    if let Some(max_len) = field.max_len.filter(|&m| m > 0) {
        if val.chars().count() > max_len as usize {
            return Err(format!(
                "PDF 양식 필드 '{}'의 최대 길이({max_len}자)를 초과했습니다.",
                field.full_name
            ));
        }
    }
    Ok(())
}

pub(crate) fn is_button_off_alias(raw: &str) -> bool {
    matches!(
        raw.trim().to_ascii_lowercase().as_str(),
        "" | "off" | "false" | "0" | "no" | "unchecked" | "아니오"
    )
}

fn is_button_on_alias(raw: &str) -> bool {
    matches!(
        raw.trim().to_ascii_lowercase().as_str(),
        "true" | "1" | "on" | "yes" | "checked" | "예"
    )
}

pub(crate) fn first_button_on_state(field: &InheritedField) -> Vec<u8> {
    field
        .ap_normal_states
        .iter()
        .find(|s| s.as_slice() != b"Off")
        .cloned()
        .unwrap_or_else(|| b"Yes".to_vec())
}

/// Resolves a `/Btn` field update (checkbox or radio button) into its PDF Name state bytes,
/// failing closed on pushbuttons or invalid checkbox state names.
pub(crate) fn resolve_button_value(
    field: &InheritedField,
    raw_value: &str,
) -> Result<Vec<u8>, String> {
    if (field.flags & FF_PUSHBUTTON) != 0 {
        return Err(format!(
            "PDF 푸시 버튼 필드 '{}'에는 값을 채울 수 없습니다.",
            field.full_name
        ));
    }
    let trimmed = raw_value.trim();
    if is_button_off_alias(trimmed) {
        return Ok(b"Off".to_vec());
    }
    let is_radio = (field.flags & FF_RADIO) != 0;
    let wanted_bytes = trimmed.strip_prefix('/').unwrap_or(trimmed).as_bytes();
    if let Some(found) = field.ap_normal_states.iter().find(|state| {
        state.as_slice() != b"Off"
            && (state.as_slice() == wanted_bytes || state.eq_ignore_ascii_case(wanted_bytes))
    }) {
        return Ok(found.clone());
    }
    if is_button_on_alias(trimmed) {
        return Ok(first_button_on_state(field));
    }
    if is_radio {
        return Ok(b"Off".to_vec());
    }
    let has_known_on = field
        .ap_normal_states
        .iter()
        .any(|s| s.as_slice() != b"Off");
    if has_known_on {
        return Err(format!(
            "PDF 버튼 필드 '{}'에 허용되지 않은 상태('{trimmed}')입니다.",
            field.full_name
        ));
    }
    // Custom ON state name when the source widget had no explicit `/AP /N` dictionary.
    if wanted_bytes.is_empty()
        || wanted_bytes.len() > 64
        || wanted_bytes.iter().any(|&b| b <= 0x20 || b >= 0x7F)
    {
        return Err(format!(
            "PDF 버튼 필드 '{}'에 허용되지 않은 상태('{trimmed}')입니다.",
            field.full_name
        ));
    }
    Ok(wanted_bytes.to_vec())
}

/// Resolves a `/Ch` (ComboBox / ListBox) value against `/Opt`, failing closed when `/Opt` is
/// present and the field does not set `Ff` `EDIT` (`1 << 18`).
pub(crate) fn resolve_choice_value(
    field: &InheritedField,
    raw_value: &str,
) -> Result<(String, Option<i32>), String> {
    let trimmed = raw_value.trim();
    if trimmed.is_empty() {
        return Ok((String::new(), None));
    }
    if !field.opt_pairs.is_empty() {
        if let Some((idx, (export, _))) = field
            .opt_pairs
            .iter()
            .enumerate()
            .find(|(_, (exp, disp))| exp == trimmed || disp == trimmed)
            .or_else(|| {
                let low = trimmed.to_lowercase();
                field.opt_pairs.iter().enumerate().find(|(_, (exp, disp))| {
                    exp.to_lowercase() == low || disp.to_lowercase() == low
                })
            })
        {
            return Ok((export.clone(), i32::try_from(idx).ok()));
        }
        if (field.flags & FF_EDIT) == 0 {
            return Err(format!(
                "PDF 선택 양식 필드 '{}'에 허용되지 않은 값('{trimmed}')입니다.",
                field.full_name
            ));
        }
    }
    Ok((trimmed.to_string(), None))
}

/// Builds vector `/AP /N` ON and OFF appearance streams for a checkbox or radio button widget.
pub(crate) fn build_button_ap_streams(
    out: &mut Chunk,
    next: &mut Ref,
    rect: [f32; 4],
    is_radio: bool,
) -> (Ref, Ref) {
    let (rw, rh) = ((rect[2] - rect[0]).max(4.0), (rect[3] - rect[1]).max(4.0));
    let pad = (rw.min(rh) * 0.14).clamp(1.0, 3.0);

    let mut off = Content::new();
    off.save_state()
        .set_fill_rgb(1.0, 1.0, 1.0)
        .set_stroke_rgb(0.25, 0.25, 0.25)
        .set_line_width(1.0)
        .rect(0.5, 0.5, (rw - 1.0).max(1.0), (rh - 1.0).max(1.0))
        .fill_nonzero_and_stroke()
        .restore_state();
    let off_ref = next.bump();
    out.form_xobject(off_ref, &off.finish())
        .bbox(Rect::new(0.0, 0.0, rw, rh));

    let mut on = Content::new();
    on.save_state()
        .set_fill_rgb(1.0, 1.0, 1.0)
        .set_stroke_rgb(0.25, 0.25, 0.25)
        .set_line_width(1.0)
        .rect(0.5, 0.5, (rw - 1.0).max(1.0), (rh - 1.0).max(1.0))
        .fill_nonzero_and_stroke();
    if is_radio {
        let inset = (rw.min(rh) * 0.28).clamp(1.5, 6.0);
        on.set_fill_rgb(0.06, 0.09, 0.16)
            .rect(
                inset,
                inset,
                (rw - inset * 2.0).max(1.0),
                (rh - inset * 2.0).max(1.0),
            )
            .fill_nonzero();
    } else {
        on.set_stroke_rgb(0.06, 0.09, 0.16)
            .set_line_width((rw.min(rh) * 0.14).clamp(1.2, 2.5))
            .move_to(pad + rw * 0.12, rh * 0.50)
            .line_to(rw * 0.42, pad + rh * 0.14)
            .line_to(rw - pad - rw * 0.10, rh - pad - rh * 0.12)
            .stroke();
    }
    on.restore_state();
    let on_ref = next.bump();
    out.form_xobject(on_ref, &on.finish())
        .bbox(Rect::new(0.0, 0.0, rw, rh));
    (on_ref, off_ref)
}

fn read_saved_value(dict: &Dict<'_>, key: &[u8]) -> Option<SavedValue> {
    if let Some(s) = dict.get::<hayro_syntax::object::String<'_>>(key) {
        return Some(SavedValue::Text(decode_pdf_text(
            s.as_bytes(),
            true,
            MAX_FIELD_VALUE_CHARS,
        )));
    }
    dict.get::<Name<'_>>(key)
        .map(|n| SavedValue::Name(n.as_ref().to_vec()))
}

/// Finds the generic form edit request whose name matches the field's PDF or displayed name.
pub(crate) fn match_generic_field<'a>(
    fields: &'a [WireFormField],
    field: &InheritedField,
) -> Option<(usize, &'a WireFormField)> {
    fields.iter().enumerate().find(|(_, request)| {
        let wanted = request.name.trim();
        if wanted.is_empty() {
            return false;
        }
        if [&field.full_name, &field.leaf_name, &field.alt_name]
            .iter()
            .any(|name| form_name_eq(wanted, name))
        {
            return true;
        }
        false
    })
}

fn form_name_eq(a: &str, b: &str) -> bool {
    let a = a.trim();
    let b = b.trim();
    if a.is_empty() || b.is_empty() {
        return false;
    }
    if a == b || a.to_lowercase() == b.to_lowercase() {
        return true;
    }
    let normalize = |text: &str| {
        text.chars()
            .map(|ch| match ch {
                '.' | ' ' => '_',
                other => other.to_ascii_lowercase(),
            })
            .collect::<String>()
    };
    normalize(a) == normalize(b)
}

pub(crate) fn match_field_role(field: &InheritedField) -> Option<FormRole> {
    for raw in [&field.leaf_name, &field.full_name, &field.alt_name] {
        let lower = raw.trim().to_ascii_lowercase();
        if lower.is_empty() {
            continue;
        }
        let tail = lower
            .rsplit_once(['.', '_'])
            .map_or(lower.as_str(), |(_, t)| t);
        if matches!(
            tail,
            "applicant" | "신청인" | "성명" | "이름" | "신청자" | "작성자"
        ) {
            return Some(FormRole::Applicant);
        }
        if matches!(tail, "dept" | "department" | "부서" | "부서명" | "소속") {
            return Some(FormRole::Department);
        }
    }
    None
}

pub(crate) fn allocate_field_name(field: &InheritedField, used: &mut HashSet<String>) -> String {
    let base: String = field
        .full_name
        .chars()
        .map(|c| if c == '.' || c.is_control() { '_' } else { c })
        .collect();
    let base = if base.is_empty() {
        "field".to_string()
    } else {
        base
    };
    if used.insert(base.clone()) {
        return base;
    }
    for n in 2..=10_000 {
        let candidate = format!("{base}_{n}");
        if used.insert(candidate.clone()) {
            return candidate;
        }
    }
    base
}

pub(crate) fn new_widget_rect(geom: PageGeom, slot: usize) -> [f32; 4] {
    let (shown_w, shown_h) = geom.shown_size();
    let box_w = (shown_w - 72.0).clamp(64.0, 180.0);
    let box_h = 20.0_f32.min((shown_h * 0.12).max(12.0));
    let x0 = 36.0_f32.min((shown_w - box_w) * 0.5).max(4.0);
    let base_y = 24.0_f32.min((shown_h - box_h * 2.5).max(4.0));
    #[allow(
        clippy::cast_precision_loss,
        reason = "small bounded slot index converts exactly to f32"
    )]
    let y0 = base_y + (slot as f32) * (box_h + 4.0);
    let (x1, y1) = (x0 + box_w, y0 + box_h);
    let m = upright_matrix(geom.rotate, geom.width, geom.height);
    let map = |x: f32, y: f32| (m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]);
    let (ax, ay) = map(x0, y0);
    let (bx, by) = map(x1, y1);
    [ax.min(bx), ay.min(by), ax.max(bx), ay.max(by)]
}

#[expect(
    clippy::too_many_arguments,
    reason = "PDF form builder takes geometry and object tables explicitly"
)]
pub(crate) fn build_widget_ap(
    out: &mut Chunk,
    next: &mut Ref,
    rect: [f32; 4],
    rotate: u16,
    value: &str,
    kind: OverlayKind,
    cache: &mut HashMap<WidgetCacheKey, Ref>,
    make_overlay: &mut OverlayMaker<'_>,
) -> Result<Ref, String> {
    let (rw, rh) = ((rect[2] - rect[0]).max(1.0), (rect[3] - rect[1]).max(1.0));
    if value.is_empty() {
        let empty_ref = next.bump();
        out.form_xobject(empty_ref, b"")
            .bbox(Rect::new(0.0, 0.0, rw, rh));
        return Ok(empty_ref);
    }
    let (shown_w, shown_h) = if rotate % 180 == 90 {
        (rh, rw)
    } else {
        (rw, rh)
    };
    let key = widget_cache_key(shown_w, shown_h, kind);
    let inner_ref = if let Some(&cached) = cache.get(&key) {
        cached
    } else {
        if cache.len() >= MAX_WIDGET_OVERLAYS {
            return Err(format!(
                "양식 필드 모양 수가 한도({MAX_WIDGET_OVERLAYS})를 초과합니다."
            ));
        }
        let bytes = Arc::new(make_overlay(shown_w, shown_h, kind)?);
        let pdf = open_pdf(&bytes)?;
        let copied = extract(
            &pdf,
            Box::new(|| next.bump()),
            &[ExtractionQuery::new_xobject(0)],
        )
        .map_err(|_| "양식 필드 모양을 복사하지 못했습니다.".to_string())?;
        out.extend(&copied.chunk);
        let form_ref = copied
            .root_refs
            .into_iter()
            .next()
            .and_then(Result::ok)
            .ok_or("양식 필드 모양을 복사하지 못했습니다.")?;
        cache.insert(key, form_ref);
        form_ref
    };
    if rotate == 0 || rotate == 360 {
        return Ok(inner_ref);
    }
    let wrap_ref = next.bump();
    let mut content = Content::new();
    content
        .save_state()
        .transform(upright_matrix(rotate, rw, rh))
        .x_object(WName(b"Fm0"))
        .restore_state();
    let stream = content.finish();
    let mut form = out.form_xobject(wrap_ref, &stream);
    form.bbox(Rect::new(0.0, 0.0, rw, rh));
    form.resources().x_objects().pair(WName(b"Fm0"), inner_ref);
    form.finish();
    Ok(wrap_ref)
}

pub(crate) fn fallback_ascii_ap(
    out: &mut Chunk,
    next: &mut Ref,
    helv_ref: &mut Option<Ref>,
    field: &InheritedField,
    rect: [f32; 4],
) -> Option<Ref> {
    let SavedValue::Text(text) = &field.value else {
        return None;
    };
    if text.is_empty() || !text.is_ascii() || field.field_type != FieldType::Text {
        return None;
    }
    let font_ref = *helv_ref.get_or_insert_with(|| {
        let f = next.bump();
        out.type1_font(f).base_font(WName(b"Helvetica"));
        f
    });
    let (rw, rh) = ((rect[2] - rect[0]).max(1.0), (rect[3] - rect[1]).max(1.0));
    let font_size = (rh * 0.58).clamp(7.0, 12.0);
    let baseline = (rh - font_size) * 0.5 + font_size * 0.15;
    let mut content = Content::new();
    content
        .begin_text()
        .set_font(WName(b"Helv"), font_size)
        .next_line(3.0, baseline.max(2.0))
        .show(Str(text.as_bytes()))
        .end_text();
    let ap_ref = next.bump();
    let stream = content.finish();
    let mut form = out.form_xobject(ap_ref, &stream);
    form.bbox(Rect::new(0.0, 0.0, rw, rh));
    form.resources().fonts().pair(WName(b"Helv"), font_ref);
    form.finish();
    Some(ap_ref)
}

#[expect(
    clippy::too_many_arguments,
    reason = "PDF form builder takes geometry and object tables explicitly"
)]
pub(crate) fn write_merged_widget(
    out: &mut Chunk,
    next: &mut Ref,
    field: &InheritedField,
    unique_name: &str,
    rect: [f32; 4],
    annot_flags: AnnotationFlags,
    page_ref: Ref,
    ap_stream: Option<WidgetAp>,
) -> Ref {
    let widget_ref = next.bump();
    let mut f = out.form_field(widget_ref);
    f.field_type(field.field_type)
        .partial_name(TextStr(unique_name))
        .field_flags(FieldFlags::from_bits_truncate(field.flags));
    if !field.alt_name.is_empty() {
        f.alternate_name(TextStr(&field.alt_name));
    }
    if !field.mapping_name.is_empty() {
        f.mapping_name(TextStr(&field.mapping_name));
    }
    let da = field.da.as_deref().unwrap_or(DEFAULT_DA);
    if matches!(field.field_type, FieldType::Text | FieldType::Choice) {
        f.vartext_default_appearance(Str(da));
        if let Some(q) = field.quadding {
            f.pair(WName(b"Q"), q.clamp(0, 2));
        }
    }
    if let Some(max_len) = field.max_len.filter(|&m| m > 0) {
        if field.field_type == FieldType::Text {
            f.text_max_len(max_len);
        }
    }
    if field.field_type == FieldType::Choice {
        if !field.opt_pairs.is_empty() {
            let mut opt_arr = f.insert(WName(b"Opt")).array();
            for (exp, disp) in &field.opt_pairs {
                if exp == disp {
                    opt_arr.item(TextStr(exp));
                } else {
                    let mut pair = opt_arr.push().array();
                    pair.item(TextStr(exp));
                    pair.item(TextStr(disp));
                    pair.finish();
                }
            }
            opt_arr.finish();
        } else if !field.options.is_empty() {
            f.choice_options()
                .options(field.options.iter().map(|s| TextStr(s)));
        }
        if let Some(idx) = field.selected_index {
            f.insert(WName(b"I")).array().item(idx);
        }
    }
    write_field_value(&mut f, b"V", &field.value);
    write_field_value(&mut f, b"DV", &field.default_value);

    let mut annot = f.into_annotation();
    annot
        .subtype(AnnotationType::Widget)
        .rect(Rect::new(rect[0], rect[1], rect[2], rect[3]))
        .flags(annot_flags)
        .page(page_ref);
    if let SavedValue::Name(state) = &field.value {
        if field.field_type == FieldType::Button {
            annot.appearance_state(WName(state));
        }
    }
    match ap_stream {
        Some(WidgetAp::Stream(ap_ref)) => {
            annot.appearance().normal().stream(ap_ref);
        }
        Some(WidgetAp::ButtonStates {
            on_name,
            on_ref,
            off_ref,
        }) => {
            let mut ap = annot.appearance();
            let mut normal = ap.normal().streams();
            normal.pair(WName(&on_name), on_ref);
            normal.pair(WName(b"Off"), off_ref);
            normal.finish();
            ap.finish();
        }
        None => {}
    }
    annot.finish();
    widget_ref
}

fn write_field_value(field: &mut pdf_writer::writers::Field<'_>, key: &[u8], value: &SavedValue) {
    match value {
        SavedValue::None => {}
        SavedValue::Text(s) => {
            field.pair(WName(key), TextStr(s));
        }
        SavedValue::Name(n) => {
            field.pair(WName(key), WName(n));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pdf_edit_engine::InProcessEngine;
    use crate::pdf_edit_fixtures::read;
    use crate::pdf_edit_session::EditSession;
    use crate::pdf_fonts::tests::bundled_only_db;

    fn engine_with_font() -> InProcessEngine {
        InProcessEngine::new(Arc::new(bundled_only_db().unwrap_or_default()))
    }

    /// Builds a PDF containing `/Tx` (with MaxLen=16), `/Btn` checkbox, `/Btn` 2-option radio
    /// group, `/Btn` pushbutton, and `/Ch` dropdown (with `[export, display]` `/Opt` pairs),
    /// optionally tagged with `/StructTreeRoot` to exercise incremental save too.
    fn multi_type_acroform_pdf(tagged: bool) -> Vec<u8> {
        let mut pdf = Pdf::new();
        let cat = Ref::new(1);
        let pages = Ref::new(2);
        let page = Ref::new(3);
        let cs = Ref::new(4);
        let font = Ref::new(5);
        let f_tx = Ref::new(6);
        let f_cb = Ref::new(7);
        let f_radio_parent = Ref::new(8);
        let f_radio_a = Ref::new(9);
        let f_radio_b = Ref::new(10);
        let f_push = Ref::new(11);
        let f_ch = Ref::new(12);
        let f_ch_edit = Ref::new(13);
        let ap_on = Ref::new(14);
        let ap_off = Ref::new(15);
        let ap_ra = Ref::new(16);
        let ap_rb = Ref::new(17);
        let struct_root = Ref::new(18);

        let mut catalog = pdf.catalog(cat);
        catalog.pages(pages);
        if tagged {
            catalog.pair(WName(b"StructTreeRoot"), struct_root);
        }
        {
            let mut acro = catalog.form();
            acro.fields([f_tx, f_cb, f_radio_parent, f_push, f_ch, f_ch_edit])
                .default_appearance(Str(DEFAULT_DA));
            acro.default_resources().fonts().pair(WName(b"Helv"), font);
            acro.finish();
        }
        catalog.finish();

        if tagged {
            let mut sr = pdf.indirect(struct_root).dict();
            sr.pair(WName(b"Type"), WName(b"StructTreeRoot"));
            sr.finish();
        }

        pdf.pages(pages).kids([page]).count(1);
        pdf.type1_font(font).base_font(WName(b"Helvetica"));
        pdf.stream(cs, b"q Q");
        for r in [ap_on, ap_off, ap_ra, ap_rb] {
            pdf.form_xobject(r, b"")
                .bbox(Rect::new(0.0, 0.0, 14.0, 14.0));
        }

        // /Tx with MaxLen=16
        {
            let mut f = pdf.form_field(f_tx);
            f.field_type(FieldType::Text)
                .partial_name(TextStr("contract_id"))
                .text_max_len(16)
                .vartext_default_appearance(Str(DEFAULT_DA));
            f.into_annotation()
                .subtype(AnnotationType::Widget)
                .rect(Rect::new(50.0, 700.0, 220.0, 720.0))
                .flags(AnnotationFlags::PRINT)
                .page(page);
        }

        // /Btn checkbox
        {
            let mut f = pdf.form_field(f_cb);
            f.field_type(FieldType::Button)
                .partial_name(TextStr("agree_terms"))
                .pair(WName(b"V"), WName(b"Off"));
            let mut a = f.into_annotation();
            a.subtype(AnnotationType::Widget)
                .rect(Rect::new(50.0, 660.0, 66.0, 676.0))
                .flags(AnnotationFlags::PRINT)
                .appearance_state(WName(b"Off"))
                .page(page);
            let mut ap = a.appearance();
            let mut n = ap.normal().streams();
            n.pair(WName(b"Yes"), ap_on);
            n.pair(WName(b"Off"), ap_off);
            n.finish();
            ap.finish();
            a.finish();
        }

        // /Btn radio group with parent + 2 kids (OptA, OptB)
        {
            let mut p = pdf.form_field(f_radio_parent);
            p.field_type(FieldType::Button)
                .partial_name(TextStr("plan_tier"))
                .field_flags(FieldFlags::from_bits_truncate(FF_RADIO))
                .children([f_radio_a, f_radio_b])
                .pair(WName(b"V"), WName(b"Off"));
            p.finish();

            for (w_ref, on_key, on_ap, y) in [
                (f_radio_a, b"OptA".as_slice(), ap_ra, 620.0),
                (f_radio_b, b"OptB".as_slice(), ap_rb, 595.0),
            ] {
                let mut a = pdf.annotation(w_ref);
                a.subtype(AnnotationType::Widget)
                    .rect(Rect::new(50.0, y, 66.0, y + 16.0))
                    .flags(AnnotationFlags::PRINT)
                    .appearance_state(WName(b"Off"))
                    .page(page)
                    .pair(WName(b"Parent"), f_radio_parent);
                let mut ap = a.appearance();
                let mut n = ap.normal().streams();
                n.pair(WName(on_key), on_ap);
                n.pair(WName(b"Off"), ap_off);
                n.finish();
                ap.finish();
                a.finish();
            }
        }

        // /Btn pushbutton
        {
            let mut f = pdf.form_field(f_push);
            f.field_type(FieldType::Button)
                .partial_name(TextStr("submit_btn"))
                .field_flags(FieldFlags::from_bits_truncate(FF_PUSHBUTTON));
            f.into_annotation()
                .subtype(AnnotationType::Widget)
                .rect(Rect::new(50.0, 550.0, 120.0, 570.0))
                .flags(AnnotationFlags::PRINT)
                .page(page);
        }

        // /Ch strict dropdown with [export, display] pairs
        {
            let mut f = pdf.form_field(f_ch);
            f.field_type(FieldType::Choice)
                .partial_name(TextStr("region_code"))
                .vartext_default_appearance(Str(DEFAULT_DA));
            {
                let mut opt = f.insert(WName(b"Opt")).array();
                {
                    let mut p1 = opt.push().array();
                    p1.item(TextStr("KR"));
                    p1.item(TextStr("대한민국"));
                    p1.finish();
                }
                {
                    let mut p2 = opt.push().array();
                    p2.item(TextStr("US"));
                    p2.item(TextStr("미국"));
                    p2.finish();
                }
                opt.finish();
            }
            f.into_annotation()
                .subtype(AnnotationType::Widget)
                .rect(Rect::new(50.0, 500.0, 220.0, 520.0))
                .flags(AnnotationFlags::PRINT)
                .page(page);
        }

        // /Ch editable combo box (`FF_EDIT`)
        {
            let mut f = pdf.form_field(f_ch_edit);
            f.field_type(FieldType::Choice)
                .partial_name(TextStr("custom_tag"))
                .field_flags(FieldFlags::from_bits_truncate(FF_EDIT))
                .vartext_default_appearance(Str(DEFAULT_DA));
            f.choice_options()
                .options([TextStr("Draft"), TextStr("Final")]);
            f.into_annotation()
                .subtype(AnnotationType::Widget)
                .rect(Rect::new(50.0, 460.0, 220.0, 480.0))
                .flags(AnnotationFlags::PRINT)
                .page(page);
        }

        let mut pg = pdf.page(page);
        pg.parent(pages)
            .media_box(Rect::new(0.0, 0.0, 595.0, 842.0))
            .contents(cs)
            .annotations([f_tx, f_cb, f_radio_a, f_radio_b, f_push, f_ch, f_ch_edit]);
        pg.finish();
        pdf.finish()
    }

    fn read_page_widgets(bytes: &[u8]) -> Vec<(String, String, String, String)> {
        let pdf = read(bytes);
        let annots = pdf.pages()[0]
            .raw()
            .get::<Array<'_>>(b"Annots")
            .expect("annots");
        let mut out = Vec::new();
        for annot in annots.iter::<Dict<'_>>() {
            let Some(field) = read_inherited_field(&annot).unwrap() else {
                continue;
            };
            let ft = match field.field_type {
                FieldType::Text => "Tx",
                FieldType::Button => "Btn",
                FieldType::Choice => "Ch",
                _ => "Other",
            };
            let val = match field.value {
                SavedValue::None => String::new(),
                SavedValue::Text(s) => s,
                SavedValue::Name(n) => format!("/{}", String::from_utf8_lossy(&n)),
            };
            let ap_state = annot
                .get::<Name<'_>>(b"AS")
                .map(|n| format!("/{}", n.as_str()))
                .unwrap_or_default();
            out.push((field.full_name, ft.to_string(), val, ap_state));
        }
        out
    }

    #[test]
    fn acroform_tx_btn_and_ch_fields_round_trip_on_rewrite_and_incremental_paths() {
        let eng = engine_with_font();
        for tagged in [false, true] {
            let src = multi_type_acroform_pdf(tagged);
            let mut session = EditSession::open(src, &eng).expect("open");
            session
                .set_form_fields(&[
                    WireFormField {
                        name: "contract_id".into(),
                        value: "2027-KR-01".into(),
                    },
                    WireFormField {
                        name: "agree_terms".into(),
                        value: "true".into(),
                    },
                    WireFormField {
                        name: "plan_tier".into(),
                        value: "OptB".into(),
                    },
                    WireFormField {
                        name: "region_code".into(),
                        value: "대한민국".into(),
                    },
                    WireFormField {
                        name: "custom_tag".into(),
                        value: "직접입력".into(),
                    },
                ])
                .expect("set fields");
            let built = session.render(None, &eng).expect("render");
            let widgets = read_page_widgets(&built.bytes);

            assert!(
                widgets
                    .iter()
                    .any(|(n, ft, v, _)| n == "contract_id" && ft == "Tx" && v == "2027-KR-01"),
                "tagged={tagged}: {widgets:?}"
            );
            assert!(
                widgets.iter().any(|(n, ft, v, a)| {
                    n == "agree_terms" && ft == "Btn" && v == "/Yes" && a == "/Yes"
                }),
                "tagged={tagged}: {widgets:?}"
            );
            assert!(
                widgets
                    .iter()
                    .any(|(n, ft, _, a)| n.starts_with("plan_tier") && ft == "Btn" && a == "/OptB"),
                "tagged={tagged}: {widgets:?}"
            );
            assert!(
                widgets
                    .iter()
                    .any(|(n, ft, _, a)| n.starts_with("plan_tier") && ft == "Btn" && a == "/Off"),
                "tagged={tagged}: {widgets:?}"
            );
            assert!(
                widgets
                    .iter()
                    .any(|(n, ft, v, _)| n == "region_code" && ft == "Ch" && v == "KR"),
                "tagged={tagged}: {widgets:?}"
            );
            assert!(
                widgets
                    .iter()
                    .any(|(n, ft, v, _)| n == "custom_tag" && ft == "Ch" && v == "직접입력"),
                "tagged={tagged}: {widgets:?}"
            );

            // Selecting the first radio widget ("OptA") must keep shared parent /V == "/OptA"
            // instead of letting the second unselected sibling ("OptB") overwrite /V with /Off.
            let mut s_first_radio =
                EditSession::open(multi_type_acroform_pdf(tagged), &eng).expect("open");
            s_first_radio
                .set_form_fields(&[WireFormField {
                    name: "plan_tier".into(),
                    value: "OptA".into(),
                }])
                .expect("set OptA");
            let built_first = s_first_radio.render(None, &eng).expect("render OptA");
            let radio_widgets: Vec<_> = read_page_widgets(&built_first.bytes)
                .into_iter()
                .filter(|(n, ft, _, _)| n.starts_with("plan_tier") && ft == "Btn")
                .collect();
            assert_eq!(radio_widgets.len(), 2, "tagged={tagged}: {radio_widgets:?}");
            assert!(
                radio_widgets
                    .iter()
                    .any(|(_, _, v, a)| v == "/OptA" && a == "/OptA"),
                "tagged={tagged}: OptA widget must have /V=/OptA and /AS=/OptA: {radio_widgets:?}"
            );
            assert!(
                radio_widgets.iter().any(|(_, _, v, a)| {
                    a == "/Off" && (!tagged || v == "/OptA")
                }),
                "tagged={tagged}: unselected sibling must keep /AS=/Off without clobbering parent /V=/OptA: {radio_widgets:?}"
            );
        }
    }

    #[test]
    fn acroform_fail_closed_on_maxlen_pushbutton_invalid_choice_and_invalid_button_state() {
        let eng = engine_with_font();
        for tagged in [false, true] {
            // /Tx exceeding MaxLen=16
            let mut s1 = EditSession::open(multi_type_acroform_pdf(tagged), &eng).unwrap();
            s1.set_form_fields(&[WireFormField {
                name: "contract_id".into(),
                value: "12345678901234567".into(),
            }])
            .unwrap();
            assert!(s1.render(None, &eng).is_err(), "MaxLen overflow must fail");

            // /Btn pushbutton refused
            let mut s2 = EditSession::open(multi_type_acroform_pdf(tagged), &eng).unwrap();
            s2.set_form_fields(&[WireFormField {
                name: "submit_btn".into(),
                value: "Yes".into(),
            }])
            .unwrap();
            assert!(s2.render(None, &eng).is_err(), "pushbutton fill must fail");

            // /Ch non-editable choice with unknown value refused
            let mut s3 = EditSession::open(multi_type_acroform_pdf(tagged), &eng).unwrap();
            s3.set_form_fields(&[WireFormField {
                name: "region_code".into(),
                value: "MARS".into(),
            }])
            .unwrap();
            assert!(s3.render(None, &eng).is_err(), "invalid choice must fail");

            // /Btn checkbox with unknown state name refused
            let mut s4 = EditSession::open(multi_type_acroform_pdf(tagged), &eng).unwrap();
            s4.set_form_fields(&[WireFormField {
                name: "agree_terms".into(),
                value: "BogusState".into(),
            }])
            .unwrap();
            assert!(
                s4.render(None, &eng).is_err(),
                "invalid checkbox state must fail"
            );

            // /Btn radio group with unknown state name refused on both rewrite & incremental paths
            let mut s5 = EditSession::open(multi_type_acroform_pdf(tagged), &eng).unwrap();
            s5.set_form_fields(&[WireFormField {
                name: "plan_tier".into(),
                value: "BOGUS".into(),
            }])
            .unwrap();
            assert!(
                s5.render(None, &eng).is_err(),
                "tagged={tagged}: invalid radio state must fail closed"
            );
        }
    }
}
