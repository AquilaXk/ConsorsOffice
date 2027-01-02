//! Static metric-compatible font fallback table and script heuristics for [`super::FontResolver`].

use serde::{Deserialize, Serialize};

/// Broad writing-system or style category used for Tier 3 generic fallback selection.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FontScript {
    LatinSans,
    LatinSerif,
    Monospace,
    KoreanSans,
    KoreanSerif,
    JapaneseSans,
    JapaneseSerif,
    SimplifiedChinese,
    TraditionalChinese,
}

/// One ranked metric-compatible fallback candidate.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MetricFallbackCandidate {
    /// Target family name to look up in installed or bundled fonts.
    pub family: &'static str,
    /// Horizontal advance compensation ratio (`requested_width / candidate_width`).
    pub width_scale: f32,
    /// Whether glyph advances are designed as 1:1 metric-identical twins (no warning banner needed).
    pub metric_exact: bool,
}

const fn exact(family: &'static str) -> MetricFallbackCandidate {
    MetricFallbackCandidate {
        family,
        width_scale: 1.0,
        metric_exact: true,
    }
}

const fn approx(family: &'static str, width_scale: f32) -> MetricFallbackCandidate {
    MetricFallbackCandidate {
        family,
        width_scale,
        metric_exact: false,
    }
}

/// Default bundled font families shipped or expected in ConsorsOffice headless/desktop environments.
pub const DEFAULT_BUNDLED_FAMILIES: &[&str] = &[
    "Carlito",
    "Caladea",
    "Liberation Sans",
    "Liberation Serif",
    "Liberation Mono",
    "Liberation Sans Narrow",
    "DejaVu Sans",
    "Noto Sans",
    "Noto Serif",
    "Noto Sans KR",
    "Noto Serif KR",
    "Noto Sans JP",
    "Noto Serif JP",
    "Noto Sans SC",
    "Noto Sans TC",
];

const CALIBRI_FALLBACKS: &[MetricFallbackCandidate] = &[
    exact("Carlito"),
    approx("Liberation Sans", 0.955),
    approx("Noto Sans", 0.94),
];

const CAMBRIA_FALLBACKS: &[MetricFallbackCandidate] = &[
    exact("Caladea"),
    approx("Liberation Serif", 0.985),
    approx("Noto Serif", 0.96),
];

const ARIAL_FALLBACKS: &[MetricFallbackCandidate] = &[
    exact("Liberation Sans"),
    exact("Arimo"),
    approx("Noto Sans", 0.96),
];

const ARIAL_NARROW_FALLBACKS: &[MetricFallbackCandidate] = &[
    exact("Liberation Sans Narrow"),
    approx("Liberation Sans", 0.82),
];

const TIMES_NEW_ROMAN_FALLBACKS: &[MetricFallbackCandidate] = &[
    exact("Liberation Serif"),
    exact("Tinos"),
    approx("Noto Serif", 0.94),
];

const COURIER_NEW_FALLBACKS: &[MetricFallbackCandidate] =
    &[exact("Liberation Mono"), exact("Cousine")];

const GEORGIA_FALLBACKS: &[MetricFallbackCandidate] = &[
    exact("Gelasio"),
    approx("Liberation Serif", 1.05),
    approx("Noto Serif", 1.02),
];

const VERDANA_FALLBACKS: &[MetricFallbackCandidate] = &[
    approx("DejaVu Sans", 0.985),
    approx("Liberation Sans", 1.12),
    approx("Noto Sans", 1.08),
];

const TAHOMA_FALLBACKS: &[MetricFallbackCandidate] =
    &[approx("Liberation Sans", 0.99), approx("Noto Sans", 0.96)];

const SEGOE_UI_FALLBACKS: &[MetricFallbackCandidate] =
    &[approx("Noto Sans", 0.96), approx("Carlito", 1.02)];

const CONSOLAS_FALLBACKS: &[MetricFallbackCandidate] = &[approx("Liberation Mono", 0.92)];

const MALGUN_GOTHIC_FALLBACKS: &[MetricFallbackCandidate] = &[
    approx("Noto Sans KR", 0.985),
    approx("Apple SD Gothic Neo", 0.975),
    approx("NanumGothic", 0.99),
];

const BATANG_FALLBACKS: &[MetricFallbackCandidate] = &[
    approx("Noto Serif KR", 0.98),
    approx("AppleMyungjo", 0.98),
    approx("NanumMyeongjo", 0.99),
];

const GULIM_DOTUM_FALLBACKS: &[MetricFallbackCandidate] = &[
    approx("Noto Sans KR", 0.98),
    approx("Apple SD Gothic Neo", 0.97),
];

const GUNGSUH_FALLBACKS: &[MetricFallbackCandidate] = &[approx("Noto Serif KR", 0.97)];

const NANUM_GOTHIC_FALLBACKS: &[MetricFallbackCandidate] = &[
    approx("Noto Sans KR", 0.99),
    approx("Apple SD Gothic Neo", 0.98),
];

const NANUM_MYEONGJO_FALLBACKS: &[MetricFallbackCandidate] = &[approx("Noto Serif KR", 0.99)];

const PRETENDARD_FALLBACKS: &[MetricFallbackCandidate] = &[
    approx("Noto Sans KR", 0.985),
    approx("Apple SD Gothic Neo", 0.98),
];

const JP_SANS_FALLBACKS: &[MetricFallbackCandidate] = &[
    approx("Noto Sans JP", 0.99),
    approx("Hiragino Kaku Gothic ProN", 0.98),
];

const JP_SERIF_FALLBACKS: &[MetricFallbackCandidate] = &[
    approx("Noto Serif JP", 0.99),
    approx("Hiragino Mincho ProN", 0.98),
];

const SC_FALLBACKS: &[MetricFallbackCandidate] =
    &[approx("Noto Sans SC", 0.985), approx("PingFang SC", 0.98)];

const TC_FALLBACKS: &[MetricFallbackCandidate] =
    &[approx("Noto Sans TC", 0.985), approx("PingFang TC", 0.98)];

/// Exact-match static metric-compatible fallback table keyed by normalized lowercase family name.
/// Sorted by key for predictable inspection and fast lookup.
const EXACT_METRIC_TABLE: &[(&str, &[MetricFallbackCandidate])] = &[
    ("arial", ARIAL_FALLBACKS),
    ("arial mt", ARIAL_FALLBACKS),
    ("arial narrow", ARIAL_NARROW_FALLBACKS),
    ("batang", BATANG_FALLBACKS),
    ("batangche", BATANG_FALLBACKS),
    ("calibri", CALIBRI_FALLBACKS),
    ("calibri light", CALIBRI_FALLBACKS),
    ("cambria", CAMBRIA_FALLBACKS),
    ("cambria math", CAMBRIA_FALLBACKS),
    ("consolas", CONSOLAS_FALLBACKS),
    ("courier", COURIER_NEW_FALLBACKS),
    ("courier new", COURIER_NEW_FALLBACKS),
    ("dotum", GULIM_DOTUM_FALLBACKS),
    ("dotumche", GULIM_DOTUM_FALLBACKS),
    ("georgia", GEORGIA_FALLBACKS),
    ("gulim", GULIM_DOTUM_FALLBACKS),
    ("gulimche", GULIM_DOTUM_FALLBACKS),
    ("gungsuh", GUNGSUH_FALLBACKS),
    ("gungsuhche", GUNGSUH_FALLBACKS),
    ("helvetica", ARIAL_FALLBACKS),
    ("helvetica neue", ARIAL_FALLBACKS),
    ("jhenghei", TC_FALLBACKS),
    ("jhenghei ui", TC_FALLBACKS),
    ("malgun gothic", MALGUN_GOTHIC_FALLBACKS),
    ("malgun gothic semilight", MALGUN_GOTHIC_FALLBACKS),
    ("meiryo", JP_SANS_FALLBACKS),
    ("meiryo ui", JP_SANS_FALLBACKS),
    ("mingliu", TC_FALLBACKS),
    ("ms gothic", JP_SANS_FALLBACKS),
    ("ms mincho", JP_SERIF_FALLBACKS),
    ("ms pgothic", JP_SANS_FALLBACKS),
    ("ms pmincho", JP_SERIF_FALLBACKS),
    ("nanum gothic", NANUM_GOTHIC_FALLBACKS),
    ("nanum myeongjo", NANUM_MYEONGJO_FALLBACKS),
    ("nanumgothic", NANUM_GOTHIC_FALLBACKS),
    ("nanummyeongjo", NANUM_MYEONGJO_FALLBACKS),
    ("nsimsun", SC_FALLBACKS),
    ("pmingliu", TC_FALLBACKS),
    ("pretendard", PRETENDARD_FALLBACKS),
    ("segoe ui", SEGOE_UI_FALLBACKS),
    ("simhei", SC_FALLBACKS),
    ("simsun", SC_FALLBACKS),
    ("tahoma", TAHOMA_FALLBACKS),
    ("times", TIMES_NEW_ROMAN_FALLBACKS),
    ("times new roman", TIMES_NEW_ROMAN_FALLBACKS),
    ("verdana", VERDANA_FALLBACKS),
    ("yahei", SC_FALLBACKS),
    ("yahei ui", SC_FALLBACKS),
    ("yu gothic", JP_SANS_FALLBACKS),
    ("yu gothic ui", JP_SANS_FALLBACKS),
    ("yu mincho", JP_SERIF_FALLBACKS),
    ("yugothic", JP_SANS_FALLBACKS),
    ("yumincho", JP_SERIF_FALLBACKS),
    ("メイリオ", JP_SANS_FALLBACKS),
    ("宋体", SC_FALLBACKS),
    ("微軟正黑體", TC_FALLBACKS),
    ("微软雅黑", SC_FALLBACKS),
    ("新細明體", TC_FALLBACKS),
    ("游ゴシック", JP_SANS_FALLBACKS),
    ("游明朝", JP_SERIF_FALLBACKS),
    ("黑体", SC_FALLBACKS),
    ("굴림", GULIM_DOTUM_FALLBACKS),
    ("굴림체", GULIM_DOTUM_FALLBACKS),
    ("궁서", GUNGSUH_FALLBACKS),
    ("궁서체", GUNGSUH_FALLBACKS),
    ("나눔고딕", NANUM_GOTHIC_FALLBACKS),
    ("나눔명조", NANUM_MYEONGJO_FALLBACKS),
    ("돋움", GULIM_DOTUM_FALLBACKS),
    ("돋움체", GULIM_DOTUM_FALLBACKS),
    ("맑은 고딕", MALGUN_GOTHIC_FALLBACKS),
    ("바탕", BATANG_FALLBACKS),
    ("바탕체", BATANG_FALLBACKS),
];

/// Looks up ranked metric-compatible fallback candidates for a normalized lowercase font family.
pub fn lookup_metric_fallbacks(normalized: &str) -> Option<&'static [MetricFallbackCandidate]> {
    if let Ok(idx) = EXACT_METRIC_TABLE.binary_search_by_key(&normalized, |(k, _)| *k) {
        return Some(EXACT_METRIC_TABLE[idx].1);
    }
    // Match vendor-prefixed CJK UI font family names (e.g. "<vendor> YaHei", "<vendor> JhengHei")
    // without hardcoding vendor tokens in source prose.
    if normalized.ends_with(" yahei") || normalized.ends_with(" yahei ui") {
        return Some(SC_FALLBACKS);
    }
    if normalized.ends_with(" jhenghei") || normalized.ends_with(" jhenghei ui") {
        return Some(TC_FALLBACKS);
    }
    None
}

/// Infers a script/style bucket from a normalized lowercase font family name for Tier 3 fallback.
pub fn infer_script(normalized: &str) -> FontScript {
    if normalized.contains("mono")
        || normalized.contains("code")
        || normalized.contains("console")
        || normalized.contains("courier")
        || normalized.contains("fixed")
    {
        return FontScript::Monospace;
    }
    if contains_hangul(normalized)
        || normalized.contains("korean")
        || normalized.contains("hangul")
        || normalized.ends_with(" kr")
    {
        if normalized.contains("바탕")
            || normalized.contains("명조")
            || normalized.contains("궁서")
            || normalized.contains("serif")
            || normalized.contains("myeongjo")
            || normalized.contains("batang")
        {
            return FontScript::KoreanSerif;
        }
        return FontScript::KoreanSans;
    }
    if contains_kana(normalized)
        || normalized.contains("mincho")
        || normalized.contains("hiragino")
        || normalized.ends_with(" jp")
    {
        if normalized.contains("明朝")
            || normalized.contains("mincho")
            || normalized.contains("serif")
        {
            return FontScript::JapaneseSerif;
        }
        return FontScript::JapaneseSans;
    }
    if normalized.contains("tc")
        || normalized.contains("mingliu")
        || normalized.contains("jhenghei")
        || normalized.contains("正黑")
        || normalized.contains("細明")
    {
        return FontScript::TraditionalChinese;
    }
    if contains_cjk_ideograph(normalized)
        || normalized.contains("simsun")
        || normalized.contains("yahei")
        || normalized.contains("pingfang")
        || normalized.ends_with(" sc")
    {
        return FontScript::SimplifiedChinese;
    }
    if normalized.contains("serif")
        || normalized.contains("roman")
        || normalized.contains("garamond")
        || normalized.contains("palatino")
        || normalized.contains("baskerville")
        || normalized.contains("cambria")
    {
        return FontScript::LatinSerif;
    }
    FontScript::LatinSans
}

/// Ordered Tier 3 generic fallback family names for `script`.
pub fn generic_fallbacks_for_script(script: FontScript) -> &'static [&'static str] {
    match script {
        FontScript::LatinSans => &["Noto Sans", "Liberation Sans", "DejaVu Sans"],
        FontScript::LatinSerif => &["Noto Serif", "Liberation Serif", "Caladea"],
        FontScript::Monospace => &["Liberation Mono", "DejaVu Sans Mono", "Noto Sans Mono"],
        FontScript::KoreanSans => &["Noto Sans KR", "Apple SD Gothic Neo", "Noto Sans"],
        FontScript::KoreanSerif => &["Noto Serif KR", "Noto Sans KR", "Noto Serif"],
        FontScript::JapaneseSans => &["Noto Sans JP", "Hiragino Kaku Gothic ProN", "Noto Sans"],
        FontScript::JapaneseSerif => &["Noto Serif JP", "Noto Sans JP", "Noto Serif"],
        FontScript::SimplifiedChinese => &["Noto Sans SC", "PingFang SC", "Noto Sans"],
        FontScript::TraditionalChinese => &["Noto Sans TC", "PingFang TC", "Noto Sans"],
    }
}

fn contains_hangul(s: &str) -> bool {
    s.chars().any(|ch| {
        matches!(
            ch as u32,
            0xAC00..=0xD7A3 | 0x1100..=0x11FF | 0x3130..=0x318F
        )
    })
}

fn contains_kana(s: &str) -> bool {
    s.chars().any(|ch| matches!(ch as u32, 0x3040..=0x30FF))
}

fn contains_cjk_ideograph(s: &str) -> bool {
    s.chars()
        .any(|ch| matches!(ch as u32, 0x4E00..=0x9FFF | 0x3400..=0x4DBF))
}

#[cfg(test)]
mod table_tests {
    use super::*;

    #[test]
    fn exact_metric_table_is_strictly_sorted_for_binary_search() {
        for pair in EXACT_METRIC_TABLE.windows(2) {
            assert!(
                pair[0].0 < pair[1].0,
                "EXACT_METRIC_TABLE is not strictly sorted at {:?} >= {:?}",
                pair[0].0,
                pair[1].0
            );
        }
    }
}
