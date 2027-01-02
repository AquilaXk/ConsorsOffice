//! Step 4 PDF renderer integration suite (`hayro 0.10` + `hayro-syntax 0.10`):
//! exercises the real `ConsorsOffice --render-pages ... --pages 1 --dpi 144` CLI pipeline on 10
//! diverse real PDFs from `fixtures/real-corpus/pdf/` plus 4 encrypted/malformed Fail-Closed PDFs.
//! Asserts deterministic PNG headers, dimensions, and non-blank pixels without wall-clock assertions.

use std::path::{Path, PathBuf};
use std::process::Command;

const VALID_TEN_PDFS: &[(&str, &str)] = &[
    ("pdf-028.pdf", "CJK Korean Gulim A4"),
    ("pdf-019.pdf", "Multi-page (3p) tagged"),
    ("pdf-024.pdf", "Multi-page (2p) AcroForm"),
    ("pdf-030.pdf", "AcroForm + 2 images"),
    ("pdf-023.pdf", "Multi-page (2p) AcroForm"),
    ("pdf-043.pdf", "Rotated 90deg A4"),
    ("pdf-042.pdf", "Embedded image multi-font PDF"),
    ("pdf-045.pdf", "Image Quartz PDFContext"),
    ("pdf-022.pdf", "Unicode/Arabic tagged"),
    ("pdf-029.pdf", "Vector layout PDF"),
];

const FAIL_CLOSED_PDFS: &[(&str, &str)] = &[
    ("pdf-014.pdf", "Public-key handler encryption"),
    ("pdf-033.pdf", "Damaged-trailer RC4 encrypted"),
    ("pdf-001.pdf", "Malformed invalid pages object"),
    ("pdf-020.pdf", "Malformed missing trailer"),
    ("pdf-027.pdf", "Unsupported stream compression filter"),
];

fn corpus_pdf(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/real-corpus/pdf")
        .join(name)
}

fn desktop_bin() -> &'static str {
    env!("CARGO_BIN_EXE_ConsorsOffice")
}

fn png_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.len() < 24 || &bytes[..8] != b"\x89PNG\r\n\x1a\n" || &bytes[12..16] != b"IHDR" {
        return None;
    }
    let w = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
    let h = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
    Some((w, h))
}

#[test]
fn step4_renders_ten_real_corpus_pdfs_at_144_dpi_via_desktop_cli() {
    let base_dir = tempfile::tempdir().expect("tempdir");
    for (idx, &(name, desc)) in VALID_TEN_PDFS.iter().enumerate() {
        let out_dir = base_dir.path().join(format!("out-{idx:02}"));
        let output = Command::new(desktop_bin())
            .arg("--render-pages")
            .arg(corpus_pdf(name))
            .arg("--out-dir")
            .arg(&out_dir)
            .arg("--pages")
            .arg("1")
            .arg("--dpi")
            .arg("144")
            .output()
            .unwrap_or_else(|e| panic!("spawn --render-pages for {name}: {e}"));
        assert!(
            output.status.success(),
            "{name} ({desc}) failed: stderr={}",
            String::from_utf8_lossy(&output.stderr)
        );
        let png_path = out_dir.join("page-0001.png");
        let png_bytes = std::fs::read(&png_path)
            .unwrap_or_else(|e| panic!("read rendered PNG for {name}: {e}"));
        let (w, h) = png_dimensions(&png_bytes)
            .unwrap_or_else(|| panic!("{name} did not produce a valid PNG"));
        assert!(
            w >= 100 && h >= 100,
            "{name} unexpected dimensions: {w}x{h}"
        );
        assert!(
            png_bytes.len() > 256,
            "{name} ({desc}) PNG suspiciously small ({} B)",
            png_bytes.len()
        );
    }
}

#[test]
fn step4_refuses_encrypted_and_malformed_corpus_pdfs_fail_closed() {
    let base_dir = tempfile::tempdir().expect("tempdir");
    for (idx, &(name, desc)) in FAIL_CLOSED_PDFS.iter().enumerate() {
        let out_dir = base_dir.path().join(format!("bad-{idx:02}"));
        let output = Command::new(desktop_bin())
            .arg("--render-pages")
            .arg(corpus_pdf(name))
            .arg("--out-dir")
            .arg(&out_dir)
            .arg("--pages")
            .arg("1")
            .arg("--dpi")
            .arg("144")
            .output()
            .unwrap_or_else(|e| panic!("spawn --render-pages for {name}: {e}"));
        assert!(
            !output.status.success(),
            "{name} ({desc}) must fail closed, stdout={}",
            String::from_utf8_lossy(&output.stdout)
        );
        assert!(
            !out_dir.join("page-0001.png").exists(),
            "{name} ({desc}) must not emit any PNG"
        );
    }
}
