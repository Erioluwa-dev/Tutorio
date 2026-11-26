//! Screen snapshot tests on ratatui's `TestBackend` at the 80x24 target size, plus odd sizes.

use contracts::{
    AgentEvent, AgentKind, ConceptId, CourseRequest, ExerciseRole, LearnerView, Level, MasteryState,
};
use ratatui::Terminal;
use ratatui::backend::TestBackend;

use crate::agents::{AgentChoice, detect};
use crate::fake::FakeWorld;
use crate::state::{AgentState, App, HomeCourse, Msg, ProgressData, Screen};
use crate::ui::draw;

fn render(app: &mut App, w: u16, h: u16) -> Vec<String> {
    let mut term = match Terminal::new(TestBackend::new(w, h)) {
        Ok(t) => t,
        Err(e) => panic!("test terminal: {e}"),
    };
    if let Err(e) = term.draw(|f| draw(f, app)) {
        panic!("draw: {e}");
    }
    let buf = term.backend().buffer().clone();
    (0..h)
        .map(|y| {
            (0..w)
                .map(|x| buf[(x, y)].symbol().to_string())
                .collect::<String>()
                .trim_end()
                .to_string()
        })
        .collect()
}

fn joined(lines: &[String]) -> String {
    lines.join("\n")
}

fn choices() -> Vec<AgentChoice> {
    let mut c = detect();
    // Deterministic whatever is installed on this machine.
    for x in &mut c {
        x.available = x.kind == AgentKind::Demo;
        x.detail = if x.available {
            "scripted".into()
        } else {
            "not found on PATH".into()
        };
    }
    c
}

/// An app with one course, one lesson and one exercise, as the fake backend would produce.
fn loaded_app() -> App {
    let world = FakeWorld::new();
    let dir = std::env::temp_dir().join(format!("tutorio-ui-test-{}", uuid::Uuid::new_v4()));
    let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
    world.attach(dir, tx);
    let course = world
        .create_course(CourseRequest {
            topic: "Python functions".into(),
            goal: "g".into(),
            level: Level::Beginner,
        })
        .unwrap_or_else(|e| panic!("course: {e}"));
    let c0: ConceptId = course.concepts[0].id;
    let lesson = world
        .write_lesson(c0)
        .unwrap_or_else(|e| panic!("lesson: {e}"));
    world
        .set_state(c0, MasteryState::Proficient)
        .unwrap_or_else(|e| panic!("state: {e}"));
    world
        .set_state(course.concepts[1].id, MasteryState::Developing)
        .unwrap_or_else(|e| panic!("state: {e}"));
    let (ex, ws) = world
        .create_exercise(course.concepts[1].id, ExerciseRole::Practice)
        .unwrap_or_else(|e| panic!("exercise: {e}"));
    let state = world
        .learner_state(course.id)
        .unwrap_or_else(|e| panic!("learner state: {e}"));
    let next = world
        .next_action(course.id)
        .unwrap_or_else(|e| panic!("next action: {e}"));
    let progress = ProgressData {
        course: course.clone(),
        state: state.clone(),
        next,
    };

    let mut app = App::new(choices(), None);
    app.update(Msg::HomeData(vec![HomeCourse { course, state }]));
    app.update(Msg::ProgressData(Box::new(progress)));
    app.update(Msg::LessonLoaded(Box::new(lesson)));
    app.update(Msg::ExerciseLoaded {
        exercise: Box::new(ex),
        workspace: ws,
    });
    app.update(Msg::Hint {
        level: 1,
        text: "What should it hand back?".into(),
    });
    app.agent = AgentState::Ready(AgentKind::Demo);
    app
}

#[test]
fn picker_screen_lists_agents_and_marks_missing_ones() {
    let mut app = App::new(choices(), None);
    let out = render(&mut app, 80, 24);
    let t = joined(&out);
    assert!(t.contains("Choose your tutor"), "{t}");
    assert!(
        t.contains("✗ Claude") && t.contains("not found on PATH"),
        "{t}"
    );
    assert!(t.contains("> ✓ Demo"), "demo is preselected:\n{t}");
    assert!(out.last().is_some_and(|l| l.contains("Enter select")));
}

#[test]
fn home_screen_shows_courses_and_mastery_bars() {
    let mut app = loaded_app();
    app.screen = Screen::Home;
    let t = joined(&render(&mut app, 80, 24));
    assert!(t.contains("Python functions (demo)"), "{t}");
    assert!(t.contains('█') && t.contains('░'), "{t}");
    assert!(
        t.contains("proficient") && t.contains("developing") && t.contains("new"),
        "{t}"
    );
    assert!(t.contains("Defining functions"), "{t}");
}

#[test]
fn chat_screen_renders_markdown_tools_and_the_input_box() {
    let mut app = loaded_app();
    app.screen = Screen::Chat;
    app.items.clear();
    app.update(Msg::Agent(AgentEvent::ToolCall {
        id: "1".into(),
        title: "next_action".into(),
        status: contracts::ToolStatus::Completed,
    }));
    app.update(Msg::Agent(AgentEvent::Text { delta: "## Plan\nUse **return**, not `print`.\n\n```python\ndef add(a, b):\n    return a + b\n```\n".into() }));
    let t = joined(&render(&mut app, 80, 24));
    assert!(t.contains("✓ next_action"), "{t}");
    assert!(t.contains("Plan"), "{t}");
    assert!(
        t.contains("Use return, not print."),
        "markers are consumed:\n{t}"
    );
    assert!(
        t.contains("  def add(a, b):") && t.contains("      return a + b"),
        "{t}"
    );
    assert!(t.contains("Message"), "{t}");
    assert!(!t.contains("```") && !t.contains("**"), "{t}");
}

#[test]
fn chat_shows_the_tutors_question_with_options() {
    let mut app = loaded_app();
    let (tx, _rx) = tokio::sync::oneshot::channel();
    app.update(Msg::Ask {
        question: "Ready for an exercise?".into(),
        options: vec!["Yes".into(), "Not yet".into()],
        reply: tx,
    });
    let t = joined(&render(&mut app, 80, 24));
    assert!(
        t.contains("The tutor asks")
            && t.contains("Ready for an exercise?")
            && t.contains("> Yes")
            && t.contains("Not yet"),
        "{t}"
    );
}

#[test]
fn exercise_screen_shows_workspace_prompt_hints_and_keys() {
    let mut app = loaded_app();
    app.screen = Screen::Exercise;
    // A new hint scrolls to the bottom, where hints are listed.
    let bottom = joined(&render(&mut app, 80, 24));
    assert!(
        bottom.contains("Hints") && bottom.contains("What should it hand back?"),
        "{bottom}"
    );
    app.exercise_scroll = 0;
    app.notice = None;
    let out = render(&mut app, 80, 24);
    let t = joined(&out);
    assert!(t.contains("Workspace:") && t.contains("workspaces"), "{t}");
    assert!(t.contains("Write add"), "{t}");
    assert!(
        out.last().is_some_and(|l| l.contains("e edit")
            && l.contains("s submit")
            && l.contains("h hint")),
        "{t}"
    );
}

#[test]
fn lesson_and_progress_screens_render() {
    let mut app = loaded_app();
    app.screen = Screen::Lesson;
    let t = joined(&render(&mut app, 80, 24));
    assert!(
        t.contains("Defining functions") && t.contains("Example"),
        "{t}"
    );
    app.screen = Screen::Progress;
    let t = joined(&render(&mut app, 80, 24));
    assert!(
        t.contains("Next:") && t.contains("Evidence:") && t.contains("Next review:"),
        "{t}"
    );
}

#[test]
fn new_course_form_renders() {
    let mut app = loaded_app();
    app.screen = Screen::NewCourse;
    let t = joined(&render(&mut app, 80, 24));
    assert!(
        t.contains("Topic")
            && t.contains("Goal")
            && t.contains("beginner")
            && t.contains("advanced"),
        "{t}"
    );
}

#[test]
fn every_screen_survives_small_and_odd_terminal_sizes() {
    for screen in [
        Screen::Picker,
        Screen::Home,
        Screen::NewCourse,
        Screen::Chat,
        Screen::Lesson,
        Screen::Exercise,
        Screen::Progress,
    ] {
        for (w, h) in [(80, 24), (40, 12), (20, 6), (120, 40), (10, 3)] {
            let mut app = loaded_app();
            app.screen = screen;
            app.update(Msg::Agent(AgentEvent::Text {
                delta: "x".repeat(300),
            }));
            assert_eq!(render(&mut app, w, h).len(), usize::from(h));
        }
    }
}

#[test]
fn scroll_offsets_are_clamped_to_content() {
    let mut app = loaded_app();
    app.screen = Screen::Lesson;
    app.lesson_scroll = 10_000;
    render(&mut app, 80, 24);
    assert!(app.lesson_scroll < 100, "{}", app.lesson_scroll);
}
