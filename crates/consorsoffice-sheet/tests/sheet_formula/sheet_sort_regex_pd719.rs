//! Contract coverage for PD-719: allocation-free text sort keys and the bounded compiled-regex
//! cache keep the `SORT`/`SORTBY` and `REGEXTEST`/`REGEXEXTRACT`/`REGEXREPLACE` results unchanged.
#![allow(clippy::unwrap_used, reason = "integration tests assert via unwrap")]

use crate::dynamic_support;
use consorsoffice_sheet::{EvaluatedCellValue, SheetEngine};
use dynamic_support::new_empty_model;

fn formula_text(engine: &SheetEngine, formula: &str) -> String {
    engine.evaluate_formula_str(formula).to_display_string()
}

#[test]
fn sort_and_sortby_keep_case_fold_and_raw_tie_break_order() {
    let mut model = new_empty_model();
    let values = ["b", "A", "a", "B", "APPLE", "apple", "Apple", "Ä", "ä"];
    for (index, value) in values.iter().enumerate() {
        model._set(&format!("A{}", index + 1), value);
    }
    model._set("C1", "=SORT(A1:A9)");
    model._set("D1", "=SORT(A1:A9, 1, -1)");
    for (row, value) in ["b", "B", "a", "A"].iter().enumerate() {
        model._set(&format!("F{}", row + 1), value);
        model._set(&format!("G{}", row + 1), &format!("{}", row + 1));
    }
    model._set("I1", "=SORTBY(G1:G4, F1:F4, 1)");
    model._set("J1", "=SORTBY(G1:G4, F1:F4, -1)");
    model.evaluate();

    let ascending = ["C1", "C2", "C3", "C4", "C5", "C6", "C7", "C8", "C9"];
    assert_eq!(
        ascending.map(|cell| model._get_text(cell)),
        ["A", "a", "APPLE", "Apple", "apple", "B", "b", "Ä", "ä"]
    );
    let descending = ["D1", "D2", "D3", "D4", "D5", "D6", "D7", "D8", "D9"];
    assert_eq!(
        descending.map(|cell| model._get_text(cell)),
        ["ä", "Ä", "b", "B", "apple", "Apple", "APPLE", "a", "A"]
    );
    assert_eq!(
        ["I1", "I2", "I3", "I4"].map(|cell| model._get_text(cell)),
        ["4", "3", "2", "1"]
    );
    assert_eq!(
        ["J1", "J2", "J3", "J4"].map(|cell| model._get_text(cell)),
        ["1", "2", "3", "4"]
    );
}

#[test]
fn regex_cache_preserves_case_modes_and_error_values() {
    let engine = SheetEngine::new("S");
    assert_eq!(
        engine.evaluate_formula_str("=REGEXTEST(\"Hello\",\"hello\")"),
        EvaluatedCellValue::Boolean(false)
    );
    assert_eq!(
        engine.evaluate_formula_str("=REGEXTEST(\"Hello\",\"hello\",1)"),
        EvaluatedCellValue::Boolean(true)
    );
    assert_eq!(
        engine.evaluate_formula_str("=REGEXTEST(\"Hello\",\"hello\")"),
        EvaluatedCellValue::Boolean(false)
    );
    assert_eq!(
        formula_text(&engine, "=REGEXEXTRACT(\"Hello hello\",\"hello\")"),
        "hello"
    );
    assert_eq!(
        formula_text(&engine, "=REGEXEXTRACT(\"Hello hello\",\"hello\",0,1)"),
        "Hello"
    );
    assert_eq!(
        formula_text(&engine, "=REGEXREPLACE(\"a1b2\",\"[0-9]\",\"#\")"),
        "a#b#"
    );
    for formula in [
        "=REGEXTEST(\"text\",\"[\")",
        "=REGEXEXTRACT(\"text\",\"[\")",
        "=REGEXREPLACE(\"text\",\"[\",\"x\")",
    ] {
        assert_eq!(formula_text(&engine, formula), "#VALUE!", "{formula}");
        assert_eq!(formula_text(&engine, formula), "#VALUE!", "{formula}");
    }
    assert_eq!(
        engine.evaluate_formula_str("=REGEXTEST(\"abc\",\"^[a-z]+$\")"),
        EvaluatedCellValue::Boolean(true)
    );
}

#[test]
fn regex_cache_reuses_patterns_across_cells_within_one_calculation() {
    let mut model = new_empty_model();
    for row in 1..=64 {
        model._set(&format!("A{row}"), &format!("Item{row}"));
        model._set(
            &format!("B{row}"),
            &format!("=REGEXTEST(A{row},\"^Item[0-9]+$\")"),
        );
    }
    model._set("C1", "=REGEXTEST(\"ITEM1\",\"^item[0-9]+$\")");
    model._set("C2", "=REGEXTEST(\"ITEM1\",\"^item[0-9]+$\",1)");
    model.evaluate();
    for row in 1..=64 {
        assert_eq!(model._get_text(&format!("B{row}")), "TRUE");
    }
    assert_eq!(model._get_text("C1"), "FALSE");
    assert_eq!(model._get_text("C2"), "TRUE");
}

#[test]
fn regex_cache_stays_correct_past_its_entry_limit() {
    let engine = SheetEngine::new("S");
    for repetitions in 1..=80 {
        let formula = format!("=REGEXTEST(\"a\",\"^a{{{repetitions}}}$\")");
        let expected = repetitions == 1;
        assert_eq!(
            engine.evaluate_formula_str(&formula),
            EvaluatedCellValue::Boolean(expected),
            "{formula}"
        );
    }
    assert_eq!(
        engine.evaluate_formula_str("=REGEXTEST(\"a\",\"^a{1}$\")"),
        EvaluatedCellValue::Boolean(true)
    );
}
