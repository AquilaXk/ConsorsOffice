//! The totals row of a table in SpreadsheetML (PD-232): the `totalsRowFunction`, `totalsRowLabel` and
//! `totalsRowFormula` of a `tableColumn` (ECMA-376 18.5.1.3, 18.18.80 `ST_TotalsRowFunction`).

use std::fmt::Write;

use crate::sheet_styling::sheet_table::MAX_TABLE_TEXT_CHARS;
use crate::sheet_styling::to_file_formula;
use crate::XmlSanitizer;

pub(crate) const MAX_TOTALS_FORMULA_CHARS: usize = 8_192;

const FUNCTIONS: [(u32, &str); 8] = [
    (101, "average"),
    (102, "countNums"),
    (103, "count"),
    (104, "max"),
    (105, "min"),
    (107, "stdDev"),
    (109, "sum"),
    (110, "var"),
];

#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct ColumnTotals {
    function: Option<&'static str>,
    label: Option<String>,
    formula: Option<String>,
}

fn quoted(column: &str) -> String {
    let mut out = String::with_capacity(column.len());
    for c in column.chars() {
        if matches!(c, '\'' | '[' | ']' | '#') {
            out.push('\'');
        }
        out.push(c);
    }
    out
}

fn names_column(arg: &str, table: &str, column: &str) -> bool {
    let (t, c) = (table.to_lowercase(), quoted(column).to_lowercase());
    let arg = arg.trim().to_lowercase();
    [
        format!("{t}[{c}]"),
        format!("{t}[[{c}]]"),
        format!("[{c}]"),
        format!("[[{c}]]"),
        format!("{t}[[#data],[{c}]]"),
        format!("[[#data],[{c}]]"),
    ]
    .contains(&arg)
}

fn subtotal_function(body: &str, table: &str, column: &str) -> Option<&'static str> {
    let body = body.trim();
    let head = body.get(..9)?;
    if !head.eq_ignore_ascii_case("SUBTOTAL(") || !body.ends_with(')') {
        return None;
    }
    let (code, arg) = body[9..body.len() - 1].split_once(',')?;
    let code: u32 = code.trim().parse().ok()?;
    let function = FUNCTIONS.iter().find(|(n, _)| *n == code)?.1;
    names_column(arg, table, column).then_some(function)
}

pub(crate) fn column_totals(raw: Option<&str>, table: &str, column: &str) -> ColumnTotals {
    let Some(raw) = raw.filter(|r| !r.is_empty()) else {
        return ColumnTotals::default();
    };
    if let Some(body) = raw.strip_prefix('=') {
        if let Some(function) = subtotal_function(body, table, column) {
            return ColumnTotals {
                function: Some(function),
                ..ColumnTotals::default()
            };
        }
        if body.trim().is_empty() {
            return ColumnTotals::default();
        }
        let formula = to_file_formula(body.trim());
        return if formula.chars().count() <= MAX_TOTALS_FORMULA_CHARS {
            ColumnTotals {
                function: Some("custom"),
                formula: Some(formula),
                ..ColumnTotals::default()
            }
        } else {
            ColumnTotals::default()
        };
    }
    ColumnTotals {
        label: (raw.chars().count() <= MAX_TABLE_TEXT_CHARS).then(|| raw.to_string()),
        ..ColumnTotals::default()
    }
}

pub(crate) fn write_attributes(out: &mut String, totals: &ColumnTotals) {
    if let Some(function) = totals.function {
        let _ = write!(out, " totalsRowFunction=\"{function}\"");
    }
    if let Some(label) = &totals.label {
        let _ = write!(out, " totalsRowLabel=\"{}\"", XmlSanitizer::escape(label));
    }
}

pub(crate) fn formula_child(totals: &ColumnTotals) -> Option<String> {
    totals.formula.as_ref().map(|f| {
        format!(
            "<totalsRowFormula>{}</totalsRowFormula>",
            XmlSanitizer::escape(f)
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn of(raw: &str) -> ColumnTotals {
        column_totals(Some(raw), "Sales", "Q1 total")
    }

    #[test]
    fn every_function_of_the_list_is_read_from_its_subtotal() {
        for (code, function) in FUNCTIONS {
            let totals = of(&format!("=SUBTOTAL({code},Sales[Q1 total])"));
            assert_eq!(totals.function, Some(function), "{code}");
            assert!(totals.formula.is_none() && totals.label.is_none());
        }
    }

    #[test]
    fn the_columns_own_forms_of_the_reference_count() {
        for arg in [
            "Sales[Q1 total]",
            "sales[[Q1 TOTAL]]",
            "[Q1 total]",
            "[[Q1 total]]",
            "Sales[[#Data],[Q1 total]]",
        ] {
            assert_eq!(
                of(&format!("=subtotal( 109 , {arg} )")).function,
                Some("sum"),
                "{arg}"
            );
        }
    }

    #[test]
    fn a_column_with_brackets_is_quoted_in_the_reference() {
        let totals = column_totals(Some("=SUBTOTAL(109,T[[a'[b'#]])"), "T", "a[b#");
        assert_eq!(totals.function, Some("sum"));
    }

    #[test]
    fn another_formula_is_custom_and_keeps_its_text() {
        for raw in [
            "=SUM(Sales[Q1 total])",
            "=SUBTOTAL(9,Sales[Q1 total])",
            "=SUBTOTAL(106,Sales[Q1 total])",
            "=SUBTOTAL(109,Sales[Other])",
            "=SUBTOTAL(109,Sales[Q1 total],1)",
        ] {
            let totals = of(raw);
            assert_eq!(totals.function, Some("custom"), "{raw}");
            assert_eq!(totals.formula.as_deref(), Some(&raw[1..]));
        }
    }

    #[test]
    fn a_custom_formula_is_written_as_the_file_spells_it_and_an_empty_one_is_no_function() {
        for (raw, written) in [
            ("=XLOOKUP(1,A1:A3,B1:B3)", "_xlfn.XLOOKUP(1,A1:A3,B1:B3)"),
            ("=LET(x,1,x+1)", "_xlfn.LET(_xlpm.x,1,_xlpm.x+1)"),
            (
                "=STDEV.S(Sales[Q1 total])",
                "_xlfn.STDEV.S(Sales[Q1 total])",
            ),
            ("=SUM(A1:A3)", "SUM(A1:A3)"),
        ] {
            let totals = of(raw);
            assert_eq!(totals.function, Some("custom"), "{raw}");
            assert_eq!(totals.formula.as_deref(), Some(written), "{raw}");
        }
        for raw in ["=", "=  ", "= "] {
            assert_eq!(of(raw), ColumnTotals::default(), "{raw:?}");
        }
    }

    #[test]
    fn a_text_is_the_label_and_an_empty_cell_says_nothing() {
        assert_eq!(of("요약").label.as_deref(), Some("요약"));
        assert_eq!(column_totals(None, "Sales", "Q1"), ColumnTotals::default());
        assert_eq!(
            column_totals(Some(""), "Sales", "Q1"),
            ColumnTotals::default()
        );
    }

    #[test]
    fn a_formula_or_label_over_its_limit_is_not_written() {
        let huge = format!("=SUM({})", "A1,".repeat(MAX_TOTALS_FORMULA_CHARS));
        assert_eq!(of(&huge), ColumnTotals::default());
        let long = "x".repeat(MAX_TABLE_TEXT_CHARS + 1);
        assert_eq!(of(&long), ColumnTotals::default());
    }

    #[test]
    fn the_attributes_and_the_child_are_escaped() {
        let totals = of("=A1<\"&\">B1");
        let mut out = String::new();
        write_attributes(&mut out, &totals);
        assert_eq!(out, " totalsRowFunction=\"custom\"");
        let child = formula_child(&totals).unwrap();
        assert!(child.contains("&lt;") && child.contains("&amp;") && !child.contains("<\""));
        let label = of("a\"<b");
        let mut out = String::new();
        write_attributes(&mut out, &label);
        assert!(out.contains("totalsRowLabel=\"a&quot;&lt;b\""), "{out}");
    }
}
