import path from "node:path";
import { recursionCurriculum, unilagCs100FirstSemester } from "@tutorio/content";
import { seedCurriculum, seedModules } from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import type { Provider, ProviderRequest } from "@tutorio/ai";
import { createFakeProviders } from "@tutorio/learning/testing";
import { setE2EState } from "./e2e-mode";

/**
 * Loaded only in the run-through mode (see `isE2E`): an in-process Postgres (PGlite) with the recursion course
 * seeded, and fake model providers.
 */
export async function bootstrapE2E(): Promise<void> {
  // import.meta.dirname is not the source folder inside a Next bundle, so the migrations folder is named explicitly.
  const migrations = path.resolve(process.cwd(), "../../packages/db/drizzle");
  const db = await createTestDb(migrations);
  await seedCurriculum(db, recursionCurriculum);
  await seedModules(db, unilagCs100FirstSemester);
  setE2EState({ db, providers: e2eProviders() });
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The requested topic, read back from the planner prompt. */
const requestedTopic = (req: ProviderRequest): string => /<<<DATA requested-topic>>>\n([\s\S]*?)\n<<<END requested-topic>>>/.exec(req.user)?.[1] ?? "";

const contract = (result: unknown): unknown => ({ result, evidence: [], confidence: 0.9, identified_uncertainties: [], recommended_next_action: null });

/**
 * Fake providers for the walkthrough. The planner slows down for one topic so the generating screen can be seen,
 * refuses another so the refused state can be seen, and otherwise returns an unusable plan so the failed state can be
 * seen; study notes get real-looking text so the notes page reads like the product.
 */
function e2eProviders(): Provider[] {
  const wrap = (p: Provider): Provider => ({
    ...p,
    async complete(req) {
      if (req.schemaName === "planner" && /castle/i.test(requestedTopic(req))) await wait(2_500);
      return p.complete(req);
    },
  });
  return createFakeProviders({
    override: (req) => {
      if (req.schemaName === "planner" && /castle/i.test(requestedTopic(req))) {
        return contract({ domain: "other", refusal: "History is outside what can be practised here.", canonical_topic: "", title: "", concepts: [] });
      }
      if (req.schemaName === "planner") {
        // Any other topic: a plan with no concepts, which the service reports as a failed build.
        return contract({ domain: "programming", refusal: "", canonical_topic: "", title: "", concepts: [] });
      }
      const hasExcerpts = req.user.includes("<<<DATA uploaded-notes>>>\n[1]");
      if (req.schemaName === "notes_sheet") {
        return {
          result: {
            title: req.user.includes("<<<DATA outline-topic>>>") ? "Topic revision sheet" : "Module summary sheet",
            sections: [{ heading: "What to review", points: [{ text: "Explain the main idea in your own words.", cite: hasExcerpts ? [1] : [] }] }],
            self_check: ["How would you explain this topic to someone new?"],
          },
          evidence: [], confidence: 0.9, identified_uncertainties: [], recommended_next_action: "",
        };
      }
      if (req.schemaName === "teacher_notes") {
        return contract({
          tldr: "A function takes inputs, does some work and gives back a value with return.",
          key_ideas: ["Calling a function runs its body with the values you pass in." + (hasExcerpts ? " [1]" : ""), "return sends a value back to the caller and ends the function.", "A function with no return gives back None."],
          worked_example_prompt: "",
          worked_example_answer: "",
          worked_example_steps: [],
          source_question_id: "",
          pitfalls: [],
          try_next: "Trace a small call by hand and say what it returns.",
          visual: { kind: "none", title: "", source_question_id: "", nodes: [], edges: [], columns: [], rows: [], steps: [] },
        });
      }
      return undefined;
    },
  }).map(wrap);
}
