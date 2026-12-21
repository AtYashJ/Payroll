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
| `apps/api`, `apps/web` | Backend and frontend | Not started |

## Rules for everyone (people and AI assistants) working on this
- The brief is the source of truth. Do not change a decision in it without the project owner's say-so.
- Store policy values (shifts, thresholds, quotas, rules, payroll date) have no defaults; managers enter them.
- Money is integer paise. Never floating point.
- Leave is never approved automatically.

## Next
Project skeleton (API server, CI, running the migration, seed script), then authentication and store separation.
