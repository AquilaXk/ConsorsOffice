use super::*;
use std::time::Instant;

fn payload_text(blob: &str) -> String {
    serde_json::json!({ "blob": blob }).to_string()
}

fn save_at(base: &Path, id: &str, saved_at: u64, payload: &str, now_ms: u64) -> RecoveryMeta {
    save_in_dir_with_replace_at(
        base,
        SaveSnapshotRequest {
            id,
            module: "DOC",
            title: "문서",
            saved_at,
            payload_json: payload,
            replace_id: None,
        },
        now_ms,
    )
    .unwrap()
}

#[test]
fn list_and_save_only_check_backing_metadata_while_load_keeps_full_validation() {
    let dir = tempfile::tempdir().unwrap();
    let now = now_unix_ms();
    let meta = save_at(dir.path(), "same-size", now, &payload_text("valid"), now);
    let path = dir.path().join(STORE_DIR_NAME).join("same-size.json");
    let corrupt_same_size = vec![b'x'; meta.bytes];
    fs::write(&path, &corrupt_same_size).unwrap();

    // Listing keeps a regular file whose metadata matches the index without reading its contents.
    let listed = list_in_dir_at(dir.path(), now).unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].id, "same-size");
    assert!(path.exists());

    // Restore still parses and validates the snapshot contents.
    assert!(load_in_dir_at(dir.path(), "same-size", now).is_err());

    // Autosave filters existing entries by metadata only as well.
    let second = save_at(
        dir.path(),
        "second",
        now + 1,
        &payload_text("second"),
        now + 1,
    );
    assert_eq!(second.id, "second");
    let listed = list_in_dir_at(dir.path(), now + 1).unwrap();
    assert_eq!(listed.len(), 2);
    assert!(listed.iter().any(|entry| entry.id == "same-size"));
}

#[test]
fn list_prunes_metadata_invalid_backing_files() {
    let dir = tempfile::tempdir().unwrap();
    let now = now_unix_ms();
    let payload = payload_text("valid");
    save_at(dir.path(), "missing", now, &payload, now);
    save_at(dir.path(), "empty", now, &payload, now);
    let truncated = save_at(dir.path(), "truncated", now, &payload, now);
    let store = dir.path().join(STORE_DIR_NAME);
    fs::remove_file(store.join("missing.json")).unwrap();
    fs::write(store.join("empty.json"), b"").unwrap();
    fs::write(
        store.join("truncated.json"),
        vec![b' '; truncated.bytes.saturating_sub(1)],
    )
    .unwrap();

    assert!(list_in_dir_at(dir.path(), now).unwrap().is_empty());
    assert!(!store.join("missing.json").exists());
    assert!(!store.join("empty.json").exists());
    assert!(!store.join("truncated.json").exists());
}

#[cfg(unix)]
#[test]
fn list_rejects_symlinked_backing_file_even_with_matching_metadata() {
    let dir = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    let now = now_unix_ms();
    save_at(dir.path(), "linked", now, &payload_text("valid"), now);
    let store = dir.path().join(STORE_DIR_NAME);
    let real = target.path().join("real.json");
    fs::rename(store.join("linked.json"), &real).unwrap();
    std::os::unix::fs::symlink(&real, store.join("linked.json")).unwrap();

    assert!(list_in_dir_at(dir.path(), now).unwrap().is_empty());
    let link_meta = fs::symlink_metadata(store.join("linked.json")).unwrap();
    assert!(link_meta.file_type().is_symlink());
}

const BENCH_FILES: usize = 32;
const BENCH_BLOB_BYTES: usize = 3 * 1_048_576;
const BENCH_ITERATIONS: usize = 3;

#[test]
#[ignore = "manual measurement harness for PD-723 recovery listing"]
fn bench_list_recovery_metadata_pd723() {
    let dir = tempfile::tempdir().unwrap();
    let store = dir.path().join(STORE_DIR_NAME);
    fs::create_dir_all(&store).unwrap();
    let now = now_unix_ms();
    let blob = "a".repeat(BENCH_BLOB_BYTES);
    let payload = payload_text(&blob);
    let mut metas = Vec::with_capacity(BENCH_FILES);
    let mut total_bytes = 0usize;
    for i in 0..BENCH_FILES {
        let id = format!("bench-{i:02}");
        let saved_at = now - u64::try_from(i).unwrap();
        let record = RecoveryPayload {
            id: id.clone(),
            module: "DOC".to_string(),
            title: "bench".to_string(),
            saved_at,
            payload_json: payload.clone(),
        };
        let bytes = serde_json::to_vec(&record).unwrap();
        assert!(bytes.len() <= MAX_RECOVERY_FILE_BYTES);
        total_bytes += bytes.len();
        fs::write(store.join(format!("{id}.json")), &bytes).unwrap();
        metas.push(RecoveryMeta {
            id,
            module: "DOC".to_string(),
            title: "bench".to_string(),
            saved_at,
            bytes: bytes.len(),
        });
    }
    fs::write(
        store.join(INDEX_FILE_NAME),
        serde_json::to_vec(&metas).unwrap(),
    )
    .unwrap();
    assert_eq!(list_in_dir_at(dir.path(), now).unwrap().len(), BENCH_FILES);
    let start = Instant::now();
    for _ in 0..BENCH_ITERATIONS {
        assert_eq!(list_in_dir_at(dir.path(), now).unwrap().len(), BENCH_FILES);
    }
    let elapsed_ms = start.elapsed().as_secs_f64() * 1000.0;
    println!(
        "PD-723 recovery list: files={BENCH_FILES} total_bytes={total_bytes} iterations={BENCH_ITERATIONS} total_ms={elapsed_ms:.2} per_call_ms={:.2}",
        elapsed_ms / BENCH_ITERATIONS as f64
    );
}
