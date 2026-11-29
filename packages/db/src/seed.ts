import { modulePrerequisites, recursionCurriculum, unilagCs100FirstSemester, unilagCs100ModuleLanguages } from "@tutorio/content";
import { createDb } from "./client";
import { seedCurriculum } from "./repo/curriculum";
import { seedModules } from "./repo/modules";
import { seedModulePrerequisites } from "./repo/module-links";
import { seedModuleLanguages } from "./repo/languages";

const url = process.env["DATABASE_URL"];
if (url === undefined || url === "") throw new Error("DATABASE_URL is not set; add it to the repo-root .env.local");

const db = createDb(url);
await seedCurriculum(db, recursionCurriculum);
console.log(`seeded curriculum ${recursionCurriculum.slug}`);
await seedModules(db, unilagCs100FirstSemester);
await seedModuleLanguages(db, unilagCs100ModuleLanguages);
await seedModulePrerequisites(db, modulePrerequisites);
console.log(`seeded ${String(unilagCs100FirstSemester.length)} modules (UNILAG Computer Science 100 level, first semester)`);
process.exit(0);
