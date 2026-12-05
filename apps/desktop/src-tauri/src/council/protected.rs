use std::path::{Component, Path};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::CouncilResult;

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Operation {
    ReadProtectedFile,
    DeleteFile,
}

impl Operation {
    pub fn parse(name: &str) -> CouncilResult<Self> {
        match name {
            "read_protected_file" => Ok(Self::ReadProtectedFile),
            "delete_file" => Ok(Self::DeleteFile),
            _ => Err("Use a supported protected operation.".into()),
        }
    }

    pub fn reason(self) -> &'static str {
        match self {
            Self::ReadProtectedFile => {
                "The requesting session can receive the contents of this file after approval."
            }
            Self::DeleteFile => {
                "Tutorio needs your approval before permanently removing this file."
            }
        }
    }

    pub fn execute(self, target: &str) -> CouncilResult<Value> {
        let file = local_path(target)?;
        #[cfg(windows)]
        return windows::execute(self, file);
        #[cfg(not(windows))]
        {
            let _ = file;
            Err("Protected file execution requires the Windows desktop app.".into())
        }
    }
}

pub fn local_path(target: &str) -> CouncilResult<&Path> {
    let path = Path::new(target);
    if !path.is_absolute()
        || target.len() > 512
        || target.chars().any(|character| character.is_control()
            || matches!(character, '\u{200E}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}'))
        || path.file_name().is_none()
        || path.components().any(|part| match part {
            Component::ParentDir => true,
            Component::Normal(name) => {
                let name = name.to_string_lossy();
                cfg!(windows) && (name.contains([':', '*', '?']) || name.ends_with(['.', ' ']))
            }
            #[cfg(windows)]
            Component::Prefix(prefix) => !matches!(prefix.kind(), std::path::Prefix::Disk(_)),
            _ => false,
        })
    {
        return Err("Supply the exact absolute path to an ordinary local file.".into());
    }
    Ok(path)
}

#[cfg(windows)]
mod windows {
    use std::fs::{File, Metadata, OpenOptions};
    use std::io::Read;
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    use std::os::windows::io::AsRawHandle;
    use std::path::Path;

    use serde_json::{Value, json};
    use windows_sys::Win32::Storage::FileSystem::{
        DELETE, FILE_ATTRIBUTE_REPARSE_POINT, FILE_DISPOSITION_INFO, FILE_FLAG_BACKUP_SEMANTICS,
        FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES, FILE_SHARE_READ, FileDispositionInfo,
        SetFileInformationByHandle,
    };

    use super::{CouncilResult, Operation};

    pub fn execute(operation: Operation, path: &Path) -> CouncilResult<Value> {
        // Windows sharing rules keep each checked ancestor fixed while opening its child.
        let mut parents = path.ancestors().skip(1).collect::<Vec<_>>();
        parents.reverse();
        let mut pinned = Vec::with_capacity(parents.len());
        for directory in parents {
            let parent = OpenOptions::new()
                .access_mode(FILE_READ_ATTRIBUTES)
                .share_mode(FILE_SHARE_READ)
                .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
                .open(directory)
                .map_err(|_| "Tutorio could not lock the approved directory.")?;
            let metadata = metadata(&parent)?;
            if !metadata.is_dir() {
                return Err("A parent of the approved path is not a directory.".into());
            }
            pinned.push(parent);
        }

        let mut options = OpenOptions::new();
        if matches!(operation, Operation::ReadProtectedFile) {
            options.read(true);
        } else {
            options.access_mode(DELETE | FILE_READ_ATTRIBUTES);
        }
        let file = options
            .share_mode(FILE_SHARE_READ)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)
            .map_err(|_| "Tutorio could not open the approved file.")?;
        let metadata = metadata(&file)?;
        if !metadata.is_file() {
            return Err("The approved path must name an ordinary local file.".into());
        }
        match operation {
            Operation::ReadProtectedFile => {
                read_text(file, &metadata).map(|text| json!({"completed":true,"text":text}))
            }
            Operation::DeleteFile => {
                let disposition = FILE_DISPOSITION_INFO { DeleteFile: true };
                // The verified handle has DELETE access, and the ABI buffer lives through this call.
                let success = unsafe {
                    SetFileInformationByHandle(
                        file.as_raw_handle(),
                        FileDispositionInfo,
                        std::ptr::from_ref(&disposition).cast(),
                        std::mem::size_of_val(&disposition) as u32,
                    )
                };
                if success == 0 {
                    return Err("Tutorio could not remove the approved file.".into());
                }
                drop(file);
                Ok(json!({"completed":true}))
            }
        }
    }

    fn metadata(file: &File) -> CouncilResult<Metadata> {
        let metadata = file
            .metadata()
            .map_err(|_| "Tutorio could not inspect the approved file or directory.")?;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err("Tutorio does not follow redirected files or directories during protected operations.".into());
        }
        Ok(metadata)
    }

    fn read_text(file: File, metadata: &Metadata) -> CouncilResult<String> {
        const LIMIT: u64 = 16 * 1024;
        if metadata.len() > LIMIT {
            return Err("The approved file must be ordinary text up to 16 KB.".into());
        }
        let mut bytes = Vec::new();
        file.take(LIMIT + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| "Tutorio could not read the approved file.")?;
        if bytes.len() > LIMIT as usize || bytes.contains(&0) {
            return Err("The approved file must be ordinary text up to 16 KB.".into());
        }
        String::from_utf8(bytes).map_err(|_| "The approved file must contain UTF-8 text.".into())
    }
}
