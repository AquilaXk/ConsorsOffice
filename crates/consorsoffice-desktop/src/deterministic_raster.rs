//! Deterministic bundled-font SVG rasterizer for `render_engine_page` (PD-262).
//!
//! Renders validated `PageLayerTree` SVGs strictly using the in-memory bundled OFL fonts
//! (`NotoSansKR` / `NotoSerifKR` regular and bold from `pdf_font_face.rs`), never probing host OS
//! font directories or system fonts (`0` `Source::File` / `Source::SharedFile` entries).

use std::fmt::Write as _;
use std::sync::{Arc, OnceLock};

use consorsoffice_app::EngineRasterizedPage;
use consorsoffice_formats::paint_ir::{
    MAX_RENDER_DIM_PX, MAX_RENDER_DPI, MAX_RENDER_PIXELS, MAX_SVG_PAGE_BYTES, MIN_RENDER_DPI,
};
use consorsoffice_formats::XmlSanitizer;
use sha2::{Digest, Sha256};
use usvg::fontdb::{Database, ID};

use crate::pdf_export::{image_href_resolver, NestedSvgBudget};
use crate::pdf_font_face;
use crate::pdf_fonts::set_generic_families;
use crate::raster_budget::RasterBudget;

/// Bundled-only font database and exact face handles for deterministic O(1) font resolution.
struct DeterministicFontBundle {
    db: Arc<Database>,
    sans_regular: Option<ID>,
    sans_bold: Option<ID>,
    serif_regular: Option<ID>,
    serif_bold: Option<ID>,
}

static DETERMINISTIC_BUNDLE: OnceLock<DeterministicFontBundle> = OnceLock::new();

fn load_single_bundled_source(
    db: &mut Database,
    source: Option<usvg::fontdb::Source>,
) -> Option<ID> {
    let source = source?;
    let before = db.len();
    db.load_font_source(source);
    db.faces().nth(before).map(|face| face.id)
}

fn build_deterministic_bundle() -> DeterministicFontBundle {
    let mut db = Database::new();
    let sans_regular = load_single_bundled_source(&mut db, pdf_font_face::source());
    let sans_bold = load_single_bundled_source(&mut db, pdf_font_face::bold_source());
    let serif_regular = load_single_bundled_source(&mut db, pdf_font_face::serif_source());
    let serif_bold = load_single_bundled_source(&mut db, pdf_font_face::serif_bold_source());
    set_generic_families(&mut db);
    DeterministicFontBundle {
        db: Arc::new(db),
        sans_regular,
        sans_bold,
        serif_regular,
        serif_bold,
    }
}

fn deterministic_bundle() -> &'static DeterministicFontBundle {
    DETERMINISTIC_BUNDLE.get_or_init(build_deterministic_bundle)
}

/// Returns the process-wide deterministic bundled-only font database (`Source::Binary` faces only,
/// zero host OS font scans).
pub fn deterministic_bundled_font_db() -> Arc<Database> {
    Arc::clone(&deterministic_bundle().db)
}

fn trim_family_name(raw: &str) -> &str {
    raw.trim().trim_matches(|c| c == '\'' || c == '"').trim()
}

fn is_serif_family_name(name: &str) -> bool {
    let stripped = trim_family_name(name);
    if stripped.is_empty() {
        return false;
    }
    const SERIF_FAMILIES: &[&str] = &[
        "noto serif kr",
        "noto serif kr extralight",
        "noto serif",
        "noto serif jp",
        "noto serif sc",
        "caladea",
        "liberation serif",
        "times new roman",
        "times",
        "georgia",
        "cambria",
        "garamond",
        "batang",
        "batangche",
        "gungsuh",
        "gungsuhche",
        "hcr batang",
        "applemyungjo",
        "nanummyeongjo",
        "nanum myeongjo",
        "unbatang",
        "baekmuk batang",
        "hymyeongjo-extra",
        "hy신명조",
        "함초롬바탕",
        "바탕",
        "바탕체",
        "명조",
        "신명조",
        "휴먼명조",
        "한양신명조",
        "궁서",
        "궁서체",
        "새바탕",
    ];
    SERIF_FAMILIES
        .iter()
        .any(|candidate| stripped.eq_ignore_ascii_case(candidate))
}

fn is_sans_family_name(name: &str) -> bool {
    let stripped = trim_family_name(name);
    if stripped.is_empty() {
        return false;
    }
    const SANS_FAMILIES: &[&str] = &[
        "noto sans kr",
        "noto sans",
        "noto sans jp",
        "noto sans sc",
        "carlito",
        "liberation sans",
        "liberation mono",
        "malgun gothic",
        "맑은 고딕",
        "calibri",
        "arial",
        "helvetica",
        "consolas",
        "courier new",
        "함초롬돋움",
        "굴림",
        "굴림체",
        "돋움",
        "돋움체",
        "apple sd gothic neo",
        "nanumgothic",
        "nanum gothic",
    ];
    SANS_FAMILIES
        .iter()
        .any(|candidate| stripped.eq_ignore_ascii_case(candidate))
}

fn is_serif_request(font: &usvg::Font) -> bool {
    for family in font.families() {
        match family {
            usvg::FontFamily::Serif => return true,
            usvg::FontFamily::SansSerif
            | usvg::FontFamily::Monospace
            | usvg::FontFamily::Cursive
            | usvg::FontFamily::Fantasy => return false,
            usvg::FontFamily::Named(name) => {
                if is_serif_family_name(name) {
                    return true;
                }
                if is_sans_family_name(name) {
                    return false;
                }
            }
        }
    }
    false
}

fn select_bundled_face(
    font: &usvg::Font,
    db: &Database,
    sans_regular: Option<ID>,
    sans_bold: Option<ID>,
    serif_regular: Option<ID>,
    serif_bold: Option<ID>,
) -> Option<ID> {
    let want_bold = font.weight() >= 600;
    let chosen = if is_serif_request(font) {
        if want_bold {
            serif_bold.or(serif_regular).or(sans_bold).or(sans_regular)
        } else {
            serif_regular.or(serif_bold).or(sans_regular).or(sans_bold)
        }
    } else if want_bold {
        sans_bold.or(sans_regular).or(serif_bold).or(serif_regular)
    } else {
        sans_regular.or(sans_bold).or(serif_regular).or(serif_bold)
    };
    chosen.or_else(|| db.faces().next().map(|face| face.id))
}

fn face_has_char(db: &Database, id: ID, c: char) -> bool {
    db.with_face_data(id, |data, face_index| {
        ttf_parser::Face::parse(data, face_index)
            .ok()
            .and_then(|face| face.glyph_index(c))
            .is_some()
    })
    .unwrap_or(false)
}

fn select_bundled_fallback(c: char, used: &[ID], db: &Database) -> Option<ID> {
    for face in db.faces() {
        if !used.contains(&face.id) && face_has_char(db, face.id, c) {
            return Some(face.id);
        }
    }
    None
}

fn deterministic_parse_options(bundle: &DeterministicFontBundle) -> usvg::Options<'static> {
    let sans_regular = bundle.sans_regular;
    let sans_bold = bundle.sans_bold;
    let serif_regular = bundle.serif_regular;
    let serif_bold = bundle.serif_bold;
    let mut options = usvg::Options {
        fontdb: deterministic_bundled_font_db(),
        font_family: "Noto Sans KR".to_string(),
        ..usvg::Options::default()
    };
    options.font_resolver.select_font = Box::new(move |font, db| {
        select_bundled_face(font, db, sans_regular, sans_bold, serif_regular, serif_bold)
    });
    options.font_resolver.select_fallback =
        Box::new(|c, used, db| select_bundled_fallback(c, used, db));
    options.image_href_resolver = image_href_resolver(
        Arc::new(RasterBudget::for_page()),
        Arc::new(NestedSvgBudget::new()),
    );
    options
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for byte in digest {
        let _ = write!(out, "{byte:02x}");
    }
    out
}

/// Validates and rasterizes a deterministic page SVG using only the bundled OFL fonts.
///
/// Enforces PD-262 Fail-Closed limits (`MAX_SVG_PAGE_BYTES`, `XmlSanitizer::validate_safe_xml`,
/// `svg_budget::check_svg_structure`, `dpi` in `1.0..=300.0`, pixel sides in `1..=4096`, pixel
/// count `<= 16_777_216`, and `RasterBudget::for_page()`).
pub fn rasterize_deterministic_svg(
    svg: &str,
    width_pt: f64,
    height_pt: f64,
    dpi: f64,
) -> Result<EngineRasterizedPage, String> {
    if svg.is_empty() {
        return Err("래스터화할 SVG가 비어 있습니다.".to_string());
    }
    if svg.len() > MAX_SVG_PAGE_BYTES {
        return Err(format!(
            "SVG 크기({} bytes)가 허용 상한({MAX_SVG_PAGE_BYTES} bytes)을 초과했습니다.",
            svg.len()
        ));
    }
    if !width_pt.is_finite() || !height_pt.is_finite() || width_pt <= 0.0 || height_pt <= 0.0 {
        return Err(format!(
            "페이지 크기({width_pt}x{height_pt} pt)가 유효하지 않습니다."
        ));
    }
    if !dpi.is_finite() || !(MIN_RENDER_DPI..=MAX_RENDER_DPI).contains(&dpi) {
        return Err(format!(
            "렌더링 DPI({dpi})가 허용 범위({MIN_RENDER_DPI}..={MAX_RENDER_DPI})를 벗어났습니다."
        ));
    }
    let raw_w = (width_pt * dpi / 72.0).round();
    let raw_h = (height_pt * dpi / 72.0).round();
    if !raw_w.is_finite()
        || !raw_h.is_finite()
        || raw_w < 1.0
        || raw_h < 1.0
        || raw_w > f64::from(MAX_RENDER_DIM_PX)
        || raw_h > f64::from(MAX_RENDER_DIM_PX)
    {
        return Err(format!(
            "출력 해상도({raw_w}x{raw_h} px)가 허용 범위(1..={MAX_RENDER_DIM_PX})를 벗어났습니다."
        ));
    }
    let width_px = raw_w as u32;
    let height_px = raw_h as u32;
    let pixels = u64::from(width_px).saturating_mul(u64::from(height_px));
    if pixels == 0 || pixels > MAX_RENDER_PIXELS {
        return Err(format!(
            "출력 픽셀 수({pixels})가 보안 상한({MAX_RENDER_PIXELS})을 초과했습니다."
        ));
    }

    XmlSanitizer::validate_safe_xml(svg)
        .map_err(|e| format!("SVG XML 보안 검사에 실패했습니다: {e}"))?;
    crate::svg_budget::check_svg_structure(svg)
        .map_err(|e| format!("SVG 구조 보안 검사에 실패했습니다: {e}"))?;

    let bundle = deterministic_bundle();
    let options = deterministic_parse_options(bundle);
    let tree =
        usvg::Tree::from_str(svg, &options).map_err(|e| format!("SVG 파싱에 실패했습니다: {e}"))?;
    let (svg_w, svg_h) = (tree.size().width(), tree.size().height());
    if !(svg_w.is_finite() && svg_h.is_finite() && svg_w > 0.0 && svg_h > 0.0) {
        return Err("SVG 뷰박스 크기가 유효하지 않습니다.".to_string());
    }

    let mut pixmap = tiny_skia::Pixmap::new(width_px, height_px)
        .ok_or_else(|| "래스터 픽스맵 할당에 실패했습니다.".to_string())?;
    pixmap.fill(tiny_skia::Color::WHITE);
    resvg::render(
        &tree,
        tiny_skia::Transform::from_scale(width_px as f32 / svg_w, height_px as f32 / svg_h),
        &mut pixmap.as_mut(),
    );

    let pixel_sha256 = sha256_hex(pixmap.data());
    let png_bytes = pixmap
        .encode_png()
        .map_err(|e| format!("PNG 인코딩에 실패했습니다: {e}"))?;
    let png_sha256 = sha256_hex(&png_bytes);

    Ok(EngineRasterizedPage {
        png_bytes,
        width_px,
        height_px,
        pixel_sha256,
        png_sha256,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;
    use usvg::fontdb::Source;

    fn ensure_bundled_fonts_registered() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../assets/fonts");
        let sans =
            std::fs::read(root.join("NotoSansKR-Regular.woff2")).expect("NotoSansKR-Regular.woff2");
        let sans_bold =
            std::fs::read(root.join("NotoSansKR-Bold.woff2")).expect("NotoSansKR-Bold.woff2");
        let serif = std::fs::read(root.join("NotoSerifKR-Regular.woff2"))
            .expect("NotoSerifKR-Regular.woff2");
        let serif_bold =
            std::fs::read(root.join("NotoSerifKR-Bold.woff2")).expect("NotoSerifKR-Bold.woff2");
        pdf_font_face::register(&sans).expect("register sans");
        pdf_font_face::register_bold(&sans_bold).expect("register sans bold");
        pdf_font_face::register_serif(&serif).expect("register serif");
        pdf_font_face::register_serif_bold(&serif_bold).expect("register serif bold");
    }

    #[test]
    fn deterministic_bundled_font_db_contains_only_in_memory_binary_faces_and_zero_os_files() {
        ensure_bundled_fonts_registered();
        let db = deterministic_bundled_font_db();
        assert!(
            db.len() >= 4,
            "expected at least 4 bundled faces, got {}",
            db.len()
        );
        let mut os_file_faces = 0usize;
        let mut binary_faces = 0usize;
        for face in db.faces() {
            match &face.source {
                Source::Binary(_) => binary_faces += 1,
                Source::File(_) | Source::SharedFile(..) => os_file_faces += 1,
            }
        }
        assert_eq!(os_file_faces, 0, "OS font files must never be loaded");
        assert_eq!(binary_faces, db.len());
    }

    #[test]
    fn deterministic_svg_rasterization_is_bit_identical_and_draws_real_glyphs() {
        ensure_bundled_fonts_registered();
        let svg = concat!(
            r##"<svg xmlns="http://www.w3.org/2000/svg" width="360.00pt" height="140.00pt" viewBox="0.00 0.00 360.00 140.00">"##,
            r##"<rect x="0.00" y="0.00" width="360.00" height="140.00" fill="#ffffff"/>"##,
            r##"<text x="16.00" y="48.00" font-family="맑은 고딕" font-size="22.00" font-weight="700" fill="#111827">한글 보고서 · 2027 ABC</text>"##,
            r##"<text x="16.00" y="96.00" font-family="함초롬바탕" font-size="18.00" font-weight="400" fill="#1e293b">바탕체 테스트 · 12345</text>"##,
            r##"</svg>"##,
        );

        let first = rasterize_deterministic_svg(svg, 360.0, 140.0, 96.0).expect("first raster");
        let second = rasterize_deterministic_svg(svg, 360.0, 140.0, 96.0).expect("second raster");

        assert_eq!(first.width_px, 480);
        assert_eq!(first.height_px, 187);
        assert_eq!(first.pixel_sha256, second.pixel_sha256);
        assert_eq!(first.png_sha256, second.png_sha256);
        assert_eq!(first.png_bytes, second.png_bytes);
        assert_eq!(first.pixel_sha256.len(), 64);
        assert_eq!(first.png_sha256.len(), 64);
        assert!(first.png_bytes.starts_with(b"\x89PNG\r\n\x1a\n"));

        // Verify real non-white glyph pixels were rendered onto the white canvas.
        let decoded = image::load_from_memory(&first.png_bytes)
            .expect("valid PNG")
            .to_rgba8();
        let ink_pixels = decoded
            .pixels()
            .filter(|p| p[0] < 240 || p[1] < 240 || p[2] < 240)
            .count();
        assert!(
            ink_pixels > 500,
            "expected substantial real glyph ink pixels, got {ink_pixels}"
        );
    }

    #[test]
    fn deterministic_rasterizer_rejects_hostile_inputs_fail_closed() {
        ensure_bundled_fonts_registered();
        let ok_svg = r##"<svg xmlns="http://www.w3.org/2000/svg" width="100pt" height="100pt" viewBox="0 0 100 100"><rect width="100" height="100" fill="#ffffff"/></svg>"##;

        // Invalid DPI values.
        for bad_dpi in [0.0, -72.0, 0.5, 300.1, 999.0, f64::NAN, f64::INFINITY] {
            assert!(
                rasterize_deterministic_svg(ok_svg, 100.0, 100.0, bad_dpi).is_err(),
                "must reject dpi={bad_dpi}"
            );
        }

        // Dimensions exceeding 4096 px or non-positive.
        assert!(rasterize_deterministic_svg(ok_svg, 4000.0, 100.0, 96.0).is_err());
        assert!(rasterize_deterministic_svg(ok_svg, 100.0, 4000.0, 96.0).is_err());
        assert!(rasterize_deterministic_svg(ok_svg, 0.0, 100.0, 96.0).is_err());
        assert!(rasterize_deterministic_svg(ok_svg, -10.0, 100.0, 96.0).is_err());

        // Empty, malformed, and XXE SVG inputs.
        assert!(rasterize_deterministic_svg("", 100.0, 100.0, 96.0).is_err());
        assert!(rasterize_deterministic_svg("<svg><unclosed>", 100.0, 100.0, 96.0).is_err());
        let xxe_svg = r#"<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><svg xmlns="http://www.w3.org/2000/svg" width="100pt" height="100pt"><text>&xxe;</text></svg>"#;
        assert!(rasterize_deterministic_svg(xxe_svg, 100.0, 100.0, 96.0).is_err());
    }
}
