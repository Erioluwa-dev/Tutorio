//! Drawing. Nothing here changes app state except clamping scroll offsets to the content that
//! was just laid out.
//!
//! Colours: cyan, green, red and magenta plus bold/dim/reverse. No white, black or grey, so the
//! same screens read on light and dark terminals. Everything fits 80x24.

use contracts::{Attempt, MasteryState, NextAction, Task, ToolStatus};
use ratatui::Frame;
use ratatui::layout::{Constraint, Layout, Rect};
use ratatui::style::{Color, Modifier, Style};
use ratatui::text::{Line, Span};
use ratatui::widgets::{Block, Paragraph};
use unicode_width::UnicodeWidthStr;

use crate::agents::label;
use crate::markdown;
use crate::state::{
    AgentState, App, ChatItem, FormField, HomeCourse, ProgressData, Screen, bar, level_label,
    mastery_fraction, mastery_label, outcome_label, tests_summary,
};

const SPINNER: [&str; 4] = ["|", "/", "-", "\\"];

fn dim() -> Style {
    Style::default().add_modifier(Modifier::DIM)
}

fn bold() -> Style {
    Style::default().add_modifier(Modifier::BOLD)
}

fn accent() -> Style {
    Style::default().fg(Color::Cyan)
}

fn state_color(s: MasteryState) -> Color {
    match s {
        MasteryState::Mastered | MasteryState::Proficient => Color::Green,
        MasteryState::Developing | MasteryState::Introduced => Color::Cyan,
        MasteryState::Regressed => Color::Red,
        MasteryState::Unknown => Color::Reset,
    }
}

pub fn draw(f: &mut Frame, app: &mut App) {
    let [head, body, foot] = Layout::vertical([
        Constraint::Length(1),
        Constraint::Min(3),
        Constraint::Length(1),
    ])
    .areas(f.area());
    header(f, head, app);
    match app.screen {
        Screen::Picker => picker(f, body, app),
        Screen::Home => home(f, body, app),
        Screen::NewCourse => new_course(f, body, app),
        Screen::Chat => chat(f, body, app),
        Screen::Lesson => lesson(f, body, app),
        Screen::Exercise => exercise(f, body, app),
        Screen::Progress => progress(f, body, app),
    }
    footer(f, foot, app);
}

fn header(f: &mut Frame, area: Rect, app: &App) {
    let mut spans = vec![Span::styled(
        " Tutorio Shell ",
        bold().add_modifier(Modifier::REVERSED),
    )];
    spans.push(Span::raw(format!(" {}", app.screen.title())));
    if let Some(a) = app.agent_label() {
        spans.push(Span::styled(format!("  ·  {a}"), dim()));
    }
    if app.busy {
        spans.push(Span::styled(
            format!(
                "  {} working",
                SPINNER[(app.tick as usize / 2) % SPINNER.len()]
            ),
            accent(),
        ));
    }
    if app.cost_usd > 0.0 {
        spans.push(Span::styled(format!("  ·  ${:.2}", app.cost_usd), dim()));
    }
    f.render_widget(Paragraph::new(Line::from(spans)), area);
}

fn footer(f: &mut Frame, area: Rect, app: &App) {
    if let Some(n) = &app.notice {
        f.render_widget(
            Paragraph::new(Line::from(Span::styled(
                format!(" {n}"),
                Style::default()
                    .fg(Color::Magenta)
                    .add_modifier(Modifier::BOLD),
            ))),
            area,
        );
        return;
    }
    let hints = match app.screen {
        Screen::Picker => "↑/↓ choose · Enter select · q quit",
        Screen::Home => "↑/↓ course · Enter open · n new · p progress · c chat · a agent · q quit",
        Screen::NewCourse => "Tab next field · ←/→ level · Enter next/create · Esc cancel",
        Screen::Chat => "Enter send · Tab next view · PgUp/PgDn scroll · Ctrl-C stop · Esc home",
        Screen::Lesson | Screen::Progress => "↑/↓ scroll · Tab next view · c chat · Esc home",
        Screen::Exercise => "e edit · s submit · h hint · ↑/↓ scroll · Tab next view · Esc home",
    };
    f.render_widget(
        Paragraph::new(Line::from(Span::styled(format!(" {hints}"), dim()))),
        area,
    );
}

fn picker(f: &mut Frame, area: Rect, app: &App) {
    let mut lines = vec![
        Line::from(Span::styled("Who should teach you?", bold())),
        Line::from(Span::styled(
            "Your own agent CLI, signed in with your own login. It gets only the tutor's tools.",
            dim(),
        )),
        Line::default(),
    ];
    for (i, c) in app.choices.iter().enumerate() {
        let sel = i == app.picker_sel;
        let mark = if c.available { "✓" } else { "✗" };
        let style = match (sel, c.available) {
            (true, _) => bold().add_modifier(Modifier::REVERSED),
            (false, true) => Style::default(),
            (false, false) => dim(),
        };
        lines.push(Line::from(vec![
            Span::styled(
                format!(
                    " {} {mark} {:<9}",
                    if sel { ">" } else { " " },
                    label(c.kind)
                ),
                style,
            ),
            Span::styled(format!(" {}", c.detail), dim()),
        ]));
    }
    f.render_widget(
        Paragraph::new(lines).block(Block::bordered().title(" Choose your tutor ")),
        area,
    );
}

fn overall(h: &HomeCourse) -> f32 {
    if h.state.concepts.is_empty() {
        return 0.0;
    }
    h.state
        .concepts
        .iter()
        .map(|c| mastery_fraction(c.state))
        .sum::<f32>()
        / h.state.concepts.len() as f32
}

fn home(f: &mut Frame, area: Rect, app: &App) {
    let [left, right] =
        Layout::horizontal([Constraint::Percentage(40), Constraint::Percentage(60)]).areas(area);
    let mut lines = Vec::new();
    match &app.agent {
        AgentState::Starting(k) => lines.push(Line::from(Span::styled(
            format!("Starting {}...", label(*k)),
            accent(),
        ))),
        AgentState::None => lines.push(Line::from(Span::styled(
            "No tutor running. Press a.",
            dim(),
        ))),
        AgentState::Ready(_) => {}
    }
    if app.home.is_empty() {
        lines.push(Line::from("No courses yet."));
        lines.push(Line::from(Span::styled("Press n to start one.", dim())));
    }
    for (i, h) in app.home.iter().enumerate() {
        let sel = i == app.home_sel;
        let style = if sel {
            bold().add_modifier(Modifier::REVERSED)
        } else {
            Style::default()
        };
        let w = usize::from(left.width).saturating_sub(4);
        lines.push(Line::from(Span::styled(
            truncate(
                &format!("{} {}", if sel { ">" } else { " " }, h.course.title),
                w,
            ),
            style,
        )));
        lines.push(Line::from(vec![
            Span::raw("  "),
            Span::styled(bar(overall(h), 12), Style::default().fg(Color::Green)),
            Span::styled(format!(" {:>3.0}%", overall(h) * 100.0), dim()),
        ]));
    }
    f.render_widget(
        Paragraph::new(lines).block(Block::bordered().title(" Courses ")),
        left,
    );

    let mut detail = Vec::new();
    if let Some(h) = app.home.get(app.home_sel) {
        detail.push(Line::from(Span::styled(h.course.title.clone(), bold())));
        detail.push(Line::default());
        for c in &h.course.concepts {
            let st = h
                .state
                .concepts
                .iter()
                .find(|s| s.concept == c.id)
                .map_or(MasteryState::Unknown, |s| s.state);
            detail.push(Line::from(Span::raw(truncate(
                &c.title,
                usize::from(right.width).saturating_sub(4),
            ))));
            detail.push(Line::from(vec![
                Span::raw(" "),
                Span::styled(
                    bar(mastery_fraction(st), 10),
                    Style::default().fg(state_color(st)),
                ),
                Span::styled(format!(" {}", mastery_label(st)), dim()),
            ]));
        }
    } else {
        detail.push(Line::from(Span::styled(
            "Mastery per concept shows here.",
            dim(),
        )));
    }
    f.render_widget(
        Paragraph::new(detail).block(Block::bordered().title(" Mastery ")),
        right,
    );
}

fn truncate(s: &str, w: usize) -> String {
    if s.width() <= w {
        return s.to_string();
    }
    let mut out = String::new();
    for ch in s.chars() {
        if out.width() + 1 >= w {
            break;
        }
        out.push(ch);
    }
    out.push('…');
    out
}

fn field_box(f: &mut Frame, area: Rect, title: &str, text: &str, cursor: usize, active: bool) {
    let style = if active {
        accent().add_modifier(Modifier::BOLD)
    } else {
        dim()
    };
    let block = Block::bordered()
        .title(format!(" {title} "))
        .border_style(style);
    let inner_w = usize::from(area.width).saturating_sub(2);
    let (shown, cx) = visible_window(text, cursor, inner_w);
    f.render_widget(Paragraph::new(shown).block(block), area);
    if active {
        f.set_cursor_position((area.x + 1 + cx as u16, area.y + 1));
    }
}

/// The part of `text` that fits `width`, kept around the cursor, and the cursor's column in it.
fn visible_window(text: &str, cursor: usize, width: usize) -> (String, usize) {
    let chars: Vec<char> = text.chars().collect();
    let width = width.max(2);
    let start = cursor.saturating_sub(width - 1);
    let shown: String = chars.iter().skip(start).take(width - 1).collect();
    (shown, cursor - start)
}

fn new_course(f: &mut Frame, area: Rect, app: &App) {
    let [intro, topic, goal, level, _rest] = Layout::vertical([
        Constraint::Length(2),
        Constraint::Length(3),
        Constraint::Length(3),
        Constraint::Length(3),
        Constraint::Min(0),
    ])
    .areas(area);
    f.render_widget(
        Paragraph::new(vec![
            Line::from(Span::styled("What do you want to learn?", bold())),
            Line::from(Span::styled(
                "The tutor writes the course; the engine tracks your mastery.",
                dim(),
            )),
        ]),
        intro,
    );
    let fm = &app.form;
    field_box(
        f,
        topic,
        "Topic",
        &fm.topic.text,
        fm.topic.cursor,
        fm.field == FormField::Topic,
    );
    field_box(
        f,
        goal,
        "Goal (what you want to be able to do)",
        &fm.goal.text,
        fm.goal.cursor,
        fm.field == FormField::Goal,
    );
    let active = fm.field == FormField::Level;
    let style = if active {
        accent().add_modifier(Modifier::BOLD)
    } else {
        dim()
    };
    let levels: Vec<Span> = [
        contracts::Level::Beginner,
        contracts::Level::Intermediate,
        contracts::Level::Advanced,
    ]
    .iter()
    .flat_map(|l| {
        let s = if *l == fm.level {
            bold().add_modifier(Modifier::REVERSED)
        } else {
            Style::default()
        };
        [
            Span::styled(format!(" {} ", level_label(*l)), s),
            Span::raw("  "),
        ]
    })
    .collect();
    f.render_widget(
        Paragraph::new(Line::from(levels))
            .block(Block::bordered().title(" Level ").border_style(style)),
        level,
    );
}

fn status_glyph(s: ToolStatus, tick: u64) -> (String, Style) {
    match s {
        ToolStatus::Pending => ("…".into(), dim()),
        ToolStatus::Running => (
            SPINNER[(tick as usize / 2) % SPINNER.len()].into(),
            accent(),
        ),
        ToolStatus::Completed => ("✓".into(), Style::default().fg(Color::Green)),
        ToolStatus::Failed => ("✗".into(), Style::default().fg(Color::Red)),
    }
}

pub fn chat_lines(app: &App, width: usize) -> Vec<Line<'static>> {
    let mut out: Vec<Line<'static>> = Vec::new();
    for item in &app.items {
        match item {
            ChatItem::User(t) => {
                for (i, l) in wrap_plain(t, width.saturating_sub(5))
                    .into_iter()
                    .enumerate()
                {
                    let prefix = if i == 0 { "you ▸ " } else { "      " };
                    out.push(Line::from(vec![
                        Span::styled(
                            prefix,
                            Style::default()
                                .fg(Color::Green)
                                .add_modifier(Modifier::BOLD),
                        ),
                        Span::styled(l, bold()),
                    ]));
                }
                out.push(Line::default());
            }
            ChatItem::Agent(t) => {
                out.extend(markdown::render(t, width));
                out.push(Line::default());
            }
            ChatItem::Tool { title, status, .. } => {
                let (g, s) = status_glyph(*status, app.tick);
                out.push(Line::from(vec![
                    Span::styled(format!("  {g} "), s),
                    Span::styled(title.clone(), dim()),
                ]));
            }
            ChatItem::Note(t) => {
                for l in wrap_plain(t, width.saturating_sub(2)) {
                    out.push(Line::from(Span::styled(
                        format!("• {l}"),
                        dim().add_modifier(Modifier::ITALIC),
                    )));
                }
            }
            ChatItem::Error(t) => {
                for l in wrap_plain(t, width.saturating_sub(2)) {
                    out.push(Line::from(Span::styled(
                        format!("! {l}"),
                        Style::default().fg(Color::Red).add_modifier(Modifier::BOLD),
                    )));
                }
                out.push(Line::default());
            }
        }
    }
    if app.busy && app.ask.is_none() {
        let s = SPINNER[(app.tick as usize / 2) % SPINNER.len()];
        let what = if app.thinking { "thinking" } else { "working" };
        out.push(Line::from(Span::styled(format!("{s} {what}..."), accent())));
    }
    if out.is_empty() {
        out.push(Line::from(Span::styled(
            "Say hello, or go home (Esc) and open a course.",
            dim(),
        )));
    }
    out
}

fn wrap_plain(text: &str, width: usize) -> Vec<String> {
    markdown::wrap_plain(text, width)
}

/// Draw `lines` in `area`, scrolled `from_top` lines (clamped); returns the clamped offset.
fn scrolled(f: &mut Frame, area: Rect, lines: Vec<Line<'static>>, from_top: usize) -> usize {
    let h = usize::from(area.height);
    let max = lines.len().saturating_sub(h);
    let start = from_top.min(max);
    let shown: Vec<Line<'static>> = lines.into_iter().skip(start).take(h).collect();
    f.render_widget(Paragraph::new(shown), area);
    start
}

fn chat(f: &mut Frame, area: Rect, app: &mut App) {
    let ask_h = app
        .ask
        .as_ref()
        .map_or(0, |a| (a.options.len() as u16 + 4).min(area.height / 2));
    let [msgs, ask_area, input] = Layout::vertical([
        Constraint::Min(2),
        Constraint::Length(ask_h),
        Constraint::Length(3),
    ])
    .areas(area);
    let text_area = Rect {
        x: msgs.x + 1,
        width: msgs.width.saturating_sub(2),
        ..msgs
    };
    let lines = chat_lines(app, usize::from(text_area.width));
    let max = lines.len().saturating_sub(usize::from(text_area.height));
    app.chat_scroll = app.chat_scroll.min(max);
    let from_top = max - app.chat_scroll;
    scrolled(f, text_area, lines, from_top);

    if let Some(a) = &app.ask {
        let mut l = wrap_plain(&a.question, usize::from(ask_area.width).saturating_sub(4))
            .into_iter()
            .map(|s| Line::from(Span::styled(s, bold())))
            .collect::<Vec<_>>();
        for (i, o) in a.options.iter().enumerate() {
            let sel = i == a.selected;
            l.push(Line::from(Span::styled(
                format!(" {} {o}", if sel { ">" } else { " " }),
                if sel {
                    bold().add_modifier(Modifier::REVERSED)
                } else {
                    Style::default()
                },
            )));
        }
        l.push(Line::from(Span::styled(
            "↑/↓ pick, Enter to answer, or type your own answer",
            dim(),
        )));
        f.render_widget(
            Paragraph::new(l).block(
                Block::bordered()
                    .title(" The tutor asks ")
                    .border_style(accent()),
            ),
            ask_area,
        );
    }

    let title = if app.busy {
        " Message (the tutor is working) "
    } else {
        " Message "
    };
    let w = usize::from(input.width).saturating_sub(2);
    let (shown, cx) = visible_window(&app.input.text, app.input.cursor, w);
    f.render_widget(
        Paragraph::new(shown).block(Block::bordered().title(title).border_style(if app.busy {
            dim()
        } else {
            accent()
        })),
        input,
    );
    f.set_cursor_position((input.x + 1 + cx as u16, input.y + 1));
}

fn lesson(f: &mut Frame, area: Rect, app: &mut App) {
    let title = app
        .lesson
        .as_ref()
        .map_or(" Lesson ".to_string(), |l| format!(" Lesson: {} ", l.title));
    let block = Block::bordered().title(title);
    let inner = block.inner(area);
    f.render_widget(block, area);
    let inner = Rect {
        x: inner.x + 1,
        width: inner.width.saturating_sub(2),
        ..inner
    };
    let lines = match &app.lesson {
        Some(l) => markdown::render(&l.body_markdown, usize::from(inner.width)),
        None => vec![Line::from(Span::styled(
            "No lesson yet. The tutor writes one when the next step is to teach.",
            dim(),
        ))],
    };
    app.lesson_scroll = scrolled(f, inner, lines, app.lesson_scroll);
}

fn attempt_lines(a: &Attempt, width: usize) -> Vec<Line<'static>> {
    let color = match a.outcome {
        contracts::Outcome::Correct => Color::Green,
        contracts::Outcome::PartiallyCorrect => Color::Magenta,
        contracts::Outcome::Incorrect => Color::Red,
        contracts::Outcome::InsufficientEvidence => Color::Cyan,
    };
    let mut l = vec![Line::from(vec![
        Span::styled("Result: ", bold()),
        Span::styled(
            outcome_label(a.outcome).to_string(),
            Style::default().fg(color).add_modifier(Modifier::BOLD),
        ),
    ])];
    l.push(Line::from(Span::styled(
        tests_summary(a.tests.as_ref()),
        dim(),
    )));
    if let Some(j) = &a.judgement {
        l.extend(markdown::render(&j.feedback_markdown, width));
        for c in &j.judgements {
            l.push(Line::from(Span::styled(
                format!("  {:?}: {} ({})", c.verdict, c.criterion, c.evidence),
                dim(),
            )));
        }
    }
    l
}

fn exercise(f: &mut Frame, area: Rect, app: &mut App) {
    let block = Block::bordered().title(" Exercise ");
    let inner = block.inner(area);
    f.render_widget(block, area);
    let inner = Rect {
        x: inner.x + 1,
        width: inner.width.saturating_sub(2),
        ..inner
    };
    let w = usize::from(inner.width);
    let lines = match &app.exercise {
        None => vec![Line::from(Span::styled(
            "No exercise yet. The tutor sets one when it is time to practise.",
            dim(),
        ))],
        Some(ex) => {
            let mut l = vec![Line::from(Span::styled(
                ex.exercise.title.clone(),
                bold().fg(Color::Cyan),
            ))];
            let kind = match &ex.exercise.task {
                Task::Code(c) => format!("{:?} · {:?}", c.language, ex.exercise.role),
                Task::Written(_) => format!("written · {:?}", ex.exercise.role),
            };
            l.push(Line::from(Span::styled(kind, dim())));
            // Long paths wrap by character rather than being cut off.
            for (i, part) in wrap_plain(&format!("Workspace: {}", ex.workspace.display()), w)
                .into_iter()
                .enumerate()
            {
                let style = if i == 0 { bold() } else { accent() };
                l.push(Line::from(Span::styled(part, style)));
            }
            l.push(Line::from(Span::styled(
                "Edit the files there in your own editor (press e), then press s to submit.",
                dim(),
            )));
            l.push(Line::default());
            let prompt = match &ex.exercise.task {
                Task::Code(c) => &c.prompt_markdown,
                Task::Written(wt) => &wt.prompt_markdown,
            };
            l.extend(markdown::render(prompt, w));
            if !ex.hints.is_empty() {
                l.push(Line::default());
                l.push(Line::from(Span::styled("Hints", bold())));
                for (n, t) in &ex.hints {
                    l.extend(markdown::render(&format!("{n}. {t}"), w));
                }
            }
            if let Some(a) = &ex.result {
                l.push(Line::default());
                l.extend(attempt_lines(a, w));
            }
            l
        }
    };
    app.exercise_scroll = scrolled(f, inner, lines, app.exercise_scroll);
}

fn next_text(p: &ProgressData) -> String {
    let title = |id| {
        p.course
            .concepts
            .iter()
            .find(|c| c.id == id)
            .map_or("a concept".to_string(), |c| c.title.clone())
    };
    match &p.next {
        NextAction::Teach { concept } => format!("Teach: {}", title(*concept)),
        NextAction::Reteach {
            concept,
            misconception,
        } => format!(
            "Re-teach {} (misconception: {misconception})",
            title(*concept)
        ),
        NextAction::Practice { concept } => format!("Practise: {}", title(*concept)),
        NextAction::Transfer { concept } => format!("Transfer exercise: {}", title(*concept)),
        NextAction::Review { concept } => format!("Review: {}", title(*concept)),
        NextAction::Exam { .. } => "Take the exam".to_string(),
        NextAction::Complete => "Course complete".to_string(),
    }
}

fn progress(f: &mut Frame, area: Rect, app: &mut App) {
    let block = Block::bordered().title(" Progress ");
    let inner = block.inner(area);
    f.render_widget(block, area);
    let inner = Rect {
        x: inner.x + 1,
        width: inner.width.saturating_sub(2),
        ..inner
    };
    let w = usize::from(inner.width);
    let lines = match &app.progress {
        None => vec![Line::from(Span::styled(
            "No progress yet. Open a course from the home screen.",
            dim(),
        ))],
        Some(p) => {
            let mut l = vec![Line::from(Span::styled(
                p.course.title.clone(),
                bold().fg(Color::Cyan),
            ))];
            l.push(Line::from(vec![
                Span::styled("Next: ", bold()),
                Span::raw(next_text(p)),
            ]));
            l.push(Line::default());
            for c in &p.course.concepts {
                let Some(s) = p.state.concepts.iter().find(|s| s.concept == c.id) else {
                    continue;
                };
                l.push(Line::from(vec![
                    Span::styled(
                        bar(mastery_fraction(s.state), 10),
                        Style::default().fg(state_color(s.state)),
                    ),
                    Span::raw(format!(" {}", truncate(&c.title, w.saturating_sub(24)))),
                    Span::styled(format!("  {}", mastery_label(s.state)), dim()),
                ]));
                for t in wrap_plain(&format!("Evidence: {}", s.evidence), w.saturating_sub(3)) {
                    l.push(Line::from(Span::styled(format!("   {t}"), dim())));
                }
                if let Some(d) = s.next_review_at {
                    l.push(Line::from(Span::styled(
                        format!("   Next review: {}", d.date()),
                        dim(),
                    )));
                }
                for m in &s.open_misconceptions {
                    l.push(Line::from(Span::styled(
                        format!("   Open misconception: {m}"),
                        Style::default().fg(Color::Magenta),
                    )));
                }
                l.push(Line::default());
            }
            l
        }
    };
    app.progress_scroll = scrolled(f, inner, lines, app.progress_scroll);
}
