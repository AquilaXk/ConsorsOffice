//! Run time and sound of a slide transition in JSON (`PD-443`, `PD-1104`): `transitionMs` (milliseconds),
//! `transitionSound` (`{ "name", "mediaRef" }` for an audio clip in the deck-level `media` table),
//! `transitionSoundPreset` (one of `ANIM_SOUND_PRESETS`), `transitionSoundLoop` (bool), and `transitionSoundStop` (bool).
//! A duration past the limit, an unknown preset, a sound with no table entry or a clip that is not audio refuses
//! the request (Fail-Closed).

use std::fmt::Write;

use consorsoffice_formats::{
    ConsorsOfficeError, MediaKind, SlideAnimSound, SlideExt, ANIM_SOUND_PRESETS, MAX_TRANSITION_MS,
};

use crate::convert_structured::{as_object, field, invalid, opt_str, JsonObject};
use crate::slide_media_json::{MediaRefs, MediaTable};
use crate::slide_parity_json::num;

/// `transitionMs`, `transitionSound`, `transitionSoundPreset`, `transitionSoundLoop`, and `transitionSoundStop`
/// of one slide object, set on `ext`.
pub(crate) fn parse_transition_timing(
    obj: &JsonObject,
    ext: &mut SlideExt,
    media: &MediaRefs,
) -> Result<(), ConsorsOfficeError> {
    ext.transition_ms = match num(obj, "transitionMs")? {
        None => None,
        Some(v) if v.fract() == 0.0 && (0.0..=f64::from(MAX_TRANSITION_MS)).contains(&v) => {
            Some(v as u32)
        }
        Some(_) => {
            return Err(invalid(format!(
                "슬라이드 전환 기간은 0~{MAX_TRANSITION_MS}ms여야 합니다."
            )))
        }
    };
    ext.transition_sound_loop = match field(obj, "transitionSoundLoop") {
        None => false,
        Some(v) => v
            .as_bool()
            .ok_or_else(|| invalid("전환 소리 반복 여부는 불리언이어야 합니다."))?,
    };
    ext.transition_sound_stop = match field(obj, "transitionSoundStop") {
        None => false,
        Some(v) => v
            .as_bool()
            .ok_or_else(|| invalid("이전 소리 중지 여부는 불리언이어야 합니다."))?,
    };
    if let Some(preset) = opt_str(obj, "transitionSoundPreset")? {
        let trimmed = preset.trim();
        if !trimmed.is_empty() {
            if !ANIM_SOUND_PRESETS.contains(&trimmed) {
                return Err(invalid(format!(
                    "지원하지 않는 전환 소리 프리셋입니다: {trimmed}"
                )));
            }
            ext.transition_sound_preset = Some(trimmed.to_string());
        }
    }
    let Some(v) = field(obj, "transitionSound") else {
        return Ok(());
    };
    let o = as_object(v, "transitionSound")?;
    let name = opt_str(o, "name")?
        .and_then(SlideAnimSound::checked_name)
        .ok_or_else(|| invalid("전환 소리 이름이 올바르지 않습니다."))?;
    let id =
        opt_str(o, "mediaRef")?.ok_or_else(|| invalid("전환 소리에 'mediaRef'가 필요합니다."))?;
    let clip = media
        .get(id)
        .filter(|c| c.kind() == MediaKind::Audio)
        .cloned()
        .ok_or_else(|| {
            invalid(format!(
                "전환 소리가 가리키는 오디오가 미디어 표에 없습니다: {id}"
            ))
        })?;
    ext.transition_sound = Some(SlideAnimSound {
        name,
        audio: Some(clip),
    });
    ext.transition_sound_preset = None;
    Ok(())
}

/// `,"transitionMs":N`, `,"transitionSound":{...}`, `,"transitionSoundPreset":"..."`, `,"transitionSoundLoop":true`,
/// and `,"transitionSoundStop":true` of a slide.
pub(crate) fn write_transition_timing(
    out: &mut String,
    ext: &SlideExt,
    media: &MediaTable<'_>,
    push_str: fn(&mut String, &str),
) {
    if let Some(ms) = ext.transition_ms {
        let _ = write!(out, ",\"transitionMs\":{ms}");
    }
    if ext.transition_sound_loop {
        out.push_str(",\"transitionSoundLoop\":true");
    }
    if ext.transition_sound_stop {
        out.push_str(",\"transitionSoundStop\":true");
    }
    if let Some(sound) = &ext.transition_sound {
        if let Some(id) = sound.audio.as_ref().and_then(|c| media.id_of(c)) {
            out.push_str(",\"transitionSound\":{\"name\":");
            push_str(out, &sound.name);
            let _ = write!(out, ",\"mediaRef\":\"med-{id}\"}}");
            return;
        }
    }
    if let Some(preset) = &ext.transition_sound_preset {
        if ANIM_SOUND_PRESETS.contains(&preset.as_str()) {
            out.push_str(",\"transitionSoundPreset\":");
            push_str(out, preset);
        }
    }
}
