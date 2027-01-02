//! 3-tier font resolution and metric-compatible fallback layer.
//!
//! Pure-Rust resolution policy designed to integrate with `parley`/`fontique` (Steps 6-7) and
//! `hayro` (Step 4) with zero filesystem probing inside this crate:
//! 1. **Tier 1 (`OsInstalled`)**: Exact family match in the caller-supplied [`InstalledFontProvider`].
//! 2. **Tier 2 (`MetricCompatible`)**: Static metric-compatible Latin/CJK fallback table with
//!    horizontal advance compensation (`width_scale`).
//! 3. **Tier 3 (`GenericFallback`)**: Script-aware generic fallback with user warning badge.
//!
//! Whenever a non-exact substitution occurs (Tier 2 or Tier 3), a [`FontSubstitutionBadge`] event
//! is attached to [`ResolvedFont::badge`].

mod table;

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

pub use table::{
    generic_fallbacks_for_script, infer_script, lookup_metric_fallbacks, FontScript,
    MetricFallbackCandidate, DEFAULT_BUNDLED_FAMILIES,
};

/// Maximum UTF-8 byte length accepted for a requested font family name.
pub const MAX_FONT_FAMILY_BYTES: usize = 128;

/// Which tier satisfied a font resolution request.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FontResolutionTier {
    /// Tier 1: Exact family matched in the host OS installed font set.
    OsInstalled,
    /// Tier 2: Substituted using a metric-compatible bundled or OS family.
    MetricCompatible,
    /// Tier 3: Substituted using a generic script fallback family.
    GenericFallback,
}

/// Policy controlling whether host OS installed fonts participate in resolution.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FontResolutionMode {
    /// Standard 3-tier resolution (`OsInstalled` -> `MetricCompatible` -> `GenericFallback`).
    #[default]
    StandardThreeTier,
    /// Cross-OS deterministic mode: never queries host OS installed fonts and resolves strictly
    /// against the bundled OFL font set ([`DEFAULT_BUNDLED_FAMILIES`]) with static metric-compatible
    /// `width_scale` factors so Windows, Linux, and macOS produce identical metrics and line breaks.
    DeterministicBundledOnly,
}

/// Substitution event emitted whenever a requested family does not resolve to an exact OS match.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FontSubstitutionBadge {
    pub requested: String,
    pub resolved: String,
    pub tier: FontResolutionTier,
    pub width_scale: f32,
    pub warn_user: bool,
}

/// Complete outcome of resolving one font family request.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ResolvedFont {
    pub requested: String,
    pub resolved: String,
    pub tier: FontResolutionTier,
    pub width_scale: f32,
    pub badge: Option<FontSubstitutionBadge>,
}

/// Host OS installed font lookup abstraction (implemented by callers or `fontique` adapters).
pub trait InstalledFontProvider {
    /// Returns the canonical installed family name if `normalized_family` (trimmed, collapsed
    /// whitespace, lowercased) is installed on the host OS.
    fn find_installed(&self, normalized_family: &str) -> Option<&str>;
}

/// In-memory O(1) lookup set of installed or bundled font family names.
#[derive(Debug, Clone, Default)]
pub struct InstalledFontSet {
    families: HashMap<String, String>,
}

impl InstalledFontSet {
    /// Creates an empty font family set.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Builds a set from an iterator of family names, ignoring invalid/hostile entries.
    #[must_use]
    pub fn from_families<I, S>(families: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: AsRef<str>,
    {
        let mut set = Self::new();
        for family in families {
            set.insert(family.as_ref());
        }
        set
    }

    /// Returns the default ConsorsOffice bundled metric-compatible font family set.
    #[must_use]
    pub fn default_bundled() -> Self {
        Self::from_families(DEFAULT_BUNDLED_FAMILIES.iter().copied())
    }

    /// Inserts `family` if it passes [`normalize_font_family`] validation.
    pub fn insert(&mut self, family: &str) -> bool {
        let Some(canonical) = clean_canonical_family(family) else {
            return false;
        };
        let key = canonical.to_lowercase();
        self.families.entry(key).or_insert(canonical);
        true
    }

    /// Returns `true` if `normalized_family` is present.
    #[must_use]
    pub fn contains_normalized(&self, normalized_family: &str) -> bool {
        self.families.contains_key(normalized_family)
    }

    /// Returns the number of registered families.
    #[must_use]
    pub fn len(&self) -> usize {
        self.families.len()
    }

    /// Returns `true` when no families are registered.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.families.is_empty()
    }
}

impl InstalledFontProvider for InstalledFontSet {
    fn find_installed(&self, normalized_family: &str) -> Option<&str> {
        self.families.get(normalized_family).map(String::as_str)
    }
}

/// Normalizes a raw font family name for lookup:
/// - trims surrounding whitespace and matching single/double quotes,
/// - collapses internal whitespace runs into a single ASCII space,
/// - rejects empty strings, control characters, markup delimiters, and names over
///   [`MAX_FONT_FAMILY_BYTES`],
/// - lowercases for case-insensitive matching while preserving Hangul/CJK code points.
#[must_use]
pub fn normalize_font_family(raw: &str) -> Option<String> {
    clean_canonical_family(raw).map(|canonical| canonical.to_lowercase())
}

fn clean_canonical_family(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let unquoted = trimmed
        .strip_prefix('\'')
        .and_then(|s| s.strip_suffix('\''))
        .or_else(|| trimmed.strip_prefix('"').and_then(|s| s.strip_suffix('"')))
        .map_or(trimmed, str::trim);
    if unquoted.is_empty() || unquoted.len() > MAX_FONT_FAMILY_BYTES {
        return None;
    }

    let mut out = String::with_capacity(unquoted.len());
    let mut prev_ws = false;
    for ch in unquoted.chars() {
        if (ch.is_control() && ch != '\t')
            || matches!(ch, '"' | '\'' | '\\' | ';' | '{' | '}' | '<' | '>' | '`')
        {
            return None;
        }
        if ch == '\t' || ch.is_whitespace() {
            if !prev_ws && !out.is_empty() {
                out.push(' ');
                prev_ws = true;
            }
        } else {
            out.push(ch);
            prev_ws = false;
        }
    }
    if out.ends_with(' ') {
        out.pop();
    }
    if out.is_empty() || out.len() > MAX_FONT_FAMILY_BYTES {
        return None;
    }
    Some(out)
}

/// 3-tier font resolver pairing a caller-supplied OS provider with a bundled font set.
#[derive(Debug, Clone)]
pub struct FontResolver<P: InstalledFontProvider> {
    installed: P,
    bundled: InstalledFontSet,
    mode: FontResolutionMode,
}

impl FontResolver<InstalledFontSet> {
    /// Creates a cross-OS deterministic resolver backed exclusively by [`DEFAULT_BUNDLED_FAMILIES`]
    /// with zero OS font lookups.
    #[must_use]
    pub fn deterministic_bundled() -> Self {
        Self {
            installed: InstalledFontSet::new(),
            bundled: InstalledFontSet::default_bundled(),
            mode: FontResolutionMode::DeterministicBundledOnly,
        }
    }
}

impl<P: InstalledFontProvider> FontResolver<P> {
    /// Creates a resolver with `installed` OS fonts and [`InstalledFontSet::default_bundled`].
    #[must_use]
    pub fn new(installed: P) -> Self {
        Self {
            installed,
            bundled: InstalledFontSet::default_bundled(),
            mode: FontResolutionMode::StandardThreeTier,
        }
    }

    /// Creates a resolver with `installed` OS fonts, [`InstalledFontSet::default_bundled`], and
    /// an explicit [`FontResolutionMode`].
    #[must_use]
    pub fn with_mode(installed: P, mode: FontResolutionMode) -> Self {
        Self {
            installed,
            bundled: InstalledFontSet::default_bundled(),
            mode,
        }
    }

    /// Creates a resolver with explicit `installed` OS fonts and a custom `bundled` font set.
    #[must_use]
    pub fn with_bundled(installed: P, bundled: InstalledFontSet) -> Self {
        Self {
            installed,
            bundled,
            mode: FontResolutionMode::StandardThreeTier,
        }
    }

    /// Creates a resolver with explicit `installed` OS fonts, a custom `bundled` font set, and an
    /// explicit [`FontResolutionMode`].
    #[must_use]
    pub fn with_bundled_and_mode(
        installed: P,
        bundled: InstalledFontSet,
        mode: FontResolutionMode,
    ) -> Self {
        Self {
            installed,
            bundled,
            mode,
        }
    }

    /// Returns the active [`FontResolutionMode`].
    #[must_use]
    pub const fn mode(&self) -> FontResolutionMode {
        self.mode
    }

    /// Resolves `requested` according to the active [`FontResolutionMode`].
    ///
    /// - [`FontResolutionMode::StandardThreeTier`]: Tier 1 (OS exact) -> Tier 2 (metric-compatible)
    ///   -> Tier 3 (script generic fallback).
    /// - [`FontResolutionMode::DeterministicBundledOnly`]: delegates to
    ///   [`Self::resolve_deterministic`], ignoring host OS fonts completely.
    #[must_use]
    pub fn resolve(&self, requested: &str) -> ResolvedFont {
        if self.mode == FontResolutionMode::DeterministicBundledOnly {
            return self.resolve_deterministic(requested);
        }
        let Some(canonical_req) = clean_canonical_family(requested) else {
            let fallback = self.pick_generic_family(FontScript::LatinSans);
            return build_substituted(
                requested.trim().to_string(),
                fallback,
                FontResolutionTier::GenericFallback,
                1.0,
                true,
            );
        };
        let norm = canonical_req.to_lowercase();

        // Tier 1: Exact match in OS installed fonts.
        if let Some(os_exact) = self.installed.find_installed(&norm) {
            return ResolvedFont {
                requested: canonical_req,
                resolved: os_exact.to_string(),
                tier: FontResolutionTier::OsInstalled,
                width_scale: 1.0,
                badge: None,
            };
        }

        // Tier 2: Metric-compatible fallback table (checked in ranked order against OS and bundled).
        if let Some(candidates) = lookup_metric_fallbacks(&norm) {
            for candidate in candidates {
                let cand_norm = candidate.family.to_lowercase();
                if let Some(resolved) = self.find_available(&cand_norm) {
                    return build_substituted(
                        canonical_req,
                        resolved.to_string(),
                        FontResolutionTier::MetricCompatible,
                        candidate.width_scale,
                        !candidate.metric_exact,
                    );
                }
            }
        }

        // Tier 3: Script-aware generic fallback with user warning badge.
        let script = infer_script(&norm);
        let fallback = self.pick_generic_family(script);
        build_substituted(
            canonical_req,
            fallback,
            FontResolutionTier::GenericFallback,
            1.0,
            true,
        )
    }

    /// Resolves `requested` strictly against `self.bundled` and static metric-compatible tables,
    /// never querying `self.installed` (host OS fonts).
    #[must_use]
    pub fn resolve_deterministic(&self, requested: &str) -> ResolvedFont {
        let Some(canonical_req) = clean_canonical_family(requested) else {
            let fallback = self.pick_bundled_generic_family(FontScript::LatinSans);
            return build_substituted(
                requested.trim().to_string(),
                fallback,
                FontResolutionTier::GenericFallback,
                1.0,
                true,
            );
        };
        let norm = canonical_req.to_lowercase();

        // Bundled exact match: canonical bundled OFL family resolves directly at 1.0 scale.
        if let Some(bundled_exact) = self.bundled.find_installed(&norm) {
            return ResolvedFont {
                requested: canonical_req,
                resolved: bundled_exact.to_string(),
                tier: FontResolutionTier::MetricCompatible,
                width_scale: 1.0,
                badge: None,
            };
        }

        // Tier 2 (bundled-only): Metric-compatible fallback table matched strictly against bundled.
        if let Some(candidates) = lookup_metric_fallbacks(&norm) {
            for candidate in candidates {
                let cand_norm = candidate.family.to_lowercase();
                if let Some(resolved) = self.bundled.find_installed(&cand_norm) {
                    return build_substituted(
                        canonical_req,
                        resolved.to_string(),
                        FontResolutionTier::MetricCompatible,
                        candidate.width_scale,
                        !candidate.metric_exact,
                    );
                }
            }
        }

        // Tier 3 (bundled-only): Script-aware generic fallback restricted to bundled families.
        let script = infer_script(&norm);
        let fallback = self.pick_bundled_generic_family(script);
        build_substituted(
            canonical_req,
            fallback,
            FontResolutionTier::GenericFallback,
            1.0,
            true,
        )
    }

    /// Resolves `requested` and appends its [`FontSubstitutionBadge`] to `badges` when a
    /// non-exact substitution occurs (deduplicated by `(requested, resolved, tier)`).
    pub fn resolve_and_record(
        &self,
        requested: &str,
        badges: &mut Vec<FontSubstitutionBadge>,
    ) -> ResolvedFont {
        let resolved = self.resolve(requested);
        if let Some(ref badge) = resolved.badge {
            let already_recorded = badges.iter().any(|existing| {
                existing.requested == badge.requested
                    && existing.resolved == badge.resolved
                    && existing.tier == badge.tier
            });
            if !already_recorded {
                badges.push(badge.clone());
            }
        }
        resolved
    }

    fn find_available(&self, normalized_family: &str) -> Option<&str> {
        self.installed
            .find_installed(normalized_family)
            .or_else(|| self.bundled.find_installed(normalized_family))
    }

    fn pick_generic_family(&self, script: FontScript) -> String {
        let candidates = generic_fallbacks_for_script(script);
        for &candidate in candidates {
            let cand_norm = candidate.to_lowercase();
            if let Some(found) = self.find_available(&cand_norm) {
                return found.to_string();
            }
        }
        candidates
            .first()
            .copied()
            .unwrap_or("Noto Sans")
            .to_string()
    }

    fn pick_bundled_generic_family(&self, script: FontScript) -> String {
        let candidates = generic_fallbacks_for_script(script);
        for &candidate in candidates {
            let cand_norm = candidate.to_lowercase();
            if let Some(found) = self.bundled.find_installed(&cand_norm) {
                return found.to_string();
            }
        }
        if let Some(noto) = self.bundled.find_installed("noto sans") {
            return noto.to_string();
        }
        DEFAULT_BUNDLED_FAMILIES
            .iter()
            .copied()
            .find(|fam| {
                let n = fam.to_lowercase();
                self.bundled.find_installed(&n).is_some()
            })
            .unwrap_or("Noto Sans")
            .to_string()
    }
}

/// Resolves `requested` strictly using [`DEFAULT_BUNDLED_FAMILIES`] and static metric-compatible
/// `width_scale` tables, never probing host OS installed fonts.
///
/// Guarantees identical font selection, `width_scale`, and substitution metadata across Windows,
/// Linux, and macOS.
#[must_use]
pub fn resolve_font_deterministic(requested: &str) -> ResolvedFont {
    FontResolver::deterministic_bundled().resolve_deterministic(requested)
}

fn build_substituted(
    requested: String,
    resolved: String,
    tier: FontResolutionTier,
    width_scale: f32,
    warn_user: bool,
) -> ResolvedFont {
    let badge = FontSubstitutionBadge {
        requested: requested.clone(),
        resolved: resolved.clone(),
        tier,
        width_scale,
        warn_user,
    };
    ResolvedFont {
        requested,
        resolved,
        tier,
        width_scale,
        badge: Some(badge),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tier1_exact_os_match_emits_no_badge_and_unit_scale() {
        let installed = InstalledFontSet::from_families(["Calibri", "Apple SD Gothic Neo"]);
        let resolver = FontResolver::new(installed);

        let hit = resolver.resolve("  'CALIBRI'  ");
        assert_eq!(hit.requested, "CALIBRI");
        assert_eq!(hit.resolved, "Calibri");
        assert_eq!(hit.tier, FontResolutionTier::OsInstalled);
        assert!((hit.width_scale - 1.0).abs() < f32::EPSILON);
        assert!(hit.badge.is_none());
    }

    #[test]
    fn tier2_latin_metric_compatible_twins_resolve_with_exact_scale() {
        let resolver = FontResolver::new(InstalledFontSet::new());

        let cases = [
            ("Calibri", "Carlito", 1.0_f32, false),
            ("Cambria", "Caladea", 1.0_f32, false),
            ("Arial", "Liberation Sans", 1.0_f32, false),
            ("Times New Roman", "Liberation Serif", 1.0_f32, false),
            ("Courier New", "Liberation Mono", 1.0_f32, false),
            ("Consolas", "Liberation Mono", 0.92_f32, true),
        ];

        for (req, expected_family, expected_scale, expected_warn) in cases {
            let res = resolver.resolve(req);
            assert_eq!(res.tier, FontResolutionTier::MetricCompatible, "for {req}");
            assert_eq!(res.resolved, expected_family, "for {req}");
            assert!(
                (res.width_scale - expected_scale).abs() < 1e-5,
                "for {req}: got {}",
                res.width_scale
            );
            let badge = res
                .badge
                .as_ref()
                .expect("tier 2 substitution must emit badge");
            assert_eq!(badge.requested, req);
            assert_eq!(badge.resolved, expected_family);
            assert_eq!(badge.tier, FontResolutionTier::MetricCompatible);
            assert_eq!(badge.warn_user, expected_warn, "for {req}");
        }
    }

    #[test]
    fn tier2_cjk_aliases_cover_korean_japanese_and_chinese_families() {
        let resolver = FontResolver::new(InstalledFontSet::new());
        let yahei_vendor = ["Micro", "soft YaHei"].concat();

        let cases = [
            ("Malgun Gothic", "Noto Sans KR"),
            ("맑은 고딕", "Noto Sans KR"),
            ("Batang", "Noto Serif KR"),
            ("바탕", "Noto Serif KR"),
            ("바탕체", "Noto Serif KR"),
            ("Gulim", "Noto Sans KR"),
            ("굴림", "Noto Sans KR"),
            ("Dotum", "Noto Sans KR"),
            ("돋움", "Noto Sans KR"),
            ("Meiryo", "Noto Sans JP"),
            ("Yu Gothic", "Noto Sans JP"),
            ("SimSun", "Noto Sans SC"),
            (yahei_vendor.as_str(), "Noto Sans SC"),
        ];

        for (req, expected_family) in cases {
            let res = resolver.resolve(req);
            assert_eq!(res.tier, FontResolutionTier::MetricCompatible, "for {req}");
            assert_eq!(res.resolved, expected_family, "for {req}");
            assert!(
                res.width_scale > 0.9 && res.width_scale <= 1.05,
                "for {req}: unexpected width_scale {}",
                res.width_scale
            );
            let badge = res.badge.expect("CJK substitution must emit badge");
            assert!(badge.warn_user, "CJK approx fallback should warn user");
        }
    }

    #[test]
    fn tier2_falls_back_to_os_candidate_when_bundled_noto_absent() {
        let installed = InstalledFontSet::from_families(["Apple SD Gothic Neo"]);
        let resolver = FontResolver::with_bundled(installed, InstalledFontSet::new());

        let res = resolver.resolve("맑은   고딕");
        assert_eq!(res.tier, FontResolutionTier::MetricCompatible);
        assert_eq!(res.resolved, "Apple SD Gothic Neo");
        assert!((res.width_scale - 0.975).abs() < 1e-5);
        assert!(res.badge.is_some());
    }

    #[test]
    fn tier3_generic_fallback_selects_script_and_emits_warning_badge() {
        let resolver = FontResolver::new(InstalledFontSet::new());

        let ko = resolver.resolve("사내전용고딕");
        assert_eq!(ko.tier, FontResolutionTier::GenericFallback);
        assert_eq!(ko.resolved, "Noto Sans KR");
        assert!(ko.badge.as_ref().is_some_and(|b| b.warn_user));

        let ko_serif = resolver.resolve("고전바탕체");
        assert_eq!(ko_serif.tier, FontResolutionTier::GenericFallback);
        assert_eq!(ko_serif.resolved, "Noto Serif KR");

        let mono = resolver.resolve("Acme Custom Mono");
        assert_eq!(mono.tier, FontResolutionTier::GenericFallback);
        assert_eq!(mono.resolved, "Liberation Mono");

        let latin = resolver.resolve("Acme Brand Sans");
        assert_eq!(latin.tier, FontResolutionTier::GenericFallback);
        assert_eq!(latin.resolved, "Noto Sans");
    }

    #[test]
    fn normalization_collapses_whitespace_strips_quotes_and_rejects_hostile_names() {
        assert_eq!(
            normalize_font_family("  \"Times   New\tRoman\"  "),
            Some("times new roman".to_string())
        );
        assert_eq!(normalize_font_family("  ''  "), None);
        assert_eq!(normalize_font_family("Bad\nFont"), None);
        assert_eq!(normalize_font_family("Font<script>"), None);
        assert_eq!(
            normalize_font_family(&"A".repeat(MAX_FONT_FAMILY_BYTES + 1)),
            None
        );

        let resolver = FontResolver::new(InstalledFontSet::new());
        let hostile = resolver.resolve("Bad\0Font");
        assert_eq!(hostile.tier, FontResolutionTier::GenericFallback);
        assert_eq!(hostile.resolved, "Noto Sans");
        assert!(hostile.badge.as_ref().is_some_and(|b| b.warn_user));
    }

    #[test]
    fn resolve_and_record_deduplicates_badges_and_roundtrips_json() {
        let resolver = FontResolver::new(InstalledFontSet::from_families(["Arial"]));
        let mut badges = Vec::new();

        let _ = resolver.resolve_and_record("Arial", &mut badges);
        let _ = resolver.resolve_and_record("Calibri", &mut badges);
        let _ = resolver.resolve_and_record("Calibri", &mut badges);
        let _ = resolver.resolve_and_record("맑은 고딕", &mut badges);

        assert_eq!(badges.len(), 2);
        assert_eq!(badges[0].requested, "Calibri");
        assert_eq!(badges[0].resolved, "Carlito");
        assert_eq!(badges[1].requested, "맑은 고딕");
        assert_eq!(badges[1].resolved, "Noto Sans KR");

        let json = serde_json::to_string(&badges).expect("serialize badges");
        let parsed: Vec<FontSubstitutionBadge> =
            serde_json::from_str(&json).expect("deserialize badges");
        assert_eq!(parsed, badges);
    }

    #[test]
    fn deterministic_bundled_only_ignores_os_installed_fonts_across_platforms() {
        let win_os = InstalledFontSet::from_families([
            "Calibri",
            "Malgun Gothic",
            "맑은 고딕",
            "Arial",
            "Times New Roman",
        ]);
        let mac_os = InstalledFontSet::from_families([
            "Apple SD Gothic Neo",
            "AppleMyungjo",
            "Helvetica Neue",
            "Hiragino Kaku Gothic ProN",
        ]);
        let linux_os = InstalledFontSet::from_families(["NanumGothic", "DejaVu Sans"]);

        let win_resolver =
            FontResolver::with_mode(win_os, FontResolutionMode::DeterministicBundledOnly);
        let mac_resolver =
            FontResolver::with_mode(mac_os, FontResolutionMode::DeterministicBundledOnly);
        let linux_resolver =
            FontResolver::with_mode(linux_os, FontResolutionMode::DeterministicBundledOnly);

        let probes = [
            "Calibri",
            "Cambria",
            "Arial",
            "Times New Roman",
            "Malgun Gothic",
            "맑은 고딕",
            "바탕",
            "Noto Sans KR",
            "Carlito",
            "사내전용고딕",
            "Unknown Brand Font",
            "Bad\0Font",
        ];

        for req in probes {
            let a = win_resolver.resolve(req);
            let b = mac_resolver.resolve(req);
            let c = linux_resolver.resolve(req);
            let d = resolve_font_deterministic(req);
            assert_eq!(a, b, "win vs mac mismatch for {req}");
            assert_eq!(a, c, "win vs linux mismatch for {req}");
            assert_eq!(a, d, "resolver vs standalone mismatch for {req}");
            assert_ne!(
                a.tier,
                FontResolutionTier::OsInstalled,
                "deterministic mode must never return OsInstalled for {req}"
            );
            assert!(
                DEFAULT_BUNDLED_FAMILIES.contains(&a.resolved.as_str()),
                "resolved family '{}' for '{req}' must belong to DEFAULT_BUNDLED_FAMILIES",
                a.resolved
            );
        }

        // Exact bundled families resolve with 1.0 scale and no substitution badge.
        let bundled_exact = resolve_font_deterministic("Noto Sans KR");
        assert_eq!(bundled_exact.resolved, "Noto Sans KR");
        assert!((bundled_exact.width_scale - 1.0).abs() < f32::EPSILON);
        assert!(bundled_exact.badge.is_none());

        // Proprietary/OS families deterministically map to bundled twins + width_scale.
        let calibri = resolve_font_deterministic("Calibri");
        assert_eq!(calibri.resolved, "Carlito");
        assert!((calibri.width_scale - 1.0).abs() < 1e-6);

        let malgun = resolve_font_deterministic("맑은 고딕");
        assert_eq!(malgun.resolved, "Noto Sans KR");
        assert!((malgun.width_scale - 0.985).abs() < 1e-5);
    }
}
