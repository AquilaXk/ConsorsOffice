//! Step 5 IPC integration tests covering:
//! - Track P-A Rust parity: `sheet.unmerge_fill` formula relative-row shifting & `normalize_number_clean`
//! - `sessionAction: "ossEvaluate"` (OSS formula engine evaluation + O(viewport) virtual grid windowing)
//! - `sessionAction: "ossAudit"` (10-XLSX chart/pivot loss warning & Fail-Closed xlsx-09)

use std::fs;
use std::path::{Path, PathBuf};

use consorsoffice_app::ConsorsOfficeIpcRouter;
use consorsoffice_formats::base64_codec;

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("crates dir")
        .parent()
        .expect("repo root")
        .to_path_buf()
}

fn call_sheet(payload: &str) -> Result<String, consorsoffice_formats::ConsorsOfficeError> {
    ConsorsOfficeIpcRouter::dispatch("evaluate_sheet", payload)
}

#[test]
fn track_pa_rust_unmerge_fill_shifts_formula_rows_and_normalize_number_clean_handles_krw_units() {
    let opened = call_sheet(r#"{"sessionAction":"open","sheets":["Sheet1","Sheet2"]}"#).unwrap();
    let sid = serde_json::from_str::<serde_json::Value>(&opened).unwrap()["session"]
        .as_str()
        .unwrap()
        .to_string();

    // Seed 2D merge A2:B4 with formula anchor =D2*$E$1+LOG10(F2)+Sheet2!B2, plus Korean currency/unit cells.
    call_sheet(&format!(
        r#"{{"sessionAction":"apply","session":"{sid}","recalc":true,"changes":[
            {{"sheet":"Sheet1","cell":"E1","value":"10"}},
            {{"sheet":"Sheet1","cell":"D2","value":"2"}},
            {{"sheet":"Sheet1","cell":"D3","value":"3"}},
            {{"sheet":"Sheet1","cell":"D4","value":"4"}},
            {{"sheet":"Sheet1","cell":"F2","value":"100"}},
            {{"sheet":"Sheet1","cell":"F3","value":"1000"}},
            {{"sheet":"Sheet1","cell":"F4","value":"10000"}},
            {{"sheet":"Sheet2","cell":"B2","value":"1"}},
            {{"sheet":"Sheet2","cell":"B3","value":"2"}},
            {{"sheet":"Sheet2","cell":"B4","value":"3"}},
            {{"sheet":"Sheet1","cell":"A2","value":"=D2*$E$1+LOG10(F2)+Sheet2!B2"}},
            {{"sheet":"Sheet1","cell":"C1","value":"₩(1,200)"}},
            {{"sheet":"Sheet1","cell":"C2","value":"12.5천"}},
            {{"sheet":"Sheet1","cell":"C3","value":"₩(12.5)천"}},
            {{"sheet":"Sheet1","cell":"C4","value":"▲₩50천"}},
            {{"sheet":"Sheet1","cell":"C5","value":"12.5%"}},
            {{"sheet":"Sheet1","cell":"C6","value":"₩()"}},
            {{"sheet":"Sheet1","cell":"C7","value":"천"}}
        ]}}"#
    ))
    .unwrap();

    call_sheet(&format!(
        r#"{{"sessionAction":"merges","session":"{sid}","sheet":"Sheet1","merges":["A2:B4"]}}"#
    ))
    .unwrap();

    // 1. unmerge_fill shifts relative rows on A2:B4
    let uf_resp = call_sheet(&format!(
        r#"{{"sessionAction":"vectorOp","session":"{sid}","dryRun":false,"op":"sheet.unmerge_fill","sheet":"Sheet1","range":"A2:B4"}}"#
    ))
    .unwrap();
    let uf_json: serde_json::Value = serde_json::from_str(&uf_resp).unwrap();
    assert_eq!(uf_json["ok"], true, "{uf_resp}");
    assert_eq!(uf_json["changedCount"], 5, "{uf_resp}");

    // Read viewport A2:B4 and verify shifted formulas + evaluated numbers!
    let vp_resp = call_sheet(&format!(
        r#"{{"sessionAction":"readViewport","session":"{sid}","sheet":"Sheet1","rowStart":1,"rowEnd":3,"colStart":0,"colEnd":1}}"#
    ))
    .unwrap();
    let vp_json: serde_json::Value = serde_json::from_str(&vp_resp).unwrap();
    let cells = vp_json["cells"].as_array().unwrap();
    let find_cell = |a1: &str| {
        cells
            .iter()
            .find(|c| c["cell"].as_str() == Some(a1))
            .unwrap_or_else(|| panic!("missing {a1} in {vp_resp}"))
    };
    assert_eq!(
        find_cell("B2")["raw"].as_str(),
        Some("=D2*$E$1+LOG10(F2)+Sheet2!B2")
    );
    assert_eq!(find_cell("B2")["value"].as_str(), Some("23"));
    assert_eq!(
        find_cell("A3")["raw"].as_str(),
        Some("=D3*$E$1+LOG10(F3)+Sheet2!B3")
    );
    assert_eq!(find_cell("A3")["value"].as_str(), Some("35"));
    assert_eq!(
        find_cell("B4")["raw"].as_str(),
        Some("=D4*$E$1+LOG10(F4)+Sheet2!B4")
    );
    assert_eq!(find_cell("B4")["value"].as_str(), Some("47"));

    // 2. normalize_column number_clean with targetUnit: "thousand"
    let norm_resp = call_sheet(&format!(
        r#"{{"sessionAction":"vectorOp","session":"{sid}","dryRun":false,"op":"normalize_column","sheet":"Sheet1","range":"C1:C7","normalizer":"number_clean","targetUnit":"thousand"}}"#
    ))
    .unwrap();
    let norm_json: serde_json::Value = serde_json::from_str(&norm_resp).unwrap();
    assert_eq!(norm_json["ok"], true, "{norm_resp}");
    assert_eq!(
        norm_json["coercionWarnings"].as_array().unwrap().len(),
        2,
        "₩() and 천 must fail-closed with 2 coercion warnings: {norm_resp}"
    );

    let c_vp = call_sheet(&format!(
        r#"{{"sessionAction":"readViewport","session":"{sid}","sheet":"Sheet1","rowStart":0,"rowEnd":6,"colStart":2,"colEnd":2}}"#
    ))
    .unwrap();
    let c_json: serde_json::Value = serde_json::from_str(&c_vp).unwrap();
    let c_cells = c_json["cells"].as_array().unwrap();
    let get_c = |a1: &str| {
        c_cells
            .iter()
            .find(|c| c["cell"].as_str() == Some(a1))
            .unwrap()["raw"]
            .as_str()
            .unwrap()
            .to_string()
    };
    assert_eq!(get_c("C1"), "-1.2");
    assert_eq!(get_c("C2"), "12.5");
    assert_eq!(get_c("C3"), "-12.5");
    assert_eq!(get_c("C4"), "-50");
    assert_eq!(get_c("C5"), "0.125");
    assert_eq!(get_c("C6"), "₩()");
    assert_eq!(get_c("C7"), "천");

    let _ = call_sheet(&format!(r#"{{"sessionAction":"close","session":"{sid}"}}"#));
}

#[test]
fn oss_evaluate_and_oss_audit_ipc_wire_ironcalc_virtual_grid_and_loss_warnings() {
    // 1. ossEvaluate with Korean sheet references and virtual viewport
    let eval_resp = call_sheet(
        r#"{
            "sessionAction":"ossEvaluate",
            "sheets":["매출","요약"],
            "sheet":"요약",
            "rowStart":0,"rowEnd":5,"colStart":0,"colEnd":3,
            "cells":[
                {"sheet":"매출","cell":"A1","value":"100"},
                {"sheet":"매출","cell":"A2","value":"250"},
                {"sheet":"요약","cell":"A1","value":"=SUM('매출'!A1:A2)"},
                {"sheet":"요약","cell":"B1","value":"=IF(A1>=300,\"달성\",\"미달\")"}
            ]
        }"#,
    )
    .expect("ossEvaluate succeeds");
    let eval_json: serde_json::Value = serde_json::from_str(&eval_resp).unwrap();
    assert_eq!(eval_json["ok"], true);
    assert_eq!(eval_json["backend"], "oss_formula_engine");
    let vp_cells = eval_json["viewport"]["cells"].as_array().unwrap();
    assert_eq!(vp_cells[0]["a1"], "A1");
    assert_eq!(vp_cells[0]["display"], "350");
    assert_eq!(vp_cells[1]["a1"], "B1");
    assert_eq!(vp_cells[1]["display"], "달성");

    // 2. ossAudit on xlsx-08 (chart loss warning)
    let chart_bytes =
        fs::read(repo_root().join("fixtures/real-corpus/xlsx/xlsx-030.xlsx")).unwrap();
    let chart_b64 = base64_codec::encode(&chart_bytes);
    let audit_resp = call_sheet(&format!(
        r#"{{"sessionAction":"ossAudit","payloadBase64":"{chart_b64}","rowStart":0,"rowEnd":10,"colStart":0,"colEnd":5}}"#
    ))
    .expect("ossAudit succeeds on xlsx-08");
    let audit_json: serde_json::Value = serde_json::from_str(&audit_resp).unwrap();
    assert_eq!(audit_json["ok"], true);
    assert_eq!(audit_json["lossReport"]["charts_count"], 4);
    assert!(!audit_json["lossReport"]["warnings"]
        .as_array()
        .unwrap()
        .is_empty());

    // 3. ossAudit fails closed on xlsx-09 (corrupt pivot package)
    let bad_bytes = fs::read(repo_root().join("fixtures/real-corpus/xlsx/xlsx-047.xlsx")).unwrap();
    let bad_b64 = base64_codec::encode(&bad_bytes);
    let err = call_sheet(&format!(
        r#"{{"sessionAction":"ossAudit","payloadBase64":"{bad_b64}"}}"#
    ))
    .expect_err("xlsx-09 must fail-closed via ossAudit");
    assert!(matches!(
        err,
        consorsoffice_formats::ConsorsOfficeError::CorruptedContainer(_)
    ));
}
