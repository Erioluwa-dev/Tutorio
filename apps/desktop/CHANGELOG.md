# rede changelog

Versions before 0.5.8 were released as Tutorio Dev Mode.

## Unreleased

- **Themes.** Open Appearance in the sidebar to choose Snow, Night, Parchment or Summit. Match my system switches between Snow and Night when your device changes modes.

- **Notes in the student's own style.** Before the first note, rede asks whether to keep it simple or technical, how long, and in what layout. Paste a sample of notes you like and rede copies its shape and headings, shows a draft, and uses the same template for later notes. Calculation subjects start with Introduction, Worked examples and Why this approach. English ends with a quiz.
- **Pictures, videos and maths.** Notes can hold free pictures with their credit, YouTube videos that rede has checked exist, and typeset formulas. Videos open in your browser.
- **Flashcards that explain.** Each card has a hint and a reason, and repeated questions are skipped.
- **Live replies.** Replies appear as they are written, with a Stop button. A cited reply appears once its sources are checked.
- **Study tools for the chat agent.** The agent can search your passages, read this course's notes, and suggest notes or cards. Nothing is saved until you choose to add it.
- **Less waiting.** Typing saves only the draft you are editing, agents are checked side by side, and saved notes are read from memory.

## 0.5.8 (28 December 2026)

The first release named rede.

- **A new chat workspace.** Chats sit beside notes, flashcards, quizzes and timed exams, in a blue and white design.
- **SQLite storage.** Chats, notes, cards and practice share the course database. A checked backup is saved before the upgrade.
- **Course sources.** Answers and exam questions link to the exact passage they used.
- **Teaching depth.** Tutor has five levels, and you can simplify a step or go deeper.
- **A new logo and loading screen.** The screen clears when the workspace opens, or at once if there is an error.

The entries below were written before the redesign. They include fixes for two crashes in 0.5.7 (PR #13, chat-first Dev Mode).

- **White, black and grey.** The cream, green and lime palette is gone from the app, note diagrams and exported PDFs, in
  light and dark. Colour is left only on marked answers, errors and delete actions. The Run trace now follows dark mode.
- **Every screen is laid out like a chat app.** The sidebar lists your courses, and each course opens on its conversation
  with Draft, Study, Assessments and Readiness as tabs beside it. Setup, diagnostics and sessions are cards inside the
  thread, finished steps fold into one line, the plan opens from the goal button in the top bar, and a mock exam takes
  over the whole pane with no message box. You can type ahead while a reply is pending. Switching between a course's tabs
  keeps an unsaved draft; leaving the course still asks about it.
- **Save setup and Plan roadmap no longer crash the app.** `study_action` was one async function holding every agent
  action, so even Save setup built a 1,117,960-byte future on the main thread before any work ran, and the main
  thread's stack overflowed (`EXC_BAD_ACCESS` / `SIGABRT` in the stack-overflow handler). The run-step wrappers
  (`within`, `within_lead`, `within_checker`) now box the work they wrap, and `study_action` builds an agent future only
  for an agent action, boxed. Every command future is now 160 bytes or less, down from 1.1 MB (`study_action`) and
  93 KB (`chat_send`, `council_action`). A test fails any command future over 16 KB.
- **The chat no longer goes blank after the first reply on macOS 12.** Monterey's WebKit (before Safari 16.4) cannot
  compile the regex lookbehind that GFM's autolink step builds when the first agent reply is rendered as markdown, so
  the render threw and React unmounted the whole pane. Markdown now leaves out that one step on such engines (tables,
  strikethrough and task lists still render). `Array.prototype.at` and `Object.hasOwn` are polyfilled for Safari 15.0-15.3, and the
  chat and Run bundles are built for Safari 15.
- **The chat recovers from any render error.** An error boundary shows "Chat hit an error" with the message and a
  Reload chat button, and logs the error to the run log (`ui:chat_pane_error`).
- **A hung reply no longer locks the message box.** Stop replaces Send while a reply is pending, and the pane stops
  waiting after 180 s; either way the message goes back into the box (`ui:chat_send_stopped`, `ui:chat_send_timeout`).
- **No chat help during a mock exam.** While a mock runs, your study agent does not answer in any conversation, and says
  which exam is under way. It is back when the mock ends.
- **A mock left past its deadline shows its results.** It used to stop at "Time is up" with nothing to press.
- **Practice done with chat help is marked as helped.** Any reply from your study agent while a practice set or a
  diagnostic question is open counts as help, the same rule as "I used help" in Assessments, and the card says so.
- **Start today's session opens the set you already started** instead of a second copy, and a card whose set was finished
  elsewhere completes instead of getting stuck.
- **A long thread no longer jumps to the top** when you send a message or a reply arrives.
- **Keyboard use.** Focus stays in place after Stop, Confirm, starting an assessment, choosing a Council thinking level and
  closing the plan. Arrow keys move between answers, the goal button shows its focus ring, and copy buttons can be reached
  and have names. In a narrow window the plan takes the place of the thread instead of covering part of it.
- **Flashcards.** Make a deck from any saved study guide, then review it in Study: recall the answer, show it, and rate how
  well you knew it. Cards come back on a spaced schedule, and each one quotes the notes it came from.
- **Study packs.** One button on a topic writes the guide, a practice quiz and flashcards as a single run.
- **Reminders on Today** for due reviews, due flashcards, an exam under 14 days away and a streak at risk.
- **Exam readiness score** on Today and in Readiness, with the topic that would raise it most. The plan in the chat uses the
  same score, so the two never disagree.
- **How we checked this.** Each scored question shows whether an independent checker reached the same answer.
