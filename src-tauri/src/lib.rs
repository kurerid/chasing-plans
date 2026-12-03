use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    env, fs,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager, State};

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
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskView {
    id: String,
    title: String,
    description: Option<String>,
    status: TaskStatus,
    note: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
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
}

#[derive(Debug, Serialize)]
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

#[derive(Default)]
struct PlanCacheState(Mutex<Option<PlanCache>>);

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
) -> Result<DashboardData, String> {
    let data_directory = plans_directory(data_directory)?;
    let directory_exists = data_directory.is_dir();
    let cache_directory = cache_directory_key(&data_directory);
    let mut cache_guard = cache_state
        .0
        .lock()
        .map_err(|_| "Не удалось получить блокировку кеша планов.".to_owned())?;
    if cache_guard
        .as_ref()
        .is_none_or(|cache| cache.schema_version != 1 || cache.data_directory != cache_directory)
    {
        *cache_guard = Some(load_plan_cache(&app, cache_directory.clone()));
    }
    let cache = cache_guard
        .as_mut()
        .ok_or_else(|| "Не удалось инициализировать кеш планов.".to_owned())?;

    let mut plans = Vec::new();
    let mut errors = Vec::new();
    let mut seen_files = HashSet::new();

    if directory_exists {
        let entries = fs::read_dir(&data_directory)
            .map_err(|error| format!("Не удалось прочитать папку с планами: {error}"))?;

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
            let file_name = path
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or("<неизвестный файл>")
                .to_owned();
            if !is_json_file(&path) {
                continue;
            }
            let is_regular_file = match entry.file_type() {
                Ok(file_type) => file_type.is_file(),
                Err(error) => {
                    errors.push(PlanReadError {
                        file_name: file_name.clone(),
                        message: format!("Не удалось проверить тип файла: {error}"),
                    });
                    continue;
                }
            };
            if !is_regular_file {
                continue;
            }
            seen_files.insert(file_name.clone());

            let metadata = match entry.metadata() {
                Ok(metadata) => metadata,
                Err(error) => {
                    errors.push(PlanReadError {
                        file_name: file_name.clone(),
                        message: format!("Не удалось прочитать метаданные файла: {error}"),
                    });
                    continue;
                }
            };
            let modified_at_ns = modified_at_ns(&metadata);

            if let Some(cached_file) = cache.files.get(&file_name) {
                if cached_file.is_terminal() {
                    if let Some(plan) = &cached_file.plan {
                        plans.push(plan.clone());
                    }
                    continue;
                }
                let unchanged = modified_at_ns.is_some()
                    && cached_file.file_size == metadata.len()
                    && cached_file.modified_at_ns == modified_at_ns;
                if unchanged {
                    if let Some(plan) = &cached_file.plan {
                        plans.push(plan.clone());
                    }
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
            cache.files.insert(
                file_name.clone(),
                CachedPlanFile {
                    file_size: metadata.len(),
                    modified_at_ns,
                    plan: plan.clone(),
                    error: error.clone(),
                },
            );
            cache.dirty = true;
            if let Some(plan) = plan {
                plans.push(plan);
            }
            if let Some(message) = error {
                errors.push(PlanReadError { file_name, message });
            }
        }

        let cached_file_count = cache.files.len();
        cache
            .files
            .retain(|file_name, _| seen_files.contains(file_name));
        if cache.files.len() != cached_file_count {
            cache.dirty = true;
        }
    }

    if cache.dirty {
        match persist_plan_cache(&app, cache) {
            Ok(()) => cache.dirty = false,
            Err(error) => eprintln!("Не удалось сохранить кеш планов: {error}"),
        }
    }

    plans.sort_by(|left, right| {
        status_order(left.status)
            .cmp(&status_order(right.status))
            .then_with(|| right.updated_at.cmp(&left.updated_at))
            .then_with(|| left.title.to_lowercase().cmp(&right.title.to_lowercase()))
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

    let refreshed_at_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or_default();

    Ok(DashboardData {
        data_directory: data_directory.display().to_string(),
        directory_exists,
        refreshed_at_ms,
        plans,
        errors,
        completed_plans,
        in_progress_plans,
        blocked_plans,
    })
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

fn load_plan_cache(app: &AppHandle, data_directory: String) -> PlanCache {
    let cache_path = app
        .path()
        .app_config_dir()
        .ok()
        .map(|directory| directory.join("plans-cache.json"));
    let loaded_cache = cache_path
        .as_deref()
        .and_then(|path| fs::read(path).ok())
        .and_then(|contents| serde_json::from_slice::<PlanCache>(&contents).ok())
        .filter(|cache| cache.schema_version == 1 && cache.data_directory == data_directory);

    loaded_cache.unwrap_or_else(|| PlanCache::new(data_directory))
}

fn persist_plan_cache(app: &AppHandle, cache: &PlanCache) -> Result<(), String> {
    let config_directory = app
        .path()
        .app_config_dir()
        .map_err(|error| format!("Не удалось найти папку конфигурации приложения: {error}"))?;
    fs::create_dir_all(&config_directory)
        .map_err(|error| format!("Не удалось создать папку конфигурации: {error}"))?;
    let cache_path = config_directory.join("plans-cache.json");
    let temporary_path = config_directory.join("plans-cache.json.tmp");
    let contents = serde_json::to_vec(cache)
        .map_err(|error| format!("Не удалось сериализовать кеш планов: {error}"))?;
    fs::write(&temporary_path, contents)
        .map_err(|error| format!("Не удалось записать временный кеш планов: {error}"))?;
    fs::rename(&temporary_path, &cache_path)
        .map_err(|error| format!("Не удалось обновить кеш планов: {error}"))
}

fn plans_directory(configured_path: Option<String>) -> Result<PathBuf, String> {
    if let Some(path) = configured_path.filter(|path| !path.trim().is_empty()) {
        return Ok(PathBuf::from(path));
    }

    if let Some(path) = env::var_os("CHASING_PLANS_DATA_DIR") {
        return Ok(PathBuf::from(path));
    }

    let home = env::var_os("HOME")
        .map(PathBuf::from)
        .ok_or_else(|| "Не найдена домашняя папка пользователя (переменная HOME).".to_owned())?;

    Ok(home
        .join("Documents")
        .join("Codex")
        .join("agent-progress")
        .join("plans"))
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
            })
            .collect(),
        completed_tasks,
        total_tasks,
        blocked_tasks,
        progress_percent,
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
    }

    Ok(())
}

fn is_utc_iso8601(value: &str) -> bool {
    let bytes = value.as_bytes();
    if !value.is_ascii()
        || bytes.len() < 20
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || bytes[10] != b'T'
        || bytes[13] != b':'
        || bytes[16] != b':'
    {
        return false;
    }

    for (start, end) in [(0, 4), (5, 7), (8, 10), (11, 13), (14, 16), (17, 19)] {
        if !bytes[start..end].iter().all(|byte| byte.is_ascii_digit()) {
            return false;
        }
    }

    match &value[19..] {
        "Z" => true,
        fraction if fraction.starts_with('.') && fraction.ends_with('Z') => {
            let digits = &fraction[1..fraction.len() - 1];
            !digits.is_empty() && digits.bytes().all(|byte| byte.is_ascii_digit())
        }
        _ => false,
    }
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
        .invoke_handler(tauri::generate_handler![load_dashboard])
        .run(tauri::generate_context!())
        .expect("ошибка запуска приложения Chasing Plans");
}
