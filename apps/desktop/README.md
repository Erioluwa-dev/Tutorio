# Tutorio Desktop

From the **Tutorio Desktop** shortcut, open an existing course or create one. In **Study**, set your topic, target, and exam date. Load a local pilot for statistics, history, or programming, or ask Claude Code to generate a plan. The built-in pilots work offline. Course drafts, submissions, and progress stay in the local SQLite workspace.

Claude Code 2.1.259 or newer uses its existing login. Course generation exposes Tutorio's structured MCP authoring tools and checks the generated answer key in a fresh session before publishing the activities. Council shows which provider can run under this boundary and which providers are limited to external sessions.

## Connect an external reviewer

Council shows the local ACP stdio command for ACP clients. A client can submit a text handoff with `session/prompt` and retrieve its status or result from the same session with `/status <handoff-id>`.

For a session that should check Tutorio's work, keep the following client open and select its label as **Checker** in Council. The provider name is declared by the caller. Reviewers receive only the assignment or questions sent to their chosen role.

```powershell
node apps/desktop/interop/peer.mjs codex "My Codex reviewer"
```

The client writes newline-delimited JSON. Read a `review` event and submit a response on stdin as `{"id":"<job-id>","answer":"<review text>"}`. The answer format is specified in the job prompt. An ACP client can use the same flow with `tutorio/register_reviewer`, `tutorio/next_review`, and `tutorio/complete_review` in the session it created.

External clients can request one-time consent for `read_protected_file` or `delete_file` using `tutorio/request_permission` and can check or consume that decision with `tutorio/permission_status`. Tutorio shows the exact path before recording a decision. It does not run the requested external operation. External session tools remain subject to that client's permissions and sandbox.
