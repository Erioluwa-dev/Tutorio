# rede desktop handoff and task checklist

**Phases 1 to 5 are complete. Phase 6 needs install checks on a real Windows PC and Mac, and the owner's approval to publish a release.** The owner approved Phases 2 to 6 on 27 December 2026. This handoff covers [PR #17](https://github.com/Erioluwa-dev/Tutorio/pull/17), which replaced #16, on `rede` through 27 December 2026. The PR targets `main`.

A student can now open a course chat, choose a tutor, turn a reply into a note, practise from a deck and resume after restarting the desktop app. They can also add course sources, get answers with citations, and see which passage each exam question came from.

## Six-phase roadmap

| Phase | Scope | Status |
| --- | --- | --- |
| 1 | SQLite migration and data persistence | Complete at `ccc93ec` |
| 2 | Unified interface and navigation | Complete in browser checks. Full journey not yet run in the native app |
| 3 | Notes, subtopics and study tools overhaul | Complete, with a Linux desktop check |
| 4 | RAG, knowledge retrieval and grounded examinations | Complete, with a live Codex run in the Linux app |
| 5 | Adaptive learning, agent orchestration and activity tracking | Complete. OpenCode was not checked live because its free limit was used up |
| 6 | Performance, testing, packaging and release | Linux checks complete. Windows and macOS installers build, but have not been installed on a real machine |

### Instructions for the next agent

Finish the open Phase 6 items below. Work on a branch from `main`. Inspect the existing implementation and tests first. Several later features already have working foundations. Follow the repository’s AGENTS.md instructions for resource limits and commit attribution.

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

Checked with [the notes test](../apps/desktop/tests/rede-notes.cjs), which applies the database's required fields, and Rust tests that close and reopen a database file.

- [x] Protect drafts and version history while creating, editing, duplicating, searching and restoring notes. Restoring keeps the replaced text, including at the 20 version limit. A duplicate starts its own history.
- [x] Keep edits and questions on the intended passage through duplicate headings, renames and reordering. If a drafted section has gone, the draft stays open with an explanation.
- [x] Review tutor text before it enters an existing note, with Save, Edit and Discard. Notes and versions record who wrote the text and when. Restoring a version restores its record.
- [x] Turn a passage into a card, take a quiz and resume a timed exam after a restart. Course mastery stays unchanged.

Linux desktop check, with an isolated profile and sample data: a half-finished review survived a restart, saving it created one version, and a timed exam resumed with the same question and deadline.

![A review resumed after restarting the desktop app](rede/native-review.png)

Known limits:

- Source records say which agent wrote the text. They are not citations to course files, which belong to Phase 4.
- Stored section IDs can pass to a new section written in place of a deleted one. Phase 4 citations must also check the passage text.
- Subtopic drafts saved by earlier builds have no copy of the original section, so they still save by position.
- Replies saved before this phase have no date, so their source shows without one.
- Markdown export was not changed or retested.

| Check at the end of Phase 3 | Result |
| --- | --- |
| Linux Rust suite | 227 passed, 0 failed |
| JavaScript unit tests | 18 passed, 0 failed |
| Browser checks | Workspace, course, session and notes checks passed. The course check timed out once under load, then passed 10 of 10 reruns. |

## Phase 4 checklist · RAG, knowledge retrieval and grounded examinations

- [x] Review the [retrieval design](REDE_RETRIEVAL.md) and build it with SQLite full-text search. Sources are pasted text, `.txt` or `.md`.
- [x] Index saved guides and approved course text locally. Each course sees only its own sources. The composer shows the excerpts before they go to the selected agent.
- [x] Link citations to the exact passage and version. Changed and removed sources are explained when a citation is opened. Labels the agent invents are removed.
- [x] Preview exam coverage by subtopic. Missing topics can be filled with new material or left out of a shorter paper. The checker still receives only questions, choices and diagrams.
- [x] Demonstrate a cited explanation and an exam review in the Linux app. Codex answered from a lecture, then wrote ten questions from a saved guide. A fresh Codex session solved them without the key.

![A live answer with its cited lecture passage open](rede/native-cited.png)

![A marked question with the guide passage it came from](rede/native-evidence.png)

Known limits:

- Search matches words, not meaning. In a 30 question pilot it found the expected passage for all 16 answerable questions used while building it, but for only 5 of 8 held back questions. It returned nothing for all 6 questions that had no answer in the course.
- A valid citation shows where a claim came from. It does not prove the claim follows from the passage.
- The live quiz put 9 of 10 questions on one subtopic. The prompt now asks for an even split, but no live run has checked that change.
- PDF import and scanned pages are not supported.

## Phase 5 checklist · adaptive learning, agent orchestration and activity tracking

- [x] Evaluate topic and cue matching on labelled cases. On the 21 held back cases, topic matching rose from 18 to 20 correct and cue matching from 19 to 21. Prerequisites and misconceptions stay empty because courses do not store them.
- [x] Test manual depth, optional extensions and returning to the lesson. Teaching preferences do not change mastery.
- [x] Exercise Council with signed-in CLIs. Codex, Claude Code and Antigravity each gave a short answer and a cited one. Codex ran both roles for a full quiz. Codex and Claude Code each solved a one-line check as the second agent.
- [x] Demonstrate concurrent tasks, elapsed time, estimates, cancellation, interruption and deliberate retry in [the task test](../apps/desktop/tests/rede-tasks.cjs). Runs without a course ID stay unassigned.

Known limits:

- OpenCode reached its free usage limit, so its live check failed. The app now names a used-up limit and shows the wait time instead of suggesting a sign-in problem.
- No full exam has been generated with two different agents.

## Phase 6 checklist · performance, testing, packaging and release

- [x] Measure a large workspace: 600 chats, 30,000 messages, 1,500 notes and 6,000 cards.
- [x] Run the Rust, JavaScript and browser suites. Repeat Linux app checks for migration, backup restoration, failed saves, timed assessments and the mock lock.
- [x] Build both installers. The [28 December 2026 run](https://github.com/Erioluwa-dev/Tutorio/actions/runs/52379854481) passed the Rust tests and built them on Windows and Intel macOS, after the repository became public.
- [ ] Verify fresh installs and upgrades on a real Windows PC and Mac.
- [ ] Get owner approval before publishing. No release has been published.

| Large workspace timing, median | Result |
| --- | --- |
| Storage in an optimised Linux build: load, small save, import | 46 ms, 35 ms, 160 ms |
| Backup before upgrade, 13.3 MB database | 33 ms |
| Search of 30,000 older course messages with no match | 5 ms |
| Browser with simulated storage: startup, 1,000 message chat, workspace search | 160 ms, 178 ms, 278 ms |

| Final check | Result |
| --- | --- |
| Linux Rust suite | 264 passed, 0 failed, 3 manual tests skipped |
| JavaScript unit tests | 23 passed, 0 failed |
| Browser checks | Workspace, course, session, notes, sources, exam sources and tasks passed |

Checked in an optimised Linux build with isolated sample profiles:

- A Phase 3 database upgraded with its chats, notes and versions intact. The app saved a backup first, and that backup opened and upgraded again.
- With the database locked, the app warned that it could not save, kept the typed text and saved it with Retry.
- During a timed mock, course sources were refused in a different course. The question stayed in the composer.

![Course sources are refused while a timed mock runs](rede/native-mock-lock.png)

### Rolling back

Follow [backup and recovery](../apps/desktop/src-tauri/src/rede_store/RECOVERY.md). Restoring the `tutorio.before-rede-v2` file loses anything saved after the upgrade, so export recent notes first. The Phase 3 build is commit `d15a1a0`.

For interaction details, see the [desktop design](REDE.md) and [desktop usage guide](../apps/desktop/README.md).
