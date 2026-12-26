//! Real-document corpus integrity, panic-free decoding, round-trip verification, and
//! deterministic mutation smoke tests across all formats indexed in `fixtures/real-corpus/manifest.json`.
//!
//! Provenance and permissive licenses (Apache-2.0 and MIT) for every fixture are recorded in
//! `THIRD_PARTY_NOTICES.md`.

use consorsoffice_formats::pages_engine;
use consorsoffice_formats::{
    DecodedContent, DocumentFormat, FormatDetector, Hwp5Codec, HwpxCodec, LegacyOle2Codec,
    LegacyPptPayload, LegacyPptSlide, LegacyXlsPayload, OdfCodec, OoxmlCodec, OoxmlPptxPayload,
    PdfSerializer, RichBlock, UniversalDocumentModel, UniversalFormatConverter,
};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CorpusManifest {
    schema_version: u32,
    license_notice: String,
    total_documents: usize,
    total_bytes: usize,
    counts_by_format: BTreeMap<String, usize>,
    sources: BTreeMap<String, SourceMeta>,
    documents: Vec<CorpusEntry>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SourceMeta {
    license: String,
    commit: String,
    count: usize,
}

#[derive(Debug, Deserialize)]
struct CorpusEntry {
    id: String,
    format: String,
    path: String,
    bytes: usize,
    sha256: String,
    source: String,
    license: String,
}

fn corpus_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .join("fixtures")
        .join("real-corpus")
}

fn load_manifest() -> CorpusManifest {
    let manifest_path = corpus_root().join("manifest.json");
    let raw = std::fs::read_to_string(&manifest_path)
        .unwrap_or_else(|e| panic!("failed to read {}: {e}", manifest_path.display()));
    serde_json::from_str(&raw).expect("valid corpus manifest JSON")
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(out, "{byte:02x}");
    }
    out
}

fn read_entry_bytes(entry: &CorpusEntry) -> Vec<u8> {
    let full = corpus_root().join(&entry.path);
    std::fs::read(&full).unwrap_or_else(|e| panic!("failed to read {}: {e}", full.display()))
}

#[derive(Default)]
struct FormatOutcome {
    total: usize,
    decoded_ok: usize,
    fail_closed_err: usize,
    roundtrip_attempted: usize,
    roundtrip_ok: usize,
    roundtrip_err: usize,
}

fn non_empty_text_chars(doc: &consorsoffice_formats::RichDocument) -> usize {
    let mut chars = 0usize;
    for block in &doc.blocks {
        match block {
            RichBlock::Paragraph(p) => {
                chars += p
                    .plain_text()
                    .chars()
                    .filter(|c| !c.is_whitespace())
                    .count();
            }
            RichBlock::Table(t) => {
                for row in &t.rows {
                    for cell in row {
                        chars += cell.chars().filter(|c| !c.is_whitespace()).count();
                    }
                }
            }
            RichBlock::Image(_) | RichBlock::ExternalImage(_) | RichBlock::Chart(_) => {}
        }
    }
    chars
}

fn table_count(doc: &consorsoffice_formats::RichDocument) -> usize {
    doc.blocks
        .iter()
        .filter(|b| matches!(b, RichBlock::Table(_)))
        .count()
}

fn roundtrip_decoded(
    decoded: &consorsoffice_formats::DecodedDocument,
    deck: Option<&consorsoffice_formats::RichSlideDeck>,
    target: DocumentFormat,
) -> Result<(), String> {
    match &decoded.content {
        DecodedContent::Document(doc) => {
            let orig_chars = non_empty_text_chars(doc);
            let orig_tables = table_count(doc);
            let saved = match target {
                DocumentFormat::Docx
                | DocumentFormat::Odt
                | DocumentFormat::Rtf
                | DocumentFormat::Hwpx => UniversalFormatConverter::encode_rich(doc, target, None)
                    .map_err(|e| format!("encode_rich({target:?}): {e}"))?,
                DocumentFormat::Doc | DocumentFormat::Pdf | DocumentFormat::Hwp => {
                    let mut paragraphs = Vec::new();
                    let mut tables = Vec::new();
                    for block in &doc.blocks {
                        match block {
                            RichBlock::Paragraph(p) => {
                                let text = p.plain_text();
                                if !text.is_empty() {
                                    paragraphs.push(text);
                                }
                            }
                            RichBlock::Table(t) => tables.push(t.rows.clone()),
                            RichBlock::Image(_)
                            | RichBlock::ExternalImage(_)
                            | RichBlock::Chart(_) => {}
                        }
                    }
                    let model = UniversalDocumentModel {
                        title: if doc.title.trim().is_empty() {
                            "Document".to_string()
                        } else {
                            doc.title.clone()
                        },
                        paragraphs,
                        tables,
                        ..UniversalDocumentModel::default()
                    };
                    UniversalFormatConverter::encode(&model, target)
                        .map_err(|e| format!("encode({target:?}): {e}"))?
                }
                _ => return Ok(()),
            };
            let reopened = UniversalFormatConverter::decode_rich(&saved, Some(target.extension()))
                .map_err(|e| format!("re-decode({target:?}): {e}"))?;
            let DecodedContent::Document(re_doc) = reopened.content else {
                return Err(format!("re-decoded {target:?} changed content kind"));
            };
            let re_chars = non_empty_text_chars(&re_doc);
            if orig_chars > 0 && re_chars == 0 {
                return Err(format!(
                    "{target:?} round-trip dropped all text ({orig_chars} chars -> 0)"
                ));
            }
            if matches!(
                target,
                DocumentFormat::Docx | DocumentFormat::Odt | DocumentFormat::Hwpx
            ) && orig_tables > 0
                && table_count(&re_doc) == 0
            {
                return Err(format!(
                    "{target:?} round-trip dropped all tables ({orig_tables} -> 0)"
                ));
            }
            Ok(())
        }
        DecodedContent::Workbook(sheets) => {
            if sheets.is_empty() {
                return Ok(());
            }
            let expected_cells: usize = match target {
                DocumentFormat::Xls => sheets
                    .iter()
                    .map(|(_, cells)| {
                        cells
                            .iter()
                            .filter(|(r, c, _)| {
                                *r <= consorsoffice_formats::MAX_BIFF8_ROW
                                    && *c <= consorsoffice_formats::MAX_BIFF8_COL
                            })
                            .count()
                    })
                    .sum(),
                _ => sheets.iter().map(|(_, cells)| cells.len()).sum(),
            };
            let saved = match target {
                DocumentFormat::Xlsx => OoxmlCodec::pack_xlsx_multi_with_formula_cache(sheets, &[])
                    .map_err(|e| format!("pack_xlsx: {e}"))?,
                DocumentFormat::Ods => OdfCodec::pack_ods_multi_styled_with_cache(sheets, &[], &[])
                    .map_err(|e| format!("pack_ods: {e}"))?,
                DocumentFormat::Xls => {
                    let payloads: Vec<LegacyXlsPayload> = sheets
                        .iter()
                        .map(|(name, cells)| LegacyXlsPayload {
                            sheet_name: name.clone(),
                            cells: cells
                                .iter()
                                .filter(|(r, c, _)| {
                                    *r <= consorsoffice_formats::MAX_BIFF8_ROW
                                        && *c <= consorsoffice_formats::MAX_BIFF8_COL
                                })
                                .cloned()
                                .collect(),
                        })
                        .collect();
                    LegacyOle2Codec::pack_xls_multi_values(&payloads)
                        .map_err(|e| format!("pack_xls: {e}"))?
                }
                _ => return Ok(()),
            };
            let reopened = UniversalFormatConverter::decode_rich(&saved, Some(target.extension()))
                .map_err(|e| format!("re-decode({target:?}): {e}"))?;
            match reopened.content {
                DecodedContent::Workbook(re_sheets) => {
                    if re_sheets.len() != sheets.len() {
                        return Err(format!(
                            "{target:?} sheet count changed: {} -> {}",
                            sheets.len(),
                            re_sheets.len()
                        ));
                    }
                    let actual_cells: usize = re_sheets.iter().map(|(_, c)| c.len()).sum();
                    if expected_cells > 0 && actual_cells == 0 {
                        return Err(format!(
                            "{target:?} round-trip dropped all cells ({expected_cells} -> 0)"
                        ));
                    }
                    Ok(())
                }
                _ => Err(format!("re-decoded {target:?} is not a workbook")),
            }
        }
        DecodedContent::Slides(slides) => {
            if slides.is_empty() {
                return Ok(());
            }
            let expected_slides = match (target, deck) {
                (DocumentFormat::Pptx | DocumentFormat::Odp, Some(rich_deck))
                    if !rich_deck.slides.is_empty() =>
                {
                    rich_deck.slides.len()
                }
                _ => slides.len(),
            };
            let saved = match (target, deck) {
                (DocumentFormat::Pptx | DocumentFormat::Odp, Some(rich_deck))
                    if !rich_deck.slides.is_empty() =>
                {
                    UniversalFormatConverter::encode_rich_slides(rich_deck, target)
                        .map_err(|e| format!("encode_rich_slides({target:?}): {e}"))?
                }
                (DocumentFormat::Pptx, _) => OoxmlCodec::pack_pptx(&OoxmlPptxPayload {
                    title: decoded.title.clone(),
                    is_slideshow: false,
                    slides: slides.clone(),
                })
                .map_err(|e| format!("pack_pptx: {e}"))?,
                (DocumentFormat::Odp, _) => OdfCodec::pack_odp(&decoded.title, slides)
                    .map_err(|e| format!("pack_odp: {e}"))?,
                (DocumentFormat::Ppt, _) => LegacyOle2Codec::pack_ppt(&LegacyPptPayload {
                    title: decoded.title.clone(),
                    slides: slides
                        .iter()
                        .map(|(title, bullets, notes)| LegacyPptSlide {
                            title: title.clone(),
                            bullets: bullets.clone(),
                            notes: notes.clone(),
                            theme: "Default".to_string(),
                            transition: "None".to_string(),
                        })
                        .collect(),
                })
                .map_err(|e| format!("pack_ppt: {e}"))?,
                _ => return Ok(()),
            };
            let reopened =
                UniversalFormatConverter::decode_rich_full(&saved, Some(target.extension()))
                    .map_err(|e| format!("re-decode({target:?}): {e}"))?;
            let DecodedContent::Slides(re_slides) = reopened.0.content else {
                return Err(format!("re-decoded {target:?} is not slides"));
            };
            if re_slides.len() != expected_slides {
                return Err(format!(
                    "{target:?} slide count changed: {expected_slides} -> {}",
                    re_slides.len()
                ));
            }
            Ok(())
        }
    }
}

fn run_format_corpus(formats: &[&str], min_decoded: usize) -> FormatOutcome {
    let manifest = load_manifest();
    let entries: Vec<&CorpusEntry> = manifest
        .documents
        .iter()
        .filter(|e| formats.contains(&e.format.as_str()))
        .collect();
    assert!(
        !entries.is_empty(),
        "no corpus entries found for formats {formats:?}"
    );

    let mut outcome = FormatOutcome::default();
    let mut roundtrip_failures: Vec<String> = Vec::new();
    for entry in entries {
        outcome.total += 1;
        let bytes = read_entry_bytes(entry);
        let hint = entry.path.as_str();
        let _ = FormatDetector::detect(&bytes, Some(hint));
        let _ = FormatDetector::detect(&bytes, None);

        match UniversalFormatConverter::decode_rich_full(&bytes, Some(hint)) {
            Ok((decoded, _styling, deck)) => {
                outcome.decoded_ok += 1;
                if let Some(target) = DocumentFormat::from_extension(&entry.format) {
                    if target == decoded.format {
                        outcome.roundtrip_attempted += 1;
                        match roundtrip_decoded(&decoded, deck.as_ref(), target) {
                            Ok(()) => outcome.roundtrip_ok += 1,
                            Err(err) => {
                                outcome.roundtrip_err += 1;
                                roundtrip_failures.push(format!("{}: {err}", entry.id));
                            }
                        }
                    }
                }
            }
            Err(_) => {
                outcome.fail_closed_err += 1;
            }
        }
    }

    eprintln!(
        "[real-corpus {:?}] total={} decoded_ok={} fail_closed_err={} roundtrip_ok={}/{}",
        formats,
        outcome.total,
        outcome.decoded_ok,
        outcome.fail_closed_err,
        outcome.roundtrip_ok,
        outcome.roundtrip_attempted
    );

    assert!(
        outcome.decoded_ok >= min_decoded,
        "format {formats:?} decoded only {}/{} real documents (expected >= {min_decoded})",
        outcome.decoded_ok,
        outcome.total
    );
    assert_eq!(
        outcome.roundtrip_attempted,
        outcome.decoded_ok,
        "format {formats:?} misclassified {} decoded documents (attempted {} of {} decoded)",
        outcome.decoded_ok - outcome.roundtrip_attempted,
        outcome.roundtrip_attempted,
        outcome.decoded_ok
    );
    assert_eq!(
        outcome.roundtrip_err, 0,
        "format {formats:?} had {} round-trip failures out of {} attempted: {:?}",
        outcome.roundtrip_err, outcome.roundtrip_attempted, roundtrip_failures
    );
    outcome
}

#[test]
fn real_corpus_manifest_integrity_and_sha256() {
    let manifest = load_manifest();
    assert_eq!(manifest.schema_version, 1);
    assert_eq!(manifest.license_notice, "THIRD_PARTY_NOTICES.md");
    assert!(
        manifest.documents.len() >= 300,
        "real-document corpus must hold >= 300 files, found {}",
        manifest.documents.len()
    );
    assert_eq!(manifest.total_documents, manifest.documents.len());

    let mut actual_counts: BTreeMap<String, usize> = BTreeMap::new();
    let mut source_counts: BTreeMap<String, usize> = BTreeMap::new();
    let mut seen_ids = BTreeSet::new();
    let mut seen_paths = BTreeSet::new();
    let mut actual_bytes = 0usize;

    for entry in &manifest.documents {
        assert!(seen_ids.insert(&entry.id), "duplicate id {}", entry.id);
        assert!(
            seen_paths.insert(entry.path.clone()),
            "duplicate path {}",
            entry.path
        );
        assert!(
            entry.license == "Apache-2.0" || entry.license == "MIT",
            "entry {} has non-permissive license {}",
            entry.id,
            entry.license
        );
        let src = manifest
            .sources
            .get(&entry.source)
            .unwrap_or_else(|| panic!("unknown source {}", entry.source));
        assert_eq!(src.license, entry.license);
        assert_eq!(
            src.commit.len(),
            40,
            "source {} commit must be a 40-char SHA",
            entry.source
        );

        let bytes = read_entry_bytes(entry);
        assert_eq!(
            bytes.len(),
            entry.bytes,
            "byte length mismatch for {}",
            entry.path
        );
        assert_eq!(
            sha256_hex(&bytes),
            entry.sha256,
            "SHA-256 mismatch for {}",
            entry.path
        );
        actual_bytes += bytes.len();
        *actual_counts.entry(entry.format.clone()).or_insert(0) += 1;
        *source_counts.entry(entry.source.clone()).or_insert(0) += 1;
    }

    assert_eq!(actual_bytes, manifest.total_bytes);
    assert_eq!(actual_counts, manifest.counts_by_format);
    for (src_id, meta) in &manifest.sources {
        assert_eq!(
            source_counts.get(src_id).copied().unwrap_or(0),
            meta.count,
            "source count mismatch for {src_id}"
        );
    }

    // Verify phase-0 quotas from the test-parity matrix.
    let count = |k: &str| actual_counts.get(k).copied().unwrap_or(0);
    assert!(count("docx") >= 50, "docx quota >= 50");
    assert!(count("doc") >= 30, "doc quota >= 30");
    assert!(count("xlsx") >= 60, "xlsx quota >= 60");
    assert!(count("xls") >= 40, "xls quota >= 40");
    assert!(count("ods") >= 25, "ods quota >= 25");
    assert!(count("pptx") >= 30, "pptx quota >= 30");
    assert!(count("ppt") >= 20, "ppt quota >= 20");
    assert!(count("odt") + count("odp") >= 20, "odt+odp quota >= 20");
    assert!(count("pdf") >= 40, "pdf quota >= 40");
    assert!(count("hwp") + count("hwpx") >= 30, "hwp+hwpx quota >= 30");

    // Verify no untracked orphan files live under fixtures/real-corpus/.
    let root = corpus_root();
    let mut disk_files = BTreeSet::new();
    for dir_entry in std::fs::read_dir(&root).expect("read corpus root") {
        let dir_entry = dir_entry.expect("dir entry");
        let path = dir_entry.path();
        if path.is_dir() {
            let dir_name = dir_entry.file_name().to_string_lossy().into_owned();
            for child in std::fs::read_dir(&path).expect("read format subdir") {
                let child = child.expect("child entry");
                if child.path().is_file() {
                    let rel = format!("{dir_name}/{}", child.file_name().to_string_lossy());
                    disk_files.insert(rel);
                }
            }
        }
    }
    assert_eq!(
        disk_files, seen_paths,
        "corpus directory files must match manifest.json exactly"
    );
}

#[test]
fn real_corpus_docx_decode_and_roundtrip() {
    run_format_corpus(&["docx"], 40);
}

#[test]
fn real_corpus_doc_decode_and_roundtrip() {
    run_format_corpus(&["doc"], 12);
}

#[test]
fn zip_eocd_out_of_bounds_central_dir_fails_closed_without_panic() {
    // Regression test for zip_codec::central_dir_slice eager slice evaluation:
    // a crafted ZIP header whose EOCD claims a Central Directory past the slice end must fail
    // closed instead of panicking with an out-of-bounds slice index.
    let mut crafted = vec![0x50, 0x4B, 0x03, 0x04, 0, 0, 0, 0];
    // EOCD signature PK\x05\x06 + 18 bytes: cd_size = 0x0001_0000, cd_offset = 0x0001_0000
    crafted.extend_from_slice(&[
        0x50, 0x4B, 0x05, 0x06, 0, 0, 0, 0, 1, 0, 1, 0, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
        0x00, 0, 0,
    ]);
    let _ = FormatDetector::detect(&crafted, None);
    assert!(UniversalFormatConverter::decode_rich(&crafted, Some("bad.docx")).is_err());
    assert!(UniversalFormatConverter::decode_rich_full(&crafted, Some("bad.pptx")).is_err());
}

#[test]
fn real_corpus_xlsx_decode_and_roundtrip() {
    run_format_corpus(&["xlsx"], 45);
}

#[test]
fn real_corpus_xls_decode_and_roundtrip() {
    run_format_corpus(&["xls"], 20);
}

#[test]
fn real_corpus_ods_decode_and_roundtrip() {
    run_format_corpus(&["ods"], 20);
}

#[test]
fn real_corpus_pptx_decode_and_roundtrip() {
    run_format_corpus(&["pptx"], 20);
}

#[test]
fn real_corpus_ppt_decode_and_roundtrip() {
    run_format_corpus(&["ppt"], 10);
}

#[test]
fn real_corpus_odt_decode_and_roundtrip() {
    run_format_corpus(&["odt"], 9);
}

#[test]
fn real_corpus_odp_decode_and_roundtrip() {
    run_format_corpus(&["odp"], 8);
}

#[test]
fn real_corpus_rtf_decode_and_roundtrip() {
    run_format_corpus(&["rtf"], 10);
}

#[test]
fn real_corpus_pdf_decode_and_roundtrip() {
    run_format_corpus(&["pdf"], 10);
}

#[test]
fn real_corpus_hwp_decode_and_roundtrip() {
    // HWP 5.0 full binary rendering uses the embedded module; the engine codec extracts
    // text/tables from HWP 5.0 BodyText streams and fails closed without panics on others.
    run_format_corpus(&["hwp"], 15);
}

#[test]
fn real_corpus_hwpx_decode_and_roundtrip() {
    run_format_corpus(&["hwpx"], 15);
}

#[test]
fn real_corpus_pages_fixtures_decode_and_roundtrip() {
    let pages_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/pages");
    let mut count = 0usize;
    for entry in std::fs::read_dir(&pages_dir).expect("read pages fixtures") {
        let path = entry.expect("entry").path();
        if path.extension().and_then(|e| e.to_str()) != Some("pages") {
            continue;
        }
        count += 1;
        let name = path.file_name().unwrap().to_string_lossy().into_owned();
        let bytes = std::fs::read(&path).expect("read pages");
        let decoded = UniversalFormatConverter::decode_rich(&bytes, Some(&name))
            .unwrap_or_else(|e| panic!("failed to decode {name}: {e}"));
        assert_eq!(decoded.format, DocumentFormat::Pages);
        let DecodedContent::Document(doc) = decoded.content else {
            panic!("{name} did not decode to Document");
        };
        let orig_chars = non_empty_text_chars(&doc);
        let saved = UniversalFormatConverter::encode_rich(&doc, DocumentFormat::Pages, None)
            .unwrap_or_else(|e| panic!("failed to encode {name}: {e}"));
        let reopened = UniversalFormatConverter::decode_rich(&saved, Some(&name))
            .unwrap_or_else(|e| panic!("failed to re-decode {name}: {e}"));
        assert_eq!(reopened.format, DocumentFormat::Pages);
        let DecodedContent::Document(re_doc) = reopened.content else {
            panic!("{name} re-decoded into non-Document");
        };
        if orig_chars > 0 {
            assert!(
                non_empty_text_chars(&re_doc) > 0,
                "{name} lost all text on Pages round-trip"
            );
        }
    }
    assert_eq!(count, 5);
}

struct XorShift64(u64);

impl XorShift64 {
    fn next_u64(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x
    }

    fn mutate(&mut self, seed: &[u8]) -> Vec<u8> {
        if seed.is_empty() {
            return vec![(self.next_u64() & 0xff) as u8];
        }
        let mut buf = seed.to_vec();
        match self.next_u64() % 4 {
            0 => {
                // Truncate at an arbitrary boundary.
                let new_len = (self.next_u64() as usize) % buf.len();
                buf.truncate(new_len);
            }
            1 => {
                // Flip 1..=8 random bytes.
                let flips = 1 + ((self.next_u64() as usize) % 8);
                for _ in 0..flips {
                    let idx = (self.next_u64() as usize) % buf.len();
                    let mask = 1u8 << ((self.next_u64() as u8) & 7);
                    buf[idx] ^= mask;
                }
            }
            2 => {
                // Splice a random slice of bytes in the middle.
                let idx = (self.next_u64() as usize) % buf.len();
                let end = (idx + 1 + ((self.next_u64() as usize) % 64)).min(buf.len());
                buf.drain(idx..end);
            }
            _ => {
                // Overwrite magic/header or insert random bytes.
                let idx = (self.next_u64() as usize) % buf.len();
                buf[idx] = (self.next_u64() & 0xff) as u8;
                buf.push((self.next_u64() & 0xff) as u8);
            }
        }
        buf
    }
}

/// Deterministic mutation smoke covering all 8 fuzz-target decoder entrypoints using real corpus
/// seeds so CI verifies panic-free Fail-Closed decoding even without a nightly libFuzzer run.
#[test]
fn real_corpus_fuzz_mutation_smoke_all_eight_targets() {
    let manifest = load_manifest();
    let mut rng = XorShift64(0xE0_F022_5EED_2026);
    let edge_inputs: [&[u8]; 5] = [
        b"",
        b"PK\x03\x04",
        b"\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1",
        b"%PDF-1.7\n%%EOF",
        b"{\\rtf1\\ansi}",
    ];

    let sample_for = |exts: &[&str], per_format: usize| -> Vec<Vec<u8>> {
        exts.iter()
            .flat_map(|ext| {
                manifest
                    .documents
                    .iter()
                    .filter(move |e| e.format == *ext)
                    .take(per_format)
                    .map(read_entry_bytes)
            })
            .collect()
    };

    // 1. decode_docx
    for seed in sample_for(&["docx"], 4)
        .into_iter()
        .chain(edge_inputs.iter().map(|s| s.to_vec()))
    {
        for _ in 0..8 {
            let m = rng.mutate(&seed);
            let _ = UniversalFormatConverter::decode_rich(&m, Some("fuzz.docx"));
            let _ = OoxmlCodec::unpack_docx(&m);
        }
    }

    // 2. decode_xlsx
    for seed in sample_for(&["xlsx"], 4)
        .into_iter()
        .chain(edge_inputs.iter().map(|s| s.to_vec()))
    {
        for _ in 0..8 {
            let m = rng.mutate(&seed);
            let _ = UniversalFormatConverter::decode_rich_with_styling(&m, Some("fuzz.xlsx"));
            let _ = OoxmlCodec::unpack_xlsx_multi(&m);
            let _ = OoxmlCodec::unpack_xlsx_with_styling(&m);
        }
    }

    // 3. decode_xls
    for seed in sample_for(&["xls"], 4)
        .into_iter()
        .chain(edge_inputs.iter().map(|s| s.to_vec()))
    {
        for _ in 0..8 {
            let m = rng.mutate(&seed);
            let _ = UniversalFormatConverter::decode_rich_with_styling(&m, Some("fuzz.xls"));
            let _ = LegacyOle2Codec::unpack_xls_multi(&m);
            let _ = LegacyOle2Codec::unpack_xls_with_styling(&m);
        }
    }

    // 4. decode_pptx
    for seed in sample_for(&["pptx"], 4)
        .into_iter()
        .chain(edge_inputs.iter().map(|s| s.to_vec()))
    {
        for _ in 0..8 {
            let m = rng.mutate(&seed);
            let _ = UniversalFormatConverter::decode_rich_full(&m, Some("fuzz.pptx"));
            let _ = OoxmlCodec::unpack_pptx(&m);
            let _ = OoxmlCodec::unpack_pptx_rich(&m);
        }
    }

    // 5. decode_odf (samples every ODF subtype so ODT, ODS, and ODP XML parsers are all mutated)
    for seed in sample_for(&["odt", "ods", "odp"], 3)
        .into_iter()
        .chain(edge_inputs.iter().map(|s| s.to_vec()))
    {
        for _ in 0..6 {
            let m = rng.mutate(&seed);
            let _ = OdfCodec::unpack_odt(&m);
            let _ = OdfCodec::unpack_ods_multi(&m);
            let _ = OdfCodec::unpack_ods_with_styling(&m);
            let _ = OdfCodec::unpack_odp(&m);
            let _ = OdfCodec::unpack_odp_rich(&m);
            let _ = UniversalFormatConverter::decode_rich_full(&m, None);
        }
    }

    // 6. decode_pages (mutates every checked-in real Pages fixture in deterministic order)
    let mut pages_paths: Vec<PathBuf> =
        std::fs::read_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/pages"))
            .expect("read pages fixtures")
            .filter_map(|e| {
                let p = e.expect("entry").path();
                (p.extension().and_then(|s| s.to_str()) == Some("pages")).then_some(p)
            })
            .collect();
    pages_paths.sort();
    assert_eq!(pages_paths.len(), 5, "expected 5 real Pages seeds");
    for seed in pages_paths
        .into_iter()
        .map(|p| std::fs::read(&p).expect("read pages seed"))
        .chain(edge_inputs.iter().map(|s| s.to_vec()))
    {
        for _ in 0..6 {
            let m = rng.mutate(&seed);
            let _ = pages_engine::inspect_pages_package(&m);
            let _ = UniversalFormatConverter::decode_rich(&m, Some("fuzz.pages"));
        }
    }

    // 7. decode_pdf
    for seed in sample_for(&["pdf"], 4)
        .into_iter()
        .chain(edge_inputs.iter().map(|s| s.to_vec()))
    {
        for _ in 0..8 {
            let m = rng.mutate(&seed);
            let _ = consorsoffice_formats::is_pdf_encrypted(&m);
            let _ = UniversalFormatConverter::decode_rich(&m, Some("fuzz.pdf"));
            let _ = PdfSerializer::parse(&m);
        }
    }

    // 8. decode_hwp_hwpx (samples both HWP 5.0 OLE2 and HWPX ZIP/XML seeds)
    for seed in sample_for(&["hwp", "hwpx"], 3)
        .into_iter()
        .chain(edge_inputs.iter().map(|s| s.to_vec()))
    {
        for _ in 0..8 {
            let m = rng.mutate(&seed);
            let _ = UniversalFormatConverter::decode_rich(&m, None);
            let _ = HwpxCodec::unpack(&m);
            let _ = Hwp5Codec::unpack(&m);
            let _ = Hwp5Codec::unpack_multi_tables(&m);
        }
    }
}
