//! Closes the previous sheet session opened on the same test worker thread (PD-715).
//!
//! The process-wide sheet session registry keeps at most 16 sessions. Before the suites were merged
//! each test binary exited after its own sessions, but one domain binary runs all of them in one
//! process, so each worker thread closes its previous session before recording a newer one.

use consorsoffice_app::ConsorsOfficeIpcRouter;
use std::cell::RefCell;

thread_local! {
    static LAST_SESSION: RefCell<Option<String>> = const { RefCell::new(None) };
}

/// Closes the session this worker thread opened before, making room before a new one is opened.
pub fn close_previous() {
    let previous = LAST_SESSION.with(|slot| slot.borrow_mut().take());
    if let Some(previous) = previous {
        let _ = ConsorsOfficeIpcRouter::dispatch(
            "evaluate_sheet",
            &format!(r#"{{"sessionAction":"close","session":"{previous}"}}"#),
        );
    }
}

/// Records the session id from an `open` response for the next [`close_previous`].
pub fn remember(response: &str) {
    let marker = "\"session\":\"";
    let Some(at) = response.find(marker) else {
        return;
    };
    let start = at + marker.len();
    let Some(len) = response[start..].find('"') else {
        return;
    };
    let session = response[start..start + len].to_string();
    LAST_SESSION.with(|slot| {
        *slot.borrow_mut() = Some(session);
    });
}
