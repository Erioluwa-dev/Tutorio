# rede · Desktop design and delivery plan

The desktop name is **rede**, pronounced “read”, from the Old English word for counsel. Keep the existing app identifier, data directory and CLI contracts so a rename never strands a learner's work. Retire the Next.js app to legacy/web outside the Bun workspace. Leave the shell and shared packages in place.

## Interaction model

1. Open a conversation immediately. Group threads by course, support standalone threads and let people attach a course later. Search across titles, messages and notes with Cmd/Ctrl K. Keep drafts when moving between threads.
2. Keep the agent, model and supported effort controls at the point of sending. Record the speaker on each answer. Show ongoing tasks across threads with elapsed time and estimates based on completed work when possible.
3. Assign a single available subscription to both roles. Prefer a separate checker when two compatible CLIs are available. Use separate blind verification sessions even with the same provider. A shared model can repeat its own errors. Keep the existing scored assessment validation rules.
4. Put a resizable study pane beside chat. Let learners edit and revisit documents, ask about a selection, practise cards, check understanding and take a timed exam. On narrow screens show one surface at a time.
5. Preserve the existing course workspace for structured authoring, assessed work, attachments, PDF export and historical records. Integrate these workflows incrementally after verifying backwards compatibility. New practice exercises must stay separate from verified mastery evidence.

## Identity

The Snow palette uses snow white (#FBFDFF), ice blue (#EDF5FF), deep navy (#152C4B) and blue actions (#165FD5). DM Sans is used throughout. An original alpine landscape appears in the sidebar and new chats. The r mark also identifies desktop installers.

![rede study workspace](rede/workspace.png)

## Composer and notes

The logo at the bottom right opens the detected agent list, model menu and effort control. The separate role selector sets Chat, Tutor, Examiner or Reviewer for the current thread. Council settings continue to govern course authoring and blind verification. Provider marks come from [Lobe Icons](https://github.com/lobehub/lobe-icons) under the [MIT license](../apps/desktop/ui/lobe-icons-LICENSE.txt).

A learner can create a standalone document in Notebook or use New note in the study panel. Subtopics are Markdown sections with a clickable contents list, section editing and a contextual question action. Each save preserves the previous note body in version history. See [the exam retrieval proposal](REDE_RETRIEVAL.md) for the next step.

## Release checks

Exercise chat, switching threads, search, study tabs, note persistence, settings, activity and compact layouts. Check the Rust command boundary and single-provider verification. Capture desktop and narrow screenshots. Publish only browser assets and example content under a dedicated Funnel path. Keep native invocation, workspaces, credentials and real learner data off the public endpoint.

## Follow-on work

Unify document storage with native SQLite, add source citations and section-level change review, integrate existing structured assessments and live run events into the pane, and validate packaged builds on macOS and Windows before retiring the classic view.
