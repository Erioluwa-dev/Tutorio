import { defineConfig } from "drizzle-kit";
import { loadRootEnv } from "./src/rootEnv";

loadRootEnv();

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/schema.ts",
  out: "./drizzle",
  // Only needed for db:migrate against a real server; generate works offline.
  dbCredentials: { url: process.env["DATABASE_URL"] ?? "postgres://localhost/tutorio" },
});
