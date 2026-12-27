# rede desktop handoff and task checklist

**Phases 1 and 2 are complete. Phase 3 is in progress.** The owner approved Phases 2 and 3 on 27 December 2026. Phase 4 needs separate approval. This handoff covers [draft PR #16](https://github.com/Erioluwa-dev/Tutorio/pull/16) on `feat/rede-desktop` through 27 December 2026. The PR targets `main`.

A student can now open a course chat, choose a tutor, turn a reply into a note, practise from a deck and resume after restarting the desktop app. The next review should follow that journey through the embedded course tools and back to chat.

## Six-phase roadmap

| Phase | Scope | Status |
| --- | --- | --- |
| 1 | SQLite migration and data persistence | Complete at `ccc93ec` |
| 2 | Unified interface and navigation | Complete in browser checks. Native desktop pass outstanding |
| 3 | Notes, subtopics and study tools overhaul | In progress |
| 4 | RAG, knowledge retrieval and grounded examinations | Pending |
| 5 | Adaptive learning, agent orchestration and activity tracking | Pending |
| 6 | Performance, testing, packaging and release | Pending |

### Instructions for the next agent

Continue Phase 3. Work on one phase at a time on `feat/rede-desktop`. Inspect the existing implementation and tests first. Several later features already have working foundations. Follow the repository’s AGENTS.md instructions for resource limits and commit attribution.

At the end of each phase, run the relevant tests, capture screenshots and show a working demo. Keep public previews limited to sample content. Identify which features require the native app. Update this checklist with evidence, open issues and the phase status. Commit and push to draft PR #16, verify the remote head, report back and **wait for explicit approval before starting the next phase**.

## Commit history

| Commit | What changed |
| --- | --- |
| [b41cbe5](https://github.com/Erioluwa-dev/Tutorio/commit/b41cbe5) | Moved the Next.js app to `legacy/web` and removed it from the active workspace. |
| [c26cc4d](https://github.com/Erioluwa-dev/Tutorio/commit/c26cc4d) | Introduced rede, the chat-first desktop shell, study pane and single-subscription Council. |
| [34f7dec](https://github.com/Erioluwa-dev/Tutorio/commit/34f7dec) | Replaced the initial Dusk theme with blue and snow white. Added the compact provider picker, note subtopics and exam retrieval walkthrough. |
| [d5d79ff](https://github.com/Erioluwa-dev/Tutorio/commit/d5d79ff) | Added adaptive teaching depth using read-only course evidence and learner choices. |
| [ccc93ec](https://github.com/Erioluwa-dev/Tutorio/commit/ccc93ec) | Completed Phase 1 SQLite migration, connected the course tools, and added persistent activity, recovery and the shared graded mock lock. |

## Delivered before Phase 1

- [x] Rename the desktop app **rede**, pronounced “read”. Keep its Tauri identifier and data path so existing installations can find their courses.
- [x] Put standalone and course chats in one sidebar. Add search, pinned chats, a resizable study pane and a compact composer.
- [x] Put company logos, installed agents, models and supported effort levels in the bottom-right picker. Keep **Chat**, **Tutor**, **Examiner** and **Reviewer** in a separate role selector.
- [x] Let one eligible CLI subscription serve as lead and checker. The checker solves questions in a fresh session without the answer key. Shared models can still make similar mistakes.
- [x] Add standalone notes, Markdown subtopics, contents navigation, section questions, version history and export. Support flashcards, quizzes, timed practice and contextual side chats.
- [x] Give Tutor five levels from Intuition to Advanced. Let students pin a level, request a deeper explanation or example, simplify and return to the lesson. Save optional explanations as editable subtopics. Explanations never award mastery.
- [x] Publish a [sample workspace](https://flyaux-preview.tailb8d95d.ts.net/rede/), [adaptive lesson](https://flyaux-preview.tailb8d95d.ts.net/rede/?lesson=depth) and [retrieval walkthrough](https://flyaux-preview.tailb8d95d.ts.net/rede/retrieval.html). These browser demos use sample content and browser storage. They cannot exercise desktop SQLite or a signed-in CLI.

## Phase 1 checklist · SQLite and recovery

- [x] Keep courses, original conversations, verified assessments and progress in the existing `tutorio.db`. Before upgrading an existing database, take a checked snapshot including committed write-ahead log changes.
- [x] Import desktop WebView records once. Commit the imported data, original JSON and completion marker together. Preserve the WebView originals, recover orphaned study records and roll back failed imports.
- [x] Persist thread messages, drafts, notebook documents, sections, versions, side conversations, cards, practice answers, deadlines, layout preferences and activity. Reject stale saves and offer recovery export. Flush pending edits on close.
- [x] Archive and restore conversations, filter by course, search earlier course chats, open matching notes and duplicate notes independently.
- [x] Open **Study & assessments** from a course and **Course tools** from the sidebar. Reuse the existing course view for earlier conversations, drafting, uploads, study, assessments, readiness, Council and PDF export. Protect unsaved work on exit.
- [x] Show agent tasks, elapsed time and estimates after three comparable successes. Support cancellation, recent course runs and manual review of interrupted chat prompts before retrying.
- [x] Remember deliberate teaching choices for matching course concepts when mastery status is unchanged. Keep one-off extensions and pinned levels local to the thread.
- [x] Keep deck practice separate from graded evidence. Block new solver requests in both chat interfaces during a graded mock.

See the [backup and recovery instructions](../apps/desktop/src-tauri/src/rede_store/RECOVERY.md) before restoring a database. Keep the WebView profile and external attachment directories with the backup.

![A restored note with its Height subtopic on Linux](rede/native-notes.png)

## Verification at ccc93ec

| Check | Result |
| --- | --- |
| Linux Rust suite | 219 passed, 0 failed. Includes migration, WAL restore, rollback, conflict handling and graded mock safeguards. |
| JavaScript unit tests | 18 passed, 0 failed across storage, agent controls and adaptive depth. |
| Playwright | [Workspace](../apps/desktop/tests/rede-workspace.cjs) and [course](../apps/desktop/tests/rede-courses.cjs) checks passed using Chromium and a simulated desktop bridge. |
| Linux desktop | An isolated Tauri profile retained an unsent chat draft and unfinished note across restarts. The selected course opened in Study. Saving the note stored its heading as a separate SQLite section. |
| Windows and macOS installers | [GitHub Actions](https://github.com/Erioluwa-dev/Tutorio/actions/runs/52116759805) blocked both jobs before compilation due to account billing or spending limits. Packaging remains unverified. |

## Phase 2 checklist · unified interface and navigation

Checked in Chromium with a simulated desktop bridge and sample content, using [the session test](../apps/desktop/tests/rede-session.cjs).

- [x] Start in a course chat, open an earlier conversation, enter Study and return. The course, thread, scroll position and unsent text are kept.
- [x] Move from a tutor reply to a note, subtopic, side question and deck. The selected note and its draft survive switching tools.
- [x] Explain which scores count before a student starts. Deck practice never counts. In a course, only attempts completed without help count.
- [x] Check layout, keyboard focus, labels, contrast and clipping at 390, 800, 1280 and 1600 px.
- [x] Demonstrate a complete study session that returns to the original draft.

Fixed during review:

- A Notebook search result blocked by an open draft switched to another chat. The current chat now stays open.
- Side questions were unavailable while drafting a note or subtopic. They now work, and the actions that write to the note stay hidden until the draft is saved or cancelled.
- Course navigation pushed the course switcher off screen at 390 px.

Not yet checked: this journey in the native desktop app or with a signed-in CLI.

![Side question beside an unfinished subtopic](rede/rede-session-1280.png)

## Phase 3 checklist · notes, subtopics and study tools

- [ ] Walk through creating, editing, duplicating, searching, exporting and restoring standalone and course notes. Fix any loss of drafts or version history.
- [ ] Test duplicate headings and simultaneous renaming and reordering. Keep section links and contextual questions attached to the intended passage.
- [ ] Let students review generated section changes before saving. Preserve source references through edits and version restoration.
- [ ] Demonstrate turning a passage into cards, taking a quiz and resuming a timed practice exam after restart. Confirm that course mastery stays unchanged.

## Phase 4 checklist · RAG, knowledge retrieval and grounded examinations

- [ ] Review the [retrieval design](REDE_RETRIEVAL.md). The current walkthrough uses fictional passages and prewritten questions.
- [ ] Index approved course materials locally. Keep course boundaries intact and show which excerpts will reach the selected provider.
- [ ] Retrieve passages for tutoring and link citations to the correct source location and version. Test changed, removed and unrelated sources.
- [ ] Preview exam coverage by subtopic. Flag missing evidence before generating questions and retain blind verification for graded work.
- [ ] Demonstrate a cited explanation and an exam review with traceable evidence. Test that unsupported questions and cross-course material are excluded.

## Phase 5 checklist · adaptive learning, agent orchestration and activity tracking

- [ ] Evaluate synonyms, topic changes and learner cues against the current title and phrase matching. Check how the tutor behaves with missing prerequisite or misconception evidence.
- [ ] Test manual depth overrides, optional extensions and returning to the lesson. Confirm that teaching preferences never grant mastery.
- [ ] Exercise single-provider and multi-provider Council setups with signed-in CLIs. Verify role routing, model and effort settings, and independent checking sessions.
- [ ] Demonstrate concurrent tasks, elapsed time, estimates, cancellation, interruption and deliberate retry. Leave older runs unassigned when course IDs are unavailable.

## Phase 6 checklist · performance, testing, packaging and release

- [ ] Measure startup, search, saves and navigation with a large workspace. Record timings and address regressions.
- [ ] Run the Rust, JavaScript and browser suites. Repeat native checks for migration, backup restoration, failed saves, timed assessments and the graded mock lock.
- [ ] Check whether the GitHub Actions billing block has cleared. Rerun both installer jobs and verify fresh installs and upgrades with existing profiles on Windows and macOS.
- [ ] Record build artifacts, known limitations and rollback instructions. Present release evidence for owner approval before publishing.

For interaction details, see the [desktop design](REDE.md) and [desktop usage guide](../apps/desktop/README.md).
