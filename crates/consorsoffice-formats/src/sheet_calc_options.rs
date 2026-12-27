//! Workbook calculation options (`CalcMode`, `CalcOptions`) shared across XLSX, BIFF8 XLS, and ODS
//! (PD-309).

/// Maximum MS-XLS `CALCCOUNT` / OOXML `iterateCount` (MS-XLS §2.4.32, UI ceiling 32,767).
pub const MAX_ITERATE_COUNT: u16 = 32_767;
/// Default iteration limit matching standard spreadsheet defaults.
pub const DEFAULT_ITERATE_COUNT: u16 = 100;
/// Upper finite bound on `iterateDelta`.
pub const MAX_ITERATE_DELTA: f64 = 1e100;
/// Default convergence tolerance (`0.001`).
pub const DEFAULT_ITERATE_DELTA: f64 = 0.001;

/// Workbook formula calculation mode (`수식 > 계산 옵션`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum CalcMode {
    /// Automatic recalculation (`calcMode="auto"`, `CALCMODE=1`).
    #[default]
    Auto,
    /// Automatic except data tables (`calcMode="autoNoTable"`, `CALCMODE=-1`).
    AutoNoTable,
    /// Manual recalculation (`calcMode="manual"`, `CALCMODE=0`).
    Manual,
}

impl CalcMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Auto => "auto",
            Self::AutoNoTable => "autoNoTable",
            Self::Manual => "manual",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim() {
            "auto" => Some(Self::Auto),
            "autoNoTable" => Some(Self::AutoNoTable),
            "manual" => Some(Self::Manual),
            _ => None,
        }
    }
}

/// Workbook calculation properties attached to the first [`crate::SheetStyling`].
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CalcOptions {
    pub mode: CalcMode,
    pub calc_on_save: bool,
    pub full_calc_on_load: bool,
    pub iterate: bool,
    pub iterate_count: u16,
    pub iterate_delta: f64,
}

impl Default for CalcOptions {
    fn default() -> Self {
        Self {
            mode: CalcMode::Auto,
            calc_on_save: true,
            full_calc_on_load: false,
            iterate: false,
            iterate_count: DEFAULT_ITERATE_COUNT,
            iterate_delta: DEFAULT_ITERATE_DELTA,
        }
    }
}

impl CalcOptions {
    #[inline]
    pub fn valid_iterate_count(count: u16) -> bool {
        (1..=MAX_ITERATE_COUNT).contains(&count)
    }

    #[inline]
    pub fn valid_iterate_delta(delta: f64) -> bool {
        delta.is_finite() && (0.0..=MAX_ITERATE_DELTA).contains(&delta)
    }

    pub fn within_bounds(&self) -> bool {
        Self::valid_iterate_count(self.iterate_count)
            && Self::valid_iterate_delta(self.iterate_delta)
    }

    #[inline]
    fn delta_is_default(delta: f64) -> bool {
        (delta - DEFAULT_ITERATE_DELTA).abs() <= 1e-15
    }

    pub fn is_default(&self) -> bool {
        self.mode == CalcMode::Auto
            && self.calc_on_save
            && !self.full_calc_on_load
            && !self.iterate
            && self.iterate_count == DEFAULT_ITERATE_COUNT
            && Self::delta_is_default(self.iterate_delta)
    }

    #[inline]
    pub fn has_non_default_iteration(&self) -> bool {
        self.iterate
            || self.iterate_count != DEFAULT_ITERATE_COUNT
            || !Self::delta_is_default(self.iterate_delta)
    }

    #[inline]
    pub fn has_non_default_settings(&self) -> bool {
        self.mode != CalcMode::Auto || !self.calc_on_save || self.full_calc_on_load
    }

    /// Normalizes `-0.0` to `+0.0` while validating finite range.
    #[inline]
    pub fn sanitized_delta(delta: f64) -> Option<f64> {
        Self::valid_iterate_delta(delta).then_some(if delta == 0.0 { 0.0 } else { delta })
    }
}
