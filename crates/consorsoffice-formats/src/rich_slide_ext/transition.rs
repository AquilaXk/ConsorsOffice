//! Duration and sound of a slide transition (`p14:dur` and `p:sndAc` of `p:transition`, ODF `smil:dur` and
//! `presentation:sound`), PD-443.
//!
//! Reuse (구현 원칙 3단계): (1) no maintained permissive Rust crate models PresentationML transitions; (2) the sound is the
//! existing [`SlideAnimSound`] (name and validated [`crate::MediaClip`]) and its limits (`MAX_MEDIA_CLIP_BYTES`, the deck
//! total of `check_slide_media`); (3) names and units follow ECMA-376 Part 1 §19.5 and `[MS-PPTX]` `p14:dur`.

use super::SlideAnimSound;
use crate::rich_slide_media::MediaKind;
use crate::ConsorsOfficeError;

/// Slide transition effect: ECMA-376 §19.5 classic transitions and `[MS-PPTX]` `p14:*` 3D/extended transitions.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum SlideTransition {
    #[default]
    None,
    Fade,
    Push,
    Zoom,
    Wipe,
    Split,
    Cover,
    Pull,
    RandomBar,
    /// `p14:prism` (`isContent="0" isInverted="0"`, 상자).
    Cube,
    /// `p14:prism` (`isContent="1" isInverted="0"`, 회전).
    Rotate,
    /// `p14:flip` (뒤집기).
    Flip,
    /// `p14:gallery` (갤러리).
    Gallery,
    /// `p14:doors` (문).
    Doors,
    /// `p14:window` (창).
    Window,
    /// `p14:vortex` (소용돌이).
    Vortex,
    /// `p14:ripple` (물결).
    Ripple,
    /// `p14:honeycomb` (벌집).
    Honeycomb,
    /// `p14:flash` (밝기 변화).
    Flash,
    /// `p:blinds` (블라인드).
    Blinds,
    /// `p:checker` (체크무늬).
    Checker,
    /// `p:comb` (빗).
    Comb,
    /// `p:wheel` (시계).
    Clock,
    /// `p:wedge` (쐐기).
    Wedge,
    /// `p:circle` (모양).
    Shape,
    /// `p:dissolve` (디졸브).
    Dissolve,
    /// `p:newsflash` (뉴스플래시).
    Newsflash,
}

impl SlideTransition {
    /// Every transition the editor offers, in the order of its list.
    pub const ALL: [Self; 27] = [
        Self::None,
        Self::Fade,
        Self::Push,
        Self::Wipe,
        Self::Split,
        Self::Cover,
        Self::Pull,
        Self::Zoom,
        Self::RandomBar,
        Self::Blinds,
        Self::Checker,
        Self::Comb,
        Self::Clock,
        Self::Wedge,
        Self::Shape,
        Self::Dissolve,
        Self::Newsflash,
        Self::Cube,
        Self::Rotate,
        Self::Flip,
        Self::Gallery,
        Self::Doors,
        Self::Window,
        Self::Vortex,
        Self::Ripple,
        Self::Honeycomb,
        Self::Flash,
    ];

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Fade => "fade",
            Self::Push => "push",
            Self::Zoom => "zoom",
            Self::Wipe => "wipe",
            Self::Split => "split",
            Self::Cover => "cover",
            Self::Pull => "pull",
            Self::RandomBar => "randomBar",
            Self::Blinds => "blinds",
            Self::Checker => "checker",
            Self::Comb => "comb",
            Self::Clock => "clock",
            Self::Wedge => "wedge",
            Self::Shape => "shape",
            Self::Dissolve => "dissolve",
            Self::Newsflash => "newsflash",
            Self::Cube => "cube",
            Self::Rotate => "rotate",
            Self::Flip => "flip",
            Self::Gallery => "gallery",
            Self::Doors => "doors",
            Self::Window => "window",
            Self::Vortex => "vortex",
            Self::Ripple => "ripple",
            Self::Honeycomb => "honeycomb",
            Self::Flash => "flash",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        let t = s.trim();
        Self::ALL
            .into_iter()
            .find(|v| v.as_str().eq_ignore_ascii_case(t))
    }

    /// True when the effect takes a directional side (`l`/`r`/`u`/`d` or `l`/`r`).
    pub const fn has_side(self) -> bool {
        matches!(
            self,
            Self::Push
                | Self::Wipe
                | Self::Cover
                | Self::Pull
                | Self::Cube
                | Self::Rotate
                | Self::Flip
                | Self::Gallery
                | Self::Vortex
        )
    }

    /// True when the effect takes a horizontal/vertical axis (`horz`/`vert`).
    pub const fn has_axis(self) -> bool {
        matches!(
            self,
            Self::Split
                | Self::RandomBar
                | Self::Blinds
                | Self::Checker
                | Self::Comb
                | Self::Doors
                | Self::Window
        )
    }

    /// True for `[MS-PPTX]` `p14:*` transitions wrapped in `mc:AlternateContent`.
    pub const fn is_p14(self) -> bool {
        matches!(
            self,
            Self::Cube
                | Self::Rotate
                | Self::Flip
                | Self::Gallery
                | Self::Doors
                | Self::Window
                | Self::Vortex
                | Self::Ripple
                | Self::Honeycomb
                | Self::Flash
        )
    }
}

/// Longest transition duration in milliseconds (the animation limit, one minute).
pub const MAX_TRANSITION_MS: u32 = 60_000;

/// Fails when the duration is past [`MAX_TRANSITION_MS`] or the sound has no audio clip.
pub(super) fn validate_transition_timing(
    ms: Option<u32>,
    sound: Option<&SlideAnimSound>,
) -> Result<(), ConsorsOfficeError> {
    if ms.is_some_and(|v| v > MAX_TRANSITION_MS) {
        return Err(ConsorsOfficeError::InvalidArgument(format!(
            "슬라이드 전환 기간은 {MAX_TRANSITION_MS}ms 이하여야 합니다."
        )));
    }
    if let Some(s) = sound {
        s.validate()?;
        if s.audio
            .as_ref()
            .is_none_or(|c| c.kind() != MediaKind::Audio)
        {
            return Err(ConsorsOfficeError::InvalidArgument(
                "슬라이드 전환 소리는 오디오 파일이어야 합니다.".to_string(),
            ));
        }
    }
    Ok(())
}
