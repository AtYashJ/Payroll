# PayNest

Multi-store retail payroll system: attendance, leave, incentives, deductions, automatic monthly
payroll with review by exception, and payslips. B.Tech Semester 6 major project.

The full design is in `docs/PayNest_Handoff_Brief.pdf` (decisions, rules, calculation spec, test cases).

## Where things are
| Path | What it is | Status |
|---|---|---|
| `docs/PayNest_Handoff_Brief.pdf` | Design brief: roles, rules, calculation spec, roadmap | Done |
| `db/migrations/0001_init.sql` | PostgreSQL 16 schema, 25 tables, constraints, triggers, row-level security | Done, tested |
| `docs/er-diagram.mermaid` | ER diagram of the schema | Done |
| `packages/payroll-core` | Payroll engine (pure functions, integer paise), 50 tests | Done, review checkpoint |
| `docs/openapi.yaml` | API contract, 76 operations, role list on every operation | Done, lints clean |
| `db/migrations/0002_user_display_name.sql` | Display name for every account (head managers have no employee record) | Done |
| `apps/api` | Server: health check, migration tool, seed script, password hashing, store-scoped database access, **login/sessions/lock-out/CSRF, role and store checks on all 76 operations, stores and manager accounts** | Done, 139 tests |
| `apps/web` | Web starter (React + Vite), served by the API in production | Done, builds |
| `docs/ci-workflow.yml` | Automatic tests on every push (engine, API with a real database, web build) | Written and tested on a clean copy; becomes active once it is moved to `.github/workflows/ci.yml` |

## Rules for everyone (people and AI assistants) working on this
- The brief is the source of truth. Do not change a decision in it without the project owner's say-so.
- Store policy values (shifts, thresholds, quotas, rules, payroll date) have no defaults; managers enter them.
- Money is integer paise. Never floating point.
- Leave is never approved automatically.

## Run it
See `docs/GETTING_STARTED.md`.

## Next
Task 8: employees, salaries, store settings and holidays. Operations not built yet answer `501 NOT_IMPLEMENTED` but are already fully guarded.
