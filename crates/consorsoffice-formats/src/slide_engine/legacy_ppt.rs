//! Legacy binary `.ppt` (MS-PPT 97–2003 OLE2/CFB) pure-Rust codec built on
//! [`crate::Ole2ContainerCodec`] with Fail-Closed encryption detection and decode budgets.
//!
//! Reads standard MS-PPT streams (`Current User` -> `UserEditAtom` -> `PersistDirectoryAtom` ->
//! `Document`/`SlideContainer`/`NotesContainer`), linear nested `RT_Document`/`RT_Slide`/
//! `RT_Notes` layouts, and flat `RT_SlidePersistAtom` streams. Emits standards-compliant MS-PPT
//! binary containers (`Current User` + `PowerPoint Document` + `ConsorsOfficeMeta`) via
//! `Ole2ContainerCodec`.

use std::collections::BTreeMap;

use crate::decode_budget::DecodeBudget;
use crate::{
    ConsorsOfficeError, DocumentFormat, LegacyPptPayload, LegacyPptSlide, Ole2ContainerCodec,
};

/// Maximum accepted raw `.ppt` byte length (64 MiB).
pub const MAX_PPT_BYTES: usize = 64 * 1024 * 1024;
/// Maximum slides permitted in a legacy `.ppt` container.
pub const MAX_PPT_SLIDES: usize = 4_000;
const MAX_PPT_RECORDS: usize = 262_144;
const MAX_RECORD_DEPTH: usize = 64;

const RT_DOCUMENT: u16 = 0x03E8;
const RT_DOCUMENT_ATOM: u16 = 0x03E9;
const RT_END_DOCUMENT: u16 = 0x03EA;
const RT_SLIDE: u16 = 0x03EE;
const RT_SLIDE_ATOM: u16 = 0x03EF;
const RT_NOTES: u16 = 0x03F0;
const RT_NOTES_ATOM: u16 = 0x03F1;
const RT_ENVIRONMENT: u16 = 0x03F2;
const RT_SLIDE_PERSIST: u16 = 0x03F3;
const RT_MAIN_MASTER: u16 = 0x03F8;
const RT_SLIDESHOW_SLIDE_INFO: u16 = 0x03F9;
const RT_DRAWING_GROUP: u16 = 0x040B;
const RT_PP_DRAWING: u16 = 0x040C;
const RT_FONT_COLLECTION: u16 = 0x07D5;
const RT_COLOR_SCHEME: u16 = 0x07F0;
const RT_TEXT_HEADER_ATOM: u16 = 0x0F9F;
const RT_TEXT_CHARS_ATOM: u16 = 0x0FA0;
const RT_TEXT_BYTES_ATOM: u16 = 0x0FA8;
const RT_FONT_ENTITY_ATOM: u16 = 0x0FB7;
const RT_SLIDE_LIST_WITH_TEXT: u16 = 0x0FF0;
const RT_USER_EDIT: u16 = 0x0FF5;
const RT_CURRENT_USER: u16 = 0x0FF6;
const RT_PERSIST_DIRECTORY: u16 = 0x1772;
const ESCHER_CLIENT_TEXTBOX: u16 = 0xF00D;

const MASTER_PERSIST_ID: u32 = 2;
const FIRST_SLIDE_PERSIST_ID: u32 = 3;
const SLIDE_ID_BASE: u32 = 256;
const MASTER_SLIDE_ID: u32 = 0x8000_0000;
const HEADER_TOKEN_UNENCRYPTED: u32 = 0xE391_C05F;
const HEADER_TOKEN_ENCRYPTED: u32 = 0xF3D1_C4DF;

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

fn transition_name_to_effect_type(name: &str) -> Option<u8> {
    match name.trim().to_ascii_lowercase().as_str() {
        "" | "none" => None,
        "cut" => Some(0x05),
        "fade" => Some(0x26),
        "push" => Some(0x0A),
        "wipe" => Some(0x0B),
        "split" => Some(0x06),
        "reveal" => Some(0x08),
        "cover" => Some(0x07),
        "dissolve" => Some(0x11),
        "zoom" => Some(0x13),
        "checker" | "checkerboard" => Some(0x03),
        "wheel" => Some(0x17),
        "wedge" => Some(0x15),
        _ => Some(0x26),
    }
}

fn effect_type_to_transition_name(effect_type: u8) -> &'static str {
    match effect_type {
        0x00 => "None",
        0x03 => "Checker",
        0x05 => "Cut",
        0x06 => "Split",
        0x07 => "Cover",
        0x08 => "Reveal",
        0x0A => "Push",
        0x0B => "Wipe",
        0x11 => "Dissolve",
        0x13 => "Zoom",
        0x15 => "Wedge",
        0x17 => "Wheel",
        0x26 => "Fade",
        _ => "Fade",
    }
}

fn to_u32(n: usize) -> Result<u32, ConsorsOfficeError> {
    u32::try_from(n).map_err(|_| {
        ConsorsOfficeError::ResourceBudgetExceeded(
            "PPT 레코드가 형식 상한을 초과했습니다.".to_string(),
        )
    })
}

fn utf16le(s: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(s.len().saturating_mul(2));
    for unit in s.encode_utf16() {
        out.extend_from_slice(&unit.to_le_bytes());
    }
    out
}

fn decode_utf16le_lossy(raw: &[u8]) -> String {
    let mut units = Vec::with_capacity(raw.len() / 2);
    for chunk in raw.chunks_exact(2) {
        units.push(u16::from_le_bytes([chunk[0], chunk[1]]));
    }
    String::from_utf16_lossy(&units)
}

fn put_rec(
    buf: &mut Vec<u8>,
    ver: u8,
    inst: u16,
    rec_type: u16,
    body: &[u8],
) -> Result<(), ConsorsOfficeError> {
    buf.extend_from_slice(&((inst << 4) | u16::from(ver & 0x0F)).to_le_bytes());
    buf.extend_from_slice(&rec_type.to_le_bytes());
    buf.extend_from_slice(&to_u32(body.len())?.to_le_bytes());
    buf.extend_from_slice(body);
    Ok(())
}

fn rec_bytes(
    ver: u8,
    inst: u16,
    rec_type: u16,
    body: &[u8],
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let mut v = Vec::with_capacity(body.len() + 8);
    put_rec(&mut v, ver, inst, rec_type, body)?;
    Ok(v)
}

fn build_slide_persist_atom(persist_id: u32, slide_id: u32) -> Result<Vec<u8>, ConsorsOfficeError> {
    let mut body = [0u8; 20];
    body[0..4].copy_from_slice(&persist_id.to_le_bytes());
    body[12..16].copy_from_slice(&slide_id.to_le_bytes());
    rec_bytes(0, 0, RT_SLIDE_PERSIST, &body)
}

fn build_text_box(text_type: u32, text: &str) -> Result<Vec<u8>, ConsorsOfficeError> {
    let mut kids = Vec::new();
    put_rec(
        &mut kids,
        0,
        0,
        RT_TEXT_HEADER_ATOM,
        &text_type.to_le_bytes(),
    )?;
    put_rec(&mut kids, 0, 0, RT_TEXT_CHARS_ATOM, &utf16le(text))?;
    rec_bytes(0x0F, 0, ESCHER_CLIENT_TEXTBOX, &kids)
}

fn build_slide_container(
    slide: &LegacyPptSlide,
    notes_id: u32,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let mut kids = Vec::new();
    let mut slide_atom = [0u8; 24];
    slide_atom[12..16].copy_from_slice(&MASTER_SLIDE_ID.to_le_bytes());
    slide_atom[16..20].copy_from_slice(&notes_id.to_le_bytes());
    slide_atom[20..22].copy_from_slice(&0x0007u16.to_le_bytes());
    put_rec(&mut kids, 2, 0, RT_SLIDE_ATOM, &slide_atom)?;

    let mut drawing_kids = Vec::new();
    if !slide.title.is_empty() {
        drawing_kids.extend_from_slice(&build_text_box(0, &slide.title)?);
    }
    if !slide.bullets.is_empty() {
        let body = slide.bullets.join("\r");
        drawing_kids.extend_from_slice(&build_text_box(1, &body)?);
    }
    put_rec(&mut kids, 0x0F, 0, RT_PP_DRAWING, &drawing_kids)?;

    if let Some(effect_type) = transition_name_to_effect_type(&slide.transition) {
        let mut trans_info = [0u8; 16];
        trans_info[9] = effect_type;
        trans_info[10..12].copy_from_slice(&0x0004u16.to_le_bytes());
        put_rec(&mut kids, 0, 0, RT_SLIDESHOW_SLIDE_INFO, &trans_info)?;
    }

    rec_bytes(0x0F, 0, RT_SLIDE, &kids)
}

fn build_notes_container(slide_id: u32, notes: &str) -> Result<Vec<u8>, ConsorsOfficeError> {
    let mut kids = Vec::new();
    let mut notes_atom = [0u8; 8];
    notes_atom[0..4].copy_from_slice(&slide_id.to_le_bytes());
    notes_atom[4..6].copy_from_slice(&0x0007u16.to_le_bytes());
    put_rec(&mut kids, 1, 0, RT_NOTES_ATOM, &notes_atom)?;

    let drawing_kids = build_text_box(2, notes)?;
    put_rec(&mut kids, 0x0F, 0, RT_PP_DRAWING, &drawing_kids)?;
    rec_bytes(0x0F, 0, RT_NOTES, &kids)
}

fn build_main_master_container() -> Result<Vec<u8>, ConsorsOfficeError> {
    let mut kids = Vec::new();
    let mut slide_atom = [0u8; 24];
    slide_atom[20..22].copy_from_slice(&0x0007u16.to_le_bytes());
    put_rec(&mut kids, 2, 0, RT_SLIDE_ATOM, &slide_atom)?;
    let scheme = [
        0x00FF_FFFFu32,
        0x0000_0000,
        0x0080_8080,
        0x0000_0000,
        0x00E3_E0BB,
        0x0099_3333,
        0x0099_9900,
        0x0000_CC99,
    ];
    let mut scheme_bytes = Vec::with_capacity(32);
    for c in scheme {
        scheme_bytes.extend_from_slice(&c.to_le_bytes());
    }
    put_rec(&mut kids, 0, 1, RT_COLOR_SCHEME, &scheme_bytes)?;
    rec_bytes(0x0F, 0, RT_MAIN_MASTER, &kids)
}

fn build_environment_container() -> Result<Vec<u8>, ConsorsOfficeError> {
    let mut font_entity = [0u8; 68];
    for (i, unit) in "Arial".encode_utf16().enumerate() {
        let off = i * 2;
        font_entity[off..off + 2].copy_from_slice(&unit.to_le_bytes());
    }
    font_entity[67] = 0x22;
    let mut font_coll = Vec::new();
    put_rec(&mut font_coll, 0, 0, RT_FONT_ENTITY_ATOM, &font_entity)?;
    let mut env = Vec::new();
    put_rec(&mut env, 0x0F, 0, RT_FONT_COLLECTION, &font_coll)?;
    rec_bytes(0x0F, 0, RT_ENVIRONMENT, &env)
}

fn build_document_container(
    slides: &[LegacyPptSlide],
    notes_entries: &[(u32, u32)],
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let mut kids = Vec::new();
    let mut doc_atom = [0u8; 40];
    doc_atom[0..4].copy_from_slice(&5760i32.to_le_bytes()); // slideSize.x (10 in * 576)
    doc_atom[4..8].copy_from_slice(&4320i32.to_le_bytes()); // slideSize.y (7.5 in * 576)
    doc_atom[8..12].copy_from_slice(&4320i32.to_le_bytes());
    doc_atom[12..16].copy_from_slice(&5760i32.to_le_bytes());
    doc_atom[16..20].copy_from_slice(&1i32.to_le_bytes());
    doc_atom[20..24].copy_from_slice(&2i32.to_le_bytes());
    put_rec(&mut kids, 1, 0, RT_DOCUMENT_ATOM, &doc_atom)?;
    kids.extend_from_slice(&build_environment_container()?);
    put_rec(&mut kids, 0x0F, 0, RT_DRAWING_GROUP, &[])?;

    // Master SlideListWithText (instance 1)
    let master_list = build_slide_persist_atom(MASTER_PERSIST_ID, MASTER_SLIDE_ID)?;
    put_rec(&mut kids, 0x0F, 1, RT_SLIDE_LIST_WITH_TEXT, &master_list)?;

    // Slides SlideListWithText (instance 0)
    let mut slide_list = Vec::with_capacity(slides.len() * 28);
    for idx in 0..slides.len() {
        let persist_id = FIRST_SLIDE_PERSIST_ID + idx as u32;
        let slide_id = SLIDE_ID_BASE + idx as u32;
        slide_list.extend_from_slice(&build_slide_persist_atom(persist_id, slide_id)?);
    }
    put_rec(&mut kids, 0x0F, 0, RT_SLIDE_LIST_WITH_TEXT, &slide_list)?;

    // Notes SlideListWithText (instance 2)
    let mut notes_list = Vec::with_capacity(notes_entries.len() * 28);
    for &(notes_persist_id, notes_slide_id) in notes_entries {
        notes_list.extend_from_slice(&build_slide_persist_atom(notes_persist_id, notes_slide_id)?);
    }
    put_rec(&mut kids, 0x0F, 2, RT_SLIDE_LIST_WITH_TEXT, &notes_list)?;

    put_rec(&mut kids, 0, 0, RT_END_DOCUMENT, &[])?;
    rec_bytes(0x0F, 0, RT_DOCUMENT, &kids)
}

fn build_persist_directory(offsets: &[(u32, u32)]) -> Result<Vec<u8>, ConsorsOfficeError> {
    let mut body = Vec::new();
    // Chunk contiguous persist IDs into runs of at most 4095 (12-bit count field).
    let mut idx = 0usize;
    while idx < offsets.len() {
        let first_id = offsets[idx].0;
        let mut count = 1usize;
        while idx + count < offsets.len()
            && count < 4095
            && offsets[idx + count].0 == first_id + count as u32
        {
            count += 1;
        }
        let header_word = (first_id & 0x000F_FFFF) | ((count as u32) << 20);
        body.extend_from_slice(&header_word.to_le_bytes());
        for &(_, off) in &offsets[idx..idx + count] {
            body.extend_from_slice(&off.to_le_bytes());
        }
        idx += count;
    }
    rec_bytes(0, 0, RT_PERSIST_DIRECTORY, &body)
}

fn build_user_edit_atom(
    last_slide_id: u32,
    dir_offset: u32,
    persist_seed: u32,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let mut body = [0u8; 28];
    body[0..4].copy_from_slice(&last_slide_id.to_le_bytes());
    body[4..8].copy_from_slice(&0x0003_0000u32.to_le_bytes()); // version
    body[8..12].copy_from_slice(&0u32.to_le_bytes()); // offsetLastEdit
    body[12..16].copy_from_slice(&dir_offset.to_le_bytes());
    body[16..20].copy_from_slice(&1u32.to_le_bytes()); // docPersistIdRef
    body[20..24].copy_from_slice(&persist_seed.to_le_bytes());
    body[24..26].copy_from_slice(&1u16.to_le_bytes()); // lastView
    rec_bytes(0, 0, RT_USER_EDIT, &body)
}

fn build_current_user_stream(offset_to_current_edit: u32) -> Result<Vec<u8>, ConsorsOfficeError> {
    const USER: &str = "ConsorsOffice";
    let mut body = Vec::with_capacity(24 + USER.len());
    body.extend_from_slice(&0x14u32.to_le_bytes());
    body.extend_from_slice(&HEADER_TOKEN_UNENCRYPTED.to_le_bytes());
    body.extend_from_slice(&offset_to_current_edit.to_le_bytes());
    body.extend_from_slice(&(USER.len() as u16).to_le_bytes());
    body.extend_from_slice(&0x03F4u16.to_le_bytes());
    body.extend_from_slice(&[3, 0, 0, 0]);
    body.extend_from_slice(USER.as_bytes());
    body.extend_from_slice(&8u32.to_le_bytes());
    let mut out = rec_bytes(0, 0, RT_CURRENT_USER, &body)?;
    out.extend_from_slice(&utf16le(USER));
    Ok(out)
}

/// Encodes a [`LegacyPptPayload`] as a standards-compliant MS-PPT OLE2/CFB binary `.ppt` file
/// using [`Ole2ContainerCodec`].
pub fn pack_legacy_ppt(payload: &LegacyPptPayload) -> Result<Vec<u8>, ConsorsOfficeError> {
    if payload.slides.len() > MAX_PPT_SLIDES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "PPT 슬라이드 수({})가 상한({MAX_PPT_SLIDES})을 초과했습니다.",
            payload.slides.len()
        )));
    }

    let first_notes_persist = FIRST_SLIDE_PERSIST_ID + payload.slides.len() as u32;
    let mut notes_entries: Vec<(u32, u32)> = Vec::new();
    let mut notes_for_slide: Vec<(usize, u32, u32)> = Vec::new();
    for (idx, slide) in payload.slides.iter().enumerate() {
        if !slide.notes.is_empty() {
            let persist_id = first_notes_persist + notes_entries.len() as u32;
            let slide_id = SLIDE_ID_BASE + idx as u32;
            let notes_slide_id =
                SLIDE_ID_BASE + payload.slides.len() as u32 + notes_entries.len() as u32;
            notes_entries.push((persist_id, notes_slide_id));
            notes_for_slide.push((idx, persist_id, slide_id));
        }
    }

    let mut doc_stream = Vec::new();
    let mut persist_offsets: Vec<(u32, u32)> =
        Vec::with_capacity(2 + payload.slides.len() + notes_for_slide.len());

    // 1. DocumentContainer (persist ID 1)
    persist_offsets.push((1, to_u32(doc_stream.len())?));
    doc_stream.extend_from_slice(&build_document_container(&payload.slides, &notes_entries)?);

    // 2. MainMasterContainer (persist ID 2)
    persist_offsets.push((MASTER_PERSIST_ID, to_u32(doc_stream.len())?));
    doc_stream.extend_from_slice(&build_main_master_container()?);

    // 3. SlideContainers (persist IDs 3..3+N)
    for (idx, slide) in payload.slides.iter().enumerate() {
        let persist_id = FIRST_SLIDE_PERSIST_ID + idx as u32;
        let notes_id = notes_for_slide
            .iter()
            .find(|&&(s_idx, _, _)| s_idx == idx)
            .map_or(0, |&(_, np, _)| np);
        persist_offsets.push((persist_id, to_u32(doc_stream.len())?));
        doc_stream.extend_from_slice(&build_slide_container(slide, notes_id)?);
    }

    // 4. NotesContainers (only for slides with non-empty notes)
    for &(s_idx, persist_id, slide_id) in &notes_for_slide {
        persist_offsets.push((persist_id, to_u32(doc_stream.len())?));
        doc_stream.extend_from_slice(&build_notes_container(
            slide_id,
            &payload.slides[s_idx].notes,
        )?);
    }

    // 5. PersistDirectoryAtom + UserEditAtom
    let dir_offset = to_u32(doc_stream.len())?;
    doc_stream.extend_from_slice(&build_persist_directory(&persist_offsets)?);

    let edit_offset = to_u32(doc_stream.len())?;
    let last_slide_id = if payload.slides.is_empty() {
        SLIDE_ID_BASE
    } else {
        SLIDE_ID_BASE + (payload.slides.len() - 1) as u32
    };
    let persist_seed = first_notes_persist + notes_for_slide.len() as u32 + 1;
    doc_stream.extend_from_slice(&build_user_edit_atom(
        last_slide_id,
        dir_offset,
        persist_seed,
    )?);

    let current_user = build_current_user_stream(edit_offset)?;

    let mut meta = Vec::new();
    let title_b = payload.title.as_bytes();
    meta.extend_from_slice(&(title_b.len() as u32).to_le_bytes());
    meta.extend_from_slice(title_b);
    meta.extend_from_slice(&(payload.slides.len() as u32).to_le_bytes());
    for s in &payload.slides {
        let th = s.theme.as_bytes();
        let tr = s.transition.as_bytes();
        meta.extend_from_slice(&(th.len() as u32).to_le_bytes());
        meta.extend_from_slice(th);
        meta.extend_from_slice(&(tr.len() as u32).to_le_bytes());
        meta.extend_from_slice(tr);
    }

    let streams = vec![
        ("Current User".to_string(), current_user),
        (ppt_stream_name(), doc_stream),
        ("ConsorsOfficeMeta".to_string(), meta),
    ];
    Ole2ContainerCodec::pack(&streams)
}

fn rd_u16(buf: &[u8], off: usize) -> Option<u16> {
    let s = buf.get(off..off.checked_add(2)?)?;
    Some(u16::from_le_bytes([s[0], s[1]]))
}

fn rd_u32(buf: &[u8], off: usize) -> Option<u32> {
    let s = buf.get(off..off.checked_add(4)?)?;
    Some(u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
}

#[derive(Debug, Clone, Copy)]
struct PptRec {
    ver: u8,
    inst: u16,
    ty: u16,
    start: usize,
    end: usize,
}

fn parse_record_at(buf: &[u8], pos: usize) -> Option<PptRec> {
    let word = rd_u16(buf, pos)?;
    let ty = rd_u16(buf, pos + 2)?;
    let len = rd_u32(buf, pos + 4)? as usize;
    let start = pos.checked_add(8)?;
    let end = start.checked_add(len)?;
    if end > buf.len() {
        return None;
    }
    Some(PptRec {
        ver: (word & 0x000F) as u8,
        inst: word >> 4,
        ty,
        start,
        end,
    })
}

fn iter_child_records(
    buf: &[u8],
    start: usize,
    end: usize,
    budget_records: &mut usize,
) -> Result<Vec<PptRec>, ConsorsOfficeError> {
    let mut out = Vec::new();
    let mut pos = start;
    while pos + 8 <= end {
        *budget_records += 1;
        if *budget_records > MAX_PPT_RECORDS {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "PPT 레코드 수가 허용 상한을 초과했습니다.".to_string(),
            ));
        }
        let Some(rec) = parse_record_at(buf, pos) else {
            break;
        };
        if rec.end > end {
            break;
        }
        out.push(rec);
        pos = rec.end;
    }
    Ok(out)
}

#[derive(Default)]
struct ExtractedSlideData {
    title: String,
    bullets: Vec<String>,
    notes: String,
    transition: Option<String>,
}

fn push_text_lines(dst: &mut ExtractedSlideData, text_type: Option<u32>, raw_text: &str) {
    let mut lines: Vec<String> = Vec::new();
    for part in raw_text.split(['\r', '\n', '\x0B']) {
        let trimmed = part.trim();
        if !trimmed.is_empty() {
            lines.push(trimmed.to_string());
        }
    }
    if lines.is_empty() {
        return;
    }
    match text_type {
        Some(2) => {
            if !dst.notes.is_empty() {
                dst.notes.push('\n');
            }
            dst.notes.push_str(&lines.join("\n"));
        }
        Some(0 | 6) => {
            if dst.title.is_empty() {
                dst.title = lines.remove(0);
            }
            dst.bullets.extend(lines);
        }
        _ => {
            if dst.title.is_empty() && text_type.is_none() {
                dst.title = lines.remove(0);
                dst.bullets.extend(lines);
            } else {
                dst.bullets.extend(lines);
            }
        }
    }
}

fn walk_container_text(
    buf: &[u8],
    start: usize,
    end: usize,
    depth: usize,
    records_seen: &mut usize,
    dst: &mut ExtractedSlideData,
) -> Result<(), ConsorsOfficeError> {
    if depth > MAX_RECORD_DEPTH {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
            "PPT 레코드 중첩 깊이가 허용 상한을 초과했습니다.".to_string(),
        ));
    }
    let children = iter_child_records(buf, start, end, records_seen)?;
    let mut current_text_type: Option<u32> = None;
    for rec in children {
        if rec.ver == 0x0F {
            walk_container_text(buf, rec.start, rec.end, depth + 1, records_seen, dst)?;
            continue;
        }
        match rec.ty {
            RT_TEXT_HEADER_ATOM => {
                if let Some(tt) = rd_u32(buf, rec.start) {
                    current_text_type = Some(tt);
                }
            }
            RT_TEXT_CHARS_ATOM => {
                let text = decode_utf16le_lossy(&buf[rec.start..rec.end]);
                push_text_lines(dst, current_text_type, &text);
            }
            RT_TEXT_BYTES_ATOM => {
                let text: String = buf[rec.start..rec.end].iter().map(|&b| b as char).collect();
                push_text_lines(dst, current_text_type, &text);
            }
            RT_SLIDESHOW_SLIDE_INFO => {
                if rec.end - rec.start >= 10 {
                    let effect_type = buf[rec.start + 9];
                    dst.transition = Some(effect_type_to_transition_name(effect_type).to_string());
                }
            }
            _ => {}
        }
    }
    Ok(())
}

fn parse_meta_stream(meta: &[u8]) -> Option<(String, Vec<(String, String)>)> {
    let mut off = 0usize;
    let rd_len = |buf: &[u8], pos: &mut usize| -> Option<usize> {
        let s = buf.get(*pos..(*pos).checked_add(4)?)?;
        *pos += 4;
        Some(u32::from_le_bytes([s[0], s[1], s[2], s[3]]) as usize)
    };
    let rd_str = |buf: &[u8], pos: &mut usize| -> Option<String> {
        let len = rd_len(buf, pos)?;
        if len > 65_536 {
            return None;
        }
        let end = (*pos).checked_add(len)?;
        let s = std::str::from_utf8(buf.get(*pos..end)?).ok()?.to_string();
        *pos = end;
        Some(s)
    };
    let title = rd_str(meta, &mut off)?;
    let count = rd_len(meta, &mut off)?.min(MAX_PPT_SLIDES);
    let mut per_slide = Vec::with_capacity(count);
    for _ in 0..count {
        let th = rd_str(meta, &mut off)?;
        let tr = rd_str(meta, &mut off)?;
        per_slide.push((th, tr));
    }
    Some((title, per_slide))
}

type PersistDirectory = (u32, BTreeMap<u32, usize>);

fn parse_persist_chain(
    current_user: &[u8],
    doc_stream: &[u8],
    records_seen: &mut usize,
) -> Result<Option<PersistDirectory>, ConsorsOfficeError> {
    let Some(cu_rec) = parse_record_at(current_user, 0) else {
        return Ok(None);
    };
    if cu_rec.ty != RT_CURRENT_USER || cu_rec.end - cu_rec.start < 12 {
        return Ok(None);
    }
    let header_token = rd_u32(current_user, cu_rec.start + 4).unwrap_or(0);
    if header_token == HEADER_TOKEN_ENCRYPTED {
        return Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
            DocumentFormat::Ppt,
        ));
    }
    let mut edit_off = rd_u32(current_user, cu_rec.start + 8).unwrap_or(0) as usize;
    let mut offsets: BTreeMap<u32, usize> = BTreeMap::new();
    let mut doc_persist_ref: Option<u32> = None;
    let mut seen_edits = std::collections::HashSet::new();

    // Walk incremental UserEditAtom chain (oldest edits overlaid by newer edits).
    let mut edit_chain: Vec<(u32, usize)> = Vec::new();
    while edit_off > 0 || edit_chain.is_empty() {
        if !seen_edits.insert(edit_off) || edit_chain.len() > 256 {
            break;
        }
        let Some(ue) = parse_record_at(doc_stream, edit_off) else {
            break;
        };
        if ue.ty != RT_USER_EDIT || ue.end - ue.start < 20 {
            break;
        }
        *records_seen += 1;
        if *records_seen > MAX_PPT_RECORDS {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "PPT 레코드 수가 허용 상한을 초과했습니다.".to_string(),
            ));
        }
        let last_edit = rd_u32(doc_stream, ue.start + 8).unwrap_or(0) as usize;
        let dir_off = rd_u32(doc_stream, ue.start + 12).unwrap_or(0) as usize;
        let doc_ref = rd_u32(doc_stream, ue.start + 16).unwrap_or(1);
        if doc_persist_ref.is_none() {
            doc_persist_ref = Some(doc_ref);
        }
        edit_chain.push((doc_ref, dir_off));
        if last_edit == 0 {
            break;
        }
        edit_off = last_edit;
    }

    if edit_chain.is_empty() {
        return Ok(None);
    }

    // Apply persist directories from oldest to newest so latest offsets win.
    for &(_, dir_off) in edit_chain.iter().rev() {
        let Some(dir) = parse_record_at(doc_stream, dir_off) else {
            continue;
        };
        if dir.ty != RT_PERSIST_DIRECTORY {
            continue;
        }
        let mut p = dir.start;
        while p + 4 <= dir.end {
            let word = rd_u32(doc_stream, p).unwrap_or(0);
            let first = word & 0x000F_FFFF;
            let count = (word >> 20) as usize;
            p += 4;
            for i in 0..count {
                if p + 4 > dir.end {
                    break;
                }
                *records_seen += 1;
                if *records_seen > MAX_PPT_RECORDS {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                        "PPT 퍼시스트 디렉터리 엔트리 수가 허용 상한을 초과했습니다.".to_string(),
                    ));
                }
                let Some(obj_off) = rd_u32(doc_stream, p) else {
                    break;
                };
                if offsets.len() >= MAX_PPT_RECORDS && !offsets.contains_key(&(first + i as u32)) {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                        "PPT 퍼시스트 디렉터리 크기가 허용 상한을 초과했습니다.".to_string(),
                    ));
                }
                offsets.insert(first + i as u32, obj_off as usize);
                p += 4;
            }
        }
    }

    Ok(doc_persist_ref.map(|doc_ref| (doc_ref, offsets)))
}

fn parse_slides_via_persist_directory(
    doc_stream: &[u8],
    doc_ref: u32,
    offsets: &BTreeMap<u32, usize>,
    records_seen: &mut usize,
) -> Result<Option<Vec<ExtractedSlideData>>, ConsorsOfficeError> {
    let Some(&doc_off) = offsets.get(&doc_ref) else {
        return Ok(None);
    };
    let Some(doc_rec) = parse_record_at(doc_stream, doc_off) else {
        return Ok(None);
    };
    if doc_rec.ty != RT_DOCUMENT {
        return Ok(None);
    }

    let doc_children = iter_child_records(doc_stream, doc_rec.start, doc_rec.end, records_seen)?;
    let mut slide_refs: Vec<(u32, u32)> = Vec::new();
    let mut notes_refs: Vec<u32> = Vec::new();
    for child in doc_children {
        if child.ty != RT_SLIDE_LIST_WITH_TEXT {
            continue;
        }
        let list_kids = iter_child_records(doc_stream, child.start, child.end, records_seen)?;
        match child.inst {
            0 => {
                for atom in list_kids {
                    if atom.ty == RT_SLIDE_PERSIST && atom.end - atom.start >= 16 {
                        let persist_id = rd_u32(doc_stream, atom.start).unwrap_or(0);
                        let slide_id = rd_u32(doc_stream, atom.start + 12).unwrap_or(0);
                        slide_refs.push((persist_id, slide_id));
                    }
                }
            }
            2 => {
                for atom in list_kids {
                    if atom.ty == RT_SLIDE_PERSIST && atom.end - atom.start >= 4 {
                        let persist_id = rd_u32(doc_stream, atom.start).unwrap_or(0);
                        notes_refs.push(persist_id);
                    }
                }
            }
            _ => {}
        }
    }

    if slide_refs.len() > MAX_PPT_SLIDES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "PPT 슬라이드 수({})가 상한({MAX_PPT_SLIDES})을 초과했습니다.",
            slide_refs.len()
        )));
    }

    // Index notes text by target slide_id from NotesAtom.
    let mut notes_by_slide_id: BTreeMap<u32, String> = BTreeMap::new();
    for notes_persist in notes_refs {
        let Some(&notes_off) = offsets.get(&notes_persist) else {
            continue;
        };
        let Some(notes_rec) = parse_record_at(doc_stream, notes_off) else {
            continue;
        };
        if notes_rec.ty != RT_NOTES {
            continue;
        }
        let kids = iter_child_records(doc_stream, notes_rec.start, notes_rec.end, records_seen)?;
        let target_slide_id = kids
            .iter()
            .find(|r| r.ty == RT_NOTES_ATOM && r.end - r.start >= 4)
            .and_then(|r| rd_u32(doc_stream, r.start));
        let mut extracted = ExtractedSlideData::default();
        walk_container_text(
            doc_stream,
            notes_rec.start,
            notes_rec.end,
            0,
            records_seen,
            &mut extracted,
        )?;
        let note_text = if !extracted.notes.is_empty() {
            extracted.notes
        } else {
            let mut parts = Vec::new();
            if !extracted.title.is_empty() {
                parts.push(extracted.title);
            }
            parts.extend(extracted.bullets);
            parts.join("\n")
        };
        if let Some(sid) = target_slide_id {
            if !note_text.is_empty() {
                notes_by_slide_id.insert(sid, note_text);
            }
        }
    }

    let mut out = Vec::with_capacity(slide_refs.len());
    for (persist_id, slide_id) in slide_refs {
        let mut data = ExtractedSlideData::default();
        if let Some(&sl_off) = offsets.get(&persist_id) {
            if let Some(sl_rec) = parse_record_at(doc_stream, sl_off) {
                if sl_rec.ty == RT_SLIDE {
                    walk_container_text(
                        doc_stream,
                        sl_rec.start,
                        sl_rec.end,
                        0,
                        records_seen,
                        &mut data,
                    )?;
                }
            }
        }
        if data.notes.is_empty() {
            if let Some(n) = notes_by_slide_id.get(&slide_id) {
                data.notes = n.clone();
            }
        }
        out.push(data);
    }

    Ok(Some(out))
}

fn parse_slides_linear(
    doc_stream: &[u8],
    records_seen: &mut usize,
) -> Result<Vec<ExtractedSlideData>, ConsorsOfficeError> {
    let top = iter_child_records(doc_stream, 0, doc_stream.len(), records_seen)?;
    let has_slide_container = top.iter().any(|r| r.ty == RT_SLIDE);

    if has_slide_container {
        let mut slides: Vec<ExtractedSlideData> = Vec::new();
        let mut notes_by_slide_id: BTreeMap<u32, String> = BTreeMap::new();
        let mut loose_notes: Vec<String> = Vec::new();
        for rec in top {
            match rec.ty {
                RT_SLIDE => {
                    if slides.len() >= MAX_PPT_SLIDES {
                        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                            "PPT 슬라이드 수가 상한({MAX_PPT_SLIDES})을 초과했습니다."
                        )));
                    }
                    let mut data = ExtractedSlideData::default();
                    walk_container_text(
                        doc_stream,
                        rec.start,
                        rec.end,
                        0,
                        records_seen,
                        &mut data,
                    )?;
                    slides.push(data);
                }
                RT_NOTES => {
                    let kids = iter_child_records(doc_stream, rec.start, rec.end, records_seen)?;
                    let target_sid = kids
                        .iter()
                        .find(|r| r.ty == RT_NOTES_ATOM && r.end - r.start >= 4)
                        .and_then(|r| rd_u32(doc_stream, r.start));
                    let mut data = ExtractedSlideData::default();
                    walk_container_text(
                        doc_stream,
                        rec.start,
                        rec.end,
                        0,
                        records_seen,
                        &mut data,
                    )?;
                    let note_text = if !data.notes.is_empty() {
                        data.notes
                    } else {
                        let mut parts = Vec::new();
                        if !data.title.is_empty() {
                            parts.push(data.title);
                        }
                        parts.extend(data.bullets);
                        parts.join("\n")
                    };
                    if !note_text.is_empty() {
                        if let Some(sid) = target_sid {
                            notes_by_slide_id.insert(sid, note_text);
                        } else {
                            loose_notes.push(note_text);
                        }
                    }
                }
                _ => {}
            }
        }
        for (idx, slide) in slides.iter_mut().enumerate() {
            if slide.notes.is_empty() {
                let sid = SLIDE_ID_BASE + idx as u32;
                if let Some(n) = notes_by_slide_id.get(&sid) {
                    slide.notes = n.clone();
                } else if let Some(n) = loose_notes.get(idx) {
                    slide.notes = n.clone();
                }
            }
        }
        return Ok(slides);
    }

    // Flat RT_SlidePersistAtom-delimited stream fallback.
    let mut slides: Vec<ExtractedSlideData> = Vec::new();
    let mut current: Option<ExtractedSlideData> = None;
    let mut current_text_type: Option<u32> = None;
    for rec in top {
        match rec.ty {
            RT_SLIDE_PERSIST => {
                if let Some(done) = current.take() {
                    slides.push(done);
                    if slides.len() >= MAX_PPT_SLIDES {
                        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                            "PPT 슬라이드 수가 상한({MAX_PPT_SLIDES})을 초과했습니다."
                        )));
                    }
                }
                current = Some(ExtractedSlideData::default());
                current_text_type = None;
            }
            RT_TEXT_HEADER_ATOM => {
                current_text_type = rd_u32(doc_stream, rec.start);
            }
            RT_TEXT_CHARS_ATOM => {
                let text = decode_utf16le_lossy(&doc_stream[rec.start..rec.end]);
                let slot = current.get_or_insert_with(ExtractedSlideData::default);
                push_text_lines(slot, current_text_type, &text);
            }
            RT_TEXT_BYTES_ATOM => {
                let text: String = doc_stream[rec.start..rec.end]
                    .iter()
                    .map(|&b| b as char)
                    .collect();
                let slot = current.get_or_insert_with(ExtractedSlideData::default);
                push_text_lines(slot, current_text_type, &text);
            }
            _ => {}
        }
    }
    if let Some(done) = current {
        slides.push(done);
    }
    Ok(slides)
}

/// Decodes a legacy binary `.ppt` (MS-PPT 97–2003 OLE2/CFB) file using [`Ole2ContainerCodec`]
/// with Fail-Closed encrypted-container detection and resource budgets.
pub fn unpack_legacy_ppt(bytes: &[u8]) -> Result<LegacyPptPayload, ConsorsOfficeError> {
    if bytes.is_empty() {
        return Err(ConsorsOfficeError::CorruptedContainer(
            "PPT 파일이 비어 있습니다.".to_string(),
        ));
    }
    if bytes.len() > MAX_PPT_BYTES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
            "PPT 파일 크기가 허용 상한(64 MiB)을 초과했습니다.".to_string(),
        ));
    }
    if crate::encrypted_container::is_ole2_offcrypto_encrypted(bytes) {
        return Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
            DocumentFormat::Ppt,
        ));
    }
    let streams = Ole2ContainerCodec::unpack(bytes)?;
    let find_stream = |wanted: &str| -> Option<&[u8]> {
        streams
            .iter()
            .find(|s| s.name.eq_ignore_ascii_case(wanted))
            .map(|s| s.data.as_slice())
    };
    if find_stream("EncryptedSummary").is_some() {
        return Err(ConsorsOfficeError::EncryptedDocumentUnsupported(
            DocumentFormat::Ppt,
        ));
    }

    let doc_name = ppt_stream_name();
    let doc_stream = find_stream(&doc_name).ok_or_else(|| {
        ConsorsOfficeError::CorruptedContainer(
            "PPT 컨테이너에 필수 프레젠테이션 스트림이 없습니다.".to_string(),
        )
    })?;

    let meta_opt = find_stream("ConsorsOfficeMeta").and_then(parse_meta_stream);
    let mut records_seen = 0usize;

    let extracted_slides = if let Some(cu) = find_stream("Current User") {
        if let Some((doc_ref, offsets)) = parse_persist_chain(cu, doc_stream, &mut records_seen)? {
            match parse_slides_via_persist_directory(
                doc_stream,
                doc_ref,
                &offsets,
                &mut records_seen,
            )? {
                Some(slides) => slides,
                None => parse_slides_linear(doc_stream, &mut records_seen)?,
            }
        } else {
            parse_slides_linear(doc_stream, &mut records_seen)?
        }
    } else {
        parse_slides_linear(doc_stream, &mut records_seen)?
    };

    let mut budget = DecodeBudget::new();
    let mut slides = Vec::with_capacity(extracted_slides.len());
    for (s_idx, extracted) in extracted_slides.into_iter().enumerate() {
        let (theme, transition) = meta_opt
            .as_ref()
            .and_then(|(_, per)| per.get(s_idx))
            .cloned()
            .unwrap_or_else(|| {
                let tr = extracted.transition.unwrap_or_else(|| "Fade".to_string());
                ("SignatureLavender".to_string(), tr)
            });

        budget.charge(extracted.title.len(), "PPT 슬라이드 제목")?;
        for b in &extracted.bullets {
            budget.charge(b.len(), "PPT 슬라이드 본문")?;
        }
        budget.charge(extracted.notes.len(), "PPT 슬라이드 발표자 노트")?;

        slides.push(LegacyPptSlide {
            title: extracted.title,
            bullets: extracted.bullets,
            notes: extracted.notes,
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
