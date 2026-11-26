//! Terminal setup and restore. Restore must run on every way out: normal exit, error, panic.

use std::io::{self, Stdout};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use ratatui::Terminal;
use ratatui::backend::CrosstermBackend;
use ratatui::crossterm::event::{self, Event, KeyEvent};
use ratatui::crossterm::execute;
use ratatui::crossterm::terminal::{
    EnterAlternateScreen, LeaveAlternateScreen, disable_raw_mode, enable_raw_mode,
};
use tokio::sync::mpsc::UnboundedSender;

pub type Term = Terminal<CrosstermBackend<Stdout>>;

pub fn enter() -> io::Result<Term> {
    enable_raw_mode()?;
    if let Err(e) = execute!(io::stdout(), EnterAlternateScreen) {
        // Do not leave the learner's shell in raw mode if the alternate screen failed.
        let _ = disable_raw_mode();
        return Err(e);
    }
    Terminal::new(CrosstermBackend::new(io::stdout()))
}

pub fn leave() -> io::Result<()> {
    let raw = disable_raw_mode();
    let screen = execute!(io::stdout(), LeaveAlternateScreen);
    raw.and(screen)
}

/// Restore the terminal before the panic message prints, so the message is readable.
pub fn install_panic_hook() {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        // Nothing useful can be done if restoring fails while already panicking.
        let _ = leave();
        previous(info);
    }));
}

/// Restores the terminal when dropped, including on early returns with `?`.
pub struct Guard;

impl Drop for Guard {
    fn drop(&mut self) {
        if let Err(e) = leave() {
            eprintln!("could not restore the terminal: {e}");
        }
    }
}

pub enum TermEvent {
    Key(KeyEvent),
    Redraw,
}

/// Reads terminal events on its own thread so the UI loop never blocks on input. `paused` lets
/// the app hand the terminal to an external editor without this thread stealing keystrokes.
pub fn spawn_input(
    tx: UnboundedSender<TermEvent>,
    paused: Arc<AtomicBool>,
    stop: Arc<AtomicBool>,
) -> io::Result<std::thread::JoinHandle<()>> {
    std::thread::Builder::new()
        .name("tui-input".into())
        .spawn(move || {
            while !stop.load(Ordering::SeqCst) {
                if paused.load(Ordering::SeqCst) {
                    std::thread::sleep(Duration::from_millis(20));
                    continue;
                }
                match event::poll(Duration::from_millis(50)) {
                    Ok(true) => match event::read() {
                        Ok(Event::Key(k)) => {
                            if tx.send(TermEvent::Key(k)).is_err() {
                                return;
                            }
                        }
                        Ok(Event::Resize(..)) => {
                            if tx.send(TermEvent::Redraw).is_err() {
                                return;
                            }
                        }
                        Ok(_) => {}
                        Err(_) => return,
                    },
                    Ok(false) => {}
                    Err(_) => return,
                }
            }
        })
}
