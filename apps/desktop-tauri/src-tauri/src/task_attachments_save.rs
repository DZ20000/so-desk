use std::path::{Path, PathBuf};

#[derive(Clone, Debug)]
pub(super) struct Destination {
    pub(super) path: PathBuf,
    identities: Vec<(u32, u64)>,
}

fn valid_path(path: &Path) -> Result<(), String> {
    let invalid =
        || "请选择普通本地磁盘上的完整新 PNG 路径；不支持网络、设备或备用数据流路径。".to_string();
    let raw = path.to_str().ok_or_else(invalid)?;
    let bytes = raw.as_bytes();
    if bytes.len() < 4
        || !bytes[0].is_ascii_alphabetic()
        || bytes[1] != b':'
        || !matches!(bytes[2], b'\\' | b'/')
        || raw.encode_utf16().count() > 4096
        || raw.chars().any(|ch| ch < '\u{20}')
        || raw[2..].contains(':')
        || !path.is_absolute()
        || !path
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("png"))
    {
        return Err(invalid());
    }
    for part in raw[3..].split(['\\', '/']) {
        let name = part.split('.').next().unwrap_or("").to_ascii_lowercase();
        let reserved = matches!(name.as_str(), "con" | "prn" | "aux" | "nul")
            || (name.len() == 4
                && (name.starts_with("com") || name.starts_with("lpt"))
                && matches!(name.as_bytes()[3], b'1'..=b'9'));
        if part == "."
            || part == ".."
            || part.ends_with(' ')
            || part.ends_with('.')
            || part
                .chars()
                .any(|ch| matches!(ch, '<' | '>' | '"' | '|' | '?' | '*'))
            || reserved
        {
            return Err(invalid());
        }
    }
    Ok(())
}

#[cfg(windows)]
mod platform {
    use super::*;
    use std::{
        fs::OpenOptions,
        io::{self, Write},
        os::windows::{ffi::OsStrExt, fs::OpenOptionsExt},
    };
    use windows::{
        core::PCWSTR,
        Win32::{
            Foundation::{CloseHandle, HANDLE},
            Storage::FileSystem::{
                CreateFileW, GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
                FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS,
                FILE_FLAG_OPEN_REPARSE_POINT, FILE_LIST_DIRECTORY, FILE_READ_ATTRIBUTES,
                FILE_SHARE_READ, OPEN_EXISTING,
            },
        },
    };
    struct HeldDirectory(HANDLE);
    impl Drop for HeldDirectory {
        fn drop(&mut self) {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }
    struct Pins {
        handles: Vec<HeldDirectory>,
        identities: Vec<(u32, u64)>,
    }
    fn identity(handle: HANDLE) -> Result<(u32, u64), String> {
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        unsafe { GetFileInformationByHandle(handle, &mut info) }
            .map_err(|_| "无法读取保存目录身份。")?;
        if info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
            return Err("保存路径包含链接或重解析目录，未写入图片；请选择普通文件夹。".into());
        }
        let file_id = (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow);
        if info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY.0 == 0 || file_id == 0 {
            return Err("保存目录身份无效，未写入图片。".into());
        }
        Ok((info.dwVolumeSerialNumber, file_id))
    }
    fn pin(path: &Path) -> Result<Pins, String> {
        valid_path(path)?;
        let mut ancestors: Vec<_> = path
            .parent()
            .ok_or("图片保存路径无效。")?
            .ancestors()
            .collect();
        if ancestors.is_empty() || ancestors.len() > 64 {
            return Err("保存目录层级无效。".into());
        }
        ancestors.reverse();
        let mut pins = Pins {
            handles: Vec::new(),
            identities: Vec::new(),
        };
        for ancestor in ancestors {
            let wide: Vec<_> = ancestor.as_os_str().encode_wide().chain(Some(0)).collect();
            // READ sharing only prevents both directory replacement and an in-place
            // reparse-point write while the child file is being created.
            let handle = unsafe {
                CreateFileW(
                    PCWSTR(wide.as_ptr()),
                    FILE_LIST_DIRECTORY.0 | FILE_READ_ATTRIBUTES.0,
                    FILE_SHARE_READ,
                    None,
                    OPEN_EXISTING,
                    FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
                    None,
                )
            }
            .map_err(|_| "保存目录不可用或无法锁定，请重新选择普通文件夹。")?;
            let held = HeldDirectory(handle);
            let current = identity(handle)?;
            pins.handles.push(held);
            pins.identities.push(current);
        }
        Ok(pins)
    }
    pub(super) fn capture(path: &Path) -> Result<Destination, String> {
        let pins = pin(path)?;
        Ok(Destination {
            path: path.into(),
            identities: pins.identities.clone(),
        })
    }
    pub(super) fn save(target: &Destination, bytes: &[u8]) -> Result<(), String> {
        if bytes.len() > 6 * 1024 * 1024 || !bytes.starts_with(&[137, 80, 78, 71, 13, 10, 26, 10]) {
            return Err("PNG 图片无效或超过 6 MiB。".into());
        }
        let pins = pin(&target.path)?;
        if pins.identities != target.identities {
            return Err("保存目录在确认后发生变化，未写入图片；请重新选择。".into());
        }
        for (held, expected) in pins.handles.iter().zip(&target.identities) {
            if &identity(held.0)? != expected {
                return Err("保存目录在确认后发生变化，未写入图片。".into());
            }
        }
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .share_mode(0)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0)
            .open(&target.path)
            .map_err(|error| {
                if error.kind() == io::ErrorKind::AlreadyExists {
                    "该文件已存在，图片没有保存；请选择新文件名。".to_string()
                } else {
                    "无法创建图片文件，请检查目标文件夹。".to_string()
                }
            })?;
        file.write_all(bytes)
            .and_then(|_| file.sync_all())
            .map_err(|_| "图片保存未完成；请检查所选路径和磁盘空间，文件未附加。".to_string())
        // Pins outlive the write and flush, and are released only when this scope exits.
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::{fs, process::Command};
        const PNG: &[u8] = &[137, 80, 78, 71, 13, 10, 26, 10];
        fn junction(path: &Path, target: &Path) {
            let result = Command::new("cmd")
                .args(["/d", "/c", "mklink", "/J"])
                .arg(path)
                .arg(target)
                .output()
                .unwrap();
            assert!(result.status.success(), "Fixture junction creation failed.");
        }
        #[test]
        fn network_device_stream_and_ambiguous_paths_are_rejected_without_writing() {
            let root = tempfile::tempdir().unwrap();
            let original = root.path().join("existing.txt");
            fs::write(&original, b"preserve").unwrap();
            let target = capture(&root.path().join("safe.png")).unwrap();
            let ads = format!("{}:shot.png", original.display());
            let root_name = root.path().display().to_string();
            let invalid = [
                ads.clone(),
                format!(
                    "\\\\localhost\\{}{}{}\\network.png",
                    &root_name[..1],
                    '$',
                    &root_name[2..]
                ),
                format!("\\\\?\\{}\\device.png", root.path().display()),
                format!("{}\\.\\ambiguous.png", root.path().display()),
                format!("{}\\nul.png", root.path().display()),
                format!("{}\\{}\\large.png", root.path().display(), "x".repeat(4096)),
            ];
            for path in invalid {
                assert!(
                    capture(Path::new(&path)).is_err(),
                    "Unsafe destination accepted."
                );
                let forged = Destination {
                    path: path.into(),
                    identities: target.identities.clone(),
                };
                assert!(
                    save(&forged, PNG).is_err(),
                    "Unsafe destination was written."
                );
            }
            assert_eq!(fs::read(&original).unwrap(), b"preserve");
            assert!(fs::read(&ads).is_err(), "An alternate stream was created.");
            assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
        }
        #[test]
        fn existing_reparse_ancestor_is_rejected_without_writing() {
            let root = tempfile::tempdir().unwrap();
            let outside = root.path().join("outside");
            fs::create_dir(&outside).unwrap();
            let link = root.path().join("link");
            junction(&link, &outside);
            assert!(capture(&link.join("image.png"))
                .unwrap_err()
                .contains("链接"));
            assert_eq!(fs::read_dir(&outside).unwrap().count(), 0);
            fs::remove_dir(link).unwrap();
        }
        #[test]
        fn confirmed_directory_replacement_is_rejected_before_creation() {
            let root = tempfile::tempdir().unwrap();
            let parent = root.path().join("images");
            fs::create_dir(&parent).unwrap();
            let target = capture(&parent.join("image.png")).unwrap();
            fs::rename(&parent, root.path().join("original")).unwrap();
            fs::create_dir(&parent).unwrap();
            assert!(save(&target, PNG).unwrap_err().contains("变化"));
            assert_eq!(fs::read_dir(&parent).unwrap().count(), 0);
            fs::remove_dir(&parent).unwrap();
            let outside = root.path().join("outside");
            fs::create_dir(&outside).unwrap();
            junction(&parent, &outside);
            assert!(save(&target, PNG).unwrap_err().contains("链接"));
            assert_eq!(fs::read_dir(&outside).unwrap().count(), 0);
            fs::remove_dir(parent).unwrap();
        }
        #[test]
        fn live_directory_handles_block_replacement_until_the_write_scope_ends() {
            let root = tempfile::tempdir().unwrap();
            let parent = root.path().join("images");
            fs::create_dir(&parent).unwrap();
            let pins = pin(&parent.join("image.png")).unwrap();
            assert!(fs::rename(&parent, root.path().join("replaced")).is_err());
            drop(pins);
            fs::rename(&parent, root.path().join("replaced")).unwrap();
        }
    }
}

#[cfg(windows)]
pub(super) fn capture(path: &Path) -> Result<Destination, String> {
    platform::capture(path)
}
#[cfg(windows)]
pub(super) fn save(target: &Destination, bytes: &[u8]) -> Result<(), String> {
    platform::save(target, bytes)
}

#[cfg(not(windows))]
pub(super) fn capture(path: &Path) -> Result<Destination, String> {
    valid_path(path)?;
    Err("本版本安全截图保存仅在 Windows 可用。".into())
}
#[cfg(not(windows))]
pub(super) fn save(_target: &Destination, _bytes: &[u8]) -> Result<(), String> {
    Err("本版本安全截图保存仅在 Windows 可用。".into())
}
