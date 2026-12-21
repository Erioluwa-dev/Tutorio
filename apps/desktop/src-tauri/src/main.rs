#![cfg_attr(windows, windows_subsystem = "windows")]

mod acp_server;
mod attachments;
mod authoring;
mod council;
mod diagram;
mod levels;
mod notes_pdf;
mod run_events;
mod study;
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

async fn run_study_action(
    workspace: &Workspace,
    course_id: CourseId,
    action: study::Action,
) -> Result<serde_json::Value, String> {
    // Each agent-driven action is one top-level run in Dev Mode; its lead and checker sessions nest under it.
    // Agent runs are boxed: Tauri builds this future on the main thread's stack, and unboxed they overflowed it.
    match action {
        study::Action::PlanRoadmap => {
            Box::pin(run_events::within("plan_roadmap", council::plan_roadmap(workspace, course_id))).await
        }
        study::Action::Generate { subtopic } => {
            Box::pin(run_events::within("generate_notes", council::generate(workspace, course_id, subtopic))).await
        }
        study::Action::GenerateAssessment { concept_id, assessment } => {
            Box::pin(run_events::within(
                "generate_assessment",
                council::generate_assessment(workspace, course_id, concept_id, assessment),
            ))
            .await
        }
        study::Action::ReviewWritten { attempt_id } => {
            Box::pin(run_events::within("review_written", council::review_written(workspace, course_id, attempt_id))).await
        }
        study::Action::GenerateFlashcards { concept_id } => {
            Box::pin(run_events::within(
                "generate_flashcards",
                council::generate_flashcards(workspace, course_id, concept_id),
            ))
            .await
        }
        study::Action::BuildStudyPack { concept_id, subtopic } => {
            Box::pin(council::build_study_pack(workspace, course_id, concept_id, subtopic)).await
        }
        action => study::change(workspace, course_id, Some(action)),
    }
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
            let handle = app.handle().clone();
            run_events::install(database.clone(), move |event| {
                // No listener yet (the Run pane is not open) is fine: the log still has the event.
                let _ = handle.emit(run_events::EVENT_NAME, event);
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

#[cfg(test)]
mod tests {
    use super::*;

    /// Tauri builds a command's future on the main thread's stack; a future this size overflowed it in a debug
    /// build and crashed the app on Start. Agent runs are boxed so the command stays small.
    #[test]
    fn study_action_future_stays_small_enough_for_the_main_thread() {
        let dir = tempfile::tempdir().unwrap();
        let workspace = Workspace::open(&dir.path().join("tutorio.db")).unwrap();
        let course = workspace.create_course("Statistics").unwrap().id;
        let future = run_study_action(&workspace, course, study::Action::PlanRoadmap);
        let size = std::mem::size_of_val(&future);
        assert!(size <= 4096, "study_action future is {size} bytes");
    }

    /// Tokio worker threads have 2 MiB stacks, and a debug build lays a future out on the stack before boxing it,
    /// so every agent run must stay far below that. The study pack once reached 3.3 MB and crashed the app.
    #[test]
    fn agent_run_futures_fit_a_worker_thread_stack() {
        let dir = tempfile::tempdir().unwrap();
        let workspace = Workspace::open(&dir.path().join("tutorio.db")).unwrap();
        let course = workspace.create_course("Statistics").unwrap().id;
        let concept = contracts::ConceptId::new();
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
}
