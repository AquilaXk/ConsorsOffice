use super::*;
use crate::ConsorsOfficeIpcRouter;
use consorsoffice_formats::{ZipArchiveCodec, ZipEntryDescriptor};
use serde_json::{json, Value};
use std::time::{Duration, Instant};

fn call(reg: &Registry, owner: &str, req: Value, now: Instant) -> Value {
    let raw = dispatch_with_registry(reg, &req.to_string(), owner, now)
        .expect("dispatch_with_registry should return JSON");
    serde_json::from_str(&raw).expect("response must be valid JSON")
}

fn call_router(owner: &str, req: Value) -> Value {
    let raw = ConsorsOfficeIpcRouter::dispatch_for_owner("hwp_session", &req.to_string(), owner)
        .expect("router hwp_session dispatch should return JSON");
    serde_json::from_str(&raw).expect("response must be valid JSON")
}

#[test]
fn lifecycle_edit_undo_redo_delta_and_roundtrip_exports() {
    let reg = Registry::new(LIMITS);
    let now = Instant::now();

    let created = call(
        &reg,
        "win-1",
        json!({ "op": "createBlank", "fileName": "기안문.hwpx", "initialLayerTreesMax": 2 }),
        now,
    );
    assert_eq!(created["ok"], true, "{created}");
    let sid = created["sessionId"]
        .as_str()
        .expect("sessionId")
        .to_string();
    assert!(
        sid.starts_with("hs") && sid.len() == 34,
        "128-bit hex id: {sid}"
    );
    assert_eq!(created["snapshot"]["sectionCount"], 1);
    assert_eq!(created["snapshot"]["pageCount"], 1);
    assert_eq!(created["snapshot"]["sourceFormat"], "blank");
    assert_eq!(created["snapshot"]["fileName"], "기안문.hwpx");
    assert!(created["snapshot"]["initialLayerTrees"]["0"].is_object());
    assert!(created["snapshot"]["styles"].is_array());

    // Mutate with InsertText and request coalesced dirty layer trees + caretRect in 1 round-trip
    let edited = call(
        &reg,
        "win-1",
        json!({
            "op": "executeCommand",
            "sessionId": sid,
            "command": {
                "InsertText": {
                    "section": 0,
                    "paragraph": 0,
                    "char_offset": 0,
                    "text": "안녕하세요 한글 네이티브"
                }
            },
            "includeDirtyPagesMax": 4,
            "caretPos": { "section": 0, "para": 0, "offset": 5 }
        }),
        now,
    );
    assert_eq!(edited["ok"], true, "{edited}");
    assert!(edited["revision"].as_u64().unwrap() >= 1);
    assert_eq!(edited["canUndo"], true);
    assert_eq!(edited["canRedo"], false);
    assert_eq!(edited["pageCount"], 1);
    assert_eq!(edited["paraCounts"], json!([1]));
    assert!(edited["dirtyLayerTrees"].is_object(), "{edited}");
    assert!(edited["caretRect"].is_object(), "{edited}");

    // Read text back
    let text_res = call(
        &reg,
        "win-1",
        json!({ "op": "getTextRange", "sessionId": sid, "section": 0, "para": 0, "startChar": 0, "lenChars": 64 }),
        now,
    );
    assert_eq!(text_res["ok"], true);
    assert_eq!(text_res["text"], "안녕하세요 한글 네이티브");

    // Batch transaction in 1 call
    let batched = call(
        &reg,
        "win-1",
        json!({
            "op": "executeBatch",
            "sessionId": sid,
            "label": "append-batch",
            "commands": [
                { "InsertText": { "section": 0, "paragraph": 0, "char_offset": 13, "text": " IPC" } },
                { "InsertText": { "section": 0, "paragraph": 0, "char_offset": 17, "text": "!" } }
            ]
        }),
        now,
    );
    assert_eq!(batched["ok"], true, "{batched}");
    assert_eq!(batched["result"]["executed"], 2);

    // Undo and redo
    let undone = call(
        &reg,
        "win-1",
        json!({ "op": "undo", "sessionId": sid }),
        now,
    );
    assert_eq!(undone["ok"], true);
    assert_eq!(undone["result"], true);
    assert_eq!(undone["canRedo"], true);
    let after_undo = call(
        &reg,
        "win-1",
        json!({ "op": "getTextRange", "sessionId": sid, "section": 0, "para": 0, "startChar": 0, "lenChars": 64 }),
        now,
    );
    assert_eq!(after_undo["text"], "안녕하세요 한글 네이티브");

    let redone = call(
        &reg,
        "win-1",
        json!({ "op": "redo", "sessionId": sid }),
        now,
    );
    assert_eq!(redone["ok"], true);
    assert_eq!(redone["result"], true);
    let after_redo = call(
        &reg,
        "win-1",
        json!({ "op": "getTextRange", "sessionId": sid, "section": 0, "para": 0, "startChar": 0, "lenChars": 64 }),
        now,
    );
    assert_eq!(after_redo["text"], "안녕하세요 한글 네이티브 IPC!");

    // Export HWPX and HWP 5.0 and verify + reopen round-trip
    for (export_op, expected_fmt) in [("exportHwpx", "hwpx"), ("exportHwp", "hwp")] {
        let exported = call(
            &reg,
            "win-1",
            json!({ "op": export_op, "sessionId": sid }),
            now,
        );
        assert_eq!(exported["ok"], true, "{exported}");
        assert_eq!(exported["format"], expected_fmt);
        let b64 = exported["bytesBase64"].as_str().expect("bytesBase64");
        assert!(!b64.is_empty());

        let verified = call(
            &reg,
            "win-1",
            json!({ "op": "verifyBytes", "bytesBase64": b64 }),
            now,
        );
        assert_eq!(verified["ok"], true, "{verified}");
        assert_eq!(verified["sourceFormat"], expected_fmt);
        assert_eq!(verified["isPasswordProtected"], false);
        assert_eq!(verified["pageCount"], 1);

        let reopened = call(
            &reg,
            "win-1",
            json!({ "op": "openBytes", "bytesBase64": b64, "fileName": format!("reopened.{expected_fmt}") }),
            now,
        );
        assert_eq!(reopened["ok"], true, "{reopened}");
        let reopened_id = reopened["sessionId"].as_str().expect("reopened sid");
        let reopened_text = call(
            &reg,
            "win-1",
            json!({ "op": "getTextRange", "sessionId": reopened_id, "section": 0, "para": 0, "startChar": 0, "lenChars": 64 }),
            now,
        );
        assert_eq!(reopened_text["text"], "안녕하세요 한글 네이티브 IPC!");

        let closed = call(
            &reg,
            "win-1",
            json!({ "op": "close", "sessionId": reopened_id }),
            now,
        );
        assert_eq!(closed["closed"], true);
    }

    // Export SVG / Markdown / HTML / PDF
    let svg_res = call(
        &reg,
        "win-1",
        json!({ "op": "renderPageSvg", "sessionId": sid, "pageIndex": 0 }),
        now,
    );
    assert_eq!(svg_res["ok"], true);
    assert!(svg_res["svg"].as_str().unwrap().contains("<svg"));

    let md_res = call(
        &reg,
        "win-1",
        json!({ "op": "toMarkdown", "sessionId": sid }),
        now,
    );
    assert_eq!(md_res["ok"], true);
    assert!(md_res["markdown"].as_str().unwrap().contains("안녕하세요"));

    let pdf_res = call(
        &reg,
        "win-1",
        json!({ "op": "exportPdf", "sessionId": sid, "textAsPaths": false }),
        now,
    );
    assert_eq!(pdf_res["ok"], true);
    assert_eq!(pdf_res["format"], "pdf");
    assert!(pdf_res["byteLength"].as_u64().unwrap() > 100);

    // Close and verify expired
    let closed = call(
        &reg,
        "win-1",
        json!({ "op": "close", "sessionId": sid }),
        now,
    );
    assert_eq!(closed["closed"], true);
    let after_close = call(
        &reg,
        "win-1",
        json!({ "op": "getSnapshot", "sessionId": sid }),
        now,
    );
    assert_eq!(after_close["ok"], false);
    assert_eq!(after_close["expired"], true);
    assert_eq!(after_close["error"], "session expired");
}

#[test]
fn password_protection_roundtrip_and_zero_leakage() {
    let reg = Registry::new(LIMITS);
    let now = Instant::now();
    let secret = "S3cr3t-Hwp-Pass-2026!";
    let wrong = "Wr0ng-Cand1date-999!";
    let rotated = "N3w-Rotat3d-Pass-77!";

    let created = call(&reg, "win-sec", json!({ "op": "createBlank" }), now);
    let sid = created["sessionId"].as_str().unwrap().to_string();
    let _ = call(
        &reg,
        "win-sec",
        json!({
            "op": "executeCommand",
            "sessionId": sid,
            "command": { "InsertText": { "section": 0, "paragraph": 0, "char_offset": 0, "text": "기밀 본문" } }
        }),
        now,
    );

    // Initially unprotected
    let prot0 = call(
        &reg,
        "win-sec",
        json!({ "op": "getSaveProtection", "sessionId": sid }),
        now,
    );
    assert_eq!(prot0["passwordSet"], false);
    assert_eq!(prot0["requiresPasswordForSave"], false);

    // Set save password
    let set_raw = dispatch_with_registry(
        &reg,
        &json!({ "op": "setSavePassword", "sessionId": sid, "password": secret }).to_string(),
        "win-sec",
        now,
    )
    .unwrap();
    assert!(
        !set_raw.contains(secret),
        "password must never echo in response"
    );
    let set_val: Value = serde_json::from_str(&set_raw).unwrap();
    assert_eq!(set_val["ok"], true);
    assert_eq!(set_val["passwordSet"], true);
    assert_eq!(set_val["requiresPasswordForSave"], false);

    // Changing with wrong currentPassword MUST fail without echoing either password
    let bad_change_raw = dispatch_with_registry(
        &reg,
        &json!({
            "op": "setSavePassword",
            "sessionId": sid,
            "currentPassword": wrong,
            "password": rotated
        })
        .to_string(),
        "win-sec",
        now,
    )
    .unwrap();
    assert!(!bad_change_raw.contains(secret));
    assert!(!bad_change_raw.contains(wrong));
    assert!(!bad_change_raw.contains(rotated));
    let bad_change: Value = serde_json::from_str(&bad_change_raw).unwrap();
    assert_eq!(bad_change["ok"], false);
    assert_eq!(bad_change["wrongPassword"], true);

    // Export protected HWP and HWPX using stored password (no password sent over wire!)
    for (export_op, expected_fmt) in [
        ("exportHwpxProtected", "hwpx"),
        ("exportHwpProtected", "hwp"),
    ] {
        let exp_raw = dispatch_with_registry(
            &reg,
            &json!({ "op": export_op, "sessionId": sid }).to_string(),
            "win-sec",
            now,
        )
        .unwrap();
        assert!(!exp_raw.contains(secret));
        let exp_val: Value = serde_json::from_str(&exp_raw).unwrap();
        assert_eq!(exp_val["ok"], true, "{exp_val}");
        assert_eq!(exp_val["format"], expected_fmt);
        let b64 = exp_val["bytesBase64"].as_str().unwrap();

        // verifyProtectedBytes succeeds with stored password and rejects plain open
        let ver_raw = dispatch_with_registry(
            &reg,
            &json!({ "op": "verifyProtectedBytes", "sessionId": sid, "bytesBase64": b64 })
                .to_string(),
            "win-sec",
            now,
        )
        .unwrap();
        assert!(!ver_raw.contains(secret));
        let ver_val: Value = serde_json::from_str(&ver_raw).unwrap();
        assert_eq!(ver_val["ok"], true, "{ver_val}");
        assert_eq!(ver_val["isPasswordProtected"], true);

        // openBytes without password fails with passwordRequired
        let no_pw = call(
            &reg,
            "win-sec",
            json!({ "op": "openBytes", "bytesBase64": b64 }),
            now,
        );
        assert_eq!(no_pw["ok"], false, "{no_pw}");
        assert_eq!(no_pw["passwordRequired"], true, "{no_pw}");

        // openBytes with wrong password fails without echoing wrong password
        let wrong_pw_raw = dispatch_with_registry(
            &reg,
            &json!({ "op": "openBytes", "bytesBase64": b64, "password": wrong }).to_string(),
            "win-sec",
            now,
        )
        .unwrap();
        assert!(!wrong_pw_raw.contains(wrong));
        assert!(!wrong_pw_raw.contains(secret));
        let wrong_pw: Value = serde_json::from_str(&wrong_pw_raw).unwrap();
        assert_eq!(wrong_pw["ok"], false, "{wrong_pw}");
        assert_eq!(wrong_pw["wrongPassword"], true, "{wrong_pw}");

        // openBytes with correct password succeeds without echoing secret
        let ok_open_raw = dispatch_with_registry(
            &reg,
            &json!({ "op": "openBytes", "bytesBase64": b64, "password": secret }).to_string(),
            "win-sec",
            now,
        )
        .unwrap();
        assert!(!ok_open_raw.contains(secret));
        let ok_open: Value = serde_json::from_str(&ok_open_raw).unwrap();
        assert_eq!(ok_open["ok"], true, "{ok_open}");
        assert_eq!(ok_open["snapshot"]["isPasswordProtected"], true);
        let opened_id = ok_open["sessionId"].as_str().unwrap();
        let text = call(
            &reg,
            "win-sec",
            json!({ "op": "getTextRange", "sessionId": opened_id, "section": 0, "para": 0, "startChar": 0, "lenChars": 32 }),
            now,
        );
        assert_eq!(text["text"], "기밀 본문");
        let _ = call(
            &reg,
            "win-sec",
            json!({ "op": "close", "sessionId": opened_id }),
            now,
        );
    }

    // verifyProtectedBytes MUST reject an unencrypted HWPX ("opens without password")
    let plain_exp = call(
        &reg,
        "win-sec",
        json!({ "op": "exportHwpx", "sessionId": sid }),
        now,
    );
    let plain_ver = call(
        &reg,
        "win-sec",
        json!({ "op": "verifyProtectedBytes", "sessionId": sid, "bytesBase64": plain_exp["bytesBase64"] }),
        now,
    );
    assert_eq!(plain_ver["ok"], false, "{plain_ver}");
    assert_eq!(plain_ver["code"], "security_violation");

    // Clear with wrong currentPassword fails
    let bad_clear = call(
        &reg,
        "win-sec",
        json!({ "op": "clearSavePassword", "sessionId": sid, "currentPassword": wrong }),
        now,
    );
    assert_eq!(bad_clear["ok"], false);
    assert_eq!(bad_clear["wrongPassword"], true);

    // Clear with correct currentPassword succeeds and drops stored password
    let cleared_raw = dispatch_with_registry(
        &reg,
        &json!({ "op": "clearSavePassword", "sessionId": sid, "currentPassword": secret })
            .to_string(),
        "win-sec",
        now,
    )
    .unwrap();
    assert!(!cleared_raw.contains(secret));
    let cleared: Value = serde_json::from_str(&cleared_raw).unwrap();
    assert_eq!(cleared["ok"], true);
    assert_eq!(cleared["passwordSet"], false);
    assert_eq!(cleared["requiresPasswordForSave"], false);
}

#[test]
fn fail_closed_oversized_base64_and_hostile_bomb_rejected() {
    let reg = Registry::new(LIMITS);
    let now = Instant::now();

    // Pre-decode Base64 ceiling rejection (64 MiB * 4 / 3 + 4 exceeded without allocating decoded vec)
    let oversized = "A".repeat(MAX_HWP_SESSION_BASE64_LEN + 4);
    let too_big = call(
        &reg,
        "win-sec",
        json!({ "op": "openBytes", "bytesBase64": oversized }),
        now,
    );
    assert_eq!(too_big["ok"], false, "{too_big}");
    assert_eq!(too_big["code"], "payload_too_large");

    // Hostile HWPX with DOCTYPE / XXE rejected via PD-262 preflight
    let xxe_xml = br#"<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE evil [<!ENTITY x SYSTEM "file:///etc/passwd">]><hs:sec/>"#;
    let hostile_zip = ZipArchiveCodec::pack_compressed(&[
        ("mimetype".to_string(), b"application/hwp+zip".to_vec()),
        ("Contents/section0.xml".to_string(), xxe_xml.to_vec()),
    ])
    .expect("pack hostile zip");
    let hostile_res = call(
        &reg,
        "win-sec",
        json!({ "op": "openBytes", "bytesBase64": encode_standard_base64(&hostile_zip) }),
        now,
    );
    assert_eq!(hostile_res["ok"], false, "{hostile_res}");
    assert_eq!(hostile_res["code"], "security_violation");
    assert_eq!(reg.len(), 0);

    // Corrupt random bytes rejected cleanly
    let corrupt_res = call(
        &reg,
        "win-sec",
        json!({ "op": "verifyBytes", "bytesBase64": encode_standard_base64(b"not-a-valid-hwp-or-zip") }),
        now,
    );
    assert_eq!(corrupt_res["ok"], false, "{corrupt_res}");
    let _ = ZipEntryDescriptor::new("Contents/section0.xml", 1, 1, false);
}

#[test]
fn owner_isolation_lru_eviction_idle_ttl_and_window_close() {
    let reg = Registry::new(LIMITS);
    let t0 = Instant::now();

    // Owner isolation
    let created = call(&reg, "owner-a", json!({ "op": "createBlank" }), t0);
    let sid_a = created["sessionId"].as_str().unwrap().to_string();

    let foreign_read = call(
        &reg,
        "owner-b",
        json!({ "op": "getSnapshot", "sessionId": sid_a }),
        t0,
    );
    assert_eq!(foreign_read["ok"], false);
    assert_eq!(foreign_read["expired"], true);

    let foreign_mutate = call(
        &reg,
        "owner-b",
        json!({
            "op": "executeCommand",
            "sessionId": sid_a,
            "command": { "InsertText": { "section": 0, "paragraph": 0, "char_offset": 0, "text": "hijack" } }
        }),
        t0,
    );
    assert_eq!(foreign_mutate["ok"], false);
    assert_eq!(foreign_mutate["expired"], true);

    let foreign_close = call(
        &reg,
        "owner-b",
        json!({ "op": "close", "sessionId": sid_a }),
        t0,
    );
    assert_eq!(foreign_close["closed"], false);
    assert_eq!(reg.len(), 1);

    // Owner A still reads cleanly
    let own_read = call(
        &reg,
        "owner-a",
        json!({ "op": "getSnapshot", "sessionId": sid_a }),
        t0,
    );
    assert_eq!(own_read["ok"], true);

    // LRU eviction past MAX_SESSIONS = 16
    let mut ids = vec![sid_a];
    for i in 1..=LIMITS.max_sessions {
        let ti = t0 + Duration::from_secs(i as u64);
        let res = call(&reg, "owner-a", json!({ "op": "createBlank" }), ti);
        assert_eq!(res["ok"], true);
        ids.push(res["sessionId"].as_str().unwrap().to_string());
    }
    assert_eq!(reg.len(), LIMITS.max_sessions);
    // Oldest (ids[0]) must have been evicted
    let evicted = call(
        &reg,
        "owner-a",
        json!({ "op": "getSnapshot", "sessionId": ids[0] }),
        t0 + Duration::from_secs(20),
    );
    assert_eq!(evicted["expired"], true);
    // Newest must still exist
    let newest = call(
        &reg,
        "owner-a",
        json!({ "op": "getSnapshot", "sessionId": ids.last().unwrap() }),
        t0 + Duration::from_secs(20),
    );
    assert_eq!(newest["ok"], true);

    // Idle TTL expiration (30 min)
    let expired_idle = call(
        &reg,
        "owner-a",
        json!({ "op": "getSnapshot", "sessionId": ids.last().unwrap() }),
        t0 + Duration::from_secs(31 * 60),
    );
    assert_eq!(expired_idle["expired"], true);
    assert_eq!(reg.len(), 0);

    // Process-wide close_hwp_sessions_of(owner) releases only that window's sessions
    let r1 = call_router("win-close-test-a", json!({ "op": "createBlank" }));
    let r2 = call_router("win-close-test-b", json!({ "op": "createBlank" }));
    let id1 = r1["sessionId"].as_str().unwrap();
    let id2 = r2["sessionId"].as_str().unwrap();
    assert_eq!(close_hwp_sessions_of("win-close-test-a"), 1);
    assert_eq!(close_hwp_sessions_of("win-close-test-a"), 0);
    let gone = call_router(
        "win-close-test-a",
        json!({ "op": "getSnapshot", "sessionId": id1 }),
    );
    assert_eq!(gone["expired"], true);
    let alive = call_router(
        "win-close-test-b",
        json!({ "op": "getSnapshot", "sessionId": id2 }),
    );
    assert_eq!(alive["ok"], true);
    assert_eq!(close_hwp_sessions_of("win-close-test-b"), 1);
}

#[test]
fn worker_pool_panic_recovery_drops_session_and_keeps_pool_healthy() {
    let reg = Registry::new(LIMITS);
    let now = Instant::now();

    let created = call(&reg, "win-panic", json!({ "op": "createBlank" }), now);
    let sid = created["sessionId"].as_str().unwrap().to_string();
    assert_eq!(reg.len(), 1);

    // Trigger an intentional panic inside the 32 MiB worker pool
    let trap = reg.exec_on_pool(&sid, "win-panic", now, |_session| -> Value {
        panic!("simulated engine trap");
    });
    assert_eq!(trap, Err(TRAP_RECOVERED_JSON));
    // Session must be dropped and removed from the registry (never left poisoned/corrupt)
    assert_eq!(reg.len(), 0);

    // Subsequent call to the panicked sessionId returns session expired
    let after_trap = call(
        &reg,
        "win-panic",
        json!({ "op": "getSnapshot", "sessionId": sid }),
        now,
    );
    assert_eq!(after_trap["ok"], false);
    assert_eq!(after_trap["expired"], true);
    assert_eq!(after_trap["error"], "session expired");

    // Worker pool stays healthy and handles new sessions immediately
    let fresh = call(&reg, "win-panic", json!({ "op": "createSample" }), now);
    assert_eq!(fresh["ok"], true, "{fresh}");
    let fresh_id = fresh["sessionId"].as_str().unwrap();
    let outline = call(
        &reg,
        "win-panic",
        json!({ "op": "readDocumentOutline", "sessionId": fresh_id }),
        now,
    );
    assert_eq!(outline["ok"], true, "{outline}");
}

#[test]
fn snapshot_memory_budget_fifo_eviction_and_active_session_preservation() {
    use consorsoffice_formats::hwp_engine::HwpEditorSession;

    // 1. Recursive byte estimator counts table cell text (not just top-level paragraph runs).
    let mut sess = HwpEditorSession::create_blank(None);
    let base_est = sess.document_estimated_bytes();
    let table_cmd = json!({
        "InsertTable": { "section": 0, "paragraph_index": 0, "rows": 2, "cols": 2 }
    });
    sess.editor_mut()
        .execute_command_json(&table_cmd.to_string())
        .unwrap();
    let payload_text = "가".repeat(40_000); // ~120 KiB UTF-8 inside a table cell
    sess.editor_mut()
        .set_table_cell_text(0, 0, 0, 0, 0, &payload_text)
        .unwrap();
    let with_table_est = sess.document_estimated_bytes();
    assert!(
        with_table_est >= base_est + 100_000,
        "table cell text must be counted in document_estimated_bytes: base={base_est}, with_table={with_table_est}"
    );

    // 2. FIFO insertion-order eviction (evicts oldest inserted ID 50, NOT numerically smallest ID 10).
    let snap_size = with_table_est.max(4096);
    let two_snap_budget = snap_size.saturating_mul(2).saturating_add(4096);
    assert_eq!(
        sess.save_snapshot_with_budget(Some(50), two_snap_budget)
            .unwrap(),
        50
    );
    assert_eq!(
        sess.save_snapshot_with_budget(Some(10), two_snap_budget)
            .unwrap(),
        10
    );
    assert_eq!(
        sess.save_snapshot_with_budget(Some(20), two_snap_budget)
            .unwrap(),
        20
    );
    assert!(
        !sess.restore_snapshot(50),
        "oldest inserted snapshot (50) must be evicted first in FIFO order"
    );
    assert!(
        sess.restore_snapshot(10),
        "newer snapshot (10) must survive FIFO eviction"
    );

    // 3. Single snapshot exceeding budget fails closed BEFORE cloning without wiping existing snapshots.
    let err = sess
        .save_snapshot_with_budget(Some(99), 1024)
        .expect_err("oversized snapshot must fail closed");
    assert!(
        matches!(err, ConsorsOfficeError::ResourceBudgetExceeded(_)),
        "expected ResourceBudgetExceeded, got {err:?}"
    );
    assert!(
        sess.restore_snapshot(20),
        "existing snapshot must remain intact after failed save_snapshot"
    );

    // 4. Registry NEVER evicts the active session when snapshot or mutation hits max_total_bytes.
    let tight = Limits {
        max_sessions: 4,
        max_total_bytes: 160 * 1024,
        idle_ttl: Duration::from_secs(60),
    };
    let reg = Registry::new(tight);
    let now = Instant::now();
    let created = call(&reg, "win-budget", json!({ "op": "createBlank" }), now);
    let sid = created["sessionId"].as_str().unwrap().to_string();
    assert_eq!(reg.len(), 1);

    // Attempt a mutation that exceeds max_total_bytes (200 KiB text > 160 KiB cap).
    let huge = "A".repeat(200_000);
    let over_mut = call(
        &reg,
        "win-budget",
        json!({
            "op": "executeCommand",
            "sessionId": sid,
            "command": { "InsertText": { "section": 0, "paragraph": 0, "char_offset": 0, "text": huge } }
        }),
        now,
    );
    assert_eq!(over_mut["ok"], false, "oversized mutation must fail closed");
    assert_eq!(
        over_mut["code"], "budget_exceeded",
        "expected budget_exceeded error code, got: {over_mut}"
    );
    // Active session MUST still exist and remain usable (never silently deleted!).
    assert_eq!(
        reg.len(),
        1,
        "active session must never be silently evicted"
    );
    let snap_after = call(
        &reg,
        "win-budget",
        json!({ "op": "getSnapshot", "sessionId": sid }),
        now,
    );
    assert_eq!(
        snap_after["ok"], true,
        "active session must remain alive after rejected mutation: {snap_after}"
    );
    assert_eq!(
        snap_after["editorCache"]["sections"][0]["paragraphs"][0]["text"], "",
        "oversized mutation must be rolled back"
    );

    // getPageLayerTree must return authoritative revision alongside layerTree.
    let page_tree = call(
        &reg,
        "win-budget",
        json!({ "op": "getPageLayerTree", "sessionId": sid, "pageIndex": 0 }),
        now,
    );
    assert_eq!(page_tree["ok"], true, "{page_tree}");
    assert!(
        page_tree["revision"].is_u64(),
        "getPageLayerTree must include numeric revision: {page_tree}"
    );
}

#[test]
fn register_host_font_requires_owned_session_and_protects_builtins_and_cap() {
    use consorsoffice_formats::hwp_engine::encode_standard_base64;

    let reg = Registry::new(LIMITS);
    let now = Instant::now();
    let fake_sfnt_b64 = encode_standard_base64(&[0, 1, 0, 0, 0, 1, 0, 16, 0, 0, 0, 0, 0, 0, 0, 0]);

    // 1. Missing sessionId is rejected (no owner bypass!).
    let no_sid = call(
        &reg,
        "win-a",
        json!({
            "op": "registerHostFont",
            "family": "CustomTestFontA",
            "bytesBase64": fake_sfnt_b64
        }),
        now,
    );
    assert_eq!(no_sid["ok"], false, "missing sessionId must fail: {no_sid}");

    let created = call(&reg, "win-a", json!({ "op": "createBlank" }), now);
    let sid = created["sessionId"].as_str().unwrap().to_string();

    // 2. Wrong owner is rejected.
    let wrong_owner = call(
        &reg,
        "win-b",
        json!({
            "op": "registerHostFont",
            "sessionId": sid,
            "family": "CustomTestFontA",
            "bytesBase64": fake_sfnt_b64
        }),
        now,
    );
    assert_eq!(wrong_owner["ok"], false);
    assert_eq!(wrong_owner["expired"], true);

    // 3. Overwriting protected built-in families is rejected Fail-Closed.
    for builtin in ["Noto Sans KR", "noto sans kr", "함초롬바탕", "맑은 고딕"] {
        let res = call(
            &reg,
            "win-a",
            json!({
                "op": "registerHostFont",
                "sessionId": sid,
                "family": builtin,
                "bytesBase64": fake_sfnt_b64
            }),
            now,
        );
        assert_eq!(
            res["ok"], false,
            "overwriting builtin family {builtin} must be forbidden: {res}"
        );
    }

    // 4. Exceeding MAX_HOST_HWP_FONTS (32) fails closed.
    let mut hit_cap = false;
    for idx in 0..40 {
        let res = call(
            &reg,
            "win-a",
            json!({
                "op": "registerHostFont",
                "sessionId": sid,
                "family": format!("CapTestFont_{idx}"),
                "bytesBase64": fake_sfnt_b64
            }),
            now,
        );
        if res["ok"] == false {
            hit_cap = true;
            break;
        }
    }
    assert!(
        hit_cap,
        "registerHostFont must fail closed past MAX_HOST_HWP_FONTS"
    );
}

#[test]
fn document_summary_edits_roundtrip_and_distribution_export_reopens_pd1117() {
    let reg = Registry::new(LIMITS);
    let now = Instant::now();
    let created = call(
        &reg,
        "win-1",
        json!({ "op": "createBlank", "fileName": "보고서.hwp" }),
        now,
    );
    let sid = created["sessionId"]
        .as_str()
        .expect("sessionId")
        .to_string();
    let set = call(
        &reg,
        "win-1",
        json!({
            "op": "setDocumentSummary",
            "sessionId": sid,
            "title": " 연간 보고서 ",
            "author": "홍길동",
            "subject": "결산",
            "keywords": "보고서, 결산",
        }),
        now,
    );
    assert_eq!(set["ok"], true, "{set}");
    assert!(set["dirtyPages"]
        .as_array()
        .is_some_and(|pages| !pages.is_empty()));
    let got = call(
        &reg,
        "win-1",
        json!({ "op": "getDocumentSummary", "sessionId": sid }),
        now,
    );
    assert_eq!(got["title"], "연간 보고서");
    assert_eq!(got["author"], "홍길동");
    assert_eq!(got["subject"], "결산");
    assert_eq!(got["keywords"], "보고서, 결산");
    let bad = call(
        &reg,
        "win-1",
        json!({ "op": "setDocumentSummary", "sessionId": sid, "title": "a\u{0007}", "author": "", "subject": "", "keywords": "" }),
        now,
    );
    assert_eq!(bad["ok"], false, "{bad}");
    let cleared = call(
        &reg,
        "win-1",
        json!({ "op": "setDocumentSummary", "sessionId": sid, "title": "", "author": "", "subject": "", "keywords": "" }),
        now,
    );
    assert_eq!(cleared["ok"], true, "{cleared}");
    let restored = call(
        &reg,
        "win-1",
        json!({ "op": "getDocumentSummary", "sessionId": sid }),
        now,
    );
    assert_eq!(restored["title"], "");

    let exported = call(
        &reg,
        "win-1",
        json!({ "op": "exportHwpDistribution", "sessionId": sid }),
        now,
    );
    assert_eq!(exported["ok"], true, "{exported}");
    assert_eq!(exported["distribution"], true);
    assert_eq!(exported["format"], "hwp");
    let reopened = call(
        &reg,
        "win-1",
        json!({ "op": "openBytes", "fileName": "배포.hwp", "bytesBase64": exported["bytesBase64"] }),
        now,
    );
    assert_eq!(reopened["ok"], true, "{reopened}");
    assert!(reopened["snapshot"]["pageCount"].as_u64().unwrap_or(0) > 0);

    // Real statistics, date/description fields, and distribution restriction flags + password guard.
    let typed = call(
        &reg,
        "win-1",
        json!({
            "op": "executeCommand",
            "sessionId": sid,
            "command": { "InsertText": { "section": 0, "paragraph": 0, "char_offset": 0, "text": "한글 漢字 테스트" } }
        }),
        now,
    );
    assert_eq!(typed["ok"], true, "{typed}");
    let updated = call(
        &reg,
        "win-1",
        json!({
            "op": "setDocumentSummary",
            "sessionId": sid,
            "title": "보고서",
            "author": "김철수",
            "subject": "요약",
            "keywords": "첫줄\n둘째줄",
            "date": "2026년 12월 29일",
            "description": "설명 첫줄\n둘째줄",
        }),
        now,
    );
    assert_eq!(updated["ok"], true, "{updated}");
    let details = call(
        &reg,
        "win-1",
        json!({ "op": "getDocumentSummary", "sessionId": sid }),
        now,
    );
    assert_eq!(details["date"], "2026년 12월 29일");
    assert_eq!(details["description"], "설명 첫줄\n둘째줄");
    assert_eq!(details["stats"]["charsWithSpaces"], 9);
    assert_eq!(details["stats"]["charsWithoutSpaces"], 7);
    assert_eq!(details["stats"]["hanjaCount"], 2);
    assert_eq!(details["stats"]["wordCount"], 3);
    assert_eq!(details["stats"]["paragraphCount"], 1);
    assert!(details["images"].is_array());

    let short_pw = call(
        &reg,
        "win-1",
        json!({ "op": "exportHwpDistribution", "sessionId": sid, "writePassword": "1234" }),
        now,
    );
    assert_eq!(
        short_pw["ok"], false,
        "write password under 5 chars fails closed"
    );
    assert!(
        !short_pw.to_string().contains("1234"),
        "password never echoed"
    );

    let protected_dist = call(
        &reg,
        "win-1",
        json!({
            "op": "exportHwpDistribution",
            "sessionId": sid,
            "writePassword": "secret-pass",
            "printProtect": true,
            "copyProtect": true,
        }),
        now,
    );
    assert_eq!(protected_dist["ok"], true, "{protected_dist}");
    assert_eq!(protected_dist["printProtect"], true);
    assert_eq!(protected_dist["copyProtect"], true);
    assert!(!protected_dist.to_string().contains("secret-pass"));
}
