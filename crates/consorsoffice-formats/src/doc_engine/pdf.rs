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
    import_txt_bytes_with_limits, MarkdownLimits, PlainTextLimits,
};
use docx4::{
    export_pages_to_pdf, Docx, DrawCmd, HalfPt, MarkupViewMode, PageDisplayList, PdfExportOptions,
    PdfFontEmbedMode, SharedFontDb, SharedFontFace, TrueTypeFontRegistry, Twip,
};
use docx4_docbin::convert_doc_to_docx_bytes_with_limits;

use crate::{ConsorsOfficeError, DocumentFormat, PdfWriteOptions, RichDocument};

use super::{
    consorsoffice_cfb_limits, consorsoffice_odf_limits, consorsoffice_rtf_limits, map_docbin_error,
    map_docx_diagnostic, map_format_error, open_docx_checked, pack_docx_rich,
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
            import_odt_rich_to_docx(source_bytes, None, consorsoffice_odf_limits())
                .map_err(map_format_error)?
        }
        DocumentFormat::Rtf => import_rtf_with_limits(source_bytes, consorsoffice_rtf_limits())
            .map_err(map_format_error)?,
        DocumentFormat::Doc => {
            convert_doc_to_docx_bytes_with_limits(source_bytes, None, consorsoffice_cfb_limits())
                .map_err(map_docbin_error)?
        }
        DocumentFormat::Markdown => {
            import_markdown_with_limits(source_bytes, MarkdownLimits::default())
                .map_err(map_format_error)?
        }
        DocumentFormat::Txt => {
            import_txt_bytes_with_limits(source_bytes, PlainTextLimits::default(), false)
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
        .filter(|_| options.print_background || options.page_color.is_some())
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
                font_family: "맑은 고딕".to_string(),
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
                font_family: "맑은 고딕".to_string(),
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
/// rebuilds the classic xref table and `startxref` offset so the resulting PDF remains 100% valid.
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

    let body = &pdf[..xref_pos];
    let needle = b"<< /Type /Page /Parent ";
    let replacement = format!("<< /Type /Page /Rotate {rotation} /Parent ");

    // Parse object boundaries so we can rewrite only page dicts and compute exact xref offsets.
    let mut out = Vec::with_capacity(pdf.len() + 256);
    let mut offsets: Vec<(usize, usize)> = Vec::new();
    // Copy header up to first object (`1 0 obj\n`).
    let Some(first_obj) = find_subslice(body, b"1 0 obj\n") else {
        return pdf.to_vec();
    };
    out.extend_from_slice(&body[..first_obj]);
    let mut cursor = first_obj;

    while cursor < body.len() {
        let Some(nl_rel) = body[cursor..].iter().position(|&b| b == b'\n') else {
            break;
        };
        let header_line = &body[cursor..cursor + nl_rel];
        let Some(obj_num) = parse_obj_header_num(header_line) else {
            return pdf.to_vec();
        };
        let Some(endobj_rel) = find_subslice(&body[cursor..], b"\nendobj\n") else {
            return pdf.to_vec();
        };
        let obj_end = cursor + endobj_rel + b"\nendobj\n".len();
        let obj_slice = &body[cursor..obj_end];
        let new_offset = out.len();
        offsets.push((obj_num, new_offset));

        if let Some(hit) = find_subslice(obj_slice, needle) {
            out.extend_from_slice(&obj_slice[..hit]);
            out.extend_from_slice(replacement.as_bytes());
            out.extend_from_slice(&obj_slice[hit + needle.len()..]);
        } else {
            out.extend_from_slice(obj_slice);
        }
        cursor = obj_end;
    }

    if offsets.is_empty() {
        return pdf.to_vec();
    }
    offsets.sort_by_key(|&(n, _)| n);
    let max_id = offsets.last().map_or(0, |&(n, _)| n);
    let mut table = vec![None; max_id + 1];
    for (n, off) in offsets {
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

fn parse_obj_header_num(line: &[u8]) -> Option<usize> {
    let text = std::str::from_utf8(line).ok()?;
    let mut parts = text.split_ascii_whitespace();
    let num = parts.next()?.parse::<usize>().ok()?;
    let gen = parts.next()?;
    let kw = parts.next()?;
    (gen == "0" && kw == "obj" && parts.next().is_none()).then_some(num)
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
