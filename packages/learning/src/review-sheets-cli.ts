// Prepares the human review sheets (Q-004). Nothing is reviewed here.
//   bun run review:sheets recursion [--out DIR]                       C-001 key sheet (CSV) and rubric sheet (Markdown)
//   bun run review:sheets sample <review.model.csv> [--n 30] [--seed 1] [--out DIR]    G-009 flagged rows plus a random sample
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { recursionKeySheet, recursionRubricSheet, sampleReviewSheet } from "./review-sheets";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const out = flag("--out") ?? join(repoRoot, "benchmark-results", "review-sheets");
mkdirSync(out, { recursive: true });

if (args[0] === "recursion") {
  writeFileSync(join(out, "recursion-keys.csv"), recursionKeySheet());
  writeFileSync(join(out, "recursion-rubrics.md"), recursionRubricSheet());
  console.log(`wrote ${join(out, "recursion-keys.csv")} and ${join(out, "recursion-rubrics.md")}`);
} else if (args[0] === "sample" && args[1] !== undefined) {
  const result = sampleReviewSheet(readFileSync(args[1], "utf8"), { sample: Number(flag("--n") ?? 30), seed: Number(flag("--seed") ?? 1) });
  writeFileSync(join(out, "generation-sample.csv"), result.csv);
  console.log(`wrote ${join(out, "generation-sample.csv")}: ${String(result.flagged)} flagged rows and ${String(result.sampled)} sampled rows`);
} else {
  throw new Error("usage: review:sheets recursion | review:sheets sample <review.model.csv>");
}
