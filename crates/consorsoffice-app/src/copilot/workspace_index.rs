//! Zero-dependency pure-Rust multi-file hierarchical outline tree + Korean bigram/ASCII BM25
//! + cross-document PageRank workspace indexer multiplexed onto `run_smart_assistant`.
//!
//! Enforces strict Fail-Closed bounds (`MAX_INDEX_FILES`, `MAX_INDEX_BYTES`, `MAX_CHUNKS`) and
//! attaches provenance-anchored citations (`doc#p3`, `file#Sheet1!B2:D10`) to every hit.

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::fmt::Write as _;
use std::sync::{Mutex, OnceLock};

use consorsoffice_formats::{ConsorsOfficeError, StrictJsonValue};
use sha2::{Digest, Sha256};

use super::cache::clamp_utf8_boundary;
use super::types::push_json_str;

pub const MAX_INDEX_FILES: usize = 32;
pub const MAX_INDEX_BYTES: usize = 16 * 1024 * 1024;
pub const MAX_CHUNKS: usize = 2_048;
pub const MAX_SEARCH_RESULTS: usize = 32;
pub const MAX_QUERY_BYTES: usize = 512;
const MAX_CACHED_INDEXES: usize = 8;
const MAX_SNIPPET_BYTES: usize = 280;
const MIN_THIN_NODE_BYTES: usize = 48;
const BM25_K1: f64 = 1.5;
const BM25_B: f64 = 0.75;
const PAGERANK_DAMPING: f64 = 0.85;
const PAGERANK_ITERS: usize = 12;

#[derive(Debug, Clone)]
pub struct WorkspaceFileInput {
    pub id: String,
    pub name: String,
    pub format: String,
    pub text: String,
    pub sections: Vec<WorkspaceSectionInput>,
    pub sheets: Vec<WorkspaceSheetInput>,
}

#[derive(Debug, Clone)]
pub struct WorkspaceSectionInput {
    pub title: String,
    pub level: u8,
    pub page: Option<usize>,
    pub paragraph_index: Option<usize>,
    pub text: String,
}

#[derive(Debug, Clone)]
pub struct WorkspaceSheetInput {
    pub name: String,
    pub range: Option<String>,
    pub text: String,
    pub rows: Vec<Vec<String>>,
}

#[derive(Debug, Clone)]
pub struct IndexNode {
    pub node_id: usize,
    pub doc_idx: usize,
    pub doc_id: String,
    pub file_name: String,
    pub citation: String,
    pub heading_path: Vec<String>,
    pub text: String,
    pub token_len: usize,
}

#[derive(Debug, Clone)]
pub struct WorkspaceSearchHit {
    pub doc_id: String,
    pub file_name: String,
    pub citation: String,
    pub score: f64,
    pub snippet: String,
    pub heading_path: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct WorkspaceIndex {
    pub index_id: String,
    pub indexed_files: usize,
    pub nodes: Vec<IndexNode>,
    postings: HashMap<String, Vec<(usize, u32)>>,
    doc_freq: HashMap<String, usize>,
    avg_doc_len: f64,
    pagerank: Vec<f64>,
}

static INDEX_CACHE: OnceLock<Mutex<VecDeque<WorkspaceIndex>>> = OnceLock::new();

fn cache_store() -> &'static Mutex<VecDeque<WorkspaceIndex>> {
    INDEX_CACHE.get_or_init(|| Mutex::new(VecDeque::with_capacity(MAX_CACHED_INDEXES)))
}

fn is_hangul_syllable(ch: char) -> bool {
    ('\u{AC00}'..='\u{D7A3}').contains(&ch)
}

/// Tokenizes mixed Korean and ASCII text into lowercase ASCII words and overlapping Korean
/// syllable bigrams (plus full short Hangul words) so compound-noun queries match without
/// external morphological dictionaries.
pub fn tokenize_ko_ascii(text: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let chars: Vec<char> = text.chars().collect();
    let mut i = 0usize;
    while i < chars.len() {
        let c = chars[i];
        if c.is_ascii_alphanumeric() {
            let start = i;
            while i < chars.len() && (chars[i].is_ascii_alphanumeric() || chars[i] == '_') {
                i += 1;
            }
            if i - start >= 2 || chars[start].is_ascii_digit() {
                let word: String = chars[start..i]
                    .iter()
                    .map(char::to_ascii_lowercase)
                    .collect();
                tokens.push(word);
            }
            continue;
        }
        if is_hangul_syllable(c) {
            let start = i;
            while i < chars.len() && is_hangul_syllable(chars[i]) {
                i += 1;
            }
            let run = &chars[start..i];
            if run.len() == 1 {
                tokens.push(run[0].to_string());
            } else {
                if run.len() <= 8 {
                    tokens.push(run.iter().collect());
                }
                for pair in run.windows(2) {
                    let mut bi = String::with_capacity(6);
                    bi.push(pair[0]);
                    bi.push(pair[1]);
                    tokens.push(bi);
                }
            }
            continue;
        }
        i += 1;
    }
    tokens
}

fn detect_heading_line(line: &str) -> Option<(u8, String)> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(rest) = trimmed.strip_prefix('#') {
        let hashes = 1 + rest.bytes().take_while(|&b| b == b'#').count();
        if hashes <= 6 {
            let title = trimmed[hashes..].trim();
            if !title.is_empty() {
                return Some((hashes as u8, title.to_string()));
            }
        }
    }
    if trimmed.starts_with("제") && trimmed.len() <= 96 {
        let has_article = trimmed.contains("장")
            || trimmed.contains("절")
            || trimmed.contains("조")
            || trimmed.contains("관");
        if has_article {
            return Some((2, trimmed.to_string()));
        }
    }
    None
}

fn parse_page_marker(line: &str) -> Option<usize> {
    let trimmed = line.trim();
    for prefix in ["--- page ", "[page ", "## page ", "=== page "] {
        if let Some(rest) = trimmed.to_ascii_lowercase().strip_prefix(prefix) {
            let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
            if let Ok(p) = digits.parse::<usize>() {
                if p >= 1 {
                    return Some(p);
                }
            }
        }
    }
    None
}

fn build_nodes_from_raw_text(
    doc_idx: usize,
    file: &WorkspaceFileInput,
    next_id: &mut usize,
) -> Result<Vec<IndexNode>, ConsorsOfficeError> {
    let mut nodes: Vec<IndexNode> = Vec::new();
    let mut heading_stack: Vec<(u8, String)> = Vec::new();
    let mut current_page: usize = 1;
    let mut current_buf = String::new();
    let mut current_para: usize = 0;

    let flush = |nodes: &mut Vec<IndexNode>,
                 next_id: &mut usize,
                 buf: &mut String,
                 heading_stack: &[(u8, String)],
                 page: usize,
                 para_idx: usize|
     -> Result<(), ConsorsOfficeError> {
        let trimmed = buf.trim();
        if trimmed.is_empty() {
            buf.clear();
            return Ok(());
        }
        if *next_id >= MAX_CHUNKS {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "워크스페이스 인덱스 청크 수가 상한({MAX_CHUNKS}개)을 초과했습니다."
            )));
        }
        let path: Vec<String> = if heading_stack.is_empty() {
            vec![file.name.clone()]
        } else {
            heading_stack.iter().map(|(_, t)| t.clone()).collect()
        };
        // Tree thinning: merge tiny adjacent text fragments that share identical heading path & page.
        if let Some(last) = nodes.last_mut() {
            if last.doc_idx == doc_idx
                && last.heading_path == path
                && last.text.len() < MIN_THIN_NODE_BYTES
                && last.text.len() + trimmed.len() <= 2_048
            {
                last.text.push('\n');
                last.text.push_str(trimmed);
                buf.clear();
                return Ok(());
            }
        }
        let citation = if file.format.eq_ignore_ascii_case("pdf") {
            format!("{}#p{page}", file.id)
        } else {
            format!("{}#p{page}:para{para_idx}", file.id)
        };
        let id = *next_id;
        *next_id += 1;
        nodes.push(IndexNode {
            node_id: id,
            doc_idx,
            doc_id: file.id.clone(),
            file_name: file.name.clone(),
            citation,
            heading_path: path,
            text: trimmed.to_string(),
            token_len: 0,
        });
        buf.clear();
        Ok(())
    };

    for (line_idx, line) in file.text.lines().enumerate() {
        if let Some(page) = parse_page_marker(line) {
            flush(
                &mut nodes,
                next_id,
                &mut current_buf,
                &heading_stack,
                current_page,
                current_para,
            )?;
            current_page = page;
            current_para = line_idx;
            continue;
        }
        if let Some((level, title)) = detect_heading_line(line) {
            flush(
                &mut nodes,
                next_id,
                &mut current_buf,
                &heading_stack,
                current_page,
                current_para,
            )?;
            while heading_stack.last().is_some_and(|(lvl, _)| *lvl >= level) {
                heading_stack.pop();
            }
            heading_stack.push((level, title.clone()));
            current_para = line_idx;
            current_buf.push_str(&title);
            current_buf.push('\n');
            continue;
        }
        if line.trim().is_empty() && current_buf.len() >= 256 {
            flush(
                &mut nodes,
                next_id,
                &mut current_buf,
                &heading_stack,
                current_page,
                current_para,
            )?;
            current_para = line_idx + 1;
            continue;
        }
        if current_buf.len() + line.len() > 2_048 {
            flush(
                &mut nodes,
                next_id,
                &mut current_buf,
                &heading_stack,
                current_page,
                current_para,
            )?;
            current_para = line_idx;
        }
        current_buf.push_str(line);
        current_buf.push('\n');
    }
    flush(
        &mut nodes,
        next_id,
        &mut current_buf,
        &heading_stack,
        current_page,
        current_para,
    )?;
    Ok(nodes)
}

fn col_letters(col_1based: usize) -> String {
    let mut n = col_1based.max(1);
    let mut buf = Vec::new();
    while n > 0 {
        let rem = (n - 1) % 26;
        buf.push((b'A' + rem as u8) as char);
        n = (n - 1) / 26;
    }
    buf.reverse();
    buf.into_iter().collect()
}

fn compute_doc_pagerank(files: &[WorkspaceFileInput], nodes: &[IndexNode]) -> Vec<f64> {
    let n = files.len();
    if n == 0 {
        return Vec::new();
    }
    if n == 1 {
        return vec![1.0];
    }
    // Build cross-document reference graph: if doc i mentions doc j's id/name or sheet name -> edge i -> j.
    let mut adj: Vec<Vec<usize>> = vec![Vec::new(); n];
    let doc_text_lower: Vec<String> = (0..n)
        .map(|d| {
            let mut s = String::new();
            for node in nodes.iter().filter(|nd| nd.doc_idx == d) {
                s.push_str(&node.text.to_ascii_lowercase());
                s.push('\n');
            }
            s
        })
        .collect();
    for (i, text) in doc_text_lower.iter().enumerate() {
        for (j, target) in files.iter().enumerate() {
            if i == j {
                continue;
            }
            let id_l = target.id.to_ascii_lowercase();
            let name_l = target.name.to_ascii_lowercase();
            let stem_l = name_l
                .rsplit_once('.')
                .map_or(name_l.as_str(), |(stem, _)| stem);
            let cited = (id_l.len() >= 3 && text.contains(&id_l))
                || (name_l.len() >= 3 && text.contains(&name_l))
                || (stem_l.len() >= 3 && text.contains(stem_l))
                || target.sheets.iter().any(|sh| {
                    let sh_l = sh.name.to_ascii_lowercase();
                    sh_l.len() >= 3 && text.contains(&sh_l)
                });
            if cited {
                adj[i].push(j);
            }
        }
    }
    let nf = n as f64;
    let mut rank = vec![1.0 / nf; n];
    for _ in 0..PAGERANK_ITERS {
        let mut next = vec![(1.0 - PAGERANK_DAMPING) / nf; n];
        let mut dangling = 0.0;
        for (i, outs) in adj.iter().enumerate() {
            if outs.is_empty() {
                dangling += rank[i];
            } else {
                let share = PAGERANK_DAMPING * rank[i] / (outs.len() as f64);
                for &dst in outs {
                    next[dst] += share;
                }
            }
        }
        let dangling_share = PAGERANK_DAMPING * dangling / nf;
        for r in &mut next {
            *r += dangling_share;
        }
        rank = next;
    }
    let max_r = rank.iter().copied().fold(0.0_f64, f64::max);
    if max_r > 0.0 {
        for r in &mut rank {
            *r /= max_r;
        }
    }
    rank
}

impl WorkspaceIndex {
    /// Builds a bounded hierarchical outline + BM25 + PageRank workspace index (Fail-Closed).
    pub fn build(files: &[WorkspaceFileInput]) -> Result<Self, ConsorsOfficeError> {
        if files.is_empty() {
            return Err(ConsorsOfficeError::InvalidArgument(
                "인덱싱할 파일 목록('files')이 비어 있습니다.".to_string(),
            ));
        }
        if files.len() > MAX_INDEX_FILES {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                "워크스페이스 인덱싱 파일 수({})가 상한({MAX_INDEX_FILES}개)을 초과했습니다.",
                files.len()
            )));
        }
        let mut total_bytes = 0usize;
        let mut hasher = Sha256::new();
        for f in files {
            total_bytes = total_bytes
                .saturating_add(f.id.len())
                .saturating_add(f.name.len())
                .saturating_add(f.text.len());
            hasher.update(f.id.as_bytes());
            hasher.update(b"\0");
            hasher.update(f.name.as_bytes());
            hasher.update(b"\0");
            hasher.update(f.text.as_bytes());
            for sec in &f.sections {
                total_bytes = total_bytes
                    .saturating_add(sec.title.len())
                    .saturating_add(sec.text.len());
                hasher.update(sec.title.as_bytes());
                hasher.update(sec.text.as_bytes());
            }
            for sh in &f.sheets {
                total_bytes = total_bytes
                    .saturating_add(sh.name.len())
                    .saturating_add(sh.text.len());
                hasher.update(sh.name.as_bytes());
                hasher.update(b"\0");
                hasher.update(sh.text.as_bytes());
                hasher.update(b"\0");
                for row in &sh.rows {
                    for cell in row {
                        total_bytes = total_bytes.saturating_add(cell.len());
                        hasher.update(cell.as_bytes());
                        hasher.update(b"\x1f");
                    }
                    hasher.update(b"\x1e");
                }
            }
            if total_bytes > MAX_INDEX_BYTES {
                return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                    "워크스페이스 인덱싱 총 바이트({total_bytes})가 상한({MAX_INDEX_BYTES} B)을 초과했습니다."
                )));
            }
        }

        let mut nodes: Vec<IndexNode> = Vec::new();
        let mut next_id = 0usize;
        for (doc_idx, file) in files.iter().enumerate() {
            if !file.sections.is_empty() {
                let mut stack: Vec<(u8, String)> = Vec::new();
                for (sec_idx, sec) in file.sections.iter().enumerate() {
                    if next_id >= MAX_CHUNKS {
                        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                            "워크스페이스 인덱스 청크 수가 상한({MAX_CHUNKS}개)을 초과했습니다."
                        )));
                    }
                    let lvl = sec.level.clamp(1, 6);
                    while stack.last().is_some_and(|(l, _)| *l >= lvl) {
                        stack.pop();
                    }
                    if !sec.title.trim().is_empty() {
                        stack.push((lvl, sec.title.trim().to_string()));
                    }
                    let heading_path: Vec<String> = if stack.is_empty() {
                        vec![file.name.clone()]
                    } else {
                        stack.iter().map(|(_, t)| t.clone()).collect()
                    };
                    let citation = if let Some(page) = sec.page {
                        format!("{}#p{page}", file.id)
                    } else if let Some(para) = sec.paragraph_index {
                        format!("{}#para{para}", file.id)
                    } else {
                        format!("{}#p{}", file.id, sec_idx + 1)
                    };
                    let mut combined = String::new();
                    if !sec.title.trim().is_empty() {
                        combined.push_str(sec.title.trim());
                        if !sec.text.trim().is_empty() {
                            combined.push('\n');
                        }
                    }
                    combined.push_str(sec.text.trim());
                    nodes.push(IndexNode {
                        node_id: next_id,
                        doc_idx,
                        doc_id: file.id.clone(),
                        file_name: file.name.clone(),
                        citation,
                        heading_path,
                        text: combined,
                        token_len: 0,
                    });
                    next_id += 1;
                }
            }

            if !file.sheets.is_empty() {
                for sh in &file.sheets {
                    if next_id >= MAX_CHUNKS {
                        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
                            "워크스페이스 인덱스 청크 수가 상한({MAX_CHUNKS}개)을 초과했습니다."
                        )));
                    }
                    let range = sh.range.clone().unwrap_or_else(|| {
                        let row_cnt = sh.rows.len().max(1);
                        let col_cnt = sh.rows.iter().map(Vec::len).max().unwrap_or(1).max(1);
                        format!("A1:{}{row_cnt}", col_letters(col_cnt))
                    });
                    let mut combined = String::new();
                    if !sh.text.trim().is_empty() {
                        combined.push_str(sh.text.trim());
                    }
                    if !sh.rows.is_empty() {
                        if !combined.is_empty() {
                            combined.push('\n');
                        }
                        for (r_idx, row) in sh.rows.iter().enumerate() {
                            if r_idx > 0 {
                                combined.push('\n');
                            }
                            combined.push_str(&row.join("\t"));
                        }
                    }
                    let citation = format!("{}#{}!{range}", file.id, sh.name);
                    nodes.push(IndexNode {
                        node_id: next_id,
                        doc_idx,
                        doc_id: file.id.clone(),
                        file_name: file.name.clone(),
                        citation,
                        heading_path: vec![file.name.clone(), sh.name.clone()],
                        text: combined,
                        token_len: 0,
                    });
                    next_id += 1;
                }
            }

            if !file.text.trim().is_empty() && file.sections.is_empty() && file.sheets.is_empty() {
                let mut parsed = build_nodes_from_raw_text(doc_idx, file, &mut next_id)?;
                nodes.append(&mut parsed);
            }
        }

        // Build inverted index & BM25 statistics.
        let mut postings: HashMap<String, Vec<(usize, u32)>> = HashMap::new();
        let mut doc_freq: HashMap<String, usize> = HashMap::new();
        let mut total_tokens = 0usize;
        for node in &mut nodes {
            let mut full = String::with_capacity(node.text.len() + 64);
            for h in &node.heading_path {
                full.push_str(h);
                full.push(' ');
            }
            full.push_str(&node.text);
            let toks = tokenize_ko_ascii(&full);
            node.token_len = toks.len();
            total_tokens = total_tokens.saturating_add(toks.len());
            let mut tf_map: BTreeMap<String, u32> = BTreeMap::new();
            for t in toks {
                *tf_map.entry(t).or_insert(0) += 1;
            }
            for (term, tf) in tf_map {
                *doc_freq.entry(term.clone()).or_insert(0) += 1;
                postings.entry(term).or_default().push((node.node_id, tf));
            }
        }
        let avg_doc_len = if nodes.is_empty() {
            1.0
        } else {
            (total_tokens as f64) / (nodes.len() as f64)
        };
        let pagerank = compute_doc_pagerank(files, &nodes);

        let digest = hasher.finalize();
        let mut index_id = String::with_capacity(20);
        index_id.push_str("idx_");
        for byte in &digest[..8] {
            let _ = write!(index_id, "{byte:02x}");
        }

        Ok(Self {
            index_id,
            indexed_files: files.len(),
            nodes,
            postings,
            doc_freq,
            avg_doc_len: avg_doc_len.max(1.0),
            pagerank,
        })
    }

    pub fn search(&self, query: &str, max_results: usize) -> Vec<WorkspaceSearchHit> {
        let limit = max_results.clamp(1, MAX_SEARCH_RESULTS);
        let q_tokens = tokenize_ko_ascii(query);
        if q_tokens.is_empty() || self.nodes.is_empty() {
            return Vec::new();
        }
        let n_docs = self.nodes.len() as f64;
        let mut scores: HashMap<usize, f64> = HashMap::new();
        let mut seen_terms = HashMap::new();
        for term in q_tokens {
            if seen_terms.insert(term.clone(), ()).is_some() {
                continue;
            }
            let Some(plist) = self.postings.get(&term) else {
                continue;
            };
            let df = self.doc_freq.get(&term).copied().unwrap_or(1) as f64;
            let idf = ((n_docs - df + 0.5) / (df + 0.5) + 1.0).ln().max(0.01);
            for &(node_id, tf_u32) in plist {
                let tf = f64::from(tf_u32);
                let dl = self.nodes[node_id].token_len as f64;
                let denom = tf + BM25_K1 * (1.0 - BM25_B + BM25_B * (dl / self.avg_doc_len));
                let delta = idf * (tf * (BM25_K1 + 1.0)) / denom.max(1e-6);
                *scores.entry(node_id).or_insert(0.0) += delta;
            }
        }
        let mut ranked: Vec<(usize, f64)> = scores
            .into_iter()
            .map(|(node_id, bm25)| {
                let pr = self
                    .pagerank
                    .get(self.nodes[node_id].doc_idx)
                    .copied()
                    .unwrap_or(0.0);
                (node_id, bm25 * (1.0 + 0.25 * pr))
            })
            .collect();
        ranked.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        ranked.truncate(limit);
        ranked
            .into_iter()
            .map(|(node_id, score)| {
                let node = &self.nodes[node_id];
                let snippet_raw = node.text.replace(['\r', '\n'], " ");
                let snippet = if snippet_raw.len() > MAX_SNIPPET_BYTES {
                    let cut =
                        clamp_utf8_boundary(&snippet_raw, MAX_SNIPPET_BYTES.saturating_sub(3));
                    format!("{}...", &snippet_raw[..cut])
                } else {
                    snippet_raw
                };
                WorkspaceSearchHit {
                    doc_id: node.doc_id.clone(),
                    file_name: node.file_name.clone(),
                    citation: node.citation.clone(),
                    score: (score * 1000.0).round() / 1000.0,
                    snippet,
                    heading_path: node.heading_path.clone(),
                }
            })
            .collect()
    }
}

fn parse_workspace_files(
    entries: &[(String, StrictJsonValue)],
) -> Result<Vec<WorkspaceFileInput>, ConsorsOfficeError> {
    let arr = StrictJsonValue::get_field(entries, "files")
        .and_then(StrictJsonValue::as_array)
        .ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument("요청에 'files' 배열이 필요합니다.".to_string())
        })?;
    if arr.is_empty() {
        return Err(ConsorsOfficeError::InvalidArgument(
            "'files' 배열은 1개 이상의 파일을 포함해야 합니다.".to_string(),
        ));
    }
    if arr.len() > MAX_INDEX_FILES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "워크스페이스 파일 수({})가 상한({MAX_INDEX_FILES}개)을 초과했습니다.",
            arr.len()
        )));
    }
    let mut out = Vec::with_capacity(arr.len());
    for (idx, item) in arr.iter().enumerate() {
        let obj = item.as_object().ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(format!("files[{idx}]는 객체여야 합니다."))
        })?;
        let id = StrictJsonValue::get_str(obj, "id")
            .or_else(|| StrictJsonValue::get_str(obj, "name"))
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 128)
            .ok_or_else(|| {
                ConsorsOfficeError::InvalidArgument(format!(
                    "files[{idx}].id는 비어 있지 않은 128B 이하 문자열이어야 합니다."
                ))
            })?
            .to_string();
        let name = StrictJsonValue::get_str(obj, "name")
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 256)
            .unwrap_or(&id)
            .to_string();
        let format = StrictJsonValue::get_str(obj, "format")
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("txt")
            .to_string();
        let text = StrictJsonValue::get_str(obj, "text")
            .or_else(|| StrictJsonValue::get_str(obj, "content"))
            .unwrap_or("")
            .to_string();

        let mut sections = Vec::new();
        if let Some(raw_secs) =
            StrictJsonValue::get_field(obj, "sections").and_then(StrictJsonValue::as_array)
        {
            for s_item in raw_secs {
                let s_obj = s_item.as_object().ok_or_else(|| {
                    ConsorsOfficeError::InvalidArgument(
                        "sections 항목은 객체여야 합니다.".to_string(),
                    )
                })?;
                let title = StrictJsonValue::get_str(s_obj, "title")
                    .unwrap_or("")
                    .to_string();
                let level = StrictJsonValue::get_field(s_obj, "level")
                    .and_then(StrictJsonValue::as_u64)
                    .and_then(|v| u8::try_from(v).ok())
                    .unwrap_or(1);
                let page = StrictJsonValue::get_field(s_obj, "page")
                    .and_then(StrictJsonValue::as_u64)
                    .and_then(|v| usize::try_from(v).ok());
                let paragraph_index = StrictJsonValue::get_field(s_obj, "paragraphIndex")
                    .and_then(StrictJsonValue::as_u64)
                    .and_then(|v| usize::try_from(v).ok());
                let sec_text = StrictJsonValue::get_str(s_obj, "text")
                    .unwrap_or("")
                    .to_string();
                sections.push(WorkspaceSectionInput {
                    title,
                    level,
                    page,
                    paragraph_index,
                    text: sec_text,
                });
            }
        }

        let mut sheets = Vec::new();
        if let Some(raw_sheets) =
            StrictJsonValue::get_field(obj, "sheets").and_then(StrictJsonValue::as_array)
        {
            for sh_item in raw_sheets {
                let sh_obj = sh_item.as_object().ok_or_else(|| {
                    ConsorsOfficeError::InvalidArgument(
                        "sheets 항목은 객체여야 합니다.".to_string(),
                    )
                })?;
                let sh_name = StrictJsonValue::get_str(sh_obj, "name")
                    .map(str::trim)
                    .filter(|s| !s.is_empty() && s.len() <= 128)
                    .unwrap_or("Sheet1")
                    .to_string();
                let range = StrictJsonValue::get_str(sh_obj, "range")
                    .map(str::trim)
                    .filter(|s| !s.is_empty() && s.len() <= 64)
                    .map(ToString::to_string);
                let sh_text = StrictJsonValue::get_str(sh_obj, "text")
                    .unwrap_or("")
                    .to_string();
                let mut rows = Vec::new();
                if let Some(raw_rows) =
                    StrictJsonValue::get_field(sh_obj, "rows").and_then(StrictJsonValue::as_array)
                {
                    for r_val in raw_rows {
                        if let Some(r_arr) = r_val.as_array() {
                            let row: Vec<String> = r_arr
                                .iter()
                                .filter_map(StrictJsonValue::to_scalar_string)
                                .collect();
                            rows.push(row);
                        }
                    }
                }
                sheets.push(WorkspaceSheetInput {
                    name: sh_name,
                    range,
                    text: sh_text,
                    rows,
                });
            }
        }

        out.push(WorkspaceFileInput {
            id,
            name,
            format,
            text,
            sections,
            sheets,
        });
    }
    Ok(out)
}

fn store_index(idx: WorkspaceIndex) -> (String, usize, usize) {
    let summary = (idx.index_id.clone(), idx.indexed_files, idx.nodes.len());
    if let Ok(mut guard) = cache_store().lock() {
        if let Some(pos) = guard.iter().position(|e| e.index_id == idx.index_id) {
            guard.remove(pos);
        }
        while guard.len() >= MAX_CACHED_INDEXES {
            guard.pop_front();
        }
        guard.push_back(idx);
    }
    summary
}

fn load_index(index_id: Option<&str>) -> Option<WorkspaceIndex> {
    let guard = cache_store().lock().ok()?;
    match index_id {
        Some(target) => guard.iter().find(|e| e.index_id == target).cloned(),
        None => guard.back().cloned(),
    }
}

/// Handles `action: "copilot_workspace_index"` multiplexed on `run_smart_assistant`.
pub fn handle_workspace_index(
    entries: &[(String, StrictJsonValue)],
) -> Result<String, ConsorsOfficeError> {
    let files = parse_workspace_files(entries)?;
    let index = WorkspaceIndex::build(&files)?;
    let (index_id, indexed_files, total_nodes) = store_index(index);
    let mut out = String::with_capacity(144);
    let _ = write!(
        out,
        "{{\"status\":\"ok\",\"ok\":true,\"indexedFiles\":{indexed_files},\"indexedCount\":{indexed_files},\"totalNodes\":{total_nodes},\"indexId\":"
    );
    push_json_str(&mut out, &index_id);
    out.push('}');
    Ok(out)
}

/// Handles `action: "copilot_workspace_search"` multiplexed on `run_smart_assistant`.
pub fn handle_workspace_search(
    entries: &[(String, StrictJsonValue)],
) -> Result<String, ConsorsOfficeError> {
    let query = StrictJsonValue::get_str(entries, "query")
        .map(str::trim)
        .unwrap_or("");
    if query.is_empty() {
        return Err(ConsorsOfficeError::InvalidArgument(
            "copilot_workspace_search에는 비어 있지 않은 'query'가 필요합니다.".to_string(),
        ));
    }
    if query.len() > MAX_QUERY_BYTES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(format!(
            "검색 질의 길이({})가 상한({MAX_QUERY_BYTES} B)을 초과했습니다.",
            query.len()
        )));
    }
    let max_results = StrictJsonValue::get_field(entries, "maxResults")
        .or_else(|| StrictJsonValue::get_field(entries, "limit"))
        .and_then(StrictJsonValue::as_u64)
        .and_then(|v| usize::try_from(v).ok())
        .unwrap_or(8)
        .clamp(1, MAX_SEARCH_RESULTS);

    let index = if StrictJsonValue::get_field(entries, "files").is_some() {
        let files = parse_workspace_files(entries)?;
        WorkspaceIndex::build(&files)?
    } else {
        let index_id = StrictJsonValue::get_str(entries, "indexId")
            .map(str::trim)
            .filter(|s| !s.is_empty());
        load_index(index_id).ok_or_else(|| {
            ConsorsOfficeError::InvalidArgument(
                "유효한 워크스페이스 인덱스를 찾을 수 없습니다. 먼저 copilot_workspace_index를 호출하거나 files를 함께 전달하세요.".to_string(),
            )
        })?
    };

    let hits = index.search(query, max_results);
    let mut out = String::with_capacity(256 + hits.len() * 160);
    out.push_str("{\"status\":\"ok\",\"ok\":true,\"hits\":[");
    for (idx, h) in hits.iter().enumerate() {
        if idx > 0 {
            out.push(',');
        }
        out.push_str("{\"docId\":");
        push_json_str(&mut out, &h.doc_id);
        out.push_str(",\"fileName\":");
        push_json_str(&mut out, &h.file_name);
        out.push_str(",\"citation\":");
        push_json_str(&mut out, &h.citation);
        let _ = write!(out, ",\"score\":{:.3},\"snippet\":", h.score);
        push_json_str(&mut out, &h.snippet);
        out.push_str(",\"headingPath\":[");
        for (hp_idx, hp) in h.heading_path.iter().enumerate() {
            if hp_idx > 0 {
                out.push(',');
            }
            push_json_str(&mut out, hp);
        }
        out.push_str("]}");
    }
    out.push_str("]}");
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn indexes_korean_and_sheet_files_with_provenance_citations_and_pagerank() {
        let files = vec![
            WorkspaceFileInput {
                id: "budget".to_string(),
                name: "예산안.xlsx".to_string(),
                format: "xlsx".to_string(),
                text: String::new(),
                sections: Vec::new(),
                sheets: vec![WorkspaceSheetInput {
                    name: "Sheet1".to_string(),
                    range: Some("B2:D10".to_string()),
                    text: "2026년 부서별 예산 합계".to_string(),
                    rows: vec![vec!["인건비".to_string(), "12000".to_string()]],
                }],
            },
            WorkspaceFileInput {
                id: "policy".to_string(),
                name: "지침.pdf".to_string(),
                format: "pdf".to_string(),
                text: String::new(),
                sections: vec![WorkspaceSectionInput {
                    title: "제3장 예산 집행 기준".to_string(),
                    level: 1,
                    page: Some(3),
                    paragraph_index: None,
                    text: "인건비 집행 시 예산안.xlsx Sheet1 기준을 준수한다.".to_string(),
                }],
                sheets: Vec::new(),
            },
        ];
        let idx = WorkspaceIndex::build(&files).unwrap();
        assert_eq!(idx.indexed_files, 2);
        assert_eq!(idx.nodes.len(), 2);
        let hits = idx.search("인건비 예산", 5);
        assert_eq!(hits.len(), 2);
        let citations: Vec<&str> = hits.iter().map(|h| h.citation.as_str()).collect();
        assert!(citations.contains(&"budget#Sheet1!B2:D10"), "{citations:?}");
        assert!(citations.contains(&"policy#p3"), "{citations:?}");
    }

    #[test]
    fn fails_closed_when_file_count_or_chunk_limit_exceeded() {
        let too_many: Vec<WorkspaceFileInput> = (0..=MAX_INDEX_FILES)
            .map(|i| WorkspaceFileInput {
                id: format!("f{i}"),
                name: format!("f{i}.txt"),
                format: "txt".to_string(),
                text: "본문".to_string(),
                sections: Vec::new(),
                sheets: Vec::new(),
            })
            .collect();
        assert!(WorkspaceIndex::build(&too_many).is_err());
    }

    #[test]
    fn index_id_hashes_sheet_rows_so_row_edits_never_collide() {
        let make = |val: &str| {
            vec![WorkspaceFileInput {
                id: "book".to_string(),
                name: "실적.xlsx".to_string(),
                format: "xlsx".to_string(),
                text: String::new(),
                sections: Vec::new(),
                sheets: vec![WorkspaceSheetInput {
                    name: "Sheet1".to_string(),
                    range: Some("A1:B2".to_string()),
                    text: String::new(),
                    rows: vec![vec!["매출".to_string(), val.to_string()]],
                }],
            }]
        };
        let a = WorkspaceIndex::build(&make("100")).unwrap();
        let b = WorkspaceIndex::build(&make("200")).unwrap();
        assert_ne!(a.index_id, b.index_id);
    }
}
