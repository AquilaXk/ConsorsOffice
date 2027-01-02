//! In-memory structural editing operations on [`OssPresentation`] with clean re-emission into a
//! validated [`PageLayerTree`].
//!
//! Supports:
//! - Updating a text run's content by `source_node_id`
//! - Moving or resizing a shape, group, table, or picture bounding box by `source_node_id`
//! - Reordering slides via a validated permutation

use crate::paint_ir::{PageLayerTree, RectPt};
use crate::ConsorsOfficeError;

use super::model::{OssPresentation, ParagraphModel, SlideElement};
use super::render::{render_presentation_to_page_layer_tree, SlideRenderOptions};

impl OssPresentation {
    /// Updates the text of the text run identified by `source_node_id` across all slides (shapes,
    /// groups, tables, and inherited elements).
    pub fn update_text_run(
        &mut self,
        source_node_id: &str,
        new_text: impl Into<String>,
    ) -> Result<(), ConsorsOfficeError> {
        let target_id = source_node_id.trim();
        if target_id.is_empty() {
            return Err(ConsorsOfficeError::InvalidArgument(
                "source_node_id가 비어 있습니다.".to_string(),
            ));
        }
        let replacement = new_text.into();
        for slide in &mut self.slides {
            if update_run_in_elements(&mut slide.elements, target_id, &replacement)
                || update_run_in_elements(&mut slide.inherited_elements, target_id, &replacement)
            {
                return Ok(());
            }
        }
        Err(ConsorsOfficeError::InvalidArgument(format!(
            "텍스트 런 source_node_id('{target_id}')를 찾을 수 없습니다."
        )))
    }

    /// Sets the bounding box (in points) of the shape, group, table, or picture identified by
    /// `source_node_id`. Fails closed on non-finite or negative dimensions.
    pub fn set_element_bbox(
        &mut self,
        source_node_id: &str,
        new_bbox_pt: RectPt,
    ) -> Result<(), ConsorsOfficeError> {
        if !new_bbox_pt.is_valid()
            || new_bbox_pt.x.abs() > 1_000_000.0
            || new_bbox_pt.y.abs() > 1_000_000.0
            || new_bbox_pt.width > 1_000_000.0
            || new_bbox_pt.height > 1_000_000.0
        {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "유효하지 않은 도형 경계 상자입니다: {new_bbox_pt:?}"
            )));
        }
        let target_id = source_node_id.trim();
        if target_id.is_empty() {
            return Err(ConsorsOfficeError::InvalidArgument(
                "source_node_id가 비어 있습니다.".to_string(),
            ));
        }
        for slide in &mut self.slides {
            if set_bbox_in_elements(&mut slide.elements, target_id, new_bbox_pt)
                || set_bbox_in_elements(&mut slide.inherited_elements, target_id, new_bbox_pt)
            {
                return Ok(());
            }
        }
        Err(ConsorsOfficeError::InvalidArgument(format!(
            "요소 source_node_id('{target_id}')를 찾을 수 없습니다."
        )))
    }

    /// Translates the bounding box of the element identified by `source_node_id` by `(dx_pt, dy_pt)`.
    /// Fails closed on empty IDs, non-finite deltas, or post-move coordinates outside `±1_000_000 pt`.
    pub fn move_element_by(
        &mut self,
        source_node_id: &str,
        dx_pt: f64,
        dy_pt: f64,
    ) -> Result<(), ConsorsOfficeError> {
        if !dx_pt.is_finite() || !dy_pt.is_finite() {
            return Err(ConsorsOfficeError::InvalidArgument(
                "이동 오프셋(dx_pt, dy_pt)은 유한한 실수여야 합니다.".to_string(),
            ));
        }
        let target_id = source_node_id.trim();
        if target_id.is_empty() {
            return Err(ConsorsOfficeError::InvalidArgument(
                "source_node_id가 비어 있습니다.".to_string(),
            ));
        }
        for slide in &mut self.slides {
            if let Some(res) = move_bbox_in_elements(&mut slide.elements, target_id, dx_pt, dy_pt) {
                return res;
            }
            if let Some(res) =
                move_bbox_in_elements(&mut slide.inherited_elements, target_id, dx_pt, dy_pt)
            {
                return res;
            }
        }
        Err(ConsorsOfficeError::InvalidArgument(format!(
            "요소 source_node_id('{target_id}')를 찾을 수 없습니다."
        )))
    }

    /// Reorders slides according to `new_order`, where each entry is the original 0-based slide
    /// index. Fails closed unless `new_order` is an exact permutation of `0..self.slides.len()`.
    pub fn reorder_slides(&mut self, new_order: &[usize]) -> Result<(), ConsorsOfficeError> {
        let len = self.slides.len();
        if new_order.len() != len {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "슬라이드 순서 길이({})가 현재 슬라이드 수({len})와 일치하지 않습니다.",
                new_order.len()
            )));
        }
        let mut seen = vec![false; len];
        for &idx in new_order {
            if idx >= len || seen[idx] {
                return Err(ConsorsOfficeError::InvalidArgument(format!(
                    "슬라이드 순서에 유효하지 않거나 중복된 인덱스({idx})가 포함되어 있습니다."
                )));
            }
            seen[idx] = true;
        }
        let old = std::mem::take(&mut self.slides);
        let mut slots: Vec<Option<_>> = old.into_iter().map(Some).collect();
        let mut reordered = Vec::with_capacity(len);
        for &idx in new_order {
            if let Some(slide) = slots[idx].take() {
                reordered.push(slide);
            }
        }
        self.slides = reordered;
        Ok(())
    }

    /// Renders this presentation (including any applied structural edits) into a validated
    /// [`PageLayerTree`].
    pub fn to_page_layer_tree(
        &self,
        options: &SlideRenderOptions,
    ) -> Result<PageLayerTree, ConsorsOfficeError> {
        render_presentation_to_page_layer_tree(self, options)
    }
}

fn update_run_in_paragraphs(
    paragraphs: &mut [ParagraphModel],
    target_id: &str,
    new_text: &str,
) -> bool {
    for para in paragraphs {
        for run in &mut para.runs {
            if run.source_node_id == target_id {
                run.text = new_text.to_string();
                return true;
            }
        }
    }
    false
}

fn update_run_in_elements(elements: &mut [SlideElement], target_id: &str, new_text: &str) -> bool {
    for el in elements {
        match el {
            SlideElement::Shape(shape) => {
                if update_run_in_paragraphs(&mut shape.paragraphs, target_id, new_text) {
                    return true;
                }
            }
            SlideElement::Group(group) => {
                if update_run_in_elements(&mut group.children, target_id, new_text) {
                    return true;
                }
            }
            SlideElement::Table(tbl) => {
                for row in &mut tbl.rows {
                    for cell in &mut row.cells {
                        if update_run_in_paragraphs(&mut cell.paragraphs, target_id, new_text) {
                            return true;
                        }
                    }
                }
            }
            SlideElement::Picture(_) => {}
        }
    }
    false
}

fn set_bbox_in_elements(elements: &mut [SlideElement], target_id: &str, new_bbox: RectPt) -> bool {
    for el in elements {
        match el {
            SlideElement::Shape(shape) => {
                if shape.source_node_id == target_id {
                    shape.bbox_pt = new_bbox;
                    return true;
                }
            }
            SlideElement::Group(group) => {
                if group.source_node_id == target_id {
                    group.bbox_pt = new_bbox;
                    return true;
                }
                if set_bbox_in_elements(&mut group.children, target_id, new_bbox) {
                    return true;
                }
            }
            SlideElement::Table(tbl) => {
                if tbl.source_node_id == target_id {
                    tbl.bbox_pt = new_bbox;
                    return true;
                }
            }
            SlideElement::Picture(pic) => {
                if pic.source_node_id == target_id {
                    pic.bbox_pt = new_bbox;
                    return true;
                }
            }
        }
    }
    false
}

fn try_shift_rect(rect: &mut RectPt, dx: f64, dy: f64) -> Result<(), ConsorsOfficeError> {
    let candidate = RectPt::new(rect.x + dx, rect.y + dy, rect.width, rect.height);
    if !candidate.is_valid()
        || candidate.x.abs() > 1_000_000.0
        || candidate.y.abs() > 1_000_000.0
        || candidate.width > 1_000_000.0
        || candidate.height > 1_000_000.0
    {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "이동 후 도형 경계 상자가 허용 범위(±1_000_000 pt)를 벗어났습니다: {candidate:?}"
        )));
    }
    *rect = candidate;
    Ok(())
}

fn move_bbox_in_elements(
    elements: &mut [SlideElement],
    target_id: &str,
    dx: f64,
    dy: f64,
) -> Option<Result<(), ConsorsOfficeError>> {
    for el in elements {
        match el {
            SlideElement::Shape(shape) => {
                if shape.source_node_id == target_id {
                    return Some(try_shift_rect(&mut shape.bbox_pt, dx, dy));
                }
            }
            SlideElement::Group(group) => {
                if group.source_node_id == target_id {
                    return Some(try_shift_rect(&mut group.bbox_pt, dx, dy));
                }
                if let Some(res) = move_bbox_in_elements(&mut group.children, target_id, dx, dy) {
                    return Some(res);
                }
            }
            SlideElement::Table(tbl) => {
                if tbl.source_node_id == target_id {
                    return Some(try_shift_rect(&mut tbl.bbox_pt, dx, dy));
                }
            }
            SlideElement::Picture(pic) => {
                if pic.source_node_id == target_id {
                    return Some(try_shift_rect(&mut pic.bbox_pt, dx, dy));
                }
            }
        }
    }
    None
}
