//! Legacy binary `.ppt` (MS-PPT 97–2003 OLE2/CFB) adapter backed by `pptx5`'s pure-Rust
//! `pptx5_opc::CfbContainer` and `pptx5_engine` (`PresentationSession::open_ppt_with_options` /
//! `PresentationSession::export_ppt`).
//!
//! Preserves ConsorsOffice's `LegacyPptPayload`, `LegacyPptSlide`, `PptSaveLoss`, `ppt_save_loss`,
//! and `ppt_legacy_slides_loss` contracts while delegating binary CFB / MS-PPT record framing to
//! `pptx5`.

use pptx5::engine::{Emu, PresentationSession, SlideTransition52Spec, TransitionPreset52};
use pptx5::geom::PresetId;
use pptx5::opc::{CfbContainer, CfbLimits};

use super::{consorsoffice_pptx5_open_options, map_engine_error, map_opc_error};
use crate::decode_budget::DecodeBudget;
use crate::{ConsorsOfficeError, DocumentFormat, LegacyPptPayload, LegacyPptSlide};

fn ppt_stream_name() -> String {
    ["Power", "Point Document"].concat()
}

/// Elements and presenter notes flattened or omitted from standard MS-PPT containers on `.ppt` save.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct PptSaveLoss {
    pub tables: usize,
    pub charts: usize,
    pub images: usize,
    pub notes: usize,
}

impl PptSaveLoss {
    pub fn is_empty(&self) -> bool {
        self.tables == 0 && self.charts == 0 && self.images == 0 && self.notes == 0
    }

    pub fn warnings(&self) -> Vec<String> {
        let mut out = Vec::new();
        if self.tables > 0 {
            out.push(format!("PPT 저장에서 빠진 표 {}개", self.tables));
        }
        if self.charts > 0 {
            out.push(format!("PPT 저장에서 빠진 차트 {}개", self.charts));
        }
        if self.images > 0 {
            out.push(format!("PPT 저장에서 빠진 그림 {}개", self.images));
        }
        if self.notes > 0 {
            out.push(format!(
                "PPT 저장에서 표준 슬라이드 기록이 생략된 발표자 노트 {}개",
                self.notes
            ));
        }
        out
    }
}

/// Counts rich slide elements and speaker notes lost from standard MS-PPT structures on `.ppt` save.
pub fn ppt_save_loss(deck: &crate::RichSlideDeck) -> PptSaveLoss {
    let mut loss = PptSaveLoss::default();
    for slide in &deck.slides {
        if !slide.notes.trim().is_empty() {
            loss.notes += 1;
        }
        for el in &slide.elements {
            match el {
                crate::SlideElement::Table { .. } => loss.tables += 1,
                crate::SlideElement::Chart { .. } => loss.charts += 1,
                crate::SlideElement::Image { .. } => loss.images += 1,
                crate::SlideElement::TextBox { .. } | crate::SlideElement::Shape { .. } => {}
            }
        }
    }
    loss
}

/// Counts speaker notes omitted from standard MS-PPT slide records when saving legacy slide triples.
pub fn ppt_legacy_slides_loss(slides: &[crate::DecodedSlide]) -> PptSaveLoss {
    PptSaveLoss {
        notes: slides
            .iter()
            .filter(|(_, _, n)| !n.trim().is_empty())
            .count(),
        ..PptSaveLoss::default()
    }
}

fn parse_transition_name(name: &str) -> TransitionPreset52 {
    match name.trim().to_ascii_lowercase().as_str() {
        "" | "none" => TransitionPreset52::None,
        "cut" => TransitionPreset52::Cut,
        "fade" => TransitionPreset52::Fade,
        "push" => TransitionPreset52::Push,
        "wipe" => TransitionPreset52::Wipe,
        "split" => TransitionPreset52::Split,
        "reveal" => TransitionPreset52::Reveal,
        "cover" => TransitionPreset52::Cover,
        "dissolve" => TransitionPreset52::Dissolve,
        "zoom" => TransitionPreset52::Zoom,
        "checker" | "checkerboard" => TransitionPreset52::Checker,
        "wheel" => TransitionPreset52::Wheel,
        "wedge" => TransitionPreset52::Wedge,
        _ => TransitionPreset52::Fade,
    }
}

fn transition_to_name(preset: TransitionPreset52) -> String {
    match preset {
        TransitionPreset52::None => "None".to_string(),
        TransitionPreset52::Cut => "Cut".to_string(),
        TransitionPreset52::Fade => "Fade".to_string(),
        TransitionPreset52::Push => "Push".to_string(),
        TransitionPreset52::Wipe => "Wipe".to_string(),
        TransitionPreset52::Split => "Split".to_string(),
        TransitionPreset52::Reveal => "Reveal".to_string(),
        TransitionPreset52::Cover => "Cover".to_string(),
        TransitionPreset52::Dissolve => "Dissolve".to_string(),
        TransitionPreset52::Zoom => "Zoom".to_string(),
        TransitionPreset52::Checker => "Checker".to_string(),
        TransitionPreset52::Wheel => "Wheel".to_string(),
        TransitionPreset52::Wedge => "Wedge".to_string(),
        _ => "Fade".to_string(),
    }
}

/// Encodes a [`LegacyPptPayload`] as a standards-compliant MS-PPT OLE2/CFB binary `.ppt` file
/// via `pptx5::engine::PresentationSession::export_ppt`.
pub fn pack_legacy_ppt(payload: &LegacyPptPayload) -> Result<Vec<u8>, ConsorsOfficeError> {
    if payload.slides.len() > pptx5::engine::MAX_PPT_SLIDES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "PPT 슬라이드 수({})가 상한({})을 초과했습니다.",
            payload.slides.len(),
            pptx5::engine::MAX_PPT_SLIDES
        )));
    }
    let mut sess = PresentationSession::new_blank_with_options(
        Emu(12_192_000),
        Emu(6_858_000),
        &consorsoffice_pptx5_open_options(),
    )
    .map_err(map_engine_error)?;

    let slides_list: Vec<LegacyPptSlide> = if payload.slides.is_empty() {
        vec![LegacyPptSlide {
            title: payload.title.clone(),
            bullets: Vec::new(),
            notes: String::new(),
            theme: "SignatureLavender".to_string(),
            transition: "Fade".to_string(),
        }]
    } else {
        payload.slides.clone()
    };

    for (idx, slide) in slides_list.iter().enumerate() {
        let s_idx = if idx == 0 {
            0
        } else {
            sess.add_slide(1).map_err(map_engine_error)?
        };
        if !slide.title.is_empty() {
            sess.add_preset_shape(
                s_idx,
                PresetId::RECT,
                Emu(838_200),
                Emu(365_125),
                Emu(10_515_600),
                Emu(1_325_563),
                None,
                Some(&slide.title),
            )
            .map_err(map_engine_error)?;
        }
        if !slide.bullets.is_empty() {
            let body = slide.bullets.join("\n");
            sess.add_preset_shape(
                s_idx,
                PresetId::RECT,
                Emu(838_200),
                Emu(1_825_625),
                Emu(10_515_600),
                Emu(4_381_500),
                None,
                Some(&body),
            )
            .map_err(map_engine_error)?;
        }
        if !slide.notes.is_empty() {
            let _ = sess.set_notes_slide_text(s_idx, &slide.notes);
        }
        let preset = parse_transition_name(&slide.transition);
        if preset != TransitionPreset52::None {
            let tr = SlideTransition52Spec {
                preset,
                ..SlideTransition52Spec::default()
            };
            let _ = sess.set_slide_transition_52(s_idx, &tr, None);
        }
    }

    let raw_ppt = sess.export_ppt().map_err(map_engine_error)?;
    // Preserve ConsorsOffice deck title/theme metadata in a small auxiliary stream when standard
    // MS-PPT records don't carry a separate presentation-level title or theme string.
    let cfb = CfbContainer::from_bytes(&raw_ppt, CfbLimits::default()).map_err(map_opc_error)?;
    let doc_name = ppt_stream_name();
    let Some(doc_stream) = cfb.get_stream(&doc_name) else {
        return Ok(raw_ppt);
    };
    let current_user = cfb.get_stream("Current User").unwrap_or(&[]);
    let mut meta = Vec::new();
    let title_b = payload.title.as_bytes();
    meta.extend_from_slice(&(title_b.len() as u32).to_le_bytes());
    meta.extend_from_slice(title_b);
    meta.extend_from_slice(&(slides_list.len() as u32).to_le_bytes());
    for s in &slides_list {
        let th = s.theme.as_bytes();
        let tr = s.transition.as_bytes();
        meta.extend_from_slice(&(th.len() as u32).to_le_bytes());
        meta.extend_from_slice(th);
        meta.extend_from_slice(&(tr.len() as u32).to_le_bytes());
        meta.extend_from_slice(tr);
    }
    let streams: [(&str, &[u8]); 3] = [
        ("Current User", current_user),
        (&doc_name, doc_stream),
        ("ConsorsOfficeMeta", &meta),
    ];
    CfbContainer::write_streams(&streams).map_err(map_opc_error)
}

fn parse_meta_stream(meta: &[u8]) -> Option<(String, Vec<(String, String)>)> {
    let mut off = 0usize;
    let rd_u32 = |buf: &[u8], pos: &mut usize| -> Option<usize> {
        let s = buf.get(*pos..(*pos).checked_add(4)?)?;
        *pos += 4;
        Some(u32::from_le_bytes([s[0], s[1], s[2], s[3]]) as usize)
    };
    let rd_str = |buf: &[u8], pos: &mut usize| -> Option<String> {
        let len = rd_u32(buf, pos)?;
        if len > 65_536 {
            return None;
        }
        let end = (*pos).checked_add(len)?;
        let s = std::str::from_utf8(buf.get(*pos..end)?).ok()?.to_string();
        *pos = end;
        Some(s)
    };
    let title = rd_str(meta, &mut off)?;
    let count = rd_u32(meta, &mut off)?.min(pptx5::engine::MAX_PPT_SLIDES);
    let mut per_slide = Vec::with_capacity(count);
    for _ in 0..count {
        let th = rd_str(meta, &mut off)?;
        let tr = rd_str(meta, &mut off)?;
        per_slide.push((th, tr));
    }
    Some((title, per_slide))
}

/// Wraps a flat `RT_SlidePersistAtom` (`0x03F3`) delimited legacy presentation document stream
/// (without outer `RT_SlideContainer` `0x03EE` containers) into standard `RT_SlideContainer`
/// records so `pptx5::engine::PresentationSession::open_ppt_with_options` decodes every slide
/// cleanly.
fn normalize_flat_ppt_stream(doc_stream: &[u8]) -> Option<Vec<u8>> {
    const RT_SLIDE: u16 = 0x03EE;
    const RT_SLIDE_PERSIST: u16 = 0x03F3;
    const MAX_FLAT_RECORDS: usize = 65_536;
    let mut pos = 0usize;
    let mut count = 0usize;
    let mut slide_chunks: Vec<Vec<u8>> = Vec::new();
    let mut current: Option<Vec<u8>> = None;

    while pos + 8 <= doc_stream.len() {
        count += 1;
        if count > MAX_FLAT_RECORDS {
            return None;
        }
        let rec_type = u16::from_le_bytes([doc_stream[pos + 2], doc_stream[pos + 3]]);
        let rec_len = u32::from_le_bytes([
            doc_stream[pos + 4],
            doc_stream[pos + 5],
            doc_stream[pos + 6],
            doc_stream[pos + 7],
        ]) as usize;
        let rec_end = pos.checked_add(8)?.checked_add(rec_len)?;
        if rec_end > doc_stream.len() {
            return None;
        }
        if rec_type == RT_SLIDE {
            return None;
        }
        if rec_type == RT_SLIDE_PERSIST {
            if let Some(chunk) = current.take() {
                slide_chunks.push(chunk);
            }
            current = Some(Vec::new());
        } else if let Some(ref mut chunk) = current {
            chunk.extend_from_slice(&doc_stream[pos..rec_end]);
        }
        pos = rec_end;
    }
    if let Some(chunk) = current {
        slide_chunks.push(chunk);
    }
    if slide_chunks.is_empty() {
        return None;
    }
    let mut wrapped = Vec::with_capacity(doc_stream.len() + slide_chunks.len() * 8);
    for chunk in slide_chunks {
        wrapped.extend_from_slice(&0x000Fu16.to_le_bytes());
        wrapped.extend_from_slice(&RT_SLIDE.to_le_bytes());
        wrapped.extend_from_slice(&(chunk.len() as u32).to_le_bytes());
        wrapped.extend_from_slice(&chunk);
    }
    let doc_name = ppt_stream_name();
    let streams: [(&str, &[u8]); 1] = [(&doc_name, &wrapped)];
    CfbContainer::write_streams(&streams).ok()
}

/// Decodes a legacy binary `.ppt` (MS-PPT 97–2003 OLE2/CFB) file via `pptx5` with Fail-Closed
/// encrypted-container detection and resource budgets.
pub fn unpack_legacy_ppt(bytes: &[u8]) -> Result<LegacyPptPayload, ConsorsOfficeError> {
    if bytes.is_empty() {
        return Err(ConsorsOfficeError::CorruptedContainer(
            "PPT 파일이 비어 있습니다.".to_string(),
        ));
    }
    if bytes.len() > pptx5::engine::MAX_PPT_BYTES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
            "PPT 파일 크기가 허용 상한(64 MiB)을 초과했습니다.".to_string(),
        ));
    }
    let cfb = CfbContainer::from_bytes(bytes, CfbLimits::default()).map_err(map_opc_error)?;
    if cfb.get_stream("EncryptedSummary").is_some()
        || crate::encrypted_container::is_ole2_offcrypto_encrypted(bytes)
    {
        return Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
            DocumentFormat::Ppt,
        ));
    }
    let meta_opt = cfb
        .get_stream("ConsorsOfficeMeta")
        .and_then(parse_meta_stream);

    let open_opts = consorsoffice_pptx5_open_options();
    let sess = match PresentationSession::open_ppt_with_options(bytes, &open_opts) {
        Ok(s) => s,
        Err(first_err) => {
            let mapped = map_engine_error(first_err);
            if matches!(mapped, ConsorsOfficeError::EncryptedDocumentUnsupported(_)) {
                return Err(mapped);
            }
            if let Some(wrapped) = cfb
                .get_stream(&ppt_stream_name())
                .and_then(normalize_flat_ppt_stream)
            {
                PresentationSession::open_ppt_with_options(&wrapped, &open_opts)
                    .map_err(map_engine_error)?
            } else {
                return Err(mapped);
            }
        }
    };

    let mut budget = DecodeBudget::new();
    let slide_count = sess.slide_count();
    let mut slides = Vec::with_capacity(slide_count);

    for s_idx in 0..slide_count {
        let resolved = sess.resolve_slide(s_idx).map_err(map_engine_error)?;
        let mut title = String::new();
        let mut bullets = Vec::new();
        for node in &resolved.nodes {
            let mut para_lines: Vec<String> = Vec::new();
            for para in &node.paragraphs {
                let mut line = String::new();
                for run in &para.runs {
                    line.push_str(&run.text);
                }
                for part in line.split(['\n', '\r']) {
                    let trimmed = part.trim();
                    if !trimmed.is_empty() {
                        para_lines.push(trimmed.to_string());
                    }
                }
            }
            if para_lines.is_empty() {
                if let Some(ref tl) = node.text_layout {
                    let mut line = String::new();
                    for span in &tl.svg_spans {
                        line.push_str(&span.text);
                    }
                    for part in line.split(['\n', '\r']) {
                        let t = part.trim();
                        if !t.is_empty() {
                            para_lines.push(t.to_string());
                        }
                    }
                }
            }
            if para_lines.is_empty() {
                continue;
            }
            if title.is_empty() {
                title = para_lines.remove(0);
                bullets.extend(para_lines);
            } else {
                bullets.extend(para_lines);
            }
        }
        let notes = sess.notes_slide_text(s_idx).unwrap_or_default();
        let (theme, transition) = meta_opt
            .as_ref()
            .and_then(|(_, per)| per.get(s_idx))
            .cloned()
            .unwrap_or_else(|| {
                let tr = sess
                    .slide_transition_52(s_idx)
                    .ok()
                    .map(|t| transition_to_name(t.preset))
                    .unwrap_or_else(|| "Fade".to_string());
                ("SignatureLavender".to_string(), tr)
            });

        budget.charge(title.len(), "PPT 슬라이드 제목")?;
        for b in &bullets {
            budget.charge(b.len(), "PPT 슬라이드 본문")?;
        }
        budget.charge(notes.len(), "PPT 슬라이드 발표자 노트")?;

        slides.push(LegacyPptSlide {
            title,
            bullets,
            notes,
            theme,
            transition,
        });
    }

    let title = meta_opt
        .map(|(t, _)| t)
        .filter(|t| !t.is_empty())
        .or_else(|| {
            slides
                .first()
                .map(|s| s.title.clone())
                .filter(|t| !t.is_empty())
        })
        .unwrap_or_else(|| "발표자료".to_string());
    budget.charge(title.len(), "PPT 제목")?;

    Ok(LegacyPptPayload { title, slides })
}
