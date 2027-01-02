//! Safe `FILTERXML(xml, xpath)` evaluator backed by `quick-xml` (MIT) (`PD-271` / `PD-262`).
//!
//! Reuse decision (구현 원칙 3단계):
//! 1. No maintained permissive-licensed Rust XPath 1.0 crate enforces step/op/node/depth budgets.
//! 2. Reuses workspace `quick-xml` (MIT), `XmlSanitizer::validate_safe_xml`, and `numeric_cell_value`.
//! 3. Clean-room XPath 1.0 core subset parser & bounded evaluator (0 ported third-party lines).
//!
//! Supported XPath 1.0 subset:
//! - Absolute and relative location paths (`/a/b`, `a/b`), descendant axis (`//tag`), self (`.`),
//!   parent (`..`), attribute axis (`/@attr`, `//@attr`, `@attr`, `attribute::attr`), wildcard (`*`),
//!   node tests `text()` and `node()`.
//! - Chained predicates `[...]`: 1-based position `[n]`, `[last()]`, `[last()-k]`,
//!   `[position() op n]`, attribute existence `[@attr]`, string/numeric comparisons
//!   (`=`, `!=`, `<`, `<=`, `>`, `>=`) on `@attr`, `.`, `text()`, or child elements, plus `and`,
//!   `or`, `not(...)`.
//! - Union operator (`|`) merged and deduplicated in document order.
//! - Single result -> 1×1 matrix (scalar); multiple results -> N×1 vertical spill matrix.
//! - Invalid XML, invalid XPath, no match, or any PD-262 limit violation -> `#VALUE!`.

use std::collections::BTreeSet;

use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;

use crate::cell_numbers::numeric_cell_value;
use crate::XmlSanitizer;

use super::formula_ast::CalcError;
use super::types::{EvaluatedCellValue, MAX_CELL_TEXT_CHARS};

/// PD-262 maximum XML input payload size for `FILTERXML` (256 KiB).
pub const MAX_FILTERXML_INPUT_BYTES: usize = 256 * 1024;
/// PD-262 maximum XML element nesting depth for `FILTERXML`.
pub const MAX_FILTERXML_DEPTH: usize = 64;
/// PD-262 maximum total XML nodes (elements + text + attributes) for `FILTERXML`.
pub const MAX_FILTERXML_NODES: usize = 50_000;
/// PD-262 maximum result cells produced by `FILTERXML`.
pub const MAX_FILTERXML_RESULTS: usize = 10_000;
/// PD-262 maximum XPath expression byte length.
pub const MAX_FILTERXML_XPATH_BYTES: usize = 4 * 1024;
/// PD-262 maximum total XPath location steps across all union branches.
pub const MAX_FILTERXML_XPATH_STEPS: usize = 64;
/// PD-262 maximum `|` union branches in a single XPath expression.
pub const MAX_FILTERXML_XPATH_BRANCHES: usize = 32;
/// PD-262 maximum predicate expression nesting depth.
pub const MAX_FILTERXML_PREDICATE_DEPTH: usize = 16;
/// PD-262 maximum evaluator node-visit operations to prevent quadratic/exponential blowups.
pub const MAX_FILTERXML_OPS: usize = 200_000;

#[derive(Debug, Clone)]
enum NodeKind {
    Document,
    Element {
        name: String,
        local_name: String,
        /// `(qname, local_name, decoded_value)`
        attrs: Vec<(String, String, String)>,
    },
    Text(String),
}

#[derive(Debug, Clone)]
struct XmlNode {
    kind: NodeKind,
    parent: Option<usize>,
    children: Vec<usize>,
}

#[derive(Debug)]
struct XmlDoc {
    nodes: Vec<XmlNode>,
}

impl XmlDoc {
    fn parse(xml: &str) -> Result<Self, CalcError> {
        if xml.len() > MAX_FILTERXML_INPUT_BYTES || xml.trim().is_empty() {
            return Err(CalcError::Value);
        }
        // PD-262: Reject DOCTYPE / ENTITY / XXE declarations fail-closed before parsing.
        XmlSanitizer::validate_safe_xml(xml).map_err(|_| CalcError::Value)?;
        if contains_ascii_ci(xml.as_bytes(), b"<!doctype")
            || contains_ascii_ci(xml.as_bytes(), b"<!entity")
        {
            return Err(CalcError::Value);
        }

        let mut reader = Reader::from_str(xml);
        reader.config_mut().check_end_names = true;

        let mut nodes = Vec::with_capacity(64);
        nodes.push(XmlNode {
            kind: NodeKind::Document,
            parent: None,
            children: Vec::new(),
        });

        let mut stack: Vec<usize> = vec![0];
        let mut root_elements: usize = 0;
        let mut total_budget_units: usize = 1; // document node

        loop {
            match reader.read_event() {
                Ok(Event::Start(e)) => {
                    let parent_id = *stack.last().ok_or(CalcError::Value)?;
                    if parent_id == 0 {
                        root_elements += 1;
                        if root_elements > 1 {
                            return Err(CalcError::Value);
                        }
                    }
                    // Element depth excludes the virtual Document root (stack[0]).
                    let elem_depth = stack.len();
                    if elem_depth > MAX_FILTERXML_DEPTH {
                        return Err(CalcError::Value);
                    }
                    let node_id = push_element(&mut nodes, parent_id, &e, &mut total_budget_units)?;
                    stack.push(node_id);
                }
                Ok(Event::Empty(e)) => {
                    let parent_id = *stack.last().ok_or(CalcError::Value)?;
                    if parent_id == 0 {
                        root_elements += 1;
                        if root_elements > 1 {
                            return Err(CalcError::Value);
                        }
                    }
                    let elem_depth = stack.len();
                    if elem_depth > MAX_FILTERXML_DEPTH {
                        return Err(CalcError::Value);
                    }
                    let _ = push_element(&mut nodes, parent_id, &e, &mut total_budget_units)?;
                }
                Ok(Event::End(e)) => {
                    if stack.len() <= 1 {
                        return Err(CalcError::Value);
                    }
                    let popped = stack.pop().ok_or(CalcError::Value)?;
                    let end_qname = e.name();
                    let end_name = end_qname.as_ref();
                    match &nodes[popped].kind {
                        NodeKind::Element { name, .. } if name == end_name => {}
                        _ => return Err(CalcError::Value),
                    }
                }
                Ok(Event::Text(t)) => {
                    let raw: &str = t.as_ref();
                    if !raw.is_empty() {
                        let parent_id = *stack.last().ok_or(CalcError::Value)?;
                        if parent_id == 0 {
                            if !raw.trim().is_empty() {
                                return Err(CalcError::Value);
                            }
                        } else {
                            append_text(&mut nodes, parent_id, raw, &mut total_budget_units)?;
                        }
                    }
                }
                Ok(Event::GeneralRef(r)) => {
                    let parent_id = *stack.last().ok_or(CalcError::Value)?;
                    if parent_id == 0 {
                        return Err(CalcError::Value);
                    }
                    let entity: &str = r.as_ref();
                    let decoded = decode_xml_entity(entity)?;
                    let mut buf = [0u8; 4];
                    let s = decoded.encode_utf8(&mut buf);
                    append_text(&mut nodes, parent_id, s, &mut total_budget_units)?;
                }
                Ok(Event::CData(c)) => {
                    let parent_id = *stack.last().ok_or(CalcError::Value)?;
                    if parent_id == 0 {
                        return Err(CalcError::Value);
                    }
                    let raw: &str = c.as_ref();
                    if !raw.is_empty() {
                        append_text(&mut nodes, parent_id, raw, &mut total_budget_units)?;
                    }
                }
                Ok(Event::DocType(_)) => return Err(CalcError::Value),
                Ok(Event::Comment(_) | Event::Decl(_) | Event::PI(_)) => {}
                Ok(Event::Eof) => break,
                Err(_) => return Err(CalcError::Value),
            }
        }

        if stack.len() != 1 || root_elements != 1 {
            return Err(CalcError::Value);
        }

        Ok(Self { nodes })
    }

    fn string_value(&self, node_id: usize, ops: &mut usize) -> Result<String, CalcError> {
        charge_op(ops)?;
        match &self.nodes[node_id].kind {
            NodeKind::Text(s) => Ok(s.clone()),
            NodeKind::Element { .. } | NodeKind::Document => {
                let mut out = String::new();
                let mut work = vec![node_id];
                while let Some(curr) = work.pop() {
                    charge_op(ops)?;
                    match &self.nodes[curr].kind {
                        NodeKind::Text(s) => {
                            if out.chars().count().saturating_add(s.chars().count())
                                > MAX_CELL_TEXT_CHARS
                            {
                                return Err(CalcError::Value);
                            }
                            out.push_str(s);
                        }
                        NodeKind::Element { .. } | NodeKind::Document => {
                            for &child in self.nodes[curr].children.iter().rev() {
                                work.push(child);
                            }
                        }
                    }
                }
                Ok(out)
            }
        }
    }
}

fn contains_ascii_ci(haystack: &[u8], needle_lower: &[u8]) -> bool {
    if needle_lower.is_empty() || haystack.len() < needle_lower.len() {
        return false;
    }
    haystack
        .windows(needle_lower.len())
        .any(|w| w.eq_ignore_ascii_case(needle_lower))
}

fn local_name_of(qname: &str) -> &str {
    qname.rsplit_once(':').map_or(qname, |(_, l)| l)
}

fn decode_xml_entity(entity: &str) -> Result<char, CalcError> {
    match entity {
        "amp" => Ok('&'),
        "lt" => Ok('<'),
        "gt" => Ok('>'),
        "quot" => Ok('"'),
        "apos" => Ok('\''),
        _ => {
            let num = entity.strip_prefix('#').ok_or(CalcError::Value)?;
            let code = if let Some(hex) = num.strip_prefix('x').or_else(|| num.strip_prefix('X')) {
                if hex.is_empty() || hex.len() > 6 {
                    return Err(CalcError::Value);
                }
                u32::from_str_radix(hex, 16).map_err(|_| CalcError::Value)?
            } else {
                if num.is_empty() || num.len() > 7 {
                    return Err(CalcError::Value);
                }
                num.parse::<u32>().map_err(|_| CalcError::Value)?
            };
            if code == 0 {
                return Err(CalcError::Value);
            }
            char::from_u32(code).ok_or(CalcError::Value)
        }
    }
}

fn unescape_xml_strict(raw: &str) -> Result<String, CalcError> {
    if !raw.contains('&') {
        return Ok(raw.to_string());
    }
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let after = &rest[amp + 1..];
        let semi = after.find(';').ok_or(CalcError::Value)?;
        let ch = decode_xml_entity(&after[..semi])?;
        out.push(ch);
        rest = &after[semi + 1..];
    }
    out.push_str(rest);
    Ok(out)
}

fn push_element(
    nodes: &mut Vec<XmlNode>,
    parent_id: usize,
    e: &BytesStart<'_>,
    total_budget_units: &mut usize,
) -> Result<usize, CalcError> {
    *total_budget_units = total_budget_units.saturating_add(1);
    if *total_budget_units > MAX_FILTERXML_NODES {
        return Err(CalcError::Value);
    }
    let qname = e.name().as_ref().to_string();
    if qname.is_empty() {
        return Err(CalcError::Value);
    }
    let local = local_name_of(&qname).to_string();
    let mut attrs = Vec::new();
    for attr_res in e.attributes().with_checks(true) {
        let attr = attr_res.map_err(|_| CalcError::Value)?;
        *total_budget_units = total_budget_units.saturating_add(1);
        if *total_budget_units > MAX_FILTERXML_NODES {
            return Err(CalcError::Value);
        }
        let aq = attr.key.as_ref().to_string();
        let al = local_name_of(&aq).to_string();
        let raw_val: &str = attr.value.as_ref();
        let val = unescape_xml_strict(raw_val)?;
        attrs.push((aq, al, val));
    }

    let node_id = nodes.len();
    nodes.push(XmlNode {
        kind: NodeKind::Element {
            name: qname,
            local_name: local,
            attrs,
        },
        parent: Some(parent_id),
        children: Vec::new(),
    });
    nodes[parent_id].children.push(node_id);
    Ok(node_id)
}

fn append_text(
    nodes: &mut Vec<XmlNode>,
    parent_id: usize,
    text: &str,
    total_budget_units: &mut usize,
) -> Result<(), CalcError> {
    if let Some(&last_child) = nodes[parent_id].children.last() {
        if let NodeKind::Text(existing) = &mut nodes[last_child].kind {
            if existing.len().saturating_add(text.len()) > MAX_FILTERXML_INPUT_BYTES {
                return Err(CalcError::Value);
            }
            existing.push_str(text);
            return Ok(());
        }
    }
    *total_budget_units = total_budget_units.saturating_add(1);
    if *total_budget_units > MAX_FILTERXML_NODES {
        return Err(CalcError::Value);
    }
    let node_id = nodes.len();
    nodes.push(XmlNode {
        kind: NodeKind::Text(text.to_string()),
        parent: Some(parent_id),
        children: Vec::new(),
    });
    nodes[parent_id].children.push(node_id);
    Ok(())
}

// ============================================================================
// XPath 1.0 Core Subset AST & Parser
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Axis {
    Child,
    DescendantOrSelf,
    Attribute,
    SelfNode,
    Parent,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum NodeTest {
    Name(String),
    Wildcard,
    Text,
    Node,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CmpOp {
    Eq,
    Ne,
    Lt,
    Le,
    Gt,
    Ge,
}

#[derive(Debug, Clone)]
enum PredOperand {
    StringLit(String),
    NumberLit(f64),
    Attr(String),
    SelfText,
    ChildPath(Vec<Step>),
    Position,
    Last,
    LastSub(usize),
}

#[derive(Debug, Clone)]
enum Predicate {
    /// Numeric 1-based position `[n]` or `[last()]` or `[last()-k]`.
    PositionExpr(PredOperand),
    /// Truthiness / existence check (`[@attr]`, `[child]`, `[text()]`).
    Exists(PredOperand),
    /// Comparison (`@attr='val'`, `price>10`, `position()<=2`, etc.).
    Compare {
        left: PredOperand,
        op: CmpOp,
        right: PredOperand,
    },
    And(Box<Predicate>, Box<Predicate>),
    Or(Box<Predicate>, Box<Predicate>),
    Not(Box<Predicate>),
}

#[derive(Debug, Clone)]
struct Step {
    axis: Axis,
    test: NodeTest,
    predicates: Vec<Predicate>,
}

#[derive(Debug, Clone)]
struct LocationPath {
    steps: Vec<Step>,
}

#[derive(Debug, Clone)]
struct XPathExpr {
    branches: Vec<LocationPath>,
}

fn parse_xpath(raw: &str) -> Result<XPathExpr, CalcError> {
    if raw.len() > MAX_FILTERXML_XPATH_BYTES {
        return Err(CalcError::Value);
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(CalcError::Value);
    }

    let raw_branches = split_top_level_union(trimmed)?;
    if raw_branches.is_empty() || raw_branches.len() > MAX_FILTERXML_XPATH_BRANCHES {
        return Err(CalcError::Value);
    }

    let mut total_steps = 0usize;
    let mut branches = Vec::with_capacity(raw_branches.len());
    for part in raw_branches {
        let lp = parse_location_path(part.trim(), 0, &mut total_steps)?;
        branches.push(lp);
    }
    Ok(XPathExpr { branches })
}

fn split_top_level_union(s: &str) -> Result<Vec<&str>, CalcError> {
    let mut out = Vec::new();
    let bytes = s.as_bytes();
    let mut start = 0usize;
    let mut i = 0usize;
    let mut bracket_depth = 0usize;
    let mut paren_depth = 0usize;
    let mut quote: Option<u8> = None;

    while i < bytes.len() {
        let b = bytes[i];
        if let Some(q) = quote {
            if b == q {
                quote = None;
            }
            i += 1;
            continue;
        }
        match b {
            b'\'' | b'"' => quote = Some(b),
            b'[' => bracket_depth += 1,
            b']' => {
                bracket_depth = bracket_depth.checked_sub(1).ok_or(CalcError::Value)?;
            }
            b'(' => paren_depth += 1,
            b')' => {
                paren_depth = paren_depth.checked_sub(1).ok_or(CalcError::Value)?;
            }
            b'|' if bracket_depth == 0 && paren_depth == 0 => {
                let seg = s[start..i].trim();
                if seg.is_empty() {
                    return Err(CalcError::Value);
                }
                out.push(seg);
                start = i + 1;
            }
            _ => {}
        }
        i += 1;
    }

    if quote.is_some() || bracket_depth != 0 || paren_depth != 0 {
        return Err(CalcError::Value);
    }
    let last = s[start..].trim();
    if last.is_empty() {
        return Err(CalcError::Value);
    }
    out.push(last);
    Ok(out)
}

fn parse_location_path(
    input: &str,
    pred_depth: usize,
    total_steps: &mut usize,
) -> Result<LocationPath, CalcError> {
    if pred_depth > MAX_FILTERXML_PREDICATE_DEPTH {
        return Err(CalcError::Value);
    }
    let s = input.trim();
    if s.is_empty() {
        return Err(CalcError::Value);
    }
    // Single `/` selects the document root itself.
    if s == "/" {
        *total_steps = total_steps.saturating_add(1);
        if *total_steps > MAX_FILTERXML_XPATH_STEPS {
            return Err(CalcError::Value);
        }
        return Ok(LocationPath {
            steps: vec![Step {
                axis: Axis::SelfNode,
                test: NodeTest::Node,
                predicates: Vec::new(),
            }],
        });
    }

    let bytes = s.as_bytes();
    let mut i = 0usize;
    let mut steps = Vec::new();

    while i < bytes.len() {
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }

        let implicit_axis = if bytes[i] == b'/' {
            if bytes.get(i + 1) == Some(&b'/') {
                i += 2;
                // Trailing `//` or `///` is invalid XPath.
                if i >= bytes.len() || bytes[i] == b'/' {
                    return Err(CalcError::Value);
                }
                Axis::DescendantOrSelf
            } else {
                i += 1;
                if i >= bytes.len() || bytes[i] == b'/' {
                    return Err(CalcError::Value);
                }
                Axis::Child
            }
        } else if steps.is_empty() {
            Axis::Child
        } else {
            return Err(CalcError::Value);
        };

        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }

        // Scan one step up to the next top-level `/`.
        let step_start = i;
        let mut bracket_depth = 0usize;
        let mut paren_depth = 0usize;
        let mut quote: Option<u8> = None;
        while i < bytes.len() {
            let b = bytes[i];
            if let Some(q) = quote {
                if b == q {
                    quote = None;
                }
                i += 1;
                continue;
            }
            match b {
                b'\'' | b'"' => quote = Some(b),
                b'[' => bracket_depth += 1,
                b']' => bracket_depth = bracket_depth.checked_sub(1).ok_or(CalcError::Value)?,
                b'(' => paren_depth += 1,
                b')' => paren_depth = paren_depth.checked_sub(1).ok_or(CalcError::Value)?,
                b'/' if bracket_depth == 0 && paren_depth == 0 => break,
                _ => {}
            }
            i += 1;
        }
        if quote.is_some() || bracket_depth != 0 || paren_depth != 0 {
            return Err(CalcError::Value);
        }

        let raw_step = s[step_start..i].trim();
        if raw_step.is_empty() {
            return Err(CalcError::Value);
        }
        let parsed = parse_step(raw_step, implicit_axis, pred_depth, total_steps)?;
        steps.extend(parsed);
    }

    if steps.is_empty() {
        return Err(CalcError::Value);
    }
    Ok(LocationPath { steps })
}

fn parse_step(
    raw: &str,
    implicit_axis: Axis,
    pred_depth: usize,
    total_steps: &mut usize,
) -> Result<Vec<Step>, CalcError> {
    if pred_depth > MAX_FILTERXML_PREDICATE_DEPTH {
        return Err(CalcError::Value);
    }
    // Charge step budget up front BEFORE recursing into any nested predicates (`PD-262`).
    *total_steps = total_steps.saturating_add(1);
    if *total_steps > MAX_FILTERXML_XPATH_STEPS {
        return Err(CalcError::Value);
    }

    // Split base test and zero or more `[predicate]` chunks.
    let (head, pred_slices) = split_step_predicates(raw)?;
    let head = head.trim();
    if head.is_empty() {
        return Err(CalcError::Value);
    }

    let mut predicates = Vec::with_capacity(pred_slices.len());
    for ps in pred_slices {
        predicates.push(parse_predicate(ps.trim(), pred_depth + 1, total_steps)?);
    }

    // Handle `//@attr`: expand into `//*(or descendant-or-self::node())` followed by `@attr`.
    if let Some(attr_name) = head
        .strip_prefix('@')
        .or_else(|| head.strip_prefix("attribute::"))
    {
        let attr_name = attr_name.trim();
        let test = parse_node_test(attr_name, true)?;
        let mut out = Vec::new();
        if implicit_axis == Axis::DescendantOrSelf {
            *total_steps = total_steps.saturating_add(1);
            if *total_steps > MAX_FILTERXML_XPATH_STEPS {
                return Err(CalcError::Value);
            }
            out.push(Step {
                axis: Axis::DescendantOrSelf,
                test: NodeTest::Wildcard,
                predicates: Vec::new(),
            });
        }
        out.push(Step {
            axis: Axis::Attribute,
            test,
            predicates,
        });
        return Ok(out);
    }

    if head == "." {
        if implicit_axis == Axis::DescendantOrSelf {
            return Err(CalcError::Value);
        }
        return Ok(vec![Step {
            axis: Axis::SelfNode,
            test: NodeTest::Node,
            predicates,
        }]);
    }
    if head == ".." {
        if implicit_axis == Axis::DescendantOrSelf {
            return Err(CalcError::Value);
        }
        return Ok(vec![Step {
            axis: Axis::Parent,
            test: NodeTest::Node,
            predicates,
        }]);
    }

    let (axis, test_str) = if let Some((ax_str, rest)) = head.split_once("::") {
        let ax = match ax_str.trim() {
            "child" => Axis::Child,
            "descendant" | "descendant-or-self" => Axis::DescendantOrSelf,
            "self" => Axis::SelfNode,
            "parent" => Axis::Parent,
            "attribute" => Axis::Attribute,
            _ => return Err(CalcError::Value),
        };
        (ax, rest.trim())
    } else {
        (implicit_axis, head)
    };

    let test = parse_node_test(test_str, axis == Axis::Attribute)?;
    Ok(vec![Step {
        axis,
        test,
        predicates,
    }])
}

fn split_step_predicates(raw: &str) -> Result<(&str, Vec<&str>), CalcError> {
    let bytes = raw.as_bytes();
    let mut first_bracket = None;
    let mut quote: Option<u8> = None;
    for (idx, &b) in bytes.iter().enumerate() {
        if let Some(q) = quote {
            if b == q {
                quote = None;
            }
            continue;
        }
        if b == b'\'' || b == b'"' {
            quote = Some(b);
        } else if b == b'[' {
            first_bracket = Some(idx);
            break;
        } else if b == b']' {
            return Err(CalcError::Value);
        }
    }
    let Some(start_br) = first_bracket else {
        return Ok((raw, Vec::new()));
    };

    let head = &raw[..start_br];
    let mut preds = Vec::new();
    let mut i = start_br;
    while i < bytes.len() {
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        if bytes[i] != b'[' {
            return Err(CalcError::Value);
        }
        i += 1;
        let p_start = i;
        let mut depth = 1usize;
        let mut q: Option<u8> = None;
        while i < bytes.len() && depth > 0 {
            let b = bytes[i];
            if let Some(qc) = q {
                if b == qc {
                    q = None;
                }
            } else {
                match b {
                    b'\'' | b'"' => q = Some(b),
                    b'[' => depth += 1,
                    b']' => depth -= 1,
                    _ => {}
                }
            }
            i += 1;
        }
        if depth != 0 || q.is_some() {
            return Err(CalcError::Value);
        }
        let body = raw[p_start..i - 1].trim();
        if body.is_empty() {
            return Err(CalcError::Value);
        }
        preds.push(body);
    }
    Ok((head, preds))
}

fn is_valid_xml_name(name: &str) -> bool {
    if name.is_empty() {
        return false;
    }
    let mut chars = name.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    let valid_start = first.is_alphabetic() || first == '_';
    if !valid_start {
        return false;
    }
    let mut colon_count = 0usize;
    for ch in chars {
        if ch == ':' {
            colon_count += 1;
            if colon_count > 1 {
                return false;
            }
        } else if !(ch.is_alphanumeric() || matches!(ch, '_' | '-' | '.')) {
            return false;
        }
    }
    !name.ends_with(':')
}

fn parse_node_test(raw: &str, is_attr: bool) -> Result<NodeTest, CalcError> {
    let s = raw.trim();
    if s == "*" {
        return Ok(NodeTest::Wildcard);
    }
    if !is_attr {
        if s == "text()" {
            return Ok(NodeTest::Text);
        }
        if s == "node()" {
            return Ok(NodeTest::Node);
        }
    }
    if is_valid_xml_name(s) {
        return Ok(NodeTest::Name(s.to_string()));
    }
    Err(CalcError::Value)
}

fn strip_outer_parens(s: &str) -> &str {
    let mut cur = s.trim();
    while cur.starts_with('(') && cur.ends_with(')') {
        let bytes = cur.as_bytes();
        let mut depth = 0usize;
        let mut quote: Option<u8> = None;
        let mut wraps_all = true;
        for (i, &b) in bytes.iter().enumerate() {
            if let Some(q) = quote {
                if b == q {
                    quote = None;
                }
                continue;
            }
            match b {
                b'\'' | b'"' => quote = Some(b),
                b'(' => depth += 1,
                b')' => {
                    depth = depth.saturating_sub(1);
                    if depth == 0 && i + 1 < bytes.len() {
                        wraps_all = false;
                        break;
                    }
                }
                _ => {}
            }
        }
        if wraps_all && depth == 0 && quote.is_none() {
            cur = cur[1..cur.len() - 1].trim();
        } else {
            break;
        }
    }
    cur
}

fn split_logical_keyword<'a>(s: &'a str, kw: &str) -> Option<(&'a str, &'a str)> {
    let bytes = s.as_bytes();
    let kw_bytes = kw.as_bytes();
    let mut depth_p = 0usize;
    let mut depth_b = 0usize;
    let mut quote: Option<u8> = None;
    let mut i = 0usize;
    while i < bytes.len() {
        let b = bytes[i];
        if let Some(q) = quote {
            if b == q {
                quote = None;
            }
            i += 1;
            continue;
        }
        match b {
            b'\'' | b'"' => quote = Some(b),
            b'(' => depth_p += 1,
            b')' => depth_p = depth_p.saturating_sub(1),
            b'[' => depth_b += 1,
            b']' => depth_b = depth_b.saturating_sub(1),
            _ if depth_p == 0 && depth_b == 0 => {
                if i + kw_bytes.len() <= bytes.len() && &bytes[i..i + kw_bytes.len()] == kw_bytes {
                    let prev_ok = i > 0
                        && (bytes[i - 1].is_ascii_whitespace()
                            || bytes[i - 1] == b')'
                            || bytes[i - 1] == b']');
                    let next_ok = i + kw_bytes.len() < bytes.len()
                        && (bytes[i + kw_bytes.len()].is_ascii_whitespace()
                            || bytes[i + kw_bytes.len()] == b'(');
                    if prev_ok && next_ok {
                        return Some((s[..i].trim(), s[i + kw_bytes.len()..].trim()));
                    }
                }
            }
            _ => {}
        }
        i += 1;
    }
    None
}

fn split_comparison(s: &str) -> Option<(&str, CmpOp, &str)> {
    let bytes = s.as_bytes();
    let mut depth_p = 0usize;
    let mut depth_b = 0usize;
    let mut quote: Option<u8> = None;
    let mut i = 0usize;
    while i < bytes.len() {
        let b = bytes[i];
        if let Some(q) = quote {
            if b == q {
                quote = None;
            }
            i += 1;
            continue;
        }
        match b {
            b'\'' | b'"' => quote = Some(b),
            b'(' => depth_p += 1,
            b')' => depth_p = depth_p.saturating_sub(1),
            b'[' => depth_b += 1,
            b']' => depth_b = depth_b.saturating_sub(1),
            _ if depth_p == 0 && depth_b == 0 => {
                if b == b'!' && bytes.get(i + 1) == Some(&b'=') {
                    return Some((s[..i].trim(), CmpOp::Ne, s[i + 2..].trim()));
                }
                if b == b'<' && bytes.get(i + 1) == Some(&b'=') {
                    return Some((s[..i].trim(), CmpOp::Le, s[i + 2..].trim()));
                }
                if b == b'>' && bytes.get(i + 1) == Some(&b'=') {
                    return Some((s[..i].trim(), CmpOp::Ge, s[i + 2..].trim()));
                }
                if b == b'=' {
                    return Some((s[..i].trim(), CmpOp::Eq, s[i + 1..].trim()));
                }
                if b == b'<' {
                    return Some((s[..i].trim(), CmpOp::Lt, s[i + 1..].trim()));
                }
                if b == b'>' {
                    return Some((s[..i].trim(), CmpOp::Gt, s[i + 1..].trim()));
                }
            }
            _ => {}
        }
        i += 1;
    }
    None
}

fn parse_predicate(
    raw: &str,
    depth: usize,
    total_steps: &mut usize,
) -> Result<Predicate, CalcError> {
    if depth > MAX_FILTERXML_PREDICATE_DEPTH {
        return Err(CalcError::Value);
    }
    let s = strip_outer_parens(raw);
    if s.is_empty() {
        return Err(CalcError::Value);
    }

    if let Some((lhs, rhs)) = split_logical_keyword(s, "or") {
        let a = parse_predicate(lhs, depth + 1, total_steps)?;
        let b = parse_predicate(rhs, depth + 1, total_steps)?;
        return Ok(Predicate::Or(Box::new(a), Box::new(b)));
    }
    if let Some((lhs, rhs)) = split_logical_keyword(s, "and") {
        let a = parse_predicate(lhs, depth + 1, total_steps)?;
        let b = parse_predicate(rhs, depth + 1, total_steps)?;
        return Ok(Predicate::And(Box::new(a), Box::new(b)));
    }
    if let Some(inner) = s
        .strip_prefix("not(")
        .and_then(|r| r.strip_suffix(')'))
        .filter(|_| strip_outer_parens(&s[3..]) == s[4..s.len() - 1].trim())
    {
        let p = parse_predicate(inner, depth + 1, total_steps)?;
        return Ok(Predicate::Not(Box::new(p)));
    }
    if let Some((lhs, op, rhs)) = split_comparison(s) {
        let l = parse_operand(lhs, depth, total_steps)?;
        let r = parse_operand(rhs, depth, total_steps)?;
        return Ok(Predicate::Compare {
            left: l,
            op,
            right: r,
        });
    }

    let op = parse_operand(s, depth, total_steps)?;
    match op {
        PredOperand::NumberLit(_) | PredOperand::Last | PredOperand::LastSub(_) => {
            Ok(Predicate::PositionExpr(op))
        }
        PredOperand::Attr(_) | PredOperand::SelfText | PredOperand::ChildPath(_) => {
            Ok(Predicate::Exists(op))
        }
        PredOperand::StringLit(_) | PredOperand::Position => Err(CalcError::Value),
    }
}

fn parse_operand(
    raw: &str,
    pred_depth: usize,
    total_steps: &mut usize,
) -> Result<PredOperand, CalcError> {
    let s = strip_outer_parens(raw);
    if s.is_empty() {
        return Err(CalcError::Value);
    }

    // Quoted string literal ('...' or "...")
    if (s.starts_with('\'') && s.ends_with('\'') && s.len() >= 2)
        || (s.starts_with('"') && s.ends_with('"') && s.len() >= 2)
    {
        let q = s.as_bytes()[0];
        let inner = &s[1..s.len() - 1];
        if inner.as_bytes().contains(&q) {
            return Err(CalcError::Value);
        }
        return Ok(PredOperand::StringLit(inner.to_string()));
    }

    if s == "position()" {
        return Ok(PredOperand::Position);
    }
    if s == "last()" {
        return Ok(PredOperand::Last);
    }
    if let Some(rest) = s.strip_prefix("last()") {
        let rest = rest.trim();
        if let Some(num_str) = rest.strip_prefix('-') {
            let k = num_str
                .trim()
                .parse::<usize>()
                .map_err(|_| CalcError::Value)?;
            return Ok(PredOperand::LastSub(k));
        }
        return Err(CalcError::Value);
    }

    if s == "." || s == "text()" {
        return Ok(PredOperand::SelfText);
    }

    if let Some(attr) = s.strip_prefix('@') {
        let attr = attr.trim();
        if attr == "*" || is_valid_xml_name(attr) {
            return Ok(PredOperand::Attr(attr.to_string()));
        }
        return Err(CalcError::Value);
    }

    // Numeric literal
    if s.as_bytes()
        .first()
        .is_some_and(|b| b.is_ascii_digit() || *b == b'-' || *b == b'.')
    {
        if let Ok(n) = s.parse::<f64>() {
            if n.is_finite() {
                return Ok(PredOperand::NumberLit(n));
            }
        }
        return Err(CalcError::Value);
    }

    // Relative child path inside predicate (e.g. `author='Kim'` or `price>10` or `a/b='x'`)
    if !s.starts_with('/') {
        let lp = parse_location_path(s, pred_depth, total_steps)?;
        return Ok(PredOperand::ChildPath(lp.steps));
    }

    Err(CalcError::Value)
}

// ============================================================================
// Evaluator
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum MatchItem {
    Node(usize),
    Attr { elem: usize, attr_idx: usize },
}

#[inline]
fn charge_op(ops: &mut usize) -> Result<(), CalcError> {
    *ops = ops.saturating_add(1);
    if *ops > MAX_FILTERXML_OPS {
        Err(CalcError::Value)
    } else {
        Ok(())
    }
}

fn eval_xpath(doc: &XmlDoc, expr: &XPathExpr) -> Result<Vec<MatchItem>, CalcError> {
    let mut ops = 0usize;
    let mut merged: BTreeSet<MatchItem> = BTreeSet::new();

    for branch in &expr.branches {
        let mut current = vec![MatchItem::Node(0)];
        for step in &branch.steps {
            current = eval_step(doc, &current, step, &mut ops)?;
            if current.is_empty() {
                break;
            }
        }
        for item in current {
            merged.insert(item);
            if merged.len() > MAX_FILTERXML_RESULTS {
                return Err(CalcError::Value);
            }
        }
    }

    Ok(merged.into_iter().collect())
}

fn eval_step(
    doc: &XmlDoc,
    contexts: &[MatchItem],
    step: &Step,
    ops: &mut usize,
) -> Result<Vec<MatchItem>, CalcError> {
    let mut out_set: BTreeSet<MatchItem> = BTreeSet::new();

    for &ctx in contexts {
        charge_op(ops)?;
        let MatchItem::Node(ctx_id) = ctx else {
            // Attributes have no child/descendant/attribute axes.
            continue;
        };

        let mut candidates: Vec<MatchItem> = Vec::new();
        match step.axis {
            Axis::Child => {
                for &child_id in &doc.nodes[ctx_id].children {
                    charge_op(ops)?;
                    if matches_node_test(&doc.nodes[child_id].kind, &step.test) {
                        candidates.push(MatchItem::Node(child_id));
                    }
                }
            }
            Axis::DescendantOrSelf => {
                // Pre-order DFS in document order.
                let mut stack = vec![ctx_id];
                while let Some(id) = stack.pop() {
                    charge_op(ops)?;
                    if id != 0 && matches_node_test(&doc.nodes[id].kind, &step.test) {
                        candidates.push(MatchItem::Node(id));
                    }
                    for &child_id in doc.nodes[id].children.iter().rev() {
                        stack.push(child_id);
                    }
                }
            }
            Axis::Attribute => {
                if let NodeKind::Element { attrs, .. } = &doc.nodes[ctx_id].kind {
                    for (idx, (qname, _local, _val)) in attrs.iter().enumerate() {
                        charge_op(ops)?;
                        let ok = match &step.test {
                            NodeTest::Wildcard => true,
                            NodeTest::Name(target) => qname == target,
                            NodeTest::Text | NodeTest::Node => false,
                        };
                        if ok {
                            candidates.push(MatchItem::Attr {
                                elem: ctx_id,
                                attr_idx: idx,
                            });
                        }
                    }
                }
            }
            Axis::SelfNode => {
                if matches_node_test(&doc.nodes[ctx_id].kind, &step.test) {
                    candidates.push(MatchItem::Node(ctx_id));
                }
            }
            Axis::Parent => {
                if let Some(pid) = doc.nodes[ctx_id].parent {
                    if matches_node_test(&doc.nodes[pid].kind, &step.test) {
                        candidates.push(MatchItem::Node(pid));
                    }
                }
            }
        }

        // Apply chained predicates against this context's candidate list (1-based positions).
        for pred in &step.predicates {
            if candidates.is_empty() {
                break;
            }
            let total = candidates.len();
            let mut next = Vec::with_capacity(total);
            for (idx0, &item) in candidates.iter().enumerate() {
                charge_op(ops)?;
                let pctx = PredCtx {
                    item,
                    pos: idx0 + 1,
                    size: total,
                };
                if eval_predicate(doc, pctx, pred, ops)? {
                    next.push(item);
                }
            }
            candidates = next;
        }

        for item in candidates {
            out_set.insert(item);
        }
    }

    Ok(out_set.into_iter().collect())
}

fn matches_node_test(kind: &NodeKind, test: &NodeTest) -> bool {
    match test {
        NodeTest::Name(target) => match kind {
            NodeKind::Element {
                name, local_name, ..
            } => name == target || (!target.contains(':') && local_name == target),
            _ => false,
        },
        NodeTest::Wildcard => matches!(kind, NodeKind::Element { .. }),
        NodeTest::Text => matches!(kind, NodeKind::Text(_)),
        NodeTest::Node => true,
    }
}

#[derive(Clone, Copy)]
struct PredCtx {
    item: MatchItem,
    pos: usize,
    size: usize,
}

fn eval_predicate(
    doc: &XmlDoc,
    pctx: PredCtx,
    pred: &Predicate,
    ops: &mut usize,
) -> Result<bool, CalcError> {
    charge_op(ops)?;
    match pred {
        Predicate::PositionExpr(op) => match op {
            PredOperand::NumberLit(n) => {
                Ok(*n >= 1.0 && n.fract() == 0.0 && (*n as usize) == pctx.pos)
            }
            PredOperand::Last => Ok(pctx.pos == pctx.size),
            PredOperand::LastSub(k) => Ok(pctx
                .size
                .checked_sub(*k)
                .is_some_and(|target| pctx.pos == target)),
            _ => Err(CalcError::Value),
        },
        Predicate::Exists(op) => match op {
            PredOperand::Attr(name) => {
                Ok(find_attr_values(doc, pctx.item, name).is_some_and(|v| !v.is_empty()))
            }
            PredOperand::SelfText => Ok(!item_string_value(doc, pctx.item, ops)?.is_empty()),
            PredOperand::ChildPath(steps) => {
                let matches = eval_relative_steps(doc, pctx.item, steps, ops)?;
                Ok(!matches.is_empty())
            }
            _ => Err(CalcError::Value),
        },
        Predicate::Compare { left, op, right } => eval_compare(doc, pctx, left, *op, right, ops),
        Predicate::And(a, b) => {
            if !eval_predicate(doc, pctx, a, ops)? {
                return Ok(false);
            }
            eval_predicate(doc, pctx, b, ops)
        }
        Predicate::Or(a, b) => {
            if eval_predicate(doc, pctx, a, ops)? {
                return Ok(true);
            }
            eval_predicate(doc, pctx, b, ops)
        }
        Predicate::Not(inner) => Ok(!eval_predicate(doc, pctx, inner, ops)?),
    }
}

enum EvalValue {
    StringSet(Vec<String>),
    Number(f64),
}

fn eval_operand(
    doc: &XmlDoc,
    pctx: PredCtx,
    op: &PredOperand,
    ops: &mut usize,
) -> Result<EvalValue, CalcError> {
    match op {
        PredOperand::StringLit(s) => Ok(EvalValue::StringSet(vec![s.clone()])),
        PredOperand::NumberLit(n) => Ok(EvalValue::Number(*n)),
        PredOperand::Position => Ok(EvalValue::Number(pctx.pos as f64)),
        PredOperand::Last => Ok(EvalValue::Number(pctx.size as f64)),
        PredOperand::LastSub(k) => {
            let v = pctx.size as f64 - *k as f64;
            Ok(EvalValue::Number(v))
        }
        PredOperand::Attr(name) => {
            let vals = find_attr_values(doc, pctx.item, name).unwrap_or_default();
            Ok(EvalValue::StringSet(vals))
        }
        PredOperand::SelfText => Ok(EvalValue::StringSet(vec![item_string_value(
            doc, pctx.item, ops,
        )?])),
        PredOperand::ChildPath(steps) => {
            let matched = eval_relative_steps(doc, pctx.item, steps, ops)?;
            let mut vals = Vec::with_capacity(matched.len());
            for m in matched {
                vals.push(item_string_value(doc, m, ops)?);
            }
            Ok(EvalValue::StringSet(vals))
        }
    }
}

fn eval_compare(
    doc: &XmlDoc,
    pctx: PredCtx,
    left: &PredOperand,
    op: CmpOp,
    right: &PredOperand,
    ops: &mut usize,
) -> Result<bool, CalcError> {
    let lv = eval_operand(doc, pctx, left, ops)?;
    let rv = eval_operand(doc, pctx, right, ops)?;

    match (lv, rv) {
        (EvalValue::Number(a), EvalValue::Number(b)) => {
            charge_op(ops)?;
            Ok(cmp_f64(a, b, op))
        }
        (EvalValue::StringSet(ls), EvalValue::Number(b)) => {
            for s in &ls {
                charge_op(ops)?;
                if s.trim()
                    .parse::<f64>()
                    .ok()
                    .filter(|n| n.is_finite())
                    .is_some_and(|a| cmp_f64(a, b, op))
                {
                    return Ok(true);
                }
            }
            Ok(false)
        }
        (EvalValue::Number(a), EvalValue::StringSet(rs)) => {
            for s in &rs {
                charge_op(ops)?;
                if s.trim()
                    .parse::<f64>()
                    .ok()
                    .filter(|n| n.is_finite())
                    .is_some_and(|b| cmp_f64(a, b, op))
                {
                    return Ok(true);
                }
            }
            Ok(false)
        }
        (EvalValue::StringSet(ls), EvalValue::StringSet(rs)) => match op {
            CmpOp::Eq => {
                for a in &ls {
                    for b in &rs {
                        charge_op(ops)?;
                        if a == b {
                            return Ok(true);
                        }
                    }
                }
                Ok(false)
            }
            CmpOp::Ne => {
                for a in &ls {
                    for b in &rs {
                        charge_op(ops)?;
                        if a != b {
                            return Ok(true);
                        }
                    }
                }
                Ok(false)
            }
            CmpOp::Lt | CmpOp::Le | CmpOp::Gt | CmpOp::Ge => {
                for a in &ls {
                    let an = a.trim().parse::<f64>().ok().filter(|n| n.is_finite());
                    for b in &rs {
                        charge_op(ops)?;
                        if let Some(av) = an {
                            if b.trim()
                                .parse::<f64>()
                                .ok()
                                .filter(|n| n.is_finite())
                                .is_some_and(|bv| cmp_f64(av, bv, op))
                            {
                                return Ok(true);
                            }
                        }
                    }
                }
                Ok(false)
            }
        },
    }
}

fn cmp_f64(a: f64, b: f64, op: CmpOp) -> bool {
    match op {
        CmpOp::Eq => a == b,
        CmpOp::Ne => a != b,
        CmpOp::Lt => a < b,
        CmpOp::Le => a <= b,
        CmpOp::Gt => a > b,
        CmpOp::Ge => a >= b,
    }
}

fn eval_relative_steps(
    doc: &XmlDoc,
    ctx: MatchItem,
    steps: &[Step],
    ops: &mut usize,
) -> Result<Vec<MatchItem>, CalcError> {
    let mut current = vec![ctx];
    for step in steps {
        current = eval_step(doc, &current, step, ops)?;
        if current.is_empty() {
            break;
        }
    }
    Ok(current)
}

fn find_attr_values(doc: &XmlDoc, item: MatchItem, attr_name: &str) -> Option<Vec<String>> {
    let MatchItem::Node(id) = item else {
        return None;
    };
    let NodeKind::Element { attrs, .. } = &doc.nodes[id].kind else {
        return None;
    };
    let vals: Vec<String> = attrs
        .iter()
        .filter(|(q, _, _)| attr_name == "*" || q == attr_name)
        .map(|(_, _, v)| v.clone())
        .collect();
    Some(vals)
}

fn item_string_value(doc: &XmlDoc, item: MatchItem, ops: &mut usize) -> Result<String, CalcError> {
    match item {
        MatchItem::Node(id) => doc.string_value(id, ops),
        MatchItem::Attr { elem, attr_idx } => {
            charge_op(ops)?;
            match &doc.nodes[elem].kind {
                NodeKind::Element { attrs, .. } => attrs
                    .get(attr_idx)
                    .map(|(_, _, v)| v.clone())
                    .ok_or(CalcError::Value),
                _ => Err(CalcError::Value),
            }
        }
    }
}

/// Evaluates `FILTERXML(xml, xpath)` into a 1-column matrix of [`EvaluatedCellValue`].
///
/// Returns `Err(CalcError::Value)` (`#VALUE!`) on malformed XML, disallowed DTD/ENTITY/XXE,
/// malformed XPath, any PD-262 budget overflow, or zero matches.
pub fn evaluate_filterxml(
    xml: &str,
    xpath: &str,
) -> Result<Vec<Vec<EvaluatedCellValue>>, CalcError> {
    let doc = XmlDoc::parse(xml)?;
    let expr = parse_xpath(xpath)?;
    let items = eval_xpath(&doc, &expr)?;
    if items.is_empty() || items.len() > MAX_FILTERXML_RESULTS {
        return Err(CalcError::Value);
    }

    let mut ops = 0usize;
    let mut rows = Vec::with_capacity(items.len());
    for item in items {
        let text = item_string_value(&doc, item, &mut ops)?;
        if text.chars().count() > MAX_CELL_TEXT_CHARS {
            return Err(CalcError::Value);
        }
        let val = match numeric_cell_value(text.trim()) {
            Some(n) => EvaluatedCellValue::Number(n),
            None => EvaluatedCellValue::Text(text),
        };
        rows.push(vec![val]);
    }
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn basic_paths_predicates_attrs_text_and_union() {
        let xml = r#"<catalog><book id="1" lang="ko"><title>Rust</title><price>32000</price></book><book id="2" lang="en"><title>XML</title><price>15000</price></book></catalog>"#;

        assert_eq!(
            evaluate_filterxml(xml, "/catalog/book[1]/title").unwrap(),
            vec![vec![EvaluatedCellValue::Text("Rust".to_string())]]
        );
        assert_eq!(
            evaluate_filterxml(xml, "//book[@lang='en']/price").unwrap(),
            vec![vec![EvaluatedCellValue::Number(15000.0)]]
        );
        assert_eq!(
            evaluate_filterxml(xml, "//book/@id").unwrap(),
            vec![
                vec![EvaluatedCellValue::Number(1.0)],
                vec![EvaluatedCellValue::Number(2.0)],
            ]
        );
        assert_eq!(
            evaluate_filterxml(xml, "//book[2]/title/text()").unwrap(),
            vec![vec![EvaluatedCellValue::Text("XML".to_string())]]
        );
        assert_eq!(
            evaluate_filterxml(xml, "/catalog/book[1]/title | /catalog/book[2]/price").unwrap(),
            vec![
                vec![EvaluatedCellValue::Text("Rust".to_string())],
                vec![EvaluatedCellValue::Number(15000.0)],
            ]
        );
    }

    #[test]
    fn rejects_xxe_doctype_depth_and_oversize_fail_closed() {
        let xxe = r#"<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><r>&xxe;</r>"#;
        assert_eq!(evaluate_filterxml(xxe, "//r"), Err(CalcError::Value));

        let unknown_ent = "<r>&custom;</r>";
        assert_eq!(
            evaluate_filterxml(unknown_ent, "//r"),
            Err(CalcError::Value)
        );

        // Nesting depth > 64 must fail closed.
        let mut deep = String::new();
        for _ in 0..=MAX_FILTERXML_DEPTH {
            deep.push_str("<a>");
        }
        deep.push('x');
        for _ in 0..=MAX_FILTERXML_DEPTH {
            deep.push_str("</a>");
        }
        assert_eq!(evaluate_filterxml(&deep, "//a"), Err(CalcError::Value));

        // Oversize XML > 256 KiB must fail closed.
        let huge = format!("<r>{}</r>", "a".repeat(MAX_FILTERXML_INPUT_BYTES));
        assert_eq!(evaluate_filterxml(&huge, "//r"), Err(CalcError::Value));

        // No match -> #VALUE!
        assert_eq!(
            evaluate_filterxml("<r><a/></r>", "//missing"),
            Err(CalcError::Value)
        );
    }

    #[test]
    fn predicates_axes_boolean_logic_and_union_document_order_dedup() {
        let xml = r#"<items><item id="10" tag="a"><v>5</v></item><item id="20" tag="b"><v>15</v></item><item id="30" tag="a"><v>25</v></item></items>"#;

        assert_eq!(
            evaluate_filterxml(xml, "/items/item[last()]/v").unwrap(),
            vec![vec![EvaluatedCellValue::Number(25.0)]]
        );
        assert_eq!(
            evaluate_filterxml(xml, "/items/item[last()-1]/v").unwrap(),
            vec![vec![EvaluatedCellValue::Number(15.0)]]
        );
        assert_eq!(
            evaluate_filterxml(xml, "/items/item[position()>1]/@id").unwrap(),
            vec![
                vec![EvaluatedCellValue::Number(20.0)],
                vec![EvaluatedCellValue::Number(30.0)],
            ]
        );
        assert_eq!(
            evaluate_filterxml(xml, "/items/item[@tag='a' and v>=10]/attribute::id").unwrap(),
            vec![vec![EvaluatedCellValue::Number(30.0)]]
        );
        assert_eq!(
            evaluate_filterxml(xml, "/items/item[not(@tag='a')]/v").unwrap(),
            vec![vec![EvaluatedCellValue::Number(15.0)]]
        );
        // Self/parent axes and union deduplication in document order
        assert_eq!(
            evaluate_filterxml(
                xml,
                "/items/item[2]/v/../@id | /items/item[1]/./@id | /items/item[2]/@id"
            )
            .unwrap(),
            vec![
                vec![EvaluatedCellValue::Number(10.0)],
                vec![EvaluatedCellValue::Number(20.0)],
            ]
        );
        // Wildcard and relative path
        assert_eq!(
            evaluate_filterxml(xml, "items/*/v").unwrap(),
            vec![
                vec![EvaluatedCellValue::Number(5.0)],
                vec![EvaluatedCellValue::Number(15.0)],
                vec![EvaluatedCellValue::Number(25.0)],
            ]
        );
    }

    #[test]
    fn enforces_xpath_length_step_branch_predicate_depth_and_multi_root_limits() {
        let xml = "<r><a/></r>";

        // Empty XML or multi-root XML
        assert_eq!(evaluate_filterxml("   ", "//a"), Err(CalcError::Value));
        assert_eq!(evaluate_filterxml("<a/><b/>", "//a"), Err(CalcError::Value));

        // Oversized XPath > 4 KiB
        let long_xpath = format!("/{}", "a".repeat(MAX_FILTERXML_XPATH_BYTES + 1));
        assert_eq!(evaluate_filterxml(xml, &long_xpath), Err(CalcError::Value));

        // Too many location steps (> 64)
        let many_steps = "/a".repeat(MAX_FILTERXML_XPATH_STEPS + 2);
        assert_eq!(evaluate_filterxml(xml, &many_steps), Err(CalcError::Value));

        // Too many union branches (> 32)
        let many_branches = std::iter::repeat_n("//a", MAX_FILTERXML_XPATH_BRANCHES + 2)
            .collect::<Vec<_>>()
            .join(" | ");
        assert_eq!(
            evaluate_filterxml(xml, &many_branches),
            Err(CalcError::Value)
        );

        // Excessive predicate nesting depth (> 16)
        let deep_pred = format!(
            "//a[{open}1=1{close}]",
            open = "not(".repeat(MAX_FILTERXML_PREDICATE_DEPTH + 2),
            close = ")".repeat(MAX_FILTERXML_PREDICATE_DEPTH + 2),
        );
        assert_eq!(evaluate_filterxml(xml, &deep_pred), Err(CalcError::Value));

        // Unclosed predicate syntax error
        assert_eq!(
            evaluate_filterxml(xml, "//a[@id='1'"),
            Err(CalcError::Value)
        );
    }
}
