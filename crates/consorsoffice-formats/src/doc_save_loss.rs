//! What a document save leaves out for the formats that hold no review marks (PD-263, PD-328):
//! comments and tracked changes in HWPX, DOC, RTF, Markdown, text and PDF, and the first-page
//! header and footer in HWPX and DOC. The lines follow `pages_write_loss`: "<format> 저장에서 빠진 <what> <count>".

use crate::{DocumentFormat, RichBlock, RichDocument};

/// What a save to one format leaves out of a document.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct DocSaveLoss {
    pub comments: usize,
    pub revisions: usize,
    pub first_page_frames: usize,
    /// The Word-style items of PD-395 that only DOCX writes: the fields (date, time, cross reference, caption number), the
    /// bookmarks, the section breaks, the line numbers, the watermark, the repeated table header rows and the wrap, crop or
    /// rotation of a picture.
    pub word_features: usize,
    /// The paragraph and block features of PD-401 that only DOCX writes: tab stops, paragraph borders and shading, drop
    /// caps, column separators and breaks, text boxes, equations (their text stays) and the styles of the user.
    pub word_blocks: usize,
    /// Document theme (`word/theme/theme1.xml`, PD-471) dropped by non-DOCX formats.
    pub doc_theme: usize,
    /// Document edit restriction (`w:documentProtection`, PD-471) dropped by non-DOCX formats.
    pub doc_protection: usize,
    /// Document proofing language (`w:lang`, PD-631) dropped by non-DOCX formats.
    pub doc_language: usize,
    /// True when the target format keeps page borders (engine PDF), so warnings omit `페이지 테두리` (PD-1105).
    pub page_border_kept: bool,
    /// Background-only losses (page color / picture) counted inside `word_features` for picture-document PDF (PD-1105).
    pub pdf_background_loss: usize,
}

impl DocSaveLoss {
    /// The warnings of a save to `label`: one line per kind of loss, none when nothing is lost.
    pub fn warnings(&self, label: &str) -> Vec<String> {
        let mut out = Vec::new();
        if self.comments > 0 {
            out.push(format!("{label} 저장에서 빠진 메모 {}개", self.comments));
        }
        if self.revisions > 0 {
            out.push(format!(
                "{label} 저장에서 빠진 변경 추적 {}곳",
                self.revisions
            ));
        }
        if self.first_page_frames > 0 {
            out.push(format!(
                "{label} 저장에서 빠진 첫 쪽 머리글·바닥글 {}개",
                self.first_page_frames
            ));
        }
        if self.word_features > 0 {
            let text = if self.page_border_kept && self.word_features == self.pdf_background_loss {
                format!(
                    "{label} 저장에서 빠진 페이지 색·그림 {}곳",
                    self.word_features
                )
            } else if self.page_border_kept {
                format!(
                    "{label} 저장에서 빠진 필드·책갈피·구역 나누기·줄 번호·워터마크·페이지 색·표 머리글 행·그림 배치 {}곳",
                    self.word_features
                )
            } else {
                format!(
                    "{label} 저장에서 빠진 필드·책갈피·구역 나누기·줄 번호·워터마크·페이지 색·페이지 테두리·표 머리글 행·그림 배치 {}곳",
                    self.word_features
                )
            };
            out.push(text);
        }
        if self.word_blocks > 0 {
            out.push(format!(
                "{label} 저장에서 빠진 탭 정지·문단 테두리와 음영·첫 글자 장식·단 구분선과 단 나누기·텍스트 상자·수식·사용자 스타일·인용 원본 {}곳",
                self.word_blocks
            ));
        }
        if self.doc_theme > 0 {
            out.push(format!(
                "{label} 저장에서 빠진 문서 테마 {}개",
                self.doc_theme
            ));
        }
        if self.doc_protection > 0 {
            out.push(format!(
                "{label} 저장에서 빠진 편집 제한 {}개",
                self.doc_protection
            ));
        }
        if self.doc_language > 0 {
            out.push(format!(
                "{label} 저장에서 빠진 교정 언어 {}개",
                self.doc_language
            ));
        }
        out
    }
}

/// How many of the paragraph and block items of PD-401 a document holds that `format` leaves out.
///
/// HWPX/HWTX preserve paragraph borders/shading and custom user styles; the remaining Word-only
/// block items (tab stops, drop caps, column breaks/looks, text boxes, OMML math, bibliography)
/// are still counted as lost.
fn word_blocks(doc: &RichDocument, format: DocumentFormat) -> usize {
    let keeps_borders_and_styles = matches!(format, DocumentFormat::Hwpx | DocumentFormat::Hwtx);
    let in_text: usize = doc
        .blocks
        .iter()
        .map(|block| match block {
            RichBlock::Paragraph(p) => {
                let w = &p.word;
                usize::from(!w.tab_stops.is_empty())
                    + usize::from(
                        !keeps_borders_and_styles && (w.borders.is_some() || w.shading.is_some()),
                    )
                    + usize::from(w.drop_cap.is_some())
                    + usize::from(
                        w.column_break_before || w.column_look.is_some() || w.suppress_line_numbers,
                    )
                    + w.text_boxes.len()
                    + p.runs.iter().filter(|r| r.math.is_some()).count()
            }
            _ => 0,
        })
        .sum();
    let styles_lost = if keeps_borders_and_styles {
        0
    } else {
        doc.styles.len()
    };
    in_text + styles_lost + doc.bibliography.as_ref().map_or(0, |b| b.sources.len())
}

/// How many of the Word-style items of PD-395 / PD-421 a format leaves out.
///
/// ODT and HWPX/HWTX write fields, bookmarks, and table header rows (PD-421), and ODT also writes
/// automatic hyphenation, so only the remaining Word-only layout items count as lost there.
fn word_features(doc: &RichDocument, format: DocumentFormat) -> usize {
    let keeps_fields_and_headers = matches!(
        format,
        DocumentFormat::Odt | DocumentFormat::Hwpx | DocumentFormat::Hwtx
    );
    let keeps_hyphenation = matches!(format, DocumentFormat::Odt);
    let in_text: usize = doc
        .blocks
        .iter()
        .map(|block| match block {
            RichBlock::Paragraph(p) => {
                usize::from(p.section_break.is_some())
                    + if keeps_fields_and_headers {
                        // An index entry mark (`XE`) has no counterpart in ODT and HWPX: it is dropped (PD-451).
                        p.runs
                            .iter()
                            .filter(|r| {
                                r.field_code.as_deref().is_some_and(|code| {
                                    crate::rich_word_features::field_code_verb(code) == "XE"
                                })
                            })
                            .count()
                    } else {
                        p.runs
                            .iter()
                            .filter(|r| r.field_code.is_some() || r.bookmark_start.is_some())
                            .count()
                    }
            }
            RichBlock::Table(t) => usize::from(!keeps_fields_and_headers && t.header_rows > 0),
            RichBlock::Image(image) => {
                let arrange = image.arrange();
                let arrange_lost = if matches!(format, DocumentFormat::Odt) {
                    arrange.mask_shape.is_some()
                        || arrange.locked
                        || arrange.hidden
                        || arrange.group_id.is_some()
                        || arrange.z_index.is_some_and(|z| z < 0)
                } else {
                    !arrange.is_default()
                };
                usize::from(!image.layout().is_default() || arrange_lost)
            }
            RichBlock::ExternalImage(_) => usize::from(format != DocumentFormat::Docx),
            RichBlock::Chart(_) => 1,
        })
        .sum();
    // DOCX and ODT write the page color, the page picture and the page border (PD-446, PD-565). The engine's PDF draws
    // the page border on every page, pictures or not (PD-620); it still leaves the page color and picture out of the
    // pages it makes for a document with pictures.
    let page_look = match format {
        DocumentFormat::Docx | DocumentFormat::Odt => 0,
        DocumentFormat::Pdf => {
            let background = usize::from(doc.page_frame.page_color.is_some())
                + usize::from(doc.page_frame.page_image.is_some());
            if crate::pdf_laid::has_pictures(doc) {
                background
            } else {
                0
            }
        }
        _ => {
            usize::from(doc.page_frame.page_color.is_some())
                + usize::from(doc.page_frame.page_image.is_some())
                + usize::from(doc.page_frame.page_border.is_some())
        }
    };
    let section_count = 1 + doc
        .blocks
        .iter()
        .filter(|b| matches!(b, RichBlock::Paragraph(p) if p.section_break.is_some()))
        .count();
    let section_setup_loss = usize::from(
        !matches!(format, DocumentFormat::Docx | DocumentFormat::Odt)
            && doc
                .page_frame
                .has_distinct_section_setups_for(section_count),
    );
    in_text
        + page_look
        + section_setup_loss
        + usize::from(doc.page_frame.line_numbers.is_some())
        + usize::from(
            !matches!(format, DocumentFormat::Pages)
                && doc.page_frame.page_start.is_some_and(|n| n > 1),
        )
        + usize::from(doc.page_frame.watermark.is_some())
        + usize::from(!keeps_hyphenation && doc.page_frame.hyphenation.is_some_and(|h| h.auto))
}

/// Counts what saving `doc` as `format` does not write; only the formats that cannot hold it lose anything.
pub fn doc_save_loss(doc: &RichDocument, format: DocumentFormat) -> DocSaveLoss {
    let marks_lost = matches!(
        format,
        DocumentFormat::Doc
            | DocumentFormat::Rtf
            | DocumentFormat::Markdown
            | DocumentFormat::Txt
            | DocumentFormat::Pdf
    );
    // DOCX and the formats that are not documents keep or never had them; ODT/HWPX keep fields, bookmarks, and header rows,
    // and HWPX/HWTX additionally preserve memos, track changes, first-page frames, para borders/shading, and custom styles.
    let (word_features, word_blocks, doc_theme, doc_protection, doc_language) = if matches!(
        format,
        DocumentFormat::Docx | DocumentFormat::Xlsx | DocumentFormat::Pptx
    ) {
        (0, 0, 0, 0, 0)
    } else {
        (
            word_features(doc, format),
            word_blocks(doc, format),
            usize::from(doc.theme.is_some()),
            usize::from(doc.protection.is_some()),
            usize::from(doc.language.is_some()),
        )
    };
    if !marks_lost {
        return DocSaveLoss {
            word_features,
            word_blocks,
            doc_theme,
            doc_protection,
            doc_language,
            ..DocSaveLoss::default()
        };
    }
    let revisions = doc
        .blocks
        .iter()
        .filter_map(|block| match block {
            RichBlock::Paragraph(p) => Some(p.runs.iter().filter(|r| r.revision.is_some()).count()),
            _ => None,
        })
        .sum();
    let frame = &doc.page_frame;
    let first_page_frames = if matches!(format, DocumentFormat::Doc) {
        frame.first_header.len() + frame.first_footer.len()
    } else {
        0
    };
    let page_border_kept = format == DocumentFormat::Pdf;
    let pdf_background_loss = if page_border_kept && crate::pdf_laid::has_pictures(doc) {
        usize::from(doc.page_frame.page_color.is_some())
            + usize::from(doc.page_frame.page_image.is_some())
    } else {
        0
    };
    DocSaveLoss {
        comments: doc.validated_comments().len(),
        revisions,
        first_page_frames,
        word_features,
        word_blocks,
        doc_theme,
        doc_protection,
        doc_language,
        page_border_kept,
        pdf_background_loss,
    }
}
