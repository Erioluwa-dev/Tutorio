# Audit evidence and reproduction

The dated JSON files and screenshots record the 18 October 2026 audit. Browser and runtime captures precede PR #1's fixes; the database capture was refreshed after the existing study-notes migration and passes all 26 tables. The screenshots show only the temporary **Tutorio Audit** account. They demonstrate exercised behavior, not a complete visual or release review.

Current remediation status is in [the audit report](PROJECT_STATUS_AUDIT_2026-10-18.md). Post-fix automated results are in [the validation record](PR_VALIDATION_2026-10-19.json), which lists each command, exit code, test count, duration, and timeout status. Learning files run in separate processes to release their in-memory databases between files. Each validation process has a three-minute hard limit; the production build has four minutes.

## Manual reproduction

Run commands from the repository root after `bun install`. The three scripts are manual audit tools, covered by their packages' normal typecheck/lint. They are not imported by the application or discovered as automated tests.

The relocated scripts were typechecked and linted during PR finalization. Their live provider, browser, and configured-database operations were not rerun; the dated captures remain the historical evidence described above.

| Command | Resources and effects |
|---|---|
| `bun --env-file=.env.local packages/db/src/audit/db.ts` | Reads the schema through `DATABASE_URL` using zero-row queries. Writes the dated database JSON; exits nonzero if any mapped table fails. |
| `bun --env-file=.env.local packages/learning/src/audit/runtime.ts` | Uses an isolated migrated PGlite database, synthetic student answers, Pyodide, and real configured model providers. Provider requests consume tokens/quota. Writes the dated runtime JSON. |
| `bun --env-file=.env.local packages/db/src/audit/browser.ts` | Requires the web app on `http://localhost:3502`, Chrome on Windows, and the same `DATABASE_URL` as the app. Creates a temporary account with a random email/password, exercises the browser flow, then deletes that account by both its ID and email. Writes dated browser JSON and screenshots. |

The manual scripts overwrite their dated evidence files. Review the resulting diff before committing a new capture. They do not apply migrations, deploy the app, or establish that human answer-key/rubric review is complete.

`AUDIT_BASE_URL` and `CHROME_PATH` can override the browser script's defaults. Chrome requests time out after 60 seconds. If signup succeeds but the session lookup fails, cleanup recovers the account by this run's random email before deleting by both ID and email.

## Automated verification

The ordinary workspace commands remain `bun run typecheck`, `bun run lint`, and `bun run test`. For bounded reproduction of the final learning checks, enumerate `packages/learning/src/**/*.test.ts` and run each file separately:

```sh
bun test packages/learning/src/checks.test.ts --timeout 60000
bun test packages/learning/src/notes/notes.test.ts --timeout 60000
```

`--timeout` bounds an individual test; the validation run also enforces an outer deadline for the whole child process and terminates that process tree if it expires. Default database tests use isolated PGlite. A real Postgres concurrency run requires a separate `TEST_DATABASE_URL` and `bun run test:pg`; it is not implied by the PGlite results.
