# Skills

Checked 24 December 2026, at the start of phase 0. Repeat at the start of each phase.

Phase 1 used `postgresql-table-design`, `api-and-interface-design`, `docker-build-strategies`,
`golang-concurrency`, `golang-testing`, `k6` and `github-actions-hardening`. Nothing new was installed.

Phase 2 used `nodejs-backend-patterns`, `security-review`, `impeccable`, `vercel-react-best-practices`,
`accessibility` and `playwright-best-practices`. Nothing new was installed. `impeccable`'s round of picking
from several designs was skipped, because the look was already chosen.

Phase 3 used `postgresql-table-design`, `api-and-interface-design`, `k6`, `playwright-best-practices`,
`accessibility` and `security-review`. Nothing new was installed.

Looked in: the session's skill list, `~/.claude/skills`, `~/.agents/skills`, installed plugins.
This project has no `.claude/skills` folder yet.

## Installed and used

| Skill | What it is for | Phase |
|---|---|---|
| `ponytail` | Smallest change that fully works. Active all session. | All |
| `ponytail-review` or `code-review` | Review of each branch before merge | All |
| `find-skills` | This inventory | Start of each phase |
| `github-actions-hardening` | Before any workflow file | 0, 4 |
| `security-review` | Before merging auth, uploads or code execution | 1, 2, 3, 5 |
| `nodejs-backend-patterns` | API structure, validation, errors | 2, 3 |
| `impeccable` | Design system, then building and reviewing screens | 2, 3, 5 |
| `emil:animate` | Leaderboard rank changes, panel motion | 3 |
| `emil:break-ui` | Long names, empty and huge data on each screen | 2, 3 |
| `vercel-react-best-practices` | React performance | 2, 3, 5 |
| `web-design-guidelines` | UI check before each phase closes | 2, 3, 5 |
| `dataviz` | Grafana dashboards, contest statistics | 4 |
| `claude-api` | AI hints | 6 |

`frontend-design` and `design-taste-frontend` also cover UI. Using three design skills together gives
conflicting advice, so `impeccable` is the only one used here.

`pytest-coverage` is named in CLAUDE.md but not listed, because no Python is planned.

Left out as unrelated: all `threejs-*`, `watch`, Office and Google file skills, `emil:write-swift`,
`emil:animate-expo`, `morning`, `import-memory`.

## Installed from the shortlist

Install counts are from skills.sh on 24 December 2026. Stars are for the whole repository.

| Skill | Source | Installs | Stars | Used for | Phase |
|---|---|---|---|---|---|
| `golang-concurrency` | samber/cc-skills-golang | 47K | 4,199 | Go: worker pool, shutdown | 1 |
| `golang-testing` | samber/cc-skills-golang | 49.1K | 4,199 | Go: tests, race detector | 1 |
| `docker-build-strategies` | docker/skills (official) | 3.8K | 695 | Docker: runner images | 1 |
| `k6` | grafana/skills (official) | 6.1K | 343 | Load testing | 1, 3 |
| `api-and-interface-design` | addyosmani/agent-skills | 97.3K | 126,548 | API design, idempotency keys | 1, 2 |
| `playwright-best-practices` | currents-dev/playwright-best-practices-skill | 124.7K | 462 | End-to-end tests | 2, 3 |

Also installed, but not on the shortlist and not reviewed yet: `postgresql-table-design`,
`golang-database`, `golang-observability`. Read them before phase 1 uses them.

## Shortlisted, not installed

| Skill | Source | Installs | Stars | Gap it fills | Phase |
|---|---|---|---|---|---|
| `accessibility` | addyosmani/web-quality-skills | 84.8K | 3,359 | WCAG 2.2 checks | 2, 3 |
| `observability-and-instrumentation` | addyosmani/agent-skills | 86.5K | 126,548 | Logs, metrics, alerts, runbooks | 1, 4 |
| `supabase-postgres-best-practices` | supabase/agent-skills (official) | 529.5K | 3,273 | Not needed if `postgresql-table-design` is good enough | 1 |

What was read: every `SKILL.md` above in full, the one script in `docker-build-strategies`, and
`k6/SETUP.md`. The k6 examples were searched for URLs and shell commands, not read line by line.
The other reference files were not read. Nothing seen sends data out or asks for secrets.

Things to know:

- The two Go skills suggest installing `gotests` and starting several sub-agents. Neither is needed.
- The k6 examples target Grafana's public demo site and load helper code from `jslib.k6.io`. Our
  scripts will target only our own server.

## Considered and not recommended

| Area | Skill | Why not |
|---|---|---|
| Go | `golang-security` | Mostly web and crypto advice. The judge's risk is the sandbox, which it does not cover. |
| Docker | `docker-compose-patterns` | Compose use here is small |
| Load testing | `sickn33/...@k6-load-testing` | 122 installs, and an official one exists |
| Redis | `redis/agent-skills` | No mention of consumer groups or crash recovery in the repository |
| Observability | `grafana/skills@prometheus` | Look again in phase 4 |
| Documentation | `documentation-and-adrs` | CLAUDE.md already sets the format for decisions and the README |
| CI | `github-actions-templates` | The installed hardening skill is enough |
