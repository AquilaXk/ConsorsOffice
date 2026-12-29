//! `p:transition` of a PresentationML slide (`PD-398`, `PD-415`, `PD-1104`): ECMA-376 §19.5 classic transitions and
//! `[MS-PPTX]` `p14:*`, `p15:prstTrans`, and `p159:morph` transitions, directional sides (`dir`), slide timing
//! (`advClick`, `advTm`), duration (`p14:dur`), and sound actions (`p:sndAc` with `p:stSnd loop` / `p:endSnd`).
//!
//! Clean-room specification (`ECMA-376-1` §19.5, `[MS-PPTX]`):
//! - Side directions follow `ST_TransitionSideDirectionType` (`l`, `u`, `r`, `d`).
//! - Split and random-bar axes follow `ST_Direction` (`horz`, `vert`) and `ST_TransitionInOutDirectionType` (`in`, `out`).
//! - `advTm` is strictly clamped to `MAX_ADVANCE_MS` so malformed values cannot produce runaway timers.

use std::fmt::Write;

use super::parity_ext::write_anim_sound;
use crate::rich_slide::SlideTransition;
use crate::rich_slide_ext::{
    AnimDir, SlideAnimSound, SlideExt, ANIM_SOUND_PRESETS, MAX_ADVANCE_MS, MAX_TRANSITION_MS,
};
use crate::rich_slide_media::ClipParts;
use crate::xml_stream::{attr, Attrs};

fn side(dir: Option<AnimDir>) -> &'static str {
    match dir.unwrap_or(AnimDir::Left) {
        AnimDir::Left | AnimDir::In | AnimDir::Out => "l",
        AnimDir::Right => "r",
        AnimDir::Top => "u",
        AnimDir::Bottom => "d",
    }
}

fn side_lr(dir: Option<AnimDir>) -> &'static str {
    match dir {
        Some(AnimDir::Right) => "r",
        _ => "l",
    }
}

/// The axis of the split, bars, doors, and window: left and right run across (`vert`), top and bottom down (`horz`).
fn axis(dir: Option<AnimDir>) -> &'static str {
    match dir.unwrap_or(AnimDir::Left) {
        AnimDir::Left | AnimDir::Right | AnimDir::In | AnimDir::Out => "vert",
        AnimDir::Top | AnimDir::Bottom => "horz",
    }
}

/// `<p:sndAc>` of the transition sound (empty for none); clips become package parts with relationships, presets reuse
/// `write_anim_sound`'s placeholder WAV (`PD-1104`), `transition_sound_loop` sets `loop="1"`, and
/// `transition_sound_stop` emits `<p:endSnd/>` when no sound is started.
pub(crate) fn sound_xml(
    ext: &SlideExt,
    clips: &mut ClipParts,
    rels: &mut Vec<(String, &'static str, String)>,
    next_rel: &mut usize,
) -> String {
    let mut inner = String::new();
    if let Some(sound) = &ext.transition_sound {
        write_anim_sound(&mut inner, sound, clips, rels, next_rel);
    } else if let Some(preset) = ext
        .transition_sound_preset
        .as_deref()
        .filter(|p| ANIM_SOUND_PRESETS.contains(p))
    {
        let snd = SlideAnimSound {
            name: preset.to_string(),
            audio: None,
        };
        write_anim_sound(&mut inner, &snd, clips, rels, next_rel);
    } else if ext.transition_sound_stop {
        return String::from("<p:sndAc><p:endSnd/></p:sndAc>");
    } else {
        return String::new();
    }
    if ext.transition_sound_loop {
        inner = inner.replacen("<p:stSnd>", "<p:stSnd loop=\"1\">", 1);
    }
    format!("<p:sndAc>{inner}</p:sndAc>")
}

const MC_NS: &str = "http://schemas.openxmlformats.org/markup-compatibility/2006";
const P14_NS: &str = "http://schemas.microsoft.com/office/powerpoint/2010/main";
const P15_NS: &str = "http://schemas.microsoft.com/office/powerpoint/2012/main";
const P159_NS: &str = "http://schemas.microsoft.com/office/powerpoint/2015/09/main";

/// The `spd` word an older reader gets for a duration (`fast` up to 0.5 s, `med` up to 1 s, else `slow`).
fn speed_word(ms: u32) -> &'static str {
    match ms {
        0..=500 => "fast",
        501..=1000 => "med",
        _ => "slow",
    }
}

/// `<p:transition>` of a slide, or an empty string for a slide with no transition, timing, duration or sound.
///
/// Extended transitions (`p14:*`, `p15:prstTrans`, `p159:morph`) and durations (`p14:dur`) are wrapped in
/// `mc:AlternateContent` whose `mc:Fallback` uses a compatible classic transition (`p:fade` for extended effects)
/// with `spd`. `sound_xml` is the `<p:sndAc>` element (empty for none), written into both branches.
pub(crate) fn transition_xml(
    transition: SlideTransition,
    ext: &SlideExt,
    sound_xml: &str,
) -> String {
    if transition == SlideTransition::None
        && ext.advance_after_ms.is_none()
        && !ext.no_click_advance
        && ext.transition_ms.is_none()
        && sound_xml.is_empty()
    {
        return String::new();
    }
    let ms = ext.transition_ms.map(|v| v.min(MAX_TRANSITION_MS));
    let extended = transition.is_p14() || transition.is_p15() || transition.is_p159();
    if ms.is_none() && !extended {
        return transition_element(transition, ext, "", sound_xml);
    }
    let (choice, fallback) = match ms {
        Some(ms) => (
            format!(" spd=\"{}\" p14:dur=\"{ms}\"", speed_word(ms)),
            format!(" spd=\"{}\"", speed_word(ms)),
        ),
        None => (String::new(), String::new()),
    };
    let fb_transition = if extended {
        SlideTransition::Fade
    } else {
        transition
    };
    let (requires, ns_decl) = if transition.is_p159() {
        (
            "p159",
            if ms.is_some() {
                format!("xmlns:p159=\"{P159_NS}\" xmlns:p14=\"{P14_NS}\"")
            } else {
                format!("xmlns:p159=\"{P159_NS}\"")
            },
        )
    } else if transition.is_p15() {
        (
            "p15",
            if ms.is_some() {
                format!("xmlns:p15=\"{P15_NS}\" xmlns:p14=\"{P14_NS}\"")
            } else {
                format!("xmlns:p15=\"{P15_NS}\"")
            },
        )
    } else {
        ("p14", format!("xmlns:p14=\"{P14_NS}\""))
    };
    format!(
        "<mc:AlternateContent xmlns:mc=\"{MC_NS}\"><mc:Choice {ns_decl} Requires=\"{requires}\">{}</mc:Choice><mc:Fallback>{}</mc:Fallback></mc:AlternateContent>",
        transition_element(transition, ext, &choice, sound_xml),
        transition_element(fb_transition, ext, &fallback, sound_xml),
    )
}

fn transition_element(
    transition: SlideTransition,
    ext: &SlideExt,
    extra_attrs: &str,
    sound_xml: &str,
) -> String {
    let (dir, advance_after_ms, no_click_advance) = (
        ext.transition_dir,
        ext.advance_after_ms,
        ext.no_click_advance,
    );
    let mut out = String::with_capacity(96);
    out.push_str("<p:transition");
    out.push_str(extra_attrs);
    if no_click_advance {
        out.push_str(" advClick=\"0\"");
    }
    if let Some(ms) = advance_after_ms {
        let _ = write!(out, " advTm=\"{}\"", ms.min(MAX_ADVANCE_MS));
    }
    out.push('>');
    match transition {
        SlideTransition::None => {}
        SlideTransition::Cut => out.push_str("<p:cut/>"),
        SlideTransition::Random => out.push_str("<p:random/>"),
        SlideTransition::Fade => out.push_str("<p:fade/>"),
        SlideTransition::Zoom => out.push_str("<p:zoom dir=\"in\"/>"),
        SlideTransition::Push => {
            let _ = write!(out, "<p:push dir=\"{}\"/>", side(dir));
        }
        SlideTransition::Wipe => {
            let _ = write!(out, "<p:wipe dir=\"{}\"/>", side(dir));
        }
        SlideTransition::Cover => {
            let _ = write!(out, "<p:cover dir=\"{}\"/>", side(dir));
        }
        SlideTransition::Pull => {
            let _ = write!(out, "<p:pull dir=\"{}\"/>", side(dir));
        }
        SlideTransition::Split => {
            let _ = write!(out, "<p:split orient=\"{}\" dir=\"out\"/>", axis(dir));
        }
        SlideTransition::RandomBar => {
            let _ = write!(out, "<p:randomBar dir=\"{}\"/>", axis(dir));
        }
        SlideTransition::Blinds => {
            let _ = write!(out, "<p:blinds dir=\"{}\"/>", axis(dir));
        }
        SlideTransition::Checker => {
            let _ = write!(out, "<p:checker dir=\"{}\"/>", axis(dir));
        }
        SlideTransition::Comb => {
            let _ = write!(out, "<p:comb dir=\"{}\"/>", axis(dir));
        }
        SlideTransition::Clock => out.push_str("<p:wheel spokes=\"1\"/>"),
        SlideTransition::Wedge => out.push_str("<p:wedge/>"),
        SlideTransition::Shape => out.push_str("<p:circle/>"),
        SlideTransition::Dissolve => out.push_str("<p:dissolve/>"),
        SlideTransition::Newsflash => out.push_str("<p:newsflash/>"),
        SlideTransition::Cube => {
            let _ = write!(
                out,
                "<p14:prism dir=\"{}\" isContent=\"0\" isInverted=\"0\"/>",
                side(dir)
            );
        }
        SlideTransition::Rotate => {
            let _ = write!(
                out,
                "<p14:prism dir=\"{}\" isContent=\"1\" isInverted=\"0\"/>",
                side(dir)
            );
        }
        SlideTransition::Orbit => {
            let _ = write!(
                out,
                "<p14:prism dir=\"{}\" isContent=\"1\" isInverted=\"1\"/>",
                side(dir)
            );
        }
        SlideTransition::Flip => {
            let _ = write!(out, "<p14:flip dir=\"{}\"/>", side_lr(dir));
        }
        SlideTransition::Gallery => {
            let _ = write!(out, "<p14:gallery dir=\"{}\"/>", side_lr(dir));
        }
        SlideTransition::Reveal => {
            let _ = write!(out, "<p14:reveal dir=\"{}\"/>", side_lr(dir));
        }
        SlideTransition::Switch => {
            let _ = write!(out, "<p14:switch dir=\"{}\"/>", side_lr(dir));
        }
        SlideTransition::Ferris => {
            let _ = write!(out, "<p14:ferris dir=\"{}\"/>", side_lr(dir));
        }
        SlideTransition::Conveyor => {
            let _ = write!(out, "<p14:conveyor dir=\"{}\"/>", side_lr(dir));
        }
        SlideTransition::Pan => {
            let _ = write!(out, "<p14:pan dir=\"{}\"/>", side(dir));
        }
        SlideTransition::Glitter => {
            let _ = write!(
                out,
                "<p14:glitter dir=\"{}\" pattern=\"diamond\"/>",
                side(dir)
            );
        }
        SlideTransition::Shred => out.push_str("<p14:shred pattern=\"strip\" dir=\"in\"/>"),
        SlideTransition::Flythrough => out.push_str("<p14:flythrough dir=\"in\"/>"),
        SlideTransition::Warp => out.push_str("<p14:warp dir=\"in\"/>"),
        SlideTransition::WheelReverse => out.push_str("<p14:wheelReverse spokes=\"1\"/>"),
        SlideTransition::Doors => {
            let _ = write!(out, "<p14:doors dir=\"{}\"/>", axis(dir));
        }
        SlideTransition::Window => {
            let _ = write!(out, "<p14:window dir=\"{}\"/>", axis(dir));
        }
        SlideTransition::Vortex => {
            let _ = write!(out, "<p14:vortex dir=\"{}\"/>", side(dir));
        }
        SlideTransition::Ripple => out.push_str("<p14:ripple dir=\"center\"/>"),
        SlideTransition::Honeycomb => out.push_str("<p14:honeycomb/>"),
        SlideTransition::Flash => out.push_str("<p14:flash/>"),
        SlideTransition::FallOver => out.push_str("<p15:prstTrans prst=\"fallOver\"/>"),
        SlideTransition::Drape => out.push_str("<p15:prstTrans prst=\"drape\"/>"),
        SlideTransition::Curtains => out.push_str("<p15:prstTrans prst=\"curtains\"/>"),
        SlideTransition::Wind => out.push_str("<p15:prstTrans prst=\"wind\"/>"),
        SlideTransition::Prestige => out.push_str("<p15:prstTrans prst=\"prestige\"/>"),
        SlideTransition::Fracture => out.push_str("<p15:prstTrans prst=\"fracture\"/>"),
        SlideTransition::Crush => out.push_str("<p15:prstTrans prst=\"crush\"/>"),
        SlideTransition::PeelOff => out.push_str("<p15:prstTrans prst=\"peelOff\"/>"),
        SlideTransition::PageCurl => out.push_str("<p15:prstTrans prst=\"pageCurlSingle\"/>"),
        SlideTransition::Airplane => out.push_str("<p15:prstTrans prst=\"airplane\"/>"),
        SlideTransition::Origami => out.push_str("<p15:prstTrans prst=\"origami\"/>"),
        SlideTransition::Morph => out.push_str("<p159:morph option=\"byObject\"/>"),
    }
    out.push_str(sound_xml);
    out.push_str("</p:transition>");
    out
}

fn parse_p14_dur(attrs: &Attrs<'_>) -> Option<u32> {
    attr(attrs, "p14:dur")?
        .trim()
        .parse::<u32>()
        .ok()
        .filter(|ms| *ms <= MAX_TRANSITION_MS)
}

fn parse_adv_tm(attrs: &Attrs<'_>) -> Option<u32> {
    attr(attrs, "advTm")?
        .trim()
        .parse::<u32>()
        .ok()
        .filter(|ms| *ms <= MAX_ADVANCE_MS)
}

/// What the reader collects from one `p:transition` element (or an `mc:AlternateContent` chain).
#[derive(Default)]
pub(crate) struct TransitionRead {
    pub transition: SlideTransition,
    pub dir: Option<AnimDir>,
    pub advance_after_ms: Option<u32>,
    pub no_click_advance: bool,
    /// `p14:dur` in milliseconds; a value past [`MAX_TRANSITION_MS`] or not a number is dropped.
    pub duration_ms: Option<u32>,
    /// `name` and `r:embed` of the `p:snd` of `p:sndAc > p:stSnd`.
    pub sound: Option<(Option<String>, Option<String>)>,
    /// `loop="1|true"` on `p:stSnd` (PD-1104).
    pub sound_loop: bool,
    /// `<p:endSnd/>` inside `p:sndAc` (PD-1104).
    pub sound_stop: bool,
    /// True after at least one `p:transition` start tag has been read.
    seen_start: bool,
    /// True once any prior branch explicitly specified `advClick`.
    has_adv_click: bool,
    /// True when the current branch encountered an unsupported transition effect element.
    had_unknown_effect: bool,
    /// True once the current branch matched a supported transition effect element.
    matched_effect_in_current: bool,
    /// True when a prior `mc:Choice` succeeded and the current subsequent branch is ignored.
    ignore_current: bool,
    /// Nesting depth inside `<p:extLst>` within the current `p:transition`.
    ext_depth: usize,
}

impl TransitionRead {
    /// The `p:transition` start tag: the timing attributes. A value past [`MAX_ADVANCE_MS`] or not a number is dropped.
    /// Once a `mc:Choice` branch completes without an unsupported effect element (whether it carries a supported effect
    /// or is a timing-only `SlideTransition::None`), any subsequent `mc:Fallback` / `p:transition` is ignored completely.
    /// If a prior `mc:Choice` contained an unsupported effect (e.g. `p14:unknownAlien`), the next branch
    /// is read to supply a supported effect and any timing attributes not already set by the prior branch.
    pub(crate) fn on_start(&mut self, attrs: &Attrs<'_>) {
        self.ext_depth = 0;
        if self.seen_start {
            if !self.had_unknown_effect {
                self.ignore_current = true;
                return;
            }
            self.ignore_current = false;
            self.had_unknown_effect = false;
            self.matched_effect_in_current = false;
            if self.duration_ms.is_none() {
                self.duration_ms = parse_p14_dur(attrs);
            }
            if !self.has_adv_click {
                if let Some(v) = attr(attrs, "advClick") {
                    self.has_adv_click = true;
                    self.no_click_advance = v == "0" || v == "false";
                }
            }
            if self.advance_after_ms.is_none() {
                self.advance_after_ms = parse_adv_tm(attrs);
            }
            return;
        }
        self.seen_start = true;
        self.ignore_current = false;
        self.had_unknown_effect = false;
        self.matched_effect_in_current = false;
        self.duration_ms = parse_p14_dur(attrs);
        if let Some(v) = attr(attrs, "advClick") {
            self.has_adv_click = true;
            self.no_click_advance = v == "0" || v == "false";
        } else {
            self.has_adv_click = false;
            self.no_click_advance = false;
        }
        self.advance_after_ms = parse_adv_tm(attrs);
    }

    /// A child of `p:transition`: the effect and its side. An unsupported effect marks the branch for fallback.
    pub(crate) fn on_child(&mut self, local: &str, attrs: &Attrs<'_>) {
        if self.ignore_current {
            return;
        }
        if self.ext_depth > 0 || local == "extLst" {
            self.ext_depth += 1;
            return;
        }
        if local == "stSnd" {
            if attr(attrs, "loop").is_some_and(|v| v == "1" || v == "true") {
                self.sound_loop = true;
            }
            return;
        }
        if local == "endSnd" {
            self.sound_stop = true;
            return;
        }
        if local == "snd" {
            if self.sound.is_none() {
                self.sound = Some((
                    attr(attrs, "name").map(|v| v.into_owned()),
                    attr(attrs, "r:embed").map(|v| v.into_owned()),
                ));
            }
            return;
        }
        if local == "sndAc" || self.matched_effect_in_current {
            return;
        }
        let next = match local {
            "cut" => SlideTransition::Cut,
            "random" => SlideTransition::Random,
            "fade" => SlideTransition::Fade,
            "zoom" => SlideTransition::Zoom,
            "push" => SlideTransition::Push,
            "wipe" => SlideTransition::Wipe,
            "cover" => SlideTransition::Cover,
            "pull" => SlideTransition::Pull,
            "split" => SlideTransition::Split,
            "randomBar" => SlideTransition::RandomBar,
            "blinds" => SlideTransition::Blinds,
            "checker" => SlideTransition::Checker,
            "comb" => SlideTransition::Comb,
            "wheel" => SlideTransition::Clock,
            "wedge" => SlideTransition::Wedge,
            "circle" | "diamond" | "plus" => SlideTransition::Shape,
            "dissolve" => SlideTransition::Dissolve,
            "newsflash" => SlideTransition::Newsflash,
            "prism" => {
                let is_content = attr(attrs, "isContent").is_some_and(|v| v == "1" || v == "true");
                let is_inverted =
                    attr(attrs, "isInverted").is_some_and(|v| v == "1" || v == "true");
                match (is_content, is_inverted) {
                    (true, true) => SlideTransition::Orbit,
                    (true, false) => SlideTransition::Rotate,
                    _ => SlideTransition::Cube,
                }
            }
            "flip" => SlideTransition::Flip,
            "gallery" => SlideTransition::Gallery,
            "reveal" => SlideTransition::Reveal,
            "switch" => SlideTransition::Switch,
            "ferris" => SlideTransition::Ferris,
            "conveyor" => SlideTransition::Conveyor,
            "pan" => SlideTransition::Pan,
            "glitter" => SlideTransition::Glitter,
            "shred" => SlideTransition::Shred,
            "flythrough" => SlideTransition::Flythrough,
            "warp" => SlideTransition::Warp,
            "wheelReverse" => SlideTransition::WheelReverse,
            "doors" => SlideTransition::Doors,
            "window" => SlideTransition::Window,
            "vortex" => SlideTransition::Vortex,
            "ripple" => SlideTransition::Ripple,
            "honeycomb" => SlideTransition::Honeycomb,
            "flash" => SlideTransition::Flash,
            "prstTrans" => match attr(attrs, "prst").as_deref() {
                Some("fallOver") => SlideTransition::FallOver,
                Some("drape") => SlideTransition::Drape,
                Some("curtains") => SlideTransition::Curtains,
                Some("wind") => SlideTransition::Wind,
                Some("prestige") => SlideTransition::Prestige,
                Some("fracture") => SlideTransition::Fracture,
                Some("crush") => SlideTransition::Crush,
                Some("peelOff") => SlideTransition::PeelOff,
                Some("pageCurlSingle" | "pageCurlDouble") => SlideTransition::PageCurl,
                Some("airplane") => SlideTransition::Airplane,
                Some("origami") => SlideTransition::Origami,
                _ => {
                    self.had_unknown_effect = true;
                    return;
                }
            },
            "morph" => SlideTransition::Morph,
            _ => {
                self.had_unknown_effect = true;
                return;
            }
        };
        self.transition = next;
        self.matched_effect_in_current = true;
        let dir = attr(attrs, "dir");
        self.dir = match self.transition {
            SlideTransition::Split => axis_dir(attr(attrs, "orient").as_deref()),
            t if t.has_axis() => axis_dir(dir.as_deref()),
            t if t.has_lr() => match dir.as_deref() {
                Some("r") => Some(AnimDir::Right),
                Some("l") => Some(AnimDir::Left),
                _ => None,
            },
            t if t.has_side() => dir.as_deref().and_then(side_dir),
            _ => None,
        };
    }

    /// Closing tag of a child inside `p:transition` (tracks `<p:extLst>` depth).
    pub(crate) fn on_child_end(&mut self) {
        self.ext_depth = self.ext_depth.saturating_sub(1);
    }
}

fn side_dir(v: &str) -> Option<AnimDir> {
    match v {
        "l" => Some(AnimDir::Left),
        "r" => Some(AnimDir::Right),
        "u" => Some(AnimDir::Top),
        "d" => Some(AnimDir::Bottom),
        _ => None,
    }
}

/// The side that stands for an axis: `vert` is left, `horz` is top.
fn axis_dir(v: Option<&str>) -> Option<AnimDir> {
    match v {
        Some("vert") => Some(AnimDir::Left),
        Some("horz") => Some(AnimDir::Top),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ext(dir: Option<AnimDir>, adv: Option<u32>, no_click: bool) -> SlideExt {
        SlideExt {
            transition_dir: dir,
            advance_after_ms: adv,
            no_click_advance: no_click,
            ..SlideExt::default()
        }
    }

    #[test]
    fn writes_each_effect_with_its_side_and_timing() {
        let x = |t, e: &SlideExt| transition_xml(t, e, "");
        assert_eq!(x(SlideTransition::None, &ext(None, None, false)), "");
        assert_eq!(
            x(SlideTransition::Push, &ext(None, None, false)),
            "<p:transition><p:push dir=\"l\"/></p:transition>"
        );
        assert_eq!(
            x(
                SlideTransition::Wipe,
                &ext(Some(AnimDir::Bottom), Some(3000), true)
            ),
            "<p:transition advClick=\"0\" advTm=\"3000\"><p:wipe dir=\"d\"/></p:transition>"
        );
        assert_eq!(
            x(
                SlideTransition::Split,
                &ext(Some(AnimDir::Top), None, false)
            ),
            "<p:transition><p:split orient=\"horz\" dir=\"out\"/></p:transition>"
        );
        assert_eq!(
            x(SlideTransition::None, &ext(None, Some(500), false)),
            "<p:transition advTm=\"500\"></p:transition>"
        );
        assert!(x(SlideTransition::Fade, &ext(None, Some(u32::MAX), false))
            .contains("advTm=\"86400000\""));
    }

    #[test]
    fn a_duration_is_a_p14_choice_with_a_fallback_and_is_clamped() {
        let mut e = ext(None, None, false);
        e.transition_ms = Some(2000);
        let xml = transition_xml(SlideTransition::Fade, &e, "");
        assert!(
            xml.contains("Requires=\"p14\"><p:transition spd=\"slow\" p14:dur=\"2000\"><p:fade/>")
        );
        assert!(xml.contains("<mc:Fallback><p:transition spd=\"slow\"><p:fade/>"));
        e.transition_ms = Some(u32::MAX);
        assert!(transition_xml(SlideTransition::Fade, &e, "").contains("p14:dur=\"60000\""));
    }

    #[test]
    fn the_reader_keeps_the_duration_across_the_fallback_copy() {
        let doc = "<p:sld xmlns:p=\"p\" xmlns:p14=\"q\"><mc:AlternateContent><mc:Choice><p:transition p14:dur=\"1500\"><p:wipe dir=\"d\"/></p:transition></mc:Choice><mc:Fallback><p:transition spd=\"slow\"><p:wipe dir=\"d\"/></p:transition></mc:Fallback></mc:AlternateContent></p:sld>";
        let mut reader = crate::xml_stream::XmlReader::new(doc);
        let mut tr = TransitionRead::default();
        let mut inside = false;
        while let Some(ev) = reader.next_event().expect("well formed") {
            match ev {
                crate::xml_stream::XmlEvent::Start { name, attrs } => {
                    let local = crate::xml_stream::local_name(name);
                    if local == "transition" {
                        inside = true;
                        tr.on_start(&attrs);
                    } else if inside {
                        tr.on_child(local, &attrs);
                    }
                }
                crate::xml_stream::XmlEvent::End(name)
                    if crate::xml_stream::local_name(name) == "transition" =>
                {
                    inside = false;
                }
                _ => {}
            }
        }
        assert_eq!(tr.duration_ms, Some(1500));
        assert_eq!(tr.transition, SlideTransition::Wipe);
        assert_eq!(tr.dir, Some(AnimDir::Bottom));
    }

    #[test]
    fn choice_timing_and_effect_survive_minimal_or_conflicting_fallback() {
        let doc = concat!(
            "<p:sld xmlns:p=\"p\" xmlns:p14=\"q\">",
            "<mc:AlternateContent>",
            "<mc:Choice><p:transition p14:dur=\"1500\" advClick=\"0\" advTm=\"4000\"><p:fade/></p:transition></mc:Choice>",
            "<mc:Fallback><p:transition spd=\"slow\" p14:dur=\"500\"><p:push dir=\"r\"/></p:transition></mc:Fallback>",
            "</mc:AlternateContent></p:sld>"
        );
        let mut reader = crate::xml_stream::XmlReader::new(doc);
        let mut tr = TransitionRead::default();
        let mut inside = false;
        while let Some(ev) = reader.next_event().expect("well formed") {
            match ev {
                crate::xml_stream::XmlEvent::Start { name, attrs } => {
                    let local = crate::xml_stream::local_name(name);
                    if local == "transition" {
                        inside = true;
                        tr.on_start(&attrs);
                    } else if inside {
                        tr.on_child(local, &attrs);
                    }
                }
                crate::xml_stream::XmlEvent::End(name) => {
                    if crate::xml_stream::local_name(name) == "transition" {
                        inside = false;
                    } else if inside {
                        tr.on_child_end();
                    }
                }
                _ => {}
            }
        }
        assert_eq!(tr.transition, SlideTransition::Fade);
        assert_eq!(tr.dir, None);
        assert_eq!(tr.duration_ms, Some(1500));
        assert!(tr.no_click_advance);
        assert_eq!(tr.advance_after_ms, Some(4000));
    }

    #[test]
    fn multi_choice_keeps_supported_choice_timing_and_explicit_adv_click() {
        // Explicit advClick="1" on an unsupported first Choice is preserved over Fallback's advClick="0",
        // while missing advTm is still filled from the fallback branch.
        let doc = concat!(
            "<p:sld xmlns:p=\"p\" xmlns:p14=\"q\">",
            "<mc:AlternateContent>",
            "<mc:Choice><p:transition p14:dur=\"1200\" advClick=\"1\"><p14:unknownAlien/></p:transition></mc:Choice>",
            "<mc:Fallback><p:transition spd=\"slow\" advClick=\"0\" advTm=\"3000\"><p:fade/></p:transition></mc:Fallback>",
            "</mc:AlternateContent></p:sld>"
        );
        let mut reader = crate::xml_stream::XmlReader::new(doc);
        let mut tr = TransitionRead::default();
        let mut inside = false;
        while let Some(ev) = reader.next_event().expect("well formed") {
            match ev {
                crate::xml_stream::XmlEvent::Start { name, attrs } => {
                    let local = crate::xml_stream::local_name(name);
                    if local == "transition" {
                        inside = true;
                        tr.on_start(&attrs);
                    } else if inside {
                        tr.on_child(local, &attrs);
                    }
                }
                crate::xml_stream::XmlEvent::End(name) => {
                    if crate::xml_stream::local_name(name) == "transition" {
                        inside = false;
                    } else if inside {
                        tr.on_child_end();
                    }
                }
                _ => {}
            }
        }
        assert_eq!(tr.transition, SlideTransition::Fade);
        assert_eq!(tr.duration_ms, Some(1200));
        assert!(!tr.no_click_advance);
        assert_eq!(tr.advance_after_ms, Some(3000));
    }

    #[test]
    fn hostile_durations_are_dropped() {
        for hostile in ["60001", "-5", "1e3", "abc", "4294967296"] {
            let doc = format!("<p:transition xmlns:p14=\"q\" p14:dur=\"{hostile}\"/>");
            let mut reader = crate::xml_stream::XmlReader::new(&doc);
            let mut tr = TransitionRead::default();
            if let Some(crate::xml_stream::XmlEvent::Start { attrs, .. }) =
                reader.next_event().expect("well formed")
            {
                tr.on_start(&attrs);
            }
            assert_eq!(tr.duration_ms, None, "{hostile}");
        }
    }
}
