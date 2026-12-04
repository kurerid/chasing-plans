use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    env, fs,
    io::{self, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager, State};

#[cfg(test)]
mod dashboard_tests;

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum PlanStatus {
    InProgress,
    Blocked,
    Completed,
    Cancelled,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum TaskStatus {
    Todo,
    InProgress,
    Blocked,
    Done,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct PlanFile {
    schema_version: u32,
    plan_id: String,
    title: String,
    #[serde(default)]
    description: Option<String>,
    chat_title: String,
    project: String,
    repository: String,
    status: PlanStatus,
    updated_at: String,
    #[serde(default)]
    last_update: Option<String>,
    tasks: Vec<TaskFile>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct TaskFile {
    id: String,
    title: String,
    #[serde(default)]
    description: Option<String>,
    status: TaskStatus,
    #[serde(default)]
    note: Option<String>,
    #[serde(default)]
    started_at: Option<String>,
    #[serde(default)]
    completed_at: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct TaskView {
    id: String,
    title: String,
    description: Option<String>,
    status: TaskStatus,
    note: Option<String>,
    started_at: Option<String>,
    completed_at: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct PlanView {
    plan_id: String,
    title: String,
    description: Option<String>,
    chat_title: String,
    project: String,
    repository: String,
    status: PlanStatus,
    updated_at: String,
    last_update: Option<String>,
    tasks: Vec<TaskView>,
    completed_tasks: usize,
    total_tasks: usize,
    blocked_tasks: usize,
    progress_percent: u8,
    timed_completed_tasks: usize,
    estimated_remaining_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct PlanReadError {
    file_name: String,
    message: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DashboardData {
    data_directory: String,
    directory_exists: bool,
    refreshed_at_ms: u128,
    plans: Vec<PlanView>,
    errors: Vec<PlanReadError>,
    completed_plans: usize,
    in_progress_plans: usize,
    blocked_plans: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DashboardResponse {
    version: String,
    refreshed_at_ms: u128,
    #[serde(skip_serializing_if = "Option::is_none")]
    data: Option<DashboardData>,
}

#[derive(Default)]
struct PlanCacheState(Mutex<DashboardState>);

#[derive(Debug, PartialEq, Eq)]
struct DashboardSource {
    directory: String,
    exists: bool,
}

struct DashboardState {
    cache: Option<PlanCache>,
    source: Option<DashboardSource>,
    errors: Vec<PlanReadError>,
    session: String,
    revision: u64,
}

impl Default for DashboardState {
    fn default() -> Self {
        let session = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        Self {
            cache: None,
            source: None,
            errors: Vec::new(),
            // A new backend must never accept a version from a previous process.
            session: format!("{}-{session}", std::process::id()),
            revision: 0,
        }
    }
}

#[derive(Debug, Deserialize, Serialize)]
struct PlanCache {
    schema_version: u32,
    data_directory: String,
    files: HashMap<String, CachedPlanFile>,
    #[serde(skip)]
    dirty: bool,
}

impl PlanCache {
    fn new(data_directory: String) -> Self {
        Self {
            schema_version: 1,
            data_directory,
            files: HashMap::new(),
            dirty: true,
        }
    }
}

#[derive(Debug, Deserialize, Serialize)]
struct CachedPlanFile {
    file_size: u64,
    modified_at_ns: Option<u128>,
    plan: Option<PlanView>,
    error: Option<String>,
}

impl CachedPlanFile {
    fn is_terminal(&self) -> bool {
        self.plan.as_ref().is_some_and(|plan| {
            matches!(plan.status, PlanStatus::Completed | PlanStatus::Cancelled)
        })
    }
}

#[tauri::command]
fn load_dashboard(
    app: AppHandle,
    cache_state: State<'_, PlanCacheState>,
    data_directory: Option<String>,
    known_version: Option<String>,
) -> Result<DashboardResponse, String> {
    let data_directory = plans_directory(data_directory)?;
    let cache_path = app
        .path()
        .app_config_dir()
        .map_err(|error| format!("Не удалось найти папку конфигурации приложения: {error}"))?
        .join("plans-cache.json");
    let mut state = cache_state
        .0
        .lock()
        .map_err(|_| "Не удалось получить блокировку кеша планов.".to_owned())?;
    Ok(load_dashboard_state(
        &mut state,
        &data_directory,
        &cache_path,
        known_version.as_deref(),
    ))
}

fn load_dashboard_state(
    state: &mut DashboardState,
    data_directory: &Path,
    cache_path: &Path,
    known_version: Option<&str>,
) -> DashboardResponse {
    let directory_exists = !data_directory.as_os_str().is_empty() && data_directory.is_dir();
    let source = DashboardSource {
        directory: data_directory.display().to_string(),
        exists: directory_exists,
    };
    let mut changed = state.source.as_ref() != Some(&source);
    let mut errors = Vec::new();
    let mut visible_files = HashSet::new();

    // Opening the source must succeed before reading any persisted cache.
    let entries = if directory_exists {
        match fs::read_dir(data_directory) {
            Ok(entries) => Some(entries),
            Err(error) => {
                errors.push(PlanReadError {
                    file_name: "<директория>".into(),
                    message: format!("Не удалось прочитать папку с планами: {error}"),
                });
                None
            }
        }
    } else {
        None
    };

    if let Some(entries) = entries {
        let cache_directory = cache_directory_key(data_directory);
        if state.cache.as_ref().is_none_or(|cache| {
            cache.schema_version != 1 || cache.data_directory != cache_directory
        }) {
            state.cache = Some(load_plan_cache(cache_path, cache_directory));
            changed = true;
        }
        let cache = state.cache.as_mut().expect("cache initialized above");
        let (files_changed, scan_errors, visible) = scan_plan_files(cache, entries);
        changed |= files_changed;
        errors = scan_errors;
        visible_files = visible;
        if cache.dirty {
            match persist_plan_cache(cache_path, cache) {
                Ok(()) => cache.dirty = false,
                Err(error) => eprintln!("Не удалось сохранить кеш планов: {error}"),
            }
        }
    } else {
        // Release the in-memory snapshot, preserving the disk cache for recovery.
        state.cache = None;
    }

    // read_dir order is unspecified; it must not cause version churn.
    errors.sort_by(|left, right| {
        left.file_name
            .cmp(&right.file_name)
            .then_with(|| left.message.cmp(&right.message))
    });
    changed |= state.errors != errors;
    state.errors = errors;
    state.source = Some(source);
    if changed {
        state.revision += 1;
    }
    let version = format!("{}:{}", state.session, state.revision);
    let refreshed_at_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or_default();

    // No PlanView clones, sorting or full serialization on an unchanged poll.
    if known_version == Some(version.as_str()) {
        return DashboardResponse {
            version,
            refreshed_at_ms,
            data: None,
        };
    }
    let mut plans: Vec<PlanView> = state
        .cache
        .iter()
        .flat_map(|cache| cache.files.iter())
        .filter(|(name, _)| visible_files.contains(*name))
        .filter_map(|(_, file)| file.plan.clone())
        .collect();
    plans.sort_by(|left, right| {
        status_order(left.status)
            .cmp(&status_order(right.status))
            .then_with(|| right.updated_at.cmp(&left.updated_at))
            .then_with(|| left.title.to_lowercase().cmp(&right.title.to_lowercase()))
            .then_with(|| left.plan_id.cmp(&right.plan_id))
    });
    let completed_plans = plans
        .iter()
        .filter(|plan| plan.status == PlanStatus::Completed)
        .count();
    let in_progress_plans = plans
        .iter()
        .filter(|plan| plan.status == PlanStatus::InProgress)
        .count();
    let blocked_plans = plans
        .iter()
        .filter(|plan| plan.status == PlanStatus::Blocked)
        .count();
    DashboardResponse {
        version,
        refreshed_at_ms,
        data: Some(DashboardData {
            data_directory: data_directory.display().to_string(),
            directory_exists,
            refreshed_at_ms,
            plans,
            errors: state.errors.clone(),
            completed_plans,
            in_progress_plans,
            blocked_plans,
        }),
    }
}

fn scan_plan_files(
    cache: &mut PlanCache,
    entries: fs::ReadDir,
) -> (bool, Vec<PlanReadError>, HashSet<String>) {
    let mut changed = false;
    let mut errors = Vec::new();
    let mut seen_files = HashSet::new();
    let mut visible_files = HashSet::new();
    for entry in entries {
        let entry = match entry {
            Ok(entry) => entry,
            Err(error) => {
                errors.push(PlanReadError {
                    file_name: "<директория>".into(),
                    message: format!("Не удалось прочитать запись каталога: {error}"),
                });
                continue;
            }
        };
        let path = entry.path();
        if !is_json_file(&path) {
            continue;
        }
        let file_name = path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("<неизвестный файл>")
            .to_owned();
        match entry.file_type() {
            Ok(file_type) if file_type.is_file() => {}
            Ok(_) => continue,
            Err(error) => {
                errors.push(PlanReadError {
                    file_name,
                    message: format!("Не удалось проверить тип файла: {error}"),
                });
                continue;
            }
        }
        seen_files.insert(file_name.clone());
        let metadata = match entry.metadata() {
            Ok(metadata) => metadata,
            Err(error) => {
                errors.push(PlanReadError {
                    file_name,
                    message: format!("Не удалось прочитать метаданные файла: {error}"),
                });
                continue;
            }
        };
        visible_files.insert(file_name.clone());
        let modified_at_ns = modified_at_ns(&metadata);
        if let Some(cached_file) = cache.files.get(&file_name) {
            let unchanged = cached_file.is_terminal()
                || (modified_at_ns.is_some()
                    && cached_file.file_size == metadata.len()
                    && cached_file.modified_at_ns == modified_at_ns);
            if unchanged {
                if let Some(message) = &cached_file.error {
                    errors.push(PlanReadError {
                        file_name,
                        message: message.clone(),
                    });
                }
                continue;
            }
        }
        let (plan, error) = match read_plan(&path) {
            Ok(plan) => (Some(plan), None),
            Err(message) => (None, Some(message)),
        };
        // Compare only files whose metadata changed, without JSON fingerprints.
        changed |= cache
            .files
            .get(&file_name)
            .is_none_or(|previous| previous.plan != plan || previous.error != error);
        if let Some(message) = &error {
            errors.push(PlanReadError {
                file_name: file_name.clone(),
                message: message.clone(),
            });
        }
        cache.files.insert(
            file_name,
            CachedPlanFile {
                file_size: metadata.len(),
                modified_at_ns,
                plan,
                error,
            },
        );
        cache.dirty = true;
    }
    let previous_count = cache.files.len();
    cache.files.retain(|name, _| seen_files.contains(name));
    if previous_count != cache.files.len() {
        cache.dirty = true;
        changed = true;
    }
    (changed, errors, visible_files)
}

#[tauri::command]
fn archive_plan(
    cache_state: State<'_, PlanCacheState>,
    data_directory: Option<String>,
    plan_id: String,
) -> Result<(), String> {
    if plan_id.trim().is_empty()
        || plan_id == "."
        || plan_id == ".."
        || plan_id.contains('/')
        || plan_id.contains('\\')
        || Path::new(&plan_id).components().count() != 1
        || Path::new(&plan_id).file_name().and_then(|name| name.to_str()) != Some(plan_id.as_str())
    {
        return Err("Некорректный идентификатор плана.".into());
    }

    let directory = plans_directory(data_directory)?;
    if !directory.is_dir() {
        return Err("Папка с планами недоступна.".into());
    }
    let file_name = format!("{plan_id}.json");
    let path = directory.join(&file_name);
    if path.file_name().and_then(|name| name.to_str()) != Some(file_name.as_str()) || !path.is_file() {
        return Err("Файл плана не найден.".into());
    }

    let plan = read_plan(&path)?;
    if plan.plan_id != plan_id {
        return Err("Идентификатор плана не совпадает с содержимым файла.".into());
    }
    if !matches!(plan.status, PlanStatus::InProgress | PlanStatus::Blocked) {
        return Err("В архив можно отправить только активный или заблокированный план.".into());
    }

    let source = fs::read_to_string(&path)
        .map_err(|error| format!("Не удалось прочитать файл плана: {error}"))?;
    let mut document: serde_json::Value = serde_json::from_str(&source)
        .map_err(|error| format!("Некорректный JSON плана: {error}"))?;
    let object = document
        .as_object_mut()
        .ok_or_else(|| "Корень JSON-плана должен быть объектом.".to_owned())?;
    object.insert("status".into(), serde_json::Value::String("cancelled".into()));
    object.insert(
        "updated_at".into(),
        serde_json::Value::String(current_utc_timestamp()),
    );
    let contents = serde_json::to_vec_pretty(&document)
        .map_err(|error| format!("Не удалось подготовить план к записи: {error}"))?;
    replace_archived_plan(&path, &contents)
        .map_err(|error| format!("Не удалось обновить файл плана: {error}"))?;

    let mut cache = cache_state
        .0
        .lock()
        .map_err(|_| "Не удалось получить блокировку кеша планов.".to_owned())?;
    if let Some(cache) = cache.cache.as_mut() {
        cache.files.remove(&file_name);
        cache.dirty = true;
    }
    Ok(())
}

fn replace_archived_plan(path: &Path, contents: &[u8]) -> io::Result<()> {
    static NEXT_TEMP_FILE: AtomicU64 = AtomicU64::new(0);

    let directory = path
        .parent()
        .ok_or_else(|| io::Error::other("Не удалось определить папку плана."))?;
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    let permissions = {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
        fs::symlink_metadata(path)?.permissions()
    };

    for _ in 0..128 {
        let serial = NEXT_TEMP_FILE.fetch_add(1, Ordering::Relaxed);
        let temporary_path = directory.join(format!(
            ".chasing-plans-{}-{serial}.tmp",
            std::process::id()
        ));
        // Exclusive creation leaves pre-existing filesystem entries untouched.
        let mut file = match options.open(&temporary_path) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error),
        };
        let result = (|| {
            file.write_all(contents)?;
            #[cfg(unix)]
            file.set_permissions(permissions)?;
            file.sync_all()?;
            drop(file);
            fs::rename(&temporary_path, path)
        })();
        if result.is_err() {
            let _ = fs::remove_file(&temporary_path);
        }
        return result;
    }

    Err(io::Error::other("Не удалось создать временный файл плана."))
}

fn cache_directory_key(path: &Path) -> String {
    path.canonicalize()
        .unwrap_or_else(|_| path.to_path_buf())
        .display()
        .to_string()
}

fn modified_at_ns(metadata: &fs::Metadata) -> Option<u128> {
    metadata
        .modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()
        .map(|duration| duration.as_nanos())
}

fn current_utc_timestamp() -> String {
    let seconds = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or_default();
    let days = seconds.div_euclid(86_400);
    let time_of_day = seconds.rem_euclid(86_400);
    let (year, month, day) = civil_from_days(days);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        time_of_day / 3_600,
        (time_of_day % 3_600) / 60,
        time_of_day % 60,
    )
}

fn load_plan_cache(cache_path: &Path, data_directory: String) -> PlanCache {
    let loaded_cache = fs::read(cache_path)
        .ok()
        .and_then(|contents| serde_json::from_slice::<PlanCache>(&contents).ok())
        .filter(|cache| cache.schema_version == 1 && cache.data_directory == data_directory);
    loaded_cache.unwrap_or_else(|| PlanCache::new(data_directory))
}

fn persist_plan_cache(cache_path: &Path, cache: &PlanCache) -> Result<(), String> {
    let config_directory = cache_path
        .parent()
        .ok_or_else(|| "Не удалось определить папку конфигурации приложения.".to_owned())?;
    fs::create_dir_all(config_directory)
        .map_err(|error| format!("Не удалось создать папку конфигурации: {error}"))?;
    let temporary_path = cache_path.with_file_name("plans-cache.json.tmp");
    let contents = serde_json::to_vec(cache)
        .map_err(|error| format!("Не удалось сериализовать кеш планов: {error}"))?;
    fs::write(&temporary_path, contents)
        .map_err(|error| format!("Не удалось записать временный кеш планов: {error}"))?;
    fs::rename(&temporary_path, cache_path)
        .map_err(|error| format!("Не удалось обновить кеш планов: {error}"))
}

fn plans_directory(configured_path: Option<String>) -> Result<PathBuf, String> {
    if let Some(path) = configured_path.filter(|path| !path.trim().is_empty()) {
        return Ok(PathBuf::from(path));
    }

    if let Some(path) = env::var_os("CHASING_PLANS_DATA_DIR") {
        return Ok(PathBuf::from(path));
    }

    Ok(PathBuf::new())
}

fn is_json_file(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| extension.eq_ignore_ascii_case("json"))
}

fn read_plan(path: &Path) -> Result<PlanView, String> {
    let content =
        fs::read_to_string(path).map_err(|error| format!("Не удалось прочитать файл: {error}"))?;
    let plan: PlanFile = serde_json::from_str(&content)
        .map_err(|error| format!("Некорректный JSON или неизвестное значение поля: {error}"))?;

    validate_plan(&plan)?;

    let expected_file_name = format!("{}.json", plan.plan_id);
    if path.file_name().and_then(|name| name.to_str()) != Some(expected_file_name.as_str()) {
        return Err(format!(
            "Имя файла должно совпадать с plan_id: `{expected_file_name}`."
        ));
    }

    let total_tasks = plan.tasks.len();
    let completed_tasks = plan
        .tasks
        .iter()
        .filter(|task| task.status == TaskStatus::Done)
        .count();
    let blocked_tasks = plan
        .tasks
        .iter()
        .filter(|task| task.status == TaskStatus::Blocked)
        .count();
    let progress_percent = if total_tasks == 0 {
        0
    } else {
        ((completed_tasks * 100) / total_tasks) as u8
    };
    let completed_durations_ms = plan
        .tasks
        .iter()
        .filter(|task| task.status == TaskStatus::Done)
        .filter_map(|task| {
            let started_at = task.started_at.as_deref()?;
            let completed_at = task.completed_at.as_deref()?;
            let started_at = parse_utc_iso8601_ms(started_at, false)?;
            let completed_at = parse_utc_iso8601_ms(completed_at, false)?;
            completed_at.checked_sub(started_at).filter(|duration| *duration > 0)
        })
        .collect::<Vec<_>>();
    let timed_completed_tasks = completed_durations_ms.len();
    let estimated_remaining_ms = if timed_completed_tasks == 0
        || completed_tasks == total_tasks
        || plan.status == PlanStatus::Blocked
        || plan.status == PlanStatus::Cancelled
        || blocked_tasks > 0
    {
        None
    } else {
        let remaining_tasks = total_tasks.saturating_sub(completed_tasks) as i64;
        completed_durations_ms
            .iter()
            .try_fold(0_i64, |total, duration| total.checked_add(*duration))
            .and_then(|total_duration_ms| {
                let average_duration_ms = total_duration_ms / timed_completed_tasks as i64;
                (average_duration_ms > 0)
                    .then_some(average_duration_ms)
                    .and_then(|duration| duration.checked_mul(remaining_tasks))
            })
            .and_then(|duration| u64::try_from(duration).ok())
    };

    Ok(PlanView {
        plan_id: plan.plan_id,
        title: plan.title,
        description: plan.description,
        chat_title: plan.chat_title,
        project: plan.project,
        repository: plan.repository,
        status: plan.status,
        updated_at: plan.updated_at,
        last_update: plan.last_update,
        tasks: plan
            .tasks
            .into_iter()
            .map(|task| TaskView {
                id: task.id,
                title: task.title,
                description: task.description,
                status: task.status,
                note: task.note,
                started_at: task.started_at,
                completed_at: task.completed_at,
            })
            .collect(),
        completed_tasks,
        total_tasks,
        blocked_tasks,
        progress_percent,
        timed_completed_tasks,
        estimated_remaining_ms,
    })
}

fn validate_plan(plan: &PlanFile) -> Result<(), String> {
    if !matches!(plan.schema_version, 1 | 2) {
        return Err(format!(
            "Неподдерживаемая версия схемы {} (поддерживаются 1 и 2).",
            plan.schema_version
        ));
    }

    if plan.schema_version == 2
        && plan
            .description
            .as_deref()
            .is_none_or(|description| description.trim().is_empty())
    {
        return Err("В плане версии 2 должно быть заполнено поле `description`.".into());
    }

    for (field, value) in [
        ("plan_id", plan.plan_id.as_str()),
        ("title", plan.title.as_str()),
        ("chat_title", plan.chat_title.as_str()),
        ("project", plan.project.as_str()),
        ("repository", plan.repository.as_str()),
        ("updated_at", plan.updated_at.as_str()),
    ] {
        if value.trim().is_empty() {
            return Err(format!("Поле `{field}` не должно быть пустым."));
        }
    }

    if !is_utc_iso8601(&plan.updated_at) {
        return Err("Поле `updated_at` должно быть ISO 8601 временем в UTC с суффиксом Z.".into());
    }

    let mut task_ids = std::collections::HashSet::new();
    for task in &plan.tasks {
        if task.id.trim().is_empty() || task.title.trim().is_empty() {
            return Err("У каждой задачи должны быть заполнены `id` и `title`.".into());
        }
        if plan.schema_version == 2
            && task
                .description
                .as_deref()
                .is_none_or(|description| description.trim().is_empty())
        {
            return Err(format!(
                "У задачи `{}` версии 2 должно быть заполнено поле `description`.",
                task.id
            ));
        }
        if !task_ids.insert(task.id.as_str()) {
            return Err(format!("Повторяется id задачи `{}`.", task.id));
        }
        let started_at = match task.started_at.as_deref() {
            Some(value) => Some(parse_utc_iso8601_ms(value, false).ok_or_else(|| {
                format!("Поле `started_at` задачи `{}` должно быть UTC ISO 8601 временем с суффиксом Z.", task.id)
            })?),
            None => None,
        };
        let completed_at = match task.completed_at.as_deref() {
            Some(value) => Some(parse_utc_iso8601_ms(value, false).ok_or_else(|| {
                format!("Поле `completed_at` задачи `{}` должно быть UTC ISO 8601 временем с суффиксом Z.", task.id)
            })?),
            None => None,
        };
        if let (Some(started_at), Some(completed_at)) = (started_at, completed_at) {
            if completed_at < started_at {
                return Err(format!("Время завершения задачи `{}` не может быть раньше времени начала.", task.id));
            }
        }
    }

    Ok(())
}

fn is_utc_iso8601(value: &str) -> bool {
    parse_utc_iso8601_ms(value, true).is_some()
}

fn parse_utc_iso8601_ms(value: &str, allow_submillisecond_precision: bool) -> Option<i64> {
    let bytes = value.as_bytes();
    if !value.is_ascii()
        || bytes.len() < 20
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || bytes[10] != b'T'
        || bytes[13] != b':'
        || bytes[16] != b':'
    {
        return None;
    }

    for (start, end) in [(0, 4), (5, 7), (8, 10), (11, 13), (14, 16), (17, 19)] {
        if !bytes[start..end].iter().all(|byte| byte.is_ascii_digit()) {
            return None;
        }
    }
    let fraction = &value[19..];
    let fraction_ms = match fraction {
        "Z" => 0,
        fraction if fraction.starts_with('.') && fraction.ends_with('Z') => {
            let digits = &fraction[1..fraction.len() - 1];
            if digits.is_empty() || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
                return None;
            }
            if !allow_submillisecond_precision && digits.len() > 3 {
                return None;
            }
            digits
                .chars()
                .take(3)
                .fold(0, |milliseconds, digit| milliseconds * 10 + digit.to_digit(10).unwrap() as i64)
                * 10_i64.pow(3_u32.saturating_sub(digits.len().min(3) as u32))
        }
        _ => return None,
    };
    let year = value[0..4].parse::<i64>().ok()?;
    let month = value[5..7].parse::<u32>().ok()?;
    let day = value[8..10].parse::<u32>().ok()?;
    let hour = value[11..13].parse::<i64>().ok()?;
    let minute = value[14..16].parse::<i64>().ok()?;
    let second = value[17..19].parse::<i64>().ok()?;
    if !(1..=12).contains(&month)
        || day == 0
        || day > days_in_month(year, month)
        || hour > 23
        || minute > 59
        || second > 59
    {
        return None;
    }
    let days = days_from_civil(year, month, day);
    days.checked_mul(86_400)?
        .checked_add(hour.checked_mul(3_600)?)?
        .checked_add(minute.checked_mul(60)?)?
        .checked_add(second)?
        .checked_mul(1_000)?
        .checked_add(fraction_ms)
}

fn days_in_month(year: i64, month: u32) -> u32 {
    match month {
        4 | 6 | 9 | 11 => 30,
        2 if year % 4 == 0 && (year % 100 != 0 || year % 400 == 0) => 29,
        2 => 28,
        _ => 31,
    }
}

fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
    let adjusted_year = year - if month <= 2 { 1 } else { 0 };
    let era = if adjusted_year >= 0 { adjusted_year } else { adjusted_year - 399 } / 400;
    let year_of_era = adjusted_year - era * 400;
    let adjusted_month = i64::from(month) + if month > 2 { -3 } else { 9 };
    let day_of_year = (153 * adjusted_month + 2) / 5 + i64::from(day) - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let adjusted_days = days + 719_468;
    let era = if adjusted_days >= 0 { adjusted_days } else { adjusted_days - 146_096 } / 146_097;
    let day_of_era = adjusted_days - era * 146_097;
    let year_of_era = (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let year = year_of_era + era * 400;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_index = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_index + 2) / 5 + 1;
    let month = month_index + if month_index < 10 { 3 } else { -9 };
    (year + if month <= 2 { 1 } else { 0 }, month as u32, day as u32)
}

fn status_order(status: PlanStatus) -> u8 {
    match status {
        PlanStatus::InProgress => 0,
        PlanStatus::Blocked => 1,
        PlanStatus::Completed => 2,
        PlanStatus::Cancelled => 3,
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(PlanCacheState::default())
        .setup(|app| {
            #[cfg(target_os = "linux")]
            {
                use webkit2gtk::{SettingsExt, WebContextExt, WebViewExt};

                if let Some(window) = app.get_webview_window("main") {
                    window.with_webview(|webview| {
                        let view = webview.inner();
                        // Screens share one document; browser history caches are unnecessary.
                        if let Some(context) = view.context() {
                            context.set_cache_model(webkit2gtk::CacheModel::DocumentViewer);
                        }
                        if let Some(settings) = view.settings() {
                            settings.set_enable_page_cache(false);
                        }
                    })?;
                }
            }
            #[cfg(not(target_os = "linux"))]
            let _ = app;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![load_dashboard, archive_plan])
        .run(tauri::generate_context!())
        .expect("ошибка запуска приложения Chasing Plans");
}
