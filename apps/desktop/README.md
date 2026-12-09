# Tutorio Dev Mode

**Tutorio Dev Mode** is the CLI-agent edition of Tutorio for developers and power learners (alongside the standard **Tutorio** edition powered by a provider API key for everyday users).

From **Tutorio Dev Mode**, open an existing course or create one. In **Study**, set your topic, target, exam date, and attach course images (lecture slides, syllabus photos, or past-question screenshots). Load a local pilot for statistics, history, or programming, or ask your selected lead tutor to generate a plan. In **Assessments**, you can also attach photos of handwritten work or equations to written assignments for multimodal rubric grading. Built-in pilots and PDF study-note typesetting work offline, and all drafts, images, submissions, PDFs, and progress stay in your local SQLite workspace.

In **Council**, pick **Claude Code** (with automatic `claude-legacy` fallback on macOS 12 Monterey), **Codex**, **OpenCode**, or **Antigravity (`agy`)** as your **Lead** orchestrator, and choose a **different** tutor as **Checker**. Every unattended tutor runs in auto mode strictly confined to Tutorio's structured MCP authoring tools (with shell, file, and web tools disabled), and a fresh session from the independent checker solves scored questions blindly before activities are published. The roadmap groups the syllabus into up to three study topics. A study guide saves independently, and a quiz or timed mock starts only after you confirm its question count. Generated guides include typeset LaTeX formulas (`$...$` / `$$...$$`), inline SVG formula cards, and one-click A4 PDF export.

## Connect an external reviewer

Dev Mode does not reach its own tutors over ACP: it starts Claude Code with stream-json, Codex with `codex exec`, OpenCode with `opencode run --format json` and Antigravity with `agy -p`. ACP is only the server that external clients connect to. Council shows the local ACP stdio command for ACP clients. A client can submit a text handoff with `session/prompt` and retrieve its status or result from the same session with `/status <handoff-id>`. Clients can reconnect to a session for seven days with ACP `session/resume` and the original private session ID. This reconnects without replaying earlier messages or file contents.

For a session that should check Tutorio's work, keep the following client open and select its label as **Checker** in Council. The provider name is declared by the caller. Reviewers receive only the assignment or questions sent to their chosen role.

```powershell
node apps/desktop/interop/peer.mjs codex "My Codex reviewer"
```

The client writes newline-delimited JSON. Read a `review` event and submit a response on stdin as `{"id":"<job-id>","answer":"<review text>"}`. The answer format is specified in the job prompt. An ACP client can use the same flow with `tutorio/register_reviewer`, `tutorio/next_review`, and `tutorio/complete_review` in the session it created.

For a peer you intend to reconnect, add `--show-session-id` when you start it. Store the private session ID separately from the public reviewer ID. Pass it as the fourth positional argument on reconnection, after the executable path.

External clients can request one-time consent for `read_protected_file` or `delete_file` using `tutorio/request_permission`. Tutorio shows the exact path before recording a decision. Check the decision with `tutorio/permission_status`, then call `tutorio/execute_permission` with the original session and request IDs. Tutorio can read a single UTF-8 file up to 16 KB or delete a single ordinary local file. It returns file contents only to the requesting session, and records the outcome without the contents. The client's own tools remain subject to its separate permissions and sandbox.

## Run pane (React island)

Council's **Run** pane is a React island in `apps/desktop/run-pane`, built with Vite into `apps/desktop/ui/run-pane/` (`run-pane.js`, `run-pane.css`). It mounts `packages/agent-ui` with the full trace from `tutorio:run-event` and replays a reopened run through `run_log`. The rest of the UI is vanilla JS. `ui/` ships as committed files with no build step in `tauri.conf.json`, so the built output is committed too. After changing the island, rebuild and commit it: `bun run --cwd apps/desktop/run-pane build`.
