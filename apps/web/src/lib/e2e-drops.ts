import type { ProviderRequest } from "@tutorio/ai";

/**
 * Scripted model replies for the class-drops browser run (CD-009). Only the roles a class drop uses are answered; any
 * other request falls through to the walkthrough's and the fake provider's own replies.
 */

const contract = (result: unknown): unknown => ({ result, evidence: [], confidence: 0.9, identified_uncertainties: [], recommended_next_action: null });

/** The class pictures are generated PNGs whose widths differ, so the transcript can be chosen by reading the header. */
const TRANSCRIPTS = new Map<number, string>([
  [101, "Covered: the main idea of the first lecture topic, explained with one worked example."],
  [102, "Covered: how the second lecture topic builds on the first, with a short definition."],
  [103, "Covered: a summary table of the key terms from this class and their meanings."],
  [104, "Novel: a pivot element splits a list in quicksort so that smaller items go left and larger items go right."],
  [105, "Novel: the average cost of quicksort is n log n, but a bad pivot makes the worst case n squared."],
]);

/** Width of a PNG, read from its IHDR chunk (bytes 16 to 19, big-endian). */
function pngWidth(base64: string): number {
  const bytes = Buffer.from(base64.slice(0, 48), "base64");
  return bytes.length >= 20 ? bytes.readUInt32BE(16) : 0;
}

const fenced = (user: string, label: string): string => new RegExp(`<<<DATA ${label}>>>\\n([\\s\\S]*?)\\n<<<END ${label}>>>`).exec(user)?.[1] ?? "";

let growths = 0;

export function dropReply(req: ProviderRequest): unknown {
  switch (req.schemaName) {
    case "material_transcribe": {
      const width = pngWidth(req.attachments?.[0]?.data ?? "");
      return {
        text: TRANSCRIPTS.get(width) ?? "Covered: general notes from the class.",
        confidence: 0.9,
        figures: width === 103 ? [{ kind: "table", description: "A table of key terms and their meanings.", structured: "| Term | Meaning |\n| --- | --- |\n| idea | the main point |", confidence: 0.8 }] : [],
      };
    }
    case "material_map": {
      const ids = [...fenced(req.user, "concepts").split("\n")].flatMap((l) => /^(\S+): /.exec(l)?.[1] ?? []);
      const mappings = [...req.user.matchAll(/<<<DATA passage-(\S+?)>>>\n([\s\S]*?)\n<<<END passage-/g)].flatMap(([, label, text], i) => {
        // Only passages that are about the course map to it; the novel ones stay unmatched and become extra topics.
        if (label === undefined || text === undefined || /Novel:/.test(text) || ids.length === 0) return [];
        // Counting from the end leaves earlier concepts uncovered, so they show up as "worth revising first".
        const id = ids[ids.length - 1 - (i % ids.length)];
        return id === undefined ? [] : [{ chunk: label, concepts: [id] }];
      });
      return { mappings, confidence: 0.9 };
    }
    case "drop_cluster":
      return contract({ topics: [{ name: "Quicksort and pivots", description: "How a pivot splits a list, and what that costs on average and at worst.", passages: [...req.user.matchAll(/<<<DATA passage-(\S+?)>>>/g)].map((m) => m[1] ?? "") }] });
    case "module_planner": {
      if (!req.user.includes("<<<DATA class-passage-1>>>")) return undefined;
      // Growth: new concepts named after the class text, with keys that never repeat an existing key.
      growths += 1;
      const first = fenced(req.user, "class-passage-1").replace(/^(Covered|Novel): /, "").split(/[.:]/)[0]?.trim().slice(0, 40) ?? "Class topic";
      return contract({
        refusal: "",
        concepts: [1, 2].map((n) => ({ key: `class-${String(growths)}-${String(n)}`, name: `${first} (${String(n)})`, description: `What a student needs to understand about ${first.toLowerCase()}, part ${String(n)}.`, outline_topic: 0, prerequisite_keys: n === 1 ? [] : [`class-${String(growths)}-1`], difficulty: 2, misconceptions: [] })),
      });
    }
    case "notes_planner":
      return contract({ sections: [{ heading: "The main ideas", covers: "What the class taught and why it matters.", terms: [], notation: [] }, { heading: "Quicksort in brief", covers: "How a pivot splits a list and what that costs.", terms: ["pivot"], notation: [] }] });
    case "notes_writer":
      return contract({ explanation: "The class built each idea from a small example, then named it.", key_ideas: ["Start from an example.", "Then give the idea a name."] });
    case "notes_editor":
      // The sheet schema takes an empty string where the agent contract takes null.
      return { ...(contract({
        title: "Your class in one page",
        sections: [{ heading: "The main ideas", points: [{ text: "The class built each idea from a small example, then named it.", cite: [1] }] }, { heading: "Quicksort in brief", points: [{ text: "A pivot splits a list so smaller items go left and larger go right.", cite: [1] }] }],
        self_check: ["Explain the main idea of this class in your own words."],
      }) as object), recommended_next_action: "" };
    default:
      return undefined;
  }
}

/**
 * Question writing for any concept the drop flow grows or adds (the routing replies only know the catalogue topics).
 * The sums are the same for the examiner and the independent solver, so the two always agree.
 */
export function dropQuestionReply(req: ProviderRequest): unknown {
  if (req.schemaName === "examiner") {
    return contract({
      questions: [1, 2, 3, 4, 5].map((n) => ({
        kind: "exact_value", prompt: `Class practice ${String(n)}: what is ${String(n + 2)} plus ${String(n + 3)}? Enter a whole number.`, options: [], answer: String(2 * n + 5),
        hints: ["Add the two numbers.", "Count up from the larger one.", "Check by subtracting one back."],
        difficulty: 2, is_transfer: n === 5, wrong_answer_misconceptions: [],
        rubric_criteria: [], rubric_mistakes: [], rubric_no_credit: [], rubric_partial_min: 0, run_code: "", run_language: "python",
      })),
    });
  }
  if (req.schemaName === "solver") {
    const answers = [...req.user.matchAll(/^Question (\d+):\nClass practice (\d+): what is (\d+) plus (\d+)\?/gm)].map(([, number, , a, b]) => ({ number: Number(number), answer: String(Number(a) + Number(b)) }));
    if (answers.length > 0) return contract({ answers });
  }
  return undefined;
}
