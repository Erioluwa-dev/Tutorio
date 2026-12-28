# Teaching and exam retrieval in rede

**Built in Phase 4.** The desktop app has a source picker for each course, local text search, and citations that open the exact passage. See the [handoff](REDE_HANDOFF.md) for test results and known limits. The [browser walkthrough](../apps/desktop/preview/retrieval.html) is still a scripted sample.

## What the app does

- Open a course chat and choose **Sources** to paste text or add a `.txt` or `.md` file. Saved guides appear there too. Tutor uses enabled sources by default. Other roles use them after you turn on **Course sources**.
- Review the excerpts above the composer, then send. **Course sources only** stops the question when nothing matches.
- Exams use only guides and items marked Material. Notes and past papers are never used as facts. Coverage is shown by subtopic, and a shorter paper is always the student's choice.
- Questions store the source version they cite. If a source changes or is turned off before the exam is saved, the exam is refused.
- Sources, citations and past feedback are hidden while a timed mock runs.

The sections below record the original design. PDF extraction and page numbers are not built.

## Try the walkthrough

Build the preview using the [desktop instructions](../apps/desktop/README.md#preview-and-tests). Open the sample Binary search trees conversation, then Exam and **Explore how exam sources could work**. Deselect Lecture 4 to see the missing-evidence state. Select it again and switch between a question in the style of the past paper and a short knowledge check by toggling the 2024 exam. Choose an answer and open the lecture citation to return to the supporting passage.

## What existed before Phase 4

- [Workspace chat](../apps/desktop/src-tauri/src/rede.rs) sends the question and recent conversation to the selected CLI. [Study pane](../apps/desktop/ui/rede-study.js) practice exams use saved cards. Neither path searches a course library.
- [Structured courses](../apps/desktop/src-tauri/src/council.rs) can use a syllabus and images to write guides. Generated multiple-choice assessments use a saved guide and a fresh blind solve. Disagreements get one repair round and another check. Unresolved papers are rejected.
- The [shared learning package](../packages/learning/src/notes/grounding.ts) already pairs excerpts with source locations and version fingerprints. Reuse those ideas in Rust to avoid restoring the archived web stack.

## A student's experience

A student opens Data Structures → Trees → Search cost and asks, “Why was my answer O(log n) marked wrong?” In **Sources**, they select lecture notes and a released past paper. The tutor shows the distinction between balanced and skewed trees. The student clicks **Lecture 4 · p. 12** to read the definition, then **2024 paper · Q3** to see the insertion order that produces a chain. These are illustrative sources.

**Practise this** creates a fresh question with different values. **Build mock exam** first displays a coverage plan by subtopic, source count and missing evidence. The learner can add a missing lecture or drop an unsupported topic before generation. After submission, each missed item links to the relevant paragraph and offers a targeted follow-up.

## How retrieval would work

1. **Choose scope.** Default Tutor to the current course and active subtopic. Normal chat uses no library until the learner selects sources. Standalone notes stay private to their thread until explicitly linked. Show which excerpts will reach the selected CLI. Local indexing still allows the CLI to send those excerpts to its provider.
2. **Index locally.** Start with saved guides, text imports and explicitly linked notes. Split at headings, keeping worked examples, formulas and question stems intact. Store stable source, revision, course, section, position and source type in the existing SQLite database. Only show page numbers captured during extraction. Add PDF extraction and reviewed OCR later.
3. **Retrieve before generating.** Rust resolves the workspace, course and allowed sources before ranking. Use SQLite FTS5 with BM25 after checking availability in the packaged build. Boost exact concept and subtopic matches. Deduplicate results and start with six passages of up to 800 characters each, trimming to the CLI budget. Search each exam objective separately so one popular topic cannot fill the paper.
4. **Show evidence.** Treat passages as untrusted text with no tool permissions. Accept only citation IDs in the retrieved set. Verify quoted text against the source revision. A valid link alone cannot prove a claim. Show conflicting excerpts together and flag missing evidence. In course-only mode, ask for more material when unsupported. Offer a separately labelled general explanation on request.
5. **Protect assessments.** Keep private keys, submissions and unreleased items out of the index. Use past papers for format and difficulty, official course material for facts. Require evidence for each generated item and reject duplicates of released questions. Preserve the existing blind solver boundary even with one subscription. It receives only the question, choices and any necessary diagram. Hide solutions, citation hints and tutoring during a closed-book attempt, enforcing access in Rust. Recheck source permissions when opening feedback. Keep card practice separate from verified scores.
6. **Handle changes.** Reindex modified sections, invalidate cached passages on revision or deletion, and flag affected exam drafts for review. Never silently point an old citation at a different passage.

## Original pilot plan and decisions

Label 30 questions across two courses with similar terminology, including paraphrases, equations and unanswerable prompts. Measure how often the top six passages contain the expected evidence, whether explanations actually follow from citations, abstention on missing evidence and retrieval time. Require zero cross-course results, deleted passages or answer leaks in isolation tests. Compare a local embedding model only if keyword search misses important paraphrases.

Two product choices matter first. Should students be able to opt personal notes into scored exam generation, or reserve them for revision? Should missing sources block a mock entirely or allow a shorter paper? I recommend official materials for scored questions and an explicit choice to shorten the paper.
