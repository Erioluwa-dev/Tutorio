// Stand-in for the Tauri globals so the built pane can be opened as a plain file for a screenshot pass. Not shipped.
const t = "2026-01-01T00:00:0";
const ev = (runId, parentId, kind, stage, state, extra = {}) => ({ runId, parentId, kind, stage, state, counts: { done: state === "succeeded" ? 1 : 0, total: 1 }, startedAt: `${t}0Z`, finishedAt: state === "succeeded" ? `${t}5Z` : null, ...extra });
const events = [
  ev("run1", null, "stage", "generate_notes", "running"),
  ev("run1-lead", "run1", "step", "lead:claude", "succeeded"),
  ev("t1", "run1-lead", "tool", "tool_call", "succeeded", { toolName: "mcp__tutorio__replace_questions", args: { count: 3 } }),
  ev("run1-checker", "run1-lead", "step", "checker:codex", "running", { counts: { done: 2, total: 3, passed: 2, failed: 0 } }),
  ev("t2", "run1-checker", "tool", "tool_call", "succeeded", { toolName: "mcp__tutorio__recompute_answers", args: { question: 2 } }),
  ev("t3", "run1-checker", "tool", "tool_call", "paused", { toolName: "mcp__tutorio__submit_answer", args: { question: 3 } }),
];
const approvals = [{ id: "req-1", agent: "External ACP session", action: "Read protected file", reason: "Needs notes.txt to check question 3." }];
const mode = new URLSearchParams(location.search).get("state"); // ?state=matched shows the open publish gate
if (mode === "matched") events.splice(3, 1, ev("run1-checker", "run1-lead", "step", "checker:codex", "succeeded", { counts: { done: 3, total: 3, passed: 3, failed: 0 } }));
window.__TAURI__ = {
  core: { invoke: async (command) => (command === "council_pending" ? approvals : command === "run_log" ? events : {}) },
  event: { listen: async (_name, handler) => { setTimeout(() => events.forEach((e) => handler({ payload: e })), 50); return () => undefined; } },
};
