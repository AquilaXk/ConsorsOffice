//! PresentationML actions of a slide object (`a:hlinkClick` and `a:hlinkHover` inside `p:cNvPr`), PD-455.
//!
//! Supported safe actions:
//! - Slide jumps (`ppaction://hlinkshowjump?jump=nextslide|previousslide|firstslide|lastslide`,
//!   `ppaction://hlinksldjump`)
//! - Safe embedded OLE object verb (`ppaction://ole` / `ppaction://ole?verb=N`)
//! - Action sound cues (`<a:snd r:embed="..." name="..."/>` inside `a:hlinkClick`/`a:hlinkHover`,
//!   and `<p:sndAc><p:stSnd><p:snd .../></p:stSnd></p:sndAc>` when present)
//!
//! Permanently forbidden actions (Fail-Closed security boundary):
//! - `ppaction://program` (external program execution)
//! - `ppaction://macro` (VBA/macro execution)
//! - `ppaction://hlinkfile`, `javascript:`, `file:`, `smb:`, `cmd:`
//!
//! Reuse (구현 원칙 3단계): (1) no maintained Rust crate reads PresentationML actions; (2) the slide
//! relationships, `ClipParts`, `preset_wav_clip`, and the element scanner of the deck are reused
//! directly; (3) nothing is ported.

use std::collections::HashMap;
use std::fmt::Write;

use super::parity_ext::preset_wav_clip;
use crate::rich_slide_ext::{SlideAction, SlideActionSound, SlideJump, MAX_OLE_ACTION_VERB};
use crate::rich_slide_media::ClipParts;
use crate::xml_stream::{attr, Attrs};
use crate::{ConsorsOfficeError, XmlSanitizer};

const SHOW_JUMP: &str = "ppaction://hlinkshowjump?jump=";
const SLIDE_JUMP: &str = "ppaction://hlinksldjump";
const OLE_ACTION: &str = "ppaction://ole";
const NO_ACTION: &str = "ppaction://noaction";
const AUDIO_REL: &str = "audio";

/// Returns `true` when `uri` requests a permanently forbidden PresentationML action surface
/// (`ppaction://program`, `ppaction://macro`, `ppaction://hlinkfile`, or hostile external schemes).
pub fn is_forbidden_action_uri(uri: &str) -> bool {
    let lower = uri.trim().to_ascii_lowercase();
    lower == "ppaction://program"
        || lower.starts_with("ppaction://program?")
        || lower.starts_with("ppaction://program/")
        || lower == "ppaction://macro"
        || lower.starts_with("ppaction://macro?")
        || lower.starts_with("ppaction://macro/")
        || lower == "ppaction://hlinkfile"
        || lower.starts_with("ppaction://hlinkfile?")
        || lower.starts_with("ppaction://hlinkfile/")
        || lower.starts_with("javascript:")
        || lower.starts_with("file:")
        || lower.starts_with("smb:")
        || lower.starts_with("cmd:")
}

/// Strictly validates a PresentationML action URI Fail-Closed.
///
/// - Returns `Err(ConsorsOfficeError::SecurityViolation)` for permanently forbidden execution
///   actions (`ppaction://program`, `ppaction://macro`, `ppaction://hlinkfile`, etc.).
/// - Returns `Ok(Some(SlideJump))` for allowed slide jumps and safe OLE verbs (`ppaction://ole`,
///   `ppaction://ole?verb=N`).
/// - Returns `Ok(None)` for `ppaction://noaction` (sound-only hyperlink action).
/// - Returns `Err(ConsorsOfficeError::InvalidArgument)` for any other unknown or malformed action.
pub fn parse_action_uri_strict(
    action: &str,
    rid: Option<&str>,
    rels: &HashMap<String, String>,
    slides: &[String],
) -> Result<Option<SlideJump>, ConsorsOfficeError> {
    if is_forbidden_action_uri(action) {
        return Err(ConsorsOfficeError::SecurityViolation(format!(
            "보안 정책상 허용되지 않는 슬라이드 실행 동작입니다: '{action}'"
        )));
    }
    if action == NO_ACTION {
        return Ok(None);
    }
    if let Some(target) = action.strip_prefix(SHOW_JUMP) {
        return match target {
            "nextslide" => Ok(Some(SlideJump::Next)),
            "previousslide" => Ok(Some(SlideJump::Previous)),
            "firstslide" => Ok(Some(SlideJump::First)),
            "lastslide" => Ok(Some(SlideJump::Last)),
            _ => Err(ConsorsOfficeError::InvalidArgument(format!(
                "지원하지 않는 슬라이드 점프 동작입니다: '{action}'"
            ))),
        };
    }
    if action == SLIDE_JUMP {
        let Some(rid) = rid else {
            return Err(ConsorsOfficeError::InvalidArgument(
                "슬라이드 이동 동작에 관계 ID(r:id)가 없습니다.".to_string(),
            ));
        };
        let Some(path) = rels.get(rid) else {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "슬라이드 이동 동작 관계 ID '{rid}'를 찾을 수 없습니다."
            )));
        };
        let Some(place) = slides.iter().position(|s| s == path) else {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "슬라이드 이동 대상 '{path}'가 덱에 존재하지 않습니다."
            )));
        };
        let idx = u16::try_from(place).map_err(|_| {
            ConsorsOfficeError::InvalidArgument("슬라이드 번호가 범위를 초과했습니다.".to_string())
        })?;
        return Ok(Some(SlideJump::Slide(idx)));
    }
    if action == OLE_ACTION {
        return Ok(Some(SlideJump::OleVerb(0)));
    }
    if let Some(query) = action.strip_prefix("ppaction://ole?") {
        let Some(v) = query.strip_prefix("verb=") else {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "유효하지 않은 OLE 동작 쿼리입니다: '{action}'"
            )));
        };
        let plain = !v.is_empty() && v.len() <= 4 && v.bytes().all(|b| b.is_ascii_digit());
        let verb = v
            .parse::<u16>()
            .ok()
            .filter(|&n| plain && n <= MAX_OLE_ACTION_VERB)
            .ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(format!(
                    "유효하지 않은 OLE 동작 verb입니다: '{action}'"
                ))
            })?;
        return Ok(Some(SlideJump::OleVerb(verb)));
    }

    Err(ConsorsOfficeError::InvalidArgument(format!(
        "허용되지 않는 슬라이드 동작 URI입니다: '{action}'"
    )))
}

/// `<a:hlinkClick>` and `<a:hlinkHover>` for an object's action and optional action sound cue,
/// to go inside `p:cNvPr`. Empty for an object with neither action nor sound.
pub(crate) fn action_children(
    action: &SlideAction,
    action_sound: &SlideActionSound,
    clips: &mut ClipParts,
    rels: &mut Vec<(String, &'static str, String)>,
    next_rel: &mut usize,
) -> String {
    let mut out = String::new();
    for (tag, jump, sound) in [
        ("hlinkClick", action.click, action_sound.click.as_ref()),
        ("hlinkHover", action.hover, action_sound.hover.as_ref()),
    ] {
        if jump.is_none() && sound.is_none() {
            continue;
        }
        let (rid, target) = match jump {
            Some(SlideJump::Next) => (String::new(), format!("{SHOW_JUMP}nextslide")),
            Some(SlideJump::Previous) => (String::new(), format!("{SHOW_JUMP}previousslide")),
            Some(SlideJump::First) => (String::new(), format!("{SHOW_JUMP}firstslide")),
            Some(SlideJump::Last) => (String::new(), format!("{SHOW_JUMP}lastslide")),
            Some(SlideJump::Slide(place)) => {
                let rid = format!("rId{}", *next_rel);
                *next_rel += 1;
                rels.push((
                    rid.clone(),
                    "slide",
                    format!("slide{}.xml", usize::from(place) + 1),
                ));
                (rid, SLIDE_JUMP.to_string())
            }
            Some(SlideJump::OleVerb(0)) => (String::new(), OLE_ACTION.to_string()),
            Some(SlideJump::OleVerb(verb)) => (String::new(), format!("{OLE_ACTION}?verb={verb}")),
            None => (String::new(), NO_ACTION.to_string()),
        };

        if let Some(snd) = sound {
            let owned_clip;
            let clip = match &snd.audio {
                Some(c) => c,
                None => {
                    owned_clip = preset_wav_clip();
                    &owned_clip
                }
            };
            let path = clips.add(clip);
            let snd_rid = format!("rId{}", *next_rel);
            *next_rel += 1;
            rels.push((
                snd_rid.clone(),
                AUDIO_REL,
                format!("../{}", path.strip_prefix("ppt/").unwrap_or(&path)),
            ));
            let _ = write!(
                out,
                "<a:{tag} r:id=\"{rid}\" action=\"{target}\"><a:snd r:embed=\"{snd_rid}\" name=\"{}\"/></a:{tag}>",
                XmlSanitizer::escape(&snd.name)
            );
        } else {
            let _ = write!(out, "<a:{tag} r:id=\"{rid}\" action=\"{target}\"/>");
        }
    }
    out
}

/// Outcome of reading a PresentationML `a:hlinkClick` or `a:hlinkHover` start tag.
pub(crate) struct ParsedActionTag {
    pub(crate) jump: Option<SlideJump>,
    /// `true` when the tag's action is allowed to attach a child `<a:snd>`/`<p:sndAc>` sound cue.
    /// Forbidden actions (`ppaction://program`, `ppaction://macro`, unknown actions) fail closed
    /// and suppress child sounds as well.
    pub(crate) allow_sound: bool,
}

/// Parses an `a:hlinkClick` or `a:hlinkHover` start tag safely (Fail-Closed on forbidden actions).
pub(crate) fn parse_action_tag(
    attrs: &Attrs<'_>,
    rels: &HashMap<String, String>,
    slides: &[String],
) -> ParsedActionTag {
    let Some(action) = attr(attrs, "action") else {
        // Sound-only hyperlink without `action` attribute (only allowed when no external target).
        let has_rid = attr(attrs, "r:id")
            .or_else(|| attr(attrs, "id"))
            .is_some_and(|v| !v.is_empty());
        return ParsedActionTag {
            jump: None,
            allow_sound: !has_rid,
        };
    };
    let rid = attr(attrs, "r:id").or_else(|| attr(attrs, "id"));
    match parse_action_uri_strict(action.as_ref(), rid.as_deref(), rels, slides) {
        Ok(jump) => ParsedActionTag {
            jump,
            allow_sound: true,
        },
        Err(_) => ParsedActionTag {
            jump: None,
            allow_sound: false,
        },
    }
}
