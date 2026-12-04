import { invoke } from "@tauri-apps/api/core";
import "./styles.css";
import { renderSelect, bindSelects } from "./components/select";
import type { DashboardData, DashboardResponse, PlanStatus, PlanView, TaskStatus } from "./plan";

type Screen = "overview" | "active" | "archive" | "detail" | "settings" | "theme-editor";
type ActivePlanFilter = "all" | "in_progress" | "blocked";

const THEME_OPTIONS = [
  { id: "light", label: "Светлая", description: "Светлый фон и карточки", previewClass: "light-preview" },
  { id: "dark", label: "Тёмная", description: "Тёмный фон и карточки", previewClass: "dark-preview" },
  { id: "github", label: "GitHub", description: "Контрастная тема GitHub Dark", previewClass: "github-preview" },
  { id: "one-dark-pro", label: "One Dark Pro", description: "Классическая палитра Atom", previewClass: "one-dark-pro-preview" },
  { id: "dracula", label: "Dracula", description: "Тёмная фиолетовая палитра", previewClass: "dracula-preview" },
  { id: "atom-one-dark", label: "Atom One Dark", description: "Оригинальная тема Atom", previewClass: "atom-one-dark-preview" },
  { id: "ayu", label: "Ayu", description: "Тёплая ночная палитра", previewClass: "ayu-preview" },
] as const;

type BuiltInThemeId = (typeof THEME_OPTIONS)[number]["id"];
type ThemeId = BuiltInThemeId | "custom";
const CUSTOM_THEME_KEY = "chasing-plans.custom-theme";
const CUSTOM_COLOR_FIELDS = [
  ["ink", "Основной текст"], ["muted", "Приглушённый текст"], ["line", "Границы"],
  ["surface", "Карточки"], ["surfaceSoft", "Мягкий фон"], ["pageBg", "Фон страницы"],
  ["accent", "Акцент"], ["accentSoft", "Мягкий акцент"], ["green", "Успех"],
  ["greenSoft", "Мягкий успех"], ["amber", "Предупреждение"], ["amberSoft", "Мягкое предупреждение"],
  ["red", "Ошибка"], ["controlBorder", "Границы элементов"], ["accentBorder", "Акцентные границы"],
] as const;
type CustomColorKey = (typeof CUSTOM_COLOR_FIELDS)[number][0];
type CustomTheme = { version: 1; name: string; colors: Record<CustomColorKey, string> };
type ThemeEditorDraft = { name: string; colors: Record<CustomColorKey, string> };
const DEFAULT_CUSTOM_COLORS: Record<CustomColorKey, string> = {
  ink: "#e6edf3", muted: "#8b949e", line: "#30363d", surface: "#161b22", surfaceSoft: "#21262d",
  pageBg: "#0d1117", accent: "#58a6ff", accentSoft: "#1f3b5b", green: "#3fb950", greenSoft: "#183d2a",
  amber: "#d29922", amberSoft: "#3d2e10", red: "#f85149", controlBorder: "#484f58", accentBorder: "#388bfd",
};

function isThemeId(value: string | null): value is ThemeId {
  return value === "custom" || THEME_OPTIONS.some((themeOption) => themeOption.id === value);
}

function normalizeColor(value: unknown): string | null {
  if (typeof value !== "string" || !/^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(value)) return null;
  const hex = value.slice(1);
  return `#${(hex.length === 3 ? [...hex].map((character) => character + character).join("") : hex).toUpperCase()}`;
}

function parseCustomTheme(value: unknown): CustomTheme | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as { version?: unknown; name?: unknown; colors?: unknown };
  if (candidate.version !== 1 || typeof candidate.name !== "string" || !candidate.name.trim() || candidate.name.trim().length > 80 || !candidate.colors || typeof candidate.colors !== "object") return null;
  const colors = {} as Record<CustomColorKey, string>;
  for (const [key] of CUSTOM_COLOR_FIELDS) {
    const color = normalizeColor((candidate.colors as Record<string, unknown>)[key]);
    if (!color) return null;
    colors[key] = color;
  }
  return { version: 1, name: candidate.name.trim(), colors };
}

function loadCustomTheme(): CustomTheme | null {
  try { return parseCustomTheme(JSON.parse(localStorage.getItem(CUSTOM_THEME_KEY) ?? "null")); } catch { return null; }
}

function createThemeEditorDraft(source?: CustomTheme | null): ThemeEditorDraft {
  return { name: source?.name ?? "Моя тема", colors: { ...(source?.colors ?? DEFAULT_CUSTOM_COLORS) } };
}

function colorProperties(colors: Record<CustomColorKey, string>): string {
  return CUSTOM_COLOR_FIELDS.map(([key]) => `--${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}:${colors[key]}`).join(";");
}

const app = document.querySelector<HTMLDivElement>("#app");
if (!app) throw new Error("Не найден корневой элемент приложения.");

let data: DashboardData | null = null;
let dashboardVersion: string | null = null;
let screen: Screen = "overview";
let selectedPlanId: string | null = null;
let selectedChat = "all";
let selectedPlanStatus: ActivePlanFilter = "all";
let requestInFlight = false;
let archivingPlanId: string | null = null;
let lastError = "";
const DATA_DIRECTORY_KEY = "chasing-plans.data-directory";
const THEME_KEY = "chasing-plans.theme";
const AUTO_REFRESH_KEY = "chasing-plans.auto-refresh";
const REFRESH_INTERVAL_KEY = "chasing-plans.refresh-interval-seconds";
const SIDEBAR_COLLAPSED_KEY = "chasing-plans.sidebar-collapsed";
const SIDEBAR_WIDTH_KEY = "chasing-plans.sidebar-width";
const SIDEBAR_LAYOUT_VERSION_KEY = "chasing-plans.sidebar-layout-version";
const SIDEBAR_MIN_WIDTH = 72;
const SIDEBAR_COMPACT_THRESHOLD = 179;
const SIDEBAR_DEFAULT_WIDTH = 218;
const SIDEBAR_MAX_WIDTH = 360;
let configuredDataDirectory = localStorage.getItem(DATA_DIRECTORY_KEY) ?? "";
let customTheme = loadCustomTheme();
let themeEditorDraft: ThemeEditorDraft | null = null;
const storedTheme = localStorage.getItem(THEME_KEY);
let theme: ThemeId = isThemeId(storedTheme) && (storedTheme !== "custom" || customTheme) ? storedTheme : "light";
let autoRefreshEnabled = localStorage.getItem(AUTO_REFRESH_KEY) !== "false";
const storedSidebarWidth = Number.parseInt(localStorage.getItem(SIDEBAR_WIDTH_KEY) ?? "", 10);
let sidebarWidth = Number.isFinite(storedSidebarWidth)
  ? Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, storedSidebarWidth))
  : localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "true"
    ? SIDEBAR_MIN_WIDTH
    : SIDEBAR_DEFAULT_WIDTH;
if (localStorage.getItem(SIDEBAR_LAYOUT_VERSION_KEY) !== "3") {
  if (sidebarWidth > SIDEBAR_MIN_WIDTH && sidebarWidth < SIDEBAR_COMPACT_THRESHOLD) {
    sidebarWidth = SIDEBAR_MIN_WIDTH;
  }
  localStorage.setItem(SIDEBAR_WIDTH_KEY, String(sidebarWidth));
  localStorage.setItem(SIDEBAR_LAYOUT_VERSION_KEY, "3");
  localStorage.removeItem(SIDEBAR_COLLAPSED_KEY);
}
const storedInterval = Number.parseInt(localStorage.getItem(REFRESH_INTERVAL_KEY) ?? "3", 10);
let refreshIntervalSeconds = Number.isFinite(storedInterval) && storedInterval >= 1 && storedInterval <= 86400
  ? storedInterval
  : 3;
let autoRefreshTimer: number | null = null;

function applyTheme(nextTheme: ThemeId): void {
  for (const [key] of CUSTOM_COLOR_FIELDS) document.documentElement.style.removeProperty(`--${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`);
  if (nextTheme === "custom" && customTheme) {
    for (const [key] of CUSTOM_COLOR_FIELDS) {
      document.documentElement.style.setProperty(`--${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`, customTheme.colors[key]);
    }
  }
  document.documentElement.dataset.theme = nextTheme;
}

applyTheme(theme);

const html = (value: string | null | undefined): string =>
  (value ?? "").replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return entities[character] ?? character;
  });

const statusLabel = (status: PlanStatus | TaskStatus): string => {
  const labels: Record<PlanStatus | TaskStatus, string> = {
    todo: "Ожидает",
    in_progress: "В работе",
    blocked: "Блокер",
    done: "Готово",
    completed: "Выполнен",
    cancelled: "Отменён",
  };
  return labels[status];
};

const statusClass = (status: PlanStatus | TaskStatus): string => {
  if (status === "done" || status === "completed") return "success";
  if (status === "blocked") return "warning";
  if (status === "cancelled") return "muted";
  if (status === "in_progress") return "active";
  return "pending";
};

function renderProgressBar(
  percent: number | null,
  status: PlanStatus | TaskStatus,
  label: string,
  size: "compact" | "large" | "task" = "compact",
): string {
  const active = status === "in_progress";
  const value = percent ?? 0;
  return `<span class="shared-progress-bar ${size}${active ? " is-active" : ""}${percent === null ? " is-indeterminate" : ""}" role="progressbar" aria-label="${html(label)}" aria-valuemin="0" aria-valuemax="100" ${percent === null ? 'aria-valuetext="В работе"' : `aria-valuenow="${value}"`}>
    <span class="shared-progress-track"><span class="shared-progress-fill ${statusClass(status)}" style="width:${value}%"></span></span>
  </span>`;
}

function formatTime(value: string | number): string {
  const date = typeof value === "number" ? new Date(value) : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat("ru-RU", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function russianCount(value: number, forms: [string, string, string]): string {
  const lastTwoDigits = value % 100;
  if (lastTwoDigits >= 11 && lastTwoDigits <= 14) return forms[2];
  const lastDigit = value % 10;
  return lastDigit === 1 ? forms[0] : lastDigit >= 2 && lastDigit <= 4 ? forms[1] : forms[2];
}

function formatEstimatedDuration(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "недоступно";
  let remainingMinutes = Math.ceil(value / 60_000);
  const days = Math.floor(remainingMinutes / (24 * 60));
  remainingMinutes %= 24 * 60;
  const hours = Math.floor(remainingMinutes / 60);
  const minutes = remainingMinutes % 60;
  const parts: string[] = [];
  if (days) parts.push(`${days} ${russianCount(days, ["день", "дня", "дней"])}`);
  if (hours) parts.push(`${hours} ${russianCount(hours, ["час", "часа", "часов"])}`);
  if (minutes || parts.length === 0) parts.push(`${minutes} ${russianCount(minutes, ["минута", "минуты", "минут"])}`);
  return parts.join(" ");
}

function taskSampleLabel(count: number): string {
  const lastTwoDigits = count % 100;
  return lastTwoDigits !== 11 && count % 10 === 1 ? "задаче" : "задачам";
}

function renderEstimate(plan: PlanView): string {
  if (plan.estimatedRemainingMs === null || plan.estimatedRemainingMs === undefined) return "";
  const duration = formatEstimatedDuration(plan.estimatedRemainingMs);
  const sample = plan.timedCompletedTasks;
  return `<span class="plan-eta">Осталось примерно ${html(duration)} · среднее по ${sample} ${taskSampleLabel(sample)}</span>`;
}

function allChats(plans: PlanView[]): string[] {
  return [...new Set(plans.map((plan) => plan.chatTitle).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b, "ru"),
  );
}

function visiblePlans(): PlanView[] {
  if (!data) return [];
  if (screen === "active") {
    const activePlans = data.plans.filter((plan) => plan.status === "in_progress" || plan.status === "blocked");
    return selectedPlanStatus === "all"
      ? activePlans
      : activePlans.filter((plan) => plan.status === selectedPlanStatus);
  }
  if (screen === "archive") {
    return data.plans.filter((plan) => plan.status === "completed" || plan.status === "cancelled");
  }
  return data.plans.filter((plan) => plan.status === "in_progress" || plan.status === "blocked");
}

function filteredPlans(): PlanView[] {
  const plans = visiblePlans();
  return selectedChat === "all" ? plans : plans.filter((plan) => plan.chatTitle === selectedChat);
}

function renderNavItem(target: Screen, label: string, count?: number): string {
  const active = screen === target || (target === "active" && screen === "detail");
  const icon = target === "overview"
    ? '<rect x="3.5" y="3.5" width="7" height="7" rx="1"/><rect x="13.5" y="3.5" width="7" height="7" rx="1"/><rect x="3.5" y="13.5" width="7" height="7" rx="1"/><rect x="13.5" y="13.5" width="7" height="7" rx="1"/>'
    : target === "active"
      ? '<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3 2"/>'
      : target === "settings"
        ? '<circle cx="12" cy="12" r="3"/><path d="m19.4 15 .1.1 1.2 1-1.4 2.4-1.5-.6a7.5 7.5 0 0 1-1.8 1l-.2 1.6h-2.8l-.2-1.6a7.5 7.5 0 0 1-1.8-1l-1.5.6-1.4-2.4 1.2-1a7 7 0 0 1 0-2l-1.2-1 1.4-2.4 1.5.6a7.5 7.5 0 0 1 1.8-1l.2-1.6h2.8l.2 1.6a7.5 7.5 0 0 1 1.8 1l1.5-.6 1.4 2.4-1.2 1a7 7 0 0 1 0 2Z"/>'
        : '<path d="M4 5.5h16v15H4zM8 3.5v4M16 3.5v4M4 10h16"/><path d="m8 14 2 2 5-5"/>';
  return `<button class="nav-item ${active ? "selected" : ""}" data-screen="${target}" type="button" aria-label="${label}" title="${label}" ${active ? 'aria-current="page"' : ""}>
    <span class="nav-mark" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${icon}</svg></span>
    <span class="nav-label">${label}</span>${count === undefined ? "" : `<span class="nav-count">${count}</span>`}
  </button>`;
}

function renderSidebar(): string {
  const completed = data?.completedPlans ?? 0;
  const active = (data?.inProgressPlans ?? 0) + (data?.blockedPlans ?? 0);
  const archived = data?.plans.filter((plan) => plan.status === "completed" || plan.status === "cancelled").length ?? 0;
  return `<aside class="sidebar">
    <div class="brand"><span class="brand-icon">CP</span><span class="brand-name">Chasing Plans</span></div>
    <div class="nav-caption">РАБОЧЕЕ</div>
    <nav aria-label="Разделы">
      ${renderNavItem("overview", "Обзор")}
      ${renderNavItem("active", "В работе", active)}
      ${renderNavItem("archive", "Архив", archived)}
      <div class="nav-divider"></div>
      ${renderNavItem("settings", "Настройки")}
    </nav>
  </aside>`;
}

function renderHeader(title: string, description: string): string {
  const refreshed = data ? formatTime(data.refreshedAtMs) : "Загрузка…";
  return `<header class="topbar">
    <div class="mobile-brand"><span class="brand-icon">CP</span>Chasing Plans</div>
    <div class="topbar-info"><span class="live-dot"></span><span class="refresh-time">Обновлено ${html(refreshed)}</span></div>
  </header>
  <div class="page-heading"><div><h1>${html(title)}</h1><p>${html(description)}</p></div></div>`;
}

function renderStats(): string {
  if (!data) return "";
  return `<section class="stats-grid" aria-label="Сводка">
    <button class="stat-box stat-action" data-stat-route="archive" type="button"><span class="stat-label">Выполнено планов</span><span class="stat-number">${data.completedPlans}</span><span class="stat-foot">Сохранено в архиве</span></button>
    <button class="stat-box stat-action" data-stat-route="active" type="button"><span class="stat-label">В работе</span><span class="stat-number">${data.inProgressPlans}</span><span class="stat-foot">Активные планы</span></button>
    <button class="stat-box stat-action" data-stat-route="active" data-stat-status="blocked" type="button"><span class="stat-label">С блокерами</span><span class="stat-number ${data.blockedPlans ? "number-warning" : ""}">${data.blockedPlans}</span><span class="stat-foot">Требуют внимания</span></button>
  </section>`;
}

function renderFilter(plans: PlanView[]): string {
  return renderSelect({
    id: "chat-filter", label: "Чат", value: selectedChat,
    options: [{ value: "all", label: "Все чаты" }, ...allChats(plans).map((chat) => ({ value: chat, label: chat }))],
  });
}

function renderPlanStatusFilter(): string {
  return renderSelect({
    id: "plan-status-filter", label: "Статус", value: selectedPlanStatus,
    options: [
      { value: "all", label: "Все статусы" },
      { value: "in_progress", label: "В работе" },
      { value: "blocked", label: "С блокером" },
    ],
  });
}

function renderPlanRow(plan: PlanView): string {
  const status = statusClass(plan.status);
  return `<button class="plan-row" data-open-plan="${html(plan.planId)}" type="button">
    <span class="plan-primary">
      <span class="plan-title-line"><span class="plan-name">${html(plan.title)}</span><span class="status-pill ${status}"><i></i>${statusLabel(plan.status)}</span></span>
      <span class="plan-meta"><span>${html(plan.chatTitle)}</span><b>·</b><span>${html(plan.project)}</span><b>·</b><span>${html(plan.repository)}</span></span>
      <span class="plan-task-meta">${plan.completedTasks} из ${plan.totalTasks} задач выполнено${plan.blockedTasks ? ` · <em>${plan.blockedTasks} блокер${plan.blockedTasks === 1 ? "" : "а"}</em>` : ""}</span>
      ${renderEstimate(plan)}
    </span>
    <span class="plan-progress"><span class="progress-caption"><span>Прогресс</span><b>${plan.progressPercent}%</b></span>${renderProgressBar(plan.progressPercent, plan.status, `Прогресс плана ${plan.title}`)}<span class="updated-caption">Обновлено ${html(formatTime(plan.updatedAt))}</span></span>
    <span class="row-chevron" aria-hidden="true">›</span>
  </button>`;
}

function renderPlanRowsOrEmpty(plans: PlanView[]): string {
  if (plans.length === 0) {
    const message = selectedChat === "all"
      ? screen === "archive"
        ? "Завершённых планов пока нет."
        : selectedPlanStatus === "blocked"
          ? "Планов с блокерами пока нет."
          : selectedPlanStatus === "in_progress"
            ? "Планов со статусом «В работе» пока нет."
            : "Планов в работе пока нет."
      : "В этом чате пока нет планов в выбранном разделе.";
    return `<div class="empty-state"><span class="empty-mark">—</span><strong>${html(message)}</strong><span>Когда агент сохранит JSON-план, он появится здесь.</span></div>`;
  }
  return `<div class="plan-list">${plans.map(renderPlanRow).join("")}</div>`;
}

function renderReadErrors(): string {
  const errors = [...(data?.errors ?? [])];
  if (lastError) errors.push({ fileName: "Источник данных", message: lastError });
  if (errors.length === 0) return "";
  return `<section class="warning-panel" role="status"><div class="warning-heading"><span>!</span><div><strong>Некоторые планы не удалось прочитать</strong><p>Остальные данные загружены. Проверь файлы:</p></div></div><ul>${errors.map((error) => `<li><code>${html(error.fileName)}</code><span>${html(error.message)}</span></li>`).join("")}</ul></section>`;
}

function renderDirectoryHint(): string {
  if (!data || data.directoryExists) return "";
  return `<section class="setup-hint"><strong>Папка с планами ещё не создана</strong><span>Создай её, чтобы планы агентов появились в дашборде:</span><code>${html(data.dataDirectory)}</code></section>`;
}

function renderRefreshButton(): string {
  return `<button class="overview-refresh" data-refresh type="button"><span aria-hidden="true">↻</span>Обновить</button>`;
}

function renderOverview(): string {
  const plans = filteredPlans();
  return `<div class="overview-page">${renderHeader("Обзор", "Текущее состояние планов и задач агентов.")}
    ${renderStats()}
    ${renderDirectoryHint()}
    <section class="plans-section overview-plans">
      <div class="section-heading"><div><h2>Планы в работе</h2><span>Активные и заблокированные</span></div><div class="overview-tools">${renderRefreshButton()}${renderFilter(visiblePlans())}</div></div>
      ${plans.length ? `<div class="plan-list">${plans.map(renderPlanRow).join("")}</div>` : `<div class="empty-state"><span class="empty-mark">—</span><strong>${selectedChat === "all" ? "Планов в работе пока нет." : "В этом чате планов в работе нет."}</strong><span>Когда агент сохранит JSON-план, он появится здесь.</span></div>`}
    </section>
    ${renderReadErrors()}</div>`;
}

function renderSettings(): string {
  const customThemeOption = customTheme
    ? `<button class="theme-option ${theme === "custom" ? "selected" : ""}" data-theme-choice="custom" type="button" aria-pressed="${theme === "custom"}"><span class="theme-preview custom-preview" style="${colorProperties(customTheme.colors)}" aria-hidden="true"><i></i><i></i><i></i></span><span><strong>${html(customTheme.name)}</strong><small>Пользовательская палитра</small></span><span class="theme-check" aria-hidden="true">✓</span></button>`
    : "";
  return `${renderHeader("Настройки", "Настрой папку с планами и внешний вид приложения.")}
    <section id="settings-form" class="settings-panel">
      <div class="settings-section">
        <div class="settings-section-heading"><span class="settings-icon" aria-hidden="true">▤</span><div><h2>Источник данных</h2><p>Папка, в которой приложение ищет JSON-файлы планов.</p></div></div>
        <div class="settings-group">
          <label class="setting-label" for="data-directory">Путь к папке</label>
          <input id="data-directory" class="setting-input" type="text" autocomplete="off" spellcheck="false" placeholder="/path/to/plans/directory" value="${html(configuredDataDirectory)}">
          <div class="settings-actions"><button class="secondary-button" data-reset-directory type="button">Очистить путь</button></div>
          <div class="setting-help">Укажи абсолютный путь к папке с JSON-файлами планов.</div>
        </div>
      </div>
      <div class="settings-divider"></div>
      <div class="settings-section">
        <div class="settings-section-heading"><span class="settings-icon" aria-hidden="true">◐</span><div><h2>Тема приложения</h2><p>Выбери оформление. Изменение сохранится сразу.</p></div></div>
        <div class="theme-options" role="group" aria-label="Тема приложения">${THEME_OPTIONS.map((themeOption) => `<button class="theme-option ${theme === themeOption.id ? "selected" : ""}" data-theme-choice="${themeOption.id}" type="button" aria-pressed="${theme === themeOption.id}"><span class="theme-preview ${themeOption.previewClass}" aria-hidden="true"><i></i><i></i><i></i></span><span><strong>${themeOption.label}</strong><small>${themeOption.description}</small></span><span class="theme-check" aria-hidden="true">✓</span></button>`).join("")}${customThemeOption}<button class="theme-option theme-add-option" data-open-theme-editor type="button"><span class="theme-preview add-theme-preview" aria-hidden="true">+</span><span><strong>Добавить свою тему</strong><small>Настроить цвета или загрузить JSON</small></span><span class="theme-check" aria-hidden="true">›</span></button></div>
      </div>
      <div class="settings-divider"></div>
      <div class="settings-section">
        <div class="settings-section-heading"><span class="settings-icon" aria-hidden="true">↻</span><div><h2>Автоматическое обновление</h2><p>Периодически перечитывать JSON-файлы из выбранной папки.</p></div></div>
        <div class="settings-group polling-form">
          <label class="polling-toggle"><input id="auto-refresh-enabled" type="checkbox" ${autoRefreshEnabled ? "checked" : ""}><span><strong>Включить автоматический опрос</strong><small>Если выключить, планы обновятся при переходе между страницами или вручную на странице «Обзор».</small></span></label>
          <label class="setting-label interval-label" for="refresh-interval">Интервал опроса</label>
          <div class="interval-control"><input id="refresh-interval" class="setting-input interval-input" type="number" min="1" max="86400" step="1" value="${refreshIntervalSeconds}" ${autoRefreshEnabled ? "" : "disabled"}><span>секунд</span></div>
          <div class="setting-help">Минимальный интервал — 1 секунда, максимальный — 86 400 секунд.</div>
          <p id="refresh-interval-message" class="settings-message settings-error" role="status" hidden></p>
        </div>
      </div>
    </section>
    ${renderReadErrors()}`;
}

function renderThemeEditor(): string {
  const draft = themeEditorDraft ?? createThemeEditorDraft(customTheme);
  const previewStyle = colorProperties(draft.colors);
  const fields = CUSTOM_COLOR_FIELDS.map(([key, label]) => `<label class="theme-color-field"><span>${label}</span><input data-custom-color="${key}" type="color" value="${draft.colors[key]}"><output>${draft.colors[key]}</output></label>`).join("");
  return `${renderHeader("Своя тема", "Настрой палитру, посмотри результат и сохрани её в приложении.")}
    <div class="back-row"><button class="text-button" data-theme-editor-back type="button">← Назад к настройкам</button></div>
    <form id="theme-editor" class="settings-panel theme-editor-panel">
      <div class="settings-section-heading"><span class="settings-icon" aria-hidden="true">◑</span><div><h2>Пользовательская тема</h2><p>Тема хранится только на этом устройстве.</p></div></div>
      <div class="theme-editor-name"><label class="setting-label" for="custom-theme-name">Название темы</label><input id="custom-theme-name" class="setting-input" maxlength="80" value="${html(draft.name)}"></div>
      <section class="theme-live-preview" style="${previewStyle}" aria-label="Предпросмотр темы"><span class="theme-live-preview-label">Предпросмотр</span><strong>Заголовок и основной текст</strong><span>Приглушённый текст и детали интерфейса</span><button type="button">Акцентная кнопка</button></section>
      <div class="theme-color-grid">${fields}</div>
      <div class="theme-import-export"><label class="secondary-button import-theme-button">Загрузить JSON<input id="custom-theme-import" type="file" accept="application/json,.json" hidden></label><button class="secondary-button" data-export-custom-theme type="button">Скачать JSON</button><button class="primary-button" type="submit">Сохранить и применить</button></div>
      <p id="theme-editor-message" class="settings-message" role="status" hidden></p>
      <p class="setting-help">JSON содержит версию, название и все цвета палитры в формате <code>#RRGGBB</code>.</p>
    </form>`;
}

function renderPlanDetail(plan: PlanView): string {
  const tasks = plan.tasks;
  const canArchive = plan.status === "in_progress" || plan.status === "blocked";
  const isArchiving = archivingPlanId === plan.planId;
  const archiveButton = canArchive
    ? `<button class="icon-button archive-plan-button" data-archive-plan="${html(plan.planId)}" type="button" aria-label="Отменить и архивировать план" title="Отменить и архивировать план" ${isArchiving ? "disabled aria-busy=\"true\"" : ""}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16v13H4zM3 4h18v4H3zM9 11h6"/></svg></button>`
    : "";
  return `${renderHeader("План", `${plan.project} · ${plan.repository}`)}
    <div class="back-row"><button class="text-button" data-back="true" type="button">← Назад к планам</button><span class="detail-actions">${archiveButton}<span class="plan-id">${html(plan.planId)}</span></span></div>
    <section class="detail-panel">
      <div class="detail-top"><div><div class="detail-title-row"><h2>${html(plan.title)}</h2><span class="status-pill ${statusClass(plan.status)}"><i></i>${statusLabel(plan.status)}</span></div><div class="detail-context"><span>Чат: ${html(plan.chatTitle)}</span><b>·</b><span>Проект: ${html(plan.project)}</span><b>·</b><span>Репозиторий: ${html(plan.repository)}</span></div><div class="plan-description"><div class="plan-description-text">${html(plan.description)}</div><button class="description-toggle" data-plan-description-toggle type="button" aria-expanded="false">Развернуть</button></div></div><div class="detail-percent">${plan.progressPercent}<small>%</small></div></div>
      ${renderProgressBar(plan.progressPercent, plan.status, `Прогресс плана ${plan.title}`, "large")}
      <div class="progress-summary">${plan.completedTasks} из ${plan.totalTasks} задач завершено${plan.blockedTasks ? ` · ${plan.blockedTasks} блокер${plan.blockedTasks === 1 ? "" : "а"}` : ""}</div>
      ${plan.estimatedRemainingMs === null || plan.estimatedRemainingMs === undefined ? "" : `<div class="estimate-summary">${renderEstimate(plan)}</div>`}
      <div class="detail-separator"></div>
      <div class="section-heading task-heading"><div><h2>Задачи плана</h2><span>${tasks.length} всего</span></div></div>
      ${tasks.length ? `<div class="task-list">${tasks.map((task, index) => {
        const marker = `<span class="task-marker ${statusClass(task.status)}">${task.status === "done" ? "✓" : task.status === "in_progress" ? "•" : task.status === "blocked" ? "!" : String(index + 1).padStart(2, "0")}</span>`;
        const taskProgress = task.status === "in_progress"
          ? renderProgressBar(null, task.status, `Задача ${task.title}`, "task")
          : "";
        const copy = `<span class="task-copy"><strong>${html(task.title)}<span class="task-disclosure" aria-hidden="true">⌄</span></strong>${task.note ? `<span class="task-note">${html(task.note)}</span>` : ""}${taskProgress}<span class="task-description" hidden>${html(task.description)}</span></span>`;
        const status = `<span class="status-pill ${statusClass(task.status)}"><i></i>${statusLabel(task.status)}</span>`;
        return `<button class="task-row" data-toggle-task type="button" aria-expanded="false">${marker}${copy}${status}</button>`;
      }).join("")}</div>` : `<div class="empty-inline">В плане пока нет задач.</div>`}
      <div class="last-update"><div class="update-icon">↻</div><div><strong>Последнее обновление</strong><span>${html(plan.lastUpdate || "Агент пока не добавил комментарий.")}</span></div><time>${html(formatTime(plan.updatedAt))}</time></div>
    </section>${renderReadErrors()}`;
}

function render(): void {
  if (!app) return;
  const previousContent = (screen === "settings" || screen === "theme-editor")
    ? app.querySelector<HTMLElement>(".content")
    : null;
  const previousScrollTop = previousContent?.scrollTop ?? 0;
  if (!data) {
    app.innerHTML = `<div class="loading-screen"><span class="spinner"></span><strong>Загружаю планы агентов…</strong>${lastError ? `<p>${html(lastError)}</p><button class="primary-button" data-refresh="true" type="button">Повторить</button>` : ""}</div>`;
    return;
  }

  const selectedPlan = selectedPlanId ? data.plans.find((plan) => plan.planId === selectedPlanId) : undefined;
  if (screen === "detail" && !selectedPlan) screen = "overview";

  let page: string;
  if (screen === "settings") {
    page = renderSettings();
  } else if (screen === "theme-editor") {
    page = renderThemeEditor();
  } else if (screen === "detail" && selectedPlan) {
    page = renderPlanDetail(selectedPlan);
  } else if (screen === "active") {
    const activeCountCaption = selectedPlanStatus === "blocked"
      ? "с блокерами"
      : selectedPlanStatus === "in_progress"
        ? "в работе"
        : "в работе или с блокером";
    page = `${renderHeader("Планы в работе", "Все активные и заблокированные планы.")}<section class="plans-section"><div class="section-heading"><div><h2>Активные планы</h2><span>${filteredPlans().length} ${activeCountCaption}</span></div><div class="overview-tools">${renderRefreshButton()}${renderPlanStatusFilter()}${renderFilter(visiblePlans())}</div></div>${renderPlanRowsOrEmpty(filteredPlans())}</section>${renderReadErrors()}`;
  } else if (screen === "archive") {
    page = `${renderHeader("Архив планов", "Завершённые и отменённые планы.")}<section class="plans-section"><div class="section-heading"><div><h2>Завершённые планы</h2><span>${data.completedPlans} выполнено · ${data.plans.filter((plan) => plan.status === "cancelled").length} отменено</span></div>${renderFilter(visiblePlans())}</div>${renderPlanRowsOrEmpty(filteredPlans())}</section>${renderReadErrors()}`;
  } else {
    page = renderOverview();
  }
  const sidebarCompact = sidebarWidth === SIDEBAR_MIN_WIDTH;
  app.innerHTML = `<div class="app-shell ${sidebarCompact ? "sidebar-compact" : ""}" style="--sidebar-width: ${sidebarWidth}px">${renderSidebar()}<div class="sidebar-resizer" data-sidebar-resizer role="separator" aria-orientation="vertical" aria-label="Изменить ширину сайдбара" aria-valuemin="${SIDEBAR_MIN_WIDTH}" aria-valuemax="${SIDEBAR_MAX_WIDTH}" aria-valuenow="${sidebarWidth}" tabindex="0"></div><main class="content">${page}</main></div>`;
  attachHandlers();
  if (previousContent) app.querySelector<HTMLElement>(".content")?.scrollTo(0, previousScrollTop);
}

async function refresh(): Promise<void> {
  if (requestInFlight) return;
  stopAutoRefresh();
  requestInFlight = true;
  const requestedDirectory = configuredDataDirectory;
  const previousVersion = dashboardVersion;
  const hadError = Boolean(lastError);
  try {
    const response = await invoke<DashboardResponse>("load_dashboard", {
      dataDirectory: requestedDirectory || null,
      knownVersion: data ? dashboardVersion : null,
    });
    if (requestedDirectory !== configuredDataDirectory) return;
    if (!response.data && (!data || response.version !== dashboardVersion)) {
      throw new Error("Сервер не передал данные для новой версии дашборда.");
    }
    if (response.data) data = response.data;
    if (data) data.refreshedAtMs = response.refreshedAtMs;
    dashboardVersion = response.version;
    lastError = "";
  } catch (error) {
    lastError = String(error);
  } finally {
    requestInFlight = false;
    // A settings change during IPC must not leave the old source on screen.
    if (requestedDirectory !== configuredDataDirectory) {
      void refresh();
      return;
    }
    const changed = previousVersion !== dashboardVersion;
    if (changed || hadError !== Boolean(lastError)) {
      render();
    } else if (data) {
      const time = app?.querySelector<HTMLElement>(".refresh-time");
      if (time) time.textContent = `Обновлено ${formatTime(data.refreshedAtMs)}`;
    }
    configureAutoRefresh();
  }
}

function clampSidebarWidth(width: number): number {
  return Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, Math.round(width)));
}

function applySidebarWidth(width: number, persist = false): void {
  const requestedWidth = clampSidebarWidth(width);
  sidebarWidth = requestedWidth < SIDEBAR_COMPACT_THRESHOLD ? SIDEBAR_MIN_WIDTH : requestedWidth;
  const shell = app?.querySelector<HTMLElement>(".app-shell");
  const resizer = app?.querySelector<HTMLElement>("[data-sidebar-resizer]");
  shell?.style.setProperty("--sidebar-width", `${sidebarWidth}px`);
  shell?.classList.toggle("sidebar-compact", sidebarWidth === SIDEBAR_MIN_WIDTH);
  resizer?.setAttribute("aria-valuenow", String(sidebarWidth));
  if (persist) {
    localStorage.setItem(SIDEBAR_WIDTH_KEY, String(sidebarWidth));
    localStorage.setItem(SIDEBAR_LAYOUT_VERSION_KEY, "3");
  }
}

function attachHandlers(): void {
  const sidebarResizer = app?.querySelector<HTMLElement>("[data-sidebar-resizer]");
  sidebarResizer?.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    sidebarResizer.setPointerCapture(event.pointerId);
    document.documentElement.classList.add("resizing-sidebar");
    const resize = (pointerEvent: PointerEvent) => {
      pointerEvent.preventDefault();
      applySidebarWidth(pointerEvent.clientX);
    };
    const stopResize = (pointerEvent: PointerEvent) => {
      sidebarResizer.removeEventListener("pointermove", resize);
      sidebarResizer.removeEventListener("pointerup", stopResize);
      sidebarResizer.removeEventListener("pointercancel", stopResize);
      sidebarResizer.removeEventListener("lostpointercapture", stopResize);
      document.documentElement.classList.remove("resizing-sidebar");
      if (sidebarResizer.hasPointerCapture(pointerEvent.pointerId)) sidebarResizer.releasePointerCapture(pointerEvent.pointerId);
      applySidebarWidth(sidebarWidth, true);
    };
    sidebarResizer.addEventListener("pointermove", resize);
    sidebarResizer.addEventListener("pointerup", stopResize);
    sidebarResizer.addEventListener("pointercancel", stopResize);
    sidebarResizer.addEventListener("lostpointercapture", stopResize);
  });
  sidebarResizer?.addEventListener("keydown", (event) => {
    const step = event.shiftKey ? 24 : 8;
    if (event.key === "ArrowLeft") applySidebarWidth(sidebarWidth - step, true);
    else if (event.key === "ArrowRight") applySidebarWidth(
      sidebarWidth === SIDEBAR_MIN_WIDTH ? SIDEBAR_COMPACT_THRESHOLD : sidebarWidth + step,
      true,
    );
    else if (event.key === "Home") applySidebarWidth(SIDEBAR_MIN_WIDTH, true);
    else if (event.key === "End") applySidebarWidth(SIDEBAR_MAX_WIDTH, true);
    else return;
    event.preventDefault();
  });

  const planDescription = app?.querySelector<HTMLElement>(".plan-description-text");
  const planDescriptionToggle = app?.querySelector<HTMLButtonElement>("[data-plan-description-toggle]");
  if (planDescription && planDescriptionToggle) {
    planDescriptionToggle.addEventListener("click", () => {
      const expanded = planDescription.classList.toggle("expanded");
      planDescriptionToggle.textContent = expanded ? "Свернуть" : "Развернуть";
      planDescriptionToggle.setAttribute("aria-expanded", String(expanded));
    });
  }

  app?.querySelectorAll<HTMLButtonElement>("[data-toggle-task]").forEach((button) => {
    button.addEventListener("click", () => {
      const description = button.querySelector<HTMLElement>(".task-description");
      if (!description) return;
      const expanded = description.hidden;
      description.hidden = !expanded;
      button.setAttribute("aria-expanded", String(expanded));
      button.classList.toggle("expanded", expanded);
    });
  });

  app?.querySelectorAll<HTMLButtonElement>("[data-stat-route]").forEach((button) => {
    button.addEventListener("click", () => {
      const target = button.dataset.statRoute as Screen;
      screen = target;
      selectedPlanId = null;
      selectedChat = "all";
      selectedPlanStatus = button.dataset.statStatus === "blocked" ? "blocked" : "all";
      render();
      void refresh();
    });
  });

  app?.querySelectorAll<HTMLButtonElement>("[data-screen]").forEach((button) => {
    button.addEventListener("click", () => {
      const nextScreen = button.dataset.screen as Screen;
      const changedPage = screen !== nextScreen || selectedPlanId !== null;
      screen = nextScreen;
      selectedPlanId = null;
      selectedChat = "all";
      selectedPlanStatus = "all";
      render();
      if (changedPage) void refresh();
    });
  });

  if (app) bindSelects(app, (id, value) => {
    if (id === "plan-status-filter") selectedPlanStatus = value as ActivePlanFilter;
    if (id === "chat-filter") selectedChat = value;
    render();
  });

  const settingsForm = app?.querySelector<HTMLElement>("#settings-form");
  const dataDirectoryInput = settingsForm?.querySelector<HTMLInputElement>("#data-directory");
  dataDirectoryInput?.addEventListener("change", () => {
    const nextDirectory = dataDirectoryInput.value.trim();
    dataDirectoryInput.value = nextDirectory;
    if (nextDirectory === configuredDataDirectory) return;
    configuredDataDirectory = nextDirectory;
    if (configuredDataDirectory) localStorage.setItem(DATA_DIRECTORY_KEY, configuredDataDirectory);
    else localStorage.removeItem(DATA_DIRECTORY_KEY);
    void refresh();
  });
  app?.querySelector<HTMLButtonElement>("[data-reset-directory]")?.addEventListener("click", () => {
    if (!configuredDataDirectory) return;
    configuredDataDirectory = "";
    localStorage.removeItem(DATA_DIRECTORY_KEY);
    if (dataDirectoryInput) dataDirectoryInput.value = "";
    void refresh();
  });

  const autoRefreshCheckbox = settingsForm?.querySelector<HTMLInputElement>("#auto-refresh-enabled");
  const intervalInput = settingsForm?.querySelector<HTMLInputElement>("#refresh-interval");
  const intervalMessage = settingsForm?.querySelector<HTMLElement>("#refresh-interval-message");
  const showIntervalMessage = (message = ""): void => {
    if (!intervalMessage) return;
    intervalMessage.textContent = message;
    intervalMessage.hidden = !message;
  };
  autoRefreshCheckbox?.addEventListener("change", () => {
    autoRefreshEnabled = autoRefreshCheckbox.checked;
    localStorage.setItem(AUTO_REFRESH_KEY, String(autoRefreshEnabled));
    if (intervalInput) intervalInput.disabled = !autoRefreshCheckbox.checked;
    configureAutoRefresh();
  });
  intervalInput?.addEventListener("change", () => {
    const interval = Number(intervalInput.value);
    if (!Number.isInteger(interval) || interval < 1 || interval > 86400) {
      showIntervalMessage("Укажи целое число от 1 до 86 400 секунд.");
      return;
    }
    refreshIntervalSeconds = interval;
    localStorage.setItem(REFRESH_INTERVAL_KEY, String(refreshIntervalSeconds));
    configureAutoRefresh();
    showIntervalMessage("");
  });

  app?.querySelector<HTMLButtonElement>("[data-open-theme-editor]")?.addEventListener("click", () => {
    themeEditorDraft = createThemeEditorDraft(customTheme);
    screen = "theme-editor";
    render();
  });
  app?.querySelector<HTMLButtonElement>("[data-theme-editor-back]")?.addEventListener("click", () => {
    themeEditorDraft = null;
    screen = "settings";
    render();
  });

  const themeEditor = app?.querySelector<HTMLFormElement>("#theme-editor");
  const editorMessage = themeEditor?.querySelector<HTMLElement>("#theme-editor-message");
  const showThemeEditorMessage = (message = "", error = false): void => {
    if (!editorMessage) return;
    editorMessage.textContent = message;
    editorMessage.hidden = !message;
    editorMessage.classList.toggle("settings-error", error);
  };
  const readEditorDraft = (): ThemeEditorDraft | null => {
    if (!themeEditor) return null;
    const name = themeEditor.querySelector<HTMLInputElement>("#custom-theme-name")?.value ?? "";
    const colors = {} as Record<CustomColorKey, string>;
    for (const [key] of CUSTOM_COLOR_FIELDS) {
      const color = normalizeColor(themeEditor.querySelector<HTMLInputElement>(`[data-custom-color="${key}"]`)?.value);
      if (!color) return null;
      colors[key] = color;
    }
    return { name, colors };
  };
  const readEditorTheme = (): CustomTheme | null => {
    const draft = readEditorDraft();
    return draft ? parseCustomTheme({ version: 1, name: draft.name, colors: draft.colors }) : null;
  };
  const syncThemeEditorDraft = (): ThemeEditorDraft | null => {
    const draft = readEditorDraft();
    if (draft) themeEditorDraft = draft;
    return draft;
  };
  const updateEditorPreview = (): void => {
    if (!themeEditor) return;
    const preview = themeEditor?.querySelector<HTMLElement>(".theme-live-preview");
    const draft = syncThemeEditorDraft();
    if (!preview || !draft) return;
    for (const [key] of CUSTOM_COLOR_FIELDS) preview.style.setProperty(`--${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`, draft.colors[key]);
    themeEditor.querySelectorAll<HTMLOutputElement>("output").forEach((output) => {
      const input = output.previousElementSibling as HTMLInputElement | null;
      if (input) output.value = input.value.toUpperCase();
    });
  };
  themeEditor?.querySelector<HTMLInputElement>("#custom-theme-name")?.addEventListener("input", updateEditorPreview);
  themeEditor?.querySelectorAll<HTMLInputElement>("[data-custom-color]").forEach((input) => input.addEventListener("input", updateEditorPreview));
  themeEditor?.addEventListener("submit", (event) => {
    event.preventDefault();
    const nextCustomTheme = readEditorTheme();
    if (!nextCustomTheme) {
      showThemeEditorMessage("Укажи название и корректные цвета для всех полей.", true);
      return;
    }
    customTheme = nextCustomTheme;
    themeEditorDraft = null;
    localStorage.setItem(CUSTOM_THEME_KEY, JSON.stringify(customTheme));
    theme = "custom";
    localStorage.setItem(THEME_KEY, theme);
    applyTheme(theme);
    screen = "settings";
    render();
  });
  themeEditor?.querySelector<HTMLInputElement>("#custom-theme-import")?.addEventListener("change", async (event) => {
    if (!themeEditor) return;
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    try {
      const imported = parseCustomTheme(JSON.parse(await file.text()));
      if (!imported) throw new Error("Файл должен содержать версию 1, название и все цвета в формате #RRGGBB.");
      themeEditorDraft = createThemeEditorDraft(imported);
      themeEditor.querySelector<HTMLInputElement>("#custom-theme-name")!.value = imported.name;
      for (const [key] of CUSTOM_COLOR_FIELDS) themeEditor.querySelector<HTMLInputElement>(`[data-custom-color="${key}"]`)!.value = imported.colors[key];
      updateEditorPreview();
      showThemeEditorMessage("Тема загружена. Сохрани её, чтобы применить.");
    } catch (error) {
      showThemeEditorMessage(error instanceof Error ? error.message : "Не удалось прочитать JSON-файл.", true);
    } finally { input.value = ""; }
  });
  themeEditor?.querySelector<HTMLButtonElement>("[data-export-custom-theme]")?.addEventListener("click", () => {
    if (!themeEditor) return;
    const exportTheme = readEditorTheme();
    if (!exportTheme) {
      showThemeEditorMessage("Сначала укажи название и корректные цвета.", true);
      return;
    }
    const blob = new Blob([JSON.stringify(exportTheme, null, 2)], { type: "application/json" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = "chasing-plans-theme.json";
    link.click();
    URL.revokeObjectURL(link.href);
  });

  app?.querySelectorAll<HTMLButtonElement>("[data-theme-choice]").forEach((button) => {
    button.addEventListener("click", () => {
      const selectedTheme = button.dataset.themeChoice ?? null;
      if (!isThemeId(selectedTheme)) return;
      if (selectedTheme === "custom" && !customTheme) return;
      theme = selectedTheme;
      localStorage.setItem(THEME_KEY, theme);
      applyTheme(theme);
      render();
    });
  });

  app?.querySelectorAll<HTMLButtonElement>("[data-open-plan]").forEach((button) => {
    button.addEventListener("click", () => {
      selectedPlanId = button.dataset.openPlan ?? null;
      screen = "detail";
      render();
      void refresh();
    });
  });

  app?.querySelectorAll<HTMLButtonElement>("[data-back]").forEach((button) => {
    button.addEventListener("click", () => {
      screen = "overview";
      selectedPlanId = null;
      render();
      void refresh();
    });
  });

  app?.querySelectorAll<HTMLButtonElement>("[data-archive-plan]").forEach((button) => {
    button.addEventListener("click", async () => {
      const planId = button.dataset.archivePlan;
      if (!planId || archivingPlanId) return;
      if (!window.confirm("Отменить этот план и переместить его в архив?")) return;
      archivingPlanId = planId;
      button.disabled = true;
      button.setAttribute("aria-busy", "true");
      try {
        await invoke("archive_plan", { planId, dataDirectory: configuredDataDirectory || null });
        screen = "archive";
        selectedPlanId = null;
        selectedChat = "all";
        selectedPlanStatus = "all";
        await refresh();
      } catch (error) {
        archivingPlanId = null;
        lastError = `Не удалось архивировать план: ${String(error)}`;
        render();
      } finally {
        archivingPlanId = null;
      }
    });
  });

  app?.querySelectorAll<HTMLButtonElement>("[data-refresh]").forEach((button) => {
    button.addEventListener("click", () => void refresh());
  });


}

function stopAutoRefresh(): void {
  if (autoRefreshTimer !== null) {
    window.clearTimeout(autoRefreshTimer);
    autoRefreshTimer = null;
  }
}

function shouldAutoRefresh(): boolean {
  // Use the resolved source so CHASING_PLANS_DATA_DIR still works.
  const source = data?.dataDirectory ?? configuredDataDirectory;
  return autoRefreshEnabled && Boolean(source) && document.visibilityState === "visible";
}

function configureAutoRefresh(): void {
  stopAutoRefresh();
  if (!requestInFlight && shouldAutoRefresh()) {
    // Schedule after IPC finishes instead of waking up during a slow request.
    autoRefreshTimer = window.setTimeout(() => {
      autoRefreshTimer = null;
      if (shouldAutoRefresh()) void refresh();
    }, refreshIntervalSeconds * 1000);
  }
}

void refresh();
document.addEventListener("visibilitychange", () => {
  configureAutoRefresh();
  if (shouldAutoRefresh()) void refresh();
});
