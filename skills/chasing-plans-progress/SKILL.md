---
name: chasing-plans-progress
description: Record and maintain developer-authored work plans in the JSON format consumed by the Chasing Plans dashboard.
---

# Chasing Plans progress reporting

Use this skill when a developer wants a multi-step effort represented in the Chasing Plans dashboard. The skill defines the file and JSON contract; it does not prescribe a planning method, task breakdown, implementation order, or writing style.

## Planning should stay developer-led

- If the developer already has tasks or an existing plan, preserve their intent, wording, order, and chosen level of detail. Do not silently split, combine, rename, reorder, or expand tasks.
- If the developer asks for help decomposing a larger request, help choose a useful breakdown at the granularity they prefer. There is no required number or size of tasks: a plan can contain three tasks, 34 tasks, or any other useful number. Do not invent work just to make a plan look more complete.
- Plans may evolve as the work becomes clearer. Add, remove, or adjust tasks to reflect the developer's decisions, and retain stable IDs for tasks that continue.
- Keep the developer's voice and terminology. Do not rewrite prose to match the examples in this skill. Descriptions may be brief or detailed; add only information needed to preserve the intended meaning and support the requested work.
- Ask a question only when essential information is missing and cannot be represented faithfully. Do not require approval of the plan before authorized work begins.

## Ownership

- The main agent creates and maintains the shared plan file.
- Subagents report task results to the main agent; they do not edit the shared plan file. The main agent updates it using those results.
- The dashboard only reads plan files and never changes them.

## File location

Create one JSON file directly in:

```text
~/Documents/Codex/agent-progress/plans/<plan_id>.json
```

Create the directory if needed. The filename must be exactly `<plan_id>.json`. Reuse an issue key when available; otherwise choose a short unique ID using letters, digits, hyphens, or underscores. Keep the ID stable while maintaining the same plan.

## Required JSON contract

New plans must use schema version 2 and follow `docs/plan.schema.json`. The application rejects unknown fields, so do not add custom properties. Every required field must be present, non-empty where applicable, and truthful to the developer's plan.

Required plan fields:

- `schema_version`: exactly `2` for new plans. The dashboard can still read legacy version 1 plans, whose descriptions may be absent; do not create new version 1 plans.
- `plan_id`: non-empty stable ID. It must match the JSON filename.
- `title`: non-empty name that identifies the developer's effort. Preserve their wording where possible.
- `description`: non-empty summary of the overall effort, using the developer's intent and style. It describes what the plan as a whole is meant to accomplish; it is not required to follow a template or fixed length.
- `chat_title`: non-empty chat title when available; otherwise use a short relevant title. Do not invent a thread ID.
- `project` and `repository`: non-empty names of the project and repository. Use available workspace details; do not guess if they cannot be established.
- `status`: one of `in_progress`, `blocked`, `completed`, `cancelled`.
- `updated_at`: current UTC time in the exact format `YYYY-MM-DDTHH:MM:SSZ` (for example, `2026-12-03T12:40:00Z`). The `T` between date and time and the trailing `Z` are required; a space separator, local time, timezone offset, or missing suffix is invalid.
- `tasks`: an array of the developer's chosen tasks. It may be empty; do not invent tasks to fill it.

Each task must contain:

- `id`: non-empty and unique within the plan. Preserve the ID when continuing the same task.
- `title`: non-empty and in the developer's terminology and style.
- `description`: non-empty for schema version 2. Keep the developer's wording and chosen level of detail. When authoring text for them, state the concrete work, relevant constraints, and expected result; include a short sequence of execution steps when that helps the agent complete the task. No fixed length or description template is required.
- `status`: one of `todo`, `in_progress`, `blocked`, `done`.
- `note`: optional short context, such as a blocker. Do not use it as a substitute for the task description.
- `started_at` and `completed_at`: mandatory timing records as work progresses. Record `started_at` when starting a task (required for newly started `in_progress` tasks) and both timestamps when completing it (required for newly completed `done` tasks). Leave future timestamps absent for `todo` tasks; preserve recorded timestamps when a task becomes blocked. Use UTC timestamps in the format `YYYY-MM-DDTHH:MM:SSZ` or with up to three fractional digits before `Z` (milliseconds). They must match `^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$`. Set `started_at` when work on the task begins and `completed_at` when it is marked `done`; keep `completed_at` later than `started_at`. The dashboard uses timed completed tasks to estimate the remaining work duration.

`last_update` is optional in the schema. Include or update it when a concise progress note is useful; do not treat it as a required field or as a replacement for plan/task descriptions. Do not add a progress percentage; the dashboard computes it from task statuses. No extra fields are allowed at the plan or task level. Preserve the schema's exact status values.

## Recording and maintaining a plan

### Writing `updated_at`

- Generate the timestamp from a timezone-aware UTC clock. For example, in Python use `datetime.now(timezone.utc).replace(microsecond=0).strftime("%Y-%m-%dT%H:%M:%SZ")`.
- Do not construct the value from a local-time string or remove a timezone suffix from formatted output; this can leave a space in place of the required `T` or silently lose UTC information.
- Before saving, validate that the value matches `^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$` and parses as a real UTC datetime. Write the updated plan atomically only after validation.

- Save the plan before or as substantive multi-step work begins when it should be tracked. The task list can be refined during the work; it does not need to be exhaustive upfront.
- Use task statuses to reflect the developer's progress. Mark a task `done` when its work is complete. Mark a task `blocked` only when it cannot proceed, and record a useful blocker in `note` or `last_update` when available.
- Always track task duration: save `started_at` with the transition to `in_progress`, then save `completed_at` with the transition to `done`. Preserve the original start time across updates and pauses. Generate both from the actual UTC clock; do not guess timestamps for work that was not observed. When continuing a legacy task without a recorded start, record the observed resumption time and explain the partial timing in `note`; do not fabricate its earlier start.
- Before each save, ensure newly started tasks have `started_at` and newly completed tasks have both timestamps with `completed_at` later than `started_at`. ETA becomes available after at least one timed task is completed, provided work remains and neither the plan nor any task is blocked (cancelled plans also have no ETA).
- Set the plan to `blocked` only when no meaningful plan work can continue. If some tasks can proceed, keep the plan `in_progress`.
- Mark the plan `completed` when all planned work is complete; use `cancelled` only when the developer cancels the effort.
- Refresh `updated_at` whenever the plan changes. Preserve existing plan content and task IDs unless the developer changes scope.
- Write updates atomically: save a temporary file beside the plan, then rename it to `<plan_id>.json`. Do not create an event log or snapshots; the dashboard reads only the current file.

## Shape example

This example illustrates the JSON field names and status values only. Its task breakdown and wording are not a required pattern.

```json
{
  "schema_version": 2,
  "plan_id": "PD-1521",
  "title": "Управление доступами",
  "description": "Обновить управление доступами так, чтобы поведение ролей соответствовало требованиям продукта.",
  "chat_title": "PD-1521 · Форма профиля",
  "project": "prostodelaj",
  "repository": "prostodelaj-frontend",
  "status": "in_progress",
  "updated_at": "2026-12-03T12:40:00Z",
  "tasks": [
    {
      "id": "form",
      "title": "Сохранение формы при смене роли",
      "description": "Сохранить введённые значения при переключении роли и проверить возврат к исходной роли.",
      "status": "done",
      "started_at": "2026-12-03T12:40:00Z",
      "completed_at": "2026-12-03T12:52:00Z"
    }
  ]
}
```
