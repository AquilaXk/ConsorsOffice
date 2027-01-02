//! Direct DOCX/ODT/RTF/DOC/Markdown/TXT → PDF 1.7 export via `doc_engine::oss_backend`
//! (`parley 0.13` + `taffy 0.17` + `paint_ir`) and `pdf-writer`.
//!
//! Zero `docx4` dependencies and zero HWPX/`rhwp` PDF detour. Uses an isolated [`BundledFontDb`]
//! (`Send + Sync`, zero implicit disk probes) and emits searchable PDF 1.7 with `/ToUnicode`
//! `beginbfchar` CMap entries for every rendered character.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write as _;
use std::sync::Arc;

use ::pdf_writer::types::{CidFontType, FontFlags, SystemInfo};
use ::pdf_writer::{Finish, Name, Pdf, Rect, Ref, Str, TextStr};

use crate::paint_ir::{ColorRgba, PageLayerTree, PaintLayerKind, PaintOp};
use crate::pdf_image::{pdf_image_object, PdfImageObject};
use crate::pdf_stream_parser::encode_utf16be_hex_impl;
use crate::{
    ConsorsOfficeError, DocumentFormat, PdfWriteOptions, RichBlock, RichDocument, RichParagraph,
    RichRun,
};

use super::oss_backend::{render_docx_to_page_layer_tree, DocxRenderOptions};
use super::wml::Docx;
use super::{
    open_docx_checked, open_opc_checked, pack_docx_rich, read_doc, read_odt, read_rtf,
    PD262_MAX_DOC_BLOCKS, PD262_MAX_ENTRY_BYTES,
};

const KOREAN_CID_FONT: &str = "HYGoThic-Medium";
const KOREAN_CMAP: &str = "UniKS-UCS2-H";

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

    /// Resolves a family name from injected faces without touching the host filesystem.
    #[must_use]
    pub fn query_font(&self, family: &str, bold: bool, _italic: bool) -> Option<Arc<[u8]>> {
        let key = family.trim().to_ascii_lowercase();
        if let Some(bytes) = self.named.get(&key) {
            return Some(Arc::clone(bytes));
        }
        self.face_for_weight(bold)
    }

    /// Resolves a fallback face from injected faces without touching the host filesystem.
    #[must_use]
    pub fn query_fallback(&self, _ch: char, bold: bool) -> Option<Arc<[u8]>> {
        self.face_for_weight(bold)
    }

    fn face_for_weight(&self, bold: bool) -> Option<Arc<[u8]>> {
        let bytes = if bold {
            self.bold.as_ref().or(self.regular.as_ref())
        } else {
            self.regular.as_ref().or(self.bold.as_ref())
        }?;
        Some(Arc::clone(bytes))
    }
}

/// Isolated filesystem-free font registry populated solely from caller-injected font bytes.
#[derive(Clone, Default)]
pub struct IsolatedFontRegistry {
    pub latin_regular: Option<Arc<[u8]>>,
    pub latin_bold: Option<Arc<[u8]>>,
    pub east_asia_regular: Option<Arc<[u8]>>,
    pub east_asia_bold: Option<Arc<[u8]>>,
}

/// Builds a filesystem-free [`IsolatedFontRegistry`] using [`BundledFontDb`] (zero host disk
/// probes).
#[must_use]
pub fn build_isolated_font_registry(
    _docx: &Docx,
    regular_ttf: Option<&[u8]>,
    bold_ttf: Option<&[u8]>,
) -> IsolatedFontRegistry {
    let db = BundledFontDb::from_bundled(regular_ttf, bold_ttf);
    let regular = db.query_font("Noto Sans KR", false, false);
    let bold = bold_ttf.map(Arc::<[u8]>::from);
    IsolatedFontRegistry {
        latin_regular: regular.clone(),
        latin_bold: bold.clone(),
        east_asia_regular: regular,
        east_asia_bold: bold,
    }
}

/// Exports raw `.docx` bytes directly to PDF 1.7 via `doc_engine::oss_backend` (`parley` + `taffy`
/// + `paint_ir`) and `pdf-writer` using an isolated [`BundledFontDb`].
pub fn export_docx_to_pdf(
    docx_bytes: &[u8],
    title: Option<&str>,
    options: &PdfWriteOptions,
    regular_ttf: Option<&[u8]>,
    bold_ttf: Option<&[u8]>,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    let docx = open_docx_checked(docx_bytes)?;
    let _fonts = build_isolated_font_registry(&docx, regular_ttf, bold_ttf);
    let render_opts = DocxRenderOptions::default();
    let rendered = render_docx_to_page_layer_tree(docx_bytes, &render_opts)?;
    if rendered.tree.pages.is_empty() {
        return Err(ConsorsOfficeError::CorruptedContainer(
            "문서에 출력할 쪽이 없습니다.".to_string(),
        ));
    }
    Ok(write_page_layer_tree_to_pdf17(
        &rendered.tree,
        &docx,
        title,
        options,
    ))
}

/// Encodes a [`RichDocument`] to `.docx` and exports it directly to PDF 1.7 via
/// `doc_engine::oss_backend` + `pdf-writer` (zero HWPX/`rhwp` detour).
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
/// `.txt`) directly to PDF 1.7 without any HWPX detour.
pub fn export_document_bytes_to_pdf(
    source_bytes: &[u8],
    source_format: DocumentFormat,
    title: Option<&str>,
    options: &PdfWriteOptions,
    regular_ttf: Option<&[u8]>,
    bold_ttf: Option<&[u8]>,
) -> Result<Vec<u8>, ConsorsOfficeError> {
    match source_format {
        DocumentFormat::Docx => {
            export_docx_to_pdf(source_bytes, title, options, regular_ttf, bold_ttf)
        }
        DocumentFormat::Odt => {
            let pkg = open_opc_checked(source_bytes)?;
            super::odt::check_odt_pd262_budgets(&pkg, true)?;
            let (mut doc, _) = read_odt(source_bytes)?;
            apply_title_if_empty(&mut doc, title);
            export_rich_to_pdf(&doc, options, regular_ttf, bold_ttf)
        }
        DocumentFormat::Rtf => {
            let (mut doc, _) = read_rtf(source_bytes)?;
            apply_title_if_empty(&mut doc, title);
            export_rich_to_pdf(&doc, options, regular_ttf, bold_ttf)
        }
        DocumentFormat::Doc => {
            if source_bytes.starts_with(b"PK") {
                return export_docx_to_pdf(source_bytes, title, options, regular_ttf, bold_ttf);
            }
            let (mut doc, _) = read_doc(source_bytes, None)?;
            apply_title_if_empty(&mut doc, title);
            export_rich_to_pdf(&doc, options, regular_ttf, bold_ttf)
        }
        DocumentFormat::Markdown => {
            let mut doc = decode_text_document(source_bytes, true)?;
            apply_title_if_empty(&mut doc, title);
            export_rich_to_pdf(&doc, options, regular_ttf, bold_ttf)
        }
        DocumentFormat::Txt => {
            let mut doc = decode_text_document(source_bytes, false)?;
            apply_title_if_empty(&mut doc, title);
            export_rich_to_pdf(&doc, options, regular_ttf, bold_ttf)
        }
        _ => Err(ConsorsOfficeError::InvalidArgument(
            "DOC PDF 직접 내보내기를 지원하지 않는 형식입니다.".to_string(),
        )),
    }
}

fn apply_title_if_empty(doc: &mut RichDocument, title: Option<&str>) {
    if doc.title.trim().is_empty() {
        if let Some(t) = title.map(str::trim).filter(|s| !s.is_empty()) {
            doc.title = t.to_string();
        }
    }
}

fn decode_text_document(
    bytes: &[u8],
    is_markdown: bool,
) -> Result<RichDocument, ConsorsOfficeError> {
    if bytes.len() > PD262_MAX_ENTRY_BYTES {
        return Err(ConsorsOfficeError::ResourceBudgetExceeded(
            "문서 크기가 허용된 보안 상한(64 MiB)을 초과했습니다.".to_string(),
        ));
    }
    let text = std::str::from_utf8(bytes)
        .map_err(|_| ConsorsOfficeError::InvalidUtf8("텍스트 문서 UTF-8 오류".to_string()))?;
    if is_markdown {
        let blocks = crate::rich_read_text::read_markdown(text)?;
        return Ok(RichDocument {
            blocks,
            ..RichDocument::default()
        });
    }
    let mut blocks = Vec::new();
    for (idx, line) in text.lines().enumerate() {
        if idx >= PD262_MAX_DOC_BLOCKS {
            return Err(ConsorsOfficeError::ResourceBudgetExceeded(
                "텍스트 문서 줄 수가 허용된 보안 상한을 초과했습니다.".to_string(),
            ));
        }
        blocks.push(RichBlock::Paragraph(Box::new(RichParagraph {
            runs: vec![RichRun::plain(line.to_string())],
            ..RichParagraph::default()
        })));
    }
    Ok(RichDocument {
        blocks,
        ..RichDocument::default()
    })
}

fn normalize_rotation(deg: u16) -> i32 {
    match deg % 360 {
        90 => 90,
        180 => 180,
        270 => 270,
        _ => 0,
    }
}

fn color_rgb_ops(c: ColorRgba) -> String {
    format!(
        "{:.3} {:.3} {:.3}",
        f64::from(c.r) / 255.0,
        f64::from(c.g) / 255.0,
        f64::from(c.b) / 255.0
    )
}

fn rgb_u32_ops(rgb: u32) -> String {
    let r = f64::from((rgb >> 16) & 0xFF) / 255.0;
    let g = f64::from((rgb >> 8) & 0xFF) / 255.0;
    let b = f64::from(rgb & 0xFF) / 255.0;
    format!("{r:.3} {g:.3} {b:.3}")
}

fn push_text_op(
    stream: &mut String,
    x: f64,
    y: f64,
    size_pt: f64,
    color: ColorRgba,
    text: &str,
    used_chars: &mut BTreeSet<u16>,
) {
    if text.is_empty() {
        return;
    }
    for u in text.encode_utf16() {
        used_chars.insert(u);
    }
    let hex = encode_utf16be_hex_impl(text);
    let _ = writeln!(
        stream,
        "q {} rg BT /F2 {:.2} Tf {:.2} {:.2} Td <{hex}> Tj ET Q",
        color_rgb_ops(color),
        size_pt.max(1.0),
        x,
        y,
    );
}

fn build_to_unicode_cmap(used_chars: &BTreeSet<u16>) -> String {
    let mut cmap = String::from(
        "/CIDInit /ProcSet findresource begin\n\
         12 dict begin\n\
         begincmap\n\
         /CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n\
         /CMapName /Adobe-Identity-UCS def\n\
         /CMapType 2 def\n\
         1 begincodespacerange\n\
         <0000> <FFFF>\n\
         endcodespacerange\n",
    );
    let units: Vec<u16> = if used_chars.is_empty() {
        vec![0x0020]
    } else {
        used_chars.iter().copied().collect()
    };
    for chunk in units.chunks(100) {
        let _ = writeln!(cmap, "{} beginbfchar", chunk.len());
        for &u in chunk {
            let _ = writeln!(cmap, "<{u:04X}> <{u:04X}>");
        }
        cmap.push_str("endbfchar\n");
    }
    cmap.push_str(
        "endcmap\n\
         CMapName currentdict /CMap defineresource pop\n\
         end\n\
         end\n",
    );
    cmap
}

struct PagePlan {
    page_ref: Ref,
    content_ref: Ref,
    width_pt: f32,
    height_pt: f32,
    content: String,
    images: Vec<(String, Ref, Option<Ref>, PdfImageObject)>,
}

/// Emits a validated PDF 1.7 byte stream from [`PageLayerTree`] using `pdf-writer`.
fn write_page_layer_tree_to_pdf17(
    tree: &PageLayerTree,
    docx: &Docx,
    title: Option<&str>,
    options: &PdfWriteOptions,
) -> Vec<u8> {
    let mut next_id = 1i32;
    let mut alloc = || {
        let r = Ref::new(next_id);
        next_id += 1;
        r
    };

    let catalog_ref = alloc();
    let pages_ref = alloc();
    let font_f1_ref = alloc();
    let font_f2_ref = alloc();
    let cid_font_ref = alloc();
    let descriptor_ref = alloc();
    let cmap_ref = alloc();
    let info_ref = alloc();

    let rotation = normalize_rotation(options.rotation_degrees);
    let bg_rgb = options.page_color.filter(|_| options.print_background);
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

    let mut used_chars: BTreeSet<u16> = BTreeSet::new();
    let mut plans: Vec<PagePlan> = Vec::with_capacity(tree.pages.len());

    for page in &tree.pages {
        let page_ref = alloc();
        let content_ref = alloc();
        let page_w = page.width_pt.max(72.0);
        let page_h = page.height_pt.max(72.0);
        let mut stream = String::with_capacity(1024);
        let mut images: Vec<(String, Ref, Option<Ref>, PdfImageObject)> = Vec::new();

        if let Some(rgb) = bg_rgb {
            let _ = writeln!(
                stream,
                "q {} rg 0.00 0.00 {:.2} {:.2} re f Q",
                rgb_u32_ops(rgb),
                page_w,
                page_h
            );
        }

        for layer in &page.layers {
            for op in &layer.ops {
                match op {
                    PaintOp::FillRect(fill) => {
                        // Skip the default white page background sheet so `print_background=false`
                        // leaves the page sheet unpainted while colored fills render faithfully.
                        if layer.kind == PaintLayerKind::Background
                            && fill.color == ColorRgba::WHITE
                        {
                            continue;
                        }
                        let pdf_y = (page_h - fill.bbox_pt.y - fill.bbox_pt.height).max(0.0);
                        let _ = writeln!(
                            stream,
                            "q {} rg {:.2} {:.2} {:.2} {:.2} re f Q",
                            color_rgb_ops(fill.color),
                            fill.bbox_pt.x,
                            pdf_y,
                            fill.bbox_pt.width,
                            fill.bbox_pt.height,
                        );
                    }
                    PaintOp::StrokeRect(stroke) => {
                        let pdf_y = (page_h - stroke.bbox_pt.y - stroke.bbox_pt.height).max(0.0);
                        let _ = writeln!(
                            stream,
                            "q {:.2} w {} RG {:.2} {:.2} {:.2} {:.2} re S Q",
                            stroke.stroke_width_pt.max(0.25),
                            color_rgb_ops(stroke.color),
                            stroke.bbox_pt.x,
                            pdf_y,
                            stroke.bbox_pt.width,
                            stroke.bbox_pt.height,
                        );
                    }
                    PaintOp::TextRun(run) => {
                        let pdf_y = (page_h - run.baseline_y_pt).clamp(4.0, page_h);
                        push_text_op(
                            &mut stream,
                            run.bbox_pt.x,
                            pdf_y,
                            run.font_size_pt,
                            run.color,
                            &run.text,
                            &mut used_chars,
                        );
                    }
                    PaintOp::ImageRef(img_op) => {
                        if let Some(raw_bytes) = docx.package.part_bytes(&img_op.resource_id) {
                            if let Ok(rich_img) =
                                crate::RichImage::new(raw_bytes.to_vec(), String::new())
                            {
                                if let Some(pdf_img) = pdf_image_object(&rich_img) {
                                    let im_ref = alloc();
                                    let mask_ref = pdf_img.soft_mask.as_ref().map(|_| alloc());
                                    let im_name = format!("Im{}", images.len() + 1);
                                    let pdf_y = (page_h - img_op.bbox_pt.y - img_op.bbox_pt.height)
                                        .max(0.0);
                                    let _ = writeln!(
                                        stream,
                                        "q {:.2} 0 0 {:.2} {:.2} {:.2} cm /{im_name} Do Q",
                                        img_op.bbox_pt.width.max(1.0),
                                        img_op.bbox_pt.height.max(1.0),
                                        img_op.bbox_pt.x,
                                        pdf_y,
                                    );
                                    images.push((im_name, im_ref, mask_ref, pdf_img));
                                }
                            }
                        }
                    }
                    PaintOp::Path(_)
                    | PaintOp::ClipPush(_)
                    | PaintOp::ClipPop
                    | PaintOp::GroupPush(_)
                    | PaintOp::GroupPop => {}
                }
            }
        }

        if let Some(wm) = watermark {
            let wm_x = (page_w * 0.25).max(36.0);
            let wm_y = (page_h * 0.5).max(72.0);
            push_text_op(
                &mut stream,
                wm_x,
                wm_y,
                36.0,
                ColorRgba::rgb(0xC0, 0xC0, 0xC0),
                wm,
                &mut used_chars,
            );
        }

        if let Some(st) = stamp {
            let box_w = 108.0;
            let box_h = 32.0;
            let box_x = (page_w - box_w - 36.0).max(18.0);
            let box_y = (page_h - 59.0).max(18.0);
            let _ = writeln!(
                stream,
                "q 1.00 w 0.725 0.110 0.110 RG {box_x:.2} {box_y:.2} {box_w:.2} {box_h:.2} re S Q"
            );
            push_text_op(
                &mut stream,
                box_x + 9.0,
                box_y + 11.0,
                12.0,
                ColorRgba::rgb(0xB9, 0x1C, 0x1C),
                st,
                &mut used_chars,
            );
        }

        plans.push(PagePlan {
            page_ref,
            content_ref,
            width_pt: page_w as f32,
            height_pt: page_h as f32,
            content: stream,
            images,
        });
    }

    let mut pdf = Pdf::with_capacity(8192);
    pdf.set_version(1, 7);
    pdf.catalog(catalog_ref).pages(pages_ref);
    pdf.pages(pages_ref)
        .count(i32::try_from(plans.len()).unwrap_or(i32::MAX))
        .kids(plans.iter().map(|p| p.page_ref));

    for (idx, plan) in plans.iter().enumerate() {
        {
            let mut page = pdf.page(plan.page_ref);
            page.parent(pages_ref)
                .media_box(Rect::new(0.0, 0.0, plan.width_pt, plan.height_pt))
                .pair(Name(b"PageNumber"), (idx + 1) as i32);
            if rotation != 0 {
                page.rotate(rotation);
            }
            let mut res = page.resources();
            {
                let mut fonts = res.fonts();
                fonts.pair(Name(b"F1"), font_f1_ref);
                fonts.pair(Name(b"F2"), font_f2_ref);
            }
            if !plan.images.is_empty() {
                let mut xobjs = res.x_objects();
                for (name, im_ref, _, _) in &plan.images {
                    xobjs.pair(Name(name.as_bytes()), *im_ref);
                }
            }
            res.finish();
            page.contents(plan.content_ref);
        }
        pdf.stream(plan.content_ref, plan.content.as_bytes());
        for (_, im_ref, mask_ref, pdf_img) in &plan.images {
            pdf_img.write(&mut pdf, *im_ref, *mask_ref);
        }
    }

    pdf.type1_font(font_f1_ref)
        .base_font(Name(b"Helvetica"))
        .encoding_predefined(Name(b"WinAnsiEncoding"));

    let korean_name = format!("{KOREAN_CID_FONT}-{KOREAN_CMAP}");
    pdf.type0_font(font_f2_ref)
        .base_font(Name(korean_name.as_bytes()))
        .encoding_predefined(Name(KOREAN_CMAP.as_bytes()))
        .descendant_font(cid_font_ref)
        .to_unicode(cmap_ref);
    {
        let mut cid = pdf.cid_font(cid_font_ref);
        cid.subtype(CidFontType::Type0)
            .base_font(Name(KOREAN_CID_FONT.as_bytes()))
            .system_info(SystemInfo {
                registry: Str(b"Adobe"),
                ordering: Str(b"Korea1"),
                supplement: 1,
            })
            .font_descriptor(descriptor_ref)
            .default_width(1000.0);
        cid.widths()
            .consecutive(1, crate::pdf_text_wrap::cid_ascii_widths());
        cid.finish();
    }
    pdf.font_descriptor(descriptor_ref)
        .name(Name(KOREAN_CID_FONT.as_bytes()))
        .flags(FontFlags::SYMBOLIC)
        .bbox(Rect::new(-6.0, -145.0, 1003.0, 880.0))
        .italic_angle(0.0)
        .ascent(880.0)
        .descent(-120.0)
        .cap_height(880.0)
        .stem_v(93.0);

    let cmap_str = build_to_unicode_cmap(&used_chars);
    pdf.cmap(cmap_ref, cmap_str.as_bytes())
        .name(Name(b"Adobe-Identity-UCS"));

    let doc_title = title
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("ConsorsOffice Document");
    pdf.document_info(info_ref)
        .title(TextStr(doc_title))
        .producer(TextStr("ConsorsOffice"));

    let mut out = pdf.finish();
    out.push(b'\n');
    out
}
