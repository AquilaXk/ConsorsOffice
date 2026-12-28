//! Lossless ECMA-376 PresentationML (`.pptx`/`.ppsx`) reader for [`RichSlideDeck`].

use std::collections::{HashMap, HashSet};

use super::comments as pcom;
use super::deck_settings::{
    read_deck_settings, read_handout_footer, read_handout_master, read_notes_master,
    HANDOUT_MASTER_PATH, NOTES_MASTER_PATH,
};
use super::ext_read::{finish_ext, parse_bg, parse_timing};
use super::parity_ext::{parse_anim_sound, read_timing_media_opts};
use super::presentation::{
    extract_notes_xml_text, parse_slide_size_aspect, read_ppt_rels, resolve_ppt, SLIDESHOW_MAIN_CT,
};
use super::theme_cache::PptxThemeCache;
use super::transition::TransitionRead;
use crate::decode_budget::DecodeBudget;
use crate::office_codecs::checked_zip_xml_entries;
use crate::rich_slide::{RichSlide, RichSlideDeck};
use crate::rich_slide_ext::{charge_background, SlideComment};
use crate::rich_slide_guides::read_view_part;
use crate::rich_slide_media::{ClipReads, MediaKind};
use crate::rtf_xml_helpers::{extract_attr, extract_attr_from_fragment, extract_balanced_elements};
use crate::xml_stream::{XmlEvent, XmlReader};
use crate::{ConsorsOfficeError, OoxmlCodec, XmlSanitizer, ZipArchiveEntry};

const MAX_SLIDE_XML_EVENTS: usize = 512_000;

mod elements;
mod math;
use elements::{dispatch_shape_subtree, parse_pic, walk_grp_sp, SlideAccum};
pub(crate) use elements::{parse_cnvpr, parse_xfrm, resolve_rel_entry, GroupFrame, SlideCtx};

pub(crate) use crate::xml_stream::local_name as loc;

#[expect(
    clippy::too_many_arguments,
    reason = "PPTX slide scanning threads theme, media, budget, and package maps"
)]
fn scan_pptx_slide(
    s_xml: &str,
    sx: f64,
    sy: f64,
    slide_rels: &HashMap<String, String>,
    slide_paths: &[String],
    entry_map: &HashMap<&str, &ZipArchiveEntry>,
    xml_by_path: &HashMap<&str, &str>,
    media_cache: &mut HashMap<String, crate::RichImage>,
    clips: &mut ClipReads,
    budget: &mut DecodeBudget,
    palette: &super::theme_color::PptxThemePalette,
    clr_map: &super::theme_color::PptxClrMap,
    totals: (usize, usize, usize),
) -> Result<(SlideAccum, TransitionRead), ConsorsOfficeError> {
    let (total_el, total_img_b, total_math) = totals;
    let mut reader = XmlReader::with_budget(s_xml, MAX_SLIDE_XML_EVENTS);
    let (mut tr, mut in_tr, mut sp_d, mut d) =
        (TransitionRead::default(), false, None::<usize>, 0usize);
    let (mut in_bare_t, mut bare_t) = (false, String::new());
    let mut acc = SlideAccum {
        total_el,
        total_img_b,
        total_math,
        ..SlideAccum::default()
    };
    let mut groups = Vec::new();
    let mut ctx = SlideCtx {
        sx,
        sy,
        rels: slide_rels,
        slides: slide_paths,
        map: entry_map,
        xml: xml_by_path,
        cache: media_cache,
        clips,
        budget,
        palette,
        clr_map,
    };

    while let Some(ev) = reader.next_event()? {
        match &ev {
            XmlEvent::Start { name, attrs } => {
                d += 1;
                let ln = loc(name);
                if ln == "transition" {
                    in_tr = true;
                    tr.on_start(attrs);
                    continue;
                }
                if in_tr {
                    tr.on_child(ln, attrs);
                    continue;
                }
                if ln == "spTree" && sp_d.is_none() {
                    sp_d = Some(d);
                    continue;
                }
                if sp_d.is_none() && matches!(ln, "bg" | "timing") {
                    let is_bg = ln == "bg";
                    let sub = reader.collect_subtree(ev)?;
                    d -= 1;
                    if is_bg {
                        acc.x.background = parse_bg(&sub, &mut ctx)?;
                    } else {
                        parse_timing(&sub, &mut acc.x.anims, &mut ctx)?;
                        acc.x.media_opts.extend(read_timing_media_opts(&sub));
                    }
                    continue;
                }
                if sp_d.is_none() && ln == "t" {
                    in_bare_t = true;
                    bare_t.clear();
                }
                if sp_d.is_some_and(|sd| d == sd + 1)
                    && matches!(
                        ln,
                        "sp" | "pic" | "graphicFrame" | "cxnSp" | "grpSp" | "AlternateContent"
                    )
                {
                    let kind = ln;
                    let sub = reader.collect_subtree(ev)?;
                    d -= 1;
                    if kind == "grpSp" {
                        walk_grp_sp(&sub, 1, &mut groups, &mut ctx, &mut acc)?;
                    } else {
                        dispatch_shape_subtree(kind, &sub, &mut ctx, &groups, &mut acc)?;
                    }
                }
            }
            XmlEvent::Text(t) if in_bare_t => bare_t.push_str(t),
            XmlEvent::End(name) => {
                let ln = loc(name);
                if ln == "t" && in_bare_t {
                    in_bare_t = false;
                    if !bare_t.is_empty() {
                        acc.loose.push(std::mem::take(&mut bare_t));
                    }
                }
                if ln == "transition" {
                    in_tr = false;
                } else if in_tr {
                    tr.on_child_end();
                }
                if sp_d == Some(d) && ln == "spTree" {
                    sp_d = None;
                }
                d = d.saturating_sub(1);
            }
            _ => {}
        }
    }
    Ok((acc, tr))
}

struct SlideRelations {
    rels: HashMap<String, String>,
    layout_path: Option<String>,
    notes: String,
    comments: Vec<SlideComment>,
}

#[expect(
    clippy::too_many_arguments,
    reason = "slide relationship and comment resolution threads package maps and comment loss accounting"
)]
fn read_slide_relations_and_comments(
    slide_path: &str,
    entry_map: &HashMap<&str, &ZipArchiveEntry>,
    xml_by_path: &HashMap<&str, &str>,
    comment_authors: &HashMap<u32, String>,
    modern_authors: &HashMap<String, String>,
    comment_loss: &mut crate::rich_slide_ext::CommentLoss,
    consumed_modern: &mut HashSet<String>,
    budget: &mut DecodeBudget,
) -> Result<SlideRelations, ConsorsOfficeError> {
    let (dir, _) = slide_path.rsplit_once('/').unwrap_or(("", slide_path));
    let rels_path = crate::ooxml_shared_parts::part_rels_path(slide_path);
    let (mut slide_rels, mut layout_path, mut notes) = (HashMap::new(), None, String::new());
    let mut legacy_comment_path: Option<String> = None;
    let mut modern_comment_paths: Vec<String> = Vec::new();
    if let Some(&re) = entry_map.get(rels_path.as_str()) {
        let r_xml = xml_by_path
            .get(re.path.as_str())
            .copied()
            .ok_or_else(|| ConsorsOfficeError::InvalidUtf8(format!("{} UTF-8 오류", re.path)))?;
        for (attrs, _) in extract_balanced_elements(r_xml, "Relationship") {
            let (Some(id), Some(target)) = (
                extract_attr_from_fragment(attrs, "Id"),
                extract_attr_from_fragment(attrs, "Target"),
            ) else {
                continue;
            };
            if extract_attr_from_fragment(attrs, "TargetMode") == Some("External") {
                continue;
            }
            let rt = extract_attr_from_fragment(attrs, "Type").unwrap_or("");
            let tp = resolve_ppt(if target.starts_with("ppt/") { "" } else { dir }, target)?;
            if rt.ends_with("/slideLayout") && layout_path.is_none() {
                layout_path = Some(tp.clone());
            } else if rt.ends_with("/notesSlide") && notes.is_empty() {
                if let Some(&ne) = entry_map.get(tp.as_str()) {
                    let n_xml = xml_by_path.get(ne.path.as_str()).copied().ok_or_else(|| {
                        ConsorsOfficeError::InvalidUtf8(format!("{} UTF-8 오류", ne.path))
                    })?;
                    budget.charge(n_xml.len(), "PPTX 노트 XML")?;
                    if let Some(n) = extract_notes_xml_text(n_xml) {
                        notes = n;
                    }
                }
            }
            if rt == pcom::MODERN_COMMENTS_REL {
                modern_comment_paths.push(tp.clone());
            } else if rt.ends_with("/comments") && legacy_comment_path.is_none() {
                legacy_comment_path = Some(tp.clone());
            }
            slide_rels.insert(id.to_string(), tp);
        }
    }
    let mut comments = Vec::new();
    if let Some(lp) = legacy_comment_path.as_deref() {
        let unreadable_before = comment_loss.unreadable;
        let over_limit_before = comment_loss.over_limit;
        comments = pcom::read_comments(
            entry_map,
            xml_by_path,
            lp,
            comment_authors,
            comment_loss,
            budget,
        )?;
        let legacy_clean = comment_loss.unreadable == unreadable_before
            && comment_loss.over_limit == over_limit_before;
        for mp in &modern_comment_paths {
            if pcom::merge_modern_comments(
                &pcom::ModernCommentMerge {
                    entries: entry_map,
                    xml_by_path,
                    path: mp,
                    authors: modern_authors,
                    merge_extras: legacy_clean,
                },
                &mut comments,
                comment_loss,
                budget,
            )? {
                consumed_modern.insert(mp.clone());
            }
        }
    } else {
        for mp in &modern_comment_paths {
            if pcom::read_modern_comments(
                entry_map,
                xml_by_path,
                mp,
                modern_authors,
                &mut comments,
                comment_loss,
                budget,
            )? {
                consumed_modern.insert(mp.clone());
            }
        }
    }
    Ok(SlideRelations {
        rels: slide_rels,
        layout_path,
        notes,
        comments,
    })
}

/// Unpacks a `.pptx` or `.ppsx` OOXML package into a [`RichSlideDeck`].
pub fn unpack_pptx_rich(bytes: &[u8]) -> Result<RichSlideDeck, ConsorsOfficeError> {
    let entries = super::unpack_opc_entries(bytes)?;
    let parts = checked_zip_xml_entries(&entries)?;
    let xml_by_path: HashMap<&str, &str> = parts.iter().copied().collect();
    let xml_of = |entry: &ZipArchiveEntry| -> Result<&str, ConsorsOfficeError> {
        xml_by_path
            .get(entry.path.as_str())
            .copied()
            .ok_or_else(|| ConsorsOfficeError::InvalidUtf8(format!("{} UTF-8 오류", entry.path)))
    };
    let entry_map: HashMap<&str, &ZipArchiveEntry> =
        entries.iter().map(|e| (e.path.as_str(), e)).collect();
    let &pres_entry = entry_map.get("ppt/presentation.xml").ok_or_else(|| {
        ConsorsOfficeError::CorruptedContainer(
            "PPTX 필수 엔트리 'ppt/presentation.xml'이 누락되었습니다.".to_string(),
        )
    })?;
    let pres_xml = xml_of(pres_entry)?;
    let title = OoxmlCodec::pptx_title(xml_by_path.get("docProps/core.xml").copied(), pres_xml);
    let slideshow_ct = xml_by_path
        .get("[Content_Types].xml")
        .is_some_and(|ct| ct.contains(SLIDESHOW_MAIN_CT));
    let is_slideshow =
        slideshow_ct || extract_attr(pres_xml, "<p:presentation", "slideshow") == Some("1");
    let (aspect, orientation, sx, sy) = parse_slide_size_aspect(pres_xml)?;
    let mut budget = DecodeBudget::new();
    budget.charge(pres_xml.len(), "PPTX 프레젠테이션")?;

    let pres_rels = match entry_map.get("ppt/_rels/presentation.xml.rels") {
        Some(&e) => read_ppt_rels(xml_of(e)?, "ppt")?,
        None => HashMap::new(),
    };
    let ordered_slides =
        OoxmlCodec::ordered_pptx_slides(pres_xml, &entries, &entry_map, &pres_rels)?;

    let mut theme_cache = PptxThemeCache::new(&entry_map, &xml_by_path, &mut budget)?;
    let mut media_cache = HashMap::new();
    let mut clips = ClipReads::default();
    let (mut total_el, mut total_img_b, mut total_math) = (0usize, 0usize, 0usize);
    let mut seen_bg = HashSet::new();
    let mut slides = Vec::with_capacity(ordered_slides.len());

    let slide_paths: Vec<String> = ordered_slides.iter().map(|e| e.path.clone()).collect();
    let comment_authors = pcom::read_authors(&entry_map, &xml_by_path, &mut budget)?;
    let modern_authors_path = xml_by_path
        .get("ppt/_rels/presentation.xml.rels")
        .copied()
        .and_then(|r_xml| {
            extract_balanced_elements(r_xml, "Relationship")
                .into_iter()
                .find_map(|(attrs, _)| {
                    if extract_attr_from_fragment(attrs, "TargetMode") == Some("External") {
                        return None;
                    }
                    if extract_attr_from_fragment(attrs, "Type") != Some(pcom::MODERN_AUTHORS_REL) {
                        return None;
                    }
                    let target = extract_attr_from_fragment(attrs, "Target")?;
                    resolve_ppt(
                        if target.starts_with("ppt/") {
                            ""
                        } else {
                            "ppt"
                        },
                        target,
                    )
                    .ok()
                })
        });
    let modern_authors = pcom::read_modern_authors(
        &entry_map,
        &xml_by_path,
        modern_authors_path.as_deref(),
        &mut budget,
    )?;
    let mut comment_loss = crate::rich_slide_ext::CommentLoss::default();
    let mut consumed_modern: HashSet<String> = HashSet::new();
    for s_entry in ordered_slides {
        let s_xml = xml_of(s_entry)?;
        budget.charge(s_xml.len(), "PPTX 슬라이드 XML")?;
        let mut rel = read_slide_relations_and_comments(
            &s_entry.path,
            &entry_map,
            &xml_by_path,
            &comment_authors,
            &modern_authors,
            &mut comment_loss,
            &mut consumed_modern,
            &mut budget,
        )?;
        if rel.notes.is_empty() {
            if let Some(an) = extract_attr(s_xml, "<p:sld", "notes") {
                rel.notes = XmlSanitizer::unescape(an);
            }
        }
        budget.charge(rel.notes.len(), "PPTX 슬라이드 노트")?;
        let (layout, palette, clr_map) =
            theme_cache.resolve_for_slide(rel.layout_path.as_deref(), s_xml, &mut budget)?;

        let (mut acc, mut tr) = scan_pptx_slide(
            s_xml,
            sx,
            sy,
            &rel.rels,
            &slide_paths,
            &entry_map,
            &xml_by_path,
            &mut media_cache,
            &mut clips,
            &mut budget,
            &palette,
            &clr_map,
            (total_el, total_img_b, total_math),
        )?;
        total_el = acc.total_el;
        total_img_b = acc.total_img_b;
        total_math = acc.total_math;
        let mut s_title = acc.t_parts.join("\n");
        if s_title.is_empty() {
            if let Some(t) = extract_attr(s_xml, "<p:sld", "title") {
                s_title = XmlSanitizer::unescape(t);
            } else if acc.bullets.is_empty() && !acc.loose.is_empty() {
                s_title = acc.loose.remove(0);
            }
        }
        acc.bullets.extend(acc.loose);
        let hidden = matches!(extract_attr(s_xml, "<p:sld", "show"), Some("0" | "false"));
        let mut ext = finish_ext(std::mem::take(&mut acc.x), &mut acc.els, hidden)?;
        ext.master_layout_id = rel
            .layout_path
            .as_ref()
            .map(|_| layout.as_str().to_string());
        ext.comments = rel.comments;
        ext.transition_dir = tr.dir;
        ext.advance_after_ms = tr.advance_after_ms;
        ext.no_click_advance = tr.no_click_advance;
        ext.transition_ms = tr.duration_ms;
        // Only an audio clip is a transition sound: a placeholder or a part that is not audio gives none.
        let mut sound_ctx = SlideCtx {
            sx,
            sy,
            rels: &rel.rels,
            slides: &slide_paths,
            map: &entry_map,
            xml: &xml_by_path,
            cache: &mut media_cache,
            clips: &mut clips,
            budget: &mut budget,
            palette: &palette,
            clr_map: &clr_map,
        };
        let parsed_sound = tr.sound.take().and_then(|(name, rid)| {
            parse_anim_sound(name.as_deref(), rid.as_deref(), &mut sound_ctx)
        });
        ext.transition_sound_loop = tr.sound_loop;
        ext.transition_sound_stop = tr.sound_stop;
        if let Some(s) = parsed_sound {
            if s.audio
                .as_ref()
                .is_some_and(|c| c.kind() == MediaKind::Audio)
            {
                ext.transition_sound = Some(s);
            } else if crate::rich_slide_ext::ANIM_SOUND_PRESETS.contains(&s.name.as_str()) {
                ext.transition_sound_preset = Some(s.name);
            }
        }
        charge_background(&ext, &mut seen_bg, &mut total_img_b)?;
        slides.push(RichSlide {
            title: s_title,
            bullets: acc.bullets,
            notes: rel.notes,
            layout,
            transition: tr.transition,
            elements: acc.els,
            ext,
        });
    }
    let text_of = |path: &str| xml_by_path.get(path).copied();
    let mut settings = read_deck_settings(
        text_of("ppt/presProps.xml"),
        text_of("ppt/theme/theme1.xml"),
    )?;
    if let Some(master_xml) = text_of("ppt/slideMasters/slideMaster1.xml") {
        budget.charge(master_xml.len(), "PPTX 슬라이드 마스터 XML")?;
        settings.master_defaults = super::master_ext::read_master_defaults(master_xml);
        let master_rels = text_of("ppt/slideMasters/_rels/slideMaster1.xml.rels")
            .map(|r| read_ppt_rels(r, "ppt/slideMasters"))
            .transpose()?
            .unwrap_or_default();
        let (_, palette, clr_map) = theme_cache.resolve_for_slide(None, master_xml, &mut budget)?;
        settings.master_elements = super::master_ext::read_master_elements(
            master_xml,
            &master_rels,
            &entry_map,
            &xml_by_path,
            sx,
            sy,
            &palette,
            &clr_map,
            &mut total_img_b,
            &mut media_cache,
            &mut budget,
        )?;
    }
    if let Some(hm_xml) = text_of(HANDOUT_MASTER_PATH) {
        budget.charge(hm_xml.len(), "PPTX 유인물 마스터 XML")?;
        settings.handout_footer = read_handout_footer(hm_xml);
        settings.handout_master = read_handout_master(hm_xml);
    }
    if let Some(nm_xml) = text_of(NOTES_MASTER_PATH) {
        budget.charge(nm_xml.len(), "PPTX 노트 마스터 XML")?;
        settings.notes_master = read_notes_master(nm_xml);
    }
    if let Some(view) = text_of("ppt/viewProps.xml") {
        budget.charge(view.len(), "PPTX 보기 속성")?;
        // A part that is not a well-formed view part gives no guides and is not kept (the deck gets a fresh one).
        (settings.guides, settings.show_guides, settings.view_props) = read_view_part(view)?;
    }
    let paths: Vec<&str> = slide_paths.iter().map(String::as_str).collect();
    (settings.custom_shows, settings.sections) =
        super::show_lists::read_show_lists(pres_xml, &paths, &pres_rels)?;
    settings.media_dropped = clips.dropped;
    comment_loss.modern_slides = pcom::unconsumed_modern_slides(&entry_map, &consumed_modern);
    settings.comment_loss = comment_loss;
    settings.properties =
        crate::ooxml_shared_parts::read_core_properties(text_of("docProps/core.xml"), true);
    let deck = RichSlideDeck {
        title,
        is_slideshow,
        aspect,
        orientation,
        slides,
        elements_rejected: 0,
        settings,
    };
    deck.validate()?;
    Ok(deck)
}
