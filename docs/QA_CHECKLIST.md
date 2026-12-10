# Dev Mode QA checklist

Run the automated checks on every pull request that touches `apps/desktop` or `packages/agent-ui`. Run the release
smoke test on every build you install, and tag that build (`dev-v<version>`) before installing it. Never release from an
unmerged branch.

## Automated, every PR

- [ ] `cargo test` in `apps/desktop/src-tauri`. It includes `future_sizes::every_command_future_fits_the_budget`, which
      fails any Tauri command future over 16 KB. Tauri builds command futures on the main thread, and 0.5.7 crashed
      there with a 1.1 MB future. To see the sizes, run
      `cargo test --release future_sizes -- --nocapture --test-threads 1`.
- [ ] `bun test` in `apps/desktop/chat-pane`, `apps/desktop/run-pane` and `packages/agent-ui`. It includes the card
      fuzz and never-blank tests (`chat-pane/src/never-blank.test.tsx`), the error boundary
      (`chat-pane/src/error-boundary.test.tsx`), and the Safari 15 markdown and polyfill tests
      (`agent-ui/src/components/safe-gfm.test.tsx`).
- [ ] The headless journey in `apps/desktop/chat-pane`: `node preview/journey.mjs` on the built bundle (rebuild with
      `bun run build` first).
      - Chat, setup, diagnostic, plan and session in four combinations: wide and narrow, light and dark.
      - Send twice in a row.
      - A hung agent, then Stop.
      - The whole journey again on emulated macOS 12 WebKit (`preview/old-webkit.js`).
      - A renderer made to throw: the error boundary shows, the error is logged, and Reload chat recovers.
      - "Save setup, then Plan roadmap" crashed natively (a stack overflow), which a browser cannot see. The future-size
        test above guards it.
- [ ] `bun run typecheck` and `bun run lint` at the repository root.
- [ ] Bundles are rebuilt and committed when `chat-pane`, `run-pane` or `agent-ui` source changed.

## Release smoke test, every build you install

- [ ] Clean install on macOS 12 Monterey, Intel (x86_64); first launch works.
- [ ] Create a course, then Save setup, Plan roadmap and Generate next guide.
- [ ] Chat: send 3 messages; confirm a setup card; open a plan card; Start today.
- [ ] Chat: send a message, press Stop; the message comes back into the box and the box is usable.
- [ ] Paste an outline, then "Use this outline", then Save.
- [ ] Council: switch the lead or checker, change the thinking level, approve or deny a request.
- [ ] Export a notes PDF.
- [ ] No new `tutorio-desktop-*.ips` files in `~/Library/Logs/DiagnosticReports`.
- [ ] The Run pane has no `ui:chat_pane_error` runs.
- [ ] Window sizes 1120×660 and 720×560, in light and dark mode.
- [ ] Note the Safari version (Safari → About Safari). WKWebView uses the system WebKit, so a Monterey that was never
      updated is the case that matters.
