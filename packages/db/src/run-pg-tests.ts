import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { TEST_DATABASE_PREFIX } from "./testing";

// Runs every package's tests against a real Postgres server, then drops the throwaway databases.
// TEST_DATABASE_URL must point at a server where this role may CREATE DATABASE (a local Postgres,
// not a shared or production one): every test database is dropped afterwards.
const serverUrl = process.env["TEST_DATABASE_URL"];
if (serverUrl === undefined || serverUrl === "") {
  throw new Error("TEST_DATABASE_URL is not set; add it to the repo-root .env.local");
}

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const tests = Bun.spawn(["bun", "run", "--filter", "*", "test"], { cwd: repoRoot, stdout: "inherit", stderr: "inherit" });
const code = await tests.exited;

const admin = postgres(serverUrl, { max: 1, onnotice: () => undefined });
try {
  const rows = await admin<{ datname: string }[]>`select datname from pg_database where starts_with(datname, ${TEST_DATABASE_PREFIX})`;
  for (const { datname } of rows) await admin.unsafe(`DROP DATABASE "${datname}" WITH (FORCE)`);
  console.log(`dropped ${String(rows.length)} test databases`);
} finally {
  await admin.end();
}
process.exit(code);
