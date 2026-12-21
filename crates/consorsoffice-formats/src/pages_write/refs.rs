//! Ownership classification for `MessageInfo.object_references`.
//!
//! Protobuf `TSP.Reference` payloads carry only `{ 1: target_id }` and do not distinguish strong
//! ownership links from back-pointers or metadata pointers. IWA readers resolve strong references
//! from `MessageInfo.object_references` (field 5). Every reference path not listed in
//! [`WEAK_PATHS`] is treated as strong and emitted in `object_references`.

use std::collections::BTreeSet;

use super::wire::{for_each_reference, Fld};

/// Sorted `(message_type_id, field_path)` table of non-owning (weak) reference paths across the
/// 11 archive object types (`401, 2001, 2021..=2025, 3016, 6004, 10001, 11006`) that contain weak
/// back-pointers or stylesheet links.
const WEAK_PATHS: &[(u32, &[u32])] = &[
    (401, &[1]),
    (401, &[5, 1]),
    (401, &[5, 2]),
    (401, &[8, 1]),
    (401, &[8, 3, 2]),
    (401, &[14, 1]),
    (401, &[14, 3, 2]),
    (2001, &[2]),
    (2001, &[5, 1]),
    (2001, &[8, 1]),
    (2001, &[11, 1]),
    (2001, &[19, 1]),
    (2001, &[20, 1]),
    (2021, &[1, 5]),
    (2021, &[11]),
    (2022, &[1, 5]),
    (2022, &[11]),
    (2022, &[12]),
    (2023, &[1, 5]),
    (2024, &[1, 5]),
    (2024, &[11, 7, 1]),
    (2025, &[1, 1, 5]),
    (2025, &[11]),
    (2025, &[11, 4, 1]),
    (3016, &[1, 5]),
    (6004, &[1, 5]),
    (10001, &[1, 4]),
    (11006, &[3, 6]),
];

/// Reference sets extracted from a single archive object payload.
pub(super) struct Refs {
    /// Every target object identifier referenced anywhere in the payload.
    pub all: BTreeSet<u64>,
    /// Subset of `all` that this object strongly owns (`MessageInfo.object_references`).
    pub strong: BTreeSet<u64>,
}

/// Classifies all [`super::wire::Val::Ref`] targets in `fields` into `all` and `strong`.
pub(super) fn classify(type_id: u32, fields: &[Fld]) -> Refs {
    let mut refs = Refs {
        all: BTreeSet::new(),
        strong: BTreeSet::new(),
    };
    for_each_reference(fields, &mut |path, target| {
        refs.all.insert(target);
        if WEAK_PATHS.binary_search(&(type_id, path)).is_err() {
            refs.strong.insert(target);
        }
    });
    refs
}

#[cfg(test)]
mod tests {
    use super::super::wire::{msg, reference};
    use super::*;

    #[test]
    fn weak_path_table_is_strictly_sorted() {
        assert!(WEAK_PATHS.windows(2).all(|pair| pair[0] < pair[1]));
    }

    #[test]
    fn style_owns_parent_but_not_stylesheet() {
        let fields = [msg(1, vec![reference(3, 7), reference(5, 9)])];
        let refs = classify(2022, &fields);
        assert_eq!(refs.all, BTreeSet::from([7, 9]));
        assert_eq!(refs.strong, BTreeSet::from([7]));
    }

    #[test]
    fn cell_style_back_reference_to_stylesheet_is_weak() {
        let fields = [msg(1, vec![reference(3, 42), reference(5, 9)])];
        let refs = classify(6004, &fields);
        assert_eq!(refs.all, BTreeSet::from([9, 42]));
        assert_eq!(refs.strong, BTreeSet::from([42]));
    }
}
