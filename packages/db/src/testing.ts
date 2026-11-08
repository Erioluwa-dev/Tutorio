import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js";
import { migrate as migratePostgres } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import type { Db } from "./client";
import * as schema from "./schema";

// Separate entry point so production bundles never pull in PGlite or the migrations folder.
// Resolved when needed, not at import: inside a bundler `import.meta.dirname` can be undefined, and callers there
// (the browser run-through) pass the folder explicitly.
const defaultMigrations = (): string => join(import.meta.dirname, "../drizzle");

/** Prefix of the throwaway databases `createTestDb` makes on a real server; `test:pg` drops them afterwards. */
export const TEST_DATABASE_PREFIX = "tutorio_test_";

/**
 * A fresh, migrated database. In-process PGlite by default; set TEST_DATABASE_URL to run against a
 * real Postgres server instead, where concurrent requests really interleave across connections.
 */
export async function createTestDb(migrationsFolder = defaultMigrations()): Promise<Db> {
  const serverUrl = process.env["TEST_DATABASE_URL"];
  if (serverUrl !== undefined && serverUrl !== "") return createServerTestDb(serverUrl, migrationsFolder);
  const db = drizzle(new PGlite(), { schema });
  await migrate(db, { migrationsFolder });
  return db;
}

/** Apply later migrations to a database created at an earlier schema version. */
export async function migrateTestDb(db: Db, migrationsFolder = defaultMigrations()): Promise<void> {
  if (process.env["TEST_DATABASE_URL"]) {
    await migratePostgres(db as Parameters<typeof migratePostgres>[0], { migrationsFolder });
  } else {
    await migrate(db as Parameters<typeof migrate>[0], { migrationsFolder });
  }
}

async function createServerTestDb(serverUrl: string, migrationsFolder: string): Promise<Db> {
  // One database per call keeps tests as isolated as a fresh PGlite instance; the migration
  // pins every object to the public schema, so per-test schemas would not isolate them.
  const name = TEST_DATABASE_PREFIX + randomUUID().replaceAll("-", "");
  const admin = postgres(serverUrl, { max: 1, onnotice: () => undefined });
  try {
    await admin.unsafe(`CREATE DATABASE "${name}"`);
  } finally {
    await admin.end();
  }
  const url = new URL(serverUrl);
  url.pathname = `/${name}`;
  const client = postgres(url.toString(), { max: 4, idle_timeout: 2, onnotice: () => undefined });
  const db = drizzlePostgres(client, { schema });
  await migratePostgres(db, { migrationsFolder });
  return db;
}
