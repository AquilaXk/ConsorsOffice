//! The byte protocol between the shell and its PDF worker process (PD-170).
//!
//! Everything that parses or rewrites a PDF that cannot be trusted runs in a child process of the
//! shell's own binary (`ConsorsOffice --pdf-edit-worker`, see `pdf_edit_worker.rs`). The child gets
//! bytes on its standard input and answers with bytes on its standard output: no window, no IPC,
//! no path, and it can be killed at any time. This file is the format of those bytes. It depends on
//! nothing but `std`, so the shell, the worker and the isolation tests share it.
//!
//! A frame is one tag byte, a little-endian `u32` length and that many payload bytes.
//!
//! * shell -> worker: [`REQ_INSPECT`] (the PDF), [`REQ_RENDER`] (the PDF, answered with the PNG of
//!   its first page), or [`REQ_BUILD`] (the plan, see [`BuildHead`]) followed by one [`SOURCE`]
//!   frame per PDF; later [`OVERLAY_REPLY`] / [`OVERLAY_FAIL`].
//! * worker -> shell: [`NEED_OVERLAY`] (the stamp and watermark are made by the shell, which owns
//!   the fonts), [`WARNING`] (one sentence about something of the original that the result does
//!   not keep, sent before the answer of a build), then exactly one of [`RES_OK`] and [`RES_ERR`].

use std::io::{self, Read, Write};

/// The argument that turns the shell binary into a worker.
pub const WORKER_ARG: &str = "--pdf-edit-worker";

pub const REQ_INSPECT: u8 = 1;
pub const REQ_BUILD: u8 = 2;
/// The first page of the PDF as a PNG for the start window's card (PD-179). The payload is the
/// length of a font file (`u32`, little-endian, may be 0), the font that draws the text of a PDF
/// that does not embed its Korean font, and the PDF.
pub const REQ_RENDER: u8 = 4;
/// Arbitrary page of the PDF as a bounded JPEG for the copilot vision input (PD-575). The payload
/// is the font length (`u32` LE), page index (`u32` LE, 0-based), longest side limit (`u32` LE),
/// the font bytes, and the PDF.
pub const REQ_RENDER_PAGE: u8 = 14;
/// Several builds of the same sources in one worker process (a split): the payload is a
/// [`BatchHead`], followed by the [`SOURCE`] frames. Each result comes as a [`BATCH_ITEM`] frame
/// and the worker ends with [`RES_OK`] (empty) or [`RES_ERR`].
pub const REQ_BUILD_BATCH: u8 = 15;

/// The largest font file the shell hands the worker (bytes).
pub const MAX_RENDER_FONT_BYTES: usize = 16 * 1_048_576;

/// Splits the payload of a [`REQ_RENDER`] request into the font file and the PDF.
pub fn split_render_request(payload: &[u8]) -> Option<(&[u8], &[u8])> {
    let len = u32::from_le_bytes(payload.get(..4)?.try_into().ok()?) as usize;
    if len > MAX_RENDER_FONT_BYTES {
        return None;
    }
    let rest = payload.get(4..)?;
    (len <= rest.len()).then(|| rest.split_at(len))
}

/// Splits the payload of a [`REQ_RENDER_PAGE`] request into `(font, page_index, max_side, pdf)`.
pub fn split_render_page_request(payload: &[u8]) -> Option<(&[u8], usize, u16, &[u8])> {
    if payload.len() < 12 {
        return None;
    }
    let len = u32::from_le_bytes(payload.get(..4)?.try_into().ok()?) as usize;
    let page = u32::from_le_bytes(payload.get(4..8)?.try_into().ok()?) as usize;
    let max_side = u32::from_le_bytes(payload.get(8..12)?.try_into().ok()?);
    let max_side = u16::try_from(max_side)
        .ok()
        .filter(|&s| (120..=2048).contains(&s))?;
    if len > MAX_RENDER_FONT_BYTES || page > 100_000 {
        return None;
    }
    let rest = payload.get(12..)?;
    if len > rest.len() {
        return None;
    }
    let (font, pdf) = rest.split_at(len);
    Some((font, page, max_side, pdf))
}
pub const SOURCE: u8 = 3;
pub const OVERLAY_REPLY: u8 = 5;
pub const OVERLAY_FAIL: u8 = 6;
pub const RES_OK: u8 = 10;
pub const RES_ERR: u8 = 11;
pub const NEED_OVERLAY: u8 = 12;
pub const WARNING: u8 = 13;
/// One finished build of a [`REQ_BUILD_BATCH`] request, preceded by its [`WARNING`] frames.
pub const BATCH_ITEM: u8 = 16;

/// Most warnings a build reports; a worker that sends more is not trusted.
pub const MAX_WARNINGS: usize = 16;
/// Longest warning (bytes); the worker cuts its sentences at this length.
pub const MAX_WARNING_BYTES: usize = 1024;

/// What a build made: the PDF, and a sentence for each thing of the original it could not keep.
#[derive(Default, PartialEq, Eq)]
pub struct Built {
    pub bytes: Vec<u8>,
    pub warnings: Vec<String>,
}

/// The size only: the bytes of a file never go into an assertion message or a log line.
impl std::fmt::Debug for Built {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Built")
            .field("bytes", &self.bytes.len())
            .field("warnings", &self.warnings)
            .finish()
    }
}

/// Largest frame either side accepts (bytes): a source or a result is at most 256 MiB.
pub const MAX_FRAME_BYTES: usize = 288 * 1_048_576;

/// Exit codes of a worker that stopped itself (any other code or a signal is an abnormal end).
pub const EXIT_MEMORY: i32 = 3;
pub const EXIT_DEADLINE: i32 = 4;

/// One page of the result: page `index` of source `source`, turned `turn` degrees (0, 90, 180 or
/// 270) more than it already is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PagePlan {
    pub source: usize,
    pub index: usize,
    pub turn: u16,
}

/// Which rendered PDF XObject the worker asks the shell to draw (`NEED_OVERLAY` byte 9).
#[repr(u8)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum OverlayKind {
    /// Page watermark only.
    Watermark = 0,
    /// First-page watermark and approval stamp.
    FirstPage = 1,
    /// Value-only appearance for an existing applicant `/Tx` widget.
    ApplicantField = 2,
    /// Value-only appearance for an existing department `/Tx` widget.
    DepartmentField = 3,
    /// Framed `"신청인: …"` appearance for a studio-added applicant `/Tx` widget.
    ApplicantLabeled = 4,
    /// Framed `"부서: …"` appearance for a studio-added department `/Tx` widget.
    DepartmentLabeled = 5,
    /// Value-only appearance for an existing generic `/Tx` widget, by index into `Overlay.fields`.
    GenericField(usize) = 6,
}

impl OverlayKind {
    fn tag(self) -> u8 {
        match self {
            Self::Watermark => 0,
            Self::FirstPage => 1,
            Self::ApplicantField => 2,
            Self::DepartmentField => 3,
            Self::ApplicantLabeled => 4,
            Self::DepartmentLabeled => 5,
            Self::GenericField(_) => 6,
        }
    }
}

/// Highlight or underline markup phrase requested by the PDF studio (PD-245).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WireMarkup {
    pub text: String,
    pub underline: bool,
    pub color: [u8; 3],
}

/// Interactive form field edits requested by the PDF studio (PD-245).
/// `None` leaves any existing field untouched; `Some("")` clears a matched field; `Some(v)` sets `/V`.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct WireForm {
    pub applicant: Option<String>,
    pub department: Option<String>,
}

/// One generic `/AcroForm` field edit by its displayed or PDF name (`/Tx`, `/Btn`, `/Ch`).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct WireFormField {
    pub name: String,
    pub value: String,
}

/// One physical redaction rectangle on a 1-based output page, in visible page coordinates (points,
/// crop box shifted to `(0, 0)`). Coordinates are always finite and bounded.
#[derive(Clone, Copy, Debug)]
pub struct WireRedaction {
    pub page: usize,
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    pub verify_zero_residual: bool,
}

impl WireRedaction {
    #[inline]
    fn norm_bits(v: f32) -> u32 {
        if v == 0.0 {
            0.0_f32.to_bits()
        } else {
            v.to_bits()
        }
    }
}

impl PartialEq for WireRedaction {
    fn eq(&self, other: &Self) -> bool {
        self.page == other.page
            && Self::norm_bits(self.x) == Self::norm_bits(other.x)
            && Self::norm_bits(self.y) == Self::norm_bits(other.y)
            && Self::norm_bits(self.width) == Self::norm_bits(other.width)
            && Self::norm_bits(self.height) == Self::norm_bits(other.height)
            && self.verify_zero_residual == other.verify_zero_residual
    }
}

impl Eq for WireRedaction {}

/// One freehand ink stroke annotation on a 1-based output page (ISO 32000-1 §12.5.6.13, PD-262).
/// Coordinates are in top-left viewport space (`0.0..=100_000.0`) and mapped to bottom-left PDF
/// page coordinates using optional `view_width`/`view_height` (or page dimensions when omitted).
#[derive(Clone, Debug)]
pub struct WireInkStroke {
    pub page: u32,
    pub color_rgb: [u8; 3],
    pub width: f32,
    pub points: Vec<[f32; 2]>,
    pub view_width: Option<f32>,
    pub view_height: Option<f32>,
}

impl WireInkStroke {
    #[inline]
    fn norm_bits(v: f32) -> u32 {
        if v == 0.0 {
            0.0_f32.to_bits()
        } else {
            v.to_bits()
        }
    }

    #[inline]
    fn opt_bits(v: Option<f32>) -> Option<u32> {
        v.map(Self::norm_bits)
    }
}

impl PartialEq for WireInkStroke {
    fn eq(&self, other: &Self) -> bool {
        self.page == other.page
            && self.color_rgb == other.color_rgb
            && Self::norm_bits(self.width) == Self::norm_bits(other.width)
            && Self::opt_bits(self.view_width) == Self::opt_bits(other.view_width)
            && Self::opt_bits(self.view_height) == Self::opt_bits(other.view_height)
            && self.points.len() == other.points.len()
            && self
                .points
                .iter()
                .zip(&other.points)
                .all(|(&[ax, ay], &[bx, by])| {
                    Self::norm_bits(ax) == Self::norm_bits(bx)
                        && Self::norm_bits(ay) == Self::norm_bits(by)
                })
    }
}

impl Eq for WireInkStroke {}

/// Makes the PDF of an overlay or widget appearance of `width` x `height` points.
/// The shell makes them: the worker process has no fonts and no files.
pub type OverlayMaker<'a> = dyn FnMut(f32, f32, OverlayKind) -> Result<Vec<u8>, String> + 'a;

/// Writes one frame whose payload is `parts` one after the other (no copy of the parts).
pub fn write_frame<W: Write + ?Sized>(out: &mut W, tag: u8, parts: &[&[u8]]) -> io::Result<()> {
    let total: usize = parts.iter().map(|p| p.len()).sum();
    let len = u32::try_from(total)
        .ok()
        .filter(|_| total <= MAX_FRAME_BYTES)
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "frame too large"))?;
    out.write_all(&[tag])?;
    out.write_all(&len.to_le_bytes())?;
    for part in parts {
        out.write_all(part)?;
    }
    out.flush()
}

/// Largest answer to a [`REQ_RENDER`] request (bytes): the card picture the shell accepts is at most
/// 1 MiB (`MAX_RENDERED_PNG_BYTES` in `preview/mod.rs`, which a test keeps within this), plus room
/// for what a PNG encoder adds.
pub const MAX_RENDER_RESPONSE_BYTES: usize = 1_048_576 + 16 * 1024;
/// Largest answer to a [`REQ_RENDER_PAGE`] request (bytes).
pub const MAX_RENDER_PAGE_RESPONSE_BYTES: usize = 2 * 1_048_576;

/// [`from_worker_cap`] for a render request: only the answer or a sentence, and the answer is a
/// small picture, not an edit's result of up to 256 MiB.
pub fn from_worker_render_cap(tag: u8) -> usize {
    match tag {
        RES_ERR => 4096,
        RES_OK => MAX_RENDER_RESPONSE_BYTES,
        _ => 0,
    }
}

/// [`from_worker_cap`] for a page render request (copilot vision page image).
pub fn from_worker_render_page_cap(tag: u8) -> usize {
    match tag {
        RES_ERR => 4096,
        RES_OK => MAX_RENDER_PAGE_RESPONSE_BYTES,
        _ => 0,
    }
}

/// Largest payload of each tag the shell accepts from a worker (0: the tag is not expected). A
/// worker that has been fed a crafted file is not trusted: it may ask for an overlay (nine
/// bytes), warn with a sentence, fail with a sentence, or answer; only the answer may be large.
pub fn from_worker_cap(tag: u8) -> usize {
    match tag {
        NEED_OVERLAY => 13,
        WARNING => MAX_WARNING_BYTES,
        RES_ERR => 4096,
        RES_OK | BATCH_ITEM => MAX_FRAME_BYTES,
        _ => 0,
    }
}

/// Largest [`BuildHead`] payload: 5,000 pages, overlay/form/redaction edits, and up to 65,536 ink points.
pub const MAX_BUILD_HEAD_BYTES: usize = 1024 * 1024;
/// Largest [`BatchHead`] payload: 200 files of 5,000 pages of 12 bytes plus the overlay texts.
pub const MAX_BATCH_HEAD_BYTES: usize = 16 * 1024 * 1024;

/// Largest payload of each tag the worker accepts from the shell.
pub fn from_shell_cap(tag: u8) -> usize {
    match tag {
        REQ_INSPECT | REQ_RENDER | REQ_RENDER_PAGE | SOURCE => MAX_FRAME_BYTES,
        REQ_BUILD => MAX_BUILD_HEAD_BYTES,
        REQ_BUILD_BATCH => MAX_BATCH_HEAD_BYTES,
        OVERLAY_REPLY => 16 * 1_048_576,
        OVERLAY_FAIL => 4096,
        _ => 0,
    }
}

/// Reads one frame whose payload may be at most `cap(tag)` bytes (checked on the header, before
/// anything is read). The payload buffer grows with what actually arrives, so a length that lies
/// costs nothing but the bytes that were sent.
pub fn read_frame<R: Read + ?Sized>(
    input: &mut R,
    cap: fn(u8) -> usize,
) -> io::Result<(u8, Vec<u8>)> {
    let mut head = [0u8; 5];
    input.read_exact(&mut head)?;
    let len = u32::from_le_bytes([head[1], head[2], head[3], head[4]]) as usize;
    let allowed = cap(head[0]).min(MAX_FRAME_BYTES);
    if allowed == 0 || len > allowed {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "frame too large",
        ));
    }
    let mut payload = Vec::new();
    let got = input.take(len as u64).read_to_end(&mut payload)?;
    if got != len {
        return Err(io::ErrorKind::UnexpectedEof.into());
    }
    Ok((head[0], payload))
}

/// Largest text field encoded in a [`BuildHead`] (bytes).
const MAX_HEAD_TEXT_BYTES: usize = 2048;
/// Most generic form field edits encoded in a [`BuildHead`].
const MAX_HEAD_FORM_FIELDS: usize = 2048;
/// Most physical redaction regions encoded in a [`BuildHead`].
const MAX_HEAD_REDACTIONS: usize = 256;
/// Maximum absolute coordinate/dimension accepted on the wire (points).
const MAX_HEAD_REDACT_COORD: f32 = 100_000.0;
/// Most freehand ink strokes encoded in a [`BuildHead`] (PD-262).
const MAX_HEAD_INK_STROKES: usize = 512;
/// Most points per freehand ink stroke encoded in a [`BuildHead`] (PD-262).
const MAX_HEAD_INK_POINTS_PER_STROKE: usize = 2_048;
/// Most cumulative points across all freehand ink strokes in a [`BuildHead`] (PD-262).
const MAX_HEAD_INK_TOTAL_POINTS: usize = 65_536;
/// Allowed ink stroke width range on the wire (points).
const MIN_HEAD_INK_WIDTH: f32 = 1.0;
const MAX_HEAD_INK_WIDTH: f32 = 24.0;
/// Maximum ink coordinate or viewport dimension accepted on the wire.
const MAX_HEAD_INK_COORD: f32 = 100_000.0;

/// The plan of a build, sent before the sources.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BuildHead {
    pub sources: usize,
    pub pages: Vec<PagePlan>,
    pub watermark: Option<String>,
    pub stamp: Option<String>,
    pub markup: Option<WireMarkup>,
    pub form: WireForm,
    pub fields: Vec<WireFormField>,
    pub redactions: Vec<WireRedaction>,
    pub ink_strokes: Vec<WireInkStroke>,
}

fn put_text(out: &mut Vec<u8>, text: &Option<String>) {
    match text {
        None => out.push(0),
        Some(text) => {
            out.push(1);
            out.extend_from_slice(&u32::try_from(text.len()).unwrap_or(0).to_le_bytes());
            out.extend_from_slice(text.as_bytes());
        }
    }
}

fn put_markup(out: &mut Vec<u8>, markup: &Option<WireMarkup>) {
    match markup {
        None => out.push(0),
        Some(m) => {
            out.push(1);
            out.extend_from_slice(&u32::try_from(m.text.len()).unwrap_or(0).to_le_bytes());
            out.extend_from_slice(m.text.as_bytes());
            out.push(u8::from(m.underline));
            out.extend_from_slice(&m.color);
        }
    }
}

struct OverlayHead {
    watermark: Option<String>,
    stamp: Option<String>,
    markup: Option<WireMarkup>,
    form: WireForm,
    fields: Vec<WireFormField>,
    redactions: Vec<WireRedaction>,
    ink_strokes: Vec<WireInkStroke>,
}

fn put_opt_f32(out: &mut Vec<u8>, value: Option<f32>) {
    match value {
        None => out.push(0),
        Some(v) => {
            out.push(1);
            out.extend_from_slice(&v.to_le_bytes());
        }
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "wire encoder writes all BuildHead overlay sections sequentially"
)]
fn put_overlay_head(
    out: &mut Vec<u8>,
    watermark: &Option<String>,
    stamp: &Option<String>,
    markup: &Option<WireMarkup>,
    form: &WireForm,
    fields: &[WireFormField],
    redactions: &[WireRedaction],
    ink_strokes: &[WireInkStroke],
) {
    put_text(out, watermark);
    put_text(out, stamp);
    put_markup(out, markup);
    put_text(out, &form.applicant);
    put_text(out, &form.department);
    out.extend_from_slice(
        &u32::try_from(fields.len())
            .unwrap_or(u32::MAX)
            .to_le_bytes(),
    );
    for field in fields {
        put_text(out, &Some(field.name.clone()));
        put_text(out, &Some(field.value.clone()));
    }
    out.extend_from_slice(
        &u32::try_from(redactions.len())
            .unwrap_or(u32::MAX)
            .to_le_bytes(),
    );
    for region in redactions {
        out.extend_from_slice(&u32::try_from(region.page).unwrap_or(u32::MAX).to_le_bytes());
        out.extend_from_slice(&region.x.to_le_bytes());
        out.extend_from_slice(&region.y.to_le_bytes());
        out.extend_from_slice(&region.width.to_le_bytes());
        out.extend_from_slice(&region.height.to_le_bytes());
        out.push(u8::from(region.verify_zero_residual));
    }
    out.extend_from_slice(
        &u32::try_from(ink_strokes.len())
            .unwrap_or(u32::MAX)
            .to_le_bytes(),
    );
    for stroke in ink_strokes {
        out.extend_from_slice(&stroke.page.to_le_bytes());
        out.extend_from_slice(&stroke.color_rgb);
        out.extend_from_slice(&stroke.width.to_le_bytes());
        put_opt_f32(out, stroke.view_width);
        put_opt_f32(out, stroke.view_height);
        out.extend_from_slice(
            &u32::try_from(stroke.points.len())
                .unwrap_or(u32::MAX)
                .to_le_bytes(),
        );
        for &[x, y] in &stroke.points {
            out.extend_from_slice(&x.to_le_bytes());
            out.extend_from_slice(&y.to_le_bytes());
        }
    }
}

fn read_opt_positive_coord(at: &mut Cursor<'_>) -> Option<Option<f32>> {
    match at.take(1)?[0] {
        0 => Some(None),
        1 => {
            let v = at.f32()?;
            if !v.is_finite() || v <= 0.0 || v > MAX_HEAD_INK_COORD {
                return None;
            }
            Some(Some(v))
        }
        _ => None,
    }
}

fn read_ink_strokes(at: &mut Cursor<'_>) -> Option<Vec<WireInkStroke>> {
    let ink_count = at.u32()? as usize;
    if ink_count > MAX_HEAD_INK_STROKES {
        return None;
    }
    let mut total_points = 0usize;
    let mut strokes = Vec::with_capacity(ink_count);
    for _ in 0..ink_count {
        let page = at.u32()?;
        let color_rgb: [u8; 3] = at.take(3)?.try_into().ok()?;
        let width = at.f32()?;
        let view_width = read_opt_positive_coord(at)?;
        let view_height = read_opt_positive_coord(at)?;
        let point_count = at.u32()? as usize;
        if page == 0
            || !width.is_finite()
            || !(MIN_HEAD_INK_WIDTH..=MAX_HEAD_INK_WIDTH).contains(&width)
            || point_count == 0
            || point_count > MAX_HEAD_INK_POINTS_PER_STROKE
        {
            return None;
        }
        total_points = total_points.checked_add(point_count)?;
        if total_points > MAX_HEAD_INK_TOTAL_POINTS {
            return None;
        }
        let mut points = Vec::with_capacity(point_count);
        for _ in 0..point_count {
            let x = at.f32()?;
            let y = at.f32()?;
            if !x.is_finite()
                || !y.is_finite()
                || !(0.0..=MAX_HEAD_INK_COORD).contains(&x)
                || !(0.0..=MAX_HEAD_INK_COORD).contains(&y)
            {
                return None;
            }
            points.push([
                if x == 0.0 { 0.0 } else { x },
                if y == 0.0 { 0.0 } else { y },
            ]);
        }
        strokes.push(WireInkStroke {
            page,
            color_rgb,
            width,
            points,
            view_width,
            view_height,
        });
    }
    Some(strokes)
}

fn read_overlay_head(at: &mut Cursor<'_>) -> Option<OverlayHead> {
    let watermark = at.text()?;
    let stamp = at.text()?;
    let markup = at.markup()?;
    let form = WireForm {
        applicant: at.text()?,
        department: at.text()?,
    };
    let field_count = at.u32()? as usize;
    if field_count > MAX_HEAD_FORM_FIELDS {
        return None;
    }
    let mut fields = Vec::with_capacity(field_count);
    for _ in 0..field_count {
        let name = at.text()??;
        let value = at.text()??;
        fields.push(WireFormField { name, value });
    }
    let redaction_count = at.u32()? as usize;
    if redaction_count > MAX_HEAD_REDACTIONS {
        return None;
    }
    let mut redactions = Vec::with_capacity(redaction_count);
    for _ in 0..redaction_count {
        let page = at.u32()? as usize;
        let x = at.f32()?;
        let y = at.f32()?;
        let width = at.f32()?;
        let height = at.f32()?;
        let verify_zero_residual = match at.take(1)?[0] {
            0 => false,
            1 => true,
            _ => return None,
        };
        if page == 0
            || !x.is_finite()
            || !y.is_finite()
            || !width.is_finite()
            || !height.is_finite()
            || width <= 0.0
            || height <= 0.0
            || x.abs() > MAX_HEAD_REDACT_COORD
            || y.abs() > MAX_HEAD_REDACT_COORD
            || width > MAX_HEAD_REDACT_COORD
            || height > MAX_HEAD_REDACT_COORD
        {
            return None;
        }
        redactions.push(WireRedaction {
            page,
            x: if x == 0.0 { 0.0 } else { x },
            y: if y == 0.0 { 0.0 } else { y },
            width,
            height,
            verify_zero_residual,
        });
    }
    let ink_strokes = read_ink_strokes(at)?;
    Some(OverlayHead {
        watermark,
        stamp,
        markup,
        form,
        fields,
        redactions,
        ink_strokes,
    })
}

fn encode_pages(out: &mut Vec<u8>, pages: &[PagePlan]) {
    for page in pages {
        out.extend_from_slice(&u32::try_from(page.source).unwrap_or(u32::MAX).to_le_bytes());
        out.extend_from_slice(&u32::try_from(page.index).unwrap_or(u32::MAX).to_le_bytes());
        out.extend_from_slice(&page.turn.to_le_bytes());
    }
}

fn decode_pages(at: &mut Cursor<'_>, count: usize, sources: usize) -> Option<Vec<PagePlan>> {
    let mut pages = Vec::with_capacity(count);
    for _ in 0..count {
        let (source, index) = (at.u32()? as usize, at.u32()? as usize);
        let turn = u16::from_le_bytes(at.take(2)?.try_into().ok()?);
        if source >= sources || turn % 90 != 0 || turn >= 360 {
            return None;
        }
        pages.push(PagePlan {
            source,
            index,
            turn,
        });
    }
    Some(pages)
}

impl BuildHead {
    pub fn encode(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(24 + self.pages.len() * 10);
        out.extend_from_slice(
            &u32::try_from(self.sources)
                .unwrap_or(u32::MAX)
                .to_le_bytes(),
        );
        out.extend_from_slice(
            &u32::try_from(self.pages.len())
                .unwrap_or(u32::MAX)
                .to_le_bytes(),
        );
        put_overlay_head(
            &mut out,
            &self.watermark,
            &self.stamp,
            &self.markup,
            &self.form,
            &self.fields,
            &self.redactions,
            &self.ink_strokes,
        );
        encode_pages(&mut out, &self.pages);
        out
    }

    /// Reads a head; `max_sources` and `max_pages` are checked before anything is allocated for
    /// them. `None` when the bytes are not a head.
    pub fn decode(bytes: &[u8], max_sources: usize, max_pages: usize) -> Option<Self> {
        let mut at = Cursor { bytes, at: 0 };
        let sources = at.u32()? as usize;
        let count = at.u32()? as usize;
        if sources > max_sources || count > max_pages {
            return None;
        }
        let overlay = read_overlay_head(&mut at)?;
        let pages = decode_pages(&mut at, count, sources)?;
        (at.at == bytes.len()).then_some(Self {
            sources,
            pages,
            watermark: overlay.watermark,
            stamp: overlay.stamp,
            markup: overlay.markup,
            form: overlay.form,
            fields: overlay.fields,
            redactions: overlay.redactions,
            ink_strokes: overlay.ink_strokes,
        })
    }
}

/// The plan of a batch build: several page lists of the same sources and overlay, built one after
/// another in one worker process.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BatchHead {
    pub sources: usize,
    pub jobs: Vec<Vec<PagePlan>>,
    /// Time the whole batch may take (milliseconds); the worker caps it at the split deadline.
    pub timeout_ms: u32,
    pub watermark: Option<String>,
    pub stamp: Option<String>,
    pub markup: Option<WireMarkup>,
    pub form: WireForm,
    pub fields: Vec<WireFormField>,
    pub redactions: Vec<WireRedaction>,
    pub ink_strokes: Vec<WireInkStroke>,
}

impl BatchHead {
    pub fn encode(&self) -> Vec<u8> {
        let total_pages: usize = self.jobs.iter().map(Vec::len).sum();
        let mut out = Vec::with_capacity(40 + self.jobs.len() * 4 + total_pages * 10);
        out.extend_from_slice(
            &u32::try_from(self.sources)
                .unwrap_or(u32::MAX)
                .to_le_bytes(),
        );
        out.extend_from_slice(
            &u32::try_from(self.jobs.len())
                .unwrap_or(u32::MAX)
                .to_le_bytes(),
        );
        out.extend_from_slice(&self.timeout_ms.to_le_bytes());
        put_overlay_head(
            &mut out,
            &self.watermark,
            &self.stamp,
            &self.markup,
            &self.form,
            &self.fields,
            &self.redactions,
            &self.ink_strokes,
        );
        for job in &self.jobs {
            out.extend_from_slice(&u32::try_from(job.len()).unwrap_or(u32::MAX).to_le_bytes());
            encode_pages(&mut out, job);
        }
        out
    }

    /// Reads a batch head; the source, job and per-job page counts are checked before anything is
    /// allocated for them. `None` when the bytes are not a batch head.
    pub fn decode(
        bytes: &[u8],
        max_sources: usize,
        max_jobs: usize,
        max_pages: usize,
    ) -> Option<Self> {
        let mut at = Cursor { bytes, at: 0 };
        let sources = at.u32()? as usize;
        let job_count = at.u32()? as usize;
        let timeout_ms = at.u32()?;
        if sources > max_sources || job_count > max_jobs {
            return None;
        }
        let overlay = read_overlay_head(&mut at)?;
        let mut jobs = Vec::with_capacity(job_count);
        for _ in 0..job_count {
            let count = at.u32()? as usize;
            if count > max_pages {
                return None;
            }
            jobs.push(decode_pages(&mut at, count, sources)?);
        }
        (at.at == bytes.len()).then_some(Self {
            sources,
            jobs,
            timeout_ms,
            watermark: overlay.watermark,
            stamp: overlay.stamp,
            markup: overlay.markup,
            form: overlay.form,
            fields: overlay.fields,
            redactions: overlay.redactions,
            ink_strokes: overlay.ink_strokes,
        })
    }
}

struct Cursor<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl<'a> Cursor<'a> {
    fn take(&mut self, n: usize) -> Option<&'a [u8]> {
        let end = self.at.checked_add(n)?;
        let slice = self.bytes.get(self.at..end)?;
        self.at = end;
        Some(slice)
    }

    fn u32(&mut self) -> Option<u32> {
        Some(u32::from_le_bytes(self.take(4)?.try_into().ok()?))
    }

    fn f32(&mut self) -> Option<f32> {
        Some(f32::from_le_bytes(self.take(4)?.try_into().ok()?))
    }

    fn text(&mut self) -> Option<Option<String>> {
        match self.take(1)?[0] {
            0 => Some(None),
            1 => {
                let len = self.u32()? as usize;
                if len > MAX_HEAD_TEXT_BYTES {
                    return None;
                }
                String::from_utf8(self.take(len)?.to_vec()).ok().map(Some)
            }
            _ => None,
        }
    }

    fn markup(&mut self) -> Option<Option<WireMarkup>> {
        match self.take(1)?[0] {
            0 => Some(None),
            1 => {
                let len = self.u32()? as usize;
                if len == 0 || len > MAX_HEAD_TEXT_BYTES {
                    return None;
                }
                let text = String::from_utf8(self.take(len)?.to_vec()).ok()?;
                let underline = match self.take(1)?[0] {
                    0 => false,
                    1 => true,
                    _ => return None,
                };
                let color: [u8; 3] = self.take(3)?.try_into().ok()?;
                Some(Some(WireMarkup {
                    text,
                    underline,
                    color,
                }))
            }
            _ => None,
        }
    }
}

/// A request for the overlay or widget appearance of `width` x `height` points.
pub fn encode_overlay_need(width: f32, height: f32, kind: OverlayKind) -> Vec<u8> {
    let mut out = Vec::with_capacity(13);
    out.extend_from_slice(&width.to_le_bytes());
    out.extend_from_slice(&height.to_le_bytes());
    out.push(kind.tag());
    if let OverlayKind::GenericField(index) = kind {
        out.extend_from_slice(&u32::try_from(index).unwrap_or(u32::MAX).to_le_bytes());
    }
    out
}

pub fn decode_overlay_need(bytes: &[u8]) -> Option<(f32, f32, OverlayKind)> {
    if bytes.len() != 9 && bytes.len() != 13 {
        return None;
    }
    let [a, b, c, d, e, f, g, h, s] = <[u8; 9]>::try_from(&bytes[..9]).ok()?;
    let (w, h) = (
        f32::from_le_bytes([a, b, c, d]),
        f32::from_le_bytes([e, f, g, h]),
    );
    let kind = match s {
        0 if bytes.len() == 9 => OverlayKind::Watermark,
        1 if bytes.len() == 9 => OverlayKind::FirstPage,
        2 if bytes.len() == 9 => OverlayKind::ApplicantField,
        3 if bytes.len() == 9 => OverlayKind::DepartmentField,
        4 if bytes.len() == 9 => OverlayKind::ApplicantLabeled,
        5 if bytes.len() == 9 => OverlayKind::DepartmentLabeled,
        6 if bytes.len() == 13 => {
            let index = u32::from_le_bytes(bytes[9..13].try_into().ok()?) as usize;
            if index >= MAX_HEAD_FORM_FIELDS {
                return None;
            }
            OverlayKind::GenericField(index)
        }
        _ => return None,
    };
    (w.is_finite() && h.is_finite() && w > 0.0 && h > 0.0).then_some((w, h, kind))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_round_trip_and_a_lying_length_costs_only_what_was_sent() {
        let mut wire = Vec::new();
        write_frame(&mut wire, REQ_INSPECT, &[b"ab", b"cd"]).unwrap();
        write_frame(&mut wire, RES_OK, &[]).unwrap();
        let mut input = &wire[..];
        assert_eq!(
            read_frame(&mut input, from_shell_cap).unwrap(),
            (REQ_INSPECT, b"abcd".to_vec())
        );
        assert_eq!(
            read_frame(&mut input, from_worker_cap).unwrap(),
            (RES_OK, Vec::new())
        );
        assert!(
            read_frame(&mut input, from_worker_cap).is_err(),
            "nothing left"
        );
        // A header that promises 100 MiB and delivers 3 bytes is an error, not an allocation.
        let mut lie = vec![RES_OK];
        lie.extend_from_slice(&(100u32 << 20).to_le_bytes());
        lie.extend_from_slice(b"abc");
        assert!(read_frame(&mut &lie[..], from_worker_cap).is_err());
        let mut huge = vec![RES_OK];
        huge.extend_from_slice(&u32::MAX.to_le_bytes());
        assert!(read_frame(&mut &huge[..], from_worker_cap).is_err());
    }

    #[test]
    fn a_worker_cannot_send_more_than_its_tag_allows() {
        let frame = |tag: u8, len: usize| {
            let mut wire = Vec::new();
            write_frame(&mut wire, tag, &[&vec![7u8; len]]).unwrap();
            wire
        };
        // The right size passes, one byte more does not; unknown tags never do.
        assert!(read_frame(&mut &frame(NEED_OVERLAY, 9)[..], from_worker_cap).is_ok());
        assert!(read_frame(&mut &frame(NEED_OVERLAY, 13)[..], from_worker_cap).is_ok());
        assert!(read_frame(&mut &frame(NEED_OVERLAY, 14)[..], from_worker_cap).is_err());
        assert!(read_frame(&mut &frame(WARNING, MAX_WARNING_BYTES)[..], from_worker_cap).is_ok());
        assert!(read_frame(
            &mut &frame(WARNING, MAX_WARNING_BYTES + 1)[..],
            from_worker_cap
        )
        .is_err());
        assert!(read_frame(&mut &frame(WARNING, 1)[..], from_shell_cap).is_err());
        assert!(read_frame(&mut &frame(RES_ERR, 4096)[..], from_worker_cap).is_ok());
        assert!(read_frame(&mut &frame(RES_ERR, 4097)[..], from_worker_cap).is_err());
        assert!(read_frame(&mut &frame(RES_OK, 1 << 20)[..], from_worker_cap).is_ok());
        assert!(read_frame(&mut &frame(BATCH_ITEM, 1 << 20)[..], from_worker_cap).is_ok());
        let mut over = vec![BATCH_ITEM];
        over.extend_from_slice(&u32::try_from(MAX_FRAME_BYTES + 1).unwrap().to_le_bytes());
        assert!(read_frame(&mut &over[..], from_worker_cap).is_err());
        assert!(read_frame(&mut &frame(OVERLAY_REPLY, 1)[..], from_worker_cap).is_err());
        assert!(read_frame(&mut &frame(99, 0)[..], from_worker_cap).is_err());
        // The answer to a render request is a card picture: far less than an edit's result.
        let render =
            |tag: u8, len: usize| read_frame(&mut &frame(tag, len)[..], from_worker_render_cap);
        assert!(render(RES_OK, MAX_RENDER_RESPONSE_BYTES).is_ok());
        assert!(render(RES_OK, MAX_RENDER_RESPONSE_BYTES + 1).is_err());
        assert!(render(RES_OK, 2 << 20).is_err());
        assert!(render(RES_ERR, 4096).is_ok());
        assert!(render(RES_ERR, 4097).is_err());
        assert!(
            render(NEED_OVERLAY, 9).is_err(),
            "a render never asks for an overlay"
        );
        // The same for what the worker takes from the shell.
        assert!(read_frame(
            &mut &frame(REQ_BUILD, MAX_BUILD_HEAD_BYTES)[..],
            from_shell_cap
        )
        .is_ok());
        assert!(read_frame(
            &mut &frame(REQ_BUILD, MAX_BUILD_HEAD_BYTES + 1)[..],
            from_shell_cap
        )
        .is_err());
        assert!(read_frame(
            &mut &frame(REQ_BUILD_BATCH, MAX_BATCH_HEAD_BYTES)[..],
            from_shell_cap
        )
        .is_ok());
        assert!(read_frame(
            &mut &frame(REQ_BUILD_BATCH, MAX_BATCH_HEAD_BYTES + 1)[..],
            from_shell_cap
        )
        .is_err());
        assert!(read_frame(&mut &frame(RES_OK, 1)[..], from_shell_cap).is_err());
    }

    #[test]
    fn a_build_head_round_trips_and_bad_heads_are_refused() {
        let head = BuildHead {
            sources: 2,
            pages: vec![
                PagePlan {
                    source: 0,
                    index: 3,
                    turn: 90,
                },
                PagePlan {
                    source: 1,
                    index: 0,
                    turn: 0,
                },
            ],
            watermark: Some("대외비".into()),
            stamp: None,
            markup: Some(WireMarkup {
                text: "제1조".into(),
                underline: true,
                color: [255, 235, 59],
            }),
            form: WireForm {
                applicant: Some("홍길동".into()),
                department: Some(String::new()),
            },
            fields: vec![WireFormField {
                name: "계약 번호".into(),
                value: "2026-043".into(),
            }],
            redactions: vec![WireRedaction {
                page: 1,
                x: 40.0,
                y: 700.0,
                width: 120.0,
                height: 24.0,
                verify_zero_residual: true,
            }],
            ink_strokes: vec![WireInkStroke {
                page: 1,
                color_rgb: [220, 38, 38],
                width: 3.5,
                points: vec![[12.0, 24.0], [100.0, 140.0]],
                view_width: Some(595.0),
                view_height: Some(842.0),
            }],
        };
        let bytes = head.encode();
        assert_eq!(BuildHead::decode(&bytes, 64, 5000), Some(head.clone()));
        assert_eq!(BuildHead::decode(&bytes, 1, 5000), None, "too many sources");
        assert_eq!(BuildHead::decode(&bytes, 64, 1), None, "too many pages");
        assert_eq!(
            BuildHead::decode(&bytes[..bytes.len() - 1], 64, 5000),
            None,
            "cut"
        );
        let mut extra = bytes.clone();
        extra.push(0);
        assert_eq!(BuildHead::decode(&extra, 64, 5000), None, "trailing bytes");
        let mut bad_source = head;
        bad_source.pages[1].source = 2;
        assert_eq!(BuildHead::decode(&bad_source.encode(), 64, 5000), None);
        let mut bad_turn = bytes.clone();
        let n = bad_turn.len();
        bad_turn[n - 2] = 45;
        assert_eq!(BuildHead::decode(&bad_turn, 64, 5000), None);
        assert_eq!(BuildHead::decode(&[], 64, 5000), None);
        assert_eq!(BuildHead::decode(&[0xff; 64], 64, 5000), None);
    }

    #[test]
    fn a_batch_head_round_trips_and_checks_its_limits() {
        let page = |index| PagePlan {
            source: 0,
            index,
            turn: 0,
        };
        let head = BatchHead {
            sources: 1,
            jobs: vec![vec![page(0)], vec![page(1), page(2)]],
            timeout_ms: 60_000,
            watermark: Some("대외비".into()),
            stamp: Some("승인".into()),
            markup: Some(WireMarkup {
                text: "제1조".into(),
                underline: false,
                color: [1, 2, 3],
            }),
            form: WireForm {
                applicant: Some("홍길동".into()),
                department: None,
            },
            fields: vec![WireFormField {
                name: "A".into(),
                value: "B".into(),
            }],
            redactions: Vec::new(),
            ink_strokes: vec![WireInkStroke {
                page: 1,
                color_rgb: [37, 99, 235],
                width: 2.0,
                points: vec![[10.0, 10.0], [50.0, 50.0]],
                view_width: None,
                view_height: None,
            }],
        };
        let bytes = head.encode();
        assert_eq!(BatchHead::decode(&bytes, 64, 200, 5000), Some(head.clone()));
        assert_eq!(BatchHead::decode(&bytes, 0, 200, 5000), None, "sources");
        assert_eq!(BatchHead::decode(&bytes, 64, 1, 5000), None, "jobs");
        assert_eq!(BatchHead::decode(&bytes, 64, 200, 1), None, "pages");
        assert_eq!(
            BatchHead::decode(&bytes[..bytes.len() - 1], 64, 200, 5000),
            None
        );
        let mut extra = bytes.clone();
        extra.push(0);
        assert_eq!(BatchHead::decode(&extra, 64, 200, 5000), None);
        assert_eq!(BatchHead::decode(&[], 64, 200, 5000), None);
    }

    #[test]
    fn overlay_needs_are_checked() {
        let bytes = encode_overlay_need(595.0, 842.0, OverlayKind::FirstPage);
        assert_eq!(
            decode_overlay_need(&bytes),
            Some((595.0, 842.0, OverlayKind::FirstPage))
        );
        for kind in [
            OverlayKind::Watermark,
            OverlayKind::ApplicantField,
            OverlayKind::DepartmentField,
            OverlayKind::ApplicantLabeled,
            OverlayKind::DepartmentLabeled,
            OverlayKind::GenericField(7),
        ] {
            let encoded = encode_overlay_need(120.0, 20.0, kind);
            assert_eq!(decode_overlay_need(&encoded), Some((120.0, 20.0, kind)));
        }
        assert_eq!(
            decode_overlay_need(&encode_overlay_need(
                120.0,
                20.0,
                OverlayKind::GenericField(1)
            ))
            .map(|v| v.2),
            Some(OverlayKind::GenericField(1))
        );
        let mut generic = encode_overlay_need(120.0, 20.0, OverlayKind::GenericField(1));
        assert_eq!(generic.len(), 13);
        generic[8] = 5;
        assert_eq!(
            decode_overlay_need(&generic),
            None,
            "index requires GenericField tag"
        );
        generic[8] = 6;
        generic[12] = 0xff;
        generic[11] = 0xff;
        assert_eq!(decode_overlay_need(&generic), None, "oversized index");
        assert_eq!(
            decode_overlay_need(&encode_overlay_need(f32::NAN, 1.0, OverlayKind::Watermark)),
            None
        );
        assert_eq!(
            decode_overlay_need(&encode_overlay_need(0.0, 1.0, OverlayKind::Watermark)),
            None
        );
        let mut unknown = bytes.clone();
        unknown[8] = 6;
        assert_eq!(decode_overlay_need(&unknown), None);
        assert_eq!(decode_overlay_need(&bytes[..8]), None);
    }
    #[test]
    fn render_page_request_splits_font_page_limit_and_pdf() {
        let mut payload = Vec::new();
        let font = b"font-bytes";
        payload.extend_from_slice(&(font.len() as u32).to_le_bytes());
        payload.extend_from_slice(&7u32.to_le_bytes());
        payload.extend_from_slice(&900u32.to_le_bytes());
        payload.extend_from_slice(font);
        payload.extend_from_slice(b"%PDF-1.7");
        let (f, page, side, pdf) = split_render_page_request(&payload).unwrap();
        assert_eq!(f, font);
        assert_eq!(page, 7);
        assert_eq!(side, 900);
        assert_eq!(pdf, b"%PDF-1.7");
        assert!(
            split_render_page_request(&payload[..11]).is_none(),
            "short head"
        );
        let mut bad_side = payload.clone();
        bad_side[8..12].copy_from_slice(&4096u32.to_le_bytes());
        assert!(split_render_page_request(&bad_side).is_none(), "side bound");
        let mut bad_len = payload.clone();
        bad_len[..4].copy_from_slice(&100u32.to_le_bytes());
        assert!(
            split_render_page_request(&bad_len).is_none(),
            "font longer than payload"
        );
        assert_eq!(from_shell_cap(REQ_RENDER_PAGE), MAX_FRAME_BYTES);
        assert_eq!(
            from_worker_render_page_cap(RES_OK),
            MAX_RENDER_PAGE_RESPONSE_BYTES
        );
        assert_eq!(from_worker_render_page_cap(WARNING), 0);
    }

    #[test]
    fn wire_ink_strokes_reject_over_limit_and_hostile_values_on_decode() {
        let valid = WireInkStroke {
            page: 1,
            color_rgb: [220, 38, 38],
            width: 3.0,
            points: vec![[10.0, 20.0], [30.0, 40.0]],
            view_width: Some(595.0),
            view_height: Some(842.0),
        };
        let make_head = |strokes: Vec<WireInkStroke>| BuildHead {
            sources: 1,
            pages: vec![PagePlan {
                source: 0,
                index: 0,
                turn: 0,
            }],
            watermark: None,
            stamp: None,
            markup: None,
            form: WireForm::default(),
            fields: Vec::new(),
            redactions: Vec::new(),
            ink_strokes: strokes,
        };
        let ok_bytes = make_head(vec![valid.clone()]).encode();
        assert!(BuildHead::decode(&ok_bytes, 64, 5000).is_some());

        // > 512 strokes rejected
        assert!(BuildHead::decode(
            &make_head(vec![valid.clone(); MAX_HEAD_INK_STROKES + 1]).encode(),
            64,
            5000
        )
        .is_none());
        // > 2,048 points rejected
        let mut too_many_pts = valid.clone();
        too_many_pts.points = vec![[1.0, 2.0]; MAX_HEAD_INK_POINTS_PER_STROKE + 1];
        assert!(BuildHead::decode(&make_head(vec![too_many_pts]).encode(), 64, 5000).is_none());
        // page 0, bad width, NaN/negative/huge coord, empty points rejected
        let mut bad_cases = Vec::new();
        let mut c = valid.clone();
        c.page = 0;
        bad_cases.push(c);
        let mut c = valid.clone();
        c.width = 0.0;
        bad_cases.push(c);
        let mut c = valid.clone();
        c.width = 100.0;
        bad_cases.push(c);
        let mut c = valid.clone();
        c.points = Vec::new();
        bad_cases.push(c);
        let mut c = valid.clone();
        c.points = vec![[f32::NAN, 1.0]];
        bad_cases.push(c);
        let mut c = valid.clone();
        c.points = vec![[-1.0, 1.0]];
        bad_cases.push(c);
        let mut c = valid.clone();
        c.points = vec![[MAX_HEAD_INK_COORD + 1.0, 1.0]];
        bad_cases.push(c);
        let mut c = valid;
        c.view_width = Some(0.0);
        bad_cases.push(c);
        for bad in bad_cases {
            assert!(
                BuildHead::decode(&make_head(vec![bad]).encode(), 64, 5000).is_none(),
                "hostile ink head must fail decode"
            );
        }
    }
}
