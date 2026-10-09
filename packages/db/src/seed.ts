import { recursionCurriculum } from "@tutorio/content";
import { createDb } from "./client";
import { seedCurriculum } from "./repo/curriculum";
import { loadRootEnv } from "./rootEnv";

loadRootEnv();

const url = process.env["DATABASE_URL"];
if (url === undefined || url === "") throw new Error("DATABASE_URL is not set");

await seedCurriculum(createDb(url), recursionCurriculum);
console.log(`seeded curriculum ${recursionCurriculum.slug}`);
process.exit(0);
