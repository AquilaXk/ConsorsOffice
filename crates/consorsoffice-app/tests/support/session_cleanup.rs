//! Closes the previous sheet session opened on the same test worker thread (PD-715).
//!
//! The process-wide sheet session registry keeps at most 16 sessions and evicts the oldest to make
//! room. Before the suites were merged each test binary exited after its own sessions, but one
//! domain binary runs all of them in one process: with more parallel worker threads than the cap,
//! one test's session could be evicted mid-test by other tests opening theirs, and its next call
//! answered as expired. So each worker thread closes its previous session before recording a newer
//! one, and only one thread holds a session at once: a single large session can also evict
//! others through the all-session cell/byte bounds, so any concurrency risks mid-test eviction.

use consorsoffice_app::ConsorsOfficeIpcRouter;
use std::cell::RefCell;
use std::sync::{Condvar, Mutex, PoisonError};

/// Worker threads allowed to hold a sheet session at the same time.
const MAX_SESSION_THREADS: usize = 1;

static SESSION_THREADS: (Mutex<usize>, Condvar) = (Mutex::new(0), Condvar::new());

/// One held session slot. The test harness runs each test on its own thread, so the slot is
/// released by the thread-local destructor when that thread exits after its test.
struct SlotGuard;

impl Drop for SlotGuard {
    fn drop(&mut self) {
        let (lock, ready) = &SESSION_THREADS;
        let mut count = lock.lock().unwrap_or_else(PoisonError::into_inner);
        *count = count.saturating_sub(1);
        ready.notify_one();
    }
}

thread_local! {
    static LAST_SESSION: RefCell<Option<String>> = const { RefCell::new(None) };
    static SLOT: RefCell<Option<SlotGuard>> = const { RefCell::new(None) };
}

fn acquire_slot() {
    if SLOT.with(|slot| slot.borrow().is_some()) {
        return;
    }
    let (lock, ready) = &SESSION_THREADS;
    let mut count = lock.lock().unwrap_or_else(PoisonError::into_inner);
    while *count >= MAX_SESSION_THREADS {
        count = ready.wait(count).unwrap_or_else(PoisonError::into_inner);
    }
    *count += 1;
    drop(count);
    SLOT.with(|slot| *slot.borrow_mut() = Some(SlotGuard));
}

fn release_slot() {
    SLOT.with(|slot| slot.borrow_mut().take());
}

/// Closes the session this worker thread opened before, making room before a new one is opened,
/// and waits for a session slot so parallel tests cannot evict each other's sessions.
pub fn close_previous() {
    let previous = LAST_SESSION.with(|slot| slot.borrow_mut().take());
    if let Some(previous) = previous {
        let _ = ConsorsOfficeIpcRouter::dispatch(
            "evaluate_sheet",
            &format!(r#"{{"sessionAction":"close","session":"{previous}"}}"#),
        );
    }
    release_slot();
    acquire_slot();
}

/// Records the session id from an `open` response for the next [`close_previous`].
pub fn remember(response: &str) {
    // Suites that open without calling `close_previous` first still take a slot.
    acquire_slot();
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
