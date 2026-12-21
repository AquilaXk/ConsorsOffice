//! Minimal protobuf wire encoder for Pages IWA archive messages.
//!
//! Messages are represented as field trees ([`Fld`]) so object references remain typed
//! ([`Val::Ref`]) until serialization. This allows [`super::refs`] to classify strong and weak
//! references directly from the tree without re-parsing bytes, and [`is_ascending`] to verify
//! canonical ascending field order before writing.

/// Wire types defined by the protobuf binary encoding.
const WIRE_VARINT: u64 = 0;
const WIRE_FIXED64: u64 = 1;
const WIRE_LEN: u64 = 2;
const WIRE_FIXED32: u64 = 5;

/// Tag byte for field 1 (`identifier`) with varint wire type inside `TSP.Reference`.
const REF_ID_TAG: u8 = 0x08;

/// A single protobuf field value.
pub(super) enum Val {
    Varint(u64),
    /// 64-bit IEEE-754 floating-point value (`fixed64`).
    F64(f64),
    /// 32-bit IEEE-754 floating-point value (`fixed32`).
    F32(f32),
    /// Length-delimited payload (UTF-8 strings, raw bytes, or packed varints).
    Bytes(Vec<u8>),
    /// Nested length-delimited message.
    Msg(Vec<Fld>),
    /// Typed `TSP.Reference` message (`{ 1: identifier }`).
    Ref(u64),
}

/// A tagged protobuf field.
pub(super) struct Fld {
    pub number: u32,
    pub val: Val,
}

pub(super) fn varint(number: u32, value: u64) -> Fld {
    Fld {
        number,
        val: Val::Varint(value),
    }
}

pub(super) fn float(number: u32, value: f32) -> Fld {
    Fld {
        number,
        val: Val::F32(value),
    }
}

pub(super) fn double(number: u32, value: f64) -> Fld {
    Fld {
        number,
        val: Val::F64(value),
    }
}

pub(super) fn string(number: u32, text: &str) -> Fld {
    bytes(number, text.as_bytes().to_vec())
}

pub(super) fn bytes(number: u32, value: Vec<u8>) -> Fld {
    Fld {
        number,
        val: Val::Bytes(value),
    }
}

pub(super) fn msg(number: u32, fields: Vec<Fld>) -> Fld {
    Fld {
        number,
        val: Val::Msg(fields),
    }
}

pub(super) fn reference(number: u32, target: u64) -> Fld {
    Fld {
        number,
        val: Val::Ref(target),
    }
}

/// Returns the encoded byte length of a base-128 unsigned varint.
#[inline]
pub(super) fn varint_len(value: u64) -> usize {
    if value == 0 {
        1
    } else {
        ((63 - value.leading_zeros() as usize) / 7) + 1
    }
}

/// Encodes a slice of varints as a single length-delimited packed field.
pub(super) fn packed(number: u32, values: &[u64]) -> Fld {
    let cap: usize = values.iter().map(|&v| varint_len(v)).sum();
    let mut out = Vec::with_capacity(cap);
    for &value in values {
        write_varint(&mut out, value);
    }
    bytes(number, out)
}

/// Appends an unsigned 64-bit base-128 varint to `out`.
pub(super) fn write_varint(out: &mut Vec<u8>, mut value: u64) {
    while value >= 0x80 {
        out.push((value as u8 & 0x7F) | 0x80);
        value >>= 7;
    }
    out.push(value as u8);
}

/// Serializes `fields` into protobuf wire bytes in the exact order given.
pub(super) fn encode(fields: &[Fld]) -> Vec<u8> {
    let mut out = Vec::new();
    encode_into(fields, &mut out);
    out
}

fn encode_into(fields: &[Fld], out: &mut Vec<u8>) {
    for field in fields {
        let key = u64::from(field.number) << 3;
        match &field.val {
            Val::Varint(v) => {
                write_varint(out, key | WIRE_VARINT);
                write_varint(out, *v);
            }
            Val::F64(v) => {
                write_varint(out, key | WIRE_FIXED64);
                out.extend_from_slice(&v.to_le_bytes());
            }
            Val::F32(v) => {
                write_varint(out, key | WIRE_FIXED32);
                out.extend_from_slice(&v.to_le_bytes());
            }
            Val::Bytes(b) => {
                write_varint(out, key | WIRE_LEN);
                write_varint(out, b.len() as u64);
                out.extend_from_slice(b);
            }
            Val::Msg(inner) => {
                write_varint(out, key | WIRE_LEN);
                let body = encode(inner);
                write_varint(out, body.len() as u64);
                out.extend_from_slice(&body);
            }
            Val::Ref(id) => {
                write_varint(out, key | WIRE_LEN);
                let mut stack_buf = [0u8; 11];
                stack_buf[0] = REF_ID_TAG;
                let mut len = 1usize;
                let mut v = *id;
                while v >= 0x80 {
                    stack_buf[len] = (v as u8 & 0x7F) | 0x80;
                    v >>= 7;
                    len += 1;
                }
                stack_buf[len] = v as u8;
                len += 1;
                write_varint(out, len as u64);
                out.extend_from_slice(&stack_buf[..len]);
            }
        }
    }
}

/// Returns `true` when every message in the tree lists field numbers in non-decreasing order.
pub(super) fn is_ascending(fields: &[Fld]) -> bool {
    fields.windows(2).all(|w| w[0].number <= w[1].number)
        && fields.iter().all(|f| match &f.val {
            Val::Msg(inner) => is_ascending(inner),
            _ => true,
        })
}

/// Visits every [`Val::Ref`] leaf in `fields`, passing its field-number path (ending with the
/// holding field) and target object identifier to `visitor`.
pub(super) fn for_each_reference(fields: &[Fld], visitor: &mut impl FnMut(&[u32], u64)) {
    let mut path = Vec::with_capacity(8);
    walk_references(fields, &mut path, visitor);
}

fn walk_references(fields: &[Fld], path: &mut Vec<u32>, visitor: &mut impl FnMut(&[u32], u64)) {
    for field in fields {
        path.push(field.number);
        match &field.val {
            Val::Ref(id) => visitor(path, *id),
            Val::Msg(inner) => walk_references(inner, path, visitor),
            _ => {}
        }
        path.pop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reference_encodes_with_stack_buffer_for_small_and_max_ids() {
        assert_eq!(encode(&[reference(2, 300)]), [0x12, 0x03, 0x08, 0xAC, 0x02]);
        let max_encoded = encode(&[reference(1, u64::MAX)]);
        assert_eq!(max_encoded[0], 0x0A);
        assert_eq!(max_encoded[1], 11);
        assert_eq!(max_encoded[2], 0x08);
        assert_eq!(max_encoded.len(), 13);
    }

    #[test]
    fn ascending_check_validates_nested_messages() {
        assert!(is_ascending(&[
            varint(1, 0),
            msg(2, vec![varint(1, 1), varint(1, 2)]),
        ]));
        assert!(!is_ascending(&[varint(2, 0), varint(1, 0)]));
        assert!(!is_ascending(&[msg(1, vec![varint(3, 0), varint(2, 0)])]));
    }

    #[test]
    fn reference_walker_reports_exact_field_paths() {
        let tree = [
            msg(11, vec![msg(7, vec![reference(1, 9)])]),
            reference(2, 5),
        ];
        let mut found = Vec::new();
        for_each_reference(&tree, &mut |path, id| found.push((path.to_vec(), id)));
        assert_eq!(found, [(vec![11, 7, 1], 9), (vec![2], 5)]);
    }

    #[test]
    fn float_double_and_packed_encode() {
        assert_eq!(encode(&[float(3, 1.0)]), [0x1D, 0, 0, 0x80, 0x3F]);
        assert_eq!(
            encode(&[double(1, 1.0)]),
            [0x09, 0, 0, 0, 0, 0, 0, 0xF0, 0x3F]
        );
        assert_eq!(encode(&[packed(2, &[1, 0, 5])]), [0x12, 3, 1, 0, 5]);
        assert_eq!(varint_len(0), 1);
        assert_eq!(varint_len(127), 1);
        assert_eq!(varint_len(128), 2);
        assert_eq!(varint_len(u64::MAX), 10);
    }
}
