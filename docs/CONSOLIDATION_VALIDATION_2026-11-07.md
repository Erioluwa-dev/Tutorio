# Consolidated PR validation — 7 November 2026

Combines PR #2 (`97fc99a9e3373d2580060da5f8cc07f6f46ecaf9`) and PR #3 (`3be93ca836331271c9d901d22c9dccd31ac0a4c7`) against main `c47040b947612615e50fc0db19c6a4d6ecc5bd5a`, preserving both commit histories.

## Review fixes

- Upload file/byte and photo allowances are reserved atomically under a user-row lock before external work. Reservations remain on failure or deletion and do not rely on successful telemetry. No lock spans storage or provider calls.
- Preserve PR #2's exact `0008_tricky_pete_wisdom` SQL and journal identity. Renumber the input/output migrations to 0009–0011 and add 0012 for photo reservations. Snapshots include both branches' schema changes; Drizzle generation reports no schema drift.
- Resolve sandbox assets through package locations, explicitly trace the Pyodide runtime and pinned wheels, and enforce wheel integrity checks in the web build. Remove the broad repository-directory probing that caused Turbopack warnings.

## Tests

476 selected tests passed; this is not a claim that the full workspace suite was run.

| Command | Result |
| --- | --- |
| `bun test packages/ai/src packages/core/src packages/content/src apps/web/src --timeout 60000` | 373 passed, zero failed |
| `bun test packages/db/src/generation.test.ts packages/db/src/upload-quotas.test.ts packages/learning/src/materials/service.test.ts packages/learning/src/working-photo/service.test.ts --timeout 60000` | 57 passed, zero failed |
| `bun test packages/db/src/migrations.test.ts --timeout 60000` | 1 passed, zero failed |
| `bun test packages/learning/src/generation.test.ts packages/learning/src/notes/notes.test.ts packages/learning/src/streaming.test.ts --timeout 60000` | 45 passed, zero failed |

The last three commands used `TEST_DATABASE_URL` pointing exclusively to a new temporary Postgres 18 cluster bound to `127.0.0.1:55439`. Production database credentials were not used. Fresh migrations ran for each test database. The upgrade regression starts at main's migration 0007, upgrades through PR #2's migration 0008, then applies the remaining migrations and verifies that reapplying them is a no-op, legacy quotas survive, photo failover traces count once, and the new enum, attempt column and material search column exist.

## Static checks and packaging

- All package typechecks passed, including final database and web typechecks after adding the migration regression and package smoke script.
- Web production build passed with its wheel integrity gate and without the two sandbox tracing warnings. One initial build was interrupted by Next.js's security-upgrade advisory; retrying the build succeeded. The framework version was not changed in this PR; its upgrade recommendation remains a separate follow-up.
- `bun run --cwd packages/db db:generate --name verify_schema` reported no schema changes.
- All six package lint commands passed, run sequentially to limit host memory contention.
- `bun run --cwd apps/web check:sandbox-package` passed from a clean reconstruction of the route trace, with the smoke bundle placed under the app's `.next/server/chunks` directory. Python printed the expected output, importing the host bridge failed, and the SymPy checker accepted `2(x+1)` as equivalent to `2x+2`.
- Early sandbox smoke attempts timed out during competing build/static checks; the final run passed without increasing the sandbox's runtime limits.

## Deployment and remaining scope

Apply migrations 0008–0012 before deploying the combined app. A database already on PR #2's 0008 can continue from 0009. Production object storage still needs its configured credentials. Live AI providers, a live storage bucket, browser flows and the outstanding human curriculum review were not exercised by this validation.
