use super::*;
use serde_json::json;
use std::sync::atomic::{AtomicU64, Ordering};

static NEXT_FIXTURE: AtomicU64 = AtomicU64::new(0);

struct Fixture {
    root: PathBuf,
    source: PathBuf,
    cache: PathBuf,
    state: DashboardState,
}

impl Fixture {
    fn new() -> Self {
        let state = DashboardState::default();
        let root = env::temp_dir().join(format!(
            "chasing-plans-test-{}-{}",
            state.session,
            NEXT_FIXTURE.fetch_add(1, Ordering::Relaxed)
        ));
        let source = root.join("plans");
        fs::create_dir_all(&source).unwrap();
        Self {
            cache: root.join("config/plans-cache.json"),
            root,
            source,
            state,
        }
    }

    fn write_plan(&self, status: &str, note: &str) {
        let plan = json!({
            "schema_version": 2,
            "plan_id": "TEST",
            "title": "Test plan",
            "description": "Test description",
            "chat_title": "Test chat",
            "project": "chasing-plans",
            "repository": "chasing-plans",
            "status": status,
            "updated_at": "2026-12-04T00:00:00Z",
            "tasks": [{ "id": "task", "title": "Task", "description": "Description", "status": "todo", "note": note }]
        });
        fs::write(
            self.source.join("TEST.json"),
            serde_json::to_vec(&plan).unwrap(),
        )
        .unwrap();
    }

    fn poll(&mut self, version: Option<&str>) -> DashboardResponse {
        load_dashboard_state(&mut self.state, &self.source, &self.cache, version)
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[test]
fn archive_replacement_updates_plan_and_removes_staging_file() {
    let fixture = Fixture::new();
    fixture.write_plan("in_progress", "original");
    let path = fixture.source.join("TEST.json");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o640)).unwrap();
    }
    let mut document: serde_json::Value =
        serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    document["status"] = json!("cancelled");
    let contents = serde_json::to_vec(&document).unwrap();

    replace_archived_plan(&path, &contents).unwrap();

    assert_eq!(fs::read(&path).unwrap(), contents);
    assert_eq!(fs::read_dir(&fixture.source).unwrap().count(), 1);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o640
        );
    }
}

#[test]
fn archive_replacement_cleans_up_if_rename_fails() {
    let fixture = Fixture::new();
    let path = fixture.source.join("TEST.json");
    fs::create_dir(&path).unwrap();

    assert!(replace_archived_plan(&path, b"{}").is_err());

    assert!(path.is_dir());
    assert_eq!(fs::read_dir(&fixture.source).unwrap().count(), 1);
}

#[test]
fn unchanged_poll_omits_payload_and_keeps_version() {
    let mut f = Fixture::new();
    f.write_plan("in_progress", "original");
    let first = f.poll(None);
    assert_eq!(first.data.as_ref().unwrap().plans.len(), 1);
    let second = f.poll(Some(&first.version));
    assert_eq!(second.version, first.version);
    assert!(second.data.is_none());
    assert!(second.refreshed_at_ms >= first.refreshed_at_ms);
    let wire = serde_json::to_value(second).unwrap();
    assert_eq!(wire.as_object().unwrap().len(), 2);
    assert!(wire.get("data").is_none());
    // A reloaded client can request a full snapshot of the same version.
    let reload = f.poll(None);
    assert_eq!(reload.version, first.version);
    assert_eq!(reload.data.unwrap().plans.len(), 1);
}

#[test]
fn task_changes_and_file_deletions_invalidate_version() {
    let mut f = Fixture::new();
    f.write_plan("in_progress", "old");
    let first = f.poll(None);
    f.write_plan("in_progress", "new longer note");
    let second = f.poll(Some(&first.version));
    assert_ne!(second.version, first.version);
    assert_eq!(
        second.data.unwrap().plans[0].tasks[0].note.as_deref(),
        Some("new longer note")
    );
    fs::remove_file(f.source.join("TEST.json")).unwrap();
    let third = f.poll(Some(&second.version));
    assert_ne!(third.version, second.version);
    assert!(third.data.unwrap().plans.is_empty());
    assert!(f.poll(Some(&third.version)).data.is_none());
}

#[test]
fn metadata_only_changes_do_not_send_full_snapshot() {
    let mut f = Fixture::new();
    f.write_plan("in_progress", "same");
    let first = f.poll(None);
    let path = f.source.join("TEST.json");
    let mut contents = fs::read(&path).unwrap();
    contents.extend_from_slice(b"\n   \n");
    fs::write(path, contents).unwrap();
    let second = f.poll(Some(&first.version));
    assert_eq!(second.version, first.version);
    assert!(second.data.is_none());
}

#[test]
fn errors_are_versioned_and_recovery_restores_plan() {
    let mut f = Fixture::new();
    f.write_plan("in_progress", "ok");
    let first = f.poll(None);
    fs::write(f.source.join("TEST.json"), b"not json").unwrap();
    let broken = f.poll(Some(&first.version));
    let data = broken.data.unwrap();
    assert!(data.plans.is_empty());
    assert_eq!(data.errors.len(), 1);
    assert!(f.poll(Some(&broken.version)).data.is_none());
    f.write_plan("in_progress", "fixed and readable");
    let fixed = f.poll(Some(&broken.version));
    assert_ne!(fixed.version, broken.version);
    let data = fixed.data.unwrap();
    assert!(data.errors.is_empty());
    assert_eq!(data.plans.len(), 1);
}

#[test]
fn missing_source_drops_memory_cache_preserves_disk_and_recovers() {
    let mut f = Fixture::new();
    f.write_plan("in_progress", "ok");
    let first = f.poll(None);
    let saved = fs::read(&f.cache).unwrap();
    let moved = f.root.join("moved");
    fs::rename(&f.source, &moved).unwrap();
    let missing = f.poll(Some(&first.version));
    let data = missing.data.unwrap();
    assert!(!data.directory_exists);
    assert!(data.plans.is_empty());
    assert!(f.state.cache.is_none());
    assert_eq!(fs::read(&f.cache).unwrap(), saved);
    assert!(f.poll(Some(&missing.version)).data.is_none());
    fs::rename(moved, &f.source).unwrap();
    let recovered = f.poll(Some(&missing.version));
    assert_ne!(recovered.version, missing.version);
    assert_eq!(recovered.data.unwrap().plans.len(), 1);
}

#[test]
fn unset_source_does_not_initialize_or_persist_cache() {
    let mut f = Fixture::new();
    f.source = PathBuf::new();
    let first = f.poll(None);
    let data = first.data.unwrap();
    assert_eq!(data.data_directory, "");
    assert!(!data.directory_exists);
    assert!(f.state.cache.is_none());
    assert!(!f.cache.exists());
}

#[test]
fn switching_sources_with_identical_files_still_updates_source() {
    let mut f = Fixture::new();
    f.write_plan("in_progress", "same");
    let first = f.poll(None);
    let next = f.root.join("next");
    fs::create_dir(&next).unwrap();
    fs::copy(f.source.join("TEST.json"), next.join("TEST.json")).unwrap();
    f.source = next;
    let second = f.poll(Some(&first.version));
    assert_ne!(second.version, first.version);
    assert_eq!(
        second.data.unwrap().data_directory,
        f.source.display().to_string()
    );
}

#[test]
fn terminal_snapshots_keep_existing_immutability_policy() {
    let mut f = Fixture::new();
    f.write_plan("completed", "terminal snapshot");
    let first = f.poll(None);
    f.write_plan("in_progress", "later manual edit");
    assert!(f.poll(Some(&first.version)).data.is_none());
    f.state = DashboardState::default();
    let restarted = f.poll(Some(&first.version));
    assert_ne!(restarted.version, first.version);
    assert_eq!(
        restarted.data.unwrap().plans[0].status,
        PlanStatus::Completed
    );
}

#[test]
fn failed_cache_persistence_does_not_change_version_on_every_poll() {
    let mut f = Fixture::new();
    fs::write(f.root.join("config"), b"not a directory").unwrap();
    f.write_plan("in_progress", "ok");
    let first = f.poll(None);
    assert!(f.state.cache.as_ref().unwrap().dirty);
    assert!(f.poll(Some(&first.version)).data.is_none());
}

#[cfg(unix)]
#[test]
fn unreadable_source_releases_cache_and_returns_directory_error() {
    use std::os::unix::fs::PermissionsExt;
    let mut f = Fixture::new();
    f.write_plan("in_progress", "ok");
    let first = f.poll(None);
    let saved = fs::read(&f.cache).unwrap();
    let permissions = fs::metadata(&f.source).unwrap().permissions();
    fs::set_permissions(&f.source, fs::Permissions::from_mode(0)).unwrap();
    let read_fails = fs::read_dir(&f.source).is_err();
    let inaccessible = f.poll(Some(&first.version));
    fs::set_permissions(&f.source, permissions).unwrap();
    if !read_fails {
        // A privileged test runner can bypass Unix permissions.
        return;
    }
    let data = inaccessible.data.unwrap();
    assert!(data.plans.is_empty());
    assert_eq!(data.errors.len(), 1);
    assert!(f.state.cache.is_none());
    assert_eq!(fs::read(&f.cache).unwrap(), saved);
    let recovered = f.poll(Some(&inaccessible.version));
    assert_eq!(recovered.data.unwrap().plans.len(), 1);
}
