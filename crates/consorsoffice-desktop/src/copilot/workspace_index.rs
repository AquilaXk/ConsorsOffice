//! Zero-dependency BM25 inverted workspace indexer for 1,000+ multi-document Copilot retrieval (`PD-1133 R2-P1-8`).
//!
//! Reuse decision (구현 원칙 3단계):
//! 1. External full-text search engine crates were evaluated and rejected to keep the release
//!    bundle comfortably under the 100 MiB ceiling (`PD-1215`, `PD-1220`) and avoid adding new
//!    transitive dependencies to `Cargo.lock` (`PD-1222`).
//! 2. Reuses Rust `std::collections::{HashMap, HashSet}` and `ConsorsOfficeError`.
//! 3. Clean-room Korean 2-gram + alphanumeric Okapi BM25 inverted index with incremental
//!    upsert/remove and atomic PD-262 Fail-Closed budgets (0 ported third-party lines).

use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::fmt;

use consorsoffice_formats::ConsorsOfficeError;

/// PD-262 hard ceiling on total indexed documents in one workspace index.
pub const MAX_WORKSPACE_DOCS: usize = 10_000;
/// PD-262 hard ceiling on UTF-8 byte length of a document identifier.
pub const MAX_DOC_ID_BYTES: usize = 512;
/// PD-262 hard ceiling on UTF-8 byte length of a document title.
pub const MAX_DOC_TITLE_BYTES: usize = 1_024;
/// PD-262 hard ceiling on UTF-8 byte length of an optional document path.
pub const MAX_DOC_PATH_BYTES: usize = 4_096;
/// PD-262 hard ceiling on UTF-8 byte length of a single document's indexed content (512 KiB).
pub const MAX_DOC_BYTES: usize = 512 * 1024;
/// PD-262 hard ceiling on total weighted tokens indexed from a single document.
pub const MAX_TOKENS_PER_DOC: usize = 65_536;
/// PD-262 hard ceiling on cumulative indexed tokens across the workspace.
pub const MAX_TOTAL_TOKENS: usize = 4_000_000;
/// PD-262 hard ceiling on distinct terms tracked in the inverted index.
pub const MAX_UNIQUE_TERMS: usize = 500_000;
/// PD-262 hard ceiling on UTF-8 byte length of a search query.
pub const MAX_QUERY_BYTES: usize = 1_024;
/// PD-262 hard ceiling on distinct query tokens evaluated per search.
pub const MAX_QUERY_TOKENS: usize = 64;
/// PD-262 hard ceiling on top-k hits returned by a single search call.
pub const MAX_SEARCH_LIMIT: usize = 200;

/// Default Okapi BM25 term-frequency saturation parameter `k1`.
pub const DEFAULT_BM25_K1: f64 = 1.5;
/// Default Okapi BM25 document-length normalization parameter `b`.
pub const DEFAULT_BM25_B: f64 = 0.75;
/// Default integer multiplier applied to title tokens so title hits outrank body-only hits.
pub const DEFAULT_TITLE_BOOST: u32 = 2;
/// Maximum excerpt bytes retained per document for search hit previews.
const MAX_EXCERPT_BYTES: usize = 240;

/// Bounded configuration for [`WorkspaceBm25Index`].
#[derive(Debug, Clone, PartialEq)]
pub struct WorkspaceIndexConfig {
    pub max_docs: usize,
    pub max_doc_bytes: usize,
    pub max_tokens_per_doc: usize,
    pub max_total_tokens: usize,
    pub max_unique_terms: usize,
    pub max_query_bytes: usize,
    pub max_query_tokens: usize,
    pub max_search_limit: usize,
    pub k1: f64,
    pub b: f64,
    pub title_boost: u32,
}

impl Default for WorkspaceIndexConfig {
    fn default() -> Self {
        Self {
            max_docs: MAX_WORKSPACE_DOCS,
            max_doc_bytes: MAX_DOC_BYTES,
            max_tokens_per_doc: MAX_TOKENS_PER_DOC,
            max_total_tokens: MAX_TOTAL_TOKENS,
            max_unique_terms: MAX_UNIQUE_TERMS,
            max_query_bytes: MAX_QUERY_BYTES,
            max_query_tokens: MAX_QUERY_TOKENS,
            max_search_limit: MAX_SEARCH_LIMIT,
            k1: DEFAULT_BM25_K1,
            b: DEFAULT_BM25_B,
            title_boost: DEFAULT_TITLE_BOOST,
        }
    }
}

impl WorkspaceIndexConfig {
    /// Validates every budget and BM25 parameter against PD-262 hard ceilings.
    pub fn validate(&self) -> Result<(), WorkspaceIndexError> {
        if self.max_docs == 0 || self.max_docs > MAX_WORKSPACE_DOCS {
            return Err(WorkspaceIndexError::InvalidConfig(format!(
                "max_docs({})는 1..={MAX_WORKSPACE_DOCS} 범위여야 합니다.",
                self.max_docs
            )));
        }
        if self.max_doc_bytes == 0 || self.max_doc_bytes > MAX_DOC_BYTES {
            return Err(WorkspaceIndexError::InvalidConfig(format!(
                "max_doc_bytes({})는 1..={MAX_DOC_BYTES} 범위여야 합니다.",
                self.max_doc_bytes
            )));
        }
        if self.max_tokens_per_doc == 0 || self.max_tokens_per_doc > MAX_TOKENS_PER_DOC {
            return Err(WorkspaceIndexError::InvalidConfig(format!(
                "max_tokens_per_doc({})는 1..={MAX_TOKENS_PER_DOC} 범위여야 합니다.",
                self.max_tokens_per_doc
            )));
        }
        if self.max_total_tokens == 0 || self.max_total_tokens > MAX_TOTAL_TOKENS {
            return Err(WorkspaceIndexError::InvalidConfig(format!(
                "max_total_tokens({})는 1..={MAX_TOTAL_TOKENS} 범위여야 합니다.",
                self.max_total_tokens
            )));
        }
        if self.max_unique_terms == 0 || self.max_unique_terms > MAX_UNIQUE_TERMS {
            return Err(WorkspaceIndexError::InvalidConfig(format!(
                "max_unique_terms({})는 1..={MAX_UNIQUE_TERMS} 범위여야 합니다.",
                self.max_unique_terms
            )));
        }
        if self.max_query_bytes == 0 || self.max_query_bytes > MAX_QUERY_BYTES {
            return Err(WorkspaceIndexError::InvalidConfig(format!(
                "max_query_bytes({})는 1..={MAX_QUERY_BYTES} 범위여야 합니다.",
                self.max_query_bytes
            )));
        }
        if self.max_query_tokens == 0 || self.max_query_tokens > MAX_QUERY_TOKENS {
            return Err(WorkspaceIndexError::InvalidConfig(format!(
                "max_query_tokens({})는 1..={MAX_QUERY_TOKENS} 범위여야 합니다.",
                self.max_query_tokens
            )));
        }
        if self.max_search_limit == 0 || self.max_search_limit > MAX_SEARCH_LIMIT {
            return Err(WorkspaceIndexError::InvalidConfig(format!(
                "max_search_limit({})는 1..={MAX_SEARCH_LIMIT} 범위여야 합니다.",
                self.max_search_limit
            )));
        }
        if !self.k1.is_finite() || !(0.0..=10.0).contains(&self.k1) {
            return Err(WorkspaceIndexError::InvalidConfig(format!(
                "BM25 k1({})는 0.0..=10.0 유한 실수여야 합니다.",
                self.k1
            )));
        }
        if !self.b.is_finite() || !(0.0..=1.0).contains(&self.b) {
            return Err(WorkspaceIndexError::InvalidConfig(format!(
                "BM25 b({})는 0.0..=1.0 유한 실수여야 합니다.",
                self.b
            )));
        }
        if self.title_boost == 0 || self.title_boost > 8 {
            return Err(WorkspaceIndexError::InvalidConfig(format!(
                "title_boost({})는 1..=8 범위여야 합니다.",
                self.title_boost
            )));
        }
        Ok(())
    }
}

/// Fail-Closed error categories for [`WorkspaceBm25Index`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WorkspaceIndexError {
    InvalidConfig(String),
    InvalidDocumentId(String),
    InvalidDocumentPath(String),
    DocumentPathTooLarge {
        doc_id: String,
        actual_bytes: usize,
        limit_bytes: usize,
    },
    DocumentTitleTooLarge {
        doc_id: String,
        actual_bytes: usize,
        limit_bytes: usize,
    },
    DocumentLimitExceeded {
        actual: usize,
        limit: usize,
    },
    DocumentTooLarge {
        doc_id: String,
        actual_bytes: usize,
        limit_bytes: usize,
    },
    DocumentTokenLimitExceeded {
        doc_id: String,
        actual_tokens: usize,
        limit_tokens: usize,
    },
    TotalTokenBudgetExceeded {
        projected: usize,
        limit: usize,
    },
    UniqueTermLimitExceeded {
        projected: usize,
        limit: usize,
    },
    EmptyQuery,
    QueryTooLong {
        actual_bytes: usize,
        limit_bytes: usize,
    },
    QueryTooManyTokens {
        actual_tokens: usize,
        limit_tokens: usize,
    },
    InvalidLimit {
        limit: usize,
        max: usize,
    },
}

impl fmt::Display for WorkspaceIndexError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidConfig(msg) => write!(f, "워크스페이스 인덱스 설정 오류: {msg}"),
            Self::InvalidDocumentId(msg) => write!(f, "잘못된 문서 식별자: {msg}"),
            Self::InvalidDocumentPath(msg) => write!(f, "잘못된 문서 경로: {msg}"),
            Self::DocumentPathTooLarge {
                doc_id,
                actual_bytes,
                limit_bytes,
            } => write!(
                f,
                "문서 '{doc_id}' 경로 크기({actual_bytes} 바이트)가 상한({limit_bytes} 바이트)을 초과했습니다."
            ),
            Self::DocumentTitleTooLarge {
                doc_id,
                actual_bytes,
                limit_bytes,
            } => write!(
                f,
                "문서 '{doc_id}' 제목 크기({actual_bytes} 바이트)가 상한({limit_bytes} 바이트)을 초과했습니다."
            ),
            Self::DocumentLimitExceeded { actual, limit } => write!(
                f,
                "워크스페이스 색인 문서 수({actual})가 상한({limit})을 초과했습니다."
            ),
            Self::DocumentTooLarge {
                doc_id,
                actual_bytes,
                limit_bytes,
            } => write!(
                f,
                "문서 '{doc_id}' 크기({actual_bytes} 바이트)가 상한({limit_bytes} 바이트)을 초과했습니다."
            ),
            Self::DocumentTokenLimitExceeded {
                doc_id,
                actual_tokens,
                limit_tokens,
            } => write!(
                f,
                "문서 '{doc_id}' 토큰 수({actual_tokens})가 상한({limit_tokens})을 초과했습니다."
            ),
            Self::TotalTokenBudgetExceeded { projected, limit } => write!(
                f,
                "워크스페이스 총 토큰 수({projected})가 상한({limit})을 초과했습니다."
            ),
            Self::UniqueTermLimitExceeded { projected, limit } => write!(
                f,
                "워크스페이스 고유 용어 수({projected})가 상한({limit})을 초과했습니다."
            ),
            Self::EmptyQuery => write!(f, "검색어가 비어 있습니다."),
            Self::QueryTooLong {
                actual_bytes,
                limit_bytes,
            } => write!(
                f,
                "검색어 크기({actual_bytes} 바이트)가 상한({limit_bytes} 바이트)을 초과했습니다."
            ),
            Self::QueryTooManyTokens {
                actual_tokens,
                limit_tokens,
            } => write!(
                f,
                "검색어 토큰 수({actual_tokens})가 상한({limit_tokens})을 초과했습니다."
            ),
            Self::InvalidLimit { limit, max } => write!(
                f,
                "검색 결과 상한({limit})은 1..={max} 범위여야 합니다."
            ),
        }
    }
}

impl std::error::Error for WorkspaceIndexError {}

impl From<WorkspaceIndexError> for ConsorsOfficeError {
    fn from(err: WorkspaceIndexError) -> Self {
        match err {
            WorkspaceIndexError::InvalidConfig(_)
            | WorkspaceIndexError::InvalidDocumentId(_)
            | WorkspaceIndexError::InvalidDocumentPath(_)
            | WorkspaceIndexError::EmptyQuery
            | WorkspaceIndexError::InvalidLimit { .. } => {
                ConsorsOfficeError::InvalidArgument(err.to_string())
            }
            WorkspaceIndexError::DocumentPathTooLarge { .. }
            | WorkspaceIndexError::DocumentTitleTooLarge { .. }
            | WorkspaceIndexError::DocumentLimitExceeded { .. }
            | WorkspaceIndexError::DocumentTooLarge { .. }
            | WorkspaceIndexError::DocumentTokenLimitExceeded { .. }
            | WorkspaceIndexError::TotalTokenBudgetExceeded { .. }
            | WorkspaceIndexError::UniqueTermLimitExceeded { .. }
            | WorkspaceIndexError::QueryTooLong { .. }
            | WorkspaceIndexError::QueryTooManyTokens { .. } => {
                ConsorsOfficeError::ResourceBudgetExceeded(err.to_string())
            }
        }
    }
}

/// Input payload for indexing or incrementally updating one workspace document.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkspaceDocumentInput<'a> {
    pub doc_id: &'a str,
    pub title: &'a str,
    pub path: Option<&'a str>,
    pub content: &'a str,
}

/// One ranked search hit returned by [`WorkspaceBm25Index::search`].
#[derive(Debug, Clone, PartialEq)]
pub struct WorkspaceSearchHit {
    pub doc_id: String,
    pub title: String,
    pub path: Option<String>,
    pub score: f64,
    pub matched_terms: usize,
    pub excerpt: String,
}

/// Live accounting statistics for [`WorkspaceBm25Index`].
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct WorkspaceIndexStats {
    pub doc_count: usize,
    pub total_tokens: usize,
    pub active_unique_terms: usize,
    pub avg_doc_len: f64,
}

#[derive(Debug, Clone)]
struct IndexedDocSlot {
    doc_id: String,
    title: String,
    path: Option<String>,
    excerpt: String,
    doc_len: u32,
    term_freqs: Vec<(u32, u32)>,
}

/// Zero-dependency in-memory Okapi BM25 inverted index supporting incremental updates.
#[derive(Debug, Clone)]
pub struct WorkspaceBm25Index {
    config: WorkspaceIndexConfig,
    id_to_slot: HashMap<String, u32>,
    slots: Vec<Option<IndexedDocSlot>>,
    free_slots: Vec<u32>,
    term_to_id: HashMap<String, u32>,
    id_to_term: Vec<Option<String>>,
    free_term_ids: Vec<u32>,
    /// Compact posting lists: `postings[term_id]` stores `(slot_id, term_frequency)`.
    postings: Vec<Vec<(u32, u32)>>,
    doc_count: usize,
    total_tokens: usize,
    active_unique_terms: usize,
}

impl WorkspaceBm25Index {
    /// Creates an empty workspace index with validated configuration bounds.
    pub fn new(config: WorkspaceIndexConfig) -> Result<Self, WorkspaceIndexError> {
        config.validate()?;
        Ok(Self {
            config,
            id_to_slot: HashMap::new(),
            slots: Vec::new(),
            free_slots: Vec::new(),
            term_to_id: HashMap::new(),
            id_to_term: Vec::new(),
            free_term_ids: Vec::new(),
            postings: Vec::new(),
            doc_count: 0,
            total_tokens: 0,
            active_unique_terms: 0,
        })
    }

    /// Creates an empty workspace index with default PD-262 bounds.
    pub fn with_defaults() -> Self {
        Self::new(WorkspaceIndexConfig::default())
            .expect("default WorkspaceIndexConfig must always satisfy hard ceilings")
    }

    /// Returns the active immutable configuration.
    pub fn config(&self) -> &WorkspaceIndexConfig {
        &self.config
    }

    /// Returns current document, token, and vocabulary counts.
    pub fn stats(&self) -> WorkspaceIndexStats {
        let avg_doc_len = if self.doc_count == 0 {
            0.0
        } else {
            self.total_tokens as f64 / self.doc_count as f64
        };
        WorkspaceIndexStats {
            doc_count: self.doc_count,
            total_tokens: self.total_tokens,
            active_unique_terms: self.active_unique_terms,
            avg_doc_len,
        }
    }

    /// Returns `true` if `doc_id` is currently present in the index.
    pub fn contains_document(&self, doc_id: &str) -> bool {
        self.id_to_slot.contains_key(doc_id)
    }

    /// Atomically inserts a new document or replaces an existing document with the same `doc_id`.
    ///
    /// If any PD-262 budget check fails, the index state remains completely unchanged.
    pub fn upsert_document(
        &mut self,
        input: WorkspaceDocumentInput<'_>,
    ) -> Result<(), WorkspaceIndexError> {
        validate_doc_id(input.doc_id)?;
        if let Some(path) = input.path {
            validate_doc_path(input.doc_id, path)?;
        }
        if input.title.len() > MAX_DOC_TITLE_BYTES {
            return Err(WorkspaceIndexError::DocumentTitleTooLarge {
                doc_id: input.doc_id.to_string(),
                actual_bytes: input.title.len(),
                limit_bytes: MAX_DOC_TITLE_BYTES,
            });
        }
        if input.content.len() > self.config.max_doc_bytes {
            return Err(WorkspaceIndexError::DocumentTooLarge {
                doc_id: input.doc_id.to_string(),
                actual_bytes: input.content.len(),
                limit_bytes: self.config.max_doc_bytes,
            });
        }

        let existing_slot = self.id_to_slot.get(input.doc_id).copied();
        if existing_slot.is_none() && self.doc_count >= self.config.max_docs {
            return Err(WorkspaceIndexError::DocumentLimitExceeded {
                actual: self.doc_count.saturating_add(1),
                limit: self.config.max_docs,
            });
        }

        // Tokenize title (weighted by `title_boost`) and body into per-term frequencies before
        // touching any index state so any overflow fails closed atomically.
        let mut local_tf: HashMap<String, u32> = HashMap::new();
        let mut weighted_tokens = 0usize;

        let title_tokens = tokenize_korean_and_alnum(
            input.title,
            self.config.max_tokens_per_doc.saturating_add(1),
        );
        let boost = self.config.title_boost;
        for token in title_tokens {
            weighted_tokens = weighted_tokens.saturating_add(boost as usize);
            if weighted_tokens > self.config.max_tokens_per_doc {
                return Err(WorkspaceIndexError::DocumentTokenLimitExceeded {
                    doc_id: input.doc_id.to_string(),
                    actual_tokens: weighted_tokens,
                    limit_tokens: self.config.max_tokens_per_doc,
                });
            }
            let entry = local_tf.entry(token).or_insert(0);
            *entry = entry.saturating_add(boost);
        }

        let body_budget = self
            .config
            .max_tokens_per_doc
            .saturating_sub(weighted_tokens)
            .saturating_add(1);
        let body_tokens = tokenize_korean_and_alnum(input.content, body_budget);
        for token in body_tokens {
            weighted_tokens = weighted_tokens.saturating_add(1);
            if weighted_tokens > self.config.max_tokens_per_doc {
                return Err(WorkspaceIndexError::DocumentTokenLimitExceeded {
                    doc_id: input.doc_id.to_string(),
                    actual_tokens: weighted_tokens,
                    limit_tokens: self.config.max_tokens_per_doc,
                });
            }
            let entry = local_tf.entry(token).or_insert(0);
            *entry = entry.saturating_add(1);
        }

        let old_doc_len = existing_slot
            .and_then(|slot| self.slots.get(slot as usize))
            .and_then(Option::as_ref)
            .map_or(0usize, |meta| meta.doc_len as usize);

        let projected_total_tokens = self
            .total_tokens
            .saturating_sub(old_doc_len)
            .saturating_add(weighted_tokens);
        if projected_total_tokens > self.config.max_total_tokens {
            return Err(WorkspaceIndexError::TotalTokenBudgetExceeded {
                projected: projected_total_tokens,
                limit: self.config.max_total_tokens,
            });
        }

        // Compute exact projected active unique terms accounting for terms that will become active
        // vs terms removed from the replaced document.
        let mut removed_unique = 0usize;
        let mut old_only_term_ids: HashSet<u32> = HashSet::new();
        if let Some(slot_id) = existing_slot {
            if let Some(old_meta) = self.slots.get(slot_id as usize).and_then(Option::as_ref) {
                for &(tid, _) in &old_meta.term_freqs {
                    if self.postings[tid as usize].len() == 1 {
                        removed_unique = removed_unique.saturating_add(1);
                        old_only_term_ids.insert(tid);
                    }
                }
            }
        }
        let mut newly_active_terms = 0usize;
        for term in local_tf.keys() {
            match self.term_to_id.get(term).copied() {
                None => newly_active_terms = newly_active_terms.saturating_add(1),
                Some(tid)
                    if self.postings[tid as usize].is_empty()
                        || old_only_term_ids.contains(&tid) =>
                {
                    newly_active_terms = newly_active_terms.saturating_add(1);
                }
                Some(_) => {}
            }
        }
        let projected_unique = self
            .active_unique_terms
            .saturating_sub(removed_unique)
            .saturating_add(newly_active_terms);
        if projected_unique > self.config.max_unique_terms {
            return Err(WorkspaceIndexError::UniqueTermLimitExceeded {
                projected: projected_unique,
                limit: self.config.max_unique_terms,
            });
        }

        // All Fail-Closed checks passed; apply mutation.
        let slot_id = if let Some(slot_id) = existing_slot {
            self.remove_slot_postings(slot_id);
            slot_id
        } else if let Some(reused) = self.free_slots.pop() {
            self.doc_count = self.doc_count.saturating_add(1);
            reused
        } else {
            let next = u32::try_from(self.slots.len()).map_err(|_| {
                WorkspaceIndexError::DocumentLimitExceeded {
                    actual: self.slots.len().saturating_add(1),
                    limit: self.config.max_docs,
                }
            })?;
            self.slots.push(None);
            self.doc_count = self.doc_count.saturating_add(1);
            next
        };

        let mut term_freqs = Vec::with_capacity(local_tf.len());
        for (term, tf) in local_tf {
            let term_id = self.intern_term(term);
            let plist = &mut self.postings[term_id as usize];
            if plist.is_empty() {
                self.active_unique_terms = self.active_unique_terms.saturating_add(1);
            }
            plist.push((slot_id, tf));
            term_freqs.push((term_id, tf));
        }

        let doc_len = u32::try_from(weighted_tokens).unwrap_or(u32::MAX);
        self.total_tokens = self.total_tokens.saturating_add(weighted_tokens);
        self.id_to_slot.insert(input.doc_id.to_string(), slot_id);
        self.slots[slot_id as usize] = Some(IndexedDocSlot {
            doc_id: input.doc_id.to_string(),
            title: input.title.to_string(),
            path: input.path.map(ToString::to_string),
            excerpt: build_bounded_excerpt(input.content, MAX_EXCERPT_BYTES),
            doc_len,
            term_freqs,
        });

        Ok(())
    }

    /// Incrementally removes `doc_id` from the index, returning `true` if it existed.
    pub fn remove_document(&mut self, doc_id: &str) -> bool {
        let Some(slot_id) = self.id_to_slot.remove(doc_id) else {
            return false;
        };
        self.remove_slot_postings(slot_id);
        self.slots[slot_id as usize] = None;
        self.free_slots.push(slot_id);
        self.doc_count = self.doc_count.saturating_sub(1);
        true
    }

    /// Searches the workspace index with Okapi BM25 ranking and deterministic tie-breaking.
    pub fn search(
        &self,
        query: &str,
        limit: usize,
    ) -> Result<Vec<WorkspaceSearchHit>, WorkspaceIndexError> {
        if limit == 0 || limit > self.config.max_search_limit {
            return Err(WorkspaceIndexError::InvalidLimit {
                limit,
                max: self.config.max_search_limit,
            });
        }
        if query.len() > self.config.max_query_bytes {
            return Err(WorkspaceIndexError::QueryTooLong {
                actual_bytes: query.len(),
                limit_bytes: self.config.max_query_bytes,
            });
        }
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Err(WorkspaceIndexError::EmptyQuery);
        }

        let raw_tokens =
            tokenize_korean_and_alnum(trimmed, self.config.max_query_tokens.saturating_add(1));
        if raw_tokens.is_empty() {
            return Err(WorkspaceIndexError::EmptyQuery);
        }
        if raw_tokens.len() > self.config.max_query_tokens {
            return Err(WorkspaceIndexError::QueryTooManyTokens {
                actual_tokens: raw_tokens.len(),
                limit_tokens: self.config.max_query_tokens,
            });
        }
        let mut unique_query_tokens: Vec<String> = Vec::with_capacity(raw_tokens.len());
        let mut seen = HashSet::with_capacity(raw_tokens.len());
        for token in raw_tokens {
            if seen.insert(token.clone()) {
                unique_query_tokens.push(token);
            }
        }

        if self.doc_count == 0 || self.total_tokens == 0 {
            return Ok(Vec::new());
        }

        let n = self.doc_count as f64;
        let avgdl = (self.total_tokens as f64 / n).max(1.0);
        let k1 = self.config.k1;
        let b = self.config.b;

        let mut scores: HashMap<u32, (f64, usize)> = HashMap::new();
        for qtok in &unique_query_tokens {
            let Some(&term_id) = self.term_to_id.get(qtok) else {
                continue;
            };
            let plist = &self.postings[term_id as usize];
            if plist.is_empty() {
                continue;
            }
            let df = plist.len() as f64;
            // Non-negative smoothed Okapi BM25 IDF variant so common terms in small sets stay > 0.
            let idf = (1.0 + (n - df + 0.5) / (df + 0.5)).ln();
            for &(slot_id, tf_u32) in plist {
                let Some(meta) = self.slots[slot_id as usize].as_ref() else {
                    continue;
                };
                let tf = f64::from(tf_u32);
                let dl = f64::from(meta.doc_len).max(1.0);
                let denom = tf + k1 * (1.0 - b + b * (dl / avgdl));
                let contrib = if denom > 0.0 {
                    idf * (tf * (k1 + 1.0)) / denom
                } else {
                    0.0
                };
                let entry = scores.entry(slot_id).or_insert((0.0, 0));
                entry.0 += contrib;
                entry.1 = entry.1.saturating_add(1);
            }
        }

        let mut ranked: Vec<(u32, f64, usize)> = scores
            .into_iter()
            .filter(|(_, (score, _))| score.is_finite() && *score > 0.0)
            .map(|(slot_id, (score, matched))| (slot_id, score, matched))
            .collect();

        ranked.sort_by(|a, b| {
            b.1.partial_cmp(&a.1)
                .unwrap_or(Ordering::Equal)
                .then_with(|| b.2.cmp(&a.2))
                .then_with(|| {
                    let da = self.slots[a.0 as usize]
                        .as_ref()
                        .map_or("", |m| m.doc_id.as_str());
                    let db = self.slots[b.0 as usize]
                        .as_ref()
                        .map_or("", |m| m.doc_id.as_str());
                    da.cmp(db)
                })
        });
        ranked.truncate(limit);

        let hits = ranked
            .into_iter()
            .filter_map(|(slot_id, score, matched_terms)| {
                let meta = self.slots[slot_id as usize].as_ref()?;
                Some(WorkspaceSearchHit {
                    doc_id: meta.doc_id.clone(),
                    title: meta.title.clone(),
                    path: meta.path.clone(),
                    score,
                    matched_terms,
                    excerpt: meta.excerpt.clone(),
                })
            })
            .collect();

        Ok(hits)
    }

    fn intern_term(&mut self, term: String) -> u32 {
        if let Some(&existing) = self.term_to_id.get(&term) {
            return existing;
        }
        if let Some(reused) = self.free_term_ids.pop() {
            self.id_to_term[reused as usize] = Some(term.clone());
            self.term_to_id.insert(term, reused);
            return reused;
        }
        let next = u32::try_from(self.postings.len()).expect("term id bounded by MAX_UNIQUE_TERMS");
        self.postings.push(Vec::new());
        self.id_to_term.push(Some(term.clone()));
        self.term_to_id.insert(term, next);
        next
    }

    fn remove_slot_postings(&mut self, slot_id: u32) {
        let Some(old_meta) = self.slots[slot_id as usize].as_ref() else {
            return;
        };
        let old_len = old_meta.doc_len as usize;
        let old_terms = old_meta.term_freqs.clone();
        self.total_tokens = self.total_tokens.saturating_sub(old_len);
        for (term_id, _) in old_terms {
            let plist = &mut self.postings[term_id as usize];
            if let Some(pos) = plist.iter().position(|&(sid, _)| sid == slot_id) {
                plist.swap_remove(pos);
                if plist.is_empty() {
                    *plist = Vec::new();
                    if let Some(removed_term) = self.id_to_term[term_id as usize].take() {
                        self.term_to_id.remove(&removed_term);
                    }
                    self.free_term_ids.push(term_id);
                    self.active_unique_terms = self.active_unique_terms.saturating_sub(1);
                }
            }
        }
    }
}

fn validate_doc_path(doc_id: &str, path: &str) -> Result<(), WorkspaceIndexError> {
    if path.bytes().any(|b| b == 0) {
        return Err(WorkspaceIndexError::InvalidDocumentPath(format!(
            "문서 '{doc_id}' 경로에 NUL 바이트를 포함할 수 없습니다."
        )));
    }
    if path.len() > MAX_DOC_PATH_BYTES {
        return Err(WorkspaceIndexError::DocumentPathTooLarge {
            doc_id: doc_id.to_string(),
            actual_bytes: path.len(),
            limit_bytes: MAX_DOC_PATH_BYTES,
        });
    }
    Ok(())
}

fn validate_doc_id(doc_id: &str) -> Result<(), WorkspaceIndexError> {
    if doc_id.trim().is_empty() {
        return Err(WorkspaceIndexError::InvalidDocumentId(
            "문서 식별자가 비어 있습니다.".to_string(),
        ));
    }
    if doc_id.bytes().any(|b| b == 0) {
        return Err(WorkspaceIndexError::InvalidDocumentId(
            "문서 식별자에 NUL 바이트를 포함할 수 없습니다.".to_string(),
        ));
    }
    if doc_id.len() > MAX_DOC_ID_BYTES {
        return Err(WorkspaceIndexError::InvalidDocumentId(format!(
            "문서 식별자 크기({} 바이트)가 상한({MAX_DOC_ID_BYTES} 바이트)을 초과했습니다.",
            doc_id.len()
        )));
    }
    Ok(())
}

fn is_hangul(ch: char) -> bool {
    ('\u{AC00}'..='\u{D7A3}').contains(&ch) || ('\u{3130}'..='\u{318F}').contains(&ch)
}

fn is_cjk_ideograph(ch: char) -> bool {
    ('\u{4E00}'..='\u{9FFF}').contains(&ch) || ('\u{3400}'..='\u{4DBF}').contains(&ch)
}

/// Tokenizes mixed Korean + CJK + alphanumeric text into Korean/CJK 2-grams (1-gram for singletons)
/// and lowercased alphanumeric words, stopping immediately once `max_tokens` have been emitted.
pub fn tokenize_korean_and_alnum(text: &str, max_tokens: usize) -> Vec<String> {
    if max_tokens == 0 || text.is_empty() {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut hangul_buf: Vec<char> = Vec::new();
    let mut alnum_buf = String::new();

    let flush_hangul = |buf: &mut Vec<char>, out: &mut Vec<String>, limit: usize| {
        if buf.is_empty() || out.len() >= limit {
            buf.clear();
            return;
        }
        if buf.len() == 1 {
            out.push(buf[0].to_string());
        } else {
            for pair in buf.windows(2) {
                if out.len() >= limit {
                    break;
                }
                let mut gram = String::with_capacity(6);
                gram.push(pair[0]);
                gram.push(pair[1]);
                out.push(gram);
            }
        }
        buf.clear();
    };

    let flush_alnum = |buf: &mut String, out: &mut Vec<String>, limit: usize| {
        if buf.is_empty() || out.len() >= limit {
            buf.clear();
            return;
        }
        out.push(std::mem::take(buf));
    };

    for ch in text.chars() {
        if out.len() >= max_tokens {
            break;
        }
        if is_hangul(ch) || is_cjk_ideograph(ch) {
            flush_alnum(&mut alnum_buf, &mut out, max_tokens);
            hangul_buf.push(ch);
        } else if ch.is_alphanumeric() {
            flush_hangul(&mut hangul_buf, &mut out, max_tokens);
            if ch.is_ascii() {
                alnum_buf.push(ch.to_ascii_lowercase());
            } else {
                for lower in ch.to_lowercase() {
                    alnum_buf.push(lower);
                }
            }
        } else {
            flush_hangul(&mut hangul_buf, &mut out, max_tokens);
            flush_alnum(&mut alnum_buf, &mut out, max_tokens);
        }
    }
    flush_hangul(&mut hangul_buf, &mut out, max_tokens);
    flush_alnum(&mut alnum_buf, &mut out, max_tokens);
    out
}

fn build_bounded_excerpt(content: &str, max_bytes: usize) -> String {
    let mut out = String::new();
    let mut prev_ws = false;
    for ch in content.chars() {
        if ch == '\0' || (ch.is_control() && !ch.is_whitespace()) {
            continue;
        }
        let next = if ch.is_whitespace() {
            if out.is_empty() || prev_ws {
                continue;
            }
            prev_ws = true;
            ' '
        } else {
            prev_ws = false;
            ch
        };
        if out.len() + next.len_utf8() > max_bytes {
            break;
        }
        out.push(next);
    }
    while out.ends_with(' ') {
        out.pop();
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokenizer_emits_korean_bigrams_singletons_and_lowercased_alnum() {
        let tokens = tokenize_korean_and_alnum("예산보고서 표 Q3-2027 HWPX!", 64);
        assert_eq!(
            tokens,
            vec!["예산", "산보", "보고", "고서", "표", "q3", "2027", "hwpx"]
        );
    }

    #[test]
    fn indexes_1200_multilingual_documents_with_high_ranking_precision() {
        let mut index = WorkspaceBm25Index::with_defaults();

        for i in 0..1_200usize {
            let doc_id = format!("doc-{i:04}");
            let path = format!("/workspace/docs/{doc_id}.hwpx");
            let (title, body) = match i {
                347 => (
                    "2027년 3분기 재무예산 결산 보고서".to_string(),
                    "본 문서는 2027년 3분기 영업이익과 재무예산 집행률 및 현금흐름표를 상세히 분석합니다. Q3 IFRS 감사 대응 체크리스트 포함."
                        .to_string(),
                ),
                812 => (
                    "연간 일반 회의록".to_string(),
                    "회의에서 3분기 예산 집행 일정을 간단히 언급했습니다.".to_string(),
                ),
                1_099 => (
                    "Rust BM25 Zero-Dependency Search Architecture".to_string(),
                    "Deterministic inverted index with Korean bigram tokenization and fail-closed PD-262 bounds for ConsorsOffice workspace retrieval."
                        .to_string(),
                ),
                _ => (
                    format!("일반 업무 문서 {i}"),
                    format!(
                        "부서 {dept} 프로젝트 진행 현황과 주간 일정 공유 문단 번호 {i}. 공통 안내 사항 및 첨부 목록.",
                        dept = i % 17
                    ),
                ),
            };
            index
                .upsert_document(WorkspaceDocumentInput {
                    doc_id: &doc_id,
                    title: &title,
                    path: Some(&path),
                    content: &body,
                })
                .expect("index document");
        }

        let stats = index.stats();
        assert_eq!(stats.doc_count, 1_200);
        assert!(stats.total_tokens > 15_000);
        assert!(stats.active_unique_terms > 100);

        // Korean query should rank doc-0347 #1 ahead of weaker partial match doc-0812.
        let kr_hits = index
            .search("재무예산 현금흐름표 결산", 5)
            .expect("korean search");
        assert!(!kr_hits.is_empty());
        assert_eq!(kr_hits[0].doc_id, "doc-0347");
        assert!(kr_hits[0].score > 0.0);
        assert!(kr_hits[0].excerpt.contains("현금흐름표"));

        // Mixed Korean + English query should rank doc-0347 #1.
        let mixed_hits = index.search("Q3 IFRS 감사", 5).expect("mixed search");
        assert_eq!(mixed_hits[0].doc_id, "doc-0347");

        // English technical query should rank doc-1099 #1.
        let en_hits = index
            .search("bm25 bigram fail closed", 5)
            .expect("english search");
        assert_eq!(en_hits[0].doc_id, "doc-1099");

        // Deterministic repeated queries produce identical hit lists.
        let repeat_hits = index
            .search("재무예산 현금흐름표 결산", 5)
            .expect("repeat search");
        assert_eq!(kr_hits, repeat_hits);
    }

    #[test]
    fn incremental_upsert_update_and_delete_keep_postings_and_budgets_consistent() {
        let mut index = WorkspaceBm25Index::new(WorkspaceIndexConfig {
            max_docs: 2,
            ..WorkspaceIndexConfig::default()
        })
        .expect("create bounded index");

        index
            .upsert_document(WorkspaceDocumentInput {
                doc_id: "alpha",
                title: "초기 제목",
                path: Some("/a.docx"),
                content: "구버전 키워드 오로라 프로젝트",
            })
            .expect("insert alpha");
        index
            .upsert_document(WorkspaceDocumentInput {
                doc_id: "beta",
                title: "둘째 문서",
                path: Some("/b.hwpx"),
                content: "네뷸라 문서 본문",
            })
            .expect("insert beta");

        assert_eq!(index.search("오로라", 5).unwrap()[0].doc_id, "alpha");

        // Updating an existing doc_id must succeed even at max_docs == 2 and replace old postings.
        index
            .upsert_document(WorkspaceDocumentInput {
                doc_id: "alpha",
                title: "갱신 제목",
                path: Some("/a-v2.docx"),
                content: "신버전 키워드 안드로메다 분석",
            })
            .expect("update alpha");

        assert!(index.search("오로라", 5).unwrap().is_empty());
        let updated_hits = index.search("안드로메다", 5).unwrap();
        assert_eq!(updated_hits.len(), 1);
        assert_eq!(updated_hits[0].doc_id, "alpha");
        assert_eq!(updated_hits[0].path.as_deref(), Some("/a-v2.docx"));

        // Deleting beta frees both document slot and token budget.
        assert!(index.remove_document("beta"));
        assert!(!index.remove_document("beta"));
        assert!(!index.contains_document("beta"));
        assert!(index.search("네뷸라", 5).unwrap().is_empty());
        assert_eq!(index.stats().doc_count, 1);

        // New document can now reuse the freed slot.
        index
            .upsert_document(WorkspaceDocumentInput {
                doc_id: "gamma",
                title: "셋째 문서",
                path: None,
                content: "감마 신규 내용",
            })
            .expect("insert gamma into freed slot");
        assert_eq!(index.stats().doc_count, 2);
        assert_eq!(index.search("감마", 5).unwrap()[0].doc_id, "gamma");
    }

    #[test]
    fn adversarial_budget_overflows_fail_closed_atomically() {
        // Invalid config rejected
        assert!(matches!(
            WorkspaceBm25Index::new(WorkspaceIndexConfig {
                max_docs: MAX_WORKSPACE_DOCS + 1,
                ..WorkspaceIndexConfig::default()
            }),
            Err(WorkspaceIndexError::InvalidConfig(_))
        ));
        assert!(matches!(
            WorkspaceBm25Index::new(WorkspaceIndexConfig {
                b: 1.5,
                ..WorkspaceIndexConfig::default()
            }),
            Err(WorkspaceIndexError::InvalidConfig(_))
        ));

        let mut index = WorkspaceBm25Index::new(WorkspaceIndexConfig {
            max_docs: 2,
            max_doc_bytes: 64,
            max_tokens_per_doc: 10,
            max_total_tokens: 14,
            max_unique_terms: 12,
            max_query_bytes: 32,
            max_query_tokens: 4,
            max_search_limit: 5,
            ..WorkspaceIndexConfig::default()
        })
        .expect("create strict index");

        // Empty / NUL doc_id rejected
        assert!(matches!(
            index.upsert_document(WorkspaceDocumentInput {
                doc_id: "   ",
                title: "t",
                path: None,
                content: "hello",
            }),
            Err(WorkspaceIndexError::InvalidDocumentId(_))
        ));
        assert!(matches!(
            index.upsert_document(WorkspaceDocumentInput {
                doc_id: "bad\0id",
                title: "t",
                path: None,
                content: "hello",
            }),
            Err(WorkspaceIndexError::InvalidDocumentId(_))
        ));

        // Insert baseline doc
        index
            .upsert_document(WorkspaceDocumentInput {
                doc_id: "d1",
                title: "k1",
                path: None,
                content: "one two three four five",
            })
            .expect("insert d1");
        let baseline_stats = index.stats();

        // Oversized document bytes rejected atomically
        assert!(matches!(
            index.upsert_document(WorkspaceDocumentInput {
                doc_id: "d2",
                title: "t",
                path: None,
                content: &"x".repeat(65),
            }),
            Err(WorkspaceIndexError::DocumentTooLarge { .. })
        ));
        assert_eq!(index.stats(), baseline_stats);

        // Per-document token limit overflow rejected atomically
        assert!(matches!(
            index.upsert_document(WorkspaceDocumentInput {
                doc_id: "d2",
                title: "a b c",
                path: None,
                content: "d e f g h i j k",
            }),
            Err(WorkspaceIndexError::DocumentTokenLimitExceeded { .. })
        ));
        assert_eq!(index.stats(), baseline_stats);

        // Total workspace token budget overflow rejected atomically (even when updating d1)
        assert!(matches!(
            index.upsert_document(WorkspaceDocumentInput {
                doc_id: "d2",
                title: "x",
                path: None,
                content: "a1 a2 a3 a4 a5 a6 a7",
            }),
            Err(WorkspaceIndexError::TotalTokenBudgetExceeded { .. })
        ));
        assert_eq!(index.stats(), baseline_stats);
        assert!(!index.contains_document("d2"));

        // Document count limit overflow rejected
        index
            .upsert_document(WorkspaceDocumentInput {
                doc_id: "d2",
                title: "y",
                path: None,
                content: "z1",
            })
            .expect("insert small d2");
        assert!(matches!(
            index.upsert_document(WorkspaceDocumentInput {
                doc_id: "d3",
                title: "z",
                path: None,
                content: "q",
            }),
            Err(WorkspaceIndexError::DocumentLimitExceeded { .. })
        ));

        // Query validation: empty, too long, too many tokens, invalid limit
        assert!(matches!(
            index.search("   ", 5),
            Err(WorkspaceIndexError::EmptyQuery)
        ));
        assert!(matches!(
            index.search(&"a".repeat(33), 5),
            Err(WorkspaceIndexError::QueryTooLong { .. })
        ));
        assert!(matches!(
            index.search("t1 t2 t3 t4 t5", 5),
            Err(WorkspaceIndexError::QueryTooManyTokens { .. })
        ));
        assert!(matches!(
            index.search("one", 0),
            Err(WorkspaceIndexError::InvalidLimit { .. })
        ));
        assert!(matches!(
            index.search("one", 6),
            Err(WorkspaceIndexError::InvalidLimit { .. })
        ));

        // ConsorsOfficeError conversion preserves Fail-Closed categories
        let err: ConsorsOfficeError = WorkspaceIndexError::QueryTooLong {
            actual_bytes: 2048,
            limit_bytes: MAX_QUERY_BYTES,
        }
        .into();
        assert!(matches!(err, ConsorsOfficeError::ResourceBudgetExceeded(_)));
    }

    #[test]
    fn repeated_upsert_and_remove_reclaims_term_slots_within_max_unique_terms() {
        let mut index = WorkspaceBm25Index::new(WorkspaceIndexConfig {
            max_docs: 4,
            max_unique_terms: 8,
            ..WorkspaceIndexConfig::default()
        })
        .expect("create bounded vocab index");

        for round in 0..60usize {
            let doc_id = format!("doc-{}", round % 2);
            let title = format!("t{round}");
            let body = format!("w{round}a w{round}b w{round}c");
            index
                .upsert_document(WorkspaceDocumentInput {
                    doc_id: &doc_id,
                    title: &title,
                    path: Some("/workspace/rotating.hwpx"),
                    content: &body,
                })
                .expect("upsert rotating terms");
            assert!(
                index.term_to_id.len() <= 8,
                "term_to_id leaked past max_unique_terms: {}",
                index.term_to_id.len()
            );
            assert!(
                index.postings.len() <= 8,
                "postings leaked past max_unique_terms: {}",
                index.postings.len()
            );
            assert!(
                index.id_to_term.len() <= 8,
                "id_to_term leaked past max_unique_terms: {}",
                index.id_to_term.len()
            );
            let hits = index
                .search(&format!("w{round}b"), 5)
                .expect("search active");
            assert_eq!(hits.len(), 1);
            assert_eq!(hits[0].doc_id, doc_id);
        }

        assert!(index.remove_document("doc-0"));
        assert!(index.remove_document("doc-1"));
        assert!(index.term_to_id.is_empty());
        assert_eq!(index.stats().active_unique_terms, 0);
        assert_eq!(index.stats().total_tokens, 0);
    }

    #[test]
    fn title_boost_one_path_bounds_and_duplicate_query_tokens_fail_closed() {
        let mut index = WorkspaceBm25Index::new(WorkspaceIndexConfig {
            max_tokens_per_doc: 3,
            max_query_tokens: 4,
            title_boost: 1,
            ..WorkspaceIndexConfig::default()
        })
        .expect("create strict title/query index");

        // title_boost == 1 with empty body must reject > max_tokens_per_doc title tokens (not silently truncate)
        assert!(matches!(
            index.upsert_document(WorkspaceDocumentInput {
                doc_id: "d-title",
                title: "one two three four",
                path: None,
                content: "",
            }),
            Err(WorkspaceIndexError::DocumentTokenLimitExceeded {
                actual_tokens: 4,
                limit_tokens: 3,
                ..
            })
        ));
        assert!(!index.contains_document("d-title"));

        // NUL byte and oversized path must fail closed
        assert!(matches!(
            index.upsert_document(WorkspaceDocumentInput {
                doc_id: "d-nul-path",
                title: "ok",
                path: Some("/workspace/bad\0path.hwpx"),
                content: "body",
            }),
            Err(WorkspaceIndexError::InvalidDocumentPath(_))
        ));
        let huge_path = "a".repeat(MAX_DOC_PATH_BYTES + 1);
        assert!(matches!(
            index.upsert_document(WorkspaceDocumentInput {
                doc_id: "d-big-path",
                title: "ok",
                path: Some(&huge_path),
                content: "body",
            }),
            Err(WorkspaceIndexError::DocumentPathTooLarge { .. })
        ));

        let err_nul: ConsorsOfficeError =
            WorkspaceIndexError::InvalidDocumentPath("bad".to_string()).into();
        assert!(matches!(err_nul, ConsorsOfficeError::InvalidArgument(_)));
        let err_big: ConsorsOfficeError = WorkspaceIndexError::DocumentPathTooLarge {
            doc_id: "d".to_string(),
            actual_bytes: MAX_DOC_PATH_BYTES + 1,
            limit_bytes: MAX_DOC_PATH_BYTES,
        }
        .into();
        assert!(matches!(
            err_big,
            ConsorsOfficeError::ResourceBudgetExceeded(_)
        ));

        // Duplicate leading query tokens exceeding max_query_tokens must fail closed instead of dropping tail
        index
            .upsert_document(WorkspaceDocumentInput {
                doc_id: "d-ok",
                title: "target",
                path: Some("/workspace/ok.hwpx"),
                content: "alpha",
            })
            .expect("insert d-ok");
        assert!(matches!(
            index.search("a a a a a target", 5),
            Err(WorkspaceIndexError::QueryTooManyTokens {
                actual_tokens: 5,
                limit_tokens: 4,
            })
        ));
    }
}
