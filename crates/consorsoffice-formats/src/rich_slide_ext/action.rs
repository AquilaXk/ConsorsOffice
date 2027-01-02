//! The 동작 of a slide object (삽입 > 링크 > 동작), PD-455: what a click on the object, or the pointer coming over it, does in the
//! slide show. Safe actions are slide jumps (`next`, `previous`, `first`, `last`, `slide:N`), safe OLE object verbs
//! (`ppaction://ole` / `ppaction://ole?verb=N`), and optional action sound cues (`<a:snd>` / `<p:sndAc>`).
//! Running an external program (`ppaction://program`), a macro (`ppaction://macro`), or opening an external file/script
//! is permanently forbidden (Fail-Closed security boundary).
//!
//! Reuse (구현 원칙 3단계): (1) no maintained Rust crate reads PresentationML actions; (2) the shape writer and reader of the deck
//! take the attributes and `<a:snd>` child in (`pptx/action.rs`); (3) the action names follow ECMA-376 Part 1 `ppaction://` values of
//! `a:hlinkClick` (`hlinkshowjump?jump=`, `hlinksldjump`, `ole`, `noaction`) and `a:snd`.

use super::{ElementFx, SlideAnimSound};
use crate::rich_slide_media::MediaKind;
use crate::ConsorsOfficeError;

/// Maximum allowed non-negative OLE verb index for `ppaction://ole?verb=N` (`PD-455`).
pub const MAX_OLE_ACTION_VERB: u16 = 1_024;

/// Where an action takes the show, or a safe OLE object verb. `Slide` is the place of a slide in the deck, counted from 0.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SlideJump {
    Next,
    Previous,
    First,
    Last,
    Slide(u16),
    /// Safe embedded OLE object verb (`ppaction://ole` / `ppaction://ole?verb=N`), PD-455.
    OleVerb(u16),
}

impl SlideJump {
    /// The name on the save wire: `next`, `previous`, `first`, `last`, `slide:N` (1-based), or `ole` / `ole:N`.
    pub fn to_wire(self) -> String {
        match self {
            Self::Next => "next".to_string(),
            Self::Previous => "previous".to_string(),
            Self::First => "first".to_string(),
            Self::Last => "last".to_string(),
            Self::Slide(i) => format!("slide:{}", u32::from(i) + 1),
            Self::OleVerb(0) => "ole".to_string(),
            Self::OleVerb(verb) => format!("ole:{verb}"),
        }
    }

    /// The jump a wire name stands for; `None` for any other text (including forbidden `program`/`macro`).
    pub fn from_wire(s: &str) -> Option<Self> {
        match s {
            "next" => Some(Self::Next),
            "previous" => Some(Self::Previous),
            "first" => Some(Self::First),
            "last" => Some(Self::Last),
            "ole" => Some(Self::OleVerb(0)),
            _ => {
                if let Some(n) = s.strip_prefix("slide:") {
                    let plain =
                        !n.is_empty() && n.len() <= 5 && n.bytes().all(|b| b.is_ascii_digit());
                    let place: u32 = n.parse().ok().filter(|_| plain)?;
                    return u16::try_from(place.checked_sub(1)?).ok().map(Self::Slide);
                }
                if let Some(v) = s.strip_prefix("ole:") {
                    let plain =
                        !v.is_empty() && v.len() <= 4 && v.bytes().all(|b| b.is_ascii_digit());
                    let verb: u16 = v.parse().ok().filter(|_| plain)?;
                    return (verb <= MAX_OLE_ACTION_VERB).then_some(Self::OleVerb(verb));
                }
                None
            }
        }
    }
}

/// The actions of one object: on a click and when the pointer is over it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct SlideAction {
    pub click: Option<SlideJump>,
    pub hover: Option<SlideJump>,
}

impl SlideAction {
    pub fn is_none(&self) -> bool {
        self.click.is_none() && self.hover.is_none()
    }
}

/// Sound cues attached to an object's click or hover action (`<a:snd>` / `<p:sndAc>`), PD-455.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct SlideActionSound {
    pub click: Option<SlideAnimSound>,
    pub hover: Option<SlideAnimSound>,
}

impl SlideActionSound {
    pub fn is_none(&self) -> bool {
        self.click.is_none() && self.hover.is_none()
    }
}

/// Refuses an action that jumps to a slide the deck does not have, uses an out-of-range OLE verb,
/// or carries an invalid action sound cue.
pub(crate) fn check_actions(
    fx: &[ElementFx],
    slide_count: usize,
) -> Result<(), ConsorsOfficeError> {
    for f in fx {
        for jump in [f.action.click, f.action.hover].into_iter().flatten() {
            match jump {
                SlideJump::Slide(i) if usize::from(i) >= slide_count => {
                    return Err(ConsorsOfficeError::InvalidArgument(
                        "슬라이드 동작이 덱에 없는 슬라이드로 이동합니다.".to_string(),
                    ));
                }
                SlideJump::OleVerb(v) if v > MAX_OLE_ACTION_VERB => {
                    return Err(ConsorsOfficeError::InvalidArgument(format!(
                        "슬라이드 개체 실행 verb({v})가 상한({MAX_OLE_ACTION_VERB})을 초과했습니다."
                    )));
                }
                _ => {}
            }
        }
        for sound in [f.action_sound.click.as_ref(), f.action_sound.hover.as_ref()]
            .into_iter()
            .flatten()
        {
            if SlideAnimSound::checked_name(&sound.name).is_none() {
                return Err(ConsorsOfficeError::InvalidArgument(
                    "슬라이드 동작 소리 이름이 유효하지 않습니다.".to_string(),
                ));
            }
            if let Some(clip) = &sound.audio {
                if clip.kind() != MediaKind::Audio || !clip.format().matches(clip.bytes()) {
                    return Err(ConsorsOfficeError::InvalidArgument(
                        "슬라이드 동작 소리는 유효한 오디오 형식이어야 합니다.".to_string(),
                    ));
                }
            }
        }
    }
    Ok(())
}
