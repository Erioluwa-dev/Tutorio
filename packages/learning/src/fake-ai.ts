import type { Provider, ProviderRequest, ProviderResult, ProviderStreamEvent } from "@tutorio/ai";

/**
 * An in-process stand-in for the model providers, for the browser run-through (Q-005) and the prompt check's
 * dry run (Q-002). It answers every runtime role with a reply that satisfies that role's schema, built from the
 * JSON Schema the gateway sends, with hand-written replies for the roles a student reads. Nothing here calls a network,
 * and nothing here is used unless a caller asks for it by name.
 */

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const asList = (v: unknown): unknown[] | null => (Array.isArray(v) ? (v as unknown[]) : null);

/** A minimal value that is valid under a JSON Schema: first enum member, empty arrays, zero or the lower bound. */
export function sampleFromSchema(schema: unknown, depth = 0): unknown {
  if (!isObject(schema) || depth > 12) return null;
  const get = (key: string): unknown => schema[key];
  if (Object.hasOwn(schema, "const")) return get("const");
  const enumValues = asList(get("enum"));
  if (enumValues !== null && enumValues.length > 0) return enumValues[0];
  const options = asList(get("anyOf") ?? get("oneOf"));
  if (options !== null) {
    // The simplest non-null alternative keeps unions (such as an optional diagram) as small as the schema allows.
    const simplest = options.filter((o) => !(isObject(o) && o["type"] === "null")).sort((a, b) => JSON.stringify(a).length - JSON.stringify(b).length)[0];
    return sampleFromSchema(simplest ?? options[0], depth + 1);
  }
  const rawType = get("type");
  const type = asList(rawType)?.find((t) => t !== "null") ?? rawType;
  const number = (key: string): number | undefined => {
    const v = get(key);
    return typeof v === "number" ? v : undefined;
  };
  switch (type) {
    case "object": {
      const props = get("properties");
      return Object.fromEntries(Object.entries(isObject(props) ? props : {}).map(([k, v]) => [k, sampleFromSchema(v, depth + 1)]));
    }
    case "array":
      return Array.from({ length: number("minItems") ?? 0 }, () => sampleFromSchema(get("items"), depth + 1));
    case "string": {
      const pattern = get("pattern");
      const fits = typeof pattern === "string" ? ["a", "a1", "sample", "1"].find((c) => new RegExp(pattern).test(c)) : undefined;
      return fits ?? "Sample text.".padEnd(number("minLength") ?? 0, ".");
    }
    case "integer":
    case "number": {
      const lo = number("minimum");
      // A 0 to 1 number is a confidence in every contract here; above the evaluator's escalation threshold.
      if (lo === 0 && number("maximum") === 1) return 0.9;
      return type === "integer" ? Math.ceil(lo ?? 1) : (lo ?? 1);
    }
    case "boolean":
      return false;
    default:
      return null;
  }
}

const field = (text: string, label: string): string | null => {
  const m = new RegExp(`<<<DATA ${label}>>>\\n([\\s\\S]*?)\\n<<<END ${label}>>>`).exec(text);
  return m?.[1] ?? null;
};
const line = (text: string, label: string): string | null => new RegExp(`^${label}: (.+)$`, "m").exec(text)?.[1]?.trim() ?? null;
const contract = (result: unknown): Json => ({ result, evidence: [], confidence: 0.9, identified_uncertainties: [], recommended_next_action: null });

/** Hand-written replies for the roles a student reads, shaped like the model's contract. */
function respond(req: ProviderRequest): Json {
  const user = req.user;
  const concept = line(user, "Concept") ?? "this idea";
  switch (req.schemaName) {
    case "teacher_explain":
      return contract({
        explanation: `${concept} is easiest to see with one small example. Follow what the code does, one step at a time, and notice what decides when it stops. Try a question when you are ready.`,
      });
    case "teacher_explain_worked":
      return contract({
        worked_example: {
          problem: "What does f(3) return?\n\n```python\ndef f(n):\n    if n == 0:\n        return 0\n    return n + f(n - 1)\n```",
          steps: ["f(3) returns 3 + f(2), so first find f(2).", "f(2) returns 2 + f(1), and f(1) returns 1 + f(0).", "f(0) is the base case and returns 0, so f(1) = 1, f(2) = 3, f(3) = 6."],
        },
        completion: {
          problem: "Using the same f, what does f(2) return?",
          shown_steps: ["f(2) returns 2 + f(1).", "f(1) returns 1 + f(0), and f(0) returns 0, so f(1) = 1."],
          final_step: "So f(2) = 2 + 1 = 3.",
        },
      });
    case "teacher_reteach":
      return contract({
        explanation: `Let us look at ${concept} from another side. Trace the smallest case by hand first, then the next one up, and compare. Try a fresh question when you are ready.`,
      });
    case "teacher_hint": {
      const level = Number(/Level (\d)/.exec(req.system)?.[1] ?? "1");
      const key = (field(user, "answer-key") ?? "").replace(/^Correct answer:\s*/, "").trim();
      const text =
        level >= 5
          ? `Work through it step by step, then check each step against the question. The final answer is ${key}.`
          : level === 4
            ? "Carry out all but the last step on paper, then finish it yourself."
            : level === 3
              ? "Try the same idea on a smaller example of your own and see what it does."
              : level === 2
                ? "Look at what the function does when its input is the smallest it can be."
                : "Start by finding where the function stops calling itself.";
      return contract({ hint: text });
    }
    case "tutor_socratic":
      return contract({ reply: "What do you think happens on the very first call, before anything is repeated? Try tracing that step.", observed_misconception_id: null });
    case "error_analyzer":
      return contract({
        error_type: "conceptual",
        misconception_type_id: null,
        explanation: "The answer does not follow from tracing the code one call at a time.",
        next_correction: "Write down the value at each call before combining them.",
      });
    case "evaluator": {
      const ids = [...user.matchAll(/^([\w-]+): /gm)].map((m) => m[1] ?? "");
      return contract({
        judgeable: true,
        criteria: ids.filter((id) => !["Concept", "Mode", "Profile"].includes(id)).map((id) => ({ id, verdict: "met" })),
        mistakes_present: [],
        reasoning_quality: "clear",
        what_was_right: "You stated the main idea clearly.",
        what_was_wrong: "",
      });
    }
    case "module_planner": {
      // One concept per outline topic (padded to the minimum of six), each building on the one before.
      const listed = (field(user, "course-outline") ?? "").split("\n").flatMap((l) => /^(\d+)\. (.+)$/.exec(l)?.slice(1, 3) ?? []);
      const topics = Array.from({ length: listed.length / 2 }, (_, i) => ({ n: Number(listed[i * 2]), name: listed[i * 2 + 1] ?? "" }));
      const names = topics.length > 0 ? topics.map((t) => t.name) : ["Foundations"];
      while (names.length < 6) names.push(`Applying ${names[0] ?? "the basics"} (part ${String(names.length)})`);
      const key = (i: number): string => `part-${String(i + 1)}`;
      return contract({
        refusal: "",
        concepts: names.map((name, i) => ({
          key: key(i),
          name,
          description: `What a student needs to understand about ${name.toLowerCase()}.`,
          outline_topic: topics[i]?.n ?? 0,
          prerequisite_keys: i === 0 ? [] : [key(i - 1)],
          difficulty: 2,
          misconceptions: [],
        })),
      });
    }
    case "past_paper_extract": {
      // One item per numbered line of the paper text, each tagged with the first concept label.
      // Numbered questions may arrive on one line (text taken from a PDF), so split on "1. ", "2) " and so on.
      const text = field(user, "paper-text") ?? "";
      const lines = [...text.matchAll(/(?:^|\s)(\d{1,2})[.)]\s+(.+?)(?=\s+\d{1,2}[.)]\s|$)/gs)].flatMap((m) => [m[1] ?? "", (m[2] ?? "").replace(/\s+/g, " ").trim()]);
      const items = Array.from({ length: lines.length / 2 }, (_, i) => ({
        number: lines[i * 2] ?? "",
        parent: "",
        stem_key: "",
        prompt: lines[i * 2 + 1] ?? "",
        item_type: "short_answer",
        marks: "2",
        options: [],
        code: "",
        code_language: "",
        diagram_note: "",
        concept_labels: ["c1"],
        printed_answer: "",
      }));
      return contract({ paper: { year: "2022", session: "", semester: "first", label: "Past paper 2022" }, stems: [], items });
    }
    case "timetable_extract": {
      const futureDate = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
      return contract({ entries: [
        { code: "LAG-CSC103", date: futureDate(7), time: "09:00", venue: "Main Hall", format: "CBT" },
        { code: "CSC 103", date: futureDate(9), time: "", venue: "Annex", format: "Written" },
        { code: "UNMATCHED999", date: futureDate(10), time: "10:00", venue: "", format: "" },
      ] });
    }
    default:
      return sampleFromSchema(req.jsonSchema) as Json;
  }
}

function chunks(text: string, size = 24): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out;
}

export interface FakeProviderOptions {
  /** Provider names to answer for. Default: every provider the gateway config can name. */
  names?: readonly string[];
  /** Optional hook to see each request, for tests. */
  onRequest?: (req: ProviderRequest) => void;
  /** Overrides the reply for a role; return undefined to fall back to the built-in reply. */
  override?: (req: ProviderRequest) => unknown;
}

/** Providers that answer instantly and deterministically. Treated as available, so the gateway uses them. */
export function createFakeProviders(opts: FakeProviderOptions = {}): Provider[] {
  const names = opts.names ?? ["openrouter", "gemini", "cleanapis"];
  return names.map((name) => {
    const reply = (req: ProviderRequest): string => {
      opts.onRequest?.(req);
      return JSON.stringify(opts.override?.(req) ?? respond(req));
    };
    return {
      name,
      available: true,
      complete(req): Promise<ProviderResult> {
        const content = reply(req);
        return Promise.resolve({ ok: true, content, tokensIn: Math.ceil((req.system.length + req.user.length) / 4), tokensOut: Math.ceil(content.length / 4) });
      },
      // eslint-disable-next-line @typescript-eslint/require-await
      async *stream(req): AsyncGenerator<ProviderStreamEvent, void, void> {
        const content = reply(req);
        for (const piece of chunks(content)) yield { type: "delta", text: piece };
        yield { type: "done", tokensIn: Math.ceil((req.system.length + req.user.length) / 4), tokensOut: Math.ceil(content.length / 4) };
      },
    };
  });
}
