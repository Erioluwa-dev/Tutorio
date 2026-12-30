<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="apps/desktop/ui/rede-logo-dark.svg">
    <img src="apps/desktop/ui/rede-logo.svg" alt="rede" height="88">
  </picture>
</p>

rede is a desktop study app that runs on the AI coding agent you already pay for. You chat with a tutor, turn its answers into notes and flashcards, and take practice exams. Your work is saved on your own computer.

The name is pronounced "read". It comes from an Old English word for counsel.

![A course chat beside its study notes in rede](docs/rede/workspace.png)

## What you can do

- **Study in chats.** Keep separate chats for each course, or start one without a course. Search covers titles, messages and notes.
- **Choose your tutor.** Use Claude Code, Codex, OpenCode or Antigravity, and pick the model and effort beside the message box.
- **Set the depth.** Tutor has five levels, Intuition to Advanced. Ask it to simplify, give an example or go deeper, then return to the lesson.
- **Keep notes.** Save a reply as a note, split it into subtopics, and restore earlier versions.
- **Cite your own material.** Add pasted text, `.txt` or `.md` files to a course. Answers link to the exact passage they used.
- **Practise.** Make flashcards and quizzes, or sit a timed exam that resumes if you close the app.
- **Take checked assessments.** In a structured course, a second session solves each scored question without seeing the answer key. A question is published only after that check.

Deck practice never changes your course progress. Only graded course work does.

## Install

Download rede for Windows or an Intel Mac from the [releases page](https://github.com/Erioluwa-dev/Tutorio/releases/latest). The release notes explain how to open it if your computer shows a warning. You also need one supported agent, installed and signed in: Claude Code, Codex, OpenCode or Antigravity.

On Linux, or to work on rede, build it from source.

You need:

- [Rust](https://rustup.rs) and [Node.js](https://nodejs.org) 22 or newer
- the [Tauri 2 system packages](https://v2.tauri.app/start/prerequisites/) for your computer

```bash
git clone https://github.com/Erioluwa-dev/Tutorio.git
cd Tutorio/apps/desktop
npx @tauri-apps/cli@2 dev
```

To make an installer, run `npx @tauri-apps/cli@2 build` in the same folder on Windows or macOS.

If you used Tutorio Dev Mode, rede opens the same courses. It saves a checked backup of your database before upgrading it.

## Status

Read [what changed in rede 1.0.0](apps/desktop/CHANGELOG.md).

| Platform | State |
|---|---|
| Linux | Tested from source. No installer is produced. |
| Windows | The installer builds and the tests pass. It has not been tried on a real PC yet. |
| macOS 12 or newer, Intel | The installer builds and the tests pass. It has not been tried on a real Mac yet, and it is not notarized by Apple. |

Known limits:

- Source search matches words, not meaning. It can miss a passage that uses different wording.
- A citation shows where a claim came from. It does not prove that the claim is right.
- PDF files and scanned pages cannot be added as course sources.
- When one agent both writes and checks questions, it can repeat its own mistakes. A second agent may catch them.

The [handoff document](docs/REDE_HANDOFF.md) lists every check and its result.

## Your data

Chats, notes, cards, sources and progress live in a SQLite database on your computer. rede has no account and no server of its own. Your messages, and any course excerpts you approve, go to the company behind the agent you choose. They count against your plan with that company.

While an agent writes course work, its shell, file and web tools are turned off. See [backup and recovery](apps/desktop/src-tauri/src/rede_store/RECOVERY.md) before moving or restoring a database.

## Development

The interface is plain HTML, CSS and JavaScript in `apps/desktop/ui`. The backend is Rust in `apps/desktop/src-tauri`.

```bash
bun install
bun run typecheck
bun run lint
bun run test

cd apps/desktop
node --test tests/*.test.mjs
(cd src-tauri && cargo test --locked)
```

The browser checks are the `tests/rede-*.cjs` files. Run each with `node`. They need Playwright and its Chromium browser. The [desktop guide](apps/desktop/README.md) covers the browser demo, connecting an external reviewer and the full test list.

| Path | What it is |
|---|---|
| `apps/desktop` | rede |
| `apps/shell` | Tutorio Shell, a terminal tutor for software engineering, and Rust crates shared with rede |
| `packages/agent-ui` | Chat and run components used by rede |
| `packages/core`, `learning`, `ai`, `db`, `content` | Learning rules, course generation, model access, database and course content from the web product |
| `legacy/web` | The archived Tutorio web app |
| `docs` | Plans, decisions and test records |

## About Tutorio

rede began as the desktop edition of Tutorio, an adaptive tutor. The repository keeps that name. The web app is archived and no longer developed here. Its design records start at [docs/START_HERE.md](docs/START_HERE.md), and the [logbook](docs/LOGBOOK.md) records what was built and why.

## Credits

Provider logos come from [Lobe Icons](https://github.com/lobehub/lobe-icons), and interface icons from [Lucide](https://lucide.dev). The chat components include code from [21st.dev](https://21st.dev/agents). Their licences are in [`apps/desktop/ui`](apps/desktop/ui) and [`packages/agent-ui`](packages/agent-ui).
