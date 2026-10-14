import { VisualSpecSchema, type Question, type VisualSpec } from "@tutorio/core";
import { z } from "zod";
import type { CodeRunner } from "../sandbox";

const MARKER = "__TUTORIO_TRACE__";
const MAX_EVENTS = 64;
const MAX_SNAPSHOTS = 16;
const MAX_STACK = 12;
const MAX_TREE_NODES = 31;
const MAX_LABEL = 60;

export interface TraceEvent {
  event: "call" | "return";
  fn: string;
  args: string;
  value: string | null;
  depth: number;
}

const TraceSchema = z.object({
  events: z.array(
    z.object({
      event: z.enum(["call", "return"]),
      fn: z.string(),
      args: z.string(),
      value: z.string().nullable(),
      depth: z.number().int().min(0),
    }),
  ),
  raised: z.boolean(),
  truncated: z.boolean(),
});

/** The first Python fence in a question prompt, which is the program the question is about. */
export function extractPython(prompt: string): string | null {
  const m = /```python\n([\s\S]*?)```/.exec(prompt);
  const code = m?.[1]?.trimEnd();
  return code === undefined || code === "" ? null : code;
}

// Records every call and return of functions defined by the program itself. The program's own output still
// goes to stdout, so the trace is carried on one marked line that parseTrace picks out. The JSON is built by
// hand because the sandbox blocks every module whose name starts with "js", which includes the json module.
const PRELUDE = String.raw`
import sys
__ev = []
__depth = [0]
__over = [False]
def __fmt(v):
    try:
        r = repr(v)
    except Exception:
        r = "?"
    return r if len(r) <= 40 else r[:37] + "..."
def __tr(frame, event, arg):
    c = frame.f_code
    if c.co_filename != "<study>" or c.co_name == "<module>":
        return None
    if event == "call":
        if len(__ev) >= ${MAX_EVENTS}:
            __over[0] = True
            return None
        names = c.co_varnames[:c.co_argcount]
        args = ", ".join(__fmt(frame.f_locals[n]) for n in names if n in frame.f_locals)
        __ev.append({"event": "call", "fn": c.co_name, "args": args, "value": None, "depth": __depth[0]})
        __depth[0] += 1
    elif event == "return":
        __depth[0] -= 1
        __ev.append({"event": "return", "fn": c.co_name, "args": "", "value": __fmt(arg), "depth": __depth[0]})
    return __tr
def __q(s):
    out = []
    for ch in s:
        o = ord(ch)
        if ch == '"' or ch == "\\":
            out.append("\\" + ch)
        elif o < 32 or o > 126:
            out.append("\\u%04x" % o)
        else:
            out.append(ch)
    return '"' + "".join(out) + '"'
def __js(e):
    v = "null" if e["value"] is None else __q(e["value"])
    return '{"event":' + __q(e["event"]) + ',"fn":' + __q(e["fn"]) + ',"args":' + __q(e["args"]) + ',"value":' + v + ',"depth":' + str(e["depth"]) + "}"
__raised = False
sys.settrace(__tr)
try:
    exec(compile(__src, "<study>", "exec"), {"__name__": "__main__"})
except BaseException:
    __raised = True
finally:
    sys.settrace(None)
print("${MARKER}" + '{"events":[' + ",".join(__js(e) for e in __ev) + '],"raised":' + ("true" if __raised else "false") + ',"truncated":' + ("true" if __over[0] else "false") + "}")
`;

export function tracedProgram(code: string): string {
  return `__src = ${JSON.stringify(code)}\n${PRELUDE}`;
}

/** Null when there is no trace line, it is malformed, the program raised, or recording hit its event cap. */
export function parseTrace(stdout: string): { events: TraceEvent[]; raised: boolean } | null {
  const line = stdout.split("\n").findLast((l) => l.startsWith(MARKER));
  if (line === undefined) return null;
  let json: unknown;
  try {
    json = JSON.parse(line.slice(MARKER.length));
  } catch {
    return null;
  }
  const parsed = TraceSchema.safeParse(json);
  if (!parsed.success || parsed.data.truncated) return null;
  return { events: parsed.data.events, raised: parsed.data.raised };
}

const clip = (s: string): string => (s.length <= MAX_LABEL ? s : `${s.slice(0, MAX_LABEL - 3)}...`);
const callLabel = (e: TraceEvent): string => clip(`${e.fn}(${e.args})`);

interface Meta {
  title: string;
  sourceQuestionId: string;
}

/** One snapshot per call and per return, so the stack visibly grows and then unwinds. */
export function callStackVisual(events: readonly TraceEvent[], meta: Meta): VisualSpec | null {
  const stack: { call: string; returned: string | null }[] = [];
  const snapshots: { stack: { call: string; returned: string | null }[] }[] = [];
  for (const e of events) {
    if (e.event === "call") {
      stack.push({ call: callLabel(e), returned: null });
      snapshots.push({ stack: stack.map((f) => ({ ...f })) });
    } else {
      const top = stack[stack.length - 1];
      if (top === undefined) return null;
      top.returned = e.value;
      snapshots.push({ stack: stack.map((f) => ({ ...f })) });
      stack.pop();
    }
    if (stack.length > MAX_STACK || snapshots.length > MAX_SNAPSHOTS) return null;
  }
  if (snapshots.length === 0 || stack.length !== 0) return null;
  const parsed = VisualSpecSchema.safeParse({
    kind: "call-stack",
    title: clip(meta.title),
    sourceQuestionId: meta.sourceQuestionId,
    snapshots,
  });
  return parsed.success ? parsed.data : null;
}

export function recursionTreeVisual(events: readonly TraceEvent[], meta: Meta): VisualSpec | null {
  const nodes: { id: string; parentId: string | null; call: string; returned: string | null }[] = [];
  const open: number[] = [];
  for (const e of events) {
    if (e.event === "call") {
      const parent = open[open.length - 1];
      nodes.push({
        id: `n${String(nodes.length)}`,
        parentId: parent === undefined ? null : `n${String(parent)}`,
        call: callLabel(e),
        returned: null,
      });
      open.push(nodes.length - 1);
    } else {
      const idx = open.pop();
      const node = idx === undefined ? undefined : nodes[idx];
      if (node === undefined) return null;
      node.returned = e.value;
    }
    if (nodes.length > MAX_TREE_NODES) return null;
  }
  if (nodes.length === 0 || open.length !== 0 || nodes.filter((n) => n.parentId === null).length !== 1) return null;
  const parsed = VisualSpecSchema.safeParse({
    kind: "recursion-tree",
    title: clip(meta.title),
    sourceQuestionId: meta.sourceQuestionId,
    nodes,
  });
  return parsed.success ? parsed.data : null;
}

/** Runs the question's own program in the sandbox and draws what actually happened; null when it cannot. */
export async function traceVisual(
  runner: CodeRunner,
  q: Question,
  kind: "call-stack" | "recursion-tree",
  title: string,
): Promise<VisualSpec | null> {
  const code = extractPython(q.prompt);
  if (code === null) return null;
  const [result] = await runner.run([tracedProgram(code)]);
  if (result === undefined || !result.ok) return null;
  const trace = parseTrace(result.stdout);
  if (trace === null || trace.raised) return null;
  const meta = { title, sourceQuestionId: q.id };
  return kind === "call-stack" ? callStackVisual(trace.events, meta) : recursionTreeVisual(trace.events, meta);
}
