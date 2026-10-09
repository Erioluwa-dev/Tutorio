import { migrate } from "drizzle-orm/postgres-js/migrator";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { fileURLToPath } from "url";
import { dirname, resolve } from "path";
import { loadRootEnv } from "./rootEnv";

loadRootEnv();

const url = process.env["DATABASE_URL"];
if (url === undefined || url === "") throw new Error("DATABASE_URL is not set");

const client = postgres(url, { max: 1 });
// Resolve the migrations folder relative to this file so it works on all
// platforms (the POSIX pathname from import.meta.url does not resolve on Windows).
const migrationsFolder = resolve(dirname(fileURLToPath(import.meta.url)), "..", "drizzle");
await migrate(drizzle(client), { migrationsFolder });
await client.end();
