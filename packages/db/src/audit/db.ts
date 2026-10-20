import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getTableName, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import { createDb } from "../client";
import * as schema from "../schema";

// Read-only audit: confirms every mapped table is queryable on the configured database.
// Usage (from packages/db): bun --env-file=../../.env.local src/audit/db.ts
// Writes docs/AUDIT_DATABASE_2026-10-18.json and exits 1 if any table fails.
const url = process.env["DATABASE_URL"];
if (url === undefined || url === "") throw new Error("DATABASE_URL is not set; add it to the repo-root .env.local");

interface TableCheck {
  table: string;
  ok: boolean;
  code?: string;
}

function errorCode(e: unknown): string {
  if (typeof e === "object" && e !== null && "cause" in e) {
    const cause = e.cause;
    if (typeof cause === "object" && cause !== null && "code" in cause && typeof cause.code === "string") return cause.code;
  }
  return "query_failed";
}

const db = createDb(url);
const checks: TableCheck[] = [];
for (const table of Object.values(schema)) {
  if (!is(table, PgTable)) continue;
  const name = getTableName(table);
  try {
    await db.select().from(table).limit(0);
    checks.push({ table: name, ok: true });
  } catch (e) {
    checks.push({ table: name, ok: false, code: errorCode(e) });
  }
}

console.log(JSON.stringify(checks));
const out = join(import.meta.dirname, "../../../../docs/AUDIT_DATABASE_2026-10-18.json");
await writeFile(out, JSON.stringify(checks, null, 2));
process.exit(checks.some((c) => !c.ok) ? 1 : 0);
