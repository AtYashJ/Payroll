# Getting started (Windows, step by step)

You need: **Git**, **Node.js 22 or newer**, and **Docker Desktop** (it runs the database for you).
Open the project folder in VS Code and use its terminal.

1. Start the database (once per computer start):

       docker compose up -d

2. Install everything:

       npm run install:all

3. Create your settings file. Copy `apps/api/.env.example` to `apps/api/.env`:

       copy apps\api\.env.example apps\api\.env

   Open `apps/api/.env` and change the two `change-me-...` passwords, the `SESSION_SECRET` (long and random)
   and the `SEED_HEAD_PASSWORD` (at least 10 characters). Keep `.env` private; it is ignored by Git.

4. Build the database and create your company and head manager:

       npm run db:migrate
       npm run db:seed

5. Check that everything works. You should see all tests pass and nothing skipped:

       npm test

6. Run the app (two terminals):

       npm run dev:api      # server on http://localhost:3000, health page: /api/v1/health
       npm run dev:web      # web app on http://localhost:5173

## Rules of the project (for people and AI assistants)
- `docs/PayNest_Handoff_Brief.pdf` is the source of truth for rules and decisions.
- `docs/openapi.yaml` is the source of truth for the API.
- **Never edit a migration that is already applied.** Add a new file `db/migrations/0003_...sql`. The migration tool refuses changed files.
- Store policy values have no defaults. Money is integer paise. Leave is never approved automatically.
- Every store-level database query goes through `withStoreScope` (`apps/api/src/db/pool.ts`).

## Switching on the automatic tests (once)
GitHub only runs tests from the folder `.github/workflows/`. The file is ready as `docs/ci-workflow.yml`.
On github.com: open that file, click the pencil icon (Edit), change the file name at the top to
`.github/workflows/ci.yml`, and click **Commit changes**. After that, every push runs the tests
and the result shows on the Actions tab.
