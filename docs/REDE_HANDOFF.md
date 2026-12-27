# rede desktop handoff and task checklist

**Phase 1 is complete. Phase 2 is awaiting approval.** This handoff covers the five implementation commits in [draft PR #16](https://github.com/Erioluwa-dev/Tutorio/pull/16) on `feat/rede-desktop` through 27 December 2026. The PR targets `main`.

A student can now open a course chat, choose a tutor, turn a reply into a note, practise from a deck and resume after restarting the desktop app. The next review should follow that journey through the embedded course tools and back to chat.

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

## Phase 2 checklist · proposed interface review

The embedded course view already works. Review the experience with a real course before deciding which parts need further redesign.

- [ ] Start in a course chat, open an earlier conversation, enter Study and return. Check the selected course, thread, scroll position and unsent text.
- [ ] Move from a tutor reply to a note, subtopic, side question and deck. Check that the selected note and its draft survive switching tools.
- [ ] Compare the practice and graded assessment entry points. Confirm students can tell which scores count toward progress before starting.
- [ ] Review the sidebar, composer, course navigation and study pane at narrow and wide desktop sizes. Check keyboard focus, labels, contrast and clipping.
- [ ] Capture screenshots, record remaining issues and pause for approval before starting another phase.

## Outstanding work and release checks

- [ ] Exercise single-provider and multi-provider setups with signed-in CLIs. Verify actual process cancellation and recovery after interruption.
- [ ] Review legacy sections with duplicate headings or simultaneous renames and reordering. Matching by heading and position can be ambiguous. Older run logs may also lack course IDs.
- [ ] Evaluate concept synonyms, topic changes and learner cues. Current matching uses titles and English phrases. Prerequisite and diagnosed misconception data remain limited.
- [ ] Review the [retrieval design](REDE_RETRIEVAL.md) before implementing course indexing, source permissions, citations, missing-evidence checks and exam coverage. The walkthrough uses fictional passages and prewritten questions.
- [ ] Review section-level changes and citation handling before applying generated edits to saved notes.
- [ ] Resolve the GitHub Actions billing block, rerun both installer jobs and verify upgrades with existing profiles on Windows and macOS.

For interaction details, see the [desktop design](REDE.md) and [desktop usage guide](../apps/desktop/README.md).
