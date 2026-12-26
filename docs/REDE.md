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

## Hybrid adaptive teaching

Select **Tutor** in the composer. Adaptive is the default. The five teaching depths are Intuition, Understanding, Application, Derivation and Advanced. A learner can pin a depth or request a one-off change. Model effort remains a separate provider control.

1. The desktop reads a summary of the selected course. The Rust command returns concept IDs, titles, mastery states and an indicator of independent transfer success. This read does not grade work, write progress or export answers. Desktop prerequisite and misconception lists are currently empty.
2. The [decision function](../apps/desktop/ui/rede-depth.js) matches a normalized concept title in the message or uses the active concept or thread title. A comparison of unrelated known concepts does not select a single grade. This is phrase matching. It can miss synonyms or changes in topic. Without a match, teaching starts at Understanding.
3. Prior proficiency starts at Application. Regression starts at Intuition. A successful independent transfer can prompt an invitation to explore further. A learner saying “That makes sense” can also prompt an invitation. Neither updates the stored grade.
4. The selected CLI gets the teaching instructions with the ordinary chat history. Only a successful turn advances the thread’s depth. **Go deeper** and **Simplify** adjust one step. A direct proof request can move straight to Derivation. **Back to lesson** restores the starting depth. Explicit controls work independently of the English phrase rules.
5. The study pane uses separate side conversations. **Go deeper** on a subtopic opens an explanation. **Save as subtopic** creates an editable optional draft. Only saving the draft updates the note. Course evidence, deck and exam scope are unchanged.

![Adaptive tutor offering an optional extension](rede/adaptive.png)

### Try the same case in a preview

Open the static preview with `?lesson=depth`. In a fresh browser, send the prefilled question, then “That makes sense”. Take the offered detour, ask “Show me the proof”, and say “I am stuck on the first line”. Use **Back to lesson**. This demo uses illustrative replies about trees and recursion and runs the same policy as the desktop. It does not retrieve student data.
