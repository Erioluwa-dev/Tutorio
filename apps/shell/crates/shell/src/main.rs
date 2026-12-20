//! Tutorio Shell: a terminal tutor driven by your own agent CLI.

mod agents;
mod app;
mod backend;
mod demo;
mod demo_content;
#[cfg(test)]
mod fake;
mod markdown;
mod prompt;
mod state;
mod tui;
mod ui;
#[cfg(test)]
mod ui_tests;

use std::io::IsTerminal;
use std::process::Command;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use anyhow::{Context, Result};
use tokio::sync::mpsc::unbounded_channel;

use app::{BackendFactory, Control, TICK, Wiring};
use state::{App, Msg};
use tui::TermEvent;

fn main() -> Result<()> {
    if std::env::args().any(|a| a == "--help" || a == "-h") {
        println!(
            "tutorio-shell: a terminal tutor driven by your own agent CLI.\nRun it in a terminal; pick Claude, Codex, OpenCode, Gemini, or Demo (no CLI needed)."
        );
        return Ok(());
    }
    if !std::io::stdout().is_terminal() || !std::io::stdin().is_terminal() {
        anyhow::bail!("tutorio-shell needs an interactive terminal");
    }
    tui::install_panic_hook();
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .context("could not start the async runtime")?;
    rt.block_on(run())
}

/// Opens `$VISUAL` or `$EDITOR` on the workspace. The UI is suspended meanwhile: blocking here
/// is the point, since the editor owns the terminal until it exits.
fn open_editor(term: &mut tui::Term, paused: &AtomicBool, workspace: &std::path::Path) -> Msg {
    let spec = std::env::var("VISUAL")
        .or_else(|_| std::env::var("EDITOR"))
        .unwrap_or_default();
    let mut parts = spec.split_whitespace();
    let Some(program) = parts.next() else {
        let hint = if cfg!(windows) {
            "Set $env:EDITOR (for example `$env:EDITOR = \"code --wait\"`) to edit exercises."
        } else {
            "Set $EDITOR (for example `export EDITOR=vim`) to edit exercises."
        };
        return Msg::EditorClosed(Err(hint.into()));
    };
    paused.store(true, Ordering::SeqCst);
    // Let the input thread finish a poll in flight before the editor starts reading keys.
    std::thread::sleep(Duration::from_millis(120));
    let result = (|| -> Result<(), String> {
        tui::leave().map_err(|e| format!("could not leave the terminal: {e}"))?;
        // Resolved first so `.cmd` editors such as VS Code's `code` work on Windows.
        let status = Command::new(contracts::exe::program_path(program))
            .args(parts)
            .arg(".")
            .current_dir(workspace)
            .status();
        let back = tui::enter();
        match back {
            Ok(t) => *term = t,
            Err(e) => return Err(format!("could not restore the terminal: {e}")),
        }
        match status {
            Ok(s) if s.success() => Ok(()),
            Ok(s) => Err(format!("The editor exited with {s}.")),
            Err(e) => Err(format!("Could not run `{program}`: {e}")),
        }
    })();
    paused.store(false, Ordering::SeqCst);
    if let Err(e) = term.clear() {
        return Msg::EditorClosed(Err(format!("could not redraw: {e}")));
    }
    Msg::EditorClosed(result)
}

async fn run() -> Result<()> {
    let choices = agents::detect();
    let remembered = agents::load_choice();
    let mut app = App::new(choices.clone(), remembered);
    let factory: BackendFactory = Arc::new(backend::backend_for);
    let mut wiring = Wiring::new(choices, agents::data_dir(), factory);

    let mut term = tui::enter().context("could not set up the terminal")?;
    let _guard = tui::Guard;
    let (tx, mut term_rx) = unbounded_channel();
    let paused = Arc::new(AtomicBool::new(false));
    let stop = Arc::new(AtomicBool::new(false));
    let input = tui::spawn_input(tx, Arc::clone(&paused), Arc::clone(&stop))
        .context("could not start the input thread")?;

    let mut tick = tokio::time::interval(TICK);
    let result: Result<()> = async {
        loop {
            term.draw(|f| ui::draw(f, &mut app))
                .context("could not draw")?;
            let msg = tokio::select! {
                Some(ev) = term_rx.recv() => match ev {
                    TermEvent::Key(k) => Some(Msg::Key(k)),
                    TermEvent::Redraw => None,
                },
                Some(e) = wiring.agent_rx.recv() => Some(Msg::Agent(e)),
                Some(u) = wiring.ui_rx.recv() => {
                    let mut quit = false;
                    for m in wiring.resolve(u) {
                        quit |= wiring.apply(&mut app, m).await == Control::Quit;
                    }
                    if quit { break; }
                    None
                }
                _ = tick.tick() => Some(Msg::Tick),
            };
            if let Some(m) = msg {
                match wiring.apply(&mut app, m).await {
                    Control::Continue => {}
                    Control::Quit => break,
                    Control::Editor(path) => {
                        let m = open_editor(&mut term, &paused, &path);
                        wiring.apply(&mut app, m).await;
                    }
                }
            }
        }
        Ok(())
    }
    .await;

    // Stop the agent (and any child process) before leaving, whatever ended the loop.
    wiring.shutdown(&mut app).await;
    stop.store(true, Ordering::SeqCst);
    if input.join().is_err() {
        eprintln!("the input thread panicked");
    }
    result
}
