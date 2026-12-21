//! Blocked externally linked picture model (`a:blip r:link` + `TargetMode="External"`, PD-541).
//!
//! External image targets in OOXML packages are never downloaded automatically (preventing
//! tracking pixels, SSRF, and credential leaks). Instead, the reader records a validated
//! [`RichExternalImage`] placeholder so the editor displays a blocked indicator and DOCX save
//! preserves the original `TargetMode="External"` relationship losslessly.

use crate::rich_image::{fit_within, truncate_alt, MAX_ALT_TEXT_BYTES};
use crate::rich_image_layout::RichImageLayout;
use crate::{ConsorsOfficeError, RichBlock, RichDocument};

/// Maximum UTF-8 byte length of an external image relationship target URI.
pub const MAX_EXTERNAL_IMAGE_TARGET_BYTES: usize = 2_048;
/// Maximum number of blocked external images kept in a single document.
pub const MAX_EXTERNAL_IMAGES_PER_DOCUMENT: usize = 256;
/// Default placeholder display width (320 px at 96 dpi).
pub const DEFAULT_EXTERNAL_IMAGE_WIDTH_EMU: u64 = 320 * 9_525;
/// Default placeholder display height (180 px at 96 dpi).
pub const DEFAULT_EXTERNAL_IMAGE_HEIGHT_EMU: u64 = 180 * 9_525;
/// Widest displayed placeholder: A4 text width with 25 mm margins.
const MAX_DISPLAY_WIDTH_EMU: u64 = 5_731_510;
/// Tallest displayed placeholder: A4 text height with 25 mm margins.
const MAX_DISPLAY_HEIGHT_EMU: u64 = 8_640_000;
/// Largest requested side (200 inches).
const MAX_REQUESTED_SIDE_EMU: u64 = 182_880_000;

/// Sanitizes an external image relationship `Target` attribute fail-closed: refuses empty strings,
/// control characters, NUL bytes, and values exceeding [`MAX_EXTERNAL_IMAGE_TARGET_BYTES`].
pub fn sanitize_external_image_target(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > MAX_EXTERNAL_IMAGE_TARGET_BYTES
        || trimmed
            .chars()
            .any(|c| c.is_control() || ('\u{7f}'..='\u{9f}').contains(&c))
    {
        return None;
    }
    Some(trimmed.to_string())
}

/// An externally linked DOCX picture whose remote content is blocked from automatic download.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RichExternalImage {
    target: String,
    alt: String,
    width_emu: u64,
    height_emu: u64,
    layout: RichImageLayout,
}

impl RichExternalImage {
    /// Builds a validated blocked external image placeholder. Never initiates network I/O.
    pub fn new(
        target: impl Into<String>,
        alt: impl Into<String>,
    ) -> Result<Self, ConsorsOfficeError> {
        let raw_target = target.into();
        let clean_target = sanitize_external_image_target(&raw_target).ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(
                "외부 연결 그림 대상 주소가 비어 있거나 허용 한도를 벗어났습니다.".to_string(),
            )
        })?;
        let alt_str = alt.into();
        if alt_str.len() > MAX_ALT_TEXT_BYTES * 4 {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "외부 연결 그림 대체 텍스트가 허용 한도를 넘었습니다.".to_string(),
            ));
        }
        Ok(Self {
            target: clean_target,
            alt: truncate_alt(alt_str),
            width_emu: DEFAULT_EXTERNAL_IMAGE_WIDTH_EMU,
            height_emu: DEFAULT_EXTERNAL_IMAGE_HEIGHT_EMU,
            layout: RichImageLayout::default(),
        })
    }

    pub fn set_display_emu(&mut self, width: u64, height: u64) -> Result<(), ConsorsOfficeError> {
        let valid = 1..=MAX_REQUESTED_SIDE_EMU;
        if !valid.contains(&width) || !valid.contains(&height) {
            return Err(ConsorsOfficeError::InvalidArgument(
                "외부 연결 그림 표시 크기가 허용 범위를 벗어났습니다.".to_string(),
            ));
        }
        (self.width_emu, self.height_emu) =
            fit_within(width, height, MAX_DISPLAY_WIDTH_EMU, MAX_DISPLAY_HEIGHT_EMU);
        Ok(())
    }

    pub fn set_layout(&mut self, layout: RichImageLayout) -> Result<(), ConsorsOfficeError> {
        self.layout = layout.checked().ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(
                "외부 연결 그림 배치 값이 허용 범위를 벗어났습니다.".to_string(),
            )
        })?;
        Ok(())
    }

    pub fn target(&self) -> &str {
        &self.target
    }

    pub fn alt(&self) -> &str {
        &self.alt
    }

    pub fn display_emu(&self) -> (u64, u64) {
        (self.width_emu, self.height_emu)
    }

    pub fn layout(&self) -> RichImageLayout {
        self.layout
    }

    /// Plain-text placeholder emitted for non-DOCX export formats.
    pub fn fallback_text(&self) -> String {
        if self.alt.trim().is_empty() {
            "[외부 그림 차단됨]".to_string()
        } else {
            format!("[외부 그림 차단됨: {}]", self.alt.trim())
        }
    }
}

/// Enforces per-document external linked image count and field validity (fail-closed).
pub fn check_document_external_images(doc: &RichDocument) -> Result<(), ConsorsOfficeError> {
    let mut count = 0usize;
    for block in &doc.blocks {
        if let RichBlock::ExternalImage(ext) = block {
            count += 1;
            if count > MAX_EXTERNAL_IMAGES_PER_DOCUMENT {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "문서의 외부 연결 그림이 한도({MAX_EXTERNAL_IMAGES_PER_DOCUMENT}개)를 넘었습니다."
                )));
            }
            if sanitize_external_image_target(&ext.target).is_none() {
                return Err(ConsorsOfficeError::InvalidArgument(
                    "유효하지 않은 외부 연결 그림 대상이 포함되어 있습니다.".to_string(),
                ));
            }
        }
    }
    Ok(())
}
