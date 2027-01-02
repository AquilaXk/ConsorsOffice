//! The PDF worker process (PD-170): `ConsorsOffice --pdf-edit-worker`.
//!
//! It is started by `pdf_edit_supervisor.rs`, before anything of the shell exists: no window, no
//! IPC, no plugin. It reads one request from its standard input (`pdf_edit_wire.rs`), does it with
//! the PDF reader and writer (`pdf_edit_inspect.rs`, `pdf_edit_build.rs`) or the page renderer
//! (`pdf_first_page.rs`, PD-179), writes the answer to its
//! standard output and exits. It is given bytes and returns bytes: a path never reaches it, and
//! the stamp and watermark forms it needs come from the shell as bytes too (the shell owns the
//! fonts).
//!
//! The shell kills it at the deadline or at the memory limit. It also watches itself, so that a
//! shell that is slow to look, or gone, does not leave it running: past the deadline or the
//! resident memory limit it exits with a code that says which.

use crate::pdf_edit_budget::{
    Deadline, MAX_CHILD_ADDRESS_SPACE_BYTES, MAX_CHILD_RSS_BYTES, MAX_PAGES, MAX_SESSION_BYTES,
    MAX_SOURCES, MAX_SOURCE_BYTES, MAX_SPLIT_FILES, MEMORY_POLL, MSG_PANIC, MSG_TIMEOUT,
    SPLIT_DEADLINE, WORKER_GRACE, WORKER_STACK_BYTES, WORK_DEADLINE,
};
use crate::pdf_edit_build::build;
use crate::pdf_edit_inspect::inspect;
use crate::pdf_edit_os::{limit_own_address_space, own_resident_bytes};
use crate::pdf_edit_overlay::{
    parse_form, parse_form_fields, parse_ink_strokes, parse_redactions, Overlay, MSG_MARKUP_TEXT,
};
use crate::pdf_edit_wire::{
    from_shell_cap, read_frame, split_render_page_request, split_render_request, write_frame,
    BatchHead, BuildHead, Built, OverlayKind, WireForm, WireFormField, WireInkStroke, WireMarkup,
    WireRedaction, BATCH_ITEM, EXIT_DEADLINE, EXIT_MEMORY, NEED_OVERLAY, OVERLAY_REPLY, REQ_BUILD,
    REQ_BUILD_BATCH, REQ_INSPECT, REQ_RENDER, REQ_RENDER_PAGE, RES_ERR, RES_OK, SOURCE, WARNING,
};
use crate::pdf_first_page::{first_page_png, render_page_jpeg};
use std::io::{self, Read, Write};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// Runs the worker and returns the process exit code.
pub fn run() -> i32 {
    crate::pdf_edit_os::watch_parent_death();
    limit_own_address_space(MAX_CHILD_ADDRESS_SPACE_BYTES);
    let watch_until = Arc::new(Mutex::new(Instant::now() + WORK_DEADLINE));
    watch_self(Arc::clone(&watch_until));
    let work = std::thread::Builder::new()
        .name("pdf-edit-worker".to_string())
        .stack_size(WORKER_STACK_BYTES)
        .spawn(move || {
            let (stdin, stdout) = (io::stdin(), io::stdout());
            let (mut input, mut output) = (stdin.lock(), io::BufWriter::new(stdout.lock()));
            let outcome = catch_unwind(AssertUnwindSafe(|| {
                serve(&mut input, &mut output, &watch_until)
            }));
            if outcome.is_err() {
                let _ = write_frame(&mut output, RES_ERR, &[MSG_PANIC.as_bytes()]);
            }
            let _ = output.flush();
            outcome.is_ok_and(|done| done.is_ok())
        });
    match work.map(std::thread::JoinHandle::join) {
        Ok(Ok(true)) => 0,
        _ => 1,
    }
}

/// Ends the process when it has run past the current deadline or holds too much memory.
fn watch_self(until: Arc<Mutex<Instant>>) {
    let _ = std::thread::Builder::new()
        .name("pdf-edit-watch".to_string())
        .spawn(move || loop {
            std::thread::sleep(MEMORY_POLL);
            let deadline = *until.lock().unwrap_or_else(|err| err.into_inner());
            if Instant::now() > deadline + WORKER_GRACE {
                std::process::exit(EXIT_DEADLINE);
            }
            if own_resident_bytes().is_some_and(|rss| rss > MAX_CHILD_RSS_BYTES) {
                std::process::exit(EXIT_MEMORY);
            }
        });
}

fn set_watch_until(watch_until: &Mutex<Instant>, until: Instant) {
    *watch_until.lock().unwrap_or_else(|err| err.into_inner()) = until;
}

/// Reads one request and writes its answer.
fn serve(
    input: &mut impl Read,
    output: &mut impl Write,
    watch_until: &Mutex<Instant>,
) -> io::Result<()> {
    let deadline = Deadline::after(WORK_DEADLINE);
    let (tag, payload) = read_frame(input, from_shell_cap)?;
    if tag == REQ_BUILD_BATCH {
        return batch_request(&payload, input, output, watch_until);
    }
    let answer = match tag {
        REQ_INSPECT => inspect(&Arc::new(payload), &deadline).map(|info| Built {
            bytes: u32::try_from(info.pages)
                .unwrap_or(u32::MAX)
                .to_le_bytes()
                .to_vec(),
            warnings: Vec::new(),
        }),
        REQ_RENDER => render_request(&payload, &deadline).map(|bytes| Built {
            bytes,
            warnings: Vec::new(),
        }),
        REQ_RENDER_PAGE => render_page_request(&payload, &deadline).map(|bytes| Built {
            bytes,
            warnings: Vec::new(),
        }),
        REQ_BUILD => build_request(&payload, input, output, &deadline),
        _ => Err(MSG_PANIC.to_string()),
    };
    match answer {
        Ok(built) => {
            for warning in &built.warnings {
                write_frame(output, WARNING, &[warning.as_bytes()])?;
            }
            write_frame(output, RES_OK, &[&built.bytes])
        }
        Err(message) => write_frame(output, RES_ERR, &[message.as_bytes()]),
    }
}

/// A first-page render: the font file and the PDF are in the payload.
fn render_request(payload: &[u8], deadline: &Deadline) -> Result<Vec<u8>, String> {
    let (font, pdf) = split_render_request(payload).ok_or_else(bad_request)?;
    let font = (!font.is_empty()).then(|| font.to_vec());
    first_page_png(&Arc::new(pdf.to_vec()), font, deadline)
}

/// A bounded page render for copilot vision (PD-575): font, page index, max side and the PDF.
fn render_page_request(payload: &[u8], deadline: &Deadline) -> Result<Vec<u8>, String> {
    let (font, page_index, max_side, pdf) =
        split_render_page_request(payload).ok_or_else(bad_request)?;
    let font = (!font.is_empty()).then(|| font.to_vec());
    render_page_jpeg(
        &Arc::new(pdf.to_vec()),
        font,
        page_index,
        max_side,
        deadline,
    )
}

/// Reads and validates the [`SOURCE`] frames that follow a build head.
fn read_sources(input: &mut impl Read, count: usize) -> Result<Vec<Arc<Vec<u8>>>, String> {
    let mut sources = Vec::with_capacity(count);
    let mut held = 0usize;
    for _ in 0..count {
        let (tag, bytes) = read_frame(input, from_shell_cap).map_err(|_| bad_request())?;
        held = held.saturating_add(bytes.len());
        if tag != SOURCE || bytes.len() > MAX_SOURCE_BYTES || held > MAX_SESSION_BYTES {
            return Err(bad_request());
        }
        sources.push(Arc::new(bytes));
    }
    Ok(sources)
}

/// The overlay a build head describes, with the same text checks as the editor.
fn overlay_from_parts(
    watermark: Option<&str>,
    stamp: Option<&str>,
    markup: Option<&WireMarkup>,
    form: &WireForm,
    fields: &[WireFormField],
    redactions: &[WireRedaction],
    ink_strokes: &[WireInkStroke],
) -> Result<Overlay, String> {
    let mut overlay = Overlay::new(watermark, stamp)?;
    if let Some(markup) = markup {
        let trimmed = markup.text.trim();
        if trimmed.is_empty()
            || trimmed.chars().count() > crate::pdf_edit_budget::MAX_MARKUP_CHARS
            || trimmed.chars().any(char::is_control)
        {
            return Err(MSG_MARKUP_TEXT.to_string());
        }
        overlay.markup = Some(WireMarkup {
            text: trimmed.to_string(),
            underline: markup.underline,
            color: markup.color,
        });
    }
    overlay.form = parse_form(form.applicant.as_deref(), form.department.as_deref())?;
    overlay.fields = parse_form_fields(fields)?;
    overlay.redactions = parse_redactions(redactions)?;
    overlay.ink_strokes = parse_ink_strokes(ink_strokes)?;
    Ok(overlay)
}

/// A build: the head is in `head`, the sources follow on the input. The overlays are asked of the
/// shell on the output and answered on the input.
fn build_request(
    head: &[u8],
    input: &mut impl Read,
    output: &mut impl Write,
    deadline: &Deadline,
) -> Result<Built, String> {
    let head = BuildHead::decode(head, MAX_SOURCES, MAX_PAGES).ok_or_else(bad_request)?;
    let sources = read_sources(input, head.sources)?;
    let overlay = overlay_from_parts(
        head.watermark.as_deref(),
        head.stamp.as_deref(),
        head.markup.as_ref(),
        &head.form,
        &head.fields,
        &head.redactions,
        &head.ink_strokes,
    )?;
    let mut ask = |width: f32, height: f32, kind: OverlayKind| -> Result<Vec<u8>, String> {
        let need = crate::pdf_edit_wire::encode_overlay_need(width, height, kind);
        write_frame(output, NEED_OVERLAY, &[&need]).map_err(|_| bad_request())?;
        match read_frame(input, from_shell_cap) {
            Ok((OVERLAY_REPLY, pdf)) => Ok(pdf),
            Ok((_, message)) => Err(String::from_utf8_lossy(&message).into_owned()),
            Err(_) => Err(bad_request()),
        }
    };
    build(&sources, &head.pages, &overlay, &mut ask, deadline)
}

/// Several builds of the same sources in one worker process: the sources are read once and every
/// finished PDF is sent as its own [`BATCH_ITEM`] frame as soon as it exists. An error after some
/// items ends the request with [`RES_ERR`] (the shell removes what it already wrote).
fn batch_request(
    payload: &[u8],
    input: &mut impl Read,
    output: &mut impl Write,
    watch_until: &Mutex<Instant>,
) -> io::Result<()> {
    let Some(head) = BatchHead::decode(payload, MAX_SOURCES, MAX_SPLIT_FILES, MAX_PAGES) else {
        return write_frame(output, RES_ERR, &[bad_request().as_bytes()]);
    };
    let total = Duration::from_millis(u64::from(head.timeout_ms)).min(SPLIT_DEADLINE);
    let started = Instant::now();
    set_watch_until(watch_until, started + total);
    let sources = match read_sources(input, head.sources) {
        Ok(sources) => sources,
        Err(message) => return write_frame(output, RES_ERR, &[message.as_bytes()]),
    };
    let overlay = match overlay_from_parts(
        head.watermark.as_deref(),
        head.stamp.as_deref(),
        head.markup.as_ref(),
        &head.form,
        &head.fields,
        &head.redactions,
        &head.ink_strokes,
    ) {
        Ok(overlay) => overlay,
        Err(message) => return write_frame(output, RES_ERR, &[message.as_bytes()]),
    };
    for pages in &head.jobs {
        let remaining = total.saturating_sub(started.elapsed());
        if remaining.is_zero() {
            return write_frame(output, RES_ERR, &[MSG_TIMEOUT.as_bytes()]);
        }
        let limit = WORK_DEADLINE.min(remaining);
        set_watch_until(watch_until, Instant::now() + limit);
        let built = {
            let mut ask = |width: f32, height: f32, kind: OverlayKind| -> Result<Vec<u8>, String> {
                let need = crate::pdf_edit_wire::encode_overlay_need(width, height, kind);
                write_frame(output, NEED_OVERLAY, &[&need]).map_err(|_| bad_request())?;
                match read_frame(input, from_shell_cap) {
                    Ok((OVERLAY_REPLY, pdf)) => Ok(pdf),
                    Ok((_, message)) => Err(String::from_utf8_lossy(&message).into_owned()),
                    Err(_) => Err(bad_request()),
                }
            };
            build(&sources, pages, &overlay, &mut ask, &Deadline::after(limit))
        };
        let built = match built {
            Ok(built) => built,
            Err(message) => return write_frame(output, RES_ERR, &[message.as_bytes()]),
        };
        for warning in &built.warnings {
            write_frame(output, WARNING, &[warning.as_bytes()])?;
        }
        write_frame(output, BATCH_ITEM, &[&built.bytes])?;
    }
    write_frame(output, RES_OK, &[])
}

fn bad_request() -> String {
    MSG_PANIC.to_string()
}
