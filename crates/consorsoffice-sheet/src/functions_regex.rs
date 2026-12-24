//! Regular-expression dynamic array and text evaluators (`REGEXEXTRACT`, `REGEXREPLACE`, `REGEXTEST`).
//!
//! Uses bounded Thompson/DFA regex compilation (`MAX_PATTERN_BYTES`, `REGEX_SIZE_LIMIT`,
//! `REGEX_NEST_LIMIT`) guaranteeing linear-time matching without backtracking DoS, enforces
//! cell text and array size budgets early, and streams replacements (`occurrence == 0`, early
//! stop for positive `occurrence`, bounded tail ring for negative `occurrence`). Compiled
//! patterns live in a bounded per-engine `Arc<Regex>` cache shared across calls and passes.

use crate::array::{Env, Grid, Val};
use crate::array_eval::ValResult;
use crate::{EvalContext, EvaluatedCellValue as V, Expr, FormulaError, SheetEngine};
use regex::{Captures, Regex, RegexBuilder};
use std::collections::hash_map::DefaultHasher;
use std::collections::{HashMap, VecDeque};
use std::hash::{Hash, Hasher};
use std::sync::{Arc, RwLock};

/// Compiled program size and lazy DFA cache limit per pattern, in bytes.
const REGEX_SIZE_LIMIT: usize = 1 << 20;
/// Maximum group nesting depth permitted in a regex pattern.
const REGEX_NEST_LIMIT: u32 = 64;
/// Maximum accepted regex pattern length in bytes.
const MAX_PATTERN_BYTES: usize = 4096;
/// Maximum compiled patterns one sheet engine keeps.
const MAX_CACHE_ENTRIES: usize = 64;
/// Maximum total pattern bytes one sheet engine keeps.
const MAX_CACHE_PATTERN_BYTES: usize = 64 * 1024;

#[derive(Debug)]
struct CachedRegex {
    pattern: Box<str>,
    case_insensitive: bool,
    regex: Arc<Regex>,
}

#[derive(Debug, Default)]
struct RegexCacheState {
    entries: HashMap<u64, Vec<CachedRegex>>,
    count: usize,
    pattern_bytes: usize,
}

/// Bounded compiled-regex cache: a lock-protected map from `(pattern, case_insensitive)` to
/// shared compiled programs. Cloning a sheet starts with an empty cache.
#[derive(Debug, Default)]
pub(crate) struct RegexCache(RwLock<RegexCacheState>);

impl Clone for RegexCache {
    fn clone(&self) -> Self {
        Self::default()
    }
}

fn cache_key(pattern: &str, case_insensitive: bool) -> u64 {
    let mut hasher = DefaultHasher::new();
    pattern.hash(&mut hasher);
    case_insensitive.hash(&mut hasher);
    hasher.finish()
}

impl RegexCache {
    fn get(&self, pattern: &str, case_insensitive: bool) -> Option<Arc<Regex>> {
        let state = self.0.read().ok()?;
        state
            .entries
            .get(&cache_key(pattern, case_insensitive))?
            .iter()
            .find(|entry| entry.case_insensitive == case_insensitive && &*entry.pattern == pattern)
            .map(|entry| Arc::clone(&entry.regex))
    }

    fn insert(&self, pattern: &str, case_insensitive: bool, regex: &Arc<Regex>) {
        let Ok(mut state) = self.0.write() else {
            return;
        };
        if state.count >= MAX_CACHE_ENTRIES
            || state.pattern_bytes.saturating_add(pattern.len()) > MAX_CACHE_PATTERN_BYTES
        {
            return;
        }
        let bucket = state
            .entries
            .entry(cache_key(pattern, case_insensitive))
            .or_default();
        if bucket
            .iter()
            .any(|entry| entry.case_insensitive == case_insensitive && &*entry.pattern == pattern)
        {
            return;
        }
        bucket.push(CachedRegex {
            pattern: pattern.into(),
            case_insensitive,
            regex: Arc::clone(regex),
        });
        state.count += 1;
        state.pattern_bytes += pattern.len();
    }

    #[cfg(test)]
    fn len(&self) -> usize {
        self.0.read().map_or(0, |state| state.count)
    }

    #[cfg(test)]
    fn pattern_bytes(&self) -> usize {
        self.0.read().map_or(0, |state| state.pattern_bytes)
    }
}

fn build_regex(pattern: &str, case_insensitive: bool) -> Result<Regex, FormulaError> {
    RegexBuilder::new(pattern)
        .case_insensitive(case_insensitive)
        .size_limit(REGEX_SIZE_LIMIT)
        .dfa_size_limit(REGEX_SIZE_LIMIT)
        .nest_limit(REGEX_NEST_LIMIT)
        .build()
        .map_err(|_| FormulaError::Value)
}

fn push_expanded(
    out: &mut String,
    text: &str,
    tail: &mut usize,
    caps: &Captures<'_>,
    replacement: &str,
) -> Result<(), FormulaError> {
    let whole = caps.get(0).map_or(0..0, |m| m.range());
    out.push_str(&text[*tail..whole.start]);
    caps.expand(replacement, out);
    *tail = whole.end;
    if out.len() > SheetEngine::MAX_CELL_TEXT_CHARS * 4 {
        return Err(FormulaError::Value);
    }
    Ok(())
}

impl SheetEngine {
    fn cached_regex(
        &self,
        pattern: &str,
        case_insensitive: bool,
    ) -> Result<Arc<Regex>, FormulaError> {
        if pattern.len() > MAX_PATTERN_BYTES {
            return Err(FormulaError::Value);
        }
        if let Some(regex) = self.regex_cache.get(pattern, case_insensitive) {
            return Ok(regex);
        }
        let regex = Arc::new(build_regex(pattern, case_insensitive)?);
        self.regex_cache.insert(pattern, case_insensitive, &regex);
        Ok(regex)
    }

    fn get_string(
        &self,
        args: &[Expr],
        i: usize,
        env: &Env,
        ctx: &mut EvalContext<'_>,
        depth: usize,
    ) -> Result<String, FormulaError> {
        match self.arg_single(args, i, None, env, ctx, depth)? {
            V::Error(e) => Err(e),
            v => Ok(v.to_display_string()),
        }
    }

    fn get_case_insensitive(
        &self,
        args: &[Expr],
        i: usize,
        env: &Env,
        ctx: &mut EvalContext<'_>,
        depth: usize,
    ) -> Result<bool, FormulaError> {
        match self.arg_number(args, i, 0.0, env, ctx, depth)?.trunc() as i64 {
            0 => Ok(false),
            1 => Ok(true),
            _ => Err(FormulaError::Value),
        }
    }

    /// `REGEXEXTRACT(text, regular_expression, [return_mode], [case_sensitivity])`.
    pub(crate) fn fn_regexextract(
        &self,
        args: &[Expr],
        env: &Env,
        ctx: &mut EvalContext<'_>,
        depth: usize,
    ) -> ValResult {
        if args.len() < 2 || args.len() > 4 {
            return Err(FormulaError::Value);
        }
        let text = self.get_string(args, 0, env, ctx, depth)?;
        let pattern = self.get_string(args, 1, env, ctx, depth)?;
        let return_mode = if args.len() >= 3 {
            self.arg_number(args, 2, 0.0, env, ctx, depth)?.trunc() as i64
        } else {
            0
        };
        if !(0..=2).contains(&return_mode) {
            return Err(FormulaError::Value);
        }
        let case_insensitive = self.get_case_insensitive(args, 3, env, ctx, depth)?;
        let re = self.cached_regex(&pattern, case_insensitive)?;
        let row: Vec<V> = if return_mode == 1 {
            let max_cells =
                usize::try_from(crate::PackedCellCoordinate::MAX_COLS).unwrap_or(16_384);
            let mut out = Vec::new();
            for m in re.find_iter(&text) {
                if out.len() >= max_cells {
                    return Err(FormulaError::Spill);
                }
                out.push(V::Text(m.as_str().to_string()));
            }
            out
        } else if return_mode == 2 {
            match re.captures(&text) {
                None => vec![],
                Some(caps) => caps
                    .iter()
                    .skip(1)
                    .map(|g| V::Text(g.map_or("", |m| m.as_str()).to_string()))
                    .collect(),
            }
        } else {
            match re.find(&text) {
                None => vec![],
                Some(m) => vec![V::Text(m.as_str().to_string())],
            }
        };
        if row.is_empty() {
            return Err(FormulaError::Na);
        }
        let columns = row.len();
        Ok(Val::grid(Grid::from_rows_checked(ctx, 1, columns, row)?))
    }

    /// `REGEXREPLACE(text, regular_expression, replacement, [occurrence], [case_sensitivity])`.
    pub(crate) fn fn_regexreplace(
        &self,
        args: &[Expr],
        env: &Env,
        ctx: &mut EvalContext<'_>,
        depth: usize,
    ) -> ValResult {
        if args.len() < 3 || args.len() > 5 {
            return Err(FormulaError::Value);
        }
        let text = self.get_string(args, 0, env, ctx, depth)?;
        let pattern = self.get_string(args, 1, env, ctx, depth)?;
        let replacement = self.get_string(args, 2, env, ctx, depth)?;
        let occurrence = self.arg_number(args, 3, 0.0, env, ctx, depth)?.trunc() as i64;
        let case_insensitive = self.get_case_insensitive(args, 4, env, ctx, depth)?;
        let re = self.cached_regex(&pattern, case_insensitive)?;
        let mut out = String::new();
        let mut tail = 0usize;
        if occurrence == 0 {
            for caps in re.captures_iter(&text) {
                push_expanded(&mut out, &text, &mut tail, &caps, &replacement)?;
            }
        } else if occurrence > 0 {
            let target = usize::try_from(occurrence - 1).unwrap_or(usize::MAX);
            if let Some(caps) = re.captures_iter(&text).nth(target) {
                push_expanded(&mut out, &text, &mut tail, &caps, &replacement)?;
            }
        } else {
            let need = usize::try_from(occurrence.unsigned_abs()).unwrap_or(usize::MAX);
            if need <= text.len() + 1 {
                let mut ring: VecDeque<Captures<'_>> = VecDeque::with_capacity(need.min(256));
                for caps in re.captures_iter(&text) {
                    if ring.len() == need {
                        ring.pop_front();
                    }
                    ring.push_back(caps);
                }
                if ring.len() == need {
                    if let Some(caps) = ring.front() {
                        push_expanded(&mut out, &text, &mut tail, caps, &replacement)?;
                    }
                }
            }
        }
        out.push_str(&text[tail..]);
        if out.chars().count() > Self::MAX_CELL_TEXT_CHARS {
            return Err(FormulaError::Value);
        }
        Ok(Val::scalar(V::Text(out)))
    }

    /// `REGEXTEST(text, regular_expression, [case_sensitivity])`.
    pub(crate) fn fn_regextest(
        &self,
        args: &[Expr],
        env: &Env,
        ctx: &mut EvalContext<'_>,
        depth: usize,
    ) -> ValResult {
        if args.len() < 2 || args.len() > 3 {
            return Err(FormulaError::Value);
        }
        let text = self.get_string(args, 0, env, ctx, depth)?;
        let pattern = self.get_string(args, 1, env, ctx, depth)?;
        let case_insensitive = self.get_case_insensitive(args, 2, env, ctx, depth)?;
        let re = self.cached_regex(&pattern, case_insensitive)?;
        Ok(Val::scalar(V::Boolean(re.is_match(&text))))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compiled_patterns_are_reused_and_keyed_by_case_sensitivity() {
        let engine = SheetEngine::new("S");
        let plain = engine.cached_regex("^a+$", false).unwrap();
        let again = engine.cached_regex("^a+$", false).unwrap();
        assert!(Arc::ptr_eq(&plain, &again));
        assert_eq!(engine.regex_cache.len(), 1);
        assert_eq!(engine.regex_cache.pattern_bytes(), 4);

        let folded = engine.cached_regex("^a+$", true).unwrap();
        assert!(!Arc::ptr_eq(&plain, &folded));
        assert_eq!(engine.regex_cache.len(), 2);
        assert_eq!(engine.regex_cache.pattern_bytes(), 8);

        let cloned = engine.clone();
        assert_eq!(cloned.regex_cache.len(), 0);
        assert!(Arc::ptr_eq(
            &cloned.cached_regex("^a+$", false).unwrap(),
            &cloned.cached_regex("^a+$", false).unwrap()
        ));
    }

    #[test]
    fn cache_is_bounded_by_entries_and_pattern_bytes() {
        let cache = RegexCache::default();
        let regex = Arc::new(build_regex("a", false).unwrap());
        for i in 0..MAX_CACHE_ENTRIES + 10 {
            cache.insert(&format!("p{i}"), false, &regex);
        }
        assert_eq!(cache.len(), MAX_CACHE_ENTRIES);
        assert!(cache.get("p0", false).is_some());
        assert!(cache
            .get(&format!("p{}", MAX_CACHE_ENTRIES + 5), false)
            .is_none());

        let cache = RegexCache::default();
        let width = MAX_CACHE_PATTERN_BYTES / MAX_PATTERN_BYTES;
        for i in 0..width + 1 {
            let pattern = format!("{}{i:04}", "a".repeat(MAX_PATTERN_BYTES - 4));
            assert_eq!(pattern.len(), MAX_PATTERN_BYTES);
            cache.insert(&pattern, false, &regex);
        }
        assert_eq!(cache.len(), width);
        assert_eq!(cache.pattern_bytes(), MAX_CACHE_PATTERN_BYTES);
    }

    #[test]
    fn rejected_patterns_keep_the_value_error_and_do_not_enter_the_cache() {
        let engine = SheetEngine::new("S");
        let too_long = "a".repeat(MAX_PATTERN_BYTES + 1);
        assert_eq!(
            engine.cached_regex(&too_long, false).unwrap_err(),
            FormulaError::Value
        );
        assert_eq!(
            engine.cached_regex("[", false).unwrap_err(),
            FormulaError::Value
        );
        assert_eq!(engine.regex_cache.len(), 0);
    }
}
