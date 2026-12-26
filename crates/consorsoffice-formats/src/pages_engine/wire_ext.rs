//! Typed read helpers over `pgx2_wire::{ArchiveObject, RawMessage}` and an O(1) object index.

use pgx2::pgx2_wire::{decode_reference, ArchiveObject, FieldValue, ObjectId, RawMessage};

use crate::fast_map::{FastU64Map, FastU64Set};
use crate::ConsorsOfficeError;

use super::map_wire_error;

/// Object index over decoded `pgx2_wire::ArchiveObject` values keyed by `u64` archive ID.
pub(crate) struct ObjectIndex<'a> {
    pub(crate) objects: FastU64Map<&'a ArchiveObject>,
}

impl<'a> ObjectIndex<'a> {
    pub(crate) fn from_slice(all: &'a [ArchiveObject]) -> Self {
        let mut objects = FastU64Map::with_capacity_and_hasher(
            all.len(),
            crate::fast_map::FastU64BuildHasher::default(),
        );
        for obj in all {
            objects.insert(obj.id.0, obj);
        }
        Self { objects }
    }

    #[inline]
    pub(crate) fn get(&self, id: u64) -> Option<&'a ArchiveObject> {
        self.objects.get(&id).copied()
    }

    #[inline]
    pub(crate) fn get_typed(&self, id: u64, type_id: u32) -> Option<&'a ArchiveObject> {
        self.get(id).filter(|o| o.primary_type() == Some(type_id))
    }

    /// Follows a parent chain from `start`, stopping on repeated ID, missing object, or `max_depth`.
    pub(crate) fn chain(
        &self,
        start: u64,
        max_depth: usize,
        parent_of: impl Fn(&ArchiveObject) -> Option<u64>,
    ) -> Vec<u64> {
        let mut seen = [0u64; 16];
        let mut seen_len = 0usize;
        let mut spill: Option<FastU64Set> = None;
        let mut out = Vec::new();
        let mut cur = Some(start);
        while let Some(id) = cur {
            if out.len() > max_depth {
                break;
            }
            let already_seen = if let Some(set) = &mut spill {
                !set.insert(id)
            } else if seen[..seen_len].contains(&id) {
                true
            } else if seen_len < seen.len() {
                seen[seen_len] = id;
                seen_len += 1;
                false
            } else {
                let mut set: FastU64Set = seen.into_iter().collect();
                let dup = !set.insert(id);
                spill = Some(set);
                dup
            };
            if already_seen {
                break;
            }
            let Some(obj) = self.get(id) else {
                break;
            };
            out.push(id);
            cur = parent_of(obj);
        }
        out
    }

    /// Builds a `BTreeMap<ObjectId, &ArchiveObject>` view for `pgx2_model` APIs.
    pub(crate) fn to_btree(&self) -> std::collections::BTreeMap<ObjectId, &'a ArchiveObject> {
        self.objects
            .iter()
            .map(|(&id, &obj)| (ObjectId(id), obj))
            .collect()
    }
}

/// Decodes a `TSP.Reference` message at `field` into its `u64` identifier.
#[inline]
pub(crate) fn msg_ref(msg: &RawMessage, field: u32) -> Option<u64> {
    msg.get_bytes(field)
        .and_then(|b| decode_reference(b).ok())
        .map(|oid| oid.0)
}

#[inline]
pub(crate) fn decode_ref_bytes(raw: &[u8]) -> Option<u64> {
    decode_reference(raw).ok().map(|oid| oid.0)
}

/// Reads an embedded sub-message at `field`.
pub(crate) fn msg_sub(
    msg: &RawMessage,
    field: u32,
) -> Result<Option<RawMessage>, ConsorsOfficeError> {
    match msg.get_bytes(field) {
        Some(b) => Ok(Some(RawMessage::decode(b).map_err(map_wire_error)?)),
        None => Ok(None),
    }
}

/// Reads all repeated embedded sub-messages at `field`.
pub(crate) fn msg_subs(
    msg: &RawMessage,
    field: u32,
) -> Result<Vec<RawMessage>, ConsorsOfficeError> {
    let raw = msg.get_all_bytes(field);
    let mut out = Vec::with_capacity(raw.len());
    for bytes in raw {
        out.push(RawMessage::decode(bytes).map_err(map_wire_error)?);
    }
    Ok(out)
}

/// Reads an `f32` or `f64` field as `f32`.
#[inline]
pub(crate) fn msg_f32_any(msg: &RawMessage, field: u32) -> Option<f32> {
    msg.get_f32(field)
        .or_else(|| msg.get_f64(field).map(|v| v as f32))
}

/// Concatenates repeated UTF-8 text chunks at `field`.
pub(crate) fn msg_text(msg: &RawMessage, field: u32) -> Result<String, ConsorsOfficeError> {
    let chunks = msg.get_all_bytes(field);
    let total: usize = chunks.iter().map(|c| c.len()).sum();
    let mut out = String::with_capacity(total);
    for c in chunks {
        let s = std::str::from_utf8(c).map_err(|_| {
            ConsorsOfficeError::CorruptedContainer(
                "Pages 텍스트가 올바른 UTF-8이 아닙니다.".to_string(),
            )
        })?;
        out.push_str(s);
    }
    Ok(out)
}

/// Reads a single UTF-8 string field if valid UTF-8.
pub(crate) fn msg_opt_string(msg: &RawMessage, field: u32) -> Option<String> {
    msg.get_str(field).ok().flatten().map(ToString::to_string)
}

/// Reads all unpacked or packed varints at `field` (capped at `1_000_000` elements).
pub(crate) fn msg_repeated_varints(msg: &RawMessage, field: u32) -> Vec<u64> {
    const MAX_PACKED: usize = 1_000_000;
    let mut out = Vec::new();
    for f in &msg.fields {
        if f.field_number != field {
            continue;
        }
        match &f.value {
            FieldValue::Varint(v) => {
                if out.len() < MAX_PACKED {
                    out.push(*v);
                }
            }
            FieldValue::LengthDelimited(bytes) => {
                let mut pos = 0usize;
                while pos < bytes.len() && out.len() < MAX_PACKED {
                    let mut val = 0u64;
                    let mut shift = 0u32;
                    let mut done = false;
                    while pos < bytes.len() && shift < 64 {
                        let b = bytes[pos];
                        pos += 1;
                        val |= u64::from(b & 0x7F) << shift;
                        if b & 0x80 == 0 {
                            done = true;
                            break;
                        }
                        shift += 7;
                    }
                    if done {
                        out.push(val);
                    } else {
                        break;
                    }
                }
            }
            _ => {}
        }
    }
    out
}

/// Sorted `(utf16_index, Option<value>)` attribute table for O(log N) lookups.
#[derive(Default)]
pub(crate) struct AttrTable {
    entries: Vec<(u64, Option<u64>)>,
}

impl AttrTable {
    /// Parses an object attribute table (`entries { 1: index, 2: ref }`).
    pub(crate) fn parse_refs(
        storage_msg: &RawMessage,
        field: u32,
    ) -> Result<Self, ConsorsOfficeError> {
        Self::parse_with(storage_msg, field, |e| msg_ref(e, 2))
    }

    /// Parses a varint attribute table (`entries { 1: index, 2: value }`).
    pub(crate) fn parse_values(
        storage_msg: &RawMessage,
        field: u32,
    ) -> Result<Self, ConsorsOfficeError> {
        Self::parse_with(storage_msg, field, |e| e.get_varint(2))
    }

    fn parse_with(
        storage_msg: &RawMessage,
        field: u32,
        value_of: impl Fn(&RawMessage) -> Option<u64>,
    ) -> Result<Self, ConsorsOfficeError> {
        let mut entries = Vec::new();
        if let Some(tbl) = msg_sub(storage_msg, field)? {
            for e in msg_subs(&tbl, 1)? {
                let idx = e.get_varint(1).ok_or_else(|| {
                    ConsorsOfficeError::CorruptedContainer(
                        "Pages 문서: 속성 표 항목에 위치가 없습니다".to_string(),
                    )
                })?;
                entries.push((idx, value_of(&e)));
            }
        }
        entries.sort_by_key(|(i, _)| *i);
        Ok(Self { entries })
    }

    pub(crate) fn from_entries(mut entries: Vec<(u64, Option<u64>)>) -> Self {
        entries.sort_by_key(|(i, _)| *i);
        Self { entries }
    }

    pub(crate) fn at(&self, idx: u64) -> Option<u64> {
        let n = self.entries.partition_point(|(i, _)| *i <= idx);
        n.checked_sub(1).and_then(|k| self.entries[k].1)
    }

    pub(crate) fn exact(&self, idx: u64) -> Option<u64> {
        self.entries
            .binary_search_by_key(&idx, |(i, _)| *i)
            .ok()
            .and_then(|k| self.entries[k].1)
    }

    pub(crate) fn boundaries_after(&self, start: u64) -> impl Iterator<Item = u64> + '_ {
        let first = self.entries.partition_point(|(i, _)| *i <= start);
        self.entries[first..].iter().map(|(i, _)| *i)
    }
}
