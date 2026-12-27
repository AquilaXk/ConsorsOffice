//! Direct DOCX/ODT/RTF/DOC/Markdown/TXT → PDF 1.7 export via `docx4-layout` + `docx4-pdf`.
//!
//! Eliminates the PD-167 DOCX→HWPX→`rhwp` PDF detour for document formats. Uses an isolated
//! [`BundledFontDb`] implementing `docx4::SharedFontDb` (`Send + Sync`, zero implicit disk probes)
//! so bundled Korean TrueType fonts are embedded with `/ToUnicode` Hangul CMap tables.

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::sync::Arc;

use docx4::formats::{
    import_markdown_with_limits, import_odt_rich_to_docx, import_rtf_with_limits,
    import_txt_bytes_with_limits,
};
use docx4::{
    export_pages_to_pdf, Docx, DrawCmd, HalfPt, MarkupViewMode, PageDisplayList, PdfExportOptions,
    PdfFontEmbedMode, SharedFontDb, SharedFontFace, TrueTypeFontRegistry, Twip,
};
use docx4_docbin::convert_doc_to_docx_bytes_with_limits;

use crate::{ConsorsOfficeError, DocumentFormat, PdfWriteOptions, RichDocument};

use super::{
    consorsoffice_cfb_limits, consorsoffice_markdown_limits, consorsoffice_odf_limits,
    consorsoffice_plain_text_limits, consorsoffice_rtf_limits, map_docbin_error,
    map_docx_diagnostic, map_format_error, open_docx_checked, open_opc_checked, pack_docx_rich,
};

/// Host-injected font database (`Send + Sync`) backed solely by caller-supplied TrueType bytes.
///
/// Performs zero filesystem probes and maps requested families and Hangul/CJK fallback queries
/// deterministically to the injected faces.
#[derive(Clone, Default)]
pub struct BundledFontDb {
    regular: Option<Arc<[u8]>>,
    bold: Option<Arc<[u8]>>,
    named: BTreeMap<String, Arc<[u8]>>,
}

impl BundledFontDb {
    /// Creates an isolated font database from optional bundled regular and bold TrueType bytes.
    #[must_use]
    pub fn from_bundled(regular_ttf: Option<&[u8]>, bold_ttf: Option<&[u8]>) -> Self {
        Self {
            regular: regular_ttf.map(Arc::from),
            bold: bold_ttf.map(Arc::from),
            named: BTreeMap::new(),
        }
    }

    /// Registers an additional named font family face (stored in memory, zero disk access).
    pub fn insert_named(&mut self, family: impl Into<String>, ttf_bytes: &[u8]) {
        self.named
            .insert(family.into().to_ascii_lowercase(), Arc::from(ttf_bytes));
    }

    fn face_for_weight(&self, bold: bool) -> Option<SharedFontFace> {
        let bytes = if bold {
            self.bold.as_ref().or(self.regular.as_ref())
        } else {
            self.regular.as_ref().or(self.bold.as_ref())
        }?;
        Some((Arc::clone(bytes), 0))
    }
}

impl SharedFontDb for BundledFontDb {
    fn query_font(&self, family: &str, bold: bool, _italic: bool) -> Option<SharedFontFace> {
        let key = family.trim().to_ascii_lowercase();
        if let Some(bytes) = self.named.get(&key) {
            return Some((Arc::clone(bytes), 0));
        }
        self.face_for_weight(bold)
    }

    fn query_fallback(&self, _ch: char, bold: bool) -> Option<SharedFontFace> {
        self.face_for_weight(bold)
    }
}

/// Builds a filesystem-free `docx4` [`TrueTypeFontRegistry`] using [`BundledFontDb`] and any
/// embedded fonts stored inside `docx`.
#[must_use]
pub fn build_isolated_font_registry(
    docx: &Docx,
    regular_ttf: Option<&[u8]>,
    bold_ttf: Option<&[u8]>,
) -> TrueTypeFontRegistry {
    let db = BundledFontDb::from_bundled(regular_ttf, bold_ttf);
    let mut reg = docx.fonts_from_shared_db(&db);
    if reg.latin_regular.is_none() {
        if let Some(bytes) = regular_ttf {
            if let Ok(font) = docx4::TrueTypeFont::parse(Arc::<[u8]>::from(bytes), 0) {
                reg.latin_regular = Some(font.clone());
                if reg.east_asia_regular.is_none() {
                    reg.east_asia_regular = Some(font);
                }
            }
        }
    }
    if reg.latin_bold.is_none() {
        if let Some(bytes) = bold_ttf {
            if let Ok(font) = docx4::TrueTypeFont::parse(Arc::<[u8]>::from(bytes), 0) {
                reg.latin_bold = Some(font.clone());
                if reg.east_asia_bold.is_none() {
                    reg.east_asia_bold = Some(font);
                }
            }
        }
    }
    reg
}

/// Exports raw `.docx` bytes directly to PDF 1.7 via `docx4-layout` + `docx4-pdf` using an
/// isolated [`BundledFontDb`] (zero implicit disk probes).
pub fn export_docx_to_pdf(
    docx_bytes: &[u8],
    title: Option<&str>,
    options: &PdfWriteOptions,
    regular_ttf: Option<&[u8]>,
    bold_ttf: Option<&[u8]>,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let docx = open_docx_checked(docx_bytes)?;
    let fonts = build_isolated_font_registry(&docx, regular_ttf, bold_ttf);
    let mut laid_out = docx
        .layout(&fonts, MarkupViewMode::FinalAccepted)
        .map_err(map_docx_diagnostic)?;
    if laid_out.pages.is_empty() {
        return Err(ConsorsOfficeError::CorruptedContainer(
            "문서에 출력할 쪽이 없습니다.".to_string(),
        ));
    }
    apply_pdf_overlays(&mut laid_out.pages, options);

    let mut pdf_opts = PdfExportOptions {
        title: title
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string),
        compress_streams: true,
        font_embed_mode: PdfFontEmbedMode::HybridSubsetWithVectorFallback,
        ..PdfExportOptions::default()
    };
    if let Some(ref t) = pdf_opts.title {
        pdf_opts.metadata.title = Some(t.clone());
    }
    let pdf = export_pages_to_pdf(&laid_out.pages, &fonts, &pdf_opts).map_err(|_| {
        ConsorsOfficeError::CorruptedContainer("문서를 PDF 1.7로 내보내지 못했습니다.".to_string())
    })?;
    let rotation = normalize_rotation(options.rotation_degrees);
    if rotation != 0 {
        Ok(apply_pdf_page_rotation(&pdf, rotation))
    } else {
        Ok(pdf)
    }
}

/// Encodes a [`RichDocument`] to `.docx` and exports it directly to PDF 1.7 via `docx4-layout` +
/// `docx4-pdf` (zero HWPX/`rhwp` detour).
pub fn export_rich_to_pdf(
    doc: &RichDocument,
    options: &PdfWriteOptions,
    regular_ttf: Option<&[u8]>,
    bold_ttf: Option<&[u8]>,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let docx_bytes = pack_docx_rich(doc)?;
    let mut effective_opts = options.clone();
    if effective_opts.page_color.is_none() && options.print_background {
        effective_opts.page_color = doc.page_frame.page_color;
    }
    if effective_opts.watermark.is_none() {
        effective_opts.watermark = doc.page_frame.watermark.clone();
    }
    let title = (!doc.title.trim().is_empty()).then_some(doc.title.as_str());
    export_docx_to_pdf(&docx_bytes, title, &effective_opts, regular_ttf, bold_ttf)
}

/// Exports raw source bytes of a DOC-family format (`.docx`, `.odt`, `.rtf`, `.doc`, `.md`,
/// `.txt`) directly to PDF 1.7 via `docx4` without any HWPX detour.
pub fn export_document_bytes_to_pdf(
    source_bytes: &[u8],
    source_format: DocumentFormat,
    title: Option<&str>,
    options: &PdfWriteOptions,
    regular_ttf: Option<&[u8]>,
    bold_ttf: Option<&[u8]>,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let docx_bytes = match source_format {
        DocumentFormat::Docx => source_bytes.to_vec(),
        DocumentFormat::Odt => {
            let pkg = open_opc_checked(source_bytes)?;
            super::odt::check_odt_pd262_budgets(&pkg, true)?;
            import_odt_rich_to_docx(source_bytes, None, consorsoffice_odf_limits())
                .map_err(map_format_error)?
        }
        DocumentFormat::Rtf => import_rtf_with_limits(source_bytes, consorsoffice_rtf_limits())
            .map_err(map_format_error)?,
        DocumentFormat::Doc => {
            super::docbin::validate_cfb_and_piece_budget(source_bytes, None)?;
            convert_doc_to_docx_bytes_with_limits(source_bytes, None, consorsoffice_cfb_limits())
                .map_err(map_docbin_error)?
        }
        DocumentFormat::Markdown => {
            import_markdown_with_limits(source_bytes, consorsoffice_markdown_limits())
                .map_err(map_format_error)?
        }
        DocumentFormat::Txt => {
            import_txt_bytes_with_limits(source_bytes, consorsoffice_plain_text_limits(), false)
                .map_err(map_format_error)?
        }
        _ => {
            return Err(ConsorsOfficeError::InvalidArgument(
                "DOC PDF 직접 내보내기를 지원하지 않는 형식입니다.".to_string(),
            ));
        }
    };
    export_docx_to_pdf(&docx_bytes, title, options, regular_ttf, bold_ttf)
}

fn normalize_rotation(deg: u16) -> u16 {
    let rem = deg % 360;
    match rem {
        90 | 180 | 270 => rem,
        _ => 0,
    }
}

fn apply_pdf_overlays(pages: &mut [PageDisplayList], options: &PdfWriteOptions) {
    let bg_hex = options
        .page_color
        .filter(|_| options.print_background)
        .map(|rgb| format!("{:06X}FF", rgb & 0x00FF_FFFF));
    let watermark = options
        .watermark
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let stamp = options
        .approval_stamp
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    if bg_hex.is_none() && watermark.is_none() && stamp.is_none() {
        return;
    }

    for page in pages {
        if let Some(ref fill) = bg_hex {
            page.commands.insert(
                0,
                DrawCmd::FillRect {
                    x: Twip(0),
                    y: Twip(0),
                    w: page.width_twip,
                    h: page.height_twip,
                    rgba_hex: fill.clone(),
                },
            );
        }
        if let Some(wm) = watermark {
            let wm_x = Twip((page.width_twip.0 / 4).max(720));
            let wm_y = Twip((page.height_twip.0 / 2).max(1440));
            page.commands.push(DrawCmd::DrawGlyphCluster {
                font_family: "Noto Sans KR".to_string(),
                size_hps: HalfPt(72),
                bold: true,
                italic: false,
                color_hex: "C0C0C0".to_string(),
                x: wm_x,
                baseline_y: wm_y,
                text: wm.to_string(),
            });
        }
        if let Some(st) = stamp {
            let box_w = Twip(2160);
            let box_h = Twip(640);
            let box_x = Twip((page.width_twip.0 - box_w.0 - 720).max(360));
            let box_y = Twip(540);
            page.commands.push(DrawCmd::StrokeRect {
                x: box_x,
                y: box_y,
                w: box_w,
                h: box_h,
                stroke_twip: Twip(20),
                rgba_hex: "B91C1CFF".to_string(),
            });
            page.commands.push(DrawCmd::DrawGlyphCluster {
                font_family: "Noto Sans KR".to_string(),
                size_hps: HalfPt(24),
                bold: true,
                italic: false,
                color_hex: "B91C1C".to_string(),
                x: Twip(box_x.0 + 180),
                baseline_y: Twip(box_y.0 + 420),
                text: st.to_string(),
            });
        }
    }
}

/// Inserts `/Rotate <deg>` into every `/Type /Page` object of a classic PDF 1.7 byte stream and
/// rebuilds the classic xref table and `startxref` offset. Object boundaries are parsed directly
/// from the existing xref table so binary `stream ... endstream` payloads are never scanned or
/// corrupted.
fn apply_pdf_page_rotation(pdf: &[u8], rotation: u16) -> Vec<u8> {
    let Some(xref_pos) = find_subslice_rev(pdf, b"\nxref\n").map(|i| i + 1) else {
        return pdf.to_vec();
    };
    let Some(trailer_rel) = find_subslice(&pdf[xref_pos..], b"trailer\n") else {
        return pdf.to_vec();
    };
    let trailer_pos = xref_pos + trailer_rel;
    let Some(startxref_rel) = find_subslice(&pdf[trailer_pos..], b"\nstartxref\n") else {
        return pdf.to_vec();
    };
    let trailer_dict = &pdf[trailer_pos..trailer_pos + startxref_rel];

    let Some(mut live_objs) = parse_classic_xref(&pdf[xref_pos..trailer_pos], xref_pos) else {
        return pdf.to_vec();
    };
    if live_objs.is_empty() {
        return pdf.to_vec();
    }
    live_objs.sort_by_key(|&(_, off)| off);
    // Reject overlapping or duplicate offsets.
    if live_objs.windows(2).any(|w| w[0].1 >= w[1].1) {
        return pdf.to_vec();
    }

    let first_offset = live_objs[0].1;
    let mut out = Vec::with_capacity(pdf.len() + 256);
    out.extend_from_slice(&pdf[..first_offset]);

    let needle = b"/Type /Page";
    let rotate_insert = format!(" /Rotate {rotation}");
    let mut new_offsets: Vec<(usize, usize)> = Vec::with_capacity(live_objs.len());

    for idx in 0..live_objs.len() {
        let (obj_num, start) = live_objs[idx];
        let end = if idx + 1 < live_objs.len() {
            live_objs[idx + 1].1
        } else {
            xref_pos
        };
        let obj_slice = &pdf[start..end];
        let new_offset = out.len();
        new_offsets.push((obj_num, new_offset));

        // Page dictionaries never contain a `stream`; skip any stream object untouched so binary
        // stream bytes and `/Length` values can never be altered.
        let is_stream_obj = find_subslice(obj_slice, b"\nstream\n").is_some()
            || find_subslice(obj_slice, b"\nstream\r\n").is_some()
            || find_subslice(obj_slice, b">>stream").is_some();
        if !is_stream_obj {
            if let Some(hit) = find_page_type_token(obj_slice, needle) {
                if find_subslice(obj_slice, b"/Rotate").is_none() {
                    let insert_at = hit + needle.len();
                    out.extend_from_slice(&obj_slice[..insert_at]);
                    out.extend_from_slice(rotate_insert.as_bytes());
                    out.extend_from_slice(&obj_slice[insert_at..]);
                    continue;
                }
            }
        }
        out.extend_from_slice(obj_slice);
    }

    new_offsets.sort_by_key(|&(n, _)| n);
    let max_id = new_offsets.last().map_or(0, |&(n, _)| n);
    let mut table = vec![None; max_id + 1];
    for (n, off) in new_offsets {
        if n < table.len() {
            table[n] = Some(off);
        }
    }

    let new_xref_offset = out.len();
    let mut xref = String::with_capacity(table.len() * 22 + 32);
    let _ = writeln!(xref, "xref\n0 {}", table.len());
    xref.push_str("0000000000 65535 f \n");
    for entry in table.iter().skip(1) {
        if let Some(off) = entry {
            let _ = writeln!(xref, "{off:010} 00000 n ");
        } else {
            xref.push_str("0000000000 65535 f \n");
        }
    }
    out.extend_from_slice(xref.as_bytes());
    out.extend_from_slice(trailer_dict);
    let footer = format!("\nstartxref\n{new_xref_offset}\n%%EOF\n");
    out.extend_from_slice(footer.as_bytes());
    out
}

/// Parses a classic PDF `xref` section into `(object_number, byte_offset)` pairs for live (`n`)
/// objects whose offsets fall strictly within `0..xref_pos`.
fn parse_classic_xref(xref_section: &[u8], xref_pos: usize) -> Option<Vec<(usize, usize)>> {
    let text = std::str::from_utf8(xref_section).ok()?;
    let mut lines = text.lines();
    if lines.next()?.trim() != "xref" {
        return None;
    }
    let mut entries = Vec::new();
    while let Some(header) = lines.next() {
        let header = header.trim();
        if header.is_empty() {
            continue;
        }
        let mut parts = header.split_ascii_whitespace();
        let first_id = parts.next()?.parse::<usize>().ok()?;
        let count = parts.next()?.parse::<usize>().ok()?;
        if parts.next().is_some() {
            return None;
        }
        for i in 0..count {
            let row = lines.next()?;
            let mut cols = row.split_ascii_whitespace();
            let offset = cols.next()?.parse::<usize>().ok()?;
            let _gen = cols.next()?.parse::<u16>().ok()?;
            let kind = cols.next()?;
            if kind == "n" {
                if offset >= xref_pos {
                    return None;
                }
                entries.push((first_id + i, offset));
            } else if kind != "f" {
                return None;
            }
        }
    }
    Some(entries)
}

/// Finds `/Type /Page` followed by a PDF delimiter/whitespace (so `/Type /Pages` does not match).
fn find_page_type_token(obj_slice: &[u8], needle: &[u8]) -> Option<usize> {
    let mut pos = 0;
    while let Some(rel) = find_subslice(&obj_slice[pos..], needle) {
        let idx = pos + rel;
        let next = obj_slice.get(idx + needle.len()).copied();
        if matches!(
            next,
            Some(b' ' | b'\n' | b'\r' | b'\t' | b'/' | b'>') | None
        ) {
            return Some(idx);
        }
        pos = idx + needle.len();
    }
    None
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || needle.len() > haystack.len() {
        return None;
    }
    haystack.windows(needle.len()).position(|w| w == needle)
}

fn find_subslice_rev(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || needle.len() > haystack.len() {
        return None;
    }
    haystack.windows(needle.len()).rposition(|w| w == needle)
}
