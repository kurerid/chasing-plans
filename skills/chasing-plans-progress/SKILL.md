---
name: chasing-plans-progress
description: Create and maintain a machine-readable progress plan for a multi-step task monitored by the Chasing Plans dashboard.
---

# Chasing Plans progress reporting

Use this workflow for non-trivial implementation tasks that have multiple steps. This is progress reporting only: do not ask for plan approval, pause implementation for the dashboard, or treat dashboard state as permission to act.

## Ownership

- The main agent creates and maintains the plan file.
- Subagents do not edit the shared plan file. The main agent translates their results into task status updates.
- The dashboard only reads plan files and never changes them.

## File location and identity

Create one JSON file directly in:

```text
~/Documents/Codex/agent-progress/plans/<plan_id>.json
```

Create the `plans` directory if it does not exist yet.

Use an existing issue key as `plan_id` when available. Otherwise create a short unique slug with a UTC timestamp suffix. Keep the filename equal to `<plan_id>.json` and use only letters, digits, hyphens, and underscores in the ID.

Set `chat_title` to the current Codex task/chat title when visible. If it is not visible, use a short task title. Set `project` to the workspace/project name and `repository` to the repository name. Do not invent a Codex thread ID.

## JSON contract

Every plan must have this structure and use these exact status values:

```json
{
  "schema_version": 2,
  "plan_id": "PD-1521",
  "title": "Управление доступами",
  "description": "Подробно опиши цель и ожидаемый результат плана, основные изменения и важные ограничения. Можно использовать несколько предложений и переносы строк.",
  "chat_title": "PD-1521 · Форма профиля",
  "project": "prostodelaj",
  "repository": "prostodelaj-frontend",
  "status": "in_progress",
  "updated_at": "2026-12-03T12:40:00Z",
  "last_update": "Проверка прав завершена, перехожу к сохранению черновика.",
  "tasks": [
    { "id": "inspect", "title": "Изучить текущую модель прав", "description": "Проверить, где хранятся роли и как текущие проверки доступа применяются в интерфейсе и API.", "status": "done" },
    { "id": "form", "title": "Сохранить форму при смене роли", "description": "Сохранить несохранённые значения формы при изменении роли и восстановить их после повторной загрузки данных.", "status": "in_progress", "note": "После обновления формы" }
  ]
}
```

Plan status: `in_progress`, `blocked`, `completed`, `cancelled`.

Task status: `todo`, `in_progress`, `blocked`, `done`.

`description` is required for both the plan and every task. For the plan, describe the goal, expected result, scope, and relevant constraints. For each task, describe the concrete work and its expected outcome; keep the title concise and put detail in `description`. `updated_at` is an ISO 8601 timestamp in UTC. `last_update` is one concise sentence about the latest meaningful change. Each task needs a stable unique `id`, a concise `title`, a `description`, and a status. `note` is optional and should be used for a short task-level blocker or context. New plans use `schema_version: 2`; the dashboard also reads older version 1 plans, which may omit descriptions.

Do not store a progress percentage; the dashboard computes it as `done / total tasks`. Keep task IDs stable while updating a plan. The full contract is also in `docs/plan.schema.json` in the dashboard project.

## Update cadence

1. Before substantive work, write a concrete task breakdown and set the plan to `in_progress`.
2. After completing a task, mark it `done`; mark the current task `in_progress` when work shifts to it.
3. If a task cannot proceed, mark that task `blocked` and explain the blocker in `note` and `last_update`. Set the plan to `blocked` only when the overall plan cannot make meaningful progress. If other tasks can continue, leave the plan `in_progress`.
4. When a blocker clears, update the task and plan status and describe the change in `last_update`.
5. Mark the plan `completed` only after every task is done. Use `cancelled` only when the user cancels the work.
6. On every update, refresh `updated_at` and `last_update`.

Write updates atomically: save a temporary file beside the plan file, then rename it to `<plan_id>.json`. Do not create an event log or preserve old snapshots; the dashboard reads only the current state.
