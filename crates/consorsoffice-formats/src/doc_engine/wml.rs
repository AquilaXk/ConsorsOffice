//! Pure-Rust WordprocessingML (ECMA-376) typed model & parser backed by [`super::opc`]
//! (`quick-xml` + `ZipArchiveCodec`), with zero `docx4` crate dependencies.

use std::collections::BTreeMap;

use crate::ConsorsOfficeError;

use super::opc::{
    parse_xml_bytes, rels_path_for_part, source_dir_for_rels, OpcPackage, XmlElement, XmlNode,
};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Twip(pub i32);

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct HalfPt(pub i32);

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Line240(pub i32);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Justification {
    Start,
    Center,
    End,
    Both,
    Distribute,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LineRule {
    Auto,
    Exact,
    AtLeast,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VertAlignRun {
    Baseline,
    Superscript,
    Subscript,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TabStopKind {
    Left,
    Center,
    Right,
    Decimal,
    Bar,
    Clear,
    Num,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TabLeaderKind {
    None,
    Dot,
    Hyphen,
    Underscore,
    Heavy,
    MiddleDot,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TabStopSpec {
    pub kind: TabStopKind,
    pub leader: TabLeaderKind,
    pub pos: Twip,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ModelBorderEdge {
    pub val: String,
    pub sz_eighth_pt: u16,
    pub space_pt: u16,
    pub color_hex: Option<String>,
}

impl ModelBorderEdge {
    #[must_use]
    pub fn is_none_or_nil(&self) -> bool {
        matches!(self.val.as_str(), "none" | "nil" | "")
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ParagraphBorders {
    pub top: Option<ModelBorderEdge>,
    pub bottom: Option<ModelBorderEdge>,
    pub left: Option<ModelBorderEdge>,
    pub right: Option<ModelBorderEdge>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FrameProps {
    pub drop_cap: Option<String>,
    pub lines: Option<u8>,
    pub h_space: Option<Twip>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum SectionBreakKind {
    #[default]
    NextPage,
    Continuous,
    EvenPage,
    OddPage,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HeaderFooterSlot {
    Default,
    First,
    Even,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HeaderFooterRef {
    pub is_footer: bool,
    pub slot: HeaderFooterSlot,
    pub rel_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ColumnLayoutSpec {
    pub num_cols: usize,
    pub space: Twip,
    pub equal_width: bool,
    pub draw_separator: bool,
    pub custom_cols: Vec<(Twip, Twip)>,
}

impl Default for ColumnLayoutSpec {
    fn default() -> Self {
        Self {
            num_cols: 1,
            space: Twip(720),
            equal_width: true,
            draw_separator: false,
            custom_cols: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PageBorders {
    pub offset_from: String,
    pub top: Option<ModelBorderEdge>,
    pub bottom: Option<ModelBorderEdge>,
    pub left: Option<ModelBorderEdge>,
    pub right: Option<ModelBorderEdge>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct LineNumberSpec {
    pub start: u16,
    pub count_by: u16,
    pub distance: Option<Twip>,
    pub restart: String,
}

#[derive(Debug, Clone)]
pub struct SectPr {
    pub break_kind: SectionBreakKind,
    pub page_width: Twip,
    pub page_height: Twip,
    pub margin_top: Twip,
    pub margin_bottom: Twip,
    pub margin_left: Twip,
    pub margin_right: Twip,
    pub header_margin: Twip,
    pub footer_margin: Twip,
    pub title_pg: bool,
    pub header_footer_refs: Vec<HeaderFooterRef>,
    pub pg_borders: Option<PageBorders>,
    pub ln_num_type: Option<LineNumberSpec>,
    pub cols: ColumnLayoutSpec,
    pub raw: XmlElement,
}

impl Default for SectPr {
    fn default() -> Self {
        Self {
            break_kind: SectionBreakKind::NextPage,
            page_width: Twip(0),
            page_height: Twip(0),
            margin_top: Twip(1440),
            margin_bottom: Twip(1440),
            margin_left: Twip(1440),
            margin_right: Twip(1440),
            header_margin: Twip(720),
            footer_margin: Twip(720),
            title_pg: false,
            header_footer_refs: Vec::new(),
            pg_borders: None,
            ln_num_type: None,
            cols: ColumnLayoutSpec::default(),
            raw: XmlElement::default(),
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RunFonts {
    pub ascii: Option<String>,
    pub h_ansi: Option<String>,
    pub east_asia: Option<String>,
    pub cs: Option<String>,
    pub ascii_theme: Option<String>,
    pub h_ansi_theme: Option<String>,
    pub east_asia_theme: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct UnderlineSpec {
    pub val: String,
    pub color_hex: Option<String>,
}

impl UnderlineSpec {
    #[must_use]
    pub fn is_active(&self) -> bool {
        !self.val.is_empty() && !self.val.eq_ignore_ascii_case("none")
    }
}

#[derive(Debug, Clone, Default)]
pub struct RunProps {
    pub bold: Option<bool>,
    pub italic: Option<bool>,
    pub underline: Option<UnderlineSpec>,
    pub dstrike: Option<bool>,
    pub strike: Option<bool>,
    pub caps: Option<bool>,
    pub small_caps: Option<bool>,
    pub vanish: Option<bool>,
    pub size_hps: Option<HalfPt>,
    pub fonts: Option<RunFonts>,
    pub color_hex: Option<String>,
    pub highlight: Option<String>,
    pub shading_fill_hex: Option<String>,
    pub vert_align: Option<VertAlignRun>,
    pub char_spacing_twip: Option<Twip>,
    pub char_scale_pct: Option<u16>,
    pub residual_children: Vec<XmlElement>,
}

#[derive(Debug, Clone, Default)]
pub struct ParagraphProps {
    pub style_id: Option<String>,
    pub justification: Option<Justification>,
    pub outline_lvl: Option<u8>,
    pub num_id: Option<i32>,
    pub num_ilvl: Option<u8>,
    pub indent_left: Option<Twip>,
    pub indent_right: Option<Twip>,
    pub indent_first_line: Option<Twip>,
    pub indent_hanging: Option<Twip>,
    pub line_rule: Option<LineRule>,
    pub line_spacing_twip: Option<Twip>,
    pub line_spacing_auto: Option<Line240>,
    pub space_before: Option<Twip>,
    pub space_after: Option<Twip>,
    pub page_break_before: Option<bool>,
    pub keep_next: Option<bool>,
    pub keep_lines: Option<bool>,
    pub widow_control: Option<bool>,
    pub suppress_line_numbers: Option<bool>,
    pub borders: Option<ParagraphBorders>,
    pub shading_fill_hex: Option<String>,
    pub tabs: Vec<TabStopSpec>,
    pub frame_pr: Option<FrameProps>,
    pub sect_pr: Option<SectPr>,
    pub residual_children: Vec<XmlElement>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum StyleKind {
    #[default]
    Paragraph,
    Character,
    Table,
    Numbering,
    Linked,
}

#[derive(Debug, Clone, Default)]
pub struct StyleDef {
    pub style_id: String,
    pub kind: StyleKind,
    pub is_default: bool,
    pub based_on: Option<String>,
    pub p_pr: ParagraphProps,
    pub r_pr: RunProps,
}

#[derive(Debug, Clone, Default)]
pub struct ThemeFonts {
    pub major_latin: String,
    pub minor_latin: String,
    pub major_east_asia: String,
    pub minor_east_asia: String,
}

#[derive(Debug, Clone, Default)]
pub struct StyleSheet {
    pub doc_default_r: RunProps,
    pub doc_default_p: ParagraphProps,
    pub theme_fonts: ThemeFonts,
    pub styles: BTreeMap<String, StyleDef>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum NumFmt {
    #[default]
    Decimal,
    Bullet,
    None,
    LowerLetter,
    UpperLetter,
    LowerRoman,
    UpperRoman,
    KoreanGanada,
    KoreanChosung,
    Other,
}

#[derive(Debug, Clone, Default)]
pub struct NumLevelDef {
    pub num_fmt: NumFmt,
    pub lvl_text: String,
}

#[derive(Debug, Clone, Default)]
pub struct NumLevelOverride {
    pub level_def_override: Option<NumLevelDef>,
}

#[derive(Debug, Clone, Default)]
pub struct AbstractNumDef {
    pub levels: [Option<NumLevelDef>; 9],
}

#[derive(Debug, Clone, Default)]
pub struct NumInstance {
    pub abstract_num_id: i32,
    pub overrides: BTreeMap<u8, NumLevelOverride>,
}

#[derive(Debug, Clone, Default)]
pub struct NumberingSheet {
    pub abstract_nums: BTreeMap<i32, AbstractNumDef>,
    pub nums: BTreeMap<i32, NumInstance>,
}

#[derive(Debug, Clone, Default)]
pub struct DocumentSettings {
    pub even_and_odd_headers: bool,
    pub default_tab_stop: Twip,
    pub raw_root: XmlElement,
}

#[derive(Debug, Clone, Default)]
pub struct RevisionMeta {
    pub id: String,
    pub author: String,
    pub date: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct HyperlinkNode {
    pub r_id: Option<String>,
    pub anchor: Option<String>,
    pub children: Vec<InlineNode>,
}

#[derive(Debug, Clone, Default)]
pub struct SimpleFieldNode {
    pub instr: String,
    pub children: Vec<InlineNode>,
}

impl SimpleFieldNode {
    #[must_use]
    pub fn plain_text(&self) -> String {
        let mut out = String::new();
        for ch in &self.children {
            append_inline_plain_text(ch, &mut out);
        }
        out
    }
}

#[derive(Debug, Clone, Default)]
pub struct InlineSdt {
    pub sdt_pr: Option<XmlElement>,
    pub children: Vec<InlineNode>,
}

#[derive(Debug, Clone, Default)]
pub struct SmartTagNode {
    pub children: Vec<InlineNode>,
}

#[derive(Debug, Clone)]
pub enum RunItem {
    Text(String),
    DeletedText(String),
    Tab,
    Break(Option<String>),
    FootnoteReference { id: i64 },
    EndnoteReference { id: i64 },
    CommentReference { id: String },
    Opaque(XmlElement),
}

#[derive(Debug, Clone, Default)]
pub struct Run {
    pub props: Box<RunProps>,
    pub items: Vec<RunItem>,
}

#[derive(Debug, Clone)]
pub enum InlineNode {
    Run(Run),
    Inserted { meta: RevisionMeta, runs: Vec<Run> },
    Deleted { meta: RevisionMeta, runs: Vec<Run> },
    Hyperlink(HyperlinkNode),
    SimpleField(SimpleFieldNode),
    BookmarkStart { id: String, name: String },
    BookmarkEnd { id: String },
    CommentRangeStart { id: String },
    CommentRangeEnd { id: String },
    Sdt(InlineSdt),
    SmartTag(SmartTagNode),
    MovedFrom { runs: Vec<Run> },
    MovedTo { runs: Vec<Run> },
    Opaque(XmlElement),
}

#[derive(Debug, Clone, Default)]
pub struct Paragraph {
    pub props: Box<ParagraphProps>,
    pub inlines: Vec<InlineNode>,
}

impl Paragraph {
    #[must_use]
    pub fn plain_text(&self) -> String {
        let mut out = String::new();
        for inl in &self.inlines {
            append_inline_plain_text(inl, &mut out);
        }
        out
    }
}

fn append_run_plain_text(r: &Run, out: &mut String) {
    for it in &r.items {
        match it {
            RunItem::Text(t) => out.push_str(t),
            RunItem::Tab => out.push('\t'),
            RunItem::Break(kind) if !matches!(kind.as_deref(), Some("page" | "column")) => {
                out.push('\n');
            }
            _ => {}
        }
    }
}

fn append_inline_plain_text(inl: &InlineNode, out: &mut String) {
    match inl {
        InlineNode::Run(r) => append_run_plain_text(r, out),
        InlineNode::Inserted { runs, .. } | InlineNode::MovedTo { runs } => {
            for r in runs {
                append_run_plain_text(r, out);
            }
        }
        InlineNode::Hyperlink(h) => {
            for ch in &h.children {
                append_inline_plain_text(ch, out);
            }
        }
        InlineNode::SimpleField(sf) => {
            for ch in &sf.children {
                append_inline_plain_text(ch, out);
            }
        }
        InlineNode::Sdt(sdt) => {
            for ch in &sdt.children {
                append_inline_plain_text(ch, out);
            }
        }
        InlineNode::SmartTag(st) => {
            for ch in &st.children {
                append_inline_plain_text(ch, out);
            }
        }
        InlineNode::Deleted { .. }
        | InlineNode::MovedFrom { .. }
        | InlineNode::BookmarkStart { .. }
        | InlineNode::BookmarkEnd { .. }
        | InlineNode::CommentRangeStart { .. }
        | InlineNode::CommentRangeEnd { .. }
        | InlineNode::Opaque(_) => {}
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VMergeState {
    Restart,
    Continue,
}

#[derive(Debug, Clone, Default)]
pub struct TableCellBordersRaw {
    pub top: Option<ModelBorderEdge>,
    pub right: Option<ModelBorderEdge>,
    pub bottom: Option<ModelBorderEdge>,
    pub left: Option<ModelBorderEdge>,
}

#[derive(Debug, Clone, Default)]
pub struct TableCellProps {
    pub borders: TableCellBordersRaw,
}

#[derive(Debug, Clone, Default)]
pub struct TableCell {
    pub tc_pr: Option<XmlElement>,
    pub grid_span: u32,
    pub v_merge: Option<VMergeState>,
    pub shading_fill_hex: Option<String>,
    pub blocks: Vec<Block>,
}

impl TableCell {
    #[must_use]
    pub fn extract_props(&self) -> TableCellProps {
        let mut props = TableCellProps::default();
        if let Some(ref pr) = self.tc_pr {
            if let Some(tc_borders) = pr.child_elements().find(|c| c.local_name() == "tcBorders") {
                for side in tc_borders.child_elements() {
                    let edge = parse_border_edge(side);
                    match side.local_name() {
                        "top" => props.borders.top = Some(edge),
                        "right" | "end" => props.borders.right = Some(edge),
                        "bottom" => props.borders.bottom = Some(edge),
                        "left" | "start" => props.borders.left = Some(edge),
                        _ => {}
                    }
                }
            }
        }
        props
    }
}

#[derive(Debug, Clone, Default)]
pub struct TableRow {
    pub is_header: bool,
    pub cells: Vec<TableCell>,
}

#[derive(Debug, Clone, Default)]
pub struct Table {
    pub tbl_pr: Option<XmlElement>,
    pub tbl_grid: Vec<Twip>,
    pub rows: Vec<TableRow>,
}

#[derive(Debug, Clone, Default)]
pub struct BlockSdt {
    pub sdt_pr: Option<XmlElement>,
    pub blocks: Vec<Block>,
}

#[derive(Debug, Clone)]
pub enum Block {
    Paragraph(Paragraph),
    Table(Table),
    Sdt(BlockSdt),
    Opaque(XmlElement),
}

#[derive(Debug, Clone, Default)]
pub struct Body {
    pub blocks: Vec<Block>,
    pub final_sect_pr: Option<SectPr>,
}

#[derive(Debug, Clone, Default)]
pub struct WordDocument {
    pub root_qname: String,
    pub pre_body_elements: Vec<XmlElement>,
    pub body: Body,
}

#[derive(Debug, Clone, Default)]
pub struct HeaderFooterStory {
    pub blocks: Vec<Block>,
}

#[derive(Debug, Clone, Default)]
pub struct NoteEntry {
    pub id: i64,
    pub blocks: Vec<Block>,
}

#[derive(Debug, Clone, Default)]
pub struct NotesStory {
    pub notes: BTreeMap<i64, NoteEntry>,
}

#[derive(Debug, Clone, Default)]
pub struct CommentEntry {
    pub id: String,
    pub author: String,
    pub date: Option<String>,
    pub blocks: Vec<Block>,
}

#[derive(Debug, Clone, Default)]
pub struct CommentsStory {
    pub comments: BTreeMap<String, CommentEntry>,
}

#[derive(Debug, Clone)]
pub struct DocxWarning {
    pub detail: String,
}

/// Parsed WordprocessingML package produced by [`super::open_docx_checked`].
#[derive(Debug, Clone)]
pub struct Docx {
    pub package: OpcPackage,
    pub document: WordDocument,
    pub styles: StyleSheet,
    pub numbering: Option<NumberingSheet>,
    pub settings: DocumentSettings,
    pub headers: BTreeMap<String, HeaderFooterStory>,
    pub footers: BTreeMap<String, HeaderFooterStory>,
    pub footnotes: Option<NotesStory>,
    pub endnotes: Option<NotesStory>,
    pub comments: Option<CommentsStory>,
    pub warnings: Vec<DocxWarning>,
}

impl Docx {
    /// Opens and parses a `.docx`/`.dotx` byte buffer under PD-262 Fail-Closed budgets.
    pub fn open_bytes(bytes: &[u8]) -> Result<Self, ConsorsOfficeError> {
        let package = OpcPackage::open(bytes)?;
        let warnings: Vec<DocxWarning> = package
            .warnings
            .iter()
            .cloned()
            .map(|detail| DocxWarning { detail })
            .collect();

        let main_part = package.main_document_part_name();
        let main_bytes = package.part_bytes(&main_part).ok_or_else(|| {
            ConsorsOfficeError::CorruptedContainer(
                "DOCX 컨테이너에 본문 파트(word/document.xml)가 없습니다.".to_string(),
            )
        })?;
        let main_doc = parse_xml_bytes(main_bytes)?;
        let root_qname = main_doc.root.qname.clone();
        if root_qname != "w:document"
            && !root_qname.ends_with(":document")
            && root_qname != "document"
        {
            return Err(ConsorsOfficeError::CorruptedContainer(
                "DOCX 본문 파트가 올바른 WordprocessingML 문서가 아닙니다.".to_string(),
            ));
        }

        let mut pre_body_elements = Vec::new();
        let mut body = Body::default();
        let mut saw_body = false;
        for child in main_doc.root.child_elements() {
            if child.local_name() == "body" {
                saw_body = true;
                body = parse_body(child);
            } else if !saw_body {
                pre_body_elements.push(child.clone());
            }
        }
        let document = WordDocument {
            root_qname,
            pre_body_elements,
            body,
        };

        let rels_key = rels_path_for_part(&main_part);
        let base_dir = source_dir_for_rels(&rels_key);

        let theme_fonts = package
            .part_bytes("word/theme/theme1.xml")
            .and_then(|b| parse_xml_bytes(b).ok())
            .map(|d| parse_theme_fonts(&d.root))
            .unwrap_or_default();

        let mut styles =
            resolve_rel_part(&package, &rels_key, &base_dir, "/styles", "word/styles.xml")
                .and_then(|b| parse_xml_bytes(b).ok())
                .map(|d| parse_styles(&d.root))
                .unwrap_or_default();
        styles.theme_fonts = theme_fonts;

        let numbering = resolve_rel_part(
            &package,
            &rels_key,
            &base_dir,
            "/numbering",
            "word/numbering.xml",
        )
        .and_then(|b| parse_xml_bytes(b).ok())
        .map(|d| parse_numbering(&d.root));

        let settings = resolve_rel_part(
            &package,
            &rels_key,
            &base_dir,
            "/settings",
            "word/settings.xml",
        )
        .and_then(|b| parse_xml_bytes(b).ok())
        .map(|d| parse_settings(d.root))
        .unwrap_or_default();

        let footnotes = resolve_rel_part(
            &package,
            &rels_key,
            &base_dir,
            "/footnotes",
            "word/footnotes.xml",
        )
        .and_then(|b| parse_xml_bytes(b).ok())
        .map(|d| parse_notes(&d.root, "footnote"));

        let endnotes = resolve_rel_part(
            &package,
            &rels_key,
            &base_dir,
            "/endnotes",
            "word/endnotes.xml",
        )
        .and_then(|b| parse_xml_bytes(b).ok())
        .map(|d| parse_notes(&d.root, "endnote"));

        let comments = resolve_rel_part(
            &package,
            &rels_key,
            &base_dir,
            "/comments",
            "word/comments.xml",
        )
        .and_then(|b| parse_xml_bytes(b).ok())
        .map(|d| parse_comments(&d.root));

        let mut headers = BTreeMap::new();
        let mut footers = BTreeMap::new();
        if let Some(store) = package.rels.get(&rels_key) {
            for (rid, rel) in &store.by_id {
                if rel.is_external {
                    continue;
                }
                let lower_ty = rel.rel_type.to_ascii_lowercase();
                let is_header = lower_ty.ends_with("/header");
                let is_footer = lower_ty.ends_with("/footer");
                if !is_header && !is_footer {
                    continue;
                }
                let Some(resolved) = store.resolve_target_for_id(&base_dir, &rid.0) else {
                    continue;
                };
                let Some(part_bytes) = package.part_bytes(&resolved) else {
                    continue;
                };
                let Ok(xml_doc) = parse_xml_bytes(part_bytes) else {
                    continue;
                };
                let blocks = parse_blocks(xml_doc.root.child_elements());
                let story = HeaderFooterStory { blocks };
                if is_header {
                    headers.insert(rid.0.clone(), story);
                } else {
                    footers.insert(rid.0.clone(), story);
                }
            }
        }

        Ok(Self {
            package,
            document,
            styles,
            numbering,
            settings,
            headers,
            footers,
            footnotes,
            endnotes,
            comments,
            warnings,
        })
    }

    /// Concatenates plain text of all body paragraphs and table cells separated by newlines.
    #[must_use]
    pub fn plain_text(&self) -> String {
        let mut lines = Vec::new();
        collect_blocks_plain_text(&self.document.body.blocks, &mut lines);
        lines.join("\n")
    }
}

fn collect_blocks_plain_text(blocks: &[Block], out: &mut Vec<String>) {
    for blk in blocks {
        match blk {
            Block::Paragraph(p) => {
                let t = p.plain_text();
                if !t.is_empty() {
                    out.push(t);
                }
            }
            Block::Table(tbl) => {
                for row in &tbl.rows {
                    for cell in &row.cells {
                        collect_blocks_plain_text(&cell.blocks, out);
                    }
                }
            }
            Block::Sdt(sdt) => collect_blocks_plain_text(&sdt.blocks, out),
            Block::Opaque(_) => {}
        }
    }
}

fn resolve_rel_part<'a>(
    pkg: &'a OpcPackage,
    rels_key: &str,
    base_dir: &str,
    suffix: &str,
    default_path: &str,
) -> Option<&'a [u8]> {
    if let Some(store) = pkg.rels.get(rels_key) {
        for (rid, rel) in &store.by_id {
            if !rel.is_external && rel.rel_type.to_ascii_lowercase().ends_with(suffix) {
                if let Some(resolved) = store.resolve_target_for_id(base_dir, &rid.0) {
                    if let Some(bytes) = pkg.part_bytes(&resolved) {
                        return Some(bytes);
                    }
                }
            }
        }
    }
    pkg.part_bytes(default_path)
}

fn attr_bool_on_off(el: &XmlElement) -> bool {
    el.attr("w:val")
        .or_else(|| el.attr("val"))
        .is_none_or(|v| !matches!(v.trim(), "0" | "false" | "off"))
}

fn attr_i32(el: &XmlElement, key: &str) -> Option<i32> {
    el.attr(key).and_then(|s| s.trim().parse::<i32>().ok())
}

fn attr_i32_saturating(el: &XmlElement, key: &str) -> Option<i32> {
    el.attr(key).and_then(|s| {
        s.trim()
            .parse::<i128>()
            .ok()
            .map(|v| v.clamp(i128::from(i32::MIN), i128::from(i32::MAX)) as i32)
    })
}

fn attr_u16(el: &XmlElement, key: &str) -> Option<u16> {
    el.attr(key).and_then(|s| s.trim().parse::<u16>().ok())
}

fn attr_u8(el: &XmlElement, key: &str) -> Option<u8> {
    el.attr(key).and_then(|s| s.trim().parse::<u8>().ok())
}

fn parse_border_edge(el: &XmlElement) -> ModelBorderEdge {
    let val = el.attr("w:val").unwrap_or("none").trim().to_string();
    let sz_eighth_pt = attr_u16(el, "w:sz").unwrap_or(0);
    let space_pt = attr_u16(el, "w:space").unwrap_or(0);
    let color_hex = el
        .attr("w:color")
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("auto"))
        .map(ToString::to_string);
    ModelBorderEdge {
        val,
        sz_eighth_pt,
        space_pt,
        color_hex,
    }
}

fn parse_para_borders(el: &XmlElement) -> ParagraphBorders {
    let mut b = ParagraphBorders::default();
    for side in el.child_elements() {
        let edge = parse_border_edge(side);
        match side.local_name() {
            "top" => b.top = Some(edge),
            "bottom" => b.bottom = Some(edge),
            "left" | "start" => b.left = Some(edge),
            "right" | "end" => b.right = Some(edge),
            _ => {}
        }
    }
    b
}

/// Parses `<w:rPr>` into [`RunProps`], preserving unrecognized children in `residual_children`.
#[must_use]
pub fn parse_r_pr(el: &XmlElement) -> RunProps {
    let mut rp = RunProps::default();
    for ch in el.child_elements() {
        match ch.local_name() {
            "b" => rp.bold = Some(attr_bool_on_off(ch)),
            "i" => rp.italic = Some(attr_bool_on_off(ch)),
            "u" => {
                let val = ch.attr("w:val").unwrap_or("single").trim().to_string();
                let color_hex = ch
                    .attr("w:color")
                    .map(str::trim)
                    .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("auto"))
                    .map(ToString::to_string);
                rp.underline = Some(UnderlineSpec { val, color_hex });
            }
            "dstrike" => rp.dstrike = Some(attr_bool_on_off(ch)),
            "strike" => rp.strike = Some(attr_bool_on_off(ch)),
            "caps" => rp.caps = Some(attr_bool_on_off(ch)),
            "smallCaps" => rp.small_caps = Some(attr_bool_on_off(ch)),
            "vanish" => rp.vanish = Some(attr_bool_on_off(ch)),
            "sz" => {
                if let Some(v) = attr_i32(ch, "w:val") {
                    rp.size_hps = Some(HalfPt(v));
                }
            }
            "rFonts" => {
                rp.fonts = Some(RunFonts {
                    ascii: ch.attr("w:ascii").map(ToString::to_string),
                    h_ansi: ch.attr("w:hAnsi").map(ToString::to_string),
                    east_asia: ch.attr("w:eastAsia").map(ToString::to_string),
                    cs: ch.attr("w:cs").map(ToString::to_string),
                    ascii_theme: ch.attr("w:asciiTheme").map(ToString::to_string),
                    h_ansi_theme: ch.attr("w:hAnsiTheme").map(ToString::to_string),
                    east_asia_theme: ch.attr("w:eastAsiaTheme").map(ToString::to_string),
                });
            }
            "color" => {
                if let Some(v) = ch.attr("w:val").map(str::trim) {
                    if !v.is_empty() && !v.eq_ignore_ascii_case("auto") {
                        rp.color_hex = Some(v.to_string());
                    }
                }
            }
            "highlight" => {
                if let Some(v) = ch.attr("w:val").map(str::trim) {
                    if !v.is_empty() && !v.eq_ignore_ascii_case("none") {
                        rp.highlight = Some(v.to_string());
                    }
                }
            }
            "shd" => {
                if let Some(fill) = ch.attr("w:fill").map(str::trim) {
                    if !fill.is_empty() && !fill.eq_ignore_ascii_case("auto") {
                        rp.shading_fill_hex = Some(fill.to_string());
                    }
                }
            }
            "vertAlign" => {
                rp.vert_align = match ch.attr("w:val").map(str::trim) {
                    Some("superscript") => Some(VertAlignRun::Superscript),
                    Some("subscript") => Some(VertAlignRun::Subscript),
                    Some("baseline") => Some(VertAlignRun::Baseline),
                    _ => None,
                };
            }
            "spacing" => {
                if let Some(v) = attr_i32(ch, "w:val") {
                    rp.char_spacing_twip = Some(Twip(v));
                }
            }
            "w" => {
                if let Some(v) = attr_u16(ch, "w:val") {
                    rp.char_scale_pct = Some(v);
                }
            }
            _ => {
                rp.residual_children.push(ch.clone());
            }
        }
    }
    rp
}

fn parse_p_pr(el: &XmlElement) -> ParagraphProps {
    let mut pp = ParagraphProps::default();
    for ch in el.child_elements() {
        match ch.local_name() {
            "pStyle" => {
                pp.style_id = ch
                    .attr("w:val")
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string);
            }
            "jc" => {
                pp.justification = match ch.attr("w:val").map(str::trim) {
                    Some("left" | "start") => Some(Justification::Start),
                    Some("center") => Some(Justification::Center),
                    Some("right" | "end") => Some(Justification::End),
                    Some("both" | "justify") => Some(Justification::Both),
                    Some("distribute") => Some(Justification::Distribute),
                    _ => None,
                };
            }
            "outlineLvl" => {
                pp.outline_lvl = attr_u8(ch, "w:val");
            }
            "numPr" => {
                for nch in ch.child_elements() {
                    match nch.local_name() {
                        "numId" => pp.num_id = attr_i32(nch, "w:val"),
                        "ilvl" => pp.num_ilvl = attr_u8(nch, "w:val"),
                        _ => {}
                    }
                }
            }
            "ind" => {
                if let Some(v) = attr_i32(ch, "w:left").or_else(|| attr_i32(ch, "w:start")) {
                    pp.indent_left = Some(Twip(v));
                }
                if let Some(v) = attr_i32(ch, "w:right").or_else(|| attr_i32(ch, "w:end")) {
                    pp.indent_right = Some(Twip(v));
                }
                if let Some(v) = attr_i32(ch, "w:firstLine") {
                    pp.indent_first_line = Some(Twip(v));
                }
                if let Some(v) = attr_i32(ch, "w:hanging") {
                    pp.indent_hanging = Some(Twip(v));
                }
            }
            "spacing" => {
                if let Some(v) = attr_i32(ch, "w:before") {
                    pp.space_before = Some(Twip(v));
                }
                if let Some(v) = attr_i32(ch, "w:after") {
                    pp.space_after = Some(Twip(v));
                }
                let rule = match ch.attr("w:lineRule").map(str::trim) {
                    Some("exact") => Some(LineRule::Exact),
                    Some("atLeast") => Some(LineRule::AtLeast),
                    Some("auto") => Some(LineRule::Auto),
                    _ => None,
                };
                pp.line_rule = rule;
                if let Some(line) = attr_i32(ch, "w:line") {
                    match rule {
                        Some(LineRule::Exact | LineRule::AtLeast) => {
                            pp.line_spacing_twip = Some(Twip(line));
                        }
                        Some(LineRule::Auto) | None => {
                            pp.line_spacing_auto = Some(Line240(line));
                        }
                    }
                }
            }
            "pageBreakBefore" => pp.page_break_before = Some(attr_bool_on_off(ch)),
            "keepNext" => pp.keep_next = Some(attr_bool_on_off(ch)),
            "keepLines" => pp.keep_lines = Some(attr_bool_on_off(ch)),
            "widowControl" => pp.widow_control = Some(attr_bool_on_off(ch)),
            "suppressLineNumbers" => pp.suppress_line_numbers = Some(attr_bool_on_off(ch)),
            "pBdr" => {
                pp.borders = Some(parse_para_borders(ch));
                pp.residual_children.push(ch.clone());
            }
            "shd" => {
                if let Some(fill) = ch.attr("w:fill").map(str::trim) {
                    if !fill.is_empty() && !fill.eq_ignore_ascii_case("auto") {
                        pp.shading_fill_hex = Some(fill.to_string());
                    }
                }
            }
            "tabs" => {
                for tab in ch.child_elements() {
                    if tab.local_name() != "tab" {
                        continue;
                    }
                    let kind = match tab.attr("w:val").map(str::trim) {
                        Some("left" | "start") => TabStopKind::Left,
                        Some("center") => TabStopKind::Center,
                        Some("right" | "end") => TabStopKind::Right,
                        Some("decimal") => TabStopKind::Decimal,
                        Some("bar") => TabStopKind::Bar,
                        Some("clear") => TabStopKind::Clear,
                        Some("num") => TabStopKind::Num,
                        _ => continue,
                    };
                    let leader = match tab.attr("w:leader").map(str::trim) {
                        Some("dot") => TabLeaderKind::Dot,
                        Some("hyphen") => TabLeaderKind::Hyphen,
                        Some("underscore") => TabLeaderKind::Underscore,
                        Some("heavy") => TabLeaderKind::Heavy,
                        Some("middleDot") => TabLeaderKind::MiddleDot,
                        _ => TabLeaderKind::None,
                    };
                    let pos = Twip(attr_i32(tab, "w:pos").unwrap_or(0));
                    pp.tabs.push(TabStopSpec { kind, leader, pos });
                }
            }
            "framePr" => {
                pp.frame_pr = Some(FrameProps {
                    drop_cap: ch.attr("w:dropCap").map(ToString::to_string),
                    lines: attr_u8(ch, "w:lines"),
                    h_space: attr_i32(ch, "w:hSpace").map(Twip),
                });
            }
            "sectPr" => {
                pp.sect_pr = Some(parse_sect_pr_el(ch));
            }
            _ => {
                pp.residual_children.push(ch.clone());
            }
        }
    }
    pp
}

fn parse_sect_pr_el(el: &XmlElement) -> SectPr {
    let mut sp = SectPr {
        raw: el.clone(),
        ..SectPr::default()
    };
    for ch in el.child_elements() {
        match ch.local_name() {
            "type" => {
                sp.break_kind = match ch.attr("w:val").map(str::trim) {
                    Some("continuous") => SectionBreakKind::Continuous,
                    Some("evenPage") => SectionBreakKind::EvenPage,
                    Some("oddPage") => SectionBreakKind::OddPage,
                    _ => SectionBreakKind::NextPage,
                };
            }
            "pgSz" => {
                if let Some(w) = attr_i32(ch, "w:w") {
                    sp.page_width = Twip(w);
                }
                if let Some(h) = attr_i32(ch, "w:h") {
                    sp.page_height = Twip(h);
                }
            }
            "pgMar" => {
                if let Some(v) = attr_i32(ch, "w:top") {
                    sp.margin_top = Twip(v);
                }
                if let Some(v) = attr_i32(ch, "w:bottom") {
                    sp.margin_bottom = Twip(v);
                }
                if let Some(v) = attr_i32(ch, "w:left") {
                    sp.margin_left = Twip(v);
                }
                if let Some(v) = attr_i32(ch, "w:right") {
                    sp.margin_right = Twip(v);
                }
                if let Some(v) = attr_i32(ch, "w:header") {
                    sp.header_margin = Twip(v);
                }
                if let Some(v) = attr_i32(ch, "w:footer") {
                    sp.footer_margin = Twip(v);
                }
            }
            "titlePg" => {
                sp.title_pg = attr_bool_on_off(ch);
            }
            "headerReference" | "footerReference" => {
                if let Some(rel_id) = ch.attr("r:id").or_else(|| ch.attr("id")) {
                    let slot = match ch.attr("w:type").map(str::trim) {
                        Some("first") => HeaderFooterSlot::First,
                        Some("even") => HeaderFooterSlot::Even,
                        _ => HeaderFooterSlot::Default,
                    };
                    sp.header_footer_refs.push(HeaderFooterRef {
                        is_footer: ch.local_name() == "footerReference",
                        slot,
                        rel_id: rel_id.to_string(),
                    });
                }
            }
            "pgBorders" => {
                let mut pb = PageBorders {
                    offset_from: ch.attr("w:offsetFrom").unwrap_or("text").trim().to_string(),
                    ..PageBorders::default()
                };
                for side in ch.child_elements() {
                    let edge = parse_border_edge(side);
                    match side.local_name() {
                        "top" => pb.top = Some(edge),
                        "bottom" => pb.bottom = Some(edge),
                        "left" | "start" => pb.left = Some(edge),
                        "right" | "end" => pb.right = Some(edge),
                        _ => {}
                    }
                }
                sp.pg_borders = Some(pb);
            }
            "lnNumType" => {
                let start = attr_u16(ch, "w:start").unwrap_or(0);
                let count_by = attr_u16(ch, "w:countBy").unwrap_or(1);
                let distance = attr_i32(ch, "w:distance").map(Twip);
                let restart = ch.attr("w:restart").unwrap_or("newPage").trim().to_string();
                sp.ln_num_type = Some(LineNumberSpec {
                    start,
                    count_by,
                    distance,
                    restart,
                });
            }
            "cols" => {
                let mut cols = ColumnLayoutSpec::default();
                if let Some(n) = ch
                    .attr("w:num")
                    .and_then(|s| s.trim().parse::<usize>().ok())
                {
                    cols.num_cols = n;
                }
                if let Some(space) = attr_i32(ch, "w:space") {
                    cols.space = Twip(space);
                }
                if let Some(eq) = ch.attr("w:equalWidth") {
                    cols.equal_width = !matches!(eq.trim(), "0" | "false" | "off");
                }
                if let Some(sep) = ch.attr("w:sep") {
                    cols.draw_separator = !matches!(sep.trim(), "0" | "false" | "off");
                }
                for col_el in ch.child_elements() {
                    if col_el.local_name() == "col" {
                        let w = Twip(attr_i32_saturating(col_el, "w:w").unwrap_or(0));
                        let s = Twip(attr_i32_saturating(col_el, "w:space").unwrap_or(0));
                        cols.custom_cols.push((w, s));
                    }
                }
                if cols.num_cols <= 1 && cols.custom_cols.len() > 1 {
                    cols.num_cols = cols.custom_cols.len();
                }
                sp.cols = cols;
            }
            _ => {}
        }
    }
    sp
}

fn parse_body(body_el: &XmlElement) -> Body {
    let mut blocks = Vec::new();
    let mut final_sect_pr = None;
    for ch in body_el.child_elements() {
        if ch.local_name() == "sectPr" {
            final_sect_pr = Some(parse_sect_pr_el(ch));
        } else {
            blocks.push(parse_block(ch));
        }
    }
    Body {
        blocks,
        final_sect_pr,
    }
}

fn parse_blocks<'a>(elems: impl Iterator<Item = &'a XmlElement>) -> Vec<Block> {
    elems.map(parse_block).collect()
}

fn parse_block(el: &XmlElement) -> Block {
    match el.local_name() {
        "p" => Block::Paragraph(parse_paragraph(el)),
        "tbl" => Block::Table(parse_table(el)),
        "sdt" => {
            let sdt_pr = el
                .child_elements()
                .find(|c| c.local_name() == "sdtPr")
                .cloned();
            let blocks = el
                .child_elements()
                .find(|c| c.local_name() == "sdtContent")
                .map(|sc| parse_blocks(sc.child_elements()))
                .unwrap_or_default();
            Block::Sdt(BlockSdt { sdt_pr, blocks })
        }
        _ => Block::Opaque(el.clone()),
    }
}

fn parse_paragraph(p_el: &XmlElement) -> Paragraph {
    let mut props = ParagraphProps::default();
    let mut inlines = Vec::new();
    for ch in p_el.child_elements() {
        if ch.local_name() == "pPr" {
            props = parse_p_pr(ch);
        } else {
            inlines.push(parse_inline(ch));
        }
    }
    Paragraph {
        props: Box::new(props),
        inlines,
    }
}

fn parse_revision_meta(el: &XmlElement) -> RevisionMeta {
    RevisionMeta {
        id: el.attr("w:id").unwrap_or("0").to_string(),
        author: el.attr("w:author").unwrap_or("").to_string(),
        date: el.attr("w:date").map(ToString::to_string),
    }
}

fn collect_runs_recursive(el: &XmlElement, out: &mut Vec<Run>) {
    for ch in el.child_elements() {
        match ch.local_name() {
            "r" => out.push(parse_run(ch)),
            "hyperlink" | "fldSimple" | "smartTag" | "sdtContent" => {
                collect_runs_recursive(ch, out);
            }
            "sdt" => {
                if let Some(sc) = ch.child_elements().find(|c| c.local_name() == "sdtContent") {
                    collect_runs_recursive(sc, out);
                }
            }
            _ => {}
        }
    }
}

fn parse_inline(el: &XmlElement) -> InlineNode {
    match el.local_name() {
        "r" => InlineNode::Run(parse_run(el)),
        "ins" => {
            let mut runs = Vec::new();
            collect_runs_recursive(el, &mut runs);
            InlineNode::Inserted {
                meta: parse_revision_meta(el),
                runs,
            }
        }
        "del" => {
            let mut runs = Vec::new();
            collect_runs_recursive(el, &mut runs);
            InlineNode::Deleted {
                meta: parse_revision_meta(el),
                runs,
            }
        }
        "hyperlink" => InlineNode::Hyperlink(HyperlinkNode {
            r_id: el.attr("r:id").map(ToString::to_string),
            anchor: el.attr("w:anchor").map(ToString::to_string),
            children: el.child_elements().map(parse_inline).collect(),
        }),
        "fldSimple" => InlineNode::SimpleField(SimpleFieldNode {
            instr: el.attr("w:instr").unwrap_or("").to_string(),
            children: el.child_elements().map(parse_inline).collect(),
        }),
        "bookmarkStart" => InlineNode::BookmarkStart {
            id: el.attr("w:id").unwrap_or("").to_string(),
            name: el.attr("w:name").unwrap_or("").to_string(),
        },
        "bookmarkEnd" => InlineNode::BookmarkEnd {
            id: el.attr("w:id").unwrap_or("").to_string(),
        },
        "commentRangeStart" => InlineNode::CommentRangeStart {
            id: el.attr("w:id").unwrap_or("").to_string(),
        },
        "commentRangeEnd" => InlineNode::CommentRangeEnd {
            id: el.attr("w:id").unwrap_or("").to_string(),
        },
        "sdt" => {
            let sdt_pr = el
                .child_elements()
                .find(|c| c.local_name() == "sdtPr")
                .cloned();
            let children = el
                .child_elements()
                .find(|c| c.local_name() == "sdtContent")
                .map(|sc| sc.child_elements().map(parse_inline).collect())
                .unwrap_or_default();
            InlineNode::Sdt(InlineSdt { sdt_pr, children })
        }
        "smartTag" => InlineNode::SmartTag(SmartTagNode {
            children: el.child_elements().map(parse_inline).collect(),
        }),
        "moveFrom" => {
            let mut runs = Vec::new();
            collect_runs_recursive(el, &mut runs);
            InlineNode::MovedFrom { runs }
        }
        "moveTo" => {
            let mut runs = Vec::new();
            collect_runs_recursive(el, &mut runs);
            InlineNode::MovedTo { runs }
        }
        _ => InlineNode::Opaque(el.clone()),
    }
}

fn parse_run(r_el: &XmlElement) -> Run {
    let mut props = RunProps::default();
    let mut items = Vec::new();
    for ch in r_el.child_elements() {
        match ch.local_name() {
            "rPr" => props = parse_r_pr(ch),
            "t" => {
                let s = ch.text_concat();
                if !s.is_empty() {
                    items.push(RunItem::Text(s));
                }
            }
            "delText" => {
                let s = ch.text_concat();
                if !s.is_empty() {
                    items.push(RunItem::DeletedText(s));
                }
            }
            "tab" => items.push(RunItem::Tab),
            "cr" => items.push(RunItem::Break(None)),
            "br" => {
                if ch.attr("w:clear").is_some() {
                    items.push(RunItem::Opaque(ch.clone()));
                } else {
                    items.push(RunItem::Break(ch.attr("w:type").map(ToString::to_string)));
                }
            }
            "footnoteReference" => {
                let id = ch
                    .attr("w:id")
                    .and_then(|s| s.trim().parse::<i64>().ok())
                    .unwrap_or(0);
                items.push(RunItem::FootnoteReference { id });
            }
            "endnoteReference" => {
                let id = ch
                    .attr("w:id")
                    .and_then(|s| s.trim().parse::<i64>().ok())
                    .unwrap_or(0);
                items.push(RunItem::EndnoteReference { id });
            }
            "commentReference" => {
                let id = ch.attr("w:id").unwrap_or("").to_string();
                items.push(RunItem::CommentReference { id });
            }
            _ => items.push(RunItem::Opaque(ch.clone())),
        }
    }
    Run {
        props: Box::new(props),
        items,
    }
}

fn parse_table(tbl_el: &XmlElement) -> Table {
    let mut tbl = Table::default();
    for ch in tbl_el.child_elements() {
        match ch.local_name() {
            "tblPr" => tbl.tbl_pr = Some(ch.clone()),
            "tblGrid" => {
                for col in ch.child_elements() {
                    if col.local_name() == "gridCol" {
                        if let Some(w) = attr_i32(col, "w:w") {
                            tbl.tbl_grid.push(Twip(w));
                        }
                    }
                }
            }
            "tr" => tbl.rows.push(parse_table_row(ch)),
            "sdt" => {
                if let Some(sc) = ch.child_elements().find(|c| c.local_name() == "sdtContent") {
                    for inner in sc.child_elements() {
                        if inner.local_name() == "tr" {
                            tbl.rows.push(parse_table_row(inner));
                        }
                    }
                }
            }
            _ => {}
        }
    }
    tbl
}

fn parse_table_row(tr_el: &XmlElement) -> TableRow {
    let mut row = TableRow::default();
    for ch in tr_el.child_elements() {
        match ch.local_name() {
            "trPr" => {
                row.is_header = ch
                    .child_elements()
                    .any(|c| c.local_name() == "tblHeader" && attr_bool_on_off(c));
            }
            "tc" => row.cells.push(parse_table_cell(ch)),
            "sdt" => {
                if let Some(sc) = ch.child_elements().find(|c| c.local_name() == "sdtContent") {
                    for inner in sc.child_elements() {
                        if inner.local_name() == "tc" {
                            row.cells.push(parse_table_cell(inner));
                        }
                    }
                }
            }
            _ => {}
        }
    }
    row
}

fn parse_table_cell(tc_el: &XmlElement) -> TableCell {
    let mut cell = TableCell {
        grid_span: 1,
        ..TableCell::default()
    };
    for ch in tc_el.child_elements() {
        if ch.local_name() == "tcPr" {
            cell.tc_pr = Some(ch.clone());
            for pr in ch.child_elements() {
                match pr.local_name() {
                    "gridSpan" => {
                        if let Some(v) = pr.attr("w:val").and_then(|s| s.trim().parse::<u32>().ok())
                        {
                            cell.grid_span = v.max(1);
                        }
                    }
                    "vMerge" => {
                        cell.v_merge = match pr.attr("w:val").map(str::trim) {
                            Some("restart") => Some(VMergeState::Restart),
                            _ => Some(VMergeState::Continue),
                        };
                    }
                    "shd" => {
                        if let Some(fill) = pr.attr("w:fill").map(str::trim) {
                            if !fill.is_empty() && !fill.eq_ignore_ascii_case("auto") {
                                cell.shading_fill_hex = Some(fill.to_string());
                            }
                        }
                    }
                    _ => {}
                }
            }
        } else {
            cell.blocks.push(parse_block(ch));
        }
    }
    cell
}

fn parse_theme_fonts(root: &XmlElement) -> ThemeFonts {
    let mut tf = ThemeFonts::default();
    fn visit(el: &XmlElement, tf: &mut ThemeFonts) {
        match el.local_name() {
            "majorFont" => {
                for ch in el.child_elements() {
                    if ch.local_name() == "latin" {
                        if let Some(f) = ch.attr("typeface") {
                            tf.major_latin = f.to_string();
                        }
                    } else if ch.local_name() == "ea" {
                        if let Some(f) = ch.attr("typeface") {
                            if !f.is_empty() {
                                tf.major_east_asia = f.to_string();
                            }
                        }
                    } else if ch.local_name() == "font"
                        && ch.attr("script") == Some("Hang")
                        && tf.major_east_asia.is_empty()
                    {
                        if let Some(f) = ch.attr("typeface") {
                            tf.major_east_asia = f.to_string();
                        }
                    }
                }
            }
            "minorFont" => {
                for ch in el.child_elements() {
                    if ch.local_name() == "latin" {
                        if let Some(f) = ch.attr("typeface") {
                            tf.minor_latin = f.to_string();
                        }
                    } else if ch.local_name() == "ea" {
                        if let Some(f) = ch.attr("typeface") {
                            if !f.is_empty() {
                                tf.minor_east_asia = f.to_string();
                            }
                        }
                    } else if ch.local_name() == "font"
                        && ch.attr("script") == Some("Hang")
                        && tf.minor_east_asia.is_empty()
                    {
                        if let Some(f) = ch.attr("typeface") {
                            tf.minor_east_asia = f.to_string();
                        }
                    }
                }
            }
            _ => {
                for ch in el.child_elements() {
                    visit(ch, tf);
                }
            }
        }
    }
    visit(root, &mut tf);
    tf
}

fn parse_styles(root: &XmlElement) -> StyleSheet {
    let mut sheet = StyleSheet::default();
    for ch in root.child_elements() {
        match ch.local_name() {
            "docDefaults" => {
                for dc in ch.child_elements() {
                    match dc.local_name() {
                        "rPrDefault" => {
                            if let Some(rpr) = dc.child_elements().find(|c| c.local_name() == "rPr")
                            {
                                sheet.doc_default_r = parse_r_pr(rpr);
                            }
                        }
                        "pPrDefault" => {
                            if let Some(ppr) = dc.child_elements().find(|c| c.local_name() == "pPr")
                            {
                                sheet.doc_default_p = parse_p_pr(ppr);
                            }
                        }
                        _ => {}
                    }
                }
            }
            "style" => {
                let Some(id) = ch.attr("w:styleId").filter(|s| !s.is_empty()) else {
                    continue;
                };
                let kind = match ch.attr("w:type") {
                    Some("character") => StyleKind::Character,
                    Some("table") => StyleKind::Table,
                    Some("numbering") => StyleKind::Numbering,
                    Some("linked") => StyleKind::Linked,
                    _ => StyleKind::Paragraph,
                };
                let is_default = ch
                    .attr("w:default")
                    .is_some_and(|v| matches!(v.trim(), "1" | "true"));
                let based_on = ch
                    .child_elements()
                    .find(|c| c.local_name() == "basedOn")
                    .and_then(|c| c.attr("w:val"))
                    .map(ToString::to_string);
                let p_pr = ch
                    .child_elements()
                    .find(|c| c.local_name() == "pPr")
                    .map(parse_p_pr)
                    .unwrap_or_default();
                let r_pr = ch
                    .child_elements()
                    .find(|c| c.local_name() == "rPr")
                    .map(parse_r_pr)
                    .unwrap_or_default();
                sheet.styles.insert(
                    id.to_string(),
                    StyleDef {
                        style_id: id.to_string(),
                        kind,
                        is_default,
                        based_on,
                        p_pr,
                        r_pr,
                    },
                );
            }
            _ => {}
        }
    }
    sheet
}

fn parse_num_fmt(val: &str) -> NumFmt {
    match val.trim() {
        "bullet" => NumFmt::Bullet,
        "none" => NumFmt::None,
        "lowerLetter" => NumFmt::LowerLetter,
        "upperLetter" => NumFmt::UpperLetter,
        "lowerRoman" => NumFmt::LowerRoman,
        "upperRoman" => NumFmt::UpperRoman,
        "ganada" => NumFmt::KoreanGanada,
        "chosung" => NumFmt::KoreanChosung,
        "decimal" => NumFmt::Decimal,
        _ => NumFmt::Other,
    }
}

fn parse_num_lvl(el: &XmlElement) -> NumLevelDef {
    let mut def = NumLevelDef::default();
    for ch in el.child_elements() {
        match ch.local_name() {
            "numFmt" => {
                if let Some(v) = ch.attr("w:val") {
                    def.num_fmt = parse_num_fmt(v);
                }
            }
            "lvlText" => {
                if let Some(v) = ch.attr("w:val") {
                    def.lvl_text = v.to_string();
                }
            }
            _ => {}
        }
    }
    def
}

fn parse_numbering(root: &XmlElement) -> NumberingSheet {
    let mut sheet = NumberingSheet::default();
    for ch in root.child_elements() {
        match ch.local_name() {
            "abstractNum" => {
                let Some(aid) = attr_i32(ch, "w:abstractNumId") else {
                    continue;
                };
                let mut abs = AbstractNumDef::default();
                for lch in ch.child_elements() {
                    if lch.local_name() == "lvl" {
                        if let Some(ilvl) = attr_u8(lch, "w:ilvl") {
                            if (ilvl as usize) < 9 {
                                abs.levels[ilvl as usize] = Some(parse_num_lvl(lch));
                            }
                        }
                    }
                }
                sheet.abstract_nums.insert(aid, abs);
            }
            "num" => {
                let Some(nid) = attr_i32(ch, "w:numId") else {
                    continue;
                };
                let mut abstract_num_id = 0i32;
                let mut overrides = BTreeMap::new();
                for nch in ch.child_elements() {
                    match nch.local_name() {
                        "abstractNumId" => {
                            if let Some(aid) = attr_i32(nch, "w:val") {
                                abstract_num_id = aid;
                            }
                        }
                        "lvlOverride" => {
                            if let Some(ilvl) = attr_u8(nch, "w:ilvl") {
                                let level_def_override = nch
                                    .child_elements()
                                    .find(|c| c.local_name() == "lvl")
                                    .map(parse_num_lvl);
                                overrides.insert(ilvl, NumLevelOverride { level_def_override });
                            }
                        }
                        _ => {}
                    }
                }
                sheet.nums.insert(
                    nid,
                    NumInstance {
                        abstract_num_id,
                        overrides,
                    },
                );
            }
            _ => {}
        }
    }
    sheet
}

fn parse_settings(root: XmlElement) -> DocumentSettings {
    let mut even_and_odd_headers = false;
    let mut default_tab_stop = Twip(0);
    for ch in root.child_elements() {
        match ch.local_name() {
            "evenAndOddHeaders" => even_and_odd_headers = attr_bool_on_off(ch),
            "defaultTabStop" => {
                if let Some(v) = attr_i32(ch, "w:val") {
                    default_tab_stop = Twip(v);
                }
            }
            _ => {}
        }
    }
    DocumentSettings {
        even_and_odd_headers,
        default_tab_stop,
        raw_root: root,
    }
}

fn parse_notes(root: &XmlElement, item_local: &str) -> NotesStory {
    let mut notes = BTreeMap::new();
    for ch in root.child_elements() {
        if ch.local_name() != item_local {
            continue;
        }
        let Some(id) = ch.attr("w:id").and_then(|s| s.trim().parse::<i64>().ok()) else {
            continue;
        };
        let blocks = parse_blocks(ch.child_elements());
        notes.insert(id, NoteEntry { id, blocks });
    }
    NotesStory { notes }
}

fn parse_comments(root: &XmlElement) -> CommentsStory {
    let mut comments = BTreeMap::new();
    for ch in root.child_elements() {
        if ch.local_name() != "comment" {
            continue;
        }
        let Some(id) = ch.attr("w:id") else { continue };
        let author = ch.attr("w:author").unwrap_or("").to_string();
        let date = ch.attr("w:date").map(ToString::to_string);
        let blocks = parse_blocks(ch.child_elements());
        comments.insert(
            id.to_string(),
            CommentEntry {
                id: id.to_string(),
                author,
                date,
                blocks,
            },
        );
    }
    CommentsStory { comments }
}

/// Helper to read `XmlNode` without unused warnings outside `wml`.
pub fn xml_node_is_element(n: &XmlNode) -> bool {
    matches!(n, XmlNode::Element(_))
}
