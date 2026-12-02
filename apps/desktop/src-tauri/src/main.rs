#![cfg_attr(windows, windows_subsystem = "windows")]

mod workspace;

use std::sync::atomic::{AtomicBool, Ordering};

use contracts::CourseId;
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
fn enable_close_confirmation(confirmation: State<'_, CloseConfirmation>) {
    confirmation.0.store(true, Ordering::Relaxed);
}

#[tauri::command]
fn close_window(window: WebviewWindow) -> Result<(), String> {
    window.destroy().map_err(|error| error.to_string())
}

fn main() {
    tauri::Builder::default()
        .manage(CloseConfirmation::default())
        .setup(|app| {
            let database = app.path().app_local_data_dir()?.join("tutorio.db");
            let workspace = Workspace::open(&database).map_err(std::io::Error::other)?;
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
            enable_close_confirmation,
            close_window
        ])
        .run(tauri::generate_context!())
        .expect("could not start Tutorio Desktop");
}
