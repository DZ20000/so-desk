use std::path::PathBuf;

pub(super) enum Payload {
    Files(Vec<PathBuf>),
    Image,
    Empty,
}

#[cfg(windows)]
pub(super) fn read() -> Result<Payload, String> {
    use windows::Win32::{
        System::DataExchange::{
            CloseClipboard, GetClipboardData, IsClipboardFormatAvailable, OpenClipboard,
        },
        UI::Shell::{DragQueryFileW, HDROP},
    };
    struct ClipboardGuard;
    impl Drop for ClipboardGuard {
        fn drop(&mut self) {
            unsafe {
                let _ = CloseClipboard();
            }
        }
    }
    // Lock while examining CF_HDROP and enumerating exact original paths. No bytes are copied from those files.
    unsafe {
        OpenClipboard(None).map_err(|_| "剪贴板正忙，无法读取；请稍后重试。")?;
        let _guard = ClipboardGuard;
        if IsClipboardFormatAvailable(15).is_ok() {
            let data = GetClipboardData(15).map_err(|_| "剪贴板文件列表不可用。")?;
            let drop = HDROP(data.0);
            let count = DragQueryFileW(drop, u32::MAX, None);
            if count == 0 || count > 8 {
                return Err("每次最多附加 8 个本地文件。".into());
            }
            let mut paths = Vec::new();
            for index in 0..count {
                let length = DragQueryFileW(drop, index, None);
                if length == 0 || length > 32767 {
                    return Err("剪贴板文件路径无效。".into());
                }
                let mut value = vec![0u16; length as usize + 1];
                if DragQueryFileW(drop, index, Some(&mut value)) != length {
                    return Err("剪贴板文件路径已变化，请重新复制。".into());
                }
                let path = String::from_utf16(&value[..length as usize])
                    .map_err(|_| "剪贴板文件路径不能无损表示。")?;
                paths.push(PathBuf::from(path));
            }
            return Ok(Payload::Files(paths));
        }
        // CF_BITMAP, CF_DIB, CF_DIBV5. The image plugin reads pixels only after the file-drop check.
        if [2, 8, 17]
            .into_iter()
            .any(|format| IsClipboardFormatAvailable(format).is_ok())
        {
            Ok(Payload::Image)
        } else {
            Ok(Payload::Empty)
        }
    }
}

#[cfg(not(windows))]
pub(super) fn read() -> Result<Payload, String> {
    Err("本版本原生剪贴板附件仅在 Windows 可用；请选择文件。".into())
}
