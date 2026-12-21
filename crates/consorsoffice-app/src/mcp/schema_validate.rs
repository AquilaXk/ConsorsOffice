//! Clean-room JSON Schema validator for MCP tool inputs (PD-538).
//!
//! Validates incoming `serde_json::Value` arguments against the JSON Schema subset used by the
//! shared Copilot/MCP tool registry (`type`, `required`, `properties`, `additionalProperties`,
//! `enum`, `minimum`/`maximum`/`exclusiveMinimum`/`exclusiveMaximum`, `minLength`/`maxLength`,
//! `minItems`/`maxItems`/`items`, `$defs` + local `#/$defs/...` `$ref`).
//! Enforces recursion and error caps so hostile inputs fail closed without unbounded work.

use serde_json::Value;

/// Maximum recursive validation depth (guards against cyclic `$ref` or deeply nested inputs).
pub const MAX_SCHEMA_DEPTH: usize = 16;
/// Maximum number of validation errors collected per call.
pub const MAX_VALIDATION_ERRORS: usize = 32;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SchemaValidationError {
    pub path: String,
    pub message: String,
}

impl std::fmt::Display for SchemaValidationError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        if self.path.is_empty() {
            write!(f, "{}", self.message)
        } else {
            write!(f, "{}: {}", self.path, self.message)
        }
    }
}

/// Validates `value` against `schema`. Returns `Ok(())` when valid or a non-empty list of errors.
pub fn validate(schema: &Value, value: &Value) -> Result<(), Vec<SchemaValidationError>> {
    let mut errors = Vec::new();
    validate_node(schema, schema, value, "", 0, &mut errors);
    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors)
    }
}

fn push_err(errors: &mut Vec<SchemaValidationError>, path: &str, message: impl Into<String>) {
    if errors.len() < MAX_VALIDATION_ERRORS {
        errors.push(SchemaValidationError {
            path: if path.is_empty() {
                "/".to_string()
            } else {
                path.to_string()
            },
            message: message.into(),
        });
    }
}

fn join_path(base: &str, segment: &str) -> String {
    let escaped = segment.replace('~', "~0").replace('/', "~1");
    if base.is_empty() {
        format!("/{escaped}")
    } else {
        format!("{base}/{escaped}")
    }
}

fn resolve_local_ref<'a>(root: &'a Value, reference: &str) -> Option<&'a Value> {
    let pointer = reference.strip_prefix('#')?;
    if pointer.is_empty() {
        return Some(root);
    }
    let rest = pointer.strip_prefix('/')?;
    let mut cur = root;
    for raw_seg in rest.split('/') {
        let seg = raw_seg.replace("~1", "/").replace("~0", "~");
        cur = match cur {
            Value::Object(map) => map.get(&seg)?,
            Value::Array(arr) => arr.get(seg.parse::<usize>().ok()?)?,
            _ => return None,
        };
    }
    Some(cur)
}

/// Maximum exact IEEE-754 integer magnitude (`2^53 - 1`) accepted when an integer is encoded as f64.
pub const MAX_SAFE_JSON_INT_F64: f64 = 9_007_199_254_740_991.0;

fn is_json_integer(v: &Value) -> bool {
    match v {
        Value::Number(n) => {
            if n.is_i64() || n.is_u64() {
                return true;
            }
            n.as_f64().is_some_and(|f| {
                f.is_finite() && f.fract() == 0.0 && f.abs() <= MAX_SAFE_JSON_INT_F64
            })
        }
        _ => false,
    }
}

fn json_values_equal(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(na), Value::Number(nb)) => {
            if na == nb {
                return true;
            }
            if let (Some(ia), Some(ib)) = (na.as_i64(), nb.as_i64()) {
                return ia == ib;
            }
            if let (Some(ua), Some(ub)) = (na.as_u64(), nb.as_u64()) {
                return ua == ub;
            }
            match (na.as_f64(), nb.as_f64()) {
                (Some(fa), Some(fb)) => fa == fb,
                _ => false,
            }
        }
        (Value::Array(aa), Value::Array(ab)) => {
            aa.len() == ab.len()
                && aa
                    .iter()
                    .zip(ab.iter())
                    .all(|(x, y)| json_values_equal(x, y))
        }
        (Value::Object(oa), Value::Object(ob)) => {
            oa.len() == ob.len()
                && oa
                    .iter()
                    .all(|(k, va)| ob.get(k).is_some_and(|vb| json_values_equal(va, vb)))
        }
        _ => a == b,
    }
}

fn matches_type(expected: &str, value: &Value) -> bool {
    match expected {
        "object" => value.is_object(),
        "array" => value.is_array(),
        "string" => value.is_string(),
        "integer" => is_json_integer(value),
        "number" => value.is_number(),
        "boolean" => value.is_boolean(),
        "null" => value.is_null(),
        _ => false,
    }
}

fn validate_node(
    root: &Value,
    schema: &Value,
    value: &Value,
    path: &str,
    depth: usize,
    errors: &mut Vec<SchemaValidationError>,
) {
    if errors.len() >= MAX_VALIDATION_ERRORS {
        return;
    }
    if depth > MAX_SCHEMA_DEPTH {
        push_err(
            errors,
            path,
            format!("JSON Schema 검증 깊이 상한({MAX_SCHEMA_DEPTH})을 초과했습니다."),
        );
        return;
    }

    if let Some(flag) = schema.as_bool() {
        if !flag {
            push_err(errors, path, "허용되지 않는 값입니다.");
        }
        return;
    }

    let Some(obj) = schema.as_object() else {
        push_err(errors, path, "유효하지 않은 스키마 정의입니다.");
        return;
    };

    if let Some(ref_str) = obj.get("$ref").and_then(Value::as_str) {
        match resolve_local_ref(root, ref_str) {
            Some(target) => validate_node(root, target, value, path, depth + 1, errors),
            None => push_err(
                errors,
                path,
                format!("해석할 수 없는 $ref 참조입니다: {ref_str}"),
            ),
        }
        return;
    }

    if let Some(type_spec) = obj.get("type") {
        let ok = match type_spec {
            Value::String(expected) => matches_type(expected, value),
            Value::Array(list) => list
                .iter()
                .filter_map(Value::as_str)
                .any(|expected| matches_type(expected, value)),
            _ => false,
        };
        if !ok {
            push_err(
                errors,
                path,
                format!("형식이 맞지 않습니다(기대: {type_spec})."),
            );
            return;
        }
    }

    if let Some(Value::Array(allowed)) = obj.get("enum") {
        if !allowed
            .iter()
            .any(|candidate| json_values_equal(candidate, value))
        {
            push_err(errors, path, "허용된 열거값(enum) 목록에 없는 값입니다.");
        }
    }

    if let Some(s) = value.as_str() {
        let len = s.chars().count();
        if let Some(min_len) = obj.get("minLength").and_then(Value::as_u64) {
            if (len as u64) < min_len {
                push_err(
                    errors,
                    path,
                    format!("문자열 길이가 최소값({min_len})보다 짧습니다."),
                );
            }
        }
        if let Some(max_len) = obj.get("maxLength").and_then(Value::as_u64) {
            if (len as u64) > max_len {
                push_err(
                    errors,
                    path,
                    format!("문자열 길이가 최대값({max_len})을 초과했습니다."),
                );
            }
        }
    }

    if let Some(num) = value.as_f64() {
        if !num.is_finite() {
            push_err(errors, path, "유한한 숫자만 허용됩니다.");
        } else {
            if let Some(min) = obj.get("minimum").and_then(Value::as_f64) {
                if num < min {
                    push_err(errors, path, format!("값이 최소값({min})보다 작습니다."));
                }
            }
            if let Some(max) = obj.get("maximum").and_then(Value::as_f64) {
                if num > max {
                    push_err(errors, path, format!("값이 최대값({max})보다 큽니다."));
                }
            }
            if let Some(ex_min) = obj.get("exclusiveMinimum").and_then(Value::as_f64) {
                if num <= ex_min {
                    push_err(errors, path, format!("값은 {ex_min}보다 커야 합니다."));
                }
            }
            if let Some(ex_max) = obj.get("exclusiveMaximum").and_then(Value::as_f64) {
                if num >= ex_max {
                    push_err(errors, path, format!("값은 {ex_max}보다 작아야 합니다."));
                }
            }
        }
    }

    if let Some(arr) = value.as_array() {
        if let Some(min_items) = obj.get("minItems").and_then(Value::as_u64) {
            if (arr.len() as u64) < min_items {
                push_err(
                    errors,
                    path,
                    format!("배열 원소 수가 최소값({min_items})보다 적습니다."),
                );
            }
        }
        if let Some(max_items) = obj.get("maxItems").and_then(Value::as_u64) {
            if (arr.len() as u64) > max_items {
                push_err(
                    errors,
                    path,
                    format!("배열 원소 수가 최대값({max_items})을 초과했습니다."),
                );
            }
        }
        if let Some(item_schema) = obj.get("items") {
            for (idx, item) in arr.iter().enumerate() {
                if errors.len() >= MAX_VALIDATION_ERRORS {
                    break;
                }
                let child_path = join_path(path, &idx.to_string());
                validate_node(root, item_schema, item, &child_path, depth + 1, errors);
            }
        }
    }

    if let Some(map) = value.as_object() {
        if let Some(Value::Array(req_fields)) = obj.get("required") {
            for field in req_fields.iter().filter_map(Value::as_str) {
                if !map.contains_key(field) {
                    let child_path = join_path(path, field);
                    push_err(errors, &child_path, "필수 속성이 누락되었습니다.");
                }
            }
        }
        let props = obj.get("properties").and_then(Value::as_object);
        let additional = obj.get("additionalProperties");
        for (key, val) in map {
            if errors.len() >= MAX_VALIDATION_ERRORS {
                break;
            }
            let child_path = join_path(path, key);
            if let Some(prop_schema) = props.and_then(|p| p.get(key)) {
                validate_node(root, prop_schema, val, &child_path, depth + 1, errors);
            } else if let Some(add_schema) = additional {
                match add_schema {
                    Value::Bool(true) => {}
                    Value::Bool(false) => {
                        push_err(errors, &child_path, "스키마에 정의되지 않은 속성입니다.");
                    }
                    other => {
                        validate_node(root, other, val, &child_path, depth + 1, errors);
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn validates_required_types_ranges_and_additional_properties() {
        let schema = json!({
            "type": "object",
            "properties": {
                "start": { "type": "integer", "minimum": 0 },
                "count": { "type": "integer", "minimum": 1, "maximum": 20 },
                "mode": { "type": "string", "enum": ["ask", "edit"] },
                "tags": { "type": "array", "minItems": 1, "items": { "type": "string", "minLength": 1 } }
            },
            "required": ["start", "count"],
            "additionalProperties": false
        });

        assert!(validate(&schema, &json!({ "start": 0, "count": 5 })).is_ok());
        assert!(validate(
            &schema,
            &json!({ "start": 0, "count": 5, "mode": "ask", "tags": ["a"] })
        )
        .is_ok());

        // Missing required field
        let err = validate(&schema, &json!({ "start": 0 })).unwrap_err();
        assert_eq!(err[0].path, "/count");

        // Float rejected for integer
        let err = validate(&schema, &json!({ "start": 1.5, "count": 2 })).unwrap_err();
        assert_eq!(err[0].path, "/start");

        // Out of range
        let err = validate(&schema, &json!({ "start": -1, "count": 25 })).unwrap_err();
        assert_eq!(err.len(), 2);

        // Unknown additional property rejected
        let err = validate(&schema, &json!({ "start": 0, "count": 1, "extra": true })).unwrap_err();
        assert_eq!(err[0].path, "/extra");

        // Invalid enum and empty array
        let err = validate(
            &schema,
            &json!({ "start": 0, "count": 1, "mode": "admin", "tags": [] }),
        )
        .unwrap_err();
        assert_eq!(err.len(), 2);
    }

    #[test]
    fn resolves_local_defs_ref_and_guards_cyclic_ref() {
        let schema = json!({
            "$defs": {
                "Item": {
                    "type": "object",
                    "properties": { "name": { "type": "string", "minLength": 1 } },
                    "required": ["name"],
                    "additionalProperties": false
                }
            },
            "type": "object",
            "properties": { "item": { "$ref": "#/$defs/Item" } },
            "required": ["item"]
        });
        assert!(validate(&schema, &json!({ "item": { "name": "ok" } })).is_ok());
        assert!(validate(&schema, &json!({ "item": { "name": "" } })).is_err());

        let cyclic = json!({
            "$defs": { "Loop": { "$ref": "#/$defs/Loop" } },
            "$ref": "#/$defs/Loop"
        });
        let err = validate(&cyclic, &json!({})).unwrap_err();
        assert!(err[0].message.contains("깊이 상한"));
    }

    #[test]
    fn enforces_exact_safe_integer_floats_and_numeric_enum_equality() {
        let schema = json!({
            "type": "object",
            "properties": {
                "start": { "type": "integer", "minimum": 0 },
                "level": { "type": "integer", "enum": [1, 2, 3] }
            },
            "required": ["start"],
            "additionalProperties": false
        });
        // Exact integral float within safe IEEE-754 range is accepted
        assert!(validate(&schema, &json!({ "start": 2.0, "level": 2.0 })).is_ok());
        // Astronomical float loses integer precision -> rejected
        assert!(validate(&schema, &json!({ "start": 1e30 })).is_err());
        // Fractional float -> rejected
        assert!(validate(&schema, &json!({ "start": 2.25 })).is_err());
    }
}
