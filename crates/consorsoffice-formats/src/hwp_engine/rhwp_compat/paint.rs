//! Paint IR v2 scene types, font environment, and rendering options for the `rhwp`-backed HWP engine.

use std::collections::HashMap;
use std::sync::{Arc, RwLock};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::units::RectPx;

/// Target rendering profile (`Screen` for interactive canvas, `Print` for SVG/PNG/PDF export).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RenderProfile {
    #[default]
    Screen,
    Print,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PaintPlane {
    MasterBackground,
    FlowContent,
    FloatOverlay,
    PageForeground,
}

impl PaintPlane {
    pub const fn svg_name(self) -> &'static str {
        match self {
            Self::MasterBackground => "master-background",
            Self::FlowContent => "flow-content",
            Self::FloatOverlay => "float-overlay",
            Self::PageForeground => "page-foreground",
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaintColor {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    #[serde(default = "default_alpha")]
    pub a: u8,
}

const fn default_alpha() -> u8 {
    255
}

impl PaintColor {
    pub const BLACK: Self = Self {
        r: 0,
        g: 0,
        b: 0,
        a: 255,
    };
    pub const WHITE: Self = Self {
        r: 255,
        g: 255,
        b: 255,
        a: 255,
    };

    pub fn to_css(self) -> String {
        if self.a == 255 {
            format!("#{:02x}{:02x}{:02x}", self.r, self.g, self.b)
        } else {
            format!(
                "rgba({},{},{},{:.4})",
                self.r,
                self.g,
                self.b,
                self.a as f64 / 255.0
            )
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaintResources {
    #[serde(default)]
    pub images: Vec<Value>,
    #[serde(default)]
    pub fonts: Vec<Value>,
    #[serde(default)]
    pub gradients: Vec<Value>,
    #[serde(default)]
    pub clips: Vec<Value>,
    #[serde(default)]
    pub dedup_hits: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScenePlane {
    pub plane: PaintPlane,
    #[serde(default)]
    pub nodes: Vec<SceneNode>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "node", rename_all = "camelCase")]
pub enum SceneNode {
    Leaf {
        #[serde(default)]
        commands: Vec<Value>,
    },
    Group {
        #[serde(default)]
        children: Vec<SceneNode>,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneLayerTree {
    #[serde(default = "default_schema_v2")]
    pub schema_version: u32,
    #[serde(default)]
    pub revision: u64,
    #[serde(default)]
    pub page_index: usize,
    #[serde(default)]
    pub width_px: f64,
    #[serde(default)]
    pub height_px: f64,
    #[serde(default)]
    pub profile: RenderProfile,
    #[serde(default)]
    pub planes: Vec<ScenePlane>,
    #[serde(default)]
    pub links: Vec<Value>,
}

const fn default_schema_v2() -> u32 {
    2
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaintPage {
    pub page_index: usize,
    pub width_px: f64,
    pub height_px: f64,
    pub tree: SceneLayerTree,
}

/// Complete Paint IR v2 document across all pages.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaintDocument {
    #[serde(default = "default_schema_v2")]
    pub schema_version: u32,
    #[serde(default)]
    pub revision: u64,
    #[serde(default)]
    pub profile: RenderProfile,
    #[serde(default)]
    pub pages: Vec<PaintPage>,
    #[serde(default)]
    pub resources: PaintResources,
}

impl PaintDocument {
    pub fn new(revision: u64, profile: RenderProfile) -> Self {
        Self {
            schema_version: 2,
            revision,
            profile,
            pages: Vec::new(),
            resources: PaintResources::default(),
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct SvgRenderOptions {
    pub include_debug: bool,
    pub embed_fonts: bool,
    pub viewport_bounds: Option<RectPx>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum PdfTextMode {
    #[default]
    EmbeddedSubset,
    TextAsPaths,
}

#[derive(Debug, Clone)]
pub struct PdfRenderOptions {
    pub compress_streams: bool,
    pub text_as_paths: bool,
    pub text_mode: PdfTextMode,
    pub title: Option<String>,
    pub author: Option<String>,
}

impl Default for PdfRenderOptions {
    fn default() -> Self {
        Self {
            compress_streams: true,
            text_as_paths: false,
            text_mode: PdfTextMode::EmbeddedSubset,
            title: None,
            author: None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct SemanticHtmlOptions {
    pub lang: String,
    pub embed_styles: bool,
    pub embed_images_base64: bool,
    pub include_metadata: bool,
    pub include_toc: bool,
    pub render_equations_svg: bool,
    pub render_charts_svg: bool,
}

impl Default for SemanticHtmlOptions {
    fn default() -> Self {
        Self {
            lang: "ko".to_string(),
            embed_styles: true,
            embed_images_base64: false,
            include_metadata: true,
            include_toc: false,
            render_equations_svg: true,
            render_charts_svg: false,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum FontCategory {
    CjkSerif,
    CjkSans,
    LatinSerif,
    LatinSans,
    Monospace,
}

#[derive(Default)]
struct SharedFontDbInner {
    by_family: HashMap<(String, bool, bool), Arc<Vec<u8>>>,
    by_category: HashMap<(FontCategory, bool, bool), Arc<Vec<u8>>>,
}

/// Thread-safe isolated host font store (never probes OS filesystem implicitly).
#[derive(Clone, Default)]
pub struct SharedFontDb {
    inner: Arc<RwLock<SharedFontDbInner>>,
}

impl SharedFontDb {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn register_font_bytes(
        &self,
        family: &str,
        bold: bool,
        italic: bool,
        bytes: Vec<u8>,
    ) -> bool {
        if bytes.len() < 12 {
            return false;
        }
        let key = (family.trim().to_ascii_lowercase(), bold, italic);
        let mut guard = self
            .inner
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        guard.by_family.insert(key, Arc::new(bytes));
        true
    }

    pub fn register_category_bytes(
        &self,
        category: FontCategory,
        bold: bool,
        italic: bool,
        bytes: Vec<u8>,
        _priority: u8,
    ) -> bool {
        if bytes.len() < 12 {
            return false;
        }
        let mut guard = self
            .inner
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        guard
            .by_category
            .insert((category, bold, italic), Arc::new(bytes));
        true
    }

    pub fn lookup_family(&self, family: &str, bold: bool, italic: bool) -> Option<Arc<Vec<u8>>> {
        let key = (family.trim().to_ascii_lowercase(), bold, italic);
        let guard = self
            .inner
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        guard.by_family.get(&key).cloned()
    }

    pub fn lookup_category(
        &self,
        category: FontCategory,
        bold: bool,
        italic: bool,
    ) -> Option<Arc<Vec<u8>>> {
        let guard = self
            .inner
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        guard.by_category.get(&(category, bold, italic)).cloned()
    }

    pub fn first_font_bytes(&self) -> Option<Arc<Vec<u8>>> {
        let guard = self
            .inner
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        guard
            .by_family
            .values()
            .next()
            .or_else(|| guard.by_category.values().next())
            .cloned()
    }
}

/// Isolated font environment passed into layout and PDF export.
#[derive(Clone, Default)]
pub struct FontEnvironment {
    pub shared_db: Option<SharedFontDb>,
    pub substitutions: HashMap<String, String>,
}

impl FontEnvironment {
    pub fn isolated() -> Self {
        Self::default()
    }

    pub fn with_shared_font_db(mut self, db: SharedFontDb) -> Self {
        self.shared_db = Some(db);
        self
    }

    pub fn add_substitution(&mut self, from: &str, to: &str) {
        self.substitutions
            .insert(from.trim().to_ascii_lowercase(), to.trim().to_string());
    }

    /// Resolves font bytes for `family` (following substitution aliases up to 8 hops) and returns
    /// `(backing_bytes, face_index, needs_synthetic_bold)`.
    pub fn resolve_font_bytes(
        &self,
        family: &str,
        bold: bool,
        italic: bool,
    ) -> Option<(Arc<Vec<u8>>, u32, bool)> {
        let db = self.shared_db.as_ref()?;
        let mut current = family.trim().to_string();
        for _ in 0..8 {
            let key = current.to_ascii_lowercase();
            let Some(next) = self.substitutions.get(&key) else {
                break;
            };
            if next.eq_ignore_ascii_case(&current) {
                break;
            }
            current = next.clone();
        }
        if let Some(bytes) = db.lookup_family(&current, bold, italic) {
            return Some((bytes, 0, false));
        }
        if bold || italic {
            if let Some(bytes) = db.lookup_family(&current, false, false) {
                return Some((bytes, 0, bold));
            }
        }
        let lower = current.to_ascii_lowercase();
        let cat = if lower.contains("mono") || lower.contains("code") || lower.contains("courier") {
            FontCategory::Monospace
        } else if lower.contains("sans")
            || lower.contains("gothic")
            || lower.contains("고딕")
            || lower.contains("돋움")
            || lower.contains("굴림")
        {
            FontCategory::CjkSans
        } else {
            FontCategory::CjkSerif
        };
        db.lookup_category(cat, bold, italic)
            .map(|b| (b, 0, false))
            .or_else(|| db.lookup_category(cat, false, false).map(|b| (b, 0, bold)))
            .or_else(|| db.first_font_bytes().map(|b| (b, 0, bold)))
    }
}
