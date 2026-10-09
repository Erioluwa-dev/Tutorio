import { recursionCurriculum } from "@tutorio/content";
import { createDb } from "./client";
import { seedCurriculum } from "./repo/curriculum";

const url = process.env["DATABASE_URL"];
if (url === undefined || url === "") throw new Error("DATABASE_URL is not set; add it to the repo-root .env.local");

await seedCurriculum(createDb(url), recursionCurriculum);
console.log(`seeded curriculum ${recursionCurriculum.slug}`);
process.exit(0);
