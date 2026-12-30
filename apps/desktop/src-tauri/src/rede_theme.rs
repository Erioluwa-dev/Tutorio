use std::{
    io::Read,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
};

use tauri::{Manager, WebviewWindow, window::Color};

const FILE_NAME: &str = "rede-theme.json";
const MAX_FILE_SIZE: u64 = 1024;
static TEMP_ID: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, PartialEq, serde::Deserialize, serde::Serialize)]
struct SavedTheme {
    preference: String,
    theme: String,
}

fn valid_preference(value: &str) -> bool {
    matches!(value, "system" | "snow" | "night" | "parchment" | "summit")
}

fn valid_theme(value: &str) -> bool {
    matches!(value, "snow" | "night" | "parchment" | "summit")
}

fn validate(preference: &str, theme: &str) -> Result<SavedTheme, String> {
    if !valid_preference(preference) || !valid_theme(theme) {
        return Err("Unsupported theme preference or theme.".into());
    }
    Ok(SavedTheme {
        preference: preference.into(),
        theme: theme.into(),
    })
}

fn color(theme: &str) -> Option<Color> {
    let hex = match theme {
        "snow" => "FBFDFF",
        "night" => "111D2B",
        "parchment" => "FAF2E1",
        "summit" => "FFFFFF",
        _ => return None,
    };
    Some(Color(
        u8::from_str_radix(&hex[0..2], 16).ok()?,
        u8::from_str_radix(&hex[2..4], 16).ok()?,
        u8::from_str_radix(&hex[4..6], 16).ok()?,
        255,
    ))
}

fn native_theme(theme: &str) -> Option<tauri::Theme> {
    match theme {
        "night" => Some(tauri::Theme::Dark),
        "snow" | "parchment" | "summit" => Some(tauri::Theme::Light),
        _ => None,
    }
}

fn path_in(base: &Path) -> PathBuf {
    base.join(FILE_NAME)
}

fn read_saved(path: &Path) -> SavedTheme {
    let Ok(meta) = std::fs::metadata(path) else {
        return default_saved();
    };
    if meta.len() > MAX_FILE_SIZE {
        return default_saved();
    }
    let Ok(file) = std::fs::File::open(path) else {
        return default_saved();
    };
    let mut contents = Vec::new();
    if file.take(MAX_FILE_SIZE + 1).read_to_end(&mut contents).is_err()
        || contents.len() as u64 > MAX_FILE_SIZE
    {
        return default_saved();
    }
    serde_json::from_slice::<SavedTheme>(&contents)
        .ok()
        .and_then(|saved| validate(&saved.preference, &saved.theme).ok())
        .unwrap_or_else(default_saved)
}

fn default_saved() -> SavedTheme {
    SavedTheme {
        preference: "snow".into(),
        theme: "snow".into(),
    }
}

fn write_saved(path: &Path, saved: &SavedTheme) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "Theme path has no parent folder.".to_string())?;
    std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    let temporary = path.with_extension(format!(
        "json.{}.tmp",
        TEMP_ID.fetch_add(1, Ordering::Relaxed)
    ));
    let bytes = serde_json::to_vec(saved).map_err(|error| error.to_string())?;
    std::fs::write(&temporary, bytes).map_err(|error| error.to_string())?;
    std::fs::rename(&temporary, path).map_err(|error| {
        let _ = std::fs::remove_file(&temporary);
        error.to_string()
    })
}

fn apply(window: &WebviewWindow, saved: &SavedTheme) -> Result<(), String> {
    let follows_system = saved.preference == "system";
    let appearance = if follows_system { None } else { native_theme(&saved.theme) };
    // Before asking the window which theme it has: until this runs, it answers with the last one forced on it.
    window.set_theme(appearance).map_err(|error| error.to_string())?;
    let theme = match window.theme() {
        Ok(tauri::Theme::Dark) if follows_system => "night",
        _ if follows_system => "snow",
        _ => saved.theme.as_str(),
    };
    window
        .set_background_color(color(theme))
        .map_err(|error| error.to_string())
}

pub fn apply_startup(window: &WebviewWindow, base: &Path) {
    let saved = read_saved(&path_in(base));
    let _ = apply(window, &saved);
}

#[tauri::command]
pub async fn rede_set_theme(
    window: WebviewWindow,
    preference: String,
    theme: String,
) -> Result<(), String> {
    let saved = validate(&preference, &theme)?;
    let directory = window
        .app_handle()
        .path()
        .app_local_data_dir()
        .map_err(|error| error.to_string())?;
    let path = path_in(&directory);
    // The window changes even when the choice cannot be saved.
    let applied = apply(&window, &saved);
    tauri::async_runtime::spawn_blocking(move || write_saved(&path, &saved))
        .await
        .map_err(|error| error.to_string())??;
    applied
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_preferences_and_themes() {
        for preference in ["system", "snow", "night", "parchment", "summit"] {
            assert!(validate(preference, "snow").is_ok());
        }
        assert!(validate("dark", "snow").is_err());
        assert!(validate("system", "system").is_err());
        assert!(validate("snow", "unknown").is_err());
    }

    #[test]
    fn maps_native_colours_and_appearances() {
        assert_eq!(color("snow"), Some(Color(251, 253, 255, 255)));
        assert_eq!(color("night"), Some(Color(17, 29, 43, 255)));
        assert_eq!(color("parchment"), Some(Color(250, 242, 225, 255)));
        assert_eq!(color("summit"), Some(Color(255, 255, 255, 255)));
        assert_eq!(native_theme("night"), Some(tauri::Theme::Dark));
        assert_eq!(native_theme("snow"), Some(tauri::Theme::Light));
        assert_eq!(native_theme("parchment"), Some(tauri::Theme::Light));
        assert_eq!(native_theme("summit"), Some(tauri::Theme::Light));
        assert_eq!(native_theme("bad"), None);
    }

    #[test]
    fn saves_and_reads_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let path = path_in(dir.path());
        let saved = validate("system", "night").unwrap();
        write_saved(&path, &saved).unwrap();
        assert_eq!(read_saved(&path), saved);
    }

    #[test]
    fn missing_broken_and_oversized_files_default_to_snow() {
        let dir = tempfile::tempdir().unwrap();
        let path = path_in(dir.path());
        assert_eq!(read_saved(&path), default_saved());
        std::fs::write(&path, b"{").unwrap();
        assert_eq!(read_saved(&path), default_saved());
        std::fs::write(&path, vec![b'x'; 1025]).unwrap();
        assert_eq!(read_saved(&path), default_saved());
    }
}
