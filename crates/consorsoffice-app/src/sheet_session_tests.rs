use super::*;

fn dispatch(command: &str, payload: &str) -> String {
    ConsorsOfficeIpcRouter::dispatch(command, payload).unwrap()
}

fn open(sheets: &str) -> String {
    let res = dispatch(
        "evaluate_sheet",
        &format!("{{\"sessionAction\":\"open\",\"sheets\":{sheets}}}"),
    );
    let start = res.find("\"session\":\"").unwrap() + 11;
    res[start..start + res[start..].find('"').unwrap()].to_string()
}

fn apply(id: &str, changes: &str) -> String {
    dispatch(
        "evaluate_sheet",
        &format!("{{\"sessionAction\":\"apply\",\"session\":\"{id}\",\"changes\":[{changes}]}}"),
    )
}

fn close(id: &str) -> String {
    dispatch(
        "evaluate_sheet",
        &format!("{{\"sessionAction\":\"close\",\"session\":\"{id}\"}}"),
    )
}

fn change(sheet: &str, cell: &str, value: &str) -> String {
    format!(
        "{{\"sheet\":\"{sheet}\",\"cell\":\"{cell}\",\"value\":\"{}\"}}",
        ConsorsOfficeIpcRouter::escape_json_str(value)
    )
}

#[test]
fn a_session_returns_only_the_formula_cells_an_edit_changed() {
    let id = open("[\"Sheet1\",\"Sheet2\"]");
    let first = apply(
        &id,
        &[
            change("Sheet1", "A1", "2"),
            change("Sheet1", "B1", "=A1*10"),
            change("Sheet2", "A1", "=Sheet1!B1+1"),
            change("Sheet1", "A2", "5"),
            change("Sheet1", "B2", "=A2+1"),
        ]
        .join(","),
    );
    assert!(first.contains("{\"sheet\":\"Sheet1\",\"cell\":\"B1\",\"value\":\"20\"}"));
    assert!(first.contains("{\"sheet\":\"Sheet2\",\"cell\":\"A1\",\"value\":\"21\"}"));
    assert!(first.contains("\"circular\":false"));

    let second = apply(&id, &change("Sheet1", "A1", "3"));
    assert!(second.contains("\"cell\":\"B1\",\"value\":\"30\""));
    assert!(second.contains("\"cell\":\"A1\",\"value\":\"31\""));
    assert!(
        !second.contains("\"cell\":\"B2\""),
        "B2 does not read A1: {second}"
    );
    assert!(second.contains("\"recomputed\":2"));

    let same = apply(&id, &change("Sheet1", "A1", "3"));
    assert!(same.contains("\"changed\":[]") && same.contains("\"recomputed\":0"));
    assert_eq!(close(&id), "{\"closed\":true}");
}

#[test]
fn session_values_equal_the_stateless_evaluation() {
    let cells = [
        ("Sheet1", "A1", "4"),
        ("Sheet1", "A2", "6"),
        ("Sheet1", "A3", "=SUM(A1:A2)*Sheet2!B1"),
        ("Sheet1", "B1", "=A3&\"x\""),
        ("Sheet2", "B1", "=IF(Sheet1!A1>3,2,3)"),
        ("Sheet2", "B2", "=B2+1"),
    ];
    let id = open("[\"Sheet1\",\"Sheet2\"]");
    let changes: Vec<String> = cells.iter().map(|&(s, c, v)| change(s, c, v)).collect();
    let session = apply(&id, &changes.join(","));
    let targets: Vec<String> = cells
        .iter()
        .filter(|c| c.2.starts_with('='))
        .map(|&(s, c, _)| format!("{{\"sheet\":\"{s}\",\"cell\":\"{c}\"}}"))
        .collect();
    let stateless = dispatch(
        "evaluate_sheet",
        &format!(
            "{{\"sheet\":\"Sheet1\",\"sheets\":[\"Sheet1\",\"Sheet2\"],\"targets\":[{}],\"cells\":[{}]}}",
            targets.join(","),
            changes.join(",")
        ),
    );
    for &(sheet, cell, raw) in &cells {
        if !raw.starts_with('=') {
            continue;
        }
        let want = stateless
            .split(&format!("\"{sheet}!{cell}\":\""))
            .nth(1)
            .and_then(|rest| rest.split('"').next())
            .unwrap();
        assert!(
            session.contains(&format!(
                "{{\"sheet\":\"{sheet}\",\"cell\":\"{cell}\",\"value\":\"{want}\"}}"
            )),
            "{sheet}!{cell}: want {want} in {session}"
        );
    }
    assert!(session.contains("\"circular\":true") && stateless.contains("\"circular\":true"));
}

#[test]
fn staged_chunks_recalculate_once_at_the_end() {
    let id = open("[\"S\"]");
    let staged = dispatch(
        "evaluate_sheet",
        &format!(
            "{{\"sessionAction\":\"apply\",\"session\":\"{id}\",\"recalc\":false,\"changes\":[{}]}}",
            [change("S", "A1", "7"), change("S", "B1", "=A1+1")].join(",")
        ),
    );
    assert_eq!(staged, format!("{{\"session\":\"{id}\",\"staged\":2}}"));
    let done = apply(&id, &change("S", "C1", "=B1*2"));
    assert!(done.contains("\"cell\":\"B1\",\"value\":\"8\""));
    assert!(done.contains("\"cell\":\"C1\",\"value\":\"16\""));
}

#[test]
fn unknown_closed_and_owner_closed_sessions_answer_expired_not_an_error() {
    let expired = "{\"expired\":true}";
    assert_eq!(apply("ss-nope", &change("S", "A1", "1")), expired);
    let id = open("[\"S\"]");
    close(&id);
    assert_eq!(apply(&id, &change("S", "A1", "1")), expired);

    let owned = ConsorsOfficeIpcRouter::dispatch_for_owner(
        "evaluate_sheet",
        "{\"sessionAction\":\"open\",\"sheets\":[\"S\"]}",
        "win-owner-test",
    )
    .unwrap();
    let id = owned.split('"').nth(3).unwrap().to_string();
    let payload = format!(
        "{{\"sessionAction\":\"apply\",\"session\":\"{id}\",\"changes\":[{}]}}",
        change("S", "A1", "1")
    );
    let as_owner = |owner: &str| {
        ConsorsOfficeIpcRouter::dispatch_for_owner("evaluate_sheet", &payload, owner).unwrap()
    };
    assert!(as_owner("win-owner-test").contains("\"changed\":[]"));
    assert_eq!(
        as_owner("another-window"),
        expired,
        "not that window's session"
    );
    assert_eq!(close_sheet_sessions_of("win-owner-test"), 1);
    assert_eq!(as_owner("win-owner-test"), expired);
    assert_eq!(close_sheet_sessions_of("win-owner-test"), 0);
}

#[test]
fn malformed_requests_are_rejected_and_leave_the_session_intact() {
    let id = open("[\"S\"]");
    apply(&id, &change("S", "A1", "1"));
    for bad in [
        "{\"sessionAction\":\"apply\",\"changes\":[]}".to_string(),
        "{\"sessionAction\":\"launch\"}".to_string(),
        format!("{{\"sessionAction\":\"apply\",\"session\":\"{id}\",\"changes\":{{}}}}"),
        format!("{{\"sessionAction\":\"apply\",\"session\":\"{id}\",\"changes\":[1]}}"),
        format!("{{\"sessionAction\":\"apply\",\"session\":\"{id}\",\"changes\":[{}]}}", change("Nope", "A1", "1")),
        format!("{{\"sessionAction\":\"apply\",\"session\":\"{id}\",\"changes\":[{}]}}", change("S", "ZZZZZ99999999", "1")),
        format!("{{\"sessionAction\":\"apply\",\"session\":\"{id}\",\"changes\":[{{\"sheet\":\"S\",\"cell\":\"A1\",\"value\":[1]}}]}}"),
    ] {
        assert!(
            ConsorsOfficeIpcRouter::dispatch("evaluate_sheet", &bad).is_err(),
            "{bad}"
        );
    }
    for bad_open in [
        "{\"sessionAction\":\"open\",\"sheets\":[\" \"]}",
        "{\"sessionAction\":\"open\"}",
    ] {
        assert!(ConsorsOfficeIpcRouter::dispatch("evaluate_sheet", bad_open).is_err());
    }
    let res = apply(&id, &change("S", "B1", "=A1+1"));
    assert!(res.contains("\"cell\":\"B1\",\"value\":\"2\""), "{res}");
}

fn limits() -> Limits {
    Limits {
        max_sessions: 2,
        max_sheets: 3,
        max_sheet_name_bytes: 8,
        max_session_cells: 5,
        max_session_edges: 50,
        max_session_bytes: 64,
        max_total_cells: 6,
        max_total_bytes: 100,
        max_changes: 4,
        idle_ttl: Duration::from_secs(60),
        max_recalc: MAX_EVAL_TIME,
    }
}

fn put(raw: &str, n: u32) -> Vec<CellChange> {
    (0..n)
        .map(|i| CellChange {
            sheet: "S".into(),
            coord: PackedCellCoordinate::new(i, 0).unwrap(),
            raw: raw.into(),
        })
        .collect()
}

fn alive(r: Result<Applied, ConsorsOfficeError>) -> bool {
    matches!(r.unwrap(), Applied::Done(_))
}

fn gone(r: Result<Applied, ConsorsOfficeError>) -> bool {
    matches!(r.unwrap(), Applied::Expired)
}

fn refused(r: Result<Applied, ConsorsOfficeError>) -> bool {
    matches!(r.unwrap(), Applied::Refused)
}

fn sec(t: Instant, s: u64) -> Instant {
    t + Duration::from_secs(s)
}

#[test]
fn the_registry_evicts_the_least_recently_used_session_over_the_count_limit() {
    let reg = Registry::new(limits());
    let t = Instant::now();
    let sheets = vec!["S".to_string()];
    let a = reg.open(&sheets, "", t).unwrap();
    let b = reg.open(&sheets, "", sec(t, 1)).unwrap();
    assert!(alive(reg.apply(&a, "", &put("1", 1), true, sec(t, 2))));
    let c = reg.open(&sheets, "", sec(t, 3)).unwrap();
    assert_eq!(reg.len(), 2);
    assert!(
        gone(reg.apply(&b, "", &put("1", 1), true, sec(t, 4))),
        "b was the least recently used"
    );
    assert!(alive(reg.apply(&a, "", &put("1", 1), true, sec(t, 4))));
    assert!(alive(reg.apply(&c, "", &put("1", 1), true, sec(t, 4))));
}

#[test]
fn an_idle_session_expires() {
    let reg = Registry::new(limits());
    let t = Instant::now();
    let id = reg.open(&["S".to_string()], "", t).unwrap();
    assert!(alive(reg.apply(&id, "", &put("1", 1), true, sec(t, 59))));
    assert!(gone(reg.apply(
        &id,
        "",
        &put("2", 1),
        true,
        sec(t, 59 + 61)
    )));
    assert_eq!(reg.len(), 0);
}

#[test]
fn a_session_belongs_to_the_owner_that_opened_it() {
    let reg = Registry::new(limits());
    let t = Instant::now();
    let id = reg.open(&["S".to_string()], "win-a", t).unwrap();
    assert!(id.starts_with("ss") && id.len() == 2 + 32);
    assert_ne!(id, reg.open(&["S".to_string()], "win-a", t).unwrap());
    assert!(gone(reg.apply(&id, "win-b", &put("1", 1), true, t)));
    assert!(!reg.close(&id, "win-b"), "another window cannot close it");
    assert!(alive(reg.apply(&id, "win-a", &put("1", 1), true, t)));
    assert!(reg.close(&id, "win-a"));
}

#[test]
fn open_bounds_the_sheet_count_and_name_length_before_building_a_workbook() {
    let reg = Registry::new(limits());
    let t = Instant::now();
    let four: Vec<String> = (0..4).map(|i| format!("S{i}")).collect();
    assert!(reg.open(&four, "", t).is_err(), "4 sheets > 3");
    assert!(reg.open(&["x".repeat(9)], "", t).is_err());
    assert!(reg.open(&four[..3], "", t).is_ok());
    // The shipped limit stays far below the 65,535 sheet ids the workbook can hand out.
    assert!(LIMITS.max_sheets < usize::from(u16::MAX) / 8);
    let many: Vec<String> = (0..=LIMITS.max_sheets).map(|i| format!("S{i}")).collect();
    assert!(Registry::new(LIMITS).open(&many, "", t).is_err());
}

#[test]
fn size_limits_drop_a_session_that_would_grow_past_them() {
    let reg = Registry::new(limits());
    let t = Instant::now();
    let sheets = vec!["S".to_string()];
    let id = reg.open(&sheets, "", t).unwrap();
    assert!(
        reg.apply(&id, "", &put("1", 5), true, t).is_err(),
        "more changes than max_changes is a malformed request"
    );
    assert!(alive(reg.apply(&id, "", &put("1", 3), true, t)));
    assert!(
        refused(reg.apply(&id, "", &put("2", 3), true, t)),
        "3 + 3 cells > 5"
    );
    assert!(
        gone(reg.apply(&id, "", &put("9", 1), true, t)),
        "and the session is gone"
    );
    let id = reg.open(&sheets, "", t).unwrap();
    assert!(
        refused(reg.apply(&id, "", &put(&"x".repeat(40), 2), true, t)),
        "bytes over max_session_bytes"
    );
}

#[test]
fn a_dependency_graph_past_the_edge_budget_is_refused_and_dropped() {
    let reg = Registry::new(Limits {
        max_session_bytes: 1 << 20,
        max_total_bytes: 1 << 20,
        ..limits()
    });
    let t = Instant::now();
    let id = reg.open(&["S".to_string()], "", t).unwrap();
    // 40 reads per formula: the second formula passes max_session_edges = 50.
    let reads: Vec<String> = (1..=40).map(|k| format!("Z{k}")).collect();
    let formula = |row: u32| CellChange {
        sheet: "S".into(),
        coord: PackedCellCoordinate::new(row, 0).unwrap(),
        raw: format!("={}", reads.join("+")),
    };
    assert!(alive(reg.apply(&id, "", &[formula(0)], true, t)));
    assert!(refused(reg.apply(&id, "", &[formula(1)], true, t)));
    assert!(gone(reg.apply(&id, "", &[], true, t)));
    assert_eq!(reg.len(), 0);
}

#[test]
fn total_memory_pressure_evicts_older_sessions_first() {
    let reg = Registry::new(limits());
    let t = Instant::now();
    let sheets = vec!["S".to_string()];
    let a = reg.open(&sheets, "", t).unwrap();
    let b = reg.open(&sheets, "", sec(t, 1)).unwrap();
    let raw = "y".repeat(30);
    assert!(alive(reg.apply(&a, "", &put(&raw, 2), true, sec(t, 2))));
    // b needs 60 bytes while a holds 60: 120 > 100 evicts a.
    assert!(alive(reg.apply(&b, "", &put(&raw, 2), true, sec(t, 3))));
    assert!(gone(reg.apply(&a, "", &put("1", 1), true, sec(t, 4))));
}

#[test]
fn total_cell_pressure_evicts_older_sessions_first() {
    let reg = Registry::new(limits());
    let t = Instant::now();
    let sheets = vec!["S".to_string()];
    let a = reg.open(&sheets, "", t).unwrap();
    let b = reg.open(&sheets, "", sec(t, 1)).unwrap();
    assert!(alive(reg.apply(&a, "", &put("1", 4), true, sec(t, 2))));
    assert!(
        alive(reg.apply(&b, "", &put("1", 3), true, sec(t, 3))),
        "4 + 3 cells > 6 evicts a"
    );
    assert!(gone(reg.apply(&a, "", &put("1", 1), true, sec(t, 4))));
}

/// One rule that paints every cell of `range` whose number is above zero.
fn paint_positive(range: &str) -> SheetRules {
    use consorsoffice_formats::{parse_sqref, CellBorders, CfKind, CfRule, CfStyle, Cmp};
    SheetRules {
        cf: vec![CfRule {
            ranges: parse_sqref(range),
            priority: 1,
            stop_if_true: false,
            kind: CfKind::CellIs {
                cmp: Cmp::Greater,
                a: "0".into(),
                b: String::new(),
            },
            style: CfStyle {
                bg: Some(0xFFC7CE),
                fg: None,
                flags: 0,
                border: CellBorders::NONE,
            },
        }],
        ..SheetRules::default()
    }
}

fn held_bytes(reg: &Registry, id: &str) -> usize {
    lock(&reg.inner).sessions[id].bytes
}

fn roomy() -> Limits {
    Limits {
        max_sessions: 4,
        max_sheets: 3,
        max_sheet_name_bytes: 8,
        max_session_cells: 10_000,
        max_session_edges: 10_000,
        max_session_bytes: 1 << 20,
        max_total_cells: 20_000,
        max_total_bytes: 8 << 20,
        max_changes: 2_000,
        idle_ttl: Duration::from_secs(60),
        max_recalc: MAX_EVAL_TIME,
    }
}

/// A session of `n` numbers in column A of sheet `S`.
fn numbers(reg: &Registry, n: u32, now: Instant) -> String {
    let id = reg.open(&["S".to_string()], "", now).unwrap();
    assert!(alive(reg.apply(&id, "", &put("1", n), true, now)));
    id
}

#[test]
fn rules_count_against_the_session_and_total_memory() {
    let reg = Registry::new(roomy());
    let t = Instant::now();
    let id = numbers(&reg, 1_000, t);
    let bare = held_bytes(&reg, &id);
    assert!(alive(reg.set_rules(
        &id,
        "",
        "S",
        paint_positive("A1:A1000"),
        t
    )));
    let ruled = held_bytes(&reg, &id);
    assert!(ruled > bare + 1_000 * 16, "{bare} -> {ruled}");
    assert!(alive(reg.set_rules(&id, "", "S", SheetRules::default(), t)));
    assert_eq!(
        held_bytes(&reg, &id),
        bare,
        "replaced rules are counted out"
    );
}

#[test]
fn rules_past_the_session_budget_are_refused_and_the_session_lives() {
    let probe = Registry::new(roomy());
    let t = Instant::now();
    let id = numbers(&probe, 1_000, t);
    let bare = held_bytes(&probe, &id);
    assert!(alive(probe.set_rules(
        &id,
        "",
        "S",
        paint_positive("A1:A1000"),
        t
    )));
    let ruled = held_bytes(&probe, &id);

    let reg = Registry::new(Limits {
        max_session_bytes: bare + (ruled - bare) / 2,
        ..roomy()
    });
    let id = numbers(&reg, 1_000, t);
    assert!(matches!(
        reg.set_rules(&id, "", "S", paint_positive("A1:A1000"), t),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));
    assert_eq!(
        held_bytes(&reg, &id),
        bare,
        "the refused rules hold nothing"
    );
    assert!(
        alive(reg.apply(&id, "", &put("2", 1), true, t)),
        "the session is still open"
    );
    assert!(alive(reg.set_rules(
        &id,
        "",
        "S",
        paint_positive("A1:A10"),
        t
    )));
}

#[test]
fn rules_count_in_the_all_session_total_and_evict_older_sessions() {
    let probe = Registry::new(roomy());
    let t = Instant::now();
    let id = numbers(&probe, 1_000, t);
    assert!(alive(probe.set_rules(
        &id,
        "",
        "S",
        paint_positive("A1:A1000"),
        t
    )));
    let ruled = held_bytes(&probe, &id);

    let reg = Registry::new(Limits {
        max_total_bytes: ruled + ruled / 2,
        ..roomy()
    });
    let a = numbers(&reg, 1_000, t);
    let b = numbers(&reg, 1_000, sec(t, 1));
    assert!(alive(reg.set_rules(
        &a,
        "",
        "S",
        paint_positive("A1:A1000"),
        sec(t, 2)
    )));
    assert!(
        alive(reg.set_rules(&b, "", "S", paint_positive("A1:A1000"), sec(t, 3))),
        "two ruled sessions are over the total, so the older one goes"
    );
    assert!(gone(reg.apply(&a, "", &put("1", 1), true, sec(t, 4))));
}

#[test]
fn a_poisoned_session_is_dropped_and_reported_as_expired() {
    let reg = Registry::new(limits());
    let t = Instant::now();
    let id = reg.open(&["S".to_string()], "", t).unwrap();
    let handle = lock(&reg.inner).sessions[&id].session.clone();
    let poisoner = std::thread::spawn(move || {
        let _guard = handle.lock().unwrap();
        panic!("engine panic while the session was locked");
    });
    assert!(poisoner.join().is_err());
    assert!(gone(reg.apply(&id, "", &put("1", 1), true, t)));
    assert_eq!(reg.len(), 0, "the poisoned session is removed");
}

#[test]
fn the_crowded_dependents_pattern_is_bounded_by_the_shipped_limits() {
    // 33 formulas per group read the same 40 cells, groups read other cells: a bit set per read
    // cell sized by the highest vertex id used 296 MB at 30,000 formulas.
    let t = Instant::now();
    let reg = Registry::new(LIMITS);
    let id = reg.open(&["S".to_string()], "", t).unwrap();
    let changes: Vec<CellChange> = (0..30_000u32)
        .map(|i| {
            let first = i / 33 * 40;
            let terms: Vec<String> = (1..=40).map(|k| format!("Z{}", first + k)).collect();
            CellChange {
                sheet: "S".into(),
                coord: PackedCellCoordinate::new(i, 0).unwrap(),
                raw: format!("={}", terms.join("+")),
            }
        })
        .collect();
    assert!(alive(reg.apply(&id, "", &changes, true, t)));
    let handle = lock(&reg.inner).sessions[&id].session.clone();
    let fp = handle.lock().unwrap().footprint();
    assert_eq!(fp.edges, 30_000 * 40);
    assert!(fp.total_bytes() < LIMITS.max_session_bytes / 2, "{fp:?}");
}

#[test]
fn bootstrap_advertises_sheet_sessions() {
    assert!(dispatch("get_workspace_bootstrap", "").contains("\"sheetSessions\":true"));
}

/// Measurement harness (not run by default):
/// `cargo test -p consorsoffice-app --release --lib -- --ignored --nocapture ipc_recalc_bench`
///
/// Per edit of one cell: the stateless `evaluate_sheet` (every cell and every formula target in the
/// request, the workbook rebuilt and recomputed) against the session `apply` action (the one cell).
#[test]
#[ignore = "measurement harness"]
fn ipc_recalc_bench() {
    for rows in [3_334u32, 33_334] {
        let mut cells: Vec<(String, String)> = Vec::new();
        for r in 1..=rows {
            let prev = if r == 1 {
                "0".to_string()
            } else {
                format!("D{}", r - 1)
            };
            cells.push((format!("A{r}"), r.to_string()));
            cells.push((format!("B{r}"), format!("=A{r}*2")));
            cells.push((format!("C{r}"), format!("=B{r}+A{r}")));
            cells.push((format!("D{r}"), format!("={prev}+C{r}")));
        }
        cells.push(("F1".into(), format!("=SUM(C1:C{rows})")));
        let cell_json: Vec<String> = cells.iter().map(|(c, v)| change("Sheet1", c, v)).collect();
        let targets: Vec<String> = cells
            .iter()
            .filter(|(_, v)| v.starts_with('='))
            .map(|(c, _)| format!("{{\"sheet\":\"Sheet1\",\"cell\":\"{c}\"}}"))
            .collect();
        let formulas = targets.len();
        let stateless = format!(
            "{{\"sheet\":\"Sheet1\",\"sheets\":[\"Sheet1\"],\"targets\":[{}],\"cells\":[{}]}}",
            targets.join(","),
            cell_json.join(",")
        );
        let t = Instant::now();
        let response = dispatch("evaluate_sheet", &stateless);
        let stateless_ms = t.elapsed().as_secs_f64() * 1e3;
        println!(
            "formulas={formulas} cells={}: stateless edit = request {} B + response {} B, {stateless_ms:.1} ms (10 MiB limit = 10485760 B)",
            cells.len(),
            stateless.len(),
            response.len()
        );

        let id = open("[\"Sheet1\"]");
        let first_payload = format!(
            "{{\"sessionAction\":\"apply\",\"session\":\"{id}\",\"changes\":[{}]}}",
            cell_json.join(",")
        );
        let t = Instant::now();
        let first = dispatch("evaluate_sheet", &first_payload);
        println!(
            "  session open (once): request {} B + response {} B, {:.1} ms",
            first_payload.len(),
            first.len(),
            t.elapsed().as_secs_f64() * 1e3
        );
        for (label, row) in [("tail", rows), ("middle", rows / 2), ("head", 1)] {
            let mut best = (f64::MAX, 0, 0);
            for round in 0..5 {
                let payload = format!(
                    "{{\"sessionAction\":\"apply\",\"session\":\"{id}\",\"changes\":[{}]}}",
                    change("Sheet1", &format!("A{row}"), &(1_000 + round).to_string())
                );
                let t = Instant::now();
                let res = dispatch("evaluate_sheet", &payload);
                let ms = t.elapsed().as_secs_f64() * 1e3;
                if ms < best.0 {
                    best = (ms, payload.len(), res.len());
                }
            }
            println!(
                "  session {label} edit A{row}: request {} B + response {} B, {:.2} ms",
                best.1, best.2, best.0
            );
        }
        close(&id);
    }
}

#[test]
fn session_open_enforces_total_byte_budget_and_lru_eviction() {
    let probe = Registry::new(LIMITS);
    let now = Instant::now();
    let probe_id = probe.open(&["S1".to_string()], "win1", now).unwrap();
    let one_session_bytes = lock(&probe.inner).sessions.get(&probe_id).unwrap().bytes;
    assert!(one_session_bytes > 0);

    // Allow plenty of session slots (`max_sessions: 16`), but cap `max_total_bytes` to fit at most 2 sessions.
    let limits = Limits {
        max_sessions: 16,
        max_sheets: 10,
        max_sheet_name_bytes: 100,
        max_session_cells: 1000,
        max_session_edges: 1000,
        max_session_bytes: one_session_bytes * 4,
        max_total_cells: 2000,
        max_total_bytes: one_session_bytes * 2,
        max_changes: 100,
        idle_ttl: Duration::from_secs(60),
        max_recalc: Duration::from_secs(1),
    };
    let reg = Registry::new(limits);
    let s1 = reg.open(&["S1".to_string()], "win1", now).unwrap();
    let s2 = reg
        .open(&["S2".to_string()], "win1", now + Duration::from_millis(1))
        .unwrap();
    assert_eq!(reg.len(), 2);

    // Third session exceeds `max_total_bytes` (3 * one_session_bytes > 2 * one_session_bytes) and evicts LRU `s1`.
    let s3 = reg
        .open(&["S3".to_string()], "win1", now + Duration::from_millis(2))
        .unwrap();
    assert_eq!(reg.len(), 2);
    assert!(reg.checkout(&s1, "win1", now).is_none());
    assert!(reg.checkout(&s2, "win1", now).is_some());
    assert!(reg.checkout(&s3, "win1", now).is_some());

    // A session whose initial footprint alone exceeds `max_total_bytes` fails closed immediately.
    let tiny = Registry::new(Limits {
        max_total_bytes: one_session_bytes.saturating_sub(1),
        ..limits
    });
    assert!(matches!(
        tiny.open(&["S1".to_string()], "win1", now),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));
}

#[test]
fn sheet_session_lock_tracks_memory_and_enforces_budget() {
    let limits = Limits {
        max_sessions: 4,
        max_sheets: 10,
        max_sheet_name_bytes: 100,
        max_session_cells: 1000,
        max_session_edges: 1000,
        max_session_bytes: 100_000,
        max_total_cells: 2000,
        max_total_bytes: 200_000,
        max_changes: 100,
        idle_ttl: Duration::from_secs(60),
        max_recalc: Duration::from_secs(1),
    };
    let reg = Registry::new(limits);
    let now = Instant::now();
    let s1 = reg.open(&["Sheet1".to_string()], "win1", now).unwrap();
    let base_bytes = lock(&reg.inner).sessions.get(&s1).unwrap().bytes;
    let sheet_lock = SheetLock {
        unlocked_cells: vec![(1, 1, 10), (2, 1, 10)],
        locked_cells: Vec::new(),
        unlocked_rows: Vec::new(),
        unlocked_cols: Vec::new(),
    };
    let res = reg
        .set_lock(&s1, "win1", "Sheet1", Some(sheet_lock), now)
        .unwrap();
    match res {
        Applied::Done(json) => assert!(json.contains("\"session\":\"")),
        _ => panic!("expected Applied::Done"),
    }
    let locked_bytes = lock(&reg.inner).sessions.get(&s1).unwrap().bytes;
    assert!(locked_bytes > base_bytes);

    // Subsequent `apply` retains lock heap bytes in entry accounting.
    let change = CellChange {
        sheet: "Sheet1".to_string(),
        coord: PackedCellCoordinate::new(0, 0).unwrap(),
        raw: "42".to_string(),
    };
    let _ = reg.apply(&s1, "win1", &[change], true, now).unwrap();
    assert!(lock(&reg.inner).sessions.get(&s1).unwrap().bytes > locked_bytes);
}

#[test]
fn session_apply_enforces_post_recalc_footprint_limits() {
    let now = Instant::now();
    let reg_temp = Registry::new(LIMITS);
    let id_temp = reg_temp
        .open(&["Sheet1".to_string()], "owner", now)
        .unwrap();
    let initial_bytes = lock(&reg_temp.inner).sessions.get(&id_temp).unwrap().bytes;
    drop(reg_temp);

    let changes = vec![
        CellChange {
            sheet: "Sheet1".to_string(),
            coord: PackedCellCoordinate::new(0, 0).unwrap(),
            raw: "100".to_string(),
        },
        CellChange {
            sheet: "Sheet1".to_string(),
            coord: PackedCellCoordinate::new(0, 1).unwrap(),
            raw: "=A1 * 2".to_string(),
        },
    ];
    let incoming: usize = changes.iter().map(|c| c.raw.len()).sum();

    // Set max_total_bytes exactly enough to pass the pre-check (initial_bytes + incoming),
    // while keeping max_session_bytes large so that internal engine apply succeeds.
    // The post-recalculation footprint will exceed max_total_bytes and trigger ResourceBudgetExceeded.
    let limits = Limits {
        max_session_bytes: 100_000,
        max_total_bytes: initial_bytes + incoming,
        ..LIMITS
    };
    let reg = Registry::new(limits);
    let id = reg.open(&["Sheet1".to_string()], "owner", now).unwrap();

    let res = reg.apply(&id, "owner", &changes, true, now);
    assert!(matches!(
        res,
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));
    // The exceeded session must be evicted/removed from registry.
    assert!(!lock(&reg.inner).sessions.contains_key(&id));
}

#[test]
fn unicode_case_folding_sheet_op_comparison() {
    let limits = LIMITS;
    let reg = Registry::new(limits);
    let now = Instant::now();
    let id = reg
        .open(&["데이터".to_string(), "Sheet2".to_string()], "owner", now)
        .unwrap();
    let handle = reg.checkout(&id, "owner", now).unwrap();
    let session = handle.lock().unwrap();

    // ASCII case fold
    let op = SheetOp::Rename {
        from: "sheet2".to_string(),
        to: "SheetNew".to_string(),
    };
    assert!(check_sheet_op(&session, &op).is_ok());

    // Non-ASCII sheet match
    let op_unicode = SheetOp::Rename {
        from: "데이터".to_string(),
        to: "새데이터".to_string(),
    };
    assert!(check_sheet_op(&session, &op_unicode).is_ok());
}

fn dispatch_sheet(payload: &str, owner: &str) -> Result<String, ConsorsOfficeError> {
    ConsorsOfficeIpcRouter::dispatch_for_owner("evaluate_sheet", payload, owner)
}

fn open_test_session(sheets: &[&str], owner: &str) -> String {
    let list = sheets
        .iter()
        .map(|s| format!("\"{s}\""))
        .collect::<Vec<_>>()
        .join(",");
    let res = dispatch_sheet(
        &format!(r#"{{"sessionAction":"open","sheets":[{list}]}}"#),
        owner,
    )
    .unwrap();
    let v: serde_json::Value = serde_json::from_str(&res).unwrap();
    v["session"].as_str().unwrap().to_string()
}

#[test]
fn dry_run_evaluates_fork_with_errors_and_leaves_live_session_untouched() {
    let owner = "dry-run-owner";
    let id = open_test_session(&["Data"], owner);
    let mut changes = Vec::new();
    for r in 1..=200 {
        changes.push(format!(r#"{{"sheet":"Data","cell":"A{r}","value":"{r}"}}"#));
        changes.push(format!(
            r#"{{"sheet":"Data","cell":"B{r}","value":"=A{r}*2"}}"#
        ));
    }
    let apply_payload = format!(
        r#"{{"sessionAction":"apply","session":"{id}","recalc":true,"changes":[{}]}}"#,
        changes.join(",")
    );
    dispatch_sheet(&apply_payload, owner).unwrap();

    // Dry-run a write + a #DIV/0! formula + an apply_range_formula vectorOp
    let dry_payload = format!(
        r#"{{
            "sessionAction":"dryRun",
            "session":"{id}",
            "changes":[
                {{"sheet":"Data","cell":"A1","value":"100"}},
                {{"sheet":"Data","cell":"C1","value":"=1/0"}}
            ],
            "vectorOp":{{"op":"apply_range_formula","sheet":"Data","range":"D1:D50","formula":"=A1+B1"}}
        }}"#
    );
    let dry_res = dispatch_sheet(&dry_payload, owner).unwrap();
    let v: serde_json::Value = serde_json::from_str(&dry_res).unwrap();
    assert_eq!(v["ok"], true);
    assert_eq!(v["formulaErrors"], 1);
    assert_eq!(v["errorSamples"].as_array().unwrap().len(), 1);
    assert_eq!(v["errorSamples"][0]["error"], "#DIV/0!");
    assert_eq!(v["errorSamples"][0]["cell"], "C1");
    assert!(v["changedCount"].as_u64().unwrap() >= 52);
    assert!(v["sampleDiff"].as_array().unwrap().len() <= 32);
    assert_eq!(v["affectedBounds"]["sheet"], "Data");

    // Dry-run a structure row insertion on fork and verify live session stays untouched
    let struct_dry = format!(
        r#"{{
            "sessionAction":"dryRun",
            "session":"{id}",
            "structure":{{"sheet":"Data","axis":"row","op":"insert","at":2,"count":1}}
        }}"#
    );
    let struct_res = dispatch_sheet(&struct_dry, owner).unwrap();
    let sv: serde_json::Value = serde_json::from_str(&struct_res).unwrap();
    assert_eq!(sv["ok"], true);
    assert!(sv["changedCount"].as_u64().unwrap() >= 1);

    // Live session must be 100% untouched!
    let handle = registry().checkout(&id, owner, Instant::now()).unwrap();
    let session = handle.lock().unwrap();
    let s0 = session.sheet_at(0).unwrap();
    assert_eq!(s0.get_raw_cell("A1"), Some("1"));
    assert_eq!(s0.get_raw_cell("A2"), Some("2"));
    assert_eq!(s0.get_raw_cell("C1"), None);
    assert_eq!(s0.get_raw_cell("D1"), None);
    drop(session);
    registry().close(&id, owner);
}

#[test]
fn dry_run_fail_closed_on_oversized_range_and_invalid_timeout() {
    let owner = "dry-run-fail-closed";
    let id = open_test_session(&["S"], owner);

    // Timeout > 500ms rejected
    let bad_time =
        format!(r#"{{"sessionAction":"dryRun","session":"{id}","maxTimeMs":501,"changes":[]}}"#);
    assert!(matches!(
        dispatch_sheet(&bad_time, owner),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));

    // Timeout == 0 rejected
    let zero_time =
        format!(r#"{{"sessionAction":"dryRun","session":"{id}","maxTimeMs":0,"changes":[]}}"#);
    assert!(matches!(
        dispatch_sheet(&zero_time, owner),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));

    // Oversized vector op range (>250,000 cells: 26 * 10,000 = 260,000) rejected Fail-Closed
    let huge_vec = format!(
        r#"{{
            "sessionAction":"dryRun",
            "session":"{id}",
            "vectorOp":{{"op":"apply_range_formula","sheet":"S","range":"A1:Z10000","formula":"=1+1"}}
        }}"#
    );
    assert!(matches!(
        dispatch_sheet(&huge_vec, owner),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));
    registry().close(&id, owner);
}

#[test]
fn summarize_caps_output_at_1536_bytes_and_detects_schema_and_outliers() {
    let owner = "summarize-owner";
    let id = open_test_session(&["Sales"], owner);
    let mut changes = vec![
        r#"{"sheet":"Sales","cell":"A1","value":"일자"}"#.to_string(),
        r#"{"sheet":"Sales","cell":"B1","value":"금액"}"#.to_string(),
        r#"{"sheet":"Sales","cell":"C1","value":"부서"}"#.to_string(),
    ];
    for r in 2..=300 {
        let date_val = format!("2026-01-{:02}", ((r - 2) % 28) + 1);
        let amt_val = if r == 50 {
            "TBD".to_string()
        } else {
            format!("{}", r * 100)
        };
        changes.push(format!(
            r#"{{"sheet":"Sales","cell":"A{r}","value":"{date_val}"}}"#
        ));
        changes.push(format!(
            r#"{{"sheet":"Sales","cell":"B{r}","value":"{amt_val}"}}"#
        ));
        if r % 10 != 0 {
            changes.push(format!(
                r#"{{"sheet":"Sales","cell":"C{r}","value":"팀{}"}}"#,
                r % 5
            ));
        }
    }
    let apply_payload = format!(
        r#"{{"sessionAction":"apply","session":"{id}","recalc":false,"changes":[{}]}}"#,
        changes.join(",")
    );
    dispatch_sheet(&apply_payload, owner).unwrap();

    let sum_res = dispatch_sheet(
        &format!(r#"{{"sessionAction":"summarize","session":"{id}","sheet":"Sales"}}"#),
        owner,
    )
    .unwrap();
    assert!(
        sum_res.len() <= 1_536,
        "summary exceeded 1536 bytes: {}",
        sum_res.len()
    );
    let v: serde_json::Value = serde_json::from_str(&sum_res).unwrap();
    assert_eq!(v["ok"], true);
    assert_eq!(v["sheet"], "Sales");
    assert_eq!(v["dimensions"]["rows"], 300);
    assert_eq!(v["dimensions"]["cols"], 3);
    let cols = v["columns"].as_array().unwrap();
    assert_eq!(cols.len(), 3);
    assert_eq!(cols[0]["t"], "date");
    assert_eq!(cols[1]["t"], "number");
    assert_eq!(cols[2]["t"], "string");
    assert!(cols[2]["n"].as_u64().unwrap() > 0);
    assert_eq!(v["sampleRows"].as_array().unwrap().len(), 5);
    let outliers = v["outlierRows"].as_array().unwrap();
    assert!(!outliers.is_empty());
    assert_eq!(outliers[0]["r"], 50);
    assert_eq!(outliers[0]["c"], "B");
    assert_eq!(outliers[0]["v"], "TBD");
    assert_eq!(outliers[0]["exp"], "number");
    assert_eq!(outliers[0]["got"], "string");

    // Wide 40-column sheet must clip Fail-Closed <= 1,536 bytes and set truncated: true
    let wide_id = open_test_session(&["Wide"], owner);
    let mut wide_changes = Vec::new();
    for c in 0..40u32 {
        let hdr = PackedCellCoordinate::new(0, c).unwrap().to_a1();
        let val = PackedCellCoordinate::new(1, c).unwrap().to_a1();
        wide_changes.push(format!(
            r#"{{"sheet":"Wide","cell":"{hdr}","value":"VeryLongColumnHeaderName_{c:02}"}}"#
        ));
        wide_changes.push(format!(
            r#"{{"sheet":"Wide","cell":"{val}","value":"{}"}}"#,
            c * 10
        ));
    }
    dispatch_sheet(
        &format!(
            r#"{{"sessionAction":"apply","session":"{wide_id}","recalc":false,"changes":[{}]}}"#,
            wide_changes.join(",")
        ),
        owner,
    )
    .unwrap();
    let wide_res = dispatch_sheet(
        &format!(r#"{{"sessionAction":"summarize","session":"{wide_id}"}}"#),
        owner,
    )
    .unwrap();
    assert!(
        wide_res.len() <= 1_536,
        "wide summary exceeded 1536 bytes: {}",
        wide_res.len()
    );
    let wv: serde_json::Value = serde_json::from_str(&wide_res).unwrap();
    assert_eq!(wv["ok"], true);
    assert_eq!(wv["truncated"], true);

    registry().close(&id, owner);
    registry().close(&wide_id, owner);
}

#[test]
fn vector_op_apply_range_formula_normalize_and_merge_by_schema() {
    let owner = "vector-op-owner";
    let id = open_test_session(&["Q1", "Q2"], owner);

    // Seed Q1 and Q2 with different column orders & dirty formats
    let seed = format!(
        r#"{{
            "sessionAction":"apply",
            "session":"{id}",
            "recalc":true,
            "changes":[
                {{"sheet":"Q1","cell":"A1","value":"Name"}},
                {{"sheet":"Q1","cell":"B1","value":"Revenue"}},
                {{"sheet":"Q1","cell":"C1","value":"Date"}},
                {{"sheet":"Q1","cell":"D1","value":"Phone"}},
                {{"sheet":"Q1","cell":"A2","value":"  Alice  "}},
                {{"sheet":"Q1","cell":"B2","value":"₩1,200원"}},
                {{"sheet":"Q1","cell":"C2","value":"2026년 3월 5일"}},
                {{"sheet":"Q1","cell":"D2","value":"+82-10-1234-5678"}},
                {{"sheet":"Q1","cell":"A3","value":"Bob"}},
                {{"sheet":"Q1","cell":"B3","value":"TBD"}},
                {{"sheet":"Q1","cell":"C3","value":"2026-02-30"}},
                {{"sheet":"Q1","cell":"D3","value":"invalid-phone"}},
                {{"sheet":"Q2","cell":"A1","value":"매출"}},
                {{"sheet":"Q2","cell":"B1","value":"성명"}},
                {{"sheet":"Q2","cell":"A2","value":"5000"}},
                {{"sheet":"Q2","cell":"B2","value":"Carol"}},
                {{"sheet":"Q2","cell":"A3","value":"1200"}},
                {{"sheet":"Q2","cell":"B3","value":"Alice"}}
            ]
        }}"#
    );
    dispatch_sheet(&seed, owner).unwrap();

    // 1. normalize_column dryRun: true -> warns on TBD, live untouched
    let norm_dry = dispatch_sheet(
        &format!(
            r#"{{"sessionAction":"vectorOp","session":"{id}","dryRun":true,"op":"sheet.normalize_column","sheet":"Q1","range":"B2:B3","normalizer":"number_clean"}}"#
        ),
        owner,
    )
    .unwrap();
    let nd: serde_json::Value = serde_json::from_str(&norm_dry).unwrap();
    assert_eq!(nd["ok"], true);
    assert_eq!(nd["dryRun"], true);
    assert_eq!(nd["changedCount"], 1);
    assert_eq!(nd["coercionWarnings"].as_array().unwrap().len(), 1);
    assert_eq!(nd["coercionWarnings"][0]["cell"], "B3");

    // 2. Commit normalize_column for trim_whitespace, number_clean, date_iso, phone_kr
    dispatch_sheet(
        &format!(
            r#"{{"sessionAction":"vectorOp","session":"{id}","dryRun":false,"op":"normalize_column","sheet":"Q1","range":"A2:A3","normalizer":"trim_whitespace"}}"#
        ),
        owner,
    )
    .unwrap();
    dispatch_sheet(
        &format!(
            r#"{{"sessionAction":"vectorOp","session":"{id}","dryRun":false,"op":"normalize_column","sheet":"Q1","range":"B2:B3","normalizer":"number_clean"}}"#
        ),
        owner,
    )
    .unwrap();
    let date_res = dispatch_sheet(
        &format!(
            r#"{{"sessionAction":"vectorOp","session":"{id}","dryRun":false,"op":"normalize_column","sheet":"Q1","range":"C2:C3","normalizer":"date_iso"}}"#
        ),
        owner,
    )
    .unwrap();
    let dv: serde_json::Value = serde_json::from_str(&date_res).unwrap();
    assert_eq!(dv["coercionWarnings"].as_array().unwrap().len(), 1);
    assert_eq!(dv["coercionWarnings"][0]["cell"], "C3");
    let phone_res = dispatch_sheet(
        &format!(
            r#"{{"sessionAction":"vectorOp","session":"{id}","dryRun":false,"op":"normalize_column","sheet":"Q1","range":"D2:D3","normalizer":"phone_kr"}}"#
        ),
        owner,
    )
    .unwrap();
    let pv: serde_json::Value = serde_json::from_str(&phone_res).unwrap();
    assert_eq!(pv["coercionWarnings"].as_array().unwrap().len(), 1);

    // 3. apply_range_formula with pagination (deltaLimit: 1)
    let form_res = dispatch_sheet(
        &format!(
            r#"{{"sessionAction":"vectorOp","session":"{id}","dryRun":false,"deltaLimit":1,"op":"sheet.apply_range_formula","sheet":"Q1","range":"E2:E3","formula":"=B2*10"}}"#
        ),
        owner,
    )
    .unwrap();
    let fv: serde_json::Value = serde_json::from_str(&form_res).unwrap();
    assert_eq!(fv["ok"], true);
    assert_eq!(fv["deltaTotal"], 2);
    assert_eq!(fv["deltaCells"].as_array().unwrap().len(), 1);
    assert_eq!(fv["deltaTruncated"], true);

    // 4. merge_by_schema with header aliases + deduplicateBy + includeSourceCol
    let merge_res = dispatch_sheet(
        &format!(
            r#"{{
                "sessionAction":"vectorOp",
                "session":"{id}",
                "dryRun":false,
                "op":"sheet.merge_by_schema",
                "sourceSheets":["Q1","Q2"],
                "targetSheet":"Merged",
                "headerAliases":{{"이름":["Name","성명"],"금액":["Revenue","매출"]}},
                "deduplicateBy":"이름",
                "includeSourceCol":true
            }}"#
        ),
        owner,
    )
    .unwrap();
    let mv: serde_json::Value = serde_json::from_str(&merge_res).unwrap();
    assert_eq!(mv["ok"], true);
    assert_eq!(mv["dryRun"], false);

    // Verify committed workbook state
    let handle = registry().checkout(&id, owner, Instant::now()).unwrap();
    let session = handle.lock().unwrap();
    let q1_idx = session.workbook().sheet_index("Q1").unwrap();
    let m_idx = session.workbook().sheet_index("Merged").unwrap();
    let q1 = session.sheet_at(q1_idx).unwrap();
    let merged = session.sheet_at(m_idx).unwrap();
    assert_eq!(q1.get_raw_cell("A2"), Some("Alice"));
    assert_eq!(q1.get_raw_cell("B2"), Some("1200"));
    assert_eq!(q1.get_raw_cell("B3"), Some("TBD"));
    assert_eq!(q1.get_raw_cell("C2"), Some("2026-03-05"));
    assert_eq!(q1.get_raw_cell("C3"), Some("2026-02-30"));
    assert_eq!(q1.get_raw_cell("D2"), Some("010-1234-5678"));
    assert_eq!(q1.get_raw_cell("E2"), Some("=B2*10"));
    assert_eq!(q1.get_raw_cell("E3"), Some("=B3*10"));
    assert_eq!(merged.get_raw_cell("A1"), Some("이름"));
    assert_eq!(merged.get_raw_cell("B1"), Some("금액"));
    assert_eq!(merged.get_raw_cell("A2"), Some("Alice"));
    assert_eq!(merged.get_raw_cell("B2"), Some("1200"));
    assert_eq!(merged.get_raw_cell("A3"), Some("Bob"));
    // Carol from Q2 is row 4 (Alice from Q2 was deduplicated!)
    assert_eq!(merged.get_raw_cell("A4"), Some("Carol"));
    assert_eq!(merged.get_raw_cell("B4"), Some("5000"));
    assert_eq!(merged.get_raw_cell("A5"), None);
    drop(session);

    // Fail-Closed check: invalid deltaLimit > 4096 rejected
    let bad_lim = format!(
        r#"{{"sessionAction":"vectorOp","session":"{id}","deltaLimit":5000,"op":"normalize_column","sheet":"Q1","range":"A2:A3","normalizer":"uppercase"}}"#
    );
    assert!(matches!(
        dispatch_sheet(&bad_lim, owner),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));
    registry().close(&id, owner);
}

#[test]
fn sse_stream_event_json_forwards_text_and_telemetry_cleanly() {
    use crate::copilot::{CopilotStreamEvent, CopilotStreamTelemetry};
    let text_ev = CopilotStreamEvent::text("req-1", 0, "hello");
    let text_json = crate::http_server::format_sse_stream_event_json(&text_ev);
    assert_eq!(text_json, r#"{"requestId":"req-1","seq":0,"text":"hello"}"#);

    let warnings = ["B3", "C5"];
    let tel_ev = CopilotStreamEvent::telemetry(
        "req-1",
        1,
        CopilotStreamTelemetry {
            cursor_target: Some("Data!D2:D50"),
            phase_label: "검증 중",
            affected_bounds: Some("Data!A1:D50"),
            warning_cells: &warnings,
        },
    );
    let tel_json = crate::http_server::format_sse_stream_event_json(&tel_ev);
    let parsed: serde_json::Value = serde_json::from_str(&tel_json).unwrap();
    assert_eq!(parsed["requestId"], "req-1");
    assert_eq!(parsed["seq"], 1);
    assert_eq!(parsed["kind"], "telemetry");
    assert_eq!(parsed["phaseLabel"], "검증 중");
    assert_eq!(parsed["cursorTarget"], "Data!D2:D50");
    assert_eq!(parsed["affectedBounds"], "Data!A1:D50");
    assert_eq!(parsed["warningCells"], serde_json::json!(["B3", "C5"]));
}

#[test]
fn vector_op_live_emits_changed_deduped_delta_and_atomic_merge_rollback() {
    let owner = "win-wave1-fix";
    let opened = dispatch_sheet(
        r#"{"sessionAction":"open","sheets":["S1","S2","Summary"]}"#,
        owner,
    )
    .unwrap();
    let id = serde_json::from_str::<serde_json::Value>(&opened).unwrap()["session"]
        .as_str()
        .unwrap()
        .to_string();

    let _ = dispatch_sheet(
        &format!(
            r#"{{"sessionAction":"apply","session":"{id}","recalc":true,"changes":[
                {{"sheet":"S1","cell":"A1","value":"이름"}},
                {{"sheet":"S1","cell":"B1","value":"금액"}},
                {{"sheet":"S1","cell":"A2","value":"Alpha"}},
                {{"sheet":"S1","cell":"B2","value":"1,000원"}},
                {{"sheet":"S2","cell":"A1","value":"이름"}},
                {{"sheet":"S2","cell":"B1","value":"금액"}},
                {{"sheet":"S2","cell":"A2","value":"Beta"}},
                {{"sheet":"S2","cell":"B2","value":"2000"}},
                {{"sheet":"Summary","cell":"A1","value":"=S1!B2*2"}}
            ]}}"#
        ),
        owner,
    )
    .unwrap();

    // 1. Live normalize_column on S1!B2 must emit BOTH deduplicated `deltaCells` AND downstream
    // recalculated `changed` (Summary!A1 = 2000) plus multi-sheet `affectedSheets`.
    let norm_res = dispatch_sheet(
        &format!(
            r#"{{"sessionAction":"vectorOp","session":"{id}","dryRun":false,"op":"normalize_column","sheet":"S1","range":"B2:B2","normalizer":"number_clean"}}"#
        ),
        owner,
    )
    .unwrap();
    let nv: serde_json::Value = serde_json::from_str(&norm_res).unwrap();
    assert_eq!(nv["ok"], true);
    assert_eq!(nv["deltaTruncated"], false);
    assert_eq!(nv["changedTruncated"], false);
    assert_eq!(nv["mirrorInvalidated"], false);
    assert_eq!(nv["addedSheets"], serde_json::json!([]));
    assert_eq!(nv["deltaCells"].as_array().unwrap().len(), 1);
    assert_eq!(nv["deltaCells"][0]["sheet"], "S1");
    assert_eq!(nv["deltaCells"][0]["cell"], "B2");
    assert_eq!(nv["deltaCells"][0]["raw"], "1000");
    let changed = nv["changed"].as_array().unwrap();
    assert!(
        changed
            .iter()
            .any(|c| c["sheet"] == "Summary" && c["cell"] == "A1" && c["value"] == "2000"),
        "expected downstream Summary!A1=2000 in changed: {nv}"
    );
    let affected_sheets = nv["affectedSheets"].as_array().unwrap();
    assert!(
        affected_sheets.iter().any(|s| s["sheet"] == "S1")
            && affected_sheets.iter().any(|s| s["sheet"] == "Summary"),
        "multi-sheet op must report bounds for both S1 and Summary: {nv}"
    );

    // 2. First merge_by_schema adds new sheet "Merged" -> sets addedSheets and mirrorInvalidated=true.
    let merge1 = dispatch_sheet(
        &format!(
            r#"{{
                "sessionAction":"vectorOp","session":"{id}","dryRun":false,
                "op":"merge_by_schema","sourceSheets":["S1","S2"],"targetSheet":"Merged"
            }}"#
        ),
        owner,
    )
    .unwrap();
    let m1: serde_json::Value = serde_json::from_str(&merge1).unwrap();
    assert_eq!(m1["ok"], true);
    assert_eq!(m1["addedSheets"], serde_json::json!(["Merged"]));
    assert_eq!(m1["mirrorInvalidated"], true);

    // 3. Second merge_by_schema overwriting existing "Merged" (with fewer rows, S1 only)
    // must deduplicate deltaCells per (sheet, cell) with last-write-wins semantics!
    let merge2 = dispatch_sheet(
        &format!(
            r#"{{
                "sessionAction":"vectorOp","session":"{id}","dryRun":false,
                "op":"merge_by_schema","sourceSheets":["S1"],"targetSheet":"Merged"
            }}"#
        ),
        owner,
    )
    .unwrap();
    let m2: serde_json::Value = serde_json::from_str(&merge2).unwrap();
    assert_eq!(m2["ok"], true);
    assert_eq!(m2["addedSheets"], serde_json::json!([]));
    let deltas = m2["deltaCells"].as_array().unwrap();
    let mut seen_coords = std::collections::HashSet::new();
    for entry in deltas {
        let key = format!(
            "{}!{}",
            entry["sheet"].as_str().unwrap(),
            entry["cell"].as_str().unwrap()
        );
        assert!(
            seen_coords.insert(key.clone()),
            "duplicate deltaCells entry emitted for {key}: {m2}"
        );
    }
    let a1 = deltas.iter().find(|d| d["cell"] == "A1").unwrap();
    assert_eq!(a1["raw"], "이름");
    assert_eq!(a1["value"], "이름");
    let a3 = deltas.iter().find(|d| d["cell"] == "A3").unwrap();
    assert_eq!(a3["raw"], "");
    assert_eq!(a3["value"], "");

    // 4. Summarize respects optional maxBytes (clamped 256..=1536, Fail-Closed on 0 / invalid).
    let sum_small = dispatch_sheet(
        &format!(r#"{{"sessionAction":"summarize","session":"{id}","sheet":"S1","maxBytes":300}}"#),
        owner,
    )
    .unwrap();
    assert!(
        sum_small.len() <= 300,
        "summarize with maxBytes=300 exceeded budget: {} bytes",
        sum_small.len()
    );
    let sv: serde_json::Value = serde_json::from_str(&sum_small).unwrap();
    assert_eq!(sv["ok"], true);

    let sum_clamp_min = dispatch_sheet(
        &format!(r#"{{"sessionAction":"summarize","session":"{id}","sheet":"S1","maxBytes":50}}"#),
        owner,
    )
    .unwrap();
    assert!(
        sum_clamp_min.len() <= 256,
        "clamped min maxBytes=256 exceeded: {} bytes",
        sum_clamp_min.len()
    );

    assert!(matches!(
        dispatch_sheet(
            &format!(
                r#"{{"sessionAction":"summarize","session":"{id}","sheet":"S1","maxBytes":0}}"#
            ),
            owner,
        ),
        Err(ConsorsOfficeError::InvalidArgument(_))
    ));
    assert!(matches!(
        dispatch_sheet(
            &format!(
                r#"{{"sessionAction":"summarize","session":"{id}","sheet":"S1","maxBytes":"bad"}}"#
            ),
            owner,
        ),
        Err(ConsorsOfficeError::InvalidArgument(_))
    ));

    // 5. Atomic live MergeBySchema rollback: OverBudget fails closed WITHOUT leaking targetSheet.
    let mut wb = consorsoffice_formats::sheet_engine::WorkbookEngine::new();
    wb.set_cell("Src", "A1", "H1").unwrap();
    wb.set_cell("Src", "A2", "X".repeat(300)).unwrap();
    let tight_budget = consorsoffice_formats::sheet_engine::Budget {
        max_bytes: 512,
        ..consorsoffice_formats::sheet_engine::Budget::default()
    };
    let mut tight_session =
        consorsoffice_formats::sheet_engine::RecalcSession::with_budget(wb, tight_budget).unwrap();
    let before_sheets = tight_session.sheet_count();
    let merge_err = super::execute_merge_by_schema_for_test(
        &mut tight_session,
        vec!["Src".to_string()],
        "LeakedTarget".to_string(),
    );
    assert!(
        matches!(
            merge_err,
            Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
        ),
        "OverBudget live MergeBySchema must fail closed, got {merge_err:?}"
    );
    assert_eq!(
        tight_session.sheet_count(),
        before_sheets,
        "failed MergeBySchema must not leak an empty targetSheet"
    );
    assert!(tight_session
        .workbook()
        .sheet_index("LeakedTarget")
        .is_none());

    registry().close(&id, owner);
}

#[test]
fn vector_op_compare_column_filter_guard_exclude_refs_and_read_viewport() {
    let owner = "w-live-ux-sheet";
    let open = dispatch_sheet(r#"{"sessionAction":"open","sheets":["Data"]}"#, owner).unwrap();
    let id = serde_json::from_str::<serde_json::Value>(&open).unwrap()["session"]
        .as_str()
        .unwrap()
        .to_string();

    // Populate 1,500 rows (> 1,024 to prove zero 1,024-row truncation!) in column A (numbers with commas) and B (raw values)
    let mut changes = Vec::with_capacity(3_002);
    changes.push(r#"{"sheet":"Data","cell":"A1","value":"금액"}"#.to_string());
    changes.push(r#"{"sheet":"Data","cell":"B1","value":"수량"}"#.to_string());
    for row in 2..=1_501u32 {
        changes.push(format!(
            r#"{{"sheet":"Data","cell":"A{row}","value":"₩{row},000원"}}"#
        ));
        changes.push(format!(
            r#"{{"sheet":"Data","cell":"B{row}","value":"{}"}}"#,
            row % 10
        ));
    }
    let apply_payload = format!(
        r#"{{"sessionAction":"apply","session":"{id}","recalc":false,"changes":[{}]}}"#,
        changes.join(",")
    );
    dispatch_sheet(&apply_payload, owner).unwrap();

    // 1. compareColumn on normalize_column writes all 1,500 normalized rows to column D without touching column A!
    let cmp_norm = dispatch_sheet(
        &format!(
            r#"{{
                "sessionAction":"vectorOp","session":"{id}","dryRun":false,
                "deltaLimit":10,"deltaOffset":1495,
                "op":"sheet.normalize_column","sheet":"Data","range":"A2:A1501",
                "normalizer":"number_clean","compareColumn":"D"
            }}"#
        ),
        owner,
    )
    .unwrap();
    let cn: serde_json::Value = serde_json::from_str(&cmp_norm).unwrap();
    assert_eq!(cn["ok"], true, "{cmp_norm}");
    assert_eq!(cn["deltaTotal"], 1500);
    assert_eq!(cn["deltaCells"].as_array().unwrap().len(), 5);
    assert_eq!(cn["deltaCells"][4]["cell"], "D1501");
    assert_eq!(cn["deltaCells"][4]["raw"], "1501000");
    // sampleDiff must include top rows AND boundary (last) row D1501
    let sample_cells: Vec<&str> = cn["sampleDiff"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|e| e["cell"].as_str())
        .collect();
    assert!(sample_cells.contains(&"D2"), "{sample_cells:?}");
    assert!(sample_cells.contains(&"D1501"), "{sample_cells:?}");

    // 2. readViewport (and readWindow alias) reads bounded rectangle without scanning whole sheet
    let vp_raw = dispatch_sheet(
        &format!(
            r#"{{
                "sessionAction":"readViewport","session":"{id}","sheet":"Data",
                "rowStart":1498,"rowEnd":1500,"colStart":0,"colEnd":3
            }}"#
        ),
        owner,
    )
    .unwrap();
    let vp: serde_json::Value = serde_json::from_str(&vp_raw).unwrap();
    assert_eq!(vp["ok"], true, "{vp_raw}");
    assert_eq!(vp["rowStart"], 1498);
    assert_eq!(vp["rowEnd"], 1500);
    let vp_cells = vp["cells"].as_array().unwrap();
    // Original A1501 untouched, compare column D1501 written
    let a1501 = vp_cells.iter().find(|c| c["cell"] == "A1501").unwrap();
    assert_eq!(a1501["raw"], "₩1501,000원");
    let d1501 = vp_cells.iter().find(|c| c["cell"] == "D1501").unwrap();
    assert_eq!(d1501["raw"], "1501000");

    // readWindow alias works identically
    let rw_raw = dispatch_sheet(
        &format!(
            r#"{{"sessionAction":"readWindow","session":"{id}","sheet":"Data","rowStart":0,"rowEnd":1,"colStart":0,"colEnd":1}}"#
        ),
        owner,
    )
    .unwrap();
    let rw: serde_json::Value = serde_json::from_str(&rw_raw).unwrap();
    assert_eq!(rw["ok"], true, "{rw_raw}");

    // Fail-Closed on readViewport exceeding 4,096 cells or inverted bounds
    assert!(matches!(
        dispatch_sheet(
            &format!(
                r#"{{"sessionAction":"readViewport","session":"{id}","sheet":"Data","rowStart":0,"rowEnd":1000,"colStart":0,"colEnd":10}}"#
            ),
            owner,
        ),
        Err(ConsorsOfficeError::ResourceBudgetExceeded(_))
    ));
    assert!(matches!(
        dispatch_sheet(
            &format!(
                r#"{{"sessionAction":"readViewport","session":"{id}","sheet":"Data","rowStart":10,"rowEnd":5,"colStart":0,"colEnd":1}}"#
            ),
            owner,
        ),
        Err(ConsorsOfficeError::InvalidArgument(_))
    ));

    // 3. Filter guard (visibleRowsOnly + session hiddenRows + explicit hiddenRows) & excludeRefs on apply_range_formula + compareColumn
    dispatch_sheet(
        &format!(
            r#"{{"sessionAction":"hiddenRows","session":"{id}","sheet":"Data","hiddenRows":{{"hidden":[[3,3]],"filtered":[[4,4]]}}}}"#
        ),
        owner,
    )
    .unwrap();

    let guarded = dispatch_sheet(
        &format!(
            r#"{{
                "sessionAction":"vectorOp","session":"{id}","dryRun":false,
                "op":"sheet.apply_range_formula","sheet":"Data","range":"B2:B7",
                "formula":"=D2*B2","compareColumn":"E",
                "visibleRowsOnly":true,"hiddenRows":[6],
                "excludeRefs":["E5","Data!E7"]
            }}"#
        ),
        owner,
    )
    .unwrap();
    let gv: serde_json::Value = serde_json::from_str(&guarded).unwrap();
    assert_eq!(gv["ok"], true, "{guarded}");
    // Rows 2..=7: row 3 (session hidden), row 4 (session filtered), row 6 (explicit hidden), E5 & E7 (excludeRefs) -> ONLY E2 written!
    let written_cells: Vec<&str> = gv["deltaCells"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|c| c["cell"].as_str())
        .collect();
    assert_eq!(written_cells, vec!["E2"], "{guarded}");
    assert_eq!(gv["deltaCells"][0]["value"], "4000");

    // Fail-Closed on invalid compareColumn or invalid excludeRefs
    assert!(matches!(
        dispatch_sheet(
            &format!(
                r#"{{"sessionAction":"vectorOp","session":"{id}","dryRun":true,"op":"normalize_column","sheet":"Data","range":"A2:A5","normalizer":"uppercase","compareColumn":"123"}}"#
            ),
            owner,
        ),
        Err(ConsorsOfficeError::InvalidArgument(_))
    ));
    assert!(matches!(
        dispatch_sheet(
            &format!(
                r#"{{"sessionAction":"vectorOp","session":"{id}","dryRun":true,"op":"apply_range_formula","sheet":"Data","range":"B2:B5","formula":"=1","excludeRefs":["NOT_A_CELL"]}}"#
            ),
            owner,
        ),
        Err(ConsorsOfficeError::InvalidArgument(_))
    ));

    // Session-recorded hidden/filtered rows MUST be skipped by default even when
    // `visibleRowsOnly` and explicit `hiddenRows` are both omitted from the request.
    let implicit_guard = dispatch_sheet(
        &format!(
            r#"{{"sessionAction":"vectorOp","session":"{id}","dryRun":true,"op":"apply_range_formula","sheet":"Data","range":"B2:B5","formula":"=B2*10","compareColumn":"F"}}"#
        ),
        owner,
    )
    .unwrap();
    let igv: serde_json::Value = serde_json::from_str(&implicit_guard).unwrap();
    assert_eq!(igv["ok"], true, "{implicit_guard}");
    assert_eq!(igv["changedCount"], 2, "{implicit_guard}");
    let implicit_cells: Vec<&str> = igv["sampleDiff"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|c| c["cell"].as_str())
        .collect();
    assert_eq!(implicit_cells, vec!["F2", "F5"], "{implicit_guard}");

    // Unsorted/overlapping/adjacent hidden row runs are normalized and binary-searched accurately.
    let merged = normalize_row_runs(vec![(10, 12), (2, 4), (5, 7), (3, 6), (100, 100)]);
    assert_eq!(merged, vec![(2, 7), (10, 12), (100, 100)]);

    registry().close(&id, owner);
}

#[test]
fn r2_unmerge_fill_extended_normalize_trace_precedents_and_detect_anomalies() {
    let owner = "win-r2-sheet-ops";
    let opened = dispatch_sheet(
        r#"{"sessionAction":"open","sheets":["Data","Summary"]}"#,
        owner,
    )
    .unwrap();
    let id = serde_json::from_str::<serde_json::Value>(&opened).unwrap()["session"]
        .as_str()
        .unwrap()
        .to_string();

    // Seed workbook: merged region A2:A4 ("서울"), mixed dates in B2:B5, accounting/KR units in C2:C6,
    // numeric outliers + duplicates + whitespace mismatches, and cross-sheet formula in Summary!B2.
    let _ = dispatch_sheet(
        &format!(
            r#"{{"sessionAction":"apply","session":"{id}","recalc":true,"changes":[
                {{"sheet":"Data","cell":"A1","value":"부서"}},
                {{"sheet":"Data","cell":"B1","value":"일자"}},
                {{"sheet":"Data","cell":"C1","value":"금액"}},
                {{"sheet":"Data","cell":"D1","value":"비고"}},
                {{"sheet":"Data","cell":"A2","value":"서울본부"}},
                {{"sheet":"Data","cell":"B2","value":"24.12.29"}},
                {{"sheet":"Data","cell":"C2","value":"(1,200)"}},
                {{"sheet":"Data","cell":"D2","value":"정상"}},
                {{"sheet":"Data","cell":"B3","value":"12/29/2026"}},
                {{"sheet":"Data","cell":"C3","value":"350천원"}},
                {{"sheet":"Data","cell":"D3","value":"  공백오류  "}},
                {{"sheet":"Data","cell":"B4","value":"45655"}},
                {{"sheet":"Data","cell":"C4","value":"12백만원"}},
                {{"sheet":"Data","cell":"D4","value":"정상"}},
                {{"sheet":"Data","cell":"A5","value":"부산본부"}},
                {{"sheet":"Data","cell":"B5","value":"26-01-05"}},
                {{"sheet":"Data","cell":"C5","value":"1.5억원"}},
                {{"sheet":"Data","cell":"D5","value":"정상"}},
                {{"sheet":"Data","cell":"A6","value":"부산본부"}},
                {{"sheet":"Data","cell":"B6","value":"2026-01-05"}},
                {{"sheet":"Data","cell":"C6","value":"100"}},
                {{"sheet":"Data","cell":"D6","value":"정상"}},
                {{"sheet":"Data","cell":"E2","value":"=C2+100"}},
                {{"sheet":"Summary","cell":"A1","value":"합계"}},
                {{"sheet":"Summary","cell":"B2","value":"=SUM(Data!C2:C5)+Data!E2"}}
            ]}}"#
        ),
        owner,
    )
    .unwrap();

    // Register merged regions on Data
    let _ = dispatch_sheet(
        &format!(
            r#"{{"sessionAction":"merges","session":"{id}","sheet":"Data","merges":["A2:A4"]}}"#
        ),
        owner,
    )
    .unwrap();

    // 1. unmerge_fill dryRun previews filling A3 and A4 without mutating live session
    let uf_dry = dispatch_sheet(
        &format!(
            r#"{{"sessionAction":"vectorOp","session":"{id}","dryRun":true,"op":"sheet.unmerge_fill","sheet":"Data","range":"A1:A10"}}"#
        ),
        owner,
    )
    .unwrap();
    let ufd: serde_json::Value = serde_json::from_str(&uf_dry).unwrap();
    assert_eq!(ufd["ok"], true, "{uf_dry}");
    assert_eq!(ufd["changedCount"], 2, "{uf_dry}");
    assert_eq!(ufd["unmergedRanges"], serde_json::json!(["A2:A4"]));

    // Commit unmerge_fill live -> A3 and A4 filled with "서울본부"
    let uf_live = dispatch_sheet(
        &format!(
            r#"{{"sessionAction":"vectorOp","session":"{id}","dryRun":false,"op":"sheet.unmerge_fill","sheet":"Data","range":"A1:A10"}}"#
        ),
        owner,
    )
    .unwrap();
    let ufl: serde_json::Value = serde_json::from_str(&uf_live).unwrap();
    assert_eq!(ufl["ok"], true, "{uf_live}");
    assert_eq!(ufl["unmergedRanges"], serde_json::json!(["A2:A4"]));

    // 2. Extended normalize_column date_iso (YY.MM.DD, MM/DD/YYYY, serial date 45655, YY-MM-DD)
    let norm_date = dispatch_sheet(
        &format!(
            r#"{{"sessionAction":"vectorOp","session":"{id}","dryRun":false,"op":"normalize_column","sheet":"Data","range":"B2:B5","normalizer":"date_iso"}}"#
        ),
        owner,
    )
    .unwrap();
    let nd: serde_json::Value = serde_json::from_str(&norm_date).unwrap();
    assert_eq!(nd["ok"], true, "{norm_date}");
    assert_eq!(
        nd["coercionWarnings"].as_array().unwrap().len(),
        0,
        "{norm_date}"
    );

    // 3. Extended normalize_column number_clean ((1,200), 천원, 백만원, 억원)
    let norm_num = dispatch_sheet(
        &format!(
            r#"{{"sessionAction":"vectorOp","session":"{id}","dryRun":false,"op":"normalize_column","sheet":"Data","range":"C2:C5","normalizer":"number_clean"}}"#
        ),
        owner,
    )
    .unwrap();
    let nn: serde_json::Value = serde_json::from_str(&norm_num).unwrap();
    assert_eq!(nn["ok"], true, "{norm_num}");
    assert_eq!(
        nn["coercionWarnings"].as_array().unwrap().len(),
        0,
        "{norm_num}"
    );

    {
        let handle = registry().checkout(&id, owner, Instant::now()).unwrap();
        let session = handle.lock().unwrap();
        let idx = session.workbook().sheet_index("Data").unwrap();
        let sh = session.sheet_at(idx).unwrap();
        assert_eq!(sh.get_raw_cell("A3"), Some("서울본부"));
        assert_eq!(sh.get_raw_cell("A4"), Some("서울본부"));
        assert_eq!(sh.get_raw_cell("B2"), Some("2024-12-29"));
        assert_eq!(sh.get_raw_cell("B3"), Some("2026-12-29"));
        assert_eq!(sh.get_raw_cell("B4"), Some("2024-12-29"));
        assert_eq!(sh.get_raw_cell("B5"), Some("2026-01-05"));
        assert_eq!(sh.get_raw_cell("C2"), Some("-1200"));
        assert_eq!(sh.get_raw_cell("C3"), Some("350000"));
        assert_eq!(sh.get_raw_cell("C4"), Some("12000000"));
        assert_eq!(sh.get_raw_cell("C5"), Some("150000000"));
    }

    // 4. tracePrecedents on Summary!B2 (cross-sheet precedents) and Data!C2 (cross-sheet & same-sheet dependents)
    let trace_sum = dispatch_sheet(
        &format!(
            r#"{{"sessionAction":"tracePrecedents","session":"{id}","sheet":"Summary","cell":"B2","maxDepth":2}}"#
        ),
        owner,
    )
    .unwrap();
    let ts: serde_json::Value = serde_json::from_str(&trace_sum).unwrap();
    assert_eq!(ts["ok"], true, "{trace_sum}");
    assert!(
        ts["crossSheetRefs"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v.as_str().unwrap_or("").contains("Data!")),
        "expected Data! cross-sheet ref: {trace_sum}"
    );
    let trace_c2 = dispatch_sheet(
        &format!(
            r#"{{"sessionAction":"tracePrecedents","session":"{id}","sheet":"Data","cell":"C2","maxDepth":2}}"#
        ),
        owner,
    )
    .unwrap();
    let tc: serde_json::Value = serde_json::from_str(&trace_c2).unwrap();
    assert_eq!(tc["ok"], true, "{trace_c2}");
    let deps = tc["dependents"].as_array().unwrap();
    assert!(
        deps.iter()
            .any(|d| d["sheet"] == "Data" && d["cell"] == "E2"),
        "expected same-sheet dependent Data!E2: {trace_c2}"
    );
    assert!(
        deps.iter()
            .any(|d| d["sheet"] == "Summary" && d["cell"] == "B2"),
        "expected cross-sheet dependent Summary!B2: {trace_c2}"
    );

    // 5. detectAnomalies on Data!A1:D6 (duplicate key "부산본부", whitespace mismatch D3, numeric outlier C5=150000000)
    let anom = dispatch_sheet(
        &format!(
            r#"{{"sessionAction":"detectAnomalies","session":"{id}","sheet":"Data","range":"A1:D6","keyColumn":"A","method":"all"}}"#
        ),
        owner,
    )
    .unwrap();
    let av: serde_json::Value = serde_json::from_str(&anom).unwrap();
    assert_eq!(av["ok"], true, "{anom}");
    assert!(
        !av["duplicates"].as_array().unwrap().is_empty(),
        "expected duplicate key 부산본부: {anom}"
    );
    assert!(
        av["formatMismatches"]
            .as_array()
            .unwrap()
            .iter()
            .any(|m| m["cell"] == "D3"),
        "expected whitespace mismatch at D3: {anom}"
    );
    assert!(
        av["outliers"]
            .as_array()
            .unwrap()
            .iter()
            .any(|o| o["cell"] == "C5"),
        "expected numeric outlier at C5: {anom}"
    );

    registry().close(&id, owner);
}
