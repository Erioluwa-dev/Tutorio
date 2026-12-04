use std::path::{Path, PathBuf};

use base64::Engine as _;
use base64::prelude::BASE64_STANDARD;
use contracts::EventId;
use serde::{Deserialize, Serialize};

use crate::workspace::Workspace;

pub const MAX_IMAGES_PER_TARGET: usize = 4;
pub const MAX_IMAGE_BYTES: usize = 4 * 1024 * 1024; // 4 MB per image

/// Lightweight stored reference persisted inside SQLite documents so `today_views` and
/// mastery updates never deserialize multi-megabyte image blobs.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageRef {
    pub id: String,
    pub name: String,
    pub mime_type: String,
    pub size_bytes: usize,
}

/// Incoming image from the UI: either an already-stored `id` or a newly uploaded `data_base64`.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageInput {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    pub mime_type: String,
    #[serde(default)]
    pub data_base64: Option<String>,
}

/// Resolved image ready for multimodal agent inspection.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedImage {
    pub id: String,
    pub name: String,
    pub mime_type: String,
    pub data_base64: String,
}

pub fn detect_image_mime(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    if bytes.len() >= 8 && bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        Some(("image/png", "png"))
    } else if bytes.len() >= 3 && bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some(("image/jpeg", "jpg"))
    } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some(("image/webp", "webp"))
    } else if bytes.len() >= 6 && (&bytes[0..6] == b"GIF87a" || &bytes[0..6] == b"GIF89a") {
        Some(("image/gif", "gif"))
    } else {
        None
    }
}

pub fn sanitize_image_name(raw: &str, ext: &str) -> String {
    let stem_source = Path::new(raw)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("image");
    let cleaned: String = stem_source
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '-' | '_') {
                c
            } else {
                '-'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches('-');
    let stem: String = if trimmed.is_empty() {
        "image".into()
    } else {
        trimmed.chars().take(40).collect()
    };
    format!("{stem}.{ext}")
}

pub fn valid_storage_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 80
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '.' | '_'))
        && !id.contains("..")
}

pub fn store_inputs(
    workspace: &Workspace,
    inputs: &[ImageInput],
    existing_allowed: &[ImageRef],
) -> Result<Vec<ImageRef>, String> {
    if inputs.len() > MAX_IMAGES_PER_TARGET {
        return Err(format!(
            "You can attach up to {MAX_IMAGES_PER_TARGET} images here."
        ));
    }
    let dir = workspace.attachments_dir()?;
    let mut stored = Vec::with_capacity(inputs.len());
    for input in inputs {
        if let Some(id) = input.id.as_deref().filter(|s| !s.is_empty())
            && input.data_base64.as_deref().is_none_or(str::is_empty)
        {
            let found = existing_allowed
                .iter()
                .find(|item| item.id == id)
                .ok_or("An attached image reference is no longer available.")?;
            stored.push(found.clone());
            continue;
        }
        let encoded = input
            .data_base64
            .as_deref()
            .ok_or("Select a valid PNG, JPEG, WebP, or GIF image.")?;
        let trimmed = encoded
            .split_once(',')
            .map(|(_, b64)| b64)
            .unwrap_or(encoded)
            .trim();
        let bytes = BASE64_STANDARD
            .decode(trimmed)
            .map_err(|_| "One of the selected images could not be decoded.")?;
        if bytes.is_empty() || bytes.len() > MAX_IMAGE_BYTES {
            return Err("Each attached image must be under 4 MB.".into());
        }
        let (mime, ext) = detect_image_mime(&bytes)
            .ok_or("Attach PNG, JPEG, WebP, or GIF images only.")?;
        let id = format!("{}.{ext}", EventId::new());
        let name = sanitize_image_name(&input.name, ext);
        std::fs::write(dir.join(&id), &bytes)
            .map_err(|_| "Tutorio could not save the attached image.".to_owned())?;
        stored.push(ImageRef {
            id,
            name,
            mime_type: mime.into(),
            size_bytes: bytes.len(),
        });
    }
    Ok(stored)
}

pub fn resolve_all(workspace: &Workspace, refs: &[ImageRef]) -> Result<Vec<ResolvedImage>, String> {
    if refs.is_empty() {
        return Ok(Vec::new());
    }
    let dir = workspace.attachments_dir()?;
    let mut out = Vec::with_capacity(refs.len());
    for item in refs {
        if !valid_storage_id(&item.id) {
            continue;
        }
        let Ok(bytes) = std::fs::read(dir.join(&item.id)) else {
            continue;
        };
        if bytes.len() > MAX_IMAGE_BYTES || detect_image_mime(&bytes).is_none() {
            continue;
        }
        out.push(ResolvedImage {
            id: item.id.clone(),
            name: item.name.clone(),
            mime_type: item.mime_type.clone(),
            data_base64: BASE64_STANDARD.encode(&bytes),
        });
    }
    Ok(out)
}

pub fn view_items(workspace: &Workspace, refs: &[ImageRef]) -> Vec<serde_json::Value> {
    let resolved = resolve_all(workspace, refs).unwrap_or_default();
    refs.iter()
        .map(|item| {
            let data_url = resolved
                .iter()
                .find(|r| r.id == item.id)
                .map(|r| format!("data:{};base64,{}", r.mime_type, r.data_base64));
            serde_json::json!({
                "id": item.id,
                "name": item.name,
                "mimeType": item.mime_type,
                "sizeBytes": item.size_bytes,
                "dataUrl": data_url,
            })
        })
        .collect()
}

/// Stages validated images into `<workdir>/attachments/` and writes `<workdir>/tutorio-vision-images.json`
/// for Tutorio's MCP `view_attached_images` tool and native CLI flags.
pub fn stage_for_agent(
    workdir: &Path,
    images: &[ResolvedImage],
) -> Result<(PathBuf, Vec<PathBuf>, PathBuf), String> {
    let canonical_root = std::fs::canonicalize(workdir).unwrap_or_else(|_| workdir.to_path_buf());
    let attach_dir = canonical_root.join("attachments");
    std::fs::create_dir_all(&attach_dir)
        .map_err(|_| "Tutorio could not stage attached images.".to_owned())?;
    let mut staged_paths = Vec::with_capacity(images.len());
    for (idx, img) in images.iter().enumerate() {
        let bytes = BASE64_STANDARD
            .decode(&img.data_base64)
            .map_err(|_| "Attached image data was corrupted.".to_owned())?;
        let (_, ext) = detect_image_mime(&bytes)
            .ok_or_else(|| "Attached image format is unsupported.".to_owned())?;
        let filename = format!(
            "image-{}-{}",
            idx + 1,
            sanitize_image_name(&img.name, ext)
        );
        let target = attach_dir.join(filename);
        std::fs::write(&target, &bytes)
            .map_err(|_| "Tutorio could not stage an attached image.".to_owned())?;
        staged_paths.push(target);
    }
    let manifest_path = canonical_root.join("tutorio-vision-images.json");
    let serialized = serde_json::to_vec(images)
        .map_err(|_| "Tutorio could not prepare the vision manifest.".to_owned())?;
    std::fs::write(&manifest_path, serialized)
        .map_err(|_| "Tutorio could not write the vision manifest.".to_owned())?;
    Ok((attach_dir, staged_paths, manifest_path))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_magic_bytes_and_stores_images_roundtrip() {
        let png = [
            0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D,
        ];
        assert_eq!(detect_image_mime(&png), Some(("image/png", "png")));
        assert_eq!(detect_image_mime(b"not an image"), None);

        let dir = tempfile::tempdir().unwrap();
        let workspace = Workspace::open(&dir.path().join("tutorio.db")).unwrap();
        let b64 = BASE64_STANDARD.encode(png);
        let stored = store_inputs(
            &workspace,
            &[ImageInput {
                id: None,
                name: "../Slide 1 (Intro).PNG".into(),
                mime_type: "image/png".into(),
                data_base64: Some(b64.clone()),
            }],
            &[],
        )
        .unwrap();
        assert_eq!(stored.len(), 1);
        assert_eq!(stored[0].name, "Slide-1--Intro.png");

        // Preserves existing image by ID without re-uploading bytes
        let kept = store_inputs(
            &workspace,
            &[ImageInput {
                id: Some(stored[0].id.clone()),
                name: stored[0].name.clone(),
                mime_type: stored[0].mime_type.clone(),
                data_base64: None,
            }],
            &stored,
        )
        .unwrap();
        assert_eq!(kept, stored);

        let resolved = resolve_all(&workspace, &kept).unwrap();
        assert_eq!(resolved.len(), 1);
        assert_eq!(resolved[0].data_base64, b64);

        // Rejects disguised text file
        assert!(
            store_inputs(
                &workspace,
                &[ImageInput {
                    id: None,
                    name: "fake.png".into(),
                    mime_type: "image/png".into(),
                    data_base64: Some(BASE64_STANDARD.encode(b"plain text")),
                }],
                &[],
            )
            .is_err()
        );
    }
}
