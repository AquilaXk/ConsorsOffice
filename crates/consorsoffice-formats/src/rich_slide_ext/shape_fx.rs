//! Shape-level visual effects (`a:effectLst` reflection, glow, soft edge and `a:sp3d/a:bevelT`)
//! and Notes/Handout master layout settings (PD-488).
//!
//! Reuse (구현 원칙 3단계): (1) no maintained permissive Rust crate models PresentationML
//! shape effect lists or master settings; (2) reuses `TextReflection`, `TextGlow`,
//! `normalize_hex_color`, `clean_face`, and `check_range` from `rich_slide_ext`; (3) preset names
//! follow ECMA-376 Part 1 §20.1.10.9 (`ST_BevelPresetType`) with Fail-Closed bounds.

use super::{
    check_range, clean_face, SlideDate, TextGlow, TextReflection, MAX_FOOTER_TEXT_BYTES,
    MAX_GLOW_PT, MAX_REFLECTION_DIST_PT,
};
use crate::rich_document::normalize_hex_color;
use crate::ConsorsOfficeError;

/// Largest soft-edge blur radius in points (`a:softEdge rad`).
pub const MAX_SOFT_EDGE_PT: f64 = 100.0;
/// Largest 3D top bevel width/height in points (`a:bevelT w`/`h`).
pub const MAX_BEVEL_PT: f64 = 100.0;

/// Whitelisted ECMA-376 Part 1 §20.1.10.9 `ST_BevelPresetType` values.
pub const BEVEL_PRESETS: [&str; 12] = [
    "circle",
    "relaxedInset",
    "cross",
    "coolSlant",
    "angle",
    "softRound",
    "convex",
    "slope",
    "divot",
    "riblet",
    "hardEdge",
    "artDeco",
];

/// Shape-level effects (reflection, glow, soft edge, 3D top bevel); outer shadow lives on `ElementFx::shadow`.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct ShapeEffects {
    pub reflection: Option<TextReflection>,
    pub glow: Option<TextGlow>,
    /// Soft edge radius in points (`a:softEdge rad`, ODF `loext:softedge-radius`).
    pub soft_edge_pt: Option<f64>,
    /// 3D top bevel preset (`ST_BevelPresetType`) and size in points (`a:sp3d/a:bevelT`).
    pub bevel_preset: Option<String>,
    pub bevel_pt: Option<f64>,
}

impl ShapeEffects {
    pub fn is_empty(&self) -> bool {
        self.reflection.is_none()
            && self.glow.is_none()
            && self.soft_edge_pt.is_none()
            && self.bevel_preset.is_none()
    }

    pub fn validate(&self) -> Result<(), ConsorsOfficeError> {
        if let Some(r) = &self.reflection {
            if r.alpha_pct > 100 || r.size_pct > 100 {
                return Err(ConsorsOfficeError::InvalidArgument(
                    "도형 반사 투명도와 크기는 0~100%여야 합니다.".to_string(),
                ));
            }
            check_range(r.dist_pt, MAX_REFLECTION_DIST_PT, "도형 반사 거리")?;
        }
        if let Some(g) = &self.glow {
            if normalize_hex_color(&g.color).is_none() {
                return Err(ConsorsOfficeError::InvalidArgument(
                    "도형 네온 색은 6자리 RGB 16진수여야 합니다.".to_string(),
                ));
            }
            if g.alpha_pct > 100 {
                return Err(ConsorsOfficeError::InvalidArgument(
                    "도형 네온 투명도는 0~100%여야 합니다.".to_string(),
                ));
            }
            check_range(g.radius_pt, MAX_GLOW_PT, "도형 네온 반경")?;
        }
        if let Some(se) = self.soft_edge_pt {
            check_range(se, MAX_SOFT_EDGE_PT, "도형 부드러운 가장자리")?;
        }
        if let Some(prst) = &self.bevel_preset {
            if !BEVEL_PRESETS.contains(&prst.as_str()) {
                return Err(ConsorsOfficeError::InvalidArgument(format!(
                    "지원하지 않는 도형 입체(베벨) 프리셋입니다: '{prst}'"
                )));
            }
        }
        if let Some(bpt) = self.bevel_pt {
            check_range(bpt, MAX_BEVEL_PT, "도형 입체 크기")?;
        }
        Ok(())
    }
}

/// Allowed slide counts per handout page (`1, 2, 3, 4, 6, 9`).
pub const HANDOUT_SLIDES_PER_PAGE: [u8; 6] = [1, 2, 3, 4, 6, 9];

/// Notes and handout header/footer fields (`p:handoutMaster` `p:hf` + placeholders in PPTX,
/// `EoHandoutFooter` in ODP `settings.xml`, `PD-408` / `PD-434`).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct HandoutFooter {
    pub date: SlideDate,
    pub header: Option<String>,
    pub footer: Option<String>,
    pub page_number: bool,
}

impl HandoutFooter {
    pub fn is_default(&self) -> bool {
        *self == Self::default()
    }

    pub fn validate(&self) -> Result<(), ConsorsOfficeError> {
        for (label, text) in [
            ("유인물 머리글", self.header.as_deref()),
            ("유인물 바닥글", self.footer.as_deref()),
            (
                "유인물 날짜",
                match &self.date {
                    SlideDate::Fixed(t) => Some(t.as_str()),
                    SlideDate::None | SlideDate::Auto => None,
                },
            ),
        ] {
            if let Some(s) = text {
                if s.len() > MAX_FOOTER_TEXT_BYTES {
                    return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                        "{label} 길이({}B)가 상한({MAX_FOOTER_TEXT_BYTES}B)을 초과했습니다.",
                        s.len()
                    )));
                }
                if s.chars().any(char::is_control) {
                    return Err(ConsorsOfficeError::InvalidArgument(format!(
                        "{label}에 제어 문자를 넣을 수 없습니다."
                    )));
                }
            }
        }
        Ok(())
    }
}

/// Handout master editing settings (`ppt/handoutMasters/handoutMaster1.xml`, ODP `settings.xml`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HandoutMasterSettings {
    pub slides_per_page: u8,
    pub landscape: bool,
    pub background_hex: Option<String>,
    pub show_header: bool,
    pub show_date: bool,
    pub show_footer: bool,
    pub show_page_number: bool,
}

impl Default for HandoutMasterSettings {
    fn default() -> Self {
        Self {
            slides_per_page: 6,
            landscape: false,
            background_hex: None,
            show_header: true,
            show_date: true,
            show_footer: true,
            show_page_number: true,
        }
    }
}

impl HandoutMasterSettings {
    pub fn is_default(&self) -> bool {
        *self == Self::default()
    }

    pub fn validate(&self) -> Result<(), ConsorsOfficeError> {
        if !HANDOUT_SLIDES_PER_PAGE.contains(&self.slides_per_page) {
            return Err(ConsorsOfficeError::InvalidArgument(
                "유인물 마스터 페이지당 슬라이드 수는 1·2·3·4·6·9 중 하나여야 합니다.".to_string(),
            ));
        }
        if let Some(hex) = &self.background_hex {
            if normalize_hex_color(hex).is_none() {
                return Err(ConsorsOfficeError::InvalidArgument(
                    "유인물 마스터 배경 색은 6자리 RGB 16진수여야 합니다.".to_string(),
                ));
            }
        }
        Ok(())
    }
}

/// Notes master editing settings (`ppt/notesMasters/notesMaster1.xml`, ODP `settings.xml`).
#[derive(Debug, Clone, PartialEq)]
pub struct NotesMasterSettings {
    pub landscape: bool,
    pub background_hex: Option<String>,
    pub font: Option<String>,
    pub font_size_pt: Option<f64>,
    pub color_hex: Option<String>,
    pub show_header: bool,
    pub show_date: bool,
    pub show_footer: bool,
    pub show_page_number: bool,
}

impl Default for NotesMasterSettings {
    fn default() -> Self {
        Self {
            landscape: false,
            background_hex: None,
            font: None,
            font_size_pt: None,
            color_hex: None,
            show_header: true,
            show_date: true,
            show_footer: true,
            show_page_number: true,
        }
    }
}

impl NotesMasterSettings {
    pub fn is_default(&self) -> bool {
        *self == Self::default()
    }

    pub fn validate(&self) -> Result<(), ConsorsOfficeError> {
        for hex in [&self.background_hex, &self.color_hex]
            .into_iter()
            .flatten()
        {
            if normalize_hex_color(hex).is_none() {
                return Err(ConsorsOfficeError::InvalidArgument(
                    "노트 마스터 색은 6자리 RGB 16진수여야 합니다.".to_string(),
                ));
            }
        }
        if let Some(face) = &self.font {
            if clean_face(face).as_deref() != Some(face.as_str()) {
                return Err(ConsorsOfficeError::InvalidArgument(
                    "노트 마스터 글꼴 이름이 올바르지 않습니다.".to_string(),
                ));
            }
        }
        if let Some(pt) = self.font_size_pt {
            if !pt.is_finite() || !(6.0..=144.0).contains(&pt) {
                return Err(ConsorsOfficeError::InvalidArgument(
                    "노트 마스터 글꼴 크기는 6~144pt여야 합니다.".to_string(),
                ));
            }
        }
        Ok(())
    }
}
