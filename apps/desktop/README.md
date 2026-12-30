# rede

Pronounced “read”, rede takes its name from an Old English word for counsel. It is the desktop successor to Tutorio Dev Mode. Its Tauri identifier is unchanged so existing course databases remain at the same path.

![rede workspace](../../docs/rede/workspace.png)

## Choose a theme

Open **Appearance** at the bottom of the sidebar. Snow is the default light theme. Choose Night for a dark background, Parchment for warm paper or Summit for stronger contrast. **Match my system** switches between Snow and Night as your device changes modes.

The workspace and course page change as soon as you choose a theme. rede saves your choice on this device. Select **Done** to close the menu.

## Start a session

Use **New chat** for a standalone conversation or the plus beside a course to create a thread. Click its title to rename it or assign a course. Ctrl/Cmd K searches the workspace. Ctrl/Cmd J opens a chat. Click the logo on the bottom right of the message box to choose an installed CLI, model and supported effort. The separate selector on the left changes the conversation role between Chat, Tutor, Examiner and Reviewer. Model access depends on your plan.

Open **Notebook → New standalone note**, enter a title and body, then save. Use **+ Subtopic** to write each section. **Contents** jumps between sections. The speech bubble next to each heading asks about that section. The pencil edits it. Existing Markdown headings appear in Contents too. The study pane accepts `/notes`, `/flashcards`, `/quiz` and `/exam` in the composer. Highlight a passage to discuss it or make a card. You can save agent replies to notes and generate practice decks. These local drills are self-study exercises. Only the structured course flow records mastery.

**Activity** keeps chat, side questions and deck requests across restarts. Cancel an active request or bring an interrupted prompt back to the composer for review. Time remaining appears after three comparable completions. A second agent can work in a different thread while the first is running.

The desktop stores your chats, notes, cards and practice alongside existing course data in `tutorio.db`. Before the first upgrade, rede backs up an existing database and checks the snapshot. It imports your local WebView records once and keeps the originals for recovery. See [backup and recovery](src-tauri/src/rede_store/RECOVERY.md). The public sample uses browser storage.

Under any course, choose **Study & assessments** to open the existing study tools, conversations, uploads, verified assessments and PDF export. Use **Back to rede** to resume your chat. Click a chat title to archive it. Choose **Search → Archived** to restore it.

## Adaptive tutoring

In **Tutor**, leave the depth selector on **Adaptive** or choose a specific level. Each answer shows its level and a short reason. Use **Simplify**, **Example** or **Go deeper** to adjust the lesson. **Back to lesson** returns from an extension. These controls do not change assessment scores. Course-based calibration requires a matching concept and graded evidence. See [the decision rules](../../docs/REDE.md#hybrid-adaptive-teaching).

A subtopic’s **Go deeper** action opens a side explanation. To keep it, choose **Save as subtopic**, review the draft, then save. Its inclusion in the note does not add it to verified exams.

## Notes, cards and pictures

Choose **Note style** in the Notes panel to set the level, length and layout, or paste a sample of notes you like. Rede uses only the shape and headings of the sample. You can keep a style for one course or for everything. **Rewrite note** puts an existing note in your style. Every generated note opens as a draft first.

While editing a note, type a few words and choose **Picture** or **Video**. Picture searches send only those words to Wikimedia Commons, or to Openverse when Commons is busy. Openverse allows ten searches a day without an account. Each picture keeps its credit and licence. When you save a note that names a picture, rede looks it up for you. For a video, find one on YouTube and paste its link. Rede checks that it exists, and it opens in your browser. Pictures and videos are unavailable while a timed mock runs.

In a chat, the agent can search the passages you attached, read notes from the same course and suggest a note or cards. Open the suggestion to read it, then add or dismiss it.

## Course sources and citations

In a course chat, choose **Sources** to add pasted text or a `.txt` or `.md` file. Turn on **Course sources**, ask your question, review the excerpts and send. Select a label such as **[S1]** in the reply to read the passage. The text stays in your local database, but chosen excerpts go to your selected agent's provider.

Before a quiz or timed mock, rede shows how much material covers each subtopic. After you submit, **Based on** opens the passage behind each question. Sources are unavailable while a timed mock runs. See [how retrieval works](../../docs/REDE_RETRIEVAL.md).

## Structured courses

From **Course tools**, open an existing course or create one. In **Study**, set your topic, target, exam date, and attach course images (lecture slides, syllabus photos, or past-question screenshots). Load a local pilot for statistics, history, or programming, or ask your selected lead tutor to generate a plan. In **Assessments**, you can also attach photos of handwritten work or equations to written assignments for multimodal rubric grading. Built-in pilots and PDF study-note typesetting work offline, and all drafts, images, submissions, PDFs, and progress stay in your local SQLite workspace.

In **Council**, pick **Claude Code** (with automatic `claude-legacy` fallback on macOS 12 Monterey), **Codex**, **OpenCode**, or **Antigravity (`agy`)** as your **Lead** orchestrator, and select **Use lead tutor · Fresh session** as **Checker** to cover both roles with one subscription. New workspaces with one eligible CLI use that setup automatically. With several eligible CLIs, the default prefers a second checker. Existing workspaces keep their saved choices. Each role consumes usage on its assigned plan. A fresh session hides the answer key, though the same model can repeat its own mistakes. Every unattended tutor runs in auto mode strictly confined to Tutorio's structured MCP authoring tools (with shell, file, and web tools disabled), and a fresh session from the independent checker solves scored questions blindly before activities are published. The roadmap groups the syllabus into up to three study topics. A study guide saves independently, and a quiz or timed mock starts only after you confirm its question count. Generated guides include typeset LaTeX formulas (`$...$` / `$$...$$`), inline SVG formula cards, and one-click A4 PDF export.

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


## Preview and tests

Run `sh scripts/preview.sh /absolute/path/to/new-directory` from this folder to create a static browser demo. Serve the resulting directory over HTTPS or localhost. Sample replies run locally. The preview has no API server or CLI credentials. The [exam sources walkthrough](../../docs/REDE_RETRIEVAL.md) illustrates the evidence rules with local sample passages.

Run `node --test tests/*.test.mjs` for the unit tests and `node tests/rede-workspace.cjs`, `node tests/rede-courses.cjs`, `node tests/rede-session.cjs`, `node tests/rede-notes.cjs`, `node tests/rede-sources.cjs`, `node tests/rede-exam-sources.cjs` `node tests/rede-tasks.cjs`, `node tests/rede-splash.cjs`, `node tests/rede-live.cjs`, `node tests/rede-media.cjs`, `node tests/rede-note-style.cjs`, `node tests/rede-practice.cjs` and `node tests/rede-proposals.cjs` with Playwright and its Chromium browser available for browser and mocked IPC checks. Run `cargo test --locked` from `src-tauri` for the desktop suite. To check signed-in CLIs, build the app, set `REDE_LIVE_AGENTS=codex,claude` and `REDE_TOOL_PROGRAM` to the built app, and run `cargo test --locked live_ -- --ignored --nocapture`. This uses your plan's allowance. `node tests/rede-perf.cjs` and the ignored `large_workspace_store_probe` test measure a large workspace.
