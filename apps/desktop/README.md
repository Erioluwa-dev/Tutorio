# Tutorio Desktop

From the **Tutorio Desktop** shortcut, open an existing course or create one. In **Study**, set your topic, target, and exam date. Load a local pilot for statistics, history, or programming, or ask your selected lead tutor to generate a plan. The built-in pilots and PDF study-note typesetting work offline. Course drafts, submissions, PDFs, and progress stay in the local SQLite workspace.

In **Council**, pick **Claude Code** (with automatic `claude-legacy` fallback on macOS 12 Monterey), **Codex**, **OpenCode**, or **Antigravity (`agy`)** as your **Lead** orchestrator, and choose a **different** tutor as **Checker**. Every unattended tutor runs in auto mode strictly confined to Tutorio's structured MCP authoring tools (with shell, file, and web tools disabled), and a fresh session from the independent checker solves the questions blindly before activities are published. Generated concept notes include typeset LaTeX formulas (`$...$` / `$$...$$`), inline SVG formula cards, and one-click A4 PDF export.

## Connect an external reviewer

Council shows the local ACP stdio command for ACP clients. A client can submit a text handoff with `session/prompt` and retrieve its status or result from the same session with `/status <handoff-id>`. Clients can reconnect to a session for seven days with ACP `session/resume` and the original private session ID. This reconnects without replaying earlier messages or file contents.

For a session that should check Tutorio's work, keep the following client open and select its label as **Checker** in Council. The provider name is declared by the caller. Reviewers receive only the assignment or questions sent to their chosen role.

```powershell
node apps/desktop/interop/peer.mjs codex "My Codex reviewer"
```

The client writes newline-delimited JSON. Read a `review` event and submit a response on stdin as `{"id":"<job-id>","answer":"<review text>"}`. The answer format is specified in the job prompt. An ACP client can use the same flow with `tutorio/register_reviewer`, `tutorio/next_review`, and `tutorio/complete_review` in the session it created.

For a peer you intend to reconnect, add `--show-session-id` when you start it. Store the private session ID separately from the public reviewer ID. Pass it as the fourth positional argument on reconnection, after the executable path.

External clients can request one-time consent for `read_protected_file` or `delete_file` using `tutorio/request_permission`. Tutorio shows the exact path before recording a decision. Check the decision with `tutorio/permission_status`, then call `tutorio/execute_permission` with the original session and request IDs. Tutorio can read a single UTF-8 file up to 16 KB or delete a single ordinary local file. It returns file contents only to the requesting session, and records the outcome without the contents. The client's own tools remain subject to its separate permissions and sandbox.
