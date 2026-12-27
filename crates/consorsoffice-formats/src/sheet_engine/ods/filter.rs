//! The conditions of an auto filter in ODS: the `table:filter` element of a database range
//! (OASIS ODF 1.3 9.5.2 `table:filter`, 9.5.3 `table:filter-and`, 9.5.4 `table:filter-or`, 9.5.5
//! `table:filter-condition`, 9.5.6 `table:filter-set-item`, 19.688 `table:operator`).

use crate::sheet_filter::{
    CustomCondition, CustomOp, FilterColumn, FilterCriteria, MAX_FILTER_COLUMNS,
    MAX_FILTER_TEXT_CHARS, MAX_FILTER_VALUES, MAX_TOP_ITEMS, MAX_TOP_PERCENT,
};
use crate::xml_stream::{Attrs, XmlEvent, XmlReader};
use crate::{CellBox, XmlSanitizer};
use std::fmt::Write;

const MAX_NODES: usize = 100_000;
const MAX_DEPTH: usize = 8;

fn literal_of(pattern: &str) -> Option<String> {
    let mut out = String::with_capacity(pattern.len());
    let mut chars = pattern.chars();
    while let Some(c) = chars.next() {
        match c {
            '*' | '?' => return None,
            '~' => out.push(chars.next().unwrap_or('~')),
            c => out.push(c),
        }
    }
    Some(out)
}

fn escape_pattern(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        if matches!(c, '*' | '?' | '~') {
            out.push('~');
        }
        out.push(c);
    }
    out
}

const REGEX_META: &str = "\\.+*?()|[]{}^$";

fn pattern_to_regex(pattern: &str) -> String {
    let mut out = String::from("^");
    let mut chars = pattern.chars();
    while let Some(c) = chars.next() {
        match c {
            '*' => out.push_str(".*"),
            '?' => out.push('.'),
            c => {
                let lit = if c == '~' {
                    chars.next().unwrap_or('~')
                } else {
                    c
                };
                if REGEX_META.contains(lit) {
                    out.push('\\');
                }
                out.push(lit);
            }
        }
    }
    out.push('$');
    out
}

fn regex_to_pattern(regex: &str) -> Option<String> {
    let body = regex.strip_prefix('^').unwrap_or(regex);
    let body = match body.strip_suffix('$') {
        Some(rest) if !rest.ends_with('\\') => rest,
        _ => body,
    };
    let mut out = String::new();
    let mut chars = body.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '.' if chars.peek() == Some(&'*') => {
                chars.next();
                out.push('*');
            }
            '.' => out.push('?'),
            '\\' => {
                let lit = chars.next()?;
                out.push_str(&escape_pattern(&lit.to_string()));
            }
            c if REGEX_META.contains(c) => return None,
            c => out.push_str(&escape_pattern(&c.to_string())),
        }
    }
    Some(out)
}

struct Cond {
    operator: &'static str,
    value: String,
    number: bool,
}

fn text_cond(operator: &'static str, value: impl Into<String>) -> Cond {
    Cond {
        operator,
        value: value.into(),
        number: false,
    }
}

fn pattern_cond(pattern: &str, not: bool) -> Cond {
    let pick = |plain: &'static str, negated: &'static str| if not { negated } else { plain };
    if pattern.is_empty() || (not && pattern == " ") {
        return text_cond(pick("empty", "!empty"), "");
    }
    if let Some(inner) = pattern
        .strip_prefix('*')
        .and_then(|p| p.strip_suffix('*'))
        .filter(|_| pattern.len() >= 2)
    {
        if let Some(lit) = literal_of(inner) {
            return text_cond(pick("contains", "!contains"), lit);
        }
    }
    if let Some(lit) = pattern.strip_suffix('*').and_then(literal_of) {
        return text_cond(pick("begins", "!begins"), lit);
    }
    if let Some(lit) = pattern.strip_prefix('*').and_then(literal_of) {
        return text_cond(pick("ends", "!ends"), lit);
    }
    match literal_of(pattern) {
        Some(lit) => text_cond(pick("=", "!="), lit),
        None => text_cond(pick("match", "!match"), pattern_to_regex(pattern)),
    }
}

fn condition_of(c: &CustomCondition) -> Cond {
    let number = |operator: &'static str| Cond {
        operator,
        value: c.text.clone(),
        number: true,
    };
    match c.op {
        None => pattern_cond(&c.text, false),
        Some(CustomOp::Equal) => number("="),
        Some(CustomOp::NotEqual) if crate::sheet_filter::plain_number(&c.text) => number("!="),
        Some(CustomOp::NotEqual) => pattern_cond(&c.text, true),
        Some(CustomOp::GreaterThan) => number(">"),
        Some(CustomOp::GreaterThanOrEqual) => number(">="),
        Some(CustomOp::LessThan) => number("<"),
        Some(CustomOp::LessThanOrEqual) => number("<="),
    }
}

fn push_condition(out: &mut String, field: u32, cond: &Cond) {
    let _ = write!(
        out,
        "<table:filter-condition table:field-number=\"{field}\" table:value=\"{}\" table:operator=\"{}\" table:case-sensitive=\"false\" table:data-type=\"{}\"/>",
        XmlSanitizer::escape(&cond.value),
        XmlSanitizer::escape(cond.operator),
        if cond.number { "number" } else { "text" }
    );
}

fn column_xml(field: u32, criteria: &FilterCriteria) -> Option<String> {
    let mut out = String::new();
    match criteria {
        FilterCriteria::Values { blank, values, .. } => {
            if values.is_empty() && !blank {
                return None;
            }
            let _ = write!(
                out,
                "<table:filter-condition table:field-number=\"{field}\" table:value=\"\" table:operator=\"=\" table:case-sensitive=\"false\" table:data-type=\"text\">"
            );
            if *blank {
                out.push_str("<table:filter-set-item table:value=\"\"/>");
            }
            for value in values {
                let _ = write!(
                    out,
                    "<table:filter-set-item table:value=\"{}\"/>",
                    XmlSanitizer::escape(value)
                );
            }
            out.push_str("</table:filter-condition>");
        }
        FilterCriteria::Custom { and, first, second } => match second {
            None => push_condition(&mut out, field, &condition_of(first)),
            Some(second) => {
                if !*and {
                    out.push_str("<table:filter-or>");
                }
                push_condition(&mut out, field, &condition_of(first));
                push_condition(&mut out, field, &condition_of(second));
                if !*and {
                    out.push_str("</table:filter-or>");
                }
            }
        },
        FilterCriteria::Top {
            bottom,
            percent,
            count,
        } => {
            let operator = match (bottom, percent) {
                (false, false) => "top values",
                (false, true) => "top percent",
                (true, false) => "bottom values",
                (true, true) => "bottom percent",
            };
            let cond = Cond {
                operator,
                value: count.to_string(),
                number: true,
            };
            push_condition(&mut out, field, &cond);
        }
        FilterCriteria::Average { .. }
        | FilterCriteria::DynamicDate(_)
        | FilterCriteria::Color { .. } => return None,
    }
    Some(out)
}

pub(crate) fn filter_xml(range: &CellBox, columns: &[FilterColumn]) -> String {
    let parts: Vec<String> = columns
        .iter()
        .filter_map(|c| column_xml(c.col - range.col0, &c.criteria))
        .collect();
    if parts.is_empty() {
        return String::new();
    }
    format!(
        "<table:filter table:display-duplicates=\"true\"><table:filter-and>{}</table:filter-and></table:filter>",
        parts.concat()
    )
}

enum Node {
    Cond {
        field: u32,
        value: String,
        operator: String,
        number: bool,
        items: Vec<String>,
    },
    And(Vec<Node>),
    Or(Vec<Node>),
}

fn condition_node(attrs: &Attrs<'_>) -> Option<Node> {
    Some(Node::Cond {
        field: attrs.get("table:field-number")?.trim().parse().ok()?,
        value: attrs
            .get("table:value")
            .map(|v| v.into_owned())
            .unwrap_or_default(),
        operator: attrs.get("table:operator")?.into_owned(),
        number: attrs.get("table:data-type").as_deref() == Some("number"),
        items: Vec::new(),
    })
}

fn parse_tree(filter_inner: &str) -> Option<Node> {
    let wrapped = format!("<r>{filter_inner}</r>");
    let mut reader = XmlReader::unbounded(&wrapped);
    let mut stack: Vec<Node> = Vec::new();
    let mut root: Option<Node> = None;
    let mut nodes = 0usize;
    while let Ok(Some(event)) = reader.next_event() {
        match event {
            XmlEvent::Start { name, attrs } => {
                nodes += 1;
                if nodes > MAX_NODES || stack.len() >= MAX_DEPTH {
                    return None;
                }
                match name {
                    "table:filter-and" => stack.push(Node::And(Vec::new())),
                    "table:filter-or" => stack.push(Node::Or(Vec::new())),
                    "table:filter-condition" => stack.push(condition_node(&attrs)?),
                    "table:filter-set-item" => {
                        if let Some(Node::Cond { items, .. }) = stack.last_mut() {
                            if items.len() <= MAX_FILTER_VALUES {
                                items.push(attrs.get("table:value")?.into_owned());
                            }
                        }
                        stack.push(Node::And(Vec::new()));
                    }
                    _ => {}
                }
            }
            XmlEvent::End(name) => {
                if !matches!(
                    name,
                    "table:filter-and"
                        | "table:filter-or"
                        | "table:filter-condition"
                        | "table:filter-set-item"
                ) {
                    continue;
                }
                let done = stack.pop()?;
                if name == "table:filter-set-item" {
                    continue;
                }
                match stack.last_mut() {
                    Some(Node::And(children) | Node::Or(children)) => children.push(done),
                    Some(Node::Cond { .. }) => return None,
                    None => root = Some(done),
                }
            }
            XmlEvent::Text(_) => {}
        }
    }
    root
}

fn criteria_of(node: &Node) -> Option<FilterCriteria> {
    let Node::Cond {
        value,
        operator,
        number,
        items,
        ..
    } = node
    else {
        return None;
    };
    if !items.is_empty() {
        return Some(FilterCriteria::Values {
            blank: items.iter().any(String::is_empty),
            values: items.iter().filter(|v| !v.is_empty()).cloned().collect(),
            dates: Vec::new(),
        });
    }
    let custom = |op: Option<CustomOp>, text: String| {
        (text.chars().count() <= MAX_FILTER_TEXT_CHARS).then_some(FilterCriteria::Custom {
            and: false,
            first: CustomCondition { op, text },
            second: None,
        })
    };
    let not = |text: String| custom(Some(CustomOp::NotEqual), text);
    let numeric = |op: CustomOp| {
        crate::sheet_filter::plain_number(value)
            .then(|| custom(Some(op), value.trim().to_string()))
            .flatten()
    };
    match operator.as_str() {
        "=" if *number => numeric(CustomOp::Equal),
        "!=" if *number => numeric(CustomOp::NotEqual),
        "=" if value.is_empty() => custom(None, String::new()),
        "=" => custom(None, escape_pattern(value)),
        "!=" if value.is_empty() => not(" ".into()),
        "!=" => not(escape_pattern(value)),
        "<" => numeric(CustomOp::LessThan),
        "<=" => numeric(CustomOp::LessThanOrEqual),
        ">" => numeric(CustomOp::GreaterThan),
        ">=" => numeric(CustomOp::GreaterThanOrEqual),
        "contains" => custom(None, format!("*{}*", escape_pattern(value))),
        "!contains" => not(format!("*{}*", escape_pattern(value))),
        "begins" => custom(None, format!("{}*", escape_pattern(value))),
        "!begins" => not(format!("{}*", escape_pattern(value))),
        "ends" => custom(None, format!("*{}", escape_pattern(value))),
        "!ends" => not(format!("*{}", escape_pattern(value))),
        "empty" => custom(None, String::new()),
        "!empty" => not(" ".into()),
        "match" => custom(None, regex_to_pattern(value)?),
        "!match" => not(regex_to_pattern(value)?),
        "top values" | "bottom values" | "top percent" | "bottom percent" => {
            let percent = operator.ends_with("percent");
            let most = if percent {
                MAX_TOP_PERCENT
            } else {
                MAX_TOP_ITEMS
            };
            let count = value
                .trim()
                .parse::<f64>()
                .ok()
                .filter(|v| v.fract() == 0.0 && (1.0..=f64::from(most)).contains(v))?;
            Some(FilterCriteria::Top {
                bottom: operator.starts_with("bottom"),
                percent,
                count: count as u32,
            })
        }
        _ => None,
    }
}

fn field_of(node: &Node) -> Option<u32> {
    match node {
        Node::Cond { field, .. } => Some(*field),
        _ => None,
    }
}

fn column_of(node: &Node) -> Option<(u32, FilterCriteria)> {
    match node {
        Node::Cond { field, .. } => Some((*field, criteria_of(node)?)),
        Node::And(parts) | Node::Or(parts) => {
            let and = matches!(node, Node::And(_));
            let [a, b] = parts.as_slice() else {
                return None;
            };
            let field = field_of(a).filter(|f| Some(*f) == field_of(b))?;
            let (
                FilterCriteria::Custom { first, .. },
                FilterCriteria::Custom { first: second, .. },
            ) = (criteria_of(a)?, criteria_of(b)?)
            else {
                return None;
            };
            Some((
                field,
                FilterCriteria::Custom {
                    and,
                    first,
                    second: Some(second),
                },
            ))
        }
    }
}

pub(crate) fn parse_filter(filter_inner: &str, range: &CellBox) -> Vec<FilterColumn> {
    let Some(root) = parse_tree(filter_inner) else {
        return Vec::new();
    };
    let parts: Vec<&Node> = match &root {
        Node::And(parts)
            if parts
                .iter()
                .all(|p| field_of(p).is_some() || matches!(p, Node::Or(_))) =>
        {
            parts.iter().collect()
        }
        other => vec![other],
    };
    let mut columns: Vec<FilterColumn> = Vec::new();
    let mut pending: Option<(u32, FilterCriteria)> = None;
    let flush = |columns: &mut Vec<FilterColumn>, entry: Option<(u32, FilterCriteria)>| {
        let Some((field, criteria)) = entry else {
            return;
        };
        let Some(col) = range.col0.checked_add(field).filter(|c| *c <= range.col1) else {
            return;
        };
        if columns.len() < MAX_FILTER_COLUMNS && !columns.iter().any(|c| c.col == col) {
            columns.push(FilterColumn { col, criteria });
        }
    };
    for part in parts {
        let Some(entry) = column_of(part) else {
            continue;
        };
        match (pending.take(), entry) {
            (
                Some((
                    pf,
                    FilterCriteria::Custom {
                        first,
                        second: None,
                        ..
                    },
                )),
                (
                    f,
                    FilterCriteria::Custom {
                        first: next,
                        second: None,
                        ..
                    },
                ),
            ) if pf == f && matches!(part, Node::Cond { .. }) => {
                flush(
                    &mut columns,
                    Some((
                        f,
                        FilterCriteria::Custom {
                            and: true,
                            first,
                            second: Some(next),
                        },
                    )),
                );
            }
            (previous, (f, criteria)) => {
                flush(&mut columns, previous);
                pending = Some((f, criteria));
            }
        }
    }
    flush(&mut columns, pending);
    columns.sort_by_key(|c| c.col);
    columns
}
