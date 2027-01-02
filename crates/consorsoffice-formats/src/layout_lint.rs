//! Document and slide layout lint diagnostics (`PD-258`): overflow, overlap, empty placeholders,
//! EMU canvas/text density budget, minimum font size floor, and master/theme style drift.

use std::collections::HashSet;

use crate::rich_document::normalize_hex_color;
use crate::rich_notes::is_deleted_run;
use crate::slide_engine::pptx::master::{
    parse_master_layout_id, valid_placeholder_indices, FOOTER_PLACEHOLDER_INDICES,
};
use crate::{
    pt_to_emu, DecodedSlide, ElementFx, RichBlock, RichDocument, RichPaper, RichParagraph,
    RichSlide, RichSlideDeck, SlideBullet, SlideElement, SlideMasterLayout, SlidePlaceholderRole,
    MAX_ELEMENTS_PER_SLIDE,
};

/// Maximum lint issues collected per report before truncating fail-closed.
pub const MAX_LINT_ISSUES: usize = 1_024;
/// Default slide canvas non-background EMU area occupancy ceiling (60%).
pub const DEFAULT_SLIDE_MAX_OCCUPANCY_PCT: f64 = 60.0;
/// Default maximum word count on a single slide.
pub const DEFAULT_SLIDE_MAX_WORDS: usize = 80;
/// Default maximum bullet count on a single slide.
pub const DEFAULT_SLIDE_MAX_BULLETS: usize = 7;
/// Default minimum body/content font size in typographic points (14pt).
pub const DEFAULT_SLIDE_MIN_FONT_PT: f64 = 14.0;
/// Default maximum distinct explicit font families across a slide or deck.
pub const DEFAULT_SLIDE_MAX_FONT_FAMILIES: usize = 3;

/// Configurable thresholds for [`lint_slide_deck_with_config`].
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SlideLintConfig {
    pub max_occupancy_pct: f64,
    pub max_words_per_slide: usize,
    pub max_bullets_per_slide: usize,
    pub min_font_pt: f64,
    pub max_font_families: usize,
}

impl Default for SlideLintConfig {
    fn default() -> Self {
        Self {
            max_occupancy_pct: DEFAULT_SLIDE_MAX_OCCUPANCY_PCT,
            max_words_per_slide: DEFAULT_SLIDE_MAX_WORDS,
            max_bullets_per_slide: DEFAULT_SLIDE_MAX_BULLETS,
            min_font_pt: DEFAULT_SLIDE_MIN_FONT_PT,
            max_font_families: DEFAULT_SLIDE_MAX_FONT_FAMILIES,
        }
    }
}

const DEFAULT_A4_MARGIN_PT: f64 = 56.7;
const TWIPS_PER_PT: f64 = 20.0;
const EMU_PER_PT: f64 = 12_700.0;
const MAX_MERGE_CHECK_LIMIT: usize = 4_096;

const DEFAULT_PLACEHOLDER_PROMPTS: [&str; 6] = [
    "제목을 입력하려면 클릭하십시오",
    "부제목을 입력하려면 클릭하십시오",
    "텍스트를 입력하려면 클릭하십시오",
    "Click to add title",
    "Click to add subtitle",
    "Click to add text",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum LayoutIssueKind {
    Overflow,
    Overlap,
    EmptyPlaceholder,
    DensityBudgetExceeded,
    FontFloorViolation,
    MasterStyleDrift,
}

impl LayoutIssueKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Overflow => "overflow",
            Self::Overlap => "overlap",
            Self::EmptyPlaceholder => "emptyPlaceholder",
            Self::DensityBudgetExceeded => "densityBudgetExceeded",
            Self::FontFloorViolation => "fontFloorViolation",
            Self::MasterStyleDrift => "masterStyleDrift",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LayoutIssue {
    pub kind: LayoutIssueKind,
    pub page_or_slide: usize,
    pub block_index: Option<usize>,
    pub target_id: String,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct LayoutLintReport {
    pub issues: Vec<LayoutIssue>,
    pub overflow_count: usize,
    pub overlap_count: usize,
    pub empty_placeholder_count: usize,
    pub density_budget_count: usize,
    pub font_floor_count: usize,
    pub master_drift_count: usize,
    pub truncated: bool,
}

impl LayoutLintReport {
    #[inline]
    fn push(&mut self, issue: LayoutIssue) -> bool {
        if self.issues.len() >= MAX_LINT_ISSUES {
            self.truncated = true;
            return false;
        }
        match issue.kind {
            LayoutIssueKind::Overflow => self.overflow_count += 1,
            LayoutIssueKind::Overlap => self.overlap_count += 1,
            LayoutIssueKind::EmptyPlaceholder => self.empty_placeholder_count += 1,
            LayoutIssueKind::DensityBudgetExceeded => self.density_budget_count += 1,
            LayoutIssueKind::FontFloorViolation => self.font_floor_count += 1,
            LayoutIssueKind::MasterStyleDrift => self.master_drift_count += 1,
        }
        self.issues.push(issue);
        true
    }
}

/// Checks for `{{...}}` template/mail-merge tokens with 1..=64 non-whitespace chars and no newlines.
///
/// One left-to-right pass (PD-262): the first `}}` after an opener is remembered while openers move
/// past it, and an opener whose inner text holds another `{{` hands over to that opener, so a text of
/// many unclosed openers is not rescanned from every one of them.
#[inline]
pub fn contains_template_token(text: &str) -> bool {
    let mut pos = 0usize;
    let mut close_cache: Option<usize> = None;
    while let Some(open_rel) = text[pos..].find("{{") {
        let inner_start = pos + open_rel + 2;
        let close = match close_cache.filter(|&c| c >= inner_start) {
            Some(c) => c,
            None => match text[inner_start..].find("}}") {
                Some(c) => inner_start + c,
                None => return false,
            },
        };
        close_cache = Some(close);
        let inner = &text[inner_start..close];
        if let Some(nested) = inner.find("{{") {
            pos = inner_start + nested;
            continue;
        }
        if !inner.contains(['\n', '\r']) {
            let non_ws = inner
                .chars()
                .filter(|c| !c.is_whitespace())
                .take(65)
                .count();
            if (1..=64).contains(&non_ws) {
                return true;
            }
        }
        pos = close + 2;
    }
    false
}

#[inline]
fn is_default_placeholder_prompt(trimmed: &str) -> bool {
    DEFAULT_PLACEHOLDER_PROMPTS
        .iter()
        .any(|prompt| trimmed.eq_ignore_ascii_case(prompt))
}

#[inline]
fn estimate_wrapped_lines(text: &str, avail_w: f64, font_pt: f64) -> usize {
    let trimmed = text.trim_end_matches(['\r', '\n']);
    let mut lines = 0usize;
    for raw_seg in trimmed.split('\n') {
        let seg = raw_seg.strip_suffix('\r').unwrap_or(raw_seg);
        lines += 1;
        if seg.is_empty() {
            continue;
        }
        let mut line_w = 0.0f64;
        if seg.is_ascii() {
            let cw = font_pt * 0.55;
            for _ in seg.bytes() {
                if line_w > 0.0 && line_w + cw > avail_w + 1e-6 {
                    lines += 1;
                    line_w = cw;
                } else {
                    line_w += cw;
                }
            }
        } else {
            for ch in seg.chars() {
                let cw = if ch.is_ascii() {
                    font_pt * 0.55
                } else {
                    font_pt
                };
                if line_w > 0.0 && line_w + cw > avail_w + 1e-6 {
                    lines += 1;
                    line_w = cw;
                } else {
                    line_w += cw;
                }
            }
        }
    }
    lines
}

fn check_legacy_bullets(
    report: &mut LayoutLintReport,
    slide_no: usize,
    bullets: &[String],
) -> bool {
    let mut bullet_lines = 0usize;
    let mut body_chars = 0usize;
    for b in bullets {
        body_chars += b.chars().count();
        if !b.trim().is_empty() {
            bullet_lines += b.lines().count().max(1);
        }
    }
    if bullet_lines > 10 || body_chars > 500 {
        return report.push(LayoutIssue {
            kind: LayoutIssueKind::Overflow,
            page_or_slide: slide_no,
            block_index: None,
            target_id: format!("slide-{slide_no}-body"),
            message: format!(
                "슬라이드 {slide_no} 본문 글머리가 허용량({bullet_lines}줄, {body_chars}자)을 초과해 넘칠 수 있습니다."
            ),
        });
    }
    true
}

#[derive(Clone, Copy)]
struct SweepBox {
    x0: f64,
    y0: f64,
    x1: f64,
    y1: f64,
    orig_idx: usize,
}

fn check_slide_overlaps(
    report: &mut LayoutLintReport,
    slide_no: usize,
    slide: &RichSlide,
    stage_area: f64,
) -> bool {
    let limit = slide.elements.len().min(MAX_ELEMENTS_PER_SLIDE);
    if limit < 2 {
        return true;
    }
    let mut boxes: Vec<SweepBox> = Vec::with_capacity(limit);
    for (orig_idx, el) in slide.elements.iter().take(limit).enumerate() {
        let r = el.rect();
        if !r.x.is_finite() || !r.y.is_finite() || !r.w.is_finite() || !r.h.is_finite() {
            continue;
        }
        if matches!(el, SlideElement::Shape { .. }) && r.w * r.h >= stage_area * 0.90 {
            continue;
        }
        boxes.push(SweepBox {
            x0: r.x,
            y0: r.y,
            x1: r.x + r.w,
            y1: r.y + r.h,
            orig_idx,
        });
    }
    if boxes.len() < 2 {
        return true;
    }
    boxes.sort_by(|a, b| a.x0.total_cmp(&b.x0).then(a.orig_idx.cmp(&b.orig_idx)));

    for (p, &a) in boxes.iter().enumerate() {
        for &b in &boxes[(p + 1)..] {
            if b.x0 >= a.x1 - 1.0 {
                break;
            }
            let ix = a.x1.min(b.x1) - a.x0.max(b.x0);
            if ix <= 1.0 {
                continue;
            }
            let iy = a.y1.min(b.y1) - a.y0.max(b.y0);
            if iy <= 1.0 {
                continue;
            }
            let area = ix * iy;
            if area <= 4.0 {
                continue;
            }
            let (first, second) = if a.orig_idx < b.orig_idx {
                (a.orig_idx, b.orig_idx)
            } else {
                (b.orig_idx, a.orig_idx)
            };
            let id_a = slide.elements[first].id();
            let id_b = slide.elements[second].id();
            if !report.push(LayoutIssue {
                kind: LayoutIssueKind::Overlap,
                page_or_slide: slide_no,
                block_index: None,
                target_id: id_a.to_string(),
                message: format!(
                    "슬라이드 {slide_no} 개체 '{id_a}'와 '{id_b}'가 {area:.1}pt² 영역에서 겹쳤습니다."
                ),
            }) {
                return false;
            }
        }
    }
    true
}

fn lint_slide_element(
    report: &mut LayoutLintReport,
    slide_no: usize,
    el: &SlideElement,
    stage_w: f64,
    stage_h: f64,
) -> bool {
    let r = el.rect();
    let out_of_stage = !r.x.is_finite()
        || !r.y.is_finite()
        || !r.w.is_finite()
        || !r.h.is_finite()
        || r.x < -0.5
        || r.y < -0.5
        || r.x + r.w > stage_w + 0.5
        || r.y + r.h > stage_h + 0.5;
    if out_of_stage
        && !report.push(LayoutIssue {
            kind: LayoutIssueKind::Overflow,
            page_or_slide: slide_no,
            block_index: None,
            target_id: el.id().to_string(),
            message: format!(
                "슬라이드 {slide_no} 개체 '{}'가 스테이지 경계({stage_w:.0}x{stage_h:.0}pt) 밖으로 벗어났습니다.",
                el.id()
            ),
        })
    {
        return false;
    }

    match el {
        SlideElement::TextBox {
            id,
            rect,
            text,
            font_size_pt,
            ..
        } => {
            let trimmed = text.trim();
            if trimmed.is_empty()
                || is_default_placeholder_prompt(trimmed)
                || contains_template_token(text)
            {
                if !report.push(LayoutIssue {
                    kind: LayoutIssueKind::EmptyPlaceholder,
                    page_or_slide: slide_no,
                    block_index: None,
                    target_id: id.clone(),
                    message: format!(
                        "슬라이드 {slide_no} 글상자 '{id}'에 미입력 또는 치환되지 않은 자리표시자가 있습니다."
                    ),
                }) {
                    return false;
                }
            } else {
                let font_pt = if font_size_pt.is_finite() && *font_size_pt > 0.0 {
                    *font_size_pt
                } else {
                    18.0
                };
                let avail_w = (rect.w - 12.0).max(12.0);
                let lines = estimate_wrapped_lines(text, avail_w, font_pt);
                let est_h = lines as f64 * (font_pt * 1.25);
                if est_h > rect.h + font_pt * 0.35
                    && !report.push(LayoutIssue {
                        kind: LayoutIssueKind::Overflow,
                        page_or_slide: slide_no,
                        block_index: None,
                        target_id: id.clone(),
                        message: format!(
                            "슬라이드 {slide_no} 글상자 '{id}' 텍스트 예상 높이({est_h:.1}pt)가 상자 높이({:.1}pt)를 초과했습니다.",
                            rect.h
                        ),
                    })
                {
                    return false;
                }
            }
        }
        SlideElement::Shape {
            id,
            rect,
            text,
            font_size_pt,
            ..
        } => {
            if !text.trim().is_empty() {
                let font_pt = if font_size_pt.is_finite() && *font_size_pt > 0.0 {
                    *font_size_pt
                } else {
                    16.0
                };
                let avail_w = (rect.w - 12.0).max(12.0);
                let lines = estimate_wrapped_lines(text, avail_w, font_pt);
                let est_h = lines as f64 * (font_pt * 1.25);
                if est_h > rect.h + font_pt * 0.35
                    && !report.push(LayoutIssue {
                        kind: LayoutIssueKind::Overflow,
                        page_or_slide: slide_no,
                        block_index: None,
                        target_id: id.clone(),
                        message: format!(
                            "슬라이드 {slide_no} 도형 '{id}' 내부 텍스트가 높이({:.1}pt)를 초과했습니다.",
                            rect.h
                        ),
                    })
                {
                    return false;
                }
            }
        }
        SlideElement::Table { id, rect, rows, .. } => {
            let need_h = rows.len() as f64 * 16.0;
            if need_h > rect.h + 4.0
                && !report.push(LayoutIssue {
                    kind: LayoutIssueKind::Overflow,
                    page_or_slide: slide_no,
                    block_index: None,
                    target_id: id.clone(),
                    message: format!(
                        "슬라이드 {slide_no} 표 '{id}' 행 높이({need_h:.1}pt)가 상자 높이({:.1}pt)를 초과했습니다.",
                        rect.h
                    ),
                })
            {
                return false;
            }
        }
        SlideElement::Image { .. } | SlideElement::Chart { .. } => {}
    }
    true
}

#[inline]
fn is_numbered_chrome_placeholder(lower: &str, prefix: &str) -> bool {
    lower
        .strip_prefix(prefix)
        .is_some_and(|rest| !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit()))
}

#[inline]
fn is_footer_placeholder_label(label: &str) -> bool {
    let trimmed = label.trim();
    let lower = trimmed.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "footer"
            | "ftr"
            | "footer placeholder"
            | "date"
            | "dt"
            | "date placeholder"
            | "sldnum"
            | "slide-number"
            | "slide_number"
            | "slidenumber"
            | "slide number"
            | "slide number placeholder"
    ) || matches!(trimmed, "꼬리말" | "바닥글" | "슬라이드 번호" | "날짜")
        || is_numbered_chrome_placeholder(&lower, "footer placeholder ")
        || is_numbered_chrome_placeholder(&lower, "date placeholder ")
        || is_numbered_chrome_placeholder(&lower, "slide number placeholder ")
}

/// Computes exact 2D union area (in EMU²) of clipped non-background rectangles `[x0, y0, x1, y1]`
/// using a deterministic sweep-line so overlapping shapes are never double-counted.
fn union_emu_area(rects: &[(u64, u64, u64, u64)]) -> u128 {
    if rects.is_empty() {
        return 0;
    }
    let mut xs: Vec<u64> = Vec::with_capacity(rects.len() * 2);
    for &(x0, _, x1, _) in rects {
        if x1 > x0 {
            xs.push(x0);
            xs.push(x1);
        }
    }
    xs.sort_unstable();
    xs.dedup();
    if xs.len() < 2 {
        return 0;
    }
    let mut intervals: Vec<(u64, u64)> = Vec::with_capacity(rects.len());
    let mut total: u128 = 0;
    for pair in xs.windows(2) {
        let (xa, xb) = (pair[0], pair[1]);
        let dx = u128::from(xb - xa);
        if dx == 0 {
            continue;
        }
        intervals.clear();
        for &(x0, y0, x1, y1) in rects {
            if x0 <= xa && x1 >= xb && y1 > y0 {
                intervals.push((y0, y1));
            }
        }
        if intervals.is_empty() {
            continue;
        }
        intervals.sort_unstable();
        let mut covered_y: u128 = 0;
        let (mut cur_s, mut cur_e) = intervals[0];
        for &(s, e) in &intervals[1..] {
            if s <= cur_e {
                if e > cur_e {
                    cur_e = e;
                }
            } else {
                covered_y = covered_y.saturating_add(u128::from(cur_e - cur_s));
                cur_s = s;
                cur_e = e;
            }
        }
        covered_y = covered_y.saturating_add(u128::from(cur_e - cur_s));
        total = total.saturating_add(dx.saturating_mul(covered_y));
    }
    total
}

#[inline]
fn is_footer_placeholder_element(el_id: &str, fx: Option<&ElementFx>) -> bool {
    if fx
        .and_then(|f| f.placeholder_idx)
        .is_some_and(|idx| FOOTER_PLACEHOLDER_INDICES.contains(&idx))
    {
        return true;
    }
    if is_footer_placeholder_label(el_id) {
        return true;
    }
    fx.and_then(|f| f.name.as_deref())
        .is_some_and(is_footer_placeholder_label)
}

#[inline]
fn is_explicit_font_name(raw: &str) -> bool {
    let trimmed = raw.trim();
    !trimmed.is_empty() && !trimmed.starts_with('+')
}

fn check_slide_density(
    report: &mut LayoutLintReport,
    slide_no: usize,
    slide: &RichSlide,
    stage_w: f64,
    stage_h: f64,
    canvas_area_emu: u128,
    config: SlideLintConfig,
) -> bool {
    let stage_area = stage_w * stage_h;
    let mut clipped_rects: Vec<(u64, u64, u64, u64)> =
        Vec::with_capacity(slide.elements.len().min(MAX_ELEMENTS_PER_SLIDE));
    let mut word_count = slide.title.split_whitespace().count();
    let mut bullet_count = 0usize;
    for b in &slide.bullets {
        if !b.trim().is_empty() {
            bullet_count += 1;
            word_count += b.split_whitespace().count();
        }
    }

    for el in slide.elements.iter().take(MAX_ELEMENTS_PER_SLIDE) {
        if slide.ext.is_element_hidden(el.id()) {
            continue;
        }
        let r = el.rect();
        if r.x.is_finite()
            && r.y.is_finite()
            && r.w.is_finite()
            && r.h.is_finite()
            && r.w > 0.0
            && r.h > 0.0
        {
            let is_bg_layer = matches!(el, SlideElement::Shape { .. } | SlideElement::Image { .. })
                && r.w * r.h >= stage_area * 0.90;
            if !is_bg_layer {
                let x0 = pt_to_emu(r.x.clamp(0.0, stage_w));
                let y0 = pt_to_emu(r.y.clamp(0.0, stage_h));
                let x1 = pt_to_emu((r.x + r.w).clamp(0.0, stage_w));
                let y1 = pt_to_emu((r.y + r.h).clamp(0.0, stage_h));
                if x1 > x0 && y1 > y0 {
                    clipped_rects.push((x0, y0, x1, y1));
                }
            }
        }

        let fx = slide.ext.fx_of(el.id());
        match el {
            SlideElement::TextBox { text, .. } | SlideElement::Shape { text, .. } => {
                if let Some(paras) = fx
                    .filter(|f| !f.paragraphs.is_empty())
                    .map(|f| &f.paragraphs)
                {
                    for p in paras {
                        let mut has_text = false;
                        for run in &p.runs {
                            let w = run.text.split_whitespace().count();
                            if w > 0 {
                                has_text = true;
                                word_count += w;
                            }
                        }
                        if has_text
                            && p.para
                                .is_some_and(|pf| !matches!(pf.bullet, SlideBullet::None))
                        {
                            bullet_count += 1;
                        }
                    }
                } else {
                    word_count += text.split_whitespace().count();
                    if fx
                        .and_then(|f| f.para)
                        .is_some_and(|pf| !matches!(pf.bullet, SlideBullet::None))
                    {
                        bullet_count += text.lines().filter(|l| !l.trim().is_empty()).count();
                    }
                }
            }
            SlideElement::Table { rows, .. } => {
                for row in rows {
                    for cell in row {
                        word_count += cell.split_whitespace().count();
                    }
                }
            }
            SlideElement::Image { .. } | SlideElement::Chart { .. } => {}
        }
    }

    let occupied_emu = union_emu_area(&clipped_rects);
    if canvas_area_emu > 0 && config.max_occupancy_pct.is_finite() {
        let occupancy_pct = (occupied_emu as f64 / canvas_area_emu as f64) * 100.0;
        if occupancy_pct > config.max_occupancy_pct
            && !report.push(LayoutIssue {
                kind: LayoutIssueKind::DensityBudgetExceeded,
                page_or_slide: slide_no,
                block_index: None,
                target_id: format!("slide-{slide_no}-density"),
                message: format!(
                    "슬라이드 {slide_no}의 개체 EMU 면적 점유율({occupancy_pct:.1}%)이 권장 상한({:.0}%)을 초과했습니다.",
                    config.max_occupancy_pct
                ),
            })
        {
            return false;
        }
    }

    !((word_count > config.max_words_per_slide || bullet_count > config.max_bullets_per_slide)
        && !report.push(LayoutIssue {
            kind: LayoutIssueKind::DensityBudgetExceeded,
            page_or_slide: slide_no,
            block_index: None,
            target_id: format!("slide-{slide_no}-text-density"),
            message: format!(
                "슬라이드 {slide_no}의 텍스트 밀도({word_count}단어, 글머리 {bullet_count}개)가 권장 상한({}단어, {}개)을 초과했습니다.",
                config.max_words_per_slide, config.max_bullets_per_slide
            ),
        }))
}

fn check_slide_font_floor(
    report: &mut LayoutLintReport,
    slide_no: usize,
    slide: &RichSlide,
    config: SlideLintConfig,
) -> bool {
    if !config.min_font_pt.is_finite() || config.min_font_pt <= 0.0 {
        return true;
    }
    for el in slide.elements.iter().take(MAX_ELEMENTS_PER_SLIDE) {
        if slide.ext.is_element_hidden(el.id()) {
            continue;
        }
        let fx = slide.ext.fx_of(el.id());
        if is_footer_placeholder_element(el.id(), fx) {
            continue;
        }
        let (id, text, base_pt) = match el {
            SlideElement::TextBox {
                id,
                text,
                font_size_pt,
                ..
            }
            | SlideElement::Shape {
                id,
                text,
                font_size_pt,
                ..
            } => (id, text, *font_size_pt),
            SlideElement::Image { .. }
            | SlideElement::Table { .. }
            | SlideElement::Chart { .. } => continue,
        };

        let mut smallest_violating: Option<f64> = None;
        if let Some(paras) = fx
            .filter(|f| !f.paragraphs.is_empty())
            .map(|f| &f.paragraphs)
        {
            for p in paras {
                for run in &p.runs {
                    if run.text.trim().is_empty() {
                        continue;
                    }
                    let eff_pt = run.font_size_pt.unwrap_or(base_pt);
                    if eff_pt.is_finite() && eff_pt > 0.0 && eff_pt < config.min_font_pt {
                        smallest_violating =
                            Some(smallest_violating.map_or(eff_pt, |cur| cur.min(eff_pt)));
                    }
                }
            }
        } else if !text.trim().is_empty()
            && base_pt.is_finite()
            && base_pt > 0.0
            && base_pt < config.min_font_pt
        {
            smallest_violating = Some(base_pt);
        }

        if let Some(min_pt) = smallest_violating {
            if !report.push(LayoutIssue {
                kind: LayoutIssueKind::FontFloorViolation,
                page_or_slide: slide_no,
                block_index: None,
                target_id: id.clone(),
                message: format!(
                    "슬라이드 {slide_no} 개체 '{id}'의 글꼴 크기({min_pt:.1}pt)가 최소 권장 크기({:.0}pt)보다 작습니다.",
                    config.min_font_pt
                ),
            }) {
                return false;
            }
        }
    }
    true
}

fn check_slide_master_drift(
    report: &mut LayoutLintReport,
    slide_no: usize,
    slide: &RichSlide,
    deck: &RichSlideDeck,
    deck_fonts: &mut HashSet<String>,
    config: SlideLintConfig,
) -> bool {
    let font_scheme = deck.settings.font_scheme.as_ref();
    let color_scheme = deck.settings.color_scheme.as_ref();
    let master_defaults = deck.settings.master_defaults.as_ref();

    let mut slide_fonts: HashSet<String> = HashSet::new();
    let mut seen_ph_indices: HashSet<u32> = HashSet::new();
    let valid_ph = valid_placeholder_indices(slide.layout);
    let mut has_any_placeholder_el = false;
    let mut has_non_empty_text_el = false;

    for el in slide.elements.iter().take(MAX_ELEMENTS_PER_SLIDE) {
        if slide.ext.is_element_hidden(el.id()) {
            continue;
        }
        let fx = slide.ext.fx_of(el.id());

        if matches!(el, SlideElement::TextBox { role: Some(_), .. }) {
            has_any_placeholder_el = true;
        }
        if matches!(
            el,
            SlideElement::TextBox { text, .. } | SlideElement::Shape { text, .. } if !text.trim().is_empty()
        ) {
            has_non_empty_text_el = true;
        }

        if let Some(ph_idx) = fx.and_then(|f| f.placeholder_idx) {
            has_any_placeholder_el = true;
            if !valid_ph.contains(&ph_idx) && !FOOTER_PLACEHOLDER_INDICES.contains(&ph_idx) {
                if !report.push(LayoutIssue {
                    kind: LayoutIssueKind::MasterStyleDrift,
                    page_or_slide: slide_no,
                    block_index: None,
                    target_id: el.id().to_string(),
                    message: format!(
                        "슬라이드 {slide_no} 개체 '{}'의 자리표시자 인덱스({ph_idx})가 '{}' 레이아웃 정의와 맞지 않습니다.",
                        el.id(),
                        slide.layout.as_str()
                    ),
                }) {
                    return false;
                }
            } else if !seen_ph_indices.insert(ph_idx)
                && !report.push(LayoutIssue {
                    kind: LayoutIssueKind::MasterStyleDrift,
                    page_or_slide: slide_no,
                    block_index: None,
                    target_id: el.id().to_string(),
                    message: format!(
                        "슬라이드 {slide_no} 개체 '{}'가 이미 사용된 자리표시자 인덱스({ph_idx})를 중복 참조합니다.",
                        el.id()
                    ),
                })
            {
                return false;
            }
        }

        // Collect explicit fonts and check against theme font scheme if defined
        let mut off_theme_font: Option<String> = None;
        if let Some(fx) = fx {
            let mut inspect_font = |f: &str| {
                if !is_explicit_font_name(f) {
                    return;
                }
                let key = f.trim().to_ascii_lowercase();
                slide_fonts.insert(key.clone());
                deck_fonts.insert(key);
                if let Some(scheme) = font_scheme {
                    let allowed = [
                        scheme.major_latin.as_str(),
                        scheme.major_ea.as_str(),
                        scheme.minor_latin.as_str(),
                        scheme.minor_ea.as_str(),
                    ];
                    if !allowed.iter().any(|a| a.eq_ignore_ascii_case(f.trim()))
                        && off_theme_font.is_none()
                    {
                        off_theme_font = Some(f.trim().to_string());
                    }
                }
            };
            if let Some(f) = fx.font.as_deref() {
                inspect_font(f);
            }
            if let Some(f) = fx.east_font.as_deref() {
                inspect_font(f);
            }
            for p in &fx.paragraphs {
                for r in &p.runs {
                    if let Some(f) = r.font.as_deref() {
                        inspect_font(f);
                    }
                    if let Some(f) = r.east_font.as_deref() {
                        inspect_font(f);
                    }
                }
            }
        }
        if let Some(bad_font) = off_theme_font {
            if !report.push(LayoutIssue {
                kind: LayoutIssueKind::MasterStyleDrift,
                page_or_slide: slide_no,
                block_index: None,
                target_id: el.id().to_string(),
                message: format!(
                    "슬라이드 {slide_no} 개체 '{}'가 덱 테마 글꼴에 없는 글꼴('{bad_font}')을 사용합니다.",
                    el.id()
                ),
            }) {
                return false;
            }
        }

        // Check explicit colors against deck color scheme if defined
        if let Some(scheme) = color_scheme {
            let color_in_theme = |raw: &str| -> bool {
                let Some(hex) = normalize_hex_color(raw) else {
                    return true;
                };
                scheme.colors.iter().any(|c| c.eq_ignore_ascii_case(&hex))
                    || master_defaults
                        .and_then(|d| d.title_color.as_deref())
                        .and_then(normalize_hex_color)
                        .is_some_and(|c| c.eq_ignore_ascii_case(&hex))
                    || master_defaults
                        .and_then(|d| d.body_color.as_deref())
                        .and_then(normalize_hex_color)
                        .is_some_and(|c| c.eq_ignore_ascii_case(&hex))
            };
            let mut off_theme_color: Option<String> = None;
            let mut check_opt_clr = |opt: Option<&str>| {
                if off_theme_color.is_some() {
                    return;
                }
                if let Some(raw) = opt {
                    if !color_in_theme(raw) {
                        off_theme_color = normalize_hex_color(raw);
                    }
                }
            };
            match el {
                SlideElement::TextBox { color, fill, .. } => {
                    check_opt_clr(color.as_deref());
                    check_opt_clr(fill.as_deref());
                }
                SlideElement::Shape {
                    color,
                    fill,
                    stroke,
                    ..
                } => {
                    check_opt_clr(color.as_deref());
                    check_opt_clr(fill.as_deref());
                    check_opt_clr(stroke.as_deref());
                }
                SlideElement::Table { fill, .. } => {
                    check_opt_clr(fill.as_deref());
                }
                SlideElement::Image { .. } | SlideElement::Chart { .. } => {}
            }
            if let Some(fx) = fx {
                for p in &fx.paragraphs {
                    for r in &p.runs {
                        check_opt_clr(r.color.as_deref());
                    }
                }
            }
            if let Some(bad_hex) = off_theme_color {
                if !report.push(LayoutIssue {
                    kind: LayoutIssueKind::MasterStyleDrift,
                    page_or_slide: slide_no,
                    block_index: None,
                    target_id: el.id().to_string(),
                    message: format!(
                        "슬라이드 {slide_no} 개체 '{}'가 덱 테마 색상표에 없는 색('#{bad_hex}')을 사용합니다.",
                        el.id()
                    ),
                }) {
                    return false;
                }
            }
        }
    }

    if slide_fonts.len() > config.max_font_families
        && !report.push(LayoutIssue {
            kind: LayoutIssueKind::MasterStyleDrift,
            page_or_slide: slide_no,
            block_index: None,
            target_id: format!("slide-{slide_no}-fonts"),
            message: format!(
                "슬라이드 {slide_no}에 서로 다른 글꼴 패밀리 {}종이 혼용되어 권장 상한({}종)을 초과했습니다.",
                slide_fonts.len(),
                config.max_font_families
            ),
        })
    {
        return false;
    }

    if let Some(mid) = slide.ext.master_layout_id.as_deref() {
        let parsed = parse_master_layout_id(mid);
        if parsed != Some(slide.layout)
            && !report.push(LayoutIssue {
                kind: LayoutIssueKind::MasterStyleDrift,
                page_or_slide: slide_no,
                block_index: None,
                target_id: format!("slide-{slide_no}-master"),
                message: format!(
                    "슬라이드 {slide_no}의 마스터 레이아웃 ID('{mid}')가 선언된 레이아웃('{}')과 불일치합니다.",
                    slide.layout.as_str()
                ),
            })
        {
            return false;
        }
        let has_legacy_ph =
            !slide.title.trim().is_empty() || slide.bullets.iter().any(|b| !b.trim().is_empty());
        if slide.layout != SlideMasterLayout::Blank
            && !has_legacy_ph
            && !has_any_placeholder_el
            && has_non_empty_text_el
            && !report.push(LayoutIssue {
                kind: LayoutIssueKind::MasterStyleDrift,
                page_or_slide: slide_no,
                block_index: None,
                target_id: format!("slide-{slide_no}-master"),
                message: format!(
                    "슬라이드 {slide_no}가 표준 레이아웃('{}')을 지정했지만 마스터 자리표시자에 바인딩된 텍스트 개체가 없습니다.",
                    slide.layout.as_str()
                ),
            })
        {
            return false;
        }
    }

    true
}

/// Runs layout lint on a coordinate-based [`RichSlideDeck`] using default thresholds.
pub fn lint_slide_deck(deck: &RichSlideDeck) -> LayoutLintReport {
    lint_slide_deck_with_config(deck, SlideLintConfig::default())
}

/// Runs layout lint on a coordinate-based [`RichSlideDeck`] with explicit [`SlideLintConfig`] thresholds.
pub fn lint_slide_deck_with_config(
    deck: &RichSlideDeck,
    config: SlideLintConfig,
) -> LayoutLintReport {
    let mut report = LayoutLintReport::default();
    let (stage_w, stage_h) = deck.stage_dimensions_pt();
    let stage_area = stage_w * stage_h;
    let (emu_w, emu_h) = deck.stage_dimensions_emu();
    let canvas_area_emu = u128::from(emu_w).saturating_mul(u128::from(emu_h));
    let mut deck_fonts: HashSet<String> = HashSet::new();

    for (idx, s) in deck.slides.iter().enumerate() {
        let slide_no = idx + 1;

        for el in s.elements.iter().take(MAX_ELEMENTS_PER_SLIDE) {
            if !lint_slide_element(&mut report, slide_no, el, stage_w, stage_h) {
                return report;
            }
        }

        if !check_legacy_bullets(&mut report, slide_no, &s.bullets) {
            return report;
        }
        if !check_slide_overlaps(&mut report, slide_no, s, stage_area) {
            return report;
        }

        let has_title = !s.title.trim().is_empty()
            || s.elements.iter().any(|el| {
                matches!(
                    el,
                    SlideElement::TextBox {
                        id,
                        role,
                        text,
                        ..
                    } if !text.trim().is_empty()
                        && (*role == Some(SlidePlaceholderRole::Title)
                            || s.ext.fx_of(id).and_then(|f| f.placeholder_idx) == Some(0))
                )
            });

        match s.layout {
            SlideMasterLayout::TitleSlide
            | SlideMasterLayout::SectionHeader
            | SlideMasterLayout::TitleOnly => {
                if !has_title
                    && !report.push(LayoutIssue {
                        kind: LayoutIssueKind::EmptyPlaceholder,
                        page_or_slide: slide_no,
                        block_index: None,
                        target_id: format!("slide-{slide_no}-title"),
                        message: format!(
                            "슬라이드 {slide_no}({})의 제목 영역이 비어 있습니다.",
                            s.layout.as_str()
                        ),
                    })
                {
                    return report;
                }
            }
            SlideMasterLayout::TitleAndContent
            | SlideMasterLayout::TwoColumn
            | SlideMasterLayout::Comparison
            | SlideMasterLayout::ContentWithCaption
            | SlideMasterLayout::PictureWithCaption => {
                if !has_title
                    && !report.push(LayoutIssue {
                        kind: LayoutIssueKind::EmptyPlaceholder,
                        page_or_slide: slide_no,
                        block_index: None,
                        target_id: format!("slide-{slide_no}-title"),
                        message: format!("슬라이드 {slide_no}의 제목이 비어 있습니다."),
                    })
                {
                    return report;
                }
                let has_bullets = s.bullets.iter().any(|b| !b.trim().is_empty());
                if !has_bullets
                    && s.elements.is_empty()
                    && !report.push(LayoutIssue {
                        kind: LayoutIssueKind::EmptyPlaceholder,
                        page_or_slide: slide_no,
                        block_index: None,
                        target_id: format!("slide-{slide_no}-body"),
                        message: format!("슬라이드 {slide_no}의 본문 영역이 비어 있습니다."),
                    })
                {
                    return report;
                }
            }
            SlideMasterLayout::Blank => {}
        }

        if !check_slide_density(
            &mut report,
            slide_no,
            s,
            stage_w,
            stage_h,
            canvas_area_emu,
            config,
        ) {
            return report;
        }
        if !check_slide_font_floor(&mut report, slide_no, s, config) {
            return report;
        }
        if !check_slide_master_drift(&mut report, slide_no, s, deck, &mut deck_fonts, config) {
            return report;
        }
    }

    if deck.slides.len() > 1 && deck_fonts.len() > config.max_font_families {
        let _ = report.push(LayoutIssue {
            kind: LayoutIssueKind::MasterStyleDrift,
            page_or_slide: 1,
            block_index: None,
            target_id: "deck-fonts".to_string(),
            message: format!(
                "프레젠테이션 전체에 서로 다른 글꼴 패밀리 {}종이 혼용되어 권장 상한({}종)을 초과했습니다.",
                deck_fonts.len(),
                config.max_font_families
            ),
        });
    }

    report
}

/// Runs layout lint on legacy `(title, bullets, notes)` slides.
pub fn lint_legacy_slides(slides: &[DecodedSlide]) -> LayoutLintReport {
    let mut report = LayoutLintReport::default();
    for (idx, (title, bullets, _notes)) in slides.iter().enumerate() {
        let slide_no = idx + 1;
        if title.trim().is_empty()
            && !report.push(LayoutIssue {
                kind: LayoutIssueKind::EmptyPlaceholder,
                page_or_slide: slide_no,
                block_index: None,
                target_id: format!("slide-{slide_no}-title"),
                message: format!("슬라이드 {slide_no}의 제목이 비어 있습니다."),
            })
        {
            return report;
        }
        if !bullets.iter().any(|b| !b.trim().is_empty())
            && !report.push(LayoutIssue {
                kind: LayoutIssueKind::EmptyPlaceholder,
                page_or_slide: slide_no,
                block_index: None,
                target_id: format!("slide-{slide_no}-body"),
                message: format!("슬라이드 {slide_no}의 본문 글머리가 비어 있습니다."),
            })
        {
            return report;
        }
        if !check_legacy_bullets(&mut report, slide_no, bullets) {
            return report;
        }
    }
    report
}

fn fill_paragraph_text<'a>(p: &'a RichParagraph, scratch: &'a mut String) -> &'a str {
    if p.runs.len() == 1 {
        let r = &p.runs[0];
        if r.note_ref.is_none() && !is_deleted_run(r) {
            return r.text.as_str();
        }
        return "";
    }
    scratch.clear();
    for r in &p.runs {
        if r.note_ref.is_none() && !is_deleted_run(r) {
            scratch.push_str(&r.text);
        }
    }
    scratch.as_str()
}

fn zone_has_content(paras: &[RichParagraph]) -> bool {
    paras.iter().any(|p| {
        p.runs.iter().any(|r| {
            r.field.is_some()
                || (r.note_ref.is_none() && !is_deleted_run(r) && !r.text.trim().is_empty())
        })
    })
}

fn check_table_merge_overlaps(
    report: &mut LayoutLintReport,
    page_no: usize,
    block_idx: usize,
    table: &crate::RichTable,
) -> bool {
    if table.merges.len() < 2 {
        return true;
    }
    let mut regions: Vec<(u32, u32, u32, u32)> = table
        .merges
        .iter()
        .take(MAX_MERGE_CHECK_LIMIT)
        .filter(|m| m.row_span >= 1 && m.col_span >= 1)
        .map(|m| {
            (
                m.row,
                m.row.saturating_add(m.row_span),
                m.col,
                m.col.saturating_add(m.col_span),
            )
        })
        .collect();
    if regions.len() < 2 {
        return true;
    }
    regions.sort_unstable();

    for i in 0..regions.len() {
        let (r0, r1, c0, c1) = regions[i];
        for &(or0, or1, oc0, oc1) in &regions[(i + 1)..] {
            if or0 >= r1 {
                break;
            }
            if or1 > r0
                && oc0 < c1
                && oc1 > c0
                && !report.push(LayoutIssue {
                    kind: LayoutIssueKind::Overlap,
                    page_or_slide: page_no,
                    block_index: Some(block_idx),
                    target_id: format!("table-{block_idx}"),
                    message: format!(
                        "표(블록 {block_idx})의 병합 영역 ({r0},{c0})과 ({or0},{oc0})이 서로 교차합니다."
                    ),
                })
            {
                return false;
            }
        }
    }
    true
}

/// Runs layout lint on a [`RichDocument`] (page margins, image/table width overflow, merge/frame overlap, placeholders).
pub fn lint_document(doc: &RichDocument) -> LayoutLintReport {
    let mut report = LayoutLintReport::default();

    let frame = &doc.page_frame;
    let paper = frame.paper.unwrap_or(RichPaper::A4);
    let paper_w_pt = f64::from(paper.width) / TWIPS_PER_PT;
    let paper_h_pt = f64::from(paper.height) / TWIPS_PER_PT;
    let (left_pt, right_pt, top_pt, bottom_pt) = match frame.margins {
        Some(m) => (
            f64::from(m.left) / TWIPS_PER_PT,
            f64::from(m.right) / TWIPS_PER_PT,
            f64::from(m.top) / TWIPS_PER_PT,
            f64::from(m.bottom) / TWIPS_PER_PT,
        ),
        None => (
            DEFAULT_A4_MARGIN_PT,
            DEFAULT_A4_MARGIN_PT,
            DEFAULT_A4_MARGIN_PT,
            DEFAULT_A4_MARGIN_PT,
        ),
    };
    let content_w_pt = (paper_w_pt - left_pt - right_pt).max(1.0);
    let content_h_pt = (paper_h_pt - top_pt - bottom_pt).max(1.0);

    if let Some(m) = frame.margins {
        let has_header = zone_has_content(&frame.header)
            || zone_has_content(&frame.first_header)
            || zone_has_content(&frame.even_header);
        if has_header
            && m.header > m.top
            && !report.push(LayoutIssue {
                kind: LayoutIssueKind::Overlap,
                page_or_slide: 1,
                block_index: None,
                target_id: "header".to_string(),
                message: format!(
                    "머리말 여백({:.1}pt)이 본문 상단 여백({:.1}pt)보다 커서 본문과 겹칩니다.",
                    f64::from(m.header) / TWIPS_PER_PT,
                    top_pt
                ),
            })
        {
            return report;
        }
        let has_footer = zone_has_content(&frame.footer)
            || zone_has_content(&frame.first_footer)
            || zone_has_content(&frame.even_footer);
        if has_footer
            && m.footer > m.bottom
            && !report.push(LayoutIssue {
                kind: LayoutIssueKind::Overlap,
                page_or_slide: 1,
                block_index: None,
                target_id: "footer".to_string(),
                message: format!(
                    "꼬리말 여백({:.1}pt)이 본문 하단 여백({:.1}pt)보다 커서 본문과 겹칩니다.",
                    f64::from(m.footer) / TWIPS_PER_PT,
                    bottom_pt
                ),
            })
        {
            return report;
        }
    }

    let mut page_no = 1usize;
    let mut scratch = String::new();

    for (idx, block) in doc.blocks.iter().enumerate() {
        match block {
            RichBlock::Paragraph(p) => {
                if idx > 0 && p.page_break_before {
                    page_no += 1;
                }
                let text = fill_paragraph_text(p, &mut scratch);
                let trimmed = text.trim();
                if p.heading_level > 0 && trimmed.is_empty() {
                    if !report.push(LayoutIssue {
                        kind: LayoutIssueKind::EmptyPlaceholder,
                        page_or_slide: page_no,
                        block_index: Some(idx),
                        target_id: format!("block-{idx}"),
                        message: format!("제목 문단(블록 {idx})이 비어 있습니다."),
                    }) {
                        return report;
                    }
                } else if !trimmed.is_empty()
                    && contains_template_token(text)
                    && !report.push(LayoutIssue {
                        kind: LayoutIssueKind::EmptyPlaceholder,
                        page_or_slide: page_no,
                        block_index: Some(idx),
                        target_id: format!("block-{idx}"),
                        message: format!(
                            "문단(블록 {idx})에 치환되지 않은 템플릿 자리표시자가 있습니다."
                        ),
                    })
                {
                    return report;
                }
            }
            RichBlock::Image(img) => {
                let (w_emu, h_emu) = img.display_emu();
                let w_pt = w_emu as f64 / EMU_PER_PT;
                let h_pt = h_emu as f64 / EMU_PER_PT;
                if (w_pt > content_w_pt + 1.0 || h_pt > content_h_pt + 1.0)
                    && !report.push(LayoutIssue {
                        kind: LayoutIssueKind::Overflow,
                        page_or_slide: page_no,
                        block_index: Some(idx),
                        target_id: format!("block-{idx}"),
                        message: format!(
                            "그림(블록 {idx}, {w_pt:.1}x{h_pt:.1}pt)이 본문 가용 영역({content_w_pt:.1}x{content_h_pt:.1}pt)을 초과합니다."
                        ),
                    })
                {
                    return report;
                }
            }
            RichBlock::ExternalImage(_) => {}
            RichBlock::Chart(chart) => {
                let w_pt = f64::from(chart.width_emu) / EMU_PER_PT;
                let h_pt = f64::from(chart.height_emu) / EMU_PER_PT;
                if (w_pt > content_w_pt + 1.0 || h_pt > content_h_pt + 1.0)
                    && !report.push(LayoutIssue {
                        kind: LayoutIssueKind::Overflow,
                        page_or_slide: page_no,
                        block_index: Some(idx),
                        target_id: format!("block-{idx}"),
                        message: format!(
                            "차트(블록 {idx}, {w_pt:.1}x{h_pt:.1}pt)가 본문 가용 영역({content_w_pt:.1}x{content_h_pt:.1}pt)을 초과합니다."
                        ),
                    })
                {
                    return report;
                }
            }
            RichBlock::Table(t) => {
                let col_count = t.column_count().max(1);
                let explicit_widths = t.validated_col_widths();
                if let Some(ref widths) = explicit_widths {
                    let sum_pt: f64 = widths.iter().map(|&w| f64::from(w) / TWIPS_PER_PT).sum();
                    if sum_pt > content_w_pt + 1.0
                        && !report.push(LayoutIssue {
                            kind: LayoutIssueKind::Overflow,
                            page_or_slide: page_no,
                            block_index: Some(idx),
                            target_id: format!("table-{idx}"),
                            message: format!(
                                "표(블록 {idx}) 전체 열 너비({sum_pt:.1}pt)가 본문 폭({content_w_pt:.1}pt)을 초과합니다."
                            ),
                        })
                    {
                        return report;
                    }
                }

                for ci in t.validated_cell_images() {
                    let (w_emu, _) = ci.image.display_emu();
                    let w_pt = w_emu as f64 / EMU_PER_PT;
                    let col_w_pt = explicit_widths
                        .as_ref()
                        .and_then(|ws| ws.get(ci.col as usize))
                        .map_or_else(
                            || content_w_pt / col_count as f64,
                            |&w| f64::from(w) / TWIPS_PER_PT,
                        );
                    if w_pt > col_w_pt + 1.0
                        && !report.push(LayoutIssue {
                            kind: LayoutIssueKind::Overflow,
                            page_or_slide: page_no,
                            block_index: Some(idx),
                            target_id: format!("table-{idx}"),
                            message: format!(
                                "표(블록 {idx}) 셀({}, {}) 그림 너비({w_pt:.1}pt)가 열 너비({col_w_pt:.1}pt)를 초과합니다.",
                                ci.row, ci.col
                            ),
                        })
                    {
                        return report;
                    }
                }

                if !check_table_merge_overlaps(&mut report, page_no, idx, t) {
                    return report;
                }

                if !t.rows.is_empty() {
                    let mut all_empty = t.cell_images.is_empty();
                    let mut found_template = false;
                    for row in &t.rows {
                        for cell in row {
                            if !cell.trim().is_empty() {
                                all_empty = false;
                                if !found_template && contains_template_token(cell) {
                                    found_template = true;
                                }
                            }
                        }
                    }
                    if all_empty {
                        if !report.push(LayoutIssue {
                            kind: LayoutIssueKind::EmptyPlaceholder,
                            page_or_slide: page_no,
                            block_index: Some(idx),
                            target_id: format!("table-{idx}"),
                            message: format!("표(블록 {idx})의 모든 셀이 비어 있습니다."),
                        }) {
                            return report;
                        }
                    } else if found_template
                        && !report.push(LayoutIssue {
                            kind: LayoutIssueKind::EmptyPlaceholder,
                            page_or_slide: page_no,
                            block_index: Some(idx),
                            target_id: format!("table-{idx}"),
                            message: format!(
                                "표(블록 {idx}) 셀에 치환되지 않은 템플릿 자리표시자가 있습니다."
                            ),
                        })
                    {
                        return report;
                    }
                }
            }
        }
    }

    report
}

/// Standard Onnara e-approval attachment size limit (5 MiB).
pub const ONNARA_MAX_ATTACHMENT_BYTES: usize = 5 * 1024 * 1024;
/// Minimum row count for a document table to require repeat-header rows across pages.
pub const ONNARA_MULTIPAGE_TABLE_MIN_ROWS: usize = 15;
/// Approximate minimum single-row height in points for height-based multi-page table detection.
const ONNARA_MIN_ROW_HEIGHT_PT: f64 = 18.0;

/// Korean public-sector and OS-installed safe fonts that do not require font embedding in Onnara.
const ONNARA_STANDARD_FONTS: [&str; 36] = [
    "함초롬바탕",
    "함초롬돋움",
    "휴먼명조",
    "휴먼고딕",
    "휴먼매직체",
    "맑은 고딕",
    "malgun gothic",
    "바탕",
    "바탕체",
    "batang",
    "돋움",
    "돋움체",
    "dotum",
    "굴림",
    "굴림체",
    "gulim",
    "궁서",
    "궁서체",
    "gungsuh",
    "나눔고딕",
    "nanumgothic",
    "나눔명조",
    "nanummyeongjo",
    "본고딕",
    "noto sans kr",
    "noto serif kr",
    "신명조",
    "견명조",
    "중고딕",
    "arial",
    "times new roman",
    "calibri",
    "cambria",
    "georgia",
    "sans-serif",
    "serif",
];

/// Configurable inputs for [`preflight_onnara_document`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OnnaraPreflightConfig {
    pub max_attachment_bytes: usize,
    pub multipage_table_min_rows: usize,
    /// Font names (or font file stems) already embedded inside the document package.
    pub embedded_fonts: Vec<String>,
}

impl Default for OnnaraPreflightConfig {
    fn default() -> Self {
        Self {
            max_attachment_bytes: ONNARA_MAX_ATTACHMENT_BYTES,
            multipage_table_min_rows: ONNARA_MULTIPAGE_TABLE_MIN_ROWS,
            embedded_fonts: Vec::new(),
        }
    }
}

/// Issue categories checked by Onnara e-approval preflight.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum OnnaraIssueKind {
    AttachmentSizeExceeded,
    NonEmbeddedFont,
    MissingRepeatHeader,
}

impl OnnaraIssueKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::AttachmentSizeExceeded => "attachmentSizeExceeded",
            Self::NonEmbeddedFont => "nonEmbeddedFont",
            Self::MissingRepeatHeader => "missingRepeatHeader",
        }
    }
}

/// Single diagnostic produced by [`preflight_onnara_document`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OnnaraPreflightIssue {
    pub kind: OnnaraIssueKind,
    pub block_index: Option<usize>,
    pub target_id: String,
    pub message: String,
}

/// Structured Onnara e-approval preflight report.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct OnnaraPreflightReport {
    pub ok: bool,
    pub document_bytes: usize,
    pub max_attachment_bytes: usize,
    pub attachment_budget_exceeded: bool,
    pub non_embedded_fonts: Vec<String>,
    pub missing_repeat_header_tables: Vec<usize>,
    pub issues: Vec<OnnaraPreflightIssue>,
    pub truncated: bool,
}

impl OnnaraPreflightReport {
    fn push(&mut self, issue: OnnaraPreflightIssue) -> bool {
        if self.issues.len() >= MAX_LINT_ISSUES {
            self.truncated = true;
            return false;
        }
        self.issues.push(issue);
        self.ok = false;
        true
    }
}

#[inline]
fn normalize_font_key(raw: &str) -> String {
    let trimmed = raw
        .trim()
        .trim_matches(|c| matches!(c, '\'' | '"' | ' ' | '\t'));
    let lower = trimmed.to_ascii_lowercase();
    let mut out = String::with_capacity(lower.len());
    for ch in lower.chars() {
        if ch != ' ' && ch != '-' && ch != '_' {
            out.push(ch);
        }
    }
    out
}

fn is_standard_onnara_font(raw: &str) -> bool {
    let key = normalize_font_key(raw);
    if key.is_empty() || key == "monospace" {
        return true;
    }
    ONNARA_STANDARD_FONTS
        .iter()
        .any(|std_font| normalize_font_key(std_font) == key)
}

fn collect_explicit_fonts_from_runs(
    runs: &[crate::RichRun],
    block_idx: Option<usize>,
    embedded_keys: &HashSet<String>,
    seen_non_embedded: &mut HashSet<String>,
    report: &mut OnnaraPreflightReport,
) -> bool {
    for run in runs {
        if is_deleted_run(run) {
            continue;
        }
        for raw_font in [
            run.font.as_deref(),
            run.font_east_asia.as_deref(),
            run.font_face.as_deref(),
        ]
        .into_iter()
        .flatten()
        {
            let trimmed = raw_font.trim();
            if !is_explicit_font_name(trimmed) || is_standard_onnara_font(trimmed) {
                continue;
            }
            let key = normalize_font_key(trimmed);
            if key.is_empty() || embedded_keys.contains(&key) {
                continue;
            }
            if seen_non_embedded.insert(key) {
                report.non_embedded_fonts.push(trimmed.to_string());
                let target_id = match block_idx {
                    Some(idx) => format!("font-block-{idx}"),
                    None => "font-frame".to_string(),
                };
                if !report.push(OnnaraPreflightIssue {
                    kind: OnnaraIssueKind::NonEmbeddedFont,
                    block_index: block_idx,
                    target_id,
                    message: format!(
                        "미포함 비표준 글꼴('{trimmed}')이 사용되었습니다. 온나라 전자결재 호환을 위해 글꼴을 포함하거나 표준 글꼴(함초롬바탕·맑은 고딕 등)로 변경하세요."
                    ),
                }) {
                    return false;
                }
            }
        }
    }
    true
}

/// Extracts embedded font file stems from a ZIP-based office package (`.docx`, `.hwpx`, `.odt`)
/// using bounded Fail-Closed ZIP verification. Returns an empty list for non-ZIP inputs.
pub fn extract_embedded_font_names_from_archive(bytes: &[u8]) -> Vec<String> {
    if bytes.len() < 4 || &bytes[..2] != b"PK" {
        return Vec::new();
    }
    let Ok(paths) = crate::ZipArchiveCodec::verify(bytes, &crate::ZipSecurityPolicy::default())
    else {
        return Vec::new();
    };
    let mut fonts = Vec::new();
    let mut seen = HashSet::new();
    for path in paths {
        let lower = path.to_ascii_lowercase();
        let is_font_file = lower.ends_with(".ttf")
            || lower.ends_with(".otf")
            || lower.ends_with(".woff")
            || lower.ends_with(".woff2")
            || lower.ends_with(".odttf")
            || lower.ends_with(".ttc");
        if !is_font_file {
            continue;
        }
        let file_name = path.rsplit('/').next().unwrap_or(&path);
        let stem = file_name
            .rsplit_once('.')
            .map_or(file_name, |(s, _)| s)
            .trim();
        let key = normalize_font_key(stem);
        if !key.is_empty() && seen.insert(key) {
            fonts.push(stem.to_string());
        }
    }
    fonts
}

/// Runs Onnara e-approval preflight checks with default thresholds (5 MiB attachment budget,
/// 15-row multi-page table repeat-header check, non-embedded font detection).
pub fn preflight_onnara_document_default(
    doc: &RichDocument,
    document_bytes: usize,
) -> OnnaraPreflightReport {
    preflight_onnara_document(doc, document_bytes, &OnnaraPreflightConfig::default())
}

/// Runs Onnara e-approval preflight checks on a [`RichDocument`]:
/// 1. 5 MiB attachment size budget (`document_bytes` and embedded media payload sum),
/// 2. Non-embedded non-standard font detection across body, table cells, and headers/footers,
/// 3. Multi-page table repeat-header (`header_rows >= 1`) check.
pub fn preflight_onnara_document(
    doc: &RichDocument,
    document_bytes: usize,
    config: &OnnaraPreflightConfig,
) -> OnnaraPreflightReport {
    let mut report = OnnaraPreflightReport {
        ok: true,
        document_bytes,
        max_attachment_bytes: config.max_attachment_bytes,
        ..OnnaraPreflightReport::default()
    };

    // 1. Attachment 5 MiB budget check (explicit byte size or embedded image payload sum).
    let mut embedded_media_bytes = 0usize;
    for block in &doc.blocks {
        match block {
            RichBlock::Image(img) => {
                embedded_media_bytes = embedded_media_bytes.saturating_add(img.bytes().len());
            }
            RichBlock::Table(t) => {
                for ci in &t.cell_images {
                    embedded_media_bytes =
                        embedded_media_bytes.saturating_add(ci.image.bytes().len());
                }
            }
            _ => {}
        }
    }
    let effective_bytes = document_bytes.max(embedded_media_bytes);
    report.document_bytes = effective_bytes;
    if effective_bytes > config.max_attachment_bytes {
        report.attachment_budget_exceeded = true;
        let actual_mb = effective_bytes as f64 / (1024.0 * 1024.0);
        let limit_mb = config.max_attachment_bytes as f64 / (1024.0 * 1024.0);
        if !report.push(OnnaraPreflightIssue {
            kind: OnnaraIssueKind::AttachmentSizeExceeded,
            block_index: None,
            target_id: "attachment-size".to_string(),
            message: format!(
                "문서 크기({actual_mb:.2}MB, {effective_bytes}바이트)가 온나라 전자결재 첨부 한도({limit_mb:.2}MB, {}바이트)를 초과했습니다.",
                config.max_attachment_bytes
            ),
        }) {
            return report;
        }
    }

    // 2. Non-embedded font detection across headers/footers and document blocks.
    let embedded_keys: HashSet<String> = config
        .embedded_fonts
        .iter()
        .map(|f| normalize_font_key(f))
        .filter(|k| !k.is_empty())
        .collect();
    let mut seen_non_embedded: HashSet<String> = HashSet::new();

    for zone in [
        &doc.page_frame.header,
        &doc.page_frame.footer,
        &doc.page_frame.first_header,
        &doc.page_frame.first_footer,
        &doc.page_frame.even_header,
        &doc.page_frame.even_footer,
    ] {
        for para in zone {
            if !collect_explicit_fonts_from_runs(
                &para.runs,
                None,
                &embedded_keys,
                &mut seen_non_embedded,
                &mut report,
            ) {
                return report;
            }
        }
    }

    // Page content height for multi-page table estimation.
    let paper = doc.page_frame.paper.unwrap_or(RichPaper::A4);
    let paper_h_pt = f64::from(paper.height) / TWIPS_PER_PT;
    let (top_pt, bottom_pt) = match doc.page_frame.margins {
        Some(m) => (
            f64::from(m.top) / TWIPS_PER_PT,
            f64::from(m.bottom) / TWIPS_PER_PT,
        ),
        None => (DEFAULT_A4_MARGIN_PT, DEFAULT_A4_MARGIN_PT),
    };
    let content_h_pt = (paper_h_pt - top_pt - bottom_pt).max(1.0);

    for (idx, block) in doc.blocks.iter().enumerate() {
        match block {
            RichBlock::Paragraph(p) => {
                if !collect_explicit_fonts_from_runs(
                    &p.runs,
                    Some(idx),
                    &embedded_keys,
                    &mut seen_non_embedded,
                    &mut report,
                ) {
                    return report;
                }
            }
            RichBlock::Table(t) => {
                for cp in &t.cell_paragraphs {
                    for p in &cp.paragraphs {
                        if !collect_explicit_fonts_from_runs(
                            &p.runs,
                            Some(idx),
                            &embedded_keys,
                            &mut seen_non_embedded,
                            &mut report,
                        ) {
                            return report;
                        }
                    }
                }
                // 3. Multi-page table repeat-header check.
                let row_count = t.rows.len();
                let est_height_pt = row_count as f64 * ONNARA_MIN_ROW_HEIGHT_PT;
                let is_multi_page_candidate = row_count >= config.multipage_table_min_rows
                    || (row_count >= 2 && est_height_pt > content_h_pt);
                if is_multi_page_candidate && t.header_rows == 0 {
                    report.missing_repeat_header_tables.push(idx);
                    if !report.push(OnnaraPreflightIssue {
                        kind: OnnaraIssueKind::MissingRepeatHeader,
                        block_index: Some(idx),
                        target_id: format!("table-{idx}"),
                        message: format!(
                            "다중 쪽 표(블록 {idx}, {row_count}행)에 제목 행 반복(header_rows)이 설정되지 않았습니다."
                        ),
                    }) {
                        return report;
                    }
                }
            }
            RichBlock::Image(_) | RichBlock::ExternalImage(_) | RichBlock::Chart(_) => {}
        }
    }

    report
}

#[cfg(test)]
mod onnara_preflight_tests {
    use super::*;
    use crate::{RichRun, RichTable, ZipArchiveCodec};

    fn make_table(row_count: usize, header_rows: u32) -> RichTable {
        let rows = (0..row_count)
            .map(|r| vec![format!("항목 {r}"), format!("값 {r}")])
            .collect();
        let mut table = RichTable::new(rows);
        table.header_rows = header_rows;
        table
    }

    #[test]
    fn onnara_preflight_passes_compliant_document() {
        let doc = RichDocument {
            title: "기안문".to_string(),
            blocks: vec![
                RichBlock::Paragraph(Box::new(RichParagraph {
                    runs: vec![RichRun {
                        text: "공문서 본문".to_string(),
                        font: Some("함초롬바탕".to_string()),
                        font_east_asia: Some("맑은 고딕".to_string()),
                        ..RichRun::default()
                    }],
                    ..RichParagraph::default()
                })),
                RichBlock::Table(make_table(18, 1)),
            ],
            ..RichDocument::default()
        };
        let report = preflight_onnara_document_default(&doc, 256 * 1024);
        assert!(report.ok, "compliant doc should pass: {:?}", report.issues);
        assert!(!report.attachment_budget_exceeded);
        assert!(report.non_embedded_fonts.is_empty());
        assert!(report.missing_repeat_header_tables.is_empty());
    }

    #[test]
    fn onnara_preflight_flags_5mb_budget_non_embedded_fonts_and_multipage_table_headers() {
        let mut doc = RichDocument {
            title: "첨부초과".to_string(),
            blocks: vec![
                RichBlock::Paragraph(Box::new(RichParagraph {
                    runs: vec![RichRun {
                        text: "비표준 글꼴 사용".to_string(),
                        font: Some("CustomAgencySans".to_string()),
                        ..RichRun::default()
                    }],
                    ..RichParagraph::default()
                })),
                RichBlock::Table(make_table(16, 0)),
            ],
            ..RichDocument::default()
        };
        doc.page_frame.header.push(RichParagraph {
            runs: vec![RichRun {
                text: "머리글".to_string(),
                font_east_asia: Some("SandollMyeongjo".to_string()),
                ..RichRun::default()
            }],
            ..RichParagraph::default()
        });

        let report = preflight_onnara_document_default(&doc, ONNARA_MAX_ATTACHMENT_BYTES + 1);
        assert!(!report.ok);
        assert!(report.attachment_budget_exceeded);
        assert_eq!(
            report.non_embedded_fonts,
            vec!["SandollMyeongjo", "CustomAgencySans"]
        );
        assert_eq!(report.missing_repeat_header_tables, vec![1]);
        assert_eq!(report.issues.len(), 4);
        assert_eq!(
            report.issues[0].kind,
            OnnaraIssueKind::AttachmentSizeExceeded
        );
        assert_eq!(report.issues[1].kind, OnnaraIssueKind::NonEmbeddedFont);
        assert_eq!(report.issues[2].kind, OnnaraIssueKind::NonEmbeddedFont);
        assert_eq!(report.issues[3].kind, OnnaraIssueKind::MissingRepeatHeader);

        // When fonts are embedded via config, non-embedded font warnings disappear.
        let cfg = OnnaraPreflightConfig {
            embedded_fonts: vec![
                "CustomAgencySans".to_string(),
                "Sandoll Myeongjo".to_string(),
            ],
            ..OnnaraPreflightConfig::default()
        };
        let with_embedded = preflight_onnara_document(&doc, 1024 * 1024, &cfg);
        assert!(!with_embedded.attachment_budget_exceeded);
        assert!(with_embedded.non_embedded_fonts.is_empty());
        assert_eq!(with_embedded.missing_repeat_header_tables, vec![1]);
        assert_eq!(with_embedded.issues.len(), 1);
    }

    #[test]
    fn extract_embedded_font_names_from_archive_reads_zip_fonts_and_fails_closed() {
        let zip_bytes = ZipArchiveCodec::pack(&[
            ("word/document.xml".to_string(), b"<w:document/>".to_vec()),
            (
                "word/fonts/CustomAgencySans.ttf".to_string(),
                b"fake-ttf".to_vec(),
            ),
            ("BinData/ExtraFont.otf".to_string(), b"fake-otf".to_vec()),
        ])
        .unwrap();
        let fonts = extract_embedded_font_names_from_archive(&zip_bytes);
        assert_eq!(fonts, vec!["CustomAgencySans", "ExtraFont"]);

        // Non-ZIP and truncated ZIP fail closed to empty list (no panic).
        assert!(extract_embedded_font_names_from_archive(b"not a zip").is_empty());
        assert!(extract_embedded_font_names_from_archive(&zip_bytes[..12]).is_empty());
    }
}
