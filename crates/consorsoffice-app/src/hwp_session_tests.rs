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
    assert_eq!(details["fileSize"], 0);
    assert_eq!(details["programVersion"], env!("CARGO_PKG_VERSION"));
    assert!(details["sourceFormat"].is_string());
    assert!(details["images"].is_array());

    for bad_req in [
        json!({ "op": "exportHwpDistribution", "sessionId": sid, "writePassword": "1234" }),
        json!({ "op": "exportHwpDistribution", "sessionId": sid, "writePassword": "secret-pass", "printProtect": true, "copyProtect": true }),
        json!({ "op": "exportHwpDistribution", "sessionId": sid, "writePassword": "   " }),
        json!({ "op": "exportHwpDistribution", "sessionId": sid, "writePassword": "", "write_password": "secret-pass" }),
        json!({ "op": "exportHwpDistribution", "sessionId": sid, "writePassword": 12345 }),
    ] {
        let rejected = call(&reg, "win-1", bad_req, now);
        assert_eq!(
            rejected["ok"], false,
            "non-empty or invalid distribution writePassword must fail closed: {rejected}"
        );
        assert!(
            rejected["error"]
                .as_str()
                .is_some_and(|msg| msg.contains("배포용 문서 쓰기 암호는 현재 지원하지 않습니다")),
            "expected explicit Korean rejection message: {rejected}"
        );
        let serialized = rejected.to_string();
        assert!(
            !serialized.contains("1234") && !serialized.contains("secret-pass"),
            "password never echoed: {serialized}"
        );
    }

    let protected_dist = call(
        &reg,
        "win-1",
        json!({
            "op": "exportHwpDistribution",
            "sessionId": sid,
            "writePassword": "",
            "printProtect": true,
            "copyProtect": true,
        }),
        now,
    );
    assert_eq!(protected_dist["ok"], true, "{protected_dist}");
    assert_eq!(protected_dist["distribution"], true);
    assert_eq!(protected_dist["printProtect"], true);
    assert_eq!(protected_dist["copyProtect"], true);
}

#[test]
fn cursor_paginated_paragraph_read_bypasses_512_cache_and_enforces_bounds() {
    let reg = Registry::new(LIMITS);
    let now = Instant::now();
    let created = call(&reg, "win-large", json!({ "op": "createBlank" }), now);
    assert_eq!(created["ok"], true, "{created}");
    let sid = created["sessionId"].as_str().unwrap().to_string();

    // Populate 620 paragraphs (> 512 build_editor_cache cap) in one batch.
    let mut cmds = Vec::with_capacity(620 * 2);
    cmds.push(json!({
        "InsertText": { "section": 0, "paragraph": 0, "char_offset": 0, "text": "PARA-000" }
    }));
    for idx in 1..620usize {
        cmds.push(json!({
            "SplitParagraph": { "section": 0, "paragraph": idx - 1, "char_offset": 8 }
        }));
        cmds.push(json!({
            "InsertText": { "section": 0, "paragraph": idx, "char_offset": 0, "text": format!("PARA-{idx:03}") }
        }));
    }
    let batched = call(
        &reg,
        "win-large",
        json!({ "op": "executeBatch", "sessionId": sid, "label": "populate-620", "commands": cmds }),
        now,
    );
    assert_eq!(batched["ok"], true, "{batched}");
    let gen = batched["revision"].as_u64().expect("revision");

    // Stream all 620 paragraphs via cursor pagination with max 200 per page.
    let mut collected = Vec::new();
    let mut cursor: Option<String> = None;
    let mut pages = 0usize;
    loop {
        let mut req = json!({
            "op": "readParagraphRangeCursor",
            "sessionId": sid,
            "count": 200,
            "expectedDocumentGeneration": gen
        });
        if let Some(c) = &cursor {
            req["cursor"] = Value::String(c.clone());
        } else {
            req["startIndex"] = json!(0);
        }
        let page = call(&reg, "win-large", req, now);
        assert_eq!(page["ok"], true, "{page}");
        assert_eq!(page["documentGeneration"], gen);
        assert_eq!(page["totalParagraphs"], 620);
        let items = page["paragraphs"].as_array().expect("paragraphs array");
        for item in items {
            collected.push((
                item["index"].as_u64().unwrap() as usize,
                item["text"].as_str().unwrap().to_string(),
            ));
        }
        pages += 1;
        if page["hasMore"] == true {
            cursor = page["nextCursor"].as_str().map(str::to_string);
            assert!(cursor.is_some(), "nextCursor required while hasMore=true");
        } else {
            assert!(page["nextCursor"].is_null());
            assert!(page["nextStartIndex"].is_null());
            break;
        }
        assert!(pages <= 10, "pagination loop must terminate");
    }
    assert_eq!(pages, 4);
    assert_eq!(collected.len(), 620);
    assert_eq!(collected[0], (0, "PARA-000".to_string()));
    assert_eq!(collected[550], (550, "PARA-550".to_string()));
    assert_eq!(collected[619], (619, "PARA-619".to_string()));

    // Fail-Closed checks: count > 200, count == 0, maxBytes > 64 KiB, stale generation, malformed cursor.
    let over_count = call(
        &reg,
        "win-large",
        json!({ "op": "readParagraphRangeCursor", "sessionId": sid, "startIndex": 0, "count": 201 }),
        now,
    );
    assert_eq!(over_count["ok"], false, "count > 200 must fail closed");

    let zero_count = call(
        &reg,
        "win-large",
        json!({ "op": "readParagraphRangeCursor", "sessionId": sid, "startIndex": 0, "count": 0 }),
        now,
    );
    assert_eq!(zero_count["ok"], false, "count == 0 must fail closed");

    let over_bytes = call(
        &reg,
        "win-large",
        json!({ "op": "readParagraphRangeCursor", "sessionId": sid, "startIndex": 0, "count": 10, "maxBytes": 65_537 }),
        now,
    );
    assert_eq!(
        over_bytes["ok"], false,
        "maxBytes > 64 KiB must fail closed"
    );

    let stale_gen = call(
        &reg,
        "win-large",
        json!({ "op": "readParagraphRangeCursor", "sessionId": sid, "startIndex": 0, "count": 10, "expectedDocumentGeneration": gen + 99 }),
        now,
    );
    assert_eq!(
        stale_gen["ok"], false,
        "stale documentGeneration must fail closed"
    );

    let bad_cursor = call(
        &reg,
        "win-large",
        json!({ "op": "readParagraphRangeCursor", "sessionId": sid, "cursor": "corrupt-token", "count": 10 }),
        now,
    );
    assert_eq!(bad_cursor["ok"], false, "malformed cursor must fail closed");
}

#[test]
fn table_properties_roundtrip_large_table_row_read_and_atomic_multipage_patch() {
    let reg = Registry::new(LIMITS);
    let now = Instant::now();
    let created = call(&reg, "win-tbl", json!({ "op": "createBlank" }), now);
    let sid = created["sessionId"].as_str().unwrap().to_string();

    // Create a 100x4 (400-cell > 256-cell cache cap) table with explicit treatAsChar=true initially.
    let tbl_created = call(
        &reg,
        "win-tbl",
        json!({
            "op": "createTable",
            "sessionId": sid,
            "section": 0,
            "para": 0,
            "rows": 100,
            "cols": 4,
            "treatAsChar": true,
            "repeatHeader": false,
            "pageBreak": "None"
        }),
        now,
    );
    assert_eq!(tbl_created["ok"], true, "{tbl_created}");
    let rev_after_create = tbl_created["revision"].as_u64().unwrap();

    // Verify getTableProperties returns exact live Table properties.
    let props0 = call(
        &reg,
        "win-tbl",
        json!({ "op": "getTableProperties", "sessionId": sid, "section": 0, "para": 0, "tableIndex": 0 }),
        now,
    );
    assert_eq!(props0["ok"], true, "{props0}");
    assert_eq!(props0["treatAsChar"], true);
    assert_eq!(props0["repeatHeader"], false);
    assert_eq!(props0["pageBreak"], "None");
    assert_eq!(props0["rowCount"], 100);
    assert_eq!(props0["colCount"], 4);

    // setTableProperties mutates cleanly, bumps revision, and undo restores previous values.
    let set_res = call(
        &reg,
        "win-tbl",
        json!({
            "op": "setTableProperties",
            "sessionId": sid,
            "section": 0,
            "para": 0,
            "tableIndex": 0,
            "treatAsChar": false,
            "repeatHeader": true,
            "pageBreak": "Cell",
            "expectedDocumentGeneration": rev_after_create
        }),
        now,
    );
    assert_eq!(set_res["ok"], true, "{set_res}");
    let rev_after_set = set_res["revision"].as_u64().unwrap();
    assert!(rev_after_set > rev_after_create);

    let props1 = call(
        &reg,
        "win-tbl",
        json!({ "op": "getTableProperties", "sessionId": sid, "section": 0, "para": 0, "tableIndex": 0 }),
        now,
    );
    assert_eq!(props1["treatAsChar"], false);
    assert_eq!(props1["repeatHeader"], true);
    assert_eq!(props1["pageBreak"], "Cell");

    // Undo restores treatAsChar=true, repeatHeader=false, pageBreak=None.
    let undone = call(
        &reg,
        "win-tbl",
        json!({ "op": "undo", "sessionId": sid }),
        now,
    );
    assert_eq!(undone["ok"], true);
    let rev_after_undo = undone["revision"].as_u64().unwrap();
    let props_undone = call(
        &reg,
        "win-tbl",
        json!({ "op": "getTableProperties", "sessionId": sid, "section": 0, "para": 0, "tableIndex": 0 }),
        now,
    );
    assert_eq!(props_undone["treatAsChar"], true);
    assert_eq!(props_undone["repeatHeader"], false);
    assert_eq!(props_undone["pageBreak"], "None");

    // Atomic patchTableRows on rows 0, 50, 99 with preserveMultiPageLayout=true.
    let patched = call(
        &reg,
        "win-tbl",
        json!({
            "op": "patchTableRows",
            "sessionId": sid,
            "section": 0,
            "para": 0,
            "tableIndex": 0,
            "expectedDocumentGeneration": rev_after_undo,
            "preserveMultiPageLayout": true,
            "rows": [
                { "row": 0, "cells": ["항목", "수량", "단가", "비고"] },
                { "row": 50, "cells": ["중간행", "50", "1000", "정상"] },
                { "row": 99, "cells": ["마지막행", "99", "2000", "완료"] }
            ]
        }),
        now,
    );
    assert_eq!(patched["ok"], true, "{patched}");
    let rev_after_patch = patched["revision"].as_u64().unwrap();
    assert_eq!(patched["result"]["updatedCells"], 12);
    assert_eq!(patched["result"]["updatedRows"], 3);
    assert_eq!(patched["result"]["treatAsChar"], false);
    assert_eq!(patched["result"]["repeatHeader"], true);
    assert_eq!(patched["result"]["pageBreak"], "Cell");

    // Read rows 80..100 directly (beyond 256-cell cache cap!) via readTableRows.
    let slice = call(
        &reg,
        "win-tbl",
        json!({
            "op": "readTableRows",
            "sessionId": sid,
            "section": 0,
            "para": 0,
            "tableIndex": 0,
            "startRow": 80,
            "rowCount": 25,
            "expectedDocumentGeneration": rev_after_patch
        }),
        now,
    );
    assert_eq!(slice["ok"], true, "{slice}");
    assert_eq!(slice["rowCount"], 100);
    assert_eq!(slice["colCount"], 4);
    assert_eq!(slice["startRow"], 80);
    assert_eq!(slice["hasMore"], false);
    assert_eq!(slice["treatAsChar"], false);
    assert_eq!(slice["repeatHeader"], true);
    assert_eq!(slice["pageBreak"], "Cell");
    let cells = slice["cells"].as_array().expect("cells array");
    assert_eq!(cells.len(), 20 * 4);
    let last_row_cell0 = cells
        .iter()
        .find(|c| c["row"] == 99 && c["col"] == 0)
        .expect("row 99 col 0");
    assert_eq!(last_row_cell0["text"], "마지막행");

    // Enhanced readDocumentOutline reports table header summary + layout props + styles under 32 KiB.
    let outline = call(
        &reg,
        "win-tbl",
        json!({ "op": "readDocumentOutline", "sessionId": sid }),
        now,
    );
    assert_eq!(outline["ok"], true, "{outline}");
    assert!(outline["styles"].is_array());
    let items = outline["items"].as_array().expect("items array");
    let tbl_item = items
        .iter()
        .find(|it| it["kind"] == "table")
        .expect("table outline item");
    assert_eq!(tbl_item["rowCount"], 100);
    assert_eq!(tbl_item["colCount"], 4);
    assert_eq!(tbl_item["treatAsChar"], false);
    assert_eq!(tbl_item["repeatHeader"], true);
    assert_eq!(tbl_item["pageBreak"], "Cell");
    assert!(
        tbl_item["headerSummary"]
            .as_str()
            .unwrap_or("")
            .contains("항목"),
        "expected header summary: {tbl_item}"
    );
    assert!(outline.to_string().len() <= 32 * 1024);

    // Single undo step reverts the entire patchTableRows (both cells AND layout properties).
    let undo_patch = call(
        &reg,
        "win-tbl",
        json!({ "op": "undo", "sessionId": sid }),
        now,
    );
    assert_eq!(undo_patch["ok"], true);
    let slice_after_undo = call(
        &reg,
        "win-tbl",
        json!({
            "op": "readTableRows",
            "sessionId": sid,
            "section": 0,
            "para": 0,
            "tableIndex": 0,
            "startRow": 99,
            "rowCount": 1
        }),
        now,
    );
    assert_eq!(slice_after_undo["ok"], true);
    assert_eq!(slice_after_undo["treatAsChar"], true);
    assert_eq!(slice_after_undo["cells"][0]["text"], "");

    // Fail-Closed checks on patchTableRows: out-of-range row/col, stale generation, merged-cell covered coord, oversized rows.
    let oob_row = call(
        &reg,
        "win-tbl",
        json!({
            "op": "patchTableRows",
            "sessionId": sid,
            "section": 0,
            "para": 0,
            "tableIndex": 0,
            "rows": [{ "row": 100, "cells": ["bad"] }]
        }),
        now,
    );
    assert_eq!(oob_row["ok"], false, "out-of-range row must fail closed");

    let oob_col = call(
        &reg,
        "win-tbl",
        json!({
            "op": "patchTableRows",
            "sessionId": sid,
            "section": 0,
            "para": 0,
            "tableIndex": 0,
            "rows": [{ "row": 0, "cells": ["a", "b", "c", "d", "overflow"] }]
        }),
        now,
    );
    assert_eq!(oob_col["ok"], false, "out-of-range col must fail closed");

    let too_many_rows: Vec<Value> = (0..257)
        .map(|i| json!({ "row": i % 100, "cells": ["x"] }))
        .collect();
    let over_rows = call(
        &reg,
        "win-tbl",
        json!({
            "op": "patchTableRows",
            "sessionId": sid,
            "section": 0,
            "para": 0,
            "tableIndex": 0,
            "rows": too_many_rows
        }),
        now,
    );
    assert_eq!(over_rows["ok"], false, ">256 rows must fail closed");

    // Merge cells (1,0)..(2,1) and verify writing to covered coordinate (1,1) fails closed!
    let merged = call(
        &reg,
        "win-tbl",
        json!({
            "op": "executeCommand",
            "sessionId": sid,
            "command": {
                "MergeTableCells": {
                    "section": 0, "paragraph": 0, "table_index": 0,
                    "r1": 1, "c1": 0, "r2": 2, "c2": 1
                }
            }
        }),
        now,
    );
    assert_eq!(merged["ok"], true, "{merged}");
    let covered_patch = call(
        &reg,
        "win-tbl",
        json!({
            "op": "patchTableRows",
            "sessionId": sid,
            "section": 0,
            "para": 0,
            "tableIndex": 0,
            "rows": [{ "row": 1, "startCol": 1, "cells": ["covered!"] }]
        }),
        now,
    );
    assert_eq!(
        covered_patch["ok"], false,
        "writing to merged-cell covered coordinate must fail closed: {covered_patch}"
    );
}

#[test]
fn legacy_read_paragraph_range_honors_section_even_when_max_bytes_is_supplied() {
    let reg = Registry::new(LIMITS);
    let now = Instant::now();
    let created = call(&reg, "win-sec", json!({ "op": "createBlank" }), now);
    assert_eq!(created["ok"], true, "{created}");
    let sid = created["sessionId"].as_str().unwrap().to_string();

    // Create 2 sections, then populate section 0 and section 1 with distinct text.
    let setup = call(
        &reg,
        "win-sec",
        json!({
            "op": "executeBatch",
            "sessionId": sid,
            "label": "two-sections",
            "commands": [
                { "SplitSection": { "section": 0, "paragraph": 0 } },
                { "InsertText": { "section": 0, "paragraph": 0, "char_offset": 0, "text": "SEC0-ALPHA" } },
                { "InsertText": { "section": 1, "paragraph": 0, "char_offset": 0, "text": "SEC1-BETA" } }
            ]
        }),
        now,
    );
    assert_eq!(setup["ok"], true, "{setup}");

    // Supplying `section: 1, start: 0, count: 5, maxBytes: 4096` MUST route to legacy (section, start)
    // and return section 1's paragraph rather than misrouting to flat cursor index 0 (section 0).
    let legacy = call(
        &reg,
        "win-sec",
        json!({
            "op": "readParagraphRange",
            "sessionId": sid,
            "section": 1,
            "start": 0,
            "count": 5,
            "maxBytes": 4096
        }),
        now,
    );
    assert_eq!(legacy["ok"], true, "{legacy}");
    let paras = legacy["paragraphs"].as_array().expect("paragraphs array");
    assert_eq!(paras.len(), 1);
    assert_eq!(paras[0]["section"], 1);
    let first_text = paras[0]
        .as_str()
        .or_else(|| paras[0]["text"].as_str())
        .unwrap_or("");
    assert_eq!(
        first_text, "SEC1-BETA",
        "section=1 with maxBytes must read section 1, not flat index 0: {legacy}"
    );
}

#[test]
fn extended_char_and_para_formats_roundtrip_and_snapshot_undo() {
    let reg = Registry::new(LIMITS);
    let now = Instant::now();
    let created = call(&reg, "win-fmt", json!({ "op": "createBlank" }), now);
    let sid = created["sessionId"].as_str().unwrap().to_string();

    let ins = call(
        &reg,
        "win-fmt",
        json!({
            "op": "executeCommand",
            "sessionId": sid,
            "command": { "InsertText": { "section": 0, "paragraph": 0, "char_offset": 0, "text": "서식 테스트 문장입니다" } }
        }),
        now,
    );
    assert_eq!(ins["ok"], true, "{ins}");

    let snap0 = call(
        &reg,
        "win-fmt",
        json!({ "op": "saveSnapshot", "sessionId": sid }),
        now,
    );
    assert_eq!(snap0["ok"], true, "{snap0}");
    let snap0_id = snap0["snapshotId"].as_u64().unwrap();

    // Apply extended character format to [3..6] ("테스트") only.
    let cfmt = call(
        &reg,
        "win-fmt",
        json!({
            "op": "applyCharFormat",
            "sessionId": sid,
            "spec": {
                "section": 0,
                "paragraph": 0,
                "startChar": 3,
                "endChar": 6,
                "bold": true,
                "italic": true,
                "underlineType": "Top",
                "underlineShape": 12,
                "underlineColor": "#112233",
                "strikethrough": true,
                "strikeShape": 2,
                "strikeColor": "#AA0000",
                "fontName": "맑은 고딕",
                "fontSize": 1400,
                "textColor": "#0033FF",
                "shadeColor": "#FFFF00",
                "superscript": true,
                "kerning": true,
                "emboss": true,
                "outlineType": 1,
                "shadowType": 2,
                "shadowColor": "#444444",
                "shadowOffsetX": 15,
                "shadowOffsetY": -10,
                "emphasisDot": 1
            }
        }),
        now,
    );
    assert_eq!(cfmt["ok"], true, "{cfmt}");

    // Readback inside formatted span vs outside formatted span.
    let inside = call(
        &reg,
        "win-fmt",
        json!({ "op": "getCharProperties", "sessionId": sid, "section": 0, "para": 0, "charOffset": 4 }),
        now,
    );
    assert_eq!(inside["ok"], true, "{inside}");
    let ip = &inside["properties"];
    assert_eq!(ip["bold"], true);
    assert_eq!(ip["italic"], true);
    assert_eq!(ip["underline"], true);
    assert_eq!(ip["underlineType"], "Top");
    assert_eq!(ip["underlineShape"], 12);
    assert_eq!(ip["underlineColor"], "#112233");
    assert_eq!(ip["strikethrough"], true);
    assert_eq!(ip["strikeShape"], 2);
    assert_eq!(ip["strikeColor"], "#AA0000");
    assert_eq!(ip["fontName"], "맑은 고딕");
    assert_eq!(ip["fontSize"], 1400);
    assert_eq!(ip["textColor"], "#0033FF");
    assert_eq!(ip["shadeColor"], "#FFFF00");
    assert_eq!(ip["superscript"], true);
    assert_eq!(ip["subscript"], false);
    assert_eq!(ip["kerning"], true);
    assert_eq!(ip["emboss"], true);
    assert_eq!(ip["outlineType"], 1);
    assert_eq!(ip["shadowType"], 2);
    assert_eq!(ip["shadowColor"], "#444444");
    assert_eq!(ip["shadowOffsetX"], 15);
    assert_eq!(ip["shadowOffsetY"], -10);
    assert_eq!(ip["emphasisDot"], 1);

    let outside = call(
        &reg,
        "win-fmt",
        json!({ "op": "getCharProperties", "sessionId": sid, "section": 0, "para": 0, "charOffset": 0 }),
        now,
    );
    assert_eq!(outside["properties"]["bold"], false);
    assert_eq!(outside["properties"]["superscript"], false);

    // Apply subscript clears superscript cleanly.
    let sub = call(
        &reg,
        "win-fmt",
        json!({
            "op": "applyCharFormat",
            "sessionId": sid,
            "spec": { "section": 0, "paragraph": 0, "startChar": 3, "endChar": 6, "subscript": true, "engrave": true }
        }),
        now,
    );
    assert_eq!(sub["ok"], true, "{sub}");
    let after_sub = call(
        &reg,
        "win-fmt",
        json!({ "op": "getCharProperties", "sessionId": sid, "section": 0, "para": 0, "charOffset": 4 }),
        now,
    );
    assert_eq!(after_sub["properties"]["subscript"], true);
    assert_eq!(after_sub["properties"]["superscript"], false);
    assert_eq!(after_sub["properties"]["engrave"], true);

    // Apply extended paragraph format.
    let pfmt = call(
        &reg,
        "win-fmt",
        json!({
            "op": "applyParaFormat",
            "sessionId": sid,
            "spec": {
                "section": 0,
                "paragraph": 0,
                "alignment": "division",
                "lineSpacing": 220,
                "lineSpacingType": "SpaceOnly",
                "indent": 500,
                "marginLeft": 300,
                "marginRight": 200,
                "spacingBefore": 400,
                "spacingAfter": 600,
                "headType": "Outline",
                "paraLevel": 2,
                "numberingId": 0,
                "widowOrphan": true,
                "keepWithNext": true,
                "keepLines": true,
                "pageBreakBefore": true,
                "verticalAlign": 2
            }
        }),
        now,
    );
    assert_eq!(pfmt["ok"], true, "{pfmt}");

    let pprops = call(
        &reg,
        "win-fmt",
        json!({ "op": "getParaProperties", "sessionId": sid, "section": 0, "para": 0 }),
        now,
    );
    assert_eq!(pprops["ok"], true, "{pprops}");
    let pp = &pprops["properties"];
    assert_eq!(pp["alignment"], "distributeSpace");
    assert_eq!(pp["lineSpacing"], 220);
    assert_eq!(pp["lineSpacingType"], "SpaceOnly");
    assert_eq!(pp["indentHu"], 500);
    assert_eq!(pp["marginLeftHu"], 300);
    assert_eq!(pp["marginRightHu"], 200);
    assert_eq!(pp["spaceBeforeHu"], 400);
    assert_eq!(pp["spaceAfterHu"], 600);
    assert_eq!(pp["headType"], "Outline");
    assert_eq!(pp["paraLevel"], 2);
    assert_eq!(pp["widowOrphan"], true);
    assert_eq!(pp["keepWithNext"], true);
    assert_eq!(pp["keepLines"], true);
    assert_eq!(pp["pageBreakBefore"], true);
    assert_eq!(pp["verticalAlign"], 2);

    // Export HWPX and HWP 5.0 and verify extended formatting survives roundtrip.
    for export_op in ["exportHwpx", "exportHwp"] {
        let exported = call(
            &reg,
            "win-fmt",
            json!({ "op": export_op, "sessionId": sid }),
            now,
        );
        assert_eq!(exported["ok"], true, "{export_op}: {exported}");
        let b64 = exported["bytesBase64"].as_str().unwrap();
        let reopened = call(
            &reg,
            "win-fmt",
            json!({ "op": "openBytes", "bytesBase64": b64 }),
            now,
        );
        assert_eq!(reopened["ok"], true, "{export_op}: {reopened}");
        let rsid = reopened["sessionId"].as_str().unwrap().to_string();
        let rchar = call(
            &reg,
            "win-fmt",
            json!({ "op": "getCharProperties", "sessionId": rsid, "section": 0, "para": 0, "charOffset": 4 }),
            now,
        );
        assert_eq!(rchar["properties"]["bold"], true, "{export_op}: {rchar}");
        assert_eq!(rchar["properties"]["italic"], true, "{export_op}: {rchar}");
        assert_eq!(
            rchar["properties"]["fontSize"], 1400,
            "{export_op}: {rchar}"
        );
        assert_eq!(
            rchar["properties"]["textColor"], "#0033FF",
            "{export_op}: {rchar}"
        );
        assert_eq!(
            rchar["properties"]["shadeColor"], "#FFFF00",
            "{export_op}: {rchar}"
        );
        let rpara = call(
            &reg,
            "win-fmt",
            json!({ "op": "getParaProperties", "sessionId": rsid, "section": 0, "para": 0 }),
            now,
        );
        assert_eq!(
            rpara["properties"]["alignment"], "distributeSpace",
            "{export_op}: {rpara}"
        );
        assert_eq!(
            rpara["properties"]["widowOrphan"], true,
            "{export_op}: {rpara}"
        );
        assert_eq!(
            rpara["properties"]["keepWithNext"], true,
            "{export_op}: {rpara}"
        );
        assert_eq!(
            rpara["properties"]["pageBreakBefore"], true,
            "{export_op}: {rpara}"
        );
        let _ = call(
            &reg,
            "win-fmt",
            json!({ "op": "close", "sessionId": rsid }),
            now,
        );
    }

    // Snapshot restore reverts extended formats atomically.
    let restored = call(
        &reg,
        "win-fmt",
        json!({ "op": "restoreSnapshot", "sessionId": sid, "snapshotId": snap0_id }),
        now,
    );
    assert_eq!(restored["ok"], true, "{restored}");
    assert_eq!(restored["result"], true);
    let reverted_char = call(
        &reg,
        "win-fmt",
        json!({ "op": "getCharProperties", "sessionId": sid, "section": 0, "para": 0, "charOffset": 4 }),
        now,
    );
    assert_eq!(reverted_char["properties"]["bold"], false);
    assert_eq!(reverted_char["properties"]["fontSize"], 1000);
    let reverted_para = call(
        &reg,
        "win-fmt",
        json!({ "op": "getParaProperties", "sessionId": sid, "section": 0, "para": 0 }),
        now,
    );
    assert_eq!(reverted_para["properties"]["widowOrphan"], false);
    assert_eq!(reverted_para["properties"]["alignment"], "justify");
}

#[test]
fn table_cell_format_split_merge_roundtrip_and_fail_closed_bounds() {
    use consorsoffice_formats::hwp_engine::MAX_CELL_PARAGRAPHS;

    let reg = Registry::new(LIMITS);
    let now = Instant::now();
    let created = call(&reg, "win-cell", json!({ "op": "createBlank" }), now);
    let sid = created["sessionId"].as_str().unwrap().to_string();

    let tbl = call(
        &reg,
        "win-cell",
        json!({
            "op": "executeCommand",
            "sessionId": sid,
            "command": { "InsertTable": { "section": 0, "paragraph_index": 0, "rows": 2, "cols": 2 } }
        }),
        now,
    );
    assert_eq!(tbl["ok"], true, "{tbl}");
    let ins = call(
        &reg,
        "win-cell",
        json!({
            "op": "setTableCellText",
            "sessionId": sid,
            "section": 0,
            "para": 0,
            "tableIndex": 0,
            "row": 0,
            "col": 1,
            "text": "가나다라마바"
        }),
        now,
    );
    assert_eq!(ins["ok"], true, "{ins}");

    let snap = call(
        &reg,
        "win-cell",
        json!({ "op": "saveSnapshot", "sessionId": sid }),
        now,
    );
    let snap_id = snap["snapshotId"].as_u64().unwrap();

    // Format char & para inside cell (0,1)
    let cf = call(
        &reg,
        "win-cell",
        json!({
            "op": "applyCharFormatInCell",
            "sessionId": sid,
            "section": 0,
            "para": 0,
            "tableIndex": 0,
            "row": 0,
            "col": 1,
            "cellPara": 0,
            "startChar": 1,
            "endChar": 4,
            "props": { "bold": true, "textColor": "#CC0000", "shadeColor": "#EFEFEF", "underline": true }
        }),
        now,
    );
    assert_eq!(cf["ok"], true, "{cf}");
    let cp_in = call(
        &reg,
        "win-cell",
        json!({
            "op": "getCellCharProperties",
            "sessionId": sid,
            "section": 0, "para": 0, "tableIndex": 0, "row": 0, "col": 1, "cellPara": 0, "charOffset": 2
        }),
        now,
    );
    assert_eq!(cp_in["properties"]["bold"], true, "{cp_in}");
    assert_eq!(cp_in["properties"]["textColor"], "#CC0000");
    assert_eq!(cp_in["properties"]["shadeColor"], "#EFEFEF");
    assert_eq!(cp_in["properties"]["underline"], true);

    let cp_out = call(
        &reg,
        "win-cell",
        json!({
            "op": "getCellCharProperties",
            "sessionId": sid,
            "section": 0, "para": 0, "tableIndex": 0, "row": 0, "col": 1, "cellPara": 0, "charOffset": 0
        }),
        now,
    );
    assert_eq!(cp_out["properties"]["bold"], false);

    let pf = call(
        &reg,
        "win-cell",
        json!({
            "op": "applyParaFormatInCell",
            "sessionId": sid,
            "section": 0, "para": 0, "tableIndex": 0, "row": 0, "col": 1, "cellPara": 0,
            "props": { "alignment": "right", "lineSpacing": 190, "spacingAfter": 200, "widowOrphan": true }
        }),
        now,
    );
    assert_eq!(pf["ok"], true, "{pf}");
    let pp = call(
        &reg,
        "win-cell",
        json!({
            "op": "getCellParaProperties",
            "sessionId": sid,
            "section": 0, "para": 0, "tableIndex": 0, "row": 0, "col": 1, "cellPara": 0
        }),
        now,
    );
    assert_eq!(pp["properties"]["alignment"], "right", "{pp}");
    assert_eq!(pp["properties"]["lineSpacing"], 190);
    assert_eq!(pp["properties"]["spacingAfter"], 200);
    assert_eq!(pp["properties"]["widowOrphan"], true);

    // Split cell paragraph preserving runs on both halves.
    let split = call(
        &reg,
        "win-cell",
        json!({
            "op": "splitParagraphInCell",
            "sessionId": sid,
            "section": 0, "para": 0, "tableIndex": 0, "row": 0, "col": 1, "cellPara": 0, "charOffset": 3
        }),
        now,
    );
    assert_eq!(split["ok"], true, "{split}");
    assert_eq!(split["result"]["paragraphCount"], 2);
    let p0_txt = call(
        &reg,
        "win-cell",
        json!({
            "op": "getTableCellParaText",
            "sessionId": sid,
            "section": 0, "para": 0, "tableIndex": 0, "row": 0, "col": 1, "cellPara": 0
        }),
        now,
    );
    let p1_txt = call(
        &reg,
        "win-cell",
        json!({
            "op": "getTableCellParaText",
            "sessionId": sid,
            "section": 0, "para": 0, "tableIndex": 0, "row": 0, "col": 1, "cellPara": 1
        }),
        now,
    );
    assert_eq!(p0_txt["text"], "가나다");
    assert_eq!(p1_txt["text"], "라마바");

    // Formatted bold run carried onto first char of second split paragraph ("라").
    let p1_char = call(
        &reg,
        "win-cell",
        json!({
            "op": "getCellCharProperties",
            "sessionId": sid,
            "section": 0, "para": 0, "tableIndex": 0, "row": 0, "col": 1, "cellPara": 1, "charOffset": 0
        }),
        now,
    );
    assert_eq!(p1_char["properties"]["bold"], true, "{p1_char}");

    // Export HWPX and HWP 5.0 roundtrip preserves cell split + formatting.
    for export_op in ["exportHwpx", "exportHwp"] {
        let exported = call(
            &reg,
            "win-cell",
            json!({ "op": export_op, "sessionId": sid }),
            now,
        );
        assert_eq!(exported["ok"], true, "{export_op}: {exported}");
        let reopened = call(
            &reg,
            "win-cell",
            json!({ "op": "openBytes", "bytesBase64": exported["bytesBase64"] }),
            now,
        );
        let rsid = reopened["sessionId"].as_str().unwrap().to_string();
        let rp1 = call(
            &reg,
            "win-cell",
            json!({
                "op": "getTableCellParaText",
                "sessionId": rsid,
                "section": 0, "para": 0, "tableIndex": 0, "row": 0, "col": 1, "cellPara": 1
            }),
            now,
        );
        assert_eq!(rp1["text"], "라마바", "{export_op}: {rp1}");
        let rcf = call(
            &reg,
            "win-cell",
            json!({
                "op": "getCellCharProperties",
                "sessionId": rsid,
                "section": 0, "para": 0, "tableIndex": 0, "row": 0, "col": 1, "cellPara": 1, "charOffset": 0
            }),
            now,
        );
        assert_eq!(rcf["properties"]["bold"], true, "{export_op}: {rcf}");
        let rpf = call(
            &reg,
            "win-cell",
            json!({
                "op": "getCellParaProperties",
                "sessionId": rsid,
                "section": 0, "para": 0, "tableIndex": 0, "row": 0, "col": 1, "cellPara": 0
            }),
            now,
        );
        assert_eq!(
            rpf["properties"]["alignment"], "right",
            "{export_op}: {rpf}"
        );
        let _ = call(
            &reg,
            "win-cell",
            json!({ "op": "close", "sessionId": rsid }),
            now,
        );
    }

    // Merge cell paragraph 1 back into 0.
    let merged = call(
        &reg,
        "win-cell",
        json!({
            "op": "mergeParagraphInCell",
            "sessionId": sid,
            "section": 0, "para": 0, "tableIndex": 0, "row": 0, "col": 1, "cellPara": 0
        }),
        now,
    );
    assert_eq!(merged["ok"], true, "{merged}");
    assert_eq!(merged["result"]["paragraphCount"], 1);
    let merged_txt = call(
        &reg,
        "win-cell",
        json!({
            "op": "getTableCellParaText",
            "sessionId": sid,
            "section": 0, "para": 0, "tableIndex": 0, "row": 0, "col": 1, "cellPara": 0
        }),
        now,
    );
    assert_eq!(merged_txt["text"], "가나다라마바");

    // Snapshot restore undoes cell format + split cleanly.
    let restored = call(
        &reg,
        "win-cell",
        json!({ "op": "restoreSnapshot", "sessionId": sid, "snapshotId": snap_id }),
        now,
    );
    assert_eq!(restored["ok"], true, "{restored}");
    let after_restore = call(
        &reg,
        "win-cell",
        json!({
            "op": "getCellCharProperties",
            "sessionId": sid,
            "section": 0, "para": 0, "tableIndex": 0, "row": 0, "col": 1, "cellPara": 0, "charOffset": 2
        }),
        now,
    );
    assert_eq!(after_restore["properties"]["bold"], false);

    // Fail-Closed rejections: out-of-bounds cell/para/range, invalid color, invalid strikeShape, invalid outlineType, max cell paragraphs.
    for bad_req in [
        json!({ "op": "applyCharFormatInCell", "sessionId": sid, "section": 0, "para": 0, "tableIndex": 0, "row": 9, "col": 0, "cellPara": 0, "startChar": 0, "endChar": 1, "props": { "bold": true } }),
        json!({ "op": "applyCharFormatInCell", "sessionId": sid, "section": 0, "para": 0, "tableIndex": 0, "row": 0, "col": 1, "cellPara": 0, "startChar": 0, "endChar": 999, "props": { "bold": true } }),
        json!({ "op": "applyCharFormatInCell", "sessionId": sid, "section": 0, "para": 0, "tableIndex": 0, "row": 0, "col": 1, "cellPara": 0, "startChar": 0, "endChar": 1, "props": { "textColor": "javascript:1" } }),
        json!({ "op": "applyCharFormatInCell", "sessionId": sid, "section": 0, "para": 0, "tableIndex": 0, "row": 0, "col": 1, "cellPara": 0, "startChar": 0, "endChar": 1, "props": { "strikeShape": 13 } }),
        json!({ "op": "applyParaFormatInCell", "sessionId": sid, "section": 0, "para": 0, "tableIndex": 0, "row": 0, "col": 1, "cellPara": 9, "props": { "alignment": "center" } }),
        json!({ "op": "applyParaFormatInCell", "sessionId": sid, "section": 0, "para": 0, "tableIndex": 0, "row": 0, "col": 1, "cellPara": 0, "props": { "verticalAlign": 9 } }),
        json!({ "op": "splitParagraphInCell", "sessionId": sid, "section": 0, "para": 0, "tableIndex": 0, "row": 0, "col": 1, "cellPara": 0, "charOffset": 999 }),
        json!({ "op": "mergeParagraphInCell", "sessionId": sid, "section": 0, "para": 0, "tableIndex": 0, "row": 0, "col": 1, "cellPara": 0 }),
        json!({ "op": "getCharProperties", "sessionId": sid, "section": 0, "para": 0, "charOffset": 999 }),
    ] {
        let res = call(&reg, "win-cell", bad_req, now);
        assert_eq!(res["ok"], false, "expected Fail-Closed rejection: {res}");
    }

    // Enforce MAX_CELL_PARAGRAPHS cap (256).
    for i in 1..MAX_CELL_PARAGRAPHS {
        let s = call(
            &reg,
            "win-cell",
            json!({
                "op": "splitParagraphInCell",
                "sessionId": sid,
                "section": 0, "para": 0, "tableIndex": 0, "row": 0, "col": 0, "cellPara": i - 1, "charOffset": 0
            }),
            now,
        );
        assert_eq!(s["ok"], true, "split #{i} failed: {s}");
    }
    let over_cap = call(
        &reg,
        "win-cell",
        json!({
            "op": "splitParagraphInCell",
            "sessionId": sid,
            "section": 0, "para": 0, "tableIndex": 0, "row": 0, "col": 0, "cellPara": 0, "charOffset": 0
        }),
        now,
    );
    assert_eq!(over_cap["ok"], false, "{over_cap}");
    assert_eq!(over_cap["code"], "budget_exceeded", "{over_cap}");
}

#[test]
fn hwp_extended_format_and_cell_ops_support_undo_redo_and_fail_closed_atomicity() {
    let reg = Registry::new(LIMITS);
    let now = Instant::now();
    let opened = call(&reg, "win-undo", json!({ "op": "createBlank" }), now);
    let sid = opened["sessionId"].as_str().unwrap().to_string();

    // Seed body paragraph 0 and a 1x2 table in paragraph 1.
    assert_eq!(
        call(
            &reg,
            "win-undo",
            json!({
                "op": "executeCommand",
                "sessionId": sid,
                "command": { "InsertText": { "section": 0, "paragraph": 0, "char_offset": 0, "text": "한글서식테스트" } }
            }),
            now,
        )["ok"],
        true
    );
    assert_eq!(
        call(
            &reg,
            "win-undo",
            json!({
                "op": "executeCommand",
                "sessionId": sid,
                "command": { "InsertTable": { "section": 0, "paragraph_index": 1, "rows": 1, "cols": 2 } }
            }),
            now,
        )["ok"],
        true
    );
    assert_eq!(
        call(
            &reg,
            "win-undo",
            json!({ "op": "setTableCellText", "sessionId": sid, "section": 0, "para": 1, "tableIndex": 0, "row": 0, "col": 0, "text": "셀문단" }),
            now,
        )["ok"],
        true
    );

    // 1. Body applyCharFormat undo + redo.
    assert_eq!(
        call(
            &reg,
            "win-undo",
            json!({
                "op": "applyCharFormat",
                "sessionId": sid,
                "spec": { "section": 0, "para": 0, "startChar": 0, "endChar": 4, "bold": true, "emboss": true }
            }),
            now,
        )["ok"],
        true
    );
    assert_eq!(
        call(
            &reg,
            "win-undo",
            json!({ "op": "getCharProperties", "sessionId": sid, "section": 0, "para": 0, "charOffset": 0 }),
            now,
        )["properties"]["emboss"],
        true
    );
    let u1 = call(
        &reg,
        "win-undo",
        json!({ "op": "undo", "sessionId": sid }),
        now,
    );
    assert_eq!(u1["ok"], true, "{u1}");
    assert_eq!(
        call(
            &reg,
            "win-undo",
            json!({ "op": "getCharProperties", "sessionId": sid, "section": 0, "para": 0, "charOffset": 0 }),
            now,
        )["properties"]["emboss"],
        false
    );
    assert_eq!(
        call(
            &reg,
            "win-undo",
            json!({ "op": "redo", "sessionId": sid }),
            now
        )["ok"],
        true
    );
    assert_eq!(
        call(
            &reg,
            "win-undo",
            json!({ "op": "getCharProperties", "sessionId": sid, "section": 0, "para": 0, "charOffset": 0 }),
            now,
        )["properties"]["emboss"],
        true
    );

    // 2. Body applyParaFormat undo + redo.
    assert_eq!(
        call(
            &reg,
            "win-undo",
            json!({
                "op": "applyParaFormat",
                "sessionId": sid,
                "spec": { "section": 0, "para": 0, "alignment": "center", "keepLines": true }
            }),
            now,
        )["ok"],
        true
    );
    assert_eq!(
        call(
            &reg,
            "win-undo",
            json!({ "op": "getParaProperties", "sessionId": sid, "section": 0, "para": 0 }),
            now,
        )["properties"]["alignment"],
        "center"
    );
    assert_eq!(
        call(
            &reg,
            "win-undo",
            json!({ "op": "undo", "sessionId": sid }),
            now
        )["ok"],
        true
    );
    assert_ne!(
        call(
            &reg,
            "win-undo",
            json!({ "op": "getParaProperties", "sessionId": sid, "section": 0, "para": 0 }),
            now,
        )["properties"]["alignment"],
        "center"
    );

    // 3. Cell char format, cell para format, splitParagraphInCell, mergeParagraphInCell each undo cleanly.
    assert_eq!(
        call(
            &reg,
            "win-undo",
            json!({
                "op": "applyCharFormatInCell",
                "sessionId": sid,
                "section": 0, "para": 1, "tableIndex": 0, "row": 0, "col": 0, "cellPara": 0,
                "startChar": 0, "endChar": 3, "props": { "bold": true, "engrave": true }
            }),
            now,
        )["ok"],
        true
    );
    assert_eq!(
        call(
            &reg,
            "win-undo",
            json!({ "op": "undo", "sessionId": sid }),
            now
        )["ok"],
        true
    );
    assert_eq!(
        call(
            &reg,
            "win-undo",
            json!({
                "op": "getCellCharProperties",
                "sessionId": sid,
                "section": 0, "para": 1, "tableIndex": 0, "row": 0, "col": 0, "cellPara": 0, "charOffset": 0
            }),
            now,
        )["properties"]["engrave"],
        false
    );

    assert_eq!(
        call(
            &reg,
            "win-undo",
            json!({
                "op": "applyParaFormatInCell",
                "sessionId": sid,
                "section": 0, "para": 1, "tableIndex": 0, "row": 0, "col": 0, "cellPara": 0,
                "props": { "alignment": "right" }
            }),
            now,
        )["ok"],
        true
    );
    assert_eq!(
        call(
            &reg,
            "win-undo",
            json!({ "op": "undo", "sessionId": sid }),
            now
        )["ok"],
        true
    );
    assert_ne!(
        call(
            &reg,
            "win-undo",
            json!({
                "op": "getCellParaProperties",
                "sessionId": sid,
                "section": 0, "para": 1, "tableIndex": 0, "row": 0, "col": 0, "cellPara": 0
            }),
            now,
        )["properties"]["alignment"],
        "right"
    );

    assert_eq!(
        call(
            &reg,
            "win-undo",
            json!({
                "op": "splitParagraphInCell",
                "sessionId": sid,
                "section": 0, "para": 1, "tableIndex": 0, "row": 0, "col": 0, "cellPara": 0, "charOffset": 1
            }),
            now,
        )["ok"],
        true
    );
    assert_eq!(
        call(
            &reg,
            "win-undo",
            json!({
                "op": "mergeParagraphInCell",
                "sessionId": sid,
                "section": 0, "para": 1, "tableIndex": 0, "row": 0, "col": 0, "cellPara": 0
            }),
            now,
        )["ok"],
        true
    );
    // Undoing merge restores 2 paragraphs ("셀" / "문단"); undoing split restores 1 ("셀문단").
    assert_eq!(
        call(
            &reg,
            "win-undo",
            json!({ "op": "undo", "sessionId": sid }),
            now
        )["ok"],
        true
    );
    assert_eq!(
        call(
            &reg,
            "win-undo",
            json!({
                "op": "getTableCellParaText",
                "sessionId": sid,
                "section": 0, "para": 1, "tableIndex": 0, "row": 0, "col": 0, "cellPara": 1
            }),
            now,
        )["text"],
        "문단"
    );
    assert_eq!(
        call(
            &reg,
            "win-undo",
            json!({ "op": "undo", "sessionId": sid }),
            now
        )["ok"],
        true
    );
    assert_eq!(
        call(
            &reg,
            "win-undo",
            json!({
                "op": "getTableCellParaText",
                "sessionId": sid,
                "section": 0, "para": 1, "tableIndex": 0, "row": 0, "col": 0, "cellPara": 0
            }),
            now,
        )["text"],
        "셀문단"
    );
}

#[test]
fn equation_properties_roundtrip_through_native_engine_and_fail_closed() {
    let reg = Registry::new(LIMITS);
    let now = Instant::now();
    let created = call(
        &reg,
        "win-eq",
        json!({ "op": "createBlank", "fileName": "수식.hwp" }),
        now,
    );
    assert_eq!(created["ok"], true, "{created}");
    let sid = created["sessionId"]
        .as_str()
        .expect("sessionId")
        .to_string();

    // The studio bridge inserts an equation paragraph and applies the requested font/color in
    // one atomic batch so undo/redo stays a single frame.
    let inserted = call(
        &reg,
        "win-eq",
        json!({
            "op": "executeBatch",
            "sessionId": sid,
            "label": "insert-equation",
            "includeCacheSync": true,
            "commands": [
                { "InsertEquation": { "section": 0, "paragraph_index": 1, "script": "" } },
                {
                    "UpdateEquation": {
                        "section": 0,
                        "paragraph": 1,
                        "control_index": 0,
                        "script": "",
                        "base_size_pt": 10.0,
                        "color": { "r": 0, "g": 0, "b": 0 }
                    }
                }
            ]
        }),
        now,
    );
    assert_eq!(inserted["ok"], true, "{inserted}");
    assert_eq!(inserted["paraCounts"], json!([2]));

    // Editor cache carries the equation properties the dialog restores synchronously.
    let cached = &inserted["editorCache"]["sections"][0]["paragraphs"][1]["controls"][0];
    assert_eq!(cached["kind"], "equation");
    assert_eq!(cached["script"], "");
    assert_eq!(cached["fontSize"], 1000);
    assert_eq!(cached["color"], 0);
    assert_eq!(cached["treatAsChar"], true);

    let initial = call(
        &reg,
        "win-eq",
        json!({
            "op": "getEquationProperties",
            "sessionId": sid,
            "section": 0,
            "para": 1,
            "controlIndex": 0
        }),
        now,
    );
    assert_eq!(initial["ok"], true, "{initial}");
    assert_eq!(initial["script"], "");
    assert_eq!(initial["fontSize"], 1000);
    assert_eq!(initial["color"], 0);
    assert_eq!(initial["baseline"], 0);
    assert_eq!(initial["fontName"], "");

    let updated = call(
        &reg,
        "win-eq",
        json!({
            "op": "executeCommand",
            "sessionId": sid,
            "command": {
                "UpdateEquation": {
                    "section": 0,
                    "paragraph": 1,
                    "control_index": 0,
                    "script": "x^2 + y^2 = z^2",
                    "base_size_pt": 14.0,
                    "color": { "r": 255, "g": 0, "b": 0 }
                }
            }
        }),
        now,
    );
    assert_eq!(updated["ok"], true, "{updated}");
    let after_update = call(
        &reg,
        "win-eq",
        json!({
            "op": "getEquationProperties",
            "sessionId": sid,
            "section": 0,
            "para": 1,
            "controlIndex": 0
        }),
        now,
    );
    assert_eq!(after_update["script"], "x^2 + y^2 = z^2");
    assert_eq!(after_update["fontSize"], 1400);
    assert_eq!(after_update["color"], 255, "HWP COLORREF 0x00BBGGRR red");

    // Undo/redo of the property edit keeps the equation round-trip intact.
    assert_eq!(
        call(
            &reg,
            "win-eq",
            json!({ "op": "undo", "sessionId": sid }),
            now
        )["ok"],
        true
    );
    let after_undo = call(
        &reg,
        "win-eq",
        json!({
            "op": "getEquationProperties",
            "sessionId": sid,
            "section": 0,
            "para": 1,
            "controlIndex": 0
        }),
        now,
    );
    assert_eq!(after_undo["script"], "");
    assert_eq!(after_undo["fontSize"], 1000);
    assert_eq!(
        call(
            &reg,
            "win-eq",
            json!({ "op": "redo", "sessionId": sid }),
            now
        )["ok"],
        true
    );
    let after_redo = call(
        &reg,
        "win-eq",
        json!(
            {
                "op": "getEquationProperties",
                "sessionId": sid,
                "section": 0,
                "para": 1,
                "controlIndex": 0
            }
        ),
        now,
    );
    assert_eq!(after_redo["script"], "x^2 + y^2 = z^2");
    assert_eq!(after_redo["fontSize"], 1400);
    assert_eq!(after_redo["color"], 255);

    // Export → reopen keeps the equation script, size and color.
    for (export_op, expected_fmt) in [("exportHwp", "hwp"), ("exportHwpx", "hwpx")] {
        let exported = call(
            &reg,
            "win-eq",
            json!({ "op": export_op, "sessionId": sid }),
            now,
        );
        assert_eq!(exported["ok"], true, "{exported}");
        assert_eq!(exported["format"], expected_fmt);
        let b64 = exported["bytesBase64"].as_str().expect("bytesBase64");
        let reopened = call(
            &reg,
            "win-eq",
            json!({ "op": "openBytes", "bytesBase64": b64, "fileName": format!("roundtrip.{expected_fmt}") }),
            now,
        );
        assert_eq!(reopened["ok"], true, "{reopened}");
        let reopened_id = reopened["sessionId"].as_str().expect("reopened sid");
        let reopened_props = call(
            &reg,
            "win-eq",
            json!({
                "op": "getEquationProperties",
                "sessionId": reopened_id,
                "section": 0,
                "para": 1,
                "controlIndex": 0
            }),
            now,
        );
        assert_eq!(reopened_props["ok"], true, "{reopened_props}");
        assert_eq!(reopened_props["script"], "x^2 + y^2 = z^2");
        assert_eq!(reopened_props["fontSize"], 1400);
        assert_eq!(reopened_props["color"], 255);
        assert_eq!(
            call(
                &reg,
                "win-eq",
                json!({ "op": "close", "sessionId": reopened_id }),
                now
            )["closed"],
            true
        );
    }

    // Fail-closed on missing equation, out-of-range coordinates and unknown target.
    let missing_control = call(
        &reg,
        "win-eq",
        json!({
            "op": "getEquationProperties",
            "sessionId": sid,
            "section": 0,
            "para": 1,
            "controlIndex": 1
        }),
        now,
    );
    assert_eq!(missing_control["ok"], false, "{missing_control}");
    assert_eq!(missing_control["code"], "invalid_argument");
    let missing_para = call(
        &reg,
        "win-eq",
        json!({
            "op": "getEquationProperties",
            "sessionId": sid,
            "section": 0,
            "para": 99,
            "controlIndex": 0
        }),
        now,
    );
    assert_eq!(missing_para["ok"], false, "{missing_para}");
    assert_eq!(missing_para["code"], "invalid_argument");
    let missing_update = call(
        &reg,
        "win-eq",
        json!({
            "op": "executeCommand",
            "sessionId": sid,
            "command": {
                "UpdateEquation": {
                    "section": 0,
                    "paragraph": 0,
                    "control_index": 3,
                    "script": "nope"
                }
            }
        }),
        now,
    );
    assert_eq!(missing_update["ok"], false, "{missing_update}");
    assert_eq!(missing_update["code"], "invalid_argument");

    // Preview SVG comes from the same native equation layout as page rendering.
    let preview = call(
        &reg,
        "win-eq",
        json!({
            "op": "renderEquationPreview",
            "sessionId": sid,
            "script": "x^2 + y^2 = z^2",
            "fontSize": 1000,
            "color": 0
        }),
        now,
    );
    assert_eq!(preview["ok"], true, "{preview}");
    let svg = preview["svg"].as_str().expect("svg");
    assert!(svg.starts_with("<svg"), "{svg}");
    assert!(svg.contains("hwp-eq-svg"), "{svg}");
    let empty_preview = call(
        &reg,
        "win-eq",
        json!({ "op": "renderEquationPreview", "sessionId": sid, "script": "   " }),
        now,
    );
    assert_eq!(empty_preview["ok"], true, "{empty_preview}");
    assert_eq!(empty_preview["svg"], "");
    let invalid_preview = call(
        &reg,
        "win-eq",
        json!({
            "op": "renderEquationPreview",
            "sessionId": sid,
            "script": "x",
            "fontSize": 50,
            "color": 0
        }),
        now,
    );
    assert_eq!(invalid_preview["ok"], false, "{invalid_preview}");
    assert_eq!(invalid_preview["code"], "invalid_argument");
}

#[test]
fn control_layout_rpc_tracks_equation_selection_box_and_delete_roundtrip() {
    let reg = Registry::new(LIMITS);
    let now = Instant::now();
    let created = call(
        &reg,
        "win-layout",
        json!({ "op": "createBlank", "fileName": "개체선택.hwp", "initialLayerTreesMax": 1 }),
        now,
    );
    assert_eq!(created["ok"], true, "{created}");
    let sid = created["sessionId"]
        .as_str()
        .expect("sessionId")
        .to_string();
    assert_eq!(
        created["snapshot"]["initialControlLayouts"]["0"],
        json!([]),
        "blank page exposes an empty control layout list"
    );

    let inserted = call(
        &reg,
        "win-layout",
        json!({
            "op": "executeBatch",
            "sessionId": sid,
            "label": "insert-equation",
            "includeDirtyPagesMax": 4,
            "includeCacheSync": true,
            "commands": [
                { "InsertEquation": { "section": 0, "paragraph_index": 1, "script": "x^2 + y^2" } },
                {
                    "UpdateEquation": {
                        "section": 0,
                        "paragraph": 1,
                        "control_index": 0,
                        "script": "x^2 + y^2",
                        "base_size_pt": 12.0,
                        "color": { "r": 0, "g": 0, "b": 0 }
                    }
                }
            ]
        }),
        now,
    );
    assert_eq!(inserted["ok"], true, "{inserted}");
    let delta_items = inserted["dirtyControlLayouts"]["0"]
        .as_array()
        .expect("dirty control layouts");
    let equation = delta_items
        .iter()
        .find(|item| item["type"] == "equation")
        .expect("equation layout item in delta");
    assert_eq!(equation["secIdx"], 0);
    assert_eq!(equation["paraIdx"], 1);
    assert_eq!(equation["controlIdx"], 0);
    assert_eq!(equation["plane"], 2);
    assert_eq!(equation["stableIndex"], json!([0, 1, 0]));
    for key in ["x", "y", "w", "h"] {
        assert!(
            equation[key].as_f64().is_some_and(f64::is_finite),
            "finite {key}: {equation}"
        );
    }

    let layout = call(
        &reg,
        "win-layout",
        json!({ "op": "getPageControlLayout", "sessionId": sid, "pageIndex": 0 }),
        now,
    );
    assert_eq!(layout["ok"], true, "{layout}");
    assert_eq!(layout["controls"], inserted["dirtyControlLayouts"]["0"]);
    let tree = call(
        &reg,
        "win-layout",
        json!({ "op": "getPageLayerTree", "sessionId": sid, "pageIndex": 0 }),
        now,
    );
    assert_eq!(tree["ok"], true, "{tree}");
    assert_eq!(tree["controlLayout"], layout["controls"]);

    let deleted = call(
        &reg,
        "win-layout",
        json!({
            "op": "executeCommand",
            "sessionId": sid,
            "includeDirtyPagesMax": 4,
            "command": { "DeleteEquation": { "section": 0, "paragraph": 1, "control_index": 0 } }
        }),
        now,
    );
    assert_eq!(deleted["ok"], true, "{deleted}");
    assert_eq!(
        deleted["dirtyControlLayouts"]["0"],
        json!([]),
        "deleted equation leaves no selection box"
    );
    let after_delete = call(
        &reg,
        "win-layout",
        json!({ "op": "getEquationProperties", "sessionId": sid, "section": 0, "para": 1, "controlIndex": 0 }),
        now,
    );
    assert_eq!(after_delete["ok"], false, "{after_delete}");

    let undone = call(
        &reg,
        "win-layout",
        json!({ "op": "undo", "sessionId": sid }),
        now,
    );
    assert_eq!(undone["ok"], true, "{undone}");
    let restored = call(
        &reg,
        "win-layout",
        json!({ "op": "getPageControlLayout", "sessionId": sid, "pageIndex": 0 }),
        now,
    );
    assert!(
        restored["controls"]
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["type"] == "equation"),
        "undo restores the equation selection box: {restored}"
    );

    let bad_layout = call(
        &reg,
        "win-layout",
        json!({ "op": "getPageControlLayout", "sessionId": sid, "pageIndex": 99 }),
        now,
    );
    assert_eq!(bad_layout["ok"], false, "{bad_layout}");
    assert_eq!(bad_layout["code"], "invalid_argument");
}

#[test]
fn chart_session_ops_list_edit_snapshot_delta_and_export_roundtrip() {
    let reg = Registry::new(LIMITS);
    let now = Instant::now();
    let created = call(
        &reg,
        "win-chart",
        json!({ "op": "createBlank", "fileName": "chart.hwp", "initialLayerTreesMax": 0 }),
        now,
    );
    assert_eq!(created["ok"], true, "{created}");
    let sid = created["sessionId"]
        .as_str()
        .expect("sessionId")
        .to_string();
    assert_eq!(created["snapshot"]["charts"], json!([]));

    let inserted = call(
        &reg,
        "win-chart",
        json!({
            "op": "insertChart",
            "sessionId": sid,
            "includeDirtyPagesMax": 0,
            "includeCacheSync": true,
            "spec": {
                "section": 0,
                "paragraph": 0,
                "title": "실적",
                "kind": "line",
                "categories": ["1분기", "2분기"],
                "series": [{ "name": "매출", "values": [10, 20] }],
                "widthMm": 100,
                "heightMm": 60
            }
        }),
        now,
    );
    assert_eq!(inserted["ok"], true, "{inserted}");
    assert_eq!(inserted["result"]["ok"], true, "{inserted}");
    assert_eq!(
        inserted["charts"],
        json!([{ "index": 0, "section": 0, "paragraph": 0, "control": 0 }])
    );

    let listed = call(
        &reg,
        "win-chart",
        json!({ "op": "listCharts", "sessionId": sid }),
        now,
    );
    assert_eq!(listed["ok"], true, "{listed}");
    assert_eq!(listed["charts"], inserted["charts"]);

    let read = call(
        &reg,
        "win-chart",
        json!({ "op": "getChartDataByIndex", "sessionId": sid, "index": 0 }),
        now,
    );
    assert_eq!(read["ok"], true, "{read}");
    assert_eq!(read["plot"], "line");
    assert_eq!(read["labels"], json!(["1분기", "2분기"]));
    assert_eq!(read["series"][0]["name"], "매출");

    let edits = json!({
        "labels": ["1분기", "2분기", "3분기"],
        "series": [{ "name": "매출", "values": ["11", "22", "33"] }],
        "structure": true
    });
    let dry = call(
        &reg,
        "win-chart",
        json!({
            "op": "setChartDataByIndex",
            "sessionId": sid,
            "index": 0,
            "edits": { "dryRun": true, "labels": edits["labels"], "series": edits["series"], "structure": true }
        }),
        now,
    );
    assert_eq!(dry["ok"], true, "{dry}");
    assert_eq!(dry["result"]["ok"], true, "{dry}");
    assert_eq!(dry["result"]["dryRun"], true);
    assert!(dry["result"]["changedCount"].as_u64().unwrap_or(0) > 0);
    let unchanged = call(
        &reg,
        "win-chart",
        json!({ "op": "getChartDataByIndex", "sessionId": sid, "index": 0 }),
        now,
    );
    assert_eq!(
        unchanged["labels"],
        json!(["1분기", "2분기"]),
        "dryRun keeps data"
    );

    let written = call(
        &reg,
        "win-chart",
        json!({
            "op": "setChartDataByIndex",
            "sessionId": sid,
            "index": 0,
            "includeDirtyPagesMax": 0,
            "includeCacheSync": true,
            "edits": edits
        }),
        now,
    );
    assert_eq!(written["ok"], true, "{written}");
    assert_eq!(written["result"]["ok"], true, "{written}");
    assert!(written["result"]["changedCount"].as_u64().unwrap_or(0) > 0);
    assert_eq!(written["charts"], inserted["charts"]);
    let edited = call(
        &reg,
        "win-chart",
        json!({ "op": "getChartDataByIndex", "sessionId": sid, "index": 0 }),
        now,
    );
    assert_eq!(edited["labels"], json!(["1분기", "2분기", "3분기"]));
    assert_eq!(edited["series"][0]["values"], json!(["11", "22", "33"]));

    let kind_changed = call(
        &reg,
        "win-chart",
        json!({
            "op": "setChartDataByIndex",
            "sessionId": sid,
            "index": 0,
            "edits": { "kind": "pie", "labels": ["a", "b", "c"], "series": [{ "values": ["1", "2", "3"] }], "structure": true }
        }),
        now,
    );
    assert_eq!(kind_changed["ok"], true, "{kind_changed}");
    assert_eq!(kind_changed["result"]["ok"], true, "{kind_changed}");
    assert_eq!(kind_changed["result"]["kind"], "pie");
    let kind_read = call(
        &reg,
        "win-chart",
        json!({ "op": "getChartDataByIndex", "sessionId": sid, "index": 0 }),
        now,
    );
    assert_eq!(kind_read["kind"], "pie");
    assert_eq!(kind_read["plot"], "pie");
    let edited = json!({
        "labels": ["a", "b", "c"],
        "series": [{ "name": "매출", "values": ["1", "2", "3"] }],
    });

    for (export_op, expected_fmt) in [("exportHwpx", "hwpx"), ("exportHwp", "hwp")] {
        let exported = call(
            &reg,
            "win-chart",
            json!({ "op": export_op, "sessionId": sid }),
            now,
        );
        assert_eq!(exported["ok"], true, "{exported}");
        assert_eq!(exported["format"], expected_fmt);
        let b64 = exported["bytesBase64"].as_str().expect("bytesBase64");
        let reopened = call(
            &reg,
            "win-chart",
            json!({ "op": "openBytes", "bytesBase64": b64, "fileName": format!("chart-reopened.{expected_fmt}"), "initialLayerTreesMax": 0 }),
            now,
        );
        assert_eq!(reopened["ok"], true, "{reopened}");
        assert_eq!(
            reopened["snapshot"]["charts"],
            json!([{ "index": 0, "section": 0, "paragraph": 0, "control": 0 }]),
            "{expected_fmt}: reopened snapshot lists the chart"
        );
        let reopened_id = reopened["sessionId"].as_str().expect("reopened sid");
        let reopened_data = call(
            &reg,
            "win-chart",
            json!({ "op": "getChartDataByIndex", "sessionId": reopened_id, "index": 0 }),
            now,
        );
        assert_eq!(reopened_data["ok"], true, "{expected_fmt}: {reopened_data}");
        assert_eq!(
            reopened_data["labels"], edited["labels"],
            "{expected_fmt} labels"
        );
        assert_eq!(
            reopened_data["series"], edited["series"],
            "{expected_fmt} series"
        );
        assert_eq!(reopened_data["plot"], "pie", "{expected_fmt} plot");
        assert_eq!(reopened_data["kind"], "pie", "{expected_fmt} kind");
        let closed = call(
            &reg,
            "win-chart",
            json!({ "op": "close", "sessionId": reopened_id }),
            now,
        );
        assert_eq!(closed["closed"], true);
    }

    let closed = call(
        &reg,
        "win-chart",
        json!({ "op": "close", "sessionId": sid }),
        now,
    );
    assert_eq!(closed["closed"], true);
}

#[test]
fn note_object_rpcs_and_overflow_pages_roundtrip() {
    // Build a fixture with a note-scoped equation and table through the engine, then drive the
    // same document through the IPC registry exactly as the editor bridge does.
    let reg = Registry::new(LIMITS);
    let now = Instant::now();
    let bytes =
        consorsoffice_formats::hwp_engine::session_test_fixtures::build_note_overflow_fixture_hwp()
            .unwrap();
    let encoded = consorsoffice_formats::hwp_engine::encode_standard_base64(&bytes);
    let opened = call(
        &reg,
        "win-note",
        json!({ "op": "openBytes", "bytesBase64": encoded, "fileName": "notes.hwp" }),
        now,
    );
    assert_eq!(opened["ok"], true, "{opened}");
    let sid = opened["sessionId"].as_str().unwrap().to_string();
    let page_count = opened["snapshot"]["pageCount"].as_u64().unwrap() as usize;
    assert!(page_count >= 3, "overflow pages in snapshot: {page_count}");
    let last_page = page_count - 1;
    let last_tree = call(
        &reg,
        "win-note",
        json!({ "op": "getPageLayerTree", "sessionId": sid, "pageIndex": last_page }),
        now,
    );
    assert_eq!(last_tree["ok"], true, "{last_tree}");
    assert!(last_tree["layerTree"]["layers"].is_array());
    let last_svg = call(
        &reg,
        "win-note",
        json!({ "op": "renderPageSvg", "sessionId": sid, "pageIndex": last_page }),
        now,
    );
    assert_eq!(last_svg["ok"], true, "{last_svg}");
    assert!(last_svg["svg"].as_str().unwrap().contains("<svg"));

    let note_ref = json!({
        "kind": "footnote",
        "sectionIdx": 0,
        "paraIdx": 0,
        "controlIdx": 0,
        "noteParaIdx": 0,
        "innerControlIdx": 0,
    });
    let eq = call(
        &reg,
        "win-note",
        json!({ "op": "getNoteObjectProperties", "sessionId": sid, "noteRef": note_ref, "objectType": "equation" }),
        now,
    );
    assert_eq!(eq["ok"], true, "{eq}");
    assert_eq!(eq["properties"]["script"], "a over b");

    let set = call(
        &reg,
        "win-note",
        json!({
            "op": "setNoteObjectProperties",
            "sessionId": sid,
            "noteRef": note_ref,
            "objectType": "equation",
            "properties": { "script": "x + y", "fontSize": 1200 },
            "includeDirtyPagesMax": 4,
            "includeCacheSync": true,
        }),
        now,
    );
    assert_eq!(set["ok"], true, "{set}");
    assert_eq!(set["result"]["properties"]["script"], "x + y");

    let eq2 = call(
        &reg,
        "win-note",
        json!({ "op": "getNoteEquationProperties", "sessionId": sid, "noteRef": note_ref }),
        now,
    );
    assert_eq!(eq2["ok"], true, "{eq2}");
    assert_eq!(eq2["script"], "x + y");
    assert_eq!(eq2["fontSize"], 1200);

    let table_ref = json!({
        "kind": "footnote",
        "sectionIdx": 0,
        "paraIdx": 0,
        "controlIdx": 0,
        "noteParaIdx": 1,
        "innerControlIdx": 0,
    });
    let copy = call(
        &reg,
        "win-note",
        json!({ "op": "copyNoteObject", "sessionId": sid, "noteRef": table_ref, "objectType": "table" }),
        now,
    );
    assert_eq!(copy["ok"], true, "{copy}");
    assert_eq!(copy["objectType"], "table");
    assert!(copy["object"].get("Table").is_some(), "{copy}");
    let cut = call(
        &reg,
        "win-note",
        json!({
            "op": "cutNoteObject",
            "sessionId": sid,
            "noteRef": table_ref,
            "objectType": "table",
            "includeDirtyPagesMax": 4,
            "includeCacheSync": true,
        }),
        now,
    );
    assert_eq!(cut["ok"], true, "{cut}");
    assert_eq!(cut["result"]["cut"], true);
    let gone = call(
        &reg,
        "win-note",
        json!({ "op": "getNoteObjectProperties", "sessionId": sid, "noteRef": table_ref, "objectType": "table" }),
        now,
    );
    assert_eq!(gone["ok"], false, "{gone}");

    // The root address still targets root controls only: the note equation remains readable.
    let kept = call(
        &reg,
        "win-note",
        json!({ "op": "getNoteObjectProperties", "sessionId": sid, "noteRef": note_ref, "objectType": "equation" }),
        now,
    );
    assert_eq!(kept["properties"]["script"], "x + y");

    let closed = call(
        &reg,
        "win-note",
        json!({ "op": "close", "sessionId": sid }),
        now,
    );
    assert_eq!(closed["closed"], true);
}

#[test]
fn click_here_and_hyperlink_rpcs_update_the_editor_cache() {
    let reg = Registry::new(LIMITS);
    let now = Instant::now();
    let owner = "win-fields";
    let created = call(
        &reg,
        owner,
        json!({ "op": "createBlank", "initialLayerTreesMax": 0 }),
        now,
    );
    assert_eq!(created["ok"], true, "{created}");
    let sid = created["sessionId"]
        .as_str()
        .expect("sessionId")
        .to_string();
    let edited = call(
        &reg,
        owner,
        json!({
            "op": "executeCommand",
            "sessionId": sid,
            "command": { "InsertText": { "section": 0, "paragraph": 0, "char_offset": 0, "text": "본문" } }
        }),
        now,
    );
    assert_eq!(edited["ok"], true, "{edited}");

    let inserted = call(
        &reg,
        owner,
        json!({
            "op": "insertClickHere",
            "sessionId": sid,
            "section": 0,
            "para": 0,
            "charOffset": 2,
            "guide": "이름",
            "memo": "메모",
            "name": "field1",
            "editable": false,
            "includeCacheSync": true
        }),
        now,
    );
    assert_eq!(inserted["ok"], true, "{inserted}");
    assert_eq!(inserted["result"]["ok"], true, "{inserted}");
    assert_eq!(inserted["result"]["fieldId"], 1, "{inserted}");
    let controls = inserted["editorCache"]["sections"][0]["paragraphs"][0]["controls"]
        .as_array()
        .expect("controls");
    let field = controls
        .iter()
        .find(|entry| entry["kind"] == "field")
        .unwrap_or_else(|| panic!("click-here control missing: {inserted}"));
    assert_eq!(field["field_kind"], "click_here", "{field}");
    assert_eq!(field["name"], "field1", "{field}");
    assert_eq!(field["guide"], "이름", "{field}");
    assert_eq!(field["memo"], "메모", "{field}");
    assert_eq!(field["editable"], false, "{field}");
    assert_eq!(field["charStart"], 2, "{field}");
    assert_eq!(field["charEnd"], 4, "{field}");

    let updated = call(
        &reg,
        owner,
        json!({
            "op": "updateClickHere",
            "sessionId": sid,
            "fieldId": 1,
            "guide": "새 이름",
            "memo": "새 메모",
            "name": "renamed",
            "editable": true,
            "includeCacheSync": true
        }),
        now,
    );
    assert_eq!(updated["ok"], true, "{updated}");
    let controls = updated["editorCache"]["sections"][0]["paragraphs"][0]["controls"]
        .as_array()
        .expect("controls");
    let field = controls
        .iter()
        .find(|entry| entry["kind"] == "field")
        .unwrap_or_else(|| panic!("updated control missing: {updated}"));
    assert_eq!(field["guide"], "새 이름", "{field}");
    assert_eq!(field["name"], "renamed", "{field}");
    assert_eq!(
        updated["editorCache"]["sections"][0]["paragraphs"][0]["text"], "본문새 이름",
        "{updated}"
    );

    let removed = call(
        &reg,
        owner,
        json!({ "op": "removeFieldAt", "sessionId": sid, "section": 0, "para": 0, "charOffset": 3, "includeCacheSync": true }),
        now,
    );
    assert_eq!(removed["ok"], true, "{removed}");
    assert_eq!(
        removed["editorCache"]["sections"][0]["paragraphs"][0]["text"], "본문",
        "{removed}"
    );

    let link = call(
        &reg,
        owner,
        json!({
            "op": "insertHyperlink",
            "sessionId": sid,
            "section": 0,
            "para": 0,
            "start": 0,
            "end": 2,
            "uri": "https://example.com",
            "includeCacheSync": true
        }),
        now,
    );
    assert_eq!(link["ok"], true, "{link}");
    assert_eq!(link["result"]["fieldId"], 1, "{link}");
    let controls = link["editorCache"]["sections"][0]["paragraphs"][0]["controls"]
        .as_array()
        .expect("controls");
    let field = controls
        .iter()
        .find(|entry| entry["kind"] == "field")
        .unwrap_or_else(|| panic!("hyperlink control missing: {link}"));
    assert_eq!(field["field_kind"], "hyperlink", "{field}");
    assert_eq!(field["uri"], "https://example.com", "{field}");
    assert_eq!(field["text"], "본문", "{field}");

    let link_updated = call(
        &reg,
        owner,
        json!({
            "op": "updateHyperlink",
            "sessionId": sid,
            "fieldId": 1,
            "uri": "https://example.org",
            "text": "새링크",
            "includeCacheSync": true
        }),
        now,
    );
    assert_eq!(link_updated["ok"], true, "{link_updated}");
    assert_eq!(
        link_updated["editorCache"]["sections"][0]["paragraphs"][0]["text"], "새링크",
        "{link_updated}"
    );

    let link_removed = call(
        &reg,
        owner,
        json!({ "op": "removeHyperlink", "sessionId": sid, "fieldId": 1, "keepText": true, "includeCacheSync": true }),
        now,
    );
    assert_eq!(link_removed["ok"], true, "{link_removed}");
    assert_eq!(
        link_removed["editorCache"]["sections"][0]["paragraphs"][0]["text"], "새링크",
        "{link_removed}"
    );
    assert!(
        !link_removed["editorCache"]["sections"][0]["paragraphs"][0]["controls"]
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["kind"] == "field"),
        "hyperlink field must be removed: {link_removed}"
    );
}

#[test]
fn nested_cell_note_header_equation_and_cell_hyperlink_rpcs() {
    let bytes = consorsoffice_formats::hwp_engine::session_test_fixtures::build_nested_cell_note_header_equation_fixture_hwp()
        .expect("export fixture");
    let b64 = encode_standard_base64(&bytes);
    let reg = Registry::new(LIMITS);
    let now = Instant::now();
    let opened = call(
        &reg,
        "win-nested",
        json!({ "op": "openBytes", "bytesBase64": b64, "fileName": "nested.hwp" }),
        now,
    );
    assert_eq!(opened["ok"], true, "{opened}");
    let sid = opened["sessionId"].as_str().expect("sid").to_string();

    let cell_path = json!([{ "controlIndex": 0, "cellIndex": 0, "cellParaIndex": 1 }]);
    let cell_get = call(
        &reg,
        "win-nested",
        json!({
            "op": "getEquationProperties",
            "sessionId": sid,
            "section": 0,
            "para": 0,
            "controlIndex": 0,
            "cellPath": cell_path,
        }),
        now,
    );
    assert_eq!(cell_get["ok"], true, "{cell_get}");
    assert_eq!(cell_get["script"], "x^2 + y^2");

    let cell_set = call(
        &reg,
        "win-nested",
        json!({
            "op": "setEquationProperties",
            "sessionId": sid,
            "section": 0,
            "para": 0,
            "controlIndex": 0,
            "cellPath": cell_path,
            "properties": { "script": "a^2 + b^2", "fontSize": 1400, "color": 255 },
            "includeCacheSync": true,
        }),
        now,
    );
    assert_eq!(cell_set["ok"], true, "{cell_set}");
    assert_eq!(cell_set["result"]["script"], "a^2 + b^2");
    assert_eq!(cell_set["result"]["fontSize"], 1400);
    assert_eq!(
        cell_set["editorCache"]["sections"][0]["paragraphs"][0]["tables"][0]["cells"][0]
            ["paragraphControls"][1][0]["script"],
        "a^2 + b^2"
    );

    let note_ref = json!({
        "kind": "footnote",
        "sectionIdx": 0,
        "paraIdx": 0,
        "controlIdx": 0,
        "noteParaIdx": 0,
        "innerControlIdx": 0,
    });
    let note_get = call(
        &reg,
        "win-nested",
        json!({
            "op": "getEquationProperties",
            "sessionId": sid,
            "section": 0,
            "para": 0,
            "controlIndex": 0,
            "noteRef": note_ref,
        }),
        now,
    );
    assert_eq!(note_get["script"], "a over b", "{note_get}");
    let note_set = call(
        &reg,
        "win-nested",
        json!({
            "op": "setEquationProperties",
            "sessionId": sid,
            "section": 0,
            "para": 0,
            "controlIndex": 0,
            "noteRef": note_ref,
            "properties": { "script": "c over d" },
            "includeCacheSync": true,
        }),
        now,
    );
    assert_eq!(note_set["ok"], true, "{note_set}");
    assert_eq!(
        note_set["editorCache"]["sections"][0]["paragraphs"][0]["controls"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["kind"] == "footnote")
            .unwrap()["paragraphs"][0]["controls"][0]["script"],
        "c over d"
    );

    let header_ref = json!({ "kind": "header", "outerParaIdx": 0, "outerControlIdx": 0 });
    let header_get = call(
        &reg,
        "win-nested",
        json!({
            "op": "getEquationProperties",
            "sessionId": sid,
            "section": 0,
            "para": 0,
            "controlIndex": 0,
            "headerFooter": header_ref,
        }),
        now,
    );
    assert_eq!(header_get["script"], "alpha + beta", "{header_get}");
    let header_set = call(
        &reg,
        "win-nested",
        json!({
            "op": "setEquationProperties",
            "sessionId": sid,
            "section": 0,
            "para": 0,
            "controlIndex": 0,
            "headerFooter": header_ref,
            "properties": { "script": "gamma + delta", "color": 65280 },
        }),
        now,
    );
    assert_eq!(header_set["ok"], true, "{header_set}");
    assert_eq!(header_set["result"]["script"], "gamma + delta");

    let link_cell_path = json!([{ "controlIndex": 0, "cellIndex": 0, "cellParaIndex": 0 }]);
    let link = call(
        &reg,
        "win-nested",
        json!({
            "op": "insertHyperlink",
            "sessionId": sid,
            "section": 0,
            "para": 0,
            "start": 2,
            "end": 6,
            "uri": "https://example.com/cell",
            "cellPath": link_cell_path,
            "includeCacheSync": true,
        }),
        now,
    );
    assert_eq!(link["ok"], true, "{link}");
    assert_eq!(link["result"]["fieldId"], 1, "{link}");
    let cell_controls = &link["editorCache"]["sections"][0]["paragraphs"][0]["tables"][0]["cells"]
        [0]["paragraphControls"][0];
    let field = cell_controls
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["kind"] == "field")
        .unwrap_or_else(|| panic!("cell field missing: {cell_controls}"));
    assert_eq!(field["field_kind"], "hyperlink");
    assert_eq!(field["uri"], "https://example.com/cell");
    assert_eq!(field["fieldId"], 1);

    let updated = call(
        &reg,
        "win-nested",
        json!({
            "op": "updateHyperlink",
            "sessionId": sid,
            "fieldId": 1,
            "uri": "https://example.org/cell",
            "text": "새링크",
        }),
        now,
    );
    assert_eq!(updated["ok"], true, "{updated}");
    let removed = call(
        &reg,
        "win-nested",
        json!({
            "op": "removeHyperlink",
            "sessionId": sid,
            "fieldId": 1,
            "keepText": true,
        }),
        now,
    );
    assert_eq!(removed["ok"], true, "{removed}");

    let deleted_note = call(
        &reg,
        "win-nested",
        json!({
            "op": "deleteEquation",
            "sessionId": sid,
            "section": 0,
            "para": 0,
            "controlIndex": 0,
            "noteRef": note_ref,
        }),
        now,
    );
    assert_eq!(deleted_note["ok"], true, "{deleted_note}");
    let deleted_cell = call(
        &reg,
        "win-nested",
        json!({
            "op": "deleteEquation",
            "sessionId": sid,
            "section": 0,
            "para": 0,
            "controlIndex": 0,
            "cellPath": cell_path,
        }),
        now,
    );
    assert_eq!(deleted_cell["ok"], true, "{deleted_cell}");
    let deleted_header = call(
        &reg,
        "win-nested",
        json!({
            "op": "deleteEquation",
            "sessionId": sid,
            "section": 0,
            "para": 0,
            "controlIndex": 0,
            "headerFooter": header_ref,
        }),
        now,
    );
    assert_eq!(deleted_header["ok"], true, "{deleted_header}");
}

#[test]
fn nested_cell_rpc_ops_and_note_ref_memo() {
    use consorsoffice_formats::hwp_engine::encode_standard_base64;

    let bytes = consorsoffice_formats::hwp_engine::session_test_fixtures::build_nested_cell_rpc_fixture_hwp()
        .expect("fixture export");

    let reg = Registry::new(LIMITS);
    let now = Instant::now();
    let opened = call(
        &reg,
        "win-rpc",
        json!({
            "op": "openBytes",
            "fileName": "rpc-nested.hwp",
            "bytesBase64": encode_standard_base64(&bytes),
        }),
        now,
    );
    assert_eq!(opened["ok"], true, "{opened}");
    let sid = opened["sessionId"].as_str().expect("sessionId").to_string();
    let nested_cell = json!([
        { "controlIndex": 0, "cellIndex": 1, "cellParaIndex": 1 },
        { "controlIndex": 0, "cellIndex": 1, "cellParaIndex": 0 }
    ]);

    let bboxes = call(
        &reg,
        "win-rpc",
        json!({
            "op": "getTableCellBboxesByPath",
            "sessionId": sid,
            "section": 0,
            "para": 0,
            "cellPath": nested_cell,
        }),
        now,
    );
    assert_eq!(bboxes["ok"], true, "{bboxes}");
    let list = bboxes["bboxes"].as_array().expect("bboxes array");
    assert_eq!(list.len(), 2, "nested table has two cell boxes");
    assert!(list[0]["width_mm"].as_f64().unwrap() > 5.0);

    let inserted = call(
        &reg,
        "win-rpc",
        json!({
            "op": "insertTextInCellByPath",
            "sessionId": sid,
            "section": 0,
            "para": 0,
            "cellPath": nested_cell,
            "charOffset": 0,
            "text": "추가 ",
            "includeCacheSync": true,
        }),
        now,
    );
    assert_eq!(inserted["ok"], true, "{inserted}");
    assert_eq!(inserted["result"]["ok"], true, "{inserted}");
    let nested_text = &inserted["editorCache"]["sections"][0]["paragraphs"][0]["tables"][0]
        ["cells"][1]["paragraphTables"][1][0]["cells"][1]["paragraphs"][0];
    assert_eq!(nested_text, "추가 안쪽 셀 ", "{inserted}");

    let deleted = call(
        &reg,
        "win-rpc",
        json!({
            "op": "deleteTextInCellByPath",
            "sessionId": sid,
            "section": 0,
            "para": 0,
            "cellPath": nested_cell,
            "charOffset": 0,
            "len": 3,
        }),
        now,
    );
    assert_eq!(deleted["ok"], true, "{deleted}");

    let table_path = json!([
        { "controlIndex": 0, "cellIndex": 1, "cellParaIndex": 1 },
        { "controlIndex": 0, "cellIndex": 0, "cellParaIndex": 0 }
    ]);
    let row = call(
        &reg,
        "win-rpc",
        json!({
            "op": "insertTableRowAtPath",
            "sessionId": sid,
            "section": 0,
            "para": 0,
            "cellPath": table_path,
            "atRow": 1,
            "includeCacheSync": true,
        }),
        now,
    );
    assert_eq!(row["ok"], true, "{row}");
    let nested_table = &row["editorCache"]["sections"][0]["paragraphs"][0]["tables"][0]["cells"][1]
        ["paragraphTables"][1][0];
    assert_eq!(nested_table["dims"]["rows"], 2, "{row}");

    let props = call(
        &reg,
        "win-rpc",
        json!({
            "op": "setTablePropertiesAtPath",
            "sessionId": sid,
            "section": 0,
            "para": 0,
            "cellPath": table_path,
            "treatAsChar": false,
            "repeatHeader": false,
            "pageBreak": "None",
            "cellSpacing": 250,
            "includeCacheSync": true,
        }),
        now,
    );
    assert_eq!(props["ok"], true, "{props}");
    assert_eq!(props["result"]["treatAsChar"], false, "{props}");
    assert_eq!(props["result"]["cellSpacing"], 250, "{props}");

    let memo = call(
        &reg,
        "win-rpc",
        json!({
            "op": "insertMemo",
            "sessionId": sid,
            "section": 0,
            "para": 0,
            "noteRef": {
                "kind": "footnote",
                "sectionIdx": 0,
                "paraIdx": 0,
                "controlIdx": 0,
                "noteParaIdx": 0,
                "innerControlIdx": 0,
            },
            "startChar": 0,
            "endChar": 2,
            "author": "검토자",
            "text": "각주 메모",
        }),
        now,
    );
    assert_eq!(memo["ok"], true, "{memo}");
    assert_eq!(memo["result"]["ok"], true, "{memo}");
    let memo_id = memo["result"]["id"].as_u64().expect("memo id");
    let memos = call(
        &reg,
        "win-rpc",
        json!({ "op": "getMemos", "sessionId": sid }),
        now,
    );
    assert_eq!(memos["ok"], true, "{memos}");
    let entry = memos["memos"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["id"].as_u64() == Some(memo_id))
        .unwrap_or_else(|| panic!("note memo missing: {memos}"));
    assert_eq!(entry["text"], "각주 메모");
    assert_eq!(entry["path"][0]["type"], "note");
    assert_eq!(entry["path"][0]["kind"], "footnote");
    assert_eq!(entry["path"][0]["controlIndex"], 0);
    assert_eq!(entry["path"][0]["noteParaIndex"], 0);

    let panel_guard =
        std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/ui/hwp-host.js"))
            .expect("hwp-host.js");
    for op in [
        "getTableCellBboxesByPath",
        "insertTextInCellByPath",
        "insertTableRowAtPath",
        "setTablePropertiesAtPath",
    ] {
        assert!(panel_guard.contains(op), "host allow-list contains {op}");
    }
}

#[test]
fn cell_and_header_footer_property_mutation_ops_roundtrip_through_dispatch() {
    let reg = Registry::new(LIMITS);
    let now = Instant::now();
    let session = consorsoffice_formats::hwp_engine::session_test_fixtures::build_cell_and_header_footer_props_session();
    let sid = reg
        .insert(session, "win-cell-hf", now)
        .expect("insert session");

    let cell_path = json!([{ "controlIdx": 0, "cellIdx": 0, "cellParaIdx": 0 }]);
    let set_cell_picture = call(
        &reg,
        "win-cell-hf",
        json!({
            "op": "setCellPictureProperties",
            "sessionId": sid,
            "section": 0,
            "para": 0,
            "cellPath": cell_path,
            "innerControlIdx": 0,
            "patch": { "width": 9000, "rotationAngle": 30, "captionText": "셀 그림" },
            "includeCacheSync": true,
        }),
        now,
    );
    assert_eq!(set_cell_picture["ok"], true, "{set_cell_picture}");
    assert_eq!(
        set_cell_picture["result"]["width"], 9000,
        "{set_cell_picture}"
    );
    assert_eq!(
        set_cell_picture["result"]["rotationAngle"], 30,
        "{set_cell_picture}"
    );
    assert_eq!(
        set_cell_picture["result"]["captionText"], "셀 그림",
        "{set_cell_picture}"
    );
    assert_eq!(
        set_cell_picture["editorCache"]["sections"][0]["paragraphs"][0]["tables"][0]["cells"][0]
            ["paragraphControls"][0][0]["pictureProps"]["rotationAngle"],
        30,
        "{set_cell_picture}"
    );

    let set_cell_shape = call(
        &reg,
        "win-cell-hf",
        json!({
            "op": "setCellShapeProperties",
            "sessionId": sid,
            "section": 0,
            "para": 0,
            "cellPath": [{ "controlIndex": 0, "cellIndex": 1, "cellParaIndex": 0 }],
            "controlIndex": 0,
            "patch": { "width": 8000, "fillType": "gradient", "gradientType": 2 },
            "includeCacheSync": true,
        }),
        now,
    );
    assert_eq!(set_cell_shape["ok"], true, "{set_cell_shape}");
    assert_eq!(set_cell_shape["result"]["width"], 8000, "{set_cell_shape}");
    assert_eq!(
        set_cell_shape["result"]["gradientType"], 2,
        "{set_cell_shape}"
    );

    let set_hf_shape = call(
        &reg,
        "win-cell-hf",
        json!({
            "op": "setHeaderFooterShapeProperties",
            "sessionId": sid,
            "section": 0,
            "kind": "header",
            "outerParaIdx": 4294967295u64,
            "outerControlIdx": 0,
            "para": 1,
            "controlIndex": 0,
            "patch": { "height": 1500, "captionText": "머리말 도형" },
            "includeCacheSync": true,
        }),
        now,
    );
    assert_eq!(set_hf_shape["ok"], true, "{set_hf_shape}");
    assert_eq!(set_hf_shape["result"]["height"], 1500, "{set_hf_shape}");
    assert_eq!(
        set_hf_shape["result"]["captionText"], "머리말 도형",
        "{set_hf_shape}"
    );
    assert_eq!(
        set_hf_shape["editorCache"]["headerFooters"]["0"]["headers"][0]["paragraphControls"][1]
            ["controls"][0]["shapeProps"]["height"],
        1500,
        "{set_hf_shape}"
    );

    let invalid = call(
        &reg,
        "win-cell-hf",
        json!({
            "op": "setCellPictureProperties",
            "sessionId": sid,
            "section": 0,
            "para": 0,
            "cellPath": [{ "controlIdx": 0, "cellIdx": 5, "cellParaIdx": 0 }],
            "innerControlIdx": 0,
            "patch": { "rotationAngle": 10 },
        }),
        now,
    );
    assert_eq!(invalid["ok"], false, "{invalid}");

    let closed = call(
        &reg,
        "win-cell-hf",
        json!({ "op": "close", "sessionId": sid }),
        now,
    );
    assert_eq!(closed["closed"], true, "{closed}");
}

fn extract_svg_text_concat(svg: &str) -> String {
    let mut out = String::new();
    let mut rest = svg;
    while let Some(pos) = rest.find("<text") {
        rest = &rest[pos..];
        let Some(gt) = rest.find('>') else { break };
        rest = &rest[gt + 1..];
        let Some(end) = rest.find("</text>") else {
            break;
        };
        out.push_str(&rest[..end]);
        rest = &rest[end + 7..];
    }
    out
}

#[test]
fn rhwp_compat_regression_get_table_cell_returns_paragraphs_after_split() {
    let reg = Registry::new(LIMITS);
    let now = Instant::now();
    let created = call(
        &reg,
        "win-reg-1",
        json!({ "op": "createBlank", "initialLayerTreesMax": 0 }),
        now,
    );
    assert_eq!(created["ok"], true, "{created}");
    let sid = created["sessionId"].as_str().unwrap().to_string();

    let ins_tbl = call(
        &reg,
        "win-reg-1",
        json!({
            "op": "executeCommand",
            "sessionId": sid,
            "command": { "InsertTable": { "section": 0, "paragraph_index": 0, "rows": 2, "cols": 2 } }
        }),
        now,
    );
    assert_eq!(ins_tbl["ok"], true, "{ins_tbl}");

    let split = call(
        &reg,
        "win-reg-1",
        json!({
            "op": "splitParagraphInCell",
            "sessionId": sid,
            "section": 0, "para": 0, "tableIndex": 0, "row": 1, "col": 1, "cellPara": 0, "charOffset": 0
        }),
        now,
    );
    assert_eq!(split["ok"], true, "{split}");

    let ins1 = call(
        &reg,
        "win-reg-1",
        json!({
            "op": "insertTextInCell",
            "sessionId": sid,
            "section": 0, "para": 0, "tableIndex": 0, "row": 1, "col": 1, "cellPara": 0, "charOffset": 0,
            "text": "강조"
        }),
        now,
    );
    assert_eq!(ins1["ok"], true, "{ins1}");
    let ins2 = call(
        &reg,
        "win-reg-1",
        json!({
            "op": "insertTextInCell",
            "sessionId": sid,
            "section": 0, "para": 0, "tableIndex": 0, "row": 1, "col": 1, "cellPara": 1, "charOffset": 0,
            "text": "둘째 줄"
        }),
        now,
    );
    assert_eq!(ins2["ok"], true, "{ins2}");

    let cell = call(
        &reg,
        "win-reg-1",
        json!({
            "op": "getTableCell",
            "sessionId": sid,
            "section": 0, "para": 0, "tableIndex": 0, "row": 1, "col": 1
        }),
        now,
    );
    assert_eq!(cell["ok"], true, "{cell}");
    assert_eq!(cell["cell"]["paragraphCount"], 2, "{cell}");
    assert_eq!(
        cell["cell"]["paragraphs"],
        json!(["강조", "둘째 줄"]),
        "{cell}"
    );
}

#[test]
fn rhwp_compat_regression_page_number_roundtrip_and_svg_pd403() {
    let reg = Registry::new(LIMITS);
    let now = Instant::now();
    let created = call(
        &reg,
        "win-reg-2",
        json!({ "op": "createSample", "initialLayerTreesMax": 0 }),
        now,
    );
    assert_eq!(created["ok"], true, "{created}");
    let sid = created["sessionId"].as_str().unwrap().to_string();

    // Matches apps/hwp-studio/src/core/wasm-bridge.ts setPageNumberPosition payload
    let set_pn = call(
        &reg,
        "win-reg-2",
        json!({
            "op": "setPageNumberPosition",
            "sessionId": sid,
            "section": 0,
            "specJson": json!({ "position": 7, "format": 2, "start_number": 3, "dash": true }).to_string(),
            "includeCacheSync": true,
        }),
        now,
    );
    assert_eq!(set_pn["ok"], true, "{set_pn}");
    let cached_pn = &set_pn["editorCache"]["pageNumberPositions"]["0"];
    assert_eq!(cached_pn["position_code"], 7, "{cached_pn}");
    assert_eq!(cached_pn["format_code"], 2, "{cached_pn}");
    assert_eq!(cached_pn["dash"], true, "{cached_pn}");
    assert_eq!(cached_pn["start_number"], 3, "{cached_pn}");

    let read_pn = call(
        &reg,
        "win-reg-2",
        json!({ "op": "getPageNumberPosition", "sessionId": sid, "section": 0 }),
        now,
    );
    assert_eq!(read_pn["ok"], true, "{read_pn}");
    assert_eq!(read_pn["pageNumberPosition"]["exists"], true, "{read_pn}");
    assert_eq!(
        read_pn["pageNumberPosition"]["position_code"], 7,
        "{read_pn}"
    );
    assert_eq!(read_pn["pageNumberPosition"]["format_code"], 2, "{read_pn}");
    assert_eq!(read_pn["pageNumberPosition"]["dash"], true, "{read_pn}");
    assert_eq!(
        read_pn["pageNumberPosition"]["start_number"], 3,
        "{read_pn}"
    );

    let pages = call(
        &reg,
        "win-reg-2",
        json!({ "op": "getPrintPages", "sessionId": sid }),
        now,
    );
    assert_eq!(pages["ok"], true, "{pages}");
    let svg = pages["pages"][0]["svg"].as_str().unwrap_or("");
    assert!(
        svg.contains(">-<") && svg.contains(">III<"),
        "expected dashed roman III page number in SVG: {svg}"
    );
    let compact = extract_svg_text_concat(svg);
    assert!(
        compact.contains("-III-"),
        "expected -III- in SVG text sequence, got: {compact}"
    );

    // Export HWP5 and reopen to confirm PageNumberPos + start_number survive binary roundtrip.
    let exported = call(
        &reg,
        "win-reg-2",
        json!({ "op": "exportHwp", "sessionId": sid }),
        now,
    );
    assert_eq!(exported["ok"], true, "{exported}");
    let reopened = call(
        &reg,
        "win-reg-2",
        json!({
            "op": "openBytes",
            "bytesBase64": exported["bytesBase64"].as_str().unwrap(),
            "initialLayerTreesMax": 0
        }),
        now,
    );
    assert_eq!(reopened["ok"], true, "{reopened}");
    let sid2 = reopened["sessionId"].as_str().unwrap().to_string();
    let read_reopened = call(
        &reg,
        "win-reg-2",
        json!({ "op": "getPageNumberPosition", "sessionId": sid2, "section": 0 }),
        now,
    );
    assert_eq!(
        read_reopened["pageNumberPosition"]["position_code"], 7,
        "{read_reopened}"
    );
    assert_eq!(
        read_reopened["pageNumberPosition"]["format_code"], 2,
        "{read_reopened}"
    );
    assert_eq!(
        read_reopened["pageNumberPosition"]["dash"], true,
        "{read_reopened}"
    );
    assert_eq!(
        read_reopened["pageNumberPosition"]["start_number"], 3,
        "{read_reopened}"
    );
    let _ = call(
        &reg,
        "win-reg-2",
        json!({ "op": "close", "sessionId": sid2 }),
        now,
    );
}

#[test]
fn rhwp_compat_regression_outline_shape_and_toggle_pd447_pd452() {
    let reg = Registry::new(LIMITS);
    let now = Instant::now();
    let created = call(
        &reg,
        "win-reg-3",
        json!({ "op": "createBlank", "initialLayerTreesMax": 0 }),
        now,
    );
    assert_eq!(created["ok"], true, "{created}");
    let sid = created["sessionId"].as_str().unwrap().to_string();

    let styles = call(
        &reg,
        "win-reg-3",
        json!({ "op": "getStyleList", "sessionId": sid }),
        now,
    );
    assert_eq!(styles["ok"], true, "{styles}");
    let style_arr = styles["styles"].as_array().unwrap();
    let outline1_id = style_arr
        .iter()
        .find(|s| s["name"].as_str() == Some("개요 1"))
        .and_then(|s| s["id"].as_u64())
        .expect("blank document must expose 개요 1 style");
    let plain_id = style_arr
        .iter()
        .find(|s| s["name"].as_str() == Some("바탕글"))
        .and_then(|s| s["id"].as_u64())
        .expect("blank document must expose 바탕글 style");

    let ins = call(
        &reg,
        "win-reg-3",
        json!({
            "op": "executeCommand",
            "sessionId": sid,
            "command": { "InsertText": { "section": 0, "paragraph": 0, "char_offset": 0, "text": "첫째" } }
        }),
        now,
    );
    assert_eq!(ins["ok"], true, "{ins}");

    let apply_o1 = call(
        &reg,
        "win-reg-3",
        json!({ "op": "applyStyle", "sessionId": sid, "section": 0, "para": 0, "styleId": outline1_id }),
        now,
    );
    assert_eq!(apply_o1["ok"], true, "{apply_o1}");
    let shown = || -> String {
        let p = call(
            &reg,
            "win-reg-3",
            json!({ "op": "getPrintPages", "sessionId": sid }),
            now,
        );
        extract_svg_text_concat(p["pages"][0]["svg"].as_str().unwrap_or(""))
    };
    assert!(
        shown().contains("1.첫째"),
        "expected 1.첫째 after 개요 1, got {}",
        shown()
    );

    // Switch outline shape to circled via setOutlineNumberingStyle(numberingId: 0) + setSectionDef,
    // wrapped in saveSnapshot/restoreSnapshot just like OutlineShapeDialog.
    let snap_before_shape = call(
        &reg,
        "win-reg-3",
        json!({ "op": "saveSnapshot", "sessionId": sid }),
        now,
    )["snapshotId"]
        .as_u64()
        .unwrap();
    let set_circled = call(
        &reg,
        "win-reg-3",
        json!({
            "op": "setOutlineNumberingStyle",
            "sessionId": sid,
            "numberingId": 0,
            "start": 1,
            "formatsJson": json!([
                { "format": "^1", "num_format": "circled_digit" },
                { "format": "^2", "num_format": "circled_digit" }
            ]).to_string(),
        }),
        now,
    );
    assert_eq!(set_circled["ok"], true, "{set_circled}");
    let set_sec_def = call(
        &reg,
        "win-reg-3",
        json!({
            "op": "setSectionDef",
            "sessionId": sid,
            "section": 0,
            "specJson": json!({ "outlineNumberingId": 1 }).to_string(),
        }),
        now,
    );
    assert_eq!(set_sec_def["ok"], true, "{set_sec_def}");
    assert!(
        shown().contains("①첫째"),
        "expected ①첫째 after circled outline shape, got {}",
        shown()
    );

    // One snapshot undo restores 1.첫째
    let undo1 = call(
        &reg,
        "win-reg-3",
        json!({ "op": "restoreSnapshot", "sessionId": sid, "snapshotId": snap_before_shape }),
        now,
    );
    assert_eq!(undo1["result"], true, "{undo1}");
    assert!(
        shown().contains("1.첫째"),
        "expected 1.첫째 after snapshot undo of outline shape, got {}",
        shown()
    );

    // Toggle off back to 바탕글 and undo back to 개요 1
    let apply_plain = call(
        &reg,
        "win-reg-3",
        json!({ "op": "applyStyle", "sessionId": sid, "section": 0, "para": 0, "styleId": plain_id }),
        now,
    );
    assert_eq!(apply_plain["ok"], true, "{apply_plain}");
    assert_eq!(shown(), "첫째");

    let undo2 = call(
        &reg,
        "win-reg-3",
        json!({ "op": "undo", "sessionId": sid }),
        now,
    );
    assert_eq!(undo2["ok"], true, "{undo2}");
    assert!(shown().contains("1.첫째"), "got {}", shown());
}

#[test]
fn rhwp_compat_regression_bullet_toggle_and_undo_pd461() {
    let reg = Registry::new(LIMITS);
    let now = Instant::now();
    let created = call(
        &reg,
        "win-reg-4",
        json!({ "op": "createBlank", "initialLayerTreesMax": 0 }),
        now,
    );
    assert_eq!(created["ok"], true, "{created}");
    let sid = created["sessionId"].as_str().unwrap().to_string();

    let ins = call(
        &reg,
        "win-reg-4",
        json!({
            "op": "executeCommand",
            "sessionId": sid,
            "command": { "InsertText": { "section": 0, "paragraph": 0, "char_offset": 0, "text": "첫째" } }
        }),
        now,
    );
    assert_eq!(ins["ok"], true, "{ins}");

    let shown = || -> String {
        let p = call(
            &reg,
            "win-reg-4",
            json!({ "op": "getPrintPages", "sessionId": sid }),
            now,
        );
        extract_svg_text_concat(p["pages"][0]["svg"].as_str().unwrap_or(""))
    };
    assert_eq!(shown(), "첫째");

    // Matches wasm-bridge.ts applyParaFormat({ headType: 'Bullet', numberingId: 1, paraLevel: 0 })
    // which dispatches EditCommand::ToggleList wrapped in saveSnapshot/restoreSnapshot.
    let snap_before_bullet = call(
        &reg,
        "win-reg-4",
        json!({ "op": "saveSnapshot", "sessionId": sid }),
        now,
    )["snapshotId"]
        .as_u64()
        .unwrap();

    let apply_bullet = call(
        &reg,
        "win-reg-4",
        json!({
            "op": "executeCommand",
            "sessionId": sid,
            "command": { "ToggleList": { "section": 0, "paragraph": 0, "kind": "Bullet", "heading_id": 1, "level": 0 } }
        }),
        now,
    );
    assert_eq!(apply_bullet["ok"], true, "{apply_bullet}");
    assert!(
        shown().contains('●'),
        "expected default bullet ● to be drawn, got {}",
        shown()
    );

    let snap_with_bullet = call(
        &reg,
        "win-reg-4",
        json!({ "op": "saveSnapshot", "sessionId": sid }),
        now,
    )["snapshotId"]
        .as_u64()
        .unwrap();

    let clear_bullet = call(
        &reg,
        "win-reg-4",
        json!({
            "op": "executeCommand",
            "sessionId": sid,
            "command": { "ToggleList": { "section": 0, "paragraph": 0, "kind": "None", "heading_id": 0, "level": 0 } }
        }),
        now,
    );
    assert_eq!(clear_bullet["ok"], true, "{clear_bullet}");
    assert_eq!(shown(), "첫째");

    let undo_clear = call(
        &reg,
        "win-reg-4",
        json!({ "op": "restoreSnapshot", "sessionId": sid, "snapshotId": snap_with_bullet }),
        now,
    );
    assert_eq!(undo_clear["result"], true, "{undo_clear}");
    assert!(shown().contains('●'), "got {}", shown());

    let undo_apply = call(
        &reg,
        "win-reg-4",
        json!({ "op": "restoreSnapshot", "sessionId": sid, "snapshotId": snap_before_bullet }),
        now,
    );
    assert_eq!(undo_apply["result"], true, "{undo_apply}");
    assert_eq!(shown(), "첫째");
}

#[test]
fn rhwp_compat_regression_convert_chars_over_footnote_preserves_offset_in_saved_hwp_pd452() {
    let reg = Registry::new(LIMITS);
    let now = Instant::now();
    let created = call(
        &reg,
        "win-reg-5",
        json!({ "op": "createBlank", "initialLayerTreesMax": 0 }),
        now,
    );
    assert_eq!(created["ok"], true, "{created}");
    let sid = created["sessionId"].as_str().unwrap().to_string();

    let ins = call(
        &reg,
        "win-reg-5",
        json!({
            "op": "executeCommand",
            "sessionId": sid,
            "command": { "InsertText": { "section": 0, "paragraph": 0, "char_offset": 0, "text": "abcdefgh" } }
        }),
        now,
    );
    assert_eq!(ins["ok"], true, "{ins}");

    let fn_ins = call(
        &reg,
        "win-reg-5",
        json!({
            "op": "insertFootnote",
            "sessionId": sid,
            "section": 0,
            "para": 0,
            "charOffset": 4,
            "text": "각주 내용"
        }),
        now,
    );
    assert_eq!(fn_ins["ok"], true, "{fn_ins}");

    let verify_saved_hwp = |expected_text: &str, expected_offset: u64| {
        let exported = call(
            &reg,
            "win-reg-5",
            json!({ "op": "exportHwp", "sessionId": sid }),
            now,
        );
        assert_eq!(exported["ok"], true, "{exported}");
        let b64 = exported["bytesBase64"].as_str().unwrap().to_string();
        let reopened = call(
            &reg,
            "win-reg-5",
            json!({ "op": "openBytes", "bytesBase64": b64, "initialLayerTreesMax": 0 }),
            now,
        );
        assert_eq!(reopened["ok"], true, "{reopened}");
        let sid2 = reopened["sessionId"].as_str().unwrap().to_string();
        let text_res = call(
            &reg,
            "win-reg-5",
            json!({ "op": "getTextRange", "sessionId": sid2, "section": 0, "para": 0, "startChar": 0, "lenChars": 30 }),
            now,
        );
        assert_eq!(text_res["text"].as_str(), Some(expected_text), "{text_res}");
        let ctrl_res = call(
            &reg,
            "win-reg-5",
            json!({ "op": "getParagraphControls", "sessionId": sid2, "section": 0, "para": 0 }),
            now,
        );
        let offsets: Vec<u64> = ctrl_res["controls"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|c| c["kind"].as_str() == Some("footnote"))
            .filter_map(|c| c["char_offset"].as_u64())
            .collect();
        assert_eq!(
            offsets,
            vec![expected_offset],
            "footnote offset mismatch in saved HWP: {ctrl_res}"
        );
        let _ = call(
            &reg,
            "win-reg-5",
            json!({ "op": "close", "sessionId": sid2 }),
            now,
        );
    };

    verify_saved_hwp("abcdefgh", 4);

    let converted = call(
        &reg,
        "win-reg-5",
        json!({
            "op": "convertParagraphChars",
            "sessionId": sid,
            "section": 0,
            "para": 0,
            "newText": "ABCDEFGH"
        }),
        now,
    );
    assert_eq!(converted["ok"], true, "{converted}");
    verify_saved_hwp("ABCDEFGH", 4);

    let undone = call(
        &reg,
        "win-reg-5",
        json!({ "op": "undo", "sessionId": sid }),
        now,
    );
    assert_eq!(undone["ok"], true, "{undone}");
    verify_saved_hwp("abcdefgh", 4);
}
