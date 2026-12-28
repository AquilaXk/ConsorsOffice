//! ODF 1.3 Presentation (`.odp`) parity extensions (`PD-427` / `PD-428`):
//! - Presentation show loop & manual advance (`<presentation:settings presentation:endless="true">`)
//! - `settings.xml` drawing guides (`SnapLinesDrawing`), color scheme, font scheme, and master defaults
//! - Image cropping (`fo:clip="rect(t r b l)"`) and per-element font faces (`fo:font-family`)
//! - Gradient/picture element fills via `OdpFills`
//! - Sections (`EoSections`) and transition sound names (`EoSoundNames`) in the `eo:deck-settings` config item set (PD-1111):
//!   ODF has no standard place for either, so our round trip keeps them in the same extension pattern as the settings above.
//!   Other programs ignore the `eo:deck-settings` set (the reference app drops it when it rewrites `settings.xml`).
//!
//! Reuse (구현 원칙 3단계):
//! (1) No permissive Rust crate parses ODF presentation `settings.xml` / `fo:clip`;
//! (2) reuses `XmlReader`, `parse_length_pt`, `ColorScheme`, `ThemeFontScheme`, `SlideGuide`, `finish_sections`;
//! (3) clean-room ODF 1.3 (§§10.9, 20.175) with Fail-Closed bounds.

use std::fmt::Write;

use crate::rich_document::normalize_hex_color;
use crate::rich_image_layout::RichImageCrop;
use crate::rich_slide::{parse_length_pt, RichSlide, SlideBox};
use crate::rich_slide_ext::{
    clamp_footer_text, clean_face, finish_sections, ColorScheme, DeckSection, DeckSettings,
    HandoutFooter, HandoutMasterSettings, MasterTextDefaults, NotesMasterSettings, SlideAnimSound,
    SlideDate, ThemeFontScheme, COLOR_SCHEME_SLOTS, HANDOUT_SLIDES_PER_PAGE, MAX_SECTIONS,
};
use crate::rich_slide_guides::{SlideGuide, GUIDE_UNITS_PER_PT, MAX_GUIDE_POS, MAX_SLIDE_GUIDES};
use crate::rtf_xml_helpers::extract_attr;
use crate::xml_stream::{attr, XmlEvent, XmlReader};
use crate::{ConsorsOfficeError, XmlSanitizer, ZipArchiveEntry};

const MAX_SETTINGS_EVENTS: usize = 16_384;

/// Page name of a slide without a title in a deck with custom shows; a reader does not take it for the slide's title.
pub(crate) const UNTITLED_PAGE_PREFIX: &str = "eo-page-";

/// Names of the pages (`draw:page@draw:name`) in order. A deck with custom shows needs one name per page that is unique and has
/// no comma (`presentation:pages` is a comma separated list of them); any other deck keeps the slide titles.
pub(crate) fn page_names(deck: &crate::RichSlideDeck) -> Vec<String> {
    let has_slide_jump = deck.slides.iter().any(|s| {
        s.ext.fx.iter().any(|f| {
            matches!(
                f.action.click,
                Some(crate::rich_slide_ext::SlideJump::Slide(_))
            ) || matches!(
                f.action.hover,
                Some(crate::rich_slide_ext::SlideJump::Slide(_))
            )
        })
    });
    if deck.settings.custom_shows.is_empty() && !has_slide_jump {
        return deck.slides.iter().map(|s| s.title.clone()).collect();
    }
    let mut taken = std::collections::HashSet::new();
    deck.slides
        .iter()
        .enumerate()
        .map(|(i, s)| {
            let base = crate::rich_slide_ext::clean_name(&s.title.replace(',', " "), 64)
                .unwrap_or_else(|| format!("{UNTITLED_PAGE_PREFIX}{}", i + 1));
            let mut name = base.clone();
            let mut n = 2;
            while !taken.insert(name.clone()) {
                name = format!("{base} ({n})");
                n += 1;
            }
            name
        })
        .collect()
}

/// Emits `<presentation:settings>` inside `<office:presentation>` when show-loop, manual-advance or a custom show is set.
pub(crate) fn presentation_settings_xml(settings: &DeckSettings, pages: &[String]) -> String {
    if !settings.show_loop && !settings.manual_advance && settings.custom_shows.is_empty() {
        return String::new();
    }
    let mut s = String::from("<presentation:settings");
    if settings.show_loop {
        s.push_str(" presentation:endless=\"true\"");
    }
    if settings.manual_advance {
        s.push_str(" presentation:force-manual=\"true\"");
    }
    s.push('>');
    for show in &settings.custom_shows {
        let list: Vec<&str> = show
            .slides
            .iter()
            .filter_map(|&i| pages.get(i).map(String::as_str))
            .collect();
        let _ = write!(
            s,
            "<presentation:show presentation:name=\"{}\" presentation:pages=\"{}\"/>",
            XmlSanitizer::escape(&show.name),
            XmlSanitizer::escape(&list.join(","))
        );
    }
    s.push_str("</presentation:settings>");
    s
}

/// The `presentation:show` entries of `content.xml` as custom shows over the pages named `pages` (in order). A name that is not a
/// page is dropped; the first page of a name wins.
pub(crate) fn read_custom_shows(
    raw: Vec<(String, String)>,
    pages: &[String],
) -> Result<Vec<crate::rich_slide_ext::CustomShow>, ConsorsOfficeError> {
    let mut first = std::collections::HashMap::new();
    for (i, name) in pages.iter().enumerate() {
        first.entry(name.as_str()).or_insert(i);
    }
    let shows = raw
        .into_iter()
        .map(|(name, list)| crate::rich_slide_ext::CustomShow {
            name,
            slides: list
                .split(',')
                .take(crate::rich_slide_ext::MAX_SHOW_SLIDES + 1)
                .filter_map(|p| first.get(p.trim()).copied())
                .collect(),
        })
        .collect();
    crate::rich_slide_ext::finish_custom_shows(shows, pages.len())
}

/// Reads `presentation:endless` and `presentation:force-manual` from ODP `content.xml`.
pub(crate) fn read_presentation_settings(content_xml: &str, settings: &mut DeckSettings) {
    if extract_attr(
        content_xml,
        "<presentation:settings",
        "presentation:endless",
    ) == Some("true")
    {
        settings.show_loop = true;
    }
    if extract_attr(
        content_xml,
        "<presentation:settings",
        "presentation:force-manual",
    ) == Some("true")
    {
        settings.manual_advance = true;
    }
}

/// Emits ODF `settings.xml` when guides, color scheme, font scheme, master defaults, sections, or transition
/// sound names are present.
pub(crate) fn build_odp_settings_xml(deck: &crate::RichSlideDeck) -> Option<String> {
    let settings = &deck.settings;
    let has_guides = !settings.guides.is_empty() || settings.show_guides;
    let has_sound_names = deck.slides.iter().any(|s| s.ext.transition_sound.is_some());
    let has_any = has_guides
        || settings.color_scheme.is_some()
        || settings.font_scheme.is_some()
        || settings.master_defaults.is_some()
        || !settings.handout_footer.is_default()
        || !settings.handout_master.is_default()
        || !settings.notes_master.is_default()
        || !settings.sections.is_empty()
        || has_sound_names;
    if !has_any {
        return None;
    }
    let mut items = String::new();
    if !settings.guides.is_empty() {
        let mut snap = String::new();
        for (i, g) in settings.guides.iter().take(MAX_SLIDE_GUIDES).enumerate() {
            if i > 0 {
                snap.push(';');
            }
            let prefix = if g.vertical { 'V' } else { 'H' };
            // Convert DrawingML 1/8-pt guide unit to 1/100 mm (standard ODF SnapLinesDrawing unit).
            let pt = f64::from(g.pos) / f64::from(GUIDE_UNITS_PER_PT);
            let hmm = (pt * 2540.0 / 72.0).round() as i64;
            let _ = write!(snap, "{prefix}{hmm}");
        }
        let _ = write!(
            items,
            "<config:config-item config:name=\"SnapLinesDrawing\" config:type=\"string\">{}</config:config-item>",
            XmlSanitizer::escape(&snap)
        );
    }
    if settings.show_guides {
        items.push_str(
            "<config:config-item config:name=\"ShowGuides\" config:type=\"boolean\">true</config:config-item>",
        );
    }
    if let Some(cs) = &settings.color_scheme {
        let val = format!("{}\t{}", cs.name, cs.colors.join(","));
        let _ = write!(
            items,
            "<config:config-item config:name=\"EoColorScheme\" config:type=\"string\">{}</config:config-item>",
            XmlSanitizer::escape(&val)
        );
    }
    if let Some(fs) = &settings.font_scheme {
        let val = format!(
            "{}\t{}\t{}\t{}\t{}",
            fs.name, fs.major_latin, fs.major_ea, fs.minor_latin, fs.minor_ea
        );
        let _ = write!(
            items,
            "<config:config-item config:name=\"EoFontScheme\" config:type=\"string\">{}</config:config-item>",
            XmlSanitizer::escape(&val)
        );
    }
    if let Some(md) = &settings.master_defaults {
        let val = format!(
            "{:.2}\t{}\t{:.2}\t{}",
            md.title_size_pt,
            md.title_color.as_deref().unwrap_or(""),
            md.body_size_pt,
            md.body_color.as_deref().unwrap_or("")
        );
        let _ = write!(
            items,
            "<config:config-item config:name=\"EoMasterDefaults\" config:type=\"string\">{}</config:config-item>",
            XmlSanitizer::escape(&val)
        );
    }
    if !settings.handout_footer.is_default() {
        let clean = |s: &str| s.replace(['\t', '\r', '\n'], " ");
        let (date_kind, date_text) = match &settings.handout_footer.date {
            SlideDate::None => ("none", String::new()),
            SlideDate::Auto => ("auto", String::new()),
            SlideDate::Fixed(t) => ("fixed", clean(t)),
        };
        let hdr = settings
            .handout_footer
            .header
            .as_deref()
            .map(clean)
            .unwrap_or_default();
        let ftr = settings
            .handout_footer
            .footer
            .as_deref()
            .map(clean)
            .unwrap_or_default();
        let num = if settings.handout_footer.page_number {
            "1"
        } else {
            "0"
        };
        let val = format!("{date_kind}\t{date_text}\t{hdr}\t{ftr}\t{num}");
        let _ = write!(
            items,
            "<config:config-item config:name=\"EoHandoutFooter\" config:type=\"string\">{}</config:config-item>",
            XmlSanitizer::escape(&val)
        );
    }
    if !settings.handout_master.is_default() {
        let hm = &settings.handout_master;
        let b = |v: bool| if v { "1" } else { "0" };
        let val = format!(
            "{}\t{}\t{}\t{}\t{}\t{}\t{}",
            hm.slides_per_page,
            b(hm.landscape),
            hm.background_hex.as_deref().unwrap_or(""),
            b(hm.show_header),
            b(hm.show_date),
            b(hm.show_footer),
            b(hm.show_page_number),
        );
        let _ = write!(
            items,
            "<config:config-item config:name=\"EoHandoutMaster\" config:type=\"string\">{}</config:config-item>",
            XmlSanitizer::escape(&val)
        );
    }
    if !settings.notes_master.is_default() {
        let nm = &settings.notes_master;
        let b = |v: bool| if v { "1" } else { "0" };
        let val = format!(
            "{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}",
            b(nm.landscape),
            nm.background_hex.as_deref().unwrap_or(""),
            nm.font.as_deref().unwrap_or(""),
            nm.font_size_pt
                .map(|p| format!("{p:.2}"))
                .unwrap_or_default(),
            nm.color_hex.as_deref().unwrap_or(""),
            b(nm.show_header),
            b(nm.show_date),
            b(nm.show_footer),
            b(nm.show_page_number),
        );
        let _ = write!(
            items,
            "<config:config-item config:name=\"EoNotesMaster\" config:type=\"string\">{}</config:config-item>",
            XmlSanitizer::escape(&val)
        );
    }
    if !settings.sections.is_empty() {
        let mut val = String::new();
        for (i, section) in settings.sections.iter().take(MAX_SECTIONS).enumerate() {
            if i > 0 {
                val.push('\n');
            }
            let _ = write!(val, "{}\t{}", section.first, section.name);
        }
        let _ = write!(
            items,
            "<config:config-item config:name=\"EoSections\" config:type=\"string\">{}</config:config-item>",
            XmlSanitizer::escape(&val)
        );
    }
    if has_sound_names {
        let mut val = String::new();
        for (idx, slide) in deck.slides.iter().enumerate() {
            let Some(sound) = &slide.ext.transition_sound else {
                continue;
            };
            if !val.is_empty() {
                val.push('\n');
            }
            let _ = write!(val, "{idx}\t{}", sound.name);
        }
        if !val.is_empty() {
            let _ = write!(
                items,
                "<config:config-item config:name=\"EoSoundNames\" config:type=\"string\">{}</config:config-item>",
                XmlSanitizer::escape(&val)
            );
        }
    }
    Some(format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><office:document-settings xmlns:office=\"urn:oasis:names:tc:opendocument:xmlns:office:1.0\" xmlns:config=\"urn:oasis:names:tc:opendocument:xmlns:config:1.0\" office:version=\"1.2\"><office:settings><config:config-item-set config:name=\"eo:deck-settings\">{items}</config:config-item-set></office:settings></office:document-settings>"
    ))
}

/// `<loext:section-list>` after the pages: the reference app's ODP section extension (PD-1111). Each section
/// lists the page names of its slides, and its generated identifier is stable per position so a rewrite keeps it.
pub(crate) fn loext_sections_xml(
    sections: &[DeckSection],
    pages: &[String],
    slide_count: usize,
) -> String {
    if sections.is_empty() || slide_count == 0 {
        return String::new();
    }
    let mut out = String::from("<loext:section-list>");
    for (i, section) in sections.iter().take(MAX_SECTIONS).enumerate() {
        let end = sections
            .get(i + 1)
            .map_or(slide_count, |next| next.first)
            .min(slide_count);
        let _ = write!(
            out,
            "<loext:section loext:name=\"{}\" loext:identifier=\"{{00000000-0000-4000-8000-{:012}}}\">",
            XmlSanitizer::escape(&section.name),
            i + 1
        );
        for idx in section.first..end {
            if let Some(page) = pages.get(idx) {
                let _ = write!(
                    out,
                    "<loext:section-slide loext:name=\"{}\"/>",
                    XmlSanitizer::escape(page)
                );
            }
        }
        out.push_str("</loext:section>");
    }
    out.push_str("</loext:section-list>");
    out
}

/// Reads guides, color scheme, font scheme, master defaults, sections, and transition sound names from ODP
/// `settings.xml` (Fail-Closed). The saved sound names replace the file-name fallback of the slides after
/// `slides` are read.
pub(crate) fn read_odp_settings_xml(
    entries: &[ZipArchiveEntry],
    settings: &mut DeckSettings,
    slides: &mut [RichSlide],
) -> Result<(), ConsorsOfficeError> {
    let Some(entry) = entries.iter().find(|e| e.path == "settings.xml") else {
        return Ok(());
    };
    let xml = std::str::from_utf8(&entry.data)
        .map_err(|_| ConsorsOfficeError::InvalidUtf8("ODP settings.xml UTF-8 오류".to_string()))?;
    XmlSanitizer::validate_safe_xml(xml)?;
    let mut reader = XmlReader::with_budget(xml, MAX_SETTINGS_EVENTS);
    let mut active: Option<String> = None;
    let mut buf = String::new();
    let mut sections_raw: Option<String> = None;
    let mut sound_names_raw: Option<String> = None;
    while let Some(ev) = reader.next_event()? {
        match ev {
            XmlEvent::Start { name, attrs } if name.rsplit(':').next() == Some("config-item") => {
                active = attr(&attrs, "config:name")
                    .or_else(|| attr(&attrs, "name"))
                    .map(|s| s.into_owned());
                buf.clear();
            }
            XmlEvent::Text(t) if active.is_some() => {
                if buf.len() + t.len() <= 8_192 {
                    buf.push_str(&t);
                }
            }
            XmlEvent::End(name) if name.rsplit(':').next() == Some("config-item") => {
                if let Some(key) = active.take() {
                    let val = buf.trim();
                    match key.as_str() {
                        "EoSections" => sections_raw = Some(val.to_string()),
                        "EoSoundNames" => sound_names_raw = Some(val.to_string()),
                        _ => apply_setting_item(&key, val, settings),
                    }
                }
            }
            _ => {}
        }
    }
    if let Some(raw) = sections_raw {
        settings.sections = parse_sections(&raw, slides.len())?;
    }
    if let Some(raw) = sound_names_raw {
        apply_sound_names(&raw, slides);
    }
    Ok(())
}

/// Sections of `EoSections`: one `first\tname` per line. Malformed lines are dropped; `finish_sections` keeps
/// the order, default first section, name limits, and the section-count cap (over the cap is refused).
fn parse_sections(raw: &str, slide_count: usize) -> Result<Vec<DeckSection>, ConsorsOfficeError> {
    let sections = raw
        .lines()
        .filter_map(|line| {
            let (first, name) = line.split_once('\t')?;
            Some(DeckSection {
                name: name.to_string(),
                first: first.trim().parse::<usize>().ok()?,
            })
        })
        .collect::<Vec<_>>();
    finish_sections(sections, slide_count)
}

/// Transition sound names of `EoSoundNames`: one `slide-index\tname` per line. A name that is not a valid
/// sound name or an index with no sound is ignored, keeping the file-name fallback of the slide sound.
fn apply_sound_names(raw: &str, slides: &mut [RichSlide]) {
    for line in raw.lines() {
        let Some((idx, name)) = line.split_once('\t') else {
            continue;
        };
        let Ok(idx) = idx.trim().parse::<usize>() else {
            continue;
        };
        let Some(sound) = slides
            .get_mut(idx)
            .and_then(|slide| slide.ext.transition_sound.as_mut())
        else {
            continue;
        };
        if let Some(clean) = SlideAnimSound::checked_name(name) {
            if clean == name {
                sound.name = clean;
            }
        }
    }
}

fn apply_setting_item(key: &str, val: &str, settings: &mut DeckSettings) {
    match key {
        "SnapLinesDrawing" => {
            for token in val.split(';').take(MAX_SLIDE_GUIDES) {
                let (vertical, rest) = match token.as_bytes().first() {
                    Some(b'V') => (true, &token[1..]),
                    Some(b'H') => (false, &token[1..]),
                    _ => continue,
                };
                if let Ok(hmm) = rest.trim().parse::<i64>() {
                    let pt = (hmm as f64) * 72.0 / 2540.0;
                    let pos = (pt * f64::from(GUIDE_UNITS_PER_PT)).round();
                    let lim = f64::from(MAX_GUIDE_POS);
                    if pos.is_finite() && (-lim..=lim).contains(&pos) {
                        settings.guides.push(SlideGuide {
                            vertical,
                            pos: pos as i32,
                        });
                    }
                }
            }
        }
        "ShowGuides" => settings.show_guides = val == "true",
        "EoColorScheme" => {
            if let Some((name, cols)) = val.split_once('\t') {
                let list: Vec<String> = cols.split(',').map(str::to_string).collect();
                if list.len() == COLOR_SCHEME_SLOTS {
                    settings.color_scheme = ColorScheme::checked(name, &list);
                }
            }
        }
        "EoFontScheme" => {
            let parts: Vec<&str> = val.split('\t').collect();
            if parts.len() == 5 {
                settings.font_scheme =
                    ThemeFontScheme::checked(parts[0], parts[1], parts[2], parts[3], parts[4]);
            }
        }
        "EoMasterDefaults" => {
            let parts: Vec<&str> = val.split('\t').collect();
            if parts.len() == 4 {
                if let (Ok(ts), Ok(bs)) = (parts[0].parse::<f64>(), parts[2].parse::<f64>()) {
                    let md = MasterTextDefaults {
                        title_size_pt: ts,
                        title_color: (!parts[1].is_empty())
                            .then(|| normalize_hex_color(parts[1]))
                            .flatten(),
                        body_size_pt: bs,
                        body_color: (!parts[3].is_empty())
                            .then(|| normalize_hex_color(parts[3]))
                            .flatten(),
                    };
                    if md.validate().is_ok() && !md.is_default() {
                        settings.master_defaults = Some(md);
                    }
                }
            }
        }
        "EoHandoutFooter" => {
            let parts: Vec<&str> = val.split('\t').collect();
            if parts.len() == 5 {
                let date = match parts[0] {
                    "auto" => SlideDate::Auto,
                    "fixed" if !parts[1].trim().is_empty() => {
                        SlideDate::Fixed(clamp_footer_text(parts[1].trim()))
                    }
                    _ => SlideDate::None,
                };
                let header =
                    (!parts[2].trim().is_empty()).then(|| clamp_footer_text(parts[2].trim()));
                let footer =
                    (!parts[3].trim().is_empty()).then(|| clamp_footer_text(parts[3].trim()));
                let page_number = parts[4] == "1";
                let hf = HandoutFooter {
                    date,
                    header,
                    footer,
                    page_number,
                };
                if hf.validate().is_ok() {
                    settings.handout_footer = hf;
                }
            }
        }
        "EoHandoutMaster" => {
            let parts: Vec<&str> = val.split('\t').collect();
            if parts.len() == 7 {
                if let Some(n) = parts[0]
                    .parse::<u8>()
                    .ok()
                    .filter(|n| HANDOUT_SLIDES_PER_PAGE.contains(n))
                {
                    let hm = HandoutMasterSettings {
                        slides_per_page: n,
                        landscape: parts[1] == "1",
                        background_hex: (!parts[2].is_empty())
                            .then(|| normalize_hex_color(parts[2]))
                            .flatten(),
                        show_header: parts[3] != "0",
                        show_date: parts[4] != "0",
                        show_footer: parts[5] != "0",
                        show_page_number: parts[6] != "0",
                    };
                    if hm.validate().is_ok() {
                        settings.handout_master = hm;
                    }
                }
            }
        }
        "EoNotesMaster" => {
            let parts: Vec<&str> = val.split('\t').collect();
            if parts.len() == 9 {
                let nm = NotesMasterSettings {
                    landscape: parts[0] == "1",
                    background_hex: (!parts[1].is_empty())
                        .then(|| normalize_hex_color(parts[1]))
                        .flatten(),
                    font: (!parts[2].is_empty())
                        .then(|| clean_face(parts[2]))
                        .flatten(),
                    font_size_pt: parts[3]
                        .parse::<f64>()
                        .ok()
                        .filter(|p| p.is_finite() && (6.0..=144.0).contains(p)),
                    color_hex: (!parts[4].is_empty())
                        .then(|| normalize_hex_color(parts[4]))
                        .flatten(),
                    show_header: parts[5] != "0",
                    show_date: parts[6] != "0",
                    show_footer: parts[7] != "0",
                    show_page_number: parts[8] != "0",
                };
                if nm.validate().is_ok() {
                    settings.notes_master = nm;
                }
            }
        }
        _ => {}
    }
}

/// Formats `fo:clip="rect(top right bottom left)"` for ODP image cropping (`TODO.md:8`).
pub(crate) fn odp_crop_attr(crop: Option<RichImageCrop>, rect: SlideBox) -> String {
    let Some(c) = crop.filter(|c| !c.is_none() && c.is_valid()) else {
        return String::new();
    };
    let kx = 1.0 - f64::from(c.left + c.right) / 100_000.0;
    let ky = 1.0 - f64::from(c.top + c.bottom) / 100_000.0;
    if kx <= 0.005 || ky <= 0.005 {
        return String::new();
    }
    let full_w = rect.w / kx;
    let full_h = rect.h / ky;
    let top = full_h * f64::from(c.top) / 100_000.0;
    let right = full_w * f64::from(c.right) / 100_000.0;
    let bottom = full_h * f64::from(c.bottom) / 100_000.0;
    let left = full_w * f64::from(c.left) / 100_000.0;
    format!(" fo:clip=\"rect({top:.3}pt, {right:.3}pt, {bottom:.3}pt, {left:.3}pt)\"")
}

/// Parses `fo:clip="rect(top right bottom left)"` back into `RichImageCrop` using frame `rect`.
pub(crate) fn parse_odp_crop(raw: &str, rect: SlideBox) -> Option<RichImageCrop> {
    let inner = raw.trim().strip_prefix("rect(")?.strip_suffix(')')?;
    let parts: Vec<&str> = inner
        .split(|c: char| c == ',' || c.is_whitespace())
        .filter(|s| !s.is_empty())
        .collect();
    if parts.len() != 4 || rect.w <= 0.0 || rect.h <= 0.0 {
        return None;
    }
    let vals: Vec<f64> = parts
        .iter()
        .map(|s| parse_length_pt(s).unwrap_or(0.0).max(0.0))
        .collect();
    let (top, right, bottom, left) = (vals[0], vals[1], vals[2], vals[3]);
    let full_w = rect.w + left + right;
    let full_h = rect.h + top + bottom;
    if full_w <= 0.0 || full_h <= 0.0 {
        return None;
    }
    let crop = RichImageCrop {
        top: ((top / full_h) * 100_000.0).round() as u32,
        right: ((right / full_w) * 100_000.0).round() as u32,
        bottom: ((bottom / full_h) * 100_000.0).round() as u32,
        left: ((left / full_w) * 100_000.0).round() as u32,
    };
    (crop.is_valid() && !crop.is_none()).then_some(crop)
}

/// Cleans an ODF font-family value (strips quotes and skips default `맑은 고딕`).
pub(crate) fn odp_own_face(raw: &str) -> Option<String> {
    let stripped = raw.trim().trim_matches(|c| c == '\'' || c == '"');
    let first = stripped.split(',').next()?.trim().trim_matches('\'');
    (first != "맑은 고딕").then(|| clean_face(first)).flatten()
}
