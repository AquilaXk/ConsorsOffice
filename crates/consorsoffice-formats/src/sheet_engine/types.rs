//! Core spreadsheet coordinates, cell values, metadata, thread-local date/calc guards, and
//! deterministic maps backed by `xlsx6::grid`.

use std::cell::Cell;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fmt;
use std::hash::{BuildHasherDefault, Hasher};
use std::time::Duration;

use crate::{
    resolve_code, sheet_name_needs_quotes, CellValueKind as FormatsCellValueKind,
    ConsorsOfficeError, DefaultFont, HAlign, SheetStyling, DEFAULT_COL_PX, MAX_DIGIT_PX,
    STANDARD_DIGIT_PX,
};
use xlsx6::grid::{col_to_letters, excel_wildcard_match_case_insensitive, CalcError, CellValue};

pub use crate::CellValueKind;

pub const MAX_CELL_TEXT_CHARS: usize = 32_767;
pub const MAX_EVAL_STEPS: usize = 2_097_152;
pub const MAX_EVAL_TIME: Duration = Duration::from_secs(5);
pub const MAX_SPILL_CELLS: usize = 2_097_152;
pub const MAX_SPILL_ROUNDS: usize = 64;
pub const SERIAL_1904_OFFSET: i64 = 1_462;

thread_local! {
    static DATE_1904: Cell<bool> = const { Cell::new(false) };
    static CALC_ITERATE: Cell<Option<(u16, f64)>> = const { Cell::new(None) };
    static CALC_MANUAL: Cell<bool> = const { Cell::new(false) };
}

/// Restores the previous thread-local 1904 date system flag on drop.
pub struct DateSystemGuard(bool);

impl Drop for DateSystemGuard {
    fn drop(&mut self) {
        DATE_1904.with(|c| c.set(self.0));
    }
}

pub fn enter_date_system(date1904: bool) -> DateSystemGuard {
    let prev = DATE_1904.with(|c| c.replace(date1904));
    DateSystemGuard(prev)
}

#[inline]
pub fn in_date_1904() -> bool {
    DATE_1904.with(Cell::get)
}

/// Restores the previous thread-local calculation options on drop.
pub struct CalcOptionsGuard {
    prev_iter: Option<(u16, f64)>,
    prev_manual: bool,
}

impl Drop for CalcOptionsGuard {
    fn drop(&mut self) {
        CALC_ITERATE.with(|c| c.set(self.prev_iter));
        CALC_MANUAL.with(|c| c.set(self.prev_manual));
    }
}

pub fn enter_calc_options(manual: bool, iteration: Option<(u16, f64)>) -> CalcOptionsGuard {
    let prev_iter = CALC_ITERATE.with(|c| c.replace(iteration));
    let prev_manual = CALC_MANUAL.with(|c| c.replace(manual));
    CalcOptionsGuard {
        prev_iter,
        prev_manual,
    }
}

#[inline]
pub fn in_iteration() -> bool {
    CALC_ITERATE.with(Cell::get).is_some()
}

#[inline]
pub(crate) fn iteration_params() -> Option<(u16, f64)> {
    CALC_ITERATE.with(Cell::get)
}

#[inline]
pub fn in_manual_calc() -> bool {
    CALC_MANUAL.with(Cell::get)
}

/// Deterministic fast hasher for 64-bit coordinate keys.
#[derive(Default, Clone)]
pub struct CoordHasher(u64);

impl Hasher for CoordHasher {
    #[inline]
    fn write(&mut self, bytes: &[u8]) {
        for &b in bytes {
            self.0 = (self.0 ^ u64::from(b)).wrapping_mul(0x517C_C1B7_2722_0A95);
        }
    }

    #[inline]
    fn write_u64(&mut self, i: u64) {
        self.0 = i.wrapping_mul(0x9E37_79B9_7F4A_7C15);
    }

    #[inline]
    fn finish(&self) -> u64 {
        self.0 ^ (self.0 >> 33)
    }
}

pub type DetWordHasher = CoordHasher;
pub type CellMap<V> = HashMap<PackedCellCoordinate, V, BuildHasherDefault<CoordHasher>>;
pub type DetMap<K, V> = HashMap<K, V, BuildHasherDefault<DetWordHasher>>;
pub type DetSet<K> = HashSet<K, BuildHasherDefault<DetWordHasher>>;
pub type FastMap<K, V> = DetMap<K, V>;

/// Memoized evaluated values indexed by `(sheet_id, coord)`.
#[derive(Debug, Clone, Default)]
pub struct MemoTable {
    entries: DetMap<PackedWorkbookCoord, EvaluatedCellValue>,
    heap_bytes: usize,
}

impl MemoTable {
    pub fn new(_sheet_id: u16) -> Self {
        Self::default()
    }

    pub fn get_at(
        &self,
        sheet_id: u16,
        coord: PackedCellCoordinate,
    ) -> Option<&EvaluatedCellValue> {
        self.entries.get(&PackedWorkbookCoord::new(sheet_id, coord))
    }

    pub fn insert_at(
        &mut self,
        sheet_id: u16,
        coord: PackedCellCoordinate,
        val: EvaluatedCellValue,
    ) {
        let key = PackedWorkbookCoord::new(sheet_id, coord);
        self.heap_bytes = self.heap_bytes.saturating_add(val.heap_bytes() + 48);
        if let Some(old) = self.entries.insert(key, val) {
            self.heap_bytes = self.heap_bytes.saturating_sub(old.heap_bytes() + 48);
        }
    }

    pub fn remove_at(
        &mut self,
        sheet_id: u16,
        coord: PackedCellCoordinate,
    ) -> Option<EvaluatedCellValue> {
        let key = PackedWorkbookCoord::new(sheet_id, coord);
        let old = self.entries.remove(&key)?;
        self.heap_bytes = self.heap_bytes.saturating_sub(old.heap_bytes() + 48);
        Some(old)
    }

    pub fn clear(&mut self) {
        self.entries.clear();
        self.heap_bytes = 0;
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn heap_bytes_estimate(&self) -> usize {
        self.heap_bytes
    }
}

/// Zero-based `(row, col)` packed into a `u64` (`(row << 32) | col`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct PackedCellCoordinate(pub u64);

impl PackedCellCoordinate {
    pub const MAX_ROWS: u32 = 1_048_576;
    pub const MAX_COLS: u32 = 16_384;

    #[inline]
    pub fn new(row: u32, col: u32) -> Result<Self, ConsorsOfficeError> {
        if row >= Self::MAX_ROWS || col >= Self::MAX_COLS {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "셀 좌표가 허용 범위(row < {}, col < {})를 초과했습니다: ({row}, {col})",
                Self::MAX_ROWS,
                Self::MAX_COLS
            )));
        }
        Ok(Self(((row as u64) << 32) | (col as u64)))
    }

    #[inline]
    pub const fn row(self) -> u32 {
        (self.0 >> 32) as u32
    }

    #[inline]
    pub const fn col(self) -> u32 {
        (self.0 & 0xFFFF_FFFF) as u32
    }

    #[inline]
    pub fn to_xlsx6_addr(self) -> Result<xlsx6::grid::CellAddr, ConsorsOfficeError> {
        xlsx6::grid::CellAddr::new(self.row() + 1, (self.col() + 1) as u16)
            .map_err(super::map_grid_error)
    }

    #[inline]
    pub fn from_xlsx6_addr(addr: xlsx6::grid::CellAddr) -> Result<Self, ConsorsOfficeError> {
        Self::new(
            addr.row.saturating_sub(1),
            u32::from(addr.col.saturating_sub(1)),
        )
    }

    pub(crate) fn column_number(letters: &[u8]) -> Option<u32> {
        if letters.is_empty() || letters.len() > 3 || !letters.iter().all(u8::is_ascii_alphabetic) {
            return None;
        }
        let mut acc: u32 = 0;
        for &b in letters {
            acc = acc * 26 + u32::from(b.to_ascii_uppercase() - b'A' + 1);
        }
        Some(acc)
    }

    pub fn parse_col_only(input: &str) -> Result<u32, ConsorsOfficeError> {
        let trimmed = input.trim();
        let bytes = trimmed.as_bytes();
        let i = usize::from(bytes.first() == Some(&b'$'));
        let col = Self::column_number(&bytes[i..]).ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(format!("유효하지 않은 열 주소: {input}"))
        })? - 1;
        if col >= Self::MAX_COLS {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "열 범위 초과: {input}"
            )));
        }
        Ok(col)
    }

    pub fn parse_row_only(input: &str) -> Result<u32, ConsorsOfficeError> {
        let trimmed = input.trim();
        let bytes = trimmed.as_bytes();
        let i = usize::from(bytes.first() == Some(&b'$'));
        let row_digits = &bytes[i..];
        if row_digits.is_empty()
            || row_digits[0] == b'0'
            || !row_digits.iter().all(u8::is_ascii_digit)
        {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "유효하지 않은 행 주소: {input}"
            )));
        }
        let row_acc = std::str::from_utf8(row_digits)
            .ok()
            .and_then(|s| s.parse::<u32>().ok())
            .ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(format!("셀 행 번호 오버플로: {input}"))
            })?;
        let row = row_acc - 1;
        if row >= Self::MAX_ROWS {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "행 범위 초과: {input}"
            )));
        }
        Ok(row)
    }

    pub fn parse_a1(input: &str) -> Result<Self, ConsorsOfficeError> {
        let trimmed = input.trim();
        if trimmed.is_empty() {
            return Err(ConsorsOfficeError::InvalidArgument(
                "빈 셀 주소입니다.".to_string(),
            ));
        }
        let bytes = trimmed.as_bytes();
        let mut i = usize::from(bytes.first() == Some(&b'$'));
        let start = i;
        while i < bytes.len() && bytes[i].is_ascii_alphabetic() {
            i += 1;
        }
        let col_acc = Self::column_number(&bytes[start..i]).ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(format!("유효하지 않은 A1 셀 주소: {input}"))
        })?;
        if bytes.get(i) == Some(&b'$') {
            i += 1;
        }
        let row_digits = &bytes[i..];
        if row_digits.is_empty()
            || row_digits[0] == b'0'
            || !row_digits.iter().all(u8::is_ascii_digit)
        {
            return Err(ConsorsOfficeError::InvalidArgument(format!(
                "유효하지 않은 A1 셀 주소: {input}"
            )));
        }
        let row_acc = std::str::from_utf8(row_digits)
            .ok()
            .and_then(|s| s.parse::<u32>().ok())
            .ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(format!("셀 행 번호 오버플로: {input}"))
            })?;
        Self::new(row_acc - 1, col_acc - 1)
    }

    pub fn format_col_label(col: u32) -> String {
        col_to_letters((col + 1) as u16)
    }

    pub fn to_a1(self) -> String {
        let mut out = String::with_capacity(12);
        self.write_a1(&mut out);
        out
    }

    pub fn write_a1(self, out: &mut String) {
        use std::fmt::Write;
        out.push_str(&col_to_letters((self.col() + 1) as u16));
        let _ = write!(out, "{}", self.row() + 1);
    }
}

impl fmt::Display for PackedCellCoordinate {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.to_a1())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct CellRange {
    pub start: PackedCellCoordinate,
    pub end: PackedCellCoordinate,
}

impl CellRange {
    pub const MAX_EXPANDED_CELL_COUNT: usize = 100_000;
    pub const MAX_EXPANDED_CELLS: usize = Self::MAX_EXPANDED_CELL_COUNT;

    #[inline]
    pub fn cell_count(&self) -> usize {
        let (rows, cols) = self.dimensions();
        rows.saturating_mul(cols)
    }

    #[inline]
    pub fn contains(&self, coord: PackedCellCoordinate) -> bool {
        let min_r = self.start.row().min(self.end.row());
        let max_r = self.start.row().max(self.end.row());
        let min_c = self.start.col().min(self.end.col());
        let max_c = self.start.col().max(self.end.col());
        coord.row() >= min_r && coord.row() <= max_r && coord.col() >= min_c && coord.col() <= max_c
    }

    pub fn new(
        start: PackedCellCoordinate,
        end: PackedCellCoordinate,
    ) -> Result<Self, ConsorsOfficeError> {
        if start.row() >= PackedCellCoordinate::MAX_ROWS
            || end.row() >= PackedCellCoordinate::MAX_ROWS
            || start.col() >= PackedCellCoordinate::MAX_COLS
            || end.col() >= PackedCellCoordinate::MAX_COLS
        {
            return Err(ConsorsOfficeError::InvalidArgument(
                "셀 범위가 시트 경계를 벗어났습니다.".to_string(),
            ));
        }
        Ok(Self { start, end })
    }

    pub fn parse_endpoints(lhs: &str, rhs: &str) -> Result<Self, ConsorsOfficeError> {
        if let (Ok(start), Ok(end)) = (
            PackedCellCoordinate::parse_a1(lhs),
            PackedCellCoordinate::parse_a1(rhs),
        ) {
            return Self::new(start, end);
        }
        if let (Ok(c1), Ok(c2)) = (
            PackedCellCoordinate::parse_col_only(lhs),
            PackedCellCoordinate::parse_col_only(rhs),
        ) {
            let start = PackedCellCoordinate::new(0, c1.min(c2))?;
            let end = PackedCellCoordinate::new(PackedCellCoordinate::MAX_ROWS - 1, c1.max(c2))?;
            return Self::new(start, end);
        }
        if let (Ok(r1), Ok(r2)) = (
            PackedCellCoordinate::parse_row_only(lhs),
            PackedCellCoordinate::parse_row_only(rhs),
        ) {
            let start = PackedCellCoordinate::new(r1.min(r2), 0)?;
            let end = PackedCellCoordinate::new(r1.max(r2), PackedCellCoordinate::MAX_COLS - 1)?;
            return Self::new(start, end);
        }
        Err(ConsorsOfficeError::InvalidArgument(format!(
            "유효하지 않은 셀 범위: {lhs}:{rhs}"
        )))
    }

    pub fn parse(notation: &str) -> Result<Self, ConsorsOfficeError> {
        if let Some((lhs, rhs)) = notation.split_once(':') {
            Self::parse_endpoints(lhs, rhs)
        } else {
            let single = PackedCellCoordinate::parse_a1(notation)?;
            Self::new(single, single)
        }
    }

    pub fn expand(&self) -> Result<Vec<PackedCellCoordinate>, ConsorsOfficeError> {
        let min_r = self.start.row().min(self.end.row());
        let max_r = self.start.row().max(self.end.row());
        let min_c = self.start.col().min(self.end.col());
        let max_c = self.start.col().max(self.end.col());
        let rows = (max_r - min_r + 1) as usize;
        let cols = (max_c - min_c + 1) as usize;
        let total = rows.saturating_mul(cols);
        if total > Self::MAX_EXPANDED_CELL_COUNT {
            return Err(ConsorsOfficeError::InvalidArgument(
                "셀 범위 확장 한도 초과".to_string(),
            ));
        }
        let mut coords = Vec::with_capacity(total);
        for r in min_r..=max_r {
            for c in min_c..=max_c {
                coords.push(PackedCellCoordinate::new(r, c)?);
            }
        }
        Ok(coords)
    }

    pub fn dimensions(&self) -> (usize, usize) {
        let min_r = self.start.row().min(self.end.row());
        let max_r = self.start.row().max(self.end.row());
        let min_c = self.start.col().min(self.end.col());
        let max_c = self.start.col().max(self.end.col());
        ((max_r - min_r + 1) as usize, (max_c - min_c + 1) as usize)
    }

    pub fn to_xlsx6_rect(self) -> xlsx6::grid::CellRect {
        let min_r = self.start.row().min(self.end.row()) + 1;
        let max_r = self.start.row().max(self.end.row()) + 1;
        let min_c = (self.start.col().min(self.end.col()) + 1) as u16;
        let max_c = (self.start.col().max(self.end.col()) + 1) as u16;
        xlsx6::grid::CellRect {
            min_row: min_r,
            max_row: max_r,
            min_col: min_c,
            max_col: max_c,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum FormulaError {
    DivByZero,
    Value,
    Ref,
    /// Circular reference. Displayed and serialized as the standard `#NUM!` literal
    /// (no `#CYCLE!` in ECMA-376); the distinct variant lets hosts flag the cycle separately.
    Cycle,
    Name,
    Na,
    Num,
    Spill,
    Calc,
    Connect,
    Blocked,
}

impl FormulaError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::DivByZero => "#DIV/0!",
            Self::Value => "#VALUE!",
            Self::Ref => "#REF!",
            Self::Cycle => "#NUM!",
            Self::Name => "#NAME?",
            Self::Na => "#N/A",
            Self::Num => "#NUM!",
            Self::Spill => "#SPILL!",
            Self::Calc => "#CALC!",
            Self::Connect => "#CONNECT!",
            Self::Blocked => "#BLOCKED!",
        }
    }

    pub fn from_code(s: &str) -> Option<Self> {
        match s.trim().to_ascii_uppercase().as_str() {
            "#DIV/0!" => Some(Self::DivByZero),
            "#VALUE!" | "#NULL!" => Some(Self::Value),
            "#REF!" => Some(Self::Ref),
            "#NAME?" => Some(Self::Name),
            "#N/A" => Some(Self::Na),
            "#NUM!" => Some(Self::Num),
            "#CYCLE!" => Some(Self::Cycle),
            "#SPILL!" => Some(Self::Spill),
            "#CALC!" => Some(Self::Calc),
            "#CONNECT!" => Some(Self::Connect),
            "#BLOCKED!" => Some(Self::Blocked),
            _ => None,
        }
    }

    pub fn from_calc_error(e: CalcError) -> Self {
        match e {
            CalcError::DivZero => Self::DivByZero,
            CalcError::Value | CalcError::Null => Self::Value,
            CalcError::Ref => Self::Ref,
            CalcError::Name => Self::Name,
            CalcError::Num => Self::Num,
            CalcError::NotAvailable => Self::Na,
            CalcError::Cycle => Self::Cycle,
            CalcError::Spill => Self::Spill,
            CalcError::Calc => Self::Calc,
            CalcError::Blocked => Self::Blocked,
            CalcError::Connect => Self::Connect,
            _ => Self::Value,
        }
    }

    pub fn to_calc_error(self) -> CalcError {
        match self {
            Self::DivByZero => CalcError::DivZero,
            Self::Value => CalcError::Value,
            Self::Ref => CalcError::Ref,
            Self::Cycle => CalcError::Cycle,
            Self::Name => CalcError::Name,
            Self::Na => CalcError::NotAvailable,
            Self::Num => CalcError::Num,
            Self::Spill => CalcError::Spill,
            Self::Calc => CalcError::Calc,
            Self::Connect => CalcError::Connect,
            Self::Blocked => CalcError::Blocked,
        }
    }
}

impl fmt::Display for FormulaError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.code())
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum EvaluatedCellValue {
    Empty,
    Number(f64),
    Text(String),
    Boolean(bool),
    Error(FormulaError),
}

/// Formats a finite `f64` for spreadsheet General display (15 significant digits, `-0.0` -> `"0"`).
pub fn format_general_number(n: f64) -> String {
    if !n.is_finite() {
        return "#NUM!".to_string();
    }
    let clean = if n == 0.0 { 0.0 } else { n };
    if clean.fract() == 0.0 && clean.abs() < 1e15 {
        return format!("{}", clean as i64);
    }
    let rounded = format!("{clean:.14e}").parse::<f64>().unwrap_or(clean);
    if rounded == 0.0 {
        "0".to_string()
    } else {
        rounded.to_string()
    }
}

impl EvaluatedCellValue {
    pub fn from_xlsx6(v: CellValue) -> Self {
        match v {
            CellValue::Blank => Self::Empty,
            CellValue::Number(n) => {
                if n.is_finite() {
                    Self::Number(if n == 0.0 { 0.0 } else { n })
                } else {
                    Self::Error(FormulaError::Num)
                }
            }
            CellValue::Text(s) => Self::Text(s),
            CellValue::Bool(b) => Self::Boolean(b),
            CellValue::Error(e) => Self::Error(FormulaError::from_calc_error(e)),
        }
    }

    pub fn to_xlsx6(&self) -> CellValue {
        match self {
            Self::Empty => CellValue::Blank,
            Self::Number(n) => CellValue::Number(*n),
            Self::Text(s) => CellValue::Text(s.clone()),
            Self::Boolean(b) => CellValue::Bool(*b),
            Self::Error(e) => CellValue::Error(e.to_calc_error()),
        }
    }

    #[inline]
    pub fn heap_bytes(&self) -> usize {
        match self {
            Self::Text(s) => s.capacity().max(s.len()),
            _ => 0,
        }
    }

    pub fn as_number(&self) -> Option<f64> {
        match self {
            Self::Empty => None,
            Self::Number(n) if n.is_finite() => Some(*n),
            Self::Boolean(b) => Some(if *b { 1.0 } else { 0.0 }),
            Self::Text(s) => s.trim().parse::<f64>().ok().filter(|n| n.is_finite()),
            Self::Error(_) | Self::Number(_) => None,
        }
    }

    pub fn as_bool(&self) -> Option<bool> {
        match self {
            Self::Boolean(b) => Some(*b),
            Self::Number(n) if n.is_finite() => Some(*n != 0.0),
            Self::Empty => Some(false),
            Self::Text(s) => {
                let t = s.trim();
                if t.eq_ignore_ascii_case("true") {
                    Some(true)
                } else if t.eq_ignore_ascii_case("false") {
                    Some(false)
                } else {
                    None
                }
            }
            _ => None,
        }
    }

    pub fn to_display_string(&self) -> String {
        match self {
            Self::Empty => String::new(),
            Self::Number(n) => format_general_number(*n),
            Self::Text(s) => s.clone(),
            Self::Boolean(b) => {
                if *b {
                    "TRUE".to_string()
                } else {
                    "FALSE".to_string()
                }
            }
            Self::Error(e) => e.code().to_string(),
        }
    }
}

impl fmt::Display for EvaluatedCellValue {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.to_display_string())
    }
}

/// One target cell or formula to evaluate on a named sheet.
#[derive(Debug, Clone, Copy)]
pub struct WorkbookEvalTarget<'a> {
    pub sheet: &'a str,
    pub expr: &'a str,
    pub anchor: Option<PackedCellCoordinate>,
}

/// Result of a batch workbook evaluation pass.
#[derive(Debug, Clone, Default)]
pub struct WorkbookBatchEvaluation {
    pub values: Vec<EvaluatedCellValue>,
    pub unreached: Vec<bool>,
    pub circular: bool,
    pub timed_out: bool,
    pub spills: Vec<SpillArea>,
    pub formula_links: Vec<(String, PackedCellCoordinate)>,
    pub has_hyperlink_formulas: bool,
}

impl WorkbookBatchEvaluation {
    #[inline]
    pub fn is_unreached(&self, index: usize) -> bool {
        self.unreached.get(index).copied().unwrap_or(false)
    }
}

/// One dynamic array spill area produced during evaluation.
#[derive(Debug, Clone, PartialEq)]
pub struct SpillArea {
    pub sheet: String,
    pub anchor: PackedCellCoordinate,
    pub rows: usize,
    pub cols: usize,
    pub blocked: bool,
    pub values: Vec<EvaluatedCellValue>,
    pub links: Vec<bool>,
}

/// Summary metadata for a single spilled dynamic array anchor.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SpillInfo {
    pub anchor: PackedCellCoordinate,
    pub rows: u32,
    pub cols: u32,
    pub blocked: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PivotAggregation {
    Sum,
    Average,
    Count,
    Min,
    Max,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct PivotTableSummary {
    pub row_keys: Vec<String>,
    pub column_keys: Vec<String>,
    pub matrix: Vec<Vec<f64>>,
    pub row_totals: Vec<f64>,
    pub column_totals: Vec<f64>,
    pub grand_total: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct PackedWorkbookCoord(pub u64);

impl PackedWorkbookCoord {
    #[inline]
    pub const fn new(sheet_id: u16, coord: PackedCellCoordinate) -> Self {
        let row_bits = ((coord.row() as u64) & 0xFFFF_FFFF) << 16;
        let col_bits = (coord.col() as u64) & 0xFFFF;
        Self(((sheet_id as u64) << 48) | row_bits | col_bits)
    }

    #[inline]
    pub const fn sheet_id(self) -> u16 {
        (self.0 >> 48) as u16
    }

    #[inline]
    pub const fn row(self) -> u32 {
        ((self.0 >> 16) & 0xFFFF_FFFF) as u32
    }

    #[inline]
    pub const fn col(self) -> u32 {
        (self.0 & 0xFFFF) as u32
    }
}

#[inline]
pub fn compute_sheet_id(name: &str) -> u16 {
    let mut hash: u32 = 0x811C_9DC5;
    if name.is_ascii() {
        for b in name.bytes() {
            hash ^= u32::from(b.to_ascii_lowercase());
            hash = hash.wrapping_mul(0x0100_0193);
        }
    } else {
        let mut buf = [0u8; 4];
        for ch in name.chars().flat_map(char::to_lowercase) {
            let s = ch.encode_utf8(&mut buf);
            for &b in s.as_bytes() {
                hash ^= u32::from(b);
                hash = hash.wrapping_mul(0x0100_0193);
            }
        }
    }
    let folded = ((hash >> 16) ^ (hash & 0xFFFF)) as u16;
    if folded == 0 {
        1
    } else {
        folded
    }
}

/// Typed cell change for session edits.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TypedCellChange {
    pub sheet: String,
    pub coord: PackedCellCoordinate,
    pub raw: String,
    pub kind: Option<FormatsCellValueKind>,
    pub phonetic: Option<String>,
}

/// Cells of a protected sheet that remain editable.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SheetLock {
    pub unlocked_rows: Vec<(u32, u32)>,
    pub unlocked_cols: Vec<(u32, u32)>,
    pub unlocked_cells: Vec<(u32, u32, u32)>,
    pub locked_cells: Vec<(u32, u32, u32)>,
}

impl SheetLock {
    pub fn from_parts(
        unlocked_rows: Vec<(u32, u32)>,
        unlocked_cols: Vec<(u32, u32)>,
        unlocked_cells: Vec<(u32, u32, u32)>,
        locked_cells: Vec<(u32, u32, u32)>,
    ) -> Self {
        Self {
            unlocked_rows,
            unlocked_cols,
            unlocked_cells,
            locked_cells,
        }
    }

    pub fn is_unlocked(&self, row: u32, col: u32) -> bool {
        if cell_in_runs(&self.locked_cells, row, col) {
            return false;
        }
        if cell_in_runs(&self.unlocked_cells, row, col) {
            return true;
        }
        run_contains(&self.unlocked_rows, row) || run_contains(&self.unlocked_cols, col)
    }

    pub fn is_locked(&self, row: u32, col: u32) -> bool {
        !self.is_unlocked(row, col)
    }

    pub fn heap_bytes(&self) -> usize {
        (self.unlocked_rows.len() + self.unlocked_cols.len()) * 8
            + (self.unlocked_cells.len() + self.locked_cells.len()) * 12
    }

    pub fn shifted(&self, edit: &super::AxisEdit) -> Self {
        let mut out = self.clone();
        match edit.axis {
            super::Axis::Row => {
                out.unlocked_rows = super::shift_runs(&self.unlocked_rows, edit);
                out.unlocked_cells = shift_cell_runs_rows(&self.unlocked_cells, edit);
                out.locked_cells = shift_cell_runs_rows(&self.locked_cells, edit);
            }
            super::Axis::Col => {
                out.unlocked_cols = super::shift_runs(&self.unlocked_cols, edit);
                out.unlocked_cells = shift_cell_runs_cols(&self.unlocked_cells, edit);
                out.locked_cells = shift_cell_runs_cols(&self.locked_cells, edit);
            }
        }
        out
    }
}

fn shift_cell_runs_rows(runs: &[(u32, u32, u32)], edit: &super::AxisEdit) -> Vec<(u32, u32, u32)> {
    let mut out = Vec::with_capacity(runs.len());
    for &(r, c0, c1) in runs {
        let Some(nr) = edit.map_index(r) else {
            continue;
        };
        out.push((nr, c0, c1));
    }
    out
}

fn shift_cell_runs_cols(runs: &[(u32, u32, u32)], edit: &super::AxisEdit) -> Vec<(u32, u32, u32)> {
    let mut out = Vec::with_capacity(runs.len());
    for &(r, c0, c1) in runs {
        for (nc0, nc1) in super::shift_runs(&[(c0, c1)], edit) {
            out.push((r, nc0, nc1));
        }
    }
    out
}

#[inline]
fn run_contains(runs: &[(u32, u32)], target: u32) -> bool {
    let idx = runs.partition_point(|&(first, _)| first <= target);
    idx > 0 && runs[idx - 1].1 >= target
}

#[inline]
fn cell_in_runs(runs: &[(u32, u32, u32)], row: u32, col: u32) -> bool {
    runs.iter()
        .any(|&(r, c0, c1)| r == row && col >= c0 && col <= c1)
}

fn push_cell_run(runs: &mut Vec<(u32, u32, u32)>, row: u32, col: u32) {
    if let Some((r, _, last_c)) = runs.last_mut() {
        if *r == row && col <= last_c.saturating_add(1) {
            *last_c = (*last_c).max(col);
            return;
        }
    }
    runs.push((row, col, col));
}

const DEFAULT_RELEASE: &str = "16.0";

/// Workbook-level metadata exposed to `CELL` and `INFO` formulas (PD-331).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct WorkbookMeta {
    pub file_name: String,
    pub directory: Option<String>,
    pub release: Option<String>,
    pub osversion: Option<String>,
}

impl WorkbookMeta {
    #[inline]
    pub fn effective_release(&self) -> &str {
        self.release
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(DEFAULT_RELEASE)
    }

    #[inline]
    pub fn effective_osversion(&self) -> &str {
        if let Some(custom) = self
            .osversion
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return custom;
        }
        default_osversion()
    }

    pub fn directory_with_sep(&self) -> String {
        let Some(raw) = self
            .directory
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            return String::new();
        };
        if raw.ends_with('/') || raw.ends_with('\\') {
            raw.to_string()
        } else if raw.contains('\\') {
            format!("{raw}\\")
        } else {
            format!("{raw}/")
        }
    }

    pub fn filename_for_sheet(&self, sheet_name: &str) -> String {
        let file = self.file_name.trim();
        if file.is_empty() {
            return String::new();
        }
        format!("{}[{}]{}", self.directory_with_sep(), file, sheet_name)
    }

    pub fn qualified_address(&self, sheet_name: &str, coord: PackedCellCoordinate) -> String {
        let col_label = PackedCellCoordinate::format_col_label(coord.col());
        let addr = format!("${col_label}${}", coord.row() + 1);
        let file = self.file_name.trim();
        if file.is_empty() {
            return format!("{}!{addr}", super::quote_sheet_name(sheet_name));
        }
        let file_needs_quotes = !file
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'.');
        let needs_quotes = sheet_name_needs_quotes(sheet_name) || file_needs_quotes;
        if needs_quotes {
            let escaped_file = file.replace('\'', "''");
            let escaped_sheet = sheet_name.replace('\'', "''");
            format!("'[{escaped_file}]{escaped_sheet}'!{addr}")
        } else {
            format!("[{file}]{sheet_name}!{addr}")
        }
    }
}

#[inline]
const fn default_osversion() -> &'static str {
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        "Macintosh (ARM64) 14.00"
    }
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    {
        "Macintosh (Intel) 14.00"
    }
    #[cfg(all(
        target_os = "macos",
        not(any(target_arch = "aarch64", target_arch = "x86_64"))
    ))]
    {
        "Macintosh 14.00"
    }
    #[cfg(target_os = "windows")]
    {
        "Windows (64-bit) NT 10.00"
    }
    #[cfg(target_os = "linux")]
    {
        "Linux"
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        "Unknown"
    }
}

/// Per-sheet cell formats, alignments, lock mask, column widths, and scroll origin (PD-331).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SheetCellMeta {
    pub num_fmts: CellMap<u16>,
    pub custom_num_fmts: Vec<String>,
    pub h_aligns: CellMap<HAlign>,
    pub lock: SheetLock,
    pub col_widths_px: BTreeMap<u32, u32>,
    pub default_col_px: u32,
    pub digit_px: u32,
    pub hidden_cols: Vec<(u32, u32)>,
    pub origin: (u32, u32),
}

impl Default for SheetCellMeta {
    fn default() -> Self {
        Self {
            num_fmts: CellMap::default(),
            custom_num_fmts: Vec::new(),
            h_aligns: CellMap::default(),
            lock: SheetLock::default(),
            col_widths_px: BTreeMap::new(),
            default_col_px: DEFAULT_COL_PX,
            digit_px: STANDARD_DIGIT_PX,
            hidden_cols: Vec::new(),
            origin: (0, 0),
        }
    }
}

impl SheetCellMeta {
    pub fn from_styling(styling: &SheetStyling) -> Self {
        let mut num_fmts = CellMap::default();
        let mut h_aligns = CellMap::default();
        let mut unlocked_cells = Vec::new();
        let mut locked_cells = Vec::new();
        for (&(r, c), style) in &styling.cells {
            if let Ok(coord) = PackedCellCoordinate::new(r, c) {
                if style.num_fmt != 0 {
                    num_fmts.insert(coord, style.num_fmt);
                }
                if style.h_align != HAlign::General {
                    h_aligns.insert(coord, style.h_align);
                }
            }
            if style.unlocked {
                push_cell_run(&mut unlocked_cells, r, c);
            } else if style.force_locked {
                push_cell_run(&mut locked_cells, r, c);
            }
        }
        let digit_px = styling
            .default_font
            .as_ref()
            .map_or(STANDARD_DIGIT_PX, DefaultFont::digit_px)
            .clamp(1, MAX_DIGIT_PX);
        Self {
            num_fmts,
            custom_num_fmts: (*styling.num_fmts).clone(),
            h_aligns,
            lock: SheetLock::from_parts(
                styling.unlocked_rows.clone(),
                styling.unlocked_cols.clone(),
                unlocked_cells,
                locked_cells,
            ),
            col_widths_px: styling.columns.clone(),
            default_col_px: styling.default_col_px(),
            digit_px,
            hidden_cols: styling.hidden_cols.clone(),
            origin: styling.view.top_left,
        }
    }

    pub fn format_code_at(&self, coord: PackedCellCoordinate) -> Option<&str> {
        let id = *self.num_fmts.get(&coord)?;
        resolve_code(id, &self.custom_num_fmts)
    }

    #[inline]
    pub fn h_align(&self, coord: PackedCellCoordinate) -> HAlign {
        self.h_aligns
            .get(&coord)
            .copied()
            .unwrap_or(HAlign::General)
    }

    #[inline]
    pub fn is_locked(&self, coord: PackedCellCoordinate) -> bool {
        !self.lock.is_unlocked(coord.row(), coord.col())
    }

    pub fn col_width_info(&self, col: u32) -> (u32, bool) {
        let hidden = {
            let idx = self.hidden_cols.partition_point(|&(first, _)| first <= col);
            idx > 0 && self.hidden_cols[idx - 1].1 >= col
        };
        if hidden {
            return (0, false);
        }
        let (px, is_default) = match self.col_widths_px.get(&col).copied() {
            Some(0) => return (0, false),
            Some(explicit) => (explicit, false),
            None => (self.default_col_px, true),
        };
        let digit = self.digit_px.clamp(1, MAX_DIGIT_PX);
        let chars = if px < digit + 5 {
            f64::from(px) / f64::from(digit + 5)
        } else {
            f64::from(px - 5) / f64::from(digit)
        };
        (chars.round() as u32, is_default)
    }

    pub fn origin_text(&self) -> String {
        let col = PackedCellCoordinate::format_col_label(self.origin.1);
        format!("$A:${col}${}", self.origin.0 + 1)
    }

    pub fn heap_bytes(&self) -> usize {
        self.num_fmts.len() * 16
            + self.h_aligns.len() * 16
            + self.custom_num_fmts.iter().map(String::len).sum::<usize>()
            + self.lock.heap_bytes()
            + self.col_widths_px.len() * 16
            + self.hidden_cols.len() * 8
    }

    pub fn shifted(&self, edit: &super::AxisEdit) -> Self {
        let mut num_fmts = CellMap::default();
        for (&coord, &id) in &self.num_fmts {
            if let Some(next) = edit.map_coord(coord) {
                num_fmts.insert(next, id);
            }
        }
        let mut h_aligns = CellMap::default();
        for (&coord, &align) in &self.h_aligns {
            if let Some(next) = edit.map_coord(coord) {
                h_aligns.insert(next, align);
            }
        }
        let col_widths_px = if edit.axis == super::Axis::Col {
            super::shift_widths(&self.col_widths_px, edit)
        } else {
            self.col_widths_px.clone()
        };
        let hidden_cols = if edit.axis == super::Axis::Col {
            super::shift_runs(&self.hidden_cols, edit)
        } else {
            self.hidden_cols.clone()
        };
        Self {
            num_fmts,
            custom_num_fmts: self.custom_num_fmts.clone(),
            h_aligns,
            lock: self.lock.shifted(edit),
            col_widths_px,
            default_col_px: self.default_col_px,
            digit_px: self.digit_px,
            hidden_cols,
            origin: self.origin,
        }
    }
}

/// Normalizes ODF OpenFormula (`of:=SUM([.A1:.B2])`) to standard A1 formula syntax via `xlsx6`.
pub fn normalize_open_formula_references(formula: &str) -> String {
    let trimmed = formula.trim();
    if trimmed.starts_with("of:=") || trimmed.starts_with("oooc:=") || trimmed.contains("[.") {
        xlsx6::formats::openformula_to_excel_full(trimmed)
    } else {
        trimmed.to_string()
    }
}

/// Case-insensitive spreadsheet wildcard match (`*`, `?`, `~` escape) backed by `xlsx6::grid`.
#[inline]
pub fn wildcard_match(text: &str, pattern: &str) -> bool {
    excel_wildcard_match_case_insensitive(pattern, text)
}

/// Allocating baseline for wildcard benchmark comparison (`bench` feature / tests only).
#[cfg(any(test, feature = "bench"))]
pub fn wildcard_match_alloc_baseline(text: &str, pattern: &str) -> bool {
    let p_chars: Vec<char> = pattern.to_lowercase().chars().collect();
    let t_chars: Vec<char> = text.to_lowercase().chars().collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let (mut star_p, mut star_t) = (None, 0usize);
    while ti < t_chars.len() {
        if pi < p_chars.len() && p_chars[pi] == '~' && pi + 1 < p_chars.len() {
            if p_chars[pi + 1] == t_chars[ti] {
                pi += 2;
                ti += 1;
                continue;
            }
        } else if pi < p_chars.len() && (p_chars[pi] == '?' || p_chars[pi] == t_chars[ti]) {
            pi += 1;
            ti += 1;
            continue;
        } else if pi < p_chars.len() && p_chars[pi] == '*' {
            star_p = Some(pi);
            star_t = ti;
            pi += 1;
            continue;
        }
        if let Some(sp) = star_p {
            pi = sp + 1;
            star_t += 1;
            ti = star_t;
        } else {
            return false;
        }
    }
    while pi < p_chars.len() && p_chars[pi] == '*' {
        pi += 1;
    }
    pi == p_chars.len()
}
