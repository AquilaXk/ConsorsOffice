use crate::{ChartPrimitive, CompiledSceneNode};
use pptx5_layout::CompiledTextLayout;
use pptx5_model::{AabbEmu, Affine2D, ShapeFlags};
use std::collections::BTreeMap;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SearchSourceKind {
    ShapeBody,
    TableCell { row: u16, col: u16 },
    ChartText,
    SpeakerNotes,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TextSearchOptions {
    pub case_sensitive: bool,
    pub whole_word: bool,
    pub include_notes: bool,
    pub max_results: usize,
}

impl Default for TextSearchOptions {
    fn default() -> Self {
        Self {
            case_sensitive: false,
            whole_word: false,
            include_notes: true,
            max_results: 500,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TextSearchMatch {
    pub slide_index: usize,
    pub shape_id: u32,
    pub source: SearchSourceKind,
    pub matched_text: String,
    pub context_snippet: String,
    pub char_start: usize,
    pub char_end: usize,
    pub highlight_aabb: AabbEmu,
}

#[derive(Debug, Clone)]
pub struct IndexedTextSpanRecord {
    pub slide_index: usize,
    pub shape_id: u32,
    pub source: SearchSourceKind,
    pub text: String,
    pub lower_text: String,
    pub origin_x_emu: f64,
    pub baseline_y_emu: f64,
    pub font_size_emu: f64,
    pub affine_to_world: Affine2D,
    pub fallback_aabb: AabbEmu,
}

#[derive(Debug, Clone, Default)]
pub struct TextSearchIndex {
    records: Vec<IndexedTextSpanRecord>,
    token_postings: BTreeMap<String, Vec<usize>>,
}

impl TextSearchIndex {
    pub fn new() -> Self {
        Self {
            records: Vec::new(),
            token_postings: BTreeMap::new(),
        }
    }

    pub fn record_count(&self) -> usize {
        self.records.len()
    }

    pub fn unique_token_count(&self) -> usize {
        self.token_postings.len()
    }

    pub fn index_compiled_slide(
        &mut self,
        slide_index: usize,
        nodes: &[CompiledSceneNode],
        notes_text: Option<&str>,
        slide_w_emu: i64,
        slide_h_emu: i64,
    ) {
        for node in nodes {
            if node.flags.has(ShapeFlags::IS_TEMPLATE_BG) {
                continue;
            }
            if let Some(ref tl) = node.text_layout {
                self.append_layout_spans(
                    slide_index,
                    node.id,
                    SearchSourceKind::ShapeBody,
                    tl,
                    Affine2D::IDENTITY,
                    node.world_aabb,
                );
            } else if !node.paragraphs.is_empty() {
                for para in &node.paragraphs {
                    let mut joined = String::new();
                    for r in &para.runs {
                        joined.push_str(&r.text);
                    }
                    if !joined.trim().is_empty() {
                        self.push_record(IndexedTextSpanRecord {
                            slide_index,
                            shape_id: node.id,
                            source: SearchSourceKind::ShapeBody,
                            lower_text: joined.to_lowercase(),
                            text: joined,
                            origin_x_emu: node.world_aabb.min_x as f64,
                            baseline_y_emu: node.world_aabb.min_y as f64 + 228_600.0,
                            font_size_emu: 228_600.0,
                            affine_to_world: Affine2D::IDENTITY,
                            fallback_aabb: node.world_aabb,
                        });
                    }
                }
            }

            if let Some(ref tbl) = node.table {
                for cell in &tbl.cells {
                    let cell_aabb = transform_local_rect_to_world(
                        &node.world_affine,
                        cell.x_emu as f64,
                        cell.y_emu as f64,
                        cell.w_emu as f64,
                        cell.h_emu as f64,
                    );
                    if let Some(ref ctl) = cell.text_layout {
                        let cell_aff = node
                            .world_affine
                            .then_translate_local(cell.x_emu as f64, cell.y_emu as f64);
                        self.append_layout_spans(
                            slide_index,
                            node.id,
                            SearchSourceKind::TableCell {
                                row: cell.row,
                                col: cell.col,
                            },
                            ctl,
                            cell_aff,
                            cell_aabb,
                        );
                    }
                }
            }

            if let Some(ref chart) = node.chart {
                for prim in &chart.primitives {
                    if let ChartPrimitive::Text {
                        x_emu,
                        y_emu,
                        ref layout,
                    } = *prim
                    {
                        let trans = Affine2D {
                            m00: 1.0,
                            m01: 0.0,
                            m10: 0.0,
                            m11: 1.0,
                            tx: x_emu as f64,
                            ty: y_emu as f64,
                        };
                        self.append_layout_spans(
                            slide_index,
                            node.id,
                            SearchSourceKind::ChartText,
                            layout,
                            trans,
                            node.world_aabb,
                        );
                    }
                }
            }
        }

        if let Some(notes) = notes_text {
            let trimmed = notes.trim();
            if !trimmed.is_empty() {
                let notes_box = AabbEmu {
                    min_x: 0,
                    min_y: slide_h_emu,
                    max_x: slide_w_emu.max(1),
                    max_y: slide_h_emu + 914_400,
                };
                for line in trimmed.lines() {
                    let clean = line.trim();
                    if !clean.is_empty() {
                        self.push_record(IndexedTextSpanRecord {
                            slide_index,
                            shape_id: 0,
                            source: SearchSourceKind::SpeakerNotes,
                            lower_text: clean.to_lowercase(),
                            text: clean.to_string(),
                            origin_x_emu: 0.0,
                            baseline_y_emu: (slide_h_emu + 228_600) as f64,
                            font_size_emu: 177_800.0,
                            affine_to_world: Affine2D::IDENTITY,
                            fallback_aabb: notes_box,
                        });
                    }
                }
            }
        }
    }

    fn append_layout_spans(
        &mut self,
        slide_index: usize,
        shape_id: u32,
        source: SearchSourceKind,
        tl: &CompiledTextLayout,
        parent_affine: Affine2D,
        fallback_aabb: AabbEmu,
    ) {
        let combined_aff = combine_affine(&parent_affine, &tl.body_affine_emu);
        for sp in &tl.svg_spans {
            if sp.text.trim().is_empty() {
                continue;
            }
            self.push_record(IndexedTextSpanRecord {
                slide_index,
                shape_id,
                source: source.clone(),
                lower_text: sp.text.to_lowercase(),
                text: sp.text.clone(),
                origin_x_emu: sp.x_emu,
                baseline_y_emu: sp.y_emu,
                font_size_emu: sp.font_size_emu.max(63_500.0),
                affine_to_world: combined_aff,
                fallback_aabb,
            });
        }
    }

    fn push_record(&mut self, rec: IndexedTextSpanRecord) {
        let rec_idx = self.records.len();
        for tok in tokenize_index_words(&rec.lower_text) {
            let list = self.token_postings.entry(tok).or_default();
            if list.last().copied() != Some(rec_idx) {
                list.push(rec_idx);
            }
        }
        self.records.push(rec);
    }

    pub fn search(&self, query: &str, opts: TextSearchOptions) -> Vec<TextSearchMatch> {
        let needle_raw = query.trim();
        if needle_raw.is_empty() || opts.max_results == 0 {
            return Vec::new();
        }
        let needle_cmp = if opts.case_sensitive {
            needle_raw.to_string()
        } else {
            needle_raw.to_lowercase()
        };
        let needle_chars: Vec<char> = needle_cmp.chars().collect();
        if needle_chars.is_empty() {
            return Vec::new();
        }

        let candidate_indices: Vec<usize> =
            if opts.whole_word && !needle_cmp.contains(char::is_whitespace) {
                match self.token_postings.get(&needle_cmp) {
                    Some(postings) => postings.clone(),
                    None => (0..self.records.len()).collect(),
                }
            } else {
                (0..self.records.len()).collect()
            };

        let mut results = Vec::new();
        for rec_idx in candidate_indices {
            let rec = &self.records[rec_idx];
            if !opts.include_notes && rec.source == SearchSourceKind::SpeakerNotes {
                continue;
            }
            let hay_orig: Vec<char> = rec.text.chars().collect();
            let hay_cmp: Vec<char> = if opts.case_sensitive {
                hay_orig.clone()
            } else {
                rec.lower_text.chars().collect()
            };
            if hay_cmp.len() < needle_chars.len() {
                continue;
            }

            let mut pos = 0usize;
            while pos + needle_chars.len() <= hay_cmp.len() {
                if hay_cmp[pos..pos + needle_chars.len()] == needle_chars[..] {
                    let end_pos = pos + needle_chars.len();
                    let boundary_ok = if opts.whole_word {
                        let left_ok = pos == 0 || !is_word_char(hay_cmp[pos - 1]);
                        let right_ok = end_pos == hay_cmp.len() || !is_word_char(hay_cmp[end_pos]);
                        left_ok && right_ok
                    } else {
                        true
                    };
                    if boundary_ok {
                        let matched_text: String =
                            hay_orig[pos..end_pos.min(hay_orig.len())].iter().collect();
                        let ctx_lo = pos.saturating_sub(18);
                        let ctx_hi = (end_pos + 18).min(hay_orig.len());
                        let context_snippet: String = hay_orig[ctx_lo..ctx_hi].iter().collect();
                        let highlight_aabb = estimate_substring_world_aabb(
                            rec,
                            &hay_orig,
                            pos,
                            end_pos.min(hay_orig.len()),
                        );
                        results.push(TextSearchMatch {
                            slide_index: rec.slide_index,
                            shape_id: rec.shape_id,
                            source: rec.source.clone(),
                            matched_text,
                            context_snippet,
                            char_start: pos,
                            char_end: end_pos,
                            highlight_aabb,
                        });
                        if results.len() >= opts.max_results {
                            return results;
                        }
                        pos = end_pos;
                        continue;
                    }
                }
                pos += 1;
            }
        }
        results
    }

    pub fn search_on_slide(
        &self,
        slide_index: usize,
        query: &str,
        opts: TextSearchOptions,
    ) -> Vec<TextSearchMatch> {
        self.search(query, opts)
            .into_iter()
            .filter(|m| m.slide_index == slide_index)
            .collect()
    }
}

trait AffineTranslateExt {
    fn then_translate_local(&self, lx: f64, ly: f64) -> Affine2D;
}

impl AffineTranslateExt for Affine2D {
    fn then_translate_local(&self, lx: f64, ly: f64) -> Affine2D {
        let (wx, wy) = self.apply(lx, ly);
        Affine2D {
            m00: self.m00,
            m01: self.m01,
            m10: self.m10,
            m11: self.m11,
            tx: wx,
            ty: wy,
        }
    }
}

fn combine_affine(outer: &Affine2D, inner: &Affine2D) -> Affine2D {
    let (tx, ty) = outer.apply(inner.tx, inner.ty);
    Affine2D {
        m00: outer.m00 * inner.m00 + outer.m01 * inner.m10,
        m01: outer.m00 * inner.m01 + outer.m01 * inner.m11,
        m10: outer.m10 * inner.m00 + outer.m11 * inner.m10,
        m11: outer.m10 * inner.m01 + outer.m11 * inner.m11,
        tx,
        ty,
    }
}

fn transform_local_rect_to_world(aff: &Affine2D, x: f64, y: f64, w: f64, h: f64) -> AabbEmu {
    let corners = [
        aff.apply(x, y),
        aff.apply(x + w, y),
        aff.apply(x, y + h),
        aff.apply(x + w, y + h),
    ];
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for &(cx, cy) in &corners {
        min_x = min_x.min(cx);
        min_y = min_y.min(cy);
        max_x = max_x.max(cx);
        max_y = max_y.max(cy);
    }
    AabbEmu {
        min_x: min_x.floor() as i64,
        min_y: min_y.floor() as i64,
        max_x: max_x.ceil() as i64,
        max_y: max_y.ceil() as i64,
    }
}

fn char_advance_weight(ch: char) -> f64 {
    let cp = ch as u32;
    if (0x1100..=0x11FF).contains(&cp)
        || (0x2E80..=0x9FFF).contains(&cp)
        || (0xAC00..=0xD7AF).contains(&cp)
        || (0xF900..=0xFAFF).contains(&cp)
        || (0xFF01..=0xFF60).contains(&cp)
    {
        1.0
    } else if ch.is_whitespace() {
        0.28
    } else if matches!(ch, 'i' | 'l' | 'I' | '!' | '.' | ',' | ':' | ';') {
        0.30
    } else if matches!(ch, 'm' | 'w' | 'M' | 'W' | '@') {
        0.84
    } else if ch.is_ascii_uppercase() {
        0.64
    } else {
        0.53
    }
}

fn estimate_substring_world_aabb(
    rec: &IndexedTextSpanRecord,
    chars: &[char],
    start: usize,
    end: usize,
) -> AabbEmu {
    if rec.source == SearchSourceKind::SpeakerNotes || chars.is_empty() {
        return rec.fallback_aabb;
    }
    let sz = rec.font_size_emu;
    let mut prefix_adv = 0.0f64;
    for &c in &chars[..start.min(chars.len())] {
        prefix_adv += char_advance_weight(c) * sz;
    }
    let mut match_adv = 0.0f64;
    for &c in &chars[start.min(chars.len())..end.min(chars.len())] {
        match_adv += char_advance_weight(c) * sz;
    }
    let x0 = rec.origin_x_emu + prefix_adv;
    let y0 = rec.baseline_y_emu - sz * 0.86;
    let w = match_adv.max(sz * 0.35);
    let h = sz * 1.14;
    let raw_box = transform_local_rect_to_world(&rec.affine_to_world, x0, y0, w, h);
    AabbEmu {
        min_x: raw_box.min_x.max(rec.fallback_aabb.min_x),
        min_y: raw_box.min_y.max(rec.fallback_aabb.min_y),
        max_x: raw_box
            .max_x
            .min(rec.fallback_aabb.max_x)
            .max(raw_box.min_x + 1),
        max_y: raw_box
            .max_y
            .min(rec.fallback_aabb.max_y)
            .max(raw_box.min_y + 1),
    }
}

fn is_word_char(ch: char) -> bool {
    ch.is_alphanumeric() || ch == '_'
}

fn tokenize_index_words(lower: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    for ch in lower.chars() {
        if is_word_char(ch) {
            cur.push(ch);
        } else if !cur.is_empty() {
            out.push(std::mem::take(&mut cur));
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_search_index_supports_case_insensitive_whole_word_and_notes_filtering() {
        let mut idx = TextSearchIndex::new();
        idx.push_record(IndexedTextSpanRecord {
            slide_index: 0,
            shape_id: 7,
            source: SearchSourceKind::ShapeBody,
            text: "Quarterly Revenue reached $142M in APAC".to_string(),
            lower_text: "quarterly revenue reached $142m in apac".to_string(),
            origin_x_emu: 914_400.0,
            baseline_y_emu: 1_143_000.0,
            font_size_emu: 228_600.0,
            affine_to_world: Affine2D::IDENTITY,
            fallback_aabb: AabbEmu {
                min_x: 914_400,
                min_y: 914_400,
                max_x: 6_000_000,
                max_y: 1_828_800,
            },
        });
        idx.push_record(IndexedTextSpanRecord {
            slide_index: 0,
            shape_id: 0,
            source: SearchSourceKind::SpeakerNotes,
            text: "Remind board about APAC FX hedge".to_string(),
            lower_text: "remind board about apac fx hedge".to_string(),
            origin_x_emu: 0.0,
            baseline_y_emu: 7_000_000.0,
            font_size_emu: 177_800.0,
            affine_to_world: Affine2D::IDENTITY,
            fallback_aabb: AabbEmu {
                min_x: 0,
                min_y: 6_858_000,
                max_x: 9_144_000,
                max_y: 7_772_400,
            },
        });

        let hits = idx.search("apac", TextSearchOptions::default());
        assert_eq!(hits.len(), 2);
        assert!(hits[0].highlight_aabb.min_x > 914_400);

        let no_notes = TextSearchOptions {
            include_notes: false,
            whole_word: true,
            ..Default::default()
        };
        let body_only = idx.search("revenue", no_notes);
        assert_eq!(body_only.len(), 1);
        assert_eq!(body_only[0].shape_id, 7);
    }
}
