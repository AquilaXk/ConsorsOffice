//! Pages IWA package assembler: component streams (`Index/<Name>.iwa`), cross-component metadata
//! (`Index/Metadata.iwa`, `TSP.PackageMetadata`), binary attachments (`Data/<name>`), identity
//! files (`Metadata/*`), and Stored ZIP container output.

use std::collections::{BTreeMap, BTreeSet};

use super::frame::{chunks, stream, Record};
use super::identity::{properties, uuid};
use super::refs::classify;
use super::wire::{bytes, encode, is_ascending, msg, string, varint, Fld};
use crate::pages_iwa::{MAX_DOCUMENT_BYTES, MAX_IWA_FILE_BYTES};
use crate::pages_schema::ty;
use crate::{ConsorsOfficeError, ZipArchiveCodec};

/// Object identifier of the document root (`TP.DocumentArchive`) and the `Document` component.
pub(super) const ROOT: u64 = 1;
/// Object identifier of `TSP.PackageMetadata` in `Index/Metadata.iwa`.
const PACKAGE_METADATA: u64 = 2;
/// Object identifier of `TSP.DocumentMetadata` in `Index/DocumentMetadata.iwa`.
const DOCUMENT_METADATA: u64 = 71;
/// First dynamically allocated object identifier (strictly above fixed identifiers).
const FIRST_IDENTIFIER: u64 = 1000;

/// Type identifier for `TSP.DocumentMetadata`.
const TYPE_DOCUMENT_METADATA: u32 = 11011;

/// Packed `[2, 0, 0]` version vector used in `ComponentInfo` (4, 5) and `PackageMetadata` (5).
const COMPONENT_VERSION: [u8; 3] = [2, 0, 0];
/// Packed `[26, 3, 1]` package version vector written to `PackageMetadata` field 7.
const PACKAGE_VERSION: [u8; 3] = [26, 3, 1];
/// Format generation identifier written to `PackageMetadata` field 8 and `ComponentInfo` field 12.
const FORMAT_GENERATION: u64 = 835;

/// Opaque handle to a component inside a [`Blueprint`].
#[derive(Clone, Copy)]
pub(super) struct ComponentId(usize);

struct ObjectEntry {
    record: Record,
    /// All referenced object identifiers (strong and weak) for validation and cross-component indexing.
    refers_to: BTreeSet<u64>,
}

struct Component {
    id: u64,
    name: &'static str,
    always_loaded: bool,
    entries: Vec<ObjectEntry>,
}

/// In-memory Pages package builder enforcing ascending field order, referential integrity, and
/// fail-closed size budgets.
pub(super) struct Blueprint {
    components: Vec<Component>,
    data_files: Vec<(u64, String, Vec<u8>)>,
    next_id: u64,
}

fn write_error(detail: String) -> ConsorsOfficeError {
    ConsorsOfficeError::CorruptedContainer(format!("Pages 쓰기: {detail}"))
}

fn budget_exceeded(detail: &str) -> ConsorsOfficeError {
    ConsorsOfficeError::ResourceBudgetExceeded(format!("Pages 쓰기: {detail}"))
}

impl Blueprint {
    /// Creates a package blueprint containing the required `Document` and `DocumentMetadata` components.
    pub(super) fn new() -> Self {
        Self {
            components: vec![
                Component {
                    id: ROOT,
                    name: "Document",
                    always_loaded: false,
                    entries: Vec::new(),
                },
                Component {
                    id: DOCUMENT_METADATA,
                    name: "DocumentMetadata",
                    always_loaded: true,
                    entries: Vec::new(),
                },
            ],
            data_files: Vec::new(),
            next_id: FIRST_IDENTIFIER,
        }
    }

    pub(super) fn document(&self) -> ComponentId {
        ComponentId(0)
    }

    /// Allocates a fresh unique object identifier.
    pub(super) fn allocate(&mut self) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        id
    }

    /// Registers a new component rooted at a freshly allocated identifier.
    pub(super) fn component(&mut self, name: &'static str) -> (ComponentId, u64) {
        let id = self.allocate();
        self.components.push(Component {
            id,
            name,
            always_loaded: false,
            entries: Vec::new(),
        });
        (ComponentId(self.components.len() - 1), id)
    }

    /// Inserts an object with explicit `id` into `component`, rejecting out-of-order fields.
    pub(super) fn put(
        &mut self,
        component: ComponentId,
        id: u64,
        type_id: u32,
        fields: &[Fld],
    ) -> Result<(), ConsorsOfficeError> {
        if !is_ascending(fields) {
            return Err(write_error(format!(
                "객체 {id}(형식 {type_id})의 필드 순서가 올바르지 않습니다"
            )));
        }
        let refs = classify(type_id, fields);
        self.components[component.0].entries.push(ObjectEntry {
            record: Record {
                id,
                type_id,
                payload: encode(fields),
                owned: refs.strong.into_iter().collect(),
            },
            refers_to: refs.all,
        });
        Ok(())
    }

    /// Allocates an identifier and inserts the object into `component`.
    pub(super) fn add(
        &mut self,
        component: ComponentId,
        type_id: u32,
        fields: &[Fld],
    ) -> Result<u64, ConsorsOfficeError> {
        let id = self.allocate();
        self.put(component, id, type_id, fields)?;
        Ok(id)
    }

    /// Registers a binary asset to be stored at `Data/<name>` and returns its `DataInfo` identifier.
    pub(super) fn add_data(&mut self, name: String, data: Vec<u8>) -> u64 {
        let id = self.allocate();
        self.data_files.push((id, name, data));
        id
    }

    /// Validates all references, builds `Index/Metadata.iwa`, enforces size budgets, and packs a
    /// Stored ZIP archive.
    pub(super) fn finish(mut self) -> Result<Vec<u8>, ConsorsOfficeError> {
        let metadata_comp = ComponentId(
            self.components
                .iter()
                .position(|c| c.id == DOCUMENT_METADATA)
                .unwrap_or(1),
        );
        self.put(
            metadata_comp,
            DOCUMENT_METADATA,
            TYPE_DOCUMENT_METADATA,
            &[varint(1, 0)],
        )?;

        let home: BTreeMap<u64, u64> = self
            .components
            .iter()
            .flat_map(|c| c.entries.iter().map(move |e| (e.record.id, c.id)))
            .collect();
        for component in &self.components {
            for entry in &component.entries {
                if let Some(target) = entry.refers_to.iter().find(|t| !home.contains_key(t)) {
                    return Err(write_error(format!(
                        "객체 {}가 없는 객체 {target}를 참조합니다",
                        entry.record.id
                    )));
                }
            }
        }

        let index_record = self.build_package_metadata(&home)?;
        let mut zip_entries: Vec<(String, Vec<u8>)> =
            Vec::with_capacity(self.components.len() + self.data_files.len() + 3);
        let mut total_bytes = 0usize;

        for component in &mut self.components {
            // Each component stream begins with its root object, then remaining objects ascending.
            let root_id = component.id;
            component
                .entries
                .sort_by_key(|e| (e.record.id != root_id, e.record.id));
            let records: Vec<&Record> = component.entries.iter().map(|e| &e.record).collect();
            let stream_len = push_iwa_stream(&mut zip_entries, component.name, &records)?;
            total_bytes = charge_doc_budget(total_bytes, stream_len)?;
        }

        let meta_len = push_iwa_stream(&mut zip_entries, "Metadata", &[&index_record])?;
        total_bytes = charge_doc_budget(total_bytes, meta_len)?;

        for (_, name, data) in self.data_files {
            total_bytes = charge_doc_budget(total_bytes, data.len())?;
            zip_entries.push((format!("Data/{name}"), data));
        }

        let (plist, identifier) = properties()?;
        zip_entries.push(("Metadata/DocumentIdentifier".to_string(), identifier));
        zip_entries.push(("Metadata/Properties.plist".to_string(), plist));

        // Pages packages expect uncompressed (Stored) ZIP entries.
        ZipArchiveCodec::pack(&zip_entries)
    }

    /// Constructs `TSP.PackageMetadata` (11006) indexing all components, external cross-references,
    /// and `Data/` assets.
    fn build_package_metadata(
        &self,
        home: &BTreeMap<u64, u64>,
    ) -> Result<Record, ConsorsOfficeError> {
        let highest = home
            .keys()
            .copied()
            .max()
            .unwrap_or(DOCUMENT_METADATA)
            .max(self.next_id);
        let mut fields = vec![
            varint(1, highest),
            msg(2, vec![string(2, &uuid()), varint(3, 0)]),
        ];

        for component in &self.components {
            let mut info = vec![
                varint(1, component.id),
                string(2, component.name),
                bytes(4, COMPONENT_VERSION.to_vec()),
                bytes(5, COMPONENT_VERSION.to_vec()),
            ];

            // Collect targets residing in other components (excluding always-open Document/Metadata roots).
            let mut external = BTreeSet::new();
            for entry in &component.entries {
                for &target in &entry.refers_to {
                    let owner = home[&target];
                    if owner != component.id && target != ROOT && target != DOCUMENT_METADATA {
                        external.insert(target);
                    }
                }
            }
            for target in external {
                let owner = home[&target];
                // Short form `{ 1: owner }` for another component's root; `{ 1: owner, 2: target }` otherwise.
                info.push(msg(
                    6,
                    if target == owner {
                        vec![varint(1, owner)]
                    } else {
                        vec![varint(1, owner), varint(2, target)]
                    },
                ));
            }

            info.push(varint(10, 0));
            info.push(varint(12, FORMAT_GENERATION));
            if component.always_loaded {
                info.push(varint(21, 1));
            }
            fields.push(msg(3, info));
        }

        for (id, name, _) in &self.data_files {
            fields.push(msg(
                4,
                vec![varint(1, *id), string(3, name), string(4, name)],
            ));
        }
        fields.push(bytes(5, COMPONENT_VERSION.to_vec()));
        fields.push(bytes(7, PACKAGE_VERSION.to_vec()));
        fields.push(varint(8, FORMAT_GENERATION));

        if !is_ascending(&fields) {
            return Err(write_error(
                "구성 요소 목록의 필드 순서가 올바르지 않습니다".to_string(),
            ));
        }
        Ok(Record {
            id: PACKAGE_METADATA,
            type_id: ty::PACKAGE_METADATA,
            payload: encode(&fields),
            owned: Vec::new(),
        })
    }
}

fn charge_doc_budget(current: usize, add: usize) -> Result<usize, ConsorsOfficeError> {
    current
        .checked_add(add)
        .filter(|&sum| sum <= MAX_DOCUMENT_BYTES)
        .ok_or_else(|| budget_exceeded("문서 전체 크기 한도 초과"))
}

fn push_iwa_stream(
    out: &mut Vec<(String, Vec<u8>)>,
    name: &str,
    records: &[&Record],
) -> Result<usize, ConsorsOfficeError> {
    let raw = stream(records.iter().copied());
    if raw.len() > MAX_IWA_FILE_BYTES {
        return Err(budget_exceeded(".iwa 파일 크기 한도 초과"));
    }
    let len = raw.len();
    out.push((format!("Index/{name}.iwa"), chunks(&raw)?));
    Ok(len)
}
