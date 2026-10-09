import { isDeepStrictEqual } from "node:util";
import { recursionCurriculum } from "@tutorio/content";
import { validateCurriculum } from "@tutorio/core";
import { createDb } from "./client";
import { loadCurriculum } from "./repo/curriculum";

// Confirms the database holds exactly the curriculum in source, so a seed against a remote
// database (Neon) can be verified without opening a SQL console.
const url = process.env["DATABASE_URL"];
if (url === undefined || url === "") throw new Error("DATABASE_URL is not set; add it to the repo-root .env.local");

const source = recursionCurriculum;
const stored = await loadCurriculum(createDb(url), source.slug);
if (stored === null) {
  console.error(`curriculum ${source.slug} is not seeded; run db:migrate then db:seed`);
  process.exit(1);
}

const problems = validateCurriculum(stored).map((e) => `invalid: ${e.message}`);
if (!isDeepStrictEqual(stored, source)) {
  const storedIds = new Set(stored.questions.map((q) => q.id));
  const missing = source.questions.filter((q) => !storedIds.has(q.id)).map((q) => q.id);
  problems.push(
    missing.length > 0 ? `questions missing from the database: ${missing.join(", ")}` : "stored content differs from source; re-run db:seed",
  );
}

console.log(
  `${stored.slug} v${stored.version} (${stored.status}): ${String(stored.concepts.length)} concepts, ` +
    `${String(stored.questions.length)} questions, ${String(stored.misconceptions.length)} misconceptions`,
);
if (problems.length > 0) {
  for (const p of problems) console.error(p);
  process.exit(1);
}
console.log("database matches source");
process.exit(0);
