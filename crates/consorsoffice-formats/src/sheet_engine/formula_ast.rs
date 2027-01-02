//! Standalone spreadsheet formula AST, parser, A1 stringifier, structural reference displacer,
//! wildcard matcher, and ECMA-376 1900/1904 date serial helpers (backed by `ironcalc_base::formatter::dates`).
//!
//! Enforces Fail-Closed recursion depth and token limits on all untrusted formula inputs.

use std::time::{SystemTime, UNIX_EPOCH};

use ironcalc_base::formatter::dates as ic_dates;
use ironcalc_base::types::DateSystem as IcDateSystem;

use super::axis::quote_sheet_name;

pub const EXCEL_MAX_ROWS: u32 = 1_048_576;
pub const EXCEL_MAX_COLS: u16 = 16_384;
const MAX_FORMULA_BYTES: usize = 65_536;
const MAX_PARSE_DEPTH: usize = 128;
const MAX_TOKENS: usize = 8_192;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct SheetId(pub u16);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct CellAddr {
    pub row: u32,
    pub col: u16,
}

impl CellAddr {
    pub fn new(row: u32, col: u16) -> Result<Self, ()> {
        if row == 0 || row > EXCEL_MAX_ROWS || col == 0 || col > EXCEL_MAX_COLS {
            return Err(());
        }
        Ok(Self { row, col })
    }

    #[allow(dead_code, reason = "formula address formatter")]
    pub fn to_a1(self) -> String {
        format!("{}{}", col_to_letters(self.col), self.row)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct AnchorAddr {
    pub addr: CellAddr,
    pub lock_row: bool,
    pub lock_col: bool,
}

impl AnchorAddr {
    #[allow(dead_code, reason = "formula address formatter")]
    pub fn to_a1(self) -> String {
        let mut out = String::new();
        if self.lock_col {
            out.push('$');
        }
        out.push_str(&col_to_letters(self.addr.col));
        if self.lock_row {
            out.push('$');
        }
        out.push_str(&self.addr.row.to_string());
        out
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct CellRect {
    pub min_row: u32,
    pub max_row: u32,
    pub min_col: u16,
    pub max_col: u16,
}

impl CellRect {
    #[inline]
    #[allow(dead_code, reason = "formula rectangle containment helper")]
    pub fn contains(self, addr: CellAddr) -> bool {
        addr.row >= self.min_row
            && addr.row <= self.max_row
            && addr.col >= self.min_col
            && addr.col <= self.max_col
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CalcError {
    Div0,
    Na,
    Name,
    Null,
    Num,
    Ref,
    Value,
    Spill,
    Calc,
    Cycle,
    Blocked,
    Connect,
    Field,
    GettingData,
    Unknown,
}

impl CalcError {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Div0 => "#DIV/0!",
            Self::Na => "#N/A",
            Self::Name => "#NAME?",
            Self::Null => "#NULL!",
            Self::Num | Self::Cycle => "#NUM!",
            Self::Ref => "#REF!",
            Self::Value => "#VALUE!",
            Self::Spill => "#SPILL!",
            Self::Calc => "#CALC!",
            Self::Blocked => "#BLOCKED!",
            Self::Connect => "#CONNECT!",
            Self::Field => "#FIELD!",
            Self::GettingData => "#GETTING_DATA",
            Self::Unknown => "#UNKNOWN!",
        }
    }

    pub fn from_code(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_uppercase().as_str() {
            "#DIV/0!" => Some(Self::Div0),
            "#N/A" => Some(Self::Na),
            "#NAME?" => Some(Self::Name),
            "#NULL!" => Some(Self::Null),
            "#NUM!" => Some(Self::Num),
            "#REF!" => Some(Self::Ref),
            "#VALUE!" => Some(Self::Value),
            "#SPILL!" => Some(Self::Spill),
            "#CALC!" => Some(Self::Calc),
            "#CYCLE!" | "#CIRC!" => Some(Self::Cycle),
            "#BLOCKED!" => Some(Self::Blocked),
            "#CONNECT!" => Some(Self::Connect),
            "#FIELD!" => Some(Self::Field),
            "#GETTING_DATA" => Some(Self::GettingData),
            "#UNKNOWN!" => Some(Self::Unknown),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DateSystem {
    Excel1900,
    Excel1904,
}

impl DateSystem {
    fn to_ironcalc(self) -> IcDateSystem {
        match self {
            Self::Excel1900 => IcDateSystem::Excel1900,
            Self::Excel1904 => IcDateSystem::Excel1904,
        }
    }
}

/// Converts a spreadsheet date serial number to `(year, month, day)` via `ironcalc_base::formatter::dates`.
pub fn serial_to_ymd_with_system(serial: f64, sys: DateSystem) -> Result<(i32, u32, u32), ()> {
    if !serial.is_finite() || !(0.0..=2_958_466.0).contains(&serial) {
        return Err(());
    }
    let day = serial.floor() as i64;
    if day == 0 && sys == DateSystem::Excel1900 {
        return Ok((1900, 1, 0));
    }
    let ymd = ic_dates::serial_to_ymd(day, sys.to_ironcalc()).map_err(|_| ())?;
    Ok((ymd.year, ymd.month, ymd.day))
}

/// Converts `(year, month, day)` to an ECMA-376 serial day number via `ironcalc_base::formatter::dates`.
#[allow(dead_code, reason = "date serial conversion helper")]
pub fn ymd_to_serial_with_system(y: i32, m: u32, d: u32, sys: DateSystem) -> Result<i64, ()> {
    ic_dates::ymd_to_serial(d, m, y, sys.to_ironcalc()).map_err(|_| ())
}

/// Current UTC serial timestamp under `sys`.
pub fn current_now_serial_with_system(sys: DateSystem) -> f64 {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0.0, |d| d.as_secs_f64());
    let days_since_unix = secs / 86_400.0;
    // Unix epoch 1970-01-01 = 25569 in 1900 date system, 24107 in 1904 date system.
    let epoch_offset = match sys {
        DateSystem::Excel1900 => 25_569.0,
        DateSystem::Excel1904 => 24_107.0,
    };
    epoch_offset + days_since_unix
}

/// Converts a 1-based column index (`1..=16384`) to A1 column letters (`A..=XFD`).
pub fn col_to_letters(mut col: u16) -> String {
    if col == 0 {
        return String::new();
    }
    let mut buf = [0u8; 4];
    let mut len = 0usize;
    while col > 0 {
        let rem = (col - 1) % 26;
        buf[len] = b'A' + (rem as u8);
        len += 1;
        col = (col - 1) / 26;
    }
    buf[..len].reverse();
    String::from_utf8(buf[..len].to_vec()).unwrap_or_default()
}

/// Parses A1 column letters (`A..=XFD`) into a 1-based column index.
pub fn letters_to_col(s: &str) -> Option<u16> {
    if s.is_empty() || s.len() > 3 || !s.bytes().all(|b| b.is_ascii_alphabetic()) {
        return None;
    }
    let mut acc = 0u32;
    for b in s.bytes() {
        let d = u32::from(b.to_ascii_uppercase() - b'A') + 1;
        acc = acc * 26 + d;
    }
    (1..=u32::from(EXCEL_MAX_COLS))
        .contains(&acc)
        .then_some(acc as u16)
}

/// Total-order bit representation for `f64` where `-0.0 == +0.0` and `NaN` sorts last.
#[inline]
pub fn canonical_f64_order_bits(x: f64) -> u64 {
    if x.is_nan() {
        return u64::MAX;
    }
    let v = if x == 0.0 { 0.0 } else { x };
    let bits = v.to_bits();
    if (bits >> 63) != 0 {
        !bits
    } else {
        bits ^ (1u64 << 63)
    }
}

/// Case-insensitive spreadsheet wildcard match (`*`, `?`, `~` escape).
/// Iterative O(N*M) with zero recursion and bounded backtracking.
pub fn wildcard_match_case_insensitive(pattern: &str, text: &str) -> bool {
    let p_chars: Vec<char> = pattern.chars().collect();
    let t_chars: Vec<char> = text.chars().collect();

    // Parse pattern into tokens: Star, Any, Literal(char)
    #[derive(Clone, Copy)]
    enum PatTok {
        Star,
        Any,
        Lit(char),
    }
    let mut toks: Vec<PatTok> = Vec::with_capacity(p_chars.len());
    let mut i = 0usize;
    while i < p_chars.len() {
        match p_chars[i] {
            '~' if i + 1 < p_chars.len() => {
                toks.push(PatTok::Lit(p_chars[i + 1]));
                i += 2;
            }
            '*' => {
                if !matches!(toks.last(), Some(PatTok::Star)) {
                    toks.push(PatTok::Star);
                }
                i += 1;
            }
            '?' => {
                toks.push(PatTok::Any);
                i += 1;
            }
            ch => {
                toks.push(PatTok::Lit(ch));
                i += 1;
            }
        }
    }

    let char_eq_ci = |a: char, b: char| -> bool {
        if a.is_ascii() && b.is_ascii() {
            a.eq_ignore_ascii_case(&b)
        } else {
            a.to_lowercase().eq(b.to_lowercase())
        }
    };

    let mut pi = 0usize;
    let mut ti = 0usize;
    let mut star_pi: Option<usize> = None;
    let mut star_ti: usize = 0;

    while ti < t_chars.len() {
        if pi < toks.len() {
            match toks[pi] {
                PatTok::Star => {
                    star_pi = Some(pi);
                    star_ti = ti;
                    pi += 1;
                    continue;
                }
                PatTok::Any => {
                    pi += 1;
                    ti += 1;
                    continue;
                }
                PatTok::Lit(c) if char_eq_ci(c, t_chars[ti]) => {
                    pi += 1;
                    ti += 1;
                    continue;
                }
                _ => {}
            }
        }
        if let Some(sp) = star_pi {
            star_ti += 1;
            ti = star_ti;
            pi = sp + 1;
        } else {
            return false;
        }
    }

    while pi < toks.len() && matches!(toks[pi], PatTok::Star) {
        pi += 1;
    }
    pi == toks.len()
}

pub fn unquote_sheet_name(raw: &str) -> String {
    let s = raw.trim();
    if s.len() >= 2 && s.starts_with('\'') && s.ends_with('\'') {
        s[1..s.len() - 1].replace("''", "'")
    } else {
        s.to_string()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SheetQual {
    Local,
    Named(String),
}

impl SheetQual {
    fn format_prefix(&self) -> String {
        match self {
            Self::Local => String::new(),
            Self::Named(s) => {
                if let Some((a, b)) = s.split_once(':') {
                    let needs = a.contains(' ')
                        || b.contains(' ')
                        || !a.is_ascii()
                        || !b.is_ascii()
                        || a.contains('\'')
                        || b.contains('\'');
                    if needs {
                        format!("'{}:{}'!", a.replace('\'', "''"), b.replace('\'', "''"))
                    } else {
                        format!("{a}:{b}!")
                    }
                } else {
                    format!("{}!", quote_sheet_name(s))
                }
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BinOp {
    Add,
    Sub,
    Mul,
    Div,
    Pow,
    Concat,
    Eq,
    Ne,
    Lt,
    Le,
    Gt,
    Ge,
}

impl BinOp {
    fn as_str(self) -> &'static str {
        match self {
            Self::Add => "+",
            Self::Sub => "-",
            Self::Mul => "*",
            Self::Div => "/",
            Self::Pow => "^",
            Self::Concat => "&",
            Self::Eq => "=",
            Self::Ne => "<>",
            Self::Lt => "<",
            Self::Le => "<=",
            Self::Gt => ">",
            Self::Ge => ">=",
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum Expr {
    Number(f64),
    Text(String),
    Bool(bool),
    ErrorLit(CalcError),
    Omitted,
    Cell(SheetQual, AnchorAddr),
    Range(SheetQual, AnchorAddr, AnchorAddr),
    FullColRange(SheetQual, (u16, bool), (u16, bool)),
    FullRowRange(SheetQual, (u32, bool), (u32, bool)),
    SpillRef(SheetQual, AnchorAddr),
    NamedRef(String),
    StructuredRef(String),
    UnaryPlus(Box<Expr>),
    UnaryNeg(Box<Expr>),
    Percent(Box<Expr>),
    Paren(Box<Expr>),
    ImplicitIntersect(Box<Expr>),
    Binary(BinOp, Box<Expr>, Box<Expr>),
    Call(String, Vec<Expr>),
    Invoke(Box<Expr>, Vec<Expr>),
    ArrayLit(Vec<Vec<Expr>>),
    RefUnion(Vec<Expr>),
    RefIntersect(Box<Expr>, Box<Expr>),
    DynamicRange(Box<Expr>, Box<Expr>),
}

// ---------------------------------------------------------------------------
// Lexer
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq)]
enum Tok {
    Number(f64),
    Text(String),
    Error(CalcError),
    Ident(String),
    QuotedSheet(String),
    Structured(String),
    LParen,
    RParen,
    LBrace,
    RBrace,
    Comma,
    Semi,
    Colon,
    Bang,
    Hash,
    At,
    Plus,
    Minus,
    Star,
    Slash,
    Caret,
    Amp,
    Percent,
    Eq,
    Ne,
    Lt,
    Le,
    Gt,
    Ge,
    Space,
}

fn is_ident_start(ch: char) -> bool {
    ch.is_alphabetic()
        || ch == '_'
        || ch == '$'
        || ch == '\\'
        || (!ch.is_ascii() && !ch.is_whitespace())
}

fn is_ident_cont(ch: char) -> bool {
    ch.is_alphanumeric()
        || matches!(ch, '_' | '$' | '.' | '\\' | '?')
        || (!ch.is_ascii() && !ch.is_whitespace())
}

fn lex_formula(src: &str) -> Result<Vec<Tok>, CalcError> {
    if src.len() > MAX_FORMULA_BYTES {
        return Err(CalcError::Value);
    }
    let bytes = src.as_bytes();
    let mut out = Vec::new();
    let mut i = 0usize;

    while i < bytes.len() {
        if out.len() >= MAX_TOKENS {
            return Err(CalcError::Value);
        }
        let b = bytes[i];
        match b {
            b' ' | b'\t' | b'\r' | b'\n' => {
                while i < bytes.len() && matches!(bytes[i], b' ' | b'\t' | b'\r' | b'\n') {
                    i += 1;
                }
                out.push(Tok::Space);
            }
            b'"' => {
                i += 1;
                let mut s = String::new();
                let mut closed = false;
                while i < bytes.len() {
                    if bytes[i] == b'"' {
                        if i + 1 < bytes.len() && bytes[i + 1] == b'"' {
                            s.push('"');
                            i += 2;
                        } else {
                            i += 1;
                            closed = true;
                            break;
                        }
                    } else {
                        let ch = src[i..].chars().next().ok_or(CalcError::Value)?;
                        s.push(ch);
                        i += ch.len_utf8();
                    }
                }
                if !closed {
                    return Err(CalcError::Value);
                }
                out.push(Tok::Text(s));
            }
            b'\'' => {
                i += 1;
                let mut s = String::new();
                let mut closed = false;
                while i < bytes.len() {
                    if bytes[i] == b'\'' {
                        if i + 1 < bytes.len() && bytes[i + 1] == b'\'' {
                            s.push('\'');
                            i += 2;
                        } else {
                            i += 1;
                            closed = true;
                            break;
                        }
                    } else {
                        let ch = src[i..].chars().next().ok_or(CalcError::Value)?;
                        s.push(ch);
                        i += ch.len_utf8();
                    }
                }
                if !closed {
                    return Err(CalcError::Value);
                }
                out.push(Tok::QuotedSheet(s));
            }
            b'#' => {
                // Either an error literal (#REF!, #N/A, #DIV/0!, #GETTING_DATA, ...) or spill operator `#`
                let start = i;
                let prev_is_ref = matches!(
                    out.iter().rev().find(|t| !matches!(t, Tok::Space)),
                    Some(Tok::Ident(_) | Tok::RParen | Tok::Structured(_))
                );
                if prev_is_ref && (i + 1 >= bytes.len() || !bytes[i + 1].is_ascii_alphabetic()) {
                    i += 1;
                    out.push(Tok::Hash);
                } else {
                    let mut j = i + 1;
                    while j < bytes.len()
                        && (bytes[j].is_ascii_alphanumeric()
                            || matches!(bytes[j], b'/' | b'_' | b'!' | b'?'))
                    {
                        let stop = bytes[j] == b'!' || bytes[j] == b'?';
                        j += 1;
                        if stop {
                            break;
                        }
                    }
                    let slice = &src[start..j];
                    if let Some(err) = CalcError::from_code(slice) {
                        i = j;
                        out.push(Tok::Error(err));
                    } else {
                        i += 1;
                        out.push(Tok::Hash);
                    }
                }
            }
            b'[' => {
                // Structured reference bracket block `[...]` (may nest `[[#Headers],[Col]]`)
                let start = i;
                let mut depth = 0usize;
                while i < bytes.len() {
                    if bytes[i] == b'\'' && i + 1 < bytes.len() {
                        i += 2;
                        continue;
                    }
                    if bytes[i] == b'[' {
                        depth += 1;
                    } else if bytes[i] == b']' {
                        depth = depth.saturating_sub(1);
                        if depth == 0 {
                            i += 1;
                            break;
                        }
                    }
                    i += 1;
                }
                if depth != 0 {
                    return Err(CalcError::Value);
                }
                out.push(Tok::Structured(src[start..i].to_string()));
            }
            b'(' => {
                i += 1;
                out.push(Tok::LParen);
            }
            b')' => {
                i += 1;
                out.push(Tok::RParen);
            }
            b'{' => {
                i += 1;
                out.push(Tok::LBrace);
            }
            b'}' => {
                i += 1;
                out.push(Tok::RBrace);
            }
            b',' => {
                i += 1;
                out.push(Tok::Comma);
            }
            b';' => {
                i += 1;
                out.push(Tok::Semi);
            }
            b':' => {
                i += 1;
                out.push(Tok::Colon);
            }
            b'!' => {
                i += 1;
                out.push(Tok::Bang);
            }
            b'@' => {
                i += 1;
                out.push(Tok::At);
            }
            b'+' => {
                i += 1;
                out.push(Tok::Plus);
            }
            b'-' => {
                i += 1;
                out.push(Tok::Minus);
            }
            b'*' => {
                i += 1;
                out.push(Tok::Star);
            }
            b'/' => {
                i += 1;
                out.push(Tok::Slash);
            }
            b'^' => {
                i += 1;
                out.push(Tok::Caret);
            }
            b'&' => {
                i += 1;
                out.push(Tok::Amp);
            }
            b'%' => {
                i += 1;
                out.push(Tok::Percent);
            }
            b'=' => {
                i += 1;
                out.push(Tok::Eq);
            }
            b'<' => {
                if i + 1 < bytes.len() && bytes[i + 1] == b'=' {
                    i += 2;
                    out.push(Tok::Le);
                } else if i + 1 < bytes.len() && bytes[i + 1] == b'>' {
                    i += 2;
                    out.push(Tok::Ne);
                } else {
                    i += 1;
                    out.push(Tok::Lt);
                }
            }
            b'>' => {
                if i + 1 < bytes.len() && bytes[i + 1] == b'=' {
                    i += 2;
                    out.push(Tok::Ge);
                } else {
                    i += 1;
                    out.push(Tok::Gt);
                }
            }
            b'0'..=b'9' => {
                let start = i;
                while i < bytes.len() && bytes[i].is_ascii_digit() {
                    i += 1;
                }
                if i < bytes.len() && bytes[i] == b'.' {
                    i += 1;
                    while i < bytes.len() && bytes[i].is_ascii_digit() {
                        i += 1;
                    }
                }
                if i < bytes.len() && matches!(bytes[i], b'e' | b'E') {
                    let save = i;
                    i += 1;
                    if i < bytes.len() && matches!(bytes[i], b'+' | b'-') {
                        i += 1;
                    }
                    let exp_start = i;
                    while i < bytes.len() && bytes[i].is_ascii_digit() {
                        i += 1;
                    }
                    if i == exp_start {
                        i = save;
                    }
                }
                // Check if this is actually a sheet name starting with digits followed by `!` (e.g. `2025!A1`) or row range
                let slice = &src[start..i];
                let n = slice.parse::<f64>().map_err(|_| CalcError::Value)?;
                if !n.is_finite() {
                    return Err(CalcError::Num);
                }
                out.push(Tok::Number(n));
            }
            b'.' if i + 1 < bytes.len() && bytes[i + 1].is_ascii_digit() => {
                let start = i;
                i += 1;
                while i < bytes.len() && bytes[i].is_ascii_digit() {
                    i += 1;
                }
                if i < bytes.len() && matches!(bytes[i], b'e' | b'E') {
                    let save = i;
                    i += 1;
                    if i < bytes.len() && matches!(bytes[i], b'+' | b'-') {
                        i += 1;
                    }
                    let exp_start = i;
                    while i < bytes.len() && bytes[i].is_ascii_digit() {
                        i += 1;
                    }
                    if i == exp_start {
                        i = save;
                    }
                }
                let n = src[start..i].parse::<f64>().map_err(|_| CalcError::Value)?;
                out.push(Tok::Number(n));
            }
            _ => {
                let ch = src[i..].chars().next().ok_or(CalcError::Value)?;
                if is_ident_start(ch) {
                    let start = i;
                    i += ch.len_utf8();
                    while i < bytes.len() {
                        let c2 = src[i..].chars().next().ok_or(CalcError::Value)?;
                        if is_ident_cont(c2) {
                            i += c2.len_utf8();
                        } else {
                            break;
                        }
                    }
                    let word = &src[start..i];
                    // Attach immediate structured reference suffix `Table1[Col]`
                    if i < bytes.len() && bytes[i] == b'[' {
                        let mut depth = 0usize;
                        let mut j = i;
                        while j < bytes.len() {
                            if bytes[j] == b'\'' && j + 1 < bytes.len() {
                                j += 2;
                                continue;
                            }
                            if bytes[j] == b'[' {
                                depth += 1;
                            } else if bytes[j] == b']' {
                                depth = depth.saturating_sub(1);
                                if depth == 0 {
                                    j += 1;
                                    break;
                                }
                            }
                            j += 1;
                        }
                        if depth == 0 {
                            let full = src[start..j].to_string();
                            i = j;
                            out.push(Tok::Structured(full));
                            continue;
                        }
                    }
                    out.push(Tok::Ident(word.to_string()));
                } else {
                    return Err(CalcError::Value);
                }
            }
        }
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// Parser
// ---------------------------------------------------------------------------

fn parse_anchor_addr(ident: &str) -> Option<AnchorAddr> {
    let bytes = ident.as_bytes();
    let mut i = 0usize;
    let lock_col = if i < bytes.len() && bytes[i] == b'$' {
        i += 1;
        true
    } else {
        false
    };
    let col_start = i;
    while i < bytes.len() && bytes[i].is_ascii_alphabetic() {
        i += 1;
    }
    if i == col_start || i - col_start > 3 {
        return None;
    }
    let col = letters_to_col(&ident[col_start..i])?;
    let lock_row = if i < bytes.len() && bytes[i] == b'$' {
        i += 1;
        true
    } else {
        false
    };
    let row_start = i;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        i += 1;
    }
    if i != bytes.len() || i == row_start {
        return None;
    }
    let row = ident[row_start..i].parse::<u32>().ok()?;
    let addr = CellAddr::new(row, col).ok()?;
    Some(AnchorAddr {
        addr,
        lock_row,
        lock_col,
    })
}

fn parse_col_ref(ident: &str) -> Option<(u16, bool)> {
    let (lock, rest) = match ident.strip_prefix('$') {
        Some(r) => (true, r),
        None => (false, ident),
    };
    let col = letters_to_col(rest)?;
    Some((col, lock))
}

fn parse_row_ref_tok(tok: &Tok) -> Option<(u32, bool)> {
    match tok {
        Tok::Number(n)
            if n.is_finite()
                && *n >= 1.0
                && *n <= f64::from(EXCEL_MAX_ROWS)
                && n.fract() == 0.0 =>
        {
            Some((*n as u32, false))
        }
        Tok::Ident(s) => {
            let rest = s.strip_prefix('$')?;
            if rest.is_empty() || !rest.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            let r = rest.parse::<u32>().ok()?;
            (1..=EXCEL_MAX_ROWS).contains(&r).then_some((r, true))
        }
        _ => None,
    }
}

struct Parser {
    toks: Vec<Tok>,
    pos: usize,
    depth: usize,
}

impl Parser {
    fn new(toks: Vec<Tok>) -> Self {
        Self {
            toks,
            pos: 0,
            depth: 0,
        }
    }

    fn skip_spaces(&mut self) {
        while matches!(self.toks.get(self.pos), Some(Tok::Space)) {
            self.pos += 1;
        }
    }

    fn peek(&self) -> Option<&Tok> {
        let mut p = self.pos;
        while matches!(self.toks.get(p), Some(Tok::Space)) {
            p += 1;
        }
        self.toks.get(p)
    }

    fn peek_raw(&self) -> Option<&Tok> {
        self.toks.get(self.pos)
    }

    fn bump(&mut self) -> Option<Tok> {
        self.skip_spaces();
        if self.pos < self.toks.len() {
            let t = self.toks[self.pos].clone();
            self.pos += 1;
            Some(t)
        } else {
            None
        }
    }

    fn enter(&mut self) -> Result<(), CalcError> {
        self.depth += 1;
        if self.depth > MAX_PARSE_DEPTH {
            return Err(CalcError::Value);
        }
        Ok(())
    }

    fn leave(&mut self) {
        self.depth = self.depth.saturating_sub(1);
    }

    fn parse_expr(&mut self) -> Result<Expr, CalcError> {
        self.enter()?;
        let res = self.parse_cmp();
        self.leave();
        res
    }

    fn parse_cmp(&mut self) -> Result<Expr, CalcError> {
        let mut lhs = self.parse_concat()?;
        let mut chain = 0usize;
        while let Some(op) = match self.peek() {
            Some(Tok::Eq) => Some(BinOp::Eq),
            Some(Tok::Ne) => Some(BinOp::Ne),
            Some(Tok::Lt) => Some(BinOp::Lt),
            Some(Tok::Le) => Some(BinOp::Le),
            Some(Tok::Gt) => Some(BinOp::Gt),
            Some(Tok::Ge) => Some(BinOp::Ge),
            _ => None,
        } {
            self.enter()?;
            chain += 1;
            let _ = self.bump();
            let rhs = self.parse_concat()?;
            lhs = Expr::Binary(op, Box::new(lhs), Box::new(rhs));
        }
        self.depth = self.depth.saturating_sub(chain);
        Ok(lhs)
    }

    fn parse_concat(&mut self) -> Result<Expr, CalcError> {
        let mut lhs = self.parse_add()?;
        let mut chain = 0usize;
        while matches!(self.peek(), Some(Tok::Amp)) {
            self.enter()?;
            chain += 1;
            let _ = self.bump();
            let rhs = self.parse_add()?;
            lhs = Expr::Binary(BinOp::Concat, Box::new(lhs), Box::new(rhs));
        }
        self.depth = self.depth.saturating_sub(chain);
        Ok(lhs)
    }

    fn parse_add(&mut self) -> Result<Expr, CalcError> {
        let mut lhs = self.parse_mul()?;
        let mut chain = 0usize;
        while let Some(op) = match self.peek() {
            Some(Tok::Plus) => Some(BinOp::Add),
            Some(Tok::Minus) => Some(BinOp::Sub),
            _ => None,
        } {
            self.enter()?;
            chain += 1;
            let _ = self.bump();
            let rhs = self.parse_mul()?;
            lhs = Expr::Binary(op, Box::new(lhs), Box::new(rhs));
        }
        self.depth = self.depth.saturating_sub(chain);
        Ok(lhs)
    }

    fn parse_mul(&mut self) -> Result<Expr, CalcError> {
        let mut lhs = self.parse_pow()?;
        let mut chain = 0usize;
        while let Some(op) = match self.peek() {
            Some(Tok::Star) => Some(BinOp::Mul),
            Some(Tok::Slash) => Some(BinOp::Div),
            _ => None,
        } {
            self.enter()?;
            chain += 1;
            let _ = self.bump();
            let rhs = self.parse_pow()?;
            lhs = Expr::Binary(op, Box::new(lhs), Box::new(rhs));
        }
        self.depth = self.depth.saturating_sub(chain);
        Ok(lhs)
    }

    fn parse_pow(&mut self) -> Result<Expr, CalcError> {
        let mut lhs = self.parse_postfix()?;
        let mut chain = 0usize;
        while matches!(self.peek(), Some(Tok::Caret)) {
            self.enter()?;
            chain += 1;
            let _ = self.bump();
            let rhs = self.parse_postfix()?;
            lhs = Expr::Binary(BinOp::Pow, Box::new(lhs), Box::new(rhs));
        }
        self.depth = self.depth.saturating_sub(chain);
        Ok(lhs)
    }

    fn parse_postfix(&mut self) -> Result<Expr, CalcError> {
        let mut expr = self.parse_unary()?;
        let mut chain = 0usize;
        loop {
            match self.peek() {
                Some(Tok::Percent) => {
                    self.enter()?;
                    chain += 1;
                    let _ = self.bump();
                    expr = Expr::Percent(Box::new(expr));
                }
                Some(Tok::LParen) => {
                    self.enter()?;
                    chain += 1;
                    // Immediate invocation e.g. `LAMBDA(x,x+1)(5)`
                    let args = self.parse_arg_list()?;
                    expr = Expr::Invoke(Box::new(expr), args);
                }
                _ => break,
            }
        }
        self.depth = self.depth.saturating_sub(chain);
        Ok(expr)
    }

    fn parse_unary(&mut self) -> Result<Expr, CalcError> {
        match self.peek() {
            Some(Tok::Plus) => {
                self.enter()?;
                let _ = self.bump();
                let res = self.parse_unary();
                self.leave();
                Ok(Expr::UnaryPlus(Box::new(res?)))
            }
            Some(Tok::Minus) => {
                self.enter()?;
                let _ = self.bump();
                let res = self.parse_unary();
                self.leave();
                Ok(Expr::UnaryNeg(Box::new(res?)))
            }
            Some(Tok::At) => {
                self.enter()?;
                let _ = self.bump();
                let res = self.parse_unary();
                self.leave();
                Ok(Expr::ImplicitIntersect(Box::new(res?)))
            }
            _ => self.parse_ref_intersect(),
        }
    }

    fn parse_ref_intersect(&mut self) -> Result<Expr, CalcError> {
        let mut lhs = self.parse_ref_range()?;
        let mut chain = 0usize;
        // Space intersection operator ONLY between two reference expressions
        loop {
            if matches!(self.peek_raw(), Some(Tok::Space)) && is_ref_expr(&lhs) {
                let save = self.pos;
                self.skip_spaces();
                let next_starts_ref = matches!(
                    self.toks.get(self.pos),
                    Some(Tok::Ident(_) | Tok::QuotedSheet(_) | Tok::LParen)
                );
                if next_starts_ref {
                    if let Ok(rhs) = self.parse_ref_range() {
                        if is_ref_expr(&rhs) {
                            self.enter()?;
                            chain += 1;
                            lhs = Expr::RefIntersect(Box::new(lhs), Box::new(rhs));
                            continue;
                        }
                    }
                }
                self.pos = save;
            }
            break;
        }
        self.depth = self.depth.saturating_sub(chain);
        Ok(lhs)
    }

    fn parse_ref_range(&mut self) -> Result<Expr, CalcError> {
        let lhs = self.parse_primary()?;
        if matches!(self.peek_raw(), Some(Tok::Colon)) {
            let save = self.pos;
            self.pos += 1; // consume `:`
                           // Try merging `Cell : Cell` -> `Range`, or `Row : Row` -> `FullRowRange`, or `Col : Col` -> `FullColRange`, or dynamic range.
            if let Ok(rhs) = self.parse_primary() {
                match (&lhs, &rhs) {
                    (Expr::Cell(q1, a1), Expr::Cell(SheetQual::Local, a2)) => {
                        return Ok(Expr::Range(q1.clone(), *a1, *a2));
                    }
                    (Expr::NamedRef(c1), Expr::NamedRef(c2)) => {
                        if let (Some(col1), Some(col2)) = (parse_col_ref(c1), parse_col_ref(c2)) {
                            return Ok(Expr::FullColRange(SheetQual::Local, col1, col2));
                        }
                    }
                    (Expr::Number(r1), Expr::Number(r2))
                        if r1.fract() == 0.0
                            && r2.fract() == 0.0
                            && *r1 >= 1.0
                            && *r2 >= 1.0
                            && *r1 <= f64::from(EXCEL_MAX_ROWS)
                            && *r2 <= f64::from(EXCEL_MAX_ROWS) =>
                    {
                        return Ok(Expr::FullRowRange(
                            SheetQual::Local,
                            (*r1 as u32, false),
                            (*r2 as u32, false),
                        ));
                    }
                    _ => {
                        return Ok(Expr::DynamicRange(Box::new(lhs), Box::new(rhs)));
                    }
                }
            }
            self.pos = save;
        }
        Ok(lhs)
    }

    fn parse_arg_list(&mut self) -> Result<Vec<Expr>, CalcError> {
        if !matches!(self.bump(), Some(Tok::LParen)) {
            return Err(CalcError::Value);
        }
        let mut args = Vec::new();
        self.skip_spaces();
        if matches!(self.peek(), Some(Tok::RParen)) {
            let _ = self.bump();
            return Ok(args);
        }
        loop {
            self.skip_spaces();
            if matches!(self.peek(), Some(Tok::Comma)) {
                args.push(Expr::Omitted);
                let _ = self.bump();
                continue;
            }
            if matches!(self.peek(), Some(Tok::RParen)) {
                args.push(Expr::Omitted);
                let _ = self.bump();
                break;
            }
            let arg = self.parse_expr()?;
            args.push(arg);
            match self.peek() {
                Some(Tok::Comma) => {
                    let _ = self.bump();
                }
                Some(Tok::RParen) => {
                    let _ = self.bump();
                    break;
                }
                _ => return Err(CalcError::Value),
            }
        }
        Ok(args)
    }

    fn try_parse_sheet_qualified(&mut self) -> Option<Result<Expr, CalcError>> {
        let save = self.pos;
        self.skip_spaces();

        // Patterns:
        //   'Sheet Name'!ref
        //   'Q1:Q2'!ref
        //   Sheet1!ref
        //   Q1:Q2!ref
        //   'Sheet 1':'Sheet 2'!ref
        let first_sheet = match self.toks.get(self.pos) {
            Some(Tok::QuotedSheet(s)) => {
                self.pos += 1;
                s.clone()
            }
            Some(Tok::Ident(s)) => {
                self.pos += 1;
                s.clone()
            }
            Some(Tok::Number(n)) if n.fract() == 0.0 && *n >= 0.0 => {
                self.pos += 1;
                format!("{}", *n as u64)
            }
            _ => {
                self.pos = save;
                return None;
            }
        };

        let sheet_name = if matches!(self.toks.get(self.pos), Some(Tok::Colon)) {
            let colon_pos = self.pos;
            self.pos += 1;
            let second = match self.toks.get(self.pos) {
                Some(Tok::QuotedSheet(s)) => {
                    self.pos += 1;
                    Some(s.clone())
                }
                Some(Tok::Ident(s)) => {
                    self.pos += 1;
                    Some(s.clone())
                }
                Some(Tok::Number(n)) if n.fract() == 0.0 && *n >= 0.0 => {
                    self.pos += 1;
                    Some(format!("{}", *n as u64))
                }
                _ => None,
            };
            if let (Some(s2), Some(Tok::Bang)) = (second, self.toks.get(self.pos)) {
                self.pos += 1;
                format!("{first_sheet}:{s2}")
            } else {
                self.pos = colon_pos;
                if matches!(self.toks.get(self.pos), Some(Tok::Bang)) {
                    self.pos += 1;
                    first_sheet
                } else {
                    self.pos = save;
                    return None;
                }
            }
        } else if matches!(self.toks.get(self.pos), Some(Tok::Bang)) {
            self.pos += 1;
            first_sheet
        } else {
            self.pos = save;
            return None;
        };

        let qual = SheetQual::Named(sheet_name.clone());
        // Now parse what follows `!`: Cell, Range, SpillRef, FullColRange, FullRowRange, Error, or Sheet!DefinedName
        if let Some(Tok::Error(e)) = self.toks.get(self.pos).cloned() {
            self.pos += 1;
            return Some(Ok(Expr::ErrorLit(e)));
        }

        // Row range like `Sheet1!$1:$5` or `Sheet1!1:5`
        if let Some(r1) = self.toks.get(self.pos).and_then(parse_row_ref_tok) {
            if matches!(self.toks.get(self.pos + 1), Some(Tok::Colon)) {
                if let Some(r2) = self.toks.get(self.pos + 2).and_then(parse_row_ref_tok) {
                    self.pos += 3;
                    return Some(Ok(Expr::FullRowRange(qual, r1, r2)));
                }
            }
        }

        let Some(Tok::Ident(tok1)) = self.toks.get(self.pos).cloned() else {
            self.pos = save;
            return Some(Err(CalcError::Value));
        };
        self.pos += 1;

        if let Some(a1) = parse_anchor_addr(&tok1) {
            if matches!(self.toks.get(self.pos), Some(Tok::Hash)) {
                self.pos += 1;
                return Some(Ok(Expr::SpillRef(qual, a1)));
            }
            if matches!(self.toks.get(self.pos), Some(Tok::Colon)) {
                if let Some(Tok::Ident(tok2)) = self.toks.get(self.pos + 1).cloned() {
                    if let Some(a2) = parse_anchor_addr(&tok2) {
                        self.pos += 2;
                        return Some(Ok(Expr::Range(qual, a1, a2)));
                    }
                }
            }
            return Some(Ok(Expr::Cell(qual, a1)));
        }

        // Full col range like `Sheet1!A:C` or `Sheet1!$A:$C`
        if let Some(c1) = parse_col_ref(&tok1) {
            if matches!(self.toks.get(self.pos), Some(Tok::Colon)) {
                if let Some(Tok::Ident(tok2)) = self.toks.get(self.pos + 1).cloned() {
                    if let Some(c2) = parse_col_ref(&tok2) {
                        self.pos += 2;
                        return Some(Ok(Expr::FullColRange(qual, c1, c2)));
                    }
                }
            }
        }

        // Qualified defined name `Sheet1!MyName`
        Some(Ok(Expr::NamedRef(format!("{sheet_name}!{tok1}"))))
    }

    fn parse_primary(&mut self) -> Result<Expr, CalcError> {
        self.skip_spaces();
        if let Some(res) = self.try_parse_sheet_qualified() {
            return res;
        }

        // Local full row range `$1:$5` or `$1:5`
        if let Some(r1) = self.toks.get(self.pos).and_then(parse_row_ref_tok) {
            if matches!(self.toks.get(self.pos + 1), Some(Tok::Colon)) {
                if let Some(r2) = self.toks.get(self.pos + 2).and_then(parse_row_ref_tok) {
                    self.pos += 3;
                    return Ok(Expr::FullRowRange(SheetQual::Local, r1, r2));
                }
            }
        }

        let Some(tok) = self.bump() else {
            return Err(CalcError::Value);
        };
        match tok {
            Tok::Number(n) => Ok(Expr::Number(n)),
            Tok::Text(s) => Ok(Expr::Text(s)),
            Tok::Error(e) => Ok(Expr::ErrorLit(e)),
            Tok::Structured(s) => Ok(Expr::StructuredRef(s)),
            Tok::LParen => {
                let first = self.parse_expr()?;
                if matches!(self.peek(), Some(Tok::Comma)) {
                    let mut items = vec![first];
                    while matches!(self.peek(), Some(Tok::Comma)) {
                        let _ = self.bump();
                        items.push(self.parse_expr()?);
                    }
                    if !matches!(self.bump(), Some(Tok::RParen)) {
                        return Err(CalcError::Value);
                    }
                    Ok(Expr::RefUnion(items))
                } else {
                    if !matches!(self.bump(), Some(Tok::RParen)) {
                        return Err(CalcError::Value);
                    }
                    Ok(Expr::Paren(Box::new(first)))
                }
            }
            Tok::LBrace => {
                let mut rows: Vec<Vec<Expr>> = Vec::new();
                let mut cur_row: Vec<Expr> = Vec::new();
                if matches!(self.peek(), Some(Tok::RBrace)) {
                    return Err(CalcError::Value);
                }
                loop {
                    cur_row.push(self.parse_expr()?);
                    match self.peek() {
                        Some(Tok::Comma) => {
                            let _ = self.bump();
                        }
                        Some(Tok::Semi) => {
                            let _ = self.bump();
                            rows.push(std::mem::take(&mut cur_row));
                        }
                        Some(Tok::RBrace) => {
                            let _ = self.bump();
                            rows.push(cur_row);
                            break;
                        }
                        _ => return Err(CalcError::Value),
                    }
                }
                Ok(Expr::ArrayLit(rows))
            }
            Tok::Ident(ident) => {
                // Function call `NAME(...)`
                if matches!(self.peek_raw(), Some(Tok::LParen)) {
                    let args = self.parse_arg_list()?;
                    return Ok(Expr::Call(ident, args));
                }
                if ident.eq_ignore_ascii_case("TRUE") {
                    return Ok(Expr::Bool(true));
                }
                if ident.eq_ignore_ascii_case("FALSE") {
                    return Ok(Expr::Bool(false));
                }
                if let Some(a1) = parse_anchor_addr(&ident) {
                    if matches!(self.peek_raw(), Some(Tok::Hash)) {
                        self.pos += 1;
                        return Ok(Expr::SpillRef(SheetQual::Local, a1));
                    }
                    if matches!(self.peek_raw(), Some(Tok::Colon)) {
                        if let Some(Tok::Ident(tok2)) = self.toks.get(self.pos + 1).cloned() {
                            if let Some(a2) = parse_anchor_addr(&tok2) {
                                self.pos += 2;
                                return Ok(Expr::Range(SheetQual::Local, a1, a2));
                            }
                        }
                    }
                    return Ok(Expr::Cell(SheetQual::Local, a1));
                }
                // Full column range `A:C` or `$A:$C`
                if let Some(c1) = parse_col_ref(&ident) {
                    if matches!(self.peek_raw(), Some(Tok::Colon)) {
                        if let Some(Tok::Ident(tok2)) = self.toks.get(self.pos + 1).cloned() {
                            if let Some(c2) = parse_col_ref(&tok2) {
                                self.pos += 2;
                                return Ok(Expr::FullColRange(SheetQual::Local, c1, c2));
                            }
                        }
                    }
                }
                Ok(Expr::NamedRef(ident))
            }
            _ => Err(CalcError::Value),
        }
    }
}

fn is_ref_expr(expr: &Expr) -> bool {
    matches!(
        expr,
        Expr::Cell(_, _)
            | Expr::Range(_, _, _)
            | Expr::FullColRange(_, _, _)
            | Expr::FullRowRange(_, _, _)
            | Expr::SpillRef(_, _)
            | Expr::NamedRef(_)
            | Expr::StructuredRef(_)
            | Expr::RefUnion(_)
            | Expr::RefIntersect(_, _)
            | Expr::DynamicRange(_, _)
            | Expr::Paren(_)
            | Expr::Call(_, _)
    )
}

/// Parses a spreadsheet formula string (with or without leading `=`) into [`Expr`].
pub fn parse_formula(input: &str) -> Result<Expr, CalcError> {
    let trimmed = input.trim();
    let body = trimmed.strip_prefix('=').unwrap_or(trimmed).trim();
    if body.is_empty() {
        return Err(CalcError::Value);
    }
    let toks = lex_formula(body)?;
    let mut parser = Parser::new(toks);
    let expr = parser.parse_expr()?;
    parser.skip_spaces();
    if parser.pos != parser.toks.len() {
        return Err(CalcError::Value);
    }
    Ok(expr)
}

// ---------------------------------------------------------------------------
// Stringifier
// ---------------------------------------------------------------------------

fn format_col_anchor((col, lock): (u16, bool)) -> String {
    if lock {
        format!("${}", col_to_letters(col))
    } else {
        col_to_letters(col)
    }
}

fn format_row_anchor((row, lock): (u32, bool)) -> String {
    if lock {
        format!("${row}")
    } else {
        row.to_string()
    }
}

fn format_number_lit(n: f64) -> String {
    if n == 0.0 {
        "0".to_string()
    } else if n.fract() == 0.0 && n.abs() < 1e15 {
        format!("{}", n as i64)
    } else {
        format!("{n}")
    }
}

/// Formats an [`Expr`] in A1 syntax without a leading `=`.
pub fn stringify_expr_a1(expr: &Expr) -> String {
    match expr {
        Expr::Number(n) => format_number_lit(*n),
        Expr::Text(s) => format!("\"{}\"", s.replace('"', "\"\"")),
        Expr::Bool(b) => if *b { "TRUE" } else { "FALSE" }.to_string(),
        Expr::ErrorLit(e) => e.as_str().to_string(),
        Expr::Omitted => String::new(),
        Expr::Cell(q, a) => format!("{}{}", q.format_prefix(), a.to_a1()),
        Expr::Range(q, a, b) => format!("{}{}:{}", q.format_prefix(), a.to_a1(), b.to_a1()),
        Expr::FullColRange(q, a, b) => format!(
            "{}{}:{}",
            q.format_prefix(),
            format_col_anchor(*a),
            format_col_anchor(*b)
        ),
        Expr::FullRowRange(q, a, b) => format!(
            "{}{}:{}",
            q.format_prefix(),
            format_row_anchor(*a),
            format_row_anchor(*b)
        ),
        Expr::SpillRef(q, a) => format!("{}{}#", q.format_prefix(), a.to_a1()),
        Expr::NamedRef(n) => {
            if let Some((sheet, name)) = n.split_once('!') {
                format!("{}!{name}", quote_sheet_name(sheet))
            } else {
                n.clone()
            }
        }
        Expr::StructuredRef(s) => s.clone(),
        Expr::UnaryPlus(x) => format!("+{}", stringify_expr_a1(x)),
        Expr::UnaryNeg(x) => format!("-{}", stringify_expr_a1(x)),
        Expr::Percent(x) => format!("{}%", stringify_expr_a1(x)),
        Expr::Paren(x) => format!("({})", stringify_expr_a1(x)),
        Expr::ImplicitIntersect(x) => format!("@{}", stringify_expr_a1(x)),
        Expr::Binary(op, l, r) => {
            format!(
                "{}{}{}",
                stringify_expr_a1(l),
                op.as_str(),
                stringify_expr_a1(r)
            )
        }
        Expr::Call(name, args) => {
            let joined: Vec<String> = args.iter().map(stringify_expr_a1).collect();
            format!("{name}({})", joined.join(","))
        }
        Expr::Invoke(callee, args) => {
            let joined: Vec<String> = args.iter().map(stringify_expr_a1).collect();
            format!("{}({})", stringify_expr_a1(callee), joined.join(","))
        }
        Expr::ArrayLit(rows) => {
            let r_strs: Vec<String> = rows
                .iter()
                .map(|r| {
                    r.iter()
                        .map(stringify_expr_a1)
                        .collect::<Vec<_>>()
                        .join(",")
                })
                .collect();
            format!("{{{}}}", r_strs.join(";"))
        }
        Expr::RefUnion(items) => {
            let joined: Vec<String> = items.iter().map(stringify_expr_a1).collect();
            format!("({})", joined.join(","))
        }
        Expr::RefIntersect(l, r) => {
            format!("{} {}", stringify_expr_a1(l), stringify_expr_a1(r))
        }
        Expr::DynamicRange(l, r) => {
            format!("{}:{}", stringify_expr_a1(l), stringify_expr_a1(r))
        }
    }
}

/// Formats an [`Expr`] in A1 formula syntax with a leading `=`.
pub fn stringify_formula_a1(expr: &Expr) -> String {
    format!("={}", stringify_expr_a1(expr))
}

// ---------------------------------------------------------------------------
// Structural Displacement & Sheet Rename / Delete Rewriters
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StructuralAction {
    InsertRows {
        sheet: SheetId,
        at_row: u32,
        count: u32,
    },
    DeleteRows {
        sheet: SheetId,
        at_row: u32,
        count: u32,
    },
    InsertCols {
        sheet: SheetId,
        at_col: u16,
        count: u16,
    },
    DeleteCols {
        sheet: SheetId,
        at_col: u16,
        count: u16,
    },
}

impl StructuralAction {
    fn target_sheet(self) -> SheetId {
        match self {
            Self::InsertRows { sheet, .. }
            | Self::DeleteRows { sheet, .. }
            | Self::InsertCols { sheet, .. }
            | Self::DeleteCols { sheet, .. } => sheet,
        }
    }
}

fn qual_matches_target(
    q: &SheetQual,
    own_sheet: SheetId,
    target: SheetId,
    resolve_sheet: &dyn Fn(&str) -> Option<SheetId>,
) -> bool {
    match q {
        SheetQual::Local => own_sheet == target,
        SheetQual::Named(s) => resolve_sheet(s) == Some(target),
    }
}

fn shift_1based_index(idx: u32, at: u32, count: u32, is_insert: bool, max: u32) -> Option<u32> {
    if is_insert {
        if idx < at {
            Some(idx)
        } else {
            let next = idx.checked_add(count)?;
            (next <= max).then_some(next)
        }
    } else {
        let end = at.saturating_add(count);
        if idx < at {
            Some(idx)
        } else if idx < end {
            None
        } else {
            Some(idx - count)
        }
    }
}

fn shift_1based_span(
    lo: u32,
    hi: u32,
    at: u32,
    count: u32,
    is_insert: bool,
    max: u32,
) -> Option<(u32, u32)> {
    let swapped = lo > hi;
    let (a, b) = if swapped { (hi, lo) } else { (lo, hi) };
    let res = if is_insert {
        if b < at {
            Some((a, b))
        } else if a >= at {
            let na = a.checked_add(count)?;
            let nb = b.checked_add(count)?;
            (nb <= max).then_some((na, nb))
        } else {
            let nb = b.checked_add(count)?.min(max);
            Some((a, nb))
        }
    } else {
        let del_end = at.saturating_add(count).saturating_sub(1);
        if b < at {
            Some((a, b))
        } else if a > del_end {
            Some((a - count, b - count))
        } else if a >= at && b <= del_end {
            None
        } else if a >= at && b > del_end {
            Some((at, b - count))
        } else if a < at && b <= del_end {
            Some((a, at - 1))
        } else {
            Some((a, b - count))
        }
    };
    res.map(|(na, nb)| if swapped { (nb, na) } else { (na, nb) })
}

fn displace_anchor(a: AnchorAddr, action: StructuralAction) -> Option<AnchorAddr> {
    match action {
        StructuralAction::InsertRows { at_row, count, .. } => {
            let row = shift_1based_index(a.addr.row, at_row, count, true, EXCEL_MAX_ROWS)?;
            Some(AnchorAddr {
                addr: CellAddr {
                    row,
                    col: a.addr.col,
                },
                ..a
            })
        }
        StructuralAction::DeleteRows { at_row, count, .. } => {
            let row = shift_1based_index(a.addr.row, at_row, count, false, EXCEL_MAX_ROWS)?;
            Some(AnchorAddr {
                addr: CellAddr {
                    row,
                    col: a.addr.col,
                },
                ..a
            })
        }
        StructuralAction::InsertCols { at_col, count, .. } => {
            let col = shift_1based_index(
                u32::from(a.addr.col),
                u32::from(at_col),
                u32::from(count),
                true,
                u32::from(EXCEL_MAX_COLS),
            )? as u16;
            Some(AnchorAddr {
                addr: CellAddr {
                    row: a.addr.row,
                    col,
                },
                ..a
            })
        }
        StructuralAction::DeleteCols { at_col, count, .. } => {
            let col = shift_1based_index(
                u32::from(a.addr.col),
                u32::from(at_col),
                u32::from(count),
                false,
                u32::from(EXCEL_MAX_COLS),
            )? as u16;
            Some(AnchorAddr {
                addr: CellAddr {
                    row: a.addr.row,
                    col,
                },
                ..a
            })
        }
    }
}

fn displace_range(
    a: AnchorAddr,
    b: AnchorAddr,
    action: StructuralAction,
) -> Option<(AnchorAddr, AnchorAddr)> {
    match action {
        StructuralAction::InsertRows { at_row, count, .. } => {
            let (r1, r2) =
                shift_1based_span(a.addr.row, b.addr.row, at_row, count, true, EXCEL_MAX_ROWS)?;
            Some((
                AnchorAddr {
                    addr: CellAddr {
                        row: r1,
                        col: a.addr.col,
                    },
                    ..a
                },
                AnchorAddr {
                    addr: CellAddr {
                        row: r2,
                        col: b.addr.col,
                    },
                    ..b
                },
            ))
        }
        StructuralAction::DeleteRows { at_row, count, .. } => {
            let (r1, r2) =
                shift_1based_span(a.addr.row, b.addr.row, at_row, count, false, EXCEL_MAX_ROWS)?;
            Some((
                AnchorAddr {
                    addr: CellAddr {
                        row: r1,
                        col: a.addr.col,
                    },
                    ..a
                },
                AnchorAddr {
                    addr: CellAddr {
                        row: r2,
                        col: b.addr.col,
                    },
                    ..b
                },
            ))
        }
        StructuralAction::InsertCols { at_col, count, .. } => {
            let (c1, c2) = shift_1based_span(
                u32::from(a.addr.col),
                u32::from(b.addr.col),
                u32::from(at_col),
                u32::from(count),
                true,
                u32::from(EXCEL_MAX_COLS),
            )?;
            Some((
                AnchorAddr {
                    addr: CellAddr {
                        row: a.addr.row,
                        col: c1 as u16,
                    },
                    ..a
                },
                AnchorAddr {
                    addr: CellAddr {
                        row: b.addr.row,
                        col: c2 as u16,
                    },
                    ..b
                },
            ))
        }
        StructuralAction::DeleteCols { at_col, count, .. } => {
            let (c1, c2) = shift_1based_span(
                u32::from(a.addr.col),
                u32::from(b.addr.col),
                u32::from(at_col),
                u32::from(count),
                false,
                u32::from(EXCEL_MAX_COLS),
            )?;
            Some((
                AnchorAddr {
                    addr: CellAddr {
                        row: a.addr.row,
                        col: c1 as u16,
                    },
                    ..a
                },
                AnchorAddr {
                    addr: CellAddr {
                        row: b.addr.row,
                        col: c2 as u16,
                    },
                    ..b
                },
            ))
        }
    }
}

/// Displaces references in `expr` for a structural row/col insert or delete on `action.target_sheet()`.
pub fn displace_expr(
    expr: &Expr,
    own_sheet: SheetId,
    action: &StructuralAction,
    resolve_sheet: &dyn Fn(&str) -> Option<SheetId>,
) -> Expr {
    let target = action.target_sheet();
    match expr {
        Expr::Cell(q, a) if qual_matches_target(q, own_sheet, target, resolve_sheet) => {
            match displace_anchor(*a, *action) {
                Some(na) => Expr::Cell(q.clone(), na),
                None => Expr::ErrorLit(CalcError::Ref),
            }
        }
        Expr::SpillRef(q, a) if qual_matches_target(q, own_sheet, target, resolve_sheet) => {
            match displace_anchor(*a, *action) {
                Some(na) => Expr::SpillRef(q.clone(), na),
                None => Expr::ErrorLit(CalcError::Ref),
            }
        }
        Expr::Range(q, a, b) if qual_matches_target(q, own_sheet, target, resolve_sheet) => {
            match displace_range(*a, *b, *action) {
                Some((na, nb)) => Expr::Range(q.clone(), na, nb),
                None => Expr::ErrorLit(CalcError::Ref),
            }
        }
        Expr::FullColRange(q, (c1, l1), (c2, l2))
            if qual_matches_target(q, own_sheet, target, resolve_sheet) =>
        {
            match *action {
                StructuralAction::InsertCols { at_col, count, .. } => {
                    match shift_1based_span(
                        u32::from(*c1),
                        u32::from(*c2),
                        u32::from(at_col),
                        u32::from(count),
                        true,
                        u32::from(EXCEL_MAX_COLS),
                    ) {
                        Some((nc1, nc2)) => {
                            Expr::FullColRange(q.clone(), (nc1 as u16, *l1), (nc2 as u16, *l2))
                        }
                        None => Expr::ErrorLit(CalcError::Ref),
                    }
                }
                StructuralAction::DeleteCols { at_col, count, .. } => {
                    match shift_1based_span(
                        u32::from(*c1),
                        u32::from(*c2),
                        u32::from(at_col),
                        u32::from(count),
                        false,
                        u32::from(EXCEL_MAX_COLS),
                    ) {
                        Some((nc1, nc2)) => {
                            Expr::FullColRange(q.clone(), (nc1 as u16, *l1), (nc2 as u16, *l2))
                        }
                        None => Expr::ErrorLit(CalcError::Ref),
                    }
                }
                _ => expr.clone(),
            }
        }
        Expr::FullRowRange(q, (r1, l1), (r2, l2))
            if qual_matches_target(q, own_sheet, target, resolve_sheet) =>
        {
            match *action {
                StructuralAction::InsertRows { at_row, count, .. } => {
                    match shift_1based_span(*r1, *r2, at_row, count, true, EXCEL_MAX_ROWS) {
                        Some((nr1, nr2)) => Expr::FullRowRange(q.clone(), (nr1, *l1), (nr2, *l2)),
                        None => Expr::ErrorLit(CalcError::Ref),
                    }
                }
                StructuralAction::DeleteRows { at_row, count, .. } => {
                    match shift_1based_span(*r1, *r2, at_row, count, false, EXCEL_MAX_ROWS) {
                        Some((nr1, nr2)) => Expr::FullRowRange(q.clone(), (nr1, *l1), (nr2, *l2)),
                        None => Expr::ErrorLit(CalcError::Ref),
                    }
                }
                _ => expr.clone(),
            }
        }
        Expr::UnaryPlus(x) => {
            Expr::UnaryPlus(Box::new(displace_expr(x, own_sheet, action, resolve_sheet)))
        }
        Expr::UnaryNeg(x) => {
            Expr::UnaryNeg(Box::new(displace_expr(x, own_sheet, action, resolve_sheet)))
        }
        Expr::Percent(x) => {
            Expr::Percent(Box::new(displace_expr(x, own_sheet, action, resolve_sheet)))
        }
        Expr::Paren(x) => Expr::Paren(Box::new(displace_expr(x, own_sheet, action, resolve_sheet))),
        Expr::ImplicitIntersect(x) => {
            Expr::ImplicitIntersect(Box::new(displace_expr(x, own_sheet, action, resolve_sheet)))
        }
        Expr::Binary(op, l, r) => Expr::Binary(
            *op,
            Box::new(displace_expr(l, own_sheet, action, resolve_sheet)),
            Box::new(displace_expr(r, own_sheet, action, resolve_sheet)),
        ),
        Expr::Call(name, args) => Expr::Call(
            name.clone(),
            args.iter()
                .map(|a| displace_expr(a, own_sheet, action, resolve_sheet))
                .collect(),
        ),
        Expr::Invoke(callee, args) => Expr::Invoke(
            Box::new(displace_expr(callee, own_sheet, action, resolve_sheet)),
            args.iter()
                .map(|a| displace_expr(a, own_sheet, action, resolve_sheet))
                .collect(),
        ),
        Expr::ArrayLit(rows) => Expr::ArrayLit(
            rows.iter()
                .map(|r| {
                    r.iter()
                        .map(|e| displace_expr(e, own_sheet, action, resolve_sheet))
                        .collect()
                })
                .collect(),
        ),
        Expr::RefUnion(items) => Expr::RefUnion(
            items
                .iter()
                .map(|e| displace_expr(e, own_sheet, action, resolve_sheet))
                .collect(),
        ),
        Expr::RefIntersect(l, r) => Expr::RefIntersect(
            Box::new(displace_expr(l, own_sheet, action, resolve_sheet)),
            Box::new(displace_expr(r, own_sheet, action, resolve_sheet)),
        ),
        Expr::DynamicRange(l, r) => Expr::DynamicRange(
            Box::new(displace_expr(l, own_sheet, action, resolve_sheet)),
            Box::new(displace_expr(r, own_sheet, action, resolve_sheet)),
        ),
        other => other.clone(),
    }
}

fn same_sheet_name(a: &str, b: &str) -> bool {
    if a.is_ascii() && b.is_ascii() {
        a.eq_ignore_ascii_case(b)
    } else {
        a.to_lowercase() == b.to_lowercase()
    }
}

/// Renames all references to `old_name` in `expr` to `new_name`.
pub fn rename_sheet_in_expr(expr: &Expr, old_name: &str, new_name: &str) -> Expr {
    let map_q = |q: &SheetQual| -> SheetQual {
        match q {
            SheetQual::Named(s) if same_sheet_name(s, old_name) => {
                SheetQual::Named(new_name.to_string())
            }
            other => other.clone(),
        }
    };
    match expr {
        Expr::Cell(q, a) => Expr::Cell(map_q(q), *a),
        Expr::SpillRef(q, a) => Expr::SpillRef(map_q(q), *a),
        Expr::Range(q, a, b) => Expr::Range(map_q(q), *a, *b),
        Expr::FullColRange(q, a, b) => Expr::FullColRange(map_q(q), *a, *b),
        Expr::FullRowRange(q, a, b) => Expr::FullRowRange(map_q(q), *a, *b),
        Expr::NamedRef(n) => {
            if let Some((sh, name)) = n.split_once('!') {
                if same_sheet_name(sh, old_name) {
                    return Expr::NamedRef(format!("{new_name}!{name}"));
                }
            }
            Expr::NamedRef(n.clone())
        }
        Expr::UnaryPlus(x) => {
            Expr::UnaryPlus(Box::new(rename_sheet_in_expr(x, old_name, new_name)))
        }
        Expr::UnaryNeg(x) => Expr::UnaryNeg(Box::new(rename_sheet_in_expr(x, old_name, new_name))),
        Expr::Percent(x) => Expr::Percent(Box::new(rename_sheet_in_expr(x, old_name, new_name))),
        Expr::Paren(x) => Expr::Paren(Box::new(rename_sheet_in_expr(x, old_name, new_name))),
        Expr::ImplicitIntersect(x) => {
            Expr::ImplicitIntersect(Box::new(rename_sheet_in_expr(x, old_name, new_name)))
        }
        Expr::Binary(op, l, r) => Expr::Binary(
            *op,
            Box::new(rename_sheet_in_expr(l, old_name, new_name)),
            Box::new(rename_sheet_in_expr(r, old_name, new_name)),
        ),
        Expr::Call(name, args) => Expr::Call(
            name.clone(),
            args.iter()
                .map(|a| rename_sheet_in_expr(a, old_name, new_name))
                .collect(),
        ),
        Expr::Invoke(callee, args) => Expr::Invoke(
            Box::new(rename_sheet_in_expr(callee, old_name, new_name)),
            args.iter()
                .map(|a| rename_sheet_in_expr(a, old_name, new_name))
                .collect(),
        ),
        Expr::ArrayLit(rows) => Expr::ArrayLit(
            rows.iter()
                .map(|r| {
                    r.iter()
                        .map(|e| rename_sheet_in_expr(e, old_name, new_name))
                        .collect()
                })
                .collect(),
        ),
        Expr::RefUnion(items) => Expr::RefUnion(
            items
                .iter()
                .map(|e| rename_sheet_in_expr(e, old_name, new_name))
                .collect(),
        ),
        Expr::RefIntersect(l, r) => Expr::RefIntersect(
            Box::new(rename_sheet_in_expr(l, old_name, new_name)),
            Box::new(rename_sheet_in_expr(r, old_name, new_name)),
        ),
        Expr::DynamicRange(l, r) => Expr::DynamicRange(
            Box::new(rename_sheet_in_expr(l, old_name, new_name)),
            Box::new(rename_sheet_in_expr(r, old_name, new_name)),
        ),
        other => other.clone(),
    }
}

/// Replaces references to `deleted_name` in `expr` with `#REF!`.
pub fn delete_sheet_in_expr(expr: &Expr, deleted_name: &str) -> Expr {
    let hit = |q: &SheetQual| matches!(q, SheetQual::Named(s) if same_sheet_name(s, deleted_name));
    match expr {
        Expr::Cell(q, _)
        | Expr::SpillRef(q, _)
        | Expr::Range(q, _, _)
        | Expr::FullColRange(q, _, _)
        | Expr::FullRowRange(q, _, _)
            if hit(q) =>
        {
            Expr::ErrorLit(CalcError::Ref)
        }
        Expr::NamedRef(n) => {
            if let Some((sh, _)) = n.split_once('!') {
                if same_sheet_name(sh, deleted_name) {
                    return Expr::ErrorLit(CalcError::Ref);
                }
            }
            Expr::NamedRef(n.clone())
        }
        Expr::UnaryPlus(x) => Expr::UnaryPlus(Box::new(delete_sheet_in_expr(x, deleted_name))),
        Expr::UnaryNeg(x) => Expr::UnaryNeg(Box::new(delete_sheet_in_expr(x, deleted_name))),
        Expr::Percent(x) => Expr::Percent(Box::new(delete_sheet_in_expr(x, deleted_name))),
        Expr::Paren(x) => Expr::Paren(Box::new(delete_sheet_in_expr(x, deleted_name))),
        Expr::ImplicitIntersect(x) => {
            Expr::ImplicitIntersect(Box::new(delete_sheet_in_expr(x, deleted_name)))
        }
        Expr::Binary(op, l, r) => Expr::Binary(
            *op,
            Box::new(delete_sheet_in_expr(l, deleted_name)),
            Box::new(delete_sheet_in_expr(r, deleted_name)),
        ),
        Expr::Call(name, args) => Expr::Call(
            name.clone(),
            args.iter()
                .map(|a| delete_sheet_in_expr(a, deleted_name))
                .collect(),
        ),
        Expr::Invoke(callee, args) => Expr::Invoke(
            Box::new(delete_sheet_in_expr(callee, deleted_name)),
            args.iter()
                .map(|a| delete_sheet_in_expr(a, deleted_name))
                .collect(),
        ),
        Expr::ArrayLit(rows) => Expr::ArrayLit(
            rows.iter()
                .map(|r| {
                    r.iter()
                        .map(|e| delete_sheet_in_expr(e, deleted_name))
                        .collect()
                })
                .collect(),
        ),
        Expr::RefUnion(items) => Expr::RefUnion(
            items
                .iter()
                .map(|e| delete_sheet_in_expr(e, deleted_name))
                .collect(),
        ),
        Expr::RefIntersect(l, r) => Expr::RefIntersect(
            Box::new(delete_sheet_in_expr(l, deleted_name)),
            Box::new(delete_sheet_in_expr(r, deleted_name)),
        ),
        Expr::DynamicRange(l, r) => Expr::DynamicRange(
            Box::new(delete_sheet_in_expr(l, deleted_name)),
            Box::new(delete_sheet_in_expr(r, deleted_name)),
        ),
        other => other.clone(),
    }
}
