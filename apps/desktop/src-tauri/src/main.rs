#![cfg_attr(windows, windows_subsystem = "windows")]

mod acp_server;
mod attachments;
mod authoring;
mod chat;
mod council;
mod diagram;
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
async fn study_action(
    workspace: State<'_, Workspace>,
    course_id: CourseId,
    action: study::Action,
) -> Result<serde_json::Value, String> {
    // Each agent-driven action is one top-level run in Dev Mode; its lead and checker sessions nest under it.
    match action {
        study::Action::PlanRoadmap => {
            run_events::within("plan_roadmap", council::plan_roadmap(&workspace, course_id)).await
        }
        study::Action::Generate { subtopic } => {
            run_events::within("generate_notes", council::generate(&workspace, course_id, subtopic)).await
        }
        study::Action::GenerateAssessment { concept_id, assessment } => {
            run_events::within(
                "generate_assessment",
                council::generate_assessment(&workspace, course_id, concept_id, assessment),
            )
            .await
        }
        study::Action::ReviewWritten { attempt_id } => {
            run_events::within("review_written", council::review_written(&workspace, course_id, attempt_id)).await
        }
        action => study::change(&workspace, course_id, Some(action)),
    }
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
    chat::send(&workspace, course_id, text).await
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
        tauri::async_runtime::spawn(async move { chat::comment_latest(&workspace, card_id).await });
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
    council::action(&workspace, action).await
}

#[tauri::command]
fn enable_close_confirmation(confirmation: State<'_, CloseConfirmation>) {
    confirmation.0.store(true, Ordering::Relaxed);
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
            let database = app.path().app_local_data_dir()?.join("tutorio.db");
            let workspace = Workspace::open(&database).map_err(std::io::Error::other)?;
            let connection = workspace.connection().map_err(std::io::Error::other)?;
            study::init(&connection).map_err(std::io::Error::other)?;
            council::init(&connection).map_err(std::io::Error::other)?;
            run_events::init(&connection).map_err(std::io::Error::other)?;
            chat::init(&connection).map_err(std::io::Error::other)?;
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
            list_courses,
            create_course,
            load_draft,
            save_draft,
            study_view,
            study_today,
            plan_view,
            study_action,
            upload_study_images,
            open_notes_pdf,
            save_notes_pdf,
            open_concept_video_search,
            chat_view,
            chat_send,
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
            close_window
        ])
        .run(tauri::generate_context!())
        .expect("could not start Tutorio Dev Mode");
}
