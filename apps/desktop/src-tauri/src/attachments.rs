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

/// Removes location and camera metadata (EXIF, XMP, text comments) from a validated image so a pasted or picked
/// photo cannot leak where it was taken. Image data is copied byte for byte; only metadata blocks are dropped.
/// Structure that does not parse is refused rather than stored raw, because an unstripped copy could keep the leak.
pub fn strip_metadata(bytes: &[u8]) -> Result<Vec<u8>, String> {
    let broken = || "That image looks damaged. Try another copy of it.".to_owned();
    match detect_image_mime(bytes) {
        Some(("image/png", _)) => strip_png(bytes).ok_or_else(broken),
        Some(("image/jpeg", _)) => strip_jpeg(bytes).ok_or_else(broken),
        Some(("image/webp", _)) => strip_webp(bytes).ok_or_else(broken),
        // GIF has no EXIF block; its comment and application extensions are not a location channel we strip.
        Some(_) => Ok(bytes.to_vec()),
        None => Err("Attach PNG, JPEG, WebP, or GIF images only.".into()),
    }
}

fn strip_png(bytes: &[u8]) -> Option<Vec<u8>> {
    let mut out = bytes.get(..8)?.to_vec();
    let mut at = 8;
    while at < bytes.len() {
        let len = u32::from_be_bytes(bytes.get(at..at + 4)?.try_into().ok()?) as usize;
        let end = at.checked_add(12)?.checked_add(len)?;
        let chunk = bytes.get(at..end)?;
        if !matches!(&chunk[4..8], b"eXIf" | b"tEXt" | b"zTXt" | b"iTXt" | b"tIME") {
            out.extend_from_slice(chunk);
        }
        at = end;
    }
    Some(out)
}

fn strip_jpeg(bytes: &[u8]) -> Option<Vec<u8>> {
    let mut out = bytes.get(..2)?.to_vec();
    let mut at = 2;
    loop {
        if *bytes.get(at)? != 0xFF {
            return None;
        }
        let marker = *bytes.get(at + 1)?;
        match marker {
            0xFF => {
                at += 1; // fill byte before a marker
                continue;
            }
            // Start of scan: the entropy-coded image data follows to the end, copied untouched.
            0xDA => {
                out.extend_from_slice(&bytes[at..]);
                return Some(out);
            }
            // End of image, or a marker with no length (restart markers, TEM).
            0xD9 | 0x01 | 0xD0..=0xD7 => {
                out.extend_from_slice(&bytes[at..at + 2]);
                at += 2;
                if marker == 0xD9 {
                    return Some(out);
                }
                continue;
            }
            _ => {}
        }
        let len = u16::from_be_bytes(bytes.get(at + 2..at + 4)?.try_into().ok()?) as usize;
        let end = at.checked_add(2)?.checked_add(len)?;
        let segment = bytes.get(at..end)?;
        // APP1 (EXIF, XMP), APP13 (IPTC) and COM carry metadata; APP0 and the ICC profile in APP2 stay.
        if len < 2 {
            return None;
        }
        if !matches!(marker, 0xE1 | 0xED | 0xFE) {
            out.extend_from_slice(segment);
        }
        at = end;
    }
}

fn strip_webp(bytes: &[u8]) -> Option<Vec<u8>> {
    let mut out = bytes.get(..12)?.to_vec();
    let mut at = 12;
    while at < bytes.len() {
        let tag = bytes.get(at..at + 4)?;
        let len = u32::from_le_bytes(bytes.get(at + 4..at + 8)?.try_into().ok()?) as usize;
        let padded = len.checked_add(len % 2)?;
        let end = at.checked_add(8)?.checked_add(padded)?;
        let mut chunk = bytes.get(at..end)?.to_vec();
        if tag == b"VP8X" && len >= 1 {
            chunk[8] &= !0x0C; // EXIF and XMP flags, since those chunks go
        }
        if !matches!(tag, b"EXIF" | b"XMP ") {
            out.extend_from_slice(&chunk);
        }
        at = end;
    }
    let riff_len = u32::try_from(out.len() - 8).ok()?;
    out[4..8].copy_from_slice(&riff_len.to_le_bytes());
    Some(out)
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
        // Strip before storing so no unstripped copy ever reaches disk; the type check above is on the raw bytes.
        let bytes = strip_metadata(&bytes)?;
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
        // Signature plus well-formed chunks: stored images are now parsed to strip metadata.
        let mut png = PNG_HEAD.to_vec();
        png.extend(png_chunk(b"IHDR", &[0; 13]));
        png.extend(png_chunk(b"IEND", &[]));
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

    fn input(name: &str, mime: &str, bytes: &[u8]) -> ImageInput {
        ImageInput {
            id: None,
            name: name.into(),
            mime_type: mime.into(),
            data_base64: Some(BASE64_STANDARD.encode(bytes)),
        }
    }

    fn workspace_in(dir: &tempfile::TempDir) -> Workspace {
        Workspace::open(&dir.path().join("tutorio.db")).unwrap()
    }

    const PNG_HEAD: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];

    fn png_chunk(kind: &[u8; 4], data: &[u8]) -> Vec<u8> {
        let mut out = (data.len() as u32).to_be_bytes().to_vec();
        out.extend_from_slice(kind);
        out.extend_from_slice(data);
        out.extend_from_slice(&[0, 0, 0, 0]); // CRC is not checked by the stripper
        out
    }

    #[test]
    fn paste_rejects_a_wrong_type_with_the_upload_wording() {
        let dir = tempfile::tempdir().unwrap();
        let workspace = workspace_in(&dir);
        for (name, mime, bytes) in [
            ("notes.txt", "text/plain", b"hello".as_slice()),
            ("doc.pdf", "application/pdf", b"%PDF-1.7 body".as_slice()),
            ("shot.png", "image/png", b"<svg xmlns='x'/>".as_slice()),
        ] {
            let err = store_inputs(&workspace, &[input(name, mime, bytes)], &[]).unwrap_err();
            assert_eq!(err, "Attach PNG, JPEG, WebP, or GIF images only.");
        }
    }

    #[test]
    fn paste_rejects_an_oversized_image_and_an_empty_one() {
        let dir = tempfile::tempdir().unwrap();
        let workspace = workspace_in(&dir);
        let mut big = PNG_HEAD.to_vec();
        big.resize(MAX_IMAGE_BYTES + 1, 0);
        let err = store_inputs(&workspace, &[input("big.png", "image/png", &big)], &[]).unwrap_err();
        assert_eq!(err, "Each attached image must be under 4 MB.");
        let err = store_inputs(&workspace, &[input("empty.png", "image/png", b"")], &[]).unwrap_err();
        assert_eq!(err, "Each attached image must be under 4 MB.");
    }

    #[test]
    fn paste_ignores_a_spoofed_type_and_trusts_the_magic_bytes() {
        let dir = tempfile::tempdir().unwrap();
        let workspace = workspace_in(&dir);
        // JPEG bytes that claim to be a PNG by mime type and extension are stored as what they are.
        let jpeg = [0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x04, 0x00, 0x00, 0xFF, 0xDA, 0x00, 0x02, 0xFF, 0xD9];
        let stored = store_inputs(&workspace, &[input("lie.png", "image/png", &jpeg)], &[]).unwrap();
        assert_eq!(stored[0].mime_type, "image/jpeg");
        assert!(stored[0].name.ends_with(".jpg"));
        // A script claiming to be an image is refused outright.
        assert!(store_inputs(&workspace, &[input("x.png", "image/png", b"#!/bin/sh\nrm -rf /")], &[]).is_err());
    }

    #[test]
    fn paste_refuses_more_than_four_images() {
        let dir = tempfile::tempdir().unwrap();
        let workspace = workspace_in(&dir);
        let five: Vec<ImageInput> = (0..5).map(|i| input(&format!("{i}.png"), "image/png", &PNG_HEAD)).collect();
        let err = store_inputs(&workspace, &five, &[]).unwrap_err();
        assert_eq!(err, "You can attach up to 4 images here.");
    }

    #[test]
    fn png_metadata_chunks_are_removed_and_image_chunks_kept() {
        let mut png = PNG_HEAD.to_vec();
        png.extend(png_chunk(b"IHDR", &[0; 13]));
        png.extend(png_chunk(b"eXIf", b"GPS 51.5N"));
        png.extend(png_chunk(b"tEXt", b"Comment\0secret"));
        png.extend(png_chunk(b"IDAT", &[1, 2, 3]));
        png.extend(png_chunk(b"IEND", &[]));
        let clean = strip_metadata(&png).unwrap();
        let text = String::from_utf8_lossy(&clean);
        assert!(!text.contains("GPS") && !text.contains("secret"));
        for kept in ["IHDR", "IDAT", "IEND"] {
            assert!(text.contains(kept), "{kept} must survive");
        }
    }

    #[test]
    fn jpeg_exif_and_comment_segments_are_removed() {
        let mut jpeg = vec![0xFF, 0xD8];
        jpeg.extend([0xFF, 0xE0, 0x00, 0x04, b'J', b'F']); // APP0 kept
        jpeg.extend([0xFF, 0xE1, 0x00, 0x0A]);
        jpeg.extend(b"Exif\0GPS");
        jpeg.extend([0xFF, 0xFE, 0x00, 0x09]);
        jpeg.extend(b"my home");
        jpeg.extend([0xFF, 0xDA, 0x00, 0x02, 0x11, 0x22, 0xFF, 0xD9]);
        let clean = strip_metadata(&jpeg).unwrap();
        let text = String::from_utf8_lossy(&clean);
        assert!(!text.contains("Exif") && !text.contains("GPS") && !text.contains("my home"));
        assert!(clean.starts_with(&[0xFF, 0xD8, 0xFF, 0xE0]));
        assert!(clean.ends_with(&[0x11, 0x22, 0xFF, 0xD9]));
    }

    #[test]
    fn webp_exif_and_xmp_chunks_are_removed_and_size_fixed() {
        let chunk = |tag: &[u8; 4], data: &[u8]| {
            let mut c = tag.to_vec();
            c.extend((data.len() as u32).to_le_bytes());
            c.extend(data);
            if data.len() % 2 == 1 {
                c.push(0);
            }
            c
        };
        let mut body = b"WEBP".to_vec();
        body.extend(chunk(b"VP8X", &[0x0C, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
        body.extend(chunk(b"VP8 ", &[9, 9, 9]));
        body.extend(chunk(b"EXIF", b"GPS here"));
        body.extend(chunk(b"XMP ", b"<x:xmp/>"));
        let mut webp = b"RIFF".to_vec();
        webp.extend((body.len() as u32).to_le_bytes());
        webp.extend(body);
        let clean = strip_metadata(&webp).unwrap();
        let text = String::from_utf8_lossy(&clean);
        assert!(!text.contains("GPS") && !text.contains("xmp") && text.contains("VP8 "));
        let declared = u32::from_le_bytes(clean[4..8].try_into().unwrap()) as usize;
        assert_eq!(declared, clean.len() - 8);
        assert_eq!(clean[20] & 0x0C, 0, "VP8X EXIF and XMP flags cleared");
    }

    #[test]
    fn stored_paste_has_its_metadata_stripped() {
        let dir = tempfile::tempdir().unwrap();
        let workspace = workspace_in(&dir);
        let mut png = PNG_HEAD.to_vec();
        png.extend(png_chunk(b"IHDR", &[0; 13]));
        png.extend(png_chunk(b"eXIf", b"GPS 51.5N"));
        png.extend(png_chunk(b"IEND", &[]));
        let stored = store_inputs(&workspace, &[input("p.png", "image/png", &png)], &[]).unwrap();
        let on_disk = std::fs::read(workspace.attachments_dir().unwrap().join(&stored[0].id)).unwrap();
        assert!(!String::from_utf8_lossy(&on_disk).contains("GPS"));
        assert_eq!(stored[0].size_bytes, on_disk.len());
    }

    #[test]
    fn malformed_image_structure_is_refused_not_stored_raw() {
        let mut png = PNG_HEAD.to_vec();
        png.extend([0, 0, 1, 0, b'I', b'H', b'D', b'R', 1]); // chunk claims 256 bytes, has 1
        assert!(strip_metadata(&png).is_err());
    }
}
