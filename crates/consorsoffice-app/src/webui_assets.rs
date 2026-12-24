//! Embedded static WebUI assets served by `--serve` (`http_server.rs`).
//! A unit test verifies every `./*.js`, `./*.css`, and `./*.svg` referenced in `ui/index.html`
//! resolves through [`static_asset`] so `--serve` never drifts from `ui/index.html`.

const HTML_CT: &str = "text/html; charset=utf-8";
const CSS_CT: &str = "text/css; charset=utf-8";
const JS_CT: &str = "application/javascript; charset=utf-8";
const SVG_CT: &str = "image/svg+xml; charset=utf-8";
const WOFF2_CT: &str = "font/woff2";

const INDEX_HTML: &str = include_str!("../ui/index.html");
const FRAME_PROBE_HTML: &str = include_str!("../ui/frame-probe.html");
/// The equation page of the word processor window (PD-405), shown in a sandboxed frame under a policy of its own.
const MATH_EDITOR_HTML: &str = include_str!("../ui/math-editor.html");
const FAVICON_SVG: &str = include_str!("../ui/favicon.svg");

include!(concat!(env!("OUT_DIR"), "/webui_assets_tables.rs"));

fn special_etag(bytes: &str, slot: &'static std::sync::OnceLock<String>) -> &'static str {
    slot.get_or_init(|| crate::asset_etag::sha256_hex(bytes.as_bytes()))
        .as_str()
}

static INDEX_HTML_ETAG: std::sync::OnceLock<String> = std::sync::OnceLock::new();
static FRAME_PROBE_HTML_ETAG: std::sync::OnceLock<String> = std::sync::OnceLock::new();
static MATH_EDITOR_HTML_ETAG: std::sync::OnceLock<String> = std::sync::OnceLock::new();
static FAVICON_SVG_ETAG: std::sync::OnceLock<String> = std::sync::OnceLock::new();

/// Resolves a loopback `GET` route (`/` or `/filename.ext`) to `(content_type, etag, body)`.
pub(crate) fn static_asset(route: &str) -> Option<(&'static str, &'static str, &'static str)> {
    match route {
        "/" | "/index.html" => {
            return Some((
                HTML_CT,
                special_etag(INDEX_HTML, &INDEX_HTML_ETAG),
                INDEX_HTML,
            ))
        }
        "/frame-probe.html" => {
            return Some((
                HTML_CT,
                special_etag(FRAME_PROBE_HTML, &FRAME_PROBE_HTML_ETAG),
                FRAME_PROBE_HTML,
            ))
        }
        "/math-editor.html" => {
            return Some((
                HTML_CT,
                special_etag(MATH_EDITOR_HTML, &MATH_EDITOR_HTML_ETAG),
                MATH_EDITOR_HTML,
            ))
        }
        "/favicon.ico" | "/favicon.svg" => {
            return Some((
                SVG_CT,
                special_etag(FAVICON_SVG, &FAVICON_SVG_ETAG),
                FAVICON_SVG,
            ))
        }
        _ => {}
    }
    if let Ok(idx) = CSS_ASSETS.binary_search_by_key(&route, |&(p, _, _, _)| p) {
        let (_, ct, etag, body) = CSS_ASSETS[idx];
        return Some((ct, etag, body));
    }
    if let Ok(idx) = JS_ASSETS.binary_search_by_key(&route, |&(p, _, _, _)| p) {
        let (_, ct, etag, body) = JS_ASSETS[idx];
        return Some((ct, etag, body));
    }
    None
}

/// Resolves a loopback `GET` route for an embedded binary asset (such as bundled equation WOFF2 fonts).
pub(crate) fn static_binary_asset(
    route: &str,
) -> Option<(&'static str, &'static str, &'static [u8])> {
    let idx = BINARY_ASSETS
        .binary_search_by_key(&route, |&(p, _, _, _)| p)
        .ok()?;
    let (_, ct, etag, body) = BINARY_ASSETS[idx];
    Some((ct, etag, body))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn collect_ui_assets(dir: &std::path::Path, base: &std::path::Path, out: &mut Vec<String>) {
        let mut entries: Vec<_> = std::fs::read_dir(dir)
            .unwrap()
            .filter_map(Result::ok)
            .collect();
        entries.sort_by_key(std::fs::DirEntry::file_name);
        for entry in entries {
            let path = entry.path();
            if path.is_dir() {
                if entry.file_name() == "hwp-studio" {
                    continue;
                }
                collect_ui_assets(&path, base, out);
            } else {
                let rel = path
                    .strip_prefix(base)
                    .unwrap()
                    .to_string_lossy()
                    .replace('\\', "/");
                out.push(rel);
            }
        }
    }

    #[test]
    fn generated_tables_cover_every_ui_asset_in_sorted_order() {
        let ui = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("ui");
        let mut files = Vec::new();
        collect_ui_assets(&ui, &ui, &mut files);
        files.sort();
        let routes = |ext: &str| -> Vec<String> {
            files
                .iter()
                .filter(|file| file.ends_with(ext))
                .map(|file| format!("/{file}"))
                .collect()
        };
        let css: Vec<String> = CSS_ASSETS
            .iter()
            .map(|&(p, _, _, _)| p.to_string())
            .collect();
        let js: Vec<String> = JS_ASSETS
            .iter()
            .map(|&(p, _, _, _)| p.to_string())
            .collect();
        let binary: Vec<String> = BINARY_ASSETS
            .iter()
            .map(|&(p, _, _, _)| p.to_string())
            .collect();
        assert_eq!(css, routes(".css"));
        assert_eq!(js, routes(".js"));
        assert_eq!(binary, routes(".woff2"));
    }

    #[test]
    fn asset_tables_are_strictly_sorted_for_binary_search() {
        for pair in CSS_ASSETS.windows(2) {
            assert!(
                pair[0].0 < pair[1].0,
                "CSS_ASSETS out of order: {} >= {}",
                pair[0].0,
                pair[1].0
            );
        }
        for pair in JS_ASSETS.windows(2) {
            assert!(
                pair[0].0 < pair[1].0,
                "JS_ASSETS out of order: {} >= {}",
                pair[0].0,
                pair[1].0
            );
        }
        for pair in BINARY_ASSETS.windows(2) {
            assert!(
                pair[0].0 < pair[1].0,
                "BINARY_ASSETS out of order: {} >= {}",
                pair[0].0,
                pair[1].0
            );
        }
    }

    #[test]
    fn bundled_equation_katex_woff2_fonts_are_served_as_binary() {
        assert_eq!(BINARY_ASSETS.len(), 20);
        for &(route, expected_ct, expected_etag, expected_bytes) in BINARY_ASSETS {
            let (ct, etag, bytes) = static_binary_asset(route).expect("font route is served");
            assert_eq!(ct, WOFF2_CT);
            assert_eq!(ct, expected_ct);
            assert_eq!(etag, expected_etag);
            assert_eq!(etag.len(), 64);
            assert_eq!(bytes.len(), expected_bytes.len());
            assert!(
                bytes.starts_with(b"wOF2"),
                "{route}: must be a valid WOFF2 binary"
            );
            assert!(static_asset(route).is_none());
        }
        assert!(static_binary_asset("/vendor/mathlive/PROVENANCE.json").is_none());
        assert!(static_binary_asset("/vendor/mathlive/LICENSE.txt").is_none());
        assert!(static_binary_asset("/vendor/mathlive/fonts/../PROVENANCE.json").is_none());
    }

    /// The equation dialog opens `math-editor.html` in a frame when it is first used (PD-405), and that page loads the vendored
    /// script by name. None of them is a `src` of `index.html`, so this test is what keeps `--serve` serving them. The size is
    /// the pinned one of `PROVENANCE.json`. The page has no inline script and no inline style (its policy allows the latter only
    /// for the library's own style sheet).
    #[test]
    fn the_equation_page_and_the_vendored_script_are_served() {
        let (content_type, etag, body) =
            static_asset("/vendor/mathlive/mathlive.min.js").expect("the script is served");
        assert_eq!(content_type, JS_CT);
        assert_eq!(etag.len(), 64);
        assert_eq!(body.len(), 847_547);
        assert!(static_asset("/vendor/mathlive/PROVENANCE.json").is_none());
        let (content_type, _etag, page) =
            static_asset("/math-editor.html").expect("the page is served");
        assert_eq!(content_type, HTML_CT);
        for referenced in [
            "./vendor/mathlive/mathlive.min.js",
            "./math-editor.js",
            "./math-editor.css",
        ] {
            assert!(page.contains(referenced), "{referenced}");
            assert!(static_asset(&referenced[1..]).is_some(), "{referenced}");
        }
        assert!(
            !page.contains("<style") && !page.contains(" style=") && !page.contains("<script>")
        );
    }

    #[test]
    fn the_vendored_solid_runtime_and_bridge_are_served() {
        let (content_type, etag, body) =
            static_asset("/vendor/solid-js/solid.js").expect("solid runtime is served");
        assert_eq!(content_type, JS_CT);
        assert_eq!(etag.len(), 64);
        assert_eq!(body.len(), 53_706);
        assert!(static_asset("/vendor/solid-js/PROVENANCE.json").is_none());
        assert!(static_asset("/vendor/solid-js/LICENSE.txt").is_none());
        let (boot_ct, _boot_etag, boot_body) =
            static_asset("/solid-boot.js").expect("solid-boot.js is served");
        assert_eq!(boot_ct, JS_CT);
        assert!(boot_body.contains("./vendor/solid-js/solid.js"));
        let (island_ct, _island_etag, _) =
            static_asset("/solid-island.js").expect("solid-island.js is served");
        assert_eq!(island_ct, JS_CT);
    }

    #[test]
    fn every_asset_referenced_by_index_html_is_served() {
        for needle in ["src=\"./", "href=\"./"] {
            let mut rest = INDEX_HTML;
            while let Some(pos) = rest.find(needle) {
                rest = &rest[pos + needle.len()..];
                let Some(end) = rest.find('"') else {
                    break;
                };
                let rel = &rest[..end];
                if rel.starts_with("hwp-studio/") {
                    continue;
                }
                let route = format!("/{rel}");
                assert!(
                    static_asset(&route).is_some(),
                    "ui/index.html references '{route}' which webui_assets::static_asset does not serve"
                );
            }
        }
    }
}
