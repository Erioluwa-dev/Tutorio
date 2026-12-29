#![cfg_attr(windows, windows_subsystem = "windows")]

mod acp_server;
mod attachments;
mod authoring;
mod chat;
mod council;
mod diagram;
mod rede;
mod rede_citations;
mod rede_history;
mod rede_media;
mod rede_materials;
mod rede_store;
mod rede_theme;
mod rede_sources;
mod rede_tools;
mod levels;
mod notes_pdf;
mod plan;
mod run_events;
mod study;
mod study_tools;
mod workspace;

use std::sync::atomic::{AtomicBool, Ordering};

use attachments::ImageInput;
use contracts::{ConceptId, CourseId};
use tauri::{Emitter, Manager, State, WebviewWindow, WindowEvent};
use workspace::{CourseSummary, Draft, Workspace};

#[derive(Default)]
struct CloseConfirmation(AtomicBool);

#[tauri::command]
async fn list_courses(workspace: State<'_, Workspace>) -> Result<Vec<CourseSummary>, String> {
    workspace.list_courses()
}

#[tauri::command]
async fn create_course(
    workspace: State<'_, Workspace>,
    title: String,
) -> Result<CourseSummary, String> {
    workspace.create_course(&title)
}

#[tauri::command]
async fn load_draft(workspace: State<'_, Workspace>, course_id: CourseId) -> Result<Draft, String> {
    workspace.load_draft(course_id)
}

#[tauri::command]
async fn save_draft(
    workspace: State<'_, Workspace>,
    course_id: CourseId,
    content: String,
) -> Result<Draft, String> {
    workspace.save_draft(course_id, content)
}

#[tauri::command]
async fn study_view(
    workspace: State<'_, Workspace>,
    course_id: CourseId,
) -> Result<serde_json::Value, String> {
    study::change(&workspace, course_id, None)
}

/// Where the learner stands in a course and a plan for their week (K-006). Reads only.
#[tauri::command]
async fn plan_view(workspace: State<'_, Workspace>, course_id: CourseId) -> Result<serde_json::Value, String> {
    plan::plan_view(&workspace, course_id)
}

#[tauri::command]
async fn study_today(workspace: State<'_, Workspace>) -> Result<Vec<serde_json::Value>, String> {
    study::today_views(&workspace)
}

#[tauri::command]
async fn today_reminders(workspace: State<'_, Workspace>, utc_offset_minutes: i32) -> Result<Vec<serde_json::Value>, String> {
    study::today_reminders(&workspace, utc_offset_minutes)
}

#[tauri::command]
async fn dismiss_reminder(workspace: State<'_, Workspace>, id: String) -> Result<(), String> {
    study::dismiss_reminder(&workspace, &id)
}

#[tauri::command]
async fn study_action(
    workspace: State<'_, Workspace>,
    course_id: CourseId,
    action: study::Action,
) -> Result<serde_json::Value, String> {
    run_study_action(&workspace, course_id, action).await
}

/// The command's future holds only a pointer: an agent action's work is boxed, and anything else (Save setup, a goal,
/// a pilot, a study record) is answered without building an agent future at all.
fn run_study_action(
    workspace: &Workspace,
    course_id: CourseId,
    action: study::Action,
) -> BoxedWork<'_, serde_json::Value> {
    match agent_action(workspace, course_id, action) {
        Ok(work) => work,
        Err(action) => Box::pin(std::future::ready(study::change(workspace, course_id, Some(action)))),
    }
}

type BoxedWork<'a, T> = std::pin::Pin<Box<dyn std::future::Future<Output = Result<T, String>> + Send + 'a>>;

/// The agent-driven study actions, each one top-level run in Dev Mode whose lead and checker sessions nest under it.
/// Any other action is handed back unchanged.
fn agent_action(
    workspace: &Workspace,
    course_id: CourseId,
    action: study::Action,
) -> Result<BoxedWork<'_, serde_json::Value>, study::Action> {
    Ok(match action {
        study::Action::PlanRoadmap => {
            Box::pin(run_events::within("plan_roadmap", council::plan_roadmap(workspace, course_id)))
        }
        study::Action::Generate { subtopic } => {
            Box::pin(run_events::within("generate_notes", council::generate(workspace, course_id, subtopic)))
        }
        study::Action::GenerateAssessment { concept_id, assessment, topics } => Box::pin(run_events::within(
            "generate_assessment",
            council::generate_assessment_topics(workspace, course_id, concept_id, assessment, topics),
        )),
        study::Action::ReviewWritten { attempt_id } => {
            Box::pin(run_events::within("review_written", council::review_written(workspace, course_id, attempt_id)))
        }
        study::Action::GenerateFlashcards { concept_id } => Box::pin(run_events::within(
            "generate_flashcards",
            council::generate_flashcards(workspace, course_id, concept_id),
        )),
        // Opens its own run, with the notes, quiz and flashcards nested under it.
        study::Action::BuildStudyPack { concept_id, subtopic } => {
            Box::pin(council::build_study_pack(workspace, course_id, concept_id, subtopic))
        }
        action => return Err(action),
    })
}

#[tauri::command]
async fn flashcard_decks(workspace: State<'_, Workspace>, course_id: CourseId) -> Result<serde_json::Value, String> {
    study::flashcard_decks(&workspace, course_id)
}

#[tauri::command]
async fn next_flashcard(
    workspace: State<'_, Workspace>,
    course_id: CourseId,
    concept_id: ConceptId,
) -> Result<serde_json::Value, String> {
    study::next_flashcard(&workspace, course_id, concept_id)
}

#[tauri::command]
async fn rate_flashcard(
    workspace: State<'_, Workspace>,
    course_id: CourseId,
    card_id: i64,
    rating: study::flashcards::Rating,
) -> Result<serde_json::Value, String> {
    study::rate_flashcard(&workspace, course_id, card_id, rating)
}

#[tauri::command]
async fn upload_study_images(
    workspace: State<'_, Workspace>,
    images: Vec<ImageInput>,
) -> Result<Vec<serde_json::Value>, String> {
    let stored = attachments::store_inputs(&workspace, &images, &[])?;
    Ok(attachments::view_items(&workspace, &stored))
}

#[tauri::command]
async fn open_notes_pdf(
    workspace: State<'_, Workspace>,
    course_id: CourseId,
    concept_id: Option<ConceptId>,
) -> Result<serde_json::Value, String> {
    study::open_notes_pdf(&workspace, course_id, concept_id)
}

#[tauri::command]
async fn save_notes_pdf(
    workspace: State<'_, Workspace>,
    course_id: CourseId,
    concept_id: Option<ConceptId>,
) -> Result<serde_json::Value, String> {
    study::save_notes_pdf(&workspace, course_id, concept_id)
}

#[tauri::command]
async fn open_concept_video_search(topic: String) -> Result<(), String> {
    if topic.trim().is_empty() || topic.chars().count() > 150 {
        return Err("Choose a valid concept to search for.".into());
    }
    let url = notes_pdf::video_search_url(&topic);
    notes_pdf::open_with_default_app(std::ffi::OsStr::new(&url))
        .map_err(|_| "Could not open YouTube in your browser.".into())
}

/// Replays one run's trace: every event logged under `run_id`, oldest first.
#[tauri::command]
async fn run_log(
    workspace: State<'_, Workspace>,
    run_id: String,
) -> Result<Vec<run_events::RunEvent>, String> {
    run_events::replay(&workspace.connection()?, &run_id)
}

/// The stored conversation for a course, or the general one when `course_id` is absent.
#[tauri::command]
async fn chat_view(
    workspace: State<'_, Workspace>,
    course_id: Option<CourseId>,
) -> Result<serde_json::Value, String> {
    chat::view(&workspace, course_id)
}

#[tauri::command]
async fn chat_send(
    workspace: State<'_, Workspace>,
    course_id: Option<CourseId>,
    text: String,
) -> Result<serde_json::Value, String> {
    // Boxed so the command's future stays small; see run_study_action.
    Box::pin(chat::send(&workspace, course_id, text)).await
}

/// Applies a pending chat card (a goal setup) to the course's study record. Refused unless the card is still proposed.
/// `payload` is the learner's edited setup; without it the agent's proposal is applied as it stands.
#[tauri::command]
async fn chat_card_confirm(
    workspace: State<'_, Workspace>,
    card_id: i64,
    payload: Option<serde_json::Value>,
) -> Result<serde_json::Value, String> {
    chat::confirm(&workspace, card_id, payload.as_ref())
}

/// Dismisses a pending chat card; nothing in the study record changes.
#[tauri::command]
async fn chat_card_dismiss(
    workspace: State<'_, Workspace>,
    card_id: i64,
) -> Result<serde_json::Value, String> {
    chat::dismiss(&workspace, card_id)
}

/// The started diagnostic's next question (no key), or null once it is finished (K-005).
#[tauri::command]
async fn diagnostic_current(
    workspace: State<'_, Workspace>,
    card_id: i64,
) -> Result<serde_json::Value, String> {
    chat::diagnostic_current(&workspace, card_id)
}

/// Marks the answer to question `index` of a started diagnostic. The study agent's comment on it runs in the
/// background (one run per card at a time), so this returns at once.
#[tauri::command]
async fn diagnostic_answer(
    workspace: State<'_, Workspace>,
    card_id: i64,
    index: usize,
    answer: String,
) -> Result<serde_json::Value, String> {
    let reply = chat::diagnostic_answer(&workspace, card_id, index, &answer)?;
    if chat::takes_comments(&workspace, card_id) {
        let workspace = workspace.inner().clone();
        tauri::async_runtime::spawn(async move { Box::pin(chat::comment_latest(&workspace, card_id)).await });
    }
    Ok(reply)
}

/// The plan canvas's "Start today's session" (K-007): creates and starts a `today` session card, returning it.
#[tauri::command]
async fn start_today(workspace: State<'_, Workspace>, course_id: CourseId) -> Result<chat::Card, String> {
    chat::start_today(&workspace, course_id)
}

#[tauri::command]
async fn council_view(workspace: State<'_, Workspace>) -> Result<serde_json::Value, String> {
    council::view(&workspace)
}

/// The Dev Mode thinking level and what it reaches, for the settings screen.
#[tauri::command]
async fn get_thinking_level(workspace: State<'_, Workspace>) -> Result<serde_json::Value, String> {
    council::thinking_view(&workspace)
}

#[tauri::command]
async fn set_thinking_level(
    workspace: State<'_, Workspace>,
    level: levels::Level,
) -> Result<serde_json::Value, String> {
    council::set_thinking_level(&workspace, level)
}

#[tauri::command]
async fn council_pending(
    workspace: State<'_, Workspace>,
) -> Result<Vec<serde_json::Value>, String> {
    council::pending(&workspace)
}

#[tauri::command]
async fn council_action(
    workspace: State<'_, Workspace>,
    action: council::Action,
) -> Result<serde_json::Value, String> {
    Box::pin(council::action(&workspace, action)).await
}

/// The chat pane's error boundary and its Stop and timeout write here (run_events::UI_EVENTS).
#[tauri::command]
fn log_ui_event(kind: String, detail: String) -> Result<String, String> {
    run_events::ui_event(&kind, &detail)
}

#[tauri::command]
fn enable_close_confirmation(confirmation: State<'_, CloseConfirmation>) {
    confirmation.0.store(true, Ordering::Relaxed);
}

#[tauri::command]
fn disable_close_confirmation(confirmation: State<'_, CloseConfirmation>) {
    confirmation.0.store(false, Ordering::Relaxed);
}

#[tauri::command]
fn close_window(window: WebviewWindow) -> Result<(), String> {
    window.destroy().map_err(|error| error.to_string())
}

fn main() {
    if std::env::args_os()
        .nth(1)
        .is_some_and(|argument| argument == "--authoring-tools")
    {
        if authoring::run().is_err() {
            std::process::exit(1);
        }
        return;
    }
    if std::env::args_os()
        .nth(1)
        .is_some_and(|argument| argument == "--vision-tools")
    {
        if authoring::run_vision_only().is_err() {
            std::process::exit(1);
        }
        return;
    }
    if std::env::args_os()
        .nth(1)
        .is_some_and(|argument| argument == "--study-tools")
    {
        if study_tools::run().is_err() {
            std::process::exit(1);
        }
        return;
    }
    if std::env::args_os()
        .nth(1)
        .is_some_and(|argument| argument == "--rede-tools")
    {
        let context = std::env::args_os().nth(2).map(std::path::PathBuf::from);
        let receipts = std::env::args_os().nth(3).map(std::path::PathBuf::from);
        if rede_tools::run(context.as_deref(), receipts.as_deref()).is_err() {
            std::process::exit(1);
        }
        return;
    }
    if std::env::args_os()
        .nth(1)
        .is_some_and(|argument| argument == "--acp")
    {
        if acp_server::run().is_err() {
            std::process::exit(1);
        }
        return;
    }
    tauri::Builder::default()
        .manage(CloseConfirmation::default())
        .setup(|app| {
            if let (Ok(directory), Some(window)) = (
                app.path().app_local_data_dir(),
                app.get_webview_window("main"),
            ) {
                rede_theme::apply_startup(&window, &directory);
            }
            let database = app.path().app_local_data_dir()?.join("tutorio.db");
            rede_store::backup_before_upgrade(&database).map_err(std::io::Error::other)?;
            let workspace = Workspace::open(&database).map_err(std::io::Error::other)?;
            rede_store::init(&workspace).map_err(std::io::Error::other)?;
            let connection = workspace.connection().map_err(std::io::Error::other)?;
            study::init(&connection).map_err(std::io::Error::other)?;
            council::init(&connection).map_err(std::io::Error::other)?;
            run_events::init(&connection).map_err(std::io::Error::other)?;
            chat::init(&connection).map_err(std::io::Error::other)?;
            let probe_handle = app.handle().clone();
            council::agents::install_probe_notifications(move || {
                let _ = probe_handle.emit("rede:agents-changed", ());
            });
            let handle = app.handle().clone();
            run_events::install(database.clone(), move |event| {
                // No listener yet (the Run pane is not open) is fine: the log still has the event.
                let _ = handle.emit(run_events::EVENT_NAME, event);
            });
            let steps_handle = app.handle().clone();
            chat::install(move |course_id, steps| {
                let _ = steps_handle.emit(chat::STEPS_EVENT, serde_json::json!({ "courseId": course_id, "steps": steps }));
            });
            let message_handle = app.handle().clone();
            chat::install_messages(move |course_id| {
                let _ = message_handle.emit(chat::MESSAGE_EVENT, serde_json::json!({ "courseId": course_id }));
            });
            app.manage(workspace);
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event
                && window
                    .state::<CloseConfirmation>()
                    .0
                    .load(Ordering::Relaxed)
                && window.emit("tutorio:close-requested", ()).is_ok()
            {
                api.prevent_close();
            }
        })
        .invoke_handler(tauri::generate_handler![
            log_ui_event,
            rede_theme::rede_set_theme,
            list_courses,
            create_course,
            load_draft,
            save_draft,
            study_view,
            study_today,
            plan_view,
            today_reminders,
            dismiss_reminder,
            study_action,
            flashcard_decks,
            next_flashcard,
            rate_flashcard,
            upload_study_images,
            open_notes_pdf,
            save_notes_pdf,
            open_concept_video_search,
            chat_view,
            chat_send,
            rede_store::rede_workspace_open,
            rede_store::rede_workspace_save,
            rede_sources::rede_sources,
            rede_sources::rede_source_add,
            rede_sources::rede_source_update,
            rede_sources::rede_source_remove,
            rede_sources::rede_retrieve,
            rede_sources::rede_citation_open,
            rede_sources::rede_exam_coverage,
            rede_history::rede_conversation_search,
            rede_history::rede_recent_runs,
            rede_media::rede_video_check,
            rede_media::rede_find_pictures,
            rede_media::rede_open_link,
            rede_media::rede_math,
            rede::rede_chat,
            rede::rede_cited_chat,
            rede::rede_cancel,
            study::depth::rede_depth_evidence,
            rede::rede_codex_models,
            chat_card_confirm,
            chat_card_dismiss,
            diagnostic_current,
            diagnostic_answer,
            start_today,
            council_view,
            council_pending,
            get_thinking_level,
            set_thinking_level,
            council_action,
            run_log,
            enable_close_confirmation,
            disable_close_confirmation,
            close_window
        ])
        .run(tauri::generate_context!())
        .expect("could not start Tutorio Dev Mode");
}

/// Future sizes of the commands (Bug 1 in 0.5.7). Tauri builds a command's future on the main thread before handing
/// it to the runtime, so a large one overflows the main thread's stack before any work runs: Save setup and Plan roadmap
/// both built a future of over 1 MB. Each future is built (never polled) in its own frame on a thread with room for it.
#[cfg(test)]
mod future_sizes {
    use super::*;
    use std::mem::size_of_val;
    use tauri::Manager;

    /// Far under the main thread's 8 MB (512 KB on a secondary thread on macOS), with room for Tauri's own wrapping.
    const BUDGET: usize = 16 * 1024;

    type Measure = fn(State<'_, Workspace>, CourseId) -> usize;

    macro_rules! sizes {
        ($($name:literal => |$ws:ident, $course:ident| $future:expr),* $(,)?) => {
            vec![$({
                #[inline(never)]
                fn measure($ws: State<'_, Workspace>, $course: CourseId) -> usize { size_of_val(&$future) }
                ($name, measure as Measure)
            }),*]
        };
    }

    fn commands() -> Vec<(&'static str, Measure)> {
        sizes![
            "study_action(configure)" => |ws, course| study_action(ws, course, configure()),
            "study_action(plan_roadmap)" => |ws, course| study_action(ws, course, study::Action::PlanRoadmap),
            "study_action(generate)" => |ws, course| study_action(ws, course, study::Action::Generate { subtopic: None }),
            "study_action(generate_assessment)" => |ws, course| study_action(ws, course, study::Action::GenerateAssessment {
                concept_id: ConceptId::new(),
                assessment: study::Assessment::Quiz,
                topics: None,
            }),
            "study_action(review_written)" => |ws, course| study_action(ws, course, study::Action::ReviewWritten {
                attempt_id: contracts::AttemptId::new(),
            }),
            "study_action(generate_flashcards)" => |ws, course| study_action(ws, course, study::Action::GenerateFlashcards {
                concept_id: ConceptId::new(),
            }),
            "study_action(build_study_pack)" => |ws, course| study_action(ws, course, study::Action::BuildStudyPack {
                concept_id: None,
                subtopic: None,
            }),
            "rede_chat" => |ws, _course| rede::rede_chat(ws, String::new(), None, levels::Level::Auto, String::new(), vec![], None),
            "rede_video_check" => |ws, _course| rede_media::rede_video_check(ws, vec![]),
            "rede_find_pictures" => |ws, _course| rede_media::rede_find_pictures(ws, String::new(), 4),
            "rede_open_link" => |ws, _course| rede_media::rede_open_link(ws, String::new()),
            "rede_math" => |_ws, _course| rede_media::rede_math(vec![]),
            "chat_send" => |ws, course| chat_send(ws, Some(course), String::new()),
            "chat_card_confirm" => |ws, _course| chat_card_confirm(ws, 1, None),
            "diagnostic_answer" => |ws, _course| diagnostic_answer(ws, 1, 0, String::new()),
            "start_today" => |ws, course| start_today(ws, course),
            "plan_view" => |ws, course| plan_view(ws, course),
            "council_action" => |ws, _course| council_action(ws, council::Action::Refresh),
        ]
    }

    /// The pieces the commands are built from, for the record in the PR (printed with --nocapture).
    fn parts() -> Vec<(&'static str, Measure)> {
        sizes![
            "council::plan_roadmap" => |ws, course| council::plan_roadmap(&ws, course),
            "within(plan_roadmap)" => |ws, course| run_events::within("x", council::plan_roadmap(&ws, course)),
            "council::generate" => |ws, course| council::generate(&ws, course, None),
            "within(generate)" => |ws, course| run_events::within("x", council::generate(&ws, course, None)),
            "council::generate_assessment" => |ws, course| council::generate_assessment(&ws, course, ConceptId::new(), study::Assessment::Quiz),
            "within(generate_assessment)" => |ws, course| run_events::within("x", council::generate_assessment(&ws, course, ConceptId::new(), study::Assessment::Quiz)),
            "council::review_written" => |ws, course| council::review_written(&ws, course, contracts::AttemptId::new()),
            "within(review_written)" => |ws, course| run_events::within("x", council::review_written(&ws, course, contracts::AttemptId::new())),
            "chat::send" => |ws, course| chat::send(&ws, Some(course), String::new()),
            "chat::comment_latest" => |ws, _course| chat::comment_latest(&ws, 1),
            "council::action" => |ws, _course| council::action(&ws, council::Action::Refresh),
        ]
    }

    fn configure() -> study::Action {
        study::Action::Configure {
            topic: String::new(),
            syllabus: String::new(),
            exam_date: None,
            target_percent: 70,
            familiarity: Default::default(),
            university_level: None,
            images: None,
        }
    }

    fn measure_all(measures: Vec<(&'static str, Measure)>) -> Vec<(&'static str, usize)> {
        std::thread::Builder::new()
            .stack_size(512 << 20)
            .spawn(move || {
                let dir = tempfile::tempdir().unwrap();
                let app = tauri::test::mock_app();
                app.manage(Workspace::open(&dir.path().join("tutorio.db")).unwrap());
                let course = CourseId::new();
                measures.into_iter().map(|(name, measure)| (name, measure(app.state::<Workspace>(), course))).collect()
            })
            .unwrap()
            .join()
            .unwrap()
    }

    #[test]
    fn every_command_future_fits_the_budget() {
        let over: Vec<String> = measure_all(commands())
            .into_iter()
            .inspect(|(name, size)| println!("future-size {name}: {size} bytes"))
            .filter(|(_, size)| *size > BUDGET)
            .map(|(name, size)| format!("{name}: {size} bytes"))
            .collect();
        assert!(over.is_empty(), "command futures over the {BUDGET}-byte budget: {over:?}");
    }

    /// Tokio worker threads have 2 MiB stacks, and a debug build lays a future out on the stack before boxing it,
    /// so every agent run must stay far below that. The study pack once reached 3.3 MB and crashed the app.
    #[test]
    fn agent_run_futures_fit_a_worker_thread_stack() {
        let dir = tempfile::tempdir().unwrap();
        let workspace = Workspace::open(&dir.path().join("tutorio.db")).unwrap();
        let course = workspace.create_course("Statistics").unwrap().id;
        let concept = ConceptId::new();
        let sizes = [
            ("plan_roadmap", std::mem::size_of_val(&council::plan_roadmap(&workspace, course))),
            ("generate", std::mem::size_of_val(&council::generate(&workspace, course, None))),
            (
                "generate_assessment",
                std::mem::size_of_val(&council::generate_assessment(&workspace, course, concept, study::Assessment::Quiz)),
            ),
            ("generate_flashcards", std::mem::size_of_val(&council::generate_flashcards(&workspace, course, concept))),
            ("build_study_pack", std::mem::size_of_val(&council::build_study_pack(&workspace, course, None, None))),
        ];
        for (name, size) in sizes {
            assert!(size <= 128 * 1024, "{name} future is {size} bytes");
        }
    }

    #[test]
    fn report_parts() {
        for (name, size) in measure_all(parts()) {
            println!("future-size {name}: {size} bytes");
        }
    }
}
