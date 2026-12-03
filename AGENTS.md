# Agent progress reporting

For any non-trivial coding task in this repository, the main agent owns one progress plan in `~/Documents/Codex/agent-progress/plans/<plan_id>.json`.

- Create the plan when work starts, then continue without waiting for approval. The dashboard observes progress; it does not control work.
- Only the main agent edits the plan. Subagents report results to the main agent, which updates the plan.
- Follow the exact schema and update rules in [skills/chasing-plans-progress/SKILL.md](skills/chasing-plans-progress/SKILL.md).
- Keep the dashboard data read-only from the application's perspective. Do not write plans into this repository.
