//! Physical PDF content-stream redaction and post-redaction zero-residual verification
//! (PD-1133 R2-P1-9 / PD-1158).
//!
//! Three-step reuse check:
//! 1. No workspace crate provides physical PDF content-stream text excision + post-redaction
//!    verification (the workspace PDF syntax reader tokenizes content streams, the workspace PDF
//!    writer encodes output streams, and the workspace PDF interpreter extracts exact glyph boxes;
//!    see `THIRD_PARTY_NOTICES.md`).
//! 2. Existing `hayro_syntax::content::UntypedIter`, `pdf_edit_text_pos::collect_page_glyph_boxes`,
//!    `pdf_edit_inspect::open_pdf`, and `pdf_extract` provide tokenization, glyph verification,
//!    budget gates, and deduplicated object copying.
//! 3. This module rewrites page content streams (and nested Form XObjects) at glyph granularity so
//!    redacted character bytes are physically absent from the output stream, paints opaque black
//!    redaction rectangles over each region, and re-parses the finished PDF with `hayro_interpret`
//!    to fail closed if any extractable glyph survives inside a verified redaction box.

use crate::pdf_edit_budget::Deadline;
use crate::pdf_edit_inspect::open_pdf;
use crate::pdf_edit_text_pos::collect_page_glyph_boxes;
use crate::pdf_edit_wire::WireRedaction;
use hayro::hayro_interpret::InterpreterCache;
use hayro::kurbo::Affine;
use hayro_syntax::content::UntypedIter;
use hayro_syntax::object::dict::keys::{
    BASE_FONT, FONT, MATRIX, RESOURCES, SUBTYPE, WIDTHS, XOBJECT,
};
use hayro_syntax::object::{Array, Dict, Name, Number, Object, Stream};
use hayro_syntax::page::Page;
use hayro_syntax::Pdf as ReadPdf;
use std::collections::HashMap;
use std::io::Write as _;
use std::sync::Arc;

const MAX_GSTATE_DEPTH: usize = 64;
const MAX_XOBJECT_DEPTH: usize = 8;
const MAX_CONTENT_OPS: usize = 500_000;
const MAX_REDACTED_STREAM_BYTES: usize = 64 * 1_048_576;
const MAX_INLINE_CONTAINERS: usize = 65_536;
const ASCENT_RATIO: f64 = 0.85;
const DESCENT_RATIO: f64 = 0.25;
const RECT_EPS: f32 = 0.05;

pub const MSG_RESIDUAL_DETECTED: &str =
    "PDF 영구 가리기 사후 검증 실패: 지정 영역에 잔여 텍스트가 남아 있어 저장을 중단했습니다.";
const MSG_REDACT_BUDGET: &str = "PDF 영구 가리기 처리 중 허용 한도를 초과해 작업을 중단했습니다.";

/// Converts a [`WireRedaction`] into `[x0, y0, x1, y1]` in visible page coordinates.
#[inline]
pub(crate) fn redaction_rect(region: &WireRedaction) -> [f32; 4] {
    [
        region.x,
        region.y,
        region.x + region.width,
        region.y + region.height,
    ]
}

/// Returns `true` when two axis-aligned boxes `[x0, y0, x1, y1]` overlap (within [`RECT_EPS`]).
#[inline]
pub(crate) fn rects_intersect(a: [f32; 4], b: [f32; 4]) -> bool {
    a[0] <= b[2] + RECT_EPS
        && a[2] + RECT_EPS >= b[0]
        && a[1] <= b[3] + RECT_EPS
        && a[3] + RECT_EPS >= b[1]
}

/// Map of `/Resources /XObject` names to recursively redacted Form XObject streams.
pub(crate) type FormOverrideMap = HashMap<Vec<u8>, RedactedFormStream>;

/// Redacted content stream for one page plus any recursively redacted Form XObjects keyed by
/// resource `/XObject` name on that page.
pub(crate) struct RedactedPageStream {
    pub content: Vec<u8>,
    pub form_xobject_overrides: FormOverrideMap,
}

/// Redacted bytes for a nested `/Subtype /Form` XObject.
pub(crate) struct RedactedFormStream {
    pub content: Vec<u8>,
    pub nested_overrides: FormOverrideMap,
}

#[derive(Clone)]
struct FontMetrics {
    two_byte: bool,
    first_char: u32,
    widths: Vec<f64>,
    cid_widths: HashMap<u32, f64>,
    default_width: f64,
}

impl Default for FontMetrics {
    fn default() -> Self {
        Self {
            two_byte: false,
            first_char: 0,
            widths: Vec::new(),
            cid_widths: HashMap::new(),
            default_width: 600.0,
        }
    }
}

/// Standard PDF Helvetica AFM advance widths for ASCII `0x20..=0x7E` (thousandths of em), used
/// when a Type1 Helvetica font omits `/Widths`.
const HELVETICA_ASCII_WIDTHS: [u16; 95] = [
    278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556,
    556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667,
    611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667,
    667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500,
    222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];

/// Standard PDF Times-Roman AFM advance widths for ASCII `0x20..=0x7E` (thousandths of em).
const TIMES_ASCII_WIDTHS: [u16; 95] = [
    250, 333, 408, 500, 500, 833, 778, 180, 333, 333, 500, 564, 250, 333, 250, 278, 500, 500, 500,
    500, 500, 500, 500, 500, 500, 500, 278, 278, 564, 564, 564, 444, 921, 722, 667, 667, 722, 611,
    556, 722, 722, 333, 389, 722, 611, 889, 722, 722, 556, 722, 667, 556, 611, 722, 722, 944, 722,
    722, 611, 333, 278, 333, 469, 500, 333, 444, 500, 444, 500, 444, 333, 500, 500, 278, 278, 500,
    278, 778, 500, 500, 500, 500, 333, 389, 278, 500, 500, 722, 500, 500, 444, 480, 200, 480, 541,
];

fn standard_ascii_widths(base_font: &str) -> Option<(u32, Vec<f64>)> {
    let lower = base_font.to_ascii_lowercase();
    if lower.contains("helvetica") || lower.contains("arial") {
        return Some((
            0x20,
            HELVETICA_ASCII_WIDTHS
                .iter()
                .map(|&w| f64::from(w))
                .collect(),
        ));
    }
    if lower.contains("times") {
        return Some((
            0x20,
            TIMES_ASCII_WIDTHS.iter().map(|&w| f64::from(w)).collect(),
        ));
    }
    if lower.contains("courier") {
        return Some((0x20, vec![600.0; 95]));
    }
    None
}

impl FontMetrics {
    fn from_dict(font_dict: &Dict<'_>) -> Self {
        let subtype = font_dict
            .get::<Name<'_>>(SUBTYPE)
            .map(|n| n.as_str().to_string());
        if subtype.as_deref() == Some("Type0") {
            let mut cid_widths = HashMap::new();
            let mut default_width = 1000.0;
            if let Some(descendants) = font_dict.get::<Array<'_>>(b"DescendantFonts") {
                if let Some(cid_font) = descendants.iter::<Dict<'_>>().next() {
                    if let Some(dw) = cid_font.get::<f64>(b"DW") {
                        if dw.is_finite() && dw > 0.0 {
                            default_width = dw.clamp(100.0, 4000.0);
                        }
                    }
                    if let Some(w_arr) = cid_font.get::<Array<'_>>(b"W") {
                        parse_cid_w_array(&w_arr, &mut cid_widths);
                    }
                }
            }
            return Self {
                two_byte: true,
                first_char: 0,
                widths: Vec::new(),
                cid_widths,
                default_width,
            };
        }

        let mut first_char = font_dict.get::<u32>(b"FirstChar").unwrap_or(0);
        let default_width = font_dict
            .get::<Dict<'_>>(b"FontDescriptor")
            .and_then(|d| d.get::<f64>(b"MissingWidth"))
            .filter(|w| w.is_finite() && *w > 0.0)
            .map_or(600.0, |w| w.clamp(100.0, 4000.0));
        let mut widths: Vec<f64> = font_dict
            .get::<Array<'_>>(WIDTHS)
            .map(|arr| {
                arr.iter::<f64>()
                    .take(1024)
                    .map(|w| {
                        if w.is_finite() && w >= 0.0 {
                            w.clamp(0.0, 4000.0)
                        } else {
                            default_width
                        }
                    })
                    .collect()
            })
            .unwrap_or_default();
        if widths.is_empty() {
            if let Some(base) = font_dict.get::<Name<'_>>(BASE_FONT) {
                if let Some((std_first, std_widths)) = standard_ascii_widths(base.as_str()) {
                    first_char = std_first;
                    widths = std_widths;
                }
            }
        }
        Self {
            two_byte: false,
            first_char,
            widths,
            cid_widths: HashMap::new(),
            default_width,
        }
    }

    fn width_for(&self, code: u32) -> f64 {
        if self.two_byte {
            return self
                .cid_widths
                .get(&code)
                .copied()
                .unwrap_or(self.default_width);
        }
        if let Some(offset) = code.checked_sub(self.first_char) {
            if let Some(&w) = self.widths.get(offset as usize) {
                return w;
            }
        }
        self.default_width
    }
}

fn parse_cid_w_array(arr: &Array<'_>, out: &mut HashMap<u32, f64>) {
    let items: Vec<Object<'_>> = arr.iter::<Object<'_>>().take(8_192).collect();
    let mut i = 0usize;
    while i + 1 < items.len() && out.len() < 8_192 {
        let Some(c_first) = num_as_u32(&items[i]) else {
            break;
        };
        match &items[i + 1] {
            Object::Array(widths) => {
                for (k, w) in widths.iter::<f64>().take(2_048).enumerate() {
                    if out.len() >= 8_192 {
                        break;
                    }
                    if w.is_finite() && w >= 0.0 {
                        out.insert(c_first.saturating_add(k as u32), w.clamp(0.0, 4000.0));
                    }
                }
                i += 2;
            }
            Object::Number(_) if i + 2 < items.len() => {
                if let (Some(c_last), Some(w)) =
                    (num_as_u32(&items[i + 1]), num_as_f64(&items[i + 2]))
                {
                    let span = c_last.saturating_sub(c_first).min(1_024);
                    let clamped = if w.is_finite() && w >= 0.0 {
                        w.clamp(0.0, 4000.0)
                    } else {
                        1000.0
                    };
                    for cid in c_first..=c_first.saturating_add(span) {
                        if out.len() >= 8_192 {
                            break;
                        }
                        out.insert(cid, clamped);
                    }
                }
                i += 3;
            }
            _ => break,
        }
    }
}

#[derive(Clone, Copy)]
struct GraphicsState {
    ctm: Affine,
    font_size: f64,
    leading: f64,
    horiz_scale: f64,
    char_space: f64,
    word_space: f64,
    rise: f64,
}

impl Default for GraphicsState {
    fn default() -> Self {
        Self {
            ctm: Affine::IDENTITY,
            font_size: 12.0,
            leading: 0.0,
            horiz_scale: 1.0,
            char_space: 0.0,
            word_space: 0.0,
            rise: 0.0,
        }
    }
}

struct TextState {
    in_text: bool,
    tm: Affine,
    tlm: Affine,
    font_name: Option<Vec<u8>>,
}

impl Default for TextState {
    fn default() -> Self {
        Self {
            in_text: false,
            tm: Affine::IDENTITY,
            tlm: Affine::IDENTITY,
            font_name: None,
        }
    }
}

/// Rewrites `page`'s content stream (and any nested Form XObjects it invokes) so that every glyph
/// intersecting `rects` (in visible crop-box coordinates) is physically removed from the stream.
pub(crate) fn redact_page_stream(
    pdf: &ReadPdf,
    page: &Page<'_>,
    rects: &[[f32; 4]],
    deadline: &Deadline,
) -> Result<RedactedPageStream, String> {
    let raw_content = page.page_stream().unwrap_or(&[]);
    let crop = page.intersected_crop_box();
    let initial_ctm = Affine::translate((-crop.x0, -crop.y0));
    let res_dict = resolve_page_resources_dict(pdf, page.raw());
    let (content, form_xobject_overrides) = redact_stream_bytes(
        raw_content,
        res_dict.as_ref(),
        initial_ctm,
        rects,
        0,
        deadline,
    )?;
    Ok(RedactedPageStream {
        content,
        form_xobject_overrides,
    })
}

fn resolve_page_resources_dict<'a>(pdf: &'a ReadPdf, page_dict: &Dict<'a>) -> Option<Dict<'a>> {
    if let Some(res) = page_dict.get::<Dict<'a>>(RESOURCES) {
        return Some(res);
    }
    let mut cur = page_dict.clone();
    for _ in 0..64 {
        let parent_ref = cur.get_ref(b"Parent")?;
        let parent = pdf.xref().get::<Dict<'a>>(parent_ref.into())?;
        if let Some(res) = parent.get::<Dict<'a>>(RESOURCES) {
            return Some(res);
        }
        cur = parent;
    }
    None
}

fn load_font_metrics(resources: Option<&Dict<'_>>) -> HashMap<Vec<u8>, FontMetrics> {
    let mut map = HashMap::new();
    let Some(res) = resources else {
        return map;
    };
    let Some(fonts) = res.get::<Dict<'_>>(FONT) else {
        return map;
    };
    for key in fonts.keys().take(1_024) {
        if let Some(fdict) = fonts.get::<Dict<'_>>(key.as_ref()) {
            map.insert(key.as_ref().to_vec(), FontMetrics::from_dict(&fdict));
        }
    }
    map
}

fn redact_stream_bytes(
    raw_content: &[u8],
    resources: Option<&Dict<'_>>,
    initial_ctm: Affine,
    rects: &[[f32; 4]],
    depth: usize,
    deadline: &Deadline,
) -> Result<(Vec<u8>, FormOverrideMap), String> {
    if depth > MAX_XOBJECT_DEPTH {
        return Err(MSG_REDACT_BUDGET.to_string());
    }
    deadline.check()?;

    let fonts = load_font_metrics(resources);
    let mut out = Vec::with_capacity(raw_content.len().min(MAX_REDACTED_STREAM_BYTES));
    let mut overrides: HashMap<Vec<u8>, RedactedFormStream> = HashMap::new();
    let mut gstack: Vec<(GraphicsState, Option<Vec<u8>>)> = Vec::new();
    let mut gs = GraphicsState {
        ctm: initial_ctm,
        ..GraphicsState::default()
    };
    let mut ts = TextState::default();
    let mut ops_seen = 0usize;

    let mut iter = UntypedIter::new(raw_content);
    while let Some(inst) = iter.next() {
        ops_seen += 1;
        if ops_seen > MAX_CONTENT_OPS {
            return Err(MSG_REDACT_BUDGET.to_string());
        }
        if ops_seen & 1023 == 0 {
            deadline.check()?;
        }
        let op: &[u8] = inst.operator;
        let operands: Vec<Object<'_>> = inst.operands().cloned().collect();

        match op {
            b"q" => {
                if gstack.len() >= MAX_GSTATE_DEPTH {
                    return Err(MSG_REDACT_BUDGET.to_string());
                }
                gstack.push((gs, ts.font_name.clone()));
                write_raw_op(&mut out, &operands, op)?;
            }
            b"Q" => {
                if let Some((prev_gs, prev_font)) = gstack.pop() {
                    gs = prev_gs;
                    ts.font_name = prev_font;
                }
                write_raw_op(&mut out, &operands, op)?;
            }
            b"cm" => {
                if let Some(m) = parse_matrix6(&operands) {
                    gs.ctm *= m;
                }
                write_raw_op(&mut out, &operands, op)?;
            }
            b"BT" => {
                ts.in_text = true;
                ts.tm = Affine::IDENTITY;
                ts.tlm = Affine::IDENTITY;
                write_raw_op(&mut out, &operands, op)?;
            }
            b"ET" => {
                ts.in_text = false;
                write_raw_op(&mut out, &operands, op)?;
            }
            b"Tf" => {
                if operands.len() >= 2 {
                    if let Object::Name(name) = &operands[0] {
                        ts.font_name = Some(name.as_ref().to_vec());
                    }
                    if let Some(sz) = num_as_f64(&operands[1]) {
                        if sz.is_finite() {
                            gs.font_size = sz;
                        }
                    }
                }
                write_raw_op(&mut out, &operands, op)?;
            }
            b"Tm" => {
                if let Some(m) = parse_matrix6(&operands) {
                    ts.tm = m;
                    ts.tlm = m;
                }
                write_raw_op(&mut out, &operands, op)?;
            }
            b"Td" => {
                if operands.len() >= 2 {
                    let tx = num_as_f64(&operands[0]).unwrap_or(0.0);
                    let ty = num_as_f64(&operands[1]).unwrap_or(0.0);
                    if tx.is_finite() && ty.is_finite() {
                        ts.tlm *= Affine::translate((tx, ty));
                        ts.tm = ts.tlm;
                    }
                }
                write_raw_op(&mut out, &operands, op)?;
            }
            b"TD" => {
                if operands.len() >= 2 {
                    let tx = num_as_f64(&operands[0]).unwrap_or(0.0);
                    let ty = num_as_f64(&operands[1]).unwrap_or(0.0);
                    if tx.is_finite() && ty.is_finite() {
                        gs.leading = -ty;
                        ts.tlm *= Affine::translate((tx, ty));
                        ts.tm = ts.tlm;
                    }
                }
                write_raw_op(&mut out, &operands, op)?;
            }
            b"T*" => {
                ts.tlm *= Affine::translate((0.0, -gs.leading));
                ts.tm = ts.tlm;
                write_raw_op(&mut out, &operands, op)?;
            }
            b"TL" => {
                if let Some(tl) = operands.first().and_then(num_as_f64) {
                    if tl.is_finite() {
                        gs.leading = tl;
                    }
                }
                write_raw_op(&mut out, &operands, op)?;
            }
            b"Tz" => {
                if let Some(tz) = operands.first().and_then(num_as_f64) {
                    if tz.is_finite() {
                        gs.horiz_scale = tz / 100.0;
                    }
                }
                write_raw_op(&mut out, &operands, op)?;
            }
            b"Tc" => {
                if let Some(tc) = operands.first().and_then(num_as_f64) {
                    if tc.is_finite() {
                        gs.char_space = tc;
                    }
                }
                write_raw_op(&mut out, &operands, op)?;
            }
            b"Tw" => {
                if let Some(tw) = operands.first().and_then(num_as_f64) {
                    if tw.is_finite() {
                        gs.word_space = tw;
                    }
                }
                write_raw_op(&mut out, &operands, op)?;
            }
            b"Ts" => {
                if let Some(rise) = operands.first().and_then(num_as_f64) {
                    if rise.is_finite() {
                        gs.rise = rise;
                    }
                }
                write_raw_op(&mut out, &operands, op)?;
            }
            b"Tj" => {
                if let Some(Object::String(s)) = operands.first() {
                    let metrics = current_font_metrics(&fonts, ts.font_name.as_deref());
                    emit_redacted_string(&mut out, s.as_bytes(), &gs, &mut ts, metrics, rects)?;
                } else {
                    write_raw_op(&mut out, &operands, op)?;
                }
            }
            b"'" => {
                ts.tlm *= Affine::translate((0.0, -gs.leading));
                ts.tm = ts.tlm;
                out.extend_from_slice(b"T*\n");
                if let Some(Object::String(s)) = operands.first() {
                    let metrics = current_font_metrics(&fonts, ts.font_name.as_deref());
                    emit_redacted_string(&mut out, s.as_bytes(), &gs, &mut ts, metrics, rects)?;
                }
            }
            b"\"" => {
                if operands.len() >= 3 {
                    if let Some(aw) = num_as_f64(&operands[0]) {
                        if aw.is_finite() {
                            gs.word_space = aw;
                            let _ = writeln!(&mut out, "{} Tw", fmt_f64(aw));
                        }
                    }
                    if let Some(ac) = num_as_f64(&operands[1]) {
                        if ac.is_finite() {
                            gs.char_space = ac;
                            let _ = writeln!(&mut out, "{} Tc", fmt_f64(ac));
                        }
                    }
                    ts.tlm *= Affine::translate((0.0, -gs.leading));
                    ts.tm = ts.tlm;
                    out.extend_from_slice(b"T*\n");
                    if let Object::String(s) = &operands[2] {
                        let metrics = current_font_metrics(&fonts, ts.font_name.as_deref());
                        emit_redacted_string(&mut out, s.as_bytes(), &gs, &mut ts, metrics, rects)?;
                    }
                } else {
                    write_raw_op(&mut out, &operands, op)?;
                }
            }
            b"TJ" => {
                if let Some(Object::Array(arr)) = operands.first() {
                    let metrics = current_font_metrics(&fonts, ts.font_name.as_deref());
                    emit_redacted_tj_array(&mut out, arr, &gs, &mut ts, metrics, rects)?;
                } else {
                    write_raw_op(&mut out, &operands, op)?;
                }
            }
            b"Do" => {
                if let Some(Object::Name(xname)) = operands.first() {
                    let key = xname.as_ref().to_vec();
                    if let Some(form_stream) = lookup_form_xobject(resources, &key) {
                        if let std::collections::hash_map::Entry::Vacant(slot) =
                            overrides.entry(key)
                        {
                            let form_matrix = form_stream
                                .dict()
                                .get::<Array<'_>>(MATRIX)
                                .and_then(|arr| {
                                    let vals: Vec<f64> = arr.iter::<f64>().take(6).collect();
                                    (vals.len() == 6 && vals.iter().all(|v| v.is_finite())).then(
                                        || {
                                            Affine::new([
                                                vals[0], vals[1], vals[2], vals[3], vals[4],
                                                vals[5],
                                            ])
                                        },
                                    )
                                })
                                .unwrap_or(Affine::IDENTITY);
                            let form_res = form_stream.dict().get::<Dict<'_>>(RESOURCES);
                            let form_data = form_stream
                                .decoded()
                                .map_err(|_| MSG_REDACT_BUDGET.to_string())?;
                            let (redacted_bytes, nested_overrides) = redact_stream_bytes(
                                &form_data,
                                form_res.as_ref().or(resources),
                                gs.ctm * form_matrix,
                                rects,
                                depth + 1,
                                deadline,
                            )?;
                            slot.insert(RedactedFormStream {
                                content: redacted_bytes,
                                nested_overrides,
                            });
                        }
                    }
                }
                write_raw_op(&mut out, &operands, op)?;
            }
            b"BI" => {
                write_inline_image(&mut out, &operands)?;
            }
            _ => {
                write_raw_op(&mut out, &operands, op)?;
            }
        }
        if out.len() > MAX_REDACTED_STREAM_BYTES {
            return Err(MSG_REDACT_BUDGET.to_string());
        }
    }

    Ok((out, overrides))
}

fn lookup_form_xobject<'a>(resources: Option<&Dict<'a>>, name: &[u8]) -> Option<Stream<'a>> {
    let xobjs = resources?.get::<Dict<'a>>(XOBJECT)?;
    let stream = xobjs.get::<Stream<'a>>(name)?;
    (stream
        .dict()
        .get::<Name<'_>>(SUBTYPE)
        .as_ref()
        .map(Name::as_str)
        == Some("Form"))
    .then_some(stream)
}

fn current_font_metrics<'a>(
    fonts: &'a HashMap<Vec<u8>, FontMetrics>,
    name: Option<&[u8]>,
) -> &'a FontMetrics {
    name.and_then(|n| fonts.get(n)).unwrap_or_else(|| {
        static FALLBACK: std::sync::OnceLock<FontMetrics> = std::sync::OnceLock::new();
        FALLBACK.get_or_init(FontMetrics::default)
    })
}

enum TjItem {
    Bytes(Vec<u8>),
    Adjust(f64),
}

fn emit_redacted_string(
    out: &mut Vec<u8>,
    raw: &[u8],
    gs: &GraphicsState,
    ts: &mut TextState,
    metrics: &FontMetrics,
    rects: &[[f32; 4]],
) -> Result<(), String> {
    let mut items = Vec::new();
    let any_removed = filter_string_bytes(raw, gs, ts, metrics, rects, &mut items);
    if !any_removed {
        write_pdf_string(out, raw);
        out.extend_from_slice(b" Tj\n");
        return Ok(());
    }
    emit_tj_items(out, &items)
}

fn emit_redacted_tj_array(
    out: &mut Vec<u8>,
    arr: &Array<'_>,
    gs: &GraphicsState,
    ts: &mut TextState,
    metrics: &FontMetrics,
    rects: &[[f32; 4]],
) -> Result<(), String> {
    let mut items = Vec::new();
    let mut any_removed = false;
    let mut count = 0usize;
    for entry in arr.iter::<Object<'_>>() {
        count += 1;
        if count > MAX_INLINE_CONTAINERS {
            return Err(MSG_REDACT_BUDGET.to_string());
        }
        match entry {
            Object::String(s) => {
                any_removed |=
                    filter_string_bytes(s.as_bytes(), gs, ts, metrics, rects, &mut items);
            }
            Object::Number(n) => {
                let adj = n.as_f64();
                if adj.is_finite() {
                    let tx = -adj / 1000.0 * gs.font_size * gs.horiz_scale;
                    ts.tm *= Affine::translate((tx, 0.0));
                    push_tj_adjust(&mut items, adj);
                }
            }
            _ => {}
        }
    }
    if !any_removed {
        write_pdf_object(out, &Object::Array(arr.clone()), 0)?;
        out.extend_from_slice(b" TJ\n");
        return Ok(());
    }
    emit_tj_items(out, &items)
}

fn push_tj_adjust(items: &mut Vec<TjItem>, adj: f64) {
    if adj.abs() < 1e-4 {
        return;
    }
    if let Some(TjItem::Adjust(prev)) = items.last_mut() {
        *prev += adj;
    } else {
        items.push(TjItem::Adjust(adj));
    }
}

fn emit_tj_items(out: &mut Vec<u8>, items: &[TjItem]) -> Result<(), String> {
    if items.is_empty() {
        return Ok(());
    }
    out.push(b'[');
    for (idx, item) in items.iter().enumerate() {
        if idx > 0 {
            out.push(b' ');
        }
        match item {
            TjItem::Bytes(b) => write_pdf_string(out, b),
            TjItem::Adjust(adj) => {
                let _ = write!(out, "{}", fmt_f64(*adj));
            }
        }
    }
    out.extend_from_slice(b"] TJ\n");
    Ok(())
}

/// Filters `raw` byte sequence at glyph boundaries, advancing `ts.tm` identically to PDF text
/// positioning and pushing surviving byte runs + numeric displacement adjustments into `items`.
/// Returns `true` if at least one glyph was physically removed.
fn filter_string_bytes(
    raw: &[u8],
    gs: &GraphicsState,
    ts: &mut TextState,
    metrics: &FontMetrics,
    rects: &[[f32; 4]],
    items: &mut Vec<TjItem>,
) -> bool {
    let step = if metrics.two_byte && raw.len() >= 2 && raw.len().is_multiple_of(2) {
        2usize
    } else {
        1usize
    };
    let mut any_removed = false;
    let mut keep_buf: Vec<u8> = Vec::new();
    let mut pos = 0usize;

    while pos < raw.len() {
        let end = (pos + step).min(raw.len());
        let chunk = &raw[pos..end];
        let code = if chunk.len() == 2 {
            u32::from(u16::from_be_bytes([chunk[0], chunk[1]]))
        } else {
            u32::from(chunk[0])
        };
        let w_units = metrics.width_for(code);
        let word_extra = if !metrics.two_byte && code == 0x20 {
            gs.word_space
        } else {
            0.0
        };
        let tx = (w_units / 1000.0 * gs.font_size + gs.char_space + word_extra) * gs.horiz_scale;
        let glyph_bbox = compute_glyph_bbox(gs, ts.tm, tx);
        let hit = rects.iter().any(|&r| rects_intersect(glyph_bbox, r));

        if hit {
            any_removed = true;
            if !keep_buf.is_empty() {
                items.push(TjItem::Bytes(std::mem::take(&mut keep_buf)));
            }
            if gs.font_size.abs() > 1e-6 && gs.horiz_scale.abs() > 1e-6 {
                let adj = -(tx / (gs.font_size * gs.horiz_scale)) * 1000.0;
                push_tj_adjust(items, adj);
            }
        } else {
            keep_buf.extend_from_slice(chunk);
        }

        ts.tm *= Affine::translate((tx, 0.0));
        pos = end;
    }

    if !keep_buf.is_empty() {
        items.push(TjItem::Bytes(keep_buf));
    }
    any_removed
}

#[allow(
    clippy::cast_possible_truncation,
    reason = "PDF glyph bounding boxes are stored in f32"
)]
fn compute_glyph_bbox(gs: &GraphicsState, tm: Affine, tx: f64) -> [f32; 4] {
    let trm = gs.ctm * tm;
    let [a, b, c, d, e, f] = trm.as_coeffs();
    let p0x = c * gs.rise + e;
    let p0y = d * gs.rise + f;
    let p1x = a * tx + c * gs.rise + e;
    let p1y = b * tx + d * gs.rise + f;

    let up_x = c * gs.font_size;
    let up_y = d * gs.font_size;
    let corners = [
        (p0x + ASCENT_RATIO * up_x, p0y + ASCENT_RATIO * up_y),
        (p1x + ASCENT_RATIO * up_x, p1y + ASCENT_RATIO * up_y),
        (p0x - DESCENT_RATIO * up_x, p0y - DESCENT_RATIO * up_y),
        (p1x - DESCENT_RATIO * up_x, p1y - DESCENT_RATIO * up_y),
    ];
    let (mut x0, mut y0, mut x1, mut y1) = (
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    );
    for (cx, cy) in corners {
        x0 = x0.min(cx);
        y0 = y0.min(cy);
        x1 = x1.max(cx);
        y1 = y1.max(cy);
    }
    [x0 as f32, y0 as f32, x1 as f32, y1 as f32]
}

fn parse_matrix6(operands: &[Object<'_>]) -> Option<Affine> {
    if operands.len() < 6 {
        return None;
    }
    let vals = [
        num_as_f64(&operands[0])?,
        num_as_f64(&operands[1])?,
        num_as_f64(&operands[2])?,
        num_as_f64(&operands[3])?,
        num_as_f64(&operands[4])?,
        num_as_f64(&operands[5])?,
    ];
    vals.iter()
        .all(|v| v.is_finite())
        .then(|| Affine::new(vals))
}

fn num_as_f64(obj: &Object<'_>) -> Option<f64> {
    match obj {
        Object::Number(n) => Some(n.as_f64()),
        _ => None,
    }
}

fn num_as_u32(obj: &Object<'_>) -> Option<u32> {
    let f = num_as_f64(obj)?;
    if !f.is_finite() || f < 0.0 || f > f64::from(u32::MAX) {
        return None;
    }
    #[allow(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "bounded non-negative integer value checked above"
    )]
    Some(f.round() as u32)
}

fn fmt_f64(v: f64) -> String {
    if !v.is_finite() {
        return "0".to_string();
    }
    let clean = if v.abs() < 1e-9 { 0.0 } else { v };
    if (clean - clean.round()).abs() < 1e-6 && clean.abs() < 1e9 {
        #[allow(
            clippy::cast_possible_truncation,
            reason = "bounded integer-like coordinate"
        )]
        return format!("{}", clean.round() as i64);
    }
    let s = format!("{clean:.4}");
    s.trim_end_matches('0').trim_end_matches('.').to_string()
}

fn write_raw_op(out: &mut Vec<u8>, operands: &[Object<'_>], op: &[u8]) -> Result<(), String> {
    for operand in operands {
        write_pdf_object(out, operand, 0)?;
        out.push(b' ');
    }
    out.extend_from_slice(op);
    out.push(b'\n');
    Ok(())
}

fn write_inline_image(out: &mut Vec<u8>, operands: &[Object<'_>]) -> Result<(), String> {
    let Some(Object::Stream(stream)) = operands.first() else {
        return Ok(());
    };
    out.extend_from_slice(b"BI\n");
    for (k, v) in stream.dict().entries() {
        write_pdf_name(out, k.as_ref());
        out.push(b' ');
        if let hayro_syntax::object::MaybeRef::NotRef(obj) = v {
            write_pdf_object(out, &obj, 1)?;
        } else {
            out.extend_from_slice(b"null");
        }
        out.push(b'\n');
    }
    out.extend_from_slice(b"ID ");
    out.extend_from_slice(stream.raw_data().as_ref());
    out.extend_from_slice(b"\nEI\n");
    Ok(())
}

fn write_pdf_object(out: &mut Vec<u8>, obj: &Object<'_>, depth: usize) -> Result<(), String> {
    if depth > 64 {
        return Err(MSG_REDACT_BUDGET.to_string());
    }
    match obj {
        Object::Null(_) | Object::Stream(_) => out.extend_from_slice(b"null"),
        Object::Boolean(b) => out.extend_from_slice(if *b { b"true" } else { b"false" }),
        Object::Number(n) => {
            let _ = write!(out, "{}", fmt_f64(Number::as_f64(n)));
        }
        Object::String(s) => write_pdf_string(out, s.as_bytes()),
        Object::Name(n) => write_pdf_name(out, n.as_ref()),
        Object::Array(arr) => {
            out.push(b'[');
            for (i, item) in arr.iter::<Object<'_>>().enumerate() {
                if i >= MAX_INLINE_CONTAINERS {
                    return Err(MSG_REDACT_BUDGET.to_string());
                }
                if i > 0 {
                    out.push(b' ');
                }
                write_pdf_object(out, &item, depth + 1)?;
            }
            out.push(b']');
        }
        Object::Dict(dict) => {
            out.extend_from_slice(b"<<");
            for (i, (k, v)) in dict.entries().enumerate() {
                if i >= MAX_INLINE_CONTAINERS {
                    return Err(MSG_REDACT_BUDGET.to_string());
                }
                write_pdf_name(out, k.as_ref());
                out.push(b' ');
                if let hayro_syntax::object::MaybeRef::NotRef(inner) = v {
                    write_pdf_object(out, &inner, depth + 1)?;
                } else {
                    out.extend_from_slice(b"null");
                }
                out.push(b' ');
            }
            out.extend_from_slice(b">>");
        }
    }
    Ok(())
}

fn write_pdf_name(out: &mut Vec<u8>, bytes: &[u8]) {
    out.push(b'/');
    for &b in bytes {
        if b <= 0x20 || b >= 0x7F || b"()<>[]{}/%#".contains(&b) {
            let _ = write!(out, "#{b:02X}");
        } else {
            out.push(b);
        }
    }
}

fn write_pdf_string(out: &mut Vec<u8>, bytes: &[u8]) {
    let binary = bytes.iter().any(|&b| !(0x20..0x7F).contains(&b));
    if binary {
        out.push(b'<');
        for &b in bytes {
            let _ = write!(out, "{b:02X}");
        }
        out.push(b'>');
    } else {
        out.push(b'(');
        for &b in bytes {
            if matches!(b, b'\\' | b'(' | b')') {
                out.push(b'\\');
            }
            out.push(b);
        }
        out.push(b')');
    }
}

/// Re-parses the finished output PDF and verifies via `hayro_interpret` that zero extractable
/// glyphs (visible or invisible `3 Tr`) remain inside any redaction rectangle with
/// `verify_zero_residual == true`. Fails closed on any residual glyph.
pub(crate) fn verify_zero_residual_redactions(
    output_pdf_bytes: &[u8],
    redactions: &[WireRedaction],
    deadline: &Deadline,
) -> Result<(), String> {
    let verified: Vec<&WireRedaction> = redactions
        .iter()
        .filter(|r| r.verify_zero_residual)
        .collect();
    if verified.is_empty() {
        return Ok(());
    }
    deadline.check()?;
    let arc = Arc::new(output_pdf_bytes.to_vec());
    let pdf = open_pdf(&arc).map_err(|_| MSG_RESIDUAL_DETECTED.to_string())?;
    let cache = InterpreterCache::new();
    let mut by_page: HashMap<usize, Vec<[f32; 4]>> = HashMap::new();
    for region in verified {
        by_page
            .entry(region.page)
            .or_default()
            .push(redaction_rect(region));
    }
    for (page_no, rects) in by_page {
        deadline.check()?;
        let page = pdf
            .pages()
            .get(page_no.saturating_sub(1))
            .ok_or_else(|| MSG_RESIDUAL_DETECTED.to_string())?;
        let glyphs = collect_page_glyph_boxes(&cache, pdf.xref(), page, true)?;
        for glyph in glyphs {
            if rects.iter().any(|&r| rects_intersect(glyph.bbox, r)) {
                return Err(MSG_RESIDUAL_DETECTED.to_string());
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pdf_edit_budget::MAX_REDACTION_REGIONS;
    use crate::pdf_edit_engine::InProcessEngine;
    use crate::pdf_edit_overlay::{parse_redactions, MSG_REDACT_REGION};
    use crate::pdf_edit_session::EditSession;
    use pdf_writer::types::TextRenderingMode;
    use pdf_writer::{Content, Finish, Name as WName, Pdf, Rect, Ref, Str, TextStr};
    use std::time::Duration;
    use usvg::fontdb::Database;

    fn engine() -> InProcessEngine {
        InProcessEngine::new(Arc::new(Database::new()))
    }

    fn make_text_pdf(lines: &[(f32, f32, &str)], tagged: bool) -> Vec<u8> {
        let mut pdf = Pdf::new();
        let cat = Ref::new(1);
        let pages = Ref::new(2);
        let font = Ref::new(3);
        let page = Ref::new(4);
        let cs = Ref::new(5);
        let struct_root = Ref::new(6);

        let mut catalog = pdf.catalog(cat);
        catalog.pages(pages);
        if tagged {
            catalog.pair(WName(b"StructTreeRoot"), struct_root);
        }
        catalog.finish();
        if tagged {
            let mut sr = pdf.indirect(struct_root).dict();
            sr.pair(WName(b"Type"), WName(b"StructTreeRoot"));
            sr.finish();
        }
        pdf.pages(pages).kids([page]).count(1);
        pdf.type1_font(font).base_font(WName(b"Helvetica"));

        let mut content = Content::new();
        for &(x, y, text) in lines {
            content
                .begin_text()
                .set_font(WName(b"F1"), 12.0)
                .next_line(x, y)
                .show(Str(text.as_bytes()))
                .end_text();
        }
        pdf.stream(cs, &content.finish());

        let mut p = pdf.page(page);
        p.parent(pages)
            .media_box(Rect::new(0.0, 0.0, 595.0, 842.0))
            .contents(cs);
        p.resources().fonts().pair(WName(b"F1"), font);
        p.finish();
        pdf.finish()
    }

    fn extract_page_text(bytes: &[u8], page_idx: usize) -> String {
        let pdf = open_pdf(&Arc::new(bytes.to_vec())).expect("open output pdf");
        let cache = InterpreterCache::new();
        let page = &pdf.pages()[page_idx];
        let boxes = collect_page_glyph_boxes(&cache, pdf.xref(), page, true).expect("collect");
        boxes.into_iter().map(|b| b.ch).collect()
    }

    fn all_decoded_streams_text(bytes: &[u8]) -> String {
        let pdf = open_pdf(&Arc::new(bytes.to_vec())).expect("open pdf");
        let mut combined = String::new();
        for page in pdf.pages().iter() {
            if let Some(raw) = page.page_stream() {
                combined.push_str(&String::from_utf8_lossy(raw));
            }
            if let Some(res) = resolve_page_resources_dict(&pdf, page.raw()) {
                if let Some(xobjs) = res.get::<Dict<'_>>(XOBJECT) {
                    for key in xobjs.keys() {
                        if let Some(stream) = xobjs.get::<Stream<'_>>(key.as_ref()) {
                            if let Ok(dec) = stream.decoded() {
                                combined.push_str(&String::from_utf8_lossy(&dec));
                            }
                        }
                    }
                }
            }
        }
        combined
    }

    #[test]
    fn partial_line_redaction_physically_removes_secret_and_keeps_neighbor_text() {
        let src = make_text_pdf(
            &[
                (50.0, 700.0, "Public: SECRET1234 End"),
                (50.0, 650.0, "Unrelated bottom line"),
            ],
            false,
        );
        let parsed = open_pdf(&Arc::new(src.clone())).unwrap();
        let cache = InterpreterCache::new();
        let boxes =
            collect_page_glyph_boxes(&cache, parsed.xref(), &parsed.pages()[0], true).unwrap();
        let line_str: String = boxes.iter().map(|b| b.ch).collect();
        let secret_pos = line_str.find("SECRET1234").expect("secret in source");
        let secret_boxes = &boxes[secret_pos..secret_pos + "SECRET1234".len()];
        let rx0 = secret_boxes
            .iter()
            .map(|b| b.bbox[0])
            .fold(f32::INFINITY, f32::min);
        let ry0 = secret_boxes
            .iter()
            .map(|b| b.bbox[1])
            .fold(f32::INFINITY, f32::min);
        let rx1 = secret_boxes
            .iter()
            .map(|b| b.bbox[2])
            .fold(f32::NEG_INFINITY, f32::max);
        let ry1 = secret_boxes
            .iter()
            .map(|b| b.bbox[3])
            .fold(f32::NEG_INFINITY, f32::max);

        let mut session = EditSession::open(src, &engine()).expect("open");
        session
            .set_redactions(&[WireRedaction {
                page: 1,
                x: rx0,
                y: ry0,
                width: rx1 - rx0,
                height: ry1 - ry0,
                verify_zero_residual: true,
            }])
            .expect("set redactions");
        let built = session.render(None, &engine()).expect("redacted build");

        let extracted = extract_page_text(&built.bytes, 0);
        assert!(extracted.contains("Public:"), "prefix kept: {extracted}");
        assert!(extracted.contains("End"), "suffix kept: {extracted}");
        assert!(
            extracted.contains("Unrelatedbottomline"),
            "other line kept: {extracted}"
        );
        assert!(
            !extracted.contains("SECRET1234"),
            "redacted secret must not be extractable: {extracted}"
        );
        let streams = all_decoded_streams_text(&built.bytes);
        assert!(
            !streams.contains("SECRET1234"),
            "secret bytes must be physically absent from decoded streams"
        );
        assert!(
            !built
                .bytes
                .windows(b"SECRET1234".len())
                .any(|w| w == b"SECRET1234"),
            "secret bytes must not survive anywhere in raw output bytes"
        );
    }

    #[test]
    fn redaction_on_tagged_pdf_forces_full_rewrite_leaving_zero_original_secret_bytes() {
        let src = make_text_pdf(&[(60.0, 720.0, "CONFIDENTIAL_SSN_999")], true);
        let mut session = EditSession::open(src, &engine()).expect("open tagged");
        session
            .set_redactions(&[WireRedaction {
                page: 1,
                x: 50.0,
                y: 710.0,
                width: 260.0,
                height: 30.0,
                verify_zero_residual: true,
            }])
            .expect("set redactions");
        let built = session.render(None, &engine()).expect("build redacted");
        assert!(
            !built
                .bytes
                .windows(b"CONFIDENTIAL_SSN_999".len())
                .any(|w| w == b"CONFIDENTIAL_SSN_999"),
            "tagged PDF redaction must not leave unredacted prefix bytes"
        );
        assert!(extract_page_text(&built.bytes, 0).is_empty());
    }

    #[test]
    fn nested_form_xobject_and_invisible_text_are_physically_redacted_with_zero_residual() {
        let mut pdf = Pdf::new();
        let cat = Ref::new(1);
        let pages = Ref::new(2);
        let font = Ref::new(3);
        let page = Ref::new(4);
        let form = Ref::new(5);
        let cs = Ref::new(6);
        let annot = Ref::new(7);

        pdf.catalog(cat).pages(pages);
        pdf.pages(pages).kids([page]).count(1);
        pdf.type1_font(font).base_font(WName(b"Helvetica"));

        let mut form_cs = Content::new();
        form_cs
            .begin_text()
            .set_font(WName(b"F1"), 12.0)
            .next_line(10.0, 10.0)
            .show(Str(b"XOBJ_SECRET"))
            .end_text();
        let form_bytes = form_cs.finish();
        let mut fx = pdf.form_xobject(form, &form_bytes);
        fx.bbox(Rect::new(0.0, 0.0, 200.0, 40.0));
        fx.resources().fonts().pair(WName(b"F1"), font);
        fx.finish();

        let mut page_cs = Content::new();
        page_cs
            .save_state()
            .transform([1.0, 0.0, 0.0, 1.0, 40.0, 600.0])
            .x_object(WName(b"FmSecret"))
            .restore_state();
        page_cs
            .begin_text()
            .set_text_rendering_mode(TextRenderingMode::Invisible)
            .set_font(WName(b"F1"), 12.0)
            .next_line(50.0, 610.0)
            .show(Str(b"HIDDEN_OCR"))
            .end_text();
        page_cs
            .begin_text()
            .set_text_rendering_mode(TextRenderingMode::Fill)
            .set_font(WName(b"F1"), 12.0)
            .next_line(50.0, 200.0)
            .show(Str(b"KEEP_VISIBLE"))
            .end_text();
        pdf.stream(cs, &page_cs.finish());

        let mut note = pdf.annotation(annot);
        note.subtype(pdf_writer::types::AnnotationType::Text)
            .rect(Rect::new(50.0, 600.0, 120.0, 625.0))
            .contents(TextStr("ANNOT_SECRET"))
            .page(page);
        note.finish();

        let mut p = pdf.page(page);
        p.parent(pages)
            .media_box(Rect::new(0.0, 0.0, 595.0, 842.0))
            .contents(cs)
            .annotations([annot]);
        {
            let mut res = p.resources();
            res.fonts().pair(WName(b"F1"), font);
            res.x_objects().pair(WName(b"FmSecret"), form);
            res.finish();
        }
        p.finish();
        let src = pdf.finish();

        let mut session = EditSession::open(src, &engine()).expect("open");
        session
            .set_redactions(&[WireRedaction {
                page: 1,
                x: 40.0,
                y: 595.0,
                width: 220.0,
                height: 45.0,
                verify_zero_residual: true,
            }])
            .expect("set redactions");
        let built = session.render(None, &engine()).expect("redacted");

        let extracted = extract_page_text(&built.bytes, 0);
        assert!(extracted.contains("KEEP_VISIBLE"), "{extracted}");
        assert!(!extracted.contains("XOBJ_SECRET"), "{extracted}");
        assert!(!extracted.contains("HIDDEN_OCR"), "{extracted}");
        assert!(
            !built
                .bytes
                .windows(b"ANNOT_SECRET".len())
                .any(|w| w == b"ANNOT_SECRET"),
            "annotation inside redacted rect must be stripped"
        );
    }

    #[test]
    fn verify_zero_residual_fails_closed_when_text_remains_in_region() {
        let unredacted = make_text_pdf(&[(50.0, 700.0, "STILL_HERE")], false);
        let deadline = Deadline::after(Duration::from_secs(10));
        let err = verify_zero_residual_redactions(
            &unredacted,
            &[WireRedaction {
                page: 1,
                x: 40.0,
                y: 690.0,
                width: 150.0,
                height: 30.0,
                verify_zero_residual: true,
            }],
            &deadline,
        )
        .expect_err("unredacted PDF must fail residual verification");
        assert_eq!(err, MSG_RESIDUAL_DETECTED);
    }

    #[test]
    fn adversarial_redaction_bounds_fail_closed() {
        let bad_cases = [
            WireRedaction {
                page: 0,
                x: 10.0,
                y: 10.0,
                width: 50.0,
                height: 20.0,
                verify_zero_residual: true,
            },
            WireRedaction {
                page: 1,
                x: f32::NAN,
                y: 10.0,
                width: 50.0,
                height: 20.0,
                verify_zero_residual: true,
            },
            WireRedaction {
                page: 1,
                x: 10.0,
                y: f32::INFINITY,
                width: 50.0,
                height: 20.0,
                verify_zero_residual: true,
            },
            WireRedaction {
                page: 1,
                x: 10.0,
                y: 10.0,
                width: 0.0,
                height: 20.0,
                verify_zero_residual: true,
            },
            WireRedaction {
                page: 1,
                x: 10.0,
                y: 10.0,
                width: 50.0,
                height: -5.0,
                verify_zero_residual: true,
            },
            WireRedaction {
                page: 1,
                x: 200_000.0,
                y: 10.0,
                width: 50.0,
                height: 20.0,
                verify_zero_residual: true,
            },
        ];
        for bad in bad_cases {
            assert_eq!(parse_redactions(&[bad]).unwrap_err(), MSG_REDACT_REGION);
        }
        let too_many = vec![
            WireRedaction {
                page: 1,
                x: 10.0,
                y: 10.0,
                width: 10.0,
                height: 10.0,
                verify_zero_residual: true,
            };
            MAX_REDACTION_REGIONS + 1
        ];
        assert!(parse_redactions(&too_many).is_err());

        let src = make_text_pdf(&[(50.0, 700.0, "Hello")], false);
        let mut session = EditSession::open(src, &engine()).unwrap();
        assert!(
            session
                .set_redactions(&[WireRedaction {
                    page: 2,
                    x: 10.0,
                    y: 10.0,
                    width: 20.0,
                    height: 20.0,
                    verify_zero_residual: true,
                }])
                .is_err(),
            "page past document page count must fail closed"
        );
    }

    #[test]
    fn redaction_strips_acroform_widgets_and_carried_annotations_inside_region() {
        use pdf_writer::types::{AnnotationFlags, AnnotationType, FieldType};

        let mut pdf = Pdf::new();
        let cat = Ref::new(1);
        let pages = Ref::new(2);
        let font = Ref::new(3);
        let page = Ref::new(4);
        let cs = Ref::new(5);
        let w_secret = Ref::new(6);
        let w_secret_ap = Ref::new(7);
        let w_keep = Ref::new(8);
        let ft_secret = Ref::new(9);
        let ft_secret_ap = Ref::new(10);
        let ft_keep = Ref::new(11);

        {
            let mut c = pdf.catalog(cat);
            c.pages(pages);
            c.form()
                .fields([w_secret, w_keep])
                .default_appearance(Str(b"/F1 10 Tf 0 g"));
        }
        pdf.pages(pages).kids([page]).count(1);
        pdf.type1_font(font).base_font(WName(b"Helvetica"));

        let mut page_cs = Content::new();
        page_cs
            .begin_text()
            .set_font(WName(b"F1"), 12.0)
            .next_line(50.0, 200.0)
            .show(Str(b"KEEP_OUTSIDE_TEXT"))
            .end_text();
        pdf.stream(cs, &page_cs.finish());

        // Confidential /Tx AcroForm widget inside redaction rect [40, 600, 260, 640]
        {
            let mut ap_cs = Content::new();
            ap_cs
                .begin_text()
                .set_font(WName(b"F1"), 10.0)
                .next_line(2.0, 4.0)
                .show(Str(b"SECRET_FORM_AP"))
                .end_text();
            let ap_bytes = ap_cs.finish();
            let mut fx = pdf.form_xobject(w_secret_ap, &ap_bytes);
            fx.bbox(Rect::new(0.0, 0.0, 200.0, 24.0));
            fx.resources().fonts().pair(WName(b"F1"), font);
            fx.finish();

            let mut f = pdf.form_field(w_secret);
            f.field_type(FieldType::Text)
                .partial_name(TextStr("ssn_field"))
                .text_value(TextStr("SECRET_FORM_SSN"))
                .vartext_default_appearance(Str(b"/F1 10 Tf 0 g"));
            let mut a = f.into_annotation();
            a.subtype(AnnotationType::Widget)
                .rect(Rect::new(50.0, 610.0, 250.0, 634.0))
                .flags(AnnotationFlags::PRINT)
                .page(page);
            a.appearance().normal().stream(w_secret_ap);
        }

        // Kept /Tx AcroForm widget outside redaction rect
        {
            let mut f = pdf.form_field(w_keep);
            f.field_type(FieldType::Text)
                .partial_name(TextStr("public_field"))
                .text_value(TextStr("KEEP_FORM_VALUE"))
                .vartext_default_appearance(Str(b"/F1 10 Tf 0 g"));
            f.into_annotation()
                .subtype(AnnotationType::Widget)
                .rect(Rect::new(50.0, 300.0, 250.0, 324.0))
                .flags(AnnotationFlags::PRINT)
                .page(page);
        }

        // Confidential carried FreeText annotation inside redaction rect with /AP stream
        {
            let mut ap_cs = Content::new();
            ap_cs
                .begin_text()
                .set_font(WName(b"F1"), 10.0)
                .next_line(2.0, 4.0)
                .show(Str(b"SECRET_FREETEXT_AP"))
                .end_text();
            let ap_bytes = ap_cs.finish();
            let mut fx = pdf.form_xobject(ft_secret_ap, &ap_bytes);
            fx.bbox(Rect::new(0.0, 0.0, 180.0, 24.0));
            fx.resources().fonts().pair(WName(b"F1"), font);
            fx.finish();

            let mut a = pdf.annotation(ft_secret);
            a.pair(WName(b"Subtype"), WName(b"FreeText"));
            a.rect(Rect::new(60.0, 605.0, 240.0, 629.0))
                .contents(TextStr("SECRET_FREETEXT_BODY"))
                .flags(AnnotationFlags::PRINT)
                .page(page);
            a.appearance().normal().stream(ft_secret_ap);
        }

        // Kept carried FreeText annotation outside redaction rect
        {
            let mut a = pdf.annotation(ft_keep);
            a.pair(WName(b"Subtype"), WName(b"FreeText"));
            a.rect(Rect::new(60.0, 350.0, 240.0, 374.0))
                .contents(TextStr("KEEP_FREETEXT_BODY"))
                .flags(AnnotationFlags::PRINT)
                .page(page);
        }

        let mut p = pdf.page(page);
        p.parent(pages)
            .media_box(Rect::new(0.0, 0.0, 595.0, 842.0))
            .contents(cs)
            .annotations([w_secret, w_keep, ft_secret, ft_keep]);
        p.resources().fonts().pair(WName(b"F1"), font);
        p.finish();
        let src = pdf.finish();

        let mut session = EditSession::open(src, &engine()).expect("open");
        session
            .set_redactions(&[WireRedaction {
                page: 1,
                x: 40.0,
                y: 600.0,
                width: 220.0,
                height: 40.0,
                verify_zero_residual: true,
            }])
            .expect("set redactions");
        let built = session.render(None, &engine()).expect("redacted");

        for secret in [
            b"SECRET_FORM_SSN".as_slice(),
            b"SECRET_FORM_AP".as_slice(),
            b"SECRET_FREETEXT_BODY".as_slice(),
            b"SECRET_FREETEXT_AP".as_slice(),
        ] {
            assert!(
                !built.bytes.windows(secret.len()).any(|w| w == secret),
                "redacted widget/carried annotation bytes leaked: {}",
                String::from_utf8_lossy(secret)
            );
        }

        let extracted = extract_page_text(&built.bytes, 0);
        assert!(extracted.contains("KEEP_OUTSIDE_TEXT"), "{extracted}");
        assert!(
            built
                .bytes
                .windows(b"KEEP_FORM_VALUE".len())
                .any(|w| w == b"KEEP_FORM_VALUE"),
            "non-overlapping form widget must be preserved"
        );
        assert!(
            built
                .bytes
                .windows(b"KEEP_FREETEXT_BODY".len())
                .any(|w| w == b"KEEP_FREETEXT_BODY"),
            "non-overlapping carried annotation must be preserved"
        );
    }
}
